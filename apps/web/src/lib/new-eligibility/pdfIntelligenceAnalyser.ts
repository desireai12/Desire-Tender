/**
 * PDF Intelligence Analyser & Content-Aware Batch Planner (Phase D4.4.45)
 *
 * Local, memory-safe, deterministic preprocessing stage that inspects every PDF page 1..N,
 * builds a complete 1-indexed Page Intelligence Ledger, separates automated visual escalation
 * from genuine human review, links multi-page tables/corrigenda/cross-references, and
 * emits a content-aware hybrid batch plan (`VISION_MULTIMODAL` vs `TEXT_ONLY_SEMANTIC`)
 * without making any Gemini API calls or treating inspection as resolved extraction.
 */

import * as crypto from 'crypto';
import { PDFDocument, PDFName, PDFDict, PDFStream, PDFRef, PDFArray } from 'pdf-lib';

export const PDF_INTELLIGENCE_ANALYSIS_VERSION = '1.0.0-d4.4.45';

export type ProcessingMethod =
  | 'LOCAL_TEXT_EXTRACTION'
  | 'LOCAL_TABLE_EXTRACTION'
  | 'GEMINI_VISION'
  | 'GEMINI_TEXT_ANALYSIS'
  | 'CONTEXT_REQUIRED'
  | 'NEEDS_REVIEW';

export type LedgerStatus =
  | 'RELEVANT_FOR_EXTRACTION'
  | 'CONTEXT_REQUIRED'
  | 'VISUAL_REVIEW_REQUIRED'
  | 'LOW_RELEVANCE_REVIEWED'
  | 'UNREADABLE'
  | 'PENDING';

export type ReviewDisposition =
  | 'NONE'
  | 'AUTOMATED_VISUAL_PROCESSING'
  | 'HUMAN_REVIEW_REQUIRED';

export type IntelligentBatchMode = 'VISION_MULTIMODAL' | 'TEXT_ONLY_SEMANTIC';

export type IntelligentBatchPriority =
  | 'P1_CORRIGENDUM_AND_CRITICAL'
  | 'P2_ELIGIBILITY'
  | 'P3_CONTEXT_AND_REVIEW';

export interface StrippedHeaderFooterEntry {
  normalizedLine: string;
  occurrences: number;
  reason: string;
}

export interface HeaderFooterDetectionReport {
  repeatedMarginLines: StrippedHeaderFooterEntry[];
  genericPageNumberLinesStrippedCount: number;
  totalStrippedLineOccurrences: number;
}

export interface PageObjectInspectionStats {
  embeddedImageCount: number;
  embeddedFormXObjectCount: number;
  vectorDrawOpsCount: number;
  contentStreamBytes: number;
}

export interface PageIntelligenceRecord {
  pageNumber: number;
  rawTextSha256: string;
  bodyText: string;
  rawCharCount: number;
  strippedLinesCount: number;
  charCount: number;
  lineCount: number;
  wordCount: number;
  textDensityCharsPerLine: number;
  heading: string | null;
  sectionTitles: string[];
  embeddedImageCount: number;
  embeddedFormXObjectCount: number;
  vectorDrawOpsCount: number;
  contentStreamBytes: number;
  isDigitalText: boolean;
  isScannedOrImageOnly: boolean;
  hasLegacyNonUnicodeFont: boolean;
  hasDrawingOrDiagramSignals: boolean;
  hasTableSignals: boolean;
  tableContinuationMarker: boolean;
  numericAndUnitEntities: string[];
  dateMentions: string[];
  financialSignals: string[];
  technicalSignals: string[];
  othersSignals: string[];
  corrigendumSignals: string[];
  definitionOrInstructionSignals: string[];
  annexureOrFormSignals: string[];
  crossReferences: string[];
  referencedPageNumbers: number[];
  confidence: number;
  recommendedMethod: ProcessingMethod;
  ledgerStatus: LedgerStatus;
  reviewDisposition: ReviewDisposition;
  contextReasons: string[];
  extractionError: string | null;
  estimatedTextTokens: number;
  textPreview: string;
}

export interface MultiPageTableSpan {
  startPage: number;
  endPage: number;
  pages: number[];
  hasEligibilityRelevance: boolean;
}

export type PrimaryPageDisposition =
  | 'RELEVANT_TEXT'
  | 'RELEVANT_VISUAL'
  | 'CONTEXT_REQUIRED'
  | 'VISUAL_REVIEW_REQUIRED'
  | 'LOW_RELEVANCE_LOCAL'
  | 'UNREADABLE';

export type PageProcessingAssignment =
  | 'INSPECTED'
  | 'LOCALLY_EXTRACTED'
  | 'QUEUED_FOR_TEXT'
  | 'QUEUED_FOR_VISION'
  | 'AWAITING_VISUAL_REVIEW'
  | 'AWAITING_HUMAN_REVIEW'
  | 'LOCALLY_ACCOUNTED_LOW_RELEVANCE'
  | 'EXTRACTED_AND_VALIDATED'
  | 'FAILED_OR_UNRESOLVED';

export interface ReconciledPageAccounting {
  totalPages: number;
  mutuallyExclusivePrimaryBuckets: {
    relevantText: number;
    relevantVisual: number;
    contextRequired: number;
    visualReviewRequired: number;
    lowRelevanceLocal: number;
    unreadable: number;
    sum: number;
  };
  processingAssignments: {
    inspectedCount: number;
    locallyExtractedCount: number;
    queuedForTextCount: number;
    queuedForVisionCount: number;
    queuedForGeminiTotalCount: number;
    awaitingVisualReviewCount: number;
    awaitingHumanReviewCount: number;
    successfullyExtractedAndValidatedCount: number;
    failedOrUnresolvedCount: number;
  };
  overlaps: {
    visualReviewPagesInVisionQueue: number[];
    unreadablePagesInVisionQueue: number[];
    contextPagesInVisionQueue: number[];
    contextPagesInTextQueue: number[];
    relevantVisualPagesInVisionQueue: number[];
    relevantTextPagesInTextQueue: number[];
    locallyAccountedLowRelevancePages: number[];
    unreadablePages: number[];
    equationSummary: string;
  };
  perPageDispositionMap: Record<
    number,
    {
      primaryDisposition: PrimaryPageDisposition;
      assignments: PageProcessingAssignment[];
    }
  >;
}

export interface PageAccountingSummary {
  totalPages: number;
  pagesInspected: number;
  pagesLocallyExtracted: number;
  pagesQueuedForGemini: number;
  pagesQueuedForGeminiVision: number;
  pagesQueuedForGeminiText: number;
  pagesAwaitingVisualReview: number;
  pagesAwaitingHumanReview: number;
  pagesLowRelevanceLocallyAccounted: number;
  /** Always 0 immediately after local preprocessing; inspection NEVER counts as resolved extraction. */
  pagesSuccessfullyResolved: 0;
  pagesUnreadable: number;
  pagesUnresolved: number;
  reconciliation: ReconciledPageAccounting;
}

export interface IntelligentBatchSpec {
  batchIndex: number;
  mode: IntelligentBatchMode;
  priority: IntelligentBatchPriority;
  pageNumbers: number[];
  startPage: number;
  endPage: number;
  isContiguous: boolean;
  overlapPages: number[];
  totalTextChars: number;
  estimatedGeminiInputTokens: number;
  categoriesPresent: string[];
  linkedCorrigendaPages: number[];
  batchReason: string;
}

export interface IntelligentExtractionPlan {
  analysisVersion: string;
  documentSha256: string;
  totalPages: number;
  visionMaxBatchSize: number;
  textMaxBatchSize: number;
  textMaxCharsPerBatch: number;
  batches: IntelligentBatchSpec[];
  totalQueuedPagesCount: number;
  locallyAccountedPagesCount: number;
}

export interface PdfIntelligenceTimingsMs {
  sha256Ms: number;
  pdfLibLoadMs: number;
  pdfStructInspectMs: number;
  perPageTextExtractMs: number;
  classificationAndLinkingMs: number;
  batchPlanningMs: number;
  totalMs: number;
}

export interface LedgerCompletenessAssertion {
  name: string;
  pass: boolean;
  detail: string;
}

export interface PdfIntelligenceAnalysisResult {
  analysisVersion: string;
  documentSha256: string;
  totalPages: number;
  ledger: PageIntelligenceRecord[];
  multiPageTableSpans: MultiPageTableSpan[];
  headerFooterReport: HeaderFooterDetectionReport;
  accounting: PageAccountingSummary;
  extractionPlan: IntelligentExtractionPlan;
  timingsMs: PdfIntelligenceTimingsMs;
  completenessAssertions: LedgerCompletenessAssertion[];
}

