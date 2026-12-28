/**
 * Genuine Event-Driven Tender PDF Processing Progress Tracker (Phase D3M.1)
 *
 * Guarantees:
 *  1. Zero fake timers — progress reflects only real pipeline events and completed pages/batches.
 *  2. Deduplicated unique page accounting (`Set<number>`) so retries, bisection, overlaps,
 *     and checkpoint resumes NEVER double-count pages.
 *  3. Strict separation of Document Reading % (`pagesProcessed / totalPages`) from
 *     Overall Eligibility Assessment % (100% PDF pages read != 100% verification complete).
 *  4. Never reports 100% overall completion when extraction or verification is incomplete,
 *     paused, or failed.
 */

import type { ExtractionCheckpointState } from './extractionCheckpoint';

export type ProcessingStageKey =
  | 'PDF_UPLOADED'
  | 'PDF_VALIDATION_AND_COUNTING'
  | 'PAGE_PREPARATION_AND_BATCHING'
  | 'GEMINI_VISION_READING'
  | 'TABLE_RECONSTRUCTION'
  | 'CRITERIA_EXTRACTION'
  | 'COMPANY_EVIDENCE_RETRIEVAL'
  | 'AI_ELIGIBILITY_VERIFICATION'
  | 'FINAL_REPORT_GENERATION';

export type ProcessingStageStatus = 'PENDING' | 'RUNNING' | 'COMPLETED' | 'FAILED' | 'PAUSED';

export type OverallProcessingStatus =
  | 'RUNNING'
  | 'COMPLETED'
  | 'COMPLETED_WITH_ERRORS'
  | 'PAUSED'
  | 'FAILED'
  | 'INCOMPLETE';

export interface ProcessingStageState {
  key: ProcessingStageKey;
  order: number;
  label: string;
  status: ProcessingStageStatus;
  detail: string | null;
  startedAt: string | null;
  completedAt: string | null;
}

/**
 * Explicit separation of the three coverage dimensions (Phase GA-Infra-09):
 *  - Document Reading Coverage: pages processed & classified vs total pages
 *  - Qualification Extraction Coverage: qualification sections/tables extracted & classified
 *  - Eligibility Evidence Verification Coverage: qualification criteria evaluated vs CANNOT CHECK
 */
export interface CoverageDimensionsSnapshot {
  documentReading: {
    pagesProcessed: number;
    totalPages: number;
    pagesPending?: number;
    pagesFailedOrUnreadable?: number;
    percent: number;
    isComplete: boolean;
  };
  qualificationExtraction: {
    resolvedUnits?: number;
    totalUnits?: number;
    percent?: number;
    isComplete: boolean;
    extractedClausesCount: number;
    unreliableQualificationTablesCount: number;
    excludedBidderProformaCount: number;
    unresolvedConflictsCount: number;
  };
  evidenceVerification: {
    totalQualificationCriteria: number;
    evaluatedCount: number;
    passCount: number;
    failCount: number;
    cannotCheckCount: number;
    percentEvaluated: number;
  };
}

export interface TenderProcessingProgressSnapshot {
  filename: string;
  overallStatus: OverallProcessingStatus;
  currentStage: ProcessingStageKey;
  currentStageLabel: string;
  totalPages: number;
  pagesProcessed: number;
  pagesPending: number;
  /** Unambiguous page accounting fields (Phase D4.4.39 / D4.4.63): failed pages NEVER count as successfully extracted. */
  pagesExtractedSuccessfully?: number;
  /** Pages locally reviewed with terminal disposition `REVIEWED_NO_CRITERIA` (distinct from Gemini-extracted pages). */
  pagesLocallyReviewed?: number;
  pagesRetryPending?: number;
  pagesFailed?: number;
  pagesPermanentlyUnreadable?: number;
  failedPageNumbers?: number[];
  failedPageDetails?: Array<{
    pageNumber: number;
    status: string;
    attempts: number;
    maxAttempts: number;
    errorCategory?: string | null;
    failureReason?: string | null;
  }>;
  extractionStatus?: 'COMPLETE' | 'COMPLETED_WITH_ERRORS' | 'IN_PROGRESS' | 'NO_USABLE_PAGES';
  assessmentStatusLabel?: string;
  pagesUnresolved?: number;
  pagesTotal?: number;
  /** Document reading completion percentage derived strictly from unique pages processed / total pages. */
  documentReadingPercent: number;
  /** End-to-end eligibility assessment percentage across all 9 pipeline stages (never 100% if incomplete/failed/paused). */
  overallAssessmentPercent: number;
  /** Alias for UI convenience (= documentReadingPercent while reading, overallAssessmentPercent across full lifecycle). */
  processingPercent: number;
  totalBatches: number;
  completedBatches: number;
  failedBatches: number;
  retryCount: number;
  resumedFromCheckpoint: boolean;
  currentBatchIndex: number | null;
  currentPageRange: string | null;
  statusMessage: string;
  errorMessage: string | null;
  unresolvedConflictsCount?: number;
  coverageDimensions?: CoverageDimensionsSnapshot;
  stages: ProcessingStageState[];
  updatedAt: string;
}

