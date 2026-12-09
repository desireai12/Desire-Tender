/**
 * Phase D4.4.30 — Empty Gemini Candidate Recovery & Failed-Batch Retry Protection Tests
 *
 * Proves all 10 requirements:
 *  1. Empty candidate on a 4-page batch triggers bisection into two 2-page sub-batches.
 *  2. Successful 2-page sub-batch preserves its extracted results durably.
 *  3. Failed 2-page sub-batch with empty candidate splits into individual 1-page batches.
 *  4. Single-page empty response stops safely as FAILED without infinite retry/recursion.
 *  5. Safety blocks (blockReason / SAFETY / PROHIBITED_CONTENT / RECITATION) and auth errors
 *     are NOT treated as size failures and do NOT bisect.
 *  6. Partial split success is preserved across resume/retry with zero duplicate clauses.
 *  7. Coverage stays incomplete while any required page remains unresolved.
 *  8. `safeFailedBatches > 0` prevents `PAUSED_CONTINUE` (returns `PAUSED_RETRY`).
 *  9. Frontend (`EligibilityChecker.tsx`) does not auto-loop when `failed_batches > 0`.
 * 10. Normal continuation (`PAUSED_CONTINUE`) still works when `failedBatchesCount === 0`.
 *
 * NOTE: Strictly offline mock Gemini responses (0 live API calls, $0 cost).
 */

import * as fs from 'fs';
import * as path from 'path';
import { PDFDocument } from 'pdf-lib';
import {
  classifyEmptyGeminiCandidate,
  extractResumableMultiBatchDocument,
} from '../apps/web/src/lib/new-eligibility/geminiVisionClient';
import {
  slicePdfPagesPureJs,
  triagePdfPages,
  createFastDeterministicBatchPlan,
} from '../apps/web/src/lib/new-eligibility/pdfPageTriage';
import {
  InMemoryCheckpointStore,
} from '../apps/web/src/lib/new-eligibility/extractionCheckpoint';
import {
  ProcessingProgressTracker,
} from '../apps/web/src/lib/new-eligibility/processingProgressTracker';
import {
  isExtractionCoverageComplete,
  runVisionEligibilityPipeline,
} from '../apps/web/src/lib/new-eligibility/visionEligibilityPipeline';
import {
  resolveResumablePauseStatus,
} from '../apps/web/src/lib/new-eligibility/tenderStorageIsolation';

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

async function buildPagesPdf(n: number): Promise<Buffer> {
  const doc = await PDFDocument.create();
  for (let i = 0; i < n; i++) {
    const p = doc.addPage([595, 842]);
    p.drawText(`Tender Page ${i + 1} eligibility requirement Rs. ${10 + i} Cr.`, { x: 40, y: 780, size: 12 });
  }
  return Buffer.from(await doc.save());
}

function makeOkResponse(pages: number[]) {
  const payload = {
    pages_processed: pages.map((p) => ({
      page_number: p,
      is_scanned_or_degraded: false,
      detected_category: 'FINANCIAL',
      has_tables: false,
      has_qualification_criteria: true,
    })),
    structural_anchors: [],
    structured_tables: [],
    extracted_clauses: pages.map((p) => ({
      criterion_type: 'FINANCIAL',
      taxonomy_group: 'FINANCIAL',
      clause_number: `2.${p}`,
      source_page: p,
      summary: `Clause on page ${p}`,
      verbatim_quote: `Tender Page ${p} eligibility requirement Rs. ${10 + p - 1} Cr.`,
      parameter_key: `PARAM_P${p}`,
      extracted_numeric_value: 10 + p - 1,
      extracted_unit: 'Cr',
      confidence: 0.96,
      materiality: 'MANDATORY',
    })),
  };
  return {
    ok: true,
    status: 200,
    headers: { get: () => null },
    json: async () => ({
      candidates: [{ content: { parts: [{ text: JSON.stringify(payload) }] }, finishReason: 'STOP' }],
      usageMetadata: { promptTokenCount: 900, candidatesTokenCount: 250, totalTokenCount: 1150 },
    }),
    text: async () => JSON.stringify(payload),
  } as any;
}

function makeEmptyCandidateResponse(finishReason = 'STOP', blockReason?: string) {
  const body: any = blockReason
    ? { promptFeedback: { blockReason }, candidates: [] }
    : { candidates: [{ content: { parts: [] }, finishReason }], usageMetadata: { promptTokenCount: 900, candidatesTokenCount: 0, totalTokenCount: 900 } };
  return {
    ok: true,
    status: 200,
    headers: { get: () => null },
    json: async () => body,
    text: async () => JSON.stringify(body),
  } as any;
}

