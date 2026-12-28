/**
 * Shared Single-Source-of-Truth View Model for Excel-Style Eligibility Results
 * and Real `.xlsx` Workbook Export.
 *
 * Pure TypeScript (no Node-only imports) so both the React spreadsheet UI
 * (`EligibilityExcelResultView.tsx`) and the server-side ExcelJS workbook
 * generator (`eligibilityExcelExporter.ts`) render identical structured data.
 *
 * Strict invariants:
 * - Never alters eligibility verdicts, statuses, or evaluator calculations.
 * - Never hardcodes tender names, tender numbers, or example workbook data.
 * - Never fabricates missing numbers or converts missing values into 0.
 * - Preserves canonical report order: Financial -> Technical -> Others.
 * - Every criterion appears in exactly one criterion section (zero omissions).
 */

import { DESIRE_ENERGY_MASTER, type CompanyMasterProfile } from './companyMaster';
import type { GenericCompanyEvidenceRef } from './genericTenderEvaluator';
import type {
  CannotCheckReasonCode,
  DeterministicShortfallResult,
  RetrievalCompletenessLedger,
} from './companyEvidenceRetriever';

export type ExcelCriterionStatus = 'PASS' | 'FAIL' | 'CANNOT CHECK' | 'INFO';

export const EXCEL_CRITERIA_COLUMNS = [
  'ID',
  'Criterion',
  'Clause / Page',
  'What the Tender Requires',
  'Required',
  'Company Has',
  'Unit',
  'Margin',
  'Status',
  'How It Was Worked Out',
  'Notes & Caveats',
] as const;

export interface ExcelKeyValueRow {
  label: string;
  value: string;
  highlightStatus?: ExcelCriterionStatus | 'ELIGIBLE' | 'NOT ELIGIBLE' | 'CANNOT DETERMINE' | 'INCOMPLETE';
}

export type DocumentRetrievalStatusKind =
  | 'NO_INVENTORY'
  | 'LISTED_NOT_INDEXED_OR_INSPECTED'
  | 'UNINDEXED_NOT_SEARCHED'
  | 'ALL_INSPECTED'
  | 'EXTRACTION_FAILED'
  | 'PARTIAL_INSPECTION'
  | 'RETRIEVAL_INCOMPLETE';

export interface DocumentRetrievalStatusSummary {
  kind: DocumentRetrievalStatusKind;
  isWarning: boolean;
  message: string;
}

/**
 * Shared deterministic classifier for company document-content retrieval status.
 * Used identically by both the UI Evidence & Audit Drawer and Excel Notes & Caveats.
 * Never infers missing inventory or conflates extraction failures / partial inspection
 * with zero indexed/searched documents.
 */
export function classifyDocumentRetrievalStatus(
  ledger: RetrievalCompletenessLedger
): DocumentRetrievalStatusSummary {
  const inventoried = Number(ledger.relevantDocumentsInventoried || 0);
  const inspected = Number(ledger.documentsActuallyInspected || 0);
  const notIndexed = Number(ledger.documentsNotIndexed || 0);
  const extFailures = Number(ledger.extractionFailures || 0);

  // State 1 — No document inventory
  if (inventoried === 0 && inspected === 0 && notIndexed === 0 && extFailures === 0) {
    return {
      kind: 'NO_INVENTORY',
      isWarning: true,
      message:
        'No company documents are listed in the available document inventory. Document-content coverage cannot be confirmed.',
    };
  }

  // State 5 — Extraction failure (must never be misdescribed as simply "not indexed")
  if (extFailures > 0) {
    const detailParts = [`${inspected} document(s) inspected`];
    if (notIndexed > 0) {
      detailParts.push(`${notIndexed} document(s) not indexed`);
    }
    return {
      kind: 'EXTRACTION_FAILED',
      isWarning: true,
      message: `Document extraction failed for ${extFailures} document(s). Their content could not be fully verified. (${detailParts.join(', ')}).`,
    };
  }

  // State 4 — All documents actually inspected
  if (
    ledger.documentRetrievalComplete &&
    inventoried > 0 &&
    inspected === inventoried &&
    notIndexed === 0 &&
    extFailures === 0
  ) {
    return {
      kind: 'ALL_INSPECTED',
      isWarning: false,
      message: `${inspected} document(s) inspected.`,
    };
  }

  // State 6 — Partial inspection (some inspected, others unindexed)
  if (inspected > 0 && notIndexed > 0) {
    return {
      kind: 'PARTIAL_INSPECTION',
      isWarning: true,
      message: `Document retrieval is incomplete: ${inspected} document(s) inspected and ${notIndexed} document(s) not indexed.`,
    };
  }

  // State 2 & State 3 — Zero documents inspected, unindexed documents present
  if (inspected === 0 && notIndexed > 0) {
    if (inventoried > 0 && notIndexed < inventoried) {
      return {
        kind: 'UNINDEXED_NOT_SEARCHED',
        isWarning: true,
        message: 'Some company documents have not been indexed and their content was not searched.',
      };
    }
    return {
      kind: 'LISTED_NOT_INDEXED_OR_INSPECTED',
      isWarning: true,
      message: 'Company documents are listed, but their content has not been indexed or inspected.',
    };
  }

  // Fallback — incomplete retrieval where ledger counts do not indicate unindexed or failed docs
  return {
    kind: 'RETRIEVAL_INCOMPLETE',
    isWarning: true,
    message: `Document retrieval is incomplete: ${inspected} of ${inventoried} document(s) inspected.`,
  };
}

export interface ExcelCriterionRow {
  id: string;
  criterion: string;
  clausePage: string;
  tenderRequirement: string;
  requiredValue: number | string | null;
  companyHasValue: number | string | null;
  unit: string;
  margin: number | null;
  /** True only when both requiredValue & companyHasValue are finite numbers in matching units */
  hasNumericMarginFormula: boolean;
  status: ExcelCriterionStatus;
  howItWasWorkedOut: string;
  notesAndCaveats: string;
  /** Original requirement_type for audit/filtering */
  requirementType: 'Financial' | 'Technical' | 'Others';
  sourcePage: number | null;
  evidenceRefCount: number;
  /** Phase GA-Infra-15.2 / 15.3 evidence transparency fields (strictly additive & optional) */
  cannotCheckReasonCode?: CannotCheckReasonCode | null;
  shortfall?: DeterministicShortfallResult | null;
  retrievalLedger?: RetrievalCompletenessLedger | null;
  companyEvidenceRefs?: GenericCompanyEvidenceRef[];
}

export interface ExcelCriteriaSection {
  id: 'financial' | 'technical' | 'general_personnel' | 'documents_declarations';
  sectionNumber: number;
  title: string;
  subtitle: string;
  rows: ExcelCriterionRow[];
  counts: {
    total: number;
    pass: number;
    fail: number;
    cannotCheck: number;
    info: number;
  };
}

export interface ExcelJvRuleRow {
  rule: string;
  requirement: string;
  actual: string;
  status: string;
}

export interface ExcelPartnerGapRow {
  id: string;
  criterion: string;
  clausePage: string;
  required: string;
  companyHas: string;
  gapSummary: string;
  notes: string;
}

export interface ExcelDocumentChecklistRow {
  index: number;
  document: string;
  clausePage: string;
  mandatory: string;
  ready: 'Y' | 'N' | 'Check';
  remarks: string;
}

export interface ExcelAuditNoteRow {
  tag: 'UNCLEAR' | 'CONFLICT' | 'COMPLETENESS' | 'AUDIT';
  detail: string;
}

export interface ExcelCompanyFinancialYearRow {
  financialYear: string;
  turnoverCr: number | null;
  escalationFactor: number;
  escalatedTurnoverCr: number | null;
  netWorthCr: number | null;
  source: string;
}

export interface ExcelCompanyProjectRow {
  projectId: string;
  projectName: string;
  client: string;
  roleAndShare: string;
  contractValueCr: number | null;
  desireValueCr: number | null;
  executionValueCr: number | null;
  omValueCr: number | null;
  completionDate: string;
  category: string;
  certificateAndSource: string;
}

export interface ExcelCitedEvidenceRow {
  recordId: string;
  label: string;
  sourceDocument: string;
  sourcePageOrRef: string;
  valueUsed: string;
  verificationStatus: string;
  validUpto: string;
}