export type ProcessingProgressListener = (snapshot: TenderProcessingProgressSnapshot) => void;

export const PROCESSING_STAGE_DEFINITIONS: ReadonlyArray<{
  key: ProcessingStageKey;
  order: number;
  label: string;
  weight: number;
}> = [
    { key: 'PDF_UPLOADED', order: 1, label: 'PDF uploaded', weight: 4 },
    { key: 'PDF_VALIDATION_AND_COUNTING', order: 2, label: 'PDF validation and page counting', weight: 6 },
    { key: 'PAGE_PREPARATION_AND_BATCHING', order: 3, label: 'Page preparation and batching', weight: 6 },
    { key: 'GEMINI_VISION_READING', order: 4, label: 'Gemini Vision document reading', weight: 44 },
    { key: 'TABLE_RECONSTRUCTION', order: 5, label: 'Table reconstruction', weight: 8 },
    { key: 'CRITERIA_EXTRACTION', order: 6, label: 'Tender criteria extraction', weight: 8 },
    { key: 'COMPANY_EVIDENCE_RETRIEVAL', order: 7, label: 'Company evidence retrieval', weight: 8 },
    { key: 'AI_ELIGIBILITY_VERIFICATION', order: 8, label: 'AI eligibility verification', weight: 10 },
    { key: 'FINAL_REPORT_GENERATION', order: 9, label: 'Final report generation', weight: 6 },
  ];

export function formatPageRangeLabel(pageNumbers: number[]): string | null {
  const unique = Array.from(
    new Set(pageNumbers.filter((p) => Number.isInteger(p) && p > 0))
  ).sort((a, b) => a - b);
  if (unique.length === 0) return null;
  if (unique.length === 1) return `Page ${unique[0]}`;
  const isContiguous = unique.every((p, idx) => idx === 0 || p === unique[idx - 1] + 1);
  if (isContiguous) {
    return `Pages ${unique[0]}–${unique[unique.length - 1]}`;
  }
  return `Pages ${unique[0]}–${unique[unique.length - 1]} (${unique.length} pp.)`;
}

export class ProcessingProgressTracker {
  private readonly filename: string;
  private totalPages = 0;
  private readonly completedPages = new Set<number>();
  private readonly locallyReviewedPages = new Set<number>();
  private readonly failedPages = new Set<number>();
  private readonly retryPendingPages = new Set<number>();
  private totalBatches = 0;
  private readonly completedBatchIndices = new Set<number>();
  private readonly failedBatchIndices = new Set<number>();
  private retryCount = 0;
  private resumedFromCheckpoint = false;
  private currentBatchIndex: number | null = null;
  private currentPageRange: string | null = null;
  private overallStatus: OverallProcessingStatus = 'RUNNING';
  private currentStage: ProcessingStageKey = 'PDF_UPLOADED';
  private statusMessage = 'PDF received by Check Eligibility pipeline.';
  private errorMessage: string | null = null;
  private unresolvedConflictsCount = 0;
  private coverageDimensions?: CoverageDimensionsSnapshot;
  private readonly stages: Map<ProcessingStageKey, ProcessingStageState> = new Map();
  private readonly listeners: ProcessingProgressListener[] = [];

  constructor(filename: string, onProgress?: ProcessingProgressListener) {
    this.filename = filename || 'uploaded_tender.pdf';
    const now = new Date().toISOString();
    for (const def of PROCESSING_STAGE_DEFINITIONS) {
      this.stages.set(def.key, {
        key: def.key,
        order: def.order,
        label: def.label,
        status: def.key === 'PDF_UPLOADED' ? 'COMPLETED' : 'PENDING',
        detail: def.key === 'PDF_UPLOADED' ? `Uploaded ${this.filename}` : null,
        startedAt: def.key === 'PDF_UPLOADED' ? now : null,
        completedAt: def.key === 'PDF_UPLOADED' ? now : null,
      });
    }
    if (onProgress) {
      this.listeners.push(onProgress);
    }
    this.emit();
  }

