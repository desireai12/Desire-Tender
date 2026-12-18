/**
 * Gemini Vision Multimodal Client
 * Phase 2 / Phase C Stage C2 — Full-Fidelity Table & Multi-Page Extraction Infrastructure
 *
 * Implements:
 *  1. Multimodal PDF extraction via Gemini Vision API (strict billing-tier verified models only)
 *  2. Zero 5-row table truncation — full rows, merged cells (colSpan/rowSpan), multi-level headers,
 *     structurally empty cells, footnotes, continuation flags, and cell uncertainty flags
 *  3. Pure-JS PDF slicing (`slicePdfPagesPureJs` via `pdf-lib`) — zero Python/native dependencies,
 *     100% Vercel Serverless compatible, with exact sliceIndex -> originalPageNumber mapping
 *  4. Direct connection to `tableReconstructor.ts` (`reconstructTablesFromVision` + `validateTableQuality`)
 *  5. Safe `finishReason === 'MAX_TOKENS'` detection and automatic batch bisection via `extractionCheckpoint.ts`
 *  6. Strict `billingSafeguards.ts` gate: live API calls remain BLOCKED while tier is UNKNOWN/PAID/BLOCKED
 */

import { PDFDocument } from 'pdf-lib';
import type {
  CriterionType,
  ClauseMateriality,
  StructuralAnchorType,
  PageDisposition,
  PageDetectedCategory
} from './dbTypes';
import { normalizeTextForSearch } from './pdfTextSelector';
import { refineMisclassifiedParameterKey } from './crossPageConflictDetector';
import {
  verifyDeveloperApiFreeTier,
  enforceBillingGate,
  PERMISSIBLE_FREE_MODELS,
  assertGoogleGeminiOnlyEndpoint,
  redactApiKeyFromMessage,
  classifyGeminiQuotaError,
  parseGeminiRetryAfterMs,
  computeBackoffWithJitterMs,
  type GeminiErrorKind
} from './billingSafeguards';
import {
  ELIGIBILITY_CONFIG,
  DEFAULT_ELIGIBILITY_GEMINI_MODEL,
  resolveConfiguredEligibilityGeminiModel,
} from '../eligibility.config';
import {
  triagePdfPages,
  slicePdfPagesPureJs,
  type PdfTriageReport
} from './pdfPageTriage';
import {
  InMemoryCheckpointStore,
  createInitialCheckpointState,
  recordBatchSuccess,
  recordBatchFailure,
  recordBatchTransientPause,
  recordBatchDeferredFailure,
  requeueDeferredBatchesForRetry,
  bisectBatchInCheckpoint,
  getResumableBatches,
  evaluateCheckpointCoverage,
  type BatchExtractionMethod,
  type ExtractionCheckpointStore,
  type ExtractionCheckpointState,
  type CheckpointCoverageReport
} from './extractionCheckpoint';
import {
  reconstructTablesFromVision,
  type StructuredTablePayload,
  type CellUncertaintyFlag
} from './tableReconstructor';
import type { ProcessingProgressTracker } from './processingProgressTracker';

// ─── CONSTANTS & PRICING CONFIGURATION ───────────────────────────────────────

export const BATCH_SIZE_DEFAULT = 15;
export const OVERLAP_PAGES_DEFAULT = 2;
export const INTER_BATCH_DELAY_MS_DEFAULT = 4500; // 4.5s delay to stay well under Free-Tier 15 RPM limit
export const MAX_FREE_TIER_RETRIES = 3;
export const MAX_ESTIMATED_PROMPT_TOKENS_PER_BATCH = 120_000;
export const STRICT_FREE_TIER_POLICY = true;

export interface VisionTokenEstimate {
  estimatedPdfTokens: number;
  estimatedPromptTextTokens: number;
  totalEstimatedInputTokens: number;
  maxTokensPerBatch: number;
  exceedsFreeTierBatchLimit: boolean;
}

/**
 * Estimates input token footprint for a sliced PDF batch before sending a request
 * so oversized slices can be bisected pre-flight instead of wasting free-tier quota.
 */
export function estimateVisionBatchTokens(
  pdfSliceBuffer: Buffer,
  pageNumbers: number[],
  prompt: string,
  maxTokensPerBatch: number = MAX_ESTIMATED_PROMPT_TOKENS_PER_BATCH
): VisionTokenEstimate {
  const pageCount = Math.max(1, pageNumbers.length);
  const byPages = pageCount * 520;
  const byBytes = Math.ceil((pdfSliceBuffer?.byteLength || 0) / 140);
  const estimatedPdfTokens = Math.max(byPages, byBytes);
  const estimatedPromptTextTokens = Math.ceil((prompt || '').length / 4);
  const totalEstimatedInputTokens = estimatedPdfTokens + estimatedPromptTextTokens;
  return {
    estimatedPdfTokens,
    estimatedPromptTextTokens,
    totalEstimatedInputTokens,
    maxTokensPerBatch,
    exceedsFreeTierBatchLimit: totalEstimatedInputTokens > maxTokensPerBatch
  };
}

export interface ModelPricingTier {
  promptCostPerMillion: number;
  outputCostPerMillion: number;
  thinkingCostPerMillion: number;
}

export type ModelPricingTable = Record<string, ModelPricingTier>;

/**
 * Standard token market pricing table ($ / 1M tokens) for informational valuation only.
 */
export const DEFAULT_MODEL_PRICING: ModelPricingTable = {
  'gemini-3.1-flash-lite': {
    promptCostPerMillion: 0.15,
    outputCostPerMillion: 0.60,
    thinkingCostPerMillion: 0.60
  },
  'gemini-3.5-flash-lite': {
    promptCostPerMillion: 0.30,
    outputCostPerMillion: 2.50,
    thinkingCostPerMillion: 2.50
  },
  'gemini-2.5-flash-lite': {
    promptCostPerMillion: 0.075,
    outputCostPerMillion: 0.30,
    thinkingCostPerMillion: 0.30
  },
  'gemini-2.5-flash': {
    promptCostPerMillion: 0.15,
    outputCostPerMillion: 0.60,
    thinkingCostPerMillion: 0.60
  },
  'gemini-3.6-flash': {
    promptCostPerMillion: 0.15,
    outputCostPerMillion: 0.60,
    thinkingCostPerMillion: 0.60
  },
  'default': {
    promptCostPerMillion: 0.15,
    outputCostPerMillion: 0.60,
    thinkingCostPerMillion: 0.60
  }
};

/**
 * Calculates informational token market value ($) based on standard Gemini rates.
 */
export function calculateTokenCost(
  model: string,
  promptTokens: number,
  outputTokens: number,
  thinkingTokens: number = 0,
  pricingTable: ModelPricingTable = DEFAULT_MODEL_PRICING
): number {
  const tier = pricingTable[model] || pricingTable['default'] || {
    promptCostPerMillion: 0.075,
    outputCostPerMillion: 0.30,
    thinkingCostPerMillion: 0.30
  };

  const promptCost = (promptTokens / 1_000_000) * tier.promptCostPerMillion;
  const outputCost = (outputTokens / 1_000_000) * tier.outputCostPerMillion;
  const thinkingCost = (thinkingTokens / 1_000_000) * tier.thinkingCostPerMillion;

  return promptCost + outputCost + thinkingCost;
}

export const COST_PER_PROMPT_TOKEN = 0.075 / 1_000_000;
export const COST_PER_OUTPUT_TOKEN = 0.30 / 1_000_000;

const SAFETY_OR_POLICY_FINISH_REASONS = new Set([
  'SAFETY',
  'PROHIBITED_CONTENT',
  'BLOCKLIST',
  'SPII',
  'IMAGE_SAFETY',
  'IMAGE_PROHIBITED_CONTENT',
]);

export interface EmptyCandidateClassification {
  kind:
  | 'SAFETY_OR_POLICY_BLOCK'
  | 'RECITATION_NEEDS_BISECTION'
  | 'RECITATION_SINGLE_PAGE'
  | 'EMPTY_CANDIDATE_NEEDS_BISECTION'
  | 'EMPTY_CANDIDATE_SINGLE_PAGE';
  finishReason: string;
  blockReason: string | null;
  shouldBisect: boolean;
  isRecitation: boolean;
  userMessage: string;
}

/**
 * Classifies an empty Gemini candidate response (`!rawJsonText`) cleanly:
 *  - Safety / policy blocks (`promptFeedback.blockReason` or safety `finishReason`) are NOT treated as size issues.
 *  - `finishReason === 'RECITATION'` has its own distinct recovery path:
 *      * Multi-page batches bisect to isolate the specific boilerplate page(s) triggering RECITATION.
 *      * Single-page batches never repeat the identical prompt; they trigger paraphrased-prompt recovery + local PDF text fallback.
 *  - Non-safety multi-page empty candidates request safe bisection.
 *  - Non-safety single-page empty candidates stop cleanly without infinite retries.
 */
export function classifyEmptyGeminiCandidate(
  resData: any,
  model: string,
  batchIndex: number,
  pageNumbers: number[]
): EmptyCandidateClassification {
  const candidate = resData?.candidates?.[0];
  const finishReason = String(candidate?.finishReason || (candidate ? 'EMPTY_TEXT' : 'NO_CANDIDATE')).toUpperCase();
  const rawBlockReason = resData?.promptFeedback?.blockReason;
  const blockReason = rawBlockReason ? String(rawBlockReason).toUpperCase() : null;
  const pagesLabel = pageNumbers.length > 0 ? `Pages ${pageNumbers[0]}–${pageNumbers[pageNumbers.length - 1]}` : 'unknown pages';

  if (finishReason === 'RECITATION' && !blockReason) {
    if (pageNumbers.length > 1) {
      return {
        kind: 'RECITATION_NEEDS_BISECTION',
        finishReason,
        blockReason: null,
        shouldBisect: true,
        isRecitation: true,
        userMessage: `[${model}] Gemini RECITATION filter triggered on multi-page Batch ${batchIndex + 1} (${pagesLabel}); bisecting to isolate affected page(s).`,
      };
    }
    return {
      kind: 'RECITATION_SINGLE_PAGE',
      finishReason,
      blockReason: null,
      shouldBisect: false,
      isRecitation: true,
      userMessage: `[${model}] Gemini RECITATION filter triggered on single-page Batch ${batchIndex + 1} (${pagesLabel}); switching to paraphrased recovery prompt / local text extraction.`,
    };
  }

  if (blockReason || SAFETY_OR_POLICY_FINISH_REASONS.has(finishReason)) {
    const reasonDetail = blockReason ? `blockReason=${blockReason}` : `finishReason=${finishReason}`;
    return {
      kind: 'SAFETY_OR_POLICY_BLOCK',
      finishReason,
      blockReason,
      shouldBisect: false,
      isRecitation: false,
      userMessage: `[${model}] Response blocked by safety/policy (${reasonDetail}) on Batch ${batchIndex + 1} (${pagesLabel}). Not a batch-size issue; stopped safely without bisection.`,
    };
  }

  if (pageNumbers.length > 1) {
    return {
      kind: 'EMPTY_CANDIDATE_NEEDS_BISECTION',
      finishReason,
      blockReason: null,
      shouldBisect: true,
      isRecitation: false,
      userMessage: `[${model}] Empty candidate text (finishReason=${finishReason}) on multi-page Batch ${batchIndex + 1} (${pagesLabel}); bisecting into smaller page slices.`,
    };
  }

  return {
    kind: 'EMPTY_CANDIDATE_SINGLE_PAGE',
    finishReason,
    blockReason: null,
    shouldBisect: false,
    isRecitation: false,
    userMessage: `[${model}] Empty candidate text (finishReason=${finishReason}) on single-page Batch ${batchIndex + 1} (${pagesLabel}); cannot bisect further.`,
  };
}

export const MAX_BISECTIONS_PER_INVOCATION = 4;

// Strict Free-Tier single-model chain: stable Gemini 3.1 Flash-Lite with zero hidden fallback to gemini-3.8-flash or paid models.
export const DEFAULT_MODELS_CHAIN = [DEFAULT_ELIGIBILITY_GEMINI_MODEL];

// ─── DATA MODELS & SCHEMAS ──────────────────────────────────────────────────

export interface BatchPageRange {
  batchIndex: number;
  startPage: number;
  endPage: number;
  pageNumbers?: number[];
  isOverlap: boolean;
  overlapPages: number[];
}

export interface ExtractedClauseItem {
  criterion_type: CriterionType;
  clause_number?: string | null;
  source_page: number;
  verbatim_quote: string;
  summary: string;
  materiality: ClauseMateriality;
  parameter_key?: string | null;
  extracted_numeric_value?: number | null;
  extracted_unit?: string | null;
  required_period?: string | null;
  reference_period?: string | null;
  measurement_conditions?: string | null;
  confidence: number;
  taxonomy_group?: string | null;
  alternative_group_id?: string | null;
  table_identifier?: string | null;
  table_cell_address?: string | null;
}

export interface ExtractedAnchorItem {
  anchor_type: StructuralAnchorType;
  anchor_name: string;
  page_number: number;
  section_number?: string | null;
  confidence: number;
}

export interface VisionHeaderCellInput {
  title: string;
  col_index?: number;
  col_span?: number;
  row_span?: number;
  sub_headers?: string[];
}

export interface VisionHeaderLevelInput {
  level: number;
  cells: VisionHeaderCellInput[];
}

export interface VisionTableCellInput {
  value: string;
  col_span?: number;
  row_span?: number;
  is_empty_structural?: boolean;
  uncertainty_flag?: CellUncertaintyFlag;
  uncertainty_reason?: string | null;
  footnote_refs?: string[];
  source_page?: number;
}

export interface ExtractedTableItem {
  table_identifier: string;
  start_page: number;
  end_page: number;
  category: 'FINANCIAL' | 'TECHNICAL' | 'OTHERS' | 'OTHER_ELIGIBILITY' | 'BID_SUBMISSION' | 'CONTRACT_TERMS' | 'GENERAL';
  title?: string | null;
  expected_column_count?: number;
  continues_from_previous_page?: boolean;
  continues_to_next_page?: boolean;
  header_levels?: VisionHeaderLevelInput[];
  headers: unknown[];
  rows: unknown[];
  footnotes?: unknown[];
  is_multi_page: boolean;
  reconstruction_confidence: number;
}

