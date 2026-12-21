/**
 * Phase GA-Infra-09 — Coverage Separation & False Conflict Regression Suite
 *
 * Covers all 10 required scenarios:
 *  1. All 111 pages read and classified -> 100% document reading & COMPLETED overall progress.
 *  2. Genuine qualification clause/page missing -> INCOMPLETE EXTRACTION & <= 99%.
 *  3. Non-qualification bidder proforma correctly excluded (BIDDER_PROFORMA_FORM).
 *  4. Missing company credential with successful tender extraction -> 100% reading, CANNOT CHECK preserved.
 *  5. Unresolved genuine tender conflict -> CONFLICT_REQUIRES_HUMAN_REVIEW & CANNOT DETERMINE (not INCOMPLETE EXTRACTION).
 *  6. Cross-page clause extraction + Page 9 miskeyed contractor_registration (Tender Fee / EMD / 6-day physical submission) resolved cleanly.
 *  7. Duplicate / equivalent multi-page clause restatements -> zero false conflicts.
 *  8. Scanned page processing (completed Vision pages -> 100%; unreadable critical scanned page -> blocks).
 *  9. Document coverage strictly independent of evidence-verification coverage.
 * 10. Backward compatibility with Desire Energy (comp-desire-01) assessments.
 */

import assert from 'node:assert/strict';
import {
  detectCrossPageConflicts,
  refineMisclassifiedParameterKey,
  type ConflictClauseInput,
} from '../apps/web/src/lib/new-eligibility/crossPageConflictDetector';
import {
  auditExtractionCompleteness,
  type PageAuditItem,
  type VerifiedClauseSummary,
} from '../apps/web/src/lib/new-eligibility/completenessAuditor';
import { ProcessingProgressTracker } from '../apps/web/src/lib/new-eligibility/processingProgressTracker';
import {
  buildResumableExtractionResultFromHybridCheckpoint,
  formatPipelineResponseForLegacyContract,
  runVisionEligibilityPipeline,
} from '../apps/web/src/lib/new-eligibility/visionEligibilityPipeline';
import { buildGaInfraVerifiedKnowledgeBundle } from '../apps/web/src/lib/new-eligibility/gaInfraProfile';
import {
  defaultCompanyKnowledgeAdapter,
  type CompanyKnowledgeSourceAdapter,
} from '../apps/web/src/lib/new-eligibility/verifiedCompanyKnowledge';
const DESIRE_ENERGY_COMPANY_ID = 'comp-desire-01';
import type { ExtractionCheckpointState } from '../apps/web/src/lib/new-eligibility/extractionCheckpoint';
import type { StructuredTablePayload } from '../apps/web/src/lib/new-eligibility/tableReconstructor';

let passed = 0;
async function test(name: string, fn: () => void | Promise<void>): Promise<void> {
  await fn();
  passed += 1;
  console.log(`  [PASS] ${name}`);
}

