/**
 * Unified Vision Eligibility Pipeline Orchestrator (Stage C4)
 *
 * Connects the complete end-to-end extraction & deterministic evaluation stack:
 *   1. Pure-JS `pdf-lib` Page Triage (`triagePdfPages`)
 *   2. Resumable Multi-Batch Vision Extraction + Table Reconstruction (`extractResumableMultiBatchDocument`)
 *   3. Deep Evidence Verification (`verifyCriterionEvidence`)
 *   4. Cross-Page Conflict & Corrigendum Precedence Detection (`detectCrossPageConflicts`)
 *   5. Extraction Completeness Audit (`auditExtractionCompleteness`)
 *   6. Read-Only Verified Company Knowledge Retrieval (`VerifiedCompanyKnowledgeBundle`)
 *   7. Non-Evaluative Historical Reference Hints (`findHistoricalTenderReferences`)
 *   8. Generalized Tender-Specific Deterministic Evaluator (`evaluateGenericTender`)
 *
 * NOTE: Feature-flagged behind `USE_VISION_ELIGIBILITY_PIPELINE === 'true'` (disabled by default).
 */

import type { PageDisposition } from './dbTypes';
import type { EvaluatedCompanyProfileSnapshot } from './eligibilityExcelModel';
import {
  extractStructuredTenderMetadata,
  NOT_FOUND_DISPLAY,
  type ExtractedTenderMetadata,
} from './tenderMetadataExtractor';
import {
  extractFullPdfPageTextMap,
  triagePdfPages,
  type PageTriageRecord,
  type PdfTriageReport,
} from './pdfPageTriage';
import {
  extractResumableMultiBatchDocument,
  normalizeGranularParameterKey,
  recoverMissingStructuredClausesFromPageText,
  type GeminiVisionOptions,
  type ResumableExtractionOptions,
  type ResumableExtractionResult,
  type VisionBatchResult,
} from './geminiVisionClient';
import {
  reconstructTablesFromVision,
  validateTableQuality,
} from './tableReconstructor';
import {
  evaluateCheckpointCoverage,
  type ExtractionCheckpointState,
} from './extractionCheckpoint';
import type { HybridConsolidatedResult } from './hybridExtractionEngine';
import {
  DESIRE_ENERGY_COMPANY_ID,
  resolvePrimaryBidderKnowledgeAdapter,
} from './primaryBidderResolver';
import type {
  DurableJobCheckpointEnvelope,
  ScopedTenderStorageService,
} from './tenderStorageIsolation';
import {
  verifyCriterionEvidence,
  type VerificationResult,
} from './evidenceVerifier';
import {
  detectCrossPageConflicts,
  type ConflictClauseInput,
  type CrossPageConflictReport,
} from './crossPageConflictDetector';
import {
  auditExtractionCompleteness,
  type CompletenessAuditReport,
  type PageAuditItem,
  type SectionAnchorAuditItem,
  type VerifiedClauseSummary,
} from './completenessAuditor';
import {
  defaultCompanyKnowledgeAdapter,
  findHistoricalTenderReferences,
  type CompanyKnowledgeSourceAdapter,
  type CompanyKnowledgeSupplement,
  type HistoricalDatasetsMap,
  type HistoricalReferenceHint,
  type VerifiedCompanyKnowledgeBundle,
} from './verifiedCompanyKnowledge';
import { loadReadOnlyPublicCompaniesAdapter } from './publicCompaniesKnowledgeAdapter';
import {
  buildGenericTenderSpecFromVerifiedExtraction,
  evaluateGenericTender,
  evaluateThreePerspectives,
  toDisplayEvaluationStatus,
  type GenericEvaluatedItem,
  type GenericTenderEvaluationReport,
  type GenericTenderSpec,
  type JvConsortiumConfig,
  type ThreePerspectiveEvaluationBundle,
  type VerifiedEvidenceCriterion,
} from './genericTenderEvaluator';
import type { TableQualitySummary } from './geminiVisionClient';
import {
  ProcessingProgressTracker,
  type ProcessingProgressListener,
  type TenderProcessingProgressSnapshot,
} from './processingProgressTracker';
import {
  verifyEvaluationReportWithAi,
  type StructuredAiCriterionVerification,
} from './aiEvidenceVerifier';

export interface VisionPipelinePageTextInput {
  pageNumber: number;
  text: string;
  isScannedOrImageOnly?: boolean;
}

export interface VisionPipelineStageTelemetry {
  triageTotalPages: number;
  triageSkippedPages: number;
  triageScannedPages: number[];
  extractedClausesCount: number;
  reconstructedTablesCount: number;
  tableQualitySummary?: TableQualitySummary;
  verifiedClausesCount: number;
  needsReviewClausesCount: number;
  visionOnlyClausesCount: number;
  rejectedClausesCount: number;
  corrigendumOverridesCount: number;
  unresolvedConflictsCount: number;
  missingPages: number[];
  unreadablePages: number[];
  failedOrPendingBatches: number[];
  referenceHintsCount: number;
}

export interface VisionPipelineDownstreamDeps {
  detectCrossPageConflicts?: typeof detectCrossPageConflicts;
  verifyCriterionEvidence?: typeof verifyCriterionEvidence;
  auditExtractionCompleteness?: typeof auditExtractionCompleteness;
  findHistoricalTenderReferences?: typeof findHistoricalTenderReferences;
  buildGenericTenderSpecFromVerifiedExtraction?: typeof buildGenericTenderSpecFromVerifiedExtraction;
  evaluateGenericTender?: typeof evaluateGenericTender;
  verifyEvaluationReportWithAi?: typeof verifyEvaluationReportWithAi;
}

export type DeferredTenderEvaluationReport = Omit<GenericTenderEvaluationReport, 'overallVerdict'> & {
  overallVerdict: 'INCOMPLETE_EXTRACTION';
  evaluationDeferred: true;
};

export interface VisionEligibilityPipelineOptions
  extends Omit<ResumableExtractionOptions, 'precomputedTriage'> {
  tenderTitle: string;
  tenderReference?: string;
  filename?: string;
  estimatedCostCr?: number | null;
  escalationMultipliers?: Record<string, number>;
  state?: string;
  department?: string;
  keywords?: string[];
  geminiApiKey?: string;
  pageTexts?: VisionPipelinePageTextInput[];
  precomputedTriage?: PdfTriageReport;
  precomputedExtractionResult?: ResumableExtractionResult;
  leadCompanyId?: string;
  /** Empty / undefined means DESIRE ALONE (no default partner is ever injected). */
  jvPartnerId?: string;
  evaluationDate?: Date | string;
  knowledgeAdapter?: CompanyKnowledgeSourceAdapter;
  companySupplements?: CompanyKnowledgeSupplement;
  partnerSupplements?: CompanyKnowledgeSupplement;
  explicitTenderSpec?: GenericTenderSpec;
  historicalDatasetsOverride?: HistoricalDatasetsMap;
  historicalDataDir?: string;
  disableHistoricalHints?: boolean;
  onProgress?: ProcessingProgressListener;
  enableLiveGeminiSemanticCheck?: boolean;
  /** Optional JV consortium stakes/constitution configuration for Option 3 evaluation. */
  jvConfig?: JvConsortiumConfig;
  /** Optional dependency injection hooks for execution-level verification tests. */
  pipelineDeps?: VisionPipelineDownstreamDeps;
}

export interface VisionEligibilityPipelineResult {
  triage: PdfTriageReport;
  extractionResult: ResumableExtractionResult;
  /** True when extraction coverage was incomplete and downstream Stages 5-9 were skipped at runtime. */
  evaluationDeferred: boolean;
  verificationResults: Array<{
    criterionId: string;
    verification: VerificationResult;
  }>;
  conflictReport: CrossPageConflictReport;
  completenessReport: CompletenessAuditReport;
  leadKnowledge: VerifiedCompanyKnowledgeBundle | null;
  partnerKnowledge: VerifiedCompanyKnowledgeBundle | null;
  referenceHints: HistoricalReferenceHint[];
  tenderSpec: GenericTenderSpec | null;
  tenderMetadata?: ExtractedTenderMetadata | null;
  evaluationReport: GenericTenderEvaluationReport | DeferredTenderEvaluationReport;
  /** Independent evaluations for Option 1 (Desire Alone), Option 2 (Partner Alone), and Option 3 (Desire + Partner JV). */
  perspectives?: ThreePerspectiveEvaluationBundle | null;
  aiVerifications: Record<string, StructuredAiCriterionVerification>;
  aiVerificationGateNotice: string;
  processingProgress: TenderProcessingProgressSnapshot;
  stageTelemetry: VisionPipelineStageTelemetry;
}

/**
 * Fail-closed completeness check for Vision extraction coverage (Phase D4.4.7 / D4.4.9).
 * Returns true ONLY when valid, consistent coverage metadata proves every unique expected page
 * and every batch completed with zero failures or pending work.
 */
export function isExtractionCoverageComplete(
  coverage: VisionEligibilityPipelineResult['extractionResult']['coverage'] | null | undefined,
  expectedTotalPages?: number
): boolean {
  if (!coverage || typeof coverage !== 'object') return false;
  if (expectedTotalPages !== undefined) {
    if (
      typeof expectedTotalPages !== 'number' ||
      !Number.isInteger(expectedTotalPages) ||
      expectedTotalPages <= 0 ||
      coverage.totalPages !== expectedTotalPages
    ) {
      return false;
    }
  }
  return (
    coverage.isComplete === true &&
    coverage.verdictStatus === 'READY_FOR_EVALUATION' &&
    typeof coverage.totalPages === 'number' &&
    Number.isInteger(coverage.totalPages) &&
    coverage.totalPages > 0 &&
    typeof coverage.terminalPagesCount === 'number' &&
    coverage.terminalPagesCount === coverage.totalPages &&
    typeof coverage.totalBatches === 'number' &&
    coverage.totalBatches > 0 &&
    coverage.completedBatches === coverage.totalBatches &&
    Array.isArray(coverage.unprocessedPages) &&
    coverage.unprocessedPages.length === 0 &&
    Array.isArray(coverage.failedOrUnreadablePages) &&
    coverage.failedOrUnreadablePages.length === 0 &&
    Array.isArray(coverage.pendingBatches) &&
    coverage.pendingBatches.length === 0 &&
    Array.isArray(coverage.failedBatches) &&
    coverage.failedBatches.length === 0
  );
}

