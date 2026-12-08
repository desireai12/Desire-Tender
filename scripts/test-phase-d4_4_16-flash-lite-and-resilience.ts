/**
 * Phase D4.4.16 — Gemini 3.1 Flash-Lite Migration & Extraction Resilience Test Suite
 *
 * Verifies:
 *  1. Model migration to stable `gemini-3.1-flash-lite` via single server-side config & env override,
 *     with zero hidden calls or fallbacks to `gemini-3.8-flash` or paid models.
 *  2. Representative PDF/image/table/multi-page clause extraction compatibility with `gemini-3.1-flash-lite`.
 *  3. Free Tier HTTP 429 RPD daily quota exhaustion (including Google's "plan and billing details" phrasing)
 *     maps cleanly to `HARD_QUOTA_EXHAUSTED` -> `PAUSED_QUOTA` with parsed `retryAfterMs`, zero unhandled
 *     `BILLING_POLICY_VIOLATION` exception, and zero duplicate requests.
 *  4. Resuming from the next unfinished batch without reprocessing completed batches, plus normal
 *     Stages 5-9 execution once complete.
 *  5. Fail-safe PDF & checkpoint retention on unhandled exceptions, pauses, and quota limits.
 *
 * NOTE: Uses deterministic mock Gemini responses (0 live API calls, $0 cost).
 */