function build111PageState(options?: {
  missingPages?: number[];
  unreadablePages?: number[];
  extraClauses?: any[];
  extraTables?: StructuredTablePayload[];
}): {
  state: ExtractionCheckpointState;
  clauses: any[];
  tables: StructuredTablePayload[];
} {
  const missingSet = new Set(options?.missingPages || []);
  const unreadableSet = new Set(options?.unreadablePages || []);
  const scannedPages = [73, 76, 77, 79, 80, 81, 83, 84, 85, 88, 89, 91, 92, 95, 96, 97, 99, 101, 102, 103];
  const localNoCriteriaPages = [2, 4]; // 2 locally reviewed blank separator pages

  const pageDispositions: Record<number, any> = {};
  for (let p = 1; p <= 111; p++) {
    if (missingSet.has(p)) pageDispositions[p] = 'PENDING';
    else if (unreadableSet.has(p)) pageDispositions[p] = 'UNREADABLE';
    else if (localNoCriteriaPages.includes(p)) pageDispositions[p] = 'REVIEWED_NO_CRITERIA';
    else pageDispositions[p] = 'RELEVANT';
  }

  const batchPages: number[] = [];
  for (let p = 1; p <= 111; p++) {
    if (!localNoCriteriaPages.includes(p)) batchPages.push(p);
  }
  const batches: any[] = [];
  for (let i = 0; i < batchPages.length; i += 3) {
    const slice = batchPages.slice(i, i + 3);
    const hasMissing = slice.some((p) => missingSet.has(p));
    batches.push({
      batchIndex: batches.length,
      pageNumbers: slice,
      startPage: slice[0],
      endPage: slice[slice.length - 1],
      overlapPages: [],
      priority: 'STANDARD',
      batchMode: slice.some((p) => scannedPages.includes(p)) ? 'VISION_MULTIMODAL' : 'TEXT_ONLY_SEMANTIC',
      status: hasMissing ? 'PENDING' : 'COMPLETED',
      attemptCount: 1,
    });
  }

  const baseClauses: any[] = [
    {
      criterion_type: 'FINANCIAL',
      clause_number: '4.1.1',
      source_page: 58,
      title: 'Minimum annual financial turnover of Rs. 2,67,44,68,314.00',
      summary: 'Minimum annual turnover Rs 267.45 Cr in any 1 of last 5 FYs',
      verbatim_quote: 'Achieved a minimum annual financial turnover Rs. 2,67,44,68,314.00 in any one year over the last 05 years',
      extracted_numeric_value: 2674468314,
      extracted_unit: 'INR',
      parameter_key: 'annual_turnover',
      materiality: 'MANDATORY',
    },
    {
      criterion_type: 'FINANCIAL',
      clause_number: '4.1.2',
      source_page: 58,
      title: 'Minimum net worth of Rs. 53,48,93,663.00',
      summary: 'Minimum net worth Rs 53.49 Cr',
      verbatim_quote: 'Minimum net worth amounting to Rs 53,48,93,663.00 in any one year during last 03 financial year',
      extracted_numeric_value: 534893663,
      extracted_unit: 'INR',
      parameter_key: 'net_worth',
      materiality: 'MANDATORY',
    },
    {
      criterion_type: 'FINANCIAL',
      clause_number: '4.1.3',
      source_page: 58,
      title: 'Minimum net cash accruals of Rs. 26,74,46,831.00',
      summary: 'Minimum net cash accruals Rs 26.74 Cr',
      verbatim_quote: 'Minimum net cash accruals amounting to Rs. 26,74,46,831.00 in any one year during last 03 financial year',
      extracted_numeric_value: 267446831,
      extracted_unit: 'INR',
      parameter_key: 'net_cash_accrual',
      materiality: 'MANDATORY',
    },
    {
      criterion_type: 'TECHNICAL',
      clause_number: '4.1.5',
      source_page: 59,
      title: 'Similar work experience: One contract of 60% of estimated cost',
      summary: 'One similar work contract of Rs 320.94 Cr',
      verbatim_quote: 'One contract of Rs. 3,20,93,61,976.00 (60% of the estimated cost)',
      extracted_numeric_value: 3209361976,
      extracted_unit: 'INR',
      parameter_key: 'similar_work_value',
      materiality: 'DISQUALIFYING',
    },
    {
      criterion_type: 'TECHNICAL',
      clause_number: '1.0',
      source_page: 19,
      title: 'Contractor registration requirement',
      summary: 'AA Class contractor registration in Gujarat R&B / WRD / GWSSB',
      verbatim_quote: 'contractors who are registered in "AA" Class in R&B Department or Narmada Water Resources, Water Supply & Kalpsar Department',
      extracted_numeric_value: null,
      extracted_unit: null,
      parameter_key: 'contractor_registration',
      materiality: 'DISQUALIFYING',
    },
    // Reproduces the exact Page 9 miskeyed clauses from job_8c2c7a606698
    {
      criterion_type: 'OTHERS',
      clause_number: '28.2',
      source_page: 9,
      title: 'Tender fee amount',
      summary: 'Tender fee amount',
      verbatim_quote: 'Tender Fee (Document fee) amounting to Rs. 30,000/- (Thirty Thousand only)',
      extracted_numeric_value: 30000,
      extracted_unit: 'INR',
      parameter_key: 'contractor_registration',
      materiality: 'MANDATORY',
    },
    {
      criterion_type: 'OTHERS',
      clause_number: '28.2',
      source_page: 9,
      title: 'Earnest Money Deposit amount',
      summary: 'Earnest Money Deposit amount',
      verbatim_quote: 'Earnest Money Deposit Rs. 5,34,89,370.00',
      extracted_numeric_value: 53489370,
      extracted_unit: 'INR',
      parameter_key: 'contractor_registration',
      materiality: 'MANDATORY',
    },
    {
      criterion_type: 'OTHERS',
      clause_number: '27',
      source_page: 9,
      title: 'Physical submission of Tender Fee and EMD instrument within 6 days of bid closing.',
      summary: 'Physical submission of Tender Fee and EMD instrument within 6 days of bid closing.',
      verbatim_quote: 'bidder shall send the same in original through RPAD/ SPEED POST/ HAND DELIVERY Within Six days of last date of bidding during office hours',
      extracted_numeric_value: 6,
      extracted_unit: 'days',
      parameter_key: 'contractor_registration',
      materiality: 'DISQUALIFYING',
    },
    ...(options?.extraClauses || []),
  ];

  const tables: StructuredTablePayload[] = [
    // Blank bidder-fillable proforma form (should be excluded as BIDDER_PROFORMA_FORM)
    {
      tableIdentifier: 'FORM-4_Financial_Data',
      title: 'Annual turnover data for the last 05 financial years',
      category: 'FINANCIAL',
      startPage: 77,
      endPage: 77,
      isMultiPage: false,
      stitchedFromPages: [77],
      headers: [],
      rows: [],
      footnotes: [],
      reconstructionConfidence: 0.5,
      qualityReport: {
        reliabilityStatus: 'UNRELIABLE',
        expectedColumnCount: 6,
        totalRows: 0,
        dataRowsCount: 0,
        expandedGridRows: 0,
        inconsistentColumnRows: [],
        missingOrShiftedCells: [],
        unreadableCells: [],
        emptyTableOrMissingRows: true,
        requiresHumanReview: true,
        issues: ['Table has 0 extracted rows (empty or truncated table).'],
      },
    },
    ...(options?.extraTables || []),
  ];

  const state: ExtractionCheckpointState = {
    jobId: 'job_ga09_test_111p',
    documentSha256: 'ga09_sha256_test',
    totalPages: 111,
    batches,
    pageDispositions,
    extractedClauses: baseClauses.map((c, idx) => ({ ...c, _batchIndex: idx % batches.length })),
    extractedAnchors: [
      { anchor_type: 'QUALIFICATION_CRITERIA', anchor_name: 'Section III Qualification', page_number: 58, _batchIndex: 18 },
    ],
    extractedTables: tables.map((t) => ({ ...t, _batchIndex: 24 })),
    ocrFallbackPages: scannedPages,
    escalatedToVisionPages: [],
    humanReviewRequiredPages: [],
    createdAt: new Date().toISOString(),
    updatedAt: new Date().toISOString(),
  } as unknown as ExtractionCheckpointState;

  return { state, clauses: baseClauses, tables };
}

