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

import type {
  CriterionType,
  ClauseMateriality,
  StructuralAnchorType,
  PageDisposition,
  PageDetectedCategory
} from './dbTypes';
import { normalizeTextForSearch } from './pdfTextSelector';
import {
  verifyDeveloperApiFreeTier,
  enforceBillingGate,
  PERMISSIBLE_FREE_MODELS
} from './billingSafeguards';
import { ELIGIBILITY_CONFIG } from '../eligibility.config';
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
  bisectBatchInCheckpoint,
  getResumableBatches,
  evaluateCheckpointCoverage,
  type ExtractionCheckpointStore,
  type ExtractionCheckpointState,
  type CheckpointCoverageReport
} from './extractionCheckpoint';
import {
  reconstructTablesFromVision,
  type StructuredTablePayload,
  type CellUncertaintyFlag
} from './tableReconstructor';

// ─── CONSTANTS & PRICING CONFIGURATION ───────────────────────────────────────

export const BATCH_SIZE_DEFAULT = 15;
export const OVERLAP_PAGES_DEFAULT = 2;
export const INTER_BATCH_DELAY_MS_DEFAULT = 4500; // 4.5s delay to stay well under Free-Tier 15 RPM limit
export const STRICT_FREE_TIER_POLICY = true;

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
  'gemini-3.5-flash-lite': {
    promptCostPerMillion: 0.075,
    outputCostPerMillion: 0.30,
    thinkingCostPerMillion: 0.30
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
    promptCostPerMillion: 0.075,
    outputCostPerMillion: 0.30,
    thinkingCostPerMillion: 0.30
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

// Strict Free-Tier model chain: gemini-3.5-flash-lite ONLY. No paid fallbacks.
export const DEFAULT_MODELS_CHAIN = ['gemini-3.5-flash-lite'];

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
    | 'TRUNCATED_NEEDS_BISECTION';
  ocrFallbackPages: number[];
  errorMessage?: string | null;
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
  interBatchDelayMs?: number;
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
      "confidence": <number between 0 and 1>
    }
  ]
}

STRICT EXTRACTION RULES:
1. Extract EVERY row and EVERY column of EVERY relevant table cleanly without summarization, truncation, or row limits.
2. Preserve merged cells using explicit "col_span" and "row_span" integers; preserve multi-level stacked headers in "header_levels".
3. NEVER drop structurally blank cells — emit { "value": "", "is_empty_structural": true, "col_span": 1, "row_span": 1 } so values stay in their true columns.
4. Preserve units, quantities, percentages, dates, and currency labels ("Cr", "Lakhs", "MLD", "km", "%") accurately, plus table footnotes/remarks.
5. If a digit, cell, or column alignment is blurry or uncertain, set "uncertainty_flag" to "UNCLEAR_SCAN" or "AMBIGUOUS_VALUE" with a brief "uncertainty_reason" — never guess a verified figure.
6. Every "verbatim_quote" must appear word-for-word on that page (${startPage}..${endPage}). Group order: Financial first, Technical second, Others third.`;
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
  const candidateModels = options?.modelName
    ? [options.modelName, ...DEFAULT_MODELS_CHAIN.filter(m => m !== options.modelName)]
    : DEFAULT_MODELS_CHAIN;

  // Filter strictly to permissible free models — never use unapproved fallbacks
  const modelChain = candidateModels.filter(m => PERMISSIBLE_FREE_MODELS.has(m));
  if (modelChain.length === 0) {
    return buildEmptyFailedBatch(
      range,
      pageNumbers,
      candidateModels[0] || 'UNAPPROVED',
      'BILLING_ERROR',
      [],
      `[BILLING_POLICY_VIOLATION] Requested model(s) [${candidateModels.join(', ')}] are not on the permissible free-tier allowlist.`
    );
  }

  const billingStatus = verifyDeveloperApiFreeTier({
    apiKeyPresent: Boolean(apiKey),
    developerApiProjectTier: projectTier,
    hasGoogleAiProSubscription: Boolean(options?.hasGoogleAiProSubscription),
    modelName: modelChain[0]
  });
  const gate = enforceBillingGate(billingStatus);
  if (!gate.permitted) {
    return buildEmptyFailedBatch(
      range,
      pageNumbers,
      modelChain[0],
      'BILLING_ERROR',
      [
        {
          attemptNumber: 1,
          model: modelChain[0],
          status: 'BILLING_ERROR',
          promptTokens: 0,
          candidatesTokens: 0,
          thinkingTokens: 0,
          totalTokens: 0,
          estimatedMarketValueUsd: 0,
          payableCostUsd: 0.0,
          costUsd: 0,
          latencyMs: 0,
          error: gate.reason || 'Billing gate blocked execution'
        }
      ],
      gate.reason || 'Live Gemini Vision call blocked by billing safeguard policy.'
    );
  }

  const maxRetries = options?.maxRetries ?? 3;
  const b64Pdf = pdfSliceBuffer.toString('base64');
  const prompt = buildVisionExtractionPrompt(pageNumbers);

  let lastError: any = null;
  const attempts: BatchAttemptRecord[] = [];

  for (const model of modelChain) {
    let attempt = 0;
    while (attempt <= maxRetries) {
      attempt++;
      const t0 = Date.now();
      try {
        const url = `https://generativelanguage.googleapis.com/v1beta/models/${model}:generateContent?key=${apiKey}`;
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

        const response = await fetch(url, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify(payload),
          signal: AbortSignal.timeout(60000)
        });

        const latencyMs = Date.now() - t0;

        if (!response.ok) {
          const errBody = await response.json().catch(() => null);
          const errMsg = errBody?.error?.message || `HTTP ${response.status}`;
          lastError = new Error(`[${model}] ${errMsg}`);

          if (
            response.status === 402 ||
            errMsg.toLowerCase().includes('billing') ||
            errMsg.toLowerCase().includes('payment') ||
            errMsg.toLowerCase().includes('credit')
          ) {
            throw new Error(
              `[BILLING_POLICY_VIOLATION] API call blocked: HTTP ${response.status} (${errMsg}). Strictly zero paid usage allowed.`
            );
          }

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
            status: response.status === 429 ? 'RATE_LIMITED' : response.status === 503 ? 'UNAVAILABLE' : 'FAILED',
            promptTokens: failPromptTokens,
            candidatesTokens: failCandidatesTokens,
            thinkingTokens: failThinkingTokens,
            totalTokens: failTotalTokens,
            estimatedMarketValueUsd: failMarketValue,
            payableCostUsd: 0.0,
            costUsd: failMarketValue,
            latencyMs,
            error: errMsg
          });

          if (response.status === 429 || response.status === 503) {
            if (attempt <= maxRetries) {
              const backoffMs = Math.min(12000, 2000 * Math.pow(2, attempt - 1)) + Math.random() * 500;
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

        if (!rawJsonText) {
          throw new Error(`Empty candidate text returned by ${model}`);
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
        if (attempt <= maxRetries) {
          await new Promise(r => setTimeout(r, 1500 * attempt));
        }
      }
    }
  }

  const finalStatus = attempts.some(a => a.status === 'RATE_LIMITED') ? 'RATE_LIMITED' : 'FAILED';
  return buildEmptyFailedBatch(
    range,
    pageNumbers,
    'NONE',
    finalStatus,
    attempts,
    lastError?.message || 'All Gemini vision models failed for batch.'
  );
}

