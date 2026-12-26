/**
 * Check Eligibility UI Adapter & Printable Report Builder (Phase D2)
 *
 * Pure adapter connecting the Phase C/D1 Vision Eligibility Pipeline contract
 * cleanly with the existing `EligibilityChecker.tsx` UI without redesigning
 * its layout or introducing subjective AI percentages.
 *
 * Guarantees:
 * - No silent JV partner selection (`''` = Desire Alone).
 * - Preserves deterministic `Financial -> Technical -> Others` ordering.
 * - Preserves PASS / FAIL / CANNOT CHECK / INFO, clause/page references,
 *   company evidence provenance & expiry, incomplete extraction warnings,
 *   unresolved conflicts, and non-evaluative historical reference hints.
 * - Separates Corporate Qualification from Proposal Readiness cleanly.
 * - Handles null `eligibility_score` and optional fields without NaN/undefined.
 */

import type { GenericCompanyEvidenceRef } from './genericTenderEvaluator';
import type {
  CannotCheckReasonCode,
  DeterministicShortfallResult,
  RetrievalCompletenessLedger,
} from './companyEvidenceRetriever';

export type UiDisplayStatus = 'PASS' | 'FAIL' | 'CANNOT CHECK' | 'INFO';
export type EvaluationJvMode = 'desire_alone' | 'with_jv';

export interface JvSubmissionValidationResult {
  valid: boolean;
  jvMode: EvaluationJvMode;
  effectiveJvPartnerId: string;
  error: string | null;
}

export const COMPANY_MASTER_FILTER_OPTIONS = [
  'All',
  'Primary Bidder',
  'Desire Energy',
  'JV Partner',
  'Competitor',
  'Other',
] as const;

export function formatCompanyFinancialMetric(val: number | null | undefined): string {
  if (typeof val === 'number' && Number.isFinite(val)) {
    return `₹${val} Cr`;
  }
  return 'Unavailable';
}

export function filterCompanyMasterRecords<T extends {
  id: string;
  name?: string | null;
  type?: string | null;
  profile?: string | null;
  gst_number?: string | null;
  cin_registration?: string | null;
}>(
  companies: T[],
  selectedTypeFilter: string,
  searchQuery: string
): T[] {
  const q = (searchQuery || '').trim().toLowerCase();
  return companies.filter((c) => {
    const matchesSearch =
      !q ||
      String(c.name || '').toLowerCase().includes(q) ||
      String(c.profile || '').toLowerCase().includes(q) ||
      String(c.gst_number || '').toLowerCase().includes(q) ||
      String(c.cin_registration || '').toLowerCase().includes(q);
    if (!matchesSearch) return false;
    if (selectedTypeFilter === 'All') return true;
    if (selectedTypeFilter === 'Other') {
      return c.type === 'Other' || c.type === 'Project Concessionaire / SPV';
    }
    return c.type === selectedTypeFilter;
  });
}

export interface UiPrimaryBidderPartnerOption {
  partnerId: string;
  partnerName: string;
  entityType?: string;
  associatedProjectName?: string;
  projectName?: string;
  jvEntityName?: string;
  primarySharePct?: number | null;
  partnerSharePct?: number | null;
  shareholdingEstablished?: boolean;
  sourceFile?: string;
  sourcePage?: string;
  verificationStatus?: string;
  standaloneCredentialsStatus?: string;
  averageTurnover?: number | null;
  netWorth?: number | null;
}

/**
 * Formats a partner option label for the Primary-Bidder-aware JV Partner dropdown.
 * - For GA Infra historical partners: shows partner name, project name, and documented JV share (or "Share not established").
 * - For Desire Energy platform partners: preserves existing turnover/net-worth display when available.
 */
export function formatPrimaryBidderPartnerOptionLabel(partner: UiPrimaryBidderPartnerOption): string {
  const proj = (partner.projectName || partner.associatedProjectName || '').trim();
  if (proj) {
    const shareText =
      partner.shareholdingEstablished &&
      typeof partner.primarySharePct === 'number' &&
      typeof partner.partnerSharePct === 'number'
        ? `${partner.primarySharePct}:${partner.partnerSharePct} share`
        : 'Share not established';
    return `${partner.partnerName} — ${proj} (${shareText})`;
  }
  if (typeof partner.averageTurnover === 'number' || typeof partner.netWorth === 'number') {
    return `${partner.partnerName} (Avg ₹${partner.averageTurnover ?? 'N/A'} Cr | Net Worth: ₹${partner.netWorth ?? 'N/A'} Cr)`;
  }
  return partner.partnerName;
}

/**
 * Builds a clean, validated submission payload for durable or direct tender analysis.
 * Guarantees `lead_company_id` is always explicit and omits active `jv_partner_id` in standalone mode.
 */
export function buildPrimaryBidderSubmissionPayload(params: {
  leadCompanyId?: string;
  jvMode: EvaluationJvMode;
  selectedJvPartnerId?: string;
}): {
  valid: boolean;
  lead_company_id: string;
  jv_mode: EvaluationJvMode;
  jv_partner_id?: string;
  error?: string;
} {
  const lead_company_id = String(params.leadCompanyId || 'comp-desire-01').trim() || 'comp-desire-01';
  const validation = validateEligibilitySubmissionJvConfig(params.jvMode, params.selectedJvPartnerId || '');
  if (!validation.valid) {
    return {
      valid: false,
      lead_company_id,
      jv_mode: validation.jvMode,
      error: validation.error || undefined,
    };
  }
  if (validation.jvMode === 'with_jv' && validation.effectiveJvPartnerId === lead_company_id) {
    return {
      valid: false,
      lead_company_id,
      jv_mode: validation.jvMode,
      error: 'A company cannot be selected as its own JV partner.',
    };
  }
  return {
    valid: true,
    lead_company_id,
    jv_mode: validation.jvMode,
    ...(validation.jvMode === 'with_jv' ? { jv_partner_id: validation.effectiveJvPartnerId } : {}),
  };
}

/**
 * Validates submission-time JV configuration:
 * - Default mode `'desire_alone'` never attaches or injects a JV partner.
 * - `'with_jv'` requires an explicitly selected non-empty JV partner ID.
 */
export function validateEligibilitySubmissionJvConfig(
  jvMode: EvaluationJvMode,
  selectedJvPartnerId: string
): JvSubmissionValidationResult {
  const cleanId = String(selectedJvPartnerId || '').trim();
  if (jvMode === 'with_jv') {
    if (!cleanId) {
      return {
        valid: false,
        jvMode: 'with_jv',
        effectiveJvPartnerId: '',
        error: 'Please select a JV Partner before running With JV analysis, or switch to Desire Alone.',
      };
    }
    return {
      valid: true,
      jvMode: 'with_jv',
      effectiveJvPartnerId: cleanId,
      error: null,
    };
  }
  return {
    valid: true,
    jvMode: 'desire_alone',
    effectiveJvPartnerId: '',
    error: null,
  };
}

export const fmtSafeVal = (
  val: unknown,
  fallback: string = 'Not Specified in Document'
): string => {
  if (val === undefined || val === null) return fallback;
  const s = String(val).trim();
  if (s === '' || s.toLowerCase() === 'undefined' || s.toLowerCase() === 'nan') {
    return fallback;
  }
  return s;
};

export interface JvSelectionResolution {
  hasSelectedPartner: boolean;
  selectedPartner: {
    id: string;
    name: string;
    type?: string;
    average_turnover?: number;
    net_worth?: number;
  } | null;
  policyStatus: 'PERMITTED' | 'PROHIBITED' | 'NOT_SPECIFIED';
  poolingPermitted: boolean;
  effectiveMode: 'desire' | 'jv' | 'combined';
  policyNotice: string;
}

export function isVisionPipelineReport(report: any): boolean {
  if (!report || typeof report !== 'object') return false;
  return Boolean(
    report.pipeline === 'vision_c4_generic' ||
    report.subjective_ai_scoring_disabled === true ||
    report.score_mode === 'DETERMINISTIC_NON_PERCENTAGE'
  );
}

/**
 * Resolves the selected JV partner strictly from explicit dropdown value `selectedJvPartnerId`.
 * Never falls back to `comp-vhp-04` or `companies[0]` when `selectedJvPartnerId` is empty.
 */
export function resolveJvSelection(
  selectedJvPartnerId: string,
  companies: Array<{
    id: string;
    name: string;
    type?: string;
    average_turnover?: number;
    net_worth?: number;
  }>,
  report?: any
): JvSelectionResolution {
  const cleanId = String(selectedJvPartnerId || '').trim();
  const hasSelectedPartner = cleanId.length > 0;
  const foundPartner = hasSelectedPartner
    ? companies.find((c) => c.id === cleanId) || {
      id: cleanId,
      name: cleanId,
      type: 'JV Partner',
    }
    : null;

  const jvEval = report?.jv_evaluation;
  const policyStatus: 'PERMITTED' | 'PROHIBITED' | 'NOT_SPECIFIED' =
    jvEval?.policyStatus === 'PERMITTED' ||
      jvEval?.policyStatus === 'PROHIBITED' ||
      jvEval?.policyStatus === 'NOT_SPECIFIED'
      ? jvEval.policyStatus
      : 'NOT_SPECIFIED';

  const poolingPermitted = Boolean(
    hasSelectedPartner &&
    policyStatus === 'PERMITTED' &&
    (jvEval?.poolingPermitted === true || jvEval?.partnerProfileMissing === true)
  );

  const leadIdFromReport = String(
    report?.lead_company_id ||
      report?.perspectives?.lead_company_id ||
      report?.company_profiles?.lead?.companyId ||
      'comp-desire-01'
  ).trim();
  const leadLabelForNotice =
    leadIdFromReport === 'comp-desire-01'
      ? 'Desire Energy'
      : String(
          report?.lead_company_name ||
            report?.perspectives?.lead_company_name ||
            report?.company_profiles?.lead?.companyName ||
            leadIdFromReport
        ).trim();

  let policyNotice = `No JV partner selected — evaluating ${leadLabelForNotice} Alone.`;
  if (hasSelectedPartner && foundPartner) {
    if (policyStatus === 'PROHIBITED') {
      policyNotice =
        jvEval?.reason ||
        `Selected partner "${foundPartner.name}" cannot form a JV because JV is PROHIBITED by tender clauses.`;
    } else if (policyStatus === 'NOT_SPECIFIED') {
      policyNotice =
        jvEval?.reason ||
        `Tender does not specify a JV credential policy (NOT_SPECIFIED); consortium evaluation with "${foundPartner.name}" requires tender clarification.`;
    } else if (jvEval?.partnerProfileMissing) {
      policyNotice =
        jvEval?.reason ||
        `JV PERMITTED — verified company records for "${foundPartner.name}" are not available in the active knowledge source.`;
    } else if (!jvEval?.poolingPermitted) {
      policyNotice =
        jvEval?.reason ||
        `JV PERMITTED — review platform JV methodology for "${foundPartner.name}".`;
    } else {
      policyNotice =
        jvEval?.reason ||
        `JV PERMITTED — evaluating consortium with "${foundPartner.name}" using existing platform JV methodology.`;
    }
  }

  return {
    hasSelectedPartner,
    selectedPartner: foundPartner,
    policyStatus,
    poolingPermitted,
    effectiveMode: hasSelectedPartner && poolingPermitted ? 'combined' : 'desire',
    policyNotice,
  };
}

function normalizeTopCardStatus(raw: unknown): 'PASS' | 'FAIL' | 'CANNOT CHECK' {
  const s = String(raw || '').trim().toLowerCase();
  if (s === 'pass' || s === 'eligible' || s === 'match') return 'PASS';
  if (
    s === 'cannot check' ||
    s === 'cannot_check' ||
    s === 'cannot determine' ||
    s === 'cannot be checked' ||
    s === 'data missing'
  ) {
    return 'CANNOT CHECK';
  }
  return 'FAIL';
}

function normalizeCriterionDisplayStatus(item: any): UiDisplayStatus {
  const raw = String(
    item?.evaluation_status || item?.displayStatus || item?.active_status || item?.status || ''
  )
    .trim()
    .toUpperCase();
  if (raw === 'PASS' || raw === 'MATCH') return 'PASS';
  if (raw === 'FAIL' || raw === 'NOT ELIGIBLE' || raw === 'NOT MATCHING') return 'FAIL';
  if (raw === 'INFO' || raw === 'INFORMATION') return 'INFO';
  return 'CANNOT CHECK';
}

