/**
 * Durable Background Orchestration for Hybrid Eligibility Extraction (Phase D4.4.47)
 *
 * Bridges D4.4.46 `hybridExtractionEngine.ts` to durable, crash-resilient, browser-independent
 * Inngest step orchestration while preserving:
 *  - Strict employee + environment + job ownership binding (ZERO cross-employee SHA-256 reuse)
 *  - Atomic create-if-not-exists Storage lease locks (`upsert: false`) + Inngest concurrency limits
 *  - Monotonic checkpoint persistence so replayed/lagging steps never downgrade completed work
 *  - Strictly gated, once-only idempotent finalization (`Financial -> Technical -> Others`)
 *  - Exclusively `gemini-3.1-flash-lite` on Gemini Developer API Free Tier
 */

import * as crypto from 'crypto';
import type {
  DurableJobCheckpointEnvelope,
  DurableWorkflowLifecycleStatus,
  DurableWorkflowMetadata,
  JobLeaseRecord,
  ScopedTenderStorageService,
  TenderStorageEnvironment,
} from './tenderStorageIsolation';
import {
  DESIRE_ENERGY_COMPANY_ID,
  validatePrimaryBidderAndPartner,
} from './primaryBidderResolver';
import {
  LOCK_RELEASE_SAFETY_MARGIN_MS,
  SupabaseStorageCheckpointStore,
  resolveTenderStorageEnvironment,
  sanitizeStorageSegment,
  validateScopedStoragePath,
} from './tenderStorageIsolation';
import {
  enqueueSinglePageRetriesForUnreadablePages,
  evaluateCheckpointCoverage,
  getPermanentlyFailedPages,
  getRetryableFailedPages,
  requeueDeferredBatchesForRetry,
  type CheckpointBatchRecord,
  type CheckpointCoverageReport,
  type ExtractionCheckpointState,
  type PageExtractionState,
} from './extractionCheckpoint';
import { analysePdfIntelligence, type PdfIntelligenceAnalysisResult } from './pdfIntelligenceAnalyser';
import {
  consolidateHybridCriteria,
  executeSingleHybridBatchStep,
  type HybridConsolidatedResult,
  type HybridExtractionOptions,
} from './hybridExtractionEngine';
import { INTER_BATCH_DELAY_MS_DEFAULT } from './geminiVisionClient';
import { createHybridCheckpointStateFromIntelligencePlan } from './extractionCheckpoint';

// ─── CONFIGURATION DIAGNOSTIC (SECRET-FREE) ─────────────────────────────────

export interface InngestDurableConfigDiagnostic {
  configured: boolean;
  mode: 'cloud' | 'dev' | 'unconfigured';
  missingVars: string[];
  warnings: string[];
}

/**
 * Secret-free configuration check verifying whether Inngest credentials are present
 * for durable background workflow dispatch & signed webhook execution.
 * Never returns or logs credential values.
 */
export function diagnoseInngestDurableConfig(
  envOverrides?: Record<string, string | undefined>
): InngestDurableConfigDiagnostic {
  const env = envOverrides ?? (typeof process !== 'undefined' && process.env ? process.env : {});
  const hasEventKey = Boolean(String(env.INNGEST_EVENT_KEY || '').trim());
  const hasSigningKey = Boolean(String(env.INNGEST_SIGNING_KEY || '').trim());
  const isDevServer = ['1', 'true', 'yes'].includes(String(env.INNGEST_DEV || '').trim().toLowerCase());

  if (hasEventKey && hasSigningKey) {
    return {
      configured: true,
      mode: 'cloud',
      missingVars: [],
      warnings: [],
    };
  }

  if (isDevServer) {
    const missing: string[] = [];
    if (!hasEventKey) missing.push('INNGEST_EVENT_KEY');
    if (!hasSigningKey) missing.push('INNGEST_SIGNING_KEY');
    return {
      configured: true,
      mode: 'dev',
      missingVars: missing,
      warnings: ['Running in INNGEST_DEV local mode; production/preview cloud execution requires INNGEST_EVENT_KEY and INNGEST_SIGNING_KEY.'],
    };
  }

  const missingVars: string[] = [];
  if (!hasEventKey) missingVars.push('INNGEST_EVENT_KEY');
  if (!hasSigningKey) missingVars.push('INNGEST_SIGNING_KEY');

  return {
    configured: false,
    mode: 'unconfigured',
    missingVars,
    warnings: [
      `Inngest durable background orchestration is not configured on this environment (missing: ${missingVars.join(', ')}).`,
    ],
  };
}

// ─── DETERMINISTIC IDENTITIES ───────────────────────────────────────────────

export function buildDurableWorkflowId(params: {
  environment: TenderStorageEnvironment;
  userId: string;
  jobId: string;
}): string {
  const env = params.environment === 'production' ? 'production' : 'preview';
  const safeUser = sanitizeStorageSegment(params.userId, 'anon');
  const safeJob = sanitizeStorageSegment(params.jobId, 'job');
  return `${env}:${safeUser}:${safeJob}`;
}

export function buildStartEventIdempotencyKey(params: {
  environment: TenderStorageEnvironment;
  userId: string;
  jobId: string;
  triggerSequence?: number;
}): string {
  const wfId = buildDurableWorkflowId(params);
  const seq = typeof params.triggerSequence === 'number' && params.triggerSequence >= 1
    ? Math.trunc(params.triggerSequence)
    : 1;
  return `${wfId}:seq${seq}`;
}

export function buildDurableBatchStepId(
  workflowId: string,
  batch: Pick<CheckpointBatchRecord, 'batchIndex' | 'startPage' | 'endPage' | 'batchMode' | 'escalatedFromText' | 'attemptCount'>
): string {
  const mode = batch.batchMode ?? 'VISION_MULTIMODAL';
  const esc = batch.escalatedFromText ? ':esc' : '';
  return `hybrid-batch:${workflowId}:b${batch.batchIndex}:p${batch.startPage}-${batch.endPage}:${mode}${esc}:a${batch.attemptCount ?? 0}`;
}

export function buildDurableSleepStepId(
  workflowId: string,
  batchIndex: number,
  attemptCount: number,
  kind: 'pacing' | 'retry_backoff'
): string {
  return `hybrid-sleep:${workflowId}:b${batchIndex}:a${attemptCount}:${kind}`;
}

export function buildDurableFinalizeStepId(workflowId: string): string {
  return `hybrid-finalize:${workflowId}`;
}

// ─── WORKFLOW EVENT, STEP RUNTIME & PROGRESS CONTRACTS ──────────────────────

export interface DurableHybridStartEventData {
  workflowKey: string;
  idempotencyKey: string;
  jobId: string;
  userId: string;
  environment: TenderStorageEnvironment;
  storagePath: string;
  filename: string;
  tenderTitle: string;
  projectCategory: string;
  leadCompanyId?: string;
  jvMode: 'desire_alone' | 'with_jv';
  jvPartnerId?: string;
  retryDeferredBatches?: boolean;
  retryDeferredBatchIndices?: number[];
  requestedAtIso?: string;
}

export interface DurableStepRuntime {
  run<T>(id: string, fn: () => Promise<T>): Promise<T>;
  sleep(id: string, durationMs: number): Promise<void>;
}

export interface PersistedJobProgressView {
  job_id: string;
  user_id: string;
  environment: TenderStorageEnvironment;
  workflow_id: string;
  storage_path: string;
  filename: string;
  tender_title: string;
  project_category: string;
  lead_company_id: string;
  jv_mode: 'desire_alone' | 'with_jv';
  jv_partner_id: string;
  status: DurableJobCheckpointEnvelope['status'];
  workflow_status: DurableWorkflowLifecycleStatus;
  pause_reason: string | null;
  quota_state: DurableJobCheckpointEnvelope['quotaState'];
  total_pages: number;
  pages_total: number;
  pages_processed: number;
  pages_extracted_successfully: number;
  pages_pending: number;
  pages_retry_pending: number;
  pages_failed: number;
  pages_permanently_unreadable?: number;
  failed_page_numbers?: number[];
  failed_page_details?: PageExtractionState[];
  extraction_completion_percent?: number;
  extraction_status?: 'COMPLETE' | 'COMPLETED_WITH_ERRORS' | 'IN_PROGRESS' | 'NO_USABLE_PAGES';
  pages_unresolved: number;
  total_batches: number;
  completed_batches: number;
  pending_batches: number[];
  pending_batch_count: number;
  failed_batches: number;
  deferred_failed_batches: number;
  blocking_failed_batches: number;
  current_batch_mode: 'TEXT_ONLY_SEMANTIC' | 'VISION_MULTIMODAL' | null;
  last_progress_at: string | null;
  next_retry_at: string | null;
  human_review_required_pages: number[];
  finalized_at: string | null;
  finalized_summary: DurableWorkflowMetadata['finalizedResultSummary'] | null;
  downstream_assessment_eligible: boolean;
  assessment_completed: boolean;
  assessment_result_ready: boolean;
  checkpoint_version: number;
  resumable: boolean;
  updated_at: string;
}

export function mapLifecycleToEnvelopeStatus(
  lifecycle: DurableWorkflowLifecycleStatus
): DurableJobCheckpointEnvelope['status'] {
  switch (lifecycle) {
    case 'QUEUED':
      return 'QUEUED';
    case 'RUNNING':
      return 'READING';
    case 'WAITING_RATE_LIMIT':
      return 'WAITING_RATE_LIMIT';
    case 'PAUSED_QUOTA':
      return 'PAUSED_QUOTA';
    case 'RETRY_PENDING':
      return 'PAUSED_RETRY';
    case 'EXTRACTION_COMPLETED':
      return 'COMPLETED';
    case 'COMPLETED_WITH_ERRORS':
      return 'COMPLETED_WITH_ERRORS';
    case 'INCOMPLETE_REVIEW_REQUIRED':
      return 'INCOMPLETE_REVIEW_REQUIRED';
    case 'FAILED':
      return 'FAILED';
  }
}

export function inferLifecycleFromEnvelope(
  env: DurableJobCheckpointEnvelope,
  coverage?: CheckpointCoverageReport
): DurableWorkflowLifecycleStatus {
  if (env.workflowMetadata?.lifecycleStatus) {
    return env.workflowMetadata.lifecycleStatus;
  }
  if (env.status === 'QUEUED') return 'QUEUED';
  if (env.status === 'PAUSED_QUOTA') return 'PAUSED_QUOTA';
  if (env.status === 'WAITING_RATE_LIMIT') return 'WAITING_RATE_LIMIT';
  if (env.status === 'INCOMPLETE_REVIEW_REQUIRED') return 'INCOMPLETE_REVIEW_REQUIRED';
  if (env.status === 'FAILED') return 'FAILED';
  if (env.status === 'COMPLETED_WITH_ERRORS') return 'COMPLETED_WITH_ERRORS';
  if (env.status === 'COMPLETED' && coverage?.isComplete) return 'EXTRACTION_COMPLETED';
  if (env.status === 'PAUSED_RETRY') return 'RETRY_PENDING';
  return 'RUNNING';
}