  public subscribe(listener: ProcessingProgressListener): void {
    this.listeners.push(listener);
  }

  public startStage(stage: ProcessingStageKey, detail?: string): TenderProcessingProgressSnapshot {
    const now = new Date().toISOString();
    const st = this.stages.get(stage);
    if (st) {
      st.status = 'RUNNING';
      if (!st.startedAt) st.startedAt = now;
      if (detail) st.detail = detail;
    }
    this.currentStage = stage;
    this.overallStatus = 'RUNNING';
    this.statusMessage = detail || st?.label || stage;
    return this.emit();
  }

  public completeStage(stage: ProcessingStageKey, detail?: string): TenderProcessingProgressSnapshot {
    const now = new Date().toISOString();
    const st = this.stages.get(stage);
    if (st) {
      if (!st.startedAt) st.startedAt = now;
      st.status = 'COMPLETED';
      st.completedAt = now;
      if (detail) st.detail = detail;
    }
    if (detail) {
      this.statusMessage = detail;
    }
    return this.emit();
  }

  public setDocumentTotals(totalPages: number, totalBatches?: number): TenderProcessingProgressSnapshot {
    this.totalPages = Math.max(0, Math.trunc(totalPages));
    if (typeof totalBatches === 'number' && totalBatches >= 0) {
      this.totalBatches = Math.trunc(totalBatches);
    }
    return this.emit();
  }

  public setTotalBatches(totalBatches: number): TenderProcessingProgressSnapshot {
    this.totalBatches = Math.max(this.completedBatchIndices.size, Math.trunc(totalBatches));
    return this.emit();
  }

  /**
   * Restores already-completed pages/batches from an existing extraction checkpoint
   * without double-counting any page.
   */
  public hydrateFromCheckpoint(state: ExtractionCheckpointState): TenderProcessingProgressSnapshot {
    if (state.totalPages > 0) {
      this.totalPages = state.totalPages;
    }
    this.totalBatches = state.batches.length;
    let restoredBatchCount = 0;
    for (const batch of state.batches) {
      if (batch.status === 'COMPLETED') {
        restoredBatchCount++;
        this.completedBatchIndices.add(batch.batchIndex);
        this.failedBatchIndices.delete(batch.batchIndex);
        for (const p of batch.pageNumbers) {
          if (p >= 1 && (this.totalPages === 0 || p <= this.totalPages)) {
            this.completedPages.add(p);
            this.failedPages.delete(p);
            this.retryPendingPages.delete(p);
          }
        }
      } else if (batch.status === 'FAILED' || batch.status === 'DEFERRED_FAILED') {
        this.failedBatchIndices.add(batch.batchIndex);
        for (const p of batch.pageNumbers) {
          if (p >= 1 && (this.totalPages === 0 || p <= this.totalPages) && !this.completedPages.has(p)) {
            this.failedPages.add(p);
            this.retryPendingPages.delete(p);
          }
        }
      } else if (batch.status === 'RETRY_PENDING') {
        for (const p of batch.pageNumbers) {
          if (p >= 1 && (this.totalPages === 0 || p <= this.totalPages) && !this.completedPages.has(p)) {
            this.retryPendingPages.add(p);
          }
        }
      }
    }

    // D4.4.63: Account for valid terminal locally-reviewed page dispositions (`REVIEWED_NO_CRITERIA`)
    // that were not placed into Gemini batches, without double-counting or masking FAILED/UNREADABLE/PENDING pages.
    if (state.pageDispositions && this.totalPages > 0) {
      for (let p = 1; p <= this.totalPages; p++) {
        const disp = state.pageDispositions[p];
        if (disp === 'FAILED' || disp === 'UNREADABLE') {
          this.completedPages.delete(p);
          this.locallyReviewedPages.delete(p);
          this.retryPendingPages.delete(p);
          this.failedPages.add(p);
        } else if (
          disp === 'REVIEWED_NO_CRITERIA' &&
          !this.failedPages.has(p) &&
          !this.retryPendingPages.has(p)
        ) {
          if (!this.completedPages.has(p)) {
            this.locallyReviewedPages.add(p);
            this.completedPages.add(p);
          }
        }
      }
    }

    if (restoredBatchCount > 0 || this.locallyReviewedPages.size > 0) {
      this.resumedFromCheckpoint = true;
      const localSuffix =
        this.locallyReviewedPages.size > 0
          ? ` (${this.locallyReviewedPages.size} locally reviewed with no criteria)`
          : '';
      this.statusMessage = `Resumed from saved checkpoint (${this.completedPages.size}/${this.totalPages} pages accounted${localSuffix}).`;
    }
    return this.emit();
  }

