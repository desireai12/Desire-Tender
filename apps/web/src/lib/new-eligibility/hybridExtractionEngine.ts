/**
 * Hybrid Text & Vision Extraction Engine (Phase D4.4.46)
 *
 * Connects the D4.4.45 PDF Intelligence Analyser (`pdfIntelligenceAnalyser.ts`) to a
 * dual-path Gemini 3.1 Flash-Lite extraction engine:
 *   - TEXT_ONLY_SEMANTIC: Compact, bounded structured text prompts (NO PDF binary / base64 images)
 *   - VISION_MULTIMODAL: Preserves existing Gemini Vision path for scanned pages, KrutiDev Hindi,
 *     complex/multi-page tables, drawings/diagrams, and escalated ambiguous pages
 *
 * Shared guarantees across both paths:
 *   - Exclusively `gemini-3.1-flash-lite` on Gemini Developer API Free Tier (`billingSafeguards.ts`)
 *   - Zero uncontrolled concurrent Gemini calls; elapsed-time-aware RPM/TPM pacing
 *   - Unified recovery for RECITATION (bisection -> paraphrased prompt -> local fallback -> DEFERRED_FAILED),
 *     MAX_TOKENS (bisection), Timeout (multi-page bisection / durable RETRY_PENDING), and 429/503 quota pauses
 *   - Malformed / uncertain text-only output automatically escalates to Vision (never silent pass)
 *   - Backward-compatible with legacy checkpoints (`batchMode` missing defaults to `VISION_MULTIMODAL`)
 *   - Clean single-batch step API (`executeSingleHybridBatchStep`) ready for D4.4.47 durable orchestration
 */

import { PDFDocument } from 'pdf-lib';
import type {
  CriterionType,
  ClauseMateriality,
  StructuralAnchorType,
  PageDisposition,
} from './dbTypes';
import {
  verifyDeveloperApiFreeTier,
  enforceBillingGate,
  PERMISSIBLE_FREE_MODELS,
  assertGoogleGeminiOnlyEndpoint,
  redactApiKeyFromMessage,
  classifyGeminiQuotaError,
  parseGeminiRetryAfterMs,
  computeBackoffWithJitterMs,
  type GeminiErrorKind,
} from './billingSafeguards';
import {
  ELIGIBILITY_CONFIG,
  resolveConfiguredEligibilityGeminiModel,
} from '../eligibility.config';
import {
  analysePdfIntelligence,
  type PageIntelligenceRecord,
  type PdfIntelligenceAnalysisResult,
  type ProcessingMethod,
  type IntelligentBatchMode,
} from './pdfIntelligenceAnalyser';
import { slicePdfPagesPureJs } from './pdfPageTriage';
import {
  reconstructTablesFromVision,
  type StructuredTablePayload,
} from './tableReconstructor';
import {
  detectCrossPageConflicts,
  type CrossPageConflictReport,
  type ConflictClauseInput,
} from './crossPageConflictDetector';
import {
  InMemoryCheckpointStore,
  createHybridCheckpointStateFromIntelligencePlan,
  recordBatchSuccess,
  recordBatchFailure,
  recordBatchTransientPause,
  recordBatchDeferredFailure,
  recordPageAttemptFailure,
  requeueDeferredBatchesForRetry,
  bisectBatchInCheckpoint,
  escalateBatchToVisionInCheckpoint,
  getResumableBatches,
  evaluateCheckpointCoverage,
  type BatchExtractionMethod,
  type CheckpointBatchRecord,
  type ExtractionCheckpointStore,
  type ExtractionCheckpointState,
  type CheckpointCoverageReport,
} from './extractionCheckpoint';
import {
  extractBatchWithGeminiVision,
  extractSinglePageWithLocalPdfText,
  classifyEmptyGeminiCandidate,
  tryRepairJson,
  reconcileClauses,
  reconcileAnchors,
  calculateTokenCost,
  DEFAULT_MODELS_CHAIN,
  INTER_BATCH_DELAY_MS_DEFAULT,
  MAX_FREE_TIER_RETRIES,
  MAX_BISECTIONS_PER_INVOCATION,
  type BatchPageRange,
  type BatchAttemptRecord,
  type ExtractedClauseItem,
  type ExtractedAnchorItem,
  type ExtractedTableItem,
  type ProcessedPageItem,
  type VisionBatchResult,
  type GeminiVisionOptions,
  type ModelPricingTable,
  type TableQualitySummary,
} from './geminiVisionClient';
import type { ProcessingProgressTracker } from './processingProgressTracker';

// ─── CONSTANTS & PUBLIC TYPES ───────────────────────────────────────────────

export type HybridExtractionMode =
  | IntelligentBatchMode
  | ProcessingMethod;

export const MAX_TEXT_ONLY_PROMPT_CHARS = 28_000;
export const DEFAULT_TEXT_ONLY_MAX_OUTPUT_TOKENS = 8192;

export interface JvAllocationBreakdown {
  combined_requirement: string | null;
  each_member_minimum: string | null;
  lead_partner_minimum: string | null;
  other_partner_minimum: string | null;
  equity_or_share_percentage: number | null;
  applicability:
    | 'ALL_MEMBERS'
    | 'ANY_ONE_MEMBER'
    | 'COMBINED'
    | 'LEAD_PARTNER'
    | 'PROPORTIONATE'
    | 'NOT_SPECIFIED';
  domain: 'FINANCIAL' | 'TECHNICAL' | 'LEGAL';
  source_table_column: string | null;
}

export interface HybridClauseRecord extends ExtractedClauseItem {
  criterion_id: string;
  requirement_status: 'MANDATORY' | 'OPTIONAL' | 'NOT_SPECIFIED';
  cross_references: string[];
  table_references: string[];
  review_status: 'VERIFIED' | 'NEEDS_REVIEW' | 'NEEDS_VISION_ESCALATION';
  extraction_method: BatchExtractionMethod;
  jv_allocation?: JvAllocationBreakdown | null;
  is_addendum?: boolean;
  corrigendum_sequence?: number | null;
  supersedes_clause_number?: string | null;
  amendment_status?: 'ACTIVE' | 'ACTIVE_AMENDMENT' | 'SUPERSEDED_BY_CORRIGENDUM' | 'CONFLICT_NEEDS_REVIEW';
  superseded_by_page?: number | null;
}

export interface AdaptiveQualificationBatchPlan {
  batchIndex: number;
  pageNumbers: number[];
  isDenseQualificationTable: boolean;
  reason: string;
}

export interface QualificationCompletenessGap {
  pageNumber: number;
  signalCategory:
    | 'CREDIT_LIMIT_OR_SOLVENCY'
    | 'FINANCIAL_STABILITY_OR_PROFITABILITY'
    | 'NON_BLACKLISTING_OR_DEBARMENT'
    | 'BID_CAPACITY'
    | 'JV_MEMBER_ALLOCATION'
    | 'SIMILAR_WORK_DEFINITION'
    | 'MULTI_TIER_BID_SECURITY'
    | 'PERSONNEL_OR_EQUIPMENT';
  description: string;
  recommendedAction: 'NEEDS_REVIEW' | 'NEEDS_VISION_ESCALATION';
}

export interface QualificationCompletenessReconciliation {
  isComplete: boolean;
  pagesAudited: number;
  extractedClausesCount: number;
  structuredJvAllocationsCount: number;
  missingSignals: QualificationCompletenessGap[];
  unresolvedPages: number[];
  duplicateCriterionKeys: string[];
  summary: string;
}

/**
 * Generic structural detector for dense multi-column qualification tables.
 * Uses only reusable structural & procurement layout cues (never tender names or fixed page numbers).
 */
export function isDenseQualificationTablePage(text: string): boolean {
  const s = String(text || '');
  if (s.trim().length < 200) return false;
  const hasMultiColumnJvHeaders =
    /\b(?:All\s+parties\s+Combined|Each\s+Member|One\s+Member|Single\s+Entity|Compliance\s+Requirements|Submission\s+Requirements)\b/i.test(s);
  const numberedSubClauses = (s.match(/(?:^|\s)[1-4]\.\d(?:\.\d)?\s+[A-Z]/g) || []).length;
  const hasColumnNumbering = /\(1\)\s*\(2\)\s*\(3\)\s*\(4\)/.test(s);
  const thresholdMentions = (
    s.match(/(?:Rs\.?|₹|INR)\s*[\d.,]+\s*(?:Cr|Lakh|Lac)|[\d.]+\s*%\s*of\s+(?:the\s+)?(?:estimated|bid|project)/gi) || []
  ).length;
  return (
    hasMultiColumnJvHeaders ||
    hasColumnNumbering ||
    numberedSubClauses >= 3 ||
    (numberedSubClauses >= 2 && thresholdMentions >= 3)
  );
}

/**
 * Adaptive batch planner for qualification pages:
 * - Dense multi-column qualification tables -> 1–2 pages per batch (prevents row/column truncation).
 * - Standard prose qualification pages -> up to `proseMaxPages` (default 4) per batch.
 * Preserves logical section locality without excessive overlap duplication.
 */
export function planAdaptiveQualificationBatches(
  pages: Array<{ pageNumber: number; text: string }>,
  options?: { denseMaxPages?: number; proseMaxPages?: number; maxCharsPerBatch?: number }
): AdaptiveQualificationBatchPlan[] {
  const denseMax = Math.max(1, Math.min(2, options?.denseMaxPages ?? 2));
  const proseMax = Math.max(2, options?.proseMaxPages ?? 4);
  const maxChars = Math.max(4000, options?.maxCharsPerBatch ?? 14000);
  const sorted = [...pages].sort((a, b) => a.pageNumber - b.pageNumber);
  const plans: AdaptiveQualificationBatchPlan[] = [];
  let i = 0;

  while (i < sorted.length) {
    const first = sorted[i];
    const firstDense = isDenseQualificationTablePage(first.text);
    const limit = firstDense ? denseMax : proseMax;
    const chunk: number[] = [first.pageNumber];
    let chars = (first.text || '').length;
    i++;

    while (i < sorted.length && chunk.length < limit) {
      const next = sorted[i];
      const nextDense = isDenseQualificationTablePage(next.text);
      // Do not mix dense table pages with prose batches, and split on non-adjacent section jumps (> 2 pages)
      if (nextDense !== firstDense) break;
      if (next.pageNumber - chunk[chunk.length - 1] > 2) break;
      const nextChars = (next.text || '').length;
      if (chars + nextChars > maxChars) break;
      chunk.push(next.pageNumber);
      chars += nextChars;
      i++;
    }

    plans.push({
      batchIndex: plans.length,
      pageNumbers: chunk,
      isDenseQualificationTable: firstDense,
      reason: firstDense
        ? `Dense multi-column qualification table (${chunk.length} page(s)) capped at <= ${denseMax} pages/batch for full row & JV column recall`
        : `Standard prose qualification section (${chunk.length} page(s))`,
    });
  }

  return plans;
}

/**
 * Post-extraction qualification completeness reconciliation.
 * Compares discovered structural qualification signals in the source page text against
 * extracted clauses so silent omissions (e.g. missed Credit Limit, Financial Stability,
 * Non-Blacklisting, or JV member allocation rules) are surfaced as NEEDS_REVIEW instead
 * of declaring extraction complete merely because Gemini returned SUCCESS.
 */
export function reconcileQualificationExtractionCompleteness(params: {
  pages: Array<{ pageNumber: number; text: string }>;
  extractedClauses: HybridClauseRecord[];
  escalationPages?: number[];
}): QualificationCompletenessReconciliation {
  const clausesByPage = new Map<number, HybridClauseRecord[]>();
  const allClauses = params.extractedClauses || [];
  for (const c of allClauses) {
    const arr = clausesByPage.get(c.source_page) || [];
    arr.push(c);
    clausesByPage.set(c.source_page, arr);
  }

  const missingSignals: QualificationCompletenessGap[] = [];
  const escalationSet = new Set(params.escalationPages || []);

  const hasClauseMatching = (pageNum: number, re: RegExp): boolean => {
    const pageClauses = clausesByPage.get(pageNum) || [];
    return pageClauses.some((c) =>
      re.test(`${c.parameter_key || ''} ${c.summary || ''} ${c.verbatim_quote || ''} ${c.clause_number || ''}`)
    );
  };

  for (const pg of params.pages) {
    const txt = String(pg.text || '');
    if (txt.trim().length < 80) continue;
    const isEsc = escalationSet.has(pg.pageNumber);
    const recAction: 'NEEDS_REVIEW' | 'NEEDS_VISION_ESCALATION' = isEsc
      ? 'NEEDS_VISION_ESCALATION'
      : 'NEEDS_REVIEW';

    if (
      /\b(?:unutilized\s+)?credit\s+limit\b|\bcredit\s+facilit(?:y|ies)\b|\bliquid\s+assets\b/i.test(txt) &&
      /\d+\s*%|\b(?:Rs\.?|₹|INR)\s*[\d.,]+/i.test(txt) &&
      !hasClauseMatching(pg.pageNumber, /credit[_ ]limit|credit[_ ]facilit|solvency|working[_ ]capital|liquid[_ ]asset/i)
    ) {
      missingSignals.push({
        pageNumber: pg.pageNumber,
        signalCategory: 'CREDIT_LIMIT_OR_SOLVENCY',
        description: `Page ${pg.pageNumber} states a Credit Limit / Credit Facility requirement with numeric threshold, but no matching criterion was extracted.`,
        recommendedAction: recAction,
      });
    }

    if (
      /\bfinancial\s+stability\b|\bprofit\s+making\s+in\s+at\s+least\b|\binsolvency\b[\s\S]{0,120}\b(?:NCLT|IBC|DRT|winding\s+up)\b/i.test(txt) &&
      !hasClauseMatching(pg.pageNumber, /financial_stability|profitab|insolvency|bankrupt|winding/i)
    ) {
      missingSignals.push({
        pageNumber: pg.pageNumber,
        signalCategory: 'FINANCIAL_STABILITY_OR_PROFITABILITY',
        description: `Page ${pg.pageNumber} states Financial Stability / profitability / insolvency restrictions, but no matching criterion was extracted.`,
        recommendedAction: recAction,
      });
    }

    if (
      /\b(?:history\s+of\s+non[- ]?performing\s+contracts|blacklisted\s*\/?\s*debarred|debarred\s+in\s+the\s+departments)\b/i.test(txt) &&
      !hasClauseMatching(pg.pageNumber, /blacklist|debar|non_performing|litigation|disqualif/i)
    ) {
      missingSignals.push({
        pageNumber: pg.pageNumber,
        signalCategory: 'NON_BLACKLISTING_OR_DEBARMENT',
        description: `Page ${pg.pageNumber} states a non-blacklisting / debarment / non-performing contract declaration, but no matching criterion was extracted.`,
        recommendedAction: recAction,
      });
    }

    if (
      /\b(?:Each\s+Member|Lead\s+Partner|Any\s+Partner)\b[\s\S]{0,90}\b(?:at\s+least\s+\d+\s*%|must\s+meet)|\bequity\s+share\s+(?:capital\s+)?(?:of\s+)?(?:at\s+least|not\s+less\s+than)\s*\d+\s*%/i.test(txt)
    ) {
      const pageClauses = clausesByPage.get(pg.pageNumber) || [];
      const hasStructuredJv = pageClauses.some(
        (c) =>
          Boolean(c.jv_allocation) ||
          /jv_policy|jv_equity|jv_allocation|jv_shareholding/i.test(String(c.parameter_key || ''))
      );
      if (!hasStructuredJv) {
        missingSignals.push({
          pageNumber: pg.pageNumber,
          signalCategory: 'JV_MEMBER_ALLOCATION',
          description: `Page ${pg.pageNumber} contains explicit JV member allocation / equity shareholding thresholds, but no structured jv_allocation or JV criterion was extracted.`,
          recommendedAction: recAction,
        });
      }
    }

    if (
      /\b(?:at\s+least\s+2\s*\(two\)\s*key\s+component|similar\s+works?\s+means|definition\s+of\s+similar)\b/i.test(txt) &&
      !hasClauseMatching(pg.pageNumber, /similar_work_definition|key_component|physical_/i)
    ) {
      missingSignals.push({
        pageNumber: pg.pageNumber,
        signalCategory: 'SIMILAR_WORK_DEFINITION',
        description: `Page ${pg.pageNumber} defines mandatory physical/key-component scope for Similar Work, but no separate definition or physical sub-criterion was extracted.`,
        recommendedAction: recAction,
      });
    }
  }

  // Detect duplicate (page + parameter_key + numeric_value + alt_group) emissions
  const seenKeys = new Set<string>();
  const duplicateKeys: string[] = [];
  for (const c of allClauses) {
    const k = `${c.source_page}|${c.parameter_key || ''}|${c.extracted_numeric_value ?? ''}|${c.alternative_group_id || ''}`;
    if (c.parameter_key && seenKeys.has(k)) {
      duplicateKeys.push(k);
    } else {
      seenKeys.add(k);
    }
  }

  const unresolvedPages = Array.from(
    new Set([...missingSignals.map((g) => g.pageNumber), ...Array.from(escalationSet)])
  ).sort((a, b) => a - b);
  const structuredJvCount = allClauses.filter((c) => Boolean(c.jv_allocation)).length;
  const isComplete = missingSignals.length === 0 && escalationSet.size === 0;

  return {
    isComplete,
    pagesAudited: params.pages.length,
    extractedClausesCount: allClauses.length,
    structuredJvAllocationsCount: structuredJvCount,
    missingSignals,
    unresolvedPages,
    duplicateCriterionKeys: Array.from(new Set(duplicateKeys)),
    summary: isComplete
      ? `All ${params.pages.length} audited qualification page(s) reconciled (${allClauses.length} clauses, ${structuredJvCount} structured JV allocations, 0 uncovered signals).`
      : `${missingSignals.length} uncovered qualification signal(s) and ${escalationSet.size} Vision-escalated page(s) across ${params.pages.length} audited page(s).`,
  };
}

export interface TextOnlyPagePayload {
  pageNumber: number;
  bodyText: string;
  heading: string | null;
  sectionTitles: string[];
  contextReasons: string[];
  crossReferences: string[];
  referencedPageNumbers: number[];
  tableReferences: string[];
  linkedCorrigendaPages: number[];
  relatedContextSummaries: string[];
  isAlreadyExtractedOverlap?: boolean;
}