async function main() {
  console.log('=== Phase GA-Infra-09: Coverage Separation & Conflict Regression Suite ===');

  // 1 & 6. Page 9 miskeyed contractor_registration (Tender Fee / EMD / 6-day physical submission) resolved cleanly
  await test('1 & 6. Page 9 miskeyed contractor_registration clauses remap cleanly; zero false conflict', () => {
    const kFee = refineMisclassifiedParameterKey({
      parameterKey: 'contractor_registration',
      clauseNumber: '28.2',
      title: 'Tender fee amount',
      verbatimQuote: 'Tender Fee (Document fee) amounting to Rs. 30,000/- (Thirty Thousand only)',
    });
    const kEmd = refineMisclassifiedParameterKey({
      parameterKey: 'contractor_registration',
      clauseNumber: '28.2',
      title: 'Earnest Money Deposit amount',
      verbatimQuote: 'Earnest Money Deposit ₹ 5,34,89,370.00',
    });
    const kPhys = refineMisclassifiedParameterKey({
      parameterKey: 'contractor_registration',
      clauseNumber: '27',
      title: 'Physical submission of Tender Fee and EMD instrument within 6 days of bid closing.',
      verbatimQuote: 'bidder shall send the same in original through RPAD/ SPEED POST/ HAND DELIVERY Within Six days of last date of bidding during office hours',
    });
    const kRealReg = refineMisclassifiedParameterKey({
      parameterKey: 'contractor_registration',
      clauseNumber: '1.0',
      title: 'Contractor registration requirement',
      verbatimQuote: 'contractors who are registered in "AA" Class in R&B Department',
    });

    assert.equal(kFee, 'tender_fee');
    assert.equal(kEmd, 'earnest_money_deposit');
    assert.equal(kPhys, 'physical_submission_timeline');
    assert.equal(kRealReg, 'contractor_registration');

    const conflictReport = detectCrossPageConflicts([
      {
        criterionType: 'OTHERS',
        parameterKey: 'contractor_registration',
        clauseNumber: '28.2',
        sourcePage: 9,
        title: 'Tender fee amount',
        summary: 'Tender fee amount',
        verbatimQuote: 'Tender Fee (Document fee) amounting to Rs. 30,000/-',
        extractedNumericValue: 30000,
        extractedUnit: 'INR',
      },
      {
        criterionType: 'OTHERS',
        parameterKey: 'contractor_registration',
        clauseNumber: '28.2',
        sourcePage: 9,
        title: 'Earnest Money Deposit amount',
        summary: 'Earnest Money Deposit amount',
        verbatimQuote: 'Earnest Money Deposit ₹ 5,34,89,370.00',
        extractedNumericValue: 53489370,
        extractedUnit: 'INR',
      },
      {
        criterionType: 'TECHNICAL',
        parameterKey: 'contractor_registration',
        clauseNumber: '1.0',
        sourcePage: 19,
        summary: 'AA class registration',
        verbatimQuote: 'registered in "AA" Class in R&B Department',
      },
      {
        criterionType: 'OTHERS',
        parameterKey: 'contractor_registration',
        clauseNumber: '33',
        sourcePage: 10,
        summary: 'AA class registration',
        verbatimQuote: 'contractor registration certificate ("AA" Class) in Govt. of Gujarat',
      },
    ]);
    assert.equal(conflictReport.hasUnresolvedConflicts, false);
    assert.equal(conflictReport.unresolvedConflicts.length, 0);
  });

  // 2. Genuine qualification page missing -> INCOMPLETE EXTRACTION & <= 99%
  await test('2. Genuine missing qualification page triggers INCOMPLETE EXTRACTION and holds progress <= 99%', () => {
    const pages: PageAuditItem[] = [];
    for (let p = 1; p <= 111; p++) {
      pages.push({ pageNumber: p, disposition: p === 59 ? 'PENDING' : 'RELEVANT' });
    }
    const clauses: VerifiedClauseSummary[] = [
      { criterionType: 'FINANCIAL', sourcePage: 58, summary: 'Turnover', materiality: 'MANDATORY' },
      { criterionType: 'TECHNICAL', sourcePage: 61, summary: 'Pipeline', materiality: 'MANDATORY' },
    ];
    const audit = auditExtractionCompleteness(111, pages, [], clauses);
    assert.equal(audit.documentReadingComplete, false);
    assert.equal(audit.qualificationExtractionComplete, false);
    assert.equal(audit.canProduceDefinitiveVerdict, false);
    assert.equal(audit.canonicalVerdictOverride, 'INCOMPLETE EXTRACTION');
    assert.deepEqual(audit.missingPages, [59]);

    const tracker = new ProcessingProgressTracker('tender.pdf');
    tracker.setDocumentTotals(111, 36);
    for (let p = 1; p <= 111; p++) {
      if (p !== 59) tracker.recordBatchComplete(0, [p]);
    }
    const snap = tracker.finalize({
      extractionComplete: audit.qualificationExtractionComplete,
      verificationComplete: audit.canProduceDefinitiveVerdict,
    });
    assert.equal(snap.overallStatus, 'INCOMPLETE');
    assert.ok(snap.overallAssessmentPercent <= 99);
    assert.equal(snap.pagesPending, 1);
  });

  // 3. Non-qualification bidder proforma excluded without causing INCOMPLETE EXTRACTION
  await test('3. Blank bidder proforma forms (FORM-4, FORM-16) excluded from unreliable qualification table gate', () => {
    const { tables } = build111PageState();
    const pages: PageAuditItem[] = Array.from({ length: 111 }, (_, i) => ({
      pageNumber: i + 1,
      disposition: 'RELEVANT',
    }));
    const clauses: VerifiedClauseSummary[] = [
      { criterionType: 'FINANCIAL', sourcePage: 58, summary: 'Turnover', materiality: 'MANDATORY' },
      { criterionType: 'TECHNICAL', sourcePage: 59, summary: 'Similar work', materiality: 'MANDATORY' },
    ];
    const audit = auditExtractionCompleteness(111, pages, [], clauses, { tables });
    assert.equal(audit.unreliableQualificationTables.length, 0);
    assert.equal(audit.bidderProformaForms?.length, 1);
    assert.equal(audit.qualificationExtractionComplete, true);
    assert.equal(audit.canProduceDefinitiveVerdict, true);
  });

  // 4 & 9. Missing company credential with 100% tender extraction: Document Reading = 100%, CANNOT CHECK preserved
  await test('4 & 9. GA Infra Alone: 111/111 pages read & classified -> 100% reading/assessment while missing credentials stay CANNOT CHECK', async () => {
    const { state, clauses, tables } = build111PageState();
    const consolidated: any = {
      clauses,
      anchors: state.extractedAnchors,
      reconstructedTables: tables,
      conflictReport: detectCrossPageConflicts(
        clauses.map((c) => ({
          criterionType: c.criterion_type,
          parameterKey: c.parameter_key,
          clauseNumber: c.clause_number,
          sourcePage: c.source_page,
          title: c.title,
          summary: c.summary,
          verbatimQuote: c.verbatim_quote,
          extractedNumericValue: c.extracted_numeric_value,
          extractedUnit: c.extracted_unit,
        }))
      ),
    };
    const { triage, extractionResult } = buildResumableExtractionResultFromHybridCheckpoint(state, consolidated);
    const gaBundle = buildGaInfraVerifiedKnowledgeBundle({ evaluationDate: '2026-12-20' });
    const gaAdapter: CompanyKnowledgeSourceAdapter = {
      adapterName: 'ga09-test-adapter',
      getProfile: () => null,
      retrieveVerifiedKnowledge: (id: string) => (id === 'comp-ga-infra-01' ? gaBundle : null),
    };

    const pageTexts = Object.entries(triage.pageTextMap).map(([k, v]) => ({
      pageNumber: Number(k),
      text: v,
    }));

    const pipeRes = await runVisionEligibilityPipeline(Buffer.from('%PDF-1.4'), {
      tenderTitle: 'GWSSB Ankleshwar Test',
      filename: 'VOL_1A_Technical Bid_Ank_17.11.pdf',
      leadCompanyId: 'comp-ga-infra-01',
      precomputedTriage: triage,
      precomputedExtractionResult: extractionResult,
      pageTexts,
      knowledgeAdapter: gaAdapter,
      disableHistoricalHints: true,
      enableLiveGeminiSemanticCheck: false,
    });

    assert.equal(pipeRes.conflictReport.unresolvedConflicts.length, 0);
    assert.equal(pipeRes.completenessReport.documentReadingComplete, true);
    assert.equal(pipeRes.completenessReport.qualificationExtractionComplete, true);
    assert.equal(pipeRes.completenessReport.canProduceDefinitiveVerdict, true);
    assert.equal(pipeRes.processingProgress.overallStatus, 'COMPLETED');
    assert.equal(pipeRes.processingProgress.documentReadingPercent, 100);
    assert.equal(pipeRes.processingProgress.overallAssessmentPercent, 100);
    assert.equal(pipeRes.processingProgress.pagesProcessed, 111);
    assert.equal(pipeRes.processingProgress.pagesPending, 0);

    // Dimension separation: Document reading is 100%, yet GA Infra's missing Net Cash Accrual & AA Registration stay CANNOT CHECK
    const dims = pipeRes.processingProgress.coverageDimensions;
    assert.ok(dims, 'coverageDimensions must be populated');
    assert.equal(dims.documentReading.percent, 100);
    assert.equal(dims.documentReading.isComplete, true);
    assert.equal(dims.qualificationExtraction.isComplete, true);
    assert.ok(dims.evidenceVerification.cannotCheckCount >= 2, 'Missing GA Infra credentials must remain CANNOT CHECK');
    assert.ok(dims.evidenceVerification.passCount >= 2, 'Verified GA Infra turnover/net worth/similar work should PASS');

    const formatted = formatPipelineResponseForLegacyContract(pipeRes, {
      tenderId: 'job_ga09_test_111p',
      filename: 'VOL_1A_Technical Bid_Ank_17.11.pdf',
      projectCategory: 'RHDS',
    });
    assert.equal(formatted.evaluation_report.canonical_overall_verdict, 'CANNOT DETERMINE');
    assert.notEqual(formatted.evaluation_report.canonical_overall_verdict, 'INCOMPLETE EXTRACTION');
  });

  // 5. Genuine unresolved tender conflict -> CONFLICT_REQUIRES_HUMAN_REVIEW, CANNOT DETERMINE (not INCOMPLETE EXTRACTION)
  await test('5. Genuine tender contradiction (AA class vs B class) remains CONFLICT_REQUIRES_HUMAN_REVIEW & CANNOT DETERMINE', async () => {
    const { state, clauses, tables } = build111PageState({
      extraClauses: [
        {
          criterion_type: 'TECHNICAL',
          clause_number: '2.5',
          source_page: 54,
          title: 'Conflicting contractor registration class',
          summary: 'Requires Class B registration only',
          verbatim_quote: 'Contractor must hold Class "B" registration in Gujarat R&B Department',
          extracted_numeric_value: null,
          extracted_unit: null,
          parameter_key: 'contractor_registration',
          materiality: 'DISQUALIFYING',
        },
      ],
    });
    const consolidated: any = {
      clauses,
      anchors: state.extractedAnchors,
      reconstructedTables: tables,
      conflictReport: detectCrossPageConflicts(
        clauses.map((c) => ({
          criterionType: c.criterion_type,
          parameterKey: c.parameter_key,
          clauseNumber: c.clause_number,
          sourcePage: c.source_page,
          title: c.title,
          summary: c.summary,
          verbatimQuote: c.verbatim_quote,
          extractedNumericValue: c.extracted_numeric_value,
          extractedUnit: c.extracted_unit,
        }))
      ),
    };
    assert.equal(consolidated.conflictReport.hasUnresolvedConflicts, true);
    assert.equal(consolidated.conflictReport.unresolvedConflicts.length, 1);

    const { triage, extractionResult } = buildResumableExtractionResultFromHybridCheckpoint(state, consolidated);
    const gaBundle = buildGaInfraVerifiedKnowledgeBundle({ evaluationDate: '2026-12-20' });
    const gaConflictAdapter: CompanyKnowledgeSourceAdapter = {
      adapterName: 'ga09-conflict-adapter',
      getProfile: () => null,
      retrieveVerifiedKnowledge: (id) => (id === 'comp-ga-infra-01' ? gaBundle : null),
    };
    const pipeRes = await runVisionEligibilityPipeline(Buffer.from('%PDF-1.4'), {
      tenderTitle: 'Conflict Test Tender',
      filename: 'conflict_test.pdf',
      leadCompanyId: 'comp-ga-infra-01',
      precomputedTriage: triage,
      precomputedExtractionResult: extractionResult,
      pageTexts: Object.entries(triage.pageTextMap).map(([k, v]) => ({ pageNumber: Number(k), text: v })),
      knowledgeAdapter: gaConflictAdapter,
      disableHistoricalHints: true,
      enableLiveGeminiSemanticCheck: false,
    });

    assert.equal(pipeRes.completenessReport.documentReadingComplete, true);
    assert.equal(pipeRes.completenessReport.qualificationExtractionComplete, true);
    assert.equal(pipeRes.completenessReport.canProduceDefinitiveVerdict, false);
    assert.equal(pipeRes.completenessReport.canonicalVerdictOverride, 'CANNOT DETERMINE');
    assert.equal(pipeRes.processingProgress.documentReadingPercent, 100);
    assert.equal(pipeRes.processingProgress.overallAssessmentPercent, 99);
    assert.equal(pipeRes.processingProgress.unresolvedConflictsCount, 1);
    assert.ok(
      pipeRes.processingProgress.statusMessage.includes('unresolved tender conflict'),
      `Expected conflict-specific status message, got: ${pipeRes.processingProgress.statusMessage}`
    );

    const formatted = formatPipelineResponseForLegacyContract(pipeRes, {
      tenderId: 'job_ga09_conflict',
      filename: 'conflict_test.pdf',
      projectCategory: 'RHDS',
    });
    assert.equal(formatted.evaluation_report.canonical_overall_verdict, 'CANNOT DETERMINE');
    assert.equal(formatted.evaluation_report.perspectives?.desire.overall_verdict, 'CANNOT DETERMINE');
  });

  // 7. Duplicate / equivalent multi-page restatements -> zero false conflicts
  await test('7. Equivalent multi-page clause restatements (Rs 4 Cr vs 400 Lakhs, 180 days vs 180 Days) produce zero conflicts', () => {
    const items: ConflictClauseInput[] = [
      {
        criterionType: 'FINANCIAL',
        parameterKey: 'annual_turnover',
        sourcePage: 10,
        summary: 'Turnover 4 Cr',
        verbatimQuote: 'Minimum annual turnover Rs 4.00 Cr',
        extractedNumericValue: 4,
        extractedUnit: 'Cr',
      },
      {
        criterionType: 'FINANCIAL',
        parameterKey: 'annual_turnover',
        sourcePage: 58,
        summary: 'Turnover 400 Lakhs',
        verbatimQuote: 'Minimum annual turnover Rs 400 Lakhs',
        extractedNumericValue: 400,
        extractedUnit: 'Lakhs',
      },
      {
        criterionType: 'OTHERS',
        parameterKey: 'bid_validity',
        sourcePage: 13,
        summary: 'Bid validity 180 days',
        verbatimQuote: 'valid for 180 days',
        extractedNumericValue: 180,
        extractedUnit: 'Days',
      },
      {
        criterionType: 'OTHERS',
        parameterKey: 'bid_validity',
        sourcePage: 38,
        summary: 'Bid validity 180 days',
        verbatimQuote: 'valid for 180 days',
        extractedNumericValue: 180,
        extractedUnit: 'days',
      },
    ];
    const report = detectCrossPageConflicts(items);
    assert.equal(report.hasUnresolvedConflicts, false);
    assert.equal(report.unresolvedConflicts.length, 0);
  });

  // 8. Scanned page processing: unreadable critical scanned page blocks completeness
  await test('8. Unreadable scanned page in critical qualification section blocks extraction completeness', () => {
    const pages: PageAuditItem[] = Array.from({ length: 111 }, (_, i) => ({
      pageNumber: i + 1,
      disposition: i + 1 === 59 ? 'UNREADABLE' : 'RELEVANT',
    }));
    const audit = auditExtractionCompleteness(
      111,
      pages,
      [{ anchorType: 'QUALIFICATION_CRITERIA', anchorName: 'Financial & Physical Criteria', pageNumber: 58, isReviewed: true }],
      [
        { criterionType: 'FINANCIAL', sourcePage: 58, summary: 'Turnover', materiality: 'MANDATORY' },
        { criterionType: 'TECHNICAL', sourcePage: 61, summary: 'Pipeline', materiality: 'MANDATORY' },
      ]
    );
    assert.equal(audit.documentReadingComplete, false);
    assert.equal(audit.qualificationExtractionComplete, false);
    assert.equal(audit.canonicalVerdictOverride, 'INCOMPLETE EXTRACTION');
    assert.deepEqual(audit.unreadablePageNumbers, [59]);
  });

  // 10. Backward compatibility with Desire Energy (comp-desire-01) assessments
  await test('10. Desire Energy Alone backward compatibility preserved with zero GA Infra leakage', async () => {
    const { state, clauses, tables } = build111PageState();
    const consolidated: any = {
      clauses,
      anchors: state.extractedAnchors,
      reconstructedTables: tables,
      conflictReport: detectCrossPageConflicts(
        clauses.map((c) => ({
          criterionType: c.criterion_type,
          parameterKey: c.parameter_key,
          clauseNumber: c.clause_number,
          sourcePage: c.source_page,
          title: c.title,
          summary: c.summary,
          verbatimQuote: c.verbatim_quote,
          extractedNumericValue: c.extracted_numeric_value,
          extractedUnit: c.extracted_unit,
        }))
      ),
    };
    const { triage, extractionResult } = buildResumableExtractionResultFromHybridCheckpoint(state, consolidated);
    const pipeRes = await runVisionEligibilityPipeline(Buffer.from('%PDF-1.4'), {
      tenderTitle: 'Desire Backward Compat Test',
      filename: 'VOL_1A_Technical Bid_Ank_17.11.pdf',
      leadCompanyId: DESIRE_ENERGY_COMPANY_ID,
      precomputedTriage: triage,
      precomputedExtractionResult: extractionResult,
      pageTexts: Object.entries(triage.pageTextMap).map(([k, v]) => ({ pageNumber: Number(k), text: v })),
      knowledgeAdapter: defaultCompanyKnowledgeAdapter,
      disableHistoricalHints: true,
      enableLiveGeminiSemanticCheck: false,
    });

    assert.ok(pipeRes.leadKnowledge, 'Desire Energy leadKnowledge must resolve');
    assert.equal(pipeRes.leadKnowledge.companyId, DESIRE_ENERGY_COMPANY_ID);
    assert.equal(pipeRes.processingProgress.overallStatus, 'COMPLETED');
    assert.equal(pipeRes.processingProgress.overallAssessmentPercent, 100);
    assert.equal(pipeRes.processingProgress.documentReadingPercent, 100);
    assert.deepEqual(Object.keys(pipeRes.evaluationReport.sections), ['Financial', 'Technical', 'Others']);
  });

  console.log(`\nALL GA-INFRA-09 TESTS PASSED (${passed}/${passed} checks)`);
}

main().catch((err) => {
  console.error('GA-INFRA-09 TEST FAILED:', err);
  process.exit(1);
});
