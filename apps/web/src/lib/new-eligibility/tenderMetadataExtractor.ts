/**
 * Provenance-Backed, Tender-Agnostic Metadata Extractor (Phases D4.4.69 / D4.4.70 / D4.4.73 / D4.4.74)
 *
 * Pure TypeScript (zero Node-only imports; zero hardcoded tender names, tender numbers,
 * clause/item numbers, volume names, state dictionaries, page cutoffs, or company facts).
 *
 * Extracts, cross-checks, and normalizes structured tender metadata from digital PDF
 * page text (`pageTextMap`) and verified extracted clauses across structurally diverse
 * tender documents.
 */

export type MetadataExtractionStatus =
  | 'VERIFIED'
  | 'EXTRACTED_UNVERIFIED'
  | 'NOT_FOUND_IN_DOCUMENT'
  | 'NOT_APPLICABLE'
  | 'NEEDS_HUMAN_REVIEW';

/**
 * Explicit provenance classification distinguishing literal PDF text from
 * standardized formatting, scope-derived values, missing fields, and
 * ambiguous / incomplete items requiring human review.
 */
export type MetadataProvenanceType =
  | 'EXPLICITLY_STATED'
  | 'NORMALIZED'
  | 'DERIVED'
  | 'NOT_FOUND_IN_DOCUMENT'
  | 'NEEDS_HUMAN_REVIEW';

export interface TenderMetadataConflictEntry {
  value: string;
  sourcePage: number;
  sourceClause?: string | null;
  sourceExcerpt: string;
}

export interface TenderMetadataField {
  fieldKey: string;
  label: string;
  extractedValue: string | number | null;
  displayValue: string;
  unitOrCurrency?: string | null;
  sourcePage: number | null;
  sourceExcerpt: string | null;
  sourceClause?: string | null;
  extractionStatus: MetadataExtractionStatus;
  verificationStatus: MetadataExtractionStatus;
  provenanceType: MetadataProvenanceType;
  rawPrintedText?: string | null;
  normalizedValue?: string | null;
  calculatedPercentage?: string | null;
  discrepancyNote?: string | null;
  externalReferenceNote?: string | null;
  confidence?: number | null;
  isDerived?: boolean;
  derivationNote?: string | null;
  conflictingValues?: TenderMetadataConflictEntry[];
}

export interface ExtractedTenderMetadata {
  // A. Identity & Project
  nameOfWork: TenderMetadataField;
  tenderNoticeNumber: TenderMetadataField;
  departmentOrAuthority: TenderMetadataField;
  circleOrDivision: TenderMetadataField;
  projectName: TenderMetadataField;
  projectLocation: TenderMetadataField;
  projectCategoryFromDocument: TenderMetadataField;
  sourceDocumentFilename: TenderMetadataField;

  // B. Financial & Bid
  estimatedProjectCost: TenderMetadataField;
  minimumBidCapacity: TenderMetadataField;
  bidCapacityFormula: TenderMetadataField;
  bidCapacityVariables: TenderMetadataField;
  annualTurnoverRequirement: TenderMetadataField;
  emdBidSecurity: TenderMetadataField;
  tenderFee: TenderMetadataField;
  securityDepositPbg: TenderMetadataField;
  solvencyRequirement: TenderMetadataField;
  contractorRegistration?: TenderMetadataField;

  // C. Timeline & Contract
  publishOrDownloadPeriod: TenderMetadataField;
  preBidMeeting: TenderMetadataField;
  bidSubmissionDeadline: TenderMetadataField;
  bidOpeningDate: TenderMetadataField;
  bidValidityPeriod: TenderMetadataField;
  completionPeriod: TenderMetadataField;
  trialRunPeriod: TenderMetadataField;
  defectLiabilityPeriod: TenderMetadataField;
  omDuration: TenderMetadataField;

  // D. JV Summary (from tender clauses only; never modifies platform JV methodology)
  jvPolicySummary: TenderMetadataField;

  allFields: TenderMetadataField[];
  completenessSummary: {
    totalFields: number;
    verifiedCount: number;
    unverifiedCount: number;
    notFoundCount: number;
    needsReviewCount: number;
    explicitlyStatedCount: number;
    normalizedCount: number;
    derivedCount: number;
  };
}

export interface TenderMetadataClauseInput {
  criterion_id?: string;
  clause_number?: string | null;
  clause_no?: string | null;
  source_page?: number | null;
  parameter_key?: string | null;
  summary?: string | null;
  clause_title?: string | null;
  verbatim_quote?: string | null;
  tender_requirement?: string | null;
  required_value?: string | null;
  extracted_numeric_value?: number | null;
  extracted_value?: number | null;
  extracted_unit?: string | null;
  measurement_conditions?: string | null;
}

export const NOT_FOUND_DISPLAY = 'Not found in uploaded tender';

function cleanWs(s: string): string {
  return String(s || '').replace(/\s+/g, ' ').trim();
}

/**
 * Generic form-template / placeholder detector (Phase GA-Infra-12).
 * Rejects bidder-fillable form labels (e.g. "A. Name B. Designation C. Company D"),
 * blank underscores, bullet placeholders ("[●]"), and contact-form instructions so
 * template boilerplate is never mistaken for actual tender metadata values.
 */
