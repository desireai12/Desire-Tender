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
  HistoricalReferenceHint,
  VerifiedCompanyKnowledgeBundle,
  VerifiedCredentialBase,
} from './verifiedCompanyKnowledge';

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
    | 'NET_WORTH'
    | 'SOLVENCY'
    | 'BID_CAPACITY';
  requiredAmountCr: number | null;
  requiredYearsCount?: number;
  windowYearsCount?: number;
  targetFinancialYear?: string | null;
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
    | 'WORK_COMPLETION_CERT_AUTHORITY'
    | 'REGISTRATION'
    | 'ISO_OR_LICENCE'
    | 'EQUIPMENT'
    | 'PERSONNEL';
  similarWorkMode?: 'SINGLE_WORK' | 'TWO_WORKS' | 'THREE_WORKS' | 'CUMULATIVE_VALUE';
  minWorkValueCr?: number | null;
  minWorksCount?: number;
  minDurationYears?: number | null;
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
  sourceQuote?: string;
  financialFormula: FinancialCombinationFormula;
  technicalFormula: TechnicalCombinationFormula;
  leadMinFinancialSharePct?: number | null;
  partnerMinFinancialSharePct?: number | null;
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

export interface GenericTenderEvaluationReport {
  tenderTitle: string;
  tenderReference?: string;
  evaluationDateIso: string;
  evaluationMode: 'DESIRE_ALONE' | 'JOINT_VENTURE';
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
  };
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