export function getUnresolvedHumanReviewPages(
  state: ExtractionCheckpointState,
  humanReviewPages?: number[]
): number[] {
  const tracked = humanReviewPages ?? state.humanReviewRequiredPages ?? [];
  const unresolved: number[] = [];
  for (const pg of tracked) {
    const disp = state.pageDispositions[pg] || 'PENDING';
    if (
      disp === 'PENDING' ||
      disp === 'PROCESSING' ||
      disp === 'PROCESSING_RETRY' ||
      disp === 'FAILED' ||
      disp === 'UNREADABLE' ||
      disp === 'NEEDS_REVIEW_EXHAUSTED' ||
      disp === 'NEEDS_REVIEW'
    ) {
      unresolved.push(pg);
    }
  }
  return Array.from(new Set(unresolved)).sort((a, b) => a - b);
}

/**
 * Derives consistent UI/API progress solely from persisted Storage envelope state
 * (zero dependence on volatile in-memory worker variables).
 */
export function buildPersistedJobProgressView(
  env: DurableJobCheckpointEnvelope
): PersistedJobProgressView {
  const batches = env.checkpointState?.batches || [];
  const coverage = env.checkpointState ? evaluateCheckpointCoverage(env.checkpointState) : null;
  const workflowStatus = inferLifecycleFromEnvelope(env, coverage ?? undefined);
  const completedBatches = coverage
    ? coverage.completedBatches
    : batches.filter(b => b.status === 'COMPLETED').length;
  const pendingBatches = coverage
    ? coverage.pendingBatches
    : batches
        .filter(b => b.status === 'PENDING' || b.status === 'RETRY_PENDING' || b.status === 'NEEDS_BISECTION')
        .map(b => b.batchIndex);
  const failedBatches = coverage
    ? coverage.failedBatches.length
    : batches.filter(b => b.status === 'FAILED' || b.status === 'DEFERRED_FAILED').length;
  const deferredFailedBatches =
    coverage?.deferredFailedBatches?.length ??
    batches.filter(b => b.status === 'DEFERRED_FAILED').length;
  const blockingFailedBatches =
    coverage?.blockingFailedBatches?.length ??
    batches.filter(b => b.status === 'FAILED').length;

  const pagesTotal = coverage?.pagesTotal ?? env.checkpointState?.totalPages ?? 0;
  const pagesExtractedSuccessfully =
    coverage?.pagesExtractedSuccessfully ?? coverage?.terminalPagesCount ?? 0;
  const pagesPending =
    coverage?.pagesPending ?? Math.max(0, pagesTotal - pagesExtractedSuccessfully);
  const pagesRetryPending = coverage?.pagesRetryPending ?? 0;
  const pagesFailed = coverage?.pagesFailed ?? 0;
  const pagesUnresolved =
    coverage?.pagesUnresolved ?? Math.max(0, pagesTotal - pagesExtractedSuccessfully);
  const permanentlyUnreadablePages = coverage?.permanentlyUnreadablePages ?? [];
  const failedPageNumbers = coverage?.failedOrUnreadablePages ?? [];
  const failedPageDetails: PageExtractionState[] = failedPageNumbers.map((pg) => {
    const ps = env.checkpointState?.pageStates?.[pg];
    return (
      ps ?? {
        pageNumber: pg,
        status:
          env.checkpointState?.pageDispositions?.[pg] === 'FAILED_UNREADABLE'
            ? 'FAILED_UNREADABLE'
            : 'RETRY_PENDING',
        attempts: 1,
        maxAttempts: 3,
        errorCategory: 'UNREADABLE_CONTENT',
        failureReason: 'Page extraction failed.',
        lastAttemptAt: env.updatedAt ?? null,
      }
    );
  });
  const extractionCompletionPercent =
    coverage?.extractionCompletionPercent ??
    (pagesTotal > 0 ? Math.round((pagesExtractedSuccessfully / pagesTotal) * 10000) / 100 : 0);
  const extractionStatus = coverage?.extractionStatus ?? 'IN_PROGRESS';
  const hasRetryableWork =
    pagesPending > 0 ||
    pagesRetryPending > 0 ||
    pendingBatches.length > 0 ||
    (env.checkpointState ? getRetryableFailedPages(env.checkpointState).length > 0 : false);
  const assessmentResultReady = Boolean(
    env.workflowMetadata?.finalizedAt && env.workflowMetadata?.assessmentCompleted
  );
  const pendingDownstreamOnly =
    Boolean(coverage?.isComplete || coverage?.canProceedWithPartialAssessment) && !assessmentResultReady;

  const unresolvedHumanPages = env.checkpointState
    ? getUnresolvedHumanReviewPages(
        env.checkpointState,
        env.workflowMetadata?.humanReviewRequiredPages
      )
    : env.workflowMetadata?.humanReviewRequiredPages || [];

  const nextActiveBatch = batches.find(
    b => b.status === 'PENDING' || b.status === 'RETRY_PENDING' || b.status === 'NEEDS_BISECTION'
  );

  return {
    job_id: env.jobId,
    user_id: env.userId,
    environment: env.environment,
    workflow_id:
      env.workflowMetadata?.workflowId ||
      buildDurableWorkflowId({
        environment: env.environment,
        userId: env.userId,
        jobId: env.jobId,
      }),
    storage_path: env.storagePath,
    filename: env.filename,
    tender_title: env.tenderTitle,
    project_category: env.projectCategory,
    lead_company_id: env.leadCompanyId || DESIRE_ENERGY_COMPANY_ID,
    jv_mode: env.jvMode,
    jv_partner_id: env.jvPartnerId || '',
    status: env.status,
    workflow_status: workflowStatus,
    pause_reason: env.pauseReason,
    quota_state: env.quotaState,
    total_pages: pagesTotal,
    pages_total: pagesTotal,
    pages_processed: pagesExtractedSuccessfully,
    pages_extracted_successfully: pagesExtractedSuccessfully,
    pages_pending: pagesPending,
    pages_retry_pending: pagesRetryPending,
    pages_failed: pagesFailed,
    pages_permanently_unreadable: permanentlyUnreadablePages.length,
    failed_page_numbers: failedPageNumbers,
    failed_page_details: failedPageDetails,
    extraction_completion_percent: extractionCompletionPercent,
    extraction_status: extractionStatus,
    pages_unresolved: pagesUnresolved,
    total_batches: batches.length,
    completed_batches: completedBatches,
    pending_batches: pendingBatches,
    pending_batch_count: pendingBatches.length,
    failed_batches: failedBatches,
    deferred_failed_batches: deferredFailedBatches,
    blocking_failed_batches: blockingFailedBatches,
    current_batch_mode:
      env.workflowMetadata?.currentBatchMode ??
      (nextActiveBatch ? nextActiveBatch.batchMode ?? 'VISION_MULTIMODAL' : null),
    last_progress_at: env.workflowMetadata?.lastProgressAt ?? env.updatedAt ?? null,
    next_retry_at: env.workflowMetadata?.nextRetryAt ?? null,
    human_review_required_pages: unresolvedHumanPages,
    finalized_at: env.workflowMetadata?.finalizedAt ?? null,
    finalized_summary: env.workflowMetadata?.finalizedResultSummary ?? null,
    downstream_assessment_eligible: Boolean(env.workflowMetadata?.downstreamAssessmentEligible),
    assessment_completed: Boolean(env.workflowMetadata?.assessmentCompleted),
    assessment_result_ready: assessmentResultReady,
    checkpoint_version: env.workflowMetadata?.checkpointVersion ?? 0,
    resumable:
      !assessmentResultReady &&
      (hasRetryableWork ||
        pendingDownstreamOnly ||
        env.status === 'QUEUED' ||
        env.status === 'PAUSED_CONTINUE' ||
        env.status === 'PAUSED_QUOTA' ||
        env.status === 'PAUSED_RETRY' ||
        env.status === 'WAITING_RATE_LIMIT' ||
        env.status === 'INCOMPLETE_REVIEW_REQUIRED' ||
        env.status === 'READING'),
    updated_at: env.updatedAt,
  };
}

// ─── MONOTONIC CHECKPOINT MERGE ─────────────────────────────────────────────

function isTerminalExtractedDisposition(d?: string): boolean {
  return d === 'RELEVANT' || d === 'REVIEWED_NO_CRITERIA' || d === 'NEEDS_REVIEW';
}

function mergeSinglePageExtractionState(
  pageNumber: number,
  persistedState: PageExtractionState | undefined,
  candidateState: PageExtractionState | undefined,
  mergedDisposition: string | undefined
): PageExtractionState | undefined {
  if (!persistedState && !candidateState) return undefined;

  const maxAttempts = Math.max(
    persistedState?.maxAttempts ?? 3,
    candidateState?.maxAttempts ?? 3
  );
  const highestAttempts = Math.max(
    persistedState?.attempts ?? 0,
    candidateState?.attempts ?? 0
  );

  // Explicit state-aware precedence:
  // 1. Genuine SUCCEEDED always wins (can supersede FAILED_UNREADABLE, never regresses)
  if (
    persistedState?.status === 'SUCCEEDED' ||
    candidateState?.status === 'SUCCEEDED' ||
    isTerminalExtractedDisposition(mergedDisposition)
  ) {
    const winner =
      candidateState?.status === 'SUCCEEDED'
        ? candidateState
        : persistedState?.status === 'SUCCEEDED'
          ? persistedState
          : candidateState ?? persistedState!;
    return {
      pageNumber,
      status: 'SUCCEEDED',
      attempts: Math.max(1, highestAttempts),
      maxAttempts,
      errorCategory: null,
      failureReason: null,
      lastAttemptAt: winner.lastAttemptAt ?? persistedState?.lastAttemptAt ?? candidateState?.lastAttemptAt ?? null,
    };
  }

  // 2. FAILED_UNREADABLE cannot regress to PENDING or RETRY_PENDING and never loses attempts
  if (persistedState?.status === 'FAILED_UNREADABLE' || candidateState?.status === 'FAILED_UNREADABLE') {
    const winner =
      persistedState?.status === 'FAILED_UNREADABLE' && candidateState?.status === 'FAILED_UNREADABLE'
        ? (candidateState.attempts ?? 0) >= (persistedState.attempts ?? 0)
          ? candidateState
          : persistedState
        : persistedState?.status === 'FAILED_UNREADABLE'
          ? persistedState
          : candidateState!;
    return {
      pageNumber,
      status: 'FAILED_UNREADABLE',
      attempts: highestAttempts,
      maxAttempts,
      errorCategory: winner.errorCategory ?? null,
      failureReason: winner.failureReason ?? null,
      lastAttemptAt: winner.lastAttemptAt ?? null,
    };
  }

  // 3. RETRY_PENDING preserves the higher attempt count and latest error metadata
  if (persistedState?.status === 'RETRY_PENDING' || candidateState?.status === 'RETRY_PENDING') {
    const winner =
      (persistedState?.attempts ?? 0) > (candidateState?.attempts ?? 0)
        ? persistedState!
        : (candidateState?.attempts ?? 0) > (persistedState?.attempts ?? 0)
          ? candidateState!
          : candidateState?.status === 'RETRY_PENDING'
            ? candidateState
            : persistedState!;
    return {
      pageNumber,
      status: 'RETRY_PENDING',
      attempts: highestAttempts,
      maxAttempts,
      errorCategory: winner.errorCategory ?? persistedState?.errorCategory ?? candidateState?.errorCategory ?? null,
      failureReason: winner.failureReason ?? persistedState?.failureReason ?? candidateState?.failureReason ?? null,
      lastAttemptAt: winner.lastAttemptAt ?? persistedState?.lastAttemptAt ?? candidateState?.lastAttemptAt ?? null,
    };
  }

  // 4. PENDING fallback — never erase persisted entry if candidate lacks it
  const base = candidateState ?? persistedState!;
  return {
    ...base,
    pageNumber,
    attempts: highestAttempts,
    maxAttempts,
  };
}

