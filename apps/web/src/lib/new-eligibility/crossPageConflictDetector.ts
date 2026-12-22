/**
 * Cross-Page Conflict & Corrigendum Precedence Detector (Phase C Stage C3)
 *
 * Responsibilities:
 *  1. Detects conflicting financial, technical, and gate values across document pages.
 *  2. Normalizes cross-unit Indian currency values (e.g. Rs. 4.00 Cr === Rs. 400 Lakhs)
 *     so consistent multi-page restatements do not trigger false conflicts.
 *  3. Distinguishes authoritative corrigendum/addendum overrides (`CORRIGENDUM_SUPERSEDED`)
 *     from unresolved contradictions in the base tender document.
 *  4. Preserves explicit alternative qualification scenarios sharing an `alternativeGroupId`
 *     (`ALTERNATIVE_SCENARIO_PRESERVED`) without flagging them as conflicts.
 *  5. Flags unresolved contradictions as `CONFLICT_REQUIRES_HUMAN_REVIEW` with
 *     `effectiveClause: null` — NEVER choosing one conflicting value automatically.
 */

import type { CriterionType } from './dbTypes';
import { normalizeCurrencyToRupees } from './evidenceVerifier';

export type ConflictResolutionStatus =
  | 'CORRIGENDUM_SUPERSEDED'
  | 'CONFLICT_REQUIRES_HUMAN_REVIEW'
  | 'ALTERNATIVE_SCENARIO_PRESERVED';

export interface ConflictClauseInput {
  id?: string;
  criterionType: CriterionType;
  parameterKey?: string | null;
  clauseNumber?: string | null;
  sourcePage: number;
  title?: string;
  summary: string;
  verbatimQuote: string;
  extractedNumericValue?: number | null;
  extractedUnit?: string | null;
  normalizedPolicyValue?: string | null;
  alternativeGroupId?: string | null;
  isAddendum?: boolean;
  corrigendumSequence?: number | null;
}

export interface DetectedConflictRecord {
  conflictId: string;
  parameterKey: string;
  criterionType: CriterionType;
  status: ConflictResolutionStatus;
  clauses: ConflictClauseInput[];
  pages: number[];
  effectiveClause: ConflictClauseInput | null;
  supersededClauses: ConflictClauseInput[];
  explanation: string;
}

export interface CrossPageConflictReport {
  hasUnresolvedConflicts: boolean;
  unresolvedConflicts: DetectedConflictRecord[];
  corrigendumOverrides: DetectedConflictRecord[];
  preservedAlternatives: DetectedConflictRecord[];
  totalParametersChecked: number;
  auditNotes: string[];
}

export interface ParameterKeyClassificationInput {
  parameterKey?: string | null;
  clauseNumber?: string | null;
  title?: string | null;
  summary?: string | null;
  verbatimQuote?: string | null;
}

const REFINABLE_COARSE_KEYS = new Set([
  '',
  'other',
  'others',
  'general',
  'document',
  'submission',
  'bid_submission',
  'eligibility',
  'qualification',
  'contract_term',
  'financial',
  'financial_requirement',
  'financial_criteria',
  'other_financial',
  'technical',
  'technical_requirement',
  'procedural',
]);

const SEMANTIC_KEY_CANONICAL_MAP: Record<string, string> = {
  tender_fee: 'tender_fee',
  document_fee: 'tender_fee',
  bid_document_fee: 'tender_fee',
  processing_fee: 'tender_fee',
  emd: 'earnest_money_deposit',
  earnest_money_deposit: 'earnest_money_deposit',
  bid_security: 'earnest_money_deposit',
  proposal_security: 'earnest_money_deposit',
  performance_guarantee: 'performance_guarantee',
  performance_security: 'performance_guarantee',
  security_deposit: 'performance_guarantee',
  pbg: 'performance_guarantee',
  estimated_cost: 'estimated_cost',
  estimated_contract_value: 'estimated_cost',
  tender_value: 'estimated_cost',
  annual_turnover: 'annual_turnover',
  average_annual_turnover: 'annual_turnover',
  turnover: 'annual_turnover',
  net_worth: 'net_worth',
  net_cash_accrual: 'net_cash_accrual',
  cash_accrual: 'net_cash_accrual',
  net_working_capital: 'net_working_capital',
  working_capital: 'net_working_capital',
  solvency_certificate: 'solvency_certificate',
  solvency: 'solvency_certificate',
  bid_capacity: 'bid_capacity',
  available_bid_capacity: 'bid_capacity',
  bid_validity: 'bid_validity',
  tender_validity: 'bid_validity',
  physical_submission_timeline: 'physical_submission_timeline',
  contractor_registration: 'contractor_registration',
  contractor_registration_aa: 'contractor_registration',
  power_of_attorney: 'power_of_attorney',
  e_procurement_portal: 'e_procurement_portal',
  digital_signature: 'digital_signature',
  defect_liability_period: 'defect_liability_period',
  contract_completion_period: 'contract_completion_period',
  completion_period: 'contract_completion_period',
  om_experience: 'om_experience',
};

const OM_LIKE_KEYS = new Set([
  'om_experience',
  'o_and_m',
  'o_m',
  'operation_and_maintenance',
  'operation_maintenance',
]);

/**
 * Deterministically separates commonly misgrouped parameter keys (Phase D4.4.64):
 *  - Defect Liability Period (`defect_liability_period`) vs O&M (`om_experience`)
 *  - Contractor Class Registration (`contractor_registration`) vs E-Procurement Portal
 *    (`e_procurement_portal`) and Digital Signature (`digital_signature`)
 *  - Power of Attorney (`power_of_attorney`) vs E-Procurement Portal / Digital Signature
 *
 * Preserves already-specific unrelated custom keys untouched.
 */