export function mapTopCardItems(
  topCard?: any,
  fallbackSections?: { Financial?: any[]; Technical?: any[]; Others?: any[] }
): Array<{
  id: 'financial' | 'technical' | 'documents';
  label: 'Financial' | 'Technical' | 'Others';
  status: 'PASS' | 'FAIL' | 'CANNOT CHECK';
  reason: string;
  pages: string;
}> {
  const deriveFromItems = (items: any[] | undefined, label: string) => {
    const arr = Array.isArray(items) ? items : [];
    const failCount = arr.filter((i) => normalizeCriterionDisplayStatus(i) === 'FAIL').length;
    const cannotCount = arr.filter(
      (i) => normalizeCriterionDisplayStatus(i) === 'CANNOT CHECK'
    ).length;
    const passCount = arr.filter((i) => normalizeCriterionDisplayStatus(i) === 'PASS').length;
    const status: 'PASS' | 'FAIL' | 'CANNOT CHECK' =
      failCount > 0 ? 'FAIL' : cannotCount > 0 || arr.length === 0 ? 'CANNOT CHECK' : 'PASS';
    const pages = Array.from(
      new Set(
        arr
          .map((i) => (i?.sourcePage ? `Page ${i.sourcePage}` : i?.page_ref))
          .filter((p) => Boolean(p) && p !== 'N/A' && p !== 'Not Specified in Document')
      )
    );
    return {
      status,
      reason: `${label}: ${passCount} PASS, ${failCount} FAIL, ${cannotCount} CANNOT CHECK.`,
      pages: pages.length > 0 ? pages.join(', ') : 'Document Source',
    };
  };

  const fin = topCard?.financial;
  const tech = topCard?.technical;
  const oth = topCard?.others;

  const finFallback = deriveFromItems(fallbackSections?.Financial, 'Financial');
  const techFallback = deriveFromItems(fallbackSections?.Technical, 'Technical');
  const othFallback = deriveFromItems(fallbackSections?.Others, 'Others');

  return [
    {
      id: 'financial',
      label: 'Financial',
      status: fin?.status ? normalizeTopCardStatus(fin.status) : finFallback.status,
      reason: fmtSafeVal(fin?.summary_line, finFallback.reason),
      pages: fmtSafeVal(fin?.page_refs, finFallback.pages),
    },
    {
      id: 'technical',
      label: 'Technical',
      status: tech?.status ? normalizeTopCardStatus(tech.status) : techFallback.status,
      reason: fmtSafeVal(tech?.summary_line, techFallback.reason),
      pages: fmtSafeVal(tech?.page_refs, techFallback.pages),
    },
    {
      id: 'documents',
      label: 'Others',
      status: oth?.status ? normalizeTopCardStatus(oth.status) : othFallback.status,
      reason: fmtSafeVal(oth?.summary_line, othFallback.reason),
      pages: fmtSafeVal(oth?.page_refs, othFallback.pages),
    },
  ];
}

export interface VisionNormalizedCriterion {
  criterion_id: string;
  clause_no: string;
  clause_title: string;
  requirement_type: 'Financial' | 'Technical' | 'Others';
  clause_group: 'qualification_criterion' | 'mandatory_submission' | 'contract_term';
  tender_requirement: string;
  required_value: string;
  extracted_value: number | string | null;
  extracted_unit: string | null;
  desire_value: string;
  jv_value: string;
  combined_value: string;
  active_val: string;
  status: string;
  active_status: string;
  evaluation_status: UiDisplayStatus;
  verification_status: string;
  gap_notes: string;
  explanation: string;
  required_doc: string;
  page_ref: string;
  source_page: number | null;
  company_evidence_refs: GenericCompanyEvidenceRef[];
  cannot_check_reason_code?: CannotCheckReasonCode | null;
  shortfall?: DeterministicShortfallResult | null;
  retrieval_ledger?: RetrievalCompletenessLedger | null;
  audited_category?: string;
  parameter_key?: string;
  materiality?: string;
  measurement_conditions?: string;
  missing_evidence?: string | null;
  review_status?: string;
  interpreted_requirement?: string;
  extracted_company_values?: string;
  comparison_or_calculation_performed?: string | null;
  ai_verification_reasoning?: string;
  evidence_assessment_state?: string | null;
  rule_constraint_applied?: string | null;
  verification_mode?: string;
  verification_model_used?: string | null;
}

export type CanonicalOverallVerdictDisplay =
  | 'ELIGIBLE'
  | 'NOT ELIGIBLE'
  | 'CANNOT DETERMINE'
  | 'INCOMPLETE EXTRACTION';

export interface CanonicalCriterionCounts {
  total: number;
  financial: number;
  technical: number;
  others: number;
  checklistTermsScope: number;
  passCount: number;
  failCount: number;
  cannotCheckCount: number;
  infoCount: number;
}

export interface BannerPresentationSummary {
  canonicalOverallVerdict: CanonicalOverallVerdictDisplay;
  compactOverallVerdictBadge: 'ELIGIBLE' | 'NOT ELIGIBLE' | 'CANNOT DETERMINE' | 'INCOMPLETE';
  bannerVerdictText: string;
  corporateQualificationLabel: 'PASS' | 'FAIL' | 'CANNOT CHECK';
  proposalReadinessLabel: 'READY' | 'INCOMPLETE';
  verdictTone: 'emerald' | 'amber' | 'rose';
}

export interface DerivedVisionPerspectiveData {
  isVisionReport: true;
  showPercentageScores: false;
  activePerspectiveKey: 'desire' | 'jv' | 'combined';
  perspectiveLabel: string;
  badge: string;
  entityName: string;
  evaluatedEntities?: {
    leadCompanyId?: string;
    leadCompanyName?: string;
    partnerCompanyId?: string | null;
    partnerCompanyName?: string | null;
  };
  jvConstitution?: any;
  jvRulesAudit?: Array<{
    rule: string;
    requirement: string;
    actual: string;
    status: string;
  }> | null;
  verdict: string;
  overallVerdict: string;
  corporateQualificationStatus: string;
  proposalReadinessStatus: string;
  bannerPresentation: BannerPresentationSummary;
  isNewEngine: true;
  rendered_text?: string;
  score: null;
  fulfilled_pct: string;
  recommendation: string;
  headerDetails: {
    nameOfWork?: string;
    tenderReference?: string;
    department?: string;
    circleOrDivision?: string;
    projectName?: string;
    projectLocation?: string;
    projectCategoryFromDocument?: string;
    tenderValue: string;
    emd: string;
    fee: string;
    pbg: string;
    solvencyRequired: string;
    contractorRegistration?: string;
    defectLiability: string;
    completionPeriod: string;
    trialRunPeriod?: string;
    omPeriod: string;
    bidValidityPeriod?: string;
    preBidDate: string;
    publishDate: string;
    bidSubmissionDeadline?: string;
    bidOpeningDate?: string;
    minimumRequiredBidCapacity?: string;
    bidCapacityFormula?: string;
    bidCapacityVariables?: string;
    actualBidderBidCapacity?: string;
  };
  dynamicPageRange: string;
  totalClauseCount: number;
  executive_summary: string;
  summary_counts: {
    total_criteria: number;
    checked_count: number;
    matched: number;
    not_eligible: number;
    data_missing: number;
    submission_items: number;
    contract_items: number;
  };
  canonical_counts: CanonicalCriterionCounts;
  orderedCriteria: VisionNormalizedCriterion[];
  checkedCriteria: VisionNormalizedCriterion[];
  uncheckedCriteria: VisionNormalizedCriterion[];
  submissionClauses: VisionNormalizedCriterion[];
  contractClauses: VisionNormalizedCriterion[];
  topSummaryItems: ReturnType<typeof mapTopCardItems>;
  tabScores: {
    desire: string;
    jv: string;
    combined: string;
  };
  auditWarnings: string[];
  missingPages: number[];
  unreadablePages: number[];
  hasUnresolvedConflicts: boolean;
  completenessBlocked: boolean;
  jvResolution: JvSelectionResolution;
  referenceHints: Array<{
    sourceDataset: string;
    recordId: string;
    title: string;
    state?: string | null;
    department?: string | null;
    valueCr?: number | null;
    status?: string | null;
    isProofOfEligibility: false;
    nonEvaluativeOnly: true;
    advisoryNote: string;
  }>;
}

const SECTION_RANK: Record<string, number> = {
  Financial: 1,
  Technical: 2,
  Others: 3,
};

function findClauseText(clauses: any[], keywords: string[], fallback: string): string {
  for (const c of clauses) {
    const text = `${c.clause_title || ''} ${c.tender_requirement || ''} ${c.clause_no || ''}`.toLowerCase();
    if (keywords.some((k) => text.includes(k))) {
      return fmtSafeVal(c.required_value || c.tender_requirement, fallback);
    }
  }
  return fallback;
}

/**
 * D4.4.63: Extracts ONLY the Estimated Tender Value / ECV, strictly excluding
 * Bid Capacity, Similar Work, EMD, Solvency, Turnover, Net Worth, or Security Deposit clauses.
 */
function findEstimatedTenderValueText(clauses: any[], fallback: string): string {
  const isExcludedQualification = (c: any): boolean => {
    const titleAndKey = `${c.parameter_key || ''} ${c.clause_title || ''} ${c.required_value || ''}`.toLowerCase();
    return /\b(?:bid(?:ding)?\s*capacity|similar\s*(?:nature|work)|earnest\s*money|\bemd\b|solvency|annual\s*turnover|net\s*worth|net\s*cash\s*accrual|net\s*working\s*capital|security\s*deposit|\bpbg\b|performance\s*security)\b/i.test(
      titleAndKey
    );
  };
  const matchesTenderValue = (c: any): boolean => {
    const text = `${c.parameter_key || ''} ${c.clause_title || ''} ${c.tender_requirement || ''}`.toLowerCase();
    return /\b(?:estimated\s*(?:project\s*)?cost|estimated\s*tender\s*value|tender\s*value|\becv\b|cost\s*put\s*to\s*tender)\b/i.test(
      text
    );
  };

  // Prefer INFO / contract_term clauses first, then any non-excluded matching clause
  const candidates = clauses.filter((c) => !isExcludedQualification(c) && matchesTenderValue(c));
  const preferred =
    candidates.find((c) => c.clause_group === 'contract_term' || c.evaluation_status === 'INFO') ||
    candidates[0];
  if (!preferred) return fallback;

  const formatInrWithCr = (amountInr: number): string => {
    const formattedInr = amountInr.toLocaleString('en-IN', {
      minimumFractionDigits: 2,
      maximumFractionDigits: 2,
    });
    const cr = amountInr / 1e7;
    return cr >= 0.01 ? `₹${formattedInr} (₹${cr.toFixed(2)} Cr)` : `₹${formattedInr}`;
  };

  // 1. Prefer verified numeric extracted_value + unit (e.g. 5348936627 INR -> ₹5,34,89,36,627.00 (₹534.89 Cr))
  const rawNum =
    typeof preferred.extracted_value === 'number' && Number.isFinite(preferred.extracted_value) && preferred.extracted_value > 0
      ? preferred.extracted_value
      : null;
  const rawUnit = String(preferred.extracted_unit || '').trim().toLowerCase();
  if (rawNum !== null) {
    if (/^(?:inr|rs\.?|₹)$/.test(rawUnit) || (!rawUnit && rawNum >= 100000)) {
      return formatInrWithCr(rawNum);
    }
    if (/^cr(?:ore)?s?\.?$/.test(rawUnit)) {
      return `₹${rawNum.toFixed(2)} Cr`;
    }
    if (/^(?:lakh|lac)s?\.?$/.test(rawUnit)) {
      return `₹${rawNum.toFixed(2)} Lakhs`;
    }
  }

  // 2. Otherwise search tender_requirement first, then required_value, for an explicit currency figure
  const candidatesText = [
    fmtSafeVal(preferred.tender_requirement, ''),
    fmtSafeVal(preferred.required_value, ''),
  ].filter(Boolean);

  for (const txt of candidatesText) {
    const moneyMatch = txt.match(/(?:₹|rs\.?|inr)\s*(?:₹\s*)?([\d,]+(?:\.\d+)?)(?:\s*(cr(?:ore)?s?|lakhs?|lacs?))?/i);
    if (moneyMatch) {
      const numVal = Number(moneyMatch[1].replace(/,/g, ''));
      const unitTok = (moneyMatch[2] || '').trim().toLowerCase();
      if (Number.isFinite(numVal) && numVal > 0 && !unitTok && numVal >= 100000) {
        return formatInrWithCr(numVal);
      }
      return moneyMatch[0].replace(/^rs\.?\s*₹/i, '₹').trim();
    }
  }

  return fmtSafeVal(preferred.required_value || preferred.tender_requirement, fallback);
}

/**
 * D4.4.63: Extracts distinct Bid Capacity metadata (required minimum, formula, actual bidder status)
 * without ever inventing a calculated bidder capacity when supporting evidence (B) is missing.
 */
function findBidCapacityDetails(clauses: any[]): {
  minimumRequiredBidCapacity?: string;
  bidCapacityFormula?: string;
  actualBidderBidCapacity?: string;
} {
  const bidCap = clauses.find((c) => {
    const hay = `${c.parameter_key || ''} ${c.clause_title || ''} ${c.required_value || ''}`.toLowerCase();
    return /\bbid(?:ding)?\s*capacity\b/i.test(hay);
  });
  if (!bidCap) return {};

  const fullText = `${bidCap.tender_requirement || ''} ${bidCap.measurement_conditions || ''} ${bidCap.required_value || ''}`;
  const formulaMatch = fullText.match(/\[?\(?\s*A\s*[×x*]\s*N\s*[×x*]\s*[\d.]+\s*\)?\s*[-–]\s*B\s*\]?/i);
  const status = String(bidCap.evaluation_status || '').toUpperCase();
  const actual =
    status === 'PASS' || status === 'FAIL'
      ? fmtSafeVal(bidCap.active_val, 'Verified')
      : 'Cannot check — pending verified ongoing commitments (B)';

  return {
    minimumRequiredBidCapacity: fmtSafeVal(bidCap.required_value, 'At least Estimated Cost'),
    bidCapacityFormula: formulaMatch ? formulaMatch[0].trim() : 'As per tender Bid Capacity clause',
    actualBidderBidCapacity: actual,
  };
}