export async function runVisionEligibilityPipeline(
  pdfBuffer: Buffer,
  options: VisionEligibilityPipelineOptions
): Promise<VisionEligibilityPipelineResult> {
  const tracker = new ProcessingProgressTracker(
    options.filename || options.tenderTitle || 'uploaded_tender.pdf',
    options.onProgress
  );

  // 1. Stage 2: PDF validation and page counting (Pure-JS Page Triage)
  tracker.startStage('PDF_VALIDATION_AND_COUNTING', 'Validating PDF structure and counting pages');
  const triage =
    options.precomputedTriage ??
    (await triagePdfPages(pdfBuffer, { preloadedPdfDoc: options.preloadedPdfDoc }));
  tracker.setDocumentTotals(triage.totalPages, (options.overrideBatchPlan || triage.adaptiveBatches).length);
  tracker.completeStage(
    'PDF_VALIDATION_AND_COUNTING',
    `Validated PDF: ${triage.totalPages} pages (${triage.scannedPageNumbers.length} scanned, ${triage.criticalPageNumbers.length} high-priority)`
  );

  // 2. Stage 3 & 4: Page preparation, batching & Resumable Multi-Batch Vision Extraction
  const plannedBatches = options.overrideBatchPlan || triage.adaptiveBatches;
  tracker.startStage(
    'PAGE_PREPARATION_AND_BATCHING',
    `Prepared ${plannedBatches.length} adaptive page batch(es) across ${triage.totalPages} pages`
  );
  tracker.setTotalBatches(plannedBatches.length);
  tracker.completeStage(
    'PAGE_PREPARATION_AND_BATCHING',
    `Batch plan ready: ${plannedBatches.length} batch(es), 0 pages skipped`
  );

  tracker.startStage('GEMINI_VISION_READING', `Reading ${triage.totalPages} pages with Gemini Vision`);
  const visionOpts: ResumableExtractionOptions = {
    ...(options as GeminiVisionOptions),
    apiKey: options.geminiApiKey || options.apiKey,
    filename: options.filename || options.tenderTitle,
    checkpointStore: options.checkpointStore,
    precomputedTriage: triage,
    denseBatchSize: options.denseBatchSize,
    standardBatchSize: options.standardBatchSize,
    overrideBatchPlan: options.overrideBatchPlan,
    maxBatchesPerInvocation: options.maxBatchesPerInvocation,
    progressTracker: tracker,
  };

  const extractionResult =
    options.precomputedExtractionResult ??
    (await extractResumableMultiBatchDocument(pdfBuffer, visionOpts));
  if (options.precomputedExtractionResult?.checkpointState) {
    tracker.hydrateFromCheckpoint(options.precomputedExtractionResult.checkpointState);
  }

  const extractionIsComplete = isExtractionCoverageComplete(extractionResult?.coverage, triage.totalPages);

  // Phase D4.4.11 + Fault-Tolerant Partial Assessment:
  // Defer Stages 5-9 ONLY when extraction still has pending/retryable/interrupted pages.
  // When all readable pages are extracted and only terminally FAILED_UNREADABLE pages remain
  // (`canProceedWithPartialAssessment === true`), continue Stages 5-9 with explicit partial metadata.
  const canProceedWithPartial = Boolean(extractionResult?.coverage?.canProceedWithPartialAssessment);
  if (!extractionIsComplete && !canProceedWithPartial) {
    const cov = extractionResult?.coverage;
    const unprocessedPages = Array.isArray(cov?.unprocessedPages) ? cov.unprocessedPages : [];
    const failedOrUnreadablePages = Array.isArray(cov?.failedOrUnreadablePages)
      ? cov.failedOrUnreadablePages
      : [];
    const pendingBatches = Array.isArray(cov?.pendingBatches) ? cov.pendingBatches : [];
    const failedBatches = Array.isArray(cov?.failedBatches) ? cov.failedBatches : [];
    const terminalPagesCount =
      typeof cov?.terminalPagesCount === 'number' ? cov.terminalPagesCount : 0;
    const missingOrFailedBatches = [...pendingBatches, ...failedBatches];
    const deferralReason =
      `Document extraction incomplete (${terminalPagesCount}/${triage.totalPages} pages complete; ` +
      `pendingBatches=${pendingBatches.length}, failedBatches=${failedBatches.length}, ` +
      `unprocessedPages=${unprocessedPages.length}, failedPages=${failedOrUnreadablePages.length}). ` +
      'Eligibility assessment stages (5–9) are deferred until full document extraction completes.';

    let processingProgress: TenderProcessingProgressSnapshot;
    if (tracker.getSnapshot().overallStatus === 'RUNNING') {
      const processedCount = tracker.getSnapshot().pagesProcessed;
      const pendingCount = Math.max(0, triage.totalPages - processedCount);
      tracker.failStage(
        'GEMINI_VISION_READING',
        `Document reading incomplete (${processedCount}/${triage.totalPages} pages processed, ${pendingCount} pending). Assessment stages 5–9 deferred until extraction completes.`,
        'PAUSED'
      );
      processingProgress = {
        ...tracker.finalize({ extractionComplete: false, verificationComplete: false }),
        overallStatus: 'INCOMPLETE',
      };
    } else {
      processingProgress = tracker.finalize({
        extractionComplete: false,
        verificationComplete: false,
      });
    }

    const deferredConflictReport: CrossPageConflictReport = {
      hasUnresolvedConflicts: false,
      unresolvedConflicts: [],
      corrigendumOverrides: [],
      preservedAlternatives: [],
      totalParametersChecked: 0,
      auditNotes: [deferralReason],
    };

    const deferredCompletenessReport: CompletenessAuditReport = {
      isComplete: false,
      documentReadingComplete: false,
      qualificationExtractionComplete: false,
      canProduceDefinitiveVerdict: false,
      verdictOverrideReason: deferralReason,
      canonicalVerdictOverride: 'INCOMPLETE EXTRACTION',
      totalPages: triage.totalPages,
      terminalPagesCount,
      unreadablePagesCount: failedOrUnreadablePages.length,
      failedPagesCount: failedOrUnreadablePages.length,
      missingPages: unprocessedPages,
      unreadablePageNumbers: failedOrUnreadablePages,
      failedPageNumbers: failedOrUnreadablePages,
      missingOrFailedBatches,
      isDiscoveryComplete: false,
      categoryStatuses: {
        FINANCIAL: {
          category: 'FINANCIAL',
          status: 'NOT_DETECTED_WITH_INSUFFICIENT_DISCOVERY',
          clauseCount: 0,
          explanation: 'Deferred until full document extraction completes.',
        },
        TECHNICAL: {
          category: 'TECHNICAL',
          status: 'NOT_DETECTED_WITH_INSUFFICIENT_DISCOVERY',
          clauseCount: 0,
          explanation: 'Deferred until full document extraction completes.',
        },
        OTHERS: {
          category: 'OTHERS',
          status: 'NOT_DETECTED_WITH_INSUFFICIENT_DISCOVERY',
          clauseCount: 0,
          explanation: 'Deferred until full document extraction completes.',
        },
      },
      unreviewedQualificationSections: [],
      missingOrUnresolvedCategories: ['FINANCIAL', 'TECHNICAL', 'OTHERS'],
      unreliableQualificationTables: [],
      unresolvedConflicts: [],
      detectedCorrigendaContradictions: [],
      auditNotes: [deferralReason],
    };

    const evalDateIso =
      options.evaluationDate instanceof Date
        ? options.evaluationDate.toISOString().slice(0, 10)
        : typeof options.evaluationDate === 'string' && options.evaluationDate.trim()
          ? options.evaluationDate.trim()
          : new Date().toISOString().slice(0, 10);
    const cleanPartnerIdDeferred = (options.jvPartnerId || '').trim();

    const deferredEvaluationReport: DeferredTenderEvaluationReport = {
      tenderTitle: options.tenderTitle,
      tenderReference: options.tenderReference,
      evaluationDateIso: evalDateIso,
      evaluationMode: cleanPartnerIdDeferred ? 'JOINT_VENTURE' : 'DESIRE_ALONE',
      evaluatedEntities: {
        leadCompanyId: options.leadCompanyId || 'comp-desire-01',
        leadCompanyName: 'Deferred until extraction completes',
        partnerCompanyId: cleanPartnerIdDeferred || null,
        partnerCompanyName: null,
      },
      overallVerdict: 'INCOMPLETE_EXTRACTION',
      evaluationDeferred: true,
      legacyVerdictText: 'INCOMPLETE EXTRACTION',
      corporateQualificationStatus: 'CANNOT_CHECK',
      proposalReadinessStatus: 'CANNOT_CHECK',
      completenessGatePassed: false,
      conflictGatePassed: false,
      jvEvaluation: {
        policyStatus: 'NOT_SPECIFIED',
        partnerRequested: Boolean(cleanPartnerIdDeferred),
        poolingPermitted: false,
        status: 'CANNOT_CHECK',
        reason: 'JV policy evaluation deferred until full document extraction completes.',
      },
      sections: {
        Financial: [],
        Technical: [],
        Others: [],
      },
      alternativeGroupResults: [],
      nonEvaluativeReferenceHints: [],
      auditWarnings: [deferralReason],
      summary: {
        totalCriteria: 0,
        financialCount: 0,
        technicalCount: 0,
        othersCount: 0,
        passCount: 0,
        failCount: 0,
        cannotCheckCount: 0,
        infoCount: 0,
      },
    };

    const deferredStageTelemetry: VisionPipelineStageTelemetry = {
      triageTotalPages: triage.totalPages,
      triageSkippedPages: triage.skippedPagesCount,
      triageScannedPages: triage.scannedPageNumbers,
      extractedClausesCount: extractionResult?.extraction?.all_clauses?.length ?? 0,
      reconstructedTablesCount: extractionResult?.reconstructedTables?.length ?? 0,
      tableQualitySummary: extractionResult?.extraction?.table_quality_summary,
      verifiedClausesCount: 0,
      needsReviewClausesCount: 0,
      visionOnlyClausesCount: 0,
      rejectedClausesCount: 0,
      corrigendumOverridesCount: 0,
      unresolvedConflictsCount: 0,
      missingPages: unprocessedPages,
      unreadablePages: failedOrUnreadablePages,
      failedOrPendingBatches: missingOrFailedBatches,
      referenceHintsCount: 0,
    };

    return {
      triage,
      extractionResult,
      evaluationDeferred: true,
      verificationResults: [],
      conflictReport: deferredConflictReport,
      completenessReport: deferredCompletenessReport,
      leadKnowledge: null,
      partnerKnowledge: null,
      referenceHints: [],
      tenderSpec: null,
      evaluationReport: deferredEvaluationReport,
      aiVerifications: {},
      aiVerificationGateNotice:
        'Eligibility assessment stages (5–9) are deferred until full document extraction completes.',
      processingProgress,
      stageTelemetry: deferredStageTelemetry,
    };
  }

  // Extraction coverage is 100% complete — proceed with downstream Stages 5–9 exactly once.
  const runDetectCrossPageConflicts =
    options.pipelineDeps?.detectCrossPageConflicts ?? detectCrossPageConflicts;
  const runVerifyCriterionEvidence =
    options.pipelineDeps?.verifyCriterionEvidence ?? verifyCriterionEvidence;
  const runAuditExtractionCompleteness =
    options.pipelineDeps?.auditExtractionCompleteness ?? auditExtractionCompleteness;
  const runFindHistoricalTenderReferences =
    options.pipelineDeps?.findHistoricalTenderReferences ?? findHistoricalTenderReferences;
  const runBuildGenericTenderSpec =
    options.pipelineDeps?.buildGenericTenderSpecFromVerifiedExtraction ??
    buildGenericTenderSpecFromVerifiedExtraction;
  const runEvaluateGenericTender =
    options.pipelineDeps?.evaluateGenericTender ?? evaluateGenericTender;
  const runVerifyEvaluationReportWithAi =
    options.pipelineDeps?.verifyEvaluationReportWithAi ?? verifyEvaluationReportWithAi;

  const partialFailedPages = Array.isArray(extractionResult?.coverage?.failedOrUnreadablePages)
    ? extractionResult.coverage.failedOrUnreadablePages
    : [];
  const partialSucceededPages =
    extractionResult?.coverage?.pagesExtractedSuccessfully ??
    extractionResult?.coverage?.terminalPagesCount ??
    triage.totalPages;
  const partialCompletionPct =
    extractionResult?.coverage?.extractionCompletionPercent ??
    (triage.totalPages > 0 ? Math.round((partialSucceededPages / triage.totalPages) * 10000) / 100 : 100);

  tracker.completeStage(
    'GEMINI_VISION_READING',
    canProceedWithPartial
      ? `Completed with errors (${partialSucceededPages}/${triage.totalPages} pages extracted, ${partialCompletionPct}%; ${partialFailedPages.length} permanently unreadable: [${partialFailedPages.join(', ')}])`
      : `Document reading complete (${triage.totalPages}/${triage.totalPages} pages processed)`
  );

  // Stage 5: Table reconstruction status — flag any table spanning an unreadable page
  tracker.startStage('TABLE_RECONSTRUCTION', 'Validating reconstructed multi-page tables & arithmetic checks');
  if (partialFailedPages.length > 0) {
    const failedSet = new Set(partialFailedPages);
    for (const tbl of extractionResult.reconstructedTables || []) {
      const spannedFailed: number[] = [];
      for (let p = tbl.startPage; p <= tbl.endPage; p++) {
        if (failedSet.has(p)) spannedFailed.push(p);
      }
      if (spannedFailed.length > 0) {
        const msg = `Table "${tbl.tableIdentifier}" spans permanently unreadable page(s) [${spannedFailed.join(', ')}]; continuation may be incomplete and requires manual verification.`;
        if (!tbl.qualityReport) {
          tbl.qualityReport = {
            reliabilityStatus: 'NEEDS_REVIEW',
            expectedColumnCount: tbl.expectedColumnCount || 0,
            totalRows: tbl.rows?.length || 0,
            dataRowsCount: (tbl.rows || []).filter(r => !r.isHeaderRow).length,
            expandedGridRows: tbl.rows?.length || 0,
            inconsistentColumnRows: [],
            missingOrShiftedCells: [],
            unreadableCells: [],
            emptyTableOrMissingRows: false,
            requiresHumanReview: true,
            issues: [msg],
          };
        } else {
          tbl.qualityReport.requiresHumanReview = true;
          if (tbl.qualityReport.reliabilityStatus === 'RELIABLE') {
            tbl.qualityReport.reliabilityStatus = 'NEEDS_REVIEW';
          }
          if (!tbl.qualityReport.issues.includes(msg)) {
            tbl.qualityReport.issues.push(msg);
          }
        }
      }
    }
  }
  tracker.completeStage(
    'TABLE_RECONSTRUCTION',
    `Reconstructed ${extractionResult.reconstructedTables.length} table(s) without row truncation`
  );

  // Stage 6: Tender criteria extraction, conflict detection & quote verification
  tracker.startStage('CRITERIA_EXTRACTION', 'Extracting tender criteria, conflicts, and verifying verbatim quotes');

  // Build lookup maps for verification
  const pageTextMap = new Map<number, VisionPipelinePageTextInput>();
  for (const pt of options.pageTexts || []) {
    pageTextMap.set(pt.pageNumber, pt);
  }
  const triagePageMap = new Map(triage.pages.map((p) => [p.pageNumber, p]));

  // Phase D4.4.68 & D4.4.73: Hydrate full-document digital page text whenever precomputedTriage
  // (e.g. from durable hybrid checkpoints) only carried qualification-clause quotes instead of
  // actual Cover Page, Tender Notice, Memorandum, and Bid Capacity page text.
  const combinedRecoveryPageText = new Map<number, string>();
  let metadataPageTextExtractionError: string | null = null;
  if (triage.pageTextMap) {
    for (const [k, v] of Object.entries(triage.pageTextMap)) {
      const pn = Number(k);
      if (Number.isFinite(pn) && typeof v === 'string' && v.trim()) {
        combinedRecoveryPageText.set(pn, v);
      }
    }
  }
  for (const [pn, pt] of pageTextMap.entries()) {
    if (pt.text && pt.text.trim()) {
      combinedRecoveryPageText.set(pn, pt.text);
    }
  }

  const frontPagesPopulatedCount = Array.from({ length: Math.min(15, triage.totalPages || 15) }, (_, i) => i + 1)
    .filter((pn) => (combinedRecoveryPageText.get(pn) || '').trim().length >= 80).length;
  if (
    options.precomputedTriage &&
    (!options.pageTexts || options.pageTexts.length === 0) &&
    frontPagesPopulatedCount < Math.min(3, triage.totalPages || 3) &&
    pdfBuffer &&
    pdfBuffer.length > 0
  ) {
    const hydrated = await extractFullPdfPageTextMap(pdfBuffer, triage.totalPages);
    if (hydrated.error) {
      metadataPageTextExtractionError = hydrated.error;
    }
    if (hydrated.extractedPagesCount > 0) {
      for (const [k, v] of Object.entries(hydrated.pageTextMap)) {
        const pn = Number(k);
        if (!Number.isFinite(pn) || !v || !v.trim()) continue;
        const existing = combinedRecoveryPageText.get(pn) || '';
        if (v.length > existing.length) {
          combinedRecoveryPageText.set(pn, v);
          if (triage.pageTextMap) triage.pageTextMap[pn] = v;
        }
      }
    }
  } else if (
    options.precomputedTriage &&
    combinedRecoveryPageText.size === 0 &&
    (!pdfBuffer || pdfBuffer.length === 0)
  ) {
    metadataPageTextExtractionError =
      'PDF buffer was unavailable during finalization; full-document metadata text could not be extracted.';
  }

  if (combinedRecoveryPageText.size > 0) {
    extractionResult.extraction.all_clauses = recoverMissingStructuredClausesFromPageText(
      combinedRecoveryPageText,
      extractionResult.extraction.all_clauses
    );
  }

  // 3. Cross-Page Conflict Detection across all extracted clauses
  const normalizedClauseParameterKeys = extractionResult.extraction.all_clauses.map((c) =>
    normalizeGranularParameterKey(c)
  );
  const conflictInputs: ConflictClauseInput[] = extractionResult.extraction.all_clauses.map(
    (c, idx) => ({
      id: `CRIT_${String(idx + 1).padStart(2, '0')}`,
      criterionType: c.criterion_type,
      parameterKey: normalizedClauseParameterKeys[idx],
      clauseNumber: c.clause_number,
      sourcePage: c.source_page,
      title: c.summary,
      summary: c.summary,
      verbatimQuote: c.verbatim_quote,
      extractedNumericValue: c.extracted_numeric_value,
      extractedUnit: c.extracted_unit,
      alternativeGroupId: c.alternative_group_id,
      isAddendum: /corrigendum|addendum|amendment/i.test(
        `${c.clause_number || ''} ${c.summary}`
      ),
    })
  );
  const conflictReport = runDetectCrossPageConflicts(conflictInputs);

  const supersededIds = new Set<string>();
  for (const ov of conflictReport.corrigendumOverrides) {
    for (const sup of ov.supersededClauses) {
      if (sup.id) supersededIds.add(sup.id);
    }
  }

  // 4. Deep Evidence Verification per extracted criterion
  const verificationResults: Array<{ criterionId: string; verification: VerificationResult }> = [];
  const verifiedCriteria: VerifiedEvidenceCriterion[] = [];
  const verifiedSummariesForAudit: VerifiedClauseSummary[] = [];

  for (let idx = 0; idx < extractionResult.extraction.all_clauses.length; idx++) {
    const c = extractionResult.extraction.all_clauses[idx];
    const criterionId = `CRIT_${String(idx + 1).padStart(2, '0')}`;
    if (supersededIds.has(criterionId)) {
      continue; // Superseded by authoritative corrigendum clause
    }

    const pt = pageTextMap.get(c.source_page);
    const triageInfo = triagePageMap.get(c.source_page);
    const triageMapText = triage.pageTextMap?.[c.source_page] || '';
    const pageText = pt?.text || triageInfo?.fullPageText || triageMapText || '';
    const hasSelectableDigitalText = pageText.trim().length >= 40;
    // D4.4.54: Never classify a page with selectable digital text (>= 40 chars) as scanned/image-only
    const rawIsScanned = Boolean(
      pt?.isScannedOrImageOnly ??
      (pt && pt.text.trim().length > 0 ? false : triageInfo?.isScannedOrImageOnly ?? false)
    );
    const isScanned = rawIsScanned && !hasSelectableDigitalText;

    const associatedTable = c.table_identifier
      ? extractionResult.reconstructedTables.find(
        (t) => t.tableIdentifier === c.table_identifier
      )
      : extractionResult.reconstructedTables.find(
        (t) => c.source_page >= t.startPage && c.source_page <= t.endPage
      );

    const verification = runVerifyCriterionEvidence(
      {
        criterionType: c.criterion_type,
        clauseNumber: c.clause_number ?? undefined,
        sourcePage: c.source_page,
        verbatimQuote: c.verbatim_quote,
        summary: c.summary,
        materiality: c.materiality,
        parameterKey: normalizedClauseParameterKeys[idx] ?? undefined,
        extractedNumericValue: c.extracted_numeric_value,
        extractedUnit: c.extracted_unit,
        tableIdentifier: c.table_identifier ?? undefined,
        tableCellAddress: c.table_cell_address ?? undefined,
        isScannedPage: isScanned,
        modelConfidence: c.confidence,
      },
      pageText,
      associatedTable,
      { isScannedOrImageOnly: isScanned }
    );

    verificationResults.push({ criterionId, verification });

    const normUnit = verification.verifiedUnit || c.extracted_unit || null;
    let normValCr =
      typeof verification.verifiedNumericValue === 'number'
        ? verification.verifiedNumericValue
        : c.extracted_numeric_value ?? null;
    let effectiveUnit = normUnit;
    if (normUnit === 'INR' && typeof normValCr === 'number') {
      normValCr = Number((normValCr / 1e7).toFixed(4));
      effectiveUnit = 'Cr';
    } else if (normUnit && /lakh|lac/i.test(normUnit) && typeof normValCr === 'number') {
      normValCr = Number((normValCr / 100).toFixed(4));
      effectiveUnit = 'Cr';
    } else if (normUnit && /^cr(?:ore)?s?\.?$/i.test(normUnit.trim())) {
      effectiveUnit = 'Cr';
    }

    verifiedCriteria.push({
      criterionId,
      criterionType: c.criterion_type,
      parameterKey: normalizedClauseParameterKeys[idx] ?? undefined,
      clauseNumber: c.clause_number ?? undefined,
      sourcePage: c.source_page,
      summary: c.summary,
      verbatimQuote: c.verbatim_quote,
      verificationStatus: verification.status,
      isVerified: verification.isVerified,
      extractedNumericValue: c.extracted_numeric_value ?? null,
      extractedUnit: c.extracted_unit ?? null,
      normalizedNumericValue: normValCr,
      normalizedUnit: effectiveUnit,
      alternativeGroupId: c.alternative_group_id ?? null,
    });

    if (verification.isVerified) {
      verifiedSummariesForAudit.push({
        criterionType: c.criterion_type,
        clauseNumber: c.clause_number ?? undefined,
        sourcePage: c.source_page,
        summary: c.summary,
        materiality: c.materiality,
        parameterKey: c.parameter_key ?? undefined,
      });
    }
  }

  // 5. Extraction Completeness Audit
  const pageAudits: PageAuditItem[] = [];
  for (let p = 1; p <= triage.totalPages; p++) {
    const rawDisp: PageDisposition | undefined =
      extractionResult.extraction.page_dispositions?.[p];
    const hasClausesOnPage = extractionResult.extraction.all_clauses.some(
      (c) => c.source_page === p
    );
    const hasTablesOnPage = extractionResult.reconstructedTables.some(
      (t) => p >= t.startPage && p <= t.endPage
    );
    const disposition: PageDisposition =
      rawDisp ?? (hasClausesOnPage ? 'RELEVANT' : 'PENDING');
    pageAudits.push({
      pageNumber: p,
      disposition,
      hasQualificationCriteria: hasClausesOnPage,
      hasTables: hasTablesOnPage,
    });
  }

  const anchorAudits: SectionAnchorAuditItem[] = extractionResult.extraction.all_anchors.map(
    (a) => ({
      anchorType: a.anchor_type,
      anchorName: a.anchor_name,
      pageNumber: a.page_number,
      isReviewed:
        pageAudits.find((p) => p.pageNumber === a.page_number)?.disposition !== 'PENDING',
    })
  );

  const completenessReport = runAuditExtractionCompleteness(
    triage.totalPages,
    pageAudits,
    anchorAudits,
    verifiedSummariesForAudit,
    {
      tables: extractionResult.reconstructedTables,
      conflictReport,
      checkpointCoverage: extractionResult.coverage,
    }
  );
  tracker.completeStage(
    'CRITERIA_EXTRACTION',
    `Extracted ${extractionResult.extraction.all_clauses.length} clause(s); verified ${verificationResults.filter((v) => v.verification.status === 'VERIFIED').length}, conflicts=${conflictReport.unresolvedConflicts.length}`
  );

  // Stage 7: Verified Company Knowledge Retrieval (Desire Alone unless partner explicitly supplied)
  tracker.startStage('COMPANY_EVIDENCE_RETRIEVAL', 'Retrieving verified company credentials, projects, financials & certificates');
  const adapter = options.knowledgeAdapter ?? defaultCompanyKnowledgeAdapter;
  const leadKnowledge = adapter.retrieveVerifiedKnowledge(
    options.leadCompanyId || 'comp-desire-01',
    {
      evaluationDate: options.evaluationDate,
      supplements: options.companySupplements,
    }
  );
  if (!leadKnowledge) {
    tracker.failStage('COMPANY_EVIDENCE_RETRIEVAL', 'Lead company profile could not be resolved.');
    throw new Error(
      `Lead company profile "${options.leadCompanyId || 'comp-desire-01'}" could not be resolved.`
    );
  }

  const cleanPartnerId = (options.jvPartnerId || '').trim();
  const partnerKnowledge = cleanPartnerId
    ? adapter.retrieveVerifiedKnowledge(cleanPartnerId, {
      evaluationDate: options.evaluationDate,
      supplements: options.partnerSupplements,
    })
    : null;

  // Non-Evaluative Historical Reference Hints (never grants PASS)
  const referenceHints = options.disableHistoricalHints
    ? []
    : runFindHistoricalTenderReferences(
      {
        tenderTitle: options.tenderTitle,
        state: options.state,
        department: options.department,
        keywords: options.keywords,
      },
      {
        dataDir: options.historicalDataDir,
        datasetsOverride: options.historicalDatasetsOverride,
        limit: 5,
      }
    ).referenceHints;
  tracker.completeStage(
    'COMPANY_EVIDENCE_RETRIEVAL',
    `Loaded verified evidence for ${leadKnowledge.companyName}${partnerKnowledge ? ` + JV partner ${partnerKnowledge.companyName}` : ''}`
  );

  // Stage 8: Authoritative Rule Evaluation + Autonomous AI Evidence Verification
  tracker.startStage('AI_ELIGIBILITY_VERIFICATION', 'Comparing tender criteria with verified company evidence & applying authoritative rules');
  // GA-Infra-12: Pre-extract structured tender metadata so percentage-of-estimated-cost qualification
  // clauses (e.g. MAAT 50%, Net Worth 25%, Credit Facilities 25%, Similar Work 80%/50%/40%) receive the
  // verified document Estimated Cost even when the caller did not manually supply options.estimatedCostCr.
  const prelimTenderMetadata = extractStructuredTenderMetadata({
    filename: options.filename || options.tenderTitle || '',
    pageTextMap: combinedRecoveryPageText,
    clauses: extractionResult.extraction.all_clauses,
    extractionError: metadataPageTextExtractionError,
    jvPolicySummary: null,
  });
  const derivedEstimatedCostCr =
    options.estimatedCostCr ??
    (typeof prelimTenderMetadata.estimatedProjectCost.extractedValue === 'number' &&
    Number.isFinite(prelimTenderMetadata.estimatedProjectCost.extractedValue) &&
    prelimTenderMetadata.estimatedProjectCost.extractedValue > 0
      ? Number((prelimTenderMetadata.estimatedProjectCost.extractedValue / 1e7).toFixed(4))
      : undefined);
  const resolvedTenderTitleForSpec =
    prelimTenderMetadata.nameOfWork.extractionStatus !== 'NOT_FOUND_IN_DOCUMENT'
      ? prelimTenderMetadata.nameOfWork.displayValue
      : options.tenderTitle;
  const resolvedTenderRefForSpec =
    options.tenderReference ||
    (prelimTenderMetadata.tenderNoticeNumber.extractionStatus !== 'NOT_FOUND_IN_DOCUMENT'
      ? prelimTenderMetadata.tenderNoticeNumber.displayValue
      : undefined);

  const tenderSpec =
    options.explicitTenderSpec ??
    runBuildGenericTenderSpec({
      tenderTitle: resolvedTenderTitleForSpec,
      tenderReference: resolvedTenderRefForSpec,
      estimatedCostCr: derivedEstimatedCostCr,
      escalationMultipliers: options.escalationMultipliers,
      verifiedCriteria,
      completenessReport,
      conflictReport,
    });

  const threePerspectives = evaluateThreePerspectives(tenderSpec, leadKnowledge, {
    partnerKnowledge,
    partnerRequestedId: cleanPartnerId || null,
    partnerRequestedName: partnerKnowledge?.companyName || cleanPartnerId || null,
    jvConfig: options.jvConfig,
    referenceHints,
  });

  const evaluationReport = options.pipelineDeps?.evaluateGenericTender
    ? runEvaluateGenericTender(tenderSpec, leadKnowledge, {
        partnerKnowledge,
        referenceHints,
      })
    : cleanPartnerId
      ? threePerspectives.combined
      : threePerspectives.desire;

  const aiAudit = await runVerifyEvaluationReportWithAi(
    evaluationReport,
    leadKnowledge,
    partnerKnowledge,
    {
      geminiApiKey: options.geminiApiKey || options.apiKey,
      developerApiProjectTier: options.developerApiProjectTier,
      model: options.modelName,
      enableLiveGeminiSemanticCheck: options.enableLiveGeminiSemanticCheck,
      reconstructedTables: extractionResult.reconstructedTables,
      conflictReport,
      extractedClauses: extractionResult.extraction.all_clauses,
    }
  );
  tracker.completeStage(
    'AI_ELIGIBILITY_VERIFICATION',
    aiAudit.liveGeminiUsed
      ? `Verified ${Object.keys(aiAudit.verifications).length} criteria with Gemini (${aiAudit.modelUsed}) + authoritative rules`
      : `Audited ${Object.keys(aiAudit.verifications).length} criteria deterministically against verified company records (0 live Gemini calls)`
  );

  // Preserve non-discarded evidence verification & extraction telemetry warnings
  const addAuditWarning = (msg: string) => {
    if (msg && !evaluationReport.auditWarnings.includes(msg)) {
      evaluationReport.auditWarnings.push(msg);
    }
  };
  for (const vr of verificationResults) {
    if (vr.verification.status === 'VISION_ONLY_NEEDS_REVIEW') {
      addAuditWarning(
        `${vr.criterionId} (p.${vr.verification.sourcePage}): VISION_ONLY_NEEDS_REVIEW — ${vr.verification.reviewReason || 'Scanned image requires human verification.'}`
      );
    } else if (vr.verification.status === 'NEEDS_REVIEW') {
      addAuditWarning(
        `${vr.criterionId} (p.${vr.verification.sourcePage}): NEEDS_REVIEW — ${vr.verification.reviewReason || 'Quote/table verification needs manual check.'}`
      );
    } else if (vr.verification.status === 'REJECTED') {
      addAuditWarning(
        `${vr.criterionId} (p.${vr.verification.sourcePage}): REJECTED — ${vr.verification.rejectionReason || 'Quote/number failed verification.'}`
      );
    }
  }
  if (!extractionResult.coverage.isComplete) {
    addAuditWarning(
      `Checkpoint coverage incomplete: pending=${extractionResult.coverage.pendingBatches.length}, failed=${extractionResult.coverage.failedBatches.length}, unprocessedPages=[${extractionResult.coverage.unprocessedPages.join(', ')}].`
    );
  }

  const stageTelemetry: VisionPipelineStageTelemetry = {
    triageTotalPages: triage.totalPages,
    triageSkippedPages: triage.skippedPagesCount,
    triageScannedPages: triage.scannedPageNumbers,
    extractedClausesCount: extractionResult.extraction.all_clauses.length,
    reconstructedTablesCount: extractionResult.reconstructedTables.length,
    tableQualitySummary: extractionResult.extraction.table_quality_summary,
    verifiedClausesCount: verificationResults.filter((v) => v.verification.status === 'VERIFIED').length,
    needsReviewClausesCount: verificationResults.filter((v) => v.verification.status === 'NEEDS_REVIEW').length,
    visionOnlyClausesCount: verificationResults.filter((v) => v.verification.status === 'VISION_ONLY_NEEDS_REVIEW').length,
    rejectedClausesCount: verificationResults.filter((v) => v.verification.status === 'REJECTED').length,
    corrigendumOverridesCount: conflictReport.corrigendumOverrides.length,
    unresolvedConflictsCount: conflictReport.unresolvedConflicts.length,
    missingPages: completenessReport.missingPages,
    unreadablePages: completenessReport.unreadablePageNumbers,
    failedOrPendingBatches: [
      ...extractionResult.coverage.pendingBatches,
      ...extractionResult.coverage.failedBatches,
    ],
    referenceHintsCount: referenceHints.length,
  };

  tracker.startStage('FINAL_REPORT_GENERATION', 'Assembling dual eligibility evaluation and final report');
  const tenderMetadata = extractStructuredTenderMetadata({
    filename: options.filename || options.tenderTitle || '',
    pageTextMap: combinedRecoveryPageText,
    clauses: extractionResult.extraction.all_clauses,
    extractionError: metadataPageTextExtractionError,
    jvPolicySummary: evaluationReport.jvEvaluation
      ? {
          status: evaluationReport.jvEvaluation.policyStatus,
          reason: evaluationReport.jvEvaluation.reason,
          sourcePage: evaluationReport.jvEvaluation.sourcePage ?? null,
          sourceQuote: evaluationReport.jvEvaluation.sourceQuote ?? null,
        }
      : null,
  });

  const qualItemsForCoverage = [
    ...evaluationReport.sections.Financial,
    ...evaluationReport.sections.Technical,
    ...evaluationReport.sections.Others,
  ].filter((i) => i.readinessDomain === 'CORPORATE_QUALIFICATION');
  const passQualCount = qualItemsForCoverage.filter((i) => i.status === 'PASS').length;
  const failQualCount = qualItemsForCoverage.filter((i) => i.status === 'FAIL').length;
  const cannotCheckQualCount = qualItemsForCoverage.filter((i) => i.status === 'CANNOT_CHECK').length;
  const evaluatedQualCount = passQualCount + failQualCount;
  const totalQualCount = qualItemsForCoverage.length;
  const docReadPages = tracker.getSnapshot().pagesProcessed;
  const docReadPct =
    triage.totalPages > 0 ? Math.min(100, Math.round((docReadPages / triage.totalPages) * 100)) : 0;

  const processingProgress: TenderProcessingProgressSnapshot = tracker.finalize({
    extractionComplete: Boolean(
      (completenessReport.qualificationExtractionComplete ?? completenessReport.isComplete) &&
        extractionIsComplete
    ),
    verificationComplete: Boolean(
      completenessReport.canProduceDefinitiveVerdict && extractionIsComplete
    ),
    reason: completenessReport.verdictOverrideReason,
    unresolvedConflictsCount: conflictReport.unresolvedConflicts.length,
    coverageDimensions: {
      documentReading: {
        pagesProcessed: docReadPages,
        totalPages: triage.totalPages,
        pagesPending: Math.max(0, triage.totalPages - docReadPages),
        pagesFailedOrUnreadable:
          completenessReport.failedPagesCount + completenessReport.unreadablePagesCount,
        percent: docReadPct,
        isComplete: Boolean(
          (completenessReport.documentReadingComplete ?? completenessReport.isDiscoveryComplete) &&
            extractionIsComplete
        ),
      },
      qualificationExtraction: {
        resolvedUnits: completenessReport.qualificationExtractionMetrics?.resolvedUnits,
        totalUnits: completenessReport.qualificationExtractionMetrics?.totalUnits,
        percent: completenessReport.qualificationExtractionMetrics?.percent,
        isComplete: Boolean(
          (completenessReport.qualificationExtractionComplete ?? completenessReport.isComplete) &&
            extractionIsComplete
        ),
        extractedClausesCount: extractionResult.extraction.all_clauses.length,
        unreliableQualificationTablesCount: completenessReport.unreliableQualificationTables.length,
        excludedBidderProformaCount: (completenessReport.bidderProformaForms || []).length,
        unresolvedConflictsCount: conflictReport.unresolvedConflicts.length,
      },
      evidenceVerification: {
        totalQualificationCriteria: totalQualCount,
        evaluatedCount: evaluatedQualCount,
        passCount: passQualCount,
        failCount: failQualCount,
        cannotCheckCount: cannotCheckQualCount,
        percentEvaluated:
          totalQualCount > 0 ? Math.round((evaluatedQualCount / totalQualCount) * 100) : 0,
      },
    },
  });

  return {
    triage,
    extractionResult,
    evaluationDeferred: false,
    verificationResults,
    conflictReport,
    completenessReport,
    leadKnowledge,
    partnerKnowledge,
    referenceHints,
    tenderSpec,
    tenderMetadata,
    evaluationReport,
    perspectives: threePerspectives,
    aiVerifications: aiAudit.verifications,
    aiVerificationGateNotice: aiAudit.gateNotice,
    processingProgress,
    stageTelemetry,
  };
}