export interface ProcessedPageItem {
  page_number: number;
  is_scanned_or_degraded: boolean;
  detected_category: PageDetectedCategory;
  has_tables: boolean;
  has_qualification_criteria: boolean;
  extracted_text_summary?: string | null;
}

export interface TokenMetrics {
  promptTokenCount: number;
  candidatesTokenCount: number;
  thinkingTokenCount: number;
  totalTokenCount: number;
  estimatedMarketValueUsd: number;
  payableCostUsd: number;
  costUsd: number;
  latencyMs: number;
}

export interface BatchAttemptRecord {
  attemptNumber: number;
  model: string;
  status: 'SUCCEEDED' | 'FAILED' | 'RATE_LIMITED' | 'UNAVAILABLE' | 'BILLING_ERROR' | 'MAX_TOKENS_TRUNCATED';
  promptTokens: number;
  candidatesTokens: number;
  thinkingTokens: number;
  totalTokens: number;
  estimatedMarketValueUsd: number;
  payableCostUsd: number;
  costUsd: number;
  latencyMs: number;
  error?: string | null;
}

export interface VisionBatchResult {
  batchIndex: number;
  startPage: number;
  endPage: number;
  pageNumbers?: number[];
  modelUsed: string;
  finishReason?: string;
  pages_processed: ProcessedPageItem[];
  structural_anchors: ExtractedAnchorItem[];
  structured_tables: ExtractedTableItem[];
  extracted_clauses: ExtractedClauseItem[];
  token_metrics: TokenMetrics;
  attempts: BatchAttemptRecord[];
  status:
  | 'SUCCESS'
  | 'RATE_LIMITED'
  | 'FAILED'
  | 'OCR_FALLBACK_REQUIRED'
  | 'BILLING_ERROR'
  | 'TRUNCATED_NEEDS_BISECTION'
  | 'RECITATION_SINGLE_PAGE';
  extractionMethod?: BatchExtractionMethod;
  ocrFallbackPages: number[];
  errorMessage?: string | null;
  quotaKind?: GeminiErrorKind | null;
  recommendedPauseStatus?: 'PAUSED_RETRY' | 'PAUSED_QUOTA' | 'FAILED' | null;
  recommendedRetryAfterMs?: number | null;
}

export interface TableQualitySummary {
  totalTables: number;
  reliableTables: number;
  needsReviewTables: number;
  unreliableTables: number;
  multiPageTables: number;
}

export interface MultiBatchExtractionResult {
  totalPages: number;
  totalBatches: number;
  batches: VisionBatchResult[];
  all_clauses: ExtractedClauseItem[];
  all_anchors: ExtractedAnchorItem[];
  all_tables: ExtractedTableItem[];
  reconstructed_tables?: StructuredTablePayload[];
  table_quality_summary?: TableQualitySummary;
  page_dispositions: Record<number, PageDisposition>;
  ocr_fallback_pages: number[];
  total_prompt_tokens: number;
  total_output_tokens: number;
  total_thinking_tokens: number;
  estimated_market_value_usd: number;
  payable_cost_usd: number;
  total_cost_usd: number;
  total_attempts: number;
}

export interface MockVisionExecutorOutput {
  rawJson: any;
  finishReason?: 'STOP' | 'MAX_TOKENS' | 'SAFETY' | string;
  modelUsed?: string;
  promptTokens?: number;
  outputTokens?: number;
  thinkingTokens?: number;
  latencyMs?: number;
}

export interface GeminiVisionOptions {
  apiKey?: string;
  modelName?: string;
  developerApiProjectTier?: 'FREE' | 'PAID' | 'PAYG' | 'UNKNOWN';
  hasGoogleAiProSubscription?: boolean;
  pricingTable?: ModelPricingTable;
  maxOutputTokens?: number;
  temperature?: number;
  maxRetries?: number;
  budgetLimitUsd?: number;
  maxPayableCostUsd?: number;
  maxEstimatedTokensPerBatch?: number;
  enforceTokenBudgetBisection?: boolean;
  interBatchDelayMs?: number;
  /** Optional per-request HTTP timeout cap (ms) to prevent a hung Gemini call from exceeding the serverless invocation budget. */
  requestTimeoutMs?: number;
  /** Prompt variant: STANDARD (default) or RECITATION_PARAPHRASED (for isolated RECITATION recovery without verbatim copying). */
  promptMode?: 'STANDARD' | 'RECITATION_PARAPHRASED';
  /** Optional custom local PDF text extractor for single-page RECITATION fallback testing. */
  customLocalTextExtractor?: (pdfSliceBuffer: Buffer, pageNumber: number) => Promise<string | null>;
  onBatchComplete?: (batchResult: VisionBatchResult) => void;
  /**
   * Offline testing / simulation hook. When provided, HTTP calls to Gemini are NOT executed.
   */
  customBatchExecutor?: (
    pdfSliceBuffer: Buffer,
    range: BatchPageRange,
    pageNumbers: number[]
  ) => Promise<MockVisionExecutorOutput>;
}

// ─── BATCH RANGE GENERATOR ──────────────────────────────────────────────────

/**
 * Generates sequential batches with overlap.
 */
export function generateBatchPageRanges(
  totalPages: number,
  batchSize: number = BATCH_SIZE_DEFAULT,
  overlap: number = OVERLAP_PAGES_DEFAULT
): BatchPageRange[] {
  if (totalPages <= 0) return [];

  const ranges: BatchPageRange[] = [];
  const step = Math.max(1, batchSize - overlap);
  let batchIndex = 0;
  let start = 1;

  while (start <= totalPages) {
    const end = Math.min(start + batchSize - 1, totalPages);
    const pageNumbers: number[] = [];
    for (let p = start; p <= end; p++) pageNumbers.push(p);

    const overlapPages: number[] = [];
    if (batchIndex > 0) {
      const prevEnd = ranges[batchIndex - 1].endPage;
      for (let p = start; p <= Math.min(prevEnd, end); p++) {
        overlapPages.push(p);
      }
    }

    ranges.push({
      batchIndex,
      startPage: start,
      endPage: end,
      pageNumbers,
      isOverlap: overlapPages.length > 0,
      overlapPages
    });

    if (end >= totalPages) break;
    start += step;
    batchIndex++;
  }

  return ranges;
}

// ─── PURE-JS PDF SLICING ────────────────────────────────────────────────────

/**
 * Pure-JS PDF page range slicer using `pdf-lib` (no Python / native dependencies).
 */
export async function slicePdfBufferPureJs(
  pdfBuffer: Buffer,
  startPage: number,
  endPage: number,
  totalPages?: number
): Promise<Buffer> {
  if (startPage === 1 && totalPages !== undefined && endPage >= totalPages) {
    return pdfBuffer;
  }
  const pages: number[] = [];
  for (let p = startPage; p <= endPage; p++) pages.push(p);
  const res = await slicePdfPagesPureJs(pdfBuffer, pages);
  return res.slicedBuffer;
}

// ─── TABLE-FIRST VISION PROMPT BUILDER ───────────────────────────────────────

/**
 * Builds the Table-First Gemini Vision extraction prompt for an explicit page list.
 * Strictly forbids 5-row table truncation or silent empty-cell dropping.
 */
export function buildVisionExtractionPrompt(pageNumbers: number[]): string {
  const sortedPages = [...pageNumbers].sort((a, b) => a - b);
  const startPage = sortedPages[0] || 1;
  const endPage = sortedPages[sortedPages.length - 1] || startPage;
  const pageListStr = sortedPages.join(', ');

  return `You are Desire Tender Vision AI, an expert Government Tender Qualification & Table Auditor.
Your task is to analyze the provided tender PDF slice and extract ALL eligibility requirements, clauses, structural anchors, and COMPLETE tables into strict JSON.

Document Scope for this Slice:
- Real Document Pages included in this PDF slice (in order 1..${sortedPages.length}): [${pageListStr}]
- CRITICAL PAGE NUMBER RULE: Map slice pages back to REAL DOCUMENT PAGE NUMBERS (${pageListStr}).
  Never report 1-based slice index when the slice begins after page 1. Every "page_number", "source_page", "start_page", and "end_page" MUST belong to [${pageListStr}].

Return JSON strictly matching this schema:
{
  "pages_processed": [
    {
      "page_number": <number in [${pageListStr}]>,
      "is_scanned_or_degraded": <boolean: true if blurry, illegible, skew-degraded, or image scan with unclear digits>,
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
      "page_number": <number>,
      "section_number": <string or null>,
      "confidence": <number>
    }
  ],
  "structured_tables": [
    {
      "table_identifier": <string>,
      "start_page": <number in [${pageListStr}]>,
      "end_page": <number in [${pageListStr}]>,
      "category": <"FINANCIAL" | "TECHNICAL" | "OTHER_ELIGIBILITY" | "BID_SUBMISSION" | "CONTRACT_TERMS" | "OTHERS" | "GENERAL">,
      "title": <string or null>,
      "expected_column_count": <integer>,
      "continues_from_previous_page": <boolean>,
      "continues_to_next_page": <boolean>,
      "header_levels": [
        {
          "level": <integer starting at 1>,
          "cells": [
            { "title": <string>, "col_index": <0-based>, "col_span": <integer >=1>, "row_span": <integer >=1> }
          ]
        }
      ],
      "headers": [<flat leaf column header strings>],
      "rows": [
        {
          "row_index": <1-based integer>,
          "source_page": <number in [${pageListStr}]>,
          "is_header_row": <boolean>,
          "is_subtotal_or_total_row": <boolean>,
          "cells": [
            {
              "value": <string: exact cell text; use "" for structurally empty cells>,
              "col_span": <integer >=1>,
              "row_span": <integer >=1>,
              "is_empty_structural": <boolean>,
              "uncertainty_flag": <"NONE" | "UNCLEAR_SCAN" | "AMBIGUOUS_VALUE" | "PARTIAL_CUTOFF" | "ESTIMATED_ALIGNMENT">,
              "uncertainty_reason": <string or null>,
              "footnote_refs": [<string>],
              "source_page": <number in [${pageListStr}]>
            }
          ]
        }
      ],
      "footnotes": [<string>],
      "is_multi_page": <boolean>,
      "reconstruction_confidence": <number between 0 and 1>
    }
  ],
  "extracted_clauses": [
    {
      "criterion_type": <"FINANCIAL" | "TECHNICAL" | "OTHERS">,
      "taxonomy_group": <"FINANCIAL" | "TECHNICAL" | "OTHER_ELIGIBILITY" | "BID_SUBMISSION" | "CONTRACT_TERMS" | "TECHNICAL_SPECS">,
      "clause_number": <string or null>,
      "source_page": <number in [${pageListStr}]>,
      "verbatim_quote": <string: exact word-for-word quote from that page>,
      "summary": <string>,
      "materiality": <"MANDATORY" | "EVALUATED_SCORE" | "INFORMATIONAL" | "DISQUALIFYING">,
      "parameter_key": <string or null>,
      "alternative_group_id": <string or null>,
      "extracted_numeric_value": <number or null>,
      "extracted_unit": <string or null>,
      "required_period": <string or null e.g. "Any 3 years", "Each year", "3 years O&M">,
      "reference_period": <string or null e.g. "Last 5 financial years", "Last 7 years">,
      "measurement_conditions": <string or null e.g. "Excluding subcontracted works; escalation 10% YoY">,
      "confidence": <number between 0 and 1>
    }
  ]
}

STRICT EXTRACTION RULES:
1. Extract EVERY row and EVERY column of EVERY relevant table cleanly without summarization, truncation, or row limits, and tag "is_subtotal_or_total_row": true on Subtotal / Total rows.
2. Preserve merged cells using explicit "col_span" and "row_span" integers; preserve multi-level stacked headers in "header_levels"; set "continues_from_previous_page" / "continues_to_next_page" whenever tables cross page breaks.
3. NEVER drop structurally blank cells — emit { "value": "", "is_empty_structural": true, "col_span": 1, "row_span": 1 } so values stay in their true columns.
4. Preserve exact unrounded numbers, units, percentages, dates, and currency labels ("Cr", "Lakhs", "INR", "MLD", "km", "%"), plus "required_period", "reference_period", "measurement_conditions", every table footnote / qualifying note marker (*, Note 1, Note 2) and any Corrigendum / Addendum amendment reference.
5. Extract each genuinely distinct eligibility/submission/contract requirement separately with exact clause number, page number, and word-for-word quotation; avoid emitting duplicate criteria when the identical condition repeats across sections. Never infer or mark a requirement as PASS.
6. GRANULAR PARAMETER KEYS & ALTERNATIVES (CRITICAL): Assign a distinct, specific "parameter_key" to EVERY independent criterion (e.g. "annual_turnover", "net_worth", "net_cash_accrual", "net_working_capital", "bid_capacity", "similar_work_value", "physical_metallic_pipeline", "physical_non_metallic_pipeline", "physical_pumping_machinery", "physical_wtp", "physical_esr", "physical_storage_sump", "physical_intake_well", "om_experience", "defect_liability_period", "assured_pipe_supply_mou", "contractor_registration", "e_procurement_portal", "digital_signature", "power_of_attorney", "key_personnel", "jv_policy"). NEVER collapse multiple physical criteria under a generic key like "similar_work" or "physical_qualification", and NEVER group Defect Liability Period under "om_experience" or e-procurement portal / digital signature clauses under "contractor_registration" or "power_of_attorney".
7. When a clause provides mutually alternative qualification routes (e.g. "1 work >= 60% OR 2 works >= 35% each OR 3 works >= 25% each", or O&M "Option 1 project cost OR Option 2 annual O&M payout"), emit EACH alternative as its own extracted_clauses entry sharing the SAME "alternative_group_id" so no option is dropped. Extract complete Bid Capacity formulas (including [(A x N x 2) - B], A, N, B definitions and escalation notes), all JV financial/technical evaluation subclauses (e.g. proportionate financial stakes), all individual physical/O&M criteria, and mandatory Manufacturer MOU / Assured Pipe Supply declarations (e.g. Form-23/Form-24) as separate entries.
6. If a digit, cell, or column alignment is blurry or uncertain, set "uncertainty_flag" to "UNCLEAR_SCAN" or "AMBIGUOUS_VALUE" with a brief "uncertainty_reason" — never guess a verified figure.
7. Every "verbatim_quote" must appear word-for-word on that page (${startPage}..${endPage}). Group order: Financial first, Technical second, Others third.`;
}

