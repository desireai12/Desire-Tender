/**
 * Unified Vision Eligibility Pipeline Orchestrator (Stage C4)
 *
 * Connects the complete end-to-end extraction & deterministic evaluation stack:
 *   1. Pure-JS `pdf-lib` Page Triage (`triagePdfPages`)
 *   2. Resumable Multi-Batch Vision Extraction + Table Reconstruction (`extractResumableMultiBatchDocument`)
 *   3. Deep Evidence Verification (`verifyCriterionEvidence`)
 *   4. Cross-Page Conflict & Corrigendum Precedence Detection (`detectCrossPageConflicts`)
 *   5. Extraction Completeness Audit (`auditExtractionCompleteness`)
 *   6. Read-Only Verified Company Knowledge Retrieval (`VerifiedCompanyKnowledgeBundle`)
 *   7. Non-Evaluative Historical Reference Hints (`findHistoricalTenderReferences`)
 *   8. Generalized Tender-Specific Deterministic Evaluator (`evaluateGenericTender`)
 *
 * NOTE: Feature-flagged behind `USE_VISION_ELIGIBILITY_PIPELINE === 'true'` (disabled by default).
 */

import type { PageDisposition } from './dbTypes';
import {
  triagePdfPages,
  type PdfTriageReport,
} from './pdfPageTriage';
import {
  extractResumableMultiBatchDocument,
  type GeminiVisionOptions,
  type ResumableExtractionOptions,
  type ResumableExtractionResult,
} from './geminiVisionClient';
import {
  verifyCriterionEvidence,
  type VerificationResult,
} from './evidenceVerifier';
import {
  detectCrossPageConflicts,
  type ConflictClauseInput,
  type CrossPageConflictReport,
} from './crossPageConflictDetector';
import {
  auditExtractionCompleteness,
  type CompletenessAuditReport,
  type PageAuditItem,
  type SectionAnchorAuditItem,
  type VerifiedClauseSummary,
} from './completenessAuditor';
import {
  defaultCompanyKnowledgeAdapter,
  findHistoricalTenderReferences,
  type CompanyKnowledgeSourceAdapter,
  type CompanyKnowledgeSupplement,
  type HistoricalDatasetsMap,
  type HistoricalReferenceHint,
  type VerifiedCompanyKnowledgeBundle,
} from './verifiedCompanyKnowledge';
import {
  buildGenericTenderSpecFromVerifiedExtraction,
  evaluateGenericTender,
  toDisplayEvaluationStatus,
  type GenericEvaluatedItem,
  type GenericTenderEvaluationReport,
  type GenericTenderSpec,
  type VerifiedEvidenceCriterion,
} from './genericTenderEvaluator';
import type { TableQualitySummary } from './geminiVisionClient';

export interface VisionPipelinePageTextInput {
  pageNumber: number;
  text: string;
  isScannedOrImageOnly?: boolean;
}

export interface VisionPipelineStageTelemetry {
  triageTotalPages: number;
  triageSkippedPages: number;
  triageScannedPages: number[];
  extractedClausesCount: number;
  reconstructedTablesCount: number;
  tableQualitySummary?: TableQualitySummary;
  verifiedClausesCount: number;
  needsReviewClausesCount: number;
  visionOnlyClausesCount: number;
  rejectedClausesCount: number;
  corrigendumOverridesCount: number;
  unresolvedConflictsCount: number;
  missingPages: number[];
  unreadablePages: number[];
  failedOrPendingBatches: number[];
  referenceHintsCount: number;
}

export interface VisionEligibilityPipelineOptions
  extends Omit<ResumableExtractionOptions, 'precomputedTriage'> {
  tenderTitle: string;
  tenderReference?: string;
  filename?: string;
  estimatedCostCr?: number | null;
  escalationMultipliers?: Record<string, number>;
  state?: string;
  department?: string;
  keywords?: string[];
  geminiApiKey?: string;
  pageTexts?: VisionPipelinePageTextInput[];
  precomputedTriage?: PdfTriageReport;
  leadCompanyId?: string;
  /** Empty / undefined means DESIRE ALONE (no default partner is ever injected). */
  jvPartnerId?: string;
  evaluationDate?: Date | string;
  knowledgeAdapter?: CompanyKnowledgeSourceAdapter;
  companySupplements?: CompanyKnowledgeSupplement;
  partnerSupplements?: CompanyKnowledgeSupplement;
  explicitTenderSpec?: GenericTenderSpec;
  historicalDatasetsOverride?: HistoricalDatasetsMap;
  historicalDataDir?: string;
  disableHistoricalHints?: boolean;
}