export interface EvaluatedCompanyProfileSnapshot {
  companyId: string;
  companyName: string;
  cin?: string | null;
  pan?: string | null;
  gst?: string | null;
  identifiersVerificationStatus?: string;
  financialYears: Array<{
    financialYear: string;
    turnoverCr: number | null;
    turnoverStatus?: string;
    turnoverSource?: string;
    netWorthCr: number | null;
    netWorthStatus?: string;
    netWorthSource?: string;
  }>;
  threeYearAverageTurnoverCr?: number | null;
  threeYearAverageStatus?: string;
  peakTurnoverCr?: number | null;
  peakTurnoverYear?: string | null;
  peakTurnoverStatus?: string;
  latestNetWorthCr?: number | null;
  latestNetWorthYear?: string | null;
  latestNetWorthStatus?: string;
  solvency?: {
    amountCr: number | null;
    bankName?: string | null;
    certificateNo?: string | null;
    issueDate?: string | null;
    validUpto?: string | null;
    verificationStatus?: string;
    sourceDocument?: string;
  } | null;
  projects: Array<{
    projectId: string;
    projectName: string;
    client: string;
    roleAndShare: string;
    contractValueCr: number | null;
    entityValueCr: number | null;
    executionValueCr: number | null;
    omValueCr: number | null;
    completionDate: string;
    category: string;
    certificateAndSource: string;
    verificationStatus?: string;
  }>;
  registrations?: Array<{
    authority: string;
    registrationClass: string;
    registrationCategory: string;
    statusText: string;
    verificationStatus: string;
    sourceDocument: string;
  }>;
}

export interface ExcelCompanyProfileSection {
  companyId: string;
  companyName: string;
  roleLabel: string;
  cin: string;
  pan: string;
  gst: string;
  profileAvailable: boolean;
  availabilityNotice?: string;
  financialYears: ExcelCompanyFinancialYearRow[];
  financialHighlights: ExcelKeyValueRow[];
  projects: ExcelCompanyProjectRow[];
  registrations: ExcelKeyValueRow[];
}

export interface EligibilityExcelViewModel {
  workbookTitle: string;
  filenameSlug: string;
  header: {
    title: string;
    subtitle: string;
    notice: string;
    assessedOn: string;
    overallVerdict: string;
    verdictTone: 'emerald' | 'amber' | 'rose';
    corporateQualification: string;
    proposalReadiness: string;
  };
  tenderOverview: ExcelKeyValueRow[];
  resultSummary: ExcelKeyValueRow[];
  criteriaCounts: {
    total: number;
    pass: number;
    fail: number;
    cannotCheck: number;
    info: number;
  };
  sections: ExcelCriteriaSection[];
  jointVenture: {
    policyStatus: string;
    policySummary: string;
    sourcePage: string;
    rules: ExcelJvRuleRow[];
    partnerGaps: ExcelPartnerGapRow[];
  };
  documentsChecklist: ExcelDocumentChecklistRow[];
  unclearAndAudit: ExcelAuditNoteRow[];
  runInformation: ExcelKeyValueRow[];
  companyDataUsed: {
    companyName: string;
    cin: string;
    pan: string;
    gst: string;
    financialYears: ExcelCompanyFinancialYearRow[];
    financialHighlights: ExcelKeyValueRow[];
    projects: ExcelCompanyProjectRow[];
    citedEvidence: ExcelCitedEvidenceRow[];
    companies?: ExcelCompanyProfileSection[];
  };
}

// ─── SAFE HELPERS ────────────────────────────────────────────────────────────

const EMPTY_SENTINELS = new Set([
  '',
  '-',
  '—',
  'n/a',
  'na',
  'none',
  'null',
  'undefined',
  'nan',
  'not specified',
  'not specified in document',
  'not stated',
  'not stated in document',
  'not provided',
  'not verified',
  'not available',
  'missing',
  'unknown',
]);

function cleanStr(val: unknown, fallback = ''): string {
  if (val === undefined || val === null) return fallback;
  const s = String(val).replace(/\s+/g, ' ').trim();
  if (!s || s.toLowerCase() === 'undefined' || s.toLowerCase() === 'nan') return fallback;
  return s;
}

function isMeaningful(val: unknown): boolean {
  const s = cleanStr(val);
  if (!s) return false;
  return !EMPTY_SENTINELS.has(s.toLowerCase());
}

function normalizeStatus(item: any): ExcelCriterionStatus {
  const raw = cleanStr(
    item?.evaluation_status ?? item?.displayStatus ?? item?.active_status ?? item?.status
  ).toUpperCase();
  if (raw === 'PASS' || raw === 'MATCH' || raw === 'MATCHED' || raw === 'ELIGIBLE') return 'PASS';
  if (raw === 'FAIL' || raw === 'NOT ELIGIBLE' || raw === 'NOT MATCHING' || raw === 'FAILED') return 'FAIL';
  if (raw === 'INFO' || raw === 'INFORMATION' || raw === 'INFORMATIONAL') return 'INFO';
  return 'CANNOT CHECK';
}

function normalizeRequirementType(item: any): 'Financial' | 'Technical' | 'Others' {
  const raw = cleanStr(item?.requirement_type || item?.category || '').toLowerCase();
  if (raw.includes('financial') || raw.includes('finance') || raw.includes('commercial')) return 'Financial';
  if (raw.includes('technical') || raw.includes('physical') || raw.includes('experience')) return 'Technical';
  return 'Others';
}

function round2(n: number): number {
  return Math.round(n * 100) / 100;
}

interface ParsedQuantity {
  numeric: number | null;
  unit: string;
  canonicalUnitGroup: string | null;
  canonicalNumeric: number | null;
}

/**
 * Conservatively parses a single unambiguous numeric value + unit.
 * Never fabricates numbers; returns numeric: null if ambiguous, compound, or missing.
 */
function parseConservativeQuantity(rawValue: unknown, explicitUnit?: string | null): ParsedQuantity {
  if (typeof rawValue === 'number' && Number.isFinite(rawValue)) {
    const unit = cleanStr(explicitUnit);
    const norm = normalizeUnitGroup(unit, rawValue);
    return {
      numeric: round2(rawValue),
      unit: norm.displayUnit,
      canonicalUnitGroup: norm.group,
      canonicalNumeric: norm.canonicalValue,
    };
  }

  const text = cleanStr(rawValue);
  if (!isMeaningful(text)) {
    return { numeric: null, unit: cleanStr(explicitUnit), canonicalUnitGroup: null, canonicalNumeric: null };
  }

  // Reject compound multi-condition strings (e.g. "1 work of 80% or 2 works of 50% or 3 works of 40%")
  const lower = text.toLowerCase();
  if (
    /\bor\b/.test(lower) ||
    /\band\b/.test(lower) ||
    /\bto\b/.test(lower) ||
    /fy\s*20\d{2}/i.test(text) && text.length > 45
  ) {
    return { numeric: null, unit: cleanStr(explicitUnit), canonicalUnitGroup: null, canonicalNumeric: null };
  }

  // Match a single clean numeric quantity with optional currency prefix and unit suffix
  const match = text.match(
    /^(?:>=|<=|>|<|at least|minimum|min\.?|upto|up to|rs\.?|inr|₹)?\s*([+-]?\d{1,3}(?:,\d{2,3})*(?:\.\d+)?|[+-]?\d+(?:\.\d+)?)\s*(crores?|crs?\.?|lakhs?|lacs?|%|percent|years?|yrs?|months?|mld|kl|kld|kw|mw|hp|mm|km|m|nos\.?|units?|works?)?\.?$/i
  );

  if (!match) {
    return { numeric: null, unit: cleanStr(explicitUnit), canonicalUnitGroup: null, canonicalNumeric: null };
  }

  const num = Number(match[1].replace(/,/g, ''));
  if (!Number.isFinite(num)) {
    return { numeric: null, unit: cleanStr(explicitUnit), canonicalUnitGroup: null, canonicalNumeric: null };
  }

  const detectedUnit = cleanStr(match[2] || explicitUnit);
  const hasRupeePrefix = /(?:rs\.?|inr|₹)/i.test(text);
  const unitWithCurrency =
    detectedUnit && /^(?:crores?|crs?\.?|lakhs?|lacs?)$/i.test(detectedUnit)
      ? detectedUnit
      : detectedUnit || (hasRupeePrefix ? 'Rs' : '');

  const norm = normalizeUnitGroup(unitWithCurrency, num);
  return {
    numeric: round2(num),
    unit: norm.displayUnit,
    canonicalUnitGroup: norm.group,
    canonicalNumeric: norm.canonicalValue,
  };
}