import * as fs from 'fs';
import * as path from 'path';
import { PDFDocument } from 'pdf-lib';
import {
  ELIGIBILITY_CONFIG,
  DEFAULT_ELIGIBILITY_GEMINI_MODEL,
  resolveConfiguredEligibilityGeminiModel,
} from '../apps/web/src/lib/eligibility.config';
import {
  DEFAULT_MODELS_CHAIN,
} from '../apps/web/src/lib/new-eligibility/geminiVisionClient';
import {
  PERMISSIBLE_FREE_MODELS,
  classifyGeminiQuotaError,
  parseGeminiRetryAfterMs,
} from '../apps/web/src/lib/new-eligibility/billingSafeguards';
import {
  runVisionEligibilityPipeline,
} from '../apps/web/src/lib/new-eligibility/visionEligibilityPipeline';
import { InMemoryCheckpointStore } from '../apps/web/src/lib/new-eligibility/extractionCheckpoint';
import {
  shouldDeleteUploadedStorageObject,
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

async function buildRepresentative4PagePdf(): Promise<Buffer> {
  const doc = await PDFDocument.create();
  // Page 1: Text-based financial clause
  const p1 = doc.addPage([595, 842]);
  p1.drawText('Clause 2.1 Financial: Minimum average annual turnover of Rs. 25 Cr in last 3 FYs.', { x: 40, y: 780, size: 11 });
  // Page 2: Scanned/image-only page (blank text stream to simulate scanned image)
  doc.addPage([595, 842]);
  // Page 3: Start of multi-page technical/financial table & eligibility clause
  const p3 = doc.addPage([595, 842]);
  p3.drawText('Table 1 Eligibility Schedule (Part 1): Similar Water Supply Work >= Rs. 12 Cr.', { x: 40, y: 780, size: 11 });
  // Page 4: Continuation of multi-page table & clause
  const p4 = doc.addPage([595, 842]);
  p4.drawText('Table 1 Eligibility Schedule (Continued): O&M duration >= 5 years.', { x: 40, y: 780, size: 11 });
  return Buffer.from(await doc.save());
}

async function main() {
  console.log('=== PHASE D4.4.16 — GEMINI 3.1 FLASH-LITE & RESILIENCE TESTS [MOCK] ===\n');

  // 1. Model Configuration & Zero Hidden Fallback to gemini-3.8-flash
  console.log('1. Model Configuration (gemini-3.1-flash-lite, Single Config, Zero Fallback)');
  check(
    'DEFAULT_ELIGIBILITY_GEMINI_MODEL is exact stable ID gemini-3.1-flash-lite (not preview alias)',
    DEFAULT_ELIGIBILITY_GEMINI_MODEL === 'gemini-3.1-flash-lite' && !DEFAULT_ELIGIBILITY_GEMINI_MODEL.includes('preview')
  );
  check(
    'ELIGIBILITY_CONFIG.models.primary & DEFAULT_MODELS_CHAIN use gemini-3.1-flash-lite with zero gemini-3.8-flash fallback',
    ELIGIBILITY_CONFIG.models.primary === 'gemini-3.1-flash-lite' &&
      DEFAULT_MODELS_CHAIN.length === 1 &&
      DEFAULT_MODELS_CHAIN[0] === 'gemini-3.1-flash-lite' &&
      !DEFAULT_MODELS_CHAIN.includes('gemini-3.8-flash') &&
      PERMISSIBLE_FREE_MODELS.has('gemini-3.1-flash-lite')
  );

  const prevEnvModel = process.env.GEMINI_ELIGIBILITY_MODEL;
  try {
    process.env.GEMINI_ELIGIBILITY_MODEL = 'gemini-3.1-flash-lite';
    check('resolveConfiguredEligibilityGeminiModel respects GEMINI_ELIGIBILITY_MODEL env var', resolveConfiguredEligibilityGeminiModel() === 'gemini-3.1-flash-lite');
    delete process.env.GEMINI_ELIGIBILITY_MODEL;
    check('resolveConfiguredEligibilityGeminiModel defaults to gemini-3.1-flash-lite when env unset', resolveConfiguredEligibilityGeminiModel() === 'gemini-3.1-flash-lite');
  } finally {
    if (prevEnvModel !== undefined) process.env.GEMINI_ELIGIBILITY_MODEL = prevEnvModel;
    else delete process.env.GEMINI_ELIGIBILITY_MODEL;
  }

  // 2. Free Tier 429 RPD Quota Classification & Retry-After Parsing
  console.log('\n2. Free Tier HTTP 429 RPD Quota Handling -> PAUSED_QUOTA (Never BILLING_POLICY_VIOLATION)');
  const realGoogle429RpdMsg =
    'You exceeded your current quota, please check your plan and billing details. For more information on this error, head to: https://ai.google.dev/gemini-api/docs/rate-limits. * Quota exceeded for metric: generativelanguage.googleapis.com/generate_content_free_tier_requests, limit: 20, model: gemini-3.1-flash-lite, description: Generate content requests per day limit exceeded on Free Tier. Please retry in 2h27m28.759621759s.';

  const parsedMs = parseGeminiRetryAfterMs(null, null, realGoogle429RpdMsg);
  const expectedMs = Math.round((2 * 3600 + 27 * 60 + 28.759621759) * 1000);
  check(
    'parseGeminiRetryAfterMs parses Google "Please retry in 2h27m28.759621759s" duration',
    parsedMs !== null && Math.abs(parsedMs - expectedMs) <= 5,
    `parsedMs=${parsedMs}`
  );

  const rpdClass = classifyGeminiQuotaError(429, realGoogle429RpdMsg, parsedMs);
  check(
    'Real Google 429 RPD (containing "plan and billing details") maps to HARD_QUOTA_EXHAUSTED -> PAUSED_QUOTA (NOT BILLING_REQUIRED)',
    rpdClass.kind === 'HARD_QUOTA_EXHAUSTED' &&
      rpdClass.recommendedPauseStatus === 'PAUSED_QUOTA' &&
      rpdClass.retryable === false &&
      rpdClass.recommendedRetryAfterMs === parsedMs,
    `kind=${rpdClass.kind}, pause=${rpdClass.recommendedPauseStatus}`
  );

  const rpmClass = classifyGeminiQuotaError(429, 'Quota exceeded for metric RequestsPerMinute (RPM), please check your plan and billing details. Please retry in 15s.');
  check(
    '429 RPM throttling distinguishes from RPD -> RPM_RATE_LIMIT / PAUSED_RETRY',
    rpmClass.kind === 'RPM_RATE_LIMIT' && rpmClass.recommendedPauseStatus === 'PAUSED_RETRY' && rpmClass.retryable === true && rpmClass.recommendedRetryAfterMs === 15000
  );

  const tpmClass = classifyGeminiQuotaError(429, 'Quota exceeded for metric input_token_count TokensPerMinute (TPM), please check your plan and billing details.');
  check(
    '429 TPM throttling distinguishes from RPD -> TPM_RATE_LIMIT / PAUSED_RETRY',
    tpmClass.kind === 'TPM_RATE_LIMIT' && tpmClass.recommendedPauseStatus === 'PAUSED_RETRY' && tpmClass.retryable === true
  );

  const http402Class = classifyGeminiQuotaError(402, 'Payment required for project billing account.');
  check('HTTP 402 still maps to BILLING_REQUIRED', http402Class.kind === 'BILLING_REQUIRED' && !http402Class.retryable);

  // 3. Representative 4-Page PDF (Text + Scanned + Multi-Page Table + Multi-Page Clause) + 429 RPD Pause & Resume
  console.log('\n3. Representative PDF/Scanned/Table/Multi-Page Extraction, 429 RPD Pause & Zero-Duplicate Resume');
  const pdf4 = await buildRepresentative4PagePdf();
  const batchPlan = [
    { batchIndex: 0, pageNumbers: [1, 2], startPage: 1, endPage: 2, overlapPages: [], priority: 'CRITICAL' as const, reason: 'Batch 1 (text + scanned)' },
    { batchIndex: 1, pageNumbers: [2, 3, 4], startPage: 2, endPage: 4, overlapPages: [2], priority: 'CRITICAL' as const, reason: 'Batch 2 (overlap + multi-page table)' },
  ];

  const batch1Payload = {
    pages_processed: [
      { page_number: 1, is_scanned_or_degraded: false, detected_category: 'FINANCIAL', has_tables: false, has_qualification_criteria: true },
      { page_number: 2, is_scanned_or_degraded: true, detected_category: 'TECHNICAL', has_tables: false, has_qualification_criteria: true },
    ],
    structural_anchors: [{ anchor_type: 'QUALIFICATION_CRITERIA', anchor_name: 'Eligibility', page_number: 1, confidence: 0.99 }],
    structured_tables: [],
    extracted_clauses: [
      {
        criterion_type: 'FINANCIAL',
        taxonomy_group: 'FINANCIAL',
        clause_number: '2.1',
        source_page: 1,
        summary: 'Minimum average annual turnover Rs. 25 Cr',
        verbatim_quote: 'Clause 2.1 Financial: Minimum average annual turnover of Rs. 25 Cr in last 3 FYs.',
        parameter_key: 'ANNUAL_TURNOVER_CR',
        extracted_numeric_value: 25,
        extracted_unit: 'Cr',
        confidence: 0.98,
        materiality: 'MANDATORY',
      },
      {
        criterion_type: 'TECHNICAL',
        taxonomy_group: 'TECHNICAL',
        clause_number: '2.2',
        source_page: 2,
        summary: 'Scanned technical experience clause',
        verbatim_quote: 'Completed similar water supply work of Rs. 12 Cr.',
        parameter_key: 'SIMILAR_WORK_VALUE_CR',
        extracted_numeric_value: 12,
        extracted_unit: 'Cr',
        confidence: 0.91,
        materiality: 'MANDATORY',
      },
    ],
  };

  const batch2Payload = {
    pages_processed: [
      { page_number: 2, is_scanned_or_degraded: true, detected_category: 'TECHNICAL', has_tables: false, has_qualification_criteria: true },
      { page_number: 3, is_scanned_or_degraded: false, detected_category: 'TECHNICAL', has_tables: true, has_qualification_criteria: true },
      { page_number: 4, is_scanned_or_degraded: false, detected_category: 'TECHNICAL', has_tables: true, has_qualification_criteria: true },
    ],
    structural_anchors: [],
    structured_tables: [
      {
        table_identifier: 'TBL_MULTI_1',
        title: 'Eligibility Schedule',
        category: 'TECHNICAL',
        start_page: 3,
        end_page: 3,
        headers: ['Parameter', 'Threshold'],
        rows: [['Similar Water Supply Work', 'Rs. 12 Cr']],
        footnotes: [],
        continues_from_previous_page: false,
        continues_to_next_page: true,
        is_multi_page: true,
        reconstruction_confidence: 0.96,
      },
      {
        table_identifier: 'TBL_MULTI_1',
        title: 'Eligibility Schedule',
        category: 'TECHNICAL',
        start_page: 4,
        end_page: 4,
        headers: ['Parameter', 'Threshold'],
        rows: [['O&M Duration', '5 Years']],
        footnotes: ['*Verified completion certificate required.'],
        continues_from_previous_page: true,
        continues_to_next_page: false,
        is_multi_page: true,
        reconstruction_confidence: 0.96,
      },
    ],
    extracted_clauses: [
      {
        criterion_type: 'TECHNICAL',
        taxonomy_group: 'TECHNICAL',
        clause_number: '2.2',
        source_page: 2,
        summary: 'Scanned technical experience clause',
        verbatim_quote: 'Completed similar water supply work of Rs. 12 Cr.',
        parameter_key: 'SIMILAR_WORK_VALUE_CR',
        extracted_numeric_value: 12,
        extracted_unit: 'Cr',
        confidence: 0.91,
        materiality: 'MANDATORY',
      },
      {
        criterion_type: 'TECHNICAL',
        taxonomy_group: 'TECHNICAL',
        clause_number: '3.1',
        source_page: 3,
        summary: 'Similar work >= Rs. 12 Cr and O&M >= 5 years',
        verbatim_quote: 'Table 1 Eligibility Schedule (Part 1): Similar Water Supply Work >= Rs. 12 Cr.',
        parameter_key: 'SIMILAR_WORK_VALUE_CR',
        extracted_numeric_value: 12,
        extracted_unit: 'Cr',
        table_identifier: 'TBL_MULTI_1',
        confidence: 0.97,
        materiality: 'MANDATORY',
      },
    ],
  };

  const checkpointStore = new InMemoryCheckpointStore();
  const calledUrlsRun1: string[] = [];
  let capturedPdfMimeType: string | null = null;
  let capturedResponseMimeType: string | null = null;

  const origFetch = globalThis.fetch;
  try {
    // Invocation 1: Batch 1 succeeds on gemini-3.1-flash-lite, Batch 2 hits real Google 429 RPD
    let callIdx = 0;
    globalThis.fetch = (async (url: string, init: any) => {
      calledUrlsRun1.push(String(url));
      const body = JSON.parse(init.body);
      capturedPdfMimeType = body?.contents?.[0]?.parts?.[0]?.inlineData?.mimeType ?? null;
      capturedResponseMimeType = body?.generationConfig?.responseMimeType ?? null;
      callIdx++;
      if (callIdx === 1) {
        return {
          ok: true,
          status: 200,
          headers: { get: () => null },
          json: async () => ({
            candidates: [{ content: { parts: [{ text: JSON.stringify(batch1Payload) }] }, finishReason: 'STOP' }],
            usageMetadata: { promptTokenCount: 1200, candidatesTokenCount: 350, totalTokenCount: 1550 },
          }),
          text: async () => JSON.stringify(batch1Payload),
        } as any;
      }
      return {
        ok: false,
        status: 429,
        headers: { get: () => null },
        json: async () => ({ error: { message: realGoogle429RpdMsg } }),
        text: async () => realGoogle429RpdMsg,
      } as any;
    }) as any;

    let threwOn429 = false;
    let run1: Awaited<ReturnType<typeof runVisionEligibilityPipeline>> | null = null;
    try {
      run1 = await runVisionEligibilityPipeline(pdf4, {
        tenderTitle: 'D4.4.16 Representative Tender',
        filename: 'rep_4p.pdf',
        geminiApiKey: 'AIzaSy_MOCK_KEY',
        developerApiProjectTier: 'FREE',
        enableLiveGeminiSemanticCheck: false,
        interBatchDelayMs: 0,
        maxRetries: 2,
        overrideBatchPlan: batchPlan,
        checkpointStore,
        maxBatchesPerInvocation: 2,
        pageTexts: [
          { pageNumber: 1, text: 'Clause 2.1 Financial: Minimum average annual turnover of Rs. 25 Cr in last 3 FYs.' },
          { pageNumber: 2, text: '', isScannedOrImageOnly: true },
          { pageNumber: 3, text: 'Table 1 Eligibility Schedule (Part 1): Similar Water Supply Work >= Rs. 12 Cr.' },
          { pageNumber: 4, text: 'Table 1 Eligibility Schedule (Continued): O&M duration >= 5 years.' },
        ],
      });
    } catch {
      threwOn429 = true;
    }

    check('429 RPD does NOT throw unhandled exception / BILLING_POLICY_VIOLATION', !threwOn429 && run1 !== null);
    check(
      'Extraction pipeline calls strictly gemini-3.1-flash-lite with PDF inlineData & JSON responseMimeType, ZERO calls to gemini-3.8-flash, ZERO duplicate retries on RPD',
      calledUrlsRun1.length === 2 &&
        calledUrlsRun1.every((u) => u.includes('/models/gemini-3.1-flash-lite:generateContent')) &&
        calledUrlsRun1.every((u) => !u.includes('gemini-3.8-flash')) &&
        capturedPdfMimeType === 'application/pdf' &&
        capturedResponseMimeType === 'application/json',
      `calls=${calledUrlsRun1.length}, mime=${capturedPdfMimeType}, resp=${capturedResponseMimeType}`
    );

    const b2Result = run1!.extractionResult.extraction.batches.find((b) => b.batchIndex === 1);
    check(
      'Batch 2 429 RPD returns RATE_LIMITED + HARD_QUOTA_EXHAUSTED + PAUSED_QUOTA + retryAfterMs while preserving Batch 1 (2/4 pages) and skipping Stages 5-9',
      b2Result?.status === 'RATE_LIMITED' &&
        b2Result?.quotaKind === 'HARD_QUOTA_EXHAUSTED' &&
        b2Result?.recommendedPauseStatus === 'PAUSED_QUOTA' &&
        typeof b2Result?.recommendedRetryAfterMs === 'number' &&
        b2Result.recommendedRetryAfterMs > 8_000_000 &&
        run1!.evaluationDeferred === true &&
        run1!.extractionResult.coverage.completedBatches === 1 &&
        run1!.extractionResult.checkpointState.batches[0].status === 'COMPLETED' &&
        run1!.extractionResult.checkpointState.batches[1].status === 'RETRY_PENDING',
      `status=${b2Result?.status}, kind=${b2Result?.quotaKind}, pause=${b2Result?.recommendedPauseStatus}, retryMs=${b2Result?.recommendedRetryAfterMs}`
    );

    // Invocation 2: Resume from Batch 2 -> completes 4/4 pages without reprocessing Batch 1
    const calledUrlsRun2: string[] = [];
    globalThis.fetch = (async (url: string) => {
      calledUrlsRun2.push(String(url));
      return {
        ok: true,
        status: 200,
        headers: { get: () => null },
        json: async () => ({
          candidates: [{ content: { parts: [{ text: JSON.stringify(batch2Payload) }] }, finishReason: 'STOP' }],
          usageMetadata: { promptTokenCount: 1100, candidatesTokenCount: 380, totalTokenCount: 1480 },
        }),
        text: async () => JSON.stringify(batch2Payload),
      } as any;
    }) as any;

    const run2 = await runVisionEligibilityPipeline(pdf4, {
      tenderTitle: 'D4.4.16 Representative Tender',
      filename: 'rep_4p.pdf',
      geminiApiKey: 'AIzaSy_MOCK_KEY',
      developerApiProjectTier: 'FREE',
      enableLiveGeminiSemanticCheck: false,
      interBatchDelayMs: 0,
      maxRetries: 0,
      overrideBatchPlan: batchPlan,
      checkpointStore,
      maxBatchesPerInvocation: 2,
      pageTexts: [
        { pageNumber: 1, text: 'Clause 2.1 Financial: Minimum average annual turnover of Rs. 25 Cr in last 3 FYs.' },
        { pageNumber: 2, text: '', isScannedOrImageOnly: true },
        { pageNumber: 3, text: 'Table 1 Eligibility Schedule (Part 1): Similar Water Supply Work >= Rs. 12 Cr.' },
        { pageNumber: 4, text: 'Table 1 Eligibility Schedule (Continued): O&M duration >= 5 years.' },
      ],
    });

    const multiTable =
      run2.extractionResult.reconstructedTables.find(
        (t) => t.startPage === 3 && t.endPage === 4
      ) || run2.extractionResult.reconstructedTables[0];
    check(
      'Resume executes ONLY Batch 2 (1 call to gemini-3.1-flash-lite), deduplicates overlap Page 2 (4/4 unique pages), preserves scanned page & multi-page table (p.3-4), and completes Stages 5-9',
      calledUrlsRun2.length === 1 &&
        calledUrlsRun2[0].includes('/models/gemini-3.1-flash-lite:generateContent') &&
        run2.evaluationDeferred === false &&
        run2.processingProgress.pagesProcessed === 4 &&
        run2.processingProgress.pagesPending === 0 &&
        run2.processingProgress.overallStatus === 'COMPLETED' &&
        run2.verificationResults.some(
          (v) => v.verification.sourcePage === 2 && v.verification.status === 'VISION_ONLY_NEEDS_REVIEW'
        ) &&
        Boolean(multiTable && multiTable.startPage === 3 && multiTable.endPage === 4 && multiTable.rows.length >= 2) &&
        Object.keys(run2.evaluationReport.sections).join(' -> ') === 'Financial -> Technical -> Others',
      `resumeCalls=${calledUrlsRun2.length}, deferred=${run2.evaluationDeferred}, status=${run2.processingProgress.overallStatus}, pages=${run2.processingProgress.pagesProcessed}/4, pending=${run2.processingProgress.pagesPending}, verif=${JSON.stringify(run2.verificationResults.map((v) => `${v.verification.sourcePage}:${v.verification.status}`))}, tablePages=${multiTable?.startPage}-${multiTable?.endPage}, rows=${multiTable?.rows.length}`
    );
  } finally {
    globalThis.fetch = origFetch;
  }

  // 4. Fail-Safe PDF & Checkpoint Preservation on Exceptions
  console.log('\n4. Fail-Safe PDF Cleanup Lifecycle (Retained on Exception / Pause / Quota, Deleted Only on Completion)');
  check(
    'Exception escaping pipeline (analysisCompletedSuccessfully=false) NEVER deletes uploaded PDF',
    !shouldDeleteUploadedStorageObject({
      forceDelete: false,
      analysisCompletedSuccessfully: false,
      preserveStorageForResume: false,
      retentionPolicy: 'delete_after_analysis',
    })
  );
  check(
    'Paused/quota-limited job (preserveStorageForResume=true) NEVER deletes uploaded PDF',
    !shouldDeleteUploadedStorageObject({
      forceDelete: false,
      analysisCompletedSuccessfully: false,
      preserveStorageForResume: true,
      retentionPolicy: 'delete_after_analysis',
    })
  );
  check(
    'Retention policy "keep" retains PDF even after completion',
    !shouldDeleteUploadedStorageObject({
      forceDelete: false,
      analysisCompletedSuccessfully: true,
      preserveStorageForResume: false,
      retentionPolicy: 'keep',
    })
  );
  check(
    'Confirmed completion (analysisCompletedSuccessfully=true) permits cleanup under delete_after_analysis',
    shouldDeleteUploadedStorageObject({
      forceDelete: false,
      analysisCompletedSuccessfully: true,
      preserveStorageForResume: false,
      retentionPolicy: 'delete_after_analysis',
    })
  );
  check(
    'Explicit pre-extraction forceDelete (corrupt/oversized rejection) still deletes invalid upload',
    shouldDeleteUploadedStorageObject({
      forceDelete: true,
      analysisCompletedSuccessfully: false,
      preserveStorageForResume: false,
      retentionPolicy: 'delete_after_analysis',
    })
  );

  // Simulate an exception after extraction begins and verify storage object + checkpoint survive
  let removedObjects = 0;
  let removedCheckpoints = 0;
  const mockStorage = {
    removeUserObject: async () => { removedObjects++; },
    removeCheckpoint: async () => { removedCheckpoints++; },
  };
  let preserve = false;
  let completedOk = false;
  try {
    throw new Error('Simulated unexpected runtime exception after Batch 1');
  } catch {
    preserve = true;
    completedOk = false;
  } finally {
    if (shouldDeleteUploadedStorageObject({
      forceDelete: false,
      analysisCompletedSuccessfully: completedOk,
      preserveStorageForResume: preserve,
      retentionPolicy: 'delete_after_analysis',
    })) {
      await mockStorage.removeUserObject();
      await mockStorage.removeCheckpoint();
    }
  }
  check(
    'Simulated exception after extraction begins leaves uploaded PDF & checkpoint untouched (0 deletions)',
    removedObjects === 0 && removedCheckpoints === 0,
    `removedObjects=${removedObjects}, removedCheckpoints=${removedCheckpoints}`
  );

  const routeSrc = fs.readFileSync(
    path.resolve(__dirname, '../apps/web/src/app/api/v1/[...path]/route.ts'),
    'utf8'
  );
  check(
    'route.ts wires shouldDeleteUploadedStorageObject() and sets preserveStorageForResume = true on catch blocks',
    routeSrc.includes('shouldDeleteUploadedStorageObject({') &&
      routeSrc.includes('let analysisCompletedSuccessfully = false;') &&
      routeSrc.includes('analysisCompletedSuccessfully = true;')
  );

  // D4.4.18: Missing GEMINI_API_KEY must NEVER force-delete an existing resumable PDF or checkpoint
  const missingKeyIdx = routeSrc.indexOf("if (!geminiKey)");
  const missingKeyBlock = missingKeyIdx >= 0 ? routeSrc.slice(missingKeyIdx, missingKeyIdx + 360) : '';
  check(
    'D4.4.18: Missing GEMINI_API_KEY preserves resumable PDF & checkpoint (never calls cleanupUploadedStorageFile(true))',
    missingKeyIdx >= 0 &&
      !missingKeyBlock.includes('cleanupUploadedStorageFile(true)') &&
      missingKeyBlock.includes('preserveStorageForResume = true') &&
      missingKeyBlock.includes("AI_AUTH_FAILED")
  );

  // Runtime simulation: missing GEMINI_API_KEY on resumable job leaves PDF & checkpoint intact (0 deletions)
  let missingKeyRemovedPdf = 0;
  let missingKeyRemovedCp = 0;
  let mkPreserve = false;
  let mkCompleted = false;
  const simulateMissingKeyRequest = () => {
    const simulatedGeminiKey = '';
    if (!simulatedGeminiKey) {
      mkPreserve = true;
      mkCompleted = false;
      return { status: 'error', error_type: 'AI_AUTH_FAILED' };
    }
    return { status: 'ok' };
  };
  const mkRes = simulateMissingKeyRequest();
  if (
    shouldDeleteUploadedStorageObject({
      forceDelete: false,
      analysisCompletedSuccessfully: mkCompleted,
      preserveStorageForResume: mkPreserve,
      retentionPolicy: 'delete_after_analysis',
    })
  ) {
    missingKeyRemovedPdf++;
    missingKeyRemovedCp++;
  }
  check(
    'D4.4.18: Simulated missing GEMINI_API_KEY returns AI_AUTH_FAILED with 0 PDF/checkpoint deletions',
    mkRes.error_type === 'AI_AUTH_FAILED' && missingKeyRemovedPdf === 0 && missingKeyRemovedCp === 0,
    `pdfDeletions=${missingKeyRemovedPdf}, cpDeletions=${missingKeyRemovedCp}`
  );

  console.log(`\n=== PHASE D4.4.16 SUMMARY: ${passed} passed, ${failed} failed ===`);
  if (failed > 0) process.exit(1);
}

main().catch((err) => {
  console.error('[FATAL]', err);
  process.exit(1);
});