export function refineMisclassifiedParameterKey(
  input: ParameterKeyClassificationInput
): string | null {
  const existing = String(input.parameterKey || '').trim().toLowerCase();
  const summaryText = `${input.title || ''} ${input.summary || ''}`.toLowerCase();
  const fullText = `${input.clauseNumber || ''} ${input.title || ''} ${input.summary || ''} ${input.verbatimQuote || ''}`.toLowerCase();

  const mentionsDlp = /\bdefects?\s+liability\s+period\b|\bdlp\b/i.test(fullText);
  const mentionsCompletionPeriod =
    /\b(?:time\s+(?:limit|period)?\s*for\s+completion|completion\s+(?:period|timeline|time)|project\s+completion|trial\s+run)\b/i.test(
      fullText
    );
  const mentionsOm =
    /\b(?:operation\s*(?:&|and)\s*maintenance|comprehensive\s+o\s*&\s*m|o\s*&\s*m\s*(?:period|experience|works?|of\s+entire|for\s+\d+)|annual\s+o\s*&\s*m)\b/i.test(
      fullText
    );
  const summaryFocusesOnDlp =
    /\bdefects?\s+liability\s+period\b|\bdlp\b/i.test(summaryText) &&
    !/\b(?:operation\s*(?:&|and)\s*maintenance|o\s*&\s*m)\b/i.test(summaryText);

  const mentionsPowerOfAttorney = /\bpower\s+of\s+attorney\b|\bpoa\b/i.test(fullText);
  const mentionsContractorClassReg =
    /\b(?:approved\s+contractor|engineering\s+contractor|contractor(?:'s|’s|s)?\s+registration|registered\s+(?:contractor|in\s+the\s+required\s+class)|certificate\s+of\s+registration\s+as\s+(?:approved\s+contractor|in\s+concerned\s+state))\b/i.test(
      fullText
    ) ||
    /(?:class\s*[-–:]?\s*["'“”]?(?:aa|a|b|c|d|e|i{1,3}|iv|v|special|super)\b|["'“”](?:aa|a|b|c|d|e)["'“”]\s*class\b|\b(?:aa|b|c|d|special|super)\s*[-–]?\s*class\b)/i.test(
      fullText
    );
  const mentionsEProcurementPortal =
    /\b(?:e[- ]?procurement|e[- ]?tender(?:ing)?|online\s+tender(?:ing|s)?|bidding\s+portal|tender\s+portal|nprocure|nproucre|eprocure|cppp)\b/i.test(
      fullText
    ) ||
    /\bregister(?:ed|ing)?\s+(?:with|on)\s+(?:www\.)?[a-z0-9.-]+\.(?:com|in|gov\.in|nic\.in)\b/i.test(
      fullText
    ) ||
    /\bportal\b[^.]{0,80}\b(?:register|registration|participat|unique\s+id(?:entification)?|digital\s+(?:signature|certificate))\b/i.test(
      fullText
    ) ||
    /\b(?:register|registration)\b[^.]{0,60}\b(?:on|with)\s+(?:the\s+)?portal\b/i.test(fullText);
  const mentionsDigitalSignature =
    /\b(?:digital\s+signature(?:\s+certificate)?|digitally\s+signed\s+documents?|digital\s+certificate|\bdsc\b|information\s+technology\s+act[- ]*2000|\bit\s+act[- ]*2000\b|encrypted\s+message\s+digest|hash\s+algorithm)\b/i.test(
      fullText
    );

  // 1. O&M vs Defect Liability Period (DLP) vs Project Completion Period (Phase D4.4.64 / D4.4.66)
  if (OM_LIKE_KEYS.has(existing) || REFINABLE_COARSE_KEYS.has(existing)) {
    if ((mentionsDlp && !mentionsOm) || summaryFocusesOnDlp) {
      return 'defect_liability_period';
    }
    if (mentionsCompletionPeriod && !mentionsDlp && !mentionsOm) {
      return 'contract_completion_period';
    }
  }
  if (existing === 'defect_liability_period') {
    if (mentionsCompletionPeriod && !mentionsDlp) {
      return 'contract_completion_period';
    }
    if (mentionsOm && !mentionsDlp) {
      return 'om_experience';
    }
  }
  if (existing === 'contract_completion_period' && mentionsDlp && !mentionsCompletionPeriod) {
    return 'defect_liability_period';
  }

  const mentionsTenderFee =
    /\b(?:tender\s+fee|bid\s+document\s+fee|document\s+fee|cost\s+of\s+tender(?:\s+document)?|bid\s+processing\s+fee)\b/i.test(
      fullText
    );
  const mentionsEmd =
    /\b(?:earnest\s+money(?:\s+deposit)?|bid\s+security|proposal\s+security|\bemd\b)\b/i.test(fullText);
  const mentionsPerformanceGuarantee =
    /\b(?:performance\s+(?:security|guarantee|bond)|security\s+deposit|\bpbg\b)\b/i.test(fullText);
  const mentionsEstimatedCost =
    /\b(?:estimated\s+(?:cost|contract\s+value|project\s+cost)|probable\s+amount\s+of\s+contract|\bpac\b|put\s+to\s+tender)\b/i.test(
      fullText
    );
  const mentionsAnnualTurnover =
    /\b(?:average\s+annual\s+(?:financial\s+)?turnover|annual\s+(?:financial\s+)?turnover|gross\s+(?:annual\s+)?receipts|revenue\s+from\s+operations)\b/i.test(
      fullText
    );
  const mentionsNetWorth = /\b(?:net\s*worth|shareholders?'?\s+funds)\b/i.test(fullText);
  const mentionsNetCashAccrual = /\b(?:net\s+cash\s+accruals?|cash\s+accruals?)\b/i.test(fullText);
  const mentionsNetWorkingCapital = /\b(?:net\s+working\s+capital|working\s+capital)\b/i.test(fullText);
  const mentionsSolvency =
    /\b(?:solvency(?:\s+certificate)?|bank(?:er)?'?s\s+solvency|financial\s+soundness)\b/i.test(fullText);
  const mentionsBidCapacity =
    /\b(?:bid\s+capacity|assessed\s+available\s+bid\s+capacity|available\s+bid\s+capacity)\b/i.test(fullText);
  const mentionsBidValidity =
    /\b(?:bid\s+validity|tender\s+validity|offer\s+shall\s+(?:be|remain)\s+valid|bids?\s+shall\s+remain\s+valid)\b/i.test(
      fullText
    );
  const mentionsPhysicalSubmissionTimeline =
    /\b(?:rpad|speed\s+post|hand\s+delivery|physical\s+submission)\b/i.test(fullText) &&
    /\b(?:within\s+(?:\d+|one|two|three|four|five|six|seven|eight|nine|ten)\s+days?|last\s+date\s+of\s+bidding|bid\s+closing|office\s+hours)\b/i.test(
      fullText
    );

  // 2. Contractor Registration vs non-registration concepts (when text does NOT mention contractor registration/class)
  if (existing === 'contractor_registration' || existing === 'contractor_registration_aa') {
    if (!mentionsContractorClassReg) {
      if (mentionsPhysicalSubmissionTimeline) return 'physical_submission_timeline';
      if (mentionsTenderFee && !mentionsEmd) return 'tender_fee';
      if (mentionsEmd && !mentionsTenderFee) return 'earnest_money_deposit';
      if (mentionsPerformanceGuarantee && !mentionsEmd && !mentionsTenderFee) return 'performance_guarantee';
      if (mentionsPowerOfAttorney) return 'power_of_attorney';
      if (mentionsEProcurementPortal) return 'e_procurement_portal';
      if (mentionsDigitalSignature) return 'digital_signature';
    }
    return existing;
  }

  // 3. Power of Attorney vs E-Procurement Portal / Digital Signature
  if (existing === 'power_of_attorney') {
    if (!mentionsPowerOfAttorney) {
      if (mentionsEProcurementPortal) return 'e_procurement_portal';
      if (mentionsDigitalSignature) return 'digital_signature';
    }
    return existing;
  }

  // 3b. GA-Infra-14: Separate audited financial statement submission requirements from financial stability / profitability
  if (existing === 'financial_stability') {
    const isAuditedStatementsSubmission =
      /\b(?:audited\s+balance\s+sheets?|audited\s+financial\s+statements?|annual\s+reports?\s+for\s+(?:the\s+)?(?:immediately\s+preceding\s+)?(?:past\s+|last\s+)?\d+\s*(?:\([^)]+\)\s*)?financial\s+years?)\b/i.test(
        fullText
      ) && !/\b(?:insolvenc|bankrupt|nclt|ibc|drt|winding\s+up|profit[- ]making|net\s+profit)\b/i.test(fullText);
    if (isAuditedStatementsSubmission) {
      return 'audited_financial_statements_submission';
    }
  }

  // 4. General-purpose semantic disambiguation (GA-Infra-10):
  //    When an existing key is a coarse bucket OR semantically contradicted by the actual clause text,
  //    remap ONLY if EXACTLY ONE canonical semantic concept matches unambiguously.
  //    If 0 or >= 2 concepts match (uncertain/mixed clause), preserve `existing` for human review!
  const semanticMatches: string[] = [];
  if (mentionsPhysicalSubmissionTimeline) semanticMatches.push('physical_submission_timeline');
  else {
    if (mentionsTenderFee) semanticMatches.push('tender_fee');
    if (mentionsEmd) semanticMatches.push('earnest_money_deposit');
  }
  if (mentionsPerformanceGuarantee) semanticMatches.push('performance_guarantee');
  if (mentionsEstimatedCost) semanticMatches.push('estimated_cost');
  if (mentionsAnnualTurnover) semanticMatches.push('annual_turnover');
  if (mentionsNetWorth) semanticMatches.push('net_worth');
  if (mentionsNetCashAccrual) semanticMatches.push('net_cash_accrual');
  if (mentionsNetWorkingCapital) semanticMatches.push('net_working_capital');
  if (mentionsSolvency) semanticMatches.push('solvency_certificate');
  if (mentionsBidCapacity) semanticMatches.push('bid_capacity');
  if (mentionsBidValidity) semanticMatches.push('bid_validity');
  if (mentionsPowerOfAttorney) semanticMatches.push('power_of_attorney');
  if (mentionsContractorClassReg) semanticMatches.push('contractor_registration');
  if (mentionsEProcurementPortal) semanticMatches.push('e_procurement_portal');
  if (mentionsDigitalSignature) semanticMatches.push('digital_signature');

  const canonicalExisting = SEMANTIC_KEY_CANONICAL_MAP[existing] || null;
  if (canonicalExisting && !semanticMatches.includes(canonicalExisting)) {
    // Existing semantic key is NOT supported by the clause text; remap ONLY if unambiguous (exactly 1 match)
    if (semanticMatches.length === 1) {
      return semanticMatches[0];
    }
  }

  // 5. Coarse/empty keys
  if (REFINABLE_COARSE_KEYS.has(existing)) {
    if (semanticMatches.length === 1) return semanticMatches[0];
    if (mentionsPowerOfAttorney) return 'power_of_attorney';
    if (mentionsContractorClassReg) return 'contractor_registration';
    if (mentionsEProcurementPortal) return 'e_procurement_portal';
    if (mentionsDigitalSignature) return 'digital_signature';
  }

  return existing || null;
}

export interface ConflictDetectionOptions {
  /**
   * Optional explicit tender-defined conversion (e.g., 30 when a tender explicitly defines
   * "1 month = 30 days"). When omitted/null, months and days are NEVER universally equated.
   */
  explicitDaysPerMonth?: number | null;
}

function normalizeDurationToMonths(value: number, unit?: string | null): number | null {
  const u = String(unit || '').trim().toLowerCase();
  if (/^(?:years?|yrs?\.?)$/.test(u)) return value * 12;
  if (/^(?:months?|mos?\.?)$/.test(u)) return value;
  return null;
}

function normalizeDurationToDays(value: number, unit?: string | null): number | null {
  const u = String(unit || '').trim().toLowerCase();
  if (/^(?:weeks?|wks?\.?)$/.test(u)) return value * 7;
  if (/^(?:days?)$/.test(u)) return value;
  return null;
}

/**
 * Extracts an explicit tender-defined month-to-day conversion from tender clauses
 * (e.g., "1 month = 30 days" or "one month shall mean 30 days").
 * Returns null if the tender defines calendar months or states no explicit conversion.
 */
export function extractExplicitDaysPerMonthDefinition(
  clauses: Array<{ summary?: string; verbatimQuote?: string }>
): number | null {
  let detected: number | null = null;
  for (const c of clauses) {
    const txt = `${c.summary || ''} ${c.verbatimQuote || ''}`;
    if (/\bmonths?\s+(?:are|shall\s+mean|means?)\s+calendar\s+months?\b/i.test(txt)) {
      return null;
    }
    const m = txt.match(
      /\b(?:1|one|a|each)\s+month\s*(?:=|shall\s+(?:mean|consist\s+of|be\s+(?:reckoned|deemed|taken)\s+as)|means?|equals?|is\s+equal\s+to)\s*(\d{2})\s*(?:calendar\s+)?days?\b/i
    );
    if (m) {
      const n = Number(m[1]);
      if (Number.isFinite(n) && n >= 28 && n <= 31) {
        detected = n;
      }
    }
  }
  return detected;
}

function isSccClause(c: ConflictClauseInput): boolean {
  const txt = `${c.clauseNumber || ''} ${c.title || ''} ${c.summary || ''} ${c.verbatimQuote || ''}`;
  return /\b(?:scc|special\s+conditions?\s+of\s+contract)\b/i.test(txt);
}

function extractStampPaperRupees(text: string): number | null {
  const m = text.match(/(?:rs\.?|inr|₹)\s*([0-9,]+(?:\.\d+)?)/i);
  if (!m) return null;
  const parsed = Number(m[1].replace(/,/g, ''));
  return Number.isFinite(parsed) ? parsed : null;
}

function extractNotRequiredPolarity(text: string, subjectPattern: RegExp): 'NOT_REQUIRED' | 'REQUIRED' {
  if (
    new RegExp(
      `(?:${subjectPattern.source})[^.]{0,60}\\b(?:not\\s+required|not\\s+mandatory|exempt(?:ed)?|waived|dispensed\\s+with)\\b`,
      'i'
    ).test(text) ||
    new RegExp(
      `\\b(?:no|not\\s+requiring|exempt(?:ed)?\\s+from)\\s+(?:${subjectPattern.source})`,
      'i'
    ).test(text)
  ) {
    return 'NOT_REQUIRED';
  }
  return 'REQUIRED';
}

function extractPoaSignature(c: ConflictClauseInput): {
  stampPaperRupees: number | null;
  notarized: 'REQUIRED' | 'NOT_REQUIRED' | null;
  requirement: 'REQUIRED' | 'NOT_REQUIRED';
} {
  const text = `${c.title || ''} ${c.summary || ''} ${c.verbatimQuote || ''}`.toLowerCase();
  const stampPaperRupees = extractStampPaperRupees(text);
  let notarized: 'REQUIRED' | 'NOT_REQUIRED' | null = null;
  if (/\b(?:not\s+notari[sz]ed|notari[sz]ation\s+not\s+required|unnotari[sz]ed)\b/i.test(text)) {
    notarized = 'NOT_REQUIRED';
  } else if (/\b(?:notari[sz]ed|notary\s+public|duly\s+notari[sz]ed)\b/i.test(text)) {
    notarized = 'REQUIRED';
  }
  const requirement = extractNotRequiredPolarity(text, /power\s+of\s+attorney|poa/);
  return { stampPaperRupees, notarized, requirement };
}

function extractContractorRegistrationClasses(c: ConflictClauseInput): {
  classes: string[];
  requirement: 'REQUIRED' | 'NOT_REQUIRED';
} {
  const text = `${c.title || ''} ${c.summary || ''} ${c.verbatimQuote || ''}`;
  const found = new Set<string>();
  const re =
    /(?:class\s*[-–:]?\s*["'“”]?(aa|a|b|c|d|e|i{1,3}|iv|v|special|super)\b|["'“”](aa|a|b|c|d|e)["'“”]\s*class\b|\b(aa|b|c|d|special|super)\s*[-–]?\s*class\b)/gi;
  let match: RegExpExecArray | null;
  while ((match = re.exec(text)) !== null) {
    const token = (match[1] || match[2] || match[3] || '').trim().toUpperCase();
    if (token) found.add(token);
  }
  const requirement = extractNotRequiredPolarity(
    text.toLowerCase(),
    /contractor(?:'s|’s|s)?\s+registration|registration\s+certificate|class\s+registration/
  );
  return { classes: Array.from(found).sort(), requirement };
}

function extractDigitalOrPortalSignature(c: ConflictClauseInput): {
  dscClasses: string[];
  requirement: 'REQUIRED' | 'NOT_REQUIRED';
} {
  const text = `${c.title || ''} ${c.summary || ''} ${c.verbatimQuote || ''}`;
  const found = new Set<string>();
  const re = /\bclass\s*[-–]?\s*(2|3|ii|iii)\b/gi;
  let match: RegExpExecArray | null;
  while ((match = re.exec(text)) !== null) {
    const raw = match[1].toUpperCase();
    const norm = raw === 'II' ? '2' : raw === 'III' ? '3' : raw;
    found.add(`CLASS-${norm}`);
  }
  const requirement = extractNotRequiredPolarity(
    text.toLowerCase(),
    /portal\s+registration|digital\s+(?:signature|certificate)|dsc/
  );
  return { dscClasses: Array.from(found).sort(), requirement };
}

function extractKeyPersonnelSignature(c: ConflictClauseInput): {
  roleExperienceYears: Map<string, number>;
  roleHeadcounts: Map<string, number>;
  isCandidateSubmissionInstruction: boolean;
  requirement: 'REQUIRED' | 'NOT_REQUIRED';
} {
  const text = `${c.title || ''} ${c.summary || ''} ${c.verbatimQuote || ''}`;
  const lower = text.toLowerCase();
  const roleExperienceYears = new Map<string, number>();
  const roleHeadcounts = new Map<string, number>();

  const isCandidateSubmissionInstruction =
    /\b(?:at\s+least\s+(?:two|2)\s+qualified\s+candidates|at\s+least\s+(?:two|2)\s+candidates|prime\s+candidate|alternate\s+candidate|names?\s+of\s+at\s+least\s+(?:two|2)\s+candidates)\b/i.test(
      lower
    );

  const roleDefs: Array<{ key: string; pattern: string }> = [
    { key: 'project_manager', pattern: 'project\\s+manager' },
    { key: 'civil_engineer', pattern: 'civil(?:\\s*\\/\\s*(?:electro[- ]?mechanical|structural))?\\s*(?:&\\s*structural\\s*)?engineers?' },
    { key: 'mechanical_engineer', pattern: 'mechanical\\s+engineers?' },
    { key: 'electrical_engineer', pattern: 'electrical\\s+engineers?' },
    { key: 'supervisor', pattern: 'supervisors?(?:\\s*\\([^)]*\\))?' },
    { key: 'technical_assistant', pattern: 'technical\\s+assistants?(?:\\s*\\([^)]*\\))?' },
    { key: 'procurement_engineer', pattern: 'procurement\\s+engineers?' },
  ];

  for (const role of roleDefs) {
    // Experience years for this specific role (e.g. "Project Manager with not less than 5 (Five) years experience" or "Project Manager (10 years experience)")
    const expRe = new RegExp(
      `\\b${role.pattern}\\b[^.;:\\n]{0,65}?(?:not\\s+less\\s+than\\s+|min(?:imum)?\\s+|at\\s+least\\s+|\\()?(\\d+)\\s*(?:\\([a-z]+\\)\\s*)?\\+?\\s*years?\\s*(?:of\\s*)?(?:relevant\\s*)?experience`,
      'i'
    );
    const expMatch = lower.match(expRe);
    if (expMatch) {
      const yrs = Number(expMatch[1]);
      if (Number.isFinite(yrs) && yrs > 0) roleExperienceYears.set(role.key, yrs);
    }

    // Site headcount for this specific role (e.g. "Civil/Electromechanical Engineers (Degree holders) : 2 Nos." or "3 Supervisors")
    if (!isCandidateSubmissionInstruction) {
      const countAfterRe = new RegExp(
        `\\b${role.pattern}\\b(?:\\s*\\([^)]*\\))?\\s*[:\\-–]\\s*(\\d+)\\s*(?:nos?\\.?|numbers?|personnel|staff|engineers?|supervisors?|assistants?)\\b`,
        'i'
      );
      const countBeforeRe = new RegExp(
        `\\b(\\d+)\\s*(?:nos?\\.?\\s*)?\\b${role.pattern}\\b`,
        'i'
      );
      const mAfter = lower.match(countAfterRe);
      const mBefore = lower.match(countBeforeRe);
      const rawCnt = mAfter ? Number(mAfter[1]) : mBefore ? Number(mBefore[1]) : NaN;
      if (Number.isFinite(rawCnt) && rawCnt > 0) {
        roleHeadcounts.set(role.key, rawCnt);
      }
    }
  }

  const requirement = extractNotRequiredPolarity(
    lower,
    /key\s+personnel|project\s+manager|technical\s+staff/
  );

  return {
    roleExperienceYears,
    roleHeadcounts,
    isCandidateSubmissionInstruction,
    requirement,
  };
}

function isCorrigendumClause(c: ConflictClauseInput): boolean {
  if (c.isAddendum) return true;
  const cn = String(c.clauseNumber || '').toLowerCase();
  const title = String(c.title || '').toLowerCase();
  return /corrigend|addend|amendment/.test(cn) || /^corrigend(?:um|a)\b|^addend(?:um|a)\b/.test(title);
}

function formatClauseValue(c: ConflictClauseInput): string {
  if (c.extractedNumericValue !== null && c.extractedNumericValue !== undefined) {
    return `${c.extractedNumericValue}${c.extractedUnit ? ` ${c.extractedUnit}` : ''}`;
  }
  if (c.normalizedPolicyValue) {
    return c.normalizedPolicyValue;
  }
  return c.summary;
}

/**
 * Checks whether two clause extractions represent the same requirement threshold/policy,
 * accounting for Indian currency conversion (Crores <-> Lakhs <-> INR).
 */
export function areConflictValuesEquivalent(
  a: ConflictClauseInput,
  b: ConflictClauseInput,
  resolvedParamKey?: string,
  options?: ConflictDetectionOptions
): boolean {
  // Policy value comparison if present
  if (a.normalizedPolicyValue || b.normalizedPolicyValue) {
    const pa = String(a.normalizedPolicyValue || '').trim().toLowerCase();
    const pb = String(b.normalizedPolicyValue || '').trim().toLowerCase();
    if (pa && pb) {
      if (pa !== pb) return false;
      if (
        (a.extractedNumericValue === null || a.extractedNumericValue === undefined) &&
        (b.extractedNumericValue === null || b.extractedNumericValue === undefined)
      ) {
        return true;
      }
    }
  }

  const aHasNum = a.extractedNumericValue !== null && a.extractedNumericValue !== undefined;
  const bHasNum = b.extractedNumericValue !== null && b.extractedNumericValue !== undefined;

  if (!aHasNum && !bHasNum) {
    const key = (
      resolvedParamKey ||
      refineMisclassifiedParameterKey(a) ||
      refineMisclassifiedParameterKey(b) ||
      ''
    ).toLowerCase();

    if (key === 'power_of_attorney') {
      const sigA = extractPoaSignature(a);
      const sigB = extractPoaSignature(b);
      if (sigA.requirement !== sigB.requirement) return false;
      if (sigA.notarized && sigB.notarized && sigA.notarized !== sigB.notarized) return false;
      if (sigA.stampPaperRupees !== null && sigB.stampPaperRupees !== null) {
        return Math.abs(sigA.stampPaperRupees - sigB.stampPaperRupees) <= 1;
      }
      return true;
    }

    if (key === 'contractor_registration' || key === 'contractor_registration_aa') {
      const sigA = extractContractorRegistrationClasses(a);
      const sigB = extractContractorRegistrationClasses(b);
      if (sigA.requirement !== sigB.requirement) return false;
      if (sigA.classes.length > 0 && sigB.classes.length > 0) {
        return sigA.classes.some(cls => sigB.classes.includes(cls));
      }
      return true;
    }

    if (key === 'e_procurement_portal' || key === 'digital_signature') {
      const sigA = extractDigitalOrPortalSignature(a);
      const sigB = extractDigitalOrPortalSignature(b);
      if (sigA.requirement !== sigB.requirement) return false;
      if (sigA.dscClasses.length > 0 && sigB.dscClasses.length > 0) {
        return sigA.dscClasses.some(cls => sigB.dscClasses.includes(cls));
      }
      return true;
    }

    if (key === 'key_personnel') {
      const sigA = extractKeyPersonnelSignature(a);
      const sigB = extractKeyPersonnelSignature(b);
      if (sigA.requirement !== sigB.requirement) return false;

      // Check contradictory experience years for the same role
      for (const [role, yrsA] of sigA.roleExperienceYears.entries()) {
        const yrsB = sigB.roleExperienceYears.get(role);
        if (yrsB !== undefined && Math.abs(yrsA - yrsB) > 0.05) {
          return false;
        }
      }

      // Check contradictory headcounts for the same role
      for (const [role, cntA] of sigA.roleHeadcounts.entries()) {
        const cntB = sigB.roleHeadcounts.get(role);
        if (cntB !== undefined && cntA !== cntB) {
          return false;
        }
      }

      // Otherwise complementary staffing / qualification / candidate-CV submission clauses
      return true;
    }

    if (key === 'bid_capacity') {
      // Complementary non-numeric bid-capacity clauses (e.g. award condition prose vs formula explanation)
      // are not contradictory unless they state conflicting numeric thresholds.
      return true;
    }

    // Compare normalized summary if neither carries numbers or policy codes
    return a.summary.trim().toLowerCase() === b.summary.trim().toLowerCase();
  }

  if (aHasNum !== bHasNum) {
    return false;
  }

  const aVal = Number(a.extractedNumericValue);
  const bVal = Number(b.extractedNumericValue);

  const aRupees = normalizeCurrencyToRupees(aVal, a.extractedUnit);
  const bRupees = normalizeCurrencyToRupees(bVal, b.extractedUnit);

  if (aRupees !== null && bRupees !== null) {
    const tol = Math.max(100, Math.max(aRupees, bRupees) * 0.005);
    return Math.abs(aRupees - bRupees) <= tol;
  }

  const aMonths = normalizeDurationToMonths(aVal, a.extractedUnit);
  const bMonths = normalizeDurationToMonths(bVal, b.extractedUnit);
  if (aMonths !== null && bMonths !== null) {
    return Math.abs(aMonths - bMonths) < 0.05;
  }

  const aDays = normalizeDurationToDays(aVal, a.extractedUnit);
  const bDays = normalizeDurationToDays(bVal, b.extractedUnit);
  if (aDays !== null && bDays !== null) {
    return Math.abs(aDays - bDays) < 0.05;
  }

  // GA-Infra-14.1: NEVER universally assume 1 month = 30 days.
  // Only equate months <-> days when the tender explicitly defines that conversion.
  const explicitDaysPerMonth =
    options?.explicitDaysPerMonth !== undefined
      ? options.explicitDaysPerMonth
      : extractExplicitDaysPerMonthDefinition([a, b]);
  if (
    typeof explicitDaysPerMonth === 'number' &&
    Number.isFinite(explicitDaysPerMonth) &&
    explicitDaysPerMonth >= 28 &&
    explicitDaysPerMonth <= 31
  ) {
    if (aMonths !== null && bDays !== null && Math.abs(bDays - aMonths * explicitDaysPerMonth) <= 0.5) {
      return true;
    }
    if (bMonths !== null && aDays !== null && Math.abs(aDays - bMonths * explicitDaysPerMonth) <= 0.5) {
      return true;
    }
  }

  const unitA = String(a.extractedUnit || '').trim().toLowerCase();
  const unitB = String(b.extractedUnit || '').trim().toLowerCase();
  if (unitA && unitB && unitA !== unitB) {
    return false;
  }

  return Math.abs(aVal - bVal) < 0.05;
}

function clusterDistinctValues(
  clauses: ConflictClauseInput[],
  resolvedParamKey?: string,
  options?: ConflictDetectionOptions
): ConflictClauseInput[][] {
  const clusters: ConflictClauseInput[][] = [];
  for (const c of clauses) {
    const existing = clusters.find(cl =>
      cl.every(member => areConflictValuesEquivalent(member, c, resolvedParamKey, options))
    );
    if (existing) existing.push(c);
    else clusters.push([c]);
  }
  return clusters;
}

/**
 * Classifies measurement unit dimension so incompatible physical/monetary requirements
 * (e.g. INR similar-work value vs km pipeline length vs kW pumping vs MLD WTP) are never
 * flagged as contradicting each other even if they share a coarse parameterKey.
 */
function classifyUnitDimension(unit?: string | null): string {
  const u = String(unit || '').trim().toLowerCase();
  if (!u) return 'NONE';
  if (/^(?:inr|rs\.?|₹|cr(?:ore)?s?\.?|lakh(?:s)?|lac(?:s)?)$/.test(u)) return 'CURRENCY';
  if (/^(?:km|m|mm|meter|meters|metre|metres|rmt)$/.test(u)) return 'LENGTH';
  if (/^(?:kw|mw|hp|kva)$/.test(u)) return 'POWER';
  if (/^(?:mld|kld|lpd|m3\/d)$/.test(u)) return 'FLOW_CAPACITY';
  if (/^(?:ml|kl|lakh\s*litres?|litres?)$/.test(u)) return 'VOLUME';
  if (/^(?:years?|yrs?|months?|days?)$/.test(u)) return 'DURATION';
  if (/^(?:%|percent|percentage)$/.test(u)) return 'PERCENTAGE';
  return `UNIT_${u}`;
}

function isJvClauseProhibition(c: ConflictClauseInput): boolean {
  const txt = `${c.summary || ''} ${c.verbatimQuote || ''}`.toLowerCase();
  return (
    /\b(?:jv|joint\s*venture|consortium)\b[^.]{0,80}\b(?:not\s*(?:allowed|permitted|eligible|accepted)|prohibited|banned|disallowed)\b/i.test(txt) ||
    /\b(?:no|not\s*allowing)\s+(?:jv|joint\s*venture|consortium)\b/i.test(txt) ||
    /\b(?:single[- ]entity\s*(?:bid(?:der)?s?)?\s*only|only\s*single[- ]entity)\b/i.test(txt)
  );
}

function isJvClausePermission(c: ConflictClauseInput): boolean {
  if (isJvClauseProhibition(c)) return false;
  const txt = `${c.summary || ''} ${c.verbatimQuote || ''}`.toLowerCase();
  return (
    /\b(?:jv|joint\s*venture|consortium)\b[^.]{0,90}\b(?:allowed|permitted|eligible|shall\s*be\s*allowed|may\s*participate)\b/i.test(txt) ||
    /\b(?:maximum|max\.?)\s*(?:\d+|two|three|four|five|six)\s*(?:firms?|members?|partners?|companies)\b/i.test(txt) ||
    /\b(?:minimum|min\.?)\s*share\s*of\s*lead\s*(?:member|partner)\b/i.test(txt) ||
    /\bfinancial\s*strengths?\s*of\s*(?:all|each\s*of)\s*the\s*(?:jv|joint\s*venture)\s*members?\b/i.test(txt)
  );
}

/**
 * Analyzes verified or extracted clauses across all pages to detect cross-page conflicts,
 * corrigendum overrides, and alternative scenarios without auto-resolving base contradictions.
 */
export function detectCrossPageConflicts(
  clauses: ConflictClauseInput[],
  options?: ConflictDetectionOptions
): CrossPageConflictReport {
  const effectiveOptions: ConflictDetectionOptions = {
    explicitDaysPerMonth:
      options?.explicitDaysPerMonth !== undefined
        ? options.explicitDaysPerMonth
        : extractExplicitDaysPerMonthDefinition(clauses),
  };
  const rawGrouped = new Map<string, ConflictClauseInput[]>();

  for (const c of clauses) {
    const key = String(refineMisclassifiedParameterKey(c) || '').trim().toLowerCase();
    if (!key) continue;
    if (!rawGrouped.has(key)) rawGrouped.set(key, []);
    rawGrouped.get(key)!.push(c);
  }

  // Partition by incompatible unit dimensions when multiple explicit dimensions exist under one key
  // (e.g., INR currency value vs km length are distinct cumulative criteria, never a contradiction)
  const grouped = new Map<string, { displayKey: string; items: ConflictClauseInput[] }>();
  for (const [key, items] of rawGrouped.entries()) {
    const explicitDims = new Set(
      items.map(c => classifyUnitDimension(c.extractedUnit)).filter(d => d !== 'NONE')
    );
    if (explicitDims.size <= 1) {
      grouped.set(key, { displayKey: key, items });
    } else {
      for (const c of items) {
        const dim = classifyUnitDimension(c.extractedUnit);
        const dimKey = `${key}::${dim}`;
        if (!grouped.has(dimKey)) grouped.set(dimKey, { displayKey: key, items: [] });
        grouped.get(dimKey)!.items.push(c);
      }
    }
  }

  const unresolvedConflicts: DetectedConflictRecord[] = [];
  const corrigendumOverrides: DetectedConflictRecord[] = [];
  const preservedAlternatives: DetectedConflictRecord[] = [];
  const auditNotes: string[] = [];

  for (const { displayKey: paramKey, items: rawItems } of grouped.values()) {
    if (rawItems.length < 2) continue;

    // P1-1 (D4.4.57): Null-valued supporting forms (e.g. FORM-4 turnover reporting template)
    // must NOT conflict with numeric qualification thresholds under the same parameterKey.
    const numericItems = rawItems.filter(
      c => typeof c.extractedNumericValue === 'number' && Number.isFinite(c.extractedNumericValue)
    );
    let items = numericItems.length >= 1 ? numericItems : rawItems;

    // D4.4.64: For non-numeric POA / registration / portal / DSC groups, restrict comparison to
    // clauses carrying explicit constraints whenever no polarity contradiction exists, so generic
    // supporting clauses never mask a genuine stamp-paper or class conflict.
    if (numericItems.length === 0) {
      if (paramKey === 'power_of_attorney') {
        const sigs = items.map(c => ({ c, sig: extractPoaSignature(c) }));
        const hasPolarityDiff =
          sigs.some(s => s.sig.requirement === 'NOT_REQUIRED') ||
          sigs.some(s => s.sig.notarized === 'NOT_REQUIRED');
        if (!hasPolarityDiff) {
          const withStamp = sigs.filter(s => s.sig.stampPaperRupees !== null).map(s => s.c);
          if (withStamp.length >= 2) items = withStamp;
        }
      } else if (paramKey === 'contractor_registration' || paramKey === 'contractor_registration_aa') {
        const sigs = items.map(c => ({ c, sig: extractContractorRegistrationClasses(c) }));
        const hasPolarityDiff = sigs.some(s => s.sig.requirement === 'NOT_REQUIRED');
        if (!hasPolarityDiff) {
          const withClass = sigs.filter(s => s.sig.classes.length > 0).map(s => s.c);
          if (withClass.length >= 2) items = withClass;
        }
      } else if (paramKey === 'e_procurement_portal' || paramKey === 'digital_signature') {
        const sigs = items.map(c => ({ c, sig: extractDigitalOrPortalSignature(c) }));
        const hasPolarityDiff = sigs.some(s => s.sig.requirement === 'NOT_REQUIRED');
        if (!hasPolarityDiff) {
          const withDscClass = sigs.filter(s => s.sig.dscClasses.length > 0).map(s => s.c);
          if (withDscClass.length >= 2) items = withDscClass;
        }
      } else if (paramKey === 'key_personnel') {
        const sigs = items.map(c => ({ c, sig: extractKeyPersonnelSignature(c) }));
        const hasPolarityDiff = sigs.some(s => s.sig.requirement === 'NOT_REQUIRED');
        if (!hasPolarityDiff) {
          const withRoleConstraints = sigs
            .filter(s => s.sig.roleExperienceYears.size > 0 || s.sig.roleHeadcounts.size > 0)
            .map(s => s.c);
          if (withRoleConstraints.length >= 2) items = withRoleConstraints;
        }
      }
    }

    if (items.length < 2) continue;

    // P1-1 (D4.4.57): Complementary JV policy clauses across different pages (e.g. Clause 34 p.46
    // + Clause 3.8(g) p.58) only conflict when one explicitly PROHIBITS JV and another explicitly
    // PERMITS JV (without a superseding corrigendum). Complementary permission/rule clauses are preserved.
    if (paramKey === 'jv_policy' && numericItems.length === 0) {
      const addendaJv = items.filter(isCorrigendumClause);
      const baseJv = items.filter(c => !isCorrigendumClause(c));
      const scopeJv = addendaJv.length > 0 ? addendaJv : baseJv;
      const hasProhibit = scopeJv.some(isJvClauseProhibition);
      const hasPermit = scopeJv.some(isJvClausePermission);
      if (!(hasProhibit && hasPermit)) {
        if (addendaJv.length > 0 && baseJv.length > 0) {
          const effectiveClause = addendaJv[addendaJv.length - 1];
          const supersededClauses = baseJv.filter(b => isJvClauseProhibition(b) !== isJvClauseProhibition(effectiveClause));
          if (supersededClauses.length > 0) {
            corrigendumOverrides.push({
              conflictId: `corr_${paramKey}_p${effectiveClause.sourcePage}`,
              parameterKey: paramKey,
              criterionType: effectiveClause.criterionType,
              status: 'CORRIGENDUM_SUPERSEDED',
              clauses: items,
              pages: Array.from(new Set(items.map(c => c.sourcePage))).sort((a, b) => a - b),
              effectiveClause,
              supersededClauses,
              explanation: `Corrigendum on page ${effectiveClause.sourcePage} supersedes prior JV policy clause(s).`,
            });
          }
        }
        continue;
      }
    }

    const addenda = items.filter(isCorrigendumClause);
    const baseItems = items.filter(c => !isCorrigendumClause(c));

    // Case A: Explicit alternative scenarios (e.g. Scenario 1 Rs. 4 Cr vs Scenario 2 Rs. 10 Cr)
    const altGroups = new Set(
      items.map(c => String(c.alternativeGroupId || '').trim()).filter(Boolean)
    );
    if (altGroups.size === 1 && items.every(c => Boolean(c.alternativeGroupId)) && addenda.length === 0) {
      const groupId = Array.from(altGroups)[0];
      const pages = Array.from(new Set(items.map(c => c.sourcePage))).sort((a, b) => a - b);
      preservedAlternatives.push({
        conflictId: `alt_${paramKey}_${groupId}`,
        parameterKey: paramKey,
        criterionType: items[0].criterionType,
        status: 'ALTERNATIVE_SCENARIO_PRESERVED',
        clauses: items,
        pages,
        effectiveClause: null,
        supersededClauses: [],
        explanation: `Preserved ${items.length} mutually alternative requirement options under group "${groupId}" across pages [${pages.join(', ')}].`
      });
      auditNotes.push(`Alternative scenario group "${groupId}" preserved for "${paramKey}".`);
      continue;
    }

    const allClusters = clusterDistinctValues(items, paramKey, effectiveOptions);
    if (allClusters.length <= 1) {
      // Multi-page restatement with equivalent values (e.g. 4 Cr and 400 Lakhs) -> consistent!
      continue;
    }

    // Case B: Corrigendum / Addendum amendment present
    if (addenda.length > 0) {
      const sortedAddenda = [...addenda].sort((a, b) => {
        const seqDiff = (b.corrigendumSequence ?? 0) - (a.corrigendumSequence ?? 0);
        if (seqDiff !== 0) return seqDiff;
        return b.sourcePage - a.sourcePage;
      });

      const topSeq = sortedAddenda[0].corrigendumSequence ?? null;
      const topPage = sortedAddenda[0].sourcePage;
      const topAddenda = sortedAddenda.filter(a =>
        topSeq !== null ? a.corrigendumSequence === topSeq : a.sourcePage === topPage
      );
      const topClusters = clusterDistinctValues(topAddenda, paramKey, effectiveOptions);

      if (topClusters.length === 1) {
        const effectiveClause = topAddenda[0];
        const supersededClauses = items.filter(
          c => c !== effectiveClause && !areConflictValuesEquivalent(c, effectiveClause, paramKey, effectiveOptions)
        );
        const pages = Array.from(new Set(items.map(c => c.sourcePage))).sort((a, b) => a - b);

        corrigendumOverrides.push({
          conflictId: `corr_${paramKey}_p${effectiveClause.sourcePage}`,
          parameterKey: paramKey,
          criterionType: effectiveClause.criterionType,
          status: 'CORRIGENDUM_SUPERSEDED',
          clauses: items,
          pages,
          effectiveClause,
          supersededClauses,
          explanation: `Corrigendum on page ${effectiveClause.sourcePage} supersedes earlier value(s) (${supersededClauses.map(s => `p.${s.sourcePage}: ${formatClauseValue(s)}`).join('; ')}) with "${formatClauseValue(effectiveClause)}".`
        });
        auditNotes.push(
          `Corrigendum on page ${effectiveClause.sourcePage} supersedes prior clause(s) for "${paramKey}".`
        );
        continue;
      }

      // Multiple top-rank addenda disagree -> cannot auto-resolve!
      const pages = Array.from(new Set(items.map(c => c.sourcePage))).sort((a, b) => a - b);
      unresolvedConflicts.push({
        conflictId: `conflict_${paramKey}_addenda`,
        parameterKey: paramKey,
        criterionType: items[0].criterionType,
        status: 'CONFLICT_REQUIRES_HUMAN_REVIEW',
        clauses: items,
        pages,
        effectiveClause: null,
        supersededClauses: [],
        explanation: `Conflicting corrigenda values for "${paramKey}" on pages [${pages.join(', ')}]; human review required before choosing any value.`
      });
      auditNotes.push(`CONFLICT_REQUIRES_HUMAN_REVIEW: Corrigenda disagree for "${paramKey}".`);
      continue;
    }

    // Case C: Base tender contains conflicting values across pages (excluding same alternative group)
    const baseClusters = clusterDistinctValues(baseItems, paramKey, effectiveOptions);
    if (baseClusters.length > 1) {
      const pages = Array.from(new Set(baseItems.map(c => c.sourcePage))).sort((a, b) => a - b);
      const desc = baseClusters
        .map(cl => `p.${cl[0].sourcePage}: ${formatClauseValue(cl[0])}`)
        .join(' vs ');
      const sccPages = Array.from(new Set(baseItems.filter(isSccClause).map(c => c.sourcePage))).sort((a, b) => a - b);
      const sccNote =
        sccPages.length > 0 && sccPages.length < pages.length
          ? ` Note: Special Conditions of Contract (SCC) on page(s) [${sccPages.join(', ')}] may take contractual precedence over IFB/BDS/GCC; verify governing value.`
          : '';
      unresolvedConflicts.push({
        conflictId: `conflict_${paramKey}_${pages.join('_')}`,
        parameterKey: paramKey,
        criterionType: baseItems[0].criterionType,
        status: 'CONFLICT_REQUIRES_HUMAN_REVIEW',
        clauses: baseItems,
        pages,
        effectiveClause: null, // Strictly NEVER auto-select one conflicting value!
        supersededClauses: [],
        explanation: `Unresolved base-tender conflict for "${paramKey}" across pages [${pages.join(', ')}] (${desc}). Human review required.${sccNote}`
      });
      auditNotes.push(`CONFLICT_REQUIRES_HUMAN_REVIEW: "${paramKey}" conflicts across pages [${pages.join(', ')}] (${desc}).${sccNote}`);
    }
  }

  return {
    hasUnresolvedConflicts: unresolvedConflicts.length > 0,
    unresolvedConflicts,
    corrigendumOverrides,
    preservedAlternatives,
    totalParametersChecked: grouped.size,
    auditNotes
  };
}