/**
 * Merges a candidate updated checkpoint against the latest persisted Storage snapshot so
 * a replayed or slow worker can NEVER regress a COMPLETED batch, SUCCEEDED page,
 * terminal FAILED_UNREADABLE page, higher attempt count, or duplicate clauses/tables.
 */
export function mergeMonotonicCheckpointState(
  persisted: ExtractionCheckpointState | null,
  candidate: ExtractionCheckpointState
): ExtractionCheckpointState {
  if (!persisted || persisted.jobId !== candidate.jobId || persisted.documentSha256 !== candidate.documentSha256) {
    return candidate;
  }

  const mergedDispositions = { ...candidate.pageDispositions };
  for (let p = 1; p <= candidate.totalPages; p++) {
    const pDisp = persisted.pageDispositions[p];
    const cDisp = mergedDispositions[p];
    if (isTerminalExtractedDisposition(pDisp) && !isTerminalExtractedDisposition(cDisp)) {
      mergedDispositions[p] = pDisp;
    } else if (
      pDisp === 'FAILED_UNREADABLE' &&
      !isTerminalExtractedDisposition(cDisp) &&
      cDisp !== 'FAILED_UNREADABLE'
    ) {
      // FAILED_UNREADABLE cannot regress to PENDING / PROCESSING_RETRY / FAILED / UNREADABLE
      mergedDispositions[p] = 'FAILED_UNREADABLE';
    }
  }

  const hasAnyPageStates = Boolean(persisted.pageStates || candidate.pageStates);
  let mergedPageStates: Record<number, PageExtractionState> | undefined = undefined;
  if (hasAnyPageStates) {
    mergedPageStates = {};
    const allPageNums = new Set<number>();
    for (const k of Object.keys(persisted.pageStates || {})) allPageNums.add(Number(k));
    for (const k of Object.keys(candidate.pageStates || {})) allPageNums.add(Number(k));
    for (const p of Array.from(allPageNums)) {
      if (!Number.isFinite(p) || p <= 0) continue;
      const merged = mergeSinglePageExtractionState(
        p,
        persisted.pageStates?.[p],
        candidate.pageStates?.[p],
        mergedDispositions[p]
      );
      if (merged) {
        mergedPageStates[p] = merged;
        if (merged.status === 'FAILED_UNREADABLE' && !isTerminalExtractedDisposition(mergedDispositions[p])) {
          mergedDispositions[p] = 'FAILED_UNREADABLE';
        }
      }
    }
  }

  // Preserve COMPLETED batches, terminally DEFERRED_FAILED batches, and any newer persisted batches
  // missing from a stale candidate (without resurrecting bisected parents or duplicating active single-page retries).
  const persistedByIdx = new Map(persisted.batches.map(b => [b.batchIndex, b]));
  const mergedByIdx = new Map<number, CheckpointBatchRecord>();

  for (const cb of candidate.batches) {
    const pb = persistedByIdx.get(cb.batchIndex);
    if (!pb) {
      mergedByIdx.set(cb.batchIndex, cb);
      continue;
    }
    if (pb.status === 'COMPLETED' && cb.status !== 'COMPLETED') {
      mergedByIdx.set(cb.batchIndex, pb);
      continue;
    }
    if (
      pb.status === 'DEFERRED_FAILED' &&
      cb.status !== 'COMPLETED' &&
      pb.pageNumbers.every(pg => mergedDispositions[pg] === 'FAILED_UNREADABLE')
    ) {
      mergedByIdx.set(cb.batchIndex, pb);
      continue;
    }
    mergedByIdx.set(cb.batchIndex, {
      ...cb,
      attemptCount: Math.max(pb.attemptCount ?? 0, cb.attemptCount ?? 0),
    });
  }

  for (const pb of persisted.batches) {
    if (mergedByIdx.has(pb.batchIndex)) continue;
    // Do not resurrect a non-terminal multi-page batch that candidate intentionally bisected into smaller sub-batches
    const isReplacedByCandidateBisection =
      pb.status !== 'COMPLETED' &&
      pb.status !== 'DEFERRED_FAILED' &&
      pb.pageNumbers.length > 1 &&
      pb.pageNumbers.every(pg =>
        candidate.batches.some(
          cb =>
            cb.batchIndex > pb.batchIndex &&
            cb.pageNumbers.length < pb.pageNumbers.length &&
            cb.pageNumbers.includes(pg)
        )
      );
    if (isReplacedByCandidateBisection) {
      continue;
    }
    // Prevent duplicate active single-page retry batches for the same page across different batchIndex values
    if (pb.pageNumbers.length === 1 && pb.status !== 'COMPLETED' && pb.status !== 'DEFERRED_FAILED') {
      const targetPg = pb.pageNumbers[0];
      let dupCandidateKey: number | null = null;
      for (const [idx, existing] of mergedByIdx.entries()) {
        if (
          existing.pageNumbers.length === 1 &&
          existing.pageNumbers[0] === targetPg &&
          existing.status !== 'COMPLETED' &&
          existing.status !== 'DEFERRED_FAILED' &&
          !persistedByIdx.has(idx)
        ) {
          dupCandidateKey = idx;
          break;
        }
      }
      if (dupCandidateKey !== null) {
        const dupCand = mergedByIdx.get(dupCandidateKey)!;
        mergedByIdx.delete(dupCandidateKey);
        mergedByIdx.set(pb.batchIndex, {
          ...pb,
          attemptCount: Math.max(pb.attemptCount ?? 0, dupCand.attemptCount ?? 0),
        });
        continue;
      }
    }
    mergedByIdx.set(pb.batchIndex, pb);
  }

  const mergedBatches = Array.from(mergedByIdx.values()).sort(
    (a, b) => a.batchIndex - b.batchIndex
  );

  const candidateHasBatch = (batchIdx: any) =>
    candidate.extractedClauses.some(c => c._batchIndex === batchIdx);
  const extraClauses = persisted.extractedClauses.filter(
    c => typeof c._batchIndex === 'number' && !candidateHasBatch(c._batchIndex)
  );
  const extraTables = persisted.extractedTables.filter(
    t => typeof t._batchIndex === 'number' && !candidate.extractedTables.some(ct => ct._batchIndex === t._batchIndex)
  );
  const extraAnchors = persisted.extractedAnchors.filter(
    a => typeof a._batchIndex === 'number' && !candidate.extractedAnchors.some(ca => ca._batchIndex === a._batchIndex)
  );

  return {
    ...candidate,
    pageDispositions: mergedDispositions,
    ...(mergedPageStates ? { pageStates: mergedPageStates } : {}),
    batches: mergedBatches,
    extractedClauses: [...candidate.extractedClauses, ...extraClauses],
    extractedTables: [...candidate.extractedTables, ...extraTables],
    extractedAnchors: [...candidate.extractedAnchors, ...extraAnchors],
    ocrFallbackPages: Array.from(
      new Set([...(persisted.ocrFallbackPages || []), ...(candidate.ocrFallbackPages || [])])
    ).sort((a, b) => a - b),
    escalatedToVisionPages: Array.from(
      new Set([...(persisted.escalatedToVisionPages || []), ...(candidate.escalatedToVisionPages || [])])
    ).sort((a, b) => a - b),
    updatedAt: new Date().toISOString(),
  };
}

// ─── MAIN DURABLE WORKFLOW EXECUTOR ──────────────────────────────────────────

export interface DurableOrchestrationDeps {
  storage: ScopedTenderStorageService;
  hybridOptions?: Omit<HybridExtractionOptions, 'jobId' | 'filename' | 'checkpointStore'>;
  /** Inter-batch pacing delay executed via durable `step.sleep`. Defaults to `INTER_BATCH_DELAY_MS_DEFAULT`. */
  pacingDelayMs?: number;
  /** Atomic job lease duration (ms). Defaults to 300,000 ms (5 min). */
  leaseTtlMs?: number;
  /** Optional safety cap on batch steps per invocation (useful for tests or manual slicing). */
  maxStepsPerRun?: number;
  /** Cap on consecutive transient retry-sleep cycles within one workflow run (prevents infinite sleep loops). */
  maxConsecutiveTransientRetries?: number;
  /** Optional downstream Stages 5-9 callback invoked strictly once after 100% coverage completes. */
  onDownstreamAssessment?: (params: {
    envelope: DurableJobCheckpointEnvelope;
    consolidated: HybridConsolidatedResult;
    pdfBuffer: Buffer;
  }) => Promise<{ assessmentCompleted?: boolean; assessmentResultPath?: string | null } | void>;
  /** Optional clock override for deterministic tests. */
  nowMs?: () => number;
}

export const DURABLE_STEP_REQUEST_TIMEOUT_MS = 45_000;
export const DURABLE_STEP_MAX_RETRIES = 1;
export const DURABLE_DEFAULT_LEASE_TTL_MS = 300_000;
export const DURABLE_MAX_CONSECUTIVE_TRANSIENT_RETRIES = 3;

export interface DurableWorkflowExecutionOutcome {
  outcome:
    | 'EXTRACTION_COMPLETED'
    | 'COMPLETED_WITH_ERRORS'
    | 'INCOMPLETE_REVIEW_REQUIRED'
    | 'PAUSED_QUOTA'
    | 'RETRY_PENDING'
    | 'SKIPPED_ACTIVE_LEASE'
    | 'STALE_LOCK_RECOVERY_REQUIRED'
    | 'FAILED';
  workflowId: string;
  jobId: string;
  stepsExecuted: number;
  batchesCompletedInRun: number;
  sleepCalls: Array<{ stepId: string; durationMs: number }>;
  finalized: boolean;
  downstreamAssessmentEligible: boolean;
  downstreamAssessmentInvoked: boolean;
  progress: PersistedJobProgressView | null;
  consolidated?: HybridConsolidatedResult;
  errorMessage?: string | null;
}

/**
 * Executes the complete durable hybrid extraction workflow against a `DurableStepRuntime`
 * (compatible directly with Inngest `step.run` + `step.sleep` or an offline replay harness).
 */
