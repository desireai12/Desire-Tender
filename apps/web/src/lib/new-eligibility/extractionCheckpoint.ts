/**
 * Resumable Extraction Checkpoint Manager & Coverage Gate
 *
 * Condition 5 Guarantees:
 *  1. Preserves completed batches in memory or atomic JSON checkpoint files
 *     (and defines a clean ExtractionCheckpointStore contract for future Inngest/DB integration).
 *  2. Tracks pending, failed, and bisection-needed batches plus per-page dispositions.
 *  3. Supports idempotent resumption without duplicate extraction of already-completed batches.
 *  4. Strictly returns INCOMPLETE_EXTRACTION whenever ANY required page or batch remains
 *     unprocessed, failed, or unreadable — never permitting a false ELIGIBLE verdict.
 */

import * as fs from 'fs';
import * as path from 'path';
import type { PageDisposition } from './dbTypes';
import type { AdaptiveBatchSpec } from './pdfPageTriage';
import type { IntelligentBatchMode, PdfIntelligenceAnalysisResult } from './pdfIntelligenceAnalyser';

export type CheckpointBatchStatus =
  | 'PENDING'
  | 'RETRY_PENDING'
  | 'COMPLETED'
  | 'FAILED'
  | 'DEFERRED_FAILED'
  | 'NEEDS_BISECTION';

export type BatchExtractionMethod =
  | 'GEMINI_VISION'
  | 'GEMINI_VISION_PARAPHRASED'
  | 'GEMINI_TEXT_ONLY'
  | 'GEMINI_TEXT_PARAPHRASED'
  | 'HYBRID_TEXT_ESCALATED_TO_VISION'
  | 'LOCAL_INTELLIGENCE_LOW_RELEVANCE'
  | 'LOCAL_PDF_TEXT'
  | 'OCR_FALLBACK'
  | 'CHECKPOINT_REUSED';

export interface CheckpointBatchRecord {
  batchIndex: number;
  pageNumbers: number[];
  startPage: number;
  endPage: number;
  overlapPages: number[];
  priority: 'CRITICAL' | 'UNCERTAIN' | 'STANDARD';
  status: CheckpointBatchStatus;
  attemptCount: number;
  modelUsed?: string | null;
  extractionMethod?: BatchExtractionMethod | null;
  batchMode?: IntelligentBatchMode;
  linkedCorrigendaPages?: number[];
  escalatedFromText?: boolean;
  escalationReason?: string | null;
  batchReason?: string | null;
  completedAt?: string | null;
  lastError?: string | null;
  deferredReason?: string | null;
  clausesCount: number;
  tablesCount: number;
}

export const MAX_PAGE_EXTRACTION_ATTEMPTS = 3;

export type PageErrorCategory =
  | 'UNREADABLE_CONTENT'
  | 'RECITATION_BLOCK'
  | 'EMPTY_RESPONSE'
  | 'MALFORMED_OUTPUT'
  | 'TIMEOUT'
  | 'QUOTA_EXHAUSTED'
  | 'TRANSIENT_NETWORK'
  | 'UNKNOWN';

export interface PageExtractionState {
  pageNumber: number;
  status: 'PENDING' | 'SUCCEEDED' | 'RETRY_PENDING' | 'FAILED_UNREADABLE';
  attempts: number;
  maxAttempts: number;
  errorCategory?: PageErrorCategory | null;
  failureReason?: string | null;
  lastAttemptAt?: string | null;
}

export interface ExtractionCheckpointState {
  jobId: string;
  documentSha256: string;
  filename: string;
  totalPages: number;
  intelligencePlanVersion?: string | null;
  locallyAccountedLowRelevancePages?: number[];
  humanReviewRequiredPages?: number[];
  escalatedToVisionPages?: number[];
  textBatchCount?: number;
  visionBatchCount?: number;
  pageDispositions: Record<number, PageDisposition>;
  /** Per-page extraction state & attempt accounting (Fault-Tolerant Extraction) */
  pageStates?: Record<number, PageExtractionState>;
  batches: CheckpointBatchRecord[];
  extractedClauses: Array<Record<string, any>>;
  extractedTables: Array<Record<string, any>>;
  extractedAnchors: Array<Record<string, any>>;
  ocrFallbackPages: number[];
  totalPromptTokens: number;
  totalOutputTokens: number;
  totalThinkingTokens: number;
  createdAt: string;
  updatedAt: string;
}

export interface BatchCompletionOutput {
  modelUsed?: string;
  extractionMethod?: BatchExtractionMethod;
  pagesProcessed?: Array<{
    page_number: number;
    is_scanned_or_degraded?: boolean;
    has_tables?: boolean;
    has_qualification_criteria?: boolean;
  }>;
  clauses?: Array<Record<string, any>>;
  tables?: Array<Record<string, any>>;
  anchors?: Array<Record<string, any>>;
  promptTokens?: number;
  outputTokens?: number;
  thinkingTokens?: number;
}

export interface CheckpointCoverageReport {
  isComplete: boolean;
  verdictStatus: 'READY_FOR_EVALUATION' | 'INCOMPLETE_EXTRACTION';
  totalPages: number;
  /** Strictly count of unique pages extracted successfully (NEVER counts FAILED/UNREADABLE pages). */
  terminalPagesCount: number;
  pagesExtractedSuccessfully?: number;
  pagesPending?: number;
  pagesRetryPending?: number;
  pagesFailed?: number;
  pagesUnresolved?: number;
  pagesTotal?: number;
  unprocessedPages: number[];
  failedOrUnreadablePages: number[];
  totalBatches: number;
  completedBatches: number;
  pendingBatches: number[];
  /** All unresolved failed batch indices (both blocking FAILED and DEFERRED_FAILED). */
  failedBatches: number[];
  /** Unresolved batches explicitly deferred so independent pending batches can continue. */
  deferredFailedBatches?: number[];
  /** Non-deferred FAILED batches that require explicit intervention before continuing. */
  blockingFailedBatches?: number[];
  /** Pages terminally marked FAILED_UNREADABLE after exhausting max page attempts (3). */
  permanentlyUnreadablePages?: number[];
  /** Exact 2-decimal page extraction completion percentage (e.g. 682/684 -> 99.71; never rounded to 100 if any page failed/pending). */
  extractionCompletionPercent?: number;
  /** True when all readable pages finished (0 pending/retryable) and >=1 usable page succeeded despite terminal unreadable pages. */
  canProceedWithPartialAssessment?: boolean;
  /** Explicit extraction completion status across complete, partial, in-progress, and zero-usable-pages outcomes. */
  extractionStatus?: 'COMPLETE' | 'COMPLETED_WITH_ERRORS' | 'IN_PROGRESS' | 'NO_USABLE_PAGES';
  reason: string;
}