function mapLegacyStatus(status: GenericEvaluatedItem['status']): string {
  if (status === 'PASS') return 'MATCH';
  if (status === 'FAIL') return 'NOT ELIGIBLE';
  if (status === 'INFO') return 'INFORMATION';
  return 'CANNOT BE CHECKED';
}

function buildTopCardSummary(items: GenericEvaluatedItem[], label: string): {
  status: 'PASS' | 'FAIL' | 'CANNOT CHECK';
  summary_line: string;
  page_refs: string;
  pass_count: number;
  fail_count: number;
  cannot_check_count: number;
  info_count: number;
} {
  const passCount = items.filter((i) => i.status === 'PASS').length;
  const failCount = items.filter((i) => i.status === 'FAIL').length;
  const cannotCheckCount = items.filter((i) => i.status === 'CANNOT_CHECK').length;
  const infoCount = items.filter((i) => i.status === 'INFO').length;
  const status: 'PASS' | 'FAIL' | 'CANNOT CHECK' =
    failCount > 0 ? 'FAIL' : cannotCheckCount > 0 || items.length === 0 ? 'CANNOT CHECK' : 'PASS';
  const pages = Array.from(
    new Set(
      items
        .map((i) => i.sourcePage)
        .filter((p): p is number => typeof p === 'number' && p > 0)
        .map((p) => `Page ${p}`)
    )
  );
  return {
    status,
    summary_line: `${label}: ${passCount} PASS, ${failCount} FAIL, ${cannotCheckCount} CANNOT CHECK${infoCount > 0 ? `, ${infoCount} INFO` : ''}.`,
    page_refs: pages.length > 0 ? pages.join(', ') : 'Document Source',
    pass_count: passCount,
    fail_count: failCount,
    cannot_check_count: cannotCheckCount,
    info_count: infoCount,
  };
}