export interface VisionEligibilityPipelineResult {
  triage: PdfTriageReport;
  extractionResult: ResumableExtractionResult;
  verificationResults: Array<{
    criterionId: string;
    verification: VerificationResult;
  }>;
  conflictReport: CrossPageConflictReport;
  completenessReport: CompletenessAuditReport;
  leadKnowledge: VerifiedCompanyKnowledgeBundle;
  partnerKnowledge: VerifiedCompanyKnowledgeBundle | null;
  referenceHints: HistoricalReferenceHint[];
  tenderSpec: GenericTenderSpec;
  evaluationReport: GenericTenderEvaluationReport;
  stageTelemetry: VisionPipelineStageTelemetry;
}

export async function runVisionEligibilityPipeline(
  pdfBuffer: Buffer,
  options: VisionEligibilityPipelineOptions
): Promise<VisionEligibilityPipelineResult> {
  // 1. Stage 1 Pure-JS Page Triage
  const triage = options.precomputedTriage ?? (await triagePdfPages(pdfBuffer));

  // 2. Resumable Multi-Batch Vision Extraction (respects billing tier gate in geminiVisionClient)
  const visionOpts: ResumableExtractionOptions = {
    ...(options as GeminiVisionOptions),
    apiKey: options.geminiApiKey || options.apiKey,
    filename: options.filename || options.tenderTitle,
    checkpointStore: options.checkpointStore,
    precomputedTriage: triage,
    denseBatchSize: options.denseBatchSize,
    standardBatchSize: options.standardBatchSize,
    overrideBatchPlan: options.overrideBatchPlan,
    maxBatchesPerInvocation: options.maxBatchesPerInvocation,
  };

  const extractionResult = await extractResumableMultiBatchDocument(
    pdfBuffer,
    visionOpts
  );

  // Build lookup maps for verification
  const pageTextMap = new Map<number, VisionPipelinePageTextInput>();
  for (const pt of options.pageTexts || []) {
    pageTextMap.set(pt.pageNumber, pt);
  }
  const triagePageMap = new Map(triage.pages.map((p) => [p.pageNumber, p]));

  // 3. Cross-Page Conflict Detection across all extracted clauses
  const conflictInputs: ConflictClauseInput[] = extractionResult.extraction.all_clauses.map(
    (c, idx) => ({
      id: `CRIT_${String(idx + 1).padStart(2, '0')}`,
      criterionType: c.criterion_type,
      parameterKey: c.parameter_key,
      clauseNumber: c.clause_number,
      sourcePage: c.source_page,
      title: c.summary,
      summary: c.summary,
      verbatimQuote: c.verbatim_quote,
      extractedNumericValue: c.extracted_numeric_value,
      extractedUnit: c.extracted_unit,
      alternativeGroupId: c.alternative_group_id,
      isAddendum: /corrigendum|addendum|amendment/i.test(
        `${c.clause_number || ''} ${c.summary}`
      ),
    })
  );
  const conflictReport = detectCrossPageConflicts(conflictInputs);

  const supersededIds = new Set<string>();
  for (const ov of conflictReport.corrigendumOverrides) {
    for (const sup of ov.supersededClauses) {
      if (sup.id) supersededIds.add(sup.id);
    }
  }

  // 4. Deep Evidence Verification per extracted criterion
  const verificationResults: Array<{ criterionId: string; verification: VerificationResult }> = [];
  const verifiedCriteria: VerifiedEvidenceCriterion[] = [];
  const verifiedSummariesForAudit: VerifiedClauseSummary[] = [];

  for (let idx = 0; idx < extractionResult.extraction.all_clauses.length; idx++) {
    const c = extractionResult.extraction.all_clauses[idx];
    const criterionId = `CRIT_${String(idx + 1).padStart(2, '0')}`;
    if (supersededIds.has(criterionId)) {
      continue; // Superseded by authoritative corrigendum clause
    }

    const pt = pageTextMap.get(c.source_page);
    const triageInfo = triagePageMap.get(c.source_page);
    const hasProvidedText = Boolean(pt && pt.text.trim().length > 0);
    const isScanned = Boolean(
      pt?.isScannedOrImageOnly ??
        (hasProvidedText ? false : triageInfo?.isScannedOrImageOnly ?? false)
    );
    const pageText = pt?.text || triageInfo?.fullPageText || '';

    const associatedTable = c.table_identifier
      ? extractionResult.reconstructedTables.find(
          (t) => t.tableIdentifier === c.table_identifier
        )
      : extractionResult.reconstructedTables.find(
          (t) => c.source_page >= t.startPage && c.source_page <= t.endPage
        );

    const verification = verifyCriterionEvidence(
      {
        criterionType: c.criterion_type,
        clauseNumber: c.clause_number ?? undefined,
        sourcePage: c.source_page,
        verbatimQuote: c.verbatim_quote,
        summary: c.summary,
        materiality: c.materiality,
        parameterKey: c.parameter_key ?? undefined,
        extractedNumericValue: c.extracted_numeric_value,
        extractedUnit: c.extracted_unit,
        tableIdentifier: c.table_identifier ?? undefined,
        tableCellAddress: c.table_cell_address ?? undefined,
        isScannedPage: isScanned,
        modelConfidence: c.confidence,
      },
      pageText,
      associatedTable,
      { isScannedOrImageOnly: isScanned }
    );

    verificationResults.push({ criterionId, verification });

    const normUnit = verification.verifiedUnit || c.extracted_unit || null;
    let normValCr =
      typeof verification.verifiedNumericValue === 'number'
        ? verification.verifiedNumericValue
        : c.extracted_numeric_value ?? null;
    let effectiveUnit = normUnit;
    if (normUnit === 'INR' && typeof normValCr === 'number') {
      normValCr = Number((normValCr / 1e7).toFixed(4));
      effectiveUnit = 'Cr';
    } else if (normUnit && /lakh|lac/i.test(normUnit) && typeof normValCr === 'number') {
      normValCr = Number((normValCr / 100).toFixed(4));
      effectiveUnit = 'Cr';
    }

    verifiedCriteria.push({
      criterionId,
      criterionType: c.criterion_type,
      parameterKey: c.parameter_key ?? undefined,
      clauseNumber: c.clause_number ?? undefined,
      sourcePage: c.source_page,
      summary: c.summary,
      verbatimQuote: c.verbatim_quote,
      verificationStatus: verification.status,
      isVerified: verification.isVerified,
      extractedNumericValue: c.extracted_numeric_value ?? null,
      extractedUnit: c.extracted_unit ?? null,
      normalizedNumericValue: normValCr,
      normalizedUnit: effectiveUnit,
      alternativeGroupId: c.alternative_group_id ?? null,
    });

    if (verification.isVerified) {
      verifiedSummariesForAudit.push({
        criterionType: c.criterion_type,
        clauseNumber: c.clause_number ?? undefined,
        sourcePage: c.source_page,
        summary: c.summary,
        materiality: c.materiality,
        parameterKey: c.parameter_key ?? undefined,
      });
    }
  }

  // 5. Extraction Completeness Audit
  const pageAudits: PageAuditItem[] = [];
  for (let p = 1; p <= triage.totalPages; p++) {
    const rawDisp: PageDisposition | undefined =
      extractionResult.extraction.page_dispositions?.[p];
    const hasClausesOnPage = extractionResult.extraction.all_clauses.some(
      (c) => c.source_page === p
    );
    const hasTablesOnPage = extractionResult.reconstructedTables.some(
      (t) => p >= t.startPage && p <= t.endPage
    );
    const disposition: PageDisposition =
      rawDisp ?? (hasClausesOnPage ? 'RELEVANT' : 'PENDING');
    pageAudits.push({
      pageNumber: p,
      disposition,
      hasQualificationCriteria: hasClausesOnPage,
      hasTables: hasTablesOnPage,
    });
  }

  const anchorAudits: SectionAnchorAuditItem[] = extractionResult.extraction.all_anchors.map(
    (a) => ({
      anchorType: a.anchor_type,
      anchorName: a.anchor_name,
      pageNumber: a.page_number,
      isReviewed:
        pageAudits.find((p) => p.pageNumber === a.page_number)?.disposition !== 'PENDING',
    })
  );

  const completenessReport = auditExtractionCompleteness(
    triage.totalPages,
    pageAudits,
    anchorAudits,
    verifiedSummariesForAudit,
    {
      tables: extractionResult.reconstructedTables,
      conflictReport,
      checkpointCoverage: extractionResult.coverage,
    }
  );

  // 6. Verified Company Knowledge Retrieval (Desire Alone unless partner explicitly supplied)
  const adapter = options.knowledgeAdapter ?? defaultCompanyKnowledgeAdapter;
  const leadKnowledge = adapter.retrieveVerifiedKnowledge(
    options.leadCompanyId || 'comp-desire-01',
    {
      evaluationDate: options.evaluationDate,
      supplements: options.companySupplements,
    }
  );
  if (!leadKnowledge) {
    throw new Error(
      `Lead company profile "${options.leadCompanyId || 'comp-desire-01'}" could not be resolved.`
    );
  }

  const cleanPartnerId = (options.jvPartnerId || '').trim();
  const partnerKnowledge = cleanPartnerId
    ? adapter.retrieveVerifiedKnowledge(cleanPartnerId, {
        evaluationDate: options.evaluationDate,
        supplements: options.partnerSupplements,
      })
    : null;

  // 7. Non-Evaluative Historical Reference Hints (never grants PASS)
  const referenceHints = options.disableHistoricalHints
    ? []
    : findHistoricalTenderReferences(
        {
          tenderTitle: options.tenderTitle,
          state: options.state,
          department: options.department,
          keywords: options.keywords,
        },
        {
          dataDir: options.historicalDataDir,
          datasetsOverride: options.historicalDatasetsOverride,
          limit: 5,
        }
      ).referenceHints;

  // 8. Build Generic Tender Spec & Run Deterministic Evaluation
  const tenderSpec =
    options.explicitTenderSpec ??
    buildGenericTenderSpecFromVerifiedExtraction({
      tenderTitle: options.tenderTitle,
      tenderReference: options.tenderReference,
      estimatedCostCr: options.estimatedCostCr,
      escalationMultipliers: options.escalationMultipliers,
      verifiedCriteria,
      completenessReport,
      conflictReport,
    });

  const evaluationReport = evaluateGenericTender(tenderSpec, leadKnowledge, {
    partnerKnowledge,
    referenceHints,
  });

  // Preserve non-discarded evidence verification & extraction telemetry warnings
  const addAuditWarning = (msg: string) => {
    if (msg && !evaluationReport.auditWarnings.includes(msg)) {
      evaluationReport.auditWarnings.push(msg);
    }
  };
  for (const vr of verificationResults) {
    if (vr.verification.status === 'VISION_ONLY_NEEDS_REVIEW') {
      addAuditWarning(
        `${vr.criterionId} (p.${vr.verification.sourcePage}): VISION_ONLY_NEEDS_REVIEW — ${vr.verification.reviewReason || 'Scanned image requires human verification.'}`
      );
    } else if (vr.verification.status === 'NEEDS_REVIEW') {
      addAuditWarning(
        `${vr.criterionId} (p.${vr.verification.sourcePage}): NEEDS_REVIEW — ${vr.verification.reviewReason || 'Quote/table verification needs manual check.'}`
      );
    } else if (vr.verification.status === 'REJECTED') {
      addAuditWarning(
        `${vr.criterionId} (p.${vr.verification.sourcePage}): REJECTED — ${vr.verification.rejectionReason || 'Quote/number failed verification.'}`
      );
    }
  }
  if (!extractionResult.coverage.isComplete) {
    addAuditWarning(
      `Checkpoint coverage incomplete: pending=${extractionResult.coverage.pendingBatches.length}, failed=${extractionResult.coverage.failedBatches.length}, unprocessedPages=[${extractionResult.coverage.unprocessedPages.join(', ')}].`
    );
  }

  const stageTelemetry: VisionPipelineStageTelemetry = {
    triageTotalPages: triage.totalPages,
    triageSkippedPages: triage.skippedPagesCount,
    triageScannedPages: triage.scannedPageNumbers,
    extractedClausesCount: extractionResult.extraction.all_clauses.length,
    reconstructedTablesCount: extractionResult.reconstructedTables.length,
    tableQualitySummary: extractionResult.extraction.table_quality_summary,
    verifiedClausesCount: verificationResults.filter((v) => v.verification.status === 'VERIFIED').length,
    needsReviewClausesCount: verificationResults.filter((v) => v.verification.status === 'NEEDS_REVIEW').length,
    visionOnlyClausesCount: verificationResults.filter((v) => v.verification.status === 'VISION_ONLY_NEEDS_REVIEW').length,
    rejectedClausesCount: verificationResults.filter((v) => v.verification.status === 'REJECTED').length,
    corrigendumOverridesCount: conflictReport.corrigendumOverrides.length,
    unresolvedConflictsCount: conflictReport.unresolvedConflicts.length,
    missingPages: completenessReport.missingPages,
    unreadablePages: completenessReport.unreadablePageNumbers,
    failedOrPendingBatches: [
      ...extractionResult.coverage.pendingBatches,
      ...extractionResult.coverage.failedBatches,
    ],
    referenceHintsCount: referenceHints.length,
  };

  return {
    triage,
    extractionResult,
    verificationResults,
    conflictReport,
    completenessReport,
    leadKnowledge,
    partnerKnowledge,
    referenceHints,
    tenderSpec,
    evaluationReport,
    stageTelemetry,
  };
}