/**
 * Storage contract for extraction checkpoints.
 *
 * IMPORTANT SERVERLESS BOUNDARY NOTE:
 *  - `InMemoryCheckpointStore` and `FileCheckpointStore` are strictly for offline tests,
 *    local development, CLI resumption, and single-request synchronous checkpoints.
 *  - Local filesystem storage is ephemeral across Vercel serverless invocations and MUST
 *    NOT be assumed durable across separate HTTP requests in production/preview serverless.
 *  - Durable cross-invocation checkpointing requires injecting a separately authorized
 *    remote `ExtractionCheckpointStore` backend (do NOT connect to Production Supabase
 *    or run migrations without explicit user authorization).
 */
export interface ExtractionCheckpointStore {
  load(jobId: string): Promise<ExtractionCheckpointState | null>;
  save(state: ExtractionCheckpointState): Promise<void>;
  findByDocumentHash(documentSha256: string): Promise<ExtractionCheckpointState | null>;
}

/**
 * In-memory checkpoint store for unit verification and single-request synchronous runs.
 * Ephemeral across Vercel serverless invocations.
 */
export class InMemoryCheckpointStore implements ExtractionCheckpointStore {
  private byJobId = new Map<string, ExtractionCheckpointState>();
  private jobIdByHash = new Map<string, string>();

  async load(jobId: string): Promise<ExtractionCheckpointState | null> {
    const state = this.byJobId.get(jobId);
    return state ? JSON.parse(JSON.stringify(state)) : null;
  }

  async save(state: ExtractionCheckpointState): Promise<void> {
    const copy: ExtractionCheckpointState = JSON.parse(JSON.stringify(state));
    this.byJobId.set(state.jobId, copy);
    this.jobIdByHash.set(state.documentSha256, state.jobId);
  }

  async findByDocumentHash(documentSha256: string): Promise<ExtractionCheckpointState | null> {
    const jobId = this.jobIdByHash.get(documentSha256);
    if (!jobId) return null;
    return this.load(jobId);
  }
}

/**
 * Atomic file-backed JSON checkpoint store for resumable local/CLI extraction runs and tests.
 * NOT durable across ephemeral Vercel serverless invocations.
 */
export class FileCheckpointStore implements ExtractionCheckpointStore {
  private readonly dirPath: string;

  constructor(directoryPath: string) {
    this.dirPath = directoryPath;
  }

  private filePathForJob(jobId: string): string {
    const safe = jobId.replace(/[^a-zA-Z0-9_-]/g, '_');
    return path.join(this.dirPath, `${safe}.checkpoint.json`);
  }

  async load(jobId: string): Promise<ExtractionCheckpointState | null> {
    const fp = this.filePathForJob(jobId);
    if (!fs.existsSync(fp)) return null;
    const raw = fs.readFileSync(fp, 'utf8');
    return JSON.parse(raw) as ExtractionCheckpointState;
  }

  async save(state: ExtractionCheckpointState): Promise<void> {
    fs.mkdirSync(this.dirPath, { recursive: true });
    const fp = this.filePathForJob(state.jobId);
    const tmpFp = `${fp}.${process.pid}.${Date.now()}.tmp`;
    fs.writeFileSync(tmpFp, JSON.stringify(state, null, 2), 'utf8');
    fs.renameSync(tmpFp, fp);
  }

  async findByDocumentHash(documentSha256: string): Promise<ExtractionCheckpointState | null> {
    if (!fs.existsSync(this.dirPath)) return null;
    const files = fs.readdirSync(this.dirPath).filter(f => f.endsWith('.checkpoint.json'));
    let latest: ExtractionCheckpointState | null = null;
    for (const f of files) {
      try {
        const state = JSON.parse(fs.readFileSync(path.join(this.dirPath, f), 'utf8')) as ExtractionCheckpointState;
        if (state.documentSha256 === documentSha256) {
          if (!latest || state.updatedAt > latest.updatedAt) {
            latest = state;
          }
        }
      } catch {
        // Ignore corrupt partial files
      }
    }
    return latest;
  }
}

/**
 * Initializes checkpoint state with every page 1..N marked PENDING and all batches PENDING.
 */
export function createInitialCheckpointState(params: {
  jobId: string;
  documentSha256: string;
  filename: string;
  totalPages: number;
  batches: AdaptiveBatchSpec[];
}): ExtractionCheckpointState {
  const now = new Date().toISOString();
  const pageDispositions: Record<number, PageDisposition> = {};
  for (let p = 1; p <= params.totalPages; p++) {
    pageDispositions[p] = 'PENDING';
  }

  const batchRecords: CheckpointBatchRecord[] = params.batches.map(b => ({
    batchIndex: b.batchIndex,
    pageNumbers: [...b.pageNumbers],
    startPage: b.startPage,
    endPage: b.endPage,
    overlapPages: [...b.overlapPages],
    priority: b.priority,
    status: 'PENDING',
    attemptCount: 0,
    modelUsed: null,
    completedAt: null,
    lastError: null,
    clausesCount: 0,
    tablesCount: 0
  }));

  return {
    jobId: params.jobId,
    documentSha256: params.documentSha256,
    filename: params.filename,
    totalPages: params.totalPages,
    pageDispositions,
    batches: batchRecords,
    extractedClauses: [],
    extractedTables: [],
    extractedAnchors: [],
    ocrFallbackPages: [],
    totalPromptTokens: 0,
    totalOutputTokens: 0,
    totalThinkingTokens: 0,
    createdAt: now,
    updatedAt: now
  };
}

/**
 * Idempotently records a completed batch. Re-running on an already-COMPLETED batch
 * is a strict no-op to prevent duplicate clauses, tables, or token double-counting on resume.
 */
