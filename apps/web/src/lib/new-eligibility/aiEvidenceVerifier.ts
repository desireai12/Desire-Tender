/**
 * Autonomous AI Evidence Verification & Authoritative Rule Reconciliation Engine (Phase D3M.1 / D3M.3)
 *
 * Bridges Gemini Vision tender extraction with Desire Energy's verified company knowledge
 * (`verifiedCompanyKnowledge.ts` / `companyMaster.ts`) while keeping existing deterministic
 * tender eligibility rules strictly authoritative.
 *
 * Governance & Safety Guarantees:
 *  1. Strictly autonomous — never requires human approval/rejection to generate final results.
 *  2. Produces all 14 auditable verification fields per criterion without exposing private CoT.
 *  3. Distinguishes: EVIDENCE_VERIFIED, EVIDENCE_FOUND, EVIDENCE_INSUFFICIENT,
 *     EVIDENCE_UNAVAILABLE, and EVIDENCE_AMBIGUOUS_OR_CONFLICTING.
 *  4. Sends grounded company knowledge records, reconstructed tables & footnotes, surrounding
 *     clauses, financial periods, and cross-page conflict/corrigendum context to Gemini in
 *     bounded chunks with strict `responseSchema` and `x-goog-api-key` header auth.
 *  5. Authoritative rule constraint: AI can NEVER upgrade a deterministic FAIL or CANNOT CHECK
 *     into PASS, and can NEVER fabricate company credentials. AI CAN downgrade a loose match
 *     into FAIL or CANNOT CHECK when evidence inspection reveals non-qualification, and all
 *     downgrades are propagated back to recompute section & overall verdicts.
 *  6. Strictly enforces `billingSafeguards.ts` (`UNKNOWN`/`PAID`/`PAYG` blocks live calls;
 *     uses configured stable Free-tier model `gemini-3.1-flash-lite` with zero hidden fallback
 *     to `gemini-3.8-flash` and zero paid fallback).
 */

import type {
  VerifiedCompanyKnowledgeBundle,
  SimilarWorkKnowledgeRecord,
  FinancialKnowledgeRecord,
  RegistrationKnowledgeRecord,
  IsoLicenceKnowledgeRecord,
  WorkOrderCertificateRecord,
} from './verifiedCompanyKnowledge';
import type {
  GenericEvaluatedItem,
  GenericTenderEvaluationReport,
  DisplayEvaluationStatus,
} from './genericTenderEvaluator';
import type { StructuredTablePayload } from './tableReconstructor';
import type { CrossPageConflictReport } from './crossPageConflictDetector';
import type { ExtractedClauseItem } from './geminiVisionClient';
import {
  propagateAnd,
  propagateNOfM,
  propagateOr,
  type CorporateQualificationStatus,
  type CriterionStatus,
  type OverallTenderVerdict,
  type ProposalReadinessStatus,
} from './tenderRuleAdapter';
import {
  verifyDeveloperApiFreeTier,
  enforceBillingGate,
  assertGoogleGeminiOnlyEndpoint,
  redactApiKeyFromMessage,
  classifyGeminiQuotaError,
  type DeveloperApiProjectInfo,
} from './billingSafeguards';
import { ELIGIBILITY_CONFIG, resolveConfiguredEligibilityGeminiModel } from '../eligibility.config';

export type EvidenceAssessmentState =
  | 'EVIDENCE_VERIFIED'
  | 'EVIDENCE_FOUND'
  | 'EVIDENCE_INSUFFICIENT'
  | 'EVIDENCE_UNAVAILABLE'
  | 'EVIDENCE_AMBIGUOUS_OR_CONFLICTING';

export interface StructuredAiCriterionVerification {
  criterion_id: string;
  category: 'Financial' | 'Technical' | 'Others';
  original_tender_requirement: string;
  interpreted_requirement: string;
  minimum_threshold_or_condition: string;
  tender_page_ref: string;
  company_evidence_identified: string;
  evidence_assessment_state: EvidenceAssessmentState;
  company_evidence_source_and_ref: string;
  extracted_company_values: string;
  comparison_or_calculation_performed: string;
  ai_verification_reasoning: string;
  evaluation_status: DisplayEvaluationStatus;
  missing_information: string | null;
  final_explanation: string;
  /** Authoritative rule constraint applied during reconciliation. */
  rule_constraint_applied: string;
  verification_mode: 'GEMINI_AI_RECONCILED' | 'AUTONOMOUS_EVIDENCE_AUDITOR';
  model_used?: string | null;
}

export interface SemanticWorkAssessment {
  qualifyingProjects: SimilarWorkKnowledgeRecord[];
  rejectedSimilarLookingProjects: Array<{
    projectId: string;
    projectName: string;
    reason: string;
  }>;
  unverifiedProjects: Array<{
    projectId: string;
    projectName: string;
    reason: string;
  }>;
}

export interface AiVerificationOptions {
  /** Optional Gemini API key — ONLY used when `developerApiProjectTier` is explicitly verified FREE. */
  geminiApiKey?: string;
  developerApiProjectTier?: DeveloperApiProjectInfo['developerApiProjectTier'];
  model?: string;
  fallbackModel?: string;
  /** When false (default in offline/UNKNOWN mode), runs deterministic semantic evidence auditor with 0 network calls. */
  enableLiveGeminiSemanticCheck?: boolean;
  /** Optional full extraction context so Gemini receives tables, footnotes, surrounding clauses & corrigenda. */
  reconstructedTables?: StructuredTablePayload[];
  conflictReport?: CrossPageConflictReport;
  extractedClauses?: ExtractedClauseItem[];
  /** Number of criteria per Gemini verification chunk (prevents output truncation on 41+ criteria tenders). */
  chunkSize?: number;
}

const PURE_SUPPLY_ONLY_RX = /\b(supply\s+only|material\s+supply|trading|pipe\s+supply\s+without\s+installation|only\s+supply\s+of)\b/i;
const REQUIRES_OM_OR_EXECUTION_RX = /\b(o\s*&\s*m|operation\s+and\s+maintenance|turnkey|epc|construction|commissioning|execution)\b/i;
const REQUIRES_PRIME_RX = /\b(prime\s+contractor|own\s+name|direct\s+experience|sub-?contract(?:or|ed)?\s+(?:not\s+permitted|excluded|barred))\b/i;
const WORK_COMPLETION_CERT_RX = /\b(experience\s+certificate|completion\s+certificate|work\s+completion|performance\s+certificate|executive\s+engineer|issuing\s+authority|client\s+certificate)\b/i;

/**
 * Deterministic JS semantic audit of company project records against a tender's similar-work
 * requirement so keyword overlap in a project title alone NEVER grants qualification.
 */