  public startBatch(batchIndex: number, pageNumbers: number[], detail?: string): TenderProcessingProgressSnapshot {
    this.currentStage = 'GEMINI_VISION_READING';
    this.currentBatchIndex = batchIndex;
    this.currentPageRange = formatPageRangeLabel(pageNumbers);
    const st = this.stages.get('GEMINI_VISION_READING');
    if (st) {
      st.status = 'RUNNING';
      if (!st.startedAt) st.startedAt = new Date().toISOString();
      st.detail =
        detail ||
        `Processing batch ${batchIndex + 1}${this.totalBatches > 0 ? ` of ${this.totalBatches}` : ''} (${this.currentPageRange || 'pages'})`;
    }
    this.statusMessage = st?.detail || 'Gemini Vision document reading in progress';
    return this.emit();
  }

  /**
   * Records retry or MAX_TOKENS bisection without double-counting any pages.
   */
  public recordBatchRetry(batchIndex: number, pageNumbers: number[], reason: string): TenderProcessingProgressSnapshot {
    this.retryCount++;
    this.currentBatchIndex = batchIndex;
    this.currentPageRange = formatPageRangeLabel(pageNumbers);
    const st = this.stages.get('GEMINI_VISION_READING');
    if (st) {
      st.status = 'RUNNING';
      st.detail = `Retrying/bisecting batch ${batchIndex + 1} (${this.currentPageRange || 'pages'}): ${reason}`;
    }
    this.statusMessage = st?.detail || reason;
    return this.emit();
  }

  /**
   * Records completed pages for a finished batch using Set deduplication.
   */
  public recordBatchComplete(
    batchIndex: number,
    pageNumbers: number[],
    detail?: string
  ): TenderProcessingProgressSnapshot {
    this.completedBatchIndices.add(batchIndex);
    this.failedBatchIndices.delete(batchIndex);
    for (const p of pageNumbers) {
      if (Number.isInteger(p) && p >= 1 && (this.totalPages === 0 || p <= this.totalPages)) {
        this.completedPages.add(p);
        this.failedPages.delete(p);
        this.retryPendingPages.delete(p);
      }
    }
    this.currentBatchIndex = batchIndex;
    this.currentPageRange = formatPageRangeLabel(pageNumbers);
    const st = this.stages.get('GEMINI_VISION_READING');
    if (st) {
      st.detail =
        detail ||
        `Completed ${this.completedPages.size} of ${this.totalPages} pages (${this.currentPageRange || `batch ${batchIndex + 1}`})`;
    }
    this.statusMessage = st?.detail || this.statusMessage;
    return this.emit();
  }

  public recordBatchFailure(
    batchIndex: number,
    pageNumbers: number[],
    reason: string,
    mode: 'FAILED' | 'PAUSED' = 'FAILED'
  ): TenderProcessingProgressSnapshot {
    this.failedBatchIndices.add(batchIndex);
    for (const p of pageNumbers) {
      if (Number.isInteger(p) && p >= 1 && (this.totalPages === 0 || p <= this.totalPages) && !this.completedPages.has(p)) {
        if (mode === 'PAUSED') {
          this.retryPendingPages.add(p);
        } else {
          this.failedPages.add(p);
          this.retryPendingPages.delete(p);
        }
      }
    }
    this.currentBatchIndex = batchIndex;
    this.currentPageRange = formatPageRangeLabel(pageNumbers);
    this.overallStatus = mode;
    this.errorMessage = reason;
    const st = this.stages.get('GEMINI_VISION_READING');
    if (st) {
      st.status = mode;
      st.detail = reason;
    }
    this.statusMessage = reason;
    return this.emit();
  }

  public failStage(
    stage: ProcessingStageKey,
    reason: string,
    mode: 'FAILED' | 'PAUSED' = 'FAILED'
  ): TenderProcessingProgressSnapshot {
    const st = this.stages.get(stage);
    if (st) {
      st.status = mode;
      st.detail = reason;
    }
    this.currentStage = stage;
    this.overallStatus = mode;
    this.errorMessage = reason;
    this.statusMessage = reason;
    return this.emit();
  }