function mapLegacyStatus(status: GenericEvaluatedItem['status']): string {
  if (status === 'PASS') return 'MATCH';
  if (status === 'FAIL') return 'NOT ELIGIBLE';
  if (status === 'INFO') return 'INFORMATION';
  return 'CANNOT BE CHECKED';
}

function buildTopCardSummary(items: GenericEvaluatedItem[], label: string): {
  status: 'PASS' | 'FAIL' | 'CANNOT CHECK';
  summary_line: string;
  page_refs: string;
  pass_count: number;
  fail_count: number;
  cannot_check_count: number;
  info_count: number;
} {
  const passCount = items.filter((i) => i.status === 'PASS').length;
  const failCount = items.filter((i) => i.status === 'FAIL').length;
  const cannotCheckCount = items.filter((i) => i.status === 'CANNOT_CHECK').length;
  const infoCount = items.filter((i) => i.status === 'INFO').length;
  const status: 'PASS' | 'FAIL' | 'CANNOT CHECK' =
    failCount > 0 ? 'FAIL' : cannotCheckCount > 0 || items.length === 0 ? 'CANNOT CHECK' : 'PASS';
  const pages = Array.from(
    new Set(
      items
        .map((i) => i.sourcePage)
        .filter((p): p is number => typeof p === 'number' && p > 0)
        .map((p) => `Page ${p}`)
    )
  );
  return {
    status,
    summary_line: `${label}: ${passCount} PASS, ${failCount} FAIL, ${cannotCheckCount} CANNOT CHECK${infoCount > 0 ? `, ${infoCount} INFO` : ''}.`,
    page_refs: pages.length > 0 ? pages.join(', ') : 'Document Source',
    pass_count: passCount,
    fail_count: failCount,
    cannot_check_count: cannotCheckCount,
    info_count: infoCount,
  };
}

