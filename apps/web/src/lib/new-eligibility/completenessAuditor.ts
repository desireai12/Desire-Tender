/**
 * Completeness Audit Engine (Phase C Stage C3)
 *
 * Requirements:
 *  1. Every page and relevant section must have a recorded processing disposition.
 *  2. Distinguishes 5 distinct category states across FINANCIAL, TECHNICAL, and OTHERS:
 *      - ABSENT_FROM_TENDER: Confirmed absent ONLY after complete full-document discovery.
 *      - NOT_DETECTED_WITH_INSUFFICIENT_DISCOVERY: Discovery incomplete / pages unresolved -> BLOCKS verdict.
 *      - PRESENT_BUT_NOT_EXTRACTED: Section present in structure/anchors, zero clauses extracted -> BLOCKS verdict.
 *      - UNREADABLE_OR_UNRESOLVED: Qualification page unreadable, failed, or exhausted retries -> BLOCKS verdict.
 *      - PRESENT_AND_REVIEWED: Successfully extracted and verified.
 *  3. Requires at least one verified FINANCIAL and one verified TECHNICAL criterion before
 *     producing a definitive verdict, unless the missing category is conclusively verified as
 *     ABSENT_FROM_TENDER after 100% complete discovery (zero Others-only bypass).
 *  4. Blocks definitive verdicts when critical qualification tables are UNRELIABLE.
 *  5. Integrates unresolved cross-page conflicts, unreadable pages, and incomplete/failed batches,
 *     reporting exact missing pages and unresolved categories cleanly.
 */

import type { PageDisposition, StructuralAnchorType, CriterionType } from './dbTypes';
import { validateTableQuality, type StructuredTablePayload } from './tableReconstructor';
import type { CrossPageConflictReport, DetectedConflictRecord } from './crossPageConflictDetector';
import type { CheckpointCoverageReport } from './extractionCheckpoint';

export type CategoryAuditStatus =
  | 'ABSENT_FROM_TENDER'
  | 'NOT_DETECTED_WITH_INSUFFICIENT_DISCOVERY'
  | 'PRESENT_BUT_NOT_EXTRACTED'
  | 'UNREADABLE_OR_UNRESOLVED'
  | 'PRESENT_AND_REVIEWED';

export interface PageAuditItem {
  pageNumber: number;
  disposition: PageDisposition;
  hasQualificationCriteria?: boolean;
  hasTables?: boolean;
  detectedCategory?: string | null;
}

export interface SectionAnchorAuditItem {
  anchorType: StructuralAnchorType;
  anchorName: string;
  pageNumber: number;
  isReviewed: boolean;
  category?: 'FINANCIAL' | 'TECHNICAL' | 'OTHERS' | 'GENERAL';
}

export interface VerifiedClauseSummary {
  criterionType: CriterionType;
  clauseNumber?: string;
  sourcePage: number;
  summary: string;
  materiality: string;
  parameterKey?: string;
  isAddendum?: boolean;
}

export interface CategoryEvaluationResult {
  category: CriterionType;
  status: CategoryAuditStatus;
  clauseCount: number;
  explanation: string;
}

export type ExtractedTableRole = 'BIDDER_PROFORMA_FORM' | 'QUALIFICATION_TABLE';

export interface BidderProformaFormAuditSummary {
  tableIdentifier: string;
  title?: string;
  category: string;
  role: 'BIDDER_PROFORMA_FORM';
  startPage: number;
  endPage: number;
  reason: string;
}

export interface UnreliableTableAuditSummary {
  tableIdentifier: string;
  title?: string;
  category: string;
  startPage: number;
  endPage: number;
  issues: string[];
}

export interface CompletenessAuditOptions {
  tables?: StructuredTablePayload[];
  conflictReport?: CrossPageConflictReport;
  checkpointCoverage?: CheckpointCoverageReport;
}

export interface QualificationExtractionMetrics {
  /** Numerator: reviewed qualification anchors + reliable qualification tables + resolved mandatory categories. */
  resolvedUnits: number;
  /** Denominator: total qualification anchors + total qualification tables + mandatory categories + unresolved pages (missing/failed/unreadable). */
  totalUnits: number;
  /** Percentage of relevant qualification content extracted & classified (clamped <= 99 if qualificationExtractionComplete is false). */
  percent: number;
  qualAnchorsReviewed: number;
  qualAnchorsTotal: number;
  qualTablesReliable: number;
  qualTablesTotal: number;
  excludedBidderProformaCount: number;
  unresolvedPagesCount: number;
}

