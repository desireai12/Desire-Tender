/**
 * Phase D4.4.63 — Targeted Preview Accuracy Corrections Regression Suite (11 Tests)
 *
 * Verifies all three D4.4.62 audit fixes:
 *  1. 109 Gemini-batch pages + 2 locally-reviewed (`REVIEWED_NO_CRITERIA`) pages = 111/111 accounted, 100%, 0 pending, pagesLocallyReviewed=2.
 *  2. No double counting when a page appears in both a COMPLETED batch and `pageDispositions`.
 *  3. Genuine PENDING pages prevent 100% coverage (`pagesPending > 0`, `documentReadingPercent < 100`).
 *  4. FAILED and UNREADABLE pages remain incomplete and are never counted as processed.
 *  5. Estimated Tender Value NEVER displays a Bid Capacity clause (`Bid Capacity >= ...`).
 *  6. Bid Capacity remains a separate Financial criterion with distinct Minimum Required, Formula, and Actual (CANNOT CHECK) fields.
 *  7. Formula `[(A × N × 2) - B]` and Estimated Cost `₹5,34,89,36,627` are cleanly represented without fabricating bidder capacity.
 *  8. Option 1 (Desire Alone) displays exact standalone notice and NEVER displays "JV Consortium Active".
 *  9. Option 2 (Partner Alone) displays exact standalone notice and NEVER displays "JV Consortium Active".
 * 10. Option 3 (Combined JV) displays the actual selected consortium members and existing platform JV methodology.
 * 11. On-screen Excel Workbook View, real `.xlsx` workbook export (ExcelJS), and PDF HTML export all reflect the active perspective cleanly.
 */

import assert from 'node:assert/strict';
import ExcelJS from 'exceljs';
import { ProcessingProgressTracker } from '../apps/web/src/lib/new-eligibility/processingProgressTracker';
import type { ExtractionCheckpointState } from '../apps/web/src/lib/new-eligibility/extractionCheckpoint';
import {
  buildPrintableEligibilityReportHtml,
  deriveVisionPerspectiveData,
  resolveJvSelection,
} from '../apps/web/src/lib/new-eligibility/eligibilityUiAdapter';
import { buildEligibilityExcelViewModel } from '../apps/web/src/lib/new-eligibility/eligibilityExcelModel';
import { generateEligibilityExcelBuffer } from '../apps/web/src/lib/new-eligibility/eligibilityExcelExporter';

let passed = 0;
let failed = 0;

async function runTest(name: string, fn: () => void | Promise<void>) {
  try {
    await fn();
    passed++;
    console.log(`  [PASS] ${name}`);
  } catch (err: any) {
    failed++;
    console.error(`  [FAIL] ${name}`);
    console.error(`         ${err?.message || err}`);
  }
}

function makeMockCheckpoint(opts: {
  totalPages: number;
  batchPages: number[];
  locallyReviewedPages?: number[];
  pendingPages?: number[];
  failedPages?: number[];
  unreadablePages?: number[];
}): ExtractionCheckpointState {
  const pageDispositions: ExtractionCheckpointState['pageDispositions'] = {};
  for (const p of opts.batchPages) pageDispositions[p] = 'RELEVANT';
  for (const p of opts.locallyReviewedPages || []) pageDispositions[p] = 'REVIEWED_NO_CRITERIA';
  for (const p of opts.pendingPages || []) pageDispositions[p] = 'PENDING';
  for (const p of opts.failedPages || []) pageDispositions[p] = 'FAILED';
  for (const p of opts.unreadablePages || []) pageDispositions[p] = 'UNREADABLE';

  // Split batchPages into chunks of 3 (like 109 pages across 36 batches)
  const batches: ExtractionCheckpointState['batches'] = [];
  for (let i = 0; i < opts.batchPages.length; i += 3) {
    const slice = opts.batchPages.slice(i, i + 3);
    batches.push({
      batchIndex: batches.length,
      startPage: slice[0],
      endPage: slice[slice.length - 1],
      pageNumbers: slice,
      overlapPages: [],
      priority: 'STANDARD',
      status: 'COMPLETED',
      attempts: 1,
      clausesExtractedCount: 1,
      tablesExtractedCount: 0,
      modelUsed: 'gemini-3.1-flash-lite',
    });
  }

  return {
    checkpointVersion: 1,
    documentSha256: 'abc123',
    filename: 'VOL_1A_Technical Bid_Ank_17.11.pdf',
    totalPages: opts.totalPages,
    modelUsed: 'gemini-3.1-flash-lite',
    createdAt: new Date().toISOString(),
    updatedAt: new Date().toISOString(),
    batches,
    pageDispositions,
    extractedClauses: [],
    reconstructedTables: [],
    sectionAnchors: [],
    totalInputTokens: 0,
    totalOutputTokens: 0,
  };
}

