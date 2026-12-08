/**
 * Phase D4.4.20 — Deterministic Checkpoint Recovery by Document SHA-256 Test Suite
 *
 * Verifies:
 *  1. Existing in-memory hash mapping recovers the existing job.
 *  2. Empty in-memory map (cold serverless invocation / restart) recovers existing job via
 *     deterministic ID `job_${sha256.slice(0, 12)}` after verifying FULL exact SHA-256,
 *     employee ownership, and Preview/Production storage namespace.
 *  3. Re-uploading the same PDF after server restart recovers existing checkpoint without
 *     resetting Batch 1 or overwriting extracted clauses/tables/anchors/model metadata.
 *  4. Exact SHA-256 mismatch (same 12-char prefix, different full hash) returns null without overwriting.
 *  5. Missing checkpoint returns null and permits safe new-job creation.
 *  6. Cross-employee checkpoint access is rejected.
 *  7. Cross-environment storage path / envelope is rejected.
 *  8. Repeated recovery is idempotent and completed batches remain COMPLETED.
 *  9. Alternative existing PDF path (`preview-uploads/EMP001/1796665259634_rlt157kz_Final06.pdf`)
 *     recovers `job_3d4647a4716c` both with and without explicit `job_id`.
 *
 * NOTE: Strictly offline / in-memory mock Storage & mock Gemini (0 live API or Supabase calls).
 */

import * as crypto from 'crypto';
import { PDFDocument } from 'pdf-lib';
import {
  SupabaseStorageCheckpointStore,
  validateScopedStoragePath,
  type DurableJobCheckpointEnvelope,
  type ScopedTenderStorageService,
} from '../apps/web/src/lib/new-eligibility/tenderStorageIsolation';
import {
  createInitialCheckpointState,
  recordBatchSuccess,
  type ExtractionCheckpointState,
} from '../apps/web/src/lib/new-eligibility/extractionCheckpoint';
import {
  extractResumableMultiBatchDocument,
} from '../apps/web/src/lib/new-eligibility/geminiVisionClient';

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

function createMockScopedStorage(environment: 'preview' | 'production' = 'preview') {
  const checkpoints = new Map<string, Record<string, unknown>>();
  let uploadCalls = 0;
  let downloadCalls = 0;

  const keyFor = (userId: string, jobId: string) =>
    `${environment === 'production' ? 'uploads' : 'preview-uploads'}/${userId}/checkpoints/${jobId}.json`;

  const service = {
    environment,
    bucket: 'tender-documents',
    uploadCheckpoint: async (userId: string, jobId: string, payload: Record<string, unknown>) => {
      uploadCalls++;
      const k = keyFor(userId, jobId);
      checkpoints.set(k, JSON.parse(JSON.stringify(payload)));
      return { path: k };
    },
    downloadCheckpoint: async <T = Record<string, unknown>>(userId: string, jobId: string): Promise<T | null> => {
      downloadCalls++;
      const k = keyFor(userId, jobId);
      const found = checkpoints.get(k);
      return found ? (JSON.parse(JSON.stringify(found)) as T) : null;
    },
  } as unknown as ScopedTenderStorageService;

  return {
    service,
    checkpoints,
    keyFor,
    getCounts: () => ({ uploadCalls, downloadCalls }),
  };
}

