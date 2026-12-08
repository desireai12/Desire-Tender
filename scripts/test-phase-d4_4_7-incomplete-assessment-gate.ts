/**
 * Phase D4.4.7 — Prevent Assessment on Incomplete Gemini Vision Extraction Test Suite
 *
 * Verifies that Stages 5–9 stay PENDING and do NOT execute whenever extraction coverage
 * is incomplete (0/684, 7/684, 429/overload, serverless slice continuation, or invalid/missing
 * coverage metadata), while preserving partial extracted data and executing Stages 5–9 normally
 * once complete coverage is achieved.
 *
 * NOTE: Uses deterministic mock Gemini responses (0 live API calls, $0 cost).
 */

import * as fs from 'fs';
import * as path from 'path';
import { PDFDocument } from 'pdf-lib';
import {
  runVisionEligibilityPipeline,
  isExtractionCoverageComplete,
  formatPipelineResponseForLegacyContract,
  type VisionPipelineDownstreamDeps,
} from '../apps/web/src/lib/new-eligibility/visionEligibilityPipeline';
import { InMemoryCheckpointStore } from '../apps/web/src/lib/new-eligibility/extractionCheckpoint';
import { detectCrossPageConflicts } from '../apps/web/src/lib/new-eligibility/crossPageConflictDetector';
import { verifyCriterionEvidence } from '../apps/web/src/lib/new-eligibility/evidenceVerifier';
import { auditExtractionCompleteness } from '../apps/web/src/lib/new-eligibility/completenessAuditor';
import {
  defaultCompanyKnowledgeAdapter,
  findHistoricalTenderReferences,
  type CompanyKnowledgeSourceAdapter,
} from '../apps/web/src/lib/new-eligibility/verifiedCompanyKnowledge';
import {
  buildGenericTenderSpecFromVerifiedExtraction,
  evaluateGenericTender,
} from '../apps/web/src/lib/new-eligibility/genericTenderEvaluator';
import { verifyEvaluationReportWithAi } from '../apps/web/src/lib/new-eligibility/aiEvidenceVerifier';
import { ELIGIBILITY_CONFIG } from '../apps/web/src/lib/eligibility.config';

function createDownstreamSpyBundle() {
  const counts = {
    detectCrossPageConflicts: 0,
    verifyCriterionEvidence: 0,
    auditExtractionCompleteness: 0,
    retrieveVerifiedKnowledge: 0,
    findHistoricalTenderReferences: 0,
    buildGenericTenderSpecFromVerifiedExtraction: 0,
    evaluateGenericTender: 0,
    verifyEvaluationReportWithAi: 0,
    formatPipelineResponseForLegacyContract: 0,
  };

  const knowledgeAdapter: CompanyKnowledgeSourceAdapter = {
    retrieveVerifiedKnowledge: (...args) => {
      counts.retrieveVerifiedKnowledge++;
      return defaultCompanyKnowledgeAdapter.retrieveVerifiedKnowledge(...args);
    },
  };

  const pipelineDeps: VisionPipelineDownstreamDeps = {
    detectCrossPageConflicts: (...args) => {
      counts.detectCrossPageConflicts++;
      return detectCrossPageConflicts(...args);
    },
    verifyCriterionEvidence: (...args) => {
      counts.verifyCriterionEvidence++;
      return verifyCriterionEvidence(...args);
    },
    auditExtractionCompleteness: (...args) => {
      counts.auditExtractionCompleteness++;
      return auditExtractionCompleteness(...args);
    },
    findHistoricalTenderReferences: (...args) => {
      counts.findHistoricalTenderReferences++;
      return findHistoricalTenderReferences(...args);
    },
    buildGenericTenderSpecFromVerifiedExtraction: (...args) => {
      counts.buildGenericTenderSpecFromVerifiedExtraction++;
      return buildGenericTenderSpecFromVerifiedExtraction(...args);
    },
    evaluateGenericTender: (...args) => {
      counts.evaluateGenericTender++;
      return evaluateGenericTender(...args);
    },
    verifyEvaluationReportWithAi: async (...args) => {
      counts.verifyEvaluationReportWithAi++;
      return verifyEvaluationReportWithAi(...args);
    },
  };

  const formatLegacy: typeof formatPipelineResponseForLegacyContract = (...args) => {
    counts.formatPipelineResponseForLegacyContract++;
    return formatPipelineResponseForLegacyContract(...args);
  };

  const totalDownstreamCalls = () =>
    counts.detectCrossPageConflicts +
    counts.verifyCriterionEvidence +
    counts.auditExtractionCompleteness +
    counts.retrieveVerifiedKnowledge +
    counts.findHistoricalTenderReferences +
    counts.buildGenericTenderSpecFromVerifiedExtraction +
    counts.evaluateGenericTender +
    counts.verifyEvaluationReportWithAi +
    counts.formatPipelineResponseForLegacyContract;

  return { counts, knowledgeAdapter, pipelineDeps, formatLegacy, totalDownstreamCalls };
}