export async function executeDurableHybridExtractionWorkflow(
  payload: DurableHybridStartEventData,
  step: DurableStepRuntime,
  deps: DurableOrchestrationDeps
): Promise<DurableWorkflowExecutionOutcome> {
  const nowFn = deps.nowMs ?? (() => Date.now());
  const environment = resolveTenderStorageEnvironment(payload.environment);

  if (!payload.userId || !payload.jobId) {
    throw new Error('[DURABLE_AUTH_ERROR] Authenticated userId and jobId are mandatory for durable orchestration.');
  }

  const expectedWorkflowId = buildDurableWorkflowId({
    environment,
    userId: payload.userId,
    jobId: payload.jobId,
  });
  if (payload.workflowKey !== expectedWorkflowId) {
    throw new Error(
      `[DURABLE_WORKFLOW_MISMATCH] Expected workflowKey '${expectedWorkflowId}', received '${payload.workflowKey}'.`
    );
  }

  const pathValidation = validateScopedStoragePath({
    userId: payload.userId,
    rawPath: payload.storagePath,
    vercelEnv: environment,
  });
  if (!pathValidation.ok) {
    const err: any = new Error(pathValidation.reason || 'Forbidden storage path for employee session.');
    err.httpStatus = pathValidation.status;
    throw err;
  }

  const workerToken = crypto.randomUUID();
  const leaseTtlMs = Math.max(5_000, deps.leaseTtlMs ?? DURABLE_DEFAULT_LEASE_TTL_MS);
  const nowIso = () => new Date(nowFn()).toISOString();

  const sleepCalls: Array<{ stepId: string; durationMs: number }> = [];
  let stepsExecuted = 0;
  let batchesCompletedInRun = 0;
  let downstreamAssessmentInvoked = false;
  let cachedPdfBuffer: Buffer | null = null;
  let cachedAnalysis: PdfIntelligenceAnalysisResult | null = null;

  const ensurePdfBuffer = async (): Promise<Buffer> => {
    if (!cachedPdfBuffer) {
      const dl = await deps.storage.downloadUserObject(payload.userId, pathValidation.cleanPath);
      cachedPdfBuffer = dl.buffer;
    }
    return cachedPdfBuffer;
  };

  const ensureIntelligenceByPage = async (state: ExtractionCheckpointState) => {
    const needsText = state.batches.some(
      b => b.status !== 'COMPLETED' && b.status !== 'DEFERRED_FAILED' && b.batchMode === 'TEXT_ONLY_SEMANTIC'
    );
    if (!needsText) return new Map();
    if (!cachedAnalysis) {
      const buf = await ensurePdfBuffer();
      cachedAnalysis = await analysePdfIntelligence(buf, {
        visionMaxBatchSize: deps.hybridOptions?.visionMaxBatchSize,
        textMaxBatchSize: deps.hybridOptions?.textMaxBatchSize,
        textMaxCharsPerBatch: deps.hybridOptions?.textMaxCharsPerBatch,
        customPerPageExtractor: deps.hybridOptions?.customPerPageExtractor,
      });
    }
    return new Map(cachedAnalysis.ledger.map(r => [r.pageNumber, r]));
  };

  const checkpointStore = new SupabaseStorageCheckpointStore(
    deps.storage,
    payload.userId,
    {
      storagePath: pathValidation.cleanPath,
      filename: payload.filename,
      tenderTitle: payload.tenderTitle,
      projectCategory: payload.projectCategory,
      leadCompanyId: payload.leadCompanyId || DESIRE_ENERGY_COMPANY_ID,
      jvMode: payload.jvMode,
      jvPartnerId: payload.jvPartnerId,
    }
  );

  const persistEnvelope = async (
    candidateState: ExtractionCheckpointState,
    lifecycleStatus: DurableWorkflowLifecycleStatus,
    pauseReason: string | null,
    quotaState: DurableJobCheckpointEnvelope['quotaState'],
    overrides?: Partial<DurableWorkflowMetadata>
  ): Promise<DurableJobCheckpointEnvelope> => {
    const latestEnv = await deps.storage.downloadCheckpoint<DurableJobCheckpointEnvelope>(
      payload.userId,
      payload.jobId
    );
    if (latestEnv && (latestEnv.userId !== payload.userId || latestEnv.environment !== environment)) {
      throw new Error('[DURABLE_ISOLATION_VIOLATION] Persisted checkpoint ownership mismatch detected.');
    }
    const mergedState = mergeMonotonicCheckpointState(latestEnv?.checkpointState ?? null, candidateState);
    const prevMeta = latestEnv?.workflowMetadata;
    const prevVersion = prevMeta?.checkpointVersion ?? 0;
    const completedSet = new Set<string>([
      ...(prevMeta?.completedStepIds || []),
      ...(overrides?.completedStepIds || []),
    ]);

    const nextMeta: DurableWorkflowMetadata = {
      workflowId: expectedWorkflowId,
      lifecycleStatus,
      checkpointVersion: prevVersion + 1,
      completedStepIds: Array.from(completedSet),
      currentBatchMode:
        overrides?.currentBatchMode !== undefined
          ? overrides.currentBatchMode
          : prevMeta?.currentBatchMode ?? null,
      lastProgressAt:
        overrides?.lastProgressAt !== undefined
          ? overrides.lastProgressAt
          : prevMeta?.lastProgressAt ?? nowIso(),
      nextRetryAt:
        overrides?.nextRetryAt !== undefined ? overrides.nextRetryAt : null,
      humanReviewRequiredPages: Array.from(
        new Set([
          ...(prevMeta?.humanReviewRequiredPages || []),
          ...(mergedState.humanReviewRequiredPages || []),
          ...(overrides?.humanReviewRequiredPages || []),
        ])
      ).sort((a, b) => a - b),
      finalizedAt: overrides?.finalizedAt ?? prevMeta?.finalizedAt ?? null,
      finalizedResultSummary:
        overrides?.finalizedResultSummary ?? prevMeta?.finalizedResultSummary ?? null,
      downstreamAssessmentEligible:
        overrides?.downstreamAssessmentEligible ??
        prevMeta?.downstreamAssessmentEligible ??
        false,
      assessmentCompleted:
        overrides?.assessmentCompleted ??
        prevMeta?.assessmentCompleted ??
        false,
      assessmentResultPath:
        overrides?.assessmentResultPath !== undefined
          ? overrides.assessmentResultPath
          : prevMeta?.assessmentResultPath ?? null,
      lastError: overrides?.lastError !== undefined ? overrides.lastError : pauseReason,
    };

    return checkpointStore.saveEnvelopeStatus(
      mergedState,
      mapLifecycleToEnvelopeStatus(lifecycleStatus),
      pauseReason,
      quotaState,
      nextMeta
    );
  };

  /**
   * Acquires the atomic Storage lease strictly inside mutating callbacks and releases it
   * before `step.run` returns, so Inngest step-yield / `step.sleep` boundaries never hold
   * orphan locks and internal SDK yield errors never falsely overwrite state to FAILED.
   */
  const withAtomicJobLease = async <T>(
    fn: () => Promise<T>
  ): Promise<
    | { skippedActiveLease: true; skippedOutcome: DurableWorkflowExecutionOutcome }
    | { skippedActiveLease: false; value: T }
  > => {
    let leaseExpiresAtMs: number | null = null;
    if (typeof deps.storage.acquireJobLock === 'function') {
      leaseExpiresAtMs = nowFn() + leaseTtlMs;
      const lockRes = await deps.storage.acquireJobLock(payload.userId, payload.jobId, {
        jobId: payload.jobId,
        userId: payload.userId,
        environment,
        workflowId: expectedWorkflowId,
        workerToken,
        acquiredAt: nowIso(),
        leaseExpiresAt: new Date(leaseExpiresAtMs).toISOString(),
      });
      if (!lockRes.acquired) {
        const existingEnv = await deps.storage.downloadCheckpoint<DurableJobCheckpointEnvelope>(
          payload.userId,
          payload.jobId
        );
        const lockStatus = (lockRes as { status?: string }).status;
        if (lockStatus === 'STALE_LOCK_RECOVERY_REQUIRED') {
          return {
            skippedActiveLease: true,
            skippedOutcome: {
              outcome: 'STALE_LOCK_RECOVERY_REQUIRED',
              workflowId: expectedWorkflowId,
              jobId: payload.jobId,
              stepsExecuted,
              batchesCompletedInRun,
              sleepCalls,
              finalized: Boolean(existingEnv?.workflowMetadata?.finalizedAt),
              downstreamAssessmentEligible: Boolean(existingEnv?.workflowMetadata?.downstreamAssessmentEligible),
              downstreamAssessmentInvoked,
              progress: existingEnv ? buildPersistedJobProgressView(existingEnv) : null,
              errorMessage:
                (lockRes as { message?: string }).message ||
                'Stale lease lock requires explicit recovery; refusing non-atomic takeover.',
            },
          };
        }
        return {
          skippedActiveLease: true,
          skippedOutcome: {
            outcome: 'SKIPPED_ACTIVE_LEASE',
            workflowId: expectedWorkflowId,
            jobId: payload.jobId,
            stepsExecuted,
            batchesCompletedInRun,
            sleepCalls,
            finalized: Boolean(existingEnv?.workflowMetadata?.finalizedAt),
            downstreamAssessmentEligible: Boolean(existingEnv?.workflowMetadata?.downstreamAssessmentEligible),
            downstreamAssessmentInvoked,
            progress: existingEnv ? buildPersistedJobProgressView(existingEnv) : null,
            errorMessage: 'Skipped duplicate concurrent execution: another worker holds an active lease.',
          },
        };
      }
    }

    try {
      const value = await fn();
      return { skippedActiveLease: false, value };
    } catch (err: any) {
      const errMsg = err?.message || String(err);
      try {
        const existingOnErr = await deps.storage.downloadCheckpoint<DurableJobCheckpointEnvelope>(
          payload.userId,
          payload.jobId
        );
        if (existingOnErr && !existingOnErr.workflowMetadata?.finalizedAt) {
          await persistEnvelope(existingOnErr.checkpointState, 'FAILED', errMsg, existingOnErr.quotaState, {
            lastError: errMsg,
            downstreamAssessmentEligible: false,
          });
        }
      } catch {
        // Best-effort failure persistence without masking root error
      }
      throw err;
    } finally {
      if (typeof deps.storage.releaseJobLock === 'function') {
        const remainingLocalMs =
          leaseExpiresAtMs === null ? Number.POSITIVE_INFINITY : leaseExpiresAtMs - nowFn();
        // Fail closed near expiry: skip unconditional remove() when lease is expired or within safety margin
        if (remainingLocalMs >= LOCK_RELEASE_SAFETY_MARGIN_MS) {
          await deps.storage.releaseJobLock(payload.userId, payload.jobId, workerToken).catch(() => {});
        }
      }
    }
  };

  // ── STEP 1: DURABLE INIT (COMPACT METADATA ONLY — NEVER RETURNS PDF BINARY) ──
  const initStepId = `hybrid-init:${expectedWorkflowId}`;
  const initRes = await step.run(initStepId, async () => {
    const leaseRes = await withAtomicJobLease(async () => {
      const existing = await deps.storage.downloadCheckpoint<DurableJobCheckpointEnvelope>(
        payload.userId,
        payload.jobId
      );

      if (existing) {
        if (existing.userId !== payload.userId || existing.environment !== environment) {
          throw new Error(
            `[DURABLE_OWNERSHIP_DENIED] Checkpoint ${payload.jobId} does not belong to employee ${payload.userId} in ${environment}.`
          );
        }
        const hasPlannedBatches =
          Boolean(existing.checkpointState) &&
          Number(existing.checkpointState.totalPages) > 0 &&
          Array.isArray(existing.checkpointState.batches) &&
          existing.checkpointState.batches.length > 0;
        if (hasPlannedBatches) {
          let state = existing.checkpointState;
          if (payload.retryDeferredBatches) {
            // Never retry terminally FAILED_UNREADABLE pages (already exhausted max 3 attempts)
            const terminalSet = new Set(getPermanentlyFailedPages(state));
            const eligibleIndices = state.batches
              .filter(
                b =>
                  b.status === 'DEFERRED_FAILED' &&
                  (!payload.retryDeferredBatchIndices ||
                    payload.retryDeferredBatchIndices.includes(b.batchIndex)) &&
                  b.pageNumbers.some(pg => !terminalSet.has(pg))
              )
              .map(b => b.batchIndex);
            if (eligibleIndices.length > 0) {
              state = requeueDeferredBatchesForRetry(state, eligibleIndices);
            }
          }
          const alreadyCompletedAll =
            existing.workflowMetadata?.finalizedAt != null &&
            existing.workflowMetadata?.assessmentCompleted === true;
          if (!alreadyCompletedAll) {
            await persistEnvelope(state, 'RUNNING', null, 'OK', {
              completedStepIds: [initStepId],
              lastProgressAt: existing.workflowMetadata?.lastProgressAt ?? existing.updatedAt ?? nowIso(),
            });
          }
          return {
            initialized: true,
            reusedExistingCheckpoint: true,
            totalPages: state.totalPages,
            totalBatches: state.batches.length,
            hasPendingTextBatches: state.batches.some(
              b => b.status !== 'COMPLETED' && b.batchMode === 'TEXT_ONLY_SEMANTIC'
            ),
            intelligencePlanVersion: state.intelligencePlanVersion ?? null,
          };
        }
      }

      // Fresh job: download scoped PDF in worker memory & execute local intelligence analysis once
      const buf = await ensurePdfBuffer();
      const analysis = await analysePdfIntelligence(buf, {
        visionMaxBatchSize: deps.hybridOptions?.visionMaxBatchSize,
        textMaxBatchSize: deps.hybridOptions?.textMaxBatchSize,
        textMaxCharsPerBatch: deps.hybridOptions?.textMaxCharsPerBatch,
        customPerPageExtractor: deps.hybridOptions?.customPerPageExtractor,
      });
      cachedAnalysis = analysis;
      const initialState = createHybridCheckpointStateFromIntelligencePlan({
        jobId: payload.jobId,
        filename: payload.filename,
        analysis,
      });
      await persistEnvelope(initialState, 'RUNNING', null, 'OK', {
        completedStepIds: [initStepId],
        humanReviewRequiredPages: initialState.humanReviewRequiredPages || [],
        lastProgressAt: nowIso(),
      });
      return {
        initialized: true,
        reusedExistingCheckpoint: false,
        totalPages: initialState.totalPages,
        totalBatches: initialState.batches.length,
        hasPendingTextBatches: initialState.batches.some(b => b.batchMode === 'TEXT_ONLY_SEMANTIC'),
        intelligencePlanVersion: analysis.analysisVersion,
      };
    });

    if (leaseRes.skippedActiveLease) {
      return { skippedActiveLease: true as const, skippedOutcome: leaseRes.skippedOutcome };
    }
    return { skippedActiveLease: false as const, ...leaseRes.value };
  });
  stepsExecuted++;

  if (initRes.skippedActiveLease) {
    return initRes.skippedOutcome;
  }

  const pacingDelayMs = deps.pacingDelayMs ?? INTER_BATCH_DELAY_MS_DEFAULT;
  const maxSteps = deps.maxStepsPerRun ?? Number.POSITIVE_INFINITY;
  const maxConsecutiveTransientRetries = Math.max(
    0,
    deps.maxConsecutiveTransientRetries ?? DURABLE_MAX_CONSECUTIVE_TRANSIENT_RETRIES
  );
  let batchStepsInRun = 0;
  let bisectedSoFar = 0;
  let consecutiveTransientRetries = 0;

  // ── STEP 2..K: SEQUENTIAL DURABLE BATCH LOOP ────────────────────────────────
  while (batchStepsInRun < maxSteps) {
    const currentEnv = await deps.storage.downloadCheckpoint<DurableJobCheckpointEnvelope>(
      payload.userId,
      payload.jobId
    );
    if (!currentEnv) {
      throw new Error(`[DURABLE_STATE_MISSING] Checkpoint ${payload.jobId} vanished during execution.`);
    }
    if (currentEnv.workflowMetadata?.finalizedAt) {
      break;
    }

    const state = currentEnv.checkpointState;
    const resumable = state.batches.filter(
      b => b.status !== 'COMPLETED' && b.status !== 'DEFERRED_FAILED'
    );
    if (resumable.length === 0) {
      // Reload the latest persisted checkpoint inside the atomic lease before deciding whether to
      // enqueue isolated single-page Vision retries, preventing pre-lease races and duplicate batches.
      const enqueueCheck = await withAtomicJobLease(async () => {
        const latestInsideLease = await deps.storage.downloadCheckpoint<DurableJobCheckpointEnvelope>(
          payload.userId,
          payload.jobId
        );
        if (latestInsideLease?.workflowMetadata?.finalizedAt) {
          return { shouldContinue: false, enqueuedPages: [] as number[] };
        }
        const latestState = latestInsideLease?.checkpointState ?? state;
        const latestResumable = latestState.batches.filter(
          b => b.status !== 'COMPLETED' && b.status !== 'DEFERRED_FAILED'
        );
        if (latestResumable.length > 0) {
          return { shouldContinue: true, enqueuedPages: [] as number[] };
        }
        const enq = enqueueSinglePageRetriesForUnreadablePages(latestState);
        if (enq.enqueuedPages.length === 0) {
          return { shouldContinue: false, enqueuedPages: [] as number[] };
        }
        await persistEnvelope(enq.updatedState, 'RUNNING', null, 'OK', {
          currentBatchMode: 'VISION_MULTIMODAL',
          lastProgressAt: nowIso(),
        });
        return { shouldContinue: true, enqueuedPages: enq.enqueuedPages };
      });
      if (enqueueCheck.skippedActiveLease) {
        return enqueueCheck.skippedOutcome;
      }
      if (enqueueCheck.value.shouldContinue) {
        continue;
      }
      break;
    }

    const nextBatch = resumable[0];
    const stepId = buildDurableBatchStepId(expectedWorkflowId, nextBatch);

    const stepResult = await step.run(stepId, async () => {
      const leaseRes = await withAtomicJobLease(async () => {
        // Reload latest checkpoint inside step in case of replay after crash post-save
        const latestInsideStep = await deps.storage.downloadCheckpoint<DurableJobCheckpointEnvelope>(
          payload.userId,
          payload.jobId
        );
        const stepState = latestInsideStep?.checkpointState ?? state;
        const targetNow = stepState.batches.find(b => b.batchIndex === nextBatch.batchIndex);
        if (!targetNow || targetNow.status === 'COMPLETED') {
          return {
            outcome: 'CHECKPOINT_REUSED' as const,
            executedMode: (nextBatch.batchMode ?? 'VISION_MULTIMODAL') as 'TEXT_ONLY_SEMANTIC' | 'VISION_MULTIMODAL',
            shouldPauseInvocation: false,
            pauseReason: null,
            retryAfterMs: null,
            bisectionsAdded: 0,
            escalatedToVision: false,
            callsMade: 0,
          };
        }

        const buf = (targetNow.batchMode ?? 'VISION_MULTIMODAL') === 'VISION_MULTIMODAL'
          ? await ensurePdfBuffer()
          : cachedPdfBuffer ?? (await ensurePdfBuffer());
        const intelligenceByPage =
          targetNow.batchMode === 'TEXT_ONLY_SEMANTIC'
            ? await ensureIntelligenceByPage(stepState)
            : new Map();

        const boundedRequestTimeoutMs =
          typeof deps.hybridOptions?.requestTimeoutMs === 'number' && deps.hybridOptions.requestTimeoutMs > 0
            ? Math.min(deps.hybridOptions.requestTimeoutMs, DURABLE_STEP_REQUEST_TIMEOUT_MS)
            : DURABLE_STEP_REQUEST_TIMEOUT_MS;
        const boundedMaxRetries =
          typeof deps.hybridOptions?.maxRetries === 'number' && deps.hybridOptions.maxRetries >= 0
            ? Math.min(deps.hybridOptions.maxRetries, DURABLE_STEP_MAX_RETRIES)
            : DURABLE_STEP_MAX_RETRIES;

        const singleRes = await executeSingleHybridBatchStep({
          pdfBuffer: buf,
          checkpointState: stepState,
          batchIndex: nextBatch.batchIndex,
          intelligenceByPage,
          checkpointStore,
          options: {
            ...deps.hybridOptions,
            requestTimeoutMs: boundedRequestTimeoutMs,
            maxRetries: boundedMaxRetries,
            jobId: payload.jobId,
            filename: payload.filename,
          },
          bisectedSoFarInInvocation: bisectedSoFar,
        });

        const nextLifecycle: DurableWorkflowLifecycleStatus =
          singleRes.outcome === 'PAUSED_QUOTA'
            ? 'PAUSED_QUOTA'
            : singleRes.outcome === 'PAUSED_RETRY'
              ? 'WAITING_RATE_LIMIT'
              : singleRes.outcome === 'FAILED'
                ? 'FAILED'
                : 'RUNNING';

        const nextQuota: DurableJobCheckpointEnvelope['quotaState'] =
          singleRes.outcome === 'PAUSED_QUOTA'
            ? 'QUOTA_EXHAUSTED'
            : singleRes.outcome === 'PAUSED_RETRY'
              ? 'RATE_LIMITED'
              : 'OK';

        const retryAtIso =
          singleRes.retryAfterMs && singleRes.retryAfterMs > 0
            ? new Date(nowFn() + singleRes.retryAfterMs).toISOString()
            : singleRes.outcome === 'PAUSED_RETRY'
              ? new Date(nowFn() + Math.max(1000, pacingDelayMs)).toISOString()
              : null;

        await persistEnvelope(singleRes.updatedState, nextLifecycle, singleRes.pauseReason, nextQuota, {
          completedStepIds:
            singleRes.outcome === 'COMPLETED' || singleRes.outcome === 'CHECKPOINT_REUSED'
              ? [stepId]
              : [],
          currentBatchMode: singleRes.executedMode,
          lastProgressAt:
            singleRes.outcome === 'COMPLETED' || singleRes.outcome === 'CHECKPOINT_REUSED'
              ? nowIso()
              : latestInsideStep?.workflowMetadata?.lastProgressAt ?? nowIso(),
          nextRetryAt: retryAtIso,
        });

        return {
          outcome: singleRes.outcome,
          executedMode: singleRes.executedMode,
          shouldPauseInvocation: singleRes.shouldPauseInvocation,
          pauseReason: singleRes.pauseReason,
          retryAfterMs: singleRes.retryAfterMs,
          bisectionsAdded: singleRes.bisectionsAdded,
          escalatedToVision: singleRes.escalatedToVision,
          callsMade: singleRes.callsMade,
        };
      });

      if (leaseRes.skippedActiveLease) {
        return { skippedActiveLease: true as const, skippedOutcome: leaseRes.skippedOutcome };
      }
      return { skippedActiveLease: false as const, ...leaseRes.value };
    });

    if (stepResult.skippedActiveLease) {
      return stepResult.skippedOutcome;
    }

    stepsExecuted++;
    batchStepsInRun++;
    bisectedSoFar += stepResult.bisectionsAdded;
    if (stepResult.outcome === 'COMPLETED') {
      batchesCompletedInRun++;
    }

    // Daily quota exhaustion / Billing block -> halt immediately, NEVER retry-storm
    if (stepResult.outcome === 'PAUSED_QUOTA') {
      const pausedEnv = await deps.storage.downloadCheckpoint<DurableJobCheckpointEnvelope>(
        payload.userId,
        payload.jobId
      );
      return {
        outcome: 'PAUSED_QUOTA',
        workflowId: expectedWorkflowId,
        jobId: payload.jobId,
        stepsExecuted,
        batchesCompletedInRun,
        sleepCalls,
        finalized: false,
        downstreamAssessmentEligible: false,
        downstreamAssessmentInvoked: false,
        progress: pausedEnv ? buildPersistedJobProgressView(pausedEnv) : null,
        errorMessage: stepResult.pauseReason,
      };
    }

    // Non-recoverable batch failure (e.g. Safety block or non-bisectable terminal error)
    if (stepResult.outcome === 'FAILED') {
      const failedEnv = await deps.storage.downloadCheckpoint<DurableJobCheckpointEnvelope>(
        payload.userId,
        payload.jobId
      );
      return {
        outcome: 'FAILED',
        workflowId: expectedWorkflowId,
        jobId: payload.jobId,
        stepsExecuted,
        batchesCompletedInRun,
        sleepCalls,
        finalized: false,
        downstreamAssessmentEligible: false,
        downstreamAssessmentInvoked: false,
        progress: failedEnv ? buildPersistedJobProgressView(failedEnv) : null,
        errorMessage: stepResult.pauseReason,
      };
    }

    if (stepResult.outcome !== 'PAUSED_RETRY') {
      consecutiveTransientRetries = 0;
    }

    // Transient RPM/TPM/503/Timeout -> durable sleep (no lock held!) & resume next iteration (bounded)
    if (stepResult.outcome === 'PAUSED_RETRY') {
      consecutiveTransientRetries++;
      if (consecutiveTransientRetries > maxConsecutiveTransientRetries) {
        const retryEnv = await deps.storage.downloadCheckpoint<DurableJobCheckpointEnvelope>(
          payload.userId,
          payload.jobId
        );
        return {
          outcome: 'RETRY_PENDING',
          workflowId: expectedWorkflowId,
          jobId: payload.jobId,
          stepsExecuted,
          batchesCompletedInRun,
          sleepCalls,
          finalized: false,
          downstreamAssessmentEligible: false,
          downstreamAssessmentInvoked: false,
          progress: retryEnv ? buildPersistedJobProgressView(retryEnv) : null,
          errorMessage:
            stepResult.pauseReason ||
            `Paused cleanly after reaching max consecutive transient retry cycles (${maxConsecutiveTransientRetries}).`,
        };
      }
      const waitMs = Math.max(
        1,
        stepResult.retryAfterMs && stepResult.retryAfterMs > 0
          ? stepResult.retryAfterMs
          : Math.max(1000, pacingDelayMs)
      );
      const sleepId = buildDurableSleepStepId(
        expectedWorkflowId,
        nextBatch.batchIndex,
        nextBatch.attemptCount,
        'retry_backoff'
      );
      await step.sleep(sleepId, waitMs);
      sleepCalls.push({ stepId: sleepId, durationMs: waitMs });
      stepsExecuted++;
      continue;
    }

    // Check whether more batches remain for RPM pacing sleep
    const afterEnv = await deps.storage.downloadCheckpoint<DurableJobCheckpointEnvelope>(
      payload.userId,
      payload.jobId
    );
    const stillPending = (afterEnv?.checkpointState?.batches || []).some(
      b => b.status !== 'COMPLETED' && b.status !== 'DEFERRED_FAILED'
    );
    if (stillPending && stepResult.callsMade > 0 && pacingDelayMs > 0 && batchStepsInRun < maxSteps) {
      const paceId = buildDurableSleepStepId(
        expectedWorkflowId,
        nextBatch.batchIndex,
        nextBatch.attemptCount,
        'pacing'
      );
      await step.sleep(paceId, pacingDelayMs);
      sleepCalls.push({ stepId: paceId, durationMs: pacingDelayMs });
      stepsExecuted++;
    }
  }

  // ── STEP FINAL: STRICTLY GATED, ONCE-ONLY IDEMPOTENT FINALIZATION ──────────
  const postLoopEnv = await deps.storage.downloadCheckpoint<DurableJobCheckpointEnvelope>(
    payload.userId,
    payload.jobId
  );
  if (!postLoopEnv) {
    throw new Error(`[DURABLE_STATE_MISSING] Missing checkpoint at finalization for ${payload.jobId}.`);
  }

  const postState = postLoopEnv.checkpointState;
  const coverage = evaluateCheckpointCoverage(postState);
  const unresolvedHumanPages = getUnresolvedHumanReviewPages(
    postState,
    postLoopEnv.workflowMetadata?.humanReviewRequiredPages
  );

  // Zero usable pages extracted (0 pending, 0 retryable, 0 succeeded) -> explicit processing failure report (no fabricated verdict)
  if (coverage.extractionStatus === 'NO_USABLE_PAGES') {
    const noUsableMsg =
      `PROCESSING FAILED: No usable pages could be extracted from ${payload.filename} ` +
      `(0/${coverage.totalPages} pages succeeded; ${coverage.failedOrUnreadablePages.length} failed/unreadable). ` +
      `Cannot generate an eligibility assessment without readable tender content.`;
    const failedPersist = await withAtomicJobLease(async () => {
      if (typeof deps.storage.uploadJobResult === 'function') {
        await deps.storage.uploadJobResult(payload.userId, payload.jobId, {
          status: 'processing_failed',
          pipeline: 'vision_c4_generic',
          tender_id: payload.jobId,
          filename: payload.filename,
          tender_title: payload.tenderTitle || payload.filename,
          verdict: 'PROCESSING FAILED — NO USABLE PAGES EXTRACTED',
          overall_verdict: 'PROCESSING_FAILED',
          error_message: noUsableMsg,
          extraction_completeness: {
            total_pages: coverage.totalPages,
            successfully_processed_pages: 0,
            permanently_failed_pages: coverage.failedOrUnreadablePages.length,
            pending_pages: 0,
            extraction_completion_percent: 0,
            extraction_status: 'NO_USABLE_PAGES',
            failed_page_numbers: coverage.failedOrUnreadablePages,
            impact_summary: noUsableMsg,
            is_partial_extraction: false,
          },
          clauses_breakdown: [],
        });
      }
      return persistEnvelope(postState, 'FAILED', noUsableMsg, 'OK', {
        currentBatchMode: null,
        humanReviewRequiredPages: unresolvedHumanPages,
        downstreamAssessmentEligible: false,
        assessmentCompleted: false,
        lastError: noUsableMsg,
      });
    });
    if (failedPersist.skippedActiveLease) {
      return failedPersist.skippedOutcome;
    }
    return {
      outcome: 'FAILED',
      workflowId: expectedWorkflowId,
      jobId: payload.jobId,
      stepsExecuted,
      batchesCompletedInRun,
      sleepCalls,
      finalized: false,
      downstreamAssessmentEligible: false,
      downstreamAssessmentInvoked: false,
      progress: buildPersistedJobProgressView(failedPersist.value),
      errorMessage: noUsableMsg,
    };
  }

  const isPartialReady = coverage.canProceedWithPartialAssessment === true;
  const isFullyComplete = coverage.isComplete && unresolvedHumanPages.length === 0;

  if (!isFullyComplete && !isPartialReady) {
    const hasOnlyDeferredOrHumanReview =
      coverage.pendingBatches.length === 0 && (coverage.failedBatches.length > 0 || unresolvedHumanPages.length > 0);
    const incompleteLifecycle: DurableWorkflowLifecycleStatus = hasOnlyDeferredOrHumanReview
      ? 'INCOMPLETE_REVIEW_REQUIRED'
      : 'RETRY_PENDING';
    const reason = !coverage.isComplete
      ? coverage.reason
      : `INCOMPLETE EXTRACTION: ${unresolvedHumanPages.length} human-review page(s) [${unresolvedHumanPages.join(', ')}] remain unresolved.`;

    const incompletePersist = await withAtomicJobLease(() =>
      persistEnvelope(postState, incompleteLifecycle, reason, 'OK', {
        currentBatchMode: null,
        humanReviewRequiredPages: unresolvedHumanPages,
        downstreamAssessmentEligible: false,
      })
    );
    if (incompletePersist.skippedActiveLease) {
      return incompletePersist.skippedOutcome;
    }

    return {
      outcome: incompleteLifecycle === 'INCOMPLETE_REVIEW_REQUIRED' ? 'INCOMPLETE_REVIEW_REQUIRED' : 'RETRY_PENDING',
      workflowId: expectedWorkflowId,
      jobId: payload.jobId,
      stepsExecuted,
      batchesCompletedInRun,
      sleepCalls,
      finalized: false,
      downstreamAssessmentEligible: false,
      downstreamAssessmentInvoked: false,
      progress: buildPersistedJobProgressView(incompletePersist.value),
      errorMessage: reason,
    };
  }

  const finalLifecycleForRun: 'EXTRACTION_COMPLETED' | 'COMPLETED_WITH_ERRORS' = isFullyComplete
    ? 'EXTRACTION_COMPLETED'
    : 'COMPLETED_WITH_ERRORS';
  const finalPauseNoticeForRun = isFullyComplete ? null : coverage.reason;

  const finalizeStepId = buildDurableFinalizeStepId(expectedWorkflowId);
  const finalizedOutcome = await step.run(finalizeStepId, async () => {
    const leaseRes = await withAtomicJobLease(async () => {
      const latestBeforeFinalize = await deps.storage.downloadCheckpoint<DurableJobCheckpointEnvelope>(
        payload.userId,
        payload.jobId
      );
      if (!latestBeforeFinalize) {
        throw new Error(`[DURABLE_STATE_MISSING] Missing checkpoint during finalization for ${payload.jobId}.`);
      }

      // Strict once-only idempotency guard: return compact summary only so memoized step output stays < 2 KB
      if (latestBeforeFinalize.workflowMetadata?.finalizedAt) {
        return {
          alreadyFinalized: true,
          invokedDownstream: false,
          assessmentCompleted: Boolean(latestBeforeFinalize.workflowMetadata?.assessmentCompleted),
          finalizedAt: latestBeforeFinalize.workflowMetadata.finalizedAt,
          finalizedResultSummary: latestBeforeFinalize.workflowMetadata.finalizedResultSummary ?? null,
        };
      }

      const consolidated = consolidateHybridCriteria(latestBeforeFinalize.checkpointState);
      const summary = {
        clausesCount: consolidated.clauses.length,
        financialCount: consolidated.clauses.filter(c => c.criterion_type === 'FINANCIAL').length,
        technicalCount: consolidated.clauses.filter(c => c.criterion_type === 'TECHNICAL').length,
        othersCount: consolidated.clauses.filter(c => c.criterion_type === 'OTHERS').length,
        tablesCount: consolidated.reconstructedTables.length,
        corrigendumOverridesCount: consolidated.conflictReport.corrigendumOverrides.length,
        finalizedOrder: ['Financial', 'Technical', 'Others'] as ['Financial', 'Technical', 'Others'],
      };

      // Run downstream Stages 5-9 assessment BEFORE setting finalizedAt so a transient failure allows retry
      let invoked = false;
      let assessmentCompleted = false;
      let assessmentResultPath: string | null = null;
      if (deps.onDownstreamAssessment) {
        const pdfBuffer = cachedPdfBuffer ?? (await ensurePdfBuffer().catch(() => Buffer.alloc(0)));
        const assessmentOutcome = await deps.onDownstreamAssessment({
          envelope: latestBeforeFinalize,
          consolidated,
          pdfBuffer,
        });
        invoked = true;
        assessmentCompleted =
          assessmentOutcome && typeof assessmentOutcome === 'object'
            ? assessmentOutcome.assessmentCompleted !== false
            : true;
        assessmentResultPath =
          assessmentOutcome && typeof assessmentOutcome === 'object'
            ? assessmentOutcome.assessmentResultPath ?? null
            : null;
      }

      const finalizedTimestamp = nowIso();
      const savedFinal = await persistEnvelope(
        latestBeforeFinalize.checkpointState,
        finalLifecycleForRun,
        finalPauseNoticeForRun,
        'OK',
        {
          completedStepIds: [finalizeStepId],
          currentBatchMode: null,
          lastProgressAt: finalizedTimestamp,
          nextRetryAt: null,
          finalizedAt: finalizedTimestamp,
          finalizedResultSummary: summary,
          downstreamAssessmentEligible: true,
          assessmentCompleted,
          assessmentResultPath,
          lastError: null,
        }
      );

      return {
        alreadyFinalized: false,
        invokedDownstream: invoked,
        assessmentCompleted: Boolean(savedFinal.workflowMetadata?.assessmentCompleted ?? assessmentCompleted),
        finalizedAt: savedFinal.workflowMetadata?.finalizedAt ?? finalizedTimestamp,
        finalizedResultSummary: summary,
      };
    });

    if (leaseRes.skippedActiveLease) {
      return {
        skippedActiveLease: true as const,
        skippedOutcomeType: leaseRes.skippedOutcome.outcome,
        errorMessage: leaseRes.skippedOutcome.errorMessage ?? null,
      };
    }
    return {
      skippedActiveLease: false as const,
      ...leaseRes.value,
    };
  });
  stepsExecuted++;

  // Reload full persisted envelope & consolidated criteria outside the memoized step.run payload
  const finalEnvelope = await deps.storage.downloadCheckpoint<DurableJobCheckpointEnvelope>(
    payload.userId,
    payload.jobId
  );

  if (finalizedOutcome.skippedActiveLease) {
    return {
      outcome: finalizedOutcome.skippedOutcomeType,
      workflowId: expectedWorkflowId,
      jobId: payload.jobId,
      stepsExecuted,
      batchesCompletedInRun,
      sleepCalls,
      finalized: Boolean(finalEnvelope?.workflowMetadata?.finalizedAt),
      downstreamAssessmentEligible: Boolean(finalEnvelope?.workflowMetadata?.downstreamAssessmentEligible),
      downstreamAssessmentInvoked: false,
      progress: finalEnvelope ? buildPersistedJobProgressView(finalEnvelope) : null,
      errorMessage: finalizedOutcome.errorMessage,
    };
  }
  downstreamAssessmentInvoked = finalizedOutcome.invokedDownstream;
  const reloadedConsolidated = finalEnvelope?.checkpointState
    ? consolidateHybridCriteria(finalEnvelope.checkpointState)
    : undefined;

  return {
    outcome: finalLifecycleForRun,
    workflowId: expectedWorkflowId,
    jobId: payload.jobId,
    stepsExecuted,
    batchesCompletedInRun,
    sleepCalls,
    finalized: true,
    downstreamAssessmentEligible: true,
    downstreamAssessmentInvoked,
    progress: finalEnvelope ? buildPersistedJobProgressView(finalEnvelope) : null,
    consolidated: reloadedConsolidated,
    errorMessage: finalPauseNoticeForRun,
  };
}