function renderDeterministicTextReport(
  rep: GenericTenderEvaluationReport | DeferredTenderEvaluationReport
): string {
  const lines: string[] = [
    `TENDER: ${rep.tenderTitle}`,
    `EVALUATION MODE: ${rep.evaluationMode}`,
    `OVERALL VERDICT: ${rep.legacyVerdictText}`,
    `CORPORATE QUALIFICATION: ${rep.corporateQualificationStatus} | PROPOSAL READINESS: ${rep.proposalReadinessStatus}`,
    '',
  ];

  const sectionOrder: Array<{ key: 'Financial' | 'Technical' | 'Others'; items: GenericEvaluatedItem[] }> = [
    { key: 'Financial', items: rep.sections.Financial },
    { key: 'Technical', items: rep.sections.Technical },
    { key: 'Others', items: rep.sections.Others },
  ];

  for (const sec of sectionOrder) {
    lines.push(`=== ${sec.key.toUpperCase()} ===`);
    if (sec.items.length === 0) {
      lines.push('  (No extracted criteria)');
    }
    for (const item of sec.items) {
      const disp = item.displayStatus ?? toDisplayEvaluationStatus(item.status);
      lines.push(
        `[${disp}] ${item.ruleId} | p.${item.sourcePage ?? 'N/A'} | ${item.title} — ${item.reasoning}`
      );
    }
    lines.push('');
  }
  return lines.join('\n');
}

/**
 * Formats the Stage C4/D1 pipeline result into the backward-compatible JSON contract expected
 * by `/api/v1/tender/analyze` & existing `EligibilityChecker.tsx` consumers without
 * generating subjective AI eligibility percentages.
 */
/**
 * Read-only serializer that captures the evaluated company's actual field-level provenance,
 * financials, projects, and registrations for Sheet 2 (`Company Data Used`) without
 * duplicating or mutating master/Supabase records (Phase D4.4.67).
 */
export function serializeKnowledgeBundleToCompanySnapshot(
  bundle: VerifiedCompanyKnowledgeBundle
): EvaluatedCompanyProfileSnapshot {
  const turnoverByFy = new Map<string, { amountCr: number | null; status: string; source: string }>();
  for (const r of bundle.financials.annualTurnovers || []) {
    turnoverByFy.set(r.financialYear, {
      amountCr: typeof r.amountCr === 'number' && Number.isFinite(r.amountCr) ? r.amountCr : null,
      status: r.verificationStatus,
      source: r.sourceDocument,
    });
  }
  const nwByFy = new Map<string, { amountCr: number | null; status: string; source: string }>();
  for (const r of bundle.financials.netWorthRecords || []) {
    nwByFy.set(r.financialYear, {
      amountCr: typeof r.amountCr === 'number' && Number.isFinite(r.amountCr) ? r.amountCr : null,
      status: r.verificationStatus,
      source: r.sourceDocument,
    });
  }
  const allFys = Array.from(new Set([...turnoverByFy.keys(), ...nwByFy.keys()])).sort();
  const financialYears = allFys.map((fy) => {
    const t = turnoverByFy.get(fy);
    const nw = nwByFy.get(fy);
    return {
      financialYear: fy,
      turnoverCr: t?.amountCr ?? null,
      turnoverStatus: t?.status,
      turnoverSource: t?.source,
      netWorthCr: nw?.amountCr ?? null,
      netWorthStatus: nw?.status,
      netWorthSource: nw?.source,
    };
  });

  const projects = (bundle.similarWorks || []).map((p) => ({
    projectId: p.projectId,
    projectName: p.projectName,
    client: p.client,
    roleAndShare: p.entitySharePct < 100 ? `JV (${p.entitySharePct}%)` : `Sole (${p.entitySharePct}%)`,
    contractValueCr: Number.isFinite(p.contractValueCr) ? p.contractValueCr : null,
    entityValueCr: Number.isFinite(p.entityShareValueCr) ? p.entityShareValueCr : null,
    executionValueCr: Number.isFinite(p.executionValueCr) ? p.executionValueCr : null,
    omValueCr: typeof p.omValueCr === 'number' && Number.isFinite(p.omValueCr) ? p.omValueCr : null,
    completionDate: p.actualCompletionDate || String(p.completionYear || ''),
    category: p.projectCategory,
    certificateAndSource: `${p.sourcePageOrRef} | Source: ${p.sourceDocument}`,
    verificationStatus: p.verificationStatus,
  }));

  const registrations = (bundle.registrations || []).map((r) => ({
    authority: r.authority,
    registrationClass: r.registrationClass,
    registrationCategory: r.registrationCategory,
    statusText: r.statusText,
    verificationStatus: r.verificationStatus,
    sourceDocument: r.sourceDocument,
  }));

  return {
    companyId: bundle.companyId,
    companyName: bundle.companyName,
    cin: bundle.identifiers?.cin || null,
    pan: bundle.identifiers?.pan || null,
    gst: bundle.identifiers?.gst || null,
    identifiersVerificationStatus: bundle.identifiers?.verificationStatus,
    financialYears,
    threeYearAverageTurnoverCr: bundle.financials.threeYearAverageTurnover?.amountCr ?? null,
    threeYearAverageStatus: bundle.financials.threeYearAverageTurnover?.verificationStatus,
    peakTurnoverCr: bundle.financials.peakTurnover?.amountCr ?? null,
    peakTurnoverYear: bundle.financials.peakTurnover?.financialYear ?? null,
    peakTurnoverStatus: bundle.financials.peakTurnover?.verificationStatus,
    latestNetWorthCr: bundle.financials.latestVerifiedNetWorth?.amountCr ?? null,
    latestNetWorthYear: bundle.financials.latestVerifiedNetWorth?.financialYear ?? null,
    latestNetWorthStatus: bundle.financials.latestVerifiedNetWorth?.verificationStatus ?? 'MISSING',
    solvency: bundle.solvency
      ? {
          amountCr: Number.isFinite(bundle.solvency.amountCr) ? bundle.solvency.amountCr : null,
          bankName: bundle.solvency.bankName || null,
          certificateNo: bundle.solvency.certificateNo || null,
          issueDate: bundle.solvency.issueDate || null,
          validUpto: bundle.solvency.validUpto || null,
          verificationStatus: bundle.solvency.verificationStatus,
          sourceDocument: bundle.solvency.sourceDocument,
        }
      : null,
    projects,
    registrations,
  };
}

