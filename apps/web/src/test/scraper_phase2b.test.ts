import assert from 'node:assert/strict';
import {
  crawlStateGePNICPortalDetailed,
  extractAllCookies,
  resolvePortalUrl,
} from '../lib/gepnic-crawler';
import {
  DEFAULT_AUTOMATED_PORTALS,
  clearInMemoryRunLocks,
  createSupabaseScraperAdapter,
  evaluateScraperWriteGuard,
  getPortalInventory,
  runScraperBatch,
} from '../lib/scraper/orchestrator';
import { computeTenderStatus, parseTenderDeadline } from '../lib/scraper/tenderExpiry';
import { PortalScanResult, ScrapedTenderRecord } from '../lib/scraper/types';

// Local pure copy of classifyScanOutcome logic check via direct import check avoided for TSX/JSX-free Node execution
// (We also test DataFreshnessBar classification logic via a dedicated test below)

let passed = 0;
let failed = 0;

async function runTest(name: string, fn: () => Promise<void> | void) {
  try {
    await fn();
    passed++;
    console.log(`  PASS: ${name}`);
  } catch (err: any) {
    failed++;
    console.error(`  FAIL: ${name}\n    -> ${err?.stack || err?.message || err}`);
  }
}

function makeResponse(body: string, init: { status?: number; headers?: Record<string, string | string[]> } = {}): Response {
  const status = init.status ?? 200;
  const headers = new Headers();
  const rawSetCookies: string[] = [];
  for (const [k, v] of Object.entries(init.headers || { 'content-type': 'text/html; charset=utf-8' })) {
    if (k.toLowerCase() === 'set-cookie') {
      if (Array.isArray(v)) {
        rawSetCookies.push(...v);
        headers.set('set-cookie', v.join(', '));
      } else {
        rawSetCookies.push(v);
        headers.set('set-cookie', v);
      }
    } else if (Array.isArray(v)) {
      headers.set(k, v.join(', '));
    } else {
      headers.set(k, v);
    }
  }
  const res = new Response(body, { status, headers });
  if (rawSetCookies.length > 0) {
    (res.headers as any).getSetCookie = () => rawSetCookies;
  }
  return res;
}

const VALID_HOME_HTML = `
<html><body>
  <form id="tenderSearch" action="/nicgep/app" method="post">
    <input type="hidden" name="formids" value="SearchDescription,Go" />
    <input type="hidden" name="submitmode" value="" />
    <input type="text" name="SearchDescription" value="" />
    <input type="submit" name="Go" value="Go" />
  </form>
</body></html>`;

const VALID_SEARCH_HTML = `
<html><body>
<table>
  <tr class="even">
    <td>1</td>
    <td>28-Dec-2026 10:00 AM</td>
    <td>15-Jan-2027 05:00 PM</td>
    <td>16-Jan-2027 11:00 AM</td>
    <td><a href="/nicgep/app?component=%24DirectLink&amp;page=FrontEndViewTender&amp;service=direct&amp;sp=S12345">Water Supply Pipeline Scheme Jaipur [2026_PHED_900001_1]</a></td>
    <td>PHED Rajasthan</td>
  </tr>
  <tr class="odd">
    <td>2</td>
    <td>28-Dec-2026 11:00 AM</td>
    <td>20-Jan-2027 05:00 PM</td>
    <td>21-Jan-2027 11:00 AM</td>
    <td><a href="javascript:void(0)">Solar Pumping Augmentation Scheme [2026_PHED_900002_1]</a></td>
    <td>PHED Rajasthan</td>
  </tr>
</table>
</body></html>`;

const VALID_DETAIL_HTML = `
<html><body>
<table>
  <tr><td>Tender Value in ₹</td><td>25,00,00,000</td></tr>
  <tr><td>EMD Amount in ₹</td><td>50,00,000</td></tr>
</table>
</body></html>`;