/**
 * Revised extraction prompt for single-page RECITATION recovery (Phase D4.4.39):
 * Requests concise, factual, paraphrased structured extraction instead of verbatim reproduction
 * of published government standard/GCC boilerplate, while preserving exact page provenance,
 * clause numbers, numeric figures, units, and tables.
 */
export function buildRecitationSafeExtractionPrompt(pageNumbers: number[]): string {
  const startPage = pageNumbers[0] ?? 1;
  const endPage = pageNumbers[pageNumbers.length - 1] ?? startPage;
  const pageListStr = pageNumbers.join(', ');
  return `You are an expert Government Tender Eligibility & Technical Auditor analyzing PDF page(s) [${pageListStr}].
IMPORTANT RECITATION-SAFE MODE:
- Do NOT copy or reproduce long verbatim passages from standard specifications, GCC, or published boilerplate text.
- Instead, extract ONLY concise, factual, paraphrased summaries of eligibility requirements, numeric thresholds, units, dates, clause numbers, and structured table entries.
- For "verbatim_quote", provide a brief factual paraphrase (<= 20 words) capturing the exact clause number and numeric threshold/unit rather than copying paragraphs verbatim.
- Preserve exact "source_page" (${startPage}..${endPage}), "clause_number", "extracted_numeric_value", and "extracted_unit".
- If the page contains only standard non-eligibility boilerplate/specifications with no qualification requirements, return "extracted_clauses": [], "structured_tables": [], and mark "has_qualification_criteria": false in "pages_processed".
- Return ONLY a single valid JSON object matching the standard schema: { "pages_processed": [...], "structural_anchors": [...], "structured_tables": [...], "extracted_clauses": [...] }.`;
}

/**
 * Local pure-JS PDF text extraction fallback for an isolated single-page RECITATION block.
 * Never fabricates text: requires at least 40 non-whitespace characters of real embedded PDF text.
 * Returns null if the page is scanned/image-only or unreadable so it remains explicitly unresolved.
 */
export async function extractSinglePageWithLocalPdfText(
  slicedBuffer: Buffer,
  pageNumber: number,
  range: BatchPageRange,
  customExtractor?: (pdfSliceBuffer: Buffer, pageNumber: number) => Promise<string | null>
): Promise<VisionBatchResult | null> {
  let rawText = '';
  try {
    if (customExtractor) {
      rawText = (await customExtractor(slicedBuffer, pageNumber)) || '';
    } else {
      const modName = 'unpdf';
      const unpdf: any = await import(/* webpackIgnore: true */ modName).catch(() => null);
      if (unpdf && unpdf.getDocumentProxy && unpdf.extractText) {
        const uint8 = new Uint8Array(slicedBuffer.byteLength);
        uint8.set(slicedBuffer);
        const pdf = await unpdf.getDocumentProxy(uint8);
        const { text } = await unpdf.extractText(pdf, { mergePages: true });
        rawText = Array.isArray(text) ? text.join('\n') : String(text || '');
      }
    }
  } catch (err: any) {
    console.warn(`[LOCAL_PDF_TEXT_FALLBACK] Extraction error on page ${pageNumber}: ${err?.message || err}`);
    return null;
  }

  const normalized = rawText.replace(/\s+/g, ' ').trim();
  if (normalized.length < 40) {
    // Scanned / image-only / empty text layer — cannot validate content locally; keep unresolved!
    return null;
  }

  // Detect any genuine qualification/eligibility lines in the real extracted text without fabricating data
  const lines = rawText
    .split(/\r?\n/)
    .map(l => l.trim())
    .filter(l => l.length >= 15);
  const financialRx = /\b(?:turnover|net\s*worth|solvency|bid\s*capacity|earnest\s+money|emd|bank\s+guarantee|crore|lakh)\b/i;
  const technicalRx = /\b(?:similar\s+work|work\s+experience|o&m|pipeline|wtp|stp|mld|kwh|commission(?:ed|ing)|completion\s+certificate)\b/i;
  const othersRx = /\b(?:eligibility|pre-?qualification|qualifying\s+criteria|joint\s+venture|consortium|blacklist|debar|registration|licen[cs]e)\b/i;

  const extractedClauses: ExtractedClauseItem[] = [];
  for (const line of lines) {
    const isFin = financialRx.test(line);
    const isTech = technicalRx.test(line);
    const isOther = othersRx.test(line);
    if (!isFin && !isTech && !isOther) continue;
    if (extractedClauses.length >= 8) break;
    const criterionType: CriterionType = isFin ? 'FINANCIAL' : isTech ? 'TECHNICAL' : 'OTHERS';
    const snippet = line.length > 220 ? `${line.slice(0, 217)}...` : line;
    extractedClauses.push({
      criterion_type: criterionType,
      clause_number: null,
      source_page: pageNumber,
      verbatim_quote: snippet,
      summary: `[Local PDF text recovery] ${snippet}`,
      materiality: 'INFORMATIONAL',
      parameter_key: null,
      extracted_numeric_value: null,
      extracted_unit: null,
      confidence: 0.75,
      taxonomy_group: criterionType === 'OTHERS' ? 'OTHER_ELIGIBILITY' : criterionType,
    });
  }

  return {
    batchIndex: range.batchIndex,
    startPage: pageNumber,
    endPage: pageNumber,
    pageNumbers: [pageNumber],
    modelUsed: 'local-pdf-text-fallback',
    extractionMethod: 'LOCAL_PDF_TEXT',
    finishReason: 'LOCAL_PDF_TEXT_RECOVERY',
    pages_processed: [
      {
        page_number: pageNumber,
        is_scanned_or_degraded: false,
        detected_category:
          extractedClauses.length > 0 ? extractedClauses[0].criterion_type : 'OTHERS',
        has_tables: false,
        has_qualification_criteria: extractedClauses.length > 0,
      },
    ],
    structural_anchors: [],
    structured_tables: [],
    extracted_clauses: extractedClauses,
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
    status: 'SUCCESS',
    ocrFallbackPages: [],
    errorMessage: null,
  };
}

// ─── RUNTIME SCHEMA VALIDATION ──────────────────────────────────────────────

const VALID_CRITERION_TYPES = new Set<CriterionType>(['FINANCIAL', 'TECHNICAL', 'OTHERS']);
const VALID_MATERIALITIES = new Set<ClauseMateriality>([
  'MANDATORY',
  'EVALUATED_SCORE',
  'INFORMATIONAL',
  'DISQUALIFYING'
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
  'OTHER'
]);
const VALID_CATEGORIES = new Set<PageDetectedCategory>([
  'FINANCIAL',
  'TECHNICAL',
  'OTHERS',
  'GENERAL_CONDITIONS',
  'LEGAL_ADMIN',
  'IRRELEVANT',
  'UNKNOWN'
]);
const VALID_TABLE_CATEGORIES = new Set([
  'FINANCIAL',
  'TECHNICAL',
  'OTHERS',
  'OTHER_ELIGIBILITY',
  'BID_SUBMISSION',
  'CONTRACT_TERMS',
  'GENERAL'
]);

export interface SchemaValidationResult {
  valid: boolean;
  data: {
    pages_processed: ProcessedPageItem[];
    structural_anchors: ExtractedAnchorItem[];
    structured_tables: ExtractedTableItem[];
    extracted_clauses: ExtractedClauseItem[];
  };
  errors: string[];
}

/**
 * Validates raw Gemini Vision JSON output against strict runtime bounds and types.
 * Preserves full table matrix structures (header_levels, merged spans, empty cells, flags).
 */
export function validateExtractionSchema(
  raw: any,
  startPage: number,
  endPage: number,
  allowedPageNumbers?: number[]
): SchemaValidationResult {
  const errors: string[] = [];
  const allowedSet = allowedPageNumbers && allowedPageNumbers.length > 0 ? new Set(allowedPageNumbers) : null;
  const isPageAllowed = (pg: number): boolean => {
    if (isNaN(pg)) return false;
    if (allowedSet) return allowedSet.has(pg);
    return pg >= startPage && pg <= endPage;
  };

  if (!raw || typeof raw !== 'object') {
    return {
      valid: false,
      data: {
        pages_processed: [],
        structural_anchors: [],
        structured_tables: [],
        extracted_clauses: []
      },
      errors: ['Raw output is not a JSON object']
    };
  }

  // 1. Validate pages_processed
  const validatedPages: ProcessedPageItem[] = [];
  const rawPages = Array.isArray(raw.pages_processed) ? raw.pages_processed : [];

  for (const p of rawPages) {
    if (typeof p !== 'object' || p === null) continue;
    const pageNum = Number(p.page_number);
    if (!isPageAllowed(pageNum)) {
      errors.push(`Page number ${p.page_number} outside slice scope [${startPage}, ${endPage}]`);
      continue;
    }

    const detectedCat: PageDetectedCategory = VALID_CATEGORIES.has(p.detected_category)
      ? p.detected_category
      : 'UNKNOWN';

    validatedPages.push({
      page_number: pageNum,
      is_scanned_or_degraded: Boolean(p.is_scanned_or_degraded),
      detected_category: detectedCat,
      has_tables: Boolean(p.has_tables),
      has_qualification_criteria: Boolean(p.has_qualification_criteria),
      extracted_text_summary: typeof p.extracted_text_summary === 'string' ? p.extracted_text_summary : null
    });
  }

  // 2. Validate structural_anchors
  const validatedAnchors: ExtractedAnchorItem[] = [];
  const rawAnchors = Array.isArray(raw.structural_anchors) ? raw.structural_anchors : [];

  for (const a of rawAnchors) {
    if (typeof a !== 'object' || a === null) continue;
    const pageNum = Number(a.page_number);
    if (!isPageAllowed(pageNum)) continue;

    const anchorName = String(a.anchor_name || '').trim();
    if (!anchorName) continue;

    const anchorType: StructuralAnchorType = VALID_ANCHOR_TYPES.has(a.anchor_type)
      ? a.anchor_type
      : 'OTHER';

    validatedAnchors.push({
      anchor_type: anchorType,
      anchor_name: anchorName,
      page_number: pageNum,
      section_number: typeof a.section_number === 'string' ? a.section_number : null,
      confidence: typeof a.confidence === 'number' ? Math.min(1.0, Math.max(0.0, a.confidence)) : 0.8
    });
  }

  // 3. Validate structured_tables (preserving rich header_levels, spans, empty cells & flags)
  const validatedTables: ExtractedTableItem[] = [];
  const rawTables = Array.isArray(raw.structured_tables) ? raw.structured_tables : [];

  for (const t of rawTables) {
    if (typeof t !== 'object' || t === null) continue;
    const sPage = Number(t.start_page) || startPage;
    const ePage = Math.max(sPage, Number(t.end_page) || sPage);
    if (!isPageAllowed(sPage)) {
      errors.push(`Table dropped: start_page ${t.start_page} outside slice scope [${startPage}, ${endPage}]`);
      continue;
    }

    const tableId = String(t.table_identifier || `table_p${sPage}_${validatedTables.length + 1}`);
    const category = VALID_TABLE_CATEGORIES.has(t.category) ? t.category : 'GENERAL';

    validatedTables.push({
      table_identifier: tableId,
      start_page: sPage,
      end_page: isPageAllowed(ePage) ? ePage : sPage,
      category: category as ExtractedTableItem['category'],
      title: typeof t.title === 'string' ? t.title : null,
      expected_column_count:
        typeof t.expected_column_count === 'number' && t.expected_column_count > 0
          ? Math.trunc(t.expected_column_count)
          : undefined,
      continues_from_previous_page: Boolean(t.continues_from_previous_page),
      continues_to_next_page: Boolean(t.continues_to_next_page),
      header_levels: Array.isArray(t.header_levels) ? t.header_levels : undefined,
      headers: Array.isArray(t.headers) ? t.headers : [],
      rows: Array.isArray(t.rows) ? t.rows : [],
      footnotes: Array.isArray(t.footnotes) ? t.footnotes : [],
      is_multi_page: Boolean(t.is_multi_page) || sPage !== ePage,
      reconstruction_confidence:
        typeof t.reconstruction_confidence === 'number'
          ? Math.min(1.0, Math.max(0.0, t.reconstruction_confidence))
          : 0.8
    });
  }

  // 4. Validate extracted_clauses
  const validatedClauses: ExtractedClauseItem[] = [];
  const rawClauses = Array.isArray(raw.extracted_clauses) ? raw.extracted_clauses : [];

  for (const c of rawClauses) {
    if (typeof c !== 'object' || c === null) continue;
    const sourcePage = Number(c.source_page);
    if (!isPageAllowed(sourcePage)) {
      errors.push(`Clause dropped: source_page ${c.source_page} outside batch [${startPage}, ${endPage}]`);
      continue;
    }

    const quote = String(c.verbatim_quote || '').trim();
    if (!quote || quote.length < 5) {
      errors.push(`Clause dropped on page ${sourcePage}: empty or too short verbatim_quote`);
      continue;
    }

    const critType: CriterionType = VALID_CRITERION_TYPES.has(c.criterion_type)
      ? c.criterion_type
      : 'OTHERS';

    const materiality: ClauseMateriality = VALID_MATERIALITIES.has(c.materiality)
      ? c.materiality
      : 'MANDATORY';

    let numVal: number | null = null;
    if (typeof c.extracted_numeric_value === 'number' && !isNaN(c.extracted_numeric_value)) {
      numVal = c.extracted_numeric_value;
    } else if (typeof c.extracted_numeric_value === 'string') {
      const parsed = parseFloat(c.extracted_numeric_value.replace(/[^0-9.]/g, ''));
      if (!isNaN(parsed)) numVal = parsed;
    }

    validatedClauses.push({
      criterion_type: critType,
      clause_number: typeof c.clause_number === 'string' ? c.clause_number : null,
      source_page: sourcePage,
      verbatim_quote: quote,
      summary: String(c.summary || quote.slice(0, 80)),
      materiality,
      parameter_key: typeof c.parameter_key === 'string' ? c.parameter_key : null,
      extracted_numeric_value: numVal,
      extracted_unit: typeof c.extracted_unit === 'string' ? c.extracted_unit : null,
      required_period: typeof c.required_period === 'string' ? c.required_period : null,
      reference_period: typeof c.reference_period === 'string' ? c.reference_period : null,
      measurement_conditions: typeof c.measurement_conditions === 'string' ? c.measurement_conditions : null,
      confidence: typeof c.confidence === 'number' ? Math.min(1.0, Math.max(0.0, c.confidence)) : 0.85,
      taxonomy_group: typeof c.taxonomy_group === 'string' ? c.taxonomy_group : null,
      alternative_group_id: typeof c.alternative_group_id === 'string' ? c.alternative_group_id : null,
      table_identifier: typeof c.table_identifier === 'string' ? c.table_identifier : null,
      table_cell_address: typeof c.table_cell_address === 'string' ? c.table_cell_address : null
    });
  }

  return {
    valid: true,
    data: {
      pages_processed: validatedPages,
      structural_anchors: validatedAnchors,
      structured_tables: validatedTables,
      extracted_clauses: validatedClauses
    },
    errors
  };
}