function renderDeterministicTextReport(rep: GenericTenderEvaluationReport): string {
  const lines: string[] = [
    `TENDER: ${rep.tenderTitle}`,
    `EVALUATION MODE: ${rep.evaluationMode}`,
    `OVERALL VERDICT: ${rep.legacyVerdictText}`,
    `CORPORATE QUALIFICATION: ${rep.corporateQualificationStatus} | PROPOSAL READINESS: ${rep.proposalReadinessStatus}`,
    '',
  ];

  const sectionOrder: Array<{ key: 'Financial' | 'Technical' | 'Others'; items: GenericEvaluatedItem[] }> = [
    { key: 'Financial', items: rep.sections.Financial },
    { key: 'Technical', items: rep.sections.Technical },
    { key: 'Others', items: rep.sections.Others },
  ];

  for (const sec of sectionOrder) {
    lines.push(`=== ${sec.key.toUpperCase()} ===`);
    if (sec.items.length === 0) {
      lines.push('  (No extracted criteria)');
    }
    for (const item of sec.items) {
      const disp = item.displayStatus ?? toDisplayEvaluationStatus(item.status);
      lines.push(
        `[${disp}] ${item.ruleId} | p.${item.sourcePage ?? 'N/A'} | ${item.title} — ${item.reasoning}`
      );
    }
    lines.push('');
  }
  return lines.join('\n');
}