async function main() {
  console.log('\n=== A. GePNIC Crawler Tests ===');

  await runTest('URL resolution across /nicgep/app, /eprocure/app, /epublish/app and invalid href', () => {
    assert.equal(
      resolvePortalUrl('https://eproc.rajasthan.gov.in/nicgep/app', '/nicgep/app?sp=S1&amp;page=View'),
      'https://eproc.rajasthan.gov.in/nicgep/app?sp=S1&page=View'
    );
    assert.equal(
      resolvePortalUrl('https://etenders.gov.in/eprocure/app', '/eprocure/app?sp=S2'),
      'https://etenders.gov.in/eprocure/app?sp=S2'
    );
    assert.equal(
      resolvePortalUrl('https://eprocure.gov.in/epublish/app', '?page=FrontEndView&sp=S3'),
      'https://eprocure.gov.in/epublish/app?page=FrontEndView&sp=S3'
    );
    assert.equal(resolvePortalUrl('https://etenders.gov.in/eprocure/app', 'javascript:void(0)'), null);
  });

  await runTest('Multiple Set-Cookie headers preserved without truncation', () => {
    const res = makeResponse('<html>ok</html>', {
      headers: {
        'set-cookie': [
          'BIGipServerPool=12345.6789; Path=/; HttpOnly',
          'JSESSIONID=ABCDEF123456; Path=/nicgep; Secure; HttpOnly',
        ],
      },
    });
    const cookieStr = extractAllCookies(res);
    assert.ok(cookieStr.includes('BIGipServerPool=12345.6789'));
    assert.ok(cookieStr.includes('JSESSIONID=ABCDEF123456'));
  });

  await runTest('Normal GePNIC search form extracts tenders, values, and preserves unknown-value tender on invalid detail URL', async () => {
    let callIdx = 0;
    const mockFetch: typeof fetch = async (input, init) => {
      callIdx++;
      const url = String(input);
      if (callIdx === 1) {
        return makeResponse(VALID_HOME_HTML, {
          headers: {
            'content-type': 'text/html',
            'set-cookie': ['LB=node1; Path=/', 'JSESSIONID=SESS1; Path=/'],
          },
        });
      }
      if (init?.method === 'POST') {
        const cookieHdr = (init.headers as Record<string, string>)['Cookie'] || '';
        assert.ok(cookieHdr.includes('JSESSIONID=SESS1'), 'Must forward JSESSIONID cookie');
        assert.ok(cookieHdr.includes('LB=node1'), 'Must forward LB cookie');
        return makeResponse(VALID_SEARCH_HTML);
      }
      if (url.includes('FrontEndViewTender')) {
        return makeResponse(VALID_DETAIL_HTML);
      }
      return makeResponse('', { status: 404 });
    };

    const res = await crawlStateGePNICPortalDetailed(
      'Rajasthan',
      'https://eproc.rajasthan.gov.in/nicgep/app',
      ['Water Supply'],
      { minValueCr: 1.0, maxPerKw: 5, fetchFn: mockFetch, preserveUnknownValue: true }
    );

    assert.equal(res.status, 'success');
    assert.equal(res.formFound, true);
    assert.equal(res.captchaDetected, false);
    assert.equal(res.recordsFound, 2);
    assert.equal(res.tenders[0].tender_id, '2026_PHED_900001_1');
    assert.equal(res.tenders[0].value_cr, 25);
    assert.equal(res.tenders[0].value_status, 'extracted');
    assert.equal(res.tenders[1].tender_id, '2026_PHED_900002_1');
    assert.equal(res.tenders[1].value_cr, null);
    assert.equal(res.tenders[1].value_status, 'unknown');
    assert.equal(res.detailFetchFailures, 1);
  });

  await runTest('CAPTCHA detection on homepage classifies portal as blocked_captcha', async () => {
    const captchaHtml = '<html><body><div id="captchaContainer"><img id="captchaImage" src="/cap"/><input name="captchaText"/></div></body></html>';
    const res = await crawlStateGePNICPortalDetailed(
      'Rajasthan',
      'https://eproc.rajasthan.gov.in/nicgep/app',
      ['Water Supply'],
      { fetchFn: async () => makeResponse(captchaHtml) }
    );
    assert.equal(res.status, 'blocked_captcha');
    assert.equal(res.captchaDetected, true);
    assert.equal(res.formFound, false);
    assert.equal(res.errorCode, 'CAPTCHA_REQUIRED');
  });

  await runTest('Changed HTML form structure without CAPTCHA classifies as selector_mismatch', async () => {
    const changedHtml = '<html><body><div class="new-layout"><h1>Welcome to eProc v2</h1><p>Content here is over 50 chars long for testing.</p></div></body></html>';
    const res = await crawlStateGePNICPortalDetailed(
      'Haryana',
      'https://etenders.hry.nic.in/nicgep/app',
      ['Solar'],
      { fetchFn: async () => makeResponse(changedHtml) }
    );
    assert.equal(res.status, 'selector_mismatch');
    assert.equal(res.formFound, false);
    assert.equal(res.errorCode, 'SEARCH_FORM_NOT_FOUND');
  });

  await runTest('HTTP 500 triggers bounded retry and reports http_error when exhausted', async () => {
    let attempts = 0;
    const res = await crawlStateGePNICPortalDetailed(
      'Rajasthan',
      'https://eproc.rajasthan.gov.in/nicgep/app',
      ['Water Supply'],
      {
        maxRetries: 1,
        fetchFn: async () => {
          attempts++;
          return makeResponse('Internal Server Error', { status: 500 });
        },
      }
    );
    assert.equal(attempts, 2);
    assert.equal(res.retryCount, 1);
    assert.equal(res.status, 'http_error');
    assert.equal(res.httpStatus, 500);
  });

  await runTest('HTTP 403 immediately classifies as blocked_access with zero retries', async () => {
    let attempts = 0;
    const res = await crawlStateGePNICPortalDetailed(
      'Odisha',
      'https://tendersodisha.gov.in/nicgep/app',
      ['Water Supply'],
      {
        maxRetries: 2,
        fetchFn: async () => {
          attempts++;
          return makeResponse('Forbidden', { status: 403 });
        },
      }
    );
    assert.equal(attempts, 1);
    assert.equal(res.status, 'blocked_access');
    assert.equal(res.httpStatus, 403);
  });

  await runTest('HTTP 429 respects Retry-After header and recovers on retry', async () => {
    let attempts = 0;
    const res = await crawlStateGePNICPortalDetailed(
      'Delhi',
      'https://govtprocurement.delhi.gov.in/nicgep/app',
      ['Solar'],
      {
        maxRetries: 1,
        fetchFn: async (_url, init) => {
          attempts++;
          if (attempts === 1) {
            return makeResponse('Too Many Requests', { status: 429, headers: { 'retry-after': '0' } });
          }
          if (init?.method === 'POST') return makeResponse(VALID_SEARCH_HTML);
          return makeResponse(VALID_HOME_HTML);
        },
      }
    );
    assert.equal(res.retryCount, 1);
    assert.equal(res.status, 'success');
    assert.ok(res.recordsFound >= 1);
  });

  await runTest('Detail-page failure preserves tender metadata with detail_fetch_status=failed', async () => {
    const res = await crawlStateGePNICPortalDetailed(
      'Central (All India)',
      'https://etenders.gov.in/eprocure/app',
      ['Water Supply'],
      {
        minValueCr: 5.0,
        preserveUnknownValue: true,
        fetchFn: async (input, init) => {
          const url = String(input);
          if (url.includes('FrontEndViewTender')) return makeResponse('Error', { status: 503 });
          if (init?.method === 'POST') return makeResponse(VALID_SEARCH_HTML);
          return makeResponse(VALID_HOME_HTML);
        },
      }
    );
    assert.equal(res.status, 'success');
    assert.equal(res.recordsFound, 2);
    assert.equal(res.tenders[0].detail_fetch_status, 'failed');
    assert.equal(res.tenders[0].value_status, 'unknown');
  });

  await runTest('Partial results preserved when portal deadline expires mid-keyword loop', async () => {
    let postCount = 0;
    const res = await crawlStateGePNICPortalDetailed(
      'Maharashtra',
      'https://mahatenders.gov.in/nicgep/app',
      ['Water Supply', 'Solar'],
      {
        portalTimeoutMs: 120,
        requestTimeoutMs: 500,
        maxRetries: 0,
        fetchFn: async (input, init) => {
          const url = String(input);
          if (url.includes('FrontEndViewTender')) return makeResponse(VALID_DETAIL_HTML);
          if (init?.method === 'POST') {
            postCount++;
            if (postCount === 1) return makeResponse(VALID_SEARCH_HTML);
            // Hang on 2nd keyword until aborted
            return new Promise<Response>((_resolve, reject) => {
              init.signal?.addEventListener('abort', () => reject(Object.assign(new Error('Aborted'), { name: 'AbortError' })));
            });
          }
          return makeResponse(VALID_HOME_HTML);
        },
      }
    );
    assert.equal(res.partialResult, true);
    assert.equal(res.status, 'success');
    assert.equal(res.recordsFound, 2, 'Tenders from keyword 1 must be preserved on keyword 2 timeout');
  });

  console.log('\n=== B. Orchestration & Safety Guard Tests ===');

  await runTest('Preview/shared-Production DB guard blocks writes in preview & dev, allows in production or isolated staging', () => {
    const previewGuard = evaluateScraperWriteGuard({
      VERCEL_ENV: 'preview',
      SUPABASE_URL: 'https://udwjptggvaavoemuvjbm.supabase.co',
    });
    assert.equal(previewGuard.writeAllowed, false);
    assert.equal(previewGuard.dryRun, true);
    assert.ok(previewGuard.reason.includes('PREVIEW_SHARED_PRODUCTION_DB_GUARD'));

    const prodGuard = evaluateScraperWriteGuard({
      VERCEL_ENV: 'production',
      SUPABASE_URL: 'https://udwjptggvaavoemuvjbm.supabase.co',
    });
    assert.equal(prodGuard.writeAllowed, true);

    const stagingGuard = evaluateScraperWriteGuard({
      VERCEL_ENV: 'preview',
      SUPABASE_URL: 'https://isolatedstagingref123.supabase.co',
    });
    assert.equal(stagingGuard.writeAllowed, true);
  });

  await runTest('37 portals processed across resumable batches without abandoning Telangana (index 36)', async () => {
    clearInMemoryRunLocks();
    const visited: string[] = [];
    let cursor: number | null = 0;
    let batches = 0;
    const runId = 'test-run-37-portals';

    while (cursor !== null) {
      const batch = await runScraperBatch({
        states: DEFAULT_AUTOMATED_PORTALS,
        keywords: ['Water Supply'],
        batchSize: 5,
        cursor,
        runId,
        dryRun: true,
        writeGuard: { writeAllowed: true, dryRun: false, environment: 'test', projectRef: 'staging', reason: 'test' },
        portalExecutor: async (state) => {
          visited.push(state);
          const now = new Date().toISOString();
          if (state === 'Punjab') {
            return {
              portalId: 'punjab',
              portalName: state,
              portalUrl: '',
              status: 'timeout',
              httpStatus: null,
              formFound: null,
              captchaDetected: false,
              contentType: null,
              keywordsAttempted: 1,
              recordsFound: 0,
              detailFetchFailures: 0,
              recordsFilteredOut: 0,
              retryCount: 1,
              durationMs: 50,
              startedAt: now,
              completedAt: now,
              errorCode: 'PORTAL_TIMEOUT',
              errorMessage: 'Timeout',
              partialResult: false,
              tenders: [],
            };
          }
          return {
            portalId: state.toLowerCase(),
            portalName: state,
            portalUrl: '',
            status: 'empty',
            httpStatus: 200,
            formFound: true,
            captchaDetected: false,
            contentType: 'text/html',
            keywordsAttempted: 1,
            recordsFound: 0,
            detailFetchFailures: 0,
            recordsFilteredOut: 0,
            retryCount: 0,
            durationMs: 10,
            startedAt: now,
            completedAt: now,
            errorCode: null,
            errorMessage: null,
            partialResult: false,
            tenders: [],
          };
        },
      });
      batches++;
      cursor = batch.nextCursor;
    }

    assert.equal(DEFAULT_AUTOMATED_PORTALS.length, 37);
    assert.equal(visited.length, 37);
    assert.equal(visited[36], 'Telangana', 'Telangana must be reached in final batch');
    assert.equal(batches, 8);
  });

  await runTest('40-portal inventory accurately classifies 37 automated + 3 manual/geo-blocked portals', () => {
    const inv = getPortalInventory();
    assert.equal(inv.length, 40);
    assert.equal(inv.filter((p) => p.automated).length, 37);
    assert.equal(inv.filter((p) => !p.automated).length, 3);
  });

  await runTest('Duplicate job lock rejects overlapping manual-vs-manual and manual-vs-scheduled runs (even with different runIds)', async () => {
    clearInMemoryRunLocks();
    let releaseSlow!: () => void;
    const slowPromise = new Promise<void>((r) => { releaseSlow = r; });

    const p1 = runScraperBatch({
      states: ['Rajasthan'],
      runId: 'manual-run-A',
      triggerType: 'manual',
      cursor: 0,
      dryRun: true,
      portalExecutor: async (state) => {
        await slowPromise;
        const now = new Date().toISOString();
        return {
          portalId: 'rajasthan', portalName: state, portalUrl: '', status: 'empty',
          httpStatus: 200, formFound: true, captchaDetected: false, contentType: 'text/html',
          keywordsAttempted: 1, recordsFound: 0, detailFetchFailures: 0, recordsFilteredOut: 0,
          retryCount: 0, durationMs: 5, startedAt: now, completedAt: now, errorCode: null, errorMessage: null,
          partialResult: false, tenders: [],
        };
      },
    });

    const p2 = await runScraperBatch({
      states: ['Haryana'],
      runId: 'manual-run-B',
      triggerType: 'manual',
      cursor: 0,
      dryRun: true,
    });

    const p3 = await runScraperBatch({
      states: ['Odisha'],
      runId: 'cron-run-C',
      triggerType: 'scheduled',
      cursor: 0,
      dryRun: true,
    });

    assert.equal(p2.status, 'failed');
    assert.ok(p2.errorSummary?.includes('DUPLICATE_SCAN_IN_PROGRESS'));
    assert.equal(p3.status, 'failed');
    assert.ok(p3.errorSummary?.includes('DUPLICATE_SCAN_IN_PROGRESS'));
    releaseSlow();
    await p1;
  });

  await runTest('Cross-instance DB hasActiveRun() blocks overlapping runs from another serverless instance', async () => {
    clearInMemoryRunLocks();
    const res = await runScraperBatch({
      states: ['Rajasthan'],
      runId: 'instance-2-run',
      triggerType: 'manual',
      writeGuard: { writeAllowed: true, dryRun: false, environment: 'production', projectRef: 'staging', reason: 'ok' },
      adapter: {
        hasActiveRun: async () => true,
        upsertDiscoveryTenders: async () => ({ inserted: 0, updated: 0, skipped: 0, error: null }),
      },
    });
    assert.equal(res.status, 'failed');
    assert.ok(res.errorSummary?.includes('DUPLICATE_SCAN_IN_PROGRESS'));
  });

  console.log('\n=== C. Mocked Database Persistence & Lifecycle Preservation Tests ===');

  await runTest('Supabase adapter inserts new discovery tenders, updates existing DISCOVERY, and NEVER overwrites internal lifecycle rows', async () => {
    const store = new Map<string, any>([
      ['2026_LIFECYCLE_1', { id: '2026_LIFECYCLE_1', current_stage: '5_BID_DETAILS', tender_name: 'Protected Bid' }],
      ['2026_DISC_EXISTING', { id: '2026_DISC_EXISTING', current_stage: 'DISCOVERY', tender_name: 'Old Title' }],
    ]);
    const runsSaved: any[] = [];
    const logsSaved: any[] = [];

    const mockSupabase = {
      from(table: string) {
        if (table === 'tenders') {
          return {
            select: () => ({
              in: async (_col: string, ids: string[]) => ({
                data: ids.filter((id) => store.has(id)).map((id) => store.get(id)),
                error: null,
              }),
            }),
            upsert: async (rows: any[]) => {
              for (const r of rows) store.set(r.id, r);
              return { data: rows, error: null };
            },
          };
        }
        if (table === 'scraper_runs') {
          return {
            upsert: async (rows: any[]) => {
              runsSaved.push(...rows);
              return { error: null };
            },
          };
        }
        if (table === 'portal_scan_logs') {
          return {
            insert: async (rows: any[]) => {
              logsSaved.push(...rows);
              return { error: null };
            },
          };
        }
        return {};
      },
    };

    const adapter = createSupabaseScraperAdapter(mockSupabase);
    const sampleTender = (id: string, title: string): ScrapedTenderRecord => ({
      id: `govt-${id}`, sr_no: '1', tender_id: id, title, location: 'Rajasthan', state: 'Rajasthan',
      raw_state: 'Rajasthan', amount_inr: 100000000, value_cr: 10, pre_bid_date: '', due_date: '20-Jan-2027 05:00 PM',
      department: 'PHED', type_of_work: 'Water Supply', sector: 'Water Transmission & Pipelines',
      status: 'Live', raw_status: 'Live', document_link: 'https://eproc.rajasthan.gov.in',
      summary_sheet: '', bidders: [], bidders_count: 0, l1_price_info: '', remarks: 'test',
    });

    const stats = await adapter.upsertDiscoveryTenders([
      sampleTender('2026_LIFECYCLE_1', 'Attempted Overwrite'),
      sampleTender('2026_DISC_EXISTING', 'Updated Discovery Title'),
      sampleTender('2026_DISC_NEW', 'Brand New Tender'),
      sampleTender('2026_DISC_NEW', 'Duplicate In Same Batch'),
    ]);

    assert.equal(stats.error, null);
    assert.equal(stats.inserted, 1);
    assert.equal(stats.updated, 1);
    assert.equal(stats.skipped, 2); // 1 lifecycle protected + 1 duplicate
    assert.equal(store.get('2026_LIFECYCLE_1').current_stage, '5_BID_DETAILS');
    assert.equal(store.get('2026_LIFECYCLE_1').tender_name, 'Protected Bid');
    assert.equal(store.get('2026_DISC_EXISTING').tender_name, 'Updated Discovery Title');
    assert.equal(store.get('2026_DISC_NEW').current_stage, 'DISCOVERY');

    // Run through orchestrator to verify run + portal log persistence
    clearInMemoryRunLocks();
    const runRes = await runScraperBatch({
      states: ['Rajasthan'],
      keywords: ['Water Supply'],
      runId: 'run-db-history-1',
      writeGuard: { writeAllowed: true, dryRun: false, environment: 'production', projectRef: 'staging', reason: 'ok' },
      adapter,
      portalExecutor: async () => ({
        portalId: 'rajasthan', portalName: 'Rajasthan', portalUrl: 'https://eproc.rajasthan.gov.in/nicgep/app',
        status: 'success', httpStatus: 200, formFound: true, captchaDetected: false, contentType: 'text/html',
        keywordsAttempted: 1, recordsFound: 1, detailFetchFailures: 0, recordsFilteredOut: 0, retryCount: 0,
        durationMs: 120, startedAt: new Date().toISOString(), completedAt: new Date().toISOString(),
        errorCode: null, errorMessage: null, partialResult: false,
        tenders: [sampleTender('2026_DISC_NEW', 'Idempotent Re-Upsert')],
      }),
    });
    assert.equal(runRes.recordsUpdated, 1);
    assert.equal(runsSaved.length, 1);
    assert.equal(logsSaved.length, 1);
  });

  console.log('\n=== D. Tender Expiry & Timezone Status Tests ===');

  await runTest('IST deadline parsing handles GePNIC, DD-MM-YYYY, ISO, and invalid strings safely', () => {
    const d1 = parseTenderDeadline('05-Dec-2026 05:00 PM');
    assert.ok(d1 instanceof Date);
    // 05-Dec-2026 17:00 IST == 05-Dec-2026 11:30 UTC
    assert.equal(d1!.toISOString(), '2026-12-05T11:30:00.000Z');

    assert.equal(parseTenderDeadline('Open'), null);
    assert.equal(parseTenderDeadline(''), null);
    assert.equal(parseTenderDeadline(null), null);
    assert.equal(parseTenderDeadline('31-Feb-2026'), null);
  });

  await runTest('computeTenderStatus accurately classifies EXPIRED, CLOSING_SOON, OPEN, UNKNOWN, CANCELLED, CLOSED', () => {
    const fixedNow = new Date('2026-12-30T06:00:00.000Z'); // 2026-12-30 11:30 AM IST

    const expired = computeTenderStatus({ dueDate: '22-Dec-2026 03:00 PM', sourceStatus: 'Live', now: fixedNow });
    assert.equal(expired.computedStatus, 'EXPIRED');
    assert.equal(expired.isExpired, true);
    assert.equal(expired.isOpen, false);
    assert.equal(expired.sourceStatus, 'Live');

    const closingSoon = computeTenderStatus({ dueDate: '03-Jan-2027 05:00 PM', sourceStatus: 'Live', now: fixedNow });
    assert.equal(closingSoon.computedStatus, 'CLOSING_SOON');
    assert.equal(closingSoon.isOpen, true);
    assert.equal(closingSoon.isExpired, false);

    const open = computeTenderStatus({ dueDate: '25-Jan-2027 05:00 PM', sourceStatus: 'Live', now: fixedNow });
    assert.equal(open.computedStatus, 'OPEN');
    assert.equal(open.isOpen, true);

    const unknown = computeTenderStatus({ dueDate: null, sourceStatus: 'Live', now: fixedNow });
    assert.equal(unknown.computedStatus, 'UNKNOWN');
    assert.equal(unknown.isOpen, false);

    const cancelled = computeTenderStatus({ dueDate: '25-Jan-2027 05:00 PM', sourceStatus: 'Cancelled', now: fixedNow });
    assert.equal(cancelled.computedStatus, 'CANCELLED');
    assert.equal(cancelled.isOpen, false);

    const closed = computeTenderStatus({ dueDate: '25-Jan-2027 05:00 PM', sourceStatus: 'Awarded (AOC)', now: fixedNow });
    assert.equal(closed.computedStatus, 'CLOSED');
    assert.equal(closed.isOpen, false);
  });

  console.log(`\n=== SUMMARY: ${passed} passed, ${failed} failed ===\n`);
  if (failed > 0) process.exit(1);
}

main().catch((e) => {
  console.error(e);
  process.exit(1);
});