function buildFinal06CheckpointEnvelope(params: {
  documentSha256: string;
  userId?: string;
  environment?: 'preview' | 'production';
  storagePath?: string;
}): DurableJobCheckpointEnvelope {
  const jobId = `job_${params.documentSha256.slice(0, 12)}`;
  const init = createInitialCheckpointState({
    jobId,
    documentSha256: params.documentSha256,
    filename: 'Final06.pdf',
    totalPages: 8,
    batches: [
      { batchIndex: 0, pageNumbers: [1, 2, 3, 4], startPage: 1, endPage: 4, overlapPages: [], priority: 'CRITICAL', reason: 'B1' },
      { batchIndex: 1, pageNumbers: [4, 5, 6, 7, 8], startPage: 4, endPage: 8, overlapPages: [4], priority: 'STANDARD', reason: 'B2' },
    ],
  });
  const afterBatch1 = recordBatchSuccess(init, 0, {
    modelUsed: 'gemini-3.8-flash',
    pagesProcessed: [
      { page_number: 1, is_scanned_or_degraded: false, has_qualification_criteria: true, has_tables: true },
      { page_number: 2, is_scanned_or_degraded: false, has_qualification_criteria: false, has_tables: false },
      { page_number: 3, is_scanned_or_degraded: false, has_qualification_criteria: false, has_tables: false },
      { page_number: 4, is_scanned_or_degraded: false, has_qualification_criteria: false, has_tables: false },
    ],
    clauses: [
      {
        criterion_type: 'FINANCIAL',
        clause_number: '2.1',
        source_page: 1,
        summary: 'Minimum turnover Rs. 25 Cr',
        verbatim_quote: 'Minimum average annual turnover of Rs. 25 Cr.',
        extracted_numeric_value: 25,
        extracted_unit: 'Cr',
        confidence: 0.98,
        materiality: 'MANDATORY',
      },
    ],
    tables: [
      {
        table_identifier: 'TBL_1',
        start_page: 1,
        end_page: 1,
        category: 'FINANCIAL',
        headers: ['Param', 'Value'],
        rows: [['Turnover', 'Rs. 25 Cr']],
        is_multi_page: false,
        reconstruction_confidence: 0.96,
      },
    ],
    anchors: [{ anchor_type: 'QUALIFICATION_CRITERIA', anchor_name: 'Eligibility', page_number: 1, confidence: 0.98 }],
    promptTokens: 1500,
    outputTokens: 400,
    thinkingTokens: 0,
  });

  return {
    jobId,
    userId: params.userId ?? 'EMP001',
    environment: params.environment ?? 'preview',
    storagePath: params.storagePath ?? 'preview-uploads/EMP001/1796707882776_gwwwrlmp_Final06.pdf',
    filename: 'Final06.pdf',
    tenderTitle: 'Final06.pdf',
    projectCategory: 'RHDS',
    jvMode: 'with_jv',
    jvPartnerId: 'comp-divija-02',
    status: 'PAUSED_QUOTA',
    pauseReason: 'Free Tier daily quota exhausted.',
    quotaState: 'QUOTA_EXHAUSTED',
    checkpointState: afterBatch1,
    updatedAt: '2026-12-08T05:32:24.635Z',
  };
}

async function buildSamplePdf(pages: number): Promise<Buffer> {
  const doc = await PDFDocument.create();
  for (let i = 0; i < pages; i++) {
    const p = doc.addPage([595, 842]);
    p.drawText(`Sample Tender Page ${i + 1}`, { x: 40, y: 780, size: 12 });
  }
  return Buffer.from(await doc.save());
}