function makeMockTenderReportWithBidCapAndJv() {
  const sharedClauses = [
    {
      criterion_id: 'CRIT_BID_CAP',
      clause_no: '4.1.6',
      clause_title: 'Available Bid Capacity',
      requirement_type: 'Financial',
      parameter_key: 'bid_capacity',
      clause_group: 'qualification_criterion',
      tender_requirement:
        'Available Bid Capacity = [(A × N × 2) - B], where A = maximum annual turnover updated to base year, N = 1.5 years, B = existing commitments due within next 18 months. Minimum required available bid capacity must be at least the estimated cost of Rs. 534.8937 Cr.',
      required_value: 'Bid Capacity >= ₹534.8937 Cr',
      active_val: 'Bid capacity (existing commitments B) requires live tender submission worksheet.',
      evaluation_status: 'CANNOT CHECK',
      explanation: 'Pending verified ongoing commitments (B).',
      page_ref: 'Page 59',
      source_page: 59,
      company_evidence_refs: [],
    },
    {
      criterion_id: 'CRIT_EST_COST',
      clause_no: 'NIT-1',
      clause_title: 'Estimated Cost of Work',
      requirement_type: 'Others',
      parameter_key: 'estimated_cost',
      clause_group: 'contract_term',
      tender_requirement: 'Estimated cost of work put to tender is ₹5,34,89,36,627.',
      required_value: '₹5,34,89,36,627',
      active_val: 'Contractual informational clause.',
      evaluation_status: 'INFO',
      explanation: 'Informational NIT parameter.',
      page_ref: 'Page 1',
      source_page: 1,
      company_evidence_refs: [],
    },
    {
      criterion_id: 'CRIT_NET_WORTH',
      clause_no: '4.1.2',
      clause_title: 'Minimum Net Worth',
      requirement_type: 'Financial',
      parameter_key: 'net_worth',
      clause_group: 'qualification_criterion',
      tender_requirement: 'Minimum Net Worth >= ₹53.49 Cr.',
      required_value: 'Net Worth >= ₹53.49 Cr',
      active_val: '₹52.62 Cr',
      evaluation_status: 'FAIL',
      explanation: 'Net worth below threshold.',
      page_ref: 'Page 59',
      source_page: 59,
      company_evidence_refs: [],
    },
  ];

  const combinedClauses = sharedClauses.map((c) =>
    c.criterion_id === 'CRIT_NET_WORTH'
      ? { ...c, active_val: 'Consortium Net Worth: ₹85.99 Cr (Desire ₹52.62 Cr + VHP ₹33.37 Cr)', evaluation_status: 'PASS', explanation: 'Existing platform JV methodology: Consortium Net Worth ₹85.99 Cr >= ₹53.49 Cr.' }
      : c
  );

  return {
    pipeline: 'vision_c4_generic',
    subjective_ai_scoring_disabled: true,
    score_mode: 'DETERMINISTIC_NON_PERCENTAGE',
    tender_title: 'Water Supply Scheme',
    tender_reference: 'NIT-17-2026-27',
    filename: 'VOL_1A_Technical Bid_Ank_17.11.pdf',
    verdict: 'Eligible',
    overall_verdict: 'ELIGIBLE',
    corporate_qualification_status: 'PASS',
    proposal_readiness_status: 'READY',
    clauses_breakdown: combinedClauses,
    jv_evaluation: {
      policyStatus: 'PERMITTED',
      partnerRequested: true,
      poolingPermitted: true,
      status: 'PASS',
      reason: 'JV Consortium Active (2 members: DESIRE ENERGY SOLUTIONS PRIVATE LIMITED + VINOD H PATEL; existing platform JV methodology applied).',
      sourcePage: 46,
    },
    jv_rules_audit: [
      {
        rule: 'Platform JV Evaluation Methodology',
        requirement: 'Authoritative platform JV rules applied',
        actual: 'DESIRE ENERGY SOLUTIONS PRIVATE LIMITED + VINOD H PATEL',
        status: 'INFO',
      },
    ],
    completeness_audit: { isComplete: true, canProduceDefinitiveVerdict: true, missingPages: [], unreadablePages: [] },
    conflict_report: { hasUnresolvedConflicts: false, unresolvedCount: 0, corrigendumOverrideCount: 0 },
    perspectives: {
      desire: {
        perspective_key: 'desire',
        perspective_label: 'Option 1 — Desire Energy Alone',
        overall_verdict: 'NOT ELIGIBLE',
        corporate_qualification_status: 'FAIL',
        proposal_readiness_status: 'READY',
        clauses_breakdown: sharedClauses,
        jv_evaluation: { policyStatus: 'PERMITTED', partnerRequested: false, poolingPermitted: false, status: 'PASS', reason: 'Tender permits JV.' },
        jv_constitution: null,
        jv_rules_audit: null,
      },
      jv: {
        perspective_key: 'jv',
        perspective_label: 'Option 2 — VINOD H PATEL Alone',
        overall_verdict: 'NOT ELIGIBLE',
        corporate_qualification_status: 'FAIL',
        proposal_readiness_status: 'READY',
        clauses_breakdown: sharedClauses,
        jv_evaluation: { policyStatus: 'PERMITTED', partnerRequested: false, poolingPermitted: false, status: 'PASS', reason: 'Tender permits JV.' },
        jv_constitution: null,
        jv_rules_audit: null,
      },
      combined: {
        perspective_key: 'combined',
        perspective_label: 'Option 3 — Desire Energy + VINOD H PATEL (JV)',
        overall_verdict: 'ELIGIBLE',
        corporate_qualification_status: 'PASS',
        proposal_readiness_status: 'READY',
        clauses_breakdown: combinedClauses,
        jv_evaluation: {
          policyStatus: 'PERMITTED',
          partnerRequested: true,
          poolingPermitted: true,
          status: 'PASS',
          reason: 'JV Consortium Active (2 members: DESIRE ENERGY SOLUTIONS PRIVATE LIMITED + VINOD H PATEL; existing platform JV methodology applied).',
        },
        jv_rules_audit: [
          {
            rule: 'Platform JV Evaluation Methodology',
            requirement: 'Authoritative platform JV rules applied',
            actual: 'DESIRE ENERGY SOLUTIONS PRIVATE LIMITED + VINOD H PATEL',
            status: 'INFO',
          },
        ],
      },
      selected_partner_id: 'comp-vhp-04',
      selected_partner_name: 'VINOD H PATEL',
      has_verified_partner_profile: true,
    },
  };
}

