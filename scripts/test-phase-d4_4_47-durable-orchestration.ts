/**
 * Phase D4.4.47 Offline Verification Suite — Durable Background Orchestration
 *
 * Individually tests Audit + all 23 Section-9 scenarios + Tests 24 & 25
 * (step-output payload cap & step-yield / step.sleep suspension safety) = 26 test cases.
 * Uses mocked Inngest step runtime, mocked atomic employee-scoped Storage, and mocked
 * Text/Vision Gemini boundaries. Zero live Gemini calls, zero live Supabase writes,
 * and zero interaction with live job job_3d4647a4716c.
 */

import * as assert from 'assert';
import * as fs from 'fs';
import * as path from 'path';
import { PDFDocument } from 'pdf-lib';

import {
  LOCK_RELEASE_SAFETY_MARGIN_MS,
  buildScopedCheckpointPath,
  buildScopedLockPath,
  buildScopedResultPath,
  buildScopedUploadPath,
  createScopedTenderStorageService,
  validateScopedStoragePath,
  type DurableJobCheckpointEnvelope,
  type JobLeaseRecord,
  type ScopedTenderStorageService,
} from '../apps/web/src/lib/new-eligibility/tenderStorageIsolation';
import { createInitialCheckpointState } from '../apps/web/src/lib/new-eligibility/extractionCheckpoint';
import {
  DURABLE_DEFAULT_LEASE_TTL_MS,
  DURABLE_STEP_MAX_RETRIES,
  DURABLE_STEP_REQUEST_TIMEOUT_MS,
  buildDurableBatchStepId,
  buildDurableFinalizeStepId,
  buildDurableWorkflowId,
  buildPersistedJobProgressView,
  buildStartEventIdempotencyKey,
  deriveDeterministicJobIdForPath,
  diagnoseInngestDurableConfig,
  executeDurableHybridExtractionWorkflow,
  handleDurableJobResultLookup,
  handleDurableJobStatusLookup,
  handleStartDurableExtractionRequest,
  mergeMonotonicCheckpointState,
  type DurableHybridStartEventData,
  type DurableStepRuntime,
} from '../apps/web/src/lib/new-eligibility/durableHybridOrchestration';
import { runHybridExtractionWorkflowHandler } from '../apps/web/src/inngest/hybridExtractionWorkflow';
import { runAutomaticAssessmentForDurableJob } from '../apps/web/src/lib/new-eligibility/visionEligibilityPipeline';
import { buildProgressSnapshotFromDurableJob } from '../apps/web/src/lib/new-eligibility/processingProgressTracker';
import { serve } from 'inngest/next';
import { Inngest } from 'inngest';
import { inngest } from '../apps/web/src/inngest/client';
import { extractionOrchestrator } from '../apps/web/src/inngest/orchestrator';
import { extractionBatchWorker } from '../apps/web/src/inngest/batchWorker';
import { hybridEligibilityExtractionWorkflow } from '../apps/web/src/inngest/hybridExtractionWorkflow';
import type { BatchPageRange, VisionBatchResult } from '../apps/web/src/lib/new-eligibility/geminiVisionClient';
import { calculateTokenCost } from '../apps/web/src/lib/new-eligibility/geminiVisionClient';

const MODEL = 'gemini-3.1-flash-lite';

let passed = 0;
let failed = 0;

async function runTest(name: string, fn: () => Promise<void> | void): Promise<void> {
  try {
    await fn();
    passed++;
    console.log(`  [PASS] ${name}`);
  } catch (err: any) {
    failed++;
    console.error(`  [FAIL] ${name}: ${err?.message || err}`);
    if (err?.stack) console.error(err.stack);
  }
}

async function createSyntheticPdf(pageCount: number): Promise<Buffer> {
  const doc = await PDFDocument.create();
  for (let i = 0; i < pageCount; i++) {
    doc.addPage([595, 842]);
  }
  const bytes = await doc.save();
  return Buffer.from(bytes);
}

class SimulatedInngestStepYield extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'SimulatedInngestStepYield';
  }
}

class MockScopedStorageHarness {
  public objects = new Map<string, Buffer>();
  public uploadCount = 0;
  public throwOnceOnUploadPattern: RegExp | null = null;
  public throwOnUploadPattern: RegExp | null = null;

  public createService(environment: 'preview' | 'production' = 'preview'): ScopedTenderStorageService {
    const self = this;
    const envPrefix = environment === 'production' ? 'uploads' : 'preview-uploads';

    return {
      environment,
      envPrefix,
      async createSignedUploadUrl(userId: string, filename: string) {
        const sp = buildScopedUploadPath({ userId, filename, vercelEnv: environment });
        return { signedUrl: `https://mock-storage.local/${sp}`, token: 'mock-tok', storagePath: sp };
      },
      async downloadUserObject(userId: string, rawPath: string) {
        const chk = validateScopedStoragePath({ userId, rawPath, vercelEnv: environment });
        if (!chk.ok) {
          const e: any = new Error(chk.reason || 'Forbidden');
          e.httpStatus = chk.status;
          throw e;
        }
        const buf = self.objects.get(chk.cleanPath);
        if (!buf) throw new Error(`Missing mock object: ${chk.cleanPath}`);
        return { buffer: Buffer.from(buf), cleanPath: chk.cleanPath };
      },
      async removeUserObject(userId: string, rawPath: string) {
        const chk = validateScopedStoragePath({ userId, rawPath, vercelEnv: environment });
        if (!chk.ok) return;
        self.objects.delete(chk.cleanPath);
      },
      async uploadCheckpoint(userId: string, jobId: string, payload: Record<string, unknown>) {
        const cpPath = buildScopedCheckpointPath({ userId, jobId, vercelEnv: environment });
        const chk = validateScopedStoragePath({ userId, rawPath: cpPath, vercelEnv: environment });
        if (!chk.ok) throw new Error(chk.reason || 'Forbidden checkpoint path');
        if (self.throwOnUploadPattern && self.throwOnUploadPattern.test(chk.cleanPath)) {
          throw new Error('Injected storage write failure before checkpoint persistence');
        }
        if (self.throwOnceOnUploadPattern && self.throwOnceOnUploadPattern.test(chk.cleanPath)) {
          self.throwOnceOnUploadPattern = null;
          throw new Error('Injected transient storage write failure before checkpoint persistence');
        }
        self.uploadCount++;
        self.objects.set(chk.cleanPath, Buffer.from(JSON.stringify(payload), 'utf8'));
        return chk.cleanPath;
      },
      async downloadCheckpoint<T = Record<string, unknown>>(userId: string, jobId: string): Promise<T | null> {
        const cpPath = buildScopedCheckpointPath({ userId, jobId, vercelEnv: environment });
        const chk = validateScopedStoragePath({ userId, rawPath: cpPath, vercelEnv: environment });
        if (!chk.ok) return null;
        const buf = self.objects.get(chk.cleanPath);
        if (!buf) return null;
        return JSON.parse(buf.toString('utf8')) as T;
      },
      async removeCheckpoint(userId: string, jobId: string) {
        const cpPath = buildScopedCheckpointPath({ userId, jobId, vercelEnv: environment });
        const chk = validateScopedStoragePath({ userId, rawPath: cpPath, vercelEnv: environment });
        if (!chk.ok) return;
        self.objects.delete(chk.cleanPath);
      },
      async uploadJobResult(userId: string, jobId: string, payload: Record<string, unknown>) {
        const resPath = buildScopedResultPath({ userId, jobId, vercelEnv: environment });
        const chk = validateScopedStoragePath({ userId, rawPath: resPath, vercelEnv: environment });
        if (!chk.ok) throw new Error(chk.reason || 'Forbidden result path');
        self.objects.set(chk.cleanPath, Buffer.from(JSON.stringify(payload), 'utf8'));
        return chk.cleanPath;
      },
      async downloadJobResult<T = Record<string, unknown>>(userId: string, jobId: string): Promise<T | null> {
        const resPath = buildScopedResultPath({ userId, jobId, vercelEnv: environment });
        const chk = validateScopedStoragePath({ userId, rawPath: resPath, vercelEnv: environment });
        if (!chk.ok) return null;
        const buf = self.objects.get(chk.cleanPath);
        if (!buf) return null;
        return JSON.parse(buf.toString('utf8')) as T;
      },
      async acquireJobLock(userId: string, jobId: string, lease: JobLeaseRecord) {
        const lkPath = buildScopedLockPath({ userId, jobId, vercelEnv: environment });
        const chk = validateScopedStoragePath({ userId, rawPath: lkPath, vercelEnv: environment });
        if (!chk.ok) throw new Error(chk.reason || 'Forbidden lock path');
        const existingBuf = self.objects.get(chk.cleanPath);
        if (existingBuf) {
          let existing: JobLeaseRecord | null = null;
          try {
            existing = JSON.parse(existingBuf.toString('utf8')) as JobLeaseRecord;
          } catch {
            existing = null;
          }
          if (existing && Date.parse(existing.leaseExpiresAt) > Date.now()) {
            return { acquired: false, status: 'ACTIVE_LEASE_HELD' as const, existingLease: existing };
          }
          return {
            acquired: false,
            status: 'STALE_LOCK_RECOVERY_REQUIRED' as const,
            existingLease: existing,
            message: 'Stale lock requires explicit recovery (no non-atomic delete).',
          };
        }
        self.objects.set(chk.cleanPath, Buffer.from(JSON.stringify(lease), 'utf8'));
        return { acquired: true, status: 'ACQUIRED' as const };
      },
      async releaseJobLock(userId: string, jobId: string, workerToken: string, options?: { safetyMarginMs?: number }) {
        const lkPath = buildScopedLockPath({ userId, jobId, vercelEnv: environment });
        const chk = validateScopedStoragePath({ userId, rawPath: lkPath, vercelEnv: environment });
        if (!chk.ok) return { released: false, reason: 'FORBIDDEN_LOCK_PATH' };
        const buf = self.objects.get(chk.cleanPath);
        if (!buf) return { released: false, reason: 'LOCK_ALREADY_ABSENT' };
        const existing = JSON.parse(buf.toString('utf8')) as JobLeaseRecord;
        if (existing?.workerToken !== workerToken) {
          return { released: false, reason: 'LOCK_OWNED_BY_ANOTHER_WORKER' };
        }
        const remainingMs = Date.parse(existing.leaseExpiresAt) - Date.now();
        if (remainingMs <= 0) {
          return { released: false, reason: 'LEASE_EXPIRED_BEFORE_RELEASE' };
        }
        const safetyMarginMs = Math.max(0, options?.safetyMarginMs ?? LOCK_RELEASE_SAFETY_MARGIN_MS);
        if (remainingMs < safetyMarginMs) {
          return { released: false, reason: 'LEASE_TOO_CLOSE_TO_EXPIRY_SKIPPED_REMOVE' };
        }
        self.objects.delete(chk.cleanPath);
        return { released: true, reason: 'RELEASED' };
      },
    };
  }
}

class ReplayableInngestStepHarness implements DurableStepRuntime {
  public memoized = new Map<string, any>();
  public executedStepIds: string[] = [];
  public sleeps: Array<{ id: string; durationMs: number }> = [];
  public afterRunHook: ((id: string, result: any) => void) | null = null;
  public yieldOnStepAfterMemoizePredicate: ((id: string) => boolean) | null = null;
  public yieldOnSleepPredicate: ((id: string) => boolean) | null = null;

  async run<T>(id: string, fn: () => Promise<T>): Promise<T> {
    if (this.memoized.has(id)) {
      return this.memoized.get(id) as T;
    }
    this.executedStepIds.push(id);
    const res = await fn();
    this.afterRunHook?.(id, res);
    this.memoized.set(id, res);
    if (this.yieldOnStepAfterMemoizePredicate?.(id)) {
      throw new SimulatedInngestStepYield(`Inngest yield after step ${id}`);
    }
    return res;
  }

  async sleep(id: string, durationMs: number): Promise<void> {
    if (this.memoized.has(id)) return;
    this.sleeps.push({ id, durationMs });
    this.memoized.set(id, true);
    if (this.yieldOnSleepPredicate?.(id)) {
      throw new SimulatedInngestStepYield(`Inngest sleep yield on ${id}`);
    }
  }
}

function makeVisionSuccess(
  range: BatchPageRange,
  pageNumbers: number[],
  clauses: VisionBatchResult['extracted_clauses'],
  scannedPages: number[] = []
): VisionBatchResult {
  const market = calculateTokenCost(MODEL, 900, 350, 0);
  return {
    batchIndex: range.batchIndex,
    startPage: range.startPage,
    endPage: range.endPage,
    pageNumbers,
    modelUsed: MODEL,
    finishReason: 'STOP',
    pages_processed: pageNumbers.map(p => ({
      page_number: p,
      is_scanned_or_degraded: scannedPages.includes(p),
      detected_category: 'FINANCIAL',
      has_tables: false,
      has_qualification_criteria: clauses.some(c => c.source_page === p),
      extracted_text_summary: `Vision extracted p.${p}`,
    })),
    structural_anchors: [],
    structured_tables: [],
    extracted_clauses: clauses,
    token_metrics: {
      promptTokenCount: 900,
      candidatesTokenCount: 350,
      thinkingTokenCount: 0,
      totalTokenCount: 1250,
      estimatedMarketValueUsd: market,
      payableCostUsd: 0,
      costUsd: market,
      latencyMs: 85,
    },
    attempts: [
      {
        attemptNumber: 1,
        model: MODEL,
        status: 'SUCCEEDED',
        promptTokens: 900,
        candidatesTokens: 350,
        thinkingTokens: 0,
        totalTokens: 1250,
        estimatedMarketValueUsd: market,
        payableCostUsd: 0,
        costUsd: market,
        latencyMs: 85,
        error: null,
      },
    ],
    status: scannedPages.length > 0 ? 'OCR_FALLBACK_REQUIRED' : 'SUCCESS',
    extractionMethod: 'GEMINI_VISION',
    ocrFallbackPages: scannedPages,
    errorMessage: null,
  };
}

function buildStartEvent(overrides: Partial<DurableHybridStartEventData> = {}): DurableHybridStartEventData {
  const environment = overrides.environment ?? 'preview';
  const userId = overrides.userId ?? 'EMP001';
  const jobId = overrides.jobId ?? 'job_test_001';
  const wfId = buildDurableWorkflowId({ environment, userId, jobId });
  return {
    workflowKey: wfId,
    idempotencyKey: buildStartEventIdempotencyKey({ environment, userId, jobId, triggerSequence: 1 }),
    jobId,
    userId,
    environment,
    storagePath: overrides.storagePath ?? `${environment === 'production' ? 'uploads' : 'preview-uploads'}/${userId}/tender.pdf`,
    filename: overrides.filename ?? 'tender.pdf',
    tenderTitle: overrides.tenderTitle ?? 'Water Supply Tender',
    projectCategory: overrides.projectCategory ?? 'EPC',
    jvMode: overrides.jvMode ?? 'desire_alone',
    ...overrides,
  };
}

function digitalFinText(amountCr: number, extra = ''): string {
  return `Clause 3.1 Financial Eligibility Requirement: The bidder must demonstrate Minimum Average Annual Financial Turnover of INR ${amountCr}.00 Crore over preceding 3 financial years. ${extra}`;
}