  /**
   * Finalizes processing state. Strictly forbids reporting 100% overall completion if
   * extraction or verification is incomplete, any page remains pending, or any batch failed.
   */
  public finalize(options: {
    extractionComplete: boolean;
    verificationComplete: boolean;
    reason?: string;
    unresolvedConflictsCount?: number;
    coverageDimensions?: CoverageDimensionsSnapshot;
  }): TenderProcessingProgressSnapshot {
    this.unresolvedConflictsCount = Math.max(0, Math.trunc(options.unresolvedConflictsCount ?? 0));
    if (options.coverageDimensions) {
      this.coverageDimensions = options.coverageDimensions;
    }
    const pagesPending = Math.max(0, this.totalPages - this.completedPages.size);
    const hasIncompleteWork =
      this.totalPages <= 0 ||
      !options.extractionComplete ||
      !options.verificationComplete ||
      pagesPending > 0 ||
      this.failedBatchIndices.size > 0;

    if (this.overallStatus === 'FAILED' || this.overallStatus === 'PAUSED') {
      return this.emit();
    }

    if (hasIncompleteWork) {
      this.overallStatus = 'INCOMPLETE';
      const isConflictOnlyBlock =
        this.totalPages > 0 &&
        pagesPending === 0 &&
        this.failedBatchIndices.size === 0 &&
        options.extractionComplete &&
        !options.verificationComplete &&
        this.unresolvedConflictsCount > 0;
      const st = this.stages.get('FINAL_REPORT_GENERATION');
      if (st) {
        st.status = 'COMPLETED';
        st.completedAt = new Date().toISOString();
        st.detail = isConflictOnlyBlock
          ? options.reason ||
            `All ${this.completedPages.size}/${this.totalPages} pages read; ${this.unresolvedConflictsCount} unresolved tender conflict(s) require human review.`
          : options.reason ||
            `Report generated with incomplete extraction (${this.completedPages.size}/${this.totalPages} pages processed, ${pagesPending} pending).`;
      }
      this.currentStage = 'FINAL_REPORT_GENERATION';
      this.statusMessage = isConflictOnlyBlock
        ? `Document reading complete (${this.completedPages.size}/${this.totalPages} pages); ${this.unresolvedConflictsCount} unresolved tender conflict(s) require human review.`
        : options.reason ||
          `Processing finished with incomplete coverage (${this.completedPages.size}/${this.totalPages} pages processed).`;
      if (isConflictOnlyBlock) {
        this.errorMessage = options.reason || this.statusMessage;
      }
      return this.emit();
    }

    const st = this.stages.get('FINAL_REPORT_GENERATION');
    if (st) {
      const now = new Date().toISOString();
      if (!st.startedAt) st.startedAt = now;
      st.status = 'COMPLETED';
      st.completedAt = now;
      st.detail =
        options.reason ||
        `All ${this.totalPages}/${this.totalPages} pages processed and eligibility verification completed.`;
    }
    this.currentStage = 'FINAL_REPORT_GENERATION';
    this.overallStatus = 'COMPLETED';
    this.statusMessage =
      options.reason ||
      `Completed full tender reading (${this.totalPages}/${this.totalPages} pages) and autonomous eligibility verification.`;
    return this.emit();
  }