async function main() {
  console.log('=== PHASE D4.4.20 — DETERMINISTIC SHA-256 CHECKPOINT RECOVERY TESTS ===\n');

  const sampleHash = '3d4647a4716c9a8b7c6d5e4f3a2b1c0d9e8f7a6b5c4d3e2f1a0b9c8d7e6f5a4b';
  const expectedJobId = 'job_3d4647a4716c';
  const altPdfPath = 'preview-uploads/EMP001/1796665259634_rlt157kz_Final06.pdf';

  // 1. Existing in-memory hash mapping recovers existing job
  console.log('1. Warm & Cold Recovery, Idempotency & Alternative PDF Path');
  const mock1 = createMockScopedStorage('preview');
  const env1 = buildFinal06CheckpointEnvelope({ documentSha256: sampleHash });
  await mock1.service.uploadCheckpoint('EMP001', expectedJobId, env1 as unknown as Record<string, unknown>);

  const warmStore = new SupabaseStorageCheckpointStore(
    mock1.service,
    'EMP001',
    { storagePath: altPdfPath, filename: 'Final06.pdf', tenderTitle: 'Final06.pdf', projectCategory: 'RHDS', jvMode: 'with_jv', jvPartnerId: 'comp-divija-02' },
    env1
  );
  const warmRecovered = await warmStore.findByDocumentHash(sampleHash);
  check(
    'Warm in-memory hash map recovers job_3d4647a4716c with Batch 1 COMPLETED and gemini-3.8-flash metadata preserved',
    warmRecovered !== null &&
      warmRecovered.jobId === expectedJobId &&
      warmRecovered.batches[0].status === 'COMPLETED' &&
      warmRecovered.batches[0].modelUsed === 'gemini-3.8-flash' &&
      warmRecovered.extractedClauses.length === 1 &&
      warmRecovered.extractedTables.length === 1
  );

  // 2. Cold start (empty in-memory map, NO preloadedEnvelope, NO explicit job_id)
  const coldStore = new SupabaseStorageCheckpointStore(
    mock1.service,
    'EMP001',
    { storagePath: altPdfPath, filename: 'Final06.pdf', tenderTitle: 'Final06.pdf', projectCategory: 'RHDS', jvMode: 'with_jv', jvPartnerId: 'comp-divija-02' },
    null
  );
  const coldRecovered1 = await coldStore.findByDocumentHash(sampleHash);
  const coldRecovered2 = await coldStore.findByDocumentHash(sampleHash);
  check(
    'Empty in-memory map (cold start) recovers job_3d4647a4716c from deterministic ID and preserves Batch 1 & extracted data',
    coldRecovered1 !== null &&
      coldRecovered1.jobId === expectedJobId &&
      coldRecovered1.documentSha256 === sampleHash &&
      coldRecovered1.batches[0].status === 'COMPLETED' &&
      coldRecovered1.batches[0].modelUsed === 'gemini-3.8-flash' &&
      coldRecovered1.batches[1].status === 'PENDING' &&
      coldRecovered1.extractedClauses.length === 1
  );
  check(
    'Repeated recovery is idempotent and caches in-memory mapping (no extra storage download on 2nd lookup)',
    coldRecovered2 !== null &&
      coldRecovered2.jobId === expectedJobId &&
      coldRecovered2.batches[0].status === 'COMPLETED' &&
      mock1.getCounts().downloadCalls === 1,
    `downloadCalls=${mock1.getCounts().downloadCalls}`
  );

  // 3. Alternative existing PDF path validation
  const altPathCheck = validateScopedStoragePath({
    userId: 'EMP001',
    rawPath: altPdfPath,
    vercelEnv: 'preview',
  });
  check(
    'Alternative existing PDF path preview-uploads/EMP001/1796665259634_rlt157kz_Final06.pdf passes Preview EMP001 scope validation',
    altPathCheck.ok && altPathCheck.cleanPath === altPdfPath
  );

  // 4. Security & Integrity Rejections (SHA-256 mismatch, missing, cross-employee, cross-environment)
  console.log('\n2. Integrity & Isolation Guards (Hash Mismatch, Missing, Cross-Employee, Cross-Environment)');
  const samePrefixDifferentHash = '3d4647a4716c0000000000000000000000000000000000000000000000000000';
  const mismatchStore = new SupabaseStorageCheckpointStore(
    mock1.service,
    'EMP001',
    { storagePath: altPdfPath, filename: 'Other.pdf', tenderTitle: 'Other.pdf', projectCategory: 'EPC', jvMode: 'desire_alone' },
    null
  );
  const uploadsBeforeMismatch = mock1.getCounts().uploadCalls;
  const mismatchResult = await mismatchStore.findByDocumentHash(samePrefixDifferentHash);
  check(
    'Exact SHA-256 mismatch (same 12-char prefix, different full hash) returns null WITHOUT overwriting existing checkpoint',
    mismatchResult === null && mock1.getCounts().uploadCalls === uploadsBeforeMismatch
  );

  const missingHash = 'aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa';
  const missingResult = await mismatchStore.findByDocumentHash(missingHash);
  check('Missing checkpoint returns null (permits safe new-job creation)', missingResult === null);

  // Cross-employee checkpoint access rejected
  const crossEmpStore = new SupabaseStorageCheckpointStore(
    mock1.service,
    'EMP002',
    { storagePath: 'preview-uploads/EMP002/1796665259634_rlt157kz_Final06.pdf', filename: 'Final06.pdf', tenderTitle: 'Final06.pdf', projectCategory: 'RHDS', jvMode: 'desire_alone' },
    null
  );
  const crossEmpResult = await crossEmpStore.findByDocumentHash(sampleHash);
  check('Cross-employee checkpoint lookup (EMP002 targeting EMP001 job) returns null (rejected)', crossEmpResult === null);

  // Tampered envelope with mismatched userId stored under EMP002 path is ALSO rejected
  const tamperedUserEnv = buildFinal06CheckpointEnvelope({ documentSha256: sampleHash, userId: 'EMP001' });
  await mock1.service.uploadCheckpoint('EMP002', expectedJobId, tamperedUserEnv as unknown as Record<string, unknown>);
  const tamperedUserResult = await crossEmpStore.findByDocumentHash(sampleHash);
  check('Envelope with mismatched userId ownership is rejected fail-closed', tamperedUserResult === null);

  // Cross-environment checkpoint/storage path rejected
  const prodStorage = createMockScopedStorage('production');
  const previewEnvInProd = buildFinal06CheckpointEnvelope({
    documentSha256: sampleHash,
    userId: 'EMP001',
    environment: 'preview',
    storagePath: altPdfPath,
  });
  await prodStorage.service.uploadCheckpoint('EMP001', expectedJobId, previewEnvInProd as unknown as Record<string, unknown>);
  const prodStore = new SupabaseStorageCheckpointStore(
    prodStorage.service,
    'EMP001',
    { storagePath: 'uploads/EMP001/Final06.pdf', filename: 'Final06.pdf', tenderTitle: 'Final06.pdf', projectCategory: 'RHDS', jvMode: 'desire_alone' },
    null
  );
  const crossEnvResult = await prodStore.findByDocumentHash(sampleHash);
  check('Cross-environment envelope/storage path (preview envelope in production store) is rejected fail-closed', crossEnvResult === null);

  // 5. End-to-End Cold-Restart Re-Upload Simulation: Re-uploading same PDF MUST NOT reset Batch 1!
  console.log('\n3. End-to-End Cold Restart Re-Upload -> Preserves Batch 1 & Resumes From Batch 2 on gemini-3.1-flash-lite');
  const pdf8 = await buildSamplePdf(8);
  const pdf8Sha = crypto.createHash('sha256').update(pdf8).digest('hex');
  const pdf8JobId = `job_${pdf8Sha.slice(0, 12)}`;
  const mockE2e = createMockScopedStorage('preview');
  const savedBatch1Env = buildFinal06CheckpointEnvelope({
    documentSha256: pdf8Sha,
    userId: 'EMP001',
    environment: 'preview',
    storagePath: 'preview-uploads/EMP001/1796707882776_gwwwrlmp_Final06.pdf',
  });
  await mockE2e.service.uploadCheckpoint('EMP001', pdf8JobId, savedBatch1Env as unknown as Record<string, unknown>);

  // Cold serverless store instantiated with alternative existing PDF path and NO preloadedEnvelope (simulating re-upload / restart without job_id)
  const coldResumeStore = new SupabaseStorageCheckpointStore(
    mockE2e.service,
    'EMP001',
    {
      storagePath: altPdfPath,
      filename: 'Final06.pdf',
      tenderTitle: 'Final06.pdf',
      projectCategory: 'RHDS',
      jvMode: 'with_jv',
      jvPartnerId: 'comp-divija-02',
    },
    null
  );

  const calledUrls: string[] = [];
  const origFetch = globalThis.fetch;
  try {
    globalThis.fetch = (async (url: string) => {
      calledUrls.push(String(url));
      const payload = {
        pages_processed: [4, 5, 6, 7, 8].map((p) => ({
          page_number: p,
          is_scanned_or_degraded: false,
          detected_category: 'TECHNICAL',
          has_tables: false,
          has_qualification_criteria: p === 6,
        })),
        structural_anchors: [],
        structured_tables: [],
        extracted_clauses: [
          {
            criterion_type: 'TECHNICAL',
            taxonomy_group: 'TECHNICAL',
            clause_number: '3.1',
            source_page: 6,
            summary: 'Similar water supply work Rs. 10 Cr',
            verbatim_quote: 'Sample Tender Page 6',
            parameter_key: 'SIMILAR_WORK_VALUE_CR',
            extracted_numeric_value: 10,
            extracted_unit: 'Cr',
            confidence: 0.96,
            materiality: 'MANDATORY',
          },
        ],
      };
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

    const resumeRes = await extractResumableMultiBatchDocument(pdf8, {
      apiKey: 'AIzaSy_MOCK_KEY',
      developerApiProjectTier: 'FREE',
      filename: 'Final06.pdf',
      checkpointStore: coldResumeStore,
      interBatchDelayMs: 0,
      maxRetries: 0,
      maxBatchesPerInvocation: 2,
    });

    const finalEnvelope = coldResumeStore.getLastEnvelope();
    check(
      'Re-uploading same PDF after cold restart recovers existing checkpoint, skips Batch 1 (1 Gemini call = Batch 2 only on gemini-3.1-flash-lite), preserves Batch 1 gemini-3.8-flash metadata & clauses, and heals storagePath',
      calledUrls.length === 1 &&
        calledUrls[0].includes('/models/gemini-3.1-flash-lite:generateContent') &&
        resumeRes.checkpointState.jobId === pdf8JobId &&
        resumeRes.checkpointState.batches[0].status === 'COMPLETED' &&
        resumeRes.checkpointState.batches[0].modelUsed === 'gemini-3.8-flash' &&
        resumeRes.checkpointState.batches[1].status === 'COMPLETED' &&
        resumeRes.checkpointState.batches[1].modelUsed === 'gemini-3.1-flash-lite' &&
        resumeRes.extraction.all_clauses.length === 2 &&
        resumeRes.coverage.isComplete === true &&
        finalEnvelope?.storagePath === altPdfPath,
      `calls=${calledUrls.length}, b1Model=${resumeRes.checkpointState.batches[0].modelUsed}, b2Model=${resumeRes.checkpointState.batches[1].modelUsed}, clauses=${resumeRes.extraction.all_clauses.length}, healedPath=${finalEnvelope?.storagePath}`
    );
  } finally {
    globalThis.fetch = origFetch;
  }

  console.log(`\n=== PHASE D4.4.20 SUMMARY: ${passed} passed, ${failed} failed ===`);
  if (failed > 0) process.exit(1);
}

main().catch((err) => {
  console.error('[FATAL]', err);
  process.exit(1);
});
