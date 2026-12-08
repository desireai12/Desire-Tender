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
} from '../apps/web/src/lib/new-eligibility/pdfPageTriage';
import {
  InMemoryCheckpointStore,
} from '../apps/web/src/lib/new-eligibility/extractionCheckpoint';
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

  const safetyBlock3 = classifyEmptyGeminiCandidate({ candidates: [{ finishReason: 'RECITATION', content: { parts: [] } }] }, 'gemini-3.1-flash-lite', 102, [307, 308, 309, 310]);
  check('finishReason=RECITATION is classified as SAFETY_OR_POLICY_BLOCK (shouldBisect=false)', safetyBlock3.kind === 'SAFETY_OR_POLICY_BLOCK' && !safetyBlock3.shouldBisect);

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
    'EligibilityChecker.tsx blocks auto-continuation loop when failed_batches > 0',
    checkerSrc.includes('Number(pausedPayload.failed_batches || 0) > 0') &&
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
      interBatchDelayMs: 140,
      maxRetries: 0,
    });
    const rpmTotalMs = Date.now() - rpmStart;
    const startToStartDeltaMs = rpmTimestamps.length === 2 ? rpmTimestamps[1] - rpmTimestamps[0] : 0;
    check(
      'D4.4.34 RPM pacing: enforces start-to-start interBatchDelayMs (140ms) between Batch 1 & 2 and skips trailing sleep after final batch',
      rpmTimestamps.length === 2 && startToStartDeltaMs >= 130 && rpmTotalMs < 320,
      `startToStart=${startToStartDeltaMs}ms, total=${rpmTotalMs}ms`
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