// ─── API ROUTE HANDLERS (START & STATUS CONSISTENCY) ────────────────────────

export function deriveDeterministicJobIdForPath(
  environment: TenderStorageEnvironment,
  userId: string,
  cleanStoragePath: string
): string {
  const hash = crypto
    .createHash('sha256')
    .update(`${environment}|${userId}|${cleanStoragePath}`)
    .digest('hex')
    .slice(0, 12);
  return `job_${hash}`;
}

export function validateDurableEnvelopeIntegrity(
  env: DurableJobCheckpointEnvelope | null | undefined,
  expected: { userId: string; environment: TenderStorageEnvironment; jobId: string }
):
  | { ok: true; envelope: DurableJobCheckpointEnvelope }
  | { ok: false; httpStatus: 403 | 422; errorType: string; message: string } {
  if (!env || typeof env !== 'object') {
    return {
      ok: false,
      httpStatus: 422,
      errorType: 'MALFORMED_CHECKPOINT_STATE',
      message: `Checkpoint payload for job ${expected.jobId} is empty or not an object.`,
    };
  }
  if (env.userId !== expected.userId || env.environment !== expected.environment || env.jobId !== expected.jobId) {
    return {
      ok: false,
      httpStatus: 403,
      errorType: 'DURABLE_OWNERSHIP_DENIED',
      message: `Checkpoint ${expected.jobId} does not match employee ${expected.userId} in ${expected.environment}.`,
    };
  }
  if (env.storagePath) {
    const pathCheck = validateScopedStoragePath({
      userId: expected.userId,
      rawPath: env.storagePath,
      vercelEnv: expected.environment === 'production' ? 'production' : 'preview',
    });
    if (!pathCheck.ok) {
      return {
        ok: false,
        httpStatus: 403,
        errorType: 'DURABLE_OWNERSHIP_DENIED',
        message: pathCheck.reason || `Checkpoint storage path is out of scope for employee ${expected.userId}.`,
      };
    }
  }
  const st = env.checkpointState as unknown as Record<string, unknown> | undefined;
  if (
    !st ||
    typeof st !== 'object' ||
    typeof st.jobId !== 'string' ||
    st.jobId !== expected.jobId ||
    typeof st.totalPages !== 'number' ||
    !Number.isFinite(st.totalPages) ||
    st.totalPages < 0 ||
    !Array.isArray(st.batches) ||
    !st.pageDispositions ||
    typeof st.pageDispositions !== 'object' ||
    Array.isArray(st.pageDispositions)
  ) {
    return {
      ok: false,
      httpStatus: 422,
      errorType: 'MALFORMED_CHECKPOINT_STATE',
      message: `Checkpoint state for job ${expected.jobId} is structurally malformed.`,
    };
  }
  return { ok: true, envelope: env };
}

