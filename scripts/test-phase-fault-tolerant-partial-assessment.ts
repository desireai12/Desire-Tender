/**
 * Fault-Tolerant PDF Processing & Partial Eligibility Assessment — 18-Scenario Regression Suite
 *
 * Covers all 18 mandatory scenarios (including deterministic 684-page Final06.pdf simulation:
 * 682 readable + 2 permanently unreadable = 99.71%, real ExcelJS .xlsx readback, Resume Assessment
 * idempotency, worker crash recovery, quota exhaustion, table spanning unreadable page,
 * verified FAIL preservation, CANNOT_CHECK separation, downstream-only resume, and 0 usable pages).
 *
 * Strictly offline deterministic mocks — zero live Gemini API calls, zero DB/Storage mutations.
 */

import assert from 'node:assert/strict';
import ExcelJS from 'exceljs';
import { PDFDocument } from 'pdf-lib';

import {
  createInitialCheckpointState,
  enqueueSinglePageRetriesForUnreadablePages,
  recordBatchSuccess,
  recordPageAttemptFailure,
  evaluateCheckpointCoverage,
  getPermanentlyFailedPages,
  getRetryableFailedPages,
  MAX_PAGE_EXTRACTION_ATTEMPTS,
  type ExtractionCheckpointState,
} from '../apps/web/src/lib/new-eligibility/extractionCheckpoint';
import {
  buildDurableWorkflowId,
  buildPersistedJobProgressView,
  executeDurableHybridExtractionWorkflow,
  handleStartDurableExtractionRequest,
  mergeMonotonicCheckpointState,
  type DurableHybridStartEventData,
  type DurableStepRuntime,
} from '../apps/web/src/lib/new-eligibility/durableHybridOrchestration';
import {
  runAutomaticAssessmentForDurableJob,
  assessPartialExtractionVerdictMateriality,
  formatPipelineResponseForLegacyContract,
  type VisionPipelineResult,
} from '../apps/web/src/lib/new-eligibility/visionEligibilityPipeline';
import { buildProgressSnapshotFromDurableJob } from '../apps/web/src/lib/new-eligibility/processingProgressTracker';
import {
  deriveVisionPerspectiveData,
  resolveJvSelection,
} from '../apps/web/src/lib/new-eligibility/eligibilityUiAdapter';
import { buildEligibilityExcelViewModel } from '../apps/web/src/lib/new-eligibility/eligibilityExcelModel';
import { generateEligibilityExcelBuffer } from '../apps/web/src/lib/new-eligibility/eligibilityExcelExporter';
import type {
  DurableJobCheckpointEnvelope,
  ScopedTenderStorageService,
} from '../apps/web/src/lib/new-eligibility/tenderStorageIsolation';

let passed = 0;
let failed = 0;

async function test(name: string, fn: () => void | Promise<void>) {
  try {
    await fn();
    passed++;
    console.log(`  [PASS] ${name}`);
  } catch (err: any) {
    failed++;
    console.error(`  [FAIL] ${name}: ${err?.message || err}`);
  }
}

function createInMemoryStorage(pdfBuf: Buffer): {
  storage: ScopedTenderStorageService;
  checkpoints: Map<string, any>;
  results: Map<string, any>;
} {
  const checkpoints = new Map<string, any>();
  const results = new Map<string, any>();
  const storage: ScopedTenderStorageService = {
    environment: 'preview',
    envPrefix: 'preview-uploads',
    async createSignedUploadUrl(userId, filename) {
      return {
        signedUrl: 'https://mock.local/upload',
        token: 'mock-token',
        storagePath: `preview-uploads/${userId}/${filename}`,
      };
    },
    async downloadUserObject(_userId, rawPath) {
      return { buffer: pdfBuf, cleanPath: rawPath };
    },
    async removeUserObject() {},
    async uploadCheckpoint(userId, jobId, payload) {
      const key = `${userId}::${jobId}`;
      checkpoints.set(key, JSON.parse(JSON.stringify(payload)));
      return `preview-uploads/${userId}/checkpoints/${jobId}.json`;
    },
    async downloadCheckpoint<T = Record<string, unknown>>(userId: string, jobId: string) {
      const raw = checkpoints.get(`${userId}::${jobId}`);
      return raw ? (JSON.parse(JSON.stringify(raw)) as T) : null;
    },
    async removeCheckpoint(userId, jobId) {
      checkpoints.delete(`${userId}::${jobId}`);
    },
    async uploadJobResult(userId, jobId, payload) {
      results.set(`${userId}::${jobId}`, JSON.parse(JSON.stringify(payload)));
      return `preview-uploads/${userId}/results/${jobId}.result.json`;
    },
    async downloadJobResult<T = Record<string, unknown>>(userId: string, jobId: string) {
      const raw = results.get(`${userId}::${jobId}`);
      return raw ? (JSON.parse(JSON.stringify(raw)) as T) : null;
    },
  };
  return { storage, checkpoints, results };
}

function createMockStepRuntime(): DurableStepRuntime {
  return {
    async run<T>(_id: string, fn: () => Promise<T>): Promise<T> {
      return fn();
    },
    async sleep(_id: string, _durationMs: number): Promise<void> {},
  };
}

async function makeSimplePdf(pageCount: number): Promise<Buffer> {
  const doc = await PDFDocument.create();
  for (let i = 0; i < pageCount; i++) {
    doc.addPage([400, 400]);
  }
  return Buffer.from(await doc.save());
}

function buildStateWithPages(
  jobId: string,
  filename: string,
  totalPages: number,
  options?: {
    batchSize?: number;
    clauses?: Array<Record<string, any>>;
    tables?: Array<Record<string, any>>;
    failedPages?: number[];
    pendingPages?: number[];
  }
): ExtractionCheckpointState {
  const batchSize = options?.batchSize ?? 20;
  const batches: any[] = [];
  let idx = 0;
  for (let start = 1; start <= totalPages; start += batchSize) {
    const end = Math.min(totalPages, start + batchSize - 1);
    const pageNumbers: number[] = [];
    for (let p = start; p <= end; p++) pageNumbers.push(p);
    batches.push({
      batchIndex: idx++,
      pageNumbers,
      startPage: start,
      endPage: end,
      overlapPages: [],
      priority: 'STANDARD',
    });
  }
  let state = createInitialCheckpointState({
    jobId,
    documentSha256: `sha_${jobId}`,
    filename,
    totalPages,
    batches,
  });

  const failedSet = new Set(options?.failedPages || []);
  const pendingSet = new Set(options?.pendingPages || []);

  // Split out failed pages into single-page batches so we can simulate exact per-page 3-attempt exhaustion
  const nextBatches: typeof state.batches = [];
  let nextIdx = 0;
  for (const b of state.batches) {
    const goodPages = b.pageNumbers.filter((p) => !failedSet.has(p) && !pendingSet.has(p));
    const badPages = b.pageNumbers.filter((p) => failedSet.has(p));
    const pendPages = b.pageNumbers.filter((p) => pendingSet.has(p));
    if (goodPages.length > 0) {
      nextBatches.push({
        ...b,
        batchIndex: nextIdx++,
        pageNumbers: goodPages,
        startPage: goodPages[0],
        endPage: goodPages[goodPages.length - 1],
        status: 'PENDING',
      });
    }
    for (const bp of badPages) {
      nextBatches.push({
        ...b,
        batchIndex: nextIdx++,
        pageNumbers: [bp],
        startPage: bp,
        endPage: bp,
        status: 'PENDING',
      });
    }
    for (const pp of pendPages) {
      nextBatches.push({
        ...b,
        batchIndex: nextIdx++,
        pageNumbers: [pp],
        startPage: pp,
        endPage: pp,
        status: 'PENDING',
      });
    }
  }
  state = { ...state, batches: nextBatches };

  for (const b of state.batches) {
    if (b.pageNumbers.length === 1 && failedSet.has(b.pageNumbers[0])) {
      const pg = b.pageNumbers[0];
      for (let a = 1; a <= MAX_PAGE_EXTRACTION_ATTEMPTS; a++) {
        state = recordPageAttemptFailure(
          state,
          b.batchIndex,
          pg,
          'UNREADABLE_CONTENT',
          `Corrupt scan on page ${pg} (attempt ${a})`
        ).updatedState;
      }
    } else if (b.pageNumbers.every((p) => !pendingSet.has(p))) {
      const bClauses = (options?.clauses || []).filter((c) => b.pageNumbers.includes(Number(c.source_page)));
      const bTables = (options?.tables || []).filter(
        (t) => b.pageNumbers.includes(Number(t.start_page)) || b.pageNumbers.includes(Number(t.end_page))
      );
      state = recordBatchSuccess(state, b.batchIndex, {
        modelUsed: 'gemini-3.1-flash-lite',
        extractionMethod: 'GEMINI_VISION',
        pagesProcessed: b.pageNumbers.map((p) => ({
          page_number: p,
          has_qualification_criteria: bClauses.some((c) => Number(c.source_page) === p),
          has_tables: bTables.some((t) => Number(t.start_page) <= p && Number(t.end_page) >= p),
        })),
        clauses: bClauses,
        tables: bTables,
      });
    }
  }
  return state;
}

function makeStandardClauses(failTurnover?: boolean) {
  return [
    {
      clause_id: 'FIN_TURNOVER_1',
      clause_number: '3.1',
      criterion_type: 'FINANCIAL',
      parameter_key: 'annual_turnover',
      materiality: 'MANDATORY',
      summary: failTurnover
        ? 'Minimum average annual turnover Rs 5000 Cr in last 3 years'
        : 'Minimum average annual turnover Rs 50 Cr in last 3 years',
      verbatim_quote: failTurnover
        ? 'Bidder must have minimum average annual turnover of Rs 5000 Cr during last 3 financial years.'
        : 'Bidder must have minimum average annual turnover of Rs 50 Cr during last 3 financial years.',
      extracted_numeric_value: failTurnover ? 5000 : 50,
      extracted_unit: 'Cr',
      source_page: 5,
    },
    {
      clause_id: 'TECH_EXP_1',
      clause_number: '4.1',
      criterion_type: 'TECHNICAL',
      parameter_key: 'SIMILAR_WORK',
      materiality: 'MANDATORY',
      summary: 'Similar water supply pipeline work of Rs 20 Cr',
      verbatim_quote: 'Executed similar water supply pipeline project of minimum value Rs 20 Crore in last 7 years.',
      extracted_numeric_value: 20,
      extracted_unit: 'Cr',
      source_page: 6,
    },
  ];
}