function normalizeUnitGroup(
  rawUnit: string,
  value: number
): { displayUnit: string; group: string | null; canonicalValue: number | null } {
  const u = rawUnit.trim().toLowerCase();
  if (!u) return { displayUnit: '', group: null, canonicalValue: null };

  if (/^(?:rs\.?\s*)?(?:crores?|crs?\.?)$/.test(u) || u === 'inr cr' || u === 'rs cr') {
    return { displayUnit: 'Rs Cr', group: 'INR_CR', canonicalValue: round2(value) };
  }
  if (/^(?:rs\.?\s*)?(?:lakhs?|lacs?)$/.test(u) || u === 'inr lakh' || u === 'rs lakh') {
    return { displayUnit: 'Rs Lakh', group: 'INR_CR', canonicalValue: round2(value / 100) };
  }
  if (u === 'rs' || u === 'inr' || u === '₹') {
    return { displayUnit: 'Rs', group: 'INR_RAW', canonicalValue: round2(value) };
  }
  if (u === '%' || u === 'percent' || u === 'percentage') {
    return { displayUnit: '%', group: 'PCT', canonicalValue: round2(value) };
  }
  if (/^(?:years?|yrs?)$/.test(u)) {
    return { displayUnit: 'Years', group: 'YEARS', canonicalValue: round2(value) };
  }
  if (/^months?$/.test(u)) {
    return { displayUnit: 'Months', group: 'MONTHS', canonicalValue: round2(value) };
  }
  if (u === 'mld') return { displayUnit: 'MLD', group: 'MLD', canonicalValue: round2(value) };
  if (u === 'kl' || u === 'kld') return { displayUnit: u.toUpperCase(), group: u.toUpperCase(), canonicalValue: round2(value) };
  if (u === 'kw') return { displayUnit: 'kW', group: 'KW', canonicalValue: round2(value) };
  if (u === 'mw') return { displayUnit: 'MW', group: 'KW', canonicalValue: round2(value * 1000) };
  if (u === 'hp') return { displayUnit: 'HP', group: 'HP', canonicalValue: round2(value) };
  if (u === 'mm') return { displayUnit: 'mm', group: 'MM', canonicalValue: round2(value) };
  if (u === 'km') return { displayUnit: 'km', group: 'KM', canonicalValue: round2(value) };
  if (u === 'm') return { displayUnit: 'm', group: 'M', canonicalValue: round2(value) };
  if (/^(?:nos\.?|units?|works?)$/.test(u)) {
    return { displayUnit: 'Nos', group: 'NOS', canonicalValue: round2(value) };
  }

  return { displayUnit: rawUnit.trim(), group: u.toUpperCase(), canonicalValue: round2(value) };
}

function formatClausePage(item: any): string {
  const clause = cleanStr(item?.clause_no || item?.clause_number);
  const pageNum = typeof item?.source_page === 'number' && item.source_page > 0 ? item.source_page : null;
  const pageRef = cleanStr(item?.page_ref);

  const pageLabel = pageNum
    ? `p.${pageNum}`
    : isMeaningful(pageRef)
      ? pageRef
      : '';

  if (isMeaningful(clause) && pageLabel) {
    if (clause.toLowerCase().includes(pageLabel.toLowerCase())) return clause;
    return `${clause} (${pageLabel})`;
  }
  if (isMeaningful(clause)) return clause;
  if (pageLabel) return pageLabel;
  return 'Not stated';
}

function classifyOthersSubsection(item: any): 'general_personnel' | 'documents_declarations' {
  const audited = cleanStr(item?.audited_category).toUpperCase();
  const group = cleanStr(item?.clause_group).toLowerCase();
  const text = `${cleanStr(item?.clause_title)} ${cleanStr(item?.tender_requirement)} ${cleanStr(item?.parameter_key)}`.toLowerCase();

  // Explicit submission checklist or document/declaration items -> Section 6
  if (
    audited === 'BID_SUBMISSION_CHECKLIST' ||
    group === 'mandatory_submission' ||
    /\b(affidavit|declaration|undertaking|power of attorney|poa|form\s*[-–]?\s*[a-z0-9]|annexure|format|document|certificate to be submitted|bid submission|emd receipt|tender fee receipt|integrity pact|non-blacklisting affidavit|litigation history form|bid capacity form)\b/.test(
      text
    )
  ) {
    return 'documents_declarations';
  }

  // Registration, class, licences, personnel, equipment, litigation/blacklisting, office -> Section 5
  if (
    /\b(registration|class\s*[a-z]|contractor class|licence|license|electrical|iso\s*9|personnel|engineer|staff|manpower|key\s*personnel|equipment|machinery|plant|tool|office|local\s*presence|gst|pan|epf|esic|pf|blacklis|debar|litigation|legal|jv|joint venture|consortium)\b/.test(
      text
    )
  ) {
    return 'general_personnel';
  }

  // Contract terms / INFO items default to Section 6 if they are document/submission obligations, else Section 5
  if (group === 'contract_term' || audited === 'CONTRACT_TERMS') {
    return 'documents_declarations';
  }

  return 'general_personnel';
}

function buildRowFromCriterion(item: any, fallbackIndex: number): ExcelCriterionRow {
  const reqType = normalizeRequirementType(item);
  const status = normalizeStatus(item);
  const id = cleanStr(item?.criterion_id, `CRIT-${String(fallbackIndex + 1).padStart(2, '0')}`);
  const criterion = cleanStr(item?.clause_title || item?.parameter_key || item?.clause_no, `Criterion ${fallbackIndex + 1}`);
  const clausePage = formatClausePage(item);

  const tenderRequirement = cleanStr(
    item?.interpreted_requirement || item?.tender_requirement || item?.required_value,
    'Not stated in extracted clause'
  );

  // Required value: prefer explicit extracted_value + extracted_unit if clean, else required_value
  const rawReqCandidate =
    item?.extracted_value !== undefined && item?.extracted_value !== null && String(item.extracted_value).trim() !== ''
      ? item.extracted_value
      : item?.required_value;
  const parsedReq = parseConservativeQuantity(rawReqCandidate, item?.extracted_unit);

  // Company value: prefer active_val (selected perspective), then desire_value, then extracted_company_values
  const rawCompCandidate = isMeaningful(item?.active_val)
    ? item.active_val
    : isMeaningful(item?.desire_value)
      ? item.desire_value
      : item?.extracted_company_values;
  const parsedComp = parseConservativeQuantity(rawCompCandidate, item?.extracted_unit);

  let requiredValue: number | string | null = null;
  let companyHasValue: number | string | null = null;
  let unit = parsedReq.unit || parsedComp.unit || cleanStr(item?.extracted_unit);
  let margin: number | null = null;
  let hasNumericMarginFormula = false;

  const cannotCheckReasonCode: CannotCheckReasonCode | null =
    item?.cannot_check_reason_code ?? item?.cannotCheckReasonCode ?? null;
  const shortfall: DeterministicShortfallResult | null = item?.shortfall ?? null;
  const retrievalLedger: RetrievalCompletenessLedger | null =
    item?.retrieval_ledger ?? item?.retrievalLedger ?? null;

  if (shortfall && shortfall.isCalculable === true) {
    // GA-Infra-15.3: Phase 15.2 evaluator is the sole authority for verified numerical shortfalls.
    // Use its exact verified values directly without re-parsing or double-converting units.
    requiredValue = shortfall.requiredValue;
    companyHasValue = shortfall.verifiedValue;
    unit = shortfall.unit || unit;
    if (typeof shortfall.excessAmount === 'number' && shortfall.excessAmount > 0) {
      margin = round2(shortfall.excessAmount);
    } else if (typeof shortfall.shortfallAmount === 'number' && shortfall.shortfallAmount > 0) {
      margin = round2(-shortfall.shortfallAmount);
    } else {
      margin = 0;
    }
    hasNumericMarginFormula =
      typeof requiredValue === 'number' &&
      Number.isFinite(requiredValue) &&
      typeof companyHasValue === 'number' &&
      Number.isFinite(companyHasValue);
  } else if (shortfall && shortfall.isCalculable === false) {
    // Strictly suppress numeric margin & Excel formula when shortfall is non-calculable
    if (parsedReq.numeric !== null) {
      requiredValue = parsedReq.numeric;
    } else if (typeof shortfall.requiredValue === 'number' && Number.isFinite(shortfall.requiredValue)) {
      requiredValue = shortfall.requiredValue;
    } else if (isMeaningful(item?.required_value)) {
      requiredValue = cleanStr(item.required_value);
    }
    if (isMeaningful(rawCompCandidate)) {
      companyHasValue = cleanStr(rawCompCandidate);
    }
    margin = null;
    hasNumericMarginFormula = false;
  } else {
    if (parsedReq.numeric !== null) {
      requiredValue = parsedReq.numeric;
    } else if (isMeaningful(item?.required_value)) {
      requiredValue = cleanStr(item.required_value);
    }

    if (parsedComp.numeric !== null) {
      companyHasValue = parsedComp.numeric;
    } else if (isMeaningful(rawCompCandidate)) {
      companyHasValue = cleanStr(rawCompCandidate);
    }

    // Compute numeric margin ONLY when both values are finite numbers in compatible units
    if (parsedReq.numeric !== null && parsedComp.numeric !== null) {
      if (
        parsedReq.canonicalUnitGroup &&
        parsedComp.canonicalUnitGroup &&
        parsedReq.canonicalUnitGroup === parsedComp.canonicalUnitGroup
      ) {
        if (parsedReq.unit === parsedComp.unit) {
          margin = round2(parsedComp.numeric - parsedReq.numeric);
          hasNumericMarginFormula = true;
          unit = parsedReq.unit;
        } else if (parsedReq.canonicalUnitGroup === 'INR_CR' && parsedReq.canonicalNumeric !== null && parsedComp.canonicalNumeric !== null) {
          // Normalize both to Rs Cr so Excel formula =F{r}-E{r} is exact
          requiredValue = parsedReq.canonicalNumeric;
          companyHasValue = parsedComp.canonicalNumeric;
          unit = 'Rs Cr';
          margin = round2(parsedComp.canonicalNumeric - parsedReq.canonicalNumeric);
          hasNumericMarginFormula = true;
        }
      } else if (!parsedReq.unit && !parsedComp.unit) {
        margin = round2(parsedComp.numeric - parsedReq.numeric);
        hasNumericMarginFormula = true;
      }
    }
  }

  // How it was worked out: combine calculation + explanation + AI verification reasoning
  const workParts: string[] = [];
  if (isMeaningful(item?.comparison_or_calculation_performed)) {
    workParts.push(cleanStr(item.comparison_or_calculation_performed));
  }
  if (isMeaningful(item?.explanation)) {
    const exp = cleanStr(item.explanation);
    if (!workParts.some((p) => p.includes(exp))) workParts.push(exp);
  }
  if (isMeaningful(item?.ai_verification_reasoning)) {
    const ai = cleanStr(item.ai_verification_reasoning);
    if (!workParts.some((p) => p.includes(ai))) workParts.push(ai);
  }
  const howItWasWorkedOut =
    workParts.length > 0
      ? workParts.join(' | ')
      : status === 'INFO'
        ? 'Informational / contract requirement captured from tender.'
        : 'Evaluated against verified company master records.';

  // Notes & caveats: include typed CANNOT_CHECK reason code, shortfall status, retrieval coverage, and evidence citations
  const noteParts: string[] = [];
  if (status === 'CANNOT CHECK' && cannotCheckReasonCode) {
    const gapText = isMeaningful(item?.gap_notes) ? cleanStr(item.gap_notes) : '';
    if (gapText && !gapText.includes(`[${cannotCheckReasonCode}]`)) {
      noteParts.push(`[${cannotCheckReasonCode}] ${gapText}`);
    } else if (gapText) {
      noteParts.push(gapText);
    } else {
      noteParts.push(`[${cannotCheckReasonCode}]`);
    }
  } else if (isMeaningful(item?.gap_notes)) {
    noteParts.push(cleanStr(item.gap_notes));
  }
  if (shortfall && shortfall.isCalculable === false && shortfall.nonCalculableReason) {
    noteParts.push(`Shortfall: Not calculable (${shortfall.nonCalculableReason})`);
  }
  if (isMeaningful(item?.missing_evidence)) {
    const miss = cleanStr(item.missing_evidence);
    if (!noteParts.some((p) => p.includes(miss))) {
      noteParts.push(`Missing evidence: ${miss}`);
    }
  }
  if (isMeaningful(item?.rule_constraint_applied)) {
    noteParts.push(`Rule: ${cleanStr(item.rule_constraint_applied)}`);
  }
  if (retrievalLedger) {
    const docSummary = classifyDocumentRetrievalStatus(retrievalLedger);
    noteParts.push(
      `Retrieval: ${retrievalLedger.verifiedRecordsFound} verified / ${retrievalLedger.relevantRecordsFound} structured record(s)${
        retrievalLedger.conflictingRecordsFound > 0 ? `, ${retrievalLedger.conflictingRecordsFound} conflict(s)` : ''
      }; ${docSummary.message}`
    );
  }
  const refs: GenericCompanyEvidenceRef[] = Array.isArray(item?.company_evidence_refs) ? item.company_evidence_refs : [];
  if (refs.length > 0) {
    const refLabels = refs
      .map((r: any) => `${cleanStr(r?.label || r?.recordId)} (${cleanStr(r?.sourceDocument)}${r?.sourcePageOrRef ? `, ${r.sourcePageOrRef}` : ''})`)
      .filter(Boolean);
    if (refLabels.length > 0) {
      noteParts.push(`Evidence: ${refLabels.join('; ')}`);
    }
  }
  const notesAndCaveats = noteParts.join(' | ');

  return {
    id,
    criterion,
    clausePage,
    tenderRequirement,
    requiredValue,
    companyHasValue,
    unit,
    margin,
    hasNumericMarginFormula,
    status,
    howItWasWorkedOut,
    notesAndCaveats,
    requirementType: reqType,
    sourcePage: typeof item?.source_page === 'number' ? item.source_page : null,
    evidenceRefCount: refs.length,
    cannotCheckReasonCode,
    shortfall,
    retrievalLedger,
    companyEvidenceRefs: refs,
  };
}