export interface AnalysePdfIntelligenceOptions {
  preloadedPdfDoc?: PDFDocument;
  visionMaxBatchSize?: number;
  textMaxBatchSize?: number;
  textMaxCharsPerBatch?: number;
  /** Optional hook allowing offline unit tests to supply per-page extracted text or throw per-page errors. */
  customPerPageExtractor?: (
    pdfBuffer: Buffer,
    totalPages: number
  ) => Promise<Array<{ pageNumber: number; text?: string; error?: string }>>;
}

// ─── SIGNAL RULES (HIGH RECALL, TENDER-AGNOSTIC) ────────────────────────────

const FINANCIAL_RULES: Array<{ label: string; rx: RegExp }> = [
  {
    label: 'turnover',
    rx: /\b(?:average\s+)?(?:annual\s+)?(?:financial\s+)?turnover\b|\bgross\s+receipts\b|\brevenue\s+from\s+operations\b/i,
  },
  {
    label: 'net_worth',
    rx: /\bnet\s*worth\b|\bshareholders?'?\s+funds\b|\bpaid[-–—\s]*up\s+capital\b|\bpositive\s+net\s*worth\b/i,
  },
  {
    label: 'solvency',
    rx: /\bsolvency\b|\bsolvent\b|\bbank(?:er)?'?s\s+certificate\b|\bcredit\s+limit\b|\bworking\s+capital\b/i,
  },
  {
    label: 'bid_capacity',
    rx: /\bbid\s*capacity\b|\bassessed\s+available\s+bid\s+capacity\b|\b2\s*\*?\s*a\s*\*?\s*n\s*-\s*b\b/i,
  },
  {
    label: 'financial_capacity',
    rx: /\bfinancial\s+(?:capacity|capability|standing|soundness|criteria|eligibility|position|requirement)\b|\bfinancial\s+statements?\b/i,
  },
  {
    label: 'audited_accounts',
    rx: /\baudited\s+(?:balance\s+sheet|accounts|financial|profit\s*(?:&|and)\s*loss|p&l)\b|\bchartered\s+accountant\b|\budin\b|\bitr\b|\bincome\s+tax\s+return\b/i,
  },
  {
    label: 'earnest_security_cost',
    rx: /\bearnest\s+money\b|\bemd\b|\bbid\s+security\b|\bperformance\s+(?:security|guarantee)\b|\bbank\s+guarantee\b|\btender\s+(?:fee|cost)\b|\bestimated\s+cost\b/i,
  },
  {
    label: 'financial_threshold_amount',
    rx: /(?:₹|\b(?:rs\.?|inr))\s*\d+(?:[.,]\d+)?\s*(?:cr(?:ore)?s?|lakh|lac|million)\b/i,
  },
];

const TECHNICAL_RULES: Array<{ label: string; rx: RegExp }> = [
  {
    label: 'similar_work',
    rx: /\bsimilar\s+(?:nature\s+of\s+)?work\b|\bwork(?:s)?\s+of\s+similar\b|\bidentical\s+work\b|\bcomparable\s+work\b/i,
  },
  {
    label: 'work_experience',
    rx: /\b(?:technical|work|past|prior|relevant)\s+(?:experience|capacity|capability|eligibility|qualification)\b|\bexecuted\b|\bcommissioned\b|\bcompleted\s+successfully\b/i,
  },
  {
    label: 'completion_cert_wo',
    rx: /\bcompletion\s+certificate\b|\bwork\s+order\b|\baward\s+letter\b|\bperformance\s+certificate\b|\bclient\s+certificate\b|\bform[-–—\s]*8\b/i,
  },
  {
    label: 'water_om_infra',
    rx: /\b(?:o&m|operation\s*(?:&|and)\s*maintenance)\b|\bwater\s+supply\b|\bpipeline\b|\bwtp\b|\bstp\b|\boverhead\s+tank\b|\boht\b|\besr\b|\bpumping\b|\bjal\s+jeevan\b|\brural\s+water\b|\bhdpe\b|\bdi\s+pipe\b/i,
  },
  {
    label: 'project_value_period',
    rx: /\b\d+\s*%\s*of\s*(?:estimated|tender|pac)\b|\bcompletion\s+period\b|\bmonths?\b.*\bcompletion\b|\bdefect\s+liability\b|\bdlp\b/i,
  },
  {
    label: 'manpower_personnel',
    rx: /\bkey\s+personnel\b|\btechnical\s+(?:staff|personnel|manpower)\b|\bproject\s+manager\b|\bsite\s+engineer\b|\bgraduate\s+engineer\b|\bdiploma\s+holder\b/i,
  },
  {
    label: 'equipment_machinery',
    rx: /\bplant\s*(?:&|and)\s*machinery\b|\bequipment\b|\btools\s*(?:&|and)\s*plants\b|\bexcavator\b|\bcrane\b|\bwelding\b|\bhydrogen\b|\blaboratory\b/i,
  },
  {
    label: 'tech_specs_standards',
    rx: /\btechnical\s+specifications?\b|\bis[-–—\s]*\d{3,5}\b|\bbis\b|\bcpheeo\b|\bquality\s+assurance\b|\btesting\s+and\s+commissioning\b/i,
  },
];

const OTHERS_RULES: Array<{ label: string; rx: RegExp }> = [
  {
    label: 'gst_pan_tax',
    rx: /\bgst(?:in)?\b|\bpan\s+(?:card|number)\b|\btan\b|\bepf\b|\besi[c]?\b|\bpf\s+registration\b|\bprofessional\s+tax\b/i,
  },
  {
    label: 'company_registration',
    rx: /\bcertificate\s+of\s+incorporation\b|\bmemorandum\b|\bpartnership\s+deed\b|\bmsme\b|\budyam\b|\broc\b|\bcin\b|\bcompany\s+registration\b/i,
  },
  {
    label: 'licences_class',
    rx: /\bcontractor\s+registration\b|\bclass[-–—\s]*(?:aa|a|special|i)\b|\belectrical\s+(?:contractor\s+)?licen[cs]e\b|\bpwd\s+registration\b|\bvalid\s+licen[cs]e\b/i,
  },
  {
    label: 'non_blacklisting',
    rx: /\bblack\s*list(?:ed|ing)?\b|\bdebar(?:red|ment)?\b|\bbanned\b|\bsuspended\b|\bconflict\s+of\s+interest\b|\bfraud\b/i,
  },
  {
    label: 'affidavit_undertaking',
    rx: /\baffidavit\b|\bundertaking\b|\bdeclaration\b|\bpower\s+of\s+attorney\b|\bsworn\b|\bnotarized\b|\bstamp\s+paper\b/i,
  },
  {
    label: 'jv_consortium',
    rx: /\bjoint\s+venture\b|\bjv\b|\bconsortium\b|\blead\s+(?:partner|member)\b|\bequity\s+share\b|\bpooling\b|\bjoint\s+and\s+several\b/i,
  },
  {
    label: 'forms_mandatory_docs',
    rx: /\bmandatory\s+documents?\b|\bcheck\s*list\b|\beligibility\s+format\b|\btechnical\s+bid\b|\bqualification\s+information\b|\bsub[-–—]?contractor\b/i,
  },
];

const CORRIGENDUM_RULES: Array<{ label: string; rx: RegExp }> = [
  {
    label: 'corrigendum_addendum',
    rx: /\bcorrigend(?:um|a)\b|\baddend(?:um|a)\b|\bamendment\b|\berrata\b|\brevision\s+note\b|\bmodified\s+as\b|\bsupersede[sd]?\b|\bread\s+as\b|\binstead\s+of\b/i,
  },
  {
    label: 'prebid_clarification',
    rx: /\bpre[-–—\s]*bid\b|\bclarification\b|\breplies\s+to\s+queries\b|\bbidders?\s+quer(?:y|ies)\b/i,
  },
];

const DEFINITION_ITB_RULES: Array<{ label: string; rx: RegExp }> = [
  {
    label: 'nit_bds',
    rx: /\bnotice\s+inviting\s+tender\b|\bnit\b|\bbid\s+data\s+sheet\b|\bbds\b|\binvitation\s+for\s+bids\b|\bkey\s+dates\b/i,
  },
  {
    label: 'definitions_itb',
    rx: /\bdefinitions?\b|\binterpretation\b|\binstructions?\s+to\s+bidders?\b|\bitb\b|\bqualification\s+criteria\b|\bevaluation\s+(?:methodology|criteria)\b/i,
  },
  {
    label: 'bid_submission',
    rx: /\bbid\s+submission\b|\be[-–—\s]*procurement\b|\bopening\s+of\s+bids?\b|\bvalidity\s+of\s+bid\b/i,
  },
];

const ANNEXURE_FORM_RULES: Array<{ label: string; rx: RegExp }> = [
  {
    label: 'annexure_appendix',
    rx: /\bannexure[-–—\s]+[a-z0-9ivx]+\b|\bannexure\d+[a-z]*\b|\bappendix[-–—\s]+[a-z0-9ivx]+\b|\bappendix\d+[a-z]*\b|\bschedule[-–—\s]+[a-z0-9ivx]+\b|\bschedule\d+[a-z]*\b/i,
  },
  {
    label: 'form_format',
    rx: /\bform[-–—\s]+[a-z0-9]+\b|\bform\d+[a-z]*\b|\bproforma\b|\bformat\s+for\b/i,
  },
];