export function recordBatchSuccess(
  state: ExtractionCheckpointState,
  batchIndex: number,
  output: BatchCompletionOutput
): ExtractionCheckpointState {
  const target = state.batches.find(b => b.batchIndex === batchIndex);
  if (!target) {
    throw new Error(`[CHECKPOINT] Unknown batchIndex ${batchIndex}`);
  }
  if (target.status === 'COMPLETED') {
    return state; // Strict idempotency on resume
  }

  const now = new Date().toISOString();
  const newClauses: Array<Record<string, any>> = (output.clauses || []).map(c => ({ ...c, _batchIndex: batchIndex }));
  const newTables: Array<Record<string, any>> = (output.tables || []).map(t => ({ ...t, _batchIndex: batchIndex }));
  const newAnchors: Array<Record<string, any>> = (output.anchors || []).map(a => ({ ...a, _batchIndex: batchIndex }));

  const nextDispositions: Record<number, PageDisposition> = { ...state.pageDispositions };
  const nextPageStates: Record<number, PageExtractionState> = { ...(state.pageStates || {}) };
  const ocrSet = new Set<number>(state.ocrFallbackPages);
  const processedMap = new Map((output.pagesProcessed || []).map(p => [p.page_number, p]));
  const omittedPages: number[] = [];

  for (const pageNum of target.pageNumbers) {
    const info = processedMap.get(pageNum);
    const existing = nextDispositions[pageNum];
    const prevPageState = nextPageStates[pageNum];
    const hasClausesOnPage = newClauses.some(c => Number(c.source_page) === pageNum);
    const hasTablesOnPage = newTables.some(
      t => Number(t.start_page) <= pageNum && Number(t.end_page) >= pageNum
    );

    if (info?.is_scanned_or_degraded) {
      ocrSet.add(pageNum);
      const alreadySucceeded =
        existing === 'RELEVANT' ||
        existing === 'REVIEWED_NO_CRITERIA' ||
        prevPageState?.status === 'SUCCEEDED';
      if (alreadySucceeded) {
        // Protect already-SUCCEEDED pages (RELEVANT or REVIEWED_NO_CRITERIA) from regressing
        // due to a stale or overlapping batch, without incrementing attempt counts.
        if (existing === 'RELEVANT' || existing === 'REVIEWED_NO_CRITERIA') {
          nextDispositions[pageNum] = existing;
        }
        nextPageStates[pageNum] = prevPageState ?? {
          pageNumber: pageNum,
          status: 'SUCCEEDED',
          attempts: 1,
          maxAttempts: MAX_PAGE_EXTRACTION_ATTEMPTS,
          errorCategory: null,
          failureReason: null,
          lastAttemptAt: now,
        };
      } else {
        nextDispositions[pageNum] = hasClausesOnPage || hasTablesOnPage ? 'NEEDS_REVIEW' : 'UNREADABLE';
        const maxAtt = prevPageState?.maxAttempts ?? MAX_PAGE_EXTRACTION_ATTEMPTS;
        if (nextDispositions[pageNum] === 'NEEDS_REVIEW') {
          nextPageStates[pageNum] = {
            pageNumber: pageNum,
            status: 'SUCCEEDED',
            attempts: Math.max(1, (prevPageState?.attempts ?? 0) + 1),
            maxAttempts: maxAtt,
            errorCategory: null,
            failureReason: null,
            lastAttemptAt: now,
          };
        } else {
          const nextAtt = Math.min(maxAtt, (prevPageState?.attempts ?? 0) + 1);
          const isTerminal = nextAtt >= maxAtt;
          if (isTerminal) {
            nextDispositions[pageNum] = 'FAILED_UNREADABLE';
          }
          nextPageStates[pageNum] = {
            pageNumber: pageNum,
            status: isTerminal ? 'FAILED_UNREADABLE' : 'RETRY_PENDING',
            attempts: nextAtt,
            maxAttempts: maxAtt,
            errorCategory: 'UNREADABLE_CONTENT',
            failureReason: isTerminal
              ? `Page ${pageNum} remained scanned/degraded with no extractable content after ${nextAtt}/${maxAtt} attempts.`
              : `Page ${pageNum} reported as scanned/degraded with no extractable content (attempt ${nextAtt}/${maxAtt}).`,
            lastAttemptAt: now,
          };
        }
      }
    } else if (hasClausesOnPage || hasTablesOnPage || info?.has_qualification_criteria || info?.has_tables) {
      nextDispositions[pageNum] = 'RELEVANT';
      nextPageStates[pageNum] = {
        pageNumber: pageNum,
        status: 'SUCCEEDED',
        attempts: Math.max(1, (prevPageState?.attempts ?? 0) + 1),
        maxAttempts: prevPageState?.maxAttempts ?? MAX_PAGE_EXTRACTION_ATTEMPTS,
        errorCategory: null,
        failureReason: null,
        lastAttemptAt: now,
      };
    } else if (info) {
      // Explicit per-page result confirms page was examined and has no qualification criteria
      if (existing !== 'RELEVANT' && existing !== 'NEEDS_REVIEW') {
        nextDispositions[pageNum] = 'REVIEWED_NO_CRITERIA';
      }
      nextPageStates[pageNum] = {
        pageNumber: pageNum,
        status: 'SUCCEEDED',
        attempts: Math.max(1, (prevPageState?.attempts ?? 0) + 1),
        maxAttempts: prevPageState?.maxAttempts ?? MAX_PAGE_EXTRACTION_ATTEMPTS,
        errorCategory: null,
        failureReason: null,
        lastAttemptAt: now,
      };
    } else if (existing === 'RELEVANT' || existing === 'REVIEWED_NO_CRITERIA') {
      // Already verified by a prior completed overlap batch (e.g. CHECKPOINT_REUSED)
      nextDispositions[pageNum] = existing;
    } else {
      // Phase GA-Infra-10.1: Page omitted from `pagesProcessed` with no extracted clauses/tables
      // must NOT be marked `REVIEWED_NO_CRITERIA`; keep unresolved so coverage stays < 100% and retryable.
      omittedPages.push(pageNum);
      if (
        existing !== 'NEEDS_REVIEW' &&
        existing !== 'UNREADABLE' &&
        existing !== 'FAILED' &&
        existing !== 'FAILED_UNREADABLE'
      ) {
        nextDispositions[pageNum] = 'PENDING';
      }
    }
  }

  const hasOmittedPages = omittedPages.length > 0;
  const nextBatches = state.batches.map(b =>
    b.batchIndex === batchIndex
      ? {
          ...b,
          status: hasOmittedPages ? ('RETRY_PENDING' as const) : ('COMPLETED' as const),
          attemptCount: b.attemptCount + 1,
          modelUsed: output.modelUsed || b.modelUsed || null,
          extractionMethod: output.extractionMethod || b.extractionMethod || 'GEMINI_VISION',
          completedAt: hasOmittedPages ? null : now,
          lastError: hasOmittedPages
            ? `Batch response omitted explicit per-page accounting for page(s): [${omittedPages.join(', ')}].`
            : null,
          deferredReason: null,
          clausesCount: newClauses.length,
          tablesCount: newTables.length
        }
      : b
  );

  // Deduplicate by `_batchIndex` when retrying a previously incomplete batch so retries never duplicate clauses/tables/anchors
  const priorClauses = state.extractedClauses.filter(c => c._batchIndex !== batchIndex);
  const priorTables = state.extractedTables.filter(t => t._batchIndex !== batchIndex);
  const priorAnchors = state.extractedAnchors.filter(a => a._batchIndex !== batchIndex);

  return {
    ...state,
    pageDispositions: nextDispositions,
    pageStates: nextPageStates,
    batches: nextBatches,
    extractedClauses: [...priorClauses, ...newClauses],
    extractedTables: [...priorTables, ...newTables],
    extractedAnchors: [...priorAnchors, ...newAnchors],
    ocrFallbackPages: Array.from(ocrSet).sort((a, b) => a - b),
    totalPromptTokens: state.totalPromptTokens + (output.promptTokens || 0),
    totalOutputTokens: state.totalOutputTokens + (output.outputTokens || 0),
    totalThinkingTokens: state.totalThinkingTokens + (output.thinkingTokens || 0),
    updatedAt: now
  };
}