export function isFormTemplatePlaceholder(value: string, surroundingContext?: string): boolean {
  const v = cleanWs(value);
  if (!v) return true;
  if (/_{3,}|\.{4,}|\[●\]|\[\s*to\s+be\s+filled/i.test(v)) return true;
  // Lettered/numbered form-field sequences like "A. Name B. Designation C. Company"
  if (/\bA\.\s*Name\b/i.test(v) || /\bName\b[^a-z0-9]{0,6}\b(?:B\.|2\.)?\s*Designation\b/i.test(v)) {
    return true;
  }
  if (/(?:^|\s)[A-E]\.\s*(?:Name|Designation|Company|Address|Telephone|Mobile|E-?Mail)\b/i.test(v)) {
    return true;
  }
  const ctx = cleanWs(surroundingContext || '');
  if (
    ctx &&
    /\b(?:point\s+of\s+contact|communication\s+for\s+the\s+employer|particulars\s+of\s+(?:individual|the\s+authorised\s+signatory)|to\s+be\s+prepared\s+on\s+the\s+letterhead\s+of\s+the\s+bidder|to\s+be\s+filled\s+(?:up\s+)?by\s+the\s+bidder)\b/i.test(
      ctx
    )
  ) {
    return true;
  }
  return false;
}

/**
 * Dynamically detects the nearest printed section/clause/item label preceding a match
 * on a page. Never relies on hardcoded tender-specific page numbers or clause IDs.
 */
function detectSourceClauseLabel(pageText: string, matchIndex: number | undefined, pageNumber: number): string {
  const idx = typeof matchIndex === 'number' && matchIndex >= 0 ? matchIndex : 0;
  const lookback = pageText.slice(Math.max(0, idx - 180), Math.min(pageText.length, idx + 40));

  // 1. Explicit numbered Clause (e.g. "CLAUSE 2.1", "Clause 3.5", "1.2.3.")
  // Guard against currency decimals like "820.61" by requiring 1-2 digit leading section numbers not preceded by comma/digit
  const clauseMatches = Array.from(
    lookback.matchAll(/(?:\bClause\s+([1-9]\d?(?:\.[0-9]+)*(?:\([a-z0-9]+\))?)|(?<![,\d])([1-9]\d?(?:\.\d{1,2}){1,3})\.?\s+[A-Z])/gi)
  );
  if (clauseMatches.length > 0) {
    const last = clauseMatches[clauseMatches.length - 1];
    const num = last[1] || last[2];
    if (num) return `Clause ${num}`;
  }

  // 2. Named section header + item number (e.g. "BID DATA SHEET ... 15", "TENDER NOTICE ... 3")
  const headerSlice = pageText.slice(0, Math.min(pageText.length, idx + 20));
  const sectionHeaderMatch = Array.from(
    headerSlice.matchAll(/\b(BID\s+DATA\s+SHEET|NOTICE\s+INVITING\s+TENDER|TENDER\s+NOTICE|MEMORANDUM\s+OF\s+WORK(?:\s+IN\s+BRIEF)?|INSTRUCTIONS\s+TO\s+BIDDERS|QUALIFICATION\s+CRITERIA)\b/gi)
  );
  const itemNumMatch = lookback.match(/(?:^|\s)(\d{1,2})\.?\s+[A-Z][A-Za-z/&\s-]{2,40}$/);
  if (sectionHeaderMatch.length > 0) {
    const secName = cleanWs(sectionHeaderMatch[sectionHeaderMatch.length - 1][1])
      .toLowerCase()
      .replace(/\b\w/g, (ch) => ch.toUpperCase());
    if (itemNumMatch) {
      return `${secName} Item ${itemNumMatch[1]}`;
    }
    return secName;
  }

  if (pageNumber === 1) return 'Cover Page';
  return `Page ${pageNumber}`;
}

interface ParsedIndianAmount {
  amount: number | null;
  rawPrinted: string;
  hasAmbiguousPunctuation: boolean;
  ambiguityReason: string | null;
}

/**
 * Parses Indian currency strings while explicitly detecting OCR/PDF punctuation
 * anomalies (e.g. "5.34,89,370.00" where a period precedes a comma) so that
 * callers NEVER silently correct a PDF typo without flagging it for review.
 */
function parseIndianRupeeAmountDetailed(raw: string, unitHint?: string | null): ParsedIndianAmount {
  const rawPrinted = cleanWs(raw);
  const cleaned = rawPrinted
    .replace(/\/-$/, '')
    .replace(/\s+/g, '');
  if (!cleaned) {
    return { amount: null, rawPrinted, hasAmbiguousPunctuation: false, ambiguityReason: null };
  }
  const hasPeriodBeforeComma = /\d+\.\d+,/.test(cleaned);
  const fixedIndian = hasPeriodBeforeComma
    ? cleaned.replace(/^(\d{1,2})\.(\d{2},)/, '$1,$2')
    : cleaned;
  let num = Number(fixedIndian.replace(/,/g, ''));
  if (!Number.isFinite(num) || num <= 0) {
    return { amount: null, rawPrinted, hasAmbiguousPunctuation: hasPeriodBeforeComma, ambiguityReason: null };
  }
  const unitLower = String(unitHint || '').trim().toLowerCase();
  if (/^cr(?:ore)?s?\.?$/.test(unitLower)) {
    num = Math.round(num * 1e7 * 100) / 100;
  } else if (/^(?:lakh|lac)s?\.?$/.test(unitLower)) {
    num = Math.round(num * 1e5 * 100) / 100;
  }
  return {
    amount: num,
    rawPrinted,
    hasAmbiguousPunctuation: hasPeriodBeforeComma,
    ambiguityReason: hasPeriodBeforeComma
      ? `Ambiguous PDF punctuation "${rawPrinted}" (period before comma instead of standard Indian comma grouping); normalized value requires human verification against original NIT.`
      : null,
  };
}

function parseIndianRupeeAmount(raw: string, unitHint?: string | null): number | null {
  return parseIndianRupeeAmountDetailed(raw, unitHint).amount;
}

export function formatIndianCurrencyWithCr(amountInr: number): string {
  const formattedInr = amountInr.toLocaleString('en-IN', {
    minimumFractionDigits: 2,
    maximumFractionDigits: 2,
  });
  const cr = amountInr / 1e7;
  return cr >= 0.01 ? `₹${formattedInr} (₹${cr.toFixed(2)} Cr)` : `₹${formattedInr}`;
}

function makeNotFoundField(fieldKey: string, label: string): TenderMetadataField {
  return {
    fieldKey,
    label,
    extractedValue: null,
    displayValue: NOT_FOUND_DISPLAY,
    unitOrCurrency: null,
    sourcePage: null,
    sourceExcerpt: null,
    sourceClause: null,
    extractionStatus: 'NOT_FOUND_IN_DOCUMENT',
    verificationStatus: 'NOT_FOUND_IN_DOCUMENT',
    provenanceType: 'NOT_FOUND_IN_DOCUMENT',
    rawPrintedText: null,
    normalizedValue: null,
    calculatedPercentage: null,
    discrepancyNote: null,
    externalReferenceNote: null,
    confidence: null,
    isDerived: false,
  };
}

function makeVerifiedField(
  fieldKey: string,
  label: string,
  extractedValue: string | number,
  displayValue: string,
  sourcePage: number | null,
  sourceExcerpt: string | null,
  opts?: {
    sourceClause?: string | null;
    unitOrCurrency?: string | null;
    status?: MetadataExtractionStatus;
    provenanceType?: MetadataProvenanceType;
    rawPrintedText?: string | null;
    normalizedValue?: string | null;
    calculatedPercentage?: string | null;
    discrepancyNote?: string | null;
    externalReferenceNote?: string | null;
    confidence?: number;
    isDerived?: boolean;
    derivationNote?: string | null;
    conflictingValues?: TenderMetadataConflictEntry[];
  }
): TenderMetadataField {
  const status: MetadataExtractionStatus =
    opts?.status ?? (sourcePage !== null && sourceExcerpt ? 'VERIFIED' : 'EXTRACTED_UNVERIFIED');
  const provenanceType: MetadataProvenanceType =
    opts?.provenanceType ??
    (status === 'NOT_FOUND_IN_DOCUMENT'
      ? 'NOT_FOUND_IN_DOCUMENT'
      : status === 'NEEDS_HUMAN_REVIEW'
        ? 'NEEDS_HUMAN_REVIEW'
        : opts?.isDerived
          ? 'DERIVED'
          : 'EXPLICITLY_STATED');
  return {
    fieldKey,
    label,
    extractedValue,
    displayValue,
    unitOrCurrency: opts?.unitOrCurrency ?? null,
    sourcePage,
    sourceExcerpt: sourceExcerpt ? cleanWs(sourceExcerpt).slice(0, 420) : null,
    sourceClause: opts?.sourceClause ?? null,
    extractionStatus: status,
    verificationStatus: status,
    provenanceType,
    rawPrintedText:
      opts?.rawPrintedText !== undefined
        ? opts.rawPrintedText
        : sourceExcerpt
          ? cleanWs(sourceExcerpt).slice(0, 260)
          : null,
    normalizedValue: opts?.normalizedValue ?? null,
    calculatedPercentage: opts?.calculatedPercentage ?? null,
    discrepancyNote: opts?.discrepancyNote ?? null,
    externalReferenceNote: opts?.externalReferenceNote ?? null,
    confidence: opts?.confidence ?? (status === 'VERIFIED' ? 0.96 : 0.75),
    isDerived: opts?.isDerived ?? provenanceType === 'DERIVED',
    derivationNote: opts?.derivationNote ?? null,
    conflictingValues: opts?.conflictingValues,
  };
}

function normalizePageMap(
  pageTextMap?: Record<number, string> | Map<number, string> | null
): Array<[number, string]> {
  if (!pageTextMap) return [];
  const entries: Array<[number, string]> =
    pageTextMap instanceof Map
      ? Array.from(pageTextMap.entries())
      : Object.entries(pageTextMap)
          .map(([k, v]) => [Number(k), String(v || '')] as [number, string])
          .filter(([n]) => Number.isFinite(n) && n > 0);
  return entries
    .map(([p, t]) => [p, cleanWs(t)] as [number, string])
    .filter(([, t]) => t.length > 0)
    .sort((a, b) => a[0] - b[0]);
}

function resolveNumericConflictField(
  fieldKey: string,
  label: string,
  unitOrCurrency: string,
  candidates: Array<{
    amountInr: number;
    sourcePage: number;
    sourceClause?: string | null;
    sourceExcerpt: string;
    rawPrintedText?: string | null;
    hasAmbiguousPunctuation?: boolean;
    ambiguityReason?: string | null;
  }>,
  formatter: (val: number) => string,
  derivationNoteBuilder?: (val: number) => string | null,
  fallbackBuilder?: () => TenderMetadataField
): TenderMetadataField {
  if (candidates.length === 0) {
    return fallbackBuilder ? fallbackBuilder() : makeNotFoundField(fieldKey, label);
  }

  // Deduplicate equivalent amounts within 0.5% tolerance
  const distinct: typeof candidates = [];
  for (const c of candidates) {
    const existing = distinct.find(
      (d) => Math.abs(d.amountInr - c.amountInr) <= Math.max(100, Math.max(d.amountInr, c.amountInr) * 0.005)
    );
    if (!existing) distinct.push(c);
  }

  if (distinct.length > 1) {
    const conflicts: TenderMetadataConflictEntry[] = distinct.map((d) => ({
      value: formatter(d.amountInr),
      sourcePage: d.sourcePage,
      sourceClause: d.sourceClause ?? null,
      sourceExcerpt: cleanWs(d.sourceExcerpt).slice(0, 260),
    }));
    const display = `NEEDS HUMAN REVIEW — Conflicting values: ${conflicts
      .map((c) => `${c.value} (p.${c.sourcePage})`)
      .join(' vs ')}`;
    return makeVerifiedField(
      fieldKey,
      label,
      distinct[0].amountInr,
      display,
      distinct[0].sourcePage,
      distinct[0].sourceExcerpt,
      {
        sourceClause: distinct[0].sourceClause,
        unitOrCurrency,
        status: 'NEEDS_HUMAN_REVIEW',
        provenanceType: 'NEEDS_HUMAN_REVIEW',
        rawPrintedText: distinct[0].rawPrintedText ?? cleanWs(distinct[0].sourceExcerpt),
        normalizedValue: formatter(distinct[0].amountInr),
        discrepancyNote: `Conflicting numeric values across pages: ${conflicts
          .map((c) => `${c.value} (p.${c.sourcePage})`)
          .join(' vs ')}`,
        confidence: 0.5,
        conflictingValues: conflicts,
      }
    );
  }

  const primary = distinct[0];
  const note = derivationNoteBuilder ? derivationNoteBuilder(primary.amountInr) : null;
  const formatted = formatter(primary.amountInr);
  const rawPrinted = primary.rawPrintedText ?? cleanWs(primary.sourceExcerpt);

  if (primary.hasAmbiguousPunctuation) {
    const display = `Printed: ${rawPrinted} | Normalized: ${formatted}${note ? ` | ${note}` : ''} — NEEDS HUMAN REVIEW (ambiguous PDF punctuation)`;
    return makeVerifiedField(
      fieldKey,
      label,
      primary.amountInr,
      display,
      primary.sourcePage,
      primary.sourceExcerpt,
      {
        sourceClause: primary.sourceClause,
        unitOrCurrency,
        status: 'NEEDS_HUMAN_REVIEW',
        provenanceType: 'NEEDS_HUMAN_REVIEW',
        rawPrintedText: rawPrinted,
        normalizedValue: formatted,
        discrepancyNote: primary.ambiguityReason || 'Ambiguous printed punctuation requires human verification.',
        isDerived: false,
        derivationNote: note,
        confidence: 0.65,
      }
    );
  }

  const display = note ? `${formatted} (${note})` : formatted;
  return makeVerifiedField(
    fieldKey,
    label,
    primary.amountInr,
    display,
    primary.sourcePage,
    primary.sourceExcerpt,
    {
      sourceClause: primary.sourceClause,
      unitOrCurrency,
      status: 'VERIFIED',
      provenanceType: 'NORMALIZED',
      rawPrintedText: rawPrinted,
      normalizedValue: formatted,
      isDerived: Boolean(note),
      derivationNote: note,
    }
  );
}

/**
 * Extracts State name dynamically from explicit document context (e.g. "Government of <State>",
 * "State of <State>", or "<State>-<6-digit PIN>") without any hardcoded state dictionary.
 */
function extractStateFromDocumentContext(pages: Array<[number, string]>): string | null {
  const titleCase = (s: string) =>
    cleanWs(s)
      .toLowerCase()
      .replace(/\b\w/g, (ch) => ch.toUpperCase());

  for (const [, txt] of pages) {
    const govMatch = txt.match(
      /\bGovernment\s+of\s+([A-Za-z]+(?:\s+(?!Undertaking\b|Department\b|Water\b|Public\b|State\b|Clause\b|Section\b|Enterprise\b|Company\b|Has\b|Have\b|Had\b|Is\b|Are\b|Was\b|Were\b|Will\b|Shall\b|May\b|Can\b|Invites\b|Entrusted\b|Through\b|For\b|In\b|At\b|To\b|Of\b|And\b|The\b)[A-Za-z]+)?)\b/i
    );
    if (govMatch) {
      const candidate = cleanWs(govMatch[1]);
      if (candidate.length >= 3 && !/^(?:India|the|a|an)$/i.test(candidate)) {
        return titleCase(candidate);
      }
    }
    const postPinStateMatch = txt.match(/\b\d{6}\s*,?\s*([A-Za-z]+(?:\s+[A-Za-z]+)?)\s*,\s*India\b/i);
    if (postPinStateMatch) {
      const candidate = cleanWs(postPinStateMatch[1]);
      if (candidate.length >= 3 && !/^(?:India|Pin|Code|Dist|District|Taluka|Sector|Road)$/i.test(candidate)) {
        return titleCase(candidate);
      }
    }
    const pinStateMatch = txt.match(/,\s*([A-Za-z]+(?:\s+[A-Za-z]+)?)\s*[-–]?\s*\d{6}\b(?!\s*,?\s*[A-Za-z]+\s*,\s*India)/i);
    if (pinStateMatch) {
      const candidate = cleanWs(pinStateMatch[1]);
      if (candidate.length >= 3 && !/^(?:India|Pin|Code|Dist|District|Taluka|Sector|Road)$/i.test(candidate)) {
        return titleCase(candidate);
      }
    }
  }
  return null;
}

/**
 * Extracts complete, provenance-backed, tender-agnostic metadata from digital page text and extracted clauses.
 */
export function extractStructuredTenderMetadata(params: {
  filename: string;
  pageTextMap?: Record<number, string> | Map<number, string> | null;
  clauses?: TenderMetadataClauseInput[];
  jvPolicySummary?: {
    status?: string;
    reason?: string;
    sourcePage?: number | null;
    sourceQuote?: string | null;
  } | null;
  extractionError?: string | null;
}): ExtractedTenderMetadata {
  const pages = normalizePageMap(params.pageTextMap);
  const pageMap = new Map<number, string>(pages);
  const clauses = params.clauses || [];
  const extractionError = params.extractionError ? cleanWs(params.extractionError) : null;

  const makeMissingField = (fieldKey: string, label: string): TenderMetadataField => {
    if (extractionError && pages.length === 0) {
      return {
        fieldKey,
        label,
        extractedValue: null,
        displayValue: `NEEDS HUMAN REVIEW — Document text extraction failed (${extractionError})`,
        unitOrCurrency: null,
        sourcePage: null,
        sourceExcerpt: null,
        sourceClause: null,
        extractionStatus: 'NEEDS_HUMAN_REVIEW',
        verificationStatus: 'NEEDS_HUMAN_REVIEW',
        provenanceType: 'NEEDS_HUMAN_REVIEW',
        rawPrintedText: null,
        normalizedValue: null,
        calculatedPercentage: null,
        discrepancyNote: extractionError,
        externalReferenceNote: null,
        confidence: 0,
        isDerived: false,
      };
    }
    return makeNotFoundField(fieldKey, label);
  };

  const sourceDocumentFilename = makeVerifiedField(
    'source_document_filename',
    'Source Document',
    params.filename,
    params.filename || NOT_FOUND_DISPLAY,
    pages.length > 0 ? pages[0][0] : null,
    params.filename || null,
    { status: params.filename ? 'VERIFIED' : 'NOT_FOUND_IN_DOCUMENT', provenanceType: 'EXPLICITLY_STATED' }
  );

  // ─── A. IDENTITY & PROJECT INFORMATION ────────────────────────────────────

  // 1. Name of Work (supports labeled prose, IFB table rows, BDS "The Project is for:", and quoted Project titles; rejects table column headers)
  const isTableHeaderRow = (val: string): boolean => {
    const lower = cleanWs(val).toLowerCase();
    if (/^and\s+site\b/.test(lower)) return true;
    const headerHits = [
      /\bestimated\s+cost\s+of\s+work\b/.test(lower),
      /\bcompletion\s+period\b/.test(lower),
      /\bvalidity\s+period\s+of\s+bids?\b/.test(lower),
      /\bprice\s+of\s+bidding\s+document\b/.test(lower),
      /\bamount\s+of\s+bid\s+security\b/.test(lower),
    ].filter(Boolean).length;
    return headerHits >= 2;
  };

  let nameOfWork = makeMissingField('name_of_work', 'Name of Work');
  for (const [pg, txt] of pages) {
    const m =
      txt.match(
        /Name\s+of\s+Work\s*[:\-–]\s*[“"']?(?:Bid\s+Documents\s+for\s*[“"']?(?:Name\s+of\s+Work\s*[:\-–]\s*)?)?([^”"']{25,1200}?)(?:[”"’']{1,2}|Estimated\s+Cost|2\.\s*Name\s+of\s+Employer|\b6\s+Estimated\s+Contract|Taluka\s*[:\-–]|Department\s*[:\-–]|CLAUSE\s+\d|$)/i
      ) ||
      txt.match(
        /\bName\s+of\s+Project\s*[:\-–]?\s*[“"']([^”"']{25,1200}?)[”"']/i
      ) ||
      txt.match(
        /\bName\s+of\s+work\s+([A-Z][^\n]{25,900}?)(?=\s+\d+\s+(?:Approximate\s+)?Estimated\b|\s+Approximate\s+estimated\b|\s+Estimated\s+(?:Cost|Contract|Value)\b|\s+Bid\s+security\b|$)/i
      ) ||
      txt.match(
        /(?:The\s+Project\s+is\s+for|Work\s+Description|Description\s+of\s+Work)\s*[:\-–]\s*([^\n]{25,900}?)(?=\s+(?:\d+\.\s*ITB|Estimated|Department|Tender\s+Ref|NIT|CLAUSE\s+\d|Joint\s+Venture)|$)/i
      );
    if (m && cleanWs(m[1]).length >= 25 && !isFormTemplatePlaceholder(m[1], m[0]) && !isTableHeaderRow(m[1])) {
      const val = cleanWs(m[1]).replace(/^[“"‘']+|[”"’'.\s]+$/g, '');
      nameOfWork = makeVerifiedField('name_of_work', 'Name of Work', val, val, pg, m[0], {
        sourceClause: detectSourceClauseLabel(txt, m.index, pg),
        provenanceType: 'EXPLICITLY_STATED',
      });
      break;
    }
  }

  // 2. Tender / NIT / NIB / Contract Identification Reference Number
  let tenderNoticeNumber = makeMissingField('tender_notice_number', 'Tender Notice No. / Ref');
  for (const [pg, txt] of pages) {
    const m =
      txt.match(
        /(?:Contract\s+Identification\s+(?:Number|No\.?)|Bid\s+Identification\s+(?:Number|No\.?)|RFP\s+(?:Reference\s+)?No\.?|IFB\s+No\.?)\s*[:\-–]\s*([A-Za-z0-9][A-Za-z0-9/.,\-_\s]{3,80}?)(?=\s+(?:Request\s+for|Project|Department|Name|Date|Estimated|Tender\s+for|Invitation|CLAUSE)|$)/i
      ) ||
      txt.match(
        /(?:Tender\s+Reference\s+No\.?|Bid\s+Reference\s+No\.?|Notice\s+Inviting\s+Bid\s+No\.?|NIB\s+No\.?|NIT\s+No\.?)\s*[:\-–]?\s*([A-Za-z0-9][A-Za-z0-9/.,\-_]{3,80})(?=\s+(?:Project|Department|Name|Date|Estimated|CLAUSE|\d+\.\s)|\.|\s|$)/i
      ) ||
      txt.match(
        /(?:E-?Tender\s+Notice\s+No\.?,?\s*[\w./-]+\s*(?:of\s*\d{4}[-–]\d{2,4})?|Tender\s+Notice\s+No\.?\s*[:\-–]?\s*([A-Za-z0-9/.,\-\s]{3,60}?)(?=\s+\d+\s+Name\s+of|\s+Name\s+of|$))/i
      );
    if (m) {
      const rawOriginal = cleanWs(m[1] || m[0]);
      const rawRef = rawOriginal
        .replace(/No\.,/gi, 'No.')
        .replace(/No,\./gi, 'No. ')
        .replace(/\s*\/\s*/g, '/')
        .replace(/(\d{4})\s*[-–]\s*(\d{2,4})/g, '$1-$2')
        .replace(/\s+/g, ' ')
        .trim();
      if (rawRef.length >= 4 && !/^as\s+per/i.test(rawRef) && !isFormTemplatePlaceholder(rawRef, m[0])) {
        const isIncomplete = /^of\s+\d{4}(?:[-–]\d{2,4})?$/i.test(rawRef);
        const wasNormalized = rawRef !== rawOriginal;
        tenderNoticeNumber = makeVerifiedField(
          'tender_notice_number',
          'Tender Notice No. / Ref',
          rawRef,
          isIncomplete ? `Printed: "${rawRef}" — incomplete tender notice number in PDF [NEEDS HUMAN REVIEW]` : rawRef,
          pg,
          m[0],
          {
            sourceClause: detectSourceClauseLabel(txt, m.index, pg),
            status: isIncomplete ? 'NEEDS_HUMAN_REVIEW' : 'VERIFIED',
            provenanceType: isIncomplete
              ? 'NEEDS_HUMAN_REVIEW'
              : wasNormalized
                ? 'NORMALIZED'
                : 'EXPLICITLY_STATED',
            rawPrintedText: rawOriginal,
            normalizedValue: !isIncomplete && wasNormalized ? rawRef : null,
            discrepancyNote: isIncomplete
              ? `Printed tender notice reference "${rawOriginal}" is missing its leading notice number; verify against NIT portal.`
              : null,
          }
        );
        break;
      }
    }
  }

  // 3. Department / Procuring Entity / Employer (rejects bidder-fillable form placeholders)
  let departmentOrAuthority = makeMissingField('department_or_authority', 'Department / Employer');
  for (const [pg, txt] of pages) {
    const candidates: Array<{ raw: string; val: string; idx: number }> = [];
    const mDept = txt.match(/Department\s+Name\s*[:\-–]?\s*([A-Za-z0-9 &.,()-]{5,140}?)(?=\s+\d+\s+Circle|\s+Circle\/Division|\s+CLAUSE\s+\d|$)/i);
    if (mDept) candidates.push({ raw: mDept[0], val: mDept[1], idx: mDept.index ?? 0 });

    const mInvites = txt.match(/\bThe\s+([A-Z][A-Za-z0-9 &.,()-]{4,120}?)\s+invites\s+(?:online\s+)?bids\s+for\b/);
    if (mInvites) candidates.push({ raw: mInvites[0], val: mInvites[1], idx: mInvites.index ?? 0 });

    const mEmpIs = txt.match(/The\s+Employer\s+is\s*[:\-–]\s*([A-Za-z0-9 &.,()-]{5,140}?)(?=\s+(?:\d+\s*(?:st|nd|rd|th)\s+Floor\b|Block\s+No\.?|Address\b|Fax\b|Phone\b|Corporate\b|CIN\b|E-?mail\b|2\.\s*ITB)|$)/i);
    if (mEmpIs) candidates.push({ raw: mEmpIs[0], val: mEmpIs[1], idx: mEmpIs.index ?? 0 });

    const mLabeled = txt.match(/(?:Department|Procuring\s+Entity|Name\s+of\s+Employer|Employer)\s*[:\-–]\s*([A-Za-z0-9 &.,()-]{5,140}?)(?=\s+(?:\d+\.\s*Name|Address|CLAUSE\s+\d|SECTION\s+\d|Circle\/Division|Project\s+Name|\d+\s*(?:st|nd|rd|th)\s+Floor)|$)/i);
    if (mLabeled) candidates.push({ raw: mLabeled[0], val: mLabeled[1], idx: mLabeled.index ?? 0 });

    const mHeaderDept = txt.match(
      /\b((?:Public\s+Health\s+Engineering\s+Department|Public\s+Works\s+Department|Water\s+Resources\s+Department|Irrigation\s+Department|Municipal\s+Corporation|Urban\s+Development\s+Authority)(?:[,\s]+(?:Region\s+)?[A-Za-z][A-Za-z\s-]{2,45}?)?)(?=\s+(?:Notice\s+Inviting|NIB\b|NIT\b|Ph\.?\s*No|E-?mail|Email|S\.?\s*No|Date\b|Invitation|$))/i
    );
    if (mHeaderDept) candidates.push({ raw: mHeaderDept[0], val: mHeaderDept[1], idx: mHeaderDept.index ?? 0 });

    for (const cand of candidates) {
      const surrounding = txt.slice(Math.max(0, cand.idx - 90), Math.min(txt.length, cand.idx + cand.raw.length + 60));
      const val = cleanWs(cand.val)
        .replace(/\(\s+([A-Za-z0-9]+)\s+\)/g, '($1)')
        .replace(/[,.\s]+$/, '');
      if (val.length >= 5 && !isFormTemplatePlaceholder(val, surrounding)) {
        departmentOrAuthority = makeVerifiedField(
          'department_or_authority',
          'Department / Employer',
          val,
          val,
          pg,
          cand.raw,
          {
            sourceClause: detectSourceClauseLabel(txt, cand.idx, pg),
            provenanceType: 'EXPLICITLY_STATED',
          }
        );
        break;
      }
    }
    if (departmentOrAuthority.extractionStatus !== 'NOT_FOUND_IN_DOCUMENT') break;
  }

  // 4. Circle / Division
  let circleOrDivision = makeMissingField('circle_or_division', 'Circle / Division');
  for (const [pg, txt] of pages) {
    const m = txt.match(
      /Circle\/Division\s*[:\-–]?\s*([A-Za-z0-9 &.,\/()-]{5,140}?)(?=\s+\d+\s+Tender\s+Notice|\s+E-?Tender|\s+Tender\s+Notice|$)/i
    );
    if (m) {
      const val = cleanWs(m[1]).replace(/[,.\s]+$/, '');
      circleOrDivision = makeVerifiedField('circle_or_division', 'Circle / Division', val, val, pg, m[0], {
        sourceClause: detectSourceClauseLabel(txt, m.index, pg),
        provenanceType: 'EXPLICITLY_STATED',
      });
      break;
    }
  }

  // 5. Project Name
  let projectName = makeMissingField('project_name', 'Project Name');
  for (const [pg, txt] of pages) {
    const m =
      txt.match(
        /Name\s+of\s+Project\s*(?:&\s*Scheme\s+Type)?\s*[:\-–]\s*([A-Za-z0-9 &.,:\/()-]{10,280}?)(?=\s+\d+\s+Name\s+of\s+Work|\s+Name\s+of\s+Work|\s+Department\s*[:\-–]|$)/i
      ) ||
      txt.match(
        /Project\s+Name\s*[:\-–]\s*([A-Za-z0-9 &.,\/()-]{10,260}?)(?=\s+(?:Department|Employer|Tender\s+Ref|Name\s+of\s+Work|CLAUSE\s+\d|SECTION\s+\d)|$)/i
      );
    if (m) {
      const val = cleanWs(m[1]);
      projectName = makeVerifiedField('project_name', 'Project Name', val, val, pg, m[0], {
        sourceClause: detectSourceClauseLabel(txt, m.index, pg),
        provenanceType: 'EXPLICITLY_STATED',
      });
      break;
    }
  }

  // If document provided Project Name (e.g. EPC NIT) without a separate "Name of Work" label, use it transparently
  if (nameOfWork.extractionStatus === 'NOT_FOUND_IN_DOCUMENT' && projectName.extractionStatus === 'VERIFIED' && projectName.extractedValue) {
    const pVal = String(projectName.extractedValue);
    nameOfWork = makeVerifiedField('name_of_work', 'Name of Work', pVal, pVal, projectName.sourcePage, projectName.sourceExcerpt, {
      sourceClause: projectName.sourceClause,
      provenanceType: 'EXPLICITLY_STATED',
      rawPrintedText: projectName.rawPrintedText,
    });
  }

  // 6. Project Location (document-driven, zero hardcoded state/city dictionary)
  let projectLocation = makeMissingField('project_location', 'Project Location');
  const documentState = extractStateFromDocumentContext(pages);

  // Strategy A: Explicit "Location:" / "Place of Work:" / "Site Location:"
  for (const [pg, txt] of pages) {
    const locMatch = txt.match(
      /(?:Project\s+Location|Place\s+of\s+Work|Site\s+Location)\s*[:\-–]\s*([A-Za-z0-9 &.,\/()-]{3,120}?)(?=\.\s|\s+(?:\d+\s+|Address\b|Estimated|Department|Period|Tender|CLAUSE)|$)/i
    );
    if (locMatch) {
      const rawLoc = cleanWs(locMatch[1]).replace(/[,.\s]+$/, '');
      if (rawLoc.length >= 3) {
        const appendedState = Boolean(documentState && !rawLoc.toLowerCase().includes(documentState.toLowerCase()));
        const fullLoc = appendedState && documentState ? `${rawLoc}, ${documentState}` : rawLoc;
        projectLocation = makeVerifiedField('project_location', 'Project Location', fullLoc, fullLoc, pg, locMatch[0], {
          sourceClause: detectSourceClauseLabel(txt, locMatch.index, pg),
          provenanceType: appendedState ? 'NORMALIZED' : 'EXPLICITLY_STATED',
          rawPrintedText: rawLoc,
          normalizedValue: appendedState ? fullLoc : null,
        });
        break;
      }
    }
  }

  // Strategy B: Explicit "Taluka : <X> ... District : <Y>" (common in regional rural/water tenders)
  if (projectLocation.extractionStatus === 'NOT_FOUND_IN_DOCUMENT') {
    const tdMatches: Array<{ pg: number; raw: string; taluka: string; dist: string; clause: string }> = [];
    for (const [pg, txt] of pages) {
      const tdMatch = txt.match(
        /Taluka\s*[:\-–]\s*([A-Za-z][A-Za-z &,-]{2,60}?)\s*Dist(?:rict)?\.?\s*[:\-–]\s*([A-Za-z][A-Za-z &,-]{2,60}?)(?=\s+(?:based\s+on\b|under\b|at\b|near\b|\d+\s+|Name\s+of\b|Estimated\b)|[”"’'.]|$)/i
      );
      if (tdMatch) {
        tdMatches.push({
          pg,
          raw: cleanWs(tdMatch[0]),
          taluka: cleanWs(tdMatch[1]).replace(/[,.\s]+$/, ''),
          dist: cleanWs(tdMatch[2]).replace(/[,.\s]+$/, ''),
          clause: detectSourceClauseLabel(txt, tdMatch.index, pg),
        });
      }
    }
    if (tdMatches.length > 0) {
      const primary = tdMatches[0];
      const base = `Taluka: ${primary.taluka}, District: ${primary.dist}`;
      const appendedState = Boolean(documentState && !base.toLowerCase().includes(documentState.toLowerCase()));
      const fullLoc = appendedState && documentState ? `${base}, ${documentState}` : base;
      // Detect spelling / wording discrepancy across pages (e.g. "Radhanapur, Santlapur" vs "Radhanpur and Santalpur")
      const distinctSpellings = Array.from(
        new Set(tdMatches.map((m) => `Taluka: ${m.taluka}, District: ${m.dist} (p.${m.pg})`))
      );
      const uniqueNormalizedKeys = new Set(
        tdMatches.map((m) => `${m.taluka.toLowerCase().replace(/\band\b/g, ',').replace(/[^a-z]/g, '')}|${m.dist.toLowerCase().replace(/[^a-z]/g, '')}`)
      );
      const hasSpellingVariance = uniqueNormalizedKeys.size > 1;
      const disp = hasSpellingVariance
        ? `Printed: ${primary.raw} (p.${primary.pg}) | Normalized: ${fullLoc} — Spelling variance across pages: ${distinctSpellings.slice(0, 2).join(' vs ')} [NEEDS HUMAN REVIEW]`
        : fullLoc;
      projectLocation = makeVerifiedField('project_location', 'Project Location', fullLoc, disp, primary.pg, primary.raw, {
        sourceClause: primary.clause,
        status: hasSpellingVariance ? 'NEEDS_HUMAN_REVIEW' : 'VERIFIED',
        provenanceType: hasSpellingVariance ? 'NEEDS_HUMAN_REVIEW' : 'NORMALIZED',
        rawPrintedText: primary.raw,
        normalizedValue: fullLoc,
        discrepancyNote: hasSpellingVariance
          ? `Printed location spellings differ across pages (${distinctSpellings.slice(0, 3).join(' vs ')}); literal printed text preserved for human review.`
          : null,
      });
    }
  }

  // Strategy C: "Areas of <places> District(s)" + optional "<Town> Taluka"
  if (projectLocation.extractionStatus === 'NOT_FOUND_IN_DOCUMENT') {
    for (const [pg, txt] of pages) {
      const areaDistMatch = txt.match(/(?:Rural\s+)?Areas\s+of\s+([A-Za-z][A-Za-z0-9 &,-]{3,90}?)\s+Districts?\b/i);
      if (areaDistMatch) {
        const rawPhrase = cleanWs(areaDistMatch[0]);
        const rawPlaces = cleanWs(areaDistMatch[1]).replace(/\s+and\s+/gi, ' & ');
        const talukaMatch = txt.match(/\b([A-Z][a-z]{2,30})\s+Taluka\b/);
        const withTaluka =
          talukaMatch && !rawPlaces.toLowerCase().includes(talukaMatch[1].toLowerCase())
            ? `${talukaMatch[1]}, ${rawPlaces}`
            : rawPlaces;
        const pluralDist = /,|&/.test(withTaluka) ? 'Districts' : 'District';
        const normalizedLoc =
          documentState && !withTaluka.toLowerCase().includes(documentState.toLowerCase())
            ? `${withTaluka} ${pluralDist}, ${documentState}`
            : `${withTaluka} ${pluralDist}`;
        projectLocation = makeVerifiedField('project_location', 'Project Location', normalizedLoc, normalizedLoc, pg, rawPhrase, {
          sourceClause: detectSourceClauseLabel(txt, areaDistMatch.index, pg),
          provenanceType: 'NORMALIZED',
          rawPrintedText: rawPhrase,
          normalizedValue: normalizedLoc,
        });
        break;
      }
    }
  }

  // Strategy D: Explicit "Dist.: <places>"
  if (projectLocation.extractionStatus === 'NOT_FOUND_IN_DOCUMENT') {
    for (const [pg, txt] of pages) {
      const distMatch = txt.match(/Dist(?:rict)?\.?\s*[:\-–]\s*([A-Za-z &,-]{3,80}?)(?:[”"’']{1,2}|\.\s|Estimated|\s+\d+\s+|$)/i);
      if (distMatch) {
        const rawLoc = cleanWs(distMatch[1]).replace(/[,.\s]+$/, '');
        const talukaMatch = txt.match(/\b([A-Z][a-z]{2,30})\s+Taluka\b/);
        const withTaluka =
          talukaMatch && !rawLoc.toLowerCase().includes(talukaMatch[1].toLowerCase())
            ? `${talukaMatch[1]}, ${rawLoc}`
            : rawLoc;
        const appendedState = Boolean(documentState && !withTaluka.toLowerCase().includes(documentState.toLowerCase()));
        const loc = appendedState && documentState ? `${withTaluka}, ${documentState}` : withTaluka;
        projectLocation = makeVerifiedField('project_location', 'Project Location', loc, loc, pg, distMatch[0], {
          sourceClause: detectSourceClauseLabel(txt, distMatch.index, pg),
          provenanceType: appendedState || withTaluka !== rawLoc ? 'NORMALIZED' : 'EXPLICITLY_STATED',
          rawPrintedText: rawLoc,
          normalizedValue: appendedState || withTaluka !== rawLoc ? loc : null,
        });
        break;
      }
    }
  }

  // Strategy E: Generic "District <Name>" or "in <Location/Region>" inside verified Name of Work / Project Name
  if (projectLocation.extractionStatus === 'NOT_FOUND_IN_DOCUMENT' && nameOfWork.extractedValue) {
    const workText = String(nameOfWork.extractedValue);
    const distInWorkMatch =
      workText.match(/\bDistrict\s+([A-Z][A-Za-z &,-]{2,50}?)(?=\s+(?:including|under|from|for|with|in|on|based|and\s+\d)|[,.)]|$)/) ||
      workText.match(/\b([A-Z][A-Za-z]+(?:\s*,\s*[A-Z][A-Za-z]+)*(?:\s*&\s*[A-Z][A-Za-z]+)?)\s+Districts?\b/);
    if (distInWorkMatch) {
      const candidateLoc = cleanWs(distInWorkMatch[0]).replace(/[,.\s]+$/, '');
      const appendedState = Boolean(
        documentState && !candidateLoc.toLowerCase().includes(documentState.toLowerCase())
      );
      const fullLoc = appendedState && documentState ? `${candidateLoc}, ${documentState}` : candidateLoc;
      projectLocation = makeVerifiedField(
        'project_location',
        'Project Location',
        fullLoc,
        fullLoc,
        nameOfWork.sourcePage,
        distInWorkMatch[0],
        {
          sourceClause: nameOfWork.sourceClause || 'Tender Scope',
          provenanceType: appendedState ? 'NORMALIZED' : 'EXPLICITLY_STATED',
          rawPrintedText: candidateLoc,
          normalizedValue: appendedState ? fullLoc : null,
        }
      );
    }
  }
  if (projectLocation.extractionStatus === 'NOT_FOUND_IN_DOCUMENT' && nameOfWork.extractedValue) {
    const workText = String(nameOfWork.extractedValue);
    const inLocMatch = workText.match(
      /\bin\s+([A-Z][A-Za-z0-9 &.,()/-]{4,95}?)(?=\s+(?:on\s+EPC\b|for\s+the\b|with\s+(?:Pumping|Operation|Comprehensive)|under\b|including\b)|$)/
    );
    if (inLocMatch) {
      const candidateLoc = cleanWs(inLocMatch[1]).replace(/[,.\s]+$/, '');
      const isNonGeo = /^(?:accordance|respect|terms|line|connection|compliance|addition|excess|case|lieu|view|pursuance|favour|favor|detail|full|part|advance|writing|duplicate|triplicate|physical|electronic|online|crore|lakhs?|lacs?|inr|rs\.?|months?|years?|days?|percent)\b/i.test(
        candidateLoc
      );
      if (candidateLoc.length >= 4 && !isNonGeo && !isFormTemplatePlaceholder(candidateLoc)) {
        const appendedState = Boolean(
          documentState && !candidateLoc.toLowerCase().includes(documentState.toLowerCase())
        );
        const fullLoc = appendedState && documentState ? `${candidateLoc}, ${documentState}` : candidateLoc;
        projectLocation = makeVerifiedField(
          'project_location',
          'Project Location',
          fullLoc,
          fullLoc,
          nameOfWork.sourcePage,
          inLocMatch[0],
          {
            sourceClause: nameOfWork.sourceClause || 'Tender Scope',
            provenanceType: appendedState ? 'NORMALIZED' : 'EXPLICITLY_STATED',
            rawPrintedText: candidateLoc,
            normalizedValue: appendedState ? fullLoc : null,
          }
        );
      }
    }
  }

  // 7. Source-backed Project Category (STRICTLY DERIVED — distinguishes pure O&M vs EPC+O&M vs EPC vs Solar)
  let projectCategoryFromDocument = makeMissingField('project_category', 'Project Category / Type');
  const scopeSource = nameOfWork.extractedValue
    ? `${nameOfWork.extractedValue} ${projectName.extractedValue || ''}`
    : pages.slice(0, 5).map(([, t]) => t).join(' ');
  const scopePg = nameOfWork.sourcePage ?? (pages.length > 0 ? pages[0][0] : null);
  if (scopeSource && scopePg !== null) {
    const scopeLower = scopeSource.toLowerCase();
    const hasEpcOrConstruction =
      /\bepc\b|design\s*(?:&|and)\s*construction|construction\s+of|laying\s+and\s+jointing|supply(?:ing)?\s+and\s+erecting|pipeline\s+network\s+project/i.test(
        scopeLower
      );
    const hasOm =
      /comprehensive\s+o\s*&\s*m|operation\s*(?:&|and)\s*maintenance|\bo\s*&\s*m\b/i.test(scopeLower);
    const hasSolar = /solar\s+(?:water\s+)?pump|photovoltaic/i.test(scopeLower);
    const hasWaterSupply =
      /water\s+supply\s+scheme|\brwss\b|\buwss\b|drinking\s+water\s+supply|rising\s+main\s+pipeline|intake\s+well|water\s+treatment\s+plant|\bwtp\b|water\s+supply|water\s+storage\s+reservoir|raw\s+water\s+storage|raw\s+water\s+reservoir|pumping\s+station/i.test(
        scopeLower
      );
    const hasSewerage = /sewerage|\bstp\b|underground\s+drainage/i.test(scopeLower);

    let derivedCat: string | null = null;
    if (hasSolar) {
      derivedCat = hasEpcOrConstruction ? 'Solar Water Pumping System (EPC)' : 'Solar Water Pumping System';
    } else if (hasWaterSupply) {
      if (hasEpcOrConstruction && hasOm) {
        derivedCat = 'Water Supply Scheme (EPC with Comprehensive O&M)';
      } else if (hasEpcOrConstruction) {
        derivedCat = 'Water Supply Scheme (EPC)';
      } else if (hasOm) {
        derivedCat = 'Water Supply Scheme (Comprehensive O&M)';
      } else {
        derivedCat = 'Water Supply Infrastructure';
      }
    } else if (hasSewerage) {
      derivedCat = hasOm && !hasEpcOrConstruction ? 'Sewerage / Drainage (O&M)' : 'Sewerage / Drainage Infrastructure';
    }

    if (derivedCat) {
      projectCategoryFromDocument = makeVerifiedField(
        'project_category',
        'Project Category / Type',
        derivedCat,
        `${derivedCat} [Derived from scope text]`,
        scopePg,
        nameOfWork.sourceExcerpt || scopeSource.slice(0, 260),
        {
          sourceClause: nameOfWork.sourceClause || 'Tender Scope',
          provenanceType: 'DERIVED',
          rawPrintedText: null,
          normalizedValue: derivedCat,
          isDerived: true,
          derivationNote:
            'Derived from tender Name of Work / scope text (not explicitly printed as a "Project Category" label in the uploaded PDF; upload-form category is not used as authoritative tender metadata).',
        }
      );
    }
  }

  // ─── B. FINANCIAL & BID INFORMATION ───────────────────────────────────────

  // 8. Estimated Project Cost (scans all pages, preserves conflicts)
  const estCostCandidates: Array<{
    amountInr: number;
    sourcePage: number;
    sourceClause?: string | null;
    sourceExcerpt: string;
    rawPrintedText?: string | null;
    hasAmbiguousPunctuation?: boolean;
    ambiguityReason?: string | null;
  }> = [];
  for (const [pg, txt] of pages) {
    const re =
      /(?:(?:Approximate\s+)?Estimated\s+(?:Contract\s+Value|Project\s+Cost|Tender\s+Value|Cost(?:\s+of\s+Works?)?|Value(?:\s+of\s+Works?)?)\s*(?:\(\s*INR\s*\))?\s*(?:(?:Excluding|Including)\s+GST\.?\s*)?[:\-–]?\s*(?:Rs\.?\s*)?(?:₹\s*)?(?:INR\s*)?([\d.,]+)(?:\s*(Cr(?:ore)?s?|Lakhs?|Lacs?))?)/gi;
    let m: RegExpExecArray | null;
    while ((m = re.exec(txt)) !== null) {
      // Reject percentage-of-estimated-cost qualification thresholds (e.g. "30% of estimated cost Rs. 494.56 Cr")
      const prefix = txt.slice(Math.max(0, m.index - 24), m.index);
      if (/\d+\s*%\s*of\s+(?:the\s+)?$/i.test(prefix)) continue;
      const parsed = parseIndianRupeeAmountDetailed(m[1], m[2]);
      if (parsed.amount && parsed.amount >= 100000) {
        estCostCandidates.push({
          amountInr: parsed.amount,
          sourcePage: pg,
          sourceClause: detectSourceClauseLabel(txt, m.index, pg),
          sourceExcerpt: m[0],
          rawPrintedText: cleanWs(m[0]),
          hasAmbiguousPunctuation: parsed.hasAmbiguousPunctuation,
          ambiguityReason: parsed.ambiguityReason,
        });
      }
    }
  }
  if (estCostCandidates.length === 0) {
    for (const c of clauses) {
      const key = String(c.parameter_key || '').toLowerCase();
      const hay = `${key} ${c.summary || c.clause_title || ''} ${c.verbatim_quote || c.tender_requirement || ''}`.toLowerCase();
      if (/\bbid\s*capacity\b/i.test(hay)) continue;
      if (key === 'estimated_cost' || /\bestimated\s*(?:project\s*|contract\s*)?(?:cost|value)\b/i.test(hay)) {
        const val = c.extracted_numeric_value ?? c.extracted_value ?? null;
        if (typeof val === 'number' && Number.isFinite(val) && val >= 100000) {
          estCostCandidates.push({
            amountInr: val,
            sourcePage: c.source_page || 1,
            sourceClause: c.clause_number || c.clause_no || null,
            sourceExcerpt: String(c.verbatim_quote || c.tender_requirement || c.summary || ''),
          });
        }
      }
    }
  }
  const estimatedProjectCost = resolveNumericConflictField(
    'estimated_project_cost',
    'Estimated Cost / Tender Value',
    'INR',
    estCostCandidates,
    formatIndianCurrencyWithCr,
    undefined,
    () => makeMissingField('estimated_project_cost', 'Estimated Cost / Tender Value')
  );

  // 9–11. Bid Capacity (Minimum Required, Arbitrary Formula, Variables A/N/B + Countersignature/Escalation)
  // Prefer authoritative tender specification pages over bidder-submission letterhead templates (e.g., APPENDIX forms).
  let minimumBidCapacity = makeMissingField('minimum_bid_capacity', 'Minimum Required Bid Capacity');
  let bidCapacityFormula = makeMissingField('bid_capacity_formula', 'Bid Capacity Formula');
  let bidCapacityVariables = makeMissingField('bid_capacity_variables', 'Bid Capacity Variables (A, N, B)');

  const isBidderTemplatePage = (pageTxt: string): boolean =>
    /to\s+be\s+(?:prepared|submitted)\s+on\s+the\s+letterhead\s+of\s+the\s+bidder|format\s+for\s+(?:calculation|assessment)\s+of\s+(?:available\s+)?bid\s+capacity/i.test(
      pageTxt
    );

  const scoreBidCapPage = (pg: number, pageTxt: string): number => {
    let score = 0;
    const prevTxt = pageMap.get(pg - 1) || '';
    const nextTxt = pageMap.get(pg + 1) || '';
    const combined = `${pageTxt} ${nextTxt}`;
    if (isBidderTemplatePage(pageTxt) || isBidderTemplatePage(prevTxt)) score -= 10;
    if (/(?:Assessed\s+)?Available\s+Bid\s+Capacity\s*=/i.test(combined)) score += 5;
    const varHits = [/\bA\s*=/i.test(combined), /\bN\s*=/i.test(combined), /\bB\s*=/i.test(combined)].filter(Boolean).length;
    score += varHits * 3;
    return score;
  };

  const bidCapOrderedPages = [...pages]
    .filter(([, t]) => /\bavailable\s+bid\s+capacity\b|\bbidding\s+capacity\b|\bbid\s+capacity\b/i.test(t))
    .sort((a, b) => scoreBidCapPage(b[0], b[1]) - scoreBidCapPage(a[0], a[1]) || a[0] - b[0]);

  for (const [pg, txt] of bidCapOrderedPages) {
    if (!/\bavailable\s+bid\s+capacity\b|\bbidding\s+capacity\b|\bbid\s+capacity\b/i.test(txt)) continue;
    const nextTxt = pageMap.get(pg + 1) || '';
    const combined = `${txt} ${nextTxt}`;
    const detectedClause = detectSourceClauseLabel(txt, txt.search(/\b(?:available\s+)?bid(?:ding)?\s+capacity\b/i), pg);

    const minCapMatch =
      txt.match(
        /(?:bid(?:ding)?|bidder(?:'s)?)\s+capacity\s+(?:of\s+(?:any\s+(?:tender\/?\s*)?|the\s+)Bidder\s+)?(?:calculated[\s\S]{0,90}?)?(?:is\s+required\s+to\s+be|shall\s+(?:not\s+be\s+less\s+than|be)|should\s+be|is)\s+(?:(?:more\s+than(?:\s+or\s+equal\s+to)?|at\s+least(?:\s+equal\s+to)?|not\s+less\s+than|equal\s+to)\s+)?(?:the\s+)?(?:(?:approximate\s+)?estimated\s+(?:project\s+|contract\s+)?(?:cost|value)(?:\s+of\s+the\s+works?)?|bid\s+cost(?:\s+of\s+(?:the\s+)?works?)?|project\s+cost)\s*(?:i\.e\.?\s*)?(?:Rs\.?\s*)?(?:₹\s*)?(?:INR\s*)?([\d.,]+)?(?:\s*(Cr(?:ore)?s?|Lakhs?|Lacs?))?/i
      ) ||
      txt.match(
        /(?:bid(?:ding)?|bidder(?:'s)?)\s+capacity\s+(?:of\s+any\s+(?:tender\/?\s*)?Bidder\s+)?(?:is\s+required\s+to\s+be|shall\s+be|should\s+be)\s+(?:more\s+than(?:\s+or\s+equal\s+to)?|at\s+least|not\s+less\s+than)\s+(?:Rs\.?\s*|₹\s*|INR\s*)([\d.,]+)(?:\s*(Cr(?:ore)?s?|Lakhs?|Lacs?))?/i
      );
    if (minCapMatch && minimumBidCapacity.extractionStatus === 'NOT_FOUND_IN_DOCUMENT') {
      const amt = minCapMatch[1] ? parseIndianRupeeAmount(minCapMatch[1], minCapMatch[2]) : null;
      const derivedEstAmt =
        !amt &&
        /(?:estimated\s+(?:project\s+|contract\s+)?(?:cost|value)|bid\s+cost|project\s+cost)/i.test(minCapMatch[0]) &&
        typeof estimatedProjectCost.extractedValue === 'number'
          ? estimatedProjectCost.extractedValue
          : null;
      const effectiveAmt = amt ?? derivedEstAmt;
      const disp = effectiveAmt
        ? `>= Estimated Cost (${formatIndianCurrencyWithCr(effectiveAmt)})`
        : cleanWs(minCapMatch[0]);
      minimumBidCapacity = makeVerifiedField(
        'minimum_bid_capacity',
        'Minimum Required Bid Capacity',
        effectiveAmt ?? disp,
        disp,
        pg,
        minCapMatch[0],
        {
          sourceClause: detectedClause,
          unitOrCurrency: effectiveAmt ? 'INR' : null,
          provenanceType: amt ? 'NORMALIZED' : derivedEstAmt ? 'DERIVED' : 'EXPLICITLY_STATED',
          rawPrintedText: cleanWs(minCapMatch[0]),
          normalizedValue: effectiveAmt ? disp : null,
          isDerived: Boolean(derivedEstAmt),
          derivationNote: derivedEstAmt
            ? `Threshold derived from verified Estimated Cost (${formatIndianCurrencyWithCr(derivedEstAmt)}) per clause wording "${cleanWs(minCapMatch[0])}".`
            : null,
        }
      );
    }

    // Extract ANY printed bid-capacity equation (not restricted to [(A × N × k) - B])
    const formulaMatch = combined.match(
      /(?:(?:Assessed\s+)?Available\s+)?Bid(?:ding)?\s+Capacity\s*=\s*([^\n]{5,90}?)(?=\s+Where\b|\s+Must\s+meet\b|\s+A\s*=|\s+Note\b|\s+\d+\.\s+[A-Z]|\.(?:\s|$)|$)/i
    );
    if (formulaMatch && bidCapacityFormula.extractionStatus === 'NOT_FOUND_IN_DOCUMENT') {
      const rawExpr = cleanWs(formulaMatch[1]);
      // Normalize obvious multiplication "x" / "*" and trailing mismatched paren typo like "- B)]"
      const normExpr = rawExpr
        .replace(/\s*[x*]\s*/gi, ' × ')
        .replace(/(\[\([^)]+\)\s*[-–]\s*[A-Za-z0-9]+)\)\]/, '$1]')
        .replace(/\s+/g, ' ')
        .trim();
      const normFormula = `Available Bid Capacity = ${normExpr}`;
      const rawFormula = cleanWs(formulaMatch[0]);
      bidCapacityFormula = makeVerifiedField(
        'bid_capacity_formula',
        'Bid Capacity Formula',
        normFormula,
        normFormula,
        pg,
        rawFormula,
        {
          sourceClause: detectedClause,
          provenanceType: rawFormula === normFormula ? 'EXPLICITLY_STATED' : 'NORMALIZED',
          rawPrintedText: rawFormula,
          normalizedValue: normFormula,
        }
      );
    }

    const aDef = combined.match(/\bA\s*=\s*[\s\S]{10,420}?(?:\.(?=\s|$)|(?=\s+N\s*=|\s+B\s*=))/i);
    const nDef = combined.match(
      /\bN\s*=\s*[\s\S]{5,200}?(?:\(\s*[\d.]+\s*Years?\s*\)\s*i\.e\.,?\s*N\s*=\s*[\d.]+|\(\s*N\s*=\s*[\d.]+\s*\)|(?=\s+\d+\.\s+[A-Z])|(?=\s+B\s*=)|\.(?=\s+[A-Z]|\s*$))/i
    );
    const bDef = combined.match(
      /\bB\s*=\s*[\s\S]{10,280}?(?:\d+(?:\.\d+)?\s*(?:Years?|Months?)\s*(?:\([^)]+\))?\.?|\.(?=\s+[A-Z]|\s*$)|(?=\s+N\s*=|\s+\d+\.\s+[A-Z]|\s+Note\b))/i
    );
    const counterSignDef = combined.match(
      /countersigned\s+by\s+(?:the\s+)?officer\s+not\s+below\s+the\s+rank\s+of\s+[^.]{5,80}\./i
    );
    const escDef = combined.match(/additional\s+weightage\s+of\s+(?:ten\s+percent|10\s*%|\d+\s*%)\s+per\s+year[^.]{0,140}\./i);
    const varParts = [
      aDef ? cleanWs(aDef[0]) : null,
      nDef ? cleanWs(nDef[0]) : null,
      bDef ? cleanWs(bDef[0]) : null,
      counterSignDef ? `Countersignature: ${cleanWs(counterSignDef[0])}` : null,
      escDef ? `Escalation: ${cleanWs(escDef[0])}` : null,
    ].filter(Boolean) as string[];
    if (varParts.length > 0 && bidCapacityVariables.extractionStatus === 'NOT_FOUND_IN_DOCUMENT') {
      const joinedVars = varParts.join(' | ');
      const spansNextPage = Boolean(nextTxt && nDef && !txt.includes(nDef[0]));
      bidCapacityVariables = makeVerifiedField(
        'bid_capacity_variables',
        'Bid Capacity Variables (A, N, B)',
        joinedVars,
        joinedVars,
        pg,
        joinedVars,
        {
          sourceClause: spansNextPage ? `${detectedClause} (pp. ${pg}–${pg + 1})` : detectedClause,
          provenanceType: 'EXPLICITLY_STATED',
        }
      );
    }
    if (
      minimumBidCapacity.extractionStatus !== 'NOT_FOUND_IN_DOCUMENT' &&
      bidCapacityFormula.extractionStatus !== 'NOT_FOUND_IN_DOCUMENT' &&
      bidCapacityVariables.extractionStatus !== 'NOT_FOUND_IN_DOCUMENT'
    ) {
      break;
    }
  }

  // 12. Annual Turnover Requirement (supports raw rupees, Crores/Lakhs, AND percentage of Estimated Cost)
  let annualTurnoverRequirement = makeMissingField('annual_turnover_requirement', 'Annual Turnover Requirement');
  for (const [pg, txt] of pages) {
    const m = txt.match(
      /(?:minimum|average)\s+annual\s+(?:financial\s+|construction\s+)?turnover[\s\S]{0,180}?(?:Rs\.?\s*)?(?:₹\s*)?(?:INR\s*)?([\d.,]+)\s*(Cr(?:ore)?s?|Lakhs?|Lacs?)?[^.]{0,260}\./i
    );
    if (m) {
      const amt = parseIndianRupeeAmount(m[1], m[2]);
      if (amt && amt >= 100000) {
        const isAvg = /\baverage\s+annual/i.test(m[0]);
        const formattedTurnover = isAvg
          ? `${formatIndianCurrencyWithCr(amt)} (Average Annual Turnover)`
          : `${formatIndianCurrencyWithCr(amt)} (Annual Turnover)`;
        annualTurnoverRequirement = makeVerifiedField(
          'annual_turnover_requirement',
          'Annual Turnover Requirement',
          amt,
          formattedTurnover,
          pg,
          m[0],
          {
            sourceClause: detectSourceClauseLabel(txt, m.index, pg),
            unitOrCurrency: 'INR',
            provenanceType: 'NORMALIZED',
            rawPrintedText: cleanWs(`${m[1]}${m[2] ? ` ${m[2]}` : ''}`),
            normalizedValue: formattedTurnover,
          }
        );
        break;
      }
    }
  }
  if (annualTurnoverRequirement.extractionStatus === 'NOT_FOUND_IN_DOCUMENT') {
    const estCostNumForTurnover =
      typeof estimatedProjectCost.extractedValue === 'number' ? estimatedProjectCost.extractedValue : null;
    for (const [pg, txt] of pages) {
      const mPct = txt.match(
        /(?:Minimum\s+Average\s+Annual\s+(?:Construction\s+)?Turnover\s*(?:\(MAAT\))?|Average\s+Annual\s+(?:Financial\s+|Construction\s+)?Turnover)[\s\S]{0,180}?([\d.]+)\s*%\s*of\s+(?:the\s+)?(?:Estimated\s+(?:Project\s+|Contract\s+)?(?:Cost|Value)|Contract\s+Value)[^.\n]{0,140}\.?/i
      );
      if (mPct) {
        const pct = Number(mPct[1]);
        if (Number.isFinite(pct) && pct > 0 && pct <= 500) {
          const derivedAmt = estCostNumForTurnover ? (estCostNumForTurnover * pct) / 100 : null;
          const disp = derivedAmt
            ? `${pct}% of Estimated Cost (Derived: ${formatIndianCurrencyWithCr(derivedAmt)})`
            : `${pct}% of Estimated Cost`;
          annualTurnoverRequirement = makeVerifiedField(
            'annual_turnover_requirement',
            'Annual Turnover Requirement',
            derivedAmt ?? `${pct}% of Estimated Cost`,
            disp,
            pg,
            mPct[0],
            {
              sourceClause: detectSourceClauseLabel(txt, mPct.index, pg),
              unitOrCurrency: derivedAmt ? 'INR' : '%',
              provenanceType: derivedAmt ? 'DERIVED' : 'EXPLICITLY_STATED',
              rawPrintedText: cleanWs(mPct[0]),
              normalizedValue: derivedAmt ? disp : null,
              isDerived: Boolean(derivedAmt),
              derivationNote: derivedAmt
                ? `Calculated as ${pct}% of verified Estimated Cost (${formatIndianCurrencyWithCr(estCostNumForTurnover!)}).`
                : null,
            }
          );
          break;
        }
      }
    }
  }

  // 13. EMD / Bid Security (scans all pages; preserves literal text, normalized value, calculated %, discrepancy & typo flag)
  const emdCandidates: Array<{
    amountInr: number;
    sourcePage: number;
    sourceClause?: string | null;
    sourceExcerpt: string;
    rawPrintedText: string;
    hasAmbiguousPunctuation: boolean;
    ambiguityReason: string | null;
  }> = [];
  for (const [pg, txt] of pages) {
    const re =
      /(?:Bid\s+Security\s*\/\s*EMD(?:\/Proposal\s+Security)?\s*(?:\(INR\))?|Earnest\s+Money\s+Deposit\s*(?:\(EMD\))?|Bid\s+Security\s*(?:\(INR\))?|\bEMD\b\s*(?:\(INR\))?)\s*[:\-–]?\s*((?:Rs\.?\s*)?(?:₹\s*)?(?:INR\s*)?([\d.,]+)(?:\s*(Cr(?:ore)?s?|Lakhs?|Lacs?))?)/gi;
    let m: RegExpExecArray | null;
    while ((m = re.exec(txt)) !== null) {
      const parsed = parseIndianRupeeAmountDetailed(m[2], m[3]);
      if (parsed.amount && parsed.amount >= 10000) {
        emdCandidates.push({
          amountInr: parsed.amount,
          sourcePage: pg,
          sourceClause: detectSourceClauseLabel(txt, m.index, pg),
          sourceExcerpt: m[0],
          rawPrintedText: cleanWs(m[1]),
          hasAmbiguousPunctuation: parsed.hasAmbiguousPunctuation,
          ambiguityReason: parsed.ambiguityReason,
        });
      }
    }
  }
  const estValNum =
    typeof estimatedProjectCost.extractedValue === 'number' ? estimatedProjectCost.extractedValue : null;
  const emdBidSecurityRaw = resolveNumericConflictField(
    'emd_bid_security',
    'EMD / Bid Security',
    'INR',
    emdCandidates,
    formatIndianCurrencyWithCr,
    (emdAmt) => {
      if (!estValNum || estValNum <= 0) return null;
      const pct = (emdAmt / estValNum) * 100;
      const exact1Pct = estValNum * 0.01;
      const diff = emdAmt - exact1Pct;
      const diffSign = diff >= 0 ? '+' : '-';
      const absDiff = Math.abs(diff);
      const diffClause =
        Math.abs(pct - 1.0) <= 0.05 && absDiff >= 0.01
          ? `; ${diffSign}₹${absDiff.toLocaleString('en-IN', { minimumFractionDigits: 2, maximumFractionDigits: 2 })} vs exact 1%`
          : '';
      return `Derived: ~${pct.toFixed(2)}% of Estimated Cost${diffClause}`;
    },
    () => makeMissingField('emd_bid_security', 'EMD / Bid Security')
  );
  const emdBidSecurity: TenderMetadataField = (() => {
    if (emdBidSecurityRaw.extractionStatus === 'NOT_FOUND_IN_DOCUMENT') {
      // Fallback: detect multi-tier conditional EMD / Bid Security clauses (e.g. 0.5% enlisted vs 2.0% other/JV)
      for (const [pg, txt] of pages) {
        if (!/\bbid\s+security\b|\bearnest\s+money\b|\bemd\b/i.test(txt)) continue;
        const tierRe =
          /(?:(?:equal\s+to|of)\s+|(?:^|[\s;(])(?:[ivx]{1,4}\)|\([a-z0-9]+\))\s*)([\d.]+)\s*%\s*of\s+(?:the\s+)?(?:estimated|project)\s+cost[^\n]{0,35}?(?:i\.e\.?|:)\s*(?:Rs\.?\s*|₹\s*|INR\s*)([\d.,]+)(?:\s*(Cr(?:ore)?s?|Lakhs?|Lacs?))?/gi;
        const tiers: Array<{ pct: string; amt: number; raw: string }> = [];
        let tmMatch: RegExpExecArray | null;
        while ((tmMatch = tierRe.exec(txt)) !== null) {
          const amt = parseIndianRupeeAmount(tmMatch[2], tmMatch[3]);
          if (amt && amt >= 10000) {
            if (!tiers.some((t) => Math.abs(t.amt - amt) < 1 && t.pct === tmMatch![1])) {
              tiers.push({ pct: tmMatch[1], amt, raw: cleanWs(tmMatch[0]) });
            }
          }
        }
        if (tiers.length > 0) {
          const summary = tiers
            .map((t) => `${t.pct}% = ${formatIndianCurrencyWithCr(t.amt)}`)
            .join(' | ');
          const rawCombined = tiers.map((t) => t.raw).join(' ; ');
          return makeVerifiedField(
            'emd_bid_security',
            'EMD / Bid Security',
            tiers.length === 1 ? tiers[0].amt : summary,
            tiers.length > 1
              ? `Multi-tier conditional Bid Security: ${summary} [NEEDS HUMAN REVIEW — applicability depends on bidder enlistment/JV status]`
              : summary,
            pg,
            rawCombined,
            {
              sourceClause: detectSourceClauseLabel(txt, txt.search(/\bbid\s+security\b|\bemd\b/i), pg),
              unitOrCurrency: 'INR',
              status: tiers.length > 1 ? 'NEEDS_HUMAN_REVIEW' : 'VERIFIED',
              provenanceType: tiers.length > 1 ? 'NEEDS_HUMAN_REVIEW' : 'NORMALIZED',
              rawPrintedText: rawCombined,
              normalizedValue: summary,
              discrepancyNote:
                tiers.length > 1
                  ? `Tender specifies ${tiers.length} conditional Bid Security tiers (${summary}); confirm applicable bidder tier before submission.`
                  : null,
            }
          );
        }
      }
      return emdBidSecurityRaw;
    }
    if (emdBidSecurityRaw.conflictingValues && emdBidSecurityRaw.conflictingValues.length > 1) {
      return emdBidSecurityRaw;
    }
    const emdAmt = typeof emdBidSecurityRaw.extractedValue === 'number' ? emdBidSecurityRaw.extractedValue : null;
    const rawPct = emdAmt && estValNum && estValNum > 0 ? (emdAmt / estValNum) * 100 : null;
    const calcPct = rawPct !== null ? `~${rawPct.toFixed(2)}% of Estimated Cost` : null;
    let discrepancyNote = emdBidSecurityRaw.discrepancyNote || null;
    let needsArithmeticReview = false;
    let displayValue = emdBidSecurityRaw.displayValue;

    if (emdAmt && estValNum && estValNum > 0 && rawPct !== null) {
      const exact1Pct = estValNum * 0.01;
      const diff = emdAmt - exact1Pct;
      const absDiff = Math.abs(diff);
      const diffSign = diff >= 0 ? '+' : '-';
      const roundingDetail = `Normalized ₹${emdAmt.toLocaleString('en-IN', { minimumFractionDigits: 2, maximumFractionDigits: 2 })} vs exact 1% of Estimated Cost (₹${exact1Pct.toLocaleString('en-IN', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}): ${diffSign}₹${absDiff.toLocaleString('en-IN', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;
      discrepancyNote = discrepancyNote ? `${discrepancyNote} | ${roundingDetail}` : roundingDetail;

      // D4.4.75: When printed EMD deviates meaningfully (>= ₹500) from exact 1% within the ~1% band
      // (e.g. Rs 69.79 Lakhs vs 1% of Rs 69.78 Crores = ₹69,78,000 -> +₹1,000.00), preserve literal
      // printed text and flag arithmetic discrepancy as NEEDS_HUMAN_REVIEW instead of silently normalizing to 1%.
      if (
        emdBidSecurityRaw.provenanceType !== 'NEEDS_HUMAN_REVIEW' &&
        Math.abs(rawPct - 1.0) <= 0.05 &&
        absDiff >= 500
      ) {
        needsArithmeticReview = true;
        const printed = emdBidSecurityRaw.rawPrintedText || String(emdAmt);
        const norm = emdBidSecurityRaw.normalizedValue || formatIndianCurrencyWithCr(emdAmt);
        displayValue = `Printed: ${printed} | Normalized: ${norm} | Exact ratio: ${rawPct.toFixed(4)}% (${diffSign}₹${absDiff.toLocaleString('en-IN', { minimumFractionDigits: 2, maximumFractionDigits: 2 })} vs exact 1%) — NEEDS HUMAN REVIEW (arithmetic discrepancy)`;
      }
    }
    return {
      ...emdBidSecurityRaw,
      displayValue,
      calculatedPercentage: calcPct,
      discrepancyNote,
      ...(needsArithmeticReview
        ? {
            extractionStatus: 'NEEDS_HUMAN_REVIEW' as MetadataExtractionStatus,
            verificationStatus: 'NEEDS_HUMAN_REVIEW' as MetadataExtractionStatus,
            provenanceType: 'NEEDS_HUMAN_REVIEW' as MetadataProvenanceType,
          }
        : {}),
    };
  })();

  // 14. Tender Fee / Bid Document Fee (prose + multi-column NIB summary table support)
  const feeCandidates: Array<{
    amountInr: number;
    sourcePage: number;
    sourceClause?: string | null;
    sourceExcerpt: string;
    rawPrintedText?: string | null;
  }> = [];
  for (const [pg, txt] of pages) {
    const re =
      /(?:Bid\s+Document\s+Fee\s*\/\s*Bid\s+Processing\s+Fees?\s*\/\s*Tender\s+Fee|Tender\s+Fee\s*\/\s*Processing\s+Fee|Tender\s+(?:Document\s+)?Fee|Bid\s+Document\s+Fee|Price\s+of\s+Bidding\s+Document|Cost\s+of\s+(?:Tender\s+|Bid\s+)?Document)\s*(?:\(\s*INR\s*\))?\s*(?:(?:Including|Excluding)\s+GST\.?\s*)?[:\-–]?\s*(?:Rs\.?\s*)?(?:₹\s*)?(?:INR\s*)?([\d.,]+)\s*\/?\s*-?/gi;
    let m: RegExpExecArray | null;
    while ((m = re.exec(txt)) !== null) {
      const amt = parseIndianRupeeAmount(m[1]);
      if (amt && amt >= 500 && amt <= 1000000) {
        feeCandidates.push({
          amountInr: amt,
          sourcePage: pg,
          sourceClause: detectSourceClauseLabel(txt, m.index, pg),
          sourceExcerpt: m[0],
          rawPrintedText: cleanWs(m[0]),
        });
      }
    }
    // Multi-column NIB summary table row: "<base> /- +18% GST = <total> /-"
    if (feeCandidates.length === 0 && /Price\s+of\s+Bidding\s+Document|Cost\s+of\s+(?:Tender|Bid)\s+Document/i.test(txt)) {
      const mGstFee = txt.match(/([\d,]+)\s*\/?\s*-?\s*\+\s*\d+\s*%\s*GST\s*=\s*([\d,]+)\s*\/?\s*-?/i);
      if (mGstFee) {
        const totalAmt = parseIndianRupeeAmount(mGstFee[2]);
        if (totalAmt && totalAmt >= 500 && totalAmt <= 1000000) {
          feeCandidates.push({
            amountInr: totalAmt,
            sourcePage: pg,
            sourceClause: detectSourceClauseLabel(txt, mGstFee.index, pg),
            sourceExcerpt: mGstFee[0],
            rawPrintedText: cleanWs(mGstFee[0]),
          });
        }
      }
    }
  }
  const tenderFee = resolveNumericConflictField(
    'tender_fee',
    'Tender Fee / Bid Document Fee',
    'INR',
    feeCandidates,
    (v) => `₹${v.toLocaleString('en-IN', { minimumFractionDigits: 2, maximumFractionDigits: 2 })} (Non-refundable)`,
    undefined,
    () => makeMissingField('tender_fee', 'Tender Fee / Bid Document Fee')
  );

  // 15. Security Deposit / Performance Bank Guarantee (PBG) — zero hardcoded volume names or day counts
  let securityDepositPbg = makeMissingField('security_deposit_pbg', 'Security Deposit / PBG');
  for (const [pg, txt] of pages) {
    const pctMatch = txt.match(
      /(?:Security\s+Deposit|Performance\s+(?:Bank\s+)?(?:Security|Guarantee))(?:\s*["”'’]?\))?\s*(?:shall\s+be|is|of|@|(?:for\s+an\s+amount\s+)?equal\s+to)\s*([\d.]+)\s*%\s*[^.]{0,140}\./i
    );
    if (pctMatch) {
      const cleanedPbg = cleanWs(pctMatch[0]).replace(/["”'’]\)\s*/g, ' ');
      securityDepositPbg = makeVerifiedField(
        'security_deposit_pbg',
        'Security Deposit / PBG',
        `${pctMatch[1]}%`,
        cleanedPbg,
        pg,
        pctMatch[0],
        {
          sourceClause: detectSourceClauseLabel(txt, pctMatch.index, pg),
          unitOrCurrency: '%',
          provenanceType: 'EXPLICITLY_STATED',
          rawPrintedText: cleanWs(pctMatch[0]),
        }
      );
      break;
    }
  }
  if (securityDepositPbg.extractionStatus === 'NOT_FOUND_IN_DOCUMENT') {
    let pbgPage: number | null = null;
    const pbgSnippets: string[] = [];
    const pbgClauses: string[] = [];
    const instrumentPages: number[] = [];
    const externalRefPages: number[] = [];
    let extractedDays: string | null = null;
    let extractedInstrument: string | null = null;
    let extractedExternalRef: string | null = null;

    for (const [pg, txt] of pages) {
      const mInst = txt.match(
        /successful\s+bidder\s+shall\s+(?:have\s+to\s+pay|furnish)\s+(?:Performance\s+Security|Security\s+Deposit)[^.]{5,260}\./i
      );
      if (mInst) {
        pbgPage = pbgPage ?? pg;
        instrumentPages.push(pg);
        pbgSnippets.push(cleanWs(mInst[0]));
        pbgClauses.push(detectSourceClauseLabel(txt, mInst.index, pg));
        if (/unequivocal\s+bank\s+guarantee/i.test(mInst[0])) {
          extractedInstrument = 'Unequivocal Bank Guarantee';
        } else if (/bank\s+guarantee/i.test(mInst[0])) {
          extractedInstrument = 'Bank Guarantee';
        }
        const gccRef = mInst[0].match(/Clause\s+No\.?\s*[\d.]+\s+under\s+General\s+Conditions\s+of\s+Contract/i);
        if (gccRef && !extractedExternalRef) {
          externalRefPages.push(pg);
          extractedExternalRef = cleanWs(gccRef[0]);
        }
      }
      const mDeadline = txt.match(
        /Within\s+(\d+)\s+days[^.]{5,220}(?:Security\s+Deposit|Performance\s+Security)[^.]{0,300}\./i
      );
      if (mDeadline) {
        pbgPage = pbgPage ?? pg;
        instrumentPages.push(pg);
        pbgSnippets.push(cleanWs(mDeadline[0]));
        pbgClauses.push(detectSourceClauseLabel(txt, mDeadline.index, pg));
        extractedDays = mDeadline[1];
      }
      const mExtRef = txt.match(
        /Amount\s+of\s+security\s+Deposit\s*[:\-–]\s*As\s+specified\s+in\s+([^\n.]{5,120})/i
      );
      if (mExtRef) {
        pbgPage = pbgPage ?? pg;
        externalRefPages.push(pg);
        pbgSnippets.push(cleanWs(mExtRef[0]));
        pbgClauses.push(detectSourceClauseLabel(txt, mExtRef.index, pg));
        extractedExternalRef = cleanWs(mExtRef[1]);
      }
    }

    if (pbgSnippets.length > 0 && pbgPage !== null) {
      const instPagesStr = Array.from(new Set(instrumentPages)).sort((a, b) => a - b).join(', ');
      const refPagesStr = Array.from(new Set(externalRefPages)).sort((a, b) => a - b).join(', ');
      const clauseSummary = Array.from(new Set(pbgClauses)).slice(0, 3).join(' / ');
      const reqSummary = [
        extractedInstrument || 'Performance Security / Security Deposit',
        extractedDays ? `required within ${extractedDays} days of LOA` : 'required upon award',
        instPagesStr ? `(pp. ${instPagesStr})` : '',
      ]
        .filter(Boolean)
        .join(' ');
      const refSummary = extractedExternalRef
        ? ` | Referenced: ${extractedExternalRef}${refPagesStr ? ` (pp. ${refPagesStr})` : ''}`
        : '';
      const disp = `Uploaded document: ${reqSummary}${refSummary} | Limitation: Exact percentage not stated in uploaded document [NEEDS HUMAN REVIEW]`;
      securityDepositPbg = makeVerifiedField(
        'security_deposit_pbg',
        'Security Deposit / PBG',
        disp,
        disp,
        pbgPage,
        pbgSnippets.join(' | '),
        {
          sourceClause: clauseSummary || `Page ${pbgPage}`,
          status: 'NEEDS_HUMAN_REVIEW',
          provenanceType: 'NEEDS_HUMAN_REVIEW',
          rawPrintedText: pbgSnippets.join(' | '),
          externalReferenceNote: extractedExternalRef
            ? `Exact Security Deposit / PBG percentage is deferred to referenced document/clause: "${extractedExternalRef}". Verify referenced document before bid submission.`
            : 'Exact Security Deposit / PBG percentage not stated in uploaded document; verify full contract conditions before bid submission.',
          derivationNote: `Extracted from uploaded document clauses (${clauseSummary || `p.${pbgPage}`}); exact percentage unavailable without referenced conditions.`,
          confidence: 0.7,
        }
      );
    }
  }

  // 16. Solvency / Credit Facility Requirement
  let solvencyRequirement = makeMissingField('solvency_requirement', 'Solvency Certificate Requirement');
  for (const [pg, txt] of pages) {
    const mAmt = txt.match(
      /solvency\s+certificate[^.]{0,120}(?:Rs\.?|₹|INR)\s*([\d.,]+)\s*(cr(?:ore)?s?|lakhs?|lacs?)?/i
    );
    if (mAmt) {
      const num = parseIndianRupeeAmount(mAmt[1], mAmt[2]);
      if (num && num >= 10000) {
        solvencyRequirement = makeVerifiedField(
          'solvency_requirement',
          'Solvency Certificate Requirement',
          num,
          `${formatIndianCurrencyWithCr(num)} (${cleanWs(mAmt[0])})`,
          pg,
          mAmt[0],
          {
            sourceClause: detectSourceClauseLabel(txt, mAmt.index, pg),
            unitOrCurrency: 'INR',
            provenanceType: 'NORMALIZED',
          }
        );
        break;
      }
    }
    const mRule = txt.match(
      /solvency\s+certificate\.?\s*\((Minimum\s+as\s+per\s+rules\s+of\s+registration[^)]{5,180})\)/i
    );
    if (mRule) {
      solvencyRequirement = makeVerifiedField(
        'solvency_requirement',
        'Solvency Certificate Requirement',
        cleanWs(mRule[1]),
        `Bank Solvency Certificate — ${cleanWs(mRule[1])} (no fixed rupee figure in uploaded document)`,
        pg,
        mRule[0],
        {
          sourceClause: detectSourceClauseLabel(txt, mRule.index, pg),
          provenanceType: 'EXPLICITLY_STATED',
        }
      );
      break;
    }
  }
  if (solvencyRequirement.extractionStatus === 'NOT_FOUND_IN_DOCUMENT') {
    for (const [pg, txt] of pages) {
      const mCredit = txt.match(
        /(?:liquid\s+assets\s+and\/or\s+credit\s+facilities|credit\s+facilities\s+of\s+not\s+less\s+than)[\s\S]{0,120}?([\d.]+)\s*%\s*of\s+(?:the\s+)?(?:Estimated\s+(?:Project\s+|Contract\s+)?(?:Cost|Value)|Contract\s+Value)[^.\n]{0,120}\.?/i
      );
      if (mCredit) {
        const pct = Number(mCredit[1]);
        if (Number.isFinite(pct) && pct > 0 && pct <= 200) {
          const derivedAmt = estValNum ? (estValNum * pct) / 100 : null;
          const disp = derivedAmt
            ? `Liquid Assets / Credit Facilities >= ${pct}% of Estimated Cost (Derived: ${formatIndianCurrencyWithCr(derivedAmt)})`
            : `Liquid Assets / Credit Facilities >= ${pct}% of Estimated Cost`;
          solvencyRequirement = makeVerifiedField(
            'solvency_requirement',
            'Solvency Certificate Requirement',
            derivedAmt ?? `${pct}% of Estimated Cost`,
            disp,
            pg,
            mCredit[0],
            {
              sourceClause: detectSourceClauseLabel(txt, mCredit.index, pg),
              unitOrCurrency: derivedAmt ? 'INR' : '%',
              provenanceType: derivedAmt ? 'DERIVED' : 'EXPLICITLY_STATED',
              rawPrintedText: cleanWs(mCredit[0]),
              normalizedValue: derivedAmt ? disp : null,
              isDerived: Boolean(derivedAmt),
              derivationNote: derivedAmt
                ? `Calculated as ${pct}% of verified Estimated Cost (${formatIndianCurrencyWithCr(estValNum!)}).`
                : null,
            }
          );
          break;
        }
      }
    }
  }

  // 16b. Contractor Registration Class (generic IFB / NIT table row, preserving all OR alternatives)
  let contractorRegistration = makeMissingField('contractor_registration', 'Contractor Registration Class');
  for (const [pg, txt] of pages) {
    const mReg = txt.match(
      /Class\s+of\s+Registration(?:\s*\/\s*Category\s+of\s+contractor(?:\s+if\s+any)?)?\s*[:\-–]?\s*([^\n]{5,240}?)(?=\s+\d+\s+[A-Z]|\s+Eligibility\s+Criteria|\s+Note\s*[:\-–]|\s+Sr\.?\s*No\.?|$)/i
    );
    if (mReg) {
      let val = cleanWs(mReg[1]).replace(/^if\s+(?=[A-Z]{2}\s+Class\b)/i, '').replace(/[,.\s]+$/, '');
      if (val.length >= 4 && !isFormTemplatePlaceholder(val)) {
        contractorRegistration = makeVerifiedField(
          'contractor_registration',
          'Contractor Registration Class',
          val,
          val,
          pg,
          mReg[0],
          {
            sourceClause: detectSourceClauseLabel(txt, mReg.index, pg),
            provenanceType: 'EXPLICITLY_STATED',
          }
        );
        break;
      }
    }
  }

  // ─── C. TIMELINE & CONTRACT INFORMATION ───────────────────────────────────

  let publishOrDownloadPeriod = makeMissingField('publish_download_period', 'Document Download Period');
  let preBidMeeting = makeMissingField('pre_bid_meeting', 'Pre-Bid Meeting');
  let bidSubmissionDeadline = makeMissingField('bid_submission_deadline', 'Bid Submission Deadline');
  let bidOpeningDate = makeMissingField('bid_opening_date', 'Bid Opening Date');

  for (const [pg, txt] of pages) {
    if (publishOrDownloadPeriod.extractionStatus === 'NOT_FOUND_IN_DOCUMENT') {
      const mStart = txt.match(
        /Bid\s+Document\s+Downloading\s+Start\s+Date\s*[:\-–]?\s*([^\n]{3,60}?)(?=\s+\d+\s+(?:Site|Pre|Bid\s+Document)|\s+Bid\s+Document|$)/i
      );
      const mEnd = txt.match(
        /Bid\s+Document\s+Downloading\s+End\s+Date\s*[:\-–]?\s*([^\n]{3,60}?)(?=\s+\d+\s+Last|\s+Last\s+Date|$)/i
      );
      const mIssue =
        !mStart && !mEnd
          ? txt.match(
              /(?:Date\s+of\s+Issue\s+of\s+(?:Bid\s+Document|NIT|IFB)|Issue\s+Date)\s*[:\-–]?\s*(\d{1,2}[\/\-.]\d{1,2}[\/\-.]\d{2,4}(?:\s+(?:at\s+)?[\d:.]+\s*(?:Hrs|IST|AM|PM))?)/i
            ) ||
            txt.match(
              /Time\s+Period\s+for\s+Downloading\s+of\s+(?:Tender|Bid)\s+Document\s*[:\-–]?\s*([^\n]{8,95}?)(?=\s+\d+\s+[A-Z]|$)/i
            )
          : null;
      if (mStart || mEnd) {
        const sVal = mStart ? cleanWs(mStart[1]) : 'Not stated';
        const eVal = mEnd ? cleanWs(mEnd[1]) : 'Not stated';
        const isOnlineRef = /as\s+per\s+online\s+nit/i.test(`${sVal} ${eVal}`);
        const disp = isOnlineRef
          ? 'As per Online NIT (calendar dates not printed in uploaded document)'
          : `Start: ${sVal} | End: ${eVal}`;
        publishOrDownloadPeriod = makeVerifiedField(
          'publish_download_period',
          'Document Download Period',
          disp,
          disp,
          pg,
          [mStart?.[0], mEnd?.[0]].filter(Boolean).join(' ; '),
          {
            sourceClause: detectSourceClauseLabel(txt, mStart?.index ?? mEnd?.index, pg),
            provenanceType: 'EXPLICITLY_STATED',
          }
        );
      } else if (mIssue) {
        const disp = `Issue Date: ${cleanWs(mIssue[1])}`;
        publishOrDownloadPeriod = makeVerifiedField(
          'publish_download_period',
          'Document Download Period',
          disp,
          disp,
          pg,
          mIssue[0],
          {
            sourceClause: detectSourceClauseLabel(txt, mIssue.index, pg),
            provenanceType: 'EXPLICITLY_STATED',
          }
        );
      }
    }

    if (preBidMeeting.extractionStatus === 'NOT_FOUND_IN_DOCUMENT') {
      const mPre =
        txt.match(
          /Pre\s*[- ]?Bid\s+Meeting\s+Date\s+and\s+Time\s+Address\s*[:\-–]?\s*([^\n]{5,240}?)(?=\s+\d+\s+Physical|\s+Physical\s+Submission|$)/i
        ) ||
        txt.match(
          /Pre\s*[- ]?Bid\s+Conference\s*[:\-–]?\s*(\d{1,2}[\/\-.]\d{1,2}[\/\-.]\d{2,4}(?:\s+Time\s*[:\-–]?\s*[\d:.]+\s*(?:Hrs|IST|AM|PM)?)?(?:\s+Venue\s*[:\-–]?\s*[^\n]{5,220}?)?)(?=\s+\d+\.\s+[A-Z]|\s+Last\s+Date|\s+Bid\s+Due|\s+Opening\s+of\b|\s+Submission\s+of\b|$)/i
        ) ||
        txt.match(
          /Date\s*(?:&|and)\s*Venue\s+of\s+Pre\s*[- ]?bid\s+Meeting\s*[:\-–]?\s*([^\n]{5,240}?)(?=\s+\d+\s+[A-Z]|\s+Last\s+Date|\s+Bid\s+Due|$)/i
        ) ||
        txt.match(
          /Pre\s*[- ]?Bid\s+Meeting\s+Date\s*,\s*Time\s*&\s*Place\s*[:\-–]?\s*([^\n]{8,200}?)(?=\s+\d+\s+[A-Z]|$)/i
        ) ||
        txt.match(
          /Pre\s*[- ]?Bid\s+Meeting\s*[:\-–]?\s*([^\n]{3,80}?)(?:\s+Address\s+for\s+pre\s*[- ]?bid\s+meeting\s*[:\-–]?\s*([^\n]{5,200}?))?(?=\s+\d+\s+(?:Bid\s+Document|Physical)|$)/i
        );
      if (mPre) {
        const datePart = cleanWs(mPre[1]);
        const venuePart = mPre[2] ? cleanWs(mPre[2]) : '';
        if (!isFormTemplatePlaceholder(datePart)) {
          const disp = venuePart
            ? /as\s+per\s+online\s+nit/i.test(datePart)
              ? `Date: ${datePart} (not dated in uploaded document) | Venue: ${venuePart}`
              : `Date: ${datePart} | Venue: ${venuePart}`
            : datePart;
          preBidMeeting = makeVerifiedField('pre_bid_meeting', 'Pre-Bid Meeting', disp, disp, pg, mPre[0], {
            sourceClause: detectSourceClauseLabel(txt, mPre.index, pg),
            provenanceType: 'EXPLICITLY_STATED',
          });
        }
      }
    }

    if (bidSubmissionDeadline.extractionStatus === 'NOT_FOUND_IN_DOCUMENT') {
      const mSub =
        txt.match(
          /Last\s+Date\s*&\s*Time\s+for\s+Online\s+(?:Receipt|submission)\s+of\s+Bids\s*[:\-–]?\s*([^\n]{3,80}?)(?=\s+\d+\s+Physical|\s+Pre\s*[- ]?Bid|\s+Physical\s+Submission|$)/i
        ) ||
        txt.match(
          /Bid\s+Due\s+Date\s*(?:\([^)]+\))?\s*[:\-–]?\s*(\d{1,2}[\/\-.]\d{1,2}[\/\-.]\d{2,4}(?:\s+Time\s*[:\-–]?\s*[\d:.]+\s*(?:Hrs|IST|AM|PM)?)?)/i
        ) ||
        txt.match(
          /Date\s+for\s+Uploading\s+of\s+(?:Tender|Bid)\s+Document\s*[:\-–]?\s*([^\n]{8,95}?)(?=\s+\d+\s+[A-Z]|$)/i
        );
      if (mSub) {
        const val = cleanWs(mSub[1]);
        const disp = /as\s+per\s+online\s+nit/i.test(val)
          ? 'As per Online NIT (deadline not printed in uploaded document)'
          : val;
        bidSubmissionDeadline = makeVerifiedField(
          'bid_submission_deadline',
          'Bid Submission Deadline',
          disp,
          disp,
          pg,
          mSub[0],
          {
            sourceClause: detectSourceClauseLabel(txt, mSub.index, pg),
            provenanceType: 'EXPLICITLY_STATED',
          }
        );
      }
    }

    if (bidOpeningDate.extractionStatus === 'NOT_FOUND_IN_DOCUMENT') {
      const mOpen =
        txt.match(
          /Bid\s+Opening\s+Date\s*[:\-–]?\s*([^\n]{3,80}?)(?=\s+\d+\s+Bid\s+Validity|\s+Bid\s+Validity|$)/i
        ) ||
        txt.match(
          /(?:Date\s+of\s+(?:online\s+)?opening\s+of\s+Technical\s+Bids?|Opening\s+of\s+Technical\s+Bids?)\s*(?:On\s+date|Dated)?\s*[:\-–]?\s*(\d{1,2}[\/\-.]\d{1,2}[\/\-.]\d{2,4}(?:\s+(?:at\s+|Time\s*[:\-–]?\s*)?[\d:.]+\s*(?:Hrs|IST|AM|PM)(?:\s+onwards)?)?)/i
        );
      if (mOpen) {
        const val = cleanWs(mOpen[1]);
        const disp = /as\s+per\s+online\s+nit/i.test(val)
          ? 'As per Online NIT (opening date not printed in uploaded document)'
          : val;
        bidOpeningDate = makeVerifiedField('bid_opening_date', 'Bid Opening Date', disp, disp, pg, mOpen[0], {
          sourceClause: detectSourceClauseLabel(txt, mOpen.index, pg),
          provenanceType: 'EXPLICITLY_STATED',
        });
      }
    }
  }

  // 21. Bid Validity Period
  let bidValidityPeriod = makeMissingField('bid_validity_period', 'Bid Validity Period');
  for (const [pg, txt] of pages) {
    const m = txt.match(
      /(?:Bid\s+Validity\s+Period|Validity\s+of\s+Bids?|offer\s+shall\s+be\s+valid\s+for|validity\s+of\s+bid\s+shall\s+be)\s*[:\-–]?\s*(\d+)\s*Days[^.\n]{0,80}/i
    );
    if (m) {
      const days = Number(m[1]);
      bidValidityPeriod = makeVerifiedField(
        'bid_validity_period',
        'Bid Validity Period',
        days,
        `${days} Days from last date of bid submission`,
        pg,
        m[0],
        {
          sourceClause: detectSourceClauseLabel(txt, m.index, pg),
          unitOrCurrency: 'Days',
          provenanceType: 'EXPLICITLY_STATED',
        }
      );
      break;
    }
  }

  // 22. Completion Period & Trial Run (strictly separate from DLP and O&M)
  let completionPeriod = makeMissingField('completion_period', 'Project Completion Period');
  let trialRunPeriod = makeMissingField('trial_run_period', 'Trial-Run Period');
  for (const [pg, txt] of pages) {
    const m =
      txt.match(
        /Period\s+of\s+completion(?:\s+of\s+work)?\s*(?:\(in\s+Months\))?\s*[:\-–]?\s*(\d+)\s*Months(?:\s*\(([^)]*trial\s*run[^)]*)\))?/i
      ) ||
      txt.match(
        /Completion\s+Period\s*[:\-–]\s*(\d+)\s*Months(?:\s*\(([^)]*trial\s*run[^)]*)\))?/i
      ) ||
      txt.match(
        /time\s+for\s+completion\s+of\s+the\s+work\s+is\s*(\d+)\s*Months(?:\s*\(([^)]*trial\s*run[^)]*)\))?/i
      ) ||
      (/Estimated\s+Cost\s+of\s+Work[\s\S]{0,120}Completion\s+Period/i.test(txt)
        ? txt.match(/[”"']\s*[\d.,]+\s+(\d+)\s*Months\s+\d+\s*days/i)
        : null);
    if (m) {
      const months = Number(m[1]);
      const trialPart = m[2] ? cleanWs(m[2]) : '';
      const detectedClause = detectSourceClauseLabel(txt, m.index, pg);
      completionPeriod = makeVerifiedField(
        'completion_period',
        'Project Completion Period',
        months,
        trialPart ? `${months} Months (${trialPart})` : `${months} Months`,
        pg,
        m[0],
        {
          sourceClause: detectedClause,
          unitOrCurrency: 'Months',
          provenanceType: 'EXPLICITLY_STATED',
        }
      );
      const trMatch = trialPart.match(/(\d+)\s*[- ]?months?\s*trial\s*run/i);
      if (trMatch) {
        const trMonths = Number(trMatch[1]);
        trialRunPeriod = makeVerifiedField(
          'trial_run_period',
          'Trial-Run Period',
          trMonths,
          `${trMonths} Months (included within ${months}-month completion period)`,
          pg,
          m[0],
          {
            sourceClause: detectedClause,
            unitOrCurrency: 'Months',
            provenanceType: 'EXPLICITLY_STATED',
          }
        );
      }
      break;
    }
  }

  // 23. Defect Liability Period (strictly separate from completion period & O&M)
  let defectLiabilityPeriod = makeMissingField('defect_liability_period', 'Defect Liability Period');
  for (const [pg, txt] of pages) {
    const m =
      txt.match(/Defects?\s+Liability\s+Period\s+(?:shall\s+be|will\s+be|is)\s+(\d+)\s*(Months?|Years?)([^.]{0,120})\./i) ||
      txt.match(/Defects?\s+Liability\s+Period\s*[:\-–]?\s*(\d+)\s*(Months?|Years?)(?=\s+\d+\s+[A-Z]|\s+Class\s+of\b|\s+Operation|\s*[.,;\n]|$)/i) ||
      txt.match(/(\d+)\s*(Months?|Years?)\s+Defects?\s+Liability\s+Period\b/i);
    if (m) {
      const duration = Number(m[1]);
      const unit = /year/i.test(m[2]) ? 'Years' : 'Months';
      const extra = m[3] ? cleanWs(m[3]) : '';
      const bldgMatch = txt.match(/original\s+building\s+works[^.]{0,160}\./i);
      const disp = bldgMatch
        ? `${duration} ${unit}${extra ? ` ${extra}` : ''} (${cleanWs(bldgMatch[0])})`
        : `${duration} ${unit}${extra ? ` ${extra}` : ''}`;
      defectLiabilityPeriod = makeVerifiedField(
        'defect_liability_period',
        'Defect Liability Period',
        duration,
        disp,
        pg,
        m[0],
        {
          sourceClause: detectSourceClauseLabel(txt, m.index, pg),
          unitOrCurrency: unit,
          provenanceType: 'EXPLICITLY_STATED',
        }
      );
      break;
    }
  }

  // 24. O&M Duration (supports BOTH Years AND Months; strictly separate from completion period & DLP)
  let omDuration = makeMissingField('om_duration', 'O&M Duration');
  for (const [pg, txt] of pages) {
    const m =
      txt.match(/Period\s+of\s+O\s*&\s*M\s*(?:\(in\s+(Years|Months)\))?\s*[:\-–]?\s*(\d+)\s*(Years?|Months?)/i) ||
      txt.match(/Operation\s*(?:&|and)\s*Maintenance\s+Period\s*[:\-–]?\s*(\d+)\s*(Years?|Months?)/i) ||
      txt.match(/(\d+)\s*(Years?|Months?)\s+(?:of\s+)?Comprehensive\s+O\s*&\s*M/i) ||
      txt.match(/Comprehensive\s+Operation\s*&\s*Maintenance\s+for\s+(\d+)\s*(Years?|Months?)/i) ||
      txt.match(/(?:Operation\s*(?:&|and)\s*Maintenance|O\s*&\s*M)[\s\S]{0,160}?\bfor\s+(\d+)\s*(Years?|Months?)\s+period/i);
    if (m) {
      // Handle regexes with 3 capture groups (unitHint, num, unit) vs 2 capture groups (num, unit)
      const numStr = m[3] ? m[2] : m[1];
      const unitRaw = m[3] ? m[3] : m[2];
      const duration = Number(numStr);
      const unit = /month/i.test(String(unitRaw)) ? 'Months' : 'Years';
      if (Number.isFinite(duration) && duration > 0) {
        omDuration = makeVerifiedField(
          'om_duration',
          'O&M Duration',
          duration,
          `${duration} ${unit} (Comprehensive O&M)`,
          pg,
          m[0],
          {
            sourceClause: detectSourceClauseLabel(txt, m.index, pg),
            unitOrCurrency: unit,
            provenanceType: 'EXPLICITLY_STATED',
          }
        );
        break;
      }
    }
  }
  if (omDuration.extractionStatus === 'NOT_FOUND_IN_DOCUMENT') {
    for (const [pg, txt] of pages) {
      const m = txt.match(/(\d+)\s*(Years?|Months?)\s+(?:of\s+)?O\s*&\s*M\b/i);
      if (m) {
        const duration = Number(m[1]);
        const unit = /month/i.test(String(m[2])) ? 'Months' : 'Years';
        if (Number.isFinite(duration) && duration > 0) {
          omDuration = makeVerifiedField(
            'om_duration',
            'O&M Duration',
            duration,
            `${duration} ${unit} (O&M)`,
            pg,
            m[0],
            {
              sourceClause: detectSourceClauseLabel(txt, m.index, pg),
              unitOrCurrency: unit,
              provenanceType: 'EXPLICITLY_STATED',
            }
          );
          break;
        }
      }
    }
  }

  // ─── D. JV POLICY SUMMARY (Tender-only notice; searches raw PDF text before NOT_SPECIFIED) ───
  let jvPolicySummary = makeMissingField('jv_policy_summary', 'Joint Venture Policy');
  const suppliedJvStatus = String(params.jvPolicySummary?.status || '').toUpperCase();
  if (params.jvPolicySummary && suppliedJvStatus && suppliedJvStatus !== 'NOT_SPECIFIED') {
    const jvReason = params.jvPolicySummary.reason || '';
    jvPolicySummary = makeVerifiedField(
      'jv_policy_summary',
      'Joint Venture Policy',
      suppliedJvStatus,
      jvReason ? `${suppliedJvStatus} — ${jvReason}` : suppliedJvStatus,
      params.jvPolicySummary.sourcePage ?? null,
      params.jvPolicySummary.sourceQuote ?? jvReason ?? null,
      { status: params.jvPolicySummary.sourcePage ? 'VERIFIED' : 'EXTRACTED_UNVERIFIED' }
    );
  } else {
    // D4.4.75: Always search complete raw PDF text before assigning NOT_SPECIFIED
    for (const [pg, txt] of pages) {
      const mProhib = txt.match(
        /\bJoint\s+Ventures?\s+(?:(?:are|is)\s+)?(?:not\s+permitted|not\s+allowed|not\s+applicable|prohibited)\b/i
      );
      if (mProhib) {
        const detectedClause = detectSourceClauseLabel(txt, mProhib.index, pg);
        jvPolicySummary = makeVerifiedField(
          'jv_policy_summary',
          'Joint Venture Policy',
          'PROHIBITED',
          `PROHIBITED — ${cleanWs(mProhib[0])} (${detectedClause}, p.${pg})`,
          pg,
          mProhib[0],
          { sourceClause: detectedClause, provenanceType: 'EXPLICITLY_STATED' }
        );
        break;
      }
      const mPerm =
        txt.match(/\bJoint\s+Ventures?\s+(?:are|is)\s+(?:permitted|allowed)\b/i) ||
        txt.match(/\bJoint\s+Venture\s*[:\-–]?\s*(Applicable|Permitted|Allowed)\b/i);
      if (mPerm) {
        const detectedClause = detectSourceClauseLabel(txt, mPerm.index, pg);
        jvPolicySummary = makeVerifiedField(
          'jv_policy_summary',
          'Joint Venture Policy',
          'PERMITTED',
          `PERMITTED — ${cleanWs(mPerm[0])} (${detectedClause}, p.${pg})`,
          pg,
          mPerm[0],
          { sourceClause: detectedClause, provenanceType: 'EXPLICITLY_STATED' }
        );
        break;
      }
    }
    if (jvPolicySummary.extractionStatus === 'NOT_FOUND_IN_DOCUMENT' && params.jvPolicySummary) {
      const jvStatus = params.jvPolicySummary.status || 'NOT_SPECIFIED';
      const jvReason = params.jvPolicySummary.reason || '';
      jvPolicySummary = makeVerifiedField(
        'jv_policy_summary',
        'Joint Venture Policy',
        jvStatus,
        jvReason ? `${jvStatus} — ${jvReason}` : jvStatus,
        params.jvPolicySummary.sourcePage ?? null,
        params.jvPolicySummary.sourceQuote ?? jvReason ?? null,
        { status: 'EXTRACTED_UNVERIFIED' }
      );
    }
  }

  const allFields: TenderMetadataField[] = [
    nameOfWork,
    tenderNoticeNumber,
    departmentOrAuthority,
    circleOrDivision,
    projectName,
    projectLocation,
    projectCategoryFromDocument,
    sourceDocumentFilename,
    estimatedProjectCost,
    minimumBidCapacity,
    bidCapacityFormula,
    bidCapacityVariables,
    annualTurnoverRequirement,
    emdBidSecurity,
    tenderFee,
    securityDepositPbg,
    solvencyRequirement,
    ...(contractorRegistration.extractionStatus !== 'NOT_FOUND_IN_DOCUMENT' ? [contractorRegistration] : []),
    publishOrDownloadPeriod,
    preBidMeeting,
    bidSubmissionDeadline,
    bidOpeningDate,
    bidValidityPeriod,
    completionPeriod,
    trialRunPeriod,
    defectLiabilityPeriod,
    omDuration,
    jvPolicySummary,
  ];

  return {
    nameOfWork,
    tenderNoticeNumber,
    departmentOrAuthority,
    circleOrDivision,
    projectName,
    projectLocation,
    projectCategoryFromDocument,
    sourceDocumentFilename,
    estimatedProjectCost,
    minimumBidCapacity,
    bidCapacityFormula,
    bidCapacityVariables,
    annualTurnoverRequirement,
    emdBidSecurity,
    tenderFee,
    securityDepositPbg,
    solvencyRequirement,
    contractorRegistration,
    publishOrDownloadPeriod,
    preBidMeeting,
    bidSubmissionDeadline,
    bidOpeningDate,
    bidValidityPeriod,
    completionPeriod,
    trialRunPeriod,
    defectLiabilityPeriod,
    omDuration,
    jvPolicySummary,
    allFields,
    completenessSummary: {
      totalFields: allFields.length,
      verifiedCount: allFields.filter((f) => f.verificationStatus === 'VERIFIED').length,
      unverifiedCount: allFields.filter((f) => f.verificationStatus === 'EXTRACTED_UNVERIFIED').length,
      notFoundCount: allFields.filter((f) => f.verificationStatus === 'NOT_FOUND_IN_DOCUMENT').length,
      needsReviewCount: allFields.filter((f) => f.verificationStatus === 'NEEDS_HUMAN_REVIEW').length,
      explicitlyStatedCount: allFields.filter((f) => f.provenanceType === 'EXPLICITLY_STATED').length,
      normalizedCount: allFields.filter((f) => f.provenanceType === 'NORMALIZED').length,
      derivedCount: allFields.filter((f) => f.provenanceType === 'DERIVED').length,
    },
  };
}
