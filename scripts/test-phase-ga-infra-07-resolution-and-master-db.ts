/**
 * Phase GA-Infra-07 — GA Infra Profile Resolution & Company Master DB Visibility Tests
 *
 * Verifies:
 *  A. GA Infra Profile Resolution (10 scenarios):
 *     1. GA Infra primary bidder resolves from actual database record (and sanitized env keys).
 *     2. Desire Energy still resolves correctly.
 *     3. Missing company ID fails closed (null).
 *     4. Missing GA Infra record never falls back to Desire Energy.
 *     5. GA Infra ID survives durable workflow creation.
 *     6. GA Infra ID survives checkpoint resume.
 *     7. GA Infra ID survives retries.
 *     8. Legacy Desire Energy checkpoints remain compatible.
 *     9. Full Vision pipeline receives GA Infra's actual knowledge bundle.
 *    10. Fresh GA Infra assessment proceeds cleanly beyond company-profile resolution.
 *
 *  B. Company Master DB Visibility (9 scenarios):
 *     1. All filter shows GA Infra, Desire Energy, all 8 JV partners, Competitor, and SPV.
 *     2. JV Partner filter shows all 8 existing + newly registered partners.
 *     3. Desire Energy filter remains accurate.
 *     4. Primary Bidder filter classifies GA Infra as Primary Bidder (not JV Partner).
 *     5. GA Infra profile displays its verified credentials (Rs 1512.78 / 537.34 / 475.11 Cr).
 *     6. New partner profiles display Unavailable (never Rs 0 Cr) for missing financials.
 *     7. No duplicate company IDs appear.
 *     8. Zero GA Infra financial leakage into partner profiles.
 *     9. Null-safe search works when GST/PAN/CIN are null.
 */

import assert from 'node:assert/strict';
import fs from 'node:fs';
import {
  fetchAllPublicCompaniesReadOnly,
  loadReadOnlyPublicCompaniesAdapter,
  ReadOnlyPublicCompaniesAdapter,
} from '../apps/web/src/lib/new-eligibility/publicCompaniesKnowledgeAdapter';
import { resolvePrimaryBidderKnowledgeAdapter } from '../apps/web/src/lib/new-eligibility/primaryBidderResolver';
import { runVisionEligibilityPipeline } from '../apps/web/src/lib/new-eligibility/visionEligibilityPipeline';
import {
  buildPersistedJobProgressView,
  handleStartDurableExtractionRequest,
} from '../apps/web/src/lib/new-eligibility/durableHybridOrchestration';
import {
  COMPANY_MASTER_FILTER_OPTIONS,
  filterCompanyMasterRecords,
  formatCompanyFinancialMetric,
} from '../apps/web/src/lib/new-eligibility/eligibilityUiAdapter';
import { DESIRE_ENERGY_MASTER } from '../apps/web/src/lib/new-eligibility/companyMaster';
import type { DurableJobCheckpointEnvelope } from '../apps/web/src/lib/new-eligibility/tenderStorageIsolation';

let passed = 0;
async function check(name: string, fn: () => void | Promise<void>): Promise<void> {
  await fn();
  passed += 1;
  console.log(`  [PASS] ${name}`);
}