  public getSnapshot(): TenderProcessingProgressSnapshot {
    const pagesExtractedSuccessfully = this.completedPages.size;
    const pagesFailed = this.failedPages.size;
    const pagesRetryPending = this.retryPendingPages.size;
    const pagesUnresolved = Math.max(0, this.totalPages - pagesExtractedSuccessfully);
    const pagesPending = pagesUnresolved;
    const pagesProcessed = pagesExtractedSuccessfully;
    const documentReadingPercent =
      this.totalPages > 0 ? Math.min(100, Math.round((pagesProcessed / this.totalPages) * 100)) : 0;

    let weightedScore = 0;
    for (const def of PROCESSING_STAGE_DEFINITIONS) {
      const st = this.stages.get(def.key);
      if (!st) continue;
      if (def.key === 'GEMINI_VISION_READING') {
        const pageFraction =
          this.totalPages > 0 ? Math.min(1, pagesProcessed / this.totalPages) : st.status === 'COMPLETED' ? 1 : 0;
        weightedScore += def.weight * pageFraction;
      } else if (st.status === 'COMPLETED') {
        weightedScore += def.weight;
      } else if (st.status === 'RUNNING') {
        weightedScore += def.weight * 0.4;
      }
    }

    let overallAssessmentPercent = Math.round(weightedScore);
    if (
      this.totalPages <= 0 ||
      this.overallStatus !== 'COMPLETED' ||
      pagesPending > 0 ||
      this.failedBatchIndices.size > 0
    ) {
      // Strictly never report 100% unless totalPages > 0 AND full extraction + verification completed cleanly
      overallAssessmentPercent = Math.min(99, overallAssessmentPercent);
    } else {
      overallAssessmentPercent = 100;
    }

    const stageObj = this.stages.get(this.currentStage);
    return {
      filename: this.filename,
      overallStatus: this.overallStatus,
      currentStage: this.currentStage,
      currentStageLabel: stageObj?.label || this.currentStage,
      totalPages: this.totalPages,
      pagesProcessed,
      pagesPending,
      pagesExtractedSuccessfully,
      pagesLocallyReviewed: this.locallyReviewedPages.size,
      pagesRetryPending,
      pagesFailed,
      pagesUnresolved,
      pagesTotal: this.totalPages,
      documentReadingPercent,
      overallAssessmentPercent,
      processingPercent:
        this.currentStage === 'GEMINI_VISION_READING' && this.totalPages > 0
          ? documentReadingPercent
          : overallAssessmentPercent,
      totalBatches: this.totalBatches,
      completedBatches: this.completedBatchIndices.size,
      failedBatches: this.failedBatchIndices.size,
      retryCount: this.retryCount,
      resumedFromCheckpoint: this.resumedFromCheckpoint,
      currentBatchIndex: this.currentBatchIndex,
      currentPageRange: this.currentPageRange,
      statusMessage: this.statusMessage,
      errorMessage: this.errorMessage,
      ...(this.unresolvedConflictsCount > 0 ? { unresolvedConflictsCount: this.unresolvedConflictsCount } : {}),
      ...(this.coverageDimensions ? { coverageDimensions: this.coverageDimensions } : {}),
      stages: PROCESSING_STAGE_DEFINITIONS.map((def) => ({ ...this.stages.get(def.key)! })),
      updatedAt: new Date().toISOString(),
    };
  }

  private emit(): TenderProcessingProgressSnapshot {
    const snap = this.getSnapshot();
    for (const listener of this.listeners) {
      try {
        listener(snap);
      } catch {
        // Never allow a progress observer error to abort pipeline execution
      }
    }
    return snap;
  }
}

/**
 * Browser-safe projection from persisted `GET /api/v1/tender/job-status` payload
 * into the 9-stage `TenderProcessingProgressSnapshot` rendered by `<ProcessingProgressPanel />`.
 * Strictly prevents reporting 100% / COMPLETED until full extraction AND assessment complete.
 */
