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

export type UiDisplayStatus = 'PASS' | 'FAIL' | 'CANNOT CHECK' | 'INFO';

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
      jvEval?.poolingPermitted === true
  );

  let policyNotice = 'No JV partner selected — evaluating Desire Energy Alone.';
  if (hasSelectedPartner && foundPartner) {
    if (policyStatus === 'PROHIBITED') {
      policyNotice =
        jvEval?.reason ||
        `Selected partner "${foundPartner.name}" cannot pool credentials because JV is PROHIBITED by tender clauses.`;
    } else if (policyStatus === 'NOT_SPECIFIED') {
      policyNotice =
        jvEval?.reason ||
        `Tender does not specify a JV credential pooling formula (NOT_SPECIFIED); automatic pooling with "${foundPartner.name}" is disabled.`;
    } else if (!jvEval?.poolingPermitted) {
      policyNotice =
        jvEval?.reason ||
        `JV formula is unspecified; credential pooling with "${foundPartner.name}" is blocked.`;
    } else {
      policyNotice =
        jvEval?.reason ||
        `JV PERMITTED: Evaluating consortium with "${foundPartner.name}".`;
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
}

export interface DerivedVisionPerspectiveData {
  isVisionReport: true;
  showPercentageScores: false;
  badge: string;
  entityName: string;
  verdict: string;
  overallVerdict: string;
  corporateQualificationStatus: string;
  proposalReadinessStatus: string;
  isNewEngine: true;
  rendered_text?: string;
  score: null;
  fulfilled_pct: string;
  recommendation: string;
  headerDetails: {
    tenderValue: string;
    emd: string;
    fee: string;
    pbg: string;
    solvencyRequired: string;
    defectLiability: string;
    completionPeriod: string;
    omPeriod: string;
    preBidDate: string;
    publishDate: string;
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

export function deriveVisionPerspectiveData(
  report: any,
  jvResolution: JvSelectionResolution,
  activeOption: 'desire' | 'jv' | 'combined'
): DerivedVisionPerspectiveData {
  const rawClauses: any[] = Array.isArray(report?.clauses_breakdown)
    ? report.clauses_breakdown
    : [];

  // Reconstruct ordered clauses strictly in Financial -> Technical -> Others order
  const normalizedAll: VisionNormalizedCriterion[] = rawClauses.map((c: any, idx: number) => {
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

    return {
      criterion_id: fmtSafeVal(c?.criterion_id || c?.clause_no, `CRIT_${idx + 1}`),
      clause_no: fmtSafeVal(c?.clause_no || c?.clause_number, `C-${idx + 1}`),
      clause_title: fmtSafeVal(c?.clause_title, 'Extracted Criterion'),
      requirement_type: requirementType,
      clause_group: clauseGroup,
      tender_requirement: fmtSafeVal(c?.tender_requirement, 'Not Specified in Document'),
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
      page_ref: fmtSafeVal(
        c?.page_ref,
        c?.source_page ? `Page ${c.source_page}` : 'Not Specified in Document'
      ),
      source_page: typeof c?.source_page === 'number' ? c.source_page : null,
      company_evidence_refs: evidenceRefs,
    };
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

  const pageNums = normalizedAll
    .map((c) => c.source_page ?? parseInt(c.page_ref.replace(/\D/g, ''), 10))
    .filter((n) => Number.isFinite(n) && n > 0);
  const dynamicPageRange =
    pageNums.length > 0 ? `pp. ${Math.min(...pageNums)}-${Math.max(...pageNums)}` : 'Document Source';

  const verdict = fmtSafeVal(report?.verdict, 'Cannot determine (Incomplete extraction)');
  const overallVerdict = fmtSafeVal(report?.overall_verdict, 'CANNOT_DETERMINE');
  const corpStatus = fmtSafeVal(report?.corporate_qualification_status, 'CANNOT_CHECK');
  const propStatus = fmtSafeVal(report?.proposal_readiness_status, 'CANNOT_CHECK');

  const effectiveBadge =
    activeOption === 'desire' || !jvResolution.hasSelectedPartner
      ? 'OPTION 1 — DESIRE ENERGY ALONE'
      : activeOption === 'jv'
        ? `OPTION 2 — ${jvResolution.selectedPartner!.name.toUpperCase()} ALONE`
        : `OPTION 3 — DESIRE + ${jvResolution.selectedPartner!.name.toUpperCase()}`;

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

  const auditWarnings: string[] = Array.isArray(report?.audit_warnings)
    ? report.audit_warnings.map((w: any) => String(w))
    : [];
  const completenessBlocked = report?.completeness_audit?.canProduceDefinitiveVerdict === false;
  const hasUnresolvedConflicts = report?.conflict_report?.hasUnresolvedConflicts === true;

  if (completenessBlocked && report?.completeness_audit?.verdictOverrideReason) {
    const rsn = String(report.completeness_audit.verdictOverrideReason);
    if (!auditWarnings.includes(rsn)) auditWarnings.unshift(rsn);
  }

  const baseHeader = report?.header_summary || {};
  const headerDetails = {
    tenderValue: fmtSafeVal(
      baseHeader.tender_value,
      findClauseText(normalizedAll, ['estimated cost', 'tender value', 'ecv'], 'As per NIT Schedule')
    ),
    emd: fmtSafeVal(
      baseHeader.emd,
      findClauseText(normalizedAll, ['earnest money', 'emd'], 'As per NIT Document')
    ),
    fee: fmtSafeVal(
      baseHeader.fee,
      findClauseText(normalizedAll, ['tender fee', 'document fee', 'processing fee'], 'As per NIT Document')
    ),
    pbg: fmtSafeVal(
      baseHeader.security_deposit_pbg,
      findClauseText(normalizedAll, ['security deposit', 'pbg', 'performance security'], 'As per NIT Document')
    ),
    solvencyRequired: fmtSafeVal(
      baseHeader.solvency_required,
      findClauseText(normalizedAll, ['solvency'], 'As per Financial Qualification Rules')
    ),
    defectLiability: fmtSafeVal(
      baseHeader.defect_liability,
      findClauseText(normalizedAll, ['defect liability', 'dlp'], 'As per Contract Terms')
    ),
    completionPeriod: fmtSafeVal(
      baseHeader.completion_period,
      findClauseText(normalizedAll, ['completion period', 'execution period'], 'As per NIT Schedule')
    ),
    omPeriod: fmtSafeVal(
      baseHeader.om_period,
      findClauseText(normalizedAll, ['o&m period', 'operation and maintenance'], 'As per NIT Schedule')
    ),
    preBidDate: fmtSafeVal(
      baseHeader.pre_bid_date,
      findClauseText(normalizedAll, ['pre-bid', 'pre bid'], 'As per NIT Schedule')
    ),
    publishDate: fmtSafeVal(
      baseHeader.publish_date,
      findClauseText(normalizedAll, ['publish date', 'due date', 'opening date'], 'As per NIT Schedule')
    ),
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

  return {
    isVisionReport: true,
    showPercentageScores: false,
    badge: effectiveBadge,
    entityName:
      jvResolution.hasSelectedPartner && jvResolution.poolingPermitted && activeOption !== 'desire'
        ? `Desire Energy + ${jvResolution.selectedPartner!.name}`
        : 'Desire Energy Alone',
    verdict,
    overallVerdict,
    corporateQualificationStatus: corpStatus,
    proposalReadinessStatus: propStatus,
    isNewEngine: true,
    rendered_text: report?.rendered_text,
    score: null,
    fulfilled_pct: `${corpStatus} (${passedCount} PASS / ${failedCount} FAIL / ${uncheckedCriteria.length} CANNOT CHECK)`,
    recommendation: fmtSafeVal(
      report?.recommendation,
      'Review deterministic clause findings and verified company evidence.'
    ),
    headerDetails,
    dynamicPageRange,
    totalClauseCount: normalizedAll.length,
    executive_summary: fmtSafeVal(
      report?.executive_summary || report?.summary_line,
      'Deterministic Vision eligibility evaluation completed.'
    ),
    summary_counts: {
      total_criteria: qualificationCriteria.length,
      checked_count: checkedCriteria.length,
      matched: passedCount,
      not_eligible: failedCount,
      data_missing: uncheckedCriteria.length,
      submission_items: submissionClauses.length,
      contract_items: contractClauses.length,
    },
    orderedCriteria: normalizedAll,
    checkedCriteria,
    uncheckedCriteria,
    submissionClauses,
    contractClauses,
    topSummaryItems: mapTopCardItems(report?.top_card, report?.sections),
    tabScores: {
      desire: corpStatus,
      jv: jvResolution.hasSelectedPartner ? jvResolution.policyStatus : 'NO PARTNER',
      combined: jvResolution.poolingPermitted ? verdict : 'POOLING BLOCKED',
    },
    auditWarnings,
    missingPages,
    unreadablePages,
    hasUnresolvedConflicts,
    completenessBlocked,
    jvResolution,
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

  const summaryLine = isVision
    ? `<strong>Verdict:</strong> ${escapeHtml(perspective.verdict)} | <strong>Corporate Qualification:</strong> ${escapeHtml(perspective.corporateQualificationStatus)} | <strong>Proposal Readiness:</strong> ${escapeHtml(perspective.proposalReadinessStatus)} | <strong>JV Mode:</strong> ${escapeHtml(perspective.jvResolution?.policyStatus || 'DESIRE_ALONE')}`
    : `<strong>Verdict:</strong> ${escapeHtml(perspective.verdict)} | <strong>Score:</strong> ${escapeHtml(perspective.fulfilled_pct ?? 'N/A')} (passed ${perspective?.summary_counts?.matched ?? 0} ÷ checked ${perspective?.summary_counts?.checked_count ?? 0})`;

  const renderBadgeClass = (st: string) => {
    const up = st.toUpperCase();
    if (up === 'PASS' || up === 'MATCH') return 'badge-match';
    if (up === 'FAIL' || up === 'NOT ELIGIBLE' || up === 'NOT MATCHING') return 'badge-fail';
    return 'badge-missing';
  };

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
            <div class="logo">DESIRE ENERGY SOLUTIONS</div>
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
          <span>Generated by Desire Energy Deterministic Eligibility Engine (CIN: <strong>U40106RJ2011PTC034878</strong>).</span>
          <span>Build: <strong>${escapeHtml(report?.build_info?.commit_sha || buildStamp?.commit_sha || 'dev')}</strong> | Env: <strong>${escapeHtml(report?.build_info?.vercel_env || buildStamp?.vercel_env || 'local')}</strong></span>
        </div>
      </body>
    </html>
  `;
}