export async function handleDurableJobStatusLookup(params: {
  storage: ScopedTenderStorageService;
  userId: string;
  jobId: string;
  includeResult?: boolean;
}): Promise<{ httpStatus: number; body: Record<string, unknown> }> {
  const cleanJobId = String(params.jobId || '').trim();
  if (!cleanJobId) {
    return {
      httpStatus: 400,
      body: {
        status: 'error',
        error_type: 'INVALID_REQUEST',
        message: 'job_id query parameter is required.',
      },
    };
  }

  const env = await params.storage.downloadCheckpoint<DurableJobCheckpointEnvelope>(params.userId, cleanJobId);
  if (!env) {
    return {
      httpStatus: 404,
      body: {
        status: 'error',
        error_type: 'NOT_FOUND',
        message: `No durable checkpoint found for job ${cleanJobId}.`,
      },
    };
  }

  const check = validateDurableEnvelopeIntegrity(env, {
    userId: params.userId,
    environment: params.storage.environment,
    jobId: cleanJobId,
  });
  if (!check.ok) {
    return {
      httpStatus: check.httpStatus,
      body: {
        status: 'error',
        error_type: check.errorType,
        message: check.message,
      },
    };
  }

  const progressView = buildPersistedJobProgressView(check.envelope);
  let persistedResult: Record<string, unknown> | null = null;
  if (
    params.includeResult &&
    progressView.assessment_result_ready &&
    typeof params.storage.downloadJobResult === 'function'
  ) {
    persistedResult = await params.storage.downloadJobResult(params.userId, cleanJobId);
  }

  return {
    httpStatus: 200,
    body: {
      status: 'success',
      job: progressView,
      ...(persistedResult ? { result: persistedResult } : {}),
    },
  };
}