const DRAWING_TITLEBLOCK_RULES: RegExp[] = [
  /\blayout\s+plan\b/i,
  /\bga\s+drawing\b|\bgeneral\s+arrangement\s+drawing\b/i,
  /\bscale\s*:\s*(?:1:\d+|nts)\b|\bnot\s+to\s+scale\b/i,
  /\bdrg\.?\s*no\.?\b|\btitle\s+block\b/i,
];

/**
 * Protects meaningful tender clauses and table headers from ever being stripped even if
 * similar lines appear frequently across a document.
 */
const PROTECTED_CLAUSE_OR_TABLE_LINE_RX =
  /\b(?:sr\.?\s*no\.?|sl\.?\s*no\.?|turnover|net\s*worth|solvency|bid\s*capacity|blacklisted|debarred|joint\s+venture|corrigend|addend|similar\s+work|completion\s+certificate)\b|(?:₹|\b(?:rs\.?|inr))\s*\d+(?:[.,]\d+)?\s*(?:cr|lakh)/i;

// ─── HELPERS ────────────────────────────────────────────────────────────────

function matchSignalLabels(text: string, rules: Array<{ label: string; rx: RegExp }>): string[] {
  const hits: string[] = [];
  for (const r of rules) {
    if (r.rx.test(text)) hits.push(r.label);
  }
  return hits;
}

/**
 * Detects legacy non-Unicode Indic font encodings (e.g. KrutiDev / Chanakya) whose text layer
 * appears as ASCII symbol sequences (`izi=& ^^l^^ 'kiFk&i=`, `vf/kdkjh`, `Ykksd fuekZ.k`).
 * These pages MUST escalate to Gemini Vision because regex English extractors cannot parse them.
 */