export interface TextOnlyBatchInput {
  batchIndex: number;
  pageNumbers: number[];
  startPage: number;
  endPage: number;
  overlapPages: number[];
  linkedCorrigendaPages: number[];
  pages: TextOnlyPagePayload[];
}

export interface TextOnlyGeminiRequestPayload {
  contents: Array<{
    parts: Array<{ text: string }>;
  }>;
  generationConfig: {
    responseMimeType: 'application/json';
    temperature: number;
    maxOutputTokens: number;
  };
}

export interface MockTextExecutorOutput {
  rawJson?: any;
  rawText?: string;
  finishReason?: 'STOP' | 'MAX_TOKENS' | 'RECITATION' | 'SAFETY' | string;
  blockReason?: string | null;
  httpStatus?: number;
  errorMessage?: string;
  retryAfterMs?: number | null;
  timedOut?: boolean;
  modelUsed?: string;
  promptTokens?: number;
  outputTokens?: number;
  thinkingTokens?: number;
  latencyMs?: number;
  /** Allows tests to inspect exact request payload to prove zero PDF binary/images sent. */
  inspectPayload?: (payload: TextOnlyGeminiRequestPayload) => void;
}

export interface GeminiTextOnlyOptions {
  apiKey?: string;
  modelName?: string;
  developerApiProjectTier?: 'FREE' | 'PAID' | 'PAYG' | 'UNKNOWN';
  hasGoogleAiProSubscription?: boolean;
  pricingTable?: ModelPricingTable;
  maxOutputTokens?: number;
  temperature?: number;
  maxRetries?: number;
  requestTimeoutMs?: number;
  promptMode?: 'STANDARD' | 'RECITATION_PARAPHRASED';
  customTextBatchExecutor?: (
    input: TextOnlyBatchInput,
    payload: TextOnlyGeminiRequestPayload
  ) => Promise<MockTextExecutorOutput>;
}

export interface TextOnlyBatchResult {
  batchIndex: number;
  startPage: number;
  endPage: number;
  pageNumbers: number[];
  modelUsed: string;
  finishReason?: string;
  pages_processed: ProcessedPageItem[];
  structural_anchors: ExtractedAnchorItem[];
  structured_tables: ExtractedTableItem[];
  extracted_clauses: HybridClauseRecord[];
  needs_vision_escalation: boolean;
  escalation_reason: string | null;
  escalation_pages: number[];
  malformed_output: boolean;
  token_metrics: {
    promptTokenCount: number;
    candidatesTokenCount: number;
    thinkingTokenCount: number;
    totalTokenCount: number;
    estimatedMarketValueUsd: number;
    payableCostUsd: number;
    costUsd: number;
    latencyMs: number;
  };
  attempts: BatchAttemptRecord[];
  status:
    | 'SUCCESS'
    | 'NEEDS_VISION_ESCALATION'
    | 'TIMEOUT_RETRYABLE'
    | 'RATE_LIMITED'
    | 'FAILED'
    | 'BILLING_ERROR'
    | 'TRUNCATED_NEEDS_BISECTION'
    | 'RECITATION_SINGLE_PAGE';
  extractionMethod: BatchExtractionMethod;
  errorMessage?: string | null;
  quotaKind?: GeminiErrorKind | null;
  recommendedPauseStatus?: 'PAUSED_RETRY' | 'PAUSED_QUOTA' | 'FAILED' | null;
  recommendedRetryAfterMs?: number | null;
}

export interface HybridPathBenchmarkMetrics {
  path: 'TEXT_ONLY_SEMANTIC' | 'VISION_MULTIMODAL';
  callsCount: number;
  retryCount: number;
  bisectionsCount: number;
  promptTokens: number;
  outputTokens: number;
  thinkingTokens: number;
  totalTokens: number;
  totalLatencyMs: number;
  avgLatencyMs: number;
  maxLatencyMs: number;
  estimatedMarketValueUsd: number;
  pagesSucceededCount: number;
  pagesEscalatedCount: number;
  pagesDeferredOrFailedCount: number;
}

export interface HybridExecutionMetrics {
  textPath: HybridPathBenchmarkMetrics;
  visionPath: HybridPathBenchmarkMetrics;
  combinedCallsCount: number;
  combinedTokens: number;
  combinedLatencyMs: number;
  escalatedPages: number[];
}

export interface HybridBatchStepResult {
  batchIndex: number;
  pageNumbers: number[];
  executedMode: IntelligentBatchMode;
  outcome:
    | 'COMPLETED'
    | 'CHECKPOINT_REUSED'
    | 'BISECTED'
    | 'ESCALATED_TO_VISION'
    | 'DEFERRED_FAILED'
    | 'PAUSED_RETRY'
    | 'PAUSED_QUOTA'
    | 'FAILED';
  shouldPauseInvocation: boolean;
  pauseReason: string | null;
  retryAfterMs: number | null;
  bisectionsAdded: number;
  escalatedToVision: boolean;
  callsMade: number;
  retriesUsed: number;
  clausesAdded: number;
  tablesAdded: number;
  updatedState: ExtractionCheckpointState;
  coverage: CheckpointCoverageReport;
  textResult?: TextOnlyBatchResult;
  visionResult?: VisionBatchResult;
}

export interface HybridExtractionOptions extends GeminiVisionOptions {
  jobId?: string;
  filename?: string;
  checkpointStore?: ExtractionCheckpointStore;
  precomputedAnalysis?: PdfIntelligenceAnalysisResult;
  preloadedPdfDoc?: PDFDocument;
  visionMaxBatchSize?: number;
  textMaxBatchSize?: number;
  textMaxCharsPerBatch?: number;
  maxBatchesPerInvocation?: number;
  maxInvocationDurationMs?: number;
  invocationStartedAtMs?: number;
  minRemainingBudgetForNextBatchMs?: number;
  /** Whether to immediately run Vision on an escalated batch inside the same invocation (default: true). */
  autoExecuteVisionEscalation?: boolean;
  /** Whether to bisect a multi-page batch on TimeoutError up to MAX_BISECTIONS_PER_INVOCATION (default: true). */
  bisectOnMultiPageTimeout?: boolean;
  retryDeferredBatches?: boolean;
  retryDeferredBatchIndices?: number[];
  progressTracker?: ProcessingProgressTracker;
  customPerPageExtractor?: (
    pdfBuffer: Buffer,
    totalPages: number
  ) => Promise<Array<{ pageNumber: number; text?: string; error?: string }>>;
  customTextBatchExecutor?: GeminiTextOnlyOptions['customTextBatchExecutor'];
  /** Optional custom Vision runner so tests can simulate Vision failures/timeouts/RECITATION cleanly. */
  customVisionBatchRunner?: (
    pdfSliceBuffer: Buffer,
    range: BatchPageRange,
    options?: GeminiVisionOptions
  ) => Promise<VisionBatchResult>;
}

export interface HybridConsolidatedResult {
  clauses: HybridClauseRecord[];
  anchors: ExtractedAnchorItem[];
  reconstructedTables: StructuredTablePayload[];
  tableQualitySummary: TableQualitySummary;
  conflictReport: CrossPageConflictReport;
}

export interface HybridDocumentExtractionResult {
  checkpointState: ExtractionCheckpointState;
  coverage: CheckpointCoverageReport;
  intelligenceUsed: PdfIntelligenceAnalysisResult | null;
  regeneratedIntelligenceLedger: boolean;
  consolidated: HybridConsolidatedResult;
  stepResults: HybridBatchStepResult[];
  metrics: HybridExecutionMetrics;
  haltedReason: string | null;
  retryAfterMs: number | null;
}

// ─── PROMPT BUILDERS (TEXT-ONLY SEMANTIC PATH) ──────────────────────────────

function buildTextContextPayloadSlice(input: TextOnlyBatchInput): {
  renderedPagesText: string;
  wasInputTruncated: boolean;
} {
  const totalBudget = MAX_TEXT_ONLY_PROMPT_CHARS;
  const pageCount = Math.max(1, input.pages.length);
  const perPageSoftCap = Math.max(1800, Math.floor(totalBudget / pageCount));
  let wasInputTruncated = false;

  const blocks: string[] = [];
  let runningChars = 0;

  for (const p of input.pages) {
    const headerMetaParts: string[] = [
      `=== ORIGINAL DOCUMENT PAGE ${p.pageNumber} ===`,
      `Heading: ${p.heading || 'None'}`,
    ];
    if (p.sectionTitles.length > 0) {
      headerMetaParts.push(`Sections: ${p.sectionTitles.slice(0, 4).join(' | ')}`);
    }
    if (p.contextReasons.length > 0) {
      headerMetaParts.push(`IntelligenceContext: ${p.contextReasons.join('; ')}`);
    }
    if (p.tableReferences.length > 0) {
      headerMetaParts.push(`TableRefs: ${p.tableReferences.join(', ')}`);
    }
    if (p.crossReferences.length > 0 || p.referencedPageNumbers.length > 0) {
      headerMetaParts.push(
        `CrossRefs: ${[...p.crossReferences, ...p.referencedPageNumbers.map(n => `Page ${n}`)].slice(0, 8).join(', ')}`
      );
    }
    if (p.linkedCorrigendaPages.length > 0) {
      headerMetaParts.push(`LinkedCorrigendaPages: [${p.linkedCorrigendaPages.join(', ')}]`);
    }
    if (p.relatedContextSummaries.length > 0) {
      headerMetaParts.push(`RelatedContext: ${p.relatedContextSummaries.slice(0, 3).join(' | ')}`);
    }
    if (p.isAlreadyExtractedOverlap) {
      headerMetaParts.push(
        `Note: Page ${p.pageNumber} is context overlap from a prior batch; extract ONLY new uncaptured requirements.`
      );
    }

    let body = String(p.bodyText || '').trim();
    const maxBodyHere = p.isAlreadyExtractedOverlap ? Math.min(800, perPageSoftCap) : perPageSoftCap;
    if (body.length > maxBodyHere) {
      body = `${body.slice(0, maxBodyHere)}\n[...TEXT_TRUNCATED_AT_BOUNDED_LIMIT...]`;
      wasInputTruncated = true;
    }

    const block = `${headerMetaParts.join('\n')}\nTEXT:\n${body}`;
    if (runningChars + block.length > totalBudget + 1500 && blocks.length > 0) {
      wasInputTruncated = true;
      break;
    }
    runningChars += block.length;
    blocks.push(block);
  }

  return {
    renderedPagesText: blocks.join('\n\n'),
    wasInputTruncated,
  };
}

/**
 * Builds the compact, bounded structured text-only prompt for Gemini 3.1 Flash-Lite.
 * Sends zero binary PDF bytes and zero base64 page images.
 */
export function buildTextOnlyExtractionPrompt(input: TextOnlyBatchInput): string {
  const sortedPages = [...input.pageNumbers].sort((a, b) => a - b);
  const pageListStr = sortedPages.join(', ');
  const { renderedPagesText, wasInputTruncated } = buildTextContextPayloadSlice(input);

  return `You are Desire Tender Semantic Auditor analyzing pre-extracted DIGITAL TEXT from original tender document pages [${pageListStr}].
CRITICAL RULES:
1. Preserve EXACT original 1-indexed page numbers from [${pageListStr}] in every "page_number", "source_page", "start_page", and "end_page".
2. Classify every requirement strictly into "FINANCIAL", "TECHNICAL", or "OTHERS".
3. Preserve EXACT unrounded numeric values, currency/measurement units ("Cr", "Lakhs", "INR", "%", "MLD", "km", "m", "mm", "kW", "Years", "Months"), clause numbers, and periods. Never extract a percentage without stating what base it applies to.
4. NEVER invent missing table cells, figures, JV percentages, or requirements not present in the provided text.
5. EXHAUSTIVE QUALIFICATION RECALL — DO NOT STOP AFTER THE MAIN THRESHOLD. Extract EVERY independent requirement across ALL rows, sub-clauses, footnotes, and continuation rows, including:
   (a) Every financial criterion: Annual Turnover ("annual_turnover"), Net Worth ("net_worth"), Net Cash Accrual ("net_cash_accrual"), Net Working Capital ("net_working_capital"), Unutilized Credit Limit / Bank Credit Facilities ("credit_limit"), Solvency ("solvency"), Bid Capacity formula & variables ("bid_capacity"), Profitability & Financial Stability / insolvency / IBC / NCLT / DRT / CDR / winding-up ("financial_stability").
   (b) Every technical & physical criterion: Similar Work value & count ("similar_work_value"), Similar Work scope / N-of-M key-component definition ("similar_work_definition"), metallic/non-metallic pipelines ("physical_metallic_pipeline", "physical_non_metallic_pipeline"), pumping machinery/station ("physical_pumping_machinery"), WTP ("physical_wtp"), ESR ("physical_esr"), storage sump ("physical_storage_sump"), intake well ("physical_intake_well"), O&M experience ("om_experience"), Defect Liability Period ("defect_liability_period").
   (c) Every general, legal, registration, personnel, equipment & submission criterion: Contractor Registration ("contractor_registration"), Non-Blacklisting / Debarment / History of Non-Performing Contracts ("non_blacklisting"), Litigation ("litigation_history"), Key Personnel ("key_personnel"), Machinery & Equipment ("equipment_capability"), Multi-tier Bid Security / EMD ("bid_security"), Performance Security ("performance_security"), Manufacturer MOU / Assured Pipe Supply ("assured_pipe_supply_mou"), Affidavits / CA Certificates / UDIN / Forms ("affidavit_declaration"), E-Procurement Portal ("e_procurement_portal"), Digital Signature ("digital_signature"), Power of Attorney ("power_of_attorney"), JV Policy & SPV Equity ("jv_policy").
6. ALTERNATIVES (OR) vs CUMULATIVE (AND): When a clause gives mutually alternative routes (e.g. 1x80% OR 2x50% OR 3x40%, or 3x30% OR 2x40% OR 1x50%), emit EACH alternative as its own criterion sharing the exact same "alternative_group_id". Never convert OR alternatives into cumulative AND requirements.
7. STRUCTURED JV ALLOCATION DECOMPOSITION: Whenever a criterion or table specifies Joint Venture columns or rules (e.g. All Parties Combined, Each Member minimum %, Lead Partner minimum %, Any One Member, SPV equity share >= X% for Y years), populate "jv_allocation" with the exact printed rules AND emit any standalone JV equity/composition clause under "jv_policy". Never infer missing JV percentages.
8. Set "needs_vision_escalation": true (and list affected pages in "escalation_pages") if ANY page has broken table layout, garbled/non-Unicode font encoding, illegible fragments, missing table columns, or visual ambiguity${wasInputTruncated ? ' (note: text exceeded single-prompt safety cap and was bounded)' : ''}.

Return ONE valid JSON object matching this exact schema:
{
  "needs_vision_escalation": <boolean>,
  "escalation_reason": <string or null>,
  "escalation_pages": [<integer page numbers>],
  "pages_processed": [
    {
      "page_number": <number in [${pageListStr}]>,
      "is_scanned_or_degraded": <boolean>,
      "detected_category": <"FINANCIAL" | "TECHNICAL" | "OTHERS" | "GENERAL_CONDITIONS" | "LEGAL_ADMIN" | "IRRELEVANT" | "UNKNOWN">,
      "has_tables": <boolean>,
      "has_qualification_criteria": <boolean>,
      "extracted_text_summary": <string>
    }
  ],
  "structural_anchors": [
    {
      "anchor_type": <"CHAPTER_HEADING" | "TABLE_OF_CONTENTS" | "NIT_HEADER" | "ANNEXURE" | "SCHEDULE" | "QUALIFICATION_CRITERIA" | "EVALUATION_METRICS" | "TECHNICAL_SPECS" | "FINANCIAL_FORMAT" | "OTHER">,
      "anchor_name": <string>,
      "page_number": <number in [${pageListStr}]>,
      "section_number": <string or null>,
      "confidence": <number between 0 and 1>
    }
  ],
  "structured_tables": [
    {
      "table_id": <string>,
      "title": <string>,
      "source_page": <number in [${pageListStr}]>,
      "headers": [<string>],
      "rows": [[<string>]]
    }
  ],
  "extracted_clauses": [
    {
      "criterion_id": <string e.g. "FIN_01" or "TECH_02">,
      "criterion_type": <"FINANCIAL" | "TECHNICAL" | "OTHERS">,
      "taxonomy_group": <"FINANCIAL" | "TECHNICAL" | "OTHER_ELIGIBILITY" | "BID_SUBMISSION" | "CONTRACT_TERMS" | "TECHNICAL_SPECS">,
      "clause_number": <string or null>,
      "source_page": <number in [${pageListStr}]>,
      "verbatim_quote": <string: exact factual evidence quote present in the page text>,
      "summary": <string: concise requirement description>,
      "requirement_status": <"MANDATORY" | "OPTIONAL" | "NOT_SPECIFIED">,
      "materiality": <"MANDATORY" | "EVALUATED_SCORE" | "INFORMATIONAL" | "DISQUALIFYING">,
      "parameter_key": <string or null>,
      "alternative_group_id": <string or null>,
      "extracted_numeric_value": <number or null>,
      "extracted_unit": <string or null>,
      "required_period": <string or null>,
      "reference_period": <string or null>,
      "measurement_conditions": <string or null>,
      "jv_allocation": {
        "combined_requirement": <string or null>,
        "each_member_minimum": <string or null>,
        "lead_partner_minimum": <string or null>,
        "other_partner_minimum": <string or null>,
        "equity_or_share_percentage": <number or null>,
        "applicability": <"ALL_MEMBERS" | "ANY_ONE_MEMBER" | "COMBINED" | "LEAD_PARTNER" | "PROPORTIONATE" | "NOT_SPECIFIED">,
        "domain": <"FINANCIAL" | "TECHNICAL" | "LEGAL">,
        "source_table_column": <string or null>
      },
      "cross_references": [<string>],
      "table_references": [<string>],
      "is_addendum": <boolean>,
      "corrigendum_sequence": <integer or null>,
      "supersedes_clause_number": <string or null>,
      "confidence": <number between 0 and 1>,
      "review_status": <"VERIFIED" | "NEEDS_REVIEW" | "NEEDS_VISION_ESCALATION">
    }
  ]
}

PAGES TO ANALYZE:
${renderedPagesText}`;
}

/**
 * Revised non-verbatim paraphrased prompt for single-page text-only RECITATION recovery.
 * Never asks for long verbatim passages; focuses on concise factual extraction.
 */