/**
 * Records a recoverable transient pause (e.g., Gemini 503 overload or 429 RPM/TPM rate limit)
 * WITHOUT permanently marking pages or the batch as FAILED.
 * The batch stays resumable (`RETRY_PENDING`) and its pages stay `PROCESSING_RETRY`.
 */
export function recordBatchTransientPause(
  state: ExtractionCheckpointState,
  batchIndex: number,
  errorMessage: string
): ExtractionCheckpointState {
  const target = state.batches.find(b => b.batchIndex === batchIndex);
  if (!target) {
    throw new Error(`[CHECKPOINT] Unknown batchIndex ${batchIndex}`);
  }
  if (target.status === 'COMPLETED') {
    return state;
  }

  const nextDispositions: Record<number, PageDisposition> = { ...state.pageDispositions };
  for (const pg of target.pageNumbers) {
    if (
      nextDispositions[pg] === 'PENDING' ||
      nextDispositions[pg] === 'PROCESSING' ||
      nextDispositions[pg] === 'FAILED'
    ) {
      nextDispositions[pg] = 'PROCESSING_RETRY';
    }
  }

  const nextBatches = state.batches.map(b =>
    b.batchIndex === batchIndex
      ? {
          ...b,
          status: 'RETRY_PENDING' as CheckpointBatchStatus,
          attemptCount: b.attemptCount + 1,
          lastError: errorMessage,
        }
      : b
  );

  return {
    ...state,
    pageDispositions: nextDispositions,
    batches: nextBatches,
    updatedAt: new Date().toISOString(),
  };
}

/**
 * Records a batch failure or MAX_TOKENS truncation requiring bisection.
 */
export function recordBatchFailure(
  state: ExtractionCheckpointState,
  batchIndex: number,
  errorMessage: string,
  markNeedsBisection: boolean = false
): ExtractionCheckpointState {
  const target = state.batches.find(b => b.batchIndex === batchIndex);
  if (!target) {
    throw new Error(`[CHECKPOINT] Unknown batchIndex ${batchIndex}`);
  }
  if (target.status === 'COMPLETED') {
    return state;
  }

  const nextDispositions: Record<number, PageDisposition> = { ...state.pageDispositions };
  for (const pg of target.pageNumbers) {
    if (nextDispositions[pg] === 'PENDING' || nextDispositions[pg] === 'PROCESSING') {
      nextDispositions[pg] = 'FAILED';
    }
  }

  const nextBatches = state.batches.map(b =>
    b.batchIndex === batchIndex
      ? {
          ...b,
          status: (markNeedsBisection ? 'NEEDS_BISECTION' : 'FAILED') as CheckpointBatchStatus,
          attemptCount: b.attemptCount + 1,
          lastError: errorMessage
        }
      : b
  );

  return {
    ...state,
    pageDispositions: nextDispositions,
    batches: nextBatches,
    updatedAt: new Date().toISOString()
  };
}

/**
 * Durably defers an unresolved batch (e.g. single-page RECITATION where Gemini & local text
 * extraction could not capture readable content) so independent pending batches can continue
 * while keeping the unresolved pages strictly visible and blocking final eligibility evaluation.
 */
export function recordBatchDeferredFailure(
  state: ExtractionCheckpointState,
  batchIndex: number,
  errorMessage: string
): ExtractionCheckpointState {
  const target = state.batches.find(b => b.batchIndex === batchIndex);
  if (!target) {
    throw new Error(`[CHECKPOINT] Unknown batchIndex ${batchIndex}`);
  }
  if (target.status === 'COMPLETED') {
    return state;
  }

  const nextDispositions: Record<number, PageDisposition> = { ...state.pageDispositions };
  for (const pg of target.pageNumbers) {
    if (
      nextDispositions[pg] === 'PENDING' ||
      nextDispositions[pg] === 'PROCESSING' ||
      nextDispositions[pg] === 'PROCESSING_RETRY'
    ) {
      nextDispositions[pg] = 'FAILED';
    }
  }

  const nextBatches = state.batches.map(b =>
    b.batchIndex === batchIndex
      ? {
          ...b,
          status: 'DEFERRED_FAILED' as CheckpointBatchStatus,
          attemptCount: b.attemptCount + 1,
          lastError: errorMessage,
          deferredReason: errorMessage,
        }
      : b
  );

  return {
    ...state,
    pageDispositions: nextDispositions,
    batches: nextBatches,
    updatedAt: new Date().toISOString(),
  };
}

/**
 * Explicitly requeues DEFERRED_FAILED batches (all or a specific subset) back into RETRY_PENDING
 * without touching any COMPLETED batch.
 */