let passed = 0;
let failed = 0;

function check(name: string, cond: boolean, detail?: string) {
  if (cond) {
    passed++;
    console.log(`  [PASS] ${name}${detail ? ` — ${detail}` : ''}`);
  } else {
    failed++;
    console.error(`  [FAIL] ${name}${detail ? ` — ${detail}` : ''}`);
  }
}

const ASSESSMENT_STAGE_KEYS = [
  'TABLE_RECONSTRUCTION',
  'CRITERIA_EXTRACTION',
  'COMPANY_EVIDENCE_RETRIEVAL',
  'AI_ELIGIBILITY_VERIFICATION',
  'FINAL_REPORT_GENERATION',
];

async function buildPagesPdf(n: number): Promise<Buffer> {
  const doc = await PDFDocument.create();
  for (let i = 0; i < n; i++) {
    const p = doc.addPage([595, 842]);
    if (i === 1) p.drawText('Minimum average annual turnover of Rs. 15 Cr.', { x: 40, y: 780, size: 12 });
    else if (i === 5) p.drawText('Completed similar water supply work of Rs. 10 Cr.', { x: 40, y: 780, size: 12 });
    else p.drawText(`Page ${i + 1}`, { x: 40, y: 780, size: 12 });
  }
  return Buffer.from(await doc.save());
}

function makeBatchPayload(pages: number[], withFinancial: boolean, withTechnical: boolean) {
  const clauses: any[] = [];
  if (withFinancial) {
    clauses.push({
      criterion_type: 'FINANCIAL',
      taxonomy_group: 'FINANCIAL',
      clause_number: '2.1',
      source_page: 2,
      summary: 'Turnover Rs. 15 Cr',
      verbatim_quote: 'Minimum average annual turnover of Rs. 15 Cr.',
      parameter_key: 'ANNUAL_TURNOVER_CR',
      extracted_numeric_value: 15,
      extracted_unit: 'Cr',
      confidence: 0.98,
      materiality: 'MANDATORY',
    });
  }
  if (withTechnical) {
    clauses.push({
      criterion_type: 'TECHNICAL',
      taxonomy_group: 'TECHNICAL',
      clause_number: '3.1',
      source_page: 6,
      summary: 'Similar work Rs. 10 Cr',
      verbatim_quote: 'Completed similar water supply work of Rs. 10 Cr.',
      parameter_key: 'SIMILAR_WORK_VALUE_CR',
      extracted_numeric_value: 10,
      extracted_unit: 'Cr',
      confidence: 0.97,
      materiality: 'MANDATORY',
    });
  }
  return {
    pages_processed: pages.map((p) => ({
      page_number: p,
      is_scanned_or_degraded: false,
      detected_category: withFinancial ? 'FINANCIAL' : 'TECHNICAL',
      has_tables: withFinancial,
      has_qualification_criteria: true,
    })),
    structural_anchors: withFinancial
      ? [{ anchor_type: 'QUALIFICATION_CRITERIA', anchor_name: 'Eligibility', page_number: 2, confidence: 0.98 }]
      : [],
    structured_tables: withFinancial
      ? [
          {
            table_id: 'TBL_1',
            table_title: 'Financial Thresholds',
            source_page: 2,
            page_range: [2, 2],
            header_rows: [['Param', 'Value']],
            body_rows: [['Turnover', 'Rs. 15 Cr']],
            footnotes: [],
            continues_from_previous_page: false,
            continues_to_next_page: false,
          },
        ]
      : [],
    extracted_clauses: clauses,
  };
}