export interface CompletenessAuditReport {
  isComplete: boolean;
  /** Dimension A (GA-Infra-09/10): true iff all 1..N PDF pages reached terminal disposition with 0 missing/unreadable/failed pages or batches. */
  documentReadingComplete: boolean;
  /** Dimension B (GA-Infra-09/10): true iff document reading + qualification sections/tables are complete (independent of cross-page conflicts & company evidence). */
  qualificationExtractionComplete: boolean;
  /** Explicit Dimension B numerator/denominator metrics (GA-Infra-10). */
  qualificationExtractionMetrics?: QualificationExtractionMetrics;
  canProduceDefinitiveVerdict: boolean;
  verdictOverrideReason?: string;
  canonicalVerdictOverride?: 'INCOMPLETE EXTRACTION' | 'CANNOT DETERMINE';
  totalPages: number;
  terminalPagesCount: number;
  unreadablePagesCount: number;
  failedPagesCount: number;
  missingPages: number[];
  unreadablePageNumbers: number[];
  failedPageNumbers: number[];
  missingOrFailedBatches: number[];
  isDiscoveryComplete: boolean;
  categoryStatuses: Record<CriterionType, CategoryEvaluationResult>;
  unreviewedQualificationSections: SectionAnchorAuditItem[];
  missingOrUnresolvedCategories: CriterionType[];
  unreliableQualificationTables: UnreliableTableAuditSummary[];
  bidderProformaForms?: BidderProformaFormAuditSummary[];
  unresolvedConflicts: DetectedConflictRecord[];
  detectedCorrigendaContradictions: Array<{
    parameterKey: string;
    originalQuote: string;
    amendedQuote: string;
    corrigendumPage: number;
  }>;
  auditNotes: string[];
}

/**
 * Determines whether a specific criterion category is indicated in structural anchors or page metadata.
 */
export function isCategoryIndicatedInTender(
  category: CriterionType,
  anchors: SectionAnchorAuditItem[],
  pages: PageAuditItem[]
): boolean {
  if (category === 'FINANCIAL') {
    const hasFinAnchor = anchors.some(
      a =>
        a.anchorType === 'FINANCIAL_FORMAT' ||
        /\b(?:financial|turnover|net\s*worth|solvency|bid\s*capacity|fin\b)\b/i.test(a.anchorName)
    );
    const hasFinPage = pages.some(p => p.detectedCategory?.toUpperCase() === 'FINANCIAL');
    return hasFinAnchor || hasFinPage;
  }

  if (category === 'TECHNICAL') {
    const hasTechAnchor = anchors.some(
      a =>
        a.anchorType === 'TECHNICAL_SPECS' ||
        /\b(?:technical|similar\s*work|experience|plant|equipment|machinery|key\s*personnel)\b/i.test(a.anchorName)
    );
    const hasTechPage = pages.some(p => p.detectedCategory?.toUpperCase() === 'TECHNICAL');
    return hasTechAnchor || hasTechPage;
  }

  const hasOtherAnchor = anchors.some(a => a.anchorType === 'ANNEXURE' || a.anchorType === 'SCHEDULE');
  const hasOtherPage = pages.some(p => p.detectedCategory?.toUpperCase() === 'OTHERS');
  return hasOtherAnchor || hasOtherPage;
}

export const isCategoryPresentInTender = isCategoryIndicatedInTender;

const TERMINAL_DISPOSITIONS = new Set<PageDisposition>([
  'RELEVANT',
  'REVIEWED_NO_CRITERIA',
  'NEEDS_REVIEW',
  'NEEDS_REVIEW_EXHAUSTED',
  'UNREADABLE',
  'FAILED'
]);

/**
 * Conservatively classifies whether a reconstructed table is a blank bidder-fillable
 * proforma submission template (`BIDDER_PROFORMA_FORM`) vs. an actual tender
 * `QUALIFICATION_TABLE`.
 *
 * Strict safety rules (Phase D4.4.53):
 *  - Requires explicit bidder-proforma form identity (e.g. FORM-2, FORM-5, FORM-6,
 *    FORM-16, FORM-20, Proforma, List of works already completed, Work-wise details).
 *  - Rejects classification as `BIDDER_PROFORMA_FORM` if ANY cell has scan degradation
 *    (`UNCLEAR_SCAN` / `PARTIAL_CUTOFF`) or if ANY non-header data cell contains
 *    populated eligibility thresholds / quantities / currency amounts.
 *  - Blank bidder forms are never counted as extracted qualification criteria and do
 *    not independently trigger `INCOMPLETE EXTRACTION`.
 */