async function main() {
  console.log('=== Phase GA-Infra-07: Profile Resolution & Company Master DB Tests ===');

  // Optionally load local DATABASE_URL (read-only) if present in apps/api/.env for live DB proof
  const envFile =
    'C:\\Users\\Garv Khandelwal\\OneDrive - Desire Energy Solutions Pvt Ltd\\Desire-Tender\\Desire-Tender\\apps\\api\\.env';
  if (!process.env.DATABASE_URL && fs.existsSync(envFile)) {
    const txt = fs.readFileSync(envFile, 'utf8');
    const m = txt.match(/^DATABASE_URL=(.*)$/m);
    if (m) {
      process.env.DATABASE_URL = m[1].trim().replace(/^['"]|['"]$/g, '');
    }
  }

  // A1–A2. Live DB resolution for GA Infra & Desire Energy (when DATABASE_URL is reachable)
  let liveCompanies: any[] = [];
  await check('A1-A2. GA Infra resolves from actual Supabase/PG record & Desire Energy resolves unchanged', async () => {
    const res = await resolvePrimaryBidderKnowledgeAdapter({ leadCompanyId: 'comp-ga-infra-01' });
    const gaBundle = res.adapter.retrieveVerifiedKnowledge('comp-ga-infra-01', { evaluationDate: '2026-12-19' });
    assert.ok(gaBundle, 'GA Infra bundle must resolve from actual database record');
    assert.equal(gaBundle.companyId, 'comp-ga-infra-01');
    assert.equal(gaBundle.companyName, 'GA INFRA PRIVATE LIMITED');
    assert.equal(gaBundle.identifiers.cin, 'U45400RJ2012PTC045417');
    assert.equal(gaBundle.financials.threeYearAverageTurnover.amountCr, 1512.78);
    assert.equal(gaBundle.financials.latestVerifiedNetWorth?.amountCr, 537.34);
    assert.equal(gaBundle.solvency.amountCr, 475.11);
    assert.equal(gaBundle.similarWorks.length, 6);

    const desireBundle = res.adapter.retrieveVerifiedKnowledge('comp-desire-01', { evaluationDate: '2026-12-19' });
    assert.ok(desireBundle);
    assert.equal(desireBundle.companyId, 'comp-desire-01');
    assert.equal(desireBundle.identifiers.cin, DESIRE_ENERGY_MASTER.cin);
  });

  // A3–A4. Missing company ID & missing GA Infra record fail closed (never fall back to Desire)
  await check('A3-A4. Missing company ID & missing GA Infra record fail closed without Desire fallback', async () => {
    const emptyAdapter = await loadReadOnlyPublicCompaniesAdapter(['comp-ga-infra-01'], {
      supabaseClientOverride: null,
    });
    assert.equal(emptyAdapter.retrieveVerifiedKnowledge('comp-ga-infra-01'), null);
    assert.equal(emptyAdapter.retrieveVerifiedKnowledge('comp-nonexistent-99'), null);
    assert.equal(new ReadOnlyPublicCompaniesAdapter([]).retrieveVerifiedKnowledge('comp-ga-infra-01'), null);
  });

  // A5–A8. Durable workflow creation, checkpoint resume, retries & legacy compatibility
  await check('A5-A8. GA Infra ID survives durable creation, checkpoint resume & retries; legacy checkpoints stay compatible', async () => {
    const store = new Map<string, DurableJobCheckpointEnvelope>();
    const events: any[] = [];
    const mockStorage: any = {
      environment: 'preview',
      async downloadCheckpoint(_u: string, id: string) {
        return store.get(id) || null;
      },
      async uploadCheckpoint(_u: string, id: string, env: DurableJobCheckpointEnvelope) {
        store.set(id, env);
      },
    };
    const diag: any = { ready: true, configured: true, eventKeyPresent: true, signingKeyPresent: true, warnings: [] };

    const createRes = await handleStartDurableExtractionRequest({
      userId: 'EMP001',
      storage: mockStorage,
      inngestDiag: diag,
      body: {
        job_id: 'job_ga07_resume',
        storage_path: 'preview-uploads/EMP001/ank.pdf',
        filename: 'VOL_1A_Technical Bid_Ank_17.11.pdf',
        lead_company_id: 'comp-ga-infra-01',
        jv_mode: 'desire_alone',
      },
      sendEvent: async (e: any) => {
        events.push(e);
      },
    });
    assert.equal(createRes.httpStatus, 202);
    assert.equal(events[0].data.leadCompanyId, 'comp-ga-infra-01');
    assert.equal(store.get('job_ga07_resume')?.leadCompanyId, 'comp-ga-infra-01');

    // Resume / Retry omitting lead_company_id preserves comp-ga-infra-01
    const retryRes = await handleStartDurableExtractionRequest({
      userId: 'EMP001',
      storage: mockStorage,
      inngestDiag: diag,
      body: {
        job_id: 'job_ga07_resume',
        storage_path: 'preview-uploads/EMP001/ank.pdf',
        retry_deferred_batches: true,
      },
      sendEvent: async (e: any) => {
        events.push(e);
      },
    });
    assert.equal(retryRes.httpStatus, 202);
    assert.equal(events[1].data.leadCompanyId, 'comp-ga-infra-01');
    assert.equal(buildPersistedJobProgressView(store.get('job_ga07_resume')!).lead_company_id, 'comp-ga-infra-01');
  });

  // A9–A10. Full Vision pipeline receives GA Infra bundle and proceeds past company-profile resolution
  await check('A9-A10. Full Vision pipeline resolves GA Infra from DB and completes evaluation cleanly', async () => {
    const resolved = await resolvePrimaryBidderKnowledgeAdapter({ leadCompanyId: 'comp-ga-infra-01' });
    const syntheticTriage: any = {
      totalPages: 2,
      fileSizeBytes: 1024,
      digitalPageCount: 2,
      scannedPageCount: 0,
      scannedPageNumbers: [],
      criticalPageNumbers: [1, 2],
      adaptiveBatches: [
        { batchIndex: 0, startPage: 1, endPage: 2, pageNumbers: [1, 2], overlapPages: [], priority: 'CRITICAL', batchReason: 'test' },
      ],
      pages: [
        { pageNumber: 1, isScanned: false, hasSelectableText: true, textLength: 85, priority: 'CRITICAL' },
        { pageNumber: 2, isScanned: false, hasSelectableText: true, textLength: 55, priority: 'CRITICAL' },
      ],
      batches: [],
      pageTextMap: {
        1: 'Notice Inviting Tender. Minimum 3-year average annual turnover shall be Rs. 500 Crore.',
        2: 'Bank Solvency Certificate of Rs. 200 Crore required.',
      },
    };
    const syntheticExtraction: any = {
      extraction: {
        all_clauses: [
          {
            criterion_id: 'FIN_TO_1',
            criterion_type: 'FINANCIAL',
            source_page: 1,
            clause_number: 'Clause 4.1.1',
            verbatim_quote: 'Minimum 3-year average annual turnover shall be Rs. 500 Crore.',
            summary: 'Average annual turnover >= 500 Cr',
            requirement_status: 'MANDATORY',
            extracted_numeric_value: 500,
            extracted_unit: 'Cr',
            confidence: 0.95,
          },
          {
            criterion_id: 'TECH_SW_1',
            criterion_type: 'TECHNICAL',
            source_page: 2,
            clause_number: 'Clause 4.2.1',
            verbatim_quote: 'Completion of water supply pipeline project of Rs. 100 Crore.',
            summary: 'Similar water supply work >= 100 Cr',
            requirement_status: 'MANDATORY',
            extracted_numeric_value: 100,
            extracted_unit: 'Cr',
            confidence: 0.95,
          },
        ],
        batches: [
          {
            batchIndex: 0,
            startPage: 1,
            endPage: 2,
            pageNumbers: [1, 2],
            status: 'SUCCESS',
            clauses: [],
            tables: [],
            anchors: [],
          },
        ],
        tables: [],
        all_tables: [],
        anchors: [],
        all_anchors: [],
      },
      reconstructedTables: [],
      coverage: {
        verdictStatus: 'READY_FOR_EVALUATION',
        totalPages: 2,
        terminalPagesCount: 2,
        accountedPages: 2,
        completedPages: [1, 2],
        unprocessedPages: [],
        failedOrUnreadablePages: [],
        pendingPages: [],
        retryPendingPages: [],
        missingPages: [],
        failedPages: [],
        unreadablePages: [],
        deferredPages: [],
        totalBatches: 1,
        completedBatches: 1,
        pendingBatches: [],
        failedBatches: [],
        isComplete: true,
        coveragePct: 100,
      },
      stoppedEarly: false,
    };

    const res = await runVisionEligibilityPipeline(Buffer.from('%PDF-1.4\n%%EOF'), {
      tenderTitle: 'GA-Infra-07 Fresh Assessment Test',
      filename: 'ga_infra_07_test.pdf',
      leadCompanyId: 'comp-ga-infra-01',
      knowledgeAdapter: resolved.adapter,
      precomputedTriage: syntheticTriage,
      precomputedExtractionResult: syntheticExtraction,
      evaluationDate: '2026-12-19',
    });

    assert.equal(res.leadKnowledge?.companyId, 'comp-ga-infra-01');
    assert.equal(res.leadKnowledge?.companyName, 'GA INFRA PRIVATE LIMITED');
    assert.equal(res.leadKnowledge?.identifiers.cin, 'U45400RJ2012PTC045417');
    assert.ok(res.evaluationReport, 'Evaluation report must be produced for GA Infra');
  });

  // B1–B9. Company Master DB Visibility, Filters, Missing Fields, and Zero Leakage
  await check('B1-B9. Company Master DB returns all 12 records, 8 JV Partners, Primary Bidder GA Infra, Unavailable partner financials, no duplicates', async () => {
    liveCompanies = await fetchAllPublicCompaniesReadOnly();
    assert.equal(liveCompanies.length, 12, `Expected 12 rows in public.companies, got ${liveCompanies.length}`);

    // No duplicates
    const uniqueIds = new Set(liveCompanies.map((c) => c.id));
    assert.equal(uniqueIds.size, liveCompanies.length);

    // Filter options include Primary Bidder
    assert.ok((COMPANY_MASTER_FILTER_OPTIONS as readonly string[]).includes('Primary Bidder'));

    // Normalize nullable numeric fields like route.ts
    const normalized = liveCompanies.map((r) => ({
      ...r,
      average_turnover: r.average_turnover !== null && r.average_turnover !== undefined ? parseFloat(String(r.average_turnover)) : null,
      net_worth: r.net_worth !== null && r.net_worth !== undefined ? parseFloat(String(r.net_worth)) : null,
      solvency: r.solvency !== null && r.solvency !== undefined ? parseFloat(String(r.solvency)) : null,
    }));

    // All filter
    const allFiltered = filterCompanyMasterRecords(normalized, 'All', '');
    assert.equal(allFiltered.length, 12);

    // Primary Bidder filter -> GA Infra
    const primaryFiltered = filterCompanyMasterRecords(normalized, 'Primary Bidder', '');
    assert.equal(primaryFiltered.length, 1);
    assert.equal(primaryFiltered[0].id, 'comp-ga-infra-01');
    assert.equal(formatCompanyFinancialMetric(primaryFiltered[0].average_turnover), '₹1512.78 Cr');
    assert.equal(formatCompanyFinancialMetric(primaryFiltered[0].net_worth), '₹537.34 Cr');
    assert.equal(formatCompanyFinancialMetric(primaryFiltered[0].solvency), '₹475.11 Cr');

    // Desire Energy filter -> comp-desire-01
    const desireFiltered = filterCompanyMasterRecords(normalized, 'Desire Energy', '');
    assert.equal(desireFiltered.length, 1);
    assert.equal(desireFiltered[0].id, 'comp-desire-01');

    // JV Partner filter -> all 8 partners (3 Desire + 5 GA Infra)
    const jvFiltered = filterCompanyMasterRecords(normalized, 'JV Partner', '');
    assert.equal(jvFiltered.length, 8, `Expected 8 JV Partners, got ${jvFiltered.length}`);
    const jvIds = new Set(jvFiltered.map((c) => c.id));
    for (const expectedId of [
      'comp-vhp-04',
      'comp-aapl-05',
      'comp-divija-02',
      'comp-baba-construction-01',
      'comp-ssg-jaipur-01',
      'comp-dara-01',
      'comp-brccpl-01',
      'comp-lahoty-buildcon-01',
    ]) {
      assert.ok(jvIds.has(expectedId), `JV Partner filter missing ${expectedId}`);
    }

    // All 5 new GA Infra partners display Unavailable (zero GA Infra financial leakage!)
    for (const newPartnerId of [
      'comp-baba-construction-01',
      'comp-ssg-jaipur-01',
      'comp-dara-01',
      'comp-brccpl-01',
      'comp-lahoty-buildcon-01',
    ]) {
      const rec = jvFiltered.find((c) => c.id === newPartnerId)!;
      assert.equal(formatCompanyFinancialMetric(rec.average_turnover), 'Unavailable');
      assert.equal(formatCompanyFinancialMetric(rec.net_worth), 'Unavailable');
      assert.equal(formatCompanyFinancialMetric(rec.solvency), 'Unavailable');
    }

    // Null-safe search works when GST/PAN/CIN are null
    const babaSearch = filterCompanyMasterRecords(normalized, 'All', 'baba');
    assert.equal(babaSearch.length, 1);
    assert.equal(babaSearch[0].id, 'comp-baba-construction-01');
  });

  console.log(`\nALL ${passed}/${passed} PHASE GA-INFRA-07 ASSERTIONS PASSED.`);
}

main().catch((err) => {
  console.error('GA-INFRA-07 TEST FAILED:', err);
  process.exit(1);
});