export async function handleDurableJobResultLookup(params: {
  storage: ScopedTenderStorageService;
  userId: string;
  jobId: string;
}): Promise<{ httpStatus: number; body: Record<string, unknown> }> {
  const statusRes = await handleDurableJobStatusLookup({
    storage: params.storage,
    userId: params.userId,
    jobId: params.jobId,
    includeResult: true,
  });
  if (statusRes.httpStatus !== 200) {
    return statusRes;
  }

  const jobView = statusRes.body.job as PersistedJobProgressView;
  if (!jobView.finalized_at || !jobView.assessment_result_ready || !statusRes.body.result) {
    return {
      httpStatus: 409,
      body: {
        status: 'error',
        error_type: 'EXTRACTION_NOT_COMPLETED',
        message: 'Eligibility assessment result is not ready until full document extraction and Stages 5–9 complete.',
        job: jobView,
      },
    };
  }

  return statusRes;
}

export async function handleStartDurableExtractionRequest(params: {
  storage: ScopedTenderStorageService;
  inngestDiag: InngestDurableConfigDiagnostic;
  userId: string;
  body: Record<string, any> | null | undefined;
  sendEvent: (event: { name: 'tender/hybrid-extraction.start'; data: DurableHybridStartEventData }) => Promise<unknown>;
}): Promise<{ httpStatus: number; body: Record<string, unknown> }> {
  if (!params.inngestDiag.configured) {
    return {
      httpStatus: 503,
      body: {
        status: 'error',
        error_type: 'DURABLE_ORCHESTRATION_NOT_CONFIGURED',
        message: `Durable background orchestration is not configured on this server (missing: ${params.inngestDiag.missingVars.join(', ')}).`,
        missing_vars: params.inngestDiag.missingVars,
      },
    };
  }

  const body = params.body || {};
  const rawStoragePath = String(body.storage_path || '').trim();
  const requestedJobId = String(body.job_id || '').trim();

  // If explicit job_id is given without storage_path, attempt existing checkpoint lookup first; otherwise require valid scoped path first
  let preloadedEnv: DurableJobCheckpointEnvelope | null = null;
  if (requestedJobId) {
    preloadedEnv = await params.storage.downloadCheckpoint<DurableJobCheckpointEnvelope>(params.userId, requestedJobId);
    if (preloadedEnv) {
      const ownershipCheck = validateDurableEnvelopeIntegrity(preloadedEnv, {
        userId: params.userId,
        environment: params.storage.environment,
        jobId: requestedJobId,
      });
      if (!ownershipCheck.ok) {
        return {
          httpStatus: ownershipCheck.httpStatus,
          body: {
            status: 'error',
            error_type: ownershipCheck.errorType,
            message: ownershipCheck.message,
          },
        };
      }
    }
  }

  const effectivePathForValidation = rawStoragePath || preloadedEnv?.storagePath || '';
  const pathCheck = validateScopedStoragePath({
    userId: params.userId,
    rawPath: effectivePathForValidation,
    vercelEnv: params.storage.environment === 'production' ? 'production' : 'preview',
  });
  if (!pathCheck.ok) {
    return {
      httpStatus: pathCheck.status,
      body: {
        status: 'error',
        error_type: 'FORBIDDEN_STORAGE_PATH',
        message: pathCheck.reason || 'Invalid or unauthorized storage path.',
      },
    };
  }

  const jobId = requestedJobId || deriveDeterministicJobIdForPath(params.storage.environment, params.userId, pathCheck.cleanPath);
  const existingEnv =
    preloadedEnv ??
    (await params.storage.downloadCheckpoint<DurableJobCheckpointEnvelope>(params.userId, jobId));

  if (existingEnv) {
    const existingCheck = validateDurableEnvelopeIntegrity(existingEnv, {
      userId: params.userId,
      environment: params.storage.environment,
      jobId,
    });
    if (!existingCheck.ok) {
      return {
        httpStatus: existingCheck.httpStatus,
        body: {
          status: 'error',
          error_type: existingCheck.errorType,
          message: existingCheck.message,
        },
      };
    }
  }

  const workflowId = buildDurableWorkflowId({
    environment: params.storage.environment,
    userId: params.userId,
    jobId,
  });

  const filename = String(body.filename || existingEnv?.filename || 'uploaded_document.pdf').trim();
  const tenderTitle = String(body.tender_title || existingEnv?.tenderTitle || filename).trim();
  const projectCategory = String(body.project_category || existingEnv?.projectCategory || 'EPC').trim();
  const rawLeadCompanyId = String(body.lead_company_id || existingEnv?.leadCompanyId || '').trim() || undefined;
  const rawJvModeInput =
    body.jv_mode === 'with_jv' || existingEnv?.jvMode === 'with_jv' ? 'with_jv' : 'desire_alone';
  const rawJvPartnerId = String(body.jv_partner_id || existingEnv?.jvPartnerId || '').trim() || undefined;
  const bidderValidation = validatePrimaryBidderAndPartner({
    leadCompanyId: rawLeadCompanyId,
    jvMode: rawJvModeInput,
    jvPartnerId: rawJvPartnerId,
  });
  if (!bidderValidation.valid) {
    return {
      httpStatus: 400,
      body: {
        status: 'error',
        error_code: 'INVALID_PRIMARY_BIDDER_OR_PARTNER',
        message: bidderValidation.error || 'Invalid primary bidder or JV partner configuration.',
      },
    };
  }
  const leadCompanyId = bidderValidation.leadCompanyId;
  const requestedJvMode = bidderValidation.jvMode;
  const jvPartnerId = bidderValidation.jvPartnerId;
  const retryDeferredBatches = body.retry_deferred_batches === true;
  const retryDeferredBatchIndices = Array.isArray(body.retry_deferred_batch_indices)
    ? body.retry_deferred_batch_indices.map(Number)
    : undefined;

  if (existingEnv) {
    const alreadyCov = existingEnv.checkpointState ? evaluateCheckpointCoverage(existingEnv.checkpointState) : null;
    const isTerminalDone =
      Boolean(alreadyCov?.isComplete || alreadyCov?.canProceedWithPartialAssessment) &&
      Boolean(existingEnv.workflowMetadata?.finalizedAt) &&
      existingEnv.workflowMetadata?.assessmentCompleted === true;
    if (isTerminalDone) {
      const doneLifecycle = alreadyCov?.isComplete ? 'EXTRACTION_COMPLETED' : 'COMPLETED_WITH_ERRORS';
      return {
        httpStatus: 200,
        body: {
          status: 'accepted',
          durable: true,
          already_completed: true,
          job_id: jobId,
          workflow_id: workflowId,
          lifecycle_status: doneLifecycle,
          job: buildPersistedJobProgressView(existingEnv),
        },
      };
    }
  }

  const isAlreadyQueued =
    Boolean(existingEnv) &&
    existingEnv!.status === 'QUEUED' &&
    existingEnv!.workflowMetadata?.lifecycleStatus === 'QUEUED' &&
    !retryDeferredBatches;

  const nextVersion = isAlreadyQueued
    ? Math.max(1, existingEnv!.workflowMetadata?.checkpointVersion ?? 1)
    : (existingEnv?.workflowMetadata?.checkpointVersion ?? 0) + 1;

  const idempotencyKey = buildStartEventIdempotencyKey({
    environment: params.storage.environment,
    userId: params.userId,
    jobId,
    triggerSequence: nextVersion,
  });

  const nowIso = new Date().toISOString();
  const baseState: ExtractionCheckpointState = existingEnv?.checkpointState ?? {
    jobId,
    documentSha256: '',
    filename,
    totalPages: 0,
    intelligencePlanVersion: null,
    locallyAccountedLowRelevancePages: [],
    humanReviewRequiredPages: [],
    escalatedToVisionPages: [],
    textBatchCount: 0,
    visionBatchCount: 0,
    pageDispositions: {},
    batches: [],
    extractedClauses: [],
    extractedTables: [],
    extractedAnchors: [],
    ocrFallbackPages: [],
    totalPromptTokens: 0,
    totalOutputTokens: 0,
    totalThinkingTokens: 0,
    createdAt: nowIso,
    updatedAt: nowIso,
  };

  const queuedEnvelope: DurableJobCheckpointEnvelope = {
    jobId,
    userId: params.userId,
    environment: params.storage.environment,
    storagePath: pathCheck.cleanPath,
    filename,
    tenderTitle,
    projectCategory,
    leadCompanyId,
    jvMode: requestedJvMode,
    jvPartnerId,
    status: 'QUEUED',
    pauseReason: null,
    quotaState: existingEnv?.quotaState ?? 'OK',
    checkpointState: baseState,
    workflowMetadata: {
      workflowId,
      lifecycleStatus: 'QUEUED',
      checkpointVersion: nextVersion,
      completedStepIds: existingEnv?.workflowMetadata?.completedStepIds ?? [],
      currentBatchMode: existingEnv?.workflowMetadata?.currentBatchMode ?? null,
      lastProgressAt: existingEnv?.workflowMetadata?.lastProgressAt ?? nowIso,
      nextRetryAt: null,
      humanReviewRequiredPages: existingEnv?.workflowMetadata?.humanReviewRequiredPages ?? [],
      finalizedAt: existingEnv?.workflowMetadata?.finalizedAt ?? null,
      finalizedResultSummary: existingEnv?.workflowMetadata?.finalizedResultSummary ?? null,
      downstreamAssessmentEligible: Boolean(existingEnv?.workflowMetadata?.downstreamAssessmentEligible),
      lastError: null,
    },
    updatedAt: nowIso,
  };

  // Persist initial QUEUED state BEFORE event dispatch so immediate status polls never hit 404
  if (!isAlreadyQueued) {
    await params.storage.uploadCheckpoint(
      params.userId,
      jobId,
      queuedEnvelope as unknown as Record<string, unknown>
    );
  }

  const eventPayload: DurableHybridStartEventData = {
    workflowKey: workflowId,
    idempotencyKey,
    jobId,
    userId: params.userId,
    environment: params.storage.environment,
    storagePath: pathCheck.cleanPath,
    filename,
    tenderTitle,
    projectCategory,
    leadCompanyId,
    jvMode: requestedJvMode,
    jvPartnerId,
    retryDeferredBatches,
    retryDeferredBatchIndices,
    requestedAtIso: nowIso,
  };

  try {
    await params.sendEvent({
      name: 'tender/hybrid-extraction.start',
      data: eventPayload,
    });
  } catch (err: any) {
    const errMsg = err?.message || String(err || 'Failed to dispatch durable extraction event.');
    const failedIso = new Date().toISOString();
    const failedEnvelope: DurableJobCheckpointEnvelope = {
      ...queuedEnvelope,
      status: 'FAILED',
      pauseReason: errMsg,
      workflowMetadata: {
        ...queuedEnvelope.workflowMetadata!,
        lifecycleStatus: 'FAILED',
        checkpointVersion: nextVersion + 1,
        lastError: errMsg,
      },
      updatedAt: failedIso,
    };
    await params.storage
      .uploadCheckpoint(params.userId, jobId, failedEnvelope as unknown as Record<string, unknown>)
      .catch(() => {});

    return {
      httpStatus: 502,
      body: {
        status: 'error',
        error_type: 'DURABLE_EVENT_DISPATCH_FAILED',
        job_id: jobId,
        workflow_id: workflowId,
        message: `Durable workflow event dispatch failed: ${errMsg}`,
      },
    };
  }

  return {
    httpStatus: 202,
    body: {
      status: 'accepted',
      durable: true,
      already_queued: isAlreadyQueued,
      job_id: jobId,
      workflow_id: workflowId,
      idempotency_key: idempotencyKey,
      lifecycle_status: 'QUEUED',
      job: buildPersistedJobProgressView(queuedEnvelope),
    },
  };
}