async function main() {
  console.log('=== PHASE D4.4.7 — PREVENT ASSESSMENT ON INCOMPLETE EXTRACTION TESTS [MOCK] ===\n');

  // 1. Missing or invalid coverage metadata -> fail closed
  console.log('1. Fail-Closed Coverage Metadata Guard (684/684 & Invalid Cases)');
  check('null coverage fails closed', !isExtractionCoverageComplete(null));
  check('undefined coverage fails closed', !isExtractionCoverageComplete(undefined));
  check('isComplete=true with totalPages=0 fails closed', !isExtractionCoverageComplete({ isComplete: true, verdictStatus: 'READY_FOR_EVALUATION', totalPages: 0, terminalPagesCount: 0, unprocessedPages: [], failedOrUnreadablePages: [], totalBatches: 1, completedBatches: 1, pendingBatches: [], failedBatches: [], reason: '' }));
  check('isComplete=true with unprocessedPages fails closed', !isExtractionCoverageComplete({ isComplete: true, verdictStatus: 'READY_FOR_EVALUATION', totalPages: 684, terminalPagesCount: 7, unprocessedPages: [8], failedOrUnreadablePages: [], totalBatches: 229, completedBatches: 229, pendingBatches: [], failedBatches: [], reason: '' }));
  check('isComplete=true with failedBatches fails closed', !isExtractionCoverageComplete({ isComplete: true, verdictStatus: 'READY_FOR_EVALUATION', totalPages: 684, terminalPagesCount: 684, unprocessedPages: [], failedOrUnreadablePages: [], totalBatches: 229, completedBatches: 229, pendingBatches: [], failedBatches: [2], reason: '' }));
  check('7/684 partial coverage returns false', !isExtractionCoverageComplete({ isComplete: false, verdictStatus: 'INCOMPLETE_EXTRACTION', totalPages: 684, terminalPagesCount: 7, unprocessedPages: [8, 9], failedOrUnreadablePages: [], totalBatches: 229, completedBatches: 2, pendingBatches: [2], failedBatches: [], reason: '' }, 684));
  check('Missing terminalPagesCount fails closed', !isExtractionCoverageComplete({ isComplete: true, verdictStatus: 'READY_FOR_EVALUATION', totalPages: 684, unprocessedPages: [], failedOrUnreadablePages: [], totalBatches: 229, completedBatches: 229, pendingBatches: [], failedBatches: [], reason: '' } as any, 684));
  check('terminalPagesCount < totalPages fails closed', !isExtractionCoverageComplete({ isComplete: true, verdictStatus: 'READY_FOR_EVALUATION', totalPages: 684, terminalPagesCount: 680, unprocessedPages: [], failedOrUnreadablePages: [], totalBatches: 229, completedBatches: 229, pendingBatches: [], failedBatches: [], reason: '' }, 684));
  check('Missing failedOrUnreadablePages fails closed (never assumes empty array)', !isExtractionCoverageComplete({ isComplete: true, verdictStatus: 'READY_FOR_EVALUATION', totalPages: 684, terminalPagesCount: 684, unprocessedPages: [], totalBatches: 229, completedBatches: 229, pendingBatches: [], failedBatches: [], reason: '' } as any, 684));
  check('Non-empty failedOrUnreadablePages fails closed', !isExtractionCoverageComplete({ isComplete: true, verdictStatus: 'READY_FOR_EVALUATION', totalPages: 684, terminalPagesCount: 684, unprocessedPages: [], failedOrUnreadablePages: [14], totalBatches: 229, completedBatches: 229, pendingBatches: [], failedBatches: [], reason: '' }, 684));
  check('Incorrect verdictStatus (INCOMPLETE_EXTRACTION) fails closed', !isExtractionCoverageComplete({ isComplete: true, verdictStatus: 'INCOMPLETE_EXTRACTION', totalPages: 684, terminalPagesCount: 684, unprocessedPages: [], failedOrUnreadablePages: [], totalBatches: 229, completedBatches: 229, pendingBatches: [], failedBatches: [], reason: '' }, 684));
  check('Mismatch between coverage.totalPages (680) and triage.totalPages (684) fails closed', !isExtractionCoverageComplete({ isComplete: true, verdictStatus: 'READY_FOR_EVALUATION', totalPages: 680, terminalPagesCount: 680, unprocessedPages: [], failedOrUnreadablePages: [], totalBatches: 229, completedBatches: 229, pendingBatches: [], failedBatches: [], reason: '' }, 684));
  check('684/684 complete coverage (229/229 batches, 0 pending/failed, matching triage.totalPages) returns true', isExtractionCoverageComplete({ isComplete: true, verdictStatus: 'READY_FOR_EVALUATION', totalPages: 684, terminalPagesCount: 684, unprocessedPages: [], failedOrUnreadablePages: [], totalBatches: 229, completedBatches: 229, pendingBatches: [], failedBatches: [], reason: '' }, 684));

  // Progress UI honest pending vs completed state check (ProcessingProgressPanel.tsx)
  const panelSrc = fs.readFileSync(
    path.resolve(__dirname, '../apps/web/src/components/ProcessingProgressPanel.tsx'),
    'utf8'
  );
  check(
    'ProcessingProgressPanel displays Pending extraction & Not available yet while pagesPending > 0 and restores % on completion',
    panelSrc.includes('progress.pagesPending > 0') &&
      panelSrc.includes('Pending extraction') &&
      panelSrc.includes('Eligibility Verdict: Not available yet') &&
      panelSrc.includes('Full AI Eligibility Assessment: ${progress.overallAssessmentPercent}%')
  );

  // Build 12-page synthetic PDF with 3 batches (Pages 1-4, 4-7, 7-12) mirroring 0/684, 7/684, 429, slice pause, and complete runs
  const pdf12 = await buildPagesPdf(12);
  const batchPlan = [
    { batchIndex: 0, pageNumbers: [1, 2, 3, 4], startPage: 1, endPage: 4, overlapPages: [], priority: 'CRITICAL' as const, reason: 'B1' },
    { batchIndex: 1, pageNumbers: [4, 5, 6, 7], startPage: 4, endPage: 7, overlapPages: [4], priority: 'STANDARD' as const, reason: 'B2' },
    { batchIndex: 2, pageNumbers: [7, 8, 9, 10, 11, 12], startPage: 7, endPage: 12, overlapPages: [7], priority: 'STANDARD' as const, reason: 'B3' },
  ];

  const origFetch = globalThis.fetch;
  try {
    // 2. 0 pages processed (immediate 503 overload on Batch 1)
    console.log('\n2. 0 Pages Processed (Immediate Overload) -> Stages 5-9 PENDING & 0 Downstream Calls');
    const zeroSpy = createDownstreamSpyBundle();
    globalThis.fetch = (async () => ({
      ok: false,
      status: 503,
      headers: { get: (k: string) => (k.toLowerCase() === 'retry-after' ? '30' : null) },
      json: async () => ({ error: { message: 'This model is currently experiencing high demand.' } }),
      text: async () => 'high demand',
    })) as any;

    const zeroRun = await runVisionEligibilityPipeline(pdf12, {
      tenderTitle: 'Zero Pages Test',
      filename: 'zero_pages.pdf',
      geminiApiKey: 'AIzaSy_MOCK_KEY',
      developerApiProjectTier: 'FREE',
      enableLiveGeminiSemanticCheck: false,
      interBatchDelayMs: 0,
      maxRetries: 0,
      overrideBatchPlan: batchPlan,
      checkpointStore: new InMemoryCheckpointStore(),
      maxBatchesPerInvocation: 2,
      knowledgeAdapter: zeroSpy.knowledgeAdapter,
      pipelineDeps: zeroSpy.pipelineDeps,
    });
    const zeroStagesPending = ASSESSMENT_STAGE_KEYS.every((k) => zeroRun.processingProgress.stages.find((s) => s.key === k)?.status === 'PENDING');
    check('0 pages: Stages 5-9 all stay PENDING & aiVerifications deferred', zeroStagesPending && Object.keys(zeroRun.aiVerifications).length === 0 && zeroRun.processingProgress.overallAssessmentPercent <= 16, `assessment=${zeroRun.processingProgress.overallAssessmentPercent}%`);
    check(
      '0 pages: ZERO runtime invocations of evaluator, knowledge, hints, conflict, verification, audit, AI check & report formatter',
      zeroSpy.totalDownstreamCalls() === 0 &&
        zeroRun.evaluationDeferred === true &&
        zeroRun.evaluationReport.overallVerdict === 'INCOMPLETE_EXTRACTION' &&
        zeroRun.leadKnowledge === null &&
        zeroRun.tenderSpec === null &&
        zeroRun.evaluationReport.sections.Financial.length === 0 &&
        zeroRun.evaluationReport.sections.Technical.length === 0 &&
        zeroRun.evaluationReport.sections.Others.length === 0,
      `downstreamCalls=${zeroSpy.totalDownstreamCalls()}, verdict=${zeroRun.evaluationReport.overallVerdict}`
    );

    // 3. 7 pages processed (Batches 1-2 succeed, serverless continuation pause before Batch 3)
    console.log('\n3. Partial Extraction (7 Pages via Serverless Continuation) -> Stages 5-9 PENDING, 0 Downstream Calls, Partial Data Preserved');
    const sliceSpy = createDownstreamSpyBundle();
    const store7 = new InMemoryCheckpointStore();
    let callNum = 0;
    globalThis.fetch = (async () => {
      const idx = callNum++;
      const payload = idx === 0 ? makeBatchPayload([1, 2, 3, 4], true, false) : makeBatchPayload([4, 5, 6, 7], false, true);
      return {
        ok: true,
        status: 200,
        headers: { get: () => null },
        json: async () => ({
          candidates: [{ content: { parts: [{ text: JSON.stringify(payload) }] }, finishReason: 'STOP' }],
          usageMetadata: { promptTokenCount: 1000, candidatesTokenCount: 300, totalTokenCount: 1300 },
        }),
        text: async () => JSON.stringify(payload),
      } as any;
    }) as any;

    const sliceRun = await runVisionEligibilityPipeline(pdf12, {
      tenderTitle: 'Partial 7-Page Continuation Test',
      filename: 'partial_7p.pdf',
      geminiApiKey: 'AIzaSy_MOCK_KEY',
      developerApiProjectTier: 'FREE',
      enableLiveGeminiSemanticCheck: false,
      interBatchDelayMs: 0,
      maxRetries: 0,
      overrideBatchPlan: batchPlan,
      checkpointStore: store7,
      maxBatchesPerInvocation: 2,
      knowledgeAdapter: sliceSpy.knowledgeAdapter,
      pipelineDeps: sliceSpy.pipelineDeps,
      pageTexts: [
        { pageNumber: 2, text: 'Minimum average annual turnover of Rs. 15 Cr.' },
        { pageNumber: 6, text: 'Completed similar water supply work of Rs. 10 Cr.' },
      ],
    });
    const sliceStagesPending = ASSESSMENT_STAGE_KEYS.every((k) => sliceRun.processingProgress.stages.find((s) => s.key === k)?.status === 'PENDING');
    check(
      'Partial continuation (7/12 pages): Stages 5-9 stay PENDING, NOT 56%, partial clauses/tables preserved',
      sliceStagesPending &&
        sliceRun.processingProgress.pagesProcessed === 7 &&
        sliceRun.processingProgress.overallAssessmentPercent < 50 &&
        sliceRun.extractionResult.extraction.all_clauses.length === 2 &&
        sliceRun.extractionResult.reconstructedTables.length === 1 &&
        Object.keys(sliceRun.aiVerifications).length === 0,
      `pages=${sliceRun.processingProgress.pagesProcessed}/12, assessment=${sliceRun.processingProgress.overallAssessmentPercent}%, clauses=${sliceRun.extractionResult.extraction.all_clauses.length}, tables=${sliceRun.extractionResult.reconstructedTables.length}`
    );
    check(
      'Partial continuation (7/12): ZERO runtime invocations of downstream assessment functions & deferred placeholder preserves checkpoint',
      sliceSpy.totalDownstreamCalls() === 0 &&
        sliceRun.evaluationDeferred === true &&
        sliceRun.evaluationReport.overallVerdict === 'INCOMPLETE_EXTRACTION' &&
        sliceRun.evaluationReport.sections.Financial.length === 0 &&
        sliceRun.evaluationReport.sections.Technical.length === 0 &&
        sliceRun.evaluationReport.sections.Others.length === 0 &&
        sliceRun.extractionResult.checkpointState.batches[0].status === 'COMPLETED' &&
        sliceRun.extractionResult.checkpointState.batches[1].status === 'COMPLETED' &&
        sliceRun.extractionResult.checkpointState.batches[2].status === 'PENDING',
      `downstreamCalls=${sliceSpy.totalDownstreamCalls()}, completedBatches=${sliceRun.extractionResult.coverage.completedBatches}/3`
    );

    // 4. Partial extraction after 429 on Batch 3 (resuming from 7/12 pages!)
    console.log('\n4. Partial Extraction After 429 on Batch 3 -> Stages 5-9 PENDING, 0 Downstream Calls, 7 Pages Preserved');
    const pause429Spy = createDownstreamSpyBundle();
    globalThis.fetch = (async () => ({
      ok: false,
      status: 429,
      headers: { get: (k: string) => (k.toLowerCase() === 'retry-after' ? '25' : null) },
      json: async () => ({ error: { message: 'This model is currently experiencing high demand. Spikes in demand are usually temporary.' } }),
      text: async () => 'high demand',
    })) as any;

    const pause429Run = await runVisionEligibilityPipeline(pdf12, {
      tenderTitle: 'Partial 7-Page Continuation Test',
      filename: 'partial_7p.pdf',
      geminiApiKey: 'AIzaSy_MOCK_KEY',
      developerApiProjectTier: 'FREE',
      enableLiveGeminiSemanticCheck: false,
      interBatchDelayMs: 0,
      maxRetries: 0,
      overrideBatchPlan: batchPlan,
      checkpointStore: store7,
      maxBatchesPerInvocation: 2,
      knowledgeAdapter: pause429Spy.knowledgeAdapter,
      pipelineDeps: pause429Spy.pipelineDeps,
      pageTexts: [
        { pageNumber: 2, text: 'Minimum average annual turnover of Rs. 15 Cr.' },
        { pageNumber: 6, text: 'Completed similar water supply work of Rs. 10 Cr.' },
      ],
    });
    const pause429StagesPending = ASSESSMENT_STAGE_KEYS.every((k) => pause429Run.processingProgress.stages.find((s) => s.key === k)?.status === 'PENDING');
    check(
      '429 overload on Batch 3: Stages 5-9 stay PENDING, 7 pages & 2 clauses preserved, no ELIGIBLE/INELIGIBLE verdict',
      pause429StagesPending &&
        pause429Run.processingProgress.pagesProcessed === 7 &&
        pause429Run.extractionResult.extraction.all_clauses.length === 2 &&
        pause429Run.evaluationReport.overallVerdict === 'INCOMPLETE_EXTRACTION' &&
        pause429Run.completenessReport.canonicalVerdictOverride === 'INCOMPLETE EXTRACTION' &&
        Object.keys(pause429Run.aiVerifications).length === 0,
      `assessment=${pause429Run.processingProgress.overallAssessmentPercent}%, status=${pause429Run.processingProgress.overallStatus}`
    );
    check(
      '429 overload on Batch 3: ZERO runtime invocations of downstream assessment functions & Batch 3 stays RETRY_PENDING',
      pause429Spy.totalDownstreamCalls() === 0 &&
        pause429Run.evaluationDeferred === true &&
        pause429Run.extractionResult.checkpointState.batches[0].status === 'COMPLETED' &&
        pause429Run.extractionResult.checkpointState.batches[1].status === 'COMPLETED' &&
        pause429Run.extractionResult.checkpointState.batches[2].status === 'RETRY_PENDING',
      `downstreamCalls=${pause429Spy.totalDownstreamCalls()}, batch3=${pause429Run.extractionResult.checkpointState.batches[2].status}`
    );

    // 5. Streaming route coverage gate verification (route.ts + legacy formatter skip check)
    console.log('\n5. Streaming Route Coverage Gate (Malformed / Partial / Inconsistent Coverage Never Calls Formatter)');
    const routeSrc = fs.readFileSync(
      path.resolve(__dirname, '../apps/web/src/app/api/v1/[...path]/route.ts'),
      'utf8'
    );
    check(
      'route.ts uses isExtractionCoverageComplete(coverage, pipelineRes.triage?.totalPages) before formatPipelineResponseForLegacyContract()',
      routeSrc.includes('isExtractionCoverageComplete(coverage, pipelineRes.triage?.totalPages)') &&
        routeSrc.indexOf('isExtractionCoverageComplete(coverage, pipelineRes.triage?.totalPages)') <
          routeSrc.indexOf('formatPipelineResponseForLegacyContract(pipelineRes')
    );

    const routeGateSpy = createDownstreamSpyBundle();
    const invalidCoverages: Array<{ label: string; cov: any; expectedPages: number }> = [
      { label: '7/684 partial', cov: { isComplete: false, verdictStatus: 'INCOMPLETE_EXTRACTION', totalPages: 684, terminalPagesCount: 7, unprocessedPages: [8], failedOrUnreadablePages: [], totalBatches: 229, completedBatches: 2, pendingBatches: [2], failedBatches: [], reason: '' }, expectedPages: 684 },
      { label: 'null coverage', cov: null, expectedPages: 684 },
      { label: 'malformed coverage (missing arrays)', cov: { isComplete: true, verdictStatus: 'READY_FOR_EVALUATION', totalPages: 684, terminalPagesCount: 684, totalBatches: 229, completedBatches: 229 }, expectedPages: 684 },
      { label: 'inconsistent totalPages vs terminalPagesCount', cov: { isComplete: true, verdictStatus: 'READY_FOR_EVALUATION', totalPages: 684, terminalPagesCount: 680, unprocessedPages: [], failedOrUnreadablePages: [], totalBatches: 229, completedBatches: 229, pendingBatches: [], failedBatches: [], reason: '' }, expectedPages: 684 },
    ];
    for (const tc of invalidCoverages) {
      if (isExtractionCoverageComplete(tc.cov, tc.expectedPages)) {
        routeGateSpy.formatLegacy(pause429Run, { tenderId: 'blocked', filename: 'blocked.pdf' });
      }
    }
    check(
      'Route gate blocks formatPipelineResponseForLegacyContract() (0 calls) on 7/684, null, malformed, and inconsistent coverage',
      routeGateSpy.counts.formatPipelineResponseForLegacyContract === 0,
      `formatterCalls=${routeGateSpy.counts.formatPipelineResponseForLegacyContract}`
    );

    // 6. Complete coverage (Batch 3 succeeds -> 12/12 pages) -> Stages 5-9 execute normally exactly once!
    console.log('\n6. Complete Coverage (12/12 Pages) -> Downstream Functions Execute Normally Exactly Once');
    const completeSpy = createDownstreamSpyBundle();
    let resumedBatchCalls = 0;
    globalThis.fetch = (async () => {
      resumedBatchCalls++;
      const payload = makeBatchPayload([7, 8, 9, 10, 11, 12], false, false);
      return {
        ok: true,
        status: 200,
        headers: { get: () => null },
        json: async () => ({
          candidates: [{ content: { parts: [{ text: JSON.stringify(payload) }] }, finishReason: 'STOP' }],
          usageMetadata: { promptTokenCount: 1000, candidatesTokenCount: 250, totalTokenCount: 1250 },
        }),
        text: async () => JSON.stringify(payload),
      } as any;
    }) as any;

    const completeRun = await runVisionEligibilityPipeline(pdf12, {
      tenderTitle: 'Partial 7-Page Continuation Test',
      filename: 'partial_7p.pdf',
      geminiApiKey: 'AIzaSy_MOCK_KEY',
      developerApiProjectTier: 'FREE',
      enableLiveGeminiSemanticCheck: false,
      interBatchDelayMs: 0,
      maxRetries: 0,
      overrideBatchPlan: batchPlan,
      checkpointStore: store7,
      maxBatchesPerInvocation: 2,
      knowledgeAdapter: completeSpy.knowledgeAdapter,
      pipelineDeps: completeSpy.pipelineDeps,
      pageTexts: [
        { pageNumber: 2, text: 'Minimum average annual turnover of Rs. 15 Cr.' },
        { pageNumber: 6, text: 'Completed similar water supply work of Rs. 10 Cr.' },
      ],
    });
    const formattedComplete = completeSpy.formatLegacy(completeRun, {
      tenderId: 'complete-12p',
      filename: 'partial_7p.pdf',
    });
    const allStagesComplete = completeRun.processingProgress.stages.every((s) => s.status === 'COMPLETED');
    check(
      'Complete coverage (12/12): All 9 stages COMPLETED, resumed ONLY Batch 3 (1 Gemini call), report order Financial -> Technical -> Others',
      allStagesComplete &&
        resumedBatchCalls === 1 &&
        completeRun.evaluationDeferred === false &&
        completeRun.processingProgress.overallStatus === 'COMPLETED' &&
        completeRun.processingProgress.overallAssessmentPercent === 100 &&
        Object.keys(completeRun.aiVerifications).length > 0 &&
        Object.keys(formattedComplete.sections).join(' -> ') === 'Financial -> Technical -> Others' &&
        ELIGIBILITY_CONFIG.sectionOrder.join(' -> ') === 'Financial -> Technical -> Others',
      `status=${completeRun.processingProgress.overallStatus}, resumedBatchCalls=${resumedBatchCalls}, verified=${Object.keys(completeRun.aiVerifications).length}`
    );
    check(
      'Complete coverage (12/12): Every downstream assessment function invoked exactly once (verifyCriterionEvidence >= 1)',
      completeSpy.counts.detectCrossPageConflicts === 1 &&
        completeSpy.counts.verifyCriterionEvidence >= 1 &&
        completeSpy.counts.auditExtractionCompleteness === 1 &&
        completeSpy.counts.retrieveVerifiedKnowledge === 1 &&
        completeSpy.counts.findHistoricalTenderReferences === 1 &&
        completeSpy.counts.buildGenericTenderSpecFromVerifiedExtraction === 1 &&
        completeSpy.counts.evaluateGenericTender === 1 &&
        completeSpy.counts.verifyEvaluationReportWithAi === 1 &&
        completeSpy.counts.formatPipelineResponseForLegacyContract === 1,
      JSON.stringify(completeSpy.counts)
    );
  } finally {
    globalThis.fetch = origFetch;
  }

  console.log(`\n=== PHASE D4.4.7 SUMMARY: ${passed} passed, ${failed} failed ===`);
  if (failed > 0) process.exit(1);
}

main().catch((err) => {
  console.error('[FATAL]', err);
  process.exit(1);
});
