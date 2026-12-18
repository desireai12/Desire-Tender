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
]);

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

  // 2. Contractor Registration vs E-Procurement Portal / Digital Signature
  if (existing === 'contractor_registration' || existing === 'contractor_registration_aa') {
    if (!mentionsContractorClassReg) {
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

  // 4. Coarse/empty keys for POA, Contractor Registration, Portal, and Digital Signature
  if (REFINABLE_COARSE_KEYS.has(existing)) {
    if (mentionsPowerOfAttorney) return 'power_of_attorney';
    if (mentionsContractorClassReg) return 'contractor_registration';
    if (mentionsEProcurementPortal) return 'e_procurement_portal';
    if (mentionsDigitalSignature) return 'digital_signature';
  }

  return existing || null;
}

function normalizeDurationToMonths(value: number, unit?: string | null): number | null {
  const u = String(unit || '').trim().toLowerCase();
  if (/^(?:years?|yrs?\.?)$/.test(u)) return value * 12;
  if (/^(?:months?|mos?\.?)$/.test(u)) return value;
  return null;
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
  resolvedParamKey?: string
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

  const unitA = String(a.extractedUnit || '').trim().toLowerCase();
  const unitB = String(b.extractedUnit || '').trim().toLowerCase();
  if (unitA && unitB && unitA !== unitB) {
    return false;
  }

  return Math.abs(aVal - bVal) < 0.05;
}

function clusterDistinctValues(
  clauses: ConflictClauseInput[],
  resolvedParamKey?: string
): ConflictClauseInput[][] {
  const clusters: ConflictClauseInput[][] = [];
  for (const c of clauses) {
    const existing = clusters.find(cl =>
      cl.every(member => areConflictValuesEquivalent(member, c, resolvedParamKey))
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
export function detectCrossPageConflicts(clauses: ConflictClauseInput[]): CrossPageConflictReport {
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

    const allClusters = clusterDistinctValues(items, paramKey);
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
      const topClusters = clusterDistinctValues(topAddenda, paramKey);

      if (topClusters.length === 1) {
        const effectiveClause = topAddenda[0];
        const supersededClauses = items.filter(
          c => c !== effectiveClause && !areConflictValuesEquivalent(c, effectiveClause, paramKey)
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
    const baseClusters = clusterDistinctValues(baseItems, paramKey);
    if (baseClusters.length > 1) {
      const pages = Array.from(new Set(baseItems.map(c => c.sourcePage))).sort((a, b) => a - b);
      const desc = baseClusters
        .map(cl => `p.${cl[0].sourcePage}: ${formatClauseValue(cl[0])}`)
        .join(' vs ');
      unresolvedConflicts.push({
        conflictId: `conflict_${paramKey}_${pages.join('_')}`,
        parameterKey: paramKey,
        criterionType: baseItems[0].criterionType,
        status: 'CONFLICT_REQUIRES_HUMAN_REVIEW',
        clauses: baseItems,
        pages,
        effectiveClause: null, // Strictly NEVER auto-select one conflicting value!
        supersededClauses: [],
        explanation: `Unresolved base-tender conflict for "${paramKey}" across pages [${pages.join(', ')}] (${desc}). Human review required.`
      });
      auditNotes.push(`CONFLICT_REQUIRES_HUMAN_REVIEW: "${paramKey}" conflicts across pages [${pages.join(', ')}] (${desc}).`);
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