export function classifyExtractedTableRole(
  tbl: StructuredTablePayload
): { role: ExtractedTableRole; reason: string } {
  const idAndTitle = `${tbl.tableIdentifier || ''} ${tbl.title || ''}`.trim();
  const isProformaIdentity =
    tbl.category === 'BID_SUBMISSION' ||
    /(?:^|[^a-z0-9])(?:form[-_\s]*\d+[a-z]?|proforma|format[-_\s]*\d+[a-z]?|appendix[-_\s]*[ivxlcdm]+(?![a-z])|to\s+be\s+(?:prepared|submitted)\s+on\s+the\s+letterhead\s+of\s+the\s+bidder|annexures?\s+of\s+itb|work[-_\s]*wise[-_\s]*details|list\s+of\s+works?\s+(?:already\s+)?completed|details\s+of\s+(?:experience\s+for\s+physical\s+qualification|personnel|works?\s+(?:already\s+)?completed)|key\s+technical,?\s*administrative\s+personnel|table\s+to\s+calculate\s+the\s+value\s+of\s+[a-z]\b|value\s+of\s+civil\s+engineering\s+works[\s\S]{0,60}last\s+\d+\s+years?|civil_engineering_works_table)(?![a-z0-9])/i.test(
      idAndTitle
    );

  const dataRows = (tbl.rows || []).filter(r => !r.isHeaderRow);

  // GA-Infra-14: A table with 0 data rows AND a generic placeholder ID (e.g. table_p44_15)
  // that has no scan degradation is an empty/header-only structural fragment, not a populated qualification table.
  const isEmptyGenericProformaFragment =
    dataRows.length === 0 &&
    /^table_p\d+(?:_\d+)?$/i.test(String(tbl.tableIdentifier || '').trim()) &&
    !(tbl.rows || []).some(r =>
      (r.cells || []).some(
        c => c.uncertaintyFlag === 'UNCLEAR_SCAN' || c.uncertaintyFlag === 'PARTIAL_CUTOFF'
      )
    );

  if (!isProformaIdentity && !isEmptyGenericProformaFragment) {
    return { role: 'QUALIFICATION_TABLE', reason: 'Standard tender table (not a bidder proforma template).' };
  }

  // Never exempt tables with scan/cutoff degradation from reliability auditing
  const hasScanDegradation = (tbl.rows || []).some(r =>
    (r.cells || []).some(
      c => c.uncertaintyFlag === 'UNCLEAR_SCAN' || c.uncertaintyFlag === 'PARTIAL_CUTOFF'
    )
  );
  if (hasScanDegradation) {
    return {
      role: 'QUALIFICATION_TABLE',
      reason: 'Form table has UNCLEAR_SCAN or PARTIAL_CUTOFF flags and must remain subject to reliability audit.',
    };
  }

  // Blank header-only form (0 data rows) -> clearly a bidder-fillable proforma
  if (dataRows.length === 0) {
    return {
      role: 'BIDDER_PROFORMA_FORM',
      reason: `Blank bidder-fillable proforma "${tbl.tableIdentifier}" contains header template only (0 data rows).`,
    };
  }

  // Inspect non-header cells: if ANY cell contains an actual populated tender threshold,
  // currency value, percentage, or physical quantity (excluding serial numbers, FY labels,
  // or blank/underscore placeholders), treat it as a populated QUALIFICATION_TABLE!
  const POPULATED_THRESHOLD_REGEX =
    /(?:₹|rs\.?|inr)\s*\d|\b\d+(?:\.\d+)?\s*(?:cr(?:ore)?s?|lakhs?|lacs?|%|mld|ml\b|kl\b|kw\b|mw\b|km\b|mm\b|years?|yrs?|months?|days?)\b|(?:>=|<=|≥|≤|min(?:imum)?\s+\d)/i;
  const FY_OR_SERIAL_ONLY_REGEX =
    /^(?:\(?[ivxlcdm]+\)?\.?|\d+[a-z]?\.?|sr\.?\s*no\.?|(?:fy\s*)?20\d{2}\s*[-–]\s*(?:20)?\d{2}|[-_.\s/]*)$/i;

  for (const row of dataRows) {
    for (const cell of row.cells || []) {
      const val = String(cell.value || '').trim();
      if (!val || cell.isEmptyStructural || FY_OR_SERIAL_ONLY_REGEX.test(val)) continue;
      if (POPULATED_THRESHOLD_REGEX.test(val)) {
        return {
          role: 'QUALIFICATION_TABLE',
          reason: `Populated form "${tbl.tableIdentifier}" contains explicit threshold/numeric evidence ("${val.slice(0, 48)}").`,
        };
      }
    }
  }

  // Verify the form actually has blank/fillable structure (empty cells or placeholder rows)
  let totalCells = 0;
  let emptyOrLabelCells = 0;
  for (const row of dataRows) {
    const cells = row.cells || [];
    totalCells += cells.length;
    cells.forEach((c, idx) => {
      const val = String(c.value || '').trim();
      if (
        !val ||
        c.isEmptyStructural ||
        FY_OR_SERIAL_ONLY_REGEX.test(val) ||
        /^[_.\-:\s]+$/.test(val) ||
        idx === 0 ||
        (idx === 1 && cells.length >= 2)
      ) {
        emptyOrLabelCells++;
      }
    });
  }

  if (totalCells === 0 || emptyOrLabelCells / totalCells >= 0.6) {
    return {
      role: 'BIDDER_PROFORMA_FORM',
      reason: `Blank bidder-fillable submission template "${tbl.tableIdentifier}" (no populated tender qualification thresholds).`,
    };
  }

  return {
    role: 'QUALIFICATION_TABLE',
    reason: `Form "${tbl.tableIdentifier}" has densely populated data cells and remains audited as a qualification table.`,
  };
}