export function assessSimilarWorkSemantics(
  tenderQuoteAndSummary: string,
  requiredAmountCr: number | null,
  projects: SimilarWorkKnowledgeRecord[]
): SemanticWorkAssessment {
  const text = tenderQuoteAndSummary.toLowerCase();
  const requiresOmOrExecution = REQUIRES_OM_OR_EXECUTION_RX.test(text);
  const requiresPrime = REQUIRES_PRIME_RX.test(text);
  const requiresWaterOrSewage = /\b(water\s+supply|rwss|wtp|stp|sewerage|pumping|jal\s+jeevan|pipeline)\b/i.test(text);
  const requiresSolar = /\b(solar|pv|kusum|photovoltaic)\b/i.test(text);

  const qualifyingProjects: SimilarWorkKnowledgeRecord[] = [];
  const rejectedSimilarLookingProjects: SemanticWorkAssessment['rejectedSimilarLookingProjects'] = [];
  const unverifiedProjects: SemanticWorkAssessment['unverifiedProjects'] = [];

  for (const proj of projects) {
    const combinedDesc = `${proj.projectName} ${proj.scopeSummary} ${(proj.scopeTags || []).join(' ')} ${proj.projectCategory}`.toLowerCase();

    if (!proj.isVerified || proj.verificationStatus !== 'VERIFIED') {
      unverifiedProjects.push({
        projectId: proj.projectId,
        projectName: proj.projectName,
        reason: `Completion evidence is ${proj.verificationStatus} (${proj.sourceDocument} [${proj.sourcePageOrRef}]).`,
      });
      continue;
    }

    if (requiresPrime && proj.isSubcontracted) {
      rejectedSimilarLookingProjects.push({
        projectId: proj.projectId,
        projectName: proj.projectName,
        reason: 'Executed as subcontractor; tender requires prime contractor experience.',
      });
      continue;
    }

    if (requiresOmOrExecution && PURE_SUPPLY_ONLY_RX.test(combinedDesc)) {
      rejectedSimilarLookingProjects.push({
        projectId: proj.projectId,
        projectName: proj.projectName,
        reason: 'Pure material/pipe supply scope only; does not satisfy O&M / turnkey execution scope.',
      });
      continue;
    }

    if (requiresWaterOrSewage && !/\b(water|rwss|wtp|stp|sewer|pump|pipeline|jjm|phed|gwssb|o&m)\b/i.test(combinedDesc)) {
      rejectedSimilarLookingProjects.push({
        projectId: proj.projectId,
        projectName: proj.projectName,
        reason: `Domain mismatch (${proj.projectCategory}): scope does not cover water supply / pumping / O&M works.`,
      });
      continue;
    }

    if (requiresSolar && !/\b(solar|pv|kusum|photovoltaic|pump)\b/i.test(combinedDesc)) {
      rejectedSimilarLookingProjects.push({
        projectId: proj.projectId,
        projectName: proj.projectName,
        reason: `Domain mismatch (${proj.projectCategory}): scope does not cover Solar PV / pump installation.`,
      });
      continue;
    }

    if (typeof requiredAmountCr === 'number' && requiredAmountCr > 0 && proj.entityShareValueCr < requiredAmountCr) {
      rejectedSimilarLookingProjects.push({
        projectId: proj.projectId,
        projectName: proj.projectName,
        reason: `Verified entity-share value ₹${proj.entityShareValueCr.toFixed(2)} Cr is below threshold ₹${requiredAmountCr.toFixed(2)} Cr.`,
      });
      continue;
    }

    qualifyingProjects.push(proj);
  }

  return {
    qualifyingProjects,
    rejectedSimilarLookingProjects,
    unverifiedProjects,
  };
}

/**
 * Authoritative Rule Reconciliation Gate:
 * Ensures AI semantic judgement respects existing deterministic rules and NEVER
 * fabricates evidence or elevates a deterministic FAIL or CANNOT CHECK into PASS.
 */
export function reconcileAiWithAuthoritativeRules(
  deterministicStatus: DisplayEvaluationStatus,
  aiProposedStatus: DisplayEvaluationStatus,
  hasVerifiedEvidence: boolean
): { finalStatus: DisplayEvaluationStatus; ruleConstraintApplied: string } {
  if (deterministicStatus === 'INFO') {
    return {
      finalStatus: 'INFO',
      ruleConstraintApplied: 'Authoritative classification preserved as INFO (non-disqualifying contract/scope item).',
    };
  }
  if (deterministicStatus === 'FAIL') {
    return {
      finalStatus: 'FAIL',
      ruleConstraintApplied:
        aiProposedStatus === 'FAIL'
          ? 'Authoritative deterministic rule and evidence verification both confirmed FAIL.'
          : 'Authoritative deterministic rule FAIL enforced (AI cannot override a proven rule failure).',
    };
  }
  if (deterministicStatus === 'CANNOT CHECK') {
    if (aiProposedStatus === 'FAIL') {
      return {
        finalStatus: 'FAIL',
        ruleConstraintApplied: 'Evidence verification identified concrete disqualifying evidence; tightened from CANNOT CHECK to FAIL.',
      };
    }
    return {
      finalStatus: 'CANNOT CHECK',
      ruleConstraintApplied:
        aiProposedStatus === 'PASS'
          ? 'Authoritative missing-evidence guardrail enforced: CANNOT CHECK cannot be elevated to PASS without verified records.'
          : 'Authoritative missing/unverified evidence guardrail confirmed CANNOT CHECK.',
    };
  }
  // deterministicStatus === 'PASS'
  if (!hasVerifiedEvidence) {
    return {
      finalStatus: 'CANNOT CHECK',
      ruleConstraintApplied: 'Evidence provenance guardrail blocked PASS because no verified company evidence record was attached.',
    };
  }
  if (aiProposedStatus === 'FAIL') {
    return {
      finalStatus: 'FAIL',
      ruleConstraintApplied: 'Evidence verification downgraded loose match to FAIL (non-qualifying scope/period/certificate).',
    };
  }
  if (aiProposedStatus === 'CANNOT CHECK') {
    return {
      finalStatus: 'CANNOT CHECK',
      ruleConstraintApplied: 'Evidence verification flagged ambiguity/missing proof; downgraded PASS to CANNOT CHECK.',
    };
  }
  return {
    finalStatus: 'PASS',
    ruleConstraintApplied: 'Authoritative deterministic rule and verified company evidence both confirmed PASS.',
  };
}