export function formatPipelineResponseForLegacyContract(
  pipelineResult: VisionEligibilityPipelineResult,
  meta: {
    tenderId: string;
    filename: string;
    projectCategory?: string;
  }
) {
  const rep = pipelineResult.evaluationReport;
  const legacyVerdict = rep.legacyVerdictText;
  const isEligible = rep.corporateQualificationStatus === 'PASS';
  const isCannotDetermine = rep.corporateQualificationStatus === 'CANNOT_CHECK';

  const extractedClauses = pipelineResult.extractionResult?.extraction?.all_clauses || [];

  const toBreakdownItem = (item: GenericEvaluatedItem, idx: number, prefix: string) => {
    const legacyStatus = mapLegacyStatus(item.status);
    const displayStatus = item.displayStatus ?? toDisplayEvaluationStatus(item.status);
    const matchedExtracted = extractedClauses.find(
      (c) =>
        (item.sourcePage !== null && c.source_page === item.sourcePage && c.verbatim_quote === item.verbatimQuote) ||
        (Boolean(item.clauseNumber) && c.clause_number === item.clauseNumber && c.source_page === item.sourcePage)
    );
    const auditedCategory =
      item.readinessDomain === 'PROPOSAL_READINESS'
        ? 'BID_SUBMISSION_CHECKLIST'
        : item.readinessDomain === 'CONTRACTUAL_INFO'
          ? 'CONTRACT_TERMS'
          : item.category === 'FINANCIAL'
            ? 'FINANCIAL_ELIGIBILITY'
            : item.category === 'TECHNICAL'
              ? 'TECHNICAL_ELIGIBILITY'
              : 'OTHER_ELIGIBILITY';
    const measurementParts = [
      matchedExtracted?.required_period ? `Required Period: ${matchedExtracted.required_period}` : null,
      matchedExtracted?.reference_period ? `Reference Window: ${matchedExtracted.reference_period}` : null,
      matchedExtracted?.measurement_conditions || null,
    ].filter(Boolean);
    const measurementConditions =
      measurementParts.length > 0 ? measurementParts.join(' | ') : item.requirementSummary;
    const aiVerif = pipelineResult.aiVerifications?.[item.ruleId];
    const missingEvidence =
      aiVerif?.missing_information ??
      (displayStatus === 'CANNOT CHECK' || displayStatus === 'FAIL'
        ? item.reasoning
        : null);
    const evidenceSourceSummary =
      item.companyEvidenceRefs.length > 0
        ? item.companyEvidenceRefs
          .map(
            (r) =>
              `${r.sourceDocument} [${r.sourcePageOrRef}] (${r.verificationStatus}${r.validUpto ? `, validUpto=${r.validUpto}` : ''}${r.isExpired ? ', EXPIRED' : ''})`
          )
          .join('; ')
        : 'No verified company document cited';

    return {
      criterion_id: item.ruleId,
      clause_no: item.clauseNumber || `${prefix}-${idx + 1}`,
      clause_number: item.clauseNumber || `${prefix}-${idx + 1}`,
      clause_title: item.title,
      requirement_type:
        item.category === 'FINANCIAL'
          ? 'Financial'
          : item.category === 'TECHNICAL'
            ? 'Technical'
            : 'Others',
      audited_category: auditedCategory,
      parameter_key: matchedExtracted?.parameter_key || item.ruleId,
      materiality:
        matchedExtracted?.materiality ||
        (item.readinessDomain === 'CONTRACTUAL_INFO' ? 'INFORMATIONAL' : 'MANDATORY'),
      measurement_conditions: measurementConditions,
      clause_group:
        item.readinessDomain === 'CONTRACTUAL_INFO'
          ? 'contract_term'
          : item.readinessDomain === 'PROPOSAL_READINESS'
            ? 'mandatory_submission'
            : 'qualification_criterion',
      is_eligibility_criterion: item.readinessDomain === 'CORPORATE_QUALIFICATION',
      applicable_jv_rule: rep.jvEvaluation.policyStatus,
      tender_requirement: item.verbatimQuote,
      interpreted_requirement: aiVerif?.interpreted_requirement || item.title,
      required_value: aiVerif?.minimum_threshold_or_condition || item.requirementSummary,
      extracted_value: item.extractedValue ?? null,
      extracted_unit: item.extractedUnit ?? null,
      desire_value: `${item.companyEvidenceSummary} — Source: ${evidenceSourceSummary}`,
      desire_status: legacyStatus,
      jv_value: rep.jvEvaluation.poolingPermitted ? 'Evaluated per JV formula' : rep.jvEvaluation.policyStatus,
      jv_status: rep.jvEvaluation.poolingPermitted ? legacyStatus : 'NOT APPLICABLE',
      combined_value: item.companyEvidenceSummary,
      status: legacyStatus,
      active_status: legacyStatus,
      evaluation_status: aiVerif?.evaluation_status ?? displayStatus,
      verification_status: item.tenderEvidenceVerificationStatus || 'NEEDS_REVIEW',
      review_status: 'VERIFIED' as const,
      fulfilled_pct: displayStatus,
      active_val: item.companyEvidenceSummary,
      extracted_company_values: aiVerif?.extracted_company_values || item.companyEvidenceSummary,
      comparison_or_calculation_performed: aiVerif?.comparison_or_calculation_performed || null,
      ai_verification_reasoning: aiVerif?.ai_verification_reasoning || item.reasoning,
      evidence_assessment_state: aiVerif?.evidence_assessment_state || null,
      rule_constraint_applied: aiVerif?.rule_constraint_applied || null,
      verification_mode: aiVerif?.verification_mode || 'AUTONOMOUS_EVIDENCE_AUDITOR',
      verification_model_used: aiVerif?.model_used || null,
      missing_evidence: missingEvidence,
      gap_notes: aiVerif?.final_explanation || item.reasoning,
      explanation: aiVerif?.final_explanation || item.reasoning,
      required_doc:
        item.readinessDomain === 'PROPOSAL_READINESS'
          ? 'Prepare tender submission document/CV'
          : 'Upload verified certificate to confirm',
      source_page: item.sourcePage,
      page_ref: item.sourcePage ? `Page ${item.sourcePage}` : 'Not Specified in Document',
      company_evidence_refs: item.companyEvidenceRefs,
      cannot_check_reason_code: item.cannotCheckReasonCode ?? null,
      shortfall: item.shortfall ?? null,
      retrieval_ledger: item.retrievalLedger ?? null,
    };
  };

  // Strict AGENTS.md order: Financial -> Technical -> Others
  const clausesBreakdown = [
    ...rep.sections.Financial.map((item, idx) => toBreakdownItem(item, idx, 'FIN')),
    ...rep.sections.Technical.map((item, idx) => toBreakdownItem(item, idx, 'TECH')),
    ...rep.sections.Others.map((item, idx) => toBreakdownItem(item, idx, 'OTH')),
  ];

  const topCard = {
    financial: buildTopCardSummary(rep.sections.Financial, 'Financial'),
    technical: buildTopCardSummary(rep.sections.Technical, 'Technical'),
    others: buildTopCardSummary(rep.sections.Others, 'Others'),
  };
  const renderedText = renderDeterministicTextReport(rep);
  const executiveSummary = `${topCard.financial.summary_line} ${topCard.technical.summary_line} ${topCard.others.summary_line}`;
  const recommendation =
    pipelineResult.evaluationDeferred || rep.overallVerdict === 'INCOMPLETE_EXTRACTION'
      ? 'EXTRACTION INCOMPLETE — Resume document reading before generating an eligibility verdict.'
      : rep.overallVerdict === 'QUALIFIED_AND_READY'
        ? 'BID — All corporate qualification and proposal readiness checks are verified.'
        : rep.overallVerdict === 'QUALIFIED_BUT_PROPOSAL_INCOMPLETE'
          ? 'CORPORATE QUALIFIED — Prepare pending proposal submission items/CVs before bidding.'
          : rep.overallVerdict === 'DISQUALIFIED'
            ? 'DO NOT BID / REVISE STRATEGY — Mandatory tender criteria failed.'
            : 'MANUAL VERIFICATION REQUIRED — Incomplete extraction, conflict, or missing verified evidence.';

  const reconstructedTables = pipelineResult.extractionResult?.reconstructedTables || [];
  const missingProposalItems = [...rep.sections.Financial, ...rep.sections.Technical, ...rep.sections.Others]
    .filter((i) => i.readinessDomain === 'PROPOSAL_READINESS' && i.status !== 'PASS')
    .map((i) => `${i.ruleId} (p.${i.sourcePage ?? 'N/A'}): ${i.title} — ${i.reasoning}`);
  const extractionGateFailed =
    pipelineResult.evaluationDeferred ||
    rep.overallVerdict === 'INCOMPLETE_EXTRACTION' ||
    pipelineResult.completenessReport.canonicalVerdictOverride === 'INCOMPLETE EXTRACTION' ||
    !(pipelineResult.completenessReport.qualificationExtractionComplete ?? pipelineResult.completenessReport.isComplete);
  const canonicalOverallVerdict = extractionGateFailed
    ? 'INCOMPLETE EXTRACTION'
    : pipelineResult.completenessReport.canonicalVerdictOverride === 'CANNOT DETERMINE' ||
        !pipelineResult.completenessReport.canProduceDefinitiveVerdict
      ? 'CANNOT DETERMINE'
      : rep.overallVerdict === 'QUALIFIED_AND_READY'
        ? 'ELIGIBLE'
        : rep.overallVerdict === 'DISQUALIFIED'
          ? 'NOT ELIGIBLE'
          : 'CANNOT DETERMINE';
  const markdownReport = [
    `# ${rep.tenderTitle}`,
    '',
    `- **Overall Verdict:** ${canonicalOverallVerdict}`,
    `- **Corporate Qualification:** ${rep.corporateQualificationStatus}`,
    `- **Proposal Readiness:** ${rep.proposalReadinessStatus}`,
    `- **JV Policy (${rep.jvEvaluation.policyStatus}):** ${rep.jvEvaluation.reason}`,
    '',
    ...['Financial', 'Technical', 'Others'].flatMap((secName) => {
      const items = rep.sections[secName as 'Financial' | 'Technical' | 'Others'] || [];
      return [
        `## ${secName}`,
        ...(items.length === 0
          ? ['_No criteria extracted._']
          : items.map(
            (item) =>
              `- **[${item.displayStatus ?? toDisplayEvaluationStatus(item.status)}]** \`${item.ruleId}\` (${item.clauseNumber || secName}, p.${item.sourcePage ?? 'N/A'}): ${item.title} — ${item.reasoning}`
          )),
        '',
      ];
    }),
  ].join('\n');

  const tm = pipelineResult.tenderMetadata ?? null;
  const resolvedTenderTitle =
    tm && tm.nameOfWork.extractionStatus !== 'NOT_FOUND_IN_DOCUMENT'
      ? tm.nameOfWork.displayValue
      : rep.tenderTitle;
  const resolvedTenderRef =
    tm && tm.tenderNoticeNumber.extractionStatus !== 'NOT_FOUND_IN_DOCUMENT'
      ? tm.tenderNoticeNumber.displayValue
      : rep.tenderReference || NOT_FOUND_DISPLAY;
  const resolvedHeaderSummary = tm
    ? {
        name_of_work: tm.nameOfWork.displayValue,
        tender_reference: tm.tenderNoticeNumber.displayValue,
        department: tm.departmentOrAuthority.displayValue,
        circle_or_division: tm.circleOrDivision.displayValue,
        project_name: tm.projectName.displayValue,
        project_location: tm.projectLocation.displayValue,
        project_category_from_document: tm.projectCategoryFromDocument.displayValue,
        tender_value: tm.estimatedProjectCost.displayValue,
        minimum_bid_capacity: tm.minimumBidCapacity.displayValue,
        bid_capacity_formula: tm.bidCapacityFormula.displayValue,
        bid_capacity_variables: tm.bidCapacityVariables.displayValue,
        emd: tm.emdBidSecurity.displayValue,
        fee: tm.tenderFee.displayValue,
        tender_fee: tm.tenderFee.displayValue,
        security_deposit_pbg: tm.securityDepositPbg.displayValue,
        pbg: tm.securityDepositPbg.displayValue,
        solvency_required: tm.solvencyRequirement.displayValue,
        ...(tm.contractorRegistration && tm.contractorRegistration.extractionStatus !== 'NOT_FOUND_IN_DOCUMENT'
          ? { contractor_registration: tm.contractorRegistration.displayValue }
          : {}),
        completion_period: tm.completionPeriod.displayValue,
        trial_run_period: tm.trialRunPeriod.displayValue,
        om_period: tm.omDuration.displayValue,
        defect_liability: tm.defectLiabilityPeriod.displayValue,
        bid_validity_period: tm.bidValidityPeriod.displayValue,
        pre_bid_date: tm.preBidMeeting.displayValue,
        publish_date: tm.publishOrDownloadPeriod.displayValue,
        bid_submission_deadline: tm.bidSubmissionDeadline.displayValue,
        bid_opening_date: tm.bidOpeningDate.displayValue,
      }
    : null;

  const evaluationReport = {
    pipeline: 'vision_c4_generic',
    tender_id: meta.tenderId,
    tender_title: resolvedTenderTitle,
    tender_reference: resolvedTenderRef,
    project_category:
      tm && tm.projectCategoryFromDocument.extractionStatus !== 'NOT_FOUND_IN_DOCUMENT'
        ? tm.projectCategoryFromDocument.displayValue
        : meta.projectCategory || NOT_FOUND_DISPLAY,
    user_selected_project_category: meta.projectCategory || null,
    filename: meta.filename,
    tender_metadata: tm,
    header_summary: resolvedHeaderSummary,
    is_rejected_non_tender: false,
    verdict: legacyVerdict,
    overall_verdict: rep.overallVerdict,
    canonical_overall_verdict: canonicalOverallVerdict,
    corporate_qualification_status: rep.corporateQualificationStatus,
    proposal_readiness_status: rep.proposalReadinessStatus,
    eligibility_score: null,
    score_mode: 'DETERMINISTIC_NON_PERCENTAGE',
    subjective_ai_scoring_disabled: true,
    overall_health: isEligible ? 'Green' : isCannotDetermine ? 'Yellow' : 'Red',
    top_card: topCard,
    sections: rep.sections,
    dual_evaluation: {
      corporate_qualification: {
        status: rep.corporateQualificationStatus,
        summary: topCard.financial.summary_line + ' ' + topCard.technical.summary_line + ' ' + topCard.others.summary_line,
        financial_status: topCard.financial.status,
        technical_status: topCard.technical.status,
        others_status: topCard.others.status,
      },
      proposal_readiness: {
        status: rep.proposalReadinessStatus,
        missing_items: missingProposalItems,
      },
      overall_verdict: canonicalOverallVerdict,
      overall_verdict_text: legacyVerdict,
    },
    rendered_text: renderedText,
    markdown_report: markdownReport,
    executive_summary: executiveSummary,
    recommendation,
    alternative_group_results: rep.alternativeGroupResults,
    jv_evaluation: rep.jvEvaluation,
    reference_hints: rep.nonEvaluativeReferenceHints,
    stage_telemetry: pipelineResult.stageTelemetry,
    reconstructed_tables: reconstructedTables,
    reconstructed_tables_summary:
      pipelineResult.extractionResult.extraction.table_quality_summary || null,
    completeness_audit: {
      isComplete: pipelineResult.completenessReport.isComplete,
      documentReadingComplete:
        pipelineResult.completenessReport.documentReadingComplete ??
        pipelineResult.completenessReport.isDiscoveryComplete,
      qualificationExtractionComplete:
        pipelineResult.completenessReport.qualificationExtractionComplete ??
        pipelineResult.completenessReport.isComplete,
      canProduceDefinitiveVerdict: pipelineResult.completenessReport.canProduceDefinitiveVerdict,
      verdictOverrideReason: pipelineResult.completenessReport.verdictOverrideReason,
      missingPages: pipelineResult.completenessReport.missingPages,
      unreadablePages: pipelineResult.completenessReport.unreadablePageNumbers,
      coverageDimensions: pipelineResult.processingProgress.coverageDimensions ?? null,
    },
    conflict_report: {
      hasUnresolvedConflicts: pipelineResult.conflictReport.hasUnresolvedConflicts,
      unresolvedCount: pipelineResult.conflictReport.unresolvedConflicts.length,
      corrigendumOverrideCount: pipelineResult.conflictReport.corrigendumOverrides.length,
    },
    desire_alone: {
      score: null,
      status: pipelineResult.perspectives?.desire.legacyVerdictText ?? legacyVerdict,
      fulfilled_pct: pipelineResult.perspectives?.desire.corporateQualificationStatus ?? (isEligible ? 'Eligible' : legacyVerdict),
    },
    jv_alone: {
      score: null,
      status: pipelineResult.perspectives?.jv.legacyVerdictText ?? 'Cannot determine (No partner selected)',
      fulfilled_pct: pipelineResult.perspectives?.jv.corporateQualificationStatus ?? 'CANNOT_CHECK',
    },
    combined_jv: {
      score: null,
      status: pipelineResult.perspectives?.combined.legacyVerdictText ?? legacyVerdict,
      fulfilled_pct: pipelineResult.perspectives?.combined.corporateQualificationStatus ?? (isEligible ? 'Eligible' : legacyVerdict),
    },
    perspectives: pipelineResult.perspectives
      ? (() => {
          const serializePerspective = (
            pRep: GenericTenderEvaluationReport,
            useAiAudit: boolean
          ) => {
            const pMapItem = (item: GenericEvaluatedItem, prefix: string, idx: number) => {
              const displayStatus = toDisplayEvaluationStatus(item.status);
              const legacySt = mapLegacyStatus(item.status);
              const matchedExtracted = pipelineResult.extractionResult.extraction.all_clauses.find(
                (c) =>
                  (item.sourcePage !== null && c.source_page === item.sourcePage && c.verbatim_quote === item.verbatimQuote) ||
                  (Boolean(item.clauseNumber) && c.clause_number === item.clauseNumber && c.source_page === item.sourcePage)
              );
              const auditedCategory =
                item.readinessDomain === 'PROPOSAL_READINESS'
                  ? 'BID_SUBMISSION_CHECKLIST'
                  : item.readinessDomain === 'CONTRACTUAL_INFO'
                    ? 'CONTRACT_TERMS'
                    : item.category === 'FINANCIAL'
                      ? 'FINANCIAL_ELIGIBILITY'
                      : item.category === 'TECHNICAL'
                        ? 'TECHNICAL_ELIGIBILITY'
                        : 'OTHER_ELIGIBILITY';
              const aiVerif = useAiAudit ? pipelineResult.aiVerifications?.[item.ruleId] : undefined;
              const evidenceSourceSummary =
                item.companyEvidenceRefs.length > 0
                  ? item.companyEvidenceRefs
                      .map(
                        (r) =>
                          `${r.sourceDocument} [${r.sourcePageOrRef}] (${r.verificationStatus}${r.validUpto ? `, validUpto=${r.validUpto}` : ''}${r.isExpired ? ', EXPIRED' : ''})`
                      )
                      .join('; ')
                  : 'No verified company document cited';

              return {
                criterion_id: item.ruleId,
                clause_no: item.clauseNumber || `${prefix}-${idx + 1}`,
                clause_number: item.clauseNumber || `${prefix}-${idx + 1}`,
                clause_title: item.title,
                requirement_type:
                  item.category === 'FINANCIAL'
                    ? 'Financial'
                    : item.category === 'TECHNICAL'
                      ? 'Technical'
                      : 'Others',
                audited_category: auditedCategory,
                parameter_key: matchedExtracted?.parameter_key || item.ruleId,
                materiality:
                  matchedExtracted?.materiality ||
                  (item.readinessDomain === 'CONTRACTUAL_INFO' ? 'INFORMATIONAL' : 'MANDATORY'),
                measurement_conditions: item.requirementSummary,
                clause_group:
                  item.readinessDomain === 'CONTRACTUAL_INFO'
                    ? 'contract_term'
                    : item.readinessDomain === 'PROPOSAL_READINESS'
                      ? 'mandatory_submission'
                      : 'qualification_criterion',
                is_eligibility_criterion: item.readinessDomain === 'CORPORATE_QUALIFICATION',
                applicable_jv_rule: pRep.jvEvaluation.policyStatus,
                tender_requirement: item.verbatimQuote,
                interpreted_requirement: aiVerif?.interpreted_requirement || item.title,
                required_value: item.requirementSummary,
                extracted_value: item.extractedValue ?? null,
                extracted_unit: item.extractedUnit ?? null,
                desire_value: `${item.companyEvidenceSummary} — Source: ${evidenceSourceSummary}`,
                desire_status: legacySt,
                jv_value: item.companyEvidenceSummary,
                jv_status: legacySt,
                combined_value: item.companyEvidenceSummary,
                status: legacySt,
                active_status: legacySt,
                evaluation_status: aiVerif?.evaluation_status ?? displayStatus,
                verification_status: item.tenderEvidenceVerificationStatus || 'NEEDS_REVIEW',
                review_status: 'VERIFIED' as const,
                fulfilled_pct: displayStatus,
                active_val: item.companyEvidenceSummary,
                extracted_company_values: aiVerif?.extracted_company_values || item.companyEvidenceSummary,
                comparison_or_calculation_performed: aiVerif?.comparison_or_calculation_performed || null,
                ai_verification_reasoning: aiVerif?.ai_verification_reasoning || item.reasoning,
                missing_evidence:
                  displayStatus === 'CANNOT CHECK' || displayStatus === 'FAIL' ? item.reasoning : null,
                gap_notes: aiVerif?.final_explanation || item.reasoning,
                explanation: aiVerif?.final_explanation || item.reasoning,
                required_doc:
                  item.readinessDomain === 'PROPOSAL_READINESS'
                    ? 'Prepare tender submission document/CV'
                    : 'Verified company credential',
                page_ref: item.sourcePage ? `Page ${item.sourcePage}` : 'Document Source',
                source_page: item.sourcePage,
                company_evidence_refs: item.companyEvidenceRefs,
                cannot_check_reason_code: item.cannotCheckReasonCode ?? null,
                shortfall: item.shortfall ?? null,
                retrieval_ledger: item.retrievalLedger ?? null,
              };
            };

            const pBreakdown = [
              ...pRep.sections.Financial.map((item, idx) => pMapItem(item, 'FIN', idx)),
              ...pRep.sections.Technical.map((item, idx) => pMapItem(item, 'TECH', idx)),
              ...pRep.sections.Others.map((item, idx) => pMapItem(item, 'OTH', idx)),
            ];
            const pTopCard = {
              financial: buildTopCardSummary(pRep.sections.Financial, 'Financial'),
              technical: buildTopCardSummary(pRep.sections.Technical, 'Technical'),
              others: buildTopCardSummary(pRep.sections.Others, 'Others'),
            };
            const pCanonicalVerdict = !pRep.completenessGatePassed
              ? 'INCOMPLETE EXTRACTION'
              : !pRep.conflictGatePassed
                ? 'CANNOT DETERMINE'
                : pRep.corporateQualificationStatus === 'FAIL'
                  ? 'NOT ELIGIBLE'
                  : pRep.corporateQualificationStatus === 'CANNOT_CHECK'
                    ? 'CANNOT DETERMINE'
                    : 'ELIGIBLE';
            const pMissingProposal = [
              ...pRep.sections.Financial,
              ...pRep.sections.Technical,
              ...pRep.sections.Others,
            ]
              .filter((i) => i.readinessDomain === 'PROPOSAL_READINESS' && i.status !== 'PASS')
              .map((i) => `${i.title} (${toDisplayEvaluationStatus(i.status)})`);

            return {
              perspective_key: pRep.perspectiveKey || 'desire',
              perspective_label: pRep.perspectiveLabel || pRep.evaluatedEntities.leadCompanyName,
              evaluation_mode: pRep.evaluationMode,
              evaluated_entities: pRep.evaluatedEntities,
              verdict: pRep.legacyVerdictText,
              overall_verdict: pCanonicalVerdict,
              corporate_qualification_status: pRep.corporateQualificationStatus,
              proposal_readiness_status: pRep.proposalReadinessStatus,
              top_card: pTopCard,
              sections: pRep.sections,
              clauses_breakdown: pBreakdown,
              jv_evaluation: pRep.jvEvaluation,
              jv_constitution: pRep.jvConstitution ?? null,
              jv_rules_audit: pRep.jvConstitution?.checks ?? null,
              audit_warnings: pRep.auditWarnings,
              summary: pRep.summary,
              dual_evaluation: {
                corporate_qualification: {
                  status: pRep.corporateQualificationStatus,
                  financial_status: pTopCard.financial.status,
                  technical_status: pTopCard.technical.status,
                  others_status: pTopCard.others.status,
                },
                proposal_readiness: {
                  status: pRep.proposalReadinessStatus,
                  missing_items: pMissingProposal,
                },
                overall_verdict: pCanonicalVerdict,
                overall_verdict_text: pRep.legacyVerdictText,
              },
              recommendation:
                pCanonicalVerdict === 'INCOMPLETE EXTRACTION'
                  ? 'Incomplete extraction — resolve missing/unreadable pages or conflicts before bidding.'
                  : pCanonicalVerdict === 'ELIGIBLE'
                    ? pRep.proposalReadinessStatus === 'READY'
                      ? `Proceed with bid preparation (${pRep.perspectiveLabel}).`
                      : `Corporate qualification met (${pRep.perspectiveLabel}); complete pending proposal submission items.`
                    : pCanonicalVerdict === 'NOT ELIGIBLE'
                      ? `Does not meet mandatory criteria under ${pRep.perspectiveLabel}.`
                      : `Pending verification — resolve missing company or partner evidence for ${pRep.perspectiveLabel}.`,
            };
          };

          const leadCompanySnapshot = pipelineResult.leadKnowledge
            ? serializeKnowledgeBundleToCompanySnapshot(pipelineResult.leadKnowledge)
            : null;
          const partnerCompanySnapshot = pipelineResult.partnerKnowledge
            ? serializeKnowledgeBundleToCompanySnapshot(pipelineResult.partnerKnowledge)
            : null;

          return {
            desire: {
              ...serializePerspective(pipelineResult.perspectives.desire, !pipelineResult.partnerKnowledge),
              company_profile: leadCompanySnapshot,
            },
            jv: {
              ...serializePerspective(pipelineResult.perspectives.jv, false),
              company_profile: partnerCompanySnapshot,
            },
            combined: {
              ...serializePerspective(pipelineResult.perspectives.combined, Boolean(pipelineResult.partnerKnowledge)),
              company_profile: leadCompanySnapshot,
              partner_company_profile: partnerCompanySnapshot,
            },
            lead_company_id: pipelineResult.leadKnowledge?.companyId || DESIRE_ENERGY_COMPANY_ID,
            lead_company_name: pipelineResult.leadKnowledge?.companyName || 'DESIRE ENERGY SOLUTIONS PRIVATE LIMITED',
            selected_partner_id: pipelineResult.perspectives.selectedPartnerId,
            selected_partner_name: pipelineResult.perspectives.selectedPartnerName,
            has_verified_partner_profile: pipelineResult.perspectives.hasVerifiedPartnerProfile,
          };
        })()
      : null,
    lead_company_id: pipelineResult.leadKnowledge?.companyId || DESIRE_ENERGY_COMPANY_ID,
    lead_company_name: pipelineResult.leadKnowledge?.companyName || 'DESIRE ENERGY SOLUTIONS PRIVATE LIMITED',
    company_profiles: {
      lead: pipelineResult.leadKnowledge
        ? serializeKnowledgeBundleToCompanySnapshot(pipelineResult.leadKnowledge)
        : null,
      partner: pipelineResult.partnerKnowledge
        ? serializeKnowledgeBundleToCompanySnapshot(pipelineResult.partnerKnowledge)
        : null,
    },
    clauses_breakdown: clausesBreakdown,
    audit_warnings: rep.auditWarnings,
    extraction_completeness: (() => {
      const cov = pipelineResult.extractionResult?.coverage;
      const st = pipelineResult.extractionResult?.checkpointState;
      const totalPages = cov?.totalPages ?? pipelineResult.triage.totalPages;
      const succeededPages = cov?.pagesExtractedSuccessfully ?? cov?.terminalPagesCount ?? totalPages;
      const failedPages = cov?.failedOrUnreadablePages ?? [];
      const pendingPages = (cov?.pagesPending ?? 0) + (cov?.pagesRetryPending ?? 0);
      const completionPct =
        cov?.extractionCompletionPercent ??
        (totalPages > 0 ? Math.round((succeededPages / totalPages) * 10000) / 100 : 100);
      const isPartial = Boolean(cov?.canProceedWithPartialAssessment);
      const failedPageDetails = failedPages.map((pg) => {
        const ps = st?.pageStates?.[pg];
        return (
          ps ?? {
            pageNumber: pg,
            status: st?.pageDispositions?.[pg] === 'FAILED_UNREADABLE' ? 'FAILED_UNREADABLE' : 'RETRY_PENDING',
            attempts: 1,
            maxAttempts: 3,
            errorCategory: 'UNREADABLE_CONTENT',
            failureReason: 'Page could not be extracted.',
            lastAttemptAt: st?.updatedAt ?? null,
          }
        );
      });
      const failedSet = new Set(failedPages);
      const affectedTables = (pipelineResult.extractionResult?.reconstructedTables || [])
        .filter((t) => {
          for (let p = t.startPage; p <= t.endPage; p++) {
            if (failedSet.has(p)) return true;
          }
          return false;
        })
        .map((t) => ({
          tableIdentifier: t.tableIdentifier,
          startPage: t.startPage,
          endPage: t.endPage,
        }));
      const impactSummary = isPartial
        ? `Partial extraction (${succeededPages}/${totalPages} pages, ${completionPct}%). ` +
          `${failedPages.length} page(s) permanently unreadable [${failedPages.join(', ')}]. ` +
          (rep.summary.failCount > 0
            ? 'Verified disqualifying failure(s) were established from readable pages.'
            : 'Unreadable pages could contain criteria affecting eligibility; manual verification is required.')
        : `Complete extraction (${succeededPages}/${totalPages} pages, ${completionPct}%).`;
      return {
        total_pages: totalPages,
        successfully_processed_pages: succeededPages,
        permanently_failed_pages: failedPages.length,
        pending_pages: pendingPages,
        extraction_completion_percent: completionPct,
        extraction_status:
          cov?.extractionStatus ?? (isPartial ? 'COMPLETED_WITH_ERRORS' : 'COMPLETE'),
        failed_page_numbers: failedPages,
        failed_page_details: failedPageDetails,
        affected_tables: affectedTables,
        impact_summary: impactSummary,
        is_partial_extraction: isPartial,
      };
    })(),
    processing_progress: pipelineResult.processingProgress,
    ai_verification_notice: pipelineResult.aiVerificationGateNotice,
    ai_verifications: pipelineResult.aiVerifications,
  };

  // Fault-Tolerant Partial Assessment Verdict Materiality Rule (GA-Infra-15.7):
  // - Case A (Conclusive FAIL): Verified criterion FAIL exists AND all unreadable pages are
  //   demonstrably non-material (e.g. confirmed low-relevance / boilerplate / drawing pages
  //   not touching qualification tables, corrigenda, or human-review sections) -> preserve NOT ELIGIBLE.
  // - Case B & C (Provisional FAIL / Unknown Relevance): Verified criterion FAIL exists AND one or
  //   more unreadable pages could contain an amendment, exemption, alternative route, or have unknown
  //   relevance -> retain every individual criterion FAIL, but set overall verdict to
  //   PROVISIONAL / REQUIRES MANUAL VERIFICATION.
  // - Case D (No verified FAIL + partial extraction): PROVISIONAL / REQUIRES MANUAL VERIFICATION.
  // - Case E (Insufficient evidence): CANNOT_CHECK preserved (never converted to FAIL).
  const isPartialExtraction = Boolean(
    pipelineResult.extractionResult?.coverage?.canProceedWithPartialAssessment
  );
  const partialFailedPagesList: number[] = Array.isArray(
    pipelineResult.extractionResult?.coverage?.failedOrUnreadablePages
  )
    ? pipelineResult.extractionResult!.coverage.failedOrUnreadablePages
    : [];
  const verdictMateriality = assessPartialExtractionVerdictMateriality({
    isPartialExtraction,
    failedPages: partialFailedPagesList,
    failCount: rep.summary.failCount,
    checkpointState: pipelineResult.extractionResult?.checkpointState,
    triage: pipelineResult.triage,
    affectedTablePages: new Set(
      ((evaluationReport as any).extraction_completeness?.affected_tables || []).flatMap((t: any) => {
        const ps: number[] = [];
        for (let p = Number(t.startPage || 0); p <= Number(t.endPage || 0); p++) {
          if (p > 0) ps.push(p);
        }
        return ps;
      })
    ),
  });

  if ((evaluationReport as any).extraction_completeness) {
    (evaluationReport as any).extraction_completeness.verdict_materiality = verdictMateriality;
    if (isPartialExtraction) {
      (evaluationReport as any).extraction_completeness.impact_summary = verdictMateriality.explanation;
    }
  }

  const effectiveLegacyVerdict = verdictMateriality.isProvisionalOverall
    ? 'PROVISIONAL / REQUIRES MANUAL VERIFICATION'
    : legacyVerdict;
  if (verdictMateriality.isProvisionalOverall) {
    (evaluationReport as any).verdict = effectiveLegacyVerdict;
    (evaluationReport as any).overall_verdict = 'PROVISIONAL_MANUAL_VERIFICATION';
  }

  return {
    status: 'success',
    pipeline: 'vision_c4_generic',
    filename: meta.filename,
    tender_id: meta.tenderId,
    verdict: effectiveLegacyVerdict,
    top_card: topCard,
    sections: rep.sections,
    rendered_text: renderedText,
    evaluation_report: evaluationReport,
    report: evaluationReport,
  };
}

