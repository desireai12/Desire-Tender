import assert from 'node:assert/strict';
import { STATE_PORTALS } from '../lib/gepnic-crawler';
import {
  SHPP_BASE_URL,
  SHPP_BID_DETAIL_ENDPOINT,
  SHPP_DEFAULT_MAX_PAGES,
  SHPP_DEFAULT_PAGE_SIZE,
  SHPP_MAX_PAGE_SIZE,
  SHPP_PUBLISHED_TENDERS_ENDPOINT,
  buildShppDetailUrl,
  crawlRajasthanShppPortalDetailed,
  normalizeShppTenderId,
  parseShppAmount,
} from '../lib/rajasthan-shpp-crawler';
import {
  DEFAULT_AUTOMATED_PORTALS,
  createSupabaseScraperAdapter,
  getPortalInventory,
} from '../lib/scraper/orchestrator';
import { computeTenderStatus, parseTenderDeadline } from '../lib/scraper/tenderExpiry';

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

function makeJsonResponse(body: any, status: number = 200, extraHeaders: Record<string, string> = {}): Response {
  const text = typeof body === 'string' ? body : JSON.stringify(body);
  return new Response(text, {
    status,
    headers: { 'content-type': 'application/json', ...extraHeaders },
  });
}

// Saved realistic fixtures matching live shpp.rajasthan.gov.in publishedTenders schema
const PAGE_0_FIXTURE = {
  message: 'Published tenders fetched successfully',
  msgStatus: 'S',
  statusCode: 200,
  result: {
    bidTypeId: '4',
    combinedRecordCount: 4,
    shppRecordCount: 4,
    pageNumber: 0,
    pageSize: 2,
    publishedTenders: [
      {
        bidAmount: '253255600',
        bidOpeningDate: '2027-01-12T14:00:00',
        bidSubmissionEndDate: '2027-01-11T13:00:00',
        departmentName: 'PHED Rajasthan, Jaipur',
        officeName: 'Chief Engineer (Rural), PHED Jaipur',
        officeAddress: 'Jal Bhawan, Jaipur',
        procurementMethodValue: 'Open Competitive Bidding',
        procurementType: 'Works',
        publishedDate: '2026-12-30T17:00:00',
        status: '143',
        tenderCode: 'Works/2026-27/0001/155',
        tenderRef: 'Works/2026-27/0001/155',
        titleName: 'Jal Jeevan Mission Water Supply Augmentation Scheme Jaipur',
        bidKey: '998877',
      },
      {
        bidAmount: null,
        bidSubmissionEndDate: null,
        departmentName: 'RIICO Jaipur',
        officeName: 'Unit Office Mandore',
        procurementType: 'Works',
        publishedDate: '2026-12-30T10:00:00',
        status: '143',
        tenderCode: 'Works/2026-27/0054/4177',
        tenderRef: 'Works/2026-27/0054/4177',
        titleName: 'Solar Pumping & STP Sewage Treatment Plant at Mandore',
        bidKey: '776655',
      },
    ],
  },
};

const PAGE_1_FIXTURE = {
  message: 'Published tenders fetched successfully',
  msgStatus: 'S',
  statusCode: 200,
  result: {
    bidTypeId: '4',
    combinedRecordCount: 4,
    shppRecordCount: 4,
    pageNumber: 1,
    pageSize: 2,
    publishedTenders: [
      // Duplicate of page 0 item
      {
        bidAmount: '253255600',
        bidSubmissionEndDate: '2027-01-11T13:00:00',
        departmentName: 'PHED Rajasthan, Jaipur',
        procurementType: 'Works',
        publishedDate: '2026-12-30T17:00:00',
        status: '143',
        tenderCode: 'Works/2026-27/0001/155',
        titleName: 'Jal Jeevan Mission Water Supply Augmentation Scheme Jaipur',
      },
      // Missing value & missing deadline (no bidKey -> detail skipped)
      {
        bidAmount: '',
        bidSubmissionEndDate: '',
        departmentName: 'RUDSICO Jaipur',
        procurementType: 'Works',
        publishedDate: '2026-12-30T11:00:00',
        status: '143',
        tenderCode: 'Works/2026-27/0099/8821',
        titleName: 'Turnkey Sewerage & Water Supply Distribution Network Alwar',
      },
    ],
  },
};