function deriveEvidenceAssessmentState(
  item: GenericEvaluatedItem,
  finalStatus: DisplayEvaluationStatus
): EvidenceAssessmentState {
  if (finalStatus === 'INFO') {
    return item.companyEvidenceRefs.length > 0 ? 'EVIDENCE_FOUND' : 'EVIDENCE_UNAVAILABLE';
  }
  const hasAnyRef = item.companyEvidenceRefs.length > 0;
  const hasVerifiedRef = item.companyEvidenceRefs.some(
    (r) => r.verificationStatus === 'VERIFIED' && !r.isExpired
  );
  const hasExpiredRef = item.companyEvidenceRefs.some((r) => r.isExpired);
  const reasoningLower = String(item.reasoning || '').toLowerCase();

  if (reasoningLower.includes('conflict') || reasoningLower.includes('ambiguous')) {
    return 'EVIDENCE_AMBIGUOUS_OR_CONFLICTING';
  }
  if (finalStatus === 'PASS' && hasVerifiedRef) {
    return 'EVIDENCE_VERIFIED';
  }
  if (finalStatus === 'FAIL') {
    return hasAnyRef || hasExpiredRef ? 'EVIDENCE_INSUFFICIENT' : 'EVIDENCE_UNAVAILABLE';
  }
  if (hasAnyRef && !hasVerifiedRef) {
    return 'EVIDENCE_FOUND';
  }
  return hasAnyRef ? 'EVIDENCE_AMBIGUOUS_OR_CONFLICTING' : 'EVIDENCE_UNAVAILABLE';
}

function buildFinancialComparisonDetail(
  item: GenericEvaluatedItem,
  financialRecords: FinancialKnowledgeRecord[]
): { extractedValues: string; comparison: string } {
  const verifiedFin = financialRecords.filter((f) => f.isVerified && f.amountCr !== null);
  const topYears = verifiedFin
    .filter((f) => f.metric === 'ANNUAL_TURNOVER')
    .slice(0, 5)
    .map((f) => `${f.financialYear}: ₹${f.amountCr} Cr`);
  const netWorth = verifiedFin.find((f) => f.metric === 'NET_WORTH');
  const extractedValues =
    item.companyEvidenceRefs.length > 0
      ? item.companyEvidenceRefs
        .map((r) => `${r.label}: ${r.valueUsed !== null ? String(r.valueUsed) : 'verified'}`)
        .join(' | ')
      : topYears.length > 0
        ? topYears.join(', ')
        : netWorth
          ? `Net Worth (${netWorth.financialYear}): ₹${netWorth.amountCr} Cr`
          : item.companyEvidenceSummary;

  const thresholdText =
    item.extractedValue !== null && item.extractedValue !== undefined
      ? `${item.extractedValue}${item.extractedUnit ? ` ${item.extractedUnit}` : ''}`
      : item.requirementSummary;

  const comparison = `Required: ${thresholdText} vs Verified Company Record: ${item.companyEvidenceSummary}`;
  return { extractedValues, comparison };
}

function buildWorkCompletionCertDetail(
  item: GenericEvaluatedItem,
  workCerts: WorkOrderCertificateRecord[],
  projects: SimilarWorkKnowledgeRecord[]
): {
  extractedValues: string;
  comparison: string;
  proposedStatus: DisplayEvaluationStatus;
  reasoning: string;
} {
  const verifiedCerts = workCerts.filter((c) => c.isVerified && !c.isScannedUnverified);
  const unverifiedCerts = workCerts.filter((c) => !c.isVerified || c.isScannedUnverified);
  const requiresEeRank = /executive\s+engineer|not\s+below\s+the\s+rank/i.test(
    `${item.title} ${item.verbatimQuote}`
  );
  const projectsWithRank = projects.filter(
    (p) => p.isVerified && Boolean(p.issuingAuthorityRank && p.issuingAuthorityRank.trim())
  );

  const extractedValues =
    verifiedCerts.length > 0
      ? verifiedCerts
        .map((c) => `${c.projectName} (${c.certificateRef}, ₹${c.certifiedValueCr} Cr, ${c.verificationStatus})`)
        .join(' | ')
      : unverifiedCerts.length > 0
        ? `Only unverified/scanned certificates (${unverifiedCerts.map((c) => c.projectName).join(', ')})`
        : 'No work completion certificates found in company register';

  if (verifiedCerts.length === 0) {
    return {
      extractedValues,
      comparison: `Audited ${workCerts.length} work completion certificate(s): 0 verified, ${unverifiedCerts.length} unverified/scanned.`,
      proposedStatus: 'CANNOT CHECK',
      reasoning:
        unverifiedCerts.length > 0
          ? `Found ${unverifiedCerts.length} scanned/unverified certificate(s) only; verified work completion certificate required.`
          : 'No verified work completion certificate available in company register.',
    };
  }

  if (requiresEeRank && projectsWithRank.length === 0) {
    return {
      extractedValues,
      comparison: `Audited ${verifiedCerts.length} verified work certificate(s) (${unverifiedCerts.length} scanned/unverified excluded); signatory officer rank (Executive Engineer or above) is not explicitly recorded in Company Master metadata.`,
      proposedStatus: 'CANNOT CHECK',
      reasoning: `Verified work order/experience certificates exist (${verifiedCerts.length} verified), but issuing officer rank (Executive Engineer or above) is not recorded in structured Company Master metadata — manual certificate signatory verification required.`,
    };
  }

  return {
    extractedValues,
    comparison: `Audited ${verifiedCerts.length} verified work completion certificate(s) against tender issuing-authority & completion condition (${unverifiedCerts.length} unverified scanned certificate(s) excluded).`,
    proposedStatus:
      item.displayStatus ?? (item.status === 'CANNOT_CHECK' ? 'CANNOT CHECK' : item.status),
    reasoning: `${item.reasoning} Verified ${verifiedCerts.length} completion/experience certificate(s); excluded ${unverifiedCerts.length} unverified record(s).`,
  };
}

function buildCertificateCheckDetail(
  item: GenericEvaluatedItem,
  regs: RegistrationKnowledgeRecord[],
  isos: IsoLicenceKnowledgeRecord[]
): { extractedValues: string; comparison: string; hasExpiredOrMissing: boolean } {
  const relevantRefs = item.companyEvidenceRefs;
  const expiredRef = relevantRefs.find((r) => r.isExpired);
  const extractedValues =
    relevantRefs.length > 0
      ? relevantRefs
        .map(
          (r) =>
            `${r.label} (${r.verificationStatus}${r.validUpto ? `, valid upto ${r.validUpto}` : ''}${r.isExpired ? ', EXPIRED' : ''})`
        )
        .join(' | ')
      : regs.length > 0 || isos.length > 0
        ? item.companyEvidenceSummary
        : 'No matching verified certificate found';

  const comparison = expiredRef
    ? `Certificate "${expiredRef.label}" expired on ${expiredRef.validUpto || 'earlier date'} — fails validity requirement.`
    : `Checked tender registration/licence condition (${item.requirementSummary}) against verified company certificates.`;

  return { extractedValues, comparison, hasExpiredOrMissing: Boolean(expiredRef) };
}