function compactBadgeForPerspectiveReport(
  pRep: any,
  baseReport: any
): 'ELIGIBLE' | 'NOT ELIGIBLE' | 'CANNOT DETERMINE' | 'INCOMPLETE' {
  if (!pRep) return 'CANNOT DETERMINE';
  const merged = {
    ...baseReport,
    ...pRep,
    completeness_audit: baseReport?.completeness_audit,
    conflict_report: baseReport?.conflict_report,
  };
  const clauses: any[] = Array.isArray(pRep.clauses_breakdown) ? pRep.clauses_breakdown : [];
  const classified = clauses.map((c) => ({
    category: classifyUnifiedCategory(c).category,
    evaluation_status: normalizeCriterionDisplayStatus(c),
  }));
  const pendingProposal = deduplicateProposalReadinessItems(
    pRep?.dual_evaluation?.proposal_readiness?.missing_items,
    clauses
      .filter((c) => classifyUnifiedCategory(c).category === 'Checklist / Terms / Scope')
      .map((c) => ({
        criterion_id: fmtSafeVal(c?.criterion_id || c?.clause_no, ''),
        clause_number: fmtSafeVal(c?.clause_no || c?.clause_number, ''),
        source_page: typeof c?.source_page === 'number' ? c.source_page : null,
        requirement_summary: fmtSafeVal(c?.clause_title, ''),
        evaluation_status: normalizeCriterionDisplayStatus(c),
      }))
  ).length;
  return deriveBannerPresentationSummary(merged, classified, pendingProposal)
    .compactOverallVerdictBadge;
}