async function main() {
  console.log('\n=== Phase D4.4.47 + D4.4.49 + E2E Durable Background Orchestration Test Suite (52 Tests) ===\n');

  // ── 0. Audit & configuration check ─────────────────────────────────────────
  await runTest('0. Audit: Inngest endpoint, concurrency/idempotency config & unconfigured key detection', () => {
    const unconfigured = diagnoseInngestDurableConfig({});
    assert.strictEqual(unconfigured.configured, false);
    assert.strictEqual(unconfigured.mode, 'unconfigured');
    assert.deepStrictEqual(unconfigured.missingVars.sort(), ['INNGEST_EVENT_KEY', 'INNGEST_SIGNING_KEY']);

    const cloudReady = diagnoseInngestDurableConfig({
      INNGEST_EVENT_KEY: 'evt_dummy',
      INNGEST_SIGNING_KEY: 'sign_dummy',
    });
    assert.strictEqual(cloudReady.configured, true);
    assert.strictEqual(cloudReady.mode, 'cloud');

    const routeSrc = fs.readFileSync(
      path.join(__dirname, '..', 'apps', 'web', 'src', 'app', 'api', 'inngest', 'route.ts'),
      'utf8'
    );
    assert.ok(routeSrc.includes('hybridEligibilityExtractionWorkflow'));
    const wfSrc = fs.readFileSync(
      path.join(__dirname, '..', 'apps', 'web', 'src', 'inngest', 'hybridExtractionWorkflow.ts'),
      'utf8'
    );
    assert.ok(wfSrc.includes("limit: 1"));
    assert.ok(wfSrc.includes("key: 'event.data.workflowKey'"));
    assert.ok(wfSrc.includes("idempotency: 'event.data.idempotencyKey'"));
  });

  // ── 1. Authenticated start event ───────────────────────────────────────────
  await runTest('1. Authenticated start event accepts EMP001 scoped path and rejects missing/cross-user auth', async () => {
    const harness = new MockScopedStorageHarness();
    const storage = harness.createService('preview');
    const sp = 'preview-uploads/EMP001/170000_tender.pdf';
    harness.objects.set(sp, await createSyntheticPdf(1));

    await assert.rejects(
      executeDurableHybridExtractionWorkflow(
        buildStartEvent({ userId: '', storagePath: sp }),
        new ReplayableInngestStepHarness(),
        { storage, pacingDelayMs: 0 }
      ),
      /Authenticated userId/
    );

    await assert.rejects(
      executeDurableHybridExtractionWorkflow(
        buildStartEvent({ userId: 'EMP002', jobId: 'job_x', storagePath: sp }),
        new ReplayableInngestStepHarness(),
        { storage, pacingDelayMs: 0 }
      ),
      /Cross-user or out-of-scope/
    );

    const res = await executeDurableHybridExtractionWorkflow(
      buildStartEvent({ userId: 'EMP001', jobId: 'job_auth_1', storagePath: sp }),
      new ReplayableInngestStepHarness(),
      {
        storage,
        pacingDelayMs: 0,
        hybridOptions: {
          customPerPageExtractor: async () => [{ pageNumber: 1, text: digitalFinText(25) }],
          customTextBatchExecutor: async () => ({
            modelUsed: MODEL,
            rawJson: {
              needs_vision_escalation: false,
              pages_processed: [{ page_number: 1, is_scanned_or_degraded: false, detected_category: 'FINANCIAL', has_tables: false, has_qualification_criteria: true }],
              extracted_clauses: [{ criterion_id: 'FIN_1', criterion_type: 'FINANCIAL', source_page: 1, verbatim_quote: 'Minimum Average Annual Financial Turnover of INR 25.00 Crore', summary: 'Turnover INR 25 Cr', requirement_status: 'MANDATORY', extracted_numeric_value: 25, extracted_unit: 'Cr', confidence: 0.95 }],
            },
          }),
        },
      }
    );
    assert.strictEqual(res.outcome, 'EXTRACTION_COMPLETED');
    assert.strictEqual(res.finalized, true);
  });

  // ── 2. Duplicate start event ───────────────────────────────────────────────
  await runTest('2. Duplicate start event does zero duplicate Gemini calls or downstream runs', async () => {
    const harness = new MockScopedStorageHarness();
    const storage = harness.createService('preview');
    const sp = 'preview-uploads/EMP001/dup_start.pdf';
    harness.objects.set(sp, await createSyntheticPdf(1));

    let textCalls = 0;
    let downstreamCount = 0;
    const hybridOptions = {
      customPerPageExtractor: async () => [{ pageNumber: 1, text: digitalFinText(30) }],
      customTextBatchExecutor: async () => {
        textCalls++;
        return {
          modelUsed: MODEL,
          rawJson: {
            needs_vision_escalation: false,
            pages_processed: [{ page_number: 1, is_scanned_or_degraded: false, detected_category: 'FINANCIAL', has_tables: false, has_qualification_criteria: true }],
            extracted_clauses: [{ criterion_id: 'FIN_D2', criterion_type: 'FINANCIAL', source_page: 1, verbatim_quote: 'Minimum Average Annual Financial Turnover of INR 30.00 Crore', summary: 'Turnover Rs. 30 Cr', requirement_status: 'MANDATORY', extracted_numeric_value: 30, extracted_unit: 'Cr', confidence: 0.95 }],
          },
        };
      },
    };

    const evt = buildStartEvent({ jobId: 'job_dup_start_2', storagePath: sp });
    const r1 = await executeDurableHybridExtractionWorkflow(evt, new ReplayableInngestStepHarness(), {
      storage,
      pacingDelayMs: 0,
      hybridOptions,
      onDownstreamAssessment: async () => { downstreamCount++; },
    });
    const r2 = await executeDurableHybridExtractionWorkflow(evt, new ReplayableInngestStepHarness(), {
      storage,
      pacingDelayMs: 0,
      hybridOptions,
      onDownstreamAssessment: async () => { downstreamCount++; },
    });

    assert.strictEqual(r1.outcome, 'EXTRACTION_COMPLETED');
    assert.strictEqual(r2.outcome, 'EXTRACTION_COMPLETED');
    assert.strictEqual(textCalls, 1);
    assert.strictEqual(downstreamCount, 1);
  });

  // ── 3. Stable workflow identity ────────────────────────────────────────────
  await runTest('3. Stable deterministic workflowKey is bound to environment:userId:jobId', () => {
    const wf1 = buildDurableWorkflowId({ environment: 'preview', userId: 'EMP001', jobId: 'job_a' });
    const wf2 = buildDurableWorkflowId({ environment: 'preview', userId: 'EMP002', jobId: 'job_a' });
    const wf3 = buildDurableWorkflowId({ environment: 'production', userId: 'EMP001', jobId: 'job_a' });
    assert.strictEqual(wf1, 'preview:EMP001:job_a');
    assert.strictEqual(wf1, buildDurableWorkflowId({ environment: 'preview', userId: 'EMP001', jobId: 'job_a' }));
    assert.notStrictEqual(wf1, wf2);
    assert.notStrictEqual(wf1, wf3);
  });

  // ── 4. Stable batch-step identity ──────────────────────────────────────────
  await runTest('4. Stable batch step IDs encode workflowId, batchIndex, pages, mode & attempt', () => {
    const wf = 'preview:EMP001:job_step4';
    const s1 = buildDurableBatchStepId(wf, {
      batchIndex: 4,
      startPage: 10,
      endPage: 13,
      batchMode: 'TEXT_ONLY_SEMANTIC',
      escalatedFromText: false,
      attemptCount: 0,
    });
    const s2 = buildDurableBatchStepId(wf, {
      batchIndex: 4,
      startPage: 10,
      endPage: 13,
      batchMode: 'TEXT_ONLY_SEMANTIC',
      escalatedFromText: false,
      attemptCount: 0,
    });
    const sEsc = buildDurableBatchStepId(wf, {
      batchIndex: 4,
      startPage: 10,
      endPage: 13,
      batchMode: 'VISION_MULTIMODAL',
      escalatedFromText: true,
      attemptCount: 1,
    });
    assert.strictEqual(s1, s2);
    assert.strictEqual(s1, 'hybrid-batch:preview:EMP001:job_step4:b4:p10-13:TEXT_ONLY_SEMANTIC:a0');
    assert.notStrictEqual(s1, sEsc);
  });

  // ── 5. Text-only batch dispatch ────────────────────────────────────────────
  await runTest('5. Text-only batch dispatches via TEXT_ONLY_SEMANTIC with zero binary PDF/images', async () => {
    const harness = new MockScopedStorageHarness();
    const storage = harness.createService('preview');
    const sp = 'preview-uploads/EMP001/text_only_5.pdf';
    harness.objects.set(sp, await createSyntheticPdf(1));

    let sawText = false;
    let sawVision = false;
    const res = await executeDurableHybridExtractionWorkflow(
      buildStartEvent({ jobId: 'job_text_5', storagePath: sp }),
      new ReplayableInngestStepHarness(),
      {
        storage,
        pacingDelayMs: 0,
        hybridOptions: {
          customPerPageExtractor: async () => [{ pageNumber: 1, text: digitalFinText(35) }],
          customTextBatchExecutor: async (_in, payload) => {
            sawText = true;
            assert.strictEqual(payload.contents[0].parts.length, 1);
            assert.ok(!('inlineData' in (payload.contents[0].parts[0] as any)));
            return {
              modelUsed: MODEL,
              rawJson: {
                needs_vision_escalation: false,
                pages_processed: [{ page_number: 1, is_scanned_or_degraded: false, detected_category: 'FINANCIAL', has_tables: false, has_qualification_criteria: true }],
                extracted_clauses: [{ criterion_id: 'FIN_T5', criterion_type: 'FINANCIAL', source_page: 1, verbatim_quote: 'Minimum Average Annual Financial Turnover of INR 35.00 Crore', summary: 'Turnover INR 35 Cr', requirement_status: 'MANDATORY', extracted_numeric_value: 35, extracted_unit: 'Cr', confidence: 0.95 }],
              },
            };
          },
          customVisionBatchRunner: async (_b, range) => {
            sawVision = true;
            return makeVisionSuccess(range, [1], []);
          },
        },
      }
    );

    assert.strictEqual(sawText, true);
    assert.strictEqual(sawVision, false);
    assert.strictEqual(res.outcome, 'EXTRACTION_COMPLETED');
  });

  // ── 6. Vision batch dispatch ───────────────────────────────────────────────
  await runTest('6. Vision batch dispatches scanned pages via VISION_MULTIMODAL cleanly', async () => {
    const harness = new MockScopedStorageHarness();
    const storage = harness.createService('preview');
    const sp = 'preview-uploads/EMP001/vision_only_6.pdf';
    harness.objects.set(sp, await createSyntheticPdf(1));

    let sawVision = false;
    const res = await executeDurableHybridExtractionWorkflow(
      buildStartEvent({ jobId: 'job_vision_6', storagePath: sp }),
      new ReplayableInngestStepHarness(),
      {
        storage,
        pacingDelayMs: 0,
        hybridOptions: {
          customPerPageExtractor: async () => [{ pageNumber: 1, text: '' }],
          customVisionBatchRunner: async (_b, range) => {
            sawVision = true;
            return makeVisionSuccess(range, [1], [
              { criterion_type: 'TECHNICAL', source_page: 1, verbatim_quote: 'Similar work 12 MLD WTP executed', summary: '12 MLD WTP', materiality: 'MANDATORY', confidence: 0.91 },
            ]);
          },
        },
      }
    );

    assert.strictEqual(sawVision, true);
    assert.strictEqual(res.outcome, 'EXTRACTION_COMPLETED');
    assert.strictEqual(res.consolidated?.clauses[0].criterion_type, 'TECHNICAL');
  });

  // ── 7. Text-to-Vision escalation ───────────────────────────────────────────
  await runTest('7. Text-to-Vision escalation stays within the same durable job without duplicating work', async () => {
    const harness = new MockScopedStorageHarness();
    const storage = harness.createService('preview');
    const sp = 'preview-uploads/EMP001/esc_7.pdf';
    harness.objects.set(sp, await createSyntheticPdf(2));

    let textCalls = 0;
    let visionCalls = 0;
    let visionPages: number[] = [];
    const res = await executeDurableHybridExtractionWorkflow(
      buildStartEvent({ jobId: 'job_esc_7', storagePath: sp }),
      new ReplayableInngestStepHarness(),
      {
        storage,
        pacingDelayMs: 0,
        hybridOptions: {
          customPerPageExtractor: async () => [
            { pageNumber: 1, text: digitalFinText(40) },
            { pageNumber: 2, text: 'Clause 4.1 Technical schedule contains broken OCR symbols requiring visual inspection of table columns and values.' },
          ],
          customTextBatchExecutor: async input => {
            textCalls++;
            if (input.pageNumbers.includes(2)) {
              return {
                modelUsed: MODEL,
                rawJson: {
                  needs_vision_escalation: true,
                  escalation_reason: 'Ambiguous table columns in text layer',
                  escalation_pages: [2],
                  pages_processed: [],
                  extracted_clauses: [],
                },
              };
            }
            return {
              modelUsed: MODEL,
              rawJson: {
                needs_vision_escalation: false,
                pages_processed: [{ page_number: 1, is_scanned_or_degraded: false, detected_category: 'FINANCIAL', has_tables: false, has_qualification_criteria: true }],
                extracted_clauses: [{ criterion_id: 'FIN_7', criterion_type: 'FINANCIAL', source_page: 1, verbatim_quote: 'Minimum Average Annual Financial Turnover of INR 40.00 Crore', summary: 'Turnover INR 40 Cr', requirement_status: 'MANDATORY', extracted_numeric_value: 40, extracted_unit: 'Cr', confidence: 0.95 }],
              },
            };
          },
          customVisionBatchRunner: async (_b, range) => {
            visionCalls++;
            const pgs = range.pageNumbers || [2];
            visionPages = [...pgs];
            return makeVisionSuccess(range, pgs, [
              { criterion_type: 'TECHNICAL', source_page: 2, verbatim_quote: 'Pipeline 18 km verified visually', summary: 'Pipeline 18 km', materiality: 'MANDATORY', confidence: 0.92 },
            ]);
          },
        },
      }
    );

    assert.strictEqual(textCalls, 2);
    assert.strictEqual(visionCalls, 1);
    assert.deepStrictEqual(visionPages, [2]);
    assert.strictEqual(res.outcome, 'EXTRACTION_COMPLETED');
    assert.strictEqual(res.consolidated?.clauses.length, 2);
  });

  // ── 8. Sequential processing and concurrency guard ─────────────────────────
  await runTest('8. Atomic Storage lease prevents two concurrent workers from executing the same job', async () => {
    const harness = new MockScopedStorageHarness();
    const storage = harness.createService('preview');
    const sp = 'preview-uploads/EMP001/conc_8.pdf';
    harness.objects.set(sp, await createSyntheticPdf(1));

    await storage.acquireJobLock!('EMP001', 'job_conc_8', {
      jobId: 'job_conc_8',
      userId: 'EMP001',
      environment: 'preview',
      workflowId: 'preview:EMP001:job_conc_8',
      workerToken: 'active-worker-1',
      acquiredAt: new Date().toISOString(),
      leaseExpiresAt: new Date(Date.now() + 120_000).toISOString(),
    });

    let geminiCalls = 0;
    const res = await executeDurableHybridExtractionWorkflow(
      buildStartEvent({ jobId: 'job_conc_8', storagePath: sp }),
      new ReplayableInngestStepHarness(),
      {
        storage,
        pacingDelayMs: 0,
        hybridOptions: {
          customPerPageExtractor: async () => [{ pageNumber: 1, text: digitalFinText(20) }],
          customTextBatchExecutor: async () => {
            geminiCalls++;
            return { rawJson: { pages_processed: [], extracted_clauses: [] } };
          },
        },
      }
    );

    assert.strictEqual(res.outcome, 'SKIPPED_ACTIVE_LEASE');
    assert.strictEqual(geminiCalls, 0);
  });

  // ── 9. Checkpoint recovery after worker interruption (Text + Vision crashes) ─
  await runTest('9. Worker interruption mid-workflow preserves completed Text batch and resumes Vision batch', async () => {
    const harness = new MockScopedStorageHarness();
    const storage = harness.createService('preview');
    const sp = 'preview-uploads/EMP001/crash_9.pdf';
    harness.objects.set(sp, await createSyntheticPdf(2));

    let textCalls = 0;
    const evt = buildStartEvent({ jobId: 'job_crash_9', storagePath: sp });
    const opts = {
      customPerPageExtractor: async () => [
        { pageNumber: 1, text: digitalFinText(28) },
        { pageNumber: 2, text: '' },
      ],
      customTextBatchExecutor: async () => {
        textCalls++;
        return {
          modelUsed: MODEL,
          rawJson: {
            needs_vision_escalation: false,
            pages_processed: [{ page_number: 1, is_scanned_or_degraded: false, detected_category: 'FINANCIAL', has_tables: false, has_qualification_criteria: true }],
            extracted_clauses: [{ criterion_id: 'FIN_9', criterion_type: 'FINANCIAL', source_page: 1, verbatim_quote: 'Minimum Average Annual Financial Turnover of INR 28.00 Crore', summary: 'Turnover INR 28 Cr', requirement_status: 'MANDATORY', extracted_numeric_value: 28, extracted_unit: 'Cr', confidence: 0.95 }],
          },
        };
      },
    };

    await assert.rejects(
      executeDurableHybridExtractionWorkflow(evt, new ReplayableInngestStepHarness(), {
        storage,
        pacingDelayMs: 0,
        hybridOptions: {
          ...opts,
          customVisionBatchRunner: async () => {
            throw new Error('WORKER_CRASH_ON_VISION');
          },
        },
      }),
      /WORKER_CRASH_ON_VISION/
    );

    const resumed = await executeDurableHybridExtractionWorkflow(evt, new ReplayableInngestStepHarness(), {
      storage,
      pacingDelayMs: 0,
      hybridOptions: {
        ...opts,
        customVisionBatchRunner: async (_b, range) =>
          makeVisionSuccess(range, [2], [
            { criterion_type: 'TECHNICAL', source_page: 2, verbatim_quote: 'Recovered Vision Page 2', summary: 'Vision p.2', materiality: 'MANDATORY', confidence: 0.9 },
          ]),
      },
    });

    assert.strictEqual(textCalls, 1);
    assert.strictEqual(resumed.outcome, 'EXTRACTION_COMPLETED');
    assert.strictEqual(resumed.consolidated?.clauses.length, 2);
  });

  // ── 10. Recovery after Gemini response BEFORE checkpoint persistence ───────
  await runTest('10. Crash after Gemini responds BEFORE checkpoint write safely retries step and persists once', async () => {
    const harness = new MockScopedStorageHarness();
    const storage = harness.createService('preview');
    const sp = 'preview-uploads/EMP001/pre_save_10.pdf';
    harness.objects.set(sp, await createSyntheticPdf(1));

    let geminiCalls = 0;
    const evt = buildStartEvent({ jobId: 'job_presave_10', storagePath: sp });
    const opts = {
      customPerPageExtractor: async () => [{ pageNumber: 1, text: digitalFinText(32) }],
      customTextBatchExecutor: async () => {
        geminiCalls++;
        if (geminiCalls === 1) {
          // Simulate storage failure occurring right after Gemini responds on Batch 0
          harness.throwOnceOnUploadPattern = /checkpoints\/job_presave_10\.json/;
        }
        return {
          modelUsed: MODEL,
          rawJson: {
            needs_vision_escalation: false,
            pages_processed: [{ page_number: 1, is_scanned_or_degraded: false, detected_category: 'FINANCIAL', has_tables: false, has_qualification_criteria: true }],
            extracted_clauses: [{ criterion_id: 'FIN_10', criterion_type: 'FINANCIAL', source_page: 1, verbatim_quote: 'Minimum Average Annual Financial Turnover of INR 32.00 Crore', summary: 'Turnover INR 32 Cr', requirement_status: 'MANDATORY', extracted_numeric_value: 32, extracted_unit: 'Cr', confidence: 0.95 }],
          },
        };
      },
    };

    await assert.rejects(
      executeDurableHybridExtractionWorkflow(evt, new ReplayableInngestStepHarness(), {
        storage,
        pacingDelayMs: 0,
        hybridOptions: opts,
      }),
      /Injected transient storage write failure before checkpoint persistence/
    );
    assert.strictEqual(geminiCalls, 1);

    // Replay recovers from uncommitted checkpoint and persists exactly once
    const r2 = await executeDurableHybridExtractionWorkflow(evt, new ReplayableInngestStepHarness(), {
      storage,
      pacingDelayMs: 0,
      hybridOptions: opts,
    });
    assert.strictEqual(geminiCalls, 2);
    assert.strictEqual(r2.outcome, 'EXTRACTION_COMPLETED');
    assert.strictEqual(r2.consolidated?.clauses.length, 1);
  });

  // ── 11. Recovery after checkpoint persistence BEFORE step acknowledgement ────
  await runTest('11. Crash AFTER checkpoint save BEFORE step ack skips Gemini via CHECKPOINT_REUSED on replay', async () => {
    const harness = new MockScopedStorageHarness();
    const storage = harness.createService('preview');
    const sp = 'preview-uploads/EMP001/post_save_11.pdf';
    harness.objects.set(sp, await createSyntheticPdf(1));

    let geminiCalls = 0;
    const evt = buildStartEvent({ jobId: 'job_postsave_11', storagePath: sp });
    const opts = {
      customPerPageExtractor: async () => [{ pageNumber: 1, text: digitalFinText(33) }],
      customTextBatchExecutor: async () => {
        geminiCalls++;
        return {
          modelUsed: MODEL,
          rawJson: {
            needs_vision_escalation: false,
            pages_processed: [{ page_number: 1, is_scanned_or_degraded: false, detected_category: 'FINANCIAL', has_tables: false, has_qualification_criteria: true }],
            extracted_clauses: [{ criterion_id: 'FIN_11', criterion_type: 'FINANCIAL', source_page: 1, verbatim_quote: 'Minimum Average Annual Financial Turnover of INR 33.00 Crore', summary: 'Turnover INR 33 Cr', requirement_status: 'MANDATORY', extracted_numeric_value: 33, extracted_unit: 'Cr', confidence: 0.95 }],
          },
        };
      },
    };

    const step1 = new ReplayableInngestStepHarness();
    step1.afterRunHook = id => {
      if (id.includes(':b0:')) {
        throw new Error('SIMULATED_CRASH_BEFORE_INNGEST_ACK');
      }
    };

    await assert.rejects(
      executeDurableHybridExtractionWorkflow(evt, step1, { storage, pacingDelayMs: 0, hybridOptions: opts }),
      /SIMULATED_CRASH_BEFORE_INNGEST_ACK/
    );
    assert.strictEqual(geminiCalls, 1);

    // Fresh worker replay with ZERO step memoization -> checkpoint already has Batch 0 COMPLETED!
    const r2 = await executeDurableHybridExtractionWorkflow(evt, new ReplayableInngestStepHarness(), {
      storage,
      pacingDelayMs: 0,
      hybridOptions: opts,
    });
    assert.strictEqual(geminiCalls, 1);
    assert.strictEqual(r2.outcome, 'EXTRACTION_COMPLETED');
    assert.strictEqual(r2.consolidated?.clauses.length, 1);
  });

  // ── 12. Durable rate-limit waiting ─────────────────────────────────────────
  await runTest('12. Transient 429 RPM rate limit triggers durable step.sleep with retryAfterMs & resumes', async () => {
    const harness = new MockScopedStorageHarness();
    const storage = harness.createService('preview');
    const sp = 'preview-uploads/EMP001/rpm_12.pdf';
    harness.objects.set(sp, await createSyntheticPdf(1));

    let calls = 0;
    const stepHarness = new ReplayableInngestStepHarness();
    const res = await executeDurableHybridExtractionWorkflow(
      buildStartEvent({ jobId: 'job_rpm_12', storagePath: sp }),
      stepHarness,
      {
        storage,
        pacingDelayMs: 0,
        hybridOptions: {
          maxRetries: 0,
          customPerPageExtractor: async () => [{ pageNumber: 1, text: digitalFinText(15) }],
          customTextBatchExecutor: async () => {
            calls++;
            if (calls === 1) {
              return { httpStatus: 429, errorMessage: 'RPM limit exceeded. Retry in 7s.', retryAfterMs: 7000 };
            }
            return {
              modelUsed: MODEL,
              rawJson: {
                needs_vision_escalation: false,
                pages_processed: [{ page_number: 1, is_scanned_or_degraded: false, detected_category: 'FINANCIAL', has_tables: false, has_qualification_criteria: true }],
                extracted_clauses: [{ criterion_id: 'FIN_12', criterion_type: 'FINANCIAL', source_page: 1, verbatim_quote: 'Minimum Average Annual Financial Turnover of INR 15.00 Crore', summary: 'Turnover INR 15 Cr', requirement_status: 'MANDATORY', extracted_numeric_value: 15, extracted_unit: 'Cr', confidence: 0.94 }],
              },
            };
          },
        },
      }
    );

    assert.strictEqual(res.outcome, 'EXTRACTION_COMPLETED');
    assert.strictEqual(calls, 2);
    assert.strictEqual(stepHarness.sleeps.length, 1);
    assert.strictEqual(stepHarness.sleeps[0].durationMs, 7000);
  });

  // ── 13. Daily quota pause & later continuation ─────────────────────────────
  await runTest('13. Daily quota exhaustion (PAUSED_QUOTA) preserves completed work & resumes cleanly later', async () => {
    const harness = new MockScopedStorageHarness();
    const storage = harness.createService('preview');
    const sp = 'preview-uploads/EMP001/rpd_13.pdf';
    harness.objects.set(sp, await createSyntheticPdf(2));

    let visionCalls = 0;
    const evt = buildStartEvent({ jobId: 'job_rpd_13', storagePath: sp });
    const textFn = async () => ({
      modelUsed: MODEL,
      rawJson: {
        needs_vision_escalation: false,
        pages_processed: [{ page_number: 1, is_scanned_or_degraded: false, detected_category: 'FINANCIAL', has_tables: false, has_qualification_criteria: true }],
        extracted_clauses: [{ criterion_id: 'FIN_13', criterion_type: 'FINANCIAL', source_page: 1, verbatim_quote: 'Turnover INR 22.00 Crore', summary: 'Turnover 22 Cr', requirement_status: 'MANDATORY', extracted_numeric_value: 22, extracted_unit: 'Cr', confidence: 0.95 }],
      },
    });

    const r1 = await executeDurableHybridExtractionWorkflow(evt, new ReplayableInngestStepHarness(), {
      storage,
      pacingDelayMs: 0,
      hybridOptions: {
        customPerPageExtractor: async () => [{ pageNumber: 1, text: digitalFinText(22) }, { pageNumber: 2, text: '' }],
        customTextBatchExecutor: textFn,
        customVisionBatchRunner: async (_b, range) => {
          visionCalls++;
          return {
            batchIndex: range.batchIndex,
            startPage: range.startPage,
            endPage: range.endPage,
            pageNumbers: [2],
            modelUsed: MODEL,
            finishReason: 'STOP',
            pages_processed: [],
            structural_anchors: [],
            structured_tables: [],
            extracted_clauses: [],
            token_metrics: { promptTokenCount: 0, candidatesTokenCount: 0, thinkingTokenCount: 0, totalTokenCount: 0, estimatedMarketValueUsd: 0, payableCostUsd: 0, costUsd: 0, latencyMs: 40 },
            attempts: [{ attemptNumber: 1, model: MODEL, status: 'RATE_LIMITED', promptTokens: 0, candidatesTokens: 0, thinkingTokens: 0, totalTokens: 0, estimatedMarketValueUsd: 0, payableCostUsd: 0, costUsd: 0, latencyMs: 40, error: 'Daily RPD exhausted' }],
            status: 'RATE_LIMITED',
            quotaKind: 'HARD_QUOTA_EXHAUSTED',
            recommendedPauseStatus: 'PAUSED_QUOTA',
            recommendedRetryAfterMs: 3_600_000,
            ocrFallbackPages: [],
            errorMessage: 'Daily RPD exhausted',
          };
        },
      },
    });

    assert.strictEqual(r1.outcome, 'PAUSED_QUOTA');
    assert.strictEqual(visionCalls, 1);
    assert.strictEqual(r1.progress?.completed_batches, 1);
    assert.ok(r1.progress?.next_retry_at != null);

    const r2 = await executeDurableHybridExtractionWorkflow(evt, new ReplayableInngestStepHarness(), {
      storage,
      pacingDelayMs: 0,
      hybridOptions: {
        customPerPageExtractor: async () => [],
        customVisionBatchRunner: async (_b, range) =>
          makeVisionSuccess(range, [2], [
            { criterion_type: 'TECHNICAL', source_page: 2, verbatim_quote: 'Completed 10 MLD STP', summary: '10 MLD STP', materiality: 'MANDATORY', confidence: 0.91 },
          ]),
      },
    });
    assert.strictEqual(r2.outcome, 'EXTRACTION_COMPLETED');
    assert.strictEqual(r2.consolidated?.clauses.length, 2);
  });

  // ── 14. Duplicate batch delivery without duplicate criteria ────────────────
  await runTest('14. Duplicate batch delivery & monotonic merge never duplicate criteria or page counts', () => {
    const baseState = createInitialCheckpointState({
      jobId: 'job_dup_batch_14',
      documentSha256: 'sha_dup_batch_14',
      filename: 'dup.pdf',
      totalPages: 2,
      batches: [
        { batchIndex: 0, pageNumbers: [1], startPage: 1, endPage: 1, overlapPages: [], priority: 'STANDARD', reason: 'b0' },
        { batchIndex: 1, pageNumbers: [2], startPage: 2, endPage: 2, overlapPages: [], priority: 'STANDARD', reason: 'b1' },
      ],
    });
    baseState.batches[0].status = 'COMPLETED';
    baseState.pageDispositions[1] = 'RELEVANT';
    baseState.extractedClauses.push({
      _batchIndex: 0,
      criterion_id: 'FIN_14',
      criterion_type: 'FINANCIAL',
      source_page: 1,
      verbatim_quote: 'Existing clause Rs 10 Cr',
      summary: 'Existing',
      materiality: 'MANDATORY',
      confidence: 0.9,
    });

    const stale = JSON.parse(JSON.stringify(baseState));
    stale.batches[0].status = 'PENDING';
    stale.pageDispositions[1] = 'PENDING';

    const merged = mergeMonotonicCheckpointState(baseState, stale);
    assert.strictEqual(merged.batches[0].status, 'COMPLETED');
    assert.strictEqual(merged.pageDispositions[1], 'RELEVANT');
    assert.strictEqual(merged.extractedClauses.length, 1);
  });

  // ── 15. Browser-independent workflow continuation ──────────────────────────
  await runTest('15. Browser-independent background execution persists accurate status retrievable later', async () => {
    const harness = new MockScopedStorageHarness();
    const storage = harness.createService('preview');
    const sp = 'preview-uploads/EMP001/browser_15.pdf';
    harness.objects.set(sp, await createSyntheticPdf(2));

    const evt = buildStartEvent({ jobId: 'job_browser_15', storagePath: sp });
    const opts = {
      customPerPageExtractor: async () => [{ pageNumber: 1, text: digitalFinText(12) }, { pageNumber: 2, text: '' }],
      customTextBatchExecutor: async () => ({
        modelUsed: MODEL,
        rawJson: {
          needs_vision_escalation: false,
          pages_processed: [{ page_number: 1, is_scanned_or_degraded: false, detected_category: 'FINANCIAL', has_tables: false, has_qualification_criteria: true }],
          extracted_clauses: [{ criterion_id: 'FIN_15', criterion_type: 'FINANCIAL', source_page: 1, verbatim_quote: 'Turnover INR 12.00 Crore', summary: 'Turnover 12 Cr', requirement_status: 'MANDATORY', extracted_numeric_value: 12, extracted_unit: 'Cr', confidence: 0.95 }],
        },
      }),
      customVisionBatchRunner: async (_b, range) =>
        makeVisionSuccess(range, [2], [
          { criterion_type: 'TECHNICAL', source_page: 2, verbatim_quote: 'Pipeline 10 km executed', summary: 'Pipeline 10 km', materiality: 'MANDATORY', confidence: 0.9 },
        ]),
    };

    await executeDurableHybridExtractionWorkflow(evt, new ReplayableInngestStepHarness(), {
      storage,
      pacingDelayMs: 0,
      maxStepsPerRun: 1,
      hybridOptions: opts,
    });

    const midEnv = await storage.downloadCheckpoint<DurableJobCheckpointEnvelope>('EMP001', 'job_browser_15');
    const midView = buildPersistedJobProgressView(midEnv!);
    assert.strictEqual(midView.pages_extracted_successfully, 1);
    assert.strictEqual(midView.pages_pending, 1);
    assert.strictEqual(midView.downstream_assessment_eligible, false);

    await executeDurableHybridExtractionWorkflow(evt, new ReplayableInngestStepHarness(), {
      storage,
      pacingDelayMs: 0,
      hybridOptions: opts,
    });
    const finalEnv = await storage.downloadCheckpoint<DurableJobCheckpointEnvelope>('EMP001', 'job_browser_15');
    const finalView = buildPersistedJobProgressView(finalEnv!);
    assert.strictEqual(finalView.workflow_status, 'EXTRACTION_COMPLETED');
    assert.strictEqual(finalView.pages_extracted_successfully, 2);
    assert.strictEqual(finalView.downstream_assessment_eligible, true);
  });

  // ── 16. Ownership isolation across two employees ───────────────────────────
  await runTest('16. Ownership isolation blocks cross-employee job read, checkpoint read & path access', async () => {
    const harness = new MockScopedStorageHarness();
    const storage = harness.createService('preview');
    const spEmp1 = 'preview-uploads/EMP001/private_emp1.pdf';
    harness.objects.set(spEmp1, await createSyntheticPdf(1));

    await storage.uploadCheckpoint('EMP001', 'job_priv_16', {
      jobId: 'job_priv_16',
      userId: 'EMP001',
      environment: 'preview',
      storagePath: spEmp1,
      filename: 'private_emp1.pdf',
      tenderTitle: 'EMP001 Private',
      projectCategory: 'EPC',
      jvMode: 'desire_alone',
      status: 'READING',
      pauseReason: null,
      quotaState: 'OK',
      checkpointState: createInitialCheckpointState({
        jobId: 'job_priv_16',
        documentSha256: 'sha_priv_16',
        filename: 'private_emp1.pdf',
        totalPages: 1,
        batches: [{ batchIndex: 0, pageNumbers: [1], startPage: 1, endPage: 1, overlapPages: [], priority: 'STANDARD', reason: 'b0' }],
      }),
      updatedAt: new Date().toISOString(),
    });

    // EMP002 cannot download EMP001's checkpoint even with identical jobId
    const emp2Lookup = await storage.downloadCheckpoint('EMP002', 'job_priv_16');
    assert.strictEqual(emp2Lookup, null);
    assert.strictEqual(validateScopedStoragePath({ userId: 'EMP002', rawPath: spEmp1, vercelEnv: 'preview' }).ok, false);
  });

  // ── 17. SHA-256 collision across different employee scopes ─────────────────
  await runTest('17. Identical SHA-256 PDF uploaded by EMP001 & EMP002 creates completely isolated checkpoints', async () => {
    const harness = new MockScopedStorageHarness();
    const storage = harness.createService('preview');
    const identicalPdf = await createSyntheticPdf(1);
    const spEmp1 = 'preview-uploads/EMP001/shared_sha.pdf';
    const spEmp2 = 'preview-uploads/EMP002/shared_sha.pdf';
    harness.objects.set(spEmp1, identicalPdf);
    harness.objects.set(spEmp2, identicalPdf);

    let callCounter = 0;
    const hybridOptions = {
      customPerPageExtractor: async () => [{ pageNumber: 1, text: digitalFinText(19) }],
      customTextBatchExecutor: async () => {
        callCounter++;
        return {
          modelUsed: MODEL,
          rawJson: {
            needs_vision_escalation: false,
            pages_processed: [{ page_number: 1, is_scanned_or_degraded: false, detected_category: 'FINANCIAL', has_tables: false, has_qualification_criteria: true }],
            extracted_clauses: [{ criterion_id: `FIN_17_${callCounter}`, criterion_type: 'FINANCIAL', source_page: 1, verbatim_quote: 'Minimum Average Annual Financial Turnover of INR 19.00 Crore', summary: 'Turnover INR 19 Cr', requirement_status: 'MANDATORY', extracted_numeric_value: 19, extracted_unit: 'Cr', confidence: 0.95 }],
          },
        };
      },
    };

    const r1 = await executeDurableHybridExtractionWorkflow(
      buildStartEvent({ userId: 'EMP001', jobId: 'job_sha_col', storagePath: spEmp1 }),
      new ReplayableInngestStepHarness(),
      { storage, pacingDelayMs: 0, hybridOptions }
    );
    const r2 = await executeDurableHybridExtractionWorkflow(
      buildStartEvent({ userId: 'EMP002', jobId: 'job_sha_col', storagePath: spEmp2 }),
      new ReplayableInngestStepHarness(),
      { storage, pacingDelayMs: 0, hybridOptions }
    );

    assert.strictEqual(callCounter, 2);
    assert.notStrictEqual(r1.workflowId, r2.workflowId);
    const env1 = await storage.downloadCheckpoint<DurableJobCheckpointEnvelope>('EMP001', 'job_sha_col');
    const env2 = await storage.downloadCheckpoint<DurableJobCheckpointEnvelope>('EMP002', 'job_sha_col');
    assert.strictEqual(env1?.checkpointState.documentSha256, env2?.checkpointState.documentSha256);
    assert.strictEqual(env1?.userId, 'EMP001');
    assert.strictEqual(env2?.userId, 'EMP002');
  });

  // ── 18. Finalization runs once only ────────────────────────────────────────
  await runTest('18. Finalization & downstream Stages 5-9 run strictly once across replays', async () => {
    const harness = new MockScopedStorageHarness();
    const storage = harness.createService('preview');
    const sp = 'preview-uploads/EMP001/fin_once_18.pdf';
    harness.objects.set(sp, await createSyntheticPdf(1));

    let downstreamRuns = 0;
    const evt = buildStartEvent({ jobId: 'job_fin_18', storagePath: sp });
    const deps = {
      storage,
      pacingDelayMs: 0,
      hybridOptions: {
        customPerPageExtractor: async () => [{ pageNumber: 1, text: digitalFinText(42) }],
        customTextBatchExecutor: async () => ({
          modelUsed: MODEL,
          rawJson: {
            needs_vision_escalation: false,
            pages_processed: [{ page_number: 1, is_scanned_or_degraded: false, detected_category: 'FINANCIAL', has_tables: false, has_qualification_criteria: true }],
            extracted_clauses: [{ criterion_id: 'FIN_18', criterion_type: 'FINANCIAL', source_page: 1, verbatim_quote: 'Minimum Average Annual Financial Turnover of INR 42.00 Crore', summary: 'Turnover Rs. 42 Cr', requirement_status: 'MANDATORY', extracted_numeric_value: 42, extracted_unit: 'Cr', confidence: 0.96 }],
          },
        }),
      },
      onDownstreamAssessment: async () => { downstreamRuns++; },
    };

    const r1 = await executeDurableHybridExtractionWorkflow(evt, new ReplayableInngestStepHarness(), deps);
    const r2 = await executeDurableHybridExtractionWorkflow(evt, new ReplayableInngestStepHarness(), deps);
    assert.strictEqual(r1.outcome, 'EXTRACTION_COMPLETED');
    assert.strictEqual(r2.outcome, 'EXTRACTION_COMPLETED');
    assert.strictEqual(downstreamRuns, 1);
    assert.deepStrictEqual(r1.progress?.finalized_summary?.finalizedOrder, ['Financial', 'Technical', 'Others']);
  });

  // ── 19. Incomplete coverage blocks finalization and stages 5-9 ─────────────
  await runTest('19. Incomplete coverage blocks finalization and keeps downstreamAssessmentEligible false', async () => {
    const harness = new MockScopedStorageHarness();
    const storage = harness.createService('preview');
    const sp = 'preview-uploads/EMP001/incomp_19.pdf';
    harness.objects.set(sp, await createSyntheticPdf(2));

    let downstreamRuns = 0;
    const res = await executeDurableHybridExtractionWorkflow(
      buildStartEvent({ jobId: 'job_incomp_19', storagePath: sp }),
      new ReplayableInngestStepHarness(),
      {
        storage,
        pacingDelayMs: 0,
        maxStepsPerRun: 1, // leaves page 2 pending
        hybridOptions: {
          customPerPageExtractor: async () => [{ pageNumber: 1, text: digitalFinText(15) }, { pageNumber: 2, text: '' }],
          customTextBatchExecutor: async () => ({
            modelUsed: MODEL,
            rawJson: {
              needs_vision_escalation: false,
              pages_processed: [{ page_number: 1, is_scanned_or_degraded: false, detected_category: 'FINANCIAL', has_tables: false, has_qualification_criteria: true }],
              extracted_clauses: [{ criterion_id: 'FIN_19', criterion_type: 'FINANCIAL', source_page: 1, verbatim_quote: 'Minimum Average Annual Financial Turnover of INR 15.00 Crore', summary: 'Turnover 15 Cr', requirement_status: 'MANDATORY', extracted_numeric_value: 15, extracted_unit: 'Cr', confidence: 0.94 }],
            },
          }),
        },
        onDownstreamAssessment: async () => { downstreamRuns++; },
      }
    );

    assert.strictEqual(res.outcome, 'RETRY_PENDING');
    assert.strictEqual(res.finalized, false);
    assert.strictEqual(res.downstreamAssessmentEligible, false);
    assert.strictEqual(downstreamRuns, 0);
  });

  // ── 20. Human-review-required pages remain unresolved ──────────────────────
  await runTest('20. Unreadable / human-review-required pages stay visible and block false completion', async () => {
    const harness = new MockScopedStorageHarness();
    const storage = harness.createService('preview');
    const sp = 'preview-uploads/EMP001/hr_20.pdf';
    harness.objects.set(sp, await createSyntheticPdf(2));

    let downstreamRuns = 0;
    const res = await executeDurableHybridExtractionWorkflow(
      buildStartEvent({ jobId: 'job_hr_20', storagePath: sp }),
      new ReplayableInngestStepHarness(),
      {
        storage,
        pacingDelayMs: 0,
        hybridOptions: {
          customPerPageExtractor: async () => [
            { pageNumber: 1, text: digitalFinText(16) },
            { pageNumber: 2, text: '', error: 'Corrupted page object 2' },
          ],
          customTextBatchExecutor: async () => ({
            modelUsed: MODEL,
            rawJson: {
              needs_vision_escalation: false,
              pages_processed: [{ page_number: 1, is_scanned_or_degraded: false, detected_category: 'FINANCIAL', has_tables: false, has_qualification_criteria: true }],
              extracted_clauses: [{ criterion_id: 'FIN_20', criterion_type: 'FINANCIAL', source_page: 1, verbatim_quote: 'Minimum Average Annual Financial Turnover of INR 16.00 Crore', summary: 'Turnover 16 Cr', requirement_status: 'MANDATORY', extracted_numeric_value: 16, extracted_unit: 'Cr', confidence: 0.94 }],
            },
          }),
          customVisionBatchRunner: async (_b, range) => makeVisionSuccess(range, [2], [], [2]),
        },
        onDownstreamAssessment: async () => { downstreamRuns++; },
      }
    );

    assert.strictEqual(res.outcome, 'INCOMPLETE_REVIEW_REQUIRED');
    assert.strictEqual(res.finalized, false);
    assert.strictEqual(downstreamRuns, 0);
    assert.deepStrictEqual(res.progress?.human_review_required_pages, [2]);
    assert.strictEqual(res.progress?.pages_failed, 1);
  });

  // ── 21. Legacy checkpoint compatibility ────────────────────────────────────
  await runTest('21. Legacy batches[] checkpoint without workflowMetadata resumes via Vision cleanly', async () => {
    const harness = new MockScopedStorageHarness();
    const storage = harness.createService('preview');
    const sp = 'preview-uploads/EMP001/legacy_21.pdf';
    harness.objects.set(sp, await createSyntheticPdf(2));

    const legacyState = createInitialCheckpointState({
      jobId: 'job_legacy_21',
      documentSha256: 'sha_legacy_21',
      filename: 'legacy_21.pdf',
      totalPages: 2,
      batches: [
        { batchIndex: 0, pageNumbers: [1], startPage: 1, endPage: 1, overlapPages: [], priority: 'STANDARD', reason: 'b0' },
        { batchIndex: 1, pageNumbers: [2], startPage: 2, endPage: 2, overlapPages: [], priority: 'STANDARD', reason: 'b1' },
      ],
    });
    legacyState.batches[0].status = 'COMPLETED';
    legacyState.pageDispositions[1] = 'RELEVANT';
    legacyState.extractedClauses.push({
      _batchIndex: 0,
      criterion_type: 'FINANCIAL',
      source_page: 1,
      verbatim_quote: 'Legacy financial turnover INR 20 Cr',
      summary: 'Legacy',
      materiality: 'MANDATORY',
      confidence: 0.9,
    });

    await storage.uploadCheckpoint('EMP001', 'job_legacy_21', {
      jobId: 'job_legacy_21',
      userId: 'EMP001',
      environment: 'preview',
      storagePath: sp,
      filename: 'legacy_21.pdf',
      tenderTitle: 'Legacy',
      projectCategory: 'EPC',
      jvMode: 'desire_alone',
      status: 'PAUSED_CONTINUE',
      pauseReason: null,
      quotaState: 'OK',
      checkpointState: legacyState,
      updatedAt: new Date().toISOString(),
    });

    let analyserCalls = 0;
    const visionExecuted: number[] = [];
    const res = await executeDurableHybridExtractionWorkflow(
      buildStartEvent({ jobId: 'job_legacy_21', storagePath: sp }),
      new ReplayableInngestStepHarness(),
      {
        storage,
        pacingDelayMs: 0,
        hybridOptions: {
          customPerPageExtractor: async () => { analyserCalls++; return []; },
          customVisionBatchRunner: async (_b, range) => {
            visionExecuted.push(range.batchIndex);
            return makeVisionSuccess(range, [2], [
              { criterion_type: 'TECHNICAL', source_page: 2, verbatim_quote: 'Legacy Batch 1 Vision', summary: 'Legacy b1', materiality: 'MANDATORY', confidence: 0.9 },
            ]);
          },
        },
      }
    );

    assert.strictEqual(analyserCalls, 0);
    assert.deepStrictEqual(visionExecuted, [1]);
    assert.strictEqual(res.outcome, 'EXTRACTION_COMPLETED');
    assert.strictEqual(res.consolidated?.clauses.length, 2);
  });

  // ── 22. Workflow replay after multiple completed batches ───────────────────
  await runTest('22. Workflow replay after 2 completed batches skips them & processes only batch 2', async () => {
    const harness = new MockScopedStorageHarness();
    const storage = harness.createService('preview');
    const sp = 'preview-uploads/EMP001/replay_22.pdf';
    harness.objects.set(sp, await createSyntheticPdf(3));

    const multiState = createInitialCheckpointState({
      jobId: 'job_replay_22',
      documentSha256: 'sha_replay_22',
      filename: 'replay_22.pdf',
      totalPages: 3,
      batches: [
        { batchIndex: 0, pageNumbers: [1], startPage: 1, endPage: 1, overlapPages: [], priority: 'STANDARD', reason: 'b0' },
        { batchIndex: 1, pageNumbers: [2], startPage: 2, endPage: 2, overlapPages: [], priority: 'STANDARD', reason: 'b1' },
        { batchIndex: 2, pageNumbers: [3], startPage: 3, endPage: 3, overlapPages: [], priority: 'STANDARD', reason: 'b2' },
      ],
    });
    multiState.batches[0].status = 'COMPLETED';
    multiState.batches[1].status = 'COMPLETED';
    multiState.pageDispositions[1] = 'RELEVANT';
    multiState.pageDispositions[2] = 'RELEVANT';

    await storage.uploadCheckpoint('EMP001', 'job_replay_22', {
      jobId: 'job_replay_22',
      userId: 'EMP001',
      environment: 'preview',
      storagePath: sp,
      filename: 'replay_22.pdf',
      tenderTitle: 'Replay 3-batch',
      projectCategory: 'EPC',
      jvMode: 'desire_alone',
      status: 'READING',
      pauseReason: null,
      quotaState: 'OK',
      checkpointState: multiState,
      updatedAt: new Date().toISOString(),
    });

    const executed: number[] = [];
    const res = await executeDurableHybridExtractionWorkflow(
      buildStartEvent({ jobId: 'job_replay_22', storagePath: sp }),
      new ReplayableInngestStepHarness(),
      {
        storage,
        pacingDelayMs: 0,
        hybridOptions: {
          customVisionBatchRunner: async (_b, range) => {
            executed.push(range.batchIndex);
            return makeVisionSuccess(range, [3], [
              { criterion_type: 'OTHERS', source_page: 3, verbatim_quote: 'Batch 2 GST compliance', summary: 'GST', materiality: 'MANDATORY', confidence: 0.9 },
            ]);
          },
        },
      }
    );

    assert.deepStrictEqual(executed, [2]);
    assert.strictEqual(res.outcome, 'EXTRACTION_COMPLETED');
    assert.strictEqual(res.progress?.completed_batches, 3);
  });

  // ── 23. Failed workflow preserves completed progress ───────────────────────
  await runTest('23. Unrecoverable failure on Batch 1 preserves completed Batch 0 clauses & metadata', async () => {
    const harness = new MockScopedStorageHarness();
    const storage = harness.createService('preview');
    const sp = 'preview-uploads/EMP001/fail_23.pdf';
    harness.objects.set(sp, await createSyntheticPdf(2));

    await assert.rejects(
      executeDurableHybridExtractionWorkflow(
        buildStartEvent({ jobId: 'job_fail_23', storagePath: sp }),
        new ReplayableInngestStepHarness(),
        {
          storage,
          pacingDelayMs: 0,
          hybridOptions: {
            customPerPageExtractor: async () => [{ pageNumber: 1, text: digitalFinText(18) }, { pageNumber: 2, text: '' }],
            customTextBatchExecutor: async () => ({
              modelUsed: MODEL,
              rawJson: {
                needs_vision_escalation: false,
                pages_processed: [{ page_number: 1, is_scanned_or_degraded: false, detected_category: 'FINANCIAL', has_tables: false, has_qualification_criteria: true }],
                extracted_clauses: [{ criterion_id: 'FIN_23', criterion_type: 'FINANCIAL', source_page: 1, verbatim_quote: 'Minimum Average Annual Financial Turnover of INR 18.00 Crore', summary: 'Turnover 18 Cr', requirement_status: 'MANDATORY', extracted_numeric_value: 18, extracted_unit: 'Cr', confidence: 0.95 }],
              },
            }),
            customVisionBatchRunner: async () => {
              throw new Error('FATAL_SYSTEM_ERROR_BATCH_1');
            },
          },
        }
      ),
      /FATAL_SYSTEM_ERROR_BATCH_1/
    );

    const saved = await storage.downloadCheckpoint<DurableJobCheckpointEnvelope>('EMP001', 'job_fail_23');
    assert.strictEqual(saved?.status, 'FAILED');
    assert.strictEqual(saved?.checkpointState.batches[0].status, 'COMPLETED');
    assert.strictEqual(saved?.checkpointState.extractedClauses.length, 1);
  });

  // ── 24. Step-output payload size limit safety (< 16 KB, zero pdfBase64) ─────
  await runTest('24. Memoized step.run outputs stay strictly compact (< 16 KB) with zero PDF binary serialized', async () => {
    const harness = new MockScopedStorageHarness();
    const storage = harness.createService('preview');
    const sp = 'preview-uploads/EMP001/payload_cap_24.pdf';
    // 25-page PDF whose raw binary exceeds small JSON bounds
    harness.objects.set(sp, await createSyntheticPdf(25));

    const stepHarness = new ReplayableInngestStepHarness();
    await executeDurableHybridExtractionWorkflow(
      buildStartEvent({ jobId: 'job_cap_24', storagePath: sp }),
      stepHarness,
      {
        storage,
        pacingDelayMs: 0,
        maxStepsPerRun: 1,
        hybridOptions: {
          customPerPageExtractor: async (_b, n) =>
            Array.from({ length: n }, (_, i) => ({ pageNumber: i + 1, text: digitalFinText(10 + i) })),
          customTextBatchExecutor: async input => ({
            modelUsed: MODEL,
            rawJson: {
              needs_vision_escalation: false,
              pages_processed: input.pageNumbers.map(p => ({ page_number: p, is_scanned_or_degraded: false, detected_category: 'FINANCIAL', has_tables: false, has_qualification_criteria: true })),
              extracted_clauses: [{ criterion_id: 'FIN_24', criterion_type: 'FINANCIAL', source_page: input.pageNumbers[0], verbatim_quote: 'Turnover INR 10.00 Crore', summary: 'Turnover 10 Cr', requirement_status: 'MANDATORY', extracted_numeric_value: 10, extracted_unit: 'Cr', confidence: 0.94 }],
            },
          }),
        },
      }
    );

    for (const [stepId, val] of stepHarness.memoized.entries()) {
      const jsonStr = JSON.stringify(val);
      assert.ok(jsonStr.length < 16_384, `Step ${stepId} output too large (${jsonStr.length} bytes)`);
      assert.ok(!jsonStr.includes('pdfBase64'), `Step ${stepId} leaked pdfBase64 into Inngest step output`);
    }
  });

  // ── 25. Inngest step-yield & sleep-yield suspension safety ─────────────────
  await runTest('25. Inngest step-yield & sleep-yield suspension leaves persisted status intact & zero orphan locks', async () => {
    const harness = new MockScopedStorageHarness();
    const storage = harness.createService('preview');
    const sp = 'preview-uploads/EMP001/yield_25.pdf';
    harness.objects.set(sp, await createSyntheticPdf(2));

    const evt = buildStartEvent({ jobId: 'job_yield_25', storagePath: sp });
    const stepYieldHarness = new ReplayableInngestStepHarness();
    // Yield during step.sleep right after Batch 0 hits 429 RPM -> must NOT overwrite WAITING_RATE_LIMIT with FAILED!
    stepYieldHarness.yieldOnSleepPredicate = id => id.includes('retry_backoff');

    let calls = 0;
    await assert.rejects(
      executeDurableHybridExtractionWorkflow(evt, stepYieldHarness, {
        storage,
        pacingDelayMs: 0,
        hybridOptions: {
          maxRetries: 0,
          customPerPageExtractor: async () => [{ pageNumber: 1, text: digitalFinText(21) }, { pageNumber: 2, text: '' }],
          customTextBatchExecutor: async () => {
            calls++;
            return { httpStatus: 429, errorMessage: 'RPM limit hit. Retry in 5s.', retryAfterMs: 5000 };
          },
        },
      }),
      /Inngest sleep yield/
    );

    const envAfterSleepYield = await storage.downloadCheckpoint<DurableJobCheckpointEnvelope>('EMP001', 'job_yield_25');
    assert.strictEqual(envAfterSleepYield?.workflowMetadata?.lifecycleStatus, 'WAITING_RATE_LIMIT');
    assert.strictEqual(envAfterSleepYield?.status, 'WAITING_RATE_LIMIT');

    // Also verify no leaked lock blocks the next worker wake-up!
    const lockPath = buildScopedLockPath({ userId: 'EMP001', jobId: 'job_yield_25', vercelEnv: 'preview' });
    assert.strictEqual(harness.objects.has(lockPath), false);

    // Wake-up worker finishes cleanly
    const wakeRes = await executeDurableHybridExtractionWorkflow(evt, new ReplayableInngestStepHarness(), {
      storage,
      pacingDelayMs: 0,
      hybridOptions: {
        maxRetries: 0,
        customPerPageExtractor: async () => [{ pageNumber: 1, text: digitalFinText(21) }, { pageNumber: 2, text: '' }],
        customTextBatchExecutor: async () => {
          calls++;
          return {
            modelUsed: MODEL,
            rawJson: {
              needs_vision_escalation: false,
              pages_processed: [{ page_number: 1, is_scanned_or_degraded: false, detected_category: 'FINANCIAL', has_tables: false, has_qualification_criteria: true }],
              extracted_clauses: [{ criterion_id: 'FIN_25', criterion_type: 'FINANCIAL', source_page: 1, verbatim_quote: 'Turnover INR 21.00 Crore', summary: 'Turnover 21 Cr', requirement_status: 'MANDATORY', extracted_numeric_value: 21, extracted_unit: 'Cr', confidence: 0.95 }],
            },
          };
        },
        customVisionBatchRunner: async (_b, range) =>
          makeVisionSuccess(range, [2], [
            { criterion_type: 'TECHNICAL', source_page: 2, verbatim_quote: 'Technical 14 MLD WTP', summary: '14 MLD WTP', materiality: 'MANDATORY', confidence: 0.9 },
          ]),
      },
    });
    assert.strictEqual(wakeRes.outcome, 'EXTRACTION_COMPLETED');
    assert.strictEqual(calls, 2);
  });

  // ══════════════════════════════════════════════════════════════════════════
  // PHASE D4.4.49 HARDENING REGRESSION TESTS (26–41)
  // ══════════════════════════════════════════════════════════════════════════

  function createFakeSupabaseStorageClient(behaviors?: {
    initialObjects?: Record<string, { content: string; contentType?: string }>;
    uploadError?: any;
    downloadError?: any;
    onRemove?: (paths: string[]) => any;
  }) {
    const store = new Map<string, string>(
      Object.entries(behaviors?.initialObjects || {}).map(([k, v]) => [k, v.content])
    );
    const calls = { uploads: 0, downloads: 0, removes: [] as string[][] };
    const fakeClient: any = {
      storage: {
        from(_bucket: string) {
          return {
            async upload(pathKey: string, bytes: Buffer | Uint8Array | string, opts?: { upsert?: boolean }) {
              calls.uploads++;
              if (behaviors?.uploadError) {
                return { data: null, error: behaviors.uploadError };
              }
              if (opts?.upsert === false && store.has(pathKey)) {
                return { data: null, error: { statusCode: '409', error: 'Duplicate', message: 'The resource already exists' } };
              }
              store.set(pathKey, Buffer.isBuffer(bytes) ? bytes.toString('utf8') : String(bytes));
              return { data: { path: pathKey }, error: null };
            },
            async download(pathKey: string) {
              calls.downloads++;
              if (behaviors?.downloadError) {
                return { data: null, error: behaviors.downloadError };
              }
              const val = store.get(pathKey);
              if (val === undefined) {
                return { data: null, error: { statusCode: '404', message: 'Object not found' } };
              }
              return {
                data: { text: async () => val, arrayBuffer: async () => Buffer.from(val, 'utf8').buffer },
                error: null,
              };
            },
            async remove(paths: string[]) {
              calls.removes.push(paths);
              if (behaviors?.onRemove) return behaviors.onRemove(paths);
              for (const p of paths) store.delete(p);
              return { data: paths, error: null };
            },
          };
        },
      },
    };
    return { fakeClient, store, calls };
  }

  function buildCompleted684State(jobId: string, clauseCount = 150) {
    const specs = Array.from({ length: 228 }, (_, i) => {
      const startPage = i * 3 + 1;
      const endPage = Math.min(684, i * 3 + 4);
      const pageNumbers = Array.from({ length: endPage - startPage + 1 }, (_, k) => startPage + k);
      return {
        batchIndex: i,
        startPage,
        endPage,
        pageNumbers,
        overlapPages: i === 0 ? [] : [startPage],
        priority: 'MEDIUM' as const,
      };
    });
    const st = createInitialCheckpointState({
      jobId,
      documentSha256: 'd4449_684p_sha256_hash_00001',
      filename: 'synthetic_684p.pdf',
      totalPages: 684,
      batches: specs,
    });
    for (let p = 1; p <= 684; p++) {
      st.pageDispositions[p] = p % 5 === 0 ? 'RELEVANT' : 'REVIEWED_NO_CRITERIA';
    }
    for (let i = 0; i < st.batches.length; i++) {
      st.batches[i].status = 'COMPLETED';
      st.batches[i].batchMode = i % 2 === 0 ? 'TEXT_ONLY_SEMANTIC' : 'VISION_MULTIMODAL';
    }
    for (let c = 0; c < clauseCount; c++) {
      const pg = (c * 4 + 1) % 684 + 1;
      st.extractedClauses.push({
        _batchIndex: Math.floor(c / 2),
        criterion_id: `CRIT_${c}`,
        criterion_type: c % 3 === 0 ? 'FINANCIAL' : c % 3 === 1 ? 'TECHNICAL' : 'OTHERS',
        source_page: pg,
        verbatim_quote: `Synthetic tender eligibility requirement #${c} verbatim text block repeating compliance terms.`,
        summary: `Requirement summary #${c}`,
        requirement_status: 'MANDATORY',
        extracted_numeric_value: 10 + c,
        extracted_unit: 'Cr',
        confidence: 0.94,
      });
    }
    for (let t = 0; t < 20; t++) {
      st.extractedTables.push({
        _batchIndex: t,
        table_id: `tbl_${t}`,
        page_number: (t + 1) * 30,
        headers: [`Metric_${t}`, 'Turnover', 'NetWorth'],
        rows: [[`FY202${t % 5}`, `${50 + t} Cr`, `${25 + t} Cr`]],
      });
    }
    return st;
  }

  // ── 26. Large 684-page finalization step payload < 2 KB ──────────────────
  await runTest('26. Large 684-page tender finalization step output remains < 2 KB while reloading full result outside step', async () => {
    const harness = new MockScopedStorageHarness();
    const storage = harness.createService('preview');
    const sp = 'preview-uploads/EMP001/large_684_26.pdf';
    const bigState = buildCompleted684State('job_large_26', 160);
    const wfId = buildDurableWorkflowId({ environment: 'preview', userId: 'EMP001', jobId: 'job_large_26' });

    await storage.uploadCheckpoint('EMP001', 'job_large_26', {
      jobId: 'job_large_26',
      userId: 'EMP001',
      environment: 'preview',
      storagePath: sp,
      filename: 'synthetic_684p.pdf',
      tenderTitle: 'Synthetic 684p Tender',
      projectCategory: 'EPC',
      jvMode: 'desire_alone',
      status: 'READING',
      pauseReason: null,
      quotaState: 'OK',
      checkpointState: bigState,
      workflowMetadata: {
        workflowId: wfId,
        lifecycleStatus: 'RUNNING',
        checkpointVersion: 10,
        completedStepIds: [],
        currentBatchMode: null,
        lastProgressAt: new Date().toISOString(),
        nextRetryAt: null,
        humanReviewRequiredPages: [],
        finalizedAt: null,
        downstreamAssessmentEligible: false,
        lastError: null,
      },
      updatedAt: new Date().toISOString(),
    });

    const stepHarness = new ReplayableInngestStepHarness();
    const finalizeStepId = buildDurableFinalizeStepId(wfId);
    let capturedFinalizeBytes = -1;
    stepHarness.afterRunHook = (id, res) => {
      if (id === finalizeStepId) {
        capturedFinalizeBytes = Buffer.byteLength(JSON.stringify(res), 'utf8');
      }
    };

    const res = await executeDurableHybridExtractionWorkflow(
      buildStartEvent({ jobId: 'job_large_26', storagePath: sp }),
      stepHarness,
      { storage, pacingDelayMs: 0 }
    );

    assert.strictEqual(res.outcome, 'EXTRACTION_COMPLETED');
    assert.ok(capturedFinalizeBytes > 0 && capturedFinalizeBytes < 2048, `Expected finalize step payload < 2048 bytes, got ${capturedFinalizeBytes}`);
    assert.strictEqual(res.consolidated?.clauses.length, 160);
    assert.strictEqual(res.consolidated?.reconstructedTables.length, 20);
    assert.strictEqual(res.progress?.finalized_summary?.clausesCount, 160);
  });

  // ── 27. Storage HTTP 409 conflict handling via real clientOverride ─────────
  await runTest('27. Real createScopedTenderStorageService returns ACTIVE_LEASE_HELD on HTTP 409 active lock', async () => {
    const lkPath = buildScopedLockPath({ userId: 'EMP001', jobId: 'job_409_27', vercelEnv: 'preview' });
    const activeLease: JobLeaseRecord = {
      jobId: 'job_409_27',
      userId: 'EMP001',
      environment: 'preview',
      workflowId: 'preview:EMP001:job_409_27',
      workerToken: 'worker-A',
      acquiredAt: new Date().toISOString(),
      leaseExpiresAt: new Date(Date.now() + 60_000).toISOString(),
    };
    const { fakeClient } = createFakeSupabaseStorageClient({
      initialObjects: { [lkPath]: { content: JSON.stringify(activeLease) } },
    });
    const storage = createScopedTenderStorageService({ vercelEnv: 'preview', clientOverride: fakeClient })!;
    const res = await storage.acquireJobLock!('EMP001', 'job_409_27', { ...activeLease, workerToken: 'worker-B' });
    assert.strictEqual(res.acquired, false);
    assert.strictEqual(res.status, 'ACTIVE_LEASE_HELD');
    assert.strictEqual(res.existingLease?.workerToken, 'worker-A');
  });

  // ── 28. Storage outages (500, 403, 429) propagate loudly ─────────────────
  await runTest('28. Storage outages (HTTP 500, 403, 429) propagate as real errors and never convert to SKIPPED_ACTIVE_LEASE', async () => {
    for (const statusCode of [500, 403, 429]) {
      const { fakeClient } = createFakeSupabaseStorageClient({
        uploadError: { statusCode: String(statusCode), message: `Simulated Storage HTTP ${statusCode}` },
      });
      const storage = createScopedTenderStorageService({ vercelEnv: 'preview', clientOverride: fakeClient })!;
      await assert.rejects(
        () =>
          executeDurableHybridExtractionWorkflow(
            buildStartEvent({ jobId: `job_err_${statusCode}`, storagePath: 'preview-uploads/EMP001/err.pdf' }),
            new ReplayableInngestStepHarness(),
            { storage, pacingDelayMs: 0 }
          ),
        /\[STORAGE_LOCK_ERROR\]/
      );
    }
  });

  // ── 29. Simultaneous stale-lock takeover fails closed without remove() ───
  await runTest('29. Expired lock fails closed with STALE_LOCK_RECOVERY_REQUIRED and performs ZERO automatic remove() calls', async () => {
    const lkPath = buildScopedLockPath({ userId: 'EMP001', jobId: 'job_stale_29', vercelEnv: 'preview' });
    const expiredLease: JobLeaseRecord = {
      jobId: 'job_stale_29',
      userId: 'EMP001',
      environment: 'preview',
      workflowId: 'preview:EMP001:job_stale_29',
      workerToken: 'crashed-worker',
      acquiredAt: new Date(Date.now() - 600_000).toISOString(),
      leaseExpiresAt: new Date(Date.now() - 10_000).toISOString(),
    };
    const { fakeClient, calls } = createFakeSupabaseStorageClient({
      initialObjects: { [lkPath]: { content: JSON.stringify(expiredLease) } },
    });
    const storage = createScopedTenderStorageService({ vercelEnv: 'preview', clientOverride: fakeClient })!;

    const [w1, w2] = await Promise.all([
      storage.acquireJobLock!('EMP001', 'job_stale_29', { ...expiredLease, workerToken: 'worker-1', leaseExpiresAt: new Date(Date.now() + 60_000).toISOString() }),
      storage.acquireJobLock!('EMP001', 'job_stale_29', { ...expiredLease, workerToken: 'worker-2', leaseExpiresAt: new Date(Date.now() + 60_000).toISOString() }),
    ]);

    assert.strictEqual(w1.acquired, false);
    assert.strictEqual(w2.acquired, false);
    assert.strictEqual(w1.status, 'STALE_LOCK_RECOVERY_REQUIRED');
    assert.strictEqual(w2.status, 'STALE_LOCK_RECOVERY_REQUIRED');
    assert.strictEqual(calls.removes.length, 0);

    const wfOutcome = await executeDurableHybridExtractionWorkflow(
      buildStartEvent({ jobId: 'job_stale_29', storagePath: 'preview-uploads/EMP001/stale.pdf' }),
      new ReplayableInngestStepHarness(),
      { storage, pacingDelayMs: 0 }
    );
    assert.strictEqual(wfOutcome.outcome, 'STALE_LOCK_RECOVERY_REQUIRED');
  });

  // ── 30. Delayed lock release verifies ownership and expiry ───────────────
  await runTest('30. releaseJobLock verifies workerToken AND unexpired lease, never deleting replacement or expired locks', async () => {
    const lkPath = buildScopedLockPath({ userId: 'EMP001', jobId: 'job_rel_30', vercelEnv: 'preview' });
    const lockWorkerB: JobLeaseRecord = {
      jobId: 'job_rel_30',
      userId: 'EMP001',
      environment: 'preview',
      workflowId: 'preview:EMP001:job_rel_30',
      workerToken: 'worker-B',
      acquiredAt: new Date().toISOString(),
      leaseExpiresAt: new Date(Date.now() + 60_000).toISOString(),
    };
    const { fakeClient, store, calls } = createFakeSupabaseStorageClient({
      initialObjects: { [lkPath]: { content: JSON.stringify(lockWorkerB) } },
    });
    const storage = createScopedTenderStorageService({ vercelEnv: 'preview', clientOverride: fakeClient })!;

    // Worker A (delayed) tries to release Worker B's replacement lock -> MUST NOT delete
    const wrongOwner = await storage.releaseJobLock!('EMP001', 'job_rel_30', 'worker-A');
    assert.deepStrictEqual(wrongOwner, { released: false, reason: 'LOCK_OWNED_BY_ANOTHER_WORKER' });
    assert.strictEqual(calls.removes.length, 0);
    assert.strictEqual(store.has(lkPath), true);

    // Expired lock belonging to Worker B -> delayed Worker B release MUST NOT delete either
    store.set(lkPath, JSON.stringify({ ...lockWorkerB, leaseExpiresAt: new Date(Date.now() - 5_000).toISOString() }));
    const expiredRel = await storage.releaseJobLock!('EMP001', 'job_rel_30', 'worker-B');
    assert.deepStrictEqual(expiredRel, { released: false, reason: 'LEASE_EXPIRED_BEFORE_RELEASE' });
    assert.strictEqual(calls.removes.length, 0);

    // Active lock owned by Worker B -> cleanly removed
    store.set(lkPath, JSON.stringify({ ...lockWorkerB, leaseExpiresAt: new Date(Date.now() + 60_000).toISOString() }));
    const validRel = await storage.releaseJobLock!('EMP001', 'job_rel_30', 'worker-B');
    assert.deepStrictEqual(validRel, { released: true, reason: 'RELEASED' });
    assert.strictEqual(store.has(lkPath), false);
  });

  // ── 31. Aborted/timed-out batch worker releases active lock safely ─────────
  await runTest('31. Failed/timed-out batch releases active lease lock in finally and bounds transient retry sleep loops', async () => {
    const harness = new MockScopedStorageHarness();
    const storage = harness.createService('preview');
    const sp = 'preview-uploads/EMP001/abort_31.pdf';
    harness.objects.set(sp, await createSyntheticPdf(1));

    // Path 1: Retryable timeout converted to PAUSED_RETRY exits cleanly at maxConsecutiveTransientRetries with zero held lock
    const retryRes = await executeDurableHybridExtractionWorkflow(
      buildStartEvent({ jobId: 'job_abort_31_retry', storagePath: sp }),
      new ReplayableInngestStepHarness(),
      {
        storage,
        pacingDelayMs: 0,
        maxConsecutiveTransientRetries: 1,
        hybridOptions: {
          customPerPageExtractor: async () => [{ pageNumber: 1, text: digitalFinText(31) }],
          customTextBatchExecutor: async () => {
            throw new Error('Request aborted after 45000ms deadline timeout');
          },
        },
      }
    );
    assert.strictEqual(retryRes.outcome, 'RETRY_PENDING');
    assert.strictEqual(retryRes.sleepCalls.length, 1);
    const lkPathRetry = buildScopedLockPath({ userId: 'EMP001', jobId: 'job_abort_31_retry', vercelEnv: 'preview' });
    assert.strictEqual(harness.objects.has(lkPathRetry), false);

    // Path 2: Hard unhandled exception inside step rejects AND releases active lock via finally
    await assert.rejects(
      () =>
        executeDurableHybridExtractionWorkflow(
          buildStartEvent({ jobId: 'job_abort_31_hard', storagePath: sp }),
          new ReplayableInngestStepHarness(),
          {
            storage,
            pacingDelayMs: 0,
            hybridOptions: {
              customPerPageExtractor: async () => {
                throw new Error('Simulated fatal step abort');
              },
            },
          }
        ),
      /Simulated fatal step abort/
    );
    const lkPathHard = buildScopedLockPath({ userId: 'EMP001', jobId: 'job_abort_31_hard', vercelEnv: 'preview' });
    assert.strictEqual(harness.objects.has(lkPathHard), false);
  });

  // ── 32. Workflow fails closed on environment mismatch before Storage access
  await runTest('32. runHybridExtractionWorkflowHandler rejects payload environment mismatch before any Storage access', async () => {
    const harness = new MockScopedStorageHarness();
    let storageTouched = false;
    const baseStorage = harness.createService('preview');
    const spyStorage: ScopedTenderStorageService = {
      ...baseStorage,
      async downloadCheckpoint(u, j) {
        storageTouched = true;
        return baseStorage.downloadCheckpoint(u, j);
      },
      async acquireJobLock(u, j, l) {
        storageTouched = true;
        return baseStorage.acquireJobLock!(u, j, l);
      },
    };

    const prodEvent = buildStartEvent({
      jobId: 'job_env_32',
      environment: 'production',
      workflowKey: buildDurableWorkflowId({ environment: 'production', userId: 'EMP001', jobId: 'job_env_32' }),
      storagePath: 'uploads/EMP001/env32.pdf',
    });

    await assert.rejects(
      () =>
        runHybridExtractionWorkflowHandler({
          data: prodEvent,
          step: { run: (_id, fn) => fn(), sleep: async () => {} },
          storageOverride: spyStorage,
          vercelEnvOverride: 'preview',
        }),
      /\[DURABLE_ENVIRONMENT_MISMATCH\]/
    );
    assert.strictEqual(storageTouched, false);
  });

  // ── 33. Timeout/retry bounds & Vercel Inngest route exports ──────────────
  await runTest('33. Durable batch steps clamp requestTimeoutMs <= 45000, maxRetries <= 1, and Inngest route exports nodejs + 300s', async () => {
    assert.strictEqual(DURABLE_STEP_REQUEST_TIMEOUT_MS, 45_000);
    assert.strictEqual(DURABLE_STEP_MAX_RETRIES, 1);
    assert.strictEqual(DURABLE_DEFAULT_LEASE_TTL_MS, 300_000);

    const inngestRouteSrc = fs.readFileSync(
      path.join(__dirname, '..', 'apps', 'web', 'src', 'app', 'api', 'inngest', 'route.ts'),
      'utf8'
    );
    assert.ok(inngestRouteSrc.includes("export const runtime = 'nodejs'"));
    assert.ok(inngestRouteSrc.includes('export const maxDuration = 300'));

    const workflowSrc = fs.readFileSync(
      path.join(__dirname, '..', 'apps', 'web', 'src', 'inngest', 'hybridExtractionWorkflow.ts'),
      'utf8'
    );
    assert.ok(workflowSrc.includes('requestTimeoutMs: DURABLE_STEP_REQUEST_TIMEOUT_MS'));
    assert.ok(workflowSrc.includes('maxRetries: DURABLE_STEP_MAX_RETRIES'));

    const harness = new MockScopedStorageHarness();
    const storage = harness.createService('preview');
    const sp = 'preview-uploads/EMP001/bound_33.pdf';
    harness.objects.set(sp, await createSyntheticPdf(1));

    let executorCalls = 0;
    const boundedRes = await executeDurableHybridExtractionWorkflow(
      buildStartEvent({ jobId: 'job_bound_33', storagePath: sp }),
      new ReplayableInngestStepHarness(),
      {
        storage,
        pacingDelayMs: 0,
        maxStepsPerRun: 1,
        maxConsecutiveTransientRetries: 0,
        hybridOptions: {
          requestTimeoutMs: 180_000,
          maxRetries: 5,
          customPerPageExtractor: async () => [{ pageNumber: 1, text: digitalFinText(33) }],
          customTextBatchExecutor: async (_input, _payload) => {
            executorCalls++;
            throw new Error('503 Service Unavailable transient error');
          },
        },
      }
    );
    assert.strictEqual(boundedRes.outcome, 'FAILED');
    assert.strictEqual(executorCalls, 2, `Expected maxRetries clamped to 1 (2 attempts total), got ${executorCalls}`);
  });

  // ── 34. start-durable-extraction persists QUEUED before 202 so status is 200
  await runTest('34. start-durable-extraction persists initial QUEUED state before returning 202 so immediate job-status returns 200', async () => {
    const harness = new MockScopedStorageHarness();
    const baseStorage = harness.createService('preview');
    const order: string[] = [];
    const trackedStorage: ScopedTenderStorageService = {
      ...baseStorage,
      async uploadCheckpoint(u, j, p) {
        order.push('uploadCheckpoint');
        return baseStorage.uploadCheckpoint(u, j, p);
      },
    };
    const sp = 'preview-uploads/EMP001/queued_34.pdf';
    const startRes = await handleStartDurableExtractionRequest({
      storage: trackedStorage,
      inngestDiag: { configured: true, mode: 'cloud', missingVars: [], warnings: [] },
      userId: 'EMP001',
      body: { storage_path: sp, filename: 'queued_34.pdf', tender_title: 'Queued Tender 34' },
      sendEvent: async () => {
        order.push('sendEvent');
        return { ids: ['evt_1'] };
      },
    });

    assert.strictEqual(startRes.httpStatus, 202);
    assert.deepStrictEqual(order, ['uploadCheckpoint', 'sendEvent']);
    assert.strictEqual(startRes.body.lifecycle_status, 'QUEUED');

    const statusRes = await handleDurableJobStatusLookup({
      storage: baseStorage,
      userId: 'EMP001',
      jobId: String(startRes.body.job_id),
    });
    assert.strictEqual(statusRes.httpStatus, 200);
    assert.strictEqual((statusRes.body.job as any).workflow_status, 'QUEUED');
    assert.strictEqual((statusRes.body.job as any).status, 'QUEUED');
  });

  // ── 35. Duplicate start without job_id is deterministic and workflow plans QUEUED shell
  await runTest('35. Duplicate start without job_id produces identical deterministic job_id/workflow_id and hybrid-init plans QUEUED shell', async () => {
    const harness = new MockScopedStorageHarness();
    const storage = harness.createService('preview');
    const sp = 'preview-uploads/EMP001/dup_35.pdf';
    harness.objects.set(sp, await createSyntheticPdf(1));
    const expectedJobId = deriveDeterministicJobIdForPath('preview', 'EMP001', sp);

    const eventsSent: DurableHybridStartEventData[] = [];
    const first = await handleStartDurableExtractionRequest({
      storage,
      inngestDiag: { configured: true, mode: 'cloud', missingVars: [], warnings: [] },
      userId: 'EMP001',
      body: { storage_path: sp, filename: 'dup_35.pdf' },
      sendEvent: async ev => eventsSent.push(ev.data),
    });
    const second = await handleStartDurableExtractionRequest({
      storage,
      inngestDiag: { configured: true, mode: 'cloud', missingVars: [], warnings: [] },
      userId: 'EMP001',
      body: { storage_path: sp, filename: 'dup_35.pdf' },
      sendEvent: async ev => eventsSent.push(ev.data),
    });

    assert.strictEqual(first.body.job_id, expectedJobId);
    assert.strictEqual(second.body.job_id, expectedJobId);
    assert.strictEqual(first.body.idempotency_key, second.body.idempotency_key);
    assert.strictEqual(second.body.already_queued, true);

    // Now run the workflow against that persisted QUEUED shell and verify it plans & completes all pages
    const wfRes = await executeDurableHybridExtractionWorkflow(
      eventsSent[0],
      new ReplayableInngestStepHarness(),
      {
        storage,
        pacingDelayMs: 0,
        hybridOptions: {
          customPerPageExtractor: async () => [{ pageNumber: 1, text: digitalFinText(35) }],
          customTextBatchExecutor: async () => ({
            modelUsed: MODEL,
            rawJson: {
              needs_vision_escalation: false,
              pages_processed: [{ page_number: 1, is_scanned_or_degraded: false, detected_category: 'FINANCIAL', has_tables: false, has_qualification_criteria: true }],
              extracted_clauses: [{ criterion_id: 'FIN_35', criterion_type: 'FINANCIAL', source_page: 1, verbatim_quote: 'Turnover INR 35.00 Crore', summary: '35 Cr', requirement_status: 'MANDATORY', extracted_numeric_value: 35, extracted_unit: 'Cr', confidence: 0.95 }],
            },
          }),
        },
      }
    );
    assert.strictEqual(wfRes.outcome, 'EXTRACTION_COMPLETED');
    assert.strictEqual(wfRes.progress?.total_pages, 1);
    assert.strictEqual(wfRes.progress?.checkpoint_version, 4); // v1 QUEUED -> v2 RUNNING -> v3 batch -> v4 FINALIZED
  });

  // ── 36. Failed Inngest send returns 502 and marks checkpoint FAILED ──────
  await runTest('36. start-durable-extraction marks checkpoint FAILED and returns 502 if event dispatch throws', async () => {
    const harness = new MockScopedStorageHarness();
    const storage = harness.createService('preview');
    const sp = 'preview-uploads/EMP001/dispatch_fail_36.pdf';

    const startRes = await handleStartDurableExtractionRequest({
      storage,
      inngestDiag: { configured: true, mode: 'cloud', missingVars: [], warnings: [] },
      userId: 'EMP001',
      body: { storage_path: sp, job_id: 'job_fail_36', filename: 'fail36.pdf' },
      sendEvent: async () => {
        throw new Error('Inngest API 503 upstream failure');
      },
    });

    assert.strictEqual(startRes.httpStatus, 502);
    assert.strictEqual(startRes.body.error_type, 'DURABLE_EVENT_DISPATCH_FAILED');

    const statusRes = await handleDurableJobStatusLookup({
      storage,
      userId: 'EMP001',
      jobId: 'job_fail_36',
    });
    assert.strictEqual(statusRes.httpStatus, 200);
    assert.strictEqual((statusRes.body.job as any).workflow_status, 'FAILED');
    assert.ok(String((statusRes.body.job as any).pause_reason || '').includes('Inngest API 503'));
  });

  // ── 37. job-status rejects cross-employee/env (403) and malformed state (422)
  await runTest('37. job-status rejects cross-employee/environment checkpoints (403) and malformed states (422)', async () => {
    const harness = new MockScopedStorageHarness();
    const storage = harness.createService('preview');

    // Cross-user spoofed envelope placed under EMP001's checkpoint path
    const spoofedPath = buildScopedCheckpointPath({ userId: 'EMP001', jobId: 'job_spoof_37', vercelEnv: 'preview' });
    harness.objects.set(
      spoofedPath,
      Buffer.from(
        JSON.stringify({
          jobId: 'job_spoof_37',
          userId: 'EMP002',
          environment: 'preview',
          storagePath: 'preview-uploads/EMP002/doc.pdf',
          checkpointState: createInitialCheckpointState({
            jobId: 'job_spoof_37',
            documentSha256: 'abc',
            filename: 'doc.pdf',
            totalPages: 1,
            batches: [{ batchIndex: 0, startPage: 1, endPage: 1, pageNumbers: [1], overlapPages: [], priority: 'HIGH' }],
          }),
        }),
        'utf8'
      )
    );

    const crossRes = await handleDurableJobStatusLookup({
      storage,
      userId: 'EMP001',
      jobId: 'job_spoof_37',
    });
    assert.strictEqual(crossRes.httpStatus, 403);

    // Malformed checkpointState (batches not an array)
    const badPath = buildScopedCheckpointPath({ userId: 'EMP001', jobId: 'job_bad_37', vercelEnv: 'preview' });
    harness.objects.set(
      badPath,
      Buffer.from(
        JSON.stringify({
          jobId: 'job_bad_37',
          userId: 'EMP001',
          environment: 'preview',
          storagePath: 'preview-uploads/EMP001/bad.pdf',
          checkpointState: { jobId: 'job_bad_37', totalPages: 1, batches: 'NOT_AN_ARRAY', pageDispositions: {} },
        }),
        'utf8'
      )
    );
    const badRes = await handleDurableJobStatusLookup({
      storage,
      userId: 'EMP001',
      jobId: 'job_bad_37',
    });
    assert.strictEqual(badRes.httpStatus, 422);
  });

  // ── 38. Replay of 684-page finalization does not rerun downstream assessment
  await runTest('38. Replaying finalized 684-page tender remains idempotent, < 2 KB step output, and never reruns downstream assessment', async () => {
    const harness = new MockScopedStorageHarness();
    const storage = harness.createService('preview');
    const sp = 'preview-uploads/EMP001/replay_684_38.pdf';
    const bigState = buildCompleted684State('job_replay684_38', 120);

    await storage.uploadCheckpoint('EMP001', 'job_replay684_38', {
      jobId: 'job_replay684_38',
      userId: 'EMP001',
      environment: 'preview',
      storagePath: sp,
      filename: 'synthetic_684p.pdf',
      tenderTitle: 'Replay 684p',
      projectCategory: 'EPC',
      jvMode: 'desire_alone',
      status: 'READING',
      pauseReason: null,
      quotaState: 'OK',
      checkpointState: bigState,
      updatedAt: new Date().toISOString(),
    });

    let downstreamCount = 0;
    const evt = buildStartEvent({ jobId: 'job_replay684_38', storagePath: sp });
    const r1 = await executeDurableHybridExtractionWorkflow(evt, new ReplayableInngestStepHarness(), {
      storage,
      pacingDelayMs: 0,
      onDownstreamAssessment: async () => {
        downstreamCount++;
      },
    });
    const r2 = await executeDurableHybridExtractionWorkflow(evt, new ReplayableInngestStepHarness(), {
      storage,
      pacingDelayMs: 0,
      onDownstreamAssessment: async () => {
        downstreamCount++;
      },
    });

    assert.strictEqual(r1.outcome, 'EXTRACTION_COMPLETED');
    assert.strictEqual(r2.outcome, 'EXTRACTION_COMPLETED');
    assert.strictEqual(downstreamCount, 1);
    assert.strictEqual(r2.consolidated?.clauses.length, 120);
  });

  // ── 39. buildPersistedJobProgressView handles empty QUEUED shell cleanly ───
  await runTest('39. buildPersistedJobProgressView formats zero-page QUEUED shell accurately before worker plans batches', async () => {
    const harness = new MockScopedStorageHarness();
    const storage = harness.createService('preview');
    await handleStartDurableExtractionRequest({
      storage,
      inngestDiag: { configured: true, mode: 'cloud', missingVars: [], warnings: [] },
      userId: 'EMP001',
      body: { storage_path: 'preview-uploads/EMP001/view_39.pdf', job_id: 'job_view_39' },
      sendEvent: async () => {},
    });
    const env = (await storage.downloadCheckpoint<DurableJobCheckpointEnvelope>('EMP001', 'job_view_39'))!;
    const view = buildPersistedJobProgressView(env);
    assert.strictEqual(view.workflow_status, 'QUEUED');
    assert.strictEqual(view.pages_total, 0);
    assert.strictEqual(view.total_batches, 0);
    assert.strictEqual(view.resumable, true);
  });

  // ── 40. Unconfigured Inngest returns 503 before touching Storage or sendEvent
  await runTest('40. Unconfigured Inngest fails closed with 503 on start-durable-extraction before Storage or event dispatch', async () => {
    const harness = new MockScopedStorageHarness();
    const storage = harness.createService('preview');
    let dispatched = false;
    const res = await handleStartDurableExtractionRequest({
      storage,
      inngestDiag: { configured: false, mode: 'unconfigured', missingVars: ['INNGEST_EVENT_KEY', 'INNGEST_SIGNING_KEY'], warnings: [] },
      userId: 'EMP001',
      body: { storage_path: 'preview-uploads/EMP001/unconf_40.pdf' },
      sendEvent: async () => {
        dispatched = true;
      },
    });
    assert.strictEqual(res.httpStatus, 503);
    assert.strictEqual(res.body.error_type, 'DURABLE_ORCHESTRATION_NOT_CONFIGURED');
    assert.strictEqual(dispatched, false);
  });

  // ── 41. mergeMonotonicCheckpointState transitions QUEUED shell to planned ─
  await runTest('41. mergeMonotonicCheckpointState adopts newly planned state over empty QUEUED shell without data loss', async () => {
    const queuedShell = createInitialCheckpointState({
      jobId: 'job_merge_41',
      documentSha256: '',
      filename: 'merge41.pdf',
      totalPages: 0,
      batches: [],
    });
    const planned = createInitialCheckpointState({
      jobId: 'job_merge_41',
      documentSha256: 'planned_sha256_41',
      filename: 'merge41.pdf',
      totalPages: 4,
      batches: [{ batchIndex: 0, startPage: 1, endPage: 4, pageNumbers: [1, 2, 3, 4], overlapPages: [], priority: 'HIGH' }],
    });
    const merged = mergeMonotonicCheckpointState(queuedShell, planned);
    assert.strictEqual(merged.totalPages, 4);
    assert.strictEqual(merged.batches.length, 1);
    assert.strictEqual(merged.documentSha256, 'planned_sha256_41');
  });

  // ── 42. Lock release safety margin refuses near-expiry remove() ──────────
  await runTest('42. releaseJobLock skips remove() fail-closed when remaining lease < LOCK_RELEASE_SAFETY_MARGIN_MS', async () => {
    const lkPath = buildScopedLockPath({ userId: 'EMP001', jobId: 'job_margin_42', vercelEnv: 'preview' });
    const nearExpiryLease: JobLeaseRecord = {
      jobId: 'job_margin_42',
      userId: 'EMP001',
      environment: 'preview',
      workflowId: 'preview:EMP001:job_margin_42',
      workerToken: 'slow-worker',
      acquiredAt: new Date(Date.now() - 290_000).toISOString(),
      leaseExpiresAt: new Date(Date.now() + 3_000).toISOString(), // only 3s left (< 15s margin)
    };
    const { fakeClient, store, calls } = createFakeSupabaseStorageClient({
      initialObjects: { [lkPath]: { content: JSON.stringify(nearExpiryLease) } },
    });
    const storage = createScopedTenderStorageService({ vercelEnv: 'preview', clientOverride: fakeClient })!;

    const nearExpiryRes = await storage.releaseJobLock!('EMP001', 'job_margin_42', 'slow-worker');
    assert.deepStrictEqual(nearExpiryRes, { released: false, reason: 'LEASE_TOO_CLOSE_TO_EXPIRY_SKIPPED_REMOVE' });
    assert.strictEqual(calls.removes.length, 0);
    assert.strictEqual(store.has(lkPath), true);

    // Also verify withAtomicJobLease skips releaseJobLock locally when clock nears expiry during step execution
    let releaseAttempted = false;
    const harness = new MockScopedStorageHarness();
    const baseStorage = harness.createService('preview');
    const sp = 'preview-uploads/EMP001/margin_42.pdf';
    harness.objects.set(sp, await createSyntheticPdf(1));
    let clock = 1_700_000_000_000;
    const spyStorage: ScopedTenderStorageService = {
      ...baseStorage,
      async releaseJobLock(u, j, t, opts) {
        releaseAttempted = true;
        return baseStorage.releaseJobLock!(u, j, t, opts);
      },
    };
    await executeDurableHybridExtractionWorkflow(
      buildStartEvent({ jobId: 'job_local_margin_42', storagePath: sp }),
      new ReplayableInngestStepHarness(),
      {
        storage: spyStorage,
        leaseTtlMs: 30_000,
        pacingDelayMs: 0,
        nowMs: () => clock,
        hybridOptions: {
          customPerPageExtractor: async () => {
            clock += 20_000; // only 10s left (< 15s safety margin)
            return [{ pageNumber: 1, text: digitalFinText(42) }];
          },
          customTextBatchExecutor: async () => ({
            modelUsed: MODEL,
            rawJson: {
              needs_vision_escalation: false,
              pages_processed: [{ page_number: 1, is_scanned_or_degraded: false, detected_category: 'FINANCIAL', has_tables: false, has_qualification_criteria: true }],
              extracted_clauses: [{ criterion_id: 'FIN_42', criterion_type: 'FINANCIAL', source_page: 1, verbatim_quote: 'Turnover INR 42.00 Crore', summary: '42 Cr', requirement_status: 'MANDATORY', extracted_numeric_value: 42, extracted_unit: 'Cr', confidence: 0.95 }],
            },
          }),
        },
      }
    );
    assert.strictEqual(releaseAttempted, false);
  });

  // ── 43. Complete hybrid extraction -> automatic Stages 5-9 assessment ───
  await runTest('43. Complete durable extraction runs Stages 5-9 automatically, preserves Financial -> Technical -> Others & <2KB finalize output', async () => {
    const harness = new MockScopedStorageHarness();
    const storage = harness.createService('preview');
    const sp = 'preview-uploads/EMP001/e2e_43.pdf';
    harness.objects.set(sp, await createSyntheticPdf(2));

    const wfId = buildDurableWorkflowId({ environment: 'preview', userId: 'EMP001', jobId: 'job_e2e_43' });
    const finalizeStepId = buildDurableFinalizeStepId(wfId);
    let finalizeBytes = -1;
    const stepHarness = new ReplayableInngestStepHarness();
    stepHarness.afterRunHook = (id, res) => {
      if (id === finalizeStepId) {
        finalizeBytes = Buffer.byteLength(JSON.stringify(res), 'utf8');
      }
    };

    const wfRes = await executeDurableHybridExtractionWorkflow(
      buildStartEvent({ jobId: 'job_e2e_43', storagePath: sp, tenderTitle: 'End-to-End Test Tender 43' }),
      stepHarness,
      {
        storage,
        pacingDelayMs: 0,
        hybridOptions: {
          customPerPageExtractor: async () => [
            { pageNumber: 1, text: digitalFinText(25, 'Clause 4.1 Similar Work: Successfully completed 10 MLD WTP. Clause 5.1 GST & PAN registration mandatory.') },
            { pageNumber: 2, text: '' },
          ],
          customTextBatchExecutor: async () => ({
            modelUsed: MODEL,
            rawJson: {
              needs_vision_escalation: false,
              pages_processed: [{ page_number: 1, is_scanned_or_degraded: false, detected_category: 'FINANCIAL', has_tables: false, has_qualification_criteria: true }],
              extracted_clauses: [
                { criterion_id: 'FIN_43', criterion_type: 'FINANCIAL', clause_number: '3.1', parameter_key: 'avg_annual_turnover', source_page: 1, verbatim_quote: 'Minimum Average Annual Financial Turnover of INR 25.00 Crore', summary: 'Turnover INR 25 Cr', requirement_status: 'MANDATORY', extracted_numeric_value: 25, extracted_unit: 'Cr', confidence: 0.96 },
                { criterion_id: 'OTH_43', criterion_type: 'OTHERS', clause_number: '5.1', parameter_key: 'gst_registration', source_page: 1, verbatim_quote: 'GST & PAN registration mandatory', summary: 'GST & PAN', requirement_status: 'MANDATORY', confidence: 0.95 },
              ],
            },
          }),
          customVisionBatchRunner: async (_b, range) =>
            makeVisionSuccess(range, [2], [
              { criterion_type: 'TECHNICAL', clause_number: '4.1', parameter_key: 'similar_work_wtp', source_page: 2, verbatim_quote: 'Successfully completed 10 MLD WTP', summary: '10 MLD WTP', materiality: 'MANDATORY', confidence: 0.92 },
            ]),
        },
        onDownstreamAssessment: async ({ envelope, consolidated, pdfBuffer }) =>
          runAutomaticAssessmentForDurableJob({
            storage,
            envelope,
            consolidated,
            pdfBuffer,
            geminiApiKey: '',
            developerApiProjectTier: 'UNKNOWN',
            enableLiveGeminiSemanticCheck: false,
            modelName: MODEL,
          }),
      }
    );

    assert.strictEqual(wfRes.outcome, 'EXTRACTION_COMPLETED');
    assert.strictEqual(wfRes.progress?.assessment_completed, true);
    assert.strictEqual(wfRes.progress?.assessment_result_ready, true);
    assert.ok(finalizeBytes > 0 && finalizeBytes < 2048, `Expected finalize step payload < 2048 bytes, got ${finalizeBytes}`);

    const statusRes = await handleDurableJobStatusLookup({
      storage,
      userId: 'EMP001',
      jobId: 'job_e2e_43',
      includeResult: true,
    });
    assert.strictEqual(statusRes.httpStatus, 200);
    const resultObj: any = statusRes.body.result;
    assert.ok(resultObj && resultObj.evaluation_report);
    assert.deepStrictEqual(Object.keys(resultObj.sections), ['Financial', 'Technical', 'Others']);
    assert.deepStrictEqual(Object.keys(resultObj.top_card), ['financial', 'technical', 'others']);

    const directResultRes = await handleDurableJobResultLookup({
      storage,
      userId: 'EMP001',
      jobId: 'job_e2e_43',
    });
    assert.strictEqual(directResultRes.httpStatus, 200);
    assert.ok(['ELIGIBLE', 'NOT ELIGIBLE', 'CANNOT DETERMINE'].some(v => String((directResultRes.body.result as any).verdict || '').length > 0));
  });

  // ── 44. Incomplete extraction blocks automatic Stages 5-9 assessment ──────
  await runTest('44. Incomplete coverage blocks runAutomaticAssessmentForDurableJob and job-result returns 409', async () => {
    const harness = new MockScopedStorageHarness();
    const storage = harness.createService('preview');
    const sp = 'preview-uploads/EMP001/inc_44.pdf';
    const pdfBuf = await createSyntheticPdf(2);
    harness.objects.set(sp, pdfBuf);

    const incompleteState = createInitialCheckpointState({
      jobId: 'job_inc_44',
      documentSha256: 'inc44',
      filename: 'inc_44.pdf',
      totalPages: 2,
      batches: [{ batchIndex: 0, startPage: 1, endPage: 2, pageNumbers: [1, 2], overlapPages: [], priority: 'HIGH' }],
    });
    incompleteState.pageDispositions[1] = 'RELEVANT';
    incompleteState.pageDispositions[2] = 'PENDING';

    const incEnv: DurableJobCheckpointEnvelope = {
      jobId: 'job_inc_44',
      userId: 'EMP001',
      environment: 'preview',
      storagePath: sp,
      filename: 'inc_44.pdf',
      tenderTitle: 'Incomplete 44',
      projectCategory: 'EPC',
      jvMode: 'desire_alone',
      status: 'PAUSED_RETRY',
      pauseReason: 'Page 2 pending',
      quotaState: 'OK',
      checkpointState: incompleteState,
      updatedAt: new Date().toISOString(),
    };
    await storage.uploadCheckpoint('EMP001', 'job_inc_44', incEnv as unknown as Record<string, unknown>);

    await assert.rejects(
      () =>
        runAutomaticAssessmentForDurableJob({
          storage,
          envelope: incEnv,
          consolidated: {
            clauses: [],
            anchors: [],
            reconstructedTables: [],
            tableQualitySummary: { totalTables: 0, reliableTables: 0, needsReviewTables: 0, unreliableTables: 0, multiPageTables: 0 },
            conflictReport: { hasUnresolvedConflicts: false, unresolvedConflicts: [], corrigendumOverrides: [], preservedAlternatives: [], totalParametersChecked: 0, auditNotes: [] },
          },
          pdfBuffer: pdfBuf,
          modelName: MODEL,
        }),
      /\[ASSESSMENT_GATE_BLOCKED\]/
    );

    const resultLookup = await handleDurableJobResultLookup({
      storage,
      userId: 'EMP001',
      jobId: 'job_inc_44',
    });
    assert.strictEqual(resultLookup.httpStatus, 409);
    assert.strictEqual(resultLookup.body.error_type, 'EXTRACTION_NOT_COMPLETED');
  });

  // ── 45. Browser-close & return workflow simulation ────────────────────────
  await runTest('45. User starts job, closes browser, returns later via job-status?include_result=true and gets completed report', async () => {
    const harness = new MockScopedStorageHarness();
    const storage = harness.createService('preview');
    const sp = 'preview-uploads/EMP001/browser_close_45.pdf';
    harness.objects.set(sp, await createSyntheticPdf(1));

    let queuedEvt: DurableHybridStartEventData | null = null;
    const startRes = await handleStartDurableExtractionRequest({
      storage,
      inngestDiag: { configured: true, mode: 'cloud', missingVars: [], warnings: [] },
      userId: 'EMP001',
      body: { storage_path: sp, filename: 'browser_close_45.pdf', tender_title: 'Return Flow 45' },
      sendEvent: async ev => {
        queuedEvt = ev.data;
      },
    });
    assert.strictEqual(startRes.httpStatus, 202);
    const jobId = String(startRes.body.job_id);

    // Background Inngest worker finishes while user's browser tab is closed
    await executeDurableHybridExtractionWorkflow(queuedEvt!, new ReplayableInngestStepHarness(), {
      storage,
      pacingDelayMs: 0,
      hybridOptions: {
        customPerPageExtractor: async () => [{ pageNumber: 1, text: digitalFinText(20) }],
        customTextBatchExecutor: async () => ({
          modelUsed: MODEL,
          rawJson: {
            needs_vision_escalation: false,
            pages_processed: [{ page_number: 1, is_scanned_or_degraded: false, detected_category: 'FINANCIAL', has_tables: false, has_qualification_criteria: true }],
            extracted_clauses: [{ criterion_id: 'FIN_45', criterion_type: 'FINANCIAL', clause_number: '3.1', source_page: 1, verbatim_quote: 'Minimum Average Annual Financial Turnover of INR 20.00 Crore', summary: 'Turnover INR 20 Cr', requirement_status: 'MANDATORY', extracted_numeric_value: 20, extracted_unit: 'Cr', confidence: 0.95 }],
          },
        }),
      },
      onDownstreamAssessment: async ({ envelope, consolidated, pdfBuffer }) =>
        runAutomaticAssessmentForDurableJob({
          storage,
          envelope,
          consolidated,
          pdfBuffer,
          enableLiveGeminiSemanticCheck: false,
          modelName: MODEL,
        }),
    });

    // User returns in fresh browser session -> fetches persisted status + result
    const returned = await handleDurableJobStatusLookup({
      storage,
      userId: 'EMP001',
      jobId,
      includeResult: true,
    });
    assert.strictEqual(returned.httpStatus, 200);
    assert.strictEqual((returned.body.job as any).workflow_status, 'EXTRACTION_COMPLETED');
    assert.strictEqual((returned.body.job as any).assessment_completed, true);
    assert.ok((returned.body.result as any)?.evaluation_report);
    const uiSnap = buildProgressSnapshotFromDurableJob(returned.body.job as Record<string, any>);
    assert.strictEqual(uiSnap.overallStatus, 'COMPLETED');
    assert.strictEqual(uiSnap.overallAssessmentPercent, 100);
  });

  // ── 46. buildProgressSnapshotFromDurableJob never fakes 100% ─────────────
  await runTest('46. buildProgressSnapshotFromDurableJob keeps overallAssessmentPercent < 100 across QUEUED, RUNNING, PAUSED_QUOTA, INCOMPLETE_REVIEW_REQUIRED', () => {
    const q = buildProgressSnapshotFromDurableJob({
      filename: 't.pdf',
      workflow_status: 'QUEUED',
      pages_total: 0,
      pages_extracted_successfully: 0,
      total_batches: 0,
      completed_batches: 0,
    });
    assert.strictEqual(q.overallStatus, 'RUNNING');
    assert.ok(q.overallAssessmentPercent < 100);

    const runMid = buildProgressSnapshotFromDurableJob({
      filename: 't.pdf',
      workflow_status: 'RUNNING',
      pages_total: 100,
      pages_extracted_successfully: 50,
      pages_unresolved: 50,
      total_batches: 30,
      completed_batches: 15,
      current_batch_mode: 'TEXT_ONLY_SEMANTIC',
    });
    assert.strictEqual(runMid.documentReadingPercent, 50);
    assert.ok(runMid.overallAssessmentPercent < 100);

    const inc = buildProgressSnapshotFromDurableJob({
      filename: 't.pdf',
      workflow_status: 'INCOMPLETE_REVIEW_REQUIRED',
      pages_total: 10,
      pages_extracted_successfully: 9,
      pages_unresolved: 1,
      pages_failed: 1,
      failed_batches: 1,
      total_batches: 4,
      completed_batches: 3,
      assessment_completed: false,
    });
    assert.strictEqual(inc.overallStatus, 'INCOMPLETE');
    assert.ok(inc.overallAssessmentPercent < 100);
  });

  // ── 47. EligibilityChecker.tsx durable frontend wiring audit ─────────────
  await runTest('47. EligibilityChecker.tsx connects to start-durable-extraction, polls job-status?include_result=true without setInterval, and fails closed on 503', () => {
    const checkerSrc = fs.readFileSync(
      path.join(__dirname, '..', 'apps', 'web', 'src', 'components', 'EligibilityChecker.tsx'),
      'utf8'
    );
    assert.ok(checkerSrc.includes('/tender/start-durable-extraction'));
    assert.ok(checkerSrc.includes('/tender/job-status?job_id='));
    assert.ok(checkerSrc.includes('include_result=true'));
    assert.ok(checkerSrc.includes('buildProgressSnapshotFromDurableJob'));
    assert.ok(!/\bsetInterval\s*\(/.test(checkerSrc), 'Must use recursive setTimeout instead of setInterval');
    assert.ok(checkerSrc.includes('handoffToDurablePolling'));
    assert.ok(checkerSrc.includes('startPollingDurableJob'));
  });

  // ── 48. No Next.js middleware/rewrite blocks /api/inngest ────────────────
  await runTest('48. No Next.js middleware/proxy/config rewrite intercepts /api/inngest & route registers nodejs runtime + 3 functions', () => {
    const repoRoot = path.join(__dirname, '..');
    const middlewareCandidates = [
      path.join(repoRoot, 'apps', 'web', 'middleware.ts'),
      path.join(repoRoot, 'apps', 'web', 'middleware.js'),
      path.join(repoRoot, 'apps', 'web', 'src', 'middleware.ts'),
      path.join(repoRoot, 'apps', 'web', 'src', 'middleware.js'),
      path.join(repoRoot, 'apps', 'web', 'proxy.ts'),
      path.join(repoRoot, 'apps', 'web', 'src', 'proxy.ts'),
    ];
    for (const candidate of middlewareCandidates) {
      assert.strictEqual(fs.existsSync(candidate), false, `Unexpected middleware/proxy file: ${candidate}`);
    }

    const nextConfigSrc = fs.readFileSync(path.join(repoRoot, 'apps', 'web', 'next.config.js'), 'utf8');
    assert.ok(!/\brewrites\b|\bredirects\b/.test(nextConfigSrc), 'next.config.js must not redirect/rewrite /api/inngest');

    const inngestRouteSrc = fs.readFileSync(
      path.join(repoRoot, 'apps', 'web', 'src', 'app', 'api', 'inngest', 'route.ts'),
      'utf8'
    );
    assert.ok(inngestRouteSrc.includes("export const runtime = 'nodejs'"));
    assert.ok(inngestRouteSrc.includes('export const maxDuration = 300'));
    assert.ok(inngestRouteSrc.includes('extractionOrchestrator'));
    assert.ok(inngestRouteSrc.includes('extractionBatchWorker'));
    assert.ok(inngestRouteSrc.includes('hybridEligibilityExtractionWorkflow'));
  });

  // ── 49. Inngest serve() reaches SDK & rejects invalid/unsigned requests ──
  await runTest('49. Inngest serve() handles /api/inngest directly without login redirect and rejects unsigned/invalid signatures', async () => {
    const cloudClient = new Inngest({
      id: inngest.id,
      isDev: false,
      eventKey: 'test-event-key-0123456789abcdef',
    });
    const functions = [
      extractionOrchestrator,
      extractionBatchWorker,
      hybridEligibilityExtractionWorkflow,
    ];
    const cloudHandler = serve({
      client: cloudClient,
      signingKey: 'signkey-prod-0123456789abcdef0123456789abcdef',
      functions,
    });

    const getUnsigned = await cloudHandler.GET(
      new Request('https://preview.example.com/api/inngest', { method: 'GET' }) as any,
      {}
    );
    assert.ok(getUnsigned.status !== 302 && getUnsigned.status !== 307, `Unexpected redirect ${getUnsigned.status}`);
    assert.strictEqual(getUnsigned.headers.get('location'), null);
    assert.strictEqual(getUnsigned.status, 401);
    assert.strictEqual(getUnsigned.headers.get('x-inngest-sdk-handled'), 'true');
    assert.ok((getUnsigned.headers.get('content-type') || '').includes('application/json'));

    const postBadSig = await cloudHandler.POST(
      new Request('https://preview.example.com/api/inngest', {
        method: 'POST',
        headers: {
          'content-type': 'application/json',
          'x-inngest-signature': 't=1700000000&s=deadbeefdeadbeefdeadbeefdeadbeefdeadbeefdeadbeefdeadbeefdeadbeef',
        },
        body: JSON.stringify({}),
      }) as any,
      {}
    );
    assert.strictEqual(postBadSig.status, 401);
    assert.strictEqual(postBadSig.headers.get('location'), null);
    assert.strictEqual(postBadSig.headers.get('x-inngest-sdk-handled'), 'true');

    const putUnsigned = await cloudHandler.PUT(
      new Request('https://preview.example.com/api/inngest', { method: 'PUT' }) as any,
      {}
    );
    assert.strictEqual(putUnsigned.status, 401);
    assert.strictEqual(putUnsigned.headers.get('x-inngest-sdk-handled'), 'true');

    // Also verify all 3 registered workflow functions introspect cleanly via SDK without login redirect
    const devClient = new Inngest({ id: inngest.id, isDev: true });
    const devHandler = serve({ client: devClient, functions });
    const devGet = await devHandler.GET(
      new Request('https://preview.example.com/api/inngest', { method: 'GET' }) as any,
      {}
    );
    assert.strictEqual(devGet.status, 200);
    assert.strictEqual(devGet.headers.get('x-inngest-sdk-handled'), 'true');
    const devJson = await devGet.json();
    assert.strictEqual(devJson.function_count, 3);
  });

  // ── 50. Unauthenticated pages & API auth guards remain intact ────────────
  await runTest('50. App login gate and employee-scoped API authentication guards remain enforced', () => {
    const repoRoot = path.join(__dirname, '..');
    const pageSrc = fs.readFileSync(path.join(repoRoot, 'apps', 'web', 'src', 'app', 'page.tsx'), 'utf8');
    assert.ok(pageSrc.includes('<LoginLanding'));

    const routeSrc = fs.readFileSync(
      path.join(repoRoot, 'apps', 'web', 'src', 'app', 'api', 'v1', '[...path]', 'route.ts'),
      'utf8'
    );
    const matches = routeSrc.match(/if \(!session\)/g) || [];
    assert.ok(matches.length >= 5, `Expected >= 5 API !session auth guards, found ${matches.length}`);
    for (const protectedRoute of [
      "subPath === 'tender/upload-url'",
      "subPath === 'tender/job-status'",
      "subPath === 'tender/job-result'",
      "subPath === 'tender/start-durable-extraction'",
    ]) {
      const idx = routeSrc.indexOf(protectedRoute);
      assert.ok(idx !== -1, `Missing route handler for ${protectedRoute}`);
      assert.ok(
        routeSrc.slice(idx, idx + 350).includes('if (!session)'),
        `Missing !session 401 guard in ${protectedRoute}`
      );
    }
  });

  // ── 51. Inngest Free Tier concurrency limits (all <= 5) ──────────────────
  await runTest('51. All registered Inngest functions stay within Free Tier concurrency limit (<= 5, orchestrator = 2)', () => {
    const repoRoot = path.join(__dirname, '..');
    const orchSrc = fs.readFileSync(path.join(repoRoot, 'apps', 'web', 'src', 'inngest', 'orchestrator.ts'), 'utf8');
    const workerSrc = fs.readFileSync(path.join(repoRoot, 'apps', 'web', 'src', 'inngest', 'batchWorker.ts'), 'utf8');
    const hybridSrc = fs.readFileSync(path.join(repoRoot, 'apps', 'web', 'src', 'inngest', 'hybridExtractionWorkflow.ts'), 'utf8');

    const orchMatch = orchSrc.match(/concurrency:\s*\{\s*limit:\s*(\d+)/);
    const workerMatch = workerSrc.match(/concurrency:\s*\{\s*limit:\s*(\d+)/);
    const hybridMatch = hybridSrc.match(/concurrency:\s*\[\s*\{\s*limit:\s*(\d+)/);

    assert.ok(orchMatch, 'Missing concurrency limit on extractionOrchestrator');
    assert.ok(workerMatch, 'Missing concurrency limit on extractionBatchWorker');
    assert.ok(hybridMatch, 'Missing concurrency limit on hybridEligibilityExtractionWorkflow');

    const orchLimit = Number(orchMatch[1]);
    const workerLimit = Number(workerMatch[1]);
    const hybridLimit = Number(hybridMatch[1]);

    assert.strictEqual(orchLimit, 2);
    assert.ok(workerLimit <= 5, `batchWorker concurrency ${workerLimit} exceeds Free Tier limit 5`);
    assert.ok(hybridLimit <= 5, `hybridExtractionWorkflow concurrency ${hybridLimit} exceeds Free Tier limit 5`);
  });

  console.log(`\nSummary: ${passed} passed, ${failed} failed\n`);
  if (failed > 0) process.exit(1);
}

main().catch(err => {
  console.error(err);
  process.exit(1);
});