export interface PartialVerdictMaterialityAssessment {
  isProvisionalOverall: boolean;
  classification: 'COMPLETE' | 'CONCLUSIVE_FAIL' | 'PROVISIONAL_FAIL' | 'PROVISIONAL_NO_FAIL';
  potentiallyMaterialFailedPages: number[];
  confirmedNonMaterialFailedPages: number[];
  unknownRelevanceFailedPages: number[];
  explanation: string;
}

/**
 * Deterministically determines whether unreadable pages in a partial extraction could
 * materially affect the overall eligibility verdict (e.g. via a corrigendum, addendum,
 * exemption, or alternative qualification condition).
 * Never assumes unknown-relevance unreadable pages are irrelevant.
 */
export function assessPartialExtractionVerdictMateriality(params: {
  isPartialExtraction: boolean;
  failedPages: number[];
  failCount: number;
  checkpointState?: ExtractionCheckpointState;
  triage?: PdfTriageReport;
  affectedTablePages?: Set<number>;
}): PartialVerdictMaterialityAssessment {
  if (!params.isPartialExtraction || params.failedPages.length === 0) {
    return {
      isProvisionalOverall: false,
      classification: 'COMPLETE',
      potentiallyMaterialFailedPages: [],
      confirmedNonMaterialFailedPages: [],
      unknownRelevanceFailedPages: [],
      explanation: 'All tender pages were extracted completely.',
    };
  }

  const lowRelSet = new Set<number>(params.checkpointState?.locallyAccountedLowRelevancePages || []);
  const humanRevSet = new Set<number>(params.checkpointState?.humanReviewRequiredPages || []);
  const criticalOrCorrigendumPages = new Set<number>();
  for (const b of params.checkpointState?.batches || []) {
    if (b.priority === 'CRITICAL') {
      for (const p of b.pageNumbers) criticalOrCorrigendumPages.add(p);
    }
    for (const cp of b.linkedCorrigendaPages || []) criticalOrCorrigendumPages.add(cp);
  }
  const triageByPage = new Map((params.triage?.pages || []).map(p => [p.pageNumber, p]));
  const affectedSet = params.affectedTablePages ?? new Set<number>();

  const potentiallyMaterialFailedPages: number[] = [];
  const confirmedNonMaterialFailedPages: number[] = [];
  const unknownRelevanceFailedPages: number[] = [];

  for (const pg of params.failedPages) {
    const tInfo = triageByPage.get(pg);
    const explicitlyMaterial =
      affectedSet.has(pg) ||
      humanRevSet.has(pg) ||
      criticalOrCorrigendumPages.has(pg) ||
      tInfo?.triageDisposition === 'CRITICAL_VISION_REQUIRED' ||
      Boolean(tInfo?.hasQualificationSignals) ||
      Boolean(tInfo?.hasCorrigendumSignals) ||
      Boolean(tInfo?.hasJvSignals) ||
      Boolean(tInfo?.hasTableSignals);

    const explicitlyNonMaterial = !explicitlyMaterial && lowRelSet.has(pg);

    if (explicitlyNonMaterial) {
      confirmedNonMaterialFailedPages.push(pg);
    } else if (explicitlyMaterial) {
      potentiallyMaterialFailedPages.push(pg);
    } else {
      // Unknown relevance -> never assume irrelevant
      unknownRelevanceFailedPages.push(pg);
      potentiallyMaterialFailedPages.push(pg);
    }
  }

  if (params.failCount > 0) {
    if (potentiallyMaterialFailedPages.length === 0) {
      return {
        isProvisionalOverall: false,
        classification: 'CONCLUSIVE_FAIL',
        potentiallyMaterialFailedPages: [],
        confirmedNonMaterialFailedPages,
        unknownRelevanceFailedPages: [],
        explanation:
          `Conclusive FAIL: ${params.failCount} verified criterion failure(s) established on readable pages, ` +
          `and all ${confirmedNonMaterialFailedPages.length} unreadable page(s) [${confirmedNonMaterialFailedPages.join(', ')}] ` +
          `are confirmed non-material (boilerplate/drawing/low-relevance) and cannot overturn eligibility.`,
      };
    }
    return {
      isProvisionalOverall: true,
      classification: 'PROVISIONAL_FAIL',
      potentiallyMaterialFailedPages,
      confirmedNonMaterialFailedPages,
      unknownRelevanceFailedPages,
      explanation:
        `Provisional FAIL (Manual Verification Required): ${params.failCount} verified criterion failure(s) retained from readable pages, ` +
        `but ${potentiallyMaterialFailedPages.length} unreadable page(s) [${potentiallyMaterialFailedPages.join(', ')}] ` +
        `could contain a tender amendment, exemption, or alternative qualification condition that materially changes eligibility.`,
    };
  }

  return {
    isProvisionalOverall: true,
    classification: 'PROVISIONAL_NO_FAIL',
    potentiallyMaterialFailedPages,
    confirmedNonMaterialFailedPages,
    unknownRelevanceFailedPages,
    explanation:
      `Provisional verdict (Manual Verification Required): No verified failure on readable pages, ` +
      `but ${params.failedPages.length} unreadable page(s) [${params.failedPages.join(', ')}] prevent an unconditional PASS.`,
  };
}