export function requeueDeferredBatchesForRetry(
  state: ExtractionCheckpointState,
  batchIndices?: number[]
): ExtractionCheckpointState {
  const targetSet = Array.isArray(batchIndices) && batchIndices.length > 0 ? new Set(batchIndices) : null;
  const nextDispositions: Record<number, PageDisposition> = { ...state.pageDispositions };
  let changed = false;

  const nextBatches = state.batches.map(b => {
    if (b.status !== 'DEFERRED_FAILED') return b;
    if (targetSet && !targetSet.has(b.batchIndex)) return b;
    changed = true;
    for (const pg of b.pageNumbers) {
      if (nextDispositions[pg] === 'FAILED' || nextDispositions[pg] === 'UNREADABLE') {
        nextDispositions[pg] = 'PROCESSING_RETRY';
      }
    }
    return {
      ...b,
      status: 'RETRY_PENDING' as CheckpointBatchStatus,
      deferredReason: null,
    };
  });

  if (!changed) return state;
  return {
    ...state,
    pageDispositions: nextDispositions,
    batches: nextBatches,
    updatedAt: new Date().toISOString(),
  };
}

/**
 * Splits an overflowing batch (e.g. due to MAX_TOKENS on a dense table) into two smaller
 * sub-batches while keeping all already-completed batches and their outputs intact.
 */
export function bisectBatchInCheckpoint(
  state: ExtractionCheckpointState,
  batchIndex: number
): ExtractionCheckpointState {
  const target = state.batches.find(b => b.batchIndex === batchIndex);
  if (!target) {
    throw new Error(`[CHECKPOINT] Unknown batchIndex ${batchIndex}`);
  }
  if (target.status === 'COMPLETED') {
    return state;
  }
  if (target.pageNumbers.length <= 1) {
    return recordBatchFailure(
      state,
      batchIndex,
      `Single-page batch [p.${target.startPage}] cannot be bisected further`,
      false
    );
  }

  const mid = Math.ceil(target.pageNumbers.length / 2);
  const leftPages = target.pageNumbers.slice(0, mid);
  const rightPages = target.pageNumbers.slice(mid);
  const maxIdx = state.batches.reduce((m, b) => Math.max(m, b.batchIndex), -1);

  const leftBatch: CheckpointBatchRecord = {
    batchIndex: maxIdx + 1,
    pageNumbers: leftPages,
    startPage: leftPages[0],
    endPage: leftPages[leftPages.length - 1],
    overlapPages: target.overlapPages.filter(p => leftPages.includes(p)),
    priority: target.priority,
    status: 'PENDING',
    attemptCount: 0,
    modelUsed: null,
    batchMode: target.batchMode,
    linkedCorrigendaPages: target.linkedCorrigendaPages ? [...target.linkedCorrigendaPages] : undefined,
    escalatedFromText: target.escalatedFromText,
    escalationReason: target.escalationReason ?? null,
    batchReason: target.batchReason ?? null,
    completedAt: null,
    lastError: null,
    clausesCount: 0,
    tablesCount: 0
  };

  const rightBatch: CheckpointBatchRecord = {
    batchIndex: maxIdx + 2,
    pageNumbers: rightPages,
    startPage: rightPages[0],
    endPage: rightPages[rightPages.length - 1],
    overlapPages: target.overlapPages.filter(p => rightPages.includes(p)),
    priority: target.priority,
    status: 'PENDING',
    attemptCount: 0,
    modelUsed: null,
    batchMode: target.batchMode,
    linkedCorrigendaPages: target.linkedCorrigendaPages ? [...target.linkedCorrigendaPages] : undefined,
    escalatedFromText: target.escalatedFromText,
    escalationReason: target.escalationReason ?? null,
    batchReason: target.batchReason ?? null,
    completedAt: null,
    lastError: null,
    clausesCount: 0,
    tablesCount: 0
  };

  const nextBatches = state.batches
    .filter(b => b.batchIndex !== batchIndex)
    .concat([leftBatch, rightBatch])
    .sort((a, b) => a.startPage - b.startPage || a.batchIndex - b.batchIndex);

  const nextDispositions: Record<number, PageDisposition> = { ...state.pageDispositions };
  for (const pg of target.pageNumbers) {
    if (nextDispositions[pg] === 'FAILED') {
      nextDispositions[pg] = 'PENDING';
    }
  }

  return {
    ...state,
    pageDispositions: nextDispositions,
    batches: nextBatches,
    updatedAt: new Date().toISOString()
  };
}

/**
 * Returns only the batches that still require execution on resume (skipping COMPLETED batches).
 * By default excludes DEFERRED_FAILED batches so one unresolved batch does not block
 * independent PENDING batches; pass `{ includeDeferredFailed: true }` for explicit retry.
 */
export function getResumableBatches(
  state: ExtractionCheckpointState,
  options?: { includeDeferredFailed?: boolean }
): CheckpointBatchRecord[] {
  const includeDeferred = options?.includeDeferredFailed === true;
  return state.batches.filter(
    b => b.status !== 'COMPLETED' && (includeDeferred || b.status !== 'DEFERRED_FAILED')
  );
}

/**
 * Fault-Tolerant Per-Page Retry & Terminal Failure Tracker.
 *
 * Rules:
 *  1. Never overwrites a previously SUCCEEDED page (`RELEVANT` or `REVIEWED_NO_CRITERIA`).
 *  2. Quota exhaustion (`QUOTA_EXHAUSTED`) and transient network/503 interruptions (`TRANSIENT_NETWORK`)
 *     do NOT consume the page's 3-attempt readability budget — page stays `RETRY_PENDING`.
 *  3. Content/extraction failures increment `attempts` up to `maxAttempts` (default 3 total attempts).
 *     - While `attempts < maxAttempts`: page stays `RETRY_PENDING` (`PROCESSING_RETRY`) and batch stays `RETRY_PENDING`.
 *     - Once `attempts >= maxAttempts`: page is marked terminally `FAILED_UNREADABLE` and its single-page
 *       batch is marked `DEFERRED_FAILED` so extraction continues with all remaining pages.
 */