export function buildTextOnlyRecitationSafePrompt(input: TextOnlyBatchInput): string {
  const sortedPages = [...input.pageNumbers].sort((a, b) => a - b);
  const pageListStr = sortedPages.join(', ');
  const { renderedPagesText } = buildTextContextPayloadSlice(input);

  return `You are Desire Tender Semantic Auditor recovering page(s) [${pageListStr}] in STRICT RECITATION-SAFE MODE.
- Do NOT quote long boilerplate sentences verbatim.
- Summarize requirements factually in <= 20 words for "verbatim_quote" while keeping exact clause numbers, "criterion_id", numeric values, units, and "source_page".
- Preserve "requirement_status" ("MANDATORY" | "OPTIONAL" | "NOT_SPECIFIED"), "cross_references", "review_status", and "needs_vision_escalation".
- If visual inspection is needed for tables or unclear text, set "needs_vision_escalation": true.
Return ONLY valid JSON: { "needs_vision_escalation": boolean, "escalation_reason": string|null, "escalation_pages": number[], "pages_processed": [...], "structural_anchors": [...], "structured_tables": [], "extracted_clauses": [...] }.

PAGES:
${renderedPagesText}`;
}

/**
 * Constructs the Gemini Developer API request body with ZERO inlineData / PDF binary / base64 images.
 */
export function buildTextOnlyGeminiRequestPayload(
  input: TextOnlyBatchInput,
  options?: Pick<GeminiTextOnlyOptions, 'promptMode' | 'temperature' | 'maxOutputTokens'>
): TextOnlyGeminiRequestPayload {
  const prompt =
    options?.promptMode === 'RECITATION_PARAPHRASED'
      ? buildTextOnlyRecitationSafePrompt(input)
      : buildTextOnlyExtractionPrompt(input);

  return {
    contents: [
      {
        parts: [{ text: prompt }],
      },
    ],
    generationConfig: {
      responseMimeType: 'application/json',
      temperature: options?.temperature ?? 0.0,
      maxOutputTokens: options?.maxOutputTokens ?? DEFAULT_TEXT_ONLY_MAX_OUTPUT_TOKENS,
    },
  };
}

// ─── STRICT VALIDATION (TEXT-ONLY STRUCTURED OUTPUT) ──────────────────────────

const VALID_CRITERION_TYPES = new Set<CriterionType>(['FINANCIAL', 'TECHNICAL', 'OTHERS']);
const VALID_MATERIALITIES = new Set<ClauseMateriality>([
  'MANDATORY',
  'EVALUATED_SCORE',
  'INFORMATIONAL',
  'DISQUALIFYING',
]);
const VALID_ANCHOR_TYPES = new Set<StructuralAnchorType>([
  'CHAPTER_HEADING',
  'TABLE_OF_CONTENTS',
  'NIT_HEADER',
  'ANNEXURE',
  'SCHEDULE',
  'QUALIFICATION_CRITERIA',
  'EVALUATION_METRICS',
  'TECHNICAL_SPECS',
  'FINANCIAL_FORMAT',
  'OTHER',
]);
const VALID_CATEGORIES = new Set([
  'FINANCIAL',
  'TECHNICAL',
  'OTHERS',
  'GENERAL_CONDITIONS',
  'LEGAL_ADMIN',
  'IRRELEVANT',
  'UNKNOWN',
]);

export interface TextOnlySchemaValidationResult {
  malformed: boolean;
  needsVisionEscalation: boolean;
  escalationReason: string | null;
  escalationPages: number[];
  pagesProcessed: ProcessedPageItem[];
  structuralAnchors: ExtractedAnchorItem[];
  structuredTables: ExtractedTableItem[];
  extractedClauses: HybridClauseRecord[];
  errors: string[];
}

/**
 * Validates JSON returned by Gemini Text-Only executor.
 * Strictly flags malformed structures or visual-uncertainty cues so ambiguous content
 * escalates to VISION_MULTIMODAL rather than silently passing.
 */
export function validateTextOnlyExtractionSchema(
  raw: any,
  allowedPages: number[],
  extractionMethod: BatchExtractionMethod = 'GEMINI_TEXT_ONLY'
): TextOnlySchemaValidationResult {
  const errors: string[] = [];
  const allowedSet = new Set(allowedPages);
  const startPage = allowedPages[0] ?? 1;

  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
    return {
      malformed: true,
      needsVisionEscalation: true,
      escalationReason: 'Text-only response was not a valid JSON object; escalating batch to Vision.',
      escalationPages: [...allowedPages],
      pagesProcessed: [],
      structuralAnchors: [],
      structuredTables: [],
      extractedClauses: [],
      errors: ['Malformed text-only response: expected JSON object'],
    };
  }

  const explicitEscalation = raw.needs_vision_escalation === true;
  const hasPagesArray = Array.isArray(raw.pages_processed);
  const hasClausesArray = Array.isArray(raw.extracted_clauses);

  if (!explicitEscalation && (!hasPagesArray || !hasClausesArray)) {
    return {
      malformed: true,
      needsVisionEscalation: true,
      escalationReason:
        'Text-only JSON omitted required "pages_processed" or "extracted_clauses" arrays; escalating batch to Vision.',
      escalationPages: [...allowedPages],
      pagesProcessed: [],
      structuralAnchors: [],
      structuredTables: [],
      extractedClauses: [],
      errors: ['Malformed text-only JSON structure'],
    };
  }

  const validatedPages: ProcessedPageItem[] = [];
  for (const p of hasPagesArray ? raw.pages_processed : []) {
    if (!p || typeof p !== 'object') continue;
    const pageNum = Number(p.page_number);
    if (!allowedSet.has(pageNum)) {
      errors.push(`Page dropped: ${p.page_number} outside allowed text batch [${allowedPages.join(', ')}]`);
      continue;
    }
    validatedPages.push({
      page_number: pageNum,
      is_scanned_or_degraded: Boolean(p.is_scanned_or_degraded),
      detected_category: VALID_CATEGORIES.has(p.detected_category) ? p.detected_category : 'UNKNOWN',
      has_tables: Boolean(p.has_tables),
      has_qualification_criteria: Boolean(p.has_qualification_criteria),
      extracted_text_summary: typeof p.extracted_text_summary === 'string' ? p.extracted_text_summary : null,
    });
  }

  const validatedAnchors: ExtractedAnchorItem[] = [];
  for (const a of Array.isArray(raw.structural_anchors) ? raw.structural_anchors : []) {
    if (!a || typeof a !== 'object') continue;
    const pageNum = Number(a.page_number);
    if (!allowedSet.has(pageNum)) continue;
    const anchorName = String(a.anchor_name || '').trim();
    if (!anchorName) continue;
    validatedAnchors.push({
      anchor_type: VALID_ANCHOR_TYPES.has(a.anchor_type) ? a.anchor_type : 'OTHER',
      anchor_name: anchorName,
      page_number: pageNum,
      section_number: typeof a.section_number === 'string' ? a.section_number : null,
      confidence: typeof a.confidence === 'number' ? Math.min(1, Math.max(0, a.confidence)) : 0.85,
    });
  }

  const validatedClauses: HybridClauseRecord[] = [];
  for (const c of hasClausesArray ? raw.extracted_clauses : []) {
    if (!c || typeof c !== 'object') continue;
    const sourcePage = Number(c.source_page);
    if (!allowedSet.has(sourcePage)) {
      errors.push(`Clause dropped: source_page ${c.source_page} outside batch`);
      continue;
    }
    const quote = String(c.verbatim_quote || c.summary || '').trim();
    if (!quote || quote.length < 5) {
      errors.push(`Clause dropped on page ${sourcePage}: missing factual evidence/summary`);
      continue;
    }
    const critType: CriterionType = VALID_CRITERION_TYPES.has(c.criterion_type) ? c.criterion_type : 'OTHERS';
    const rawReqStatus = String(c.requirement_status || '').toUpperCase();
    const requirementStatus: HybridClauseRecord['requirement_status'] =
      rawReqStatus === 'MANDATORY' || rawReqStatus === 'OPTIONAL' || rawReqStatus === 'NOT_SPECIFIED'
        ? rawReqStatus
        : c.materiality === 'INFORMATIONAL'
          ? 'NOT_SPECIFIED'
          : 'MANDATORY';

    const materiality: ClauseMateriality = VALID_MATERIALITIES.has(c.materiality)
      ? c.materiality
      : requirementStatus === 'OPTIONAL' || requirementStatus === 'NOT_SPECIFIED'
        ? 'INFORMATIONAL'
        : 'MANDATORY';

    let numVal: number | null = null;
    if (typeof c.extracted_numeric_value === 'number' && !isNaN(c.extracted_numeric_value)) {
      numVal = c.extracted_numeric_value;
    } else if (typeof c.extracted_numeric_value === 'string') {
      const parsed = parseFloat(c.extracted_numeric_value.replace(/[^0-9.-]/g, ''));
      if (!isNaN(parsed)) numVal = parsed;
    }

    const rawReview = String(c.review_status || '').toUpperCase();
    const reviewStatus: HybridClauseRecord['review_status'] =
      rawReview === 'NEEDS_VISION_ESCALATION'
        ? 'NEEDS_VISION_ESCALATION'
        : rawReview === 'NEEDS_REVIEW'
          ? 'NEEDS_REVIEW'
          : 'VERIFIED';

    const rawJv = c.jv_allocation && typeof c.jv_allocation === 'object' ? c.jv_allocation : null;
    const validJvApp = new Set([
      'ALL_MEMBERS',
      'ANY_ONE_MEMBER',
      'COMBINED',
      'LEAD_PARTNER',
      'PROPORTIONATE',
      'NOT_SPECIFIED',
    ]);
    const validJvDom = new Set(['FINANCIAL', 'TECHNICAL', 'LEGAL']);
    const jvAllocation: JvAllocationBreakdown | null =
      rawJv &&
      (rawJv.combined_requirement ||
        rawJv.each_member_minimum ||
        rawJv.lead_partner_minimum ||
        rawJv.other_partner_minimum ||
        typeof rawJv.equity_or_share_percentage === 'number' ||
        (rawJv.applicability && rawJv.applicability !== 'NOT_SPECIFIED'))
        ? {
            combined_requirement:
              typeof rawJv.combined_requirement === 'string' && rawJv.combined_requirement.trim()
                ? rawJv.combined_requirement.trim()
                : null,
            each_member_minimum:
              typeof rawJv.each_member_minimum === 'string' && rawJv.each_member_minimum.trim()
                ? rawJv.each_member_minimum.trim()
                : null,
            lead_partner_minimum:
              typeof rawJv.lead_partner_minimum === 'string' && rawJv.lead_partner_minimum.trim()
                ? rawJv.lead_partner_minimum.trim()
                : null,
            other_partner_minimum:
              typeof rawJv.other_partner_minimum === 'string' && rawJv.other_partner_minimum.trim()
                ? rawJv.other_partner_minimum.trim()
                : null,
            equity_or_share_percentage:
              typeof rawJv.equity_or_share_percentage === 'number' && Number.isFinite(rawJv.equity_or_share_percentage)
                ? rawJv.equity_or_share_percentage
                : null,
            applicability: validJvApp.has(String(rawJv.applicability || '').toUpperCase())
              ? (String(rawJv.applicability).toUpperCase() as JvAllocationBreakdown['applicability'])
              : 'NOT_SPECIFIED',
            domain: validJvDom.has(String(rawJv.domain || '').toUpperCase())
              ? (String(rawJv.domain).toUpperCase() as JvAllocationBreakdown['domain'])
              : critType === 'FINANCIAL'
                ? 'FINANCIAL'
                : critType === 'TECHNICAL'
                  ? 'TECHNICAL'
                  : 'LEGAL',
            source_table_column:
              typeof rawJv.source_table_column === 'string' && rawJv.source_table_column.trim()
                ? rawJv.source_table_column.trim()
                : null,
          }
        : null;

    validatedClauses.push({
      criterion_id:
        typeof c.criterion_id === 'string' && c.criterion_id.trim()
          ? c.criterion_id.trim()
          : `${critType.slice(0, 3)}_P${sourcePage}_${validatedClauses.length + 1}`,
      criterion_type: critType,
      clause_number: typeof c.clause_number === 'string' ? c.clause_number : null,
      source_page: sourcePage || startPage,
      verbatim_quote: quote,
      summary: String(c.summary || quote.slice(0, 100)),
      requirement_status: requirementStatus,
      materiality,
      parameter_key: typeof c.parameter_key === 'string' ? c.parameter_key : null,
      extracted_numeric_value: numVal,
      extracted_unit: typeof c.extracted_unit === 'string' ? c.extracted_unit : null,
      required_period: typeof c.required_period === 'string' ? c.required_period : null,
      reference_period: typeof c.reference_period === 'string' ? c.reference_period : null,
      measurement_conditions: typeof c.measurement_conditions === 'string' ? c.measurement_conditions : null,
      confidence: typeof c.confidence === 'number' ? Math.min(1, Math.max(0, c.confidence)) : 0.85,
      taxonomy_group: typeof c.taxonomy_group === 'string' ? c.taxonomy_group : null,
      alternative_group_id: typeof c.alternative_group_id === 'string' ? c.alternative_group_id : null,
      table_identifier: typeof c.table_identifier === 'string' ? c.table_identifier : null,
      table_cell_address: typeof c.table_cell_address === 'string' ? c.table_cell_address : null,
      cross_references: Array.isArray(c.cross_references) ? c.cross_references.map(String) : [],
      table_references: Array.isArray(c.table_references) ? c.table_references.map(String) : [],
      review_status: reviewStatus,
      extraction_method: extractionMethod,
      jv_allocation: jvAllocation,
      is_addendum: Boolean(c.is_addendum),
      corrigendum_sequence:
        typeof c.corrigendum_sequence === 'number' && Number.isFinite(c.corrigendum_sequence)
          ? Math.trunc(c.corrigendum_sequence)
          : null,
      supersedes_clause_number:
        typeof c.supersedes_clause_number === 'string' ? c.supersedes_clause_number : null,
    });
  }

  const validatedTables: ExtractedTableItem[] = [];
  for (const t of Array.isArray(raw.structured_tables) ? raw.structured_tables : []) {
    if (!t || typeof t !== 'object') continue;
    const pg = Number(t.source_page || t.start_page || startPage);
    if (!allowedSet.has(pg)) continue;
    const headers = Array.isArray(t.headers) ? t.headers.map(String) : [];
    const rows = Array.isArray(t.rows)
      ? t.rows.filter((r: any) => Array.isArray(r)).map((r: any[]) => r.map(String))
      : [];
    if (headers.length === 0 && rows.length === 0) continue;
    validatedTables.push({
      table_id: String(t.table_id || `TBL_P${pg}_${validatedTables.length + 1}`),
      table_title: String(t.title || t.table_title || `Qualification Table p.${pg}`),
      start_page: pg,
      end_page: Number(t.end_page || pg),
      headers,
      rows,
    } as any);
  }

  const degradedPages = validatedPages
    .filter(p => p.is_scanned_or_degraded)
    .map(p => p.page_number);
  const clauseEscalationPages = validatedClauses
    .filter(c => c.review_status === 'NEEDS_VISION_ESCALATION')
    .map(c => c.source_page);
  const explicitPages = Array.isArray(raw.escalation_pages)
    ? raw.escalation_pages.map(Number).filter((n: number) => allowedSet.has(n))
    : [];

  const escalationPagesSet = new Set<number>([...degradedPages, ...clauseEscalationPages, ...explicitPages]);
  const needsVisionEscalation =
    explicitEscalation || escalationPagesSet.size > 0;
  const escalationReason = needsVisionEscalation
    ? String(
        raw.escalation_reason ||
          (degradedPages.length > 0
            ? `Text-only model flagged scanned/degraded visual pages [${degradedPages.join(', ')}]`
            : 'Text-only extractor requested Vision escalation for ambiguous layout/table')
      )
    : null;

  return {
    malformed: false,
    needsVisionEscalation,
    escalationReason,
    escalationPages: Array.from(escalationPagesSet).sort((a, b) => a - b),
    pagesProcessed: validatedPages,
    structuralAnchors: validatedAnchors,
    structuredTables: validatedTables,
    extractedClauses: validatedClauses,
    errors,
  };
}

// ─── TEXT-ONLY GEMINI EXECUTOR ───────────────────────────────────────────────

function buildFailedTextBatchResult(
  input: TextOnlyBatchInput,
  modelUsed: string,
  status: TextOnlyBatchResult['status'],
  attempts: BatchAttemptRecord[],
  errorMessage: string,
  options?: {
    finishReason?: string;
    malformedOutput?: boolean;
    needsVisionEscalation?: boolean;
    escalationReason?: string | null;
    escalationPages?: number[];
    quotaKind?: GeminiErrorKind | null;
    recommendedPauseStatus?: 'PAUSED_RETRY' | 'PAUSED_QUOTA' | 'FAILED' | null;
    recommendedRetryAfterMs?: number | null;
  }
): TextOnlyBatchResult {
  const promptTokens = attempts.reduce((acc, a) => acc + a.promptTokens, 0);
  const candidatesTokens = attempts.reduce((acc, a) => acc + a.candidatesTokens, 0);
  const thinkingTokens = attempts.reduce((acc, a) => acc + a.thinkingTokens, 0);
  const totalTokens = attempts.reduce((acc, a) => acc + a.totalTokens, 0);
  const marketValue = attempts.reduce((acc, a) => acc + a.estimatedMarketValueUsd, 0);
  const latencyMs = attempts.reduce((acc, a) => acc + a.latencyMs, 0);

  return {
    batchIndex: input.batchIndex,
    startPage: input.startPage,
    endPage: input.endPage,
    pageNumbers: [...input.pageNumbers],
    modelUsed,
    finishReason: options?.finishReason,
    pages_processed: [],
    structural_anchors: [],
    structured_tables: [],
    extracted_clauses: [],
    needs_vision_escalation: Boolean(options?.needsVisionEscalation),
    escalation_reason: options?.escalationReason ?? null,
    escalation_pages: options?.escalationPages ?? [],
    malformed_output: Boolean(options?.malformedOutput),
    token_metrics: {
      promptTokenCount: promptTokens,
      candidatesTokenCount: candidatesTokens,
      thinkingTokenCount: thinkingTokens,
      totalTokenCount: totalTokens,
      estimatedMarketValueUsd: marketValue,
      payableCostUsd: 0.0,
      costUsd: marketValue,
      latencyMs,
    },
    attempts,
    status,
    extractionMethod: 'GEMINI_TEXT_ONLY',
    errorMessage,
    quotaKind: options?.quotaKind ?? null,
    recommendedPauseStatus: options?.recommendedPauseStatus ?? null,
    recommendedRetryAfterMs: options?.recommendedRetryAfterMs ?? null,
  };
}