/**
 * Attempts structural repair on truncated or malformed JSON from LLM responses.
 */
export function tryRepairJson(jsonStr: string): any {
  try {
    return JSON.parse(jsonStr);
  } catch (_e) {
    let repaired = jsonStr.trim();
    const quoteCount = (repaired.match(/(?<!\\)"/g) || []).length;
    if (quoteCount % 2 !== 0) {
      repaired += '"';
    }
    repaired = repaired.replace(/,\s*([}\]])/g, '$1');
    const openBraces = (repaired.match(/\{/g) || []).length;
    const closeBraces = (repaired.match(/\}/g) || []).length;
    const openBrackets = (repaired.match(/\[/g) || []).length;
    const closeBrackets = (repaired.match(/\]/g) || []).length;
    for (let i = 0; i < openBrackets - closeBrackets; i++) repaired += ']';
    for (let i = 0; i < openBraces - closeBraces; i++) repaired += '}';
    return JSON.parse(repaired);
  }
}

// ─── GEMINI VISION EXTRACTION (SINGLE BATCH) ────────────────────────────────

function buildEmptyFailedBatch(
  range: BatchPageRange,
  pageNumbers: number[],
  modelUsed: string,
  status: VisionBatchResult['status'],
  attempts: BatchAttemptRecord[],
  errorMessage: string,
  finishReason?: string
): VisionBatchResult {
  const promptTokens = attempts.reduce((acc, a) => acc + a.promptTokens, 0);
  const candidatesTokens = attempts.reduce((acc, a) => acc + a.candidatesTokens, 0);
  const thinkingTokens = attempts.reduce((acc, a) => acc + a.thinkingTokens, 0);
  const totalTokens = attempts.reduce((acc, a) => acc + a.totalTokens, 0);
  const marketValue = attempts.reduce((acc, a) => acc + a.estimatedMarketValueUsd, 0);
  const latencyMs = attempts.reduce((acc, a) => acc + a.latencyMs, 0);

  return {
    batchIndex: range.batchIndex,
    startPage: range.startPage,
    endPage: range.endPage,
    pageNumbers,
    modelUsed,
    finishReason,
    pages_processed: [],
    structural_anchors: [],
    structured_tables: [],
    extracted_clauses: [],
    token_metrics: {
      promptTokenCount: promptTokens,
      candidatesTokenCount: candidatesTokens,
      thinkingTokenCount: thinkingTokens,
      totalTokenCount: totalTokens,
      estimatedMarketValueUsd: marketValue,
      payableCostUsd: 0.0,
      costUsd: marketValue,
      latencyMs
    },
    attempts,
    status,
    ocrFallbackPages: [],
    errorMessage
  };
}

/**
 * Extracts criteria & complete tables from a sliced PDF batch using Gemini Vision
 * (or offline `customBatchExecutor` when running verification tests).
 * Strictly enforces `billingSafeguards.ts` BEFORE making any live API call.
 */