const BID_DETAIL_FIXTURE = {
  msgStatus: 'S',
  result: {
    bidAmount: '145000000',
    bidSubmissionEndDate: '2027-01-20T18:00:00',
    bidPublishDate: '2026-12-30T10:00:00',
  },
};

async function main() {
  console.log('\n=== Rajasthan SHPP Dedicated Adapter Tests ===');

  await runTest('1. Inventory & routing: Rajasthan represented ONCE via rajasthan_shpp and removed from GePNIC STATE_PORTALS', () => {
    assert.equal(STATE_PORTALS['Rajasthan'], undefined, 'Old Rajasthan GePNIC must be removed from STATE_PORTALS');
    const inv = getPortalInventory();
    assert.equal(inv.length, 40, 'Total portal inventory remains 40');
    assert.equal(inv.filter((p) => p.automated).length, 37, 'Automated portals remain 37');
    const rajEntries = inv.filter((p) => p.name === 'Rajasthan');
    assert.equal(rajEntries.length, 1, 'Rajasthan must appear exactly once');
    assert.equal(rajEntries[0].adapter, 'rajasthan_shpp');
    assert.equal(rajEntries[0].url, `${SHPP_BASE_URL}/`);
    assert.equal(DEFAULT_AUTOMATED_PORTALS.filter((s) => s === 'Rajasthan').length, 1);
  });

  await runTest('2. Tender ID normalization, detail URL encoding, and amount parsing', () => {
    assert.equal(normalizeShppTenderId({ tenderCode: 'Works/2026-27/0001/155' }), 'SHPP_Works_2026-27_0001_155');
    assert.equal(normalizeShppTenderId({}), null);
    assert.ok(buildShppDetailUrl({ bidKey: '998877' }).startsWith(`${SHPP_BASE_URL}/bid-detail/`));
    assert.equal(buildShppDetailUrl({}), `${SHPP_BASE_URL}/latest-bids-search`);
    assert.deepEqual(parseShppAmount('253255600'), { amountInr: 253255600, valueCr: 25.33, valueStatus: 'extracted' });
    assert.deepEqual(parseShppAmount(null), { amountInr: null, valueCr: null, valueStatus: 'unknown' });
  });

  await runTest('3-7. Search, pagination, detail enrichment, missing value/deadline preservation, and duplicate removal', async () => {
    const pagesRequested: number[] = [];
    let detailCalls = 0;

    const mockFetch: typeof fetch = async (input, init) => {
      const url = String(input);
      if (url === SHPP_PUBLISHED_TENDERS_ENDPOINT) {
        const body = JSON.parse(String(init?.body || '{}'));
        pagesRequested.push(body.pageNumber);
        if (body.pageNumber === 0) return makeJsonResponse(PAGE_0_FIXTURE);
        if (body.pageNumber === 1) return makeJsonResponse(PAGE_1_FIXTURE);
        return makeJsonResponse({ msgStatus: 'S', result: { combinedRecordCount: 4, publishedTenders: [] } });
      }
      if (url === SHPP_BID_DETAIL_ENDPOINT) {
        detailCalls++;
        return makeJsonResponse(BID_DETAIL_FIXTURE);
      }
      return makeJsonResponse({ error: 'unexpected' }, 404);
    };

    const res = await crawlRajasthanShppPortalDetailed(
      ['Water Supply', 'Solar', 'STP or treatment', 'Turnkey'],
      { pageSize: 2, maxPages: 3, minValueCr: 1.0, preserveUnknownValue: true, fetchFn: mockFetch }
    );

    assert.equal(res.status, 'success');
    assert.equal(res.portalId, 'rajasthan-shpp');
    assert.deepEqual(pagesRequested, [0, 1]);
    assert.equal(detailCalls, 1, 'Should enrich missing amount/deadline via getbiddetails');
    assert.equal(res.recordsFound, 3, 'Should extract 3 unique tenders (1 duplicate skipped)');

    // Record 0: extracted directly from listing
    assert.equal(res.tenders[0].tender_id, 'SHPP_Works_2026-27_0001_155');
    assert.equal(res.tenders[0].value_cr, 25.33);
    assert.equal(res.tenders[0].value_status, 'extracted');

    // Record 1: enriched from getbiddetails
    assert.equal(res.tenders[1].tender_id, 'SHPP_Works_2026-27_0054_4177');
    assert.equal(res.tenders[1].value_cr, 14.5);
    assert.equal(res.tenders[1].due_date, '2027-01-20T18:00:00');
    assert.equal(res.tenders[1].detail_fetch_status, 'ok');

    // Record 2: missing value & missing deadline preserved safely
    assert.equal(res.tenders[2].tender_id, 'SHPP_Works_2026-27_0099_8821');
    assert.equal(res.tenders[2].value_cr, null);
    assert.equal(res.tenders[2].value_status, 'unknown');
    assert.equal(res.tenders[2].due_date, '');
    const statusMissingDeadline = computeTenderStatus({
      dueDate: res.tenders[2].due_date,
      sourceStatus: res.tenders[2].status,
    });
    assert.equal(statusMissingDeadline.computedStatus, 'UNKNOWN', 'Missing deadline must map to UNKNOWN, never OPEN');
  });

  await runTest('8. HTTP 500 triggers bounded retry and reports http_error when exhausted', async () => {
    let attempts = 0;
    const res = await crawlRajasthanShppPortalDetailed(['Water Supply'], {
      maxRetries: 1,
      fetchFn: async () => {
        attempts++;
        return makeJsonResponse({ error: 'server error' }, 500);
      },
    });
    assert.equal(attempts, 2);
    assert.equal(res.retryCount, 1);
    assert.equal(res.status, 'http_error');
    assert.equal(res.httpStatus, 500);
  });

  await runTest('9. HTTP 403 classifies immediately as blocked_access with 0 retries', async () => {
    let attempts = 0;
    const res = await crawlRajasthanShppPortalDetailed(['Water Supply'], {
      maxRetries: 2,
      fetchFn: async () => {
        attempts++;
        return makeJsonResponse('Forbidden', 403);
      },
    });
    assert.equal(attempts, 1);
    assert.equal(res.status, 'blocked_access');
    assert.equal(res.httpStatus, 403);
  });

  await runTest('10. CAPTCHA HTML response classifies as blocked_captcha', async () => {
    const res = await crawlRajasthanShppPortalDetailed(['Water Supply'], {
      fetchFn: async () =>
        new Response('<html><body><div id="captchaImage">Enter Captcha</div></body></html>', {
          status: 200,
          headers: { 'content-type': 'text/html' },
        }),
    });
    assert.equal(res.status, 'blocked_captcha');
    assert.equal(res.captchaDetected, true);
    assert.equal(res.errorCode, 'CAPTCHA_REQUIRED');
  });

  await runTest('11-12. Timeout on page 1 reports timeout; timeout on page 2 preserves partial results from page 1', async () => {
    const timeoutRes = await crawlRajasthanShppPortalDetailed(['Water Supply'], {
      portalTimeoutMs: 60,
      requestTimeoutMs: 500,
      maxRetries: 0,
      fetchFn: async (_url, init) =>
        new Promise<Response>((_resolve, reject) => {
          init?.signal?.addEventListener('abort', () =>
            reject(Object.assign(new Error('Aborted'), { name: 'AbortError' }))
          );
        }),
    });
    assert.equal(timeoutRes.status, 'timeout');
    assert.equal(timeoutRes.recordsFound, 0);

    const partialRes = await crawlRajasthanShppPortalDetailed(['Water Supply', 'Solar'], {
      pageSize: 2,
      maxPages: 3,
      portalTimeoutMs: 120,
      requestTimeoutMs: 500,
      maxRetries: 0,
      fetchBidDetails: false,
      fetchFn: async (_url, init) => {
        const body = JSON.parse(String(init?.body || '{}'));
        if (body.pageNumber === 0) return makeJsonResponse(PAGE_0_FIXTURE);
        return new Promise<Response>((_resolve, reject) => {
          init?.signal?.addEventListener('abort', () =>
            reject(Object.assign(new Error('Aborted'), { name: 'AbortError' }))
          );
        });
      },
    });
    assert.equal(partialRes.partialResult, true);
    assert.equal(partialRes.status, 'success');
    assert.equal(partialRes.recordsFound, 2, 'Page 0 tenders must be preserved on page 1 timeout');
  });

  await runTest('13. Date & IST timezone normalization on SHPP ISO-without-offset timestamps', () => {
    const parsed = parseTenderDeadline('2027-01-11T13:00:00');
    assert.ok(parsed instanceof Date);
    // 2027-01-11 13:00 IST == 2027-01-11 07:30 UTC
    assert.equal(parsed!.toISOString(), '2027-01-11T07:30:00.000Z');
    const st = computeTenderStatus({
      dueDate: '2027-01-11T13:00:00',
      sourceStatus: 'Live',
      now: new Date('2026-12-30T10:00:00.000Z'),
    });
    assert.equal(st.computedStatus, 'OPEN');
    assert.equal(st.isOpen, true);
  });

  await runTest('14. Database mapping persists SHPP tenders cleanly and preserves lifecycle rows', async () => {
    const res = await crawlRajasthanShppPortalDetailed(['Water Supply'], {
      pageSize: 2,
      maxPages: 1,
      fetchBidDetails: false,
      fetchFn: async () => makeJsonResponse(PAGE_0_FIXTURE),
    });

    const dbRows = new Map<string, any>([
      ['SHPP_Works_2026-27_0001_155', { id: 'SHPP_Works_2026-27_0001_155', current_stage: '3_COST_ESTIMATION', tender_name: 'Lifecycle Protected' }],
    ]);

    const mockSupabase = {
      from: () => ({
        select: () => ({
          in: async (_c: string, ids: string[]) => ({
            data: ids.filter((id) => dbRows.has(id)).map((id) => dbRows.get(id)),
            error: null,
          }),
        }),
        upsert: async (rows: any[]) => {
          for (const r of rows) dbRows.set(r.id, r);
          return { data: rows, error: null };
        },
      }),
    };

    const adapter = createSupabaseScraperAdapter(mockSupabase);
    const stats = await adapter.upsertDiscoveryTenders(res.tenders);
    assert.equal(stats.error, null);
    assert.equal(stats.skipped, 1, 'Protected lifecycle row must be skipped');
    assert.equal(dbRows.get('SHPP_Works_2026-27_0001_155').current_stage, '3_COST_ESTIMATION');
  });

  await runTest('15. Pagination defaults: pageSize=400, maxPageSize=500, maxPages=1, initial pageNumber=0', async () => {
    assert.equal(SHPP_DEFAULT_PAGE_SIZE, 400);
    assert.equal(SHPP_MAX_PAGE_SIZE, 500);
    assert.equal(SHPP_DEFAULT_MAX_PAGES, 1);

    const requests: Array<{ pageNumber: number; pageSize: number }> = [];
    const res = await crawlRajasthanShppPortalDetailed([], {
      fetchBidDetails: false,
      fetchFn: async (_url, init) => {
        const body = JSON.parse(String(init?.body || '{}'));
        requests.push({ pageNumber: body.pageNumber, pageSize: body.pageSize });
        return makeJsonResponse({
          msgStatus: 'S',
          result: {
            combinedRecordCount: 2,
            shppRecordCount: 2,
            pageNumber: body.pageNumber,
            pageSize: body.pageSize,
            publishedTenders: PAGE_0_FIXTURE.result.publishedTenders,
          },
        });
      },
    });

    assert.equal(requests.length, 1, 'Default maxPages=1 should make exactly 1 request');
    assert.equal(requests[0].pageNumber, 0, 'Initial request must use pageNumber 0');
    assert.equal(requests[0].pageSize, 400, 'Default pageSize must be 400');
    assert.equal(res.partialResult, false);
    assert.equal(res.recordsFound, 2);
  });

  await runTest('16. Page size clamping: requested pageSize above 500 is clamped to SHPP_MAX_PAGE_SIZE (500)', async () => {
    const requestedSizes: number[] = [];
    await crawlRajasthanShppPortalDetailed([], {
      pageSize: 999,
      fetchBidDetails: false,
      fetchFn: async (_url, init) => {
        const body = JSON.parse(String(init?.body || '{}'));
        requestedSizes.push(body.pageSize);
        return makeJsonResponse({
          msgStatus: 'S',
          result: { combinedRecordCount: 0, publishedTenders: [] },
        });
      },
    });
    assert.deepEqual(requestedSizes, [500], 'pageSize must never exceed 500');
  });

  await runTest('17. Full single-response 351-record ingestion & regression against 50-record cutoff', async () => {
    const syntheticItems = Array.from({ length: 351 }, (_, i) => ({
      tenderCode: `Works/2026-27/SYN/${String(i + 1).padStart(4, '0')}`,
      titleName:
        i >= 50 && i < 65
          ? `Jal Jeevan Mission Water Supply Scheme District #${i + 1}`
          : `General Civil Maintenance Work #${i + 1}`,
      departmentName: 'PHED Rajasthan',
      officeName: 'Jaipur Division',
      bidAmount: i >= 50 && i < 65 ? String((i - 40) * 10000000) : '5000000', // >= 10 Cr for items 51-65, 0.5 Cr otherwise
      publishedDate: '2026-12-30T10:00:00',
      bidSubmissionEndDate: '2027-01-25T17:00:00',
      procurementType: 'Works',
      status: '143',
    }));
    // Append 3 duplicates of existing records to verify deduplication at scale
    const payloadWithDuplicates = [...syntheticItems, syntheticItems[0], syntheticItems[100], syntheticItems[350]];

    // Unfiltered pass: all 351 unique records must be processed (no 50-record or 15-record cutoff)
    const unfiltered = await crawlRajasthanShppPortalDetailed([], {
      minValueCr: 0,
      fetchBidDetails: false,
      fetchFn: async (_url, init) => {
        const body = JSON.parse(String(init?.body || '{}'));
        assert.equal(body.pageNumber, 0);
        assert.equal(body.pageSize, 400);
        return makeJsonResponse({
          msgStatus: 'S',
          result: {
            combinedRecordCount: 351,
            shppRecordCount: 351,
            publishedTenders: payloadWithDuplicates,
          },
        });
      },
    });
    assert.equal(unfiltered.status, 'success');
    assert.equal(unfiltered.partialResult, false);
    assert.equal(unfiltered.recordsFound, 351, 'All 351 unique records must be processed with 3 duplicates removed');

    // Filtered pass: tenders beyond index 50 (51..65) matching keyword & >= 1.0 Cr MUST be discovered
    const filtered = await crawlRajasthanShppPortalDetailed(
      ['Water Supply', 'Solar', 'STP or treatment', 'Turnkey', 'Augmentation', 'JJM'],
      {
        minValueCr: 1.0,
        fetchBidDetails: false,
        fetchFn: async () =>
          makeJsonResponse({
            msgStatus: 'S',
            result: {
              combinedRecordCount: 351,
              shppRecordCount: 351,
              publishedTenders: payloadWithDuplicates,
            },
          }),
      }
    );
    assert.equal(filtered.status, 'success');
    assert.equal(filtered.partialResult, false);
    assert.equal(filtered.recordsFound, 15, 'Must discover all 15 matching tenders located after record #50');
    assert.ok(
      filtered.tenders.some((t) => t.tender_id === 'SHPP_Works_2026-27_SYN_0065'),
      'Regression: must not stop after first 50 records'
    );
  });

  await runTest('18. Partial response detection: fewer returned records than combinedRecordCount flags partialResult=true', async () => {
    const partialRes = await crawlRajasthanShppPortalDetailed([], {
      pageSize: 400,
      maxPages: 1,
      fetchBidDetails: false,
      fetchFn: async () =>
        makeJsonResponse({
          msgStatus: 'S',
          result: {
            combinedRecordCount: 351,
            shppRecordCount: 351,
            publishedTenders: PAGE_0_FIXTURE.result.publishedTenders, // only 2 of 351 returned
          },
        }),
    });

    assert.equal(partialRes.recordsFound, 2);
    assert.equal(partialRes.partialResult, true, 'Partial response must NOT be reported as complete');
    assert.equal(partialRes.errorCode, 'PARTIAL_COVERAGE');
    assert.ok(partialRes.errorMessage?.includes('2 of 351'));
  });

  console.log(`\n=== SHPP SUMMARY: ${passed} passed, ${failed} failed ===\n`);
  if (failed > 0) process.exit(1);
}

main().catch((e) => {
  console.error(e);
  process.exit(1);
});