/**
 * Executes semantic extraction over pre-extracted digital text for one batch using
 * exclusively `gemini-3.1-flash-lite` on Gemini Developer API Free Tier (ZERO PDF binary/images).
 */
export async function extractBatchWithGeminiTextOnly(
  input: TextOnlyBatchInput,
  options?: GeminiTextOnlyOptions
): Promise<TextOnlyBatchResult> {
  const pageNumbers = [...input.pageNumbers].sort((a, b) => a - b);
  const extractionMethod: BatchExtractionMethod =
    options?.promptMode === 'RECITATION_PARAPHRASED' ? 'GEMINI_TEXT_PARAPHRASED' : 'GEMINI_TEXT_ONLY';
  const payload = buildTextOnlyGeminiRequestPayload(input, options);
  const maxRetries = Math.min(Math.max(0, options?.maxRetries ?? 2), MAX_FREE_TIER_RETRIES);
  const configuredModel = resolveConfiguredEligibilityGeminiModel(options?.modelName);

  // Offline / Mock Execution Hook (zero HTTP calls)
  if (options?.customTextBatchExecutor) {
    const attempts: BatchAttemptRecord[] = [];
    let attempt = 0;
    let lastErrorMsg = 'Text-only mock executor failed.';
    let lastQuotaKind: GeminiErrorKind | null = null;
    let lastRecommendedPause: 'PAUSED_RETRY' | 'PAUSED_QUOTA' | 'FAILED' | null = null;
    let lastRetryAfterMs: number | null = null;

    while (attempt <= maxRetries) {
      attempt++;
      const t0 = Date.now();
      let mockOut: MockTextExecutorOutput;
      try {
        payload.contents[0].parts.forEach(part => {
          if ('inlineData' in (part as any)) {
            throw new Error('[TEXT_ONLY_POLICY_VIOLATION] Text-only payload must NEVER contain inlineData');
          }
        });
        mockOut = await options.customTextBatchExecutor(input, payload);
        mockOut.inspectPayload?.(payload);
      } catch (err: any) {
        const latencyMs = Math.max(1, Date.now() - t0);
        const msg = err?.message || String(err);
        const isTimeoutErr =
          err?.name === 'TimeoutError' ||
          err?.name === 'AbortError' ||
          /timeout|aborted/i.test(msg);
        attempts.push({
          attemptNumber: attempt,
          model: configuredModel,
          status: isTimeoutErr ? 'UNAVAILABLE' : 'FAILED',
          promptTokens: 0,
          candidatesTokens: 0,
          thinkingTokens: 0,
          totalTokens: 0,
          estimatedMarketValueUsd: 0,
          payableCostUsd: 0,
          costUsd: 0,
          latencyMs,
          error: msg,
        });
        if (isTimeoutErr) {
          return buildFailedTextBatchResult(input, configuredModel, 'TIMEOUT_RETRYABLE', attempts, msg, {
            quotaKind: 'TRANSIENT_RATE_LIMIT',
            recommendedPauseStatus: 'PAUSED_RETRY',
          });
        }
        lastErrorMsg = msg;
        continue;
      }

      const model = mockOut.modelUsed || configuredModel;
      const latencyMs = mockOut.latencyMs ?? Math.max(1, Date.now() - t0);
      const promptTokens = mockOut.promptTokens ?? Math.ceil(payload.contents[0].parts[0].text.length / 4);
      const outputTokens = mockOut.outputTokens ?? 320;
      const thinkingTokens = mockOut.thinkingTokens ?? 0;
      const totalTokens = promptTokens + outputTokens + thinkingTokens;
      const marketValue = calculateTokenCost(model, promptTokens, outputTokens, thinkingTokens, options?.pricingTable);

      if (mockOut.timedOut) {
        attempts.push({
          attemptNumber: attempt,
          model,
          status: 'UNAVAILABLE',
          promptTokens,
          candidatesTokens: 0,
          thinkingTokens: 0,
          totalTokens: promptTokens,
          estimatedMarketValueUsd: calculateTokenCost(model, promptTokens, 0, 0, options?.pricingTable),
          payableCostUsd: 0,
          costUsd: 0,
          latencyMs,
          error: mockOut.errorMessage || 'Text-only Gemini request timed out.',
        });
        return buildFailedTextBatchResult(
          input,
          model,
          'TIMEOUT_RETRYABLE',
          attempts,
          mockOut.errorMessage || 'Text-only Gemini request timed out.',
          {
            quotaKind: 'TRANSIENT_RATE_LIMIT',
            recommendedPauseStatus: 'PAUSED_RETRY',
          }
        );
      }

      if (mockOut.httpStatus && mockOut.httpStatus >= 400) {
        const quotaClass = classifyGeminiQuotaError(
          mockOut.httpStatus,
          mockOut.errorMessage || `HTTP ${mockOut.httpStatus}`,
          mockOut.retryAfterMs ?? null
        );
        lastErrorMsg = quotaClass.userMessage;
        lastQuotaKind = quotaClass.kind;
        lastRecommendedPause = quotaClass.recommendedPauseStatus;
        lastRetryAfterMs = quotaClass.recommendedRetryAfterMs ?? mockOut.retryAfterMs ?? null;
        attempts.push({
          attemptNumber: attempt,
          model,
          status:
            quotaClass.kind === 'BILLING_REQUIRED' || quotaClass.kind === 'MODEL_UNAVAILABLE_ON_FREE_TIER'
              ? 'BILLING_ERROR'
              : mockOut.httpStatus === 503
                ? 'UNAVAILABLE'
                : mockOut.httpStatus === 429
                  ? 'RATE_LIMITED'
                  : 'FAILED',
          promptTokens,
          candidatesTokens: 0,
          thinkingTokens: 0,
          totalTokens: promptTokens,
          estimatedMarketValueUsd: marketValue,
          payableCostUsd: 0,
          costUsd: marketValue,
          latencyMs,
          error: quotaClass.userMessage,
        });
        if (
          quotaClass.kind === 'BILLING_REQUIRED' ||
          quotaClass.kind === 'MODEL_UNAVAILABLE_ON_FREE_TIER' ||
          quotaClass.kind === 'HARD_QUOTA_EXHAUSTED' ||
          quotaClass.kind === 'AUTH_OR_PERMISSION_ERROR'
        ) {
          break;
        }
        if (!quotaClass.retryable || attempt > maxRetries) break;
        if (typeof lastRetryAfterMs === 'number' && lastRetryAfterMs > 15_000) break;
        continue;
      }

      if (mockOut.finishReason === 'MAX_TOKENS') {
        attempts.push({
          attemptNumber: attempt,
          model,
          status: 'MAX_TOKENS_TRUNCATED',
          promptTokens,
          candidatesTokens: outputTokens,
          thinkingTokens,
          totalTokens,
          estimatedMarketValueUsd: marketValue,
          payableCostUsd: 0,
          costUsd: marketValue,
          latencyMs,
          error: 'Text-only output truncated at MAX_TOKENS; bisecting batch.',
        });
        return buildFailedTextBatchResult(
          input,
          model,
          'TRUNCATED_NEEDS_BISECTION',
          attempts,
          'Text-only output truncated at MAX_TOKENS; bisecting batch.',
          { finishReason: 'MAX_TOKENS' }
        );
      }

      // Empty candidate / RECITATION / SAFETY handling parity with Vision path
      const rawTextFromMock =
        mockOut.rawText !== undefined
          ? mockOut.rawText
          : mockOut.rawJson !== undefined
            ? JSON.stringify(mockOut.rawJson)
            : '';
      if (!rawTextFromMock || !rawTextFromMock.trim()) {
        const fakeResponse = {
          candidates: mockOut.finishReason ? [{ finishReason: mockOut.finishReason }] : [],
          promptFeedback: mockOut.blockReason ? { blockReason: mockOut.blockReason } : undefined,
        };
        const emptyClass = classifyEmptyGeminiCandidate(fakeResponse, model, input.batchIndex, pageNumbers);
        attempts.push({
          attemptNumber: attempt,
          model,
          status: emptyClass.shouldBisect ? 'MAX_TOKENS_TRUNCATED' : 'FAILED',
          promptTokens,
          candidatesTokens: outputTokens,
          thinkingTokens,
          totalTokens,
          estimatedMarketValueUsd: marketValue,
          payableCostUsd: 0,
          costUsd: marketValue,
          latencyMs,
          error: emptyClass.userMessage,
        });
        if (emptyClass.shouldBisect) {
          return buildFailedTextBatchResult(
            input,
            model,
            'TRUNCATED_NEEDS_BISECTION',
            attempts,
            emptyClass.userMessage,
            { finishReason: emptyClass.finishReason }
          );
        }
        if (emptyClass.kind === 'RECITATION_SINGLE_PAGE') {
          return buildFailedTextBatchResult(
            input,
            model,
            'RECITATION_SINGLE_PAGE',
            attempts,
            emptyClass.userMessage,
            { finishReason: emptyClass.finishReason }
          );
        }
        return buildFailedTextBatchResult(input, model, 'FAILED', attempts, emptyClass.userMessage, {
          finishReason: emptyClass.finishReason,
        });
      }

      // Parse & validate structured JSON
      let parsedJson: any = mockOut.rawJson;
      if (parsedJson === undefined && mockOut.rawText !== undefined) {
        try {
          parsedJson = JSON.parse(mockOut.rawText.trim());
        } catch {
          try {
            parsedJson = tryRepairJson(mockOut.rawText.trim());
          } catch {
            parsedJson = null;
          }
        }
      }

      const validation = validateTextOnlyExtractionSchema(parsedJson, pageNumbers, extractionMethod);
      attempts.push({
        attemptNumber: attempt,
        model,
        status: 'SUCCEEDED',
        promptTokens,
        candidatesTokens: outputTokens,
        thinkingTokens,
        totalTokens,
        estimatedMarketValueUsd: marketValue,
        payableCostUsd: 0,
        costUsd: marketValue,
        latencyMs,
        error: validation.malformed ? validation.escalationReason : null,
      });

      if (validation.malformed || validation.needsVisionEscalation) {
        return {
          batchIndex: input.batchIndex,
          startPage: input.startPage,
          endPage: input.endPage,
          pageNumbers,
          modelUsed: model,
          finishReason: mockOut.finishReason || 'STOP',
          pages_processed: validation.pagesProcessed,
          structural_anchors: validation.structuralAnchors,
          structured_tables: validation.structuredTables,
          extracted_clauses: validation.extractedClauses,
          needs_vision_escalation: true,
          escalation_reason: validation.escalationReason,
          escalation_pages:
            validation.escalationPages.length > 0 ? validation.escalationPages : [...pageNumbers],
          malformed_output: validation.malformed,
          token_metrics: {
            promptTokenCount: promptTokens,
            candidatesTokenCount: outputTokens,
            thinkingTokenCount: thinkingTokens,
            totalTokenCount: totalTokens,
            estimatedMarketValueUsd: marketValue,
            payableCostUsd: 0,
            costUsd: marketValue,
            latencyMs,
          },
          attempts,
          status: 'NEEDS_VISION_ESCALATION',
          extractionMethod,
          errorMessage: validation.escalationReason,
        };
      }

      return {
        batchIndex: input.batchIndex,
        startPage: input.startPage,
        endPage: input.endPage,
        pageNumbers,
        modelUsed: model,
        finishReason: mockOut.finishReason || 'STOP',
        pages_processed: validation.pagesProcessed,
        structural_anchors: validation.structuralAnchors,
        structured_tables: validation.structuredTables,
        extracted_clauses: validation.extractedClauses,
        needs_vision_escalation: false,
        escalation_reason: null,
        escalation_pages: [],
        malformed_output: false,
        token_metrics: {
          promptTokenCount: promptTokens,
          candidatesTokenCount: outputTokens,
          thinkingTokenCount: thinkingTokens,
          totalTokenCount: totalTokens,
          estimatedMarketValueUsd: marketValue,
          payableCostUsd: 0,
          costUsd: marketValue,
          latencyMs,
        },
        attempts,
        status: 'SUCCESS',
        extractionMethod,
        errorMessage: validation.errors.length > 0 ? validation.errors.join('; ') : null,
      };
    }

    const finalStatus =
      lastQuotaKind === 'BILLING_REQUIRED' || lastQuotaKind === 'MODEL_UNAVAILABLE_ON_FREE_TIER'
        ? 'BILLING_ERROR'
        : attempts.some(a => a.status === 'RATE_LIMITED' || a.status === 'UNAVAILABLE')
          ? 'RATE_LIMITED'
          : 'FAILED';
    return buildFailedTextBatchResult(input, configuredModel, finalStatus, attempts, lastErrorMsg, {
      quotaKind: lastQuotaKind,
      recommendedPauseStatus: lastRecommendedPause,
      recommendedRetryAfterMs: lastRetryAfterMs,
    });
  }

  // ─── LIVE GEMINI DEVELOPER API FREE-TIER SECURITY & BILLING GUARD ───────────
  const apiKey = (options?.apiKey || process.env.GEMINI_API_KEY || '').trim().replace(/^["']|["']$/g, '');
  const projectTier = options?.developerApiProjectTier ?? ELIGIBILITY_CONFIG.models.developerApiProjectTierDefault;

  if (!PERMISSIBLE_FREE_MODELS.has(configuredModel)) {
    return buildFailedTextBatchResult(
      input,
      configuredModel,
      'BILLING_ERROR',
      [],
      `[BILLING_POLICY_VIOLATION] Model '${configuredModel}' is not on the permissible Gemini Developer API Free Tier allowlist.`
    );
  }
  const billingStatus = verifyDeveloperApiFreeTier({
    apiKeyPresent: Boolean(apiKey),
    developerApiProjectTier: projectTier,
    hasGoogleAiProSubscription: Boolean(options?.hasGoogleAiProSubscription),
    modelName: configuredModel,
  });
  const billingGate = enforceBillingGate(billingStatus);
  if (!billingGate.permitted) {
    const reasonMsg = redactApiKeyFromMessage(
      billingGate.reason || 'Live Gemini Text-Only call blocked by zero-cost billing safeguard policy.'
    );
    return buildFailedTextBatchResult(
      input,
      configuredModel,
      'BILLING_ERROR',
      [
        {
          attemptNumber: 1,
          model: configuredModel,
          status: 'BILLING_ERROR',
          promptTokens: 0,
          candidatesTokens: 0,
          thinkingTokens: 0,
          totalTokens: 0,
          estimatedMarketValueUsd: 0,
          payableCostUsd: 0,
          costUsd: 0,
          latencyMs: 0,
          error: reasonMsg,
        },
      ],
      reasonMsg
    );
  }

  const attempts: BatchAttemptRecord[] = [];
  let attempt = 0;
  let lastError: any = null;
  let lastQuotaKind: GeminiErrorKind | null = null;
  let lastRecommendedPauseStatus: 'PAUSED_RETRY' | 'PAUSED_QUOTA' | 'FAILED' | null = null;
  let lastRetryAfterMs: number | null = null;
  let hardQuotaOrBillingHalt = false;

  while (attempt <= maxRetries && !hardQuotaOrBillingHalt) {
    attempt++;
    const t0 = Date.now();
    try {
      const url = `https://generativelanguage.googleapis.com/v1beta/models/${encodeURIComponent(configuredModel)}:generateContent`;
      assertGoogleGeminiOnlyEndpoint(url);

      const defaultTimeoutMs = 45_000;
      const effectiveTimeoutMs =
        typeof options?.requestTimeoutMs === 'number' &&
        Number.isFinite(options.requestTimeoutMs) &&
        options.requestTimeoutMs > 0
          ? Math.min(defaultTimeoutMs, Math.max(5000, Math.trunc(options.requestTimeoutMs)))
          : defaultTimeoutMs;

      const response = await fetch(url, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'x-goog-api-key': apiKey,
        },
        body: JSON.stringify(payload),
        signal: AbortSignal.timeout(effectiveTimeoutMs),
      });

      const latencyMs = Date.now() - t0;

      if (!response.ok) {
        const errBody = await response.json().catch(() => null);
        const rawErrMsg = errBody?.error?.message || `HTTP ${response.status}`;
        const errMsg = redactApiKeyFromMessage(rawErrMsg);
        const retryAfterHeader =
          typeof response.headers?.get === 'function' ? response.headers.get('retry-after') : null;
        const retryAfterMs = parseGeminiRetryAfterMs(retryAfterHeader, errBody, errMsg);
        const quotaClass = classifyGeminiQuotaError(response.status, errMsg, retryAfterMs);
        lastError = new Error(`[${configuredModel}] ${quotaClass.userMessage}`);
        lastQuotaKind = quotaClass.kind;
        lastRecommendedPauseStatus = quotaClass.recommendedPauseStatus;
        lastRetryAfterMs = quotaClass.recommendedRetryAfterMs ?? retryAfterMs;

        const failUsage = errBody?.usageMetadata || {};
        const failPromptTokens = failUsage.promptTokenCount || 0;
        const failCandidatesTokens = failUsage.candidatesTokenCount || 0;
        const failThinkingTokens = failUsage.thoughtsTokenCount || 0;
        const failTotalTokens =
          failUsage.totalTokenCount || failPromptTokens + failCandidatesTokens + failThinkingTokens;
        const failMarketValue = calculateTokenCost(
          configuredModel,
          failPromptTokens,
          failCandidatesTokens,
          failThinkingTokens,
          options?.pricingTable
        );

        attempts.push({
          attemptNumber: attempts.length + 1,
          model: configuredModel,
          status:
            quotaClass.kind === 'BILLING_REQUIRED' ||
            quotaClass.kind === 'MODEL_UNAVAILABLE_ON_FREE_TIER'
              ? 'BILLING_ERROR'
              : quotaClass.kind === 'MODEL_OVERLOADED' || response.status === 503
                ? 'UNAVAILABLE'
                : response.status === 429 ||
                    quotaClass.kind === 'RPM_RATE_LIMIT' ||
                    quotaClass.kind === 'TPM_RATE_LIMIT' ||
                    quotaClass.kind === 'HARD_QUOTA_EXHAUSTED'
                  ? 'RATE_LIMITED'
                  : 'FAILED',
          promptTokens: failPromptTokens,
          candidatesTokens: failCandidatesTokens,
          thinkingTokens: failThinkingTokens,
          totalTokens: failTotalTokens,
          estimatedMarketValueUsd: failMarketValue,
          payableCostUsd: 0.0,
          costUsd: failMarketValue,
          latencyMs,
          error: quotaClass.userMessage,
        });

        if (
          quotaClass.kind === 'BILLING_REQUIRED' ||
          quotaClass.kind === 'MODEL_UNAVAILABLE_ON_FREE_TIER' ||
          quotaClass.kind === 'HARD_QUOTA_EXHAUSTED' ||
          quotaClass.kind === 'AUTH_OR_PERMISSION_ERROR'
        ) {
          hardQuotaOrBillingHalt = true;
          break;
        }

        if (quotaClass.retryable) {
          const MAX_IN_INVOCATION_WAIT_MS = 15_000;
          if (typeof retryAfterMs === 'number' && retryAfterMs > MAX_IN_INVOCATION_WAIT_MS) {
            hardQuotaOrBillingHalt = true;
            break;
          }
          if (attempt <= maxRetries) {
            const backoffMs = computeBackoffWithJitterMs(attempt, {
              baseMs: 2500,
              maxMs: MAX_IN_INVOCATION_WAIT_MS,
              retryAfterMs,
              jitterMs: 750,
            });
            if (
              typeof options?.requestTimeoutMs === 'number' &&
              Number.isFinite(options.requestTimeoutMs) &&
              Date.now() - t0 + backoffMs >= effectiveTimeoutMs
            ) {
              hardQuotaOrBillingHalt = true;
              break;
            }
            await new Promise(r => setTimeout(r, backoffMs));
            continue;
          }
        }
        break;
      }

      const resData = await response.json();
      const candidate = resData.candidates?.[0];
      const finishReason: string = candidate?.finishReason || 'STOP';
      const rawJsonText = candidate?.content?.parts?.[0]?.text;
      const usage = resData.usageMetadata || {};
      const promptTokens = usage.promptTokenCount || 0;
      const candidatesTokens = usage.candidatesTokenCount || 0;
      const thinkingTokens = usage.thoughtsTokenCount || 0;
      const totalTokens = usage.totalTokenCount || promptTokens + candidatesTokens + thinkingTokens;
      const estimatedMarketValue = calculateTokenCost(
        configuredModel,
        promptTokens,
        candidatesTokens,
        thinkingTokens,
        options?.pricingTable
      );

      if (finishReason === 'MAX_TOKENS') {
        attempts.push({
          attemptNumber: attempts.length + 1,
          model: configuredModel,
          status: 'MAX_TOKENS_TRUNCATED',
          promptTokens,
          candidatesTokens,
          thinkingTokens,
          totalTokens,
          estimatedMarketValueUsd: estimatedMarketValue,
          payableCostUsd: 0.0,
          costUsd: estimatedMarketValue,
          latencyMs,
          error: 'Text-only output hit MAX_TOKENS limit; batch must be bisected.',
        });
        return buildFailedTextBatchResult(
          input,
          configuredModel,
          'TRUNCATED_NEEDS_BISECTION',
          attempts,
          'Text-only output hit MAX_TOKENS limit; batch must be bisected.',
          { finishReason: 'MAX_TOKENS' }
        );
      }

      if (!rawJsonText || !String(rawJsonText).trim()) {
        const emptyClass = classifyEmptyGeminiCandidate(resData, configuredModel, input.batchIndex, pageNumbers);
        attempts.push({
          attemptNumber: attempts.length + 1,
          model: configuredModel,
          status: emptyClass.shouldBisect ? 'MAX_TOKENS_TRUNCATED' : 'FAILED',
          promptTokens,
          candidatesTokens,
          thinkingTokens,
          totalTokens,
          estimatedMarketValueUsd: estimatedMarketValue,
          payableCostUsd: 0.0,
          costUsd: estimatedMarketValue,
          latencyMs,
          error: emptyClass.userMessage,
        });
        if (emptyClass.shouldBisect) {
          return buildFailedTextBatchResult(
            input,
            configuredModel,
            'TRUNCATED_NEEDS_BISECTION',
            attempts,
            emptyClass.userMessage,
            { finishReason: emptyClass.finishReason }
          );
        }
        if (emptyClass.kind === 'RECITATION_SINGLE_PAGE') {
          return buildFailedTextBatchResult(
            input,
            configuredModel,
            'RECITATION_SINGLE_PAGE',
            attempts,
            emptyClass.userMessage,
            { finishReason: emptyClass.finishReason }
          );
        }
        return buildFailedTextBatchResult(input, configuredModel, 'FAILED', attempts, emptyClass.userMessage, {
          finishReason: emptyClass.finishReason,
        });
      }

      let parsedJson: any = null;
      try {
        parsedJson = JSON.parse(rawJsonText.trim());
      } catch {
        try {
          parsedJson = tryRepairJson(rawJsonText.trim());
        } catch {
          parsedJson = null;
        }
      }

      const validation = validateTextOnlyExtractionSchema(parsedJson, pageNumbers, extractionMethod);
      attempts.push({
        attemptNumber: attempts.length + 1,
        model: configuredModel,
        status: 'SUCCEEDED',
        promptTokens,
        candidatesTokens,
        thinkingTokens,
        totalTokens,
        estimatedMarketValueUsd: estimatedMarketValue,
        payableCostUsd: 0.0,
        costUsd: estimatedMarketValue,
        latencyMs,
        error: validation.malformed ? validation.escalationReason : null,
      });

      const aggregatedPromptTokens = attempts.reduce((acc, a) => acc + a.promptTokens, 0);
      const aggregatedCandidatesTokens = attempts.reduce((acc, a) => acc + a.candidatesTokens, 0);
      const aggregatedThinkingTokens = attempts.reduce((acc, a) => acc + a.thinkingTokens, 0);
      const aggregatedTotalTokens = attempts.reduce((acc, a) => acc + a.totalTokens, 0);
      const aggregatedMarketValue = attempts.reduce((acc, a) => acc + a.estimatedMarketValueUsd, 0);
      const aggregatedLatencyMs = attempts.reduce((acc, a) => acc + a.latencyMs, 0);

      if (validation.malformed || validation.needsVisionEscalation) {
        return {
          batchIndex: input.batchIndex,
          startPage: input.startPage,
          endPage: input.endPage,
          pageNumbers,
          modelUsed: configuredModel,
          finishReason,
          pages_processed: validation.pagesProcessed,
          structural_anchors: validation.structuralAnchors,
          structured_tables: validation.structuredTables,
          extracted_clauses: validation.extractedClauses,
          needs_vision_escalation: true,
          escalation_reason: validation.escalationReason,
          escalation_pages:
            validation.escalationPages.length > 0 ? validation.escalationPages : [...pageNumbers],
          malformed_output: validation.malformed,
          token_metrics: {
            promptTokenCount: aggregatedPromptTokens,
            candidatesTokenCount: aggregatedCandidatesTokens,
            thinkingTokenCount: aggregatedThinkingTokens,
            totalTokenCount: aggregatedTotalTokens,
            estimatedMarketValueUsd: aggregatedMarketValue,
            payableCostUsd: 0.0,
            costUsd: aggregatedMarketValue,
            latencyMs: aggregatedLatencyMs,
          },
          attempts,
          status: 'NEEDS_VISION_ESCALATION',
          extractionMethod,
          errorMessage: validation.escalationReason,
        };
      }

      return {
        batchIndex: input.batchIndex,
        startPage: input.startPage,
        endPage: input.endPage,
        pageNumbers,
        modelUsed: configuredModel,
        finishReason,
        pages_processed: validation.pagesProcessed,
        structural_anchors: validation.structuralAnchors,
        structured_tables: validation.structuredTables,
        extracted_clauses: validation.extractedClauses,
        needs_vision_escalation: false,
        escalation_reason: null,
        escalation_pages: [],
        malformed_output: false,
        token_metrics: {
          promptTokenCount: aggregatedPromptTokens,
          candidatesTokenCount: aggregatedCandidatesTokens,
          thinkingTokenCount: aggregatedThinkingTokens,
          totalTokenCount: aggregatedTotalTokens,
          estimatedMarketValueUsd: aggregatedMarketValue,
          payableCostUsd: 0.0,
          costUsd: aggregatedMarketValue,
          latencyMs: aggregatedLatencyMs,
        },
        attempts,
        status: 'SUCCESS',
        extractionMethod,
        errorMessage: validation.errors.length > 0 ? validation.errors.join('; ') : null,
      };
    } catch (err: any) {
      lastError = err;
      const latencyMs = Date.now() - t0;
      const isTimeoutErr =
        err?.name === 'TimeoutError' ||
        err?.name === 'AbortError' ||
        /timeout|aborted/i.test(String(err?.message || ''));
      attempts.push({
        attemptNumber: attempts.length + 1,
        model: configuredModel,
        status: isTimeoutErr ? 'UNAVAILABLE' : 'FAILED',
        promptTokens: 0,
        candidatesTokens: 0,
        thinkingTokens: 0,
        totalTokens: 0,
        estimatedMarketValueUsd: 0,
        payableCostUsd: 0.0,
        costUsd: 0,
        latencyMs,
        error: redactApiKeyFromMessage(err?.message || String(err)),
      });
      if (isTimeoutErr) {
        return buildFailedTextBatchResult(
          input,
          configuredModel,
          'TIMEOUT_RETRYABLE',
          attempts,
          redactApiKeyFromMessage(err?.message || 'Text-only Gemini request timed out.'),
          {
            quotaKind: 'TRANSIENT_RATE_LIMIT',
            recommendedPauseStatus: 'PAUSED_RETRY',
          }
        );
      }
      if (attempt <= maxRetries) {
        await new Promise(r => setTimeout(r, 1500 * attempt));
      }
    }
  }

  const finalStatus = attempts.some(a => a.status === 'BILLING_ERROR')
    ? 'BILLING_ERROR'
    : attempts.some(a => a.status === 'RATE_LIMITED' || a.status === 'UNAVAILABLE')
      ? 'RATE_LIMITED'
      : 'FAILED';
  return buildFailedTextBatchResult(
    input,
    configuredModel,
    finalStatus,
    attempts,
    redactApiKeyFromMessage(lastError?.message || 'Gemini Text-Only execution failed for batch.'),
    {
      quotaKind: lastQuotaKind,
      recommendedPauseStatus: lastRecommendedPauseStatus,
      recommendedRetryAfterMs: lastRetryAfterMs,
    }
  );
}