export function deriveVisionPerspectiveData(
  report: any,
  jvResolution: JvSelectionResolution,
  activeOption: 'desire' | 'jv' | 'combined'
): DerivedVisionPerspectiveData {
  const effectiveOption: 'desire' | 'jv' | 'combined' =
    !jvResolution.hasSelectedPartner ? 'desire' : activeOption;
  const activePerspReport = report?.perspectives?.[effectiveOption] || null;
  const effectiveReport = activePerspReport
    ? {
      ...report,
      ...activePerspReport,
      completeness_audit: report?.completeness_audit,
      conflict_report: report?.conflict_report,
      header_summary: report?.header_summary,
      stage_telemetry: report?.stage_telemetry,
    }
    : report;

  const rawClauses: any[] = Array.isArray(effectiveReport?.clauses_breakdown)
    ? effectiveReport.clauses_breakdown
    : [];

  // Reconstruct ordered clauses strictly in Financial -> Technical -> Others order,
  // using the same canonical deduplication signature as the 4-tab view model.
  const seenVisionKeys = new Set<string>();
  const normalizedAll: VisionNormalizedCriterion[] = [];
  rawClauses.forEach((c: any, idx: number) => {
    const evalStatus = normalizeCriterionDisplayStatus(c);
    const reqTypeRaw = String(c?.requirement_type || 'Others');
    const requirementType: 'Financial' | 'Technical' | 'Others' =
      reqTypeRaw === 'Financial'
        ? 'Financial'
        : reqTypeRaw === 'Technical'
          ? 'Technical'
          : 'Others';
    const clauseGroup: 'qualification_criterion' | 'mandatory_submission' | 'contract_term' =
      c?.clause_group === 'mandatory_submission'
        ? 'mandatory_submission'
        : c?.clause_group === 'contract_term' || c?.clause_group === 'informational'
          ? 'contract_term'
          : 'qualification_criterion';

    const evidenceRefs: GenericCompanyEvidenceRef[] = Array.isArray(c?.company_evidence_refs)
      ? c.company_evidence_refs
      : [];

    const critId = fmtSafeVal(c?.criterion_id || c?.clause_no, `CRIT_${idx + 1}`);
    const clauseNo = fmtSafeVal(c?.clause_no || c?.clause_number, `C-${idx + 1}`);
    const sourcePage = typeof c?.source_page === 'number' ? c.source_page : null;
    const tenderReq = fmtSafeVal(c?.tender_requirement, 'Not Specified in Document');
    const dedupSig = buildCriterionDedupSignature(critId, clauseNo, sourcePage, tenderReq);
    if (seenVisionKeys.has(dedupSig)) return;
    seenVisionKeys.add(dedupSig);

    normalizedAll.push({
      criterion_id: critId,
      clause_no: clauseNo,
      clause_title: fmtSafeVal(c?.clause_title, 'Extracted Criterion'),
      requirement_type: requirementType,
      clause_group: clauseGroup,
      tender_requirement: tenderReq,
      required_value: fmtSafeVal(c?.required_value, fmtSafeVal(c?.tender_requirement)),
      extracted_value: c?.extracted_value ?? null,
      extracted_unit: c?.extracted_unit ?? null,
      desire_value: fmtSafeVal(c?.desire_value, fmtSafeVal(c?.active_val)),
      jv_value: fmtSafeVal(c?.jv_value, jvResolution.policyStatus),
      combined_value: fmtSafeVal(c?.combined_value, fmtSafeVal(c?.active_val)),
      active_val: fmtSafeVal(c?.active_val || c?.desire_value, 'Verification pending'),
      status: fmtSafeVal(c?.status, evalStatus),
      active_status: fmtSafeVal(c?.active_status, fmtSafeVal(c?.status, evalStatus)),
      evaluation_status: evalStatus,
      verification_status: fmtSafeVal(c?.verification_status, 'NEEDS_REVIEW'),
      gap_notes: fmtSafeVal(c?.explanation || c?.gap_notes, 'None'),
      explanation: fmtSafeVal(c?.explanation || c?.gap_notes, 'Evaluated deterministically.'),
      required_doc: fmtSafeVal(c?.required_doc, 'Upload verified supporting document'),
      audited_category: c?.audited_category,
      parameter_key: c?.parameter_key,
      materiality: c?.materiality,
      measurement_conditions: c?.measurement_conditions,
      missing_evidence: c?.missing_evidence ?? null,
      review_status: c?.review_status,
      interpreted_requirement: c?.interpreted_requirement,
      extracted_company_values: c?.extracted_company_values,
      comparison_or_calculation_performed: c?.comparison_or_calculation_performed ?? null,
      ai_verification_reasoning: c?.ai_verification_reasoning,
      evidence_assessment_state: c?.evidence_assessment_state ?? null,
      rule_constraint_applied: c?.rule_constraint_applied ?? null,
      verification_mode: c?.verification_mode,
      verification_model_used: c?.verification_model_used ?? null,
      page_ref: fmtSafeVal(
        c?.page_ref,
        sourcePage ? `Page ${sourcePage}` : 'Not Specified in Document'
      ),
      source_page: sourcePage,
      company_evidence_refs: evidenceRefs,
      cannot_check_reason_code: c?.cannot_check_reason_code ?? c?.cannotCheckReasonCode ?? null,
      shortfall: c?.shortfall ?? null,
      retrieval_ledger: c?.retrieval_ledger ?? c?.retrievalLedger ?? null,
    });
  });

  normalizedAll.sort(
    (a, b) => (SECTION_RANK[a.requirement_type] || 9) - (SECTION_RANK[b.requirement_type] || 9)
  );

  // Preserve Corporate Qualification vs Proposal Readiness (mandatory_submission) vs Informational (contract_term)
  const qualificationCriteria = normalizedAll.filter(
    (c) => c.clause_group === 'qualification_criterion'
  );
  const submissionClauses = normalizedAll.filter(
    (c) => c.clause_group === 'mandatory_submission'
  );
  const contractClauses = normalizedAll.filter((c) => c.clause_group === 'contract_term');

  const checkedCriteria = normalizedAll.filter(
    (c) =>
      c.clause_group === 'qualification_criterion' &&
      c.evaluation_status !== 'CANNOT CHECK'
  );
  const uncheckedCriteria = normalizedAll.filter(
    (c) =>
      c.clause_group === 'qualification_criterion' &&
      c.evaluation_status === 'CANNOT CHECK'
  );
  const passedCount = qualificationCriteria.filter((c) => c.evaluation_status === 'PASS').length;
  const failedCount = qualificationCriteria.filter((c) => c.evaluation_status === 'FAIL').length;

  const canonicalClassified = normalizedAll.map((c) => ({
    category: classifyUnifiedCategory(c).category,
    evaluation_status: c.evaluation_status,
  }));
  const canonicalCounts = computeCanonicalCriterionCounts(canonicalClassified);
  const pendingProposalCount = deduplicateProposalReadinessItems(
    effectiveReport?.dual_evaluation?.proposal_readiness?.missing_items,
    normalizedAll
      .filter((c) => classifyUnifiedCategory(c).category === 'Checklist / Terms / Scope')
      .map((c) => ({
        criterion_id: c.criterion_id,
        clause_number: c.clause_no,
        source_page: c.source_page,
        requirement_summary: c.clause_title,
        evaluation_status: c.evaluation_status,
      }))
  ).length;
  const bannerPresentation = deriveBannerPresentationSummary(
    effectiveReport,
    canonicalClassified,
    pendingProposalCount
  );
  const canonicalExecutiveSummary =
    canonicalClassified.length > 0
      ? buildCanonicalCategorySummaryText(canonicalClassified, true)
      : fmtSafeVal(
        effectiveReport?.executive_summary || effectiveReport?.summary_line,
        'Deterministic Vision eligibility evaluation completed.'
      );

  const pageNums = normalizedAll
    .map((c) => c.source_page ?? parseInt(c.page_ref.replace(/\D/g, ''), 10))
    .filter((n) => Number.isFinite(n) && n > 0);
  const missingPagesForRange: number[] = Array.isArray(report?.completeness_audit?.missingPages)
    ? report.completeness_audit.missingPages
    : Array.isArray(report?.stage_telemetry?.missingPages)
      ? report.stage_telemetry.missingPages
      : [];
  const unreadablePagesForRange: number[] = Array.isArray(report?.completeness_audit?.unreadablePages)
    ? report.completeness_audit.unreadablePages
    : Array.isArray(report?.stage_telemetry?.unreadablePages)
      ? report.stage_telemetry.unreadablePages
      : [];
  const authoritativeTotalPages = Number(
    report?.processing_progress?.totalPages ??
    report?.stage_telemetry?.triageTotalPages ??
    report?.completeness_audit?.totalPages ??
    0
  );
  const authoritativeProcessedPages = Number(
    report?.processing_progress?.pagesProcessed ??
    (authoritativeTotalPages > 0
      ? Math.max(0, authoritativeTotalPages - missingPagesForRange.length - unreadablePagesForRange.length)
      : 0)
  );
  const authoritativePendingPages = Number(
    report?.processing_progress?.pagesPending ??
    Math.max(0, authoritativeTotalPages - authoritativeProcessedPages)
  );

  let dynamicPageRange: string;
  if (Number.isFinite(authoritativeTotalPages) && authoritativeTotalPages > 0) {
    const gapCount = new Set([...missingPagesForRange, ...unreadablePagesForRange]).size;
    const effectiveCovered = Math.max(
      0,
      Math.min(authoritativeTotalPages, authoritativeProcessedPages - (authoritativePendingPages === 0 ? gapCount : 0))
    );
    if (gapCount === 0 && authoritativePendingPages === 0 && effectiveCovered >= authoritativeTotalPages) {
      dynamicPageRange = `${authoritativeTotalPages}/${authoritativeTotalPages} pages (pp. 1–${authoritativeTotalPages})`;
    } else {
      const remaining = Math.max(gapCount, authoritativeTotalPages - effectiveCovered);
      dynamicPageRange = `${effectiveCovered}/${authoritativeTotalPages} pages (${remaining} missing/pending)`;
    }
  } else {
    dynamicPageRange =
      pageNums.length > 0 ? `pp. ${Math.min(...pageNums)}-${Math.max(...pageNums)}` : 'Document Source';
  }

  const verdict = fmtSafeVal(effectiveReport?.verdict, 'Cannot determine (Incomplete extraction)');
  const overallVerdict = fmtSafeVal(effectiveReport?.overall_verdict, 'CANNOT_DETERMINE');
  const corpStatus = fmtSafeVal(effectiveReport?.corporate_qualification_status, 'CANNOT_CHECK');
  const propStatus = fmtSafeVal(effectiveReport?.proposal_readiness_status, 'CANNOT_CHECK');

  const leadCompanyId = String(
    report?.lead_company_id ||
    report?.perspectives?.lead_company_id ||
    report?.company_profiles?.lead?.companyId ||
    'comp-desire-01'
  ).trim();
  const leadDisplayName =
    leadCompanyId === 'comp-desire-01'
      ? 'Desire Energy'
      : String(
        report?.lead_company_name ||
        report?.perspectives?.lead_company_name ||
        report?.company_profiles?.lead?.companyName ||
        leadCompanyId
      ).trim();

  const partnerDisplayName =
    jvResolution.selectedPartner?.name ||
    report?.perspectives?.selected_partner_name ||
    'Selected Partner';

  const effectiveBadge =
    effectiveOption === 'desire'
      ? `OPTION 1 — ${leadDisplayName.toUpperCase()} ALONE`
      : effectiveOption === 'jv'
        ? `OPTION 2 — ${partnerDisplayName.toUpperCase()} ALONE`
        : `OPTION 3 — ${leadDisplayName.toUpperCase()} + ${partnerDisplayName.toUpperCase()} (JV)`;

  const perspectiveLabel =
    activePerspReport?.perspective_label ||
    (effectiveOption === 'desire'
      ? `Option 1 — ${leadDisplayName} Alone`
      : effectiveOption === 'jv'
        ? `Option 2 — ${partnerDisplayName} Alone`
        : `Option 3 — ${leadDisplayName} + ${partnerDisplayName} (JV)`);

  const missingPages: number[] = Array.isArray(report?.completeness_audit?.missingPages)
    ? report.completeness_audit.missingPages
    : Array.isArray(report?.stage_telemetry?.missingPages)
      ? report.stage_telemetry.missingPages
      : [];
  const unreadablePages: number[] = Array.isArray(report?.completeness_audit?.unreadablePages)
    ? report.completeness_audit.unreadablePages
    : Array.isArray(report?.stage_telemetry?.unreadablePages)
      ? report.stage_telemetry.unreadablePages
      : [];

  const auditWarnings: string[] = Array.isArray(effectiveReport?.audit_warnings)
    ? effectiveReport.audit_warnings.map((w: any) => String(w))
    : Array.isArray(report?.audit_warnings)
      ? report.audit_warnings.map((w: any) => String(w))
      : [];
  const completenessBlocked = report?.completeness_audit?.canProduceDefinitiveVerdict === false;
  const hasUnresolvedConflicts = report?.conflict_report?.hasUnresolvedConflicts === true;

  if (completenessBlocked && report?.completeness_audit?.verdictOverrideReason) {
    const rsn = String(report.completeness_audit.verdictOverrideReason);
    if (!auditWarnings.includes(rsn)) auditWarnings.unshift(rsn);
  }

  const baseHeader = report?.header_summary || {};
  const tm = report?.tender_metadata || null;
  const pickMetaField = (field: any): string => {
    if (!field || typeof field !== 'object') return '';
    if (field.extractionStatus === 'NOT_FOUND_IN_DOCUMENT') return '';
    return fmtSafeVal(field.displayValue, '');
  };
  const NOT_FOUND_META = 'Not found in uploaded tender';

  const bidCapDetails = findBidCapacityDetails(normalizedAll);
  const rawBaseTenderVal = fmtSafeVal(pickMetaField(tm?.estimatedProjectCost) || baseHeader.tender_value, '');
  const safeBaseTenderVal =
    rawBaseTenderVal && !/\bbid(?:ding)?\s*capacity\b/i.test(rawBaseTenderVal)
      ? rawBaseTenderVal
      : '';
  const metaFormula = pickMetaField(tm?.bidCapacityFormula) || fmtSafeVal(baseHeader.bid_capacity_formula, '');
  const metaMinBidCap = pickMetaField(tm?.minimumBidCapacity) || fmtSafeVal(baseHeader.minimum_bid_capacity, '');
  const metaBidCapVars = pickMetaField(tm?.bidCapacityVariables) || fmtSafeVal(baseHeader.bid_capacity_variables, '');

  const headerDetails = {
    nameOfWork: pickMetaField(tm?.nameOfWork) || fmtSafeVal(baseHeader.name_of_work, '') || undefined,
    tenderReference: pickMetaField(tm?.tenderNoticeNumber) || fmtSafeVal(baseHeader.tender_reference, '') || undefined,
    department: pickMetaField(tm?.departmentOrAuthority) || fmtSafeVal(baseHeader.department, '') || undefined,
    circleOrDivision: pickMetaField(tm?.circleOrDivision) || fmtSafeVal(baseHeader.circle_or_division, '') || undefined,
    projectName: pickMetaField(tm?.projectName) || fmtSafeVal(baseHeader.project_name, '') || undefined,
    projectLocation: pickMetaField(tm?.projectLocation) || fmtSafeVal(baseHeader.project_location, '') || undefined,
    projectCategoryFromDocument:
      pickMetaField(tm?.projectCategoryFromDocument) || fmtSafeVal(baseHeader.project_category_from_document, '') || undefined,
    tenderValue:
      safeBaseTenderVal ||
      findEstimatedTenderValueText(normalizedAll, NOT_FOUND_META),
    ...bidCapDetails,
    ...(metaMinBidCap ? { minimumRequiredBidCapacity: metaMinBidCap } : {}),
    ...(metaFormula ? { bidCapacityFormula: metaFormula } : {}),
    ...(metaBidCapVars ? { bidCapacityVariables: metaBidCapVars } : {}),
    emd: fmtSafeVal(
      pickMetaField(tm?.emdBidSecurity) || baseHeader.emd,
      findClauseText(normalizedAll, ['earnest money', 'emd', 'bid security'], NOT_FOUND_META)
    ),
    fee: fmtSafeVal(
      pickMetaField(tm?.tenderFee) || baseHeader.fee || baseHeader.tender_fee,
      findClauseText(normalizedAll, ['tender fee', 'document fee', 'processing fee'], NOT_FOUND_META)
    ),
    pbg: fmtSafeVal(
      pickMetaField(tm?.securityDepositPbg) || baseHeader.security_deposit_pbg || baseHeader.pbg,
      findClauseText(normalizedAll, ['security deposit', 'pbg', 'performance security', 'performance guarantee'], NOT_FOUND_META)
    ),
    solvencyRequired: fmtSafeVal(
      pickMetaField(tm?.solvencyRequirement) || baseHeader.solvency_required,
      findClauseText(normalizedAll, ['solvency'], NOT_FOUND_META)
    ),
    contractorRegistration:
      pickMetaField(tm?.contractorRegistration) || fmtSafeVal(baseHeader.contractor_registration, '') || undefined,
    defectLiability: fmtSafeVal(
      pickMetaField(tm?.defectLiabilityPeriod) || baseHeader.defect_liability,
      findClauseText(normalizedAll, ['defect liability', 'dlp'], NOT_FOUND_META)
    ),
    completionPeriod: fmtSafeVal(
      pickMetaField(tm?.completionPeriod) || baseHeader.completion_period,
      findClauseText(normalizedAll, ['completion period', 'time for completion', 'execution period'], NOT_FOUND_META)
    ),
    trialRunPeriod: pickMetaField(tm?.trialRunPeriod) || fmtSafeVal(baseHeader.trial_run_period, '') || undefined,
    omPeriod: fmtSafeVal(
      pickMetaField(tm?.omDuration) || baseHeader.om_period,
      findClauseText(normalizedAll, ['o&m period', 'operation and maintenance', 'comprehensive o&m'], NOT_FOUND_META)
    ),
    bidValidityPeriod: pickMetaField(tm?.bidValidityPeriod) || fmtSafeVal(baseHeader.bid_validity_period, '') || undefined,
    preBidDate: fmtSafeVal(
      pickMetaField(tm?.preBidMeeting) || baseHeader.pre_bid_date,
      findClauseText(normalizedAll, ['pre-bid', 'pre bid'], NOT_FOUND_META)
    ),
    publishDate: fmtSafeVal(
      pickMetaField(tm?.publishOrDownloadPeriod) || baseHeader.publish_date,
      findClauseText(normalizedAll, ['publish date', 'due date', 'opening date'], NOT_FOUND_META)
    ),
    bidSubmissionDeadline:
      pickMetaField(tm?.bidSubmissionDeadline) || fmtSafeVal(baseHeader.bid_submission_deadline, '') || undefined,
    bidOpeningDate: pickMetaField(tm?.bidOpeningDate) || fmtSafeVal(baseHeader.bid_opening_date, '') || undefined,
  };

  const referenceHints = Array.isArray(report?.reference_hints)
    ? report.reference_hints.map((h: any) => ({
      sourceDataset: fmtSafeVal(h?.sourceDataset, 'historical_tenders'),
      recordId: fmtSafeVal(h?.recordId, 'N/A'),
      title: fmtSafeVal(h?.title, 'Historical Reference'),
      state: h?.state ?? null,
      department: h?.department ?? null,
      valueCr: typeof h?.valueCr === 'number' && !Number.isNaN(h.valueCr) ? h.valueCr : null,
      status: h?.status ?? null,
      isProofOfEligibility: false as const,
      nonEvaluativeOnly: true as const,
      advisoryNote: fmtSafeVal(
        h?.advisoryNote,
        'Non-evaluative historical context only — never establishes eligibility.'
      ),
    }))
    : [];

  const desireTabBadge = report?.perspectives?.desire
    ? compactBadgeForPerspectiveReport(report.perspectives.desire, report)
    : bannerPresentation.compactOverallVerdictBadge;
  const jvTabBadge = !jvResolution.hasSelectedPartner
    ? 'NO PARTNER'
    : report?.perspectives?.jv
      ? compactBadgeForPerspectiveReport(report.perspectives.jv, report)
      : 'CANNOT DETERMINE';
  const combinedTabBadge = !jvResolution.hasSelectedPartner
    ? desireTabBadge
    : jvResolution.policyStatus === 'PROHIBITED'
      ? 'JV PROHIBITED'
      : report?.perspectives?.combined
        ? compactBadgeForPerspectiveReport(report.perspectives.combined, report)
        : bannerPresentation.compactOverallVerdictBadge;

  const entityName =
    effectiveOption === 'desire'
      ? `${leadDisplayName} Alone`
      : effectiveOption === 'jv'
        ? `${partnerDisplayName} Alone`
        : `${leadDisplayName} + ${partnerDisplayName} (JV)`;

  // D4.4.63: Keep tender JV policy and active evaluation perspective strictly separate.
  // Standalone perspectives (Option 1 / Option 2) must NEVER display "JV Consortium Active".
  const perspectivePolicyNotice =
    effectiveOption === 'desire'
      ? `Standalone evaluation — ${leadDisplayName} Alone. Tender JV policy: ${jvResolution.policyStatus}. No consortium active in this perspective.`
      : effectiveOption === 'jv'
        ? `Standalone evaluation — ${partnerDisplayName} Alone. Tender JV policy: ${jvResolution.policyStatus}. No consortium active in this perspective.`
        : effectiveReport?.jv_evaluation?.reason ||
        `Consortium evaluation — ${leadDisplayName} + ${partnerDisplayName} (Tender JV policy: ${jvResolution.policyStatus}). Evaluated using existing platform JV methodology.`;

  const perspectiveJvResolution: JvSelectionResolution = {
    ...jvResolution,
    effectiveMode: effectiveOption,
    policyNotice: perspectivePolicyNotice,
  };

  return {
    isVisionReport: true,
    showPercentageScores: false,
    activePerspectiveKey: effectiveOption,
    perspectiveLabel,
    badge: effectiveBadge,
    entityName,
    evaluatedEntities: effectiveReport?.evaluated_entities,
    jvConstitution:
      effectiveOption === 'combined'
        ? (effectiveReport?.jv_constitution ?? report?.perspectives?.combined?.jv_constitution ?? null)
        : null,
    jvRulesAudit:
      effectiveOption === 'combined'
        ? (effectiveReport?.jv_rules_audit ?? report?.perspectives?.combined?.jv_rules_audit ?? null)
        : null,
    verdict,
    overallVerdict,
    corporateQualificationStatus: corpStatus,
    proposalReadinessStatus: propStatus,
    bannerPresentation,
    isNewEngine: true,
    rendered_text: effectiveReport?.rendered_text ?? report?.rendered_text,
    score: null,
    fulfilled_pct: `${bannerPresentation.corporateQualificationLabel} (${canonicalCounts.passCount} PASS / ${canonicalCounts.failCount} FAIL / ${canonicalCounts.cannotCheckCount} CANNOT CHECK)`,
    recommendation: fmtSafeVal(
      effectiveReport?.recommendation || report?.recommendation,
      'Review deterministic clause findings and verified company evidence.'
    ),
    headerDetails,
    dynamicPageRange,
    totalClauseCount: canonicalCounts.total,
    executive_summary: canonicalExecutiveSummary,
    summary_counts: {
      total_criteria: qualificationCriteria.length,
      checked_count: checkedCriteria.length,
      matched: passedCount,
      not_eligible: failedCount,
      data_missing: uncheckedCriteria.length,
      submission_items: submissionClauses.length,
      contract_items: contractClauses.length,
    },
    canonical_counts: canonicalCounts,
    orderedCriteria: normalizedAll,
    checkedCriteria,
    uncheckedCriteria,
    submissionClauses,
    contractClauses,
    topSummaryItems: mapTopCardItems(effectiveReport?.top_card, effectiveReport?.sections),
    tabScores: {
      desire: desireTabBadge,
      jv: jvTabBadge,
      combined: combinedTabBadge,
    },
    auditWarnings,
    missingPages,
    unreadablePages,
    hasUnresolvedConflicts,
    completenessBlocked,
    jvResolution: perspectiveJvResolution,
    referenceHints,
  };
}