function hasExplicitVerifiedProvenance(
  item: GenericEvaluatedItem,
  detStatus: DisplayEvaluationStatus
): boolean {
  if (item.companyEvidenceRefs.some((r) => r.verificationStatus === 'VERIFIED' && !r.isExpired)) {
    return true;
  }
  // JV policy gate is determined from tender clauses + JV partner selection rather than a company certificate file
  const isVerifiedJvPolicyGate =
    item.category === 'OTHERS' &&
    item.readinessDomain === 'CORPORATE_QUALIFICATION' &&
    detStatus === 'PASS' &&
    /^JV Policy:\s*(PERMITTED|PROHIBITED|NOT_SPECIFIED)$/i.test(item.requirementSummary.trim());
  return isVerifiedJvPolicyGate;
}

/**
 * Autonomously verifies a single evaluated criterion against the verified company knowledge bundle
 * using deterministic evidence rules and reconciles with authoritative constraints.
 */
export function verifyCriterionAutonomously(
  item: GenericEvaluatedItem,
  leadKnowledge: VerifiedCompanyKnowledgeBundle,
  partnerKnowledge: VerifiedCompanyKnowledgeBundle | null = null
): StructuredAiCriterionVerification {
  const detStatus: DisplayEvaluationStatus =
    item.displayStatus ??
    (item.status === 'CANNOT_CHECK' ? 'CANNOT CHECK' : item.status);

  const catLabel: 'Financial' | 'Technical' | 'Others' =
    item.category === 'FINANCIAL'
      ? 'Financial'
      : item.category === 'TECHNICAL'
        ? 'Technical'
        : 'Others';

  const allProjects = [
    ...leadKnowledge.similarWorks,
    ...(partnerKnowledge ? partnerKnowledge.similarWorks : []),
  ];
  const allWorkCerts = [
    ...leadKnowledge.workOrdersAndCertificates,
    ...(partnerKnowledge ? partnerKnowledge.workOrdersAndCertificates : []),
  ];

  let aiProposedStatus: DisplayEvaluationStatus = detStatus;
  let extractedCompanyValues = item.companyEvidenceSummary || 'No verified company value available';
  let comparisonPerformed = `Compared tender requirement (${item.requirementSummary}) against ${item.companyEvidenceSummary || 'verified company records'}.`;
  let aiReasoning = item.reasoning;

  const combinedTitleAndQuote = `${item.title} ${item.verbatimQuote}`;
  const isWorkCompletionCertItem =
    catLabel === 'Technical' && WORK_COMPLETION_CERT_RX.test(combinedTitleAndQuote);

  const isSimilarWorkItem =
    catLabel === 'Technical' &&
    !isWorkCompletionCertItem &&
    /similar\b[\w\s&/()-]{0,50}\b(?:work|works|project|projects|scheme|contract|experience)|completed\b[\w\s&/()-]{0,50}\b(?:work|works|project|projects|operation)|work\s+experience|o\s*&\s*m\s+experience|executed/i.test(
      combinedTitleAndQuote
    );

  const isCertOrRegItem =
    !isWorkCompletionCertItem &&
    /\b(registration|class-?a+|electrical\s+licen|iso\s*\d|gst|pan|epf|enlistment|accreditation)\b/i.test(
      combinedTitleAndQuote
    );

  if (catLabel === 'Financial') {
    const finRecords: FinancialKnowledgeRecord[] = [
      ...leadKnowledge.financials.annualTurnovers,
      leadKnowledge.financials.threeYearAverageTurnover,
      leadKnowledge.financials.peakTurnover,
      ...leadKnowledge.financials.netWorthRecords,
    ];
    const finDetail = buildFinancialComparisonDetail(item, finRecords);
    extractedCompanyValues = finDetail.extractedValues;
    comparisonPerformed = finDetail.comparison;
  } else if (isWorkCompletionCertItem) {
    const certAudit = buildWorkCompletionCertDetail(item, allWorkCerts, allProjects);
    extractedCompanyValues = certAudit.extractedValues;
    comparisonPerformed = certAudit.comparison;
    aiProposedStatus = certAudit.proposedStatus;
    aiReasoning = certAudit.reasoning;
  } else if (isSimilarWorkItem) {
    const reqCr =
      typeof item.extractedValue === 'number' &&
        (!item.extractedUnit || /^cr/i.test(item.extractedUnit))
        ? item.extractedValue
        : null;
    const sem = assessSimilarWorkSemantics(
      `${item.title} ${item.requirementSummary} ${item.verbatimQuote}`,
      reqCr,
      allProjects
    );
    if (sem.qualifyingProjects.length > 0) {
      extractedCompanyValues = sem.qualifyingProjects
        .map(
          (p) =>
            `${p.projectName} (${p.projectCategory}, Share ₹${p.entityShareValueCr.toFixed(2)} Cr, Completed ${p.completionYear}, Prime=${!p.isSubcontracted})`
        )
        .join(' | ');
      comparisonPerformed = `Audited ${allProjects.length} company project(s): ${sem.qualifyingProjects.length} verified qualifying project(s) match scope, prime status, completion, and threshold; ${sem.rejectedSimilarLookingProjects.length} non-qualifying; ${sem.unverifiedProjects.length} unverified.`;
      aiReasoning = `${item.reasoning} Semantic scope audit verified ${sem.qualifyingProjects.length} qualifying project(s) (${sem.qualifyingProjects[0].sourceDocument} [${sem.qualifyingProjects[0].sourcePageOrRef}]).`;
    } else if (sem.rejectedSimilarLookingProjects.length > 0 && sem.unverifiedProjects.length === 0) {
      aiProposedStatus = 'FAIL';
      const rejectedSummary = sem.rejectedSimilarLookingProjects
        .map((r) => `${r.projectName}: ${r.reason}`)
        .join('; ');
      extractedCompanyValues = `0 qualifying projects (${sem.rejectedSimilarLookingProjects.length} reviewed and excluded)`;
      comparisonPerformed = `Audited ${allProjects.length} project record(s); none satisfied full tender scope/prime/value threshold.`;
      aiReasoning = `Semantic project audit found no qualifying completed project. Excluded similar-looking records: ${rejectedSummary}`;
    } else if (sem.unverifiedProjects.length > 0 && sem.qualifyingProjects.length === 0) {
      aiProposedStatus = 'CANNOT CHECK';
      extractedCompanyValues = `Unverified project records only (${sem.unverifiedProjects.map((u) => u.projectName).join(', ')})`;
      comparisonPerformed = `Audited ${allProjects.length} project record(s); candidate records lack verified completion certificates.`;
      aiReasoning = `Candidate project evidence is unverified (${sem.unverifiedProjects.map((u) => u.reason).join('; ')}); cannot confirm PASS.`;
    }
  } else if (isCertOrRegItem) {
    const certDetail = buildCertificateCheckDetail(
      item,
      leadKnowledge.registrations,
      leadKnowledge.isoAndLicences
    );
    extractedCompanyValues = certDetail.extractedValues;
    comparisonPerformed = certDetail.comparison;
    if (certDetail.hasExpiredOrMissing && detStatus === 'PASS') {
      aiProposedStatus = 'FAIL';
      aiReasoning = `${certDetail.comparison} Expired certificates cannot satisfy mandatory tender validity rules.`;
    }
  }

  const hasVerifiedEvidence = hasExplicitVerifiedProvenance(item, detStatus);
  const reconciled = reconcileAiWithAuthoritativeRules(
    detStatus,
    aiProposedStatus,
    hasVerifiedEvidence
  );

  const evidenceState = deriveEvidenceAssessmentState(item, reconciled.finalStatus);
  const evidenceSourcesText =
    item.companyEvidenceRefs.length > 0
      ? item.companyEvidenceRefs
        .map(
          (r) =>
            `${r.sourceDocument} [${r.sourcePageOrRef}] (${r.verificationStatus}${r.validUpto ? `, validUpto=${r.validUpto}` : ''}${r.isExpired ? ', EXPIRED' : ''})`
        )
        .join('; ')
      : 'No verified company document cited';

  const missingInfo =
    reconciled.finalStatus === 'CANNOT CHECK' || reconciled.finalStatus === 'FAIL'
      ? evidenceState === 'EVIDENCE_UNAVAILABLE'
        ? `Required verified company evidence unavailable for "${item.title}" (${item.clauseNumber || item.ruleId}, p.${item.sourcePage ?? 'N/A'}).`
        : evidenceState === 'EVIDENCE_AMBIGUOUS_OR_CONFLICTING'
          ? `Evidence is ambiguous or conflicting: ${aiReasoning}`
          : evidenceState === 'EVIDENCE_FOUND'
            ? `Supporting document exists but is not yet verified: ${evidenceSourcesText}`
            : `Evidence does not meet minimum requirement: ${aiReasoning}`
      : null;

  return {
    criterion_id: item.ruleId,
    category: catLabel,
    original_tender_requirement: item.verbatimQuote || item.title,
    interpreted_requirement: item.title,
    minimum_threshold_or_condition:
      item.extractedValue !== null && item.extractedValue !== undefined
        ? `${item.requirementSummary} (Threshold: ${item.extractedValue}${item.extractedUnit ? ` ${item.extractedUnit}` : ''})`
        : item.requirementSummary,
    tender_page_ref: item.sourcePage ? `Page ${item.sourcePage}` : 'Page N/A',
    company_evidence_identified: item.companyEvidenceSummary || 'No matching verified company record',
    evidence_assessment_state: evidenceState,
    company_evidence_source_and_ref: evidenceSourcesText,
    extracted_company_values: extractedCompanyValues,
    comparison_or_calculation_performed: comparisonPerformed,
    ai_verification_reasoning: aiReasoning,
    evaluation_status: reconciled.finalStatus,
    missing_information: missingInfo,
    final_explanation: `${reconciled.finalStatus}: ${aiReasoning} [${reconciled.ruleConstraintApplied}]`,
    rule_constraint_applied: reconciled.ruleConstraintApplied,
    verification_mode: 'AUTONOMOUS_EVIDENCE_AUDITOR',
    model_used: null,
  };
}