export async function extractBatchWithGeminiVision(
  pdfSliceBuffer: Buffer,
  range: BatchPageRange,
  options?: GeminiVisionOptions
): Promise<VisionBatchResult> {
  const pageNumbers =
    range.pageNumbers && range.pageNumbers.length > 0
      ? [...range.pageNumbers].sort((a, b) => a - b)
      : Array.from({ length: Math.max(1, range.endPage - range.startPage + 1) }, (_, idx) => range.startPage + idx);

  // Offline / Test Execution Hook (zero HTTP calls)
  if (options?.customBatchExecutor) {
    const t0 = Date.now();
    const mockOut = await options.customBatchExecutor(pdfSliceBuffer, range, pageNumbers);
    const latencyMs = mockOut.latencyMs ?? Math.max(1, Date.now() - t0);
    const model = mockOut.modelUsed || options.modelName || DEFAULT_MODELS_CHAIN[0];
    const promptTokens = mockOut.promptTokens ?? 800;
    const outputTokens = mockOut.outputTokens ?? 400;
    const thinkingTokens = mockOut.thinkingTokens ?? 0;
    const totalTokens = promptTokens + outputTokens + thinkingTokens;
    const marketValue = calculateTokenCost(model, promptTokens, outputTokens, thinkingTokens, options.pricingTable);

    if (mockOut.finishReason === 'MAX_TOKENS') {
      const attemptRec: BatchAttemptRecord = {
        attemptNumber: 1,
        model,
        status: 'MAX_TOKENS_TRUNCATED',
        promptTokens,
        candidatesTokens: outputTokens,
        thinkingTokens,
        totalTokens,
        estimatedMarketValueUsd: marketValue,
        payableCostUsd: 0.0,
        costUsd: marketValue,
        latencyMs,
        error: 'Gemini output truncated at MAX_TOKENS; batch must be bisected.'
      };
      return buildEmptyFailedBatch(
        range,
        pageNumbers,
        model,
        'TRUNCATED_NEEDS_BISECTION',
        [attemptRec],
        attemptRec.error!,
        'MAX_TOKENS'
      );
    }

    const validation = validateExtractionSchema(mockOut.rawJson, range.startPage, range.endPage, pageNumbers);
    const ocrPages = validation.data.pages_processed
      .filter(p => p.is_scanned_or_degraded)
      .map(p => p.page_number);

    return {
      batchIndex: range.batchIndex,
      startPage: range.startPage,
      endPage: range.endPage,
      pageNumbers,
      modelUsed: model,
      finishReason: mockOut.finishReason || 'STOP',
      pages_processed: validation.data.pages_processed,
      structural_anchors: validation.data.structural_anchors,
      structured_tables: validation.data.structured_tables,
      extracted_clauses: validation.data.extracted_clauses,
      token_metrics: {
        promptTokenCount: promptTokens,
        candidatesTokenCount: outputTokens,
        thinkingTokenCount: thinkingTokens,
        totalTokenCount: totalTokens,
        estimatedMarketValueUsd: marketValue,
        payableCostUsd: 0.0,
        costUsd: marketValue,
        latencyMs
      },
      attempts: [
        {
          attemptNumber: 1,
          model,
          status: 'SUCCEEDED',
          promptTokens,
          candidatesTokens: outputTokens,
          thinkingTokens,
          totalTokens,
          estimatedMarketValueUsd: marketValue,
          payableCostUsd: 0.0,
          costUsd: marketValue,
          latencyMs,
          error: null
        }
      ],
      status: ocrPages.length > 0 ? 'OCR_FALLBACK_REQUIRED' : 'SUCCESS',
      ocrFallbackPages: ocrPages,
      errorMessage: validation.errors.length > 0 ? validation.errors.join('; ') : null
    };
  }

  // ─── LIVE API SECURITY & BILLING GUARD (MUST EXECUTE BEFORE ANY FETCH) ─────
  const apiKey = (options?.apiKey || process.env.GEMINI_API_KEY || '').trim().replace(/^["']|["']$/g, '');
  const projectTier = options?.developerApiProjectTier ?? ELIGIBILITY_CONFIG.models.developerApiProjectTierDefault;
  const configuredModel = resolveConfiguredEligibilityGeminiModel(options?.modelName);
  const candidateModels = [configuredModel];

  // Filter strictly to permissible free models — never allow paid/external fallback models
  const modelChain: string[] = [];
  for (const candidateModel of candidateModels) {
    if (!PERMISSIBLE_FREE_MODELS.has(candidateModel)) {
      if (candidateModel === candidateModels[0]) {
        return buildEmptyFailedBatch(
          range,
          pageNumbers,
          candidateModel,
          'BILLING_ERROR',
          [],
          `[BILLING_POLICY_VIOLATION] Model '${candidateModel}' is not on the permissible Gemini Developer API Free Tier allowlist.`
        );
      }
      continue;
    }
    const candidateBilling = verifyDeveloperApiFreeTier({
      apiKeyPresent: Boolean(apiKey),
      developerApiProjectTier: projectTier,
      hasGoogleAiProSubscription: Boolean(options?.hasGoogleAiProSubscription),
      modelName: candidateModel
    });
    if (enforceBillingGate(candidateBilling).permitted) {
      modelChain.push(candidateModel);
    }
  }

  if (modelChain.length === 0) {
    const primaryRequested = candidateModels[0] || 'UNAPPROVED';
    const primaryStatus = verifyDeveloperApiFreeTier({
      apiKeyPresent: Boolean(apiKey),
      developerApiProjectTier: projectTier,
      hasGoogleAiProSubscription: Boolean(options?.hasGoogleAiProSubscription),
      modelName: primaryRequested
    });
    const gate = enforceBillingGate(primaryStatus);
    const reasonMsg = redactApiKeyFromMessage(
      gate.reason || 'Live Gemini Vision call blocked by zero-cost billing safeguard policy.'
    );
    return buildEmptyFailedBatch(
      range,
      pageNumbers,
      primaryRequested,
      'BILLING_ERROR',
      [
        {
          attemptNumber: 1,
          model: primaryRequested,
          status: 'BILLING_ERROR',
          promptTokens: 0,
          candidatesTokens: 0,
          thinkingTokens: 0,
          totalTokens: 0,
          estimatedMarketValueUsd: 0,
          payableCostUsd: 0.0,
          costUsd: 0,
          latencyMs: 0,
          error: reasonMsg
        }
      ],
      reasonMsg
    );
  }

  const maxRetries = Math.min(Math.max(0, options?.maxRetries ?? 2), MAX_FREE_TIER_RETRIES);
  const b64Pdf = pdfSliceBuffer.toString('base64');
  const prompt =
    options?.promptMode === 'RECITATION_PARAPHRASED'
      ? buildRecitationSafeExtractionPrompt(pageNumbers)
      : buildVisionExtractionPrompt(pageNumbers);

  let lastError: any = null;
  let lastQuotaKind: GeminiErrorKind | null = null;
  let lastRecommendedPauseStatus: 'PAUSED_RETRY' | 'PAUSED_QUOTA' | 'FAILED' | null = null;
  let lastRetryAfterMs: number | null = null;
  let hardQuotaOrBillingHalt = false;
  const attempts: BatchAttemptRecord[] = [];

  for (let modelIdx = 0; modelIdx < modelChain.length; modelIdx++) {
    const model = modelChain[modelIdx];
    const hasFallbackRemaining = modelIdx < modelChain.length - 1;
    if (hardQuotaOrBillingHalt) break;
    let attempt = 0;
    while (attempt <= maxRetries) {
      attempt++;
      const t0 = Date.now();
      try {
        const url = `https://generativelanguage.googleapis.com/v1beta/models/${encodeURIComponent(model)}:generateContent`;
        assertGoogleGeminiOnlyEndpoint(url);
        const payload = {
          contents: [
            {
              parts: [
                {
                  inlineData: {
                    mimeType: 'application/pdf',
                    data: b64Pdf
                  }
                },
                {
                  text: prompt
                }
              ]
            }
          ],
          generationConfig: {
            responseMimeType: 'application/json',
            temperature: options?.temperature ?? 0.0,
            maxOutputTokens: options?.maxOutputTokens ?? 16384
          }
        };

        const defaultTimeoutMs = hasFallbackRemaining ? 20000 : 60000;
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
            'x-goog-api-key': apiKey
          },
          body: JSON.stringify(payload),
          signal: AbortSignal.timeout(effectiveTimeoutMs)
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
          lastError = new Error(`[${model}] ${quotaClass.userMessage}`);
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
            model,
            failPromptTokens,
            failCandidatesTokens,
            failThinkingTokens,
            options?.pricingTable
          );

          attempts.push({
            attemptNumber: attempts.length + 1,
            model,
            status:
              quotaClass.kind === 'BILLING_REQUIRED' ||
                quotaClass.kind === 'MODEL_UNAVAILABLE_ON_FREE_TIER'
                ? 'BILLING_ERROR'
                : quotaClass.kind === 'MODEL_OVERLOADED'
                  ? 'UNAVAILABLE'
                  : response.status === 429 ||
                    quotaClass.kind === 'RPM_RATE_LIMIT' ||
                    quotaClass.kind === 'TPM_RATE_LIMIT' ||
                    quotaClass.kind === 'HARD_QUOTA_EXHAUSTED'
                    ? 'RATE_LIMITED'
                    : response.status === 503
                      ? 'UNAVAILABLE'
                      : 'FAILED',
            promptTokens: failPromptTokens,
            candidatesTokens: failCandidatesTokens,
            thinkingTokens: failThinkingTokens,
            totalTokens: failTotalTokens,
            estimatedMarketValueUsd: failMarketValue,
            payableCostUsd: 0.0,
            costUsd: failMarketValue,
            latencyMs,
            error: quotaClass.userMessage
          });

          // Never retry permanent billing, auth/permission, free-tier limit:0, or daily RPD quota errors;
          // halt cleanly (do NOT throw unhandled exception) so checkpoint and uploaded PDF remain preserved.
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
            // If Gemini explicitly asks to wait longer than 15s, pause cleanly instead of burning serverless time
            const MAX_IN_INVOCATION_WAIT_MS = 15000;
            if (typeof retryAfterMs === 'number' && retryAfterMs > MAX_IN_INVOCATION_WAIT_MS) {
              hardQuotaOrBillingHalt = true;
              break;
            }
            if (attempt <= maxRetries) {
              const backoffMs = computeBackoffWithJitterMs(attempt, {
                baseMs: 2500,
                maxMs: MAX_IN_INVOCATION_WAIT_MS,
                retryAfterMs,
                jitterMs: 750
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
            break;
          }

          if (response.status === 404) {
            break;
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
          model,
          promptTokens,
          candidatesTokens,
          thinkingTokens,
          options?.pricingTable
        );

        // If response hit MAX_TOKENS, reject partial output and request safe batch bisection
        if (finishReason === 'MAX_TOKENS') {
          attempts.push({
            attemptNumber: attempts.length + 1,
            model,
            status: 'MAX_TOKENS_TRUNCATED',
            promptTokens,
            candidatesTokens,
            thinkingTokens,
            totalTokens,
            estimatedMarketValueUsd: estimatedMarketValue,
            payableCostUsd: 0.0,
            costUsd: estimatedMarketValue,
            latencyMs,
            error: 'Output hit MAX_TOKENS limit; batch must be bisected into smaller page slices.'
          });
          return buildEmptyFailedBatch(
            range,
            pageNumbers,
            model,
            'TRUNCATED_NEEDS_BISECTION',
            attempts,
            'Output hit MAX_TOKENS limit; batch must be bisected.',
            'MAX_TOKENS'
          );
        }

        if (!rawJsonText || !String(rawJsonText).trim()) {
          const emptyClass = classifyEmptyGeminiCandidate(resData, model, range.batchIndex, pageNumbers);
          console.warn(
            `[GEMINI_EMPTY_CANDIDATE] model=${model} batchIndex=${range.batchIndex} pages=[${pageNumbers.join(',')}] finishReason=${emptyClass.finishReason} blockReason=${emptyClass.blockReason ?? 'NONE'} kind=${emptyClass.kind}`
          );
          attempts.push({
            attemptNumber: attempts.length + 1,
            model,
            status: emptyClass.shouldBisect ? 'MAX_TOKENS_TRUNCATED' : 'FAILED',
            promptTokens,
            candidatesTokens,
            thinkingTokens,
            totalTokens,
            estimatedMarketValueUsd: estimatedMarketValue,
            payableCostUsd: 0.0,
            costUsd: estimatedMarketValue,
            latencyMs,
            error: emptyClass.userMessage
          });
          if (emptyClass.shouldBisect) {
            return buildEmptyFailedBatch(
              range,
              pageNumbers,
              model,
              'TRUNCATED_NEEDS_BISECTION',
              attempts,
              emptyClass.userMessage,
              emptyClass.finishReason
            );
          }
          if (emptyClass.kind === 'RECITATION_SINGLE_PAGE') {
            // Single-page RECITATION: never repeat identical prompt; return distinct status for paraphrased/local fallback
            return buildEmptyFailedBatch(
              range,
              pageNumbers,
              model,
              'RECITATION_SINGLE_PAGE',
              attempts,
              emptyClass.userMessage,
              emptyClass.finishReason
            );
          }
          // Safety/policy block or single-page empty candidate: stop immediately without looping retries
          return buildEmptyFailedBatch(
            range,
            pageNumbers,
            model,
            'FAILED',
            attempts,
            emptyClass.userMessage,
            emptyClass.finishReason
          );
        }

        attempts.push({
          attemptNumber: attempts.length + 1,
          model,
          status: 'SUCCEEDED',
          promptTokens,
          candidatesTokens,
          thinkingTokens,
          totalTokens,
          estimatedMarketValueUsd: estimatedMarketValue,
          payableCostUsd: 0.0,
          costUsd: estimatedMarketValue,
          latencyMs,
          error: null
        });

        let parsedJson: any;
        try {
          parsedJson = JSON.parse(rawJsonText.trim());
        } catch (_jsonErr: any) {
          parsedJson = tryRepairJson(rawJsonText.trim());
        }

        const validation = validateExtractionSchema(parsedJson, range.startPage, range.endPage, pageNumbers);
        const ocrPages = validation.data.pages_processed
          .filter(p => p.is_scanned_or_degraded)
          .map(p => p.page_number);

        const aggregatedPromptTokens = attempts.reduce((acc, a) => acc + a.promptTokens, 0);
        const aggregatedCandidatesTokens = attempts.reduce((acc, a) => acc + a.candidatesTokens, 0);
        const aggregatedThinkingTokens = attempts.reduce((acc, a) => acc + a.thinkingTokens, 0);
        const aggregatedTotalTokens = attempts.reduce((acc, a) => acc + a.totalTokens, 0);
        const aggregatedMarketValue = attempts.reduce((acc, a) => acc + a.estimatedMarketValueUsd, 0);
        const aggregatedLatencyMs = attempts.reduce((acc, a) => acc + a.latencyMs, 0);

        return {
          batchIndex: range.batchIndex,
          startPage: range.startPage,
          endPage: range.endPage,
          pageNumbers,
          modelUsed: model,
          finishReason,
          pages_processed: validation.data.pages_processed,
          structural_anchors: validation.data.structural_anchors,
          structured_tables: validation.data.structured_tables,
          extracted_clauses: validation.data.extracted_clauses,
          token_metrics: {
            promptTokenCount: aggregatedPromptTokens,
            candidatesTokenCount: aggregatedCandidatesTokens,
            thinkingTokenCount: aggregatedThinkingTokens,
            totalTokenCount: aggregatedTotalTokens,
            estimatedMarketValueUsd: aggregatedMarketValue,
            payableCostUsd: 0.0,
            costUsd: aggregatedMarketValue,
            latencyMs: aggregatedLatencyMs
          },
          attempts,
          status: ocrPages.length > 0 ? 'OCR_FALLBACK_REQUIRED' : 'SUCCESS',
          extractionMethod:
            options?.promptMode === 'RECITATION_PARAPHRASED'
              ? 'GEMINI_VISION_PARAPHRASED'
              : 'GEMINI_VISION',
          ocrFallbackPages: ocrPages,
          errorMessage: validation.errors.length > 0 ? validation.errors.join('; ') : null
        };
      } catch (err: any) {
        lastError = err;
        const latencyMs = Date.now() - t0;
        const isBillingErr = (err?.message || '').includes('BILLING_POLICY_VIOLATION');
        attempts.push({
          attemptNumber: attempts.length + 1,
          model,
          status: isBillingErr ? 'BILLING_ERROR' : 'FAILED',
          promptTokens: 0,
          candidatesTokens: 0,
          thinkingTokens: 0,
          totalTokens: 0,
          estimatedMarketValueUsd: 0,
          payableCostUsd: 0.0,
          costUsd: 0,
          latencyMs,
          error: err?.message || String(err)
        });
        if (isBillingErr) throw err;
        const isTimeoutErr =
          err?.name === 'TimeoutError' ||
          err?.name === 'AbortError' ||
          /timeout|aborted/i.test(String(err?.message || ''));
        if (isTimeoutErr && typeof options?.requestTimeoutMs === 'number' && Number.isFinite(options.requestTimeoutMs)) {
          // Invocation-budget timeout: pause cleanly as retryable transient timeout instead of burning retries past Vercel's ceiling
          attempts[attempts.length - 1].status = 'UNAVAILABLE';
          lastQuotaKind = 'TRANSIENT_RATE_LIMIT';
          lastRecommendedPauseStatus = 'PAUSED_RETRY';
          break;
        }
        if (isTimeoutErr && hasFallbackRemaining) {
          // Do not waste 3x retries on a hung primary model when a verified Free-tier fallback is ready
          break;
        }
        if (attempt <= maxRetries) {
          await new Promise(r => setTimeout(r, 1500 * attempt));
        }
      }
    }
  }

  const finalStatus = attempts.some(a => a.status === 'BILLING_ERROR')
    ? 'BILLING_ERROR'
    : attempts.some(a => a.status === 'RATE_LIMITED' || a.status === 'UNAVAILABLE')
      ? 'RATE_LIMITED'
      : 'FAILED';
  const failedBatch = buildEmptyFailedBatch(
    range,
    pageNumbers,
    attempts[attempts.length - 1]?.model || 'NONE',
    finalStatus,
    attempts,
    redactApiKeyFromMessage(lastError?.message || 'All Gemini vision models failed for batch.')
  );
  failedBatch.quotaKind = lastQuotaKind;
  failedBatch.recommendedPauseStatus = lastRecommendedPauseStatus;
  failedBatch.recommendedRetryAfterMs = lastRetryAfterMs;
  return failedBatch;
}

// ─── GRANULAR PARAMETER KEY REFINEMENT (PHASE D4.4.52) ──────────────────────

const GENERIC_COARSE_PARAM_KEYS = new Set([
  '',
  'similar_work',
  'similar_works',
  'physical_qualification',
  'physical_criteria',
  'technical_qualification',
  'technical_criteria',
  'financial_qualification',
  'financial_criteria',
  'eligibility',
  'qualification',
  'other',
  'others',
  'general',
  'document',
  'submission',
]);

/**
 * Deterministically assigns a granular, non-colliding `parameter_key` whenever an extracted
 * clause has a missing or overly coarse key (such as "similar_work" or "physical_qualification").
 * Prevents unrelated physical criteria (metallic pipeline, non-metallic pipeline, pumping, WTP,
 * ESR, sump, intake well, O&M experience) and monetary similar-work value from colliding in
 * reconciliation or cross-page conflict detection.
 */
export function normalizeGranularParameterKey(clause: Pick<
  ExtractedClauseItem,
  'parameter_key' | 'clause_number' | 'summary' | 'verbatim_quote' | 'extracted_unit' | 'criterion_type'
>): string | null {
  const existing = String(clause.parameter_key || '').trim().toLowerCase();
  const text = `${clause.clause_number || ''} ${clause.summary || ''} ${clause.verbatim_quote || ''}`.toLowerCase();
  const unit = String(clause.extracted_unit || '').trim().toLowerCase();
  const isCurrencyUnit = /^(?:inr|rs\.?|₹|cr(?:ore)?s?\.?|lakh(?:s)?|lac(?:s)?)$/.test(unit);

  // Phase D4.4.64: Deterministically separate known misgrouped keys (DLP vs O&M,
  // e-procurement portal / digital signature vs contractor_registration / power_of_attorney)
  if (existing && !GENERIC_COARSE_PARAM_KEYS.has(existing)) {
    const corrected = refineMisclassifiedParameterKey({
      parameterKey: existing,
      clauseNumber: clause.clause_number,
      summary: clause.summary,
      verbatimQuote: clause.verbatim_quote,
    });
    if (corrected && corrected !== existing) {
      return corrected;
    }
  }

  // Only override when key is absent, coarse/generic, or clearly conflating monetary & physical dimensions
  const needsRefinement =
    GENERIC_COARSE_PARAM_KEYS.has(existing) ||
    (existing === 'similar_work' && !isCurrencyUnit);

  if (!needsRefinement) {
    return existing || null;
  }

  // 1. Bid Capacity (e.g. Clause 4.1.6)
  if (/\b(?:available\s*)?bid(?:ding)?\s*capacity\b/.test(text)) return 'bid_capacity';

  // 2. Specific Financial Metrics
  if (/\bnet\s*cash\s*accrual/i.test(text)) return 'net_cash_accrual';
  if (/\b(?:net\s*)?working\s*capital\b/i.test(text)) return 'net_working_capital';
  if (/\bnet\s*worth\b/i.test(text)) return 'net_worth';
  if (/\bbank\s*solvency|solvency\s*cert/i.test(text)) return 'bank_solvency';
  if (/\b(?:annual|average|peak)\s*(?:financial\s*)?turnover\b/i.test(text)) return 'annual_turnover';

  // 3. Assured Pipe Supply / Manufacturer MOU (e.g. Clause 3.7(d), Form-23, Form-24)
  if (/\bassured\s*pipe\s*supply|pipe\s*manufacturer.*mou|\bmou\b.*pipe\s*manufacturer|form[-–\s]*23|form[-–\s]*24/i.test(text)) {
    return 'assured_pipe_supply_mou';
  }

  // 4. Granular Physical / Technical Criteria (each gets its own non-colliding key)
  if (/\bnon[- ]?metallic\s*pipe|\b(?:hdpe|pvc|o-?pvc|upvc|grp)\s*pipe/i.test(text)) {
    return 'physical_non_metallic_pipeline';
  }
  if (/\bmetallic\s*pipe|\b(?:di|ms|ci|ductile\s*iron|mild\s*steel)[- ]?(?:k\d+)?\s*(?:rising\s*main\s*)?pipe/i.test(text)) {
    return 'physical_metallic_pipeline';
  }
  if (/\bpump(?:ing)?\s*machinery|\belectro[- ]?mechanical\s*works?\b.*\b(?:kw|mw|hp)\b/i.test(text)) {
    return 'physical_pumping_machinery';
  }
  if (/\bwater\s*treatment\s*plant\b|\bwtp\b/i.test(text)) {
    return 'physical_wtp';
  }
  if (/\belevated\s*(?:water\s*)?storage\s*reservoir|\besr\b|\boht\b|\boverhead\s*tank\b/i.test(text)) {
    return 'physical_esr';
  }
  if (/\bstorage\s*sump|\bground\s*(?:level\s*)?(?:storage\s*)?(?:sump|reservoir)|\bglsr\b|\brcc\s*sump\b/i.test(text)) {
    return 'physical_storage_sump';
  }
  if (/\bintake\s*well|\bintake\s*structure/i.test(text)) {
    return 'physical_intake_well';
  }
  if (/\b(?:operation\s*(?:&|and)\s*maintenance|o\s*&\s*m)\b.*\b(?:experience|completed|executed|annual\s*o\s*&\s*m)\b/i.test(text)) {
    return 'om_experience';
  }

  // 5. Monetary Similar Work Value (e.g. Clause 4.1.5 — strictly separated from physical pipeline km/dia)
  if (
    /\bsimilar\s*(?:nature\s*(?:of\s*)?)?(?:work|contract)|completed.*(?:one|two|three)\s*contract/i.test(text) &&
    (isCurrencyUnit || /\b(?:rs\.?|₹|crore|cr|lakh|lac|%|estimated\s*cost)\b/i.test(text))
  ) {
    return 'similar_work_value';
  }

  // 6. Phase D4.4.64 fallback for coarse/empty keys (DLP, POA, Contractor Registration, Portal, Digital Signature)
  const semanticFallback = refineMisclassifiedParameterKey({
    parameterKey: existing,
    clauseNumber: clause.clause_number,
    summary: clause.summary,
    verbatimQuote: clause.verbatim_quote,
  });
  if (semanticFallback && semanticFallback !== existing) {
    return semanticFallback;
  }

  return existing || null;
}

/**
 * Deterministic, tender-agnostic supplemental clause recovery over digital page text (Phase D4.4.68).
 *
 * Recovers high-impact structured clauses that LLM batch extraction occasionally omits or truncates:
 *  1. JV financial/technical evaluation subclauses (e.g. proportionate financial stakes) — extracted
 *     strictly as tender-specific text without creating universal platform JV rules.
 *  2. O&M annual-payout "Or" alternatives (Option 2) linked via shared `alternative_group_id`.
 *  3. Complete Bid Capacity formula (`[(A × N × 2) - B]`), A/N/B definitions, and escalation notes
 *     spanning adjacent pages, without ever fabricating missing `B` or substituting zero.
 *
 * Every emitted quote and figure comes strictly verbatim from `pageTextMap`.
 */
export function recoverMissingStructuredClausesFromPageText(
  pageTextMap: Record<number, string> | Map<number, string> | undefined | null,
  existingClauses: ExtractedClauseItem[]
): ExtractedClauseItem[] {
  if (!pageTextMap) return existingClauses;

  const entries: Array<[number, string]> =
    pageTextMap instanceof Map
      ? Array.from(pageTextMap.entries())
      : Object.entries(pageTextMap)
          .map(([k, v]) => [Number(k), String(v || '')] as [number, string])
          .filter(([n]) => Number.isFinite(n) && n > 0);

  if (entries.length === 0) return existingClauses;
  const textByPage = new Map<number, string>(entries);

  const result: ExtractedClauseItem[] = existingClauses.map((c) => ({ ...c }));

  for (const [pageNum, rawText] of entries) {
    const text = String(rawText || '').replace(/\s+/g, ' ').trim();
    if (text.length < 40) continue;

    // 1. Recover omitted JV financial/technical evaluation subclause (proportionate stakes rule)
    const jvFinMatch = text.match(
      /(\([a-z]\)\s*)?(In\s+case\s+of\s+(?:a\s+)?Joint\s+Venture[\s\S]{0,520}?proportionate\s+to\s+their\s+(?:financial\s+)?stakes?[^.]*\.(?:\s*Note:[\s\S]{0,420}?\.)?)/i
    );
    if (jvFinMatch) {
      const alreadyHasJvFinOnPage = result.some(
        (c) =>
          c.source_page === pageNum &&
          /proportionate\s+to\s+their\s+(?:financial\s+)?stakes?/i.test(
            `${c.summary || ''} ${c.verbatim_quote || ''}`
          )
      );
      if (!alreadyHasJvFinOnPage) {
        const prefixMarker = (jvFinMatch[1] || '').trim();
        const prevText = String(textByPage.get(pageNum - 1) || '').replace(/\s+/g, ' ');
        const parentClauseMatch = prevText.match(/\b(\d+\.\d+)\b(?![\s\S]*\b\d+\.\d+\b)/);
        const inferredClauseNo =
          prefixMarker && parentClauseMatch
            ? `${parentClauseMatch[1]}${prefixMarker}`
            : prefixMarker || null;
        const quote = `${prefixMarker ? `${prefixMarker} ` : ''}${jvFinMatch[2].trim()}`.slice(0, 700);
        result.push({
          criterion_type: 'OTHERS',
          clause_number: inferredClauseNo,
          source_page: pageNum,
          verbatim_quote: quote,
          summary:
            'JV technical and financial evaluation rule: financial strengths considered proportionate to member financial stakes.',
          materiality: 'MANDATORY',
          parameter_key: 'jv_policy',
          extracted_numeric_value: null,
          extracted_unit: null,
          measurement_conditions:
            'Tender-specific JV financial/technical evaluation clause (applied alongside authoritative platform JV methodology).',
          confidence: 0.94,
        });
      }
    }

    // 2. Recover omitted O&M annual-payout "Or" alternative (e.g. Option 2 alongside Option 1)
    const omOpt2Match = text.match(
      /\bOr\s+(The\s+bidder\s+shall\s+have\s+successfully\s+completed\s+operation\s*(?:&|and)\s*maintenance[\s\S]{0,260}?amounting\s+to\s*(?:Rs\.?|₹|INR)\s*([\d,]+(?:\.\d+)?)[\s\S]{0,420}?annual\s+payout[^.]*\.)/i
    );
    if (omOpt2Match) {
      const parsedAmount = Number(omOpt2Match[2].replace(/,/g, ''));
      if (Number.isFinite(parsedAmount) && parsedAmount > 0) {
        const alreadyHasOpt2 = result.some(
          (c) =>
            c.source_page === pageNum &&
            typeof c.extracted_numeric_value === 'number' &&
            Math.abs(c.extracted_numeric_value - parsedAmount) <= Math.max(1000, parsedAmount * 0.01)
        );
        if (!alreadyHasOpt2) {
          const altGroupId = `om_experience_alt_p${pageNum}`;
          // Link existing Option 1 O&M criterion on the same page to the shared OR group
          const opt1 = result.find(
            (c) =>
              c.source_page === pageNum &&
              (String(c.parameter_key || '').toLowerCase() === 'om_experience' ||
                /\bo\s*&\s*m\b|operation\s*(?:&|and)\s*maintenance/i.test(`${c.summary || ''} ${c.verbatim_quote || ''}`))
          );
          if (opt1 && !opt1.alternative_group_id) {
            opt1.alternative_group_id = altGroupId;
          }
          const opt2ClauseMatch = text.match(/\b(\d+\.\d+\.\d+)\.?\s+The\s+bidder\s+shall\s+have\s+successfully\s+completed\s+operation/i);
          result.push({
            criterion_type: 'TECHNICAL',
            clause_number: opt2ClauseMatch ? opt2ClauseMatch[1] : opt1?.clause_number ?? null,
            source_page: pageNum,
            verbatim_quote: omOpt2Match[1].trim().slice(0, 700),
            summary: `O&M experience requirement (Option 2 — Annual O&M payout >= Rs. ${omOpt2Match[2]})`,
            materiality: 'DISQUALIFYING',
            parameter_key: 'om_experience',
            alternative_group_id: opt1?.alternative_group_id || altGroupId,
            extracted_numeric_value: parsedAmount,
            extracted_unit: 'INR',
            measurement_conditions:
              'Alternative O&M qualification route based on annual O&M payout to contractor for one year in a single contract.',
            confidence: 0.95,
          });
        }
      }
    }
  }

  // 3. Enrich Bid Capacity clause with full formula [(A × N × 2) - B], A/N/B definitions, and escalation note
  for (const c of result) {
    const isBidCap =
      String(c.parameter_key || '').toLowerCase() === 'bid_capacity' ||
      /\bbid(?:ding)?\s*capacity\b/i.test(`${c.summary || ''} ${c.verbatim_quote || ''}`);
    if (!isBidCap) continue;

    const p = c.source_page;
    const combinedPageText = `${textByPage.get(p) || ''} ${textByPage.get(p + 1) || ''}`
      .replace(/\s+/g, ' ')
      .trim();
    if (!combinedPageText) continue;

    const formulaMatch = combinedPageText.match(
      /Available\s+Bid\s+Capacity\s*=\s*\[?\(?\s*A\s*[×x*]\s*N\s*[×x*]\s*[\d.]+\s*\)?\s*[-–]\s*B\s*\)?\]?/i
    );
    const aDefMatch = combinedPageText.match(/\bA\s*=\s*[^.]{10,220}\./i);
    const bDefMatch = combinedPageText.match(/\bB\s*=\s*[^.]{10,260}\.(?:\s*The\s+details\s+shall\s+be\s+countersigned[^.]{5,200}\.)?/i);
    const nDefMatch = combinedPageText.match(/\bN\s*=\s*[^.]{5,180}(?:\.\s*\([\d.]+\s*Years?\)\s*i\.e\.,?\s*N\s*=\s*[\d.]+|\.)/i);
    const escMatch = combinedPageText.match(
      /(?:additional\s+weightage\s+of\s+(?:ten\s+percent|10\s*%)\s+per\s+year[^.]{0,160}\.)/i
    );

    const parts: string[] = [];
    if (formulaMatch) parts.push(`Formula: ${formulaMatch[0].trim()}`);
    if (aDefMatch) parts.push(aDefMatch[0].trim());
    if (nDefMatch) parts.push(nDefMatch[0].trim());
    if (bDefMatch) parts.push(bDefMatch[0].trim());
    if (escMatch) parts.push(`Escalation: ${escMatch[0].trim()}`);

    if (parts.length > 0) {
      const existingCond = String(c.measurement_conditions || '').trim();
      const enriched = parts.join(' | ');
      if (!existingCond.includes('Formula:')) {
        c.measurement_conditions = existingCond ? `${existingCond} | ${enriched}` : enriched;
      }
    }
  }

  return result;
}

// ─── DEDUPLICATION & OVERLAP RECONCILIATION ─────────────────────────────────

/**
 * Deduplicates identical clauses on the same page OR exact duplicate requirements repeated
 * across tender sections while keeping genuinely distinct criteria, alternative tiers
 * (e.g. 1x60% / 2x35% / 3x25% under the same clause number), and distinct physical
 * sub-criteria intact.
 */
export function reconcileClauses(
  existingClauses: ExtractedClauseItem[],
  newClauses: ExtractedClauseItem[]
): ExtractedClauseItem[] {
  const result: ExtractedClauseItem[] = existingClauses.map(c => ({
    ...c,
    parameter_key: normalizeGranularParameterKey(c),
  }));

  for (const rawNc of newClauses) {
    const nc: ExtractedClauseItem = {
      ...rawNc,
      parameter_key: normalizeGranularParameterKey(rawNc),
    };
    const normQuote = normalizeTextForSearch(nc.verbatim_quote);
    const normSummary = normalizeTextForSearch(nc.summary);
    const normUnit = String(nc.extracted_unit || '').trim().toLowerCase();

    const isDuplicate = result.some(ec => {
      const ecQuote = normalizeTextForSearch(ec.verbatim_quote);
      const ecSummary = normalizeTextForSearch(ec.summary);
      const ecUnit = String(ec.extracted_unit || '').trim().toLowerCase();
      const sameParam = !nc.parameter_key || !ec.parameter_key || nc.parameter_key === ec.parameter_key;
      const sameVal = ec.extracted_numeric_value === nc.extracted_numeric_value;
      const sameUnit = !normUnit || !ecUnit || normUnit === ecUnit;

      if (ec.source_page === nc.source_page) {
        // Exact same quote AND same value/param -> true duplicate
        if (normQuote === ecQuote && sameParam && sameVal && sameUnit) return true;
        // Same clause_number on same page is ONLY a duplicate when parameter, value, unit, and summary also match
        // (preserves Clause 4.1.5 1x60%/2x35%/3x25% alternatives and multi-item physical clauses under one section)
        if (
          nc.clause_number &&
          ec.clause_number &&
          nc.clause_number === ec.clause_number &&
          sameParam &&
          sameVal &&
          sameUnit &&
          normSummary === ecSummary
        ) {
          return true;
        }
        return false;
      }

      // Cross-section duplicate check: only deduplicate when requirement is genuinely identical
      if (normQuote.length >= 35 && normQuote === ecQuote) {
        if (sameParam && sameVal && sameUnit) return true;
      }
      if (
        nc.clause_number &&
        ec.clause_number &&
        nc.clause_number === ec.clause_number &&
        nc.parameter_key &&
        ec.parameter_key &&
        nc.parameter_key === ec.parameter_key &&
        sameVal &&
        sameUnit &&
        normSummary === ecSummary
      ) {
        return true;
      }
      return false;
    });

    if (!isDuplicate) {
      result.push(nc);
    }
  }

  return result;
}

/**
 * Deduplicates structural anchors across overlapping batches.
 */
export function reconcileAnchors(
  existingAnchors: ExtractedAnchorItem[],
  newAnchors: ExtractedAnchorItem[]
): ExtractedAnchorItem[] {
  const result = [...existingAnchors];

  for (const na of newAnchors) {
    const normName = normalizeTextForSearch(na.anchor_name);
    const isDuplicate = result.some(ea => {
      return (
        ea.page_number === na.page_number &&
        ea.anchor_type === na.anchor_type &&
        normalizeTextForSearch(ea.anchor_name) === normName
      );
    });

    if (!isDuplicate) {
      result.push(na);
    }
  }

  return result;
}

// ─── OCR FALLBACK HOOK ──────────────────────────────────────────────────────

export async function runOcrFallbackForPages(
  pages: number[],
  _pdfBuffer: Buffer
): Promise<{ ocrResults: Array<{ pageNumber: number; text: string; confidence: number }> }> {
  const ocrResults = pages.map(p => ({
    pageNumber: p,
    text: `[OCR_FALLBACK_PAGE_${p}_PROCESSED]`,
    confidence: 0.75
  }));
  return { ocrResults };
}

// ─── TABLE RECONSTRUCTION HELPER ────────────────────────────────────────────

function summarizeTableQuality(tables: StructuredTablePayload[]): TableQualitySummary {
  return {
    totalTables: tables.length,
    reliableTables: tables.filter(t => t.qualityReport?.reliabilityStatus === 'RELIABLE').length,
    needsReviewTables: tables.filter(t => t.qualityReport?.reliabilityStatus === 'NEEDS_REVIEW').length,
    unreliableTables: tables.filter(t => t.qualityReport?.reliabilityStatus === 'UNRELIABLE').length,
    multiPageTables: tables.filter(t => t.isMultiPage).length
  };
}

// ─── MULTI-BATCH DOCUMENT EXTRACTION (LEGACY WRAPPER + RESUMABLE ENGINE) ───

/**
 * Standard sequential multi-batch extractor (now powered by pure-JS `pdf-lib` slicing and
 * connected directly to `reconstructTablesFromVision`).
 */
export async function extractMultiBatchDocument(
  pdfBuffer: Buffer,
  totalPages: number,
  options?: GeminiVisionOptions
): Promise<MultiBatchExtractionResult> {
  const ranges = generateBatchPageRanges(totalPages, BATCH_SIZE_DEFAULT, OVERLAP_PAGES_DEFAULT);
  const batches: VisionBatchResult[] = [];

  let accumulatedClauses: ExtractedClauseItem[] = [];
  let accumulatedAnchors: ExtractedAnchorItem[] = [];
  const accumulatedRawTables: Array<ExtractedTableItem & { _batchIndex: number }> = [];
  const pageDispositions: Record<number, PageDisposition> = {};
  const ocrFallbackPagesSet = new Set<number>();
  const allOverlapPagesSet = new Set<number>();

  let totalPromptTokens = 0;
  let totalOutputTokens = 0;
  let totalThinkingTokens = 0;
  let totalMarketValue = 0;

  const interBatchDelayMs = options?.interBatchDelayMs ?? INTER_BATCH_DELAY_MS_DEFAULT;

  for (let i = 0; i < ranges.length; i++) {
    const range = ranges[i];
    for (const op of range.overlapPages) allOverlapPagesSet.add(op);

    const estimatedBatchPromptTokens = (range.endPage - range.startPage + 1) * 520 + 500;
    const estimatedBatchOutputTokens = 3000;
    const estimatedBatchCost = calculateTokenCost(
      options?.modelName || DEFAULT_MODELS_CHAIN[0],
      estimatedBatchPromptTokens,
      estimatedBatchOutputTokens,
      0,
      options?.pricingTable
    );

    if (options?.budgetLimitUsd && totalMarketValue + estimatedBatchCost > options.budgetLimitUsd) {
      break;
    }

    const sliceBuf = await slicePdfBufferPureJs(pdfBuffer, range.startPage, range.endPage, totalPages);
    const batchResult = await extractBatchWithGeminiVision(sliceBuf, range, options);
    batches.push(batchResult);

    totalPromptTokens += batchResult.token_metrics.promptTokenCount;
    totalOutputTokens += batchResult.token_metrics.candidatesTokenCount;
    totalThinkingTokens += batchResult.token_metrics.thinkingTokenCount;
    totalMarketValue += batchResult.token_metrics.estimatedMarketValueUsd;

    for (const p of batchResult.pages_processed) {
      if (p.is_scanned_or_degraded) {
        pageDispositions[p.page_number] = 'NEEDS_REVIEW';
        ocrFallbackPagesSet.add(p.page_number);
      } else if (p.has_qualification_criteria || p.has_tables) {
        pageDispositions[p.page_number] = 'RELEVANT';
      } else if (!pageDispositions[p.page_number] || pageDispositions[p.page_number] === 'PENDING') {
        pageDispositions[p.page_number] = 'PROCESSING';
      }
    }

    accumulatedClauses = reconcileClauses(accumulatedClauses, batchResult.extracted_clauses);
    accumulatedAnchors = reconcileAnchors(accumulatedAnchors, batchResult.structural_anchors);

    for (const tbl of batchResult.structured_tables) {
      accumulatedRawTables.push({ ...tbl, _batchIndex: range.batchIndex });
    }

    if (options?.onBatchComplete) {
      options.onBatchComplete(batchResult);
    }

    if (
      batchResult.status === 'RATE_LIMITED' ||
      batchResult.status === 'FAILED' ||
      batchResult.status === 'BILLING_ERROR'
    ) {
      break;
    }

    if (i < ranges.length - 1 && interBatchDelayMs > 0) {
      await new Promise(r => setTimeout(r, interBatchDelayMs));
    }
  }

  const reconstructedTables = reconstructTablesFromVision(
    accumulatedRawTables,
    Array.from(allOverlapPagesSet)
  );

  const categoryOrder: Record<CriterionType, number> = {
    FINANCIAL: 1,
    TECHNICAL: 2,
    OTHERS: 3
  };
  accumulatedClauses.sort((a, b) => {
    const catDiff = categoryOrder[a.criterion_type] - categoryOrder[b.criterion_type];
    if (catDiff !== 0) return catDiff;
    return a.source_page - b.source_page;
  });

  return {
    totalPages,
    totalBatches: batches.length,
    batches,
    all_clauses: accumulatedClauses,
    all_anchors: accumulatedAnchors,
    all_tables: accumulatedRawTables,
    reconstructed_tables: reconstructedTables,
    table_quality_summary: summarizeTableQuality(reconstructedTables),
    page_dispositions: pageDispositions,
    ocr_fallback_pages: Array.from(ocrFallbackPagesSet).sort((a, b) => a - b),
    total_prompt_tokens: totalPromptTokens,
    total_output_tokens: totalOutputTokens,
    total_thinking_tokens: totalThinkingTokens,
    estimated_market_value_usd: totalMarketValue,
    payable_cost_usd: 0.0,
    total_cost_usd: totalMarketValue,
    total_attempts: batches.reduce((acc, b) => acc + b.attempts.length, 0)
  };
}

export interface ResumableExtractionOptions extends GeminiVisionOptions {
  jobId?: string;
  filename?: string;
  checkpointStore?: ExtractionCheckpointStore;
  precomputedTriage?: PdfTriageReport;
  denseBatchSize?: number;
  standardBatchSize?: number;
  /**
   * Optional restricted batch list for targeted verification runs.
   * Note: coverage.isComplete remains false whenever any document page is left pending.
   */
  overrideBatchPlan?: PdfTriageReport['adaptiveBatches'];
  maxBatchesPerInvocation?: number;
  /** Optional wall-clock budget (ms) per serverless invocation to stop cleanly before platform timeout. */
  maxInvocationDurationMs?: number;
  /** Optional request start timestamp (epoch ms) so the wall-clock budget includes download, PDF validation, and triage. */
  invocationStartedAtMs?: number;
  /** Minimum remaining budget (ms) required before starting another batch (reserves headroom for slow Gemini calls + checkpoint save). */
  minRemainingBudgetForNextBatchMs?: number;
  /** Optional already-loaded pdf-lib PDFDocument to avoid redundant full-PDF parsing per batch. */
  preloadedPdfDoc?: PDFDocument;
  /** When true, explicitly requeues DEFERRED_FAILED batches back to RETRY_PENDING before processing. */
  retryDeferredBatches?: boolean;
  /** Optional specific deferred batch indices to requeue when retryDeferredBatches is true. */
  retryDeferredBatchIndices?: number[];
  progressTracker?: ProcessingProgressTracker;
}

/**
 * Slices exact 1-indexed original pages from an already-loaded `pdf-lib` PDFDocument
 * without re-parsing the full PDF buffer on every batch.
 */
async function slicePdfPagesFromLoadedDoc(
  srcDoc: PDFDocument,
  pageNumbers: number[]
): Promise<{
  slicedBuffer: Buffer;
  originalPageNumbers: number[];
  sliceIndexToOriginalPage: Record<number, number>;
  sourceTotalPages: number;
}> {
  const sourceTotalPages = srcDoc.getPageCount();
  const uniqueValidPages = Array.from(
    new Set(pageNumbers.map(n => Math.trunc(Number(n))))
  )
    .filter(n => n >= 1 && n <= sourceTotalPages)
    .sort((a, b) => a - b);

  if (uniqueValidPages.length === 0) {
    throw new Error(
      `[PDF_TRIAGE] No valid 1-indexed page numbers within [1, ${sourceTotalPages}] provided`
    );
  }

  const outDoc = await PDFDocument.create();
  const zeroBasedIndices = uniqueValidPages.map(p => p - 1);
  const copiedPages = await outDoc.copyPages(srcDoc, zeroBasedIndices);

  const sliceIndexToOriginalPage: Record<number, number> = {};
  copiedPages.forEach((page, idx) => {
    outDoc.addPage(page);
    sliceIndexToOriginalPage[idx + 1] = uniqueValidPages[idx];
  });

  const savedBytes = await outDoc.save();
  return {
    slicedBuffer: Buffer.from(savedBytes),
    originalPageNumbers: uniqueValidPages,
    sliceIndexToOriginalPage,
    sourceTotalPages
  };
}

export interface ResumableExtractionResult {
  extraction: MultiBatchExtractionResult;
  checkpointState: ExtractionCheckpointState;
  coverage: CheckpointCoverageReport;
  reconstructedTables: StructuredTablePayload[];
  bisectedBatchesCount: number;
}

/**
 * Resumable, Pure-JS table-first Vision extraction orchestrator:
 *  - Runs zero-cost Stage 1 triage (`triagePdfPages`) unless provided
 *  - Uses `ExtractionCheckpointStore` (resume without re-running completed batches)
 *  - Slices pages via pure-JS `pdf-lib` (`slicePdfPagesPureJs`)
 *  - Handles `finishReason === 'MAX_TOKENS'` via automatic batch bisection
 *  - Connects all extracted tables to `reconstructTablesFromVision` + `validateTableQuality`
 *  - Enforces strict `evaluateCheckpointCoverage` gate (`INCOMPLETE_EXTRACTION` on any gap)
 */
export async function extractResumableMultiBatchDocument(
  pdfBuffer: Buffer,
  options?: ResumableExtractionOptions
): Promise<ResumableExtractionResult> {
  const store = options?.checkpointStore || new InMemoryCheckpointStore();
  const triage =
    options?.precomputedTriage ||
    (await triagePdfPages(pdfBuffer, {
      denseBatchSize: options?.denseBatchSize,
      standardBatchSize: options?.standardBatchSize
    }));

  const existing = await store.findByDocumentHash(triage.documentSha256);
  let state: ExtractionCheckpointState =
    existing ||
    createInitialCheckpointState({
      jobId: options?.jobId || `job_${triage.documentSha256.slice(0, 12)}`,
      documentSha256: triage.documentSha256,
      filename: options?.filename || 'uploaded_tender.pdf',
      totalPages: triage.totalPages,
      batches: options?.overrideBatchPlan || triage.adaptiveBatches
    });

  if (!existing) {
    await store.save(state);
  } else if (options?.retryDeferredBatches) {
    const requeued = requeueDeferredBatchesForRetry(state, options.retryDeferredBatchIndices);
    if (requeued !== state) {
      state = requeued;
      await store.save(state);
    }
  }
  const tracker = options?.progressTracker;
  tracker?.setDocumentTotals(triage.totalPages, state.batches.length);
  tracker?.hydrateFromCheckpoint(state);

  const executedBatches: VisionBatchResult[] = [];
  const maxBatches = options?.maxBatchesPerInvocation ?? Number.POSITIVE_INFINITY;
  const maxInvocationDurationMs = options?.maxInvocationDurationMs ?? Number.POSITIVE_INFINITY;
  const invocationStartedAt =
    typeof options?.invocationStartedAtMs === 'number' && Number.isFinite(options.invocationStartedAtMs)
      ? options.invocationStartedAtMs
      : Date.now();
  const minNextBatchHeadroomMs =
    typeof options?.minRemainingBudgetForNextBatchMs === 'number' &&
      Number.isFinite(options.minRemainingBudgetForNextBatchMs) &&
      options.minRemainingBudgetForNextBatchMs >= 0
      ? options.minRemainingBudgetForNextBatchMs
      : 0;
  const interBatchDelayMs =
    options?.interBatchDelayMs ?? (options?.customBatchExecutor ? 0 : INTER_BATCH_DELAY_MS_DEFAULT);
  const completedPagesSet = new Set<number>(
    state.batches.filter(b => b.status === 'COMPLETED').flatMap(b => b.pageNumbers)
  );
  let loadedSrcPdfDoc: PDFDocument | null = null;
  if (options?.preloadedPdfDoc !== undefined) {
    const candidateDoc = options.preloadedPdfDoc;
    if (
      !candidateDoc ||
      typeof candidateDoc.getPageCount !== 'function' ||
      typeof candidateDoc.copyPages !== 'function'
    ) {
      throw new Error(
        '[PDF_PRELOAD_INVALID] Preloaded PDFDocument is malformed or missing required pdf-lib methods.'
      );
    }
    const preloadedCount = candidateDoc.getPageCount();
    if (preloadedCount !== triage.totalPages) {
      throw new Error(
        `[PDF_PRELOAD_MISMATCH] Preloaded PDFDocument page count (${preloadedCount}) does not match expected document totalPages (${triage.totalPages}).`
      );
    }
    loadedSrcPdfDoc = candidateDoc;
  }
  let processedInThisRun = 0;
  let bisectedBatchesCount = 0;
  let haltedByRateOrBilling = false;

  while (processedInThisRun < maxBatches && !haltedByRateOrBilling) {
    if (processedInThisRun > 0 && Number.isFinite(maxInvocationDurationMs)) {
      const remainingBudgetMs = maxInvocationDurationMs - (Date.now() - invocationStartedAt);
      if (remainingBudgetMs <= minNextBatchHeadroomMs) {
        break;
      }
    }
    const remaining = getResumableBatches(state);
    if (remaining.length === 0) break;

    const batchSpec = remaining[0];
    // Duplicate-submission cost guard: if all pages in this batch are already covered by COMPLETED batches, reuse checkpoint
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
        thinkingTokens: 0
      });
      await store.save(state);
      tracker?.recordBatchComplete(
        batchSpec.batchIndex,
        batchSpec.pageNumbers,
        `Reused saved checkpoint for pages [${batchSpec.pageNumbers.join(', ')}]`
      );
      continue;
    }

    tracker?.startBatch(batchSpec.batchIndex, batchSpec.pageNumbers);
    if (!loadedSrcPdfDoc) {
      loadedSrcPdfDoc = await PDFDocument.load(pdfBuffer, { ignoreEncryption: true });
    }
    const sliceRes = await slicePdfPagesFromLoadedDoc(loadedSrcPdfDoc, batchSpec.pageNumbers);
    const shouldEnforceTokenBudget =
      options?.enforceTokenBudgetBisection ?? (!options?.customBatchExecutor || options?.maxEstimatedTokensPerBatch !== undefined);
    if (shouldEnforceTokenBudget && batchSpec.pageNumbers.length > 1) {
      const tokenEstimate = estimateVisionBatchTokens(
        sliceRes.slicedBuffer,
        batchSpec.pageNumbers,
        buildVisionExtractionPrompt(batchSpec.pageNumbers),
        options?.maxEstimatedTokensPerBatch ?? MAX_ESTIMATED_PROMPT_TOKENS_PER_BATCH
      );
      if (tokenEstimate.exceedsFreeTierBatchLimit) {
        state = bisectBatchInCheckpoint(state, batchSpec.batchIndex);
        bisectedBatchesCount++;
        tracker?.setTotalBatches(state.batches.length);
        tracker?.recordBatchRetry(
          batchSpec.batchIndex,
          batchSpec.pageNumbers,
          'Pre-flight token budget exceeded; bisecting batch into smaller slices'
        );
        await store.save(state);
        continue;
      }
    }

    const range: BatchPageRange = {
      batchIndex: batchSpec.batchIndex,
      startPage: batchSpec.startPage,
      endPage: batchSpec.endPage,
      pageNumbers: batchSpec.pageNumbers,
      isOverlap: batchSpec.overlapPages.length > 0,
      overlapPages: batchSpec.overlapPages
    };

    const batchCallStartedAt = Date.now();
    const batchCallOptions: ResumableExtractionOptions | undefined =
      Number.isFinite(maxInvocationDurationMs) && options?.requestTimeoutMs === undefined
        ? {
          ...options,
          requestTimeoutMs: Math.max(
            5000,
            maxInvocationDurationMs - (batchCallStartedAt - invocationStartedAt)
          )
        }
        : options;
    const batchResult = await extractBatchWithGeminiVision(sliceRes.slicedBuffer, range, batchCallOptions);
    executedBatches.push(batchResult);
    processedInThisRun++;

    if (batchResult.status === 'TRUNCATED_NEEDS_BISECTION') {
      if (batchSpec.pageNumbers.length > 1 && bisectedBatchesCount < MAX_BISECTIONS_PER_INVOCATION) {
        state = bisectBatchInCheckpoint(state, batchSpec.batchIndex);
        bisectedBatchesCount++;
        tracker?.setTotalBatches(state.batches.length);
        tracker?.recordBatchRetry(
          batchSpec.batchIndex,
          batchSpec.pageNumbers,
          batchResult.errorMessage || 'Output truncation / empty candidate; bisecting batch into smaller slices'
        );
        await store.save(state);
        continue;
      } else if (batchSpec.pageNumbers.length > 1) {
        // Per-invocation bisection limit reached on a still-splittable multi-page batch:
        // defer durably as RETRY_PENDING (NOT a genuine FAILED extraction) so the next invocation
        // continues bisecting cleanly without false failed_batches or reprocessing completed children.
        const deferMsg = `Batch [p.${batchSpec.startPage}-${batchSpec.endPage}] reached per-invocation bisection limit (${MAX_BISECTIONS_PER_INVOCATION}); deferred as RETRY_PENDING for next invocation.`;
        state = recordBatchTransientPause(state, batchSpec.batchIndex, deferMsg);
        tracker?.recordBatchFailure(batchSpec.batchIndex, batchSpec.pageNumbers, deferMsg, 'PAUSED');
        await store.save(state);
        break;
      } else {
        const errMsg =
          batchResult.errorMessage ||
          `Single-page batch [p.${batchSpec.startPage}] failed and cannot be bisected further.`;
        state = recordBatchFailure(
          state,
          batchSpec.batchIndex,
          errMsg,
          false
        );
        tracker?.recordBatchFailure(batchSpec.batchIndex, batchSpec.pageNumbers, errMsg, 'FAILED');
        await store.save(state);
        break;
      }
    }

    if (batchResult.status === 'RECITATION_SINGLE_PAGE') {
      const targetPage = batchSpec.pageNumbers[0] ?? batchSpec.startPage;
      let recoveredBatch: VisionBatchResult | null = null;

      // Step 1: Try ONE paraphrased (non-verbatim) prompt on gemini-3.1-flash-lite — NEVER resend identical prompt
      const remainingForRecoveryMs = Number.isFinite(maxInvocationDurationMs)
        ? maxInvocationDurationMs - (Date.now() - invocationStartedAt)
        : Number.POSITIVE_INFINITY;
      if (!Number.isFinite(maxInvocationDurationMs) || remainingForRecoveryMs > 5000) {
        const paraphrasedOpts: ResumableExtractionOptions = {
          ...(batchCallOptions || options),
          promptMode: 'RECITATION_PARAPHRASED',
          maxRetries: 0,
        };
        const paraphrasedRes = await extractBatchWithGeminiVision(sliceRes.slicedBuffer, range, paraphrasedOpts);
        executedBatches.push(paraphrasedRes);
        if (paraphrasedRes.status === 'RATE_LIMITED' || paraphrasedRes.status === 'BILLING_ERROR') {
          const errMsg =
            paraphrasedRes.errorMessage || `Paraphrased recovery halted with status ${paraphrasedRes.status}`;
          const isRecoverableTransientPause =
            paraphrasedRes.status === 'RATE_LIMITED' &&
            (paraphrasedRes.recommendedPauseStatus === 'PAUSED_RETRY' ||
              paraphrasedRes.quotaKind === 'MODEL_OVERLOADED' ||
              paraphrasedRes.quotaKind === 'RPM_RATE_LIMIT' ||
              paraphrasedRes.quotaKind === 'TPM_RATE_LIMIT' ||
              paraphrasedRes.quotaKind === 'TRANSIENT_RATE_LIMIT' ||
              paraphrasedRes.quotaKind === 'HARD_QUOTA_EXHAUSTED');
          state = isRecoverableTransientPause
            ? recordBatchTransientPause(state, batchSpec.batchIndex, errMsg)
            : recordBatchFailure(state, batchSpec.batchIndex, errMsg, false);
          tracker?.recordBatchFailure(batchSpec.batchIndex, batchSpec.pageNumbers, errMsg, 'PAUSED');
          await store.save(state);
          haltedByRateOrBilling = true;
          break;
        }
        if (paraphrasedRes.status === 'SUCCESS' || paraphrasedRes.status === 'OCR_FALLBACK_REQUIRED') {
          recoveredBatch = {
            ...paraphrasedRes,
            extractionMethod: 'GEMINI_VISION_PARAPHRASED',
          };
        }
      }

      // Step 2: If Gemini Vision still blocked by RECITATION, attempt local pure-JS PDF text extraction
      if (!recoveredBatch) {
        const localRes = await extractSinglePageWithLocalPdfText(
          sliceRes.slicedBuffer,
          targetPage,
          range,
          options?.customLocalTextExtractor
        );
        if (localRes && localRes.status === 'SUCCESS') {
          executedBatches.push(localRes);
          recoveredBatch = localRes;
        }
      }

      if (recoveredBatch) {
        state = recordBatchSuccess(state, batchSpec.batchIndex, {
          modelUsed: recoveredBatch.modelUsed,
          extractionMethod: recoveredBatch.extractionMethod || 'GEMINI_VISION_PARAPHRASED',
          pagesProcessed: recoveredBatch.pages_processed,
          clauses: recoveredBatch.extracted_clauses,
          tables: recoveredBatch.structured_tables,
          anchors: recoveredBatch.structural_anchors,
          promptTokens: recoveredBatch.token_metrics.promptTokenCount,
          outputTokens: recoveredBatch.token_metrics.candidatesTokenCount,
          thinkingTokens: recoveredBatch.token_metrics.thinkingTokenCount,
        });
        for (const p of batchSpec.pageNumbers) completedPagesSet.add(p);
        await store.save(state);
        tracker?.recordBatchComplete(
          batchSpec.batchIndex,
          batchSpec.pageNumbers,
          `Recovered page ${targetPage} via ${recoveredBatch.extractionMethod || 'paraphrased fallback'} after Gemini RECITATION`
        );
        if (options?.onBatchComplete) {
          options.onBatchComplete(recoveredBatch);
        }
        continue;
      }

      // Step 3: Neither paraphrased Vision nor local PDF text could capture readable content (e.g. scanned page).
      // Durably defer this single-page batch as DEFERRED_FAILED so independent pending batches continue,
      // while keeping the page explicitly unresolved and blocking final eligibility evaluation.
      const deferErr =
        `Single-page Batch ${batchSpec.batchIndex + 1} (Page ${targetPage}) blocked by Gemini RECITATION and unreadable via local PDF text extraction (scanned/image-only or empty text). Deferred as unresolved so remaining pages can continue.`;
      state = recordBatchDeferredFailure(state, batchSpec.batchIndex, deferErr);
      await store.save(state);
      tracker?.recordBatchRetry(batchSpec.batchIndex, batchSpec.pageNumbers, deferErr);
      continue;
    }

    if (
      batchResult.status === 'RATE_LIMITED' ||
      batchResult.status === 'FAILED' ||
      batchResult.status === 'BILLING_ERROR'
    ) {
      const errMsg = batchResult.errorMessage || `Batch failed with status ${batchResult.status}`;
      const isRecoverableTransientPause =
        batchResult.status === 'RATE_LIMITED' &&
        (batchResult.recommendedPauseStatus === 'PAUSED_RETRY' ||
          batchResult.quotaKind === 'MODEL_OVERLOADED' ||
          batchResult.quotaKind === 'RPM_RATE_LIMIT' ||
          batchResult.quotaKind === 'TPM_RATE_LIMIT' ||
          batchResult.quotaKind === 'TRANSIENT_RATE_LIMIT' ||
          batchResult.quotaKind === 'HARD_QUOTA_EXHAUSTED');

      // Transient overload / rate limit / daily quota pause must NEVER permanently mark pages as FAILED
      state = isRecoverableTransientPause
        ? recordBatchTransientPause(state, batchSpec.batchIndex, errMsg)
        : recordBatchFailure(state, batchSpec.batchIndex, errMsg, false);

      tracker?.recordBatchFailure(
        batchSpec.batchIndex,
        batchSpec.pageNumbers,
        errMsg,
        batchResult.status === 'RATE_LIMITED' || batchResult.status === 'BILLING_ERROR' ? 'PAUSED' : 'FAILED'
      );
      await store.save(state);
      haltedByRateOrBilling = true;
      break;
    }

    state = recordBatchSuccess(state, batchSpec.batchIndex, {
      modelUsed: batchResult.modelUsed,
      extractionMethod: batchResult.extractionMethod || 'GEMINI_VISION',
      pagesProcessed: batchResult.pages_processed,
      clauses: batchResult.extracted_clauses,
      tables: batchResult.structured_tables,
      anchors: batchResult.structural_anchors,
      promptTokens: batchResult.token_metrics.promptTokenCount,
      outputTokens: batchResult.token_metrics.candidatesTokenCount,
      thinkingTokens: batchResult.token_metrics.thinkingTokenCount
    });
    for (const p of batchSpec.pageNumbers) completedPagesSet.add(p);
    await store.save(state);
    tracker?.recordBatchComplete(batchSpec.batchIndex, batchSpec.pageNumbers);

    if (options?.onBatchComplete) {
      options.onBatchComplete(batchResult);
    }

    // Elapsed-time-aware RPM pacing: never sleep unnecessarily when Gemini API latency already
    // satisfied the target interval, and never sleep if insufficient invocation budget remains.
    const elapsedSinceInvocationStart = Date.now() - invocationStartedAt;
    const remainingBudgetAfterBatchMs = Number.isFinite(maxInvocationDurationMs)
      ? maxInvocationDurationMs - elapsedSinceInvocationStart
      : Number.POSITIVE_INFINITY;
    const hasMoreInInvocation =
      processedInThisRun < maxBatches &&
      remainingBudgetAfterBatchMs > minNextBatchHeadroomMs &&
      getResumableBatches(state).length > 0;
    if (interBatchDelayMs > 0 && hasMoreInInvocation) {
      const elapsedSinceBatchStart = Date.now() - batchCallStartedAt;
      const remainingPacingMs = Math.max(0, interBatchDelayMs - elapsedSinceBatchStart);
      if (
        remainingPacingMs > 0 &&
        remainingBudgetAfterBatchMs - remainingPacingMs > minNextBatchHeadroomMs
      ) {
        await new Promise(r => setTimeout(r, remainingPacingMs));
      }
    }
  }

  // Reconcile clauses, anchors, and reconstruct multi-page tables across ALL completed batches
  let reconciledClauses: ExtractedClauseItem[] = [];
  reconciledClauses = reconcileClauses(
    reconciledClauses,
    state.extractedClauses as ExtractedClauseItem[]
  );
  let reconciledAnchors: ExtractedAnchorItem[] = [];
  reconciledAnchors = reconcileAnchors(
    reconciledAnchors,
    state.extractedAnchors as ExtractedAnchorItem[]
  );

  const overlapPages = Array.from(
    new Set(state.batches.flatMap(b => b.overlapPages || []))
  );
  const reconstructedTables = reconstructTablesFromVision(state.extractedTables, overlapPages);
  const coverage = evaluateCheckpointCoverage(state);

  const categoryOrder: Record<CriterionType, number> = {
    FINANCIAL: 1,
    TECHNICAL: 2,
    OTHERS: 3
  };
  reconciledClauses.sort((a, b) => {
    const catDiff = categoryOrder[a.criterion_type] - categoryOrder[b.criterion_type];
    if (catDiff !== 0) return catDiff;
    return a.source_page - b.source_page;
  });

  const marketValue = calculateTokenCost(
    options?.modelName || DEFAULT_MODELS_CHAIN[0],
    state.totalPromptTokens,
    state.totalOutputTokens,
    state.totalThinkingTokens,
    options?.pricingTable
  );

  const extraction: MultiBatchExtractionResult = {
    totalPages: triage.totalPages,
    totalBatches: state.batches.length,
    batches: executedBatches,
    all_clauses: reconciledClauses,
    all_anchors: reconciledAnchors,
    all_tables: state.extractedTables as ExtractedTableItem[],
    reconstructed_tables: reconstructedTables,
    table_quality_summary: summarizeTableQuality(reconstructedTables),
    page_dispositions: state.pageDispositions,
    ocr_fallback_pages: state.ocrFallbackPages,
    total_prompt_tokens: state.totalPromptTokens,
    total_output_tokens: state.totalOutputTokens,
    total_thinking_tokens: state.totalThinkingTokens,
    estimated_market_value_usd: marketValue,
    payable_cost_usd: 0.0,
    total_cost_usd: marketValue,
    total_attempts: executedBatches.reduce((acc, b) => acc + b.attempts.length, 0)
  };

  return {
    extraction,
    checkpointState: state,
    coverage,
    reconstructedTables,
    bisectedBatchesCount
  };
}