// ─── PAGE INPUT BUILDER FOR TEXT-ONLY DISPATCH ───────────────────────────────

export function buildTextOnlyBatchInputFromIntelligence(params: {
  batchSpec: CheckpointBatchRecord;
  intelligenceByPage: Map<number, PageIntelligenceRecord>;
  completedPagesSet?: Set<number>;
}): TextOnlyBatchInput {
  const { batchSpec, intelligenceByPage, completedPagesSet } = params;
  const pages: TextOnlyPagePayload[] = batchSpec.pageNumbers.map(pageNumber => {
    const rec = intelligenceByPage.get(pageNumber);
    const relatedSummaries: string[] = [];
    if (rec) {
      for (const refPg of rec.referencedPageNumbers.slice(0, 3)) {
        const refRec = intelligenceByPage.get(refPg);
        if (refRec) {
          relatedSummaries.push(`Page ${refPg} (${refRec.heading || refRec.ledgerStatus}): ${refRec.textPreview}`);
        }
      }
    }
    return {
      pageNumber,
      bodyText: rec?.bodyText || '',
      heading: rec?.heading ?? null,
      sectionTitles: rec?.sectionTitles ?? [],
      contextReasons: rec?.contextReasons ?? [],
      crossReferences: rec?.crossReferences ?? [],
      referencedPageNumbers: rec?.referencedPageNumbers ?? [],
      tableReferences:
        rec && (rec.hasTableSignals || rec.tableContinuationMarker)
          ? [`Page ${pageNumber} table context`]
          : [],
      linkedCorrigendaPages: batchSpec.linkedCorrigendaPages ?? [],
      relatedContextSummaries: relatedSummaries,
      isAlreadyExtractedOverlap:
        Boolean(completedPagesSet?.has(pageNumber)) && batchSpec.overlapPages.includes(pageNumber),
    };
  });

  return {
    batchIndex: batchSpec.batchIndex,
    pageNumbers: [...batchSpec.pageNumbers],
    startPage: batchSpec.startPage,
    endPage: batchSpec.endPage,
    overlapPages: [...batchSpec.overlapPages],
    linkedCorrigendaPages: batchSpec.linkedCorrigendaPages ? [...batchSpec.linkedCorrigendaPages] : [],
    pages,
  };
}

// ─── CRITERIA CONSOLIDATION & CORRIGENDUM AMENDMENT RESOLUTION ────────────────

/**
 * Consolidates clauses, anchors, and multi-page tables across both Text-Only and Vision batches:
 *  - Deduplicates overlapping pages safely (`reconcileClauses`)
 *  - Marks superseded base requirements with `SUPERSEDED_BY_CORRIGENDUM` and `superseded_by_page`
 *    while RETAINING the original requirement and its original `source_page` & provenance
 *  - Sorts final criteria strictly: `FINANCIAL` -> `TECHNICAL` -> `OTHERS`
 */
export function consolidateHybridCriteria(state: ExtractionCheckpointState): HybridConsolidatedResult {
  const rawClauses = (state.extractedClauses || []) as Array<Record<string, any>>;
  const rawAnchors = (state.extractedAnchors || []) as ExtractedAnchorItem[];
  const rawTables = (state.extractedTables || []) as Array<ExtractedTableItem & { _batchIndex: number }>;

  const batchMethodByIdx = new Map<number, BatchExtractionMethod>();
  for (const b of state.batches) {
    if (b.extractionMethod) batchMethodByIdx.set(b.batchIndex, b.extractionMethod);
  }

  const normalizedInputs: HybridClauseRecord[] = rawClauses.map((c, idx) => {
    const critType: CriterionType = VALID_CRITERION_TYPES.has(c.criterion_type) ? c.criterion_type : 'OTHERS';
    const method: BatchExtractionMethod =
      c.extraction_method || batchMethodByIdx.get(Number(c._batchIndex)) || 'GEMINI_VISION';
    const rawReqStatus = String(c.requirement_status || '').toUpperCase();
    const reqStatus: HybridClauseRecord['requirement_status'] =
      rawReqStatus === 'MANDATORY' || rawReqStatus === 'OPTIONAL' || rawReqStatus === 'NOT_SPECIFIED'
        ? rawReqStatus
        : c.materiality === 'INFORMATIONAL'
          ? 'NOT_SPECIFIED'
          : 'MANDATORY';

    return {
      criterion_id:
        typeof c.criterion_id === 'string' && c.criterion_id.trim()
          ? c.criterion_id
          : `${critType.slice(0, 3)}_P${Number(c.source_page) || 1}_${idx + 1}`,
      criterion_type: critType,
      clause_number: typeof c.clause_number === 'string' ? c.clause_number : null,
      source_page: Number(c.source_page) || 1,
      verbatim_quote: String(c.verbatim_quote || ''),
      summary: String(c.summary || ''),
      requirement_status: reqStatus,
      materiality: VALID_MATERIALITIES.has(c.materiality) ? c.materiality : 'MANDATORY',
      parameter_key: typeof c.parameter_key === 'string' ? c.parameter_key : null,
      extracted_numeric_value:
        typeof c.extracted_numeric_value === 'number' ? c.extracted_numeric_value : null,
      extracted_unit: typeof c.extracted_unit === 'string' ? c.extracted_unit : null,
      required_period: typeof c.required_period === 'string' ? c.required_period : null,
      reference_period: typeof c.reference_period === 'string' ? c.reference_period : null,
      measurement_conditions: typeof c.measurement_conditions === 'string' ? c.measurement_conditions : null,
      confidence: typeof c.confidence === 'number' ? c.confidence : 0.85,
      taxonomy_group: typeof c.taxonomy_group === 'string' ? c.taxonomy_group : null,
      alternative_group_id: typeof c.alternative_group_id === 'string' ? c.alternative_group_id : null,
      table_identifier: typeof c.table_identifier === 'string' ? c.table_identifier : null,
      table_cell_address: typeof c.table_cell_address === 'string' ? c.table_cell_address : null,
      cross_references: Array.isArray(c.cross_references) ? c.cross_references : [],
      table_references: Array.isArray(c.table_references) ? c.table_references : [],
      review_status:
        c.review_status === 'NEEDS_VISION_ESCALATION' || c.review_status === 'NEEDS_REVIEW'
          ? c.review_status
          : 'VERIFIED',
      extraction_method: method,
      is_addendum: Boolean(c.is_addendum),
      corrigendum_sequence:
        typeof c.corrigendum_sequence === 'number' ? c.corrigendum_sequence : null,
      supersedes_clause_number:
        typeof c.supersedes_clause_number === 'string' ? c.supersedes_clause_number : null,
    };
  });

  const dedupedClauses = reconcileClauses([], normalizedInputs) as HybridClauseRecord[];
  const conflictInputs: ConflictClauseInput[] = dedupedClauses.map((c, idx) => ({
    id: `${c.criterion_id}__${idx}`,
    criterionType: c.criterion_type,
    parameterKey: c.parameter_key,
    clauseNumber: c.clause_number,
    sourcePage: c.source_page,
    title: c.summary,
    summary: c.summary,
    verbatimQuote: c.verbatim_quote,
    extractedNumericValue: c.extracted_numeric_value,
    extractedUnit: c.extracted_unit,
    alternativeGroupId: c.alternative_group_id,
    isAddendum: c.is_addendum,
    corrigendumSequence: c.corrigendum_sequence,
  }));

  const conflictReport = detectCrossPageConflicts(conflictInputs);

  const supersededMap = new Map<string, number>();
  const activeAmendmentIds = new Set<string>();
  const unresolvedIds = new Set<string>();

  for (const ov of conflictReport.corrigendumOverrides) {
    if (ov.effectiveClause?.id) {
      activeAmendmentIds.add(ov.effectiveClause.id);
      for (const sup of ov.supersededClauses) {
        if (sup.id) supersededMap.set(sup.id, ov.effectiveClause.sourcePage);
      }
    }
  }
  for (const conf of conflictReport.unresolvedConflicts) {
    for (const cl of conf.clauses) {
      if (cl.id) unresolvedIds.add(cl.id);
    }
  }

  const annotatedClauses: HybridClauseRecord[] = dedupedClauses.map((c, idx) => {
    const cid = `${c.criterion_id}__${idx}`;
    const supersededByPage = supersededMap.get(cid) ?? null;
    const amendmentStatus: HybridClauseRecord['amendment_status'] = supersededByPage
      ? 'SUPERSEDED_BY_CORRIGENDUM'
      : activeAmendmentIds.has(cid)
        ? 'ACTIVE_AMENDMENT'
        : unresolvedIds.has(cid)
          ? 'CONFLICT_NEEDS_REVIEW'
          : 'ACTIVE';
    return {
      ...c,
      amendment_status: amendmentStatus,
      superseded_by_page: supersededByPage,
      review_status: unresolvedIds.has(cid) ? 'NEEDS_REVIEW' : c.review_status,
    };
  });

  const categoryOrder: Record<CriterionType, number> = {
    FINANCIAL: 1,
    TECHNICAL: 2,
    OTHERS: 3,
  };
  annotatedClauses.sort((a, b) => {
    const catDiff = categoryOrder[a.criterion_type] - categoryOrder[b.criterion_type];
    if (catDiff !== 0) return catDiff;
    return a.source_page - b.source_page;
  });

  const dedupedAnchors = reconcileAnchors([], rawAnchors);
  const overlapPages = Array.from(new Set(state.batches.flatMap(b => b.overlapPages || [])));
  const reconstructedTables = reconstructTablesFromVision(rawTables, overlapPages);

  return {
    clauses: annotatedClauses,
    anchors: dedupedAnchors,
    reconstructedTables,
    tableQualitySummary: {
      totalTables: reconstructedTables.length,
      reliableTables: reconstructedTables.filter(t => t.qualityReport?.reliabilityStatus === 'RELIABLE').length,
      needsReviewTables: reconstructedTables.filter(t => t.qualityReport?.reliabilityStatus === 'NEEDS_REVIEW').length,
      unreliableTables: reconstructedTables.filter(t => t.qualityReport?.reliabilityStatus === 'UNRELIABLE').length,
      multiPageTables: reconstructedTables.filter(t => t.isMultiPage).length,
    },
    conflictReport,
  };
}