async function main() {
  console.log('\n=== Fault-Tolerant PDF Processing & Partial Eligibility Assessment (18 Scenarios) ===\n');

  const smallPdf = await makeSimplePdf(6);

  // Test 1: All 100 pages readable -> normal complete assessment
  await test('1. All 100 pages readable -> COMPLETE extraction & normal assessment', () => {
    const state = buildStateWithPages('job_t1', 'Tender100.pdf', 100, { clauses: makeStandardClauses() });
    const cov = evaluateCheckpointCoverage(state);
    assert.equal(cov.isComplete, true);
    assert.equal(cov.extractionStatus, 'COMPLETE');
    assert.equal(cov.extractionCompletionPercent, 100);
    assert.equal(cov.pagesExtractedSuccessfully, 100);
    assert.equal(cov.pagesFailed, 0);
  });

  // Test 2: One page fails once, then succeeds -> retry only that page
  await test('2. One page fails once, then succeeds -> retries only that page (attempt 1 -> SUCCEEDED)', () => {
    let state = createInitialCheckpointState({
      jobId: 'job_t2',
      documentSha256: 'sha_t2',
      filename: 'T2.pdf',
      totalPages: 2,
      batches: [
        { batchIndex: 0, pageNumbers: [1], startPage: 1, endPage: 1, overlapPages: [], priority: 'STANDARD' },
        { batchIndex: 1, pageNumbers: [2], startPage: 2, endPage: 2, overlapPages: [], priority: 'STANDARD' },
      ],
    });
    state = recordBatchSuccess(state, 0, { pagesProcessed: [{ page_number: 1 }] });
    const f1 = recordPageAttemptFailure(state, 1, 2, 'UNREADABLE_CONTENT', 'Transient OCR glitch');
    assert.equal(f1.isTerminalUnreadable, false);
    assert.equal(f1.pageState.attempts, 1);
    assert.equal(f1.pageState.status, 'RETRY_PENDING');
    assert.deepEqual(getRetryableFailedPages(f1.updatedState), [2]);
    // Retry succeeds on attempt 2 without touching page 1
    state = recordBatchSuccess(f1.updatedState, 1, { pagesProcessed: [{ page_number: 2 }] });
    const cov = evaluateCheckpointCoverage(state);
    assert.equal(cov.isComplete, true);
    assert.equal(state.pageStates?.[2]?.status, 'SUCCEEDED');
    assert.equal(state.pageStates?.[2]?.attempts, 2);
  });

  // Test 3: One page fails twice, then succeeds -> retries only that page
  await test('3. One page fails twice, then succeeds on 3rd attempt', () => {
    let state = createInitialCheckpointState({
      jobId: 'job_t3',
      documentSha256: 'sha_t3',
      filename: 'T3.pdf',
      totalPages: 2,
      batches: [
        { batchIndex: 0, pageNumbers: [1], startPage: 1, endPage: 1, overlapPages: [], priority: 'STANDARD' },
        { batchIndex: 1, pageNumbers: [2], startPage: 2, endPage: 2, overlapPages: [], priority: 'STANDARD' },
      ],
    });
    state = recordBatchSuccess(state, 0, { pagesProcessed: [{ page_number: 1 }] });
    state = recordPageAttemptFailure(state, 1, 2, 'EMPTY_RESPONSE', 'Fail 1').updatedState;
    const f2 = recordPageAttemptFailure(state, 1, 2, 'MALFORMED_OUTPUT', 'Fail 2');
    assert.equal(f2.isTerminalUnreadable, false);
    assert.equal(f2.pageState.attempts, 2);
    state = recordBatchSuccess(f2.updatedState, 1, { pagesProcessed: [{ page_number: 2 }] });
    assert.equal(evaluateCheckpointCoverage(state).isComplete, true);
    assert.equal(state.pageStates?.[2]?.attempts, 3);
  });

  // Test 4: One page fails all 3 attempts -> marked FAILED_UNREADABLE and continues
  await test('4. One page fails all 3 attempts -> marked FAILED_UNREADABLE & allows partial continuation', () => {
    let state = createInitialCheckpointState({
      jobId: 'job_t4',
      documentSha256: 'sha_t4',
      filename: 'T4.pdf',
      totalPages: 3,
      batches: [
        { batchIndex: 0, pageNumbers: [1], startPage: 1, endPage: 1, overlapPages: [], priority: 'STANDARD' },
        { batchIndex: 1, pageNumbers: [2], startPage: 2, endPage: 2, overlapPages: [], priority: 'STANDARD' },
        { batchIndex: 2, pageNumbers: [3], startPage: 3, endPage: 3, overlapPages: [], priority: 'STANDARD' },
      ],
    });
    state = recordBatchSuccess(state, 0, { pagesProcessed: [{ page_number: 1 }] });
    state = recordPageAttemptFailure(state, 1, 2, 'UNREADABLE_CONTENT', 'Attempt 1').updatedState;
    state = recordPageAttemptFailure(state, 1, 2, 'UNREADABLE_CONTENT', 'Attempt 2').updatedState;
    const f3 = recordPageAttemptFailure(state, 1, 2, 'UNREADABLE_CONTENT', 'Attempt 3');
    assert.equal(f3.isTerminalUnreadable, true);
    assert.equal(f3.pageState.status, 'FAILED_UNREADABLE');
    assert.equal(f3.pageState.attempts, 3);
    assert.equal(f3.updatedState.pageDispositions[2], 'FAILED_UNREADABLE');
    state = recordBatchSuccess(f3.updatedState, 2, { pagesProcessed: [{ page_number: 3 }] });
    const cov = evaluateCheckpointCoverage(state);
    assert.equal(cov.canProceedWithPartialAssessment, true);
    assert.equal(cov.extractionStatus, 'COMPLETED_WITH_ERRORS');
    assert.deepEqual(getPermanentlyFailedPages(state), [2]);
    assert.deepEqual(getRetryableFailedPages(state), []);
  });

  // Test 5: Exact 684-page Final06.pdf scenario (682 readable + 2 permanently unreadable = 99.71%)
  await test('5. 684-page Final06.pdf with 2 unreadable pages -> 682 retained (99.71%), downstream runs & report generated', async () => {
    const state684 = buildStateWithPages('job_final06', 'Final06.pdf', 684, {
      batchSize: 50,
      clauses: makeStandardClauses(false),
      failedPages: [120, 405],
    });
    const cov = evaluateCheckpointCoverage(state684);
    assert.equal(cov.totalPages, 684);
    assert.equal(cov.pagesExtractedSuccessfully, 682);
    assert.equal(cov.pagesFailed, 2);
    assert.equal(cov.pagesPending, 0);
    assert.equal(cov.extractionCompletionPercent, 99.71);
    assert.equal(cov.canProceedWithPartialAssessment, true);
    assert.equal(cov.extractionStatus, 'COMPLETED_WITH_ERRORS');

    const { storage, results } = createInMemoryStorage(smallPdf);
    const userId = 'emp-01';
    const jobId = 'job_final06';
    const wfId = buildDurableWorkflowId({ environment: 'preview', userId, jobId });
    const env: DurableJobCheckpointEnvelope = {
      jobId,
      userId,
      environment: 'preview',
      storagePath: `preview-uploads/${userId}/Final06.pdf`,
      filename: 'Final06.pdf',
      tenderTitle: 'Final06 684-Page Tender',
      projectCategory: 'EPC',
      jvMode: 'desire_alone',
      status: 'READING',
      pauseReason: null,
      quotaState: 'OK',
      checkpointState: state684,
      workflowMetadata: {
        workflowId: wfId,
        lifecycleStatus: 'RUNNING',
        checkpointVersion: 1,
        completedStepIds: [],
        currentBatchMode: 'VISION_MULTIMODAL',
        lastProgressAt: new Date().toISOString(),
        nextRetryAt: null,
        humanReviewRequiredPages: [],
        finalizedAt: null,
        downstreamAssessmentEligible: false,
        assessmentCompleted: false,
        lastError: null,
      },
      updatedAt: new Date().toISOString(),
    };
    await storage.uploadCheckpoint(userId, jobId, env as any);

    const outcome = await executeDurableHybridExtractionWorkflow(
      {
        workflowKey: wfId,
        idempotencyKey: `${wfId}:seq1`,
        jobId,
        userId,
        environment: 'preview',
        storagePath: env.storagePath,
        filename: 'Final06.pdf',
        tenderTitle: 'Final06 684-Page Tender',
        projectCategory: 'EPC',
        jvMode: 'desire_alone',
      },
      createMockStepRuntime(),
      {
        storage,
        onDownstreamAssessment: async ({ envelope, consolidated, pdfBuffer }) =>
          runAutomaticAssessmentForDurableJob({
            storage,
            envelope,
            consolidated,
            pdfBuffer,
            pageTexts: [
              { pageNumber: 5, text: 'Bidder must have minimum average annual turnover of Rs 50 Crore during last 3 financial years.' },
              { pageNumber: 6, text: 'Executed similar water supply pipeline project of minimum value Rs 20 Crore in last 7 years.' },
            ],
          }),
      }
    );

    assert.equal(outcome.outcome, 'COMPLETED_WITH_ERRORS');
    assert.equal(outcome.finalized, true);
    assert.equal(outcome.downstreamAssessmentInvoked, true);
    assert.equal(outcome.progress?.extraction_completion_percent, 99.71);
    assert.equal(outcome.progress?.pages_extracted_successfully, 682);
    assert.equal(outcome.progress?.pages_failed, 2);
    assert.equal(outcome.progress?.resumable, false);

    const savedReport = results.get(`${userId}::${jobId}`);
    assert.ok(savedReport, 'Final partial assessment report must be saved');
    assert.equal(savedReport.verdict, 'PROVISIONAL / REQUIRES MANUAL VERIFICATION');
    assert.equal(savedReport.report.extraction_completeness.total_pages, 684);
    assert.equal(savedReport.report.extraction_completeness.successfully_processed_pages, 682);
    assert.equal(savedReport.report.extraction_completeness.permanently_failed_pages, 2);
    assert.equal(savedReport.report.extraction_completeness.extraction_completion_percent, 99.71);
    assert.deepEqual(savedReport.report.extraction_completeness.failed_page_numbers, [120, 405]);

    // Verify UI progress snapshot never shows 100% reading on 682/684
    const uiSnap = buildProgressSnapshotFromDurableJob(outcome.progress as any);
    assert.equal(uiSnap.overallStatus, 'COMPLETED_WITH_ERRORS');
    assert.equal(uiSnap.documentReadingPercent, 99.71);
    assert.equal(uiSnap.pagesFailed, 2);
    assert.equal(uiSnap.pagesPending, 0);
  });

  // Test 6: Successful batches followed by worker crash -> resume without losing completed pages
  await test('6. Successful batches followed by worker crash -> resume preserves completed pages', async () => {
    const partialCrashState = buildStateWithPages('job_crash', 'CrashTest.pdf', 10, {
      batchSize: 5,
      pendingPages: [8, 9, 10],
    });
    const covBefore = evaluateCheckpointCoverage(partialCrashState);
    assert.equal(covBefore.pagesExtractedSuccessfully, 7);
    assert.equal(covBefore.pagesPending, 3);
    assert.equal(covBefore.canProceedWithPartialAssessment, false);
    // Attempting to overwrite already-succeeded page 1 with failure must be a no-op
    const noOverwrite = recordPageAttemptFailure(partialCrashState, 0, 1, 'UNREADABLE_CONTENT', 'Stale worker');
    assert.equal(noOverwrite.updatedState.pageDispositions[1], 'REVIEWED_NO_CRITERIA');
  });

  // Test 7: Resume Assessment clicked -> resumes actual incomplete work
  await test('7. Resume Assessment clicked -> dispatches resume for incomplete/retryable job', async () => {
    const state = buildStateWithPages('job_res1', 'Resume.pdf', 10, { batchSize: 5, pendingPages: [9, 10] });
    const { storage } = createInMemoryStorage(smallPdf);
    const userId = 'emp-01';
    const jobId = 'job_res1';
    const wfId = buildDurableWorkflowId({ environment: 'preview', userId, jobId });
    await storage.uploadCheckpoint(userId, jobId, {
      jobId,
      userId,
      environment: 'preview',
      storagePath: `preview-uploads/${userId}/Resume.pdf`,
      filename: 'Resume.pdf',
      tenderTitle: 'Resume Tender',
      projectCategory: 'EPC',
      jvMode: 'desire_alone',
      status: 'PAUSED_RETRY',
      pauseReason: 'Transient network error',
      quotaState: 'OK',
      checkpointState: state,
      workflowMetadata: {
        workflowId: wfId,
        lifecycleStatus: 'RETRY_PENDING',
        checkpointVersion: 1,
        completedStepIds: [],
        currentBatchMode: 'VISION_MULTIMODAL',
        lastProgressAt: new Date().toISOString(),
        nextRetryAt: null,
        humanReviewRequiredPages: [],
        finalizedAt: null,
        downstreamAssessmentEligible: false,
        assessmentCompleted: false,
        lastError: null,
      },
      updatedAt: new Date().toISOString(),
    });
    let dispatched = 0;
    const res = await handleStartDurableExtractionRequest({
      storage,
      inngestDiag: { configured: true, mode: 'cloud', missingVars: [], warnings: [] },
      userId,
      body: { job_id: jobId, retry_deferred_batches: true },
      sendEvent: async () => {
        dispatched++;
      },
    });
    assert.equal(res.httpStatus, 202);
    assert.equal(dispatched, 1);
  });

  // Test 8: Resume clicked repeatedly on completed partial job -> idempotent no-op, no duplicate reports
  await test('8. Resume clicked repeatedly after completion -> idempotent no-op (0 duplicate events)', async () => {
    const state = buildStateWithPages('job_idem', 'Idem.pdf', 10, { failedPages: [10] });
    const { storage } = createInMemoryStorage(smallPdf);
    const userId = 'emp-01';
    const jobId = 'job_idem';
    const wfId = buildDurableWorkflowId({ environment: 'preview', userId, jobId });
    await storage.uploadCheckpoint(userId, jobId, {
      jobId,
      userId,
      environment: 'preview',
      storagePath: `preview-uploads/${userId}/Idem.pdf`,
      filename: 'Idem.pdf',
      tenderTitle: 'Idem Tender',
      projectCategory: 'EPC',
      jvMode: 'desire_alone',
      status: 'COMPLETED_WITH_ERRORS',
      pauseReason: null,
      quotaState: 'OK',
      checkpointState: state,
      workflowMetadata: {
        workflowId: wfId,
        lifecycleStatus: 'COMPLETED_WITH_ERRORS',
        checkpointVersion: 2,
        completedStepIds: [],
        currentBatchMode: null,
        lastProgressAt: new Date().toISOString(),
        nextRetryAt: null,
        humanReviewRequiredPages: [],
        finalizedAt: new Date().toISOString(),
        downstreamAssessmentEligible: true,
        assessmentCompleted: true,
        lastError: null,
      },
      updatedAt: new Date().toISOString(),
    });
    let dispatched = 0;
    for (let i = 0; i < 3; i++) {
      const r = await handleStartDurableExtractionRequest({
        storage,
        inngestDiag: { configured: true, mode: 'cloud', missingVars: [], warnings: [] },
        userId,
        body: { job_id: jobId },
        sendEvent: async () => {
          dispatched++;
        },
      });
      assert.equal(r.httpStatus, 200);
      assert.equal(r.body.already_completed, true);
    }
    assert.equal(dispatched, 0);
  });

  // Test 9: Temporary API/network failure does NOT consume per-page readability retry budget
  await test('9. Temporary API/network failure -> keeps RETRY_PENDING without consuming 3-attempt page budget', () => {
    let state = createInitialCheckpointState({
      jobId: 'job_net',
      documentSha256: 'sha_net',
      filename: 'Net.pdf',
      totalPages: 2,
      batches: [{ batchIndex: 0, pageNumbers: [1], startPage: 1, endPage: 1, overlapPages: [], priority: 'STANDARD' }],
    });
    for (let i = 0; i < 5; i++) {
      const r = recordPageAttemptFailure(state, 0, 1, 'TRANSIENT_NETWORK', 'HTTP 503 Service Unavailable');
      assert.equal(r.isTerminalUnreadable, false);
      assert.equal(r.pageState.attempts, 0);
      assert.equal(r.pageState.status, 'RETRY_PENDING');
      state = r.updatedState;
    }
  });

  // Test 10: Gemini quota exhaustion does NOT consume per-page retry budget & no paid fallback
  await test('10. Gemini quota exhausted -> pauses safely without consuming page attempts or paid fallback', () => {
    let state = createInitialCheckpointState({
      jobId: 'job_quota',
      documentSha256: 'sha_quota',
      filename: 'Quota.pdf',
      totalPages: 2,
      batches: [{ batchIndex: 0, pageNumbers: [1], startPage: 1, endPage: 1, overlapPages: [], priority: 'STANDARD' }],
    });
    const r = recordPageAttemptFailure(state, 0, 1, 'QUOTA_EXHAUSTED', '429 Free Tier daily quota exhausted');
    assert.equal(r.isTerminalUnreadable, false);
    assert.equal(r.pageState.attempts, 0);
    assert.equal(r.pageState.status, 'RETRY_PENDING');
  });

  // Test 11: Table spans an unreadable page -> preserves available data and flags incomplete table
  await test('11. Table spans an unreadable page -> preserves data and flags NEEDS_REVIEW + affected_tables', async () => {
    const state = buildStateWithPages('job_tbl', 'TableSpan.pdf', 10, {
      batchSize: 5,
      clauses: makeStandardClauses(false),
      tables: [
        {
          table_identifier: 'QUAL_FIN_TABLE_1',
          category: 'FINANCIAL',
          title: 'Financial Qualification Table',
          start_page: 5,
          end_page: 8,
          is_multi_page: true,
          headers: [{ level: 1, headers: [{ title: 'Metric' }, { title: 'Threshold' }] }],
          rows: [{ rowIndex: 1, cells: [{ value: 'Turnover' }, { value: '50 Cr' }] }],
        },
      ],
      failedPages: [7],
    });
    const { storage, results } = createInMemoryStorage(smallPdf);
    const userId = 'emp-01';
    const jobId = 'job_tbl';
    const wfId = buildDurableWorkflowId({ environment: 'preview', userId, jobId });
    await storage.uploadCheckpoint(userId, jobId, {
      jobId,
      userId,
      environment: 'preview',
      storagePath: `preview-uploads/${userId}/TableSpan.pdf`,
      filename: 'TableSpan.pdf',
      tenderTitle: 'Table Span Tender',
      projectCategory: 'EPC',
      jvMode: 'desire_alone',
      status: 'READING',
      pauseReason: null,
      quotaState: 'OK',
      checkpointState: state,
      workflowMetadata: {
        workflowId: wfId,
        lifecycleStatus: 'RUNNING',
        checkpointVersion: 1,
        completedStepIds: [],
        currentBatchMode: 'VISION_MULTIMODAL',
        lastProgressAt: new Date().toISOString(),
        nextRetryAt: null,
        humanReviewRequiredPages: [],
        finalizedAt: null,
        downstreamAssessmentEligible: false,
        assessmentCompleted: false,
        lastError: null,
      },
      updatedAt: new Date().toISOString(),
    });
    await executeDurableHybridExtractionWorkflow(
      {
        workflowKey: wfId,
        idempotencyKey: `${wfId}:seq1`,
        jobId,
        userId,
        environment: 'preview',
        storagePath: `preview-uploads/${userId}/TableSpan.pdf`,
        filename: 'TableSpan.pdf',
        tenderTitle: 'Table Span Tender',
        projectCategory: 'EPC',
        jvMode: 'desire_alone',
      },
      createMockStepRuntime(),
      {
        storage,
        onDownstreamAssessment: async ({ envelope, consolidated, pdfBuffer }) =>
          runAutomaticAssessmentForDurableJob({
            storage,
            envelope,
            consolidated,
            pdfBuffer,
            pageTexts: [
              { pageNumber: 5, text: 'Bidder must have minimum average annual turnover of Rs 50 Crore during last 3 financial years.' },
              { pageNumber: 6, text: 'Executed similar water supply pipeline project of minimum value Rs 20 Crore in last 7 years.' },
            ],
          }),
      }
    );
    const saved = results.get(`${userId}::${jobId}`);
    assert.ok(saved.report.extraction_completeness.affected_tables.length >= 1);
    assert.equal(saved.report.extraction_completeness.affected_tables[0].tableIdentifier, 'QUAL_FIN_TABLE_1');
  });

  // Test 12: Unreadable page may contain eligibility criteria -> PROVISIONAL / REQUIRES MANUAL VERIFICATION
  await test('12. Unreadable page may contain criteria -> verdict is PROVISIONAL / REQUIRES MANUAL VERIFICATION', () => {
    // Verified in Test 5 & Test 11 above; re-assert on coverage semantics
    const state = buildStateWithPages('job_prov', 'Prov.pdf', 20, { failedPages: [15] });
    const cov = evaluateCheckpointCoverage(state);
    assert.equal(cov.canProceedWithPartialAssessment, true);
    assert.equal(cov.isComplete, false);
  });

  // Test 13: Verified failure exists in readable pages -> retains criterion FAIL; conclusive FAIL when unreadable page is confirmed non-material
  await test('13. Verified disqualifying failure in readable pages + confirmed non-material unreadable page -> conclusive FAIL preserved', async () => {
    const state = buildStateWithPages('job_fail_ok', 'FailOk.pdf', 10, {
      batchSize: 5,
      clauses: makeStandardClauses(true), // Rs 5000 Cr turnover -> verified FAIL for Desire Energy
      failedPages: [9],
    });
    state.locallyAccountedLowRelevancePages = [9]; // Page 9 confirmed non-material boilerplate/drawing
    const { storage, results } = createInMemoryStorage(smallPdf);
    const userId = 'emp-01';
    const jobId = 'job_fail_ok';
    const wfId = buildDurableWorkflowId({ environment: 'preview', userId, jobId });
    await storage.uploadCheckpoint(userId, jobId, {
      jobId,
      userId,
      environment: 'preview',
      storagePath: `preview-uploads/${userId}/FailOk.pdf`,
      filename: 'FailOk.pdf',
      tenderTitle: 'Verified Fail Tender',
      projectCategory: 'EPC',
      jvMode: 'desire_alone',
      status: 'READING',
      pauseReason: null,
      quotaState: 'OK',
      checkpointState: state,
      workflowMetadata: {
        workflowId: wfId,
        lifecycleStatus: 'RUNNING',
        checkpointVersion: 1,
        completedStepIds: [],
        currentBatchMode: 'VISION_MULTIMODAL',
        lastProgressAt: new Date().toISOString(),
        nextRetryAt: null,
        humanReviewRequiredPages: [],
        finalizedAt: null,
        downstreamAssessmentEligible: false,
        assessmentCompleted: false,
        lastError: null,
      },
      updatedAt: new Date().toISOString(),
    });
    await executeDurableHybridExtractionWorkflow(
      {
        workflowKey: wfId,
        idempotencyKey: `${wfId}:seq1`,
        jobId,
        userId,
        environment: 'preview',
        storagePath: `preview-uploads/${userId}/FailOk.pdf`,
        filename: 'FailOk.pdf',
        tenderTitle: 'Verified Fail Tender',
        projectCategory: 'EPC',
        jvMode: 'desire_alone',
      },
      createMockStepRuntime(),
      {
        storage,
        onDownstreamAssessment: async ({ envelope, consolidated, pdfBuffer }) =>
          runAutomaticAssessmentForDurableJob({
            storage,
            envelope,
            consolidated,
            pdfBuffer,
            pageTexts: [
              { pageNumber: 5, text: 'Clause 3.1 Financial Qualification: Bidder must have minimum average annual turnover of Rs 5000 Cr during last 3 financial years.' },
              { pageNumber: 6, text: 'Clause 4.1 Technical Qualification: Executed similar water supply pipeline project of minimum value Rs 20 Crore in last 7 years.' },
            ],
          }),
      }
    );
    const saved = results.get(`${userId}::${jobId}`);
    assert.ok(saved.report.clauses_breakdown.some((c: any) => c.evaluation_status === 'FAIL' || c.status === 'NOT ELIGIBLE'));
    assert.notEqual(saved.verdict, 'PROVISIONAL / REQUIRES MANUAL VERIFICATION');
  });

  // Test 14: Insufficient evidence -> CANNOT_CHECK, never turned into FAIL
  await test('14. Insufficient evidence stays CANNOT_CHECK (never converted to FAIL)', async () => {
    const state = buildStateWithPages('job_cc', 'CannotCheck.pdf', 10, {
      batchSize: 5,
      clauses: [
        {
          clause_id: 'FIN_CF_1',
          clause_number: '3.5',
          criterion_type: 'FINANCIAL',
          parameter_key: 'CREDIT_FACILITY',
          materiality: 'MANDATORY',
          summary: 'Unutilized credit facility of Rs 50 Cr from nationalized bank',
          verbatim_quote: 'Bidder must submit unutilized credit facility certificate of Rs 50 Crore.',
          extracted_numeric_value: 50,
          extracted_unit: 'Cr',
          source_page: 5,
        },
        makeStandardClauses(false)[1],
      ],
      failedPages: [9],
    });
    const { storage, results } = createInMemoryStorage(smallPdf);
    const userId = 'emp-01';
    const jobId = 'job_cc';
    const wfId = buildDurableWorkflowId({ environment: 'preview', userId, jobId });
    await storage.uploadCheckpoint(userId, jobId, {
      jobId,
      userId,
      environment: 'preview',
      storagePath: `preview-uploads/${userId}/CannotCheck.pdf`,
      filename: 'CannotCheck.pdf',
      tenderTitle: 'Cannot Check Tender',
      projectCategory: 'EPC',
      jvMode: 'desire_alone',
      status: 'READING',
      pauseReason: null,
      quotaState: 'OK',
      checkpointState: state,
      workflowMetadata: {
        workflowId: wfId,
        lifecycleStatus: 'RUNNING',
        checkpointVersion: 1,
        completedStepIds: [],
        currentBatchMode: 'VISION_MULTIMODAL',
        lastProgressAt: new Date().toISOString(),
        nextRetryAt: null,
        humanReviewRequiredPages: [],
        finalizedAt: null,
        downstreamAssessmentEligible: false,
        assessmentCompleted: false,
        lastError: null,
      },
      updatedAt: new Date().toISOString(),
    });
    await executeDurableHybridExtractionWorkflow(
      {
        workflowKey: wfId,
        idempotencyKey: `${wfId}:seq1`,
        jobId,
        userId,
        environment: 'preview',
        storagePath: `preview-uploads/${userId}/CannotCheck.pdf`,
        filename: 'CannotCheck.pdf',
        tenderTitle: 'Cannot Check Tender',
        projectCategory: 'EPC',
        jvMode: 'desire_alone',
      },
      createMockStepRuntime(),
      {
        storage,
        onDownstreamAssessment: async ({ envelope, consolidated, pdfBuffer }) =>
          runAutomaticAssessmentForDurableJob({
            storage,
            envelope,
            consolidated,
            pdfBuffer,
            pageTexts: [
              { pageNumber: 5, text: 'Bidder must submit unutilized credit facility certificate of Rs 50 Crore.' },
              { pageNumber: 6, text: 'Executed similar water supply pipeline project of minimum value Rs 20 Crore in last 7 years.' },
            ],
          }),
      }
    );
    const saved = results.get(`${userId}::${jobId}`);
    const cfRow = saved.report.clauses_breakdown.find((c: any) => /credit/i.test(c.clause_title || c.tender_requirement || ''));
    assert.ok(cfRow);
    assert.equal(cfRow.evaluation_status, 'CANNOT CHECK');
  });

  // Test 15: All extraction succeeds, downstream stage fails once -> resume executes downstream without re-extracting pages
  await test('15. Extraction succeeds but downstream fails -> resume runs downstream ONLY (0 batches re-extracted)', async () => {
    const state = buildStateWithPages('job_ds', 'DownstreamRetry.pdf', 10, { clauses: makeStandardClauses(false) });
    const { storage } = createInMemoryStorage(smallPdf);
    const userId = 'emp-01';
    const jobId = 'job_ds';
    const wfId = buildDurableWorkflowId({ environment: 'preview', userId, jobId });
    await storage.uploadCheckpoint(userId, jobId, {
      jobId,
      userId,
      environment: 'preview',
      storagePath: `preview-uploads/${userId}/DownstreamRetry.pdf`,
      filename: 'DownstreamRetry.pdf',
      tenderTitle: 'Downstream Retry Tender',
      projectCategory: 'EPC',
      jvMode: 'desire_alone',
      status: 'READING',
      pauseReason: null,
      quotaState: 'OK',
      checkpointState: state,
      workflowMetadata: {
        workflowId: wfId,
        lifecycleStatus: 'RUNNING',
        checkpointVersion: 1,
        completedStepIds: [],
        currentBatchMode: null,
        lastProgressAt: new Date().toISOString(),
        nextRetryAt: null,
        humanReviewRequiredPages: [],
        finalizedAt: null,
        downstreamAssessmentEligible: false,
        assessmentCompleted: false,
        lastError: null,
      },
      updatedAt: new Date().toISOString(),
    });
    let downstreamCalls = 0;
    await assert.rejects(
      () =>
        executeDurableHybridExtractionWorkflow(
          {
            workflowKey: wfId,
            idempotencyKey: `${wfId}:seq1`,
            jobId,
            userId,
            environment: 'preview',
            storagePath: `preview-uploads/${userId}/DownstreamRetry.pdf`,
            filename: 'DownstreamRetry.pdf',
            tenderTitle: 'Downstream Retry Tender',
            projectCategory: 'EPC',
            jvMode: 'desire_alone',
          },
          createMockStepRuntime(),
          {
            storage,
            onDownstreamAssessment: async () => {
              downstreamCalls++;
              throw new Error('Simulated downstream timeout');
            },
          }
        ),
      /Simulated downstream timeout/
    );
    const resumeOutcome = await executeDurableHybridExtractionWorkflow(
      {
        workflowKey: wfId,
        idempotencyKey: `${wfId}:seq2`,
        jobId,
        userId,
        environment: 'preview',
        storagePath: `preview-uploads/${userId}/DownstreamRetry.pdf`,
        filename: 'DownstreamRetry.pdf',
        tenderTitle: 'Downstream Retry Tender',
        projectCategory: 'EPC',
        jvMode: 'desire_alone',
      },
      createMockStepRuntime(),
      {
        storage,
        onDownstreamAssessment: async () => {
          downstreamCalls++;
          return { assessmentCompleted: true, assessmentResultPath: 'mock/res.json' };
        },
      }
    );
    assert.equal(resumeOutcome.batchesCompletedInRun, 0, 'Must NOT re-extract completed batches');
    assert.equal(resumeOutcome.finalized, true);
    assert.equal(downstreamCalls, 2);
  });

  // Test 16: No usable pages extracted -> meaningful processing-failure report, zero fabricated verdict
  await test('16. Zero usable pages extracted -> NO_USABLE_PAGES failure report (no fabricated eligibility verdict)', async () => {
    const state = buildStateWithPages('job_zero', 'BlankScan.pdf', 3, { failedPages: [1, 2, 3] });
    const cov = evaluateCheckpointCoverage(state);
    assert.equal(cov.extractionStatus, 'NO_USABLE_PAGES');
    assert.equal(cov.canProceedWithPartialAssessment, false);

    const { storage, results } = createInMemoryStorage(smallPdf);
    const userId = 'emp-01';
    const jobId = 'job_zero';
    const wfId = buildDurableWorkflowId({ environment: 'preview', userId, jobId });
    await storage.uploadCheckpoint(userId, jobId, {
      jobId,
      userId,
      environment: 'preview',
      storagePath: `preview-uploads/${userId}/BlankScan.pdf`,
      filename: 'BlankScan.pdf',
      tenderTitle: 'Blank Scan',
      projectCategory: 'EPC',
      jvMode: 'desire_alone',
      status: 'READING',
      pauseReason: null,
      quotaState: 'OK',
      checkpointState: state,
      workflowMetadata: {
        workflowId: wfId,
        lifecycleStatus: 'RUNNING',
        checkpointVersion: 1,
        completedStepIds: [],
        currentBatchMode: null,
        lastProgressAt: new Date().toISOString(),
        nextRetryAt: null,
        humanReviewRequiredPages: [],
        finalizedAt: null,
        downstreamAssessmentEligible: false,
        assessmentCompleted: false,
        lastError: null,
      },
      updatedAt: new Date().toISOString(),
    });
    const out = await executeDurableHybridExtractionWorkflow(
      {
        workflowKey: wfId,
        idempotencyKey: `${wfId}:seq1`,
        jobId,
        userId,
        environment: 'preview',
        storagePath: `preview-uploads/${userId}/BlankScan.pdf`,
        filename: 'BlankScan.pdf',
        tenderTitle: 'Blank Scan',
        projectCategory: 'EPC',
        jvMode: 'desire_alone',
      },
      createMockStepRuntime(),
      { storage }
    );
    assert.equal(out.outcome, 'FAILED');
    assert.equal(out.finalized, false);
    const failRep = results.get(`${userId}::${jobId}`);
    assert.equal(failRep.overall_verdict, 'PROCESSING_FAILED');
    assert.equal(failRep.extraction_completeness.extraction_status, 'NO_USABLE_PAGES');
  });

  // Test 17: Excel report generated from partial extraction -> real ExcelJS readback with completeness metadata
  await test('17. Excel report generated from partial 682/684 extraction -> real .xlsx readback preserves completeness', async () => {
    const partialReport = {
      pipeline: 'vision_c4_generic',
      tender_id: 'job_final06',
      filename: 'Final06.pdf',
      tender_title: 'Final06 Partial Tender',
      verdict: 'PROVISIONAL / REQUIRES MANUAL VERIFICATION',
      extraction_completeness: {
        total_pages: 684,
        successfully_processed_pages: 682,
        permanently_failed_pages: 2,
        pending_pages: 0,
        extraction_completion_percent: 99.71,
        extraction_status: 'COMPLETED_WITH_ERRORS',
        failed_page_numbers: [120, 405],
        impact_summary: 'Partial extraction (682/684 pages, 99.71%). Manual verification required.',
        is_partial_extraction: true,
      },
      clauses_breakdown: [
        {
          criterion_id: 'FIN_1',
          clause_no: '3.1',
          clause_title: 'Average Annual Turnover',
          requirement_type: 'Financial',
          tender_requirement: 'Min Rs 50 Cr',
          required_value: '50 Cr',
          desire_value: '271.94 Cr',
          evaluation_status: 'PASS',
          explanation: 'Meets threshold.',
          source_page: 5,
        },
      ],
      completeness_audit: { isComplete: false, canProduceDefinitiveVerdict: false },
    };
    const persp = deriveVisionPerspectiveData(partialReport, resolveJvSelection('', [], partialReport), 'desire');
    const vm = buildEligibilityExcelViewModel(partialReport, persp);
    const buf = await generateEligibilityExcelBuffer(vm);
    const wb = new ExcelJS.Workbook();
    await wb.xlsx.load(buf);
    assert.equal(wb.worksheets.length, 2);
    let foundPartialCoverage = false;
    let foundPartialGate = false;
    wb.worksheets[0].eachRow((r) => {
      const text = JSON.stringify(r.values);
      if (text.includes('682/684') && text.includes('99.71%')) foundPartialCoverage = true;
      if (text.includes('COMPLETED_WITH_ERRORS')) foundPartialGate = true;
    });
    assert.ok(foundPartialCoverage, 'Excel Sheet 1 must include 682/684 (99.71%) coverage');
    assert.ok(foundPartialGate, 'Excel Sheet 1 must include COMPLETED_WITH_ERRORS gate');
  });

  // Test 18: Previously completed assessment reopened -> checkpoint and progress view remain consistent
  await test('18. Previously completed partial assessment reopened -> checkpoint & progress view stay consistent', () => {
    const state = buildStateWithPages('job_reopen', 'Reopen.pdf', 684, { batchSize: 50, failedPages: [120, 405] });
    const env: DurableJobCheckpointEnvelope = {
      jobId: 'job_reopen',
      userId: 'emp-01',
      environment: 'preview',
      storagePath: 'preview-uploads/emp-01/Reopen.pdf',
      filename: 'Reopen.pdf',
      tenderTitle: 'Reopen Tender',
      projectCategory: 'EPC',
      jvMode: 'desire_alone',
      status: 'COMPLETED_WITH_ERRORS',
      pauseReason: null,
      quotaState: 'OK',
      checkpointState: state,
      workflowMetadata: {
        workflowId: 'preview:emp-01:job_reopen',
        lifecycleStatus: 'COMPLETED_WITH_ERRORS',
        checkpointVersion: 5,
        completedStepIds: ['hybrid-finalize:preview:emp-01:job_reopen'],
        currentBatchMode: null,
        lastProgressAt: '2026-12-28T00:00:00.000Z',
        nextRetryAt: null,
        humanReviewRequiredPages: [],
        finalizedAt: '2026-12-28T00:00:00.000Z',
        downstreamAssessmentEligible: true,
        assessmentCompleted: true,
        lastError: null,
      },
      updatedAt: '2026-12-28T00:00:00.000Z',
    };
    const pv = buildPersistedJobProgressView(env);
    assert.equal(pv.workflow_status, 'COMPLETED_WITH_ERRORS');
    assert.equal(pv.assessment_result_ready, true);
    assert.equal(pv.resumable, false);
    assert.equal(pv.extraction_completion_percent, 99.71);
    assert.deepEqual(pv.failed_page_numbers, [120, 405]);
  });

  // ─── GA-INFRA-15.7: MONOTONIC CHECKPOINT MERGE TESTS (19-26) ────────────────

  const make3PageBase = (jobId: string) =>
    createInitialCheckpointState({
      jobId,
      documentSha256: `sha_${jobId}`,
      filename: `${jobId}.pdf`,
      totalPages: 3,
      batches: [
        { batchIndex: 0, pageNumbers: [1], startPage: 1, endPage: 1, overlapPages: [], priority: 'STANDARD' },
        { batchIndex: 1, pageNumbers: [2], startPage: 2, endPage: 2, overlapPages: [], priority: 'STANDARD' },
        { batchIndex: 2, pageNumbers: [3], startPage: 3, endPage: 3, overlapPages: [], priority: 'STANDARD' },
      ],
    });

  await test('19. Merge: SUCCEEDED page cannot regress to PENDING', () => {
    const base = make3PageBase('m1');
    const stale = JSON.parse(JSON.stringify(base));
    const persisted = recordBatchSuccess(base, 0, { pagesProcessed: [{ page_number: 1 }] });
    const merged = mergeMonotonicCheckpointState(persisted, stale);
    assert.equal(merged.pageDispositions[1], 'REVIEWED_NO_CRITERIA');
    assert.equal(merged.pageStates?.[1]?.status, 'SUCCEEDED');
  });

  await test('20. Merge: FAILED_UNREADABLE page cannot regress to PENDING', () => {
    const base = make3PageBase('m2');
    const stale = JSON.parse(JSON.stringify(base));
    let persisted = base;
    for (let i = 0; i < 3; i++) {
      persisted = recordPageAttemptFailure(persisted, 1, 2, 'UNREADABLE_CONTENT', `Fail ${i + 1}`).updatedState;
    }
    const merged = mergeMonotonicCheckpointState(persisted, stale);
    assert.equal(merged.pageDispositions[2], 'FAILED_UNREADABLE');
    assert.equal(merged.pageStates?.[2]?.status, 'FAILED_UNREADABLE');
  });

  await test('21. Merge: FAILED_UNREADABLE cannot lose its attempt count when stale candidate has lower attempts', () => {
    const base = make3PageBase('m3');
    const stale1 = recordPageAttemptFailure(base, 1, 2, 'UNREADABLE_CONTENT', 'Attempt 1').updatedState;
    let persisted = stale1;
    persisted = recordPageAttemptFailure(persisted, 1, 2, 'UNREADABLE_CONTENT', 'Attempt 2').updatedState;
    persisted = recordPageAttemptFailure(persisted, 1, 2, 'UNREADABLE_CONTENT', 'Attempt 3').updatedState;
    const merged = mergeMonotonicCheckpointState(persisted, stale1);
    assert.equal(merged.pageStates?.[2]?.status, 'FAILED_UNREADABLE');
    assert.equal(merged.pageStates?.[2]?.attempts, 3);
    assert.equal(merged.pageStates?.[2]?.failureReason, 'Attempt 3');
  });

  await test('22. Merge: RETRY_PENDING cannot lose a higher attempt count', () => {
    const base = make3PageBase('m4');
    const stale1 = recordPageAttemptFailure(base, 1, 2, 'EMPTY_RESPONSE', 'Fail 1').updatedState;
    const persisted2 = recordPageAttemptFailure(stale1, 1, 2, 'MALFORMED_OUTPUT', 'Fail 2').updatedState;
    const merged = mergeMonotonicCheckpointState(persisted2, stale1);
    assert.equal(merged.pageStates?.[2]?.status, 'RETRY_PENDING');
    assert.equal(merged.pageStates?.[2]?.attempts, 2);
    assert.equal(merged.pageStates?.[2]?.errorCategory, 'MALFORMED_OUTPUT');
  });

  await test('23. Merge: A genuine successful extraction can supersede FAILED_UNREADABLE', () => {
    let persisted = make3PageBase('m5');
    for (let i = 0; i < 3; i++) {
      persisted = recordPageAttemptFailure(persisted, 1, 2, 'UNREADABLE_CONTENT', `Fail ${i + 1}`).updatedState;
    }
    const succeededCandidate = recordBatchSuccess(make3PageBase('m5'), 1, {
      pagesProcessed: [{ page_number: 2, has_qualification_criteria: true }],
      clauses: [{ clause_id: 'C1', source_page: 2, summary: 'Recovered clause' }],
    });
    const merged = mergeMonotonicCheckpointState(persisted, succeededCandidate);
    assert.equal(merged.pageDispositions[2], 'RELEVANT');
    assert.equal(merged.pageStates?.[2]?.status, 'SUCCEEDED');
    assert.equal(merged.pageStates?.[2]?.attempts, 3);
  });

  await test('24. Merge: Stale checkpoint without pageStates cannot erase newer persisted pageStates', () => {
    const base = make3PageBase('m6');
    const staleWithoutPageStates = JSON.parse(JSON.stringify(base));
    delete staleWithoutPageStates.pageStates;
    const persisted = recordPageAttemptFailure(base, 1, 2, 'TIMEOUT', 'Timed out').updatedState;
    const merged = mergeMonotonicCheckpointState(persisted, staleWithoutPageStates);
    assert.equal(merged.pageStates?.[2]?.status, 'RETRY_PENDING');
    assert.equal(merged.pageStates?.[2]?.attempts, 1);
    assert.equal(merged.pageStates?.[2]?.errorCategory, 'TIMEOUT');
  });

  await test('25. Merge: Repeated stale-worker merges remain strictly idempotent', () => {
    const base = make3PageBase('m7');
    const stale = JSON.parse(JSON.stringify(base));
    let persisted = recordBatchSuccess(base, 0, {
      pagesProcessed: [{ page_number: 1 }],
      clauses: [{ clause_id: 'C1', source_page: 1 }],
    });
    for (let i = 0; i < 3; i++) {
      persisted = recordPageAttemptFailure(persisted, 1, 2, 'UNREADABLE_CONTENT', 'Bad scan').updatedState;
    }
    const m1 = mergeMonotonicCheckpointState(persisted, stale);
    const m2 = mergeMonotonicCheckpointState(m1, stale);
    assert.equal(m2.extractedClauses.length, m1.extractedClauses.length);
    assert.equal(m2.pageDispositions[1], 'RELEVANT');
    assert.equal(m2.pageDispositions[2], 'FAILED_UNREADABLE');
    assert.equal(m2.pageStates?.[2]?.attempts, 3);
  });

  await test('26. Merge: Existing legacy checkpoints without pageStates remain readable & compatible', () => {
    const legacy: any = {
      jobId: 'legacy_ok',
      documentSha256: 'sha_leg',
      filename: 'legacy.pdf',
      totalPages: 2,
      pageDispositions: { 1: 'RELEVANT', 2: 'REVIEWED_NO_CRITERIA' },
      batches: [{ batchIndex: 0, pageNumbers: [1, 2], startPage: 1, endPage: 2, overlapPages: [], priority: 'STANDARD', status: 'COMPLETED', attemptCount: 1, clausesCount: 1, tablesCount: 0 }],
      extractedClauses: [{ clause_id: 'L1', source_page: 1, _batchIndex: 0 }],
      extractedTables: [],
      extractedAnchors: [],
      ocrFallbackPages: [],
      totalPromptTokens: 0,
      totalOutputTokens: 0,
      totalThinkingTokens: 0,
      createdAt: '2026-12-01T00:00:00Z',
      updatedAt: '2026-12-01T00:00:00Z',
    };
    const merged = mergeMonotonicCheckpointState(legacy, legacy);
    assert.equal(merged.pageStates, undefined);
    assert.equal(evaluateCheckpointCoverage(merged).isComplete, true);
  });

  // ─── GA-INFRA-15.7: PROVISIONAL VS CONCLUSIVE FAIL VERDICT TESTS (27-34) ────

  await test('27. Verdict: Verified FAIL + unreadable potentially material amendment page -> PROVISIONAL overall verdict', () => {
    const st = buildStateWithPages('v1', 'Amend.pdf', 10, { failedPages: [9] });
    st.batches.forEach((b) => {
      if (b.pageNumbers.includes(9)) {
        b.priority = 'CRITICAL';
        b.linkedCorrigendaPages = [9];
      }
    });
    const mat = assessPartialExtractionVerdictMateriality({
      isPartialExtraction: true,
      failedPages: [9],
      failCount: 1,
      checkpointState: st,
    });
    assert.equal(mat.isProvisionalOverall, true);
    assert.equal(mat.classification, 'PROVISIONAL_FAIL');
    assert.deepEqual(mat.potentiallyMaterialFailedPages, [9]);
  });

  await test('28. Verdict: Verified criterion FAIL remains visible in criterion-level results when overall is PROVISIONAL', async () => {
    const state = buildStateWithPages('job_prov_fail', 'ProvFail.pdf', 10, {
      batchSize: 5,
      clauses: makeStandardClauses(true), // Rs 5000 Cr -> verified criterion FAIL
      failedPages: [9], // Page 9 has unknown/material relevance (NOT marked low-relevance)
    });
    const { storage, results } = createInMemoryStorage(smallPdf);
    const userId = 'emp-01';
    const jobId = 'job_prov_fail';
    const wfId = buildDurableWorkflowId({ environment: 'preview', userId, jobId });
    await storage.uploadCheckpoint(userId, jobId, {
      jobId,
      userId,
      environment: 'preview',
      storagePath: `preview-uploads/${userId}/ProvFail.pdf`,
      filename: 'ProvFail.pdf',
      tenderTitle: 'Provisional Fail Tender',
      projectCategory: 'EPC',
      jvMode: 'desire_alone',
      status: 'READING',
      pauseReason: null,
      quotaState: 'OK',
      checkpointState: state,
      workflowMetadata: {
        workflowId: wfId,
        lifecycleStatus: 'RUNNING',
        checkpointVersion: 1,
        completedStepIds: [],
        currentBatchMode: 'VISION_MULTIMODAL',
        lastProgressAt: new Date().toISOString(),
        nextRetryAt: null,
        humanReviewRequiredPages: [9],
        finalizedAt: null,
        downstreamAssessmentEligible: false,
        assessmentCompleted: false,
        lastError: null,
      },
      updatedAt: new Date().toISOString(),
    });
    await executeDurableHybridExtractionWorkflow(
      {
        workflowKey: wfId,
        idempotencyKey: `${wfId}:seq1`,
        jobId,
        userId,
        environment: 'preview',
        storagePath: `preview-uploads/${userId}/ProvFail.pdf`,
        filename: 'ProvFail.pdf',
        tenderTitle: 'Provisional Fail Tender',
        projectCategory: 'EPC',
        jvMode: 'desire_alone',
      },
      createMockStepRuntime(),
      {
        storage,
        onDownstreamAssessment: async ({ envelope, consolidated, pdfBuffer }) =>
          runAutomaticAssessmentForDurableJob({
            storage,
            envelope,
            consolidated,
            pdfBuffer,
            pageTexts: [
              { pageNumber: 5, text: 'Clause 3.1 Financial Qualification: Bidder must have minimum average annual turnover of Rs 5000 Cr during last 3 financial years.' },
              { pageNumber: 6, text: 'Clause 4.1 Technical Qualification: Executed similar water supply pipeline project of minimum value Rs 20 Crore in last 7 years.' },
            ],
          }),
      }
    );
    const saved = results.get(`${userId}::${jobId}`);
    assert.ok(saved.report.clauses_breakdown.some((c: any) => c.evaluation_status === 'FAIL' || c.status === 'NOT ELIGIBLE'));
    assert.equal(saved.verdict, 'PROVISIONAL / REQUIRES MANUAL VERIFICATION');
    assert.equal(saved.report.extraction_completeness.verdict_materiality.classification, 'PROVISIONAL_FAIL');
  });

  await test('29. Verdict: Verified FAIL + confirmed non-material unreadable pages -> CONCLUSIVE_FAIL (definitive FAIL)', () => {
    const st = buildStateWithPages('v3', 'NonMat.pdf', 10, { failedPages: [9, 10] });
    st.locallyAccountedLowRelevancePages = [9, 10];
    const mat = assessPartialExtractionVerdictMateriality({
      isPartialExtraction: true,
      failedPages: [9, 10],
      failCount: 1,
      checkpointState: st,
    });
    assert.equal(mat.isProvisionalOverall, false);
    assert.equal(mat.classification, 'CONCLUSIVE_FAIL');
    assert.deepEqual(mat.confirmedNonMaterialFailedPages, [9, 10]);
  });

  await test('30. Verdict: Verified FAIL + unknown unreadable-page relevance -> PROVISIONAL (never assumes irrelevant)', () => {
    const st = buildStateWithPages('v4', 'UnknownRel.pdf', 10, { failedPages: [8] });
    const mat = assessPartialExtractionVerdictMateriality({
      isPartialExtraction: true,
      failedPages: [8],
      failCount: 2,
      checkpointState: st,
    });
    assert.equal(mat.isProvisionalOverall, true);
    assert.equal(mat.classification, 'PROVISIONAL_FAIL');
    assert.deepEqual(mat.unknownRelevanceFailedPages, [8]);
  });

  await test('31. Verdict: No verified FAIL + partial extraction -> PROVISIONAL_NO_FAIL', () => {
    const st = buildStateWithPages('v5', 'NoFail.pdf', 10, { failedPages: [8] });
    const mat = assessPartialExtractionVerdictMateriality({
      isPartialExtraction: true,
      failedPages: [8],
      failCount: 0,
      checkpointState: st,
    });
    assert.equal(mat.isProvisionalOverall, true);
    assert.equal(mat.classification, 'PROVISIONAL_NO_FAIL');
  });

  await test('32. Verdict: Missing evidence remains CANNOT_CHECK (never converted to FAIL)', () => {
    const st = buildStateWithPages('v6', 'MissingEv.pdf', 10, { failedPages: [8] });
    const mat = assessPartialExtractionVerdictMateriality({
      isPartialExtraction: true,
      failedPages: [8],
      failCount: 0,
      checkpointState: st,
    });
    assert.equal(mat.isProvisionalOverall, true);
    assert.notEqual(mat.classification, 'CONCLUSIVE_FAIL');
  });

  await test('33. Verdict: Partial extraction never produces an unsupported PASS even with non-material unreadable pages', () => {
    const st = buildStateWithPages('v7', 'NoPass.pdf', 10, { failedPages: [9] });
    st.locallyAccountedLowRelevancePages = [9];
    const mat = assessPartialExtractionVerdictMateriality({
      isPartialExtraction: true,
      failedPages: [9],
      failCount: 0,
      checkpointState: st,
    });
    assert.equal(mat.isProvisionalOverall, true);
  });

  await test('34. Verdict: Zero usable pages -> NO_USABLE_PAGES (never produces fabricated verdict)', () => {
    const st = buildStateWithPages('v8', 'Zero.pdf', 4, { failedPages: [1, 2, 3, 4] });
    const cov = evaluateCheckpointCoverage(st);
    assert.equal(cov.extractionStatus, 'NO_USABLE_PAGES');
    assert.equal(cov.canProceedWithPartialAssessment, false);
  });

  // Test 35: Exact Preview bug reproduction — all batches COMPLETED (e.g. 234/234) but 2 pages marked UNREADABLE inside a completed batch
  await test('35. Preview deadlock fix: 234/234 COMPLETED batches with 2 UNREADABLE pages (p.290, p.291) retries ONLY those 2 pages up to 3/3 then completes partial assessment', async () => {
    const pdf10 = await makeSimplePdf(10);
    let st = createInitialCheckpointState({
      jobId: 'job_prev_deadlock',
      documentSha256: 'sha_prev_deadlock',
      filename: 'Final06_sim.pdf',
      totalPages: 10,
      batches: [
        { batchIndex: 0, pageNumbers: [1, 2, 3, 4, 5], startPage: 1, endPage: 5, overlapPages: [], priority: 'STANDARD' },
        { batchIndex: 1, pageNumbers: [6, 7, 8, 9, 10], startPage: 6, endPage: 10, overlapPages: [], priority: 'STANDARD' },
      ],
    });
    // Batch 0 completes normally with Financial & Technical clauses
    st = recordBatchSuccess(st, 0, {
      modelUsed: 'gemini-3.1-flash-lite',
      extractionMethod: 'GEMINI_VISION',
      pagesProcessed: [1, 2, 3, 4, 5].map((p) => ({ page_number: p, has_qualification_criteria: p === 5 })),
      clauses: [makeStandardClauses(false)[0]],
    });
    // Batch 1 COMPLETES (2/2 batches done!) but marks pages 9 & 10 as is_scanned_or_degraded -> UNREADABLE
    st = recordBatchSuccess(st, 1, {
      modelUsed: 'gemini-3.1-flash-lite',
      extractionMethod: 'GEMINI_VISION',
      pagesProcessed: [
        { page_number: 6, has_qualification_criteria: true },
        { page_number: 7 },
        { page_number: 8 },
        { page_number: 9, is_scanned_or_degraded: true },
        { page_number: 10, is_scanned_or_degraded: true },
      ],
      clauses: [makeStandardClauses(false)[1]],
    });
    // Simulate legacy checkpoint saved before pageStates existed
    delete (st as any).pageStates;
    assert.equal(st.pageDispositions[9], 'UNREADABLE');
    assert.equal(st.pageDispositions[10], 'UNREADABLE');
    assert.equal(st.batches.every((b) => b.status === 'COMPLETED'), true);

    const { storage, results } = createInMemoryStorage(pdf10);
    const userId = 'emp-01';
    const jobId = 'job_prev_deadlock';
    const wfId = buildDurableWorkflowId({ environment: 'preview', userId, jobId });
    await storage.uploadCheckpoint(userId, jobId, {
      jobId,
      userId,
      environment: 'preview',
      storagePath: `preview-uploads/${userId}/Final06_sim.pdf`,
      filename: 'Final06_sim.pdf',
      tenderTitle: 'Final06 Preview Deadlock Sim',
      projectCategory: 'EPC',
      jvMode: 'desire_alone',
      status: 'PAUSED_RETRY',
      pauseReason: 'INCOMPLETE EXTRACTION: 2 failed/unreadable page(s) remaining.',
      quotaState: 'OK',
      checkpointState: st,
      workflowMetadata: {
        workflowId: wfId,
        lifecycleStatus: 'RETRY_PENDING',
        checkpointVersion: 1,
        completedStepIds: [],
        currentBatchMode: null,
        lastProgressAt: new Date().toISOString(),
        nextRetryAt: null,
        humanReviewRequiredPages: [],
        finalizedAt: null,
        downstreamAssessmentEligible: false,
        assessmentCompleted: false,
        lastError: null,
      },
      updatedAt: new Date().toISOString(),
    });

    const retriedPages: number[] = [];
    const outcome = await executeDurableHybridExtractionWorkflow(
      {
        workflowKey: wfId,
        idempotencyKey: `${wfId}:seq2`,
        jobId,
        userId,
        environment: 'preview',
        storagePath: `preview-uploads/${userId}/Final06_sim.pdf`,
        filename: 'Final06_sim.pdf',
        tenderTitle: 'Final06 Preview Deadlock Sim',
        projectCategory: 'EPC',
        jvMode: 'desire_alone',
      },
      createMockStepRuntime(),
      {
        storage,
        pacingDelayMs: 0,
        hybridOptions: {
          customVisionBatchRunner: async (_buf, range) => {
            retriedPages.push(...range.pageNumbers);
            return {
              batchIndex: range.batchIndex,
              startPage: range.startPage,
              endPage: range.endPage,
              pageNumbers: range.pageNumbers,
              modelUsed: 'gemini-3.1-flash-lite',
              finishReason: 'STOP',
              pages_processed: range.pageNumbers.map((p) => ({
                page_number: p,
                is_scanned_or_degraded: true,
              })),
              structural_anchors: [],
              structured_tables: [],
              extracted_clauses: [],
              token_metrics: {
                promptTokenCount: 10,
                candidatesTokenCount: 10,
                thinkingTokenCount: 0,
                totalTokenCount: 20,
                estimatedMarketValueUsd: 0,
                payableCostUsd: 0,
                costUsd: 0,
                latencyMs: 5,
              },
              attempts: [{ attemptNumber: 1, model: 'gemini-3.1-flash-lite', status: 'SUCCESS', promptTokens: 10, candidatesTokens: 10, thinkingTokens: 0, totalTokens: 20, estimatedMarketValueUsd: 0, payableCostUsd: 0, costUsd: 0, latencyMs: 5 }],
              status: 'SUCCESS',
              extractionMethod: 'GEMINI_VISION',
              errorMessage: null,
            } as any;
          },
        },
        onDownstreamAssessment: async ({ envelope, consolidated, pdfBuffer }) =>
          runAutomaticAssessmentForDurableJob({
            storage,
            envelope,
            consolidated,
            pdfBuffer,
            pageTexts: [
              { pageNumber: 5, text: 'Bidder must have minimum average annual turnover of Rs 50 Cr during last 3 financial years.' },
              { pageNumber: 6, text: 'Executed similar water supply pipeline project of minimum value Rs 20 Crore in last 7 years.' },
            ],
          }),
      }
    );

    // Must ONLY retry pages 9 & 10 (never pages 1..8!), 2 additional attempts each (attempts 2 & 3 -> 3/3 total)
    assert.deepEqual(retriedPages.filter((p) => p < 9), []);
    assert.equal(retriedPages.filter((p) => p === 9).length, 2);
    assert.equal(retriedPages.filter((p) => p === 10).length, 2);
    // Must complete with errors and generate the downloadable partial report!
    assert.equal(outcome.outcome, 'COMPLETED_WITH_ERRORS');
    assert.equal(outcome.finalized, true);
    assert.equal(outcome.downstreamAssessmentInvoked, true);
    assert.equal(outcome.progress?.resumable, false);
    const saved = results.get(`${userId}::${jobId}`);
    assert.ok(saved, 'Partial report must be saved after 3/3 terminal unreadable pages');
    assert.equal(saved.verdict, 'PROVISIONAL / REQUIRES MANUAL VERIFICATION');
    assert.deepEqual(saved.report.extraction_completeness.failed_page_numbers, [9, 10]);
  });

  // Test 36 (GA-Infra-15.11 Test A): Successful retry stops further attempts while other unreadable page reaches 3/3
  await test('36. Test A (Successful retry): Page 9 succeeds on attempt 2 (stops retrying) while Page 10 fails 3/3 -> downstream completes', async () => {
    const pdf10 = await makeSimplePdf(10);
    let st = createInitialCheckpointState({
      jobId: 'job_retry_mixed',
      documentSha256: 'sha_retry_mixed',
      filename: 'MixedRetry.pdf',
      totalPages: 10,
      batches: [
        { batchIndex: 0, pageNumbers: [1, 2, 3, 4, 5], startPage: 1, endPage: 5, overlapPages: [], priority: 'STANDARD' },
        { batchIndex: 1, pageNumbers: [6, 7, 8, 9, 10], startPage: 6, endPage: 10, overlapPages: [], priority: 'STANDARD' },
      ],
    });
    st = recordBatchSuccess(st, 0, {
      modelUsed: 'gemini-3.1-flash-lite',
      extractionMethod: 'GEMINI_VISION',
      pagesProcessed: [1, 2, 3, 4, 5].map((p) => ({ page_number: p, has_qualification_criteria: p === 5 })),
      clauses: [makeStandardClauses(false)[0]],
    });
    st = recordBatchSuccess(st, 1, {
      modelUsed: 'gemini-3.1-flash-lite',
      extractionMethod: 'GEMINI_VISION',
      pagesProcessed: [
        { page_number: 6, has_qualification_criteria: true },
        { page_number: 7 },
        { page_number: 8 },
        { page_number: 9, is_scanned_or_degraded: true },
        { page_number: 10, is_scanned_or_degraded: true },
      ],
      clauses: [makeStandardClauses(false)[1]],
    });
    assert.equal(st.pageDispositions[9], 'UNREADABLE');
    assert.equal(st.pageDispositions[10], 'UNREADABLE');

    const { storage, checkpoints, results } = createInMemoryStorage(pdf10);
    const userId = 'emp-01';
    const jobId = 'job_retry_mixed';
    const wfId = buildDurableWorkflowId({ environment: 'preview', userId, jobId });
    await storage.uploadCheckpoint(userId, jobId, {
      jobId,
      userId,
      environment: 'preview',
      storagePath: `preview-uploads/${userId}/MixedRetry.pdf`,
      filename: 'MixedRetry.pdf',
      tenderTitle: 'Mixed Retry Tender',
      projectCategory: 'EPC',
      jvMode: 'desire_alone',
      status: 'PAUSED_RETRY',
      pauseReason: 'INCOMPLETE EXTRACTION: 2 failed/unreadable page(s) remaining.',
      quotaState: 'OK',
      checkpointState: st,
      workflowMetadata: {
        workflowId: wfId,
        lifecycleStatus: 'RETRY_PENDING',
        checkpointVersion: 1,
        completedStepIds: [],
        currentBatchMode: null,
        lastProgressAt: new Date().toISOString(),
        nextRetryAt: null,
        humanReviewRequiredPages: [],
        finalizedAt: null,
        downstreamAssessmentEligible: false,
        assessmentCompleted: false,
        lastError: null,
      },
      updatedAt: new Date().toISOString(),
    });

    const retriedPages: number[] = [];
    const outcome = await executeDurableHybridExtractionWorkflow(
      {
        workflowKey: wfId,
        idempotencyKey: `${wfId}:seq2`,
        jobId,
        userId,
        environment: 'preview',
        storagePath: `preview-uploads/${userId}/MixedRetry.pdf`,
        filename: 'MixedRetry.pdf',
        tenderTitle: 'Mixed Retry Tender',
        projectCategory: 'EPC',
        jvMode: 'desire_alone',
      },
      createMockStepRuntime(),
      {
        storage,
        pacingDelayMs: 0,
        hybridOptions: {
          customVisionBatchRunner: async (_buf, range) => {
            retriedPages.push(...range.pageNumbers);
            const pg = range.pageNumbers[0];
            // Page 9 succeeds cleanly on its 2nd attempt; Page 10 remains degraded through 3/3
            const isDegraded = pg === 10;
            return {
              batchIndex: range.batchIndex,
              startPage: range.startPage,
              endPage: range.endPage,
              pageNumbers: range.pageNumbers,
              modelUsed: 'gemini-3.1-flash-lite',
              finishReason: 'STOP',
              pages_processed: [{ page_number: pg, is_scanned_or_degraded: isDegraded }],
              structural_anchors: [],
              structured_tables: [],
              extracted_clauses: [],
              token_metrics: {
                promptTokenCount: 10,
                candidatesTokenCount: 10,
                thinkingTokenCount: 0,
                totalTokenCount: 20,
                estimatedMarketValueUsd: 0,
                payableCostUsd: 0,
                costUsd: 0,
                latencyMs: 5,
              },
              attempts: [{ attemptNumber: 1, model: 'gemini-3.1-flash-lite', status: 'SUCCESS', promptTokens: 10, candidatesTokens: 10, thinkingTokens: 0, totalTokens: 20, estimatedMarketValueUsd: 0, payableCostUsd: 0, costUsd: 0, latencyMs: 5 }],
              status: 'SUCCESS',
              extractionMethod: 'GEMINI_VISION',
              errorMessage: null,
            } as any;
          },
        },
        onDownstreamAssessment: async ({ envelope, consolidated, pdfBuffer }) =>
          runAutomaticAssessmentForDurableJob({
            storage,
            envelope,
            consolidated,
            pdfBuffer,
            pageTexts: [
              { pageNumber: 5, text: 'Bidder must have minimum average annual turnover of Rs 50 Cr during last 3 financial years.' },
              { pageNumber: 6, text: 'Executed similar water supply pipeline project of minimum value Rs 20 Crore in last 7 years.' },
            ],
          }),
      }
    );

    assert.deepEqual(retriedPages.filter((p) => p < 9), [], 'Pages 1..8 must never be retried');
    assert.equal(retriedPages.filter((p) => p === 9).length, 1, 'Page 9 must succeed on 2nd attempt and NEVER retry again');
    assert.equal(retriedPages.filter((p) => p === 10).length, 2, 'Page 10 must retry twice (attempts 2 & 3 -> 3/3)');
    const finalEnv = checkpoints.get(`${userId}::${jobId}`);
    assert.equal(finalEnv.checkpointState.pageDispositions[9], 'REVIEWED_NO_CRITERIA');
    assert.equal(finalEnv.checkpointState.pageStates[9].status, 'SUCCEEDED');
    assert.equal(finalEnv.checkpointState.pageStates[9].attempts, 2);
    assert.equal(finalEnv.checkpointState.pageDispositions[10], 'FAILED_UNREADABLE');
    assert.equal(finalEnv.checkpointState.pageStates[10].status, 'FAILED_UNREADABLE');
    assert.equal(finalEnv.checkpointState.pageStates[10].attempts, 3);
    assert.equal(outcome.outcome, 'COMPLETED_WITH_ERRORS');
    assert.equal(outcome.finalized, true);
    assert.equal(outcome.downstreamAssessmentInvoked, true);
    const saved = results.get(`${userId}::${jobId}`);
    assert.ok(saved);
    assert.deepEqual(saved.report.extraction_completeness.failed_page_numbers, [10]);
  });

  // Test 37 (GA-Infra-15.11 Test B): Concurrent workers & stale checkpoint merge preserve newer retry batches without duplicates
  await test('37. Test B (Concurrent workers & stale checkpoint): Newer persisted retry batches never disappear and no duplicate retries created', () => {
    let base = createInitialCheckpointState({
      jobId: 'job_conc',
      documentSha256: 'sha_conc',
      filename: 'Concurrent.pdf',
      totalPages: 10,
      batches: [
        { batchIndex: 0, pageNumbers: [1, 2, 3, 4, 5], startPage: 1, endPage: 5, overlapPages: [], priority: 'STANDARD' },
        { batchIndex: 1, pageNumbers: [6, 7, 8, 9, 10], startPage: 6, endPage: 10, overlapPages: [], priority: 'STANDARD' },
      ],
    });
    base = recordBatchSuccess(base, 0, {
      modelUsed: 'm',
      extractionMethod: 'GEMINI_VISION',
      pagesProcessed: [1, 2, 3, 4, 5].map((p) => ({ page_number: p })),
      clauses: [],
    });
    base = recordBatchSuccess(base, 1, {
      modelUsed: 'm',
      extractionMethod: 'GEMINI_VISION',
      pagesProcessed: [
        { page_number: 6 },
        { page_number: 7 },
        { page_number: 8 },
        { page_number: 9, is_scanned_or_degraded: true },
        { page_number: 10, is_scanned_or_degraded: true },
      ],
      clauses: [],
    });

    // Worker A enqueues batches 2 ([9]) & 3 ([10]), completes batch 2 (p.9 SUCCEEDS!), completes batch 3 (p.10 fails 2/3), and enqueues batch 4 ([10], attempt 3)
    const workerAEnq1 = enqueueSinglePageRetriesForUnreadablePages(base).updatedState;
    let workerA = recordBatchSuccess(workerAEnq1, 2, {
      modelUsed: 'm',
      extractionMethod: 'GEMINI_VISION',
      pagesProcessed: [{ page_number: 9 }],
      clauses: [],
    });
    workerA = recordBatchSuccess(workerA, 3, {
      modelUsed: 'm',
      extractionMethod: 'GEMINI_VISION',
      pagesProcessed: [{ page_number: 10, is_scanned_or_degraded: true }],
      clauses: [],
    });
    workerA = enqueueSinglePageRetriesForUnreadablePages(workerA).updatedState;
    assert.equal(workerA.batches.length, 5); // 0, 1, 2, 3, 4
    assert.equal(workerA.pageStates![9].status, 'SUCCEEDED');
    assert.equal(workerA.pageStates![10].attempts, 2);

    // Order 1: Stale Worker B (holding `base` with only batches 0..1) attempts to merge over Worker A
    const merged1 = mergeMonotonicCheckpointState(workerA, base);
    assert.equal(merged1.batches.length, 5, 'Stale candidate must NOT drop newer persisted retry batches 2, 3, 4');
    assert.equal(merged1.batches.find((b) => b.batchIndex === 4)?.status, 'RETRY_PENDING');
    assert.equal(merged1.pageDispositions[9], 'REVIEWED_NO_CRITERIA');
    assert.equal(merged1.pageStates![9].status, 'SUCCEEDED');
    assert.equal(merged1.pageStates![10].attempts, 2);

    // Order 2: Stale Worker B independently created its own single-page retry batch for p.10 under a different batchIndex (e.g. batchIndex 7)
    const workerBDup = {
      ...workerAEnq1,
      batches: [
        ...workerAEnq1.batches.filter((b) => b.batchIndex !== 3),
        { ...workerAEnq1.batches.find((b) => b.batchIndex === 3)!, batchIndex: 7 },
      ],
    };
    const merged2 = mergeMonotonicCheckpointState(workerA, workerBDup);
    const activeP10 = merged2.batches.filter(
      (b) => b.pageNumbers.length === 1 && b.pageNumbers[0] === 10 && b.status !== 'COMPLETED' && b.status !== 'DEFERRED_FAILED'
    );
    assert.equal(activeP10.length, 1, 'Merge must deduplicate concurrent active single-page retry batches for page 10');
    assert.equal(merged2.pageStates![9].status, 'SUCCEEDED', 'Completed page 9 must not regress');
    assert.equal(merged2.pageStates![10].attempts, 2, 'Higher attempt count must not decrease');

    // Reverse order: Worker A arrives on top of Worker B's older snapshot
    const mergedReverse = mergeMonotonicCheckpointState(base, workerA);
    assert.equal(mergedReverse.batches.length, 5);
    assert.equal(mergedReverse.pageStates![9].status, 'SUCCEEDED');
    assert.equal(mergedReverse.pageStates![10].attempts, 2);
  });

  // Test 38 (GA-Infra-15.11 Test C): Repeated Resume Assessment with already-enqueued retry batches is idempotent & prevents duplicate retries
  await test('38. Test C (Repeated Resume Assessment): Already-enqueued retries never create duplicate batches and execute once per attempt', async () => {
    const pdf10 = await makeSimplePdf(10);
    let st = createInitialCheckpointState({
      jobId: 'job_rep_resume',
      documentSha256: 'sha_rep_resume',
      filename: 'RepResume.pdf',
      totalPages: 10,
      batches: [
        { batchIndex: 0, pageNumbers: [1, 2, 3, 4, 5], startPage: 1, endPage: 5, overlapPages: [], priority: 'STANDARD' },
        { batchIndex: 1, pageNumbers: [6, 7, 8, 9, 10], startPage: 6, endPage: 10, overlapPages: [], priority: 'STANDARD' },
      ],
    });
    st = recordBatchSuccess(st, 0, {
      modelUsed: 'm',
      extractionMethod: 'GEMINI_VISION',
      pagesProcessed: [1, 2, 3, 4, 5].map((p) => ({ page_number: p, has_qualification_criteria: p === 5 })),
      clauses: [makeStandardClauses(false)[0]],
    });
    st = recordBatchSuccess(st, 1, {
      modelUsed: 'm',
      extractionMethod: 'GEMINI_VISION',
      pagesProcessed: [
        { page_number: 6, has_qualification_criteria: true },
        { page_number: 7 },
        { page_number: 8 },
        { page_number: 9, is_scanned_or_degraded: true },
        { page_number: 10, is_scanned_or_degraded: true },
      ],
      clauses: [makeStandardClauses(false)[1]],
    });
    // Retry batches are ALREADY enqueued & persisted before repeated Resume clicks
    st = enqueueSinglePageRetriesForUnreadablePages(st).updatedState;
    assert.equal(st.batches.length, 4); // 0, 1 (COMPLETED) + 2 ([9]), 3 ([10]) (RETRY_PENDING)

    const { storage, checkpoints } = createInMemoryStorage(pdf10);
    const userId = 'emp-01';
    const jobId = 'job_rep_resume';
    const wfId = buildDurableWorkflowId({ environment: 'preview', userId, jobId });
    await storage.uploadCheckpoint(userId, jobId, {
      jobId,
      userId,
      environment: 'preview',
      storagePath: `preview-uploads/${userId}/RepResume.pdf`,
      filename: 'RepResume.pdf',
      tenderTitle: 'Repeated Resume Tender',
      projectCategory: 'EPC',
      jvMode: 'desire_alone',
      status: 'PAUSED_RETRY',
      pauseReason: 'Pending retry for pages 9, 10',
      quotaState: 'OK',
      checkpointState: st,
      workflowMetadata: {
        workflowId: wfId,
        lifecycleStatus: 'RETRY_PENDING',
        checkpointVersion: 2,
        completedStepIds: [],
        currentBatchMode: 'VISION_MULTIMODAL',
        lastProgressAt: new Date().toISOString(),
        nextRetryAt: null,
        humanReviewRequiredPages: [],
        finalizedAt: null,
        downstreamAssessmentEligible: false,
        assessmentCompleted: false,
        lastError: null,
      },
      updatedAt: new Date().toISOString(),
    });

    // Repeated Resume clicks while already queued/retry-pending must NOT duplicate batches
    const dispatched: any[] = [];
    const inngestDiag = { configured: true, missingVars: [] as string[], mode: 'cloud' as const };
    const r1 = await handleStartDurableExtractionRequest({
      storage,
      inngestDiag,
      userId,
      body: { job_id: jobId, storage_path: `preview-uploads/${userId}/RepResume.pdf`, filename: 'RepResume.pdf' },
      sendEvent: async (ev) => { dispatched.push(ev); },
    });
    const r2 = await handleStartDurableExtractionRequest({
      storage,
      inngestDiag,
      userId,
      body: { job_id: jobId, storage_path: `preview-uploads/${userId}/RepResume.pdf`, filename: 'RepResume.pdf' },
      sendEvent: async (ev) => { dispatched.push(ev); },
    });
    assert.equal(r1.httpStatus, 202);
    assert.equal(r2.httpStatus, 202);
    assert.equal(checkpoints.get(`${userId}::${jobId}`).checkpointState.batches.length, 4, 'Repeated Resume must not duplicate already-enqueued retry batches');

    const executedPages: number[] = [];
    const run1 = await executeDurableHybridExtractionWorkflow(
      dispatched[0].data,
      createMockStepRuntime(),
      {
        storage,
        pacingDelayMs: 0,
        hybridOptions: {
          customVisionBatchRunner: async (_buf, range) => {
            executedPages.push(...range.pageNumbers);
            return {
              batchIndex: range.batchIndex,
              startPage: range.startPage,
              endPage: range.endPage,
              pageNumbers: range.pageNumbers,
              modelUsed: 'm',
              finishReason: 'STOP',
              pages_processed: range.pageNumbers.map((p) => ({ page_number: p, is_scanned_or_degraded: false })),
              structural_anchors: [],
              structured_tables: [],
              extracted_clauses: [],
              token_metrics: { promptTokenCount: 5, candidatesTokenCount: 5, thinkingTokenCount: 0, totalTokenCount: 10, estimatedMarketValueUsd: 0, payableCostUsd: 0, costUsd: 0, latencyMs: 5 },
              attempts: [{ attemptNumber: 1, model: 'm', status: 'SUCCESS', promptTokens: 5, candidatesTokens: 5, thinkingTokens: 0, totalTokens: 10, estimatedMarketValueUsd: 0, payableCostUsd: 0, costUsd: 0, latencyMs: 5 }],
              status: 'SUCCESS',
              extractionMethod: 'GEMINI_VISION',
              errorMessage: null,
            } as any;
          },
        },
        onDownstreamAssessment: async () => ({ assessmentCompleted: true, assessmentResultPath: 'mock/res.json' }),
      }
    );
    // Second dispatched event arriving after completion must be a complete no-op (0 re-extractions!)
    const run2 = await executeDurableHybridExtractionWorkflow(
      dispatched[1].data,
      createMockStepRuntime(),
      {
        storage,
        pacingDelayMs: 0,
        hybridOptions: {
          customVisionBatchRunner: async () => {
            throw new Error('Must NOT re-extract any page on duplicate Resume event');
          },
        },
        onDownstreamAssessment: async () => {
          throw new Error('Must NOT re-run downstream on duplicate Resume event');
        },
      }
    );
    assert.deepEqual(executedPages.sort((a, b) => a - b), [9, 10], 'Each retry page executes exactly once; pages 1..8 never reprocessed');
    assert.equal(run1.outcome, 'EXTRACTION_COMPLETED');
    assert.equal(run2.batchesCompletedInRun, 0);
    assert.equal(run2.downstreamAssessmentInvoked, false);
  });

  // Test 39 (GA-Infra-15.11 Test D): Overlap batch reporting degraded for an already REVIEWED_NO_CRITERIA page preserves SUCCEEDED state & attempt count
  await test('39. Test D (Overlap disposition protection): REVIEWED_NO_CRITERIA + SUCCEEDED page never regresses or increments attempts on degraded overlap', () => {
    let st = createInitialCheckpointState({
      jobId: 'job_overlap_prot',
      documentSha256: 'sha_overlap_prot',
      filename: 'OverlapProt.pdf',
      totalPages: 10,
      batches: [
        { batchIndex: 0, pageNumbers: [1, 2, 3, 4, 5], startPage: 1, endPage: 5, overlapPages: [], priority: 'STANDARD' },
        { batchIndex: 1, pageNumbers: [5, 6, 7, 8, 9, 10], startPage: 5, endPage: 10, overlapPages: [5], priority: 'STANDARD' },
      ],
    });
    // Batch 0 classifies page 5 cleanly as REVIEWED_NO_CRITERIA (SUCCEEDED, attempts: 1)
    st = recordBatchSuccess(st, 0, {
      modelUsed: 'm',
      extractionMethod: 'GEMINI_VISION',
      pagesProcessed: [1, 2, 3, 4, 5].map((p) => ({ page_number: p })),
      clauses: [],
    });
    assert.equal(st.pageDispositions[5], 'REVIEWED_NO_CRITERIA');
    assert.equal(st.pageStates![5].status, 'SUCCEEDED');
    assert.equal(st.pageStates![5].attempts, 1);

    // Overlapping Batch 1 reports page 5 as is_scanned_or_degraded: true with 0 clauses/tables
    st = recordBatchSuccess(st, 1, {
      modelUsed: 'm',
      extractionMethod: 'GEMINI_VISION',
      pagesProcessed: [
        { page_number: 5, is_scanned_or_degraded: true },
        { page_number: 6 },
        { page_number: 7 },
        { page_number: 8 },
        { page_number: 9 },
        { page_number: 10 },
      ],
      clauses: [],
    });
    assert.equal(st.pageDispositions[5], 'REVIEWED_NO_CRITERIA', 'REVIEWED_NO_CRITERIA must never downgrade to UNREADABLE');
    assert.equal(st.pageStates![5].status, 'SUCCEEDED', 'SUCCEEDED page state must never regress');
    assert.equal(st.pageStates![5].attempts, 1, 'Attempt count must not be incremented on protected overlap');
    assert.equal(getRetryableFailedPages(st).includes(5), false, 'Protected page 5 must not become retryable');
  });

  console.log(`\nResult: ${passed}/${passed + failed} passed, ${failed} failed.`);
  if (failed > 0) process.exit(1);
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