function summarizeCounts(rows: ExcelCriterionRow[]) {
  return {
    total: rows.length,
    pass: rows.filter((r) => r.status === 'PASS').length,
    fail: rows.filter((r) => r.status === 'FAIL').length,
    cannotCheck: rows.filter((r) => r.status === 'CANNOT CHECK').length,
    info: rows.filter((r) => r.status === 'INFO').length,
  };
}

function sanitizeFilenameSlug(raw: string): string {
  const cleaned = raw
    .replace(/\.pdf$/i, '')
    .replace(/[^a-zA-Z0-9_-]+/g, '_')
    .replace(/^_+|_+$/g, '')
    .slice(0, 64);
  return cleaned || 'Tender';
}

// ─── MAIN VIEW-MODEL BUILDER ─────────────────────────────────────────────────

export interface BuildExcelViewModelOptions {
  companyProfile?: CompanyMasterProfile;
  assessedDateIso?: string;
}

export function buildEligibilityExcelViewModel(
  report: any,
  perspective?: any,
  options?: BuildExcelViewModelOptions
): EligibilityExcelViewModel {
  const company = options?.companyProfile || DESIRE_ENERGY_MASTER;
  const assessedDate = options?.assessedDateIso
    ? options.assessedDateIso.slice(0, 10)
    : new Date().toISOString().slice(0, 10);

  const tenderTitle = cleanStr(report?.tender_title || report?.filename, 'Tender Eligibility Assessment');
  const filename = cleanStr(report?.filename, tenderTitle);
  const tenderRef = cleanStr(report?.tender_reference || report?.tender_id, 'Not stated');

  // Collect ALL criteria without losing any item from orderedCriteria or clauses_breakdown
  const rawOrdered: any[] = Array.isArray(perspective?.orderedCriteria) && perspective.orderedCriteria.length > 0
    ? perspective.orderedCriteria
    : Array.isArray(report?.clauses_breakdown)
      ? report.clauses_breakdown
      : [];

  // Deduplicate only by exact criterion_id if both orderedCriteria and submissionClauses overlap
  const seenIds = new Set<string>();
  const allCriteriaRaw: any[] = [];
  const pushUnique = (list: any[]) => {
    for (const item of list) {
      if (!item) continue;
      const key = cleanStr(item.criterion_id || `${item.clause_no}::${item.clause_title}`);
      if (key && seenIds.has(key)) continue;
      if (key) seenIds.add(key);
      allCriteriaRaw.push(item);
    }
  };

  pushUnique(rawOrdered);
  if (Array.isArray(perspective?.submissionClauses)) pushUnique(perspective.submissionClauses);
  if (Array.isArray(perspective?.contractClauses)) pushUnique(perspective.contractClauses);

  // Partition into the 4 workbook criterion sections (Financial -> Technical -> Others [Sec 5 & Sec 6])
  const financialRows: ExcelCriterionRow[] = [];
  const technicalRows: ExcelCriterionRow[] = [];
  const generalRows: ExcelCriterionRow[] = [];
  const documentsRows: ExcelCriterionRow[] = [];

  allCriteriaRaw.forEach((item, idx) => {
    const row = buildRowFromCriterion(item, idx);
    if (row.requirementType === 'Financial') {
      financialRows.push(row);
    } else if (row.requirementType === 'Technical') {
      technicalRows.push(row);
    } else {
      const sub = classifyOthersSubsection(item);
      if (sub === 'documents_declarations') {
        documentsRows.push(row);
      } else {
        generalRows.push(row);
      }
    }
  });

  const sections: ExcelCriteriaSection[] = [
    {
      id: 'financial',
      sectionNumber: 3,
      title: '3. Financial criteria',
      subtitle: 'Turnover, net worth, solvency, bid capacity, liquidity, and commercial financial thresholds.',
      rows: financialRows,
      counts: summarizeCounts(financialRows),
    },
    {
      id: 'technical',
      sectionNumber: 4,
      title: '4. Technical / physical criteria',
      subtitle: 'Similar work experience, physical quantities, project execution, and O&M track record.',
      rows: technicalRows,
      counts: summarizeCounts(technicalRows),
    },
    {
      id: 'general_personnel',
      sectionNumber: 5,
      title: '5. General, registration & personnel',
      subtitle: 'Contractor class, registrations, licences, manpower, machinery, and legal standing.',
      rows: generalRows,
      counts: summarizeCounts(generalRows),
    },
    {
      id: 'documents_declarations',
      sectionNumber: 6,
      title: '6. Documents & declarations (disqualification checks)',
      subtitle: 'Mandatory affidavits, forms, annexures, bid submission items, and contract terms.',
      rows: documentsRows,
      counts: summarizeCounts(documentsRows),
    },
  ];

  const allRows = [...financialRows, ...technicalRows, ...generalRows, ...documentsRows];
  const totalCounts = summarizeCounts(allRows);

  // Verdict & tone (never overwritten — strictly mirrors existing evaluator/banner)
  const overallVerdict = cleanStr(
    perspective?.bannerPresentation?.canonicalOverallVerdict ||
      report?.overall_verdict ||
      perspective?.overallVerdict ||
      report?.verdict,
    'CANNOT DETERMINE'
  );
  const verdictTone: 'emerald' | 'amber' | 'rose' =
    perspective?.bannerPresentation?.verdictTone ||
    (overallVerdict.toUpperCase().includes('ELIGIBLE') && !overallVerdict.toUpperCase().includes('NOT')
      ? 'emerald'
      : overallVerdict.toUpperCase().includes('NOT ELIGIBLE') || overallVerdict.toUpperCase().includes('FAIL')
        ? 'rose'
        : 'amber');
  const corporateQualification = cleanStr(
    perspective?.bannerPresentation?.corporateQualificationLabel ||
      report?.corporate_qualification_status ||
      perspective?.corporateQualificationStatus,
    'CANNOT CHECK'
  );
  const proposalReadiness = cleanStr(
    perspective?.bannerPresentation?.proposalReadinessLabel ||
      report?.proposal_readiness_status ||
      perspective?.proposalReadinessStatus,
    'INCOMPLETE'
  );

  // Header commercial details (Section 1)
  const hd = perspective?.headerDetails || {};
  const hs = report?.header_summary || {};
  const jvEval = report?.jv_evaluation;
  const jvPolicyStatus = cleanStr(perspective?.jvResolution?.policyStatus || jvEval?.policyStatus, 'NOT_SPECIFIED');
  const isStandalonePerspective =
    perspective?.activePerspectiveKey === 'desire' || perspective?.activePerspectiveKey === 'jv';
  const jvPolicySummary = cleanStr(
    perspective?.jvResolution?.policyNotice || (isStandalonePerspective ? '' : jvEval?.reason),
    isStandalonePerspective
      ? `Standalone evaluation — ${cleanStr(perspective?.entityName, 'Single Bidder')}. Tender JV policy: ${jvPolicyStatus}. No consortium active in this perspective.`
      : 'Joint venture policy not explicitly stated in extracted clauses.'
  );

  const completionStr = cleanStr(hd.completionPeriod || hs.completion_period, 'Not found in uploaded tender');
  const omStr = cleanStr(hd.omPeriod || hs.om_period, 'Not found in uploaded tender');

  const resolvedNameOfWork = cleanStr(
    hd.nameOfWork || hs.name_of_work || (tenderTitle && !/\.pdf$/i.test(tenderTitle) ? tenderTitle : ''),
    tenderTitle || 'Not found in uploaded tender'
  );
  const resolvedTenderRef = cleanStr(
    hd.tenderReference || hs.tender_reference || (tenderRef && !/^not specified in document$/i.test(tenderRef) ? tenderRef : ''),
    'Not found in uploaded tender'
  );
  const resolvedProjectCategory = cleanStr(
    hd.projectCategoryFromDocument || hs.project_category_from_document,
    'Not found in uploaded tender'
  );

  const requestedLeadId = cleanStr(
    report?.lead_company_id ||
      report?.perspectives?.lead_company_id ||
      report?.company_profiles?.lead?.companyId,
    'comp-desire-01'
  );
  const requestedLeadName = cleanStr(
    report?.lead_company_name ||
      report?.perspectives?.lead_company_name ||
      report?.company_profiles?.lead?.companyName,
    requestedLeadId === 'comp-desire-01' ? 'Desire Energy' : requestedLeadId
  );
  const perspectiveLabel = cleanStr(
    perspective?.perspectiveLabel || perspective?.badge || perspective?.entityName,
    `Option 1 — ${requestedLeadId === 'comp-desire-01' ? 'Desire Energy' : requestedLeadName} Alone`
  );
  const tenderOverview: ExcelKeyValueRow[] = [
    { label: 'Evaluation perspective', value: perspectiveLabel },
    { label: 'Name of work', value: resolvedNameOfWork },
    { label: 'Tender ref. / ID', value: resolvedTenderRef },
    ...(hd.department ? [{ label: 'Department / Employer', value: cleanStr(hd.department) }] : []),
    ...(hd.circleOrDivision ? [{ label: 'Circle / Division', value: cleanStr(hd.circleOrDivision) }] : []),
    ...(hd.projectName ? [{ label: 'Project name', value: cleanStr(hd.projectName) }] : []),
    ...(hd.projectLocation ? [{ label: 'Project location', value: cleanStr(hd.projectLocation) }] : []),
    { label: 'Source file', value: filename },
    { label: 'Project category', value: resolvedProjectCategory },
    { label: 'Estimated cost / Tender value', value: cleanStr(hd.tenderValue || hs.tender_value, 'Not found in uploaded tender') },
    ...(hd.minimumRequiredBidCapacity || hd.bidCapacityFormula
      ? [
          { label: 'Minimum required bid capacity', value: cleanStr(hd.minimumRequiredBidCapacity, 'Not found in uploaded tender') },
          { label: 'Bid capacity formula', value: cleanStr(hd.bidCapacityFormula, 'Not found in uploaded tender') },
          ...(hd.bidCapacityVariables
            ? [{ label: 'Bid capacity variables (A, N, B)', value: cleanStr(hd.bidCapacityVariables) }]
            : []),
          {
            label: 'Actual bidder available bid capacity',
            value: cleanStr(hd.actualBidderBidCapacity, 'Cannot check — pending verified ongoing commitments (B)'),
          },
        ]
      : []),
    { label: 'EMD / Bid security', value: cleanStr(hd.emd || hs.emd, 'Not found in uploaded tender') },
    { label: 'Tender fee', value: cleanStr(hd.fee || hs.tender_fee, 'Not found in uploaded tender') },
    { label: 'Security deposit / PBG', value: cleanStr(hd.pbg || hs.pbg, 'Not found in uploaded tender') },
    { label: 'Solvency required', value: cleanStr(hd.solvencyRequired || hs.solvency_required, 'Not found in uploaded tender') },
    ...(hd.contractorRegistration || hs.contractor_registration
      ? [{ label: 'Contractor registration', value: cleanStr(hd.contractorRegistration || hs.contractor_registration) }]
      : []),
    { label: 'Completion period', value: completionStr },
    ...(hd.trialRunPeriod ? [{ label: 'Trial-run period', value: cleanStr(hd.trialRunPeriod) }] : []),
    { label: 'O&M duration', value: omStr },
    { label: 'Defect liability period', value: cleanStr(hd.defectLiability || hs.defect_liability, 'Not found in uploaded tender') },
    ...(hd.bidValidityPeriod ? [{ label: 'Bid validity period', value: cleanStr(hd.bidValidityPeriod) }] : []),
    {
      label: 'Pre-bid / Publish & due date',
      value: `Pre-bid: ${cleanStr(hd.preBidDate, 'Not found in uploaded tender')} | Download/Due: ${cleanStr(hd.bidSubmissionDeadline || hd.publishDate, 'Not found in uploaded tender')}`,
    },
    { label: 'Joint venture policy', value: isStandalonePerspective ? jvPolicySummary : `${jvPolicyStatus} — ${jvPolicySummary}` },
  ];

  // Section 2: Result summary
  const failedRows = allRows.filter((r) => r.status === 'FAIL');
  const cannotCheckRows = allRows.filter((r) => r.status === 'CANNOT CHECK');

  const notMetSummary =
    failedRows.length > 0
      ? failedRows.map((r) => `${r.id} (${r.criterion})`).join('; ')
      : 'None — no criteria failed.';

  const cannotCheckSummary =
    cannotCheckRows.length > 0
      ? `${cannotCheckRows.length} item(s) require verification or missing company/tender evidence: ${cannotCheckRows
          .slice(0, 8)
          .map((r) => `${r.id} (${r.criterion})`)
          .join('; ')}${cannotCheckRows.length > 8 ? ` (+${cannotCheckRows.length - 8} more)` : ''}`
      : 'None — all applicable criteria were checked.';

  const verdictHighlight: ExcelKeyValueRow['highlightStatus'] =
    verdictTone === 'emerald'
      ? 'ELIGIBLE'
      : verdictTone === 'rose'
        ? 'NOT ELIGIBLE'
        : overallVerdict.toUpperCase().includes('INCOMPLETE')
          ? 'INCOMPLETE'
          : 'CANNOT DETERMINE';

  const resultSummary: ExcelKeyValueRow[] = [
    { label: 'Overall verdict', value: overallVerdict, highlightStatus: verdictHighlight },
    {
      label: 'Corporate qualification',
      value: corporateQualification,
      highlightStatus:
        corporateQualification === 'PASS'
          ? 'PASS'
          : corporateQualification === 'FAIL'
            ? 'FAIL'
            : 'CANNOT CHECK',
    },
    {
      label: 'Proposal readiness',
      value: proposalReadiness,
      highlightStatus: proposalReadiness === 'READY' ? 'PASS' : 'CANNOT CHECK',
    },
    {
      label: 'Criteria count',
      value: `${totalCounts.pass} PASS · ${totalCounts.fail} FAIL · ${totalCounts.cannotCheck} CANNOT CHECK${totalCounts.info > 0 ? ` · ${totalCounts.info} INFO` : ''} (Total: ${totalCounts.total})`,
    },
    {
      label: 'Category breakdown',
      value: `Financial: ${sections[0].counts.total} (${sections[0].counts.pass}P/${sections[0].counts.fail}F/${sections[0].counts.cannotCheck}C) | Technical: ${sections[1].counts.total} (${sections[1].counts.pass}P/${sections[1].counts.fail}F/${sections[1].counts.cannotCheck}C) | General & Personnel: ${sections[2].counts.total} | Docs & Declarations: ${sections[3].counts.total}`,
    },
    { label: 'Not met (FAIL items)', value: notMetSummary },
    { label: 'Items to verify (CANNOT CHECK)', value: cannotCheckSummary },
    { label: 'Recommendation', value: cleanStr(perspective?.recommendation || report?.recommendation, 'Review criteria details before bidding.') },
  ];

  // Section 7: Joint Venture (perspective-aware — never leak Combined consortium into Option 1 / Option 2)
  const jvRules: ExcelJvRuleRow[] = [];
  const rawJvRulesAudit =
    Array.isArray(perspective?.jvRulesAudit) && perspective.jvRulesAudit.length > 0
      ? perspective.jvRulesAudit
      : !isStandalonePerspective && Array.isArray(report?.jv_rules_audit) && report.jv_rules_audit.length > 0
        ? report.jv_rules_audit
        : null;
  if (rawJvRulesAudit) {
    for (const r of rawJvRulesAudit) {
      jvRules.push({
        rule: cleanStr(r?.rule, 'JV Rule'),
        requirement: cleanStr(r?.requirement, 'Not stated'),
        actual: cleanStr(r?.actual, 'Not stated'),
        status: cleanStr(r?.status, 'INFO'),
      });
    }
  } else {
    jvRules.push({
      rule: 'JV Policy in Tender',
      requirement: jvPolicyStatus,
      actual: jvPolicySummary,
      status: jvPolicyStatus === 'PROHIBITED' ? 'FAIL' : jvPolicyStatus === 'PERMITTED' ? 'PASS' : 'CANNOT CHECK',
    });
    if (jvEval?.sourceQuote) {
      jvRules.push({
        rule: 'Source Clause Quote',
        requirement: jvEval.sourcePage ? `Page ${jvEval.sourcePage}` : 'Document Source',
        actual: cleanStr(jvEval.sourceQuote),
        status: 'INFO',
      });
    }
  }

  const partnerGaps: ExcelPartnerGapRow[] = failedRows.map((r) => ({
    id: r.id,
    criterion: r.criterion,
    clausePage: r.clausePage,
    required:
      r.requiredValue !== null
        ? `${r.requiredValue}${r.unit ? ` ${r.unit}` : ''}`
        : r.tenderRequirement.slice(0, 120),
    companyHas:
      r.companyHasValue !== null
        ? `${r.companyHasValue}${r.unit ? ` ${r.unit}` : ''}`
        : 'Not met / missing',
    gapSummary:
      r.margin !== null
        ? `Deficit: ${r.margin}${r.unit ? ` ${r.unit}` : ''}`
        : cleanStr(r.notesAndCaveats || r.howItWasWorkedOut, 'Partner must cover this gap'),
    notes: r.notesAndCaveats || r.howItWasWorkedOut,
  }));

  // Section 8: Documents required checklist
  const docChecklist: ExcelDocumentChecklistRow[] = [];
  const seenDocs = new Set<string>();
  const addDocRow = (docName: string, clausePage: string, mandatory: string, status: ExcelCriterionStatus, remarks: string) => {
    const cleanDoc = cleanStr(docName);
    if (!isMeaningful(cleanDoc)) return;
    const key = cleanDoc.toLowerCase();
    if (seenDocs.has(key)) return;
    seenDocs.add(key);
    docChecklist.push({
      index: docChecklist.length + 1,
      document: cleanDoc,
      clausePage,
      mandatory,
      ready: status === 'PASS' ? 'Y' : status === 'FAIL' ? 'N' : 'Check',
      remarks: cleanStr(remarks, status === 'PASS' ? 'Available in verified records' : 'Verify before submission'),
    });
  };

  for (const item of allCriteriaRaw) {
    const status = normalizeStatus(item);
    const clausePage = formatClausePage(item);
    const group = cleanStr(item?.clause_group).toLowerCase();
    const audited = cleanStr(item?.audited_category).toUpperCase();
    const mandatory = cleanStr(item?.materiality || (group === 'mandatory_submission' ? 'Mandatory' : 'As applicable'));

    if (isMeaningful(item?.required_doc)) {
      addDocRow(item.required_doc, clausePage, mandatory, status, item?.gap_notes || item?.explanation);
    } else if (group === 'mandatory_submission' || audited === 'BID_SUBMISSION_CHECKLIST') {
      addDocRow(
        item?.clause_title || item?.tender_requirement,
        clausePage,
        'Mandatory',
        status,
        item?.gap_notes || item?.explanation
      );
    }
  }

  // Section 9: Unclear clauses & audit
  const unclearAndAudit: ExcelAuditNoteRow[] = [];
  const ca = report?.completeness_audit;
  if (ca) {
    if (!ca.isComplete || !ca.canProduceDefinitiveVerdict) {
      unclearAndAudit.push({
        tag: 'COMPLETENESS',
        detail: cleanStr(
          ca.verdictOverrideReason,
          'Extraction coverage is incomplete; definitive eligibility verdict is gated until all pages are processed.'
        ),
      });
    }
    if (Array.isArray(ca.missingPages) && ca.missingPages.length > 0) {
      unclearAndAudit.push({
        tag: 'COMPLETENESS',
        detail: `Missing / unprocessed pages (${ca.missingPages.length}): ${ca.missingPages.join(', ')}`,
      });
    }
    if (Array.isArray(ca.unreadablePages) && ca.unreadablePages.length > 0) {
      unclearAndAudit.push({
        tag: 'COMPLETENESS',
        detail: `Unreadable / scanned pages requiring review (${ca.unreadablePages.length}): ${ca.unreadablePages.join(', ')}`,
      });
    }
  }

  const cr = report?.conflict_report;
  if (cr?.hasUnresolvedConflicts) {
    unclearAndAudit.push({
      tag: 'CONFLICT',
      detail: `${cr.unresolvedCount || 1} unresolved clause conflict(s) detected (corrigendum overrides applied: ${cr.corrigendumOverrideCount || 0}).`,
    });
  }

  const ec = report?.extraction_completeness || null;
  if (ec && ec.is_partial_extraction) {
    const failedNums = Array.isArray(ec.failed_page_numbers) ? ec.failed_page_numbers : [];
    unclearAndAudit.push({
      tag: 'COMPLETENESS',
      detail:
        `PARTIAL EXTRACTION — Completed with errors: ${ec.successfully_processed_pages}/${ec.total_pages} pages (${ec.extraction_completion_percent}%). ` +
        `Permanently unreadable page(s): [${failedNums.join(', ')}]. ` +
        `${cleanStr(ec.impact_summary, 'Manual verification required for unreadable pages.')}`,
    });
  }

  const auditWarnings: string[] = Array.isArray(perspective?.auditWarnings)
    ? perspective.auditWarnings
    : Array.isArray(report?.audit_warnings)
      ? report.audit_warnings
      : [];
  for (const w of auditWarnings) {
    if (isMeaningful(w)) {
      unclearAndAudit.push({ tag: 'AUDIT', detail: cleanStr(w) });
    }
  }

  // Also capture CANNOT CHECK items with explicit missing evidence as UNCLEAR entries
  for (const item of allCriteriaRaw) {
    if (normalizeStatus(item) === 'CANNOT CHECK' && isMeaningful(item?.missing_evidence)) {
      unclearAndAudit.push({
        tag: 'UNCLEAR',
        detail: `${cleanStr(item.criterion_id || item.clause_no)} (${formatClausePage(item)}): ${cleanStr(item.missing_evidence)}`,
      });
    }
  }

  // D4.4.70: Surface any tender metadata fields flagged NEEDS_HUMAN_REVIEW (e.g. ambiguous EMD punctuation or missing Vol-1B PBG %)
  const tmAllFields: any[] = Array.isArray(report?.tender_metadata?.allFields)
    ? report.tender_metadata.allFields
    : [];
  for (const mf of tmAllFields) {
    if (mf?.provenanceType === 'NEEDS_HUMAN_REVIEW' || mf?.verificationStatus === 'NEEDS_HUMAN_REVIEW') {
      const pageRef = mf?.sourcePage ? ` (p.${mf.sourcePage})` : '';
      const detailText = cleanStr(
        mf?.discrepancyNote || mf?.externalReferenceNote || mf?.derivationNote || mf?.displayValue
      );
      if (detailText) {
        unclearAndAudit.push({
          tag: 'AUDIT',
          detail: `[METADATA REVIEW] ${cleanStr(mf.label, mf.fieldKey)}${pageRef}: ${detailText}`,
        });
      }
    }
  }

  if (unclearAndAudit.length === 0) {
    unclearAndAudit.push({
      tag: 'AUDIT',
      detail: 'No unresolved extraction warnings, missing pages, or clause conflicts recorded for this run.',
    });
  }

  // Section 10: Run information
  const telemetry = report?.stage_telemetry || {};
  const modelsUsed = Array.from(
    new Set(
      allCriteriaRaw
        .map((c) => cleanStr(c?.verification_model_used))
        .filter(Boolean)
    )
  );

  // Sheet 2: Perspective-aware Company Data Used (Phase D4.4.67)
  const buildSectionFromMaster = (
    master: CompanyMasterProfile,
    roleLabel: string
  ): ExcelCompanyProfileSection => {
    const allYears = Array.from(
      new Set([
        ...Object.keys(master.year_wise_turnover || {}),
        ...Object.keys(master.year_wise_net_worth || {}),
      ])
    ).sort();

    const financialYears: ExcelCompanyFinancialYearRow[] = allYears.map((fy) => {
      const t = master.year_wise_turnover?.[fy];
      const nw = master.year_wise_net_worth?.[fy];
      const turnoverCr = typeof t === 'number' && Number.isFinite(t) ? round2(t) : null;
      const netWorthCr = typeof nw === 'number' && Number.isFinite(nw) ? round2(nw) : null;
      const escalationFactor = 1.0;
      return {
        financialYear: fy,
        turnoverCr,
        escalationFactor,
        escalatedTurnoverCr: turnoverCr !== null ? round2(turnoverCr * escalationFactor) : null,
        netWorthCr,
        source:
          turnoverCr !== null && netWorthCr !== null
            ? 'Audited Form-7 & Balance Sheet (Verified Master)'
            : turnoverCr !== null
              ? 'Form-7 Turnover Verified; Net Worth Pending Signed Audit'
              : 'Balance Sheet Verified',
      };
    });

    const financialHighlights: ExcelKeyValueRow[] = [
      { label: 'Audited 3-year average turnover', value: `${master.three_year_average_turnover.toFixed(2)} Rs Cr` },
      { label: 'Peak annual turnover', value: `${master.peak_turnover_cr.toFixed(2)} Rs Cr (${master.peak_turnover_year})` },
      { label: 'Latest verified net worth', value: `${master.latest_net_worth_cr.toFixed(2)} Rs Cr (${master.latest_net_worth_year})` },
      {
        label: 'Bank solvency certificate',
        value: `${master.solvency_certificate.amount_cr.toFixed(2)} Rs Cr — ${master.solvency_certificate.bank_name} (Ref: ${master.solvency_certificate.certificate_no}, dated ${master.solvency_certificate.issue_date}, ${master.solvency_certificate.validity})`,
      },
    ];

    const projects: ExcelCompanyProjectRow[] = (master.project_register || []).map((p) => ({
      projectId: p.project_id,
      projectName: p.project_name,
      client: p.client,
      roleAndShare: p.jv_partner ? `JV (${p.desire_share_pct}% with ${p.jv_partner})` : `Sole (${p.desire_share_pct}%)`,
      contractValueCr: Number.isFinite(p.contract_value_cr) ? round2(p.contract_value_cr) : null,
      desireValueCr: Number.isFinite(p.desire_value_cr) ? round2(p.desire_value_cr) : null,
      executionValueCr: Number.isFinite(p.execution_value_cr) ? round2(p.execution_value_cr) : null,
      omValueCr: typeof p.om_value_cr === 'number' && Number.isFinite(p.om_value_cr) ? round2(p.om_value_cr) : null,
      completionDate: cleanStr(p.actual_completion_date, String(p.completion_year || '')),
      category: p.category,
      certificateAndSource: cleanStr(p.source_file ? `${p.certificate_ref} | Source: ${p.source_file}` : p.certificate_ref),
    }));

    const registrations: ExcelKeyValueRow[] = (master.registrations || []).map((r) => ({
      label: r.authority,
      value: `${r.class} (${r.category}) — ${r.status}${r.validity ? `, Valid: ${r.validity}` : ''}`,
    }));

    return {
      companyId: master.id,
      companyName: master.name,
      roleLabel,
      cin: cleanStr(master.cin, 'Unavailable'),
      pan: cleanStr(master.pan, 'Unavailable'),
      gst: cleanStr(master.gst, 'Unavailable'),
      profileAvailable: true,
      financialYears,
      financialHighlights,
      projects,
      registrations,
    };
  };

  const buildSectionFromSnapshot = (
    snap: EvaluatedCompanyProfileSnapshot,
    roleLabel: string
  ): ExcelCompanyProfileSection => {
    const financialYears: ExcelCompanyFinancialYearRow[] = (snap.financialYears || []).map((fy) => {
      const turnoverCr = typeof fy.turnoverCr === 'number' && Number.isFinite(fy.turnoverCr) ? round2(fy.turnoverCr) : null;
      const netWorthCr = typeof fy.netWorthCr === 'number' && Number.isFinite(fy.netWorthCr) ? round2(fy.netWorthCr) : null;
      const escalationFactor = 1.0;
      const parts: string[] = [];
      if (fy.turnoverStatus || fy.turnoverSource) {
        parts.push(`Turnover: ${cleanStr(fy.turnoverStatus, 'UNVERIFIED')}${fy.turnoverSource ? ` (${fy.turnoverSource})` : ''}`);
      }
      if (fy.netWorthStatus || fy.netWorthSource) {
        parts.push(`Net Worth: ${cleanStr(fy.netWorthStatus, 'UNVERIFIED')}${fy.netWorthSource ? ` (${fy.netWorthSource})` : ''}`);
      }
      return {
        financialYear: fy.financialYear,
        turnoverCr,
        escalationFactor,
        escalatedTurnoverCr: turnoverCr !== null ? round2(turnoverCr * escalationFactor) : null,
        netWorthCr,
        source: parts.length > 0 ? parts.join(' | ') : 'Field-level verification status unavailable',
      };
    });

    const financialHighlights: ExcelKeyValueRow[] = [
      {
        label: '3-year average turnover',
        value:
          typeof snap.threeYearAverageTurnoverCr === 'number' && Number.isFinite(snap.threeYearAverageTurnoverCr)
            ? `${snap.threeYearAverageTurnoverCr.toFixed(2)} Rs Cr (${cleanStr(snap.threeYearAverageStatus, 'UNVERIFIED')})`
            : `Unavailable (${cleanStr(snap.threeYearAverageStatus, 'MISSING')})`,
      },
      {
        label: 'Peak annual turnover',
        value:
          typeof snap.peakTurnoverCr === 'number' && Number.isFinite(snap.peakTurnoverCr)
            ? `${snap.peakTurnoverCr.toFixed(2)} Rs Cr${snap.peakTurnoverYear ? ` (${snap.peakTurnoverYear})` : ''} [${cleanStr(snap.peakTurnoverStatus, 'UNVERIFIED')}]`
            : `Unavailable (${cleanStr(snap.peakTurnoverStatus, 'MISSING')})`,
      },
      {
        label: 'Latest verified net worth',
        value:
          typeof snap.latestNetWorthCr === 'number' && Number.isFinite(snap.latestNetWorthCr)
            ? `${snap.latestNetWorthCr.toFixed(2)} Rs Cr${snap.latestNetWorthYear ? ` (${snap.latestNetWorthYear})` : ''} [${cleanStr(snap.latestNetWorthStatus, 'UNVERIFIED')}]`
            : `Unavailable (${cleanStr(snap.latestNetWorthStatus, 'MISSING')})`,
      },
      {
        label: 'Bank solvency certificate',
        value:
          snap.solvency && typeof snap.solvency.amountCr === 'number' && Number.isFinite(snap.solvency.amountCr) && snap.solvency.amountCr > 0
            ? `${snap.solvency.amountCr.toFixed(2)} Rs Cr${snap.solvency.bankName ? ` — ${snap.solvency.bankName}` : ''}${snap.solvency.certificateNo ? ` (Ref: ${snap.solvency.certificateNo})` : ''} [${cleanStr(snap.solvency.verificationStatus, 'UNVERIFIED')}]`
            : `Unavailable (${cleanStr(snap.solvency?.verificationStatus, 'MISSING')})`,
      },
    ];

    const projects: ExcelCompanyProjectRow[] = (snap.projects || []).map((p) => ({
      projectId: p.projectId,
      projectName: p.projectName,
      client: p.client,
      roleAndShare: p.roleAndShare,
      contractValueCr: typeof p.contractValueCr === 'number' && Number.isFinite(p.contractValueCr) ? round2(p.contractValueCr) : null,
      desireValueCr: typeof p.entityValueCr === 'number' && Number.isFinite(p.entityValueCr) ? round2(p.entityValueCr) : null,
      executionValueCr: typeof p.executionValueCr === 'number' && Number.isFinite(p.executionValueCr) ? round2(p.executionValueCr) : null,
      omValueCr: typeof p.omValueCr === 'number' && Number.isFinite(p.omValueCr) ? round2(p.omValueCr) : null,
      completionDate: p.completionDate,
      category: p.category,
      certificateAndSource: `${p.certificateAndSource}${p.verificationStatus ? ` [${p.verificationStatus}]` : ''}`,
    }));

    const registrations: ExcelKeyValueRow[] = (snap.registrations || []).map((r) => ({
      label: r.authority,
      value: `${r.registrationClass} (${r.registrationCategory}) — ${r.statusText} [${r.verificationStatus} | ${r.sourceDocument}]`,
    }));

    return {
      companyId: snap.companyId,
      companyName: snap.companyName,
      roleLabel,
      cin: cleanStr(snap.cin, 'Unavailable'),
      pan: cleanStr(snap.pan, 'Unavailable'),
      gst: cleanStr(snap.gst, 'Unavailable'),
      profileAvailable: true,
      financialYears,
      financialHighlights,
      projects,
      registrations,
    };
  };

  const buildUnavailablePartnerSection = (
    partnerId: string,
    partnerName: string,
    roleLabel: string
  ): ExcelCompanyProfileSection => ({
    companyId: partnerId,
    companyName: partnerName,
    roleLabel,
    cin: 'Unavailable',
    pan: 'Unavailable',
    gst: 'Unavailable',
    profileAvailable: false,
    availabilityNotice: `No verified company profile snapshot available for ${partnerName} (${partnerId}). Fields are intentionally left unavailable rather than substituted with Desire Energy records.`,
    financialYears: [],
    financialHighlights: [
      {
        label: 'Partner profile status',
        value: `Unavailable — verified company records for ${partnerName} were not present in the read-only company data source.`,
      },
    ],
    projects: [],
    registrations: [],
  });

  const activePerspectiveKey: 'desire' | 'jv' | 'combined' =
    perspective?.activePerspectiveKey === 'jv'
      ? 'jv'
      : perspective?.activePerspectiveKey === 'combined'
        ? 'combined'
        : 'desire';

  const leadSnapshot: EvaluatedCompanyProfileSnapshot | null =
    report?.company_profiles?.lead ||
    report?.perspectives?.desire?.company_profile ||
    null;
  const partnerSnapshot: EvaluatedCompanyProfileSnapshot | null =
    report?.company_profiles?.partner ||
    report?.perspectives?.jv?.company_profile ||
    null;

  const selectedPartnerId = cleanStr(
    perspective?.jvResolution?.selectedPartner?.id ||
      report?.perspectives?.selected_partner_id ||
      partnerSnapshot?.companyId,
    'selected-partner'
  );
  const selectedPartnerName = cleanStr(
    perspective?.jvResolution?.selectedPartner?.name ||
      report?.perspectives?.selected_partner_name ||
      partnerSnapshot?.companyName,
    'Selected Partner'
  );

  const leadSection = leadSnapshot
    ? buildSectionFromSnapshot(
        leadSnapshot,
        activePerspectiveKey === 'combined' ? 'Lead Member' : 'Standalone Bidder'
      )
    : requestedLeadId === 'comp-desire-01' || options?.companyProfile?.id === requestedLeadId
      ? buildSectionFromMaster(
          company,
          activePerspectiveKey === 'combined' ? 'Lead Member' : 'Standalone Bidder'
        )
      : buildUnavailablePartnerSection(
          requestedLeadId,
          requestedLeadName,
          activePerspectiveKey === 'combined' ? 'Lead Member' : 'Standalone Bidder'
        );

  const partnerSection = partnerSnapshot
    ? buildSectionFromSnapshot(
        partnerSnapshot,
        activePerspectiveKey === 'combined' ? 'JV Partner' : 'Standalone Bidder'
      )
    : buildUnavailablePartnerSection(
        selectedPartnerId,
        selectedPartnerName,
        activePerspectiveKey === 'combined' ? 'JV Partner' : 'Standalone Bidder'
      );

  const activeCompanySections: ExcelCompanyProfileSection[] =
    activePerspectiveKey === 'jv'
      ? [partnerSection]
      : activePerspectiveKey === 'combined'
        ? [leadSection, partnerSection]
        : [leadSection];

  const primaryCompanySection = activeCompanySections[0];
  const companyProfileRunInfoText =
    activePerspectiveKey === 'combined'
      ? `Lead: ${leadSection.companyName} (CIN: ${leadSection.cin}) | Partner: ${partnerSection.companyName} (CIN: ${partnerSection.cin})`
      : `${primaryCompanySection.companyName} (CIN: ${primaryCompanySection.cin})`;

  const companyDataBannerName =
    activePerspectiveKey === 'combined'
      ? `${leadSection.companyName} + ${partnerSection.companyName} (JV)`
      : primaryCompanySection.companyName;

  const runInformation: ExcelKeyValueRow[] = [
    { label: 'Assessed on', value: assessedDate },
    { label: 'Job / Tender ID', value: cleanStr(report?.tender_id, 'Not stated') },
    { label: 'Company profile', value: companyProfileRunInfoText },
    { label: 'Tender file', value: filename },
    {
      label: 'Document page coverage',
      value:
        ec && ec.is_partial_extraction
          ? `${ec.successfully_processed_pages}/${ec.total_pages} pages (${ec.extraction_completion_percent}% — ${ec.permanently_failed_pages} unreadable: [${(ec.failed_page_numbers || []).join(', ')}])`
          : cleanStr(perspective?.dynamicPageRange || telemetry?.pageRange, 'All extracted pages'),
    },
    {
      label: 'Completeness gate',
      value:
        ec && ec.is_partial_extraction
          ? 'COMPLETED_WITH_ERRORS (PROVISIONAL)'
          : ca
            ? ca.isComplete
              ? 'COMPLETE'
              : 'INCOMPLETE'
            : 'Evaluated',
    },
    { label: 'Verification model', value: modelsUsed.length > 0 ? modelsUsed.join(', ') : cleanStr(telemetry?.modelUsed, 'gemini-3.1-flash-lite') },
    { label: 'Evaluation mode', value: cleanStr(perspective?.perspectiveLabel || perspective?.entityName, 'Desire Energy Standalone') },
    {
      label: 'Build / Environment',
      value: `${cleanStr(report?.build_info?.commit_sha || report?.build_info?.commit_hash, 'local')} (${cleanStr(report?.build_info?.vercel_env, 'preview')})`,
    },
  ];

  // Deduplicated evidence records actually cited across this report's criteria
  const citedEvidenceMap = new Map<string, ExcelCitedEvidenceRow>();
  for (const item of allCriteriaRaw) {
    const refs = Array.isArray(item?.company_evidence_refs) ? item.company_evidence_refs : [];
    for (const ref of refs) {
      const recId = cleanStr(ref?.recordId || ref?.label);
      if (!recId || citedEvidenceMap.has(recId)) continue;
      citedEvidenceMap.set(recId, {
        recordId: recId,
        label: cleanStr(ref?.label, recId),
        sourceDocument: cleanStr(ref?.sourceDocument, 'Verified Company Record'),
        sourcePageOrRef: cleanStr(ref?.sourcePageOrRef, '—'),
        valueUsed: ref?.valueUsed !== undefined && ref?.valueUsed !== null ? String(ref.valueUsed) : '—',
        verificationStatus: cleanStr(ref?.verificationStatus, 'VERIFIED'),
        validUpto: cleanStr(ref?.validUpto, '—'),
      });
    }
  }

  return {
    workbookTitle: `${tenderTitle} — Eligibility Result`,
    filenameSlug: sanitizeFilenameSlug(filename || tenderTitle),
    header: {
      title: `${tenderTitle} — Eligibility Result`,
      subtitle: `Assessed ${assessedDate} · ${companyDataBannerName} · ${cleanStr(perspective?.perspectiveLabel || perspective?.entityName, 'Standalone')} · ${totalCounts.total} criteria`,
      notice:
        'Structured spreadsheet view built directly from verified assessment data. Missing values remain blank (never coerced to 0). Source clauses and pages are preserved verbatim.',
      assessedOn: assessedDate,
      overallVerdict,
      verdictTone,
      corporateQualification,
      proposalReadiness,
    },
    tenderOverview,
    resultSummary,
    criteriaCounts: totalCounts,
    sections,
    jointVenture: {
      policyStatus: jvPolicyStatus,
      policySummary: jvPolicySummary,
      sourcePage: jvEval?.sourcePage ? `Page ${jvEval.sourcePage}` : 'Not stated',
      rules: jvRules,
      partnerGaps,
    },
    documentsChecklist: docChecklist,
    unclearAndAudit,
    runInformation,
    companyDataUsed: {
      companyName: companyDataBannerName,
      cin: primaryCompanySection.cin,
      pan: primaryCompanySection.pan,
      gst: primaryCompanySection.gst,
      financialYears: primaryCompanySection.financialYears,
      financialHighlights: primaryCompanySection.financialHighlights,
      projects: primaryCompanySection.projects,
      citedEvidence: Array.from(citedEvidenceMap.values()),
      companies: activeCompanySections,
    },
  };
}