async function main() {
  console.log('\n=== Phase D4.4.63: Preview Validation Accuracy Corrections Suite (11 Tests) ===\n');

  await runTest('1. 109 Gemini-batch pages + 2 locally-reviewed (REVIEWED_NO_CRITERIA) pages = 111/111 (100%, 0 pending)', () => {
    const batchPages = Array.from({ length: 109 }, (_, i) => i + 1);
    const state = makeMockCheckpoint({
      totalPages: 111,
      batchPages,
      locallyReviewedPages: [110, 111],
    });
    const tracker = new ProcessingProgressTracker('VOL_1A_Technical Bid_Ank_17.11.pdf');
    const snap = tracker.hydrateFromCheckpoint(state);
    assert.equal(snap.totalPages, 111);
    assert.equal(snap.pagesProcessed, 111);
    assert.equal(snap.pagesPending, 0);
    assert.equal(snap.documentReadingPercent, 100);
    assert.equal(snap.pagesLocallyReviewed, 2, 'Locally reviewed REVIEWED_NO_CRITERIA pages must be distinctly tracked');
  });

  await runTest('2. No double counting when a page is both in a COMPLETED batch and marked REVIEWED_NO_CRITERIA', () => {
    const batchPages = Array.from({ length: 10 }, (_, i) => i + 1);
    const state = makeMockCheckpoint({ totalPages: 10, batchPages });
    state.pageDispositions[10] = 'REVIEWED_NO_CRITERIA';
    const tracker = new ProcessingProgressTracker('dup_check.pdf');
    const snap = tracker.hydrateFromCheckpoint(state);
    assert.equal(snap.pagesProcessed, 10);
    assert.equal(snap.pagesPending, 0);
    assert.equal(snap.pagesLocallyReviewed, 0, 'Page already in completed batch must not be double-counted as locally reviewed');
  });

  await runTest('3. Genuine PENDING pages prevent 100% coverage', () => {
    const batchPages = Array.from({ length: 109 }, (_, i) => i + 1);
    const state = makeMockCheckpoint({
      totalPages: 111,
      batchPages,
      pendingPages: [110, 111],
    });
    const tracker = new ProcessingProgressTracker('pending_check.pdf');
    const snap = tracker.hydrateFromCheckpoint(state);
    assert.equal(snap.pagesProcessed, 109);
    assert.equal(snap.pagesPending, 2);
    assert.equal(snap.documentReadingPercent, 98);
    assert.equal(snap.pagesLocallyReviewed, 0);
  });

  await runTest('4. FAILED and UNREADABLE pages remain incomplete and never count as processed', () => {
    const batchPages = Array.from({ length: 109 }, (_, i) => i + 1);
    const state = makeMockCheckpoint({
      totalPages: 111,
      batchPages,
      failedPages: [110],
      unreadablePages: [111],
    });
    const tracker = new ProcessingProgressTracker('failed_check.pdf');
    const snap = tracker.hydrateFromCheckpoint(state);
    assert.equal(snap.pagesProcessed, 109);
    assert.equal(snap.pagesPending, 2);
    assert.equal(snap.pagesFailed, 2);
    assert.ok(snap.documentReadingPercent < 100);
  });

  const report = makeMockTenderReportWithBidCapAndJv();
  const jvRes = resolveJvSelection('comp-vhp-04', [{ id: 'comp-vhp-04', name: 'VINOD H PATEL' }], report);
  const p1 = deriveVisionPerspectiveData(report, jvRes, 'desire');
  const p2 = deriveVisionPerspectiveData(report, jvRes, 'jv');
  const p3 = deriveVisionPerspectiveData(report, jvRes, 'combined');

  await runTest('5. Estimated Tender Value NEVER displays a Bid Capacity clause', () => {
    assert.equal(p1.headerDetails.tenderValue, '₹5,34,89,36,627.00 (₹534.89 Cr)');
    assert.ok(!/bid\s*capacity/i.test(p1.headerDetails.tenderValue));
  });

  await runTest('6. Bid Capacity remains a separate Financial criterion with distinct metadata fields', () => {
    const bidCapCrit = p1.orderedCriteria.find((c) => c.criterion_id === 'CRIT_BID_CAP')!;
    assert.equal(bidCapCrit.requirement_type, 'Financial');
    assert.equal(bidCapCrit.evaluation_status, 'CANNOT CHECK');
    assert.equal(p1.headerDetails.minimumRequiredBidCapacity, 'Bid Capacity >= ₹534.8937 Cr');
  });

  await runTest('7. Bid Capacity formula and estimated cost are cleanly represented without fabricating bidder capacity', () => {
    assert.match(p1.headerDetails.bidCapacityFormula || '', /A\s*×\s*N\s*×\s*2.*-\s*B/i);
    assert.match(p1.headerDetails.actualBidderBidCapacity || '', /Cannot check/i);
    const vm1 = buildEligibilityExcelViewModel(report, p1);
    const labels = vm1.tenderOverview.map((r) => r.label);
    assert.ok(labels.includes('Estimated cost / Tender value'));
    assert.ok(labels.includes('Minimum required bid capacity'));
    assert.ok(labels.includes('Bid capacity formula'));
    assert.ok(labels.includes('Actual bidder available bid capacity'));
    const estRow = vm1.tenderOverview.find((r) => r.label === 'Estimated cost / Tender value')!;
    assert.equal(estRow.value, '₹5,34,89,36,627.00 (₹534.89 Cr)');
  });

  await runTest('8. Option 1 (Desire Alone) displays exact standalone notice and NEVER displays "JV Consortium Active"', () => {
    assert.equal(
      p1.jvResolution.policyNotice,
      'Standalone evaluation — Desire Energy Alone. Tender JV policy: PERMITTED. No consortium active in this perspective.'
    );
    assert.ok(!/JV Consortium Active/i.test(p1.jvResolution.policyNotice));
    assert.equal(p1.jvConstitution, null);
    assert.equal(p1.jvRulesAudit, null);
  });

  await runTest('9. Option 2 (Partner Alone) displays exact standalone notice and NEVER displays "JV Consortium Active"', () => {
    assert.equal(
      p2.jvResolution.policyNotice,
      'Standalone evaluation — VINOD H PATEL Alone. Tender JV policy: PERMITTED. No consortium active in this perspective.'
    );
    assert.ok(!/JV Consortium Active/i.test(p2.jvResolution.policyNotice));
    assert.equal(p2.jvConstitution, null);
    assert.equal(p2.jvRulesAudit, null);
  });

  await runTest('10. Option 3 (Combined JV) displays the actual selected consortium members and existing platform JV methodology', () => {
    assert.match(p3.jvResolution.policyNotice, /DESIRE ENERGY.*VINOD H PATEL/i);
    assert.match(p3.jvResolution.policyNotice, /existing platform JV methodology/i);
    assert.ok(Array.isArray(p3.jvRulesAudit) && p3.jvRulesAudit.length > 0);
  });

  await runTest('11. Work View, real Excel (.xlsx) export, and PDF HTML export keep standalone perspectives free of active consortium text', async () => {
    const extractXlsxText = async (buf: Buffer): Promise<string> => {
      const wb = new ExcelJS.Workbook();
      await wb.xlsx.load(buf as any);
      const sheet = wb.getWorksheet('Eligibility Result')!;
      const rows: string[] = [];
      sheet.eachRow((r) => rows.push(String(r.values || '')));
      return rows.join('\n');
    };

    const xlsx1 = await extractXlsxText(await generateEligibilityExcelBuffer(buildEligibilityExcelViewModel(report, p1)));
    const xlsx2 = await extractXlsxText(await generateEligibilityExcelBuffer(buildEligibilityExcelViewModel(report, p2)));
    const xlsx3 = await extractXlsxText(await generateEligibilityExcelBuffer(buildEligibilityExcelViewModel(report, p3)));

    assert.ok(xlsx1.includes('Standalone evaluation — Desire Energy Alone') && !xlsx1.includes('JV Consortium Active'));
    assert.ok(xlsx2.includes('Standalone evaluation — VINOD H PATEL Alone') && !xlsx2.includes('JV Consortium Active'));
    assert.ok(xlsx3.includes('JV Consortium Active') && xlsx3.includes('VINOD H PATEL'));

    const html1 = buildPrintableEligibilityReportHtml(report, p1, { commit_sha: 'test', vercel_env: 'preview', build_time: 'now' });
    const html2 = buildPrintableEligibilityReportHtml(report, p2, { commit_sha: 'test', vercel_env: 'preview', build_time: 'now' });
    const html3 = buildPrintableEligibilityReportHtml(report, p3, { commit_sha: 'test', vercel_env: 'preview', build_time: 'now' });
    assert.ok(html1.includes('OPTION 1 — DESIRE ENERGY ALONE') && !html1.includes('JV Consortium Active'));
    assert.ok(html2.includes('OPTION 2 — VINOD H PATEL ALONE') && !html2.includes('JV Consortium Active'));
    assert.ok(html3.includes('OPTION 3 — DESIRE ENERGY + VINOD H PATEL (JV)'));
  });

  console.log(`\nSummary: ${passed}/${passed + failed} passed, ${failed} failed.\n`);
  if (failed > 0) process.exit(1);
}

main();