function evaluateFinancialRule(
  rule: GenericFinancialRule,
  lead: VerifiedCompanyKnowledgeBundle,
  partner: VerifiedCompanyKnowledgeBundle | null,
  jvPolicy: GenericTenderJvPolicy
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

  if (rule.ruleKind === 'ANNUAL_TURNOVER_N_OF_M') {
    const reqCr = rule.requiredAmountCr ?? 0;
    const reqYears = rule.requiredYearsCount ?? 1;
    const fyList = getEffectiveTurnoverByFy(lead, partner, jvPolicy);
    const windowYears = rule.windowYearsCount ? fyList.slice(-rule.windowYearsCount) : fyList;
    const mults = rule.escalationMultipliers || {};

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
    const reqCr = rule.requiredAmountCr ?? 0;
    const lRec = lead.financials.threeYearAverageTurnover;
    if (!lRec.isVerified || typeof lRec.amountCr !== 'number') {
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
      } else if (jvPolicy.financialFormula === 'WEIGHTED_SUM') {
        const ls = jvPolicy.leadMinFinancialSharePct ?? 0.6;
        achieved = Number((lRec.amountCr * ls + pVal * (1 - ls)).toFixed(2));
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
    const reqCr = rule.requiredAmountCr ?? 0;
    const pRec = lead.financials.peakTurnover;
    if (!pRec.isVerified || typeof pRec.amountCr !== 'number') {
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
    const reqCr = rule.requiredAmountCr ?? 0;
    const targetRec = rule.targetFinancialYear
      ? lead.financials.netWorthRecords.find((n) => n.financialYear === rule.targetFinancialYear)
      : lead.financials.latestVerifiedNetWorth;

    if (!targetRec || !targetRec.isVerified || typeof targetRec.amountCr !== 'number') {
      return {
        ...baseItem,
        status: 'CANNOT_CHECK',
        requirementSummary: `Net Worth >= ₹${reqCr} Cr${rule.targetFinancialYear ? ` (${rule.targetFinancialYear})` : ''}`,
        companyEvidenceSummary: targetRec
          ? `${targetRec.label}: ${targetRec.verificationStatus} (${targetRec.notes || 'null'})`
          : 'No verified net worth record found for target FY.',
        reasoning: `Cannot verify Net Worth: ${rule.targetFinancialYear ? `Net worth for ${rule.targetFinancialYear}` : 'Net worth'} is ${targetRec?.verificationStatus || 'MISSING'}.`,
        companyEvidenceRefs: targetRec
          ? [
              {
                recordId: targetRec.recordId,
                label: targetRec.label,
                sourceDocument: targetRec.sourceDocument,
                sourcePageOrRef: targetRec.sourcePageOrRef,
                verificationStatus: targetRec.verificationStatus,
                valueUsed: null,
              },
            ]
          : [],
      };
    }

    const passed = targetRec.amountCr >= reqCr && targetRec.amountCr > 0;
    return {
      ...baseItem,
      status: passed ? 'PASS' : 'FAIL',
      requirementSummary: `Net Worth >= ₹${reqCr} Cr (${targetRec.financialYear})`,
      companyEvidenceSummary: `${targetRec.label}: ₹${targetRec.amountCr} Cr`,
      reasoning: passed
        ? `Verified Net Worth ₹${targetRec.amountCr} Cr (${targetRec.financialYear}) satisfies >= ₹${reqCr} Cr.`
        : `Verified Net Worth ₹${targetRec.amountCr} Cr is below ₹${reqCr} Cr.`,
      companyEvidenceRefs: [
        {
          recordId: targetRec.recordId,
          label: targetRec.label,
          sourceDocument: targetRec.sourceDocument,
          sourcePageOrRef: targetRec.sourcePageOrRef,
          verificationStatus: targetRec.verificationStatus,
          valueUsed: targetRec.amountCr,
        },
      ],
    };
  }

  if (rule.ruleKind === 'SOLVENCY') {
    const reqCr = rule.requiredAmountCr ?? 0;
    const sol = lead.solvency;
    const ref: GenericCompanyEvidenceRef = toCompanyEvidenceRef(sol, sol.amountCr);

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
      partner && partner.solvency.isVerified && jvPolicy.financialFormula !== 'LEAD_ONLY'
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

  // BID_CAPACITY fallback
  return {
    ...baseItem,
    status: 'CANNOT_CHECK',
    requirementSummary: rule.title,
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
  jvPolicy: GenericTenderJvPolicy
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
      jvPolicy.technicalFormula !== 'FORMULA_NOT_SPECIFIED' &&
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
  jvPolicy: GenericTenderJvPolicy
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
    const status: CriterionStatus =
      !partnerRequested
        ? 'PASS'
        : jvPolicy.status === 'PERMITTED' && jvPolicy.financialFormula !== 'FORMULA_NOT_SPECIFIED'
          ? 'PASS'
          : 'FAIL';

    return {
      ...baseItem,
      status,
      requirementSummary: `JV Policy: ${jvPolicy.status}`,
      companyEvidenceSummary: partnerRequested
        ? `JV Partner Selected: ${partner?.companyName} (Policy=${jvPolicy.status})`
        : `Standalone Bid (Desire Alone) — Policy=${jvPolicy.status}`,
      reasoning: jvPolicy.reason,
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

  // CHECKLIST_DOCUMENT / LITIGATION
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
    referenceHints?: HistoricalReferenceHint[];
  }
): GenericTenderEvaluationReport {
  const partnerKnowledge = options?.partnerKnowledge ?? null;
  const partnerRequested = partnerKnowledge !== null;

  // Enforce 3-state JV policy strictly: never pool partner unless PERMITTED & explicit formula
  let jvPoolingPermitted = false;
  let jvRuleStatus: CriterionStatus = 'PASS';
  let effectivePartner: VerifiedCompanyKnowledgeBundle | null = null;

  if (partnerRequested) {
    if (spec.jvPolicy.status === 'PROHIBITED') {
      jvPoolingPermitted = false;
      jvRuleStatus = 'FAIL';
    } else if (spec.jvPolicy.status === 'NOT_SPECIFIED') {
      jvPoolingPermitted = false;
      jvRuleStatus = 'FAIL';
    } else if (spec.jvPolicy.financialFormula === 'FORMULA_NOT_SPECIFIED') {
      jvPoolingPermitted = false;
      jvRuleStatus = 'FAIL';
    } else {
      jvPoolingPermitted = true;
      jvRuleStatus = 'PASS';
      effectivePartner = partnerKnowledge;
    }
  }

  const enrichItem = (
    item: GenericEvaluatedItem,
    rule: {
      tenderVerificationStatus?: VerificationStatus;
      evidenceVerified: boolean;
      extractedValue?: number | string | null;
      extractedUnit?: string | null;
      requiredAmountCr?: number | null;
      minWorkValueCr?: number | null;
    }
  ): GenericEvaluatedItem => ({
    ...item,
    displayStatus: toDisplayEvaluationStatus(item.status),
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
  });

  // Evaluate each section strictly in order: Financial -> Technical -> Others
  const financialItems = spec.financialRules.map((r) =>
    enrichItem(evaluateFinancialRule(r, leadKnowledge, effectivePartner, spec.jvPolicy), r)
  );
  const technicalItems = spec.technicalRules.map((r) =>
    enrichItem(evaluateTechnicalRule(r, leadKnowledge, effectivePartner, spec.jvPolicy), r)
  );
  const otherItems = spec.otherRules.map((r) =>
    enrichItem(evaluateOtherRule(r, leadKnowledge, partnerKnowledge, spec.jvPolicy), r)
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
    (spec.completenessReport ? spec.completenessReport.canProduceDefinitiveVerdict : true) &&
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
    legacyVerdictText = `Cannot determine (${pendingItem?.reasoning || 'Verification required for pending criteria'})`;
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

  return {
    tenderTitle: spec.tenderTitle,
    tenderReference: spec.tenderReference,
    evaluationDateIso: leadKnowledge.evaluationDateIso,
    evaluationMode: partnerRequested ? 'JOINT_VENTURE' : 'DESIRE_ALONE',
    evaluatedEntities: {
      leadCompanyId: leadKnowledge.companyId,
      leadCompanyName: leadKnowledge.companyName,
      partnerCompanyId: partnerKnowledge?.companyId ?? null,
      partnerCompanyName: partnerKnowledge?.companyName ?? null,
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
      reason: spec.jvPolicy.reason,
      sourcePage: spec.jvPolicy.sourcePage,
      sourceQuote: spec.jvPolicy.sourceQuote,
    },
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

function parseJvPolicyFromVerifiedCriteria(criteria: VerifiedEvidenceCriterion[]): GenericTenderJvPolicy {
  const jvCriteria = criteria.filter(
    (c) =>
      /jv|joint venture|consortium|single[- ]entity/i.test(
        `${c.parameterKey || ''} ${c.summary} ${c.verbatimQuote}`
      )
  );

  for (const jc of jvCriteria) {
    const txt = `${jc.summary} ${jc.verbatimQuote}`.toLowerCase();
    if (
      /not\s*(?:allowed|permitted|eligible)|prohibited|no\s*joint\s*venture|single[- ]entity|omission/i.test(
        txt
      )
    ) {
      return {
        status: 'PROHIBITED',
        reason: `JV Prohibited per extracted clause (p.${jc.sourcePage}): "${jc.verbatimQuote}"`,
        sourcePage: jc.sourcePage,
        sourceQuote: jc.verbatimQuote,
        financialFormula: 'LEAD_ONLY',
        technicalFormula: 'LEAD_ONLY',
      };
    }
  }

  for (const jc of jvCriteria) {
    const txt = `${jc.summary} ${jc.verbatimQuote}`.toLowerCase();
    if (/joint\s*venture|consortium/.test(txt) && /(?:allowed|permitted|eligible|lead\s*partner)/.test(txt)) {
      const leadMatch = txt.match(/lead\s*(?:partner|member)?\s*[^\d%]{0,25}(\d{1,2})%/i);
      const partnerMatch = txt.match(/(?:other|each)\s*(?:partner|member)\s*[^\d%]{0,25}(\d{1,2})%/i);

      let finFormula: FinancialCombinationFormula = 'FORMULA_NOT_SPECIFIED';
      if (/weighted|equity\s*share|proportion/.test(txt)) finFormula = 'WEIGHTED_SUM';
      else if (/arithmetic\s*sum|combined\s*turnover|added\s*together/.test(txt)) finFormula = 'ARITHMETIC_POOL';
      else if (/lead\s*(?:partner|member)\s*alone/.test(txt)) finFormula = 'LEAD_ONLY';

      let techFormula: TechnicalCombinationFormula = 'FORMULA_NOT_SPECIFIED';
      if (/lead\s*(?:partner|member)\s*alone|not\s*be\s*pooled/.test(txt)) techFormula = 'LEAD_ONLY';
      else if (/combined\s*experience|jointly\s*meet/.test(txt)) techFormula = 'COMBINED_EXPERIENCE';

      return {
        status: 'PERMITTED',
        reason: `JV Permitted per extracted clause (p.${jc.sourcePage})`,
        sourcePage: jc.sourcePage,
        sourceQuote: jc.verbatimQuote,
        financialFormula: finFormula,
        technicalFormula: techFormula,
        leadMinFinancialSharePct: leadMatch ? Number(leadMatch[1]) / 100 : null,
        partnerMinFinancialSharePct: partnerMatch ? Number(partnerMatch[1]) / 100 : null,
        nonPoolableCredentials: techFormula === 'LEAD_ONLY' ? ['technical_work_experience'] : [],
      };
    }
  }

  return {
    status: 'NOT_SPECIFIED',
    reason:
      'JV / Consortium participation is NOT_SPECIFIED in extracted tender clauses; automatic credential pooling is blocked.',
    financialFormula: 'FORMULA_NOT_SPECIFIED',
    technicalFormula: 'FORMULA_NOT_SPECIFIED',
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

    if (crit.criterionType === 'FINANCIAL') {
      let ruleKind: GenericFinancialRule['ruleKind'] = 'ANNUAL_TURNOVER_N_OF_M';
      if (/solvency|bank\s*solvency/i.test(`${keyLower} ${textLower}`)) ruleKind = 'SOLVENCY';
      else if (/net\s*worth/i.test(`${keyLower} ${textLower}`)) ruleKind = 'NET_WORTH';
      else if (/average|avg/i.test(textLower)) ruleKind = 'THREE_YEAR_AVG_TURNOVER';
      else if (/peak/i.test(textLower)) ruleKind = 'PEAK_TURNOVER';
      else if (/bid\s*capacity/i.test(`${keyLower} ${textLower}`)) ruleKind = 'BID_CAPACITY';

      const threeOfFive = /3\s*(?:financial\s*)?years?\s*(?:out\s*of|in)\s*(?:last\s*)?5/i.test(textLower);
      const fyMatch = `${crit.summary} ${crit.verbatimQuote}`.match(/\bFY\s*20\d{2}-\d{2}\b/i);
      financialRules.push({
        ruleId: crit.criterionId,
        title: crit.summary,
        ruleKind,
        requiredAmountCr: valCr,
        requiredYearsCount: threeOfFive ? 3 : 1,
        windowYearsCount: threeOfFive ? 5 : undefined,
        targetFinancialYear: fyMatch ? fyMatch[0].toUpperCase().replace(/\s+/, ' ') : null,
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
    } else if (crit.criterionType === 'TECHNICAL') {
      const combinedTechText = `${keyLower} ${textLower}`;
      const isCertAuthorityOnly =
        valCr === null &&
        /(?:experience|completion|work\s+completion|performance)\s*cert/i.test(combinedTechText) &&
        /(?:executive\s*engineer|not\s*below\s*(?:the\s*)?rank\s*of|issuing\s*authority|signatory)/i.test(combinedTechText);

      let ruleKind: GenericTechnicalRule['ruleKind'] = 'SIMILAR_WORK';
      if (isCertAuthorityOnly) {
        ruleKind = 'WORK_COMPLETION_CERT_AUTHORITY';
      } else if (/similar[_\s]|similar\s+work|executed.*project|work\s*order|completion\s*cert/i.test(combinedTechText)) {
        ruleKind = 'SIMILAR_WORK';
      } else if (/registration|class[- ]*['"]?a|wrd|r&b|phed|pwd/i.test(combinedTechText)) {
        ruleKind = 'REGISTRATION';
      } else if (/iso|licen[cs]e|electrical|bee/i.test(combinedTechText)) {
        ruleKind = 'ISO_OR_LICENCE';
      } else if (/equipment|machinery|excavator|crane|vehicle|truck|pump/i.test(combinedTechText)) {
        ruleKind = 'EQUIPMENT';
      } else if (
        /\b(?:o&m|site|project|maintenance)\s+(?:manager|engineer)\b|\b(?:personnel|staff|manpower|chemist|operator)\b/i.test(
          combinedTechText
        ) &&
        !/not\s*below\s*(?:the\s*)?rank\s*of/i.test(combinedTechText)
      ) {
        ruleKind = 'PERSONNEL';
      }

      const expYearsMatch = textLower.match(/(\d+)\s*years?\s*(?:of\s*)?(?:relevant\s*)?experience/);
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

      technicalRules.push({
        ruleId: crit.criterionId,
        title: crit.summary,
        ruleKind,
        minWorkValueCr: ruleKind === 'SIMILAR_WORK' ? valCr : null,
        minWorksCount: 1,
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
      if (/blacklist|debar/i.test(combinedOtherText)) ruleKind = 'BLACKLISTING';
      else if (/jv|joint\s*venture|consortium/i.test(combinedOtherText)) ruleKind = 'JV_POLICY';
      else if (/\b(?:stamp|affidavit|form|emd|checklist)\b|bid\s*validity/i.test(combinedOtherText)) {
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
