/**
 * Phase D4.3 — Gemini 429 / Overload Handling, Durable Retry & Truthful Progress Test Suite
 *
 * NOTE: All Gemini API calls in this suite use deterministic MOCK responses (0 live API calls, $0 cost).
 * Does NOT claim live 684-page Gemini processing.
 */

import { PDFDocument } from 'pdf-lib';
import {
  classifyGeminiQuotaError,
  parseGeminiRetryAfterMs,
  computeBackoffWithJitterMs,
} from '../apps/web/src/lib/new-eligibility/billingSafeguards';
import {
  InMemoryCheckpointStore,
  evaluateCheckpointCoverage,
} from '../apps/web/src/lib/new-eligibility/extractionCheckpoint';
import { runVisionEligibilityPipeline } from '../apps/web/src/lib/new-eligibility/visionEligibilityPipeline';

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
    const page = doc.addPage([595, 842]);
    const text =
      i === 1
        ? 'Minimum average annual turnover of Rs. 15 Cr.'
        : i === 5
          ? 'Completed similar water supply work of Rs. 10 Cr.'
          : `Synthetic Tender Page ${i + 1}`;
    page.drawText(text, { x: 40, y: 780, size: 12 });
  }
  return Buffer.from(await doc.save());
}

async function main() {
  console.log('=== PHASE D4.3 — GEMINI 429, DURABLE RETRY & TRUTHFUL PROGRESS TESTS [MOCK GEMINI] ===\n');

  // 1. Error Classification Matrix
  console.log('1. Granular Gemini Error Classification & Retry-After / Backoff');
  const overload = classifyGeminiQuotaError(
    503,
    'This model is currently experiencing high demand. Spikes in demand are usually temporary. Please try again later.'
  );
  check('High-demand spike classified as MODEL_OVERLOADED (retryable, PAUSED_RETRY)', overload.kind === 'MODEL_OVERLOADED' && overload.retryable && overload.recommendedPauseStatus === 'PAUSED_RETRY');

  const overload429 = classifyGeminiQuotaError(
    429,
    'This model is currently experiencing high demand. Spikes in demand are usually temporary.'
  );
  check('HTTP 429 with high-demand text classified as MODEL_OVERLOADED (PAUSED_RETRY)', overload429.kind === 'MODEL_OVERLOADED' && overload429.recommendedPauseStatus === 'PAUSED_RETRY');

  const rpm = classifyGeminiQuotaError(429, 'Quota exceeded for metric RequestsPerMinute (RPM)');
  check('RPM limit classified as RPM_RATE_LIMIT (retryable, PAUSED_RETRY)', rpm.kind === 'RPM_RATE_LIMIT' && rpm.retryable && rpm.recommendedPauseStatus === 'PAUSED_RETRY');

  const tpm = classifyGeminiQuotaError(429, 'Quota exceeded for metric TokensPerMinute (TPM)');
  check('TPM limit classified as TPM_RATE_LIMIT (retryable, PAUSED_RETRY)', tpm.kind === 'TPM_RATE_LIMIT' && tpm.retryable && tpm.recommendedPauseStatus === 'PAUSED_RETRY');

  const rpd = classifyGeminiQuotaError(429, 'Quota exceeded for metric RequestsPerDay (RPD)');
  check('Daily RPD exhaustion classified as HARD_QUOTA_EXHAUSTED (non-retryable, PAUSED_QUOTA)', rpd.kind === 'HARD_QUOTA_EXHAUSTED' && !rpd.retryable && rpd.recommendedPauseStatus === 'PAUSED_QUOTA');

  const authErr = classifyGeminiQuotaError(403, 'API key not valid / permission denied');
  check('Auth/permission error classified as AUTH_OR_PERMISSION_ERROR (non-retryable, FAILED)', authErr.kind === 'AUTH_OR_PERMISSION_ERROR' && !authErr.retryable && authErr.recommendedPauseStatus === 'FAILED');

  // Retry-After & Backoff with jitter
  check('parseGeminiRetryAfterMs parses numeric Retry-After header', parseGeminiRetryAfterMs('12') === 12000);
  check('parseGeminiRetryAfterMs parses Google error.details[].retryDelay', parseGeminiRetryAfterMs(null, { error: { details: [{ retryDelay: '8.5s' }] } }) === 8500);
  const b1 = computeBackoffWithJitterMs(1, { baseMs: 2500, maxMs: 15000, jitterMs: 500 });
  const b2 = computeBackoffWithJitterMs(2, { baseMs: 2500, maxMs: 15000, jitterMs: 500 });
  const bRetry = computeBackoffWithJitterMs(1, { baseMs: 2500, maxMs: 15000, retryAfterMs: 9000, jitterMs: 500 });
  check('Exponential backoff grows with attempt + jitter', b1 >= 2500 && b1 <= 3000 && b2 >= 5000 && b2 <= 5500, `b1=${b1}ms, b2=${b2}ms`);
  check('Backoff honors larger Retry-After delay', bRetry >= 9000 && bRetry <= 15000, `bRetry=${bRetry}ms`);

  // 2. Primary + Fallback Unavailable on Batch 1 -> RETRY_PENDING + Truthful Progress (NEVER 56%!)
  console.log('\n2. Zero-Page Overload Pause -> RETRY_PENDING & Truthful Progress (Never 56%)');
  const pdf8 = await buildPagesPdf(8);
  const batchPlan = [
    { batchIndex: 0, pageNumbers: [1, 2, 3, 4], startPage: 1, endPage: 4, overlapPages: [], priority: 'CRITICAL' as const, reason: 'Batch 1' },
    { batchIndex: 1, pageNumbers: [5, 6, 7, 8], startPage: 5, endPage: 8, overlapPages: [], priority: 'STANDARD' as const, reason: 'Batch 2' },
  ];
  const checkpointStore = new InMemoryCheckpointStore();
  const origFetch = globalThis.fetch;

  const makePayload = (batchIdx: number) => ({
    pages_processed: batchPlan[batchIdx].pageNumbers.map((p) => ({
      page_number: p,
      is_scanned_or_degraded: false,
      detected_category: batchIdx === 0 ? 'FINANCIAL' : 'TECHNICAL',
      has_tables: false,
      has_qualification_criteria: true,
    })),
    structural_anchors:
      batchIdx === 0
        ? [{ anchor_type: 'QUALIFICATION_CRITERIA', anchor_name: 'Eligibility', page_number: 2, confidence: 0.98 }]
        : [],
    structured_tables: [],
    extracted_clauses: [
      batchIdx === 0
        ? { criterion_type: 'FINANCIAL', taxonomy_group: 'FINANCIAL', clause_number: '2.1', source_page: 2, summary: 'Turnover Rs. 15 Cr', verbatim_quote: 'Minimum average annual turnover of Rs. 15 Cr.', parameter_key: 'ANNUAL_TURNOVER_CR', extracted_numeric_value: 15, extracted_unit: 'Cr', confidence: 0.98, materiality: 'MANDATORY' }
        : { criterion_type: 'TECHNICAL', taxonomy_group: 'TECHNICAL', clause_number: '3.1', source_page: 6, summary: 'Similar work Rs. 10 Cr', verbatim_quote: 'Completed similar water supply work of Rs. 10 Cr.', parameter_key: 'SIMILAR_WORK_VALUE_CR', extracted_numeric_value: 10, extracted_unit: 'Cr', confidence: 0.97, materiality: 'MANDATORY' },
    ],
  });

  try {
    // Simulate both primary & fallback returning 429/503 high demand with Retry-After: 30 (causes immediate clean pause)
    globalThis.fetch = (async () => ({
      ok: false,
      status: 503,
      headers: { get: (k: string) => (k.toLowerCase() === 'retry-after' ? '30' : null) },
      json: async () => ({
        error: { message: 'This model is currently experiencing high demand. Spikes in demand are usually temporary.' },
      }),
      text: async () => 'This model is currently experiencing high demand.',
    })) as any;

    const overloadRun = await runVisionEligibilityPipeline(pdf8, {
      tenderTitle: 'Synthetic 8-Page Overload Test',
      filename: 'synthetic_8p_overload.pdf',
      geminiApiKey: 'AIzaSy_MOCK_KEY',
      developerApiProjectTier: 'FREE',
      enableLiveGeminiSemanticCheck: false,
      interBatchDelayMs: 0,
      maxRetries: 0,
      overrideBatchPlan: batchPlan,
      checkpointStore,
      maxBatchesPerInvocation: 2,
    });

    const cpAfterOverload = overloadRun.extractionResult.checkpointState;
    const covAfterOverload = evaluateCheckpointCoverage(cpAfterOverload);
    const progAfterOverload = overloadRun.processingProgress;

    check('Batch 0 marked RETRY_PENDING (NOT permanently FAILED)', cpAfterOverload.batches[0].status === 'RETRY_PENDING' && covAfterOverload.failedBatches.length === 0);
    check('Pages 1-4 marked PROCESSING_RETRY (NOT permanently FAILED)', [1, 2, 3, 4].every((p) => cpAfterOverload.pageDispositions[p] === 'PROCESSING_RETRY') && covAfterOverload.failedOrUnreadablePages.length === 0);
    check('Zero processed pages -> documentReadingPercent === 0% and overallAssessmentPercent <= 16% (NEVER 56%)', progAfterOverload.pagesProcessed === 0 && progAfterOverload.documentReadingPercent === 0 && progAfterOverload.overallAssessmentPercent <= 16, `overallAssessmentPercent=${progAfterOverload.overallAssessmentPercent}%`);

    const downstreamStages = ['TABLE_RECONSTRUCTION', 'CRITERIA_EXTRACTION', 'COMPANY_EVIDENCE_RETRIEVAL', 'AI_ELIGIBILITY_VERIFICATION', 'FINAL_REPORT_GENERATION'];
    const allDownstreamPending = downstreamStages.every((key) => progAfterOverload.stages.find((s) => s.key === key)?.status === 'PENDING');
    check('Stages 5-9 remain PENDING when zero content was extracted (no fake COMPLETED)', allDownstreamPending);
    check('Final verdict stays INCOMPLETE EXTRACTION (never ELIGIBLE/INELIGIBLE)', overloadRun.completenessReport.overallVerdict !== 'ELIGIBLE' && overloadRun.completenessReport.overallVerdict !== 'INELIGIBLE' && progAfterOverload.overallStatus !== 'COMPLETED');

    // 3. Resume after temporary overload -> Batch 0 succeeds, Batch 1 hits daily RPD quota -> PAUSED_QUOTA
    console.log('\n3. Resume After Overload -> Batch 0 Succeeds, Batch 1 Hits RPD -> Resume Completes Zero-Duplicate');
    const executedBatches: number[] = [];
    let callIdx = 0;
    globalThis.fetch = (async () => {
      callIdx++;
      if (callIdx === 1) {
        executedBatches.push(0);
        const p = makePayload(0);
        return {
          ok: true,
          status: 200,
          headers: { get: () => null },
          json: async () => ({
            candidates: [{ content: { parts: [{ text: JSON.stringify(p) }] }, finishReason: 'STOP' }],
            usageMetadata: { promptTokenCount: 1000, candidatesTokenCount: 250, totalTokenCount: 1250 },
          }),
          text: async () => JSON.stringify(p),
        } as any;
      }
      // Call 2 (Batch 1) hits daily RPD exhaustion
      return {
        ok: false,
        status: 429,
        headers: { get: () => null },
        json: async () => ({ error: { message: 'Quota exceeded for metric RequestsPerDay (RPD)' } }),
        text: async () => 'Quota exceeded for metric RequestsPerDay (RPD)',
      } as any;
    }) as any;

    const rpdRun = await runVisionEligibilityPipeline(pdf8, {
      tenderTitle: 'Synthetic 8-Page Overload Test',
      filename: 'synthetic_8p_overload.pdf',
      geminiApiKey: 'AIzaSy_MOCK_KEY',
      developerApiProjectTier: 'FREE',
      enableLiveGeminiSemanticCheck: false,
      interBatchDelayMs: 0,
      maxRetries: 0,
      overrideBatchPlan: batchPlan,
      checkpointStore,
      maxBatchesPerInvocation: 2,
    });
    check('After resume, Batch 0 COMPLETED (4/8 pages) and Batch 1 paused as RETRY_PENDING on RPD', rpdRun.extractionResult.checkpointState.batches[0].status === 'COMPLETED' && rpdRun.extractionResult.checkpointState.batches[1].status === 'RETRY_PENDING' && rpdRun.processingProgress.pagesProcessed === 4);

    // 4. Resume after daily quota resets -> ONLY Batch 1 executes (zero duplicate Batch 0!)
    globalThis.fetch = (async () => {
      executedBatches.push(1);
      const p = makePayload(1);
      return {
        ok: true,
        status: 200,
        headers: { get: () => null },
        json: async () => ({
          candidates: [{ content: { parts: [{ text: JSON.stringify(p) }] }, finishReason: 'STOP' }],
          usageMetadata: { promptTokenCount: 1000, candidatesTokenCount: 250, totalTokenCount: 1250 },
        }),
        text: async () => JSON.stringify(p),
      } as any;
    }) as any;

    const finalRun = await runVisionEligibilityPipeline(pdf8, {
      tenderTitle: 'Synthetic 8-Page Overload Test',
      filename: 'synthetic_8p_overload.pdf',
      geminiApiKey: 'AIzaSy_MOCK_KEY',
      developerApiProjectTier: 'FREE',
      enableLiveGeminiSemanticCheck: false,
      interBatchDelayMs: 0,
      maxRetries: 0,
      overrideBatchPlan: batchPlan,
      checkpointStore,
      maxBatchesPerInvocation: 2,
      pageTexts: [
        { pageNumber: 2, text: 'Minimum average annual turnover of Rs. 15 Cr.' },
        { pageNumber: 6, text: 'Completed similar water supply work of Rs. 10 Cr.' },
      ],
    });

    check(
      'Final resume completes 8/8 pages across all 9 stages with ZERO duplicate Batch 0 execution',
      finalRun.extractionResult.coverage.isComplete &&
        finalRun.processingProgress.pagesProcessed === 8 &&
        finalRun.processingProgress.overallStatus === 'COMPLETED' &&
        executedBatches.join(',') === '0,1',
      `cov=${finalRun.extractionResult.coverage.isComplete}, comp=${finalRun.completenessReport.isComplete}, pages=${finalRun.processingProgress.pagesProcessed}, status=${finalRun.processingProgress.overallStatus}, executedBatches=[${executedBatches.join(',')}]`
    );
  } finally {
    globalThis.fetch = origFetch;
  }

  console.log(`\n=== PHASE D4.3 SUMMARY: ${passed} passed, ${failed} failed ===`);
  if (failed > 0) process.exit(1);
}

main().catch((err) => {
  console.error('[FATAL]', err);
  process.exit(1);
});