/**
 * Converts a completed D4.4.46/D4.4.47 hybrid extraction checkpoint + consolidated
 * criteria into a `PdfTriageReport` + `ResumableExtractionResult` consumable by
 * `runVisionEligibilityPipeline()` without re-running Gemini extraction.
 */
export function buildResumableExtractionResultFromHybridCheckpoint(
  state: ExtractionCheckpointState,
  consolidated: HybridConsolidatedResult
): {
  triage: PdfTriageReport;
  extractionResult: ResumableExtractionResult;
} {
  const coverage = evaluateCheckpointCoverage(state);
  const ocrSet = new Set<number>(state.ocrFallbackPages || []);
  const visionEscalatedSet = new Set<number>(state.escalatedToVisionPages || []);
  const clausePages = new Set<number>();
  for (const c of consolidated.clauses) {
    if (typeof c.source_page === 'number' && c.source_page >= 1) {
      clausePages.add(c.source_page);
    }
  }

  const scannedPageNumbers = new Set<number>([...ocrSet, ...visionEscalatedSet]);
  const visionBatchSet = new Set<number>();
  for (const b of state.batches) {
    if (b.batchMode === 'VISION_MULTIMODAL') {
      for (const p of b.pageNumbers) visionBatchSet.add(p);
    }
  }

  const pages: PageTriageRecord[] = [];
  const pageTextMap: Record<number, string> = {};
  const scannedOut: number[] = [];
  const criticalOut: number[] = [];
  const standardOut: number[] = [];

  for (let p = 1; p <= state.totalPages; p++) {
    const disp = state.pageDispositions[p];
    const matchingTexts = consolidated.clauses
      .filter(c => c.source_page === p && c.verbatim_quote)
      .map(c => c.verbatim_quote);
    const snippet = matchingTexts.join('\n');
    // D4.4.54: Only flag as scanned if explicitly in scannedPageNumbers (not merely NEEDS_REVIEW on a digital page)
    const isScanned = scannedPageNumbers.has(p);
    const isCritical = clausePages.has(p) || visionBatchSet.has(p);
    if (isScanned) scannedOut.push(p);
    else if (isCritical) criticalOut.push(p);
    else standardOut.push(p);

    pageTextMap[p] = snippet;

    pages.push({
      pageNumber: p,
      charCount: snippet.length,
      textPreview: snippet.slice(0, 200),
      fullPageText: snippet,
      isScannedOrImageOnly: isScanned,
      hasTableSignals: consolidated.reconstructedTables.some(
        t => (t.stitchedFromPages || []).includes(p) || (p >= t.startPage && p <= t.endPage)
      ),
      hasQualificationSignals: clausePages.has(p),
      hasAnnexureOrScheduleSignals: false,
      hasJvSignals: false,
      hasCorrigendumSignals: false,
      triageDisposition: isScanned
        ? 'SCANNED_NEEDS_VISION'
        : isCritical
          ? 'CRITICAL_VISION_REQUIRED'
          : 'STANDARD_VISION_PENDING',
      routingReason: disp ? `Hybrid checkpoint disposition: ${disp}` : 'Hybrid checkpoint page',
    });
  }

  const triage: PdfTriageReport = {
    totalPages: state.totalPages,
    documentSha256: state.documentSha256,
    pages,
    pageTextMap,
    skippedPagesCount: 0,
    scannedPageNumbers: scannedOut,
    criticalPageNumbers: criticalOut,
    uncertainPageNumbers: [],
    standardPageNumbers: standardOut,
    adaptiveBatches: state.batches.map(b => ({
      batchIndex: b.batchIndex,
      pageNumbers: [...b.pageNumbers],
      startPage: b.startPage,
      endPage: b.endPage,
      overlapPages: [...b.overlapPages],
      priority: b.priority || 'STANDARD',
      batchReason: b.batchMode || 'HYBRID_CHECKPOINT_BATCH',
    })),
  };

  const visionBatches: VisionBatchResult[] = state.batches.map(b => {
    const model = b.modelUsed || 'gemini-3.1-flash-lite';
    return {
      batchIndex: b.batchIndex,
      startPage: b.startPage,
      endPage: b.endPage,
      pageNumbers: [...b.pageNumbers],
      modelUsed: model,
      finishReason: 'STOP',
      pages_processed: b.pageNumbers.map(pn => {
        const pageClause = consolidated.clauses.find(c => c.source_page === pn);
        const cat: 'FINANCIAL' | 'TECHNICAL' | 'OTHERS' | 'UNKNOWN' =
          pageClause?.criterion_type === 'FINANCIAL' ||
            pageClause?.criterion_type === 'TECHNICAL' ||
            pageClause?.criterion_type === 'OTHERS'
            ? pageClause.criterion_type
            : 'UNKNOWN';
        return {
          page_number: pn,
          is_scanned_or_degraded: ocrSet.has(pn),
          detected_category: cat,
          has_tables: consolidated.reconstructedTables.some(
            t => (t.stitchedFromPages || []).includes(pn) || (pn >= t.startPage && pn <= t.endPage)
          ),
          has_qualification_criteria: clausePages.has(pn),
        };
      }),
      structural_anchors: state.extractedAnchors
        .filter(a => a._batchIndex === b.batchIndex)
        .map(a => ({ ...(a as any) })),
      structured_tables: state.extractedTables
        .filter(t => t._batchIndex === b.batchIndex)
        .map(t => ({ ...(t as any) })),
      extracted_clauses: state.extractedClauses
        .filter(c => c._batchIndex === b.batchIndex)
        .map(c => ({ ...(c as any) })),
      token_metrics: {
        promptTokenCount: 0,
        candidatesTokenCount: 0,
        thinkingTokenCount: 0,
        totalTokenCount: 0,
        estimatedMarketValueUsd: 0,
        payableCostUsd: 0,
        costUsd: 0,
        latencyMs: 0,
      },
      attempts: [],
      status: b.status === 'COMPLETED' ? 'SUCCESS' : 'FAILED',
      extractionMethod: b.extractionMethod || 'GEMINI_VISION',
      ocrFallbackPages: b.pageNumbers.filter(pn => ocrSet.has(pn)),
      errorMessage: b.lastError,
    };
  });

  const fallbackReconstructed =
    consolidated.reconstructedTables.length > 0
      ? consolidated.reconstructedTables
      : state.extractedTables.length > 0
        ? reconstructTablesFromVision(state.extractedTables as any)
        : [];
  const tableQualitySummary: TableQualitySummary =
    consolidated.tableQualitySummary ?? {
      totalTables: fallbackReconstructed.length,
      reliableTables: fallbackReconstructed.filter(
        t => (t.qualityReport ?? validateTableQuality(t)).reliabilityStatus === 'RELIABLE'
      ).length,
      needsReviewTables: fallbackReconstructed.filter(
        t => (t.qualityReport ?? validateTableQuality(t)).reliabilityStatus === 'NEEDS_REVIEW'
      ).length,
      unreliableTables: fallbackReconstructed.filter(
        t => (t.qualityReport ?? validateTableQuality(t)).reliabilityStatus === 'UNRELIABLE'
      ).length,
      multiPageTables: fallbackReconstructed.filter(t => t.isMultiPage).length,
    };

  const extractionResult: ResumableExtractionResult = {
    extraction: {
      totalPages: state.totalPages,
      totalBatches: state.batches.length,
      batches: visionBatches,
      all_clauses: consolidated.clauses as any,
      all_anchors: consolidated.anchors as any,
      all_tables: state.extractedTables as any,
      reconstructed_tables: fallbackReconstructed,
      table_quality_summary: tableQualitySummary,
      page_dispositions: { ...state.pageDispositions },
      ocr_fallback_pages: [...(state.ocrFallbackPages || [])],
      total_prompt_tokens: state.totalPromptTokens || 0,
      total_output_tokens: state.totalOutputTokens || 0,
      total_thinking_tokens: state.totalThinkingTokens || 0,
      estimated_market_value_usd: 0,
      payable_cost_usd: 0,
      total_cost_usd: 0,
      total_attempts: state.batches.reduce((acc, b) => acc + Math.max(1, b.attemptCount || 1), 0),
    },
    checkpointState: state,
    coverage,
    reconstructedTables: fallbackReconstructed,
    bisectedBatchesCount: state.batches.filter(b => b.batchReason && b.batchReason.includes('bisect')).length,
  };

  return { triage, extractionResult };
}