// ─── PDF SLICING HELPER ──────────────────────────────────────────────────────

async function slicePagesForVisionStep(
  pdfBuffer: Buffer,
  loadedDoc: PDFDocument | null,
  pageNumbers: number[],
  totalPages: number
): Promise<{ slicedBuffer: Buffer; doc: PDFDocument | null }> {
  if (loadedDoc && typeof loadedDoc.copyPages === 'function') {
    const sourceTotalPages = loadedDoc.getPageCount();
    const uniqueValid = Array.from(new Set(pageNumbers.map(n => Math.trunc(Number(n)))))
      .filter(n => n >= 1 && n <= sourceTotalPages)
      .sort((a, b) => a - b);
    if (uniqueValid.length > 0) {
      const outDoc = await PDFDocument.create();
      const copied = await outDoc.copyPages(
        loadedDoc,
        uniqueValid.map(p => p - 1)
      );
      for (const pg of copied) outDoc.addPage(pg);
      const saved = await outDoc.save();
      return { slicedBuffer: Buffer.from(saved), doc: loadedDoc };
    }
  }

  if (pdfBuffer && pdfBuffer.byteLength > 0 && pageNumbers.length > 0) {
    try {
      const src = await PDFDocument.load(pdfBuffer, { ignoreEncryption: true });
      const res = await slicePdfPagesPureJs(pdfBuffer, pageNumbers);
      return { slicedBuffer: res.slicedBuffer, doc: src };
    } catch {
      // Allow synthetic offline buffers (non-PDF unit test fixtures) to pass directly to custom Vision mock
      return { slicedBuffer: pdfBuffer, doc: null };
    }
  }
  return { slicedBuffer: pdfBuffer || Buffer.alloc(0), doc: loadedDoc };
}

// ─── D4.4.47-READY SINGLE-BATCH HYBRID STEP EXECUTOR ─────────────────────────

export interface SingleHybridBatchStepParams {
  pdfBuffer: Buffer;
  preloadedPdfDoc?: PDFDocument | null;
  checkpointState: ExtractionCheckpointState;
  batchIndex: number;
  intelligenceByPage?: Map<number, PageIntelligenceRecord>;
  checkpointStore: ExtractionCheckpointStore;
  options?: HybridExtractionOptions;
  bisectedSoFarInInvocation?: number;
  invocationStartedAtMs?: number;
  maxInvocationDurationMs?: number;
}

/**
 * Executes a single hybrid batch step (`TEXT_ONLY_SEMANTIC` or `VISION_MULTIMODAL`),
 * durably updates & saves the checkpoint, and handles RECITATION, Timeouts, Quota 429/503,
 * Malformed Output, and Text->Vision escalation without duplicating completed work.
 *
 * Designed cleanly so D4.4.47 durable orchestration (e.g. Inngest `step.run`) can invoke it per batch.
 */
