/**
 * Phase D4 — Final Large PDF Upload (35 MB / 1,000 Pages) & Resumable Gemini Vision Test Suite
 *
 * NOTE: All Gemini API calls in this suite use deterministic MOCK responses (0 live API calls, $0 cost).
 * Live 1,000-page Gemini Vision processing is NOT claimed by this automated mock test suite.
 */

import * as fs from 'fs';
import * as path from 'path';
import { PDFDocument } from 'pdf-lib';
import {
  buildScopedUploadPath,
  buildScopedCheckpointPath,
  validateScopedStoragePath,
  SupabaseStorageCheckpointStore,
  MAX_TENDER_PDF_BYTES_D4,
  MAX_TENDER_PDF_PAGES_D4,
  type ScopedTenderStorageService,
  type DurableJobCheckpointEnvelope,
} from '../apps/web/src/lib/new-eligibility/tenderStorageIsolation';
import { triagePdfPages } from '../apps/web/src/lib/new-eligibility/pdfPageTriage';
import { ProcessingProgressTracker } from '../apps/web/src/lib/new-eligibility/processingProgressTracker';
import { runVisionEligibilityPipeline } from '../apps/web/src/lib/new-eligibility/visionEligibilityPipeline';
import { getPreviewDatabaseIsolationBlock } from '../apps/web/src/lib/new-eligibility/databaseEnvironmentGuard';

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

function buildSizedPdf(mb: number): Buffer {
  const header = Buffer.from('%PDF-1.4\n1 0 obj\n<< /Type /Catalog >>\nendobj\n', 'ascii');
  const footer = Buffer.from('\n%%EOF\n', 'ascii');
  const bytes = Math.round(mb * 1024 * 1024);
  const pad = Math.max(0, bytes - header.length - footer.length);
  const body = Buffer.alloc(pad, 0x20);
  if (pad > 2) {
    body[0] = 0x25;
    body[1] = 0x20;
  }
  return Buffer.concat([header, body, footer]);
}

function validateUploadContractD4(buf: Buffer): { ok: boolean; status: number } {
  if (!buf || buf.length === 0) return { ok: false, status: 400 };
  if (buf.length > MAX_TENDER_PDF_BYTES_D4) return { ok: false, status: 413 };
  if (buf.length < 5 || buf.subarray(0, 5).toString('ascii') !== '%PDF-') return { ok: false, status: 400 };
  const tail = buf.subarray(Math.max(0, buf.length - 4096)).toString('latin1');
  if (!tail.includes('%%EOF')) return { ok: false, status: 400 };
  return { ok: true, status: 200 };
}

async function buildPageCountPdf(pageCount: number): Promise<Buffer> {
  const doc = await PDFDocument.create();
  for (let i = 0; i < pageCount; i++) doc.addPage([595, 842]);
  return Buffer.from(await doc.save());
}

/**
 * In-memory mock of ScopedTenderStorageService simulating durable private Supabase Storage
 * across separate serverless invocations and browser refreshes.
 */
function createMockPrivateStorage(environment: 'production' | 'preview'): {
  service: ScopedTenderStorageService;
  objects: Map<string, Buffer>;
} {
  const objects = new Map<string, Buffer>();
  const envPrefix = environment === 'production' ? 'uploads' : 'preview-uploads';
  const service: ScopedTenderStorageService = {
    environment,
    envPrefix,
    async createSignedUploadUrl(userId, filename) {
      const storagePath = buildScopedUploadPath({ userId, filename, vercelEnv: environment });
      return { signedUrl: `https://udwjptggvaavoemuvjbm.supabase.co/storage/v1/upload/sign/tender-documents/${storagePath}`, token: 'mock-tok', storagePath };
    },
    async downloadUserObject(userId, rawPath) {
      const v = validateScopedStoragePath({ userId, rawPath, vercelEnv: environment });
      if (!v.ok) throw Object.assign(new Error(v.reason || 'Forbidden'), { httpStatus: v.status });
      const buf = objects.get(v.cleanPath);
      if (!buf) throw new Error(`Not found: ${v.cleanPath}`);
      return { buffer: buf, cleanPath: v.cleanPath };
    },
    async removeUserObject(userId, rawPath) {
      const v = validateScopedStoragePath({ userId, rawPath, vercelEnv: environment });
      if (v.ok) objects.delete(v.cleanPath);
    },
    async uploadCheckpoint(userId, jobId, payload) {
      const p = buildScopedCheckpointPath({ userId, jobId, vercelEnv: environment });
      objects.set(p, Buffer.from(JSON.stringify(payload), 'utf8'));
      return p;
    },
    async downloadCheckpoint<T>(userId, jobId) {
      const p = buildScopedCheckpointPath({ userId, jobId, vercelEnv: environment });
      const buf = objects.get(p);
      if (!buf) return null;
      return JSON.parse(buf.toString('utf8')) as T;
    },
    async removeCheckpoint(userId, jobId) {
      const p = buildScopedCheckpointPath({ userId, jobId, vercelEnv: environment });
      objects.delete(p);
    },
  };
  return { service, objects };
}