/**
 * Runs a comprehensive completeness audit across pages, anchors, verified clauses,
 * reconstructed tables, cross-page conflicts, and resumable batch checkpoints.
 */
export function auditExtractionCompleteness(
  totalPages: number,
  pages: PageAuditItem[],
  anchors: SectionAnchorAuditItem[],
  clauses: VerifiedClauseSummary[],
  options?: CompletenessAuditOptions
): CompletenessAuditReport {
  const auditNotes: string[] = [];

  // 1. Audit Page Dispositions & Explicit Missing Pages 1..N
  const unreadablePages = pages.filter(p => p.disposition === 'UNREADABLE');
  const failedPages = pages.filter(
    p => p.disposition === 'FAILED' || p.disposition === 'NEEDS_REVIEW_EXHAUSTED'
  );
  const terminalPages = pages.filter(p => TERMINAL_DISPOSITIONS.has(p.disposition));

  const pageMap = new Map<number, PageAuditItem>();
  for (const p of pages) {
    pageMap.set(p.pageNumber, p);
  }

  const missingPagesSet = new Set<number>(options?.checkpointCoverage?.unprocessedPages || []);
  for (let p = 1; p <= totalPages; p++) {
    const item = pageMap.get(p);
    if (
      !item ||
      item.disposition === 'PENDING' ||
      item.disposition === 'PROCESSING' ||
      item.disposition === 'PROCESSING_RETRY'
    ) {
      missingPagesSet.add(p);
    }
  }
  const missingPages = Array.from(missingPagesSet).sort((a, b) => a - b);

  const unreadablePageNumbers = unreadablePages.map(p => p.pageNumber).sort((a, b) => a - b);
  const failedPageNumbers = Array.from(
    new Set([
      ...failedPages.map(p => p.pageNumber),
      ...(options?.checkpointCoverage?.failedOrUnreadablePages || []).filter(
        p => !unreadablePageNumbers.includes(p)
      )
    ])
  ).sort((a, b) => a - b);

  const missingOrFailedBatches = Array.from(
    new Set([
      ...(options?.checkpointCoverage?.pendingBatches || []),
      ...(options?.checkpointCoverage?.failedBatches || [])
    ])
  ).sort((a, b) => a - b);

  if (unreadablePageNumbers.length > 0) {
    auditNotes.push(
      `${unreadablePageNumbers.length} page(s) marked UNREADABLE: [${unreadablePageNumbers.join(', ')}].`
    );
  }
  if (failedPageNumbers.length > 0) {
    auditNotes.push(
      `${failedPageNumbers.length} page(s) failed/exhausted retries: [${failedPageNumbers.join(', ')}].`
    );
  }
  if (missingPages.length > 0 && missingPages.length <= 25) {
    auditNotes.push(`Missing/unprocessed page(s): [${missingPages.join(', ')}].`);
  } else if (missingPages.length > 25) {
    auditNotes.push(`${missingPages.length} pages remain unprocessed (first few: ${missingPages.slice(0, 10).join(', ')}...).`);
  }
  if (missingOrFailedBatches.length > 0) {
    auditNotes.push(`Pending or failed extraction batch indices: [${missingOrFailedBatches.join(', ')}].`);
  }

  // 2. Audit Structural Qualification Anchors
  const unreviewedAnchors: SectionAnchorAuditItem[] = [];
  const qualAnchors = anchors.filter(
    a =>
      a.anchorType === 'QUALIFICATION_CRITERIA' ||
      a.anchorType === 'NIT_HEADER' ||
      a.anchorType === 'FINANCIAL_FORMAT' ||
      a.anchorType === 'TECHNICAL_SPECS'
  );

  for (const anchor of qualAnchors) {
    const pageItem = pageMap.get(anchor.pageNumber);
    const hasClausesOnPage = clauses.some(c => c.sourcePage === anchor.pageNumber);
    const isDispositionReviewed =
      pageItem?.disposition === 'RELEVANT' || pageItem?.disposition === 'REVIEWED_NO_CRITERIA';

    if (!isDispositionReviewed && !hasClausesOnPage) {
      unreviewedAnchors.push({ ...anchor, isReviewed: false });
      auditNotes.push(
        `Qualification section "${anchor.anchorName}" on page ${anchor.pageNumber} was not fully reviewed.`
      );
    }
  }

  // 3. Evaluate Full Document Discovery Completeness
  const isAllPagesTerminal =
    totalPages > 0 &&
    terminalPages.length >= totalPages &&
    missingPages.length === 0;
  const isZeroUnreviewedAnchors = unreviewedAnchors.length === 0;
  const isZeroUnreadableOrFailed =
    unreadablePageNumbers.length === 0 &&
    failedPageNumbers.length === 0 &&
    missingOrFailedBatches.length === 0 &&
    (options?.checkpointCoverage ? options.checkpointCoverage.isComplete : true);

  const isDiscoveryComplete =
    isAllPagesTerminal && isZeroUnreviewedAnchors && isZeroUnreadableOrFailed;

  // 4. Dynamic Category Status Evaluation (Financial, Technical, Others)
  const categories: CriterionType[] = ['FINANCIAL', 'TECHNICAL', 'OTHERS'];
  const categoryStatuses = {} as Record<CriterionType, CategoryEvaluationResult>;
  const missingOrUnresolvedCategories: CriterionType[] = [];

  for (const cat of categories) {
    const catClauses = clauses.filter(c => c.criterionType === cat);
    const isIndicated = isCategoryIndicatedInTender(cat, anchors, pages);

    if (catClauses.length > 0) {
      categoryStatuses[cat] = {
        category: cat,
        status: 'PRESENT_AND_REVIEWED',
        clauseCount: catClauses.length,
        explanation: `${cat} criteria extracted and reviewed (${catClauses.length} clause(s)).`
      };
    } else if (isIndicated) {
      const catAnchors = anchors.filter(
        a =>
          (cat === 'FINANCIAL' &&
            (a.anchorType === 'FINANCIAL_FORMAT' || /financial|turnover/i.test(a.anchorName))) ||
          (cat === 'TECHNICAL' &&
            (a.anchorType === 'TECHNICAL_SPECS' || /technical|similar/i.test(a.anchorName)))
      );
      const catAnchorPages = catAnchors.map(a => a.pageNumber);
      const hasUnresolvedCategoryPage = unreadablePages
        .concat(failedPages)
        .some(
          p =>
            catAnchorPages.includes(p.pageNumber) ||
            pageMap.get(p.pageNumber)?.detectedCategory?.toUpperCase() === cat
        );

      if (hasUnresolvedCategoryPage) {
        categoryStatuses[cat] = {
          category: cat,
          status: 'UNREADABLE_OR_UNRESOLVED',
          clauseCount: 0,
          explanation: `${cat} qualification section present but page(s) are unreadable or failed extraction.`
        };
        missingOrUnresolvedCategories.push(cat);
        auditNotes.push(`${cat} qualification pages are unreadable or unresolved.`);
      } else {
        categoryStatuses[cat] = {
          category: cat,
          status: 'PRESENT_BUT_NOT_EXTRACTED',
          clauseCount: 0,
          explanation: `${cat} qualification section identified in document structure, but no criteria were extracted.`
        };
        missingOrUnresolvedCategories.push(cat);
        auditNotes.push(`${cat} criteria present in tender structure but missing from extraction.`);
      }
    } else {
      if (isDiscoveryComplete) {
        categoryStatuses[cat] = {
          category: cat,
          status: 'ABSENT_FROM_TENDER',
          clauseCount: 0,
          explanation: `${cat} qualification criteria confirmed absent from tender after complete full-document review.`
        };
        auditNotes.push(`${cat} criteria confirmed absent after complete document coverage.`);
      } else {
        const unreviewedCount = Math.max(missingPages.length, Math.max(0, totalPages - terminalPages.length));
        categoryStatuses[cat] = {
          category: cat,
          status: 'NOT_DETECTED_WITH_INSUFFICIENT_DISCOVERY',
          clauseCount: 0,
          explanation: `${cat} criteria not detected, but discovery is incomplete (${unreviewedCount} unreviewed/failed/missing page(s)). Absence cannot be verified.`
        };
        missingOrUnresolvedCategories.push(cat);
        auditNotes.push(
          `${cat} criteria not detected, but discovery is incomplete. Absence cannot be certified.`
        );
      }
    }
  }

  // 5. Audit Reconstructed Qualification Tables for UNRELIABLE Quality
  // (Blank bidder-fillable proforma forms like FORM-2, FORM-5, FORM-6, FORM-16, FORM-20
  //  are classified as BIDDER_PROFORMA_FORM and do NOT independently trigger INCOMPLETE EXTRACTION.)
  const unreliableQualificationTables: UnreliableTableAuditSummary[] = [];
  const bidderProformaForms: BidderProformaFormAuditSummary[] = [];
  let qualTablesTotalCount = 0;
  for (const tbl of options?.tables || []) {
    const tableRole = classifyExtractedTableRole(tbl);
    if (tableRole.role === 'BIDDER_PROFORMA_FORM') {
      bidderProformaForms.push({
        tableIdentifier: tbl.tableIdentifier,
        title: tbl.title,
        category: tbl.category,
        role: 'BIDDER_PROFORMA_FORM',
        startPage: tbl.startPage,
        endPage: tbl.endPage,
        reason: tableRole.reason,
      });
      auditNotes.push(
        `Bidder proforma template "${tbl.title || tbl.tableIdentifier}" (pp. ${tbl.startPage}-${tbl.endPage}) classified as BIDDER_PROFORMA_FORM (excluded from unreliable qualification table gate).`
      );
      continue;
    }

    const qc = tbl.qualityReport || validateTableQuality(tbl);
    const isQualCat = ['FINANCIAL', 'TECHNICAL', 'OTHERS', 'OTHER_ELIGIBILITY'].includes(tbl.category);
    const overlapsQualAnchor = qualAnchors.some(
      a => a.pageNumber >= tbl.startPage && a.pageNumber <= tbl.endPage
    );
    if (isQualCat || overlapsQualAnchor) {
      qualTablesTotalCount++;
    }
    if ((isQualCat || overlapsQualAnchor) && qc.reliabilityStatus === 'UNRELIABLE') {
      unreliableQualificationTables.push({
        tableIdentifier: tbl.tableIdentifier,
        title: tbl.title,
        category: tbl.category,
        startPage: tbl.startPage,
        endPage: tbl.endPage,
        issues: qc.issues
      });
      auditNotes.push(
        `Qualification table "${tbl.title || tbl.tableIdentifier}" (pp. ${tbl.startPage}-${tbl.endPage}) is UNRELIABLE: ${qc.issues.join(' ')}`
      );
    }
  }

  // 6. Corrigenda & Cross-Page Conflicts
  const contradictions: CompletenessAuditReport['detectedCorrigendaContradictions'] = [];
  const addendaClauses = clauses.filter(
    c => c.isAddendum || c.clauseNumber?.toLowerCase().includes('corrigend')
  );

  for (const addendum of addendaClauses) {
    if (addendum.parameterKey) {
      const original = clauses.find(
        c => c.parameterKey === addendum.parameterKey && c !== addendum
      );
      if (original) {
        contradictions.push({
          parameterKey: addendum.parameterKey,
          originalQuote: original.summary,
          amendedQuote: addendum.summary,
          corrigendumPage: addendum.sourcePage
        });
        auditNotes.push(
          `Corrigendum on page ${addendum.sourcePage} amends parameter "${addendum.parameterKey}". Precedence applies.`
        );
      }
    }
  }

  if (options?.conflictReport?.corrigendumOverrides) {
    for (const co of options.conflictReport.corrigendumOverrides) {
      const already = contradictions.some(
        x => x.parameterKey === co.parameterKey && x.corrigendumPage === co.effectiveClause?.sourcePage
      );
      if (!already && co.effectiveClause) {
        contradictions.push({
          parameterKey: co.parameterKey,
          originalQuote: co.supersededClauses[0]?.summary || 'Prior base clause',
          amendedQuote: co.effectiveClause.summary,
          corrigendumPage: co.effectiveClause.sourcePage
        });
      }
    }
  }

  const unresolvedConflicts = options?.conflictReport?.unresolvedConflicts || [];
  for (const uc of unresolvedConflicts) {
    auditNotes.push(`Unresolved cross-page conflict on "${uc.parameterKey}": ${uc.explanation}`);
  }

  // 7. Final Completeness & Definitive Verdict Gate
  // Enforces:
  //  - At least 1 Financial OR Technical criterion reviewed (Others-only cannot approve a verdict)
  //  - Both Financial AND Technical must be PRESENT_AND_REVIEWED or conclusively ABSENT_FROM_TENDER
  //  - Zero unreliable qualification tables, zero unresolved conflicts, zero missing/failed pages or batches
  const finStatus = categoryStatuses.FINANCIAL.status;
  const techStatus = categoryStatuses.TECHNICAL.status;
  const hasFinancialOrTechnicalReviewed =
    finStatus === 'PRESENT_AND_REVIEWED' || techStatus === 'PRESENT_AND_REVIEWED';
  const finResolved = finStatus === 'PRESENT_AND_REVIEWED' || finStatus === 'ABSENT_FROM_TENDER';
  const techResolved = techStatus === 'PRESENT_AND_REVIEWED' || techStatus === 'ABSENT_FROM_TENDER';

  const hasUnreadableInCriticalSection = unreadablePages.some(p =>
    qualAnchors.some(a => Math.abs(a.pageNumber - p.pageNumber) <= 3)
  );

  const qualificationExtractionComplete =
    hasFinancialOrTechnicalReviewed &&
    finResolved &&
    techResolved &&
    clauses.length > 0 &&
    missingOrUnresolvedCategories.length === 0 &&
    unreviewedAnchors.length === 0 &&
    unreliableQualificationTables.length === 0 &&
    missingPages.length === 0 &&
    missingOrFailedBatches.length === 0 &&
    failedPageNumbers.length === 0 &&
    !hasUnreadableInCriticalSection;

  const canProduceDefinitiveVerdict =
    qualificationExtractionComplete && unresolvedConflicts.length === 0;

  let verdictOverrideReason: string | undefined;
  let canonicalVerdictOverride: CompletenessAuditReport['canonicalVerdictOverride'];

  if (!canProduceDefinitiveVerdict) {
    if (
      missingOrUnresolvedCategories.length > 0 ||
      unreliableQualificationTables.length > 0 ||
      missingPages.length > 0 ||
      missingOrFailedBatches.length > 0 ||
      failedPageNumbers.length > 0 ||
      unreviewedAnchors.length > 0 ||
      hasUnreadableInCriticalSection ||
      !hasFinancialOrTechnicalReviewed
    ) {
      canonicalVerdictOverride = 'INCOMPLETE EXTRACTION';
      const reasons: string[] = [];
      if (missingOrUnresolvedCategories.length > 0) {
        const catMsgs = missingOrUnresolvedCategories.map(cat => {
          const stat = categoryStatuses[cat]?.status;
          if (stat === 'NOT_DETECTED_WITH_INSUFFICIENT_DISCOVERY') {
            return `${cat} criteria absence uncertain due to incomplete discovery`;
          }
          return `${cat} criteria unresolved (${stat})`;
        });
        reasons.push(catMsgs.join(' & '));
      }
      if (!hasFinancialOrTechnicalReviewed && missingOrUnresolvedCategories.length === 0) {
        reasons.push('At least one Financial or Technical criterion is required for a verdict');
      }
      if (unreliableQualificationTables.length > 0) {
        reasons.push(
          `Unreliable qualification table(s): ${unreliableQualificationTables.map(t => `${t.tableIdentifier} (pp.${t.startPage}-${t.endPage})`).join(', ')}`
        );
      }
      if (missingPages.length > 0) {
        reasons.push(
          `Missing page(s): [${missingPages.slice(0, 15).join(', ')}${missingPages.length > 15 ? '...' : ''}]`
        );
      }
      if (missingOrFailedBatches.length > 0) {
        reasons.push(`Pending/failed batch(es): [${missingOrFailedBatches.join(', ')}]`);
      }
      if (unreadablePageNumbers.length > 0) {
        reasons.push(`Unreadable page(s): [${unreadablePageNumbers.join(', ')}]`);
      }
      if (failedPageNumbers.length > 0) {
        reasons.push(`Failed page(s): [${failedPageNumbers.join(', ')}]`);
      }
      if (unreviewedAnchors.length > 0) {
        reasons.push(`Unreviewed qualification section(s): ${unreviewedAnchors.map(a => `${a.anchorName} (p.${a.pageNumber})`).join(', ')}`);
      }
      verdictOverrideReason = `Incomplete extraction: ${reasons.join('; ')}.`;
    } else if (unresolvedConflicts.length > 0) {
      canonicalVerdictOverride = 'CANNOT DETERMINE';
      verdictOverrideReason = `Cannot determine: Unresolved cross-page conflict(s) require human review (${unresolvedConflicts.map(c => `${c.parameterKey} [pp.${c.pages.join(',')}]`).join('; ')}).`;
    } else {
      canonicalVerdictOverride = 'INCOMPLETE EXTRACTION';
      verdictOverrideReason =
        'Incomplete extraction: Unresolved document processing gaps prevent definitive verdict.';
    }
  }

  const qualAnchorsTotal = qualAnchors.length;
  const qualAnchorsReviewed = Math.max(0, qualAnchorsTotal - unreviewedAnchors.length);
  const qualTablesReliable = Math.max(0, qualTablesTotalCount - unreliableQualificationTables.length);
  const mandatoryCategoriesTotal = 2; // Financial + Technical
  const mandatoryCategoriesResolved = (finResolved ? 1 : 0) + (techResolved ? 1 : 0);
  const unresolvedPagesCount =
    missingPages.length + failedPageNumbers.length + unreadablePageNumbers.length;
  const resolvedUnits = qualAnchorsReviewed + qualTablesReliable + mandatoryCategoriesResolved;
  const totalUnits =
    qualAnchorsTotal + qualTablesTotalCount + mandatoryCategoriesTotal + unresolvedPagesCount;
  const rawQualPercent = totalUnits > 0 ? Math.round((resolvedUnits / totalUnits) * 100) : 0;
  const qualificationExtractionMetrics: QualificationExtractionMetrics = {
    resolvedUnits,
    totalUnits,
    percent: qualificationExtractionComplete
      ? Math.min(100, rawQualPercent)
      : Math.min(99, rawQualPercent),
    qualAnchorsReviewed,
    qualAnchorsTotal,
    qualTablesReliable,
    qualTablesTotal: qualTablesTotalCount,
    excludedBidderProformaCount: bidderProformaForms.length,
    unresolvedPagesCount,
  };

  return {
    isComplete: canProduceDefinitiveVerdict,
    documentReadingComplete: isDiscoveryComplete,
    qualificationExtractionComplete,
    qualificationExtractionMetrics,
    canProduceDefinitiveVerdict,
    verdictOverrideReason,
    canonicalVerdictOverride,
    totalPages,
    terminalPagesCount: terminalPages.length,
    unreadablePagesCount: unreadablePageNumbers.length,
    failedPagesCount: failedPageNumbers.length,
    missingPages,
    unreadablePageNumbers,
    failedPageNumbers,
    missingOrFailedBatches,
    isDiscoveryComplete,
    categoryStatuses,
    unreviewedQualificationSections: unreviewedAnchors,
    missingOrUnresolvedCategories,
    unreliableQualificationTables,
    bidderProformaForms,
    unresolvedConflicts,
    detectedCorrigendaContradictions: contradictions,
    auditNotes
  };
}