/**
 * Automatically executes Stages 5-9 deterministic eligibility assessment + optional Free-Tier AI audit
 * strictly after 100% page coverage is verified on a durable extraction job, and persists the final report
 * into the employee's private Storage result object (`results/<jobId>.result.json`).
 */
export async function runAutomaticAssessmentForDurableJob(params: {
  storage: ScopedTenderStorageService;
  envelope: DurableJobCheckpointEnvelope;
  consolidated: HybridConsolidatedResult;
  pdfBuffer: Buffer;
  pageTexts?: VisionPipelinePageTextInput[];
  geminiApiKey?: string;
  developerApiProjectTier?: 'FREE' | 'PAID' | 'PAYG' | 'UNKNOWN';
  enableLiveGeminiSemanticCheck?: boolean;
  modelName?: string;
  pipelineDeps?: VisionPipelineDownstreamDeps;
}): Promise<{
  assessmentCompleted: boolean;
  assessmentResultPath: string | null;
  verdict: string;
}> {
  const state = params.envelope.checkpointState;
  const coverage = evaluateCheckpointCoverage(state);
  if (!isExtractionCoverageComplete(coverage, state.totalPages) && !coverage.canProceedWithPartialAssessment) {
    throw new Error(
      `[ASSESSMENT_GATE_BLOCKED] Cannot run automatic eligibility assessment for job ${params.envelope.jobId}: ${coverage.reason}`
    );
  }

  const { triage, extractionResult } = buildResumableExtractionResultFromHybridCheckpoint(
    state,
    params.consolidated
  );

  // Phase D4.4.73: Hydrate full digital PDF page text (pages 1..N) from pdfBuffer so
  // Tender Metadata Extraction, Bid Capacity/Clause Recovery, and Quote Verification
  // operate on complete document text rather than only qualification-clause quotes.
  let hydratedPageTexts: VisionPipelinePageTextInput[] | undefined = params.pageTexts;
  if ((!hydratedPageTexts || hydratedPageTexts.length === 0) && params.pdfBuffer && params.pdfBuffer.length > 0) {
    const fullTextRes = await extractFullPdfPageTextMap(params.pdfBuffer, state.totalPages);
    if (fullTextRes.extractedPagesCount > 0) {
      const mergedList: VisionPipelinePageTextInput[] = [];
      for (const [k, v] of Object.entries(fullTextRes.pageTextMap)) {
        const pn = Number(k);
        if (!Number.isFinite(pn) || !v) continue;
        const existing = triage.pageTextMap[pn] || '';
        if (v.length > existing.length) {
          triage.pageTextMap[pn] = v;
        }
        mergedList.push({
          pageNumber: pn,
          text: triage.pageTextMap[pn],
        });
      }
      if (mergedList.length > 0) {
        hydratedPageTexts = mergedList;
      }
    }
  }

  const resolvedLeadCompanyId = (params.envelope.leadCompanyId || DESIRE_ENERGY_COMPANY_ID).trim();
  const resolvedJvPartnerId =
    params.envelope.jvMode === 'with_jv' && params.envelope.jvPartnerId
      ? params.envelope.jvPartnerId
      : undefined;
  const resolvedKnowledge = await resolvePrimaryBidderKnowledgeAdapter({
    leadCompanyId: resolvedLeadCompanyId,
    jvPartnerId: resolvedJvPartnerId,
  });

  const pipelineRes = await runVisionEligibilityPipeline(params.pdfBuffer, {
    tenderTitle: params.envelope.tenderTitle || params.envelope.filename,
    filename: params.envelope.filename,
    leadCompanyId: resolvedKnowledge.leadCompanyId,
    precomputedTriage: triage,
    precomputedExtractionResult: extractionResult,
    pageTexts: hydratedPageTexts,
    jvPartnerId: resolvedKnowledge.jvPartnerId,
    knowledgeAdapter: resolvedKnowledge.adapter,
    geminiApiKey: params.geminiApiKey,
    developerApiProjectTier: params.developerApiProjectTier ?? 'UNKNOWN',
    enableLiveGeminiSemanticCheck: Boolean(params.enableLiveGeminiSemanticCheck),
    modelName: params.modelName || 'gemini-3.1-flash-lite',
    pipelineDeps: params.pipelineDeps,
  });

  const formatted = formatPipelineResponseForLegacyContract(pipelineRes, {
    tenderId: params.envelope.jobId,
    filename: params.envelope.filename,
    projectCategory: params.envelope.projectCategory || 'EPC',
  });

  let assessmentResultPath: string | null = null;
  if (typeof params.storage.uploadJobResult === 'function') {
    assessmentResultPath = await params.storage.uploadJobResult(
      params.envelope.userId,
      params.envelope.jobId,
      formatted as unknown as Record<string, unknown>
    );
  }

  return {
    assessmentCompleted: true,
    assessmentResultPath,
    verdict: String(formatted.verdict || ''),
  };
}