export function recordPageAttemptFailure(
  state: ExtractionCheckpointState,
  batchIndex: number,
  pageNumber: number,
  errorCategory: PageErrorCategory,
  failureReason: string,
  options?: { maxAttempts?: number }
): {
  updatedState: ExtractionCheckpointState;
  pageState: PageExtractionState;
  isTerminalUnreadable: boolean;
} {
  const now = new Date().toISOString();
  const maxAttempts = options?.maxAttempts ?? MAX_PAGE_EXTRACTION_ATTEMPTS;
  const existingDisp = state.pageDispositions[pageNumber];
  const nextPageStates: Record<number, PageExtractionState> = { ...(state.pageStates || {}) };
  const prev = nextPageStates[pageNumber];

  // Never overwrite an already-succeeded page
  if (
    existingDisp === 'RELEVANT' ||
    existingDisp === 'REVIEWED_NO_CRITERIA' ||
    prev?.status === 'SUCCEEDED'
  ) {
    const preserved: PageExtractionState = prev ?? {
      pageNumber,
      status: 'SUCCEEDED',
      attempts: 1,
      maxAttempts,
      errorCategory: null,
      failureReason: null,
      lastAttemptAt: now,
    };
    return { updatedState: state, pageState: preserved, isTerminalUnreadable: false };
  }

  const isSystemTransient =
    errorCategory === 'QUOTA_EXHAUSTED' || errorCategory === 'TRANSIENT_NETWORK';
  const nextAttempts = isSystemTransient
    ? prev?.attempts ?? 0
    : Math.min(maxAttempts, (prev?.attempts ?? 0) + 1);
  const isTerminalUnreadable = !isSystemTransient && nextAttempts >= maxAttempts;

  const pageState: PageExtractionState = {
    pageNumber,
    status: isTerminalUnreadable ? 'FAILED_UNREADABLE' : 'RETRY_PENDING',
    attempts: nextAttempts,
    maxAttempts,
    errorCategory,
    failureReason,
    lastAttemptAt: now,
  };
  nextPageStates[pageNumber] = pageState;

  const nextDispositions: Record<number, PageDisposition> = {
    ...state.pageDispositions,
    [pageNumber]: isTerminalUnreadable ? 'FAILED_UNREADABLE' : 'PROCESSING_RETRY',
  };

  const nextBatches = state.batches.map(b => {
    if (b.batchIndex !== batchIndex || b.status === 'COMPLETED') return b;
    const allPagesTerminal = b.pageNumbers.every(
      p => nextDispositions[p] === 'FAILED_UNREADABLE' || nextDispositions[p] === 'RELEVANT' || nextDispositions[p] === 'REVIEWED_NO_CRITERIA'
    );
    return {
      ...b,
      status: (isTerminalUnreadable && allPagesTerminal
        ? 'DEFERRED_FAILED'
        : 'RETRY_PENDING') as CheckpointBatchStatus,
      attemptCount: isSystemTransient ? b.attemptCount : b.attemptCount + 1,
      lastError: failureReason,
      deferredReason: isTerminalUnreadable && allPagesTerminal ? failureReason : b.deferredReason ?? null,
    };
  });

  return {
    updatedState: {
      ...state,
      pageDispositions: nextDispositions,
      pageStates: nextPageStates,
      batches: nextBatches,
      updatedAt: now,
    },
    pageState,
    isTerminalUnreadable,
  };
}

export function getPermanentlyFailedPages(state: ExtractionCheckpointState): number[] {
  const out: number[] = [];
  for (let p = 1; p <= state.totalPages; p++) {
    if (
      state.pageDispositions[p] === 'FAILED_UNREADABLE' ||
      state.pageStates?.[p]?.status === 'FAILED_UNREADABLE'
    ) {
      out.push(p);
    }
  }
  return out;
}

export function getRetryableFailedPages(state: ExtractionCheckpointState): number[] {
  const out: number[] = [];
  for (let p = 1; p <= state.totalPages; p++) {
    const disp = state.pageDispositions[p] || 'PENDING';
    const ps = state.pageStates?.[p];
    if (disp === 'RELEVANT' || disp === 'REVIEWED_NO_CRITERIA' || disp === 'FAILED_UNREADABLE') {
      continue;
    }
    if (ps && (ps.status === 'SUCCEEDED' || ps.status === 'FAILED_UNREADABLE' || ps.attempts >= ps.maxAttempts)) {
      continue;
    }
    if (disp === 'PROCESSING_RETRY' || disp === 'FAILED' || disp === 'UNREADABLE' || disp === 'NEEDS_REVIEW_EXHAUSTED') {
      out.push(p);
    }
  }
  return out;
}

/**
 * Spawns isolated single-page VISION_MULTIMODAL retry batches for any retryable
 * `UNREADABLE` / `FAILED` pages that were left behind inside already-`COMPLETED`
 * multi-page batches (e.g. Gemini returned `is_scanned_or_degraded: true` with 0 clauses).
 * Never touches already-SUCCEEDED pages or terminally FAILED_UNREADABLE pages (attempts >= 3).
 */
export function enqueueSinglePageRetriesForUnreadablePages(
  state: ExtractionCheckpointState
): { updatedState: ExtractionCheckpointState; enqueuedPages: number[] } {
  const retryablePages = getRetryableFailedPages(state);
  if (retryablePages.length === 0) {
    return { updatedState: state, enqueuedPages: [] };
  }

  const coveredByActiveBatch = new Set<number>();
  for (const b of state.batches) {
    if (b.status !== 'COMPLETED' && b.status !== 'DEFERRED_FAILED') {
      for (const p of b.pageNumbers) coveredByActiveBatch.add(p);
    }
  }

  const toEnqueue = retryablePages.filter(p => !coveredByActiveBatch.has(p));
  if (toEnqueue.length === 0) {
    return { updatedState: state, enqueuedPages: [] };
  }

  const now = new Date().toISOString();
  let nextIdx = state.batches.reduce((m, b) => Math.max(m, b.batchIndex), -1) + 1;
  const nextPageStates: Record<number, PageExtractionState> = { ...(state.pageStates || {}) };
  const addedBatches: CheckpointBatchRecord[] = [];

  for (const pg of toEnqueue) {
    const prev = nextPageStates[pg];
    const currentAttempts = Math.max(1, prev?.attempts ?? 1);
    const maxAttempts = prev?.maxAttempts ?? MAX_PAGE_EXTRACTION_ATTEMPTS;
    if (currentAttempts >= maxAttempts) {
      continue;
    }
    nextPageStates[pg] = {
      pageNumber: pg,
      status: 'RETRY_PENDING',
      attempts: currentAttempts,
      maxAttempts,
      errorCategory: prev?.errorCategory ?? 'UNREADABLE_CONTENT',
      failureReason: prev?.failureReason ?? `Page ${pg} was unreadable in batch; retrying individually.`,
      lastAttemptAt: prev?.lastAttemptAt ?? now,
    };
    addedBatches.push({
      batchIndex: nextIdx++,
      pageNumbers: [pg],
      startPage: pg,
      endPage: pg,
      overlapPages: [],
      priority: 'UNCERTAIN',
      status: 'RETRY_PENDING',
      attemptCount: currentAttempts,
      modelUsed: null,
      extractionMethod: null,
      batchMode: 'VISION_MULTIMODAL',
      escalatedFromText: true,
      escalationReason: `Isolated single-page retry for unreadable page ${pg}`,
      batchReason: `Single-page fault-tolerant retry (attempt ${currentAttempts + 1}/${maxAttempts})`,
      completedAt: null,
      lastError: prev?.failureReason ?? null,
      clausesCount: 0,
      tablesCount: 0,
    });
  }

  if (addedBatches.length === 0) {
    return { updatedState: state, enqueuedPages: [] };
  }

  return {
    updatedState: {
      ...state,
      pageStates: nextPageStates,
      batches: [...state.batches, ...addedBatches],
      visionBatchCount: (state.visionBatchCount ?? 0) + addedBatches.length,
      updatedAt: now,
    },
    enqueuedPages: addedBatches.map(b => b.startPage),
  };
}