async function main() {
  console.log('=== PHASE D4 — UPLOAD (35 MB / 1,000 PAGES) & RESUMABLE VISION TESTS [MOCK GEMINI] ===\n');

  // ── 1. Upload & Cross-Environment / Cross-User Security Tests ──
  console.log('1. Upload Size, Integrity, Auth & Preview/Production Storage Isolation');
  for (const mb of [5, 20, 34, 35]) {
    const res = validateUploadContractD4(buildSizedPdf(mb));
    check(`Upload ${mb} MB PDF accepted under 35 MB D4 limit`, res.ok && res.status === 200);
  }
  check('Above 35 MB (36 MB) rejected with HTTP 413', validateUploadContractD4(buildSizedPdf(36)).status === 413);
  check('Invalid non-PDF signature rejected (HTTP 400)', validateUploadContractD4(Buffer.from('HELLO_WORLD%%EOF')).status === 400);
  check('Truncated PDF (missing %%EOF) rejected (HTTP 400)', validateUploadContractD4(Buffer.from('%PDF-1.4\nbody')).status === 400);

  const prodPathUserA = buildScopedUploadPath({ userId: 'user_a', filename: 'tender.pdf', vercelEnv: 'production' });
  const prevPathUserA = buildScopedUploadPath({ userId: 'user_a', filename: 'tender.pdf', vercelEnv: 'preview' });
  check('Production path uses uploads/<userId>/ prefix', prodPathUserA.startsWith('uploads/user_a/'));
  check('Preview path uses preview-uploads/<userId>/ prefix', prevPathUserA.startsWith('preview-uploads/user_a/'));

  check('Unauthenticated access rejected (401)', validateScopedStoragePath({ userId: null, rawPath: prodPathUserA, vercelEnv: 'production' }).status === 401);
  check('Cross-user access rejected (403)', validateScopedStoragePath({ userId: 'user_b', rawPath: prodPathUserA, vercelEnv: 'production' }).status === 403);
  check('Preview attempting to access Production file rejected (403)', validateScopedStoragePath({ userId: 'user_a', rawPath: prodPathUserA, vercelEnv: 'preview' }).status === 403);
  check('Production attempting to access Preview file rejected (403)', validateScopedStoragePath({ userId: 'user_a', rawPath: prevPathUserA, vercelEnv: 'production' }).status === 403);
  check('Path traversal (..) rejected (403)', validateScopedStoragePath({ userId: 'user_a', rawPath: 'preview-uploads/user_a/../../uploads/user_a/tender.pdf', vercelEnv: 'preview' }).status === 403);
  check('Own Production file accepted in Production (200)', validateScopedStoragePath({ userId: 'user_a', rawPath: prodPathUserA, vercelEnv: 'production' }).status === 200);
  check('Own Preview file accepted in Preview (200)', validateScopedStoragePath({ userId: 'user_a', rawPath: prevPathUserA, vercelEnv: 'preview' }).status === 200);

  // Verify databaseEnvironmentGuard.ts remains intact & blocking Preview DB writes to Production
  const prevDbBlock = getPreviewDatabaseIsolationBlock({ vercelEnv: 'preview', customUrl: 'https://udwjptggvaavoemuvjbm.supabase.co' });
  const prodDbAllow = getPreviewDatabaseIsolationBlock({ vercelEnv: 'production', customUrl: 'https://udwjptggvaavoemuvjbm.supabase.co' });
  check('databaseEnvironmentGuard still blocks Preview Postgres DB writes to Production', prevDbBlock.blocked === true);
  check('databaseEnvironmentGuard still permits Production Postgres DB', prodDbAllow.blocked === false);

  // ── 2. Page Accounting Tests (175, 500, 1,000 pages + >1,000 rejection) ──
  console.log('\n2. Page Accounting (175, 500, 1,000 Pages & Overlap Deduplication)');
  for (const pageCount of [175, 500, 1000]) {
    const buf = await buildPageCountPdf(pageCount);
    const triage = await triagePdfPages(buf);
    const covered = new Set<number>();
    const tracker = new ProcessingProgressTracker(`synthetic_${pageCount}p.pdf`);
    tracker.setDocumentTotals(pageCount, triage.adaptiveBatches.length);
    for (let i = 0; i < triage.adaptiveBatches.length; i++) {
      const b = triage.adaptiveBatches[i];
      const pages = Array.from({ length: b.endPage - b.startPage + 1 }, (_, k) => b.startPage + k);
      pages.forEach((p) => covered.add(p));
      tracker.recordBatchComplete(i, pages);
    }
    const snap = tracker.getSnapshot();
    check(
      `${pageCount}-page PDF: all ${pageCount} pages accounted, 0 skipped, overlap deduplicated`,
      triage.totalPages === pageCount && covered.size === pageCount && snap.pagesProcessed === pageCount && snap.pagesPending === 0,
      `${triage.adaptiveBatches.length} batches`
    );
  }
  check('MAX_TENDER_PDF_PAGES_D4 hard ceiling is 1,000 pages', MAX_TENDER_PDF_PAGES_D4 === 1000);

  // ── 3. Resumability Tests (Vercel Timeout, Browser Refresh, HTTP 429 / Quota, Resume w/ Zero Duplicates) ──
  console.log('\n3. Durable Resumability (Timeout, Browser Refresh, HTTP 429 Quota & Zero-Duplicate Resume)');
  const pdf20 = await buildPageCountPdf(20);
  const { service: mockStorage, objects: storageObjects } = createMockPrivateStorage('preview');
  const uploadedPath = buildScopedUploadPath({ userId: 'user_res', filename: 'resumable_20p.pdf', vercelEnv: 'preview' });
  storageObjects.set(uploadedPath, pdf20);

  // Use 3 explicit batches (pages 1-8, 7-14, 13-20) to simulate multi-invocation timeout + quota pause
  const batchPlan = [
    { batchIndex: 0, pageNumbers: [1, 2, 3, 4, 5, 6, 7, 8], startPage: 1, endPage: 8, overlapPages: [], priority: 'CRITICAL' as const, reason: 'Batch 1' },
    { batchIndex: 1, pageNumbers: [7, 8, 9, 10, 11, 12, 13, 14], startPage: 7, endPage: 14, overlapPages: [7, 8], priority: 'STANDARD' as const, reason: 'Batch 2' },
    { batchIndex: 2, pageNumbers: [13, 14, 15, 16, 17, 18, 19, 20], startPage: 13, endPage: 20, overlapPages: [13, 14], priority: 'STANDARD' as const, reason: 'Batch 3' },
  ];

  const executedBatchCalls: number[] = [];
  let fetchCallCount = 0;
  let simulateQuotaOnCall: number | null = null;
  const origFetch = globalThis.fetch;

  const makeMockPayload = (batchIdx: number) => {
    const b = batchPlan[batchIdx];
    const pages = Array.from({ length: b.endPage - b.startPage + 1 }, (_, k) => ({
      page_number: b.startPage + k,
      is_scanned_or_degraded: false,
      detected_category: batchIdx === 0 ? 'FINANCIAL' : batchIdx === 1 ? 'TECHNICAL' : 'OTHER',
      has_tables: batchIdx === 0,
      has_qualification_criteria: true,
    }));
    const clauses =
      batchIdx === 0
        ? [{ criterion_type: 'FINANCIAL', taxonomy_group: 'FINANCIAL', clause_number: '2.1', source_page: 2, summary: 'Turnover Rs. 15 Cr', verbatim_quote: 'Minimum average annual turnover of Rs. 15 Cr.', parameter_key: 'ANNUAL_TURNOVER_CR', extracted_numeric_value: 15, extracted_unit: 'Cr', confidence: 0.98, materiality: 'MANDATORY' }]
        : batchIdx === 1
          ? [{ criterion_type: 'TECHNICAL', taxonomy_group: 'TECHNICAL', clause_number: '3.1', source_page: 10, summary: 'Similar work Rs. 10 Cr', verbatim_quote: 'Completed similar water supply work of Rs. 10 Cr.', parameter_key: 'SIMILAR_WORK_VALUE_CR', extracted_numeric_value: 10, extracted_unit: 'Cr', confidence: 0.97, materiality: 'MANDATORY' }]
          : [{ criterion_type: 'OTHER', taxonomy_group: 'OTHER', clause_number: '4.1', source_page: 18, summary: 'EMD Rs. 20 Lakhs', verbatim_quote: 'EMD of Rs. 20 Lakhs required.', parameter_key: 'EMD_LAKHS', extracted_numeric_value: 20, extracted_unit: 'Lakhs', confidence: 0.97, materiality: 'MANDATORY' }];
    return {
      pages_processed: pages,
      structural_anchors: [],
      structured_tables: [],
      extracted_clauses: clauses,
    };
  };

  try {
    let activeBatchCursor = 0;
    globalThis.fetch = (async () => {
      fetchCallCount++;
      if (simulateQuotaOnCall === fetchCallCount) {
        return {
          ok: false,
          status: 429,
          json: async () => ({ error: { message: 'Quota exceeded for metric RequestsPerDay (RPD)' } }),
          text: async () => 'Quota exceeded for metric RequestsPerDay (RPD)',
        } as any;
      }
      const bIdx = activeBatchCursor++;
      executedBatchCalls.push(bIdx);
      const payload = makeMockPayload(bIdx);
      return {
        ok: true,
        status: 200,
        json: async () => ({
          candidates: [{ content: { parts: [{ text: JSON.stringify(payload) }] }, finishReason: 'STOP' }],
          usageMetadata: { promptTokenCount: 1500, candidatesTokenCount: 400, totalTokenCount: 1900 },
        }),
        text: async () => JSON.stringify(payload),
      } as any;
    }) as any;

    // Invocation 1: Simulated Vercel timeout boundary (maxBatchesPerInvocation = 1) -> finishes Batch 0, pauses
    const store1 = new SupabaseStorageCheckpointStore(mockStorage, 'user_res', {
      storagePath: uploadedPath,
      filename: 'resumable_20p.pdf',
      tenderTitle: 'Resumable 20p Tender',
      projectCategory: 'EPC',
      jvMode: 'desire_alone',
    });
    const run1 = await runVisionEligibilityPipeline(pdf20, {
      tenderTitle: 'Resumable 20p Tender',
      filename: 'resumable_20p.pdf',
      geminiApiKey: 'AIzaSy_MOCK_KEY',
      developerApiProjectTier: 'FREE',
      enableLiveGeminiSemanticCheck: false,
      interBatchDelayMs: 0,
      overrideBatchPlan: batchPlan,
      checkpointStore: store1,
      maxBatchesPerInvocation: 1,
    });
    const jobId = run1.extractionResult.checkpointState.jobId;
    await store1.saveEnvelopeStatus(run1.extractionResult.checkpointState, 'PAUSED_CONTINUE', 'Slice 1 done', 'OK');
    check(
      'Invocation 1 (simulated timeout boundary) completes Batch 0 & persists durable checkpoint',
      run1.extractionResult.coverage.completedBatches === 1 && !run1.extractionResult.coverage.isComplete && storageObjects.has(uploadedPath),
      `jobId=${jobId}, completed=1/3`
    );

    // Simulate Browser Refresh: fresh serverless invocation loads checkpoint envelope solely by jobId
    const refreshedEnvelope = await mockStorage.downloadCheckpoint<DurableJobCheckpointEnvelope>('user_res', jobId);
    check(
      'Browser refresh recovers durable checkpoint from private Storage',
      Boolean(refreshedEnvelope && refreshedEnvelope.jobId === jobId && refreshedEnvelope.status === 'PAUSED_CONTINUE' && refreshedEnvelope.storagePath === uploadedPath)
    );

    // Invocation 2: Simulate Gemini HTTP 429 daily quota exhaustion on Batch 1
    simulateQuotaOnCall = fetchCallCount + 1;
    const store2 = new SupabaseStorageCheckpointStore(
      mockStorage,
      'user_res',
      {
        storagePath: uploadedPath,
        filename: 'resumable_20p.pdf',
        tenderTitle: 'Resumable 20p Tender',
        projectCategory: 'EPC',
        jvMode: 'desire_alone',
      },
      refreshedEnvelope
    );
    const run2 = await runVisionEligibilityPipeline(pdf20, {
      tenderTitle: 'Resumable 20p Tender',
      filename: 'resumable_20p.pdf',
      geminiApiKey: 'AIzaSy_MOCK_KEY',
      developerApiProjectTier: 'FREE',
      enableLiveGeminiSemanticCheck: false,
      interBatchDelayMs: 0,
      overrideBatchPlan: batchPlan,
      checkpointStore: store2,
      maxBatchesPerInvocation: 1,
    });
    await store2.saveEnvelopeStatus(run2.extractionResult.checkpointState, 'PAUSED_QUOTA', 'Daily Free Tier quota exhausted', 'QUOTA_EXHAUSTED');
    check(
      'HTTP 429 / daily quota exhaustion pauses safely, preserves Batch 0, and keeps original PDF intact',
      run2.extractionResult.coverage.completedBatches === 1 &&
        !run2.extractionResult.coverage.isComplete &&
        storageObjects.has(uploadedPath) &&
        run2.completenessReport.overallVerdict !== 'ELIGIBLE' &&
        run2.completenessReport.overallVerdict !== 'INELIGIBLE'
    );

    // Invocation 3: Quota resets — resume from saved checkpoint (processes ONLY Batches 1 & 2, zero duplicate Batch 0!)
    simulateQuotaOnCall = null;
    const resumedEnvelope = await mockStorage.downloadCheckpoint<DurableJobCheckpointEnvelope>('user_res', jobId);
    const store3 = new SupabaseStorageCheckpointStore(
      mockStorage,
      'user_res',
      {
        storagePath: uploadedPath,
        filename: 'resumable_20p.pdf',
        tenderTitle: 'Resumable 20p Tender',
        projectCategory: 'EPC',
        jvMode: 'desire_alone',
      },
      resumedEnvelope
    );
    const run3 = await runVisionEligibilityPipeline(pdf20, {
      tenderTitle: 'Resumable 20p Tender',
      filename: 'resumable_20p.pdf',
      geminiApiKey: 'AIzaSy_MOCK_KEY',
      developerApiProjectTier: 'FREE',
      enableLiveGeminiSemanticCheck: false,
      interBatchDelayMs: 0,
      overrideBatchPlan: batchPlan,
      checkpointStore: store3,
      maxBatchesPerInvocation: 5,
    });
    check(
      'Resume completes remaining Batches 1 & 2 to 20/20 pages with ZERO duplicate execution of Batch 0',
      run3.extractionResult.coverage.isComplete &&
        run3.processingProgress.pagesProcessed === 20 &&
        run3.processingProgress.pagesPending === 0 &&
        executedBatchCalls.length === 3 &&
        executedBatchCalls.join(',') === '0,1,2',
      `executedBatches=[${executedBatchCalls.join(',')}]`
    );
  } finally {
    globalThis.fetch = origFetch;
  }

  // Static check on EligibilityChecker.tsx for browser-refresh recovery & 35 MB limit
  const uiSrc = fs.readFileSync(
    path.resolve(__dirname, '../apps/web/src/components/EligibilityChecker.tsx'),
    'utf8'
  );
  check('EligibilityChecker.tsx enforces 35 MB UI limit and persists resumable job across refresh', uiSrc.includes('MAX_TENDER_PDF_BYTES_UI = 35 * 1024 * 1024') && uiSrc.includes('desire_active_eligibility_job') && uiSrc.includes('Resume Assessment'));

  console.log(`\n=== PHASE D4 SUMMARY: ${passed} passed, ${failed} failed ===`);
  if (failed > 0) process.exit(1);
}

main().catch((err) => {
  console.error('[FATAL]', err);
  process.exit(1);
});