/**
 * Formats the Stage C4/D1 pipeline result into the backward-compatible JSON contract expected
 * by `/api/v1/tender/analyze` & existing `EligibilityChecker.tsx` consumers without
 * generating subjective AI eligibility percentages.
 */
export function formatPipelineResponseForLegacyContract(
  pipelineResult: VisionEligibilityPipelineResult,
  meta: {
    tenderId: string;
    filename: string;
    projectCategory?: string;
  }
) {
  const rep = pipelineResult.evaluationReport;
  const legacyVerdict = rep.legacyVerdictText;
  const isEligible = rep.corporateQualificationStatus === 'PASS';
  const isCannotDetermine = rep.corporateQualificationStatus === 'CANNOT_CHECK';

  const toBreakdownItem = (item: GenericEvaluatedItem, idx: number, prefix: string) => {
    const legacyStatus = mapLegacyStatus(item.status);
    const displayStatus = item.displayStatus ?? toDisplayEvaluationStatus(item.status);
    const evidenceSourceSummary =
      item.companyEvidenceRefs.length > 0
        ? item.companyEvidenceRefs
            .map(
              (r) =>
                `${r.sourceDocument} [${r.sourcePageOrRef}] (${r.verificationStatus}${r.validUpto ? `, validUpto=${r.validUpto}` : ''}${r.isExpired ? ', EXPIRED' : ''})`
            )
            .join('; ')
        : 'No verified company document cited';

    return {
      criterion_id: item.ruleId,
      clause_no: item.clauseNumber || `${prefix}-${idx + 1}`,
      clause_number: item.clauseNumber || `${prefix}-${idx + 1}`,
      clause_title: item.title,
      requirement_type:
        item.category === 'FINANCIAL'
          ? 'Financial'
          : item.category === 'TECHNICAL'
            ? 'Technical'
            : 'Others',
      clause_group:
        item.readinessDomain === 'CONTRACTUAL_INFO'
          ? 'contract_term'
          : item.readinessDomain === 'PROPOSAL_READINESS'
            ? 'mandatory_submission'
            : 'qualification_criterion',
      is_eligibility_criterion: item.readinessDomain === 'CORPORATE_QUALIFICATION',
      applicable_jv_rule: rep.jvEvaluation.policyStatus,
      tender_requirement: item.verbatimQuote,
      required_value: item.requirementSummary,
      extracted_value: item.extractedValue ?? null,
      extracted_unit: item.extractedUnit ?? null,
      desire_value: `${item.companyEvidenceSummary} — Source: ${evidenceSourceSummary}`,
      desire_status: legacyStatus,
      jv_value: rep.jvEvaluation.poolingPermitted ? 'Evaluated per JV formula' : rep.jvEvaluation.policyStatus,
      jv_status: rep.jvEvaluation.poolingPermitted ? legacyStatus : 'NOT APPLICABLE',
      combined_value: item.companyEvidenceSummary,
      status: legacyStatus,
      active_status: legacyStatus,
      evaluation_status: displayStatus,
      verification_status: item.tenderEvidenceVerificationStatus || 'NEEDS_REVIEW',
      fulfilled_pct: displayStatus,
      active_val: item.companyEvidenceSummary,
      gap_notes: item.reasoning,
      explanation: item.reasoning,
      required_doc:
        item.readinessDomain === 'PROPOSAL_READINESS'
          ? 'Prepare tender submission document/CV'
          : 'Upload verified certificate to confirm',
      source_page: item.sourcePage,
      page_ref: item.sourcePage ? `Page ${item.sourcePage}` : 'Not Specified in Document',
      company_evidence_refs: item.companyEvidenceRefs,
    };
  };

  // Strict AGENTS.md order: Financial -> Technical -> Others
  const clausesBreakdown = [
    ...rep.sections.Financial.map((item, idx) => toBreakdownItem(item, idx, 'FIN')),
    ...rep.sections.Technical.map((item, idx) => toBreakdownItem(item, idx, 'TECH')),
    ...rep.sections.Others.map((item, idx) => toBreakdownItem(item, idx, 'OTH')),
  ];

  const topCard = {
    financial: buildTopCardSummary(rep.sections.Financial, 'Financial'),
    technical: buildTopCardSummary(rep.sections.Technical, 'Technical'),
    others: buildTopCardSummary(rep.sections.Others, 'Others'),
  };
  const renderedText = renderDeterministicTextReport(rep);
  const executiveSummary = `${topCard.financial.summary_line} ${topCard.technical.summary_line} ${topCard.others.summary_line}`;
  const recommendation =
    rep.overallVerdict === 'QUALIFIED_AND_READY'
      ? 'BID — All corporate qualification and proposal readiness checks are verified.'
      : rep.overallVerdict === 'QUALIFIED_BUT_PROPOSAL_INCOMPLETE'
        ? 'CORPORATE QUALIFIED — Prepare pending proposal submission items/CVs before bidding.'
        : rep.overallVerdict === 'DISQUALIFIED'
          ? 'DO NOT BID / REVISE STRATEGY — Mandatory tender criteria failed.'
          : 'MANUAL VERIFICATION REQUIRED — Incomplete extraction, conflict, or missing verified evidence.';

  const evaluationReport = {
    pipeline: 'vision_c4_generic',
    tender_id: meta.tenderId,
    tender_title: rep.tenderTitle,
    tender_reference: rep.tenderReference || 'Not Specified in Document',
    project_category: meta.projectCategory || 'EPC',
    filename: meta.filename,
    is_rejected_non_tender: false,
    verdict: legacyVerdict,
    overall_verdict: rep.overallVerdict,
    corporate_qualification_status: rep.corporateQualificationStatus,
    proposal_readiness_status: rep.proposalReadinessStatus,
    eligibility_score: null,
    score_mode: 'DETERMINISTIC_NON_PERCENTAGE',
    subjective_ai_scoring_disabled: true,
    overall_health: isEligible ? 'Green' : isCannotDetermine ? 'Yellow' : 'Red',
    top_card: topCard,
    sections: rep.sections,
    rendered_text: renderedText,
    executive_summary: executiveSummary,
    recommendation,
    alternative_group_results: rep.alternativeGroupResults,
    jv_evaluation: rep.jvEvaluation,
    reference_hints: rep.nonEvaluativeReferenceHints,
    stage_telemetry: pipelineResult.stageTelemetry,
    reconstructed_tables_summary:
      pipelineResult.extractionResult.extraction.table_quality_summary || null,
    completeness_audit: {
      isComplete: pipelineResult.completenessReport.isComplete,
      canProduceDefinitiveVerdict: pipelineResult.completenessReport.canProduceDefinitiveVerdict,
      verdictOverrideReason: pipelineResult.completenessReport.verdictOverrideReason,
      missingPages: pipelineResult.completenessReport.missingPages,
      unreadablePages: pipelineResult.completenessReport.unreadablePageNumbers,
    },
    conflict_report: {
      hasUnresolvedConflicts: pipelineResult.conflictReport.hasUnresolvedConflicts,
      unresolvedCount: pipelineResult.conflictReport.unresolvedConflicts.length,
      corrigendumOverrideCount: pipelineResult.conflictReport.corrigendumOverrides.length,
    },
    desire_alone: {
      score: null,
      status: legacyVerdict,
      fulfilled_pct: isEligible ? 'Eligible' : legacyVerdict,
    },
    jv_alone: {
      score: null,
      status: rep.jvEvaluation.policyStatus,
      fulfilled_pct: rep.jvEvaluation.policyStatus,
    },
    combined_jv: {
      score: null,
      status: legacyVerdict,
      fulfilled_pct: isEligible ? 'Eligible' : legacyVerdict,
    },
    clauses_breakdown: clausesBreakdown,
    audit_warnings: rep.auditWarnings,
  };

  return {
    status: 'success',
    pipeline: 'vision_c4_generic',
    filename: meta.filename,
    tender_id: meta.tenderId,
    verdict: legacyVerdict,
    top_card: topCard,
    sections: rep.sections,
    rendered_text: renderedText,
    evaluation_report: evaluationReport,
    report: evaluationReport,
  };
}