export async function executeSingleHybridBatchStep(
  params: SingleHybridBatchStepParams
): Promise<HybridBatchStepResult> {
  const { checkpointStore, options } = params;
  let state = params.checkpointState;
  const bisectedSoFar = params.bisectedSoFarInInvocation ?? 0;

  const batchSpec = state.batches.find(b => b.batchIndex === params.batchIndex);
  if (!batchSpec) {
    throw new Error(`[HYBRID_ENGINE] Unknown batchIndex ${params.batchIndex}`);
  }

  // Missing `batchMode` on legacy checkpoints strictly defaults to `VISION_MULTIMODAL`
  const resolvedMode: IntelligentBatchMode = batchSpec.batchMode ?? 'VISION_MULTIMODAL';

  if (batchSpec.status === 'COMPLETED') {
    const cov = evaluateCheckpointCoverage(state);
    return {
      batchIndex: batchSpec.batchIndex,
      pageNumbers: [...batchSpec.pageNumbers],
      executedMode: resolvedMode,
      outcome: 'CHECKPOINT_REUSED',
      shouldPauseInvocation: false,
      pauseReason: null,
      retryAfterMs: null,
      bisectionsAdded: 0,
      escalatedToVision: false,
      callsMade: 0,
      retriesUsed: 0,
      clausesAdded: 0,
      tablesAdded: 0,
      updatedState: state,
      coverage: cov,
    };
  }

  const completedPagesSet = new Set<number>(
    state.batches
      .filter(b => b.status === 'COMPLETED')
      .flatMap(b => b.pageNumbers)
      .filter(p => {
        const d = state.pageDispositions[p];
        return (
          d === 'RELEVANT' ||
          d === 'REVIEWED_NO_CRITERIA' ||
          d === 'NEEDS_REVIEW' ||
          d === 'FAILED_UNREADABLE'
        );
      })
  );

  // Duplicate-submission guard: reuse if every page in this batch is already covered by COMPLETED batches
  if (batchSpec.pageNumbers.length > 0 && batchSpec.pageNumbers.every(p => completedPagesSet.has(p))) {
    state = recordBatchSuccess(state, batchSpec.batchIndex, {
      modelUsed: 'checkpoint-reused',
      extractionMethod: 'CHECKPOINT_REUSED',
      pagesProcessed: [],
      clauses: [],
      tables: [],
      anchors: [],
      promptTokens: 0,
      outputTokens: 0,
      thinkingTokens: 0,
    });
    await checkpointStore.save(state);
    options?.progressTracker?.recordBatchComplete(
      batchSpec.batchIndex,
      batchSpec.pageNumbers,
      `Reused checkpoint coverage for pages [${batchSpec.pageNumbers.join(', ')}]`
    );
    return {
      batchIndex: batchSpec.batchIndex,
      pageNumbers: [...batchSpec.pageNumbers],
      executedMode: resolvedMode,
      outcome: 'CHECKPOINT_REUSED',
      shouldPauseInvocation: false,
      pauseReason: null,
      retryAfterMs: null,
      bisectionsAdded: 0,
      escalatedToVision: false,
      callsMade: 0,
      retriesUsed: 0,
      clausesAdded: 0,
      tablesAdded: 0,
      updatedState: state,
      coverage: evaluateCheckpointCoverage(state),
    };
  }

  options?.progressTracker?.startBatch(batchSpec.batchIndex, batchSpec.pageNumbers);

  const computeRemainingTimeout = (): number | undefined => {
    if (options?.requestTimeoutMs !== undefined) return options.requestTimeoutMs;
    if (
      typeof params.maxInvocationDurationMs === 'number' &&
      Number.isFinite(params.maxInvocationDurationMs) &&
      typeof params.invocationStartedAtMs === 'number'
    ) {
      return Math.max(5000, params.maxInvocationDurationMs - (Date.now() - params.invocationStartedAtMs));
    }
    return undefined;
  };

  let callsMade = 0;
  let retriesUsed = 0;
  let escalatedToVision = false;
  let textResult: TextOnlyBatchResult | undefined;
  let currentMode: IntelligentBatchMode = resolvedMode;

  // ── PATH A: TEXT_ONLY_SEMANTIC ─────────────────────────────────────────────
  if (currentMode === 'TEXT_ONLY_SEMANTIC') {
    const intelligenceByPage = params.intelligenceByPage ?? new Map<number, PageIntelligenceRecord>();
    const textInput = buildTextOnlyBatchInputFromIntelligence({
      batchSpec,
      intelligenceByPage,
      completedPagesSet,
    });

    textResult = await extractBatchWithGeminiTextOnly(textInput, {
      apiKey: options?.apiKey,
      modelName: options?.modelName,
      developerApiProjectTier: options?.developerApiProjectTier,
      hasGoogleAiProSubscription: options?.hasGoogleAiProSubscription,
      pricingTable: options?.pricingTable,
      maxOutputTokens: options?.maxOutputTokens,
      temperature: options?.temperature,
      maxRetries: options?.maxRetries,
      requestTimeoutMs: computeRemainingTimeout(),
      promptMode: options?.promptMode,
      customTextBatchExecutor: options?.customTextBatchExecutor,
    });
    callsMade += Math.max(1, textResult.attempts.length);
    retriesUsed += Math.max(0, textResult.attempts.length - 1);

    if (textResult.status === 'SUCCESS') {
      state = recordBatchSuccess(state, batchSpec.batchIndex, {
        modelUsed: textResult.modelUsed,
        extractionMethod: textResult.extractionMethod,
        pagesProcessed: textResult.pages_processed,
        clauses: textResult.extracted_clauses,
        tables: textResult.structured_tables,
        anchors: textResult.structural_anchors,
        promptTokens: textResult.token_metrics.promptTokenCount,
        outputTokens: textResult.token_metrics.candidatesTokenCount,
        thinkingTokens: textResult.token_metrics.thinkingTokenCount,
      });
      await checkpointStore.save(state);
      options?.progressTracker?.recordBatchComplete(batchSpec.batchIndex, batchSpec.pageNumbers);
      return {
        batchIndex: batchSpec.batchIndex,
        pageNumbers: [...batchSpec.pageNumbers],
        executedMode: 'TEXT_ONLY_SEMANTIC',
        outcome: 'COMPLETED',
        shouldPauseInvocation: false,
        pauseReason: null,
        retryAfterMs: null,
        bisectionsAdded: 0,
        escalatedToVision: false,
        callsMade,
        retriesUsed,
        clausesAdded: textResult.extracted_clauses.length,
        tablesAdded: textResult.structured_tables.length,
        updatedState: state,
        coverage: evaluateCheckpointCoverage(state),
        textResult,
      };
    }

    // Text-Only Output Truncated / Multi-Page RECITATION / Multi-Page Empty Candidate -> Bisect
    if (textResult.status === 'TRUNCATED_NEEDS_BISECTION') {
      if (batchSpec.pageNumbers.length > 1 && bisectedSoFar < MAX_BISECTIONS_PER_INVOCATION) {
        state = bisectBatchInCheckpoint(state, batchSpec.batchIndex);
        await checkpointStore.save(state);
        options?.progressTracker?.setTotalBatches(state.batches.length);
        options?.progressTracker?.recordBatchRetry(
          batchSpec.batchIndex,
          batchSpec.pageNumbers,
          textResult.errorMessage || 'Text-only batch truncated / RECITATION; bisected.'
        );
        return {
          batchIndex: batchSpec.batchIndex,
          pageNumbers: [...batchSpec.pageNumbers],
          executedMode: 'TEXT_ONLY_SEMANTIC',
          outcome: 'BISECTED',
          shouldPauseInvocation: false,
          pauseReason: null,
          retryAfterMs: null,
          bisectionsAdded: 1,
          escalatedToVision: false,
          callsMade,
          retriesUsed,
          clausesAdded: 0,
          tablesAdded: 0,
          updatedState: state,
          coverage: evaluateCheckpointCoverage(state),
          textResult,
        };
      }
      if (batchSpec.pageNumbers.length > 1) {
        const deferMsg = `Text batch [p.${batchSpec.startPage}-${batchSpec.endPage}] reached per-invocation bisection limit (${MAX_BISECTIONS_PER_INVOCATION}); deferred as RETRY_PENDING.`;
        state = recordBatchTransientPause(state, batchSpec.batchIndex, deferMsg);
        await checkpointStore.save(state);
        options?.progressTracker?.recordBatchFailure(batchSpec.batchIndex, batchSpec.pageNumbers, deferMsg, 'PAUSED');
        return {
          batchIndex: batchSpec.batchIndex,
          pageNumbers: [...batchSpec.pageNumbers],
          executedMode: 'TEXT_ONLY_SEMANTIC',
          outcome: 'PAUSED_RETRY',
          shouldPauseInvocation: true,
          pauseReason: deferMsg,
          retryAfterMs: null,
          bisectionsAdded: 0,
          escalatedToVision: false,
          callsMade,
          retriesUsed,
          clausesAdded: 0,
          tablesAdded: 0,
          updatedState: state,
          coverage: evaluateCheckpointCoverage(state),
          textResult,
        };
      }
    }

    // Text-Only Single-Page RECITATION -> Try ONE paraphrased text prompt (NEVER resend identical prompt)
    if (textResult.status === 'RECITATION_SINGLE_PAGE') {
      const targetPage = batchSpec.pageNumbers[0] ?? batchSpec.startPage;
      const paraResult = await extractBatchWithGeminiTextOnly(textInput, {
        apiKey: options?.apiKey,
        modelName: options?.modelName,
        developerApiProjectTier: options?.developerApiProjectTier,
        hasGoogleAiProSubscription: options?.hasGoogleAiProSubscription,
        pricingTable: options?.pricingTable,
        maxOutputTokens: options?.maxOutputTokens,
        temperature: options?.temperature,
        maxRetries: 0,
        requestTimeoutMs: computeRemainingTimeout(),
        promptMode: 'RECITATION_PARAPHRASED',
        customTextBatchExecutor: options?.customTextBatchExecutor,
      });
      callsMade += Math.max(1, paraResult.attempts.length);
      retriesUsed += 1;

      if (paraResult.status === 'SUCCESS') {
        state = recordBatchSuccess(state, batchSpec.batchIndex, {
          modelUsed: paraResult.modelUsed,
          extractionMethod: 'GEMINI_TEXT_PARAPHRASED',
          pagesProcessed: paraResult.pages_processed,
          clauses: paraResult.extracted_clauses,
          tables: paraResult.structured_tables,
          anchors: paraResult.structural_anchors,
          promptTokens:
            textResult.token_metrics.promptTokenCount + paraResult.token_metrics.promptTokenCount,
          outputTokens:
            textResult.token_metrics.candidatesTokenCount + paraResult.token_metrics.candidatesTokenCount,
          thinkingTokens:
            textResult.token_metrics.thinkingTokenCount + paraResult.token_metrics.thinkingTokenCount,
        });
        await checkpointStore.save(state);
        options?.progressTracker?.recordBatchComplete(
          batchSpec.batchIndex,
          batchSpec.pageNumbers,
          `Recovered page ${targetPage} via GEMINI_TEXT_PARAPHRASED after text RECITATION`
        );
        return {
          batchIndex: batchSpec.batchIndex,
          pageNumbers: [...batchSpec.pageNumbers],
          executedMode: 'TEXT_ONLY_SEMANTIC',
          outcome: 'COMPLETED',
          shouldPauseInvocation: false,
          pauseReason: null,
          retryAfterMs: null,
          bisectionsAdded: 0,
          escalatedToVision: false,
          callsMade,
          retriesUsed,
          clausesAdded: paraResult.extracted_clauses.length,
          tablesAdded: paraResult.structured_tables.length,
          updatedState: state,
          coverage: evaluateCheckpointCoverage(state),
          textResult: paraResult,
        };
      }

      if (paraResult.status === 'RATE_LIMITED' || paraResult.status === 'BILLING_ERROR') {
        const msg = paraResult.errorMessage || `Text paraphrased recovery halted (${paraResult.status})`;
        const isTransient = paraResult.status === 'RATE_LIMITED';
        state = isTransient
          ? recordBatchTransientPause(state, batchSpec.batchIndex, msg)
          : recordBatchFailure(state, batchSpec.batchIndex, msg, false);
        await checkpointStore.save(state);
        options?.progressTracker?.recordBatchFailure(batchSpec.batchIndex, batchSpec.pageNumbers, msg, 'PAUSED');
        return {
          batchIndex: batchSpec.batchIndex,
          pageNumbers: [...batchSpec.pageNumbers],
          executedMode: 'TEXT_ONLY_SEMANTIC',
          outcome: paraResult.recommendedPauseStatus === 'PAUSED_QUOTA' ? 'PAUSED_QUOTA' : 'PAUSED_RETRY',
          shouldPauseInvocation: true,
          pauseReason: msg,
          retryAfterMs: paraResult.recommendedRetryAfterMs ?? null,
          bisectionsAdded: 0,
          escalatedToVision: false,
          callsMade,
          retriesUsed,
          clausesAdded: 0,
          tablesAdded: 0,
          updatedState: state,
          coverage: evaluateCheckpointCoverage(state),
          textResult: paraResult,
        };
      }

      // Escalate unresolved text RECITATION to Vision if Vision is available, else durably defer
      const escalationMsg = `Single-page text RECITATION on Page ${targetPage}; escalating to Vision.`;
      state = escalateBatchToVisionInCheckpoint(state, batchSpec.batchIndex, escalationMsg);
      escalatedToVision = true;
      await checkpointStore.save(state);
      if (options?.autoExecuteVisionEscalation === false) {
        return {
          batchIndex: batchSpec.batchIndex,
          pageNumbers: [...batchSpec.pageNumbers],
          executedMode: 'TEXT_ONLY_SEMANTIC',
          outcome: 'ESCALATED_TO_VISION',
          shouldPauseInvocation: false,
          pauseReason: null,
          retryAfterMs: null,
          bisectionsAdded: 0,
          escalatedToVision: true,
          callsMade,
          retriesUsed,
          clausesAdded: 0,
          tablesAdded: 0,
          updatedState: state,
          coverage: evaluateCheckpointCoverage(state),
          textResult: paraResult,
        };
      }
      currentMode = 'VISION_MULTIMODAL';
    } else if (textResult.status === 'NEEDS_VISION_ESCALATION') {
      const reason =
        textResult.escalation_reason ||
        textResult.errorMessage ||
        'Text-only output was malformed or visually ambiguous; escalated to Vision.';
      state = escalateBatchToVisionInCheckpoint(state, batchSpec.batchIndex, reason);
      escalatedToVision = true;
      await checkpointStore.save(state);
      options?.progressTracker?.recordBatchRetry(batchSpec.batchIndex, batchSpec.pageNumbers, reason);

      if (options?.autoExecuteVisionEscalation === false) {
        return {
          batchIndex: batchSpec.batchIndex,
          pageNumbers: [...batchSpec.pageNumbers],
          executedMode: 'TEXT_ONLY_SEMANTIC',
          outcome: 'ESCALATED_TO_VISION',
          shouldPauseInvocation: false,
          pauseReason: null,
          retryAfterMs: null,
          bisectionsAdded: 0,
          escalatedToVision: true,
          callsMade,
          retriesUsed,
          clausesAdded: 0,
          tablesAdded: 0,
          updatedState: state,
          coverage: evaluateCheckpointCoverage(state),
          textResult,
        };
      }
      currentMode = 'VISION_MULTIMODAL';
    } else if (textResult.status === 'TIMEOUT_RETRYABLE') {
      const msg = textResult.errorMessage || `Text-only timeout on pages [${batchSpec.pageNumbers.join(', ')}]`;
      if (
        options?.bisectOnMultiPageTimeout !== false &&
        batchSpec.pageNumbers.length > 1 &&
        bisectedSoFar < MAX_BISECTIONS_PER_INVOCATION
      ) {
        state = bisectBatchInCheckpoint(state, batchSpec.batchIndex);
        await checkpointStore.save(state);
        options?.progressTracker?.setTotalBatches(state.batches.length);
        options?.progressTracker?.recordBatchRetry(batchSpec.batchIndex, batchSpec.pageNumbers, `${msg} — bisected`);
        return {
          batchIndex: batchSpec.batchIndex,
          pageNumbers: [...batchSpec.pageNumbers],
          executedMode: 'TEXT_ONLY_SEMANTIC',
          outcome: 'BISECTED',
          shouldPauseInvocation: true,
          pauseReason: `${msg} (bisected for faster retry)`,
          retryAfterMs: null,
          bisectionsAdded: 1,
          escalatedToVision: false,
          callsMade,
          retriesUsed,
          clausesAdded: 0,
          tablesAdded: 0,
          updatedState: state,
          coverage: evaluateCheckpointCoverage(state),
          textResult,
        };
      }
      state = recordBatchTransientPause(state, batchSpec.batchIndex, msg);
      await checkpointStore.save(state);
      options?.progressTracker?.recordBatchFailure(batchSpec.batchIndex, batchSpec.pageNumbers, msg, 'PAUSED');
      return {
        batchIndex: batchSpec.batchIndex,
        pageNumbers: [...batchSpec.pageNumbers],
        executedMode: 'TEXT_ONLY_SEMANTIC',
        outcome: 'PAUSED_RETRY',
        shouldPauseInvocation: true,
        pauseReason: msg,
        retryAfterMs: null,
        bisectionsAdded: 0,
        escalatedToVision: false,
        callsMade,
        retriesUsed,
        clausesAdded: 0,
        tablesAdded: 0,
        updatedState: state,
        coverage: evaluateCheckpointCoverage(state),
        textResult,
      };
    } else {
      // RATE_LIMITED | BILLING_ERROR | FAILED (including Safety/Policy blocks)
      const errMsg = textResult.errorMessage || `Text-only batch failed (${textResult.status})`;
      const isRecoverablePause = textResult.status === 'RATE_LIMITED';
      state = isRecoverablePause
        ? recordBatchTransientPause(state, batchSpec.batchIndex, errMsg)
        : recordBatchFailure(state, batchSpec.batchIndex, errMsg, false);
      await checkpointStore.save(state);
      options?.progressTracker?.recordBatchFailure(
        batchSpec.batchIndex,
        batchSpec.pageNumbers,
        errMsg,
        isRecoverablePause || textResult.status === 'BILLING_ERROR' ? 'PAUSED' : 'FAILED'
      );
      const outcome =
        textResult.recommendedPauseStatus === 'PAUSED_QUOTA' || textResult.status === 'BILLING_ERROR'
          ? 'PAUSED_QUOTA'
          : isRecoverablePause
            ? 'PAUSED_RETRY'
            : 'FAILED';
      return {
        batchIndex: batchSpec.batchIndex,
        pageNumbers: [...batchSpec.pageNumbers],
        executedMode: 'TEXT_ONLY_SEMANTIC',
        outcome,
        shouldPauseInvocation: true,
        pauseReason: errMsg,
        retryAfterMs: textResult.recommendedRetryAfterMs ?? null,
        bisectionsAdded: 0,
        escalatedToVision: false,
        callsMade,
        retriesUsed,
        clausesAdded: 0,
        tablesAdded: 0,
        updatedState: state,
        coverage: evaluateCheckpointCoverage(state),
        textResult,
      };
    }
  }

  // ── PATH B: VISION_MULTIMODAL (OR ESCALATED FROM TEXT) ─────────────────────
  const latestSpec = state.batches.find(b => b.batchIndex === batchSpec.batchIndex) || batchSpec;
  const { slicedBuffer } = await slicePagesForVisionStep(
    params.pdfBuffer,
    params.preloadedPdfDoc ?? null,
    latestSpec.pageNumbers,
    state.totalPages
  );

  const range: BatchPageRange = {
    batchIndex: latestSpec.batchIndex,
    startPage: latestSpec.startPage,
    endPage: latestSpec.endPage,
    pageNumbers: latestSpec.pageNumbers,
    isOverlap: latestSpec.overlapPages.length > 0,
    overlapPages: latestSpec.overlapPages,
  };

  const visionCallOptions: GeminiVisionOptions = {
    ...(options || {}),
    requestTimeoutMs: computeRemainingTimeout(),
  };

  const runVision = options?.customVisionBatchRunner || extractBatchWithGeminiVision;
  const visionResult = await runVision(slicedBuffer, range, visionCallOptions);
  callsMade += Math.max(1, visionResult.attempts.length);
  retriesUsed += Math.max(0, visionResult.attempts.length - 1);

  if (visionResult.status === 'TRUNCATED_NEEDS_BISECTION') {
    if (latestSpec.pageNumbers.length > 1 && bisectedSoFar < MAX_BISECTIONS_PER_INVOCATION) {
      state = bisectBatchInCheckpoint(state, latestSpec.batchIndex);
      await checkpointStore.save(state);
      options?.progressTracker?.setTotalBatches(state.batches.length);
      options?.progressTracker?.recordBatchRetry(
        latestSpec.batchIndex,
        latestSpec.pageNumbers,
        visionResult.errorMessage || 'Vision output truncated / RECITATION; bisected.'
      );
      return {
        batchIndex: latestSpec.batchIndex,
        pageNumbers: [...latestSpec.pageNumbers],
        executedMode: 'VISION_MULTIMODAL',
        outcome: 'BISECTED',
        shouldPauseInvocation: false,
        pauseReason: null,
        retryAfterMs: null,
        bisectionsAdded: 1,
        escalatedToVision,
        callsMade,
        retriesUsed,
        clausesAdded: 0,
        tablesAdded: 0,
        updatedState: state,
        coverage: evaluateCheckpointCoverage(state),
        textResult,
        visionResult,
      };
    }
    if (latestSpec.pageNumbers.length > 1) {
      const deferMsg = `Vision batch [p.${latestSpec.startPage}-${latestSpec.endPage}] reached bisection cap (${MAX_BISECTIONS_PER_INVOCATION}); deferred as RETRY_PENDING.`;
      state = recordBatchTransientPause(state, latestSpec.batchIndex, deferMsg);
      await checkpointStore.save(state);
      options?.progressTracker?.recordBatchFailure(latestSpec.batchIndex, latestSpec.pageNumbers, deferMsg, 'PAUSED');
      return {
        batchIndex: latestSpec.batchIndex,
        pageNumbers: [...latestSpec.pageNumbers],
        executedMode: 'VISION_MULTIMODAL',
        outcome: 'PAUSED_RETRY',
        shouldPauseInvocation: true,
        pauseReason: deferMsg,
        retryAfterMs: null,
        bisectionsAdded: 0,
        escalatedToVision,
        callsMade,
        retriesUsed,
        clausesAdded: 0,
        tablesAdded: 0,
        updatedState: state,
        coverage: evaluateCheckpointCoverage(state),
        textResult,
        visionResult,
      };
    }
    const targetPage = latestSpec.pageNumbers[0] ?? latestSpec.startPage;
    const errMsg = visionResult.errorMessage || `Single-page Vision batch [p.${targetPage}] failed.`;
    const pageFail = recordPageAttemptFailure(
      state,
      latestSpec.batchIndex,
      targetPage,
      'UNREADABLE_CONTENT',
      errMsg
    );
    state = pageFail.updatedState;
    await checkpointStore.save(state);
    options?.progressTracker?.recordBatchRetry(latestSpec.batchIndex, latestSpec.pageNumbers, errMsg);
    return {
      batchIndex: latestSpec.batchIndex,
      pageNumbers: [...latestSpec.pageNumbers],
      executedMode: 'VISION_MULTIMODAL',
      outcome: pageFail.isTerminalUnreadable ? 'DEFERRED_FAILED' : 'PAUSED_RETRY',
      shouldPauseInvocation: !pageFail.isTerminalUnreadable,
      pauseReason: pageFail.isTerminalUnreadable ? null : errMsg,
      retryAfterMs: null,
      bisectionsAdded: 0,
      escalatedToVision,
      callsMade,
      retriesUsed,
      clausesAdded: 0,
      tablesAdded: 0,
      updatedState: state,
      coverage: evaluateCheckpointCoverage(state),
      textResult,
      visionResult,
    };
  }

  // Vision Single-Page RECITATION recovery: Paraphrased Vision -> Local PDF Text -> DEFERRED_FAILED
  if (visionResult.status === 'RECITATION_SINGLE_PAGE') {
    const targetPage = latestSpec.pageNumbers[0] ?? latestSpec.startPage;
    let recovered: VisionBatchResult | null = null;

    const paraVisionOpts: GeminiVisionOptions = {
      ...visionCallOptions,
      promptMode: 'RECITATION_PARAPHRASED',
      maxRetries: 0,
    };
    const paraVisionRes = await runVision(slicedBuffer, range, paraVisionOpts);
    callsMade += Math.max(1, paraVisionRes.attempts.length);
    retriesUsed += 1;

    if (paraVisionRes.status === 'RATE_LIMITED' || paraVisionRes.status === 'BILLING_ERROR') {
      const errMsg = paraVisionRes.errorMessage || `Vision paraphrased recovery halted (${paraVisionRes.status})`;
      const isTransient = paraVisionRes.status === 'RATE_LIMITED';
      state = isTransient
        ? recordBatchTransientPause(state, latestSpec.batchIndex, errMsg)
        : recordBatchFailure(state, latestSpec.batchIndex, errMsg, false);
      await checkpointStore.save(state);
      return {
        batchIndex: latestSpec.batchIndex,
        pageNumbers: [...latestSpec.pageNumbers],
        executedMode: 'VISION_MULTIMODAL',
        outcome: paraVisionRes.recommendedPauseStatus === 'PAUSED_QUOTA' ? 'PAUSED_QUOTA' : 'PAUSED_RETRY',
        shouldPauseInvocation: true,
        pauseReason: errMsg,
        retryAfterMs: paraVisionRes.recommendedRetryAfterMs ?? null,
        bisectionsAdded: 0,
        escalatedToVision,
        callsMade,
        retriesUsed,
        clausesAdded: 0,
        tablesAdded: 0,
        updatedState: state,
        coverage: evaluateCheckpointCoverage(state),
        textResult,
        visionResult: paraVisionRes,
      };
    }

    if (paraVisionRes.status === 'SUCCESS' || paraVisionRes.status === 'OCR_FALLBACK_REQUIRED') {
      recovered = {
        ...paraVisionRes,
        extractionMethod: 'GEMINI_VISION_PARAPHRASED',
      };
    }

    if (!recovered) {
      const localRes = await extractSinglePageWithLocalPdfText(
        slicedBuffer,
        targetPage,
        range,
        options?.customLocalTextExtractor
      );
      if (localRes && localRes.status === 'SUCCESS') {
        recovered = localRes;
      }
    }

    if (recovered) {
      state = recordBatchSuccess(state, latestSpec.batchIndex, {
        modelUsed: recovered.modelUsed,
        extractionMethod: recovered.extractionMethod || 'GEMINI_VISION_PARAPHRASED',
        pagesProcessed: recovered.pages_processed,
        clauses: recovered.extracted_clauses,
        tables: recovered.structured_tables,
        anchors: recovered.structural_anchors,
        promptTokens:
          visionResult.token_metrics.promptTokenCount + recovered.token_metrics.promptTokenCount,
        outputTokens:
          visionResult.token_metrics.candidatesTokenCount + recovered.token_metrics.candidatesTokenCount,
        thinkingTokens:
          visionResult.token_metrics.thinkingTokenCount + recovered.token_metrics.thinkingTokenCount,
      });
      await checkpointStore.save(state);
      options?.progressTracker?.recordBatchComplete(
        latestSpec.batchIndex,
        latestSpec.pageNumbers,
        `Recovered page ${targetPage} via ${recovered.extractionMethod || 'Vision paraphrased fallback'}`
      );
      return {
        batchIndex: latestSpec.batchIndex,
        pageNumbers: [...latestSpec.pageNumbers],
        executedMode: 'VISION_MULTIMODAL',
        outcome: 'COMPLETED',
        shouldPauseInvocation: false,
        pauseReason: null,
        retryAfterMs: null,
        bisectionsAdded: 0,
        escalatedToVision,
        callsMade,
        retriesUsed,
        clausesAdded: recovered.extracted_clauses.length,
        tablesAdded: recovered.structured_tables.length,
        updatedState: state,
        coverage: evaluateCheckpointCoverage(state),
        textResult,
        visionResult: recovered,
      };
    }

    const deferErr = `Single-page Vision Batch ${latestSpec.batchIndex + 1} (Page ${targetPage}) blocked by RECITATION across original Vision, paraphrased Vision, and local text fallback; marked FAILED_UNREADABLE.`;
    // All 3 recovery attempts (original Vision + paraphrased Vision + local PDF text) have been exhausted
    let recState = state;
    for (let a = (recState.pageStates?.[targetPage]?.attempts ?? 0); a < 3; a++) {
      recState = recordPageAttemptFailure(
        recState,
        latestSpec.batchIndex,
        targetPage,
        'RECITATION_BLOCK',
        deferErr
      ).updatedState;
    }
    state = recState;
    await checkpointStore.save(state);
    options?.progressTracker?.recordBatchRetry(latestSpec.batchIndex, latestSpec.pageNumbers, deferErr);
    return {
      batchIndex: latestSpec.batchIndex,
      pageNumbers: [...latestSpec.pageNumbers],
      executedMode: 'VISION_MULTIMODAL',
      outcome: 'DEFERRED_FAILED',
      shouldPauseInvocation: false,
      pauseReason: null,
      retryAfterMs: null,
      bisectionsAdded: 0,
      escalatedToVision,
      callsMade,
      retriesUsed,
      clausesAdded: 0,
      tablesAdded: 0,
      updatedState: state,
      coverage: evaluateCheckpointCoverage(state),
      textResult,
      visionResult,
    };
  }

  // Vision Rate-Limit / Timeout / Billing / Failure handling
  if (
    visionResult.status === 'RATE_LIMITED' ||
    visionResult.status === 'FAILED' ||
    visionResult.status === 'BILLING_ERROR'
  ) {
    const errMsg = visionResult.errorMessage || `Vision batch failed (${visionResult.status})`;
    const isTimeoutLike =
      visionResult.recommendedPauseStatus === 'PAUSED_RETRY' &&
      /timeout|aborted/i.test(errMsg);
    if (
      isTimeoutLike &&
      options?.bisectOnMultiPageTimeout !== false &&
      latestSpec.pageNumbers.length > 1 &&
      bisectedSoFar < MAX_BISECTIONS_PER_INVOCATION
    ) {
      state = bisectBatchInCheckpoint(state, latestSpec.batchIndex);
      await checkpointStore.save(state);
      options?.progressTracker?.setTotalBatches(state.batches.length);
      return {
        batchIndex: latestSpec.batchIndex,
        pageNumbers: [...latestSpec.pageNumbers],
        executedMode: 'VISION_MULTIMODAL',
        outcome: 'BISECTED',
        shouldPauseInvocation: true,
        pauseReason: `${errMsg} (bisected for faster retry)`,
        retryAfterMs: null,
        bisectionsAdded: 1,
        escalatedToVision,
        callsMade,
        retriesUsed,
        clausesAdded: 0,
        tablesAdded: 0,
        updatedState: state,
        coverage: evaluateCheckpointCoverage(state),
        textResult,
        visionResult,
      };
    }

    const isRecoverableTransient =
      visionResult.status === 'RATE_LIMITED' &&
      (visionResult.recommendedPauseStatus === 'PAUSED_RETRY' ||
        visionResult.recommendedPauseStatus === 'PAUSED_QUOTA' ||
        visionResult.quotaKind === 'MODEL_OVERLOADED' ||
        visionResult.quotaKind === 'RPM_RATE_LIMIT' ||
        visionResult.quotaKind === 'TPM_RATE_LIMIT' ||
        visionResult.quotaKind === 'TRANSIENT_RATE_LIMIT' ||
        visionResult.quotaKind === 'HARD_QUOTA_EXHAUSTED');

    // Fault-tolerant page-level isolation for non-quota, non-billing Vision content failures:
    // 1) Multi-page batch -> bisect to isolate only the unreadable page(s)
    // 2) Single-page batch -> retry up to 3 total attempts, then mark FAILED_UNREADABLE and continue
    const isContentFailure =
      visionResult.status === 'FAILED' &&
      !isRecoverableTransient &&
      visionResult.recommendedPauseStatus !== 'PAUSED_QUOTA' &&
      !/safety|policy\s*block|billing/i.test(errMsg);

    if (isContentFailure && latestSpec.pageNumbers.length > 1 && bisectedSoFar < MAX_BISECTIONS_PER_INVOCATION) {
      state = bisectBatchInCheckpoint(state, latestSpec.batchIndex);
      await checkpointStore.save(state);
      options?.progressTracker?.setTotalBatches(state.batches.length);
      options?.progressTracker?.recordBatchRetry(
        latestSpec.batchIndex,
        latestSpec.pageNumbers,
        `${errMsg} (bisected to isolate failing page)`
      );
      return {
        batchIndex: latestSpec.batchIndex,
        pageNumbers: [...latestSpec.pageNumbers],
        executedMode: 'VISION_MULTIMODAL',
        outcome: 'BISECTED',
        shouldPauseInvocation: false,
        pauseReason: null,
        retryAfterMs: null,
        bisectionsAdded: 1,
        escalatedToVision,
        callsMade,
        retriesUsed,
        clausesAdded: 0,
        tablesAdded: 0,
        updatedState: state,
        coverage: evaluateCheckpointCoverage(state),
        textResult,
        visionResult,
      };
    }

    if (isContentFailure && latestSpec.pageNumbers.length === 1) {
      const targetPage = latestSpec.pageNumbers[0];
      const errCat = /empty/i.test(errMsg)
        ? 'EMPTY_RESPONSE'
        : /json|malformed|parse/i.test(errMsg)
          ? 'MALFORMED_OUTPUT'
          : /timeout|aborted/i.test(errMsg)
            ? 'TIMEOUT'
            : 'UNREADABLE_CONTENT';
      const pageFail = recordPageAttemptFailure(
        state,
        latestSpec.batchIndex,
        targetPage,
        errCat,
        errMsg
      );
      state = pageFail.updatedState;
      await checkpointStore.save(state);
      options?.progressTracker?.recordBatchRetry(latestSpec.batchIndex, latestSpec.pageNumbers, errMsg);
      return {
        batchIndex: latestSpec.batchIndex,
        pageNumbers: [...latestSpec.pageNumbers],
        executedMode: 'VISION_MULTIMODAL',
        outcome: pageFail.isTerminalUnreadable ? 'DEFERRED_FAILED' : 'PAUSED_RETRY',
        shouldPauseInvocation: !pageFail.isTerminalUnreadable,
        pauseReason: pageFail.isTerminalUnreadable ? null : errMsg,
        retryAfterMs: null,
        bisectionsAdded: 0,
        escalatedToVision,
        callsMade,
        retriesUsed,
        clausesAdded: 0,
        tablesAdded: 0,
        updatedState: state,
        coverage: evaluateCheckpointCoverage(state),
        textResult,
        visionResult,
      };
    }

    state = isRecoverableTransient
      ? recordBatchTransientPause(state, latestSpec.batchIndex, errMsg)
      : recordBatchFailure(state, latestSpec.batchIndex, errMsg, false);
    await checkpointStore.save(state);
    options?.progressTracker?.recordBatchFailure(
      latestSpec.batchIndex,
      latestSpec.pageNumbers,
      errMsg,
      isRecoverableTransient || visionResult.status === 'BILLING_ERROR' ? 'PAUSED' : 'FAILED'
    );

    const outcome =
      visionResult.recommendedPauseStatus === 'PAUSED_QUOTA' || visionResult.status === 'BILLING_ERROR'
        ? 'PAUSED_QUOTA'
        : isRecoverableTransient
          ? 'PAUSED_RETRY'
          : 'FAILED';
    return {
      batchIndex: latestSpec.batchIndex,
      pageNumbers: [...latestSpec.pageNumbers],
      executedMode: 'VISION_MULTIMODAL',
      outcome,
      shouldPauseInvocation: true,
      pauseReason: errMsg,
      retryAfterMs: visionResult.recommendedRetryAfterMs ?? null,
      bisectionsAdded: 0,
      escalatedToVision,
      callsMade,
      retriesUsed,
      clausesAdded: 0,
      tablesAdded: 0,
      updatedState: state,
      coverage: evaluateCheckpointCoverage(state),
      textResult,
      visionResult,
    };
  }

  // Vision Success (or OCR_FALLBACK_REQUIRED recorded explicitly)
  const finalMethod: BatchExtractionMethod = escalatedToVision
    ? 'HYBRID_TEXT_ESCALATED_TO_VISION'
    : visionResult.extractionMethod || 'GEMINI_VISION';

  const mergedClauses = visionResult.extracted_clauses.map(c => ({
    ...c,
    extraction_method: finalMethod,
  }));

  state = recordBatchSuccess(state, latestSpec.batchIndex, {
    modelUsed: visionResult.modelUsed,
    extractionMethod: finalMethod,
    pagesProcessed: visionResult.pages_processed,
    clauses: mergedClauses,
    tables: visionResult.structured_tables,
    anchors: visionResult.structural_anchors,
    promptTokens:
      (textResult?.token_metrics.promptTokenCount ?? 0) + visionResult.token_metrics.promptTokenCount,
    outputTokens:
      (textResult?.token_metrics.candidatesTokenCount ?? 0) + visionResult.token_metrics.candidatesTokenCount,
    thinkingTokens:
      (textResult?.token_metrics.thinkingTokenCount ?? 0) + visionResult.token_metrics.thinkingTokenCount,
  });
  await checkpointStore.save(state);
  options?.progressTracker?.recordBatchComplete(latestSpec.batchIndex, latestSpec.pageNumbers);
  options?.onBatchComplete?.(visionResult);

  return {
    batchIndex: latestSpec.batchIndex,
    pageNumbers: [...latestSpec.pageNumbers],
    executedMode: 'VISION_MULTIMODAL',
    outcome: 'COMPLETED',
    shouldPauseInvocation: false,
    pauseReason: null,
    retryAfterMs: null,
    bisectionsAdded: 0,
    escalatedToVision,
    callsMade,
    retriesUsed,
    clausesAdded: visionResult.extracted_clauses.length,
    tablesAdded: visionResult.structured_tables.length,
    updatedState: state,
    coverage: evaluateCheckpointCoverage(state),
    textResult,
    visionResult,
  };
}