/**
 * Recomputes summary counts, alternative groups, corporateQualificationStatus,
 * proposalReadinessStatus, overallVerdict, and legacyVerdictText after any AI
 * reconciliation downgrade so top cards, dual evaluation, and item statuses NEVER diverge.
 */
export function recomputeEvaluationReportSummary(
  evaluationReport: GenericTenderEvaluationReport
): void {
  const allItems: GenericEvaluatedItem[] = [
    ...evaluationReport.sections.Financial,
    ...evaluationReport.sections.Technical,
    ...evaluationReport.sections.Others,
  ];
  const itemById = new Map<string, GenericEvaluatedItem>(allItems.map((i) => [i.ruleId, i]));
  const groupedRuleIds = new Set<string>();

  for (const grp of evaluationReport.alternativeGroupResults || []) {
    const memberStatuses: CriterionStatus[] = [];
    grp.memberResults = grp.memberResults.map((mr) => {
      groupedRuleIds.add(mr.ruleId);
      const found = itemById.get(mr.ruleId);
      const st: CriterionStatus = found?.status ?? 'CANNOT_CHECK';
      memberStatuses.push(st);
      return { ruleId: mr.ruleId, status: st };
    });
    if (grp.combinator === 'OR') {
      grp.status = propagateOr(memberStatuses);
    } else if (grp.combinator === 'N_OF_M') {
      grp.status = propagateNOfM(memberStatuses, 1);
    } else {
      grp.status = propagateAnd(memberStatuses);
    }
    grp.reasoning = `${grp.combinator} group across [${grp.memberResults.map((m) => m.ruleId).join(', ')}] resolved to ${grp.status}.`;
  }

  const standaloneCorporateItems = allItems.filter(
    (i) => i.readinessDomain === 'CORPORATE_QUALIFICATION' && !groupedRuleIds.has(i.ruleId)
  );
  const corporateStatuses: CriterionStatus[] = [
    ...standaloneCorporateItems.map((i) => i.status),
    ...(evaluationReport.alternativeGroupResults || []).map((g) => g.status),
  ];
  if (evaluationReport.jvEvaluation?.partnerRequested && !evaluationReport.jvEvaluation?.poolingPermitted) {
    corporateStatuses.push('FAIL');
  }

  let corporateQualificationStatus: CorporateQualificationStatus = 'PASS';
  if (corporateStatuses.includes('FAIL')) {
    corporateQualificationStatus = 'FAIL';
  } else if (
    corporateStatuses.includes('CANNOT_CHECK') ||
    !evaluationReport.completenessGatePassed ||
    !evaluationReport.conflictGatePassed
  ) {
    corporateQualificationStatus = 'CANNOT_CHECK';
  }

  const proposalItems = allItems.filter((i) => i.readinessDomain === 'PROPOSAL_READINESS');
  let proposalReadinessStatus: ProposalReadinessStatus = 'READY';
  if (proposalItems.some((i) => i.status === 'FAIL')) {
    proposalReadinessStatus = 'INCOMPLETE';
  } else if (proposalItems.some((i) => i.status === 'CANNOT_CHECK')) {
    proposalReadinessStatus = 'CANNOT_CHECK';
  }

  let overallVerdict: OverallTenderVerdict;
  let legacyVerdictText: string;

  if (!evaluationReport.completenessGatePassed || !evaluationReport.conflictGatePassed) {
    overallVerdict = 'CANNOT_DETERMINE';
    const reason =
      evaluationReport.auditWarnings?.[0] ||
      'Incomplete extraction: missing mandatory Financial or Technical verification.';
    legacyVerdictText = `Cannot determine (${reason})`;
  } else if (corporateQualificationStatus === 'FAIL') {
    overallVerdict = 'DISQUALIFIED';
    const failedReasons = standaloneCorporateItems
      .filter((i) => i.status === 'FAIL')
      .map((i) => i.reasoning);
    if (evaluationReport.jvEvaluation?.partnerRequested && !evaluationReport.jvEvaluation?.poolingPermitted) {
      failedReasons.unshift(evaluationReport.jvEvaluation.reason);
    }
    for (const grp of (evaluationReport.alternativeGroupResults || []).filter((g) => g.status === 'FAIL')) {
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

  evaluationReport.corporateQualificationStatus = corporateQualificationStatus;
  evaluationReport.proposalReadinessStatus = proposalReadinessStatus;
  evaluationReport.overallVerdict = overallVerdict;
  evaluationReport.legacyVerdictText = legacyVerdictText;
  evaluationReport.summary = {
    totalCriteria: allItems.length,
    financialCount: evaluationReport.sections.Financial.length,
    technicalCount: evaluationReport.sections.Technical.length,
    othersCount: evaluationReport.sections.Others.length,
    passCount: allItems.filter((i) => i.status === 'PASS').length,
    failCount: allItems.filter((i) => i.status === 'FAIL').length,
    cannotCheckCount: allItems.filter((i) => i.status === 'CANNOT_CHECK').length,
    infoCount: allItems.filter((i) => i.status === 'INFO').length,
  };
}

function serializeCompanyKnowledgeForGemini(
  bundle: VerifiedCompanyKnowledgeBundle
) {
  return {
    company_id: bundle.companyId,
    company_name: bundle.companyName,
    evaluation_date: bundle.evaluationDateIso,
    financials: {
      annual_turnovers: bundle.financials.annualTurnovers.map((f) => ({
        record_id: f.recordId,
        fy: f.financialYear,
        amount_cr: f.amountCr,
        verified: f.isVerified,
        source: `${f.sourceDocument} [${f.sourcePageOrRef}]`,
      })),
      three_year_avg_cr: bundle.financials.threeYearAverageTurnover.amountCr,
      peak_turnover_cr: bundle.financials.peakTurnover.amountCr,
      net_worth: bundle.financials.netWorthRecords.map((n) => ({
        record_id: n.recordId,
        fy: n.financialYear,
        amount_cr: n.amountCr,
        verified: n.isVerified,
        source: `${n.sourceDocument} [${n.sourcePageOrRef}]`,
      })),
      solvency: {
        record_id: bundle.solvency.recordId,
        amount_cr: bundle.solvency.amountCr,
        issue_date: bundle.solvency.issueDate,
        valid_upto: bundle.solvency.validUpto,
        is_expired: bundle.solvency.isExpired,
        verified: bundle.solvency.isVerified,
        source: `${bundle.solvency.sourceDocument} [${bundle.solvency.sourcePageOrRef}]`,
      },
    },
    similar_works: bundle.similarWorks.map((w) => ({
      record_id: w.recordId,
      project_id: w.projectId,
      name: w.projectName,
      client: w.client,
      category: w.projectCategory,
      scope_summary: w.scopeSummary,
      scope_tags: w.scopeTags,
      entity_share_cr: w.entityShareValueCr,
      om_value_cr: w.omValueCr ?? null,
      completion_year: w.completionYear,
      actual_completion_date: w.actualCompletionDate,
      quantities: w.quantities ?? null,
      is_subcontracted: w.isSubcontracted,
      issuing_authority_rank: w.issuingAuthorityRank ?? null,
      verification_status: w.verificationStatus,
      verified: w.isVerified,
      source: `${w.sourceDocument} [${w.sourcePageOrRef}]`,
    })),
    work_completion_certificates: bundle.workOrdersAndCertificates.map((c) => ({
      record_id: c.recordId,
      project_id: c.projectId,
      project_name: c.projectName,
      client: c.client,
      cert_ref: c.certificateRef,
      certified_value_cr: c.certifiedValueCr,
      is_scanned_unverified: c.isScannedUnverified,
      verification_status: c.verificationStatus,
      source: `${c.sourceDocument} [${c.sourcePageOrRef}]`,
    })),
    registrations: bundle.registrations.map((r) => ({
      record_id: r.recordId,
      authority: r.authority,
      class: r.registrationClass,
      category: r.registrationCategory,
      valid_upto: r.validUpto,
      is_expired: r.isExpired,
      verified: r.isVerified,
      source: `${r.sourceDocument} [${r.sourcePageOrRef}]`,
    })),
    iso_and_licences: bundle.isoAndLicences.map((l) => ({
      record_id: l.recordId,
      title: l.title,
      issuing_body: l.issuingBody,
      class: l.licenceClass,
      valid_upto: l.validUpto,
      is_expired: l.isExpired,
      verified: l.isVerified,
      source: `${l.sourceDocument} [${l.sourcePageOrRef}]`,
    })),
    equipment: bundle.equipment.map((e) => ({
      record_id: e.recordId,
      name: e.equipmentName,
      type: e.equipmentType,
      quantity: e.quantity,
      ownership: e.ownershipStatus,
      verified: e.isVerified,
      source: `${e.sourceDocument} [${e.sourcePageOrRef}]`,
    })),
    personnel: bundle.personnel.map((p) => ({
      record_id: p.recordId,
      role: p.roleTitle,
      qualification: p.qualification,
      experience_years: p.experienceYears,
      verified: p.isVerified,
      source: `${p.sourceDocument} [${p.sourcePageOrRef}]`,
    })),
    blacklisting: {
      is_blacklisted: bundle.blacklisting.isBlacklisted,
      has_affidavit: bundle.blacklisting.hasAffidavit,
      verification_status: bundle.blacklisting.verificationStatus,
      source: `${bundle.blacklisting.sourceDocument} [${bundle.blacklisting.sourcePageOrRef}]`,
    },
  };
}

const GEMINI_VERIFIER_RESPONSE_SCHEMA = {
  type: 'ARRAY',
  items: {
    type: 'OBJECT',
    properties: {
      criterion_id: { type: 'STRING' },
      ai_proposed_status: {
        type: 'STRING',
        enum: ['PASS', 'FAIL', 'CANNOT CHECK', 'INFO'],
      },
      evidence_assessment_state: {
        type: 'STRING',
        enum: [
          'EVIDENCE_VERIFIED',
          'EVIDENCE_FOUND',
          'EVIDENCE_INSUFFICIENT',
          'EVIDENCE_UNAVAILABLE',
          'EVIDENCE_AMBIGUOUS_OR_CONFLICTING',
        ],
      },
      comparison_or_calculation_performed: { type: 'STRING' },
      ai_verification_reasoning: { type: 'STRING' },
      cited_record_ids: {
        type: 'ARRAY',
        items: { type: 'STRING' },
      },
    },
    required: [
      'criterion_id',
      'ai_proposed_status',
      'evidence_assessment_state',
      'comparison_or_calculation_performed',
      'ai_verification_reasoning',
    ],
  },
};

function serializeTablesForPages(
  tables: StructuredTablePayload[] | undefined,
  pages: Set<number>
) {
  if (!tables || tables.length === 0) return [];
  const relevant = tables.filter((t) => {
    for (const p of pages) {
      if (p >= t.startPage && p <= t.endPage) return true;
    }
    return false;
  });
  return relevant.map((t) => ({
    table_identifier: t.tableIdentifier,
    title: t.title,
    pages: `${t.startPage}-${t.endPage}`,
    category: t.category,
    headers: t.headers,
    rows: t.rows.map((r) => ({
      row_index: r.rowIndex,
      page: r.sourcePage,
      is_total: r.isSubtotalOrTotalRow,
      cells: r.cells.map((c) => c.value),
    })),
    footnotes: t.footnotes,
    reliability: t.qualityReport?.reliabilityStatus ?? 'RELIABLE',
    quality_issues: t.qualityReport?.issues ?? [],
  }));
}

/**
 * Runs grounded Gemini semantic verification (strictly gated by `billingSafeguards.ts`,
 * with automatic Free-tier fallback from primary to fallback model on 503/429) and
 * always reconciles with authoritative deterministic rules + recomputes overall verdicts.
 */
export async function verifyEvaluationReportWithAi(
  evaluationReport: GenericTenderEvaluationReport,
  leadKnowledge: VerifiedCompanyKnowledgeBundle,
  partnerKnowledge: VerifiedCompanyKnowledgeBundle | null = null,
  options: AiVerificationOptions = {}
): Promise<{
  verifications: Record<string, StructuredAiCriterionVerification>;
  liveGeminiUsed: boolean;
  modelUsed: string | null;
  gateNotice: string;
}> {
  const allItems: GenericEvaluatedItem[] = [
    ...evaluationReport.sections.Financial,
    ...evaluationReport.sections.Technical,
    ...evaluationReport.sections.Others,
  ];

  // Always compute grounded deterministic evidence verification first
  const verifications: Record<string, StructuredAiCriterionVerification> = {};
  let anyStatusMutated = false;

  const applyDowngradeToItem = (
    item: GenericEvaluatedItem,
    nextStatus: DisplayEvaluationStatus,
    nextReasoning: string
  ) => {
    const currentDisplay: DisplayEvaluationStatus =
      item.displayStatus ?? (item.status === 'CANNOT_CHECK' ? 'CANNOT CHECK' : item.status);
    if (nextStatus !== currentDisplay) {
      item.displayStatus = nextStatus;
      item.status = nextStatus === 'CANNOT CHECK' ? 'CANNOT_CHECK' : nextStatus;
      item.reasoning = nextReasoning;
      anyStatusMutated = true;
    }
  };

  for (const item of allItems) {
    const res = verifyCriterionAutonomously(item, leadKnowledge, partnerKnowledge);
    verifications[item.ruleId] = res;
    applyDowngradeToItem(item, res.evaluation_status, res.ai_verification_reasoning);
  }

  // Optional live Gemini semantic check ONLY when explicitly requested AND FREE tier is verified
  if (!options.enableLiveGeminiSemanticCheck || !options.geminiApiKey) {
    if (anyStatusMutated) {
      recomputeEvaluationReportSummary(evaluationReport);
    }
    return {
      verifications,
      liveGeminiUsed: false,
      modelUsed: null,
      gateNotice: 'Deterministic evidence audit executed offline against verified company knowledge (0 live Gemini calls).',
    };
  }

  const primaryModel = resolveConfiguredEligibilityGeminiModel(options.model);
  const explicitFallback = typeof options.fallbackModel === 'string' ? options.fallbackModel.trim() : '';
  const candidateModels = Array.from(new Set([primaryModel, explicitFallback].filter(Boolean)));
  const effectiveTier =
    options.developerApiProjectTier ?? ELIGIBILITY_CONFIG.models.developerApiProjectTierDefault;

  // Enforce strict zero-cost Free-tier billing gate on EVERY candidate model
  const permittedModels: string[] = [];
  let lastBlockReason = 'UNKNOWN tier';
  for (const modelName of candidateModels) {
    const billingStatus = verifyDeveloperApiFreeTier({
      apiKeyPresent: Boolean(options.geminiApiKey),
      developerApiProjectTier: effectiveTier,
      hasGoogleAiProSubscription: false,
      modelName,
    });
    const gate = enforceBillingGate(billingStatus);
    if (gate.permitted) {
      permittedModels.push(modelName);
    } else if (gate.reason) {
      lastBlockReason = gate.reason;
    }
  }

  if (permittedModels.length === 0) {
    if (anyStatusMutated) {
      recomputeEvaluationReportSummary(evaluationReport);
    }
    return {
      verifications,
      liveGeminiUsed: false,
      modelUsed: null,
      gateNotice: redactApiKeyFromMessage(
        `Billing gate kept live Gemini verification disabled (${lastBlockReason}); deterministic evidence audit used safely.`
      ),
    };
  }

  const companySnapshot = {
    lead_company: serializeCompanyKnowledgeForGemini(leadKnowledge),
    jv_partner: partnerKnowledge ? serializeCompanyKnowledgeForGemini(partnerKnowledge) : null,
    jv_policy: evaluationReport.jvEvaluation,
  };

  const conflictSummary = options.conflictReport
    ? {
      has_unresolved_conflicts: options.conflictReport.hasUnresolvedConflicts,
      corrigendum_overrides: options.conflictReport.corrigendumOverrides.map((o) => ({
        parameter_key: o.parameterKey,
        authoritative_page: o.effectiveClause?.sourcePage ?? null,
        authoritative_quote: o.effectiveClause?.verbatimQuote ?? null,
        explanation: o.explanation,
      })),
      unresolved_conflicts: options.conflictReport.unresolvedConflicts.map((u) => ({
        parameter_key: u.parameterKey,
        explanation: u.explanation,
      })),
    }
    : null;

  const chunkSize = Math.max(1, Math.min(20, options.chunkSize ?? 12));
  const chunks: GenericEvaluatedItem[][] = [];
  for (let i = 0; i < allItems.length; i += chunkSize) {
    chunks.push(allItems.slice(i, i + chunkSize));
  }

  let chunksVerified = 0;
  let activeModelUsed: string | null = null;
  let lastErrorNote = '';

  for (const chunk of chunks) {
    const chunkPages = new Set<number>(
      chunk.map((c) => c.sourcePage).filter((p): p is number => typeof p === 'number' && p > 0)
    );
    const surroundingClauses = (options.extractedClauses || [])
      .filter((ec) => chunkPages.has(ec.source_page))
      .map((ec) => ({
        clause_number: ec.clause_number,
        source_page: ec.source_page,
        summary: ec.summary,
        required_period: ec.required_period ?? null,
        reference_period: ec.reference_period ?? null,
        measurement_conditions: ec.measurement_conditions ?? null,
      }));

    const promptPayload = {
      instruction:
        'You are an authoritative Government Tender Eligibility Auditor. Independently assess each tender criterion using ONLY the provided verified company knowledge records, reconstructed tables, footnotes, surrounding clauses, and corrigenda/conflicts. Never fabricate company records, never treat unverified/scanned/expired certificates or historical hints as PASS, and reject pure material-supply or subcontracted projects when O&M/turnkey or prime contractor experience is mandated. Return strict JSON array matching the response schema.',
      company_knowledge: companySnapshot,
      conflict_and_corrigenda: conflictSummary,
      relevant_tables: serializeTablesForPages(options.reconstructedTables, chunkPages),
      surrounding_clauses: surroundingClauses,
      criteria: chunk.map((i) => ({
        criterion_id: i.ruleId,
        category: i.category,
        readiness_domain: i.readinessDomain,
        clause_number: i.clauseNumber ?? null,
        source_page: i.sourcePage,
        title: i.title,
        requirement_summary: i.requirementSummary,
        extracted_value: i.extractedValue ?? null,
        extracted_unit: i.extractedUnit ?? null,
        verbatim_quote: i.verbatimQuote,
        deterministic_status: i.displayStatus ?? (i.status === 'CANNOT_CHECK' ? 'CANNOT CHECK' : i.status),
        deterministic_evidence_summary: i.companyEvidenceSummary,
        deterministic_evidence_refs: i.companyEvidenceRefs,
      })),
    };

    let chunkParsed: any[] | null = null;
    for (let mIdx = 0; mIdx < permittedModels.length; mIdx++) {
      const model = permittedModels[mIdx];
      const hasFallback = mIdx < permittedModels.length - 1;
      const endpoint = `https://generativelanguage.googleapis.com/v1beta/models/${encodeURIComponent(model)}:generateContent`;
      assertGoogleGeminiOnlyEndpoint(endpoint);
      try {
        const resp = await fetch(endpoint, {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            'x-goog-api-key': options.geminiApiKey,
          },
          body: JSON.stringify({
            contents: [{ role: 'user', parts: [{ text: JSON.stringify(promptPayload) }] }],
            generationConfig: {
              responseMimeType: 'application/json',
              responseSchema: GEMINI_VERIFIER_RESPONSE_SCHEMA,
              temperature: 0.0,
            },
          }),
          signal: AbortSignal.timeout(hasFallback ? 20000 : 45000),
        });

        if (!resp.ok) {
          const errJson = await resp.json().catch(() => null);
          const rawErr = redactApiKeyFromMessage(errJson?.error?.message || `HTTP ${resp.status}`);
          const qClass = classifyGeminiQuotaError(resp.status, rawErr);
          lastErrorNote = `[${model}] ${qClass.userMessage}`;
          if (qClass.kind === 'BILLING_REQUIRED' || qClass.kind === 'HARD_QUOTA_EXHAUSTED') {
            break; // Stop immediately; zero paid fallback
          }
          // Try explicitly supplied Free-tier fallback model if any (never implicit gemini-3.8-flash or paid fallback)
          continue;
        }

        const json = await resp.json();
        const rawText = json?.candidates?.[0]?.content?.parts?.[0]?.text;
        const parsed = typeof rawText === 'string' ? JSON.parse(rawText) : null;
        if (Array.isArray(parsed)) {
          chunkParsed = parsed;
          activeModelUsed = model;
          break;
        }
      } catch (err: any) {
        lastErrorNote = redactApiKeyFromMessage(`[${model}] ${err?.message || 'request failed'}`);
        continue;
      }
    }

    if (chunkParsed) {
      chunksVerified++;
      for (const entry of chunkParsed) {
        const cid = String(entry?.criterion_id || '');
        const existing = verifications[cid];
        const origItem = chunk.find((x) => x.ruleId === cid);
        if (!existing || !origItem) continue;

        const proposedRaw = String(entry?.ai_proposed_status || '').toUpperCase();
        const proposed: DisplayEvaluationStatus =
          proposedRaw === 'PASS' || proposedRaw === 'FAIL' || proposedRaw === 'INFO'
            ? (proposedRaw as DisplayEvaluationStatus)
            : 'CANNOT CHECK';

        const hasVerified = hasExplicitVerifiedProvenance(origItem, existing.evaluation_status);
        const reconciled = reconcileAiWithAuthoritativeRules(
          existing.evaluation_status,
          proposed,
          hasVerified
        );

        existing.evaluation_status = reconciled.finalStatus;
        existing.rule_constraint_applied = reconciled.ruleConstraintApplied;
        if (
          typeof entry?.comparison_or_calculation_performed === 'string' &&
          entry.comparison_or_calculation_performed.trim()
        ) {
          existing.comparison_or_calculation_performed = entry.comparison_or_calculation_performed.trim();
        }
        if (
          typeof entry?.ai_verification_reasoning === 'string' &&
          entry.ai_verification_reasoning.trim()
        ) {
          existing.ai_verification_reasoning = entry.ai_verification_reasoning.trim();
        }
        if (
          entry?.evidence_assessment_state &&
          [
            'EVIDENCE_VERIFIED',
            'EVIDENCE_FOUND',
            'EVIDENCE_INSUFFICIENT',
            'EVIDENCE_UNAVAILABLE',
            'EVIDENCE_AMBIGUOUS_OR_CONFLICTING',
          ].includes(String(entry.evidence_assessment_state))
        ) {
          existing.evidence_assessment_state = entry.evidence_assessment_state as EvidenceAssessmentState;
        }
        existing.final_explanation = `${reconciled.finalStatus}: ${existing.ai_verification_reasoning} [${reconciled.ruleConstraintApplied}]`;
        existing.verification_mode = 'GEMINI_AI_RECONCILED';
        existing.model_used = activeModelUsed;

        // Propagate Gemini-tightened downgrades back onto the authoritative report item
        applyDowngradeToItem(origItem, reconciled.finalStatus, existing.ai_verification_reasoning);
      }
    }
  }

  if (anyStatusMutated) {
    recomputeEvaluationReportSummary(evaluationReport);
  }

  if (chunksVerified > 0 && activeModelUsed) {
    return {
      verifications,
      liveGeminiUsed: true,
      modelUsed: activeModelUsed,
      gateNotice: `Gemini semantic verification (${activeModelUsed}, ${chunksVerified}/${chunks.length} chunk(s)) reconciled with authoritative deterministic rules.`,
    };
  }

  return {
    verifications,
    liveGeminiUsed: false,
    modelUsed: null,
    gateNotice: redactApiKeyFromMessage(
      lastErrorNote
        ? `Gemini semantic verifier unavailable (${lastErrorNote}); retained authoritative deterministic audit.`
        : 'Deterministic evidence audit retained.'
    ),
  };
}