export function buildProgressSnapshotFromDurableJob(
  job: Record<string, any>
): TenderProcessingProgressSnapshot {
  const filename = String(job?.filename || 'uploaded_document.pdf');
  const totalPages = Math.max(0, Number(job?.pages_total ?? job?.total_pages ?? 0) || 0);
  const pagesExtracted = Math.max(
    0,
    Number(job?.pages_extracted_successfully ?? job?.pages_processed ?? 0) || 0
  );
  const pagesRetryPending = Math.max(0, Number(job?.pages_retry_pending ?? 0) || 0);
  const pagesFailed = Math.max(0, Number(job?.pages_failed ?? 0) || 0);
  const pagesUnresolved = Math.max(
    0,
    Number(job?.pages_unresolved ?? Math.max(0, totalPages - pagesExtracted)) || 0
  );
  const totalBatches = Math.max(0, Number(job?.total_batches ?? 0) || 0);
  const completedBatches = Math.max(0, Number(job?.completed_batches ?? 0) || 0);
  const failedBatches = Math.max(0, Number(job?.failed_batches ?? 0) || 0);
  const wfStatus = String(job?.workflow_status || job?.status || 'QUEUED').toUpperCase();
  const assessmentCompleted = Boolean(job?.assessment_completed);
  const isCompletedWithErrors = wfStatus === 'COMPLETED_WITH_ERRORS';
  const extractionFinalized =
    Boolean(job?.finalized_at) || wfStatus === 'EXTRACTION_COMPLETED' || isCompletedWithErrors;
  const fullyCompleted =
    extractionFinalized &&
    assessmentCompleted &&
    totalPages > 0 &&
    pagesExtracted >= totalPages &&
    pagesUnresolved === 0 &&
    failedBatches === 0;
  const completedWithErrors =
    extractionFinalized &&
    assessmentCompleted &&
    (isCompletedWithErrors || (pagesFailed > 0 && pagesExtracted > 0 && Number(job?.pages_pending ?? 0) === 0));

  const updatedAt = String(job?.updated_at || new Date().toISOString());
  const batchModeLabel =
    job?.current_batch_mode === 'TEXT_ONLY_SEMANTIC'
      ? 'Text-only Gemini Flash-Lite'
      : job?.current_batch_mode === 'VISION_MULTIMODAL'
        ? 'Gemini Vision Multimodal'
        : 'Hybrid Extraction';

  const isPausedStatus =
    wfStatus === 'PAUSED_QUOTA' ||
    wfStatus === 'RETRY_PENDING' ||
    wfStatus === 'PAUSED_RETRY' ||
    wfStatus === 'WAITING_RATE_LIMIT' ||
    wfStatus === 'INCOMPLETE_REVIEW_REQUIRED';
  const isFailedStatus = wfStatus === 'FAILED';

  const overallStatus: OverallProcessingStatus = fullyCompleted
    ? 'COMPLETED'
    : completedWithErrors
      ? 'COMPLETED_WITH_ERRORS'
      : isFailedStatus
        ? 'FAILED'
        : isPausedStatus
          ? wfStatus === 'INCOMPLETE_REVIEW_REQUIRED'
            ? 'INCOMPLETE'
            : 'PAUSED'
          : 'RUNNING';

  const planningReady = totalPages > 0 && totalBatches > 0;
  const readingDone =
    totalPages > 0 &&
    extractionFinalized &&
    (fullyCompleted || completedWithErrors || (pagesExtracted >= totalPages && pagesUnresolved === 0 && failedBatches === 0));

  let currentStage: ProcessingStageKey = 'PDF_UPLOADED';
  if (fullyCompleted || completedWithErrors) {
    currentStage = 'FINAL_REPORT_GENERATION';
  } else if (readingDone) {
    currentStage = 'AI_ELIGIBILITY_VERIFICATION';
  } else if (planningReady || wfStatus === 'RUNNING' || isPausedStatus || isFailedStatus) {
    currentStage = planningReady ? 'GEMINI_VISION_READING' : 'PDF_VALIDATION_AND_COUNTING';
  }

  const stages: ProcessingStageState[] = PROCESSING_STAGE_DEFINITIONS.map((def) => {
    let status: ProcessingStageStatus = 'PENDING';
    let detail: string | null = null;

    if (def.key === 'PDF_UPLOADED') {
      status = 'COMPLETED';
      detail = `${filename} saved to private storage`;
    } else if (def.key === 'PDF_VALIDATION_AND_COUNTING' || def.key === 'PAGE_PREPARATION_AND_BATCHING') {
      if (planningReady) {
        status = 'COMPLETED';
        detail =
          def.key === 'PDF_VALIDATION_AND_COUNTING'
            ? `Validated ${totalPages} page(s)`
            : `Planned ${totalBatches} intelligent batch(es)`;
      } else if (isFailedStatus) {
        status = 'FAILED';
        detail = String(job?.pause_reason || 'Failed during PDF planning');
      } else {
        status = 'RUNNING';
        detail = 'Queued in background worker — inspecting PDF structure...';
      }
    } else if (def.key === 'GEMINI_VISION_READING') {
      if (readingDone) {
        status = 'COMPLETED';
        detail = `Extracted all ${pagesExtracted}/${totalPages} page(s) (${completedBatches}/${totalBatches} batches)`;
      } else if (isFailedStatus) {
        status = 'FAILED';
        detail = String(job?.pause_reason || `Extraction failed (${pagesExtracted}/${totalPages} pages)`);
      } else if (isPausedStatus) {
        status = 'PAUSED';
        detail = String(
          job?.pause_reason ||
            `Paused at ${pagesExtracted}/${totalPages} pages (${completedBatches}/${totalBatches} batches)`
        );
      } else if (planningReady) {
        status = 'RUNNING';
        detail = `${batchModeLabel}: ${pagesExtracted}/${totalPages} pages (${completedBatches}/${totalBatches} batches)`;
      } else {
        status = 'PENDING';
      }
    } else {
      if (fullyCompleted || completedWithErrors) {
        status = 'COMPLETED';
        detail =
          def.key === 'FINAL_REPORT_GENERATION'
            ? completedWithErrors
              ? 'Partial assessment report ready (provisional — manual review recommended for unreadable pages)'
              : 'Final Financial → Technical → Others report ready'
            : 'Completed';
      } else if (readingDone && !isFailedStatus) {
        status = def.key === 'AI_ELIGIBILITY_VERIFICATION' ? 'RUNNING' : 'COMPLETED';
        detail =
          def.key === 'AI_ELIGIBILITY_VERIFICATION'
            ? 'Running deterministic rules & company evidence matching...'
            : 'Completed';
      } else {
        status = 'PENDING';
      }
    }

    return {
      key: def.key,
      order: def.order,
      label: def.label,
      status,
      detail,
      startedAt: status === 'PENDING' ? null : updatedAt,
      completedAt: status === 'COMPLETED' ? updatedAt : null,
    };
  });

  const rawDocPct =
    typeof job?.extraction_completion_percent === 'number'
      ? job.extraction_completion_percent
      : totalPages > 0
        ? Math.round((pagesExtracted / totalPages) * 10000) / 100
        : 0;
  const documentReadingPercent =
    totalPages > 0 && pagesExtracted < totalPages ? Math.min(99.99, rawDocPct) : Math.min(100, rawDocPct);

  let weightedScore = 0;
  for (const def of PROCESSING_STAGE_DEFINITIONS) {
    const st = stages.find((s) => s.key === def.key);
    if (!st) continue;
    if (def.key === 'GEMINI_VISION_READING') {
      const frac = totalPages > 0 ? Math.min(1, pagesExtracted / totalPages) : st.status === 'COMPLETED' ? 1 : 0;
      weightedScore += def.weight * frac;
    } else if (st.status === 'COMPLETED') {
      weightedScore += def.weight;
    } else if (st.status === 'RUNNING') {
      weightedScore += def.weight * 0.4;
    }
  }
  const overallAssessmentPercent = fullyCompleted
    ? 100
    : completedWithErrors
      ? Math.min(99.99, Math.round(weightedScore * 100) / 100)
      : Math.min(99, Math.round(weightedScore));

  const currentStageObj = stages.find((s) => s.key === currentStage);
  const statusMessage = fullyCompleted
    ? `Eligibility assessment complete (${totalPages}/${totalPages} pages verified).`
    : completedWithErrors
      ? `Completed with errors: ${pagesExtracted}/${totalPages} pages (${documentReadingPercent}%) extracted; ${pagesFailed} permanently unreadable. Partial assessment report is ready.`
      : String(
        job?.pause_reason ||
          currentStageObj?.detail ||
          `Background extraction in progress (${pagesExtracted}/${totalPages || '?'} pages)...`
      );

  const pagesStrictlyPending = Math.max(
    0,
    Number(job?.pages_pending ?? Math.max(0, pagesUnresolved - pagesFailed)) + pagesRetryPending
  );
  const failedPageNumbers = Array.isArray(job?.failed_page_numbers) ? job.failed_page_numbers : [];
  const failedPageDetails = Array.isArray(job?.failed_page_details) ? job.failed_page_details : [];

  return {
    filename,
    overallStatus,
    currentStage,
    currentStageLabel: currentStageObj?.label || currentStage,
    totalPages,
    pagesProcessed: pagesExtracted,
    pagesPending: pagesStrictlyPending,
    pagesExtractedSuccessfully: pagesExtracted,
    pagesRetryPending,
    pagesFailed,
    pagesPermanentlyUnreadable: Number(job?.pages_permanently_unreadable ?? pagesFailed),
    failedPageNumbers,
    failedPageDetails,
    extractionStatus: job?.extraction_status,
    assessmentStatusLabel: fullyCompleted
      ? 'Completed'
      : completedWithErrors
        ? 'Completed with partial extraction'
        : readingDone
          ? 'Processing'
          : 'Pending extraction',
    pagesUnresolved,
    pagesTotal: totalPages,
    documentReadingPercent,
    overallAssessmentPercent,
    processingPercent:
      currentStage === 'GEMINI_VISION_READING' && totalPages > 0
        ? documentReadingPercent
        : overallAssessmentPercent,
    totalBatches,
    completedBatches,
    failedBatches,
    retryCount: 0,
    resumedFromCheckpoint: completedBatches > 0,
    currentBatchIndex: completedBatches < totalBatches ? completedBatches : null,
    currentPageRange: null,
    statusMessage,
    errorMessage: isFailedStatus || completedWithErrors ? statusMessage : null,
    stages,
    updatedAt,
  };
}