// ─── FULL HYBRID DOCUMENT EXTRACTION ORCHESTRATOR ───────────────────────────

function aggregatePathMetrics(
  path: 'TEXT_ONLY_SEMANTIC' | 'VISION_MULTIMODAL',
  steps: HybridBatchStepResult[],
  state: ExtractionCheckpointState
): HybridPathBenchmarkMetrics {
  const pathSteps = steps.filter(s => s.executedMode === path);
  const latencies: number[] = [];
  let promptTokens = 0;
  let outputTokens = 0;
  let thinkingTokens = 0;
  let callsCount = 0;
  let retryCount = 0;
  let bisectionsCount = 0;
  let estimatedMarketValueUsd = 0;

  for (const s of pathSteps) {
    callsCount += s.callsMade;
    retryCount += s.retriesUsed;
    bisectionsCount += s.bisectionsAdded;
    if (path === 'TEXT_ONLY_SEMANTIC' && s.textResult) {
      promptTokens += s.textResult.token_metrics.promptTokenCount;
      outputTokens += s.textResult.token_metrics.candidatesTokenCount;
      thinkingTokens += s.textResult.token_metrics.thinkingTokenCount;
      estimatedMarketValueUsd += s.textResult.token_metrics.estimatedMarketValueUsd;
      for (const a of s.textResult.attempts) latencies.push(a.latencyMs);
    }
    if (path === 'VISION_MULTIMODAL' && s.visionResult) {
      promptTokens += s.visionResult.token_metrics.promptTokenCount;
      outputTokens += s.visionResult.token_metrics.candidatesTokenCount;
      thinkingTokens += s.visionResult.token_metrics.thinkingTokenCount;
      estimatedMarketValueUsd += s.visionResult.token_metrics.estimatedMarketValueUsd;
      for (const a of s.visionResult.attempts) latencies.push(a.latencyMs);
    }
  }

  const totalLatencyMs = latencies.reduce((acc, v) => acc + v, 0);
  const avgLatencyMs = latencies.length > 0 ? Number((totalLatencyMs / latencies.length).toFixed(2)) : 0;
  const maxLatencyMs = latencies.length > 0 ? Math.max(...latencies) : 0;

  const succeededPages = new Set<number>();
  const deferredOrFailedPages = new Set<number>();
  for (const b of state.batches) {
    const bMode = b.batchMode ?? 'VISION_MULTIMODAL';
    if (bMode !== path) continue;
    if (b.status === 'COMPLETED') {
      for (const p of b.pageNumbers) succeededPages.add(p);
    } else if (b.status === 'FAILED' || b.status === 'DEFERRED_FAILED') {
      for (const p of b.pageNumbers) deferredOrFailedPages.add(p);
    }
  }

  const escalatedPagesCount =
    path === 'TEXT_ONLY_SEMANTIC'
      ? pathSteps.filter(s => s.escalatedToVision).reduce((sum, s) => sum + s.pageNumbers.length, 0)
      : (state.escalatedToVisionPages?.length ?? 0);

  return {
    path,
    callsCount,
    retryCount,
    bisectionsCount,
    promptTokens,
    outputTokens,
    thinkingTokens,
    totalTokens: promptTokens + outputTokens + thinkingTokens,
    totalLatencyMs,
    avgLatencyMs,
    maxLatencyMs,
    estimatedMarketValueUsd,
    pagesSucceededCount: succeededPages.size,
    pagesEscalatedCount: escalatedPagesCount,
    pagesDeferredOrFailedCount: deferredOrFailedPages.size,
  };
}

/**
 * End-to-end resumable Hybrid Text + Vision extraction orchestrator:
 *  1. Checks `checkpointStore` FIRST — never regenerates PDF Intelligence Ledger when a checkpoint exists.
 *  2. For new jobs, runs local zero-Gemini `analysePdfIntelligence()` (or consumes `precomputedAnalysis`),
 *     persists the intelligent versioned checkpoint, and marks `LOW_RELEVANCE_REVIEWED` pages locally accounted.
 *  3. Processes pending batches strictly sequentially through `executeSingleHybridBatchStep`, respecting
 *     wall-clock invocation budget, headroom, RPM pacing, and Free Tier single-model policy.
 *  4. Consolidates clauses across Text & Vision with corrigendum superseding and `Financial -> Technical -> Others` order.
 */
export async function runHybridDocumentExtraction(
  pdfBuffer: Buffer,
  options?: HybridExtractionOptions
): Promise<HybridDocumentExtractionResult> {
  const store = options?.checkpointStore || new InMemoryCheckpointStore();
  let state: ExtractionCheckpointState | null = options?.jobId
    ? await store.load(options.jobId)
    : null;

  let analysis: PdfIntelligenceAnalysisResult | null = options?.precomputedAnalysis ?? null;
  let regeneratedIntelligenceLedger = false;

  if (!state && analysis) {
    state = await store.findByDocumentHash(analysis.documentSha256);
  }

  if (!state) {
    if (!analysis) {
      analysis = await analysePdfIntelligence(pdfBuffer, {
        preloadedPdfDoc: options?.preloadedPdfDoc,
        visionMaxBatchSize: options?.visionMaxBatchSize,
        textMaxBatchSize: options?.textMaxBatchSize,
        textMaxCharsPerBatch: options?.textMaxCharsPerBatch,
        customPerPageExtractor: options?.customPerPageExtractor,
      });
      regeneratedIntelligenceLedger = true;
    }

    const existingByHash = await store.findByDocumentHash(analysis.documentSha256);
    if (existingByHash) {
      state = existingByHash;
    } else {
      state = createHybridCheckpointStateFromIntelligencePlan({
        jobId: options?.jobId || `job_${analysis.documentSha256.slice(0, 12)}`,
        filename: options?.filename || 'uploaded_tender.pdf',
        analysis,
      });
      await store.save(state);
    }
  } else if (options?.retryDeferredBatches) {
    const requeued = requeueDeferredBatchesForRetry(state, options.retryDeferredBatchIndices);
    if (requeued !== state) {
      state = requeued;
      await store.save(state);
    }
  }

  // Only populate text ledger map if any TEXT_ONLY_SEMANTIC batch still remains
  const hasPendingTextBatch = getResumableBatches(state).some(
    b => b.batchMode === 'TEXT_ONLY_SEMANTIC'
  );
  if (hasPendingTextBatch && !analysis) {
    analysis = await analysePdfIntelligence(pdfBuffer, {
      preloadedPdfDoc: options?.preloadedPdfDoc,
      visionMaxBatchSize: options?.visionMaxBatchSize,
      textMaxBatchSize: options?.textMaxBatchSize,
      textMaxCharsPerBatch: options?.textMaxCharsPerBatch,
      customPerPageExtractor: options?.customPerPageExtractor,
    });
    regeneratedIntelligenceLedger = true;
  }

  const intelligenceByPage = new Map<number, PageIntelligenceRecord>(
    (analysis?.ledger || []).map(r => [r.pageNumber, r])
  );

  options?.progressTracker?.setDocumentTotals(state.totalPages, state.batches.length);
  options?.progressTracker?.hydrateFromCheckpoint(state);

  let loadedDoc: PDFDocument | null = options?.preloadedPdfDoc ?? null;
  if (!loadedDoc && pdfBuffer && pdfBuffer.byteLength > 0 && !options?.customVisionBatchRunner) {
    try {
      loadedDoc = await PDFDocument.load(pdfBuffer, { ignoreEncryption: true });
    } catch {
      // Non-PDF test buffers continue cleanly to offline mocks
    }
  }
  const maxBatches = options?.maxBatchesPerInvocation ?? Number.POSITIVE_INFINITY;
  const maxInvocationDurationMs = options?.maxInvocationDurationMs ?? Number.POSITIVE_INFINITY;
  const invocationStartedAt =
    typeof options?.invocationStartedAtMs === 'number' && Number.isFinite(options.invocationStartedAtMs)
      ? options.invocationStartedAtMs
      : Date.now();
  const minHeadroomMs =
    typeof options?.minRemainingBudgetForNextBatchMs === 'number' &&
    Number.isFinite(options.minRemainingBudgetForNextBatchMs) &&
    options.minRemainingBudgetForNextBatchMs >= 0
      ? options.minRemainingBudgetForNextBatchMs
      : 0;
  const usesMockExecutors = Boolean(options?.customTextBatchExecutor || options?.customBatchExecutor || options?.customVisionBatchRunner);
  const interBatchDelayMs =
    options?.interBatchDelayMs ?? (usesMockExecutors ? 0 : INTER_BATCH_DELAY_MS_DEFAULT);

  const stepResults: HybridBatchStepResult[] = [];
  let processedInRun = 0;
  let bisectedSoFar = 0;
  let haltedReason: string | null = null;
  let retryAfterMs: number | null = null;

  while (processedInRun < maxBatches) {
    if (processedInRun > 0 && Number.isFinite(maxInvocationDurationMs)) {
      const remainingMs = maxInvocationDurationMs - (Date.now() - invocationStartedAt);
      if (remainingMs <= minHeadroomMs) {
        haltedReason = 'Invocation runtime budget reached; remaining work preserved cleanly.';
        break;
      }
    }

    const remaining = getResumableBatches(state);
    if (remaining.length === 0) break;

    const batchStartedAt = Date.now();
    const nextBatch = remaining[0];

    const stepRes = await executeSingleHybridBatchStep({
      pdfBuffer,
      preloadedPdfDoc: loadedDoc,
      checkpointState: state,
      batchIndex: nextBatch.batchIndex,
      intelligenceByPage,
      checkpointStore: store,
      options,
      bisectedSoFarInInvocation: bisectedSoFar,
      invocationStartedAtMs: invocationStartedAt,
      maxInvocationDurationMs,
    });

    state = stepRes.updatedState;
    bisectedSoFar += stepRes.bisectionsAdded;
    stepResults.push(stepRes);

    if (stepRes.outcome !== 'CHECKPOINT_REUSED' && stepRes.outcome !== 'BISECTED') {
      processedInRun++;
    }

    if (stepRes.shouldPauseInvocation) {
      haltedReason = stepRes.pauseReason;
      retryAfterMs = stepRes.retryAfterMs;
      break;
    }

    const remainingAfterMs = Number.isFinite(maxInvocationDurationMs)
      ? maxInvocationDurationMs - (Date.now() - invocationStartedAt)
      : Number.POSITIVE_INFINITY;
    const hasMoreToRun =
      processedInRun < maxBatches &&
      remainingAfterMs > minHeadroomMs &&
      getResumableBatches(state).length > 0;

    if (interBatchDelayMs > 0 && hasMoreToRun && stepRes.callsMade > 0) {
      const elapsedBatchMs = Date.now() - batchStartedAt;
      const pacingWaitMs = Math.max(0, interBatchDelayMs - elapsedBatchMs);
      if (pacingWaitMs > 0 && remainingAfterMs - pacingWaitMs > minHeadroomMs) {
        await new Promise(r => setTimeout(r, pacingWaitMs));
      }
    }
  }

  const coverage = evaluateCheckpointCoverage(state);
  const consolidated = consolidateHybridCriteria(state);
  const textMetrics = aggregatePathMetrics('TEXT_ONLY_SEMANTIC', stepResults, state);
  const visionMetrics = aggregatePathMetrics('VISION_MULTIMODAL', stepResults, state);

  return {
    checkpointState: state,
    coverage,
    intelligenceUsed: analysis,
    regeneratedIntelligenceLedger,
    consolidated,
    stepResults,
    metrics: {
      textPath: textMetrics,
      visionPath: visionMetrics,
      combinedCallsCount: textMetrics.callsCount + visionMetrics.callsCount,
      combinedTokens: textMetrics.totalTokens + visionMetrics.totalTokens,
      combinedLatencyMs: textMetrics.totalLatencyMs + visionMetrics.totalLatencyMs,
      escalatedPages: [...(state.escalatedToVisionPages || [])],
    },
    haltedReason,
    retryAfterMs,
  };
}