// ─── DEDUPLICATION & OVERLAP RECONCILIATION ─────────────────────────────────

/**
 * Deduplicates clauses across batches while keeping distinct clauses on different pages.
 */
export function reconcileClauses(
  existingClauses: ExtractedClauseItem[],
  newClauses: ExtractedClauseItem[]
): ExtractedClauseItem[] {
  const result = [...existingClauses];

  for (const nc of newClauses) {
    const normQuote = normalizeTextForSearch(nc.verbatim_quote);
    const isDuplicate = result.some(ec => {
      if (ec.source_page !== nc.source_page) return false;
      const ecQuote = normalizeTextForSearch(ec.verbatim_quote);
      if (normQuote === ecQuote) return true;
      if (nc.clause_number && ec.clause_number && nc.clause_number === ec.clause_number) return true;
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

  await store.save(state);

  const executedBatches: VisionBatchResult[] = [];
  const maxBatches = options?.maxBatchesPerInvocation ?? Number.POSITIVE_INFINITY;
  const interBatchDelayMs = options?.interBatchDelayMs ?? 0;
  let processedInThisRun = 0;
  let bisectedBatchesCount = 0;
  let haltedByRateOrBilling = false;

  while (processedInThisRun < maxBatches && !haltedByRateOrBilling) {
    const remaining = getResumableBatches(state);
    if (remaining.length === 0) break;

    const batchSpec = remaining[0];
    const sliceRes = await slicePdfPagesPureJs(pdfBuffer, batchSpec.pageNumbers);
    const range: BatchPageRange = {
      batchIndex: batchSpec.batchIndex,
      startPage: batchSpec.startPage,
      endPage: batchSpec.endPage,
      pageNumbers: batchSpec.pageNumbers,
      isOverlap: batchSpec.overlapPages.length > 0,
      overlapPages: batchSpec.overlapPages
    };

    const batchResult = await extractBatchWithGeminiVision(sliceRes.slicedBuffer, range, options);
    executedBatches.push(batchResult);
    processedInThisRun++;

    if (batchResult.status === 'TRUNCATED_NEEDS_BISECTION') {
      if (batchSpec.pageNumbers.length > 1) {
        state = bisectBatchInCheckpoint(state, batchSpec.batchIndex);
        bisectedBatchesCount++;
        await store.save(state);
        continue;
      } else {
        state = recordBatchFailure(
          state,
          batchSpec.batchIndex,
          `Single-page batch [p.${batchSpec.startPage}] hit MAX_TOKENS limit and cannot be bisected further.`,
          false
        );
        await store.save(state);
        break;
      }
    }

    if (
      batchResult.status === 'RATE_LIMITED' ||
      batchResult.status === 'FAILED' ||
      batchResult.status === 'BILLING_ERROR'
    ) {
      state = recordBatchFailure(
        state,
        batchSpec.batchIndex,
        batchResult.errorMessage || `Batch failed with status ${batchResult.status}`,
        false
      );
      await store.save(state);
      haltedByRateOrBilling = true;
      break;
    }

    state = recordBatchSuccess(state, batchSpec.batchIndex, {
      modelUsed: batchResult.modelUsed,
      pagesProcessed: batchResult.pages_processed,
      clauses: batchResult.extracted_clauses,
      tables: batchResult.structured_tables,
      anchors: batchResult.structural_anchors,
      promptTokens: batchResult.token_metrics.promptTokenCount,
      outputTokens: batchResult.token_metrics.candidatesTokenCount,
      thinkingTokens: batchResult.token_metrics.thinkingTokenCount
    });
    await store.save(state);

    if (options?.onBatchComplete) {
      options.onBatchComplete(batchResult);
    }

    if (interBatchDelayMs > 0 && getResumableBatches(state).length > 0) {
      await new Promise(r => setTimeout(r, interBatchDelayMs));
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