/**
 * Enforces strict completeness gating across all pages 1..N and all batches.
 * Never returns READY_FOR_EVALUATION while required pages or batches remain unprocessed, deferred, or failed.
 * Failed/unreadable pages NEVER count toward `pagesExtractedSuccessfully` / `terminalPagesCount`.
 */
export function evaluateCheckpointCoverage(state: ExtractionCheckpointState): CheckpointCoverageReport {
  const unprocessedPages: number[] = [];
  const failedOrUnreadablePages: number[] = [];
  const permanentlyUnreadablePages: number[] = [];
  let pagesExtractedSuccessfully = 0;
  let pagesPending = 0;
  let pagesRetryPending = 0;
  let pagesFailed = 0;

  for (let p = 1; p <= state.totalPages; p++) {
    const disp = state.pageDispositions[p] || 'PENDING';
    if (disp === 'PENDING' || disp === 'PROCESSING') {
      unprocessedPages.push(p);
      pagesPending++;
    } else if (disp === 'PROCESSING_RETRY') {
      unprocessedPages.push(p);
      pagesRetryPending++;
    } else if (
      disp === 'FAILED' ||
      disp === 'UNREADABLE' ||
      disp === 'NEEDS_REVIEW_EXHAUSTED' ||
      disp === 'FAILED_UNREADABLE'
    ) {
      failedOrUnreadablePages.push(p);
      pagesFailed++;
      if (disp === 'FAILED_UNREADABLE' || state.pageStates?.[p]?.status === 'FAILED_UNREADABLE') {
        permanentlyUnreadablePages.push(p);
      }
    } else {
      pagesExtractedSuccessfully++;
    }
  }

  const pagesUnresolved = pagesPending + pagesRetryPending + pagesFailed;
  const completedBatches = state.batches.filter(b => b.status === 'COMPLETED').length;
  const pendingBatches = state.batches
    .filter(b => b.status === 'PENDING' || b.status === 'RETRY_PENDING' || b.status === 'NEEDS_BISECTION')
    .map(b => b.batchIndex);
  const deferredFailedBatches = state.batches
    .filter(b => b.status === 'DEFERRED_FAILED')
    .map(b => b.batchIndex);
  const blockingFailedBatches = state.batches
    .filter(b => b.status === 'FAILED')
    .map(b => b.batchIndex);
  const failedBatches = [...blockingFailedBatches, ...deferredFailedBatches];

  const isComplete =
    state.totalPages > 0 &&
    state.batches.length > 0 &&
    unprocessedPages.length === 0 &&
    failedOrUnreadablePages.length === 0 &&
    pendingBatches.length === 0 &&
    failedBatches.length === 0 &&
    completedBatches === state.batches.length;

  const rawPct =
    state.totalPages > 0
      ? Math.round((pagesExtractedSuccessfully / state.totalPages) * 10000) / 100
      : 0;
  const extractionCompletionPercent =
    pagesExtractedSuccessfully < state.totalPages ? Math.min(99.99, rawPct) : rawPct;

  const allFailuresTerminal =
    failedOrUnreadablePages.length > 0 &&
    failedOrUnreadablePages.every(
      p =>
        state.pageDispositions[p] === 'FAILED_UNREADABLE' ||
        state.pageStates?.[p]?.status === 'FAILED_UNREADABLE'
    );

  const canProceedWithPartialAssessment =
    !isComplete &&
    state.totalPages > 0 &&
    pagesPending === 0 &&
    pagesRetryPending === 0 &&
    pendingBatches.length === 0 &&
    blockingFailedBatches.length === 0 &&
    pagesExtractedSuccessfully > 0 &&
    (allFailuresTerminal || (deferredFailedBatches.length > 0 && failedOrUnreadablePages.length > 0));

  const extractionStatus: 'COMPLETE' | 'COMPLETED_WITH_ERRORS' | 'IN_PROGRESS' | 'NO_USABLE_PAGES' =
    isComplete
      ? 'COMPLETE'
      : pagesPending === 0 && pagesRetryPending === 0 && pendingBatches.length === 0
        ? pagesExtractedSuccessfully > 0
          ? 'COMPLETED_WITH_ERRORS'
          : 'NO_USABLE_PAGES'
        : 'IN_PROGRESS';

  let reason = `All ${state.totalPages} pages across ${state.batches.length} batch(es) completed with zero failures.`;
  if (!isComplete) {
    const parts: string[] = [];
    if (unprocessedPages.length > 0) parts.push(`${unprocessedPages.length} unprocessed page(s)`);
    if (failedOrUnreadablePages.length > 0) parts.push(`${failedOrUnreadablePages.length} failed/unreadable page(s)`);
    if (pendingBatches.length > 0) parts.push(`${pendingBatches.length} pending batch(es)`);
    if (blockingFailedBatches.length > 0) parts.push(`${blockingFailedBatches.length} failed batch(es)`);
    if (deferredFailedBatches.length > 0) parts.push(`${deferredFailedBatches.length} deferred batch(es)`);
    reason = canProceedWithPartialAssessment
      ? `COMPLETED WITH ERRORS (${extractionCompletionPercent}%): ${pagesExtractedSuccessfully}/${state.totalPages} pages extracted; ${failedOrUnreadablePages.length} page(s) permanently unreadable [${failedOrUnreadablePages.join(', ')}].`
      : `INCOMPLETE EXTRACTION: ${parts.join(', ')} remaining.`;
  }

  return {
    isComplete,
    verdictStatus: isComplete ? 'READY_FOR_EVALUATION' : 'INCOMPLETE_EXTRACTION',
    totalPages: state.totalPages,
    terminalPagesCount: pagesExtractedSuccessfully,
    pagesExtractedSuccessfully,
    pagesPending,
    pagesRetryPending,
    pagesFailed,
    pagesUnresolved,
    pagesTotal: state.totalPages,
    unprocessedPages,
    failedOrUnreadablePages,
    permanentlyUnreadablePages,
    extractionCompletionPercent,
    canProceedWithPartialAssessment,
    extractionStatus,
    totalBatches: state.batches.length,
    completedBatches,
    pendingBatches,
    failedBatches,
    deferredFailedBatches,
    blockingFailedBatches,
    reason
  };
}

