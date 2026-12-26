/**
 * Generalized Tender-Specific Deterministic Eligibility Evaluator (Stage C4)
 *
 * Evaluates ANY uploaded tender against VerifiedCompanyKnowledgeBundle + explicit
 * tender-specific rules without hardcoding any tender names, numbers, partner scores,
 * or company facts in evaluator logic.
 *
 * Strictly preserves:
 * - AGENTS.md section ordering: Financial -> Technical -> Others
 * - Complete quote + provenance backing for every criterion & company credential
 * - Non-overwritable Incomplete Extraction & Cross-Page Conflict gates
 * - Corporate Qualification vs Proposal Readiness separation
 * - 3-state JV Policy (PERMITTED | PROHIBITED | NOT_SPECIFIED) with Desire-Alone default
 */

import type { VerificationStatus } from './evidenceVerifier';
import type { CrossPageConflictReport } from './crossPageConflictDetector';
import type { CompletenessAuditReport } from './completenessAuditor';

export interface VerifiedEvidenceCriterion {
  criterionId: string;
  criterionType: 'FINANCIAL' | 'TECHNICAL' | 'OTHERS';
  parameterKey?: string;
  clauseNumber?: string;
  sourcePage: number;
  summary: string;
  verbatimQuote: string;
  verificationStatus?: VerificationStatus;
  isVerified: boolean;
  extractedNumericValue?: number | string | null;
  extractedUnit?: string | null;
  normalizedNumericValue?: number | null;
  normalizedUnit?: string | null;
  alternativeGroupId?: string | null;
}
import {
  propagateAnd,
  propagateNOfM,
  propagateOr,
  type CorporateQualificationStatus,
  type CriterionStatus,
  type OverallTenderVerdict,
  type ProposalReadinessStatus,
} from './tenderRuleAdapter';
import type {
  FinancialCombinationFormula,
  JvPolicyStatus,
  TechnicalCombinationFormula,
} from './evaluatorBridge';
import type {
  FinancialKnowledgeRecord,
  HistoricalReferenceHint,
  KnowledgeCategory,
  VerifiedCompanyKnowledgeBundle,
  VerifiedCredentialBase,
} from './verifiedCompanyKnowledge';
import {
  buildCannotCheckExplanation,
  calculateDeterministicShortfall,
  classifyCannotCheckReasonCode,
  retrieveCompanyEvidenceForCriterion,
  type CannotCheckReasonCode,
  type DeterministicShortfallResult,
  type RetrievalCompletenessLedger,
} from './companyEvidenceRetriever';

export type ReadinessDomain = 'CORPORATE_QUALIFICATION' | 'PROPOSAL_READINESS' | 'CONTRACTUAL_INFO';

export type DisplayEvaluationStatus = 'PASS' | 'FAIL' | 'CANNOT CHECK' | 'INFO';

export function toDisplayEvaluationStatus(status: CriterionStatus): DisplayEvaluationStatus {
  return status === 'CANNOT_CHECK' ? 'CANNOT CHECK' : status;
}

export interface GenericFinancialRule {
  ruleId: string;
  title: string;
  ruleKind:
    | 'ANNUAL_TURNOVER_N_OF_M'
    | 'THREE_YEAR_AVG_TURNOVER'
    | 'PEAK_TURNOVER'
    | 'CONSTRUCTION_TURNOVER'
    | 'NET_WORTH'
    | 'NET_CASH_ACCRUAL'
    | 'NET_WORKING_CAPITAL'
    | 'PROFIT_AFTER_TAX'
    | 'PROFIT_BEFORE_TAX'
    | 'SOLVENCY'
    | 'CREDIT_FACILITY'
    | 'BID_CAPACITY'
    | 'UNCLASSIFIED_FINANCIAL';
  requiredAmountCr: number | null;
  requiredYearsCount?: number;
  windowYearsCount?: number;
  requireConsecutiveYears?: boolean;
  targetFinancialYear?: string | null;
  excludesRevaluationReserve?: boolean;
  escalationMultipliers?: Record<string, number>;
  alternativeGroupId?: string | null;
  sourcePage: number | null;
  clauseNumber?: string;
  verbatimQuote: string;
  evidenceVerified: boolean;
  tenderVerificationStatus?: VerificationStatus;
  extractedValue?: number | string | null;
  extractedUnit?: string | null;
  readinessDomain?: ReadinessDomain;
  isDisqualifying?: boolean;
}

export interface GenericTechnicalRule {
  ruleId: string;
  title: string;
  ruleKind:
    | 'SIMILAR_WORK'
    | 'OM_EXPERIENCE'
    | 'PHYSICAL_QUANTITY'
    | 'YEARS_IN_BUSINESS'
    | 'WORK_COMPLETION_CERT_AUTHORITY'
    | 'REGISTRATION'
    | 'ISO_OR_LICENCE'
    | 'EQUIPMENT'
    | 'PERSONNEL'
    | 'UNCLASSIFIED_TECHNICAL';
  omMetricMode?: 'ANNUAL_PAYOUT' | 'PROJECT_COST';
  similarWorkMode?: 'SINGLE_WORK' | 'TWO_WORKS' | 'THREE_WORKS' | 'CUMULATIVE_VALUE';
  minWorkValueCr?: number | null;
  minWorksCount?: number;
  minDurationYears?: number | null;
  requiredPhysicalValue?: number | null;
  requiredPhysicalUnit?: string | null;
  requiredMinDiameterMm?: number | null;
  requiredKeywords?: string[];
  /** Defaults to true (subcontracted works excluded unless explicitly permitted). */
  excludeSubcontracted?: boolean;
  requiredIssuingAuthorityRank?: 'EXECUTIVE_ENGINEER_OR_ABOVE' | 'GOVT_OR_PSU' | 'ANY';
  requiredClassTokens?: string[];
  requiredQuantity?: number;
  minExperienceYears?: number;
  requiredQualificationKeywords?: string[];
  alternativeGroupId?: string | null;
  sourcePage: number | null;
  clauseNumber?: string;
  verbatimQuote: string;
  evidenceVerified: boolean;
  tenderVerificationStatus?: VerificationStatus;
  extractedValue?: number | string | null;
  extractedUnit?: string | null;
  readinessDomain?: ReadinessDomain;
}

export interface GenericOtherRule {
  ruleId: string;
  title: string;
  ruleKind: 'BLACKLISTING' | 'JV_POLICY' | 'LITIGATION' | 'CHECKLIST_DOCUMENT' | 'INFORMATIONAL';
  sourcePage: number | null;
  clauseNumber?: string;
  verbatimQuote: string;
  evidenceVerified: boolean;
  tenderVerificationStatus?: VerificationStatus;
  extractedValue?: number | string | null;
  extractedUnit?: string | null;
  readinessDomain?: ReadinessDomain;
  isDisqualifying?: boolean;
}

export interface GenericAlternativeGroupSpec {
  groupId: string;
  label: string;
  category: 'FINANCIAL' | 'TECHNICAL' | 'OTHERS';
  combinator: 'AND' | 'OR' | 'N_OF_M';
  minRequired?: number;
  memberRuleIds: string[];
}

export interface GenericTenderJvPolicy {
  status: JvPolicyStatus;
  reason: string;
  sourcePage?: number | null;
  sourcePages?: number[];
  sourceQuote?: string;
  financialFormula: FinancialCombinationFormula;
  technicalFormula: TechnicalCombinationFormula;
  maxMembers?: number | null;
  leadMinFinancialSharePct?: number | null;
  partnerMinFinancialSharePct?: number | null;
  financialProportionateRule?: boolean;
  physicalFulfillmentRule?: 'ANY_ONE_MEMBER_INDIVIDUALLY' | 'COMBINED' | 'LEAD_ONLY' | 'NOT_SPECIFIED';
  hasConflictingPolicy?: boolean;
  nonPoolableCredentials?: string[];
}

export interface GenericTenderSpec {
  tenderTitle: string;
  tenderReference?: string;
  estimatedCostCr?: number | null;
  evaluationDateIso?: string;
  financialRules: GenericFinancialRule[];
  technicalRules: GenericTechnicalRule[];
  otherRules: GenericOtherRule[];
  alternativeGroups?: GenericAlternativeGroupSpec[];
  jvPolicy: GenericTenderJvPolicy;
  completenessReport?: CompletenessAuditReport | null;
  conflictReport?: CrossPageConflictReport | null;
}

export interface GenericCompanyEvidenceRef {
  recordId: string;
  label: string;
  sourceDocument: string;
  sourcePageOrRef: string;
  verificationStatus: string;
  validUpto?: string | null;
  isExpired?: boolean;
  valueUsed: number | string | null;
}

export interface GenericEvaluatedItem {
  ruleId: string;
  category: 'FINANCIAL' | 'TECHNICAL' | 'OTHERS';
  readinessDomain: ReadinessDomain;
  title: string;
  status: CriterionStatus;
  displayStatus?: DisplayEvaluationStatus;
  tenderEvidenceVerificationStatus?: VerificationStatus;
  extractedValue?: number | string | null;
  extractedUnit?: string | null;
  requirementSummary: string;
  companyEvidenceSummary: string;
  reasoning: string;
  sourcePage: number | null;
  clauseNumber?: string;
  verbatimQuote: string;
  alternativeGroupId?: string | null;
  companyEvidenceRefs: GenericCompanyEvidenceRef[];
  cannotCheckReasonCode?: CannotCheckReasonCode | null;
  shortfall?: DeterministicShortfallResult | null;
  retrievalLedger?: RetrievalCompletenessLedger | null;
}

function toCompanyEvidenceRef(
  rec: Pick<
    VerifiedCredentialBase,
    'recordId' | 'label' | 'sourceDocument' | 'sourcePageOrRef' | 'verificationStatus' | 'validUpto' | 'isExpired'
  >,
  valueUsed: number | string | null,
  labelOverride?: string
): GenericCompanyEvidenceRef {
  return {
    recordId: rec.recordId,
    label: labelOverride ?? rec.label,
    sourceDocument: rec.sourceDocument,
    sourcePageOrRef: rec.sourcePageOrRef,
    verificationStatus: rec.verificationStatus,
    validUpto: rec.validUpto ?? null,
    isExpired: Boolean(rec.isExpired),
    valueUsed,
  };
}

export interface GenericAlternativeGroupResult {
  groupId: string;
  label: string;
  category: 'FINANCIAL' | 'TECHNICAL' | 'OTHERS';
  combinator: 'AND' | 'OR' | 'N_OF_M';
  status: CriterionStatus;
  memberResults: Array<{ ruleId: string; status: CriterionStatus }>;
  reasoning: string;
}

export interface JvMemberStakeConfig {
  companyId: string;
  companyName: string;
  stakePct: number;
  isLead?: boolean;
  isIndianEntity?: boolean;
}

export interface JvConsortiumConfig {
  leadStakePct?: number;
  partnerStakePct?: number;
  members?: JvMemberStakeConfig[];
  /** Explicit platform-configured limits (never auto-populated from tender PDF defaults). */
  maxMembers?: number;
  minLeadStakePct?: number;
  minOtherStakePct?: number;
  requireIndianLead?: boolean;
  /** Optional explicit platform financial rule override; defaults to existing platform JV methodology. */
  financialRuleMode?: 'PLATFORM_DEFAULT' | 'PROPORTIONATE_PER_MEMBER';
  hasJvAgreement?: boolean;
  rolesResponsibilitiesDefined?: boolean;
  jointAndSeveralLiabilityConfirmed?: boolean;
}

export interface JvConstitutionCheckItem {
  rule: string;
  requirement: string;
  actual: string;
  status: 'PASS' | 'FAIL' | 'CANNOT CHECK' | 'INFO';
}

export interface JvConstitutionValidationResult {
  status: CriterionStatus;
  leadStakePct: number;
  partnerStakePct: number;
  memberCount: number;
  checks: JvConstitutionCheckItem[];
  summary: string;
}

export interface ThreePerspectiveEvaluationBundle {
  desire: GenericTenderEvaluationReport;
  jv: GenericTenderEvaluationReport;
  combined: GenericTenderEvaluationReport;
  selectedPartnerId: string | null;
  selectedPartnerName: string | null;
  hasVerifiedPartnerProfile: boolean;
}

export interface GenericTenderEvaluationReport {
  tenderTitle: string;
  tenderReference?: string;
  evaluationDateIso: string;
  evaluationMode: 'DESIRE_ALONE' | 'PARTNER_ALONE' | 'JOINT_VENTURE';
  perspectiveKey?: 'desire' | 'jv' | 'combined';
  perspectiveLabel?: string;
  evaluatedEntities: {
    leadCompanyId: string;
    leadCompanyName: string;
    partnerCompanyId?: string | null;
    partnerCompanyName?: string | null;
  };
  overallVerdict: OverallTenderVerdict;
  legacyVerdictText: string;
  corporateQualificationStatus: CorporateQualificationStatus;
  proposalReadinessStatus: ProposalReadinessStatus;
  completenessGatePassed: boolean;
  conflictGatePassed: boolean;
  jvEvaluation: {
    policyStatus: JvPolicyStatus;
    partnerRequested: boolean;
    poolingPermitted: boolean;
    status: CriterionStatus;
    reason: string;
    sourcePage?: number | null;
    sourceQuote?: string;
    financialRuleMode?: 'PROPORTIONATE_PER_MEMBER' | 'ARITHMETIC_POOL' | 'LEAD_ONLY' | 'FORMULA_NOT_SPECIFIED';
    physicalRuleMode?: 'ANY_ONE_MEMBER_INDIVIDUALLY' | 'COMBINED' | 'LEAD_ONLY' | 'NOT_SPECIFIED';
    partnerProfileMissing?: boolean;
  };
  jvConstitution?: JvConstitutionValidationResult | null;
  /** Ordered strictly per AGENTS.md: Financial -> Technical -> Others */
  sections: {
    Financial: GenericEvaluatedItem[];
    Technical: GenericEvaluatedItem[];
    Others: GenericEvaluatedItem[];
  };
  alternativeGroupResults: GenericAlternativeGroupResult[];
  nonEvaluativeReferenceHints: HistoricalReferenceHint[];
  auditWarnings: string[];
  summary: {
    totalCriteria: number;
    financialCount: number;
    technicalCount: number;
    othersCount: number;
    passCount: number;
    failCount: number;
    cannotCheckCount: number;
    infoCount: number;
  };
}

function getEffectiveTurnoverByFy(
  lead: VerifiedCompanyKnowledgeBundle,
  partner: VerifiedCompanyKnowledgeBundle | null,
  jvPolicy: GenericTenderJvPolicy
): Array<{ fy: string; amountCr: number; sourceRef: GenericCompanyEvidenceRef }> {
  const leadMap = new Map<string, { amount: number; ref: GenericCompanyEvidenceRef }>();
  for (const r of lead.financials.annualTurnovers) {
    if (r.isVerified && typeof r.amountCr === 'number') {
      leadMap.set(r.financialYear, {
        amount: r.amountCr,
        ref: {
          recordId: r.recordId,
          label: r.label,
          sourceDocument: r.sourceDocument,
          sourcePageOrRef: r.sourcePageOrRef,
          verificationStatus: r.verificationStatus,
          valueUsed: r.amountCr,
        },
      });
    }
  }

  if (!partner) {
    return Array.from(leadMap.entries()).map(([fy, v]) => ({
      fy,
      amountCr: v.amount,
      sourceRef: v.ref,
    }));
  }

  const partnerMap = new Map<string, number>();
  for (const r of partner.financials.annualTurnovers) {
    if (r.isVerified && typeof r.amountCr === 'number') {
      partnerMap.set(r.financialYear, r.amountCr);
    }
  }

  const allYears = Array.from(new Set([...leadMap.keys(), ...partnerMap.keys()]));
  const result: Array<{ fy: string; amountCr: number; sourceRef: GenericCompanyEvidenceRef }> = [];

  for (const fy of allYears) {
    const leadEntry = leadMap.get(fy);
    const lVal = leadEntry?.amount ?? 0;
    const pVal = partnerMap.get(fy) ?? 0;
    let combined = lVal;

    if (jvPolicy.financialFormula === 'WEIGHTED_SUM') {
      const leadShare = jvPolicy.leadMinFinancialSharePct ?? 0.6;
      const partnerShare = 1 - leadShare;
      combined = Number((lVal * leadShare + pVal * partnerShare).toFixed(2));
    } else if (jvPolicy.financialFormula === 'ARITHMETIC_POOL') {
      combined = Number((lVal + pVal).toFixed(2));
    } else if (jvPolicy.financialFormula === 'LEAD_ONLY') {
      combined = lVal;
    }

    if (leadEntry) {
      result.push({
        fy,
        amountCr: combined,
        sourceRef: {
          ...leadEntry.ref,
          valueUsed: combined,
          label: `${leadEntry.ref.label} (${jvPolicy.financialFormula})`,
        },
      });
    }
  }
  return result;
}

function resolveJvStakes(
  jvConfig?: JvConsortiumConfig
): {
  leadPct: number | null;
  partnerPct: number | null;
  leadRatio: number | null;
  partnerRatio: number | null;
  hasExplicitStakes: boolean;
} {
  const normalizePct = (v: number | null | undefined): number | null => {
    if (typeof v !== 'number' || !Number.isFinite(v) || v <= 0) return null;
    return v <= 1 ? Number((v * 100).toFixed(2)) : Number(v.toFixed(2));
  };

  if (Array.isArray(jvConfig?.members) && jvConfig!.members.length >= 2) {
    const leadMem = jvConfig!.members.find((m) => m.isLead) ?? jvConfig!.members[0];
    const otherMems = jvConfig!.members.filter((m) => m !== leadMem);
    const leadPct = normalizePct(leadMem.stakePct);
    const partnerPct = Number(
      otherMems.reduce((acc, m) => acc + (Number.isFinite(m.stakePct) ? m.stakePct : 0), 0).toFixed(2)
    );
    if (leadPct !== null && partnerPct > 0) {
      return {
        leadPct,
        partnerPct,
        leadRatio: leadPct / 100,
        partnerRatio: partnerPct / 100,
        hasExplicitStakes: true,
      };
    }
  }

  const leadPct = normalizePct(jvConfig?.leadStakePct);
  const partnerPct = normalizePct(jvConfig?.partnerStakePct);
  if (leadPct !== null && partnerPct !== null) {
    return {
      leadPct,
      partnerPct,
      leadRatio: leadPct / 100,
      partnerRatio: partnerPct / 100,
      hasExplicitStakes: true,
    };
  }

  // Never invent a default 60/40 split when platform stakes are not explicitly provided.
  return {
    leadPct: null,
    partnerPct: null,
    leadRatio: null,
    partnerRatio: null,
    hasExplicitStakes: false,
  };
}

export function validateJvConstitution(
  jvPolicy: GenericTenderJvPolicy,
  jvConfig: JvConsortiumConfig | undefined,
  lead: VerifiedCompanyKnowledgeBundle,
  partner: VerifiedCompanyKnowledgeBundle | null,
  partnerDisplayName?: string | null
): JvConstitutionValidationResult {
  const stakes = resolveJvStakes(jvConfig);
  const members: JvMemberStakeConfig[] =
    Array.isArray(jvConfig?.members) && jvConfig!.members.length > 0
      ? jvConfig!.members
      : [
          {
            companyId: lead.companyId,
            companyName: lead.companyName,
            stakePct: stakes.leadPct ?? 0,
            isLead: true,
          },
          {
            companyId: partner?.companyId || 'selected-partner',
            companyName: partner?.companyName || partnerDisplayName || 'Selected JV Partner',
            stakePct: stakes.partnerPct ?? 0,
            isLead: false,
          },
        ];

  const leadMember = members.find((m) => m.isLead) ?? members[0];
  const otherMembers = members.filter((m) => m !== leadMember);

  const checks: JvConstitutionCheckItem[] = [];
  let hasStructuralFail = false;

  // Validate ONLY explicitly configured platform constraints (never hardcode 3 / 60% / 15% defaults)
  if (typeof jvConfig?.maxMembers === 'number' && Number.isFinite(jvConfig.maxMembers) && jvConfig.maxMembers > 0) {
    const membersOk = members.length <= jvConfig.maxMembers;
    if (!membersOk) hasStructuralFail = true;
    checks.push({
      rule: 'Maximum JV Members',
      requirement: `Maximum ${jvConfig.maxMembers} members (platform JV config)`,
      actual: `${members.length} member(s): ${members.map((m) => m.companyName).join(', ')}`,
      status: membersOk ? 'PASS' : 'FAIL',
    });
  }

  if (stakes.hasExplicitStakes) {
    const totalStake = Number(
      members.reduce((acc, m) => acc + (Number.isFinite(m.stakePct) ? m.stakePct : 0), 0).toFixed(2)
    );
    const totalOk = Math.abs(totalStake - 100) <= 0.01;
    if (!totalOk) hasStructuralFail = true;
    checks.push({
      rule: 'Total JV Equity Share',
      requirement: 'Combined member stakes must equal 100%',
      actual: `${totalStake}%`,
      status: totalOk ? 'PASS' : 'FAIL',
    });

    if (typeof jvConfig?.minLeadStakePct === 'number' && Number.isFinite(jvConfig.minLeadStakePct)) {
      const leadStakeOk = leadMember.stakePct >= jvConfig.minLeadStakePct;
      if (!leadStakeOk) hasStructuralFail = true;
      checks.push({
        rule: 'Lead Partner Minimum Share',
        requirement: `Lead partner stake >= ${jvConfig.minLeadStakePct}% (platform JV config)`,
        actual: `${leadMember.companyName}: ${leadMember.stakePct}%`,
        status: leadStakeOk ? 'PASS' : 'FAIL',
      });
    }

    if (typeof jvConfig?.minOtherStakePct === 'number' && Number.isFinite(jvConfig.minOtherStakePct)) {
      const failingOthers = otherMembers.filter((m) => m.stakePct < jvConfig.minOtherStakePct!);
      const othersStakeOk = otherMembers.length > 0 && failingOthers.length === 0;
      if (!othersStakeOk) hasStructuralFail = true;
      checks.push({
        rule: 'Other Member(s) Minimum Share',
        requirement: `Each other member stake >= ${jvConfig.minOtherStakePct}% (platform JV config)`,
        actual:
          otherMembers.length > 0
            ? otherMembers.map((m) => `${m.companyName}: ${m.stakePct}%`).join('; ')
            : 'No other JV member configured',
        status: othersStakeOk ? 'PASS' : 'FAIL',
      });
    }
  } else {
    checks.push({
      rule: 'JV Equity Stake Configuration',
      requirement: 'Platform JV methodology (no universal default equity split assumed)',
      actual: `Evaluating ${lead.companyName} + ${partner?.companyName || partnerDisplayName || 'Selected JV Partner'} under existing platform JV methodology`,
      status: 'INFO',
    });
  }

  if (jvConfig?.requireIndianLead) {
    const hasIndianCinOrPan =
      /^[UL]\d{5}[A-Z]{2}\d{4}[A-Z]{3}\d{6}$/i.test(String(lead.identifiers?.cin || '')) ||
      /^[A-Z]{5}\d{4}[A-Z]$/i.test(String(lead.identifiers?.pan || ''));
    const leadIndianStatus: 'PASS' | 'FAIL' | 'CANNOT CHECK' =
      leadMember.isIndianEntity === false
        ? 'FAIL'
        : leadMember.isIndianEntity === true || hasIndianCinOrPan
          ? 'PASS'
          : 'CANNOT CHECK';
    if (leadIndianStatus === 'FAIL') hasStructuralFail = true;
    checks.push({
      rule: 'Lead Partner Indian Entity Condition',
      requirement: 'Lead partner must be an Indian entity (platform JV config)',
      actual:
        leadIndianStatus === 'PASS'
          ? `${lead.companyName} verified Indian entity${lead.identifiers?.cin ? ` (CIN: ${lead.identifiers.cin})` : ''}`
          : leadIndianStatus === 'FAIL'
            ? `${leadMember.companyName} is marked as non-Indian entity`
            : 'Indian entity registration/CIN not verified',
      status: leadIndianStatus,
    });
  }

  checks.push({
    rule: 'Platform JV Evaluation Methodology',
    requirement: 'Authoritative platform JV rules applied to extracted tender thresholds',
    actual:
      jvConfig?.financialRuleMode === 'PROPORTIONATE_PER_MEMBER' && stakes.hasExplicitStakes
        ? `Explicit platform proportionate stakes: Lead ${stakes.leadPct}% / Partner ${stakes.partnerPct}%; individual physical qualification`
        : 'Existing platform JV methodology: pooled average turnover & net worth, max-of-members peak/N-of-M turnover & solvency, individual physical qualification (no partial physical summing)',
    status: 'INFO',
  });

  const agreementStatus: 'PASS' | 'CANNOT CHECK' =
    jvConfig?.hasJvAgreement && jvConfig?.rolesResponsibilitiesDefined && jvConfig?.jointAndSeveralLiabilityConfirmed
      ? 'PASS'
      : 'CANNOT CHECK';
  checks.push({
    rule: 'JV Agreement & Joint/Several Liability',
    requirement: 'Executed JV agreement defining roles, authorization, and joint & several liability',
    actual:
      agreementStatus === 'PASS'
        ? 'JV agreement, roles, and joint & several liability confirmed'
        : 'Verify signed JV agreement, power of attorney, roles, and joint & several liability prior to submission',
    status: agreementStatus,
  });

  const status: CriterionStatus = hasStructuralFail
    ? 'FAIL'
    : !partner
      ? 'CANNOT_CHECK'
      : 'PASS';

  const summary = hasStructuralFail
    ? `JV Constitution FAIL: ${checks.filter((c) => c.status === 'FAIL').map((c) => `${c.rule} (${c.actual})`).join('; ')}`
    : !partner
      ? `JV Permitted (${jvPolicy.status}), but selected partner "${partnerDisplayName || 'Unknown'}" has no verified company profile.`
      : `JV Consortium Active (${members.length} members: ${leadMember.companyName} + ${otherMembers.map((m) => m.companyName).join(', ')}; existing platform JV methodology applied).`;

  return {
    status,
    leadStakePct: stakes.leadPct ?? 0,
    partnerStakePct: stakes.partnerPct ?? 0,
    memberCount: members.length,
    checks,
    summary,
  };
}