export function detectLegacyNonUnicodeFontEncoding(text: string): boolean {
  if (!text || text.length < 40) return false;
  const knownMarkers = [
    /izi\s*=?\s*&/i,
    /'kiFk/i,
    /vf\/k/i,
    /fu;e/i,
    /fufonk/i,
    /\^\^[^\s]{1,4}\^\^/,
    /ds\s+ifjf['’]?k/i,
    /lfonk/i,
  ];
  let markerHits = 0;
  for (const rx of knownMarkers) {
    if (rx.test(text)) markerHits++;
  }
  if (markerHits >= 2) return true;

  // Measure high density of mid-word ASCII-mapped glyph tokens (`/k`, `;g`, `@`, `&`, `[k`) + low common English stopword ratio
  const words = text.split(/\s+/).filter(Boolean);
  if (words.length < 15) return false;
  const garbledTokens = words.filter((w) => /[a-z][;&@^~\/\\\[\]]+[a-z]/i.test(w) || /^[;&'\^]{2,}/.test(w)).length;
  const englishStopwords = words.filter((w) => /^(?:the|and|for|of|in|to|with|shall|be|or|is|are|by|that|this)$/i.test(w)).length;
  return garbledTokens / words.length >= 0.08 && englishStopwords / words.length < 0.08;
}

export function detectRepeatedHeadersFooters(
  rawPageTexts: string[]
): StrippedHeaderFooterEntry[] {
  if (rawPageTexts.length < 10) return [];
  const lineFreq = new Map<string, number>();
  for (const raw of rawPageTexts) {
    const lines = raw
      .split(/\r?\n/)
      .map((l) => l.trim())
      .filter((l) => l.length >= 6);
    const edgeLines = new Set<string>([
      ...lines.slice(0, 4).map((l) => l.replace(/\s+/g, ' ').toLowerCase()),
      ...lines.slice(-4).map((l) => l.replace(/\s+/g, ' ').toLowerCase()),
    ]);
    for (const norm of edgeLines) {
      lineFreq.set(norm, (lineFreq.get(norm) || 0) + 1);
    }
  }
  const threshold = Math.max(20, Math.floor(rawPageTexts.length * 0.12));
  const repeated: StrippedHeaderFooterEntry[] = [];
  for (const [normLine, occurrences] of lineFreq.entries()) {
    if (occurrences >= threshold && !PROTECTED_CLAUSE_OR_TABLE_LINE_RX.test(normLine)) {
      repeated.push({
        normalizedLine: normLine,
        occurrences,
        reason: `Appeared in top/bottom margin on ${occurrences}/${rawPageTexts.length} pages (>= ${threshold} threshold)`,
      });
    }
  }
  return repeated.sort((a, b) => b.occurrences - a.occurrences);
}

export function stripRunningHeadersFooters(
  rawText: string,
  repeatedNormSet: Set<string>
): { bodyText: string; strippedLinesCount: number; genericPageFooterStripped: boolean } {
  if (!rawText) {
    return { bodyText: '', strippedLinesCount: 0, genericPageFooterStripped: false };
  }
  let strippedLinesCount = 0;
  let genericPageFooterStripped = false;
  const kept: string[] = [];

  for (const line of rawText.split(/\r?\n/)) {
    const trimmed = line.trim();
    if (!trimmed) continue;
    if (/^\d+\s*\|\s*P\s*a\s*g\s*e$/i.test(trimmed) || /^page\s+\d+\s+of\s+\d+$/i.test(trimmed)) {
      strippedLinesCount++;
      genericPageFooterStripped = true;
      continue;
    }
    const norm = trimmed.replace(/\s+/g, ' ').toLowerCase();
    if (repeatedNormSet.has(norm) && !PROTECTED_CLAUSE_OR_TABLE_LINE_RX.test(trimmed)) {
      strippedLinesCount++;
      continue;
    }
    kept.push(trimmed);
  }

  return {
    bodyText: kept.join('\n').trim(),
    strippedLinesCount,
    genericPageFooterStripped,
  };
}

function extractNumericAndUnits(text: string): string[] {
  const rx =
    /(?:₹|\b(?:rs\.?|inr))\s*\d[\d,]*(?:\.\d+)?(?:\s*(?:Cr(?:ore)?s?|Lakh?s?|Lac))?|\b\d[\d,]*(?:\.\d+)?\s*(?:%|Cr(?:ore)?s?|Lakh?s?|MLD|kW|MW|KVA|km|mtr|m\b|years?|months?|days?)\b/gi;
  return Array.from(new Set((text.match(rx) || []).map((m) => m.replace(/\s+/g, ' ').trim()))).slice(0, 18);
}

function extractDateMentions(text: string): string[] {
  const rx = /\b(?:\d{1,2}[-/.]\d{1,2}[-/.]\d{2,4}|\d{4}[-/]\d{2}[-/]\d{2}|(?:FY|F\.Y\.?)\s*\d{2,4}[-–—]\d{2,4})\b/gi;
  return Array.from(new Set(text.match(rx) || [])).slice(0, 12);
}

function extractCrossReferences(
  text: string,
  totalPages: number
): { refs: string[]; pageNums: number[] } {
  const refs: string[] = [];
  const pageNums = new Set<number>();
  const refRx =
    /\b(?:clause|cl\.?|sub[-–—]?clause|section|sec\.?|annexure|appendix|schedule|form|table|para)\s*[-–—:.]?\s*[a-z0-9]+(?:\.[a-z0-9]+)*/gi;
  for (const m of text.match(refRx) || []) {
    if (refs.length < 20) refs.push(m.replace(/\s+/g, ' ').trim());
  }
  const pgRx = /\b(?:page|pg\.?)\s*(?:no\.?\s*)?(\d{1,4})\b/gi;
  let pm: RegExpExecArray | null;
  while ((pm = pgRx.exec(text)) !== null) {
    const n = Number(pm[1]);
    if (n >= 1 && n <= totalPages) pageNums.add(n);
  }
  return { refs: Array.from(new Set(refs)), pageNums: Array.from(pageNums) };
}

function detectHeadings(text: string): { heading: string | null; sectionTitles: string[] } {
  const lines = text
    .split(/\r?\n/)
    .map((l) => l.trim())
    .filter((l) => l.length >= 4 && l.length <= 120);
  const sectionTitles: string[] = [];
  for (const l of lines.slice(0, 12)) {
    if (
      /^(?:section|chapter|part|annexure|appendix|schedule|clause|nit|bds|article|\d+(?:\.\d+){0,2})\b/i.test(l) ||
      (l === l.toUpperCase() && /[A-Z]{4,}/.test(l))
    ) {
      sectionTitles.push(l);
      if (sectionTitles.length >= 4) break;
    }
  }
  return { heading: sectionTitles[0] || lines[0]?.slice(0, 90) || null, sectionTitles };
}

function hasStrongTableSignals(text: string): { isTable: boolean; isContinuation: boolean } {
  const lines = text.split(/\r?\n/).filter((l) => l.trim().length > 0);
  const digits = (text.match(/\d/g) || []).length;
  const digitRatio = digits / Math.max(1, text.length);
  const hasExplicitTableWord =
    /\b(?:table|schedule|boq|bill\s+of\s+quantities|price\s+schedule|sr\.?\s*no\.?|sl\.?\s*no\.?)\b/i.test(text);
  const multiColumnLines = lines.filter(
    (l) => /\s{3,}\S+\s{3,}\S+/.test(l) || /\|.+\|/.test(l) || /^\s*\d+\s+\S+/.test(l)
  ).length;
  const isContinuation = /\bcont(?:d\.?|inued)\b|\bcontinued\s+from\b|\bsub[-–—]?total\b|\bgrand\s+total\b/i.test(text);
  const isTable =
    hasExplicitTableWord ||
    isContinuation ||
    (digitRatio >= 0.08 && lines.length >= 6) ||
    multiColumnLines >= 4;
  return { isTable, isContinuation };
}

function inspectPdfPageObjects(pdfDoc: PDFDocument, pageIndex0: number): PageObjectInspectionStats {
  let embeddedImageCount = 0;
  let embeddedFormXObjectCount = 0;
  let vectorDrawOpsCount = 0;
  let contentStreamBytes = 0;

  try {
    const page = pdfDoc.getPage(pageIndex0);
    const context = pdfDoc.context;
    const node = page.node;
    const resources = node.Resources?.();
    if (resources && typeof (resources as any).lookupMaybe === 'function') {
      const xObjectDict = (resources as any).lookupMaybe(PDFName.of('XObject'), PDFDict);
      if (xObjectDict && typeof xObjectDict.entries === 'function') {
        for (const [, val] of xObjectDict.entries()) {
          const resolved = val instanceof PDFRef ? context.lookup(val) : val;
          if (resolved && (resolved as any).dict && typeof (resolved as any).dict.get === 'function') {
            const subtype = (resolved as any).dict.get(PDFName.of('Subtype'));
            const stStr = subtype?.toString?.() || '';
            if (stStr === '/Image') embeddedImageCount++;
            else if (stStr === '/Form') embeddedFormXObjectCount++;
          }
        }
      }
    }

    const contents = node.Contents?.();
    const inspectStream = (streamObj: unknown) => {
      if (!streamObj) return;
      const resolved = streamObj instanceof PDFRef ? context.lookup(streamObj) : streamObj;
      if (resolved && resolved instanceof PDFStream) {
        const rawBytes: Uint8Array | undefined = (resolved as any).getContents?.();
        if (rawBytes) {
          contentStreamBytes += rawBytes.byteLength;
          const sampleLen = Math.min(rawBytes.byteLength, 32768);
          const sample = Buffer.from(rawBytes.subarray(0, sampleLen)).toString('latin1');
          const matches = sample.match(/(?:^|\s)(?:m|l|c|re|S|B|f|f\*)(?=\s|$)/g);
          if (matches) vectorDrawOpsCount += matches.length;
        }
      }
    };

    if (contents instanceof PDFArray) {
      for (let i = 0; i < contents.size(); i++) inspectStream(contents.get(i));
    } else if (contents) {
      inspectStream(contents);
    }
  } catch {
    // Keep conservative defaults if low-level dictionary is malformed
  }

  return { embeddedImageCount, embeddedFormXObjectCount, vectorDrawOpsCount, contentStreamBytes };
}

function buildGroupedBatches(
  pages: number[],
  mapByPage: Map<number, PageIntelligenceRecord>,
  maxBatchSize: number,
  overlap: number,
  maxCharsPerBatch: number
): Array<{ pageNumbers: number[]; overlapPages: number[]; totalChars: number }> {
  if (pages.length === 0) return [];
  const sorted = Array.from(new Set(pages)).sort((a, b) => a - b);
  const groups: Array<{ pageNumbers: number[]; overlapPages: number[]; totalChars: number }> = [];
  let i = 0;
  let prevLast = -1;

  while (i < sorted.length) {
    const chunk: number[] = [];
    const overlaps: number[] = [];
    let chunkChars = 0;
    const firstPage = sorted[i];

    if (overlap > 0 && prevLast === firstPage - 1 && groups.length > 0) {
      chunk.push(prevLast);
      overlaps.push(prevLast);
      chunkChars += mapByPage.get(prevLast)?.charCount || 0;
    }

    const firstRecord = mapByPage.get(firstPage);
    const isDenseQualTable = Boolean(
      firstRecord &&
        (firstRecord.hasTableSignals || firstRecord.tableContinuationMarker) &&
        (firstRecord.financialSignals.length + firstRecord.technicalSignals.length >= 2 ||
          /\b(?:All\s+parties\s+Combined|Each\s+Member|One\s+Member|Compliance\s+Requirements|Eligibility\s+(?:Criteria|Technical))\b/i.test(
            firstRecord.textPreview || ''
          ))
    );
    const effectiveMaxBatchSize = isDenseQualTable ? Math.min(maxBatchSize, 2) : maxBatchSize;

    while (i < sorted.length && chunk.length < effectiveMaxBatchSize) {
      const candidate = sorted[i];
      const candidateChars = mapByPage.get(candidate)?.charCount || 0;
      if (chunk.length > 0 && candidate - chunk[chunk.length - 1] > 3) {
        break;
      }
      if (chunk.length > overlaps.length && maxCharsPerBatch > 0 && chunkChars + candidateChars > maxCharsPerBatch) {
        break;
      }
      chunk.push(candidate);
      chunkChars += candidateChars;
      i++;
    }

    prevLast = chunk[chunk.length - 1];
    groups.push({ pageNumbers: chunk, overlapPages: overlaps, totalChars: chunkChars });
  }

  return groups;
}

// ─── MAIN ANALYSER ENTRYPOINT ────────────────────────────────────────────────

export async function analysePdfIntelligence(
  pdfBuffer: Buffer,
  options?: AnalysePdfIntelligenceOptions
): Promise<PdfIntelligenceAnalysisResult> {
  if (!pdfBuffer || pdfBuffer.length === 0) {
    throw new Error('[PDF_INTELLIGENCE] Cannot analyse an empty PDF buffer');
  }

  const tStart = performance.now();

  const tHash0 = performance.now();
  const documentSha256 = crypto.createHash('sha256').update(pdfBuffer).digest('hex');
  const sha256Ms = Number((performance.now() - tHash0).toFixed(2));

  // Step 1: Load pdf-lib and inspect XObject / vector stats, then release pdf-lib object graph BEFORE unpdf
  const tPdfLib0 = performance.now();
  let srcDoc: PDFDocument | null =
    options?.preloadedPdfDoc && typeof options.preloadedPdfDoc.getPageCount === 'function'
      ? options.preloadedPdfDoc
      : await PDFDocument.load(pdfBuffer, { ignoreEncryption: true });
  const totalPages = srcDoc.getPageCount();
  if (totalPages <= 0) {
    throw new Error('[PDF_INTELLIGENCE] PDF document contains 0 pages');
  }
  const pdfLibLoadMs = Number((performance.now() - tPdfLib0).toFixed(2));

  const tStruct0 = performance.now();
  const objStatsByPage: PageObjectInspectionStats[] = [];
  for (let idx = 0; idx < totalPages; idx++) {
    objStatsByPage.push(inspectPdfPageObjects(srcDoc, idx));
  }
  if (!options?.preloadedPdfDoc) {
    srcDoc = null;
  }
  const pdfStructInspectMs = Number((performance.now() - tStruct0).toFixed(2));

  // Step 2: Memory-safe streaming per-page text extraction (disableFontFace: true + pageProxy.cleanup())
  const tText0 = performance.now();
  const rawPageTexts: string[] = Array.from({ length: totalPages }, () => '');
  const perPageErrors: Array<string | null> = Array.from({ length: totalPages }, () => null);

  if (options?.customPerPageExtractor) {
    const customPages = await options.customPerPageExtractor(pdfBuffer, totalPages);
    for (const cp of customPages) {
      if (cp.pageNumber >= 1 && cp.pageNumber <= totalPages) {
        if (cp.error) {
          perPageErrors[cp.pageNumber - 1] = cp.error;
        } else {
          rawPageTexts[cp.pageNumber - 1] = (cp.text || '').trim();
        }
      }
    }
  } else {
    let unpdfDoc: any = null;
    try {
      const modName = 'unpdf';
      const unpdf: any = await import(/* webpackIgnore: true */ modName).catch(() => null);
      if (unpdf && typeof unpdf.getDocumentProxy === 'function') {
        const uint8 = new Uint8Array(pdfBuffer.byteLength);
        uint8.set(pdfBuffer);
        unpdfDoc = await unpdf.getDocumentProxy(uint8, {
          verbosity: 0,
          disableFontFace: true,
        });
        for (let p = 1; p <= totalPages; p++) {
          let pageProxy: any = null;
          try {
            pageProxy = await unpdfDoc.getPage(p);
            const tc = await pageProxy.getTextContent();
            const lines: string[] = [];
            let currentLine = '';
            for (const item of tc?.items || []) {
              const s = typeof item?.str === 'string' ? item.str : '';
              currentLine +=
                (currentLine && s && !currentLine.endsWith(' ') && !s.startsWith(' ') ? ' ' : '') + s;
              if (item?.hasEOL) {
                lines.push(currentLine.trim());
                currentLine = '';
              }
            }
            if (currentLine.trim()) lines.push(currentLine.trim());
            rawPageTexts[p - 1] = lines.join('\n').trim();
          } catch (pageErr: any) {
            perPageErrors[p - 1] = pageErr?.message || String(pageErr);
          } finally {
            try {
              if (pageProxy && typeof pageProxy.cleanup === 'function') {
                pageProxy.cleanup();
              }
            } catch {
              // ignore cleanup errors
            }
          }
        }
      }
    } catch (unpdfErr: any) {
      const docErrMsg = unpdfErr?.message || String(unpdfErr);
      for (let i = 0; i < totalPages; i++) {
        if (!perPageErrors[i] && !rawPageTexts[i]) {
          perPageErrors[i] = docErrMsg;
        }
      }
    } finally {
      try {
        if (unpdfDoc && typeof unpdfDoc.destroy === 'function') {
          await unpdfDoc.destroy();
        }
      } catch {
        // ignore destroy errors
      }
    }
  }
  const perPageTextExtractMs = Number((performance.now() - tText0).toFixed(2));

  // Step 3: Conservative header/footer detection, high-recall classification & context linking
  const tClass0 = performance.now();
  const repeatedEntries = detectRepeatedHeadersFooters(rawPageTexts);
  const repeatedNormSet = new Set(repeatedEntries.map((e) => e.normalizedLine));
  let genericPageNumberLinesStrippedCount = 0;
  let totalStrippedLineOccurrences = 0;

  const ledger: PageIntelligenceRecord[] = [];
  for (let i = 0; i < totalPages; i++) {
    const pageNumber = i + 1;
    const rawText = rawPageTexts[i] || '';
    const rawTextSha256 = crypto.createHash('sha256').update(rawText).digest('hex');
    const extractionError = perPageErrors[i];
    const objStats = objStatsByPage[i];

    const stripped = stripRunningHeadersFooters(rawText, repeatedNormSet);
    if (stripped.genericPageFooterStripped) genericPageNumberLinesStrippedCount++;
    totalStrippedLineOccurrences += stripped.strippedLinesCount;

    const text = stripped.bodyText;
    const charCount = text.length;
    const lines = text ? text.split(/\r?\n/).filter((l) => l.trim().length > 0) : [];
    const lineCount = lines.length;
    const wordCount = text ? text.split(/\s+/).filter(Boolean).length : 0;
    const textDensityCharsPerLine = lineCount > 0 ? Number((charCount / lineCount).toFixed(1)) : 0;

    const { heading, sectionTitles } = detectHeadings(text);
    const { isTable, isContinuation } = hasStrongTableSignals(text);
    const hasLegacyNonUnicodeFont = detectLegacyNonUnicodeFontEncoding(text);
    const hasDrawingTitleBlock = DRAWING_TITLEBLOCK_RULES.some((rx) => rx.test(text));
    const hasHighVectorDrawings = objStats.vectorDrawOpsCount >= 250;
    const hasVisualObject =
      objStats.embeddedImageCount >= 1 || objStats.embeddedFormXObjectCount >= 1 || hasHighVectorDrawings;
    const hasDrawingOrDiagramSignals =
      (hasDrawingTitleBlock && (hasVisualObject || wordCount < 200)) ||
      (hasHighVectorDrawings && wordCount < 180 && !isTable) ||
      (objStats.embeddedImageCount >= 1 && (objStats.embeddedImageCount >= 2 || hasHighVectorDrawings) && wordCount < 100 && !isTable);

    const isScannedOrImageOnly =
      charCount < 80 || (charCount < 160 && objStats.embeddedImageCount >= 1 && wordCount < 20);
    const isDigitalText = !isScannedOrImageOnly && charCount >= 80 && !hasLegacyNonUnicodeFont;

    const financialSignals = matchSignalLabels(text, FINANCIAL_RULES);
    const technicalSignals = matchSignalLabels(text, TECHNICAL_RULES);
    const othersSignals = matchSignalLabels(text, OTHERS_RULES);
    const corrigendumSignals = matchSignalLabels(text, CORRIGENDUM_RULES);
    const definitionOrInstructionSignals = matchSignalLabels(text, DEFINITION_ITB_RULES);
    const annexureOrFormSignals = matchSignalLabels(text, ANNEXURE_FORM_RULES);
    const { refs: crossReferences, pageNums: referencedPageNumbers } = extractCrossReferences(text, totalPages);
    const numericAndUnitEntities = extractNumericAndUnits(text);
    const dateMentions = extractDateMentions(text);

    const hasAnyEligSignal =
      financialSignals.length > 0 ||
      technicalSignals.length > 0 ||
      othersSignals.length > 0 ||
      corrigendumSignals.length > 0;

    let recommendedMethod: ProcessingMethod;
    let ledgerStatus: LedgerStatus;
    let reviewDisposition: ReviewDisposition = 'NONE';
    let confidence = 0.85;
    const contextReasons: string[] = [];

    if (
      extractionError ||
      (charCount === 0 && objStats.embeddedImageCount === 0 && objStats.vectorDrawOpsCount < 10)
    ) {
      recommendedMethod = 'NEEDS_REVIEW';
      ledgerStatus = 'UNREADABLE';
      reviewDisposition = 'HUMAN_REVIEW_REQUIRED';
      confidence = 0.2;
      contextReasons.push(
        extractionError ? `Page text extraction failed: ${extractionError}` : 'Blank or unreadable PDF page object'
      );
    } else if (hasLegacyNonUnicodeFont) {
      recommendedMethod = 'GEMINI_VISION';
      ledgerStatus = 'VISUAL_REVIEW_REQUIRED';
      reviewDisposition = 'AUTOMATED_VISUAL_PROCESSING';
      confidence = 0.55;
      contextReasons.push('Legacy non-Unicode font encoding (e.g. KrutiDev) requires visual interpretation');
    } else if (isScannedOrImageOnly) {
      recommendedMethod = 'GEMINI_VISION';
      ledgerStatus = 'VISUAL_REVIEW_REQUIRED';
      reviewDisposition = 'AUTOMATED_VISUAL_PROCESSING';
      confidence = 0.45;
      contextReasons.push(`Low body text after header strip (${charCount} chars, ${objStats.embeddedImageCount} image(s))`);
    } else if (hasDrawingOrDiagramSignals && !hasAnyEligSignal) {
      recommendedMethod = 'GEMINI_VISION';
      ledgerStatus = 'VISUAL_REVIEW_REQUIRED';
      reviewDisposition = 'AUTOMATED_VISUAL_PROCESSING';
      confidence = 0.6;
      contextReasons.push(
        `Combined drawing/diagram evidence (vectorOps=${objStats.vectorDrawOpsCount}, imgs=${objStats.embeddedImageCount})`
      );
    } else if (isTable && hasAnyEligSignal) {
      recommendedMethod = 'GEMINI_VISION';
      ledgerStatus = 'RELEVANT_FOR_EXTRACTION';
      reviewDisposition = 'NONE';
      confidence = 0.9;
      contextReasons.push('Eligibility table routed to Vision to preserve column/cell alignment');
    } else if (hasAnyEligSignal) {
      recommendedMethod = 'GEMINI_TEXT_ANALYSIS';
      ledgerStatus = 'RELEVANT_FOR_EXTRACTION';
      reviewDisposition = 'NONE';
      confidence = 0.92;
    } else if (definitionOrInstructionSignals.length > 0 || annexureOrFormSignals.length > 0 || isContinuation) {
      recommendedMethod = 'CONTEXT_REQUIRED';
      ledgerStatus = 'CONTEXT_REQUIRED';
      reviewDisposition = 'NONE';
      confidence = 0.78;
      if (definitionOrInstructionSignals.length > 0) {
        contextReasons.push(`Definitions/ITB: ${definitionOrInstructionSignals.join(',')}`);
      }
      if (annexureOrFormSignals.length > 0) {
        contextReasons.push(`Annexure/Form: ${annexureOrFormSignals.join(',')}`);
      }
      if (isContinuation) contextReasons.push('Continuation marker present');
    } else if (isTable && numericAndUnitEntities.length >= 3) {
      recommendedMethod = 'LOCAL_TABLE_EXTRACTION';
      ledgerStatus = 'CONTEXT_REQUIRED';
      reviewDisposition = 'NONE';
      confidence = 0.7;
      contextReasons.push('Numeric/schedule table retained in context ledger');
    } else if (charCount < 250) {
      recommendedMethod = 'NEEDS_REVIEW';
      ledgerStatus = 'VISUAL_REVIEW_REQUIRED';
      reviewDisposition = 'AUTOMATED_VISUAL_PROCESSING';
      confidence = 0.55;
      contextReasons.push(`Sparse body text (${charCount} chars < 250); escalated conservatively`);
    } else {
      recommendedMethod = 'LOCAL_TEXT_EXTRACTION';
      ledgerStatus = 'LOW_RELEVANCE_REVIEWED';
      reviewDisposition = 'NONE';
      confidence = 0.88;
    }

    ledger.push({
      pageNumber,
      rawTextSha256,
      bodyText: text,
      rawCharCount: rawText.length,
      strippedLinesCount: stripped.strippedLinesCount,
      charCount,
      lineCount,
      wordCount,
      textDensityCharsPerLine,
      heading,
      sectionTitles,
      embeddedImageCount: objStats.embeddedImageCount,
      embeddedFormXObjectCount: objStats.embeddedFormXObjectCount,
      vectorDrawOpsCount: objStats.vectorDrawOpsCount,
      contentStreamBytes: objStats.contentStreamBytes,
      isDigitalText,
      isScannedOrImageOnly,
      hasLegacyNonUnicodeFont,
      hasDrawingOrDiagramSignals,
      hasTableSignals: isTable,
      tableContinuationMarker: isContinuation,
      numericAndUnitEntities,
      dateMentions,
      financialSignals,
      technicalSignals,
      othersSignals,
      corrigendumSignals,
      definitionOrInstructionSignals,
      annexureOrFormSignals,
      crossReferences,
      referencedPageNumbers,
      confidence,
      recommendedMethod,
      ledgerStatus,
      reviewDisposition,
      contextReasons,
      extractionError,
      estimatedTextTokens: Math.ceil(charCount / 4),
      textPreview: text.replace(/\s+/g, ' ').slice(0, 140),
    });
  }

  // Pass 2: Context Expansion (Multi-Page Tables, Cross-References, Adjacent Continuations)
  const mapByPage = new Map<number, PageIntelligenceRecord>(ledger.map((r) => [r.pageNumber, r]));
  const multiPageTableSpans: MultiPageTableSpan[] = [];
  let curSpan: number[] = [];

  const flushTableSpan = () => {
    if (curSpan.length >= 2) {
      const hasRel = curSpan.some((p) => {
        const rec = mapByPage.get(p)!;
        return (
          rec.ledgerStatus === 'RELEVANT_FOR_EXTRACTION' ||
          rec.recommendedMethod === 'GEMINI_VISION' ||
          rec.corrigendumSignals.length > 0
        );
      });
      multiPageTableSpans.push({
        startPage: curSpan[0],
        endPage: curSpan[curSpan.length - 1],
        pages: [...curSpan],
        hasEligibilityRelevance: hasRel,
      });
    }
    curSpan = [];
  };

  for (const r of ledger) {
    if (r.hasTableSignals) {
      curSpan.push(r.pageNumber);
    } else {
      flushTableSpan();
    }
  }
  flushTableSpan();

  for (const span of multiPageTableSpans) {
    if (!span.hasEligibilityRelevance) continue;
    for (const p of span.pages) {
      const rec = mapByPage.get(p)!;
      if (
        rec.ledgerStatus === 'LOW_RELEVANCE_REVIEWED' ||
        rec.recommendedMethod === 'LOCAL_TEXT_EXTRACTION' ||
        rec.recommendedMethod === 'LOCAL_TABLE_EXTRACTION'
      ) {
        rec.ledgerStatus = 'CONTEXT_REQUIRED';
        rec.recommendedMethod = 'GEMINI_VISION';
        rec.contextReasons.push(`Linked multi-page table span [${span.startPage}-${span.endPage}]`);
      }
    }
  }

  for (const r of ledger) {
    if (r.ledgerStatus === 'RELEVANT_FOR_EXTRACTION' || r.corrigendumSignals.length > 0) {
      for (const refPg of r.referencedPageNumbers) {
        const target = mapByPage.get(refPg);
        if (target && target.ledgerStatus === 'LOW_RELEVANCE_REVIEWED') {
          target.ledgerStatus = 'CONTEXT_REQUIRED';
          target.recommendedMethod = target.isDigitalText ? 'GEMINI_TEXT_ANALYSIS' : 'GEMINI_VISION';
          target.contextReasons.push(`Cross-referenced from Page ${r.pageNumber}`);
        }
      }
      const nextPg = mapByPage.get(r.pageNumber + 1);
      if (
        nextPg &&
        nextPg.ledgerStatus === 'LOW_RELEVANCE_REVIEWED' &&
        (nextPg.tableContinuationMarker || nextPg.numericAndUnitEntities.length > 0)
      ) {
        nextPg.ledgerStatus = 'CONTEXT_REQUIRED';
        nextPg.recommendedMethod = nextPg.isDigitalText ? 'GEMINI_TEXT_ANALYSIS' : 'GEMINI_VISION';
        nextPg.contextReasons.push(`Adjacent continuation of Page ${r.pageNumber}`);
      }
    }
  }
  const classificationAndLinkingMs = Number((performance.now() - tClass0).toFixed(2));

  // Pass 3: Intelligent Content-Aware Batch Planner
  const tPlan0 = performance.now();
  const visionMaxBatchSize = Math.max(2, options?.visionMaxBatchSize ?? 4);
  const textMaxBatchSize = Math.max(2, options?.textMaxBatchSize ?? 10);
  const textMaxCharsPerBatch = Math.max(4000, options?.textMaxCharsPerBatch ?? 22_000);

  const extractionPlan = buildIntelligentExtractionPlan({
    documentSha256,
    totalPages,
    ledger,
    visionMaxBatchSize,
    textMaxBatchSize,
    textMaxCharsPerBatch,
  });
  const batchPlanningMs = Number((performance.now() - tPlan0).toFixed(2));

  const queuedPagesSet = new Set(extractionPlan.batches.flatMap((b) => b.pageNumbers));
  const visionPagesCount = new Set(
    extractionPlan.batches.filter((b) => b.mode === 'VISION_MULTIMODAL').flatMap((b) => b.pageNumbers)
  ).size;
  const textPagesCount = new Set(
    extractionPlan.batches.filter((b) => b.mode === 'TEXT_ONLY_SEMANTIC').flatMap((b) => b.pageNumbers)
  ).size;

  const reconciliation = buildReconciledPageAccounting(ledger, extractionPlan);

  const accounting: PageAccountingSummary = {
    totalPages,
    pagesInspected: ledger.length,
    pagesLocallyExtracted: ledger.filter((r) => !r.extractionError && r.rawCharCount > 0).length,
    pagesQueuedForGemini: queuedPagesSet.size,
    pagesQueuedForGeminiVision: visionPagesCount,
    pagesQueuedForGeminiText: textPagesCount,
    pagesAwaitingVisualReview: ledger.filter((r) => r.reviewDisposition === 'AUTOMATED_VISUAL_PROCESSING').length,
    pagesAwaitingHumanReview: ledger.filter((r) => r.reviewDisposition === 'HUMAN_REVIEW_REQUIRED').length,
    pagesLowRelevanceLocallyAccounted: ledger.filter((r) => r.ledgerStatus === 'LOW_RELEVANCE_REVIEWED').length,
    pagesSuccessfullyResolved: 0,
    pagesUnreadable: ledger.filter((r) => r.ledgerStatus === 'UNREADABLE').length,
    pagesUnresolved: totalPages,
    reconciliation,
  };

  const completenessAssertions = verifyIntelligenceLedgerCompleteness({
    totalPages,
    ledger,
    multiPageTableSpans,
    extractionPlan,
    accounting,
  });

  const totalMs = Number((performance.now() - tStart).toFixed(2));

  return {
    analysisVersion: PDF_INTELLIGENCE_ANALYSIS_VERSION,
    documentSha256,
    totalPages,
    ledger,
    multiPageTableSpans,
    headerFooterReport: {
      repeatedMarginLines: repeatedEntries,
      genericPageNumberLinesStrippedCount,
      totalStrippedLineOccurrences,
    },
    accounting,
    extractionPlan,
    timingsMs: {
      sha256Ms,
      pdfLibLoadMs,
      pdfStructInspectMs,
      perPageTextExtractMs,
      classificationAndLinkingMs,
      batchPlanningMs,
      totalMs,
    },
    completenessAssertions,
  };
}

export function buildIntelligentExtractionPlan(params: {
  documentSha256: string;
  totalPages: number;
  ledger: PageIntelligenceRecord[];
  visionMaxBatchSize: number;
  textMaxBatchSize: number;
  textMaxCharsPerBatch: number;
}): IntelligentExtractionPlan {
  const mapByPage = new Map<number, PageIntelligenceRecord>(params.ledger.map((r) => [r.pageNumber, r]));
  const visionP1: number[] = [];
  const visionP2: number[] = [];
  const visionP3: number[] = [];
  const textP1: number[] = [];
  const textP2: number[] = [];
  const textP3: number[] = [];

  for (const r of params.ledger) {
    const sendsToVision =
      r.recommendedMethod === 'GEMINI_VISION' ||
      r.ledgerStatus === 'VISUAL_REVIEW_REQUIRED' ||
      r.recommendedMethod === 'NEEDS_REVIEW';
    const sendsToText =
      !sendsToVision &&
      (r.recommendedMethod === 'GEMINI_TEXT_ANALYSIS' ||
        r.recommendedMethod === 'CONTEXT_REQUIRED' ||
        r.ledgerStatus === 'RELEVANT_FOR_EXTRACTION' ||
        r.ledgerStatus === 'CONTEXT_REQUIRED');

    if (sendsToVision) {
      if (
        r.corrigendumSignals.length > 0 ||
        (r.hasTableSignals && (r.financialSignals.length > 0 || r.technicalSignals.length > 0))
      ) {
        visionP1.push(r.pageNumber);
      } else if (r.ledgerStatus === 'RELEVANT_FOR_EXTRACTION') {
        visionP2.push(r.pageNumber);
      } else {
        visionP3.push(r.pageNumber);
      }
    } else if (sendsToText) {
      if (r.corrigendumSignals.length > 0) {
        textP1.push(r.pageNumber);
      } else if (r.ledgerStatus === 'RELEVANT_FOR_EXTRACTION') {
        textP2.push(r.pageNumber);
      } else {
        textP3.push(r.pageNumber);
      }
    }
  }

  const batches: IntelligentBatchSpec[] = [];
  const appendBucket = (
    pages: number[],
    mode: IntelligentBatchMode,
    priority: IntelligentBatchPriority,
    maxSize: number,
    overlap: number,
    maxChars: number,
    reasonPrefix: string
  ) => {
    const groups = buildGroupedBatches(pages, mapByPage, maxSize, overlap, maxChars);
    for (const g of groups) {
      const cats = new Set<string>();
      const corrs: number[] = [];
      for (const p of g.pageNumbers) {
        const rec = mapByPage.get(p);
        if (!rec) continue;
        if (rec.financialSignals.length > 0) cats.add('Financial');
        if (rec.technicalSignals.length > 0) cats.add('Technical');
        if (rec.othersSignals.length > 0) cats.add('Others');
        if (rec.corrigendumSignals.length > 0) {
          cats.add('Corrigendum');
          corrs.push(p);
        }
        if (rec.hasDrawingOrDiagramSignals) cats.add('Drawing/Diagram');
        if (rec.isScannedOrImageOnly) cats.add('Scanned/Visual');
        if (rec.hasLegacyNonUnicodeFont) cats.add('LegacyFont/Visual');
      }
      const contiguous = g.pageNumbers.every((p, idx) => idx === 0 || p === g.pageNumbers[idx - 1] + 1);
      const estTokens =
        mode === 'VISION_MULTIMODAL'
          ? g.pageNumbers.length * 520 + 900
          : Math.ceil(g.totalChars / 4) + 850;
      batches.push({
        batchIndex: batches.length,
        mode,
        priority,
        pageNumbers: g.pageNumbers,
        startPage: g.pageNumbers[0],
        endPage: g.pageNumbers[g.pageNumbers.length - 1],
        isContiguous: contiguous,
        overlapPages: g.overlapPages,
        totalTextChars: g.totalChars,
        estimatedGeminiInputTokens: estTokens,
        categoriesPresent: Array.from(cats),
        linkedCorrigendaPages: corrs,
        batchReason: `${reasonPrefix} (${g.pageNumbers.length} pp.)`,
      });
    }
  };

  appendBucket(
    visionP1,
    'VISION_MULTIMODAL',
    'P1_CORRIGENDUM_AND_CRITICAL',
    params.visionMaxBatchSize,
    1,
    0,
    'High-priority visual tables/corrigenda'
  );
  appendBucket(
    textP1,
    'TEXT_ONLY_SEMANTIC',
    'P1_CORRIGENDUM_AND_CRITICAL',
    params.textMaxBatchSize,
    0,
    params.textMaxCharsPerBatch,
    'Digital corrigenda & amendments'
  );
  appendBucket(
    visionP2,
    'VISION_MULTIMODAL',
    'P2_ELIGIBILITY',
    params.visionMaxBatchSize,
    1,
    0,
    'Eligibility visual/table pages'
  );
  appendBucket(
    textP2,
    'TEXT_ONLY_SEMANTIC',
    'P2_ELIGIBILITY',
    params.textMaxBatchSize,
    0,
    params.textMaxCharsPerBatch,
    'Digital Financial/Technical/Others clauses'
  );
  appendBucket(
    visionP3,
    'VISION_MULTIMODAL',
    'P3_CONTEXT_AND_REVIEW',
    params.visionMaxBatchSize,
    0,
    0,
    'Scanned/drawing/legacy-font/review escalation'
  );
  appendBucket(
    textP3,
    'TEXT_ONLY_SEMANTIC',
    'P3_CONTEXT_AND_REVIEW',
    params.textMaxBatchSize,
    0,
    params.textMaxCharsPerBatch,
    'Definitions/ITB/Annexures context'
  );

  const uniqueQueued = new Set(batches.flatMap((b) => b.pageNumbers)).size;
  return {
    analysisVersion: PDF_INTELLIGENCE_ANALYSIS_VERSION,
    documentSha256: params.documentSha256,
    totalPages: params.totalPages,
    visionMaxBatchSize: params.visionMaxBatchSize,
    textMaxBatchSize: params.textMaxBatchSize,
    textMaxCharsPerBatch: params.textMaxCharsPerBatch,
    batches,
    totalQueuedPagesCount: uniqueQueued,
    locallyAccountedPagesCount: Math.max(0, params.totalPages - uniqueQueued),
  };
}

export function verifyIntelligenceLedgerCompleteness(params: {
  totalPages: number;
  ledger: PageIntelligenceRecord[];
  multiPageTableSpans: MultiPageTableSpan[];
  extractionPlan: IntelligentExtractionPlan;
  accounting: PageAccountingSummary;
}): LedgerCompletenessAssertion[] {
  const uniquePages = new Set(params.ledger.map((r) => r.pageNumber));
  const allSequentialPresent =
    params.ledger.length === params.totalPages &&
    uniquePages.size === params.totalPages &&
    Array.from({ length: params.totalPages }, (_, i) => i + 1).every((p) => uniquePages.has(p));

  const queuedSet = new Set(params.extractionPlan.batches.flatMap((b) => b.pageNumbers));
  const brokenTableSpans = params.multiPageTableSpans.filter(
    (span) => span.hasEligibilityRelevance && !span.pages.every((p) => queuedSet.has(p))
  );
  const missingCorrigenda = params.ledger.filter(
    (r) => r.corrigendumSignals.length > 0 && !queuedSet.has(r.pageNumber)
  );
  const unescalatedScannedOrLegacy = params.ledger.filter(
    (r) =>
      (r.isScannedOrImageOnly || r.hasLegacyNonUnicodeFont) &&
      r.ledgerStatus !== 'VISUAL_REVIEW_REQUIRED' &&
      r.ledgerStatus !== 'UNREADABLE'
  );
  const missingRelevant = params.ledger.filter(
    (r) => r.ledgerStatus === 'RELEVANT_FOR_EXTRACTION' && !queuedSet.has(r.pageNumber)
  );
  const noDuplicatePagesInsideBatch = params.extractionPlan.batches.every(
    (b) => new Set(b.pageNumbers).size === b.pageNumbers.length
  );
  const accountingSeparated =
    params.accounting.pagesInspected === params.totalPages &&
    params.accounting.pagesSuccessfullyResolved === 0 &&
    params.accounting.pagesUnresolved === params.totalPages &&
    params.accounting.pagesLowRelevanceLocallyAccounted + params.accounting.pagesQueuedForGemini ===
      params.totalPages &&
    params.accounting.reconciliation.mutuallyExclusivePrimaryBuckets.sum === params.totalPages &&
    params.accounting.reconciliation.processingAssignments.queuedForGeminiTotalCount +
      params.accounting.reconciliation.mutuallyExclusivePrimaryBuckets.lowRelevanceLocal ===
      params.totalPages;

  return [
    {
      name: 'Complete 1..N ledger with zero omissions or duplicate page identities',
      pass: allSequentialPresent,
      detail: `ledger=${params.ledger.length}, unique=${uniquePages.size}, expected=${params.totalPages}`,
    },
    {
      name: 'All relevant multi-page table spans completely retained without gaps',
      pass: brokenTableSpans.length === 0,
      detail: `spans=${params.multiPageTableSpans.length}, broken=${brokenTableSpans.length}`,
    },
    {
      name: '100% of corrigenda/amendments retained in Gemini extraction plan',
      pass: missingCorrigenda.length === 0,
      detail: `corrigenda=${params.ledger.filter((r) => r.corrigendumSignals.length > 0).length}, missing=${missingCorrigenda.length}`,
    },
    {
      name: '100% of scanned/image-only and legacy-font pages escalated to visual/human review',
      pass: unescalatedScannedOrLegacy.length === 0,
      detail: `escalated=${params.ledger.filter((r) => r.isScannedOrImageOnly || r.hasLegacyNonUnicodeFont).length}, unescalated=${unescalatedScannedOrLegacy.length}`,
    },
    {
      name: '100% of RELEVANT_FOR_EXTRACTION pages covered by extraction plan',
      pass: missingRelevant.length === 0,
      detail: `relevant=${params.ledger.filter((r) => r.ledgerStatus === 'RELEVANT_FOR_EXTRACTION').length}, missing=${missingRelevant.length}`,
    },
    {
      name: 'Zero duplicate page identities inside any individual planned batch',
      pass: noDuplicatePagesInsideBatch,
      detail: `batches=${params.extractionPlan.batches.length}`,
    },
    {
      name: 'Strict accounting separation (inspected != resolved; automated visual != human review)',
      pass: accountingSeparated,
      detail: `inspected=${params.accounting.pagesInspected}, resolved=${params.accounting.pagesSuccessfullyResolved}, geminiQueued=${params.accounting.pagesQueuedForGemini}, lowRelevance=${params.accounting.pagesLowRelevanceLocallyAccounted}`,
    },
  ];
}

export function buildReconciledPageAccounting(
  ledger: PageIntelligenceRecord[],
  extractionPlan: IntelligentExtractionPlan
): ReconciledPageAccounting {
  const visionQueueSet = new Set<number>(
    extractionPlan.batches.filter((b) => b.mode === 'VISION_MULTIMODAL').flatMap((b) => b.pageNumbers)
  );
  const textQueueSet = new Set<number>(
    extractionPlan.batches.filter((b) => b.mode === 'TEXT_ONLY_SEMANTIC').flatMap((b) => b.pageNumbers)
  );

  let relevantText = 0;
  let relevantVisual = 0;
  let contextRequired = 0;
  let visualReviewRequired = 0;
  let lowRelevanceLocal = 0;
  let unreadable = 0;

  let locallyExtractedCount = 0;
  let awaitingVisualReviewCount = 0;
  let awaitingHumanReviewCount = 0;

  const visualReviewPagesInVisionQueue: number[] = [];
  const unreadablePagesInVisionQueue: number[] = [];
  const contextPagesInVisionQueue: number[] = [];
  const contextPagesInTextQueue: number[] = [];
  const relevantVisualPagesInVisionQueue: number[] = [];
  const relevantTextPagesInTextQueue: number[] = [];
  const locallyAccountedLowRelevancePages: number[] = [];
  const unreadablePages: number[] = [];
  const perPageDispositionMap: Record<
    number,
    {
      primaryDisposition: PrimaryPageDisposition;
      assignments: PageProcessingAssignment[];
    }
  > = {};

  for (const r of ledger) {
    const inVision = visionQueueSet.has(r.pageNumber);
    const inText = textQueueSet.has(r.pageNumber);
    const hasLocalText = !r.extractionError && r.rawCharCount > 0;
    if (hasLocalText) locallyExtractedCount++;

    let primaryDisposition: PrimaryPageDisposition;
    if (r.ledgerStatus === 'UNREADABLE') {
      primaryDisposition = 'UNREADABLE';
      unreadable++;
      unreadablePages.push(r.pageNumber);
      if (inVision) unreadablePagesInVisionQueue.push(r.pageNumber);
    } else if (r.ledgerStatus === 'VISUAL_REVIEW_REQUIRED') {
      primaryDisposition = 'VISUAL_REVIEW_REQUIRED';
      visualReviewRequired++;
      if (inVision) visualReviewPagesInVisionQueue.push(r.pageNumber);
    } else if (r.ledgerStatus === 'LOW_RELEVANCE_REVIEWED') {
      primaryDisposition = 'LOW_RELEVANCE_LOCAL';
      lowRelevanceLocal++;
      locallyAccountedLowRelevancePages.push(r.pageNumber);
    } else if (r.ledgerStatus === 'CONTEXT_REQUIRED') {
      primaryDisposition = 'CONTEXT_REQUIRED';
      contextRequired++;
      if (inVision) contextPagesInVisionQueue.push(r.pageNumber);
      if (inText) contextPagesInTextQueue.push(r.pageNumber);
    } else if (inVision) {
      primaryDisposition = 'RELEVANT_VISUAL';
      relevantVisual++;
      relevantVisualPagesInVisionQueue.push(r.pageNumber);
    } else {
      primaryDisposition = 'RELEVANT_TEXT';
      relevantText++;
      if (inText) relevantTextPagesInTextQueue.push(r.pageNumber);
    }

    const assignments: PageProcessingAssignment[] = ['INSPECTED', 'FAILED_OR_UNRESOLVED'];
    if (hasLocalText) assignments.push('LOCALLY_EXTRACTED');
    if (inText) assignments.push('QUEUED_FOR_TEXT');
    if (inVision) assignments.push('QUEUED_FOR_VISION');
    if (r.reviewDisposition === 'AUTOMATED_VISUAL_PROCESSING') {
      assignments.push('AWAITING_VISUAL_REVIEW');
      awaitingVisualReviewCount++;
    }
    if (r.reviewDisposition === 'HUMAN_REVIEW_REQUIRED') {
      assignments.push('AWAITING_HUMAN_REVIEW');
      awaitingHumanReviewCount++;
    }
    if (primaryDisposition === 'LOW_RELEVANCE_LOCAL') {
      assignments.push('LOCALLY_ACCOUNTED_LOW_RELEVANCE');
    }

    perPageDispositionMap[r.pageNumber] = {
      primaryDisposition,
      assignments,
    };
  }

  const primarySum =
    relevantText +
    relevantVisual +
    contextRequired +
    visualReviewRequired +
    lowRelevanceLocal +
    unreadable;
  const queuedForVisionCount = visionQueueSet.size;
  const queuedForTextCount = textQueueSet.size;
  const queuedForGeminiTotalCount = new Set<number>([...visionQueueSet, ...textQueueSet]).size;

  const equationSummary =
    `Total(${ledger.length}) = PrimaryBuckets[${relevantText} RELEVANT_TEXT + ${relevantVisual} RELEVANT_VISUAL + ${contextRequired} CONTEXT_REQUIRED + ${visualReviewRequired} VISUAL_REVIEW_REQUIRED + ${lowRelevanceLocal} LOW_RELEVANCE_LOCAL + ${unreadable} UNREADABLE = ${primarySum}] | ` +
    `QueuePartition[Vision=${queuedForVisionCount} (${relevantVisualPagesInVisionQueue.length} RELEVANT_VISUAL + ${contextPagesInVisionQueue.length} CONTEXT_REQUIRED + ${visualReviewPagesInVisionQueue.length} VISUAL_REVIEW_REQUIRED + ${unreadablePagesInVisionQueue.length} UNREADABLE) + Text=${queuedForTextCount} (${relevantTextPagesInTextQueue.length} RELEVANT_TEXT + ${contextPagesInTextQueue.length} CONTEXT_REQUIRED) = ${queuedForGeminiTotalCount} GeminiQueued + ${lowRelevanceLocal} LocalLowRelevance]`;

  return {
    totalPages: ledger.length,
    mutuallyExclusivePrimaryBuckets: {
      relevantText,
      relevantVisual,
      contextRequired,
      visualReviewRequired,
      lowRelevanceLocal,
      unreadable,
      sum: primarySum,
    },
    processingAssignments: {
      inspectedCount: ledger.length,
      locallyExtractedCount,
      queuedForTextCount,
      queuedForVisionCount,
      queuedForGeminiTotalCount,
      awaitingVisualReviewCount,
      awaitingHumanReviewCount,
      successfullyExtractedAndValidatedCount: 0,
      failedOrUnresolvedCount: ledger.length,
    },
    overlaps: {
      visualReviewPagesInVisionQueue,
      unreadablePagesInVisionQueue,
      contextPagesInVisionQueue,
      contextPagesInTextQueue,
      relevantVisualPagesInVisionQueue,
      relevantTextPagesInTextQueue,
      locallyAccountedLowRelevancePages,
      unreadablePages,
      equationSummary,
    },
    perPageDispositionMap,
  };
}