function escapeHtml(text: unknown): string {
  return fmtSafeVal(text, '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

export function buildPrintableEligibilityReportHtml(
  report: any,
  perspective: any,
  buildStamp: { commit_sha?: string; vercel_env?: string; build_time?: string }
): string {
  const isVision = Boolean(perspective?.isVisionReport || isVisionPipelineReport(report));
  const dateStr = new Date().toLocaleDateString('en-IN', {
    day: 'numeric',
    month: 'short',
    year: 'numeric',
    hour: '2-digit',
    minute: '2-digit',
  });

  const rowsToPrint: any[] = isVision
    ? perspective?.orderedCriteria || []
    : [...(perspective?.checkedCriteria || []), ...(perspective?.uncheckedCriteria || [])];

  const warnings: string[] = Array.isArray(perspective?.auditWarnings)
    ? perspective.auditWarnings
    : [];

  const bannerPres: BannerPresentationSummary | undefined = perspective?.bannerPresentation;
  const summaryLine = isVision
    ? `<strong>Verdict:</strong> ${escapeHtml(bannerPres?.bannerVerdictText ?? perspective.verdict)} | <strong>Corporate Qualification:</strong> ${escapeHtml(bannerPres?.corporateQualificationLabel ?? perspective.corporateQualificationStatus)} | <strong>Proposal Readiness:</strong> ${escapeHtml(bannerPres?.proposalReadinessLabel ?? perspective.proposalReadinessStatus)} | <strong>JV Mode:</strong> ${escapeHtml(perspective.jvResolution?.policyStatus || 'DESIRE_ALONE')}`
    : `<strong>Verdict:</strong> ${escapeHtml(perspective.verdict)} | <strong>Score:</strong> ${escapeHtml(perspective.fulfilled_pct ?? 'N/A')} (passed ${perspective?.summary_counts?.matched ?? 0} ÷ checked ${perspective?.summary_counts?.checked_count ?? 0})`;

  const renderBadgeClass = (st: string) => {
    const up = st.toUpperCase();
    if (up === 'PASS' || up === 'MATCH') return 'badge-match';
    if (up === 'FAIL' || up === 'NOT ELIGIBLE' || up === 'NOT MATCHING') return 'badge-fail';
    return 'badge-missing';
  };

  const pdfLeadCompanyId = String(
    report?.lead_company_id ||
      report?.perspectives?.lead_company_id ||
      report?.company_profiles?.lead?.companyId ||
      'comp-desire-01'
  ).trim();
  const pdfLeadCompanyName = String(
    report?.lead_company_name ||
      report?.perspectives?.lead_company_name ||
      report?.company_profiles?.lead?.companyName ||
      (pdfLeadCompanyId === 'comp-desire-01' ? 'DESIRE ENERGY SOLUTIONS PRIVATE LIMITED' : pdfLeadCompanyId)
  ).trim();
  const pdfLeadCin = String(
    report?.company_profiles?.lead?.cin ||
      report?.perspectives?.desire?.company_profile?.cin ||
      (pdfLeadCompanyId === 'comp-desire-01' ? 'U40106RJ2011PTC034878' : 'Unavailable')
  ).trim() || 'Unavailable';

  return `
    <!DOCTYPE html>
    <html>
      <head>
        <title>Tender Eligibility Report - ${escapeHtml(fmtSafeVal(report?.tender_id, 'Evaluation'))}</title>
        <style>
          @page { size: A4 portrait; margin: 12mm; }
          body { font-family: 'Segoe UI', Roboto, sans-serif; color: #0f172a; background: #fff; margin: 0; padding: 0; font-size: 9.5pt; line-height: 1.4; }
          .header { border-bottom: 3px solid #059669; padding-bottom: 8px; margin-bottom: 12px; display: flex; justify-content: space-between; align-items: flex-start; }
          .logo { font-size: 15pt; font-weight: 800; color: #065f46; letter-spacing: 0.5px; }
          .sub-logo { font-size: 8pt; color: #475569; font-weight: 600; font-family: monospace; }
          .report-meta { text-align: right; font-size: 8pt; color: #475569; }
          .summary-card { background: #f8fafc; border: 1px solid #cbd5e1; border-radius: 8px; padding: 10px; margin-bottom: 12px; }
          .warning-box { background: #fffbeb; border: 1px solid #f59e0b; border-radius: 8px; padding: 8px 10px; margin-bottom: 12px; font-size: 8pt; color: #92400e; }
          .grid-10 { display: grid; grid-template-columns: repeat(5, 1fr); gap: 6px; margin-bottom: 12px; font-size: 8pt; }
          .hdr-item { background: #fff; border: 1px solid #e2e8f0; border-radius: 6px; padding: 6px; }
          .hdr-lbl { font-size: 7pt; font-weight: bold; color: #64748b; text-transform: uppercase; display: block; }
          .hdr-val { font-weight: bold; color: #0f172a; margin-top: 2px; }
          table { width: 100%; border-collapse: collapse; margin-top: 8px; font-size: 8pt; }
          th { background: #0f172a; color: #f8fafc; font-family: monospace; font-size: 7.5pt; text-transform: uppercase; text-align: left; padding: 6px; }
          td { border-bottom: 1px solid #e2e8f0; padding: 6px; vertical-align: top; }
          tr:nth-child(even) { background: #f8fafc; }
          .badge-match { background: #d1fae5; color: #065f46; font-weight: bold; padding: 2px 6px; border-radius: 8px; }
          .badge-fail { background: #fee2e2; color: #991b1b; font-weight: bold; padding: 2px 6px; border-radius: 8px; }
          .badge-missing { background: #fef3c7; color: #92400e; font-weight: bold; padding: 2px 6px; border-radius: 8px; }
          .footer { margin-top: 20px; border-top: 1px solid #e2e8f0; padding-top: 6px; font-size: 7.5pt; color: #64748b; display: flex; justify-content: space-between; }
        </style>
      </head>
      <body>
        <div class="header">
          <div>
            <div class="logo">${escapeHtml(pdfLeadCompanyName.toUpperCase())}</div>
            <div class="sub-logo">TENDER QUALIFICATION & ELIGIBILITY REPORT</div>
          </div>
          <div class="report-meta">
            <div><strong>Date:</strong> ${escapeHtml(dateStr)}</div>
            <div><strong>Perspective:</strong> ${escapeHtml(perspective?.badge)}</div>
            <div><strong>Document:</strong> ${escapeHtml(fmtSafeVal(report?.filename, 'Tender PDF'))}</div>
          </div>
        </div>

        <div class="summary-card">
          <h2 style="margin: 0 0 6px 0; font-size: 11pt; color: #064e3b;">${escapeHtml(fmtSafeVal(report?.tender_title))}</h2>
          <div style="font-size: 8.5pt;">${summaryLine}</div>
        </div>

        ${warnings.length > 0 ? `
          <div class="warning-box">
            <strong>Extraction &amp; Audit Warnings:</strong>
            <ul style="margin: 4px 0 0 16px; padding: 0;">
              ${warnings.map((w) => `<li>${escapeHtml(w)}</li>`).join('')}
            </ul>
          </div>
        ` : ''}

        <div class="grid-10">
          <div class="hdr-item"><span class="hdr-lbl">Tender Value</span><div class="hdr-val">${escapeHtml(perspective?.headerDetails?.tenderValue)}</div></div>
          <div class="hdr-item"><span class="hdr-lbl">EMD Amount</span><div class="hdr-val">${escapeHtml(perspective?.headerDetails?.emd)}</div></div>
          <div class="hdr-item"><span class="hdr-lbl">Tender Fee</span><div class="hdr-val">${escapeHtml(perspective?.headerDetails?.fee)}</div></div>
          <div class="hdr-item"><span class="hdr-lbl">PBG / Deposit</span><div class="hdr-val">${escapeHtml(perspective?.headerDetails?.pbg)}</div></div>
          <div class="hdr-item"><span class="hdr-lbl">Solvency Req.</span><div class="hdr-val">${escapeHtml(perspective?.headerDetails?.solvencyRequired)}</div></div>
          <div class="hdr-item"><span class="hdr-lbl">Defect Liability</span><div class="hdr-val">${escapeHtml(perspective?.headerDetails?.defectLiability)}</div></div>
          <div class="hdr-item"><span class="hdr-lbl">Completion Period</span><div class="hdr-val">${escapeHtml(perspective?.headerDetails?.completionPeriod)}</div></div>
          <div class="hdr-item"><span class="hdr-lbl">O&amp;M Period</span><div class="hdr-val">${escapeHtml(perspective?.headerDetails?.omPeriod)}</div></div>
          <div class="hdr-item"><span class="hdr-lbl">Pre-Bid Date</span><div class="hdr-val">${escapeHtml(perspective?.headerDetails?.preBidDate)}</div></div>
          <div class="hdr-item"><span class="hdr-lbl">Publish Date</span><div class="hdr-val">${escapeHtml(perspective?.headerDetails?.publishDate)}</div></div>
        </div>

        <h3 style="font-size: 9.5pt; color: #064e3b; margin: 10px 0 4px 0;">Top Summary Evaluation Card (Financial → Technical → Others)</h3>
        <table style="margin-top: 0;">
          <thead>
            <tr>
              <th style="width: 22%;">Category</th>
              <th style="width: 53%;">Summary &amp; Reason</th>
              <th style="width: 15%;">Clause Page</th>
              <th style="width: 10%;">Verdict</th>
            </tr>
          </thead>
          <tbody>
            ${(perspective?.topSummaryItems || []).map((item: any) => `
              <tr>
                <td><strong>${escapeHtml(item.label)}</strong></td>
                <td>${escapeHtml(item.reason)}</td>
                <td>${escapeHtml(item.pages)}</td>
                <td><span class="${renderBadgeClass(String(item.status || 'CANNOT CHECK'))}">${escapeHtml(item.status)}</span></td>
              </tr>
            `).join('')}
          </tbody>
        </table>

        <h3 style="font-size: 9.5pt; color: #064e3b; margin: 14px 0 4px 0;">Criteria Evaluation Breakdown (${rowsToPrint.length} Criteria)</h3>
        <table>
          <thead>
            <tr>
              <th>Section &amp; Clause</th>
              <th>Tender Requirement</th>
              <th>Company Evidence &amp; Provenance</th>
              <th>Status</th>
              <th>Reasoning</th>
            </tr>
          </thead>
          <tbody>
            ${rowsToPrint.map((c: any) => {
    const statusLabel = isVision ? (c.evaluation_status || 'CANNOT CHECK') : (c.active_status || 'CANNOT BE CHECKED');
    const refsHtml = Array.isArray(c.company_evidence_refs) && c.company_evidence_refs.length > 0
      ? `<div style="margin-top:3px;font-size:7pt;color:#475569;">${c.company_evidence_refs.map((r: any) => `${escapeHtml(r.sourceDocument)} [${escapeHtml(r.sourcePageOrRef)}] (${escapeHtml(r.verificationStatus)}${r.validUpto ? `, valid=${escapeHtml(r.validUpto)}` : ''}${r.isExpired ? ', EXPIRED' : ''})`).join('; ')}</div>`
      : '';
    return `
                <tr>
                  <td><strong>${escapeHtml(fmtSafeVal(c.requirement_type))}</strong><br/>${escapeHtml(fmtSafeVal(c.clause_no))} (${escapeHtml(fmtSafeVal(c.page_ref))})<br/>${escapeHtml(fmtSafeVal(c.clause_title))}</td>
                  <td>${escapeHtml(fmtSafeVal(c.tender_requirement))}</td>
                  <td>${escapeHtml(fmtSafeVal(c.active_val || c.desire_value))}${refsHtml}</td>
                  <td><span class="${renderBadgeClass(String(statusLabel))}">${escapeHtml(statusLabel)}</span></td>
                  <td>${escapeHtml(fmtSafeVal(c.explanation || c.gap_notes, 'None'))}</td>
                </tr>
              `;
  }).join('')}
          </tbody>
        </table>

        <div class="footer">
          <span>Evaluated Primary Bidder: <strong>${escapeHtml(pdfLeadCompanyName)}</strong> (CIN: <strong>${escapeHtml(pdfLeadCin)}</strong>).</span>
          <span>Build: <strong>${escapeHtml(report?.build_info?.commit_sha || buildStamp?.commit_sha || 'dev')}</strong> | Env: <strong>${escapeHtml(report?.build_info?.vercel_env || buildStamp?.vercel_env || 'local')}</strong></span>
        </div>
      </body>
    </html>
  `;
}

// ─── PHASE D3L: UNIFIED 4-TAB CHECK ELIGIBILITY MODEL & GUARDRAILS ───────────

export type CriterionReviewCategory =
  | 'Financial'
  | 'Technical'
  | 'Others'
  | 'Checklist / Terms / Scope';

export type CriterionReviewerWorkflowStatus = 'VERIFIED' | 'APPROVED' | 'EDITED' | 'REJECTED';

export interface UnifiedCriterionReviewItem {
  criterion_id: string;
  clause_number: string;
  source_page: number | null;
  category: CriterionReviewCategory;
  audited_category: string;
  materiality: string;
  materiality_group: 'MANDATORY' | 'CONTRACT_INFO';
  requirement_summary: string;
  verbatim_quote: string;
  parameter_key: string;
  extracted_value: string | number | null;
  extracted_unit: string | null;
  measurement_conditions: string;
  company_evidence_summary: string;
  company_evidence_refs: GenericCompanyEvidenceRef[];
  cannot_check_reason_code?: CannotCheckReasonCode | null;
  shortfall?: DeterministicShortfallResult | null;
  retrieval_ledger?: RetrievalCompletenessLedger | null;
  evidence_sources: string[];
  verification_status: string;
  review_status: CriterionReviewerWorkflowStatus;
  evaluation_status: UiDisplayStatus;
  missing_evidence_or_explanation: string;
  interpreted_requirement?: string;
  extracted_company_values?: string;
  comparison_or_calculation_performed?: string;
  ai_verification_reasoning?: string;
  evidence_assessment_state?: string;
  rule_constraint_applied?: string;
  verification_mode?: string;
  verification_model_used?: string | null;
  edited_value?: string;
  correction_reason?: string;
}

export interface UnifiedReconstructedCell {
  value: string;
  colSpan: number;
  rowSpan: number;
  unit?: string | null;
  isEmptyStructural?: boolean;
  uncertaintyFlag?: string;
  uncertaintyReason?: string | null;
}

export interface UnifiedReconstructedRow {
  rowIndex: number;
  sourcePage: number;
  isHeaderRow: boolean;
  isSubtotalOrTotalRow: boolean;
  cells: UnifiedReconstructedCell[];
}

export interface UnifiedReconstructedTable {
  table_index: number;
  table_identifier: string;
  title: string;
  start_page: number;
  end_page: number;
  category: string;
  is_multi_page: boolean;
  continues_from_previous_page: boolean;
  continues_to_next_page: boolean;
  header_levels: Array<{
    level: number;
    headers: Array<{ title: string; colSpan: number; rowSpan: number }>;
  }>;
  flat_headers: string[];
  rows: UnifiedReconstructedRow[];
  footnotes: string[];
  reconstruction_confidence: number;
  reliability_status: 'RELIABLE' | 'NEEDS_REVIEW' | 'UNRELIABLE';
  quality_issues: string[];
  financial_total_checks: Array<{
    totalRowIndex: number;
    colIndex: number;
    declaredTotal: number;
    computedSum: number;
    unit: string | null;
    matches: boolean;
    reason: string;
  }>;
}

export interface UnifiedDualEvaluationView {
  corporate_qualification: {
    status: 'PASS' | 'FAIL' | 'CANNOT CHECK';
    summary: string;
    financial_status: 'PASS' | 'FAIL' | 'CANNOT CHECK';
    technical_status: 'PASS' | 'FAIL' | 'CANNOT CHECK';
    others_status: 'PASS' | 'FAIL' | 'CANNOT CHECK';
  };
  proposal_readiness: {
    status: 'READY' | 'INCOMPLETE';
    summary: string;
    missing_items: string[];
  };
  overall_verdict: 'ELIGIBLE' | 'NOT ELIGIBLE' | 'CANNOT DETERMINE' | 'INCOMPLETE EXTRACTION';
  overall_verdict_text: string;
  jv_evaluation: {
    policyStatus: 'PERMITTED' | 'PROHIBITED' | 'NOT_SPECIFIED';
    selectedPartnerName: string | null;
    poolingPermitted: boolean;
    reason: string;
    sourcePage: number | null;
    sourceQuote: string | null;
  };
  completeness_warnings: string[];
}

export interface CheckEligibilityFourTabModel {
  criteria: UnifiedCriterionReviewItem[];
  counts: {
    total: number;
    financial: number;
    technical: number;
    others: number;
    checklistTermsScope: number;
    passCount: number;
    failCount: number;
    cannotCheckCount: number;
    infoCount: number;
  };
  tables: UnifiedReconstructedTable[];
  dualEvaluation: UnifiedDualEvaluationView;
  finalReport: {
    tenderTitle: string;
    tenderReference: string;
    filename: string;
    executiveSummary: string;
    financialCriteria: UnifiedCriterionReviewItem[];
    technicalCriteria: UnifiedCriterionReviewItem[];
    otherCriteria: UnifiedCriterionReviewItem[];
    missingDocuments: string[];
    auditWarnings: string[];
    renderedText: string;
    markdownReport: string;
  };
}

function buildCriterionDedupSignature(
  critId: string,
  clauseNo: string,
  sourcePage: number | null,
  quote: string
): string {
  return `${critId}::${clauseNo}::${sourcePage ?? ''}::${quote.slice(0, 60).toLowerCase()}`;
}

export function computeCanonicalCriterionCounts(
  items: Array<{ category: CriterionReviewCategory; evaluation_status: UiDisplayStatus }>
): CanonicalCriterionCounts {
  return {
    total: items.length,
    financial: items.filter((c) => c.category === 'Financial').length,
    technical: items.filter((c) => c.category === 'Technical').length,
    others: items.filter((c) => c.category === 'Others').length,
    checklistTermsScope: items.filter((c) => c.category === 'Checklist / Terms / Scope').length,
    passCount: items.filter((c) => c.evaluation_status === 'PASS').length,
    failCount: items.filter((c) => c.evaluation_status === 'FAIL').length,
    cannotCheckCount: items.filter((c) => c.evaluation_status === 'CANNOT CHECK').length,
    infoCount: items.filter((c) => c.evaluation_status === 'INFO').length,
  };
}

function formatCategoryCountLine(
  label: string,
  items: Array<{ evaluation_status: UiDisplayStatus }>
): string {
  const pass = items.filter((i) => i.evaluation_status === 'PASS').length;
  const fail = items.filter((i) => i.evaluation_status === 'FAIL').length;
  const cannot = items.filter((i) => i.evaluation_status === 'CANNOT CHECK').length;
  const info = items.filter((i) => i.evaluation_status === 'INFO').length;
  return `${label}: ${pass} PASS, ${fail} FAIL, ${cannot} CANNOT CHECK${info > 0 ? `, ${info} INFO` : ''}.`;
}

export function buildCanonicalCategorySummaryText(
  items: Array<{ category: CriterionReviewCategory; evaluation_status: UiDisplayStatus }>,
  includeChecklistSection: boolean = true
): string {
  const fin = items.filter((i) => i.category === 'Financial');
  const tech = items.filter((i) => i.category === 'Technical');
  const oth = items.filter((i) => i.category === 'Others');
  const chk = items.filter((i) => i.category === 'Checklist / Terms / Scope');
  const parts = [
    formatCategoryCountLine('Financial', fin),
    formatCategoryCountLine('Technical', tech),
    formatCategoryCountLine('Others', oth),
  ];
  if (includeChecklistSection && chk.length > 0) {
    parts.push(formatCategoryCountLine('Proposal Readiness / Checklist', chk));
  }
  return parts.join(' ');
}

function extractLeadingCriterionId(text: string): string | null {
  const match = String(text || '').trim().match(/^\[?([A-Za-z]+_[0-9A-Za-z_-]+)\]?(?=\s|\(|:|$)/);
  return match ? match[1].toUpperCase() : null;
}

/**
 * Deduplicates Proposal Readiness items across backend `dual_evaluation.proposal_readiness.missing_items`
 * and normalized `checklistCriteria` using canonical criterion IDs so each criterion (e.g. CRIT_08, CRIT_09)
 * appears exactly once while preserving description, clause/page context, status, and readiness gap reason.
 */
export function deduplicateProposalReadinessItems(
  rawMissingItems: unknown,
  checklistCriteria: Array<{
    criterion_id: string;
    clause_number: string;
    source_page: number | null;
    requirement_summary: string;
    evaluation_status: UiDisplayStatus;
  }>
): string[] {
  const pendingChecklist = checklistCriteria.filter(
    (c) => c.evaluation_status !== 'PASS' && c.evaluation_status !== 'INFO'
  );
  const checklistById = new Map<string, (typeof pendingChecklist)[number]>();
  for (const c of pendingChecklist) {
    const key = String(c.criterion_id || '').trim().toUpperCase();
    if (key && !checklistById.has(key)) {
      checklistById.set(key, c);
    }
  }

  const seenKeys = new Set<string>();
  const deduped: string[] = [];

  const rawArr = Array.isArray(rawMissingItems) ? rawMissingItems : [];
  for (const entry of rawArr) {
    const text = fmtSafeVal(entry, '').trim();
    if (!text) continue;
    const critId = extractLeadingCriterionId(text);
    const dedupKey = critId ? `ID::${critId}` : `TXT::${text.replace(/\s+/g, ' ').toLowerCase()}`;
    if (seenKeys.has(dedupKey)) continue;
    seenKeys.add(dedupKey);

    const matchedCrit = critId ? checklistById.get(critId) : undefined;
    if (matchedCrit) {
      const hasStatusTag = /\[(PASS|FAIL|CANNOT CHECK|INFO)\]/i.test(text);
      const colonIdx = text.indexOf(':');
      const rest = colonIdx >= 0 ? text.slice(colonIdx + 1).trim() : text;
      const clausePrefix = `${matchedCrit.criterion_id} (${matchedCrit.clause_number}, p.${matchedCrit.source_page ?? 'N/A'})`;
      const enriched = hasStatusTag
        ? text
        : `${clausePrefix} [${matchedCrit.evaluation_status}]: ${rest || matchedCrit.requirement_summary}`;
      deduped.push(enriched);
    } else {
      deduped.push(text);
    }
  }

  for (const c of pendingChecklist) {
    const critId = String(c.criterion_id || '').trim().toUpperCase();
    const dedupKey = critId
      ? `ID::${critId}`
      : `TXT::${c.requirement_summary.replace(/\s+/g, ' ').toLowerCase()}`;
    if (seenKeys.has(dedupKey)) continue;
    seenKeys.add(dedupKey);
    deduped.push(
      `${c.criterion_id} (${c.clause_number}, p.${c.source_page ?? 'N/A'}) [${c.evaluation_status}]: ${c.requirement_summary}`
    );
  }

  return deduped;
}

function normalizeCorporateQualificationDisplay(
  raw: unknown,
  fallbackItems: Array<{ category: CriterionReviewCategory; evaluation_status: UiDisplayStatus }>
): 'PASS' | 'FAIL' | 'CANNOT CHECK' {
  const s = String(raw || '').trim().toUpperCase();
  if (s === 'PASS') return 'PASS';
  if (s === 'FAIL') return 'FAIL';
  if (s === 'CANNOT CHECK' || s === 'CANNOT_CHECK') return 'CANNOT CHECK';

  const corpItems = fallbackItems.filter((c) => c.category !== 'Checklist / Terms / Scope');
  if (corpItems.some((c) => c.evaluation_status === 'FAIL')) return 'FAIL';
  if (corpItems.length === 0 || corpItems.some((c) => c.evaluation_status === 'CANNOT CHECK')) {
    return 'CANNOT CHECK';
  }
  return 'PASS';
}

function normalizeProposalReadinessDisplay(
  raw: unknown,
  pendingProposalCount: number
): 'READY' | 'INCOMPLETE' {
  const s = String(raw || '').trim().toUpperCase();
  if (s === 'READY' && pendingProposalCount === 0) return 'READY';
  return 'INCOMPLETE';
}

function parseExplicitCanonicalVerdict(raw: unknown): CanonicalOverallVerdictDisplay | null {
  const s = String(raw || '').trim().toUpperCase();
  if (s === 'ELIGIBLE' || s === 'QUALIFIED_AND_READY') return 'ELIGIBLE';
  if (s === 'NOT ELIGIBLE' || s === 'DISQUALIFIED') return 'NOT ELIGIBLE';
  if (s === 'INCOMPLETE EXTRACTION' || s === 'INCOMPLETE_EXTRACTION') return 'INCOMPLETE EXTRACTION';
  if (
    s === 'CANNOT DETERMINE' ||
    s === 'CANNOT_DETERMINE' ||
    s === 'QUALIFIED_BUT_PROPOSAL_INCOMPLETE'
  ) {
    return 'CANNOT DETERMINE';
  }
  return null;
}

/**
 * Pure presentation mapping for Top Summary Banner, Option tabs, Tab 3, and Tab 4:
 * - Uses canonical overall verdict from completed assessment (never substitutes Corporate Qualification).
 * - Maps INCOMPLETE EXTRACTION -> compact display label 'INCOMPLETE'.
 * - Keeps Corporate Qualification ('PASS' | 'FAIL' | 'CANNOT CHECK') and Proposal Readiness ('READY' | 'INCOMPLETE') strictly separate.
 */
export function deriveBannerPresentationSummary(
  report: any,
  classifiedCriteria: Array<{ category: CriterionReviewCategory; evaluation_status: UiDisplayStatus }>,
  pendingProposalCount: number
): BannerPresentationSummary {
  const dualFromReport = report?.dual_evaluation;
  const completenessBlocked = Boolean(
    report?.completeness_audit &&
    (report.completeness_audit.canProduceDefinitiveVerdict === false ||
      report.completeness_audit.isComplete === false)
  );

  const corpLabel = normalizeCorporateQualificationDisplay(
    dualFromReport?.corporate_qualification?.status || report?.corporate_qualification_status,
    classifiedCriteria
  );
  const propLabel = normalizeProposalReadinessDisplay(
    dualFromReport?.proposal_readiness?.status || report?.proposal_readiness_status,
    pendingProposalCount
  );

  const explicitCanonical =
    parseExplicitCanonicalVerdict(report?.canonical_overall_verdict) ??
    parseExplicitCanonicalVerdict(dualFromReport?.overall_verdict) ??
    parseExplicitCanonicalVerdict(report?.overall_verdict);

  let canonicalOverallVerdict: CanonicalOverallVerdictDisplay;
  if (completenessBlocked || explicitCanonical === 'INCOMPLETE EXTRACTION') {
    canonicalOverallVerdict = 'INCOMPLETE EXTRACTION';
  } else if (explicitCanonical) {
    canonicalOverallVerdict = explicitCanonical;
  } else if (corpLabel === 'FAIL') {
    canonicalOverallVerdict = 'NOT ELIGIBLE';
  } else if (corpLabel === 'PASS' && propLabel === 'READY') {
    canonicalOverallVerdict = 'ELIGIBLE';
  } else {
    canonicalOverallVerdict = 'CANNOT DETERMINE';
  }

  const compactOverallVerdictBadge: BannerPresentationSummary['compactOverallVerdictBadge'] =
    canonicalOverallVerdict === 'INCOMPLETE EXTRACTION' ? 'INCOMPLETE' : canonicalOverallVerdict;

  const rawVerdictText = fmtSafeVal(report?.verdict, '');
  let bannerVerdictText: string;
  if (canonicalOverallVerdict === 'INCOMPLETE EXTRACTION') {
    bannerVerdictText = 'INCOMPLETE';
  } else if (
    canonicalOverallVerdict === 'CANNOT DETERMINE' &&
    /^cannot determine\b/i.test(rawVerdictText)
  ) {
    bannerVerdictText = rawVerdictText;
  } else if (
    canonicalOverallVerdict === 'NOT ELIGIBLE' &&
    /^not eligible\b/i.test(rawVerdictText)
  ) {
    bannerVerdictText = rawVerdictText;
  } else if (
    canonicalOverallVerdict === 'ELIGIBLE' &&
    /^eligible\b/i.test(rawVerdictText)
  ) {
    bannerVerdictText = rawVerdictText;
  } else {
    bannerVerdictText = canonicalOverallVerdict;
  }

  const verdictTone: BannerPresentationSummary['verdictTone'] =
    canonicalOverallVerdict === 'ELIGIBLE'
      ? 'emerald'
      : canonicalOverallVerdict === 'NOT ELIGIBLE'
        ? 'rose'
        : 'amber';

  return {
    canonicalOverallVerdict,
    compactOverallVerdictBadge,
    bannerVerdictText,
    corporateQualificationLabel: corpLabel,
    proposalReadinessLabel: propLabel,
    verdictTone,
  };
}

function classifyUnifiedCategory(raw: any): {
  category: CriterionReviewCategory;
  auditedCategory: string;
  materiality: string;
  materialityGroup: 'MANDATORY' | 'CONTRACT_INFO';
} {
  const grp = String(raw?.clause_group || '').toLowerCase();
  const reqType = String(raw?.requirement_type || raw?.category || '').toLowerCase();
  const auditedRaw = String(raw?.audited_category || '').toUpperCase();
  const matRaw = String(raw?.materiality || '').toUpperCase();

  if (
    grp === 'mandatory_submission' ||
    grp === 'contract_term' ||
    raw?.is_eligibility_criterion === false ||
    auditedRaw.includes('CHECKLIST') ||
    auditedRaw.includes('SUBMISSION') ||
    auditedRaw.includes('CONTRACT') ||
    auditedRaw.includes('SPECS') ||
    reqType.includes('checklist') ||
    reqType.includes('submission') ||
    reqType.includes('contract') ||
    reqType.includes('scope') ||
    reqType.includes('specs') ||
    matRaw.includes('CHECKLIST') ||
    matRaw.includes('CONTRACT')
  ) {
    const isContract =
      grp === 'contract_term' ||
      auditedRaw.includes('CONTRACT') ||
      auditedRaw.includes('SPECS') ||
      reqType.includes('contract') ||
      reqType.includes('scope') ||
      reqType.includes('specs') ||
      matRaw.includes('CONTRACT');
    return {
      category: 'Checklist / Terms / Scope',
      auditedCategory:
        auditedRaw || (isContract ? 'CONTRACT_TERMS' : 'BID_SUBMISSION_CHECKLIST'),
      materiality: matRaw || (isContract ? 'CONTRACTUAL' : 'MANDATORY'),
      materialityGroup: isContract ? 'CONTRACT_INFO' : 'MANDATORY',
    };
  }

  if (reqType.includes('finan') || auditedRaw.includes('FINANCIAL')) {
    return {
      category: 'Financial',
      auditedCategory: auditedRaw || 'FINANCIAL_ELIGIBILITY',
      materiality: matRaw || 'MANDATORY',
      materialityGroup: matRaw === 'INFORMATIONAL' ? 'CONTRACT_INFO' : 'MANDATORY',
    };
  }

  if (reqType.includes('tech') || auditedRaw.includes('TECHNICAL')) {
    return {
      category: 'Technical',
      auditedCategory: auditedRaw || 'TECHNICAL_ELIGIBILITY',
      materiality: matRaw || 'MANDATORY',
      materialityGroup: matRaw === 'INFORMATIONAL' ? 'CONTRACT_INFO' : 'MANDATORY',
    };
  }

  return {
    category: 'Others',
    auditedCategory: auditedRaw || 'OTHER_ELIGIBILITY',
    materiality: matRaw || (reqType.includes('info') ? 'INFORMATIONAL' : 'MANDATORY'),
    materialityGroup:
      matRaw === 'INFORMATIONAL' || matRaw === 'CONTRACTUAL' ? 'CONTRACT_INFO' : 'MANDATORY',
  };
}

function normalizeReconstructedTableItem(raw: any, idx: number): UnifiedReconstructedTable {
  const headerLevelsRaw = Array.isArray(raw?.header_levels)
    ? raw.header_levels
    : Array.isArray(raw?.headers) && typeof raw.headers[0] === 'object' && Array.isArray(raw.headers[0]?.headers)
      ? raw.headers
      : Array.isArray(raw?.headers)
        ? [{ level: 1, headers: raw.headers.map((h: any) => ({ title: fmtSafeVal(h?.title ?? h, ''), colSpan: 1, rowSpan: 1 })) }]
        : [];

  const headerLevels = headerLevelsRaw.map((lvl: any, li: number) => ({
    level: Number(lvl?.level) || li + 1,
    headers: (Array.isArray(lvl?.headers) ? lvl.headers : Array.isArray(lvl?.cells) ? lvl.cells : []).map(
      (h: any) => ({
        title: fmtSafeVal(typeof h === 'string' ? h : h?.title ?? h?.value, ''),
        colSpan: Math.max(1, Number(h?.colSpan ?? h?.col_span) || 1),
        rowSpan: Math.max(1, Number(h?.rowSpan ?? h?.row_span) || 1),
      })
    ),
  }));

  const leafLevel = headerLevels[headerLevels.length - 1];
  const flatHeaders: string[] = leafLevel
    ? leafLevel.headers.map((h: { title: string }) => h.title)
    : [];

  const startPage = Number(raw?.startPage ?? raw?.start_page) || 1;
  const endPage = Math.max(startPage, Number(raw?.endPage ?? raw?.end_page) || startPage);

  const rawRows = Array.isArray(raw?.rows) ? raw.rows : [];
  const rows: UnifiedReconstructedRow[] = rawRows.map((r: any, rIdx: number) => {
    const rawCells = Array.isArray(r?.cells) ? r.cells : Array.isArray(r) ? r : [];
    return {
      rowIndex: Number(r?.rowIndex ?? r?.row_index) || rIdx + 1,
      sourcePage: Number(r?.sourcePage ?? r?.source_page) || startPage,
      isHeaderRow: Boolean(r?.isHeaderRow ?? r?.is_header_row),
      isSubtotalOrTotalRow: Boolean(r?.isSubtotalOrTotalRow ?? r?.is_subtotal_or_total_row),
      cells: rawCells.map((c: any) =>
        typeof c === 'object' && c !== null
          ? {
            value: fmtSafeVal(c.value, ''),
            colSpan: Math.max(1, Number(c.colSpan ?? c.col_span) || 1),
            rowSpan: Math.max(1, Number(c.rowSpan ?? c.row_span) || 1),
            unit: c.unit ?? null,
            isEmptyStructural: Boolean(c.isEmptyStructural ?? c.is_empty_structural),
            uncertaintyFlag: c.uncertaintyFlag ?? c.uncertainty_flag ?? 'NONE',
            uncertaintyReason: c.uncertaintyReason ?? c.uncertainty_reason ?? null,
          }
          : {
            value: fmtSafeVal(c, ''),
            colSpan: 1,
            rowSpan: 1,
          }
      ),
    };
  });

  const qr = raw?.qualityReport ?? raw?.quality_report;
  return {
    table_index: Number(raw?.table_index) || idx + 1,
    table_identifier: fmtSafeVal(raw?.tableIdentifier ?? raw?.table_identifier, `TBL_${idx + 1}`),
    title: fmtSafeVal(raw?.title, `Reconstructed Table ${idx + 1}`),
    start_page: startPage,
    end_page: endPage,
    category: fmtSafeVal(raw?.category, 'GENERAL'),
    is_multi_page: Boolean(raw?.isMultiPage ?? raw?.is_multi_page ?? endPage > startPage),
    continues_from_previous_page: Boolean(
      raw?.continuesFromPreviousPage ?? raw?.continues_from_previous_page
    ),
    continues_to_next_page: Boolean(raw?.continuesToNextPage ?? raw?.continues_to_next_page),
    header_levels: headerLevels,
    flat_headers: flatHeaders,
    rows,
    footnotes: Array.isArray(raw?.footnotes) ? raw.footnotes.map((f: any) => fmtSafeVal(f, '')).filter(Boolean) : [],
    reconstruction_confidence:
      typeof (raw?.reconstructionConfidence ?? raw?.reconstruction_confidence) === 'number'
        ? Number(raw?.reconstructionConfidence ?? raw?.reconstruction_confidence)
        : 0.9,
    reliability_status:
      qr?.reliabilityStatus === 'UNRELIABLE' || qr?.reliabilityStatus === 'NEEDS_REVIEW'
        ? qr.reliabilityStatus
        : 'RELIABLE',
    quality_issues: Array.isArray(qr?.issues) ? qr.issues : [],
    financial_total_checks: Array.isArray(qr?.financialTotalChecks) ? qr.financialTotalChecks : [],
  };
}

/**
 * Pure manual review guardrail: updates reviewer workflow fields ONLY.
 * NEVER fabricates company_evidence_refs, NEVER alters verification_status,
 * and NEVER overrides CANNOT CHECK / FAIL into PASS.
 */
export function applyCriterionReviewAction(
  item: UnifiedCriterionReviewItem,
  action: {
    type: 'APPROVE' | 'EDIT' | 'REJECT';
    editedValue?: string;
    editedUnit?: string;
    reason?: string;
  }
): UnifiedCriterionReviewItem {
  if (action.type === 'APPROVE') {
    return {
      ...item,
      review_status: 'APPROVED',
      correction_reason: action.reason || item.correction_reason,
    };
  }
  if (action.type === 'EDIT') {
    const trimmedVal = String(action.editedValue ?? '').trim();
    const numericCandidate = trimmedVal !== '' && !isNaN(Number(trimmedVal)) ? Number(trimmedVal) : trimmedVal || item.extracted_value;
    return {
      ...item,
      extracted_value: numericCandidate,
      extracted_unit: action.editedUnit !== undefined ? (action.editedUnit.trim() || null) : item.extracted_unit,
      edited_value: trimmedVal || item.edited_value,
      correction_reason:
        (action.reason || '').trim() || 'Manual value annotation (session-only; unverified evidence not elevated).',
      review_status: 'EDITED',
    };
  }
  return {
    ...item,
    review_status: 'REJECTED',
    correction_reason:
      (action.reason || '').trim() || 'Marked rejected by reviewer in session view.',
  };
}

/**
 * Generates deterministic Markdown report strictly in Financial -> Technical -> Others order.
 */
export function buildFinalReportMarkdown(
  report: any,
  model: Omit<CheckEligibilityFourTabModel, 'finalReport'> | CheckEligibilityFourTabModel
): string {
  const title = fmtSafeVal(report?.tender_title, 'Tender Eligibility Report');
  const dual = model.dualEvaluation;
  const sections: Array<{ name: string; items: UnifiedCriterionReviewItem[] }> = [
    { name: 'Financial Eligibility', items: model.criteria.filter((c) => c.category === 'Financial') },
    { name: 'Technical Eligibility', items: model.criteria.filter((c) => c.category === 'Technical') },
    {
      name: 'Other Conditions & Checklist / Terms',
      items: model.criteria.filter(
        (c) => c.category === 'Others' || c.category === 'Checklist / Terms / Scope'
      ),
    },
  ];

  const warnings = dual.completeness_warnings;
  const missingDocs = model.criteria
    .filter((c) => c.evaluation_status === 'CANNOT CHECK' || c.evaluation_status === 'FAIL')
    .map((c) => `${c.criterion_id} (${c.clause_number}, p.${c.source_page ?? 'N/A'}): ${c.missing_evidence_or_explanation}`);

  return [
    `# ${title}`,
    '',
    `- **Overall Verdict:** ${dual.overall_verdict}`,
    `- **Corporate Qualification:** ${dual.corporate_qualification.status}`,
    `- **Proposal Readiness:** ${dual.proposal_readiness.status}`,
    `- **JV Policy (${dual.jv_evaluation.policyStatus}):** ${dual.jv_evaluation.reason}`,
    '',
    ...(warnings.length > 0
      ? ['## Extraction Warnings & Limitations', ...warnings.map((w) => `- ${w}`), '']
      : []),
    ...(missingDocs.length > 0
      ? ['## Missing / Unverified Evidence & Pending Documents', ...missingDocs.map((m) => `- ${m}`), '']
      : []),
    ...sections.flatMap((sec) => [
      `## ${sec.name} (${sec.items.length})`,
      ...(sec.items.length === 0
        ? ['_No criteria in this section._']
        : sec.items.map((c) => {
          const evText =
            c.evidence_sources.length > 0 ? c.evidence_sources.join('; ') : 'No verified source cited';
          return `- **[${c.evaluation_status}]** \`${c.criterion_id}\` (${c.clause_number}, p.${c.source_page ?? 'N/A'}): ${c.requirement_summary} | Evidence: ${c.company_evidence_summary} (${evText}) — ${c.missing_evidence_or_explanation}`;
        })),
      '',
    ]),
  ].join('\n');
}

/**
 * Maps any analyzed report (Vision pipeline OR Legacy contract) into the unified 4-tab
 * Check Eligibility view model with strict Financial -> Technical -> Others ordering.
 */
export function buildCheckEligibilityFourTabModel(
  report: any,
  perspective: any,
  jvResolution: JvSelectionResolution
): CheckEligibilityFourTabModel {
  const isVision = Boolean(perspective?.isVisionReport || isVisionPipelineReport(report));
  const rawList: any[] = isVision
    ? [
      ...(Array.isArray(perspective?.orderedCriteria) ? perspective.orderedCriteria : []),
    ]
    : Array.isArray(report?.clauses_breakdown)
      ? [...report.clauses_breakdown]
      : [];

  const seenKeys = new Set<string>();
  const rawCriteria: UnifiedCriterionReviewItem[] = [];

  rawList.forEach((raw, idx) => {
    const classif = classifyUnifiedCategory(raw);
    const critId = fmtSafeVal(raw?.criterion_id, `CRIT_${String(idx + 1).padStart(2, '0')}`);
    const clauseNo = fmtSafeVal(raw?.clause_no ?? raw?.clause_number, critId);
    const parsedPageFromRef =
      typeof raw?.source_page === 'number'
        ? raw.source_page
        : parseInt(String(raw?.page_ref || '').replace(/\D/g, ''), 10) || null;
    const quote = fmtSafeVal(raw?.tender_requirement ?? raw?.verbatim_quote, 'Not Quoted');
    const dedupSig = buildCriterionDedupSignature(critId, clauseNo, parsedPageFromRef, quote);
    if (seenKeys.has(dedupSig)) return;
    seenKeys.add(dedupSig);

    const evalStatus = normalizeCriterionDisplayStatus(raw);
    const refs: GenericCompanyEvidenceRef[] = Array.isArray(raw?.company_evidence_refs)
      ? raw.company_evidence_refs
      : [];
    const evidenceSources = refs.map(
      (r) =>
        `${r.sourceDocument} [${r.sourcePageOrRef}] — ${r.verificationStatus}${r.validUpto ? ` (Valid: ${r.validUpto})` : ''}${r.isExpired ? ' [EXPIRED]' : ''}`
    );
    const companyEvSummary = fmtSafeVal(
      raw?.active_val ?? raw?.desire_value,
      refs.length > 0 ? `${refs.length} verified record(s)` : 'No verified company evidence matched'
    );
    const explanation = fmtSafeVal(
      raw?.missing_evidence ?? raw?.explanation ?? raw?.gap_notes,
      evalStatus === 'PASS'
        ? 'Satisfied against verified company records.'
        : 'Verification pending — missing supporting company document.'
    );

    rawCriteria.push({
      criterion_id: critId,
      clause_number: clauseNo,
      source_page: parsedPageFromRef,
      category: classif.category,
      audited_category: classif.auditedCategory,
      materiality: classif.materiality,
      materiality_group: classif.materialityGroup,
      requirement_summary: fmtSafeVal(raw?.clause_title ?? raw?.required_value, quote),
      verbatim_quote: quote,
      parameter_key: fmtSafeVal(raw?.parameter_key, classif.auditedCategory),
      extracted_value: raw?.extracted_value !== undefined ? raw.extracted_value : fmtSafeVal(raw?.required_value, null as any),
      extracted_unit: raw?.extracted_unit ?? null,
      measurement_conditions: fmtSafeVal(
        raw?.measurement_conditions ?? raw?.required_value,
        'As specified in tender clause'
      ),
      company_evidence_summary: companyEvSummary,
      company_evidence_refs: refs,
      cannot_check_reason_code: raw?.cannot_check_reason_code ?? raw?.cannotCheckReasonCode ?? null,
      shortfall: raw?.shortfall ?? null,
      retrieval_ledger: raw?.retrieval_ledger ?? raw?.retrievalLedger ?? null,
      evidence_sources: evidenceSources,
      verification_status: fmtSafeVal(raw?.verification_status, 'NEEDS_REVIEW'),
      review_status:
        raw?.review_status === 'APPROVED' || raw?.review_status === 'EDITED' || raw?.review_status === 'REJECTED'
          ? raw.review_status
          : 'VERIFIED',
      evaluation_status: evalStatus,
      missing_evidence_or_explanation: explanation,
      interpreted_requirement: fmtSafeVal(raw?.interpreted_requirement, fmtSafeVal(raw?.clause_title, quote)),
      extracted_company_values: fmtSafeVal(raw?.extracted_company_values, companyEvSummary),
      comparison_or_calculation_performed: fmtSafeVal(
        raw?.comparison_or_calculation_performed,
        `Compared requirement (${fmtSafeVal(raw?.required_value, 'as stated')}) vs ${companyEvSummary}`
      ),
      ai_verification_reasoning: fmtSafeVal(raw?.ai_verification_reasoning, explanation),
      evidence_assessment_state: fmtSafeVal(
        raw?.evidence_assessment_state,
        evalStatus === 'PASS' && refs.length > 0
          ? 'EVIDENCE_VERIFIED'
          : evalStatus === 'FAIL'
            ? 'EVIDENCE_INSUFFICIENT'
            : refs.length > 0
              ? 'EVIDENCE_FOUND'
              : 'EVIDENCE_UNAVAILABLE'
      ),
      rule_constraint_applied: fmtSafeVal(
        raw?.rule_constraint_applied,
        'Authoritative deterministic eligibility rules enforced.'
      ),
      verification_mode: fmtSafeVal(
        raw?.verification_mode,
        isVision ? 'AUTONOMOUS_EVIDENCE_AUDITOR' : 'LEGACY_RULE_AUDIT'
      ),
      verification_model_used: raw?.verification_model_used ?? null,
    });
  });

  const catRank: Record<CriterionReviewCategory, number> = {
    Financial: 1,
    Technical: 2,
    Others: 3,
    'Checklist / Terms / Scope': 4,
  };
  const criteria = [...rawCriteria].sort((a, b) => catRank[a.category] - catRank[b.category]);

  const financialCriteria = criteria.filter((c) => c.category === 'Financial');
  const technicalCriteria = criteria.filter((c) => c.category === 'Technical');
  const otherEligibilityCriteria = criteria.filter((c) => c.category === 'Others');
  const checklistCriteria = criteria.filter((c) => c.category === 'Checklist / Terms / Scope');

  const rawTables: any[] = Array.isArray(report?.reconstructed_tables) ? report.reconstructed_tables : [];
  const tables = rawTables.map((t, idx) => normalizeReconstructedTableItem(t, idx));

  const summarizeSectionStatus = (items: UnifiedCriterionReviewItem[]): 'PASS' | 'FAIL' | 'CANNOT CHECK' => {
    if (items.some((i) => i.evaluation_status === 'FAIL')) return 'FAIL';
    if (items.some((i) => i.evaluation_status === 'CANNOT CHECK') || items.length === 0) return 'CANNOT CHECK';
    return 'PASS';
  };

  const dualFromReport = report?.dual_evaluation;
  const normalizeGroupStatus = (raw: unknown): 'PASS' | 'FAIL' | 'CANNOT CHECK' | null => {
    const s = String(raw || '').trim().toUpperCase();
    if (s === 'PASS') return 'PASS';
    if (s === 'FAIL') return 'FAIL';
    if (s === 'CANNOT CHECK' || s === 'CANNOT_CHECK') return 'CANNOT CHECK';
    return null;
  };
  const finStatus =
    normalizeGroupStatus(dualFromReport?.corporate_qualification?.financial_status) ??
    normalizeGroupStatus(report?.top_card?.financial?.status) ??
    summarizeSectionStatus(financialCriteria);
  const techStatus =
    normalizeGroupStatus(dualFromReport?.corporate_qualification?.technical_status) ??
    normalizeGroupStatus(report?.top_card?.technical?.status) ??
    summarizeSectionStatus(technicalCriteria);
  const othStatus =
    normalizeGroupStatus(dualFromReport?.corporate_qualification?.others_status) ??
    normalizeGroupStatus(report?.top_card?.others?.status) ??
    summarizeSectionStatus(otherEligibilityCriteria);

  const completenessBlocked = Boolean(
    report?.completeness_audit &&
    (report.completeness_audit.canProduceDefinitiveVerdict === false ||
      report.completeness_audit.isComplete === false)
  );
  const warnings: string[] = Array.isArray(report?.audit_warnings)
    ? [...report.audit_warnings]
    : Array.isArray(perspective?.auditWarnings)
      ? [...perspective.auditWarnings]
      : [];
  if (completenessBlocked && report?.completeness_audit?.verdictOverrideReason) {
    const r = String(report.completeness_audit.verdictOverrideReason);
    if (!warnings.includes(r)) warnings.unshift(r);
  }

  const uniquePending = deduplicateProposalReadinessItems(
    dualFromReport?.proposal_readiness?.missing_items,
    checklistCriteria
  );
  const bannerPresentation = deriveBannerPresentationSummary(
    {
      ...report,
      corporate_qualification_status:
        dualFromReport?.corporate_qualification?.status ||
        report?.corporate_qualification_status ||
        perspective?.corporateQualificationStatus ||
        (finStatus === 'FAIL' || techStatus === 'FAIL' || othStatus === 'FAIL'
          ? 'FAIL'
          : finStatus === 'PASS' && techStatus === 'PASS' && othStatus === 'PASS'
            ? 'PASS'
            : 'CANNOT_CHECK'),
      proposal_readiness_status:
        dualFromReport?.proposal_readiness?.status ||
        report?.proposal_readiness_status ||
        perspective?.proposalReadinessStatus ||
        (uniquePending.length > 0 ? 'INCOMPLETE' : 'READY'),
    },
    criteria,
    uniquePending.length
  );
  const corpStatus = bannerPresentation.corporateQualificationLabel;
  const propStatus = bannerPresentation.proposalReadinessLabel;
  const overallVerdict = bannerPresentation.canonicalOverallVerdict;

  const canonicalCounts = computeCanonicalCriterionCounts(criteria);
  const corporateSummaryText =
    criteria.length > 0
      ? buildCanonicalCategorySummaryText(criteria, false)
      : fmtSafeVal(
        dualFromReport?.corporate_qualification?.summary,
        `Financial: ${finStatus} | Technical: ${techStatus} | Others: ${othStatus}`
      );
  const fullExecutiveSummary =
    criteria.length > 0
      ? buildCanonicalCategorySummaryText(criteria, true)
      : fmtSafeVal(
        report?.executive_summary ?? perspective?.executive_summary,
        'Deterministic tender evaluation complete.'
      );

  const dualEvaluation: UnifiedDualEvaluationView = {
    corporate_qualification: {
      status: corpStatus,
      summary: corporateSummaryText,
      financial_status: finStatus,
      technical_status: techStatus,
      others_status: othStatus,
    },
    proposal_readiness: {
      status: propStatus,
      summary:
        propStatus === 'READY'
          ? 'All tender-specific submission documents and personnel declarations are ready.'
          : `${uniquePending.length} submission / readiness item(s) require preparation before bid submission.`,
      missing_items: uniquePending,
    },
    overall_verdict: overallVerdict,
    overall_verdict_text: bannerPresentation.bannerVerdictText,
    jv_evaluation: {
      policyStatus: jvResolution.policyStatus,
      selectedPartnerName: jvResolution.selectedPartner?.name || null,
      poolingPermitted: jvResolution.poolingPermitted,
      reason: jvResolution.policyNotice,
      sourcePage: report?.jv_evaluation?.sourcePage ?? null,
      sourceQuote: report?.jv_evaluation?.sourceQuote ?? null,
    },
    completeness_warnings: warnings,
  };

  const baseModel = {
    criteria,
    counts: canonicalCounts,
    tables,
    dualEvaluation,
  };

  const missingDocuments = criteria
    .filter((c) => c.evaluation_status === 'CANNOT CHECK' || c.evaluation_status === 'FAIL')
    .map((c) => `${c.criterion_id} (${c.clause_number}, p.${c.source_page ?? 'N/A'}): ${c.missing_evidence_or_explanation}`);

  const markdownReport = fmtSafeVal(
    report?.markdown_report,
    buildFinalReportMarkdown(report, baseModel)
  );

  return {
    ...baseModel,
    finalReport: {
      tenderTitle: fmtSafeVal(report?.tender_title, 'Uploaded Tender Evaluation'),
      tenderReference: fmtSafeVal(report?.tender_reference, 'Not Specified in Document'),
      filename: fmtSafeVal(report?.filename, 'uploaded_tender.pdf'),
      executiveSummary: fullExecutiveSummary,
      financialCriteria,
      technicalCriteria,
      otherCriteria: [...otherEligibilityCriteria, ...checklistCriteria],
      missingDocuments,
      auditWarnings: warnings,
      renderedText: fmtSafeVal(report?.rendered_text ?? perspective?.rendered_text, markdownReport),
      markdownReport,
    },
  };
}