function evaluateFinancialRule(
  rule: GenericFinancialRule,
  lead: VerifiedCompanyKnowledgeBundle,
  partner: VerifiedCompanyKnowledgeBundle | null,
  jvPolicy: GenericTenderJvPolicy,
  jvConfig?: JvConsortiumConfig,
  partnerMissingInCombined: boolean = false
): GenericEvaluatedItem {
  const domain: ReadinessDomain = rule.readinessDomain ?? 'CORPORATE_QUALIFICATION';
  const baseItem = {
    ruleId: rule.ruleId,
    category: 'FINANCIAL' as const,
    readinessDomain: domain,
    title: rule.title,
    sourcePage: rule.sourcePage,
    clauseNumber: rule.clauseNumber,
    verbatimQuote: rule.verbatimQuote,
    alternativeGroupId: rule.alternativeGroupId ?? null,
  };

  if (!rule.evidenceVerified) {
    return {
      ...baseItem,
      status: 'CANNOT_CHECK',
      requirementSummary: rule.requiredAmountCr !== null ? `₹${rule.requiredAmountCr} Cr` : rule.title,
      companyEvidenceSummary: 'Tender clause evidence unverified / Vision-only.',
      reasoning: 'Cannot determine: Tender financial requirement quote/table cell has not passed evidence verification.',
      companyEvidenceRefs: [],
    };
  }

  const stakes = resolveJvStakes(jvConfig);
  const isJvCombinedActive = (partner !== null || partnerMissingInCombined) && jvPolicy.status === 'PERMITTED';
  const wantsProportionateJv = isJvCombinedActive && jvConfig?.financialRuleMode === 'PROPORTIONATE_PER_MEMBER';
  const isProportionateJv = wantsProportionateJv && stakes.hasExplicitStakes;
  const isPlatformJvCombined = isJvCombinedActive && !wantsProportionateJv;

  // Fail closed: if proportionate mode is explicitly requested without explicit platform stakes, NEVER invent 60/40
  if (wantsProportionateJv && !stakes.hasExplicitStakes) {
    return {
      ...baseItem,
      status: 'CANNOT_CHECK',
      cannotCheckReasonCode: 'JV_ALLOCATION_UNVERIFIED',
      shortfall: calculateDeterministicShortfall({
        metricKey: rule.ruleKind,
        evidenceMetricKey: rule.ruleKind,
        requiredValue: rule.requiredAmountCr,
        requiredUnit: 'Cr',
        verifiedValue: null,
        verifiedUnit: 'Cr',
        isVerified: false,
        allocationVerified: false,
      }),
      requirementSummary: rule.requiredAmountCr ? `${rule.title} (>= ₹${rule.requiredAmountCr} Cr)` : rule.title,
      companyEvidenceSummary: 'JV member financial stakes are not explicitly configured.',
      reasoning:
        'NEEDS REVIEW: Proportionate JV financial evaluation requires explicit platform member stakes; no default equity split is assumed.',
      companyEvidenceRefs: [],
    };
  }

  // GA-Infra-15.2: Helper for deterministic multi-FY financial metric evaluation (PAT, PBT, Working Capital, Construction Turnover)
  const evaluateStructuredFinancialMetric = (cfg: {
    metricKey: FinancialKnowledgeRecord['metric'];
    metricLabel: string;
    records: FinancialKnowledgeRecord[];
    partnerRecords?: FinancialKnowledgeRecord[];
    requireMonetaryThreshold: boolean;
  }): GenericEvaluatedItem => {
    const reqCr =
      typeof rule.requiredAmountCr === 'number' && Number.isFinite(rule.requiredAmountCr) && rule.requiredAmountCr > 0
        ? rule.requiredAmountCr
        : null;
    const reqYears = Math.max(1, rule.requiredYearsCount ?? 1);
    const windowYears = rule.windowYearsCount ? Math.max(reqYears, rule.windowYearsCount) : null;
    const requireConsec = Boolean(rule.requireConsecutiveYears);

    const retrieval = retrieveCompanyEvidenceForCriterion({
      authorizedCompanyId: lead.companyId,
      criterionId: rule.ruleId,
      categories: ['FINANCIAL'],
      financialMetrics: [cfg.metricKey],
      leadBundle: lead,
      partnerBundle: partner,
      jvModeEnabled: Boolean(partner),
      jvPoolingPermitted: jvPolicy.status === 'PERMITTED' && jvPolicy.financialFormula !== 'FORMULA_NOT_SPECIFIED',
      evaluationTimestampIso: `${lead.evaluationDateIso}T00:00:00.000Z`,
    });

    // Fail-closed on verified source conflicts (NEVER silently pick one value for PASS!)
    if (retrieval.conflicts.length > 0) {
      const conflictMsg = retrieval.conflicts.map((c) => c.explanation).join(' | ');
      return {
        ...baseItem,
        status: 'CANNOT_CHECK',
        cannotCheckReasonCode: 'SOURCE_CONFLICT',
        shortfall: calculateDeterministicShortfall({
          metricKey: cfg.metricKey,
          evidenceMetricKey: cfg.metricKey,
          requiredValue: reqCr,
          requiredUnit: 'Cr',
          verifiedValue: null,
          verifiedUnit: 'Cr',
          isVerified: false,
          hasSourceConflict: true,
        }),
        retrievalLedger: retrieval.ledger,
        requirementSummary: reqCr ? `${cfg.metricLabel} >= ₹${reqCr} Cr` : rule.title,
        companyEvidenceSummary: `Conflicting verified ${cfg.metricLabel} sources detected.`,
        reasoning: buildCannotCheckExplanation({
          reasonCode: 'SOURCE_CONFLICT',
          requirementLabel: reqCr ? `${cfg.metricLabel} >= ₹${reqCr} Cr` : rule.title,
          searchedCategories: ['FINANCIAL'],
          foundSummary: conflictMsg,
          missingOrBlocker: 'Multiple verified sources report different figures for the same financial year.',
          requiredNextEvidence: `Reconciled CA certificate / audited financial statement resolving ${cfg.metricLabel} discrepancy.`,
        }),
        companyEvidenceRefs: retrieval.verifiedRecords.map((e) =>
          toCompanyEvidenceRef(e.record, (e.record as FinancialKnowledgeRecord).amountCr)
        ),
      };
    }

    const parseFyYear = (fy?: string | null): number => {
      const m = String(fy || '').match(/(20\d{2})\s*[-–/]\s*\d{2,4}/);
      return m ? Number(m[1]) : -1;
    };

    const allLeadRecs = (cfg.records || [])
      .slice()
      .sort((a, b) => parseFyYear(a.financialYear) - parseFyYear(b.financialYear));

    // Check expired or unverified-only records
    const verifiedLeadRecs = allLeadRecs.filter(
      (r) => r.isVerified && !r.isExpired && typeof r.amountCr === 'number' && Number.isFinite(r.amountCr)
    );
    const expiredLeadRecs = allLeadRecs.filter((r) => r.isExpired || r.verificationStatus === 'EXPIRED');
    const unverifiedLeadRecs = allLeadRecs.filter((r) => !r.isVerified && !r.isExpired);

    if (verifiedLeadRecs.length === 0) {
      const hasExpired = expiredLeadRecs.length > 0;
      const hasUnverified = unverifiedLeadRecs.length > 0;
      const reasonCode: CannotCheckReasonCode = hasExpired
        ? 'CERTIFICATE_EXPIRED'
        : hasUnverified
          ? 'EVIDENCE_UNVERIFIED'
          : 'REQUIRED_FIELD_MISSING';
      const altMetricNote =
        cfg.metricKey === 'WORKING_CAPITAL' && lead.solvency?.isVerified
          ? ` General bank solvency (₹${lead.solvency.amountCr} Cr) is on file, but solvency and working capital are different financial metrics and cannot be substituted.`
          : '';
      return {
        ...baseItem,
        status: 'CANNOT_CHECK',
        cannotCheckReasonCode: reasonCode,
        shortfall: calculateDeterministicShortfall({
          metricKey: cfg.metricKey,
          evidenceMetricKey:
            cfg.metricKey === 'WORKING_CAPITAL' && lead.solvency?.isVerified ? 'SOLVENCY' : cfg.metricKey,
          requiredValue: reqCr,
          requiredUnit: 'Cr',
          verifiedValue: null,
          verifiedUnit: 'Cr',
          isVerified: false,
          isExpired: hasExpired,
        }),
        retrievalLedger: retrieval.ledger,
        requirementSummary: reqCr ? `${cfg.metricLabel} >= ₹${reqCr} Cr` : rule.title,
        companyEvidenceSummary: hasExpired
          ? `${cfg.metricLabel} certificate is EXPIRED.`
          : hasUnverified
            ? `${cfg.metricLabel} record(s) found but UNVERIFIED.`
            : `No verified ${cfg.metricLabel} record in company knowledge bundle.`,
        reasoning:
          buildCannotCheckExplanation({
            reasonCode,
            requirementLabel: reqCr ? `${cfg.metricLabel} >= ₹${reqCr} Cr` : rule.title,
            searchedCategories: ['FINANCIAL'],
            foundSummary: hasExpired
              ? `${expiredLeadRecs.length} expired ${cfg.metricLabel} record(s)`
              : hasUnverified
                ? `${unverifiedLeadRecs.length} unverified ${cfg.metricLabel} record(s)`
                : `0 verified ${cfg.metricLabel} records`,
            missingOrBlocker: `Verified audited ${cfg.metricLabel} data is unavailable.${altMetricNote}`,
            requiredNextEvidence: `Audited financial statements / CA certificate establishing ${cfg.metricLabel}${rule.targetFinancialYear ? ` for ${rule.targetFinancialYear}` : ''}.`,
          }),
        companyEvidenceRefs: allLeadRecs.map((r) => toCompanyEvidenceRef(r, r.amountCr)),
      };
    }

    // Specific target FY lookup
    if (rule.targetFinancialYear) {
      const fyRec = verifiedLeadRecs.find((r) => r.financialYear === rule.targetFinancialYear);
      if (!fyRec) {
        return {
          ...baseItem,
          status: 'CANNOT_CHECK',
          cannotCheckReasonCode: 'REQUIRED_FIELD_MISSING',
          shortfall: calculateDeterministicShortfall({
            metricKey: cfg.metricKey,
            evidenceMetricKey: cfg.metricKey,
            requiredValue: reqCr,
            requiredUnit: 'Cr',
            verifiedValue: null,
            verifiedUnit: 'Cr',
            isVerified: false,
            applicableFinancialYear: rule.targetFinancialYear,
          }),
          retrievalLedger: retrieval.ledger,
          requirementSummary: reqCr
            ? `${cfg.metricLabel} >= ₹${reqCr} Cr (${rule.targetFinancialYear})`
            : `${cfg.metricLabel} (${rule.targetFinancialYear})`,
          companyEvidenceSummary: `Verified ${cfg.metricLabel} for ${rule.targetFinancialYear} is missing (available: ${verifiedLeadRecs.map((r) => r.financialYear).join(', ')}).`,
          reasoning: buildCannotCheckExplanation({
            reasonCode: 'REQUIRED_FIELD_MISSING',
            requirementLabel: `${cfg.metricLabel}${reqCr ? ` >= ₹${reqCr} Cr` : ''} for ${rule.targetFinancialYear}`,
            searchedCategories: ['FINANCIAL'],
            foundSummary: `${verifiedLeadRecs.length} verified FY record(s): ${verifiedLeadRecs.map((r) => r.financialYear).join(', ')}`,
            missingOrBlocker: `Required financial year ${rule.targetFinancialYear} is absent; another year cannot be arbitrarily substituted.`,
            requiredNextEvidence: `CA certificate / audited statement for ${rule.targetFinancialYear}.`,
          }),
          companyEvidenceRefs: verifiedLeadRecs.map((r) => toCompanyEvidenceRef(r, r.amountCr)),
        };
      }

      const val = fyRec.amountCr as number;
      if (reqCr !== null) {
        const sf = calculateDeterministicShortfall({
          metricKey: cfg.metricKey,
          evidenceMetricKey: cfg.metricKey,
          requiredValue: reqCr,
          requiredUnit: 'Cr',
          verifiedValue: val,
          verifiedUnit: 'Cr',
          isVerified: true,
          applicableFinancialYear: fyRec.financialYear,
          sourceProvenance: [`${fyRec.sourceDocument} (${fyRec.sourcePageOrRef})`],
        });
        const passed = val >= reqCr;
        return {
          ...baseItem,
          status: passed ? 'PASS' : 'FAIL',
          shortfall: sf,
          retrievalLedger: retrieval.ledger,
          requirementSummary: `${cfg.metricLabel} >= ₹${reqCr} Cr (${fyRec.financialYear})`,
          companyEvidenceSummary: `${fyRec.label}: ₹${val} Cr (${fyRec.sourceDocument})`,
          reasoning: passed
            ? `Verified ${cfg.metricLabel} ₹${val} Cr (${fyRec.financialYear}) satisfies >= ₹${reqCr} Cr (excess ₹${sf.excessAmount} Cr).`
            : `Verified ${cfg.metricLabel} ₹${val} Cr (${fyRec.financialYear}) is below required ₹${reqCr} Cr (shortfall ₹${sf.shortfallAmount} Cr).`,
          companyEvidenceRefs: [toCompanyEvidenceRef(fyRec, val)],
        };
      }
      const passed = val > 0;
      return {
        ...baseItem,
        status: passed ? 'PASS' : 'FAIL',
        retrievalLedger: retrieval.ledger,
        requirementSummary: `Positive ${cfg.metricLabel} (${fyRec.financialYear})`,
        companyEvidenceSummary: `${fyRec.label}: ₹${val} Cr (${fyRec.sourceDocument})`,
        reasoning: passed
          ? `Verified ${cfg.metricLabel} ₹${val} Cr (${fyRec.financialYear}) is positive.`
          : `Verified ${cfg.metricLabel} ₹${val} Cr (${fyRec.financialYear}) is non-positive.`,
        companyEvidenceRefs: [toCompanyEvidenceRef(fyRec, val)],
      };
    }

    // Multi-year window check (e.g., "profit-making in at least 3 of last 5 FYs" or "last 3 consecutive FYs")
    if (reqYears > 1 || windowYears !== null) {
      const winSize = windowYears ?? reqYears;
      const winRecs = verifiedLeadRecs.slice(-winSize);
      if (winRecs.length < reqYears) {
        return {
          ...baseItem,
          status: 'CANNOT_CHECK',
          cannotCheckReasonCode: 'REQUIRED_FIELD_MISSING',
          retrievalLedger: retrieval.ledger,
          requirementSummary: rule.title,
          companyEvidenceSummary: `Only ${winRecs.length} of ${reqYears} required verified ${cfg.metricLabel} FY record(s) available.`,
          reasoning: buildCannotCheckExplanation({
            reasonCode: 'REQUIRED_FIELD_MISSING',
            requirementLabel: `${cfg.metricLabel} across ${reqYears} financial years`,
            searchedCategories: ['FINANCIAL'],
            foundSummary: winRecs.map((r) => `${r.financialYear}: ₹${r.amountCr} Cr`).join(' | '),
            missingOrBlocker: `Only ${winRecs.length} verified financial year(s) available; ${reqYears} required.`,
            requiredNextEvidence: `Audited ${cfg.metricLabel} statements covering all ${reqYears} required financial years.`,
          }),
          companyEvidenceRefs: winRecs.map((r) => toCompanyEvidenceRef(r, r.amountCr)),
        };
      }

      if (requireConsec) {
        let consecutive = true;
        for (let i = 1; i < winRecs.length; i++) {
          const prevY = parseFyYear(winRecs[i - 1].financialYear);
          const curY = parseFyYear(winRecs[i].financialYear);
          if (prevY > 0 && curY > 0 && curY - prevY !== 1) {
            consecutive = false;
            break;
          }
        }
        if (!consecutive) {
          return {
            ...baseItem,
            status: 'CANNOT_CHECK',
            cannotCheckReasonCode: 'REQUIRED_FIELD_MISSING',
            retrievalLedger: retrieval.ledger,
            requirementSummary: rule.title,
            companyEvidenceSummary: `Available ${cfg.metricLabel} FYs (${winRecs.map((r) => r.financialYear).join(', ')}) are not consecutive.`,
            reasoning: buildCannotCheckExplanation({
              reasonCode: 'REQUIRED_FIELD_MISSING',
              requirementLabel: `${cfg.metricLabel} for ${reqYears} consecutive financial years`,
              searchedCategories: ['FINANCIAL'],
              foundSummary: winRecs.map((r) => `${r.financialYear}: ₹${r.amountCr} Cr`).join(' | '),
              missingOrBlocker: 'Gap detected in consecutive financial-year records.',
              requiredNextEvidence: `Missing intervening audited ${cfg.metricLabel} financial year record.`,
            }),
            companyEvidenceRefs: winRecs.map((r) => toCompanyEvidenceRef(r, r.amountCr)),
          };
        }
      }

      const qualifyingRecs = winRecs.filter((r) =>
        reqCr !== null ? (r.amountCr as number) >= reqCr : (r.amountCr as number) > 0
      );
      const passed = qualifyingRecs.length >= reqYears;
      const summaryLine = winRecs.map((r) => `${r.financialYear}: ₹${r.amountCr} Cr`).join(' | ');
      return {
        ...baseItem,
        status: passed ? 'PASS' : 'FAIL',
        retrievalLedger: retrieval.ledger,
        requirementSummary: `${cfg.metricLabel} ${reqCr !== null ? `>= ₹${reqCr} Cr` : '> ₹0'} in ${reqYears}${windowYears ? ` of last ${windowYears}` : requireConsec ? ' consecutive' : ''} FYs`,
        companyEvidenceSummary: `${lead.companyName} (${qualifyingRecs.length}/${winRecs.length} FYs qualifying): ${summaryLine}`,
        reasoning: passed
          ? `Verified ${cfg.metricLabel} satisfies ${reqYears}${windowYears ? ` of last ${windowYears}` : ''} FY requirement (${qualifyingRecs.length} qualifying FYs: ${summaryLine}).`
          : `Verified ${cfg.metricLabel} fails ${reqYears}${windowYears ? ` of last ${windowYears}` : ''} FY requirement (only ${qualifyingRecs.length} qualifying FYs: ${summaryLine}).`,
        companyEvidenceRefs: winRecs.map((r) => toCompanyEvidenceRef(r, r.amountCr)),
      };
    }

    // Single latest verified FY evaluation (with optional JV pooling when permitted)
    const latestLead = verifiedLeadRecs[verifiedLeadRecs.length - 1];
    let effectiveVal = latestLead.amountCr as number;
    const refs: GenericCompanyEvidenceRef[] = [toCompanyEvidenceRef(latestLead, effectiveVal)];

    const partnerVerifiedRecs = (cfg.partnerRecords || [])
      .filter((r) => r.isVerified && !r.isExpired && typeof r.amountCr === 'number' && Number.isFinite(r.amountCr))
      .sort((a, b) => parseFyYear(a.financialYear) - parseFyYear(b.financialYear));
    const latestPartner = partnerVerifiedRecs.length > 0 ? partnerVerifiedRecs[partnerVerifiedRecs.length - 1] : null;

    if (isProportionateJv && reqCr !== null) {
      const leadReqCr = Number((reqCr * (stakes.leadRatio as number)).toFixed(2));
      const partnerReqCr = Number((reqCr * (stakes.partnerRatio as number)).toFixed(2));
      const leadPass = effectiveVal >= leadReqCr;
      if (partnerMissingInCombined || !partner || !latestPartner) {
        return {
          ...baseItem,
          status: !leadPass ? 'FAIL' : 'CANNOT_CHECK',
          cannotCheckReasonCode: !leadPass ? null : 'REQUIRED_FIELD_MISSING',
          shortfall: !leadPass
            ? calculateDeterministicShortfall({
                metricKey: cfg.metricKey,
                evidenceMetricKey: cfg.metricKey,
                requiredValue: leadReqCr,
                requiredUnit: 'Cr',
                verifiedValue: effectiveVal,
                verifiedUnit: 'Cr',
                isVerified: true,
                applicableFinancialYear: latestLead.financialYear,
                sourceProvenance: [latestLead.sourceDocument],
              })
            : null,
          retrievalLedger: retrieval.ledger,
          requirementSummary: `${cfg.metricLabel} >= ₹${reqCr} Cr (JV: Lead ${stakes.leadPct}% >= ₹${leadReqCr} Cr; Partner ${stakes.partnerPct}% >= ₹${partnerReqCr} Cr)`,
          companyEvidenceSummary: `Lead (${lead.companyName}): ₹${effectiveVal} Cr | Partner: missing verified ${cfg.metricLabel}`,
          reasoning: !leadPass
            ? `Lead ${cfg.metricLabel} ₹${effectiveVal} Cr fails proportionate minimum ₹${leadReqCr} Cr (${stakes.leadPct}%).`
            : `Lead ${cfg.metricLabel} ₹${effectiveVal} Cr meets proportionate minimum ₹${leadReqCr} Cr, but partner verified ${cfg.metricLabel} is missing.`,
          companyEvidenceRefs: refs,
        };
      }
      const pVal = latestPartner.amountCr as number;
      refs.push(toCompanyEvidenceRef(latestPartner, pVal));
      const bothPass = leadPass && pVal >= partnerReqCr;
      return {
        ...baseItem,
        status: bothPass ? 'PASS' : 'FAIL',
        retrievalLedger: retrieval.ledger,
        requirementSummary: `${cfg.metricLabel} >= ₹${reqCr} Cr (JV: Lead ${stakes.leadPct}% >= ₹${leadReqCr} Cr; Partner ${stakes.partnerPct}% >= ₹${partnerReqCr} Cr)`,
        companyEvidenceSummary: `Lead (${stakes.leadPct}%): ₹${effectiveVal} Cr | Partner (${stakes.partnerPct}%): ₹${pVal} Cr`,
        reasoning: bothPass
          ? `Proportionate JV ${cfg.metricLabel} PASSED: Lead ₹${effectiveVal} Cr >= ₹${leadReqCr} Cr AND Partner ₹${pVal} Cr >= ₹${partnerReqCr} Cr.`
          : `Proportionate JV ${cfg.metricLabel} FAILED: Lead ₹${effectiveVal} Cr (req ₹${leadReqCr} Cr), Partner ₹${pVal} Cr (req ₹${partnerReqCr} Cr).`,
        companyEvidenceRefs: refs,
      };
    }

    if (isPlatformJvCombined && latestPartner) {
      const pVal = latestPartner.amountCr as number;
      effectiveVal = Number((effectiveVal + pVal).toFixed(2));
      refs.push(toCompanyEvidenceRef(latestPartner, pVal));
    }

    if (reqCr !== null) {
      const sf = calculateDeterministicShortfall({
        metricKey: cfg.metricKey,
        evidenceMetricKey: cfg.metricKey,
        requiredValue: reqCr,
        requiredUnit: 'Cr',
        verifiedValue: effectiveVal,
        verifiedUnit: 'Cr',
        isVerified: true,
        applicableFinancialYear: latestLead.financialYear,
        sourceProvenance: refs.map((r) => `${r.sourceDocument} (${r.sourcePageOrRef})`),
      });
      const passed = effectiveVal >= reqCr;
      return {
        ...baseItem,
        status: passed ? 'PASS' : 'FAIL',
        shortfall: sf,
        retrievalLedger: retrieval.ledger,
        requirementSummary: `${cfg.metricLabel} >= ₹${reqCr} Cr`,
        companyEvidenceSummary: `${latestLead.label}: ₹${effectiveVal} Cr (${latestLead.sourceDocument})`,
        reasoning: passed
          ? `Verified ${cfg.metricLabel} ₹${effectiveVal} Cr (${latestLead.financialYear}) satisfies >= ₹${reqCr} Cr (excess ₹${sf.excessAmount} Cr).`
          : `Verified ${cfg.metricLabel} ₹${effectiveVal} Cr (${latestLead.financialYear}) is below required ₹${reqCr} Cr (shortfall ₹${sf.shortfallAmount} Cr).`,
        companyEvidenceRefs: refs,
      };
    }

    if (cfg.requireMonetaryThreshold) {
      return {
        ...baseItem,
        status: 'CANNOT_CHECK',
        cannotCheckReasonCode: 'TENDER_REQUIREMENT_AMBIGUOUS',
        retrievalLedger: retrieval.ledger,
        requirementSummary: rule.title,
        companyEvidenceSummary: `${latestLead.label}: ₹${effectiveVal} Cr`,
        reasoning: `Cannot determine: Missing or non-positive ${cfg.metricLabel} threshold in extracted tender clause.`,
        companyEvidenceRefs: refs,
      };
    }

    const passed = effectiveVal > 0;
    return {
      ...baseItem,
      status: passed ? 'PASS' : 'FAIL',
      retrievalLedger: retrieval.ledger,
      requirementSummary: `Positive ${cfg.metricLabel}`,
      companyEvidenceSummary: `${latestLead.label}: ₹${effectiveVal} Cr (${latestLead.sourceDocument})`,
      reasoning: passed
        ? `Verified ${cfg.metricLabel} ₹${effectiveVal} Cr (${latestLead.financialYear}) is positive.`
        : `Verified ${cfg.metricLabel} ₹${effectiveVal} Cr (${latestLead.financialYear}) is non-positive.`,
      companyEvidenceRefs: refs,
    };
  };

  if (rule.ruleKind === 'NET_WORKING_CAPITAL') {
    return evaluateStructuredFinancialMetric({
      metricKey: 'WORKING_CAPITAL',
      metricLabel: 'Net Working Capital',
      records: lead.financials.workingCapitalRecords || [],
      partnerRecords: partner?.financials.workingCapitalRecords || [],
      requireMonetaryThreshold: true,
    });
  }

  if (rule.ruleKind === 'PROFIT_AFTER_TAX') {
    return evaluateStructuredFinancialMetric({
      metricKey: 'PROFIT_AFTER_TAX',
      metricLabel: 'Profit After Tax (PAT)',
      records: lead.financials.profitAfterTaxRecords || [],
      partnerRecords: partner?.financials.profitAfterTaxRecords || [],
      requireMonetaryThreshold: false,
    });
  }

  if (rule.ruleKind === 'PROFIT_BEFORE_TAX') {
    return evaluateStructuredFinancialMetric({
      metricKey: 'PROFIT_BEFORE_TAX',
      metricLabel: 'Profit Before Tax (PBT)',
      records: lead.financials.profitBeforeTaxRecords || [],
      partnerRecords: partner?.financials.profitBeforeTaxRecords || [],
      requireMonetaryThreshold: false,
    });
  }

  if (rule.ruleKind === 'CONSTRUCTION_TURNOVER') {
    return evaluateStructuredFinancialMetric({
      metricKey: 'CONSTRUCTION_TURNOVER',
      metricLabel: 'Construction Turnover',
      records: lead.financials.constructionTurnovers || [],
      partnerRecords: partner?.financials.constructionTurnovers || [],
      requireMonetaryThreshold: true,
    });
  }

  // D4.4.51: Never substitute annual turnover for Net Cash Accrual
  if (rule.ruleKind === 'NET_CASH_ACCRUAL') {
    const metricLabel = 'Net Cash Accrual';
    const propNote =
      isProportionateJv && rule.requiredAmountCr !== null && rule.requiredAmountCr > 0
        ? ` (JV proportionate minimums: Lead ${stakes.leadPct}% >= ₹${Number((rule.requiredAmountCr * (stakes.leadRatio as number)).toFixed(2))} Cr; Partner ${stakes.partnerPct}% >= ₹${Number((rule.requiredAmountCr * (stakes.partnerRatio as number)).toFixed(2))} Cr)`
        : '';
    const reqDisplay =
      rule.requiredAmountCr !== null && rule.requiredAmountCr > 0
        ? `${metricLabel} >= ₹${rule.requiredAmountCr} Cr${propNote}`
        : rule.title;
    return {
      ...baseItem,
      status: 'CANNOT_CHECK',
      cannotCheckReasonCode: 'REQUIRED_FIELD_MISSING',
      requirementSummary: reqDisplay,
      companyEvidenceSummary: `No verified ${metricLabel} record in company knowledge bundle.`,
      reasoning: `Cannot determine: Verified ${metricLabel} data is not available in company records${propNote}; annual turnover must not be used as a substitute.`,
      companyEvidenceRefs: [],
    };
  }

  if (rule.ruleKind === 'UNCLASSIFIED_FINANCIAL') {
    const isProfitability = /\b(?:profit[- ]making|net\s+profit|positive\s+profit|profit\s+after\s+tax|\bpat\b)\b/i.test(
      `${rule.title} ${rule.verbatimQuote}`
    );
    return {
      ...baseItem,
      status: 'CANNOT_CHECK',
      requirementSummary: rule.title,
      companyEvidenceSummary: isProfitability
        ? 'Audited Profit After Tax (PAT) / profit-making years certificate not stored in company knowledgebase.'
        : 'Unclassified financial requirement; no matching deterministic financial rule.',
      reasoning: isProfitability
        ? 'Cannot determine: Audited year-wise Profit After Tax (PAT) / CA profitability certificate is required to verify net profit-making years.'
        : 'Cannot determine: Unrecognized financial clause is not defaulted to annual turnover.',
      companyEvidenceRefs: [],
    };
  }

  // D4.4.51: Never coerce a missing/null numeric threshold into ₹0 and auto-PASS
  const requiresPositiveThreshold =
    rule.ruleKind === 'ANNUAL_TURNOVER_N_OF_M' ||
    rule.ruleKind === 'THREE_YEAR_AVG_TURNOVER' ||
    rule.ruleKind === 'PEAK_TURNOVER' ||
    rule.ruleKind === 'NET_WORTH' ||
    rule.ruleKind === 'SOLVENCY' ||
    rule.ruleKind === 'CREDIT_FACILITY';

  if (
    requiresPositiveThreshold &&
    (rule.requiredAmountCr === null ||
      rule.requiredAmountCr === undefined ||
      !Number.isFinite(rule.requiredAmountCr) ||
      rule.requiredAmountCr <= 0)
  ) {
    return {
      ...baseItem,
      status: 'CANNOT_CHECK',
      requirementSummary: rule.title,
      companyEvidenceSummary: 'Numeric threshold not specified in extracted tender clause.',
      reasoning: 'Cannot determine: Missing or non-positive financial threshold is never converted to ₹0 for automatic PASS.',
      companyEvidenceRefs: [],
    };
  }

  if (rule.ruleKind === 'ANNUAL_TURNOVER_N_OF_M') {
    const reqCr = rule.requiredAmountCr as number;
    const reqYears = rule.requiredYearsCount ?? 1;
    const mults = rule.escalationMultipliers || {};

    // D4.4.61 (Clause 3.8(g) & Clause 34(j)): Per-member proportionate threshold check
    if (isProportionateJv) {
      const leadReqCr = Number((reqCr * (stakes.leadRatio as number)).toFixed(2));
      const partnerReqCr = Number((reqCr * (stakes.partnerRatio as number)).toFixed(2));
      const leadFys = getEffectiveTurnoverByFy(lead, null, jvPolicy);
      const leadWindow = rule.windowYearsCount ? leadFys.slice(-rule.windowYearsCount) : leadFys;
      const leadEval = leadWindow.map((item) => {
        const mult = mults[item.fy] ?? 1.0;
        const escalated = Number((item.amountCr * mult).toFixed(2));
        return { ...item, multiplier: mult, escalatedCr: escalated, meets: escalated >= leadReqCr };
      });
      const leadQual = leadEval.filter((y) => y.meets);
      const leadPass = leadWindow.length > 0 && leadQual.length >= reqYears;
      const leadRefs: GenericCompanyEvidenceRef[] = leadEval.map((y) => ({
        ...y.sourceRef,
        valueUsed: y.multiplier !== 1 ? `${y.amountCr} Cr × ${y.multiplier} = ${y.escalatedCr} Cr` : y.amountCr,
      }));

      if (partnerMissingInCombined || !partner) {
        if (leadWindow.length > 0 && !leadPass) {
          return {
            ...baseItem,
            status: 'FAIL',
            requirementSummary: `Min ₹${reqCr} Cr in ${reqYears} FY(s) (JV: Lead ${stakes.leadPct}% >= ₹${leadReqCr} Cr; Partner ${stakes.partnerPct}% >= ₹${partnerReqCr} Cr)`,
            companyEvidenceSummary: `Lead (${lead.companyName}): ${leadQual.length}/${reqYears} FYs meet >= ₹${leadReqCr} Cr; Partner: missing verified records`,
            reasoning: `Lead fails its proportionate minimum (${stakes.leadPct}% = ₹${leadReqCr} Cr; only ${leadQual.length}/${reqYears} FYs qualify). Partner financial records are also missing.`,
            companyEvidenceRefs: leadRefs,
          };
        }
        return {
          ...baseItem,
          status: 'CANNOT_CHECK',
          requirementSummary: `Min ₹${reqCr} Cr in ${reqYears} FY(s) (JV: Lead ${stakes.leadPct}% >= ₹${leadReqCr} Cr; Partner ${stakes.partnerPct}% >= ₹${partnerReqCr} Cr)`,
          companyEvidenceSummary: `Lead (${lead.companyName}): ${leadPass ? 'PASS' : 'UNVERIFIED'} (${leadQual.length}/${reqYears} FYs >= ₹${leadReqCr} Cr); Partner: missing verified annual turnover records`,
          reasoning: `Cannot determine JV turnover: Lead satisfies proportionate minimum ₹${leadReqCr} Cr (${stakes.leadPct}%), but selected JV partner has no verified annual turnover records to verify its ₹${partnerReqCr} Cr (${stakes.partnerPct}%) minimum.`,
          companyEvidenceRefs: leadRefs,
        };
      }

      const partnerFys = getEffectiveTurnoverByFy(partner, null, jvPolicy);
      const partnerWindow = rule.windowYearsCount ? partnerFys.slice(-rule.windowYearsCount) : partnerFys;
      const partnerEval = partnerWindow.map((item) => {
        const mult = mults[item.fy] ?? 1.0;
        const escalated = Number((item.amountCr * mult).toFixed(2));
        return { ...item, multiplier: mult, escalatedCr: escalated, meets: escalated >= partnerReqCr };
      });
      const partnerQual = partnerEval.filter((y) => y.meets);
      const partnerPass = partnerWindow.length > 0 && partnerQual.length >= reqYears;
      const partnerRefs: GenericCompanyEvidenceRef[] = partnerEval.map((y) => ({
        ...y.sourceRef,
        valueUsed: y.multiplier !== 1 ? `${y.amountCr} Cr × ${y.multiplier} = ${y.escalatedCr} Cr` : y.amountCr,
      }));
      const allRefs = [...leadRefs, ...partnerRefs];

      if (leadWindow.length === 0 || partnerWindow.length === 0) {
        const definitiveFail = (leadWindow.length > 0 && !leadPass) || (partnerWindow.length > 0 && !partnerPass);
        return {
          ...baseItem,
          status: definitiveFail ? 'FAIL' : 'CANNOT_CHECK',
          requirementSummary: `Min ₹${reqCr} Cr in ${reqYears} FY(s) (JV: Lead ${stakes.leadPct}% >= ₹${leadReqCr} Cr; Partner ${stakes.partnerPct}% >= ₹${partnerReqCr} Cr)`,
          companyEvidenceSummary: `Lead: ${leadWindow.length > 0 ? `${leadQual.length}/${reqYears} FYs` : 'missing'}; Partner: ${partnerWindow.length > 0 ? `${partnerQual.length}/${reqYears} FYs` : 'missing'}`,
          reasoning: definitiveFail
            ? 'One JV member fails its proportionate turnover minimum; JV financial criterion fails.'
            : 'Missing verified annual turnover records for one or both JV members.',
          companyEvidenceRefs: allRefs,
        };
      }

      const bothPass = leadPass && partnerPass;
      return {
        ...baseItem,
        status: bothPass ? 'PASS' : 'FAIL',
        requirementSummary: `Min ₹${reqCr} Cr in ${reqYears} FY(s) (JV: Lead ${stakes.leadPct}% >= ₹${leadReqCr} Cr; Partner ${stakes.partnerPct}% >= ₹${partnerReqCr} Cr)`,
        companyEvidenceSummary: `Lead (${lead.companyName}, ${stakes.leadPct}%): ${leadQual.length}/${reqYears} FYs >= ₹${leadReqCr} Cr | Partner (${partner.companyName}, ${stakes.partnerPct}%): ${partnerQual.length}/${reqYears} FYs >= ₹${partnerReqCr} Cr`,
        reasoning: bothPass
          ? `Platform JV proportionate financial check PASSED: Lead (${leadQual.length}/${reqYears} FYs >= ₹${leadReqCr} Cr) and Partner (${partnerQual.length}/${reqYears} FYs >= ₹${partnerReqCr} Cr) both independently meet their configured proportionate minimums.`
          : `Platform JV proportionate financial check FAILED: ${!leadPass ? `Lead (${leadQual.length}/${reqYears} FYs < ₹${leadReqCr} Cr)` : ''}${!leadPass && !partnerPass ? '; ' : ''}${!partnerPass ? `Partner (${partnerQual.length}/${reqYears} FYs < ₹${partnerReqCr} Cr)` : ''}.`,
        companyEvidenceRefs: allRefs,
      };
    }

    // Existing platform JV methodology (route.ts): N-of-M annual turnover satisfied if either member meets N qualifying FYs
    if (isPlatformJvCombined) {
      const leadFys = getEffectiveTurnoverByFy(lead, null, jvPolicy);
      const leadWindow = rule.windowYearsCount ? leadFys.slice(-rule.windowYearsCount) : leadFys;
      const leadEval = leadWindow.map((item) => {
        const mult = mults[item.fy] ?? 1.0;
        const escalated = Number((item.amountCr * mult).toFixed(2));
        return { ...item, multiplier: mult, escalatedCr: escalated, meets: escalated >= reqCr };
      });
      const leadQual = leadEval.filter((y) => y.meets);
      const leadPass = leadWindow.length > 0 && leadQual.length >= reqYears;
      const leadRefs = leadEval.map((y) => ({
        ...y.sourceRef,
        valueUsed: y.multiplier !== 1 ? `${y.amountCr} Cr × ${y.multiplier} = ${y.escalatedCr} Cr` : y.amountCr,
      }));

      if (leadPass) {
        return {
          ...baseItem,
          status: 'PASS',
          requirementSummary: `Min ₹${reqCr} Cr in ${reqYears} FY(s)`,
          companyEvidenceSummary: `Lead (${lead.companyName}): ${leadQual.length}/${reqYears} FYs >= ₹${reqCr} Cr`,
          reasoning: `Consortium satisfies N-of-M turnover under existing platform JV methodology (${lead.companyName} achieves ${leadQual.length}/${reqYears} qualifying FYs >= ₹${reqCr} Cr).`,
          companyEvidenceRefs: leadRefs,
        };
      }

      if (partnerMissingInCombined || !partner) {
        return {
          ...baseItem,
          status: 'CANNOT_CHECK',
          requirementSummary: `Min ₹${reqCr} Cr in ${reqYears} FY(s)`,
          companyEvidenceSummary: `Lead (${lead.companyName}): ${leadQual.length}/${reqYears} FYs >= ₹${reqCr} Cr | Partner: missing verified records`,
          reasoning: 'Cannot determine consortium N-of-M turnover: Lead alone does not meet threshold and partner annual turnover records are missing/unverified.',
          companyEvidenceRefs: leadRefs,
        };
      }

      const partnerFys = getEffectiveTurnoverByFy(partner, null, jvPolicy);
      const partnerWindow = rule.windowYearsCount ? partnerFys.slice(-rule.windowYearsCount) : partnerFys;
      const partnerEval = partnerWindow.map((item) => {
        const mult = mults[item.fy] ?? 1.0;
        const escalated = Number((item.amountCr * mult).toFixed(2));
        return { ...item, multiplier: mult, escalatedCr: escalated, meets: escalated >= reqCr };
      });
      const partnerQual = partnerEval.filter((y) => y.meets);
      const partnerPass = partnerWindow.length > 0 && partnerQual.length >= reqYears;
      const partnerRefs = partnerEval.map((y) => ({
        ...y.sourceRef,
        valueUsed: y.multiplier !== 1 ? `${y.amountCr} Cr × ${y.multiplier} = ${y.escalatedCr} Cr` : y.amountCr,
      }));

      if (partnerPass) {
        return {
          ...baseItem,
          status: 'PASS',
          requirementSummary: `Min ₹${reqCr} Cr in ${reqYears} FY(s)`,
          companyEvidenceSummary: `Lead (${lead.companyName}): ${leadQual.length}/${reqYears} FYs | Partner (${partner.companyName}): ${partnerQual.length}/${reqYears} FYs >= ₹${reqCr} Cr`,
          reasoning: `Consortium satisfies N-of-M turnover under existing platform JV methodology (${partner.companyName} achieves ${partnerQual.length}/${reqYears} qualifying FYs >= ₹${reqCr} Cr).`,
          companyEvidenceRefs: [...leadRefs, ...partnerRefs],
        };
      }

      if (leadWindow.length === 0 || partnerWindow.length === 0) {
        return {
          ...baseItem,
          status: 'CANNOT_CHECK',
          requirementSummary: `Min ₹${reqCr} Cr in ${reqYears} FY(s)`,
          companyEvidenceSummary: `Lead: ${leadWindow.length > 0 ? `${leadQual.length}/${reqYears} FYs` : 'missing'} | Partner: ${partnerWindow.length > 0 ? `${partnerQual.length}/${reqYears} FYs` : 'missing'}`,
          reasoning: 'Missing verified annual turnover records for one or both JV members.',
          companyEvidenceRefs: [...leadRefs, ...partnerRefs],
        };
      }

      return {
        ...baseItem,
        status: 'FAIL',
        requirementSummary: `Min ₹${reqCr} Cr in ${reqYears} FY(s)`,
        companyEvidenceSummary: `Lead (${lead.companyName}): ${leadQual.length}/${reqYears} FYs | Partner (${partner.companyName}): ${partnerQual.length}/${reqYears} FYs (req >= ₹${reqCr} Cr)`,
        reasoning: `Neither JV member independently meets ${reqYears} qualifying FY(s) >= ₹${reqCr} Cr under existing platform JV methodology.`,
        companyEvidenceRefs: [...leadRefs, ...partnerRefs],
      };
    }

    const fyList = getEffectiveTurnoverByFy(lead, partner, jvPolicy);
    const windowYears = rule.windowYearsCount ? fyList.slice(-rule.windowYearsCount) : fyList;

    const evaluatedYears = windowYears.map((item) => {
      const mult = mults[item.fy] ?? 1.0;
      const escalated = Number((item.amountCr * mult).toFixed(2));
      return {
        ...item,
        multiplier: mult,
        escalatedCr: escalated,
        meets: escalated >= reqCr,
      };
    });

    const qualifying = evaluatedYears.filter((y) => y.meets);
    const refs = evaluatedYears.map((y) => ({
      ...y.sourceRef,
      valueUsed: y.multiplier !== 1 ? `${y.amountCr} Cr × ${y.multiplier} = ${y.escalatedCr} Cr` : y.amountCr,
    }));

    if (windowYears.length === 0) {
      return {
        ...baseItem,
        status: 'CANNOT_CHECK',
        requirementSummary: `Min ₹${reqCr} Cr in ${reqYears} FY(s)`,
        companyEvidenceSummary: 'No verified annual turnover records available.',
        reasoning: 'Missing verified annual turnover records in company knowledge bundle.',
        companyEvidenceRefs: [],
      };
    }

    const passed = qualifying.length >= reqYears;
    return {
      ...baseItem,
      status: passed ? 'PASS' : 'FAIL',
      requirementSummary: `Min ₹${reqCr} Cr in ${reqYears} of ${rule.windowYearsCount ?? windowYears.length} FYs`,
      companyEvidenceSummary: evaluatedYears
        .map((y) => `${y.fy}: ₹${y.escalatedCr} Cr${y.multiplier !== 1 ? ` (${y.multiplier}x)` : ''}`)
        .join('; '),
      reasoning: passed
        ? `${qualifying.length}/${reqYears} required FYs meet >= ₹${reqCr} Cr (${qualifying.map((q) => q.fy).join(', ')}).`
        : `Only ${qualifying.length}/${reqYears} required FYs meet >= ₹${reqCr} Cr.`,
      companyEvidenceRefs: refs,
    };
  }

  if (rule.ruleKind === 'THREE_YEAR_AVG_TURNOVER') {
    const reqCr = rule.requiredAmountCr as number;
    const lRec = lead.financials.threeYearAverageTurnover;

    if (isProportionateJv) {
      const leadReqCr = Number((reqCr * (stakes.leadRatio as number)).toFixed(2));
      const partnerReqCr = Number((reqCr * (stakes.partnerRatio as number)).toFixed(2));
      const leadVerified = lRec.isVerified && typeof lRec.amountCr === 'number';
      const leadVal = leadVerified ? (lRec.amountCr as number) : null;
      const leadPass = leadVal !== null && leadVal >= leadReqCr;
      const refs: GenericCompanyEvidenceRef[] = leadVerified
        ? [{
            recordId: lRec.recordId,
            label: lRec.label,
            sourceDocument: lRec.sourceDocument,
            sourcePageOrRef: lRec.sourcePageOrRef,
            verificationStatus: lRec.verificationStatus,
            valueUsed: leadVal,
          }]
        : [];

      if (partnerMissingInCombined || !partner) {
        if (leadVerified && !leadPass) {
          return {
            ...baseItem,
            status: 'FAIL',
            requirementSummary: `3-Year Avg Turnover >= ₹${reqCr} Cr (JV: Lead ${stakes.leadPct}% >= ₹${leadReqCr} Cr; Partner ${stakes.partnerPct}% >= ₹${partnerReqCr} Cr)`,
            companyEvidenceSummary: `Lead (${lead.companyName}): ₹${leadVal} Cr < ₹${leadReqCr} Cr; Partner: missing verified records`,
            reasoning: `Lead 3-year average turnover ₹${leadVal} Cr fails its proportionate minimum ₹${leadReqCr} Cr (${stakes.leadPct}%).`,
            companyEvidenceRefs: refs,
          };
        }
        return {
          ...baseItem,
          status: 'CANNOT_CHECK',
          requirementSummary: `3-Year Avg Turnover >= ₹${reqCr} Cr (JV: Lead ${stakes.leadPct}% >= ₹${leadReqCr} Cr; Partner ${stakes.partnerPct}% >= ₹${partnerReqCr} Cr)`,
          companyEvidenceSummary: `Lead (${lead.companyName}): ${leadVerified ? `₹${leadVal} Cr` : 'missing'} (min ₹${leadReqCr} Cr); Partner: missing verified records`,
          reasoning: `Cannot determine JV 3-year average turnover: Lead meets ₹${leadReqCr} Cr (${stakes.leadPct}%), but selected JV partner has no verified financial records to check its ₹${partnerReqCr} Cr (${stakes.partnerPct}%) minimum.`,
          companyEvidenceRefs: refs,
        };
      }

      const pRec = partner.financials.threeYearAverageTurnover;
      const partnerVerified = pRec.isVerified && typeof pRec.amountCr === 'number';
      const partnerVal = partnerVerified ? (pRec.amountCr as number) : null;
      const partnerPass = partnerVal !== null && partnerVal >= partnerReqCr;
      if (partnerVerified) {
        refs.push({
          recordId: pRec.recordId,
          label: pRec.label,
          sourceDocument: pRec.sourceDocument,
          sourcePageOrRef: pRec.sourcePageOrRef,
          verificationStatus: pRec.verificationStatus,
          valueUsed: partnerVal,
        });
      }

      if (!leadVerified || !partnerVerified) {
        const definitiveFail = (leadVerified && !leadPass) || (partnerVerified && !partnerPass);
        return {
          ...baseItem,
          status: definitiveFail ? 'FAIL' : 'CANNOT_CHECK',
          requirementSummary: `3-Year Avg Turnover >= ₹${reqCr} Cr (JV: Lead ${stakes.leadPct}% >= ₹${leadReqCr} Cr; Partner ${stakes.partnerPct}% >= ₹${partnerReqCr} Cr)`,
          companyEvidenceSummary: `Lead: ${leadVerified ? `₹${leadVal} Cr` : lRec.verificationStatus} | Partner: ${partnerVerified ? `₹${partnerVal} Cr` : pRec.verificationStatus}`,
          reasoning: definitiveFail
            ? 'One JV member fails its proportionate 3-year average turnover minimum.'
            : 'Cannot determine: Verified 3-year average turnover is missing for one or both JV members.',
          companyEvidenceRefs: refs,
        };
      }

      const bothPass = leadPass && partnerPass;
      return {
        ...baseItem,
        status: bothPass ? 'PASS' : 'FAIL',
        requirementSummary: `3-Year Avg Turnover >= ₹${reqCr} Cr (JV: Lead ${stakes.leadPct}% >= ₹${leadReqCr} Cr; Partner ${stakes.partnerPct}% >= ₹${partnerReqCr} Cr)`,
        companyEvidenceSummary: `Lead (${lead.companyName}, ${stakes.leadPct}%): ₹${leadVal} Cr (req >= ₹${leadReqCr} Cr) | Partner (${partner.companyName}, ${stakes.partnerPct}%): ₹${partnerVal} Cr (req >= ₹${partnerReqCr} Cr)`,
        reasoning: bothPass
          ? `Platform JV proportionate check PASSED: Lead ₹${leadVal} Cr >= ₹${leadReqCr} Cr (${stakes.leadPct}%) AND Partner ₹${partnerVal} Cr >= ₹${partnerReqCr} Cr (${stakes.partnerPct}%).`
          : `Platform JV proportionate check FAILED: ${!leadPass ? `Lead ₹${leadVal} Cr < ₹${leadReqCr} Cr (${stakes.leadPct}%)` : ''}${!leadPass && !partnerPass ? '; ' : ''}${!partnerPass ? `Partner ₹${partnerVal} Cr < ₹${partnerReqCr} Cr (${stakes.partnerPct}%)` : ''}.`,
        companyEvidenceRefs: refs,
      };
    }

    // Existing platform JV methodology (route.ts): Consortium Pooled Average Turnover (Lead + Partner)
    if (isPlatformJvCombined) {
      const leadVerified = lRec.isVerified && typeof lRec.amountCr === 'number' && Number.isFinite(lRec.amountCr);
      const leadVal = leadVerified ? (lRec.amountCr as number) : null;
      const pRec = partner?.financials.threeYearAverageTurnover ?? null;
      const partnerVerified = Boolean(pRec && pRec.isVerified && typeof pRec.amountCr === 'number' && Number.isFinite(pRec.amountCr));
      const partnerVal = partnerVerified ? (pRec!.amountCr as number) : null;
      const refs: GenericCompanyEvidenceRef[] = [];
      if (leadVerified) {
        refs.push({
          recordId: lRec.recordId,
          label: lRec.label,
          sourceDocument: lRec.sourceDocument,
          sourcePageOrRef: lRec.sourcePageOrRef,
          verificationStatus: lRec.verificationStatus,
          valueUsed: leadVal,
        });
      }
      if (partnerVerified && pRec) {
        refs.push({
          recordId: pRec.recordId,
          label: pRec.label,
          sourceDocument: pRec.sourceDocument,
          sourcePageOrRef: pRec.sourcePageOrRef,
          verificationStatus: pRec.verificationStatus,
          valueUsed: partnerVal,
        });
      }

      if (leadVerified && partnerVerified) {
        const pooled = Number(((leadVal as number) + (partnerVal as number)).toFixed(2));
        const passed = pooled >= reqCr;
        return {
          ...baseItem,
          status: passed ? 'PASS' : 'FAIL',
          requirementSummary: `3-Year Avg Turnover >= ₹${reqCr} Cr`,
          companyEvidenceSummary: `Consortium Pooled Avg Turnover: ₹${pooled} Cr (Lead ${lead.companyName}: ₹${leadVal} Cr + Partner ${partner!.companyName}: ₹${partnerVal} Cr)`,
          reasoning: passed
            ? `Existing platform JV methodology: Consortium pooled average turnover ₹${pooled} Cr (₹${leadVal} Cr + ₹${partnerVal} Cr) meets required >= ₹${reqCr} Cr.`
            : `Existing platform JV methodology: Consortium pooled average turnover ₹${pooled} Cr (₹${leadVal} Cr + ₹${partnerVal} Cr) is below required ₹${reqCr} Cr.`,
          companyEvidenceRefs: refs,
        };
      }
      if (leadVerified && (leadVal as number) >= reqCr) {
        return {
          ...baseItem,
          status: 'PASS',
          requirementSummary: `3-Year Avg Turnover >= ₹${reqCr} Cr`,
          companyEvidenceSummary: `Lead (${lead.companyName}): ₹${leadVal} Cr >= ₹${reqCr} Cr | Partner: ${pRec?.verificationStatus || 'MISSING'}`,
          reasoning: `Lead verified 3-year average turnover ₹${leadVal} Cr independently meets >= ₹${reqCr} Cr.`,
          companyEvidenceRefs: refs,
        };
      }
      if (partnerVerified && (partnerVal as number) >= reqCr) {
        return {
          ...baseItem,
          status: 'PASS',
          requirementSummary: `3-Year Avg Turnover >= ₹${reqCr} Cr`,
          companyEvidenceSummary: `Lead: ${lRec.verificationStatus} | Partner (${partner!.companyName}): ₹${partnerVal} Cr >= ₹${reqCr} Cr`,
          reasoning: `Partner verified 3-year average turnover ₹${partnerVal} Cr independently meets >= ₹${reqCr} Cr.`,
          companyEvidenceRefs: refs,
        };
      }
      return {
        ...baseItem,
        status: 'CANNOT_CHECK',
        requirementSummary: `3-Year Avg Turnover >= ₹${reqCr} Cr`,
        companyEvidenceSummary: `Lead (${lead.companyName}): ${leadVerified ? `₹${leadVal} Cr` : lRec.verificationStatus} | Partner: ${partnerVerified ? `₹${partnerVal} Cr` : pRec?.verificationStatus || 'MISSING'}`,
        reasoning: 'Cannot determine consortium pooled average turnover: verified average turnover is missing/unverified for one or both JV members.',
        companyEvidenceRefs: refs,
      };
    }

    if (!lRec.isVerified || typeof lRec.amountCr !== 'number' || !Number.isFinite(lRec.amountCr)) {
      return {
        ...baseItem,
        status: 'CANNOT_CHECK',
        requirementSummary: `3-Year Avg Turnover >= ₹${reqCr} Cr`,
        companyEvidenceSummary: '3-year average turnover record missing or unverified.',
        reasoning: `Company record ${lRec.recordId} is ${lRec.verificationStatus}.`,
        companyEvidenceRefs: [],
      };
    }

    let achieved = lRec.amountCr;
    const refs: GenericCompanyEvidenceRef[] = [
      {
        recordId: lRec.recordId,
        label: lRec.label,
        sourceDocument: lRec.sourceDocument,
        sourcePageOrRef: lRec.sourcePageOrRef,
        verificationStatus: lRec.verificationStatus,
        valueUsed: lRec.amountCr,
      },
    ];

    if (partner && partner.financials.threeYearAverageTurnover.isVerified) {
      const pRec = partner.financials.threeYearAverageTurnover;
      const pVal = pRec.amountCr ?? 0;
      if (jvPolicy.financialFormula === 'ARITHMETIC_POOL') {
        achieved = Number((lRec.amountCr + pVal).toFixed(2));
      }
      refs.push({
        recordId: pRec.recordId,
        label: pRec.label,
        sourceDocument: pRec.sourceDocument,
        sourcePageOrRef: pRec.sourcePageOrRef,
        verificationStatus: pRec.verificationStatus,
        valueUsed: pVal,
      });
    }

    const passed = achieved >= reqCr;
    return {
      ...baseItem,
      status: passed ? 'PASS' : 'FAIL',
      requirementSummary: `3-Year Avg Turnover >= ₹${reqCr} Cr`,
      companyEvidenceSummary: `Verified 3-Yr Avg Turnover: ₹${achieved} Cr`,
      reasoning: passed
        ? `Verified 3-year average turnover ₹${achieved} Cr >= required ₹${reqCr} Cr.`
        : `Verified 3-year average turnover ₹${achieved} Cr < required ₹${reqCr} Cr.`,
      companyEvidenceRefs: refs,
    };
  }

  if (rule.ruleKind === 'PEAK_TURNOVER') {
    const reqCr = rule.requiredAmountCr as number;
    const pRec = lead.financials.peakTurnover;

    if (isProportionateJv) {
      const leadReqCr = Number((reqCr * (stakes.leadRatio as number)).toFixed(2));
      const partnerReqCr = Number((reqCr * (stakes.partnerRatio as number)).toFixed(2));
      const leadVerified = pRec.isVerified && typeof pRec.amountCr === 'number';
      const leadVal = leadVerified ? (pRec.amountCr as number) : null;
      const leadPass = leadVal !== null && leadVal >= leadReqCr;
      const refs: GenericCompanyEvidenceRef[] = leadVerified
        ? [{
            recordId: pRec.recordId,
            label: pRec.label,
            sourceDocument: pRec.sourceDocument,
            sourcePageOrRef: pRec.sourcePageOrRef,
            verificationStatus: pRec.verificationStatus,
            valueUsed: leadVal,
          }]
        : [];

      if (partnerMissingInCombined || !partner) {
        return {
          ...baseItem,
          status: leadVerified && !leadPass ? 'FAIL' : 'CANNOT_CHECK',
          requirementSummary: `Peak Turnover >= ₹${reqCr} Cr (JV: Lead ${stakes.leadPct}% >= ₹${leadReqCr} Cr; Partner ${stakes.partnerPct}% >= ₹${partnerReqCr} Cr)`,
          companyEvidenceSummary: `Lead: ${leadVerified ? `₹${leadVal} Cr` : 'missing'} | Partner: missing verified peak turnover`,
          reasoning:
            leadVerified && !leadPass
              ? `Lead peak turnover ₹${leadVal} Cr fails proportionate minimum ₹${leadReqCr} Cr (${stakes.leadPct}%).`
              : `Lead satisfies ₹${leadReqCr} Cr (${stakes.leadPct}%), but selected partner has no verified peak turnover records to verify ₹${partnerReqCr} Cr (${stakes.partnerPct}%).`,
          companyEvidenceRefs: refs,
        };
      }

      const partRec = partner.financials.peakTurnover;
      const partnerVerified = partRec.isVerified && typeof partRec.amountCr === 'number';
      const partnerVal = partnerVerified ? (partRec.amountCr as number) : null;
      const partnerPass = partnerVal !== null && partnerVal >= partnerReqCr;
      if (partnerVerified) {
        refs.push({
          recordId: partRec.recordId,
          label: partRec.label,
          sourceDocument: partRec.sourceDocument,
          sourcePageOrRef: partRec.sourcePageOrRef,
          verificationStatus: partRec.verificationStatus,
          valueUsed: partnerVal,
        });
      }

      if (!leadVerified || !partnerVerified) {
        const definitiveFail = (leadVerified && !leadPass) || (partnerVerified && !partnerPass);
        return {
          ...baseItem,
          status: definitiveFail ? 'FAIL' : 'CANNOT_CHECK',
          requirementSummary: `Peak Turnover >= ₹${reqCr} Cr (JV: Lead ${stakes.leadPct}% >= ₹${leadReqCr} Cr; Partner ${stakes.partnerPct}% >= ₹${partnerReqCr} Cr)`,
          companyEvidenceSummary: `Lead: ${leadVerified ? `₹${leadVal} Cr` : pRec.verificationStatus} | Partner: ${partnerVerified ? `₹${partnerVal} Cr` : partRec.verificationStatus}`,
          reasoning: definitiveFail
            ? 'One JV member fails its proportionate peak turnover minimum.'
            : 'Missing verified peak turnover for one or both JV members.',
          companyEvidenceRefs: refs,
        };
      }

      const bothPass = leadPass && partnerPass;
      return {
        ...baseItem,
        status: bothPass ? 'PASS' : 'FAIL',
        requirementSummary: `Peak Turnover >= ₹${reqCr} Cr (JV: Lead ${stakes.leadPct}% >= ₹${leadReqCr} Cr; Partner ${stakes.partnerPct}% >= ₹${partnerReqCr} Cr)`,
        companyEvidenceSummary: `Lead (${stakes.leadPct}%): ₹${leadVal} Cr (req >= ₹${leadReqCr} Cr) | Partner (${stakes.partnerPct}%): ₹${partnerVal} Cr (req >= ₹${partnerReqCr} Cr)`,
        reasoning: bothPass
          ? `Proportionate Peak Turnover PASSED: Lead ₹${leadVal} Cr >= ₹${leadReqCr} Cr and Partner ₹${partnerVal} Cr >= ₹${partnerReqCr} Cr.`
          : `Proportionate Peak Turnover FAILED: ${!leadPass ? `Lead ₹${leadVal} Cr < ₹${leadReqCr} Cr` : ''}${!leadPass && !partnerPass ? '; ' : ''}${!partnerPass ? `Partner ₹${partnerVal} Cr < ₹${partnerReqCr} Cr` : ''}.`,
        companyEvidenceRefs: refs,
      };
    }

    // Existing platform JV methodology (route.ts): Consortium Peak Turnover = Math.max(Lead, Partner)
    if (isPlatformJvCombined) {
      const leadVerified = pRec.isVerified && typeof pRec.amountCr === 'number' && Number.isFinite(pRec.amountCr);
      const leadVal = leadVerified ? (pRec.amountCr as number) : null;
      const partRec = partner?.financials.peakTurnover ?? null;
      const partnerVerified = Boolean(partRec && partRec.isVerified && typeof partRec.amountCr === 'number' && Number.isFinite(partRec.amountCr));
      const partnerVal = partnerVerified ? (partRec!.amountCr as number) : null;
      const refs: GenericCompanyEvidenceRef[] = [];
      if (leadVerified) refs.push({ recordId: pRec.recordId, label: pRec.label, sourceDocument: pRec.sourceDocument, sourcePageOrRef: pRec.sourcePageOrRef, verificationStatus: pRec.verificationStatus, valueUsed: leadVal });
      if (partnerVerified && partRec) refs.push({ recordId: partRec.recordId, label: partRec.label, sourceDocument: partRec.sourceDocument, sourcePageOrRef: partRec.sourcePageOrRef, verificationStatus: partRec.verificationStatus, valueUsed: partnerVal });

      if (leadVerified && (leadVal as number) >= reqCr) {
        return {
          ...baseItem,
          status: 'PASS',
          requirementSummary: `Peak Turnover >= ₹${reqCr} Cr`,
          companyEvidenceSummary: `Consortium Peak Turnover: ₹${Math.max(leadVal as number, partnerVal ?? 0)} Cr (Lead: ₹${leadVal} Cr)`,
          reasoning: `Existing platform JV methodology: Consortium peak turnover ₹${Math.max(leadVal as number, partnerVal ?? 0)} Cr meets required >= ₹${reqCr} Cr.`,
          companyEvidenceRefs: refs,
        };
      }
      if (partnerVerified && (partnerVal as number) >= reqCr) {
        return {
          ...baseItem,
          status: 'PASS',
          requirementSummary: `Peak Turnover >= ₹${reqCr} Cr`,
          companyEvidenceSummary: `Consortium Peak Turnover: ₹${Math.max(leadVal ?? 0, partnerVal as number)} Cr (Partner: ₹${partnerVal} Cr)`,
          reasoning: `Existing platform JV methodology: Consortium peak turnover ₹${Math.max(leadVal ?? 0, partnerVal as number)} Cr meets required >= ₹${reqCr} Cr.`,
          companyEvidenceRefs: refs,
        };
      }
      if (!leadVerified || !partnerVerified) {
        return {
          ...baseItem,
          status: 'CANNOT_CHECK',
          requirementSummary: `Peak Turnover >= ₹${reqCr} Cr`,
          companyEvidenceSummary: `Lead: ${leadVerified ? `₹${leadVal} Cr` : pRec.verificationStatus} | Partner: ${partnerVerified ? `₹${partnerVal} Cr` : partRec?.verificationStatus || 'MISSING'}`,
          reasoning: 'Cannot determine consortium peak turnover: verified peak turnover is missing for one or both JV members.',
          companyEvidenceRefs: refs,
        };
      }
      const bestPeak = Math.max(leadVal as number, partnerVal as number);
      return {
        ...baseItem,
        status: 'FAIL',
        requirementSummary: `Peak Turnover >= ₹${reqCr} Cr`,
        companyEvidenceSummary: `Consortium Peak Turnover: ₹${bestPeak} Cr (Lead: ₹${leadVal} Cr | Partner: ₹${partnerVal} Cr)`,
        reasoning: `Existing platform JV methodology: Consortium peak turnover ₹${bestPeak} Cr is below required ₹${reqCr} Cr.`,
        companyEvidenceRefs: refs,
      };
    }

    if (!pRec.isVerified || typeof pRec.amountCr !== 'number' || !Number.isFinite(pRec.amountCr)) {
      return {
        ...baseItem,
        status: 'CANNOT_CHECK',
        requirementSummary: `Peak Turnover >= ₹${reqCr} Cr`,
        companyEvidenceSummary: 'Peak turnover missing/unverified.',
        reasoning: `Record ${pRec.recordId} is ${pRec.verificationStatus}.`,
        companyEvidenceRefs: [],
      };
    }
    const passed = pRec.amountCr >= reqCr;
    return {
      ...baseItem,
      status: passed ? 'PASS' : 'FAIL',
      requirementSummary: `Peak Turnover >= ₹${reqCr} Cr`,
      companyEvidenceSummary: `Peak Turnover (${pRec.financialYear}): ₹${pRec.amountCr} Cr`,
      reasoning: passed
        ? `Peak turnover ₹${pRec.amountCr} Cr meets threshold ₹${reqCr} Cr.`
        : `Peak turnover ₹${pRec.amountCr} Cr is below ₹${reqCr} Cr.`,
      companyEvidenceRefs: [
        {
          recordId: pRec.recordId,
          label: pRec.label,
          sourceDocument: pRec.sourceDocument,
          sourcePageOrRef: pRec.sourcePageOrRef,
          verificationStatus: pRec.verificationStatus,
          valueUsed: pRec.amountCr,
        },
      ],
    };
  }

  if (rule.ruleKind === 'NET_WORTH') {
    const reqCr = rule.requiredAmountCr as number;
    const reqYears = Math.max(1, rule.requiredYearsCount ?? 1);
    const excludesReval = Boolean(rule.excludesRevaluationReserve);

    const parseFyStartYear = (fy?: string | null): number => {
      const m = String(fy || '').match(/(20\d{2})\s*[-–/]\s*\d{2,4}/);
      return m ? Number(m[1]) : -1;
    };

    const isUnverifiedForRevalExclusion = (rec: FinancialKnowledgeRecord): boolean => {
      const meta = `${rec.sourcePageOrRef || ''} ${rec.notes || ''}`;
      if (/\bexclud(?:ing|ed|es)\s+(?:the\s+)?revaluation\s+reserves?\b/i.test(meta)) {
        return false;
      }
      return /\bind[_ ]?as\b|\brevaluation\s+reserves?\b/i.test(meta);
    };

    const selectEntityNetWorthWindow = (
      entity: VerifiedCompanyKnowledgeBundle
    ): {
      records: FinancialKnowledgeRecord[];
      targetRec: FinancialKnowledgeRecord | null;
      hasAllRequiredYears: boolean;
      isConsecutive: boolean;
      missingReason: string | null;
    } => {
      const allVerified = entity.financials.netWorthRecords
        .filter((n) => n.isVerified && typeof n.amountCr === 'number' && Number.isFinite(n.amountCr))
        .slice()
        .sort((a, b) => parseFyStartYear(a.financialYear) - parseFyStartYear(b.financialYear));

      const targetFyStart = rule.targetFinancialYear ? parseFyStartYear(rule.targetFinancialYear) : -1;
      const targetRec = rule.targetFinancialYear
        ? entity.financials.netWorthRecords.find((n) => n.financialYear === rule.targetFinancialYear) ?? null
        : entity.financials.latestVerifiedNetWorth ?? (allVerified.length > 0 ? allVerified[allVerified.length - 1] : null);

      if (reqYears <= 1) {
        const ok = Boolean(targetRec && targetRec.isVerified && typeof targetRec.amountCr === 'number' && Number.isFinite(targetRec.amountCr));
        return {
          records: targetRec ? [targetRec] : [],
          targetRec,
          hasAllRequiredYears: ok,
          isConsecutive: true,
          missingReason: ok
            ? null
            : rule.targetFinancialYear
              ? `Net worth for ${rule.targetFinancialYear} is ${targetRec?.verificationStatus || 'MISSING'}.`
              : `Net worth is ${targetRec?.verificationStatus || 'MISSING'}.`,
        };
      }

      const eligibleUpToTarget =
        targetFyStart > 0
          ? allVerified.filter((n) => {
              const y = parseFyStartYear(n.financialYear);
              return y > 0 && y <= targetFyStart;
            })
          : allVerified;

      if (targetFyStart > 0 && !eligibleUpToTarget.some((n) => parseFyStartYear(n.financialYear) === targetFyStart)) {
        return {
          records: eligibleUpToTarget.slice(-reqYears),
          targetRec,
          hasAllRequiredYears: false,
          isConsecutive: false,
          missingReason: `Required closing financial year ${rule.targetFinancialYear} is missing from verified Net Worth records.`,
        };
      }

      const window = eligibleUpToTarget.slice(-reqYears);
      if (window.length < reqYears) {
        return {
          records: window,
          targetRec: window[window.length - 1] ?? targetRec,
          hasAllRequiredYears: false,
          isConsecutive: false,
          missingReason: `Only ${window.length} of ${reqYears} required consecutive verified financial-year Net Worth records available.`,
        };
      }

      let isConsecutive = true;
      for (let i = 1; i < window.length; i++) {
        const prevY = parseFyStartYear(window[i - 1].financialYear);
        const curY = parseFyStartYear(window[i].financialYear);
        if (prevY > 0 && curY > 0 && curY - prevY !== 1) {
          isConsecutive = false;
          break;
        }
      }

      return {
        records: window,
        targetRec: window[window.length - 1] ?? targetRec,
        hasAllRequiredYears: isConsecutive,
        isConsecutive,
        missingReason: isConsecutive
          ? null
          : `Verified Net Worth records (${window.map((w) => w.financialYear).join(', ')}) are not ${reqYears} consecutive financial years.`,
      };
    };

    const toNwRefs = (recs: FinancialKnowledgeRecord[]): GenericCompanyEvidenceRef[] =>
      recs.map((rec) => ({
        recordId: rec.recordId,
        label: rec.label,
        sourceDocument: rec.sourceDocument,
        sourcePageOrRef: rec.sourcePageOrRef,
        verificationStatus: rec.verificationStatus,
        valueUsed: rec.isVerified && typeof rec.amountCr === 'number' ? rec.amountCr : null,
      }));

    const leadWin = selectEntityNetWorthWindow(lead);
    const targetRec = leadWin.targetRec;

    if (isProportionateJv) {
      const leadReqCr = Number((reqCr * (stakes.leadRatio as number)).toFixed(2));
      const partnerReqCr = Number((reqCr * (stakes.partnerRatio as number)).toFixed(2));
      const leadVerified = leadWin.hasAllRequiredYears && Boolean(targetRec && targetRec.isVerified && typeof targetRec.amountCr === 'number');
      const leadVal = leadVerified ? (targetRec!.amountCr as number) : null;
      const leadNegRec = leadWin.records.find((r) => typeof r.amountCr === 'number' && r.amountCr <= 0) ?? null;
      const leadRevalBlocked = excludesReval && leadWin.records.some(isUnverifiedForRevalExclusion);
      const leadPass = leadVerified && !leadNegRec && !leadRevalBlocked && leadVal !== null && leadVal >= leadReqCr && leadVal > 0;
      const refs: GenericCompanyEvidenceRef[] = toNwRefs(leadWin.records);

      if (partnerMissingInCombined || !partner) {
        return {
          ...baseItem,
          status: leadNegRec || (leadVerified && !leadRevalBlocked && !leadPass) ? 'FAIL' : 'CANNOT_CHECK',
          requirementSummary: `Net Worth >= ₹${reqCr} Cr${reqYears > 1 ? ` (positive for last ${reqYears} FYs)` : ''} (JV: Lead ${stakes.leadPct}% >= ₹${leadReqCr} Cr; Partner ${stakes.partnerPct}% >= ₹${partnerReqCr} Cr)`,
          companyEvidenceSummary: `Lead (${lead.companyName}): ${leadVerified ? `₹${leadVal} Cr` : 'missing'} (req >= ₹${leadReqCr} Cr) | Partner: missing verified net worth`,
          reasoning:
            leadNegRec
              ? `Lead Net Worth is non-positive in ${leadNegRec.financialYear} (₹${leadNegRec.amountCr} Cr).`
              : leadVerified && !leadRevalBlocked && !leadPass
                ? `Lead Net Worth ₹${leadVal} Cr fails proportionate minimum ₹${leadReqCr} Cr (${stakes.leadPct}%).`
                : leadRevalBlocked
                  ? `Lead IND AS Net Worth records do not isolate Revaluation Reserves excluded by the tender; Partner also lacks verified net worth.`
                  : `Lead Net Worth ₹${leadVal} Cr meets proportionate minimum ₹${leadReqCr} Cr (${stakes.leadPct}%), but selected partner has no verified net worth records to verify ₹${partnerReqCr} Cr (${stakes.partnerPct}%).`,
          companyEvidenceRefs: refs,
        };
      }

      const partWin = selectEntityNetWorthWindow(partner);
      const partTargetRec = partWin.targetRec;
      const partnerVerified = partWin.hasAllRequiredYears && Boolean(partTargetRec && partTargetRec.isVerified && typeof partTargetRec.amountCr === 'number');
      const partnerVal = partnerVerified ? (partTargetRec!.amountCr as number) : null;
      const partnerNegRec = partWin.records.find((r) => typeof r.amountCr === 'number' && r.amountCr <= 0) ?? null;
      const partnerRevalBlocked = excludesReval && partWin.records.some(isUnverifiedForRevalExclusion);
      const partnerPass = partnerVerified && !partnerNegRec && !partnerRevalBlocked && partnerVal !== null && partnerVal >= partnerReqCr && partnerVal > 0;
      refs.push(...toNwRefs(partWin.records));

      if (!leadVerified || !partnerVerified || leadRevalBlocked || partnerRevalBlocked) {
        const definitiveFail =
          Boolean(leadNegRec) ||
          Boolean(partnerNegRec) ||
          (leadVerified && !leadRevalBlocked && !leadPass) ||
          (partnerVerified && !partnerRevalBlocked && !partnerPass);
        return {
          ...baseItem,
          status: definitiveFail ? 'FAIL' : 'CANNOT_CHECK',
          requirementSummary: `Net Worth >= ₹${reqCr} Cr${reqYears > 1 ? ` (positive for last ${reqYears} FYs)` : ''} (JV: Lead ${stakes.leadPct}% >= ₹${leadReqCr} Cr; Partner ${stakes.partnerPct}% >= ₹${partnerReqCr} Cr)`,
          companyEvidenceSummary: `Lead: ${leadVerified ? `₹${leadVal} Cr` : targetRec?.verificationStatus || 'MISSING'} | Partner: ${partnerVerified ? `₹${partnerVal} Cr` : partTargetRec?.verificationStatus || 'MISSING'}`,
          reasoning: definitiveFail
            ? 'One JV member fails its proportionate or multi-year positive Net Worth requirement.'
            : leadRevalBlocked || partnerRevalBlocked
              ? 'Cannot determine: Tender excludes Revaluation Reserves from Net Worth, and qualifying Net Worth excluding Revaluation Reserves is not established in IND AS records.'
              : 'Cannot determine: Verified Net Worth missing for one or both JV members across required financial years.',
          companyEvidenceRefs: refs,
        };
      }

      const bothPass = leadPass && partnerPass;
      return {
        ...baseItem,
        status: bothPass ? 'PASS' : 'FAIL',
        requirementSummary: `Net Worth >= ₹${reqCr} Cr${reqYears > 1 ? ` (positive for last ${reqYears} FYs)` : ''} (JV: Lead ${stakes.leadPct}% >= ₹${leadReqCr} Cr; Partner ${stakes.partnerPct}% >= ₹${partnerReqCr} Cr)`,
        companyEvidenceSummary: `Lead (${lead.companyName}, ${stakes.leadPct}%): ₹${leadVal} Cr (req >= ₹${leadReqCr} Cr) | Partner (${partner.companyName}, ${stakes.partnerPct}%): ₹${partnerVal} Cr (req >= ₹${partnerReqCr} Cr)`,
        reasoning: bothPass
          ? `Platform JV proportionate Net Worth PASSED: Lead ₹${leadVal} Cr >= ₹${leadReqCr} Cr (${stakes.leadPct}%) AND Partner ₹${partnerVal} Cr >= ₹${partnerReqCr} Cr (${stakes.partnerPct}%).`
          : `Platform JV proportionate Net Worth FAILED: ${!leadPass ? `Lead ₹${leadVal} Cr < ₹${leadReqCr} Cr (${stakes.leadPct}%)` : ''}${!leadPass && !partnerPass ? '; ' : ''}${!partnerPass ? `Partner ₹${partnerVal} Cr < ₹${partnerReqCr} Cr (${stakes.partnerPct}%)` : ''}.`,
        companyEvidenceRefs: refs,
      };
    }

    // Existing platform JV methodology (route.ts): Consortium Combined Net Worth (Lead + Partner)
    if (isPlatformJvCombined) {
      const leadVerified = leadWin.hasAllRequiredYears && Boolean(targetRec && targetRec.isVerified && typeof targetRec.amountCr === 'number' && Number.isFinite(targetRec.amountCr));
      const leadVal = leadVerified ? (targetRec!.amountCr as number) : null;
      const leadNegRec = leadWin.records.find((r) => typeof r.amountCr === 'number' && r.amountCr <= 0) ?? null;
      const leadRevalBlocked = excludesReval && leadWin.records.some(isUnverifiedForRevalExclusion);

      const partWin = partner ? selectEntityNetWorthWindow(partner) : null;
      const partTargetRec = partWin?.targetRec ?? null;
      const partnerVerified = Boolean(partWin && partWin.hasAllRequiredYears && partTargetRec && partTargetRec.isVerified && typeof partTargetRec.amountCr === 'number' && Number.isFinite(partTargetRec.amountCr));
      const partnerVal = partnerVerified ? (partTargetRec!.amountCr as number) : null;
      const partnerNegRec = partWin?.records.find((r) => typeof r.amountCr === 'number' && r.amountCr <= 0) ?? null;
      const partnerRevalBlocked = Boolean(partWin && excludesReval && partWin.records.some(isUnverifiedForRevalExclusion));

      const refs: GenericCompanyEvidenceRef[] = [
        ...toNwRefs(leadWin.records),
        ...(partWin ? toNwRefs(partWin.records) : []),
      ];

      if (leadNegRec || partnerNegRec) {
        return {
          ...baseItem,
          status: 'FAIL',
          requirementSummary: `Net Worth >= ₹${reqCr} Cr${reqYears > 1 ? ` (positive for last ${reqYears} FYs)` : ''}`,
          companyEvidenceSummary: `Lead (${lead.companyName}): ${leadWin.records.map((r) => `${r.financialYear} ₹${r.amountCr} Cr`).join(', ') || 'MISSING'}`,
          reasoning: `Multi-year Net Worth FAILED: Non-positive Net Worth recorded (${leadNegRec ? `${lead.companyName} ${leadNegRec.financialYear}: ₹${leadNegRec.amountCr} Cr` : `${partner?.companyName} ${partnerNegRec!.financialYear}: ₹${partnerNegRec!.amountCr} Cr`}).`,
          companyEvidenceRefs: refs,
        };
      }
      if (leadRevalBlocked || partnerRevalBlocked) {
        return {
          ...baseItem,
          status: 'CANNOT_CHECK',
          requirementSummary: `Net Worth >= ₹${reqCr} Cr${reqYears > 1 ? ` (positive for last ${reqYears} FYs, excluding Revaluation Reserves)` : ' (excluding Revaluation Reserves)'}`,
          companyEvidenceSummary: `Lead (${lead.companyName}): ${leadWin.records.map((r) => `${r.financialYear}: ₹${r.amountCr} Cr`).join(' | ')}`,
          reasoning: 'Cannot determine: Tender excludes Revaluation Reserves from Net Worth, but IND AS Net Worth records do not establish the excluded Revaluation Reserve component. CA breakdown excluding Revaluation Reserves is required.',
          companyEvidenceRefs: refs,
        };
      }

      if (leadVerified && partnerVerified) {
        const combinedNw = Number(((leadVal as number) + (partnerVal as number)).toFixed(2));
        const passed = combinedNw >= reqCr && combinedNw > 0;
        return {
          ...baseItem,
          status: passed ? 'PASS' : 'FAIL',
          requirementSummary: `Net Worth >= ₹${reqCr} Cr${reqYears > 1 ? ` (positive for last ${reqYears} FYs)` : ''}`,
          companyEvidenceSummary: `Consortium Net Worth: ₹${combinedNw} Cr (Lead ${lead.companyName}: ₹${leadVal} Cr + Partner ${partner!.companyName}: ₹${partnerVal} Cr)`,
          reasoning: passed
            ? `Existing platform JV methodology: Consortium Net Worth ₹${combinedNw} Cr (₹${leadVal} Cr + ₹${partnerVal} Cr) satisfies >= ₹${reqCr} Cr across all ${reqYears} verified FY(s).`
            : `Existing platform JV methodology: Consortium Net Worth ₹${combinedNw} Cr (₹${leadVal} Cr + ₹${partnerVal} Cr) is below ₹${reqCr} Cr.`,
          companyEvidenceRefs: refs,
        };
      }
      if (leadVerified && (leadVal as number) >= reqCr && (leadVal as number) > 0) {
        return {
          ...baseItem,
          status: 'PASS',
          requirementSummary: `Net Worth >= ₹${reqCr} Cr${reqYears > 1 ? ` (positive for last ${reqYears} FYs)` : ''}`,
          companyEvidenceSummary: `Lead (${lead.companyName}): ${leadWin.records.map((r) => `${r.financialYear}: ₹${r.amountCr} Cr`).join(' | ')} >= ₹${reqCr} Cr | Partner: ${partTargetRec?.verificationStatus || 'MISSING'}`,
          reasoning: `Lead verified Net Worth ₹${leadVal} Cr across ${reqYears} consecutive FY(s) independently satisfies >= ₹${reqCr} Cr.`,
          companyEvidenceRefs: refs,
        };
      }
      if (partnerVerified && (partnerVal as number) >= reqCr && (partnerVal as number) > 0) {
        return {
          ...baseItem,
          status: 'PASS',
          requirementSummary: `Net Worth >= ₹${reqCr} Cr${reqYears > 1 ? ` (positive for last ${reqYears} FYs)` : ''}`,
          companyEvidenceSummary: `Lead: ${targetRec?.verificationStatus || 'MISSING'} | Partner (${partner!.companyName}): ₹${partnerVal} Cr >= ₹${reqCr} Cr`,
          reasoning: `Partner verified Net Worth ₹${partnerVal} Cr across ${reqYears} consecutive FY(s) independently satisfies >= ₹${reqCr} Cr.`,
          companyEvidenceRefs: refs,
        };
      }
      return {
        ...baseItem,
        status: 'CANNOT_CHECK',
        requirementSummary: `Net Worth >= ₹${reqCr} Cr${reqYears > 1 ? ` (positive for last ${reqYears} FYs)` : ''}`,
        companyEvidenceSummary: `Lead: ${leadVerified ? `₹${leadVal} Cr` : leadWin.missingReason || targetRec?.verificationStatus || 'MISSING'} | Partner: ${partnerVerified ? `₹${partnerVal} Cr` : partWin?.missingReason || partTargetRec?.verificationStatus || 'MISSING'}`,
        reasoning: 'Cannot determine consortium Net Worth: verified Net Worth is missing/unverified across required financial years for one or both JV members.',
        companyEvidenceRefs: refs,
      };
    }

    // Standalone Lead evaluation (GA-Infra-14.1: multi-year consecutive verification + revaluation reserve safeguard)
    const leadRefs = toNwRefs(leadWin.records);
    const reqSummaryLabel = `Net Worth >= ₹${reqCr} Cr${reqYears > 1 ? ` & positive for last ${reqYears} consecutive FYs` : ''}${rule.targetFinancialYear ? ` (closing ${rule.targetFinancialYear})` : ''}${excludesReval ? ' [excluding Revaluation Reserves]' : ''}`;

    // Check for any non-positive year first among available records in the window
    const negativeYearRec = leadWin.records.find((r) => r.isVerified && typeof r.amountCr === 'number' && r.amountCr <= 0) ?? null;
    if (negativeYearRec) {
      return {
        ...baseItem,
        status: 'FAIL',
        requirementSummary: reqSummaryLabel,
        companyEvidenceSummary: leadWin.records.map((r) => `${r.financialYear}: ₹${r.amountCr} Cr`).join(' | '),
        reasoning: `Net Worth FAILED: Non-positive Net Worth in ${negativeYearRec.financialYear} (₹${negativeYearRec.amountCr} Cr); tender requires positive Net Worth${reqYears > 1 ? ` across all ${reqYears} consecutive financial years` : ''}.`,
        companyEvidenceRefs: leadRefs,
      };
    }

    if (!leadWin.hasAllRequiredYears || !targetRec || !targetRec.isVerified || typeof targetRec.amountCr !== 'number' || !Number.isFinite(targetRec.amountCr)) {
      return {
        ...baseItem,
        status: 'CANNOT_CHECK',
        requirementSummary: reqSummaryLabel,
        companyEvidenceSummary:
          leadWin.records.length > 0
            ? `Available verified FY(s): ${leadWin.records.map((r) => `${r.financialYear}: ₹${r.amountCr} Cr`).join(' | ')}`
            : 'No verified Net Worth record found for required financial years.',
        reasoning: `Cannot verify Net Worth: ${leadWin.missingReason || 'Required verified financial-year Net Worth records are incomplete.'}`,
        companyEvidenceRefs: leadRefs,
      };
    }

    if (targetRec.amountCr < reqCr) {
      return {
        ...baseItem,
        status: 'FAIL',
        requirementSummary: reqSummaryLabel,
        companyEvidenceSummary: leadWin.records.map((r) => `${r.financialYear}: ₹${r.amountCr} Cr`).join(' | '),
        reasoning: `Verified Net Worth ₹${targetRec.amountCr} Cr (${targetRec.financialYear}) is below required ₹${reqCr} Cr.`,
        companyEvidenceRefs: leadRefs,
      };
    }

    // Accounting safeguard (GA-Infra-14.1): When tender excludes Revaluation Reserves from Net Worth,
    // never treat reported IND AS Net Worth as qualifying Net Worth unless the excluded reserve component
    // or explicit "excluding Revaluation Reserve" basis is established in verified records.
    if (excludesReval) {
      const unverifiedRevalRecs = leadWin.records.filter(isUnverifiedForRevalExclusion);
      if (unverifiedRevalRecs.length > 0) {
        const fyList = leadWin.records.map((r) => `${r.financialYear}: ₹${r.amountCr} Cr`).join(' | ');
        const indAsFys = unverifiedRevalRecs.map((r) => r.financialYear).join(', ');
        return {
          ...baseItem,
          status: 'CANNOT_CHECK',
          requirementSummary: reqSummaryLabel,
          companyEvidenceSummary: `${fyList} (IND AS reported; Revaluation Reserve exclusion breakdown not established for ${indAsFys})`,
          reasoning: `Cannot confirm unconditional PASS: All ${leadWin.records.length} consecutive FY(s) show positive reported Net Worth (${fyList}, latest ₹${targetRec.amountCr} Cr >= ₹${reqCr} Cr), but the tender explicitly excludes Revaluation Reserves from Net Worth. Verified IND AS records (${indAsFys}) do not establish the excluded Revaluation Reserve component; CA confirmation of Net Worth excluding Revaluation Reserves is required.`,
          companyEvidenceRefs: leadRefs,
        };
      }
    }

    const fyBreakdown = leadWin.records.map((r) => `${r.financialYear}: ₹${r.amountCr} Cr`).join(' | ');
    return {
      ...baseItem,
      status: 'PASS',
      requirementSummary: reqSummaryLabel,
      companyEvidenceSummary: reqYears > 1 ? `${lead.companyName} (${reqYears} FYs): ${fyBreakdown}` : `${targetRec.label}: ₹${targetRec.amountCr} Cr`,
      reasoning:
        reqYears > 1
          ? `Verified positive Net Worth across all ${reqYears} consecutive financial years (${fyBreakdown}); latest ${targetRec.financialYear} (₹${targetRec.amountCr} Cr) satisfies >= ₹${reqCr} Cr.`
          : `Verified Net Worth ₹${targetRec.amountCr} Cr (${targetRec.financialYear}) satisfies >= ₹${reqCr} Cr.`,
      companyEvidenceRefs: leadRefs,
    };
  }

  // GA-Infra-14.1 / GA-Infra-15.2: Strict semantic separation between General Bank Solvency and Unutilized Credit Facilities.
  // Evaluates explicit verified `lead.creditFacilities` when present; NEVER substitutes general bank solvency!
  if (rule.ruleKind === 'CREDIT_FACILITY') {
    const reqCr = rule.requiredAmountCr as number;
    const explicitFacilities = Array.isArray(lead.creditFacilities) ? lead.creditFacilities : [];
    const verifiedFacilities = explicitFacilities.filter(
      (cf) => cf.isVerified && !cf.isExpired && typeof (cf.unutilizedAmountCr ?? cf.sanctionedAmountCr) === 'number'
    );
    const expiredFacilities = explicitFacilities.filter((cf) => cf.isExpired || cf.verificationStatus === 'EXPIRED');

    if (verifiedFacilities.length > 0) {
      const totalAvailCr = Number(
        verifiedFacilities
          .reduce((acc, cf) => acc + Number(cf.unutilizedAmountCr ?? cf.sanctionedAmountCr ?? 0), 0)
          .toFixed(2)
      );
      const sf = calculateDeterministicShortfall({
        metricKey: 'CREDIT_FACILITY',
        evidenceMetricKey: 'CREDIT_FACILITY',
        requiredValue: reqCr,
        requiredUnit: 'Cr',
        verifiedValue: totalAvailCr,
        verifiedUnit: 'Cr',
        isVerified: true,
        sourceProvenance: verifiedFacilities.map((cf) => `${cf.sourceDocument} (${cf.sourcePageOrRef})`),
      });
      const passed = totalAvailCr >= reqCr;
      return {
        ...baseItem,
        status: passed ? 'PASS' : 'FAIL',
        shortfall: sf,
        requirementSummary: `Unutilized Credit Facilities / Committed Working-Capital Limit >= ₹${reqCr} Cr`,
        companyEvidenceSummary: `Verified Credit Facilities: ₹${totalAvailCr} Cr (${verifiedFacilities.map((cf) => `${cf.bankName}: ₹${cf.unutilizedAmountCr ?? cf.sanctionedAmountCr} Cr`).join('; ')})`,
        reasoning: passed
          ? `Verified unutilized credit facilities ₹${totalAvailCr} Cr satisfy >= ₹${reqCr} Cr (excess ₹${sf.excessAmount} Cr).`
          : `Verified unutilized credit facilities ₹${totalAvailCr} Cr fall short of required ₹${reqCr} Cr (shortfall ₹${sf.shortfallAmount} Cr).`,
        companyEvidenceRefs: verifiedFacilities.map((cf) =>
          toCompanyEvidenceRef(cf, cf.unutilizedAmountCr ?? cf.sanctionedAmountCr)
        ),
      };
    }

    if (expiredFacilities.length > 0) {
      return {
        ...baseItem,
        status: 'CANNOT_CHECK',
        cannotCheckReasonCode: 'CERTIFICATE_EXPIRED',
        shortfall: calculateDeterministicShortfall({
          metricKey: 'CREDIT_FACILITY',
          evidenceMetricKey: 'CREDIT_FACILITY',
          requiredValue: reqCr,
          requiredUnit: 'Cr',
          verifiedValue: null,
          verifiedUnit: 'Cr',
          isVerified: false,
          isExpired: true,
        }),
        requirementSummary: `Unutilized Credit Facilities / Committed Working-Capital Limit >= ₹${reqCr} Cr`,
        companyEvidenceSummary: `Credit facility certificate (${expiredFacilities[0].bankName}) is EXPIRED.`,
        reasoning: `Cannot determine: Credit facility certificate from ${expiredFacilities[0].bankName} is EXPIRED; a valid current bank credit-facility certificate is required.`,
        companyEvidenceRefs: expiredFacilities.map((cf) =>
          toCompanyEvidenceRef(cf, cf.unutilizedAmountCr ?? cf.sanctionedAmountCr)
        ),
      };
    }

    const sol = lead.solvency;
    const hasGeneralSolvency = Boolean(sol && sol.isVerified && sol.amountCr > 0);
    return {
      ...baseItem,
      status: 'CANNOT_CHECK',
      cannotCheckReasonCode: 'DOCUMENT_NOT_FOUND',
      shortfall: calculateDeterministicShortfall({
        metricKey: 'CREDIT_FACILITY',
        evidenceMetricKey: hasGeneralSolvency ? 'SOLVENCY' : 'CREDIT_FACILITY',
        requiredValue: reqCr,
        requiredUnit: 'Cr',
        verifiedValue: null,
        verifiedUnit: 'Cr',
        isVerified: false,
      }),
      requirementSummary: `Unutilized Credit Facilities / Committed Working-Capital Limit >= ₹${reqCr} Cr`,
      companyEvidenceSummary: hasGeneralSolvency
        ? `General bank solvency certificate on file (${sol.bankName}, ₹${sol.amountCr} Cr, issued ${sol.issueDate}), which does not certify unutilized credit facilities or sanctioned working-capital limits.`
        : 'No verified unutilized credit-facility, sanctioned working-capital limit, or committed line-of-credit certificate on file.',
      reasoning: hasGeneralSolvency
        ? `Cannot determine: General bank solvency certificate (${sol.bankName}, ₹${sol.amountCr} Cr) is on file, but general solvency is not interchangeable with unutilized credit facilities, available working-capital limits, or committed lines of credit (required >= ₹${reqCr} Cr). A verified bank certificate specifically confirming unutilized credit facilities is required.`
        : `Cannot determine: Verified bank certificate confirming unutilized credit facilities / available working-capital limits >= ₹${reqCr} Cr has not been verified in the company knowledgebase.`,
      companyEvidenceRefs: [],
    };
  }

  if (rule.ruleKind === 'SOLVENCY') {
    const reqCr = rule.requiredAmountCr as number;
    const sol = lead.solvency;
    const ref: GenericCompanyEvidenceRef = toCompanyEvidenceRef(sol, sol.amountCr);

    if (isProportionateJv) {
      const leadReqCr = Number((reqCr * (stakes.leadRatio as number)).toFixed(2));
      const partnerReqCr = Number((reqCr * (stakes.partnerRatio as number)).toFixed(2));
      const leadExpired = sol.verificationStatus === 'EXPIRED';
      const leadVerified = sol.isVerified && !leadExpired;
      const leadPass = leadVerified && sol.amountCr >= leadReqCr;

      if (partnerMissingInCombined || !partner) {
        return {
          ...baseItem,
          status: leadExpired || (leadVerified && !leadPass) ? 'FAIL' : 'CANNOT_CHECK',
          requirementSummary: `Valid Bank Solvency >= ₹${reqCr} Cr (JV: Lead ${stakes.leadPct}% >= ₹${leadReqCr} Cr; Partner ${stakes.partnerPct}% >= ₹${partnerReqCr} Cr)`,
          companyEvidenceSummary: `Lead (${lead.companyName}): ₹${sol.amountCr} Cr (${sol.verificationStatus}) | Partner: missing verified solvency`,
          reasoning:
            leadExpired
              ? 'Lead solvency certificate is EXPIRED.'
              : leadVerified && !leadPass
                ? `Lead solvency ₹${sol.amountCr} Cr fails proportionate minimum ₹${leadReqCr} Cr (${stakes.leadPct}%).`
                : `Lead solvency ₹${sol.amountCr} Cr meets proportionate minimum ₹${leadReqCr} Cr (${stakes.leadPct}%), but selected partner has no verified solvency certificate to check ₹${partnerReqCr} Cr (${stakes.partnerPct}%).`,
          companyEvidenceRefs: [ref],
        };
      }

      const pSol = partner.solvency;
      const pRef: GenericCompanyEvidenceRef = toCompanyEvidenceRef(pSol, pSol.amountCr);
      const partnerExpired = pSol.verificationStatus === 'EXPIRED';
      const partnerVerified = pSol.isVerified && !partnerExpired;
      const partnerPass = partnerVerified && pSol.amountCr >= partnerReqCr;

      if (leadExpired || partnerExpired) {
        return {
          ...baseItem,
          status: 'FAIL',
          requirementSummary: `Valid Bank Solvency >= ₹${reqCr} Cr (JV: Lead ${stakes.leadPct}% >= ₹${leadReqCr} Cr; Partner ${stakes.partnerPct}% >= ₹${partnerReqCr} Cr)`,
          companyEvidenceSummary: `Lead: ₹${sol.amountCr} Cr (${sol.verificationStatus}) | Partner: ₹${pSol.amountCr} Cr (${pSol.verificationStatus})`,
          reasoning: `Expired bank solvency certificate for ${leadExpired ? lead.companyName : ''}${leadExpired && partnerExpired ? ' and ' : ''}${partnerExpired ? partner.companyName : ''}.`,
          companyEvidenceRefs: [ref, pRef],
        };
      }
      if (!leadVerified || !partnerVerified) {
        const definitiveFail = (leadVerified && !leadPass) || (partnerVerified && !partnerPass);
        return {
          ...baseItem,
          status: definitiveFail ? 'FAIL' : 'CANNOT_CHECK',
          requirementSummary: `Valid Bank Solvency >= ₹${reqCr} Cr (JV: Lead ${stakes.leadPct}% >= ₹${leadReqCr} Cr; Partner ${stakes.partnerPct}% >= ₹${partnerReqCr} Cr)`,
          companyEvidenceSummary: `Lead: ${sol.verificationStatus} | Partner: ${pSol.verificationStatus}`,
          reasoning: definitiveFail
            ? 'One JV member fails its proportionate Bank Solvency minimum.'
            : 'Cannot determine: Verified Bank Solvency missing for one or both JV members.',
          companyEvidenceRefs: [ref, pRef],
        };
      }

      const bothPass = leadPass && partnerPass;
      return {
        ...baseItem,
        status: bothPass ? 'PASS' : 'FAIL',
        requirementSummary: `Valid Bank Solvency >= ₹${reqCr} Cr (JV: Lead ${stakes.leadPct}% >= ₹${leadReqCr} Cr; Partner ${stakes.partnerPct}% >= ₹${partnerReqCr} Cr)`,
        companyEvidenceSummary: `Lead (${stakes.leadPct}%): ₹${sol.amountCr} Cr (req >= ₹${leadReqCr} Cr) | Partner (${stakes.partnerPct}%): ₹${pSol.amountCr} Cr (req >= ₹${partnerReqCr} Cr)`,
        reasoning: bothPass
          ? `Platform JV proportionate Bank Solvency PASSED: Lead ₹${sol.amountCr} Cr >= ₹${leadReqCr} Cr and Partner ₹${pSol.amountCr} Cr >= ₹${partnerReqCr} Cr.`
          : `Platform JV proportionate Bank Solvency FAILED: ${!leadPass ? `Lead ₹${sol.amountCr} Cr < ₹${leadReqCr} Cr` : ''}${!leadPass && !partnerPass ? '; ' : ''}${!partnerPass ? `Partner ₹${pSol.amountCr} Cr < ₹${partnerReqCr} Cr` : ''}.`,
        companyEvidenceRefs: [ref, pRef],
      };
    }

    // Existing platform JV methodology (route.ts): Consortium Solvency = Math.max(Lead, Partner)
    if (isPlatformJvCombined) {
      const leadExpired = sol.verificationStatus === 'EXPIRED';
      const leadVerified = sol.isVerified && !leadExpired;
      const pSol = partner?.solvency ?? null;
      const pRef = pSol ? toCompanyEvidenceRef(pSol, pSol.amountCr) : null;
      const partnerExpired = pSol?.verificationStatus === 'EXPIRED';
      const partnerVerified = Boolean(pSol && pSol.isVerified && !partnerExpired);
      const refs = pRef ? [ref, pRef] : [ref];

      if (leadVerified && sol.amountCr >= reqCr) {
        return {
          ...baseItem,
          status: 'PASS',
          requirementSummary: `Valid Bank Solvency >= ₹${reqCr} Cr`,
          companyEvidenceSummary: `Consortium Solvency: ₹${Math.max(sol.amountCr, partnerVerified && pSol ? pSol.amountCr : 0)} Cr (Lead: ₹${sol.amountCr} Cr)`,
          reasoning: `Existing platform JV methodology: Verified active solvency ₹${sol.amountCr} Cr satisfies >= ₹${reqCr} Cr.`,
          companyEvidenceRefs: refs,
        };
      }
      if (partnerVerified && pSol && pSol.amountCr >= reqCr) {
        return {
          ...baseItem,
          status: 'PASS',
          requirementSummary: `Valid Bank Solvency >= ₹${reqCr} Cr`,
          companyEvidenceSummary: `Consortium Solvency: ₹${Math.max(leadVerified ? sol.amountCr : 0, pSol.amountCr)} Cr (Partner: ₹${pSol.amountCr} Cr)`,
          reasoning: `Existing platform JV methodology: Verified active partner solvency ₹${pSol.amountCr} Cr satisfies >= ₹${reqCr} Cr.`,
          companyEvidenceRefs: refs,
        };
      }
      if (!leadVerified || !partnerVerified) {
        return {
          ...baseItem,
          status: 'CANNOT_CHECK',
          requirementSummary: `Valid Bank Solvency >= ₹${reqCr} Cr`,
          companyEvidenceSummary: `Lead: ${leadVerified ? `₹${sol.amountCr} Cr` : sol.verificationStatus} | Partner: ${partnerVerified && pSol ? `₹${pSol.amountCr} Cr` : pSol?.verificationStatus || 'MISSING'}`,
          reasoning: 'Cannot determine consortium solvency: verified non-expired solvency certificate is missing for one or both JV members.',
          companyEvidenceRefs: refs,
        };
      }
      const maxSol = Math.max(sol.amountCr, pSol!.amountCr);
      return {
        ...baseItem,
        status: 'FAIL',
        requirementSummary: `Valid Bank Solvency >= ₹${reqCr} Cr`,
        companyEvidenceSummary: `Consortium Solvency: ₹${maxSol} Cr (Lead: ₹${sol.amountCr} Cr | Partner: ₹${pSol!.amountCr} Cr)`,
        reasoning: `Existing platform JV methodology: Best verified solvency ₹${maxSol} Cr falls short of required ₹${reqCr} Cr.`,
        companyEvidenceRefs: refs,
      };
    }

    if (sol.verificationStatus === 'EXPIRED') {
      return {
        ...baseItem,
        status: 'FAIL',
        requirementSummary: `Valid Bank Solvency >= ₹${reqCr} Cr`,
        companyEvidenceSummary: `Solvency Certificate ${sol.certificateNo} (₹${sol.amountCr} Cr) is EXPIRED (${sol.notes || sol.validUpto}).`,
        reasoning: `Bank Solvency Certificate is EXPIRED as of ${lead.evaluationDateIso}; expired solvency cannot qualify.`,
        companyEvidenceRefs: [ref],
      };
    }

    if (!sol.isVerified) {
      return {
        ...baseItem,
        status: 'CANNOT_CHECK',
        requirementSummary: `Valid Bank Solvency >= ₹${reqCr} Cr`,
        companyEvidenceSummary: `Solvency record status: ${sol.verificationStatus}.`,
        reasoning: `Solvency certificate is ${sol.verificationStatus}; only VERIFIED non-expired certificates can grant PASS.`,
        companyEvidenceRefs: [ref],
      };
    }

    const totalSol =
      partner && partner.solvency.isVerified && jvPolicy.financialFormula === 'ARITHMETIC_POOL'
        ? Number((sol.amountCr + partner.solvency.amountCr).toFixed(2))
        : sol.amountCr;

    const passed = totalSol >= reqCr;
    return {
      ...baseItem,
      status: passed ? 'PASS' : 'FAIL',
      requirementSummary: `Valid Bank Solvency >= ₹${reqCr} Cr`,
      companyEvidenceSummary: `${sol.bankName} Cert ${sol.certificateNo}: ₹${totalSol} Cr (Issued ${sol.issueDate})`,
      reasoning: passed
        ? `Verified active Solvency ₹${totalSol} Cr satisfies >= ₹${reqCr} Cr.`
        : `Verified Solvency ₹${totalSol} Cr falls short of required ₹${reqCr} Cr.`,
      companyEvidenceRefs: [ref],
    };
  }

  // BID_CAPACITY fallback (requires audited A, N, B values)
  return {
    ...baseItem,
    status: 'CANNOT_CHECK',
    requirementSummary: rule.requiredAmountCr ? `Bid Capacity >= ₹${rule.requiredAmountCr} Cr` : rule.title,
    companyEvidenceSummary: 'Bid capacity (existing commitments B) requires live tender submission worksheet.',
    reasoning: 'Pending current commitments in hand (factor B) for deterministic bid capacity calculation.',
    companyEvidenceRefs: [],
  };
}