/**
 * Escalates a TEXT_ONLY_SEMANTIC batch to VISION_MULTIMODAL durably without discarding
 * completed batches or duplicating extracted clauses.
 */
export function escalateBatchToVisionInCheckpoint(
  state: ExtractionCheckpointState,
  batchIndex: number,
  reason: string
): ExtractionCheckpointState {
  const target = state.batches.find(b => b.batchIndex === batchIndex);
  if (!target) {
    throw new Error(`[CHECKPOINT] Unknown batchIndex ${batchIndex}`);
  }
  if (target.status === 'COMPLETED') {
    return state;
  }

  const nextDispositions: Record<number, PageDisposition> = { ...state.pageDispositions };
  for (const pg of target.pageNumbers) {
    if (
      nextDispositions[pg] === 'PENDING' ||
      nextDispositions[pg] === 'PROCESSING' ||
      nextDispositions[pg] === 'FAILED'
    ) {
      nextDispositions[pg] = 'PROCESSING_RETRY';
    }
  }

  const escalatedSet = new Set<number>(state.escalatedToVisionPages || []);
  for (const pg of target.pageNumbers) escalatedSet.add(pg);

  const nextBatches = state.batches.map(b =>
    b.batchIndex === batchIndex
      ? {
          ...b,
          batchMode: 'VISION_MULTIMODAL' as const,
          escalatedFromText: true,
          escalationReason: reason,
          status: 'RETRY_PENDING' as CheckpointBatchStatus,
          lastError: reason,
        }
      : b
  );

  return {
    ...state,
    escalatedToVisionPages: Array.from(escalatedSet).sort((a, b) => a - b),
    textBatchCount: nextBatches.filter(b => b.batchMode === 'TEXT_ONLY_SEMANTIC').length,
    visionBatchCount: nextBatches.filter(b => (b.batchMode ?? 'VISION_MULTIMODAL') === 'VISION_MULTIMODAL').length,
    pageDispositions: nextDispositions,
    batches: nextBatches,
    updatedAt: new Date().toISOString(),
  };
}

/**
 * Initializes a versioned hybrid checkpoint state directly from a D4.4.45 PdfIntelligenceAnalysisResult.
 * Low-relevance pages outside the Gemini queue are recorded in `locallyAccountedLowRelevancePages`
 * with disposition `REVIEWED_NO_CRITERIA`, while all queued Gemini pages (including CONTEXT_REQUIRED,
 * VISUAL_REVIEW_REQUIRED, and UNREADABLE) begin strictly as `PENDING` until extracted & validated.
 */
export function createHybridCheckpointStateFromIntelligencePlan(params: {
  jobId: string;
  filename: string;
  analysis: PdfIntelligenceAnalysisResult;
}): ExtractionCheckpointState {
  const now = new Date().toISOString();
  const { analysis } = params;
  const lowRelSet = new Set<number>(
    analysis.ledger
      .filter(r => r.ledgerStatus === 'LOW_RELEVANCE_REVIEWED')
      .map(r => r.pageNumber)
  );
  const humanReviewPages = analysis.ledger
    .filter(r => r.reviewDisposition === 'HUMAN_REVIEW_REQUIRED')
    .map(r => r.pageNumber)
    .sort((a, b) => a - b);

  const pageDispositions: Record<number, PageDisposition> = {};
  for (let p = 1; p <= analysis.totalPages; p++) {
    pageDispositions[p] = lowRelSet.has(p) ? 'REVIEWED_NO_CRITERIA' : 'PENDING';
  }

  const batches: CheckpointBatchRecord[] = analysis.extractionPlan.batches.map(b => ({
    batchIndex: b.batchIndex,
    pageNumbers: [...b.pageNumbers],
    startPage: b.startPage,
    endPage: b.endPage,
    overlapPages: [...b.overlapPages],
    priority:
      b.priority === 'P1_CORRIGENDUM_AND_CRITICAL'
        ? 'CRITICAL'
        : b.priority === 'P3_CONTEXT_AND_REVIEW'
          ? 'UNCERTAIN'
          : 'STANDARD',
    status: 'PENDING',
    attemptCount: 0,
    modelUsed: null,
    extractionMethod: null,
    batchMode: b.mode,
    linkedCorrigendaPages: [...b.linkedCorrigendaPages],
    escalatedFromText: false,
    escalationReason: null,
    batchReason: b.batchReason,
    completedAt: null,
    lastError: null,
    clausesCount: 0,
    tablesCount: 0,
  }));

  return {
    jobId: params.jobId,
    documentSha256: analysis.documentSha256,
    filename: params.filename,
    totalPages: analysis.totalPages,
    intelligencePlanVersion: analysis.analysisVersion,
    locallyAccountedLowRelevancePages: Array.from(lowRelSet).sort((a, b) => a - b),
    humanReviewRequiredPages: humanReviewPages,
    escalatedToVisionPages: [],
    textBatchCount: batches.filter(b => b.batchMode === 'TEXT_ONLY_SEMANTIC').length,
    visionBatchCount: batches.filter(b => b.batchMode === 'VISION_MULTIMODAL').length,
    pageDispositions,
    batches,
    extractedClauses: [],
    extractedTables: [],
    extractedAnchors: [],
    ocrFallbackPages: [],
    totalPromptTokens: 0,
    totalOutputTokens: 0,
    totalThinkingTokens: 0,
    createdAt: now,
    updatedAt: now,
  };
}