async function main() {
  console.log('=== PHASE D4.4.30 — EMPTY CANDIDATE RECOVERY & FAILED-BATCH PROTECTION TESTS ===\n');

  // 1. Classifier unit checks (safety blocks vs multi-page empty vs single-page empty)
  console.log('1. Empty Candidate Classifier (Safety Blocks vs Bisection vs Single-Page Stop)');
  const safetyBlock1 = classifyEmptyGeminiCandidate({ promptFeedback: { blockReason: 'SAFETY' }, candidates: [] }, 'gemini-3.1-flash-lite', 102, [307, 308, 309, 310]);
  check('promptFeedback.blockReason=SAFETY is classified as SAFETY_OR_POLICY_BLOCK (shouldBisect=false)', safetyBlock1.kind === 'SAFETY_OR_POLICY_BLOCK' && !safetyBlock1.shouldBisect);

  const safetyBlock2 = classifyEmptyGeminiCandidate({ candidates: [{ finishReason: 'PROHIBITED_CONTENT', content: { parts: [] } }] }, 'gemini-3.1-flash-lite', 102, [307, 308, 309, 310]);
  check('finishReason=PROHIBITED_CONTENT is classified as SAFETY_OR_POLICY_BLOCK (shouldBisect=false)', safetyBlock2.kind === 'SAFETY_OR_POLICY_BLOCK' && !safetyBlock2.shouldBisect);

  const recitationMulti = classifyEmptyGeminiCandidate({ candidates: [{ finishReason: 'RECITATION', content: { parts: [] } }] }, 'gemini-3.1-flash-lite', 102, [307, 308, 309, 310]);
  check('finishReason=RECITATION on multi-page batch has distinct RECITATION_NEEDS_BISECTION classification (shouldBisect=true, isRecitation=true)', recitationMulti.kind === 'RECITATION_NEEDS_BISECTION' && recitationMulti.shouldBisect && recitationMulti.isRecitation);

  const recitationSingle = classifyEmptyGeminiCandidate({ candidates: [{ finishReason: 'RECITATION', content: { parts: [] } }] }, 'gemini-3.1-flash-lite', 102, [309]);
  check('finishReason=RECITATION on single-page batch has distinct RECITATION_SINGLE_PAGE classification (shouldBisect=false, isRecitation=true)', recitationSingle.kind === 'RECITATION_SINGLE_PAGE' && !recitationSingle.shouldBisect && recitationSingle.isRecitation);

  const multiEmpty = classifyEmptyGeminiCandidate({ candidates: [{ finishReason: 'STOP', content: { parts: [] } }] }, 'gemini-3.1-flash-lite', 102, [307, 308, 309, 310]);
  check('Multi-page empty candidate (4 pages, non-safety) triggers EMPTY_CANDIDATE_NEEDS_BISECTION (shouldBisect=true)', multiEmpty.kind === 'EMPTY_CANDIDATE_NEEDS_BISECTION' && multiEmpty.shouldBisect);

  const singleEmpty = classifyEmptyGeminiCandidate({ candidates: [{ finishReason: 'STOP', content: { parts: [] } }] }, 'gemini-3.1-flash-lite', 102, [309]);
  check('Single-page empty candidate stops safely as EMPTY_CANDIDATE_SINGLE_PAGE (shouldBisect=false)', singleEmpty.kind === 'EMPTY_CANDIDATE_SINGLE_PAGE' && !singleEmpty.shouldBisect);

  // 2. Full 4-page -> [1,2] (PASS) + [3,4] (EMPTY -> bisect to [3] PASS + [4] PASS) + partial preservation across resume
  console.log('\n2. 4-Page Batch Bisection ([1,2,3,4] -> [1,2] + [3,4] -> [3] + [4]) & Durable Checkpoint Preservation');
  const pdf4 = await buildPagesPdf(4);
  const fourPageBatchPlan = [
    { batchIndex: 0, pageNumbers: [1, 2, 3, 4], startPage: 1, endPage: 4, overlapPages: [], priority: 'CRITICAL' as const, reason: '4-page batch' },
  ];

  const store = new InMemoryCheckpointStore();
  const observedPageSlices: number[][] = [];
  const origFetch = globalThis.fetch;

  try {
    // Invocation 1 (maxBatchesPerInvocation=2):
    // Call 1: [1,2,3,4] -> empty candidate -> bisects into [1,2] and [3,4]
    // Call 2: [1,2] -> succeeds and saves durably!
    globalThis.fetch = (async (url: string, init: any) => {
      const body = JSON.parse(init.body);
      const promptText: string = body?.contents?.[0]?.parts?.[1]?.text || '';
      const m = promptText.match(/\[(\d+(?:,\s*\d+)*)\]/);
      const pages = m ? m[1].split(',').map((x) => Number(x.trim())) : [];
      observedPageSlices.push(pages);
      if (pages.length === 4) {
        return makeEmptyCandidateResponse('STOP');
      }
      if (pages.length === 2 && pages[0] === 1 && pages[1] === 2) {
        return makeOkResponse([1, 2]);
      }
      return makeEmptyCandidateResponse('STOP');
    }) as any;

    const run1 = await extractResumableMultiBatchDocument(pdf4, {
      apiKey: 'AIzaSy_MOCK_KEY',
      developerApiProjectTier: 'FREE',
      filename: 'bisect_4p.pdf',
      overrideBatchPlan: fourPageBatchPlan,
      checkpointStore: store,
      maxBatchesPerInvocation: 2,
      interBatchDelayMs: 0,
      maxRetries: 0,
    });

    check(
      'Invocation 1: 4-page empty candidate bisects into [1,2] & [3,4]; [1,2] succeeds & is preserved while [3,4] stays PENDING and coverage stays incomplete',
      observedPageSlices.length === 2 &&
        observedPageSlices[0].join(',') === '1,2,3,4' &&
        observedPageSlices[1].join(',') === '1,2' &&
        run1.checkpointState.batches.length === 2 &&
        run1.checkpointState.batches[0].status === 'COMPLETED' &&
        run1.checkpointState.batches[0].pageNumbers.join(',') === '1,2' &&
        run1.checkpointState.batches[1].status === 'PENDING' &&
        run1.checkpointState.batches[1].pageNumbers.join(',') === '3,4' &&
        run1.extraction.all_clauses.length === 2 &&
        run1.coverage.isComplete === false,
      `slices=${JSON.stringify(observedPageSlices)}, clauses=${run1.extraction.all_clauses.length}`
    );

    // Invocation 2 (resume): [1,2] is NOT reprocessed; [3,4] returns empty -> splits into [3] and [4]; [3] succeeds, [4] returns empty (single-page stop, NO infinite loop!)
    const slicesRun2: number[][] = [];
    globalThis.fetch = (async (_url: string, init: any) => {
      const body = JSON.parse(init.body);
      const promptText: string = body?.contents?.[0]?.parts?.[1]?.text || '';
      const m = promptText.match(/\[(\d+(?:,\s*\d+)*)\]/);
      const pages = m ? m[1].split(',').map((x) => Number(x.trim())) : [];
      slicesRun2.push(pages);
      if (pages.join(',') === '3,4') return makeEmptyCandidateResponse('STOP');
      if (pages.join(',') === '3') return makeOkResponse([3]);
      if (pages.join(',') === '4') return makeEmptyCandidateResponse('STOP');
      return makeOkResponse(pages);
    }) as any;

    const run2 = await extractResumableMultiBatchDocument(pdf4, {
      apiKey: 'AIzaSy_MOCK_KEY',
      developerApiProjectTier: 'FREE',
      filename: 'bisect_4p.pdf',
      overrideBatchPlan: fourPageBatchPlan,
      checkpointStore: store,
      maxBatchesPerInvocation: 5,
      interBatchDelayMs: 0,
      maxRetries: 0,
    });

    check(
      'Invocation 2: Failed 2-page [3,4] splits into [3] & [4]; [3] succeeds & [4] stops safely as FAILED without infinite loop, preserving [1,2] & [3] with zero duplicates',
      slicesRun2.map((s) => s.join(',')).join(' | ') === '3,4 | 3 | 4' &&
        run2.checkpointState.batches.length === 3 &&
        run2.checkpointState.batches[0].status === 'COMPLETED' &&
        run2.checkpointState.batches[1].status === 'COMPLETED' &&
        run2.checkpointState.batches[2].status === 'FAILED' &&
        run2.checkpointState.batches[2].pageNumbers.join(',') === '4' &&
        run2.extraction.all_clauses.length === 3 &&
        run2.coverage.isComplete === false &&
        run2.coverage.failedBatches.length === 1,
      `slicesRun2=${JSON.stringify(slicesRun2)}, clauses=${run2.extraction.all_clauses.length}, failedBatches=${run2.coverage.failedBatches.length}`
    );

    // Invocation 3 (safety block + auth error must NOT bisect!)
    console.log('\n3. Safety Block & Auth Error Must NOT Bisect');
    const safetyStore = new InMemoryCheckpointStore();
    let safetyCalls = 0;
    globalThis.fetch = (async () => {
      safetyCalls++;
      return makeEmptyCandidateResponse('SAFETY', 'SAFETY');
    }) as any;

    const safetyRun = await extractResumableMultiBatchDocument(pdf4, {
      apiKey: 'AIzaSy_MOCK_KEY',
      developerApiProjectTier: 'FREE',
      filename: 'safety_4p.pdf',
      overrideBatchPlan: fourPageBatchPlan,
      checkpointStore: safetyStore,
      maxBatchesPerInvocation: 4,
      interBatchDelayMs: 0,
      maxRetries: 2,
    });
    check(
      'Safety block on 4-page batch stops immediately (1 call, 0 bisections, batch stays 4-page FAILED)',
      safetyCalls === 1 &&
        safetyRun.checkpointState.batches.length === 1 &&
        safetyRun.checkpointState.batches[0].status === 'FAILED' &&
        safetyRun.checkpointState.batches[0].pageNumbers.length === 4,
      `safetyCalls=${safetyCalls}, batches=${safetyRun.checkpointState.batches.length}`
    );

    const authStore = new InMemoryCheckpointStore();
    let authCalls = 0;
    globalThis.fetch = (async () => {
      authCalls++;
      return {
        ok: false,
        status: 401,
        headers: { get: () => null },
        json: async () => ({ error: { message: 'API key not valid. Please pass a valid API key.' } }),
        text: async () => 'API key not valid',
      } as any;
    }) as any;

    const authRun = await extractResumableMultiBatchDocument(pdf4, {
      apiKey: 'AIzaSy_MOCK_KEY',
      developerApiProjectTier: 'FREE',
      filename: 'auth_4p.pdf',
      overrideBatchPlan: fourPageBatchPlan,
      checkpointStore: authStore,
      maxBatchesPerInvocation: 4,
      interBatchDelayMs: 0,
      maxRetries: 2,
    });
    check(
      'HTTP 401 auth error stops immediately (1 call, 0 bisections)',
      authCalls === 1 &&
        authRun.checkpointState.batches.length === 1 &&
        authRun.checkpointState.batches[0].status === 'FAILED',
      `authCalls=${authCalls}`
    );

    // 4. Explicit manual resume recovers a retryable FAILED single-page batch without reprocessing completed children
    console.log('\n4. Explicit Resume Recovers Retryable FAILED Child & >4 Bisections Across Multiple Invocations');
    const explicitResumeSlices: number[][] = [];
    globalThis.fetch = (async (_url: string, init: any) => {
      const body = JSON.parse(init.body);
      const promptText: string = body?.contents?.[0]?.parts?.[1]?.text || '';
      const m = promptText.match(/\[(\d+(?:,\s*\d+)*)\]/);
      const pages = m ? m[1].split(',').map((x) => Number(x.trim())) : [];
      explicitResumeSlices.push(pages);
      return makeOkResponse(pages);
    }) as any;

    const explicitResumeRun = await extractResumableMultiBatchDocument(pdf4, {
      apiKey: 'AIzaSy_MOCK_KEY',
      developerApiProjectTier: 'FREE',
      filename: 'bisect_4p.pdf',
      overrideBatchPlan: fourPageBatchPlan,
      checkpointStore: store,
      maxBatchesPerInvocation: 5,
      interBatchDelayMs: 0,
      maxRetries: 0,
    });
    check(
      'Explicit resume recovers previously FAILED page [4] ONLY (completed [1,2] & [3] NOT reprocessed) and achieves 4/4 complete coverage',
      explicitResumeSlices.map((s) => s.join(',')).join(' | ') === '4' &&
        explicitResumeRun.coverage.isComplete === true &&
        explicitResumeRun.coverage.failedBatches.length === 0 &&
        explicitResumeRun.coverage.failedOrUnreadablePages.length === 0 &&
        explicitResumeRun.coverage.terminalPagesCount === 4 &&
        explicitResumeRun.extraction.all_clauses.length === 4,
      `slices=${JSON.stringify(explicitResumeSlices)}, complete=${explicitResumeRun.coverage.isComplete}, clauses=${explicitResumeRun.extraction.all_clauses.length}`
    );

    // 5. More than 4 bisections (> MAX_BISECTIONS_PER_INVOCATION) across multiple invocations
    // 8-page batch where ONLY single pages succeed -> requires 7 total bisections (8->4+4->2+2+2+2->1x8)!
    const pdf8 = await buildPagesPdf(8);
    const eightPagePlan = [
      { batchIndex: 0, pageNumbers: [1, 2, 3, 4, 5, 6, 7, 8], startPage: 1, endPage: 8, overlapPages: [], priority: 'CRITICAL' as const, reason: '8-page dense batch' },
    ];
    const multiBisectStore = new InMemoryCheckpointStore();
    const succeededSinglePages: number[] = [];
    globalThis.fetch = (async (_url: string, init: any) => {
      const body = JSON.parse(init.body);
      const promptText: string = body?.contents?.[0]?.parts?.[1]?.text || '';
      const m = promptText.match(/\[(\d+(?:,\s*\d+)*)\]/);
      const pages = m ? m[1].split(',').map((x) => Number(x.trim())) : [];
      if (pages.length > 1) {
        return makeEmptyCandidateResponse('STOP');
      }
      succeededSinglePages.push(pages[0]);
      return makeOkResponse(pages);
    }) as any;

    // Invocation A: hits MAX_BISECTIONS_PER_INVOCATION (4) -> defers remaining multi-page batch as RETRY_PENDING (NOT FAILED!)
    const invA = await extractResumableMultiBatchDocument(pdf8, {
      apiKey: 'AIzaSy_MOCK_KEY',
      developerApiProjectTier: 'FREE',
      filename: 'bisect_8p.pdf',
      overrideBatchPlan: eightPagePlan,
      checkpointStore: multiBisectStore,
      maxBatchesPerInvocation: 20,
      interBatchDelayMs: 0,
      maxRetries: 0,
    });
    const invADeferred = invA.checkpointState.batches.some((b) => b.status === 'RETRY_PENDING');
    check(
      'Invocation A (>4 bisections needed): hits MAX_BISECTIONS_PER_INVOCATION, defers as RETRY_PENDING (0 false FAILED batches), preserves completed children',
      invA.coverage.isComplete === false &&
        invA.coverage.failedBatches.length === 0 &&
        invA.coverage.failedOrUnreadablePages.length === 0 &&
        invADeferred &&
        invA.checkpointState.batches.some((b) => b.status === 'COMPLETED'),
      `completed=${invA.coverage.completedBatches}/${invA.coverage.totalBatches}, failedBatches=${invA.coverage.failedBatches.length}, retryPending=${invADeferred}`
    );

    // Invocation B: resumes, completes remaining 3 bisections (total 7 bisections > 4!), zero duplicate single-page reprocessing!
    const invB = await extractResumableMultiBatchDocument(pdf8, {
      apiKey: 'AIzaSy_MOCK_KEY',
      developerApiProjectTier: 'FREE',
      filename: 'bisect_8p.pdf',
      overrideBatchPlan: eightPagePlan,
      checkpointStore: multiBisectStore,
      maxBatchesPerInvocation: 20,
      interBatchDelayMs: 0,
      maxRetries: 0,
    });
    const uniqueBatchIds = new Set(invB.checkpointState.batches.map((b) => b.batchIndex));
    const uniqueSucceededPages = new Set(succeededSinglePages);
    check(
      'Invocation B completes all 7 bisections across invocations to 8/8 pages with unique batchIndex values and ZERO duplicate reprocessing of completed children',
      invB.coverage.isComplete === true &&
        invB.coverage.totalPages === 8 &&
        invB.coverage.terminalPagesCount === 8 &&
        invB.coverage.completedBatches === 8 &&
        invB.coverage.failedBatches.length === 0 &&
        uniqueBatchIds.size === 8 &&
        succeededSinglePages.length === 8 &&
        uniqueSucceededPages.size === 8 &&
        invB.extraction.all_clauses.length === 8,
      `batches=${invB.coverage.completedBatches}/8, uniqueIds=${uniqueBatchIds.size}, singlePageCalls=${succeededSinglePages.length}, uniquePages=${uniqueSucceededPages.size}`
    );
  } finally {
    globalThis.fetch = origFetch;
  }

  // 5. Route Pause Status & Frontend Auto-Loop Protection
  console.log('\n5. Failed-Batch Pause Status & Frontend Auto-Loop Protection');
  check(
    'safeFailedBatches > 0 with pendingBatches > 0 returns PAUSED_RETRY (NEVER PAUSED_CONTINUE)',
    resolveResumablePauseStatus({
      isHardQuotaOrBilling: false,
      isTransientRetryable: false,
      failedBatchesCount: 1,
      pendingBatchesCount: 126,
    }) === 'PAUSED_RETRY'
  );
  check(
    'Normal continuation (failedBatchesCount === 0 && pendingBatchesCount > 0) returns PAUSED_CONTINUE',
    resolveResumablePauseStatus({
      isHardQuotaOrBilling: false,
      isTransientRetryable: false,
      failedBatchesCount: 0,
      pendingBatchesCount: 126,
    }) === 'PAUSED_CONTINUE'
  );
  check(
    'Daily quota / billing halt returns PAUSED_QUOTA',
    resolveResumablePauseStatus({
      isHardQuotaOrBilling: true,
      isTransientRetryable: false,
      failedBatchesCount: 0,
      pendingBatchesCount: 126,
    }) === 'PAUSED_QUOTA'
  );

  const checkerSrc = fs.readFileSync(
    path.resolve(__dirname, '../apps/web/src/components/EligibilityChecker.tsx'),
    'utf8'
  );
  check(
    'EligibilityChecker.tsx blocks auto-continuation loop when blocking failed_batches > 0',
    checkerSrc.includes('Number(pausedPayload.failed_batches || 0)') &&
      checkerSrc.includes('blockingFailedBatches > 0') &&
      checkerSrc.includes("pausedPayload.status === 'PAUSED_CONTINUE' && !hasUnresolvedFailedBatches")
  );

  const routeSrc = fs.readFileSync(
    path.resolve(__dirname, '../apps/web/src/app/api/v1/[...path]/route.ts'),
    'utf8'
  );
  check(
    'route.ts wires resolveResumablePauseStatus() and emits failed_batch_details',
    routeSrc.includes('resolveResumablePauseStatus({') &&
      routeSrc.includes('failed_batch_details: failedBatchDetails')
  );

  // 6. Phase D4.4.33 — Performance Optimization & Benchmark Verification (Same 30-Page PDF, 10 Batches)
  console.log('\n6. Phase D4.4.33 — Performance Optimization & Before/After Benchmark (30-Page PDF, 10 Batches)');
  const pdf30 = await buildPagesPdf(30);
  const preloadedDoc30 = await PDFDocument.load(pdf30, { ignoreEncryption: true });
  const batchPlan30 = Array.from({ length: 10 }, (_, idx) => {
    const start = idx * 3 + 1;
    const pages = [start, start + 1, start + 2];
    return {
      batchIndex: idx,
      pageNumbers: pages,
      startPage: start,
      endPage: start + 2,
      overlapPages: [] as number[],
      priority: 'STANDARD' as const,
      batchReason: `Bench batch ${idx + 1}`,
    };
  });

  // Measure BEFORE (old behavior: full triage per 2-batch slice + per-batch PDFDocument.load + unconditional 150ms sleep after every batch)
  const MOCK_GEMINI_LATENCY_MS = 80;
  const MOCK_TARGET_INTERVAL_MS = 150;
  const tBeforeStart = Date.now();
  let beforeInvocations = 0;
  let beforePdfParses = 0;
  for (let i = 0; i < batchPlan30.length; i += 2) {
    beforeInvocations++;
    await triagePdfPages(pdf30);
    beforePdfParses++;
    for (let j = i; j < Math.min(i + 2, batchPlan30.length); j++) {
      await slicePdfPagesPureJs(pdf30, batchPlan30[j].pageNumbers);
      beforePdfParses++;
      await new Promise((r) => setTimeout(r, MOCK_GEMINI_LATENCY_MS));
      await new Promise((r) => setTimeout(r, MOCK_TARGET_INTERVAL_MS)); // Old unconditional sleep
    }
  }
  const beforeMs = Date.now() - tBeforeStart;

  // Measure AFTER (optimized: 5 batches/invocation, preloadedPdfDoc reused, elapsed-time-aware pacing, intermediate triage skipped)
  const benchStore = new InMemoryCheckpointStore();
  let benchSaves = 0;
  const origBenchSave = benchStore.save.bind(benchStore);
  benchStore.save = async (st) => {
    benchSaves++;
    return origBenchSave(st);
  };
  let afterApiCalls = 0;
  let afterInvocations = 0;
  const tAfterStart = Date.now();
  const origFetchBench = globalThis.fetch;
  try {
    globalThis.fetch = (async (_url: string, init: any) => {
      afterApiCalls++;
      const body = JSON.parse(init.body);
      const promptText: string = body?.contents?.[0]?.parts?.[1]?.text || '';
      const m = promptText.match(/\[(\d+(?:,\s*\d+)*)\]/);
      const pages = m ? m[1].split(',').map((x) => Number(x.trim())) : [];
      await new Promise((r) => setTimeout(r, MOCK_GEMINI_LATENCY_MS));
      return makeOkResponse(pages);
    }) as any;

    let finalBenchRes: Awaited<ReturnType<typeof extractResumableMultiBatchDocument>> | null = null;
    while (!finalBenchRes || !finalBenchRes.coverage.isComplete) {
      afterInvocations++;
      const precomputedTriage =
        afterInvocations === 1
          ? await triagePdfPages(pdf30)
          : {
              totalPages: 30,
              documentSha256: finalBenchRes!.checkpointState.documentSha256,
              pages: [],
              pageTextMap: {},
              skippedPagesCount: 0 as const,
              scannedPageNumbers: [],
              criticalPageNumbers: [],
              uncertainPageNumbers: [],
              standardPageNumbers: [],
              adaptiveBatches: batchPlan30,
            };
      finalBenchRes = await extractResumableMultiBatchDocument(pdf30, {
        apiKey: 'AIzaSy_MOCK_KEY',
        developerApiProjectTier: 'FREE',
        filename: 'bench_30p.pdf',
        overrideBatchPlan: batchPlan30,
        precomputedTriage,
        preloadedPdfDoc: preloadedDoc30,
        checkpointStore: benchStore,
        maxBatchesPerInvocation: 5,
        maxInvocationDurationMs: 42_000,
        interBatchDelayMs: MOCK_TARGET_INTERVAL_MS,
        maxRetries: 0,
      });
    }
    const afterMs = Date.now() - tAfterStart;
    const beforePpm = Number(((30 / beforeMs) * 60_000).toFixed(1));
    const afterPpm = Number(((30 / afterMs) * 60_000).toFixed(1));

    check(
      'D4.4.33 Benchmark: Optimized pipeline is measurably faster with 30/30 pages, 0 skipped, 0 duplicate calls, fewer invocations & fewer checkpoint writes',
      afterMs < beforeMs &&
        afterInvocations === 2 &&
        beforeInvocations === 5 &&
        afterApiCalls === 10 &&
        benchSaves === 11 &&
        finalBenchRes.coverage.isComplete === true &&
        finalBenchRes.coverage.terminalPagesCount === 30 &&
        finalBenchRes.extraction.all_clauses.length === 30,
      `before=${beforeMs}ms (${beforePpm} p/m, ${beforeInvocations} inv, ${beforePdfParses} parses) vs after=${afterMs}ms (${afterPpm} p/m, ${afterInvocations} inv, 1 parse, saves=${benchSaves}, apiCalls=${afterApiCalls})`
    );

    // Wall-clock maxInvocationDurationMs guard stops cleanly after 1 batch when budget is tight
    const budgetStore = new InMemoryCheckpointStore();
    let budgetCalls = 0;
    globalThis.fetch = (async (_url: string, init: any) => {
      budgetCalls++;
      const body = JSON.parse(init.body);
      const promptText: string = body?.contents?.[0]?.parts?.[1]?.text || '';
      const m = promptText.match(/\[(\d+(?:,\s*\d+)*)\]/);
      const pages = m ? m[1].split(',').map((x) => Number(x.trim())) : [];
      await new Promise((r) => setTimeout(r, 60));
      return makeOkResponse(pages);
    }) as any;

    const budgetRes = await extractResumableMultiBatchDocument(pdf30, {
      apiKey: 'AIzaSy_MOCK_KEY',
      developerApiProjectTier: 'FREE',
      filename: 'budget_30p.pdf',
      overrideBatchPlan: batchPlan30,
      preloadedPdfDoc: preloadedDoc30,
      checkpointStore: budgetStore,
      maxBatchesPerInvocation: 5,
      maxInvocationDurationMs: 40, // Tight wall-clock budget -> stops cleanly after Batch 1!
      interBatchDelayMs: 0,
      maxRetries: 0,
    });
    check(
      'D4.4.33 Wall-clock guard: stops cleanly after Batch 1 when maxInvocationDurationMs is reached, preserving Batch 1 & leaving Batches 2-10 PENDING',
      budgetCalls === 1 &&
        budgetRes.coverage.completedBatches === 1 &&
        budgetRes.coverage.pendingBatches.length === 9 &&
        budgetRes.coverage.failedBatches.length === 0,
      `calls=${budgetCalls}, completed=${budgetRes.coverage.completedBatches}/10`
    );

    // ── D4.4.34 Safety Audit Tests ───────────────────────────────────────────
    // 1. Pre-loop overhead (invocationStartedAtMs) + headroom guard (minRemainingBudgetForNextBatchMs)
    //    stops before starting Batch 2 under slow Gemini latency, and next invocation resumes cleanly without duplicating Batch 1.
    const headroomStore = new InMemoryCheckpointStore();
    const headroomCalledBatches: number[] = [];
    globalThis.fetch = (async (_url: string, init: any) => {
      const body = JSON.parse(init.body);
      const promptText: string = body?.contents?.[0]?.parts?.[1]?.text || '';
      const m = promptText.match(/\[(\d+(?:,\s*\d+)*)\]/);
      const pages = m ? m[1].split(',').map((x) => Number(x.trim())) : [];
      headroomCalledBatches.push(pages[0] || 0);
      await new Promise((r) => setTimeout(r, 120));
      return makeOkResponse(pages);
    }) as any;

    const inv1Res = await extractResumableMultiBatchDocument(pdf30, {
      apiKey: 'AIzaSy_MOCK_KEY',
      developerApiProjectTier: 'FREE',
      filename: 'headroom_30p.pdf',
      overrideBatchPlan: batchPlan30,
      preloadedPdfDoc: preloadedDoc30,
      checkpointStore: headroomStore,
      maxBatchesPerInvocation: 5,
      invocationStartedAtMs: Date.now() - 200, // simulates 200ms pre-loop Storage download + PDF parse
      maxInvocationDurationMs: 500,
      minRemainingBudgetForNextBatchMs: 200, // after 200ms pre-loop + 120ms Batch 1 = 320ms elapsed (180ms <= 200ms) -> must NOT start Batch 2!
      interBatchDelayMs: 0,
      maxRetries: 0,
    });
    const inv2Res = await extractResumableMultiBatchDocument(pdf30, {
      apiKey: 'AIzaSy_MOCK_KEY',
      developerApiProjectTier: 'FREE',
      filename: 'headroom_30p.pdf',
      overrideBatchPlan: batchPlan30,
      preloadedPdfDoc: preloadedDoc30,
      checkpointStore: headroomStore,
      maxBatchesPerInvocation: 2,
      invocationStartedAtMs: Date.now(),
      maxInvocationDurationMs: 5_000,
      minRemainingBudgetForNextBatchMs: 200,
      interBatchDelayMs: 0,
      maxRetries: 0,
    });
    check(
      'D4.4.34 Headroom + pre-loop clock: stops after Batch 1 when remaining <= headroom, and next invocation resumes at Batch 2 without duplicating Batch 1',
      inv1Res.coverage.completedBatches === 1 &&
        inv1Res.coverage.pendingBatches.length === 9 &&
        inv1Res.coverage.failedBatches.length === 0 &&
        inv2Res.coverage.completedBatches === 3 &&
        headroomCalledBatches.length === 3 &&
        headroomCalledBatches[0] === 1 &&
        headroomCalledBatches[1] === 4 &&
        headroomCalledBatches[2] === 7,
      `calledFirstPages=[${headroomCalledBatches.join(',')}], inv1=${inv1Res.coverage.completedBatches}/10, inv2=${inv2Res.coverage.completedBatches}/10`
    );

    // 2. Malformed preloadedPdfDoc fails closed (never silently slices or corrupts)
    let malformedPreloadErr = '';
    try {
      await extractResumableMultiBatchDocument(pdf30, {
        apiKey: 'AIzaSy_MOCK_KEY',
        developerApiProjectTier: 'FREE',
        filename: 'bad_preload.pdf',
        overrideBatchPlan: batchPlan30,
        preloadedPdfDoc: {} as any,
        checkpointStore: new InMemoryCheckpointStore(),
        maxBatchesPerInvocation: 1,
        interBatchDelayMs: 0,
      });
    } catch (e: any) {
      malformedPreloadErr = String(e?.message || e);
    }
    check(
      'D4.4.34 Preloaded PDF safety: malformed preloadedPdfDoc fails closed with [PDF_PRELOAD_INVALID]',
      malformedPreloadErr.includes('[PDF_PRELOAD_INVALID]'),
      `err=${malformedPreloadErr}`
    );

    // 3. Page-count-mismatched preloadedPdfDoc fails closed (no cross-document leakage)
    const pdf5 = await buildPagesPdf(5);
    const wrongPreloadedDoc = await PDFDocument.load(pdf5, { ignoreEncryption: true });
    let mismatchPreloadErr = '';
    try {
      await extractResumableMultiBatchDocument(pdf30, {
        apiKey: 'AIzaSy_MOCK_KEY',
        developerApiProjectTier: 'FREE',
        filename: 'mismatch_preload.pdf',
        overrideBatchPlan: batchPlan30,
        preloadedPdfDoc: wrongPreloadedDoc,
        checkpointStore: new InMemoryCheckpointStore(),
        maxBatchesPerInvocation: 1,
        interBatchDelayMs: 0,
      });
    } catch (e: any) {
      mismatchPreloadErr = String(e?.message || e);
    }
    check(
      'D4.4.34 Preloaded PDF isolation: mismatched page-count preloadedPdfDoc fails closed with [PDF_PRELOAD_MISMATCH]',
      mismatchPreloadErr.includes('[PDF_PRELOAD_MISMATCH]'),
      `err=${mismatchPreloadErr}`
    );

    // 4. Elapsed-time-aware RPM pacing respects target interval between consecutive batches
    const rpmTimestamps: number[] = [];
    globalThis.fetch = (async (_url: string, init: any) => {
      rpmTimestamps.push(Date.now());
      const body = JSON.parse(init.body);
      const promptText: string = body?.contents?.[0]?.parts?.[1]?.text || '';
      const m = promptText.match(/\[(\d+(?:,\s*\d+)*)\]/);
      const pages = m ? m[1].split(',').map((x) => Number(x.trim())) : [];
      await new Promise((r) => setTimeout(r, 30)); // fast 30ms Gemini latency (< 140ms target interval)
      return makeOkResponse(pages);
    }) as any;
    const rpmStart = Date.now();
    await extractResumableMultiBatchDocument(pdf30, {
      apiKey: 'AIzaSy_MOCK_KEY',
      developerApiProjectTier: 'FREE',
      filename: 'rpm_30p.pdf',
      overrideBatchPlan: batchPlan30,
      preloadedPdfDoc: preloadedDoc30,
      checkpointStore: new InMemoryCheckpointStore(),
      maxBatchesPerInvocation: 2,
      interBatchDelayMs: 400,
      maxRetries: 0,
    });
    const rpmEnd = Date.now();
    const startToStartDeltaMs = rpmTimestamps.length === 2 ? rpmTimestamps[1] - rpmTimestamps[0] : 0;
    const trailingAfterBatch2StartMs = rpmTimestamps.length === 2 ? rpmEnd - rpmTimestamps[1] : 9999;
    check(
      'D4.4.34 RPM pacing: enforces start-to-start interBatchDelayMs (400ms) between Batch 1 & 2 and skips trailing sleep after final batch',
      rpmTimestamps.length === 2 && startToStartDeltaMs >= 380 && trailingAfterBatch2StartMs < 350,
      `startToStart=${startToStartDeltaMs}ms, trailingAfterBatch2Start=${trailingAfterBatch2StartMs}ms`
    );

    // ── Phase D4.4.39 — RECITATION Recovery, Deferred Batches & Page Accounting ──
    console.log('\n7. Phase D4.4.39 — RECITATION Recovery, Deferred Batch Processing & Accurate Page Accounting');
    const pdf8Rec = await buildPagesPdf(8);
    const recPlan8 = [
      { batchIndex: 0, pageNumbers: [1, 2, 3, 4], startPage: 1, endPage: 4, overlapPages: [], priority: 'CRITICAL' as const, batchReason: 'Batch 103 equivalent' },
      { batchIndex: 1, pageNumbers: [5, 6], startPage: 5, endPage: 6, overlapPages: [], priority: 'STANDARD' as const, batchReason: 'Independent Batch 104' },
      { batchIndex: 2, pageNumbers: [7, 8], startPage: 7, endPage: 8, overlapPages: [], priority: 'STANDARD' as const, batchReason: 'Independent Batch 105' },
    ];

    // (A) Multi-page RECITATION bisects [1,2,3,4] -> [1,2] PASS, [3,4] RECITATION -> [3] PASS via paraphrased prompt, [4] PASS via local PDF text fallback
    const recStoreA = new InMemoryCheckpointStore();
    const recPromptsForP3: string[] = [];
    const recSlicesA: string[] = [];
    globalThis.fetch = (async (_url: string, init: any) => {
      const body = JSON.parse(init.body);
      const promptText: string = body?.contents?.[0]?.parts?.[1]?.text || '';
      const m = promptText.match(/\[(\d+(?:,\s*\d+)*)\]/);
      const pages = m ? m[1].split(',').map((x) => Number(x.trim())) : [];
      const key = pages.join(',');
      const isParaphrased = promptText.includes('RECITATION-SAFE MODE');
      recSlicesA.push(`${key}${isParaphrased ? ':PARAPHRASED' : ':STD'}`);
      if (key === '3') recPromptsForP3.push(promptText);
      // Multi-page batches containing page 3 or 4 hit RECITATION
      if ((key === '1,2,3,4' || key === '3,4') && !isParaphrased) {
        return {
          ok: true,
          status: 200,
          headers: new Headers(),
          json: async () => ({ candidates: [{ finishReason: 'RECITATION', content: { parts: [] } }], usageMetadata: {} }),
        };
      }
      // Single page 3: fails standard prompt with RECITATION, succeeds on paraphrased prompt!
      if (key === '3' && !isParaphrased) {
        return {
          ok: true,
          status: 200,
          headers: new Headers(),
          json: async () => ({ candidates: [{ finishReason: 'RECITATION', content: { parts: [] } }], usageMetadata: {} }),
        };
      }
      // Single page 4: fails BOTH standard AND paraphrased prompts with RECITATION -> triggers local PDF text fallback!
      if (key === '4') {
        return {
          ok: true,
          status: 200,
          headers: new Headers(),
          json: async () => ({ candidates: [{ finishReason: 'RECITATION', content: { parts: [] } }], usageMetadata: {} }),
        };
      }
      return makeOkResponse(pages);
    }) as any;

    const recRunA = await extractResumableMultiBatchDocument(pdf8Rec, {
      apiKey: 'AIzaSy_MOCK_KEY',
      developerApiProjectTier: 'FREE',
      filename: 'recitation_8p.pdf',
      overrideBatchPlan: recPlan8,
      checkpointStore: recStoreA,
      maxBatchesPerInvocation: 10,
      interBatchDelayMs: 0,
      maxRetries: 0,
      customLocalTextExtractor: async (_buf, pg) =>
        pg === 4
          ? 'Clause 4.2: Minimum average annual turnover required is Rs. 25 Crore over the last 5 financial years.'
          : null,
    });
    const p3Batch = recRunA.checkpointState.batches.find((b) => b.pageNumbers.length === 1 && b.pageNumbers[0] === 3);
    const p4Batch = recRunA.checkpointState.batches.find((b) => b.pageNumbers.length === 1 && b.pageNumbers[0] === 4);
    check(
      'D4.4.39 RECITATION recovery: multi-page bisects, page 3 recovers via paraphrased prompt (distinct from original), page 4 recovers via local PDF text fallback, all 8/8 pages complete',
      recRunA.coverage.isComplete === true &&
        recRunA.coverage.pagesExtractedSuccessfully === 8 &&
        recRunA.coverage.pagesFailed === 0 &&
        recRunA.coverage.pagesUnresolved === 0 &&
        recPromptsForP3.length === 2 &&
        recPromptsForP3[0] !== recPromptsForP3[1] &&
        p3Batch?.extractionMethod === 'GEMINI_VISION_PARAPHRASED' &&
        p4Batch?.extractionMethod === 'LOCAL_PDF_TEXT' &&
        recRunA.checkpointState.extractedClauses.some((c: any) => c.source_page === 4 && String(c.summary || '').includes('Local PDF text recovery')),
      `slices=[${recSlicesA.join(' -> ')}], p3Method=${p3Batch?.extractionMethod}, p4Method=${p4Batch?.extractionMethod}`
    );

    // (B) Unrecoverable single-page RECITATION (scanned/empty local text) -> DEFERRED_FAILED so Batches 104 & 105 continue,
    //     failed page NEVER counts as extracted, evaluation remains strictly blocked, and explicit retry recovers it without reprocessing completed batches!
    const recStoreB = new InMemoryCheckpointStore();
    let allowP4Recovery = false;
    const calledSlicesB: string[] = [];
    globalThis.fetch = (async (_url: string, init: any) => {
      const body = JSON.parse(init.body);
      const promptText: string = body?.contents?.[0]?.parts?.[1]?.text || '';
      const m = promptText.match(/\[(\d+(?:,\s*\d+)*)\]/);
      const pages = m ? m[1].split(',').map((x) => Number(x.trim())) : [];
      const key = pages.join(',');
      const isParaphrased = promptText.includes('RECITATION-SAFE MODE');
      calledSlicesB.push(`${key}${isParaphrased ? ':P' : ''}`);
      if (!allowP4Recovery && (key === '1,2,3,4' || key === '3,4' || key === '4')) {
        return {
          ok: true,
          status: 200,
          headers: new Headers(),
          json: async () => ({ candidates: [{ finishReason: 'RECITATION', content: { parts: [] } }], usageMetadata: {} }),
        };
      }
      return makeOkResponse(pages);
    }) as any;

    const recRunB1 = await extractResumableMultiBatchDocument(pdf8Rec, {
      apiKey: 'AIzaSy_MOCK_KEY',
      developerApiProjectTier: 'FREE',
      filename: 'recitation_defer_8p.pdf',
      overrideBatchPlan: recPlan8,
      checkpointStore: recStoreB,
      maxBatchesPerInvocation: 10,
      interBatchDelayMs: 0,
      maxRetries: 0,
      customLocalTextExtractor: async () => '', // scanned/empty local text -> must NOT fabricate!
    });

    const trackerB1 = new ProcessingProgressTracker('recitation_defer_8p.pdf');
    trackerB1.hydrateFromCheckpoint(recRunB1.checkpointState);
    const snapB1 = trackerB1.getSnapshot();

    check(
      'D4.4.39 Deferred failure + page accounting: unrecoverable page 4 is DEFERRED_FAILED while independent batches [5,6] & [7,8] complete; failed page NEVER counts as extracted (7/8, NOT 8/8); evaluation stays blocked',
      recRunB1.coverage.isComplete === false &&
        !isExtractionCoverageComplete(recRunB1.coverage, 8) &&
        recRunB1.coverage.pagesExtractedSuccessfully === 7 &&
        recRunB1.coverage.terminalPagesCount === 7 &&
        recRunB1.coverage.pagesFailed === 1 &&
        recRunB1.coverage.pagesPending === 0 &&
        recRunB1.coverage.pagesUnresolved === 1 &&
        recRunB1.coverage.pagesTotal === 8 &&
        (recRunB1.coverage.deferredFailedBatches?.length || 0) === 1 &&
        (recRunB1.coverage.blockingFailedBatches?.length || 0) === 0 &&
        snapB1.pagesProcessed === 7 &&
        snapB1.pagesExtractedSuccessfully === 7 &&
        snapB1.pagesFailed === 1 &&
        snapB1.pagesUnresolved === 1,
      `extracted=${recRunB1.coverage.pagesExtractedSuccessfully}/8, failed=${recRunB1.coverage.pagesFailed}, deferred=${recRunB1.coverage.deferredFailedBatches?.length}, snapProcessed=${snapB1.pagesProcessed}`
    );

    // Pause status check: deferred failure with remaining pending batches -> PAUSED_CONTINUE; with 0 pending -> PAUSED_RETRY (no loop!)
    check(
      'D4.4.39 Pause status with deferred failure: PAUSED_CONTINUE while independent pending batches remain, PAUSED_RETRY once only deferred batch remains',
      resolveResumablePauseStatus({
        isHardQuotaOrBilling: false,
        isTransientRetryable: false,
        failedBatchesCount: 0,
        deferredFailedBatchesCount: 1,
        pendingBatchesCount: 126,
      }) === 'PAUSED_CONTINUE' &&
        resolveResumablePauseStatus({
          isHardQuotaOrBilling: false,
          isTransientRetryable: false,
          failedBatchesCount: 0,
          deferredFailedBatchesCount: 1,
          pendingBatchesCount: 0,
        }) === 'PAUSED_RETRY'
    );

    // Explicit retry of deferred batch recovers ONLY page [4] without reprocessing completed [1,2], [3], [5,6], [7,8]
    const callsBeforeRetry = calledSlicesB.length;
    allowP4Recovery = true;
    const recRunB2 = await extractResumableMultiBatchDocument(pdf8Rec, {
      apiKey: 'AIzaSy_MOCK_KEY',
      developerApiProjectTier: 'FREE',
      filename: 'recitation_defer_8p.pdf',
      overrideBatchPlan: recPlan8,
      checkpointStore: recStoreB,
      maxBatchesPerInvocation: 5,
      interBatchDelayMs: 0,
      maxRetries: 0,
      retryDeferredBatches: true,
    });
    const retryOnlySlices = calledSlicesB.slice(callsBeforeRetry);
    check(
      'D4.4.39 Explicit retry of deferred batch: recovers ONLY page [4] with ZERO reprocessing of completed batches and reaches 8/8 READY_FOR_EVALUATION',
      recRunB2.coverage.isComplete === true &&
        isExtractionCoverageComplete(recRunB2.coverage, 8) &&
        recRunB2.coverage.pagesExtractedSuccessfully === 8 &&
        recRunB2.coverage.pagesFailed === 0 &&
        recRunB2.coverage.pagesUnresolved === 0 &&
        retryOnlySlices.length === 1 &&
        retryOnlySlices[0] === '4',
      `retryOnlySlices=[${retryOnlySlices.join(',')}], complete=${recRunB2.coverage.isComplete}`
    );

    // Route & UI wiring check for unambiguous page-accounting fields
    const routeSrc39 = fs.readFileSync(path.join(process.cwd(), 'apps/web/src/app/api/v1/[...path]/route.ts'), 'utf8');
    const uiSrc39 = fs.readFileSync(path.join(process.cwd(), 'apps/web/src/components/EligibilityChecker.tsx'), 'utf8');
    check(
      'D4.4.39 API & UI page-accounting wiring: route.ts emits all 6 unambiguous page fields and EligibilityChecker.tsx reads pages_extracted_successfully & blocking_failed_batches',
      routeSrc39.includes('pages_extracted_successfully') &&
        routeSrc39.includes('pages_retry_pending') &&
        routeSrc39.includes('pages_failed') &&
        routeSrc39.includes('pages_unresolved') &&
        routeSrc39.includes('pages_total') &&
        routeSrc39.includes('deferred_failed_batches') &&
        uiSrc39.includes('pages_extracted_successfully') &&
        uiSrc39.includes('blocking_failed_batches')
    );

    // ── Phase D4.4.40 — Fast Batch Preparation & Full End-to-End Eligibility Flow ──
    console.log('\n8. Phase D4.4.40 — Fast Batch Preparation, Full Extraction & Financial -> Technical -> Others E2E');

    // (1) 684-page deterministic batch plan audit (0 skipped, 100% coverage, fast synchronous creation)
    const t684Start = performance.now();
    const plan684 = createFastDeterministicBatchPlan({
      totalPages: 684,
      documentSha256: 'a'.repeat(64),
    });
    const plan684Ms = Number((performance.now() - t684Start).toFixed(3));
    const covered684 = new Set<number>();
    let sequentialValid = true;
    for (let i = 0; i < plan684.adaptiveBatches.length; i++) {
      const b = plan684.adaptiveBatches[i];
      if (b.batchIndex !== i) sequentialValid = false;
      for (const p of b.pageNumbers) covered684.add(p);
    }
    check(
      'D4.4.40 684-page fast deterministic batch plan covers 100% of pages 1..684 sequentially with 0 skipped in <500ms',
      plan684.totalPages === 684 &&
        plan684.skippedPagesCount === 0 &&
        covered684.size === 684 &&
        covered684.has(1) &&
        covered684.has(684) &&
        sequentialValid &&
        plan684.adaptiveBatches.length === 228 &&
        plan684Ms < 500,
      `batches=${plan684.adaptiveBatches.length}, covered=${covered684.size}/684, elapsed=${plan684Ms}ms`
    );

    // (1b) Edge-case verification: 1-page, 3-page (< 1 batch), and 5-page (final partial batch)
    const plan1 = createFastDeterministicBatchPlan({ totalPages: 1, documentSha256: '1'.repeat(64) });
    const plan3 = createFastDeterministicBatchPlan({ totalPages: 3, documentSha256: '3'.repeat(64) });
    const plan5 = createFastDeterministicBatchPlan({ totalPages: 5, documentSha256: '5'.repeat(64) });
    check(
      'D4.4.41 Batch planner edge cases: 1-page -> 1 batch [1], 3-page -> 1 batch [1,2,3], 5-page -> 2 batches [1,2,3,4] + [4,5] with overlap [4]',
      plan1.adaptiveBatches.length === 1 &&
        plan1.adaptiveBatches[0].pageNumbers.join(',') === '1' &&
        plan3.adaptiveBatches.length === 1 &&
        plan3.adaptiveBatches[0].pageNumbers.join(',') === '1,2,3' &&
        plan5.adaptiveBatches.length === 2 &&
        plan5.adaptiveBatches[0].pageNumbers.join(',') === '1,2,3,4' &&
        plan5.adaptiveBatches[1].pageNumbers.join(',') === '4,5' &&
        plan5.adaptiveBatches[1].overlapPages.join(',') === '4',
      `1p=${plan1.adaptiveBatches.length}, 3p=${plan3.adaptiveBatches.length}, 5p=${plan5.adaptiveBatches.length}`
    );

    // (2) Before vs After batch preparation benchmark on 30-page PDF
    const tFullTriageStart = performance.now();
    await triagePdfPages(pdf30);
    const fullTriageMs = Number((performance.now() - tFullTriageStart).toFixed(2));
    const tFastPlanStart = performance.now();
    const fastPlan30 = createFastDeterministicBatchPlan({
      totalPages: preloadedDoc30.getPageCount(),
      documentSha256: 'b'.repeat(64),
    });
    const fastPlanMs = Number((performance.now() - tFastPlanStart).toFixed(3));
    check(
      'D4.4.40 Batch prep benchmark (30-page PDF): fast deterministic plan is dramatically faster than full PDFDocument.load + unpdf triage',
      fastPlanMs < fullTriageMs && fastPlan30.adaptiveBatches.length === 10,
      `before(fullTriage)=${fullTriageMs}ms vs after(fastDeterministic)=${fastPlanMs}ms, batches=${fastPlan30.adaptiveBatches.length}`
    );

    // (3) Complete End-to-End Pipeline Flow (Upload -> Fast Batch Plan -> Partial Pause -> Final Complete -> Financial -> Technical -> Others)
    const e2eDoc = await PDFDocument.create();
    const e2ePageContents = [
      'Page 1 Financial Eligibility: Minimum average annual turnover Rs. 25 Cr in last 5 FYs. Positive Net Worth required.',
      'Page 2 Financial Solvency & Table: Bank solvency certificate minimum Rs. 5 Cr required. Table T-1 Financial Summary.',
      'Page 3 Technical Experience: Executed similar water supply pipeline work of at least 50 km with completion certificate.',
      'Page 4 Technical O&M & Equipment: Minimum 3 years O&M experience and key personnel / machinery required.',
      'Page 5 Others & Statutory: Valid Class AA contractor registration, GST, PAN, and non-blacklisting declaration required.',
      'Page 6 JV Rule & Annexure-A: Joint Venture permitted with Lead Partner minimum 51% share.',
      'Page 7 Corrigendum-1: Clause 1.1 annual turnover threshold revised from Rs. 25 Cr to Rs. 20 Cr.',
      '', // Page 8: Scanned / image-only page (empty text layer)
    ];
    for (const txt of e2ePageContents) {
      const pg = e2eDoc.addPage([595, 842]);
      if (txt) pg.drawText(txt, { x: 30, y: 780, size: 10 });
    }
    const e2ePdfBuf = Buffer.from(await e2eDoc.save());
    const e2eLoadedDoc = await PDFDocument.load(e2ePdfBuf, { ignoreEncryption: true });
    const e2eStore = new InMemoryCheckpointStore();
    const e2eExecutedBatches: number[] = [];

    const e2eMockExecutor = async (_sliceBuf: Buffer, range: any, pageNumbers: number[]) => {
      e2eExecutedBatches.push(range.batchIndex);
      const clauses: any[] = [];
      const tables: any[] = [];
      for (const p of pageNumbers) {
        if (p === 1) {
          clauses.push({
            criterion_type: 'FINANCIAL',
            clause_number: '1.1',
            source_page: 1,
            verbatim_quote: 'Minimum average annual turnover Rs. 25 Cr in last 5 FYs.',
            summary: 'Average annual turnover minimum Rs. 25 Cr',
            materiality: 'MANDATORY',
            parameter_key: 'ANNUAL_TURNOVER',
            extracted_numeric_value: 25,
            extracted_unit: 'Cr',
            confidence: 0.98,
          });
        } else if (p === 2) {
          tables.push({
            table_identifier: 'T-1',
            start_page: 2,
            end_page: 2,
            category: 'FINANCIAL',
            title: 'Financial Summary',
            headers: ['Metric', 'Requirement'],
            rows: [{ row_index: 1, source_page: 2, is_header_row: false, is_subtotal_or_total_row: false, cells: [{ value: 'Solvency', col_span: 1, row_span: 1, is_empty_structural: false, uncertainty_flag: 'NONE', source_page: 2 }, { value: 'Rs. 5 Cr', col_span: 1, row_span: 1, is_empty_structural: false, uncertainty_flag: 'NONE', source_page: 2 }] }],
            footnotes: [],
            is_multi_page: false,
            reconstruction_confidence: 0.95,
          });
        } else if (p === 3) {
          clauses.push({
            criterion_type: 'TECHNICAL',
            clause_number: '2.1',
            source_page: 3,
            verbatim_quote: 'Executed similar water supply pipeline work of at least 50 km with completion certificate.',
            summary: 'Similar water supply pipeline work >= 50 km',
            materiality: 'MANDATORY',
            parameter_key: 'SIMILAR_WORK_LENGTH_KM',
            extracted_numeric_value: 50,
            extracted_unit: 'km',
            confidence: 0.96,
          });
        } else if (p === 5) {
          clauses.push({
            criterion_type: 'OTHERS',
            clause_number: '3.1',
            source_page: 5,
            verbatim_quote: 'Valid Class AA contractor registration, GST, PAN, and non-blacklisting declaration required.',
            summary: 'Class AA registration, GST, PAN, and non-blacklisting declaration',
            materiality: 'MANDATORY',
            parameter_key: 'CONTRACTOR_REGISTRATION',
            extracted_numeric_value: null,
            extracted_unit: null,
            confidence: 0.95,
          });
        } else if (p === 7) {
          clauses.push({
            criterion_type: 'FINANCIAL',
            clause_number: 'Corrigendum-1 (1.1)',
            source_page: 7,
            verbatim_quote: 'Clause 1.1 annual turnover threshold revised from Rs. 25 Cr to Rs. 20 Cr.',
            summary: 'Corrigendum revised annual turnover threshold to Rs. 20 Cr',
            materiality: 'MANDATORY',
            parameter_key: 'ANNUAL_TURNOVER',
            extracted_numeric_value: 20,
            extracted_unit: 'Cr',
            confidence: 0.99,
          });
        }
      }
      return {
        rawJson: {
          pages_processed: pageNumbers.map((p) => ({
            page_number: p,
            is_scanned_or_degraded: false,
            detected_category: p <= 2 || p === 7 ? 'FINANCIAL' : p <= 4 ? 'TECHNICAL' : 'OTHERS',
            has_tables: p === 2,
            has_qualification_criteria: [1, 3, 5, 7].includes(p),
          })),
          structural_anchors: [],
          structured_tables: tables,
          extracted_clauses: clauses,
        },
        finishReason: 'STOP',
        modelUsed: 'gemini-3.1-flash-lite',
        promptTokens: 500,
        outputTokens: 200,
      };
    };

    const e2eFastPlan = createFastDeterministicBatchPlan({
      totalPages: 8,
      documentSha256: require('crypto').createHash('sha256').update(e2ePdfBuf).digest('hex'),
      batchSize: 4,
      overlapPages: 1,
    });

    // Invocation 1: Partial slice (1 batch) -> MUST defer evaluation (Stages 5-9 blocked)
    const e2eInv1 = await runVisionEligibilityPipeline(e2ePdfBuf, {
      tenderTitle: 'D4.4.40 E2E Synthetic Tender',
      filename: 'e2e_8p.pdf',
      developerApiProjectTier: 'FREE',
      enableLiveGeminiSemanticCheck: false,
      checkpointStore: e2eStore,
      preloadedPdfDoc: e2eLoadedDoc,
      precomputedTriage: e2eFastPlan,
      maxBatchesPerInvocation: 1,
      interBatchDelayMs: 0,
      customBatchExecutor: e2eMockExecutor,
    });

    // Invocation 2: Final slice (full triage with preloadedPdfDoc reuse) -> completes 8/8 and produces Financial -> Technical -> Others report!
    const e2eInv2 = await runVisionEligibilityPipeline(e2ePdfBuf, {
      tenderTitle: 'D4.4.40 E2E Synthetic Tender',
      filename: 'e2e_8p.pdf',
      developerApiProjectTier: 'FREE',
      enableLiveGeminiSemanticCheck: false,
      checkpointStore: e2eStore,
      preloadedPdfDoc: e2eLoadedDoc,
      maxBatchesPerInvocation: 5,
      interBatchDelayMs: 0,
      customBatchExecutor: e2eMockExecutor,
    });

    const sectionOrder = Object.keys(e2eInv2.evaluationReport.sections);
    const uniqueExecuted = new Set(e2eExecutedBatches);
    check(
      'D4.4.40 E2E Flow: Invocation 1 defers assessment on partial extraction; Invocation 2 resumes with 0 duplicate batches, reaches 8/8 complete, and produces Financial -> Technical -> Others report',
      e2eInv1.evaluationDeferred === true &&
        e2eInv1.evaluationReport.overallVerdict === 'INCOMPLETE_EXTRACTION' &&
        e2eInv2.evaluationDeferred === false &&
        e2eInv2.extractionResult.coverage.isComplete === true &&
        e2eInv2.extractionResult.coverage.pagesExtractedSuccessfully === 8 &&
        uniqueExecuted.size === e2eExecutedBatches.length &&
        sectionOrder.join(' -> ') === 'Financial -> Technical -> Others' &&
        e2eInv2.evaluationReport.sections.Financial.length >= 1 &&
        e2eInv2.evaluationReport.sections.Technical.length >= 1 &&
        e2eInv2.evaluationReport.sections.Others.length >= 1 &&
        e2eInv2.conflictReport.corrigendumOverrides.length >= 1,
      `inv1Deferred=${e2eInv1.evaluationDeferred}, inv2Verdict=${e2eInv2.evaluationReport.overallVerdict}, order=${sectionOrder.join(' -> ')}, batches=[${e2eExecutedBatches.join(',')}], fin=${e2eInv2.evaluationReport.sections.Financial.length}, tech=${e2eInv2.evaluationReport.sections.Technical.length}, others=${e2eInv2.evaluationReport.sections.Others.length}, corrigenda=${e2eInv2.conflictReport.corrigendumOverrides.length}`
    );
  } finally {
    globalThis.fetch = origFetchBench;
  }

  console.log(`\n=== PHASE D4.4.30 SUMMARY: ${passed} passed, ${failed} failed ===`);
  if (failed > 0) process.exit(1);
}

main().catch((err) => {
  console.error('[FATAL]', err);
  process.exit(1);
});