function projectMatchesKeywords(
  project: VerifiedCompanyKnowledgeBundle['similarWorks'][number],
  keywords?: string[]
): boolean {
  if (!keywords || keywords.length === 0) return true;
  const hay = `${project.projectCategory} ${project.projectName} ${project.scopeTags.join(' ')} ${project.scopeSummary}`.toLowerCase();
  return keywords.some((kw) => hay.includes(kw.toLowerCase()));
}

function evaluateTechnicalRule(
  rule: GenericTechnicalRule,
  lead: VerifiedCompanyKnowledgeBundle,
  partner: VerifiedCompanyKnowledgeBundle | null,
  jvPolicy: GenericTenderJvPolicy,
  partnerMissingInCombined: boolean = false
): GenericEvaluatedItem {
  const defaultDomain: ReadinessDomain =
    rule.ruleKind === 'EQUIPMENT' || rule.ruleKind === 'PERSONNEL'
      ? 'PROPOSAL_READINESS'
      : 'CORPORATE_QUALIFICATION';
  const domain: ReadinessDomain = rule.readinessDomain ?? defaultDomain;

  const baseItem = {
    ruleId: rule.ruleId,
    category: 'TECHNICAL' as const,
    readinessDomain: domain,
    title: rule.title,
    sourcePage: rule.sourcePage,
    clauseNumber: rule.clauseNumber,
    verbatimQuote: rule.verbatimQuote,
    alternativeGroupId: rule.alternativeGroupId ?? null,
  };

  if (!rule.evidenceVerified) {
    return {
      ...baseItem,
      status: 'CANNOT_CHECK',
      requirementSummary: rule.title,
      companyEvidenceSummary: 'Tender clause/table evidence unverified.',
      reasoning: 'Cannot determine: Technical requirement evidence requires verification before evaluation.',
      companyEvidenceRefs: [],
    };
  }

  // D4.4.51: Unclassified technical clauses must never default to SIMILAR_WORK
  if (rule.ruleKind === 'UNCLASSIFIED_TECHNICAL') {
    return {
      ...baseItem,
      status: 'CANNOT_CHECK',
      requirementSummary: rule.title,
      companyEvidenceSummary: 'Unclassified technical requirement; requires explicit verification against tender scope.',
      reasoning: 'Cannot determine: Unrecognized technical clause is not defaulted to similar-work experience.',
      companyEvidenceRefs: [],
    };
  }

  // D4.4.68: Dedicated O&M Experience evaluation (Option 1 project cost vs Option 2 annual O&M payout).
  // Uses ONLY verified O&M project records (omValueCr / O&M scope), NEVER annual turnover or unrelated works.
  if (rule.ruleKind === 'OM_EXPERIENCE') {
    const reqCr = rule.minWorkValueCr ?? null;
    const isAnnualPayout = rule.omMetricMode === 'ANNUAL_PAYOUT';
    const modeLabel = isAnnualPayout ? 'Annual O&M Payout' : 'O&M Project Cost';
    const reqSummary =
      reqCr !== null && reqCr > 0
        ? `${modeLabel} >= ₹${reqCr} Cr (${rule.title})`
        : rule.title;

    if (reqCr === null || !Number.isFinite(reqCr) || reqCr <= 0) {
      return {
        ...baseItem,
        status: 'CANNOT_CHECK',
        requirementSummary: reqSummary,
        companyEvidenceSummary: 'O&M experience threshold missing or non-positive.',
        reasoning: 'Cannot determine: O&M qualification threshold could not be verified from tender clause.',
        companyEvidenceRefs: [],
      };
    }

    const bundlesToCheck =
      partner !== null && jvPolicy.status === 'PERMITTED' ? [lead, partner] : [lead];

    const matchingRefs: GenericEvaluatedItem['companyEvidenceRefs'] = [];
    let bestVerifiedVal: number | null = null;
    let bestEntityName = lead.companyName;
    let sawAnyVerifiedOmMetric = false;

    for (const bundle of bundlesToCheck) {
      for (const work of bundle.similarWorks || []) {
        if (!work.isVerified) continue;
        if (rule.excludeSubcontracted !== false && work.isSubcontracted) continue;

        const isOmProject =
          (typeof work.omValueCr === 'number' && Number.isFinite(work.omValueCr) && work.omValueCr > 0) ||
          /\b(?:o\s*&\s*m|operation\s*(?:&|and)\s*maintenance)\b/i.test(
            `${work.projectName} ${work.scopeSummary} ${(work.scopeTags || []).join(' ')}`
          );
        if (!isOmProject) continue;

        let metricVal: number | null = null;
        if (isAnnualPayout) {
          // Only use explicitly verified O&M payout value (never substitute total EPC contract value or turnover)
          if (typeof work.omValueCr === 'number' && Number.isFinite(work.omValueCr) && work.omValueCr > 0) {
            metricVal = work.omValueCr;
          }
        } else {
          if (Number.isFinite(work.entityShareValueCr) && work.entityShareValueCr > 0) {
            metricVal = work.entityShareValueCr;
          }
        }

        if (metricVal === null) continue;
        sawAnyVerifiedOmMetric = true;

        if (bestVerifiedVal === null || metricVal > bestVerifiedVal) {
          bestVerifiedVal = metricVal;
          bestEntityName = bundle.companyName;
        }
        if (metricVal >= reqCr) {
          matchingRefs.push({
            recordId: work.recordId,
            label: `${work.projectName} (${bundle.companyName})`,
            sourceDocument: work.sourceDocument,
            sourcePageOrRef: work.sourcePageOrRef,
            verificationStatus: work.verificationStatus,
            valueUsed: `₹${metricVal.toFixed(2)} Cr (${modeLabel})`,
          });
        }
      }
    }

    if (matchingRefs.length > 0) {
      return {
        ...baseItem,
        status: 'PASS',
        requirementSummary: reqSummary,
        companyEvidenceSummary: `${bestEntityName}: verified ${modeLabel} ₹${bestVerifiedVal!.toFixed(2)} Cr >= ₹${reqCr} Cr`,
        reasoning: `Verified single-contract ${modeLabel} (₹${bestVerifiedVal!.toFixed(2)} Cr) satisfies >= ₹${reqCr} Cr.`,
        companyEvidenceRefs: matchingRefs,
      };
    }

    if (!sawAnyVerifiedOmMetric) {
      return {
        ...baseItem,
        status: 'CANNOT_CHECK',
        requirementSummary: reqSummary,
        companyEvidenceSummary: `No verified ${modeLabel} certificate present in company records.`,
        reasoning: `Cannot determine: Verified ${modeLabel} evidence is unavailable; unrelated turnover or general construction value is not substituted.`,
        companyEvidenceRefs: [],
      };
    }

    return {
      ...baseItem,
      status: 'FAIL',
      requirementSummary: reqSummary,
      companyEvidenceSummary: `${bestEntityName}: highest verified ${modeLabel} is ₹${bestVerifiedVal!.toFixed(2)} Cr (below ₹${reqCr} Cr).`,
      reasoning: `Highest verified single-contract ${modeLabel} (₹${bestVerifiedVal!.toFixed(2)} Cr) is below required ₹${reqCr} Cr.`,
      companyEvidenceRefs: [],
    };
  }

  // D4.4.51: Physical quantity / diameter / capacity criteria require explicit matching physical evidence
  if (rule.ruleKind === 'PHYSICAL_QUANTITY') {
    const reqVal = rule.requiredPhysicalValue;
    const reqUnit = String(rule.requiredPhysicalUnit || rule.extractedUnit || '').trim();
    const reqDia = rule.requiredMinDiameterMm ?? null;
    const specSummary =
      reqVal !== null && reqVal !== undefined && Number.isFinite(reqVal)
        ? `${rule.title} (>= ${reqVal}${reqUnit ? ` ${reqUnit}` : ''}${reqDia ? `, dia >= ${reqDia}mm` : ''})`
        : rule.title;

    if (reqVal === null || reqVal === undefined || !Number.isFinite(reqVal) || reqVal <= 0) {
      return {
        ...baseItem,
        status: 'CANNOT_CHECK',
        requirementSummary: specSummary,
        companyEvidenceSummary: 'Physical threshold quantity/unit missing from extracted clause.',
        reasoning: 'Cannot determine: Physical specification threshold is missing or non-positive.',
        companyEvidenceRefs: [],
      };
    }

    const canPoolPartner =
      partner !== null &&
      jvPolicy.status === 'PERMITTED' &&
      jvPolicy.technicalFormula !== 'LEAD_ONLY' &&
      !(jvPolicy.nonPoolableCredentials || []).includes('technical_work_experience');
    const leadWorkIds = new Set(lead.similarWorks.map((w) => w.recordId));
    const candidatePool = canPoolPartner
      ? [...lead.similarWorks, ...partner.similarWorks]
      : [...lead.similarWorks];

    const unitNorm = reqUnit.toLowerCase();
    const textLower = `${rule.title} ${rule.verbatimQuote}`.toLowerCase();
    const isPipeline = /pipe|pipeline/i.test(textLower) || unitNorm === 'km' || unitNorm === 'm';
    const isPumping = /pump|electromechanical/i.test(textLower) || unitNorm === 'kw' || unitNorm === 'mw';
    const isWtp = /water\s*treatment|\bwtp\b/i.test(textLower);
    const isIntake = /intake\s*well|intake\s*structure/i.test(textLower);
    const isStorage = /sump|reservoir|\besr\b|\boht\b/i.test(textLower);

    // D4.4.58: Dedicated pumping machinery / electromechanical kW evaluation with
    // scope-equivalence guard, single-contract enforcement, eligible-period check,
    // JV shareholding treatment, and approved manufacturer MOU alternative route.
    if (isPumping && !isPipeline) {
      const evalYear =
        Number(String(lead.evaluationDateIso || '').slice(0, 4)) || new Date().getFullYear();

      // 1. Parse eligible project period (explicit year range or lookback years)
      let minEligibleYear: number | null = null;
      let maxEligibleYear: number | null = null;
      const fyRangeMatch = textLower.match(
        /(?:from\s*)?(20\d{2})(?:-(\d{2,4}))?\s*(?:to|-|–)\s*(20\d{2})(?:-(\d{2,4}))?/i
      );
      if (fyRangeMatch) {
        minEligibleYear = Number(fyRangeMatch[1]);
        const endStartYear = Number(fyRangeMatch[3]);
        maxEligibleYear = fyRangeMatch[4] ? endStartYear + 1 : endStartYear;
      } else {
        const wordToNum: Record<string, number> = {
          three: 3,
          five: 5,
          seven: 7,
          ten: 10,
        };
        const lookbackMatch = textLower.match(
          /(?:last|preceding|past)\s*(?:0?(\d+)|three|five|seven|ten)\s*(?:financial\s*)?years?/i
        );
        let lookbackYears: number | null = null;
        if (lookbackMatch) {
          if (lookbackMatch[1]) {
            lookbackYears = Number(lookbackMatch[1]);
          } else {
            const word = lookbackMatch[0].match(/three|five|seven|ten/i)?.[0]?.toLowerCase();
            if (word && wordToNum[word]) lookbackYears = wordToNum[word];
          }
        } else if (
          typeof rule.minDurationYears === 'number' &&
          Number.isFinite(rule.minDurationYears) &&
          rule.minDurationYears > 0
        ) {
          lookbackYears = rule.minDurationYears;
        }
        if (lookbackYears !== null && Number.isFinite(lookbackYears) && lookbackYears > 0) {
          minEligibleYear = evalYear - lookbackYears;
          maxEligibleYear = evalYear;
        }
      }

      // 2. Check approved manufacturer MOU alternative route
      const allowsManufacturerMou =
        /\b(?:mou|memorandum\s*of\s*understanding)\b/i.test(textLower) &&
        /\b(?:manufacturer|vendor|oem|pump\s*maker)\b/i.test(textLower);
      const requiresCategoryA =
        /\bcategory\s*['"]?a['"]?\b|\b['"]?a['"]?\s*category\b/i.test(textLower);

      const mouSourceBundles = canPoolPartner && partner ? [lead, partner] : [lead];
      const verifiedMous: VerifiedCredentialBase[] = [];
      const unverifiedMous: VerifiedCredentialBase[] = [];
      const seenMouIds = new Set<string>();

      if (allowsManufacturerMou) {
        for (const bundle of mouSourceBundles) {
          const allCandidates: VerifiedCredentialBase[] = [
            ...bundle.isoAndLicences,
            ...bundle.registrations,
            ...bundle.categoryKnowledge,
            ...bundle.allRecords,
          ];
          for (const rec of allCandidates) {
            if (seenMouIds.has(rec.recordId)) continue;
            const recAny = rec as unknown as Record<string, unknown>;
            const recHay = [
              rec.label,
              rec.sourceDocument,
              rec.sourcePageOrRef,
              rec.notes || '',
              typeof recAny.title === 'string' ? recAny.title : '',
              typeof recAny.issuingBody === 'string' ? recAny.issuingBody : '',
              typeof recAny.domainCategory === 'string' ? recAny.domainCategory : '',
              typeof recAny.registrationCategory === 'string' ? recAny.registrationCategory : '',
            ]
              .join(' ')
              .toLowerCase();

            const isMouRecord =
              /\b(?:mou|memorandum\s*of\s*understanding)\b/i.test(recHay) &&
              /\b(?:pump|manufacturer|vendor|oem|electromechanical)\b/i.test(recHay);
            if (!isMouRecord) continue;

            seenMouIds.add(rec.recordId);
            const isExplicitLowerCategory =
              requiresCategoryA &&
              /\bcategory\s*['"]?[b-z]['"]?\b|\b['"]?[b-z]['"]?\s*category\b/i.test(recHay) &&
              !/\bcategory\s*['"]?a['"]?\b|\b['"]?a['"]?\s*category\b/i.test(recHay);
            if (isExplicitLowerCategory) continue;

            if (rec.isVerified && !rec.isExpired) {
              verifiedMous.push(rec);
            } else {
              unverifiedMous.push(rec);
            }
          }
        }
      }

      // 3. Evaluate candidate single-contract pumping projects
      const tenderRequestsSolarPumping =
        /\bsolar\b|\bphotovoltaic\b|\b(?:pm[- ]?kusum|kusum)\b/i.test(textLower);
      const fullJvCreditAllowed =
        /\b(?:full\s*capacity\s*credit|irrespective\s*of\s*(?:jv\s*)?share)\b/i.test(textLower);

      type PumpingCandidate = {
        work: (typeof candidatePool)[number];
        rawValue: number;
        effectiveValue: number;
        sharePct: number;
        outOfPeriod: boolean;
        scopeStatus: 'VERIFIED_MATCH' | 'UNVERIFIED_SCOPE_EQUIVALENCE';
        scopeNote: string;
      };

      const pumpingCandidates: PumpingCandidate[] = [];
      for (const w of candidatePool) {
        if (!w.isVerified) continue;
        const q = (w.quantities || {}) as Record<string, any>;
        const rawKw = Number(q.pumping_capacity_kw ?? q.capacity_kw ?? NaN);
        if (!Number.isFinite(rawKw)) continue;

        const rawVal = unitNorm === 'mw' ? Number((rawKw / 1000).toFixed(4)) : rawKw;
        const sharePct =
          typeof w.entitySharePct === 'number' &&
          Number.isFinite(w.entitySharePct) &&
          w.entitySharePct > 0 &&
          w.entitySharePct <= 100
            ? w.entitySharePct
            : 100;
        const effectiveVal =
          sharePct < 100 && !fullJvCreditAllowed
            ? Number(((rawVal * sharePct) / 100).toFixed(2))
            : rawVal;

        const compYear =
          typeof w.completionYear === 'number' && Number.isFinite(w.completionYear)
            ? w.completionYear
            : null;
        const outOfPeriod =
          compYear !== null &&
          ((minEligibleYear !== null && compYear < minEligibleYear) ||
            (maxEligibleYear !== null && compYear > maxEligibleYear));

        const projText = `${w.projectName} ${w.projectCategory} ${w.scopeSummary} ${(w.scopeTags || []).join(' ')}`.toLowerCase();
        const isDistributedSolarPumping =
          (/\boff[- ]?grid\b.*\bsolar\b|\bsolar\s*(?:pv|photovoltaic)?\s*water\s*pump|\bpm[- ]?kusum\b|\bkusum\b|\bmini\s*schemes?\b|\bsolar\s*pump/i.test(
            projText
          ) ||
            (typeof q.solar_pumps === 'number' && q.solar_pumps > 0)) &&
          !/\bpumping\s*station\b|\bgrid[- ]?connected\b|\bcentralized\b|\belectromechanical\s*(?:works?|pumping\s*station)\b/i.test(
            projText
          );

        const hasCentralizedElectromechScope =
          Number.isFinite(Number(q.pumping_capacity_kw)) ||
          /\bpumping\s*station\b|\belectromechanical\b|\bpumping\s*machinery\b|\bsubmersible\s*pump|\bcentrifugal\s*pump|\bvertical\s*turbine|\braw\s*water\s*pump|\bclear\s*water\s*pump|\bbooster\s*pump|\brising\s*main/i.test(
            projText
          );

        let scopeStatus: PumpingCandidate['scopeStatus'] = 'VERIFIED_MATCH';
        let scopeNote = '';
        if (isDistributedSolarPumping && !tenderRequestsSolarPumping) {
          scopeStatus = 'UNVERIFIED_SCOPE_EQUIVALENCE';
          scopeNote =
            'Distributed/off-grid solar agricultural pumping capacity cannot be assumed equivalent to centralized water-supply electromechanical pumping machinery without explicit technical equivalence verification.';
        } else if (!hasCentralizedElectromechScope && !tenderRequestsSolarPumping) {
          scopeStatus = 'UNVERIFIED_SCOPE_EQUIVALENCE';
          scopeNote =
            'Project capacity record does not establish centralized electromechanical pumping machinery scope.';
        }

        pumpingCandidates.push({
          work: w,
          rawValue: rawVal,
          effectiveValue: effectiveVal,
          sharePct,
          outOfPeriod,
          scopeStatus,
          scopeNote,
        });
      }

      const toPumpRef = (c: PumpingCandidate): GenericCompanyEvidenceRef => ({
        recordId: c.work.recordId,
        label: c.work.label,
        sourceDocument: c.work.sourceDocument,
        sourcePageOrRef: c.work.sourcePageOrRef,
        verificationStatus: c.work.verificationStatus,
        valueUsed: c.effectiveValue,
      });

      // Decision 1: Verified single-contract centralized pumping match within period & >= threshold
      const qualifyingPumping = pumpingCandidates.filter(
        (c) => c.scopeStatus === 'VERIFIED_MATCH' && !c.outOfPeriod && c.effectiveValue >= reqVal
      );
      if (qualifyingPumping.length > 0) {
        const best = [...qualifyingPumping].sort((a, b) => b.effectiveValue - a.effectiveValue)[0];
        const jvNote =
          best.sharePct < 100 && !fullJvCreditAllowed
            ? ` (${best.rawValue} ${reqUnit} × ${best.sharePct}% JV share = ${best.effectiveValue} ${reqUnit})`
            : '';
        return {
          ...baseItem,
          status: 'PASS',
          requirementSummary: specSummary,
          companyEvidenceSummary: `${best.work.projectId}: ${best.effectiveValue} ${reqUnit}${jvNote} (completed ${best.work.completionYear})`,
          reasoning: `Verified single-contract electromechanical pumping project ${best.work.projectId} (${best.effectiveValue} ${reqUnit}${jvNote}) meets required >= ${reqVal} ${reqUnit} within the eligible period.`,
          companyEvidenceRefs: qualifyingPumping.map(toPumpRef),
        };
      }

      // Decision 2: Verified approved pump manufacturer MOU alternative route
      if (allowsManufacturerMou && verifiedMous.length > 0) {
        const mou = verifiedMous[0];
        return {
          ...baseItem,
          status: 'PASS',
          requirementSummary: specSummary,
          companyEvidenceSummary: `Verified Manufacturer MOU: ${mou.label} (${mou.sourceDocument})`,
          reasoning: `Satisfied via the tender's approved pump manufacturer MOU alternative route using verified record "${mou.label}".`,
          companyEvidenceRefs: verifiedMous.map((m) => ({
            recordId: m.recordId,
            label: m.label,
            sourceDocument: m.sourceDocument,
            sourcePageOrRef: m.sourcePageOrRef,
            verificationStatus: m.verificationStatus,
            valueUsed: m.relevantValue ?? m.label,
          })),
        };
      }

      // Decision 3: Unverified scope-equivalence candidates (e.g. DES-PRJ-01 distributed solar pumps)
      // that numerically reach threshold in-period -> CANNOT_CHECK / NEEDS_REVIEW (do NOT false-PASS or auto-FAIL)
      const scopeReviewCandidates = pumpingCandidates.filter(
        (c) =>
          c.scopeStatus === 'UNVERIFIED_SCOPE_EQUIVALENCE' &&
          !c.outOfPeriod &&
          c.effectiveValue >= reqVal
      );
      if (scopeReviewCandidates.length > 0) {
        const top = [...scopeReviewCandidates].sort((a, b) => b.effectiveValue - a.effectiveValue)[0];
        const jvDetail =
          top.sharePct < 100 && !fullJvCreditAllowed
            ? ` (${top.rawValue} ${reqUnit} total; ${top.sharePct}% JV share = ${top.effectiveValue} ${reqUnit})`
            : '';
        const mouSuffix = allowsManufacturerMou
          ? unverifiedMous.length > 0
            ? ' An unverified/expired manufacturer MOU is present and cannot grant PASS without verification.'
            : ' No verified approved pump manufacturer MOU is currently on file; bidder may alternatively satisfy this clause via an eligible manufacturer MOU.'
          : '';
        return {
          ...baseItem,
          status: 'CANNOT_CHECK',
          requirementSummary: specSummary,
          companyEvidenceSummary: `${top.work.projectId}: ${top.effectiveValue} ${reqUnit}${jvDetail} — scope equivalence unverified (${top.work.projectCategory}).`,
          reasoning: `NEEDS REVIEW: ${top.scopeNote}${mouSuffix}`,
          companyEvidenceRefs: scopeReviewCandidates.map(toPumpRef),
        };
      }

      // Decision 4: Unverified/expired manufacturer MOU present when no centralized project qualifies
      if (allowsManufacturerMou && unverifiedMous.length > 0) {
        return {
          ...baseItem,
          status: 'CANNOT_CHECK',
          requirementSummary: specSummary,
          companyEvidenceSummary: `Manufacturer MOU "${unverifiedMous[0].label}" is ${unverifiedMous[0].verificationStatus} and cannot establish PASS.`,
          reasoning:
            'Cannot determine: Approved pump manufacturer MOU is unverified or expired; verified MOU or qualifying centralized electromechanical pumping project is required.',
          companyEvidenceRefs: unverifiedMous.map((m) => ({
            recordId: m.recordId,
            label: m.label,
            sourceDocument: m.sourceDocument,
            sourcePageOrRef: m.sourcePageOrRef,
            verificationStatus: m.verificationStatus,
            valueUsed: m.relevantValue ?? m.label,
          })),
        };
      }

      // Decision 5: Verified centralized pumping candidates exist, but fail on capacity,
      // single-contract non-summation, JV shareholding, or eligible period -> genuine FAIL
      const verifiedScopeCandidates = pumpingCandidates.filter(
        (c) => c.scopeStatus === 'VERIFIED_MATCH'
      );
      if (verifiedScopeCandidates.length > 0) {
        const inPeriod = verifiedScopeCandidates.filter((c) => !c.outOfPeriod);
        const mouNote = allowsManufacturerMou
          ? ' No verified approved pump manufacturer MOU is on file (alternative MOU route remains available prior to bid submission).'
          : '';

        if (inPeriod.length === 0) {
          const latest = [...verifiedScopeCandidates].sort(
            (a, b) => (b.work.completionYear || 0) - (a.work.completionYear || 0)
          )[0];
          return {
            ...baseItem,
            status: 'FAIL',
            requirementSummary: specSummary,
            companyEvidenceSummary: `${latest.work.projectId}: ${latest.effectiveValue} ${reqUnit} completed in ${latest.work.completionYear} (outside eligible period ${minEligibleYear}–${maxEligibleYear}).`,
            reasoning: `Verified pumping project ${latest.work.projectId} (${latest.work.completionYear}) falls outside the required eligible period (${minEligibleYear}–${maxEligibleYear}).${mouNote}`,
            companyEvidenceRefs: verifiedScopeCandidates.map(toPumpRef),
          };
        }

        const best = [...inPeriod].sort((a, b) => b.effectiveValue - a.effectiveValue)[0];
        const sumEffective = Number(
          inPeriod.reduce((acc, c) => acc + c.effectiveValue, 0).toFixed(2)
        );
        const jvShortfall =
          best.sharePct < 100 && !fullJvCreditAllowed && best.rawValue >= reqVal && best.effectiveValue < reqVal;
        const multiContractNote =
          inPeriod.length > 1 && sumEffective >= reqVal
            ? ` Multiple contracts (${inPeriod.length} projects summing to ${sumEffective} ${reqUnit}) cannot be summed under a single-contract requirement.`
            : '';
        const jvReason = jvShortfall
          ? ` Full contract capacity (${best.rawValue} ${reqUnit}) is reduced by ${best.sharePct}% JV shareholding to ${best.effectiveValue} ${reqUnit}, which is below ${reqVal} ${reqUnit}.`
          : '';

        return {
          ...baseItem,
          status: 'FAIL',
          requirementSummary: specSummary,
          companyEvidenceSummary: `Best single in-period contract ${best.work.projectId}: ${best.effectiveValue} ${reqUnit}${best.sharePct < 100 && !fullJvCreditAllowed ? ` (${best.rawValue} ${reqUnit} × ${best.sharePct}% JV share)` : ''}`,
          reasoning: `Verified single-contract pumping capacity (${best.effectiveValue} ${reqUnit}) is below required >= ${reqVal} ${reqUnit}.${jvReason}${multiContractNote}${mouNote}`,
          companyEvidenceRefs: inPeriod.map(toPumpRef),
        };
      }

      // Decision 6: No matching verified pumping capacity or MOU evidence -> CANNOT_CHECK
      const mouMissingNote = allowsManufacturerMou
        ? ' No verified approved pump manufacturer MOU is present in company evidence.'
        : '';
      return {
        ...baseItem,
        status: 'CANNOT_CHECK',
        requirementSummary: specSummary,
        companyEvidenceSummary: `No verified electromechanical pumping machinery project (${reqUnit || 'kW'}) or eligible manufacturer MOU found.`,
        reasoning: `Cannot determine: Pumping machinery qualification cannot PASS without verified qualifying single-contract electromechanical capacity.${mouMissingNote}`,
        companyEvidenceRefs: [],
      };
    }

    const measuredCandidates: Array<{
      work: typeof candidatePool[number];
      rawValue: number;
      measuredValue: number;
      sharePct: number;
      diameterOk: boolean;
      ownerRole: 'LEAD' | 'PARTNER';
      ownerName: string;
    }> = [];
    const fullJvCreditAllowedPhysical =
      /\b(?:full\s*capacity\s*credit|irrespective\s*of\s*(?:jv\s*)?share)\b/i.test(textLower);

    for (const w of candidatePool) {
      if (!w.isVerified) continue;
      const q = (w.quantities || {}) as Record<string, any>;
      let rawVal: number | null = null;
      let diaOk = true;

      if (isPipeline) {
        const lenKm = Number(q.metallic_pipeline_km ?? q.pipeline_length_km ?? q.pipe_length_km ?? NaN);
        const lenM = Number(q.pipeline_length_m ?? q.pipe_length_m ?? NaN);
        if (unitNorm === 'km' && Number.isFinite(lenKm)) rawVal = lenKm;
        else if (unitNorm === 'km' && Number.isFinite(lenM)) rawVal = Number((lenM / 1000).toFixed(3));
        else if (unitNorm === 'm' && Number.isFinite(lenM)) rawVal = lenM;
        else if (unitNorm === 'm' && Number.isFinite(lenKm)) rawVal = Number((lenKm * 1000).toFixed(2));
        if (reqDia !== null) {
          const maxDia = Number(q.max_diameter_mm ?? q.pipe_diameter_mm ?? q.diameter_mm ?? NaN);
          diaOk = Number.isFinite(maxDia) && maxDia >= reqDia;
        }
        // GA-Infra-14: Generically inspect descriptive pipeline quantity keys (e.g. *_pipe_*_m, *_pipe_*_km)
        // when canonical keys are absent, preserving diameter bounds encoded in key names (e.g. 500_1200mm, 700mm).
        if (rawVal === null || !Number.isFinite(rawVal)) {
          let bestGenericVal: number | null = null;
          let bestGenericDiaOk = false;
          for (const [k, v] of Object.entries(q)) {
            const num = Number(v);
            if (!Number.isFinite(num) || num <= 0) continue;
            if (!/(?:pipe|pipeline|rising_main)/i.test(k)) continue;
            const isKeyKm = /_km$/i.test(k);
            const isKeyM = /_m$/i.test(k);
            if (!isKeyKm && !isKeyM) continue;
            const converted =
              unitNorm === 'm'
                ? isKeyKm
                  ? Number((num * 1000).toFixed(2))
                  : num
                : unitNorm === 'km'
                  ? isKeyM
                    ? Number((num / 1000).toFixed(3))
                    : num
                  : null;
            if (converted === null) continue;
            const diaMatches = Array.from(k.matchAll(/(\d{2,4})(?:_(\d{2,4}))?mm/gi));
            // If diameter is required and this descriptive key does not state a diameter, skip rather than falsely FAILing
            if (reqDia !== null && diaMatches.length === 0) continue;
            const minKeyDia = diaMatches.reduce((mn, m) => {
              const d1 = Number(m[1] || 0);
              const d2 = m[2] ? Number(m[2]) : d1;
              const bucketMin = Math.min(d1, d2);
              return mn === null ? bucketMin : Math.min(mn, bucketMin);
            }, null as number | null);
            const keyDiaOk = reqDia === null ? true : minKeyDia !== null && minKeyDia >= reqDia;
            if (
              bestGenericVal === null ||
              (keyDiaOk && !bestGenericDiaOk) ||
              (keyDiaOk === bestGenericDiaOk && converted > bestGenericVal)
            ) {
              bestGenericVal = converted;
              bestGenericDiaOk = keyDiaOk;
            }
          }
          if (bestGenericVal !== null) {
            rawVal = bestGenericVal;
            diaOk = bestGenericDiaOk;
          }
        }
      } else if (isPumping) {
        const kw = Number(q.pumping_capacity_kw ?? q.capacity_kw ?? NaN);
        if (Number.isFinite(kw)) rawVal = unitNorm === 'mw' ? kw / 1000 : kw;
      } else if (isWtp) {
        const mld = Number(q.wtp_capacity_mld ?? NaN);
        if (Number.isFinite(mld)) rawVal = mld;
      } else if (isIntake) {
        const mld = Number(q.intake_well_mld ?? NaN);
        if (Number.isFinite(mld)) rawVal = mld;
      } else if (isStorage) {
        const ml = Number(q.storage_capacity_ml ?? q.sump_capacity_ml ?? q.esr_capacity_ml ?? NaN);
        if (Number.isFinite(ml)) rawVal = ml;
      }

      if (rawVal !== null && Number.isFinite(rawVal)) {
        // Clause 34: Count ONLY the member's attributable portion for previous-JV projects
        const sharePct =
          typeof w.entitySharePct === 'number' &&
          Number.isFinite(w.entitySharePct) &&
          w.entitySharePct > 0 &&
          w.entitySharePct <= 100
            ? w.entitySharePct
            : 100;
        const effectiveVal =
          sharePct < 100 && !fullJvCreditAllowedPhysical
            ? Number(((rawVal * sharePct) / 100).toFixed(2))
            : rawVal;
        const isLeadWork = leadWorkIds.has(w.recordId);
        measuredCandidates.push({
          work: w,
          rawValue: rawVal,
          measuredValue: effectiveVal,
          sharePct,
          diameterOk: diaOk,
          ownerRole: isLeadWork ? 'LEAD' : 'PARTNER',
          ownerName: isLeadWork ? lead.companyName : (partner?.companyName || 'JV Partner'),
        });
      }
    }

    // Clause 3.8(g) & Clause 34(j): Either JV member must INDIVIDUALLY fulfil full physical minimum
    // (NEVER sum partial physical quantities across two JV members).
    const qualifying = measuredCandidates.filter((c) => c.diameterOk && c.measuredValue >= reqVal);
    if (qualifying.length > 0) {
      const winner = [...qualifying].sort((a, b) => b.measuredValue - a.measuredValue)[0];
      const shareSuffix =
        winner.sharePct < 100 && !fullJvCreditAllowedPhysical
          ? ` (${winner.rawValue} ${reqUnit} × ${winner.sharePct}% previous JV share = ${winner.measuredValue} ${reqUnit})`
          : '';
      const jvOwnerPrefix =
        canPoolPartner || partnerMissingInCombined
          ? `Satisfied individually by ${winner.ownerRole === 'LEAD' ? 'Lead member' : 'JV Partner'} (${winner.ownerName}) — `
          : '';
      return {
        ...baseItem,
        status: 'PASS',
        requirementSummary: specSummary,
        companyEvidenceSummary: qualifying
          .map(
            (c) =>
              `${canPoolPartner ? `[${c.ownerRole}: ${c.ownerName}] ` : ''}${c.work.projectId}: ${c.measuredValue} ${reqUnit}${c.sharePct < 100 && !fullJvCreditAllowedPhysical ? ` (${c.sharePct}% prev JV share)` : ''}`
          )
          .join('; '),
        reasoning: `${jvOwnerPrefix}Verified project physical quantity (${winner.measuredValue} ${reqUnit}${shareSuffix}) independently meets required >= ${reqVal} ${reqUnit}${reqDia ? ` with diameter >= ${reqDia}mm` : ''}.`,
        companyEvidenceRefs: qualifying.map((c) => ({
          recordId: c.work.recordId,
          label: c.work.label,
          sourceDocument: c.work.sourceDocument,
          sourcePageOrRef: c.work.sourcePageOrRef,
          verificationStatus: c.work.verificationStatus,
          valueUsed: c.measuredValue,
        })),
      };
    }

    if (partnerMissingInCombined) {
      return {
        ...baseItem,
        status: 'CANNOT_CHECK',
        requirementSummary: specSummary,
        companyEvidenceSummary:
          measuredCandidates.length > 0
            ? `Lead (${lead.companyName}) best: ${measuredCandidates[0].measuredValue} ${reqUnit} (< ${reqVal} ${reqUnit}); Partner physical records missing.`
            : `Lead (${lead.companyName}) has no qualifying ${reqUnit || 'physical'} record; Partner physical records missing.`,
        reasoning:
          'Cannot determine JV physical criterion: Lead does not independently meet the full threshold, and selected JV partner has no verified company records to check whether the partner independently satisfies it.',
        companyEvidenceRefs: measuredCandidates.map((c) => ({
          recordId: c.work.recordId,
          label: c.work.label,
          sourceDocument: c.work.sourceDocument,
          sourcePageOrRef: c.work.sourcePageOrRef,
          verificationStatus: c.work.verificationStatus,
          valueUsed: c.measuredValue,
        })),
      };
    }

    if (measuredCandidates.length > 0) {
      const sorted = [...measuredCandidates].sort((a, b) => b.measuredValue - a.measuredValue);
      const best = sorted[0];
      const leadBest = sorted.find((c) => c.ownerRole === 'LEAD' && c.diameterOk);
      const partnerBest = sorted.find((c) => c.ownerRole === 'PARTNER' && c.diameterOk);
      const crossMemberSum =
        canPoolPartner && leadBest && partnerBest
          ? Number((leadBest.measuredValue + partnerBest.measuredValue).toFixed(2))
          : null;
      const nonSummationNote =
        crossMemberSum !== null && crossMemberSum >= reqVal
          ? ` Partial physical quantities from JV members (Lead: ${leadBest!.measuredValue} ${reqUnit} + Partner: ${partnerBest!.measuredValue} ${reqUnit} = ${crossMemberSum} ${reqUnit}) cannot be summed; either member must individually meet >= ${reqVal} ${reqUnit}.`
          : '';
      const prevJvNote =
        best.sharePct < 100 && !fullJvCreditAllowedPhysical && best.rawValue >= reqVal && best.measuredValue < reqVal
          ? ` Previous JV project (${best.rawValue} ${reqUnit}) counts only the member's attributable ${best.sharePct}% share (${best.measuredValue} ${reqUnit}).`
          : '';
      return {
        ...baseItem,
        status: 'FAIL',
        requirementSummary: specSummary,
        companyEvidenceSummary: `Best verified single-member project ${canPoolPartner ? `[${best.ownerRole}: ${best.ownerName}] ` : ''}${best.work.projectId}: ${best.measuredValue} ${reqUnit}${!best.diameterOk ? ' (diameter requirement not met)' : ''}`,
        reasoning: `Verified physical execution (${best.measuredValue} ${reqUnit}) does not individually meet required >= ${reqVal} ${reqUnit}${reqDia ? ` (dia >= ${reqDia}mm)` : ''}.${prevJvNote}${nonSummationNote}`,
        companyEvidenceRefs: measuredCandidates.map((c) => ({
          recordId: c.work.recordId,
          label: c.work.label,
          sourceDocument: c.work.sourceDocument,
          sourcePageOrRef: c.work.sourcePageOrRef,
          verificationStatus: c.work.verificationStatus,
          valueUsed: c.measuredValue,
        })),
      };
    }

    return {
      ...baseItem,
      status: 'CANNOT_CHECK',
      requirementSummary: specSummary,
      companyEvidenceSummary: `No verified project record contains matching ${reqUnit || 'physical'} quantity${reqDia ? ` (>= ${reqDia}mm)` : ''} measurements.`,
      reasoning: 'Cannot determine: Physical technical criterion cannot PASS without verified matching physical quantity, diameter, and unit evidence.',
      companyEvidenceRefs: [],
    };
  }

  // D4.4.51: Years-in-business evaluated from verified incorporation year (CIN), never from an unrelated electrical licence
  if (rule.ruleKind === 'YEARS_IN_BUSINESS') {
    const minYears = rule.minExperienceYears ?? (typeof rule.extractedValue === 'number' ? rule.extractedValue : null);
    const cinVal = String(lead.identifiers?.cin || '');
    const companyNameVal = lead.companyName || 'Lead Company';
    const cinMatch = cinVal.match(/^[A-Z]\d{5}[A-Z]{2}(\d{4})[A-Z]{3}\d{6}$/i);
    const incYear = cinMatch ? Number(cinMatch[1]) : null;
    const evalYear = Number(String(lead.evaluationDateIso || '').slice(0, 4)) || new Date().getFullYear();

    if (minYears === null || !Number.isFinite(minYears) || minYears <= 0 || incYear === null) {
      return {
        ...baseItem,
        status: 'CANNOT_CHECK',
        requirementSummary: minYears ? `Minimum ${minYears} years in business` : rule.title,
        companyEvidenceSummary: incYear ? `Incorporated ${incYear} (CIN: ${cinVal})` : 'Verified incorporation year unavailable.',
        reasoning: 'Cannot determine: Missing verified incorporation year or minimum years-in-business threshold.',
        companyEvidenceRefs: [],
      };
    }

    const yearsActive = evalYear - incYear;
    const passed = yearsActive >= minYears;
    return {
      ...baseItem,
      status: passed ? 'PASS' : 'FAIL',
      requirementSummary: `Minimum ${minYears} years in business`,
      companyEvidenceSummary: `${companyNameVal} incorporated ${incYear} (CIN: ${cinVal}) — ${yearsActive} years as of ${evalYear}`,
      reasoning: passed
        ? `Verified incorporation year ${incYear} (${yearsActive} years) satisfies >= ${minYears} years standing.`
        : `Verified incorporation year ${incYear} (${yearsActive} years) is below required ${minYears} years.`,
      companyEvidenceRefs: [
        {
          recordId: `${lead.companyId}:CIN`,
          label: `Corporate Identity Number (${cinVal})`,
          sourceDocument: lead.identifiers.sourceDocument,
          sourcePageOrRef: lead.identifiers.sourcePageOrRef,
          verificationStatus: lead.identifiers.verificationStatus,
          valueUsed: `${incYear} (${yearsActive} yrs)`,
        },
      ],
    };
  }

  if (rule.ruleKind === 'WORK_COMPLETION_CERT_AUTHORITY') {
    const allCerts = lead.workOrdersAndCertificates || [];
    const verifiedCerts = allCerts.filter((c) => c.isVerified && !c.isScannedUnverified);
    const certRefs: GenericCompanyEvidenceRef[] = verifiedCerts.map((c) => ({
      recordId: c.recordId,
      label: `${c.projectId}: ${c.projectName} (${c.certificateRef})`,
      sourceDocument: c.sourceDocument,
      sourcePageOrRef: c.sourcePageOrRef,
      verificationStatus: c.verificationStatus,
      valueUsed: c.certifiedValueCr,
    }));

    if (verifiedCerts.length === 0) {
      return {
        ...baseItem,
        status: 'CANNOT_CHECK',
        requirementSummary: rule.title,
        companyEvidenceSummary: 'No verified work completion certificates found in company register.',
        reasoning: 'Cannot confirm certificate signatory authority without verified work completion certificates.',
        companyEvidenceRefs: [],
      };
    }

    if (rule.requiredIssuingAuthorityRank === 'EXECUTIVE_ENGINEER_OR_ABOVE') {
      const rankProven = lead.similarWorks.filter(
        (w) =>
          w.isVerified &&
          Boolean(w.issuingAuthorityRank) &&
          /executive\s*engineer|superintending\s*engineer|chief\s*engineer|\bee\b|\bse\b|\bce\b/i.test(
            w.issuingAuthorityRank || ''
          )
      );
      const explicitlyBelowRank = lead.similarWorks.filter(
        (w) =>
          w.isVerified &&
          Boolean(w.issuingAuthorityRank) &&
          /private|junior|sub-?engineer|below/i.test(w.issuingAuthorityRank || '')
      );
      if (rankProven.length > 0) {
        return {
          ...baseItem,
          status: 'PASS',
          requirementSummary: rule.title,
          companyEvidenceSummary: `${rankProven.length} verified certificate(s) explicitly issued by Executive Engineer or above.`,
          reasoning: 'Verified work completion certificate(s) confirm Executive Engineer or higher signatory rank.',
          companyEvidenceRefs: certRefs,
        };
      }
      if (explicitlyBelowRank.length > 0 && explicitlyBelowRank.length === verifiedCerts.length) {
        return {
          ...baseItem,
          status: 'FAIL',
          requirementSummary: rule.title,
          companyEvidenceSummary: 'All available certificates are from below Executive Engineer / private entities.',
          reasoning: 'No verified certificate meets the Executive Engineer or above signatory authority requirement.',
          companyEvidenceRefs: certRefs,
        };
      }
      return {
        ...baseItem,
        status: 'CANNOT_CHECK',
        requirementSummary: rule.title,
        companyEvidenceSummary: `${verifiedCerts.length} verified govt/municipal work certificate(s) on file; signatory officer rank not recorded in structured metadata.`,
        reasoning:
          'Verified work completion certificates exist in Company Master, but signatory officer rank (Executive Engineer or above) is not recorded in structured metadata — manual signatory verification required.',
        companyEvidenceRefs: certRefs,
      };
    }

    return {
      ...baseItem,
      status: 'PASS',
      requirementSummary: rule.title,
      companyEvidenceSummary: `${verifiedCerts.length} verified govt/municipal work completion certificate(s) available.`,
      reasoning: 'Verified work completion certificates from government/municipal authorities available on file.',
      companyEvidenceRefs: certRefs,
    };
  }

  if (rule.ruleKind === 'SIMILAR_WORK') {
    const canPoolPartner =
      partner !== null &&
      jvPolicy.status === 'PERMITTED' &&
      jvPolicy.technicalFormula !== 'LEAD_ONLY' &&
      !(jvPolicy.nonPoolableCredentials || []).includes('technical_work_experience');

    const candidatePool = canPoolPartner
      ? [...lead.similarWorks, ...partner.similarWorks]
      : [...lead.similarWorks];

    const scopeMatched = candidatePool.filter((w) => projectMatchesKeywords(w, rule.requiredKeywords));

    // Default to excluding subcontracted experience unless explicitly permitted (excludeSubcontracted === false)
    const shouldExcludeSubcontracted = rule.excludeSubcontracted !== false;
    const nonSubcontracted = shouldExcludeSubcontracted
      ? scopeMatched.filter((w) => !w.isSubcontracted)
      : scopeMatched;

    // Apply Govt / PSU / Executive Engineer issuing authority rank check
    const authorityExcluded: typeof nonSubcontracted = [];
    const authorityEligible = nonSubcontracted.filter((w) => {
      const rankAndClient = `${w.issuingAuthorityRank || ''} ${w.client || ''} ${w.sourcePageOrRef || ''}`;
      if (rule.requiredIssuingAuthorityRank === 'EXECUTIVE_ENGINEER_OR_ABOVE') {
        if (/private|junior|sub-?engineer|below/i.test(rankAndClient)) {
          authorityExcluded.push(w);
          return false;
        }
      }
      if (rule.requiredIssuingAuthorityRank === 'GOVT_OR_PSU') {
        if (/private/i.test(rankAndClient)) {
          authorityExcluded.push(w);
          return false;
        }
      }
      return true;
    });

    const verifiedEligible = authorityEligible.filter((w) => w.isVerified);
    const unverifiedEligible = authorityEligible.filter((w) => !w.isVerified);

    // GA-Infra-14: Never falsely FAIL a SIMILAR_WORK clause when its monetary/percentage threshold
    // is undefined in the tender clause (e.g. generic ITB substantial-completion definitions).
    if (
      (rule.minWorkValueCr === null || rule.minWorkValueCr === undefined) &&
      /\b(?:percentage\s+of\s+(?:the\s+)?(?:estimated|value|contract|project)|90\s*%\s*financial\s+completion|substantially\s+completed)\b/i.test(
        `${rule.title} ${rule.verbatimQuote}`
      )
    ) {
      return {
        ...baseItem,
        status: 'CANNOT_CHECK',
        requirementSummary: rule.title,
        companyEvidenceSummary: `Verified projects available (${verifiedEligible.length}), but tender clause does not define a specific monetary/percentage threshold or substantial-completion verification.`,
        reasoning:
          'Cannot determine: Tender similar-work percentage threshold is undefined in this clause (never coerced to FAIL).',
        companyEvidenceRefs: [],
      };
    }

    const minVal = rule.minWorkValueCr ?? 0;
    const minCount = rule.minWorksCount ?? 1;

    const filterByWorkThreshold = (w: typeof verifiedEligible[number]) => {
      const valueOk = minVal <= 0 || w.entityShareValueCr >= minVal;
      let durationOk = true;
      if (rule.minDurationYears && rule.minDurationYears > 0) {
        let durYears = Number(w.quantities?.om_period_years ?? w.quantities?.duration_years ?? NaN);
        if (!Number.isFinite(durYears)) {
          const durMatch = `${w.projectName} ${w.scopeSummary}`.match(
            /(\d+(?:\.\d+)?)\s*(?:years?|yrs?)\s*(?:of\s*)?(?:o\s*&\s*m|operation|maintenance|contract|duration)/i
          );
          durYears = durMatch ? Number(durMatch[1]) : 1;
        }
        durationOk = durYears >= rule.minDurationYears;
      }
      return valueOk && durationOk;
    };

    const passingVerified = verifiedEligible.filter(filterByWorkThreshold);
    const refs: GenericCompanyEvidenceRef[] = passingVerified.map((w) => ({
      recordId: w.recordId,
      label: w.label,
      sourceDocument: w.sourceDocument,
      sourcePageOrRef: w.sourcePageOrRef,
      verificationStatus: w.verificationStatus,
      valueUsed: w.entityShareValueCr,
    }));

    if (rule.similarWorkMode === 'CUMULATIVE_VALUE') {
      const sumCr = Number(verifiedEligible.reduce((s, w) => s + w.entityShareValueCr, 0).toFixed(2));
      const unverifiedSumCr = Number(unverifiedEligible.reduce((s, w) => s + w.entityShareValueCr, 0).toFixed(2));
      if (sumCr >= minVal) {
        return {
          ...baseItem,
          status: 'PASS',
          requirementSummary: `Cumulative similar works >= ₹${minVal} Cr`,
          companyEvidenceSummary: `Verified cumulative value: ₹${sumCr} Cr across ${verifiedEligible.length} project(s).`,
          reasoning: `Verified non-subcontracted works total ₹${sumCr} Cr (>= ₹${minVal} Cr).`,
          companyEvidenceRefs: verifiedEligible.map((w) => ({
            recordId: w.recordId,
            label: w.label,
            sourceDocument: w.sourceDocument,
            sourcePageOrRef: w.sourcePageOrRef,
            verificationStatus: w.verificationStatus,
            valueUsed: w.entityShareValueCr,
          })),
        };
      }
      if (sumCr + unverifiedSumCr >= minVal && unverifiedEligible.length > 0) {
        return {
          ...baseItem,
          status: 'CANNOT_CHECK',
          requirementSummary: `Cumulative similar works >= ₹${minVal} Cr`,
          companyEvidenceSummary: `Verified: ₹${sumCr} Cr; Unverified certificates: ₹${unverifiedSumCr} Cr (${unverifiedEligible.map((u) => u.projectId).join(', ')})`,
          reasoning: 'PASS blocked: Qualification depends on unverified work certificate(s).',
          companyEvidenceRefs: unverifiedEligible.map((u) => ({
            recordId: u.recordId,
            label: u.label,
            sourceDocument: u.sourceDocument,
            sourcePageOrRef: u.sourcePageOrRef,
            verificationStatus: u.verificationStatus,
            valueUsed: u.entityShareValueCr,
          })),
        };
      }
    }

    if (passingVerified.length >= minCount) {
      return {
        ...baseItem,
        status: 'PASS',
        requirementSummary: `${minCount} similar work(s)${minVal > 0 ? ` >= ₹${minVal} Cr` : ''}`,
        companyEvidenceSummary: `${passingVerified.map((w) => `${w.projectId} (₹${w.entityShareValueCr} Cr, ${w.sourcePageOrRef})`).join('; ')}`,
        reasoning: `Matched ${passingVerified.length} verified project(s) excluding subcontracted works.`,
        companyEvidenceRefs: refs,
      };
    }

    // Check if an unverified certificate would satisfy the rule — MUST return CANNOT_CHECK, never PASS!
    const potentialUnverified = unverifiedEligible.filter(filterByWorkThreshold);
    if (passingVerified.length + potentialUnverified.length >= minCount && potentialUnverified.length > 0) {
      return {
        ...baseItem,
        status: 'CANNOT_CHECK',
        requirementSummary: `${minCount} similar work(s)${minVal > 0 ? ` >= ₹${minVal} Cr` : ''}`,
        companyEvidenceSummary: `Found ${potentialUnverified.length} matching UNVERIFIED work record(s): ${potentialUnverified.map((u) => `${u.projectId} (${u.verificationStatus})`).join(', ')}`,
        reasoning: `Cannot grant PASS from unverified/scanned completion certificate (${potentialUnverified.map((u) => u.sourcePageOrRef).join(', ')}).`,
        companyEvidenceRefs: potentialUnverified.map((u) => ({
          recordId: u.recordId,
          label: u.label,
          sourceDocument: u.sourceDocument,
          sourcePageOrRef: u.sourcePageOrRef,
          verificationStatus: u.verificationStatus,
          valueUsed: u.entityShareValueCr,
        })),
      };
    }

    // Check if failed due to subcontractor or issuing authority exclusion
    const subcontractedOnly = scopeMatched.filter((w) => w.isSubcontracted && filterByWorkThreshold(w));
    const authRejectedOnly = authorityExcluded.filter(filterByWorkThreshold);
    const exclusionDetail =
      subcontractedOnly.length > 0
        ? `Excluded ${subcontractedOnly.length} subcontracted project(s) (${subcontractedOnly.map((s) => s.projectId).join(', ')}).`
        : authRejectedOnly.length > 0
          ? `Excluded ${authRejectedOnly.length} project(s) not meeting required issuing authority (${authRejectedOnly.map((a) => a.projectId).join(', ')}).`
          : `Verified matching works meeting criteria: ${passingVerified.length}/${minCount}.`;
    const exclusionReason =
      subcontractedOnly.length > 0
        ? 'Subcontracted experience is excluded unless explicitly permitted by tender.'
        : authRejectedOnly.length > 0
          ? `Projects excluded due to issuing authority rule (${rule.requiredIssuingAuthorityRank}).`
          : `Verified qualifying works (${passingVerified.length}) below required count (${minCount}).`;

    return {
      ...baseItem,
      status: 'FAIL',
      requirementSummary: `${minCount} similar work(s)${minVal > 0 ? ` >= ₹${minVal} Cr` : ''}`,
      companyEvidenceSummary: exclusionDetail,
      reasoning: exclusionReason,
      companyEvidenceRefs: refs,
    };
  }

  if (rule.ruleKind === 'REGISTRATION') {
    const kw = (rule.requiredKeywords || []).map((k) => k.toLowerCase());
    const classKw = (rule.requiredClassTokens || []).map((c) => c.toLowerCase());
    const matches = lead.registrations.filter((r) => {
      const text = `${r.authority} ${r.registrationClass} ${r.registrationCategory}`.toLowerCase();
      const kwOk = kw.length === 0 || kw.some((k) => text.includes(k));
      const clsOk = classKw.length === 0 || classKw.some((c) => text.includes(c));
      return kwOk && clsOk;
    });

    const verifiedActive = matches.filter((m) => m.isVerified && !m.isExpired);
    if (verifiedActive.length > 0) {
      return {
        ...baseItem,
        status: 'PASS',
        requirementSummary: rule.title,
        companyEvidenceSummary: verifiedActive.map((m) => `${m.authority} ${m.registrationClass} (${m.validUpto})`).join('; '),
        reasoning: `Active verified registration satisfies tender requirement.`,
        companyEvidenceRefs: verifiedActive.map((m) => toCompanyEvidenceRef(m, m.registrationClass)),
      };
    }

    const expiredMatch = matches.find((m) => m.verificationStatus === 'EXPIRED' || m.isExpired);
    if (expiredMatch) {
      return {
        ...baseItem,
        status: 'FAIL',
        requirementSummary: rule.title,
        companyEvidenceSummary: `${expiredMatch.label} — EXPIRED (${expiredMatch.notes || expiredMatch.validUpto})`,
        reasoning: `Registration ${expiredMatch.label} is EXPIRED as of ${lead.evaluationDateIso}.`,
        companyEvidenceRefs: [toCompanyEvidenceRef(expiredMatch, expiredMatch.validUpto)],
      };
    }

    const unverifiedMatch = matches.find((m) => !m.isVerified);
    if (unverifiedMatch) {
      return {
        ...baseItem,
        status: 'CANNOT_CHECK',
        requirementSummary: rule.title,
        companyEvidenceSummary: `${unverifiedMatch.label} — ${unverifiedMatch.verificationStatus}`,
        reasoning: `Registration verification status is ${unverifiedMatch.verificationStatus}.`,
        companyEvidenceRefs: [toCompanyEvidenceRef(unverifiedMatch, unverifiedMatch.registrationClass)],
      };
    }

    return {
      ...baseItem,
      status: 'CANNOT_CHECK',
      requirementSummary: rule.title,
      companyEvidenceSummary: 'Missing registration certificate in verified company register.',
      reasoning: `Cannot determine: no verified registration entry matching [${(rule.requiredKeywords || []).join(', ')}].`,
      companyEvidenceRefs: [],
    };
  }

  if (rule.ruleKind === 'ISO_OR_LICENCE') {
    const kw = (rule.requiredKeywords || []).map((k) => k.toLowerCase());
    const matches = lead.isoAndLicences.filter((l) => {
      const text = `${l.title} ${l.issuingBody} ${l.licenceClass}`.toLowerCase();
      return kw.length === 0 || kw.some((k) => text.includes(k));
    });

    const verifiedActive = matches.filter((m) => m.isVerified && !m.isExpired);
    if (verifiedActive.length > 0) {
      return {
        ...baseItem,
        status: 'PASS',
        requirementSummary: rule.title,
        companyEvidenceSummary: verifiedActive.map((m) => `${m.title} (${m.validUpto})`).join('; '),
        reasoning: `Active verified certificate/licence matches tender requirement.`,
        companyEvidenceRefs: verifiedActive.map((m) => toCompanyEvidenceRef(m, m.licenceClass)),
      };
    }

    const expiredMatch = matches.find((m) => m.verificationStatus === 'EXPIRED' || m.isExpired);
    if (expiredMatch) {
      return {
        ...baseItem,
        status: 'FAIL',
        requirementSummary: rule.title,
        companyEvidenceSummary: `${expiredMatch.title} — EXPIRED (${expiredMatch.notes || expiredMatch.validUpto})`,
        reasoning: `Certificate "${expiredMatch.title}" is EXPIRED as of ${lead.evaluationDateIso}.`,
        companyEvidenceRefs: [toCompanyEvidenceRef(expiredMatch, expiredMatch.validUpto)],
      };
    }

    const unverifiedMatch = matches.find((m) => !m.isVerified);
    if (unverifiedMatch) {
      return {
        ...baseItem,
        status: 'CANNOT_CHECK',
        requirementSummary: rule.title,
        companyEvidenceSummary: `${unverifiedMatch.title} — ${unverifiedMatch.verificationStatus}`,
        reasoning: `Certificate "${unverifiedMatch.title}" is ${unverifiedMatch.verificationStatus} and cannot establish PASS.`,
        companyEvidenceRefs: [toCompanyEvidenceRef(unverifiedMatch, unverifiedMatch.licenceClass)],
      };
    }

    return {
      ...baseItem,
      status: 'CANNOT_CHECK',
      requirementSummary: rule.title,
      companyEvidenceSummary: 'No verified matching licence/ISO certificate found in bundle.',
      reasoning: `Missing verified certificate matching [${(rule.requiredKeywords || []).join(', ')}].`,
      companyEvidenceRefs: [],
    };
  }

  if (rule.ruleKind === 'EQUIPMENT') {
    const kw = (rule.requiredKeywords || []).map((k) => k.toLowerCase());
    const reqQty = rule.requiredQuantity ?? 1;
    const matches = lead.equipment.filter((eq) => {
      const text = `${eq.equipmentName} ${eq.equipmentType} ${eq.capacity || ''}`.toLowerCase();
      return kw.length === 0 || kw.some((k) => text.includes(k));
    });

    const verifiedQty = matches.filter((m) => m.isVerified && !m.isExpired).reduce((s, m) => s + m.quantity, 0);
    if (verifiedQty >= reqQty) {
      return {
        ...baseItem,
        status: 'PASS',
        requirementSummary: `${rule.title} (Qty >= ${reqQty})`,
        companyEvidenceSummary: `Verified equipment count: ${verifiedQty} unit(s).`,
        reasoning: `Verified machinery register confirms ${verifiedQty} >= ${reqQty} unit(s).`,
        companyEvidenceRefs: matches
          .filter((m) => m.isVerified && !m.isExpired)
          .map((m) => ({
            recordId: m.recordId,
            label: m.label,
            sourceDocument: m.sourceDocument,
            sourcePageOrRef: m.sourcePageOrRef,
            verificationStatus: m.verificationStatus,
            valueUsed: m.quantity,
          })),
      };
    }

    if (matches.length > 0 && matches.every((m) => m.isVerified && !m.isExpired) && verifiedQty < reqQty) {
      return {
        ...baseItem,
        status: 'FAIL',
        requirementSummary: `${rule.title} (Qty >= ${reqQty})`,
        companyEvidenceSummary: `Verified equipment count: ${verifiedQty}/${reqQty} unit(s).`,
        reasoning: `Available verified equipment quantity (${verifiedQty}) is below required ${reqQty}.`,
        companyEvidenceRefs: matches.map((m) => ({
          recordId: m.recordId,
          label: m.label,
          sourceDocument: m.sourceDocument,
          sourcePageOrRef: m.sourcePageOrRef,
          verificationStatus: m.verificationStatus,
          valueUsed: m.quantity,
        })),
      };
    }

    return {
      ...baseItem,
      status: 'CANNOT_CHECK',
      requirementSummary: `${rule.title} (Qty >= ${reqQty})`,
      companyEvidenceSummary: 'No verified equipment inventory/lease undertaking loaded for this machinery type.',
      reasoning: 'Equipment requirement cannot PASS without verified ownership/lease record.',
      companyEvidenceRefs: [],
    };
  }

  // PERSONNEL
  const kw = (rule.requiredKeywords || []).map((k) => k.toLowerCase());
  const minExp = rule.minExperienceYears ?? 0;
  const qualKw = (rule.requiredQualificationKeywords || []).map((q) => q.toLowerCase());

  const roleMatches = lead.personnel.filter((p) => {
    const text = `${p.roleTitle} ${p.qualification}`.toLowerCase();
    return kw.length === 0 || kw.some((k) => text.includes(k));
  });

  const qualifiedVerified = roleMatches.filter((p) => {
    if (!p.isVerified || p.isExpired) return false;
    const expOk = p.experienceYears >= minExp;
    const qualOk = qualKw.length === 0 || qualKw.some((q) => p.qualification.toLowerCase().includes(q));
    return expOk && qualOk;
  });

  if (qualifiedVerified.length > 0) {
    return {
      ...baseItem,
      status: 'PASS',
      requirementSummary: `${rule.title} (Min ${minExp} yrs)`,
      companyEvidenceSummary: qualifiedVerified
        .map((p) => `${p.personName || p.roleTitle} (${p.qualification}, ${p.experienceYears} yrs)`)
        .join('; '),
      reasoning: `Verified personnel credential satisfies experience (${minExp}+ yrs) and qualification rules.`,
      companyEvidenceRefs: qualifiedVerified.map((p) => ({
        recordId: p.recordId,
        label: p.label,
        sourceDocument: p.sourceDocument,
        sourcePageOrRef: p.sourcePageOrRef,
        verificationStatus: p.verificationStatus,
        valueUsed: p.experienceYears,
      })),
    };
  }

  if (roleMatches.some((p) => p.isVerified && !p.isExpired)) {
    return {
      ...baseItem,
      status: 'FAIL',
      requirementSummary: `${rule.title} (Min ${minExp} yrs)`,
      companyEvidenceSummary: roleMatches
        .filter((p) => p.isVerified)
        .map((p) => `${p.personName || p.roleTitle} (${p.experienceYears} yrs, ${p.qualification})`)
        .join('; '),
      reasoning: `Verified candidate for role does not meet minimum ${minExp} yrs experience or qualification criteria.`,
      companyEvidenceRefs: roleMatches.map((p) => ({
        recordId: p.recordId,
        label: p.label,
        sourceDocument: p.sourceDocument,
        sourcePageOrRef: p.sourcePageOrRef,
        verificationStatus: p.verificationStatus,
        valueUsed: p.experienceYears,
      })),
    };
  }

  return {
    ...baseItem,
    status: 'CANNOT_CHECK',
    requirementSummary: `${rule.title} (Min ${minExp} yrs)`,
    companyEvidenceSummary: 'No verified CV / personnel deployment record present in bundle.',
    reasoning: 'Proposal readiness item: verified key personnel CV must be attached before submission.',
    companyEvidenceRefs: [],
  };
}

function evaluateOtherRule(
  rule: GenericOtherRule,
  lead: VerifiedCompanyKnowledgeBundle,
  partner: VerifiedCompanyKnowledgeBundle | null,
  jvPolicy: GenericTenderJvPolicy,
  jvConfig?: JvConsortiumConfig,
  jvConstitution?: JvConstitutionValidationResult | null
): GenericEvaluatedItem {
  const domain: ReadinessDomain =
    rule.readinessDomain ??
    (rule.ruleKind === 'CHECKLIST_DOCUMENT'
      ? 'PROPOSAL_READINESS'
      : rule.ruleKind === 'INFORMATIONAL'
        ? 'CONTRACTUAL_INFO'
        : 'CORPORATE_QUALIFICATION');

  const baseItem = {
    ruleId: rule.ruleId,
    category: 'OTHERS' as const,
    readinessDomain: domain,
    title: rule.title,
    sourcePage: rule.sourcePage,
    clauseNumber: rule.clauseNumber,
    verbatimQuote: rule.verbatimQuote,
    alternativeGroupId: null,
  };

  if (rule.ruleKind === 'BLACKLISTING') {
    const leadBlacklisted = lead.blacklisting.isBlacklisted;
    const partnerBlacklisted = partner ? partner.blacklisting.isBlacklisted : false;
    const passed = !leadBlacklisted && !partnerBlacklisted && lead.blacklisting.verificationStatus === 'VERIFIED';
    return {
      ...baseItem,
      status: passed ? 'PASS' : leadBlacklisted || partnerBlacklisted ? 'FAIL' : 'CANNOT_CHECK',
      requirementSummary: 'Bidder must not be blacklisted / debarred',
      companyEvidenceSummary: `${lead.companyName}: blacklisted=${leadBlacklisted}, affidavit=${lead.blacklisting.hasAffidavit}`,
      reasoning: passed
        ? 'Verified non-blacklisting declaration confirms clean record.'
        : 'Bidder or partner has blacklisting flag or unverified declaration.',
      companyEvidenceRefs: [
        {
          recordId: `${lead.companyId}:BLACKLIST`,
          label: 'Blacklisting Declaration',
          sourceDocument: lead.blacklisting.sourceDocument,
          sourcePageOrRef: lead.blacklisting.sourcePageOrRef,
          verificationStatus: lead.blacklisting.verificationStatus,
          valueUsed: leadBlacklisted ? 'BLACKLISTED' : 'CLEAN',
        },
      ],
    };
  }

  if (rule.ruleKind === 'JV_POLICY') {
    const partnerRequested = partner !== null;

    // Phase D4.4.67: On standalone perspectives (Desire Alone OR Partner Alone), no active JV
    // consortium exists. JV-specific clauses must NEVER auto-PASS or FAIL standalone bidders, and
    // must use the actual evaluated company's identity (never hardcoded "Desire Alone").
    if (!partnerRequested) {
      return {
        ...baseItem,
        readinessDomain: 'CONTRACTUAL_INFO',
        status: 'INFO',
        requirementSummary: rule.title,
        companyEvidenceSummary: `Standalone bid (${lead.companyName} Alone) — no active JV consortium in this perspective. Tender JV policy: ${jvPolicy.status}.`,
        reasoning: `Not applicable to standalone evaluation of ${lead.companyName}. Tender JV policy is ${jvPolicy.status}; JV-specific clause recorded for reference only.`,
        companyEvidenceRefs: [],
      };
    }

    const consortiumLabel = `${lead.companyName} + ${partner.companyName}`;

    if (jvPolicy.status === 'PROHIBITED') {
      return {
        ...baseItem,
        status: 'FAIL',
        requirementSummary: `JV Policy: PROHIBITED — ${rule.title}`,
        companyEvidenceSummary: `JV Consortium (${consortiumLabel}) — Policy=PROHIBITED`,
        reasoning: jvPolicy.reason,
        companyEvidenceRefs: [],
      };
    }

    if (jvPolicy.status === 'NOT_SPECIFIED') {
      return {
        ...baseItem,
        status: 'CANNOT_CHECK',
        requirementSummary: `JV Policy: NOT_SPECIFIED — ${rule.title}`,
        companyEvidenceSummary: `JV Consortium (${consortiumLabel}) — Policy=NOT_SPECIFIED (pooling blocked)`,
        reasoning:
          'CANNOT CHECK / NEEDS REVIEW: Tender does not explicitly specify JV permission; credential pooling is blocked pending verification.',
        companyEvidenceRefs: [],
      };
    }

    // Tender JV policy is PERMITTED — evaluate each JV clause on its actual scope rather than
    // blanket-PASSing or blanket-FAILing all JV criteria.
    const clauseText = `${rule.title || ''} ${rule.verbatimQuote || ''}`.toLowerCase();

    // 1. JV Agreement Boilerplate / Contractual Clauses (e.g. Form-22 insurance, consent, default, confidentiality)
    const isJvAgreementBoilerplate =
      /\b(?:insurance|premium|confidential(?:ity)?|no\s+change\s+shall\s+be\s+made|without\s+prior\s+written\s+consent|default\s+and\s*\/?\s*or\s+withdrawal|withdrawal\s+from\s+the\s+joint\s+venture|compensated\s+by\s+the\s+party|severally\s+responsible)\b/i.test(
        clauseText
      );
    if (isJvAgreementBoilerplate) {
      return {
        ...baseItem,
        readinessDomain: 'CONTRACTUAL_INFO',
        status: 'INFO',
        requirementSummary: rule.title,
        companyEvidenceSummary: `JV Consortium (${consortiumLabel}) — Contractual JV agreement provision.`,
        reasoning:
          'Contractual JV agreement clause (applicable upon JV agreement execution); recorded as informational / proposal term rather than a company pre-qualification PASS/FAIL gate.',
        companyEvidenceRefs: [],
      };
    }

    // 2. JV Evaluation Rule Descriptor (e.g. physical criteria individual fulfillment / financial evaluation explanation)
    const isJvRuleDescriptor =
      /\b(?:physical\s+criteria|either\s+of\s+the\s+jv\s+members?\s+shall\s+individually\s+fulfil|financial\s+strengths?\s+of\s+.*jv\s+members?|in\s+case\s+of\s+physical\s+criteria)\b/i.test(
        clauseText
      );
    if (isJvRuleDescriptor) {
      return {
        ...baseItem,
        readinessDomain: 'CONTRACTUAL_INFO',
        status: 'INFO',
        requirementSummary: rule.title,
        companyEvidenceSummary: `JV Consortium (${consortiumLabel}) — Evaluation rule enforced per individual criterion.`,
        reasoning:
          'Tender JV evaluation rule descriptor; enforced individually on each technical/financial criterion under the authoritative platform JV methodology rather than marked PASS/FAIL as a standalone gate.',
        companyEvidenceRefs: [],
      };
    }

    // 3. JV Shareholding / Equity Split Requirement (must fail closed as CANNOT_CHECK unless stakes are explicitly verified)
    const isShareholdingClause =
      /\b(?:share\s*holding|equity\s*share|minimum\s+share\s+of\s+lead|share\s+of\s+other\s+members?|percentage\s+share|participat(?:ion|ing)\s+share)\b/i.test(
        clauseText
      );
    if (isShareholdingClause) {
      const stakes = resolveJvStakes(jvConfig);
      if (stakes.hasExplicitStakes && jvConstitution) {
        const stakeChecks = jvConstitution.checks.filter((ch) =>
          /share|stake|equity/i.test(ch.rule)
        );
        const anyStakeFail = stakeChecks.some((ch) => ch.status === 'FAIL');
        const allStakePass = stakeChecks.length > 0 && stakeChecks.every((ch) => ch.status === 'PASS');
        const stakeStatus: CriterionStatus = anyStakeFail
          ? 'FAIL'
          : allStakePass
            ? 'PASS'
            : 'CANNOT_CHECK';
        return {
          ...baseItem,
          status: stakeStatus,
          requirementSummary: rule.title,
          companyEvidenceSummary: `JV Consortium (${consortiumLabel}) — Lead ${stakes.leadPct}%, Partner ${stakes.partnerPct}%`,
          reasoning:
            stakeChecks.length > 0
              ? stakeChecks.map((ch) => `${ch.rule}: ${ch.status} (${ch.actual})`).join('; ')
              : 'Explicit stakes provided; verify against tender-specific shareholding thresholds.',
          companyEvidenceRefs: [],
        };
      }
      return {
        ...baseItem,
        status: 'CANNOT_CHECK',
        requirementSummary: rule.title,
        companyEvidenceSummary: `JV Consortium (${consortiumLabel}) — Member equity shares not verified.`,
        reasoning:
          'CANNOT CHECK / NEEDS REVIEW: Tender specifies JV shareholding requirements, but verified member equity stakes are not provided; no default share split is assumed.',
        companyEvidenceRefs: [],
      };
    }

    // 4. JV Member Count / Composition Limit (defensible check against actual selected consortium size)
    const isMemberCountClause =
      /\b(?:maximum|max\.?)\s*(?:\d+|two|three|four|five|six)\s*(?:firms?|members?|partners?|companies)\b|\bcomposition\s+limit\b/i.test(
        clauseText
      );
    if (isMemberCountClause) {
      const memberCount =
        Array.isArray(jvConfig?.members) && jvConfig.members.length > 0 ? jvConfig.members.length : 2;
      const numericMax =
        typeof jvPolicy.maxMembers === 'number' && jvPolicy.maxMembers > 0
          ? jvPolicy.maxMembers
          : typeof rule.extractedValue === 'number' && rule.extractedValue > 0
            ? rule.extractedValue
            : null;
      if (numericMax !== null) {
        const withinLimit = memberCount <= numericMax;
        return {
          ...baseItem,
          status: withinLimit ? 'PASS' : 'FAIL',
          requirementSummary: rule.title,
          companyEvidenceSummary: `${memberCount} JV member(s) (${consortiumLabel}) vs max ${numericMax}`,
          reasoning: withinLimit
            ? `Selected consortium has ${memberCount} member(s), within the tender's maximum limit of ${numericMax} member(s).`
            : `Selected consortium has ${memberCount} member(s), exceeding the tender's maximum limit of ${numericMax} member(s).`,
          companyEvidenceRefs: [],
        };
      }
      return {
        ...baseItem,
        status: 'CANNOT_CHECK',
        requirementSummary: rule.title,
        companyEvidenceSummary: `JV Consortium (${consortiumLabel}) — Member count limit not numerically specified.`,
        reasoning: 'CANNOT CHECK: Maximum JV member count could not be numerically verified.',
        companyEvidenceRefs: [],
      };
    }

    // 5. General JV details / submission documentation (e.g. Form-1 Cl. 19)
    return {
      ...baseItem,
      readinessDomain: 'PROPOSAL_READINESS',
      status: 'CANNOT_CHECK',
      requirementSummary: rule.title,
      companyEvidenceSummary: `JV Consortium (${consortiumLabel}) — Requires tender-specific JV details / agreement submission.`,
      reasoning:
        'CANNOT CHECK: JV participation is permitted by the tender; tender-specific JV details and notarized agreement must be prepared and verified for bid submission.',
      companyEvidenceRefs: [],
    };
  }

  if (rule.ruleKind === 'INFORMATIONAL') {
    return {
      ...baseItem,
      status: 'INFO',
      requirementSummary: rule.title,
      companyEvidenceSummary: 'Informational / Contractual term recorded for awareness.',
      reasoning: 'Contractual / scope term does not act as a pre-qualification disqualifier.',
      companyEvidenceRefs: [],
    };
  }

  // P1-2 (D4.4.57): Bidder disqualification declarations (bankruptcy/insolvency, prior poor-performance termination, litigation)
  // Never auto-PASS without verified evidence; preserve genuine FAIL if verified adverse disqualification exists.
  if (rule.ruleKind === 'LITIGATION') {
    const adverseVerified = Boolean(lead.blacklisting.isBlacklisted || partner?.blacklisting.isBlacklisted);
    if (adverseVerified) {
      return {
        ...baseItem,
        status: 'FAIL',
        requirementSummary: rule.title,
        companyEvidenceSummary: `${lead.companyName}: verified adverse disqualification record on file.`,
        reasoning: 'Verified company disqualification/debarment record violates tender eligibility condition.',
        companyEvidenceRefs: [
          {
            recordId: `${lead.companyId}:BLACKLIST`,
            label: 'Adverse Disqualification Record',
            sourceDocument: lead.blacklisting.sourceDocument,
            sourcePageOrRef: lead.blacklisting.sourcePageOrRef,
            verificationStatus: lead.blacklisting.verificationStatus,
            valueUsed: 'DISQUALIFIED',
          },
        ],
      };
    }
    return {
      ...baseItem,
      status: 'CANNOT_CHECK',
      requirementSummary: rule.title,
      companyEvidenceSummary: 'No verified bankruptcy / non-termination / litigation declaration on file in company bundle.',
      reasoning: 'Cannot determine: Bidder disqualification declaration requires verified CA/affidavit evidence before PASS.',
      companyEvidenceRefs: [],
    };
  }

  // CHECKLIST_DOCUMENT
  return {
    ...baseItem,
    status: 'CANNOT_CHECK',
    requirementSummary: rule.title,
    companyEvidenceSummary: 'Requires tender-specific bid submission form / declaration.',
    reasoning: 'Proposal readiness item — prepare submission document prior to bid lock.',
    companyEvidenceRefs: [],
  };
}

/**
 * Evaluates any tender spec against verified company knowledge (Desire Alone by default).
 */
export function evaluateGenericTender(
  spec: GenericTenderSpec,
  leadKnowledge: VerifiedCompanyKnowledgeBundle,
  options?: {
    partnerKnowledge?: VerifiedCompanyKnowledgeBundle | null;
    partnerRequestedId?: string | null;
    partnerRequestedName?: string | null;
    jvConfig?: JvConsortiumConfig;
    perspectiveKey?: 'desire' | 'jv' | 'combined';
    perspectiveLabel?: string;
    referenceHints?: HistoricalReferenceHint[];
  }
): GenericTenderEvaluationReport {
  const partnerKnowledge = options?.partnerKnowledge ?? null;
  const partnerRequestedId = (options?.partnerRequestedId || partnerKnowledge?.companyId || '').trim() || null;
  const partnerRequestedName =
    (options?.partnerRequestedName || partnerKnowledge?.companyName || partnerRequestedId || '').trim() || null;
  const partnerRequested = partnerKnowledge !== null || partnerRequestedId !== null;
  const partnerProfileMissing = partnerRequested && partnerKnowledge === null;

  // Enforce 3-state JV policy strictly:
  //  - PROHIBITED / NOT_SPECIFIED -> block partner pooling (jvPoolingPermitted = false, effectivePartner = null)
  //  - PERMITTED -> allow existing authoritative platform JV methodology with selected partner
  //    (effectivePartner = partnerKnowledge), even if the tender PDF did not extract an explicit
  //    financialFormula ('FORMULA_NOT_SPECIFIED'). Unverified stakes/formulas fail closed per criterion.
  let jvPoolingPermitted = false;
  let jvRuleStatus: CriterionStatus = 'INFO';
  let effectivePartner: VerifiedCompanyKnowledgeBundle | null = null;
  let jvConstitution: JvConstitutionValidationResult | null = null;

  if (partnerRequested) {
    if (spec.jvPolicy.status === 'PROHIBITED') {
      jvPoolingPermitted = false;
      jvRuleStatus = 'FAIL';
    } else if (spec.jvPolicy.status === 'NOT_SPECIFIED') {
      jvPoolingPermitted = false;
      jvRuleStatus = 'FAIL';
    } else {
      // spec.jvPolicy.status === 'PERMITTED'
      jvPoolingPermitted = true;
      jvConstitution = validateJvConstitution(
        spec.jvPolicy,
        options?.jvConfig,
        leadKnowledge,
        partnerKnowledge,
        partnerRequestedName
      );
      jvRuleStatus = jvConstitution.status;
      effectivePartner = partnerKnowledge;
    }
  }

  const partnerMissingInCombined = partnerProfileMissing && jvPoolingPermitted;

  const resolveCategoriesForRule = (
    category: 'FINANCIAL' | 'TECHNICAL' | 'OTHERS',
    ruleKind?: string
  ): KnowledgeCategory[] => {
    if (category === 'FINANCIAL') {
      if (ruleKind === 'SOLVENCY') return ['SOLVENCY'];
      if (ruleKind === 'CREDIT_FACILITY') return ['CREDIT_FACILITY', 'SOLVENCY'];
      return ['FINANCIAL'];
    }
    if (category === 'TECHNICAL') {
      if (ruleKind === 'REGISTRATION') return ['REGISTRATIONS'];
      if (ruleKind === 'ISO_OR_LICENCE') return ['ISO_AND_LICENCES'];
      if (ruleKind === 'EQUIPMENT') return ['EQUIPMENT'];
      if (ruleKind === 'PERSONNEL') return ['PERSONNEL'];
      return ['SIMILAR_WORK', 'WORK_ORDER_CERTIFICATES'];
    }
    return ['STATUTORY_DOCUMENTS', 'REGISTRATIONS'];
  };

  const enrichItem = (
    item: GenericEvaluatedItem,
    rule: {
      ruleKind?: string;
      tenderVerificationStatus?: VerificationStatus;
      evidenceVerified: boolean;
      extractedValue?: number | string | null;
      extractedUnit?: string | null;
      requiredAmountCr?: number | null;
      minWorkValueCr?: number | null;
    }
  ): GenericEvaluatedItem => {
    const ledger =
      item.retrievalLedger ??
      retrieveCompanyEvidenceForCriterion({
        authorizedCompanyId: leadKnowledge.companyId,
        criterionId: item.ruleId,
        categories: resolveCategoriesForRule(item.category, rule.ruleKind),
        leadBundle: leadKnowledge,
        partnerBundle: effectivePartner,
        jvModeEnabled: Boolean(partnerRequested),
        jvPoolingPermitted: jvPoolingPermitted,
        evaluationTimestampIso: `${leadKnowledge.evaluationDateIso}T00:00:00.000Z`,
      }).ledger;

    const reasonCode: CannotCheckReasonCode | null =
      item.status === 'CANNOT_CHECK'
        ? classifyCannotCheckReasonCode({
            explicitCode: item.cannotCheckReasonCode,
            reasoning: item.reasoning,
            companyEvidenceSummary: item.companyEvidenceSummary,
            ledger,
          })
        : null;

    return {
      ...item,
      displayStatus: toDisplayEvaluationStatus(item.status),
      cannotCheckReasonCode: reasonCode,
      retrievalLedger: ledger,
      tenderEvidenceVerificationStatus:
        rule.tenderVerificationStatus ?? (rule.evidenceVerified ? 'VERIFIED' : 'NEEDS_REVIEW'),
      extractedValue:
        rule.extractedValue ?? rule.requiredAmountCr ?? rule.minWorkValueCr ?? null,
      extractedUnit:
        rule.extractedUnit !== undefined
          ? rule.extractedUnit
          : typeof rule.extractedValue === 'string'
            ? null
            : rule.requiredAmountCr != null || rule.minWorkValueCr != null
              ? 'Cr'
              : null,
    };
  };

  // Evaluate each section strictly in order: Financial -> Technical -> Others
  const financialItems = spec.financialRules.map((r) =>
    enrichItem(
      evaluateFinancialRule(
        r,
        leadKnowledge,
        effectivePartner,
        spec.jvPolicy,
        options?.jvConfig,
        partnerMissingInCombined
      ),
      r
    )
  );
  const technicalItems = spec.technicalRules.map((r) =>
    enrichItem(
      evaluateTechnicalRule(
        r,
        leadKnowledge,
        effectivePartner,
        spec.jvPolicy,
        partnerMissingInCombined
      ),
      r
    )
  );
  const otherItems = spec.otherRules.map((r) =>
    enrichItem(
      evaluateOtherRule(r, leadKnowledge, partnerKnowledge, spec.jvPolicy, options?.jvConfig, jvConstitution),
      r
    )
  );

  // Build rule status index for Alternative Group propagation
  const allItems = [...financialItems, ...technicalItems, ...otherItems];
  const itemById = new Map<string, GenericEvaluatedItem>(allItems.map((i) => [i.ruleId, i]));
  const groupedRuleIds = new Set<string>();

  const alternativeGroupResults: GenericAlternativeGroupResult[] = (spec.alternativeGroups || []).map(
    (grp) => {
      const memberStatuses: CriterionStatus[] = [];
      const memberResults: Array<{ ruleId: string; status: CriterionStatus }> = [];

      for (const mId of grp.memberRuleIds) {
        groupedRuleIds.add(mId);
        const found = itemById.get(mId);
        const st: CriterionStatus = found?.status ?? 'CANNOT_CHECK';
        memberStatuses.push(st);
        memberResults.push({ ruleId: mId, status: st });
      }

      let groupStatus: CriterionStatus;
      if (grp.combinator === 'OR') {
        groupStatus = propagateOr(memberStatuses);
        // GA-Infra-14: When an OR group is satisfied (at least one alternative PASS), preserve each
        // sibling's individual assessment result while explicitly explaining which alternative
        // satisfied the OR group (grouped rules never cause an independent disqualification).
        if (groupStatus === 'PASS') {
          const passingIds = memberResults.filter((m) => m.status === 'PASS').map((m) => m.ruleId);
          for (const mId of grp.memberRuleIds) {
            const memberItem = itemById.get(mId);
            if (memberItem && memberItem.status === 'FAIL') {
              memberItem.reasoning = `${memberItem.reasoning} [Alternative option not met individually, but OR group "${grp.groupId}" is SATISFIED by ${passingIds.join(', ')} — not an independent disqualification.]`;
            }
          }
        }
      } else if (grp.combinator === 'N_OF_M') {
        groupStatus = propagateNOfM(memberStatuses, grp.minRequired ?? 1);
      } else {
        groupStatus = propagateAnd(memberStatuses);
      }

      return {
        groupId: grp.groupId,
        label: grp.label,
        category: grp.category,
        combinator: grp.combinator,
        status: groupStatus,
        memberResults,
        reasoning: `${grp.combinator} group across [${grp.memberRuleIds.join(', ')}] resolved to ${groupStatus}.`,
      };
    }
  );

  // Completeness & Conflict Gates (non-overwritable per AGENTS.md)
  const auditWarnings: string[] = [];
  const pushWarning = (w: string) => {
    if (w && !auditWarnings.includes(w)) auditWarnings.push(w);
  };

  const completenessGatePassed =
    (spec.completenessReport
      ? (spec.completenessReport.qualificationExtractionComplete ??
          spec.completenessReport.canProduceDefinitiveVerdict)
      : true) &&
    financialItems.length > 0 &&
    technicalItems.length > 0;

  if (financialItems.length === 0 || technicalItems.length === 0) {
    pushWarning(
      'Incomplete extraction: Verdict requires at least one Financial and one Technical criterion.'
    );
  }
  if (spec.completenessReport) {
    if (!spec.completenessReport.canProduceDefinitiveVerdict) {
      pushWarning(
        spec.completenessReport.verdictOverrideReason ||
          'Completeness audit blocked definitive verdict.'
      );
    }
    for (const note of spec.completenessReport.auditNotes || []) {
      pushWarning(note);
    }
    for (const tbl of spec.completenessReport.unreliableQualificationTables || []) {
      pushWarning(
        `UNRELIABLE table "${tbl.tableIdentifier}" (pp.${tbl.startPage}-${tbl.endPage}): ${tbl.issues.join('; ')}`
      );
    }
  }

  const conflictGatePassed =
    !spec.conflictReport || !spec.conflictReport.hasUnresolvedConflicts;
  if (!conflictGatePassed && spec.conflictReport) {
    pushWarning(
      `CONFLICT_REQUIRES_HUMAN_REVIEW: ${spec.conflictReport.unresolvedConflicts.length} unresolved cross-page conflict(s) detected.`
    );
    for (const c of spec.conflictReport.unresolvedConflicts) {
      pushWarning(c.explanation);
    }
  }

  // Corporate Qualification & Proposal Readiness determination
  const standaloneCorporateItems = allItems.filter(
    (i) => i.readinessDomain === 'CORPORATE_QUALIFICATION' && !groupedRuleIds.has(i.ruleId)
  );
  const corporateStatuses: CriterionStatus[] = [
    ...standaloneCorporateItems.map((i) => i.status),
    ...alternativeGroupResults.map((g) => g.status),
  ];

  if (partnerRequested && !jvPoolingPermitted) {
    corporateStatuses.push('FAIL');
  } else if (jvConstitution && jvConstitution.status === 'FAIL') {
    corporateStatuses.push('FAIL');
  } else if (jvConstitution && jvConstitution.status === 'CANNOT_CHECK') {
    corporateStatuses.push('CANNOT_CHECK');
  }

  let corporateQualificationStatus: CorporateQualificationStatus = 'PASS';
  if (corporateStatuses.includes('FAIL')) {
    corporateQualificationStatus = 'FAIL';
  } else if (corporateStatuses.includes('CANNOT_CHECK') || !completenessGatePassed || !conflictGatePassed) {
    corporateQualificationStatus = 'CANNOT_CHECK';
  }

  const proposalItems = allItems.filter((i) => i.readinessDomain === 'PROPOSAL_READINESS');
  let proposalReadinessStatus: ProposalReadinessStatus = 'READY';
  if (proposalItems.some((i) => i.status === 'FAIL')) {
    proposalReadinessStatus = 'INCOMPLETE';
  } else if (proposalItems.some((i) => i.status === 'CANNOT_CHECK')) {
    proposalReadinessStatus = 'CANNOT_CHECK';
  }

  // Final Overall Verdict
  let overallVerdict: OverallTenderVerdict;
  let legacyVerdictText: string;

  if (!completenessGatePassed || !conflictGatePassed) {
    overallVerdict = 'CANNOT_DETERMINE';
    const reason =
      auditWarnings[0] || 'Incomplete extraction: missing mandatory Financial or Technical verification.';
    legacyVerdictText = `Cannot determine (${reason})`;
  } else if (corporateQualificationStatus === 'FAIL') {
    overallVerdict = 'DISQUALIFIED';
    const failedReasons = standaloneCorporateItems
      .filter((i) => i.status === 'FAIL')
      .map((i) => i.reasoning);
    if (jvConstitution && jvConstitution.status === 'FAIL') {
      failedReasons.unshift(jvConstitution.summary);
    }
    if (partnerRequested && !jvPoolingPermitted) {
      failedReasons.unshift(spec.jvPolicy.reason);
    }
    for (const grp of alternativeGroupResults.filter((g) => g.status === 'FAIL')) {
      failedReasons.push(`${grp.label}: all alternative routes failed`);
    }
    legacyVerdictText = `Not eligible (${failedReasons[0] || 'One or more mandatory criteria failed'})`;
  } else if (corporateQualificationStatus === 'CANNOT_CHECK') {
    overallVerdict = 'CANNOT_DETERMINE';
    const pendingItem = standaloneCorporateItems.find((i) => i.status === 'CANNOT_CHECK');
    legacyVerdictText = `Cannot determine (${pendingItem?.reasoning || jvConstitution?.summary || 'Verification required for pending criteria'})`;
  } else if (proposalReadinessStatus !== 'READY') {
    overallVerdict = 'QUALIFIED_BUT_PROPOSAL_INCOMPLETE';
    legacyVerdictText = 'Eligible (Corporate qualification PASS; proposal submission items pending)';
  } else {
    overallVerdict = 'QUALIFIED_AND_READY';
    legacyVerdictText = 'Eligible';
  }

  // Strip any accidental evaluative claim from historical reference hints
  const safeHints: HistoricalReferenceHint[] = (options?.referenceHints || []).map((h) => ({
    ...h,
    isProofOfEligibility: false as const,
    nonEvaluativeOnly: true as const,
  }));

  const resolvedPerspectiveKey: 'desire' | 'jv' | 'combined' =
    options?.perspectiveKey ?? (partnerRequested ? 'combined' : 'desire');
  const resolvedEvaluationMode: GenericTenderEvaluationReport['evaluationMode'] =
    resolvedPerspectiveKey === 'jv'
      ? 'PARTNER_ALONE'
      : partnerRequested
        ? 'JOINT_VENTURE'
        : 'DESIRE_ALONE';
  const financialRuleMode =
    spec.jvPolicy.financialProportionateRule || spec.jvPolicy.financialFormula === 'WEIGHTED_SUM'
      ? ('PROPORTIONATE_PER_MEMBER' as const)
      : spec.jvPolicy.financialFormula === 'ARITHMETIC_POOL'
        ? ('ARITHMETIC_POOL' as const)
        : spec.jvPolicy.financialFormula === 'LEAD_ONLY'
          ? ('LEAD_ONLY' as const)
          : ('FORMULA_NOT_SPECIFIED' as const);

  return {
    tenderTitle: spec.tenderTitle,
    tenderReference: spec.tenderReference,
    evaluationDateIso: leadKnowledge.evaluationDateIso,
    evaluationMode: resolvedEvaluationMode,
    perspectiveKey: resolvedPerspectiveKey,
    perspectiveLabel:
      options?.perspectiveLabel ||
      (resolvedPerspectiveKey === 'jv'
        ? `Option 2 — ${leadKnowledge.companyName} Alone`
        : partnerRequested
          ? `Option 3 — ${leadKnowledge.companyName} + ${partnerRequestedName || 'JV Partner'} (JV)`
          : 'Option 1 — Desire Energy Alone'),
    evaluatedEntities: {
      leadCompanyId: leadKnowledge.companyId,
      leadCompanyName: leadKnowledge.companyName,
      partnerCompanyId: partnerRequestedId,
      partnerCompanyName: partnerRequestedName,
    },
    overallVerdict,
    legacyVerdictText,
    corporateQualificationStatus,
    proposalReadinessStatus,
    completenessGatePassed,
    conflictGatePassed,
    jvEvaluation: {
      policyStatus: spec.jvPolicy.status,
      partnerRequested,
      poolingPermitted: jvPoolingPermitted,
      status: jvRuleStatus,
      reason: !partnerRequested
        ? `Standalone evaluation (${leadKnowledge.companyName} Alone) — Tender JV policy: ${spec.jvPolicy.status}. No active consortium.`
        : jvConstitution
          ? jvConstitution.summary
          : spec.jvPolicy.reason,
      sourcePage: spec.jvPolicy.sourcePage,
      sourceQuote: spec.jvPolicy.sourceQuote,
      financialRuleMode,
      physicalRuleMode: spec.jvPolicy.physicalFulfillmentRule || 'NOT_SPECIFIED',
      partnerProfileMissing,
    },
    jvConstitution,
    sections: {
      Financial: financialItems,
      Technical: technicalItems,
      Others: otherItems,
    },
    alternativeGroupResults,
    nonEvaluativeReferenceHints: safeHints,
    auditWarnings,
    summary: {
      totalCriteria: allItems.length,
      financialCount: financialItems.length,
      technicalCount: technicalItems.length,
      othersCount: otherItems.length,
      passCount: allItems.filter((i) => i.status === 'PASS').length,
      failCount: allItems.filter((i) => i.status === 'FAIL').length,
      cannotCheckCount: allItems.filter((i) => i.status === 'CANNOT_CHECK').length,
      infoCount: allItems.filter((i) => i.status === 'INFO').length,
    },
  };
}

/**
 * Builds a deterministic, honest CANNOT_CHECK standalone evaluation for a selected JV partner
 * when that partner has no verified profile in the read-only company knowledgebase.
 * Never fabricates PASS/FAIL and never substitutes the tender's JV policy ("PERMITTED")
 * as the partner's standalone qualification verdict.
 */
function buildMissingPartnerStandaloneReport(
  spec: GenericTenderSpec,
  partnerId: string,
  partnerName: string,
  evaluationDateIso: string,
  referenceHints?: HistoricalReferenceHint[]
): GenericTenderEvaluationReport {
  const missingMsg = `Verified company profile for selected JV partner "${partnerName}" (${partnerId}) is not present in the company knowledgebase.`;
  const mkItem = (
    category: 'FINANCIAL' | 'TECHNICAL' | 'OTHERS',
    rule: {
      ruleId: string;
      title: string;
      sourcePage: number | null;
      clauseNumber?: string;
      verbatimQuote: string;
      alternativeGroupId?: string | null;
      readinessDomain?: ReadinessDomain;
      tenderVerificationStatus?: VerificationStatus;
      evidenceVerified: boolean;
      extractedValue?: number | string | null;
      extractedUnit?: string | null;
      requiredAmountCr?: number | null;
      minWorkValueCr?: number | null;
    },
    isInfo: boolean
  ): GenericEvaluatedItem => {
    const status: CriterionStatus = isInfo ? 'INFO' : 'CANNOT_CHECK';
    return {
      ruleId: rule.ruleId,
      category,
      readinessDomain: rule.readinessDomain ?? (isInfo ? 'CONTRACTUAL_INFO' : 'CORPORATE_QUALIFICATION'),
      title: rule.title,
      status,
      displayStatus: toDisplayEvaluationStatus(status),
      requirementSummary: rule.title,
      companyEvidenceSummary: isInfo
        ? 'Contractual / informational clause (not a qualification threshold).'
        : `No verified company record found for ${partnerName} (${partnerId}).`,
      reasoning: isInfo
        ? 'Informational tender provision; applies equally to all bidders.'
        : `Cannot determine standalone eligibility for ${partnerName}: ${missingMsg}`,
      sourcePage: rule.sourcePage,
      clauseNumber: rule.clauseNumber,
      verbatimQuote: rule.verbatimQuote,
      alternativeGroupId: rule.alternativeGroupId ?? null,
      companyEvidenceRefs: [],
      tenderEvidenceVerificationStatus:
        rule.tenderVerificationStatus ?? (rule.evidenceVerified ? 'VERIFIED' : 'NEEDS_REVIEW'),
      extractedValue: rule.extractedValue ?? rule.requiredAmountCr ?? rule.minWorkValueCr ?? null,
      extractedUnit: rule.extractedUnit ?? null,
    };
  };

  const financialItems = spec.financialRules.map((r) => mkItem('FINANCIAL', r, false));
  const technicalItems = spec.technicalRules.map((r) => mkItem('TECHNICAL', r, false));
  const otherItems = spec.otherRules.map((r) =>
    mkItem('OTHERS', r, r.ruleKind === 'INFORMATIONAL' || r.ruleKind === 'JV_POLICY')
  );
  const allItems = [...financialItems, ...technicalItems, ...otherItems];

  const completenessGatePassed =
    (spec.completenessReport
      ? (spec.completenessReport.qualificationExtractionComplete ??
          spec.completenessReport.canProduceDefinitiveVerdict)
      : true) &&
    financialItems.length > 0 &&
    technicalItems.length > 0;
  const conflictGatePassed = !spec.conflictReport || !spec.conflictReport.hasUnresolvedConflicts;
  const auditWarnings: string[] = [missingMsg];
  if (spec.completenessReport && !spec.completenessReport.canProduceDefinitiveVerdict) {
    auditWarnings.push(
      spec.completenessReport.verdictOverrideReason || 'Completeness audit blocked definitive verdict.'
    );
  }

  const alternativeGroupResults: GenericAlternativeGroupResult[] = (spec.alternativeGroups || []).map((grp) => ({
    groupId: grp.groupId,
    label: grp.label,
    category: grp.category,
    combinator: grp.combinator,
    status: 'CANNOT_CHECK',
    memberResults: grp.memberRuleIds.map((ruleId) => ({ ruleId, status: 'CANNOT_CHECK' as CriterionStatus })),
    reasoning: `Cannot determine: ${missingMsg}`,
  }));

  return {
    tenderTitle: spec.tenderTitle,
    tenderReference: spec.tenderReference,
    evaluationDateIso,
    evaluationMode: 'PARTNER_ALONE',
    perspectiveKey: 'jv',
    perspectiveLabel: `Option 2 — ${partnerName} Alone`,
    evaluatedEntities: {
      leadCompanyId: partnerId,
      leadCompanyName: partnerName,
      partnerCompanyId: null,
      partnerCompanyName: null,
    },
    overallVerdict: 'CANNOT_DETERMINE',
    legacyVerdictText: `Cannot determine (${missingMsg})`,
    corporateQualificationStatus: 'CANNOT_CHECK',
    proposalReadinessStatus: 'CANNOT_CHECK',
    completenessGatePassed,
    conflictGatePassed,
    jvEvaluation: {
      policyStatus: spec.jvPolicy.status,
      partnerRequested: true,
      poolingPermitted: spec.jvPolicy.status === 'PERMITTED',
      status: 'CANNOT_CHECK',
      reason: `Tender JV policy is ${spec.jvPolicy.status}. Standalone evaluation of ${partnerName} requires verified partner records (${missingMsg})`,
      sourcePage: spec.jvPolicy.sourcePage,
      sourceQuote: spec.jvPolicy.sourceQuote,
      partnerProfileMissing: true,
    },
    jvConstitution: null,
    sections: {
      Financial: financialItems,
      Technical: technicalItems,
      Others: otherItems,
    },
    alternativeGroupResults,
    nonEvaluativeReferenceHints: (referenceHints || []).map((h) => ({
      ...h,
      isProofOfEligibility: false as const,
      nonEvaluativeOnly: true as const,
    })),
    auditWarnings,
    summary: {
      totalCriteria: allItems.length,
      financialCount: financialItems.length,
      technicalCount: technicalItems.length,
      othersCount: otherItems.length,
      passCount: 0,
      failCount: 0,
      cannotCheckCount: allItems.filter((i) => i.status === 'CANNOT_CHECK').length,
      infoCount: allItems.filter((i) => i.status === 'INFO').length,
    },
  };
}

/**
 * Evaluates all three independent perspectives (Phase D4.4.61):
 * - Option 1 (`desire`): Desire Energy Alone (never uses partner credentials).
 * - Option 2 (`jv`): Selected JV Partner Alone (never uses Desire credentials; CANNOT_CHECK if partner profile missing).
 * - Option 3 (`combined`): Desire Energy + Selected JV Partner under tender-specific JV rules
 *   (Clause 34 constitution, Clause 3.8(g)/34(j) proportionate financials, individual physical fulfillment).
 */
export function evaluateThreePerspectives(
  spec: GenericTenderSpec,
  leadKnowledge: VerifiedCompanyKnowledgeBundle,
  options?: {
    partnerKnowledge?: VerifiedCompanyKnowledgeBundle | null;
    partnerRequestedId?: string | null;
    partnerRequestedName?: string | null;
    jvConfig?: JvConsortiumConfig;
    referenceHints?: HistoricalReferenceHint[];
  }
): ThreePerspectiveEvaluationBundle {
  const partnerKnowledge = options?.partnerKnowledge ?? null;
  const partnerId = (options?.partnerRequestedId || partnerKnowledge?.companyId || '').trim() || null;
  const partnerName =
    (options?.partnerRequestedName || partnerKnowledge?.companyName || partnerId || '').trim() || null;

  // Option 1: Desire Energy Alone — strictly zero partner credentials
  const desire = evaluateGenericTender(spec, leadKnowledge, {
    partnerKnowledge: null,
    partnerRequestedId: null,
    partnerRequestedName: null,
    perspectiveKey: 'desire',
    perspectiveLabel: `Option 1 — ${leadKnowledge.companyName} Alone`,
    referenceHints: options?.referenceHints,
  });

  // Option 2: Selected Partner Alone — strictly zero Desire credentials
  const jv: GenericTenderEvaluationReport = partnerKnowledge
    ? evaluateGenericTender(spec, partnerKnowledge, {
        partnerKnowledge: null,
        partnerRequestedId: null,
        partnerRequestedName: null,
        perspectiveKey: 'jv',
        perspectiveLabel: `Option 2 — ${partnerKnowledge.companyName} Alone`,
        referenceHints: options?.referenceHints,
      })
    : buildMissingPartnerStandaloneReport(
        spec,
        partnerId || 'no-partner',
        partnerName || 'Selected JV Partner',
        leadKnowledge.evaluationDateIso,
        options?.referenceHints
      );

  // Option 3: Desire Energy + Selected Partner (JV)
  const combined = partnerId
    ? evaluateGenericTender(spec, leadKnowledge, {
        partnerKnowledge,
        partnerRequestedId: partnerId,
        partnerRequestedName: partnerName,
        jvConfig: options?.jvConfig,
        perspectiveKey: 'combined',
        perspectiveLabel: `Option 3 — ${leadKnowledge.companyName} + ${partnerName || partnerId} (JV)`,
        referenceHints: options?.referenceHints,
      })
    : desire;

  return {
    desire,
    jv,
    combined,
    selectedPartnerId: partnerId,
    selectedPartnerName: partnerName,
    hasVerifiedPartnerProfile: partnerKnowledge !== null,
  };
}

const JV_SMALL_WORD_NUMBERS: Record<string, number> = {
  two: 2,
  three: 3,
  four: 4,
  five: 5,
  six: 6,
};

function isJvCorrigendumCriterion(c: VerifiedEvidenceCriterion): boolean {
  return /\b(?:corrigendum|addendum|amendment)\b/i.test(
    `${c.clauseNumber || ''} ${c.summary} ${c.verbatimQuote}`
  );
}

function isExplicitJvProhibition(txt: string): boolean {
  return (
    /\b(?:jv|joint\s*venture|consortium)\b[^.]{0,80}\b(?:not\s*(?:allowed|permitted|eligible|accepted)|prohibited|banned|disallowed)\b/i.test(txt) ||
    /\b(?:no|not\s*allowing)\s+(?:jv|joint\s*venture|consortium)\b/i.test(txt) ||
    /\b(?:single[- ]entity\s*(?:bid(?:der)?s?)?\s*only|only\s*single[- ]entity)\b/i.test(txt) ||
    /\b(?:jv|joint\s*venture|consortium)\s*[:\-]\s*(?:not\s*allowed|prohibited|no)\b/i.test(txt)
  );
}

function isExplicitJvPermission(txt: string): boolean {
  if (isExplicitJvProhibition(txt)) return false;
  return (
    /\b(?:jv|joint\s*venture|consortium)\b[^.]{0,90}\b(?:allowed|permitted|eligible|shall\s*be\s*allowed|may\s*participate)\b/i.test(txt) ||
    /\b(?:maximum|max\.?)\s*(?:\d+|two|three|four|five|six)\s*(?:firms?|members?|partners?|companies)\b/i.test(txt) ||
    /\b(?:minimum|min\.?)\s*share\s*of\s*lead\s*(?:member|partner)\b/i.test(txt) ||
    /\blead\s*(?:member|partner)\s*[^\d%]{0,30}\d{1,2}\s*%/i.test(txt) ||
    /\bfinancial\s*strengths?\s*of\s*(?:all|each\s*of)\s*the\s*(?:jv|joint\s*venture)\s*members?\b/i.test(txt) ||
    /\b(?:either\s*of\s*the\s*(?:jv|joint\s*venture)\s*members?|all\s*the\s*members?\s*of\s*the\s*(?:jv|joint\s*venture))\s*shall\b/i.test(txt)
  );
}

/**
 * Deterministically parses Joint Venture policy (PERMITTED | PROHIBITED | NOT_SPECIFIED),
 * member limits, shareholding thresholds, proportionate financial rules, and physical
 * fulfillment rules across ALL relevant verified clauses (e.g. Clause 34 p.46 + Clause 3.8(g) p.58).
 *
 * Strict safety rules (Phase D4.4.55):
 *  - Merely mentioning "JV" or "consortium" incidentally (e.g. "if applicable", blacklisting)
 *    NEVER infers PERMITTED -> remains NOT_SPECIFIED.
 *  - Corrigenda supersede base-tender clauses when present.
 *  - Conflicting base-tender PROHIBITED vs PERMITTED clauses fail closed (block pooling).
 */
export function parseJvPolicyFromVerifiedCriteria(criteria: VerifiedEvidenceCriterion[]): GenericTenderJvPolicy {
  const jvCriteria = criteria.filter(
    (c) =>
      /\b(?:jv|joint\s*venture|consortium|single[- ]entity)\b/i.test(
        `${c.parameterKey || ''} ${c.summary} ${c.verbatimQuote}`
      )
  );

  if (jvCriteria.length === 0) {
    return {
      status: 'NOT_SPECIFIED',
      reason:
        'JV / Consortium participation is NOT_SPECIFIED in extracted tender clauses; automatic credential pooling is blocked.',
      financialFormula: 'FORMULA_NOT_SPECIFIED',
      technicalFormula: 'FORMULA_NOT_SPECIFIED',
      physicalFulfillmentRule: 'NOT_SPECIFIED',
    };
  }

  // Separate corrigendum clauses from base-tender clauses to preserve amendment precedence
  const addenda = jvCriteria.filter(isJvCorrigendumCriterion);
  const baseClauses = jvCriteria.filter((c) => !isJvCorrigendumCriterion(c));

  const inspectScope = (list: VerifiedEvidenceCriterion[]) => {
    const prohibited: VerifiedEvidenceCriterion[] = [];
    const permitted: VerifiedEvidenceCriterion[] = [];
    for (const jc of list) {
      const txt = `${jc.summary} ${jc.verbatimQuote}`;
      if (isExplicitJvProhibition(txt)) prohibited.push(jc);
      else if (isExplicitJvPermission(txt)) permitted.push(jc);
    }
    return { prohibited, permitted };
  };

  const addendaResult = inspectScope(addenda);
  const baseResult = inspectScope(baseClauses);

  // Precedence: if corrigenda explicitly set a clear JV policy (PROHIBITED or PERMITTED without internal conflict), apply it
  const useAddenda =
    addendaResult.prohibited.length > 0 || addendaResult.permitted.length > 0;
  const effectiveProhibited = useAddenda ? addendaResult.prohibited : baseResult.prohibited;
  const effectivePermitted = useAddenda ? addendaResult.permitted : baseResult.permitted;

  // Conflict check: both PROHIBITED and PERMITTED asserted at the same precedence level -> fail closed!
  if (effectiveProhibited.length > 0 && effectivePermitted.length > 0) {
    const allPages = Array.from(
      new Set([...effectiveProhibited, ...effectivePermitted].map((c) => c.sourcePage))
    ).sort((a, b) => a - b);
    return {
      status: 'PROHIBITED',
      reason: `Conflicting JV clauses detected across pages [${allPages.join(', ')}] (both PROHIBITED and PERMITTED stated); credential pooling blocked pending human review.`,
      sourcePage: effectiveProhibited[0].sourcePage,
      sourcePages: allPages,
      sourceQuote: effectiveProhibited[0].verbatimQuote,
      financialFormula: 'LEAD_ONLY',
      technicalFormula: 'LEAD_ONLY',
      physicalFulfillmentRule: 'NOT_SPECIFIED',
      hasConflictingPolicy: true,
    };
  }

  if (effectiveProhibited.length > 0) {
    const primary = effectiveProhibited[0];
    const pages = Array.from(new Set(effectiveProhibited.map((c) => c.sourcePage))).sort((a, b) => a - b);
    return {
      status: 'PROHIBITED',
      reason: `JV Prohibited per extracted clause (p.${primary.sourcePage}): "${primary.verbatimQuote}"`,
      sourcePage: primary.sourcePage,
      sourcePages: pages,
      sourceQuote: primary.verbatimQuote,
      financialFormula: 'LEAD_ONLY',
      technicalFormula: 'LEAD_ONLY',
      physicalFulfillmentRule: 'LEAD_ONLY',
    };
  }

  if (effectivePermitted.length > 0) {
    // Aggregate rules across ALL explicit JV permission clauses (e.g. Clause 34 p.46 + Clause 3.8(g) p.58)
    const combinedList = useAddenda ? [...baseResult.permitted, ...effectivePermitted] : effectivePermitted;
    const combinedTxt = combinedList.map((c) => `${c.summary} ${c.verbatimQuote}`).join(' \n ');
    const combinedLower = combinedTxt.toLowerCase();
    const sourcePages = Array.from(new Set(combinedList.map((c) => c.sourcePage))).sort((a, b) => a - b);
    const primary = effectivePermitted[0];

    // 1. Maximum member count (digits or number words like "Maximum Three firms / members")
    let maxMembers: number | null = null;
    const maxMatch = combinedLower.match(
      /\b(?:maximum|max\.?|not\s*(?:exceed|more\s*than)|up\s*to)\s*(?:of\s*)?(\d+|two|three|four|five|six)\s*(?:firms?|members?|partners?|companies|entities)\b/i
    );
    if (maxMatch) {
      const rawToken = maxMatch[1].toLowerCase();
      maxMembers = JV_SMALL_WORD_NUMBERS[rawToken] ?? (Number.isFinite(Number(rawToken)) ? Number(rawToken) : null);
    }

    // 2. Lead member minimum share %
    const leadMatch =
      combinedLower.match(/(?:minimum|min\.?)\s*share\s*of\s*lead\s*(?:member|partner)[^\d%]{0,30}(\d{1,2}(?:\.\d+)?)\s*%/i) ||
      combinedLower.match(/lead\s*(?:partner|member)\s*[^\d%]{0,30}(\d{1,2}(?:\.\d+)?)\s*%/i);

    // 3. Other member minimum share %
    const partnerMatch =
      combinedLower.match(/share\s*of\s*(?:other|each)\s*(?:members?|partners?)[^\d%]{0,40}(\d{1,2}(?:\.\d+)?)\s*%/i) ||
      combinedLower.match(/(?:other|each)\s*(?:partner|member)s?\s*[^\d%]{0,35}(\d{1,2}(?:\.\d+)?)\s*%/i);

    // 4. Financial combination formula (proportionate / weighted / arithmetic / lead-only)
    const financialProportionateRule =
      /\bproportion(?:ate(?:ly)?)?\s*to\s*(?:their\s*)?(?:financial\s*)?(?:stakes?|shares?|equity)\b/i.test(combinedLower) ||
      /\bfinancial\s*strengths?\s*of\s*(?:all|each\s*of)\s*the\s*jv\s*members?[^.]{0,80}proportion/i.test(combinedLower);

    let finFormula: FinancialCombinationFormula = 'FORMULA_NOT_SPECIFIED';
    if (financialProportionateRule || /weighted|equity\s*share|proportion/i.test(combinedLower)) {
      finFormula = 'WEIGHTED_SUM';
    } else if (/arithmetic\s*sum|combined\s*turnover|added\s*together|collectively\s*satisfy/i.test(combinedLower)) {
      finFormula = 'ARITHMETIC_POOL';
    } else if (/lead\s*(?:partner|member)\s*alone/i.test(combinedLower)) {
      finFormula = 'LEAD_ONLY';
    }

    // 5. Physical / technical fulfillment rule
    let physicalFulfillmentRule: GenericTenderJvPolicy['physicalFulfillmentRule'] = 'NOT_SPECIFIED';
    let techFormula: TechnicalCombinationFormula = 'FORMULA_NOT_SPECIFIED';

    if (
      /\b(?:either\s*of\s*the\s*(?:jv|joint\s*venture)\s*members?|any\s*one\s*(?:jv\s*)?member)\s*shall\s*individually\s*fulfi[l]{1,2}\b/i.test(
        combinedLower
      ) ||
      /\bphysical\s*criteria[^.]{0,80}(?:either|any\s*one)[^.]{0,40}individually\b/i.test(combinedLower)
    ) {
      physicalFulfillmentRule = 'ANY_ONE_MEMBER_INDIVIDUALLY';
      techFormula = 'COMBINED_EXPERIENCE';
    } else if (/lead\s*(?:partner|member)\s*alone|not\s*be\s*pooled/i.test(combinedLower)) {
      physicalFulfillmentRule = 'LEAD_ONLY';
      techFormula = 'LEAD_ONLY';
    } else if (/technical\s*strengths?\s*of\s*all\s*the\s*members?\s*shall\s*be\s*grouped|combined\s*experience|jointly\s*meet|collectively\s*satisfy/i.test(combinedLower)) {
      physicalFulfillmentRule = 'COMBINED';
      techFormula = 'COMBINED_EXPERIENCE';
    }

    const details: string[] = [];
    if (maxMembers !== null) details.push(`max ${maxMembers} members`);
    if (leadMatch) details.push(`lead >= ${leadMatch[1]}%`);
    if (partnerMatch) details.push(`other >= ${partnerMatch[1]}%`);
    if (financialProportionateRule) details.push('financial proportionate to stake');
    if (physicalFulfillmentRule === 'ANY_ONE_MEMBER_INDIVIDUALLY') {
      details.push('physical criteria fulfilled individually by any one member');
    }

    return {
      status: 'PERMITTED',
      reason: `JV Permitted per extracted clause(s) (pp. ${sourcePages.join(', ')})${details.length > 0 ? ` — ${details.join('; ')}` : ''}`,
      sourcePage: primary.sourcePage,
      sourcePages,
      sourceQuote: primary.verbatimQuote,
      financialFormula: finFormula,
      technicalFormula: techFormula,
      maxMembers,
      leadMinFinancialSharePct: leadMatch ? Number(leadMatch[1]) / 100 : null,
      partnerMinFinancialSharePct: partnerMatch ? Number(partnerMatch[1]) / 100 : null,
      financialProportionateRule,
      physicalFulfillmentRule,
      nonPoolableCredentials: techFormula === 'LEAD_ONLY' ? ['technical_work_experience'] : [],
    };
  }

  return {
    status: 'NOT_SPECIFIED',
    reason:
      'JV / Consortium participation is NOT_SPECIFIED in extracted tender clauses; automatic credential pooling is blocked.',
    financialFormula: 'FORMULA_NOT_SPECIFIED',
    technicalFormula: 'FORMULA_NOT_SPECIFIED',
    physicalFulfillmentRule: 'NOT_SPECIFIED',
  };
}

/**
 * Dynamically maps verified extracted criteria from ANY uploaded tender into a GenericTenderSpec.
 */
export function buildGenericTenderSpecFromVerifiedExtraction(params: {
  tenderTitle: string;
  tenderReference?: string;
  estimatedCostCr?: number | null;
  escalationMultipliers?: Record<string, number>;
  verifiedCriteria: VerifiedEvidenceCriterion[];
  completenessReport?: CompletenessAuditReport | null;
  conflictReport?: CrossPageConflictReport | null;
}): GenericTenderSpec {
  const financialRules: GenericFinancialRule[] = [];
  const technicalRules: GenericTechnicalRule[] = [];
  const otherRules: GenericOtherRule[] = [];
  const altGroupBuckets = new Map<string, { category: 'FINANCIAL' | 'TECHNICAL' | 'OTHERS'; ids: string[] }>();

  for (const crit of params.verifiedCriteria) {
    const keyLower = (crit.parameterKey || '').toLowerCase();
    const textLower = `${crit.summary} ${crit.verbatimQuote}`.toLowerCase();
    const rawUnitStr = String(crit.normalizedUnit || crit.extractedUnit || '').trim();
    const rawNum =
      typeof crit.normalizedNumericValue === 'number'
        ? crit.normalizedNumericValue
        : typeof crit.extractedNumericValue === 'number'
          ? crit.extractedNumericValue
          : null;
    let valCr: number | null = null;
    if (rawNum !== null && /^cr(?:ore)?s?\.?$/i.test(rawUnitStr)) {
      valCr = rawNum;
    } else if (rawNum !== null && /^(?:lakh|lac)s?\.?$/i.test(rawUnitStr)) {
      valCr = Number((rawNum / 100).toFixed(4));
    } else if (rawNum !== null && /^inr$/i.test(rawUnitStr)) {
      valCr = Number((rawNum / 1e7).toFixed(4));
    } else if (
      rawNum !== null &&
      rawNum > 0 &&
      rawNum <= 500 &&
      /^(?:%|percent(?:age)?)$/i.test(rawUnitStr) &&
      typeof params.estimatedCostCr === 'number' &&
      Number.isFinite(params.estimatedCostCr) &&
      params.estimatedCostCr > 0 &&
      /\b(?:estimated\s*(?:project\s*|contract\s*)?(?:cost|value)|bid\s*cost|project\s*cost)\b/i.test(textLower)
    ) {
      valCr = Number(((params.estimatedCostCr * rawNum) / 100).toFixed(4));
    }

    if (crit.alternativeGroupId) {
      const cat =
        crit.criterionType === 'FINANCIAL'
          ? 'FINANCIAL'
          : crit.criterionType === 'TECHNICAL'
            ? 'TECHNICAL'
            : 'OTHERS';
      const bucket = altGroupBuckets.get(crit.alternativeGroupId) || { category: cat, ids: [] };
      bucket.ids.push(crit.criterionId);
      altGroupBuckets.set(crit.alternativeGroupId, bucket);
    }

    // D4.4.51: Detect pure non-qualification contract/commercial conditions first -> INFO (never false PASS/FAIL)
    const combinedAllText = `${keyLower} ${textLower}`;
    const isExplicitQualificationThreshold =
      keyLower === 'similar_work_value' ||
      keyLower === 'annual_turnover' ||
      keyLower === 'net_worth' ||
      keyLower === 'credit_limit' ||
      keyLower === 'solvency' ||
      /\b(?:annual\s*(?:financial\s*|construction\s*)?turnover|average\s*(?:annual\s*)?(?:financial\s*|construction\s*)?turnover|\bmaat\b|peak\s*turnover|net\s*worth|net\s*cash\s*accrual|net\s*working\s*capital|bid\s*capacity|solvency|credit\s*facilit|unutilized\s*credit|credit\s*limit|liquid\s*assets|similar\s+(?:[a-z/&-]+\s+){0,4}(?:work|works|contract|contracts)|physical\s*(?:qualification|criteria)|class[- ]*['"]?a)\b/i.test(
        combinedAllText
      );
    const isContractInfoCondition =
      !isExplicitQualificationThreshold &&
      (/\b(?:estimated\s*(?:project\s*)?cost|estimated\s*contract\s*value|cost\s*put\s*to\s*tender)\b/i.test(combinedAllText) ||
        /\b(?:defect\s*liability\s*period|defects?\s*liability|\bdlp\b)\b/i.test(combinedAllText) ||
        /\b(?:completion\s*period|project\s*completion\s*timeline|time\s*(?:limit|period)\s*for\s*completion)\b/i.test(combinedAllText) ||
        (/\b(?:comprehensive\s*o\s*&\s*m|operation\s*(?:and|&)\s*maintenance\s*of\s*(?:the\s*)?(?:entire\s*)?(?:project|scope))\b/i.test(combinedAllText) &&
          !/\b(?:experience|completed|executed|performed|similar)\b/i.test(combinedAllText)) ||
        /\b(?:bid\s*validity|tender\s*validity)\b/i.test(combinedAllText) ||
        /\b(?:revision\s*of\s*rates?|rate\s*revision|fixed\/?firm\s*basis|prices?\s*must\s*be\s*in\s*inr|labor\s*registration\s*fee|supply\s*timeline|pipe\s*supply\s*must\s*be\s*completed|overall\s*completeness\s*and\s*compliance|bidder\s*qualification\s*is\s*determined|approved\s*vendor\s*list|vendor\s*list\s*(?:available|published)|approved\s*make\s*list|payment\s*(?:timeline|schedule|within\s+\d+\s+days)|final\s*bill\s*payment|prohibition\s+on\s+changing\s+bid\s+price|unbalanced\s+bids?|substantially\s+responsive\s+(?:financial\s+)?bid|conditional\s+or\s+alternative\s+technical\/financial|baseline\s+project\s+schedule|activity\s+duration\s+limits|revised\s+schedule\s+submission|mandatory\s+components\s+to\s+be\s+included\s+in\s+the\s+project\s+schedule)\b/i.test(
          combinedAllText
        ));

    if (isContractInfoCondition) {
      otherRules.push({
        ruleId: crit.criterionId,
        title: crit.summary,
        ruleKind: 'INFORMATIONAL',
        sourcePage: crit.sourcePage,
        clauseNumber: crit.clauseNumber,
        verbatimQuote: crit.verbatimQuote,
        evidenceVerified: crit.isVerified,
        tenderVerificationStatus: crit.verificationStatus,
        extractedValue: crit.extractedNumericValue ?? crit.normalizedNumericValue ?? null,
        extractedUnit: crit.extractedUnit ?? crit.normalizedUnit ?? null,
      });
      continue;
    }

    // D4.4.51 / D4.4.57: Route "Similar Nature of Work" monetary value clauses (e.g. Clause 4.1.5) to TECHNICAL SIMILAR_WORK, never Turnover
    const isSimilarWorkValueClause =
      crit.criterionType === 'FINANCIAL' &&
      (keyLower === 'similar_work_value' ||
        /\bsimilar\s+(?:[a-z/&-]+\s+){0,4}(?:work|works|contract|contracts|project|projects)\b|\bcompleted\s*(?:similar|single)\s*(?:work|contract)\b/i.test(
          combinedAllText
        ));

    if (crit.criterionType === 'FINANCIAL' && !isSimilarWorkValueClause) {
      // D4.4.51: Never default unrecognized Financial clauses to ANNUAL_TURNOVER_N_OF_M
      const isChecklistFeeOrEmd =
        /\b(?:tender\s*fee|bid\s*document\s*fee|bid\s*security|\bemd\b|earnest\s*money|audited\s*balance\s*sheets?\s*and\s*p\s*&\s*l|provide\s*annual\s*turnover\s*data|report\s*maximum\s*gross\s*income)\b/i.test(
          combinedAllText
        ) &&
        !/\b(?:minimum\s*annual\s*(?:financial\s*)?turnover|achieved\s*a?\s*minimum\s*annual|average\s*annual\s*turnover)\b/i.test(
          combinedAllText
        );

      if (isChecklistFeeOrEmd) {
        otherRules.push({
          ruleId: crit.criterionId,
          title: crit.summary,
          ruleKind: 'CHECKLIST_DOCUMENT',
          readinessDomain: 'PROPOSAL_READINESS',
          sourcePage: crit.sourcePage,
          clauseNumber: crit.clauseNumber,
          verbatimQuote: crit.verbatimQuote,
          evidenceVerified: crit.isVerified,
          tenderVerificationStatus: crit.verificationStatus,
          extractedValue: crit.extractedNumericValue ?? crit.normalizedNumericValue ?? null,
          extractedUnit: crit.extractedUnit ?? crit.normalizedUnit ?? null,
        });
        continue;
      }

      if (/\bbankrupt|insolvenc/i.test(combinedAllText)) {
        otherRules.push({
          ruleId: crit.criterionId,
          title: crit.summary,
          ruleKind: 'CHECKLIST_DOCUMENT',
          readinessDomain: 'PROPOSAL_READINESS',
          sourcePage: crit.sourcePage,
          clauseNumber: crit.clauseNumber,
          verbatimQuote: crit.verbatimQuote,
          evidenceVerified: crit.isVerified,
          tenderVerificationStatus: crit.verificationStatus,
          extractedValue: crit.extractedNumericValue ?? crit.normalizedNumericValue ?? null,
          extractedUnit: crit.extractedUnit ?? crit.normalizedUnit ?? null,
        });
        continue;
      }

      // GA-Infra-14: Route JV-only member shareholding / financial distribution clauses to JV_POLICY
      if (
        /\b(?:jv\s+lead\s+member\s+must\s+meet|jv\s+financial\s+capacity\s+distribution|lead\s+member\s+must\s+meet\s+\d+\s*%)\b/i.test(
          combinedAllText
        )
      ) {
        otherRules.push({
          ruleId: crit.criterionId,
          title: crit.summary,
          ruleKind: 'JV_POLICY',
          sourcePage: crit.sourcePage,
          clauseNumber: crit.clauseNumber,
          verbatimQuote: crit.verbatimQuote,
          evidenceVerified: crit.isVerified,
          tenderVerificationStatus: crit.verificationStatus,
          extractedValue: crit.extractedNumericValue ?? crit.normalizedNumericValue ?? null,
          extractedUnit: crit.extractedUnit ?? crit.normalizedUnit ?? null,
        });
        continue;
      }

      let ruleKind: GenericFinancialRule['ruleKind'] = 'UNCLASSIFIED_FINANCIAL';
      const mentionsCreditFacility =
        /\b(?:unutilized\s*credit(?:\s*facilit(?:y|ies)|s|\s*limit)?|credit\s*facilit(?:y|ies)|credit\s*limit|committed\s*(?:line\s*of\s*credit|credit)|lines?\s*of\s*credit|available\s*working[- ]?capital\s*(?:limit|facilit(?:y|ies))?|working[- ]?capital\s*(?:limit|facilit(?:y|ies)|credit)|fund[- ]?based|non[- ]?fund[- ]?based|sanctioned\s*(?:credit|working[- ]?capital|bank)?\s*(?:limit|facilit(?:y|ies))|liquid\s*assets)\b/i.test(
          combinedAllText
        );
      const mentionsSolvency = /\b(?:bank\s*)?solvency\b/i.test(combinedAllText);
      const allowsSolvencyAlternative =
        mentionsSolvency &&
        (/\bsolvency\b[^.;]{0,45}\b(?:or|\/)\b[^.;]{0,45}\b(?:credit|liquid|working\s*capital)\b/i.test(combinedAllText) ||
          /\b(?:credit|liquid|working\s*capital)\b[^.;]{0,45}\b(?:or|\/)\b[^.;]{0,45}\bsolvency\b/i.test(combinedAllText));

      if (mentionsCreditFacility && !allowsSolvencyAlternative) ruleKind = 'CREDIT_FACILITY';
      else if (mentionsSolvency) ruleKind = 'SOLVENCY';
      else if (/net\s*cash\s*accrual/i.test(combinedAllText)) ruleKind = 'NET_CASH_ACCRUAL';
      else if (/net\s*working\s*capital|working\s*capital/i.test(combinedAllText)) ruleKind = 'NET_WORKING_CAPITAL';
      else if (/net\s*worth/i.test(combinedAllText)) ruleKind = 'NET_WORTH';
      else if (/\b(?:profit\s+before\s+tax|pbt)\b/i.test(combinedAllText)) ruleKind = 'PROFIT_BEFORE_TAX';
      else if (/\b(?:profit\s+after\s+tax|\bpat\b|profit[- ]making|net\s+profit|positive\s+profit)\b/i.test(combinedAllText)) ruleKind = 'PROFIT_AFTER_TAX';
      else if (/bid\s*capacity/i.test(combinedAllText)) ruleKind = 'BID_CAPACITY';
      else if (keyLower === 'construction_turnover' || (/\bconstruction\s+turnover\b/i.test(combinedAllText) && !/\b(?:average|avg|maat)\b/i.test(textLower))) ruleKind = 'CONSTRUCTION_TURNOVER';
      else if ((/average|avg|\bmaat\b/i.test(textLower) || keyLower === 'annual_turnover') && /turnover|\bmaat\b/i.test(combinedAllText)) ruleKind = 'THREE_YEAR_AVG_TURNOVER';
      else if (/peak/i.test(textLower) && /turnover/i.test(combinedAllText)) ruleKind = 'PEAK_TURNOVER';
      else if (/turnover|\bmaat\b/i.test(combinedAllText)) ruleKind = 'ANNUAL_TURNOVER_N_OF_M';

      const threeOfFive = /(?:3|three)\s*(?:financial\s*)?years?\s*(?:out\s*of|in)\s*(?:the\s*)?(?:last\s*)?(?:5|five)/i.test(textLower);
      const fyMatch = `${crit.summary} ${crit.verbatimQuote}`.match(/\bFY\s*20\d{2}-\d{2}\b/i);

      // GA-Infra-14.1 / 15.2: Parse multi-year requirement for NET_WORTH, PAT, PBT, WORKING_CAPITAL
      let parsedMultiYears = threeOfFive ? 3 : 1;
      let parsedConsecutive = false;
      if (
        ruleKind === 'NET_WORTH' ||
        ruleKind === 'PROFIT_AFTER_TAX' ||
        ruleKind === 'PROFIT_BEFORE_TAX' ||
        ruleKind === 'NET_WORKING_CAPITAL'
      ) {
        const wordToNum: Record<string, number> = { two: 2, three: 3, four: 4, five: 5, six: 6, seven: 7 };
        const nwYrMatch = textLower.match(
          /\b(?:last|preceding|past|each\s+of\s+the\s+last|consecutive|for)\s+(?:(\d+)|(two|three|four|five|six|seven))\s*(?:\(\s*\d+\s*\)\s*)?(?:consecutive\s+)?(?:audited\s+)?(?:financial\s+)?years?\b/i
        );
        if (nwYrMatch && !threeOfFive) {
          const parsed = nwYrMatch[1] ? Number(nwYrMatch[1]) : wordToNum[nwYrMatch[2].toLowerCase()];
          if (Number.isFinite(parsed) && parsed >= 2 && parsed <= 10) {
            parsedMultiYears = parsed;
          }
        }
        parsedConsecutive = /\bconsecutive\b/i.test(textLower);
      }
      const clauseExcludesReval =
        ruleKind === 'NET_WORTH' &&
        (/\bexclud(?:ing|es|ed)\s+(?:the\s+)?revaluation\s+reserves?\b|\brevaluation\s+reserves?\s+(?:shall\s+be\s+|are\s+|is\s+)?excluded\b|\bwithout\s+revaluation\s+reserves?\b|\bless\s*\(?[^.]{0,60}\brevaluation\s+reserves?\b/i.test(
          combinedAllText
        ) ||
          params.verifiedCriteria.some((vc) =>
            /\bnet\s*worth\b[^.]{0,180}\b(?:less|exclud(?:ing|es|ed)|minus)\b[^.]{0,120}\brevaluation\s+reserves?\b|\brevaluation\s+reserves?\b[^.]{0,80}\b(?:excluded|deducted)\b[^.]{0,80}\bnet\s*worth\b/i.test(
              `${vc.summary || ''} ${vc.verbatimQuote || ''}`
            )
          ));

      financialRules.push({
        ruleId: crit.criterionId,
        title: crit.summary,
        ruleKind,
        requiredAmountCr: valCr,
        requiredYearsCount: parsedMultiYears,
        windowYearsCount: threeOfFive ? 5 : undefined,
        requireConsecutiveYears: parsedConsecutive || undefined,
        targetFinancialYear: fyMatch ? fyMatch[0].toUpperCase().replace(/\s+/, ' ') : null,
        excludesRevaluationReserve: clauseExcludesReval || undefined,
        escalationMultipliers:
          ruleKind === 'ANNUAL_TURNOVER_N_OF_M' || ruleKind === 'THREE_YEAR_AVG_TURNOVER'
            ? params.escalationMultipliers
            : undefined,
        alternativeGroupId: crit.alternativeGroupId ?? null,
        sourcePage: crit.sourcePage,
        clauseNumber: crit.clauseNumber,
        verbatimQuote: crit.verbatimQuote,
        evidenceVerified: crit.isVerified,
        tenderVerificationStatus: crit.verificationStatus,
        extractedValue: crit.extractedNumericValue ?? crit.normalizedNumericValue ?? null,
        extractedUnit: crit.extractedUnit ?? crit.normalizedUnit ?? null,
      });
    } else if (crit.criterionType === 'TECHNICAL' || isSimilarWorkValueClause) {
      const combinedTechText = `${keyLower} ${textLower}`;

      // Route non-technical procedural/JV/termination clauses that landed in TECHNICAL to OTHER rules
      if (
        /\b(?:jv\s*shareholding|joint\s*venture\s*details|provide\s*jv\s*details|jv\s+financial\s+capacity\s+distribution|jv\s+lead\s+member\s+must\s+meet)\b/i.test(
          combinedTechText
        )
      ) {
        otherRules.push({
          ruleId: crit.criterionId,
          title: crit.summary,
          ruleKind: 'JV_POLICY',
          sourcePage: crit.sourcePage,
          clauseNumber: crit.clauseNumber,
          verbatimQuote: crit.verbatimQuote,
          evidenceVerified: crit.isVerified,
          tenderVerificationStatus: crit.verificationStatus,
          extractedValue: crit.extractedNumericValue ?? crit.normalizedNumericValue ?? null,
          extractedUnit: crit.extractedUnit ?? crit.normalizedUnit ?? null,
        });
        continue;
      }
      // D4.4.68: Route Pipe Supply GCC compliance / Form-23 Assured Pipe Supply declarations to
      // PROPOSAL_READINESS checklist items (never SIMILAR_WORK via "from the date of work order")
      const isPipeSupplyDeclarationOrGcc =
        (/\b(?:assured\s*pipe\s*supply|pipe\s*supply\s*declaration|supply\s*of\s*pipes?\s*must\s*adhere|general\s*conditions\s*of\s*contract|form[-–\s]*23|pipe\s*manufacturer.*mou|\bmou\b.*pipe\s*(?:supply|manufacturer))\b/i.test(
          combinedTechText
        ) ||
          keyLower === 'assured_pipe_supply_mou') &&
        !/\b(?:laid|laying|lowering|jointing)\b.*\b(?:km|mm)\b/i.test(combinedTechText);

      if (isPipeSupplyDeclarationOrGcc) {
        otherRules.push({
          ruleId: crit.criterionId,
          title: crit.summary,
          ruleKind: 'CHECKLIST_DOCUMENT',
          readinessDomain: 'PROPOSAL_READINESS',
          sourcePage: crit.sourcePage,
          clauseNumber: crit.clauseNumber,
          verbatimQuote: crit.verbatimQuote,
          evidenceVerified: crit.isVerified,
          tenderVerificationStatus: crit.verificationStatus,
          extractedValue: crit.extractedNumericValue ?? crit.normalizedNumericValue ?? null,
          extractedUnit: crit.extractedUnit ?? crit.normalizedUnit ?? null,
        });
        continue;
      }

      if (/\b(?:previous\s*contract\s*terminat|poor\s*performance.*ineligible|year-?wise\s*breakup|submit\s*form[- ]?\d+|work\s*plan,\s*methodology|verification\s*of\s*(?:contractor-provided|performance))\b/i.test(combinedTechText)) {
        otherRules.push({
          ruleId: crit.criterionId,
          title: crit.summary,
          ruleKind: 'CHECKLIST_DOCUMENT',
          readinessDomain: 'PROPOSAL_READINESS',
          sourcePage: crit.sourcePage,
          clauseNumber: crit.clauseNumber,
          verbatimQuote: crit.verbatimQuote,
          evidenceVerified: crit.isVerified,
          tenderVerificationStatus: crit.verificationStatus,
          extractedValue: crit.extractedNumericValue ?? crit.normalizedNumericValue ?? null,
          extractedUnit: crit.extractedUnit ?? crit.normalizedUnit ?? null,
        });
        continue;
      }

      const isCertAuthorityOnly =
        valCr === null &&
        /(?:experience|completion|work\s+completion|performance)\s*cert/i.test(combinedTechText) &&
        /(?:executive\s*engineer|not\s*below\s*(?:the\s*)?rank\s*of|issuing\s*authority|signatory)/i.test(combinedTechText);

      const isPhysicalSpec =
        !isSimilarWorkValueClause &&
        valCr === null &&
        (/\b(?:metallic\s*pipe|non[- ]?metallic\s*pipe|pumping\s*machinery|water\s*treatment\s*plant|\bwtp\b|elevated\s*(?:water\s*)?storage|\besr\b|storage\s*sump|intake\s*well)\b/i.test(
          combinedTechText
        ) ||
          /^(?:km|m|mm|kw|mw|mld|ml|kl|kld)$/i.test(rawUnitStr));

      const isPersonnelClause =
        /\b(?:o&m|site|project|maintenance)\s+(?:manager|engineer)\b|\b(?:key\s*personnel|technical\s*staff|manpower|chemist|operator|supervisors?|technical\s*assistants?|qualified\s*candidates?)\b/i.test(
          combinedTechText
        ) && !/not\s*below\s*(?:the\s*)?rank\s*of/i.test(combinedTechText);

      const isYearsInBusiness =
        /\b(?:well[- ]?established.*contractor.*years?|years?\s*in\s*business|civil\s*engineering\s*contractor\s*with\s*at\s*least\s*\d+\s*years)\b/i.test(
          combinedTechText
        );

      const isOmExperienceQualification =
        valCr !== null &&
        valCr > 0 &&
        (keyLower === 'om_experience' ||
          /\b(?:o\s*&\s*m|operation\s*(?:&|and)\s*maintenance)\b/i.test(combinedTechText)) &&
        /\b(?:experience|completed|executed|annual\s*payout|option\s*[12]|minimum\s*\d+\s*year)\b/i.test(
          combinedTechText
        );

      const isOmAnnualPayout =
        isOmExperienceQualification &&
        /\b(?:annual\s*payout|payout\s*to\s*the\s*contractor|o\s*&\s*m\s*work\s*for\s*one\s*year|option\s*2|per\s*annum|per\s*year)\b/i.test(
          combinedTechText
        );

      // D4.4.51 / D4.4.68: Never default unrecognized Technical clauses or supply-order timelines to SIMILAR_WORK
      let ruleKind: GenericTechnicalRule['ruleKind'] = 'UNCLASSIFIED_TECHNICAL';
      if (isCertAuthorityOnly) {
        ruleKind = 'WORK_COMPLETION_CERT_AUTHORITY';
      } else if (isOmExperienceQualification) {
        ruleKind = 'OM_EXPERIENCE';
      } else if (isSimilarWorkValueClause) {
        ruleKind = 'SIMILAR_WORK';
      } else if (isPhysicalSpec) {
        ruleKind = 'PHYSICAL_QUANTITY';
      } else if (isPersonnelClause) {
        ruleKind = 'PERSONNEL';
      } else if (isYearsInBusiness) {
        ruleKind = 'YEARS_IN_BUSINESS';
      } else if (
        /similar[_\s]|similar\s+(?:nature\s*(?:of\s*)?)?work|executed.*project|completed.*work\s*order|completion\s*cert/i.test(
          combinedTechText
        ) &&
        !/from\s+the\s+date\s+of\s+work\s*order/i.test(combinedTechText)
      ) {
        ruleKind = 'SIMILAR_WORK';
      } else if (/registration|class[- ]*['"]?a|wrd|r&b|phed|pwd/i.test(combinedTechText)) {
        ruleKind = 'REGISTRATION';
      } else if (/iso|licen[cs]e|electrical|bee/i.test(combinedTechText)) {
        ruleKind = 'ISO_OR_LICENCE';
      } else if (/equipment|machinery|excavator|crane|vehicle|truck|pump/i.test(combinedTechText)) {
        ruleKind = 'EQUIPMENT';
      }

      const expYearsMatch = textLower.match(/(\d+)\s*\+?\s*years?\s*(?:of\s*)?(?:relevant\s*)?experience/);
      const diaMatch = textLower.match(/(?:>=|≥|min(?:imum)?|at\s*least)?\s*(\d+)\s*mm\s*(?:dia|diameter)?/i);
      const qtyMatch = textLower.match(/(?:min(?:imum)?|at\s*least)?\s*(\d+)\s*(?:nos\.?|units?|numbers?|excavators?|trucks?|vehicles?)/i);
      const keywords: string[] = [];
      for (const candidateKw of [
        'water', 'o&m', 'solar', 'scada', 'pipeline', 'sewerage', 'wtp', 'stp',
        'electrical', 'iso 9001', 'iso 14001', 'wrd', 'r&b', 'pwd', 'phed', 'class a',
        'up jal nigam', 'maharashtra', 'excavator', 'site engineer', 'o&m manager', 'bee',
      ]) {
        if (textLower.includes(candidateKw)) keywords.push(candidateKw);
      }
      if (keywords.length === 0) {
        const genericIgnore = new Set([
          'valid', 'active', 'required', 'mandatory', 'bidder', 'must', 'have', 'hold',
          'shall', 'with', 'from', 'that', 'this', 'certificate', 'certification',
          'licence', 'license', 'registration', 'contractor', 'class', 'similar', 'work',
          'works', 'project', 'projects', 'executed', 'experience', 'minimum', 'missing',
        ]);
        const tokens = textLower
          .split(/[^a-z0-9&-]+/)
          .filter((t) => t.length >= 3 && !genericIgnore.has(t));
        if (tokens.length > 0) {
          keywords.push(...Array.from(new Set(tokens)).slice(0, 4));
        }
      }

      const permitSubcontract = /sub[- ]?contract(?:ed|or)?\s*(?:experience\s*)?(?:is\s*)?(?:allowed|permitted)/i.test(textLower);
      const authorityRank: GenericTechnicalRule['requiredIssuingAuthorityRank'] =
        /executive\s*engineer|not\s*below\s*(?:the\s*)?rank\s*of/i.test(textLower)
          ? 'EXECUTIVE_ENGINEER_OR_ABOVE'
          : /\bgovt\b|\bgovernment\b|\bpsu\b|board|corporation/i.test(textLower)
            ? 'GOVT_OR_PSU'
            : 'ANY';

      // P1-3 (D4.4.57): Parse explicit work count for multi-work alternatives (e.g. Clause 4.1.5: 1x60%, 2x35%, 3x25%)
      let parsedMinWorksCount = 1;
      let parsedSimilarWorkMode: GenericTechnicalRule['similarWorkMode'] | undefined;
      if (ruleKind === 'SIMILAR_WORK') {
        if (/\b(?:three|3)\s+(?:[a-z/&-]+\s+){0,5}(?:works?|contracts?|projects?)\b/i.test(textLower)) {
          parsedMinWorksCount = 3;
          parsedSimilarWorkMode = 'THREE_WORKS';
        } else if (/\b(?:two|2)\s+(?:[a-z/&-]+\s+){0,5}(?:works?|contracts?|projects?)\b/i.test(textLower)) {
          parsedMinWorksCount = 2;
          parsedSimilarWorkMode = 'TWO_WORKS';
        } else if (/\b(?:one|1|single)\s+(?:[a-z/&-]+\s+){0,5}(?:work|contract|project)\b/i.test(textLower)) {
          parsedMinWorksCount = 1;
          parsedSimilarWorkMode = 'SINGLE_WORK';
        }
      }

      technicalRules.push({
        ruleId: crit.criterionId,
        title: crit.summary,
        ruleKind,
        omMetricMode:
          ruleKind === 'OM_EXPERIENCE'
            ? isOmAnnualPayout
              ? 'ANNUAL_PAYOUT'
              : 'PROJECT_COST'
            : undefined,
        similarWorkMode: parsedSimilarWorkMode,
        minWorkValueCr:
          ruleKind === 'SIMILAR_WORK' || ruleKind === 'OM_EXPERIENCE' ? valCr : null,
        minWorksCount: parsedMinWorksCount,
        requiredPhysicalValue: ruleKind === 'PHYSICAL_QUANTITY' ? rawNum : null,
        requiredPhysicalUnit: ruleKind === 'PHYSICAL_QUANTITY' ? rawUnitStr || null : null,
        requiredMinDiameterMm: ruleKind === 'PHYSICAL_QUANTITY' && diaMatch ? Number(diaMatch[1]) : null,
        excludeSubcontracted: !permitSubcontract,
        requiredIssuingAuthorityRank: authorityRank,
        requiredKeywords: keywords,
        requiredQuantity: ruleKind === 'EQUIPMENT' && qtyMatch ? Number(qtyMatch[1]) : undefined,
        minExperienceYears: expYearsMatch ? Number(expYearsMatch[1]) : undefined,
        alternativeGroupId: crit.alternativeGroupId ?? null,
        sourcePage: crit.sourcePage,
        clauseNumber: crit.clauseNumber,
        verbatimQuote: crit.verbatimQuote,
        evidenceVerified: crit.isVerified,
        tenderVerificationStatus: crit.verificationStatus,
        extractedValue: crit.extractedNumericValue ?? crit.normalizedNumericValue ?? null,
        extractedUnit: crit.extractedUnit ?? crit.normalizedUnit ?? null,
      });
    } else {
      const combinedOtherText = `${keyLower} ${textLower}`;
      const isOtherEquipment =
        /\b(?:equipment|machinery|excavator|crane|utility\s+vehicle|pickup\s+(?:truck|vehicle)|field\s+vehicle)\b/i.test(
          combinedOtherText
        );
      const isOtherPersonnel =
        !isOtherEquipment &&
        (/\b(?:o&m|site|project|maintenance)\s+(?:manager|engineer)\b|\b(?:key\s+personnel|manpower|cv\s+required|deploy(?:ment)?\s+of\s+(?:staff|personnel))\b/i.test(
          combinedOtherText
        ) &&
          !/not\s*below\s*(?:the\s*)?rank\s*of/i.test(combinedOtherText));

      if (isOtherEquipment || isOtherPersonnel) {
        const expYearsMatch = textLower.match(/(\d+)\s*years?\s*(?:of\s*)?(?:relevant\s*)?experience/);
        const qtyMatch = textLower.match(/(?:min(?:imum)?|at\s*least)?\s*(\d+)\s*(?:nos\.?|units?|numbers?|excavators?|trucks?|vehicles?)/i);
        technicalRules.push({
          ruleId: crit.criterionId,
          title: crit.summary,
          ruleKind: isOtherEquipment ? 'EQUIPMENT' : 'PERSONNEL',
          readinessDomain: 'PROPOSAL_READINESS',
          requiredQuantity: isOtherEquipment && qtyMatch ? Number(qtyMatch[1]) : isOtherEquipment ? 1 : undefined,
          minExperienceYears: isOtherPersonnel && expYearsMatch ? Number(expYearsMatch[1]) : undefined,
          alternativeGroupId: crit.alternativeGroupId ?? null,
          sourcePage: crit.sourcePage,
          clauseNumber: crit.clauseNumber,
          verbatimQuote: crit.verbatimQuote,
          evidenceVerified: crit.isVerified,
          tenderVerificationStatus: crit.verificationStatus,
          extractedValue: crit.extractedNumericValue ?? crit.normalizedNumericValue ?? null,
          extractedUnit: crit.extractedUnit ?? crit.normalizedUnit ?? null,
        });
        continue;
      }

      let ruleKind: GenericOtherRule['ruleKind'] = 'INFORMATIONAL';
      const isBidderPriorTerminationDisq =
        /\b(?:earlier|previous|prior|past)\s+(?:contract\s+)?terminat|terminat(?:ed|ion)\s+(?:on\s+account\s+of|due\s+to)\s+poor\s+performance|whose\s+contracts?\s+(?:are|were)\s+(?:earlier\s+)?terminated/i.test(
          combinedOtherText
        );
      const isBidderBankruptcyDisq =
        /\b(?:bankrupt(?:cy)?|insolvenc(?:y|ies)|insolvent|winding[- ]?up|liquidation)\b/i.test(combinedOtherText);

      if (/blacklist|debar/i.test(combinedOtherText)) ruleKind = 'BLACKLISTING';
      else if (isBidderPriorTerminationDisq || isBidderBankruptcyDisq) ruleKind = 'LITIGATION';
      else if (/jv|joint\s*venture|consortium/i.test(combinedOtherText)) ruleKind = 'JV_POLICY';
      else if (/\b(?:stamp|affidavit|form|emd|checklist|mou|memorandum\s*of\s*understanding)\b|bid\s*validity/i.test(combinedOtherText)) {
        ruleKind = 'CHECKLIST_DOCUMENT';
      }

      otherRules.push({
        ruleId: crit.criterionId,
        title: crit.summary,
        ruleKind,
        sourcePage: crit.sourcePage,
        clauseNumber: crit.clauseNumber,
        verbatimQuote: crit.verbatimQuote,
        evidenceVerified: crit.isVerified,
        tenderVerificationStatus: crit.verificationStatus,
        extractedValue: crit.extractedNumericValue ?? crit.normalizedNumericValue ?? null,
        extractedUnit: crit.extractedUnit ?? crit.normalizedUnit ?? null,
      });
    }
  }

  // D4.4.68: Deterministic OR-group synthesis for ungrouped multi-tier Similar Work alternatives
  // (e.g. Clause 4.1.5: 1x60% OR 2x35% OR 3x25%) and O&M experience alternatives (Option 1 OR Option 2)
  const ungroupedSimilarByScope = new Map<string, GenericTechnicalRule[]>();
  for (const r of technicalRules) {
    if (
      r.ruleKind === 'SIMILAR_WORK' &&
      !r.alternativeGroupId &&
      typeof r.minWorkValueCr === 'number' &&
      r.minWorkValueCr > 0
    ) {
      const scopeKey = r.clauseNumber ? `cl_${r.clauseNumber.trim().toLowerCase()}` : `p_${r.sourcePage ?? 'unknown'}`;
      if (!ungroupedSimilarByScope.has(scopeKey)) ungroupedSimilarByScope.set(scopeKey, []);
      ungroupedSimilarByScope.get(scopeKey)!.push(r);
    }
  }
  for (const [scopeKey, rules] of ungroupedSimilarByScope.entries()) {
    const distinctCounts = new Set(rules.map((r) => r.minWorksCount ?? 1));
    if (rules.length >= 2 && distinctCounts.size >= 2) {
      const groupId = `similar_work_alt_${scopeKey}`;
      for (const r of rules) {
        r.alternativeGroupId = groupId;
      }
      altGroupBuckets.set(groupId, {
        category: 'TECHNICAL',
        ids: rules.map((r) => r.ruleId),
      });
    }
  }

  const ungroupedOmByScope = new Map<string, GenericTechnicalRule[]>();
  for (const r of technicalRules) {
    if (
      r.ruleKind === 'OM_EXPERIENCE' &&
      !r.alternativeGroupId &&
      typeof r.minWorkValueCr === 'number' &&
      r.minWorkValueCr > 0
    ) {
      const scopeKey = `p_${r.sourcePage ?? 'unknown'}`;
      if (!ungroupedOmByScope.has(scopeKey)) ungroupedOmByScope.set(scopeKey, []);
      ungroupedOmByScope.get(scopeKey)!.push(r);
    }
  }
  for (const [scopeKey, rules] of ungroupedOmByScope.entries()) {
    const distinctModes = new Set(rules.map((r) => r.omMetricMode || 'PROJECT_COST'));
    const distinctThresholds = new Set(rules.map((r) => r.minWorkValueCr));
    if (rules.length >= 2 && (distinctModes.size >= 2 || distinctThresholds.size >= 2)) {
      const groupId = `om_experience_alt_${scopeKey}`;
      for (const r of rules) {
        r.alternativeGroupId = groupId;
      }
      altGroupBuckets.set(groupId, {
        category: 'TECHNICAL',
        ids: rules.map((r) => r.ruleId),
      });
    }
  }

  const alternativeGroups: GenericAlternativeGroupSpec[] = Array.from(altGroupBuckets.entries()).map(
    ([groupId, data]) => ({
      groupId,
      label: `Alternative Scenario Group (${groupId})`,
      category: data.category,
      combinator: 'OR',
      memberRuleIds: data.ids,
    })
  );

  return {
    tenderTitle: params.tenderTitle,
    tenderReference: params.tenderReference,
    estimatedCostCr: params.estimatedCostCr,
    financialRules,
    technicalRules,
    otherRules,
    alternativeGroups,
    jvPolicy: parseJvPolicyFromVerifiedCriteria(params.verifiedCriteria),
    completenessReport: params.completenessReport ?? null,
    conflictReport: params.conflictReport ?? null,
  };
}
