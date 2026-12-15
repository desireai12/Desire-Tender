/**
 * Phase D4.4.53 — Extraction Completeness & Bidder Proforma Classification Suite
 *
 * Verifies:
 *  1. All five D4.4.50 blank bidder proforma forms (FORM-2, FORM-5, FORM-6, FORM-16, FORM-20)
 *     classify as `BIDDER_PROFORMA_FORM` and do NOT independently trigger `INCOMPLETE EXTRACTION`.
 *  2. Blank bidder forms are NEVER counted as extracted qualification criteria.
 *  3. Populated forms containing actual eligibility thresholds remain `QUALIFICATION_TABLE`
 *     and still trigger `INCOMPLETE EXTRACTION` if unreliable.
 *  4. Forms with `UNCLEAR_SCAN` or `PARTIAL_CUTOFF` degradation remain `QUALIFICATION_TABLE`
 *     and still block definitive verdicts.
 *  5. Genuine unreliable qualification tables still block definitive verdicts.
 *  6. Strict page coverage safeguards remain intact: missing, unreadable, failed, and
 *     deferred/pending batches still force `INCOMPLETE EXTRACTION` even in mixed cases
 *     alongside valid blank bidder forms.
 */

import assert from 'node:assert/strict';
import {
  auditExtractionCompleteness,
  classifyExtractedTableRole,
  type PageAuditItem,
  type SectionAnchorAuditItem,
  type VerifiedClauseSummary,
} from '../apps/web/src/lib/new-eligibility/completenessAuditor';
import type { StructuredTablePayload } from '../apps/web/src/lib/new-eligibility/tableReconstructor';

let passed = 0;
let failed = 0;

function runTest(name: string, fn: () => void) {
  try {
    fn();
    passed++;
    console.log(`  [PASS] ${name}`);
  } catch (err: any) {
    failed++;
    console.error(`  [FAIL] ${name}`);
    console.error(`         ${err?.message || err}`);
  }
}

function makeCell(value: string, extra?: Partial<StructuredTablePayload['rows'][number]['cells'][number]>) {
  return {
    value,
    colSpan: 1,
    rowSpan: 1,
    isEmptyStructural: value === '',
    uncertaintyFlag: 'NONE' as const,
    footnoteRefs: [],
    sourcePage: 75,
    ...extra,
  };
}

function buildFiveBlankBidderProformaForms(): StructuredTablePayload[] {
  return [
    // 1. FORM-2 Key Personnel (p. 75) — column-count mismatch on blank template rows
    {
      tableIdentifier: 'FORM_2_KEY_PERSONNEL',
      title: 'Key Technical, Administrative Personnel',
      category: 'TECHNICAL',
      startPage: 75,
      endPage: 75,
      expectedColumnCount: 4,
      headers: ['Sr. No.', 'Key Personnel', 'Nos.', 'Professional Experience Qualification'],
      rows: [
        { rowIndex: 1, sourcePage: 75, isHeaderRow: false, isSubtotalOrTotalRow: false, cells: [makeCell('1.'), makeCell('Project Manager'), makeCell('')] },
        { rowIndex: 2, sourcePage: 75, isHeaderRow: false, isSubtotalOrTotalRow: false, cells: [makeCell('2.'), makeCell('Civil Engineer'), makeCell('')] },
        { rowIndex: 3, sourcePage: 75, isHeaderRow: false, isSubtotalOrTotalRow: false, cells: [makeCell('3.'), makeCell('Civil Supervisor'), makeCell('')] },
        { rowIndex: 4, sourcePage: 75, isHeaderRow: false, isSubtotalOrTotalRow: false, cells: [makeCell('4.'), makeCell('Technical Assistant'), makeCell('')] },
      ],
      footnotes: [],
      isMultiPage: false,
      reconstructionConfidence: 0.7,
    },
    // 2. FORM-5 Turnover (p. 78) — FY labels with blank bidder cells
    {
      tableIdentifier: 'FORM_5_TURNOVER',
      title: 'Turnover',
      category: 'FINANCIAL',
      startPage: 78,
      endPage: 78,
      expectedColumnCount: 3,
      headers: ['Sr. No.', 'Year', 'Turnover (Rs in Crores)'],
      rows: [
        { rowIndex: 1, sourcePage: 78, isHeaderRow: false, isSubtotalOrTotalRow: false, cells: [makeCell('(I)'), makeCell('2021-2022')] },
        { rowIndex: 2, sourcePage: 78, isHeaderRow: false, isSubtotalOrTotalRow: false, cells: [makeCell('(II)'), makeCell('2022-2023')] },
        { rowIndex: 3, sourcePage: 78, isHeaderRow: false, isSubtotalOrTotalRow: false, cells: [makeCell('(III)'), makeCell('2023-2024')] },
        { rowIndex: 4, sourcePage: 78, isHeaderRow: false, isSubtotalOrTotalRow: false, cells: [makeCell('(IV)'), makeCell('2024-2025')] },
        { rowIndex: 5, sourcePage: 78, isHeaderRow: false, isSubtotalOrTotalRow: false, cells: [makeCell('(V)'), makeCell('2025-2026')] },
      ],
      footnotes: [],
      isMultiPage: false,
      reconstructionConfidence: 0.7,
    },
    // 3. FORM-6 Completed Works (p. 80) — 0 data rows (header only)
    {
      tableIdentifier: 'FORM-6_COMPLETED_WORKS',
      title: 'List of works already completed by the bidder during last 05 financial years',
      category: 'TECHNICAL',
      startPage: 80,
      endPage: 80,
      expectedColumnCount: 10,
      headers: ['Sr. No.', 'Name of work', 'Place', 'Tendered amount', 'Cost on completion', 'Date of starting', 'Original time', 'Extended time', 'Actual date', 'Remarks'],
      rows: [
        { rowIndex: 1, sourcePage: 80, isHeaderRow: true, isSubtotalOrTotalRow: false, cells: [makeCell('1.'), makeCell('2.'), makeCell('2a.'), makeCell('3.'), makeCell('4.'), makeCell('5a.'), makeCell('5b.'), makeCell('5c.'), makeCell('6.'), makeCell('7.')] },
      ],
      footnotes: [],
      isMultiPage: false,
      reconstructionConfidence: 0.85,
    },
    // 4. FORM-16 Physical Qualification (p. 93) — blank bidder fillable template
    {
      tableIdentifier: 'FORM-16_Physical_Qualification',
      title: 'DETAILS OF EXPERIENCE FOR PHYSICAL QUALIFICATION CRITERIA',
      category: 'TECHNICAL',
      startPage: 93,
      endPage: 93,
      expectedColumnCount: 7,
      headers: ['Sr.No', 'Name of work', 'Cost of work', 'Status', 'Particulars of item', 'Unit', 'Executed Quantity'],
      rows: [
        { rowIndex: 1, sourcePage: 93, isHeaderRow: false, isSubtotalOrTotalRow: false, cells: [makeCell('1'), makeCell('Metallic Pipe'), makeCell(''), makeCell('')] },
        { rowIndex: 2, sourcePage: 93, isHeaderRow: false, isSubtotalOrTotalRow: false, cells: [makeCell('2'), makeCell('Non Metallic Pipe'), makeCell(''), makeCell('')] },
        { rowIndex: 3, sourcePage: 93, isHeaderRow: false, isSubtotalOrTotalRow: false, cells: [makeCell('3'), makeCell('Pumping Machinery'), makeCell(''), makeCell('')] },
      ],
      footnotes: [],
      isMultiPage: false,
      reconstructionConfidence: 0.7,
    },
    // 5. FORM-20 Work-Wise Details (p. 98) — blank bidder fillable form
    {
      tableIdentifier: 'work_wise_details_table',
      title: 'WORK WISE DETAILS OF WORK COMPLETED/ IN PROGRESS BY THE CONTRACTOR',
      category: 'TECHNICAL',
      startPage: 98,
      endPage: 98,
      expectedColumnCount: 3,
      headers: ['Sr. No.', 'Particular', 'Unit / Qty'],
      rows: [
        { rowIndex: 1, sourcePage: 98, isHeaderRow: false, isSubtotalOrTotalRow: false, cells: [makeCell('1.'), makeCell('Name of Contractor')] },
        { rowIndex: 2, sourcePage: 98, isHeaderRow: false, isSubtotalOrTotalRow: false, cells: [makeCell('2.'), makeCell('Name of Work')] },
        { rowIndex: 3, sourcePage: 98, isHeaderRow: false, isSubtotalOrTotalRow: false, cells: [makeCell('3.'), makeCell('Estimated Cost Of Work Put To Tender')] },
      ],
      footnotes: [],
      isMultiPage: false,
      reconstructionConfidence: 0.7,
    },
  ];
}

function buildCompletePages(total: number): PageAuditItem[] {
  return Array.from({ length: total }, (_, idx) => ({
    pageNumber: idx + 1,
    disposition: 'EXTRACTED_WITH_CRITERIA',
    hasQualificationCriteria: idx + 1 === 58 || idx + 1 === 61,
    hasTables: [75, 78, 80, 93, 98].includes(idx + 1),
  }));
}

function buildBaseClauses(): VerifiedClauseSummary[] {
  return [
    {
      criterionType: 'FINANCIAL',
      clauseNumber: '4.1.1',
      sourcePage: 58,
      summary: 'Minimum annual financial turnover Rs. 267.45 Cr',
      materiality: 'MANDATORY',
      parameterKey: 'annual_turnover',
    },
    {
      criterionType: 'TECHNICAL',
      clauseNumber: '4.2.1.A',
      sourcePage: 61,
      summary: 'Metallic pipeline >= 600mm, 34.85 km',
      materiality: 'MANDATORY',
      parameterKey: 'physical_metallic_pipeline',
    },
    {
      criterionType: 'OTHERS',
      clauseNumber: '1.1(xiii)',
      sourcePage: 20,
      summary: 'Bidder must not be blacklisted or debarred',
      materiality: 'MANDATORY',
      parameterKey: 'blacklisting',
    },
  ];
}

function main() {
  console.log('\n=== Phase D4.4.53 — Completeness & Bidder Proforma Classification Suite ===\n');

  const fiveForms = buildFiveBlankBidderProformaForms();
  const basePages = buildCompletePages(111);
  const baseClauses = buildBaseClauses();
  const baseAnchors: SectionAnchorAuditItem[] = [
    { anchorType: 'QUALIFICATION_CRITERIA', anchorName: 'Financial Eligibility', pageNumber: 58, isReviewed: true, category: 'FINANCIAL' },
    { anchorType: 'QUALIFICATION_CRITERIA', anchorName: 'Physical Criteria', pageNumber: 61, isReviewed: true, category: 'TECHNICAL' },
  ];

  runTest('1. All five D4.4.50 blank bidder forms classify as BIDDER_PROFORMA_FORM and do NOT trigger INCOMPLETE EXTRACTION', () => {
    for (const form of fiveForms) {
      const cls = classifyExtractedTableRole(form);
      assert.equal(cls.role, 'BIDDER_PROFORMA_FORM', `${form.tableIdentifier} must classify as BIDDER_PROFORMA_FORM`);
    }

    const report = auditExtractionCompleteness(111, basePages, baseAnchors, baseClauses, {
      tables: fiveForms,
    });
    assert.equal(report.unreliableQualificationTables.length, 0, 'Zero unreliable qualification tables');
    assert.equal(report.bidderProformaForms?.length, 5, 'All 5 recorded in bidderProformaForms');
    assert.equal(report.canProduceDefinitiveVerdict, true, 'Complete extraction passes definitive verdict gate');
    assert.equal(report.canonicalVerdictOverride, undefined);
  });

  runTest('2. Blank bidder forms NEVER count as extracted qualification criteria', () => {
    const reportNoClauses = auditExtractionCompleteness(111, basePages, baseAnchors, [], {
      tables: fiveForms,
    });
    assert.equal(reportNoClauses.canProduceDefinitiveVerdict, false, 'Cannot produce verdict with 0 criteria');
    assert.equal(reportNoClauses.canonicalVerdictOverride, 'INCOMPLETE EXTRACTION');
    assert.equal(reportNoClauses.categoryStatuses.FINANCIAL.clauseCount, 0);
    assert.equal(reportNoClauses.categoryStatuses.TECHNICAL.clauseCount, 0);
  });

  runTest('3. Populated form containing actual eligibility thresholds remains QUALIFICATION_TABLE and blocks verdict if unreliable', () => {
    const populatedForm: StructuredTablePayload = {
      tableIdentifier: 'FORM-16_Physical_Qualification',
      title: 'DETAILS OF EXPERIENCE FOR PHYSICAL QUALIFICATION CRITERIA',
      category: 'TECHNICAL',
      startPage: 61,
      endPage: 61,
      expectedColumnCount: 4,
      headers: ['Sr.No', 'Item', 'Required Qty', 'Min Diameter'],
      rows: [
        { rowIndex: 1, sourcePage: 61, isHeaderRow: false, isSubtotalOrTotalRow: false, cells: [makeCell('1'), makeCell('Metallic Pipe'), makeCell('34.85 km')] },
        { rowIndex: 2, sourcePage: 61, isHeaderRow: false, isSubtotalOrTotalRow: false, cells: [makeCell('2'), makeCell('Non Metallic Pipe'), makeCell('20.70 km')] },
      ],
      footnotes: [],
      isMultiPage: false,
      reconstructionConfidence: 0.7,
    };

    const cls = classifyExtractedTableRole(populatedForm);
    assert.equal(cls.role, 'QUALIFICATION_TABLE', 'Populated form with numeric thresholds must NOT be excluded');

    const report = auditExtractionCompleteness(111, basePages, baseAnchors, baseClauses, {
      tables: [populatedForm],
    });
    assert.equal(report.unreliableQualificationTables.length, 1);
    assert.equal(report.canProduceDefinitiveVerdict, false);
    assert.equal(report.canonicalVerdictOverride, 'INCOMPLETE EXTRACTION');
  });

  runTest('4. Blank-looking form with UNCLEAR_SCAN or PARTIAL_CUTOFF remains QUALIFICATION_TABLE and blocks verdict', () => {
    const degradedForm: StructuredTablePayload = {
      ...fiveForms[0],
      rows: [
        {
          rowIndex: 1,
          sourcePage: 75,
          isHeaderRow: false,
          isSubtotalOrTotalRow: false,
          cells: [makeCell('1.'), makeCell('Project Manager', { uncertaintyFlag: 'UNCLEAR_SCAN' }), makeCell('')],
        },
      ],
    };

    const cls = classifyExtractedTableRole(degradedForm);
    assert.equal(cls.role, 'QUALIFICATION_TABLE', 'Scan-degraded form must remain audited');

    const report = auditExtractionCompleteness(111, basePages, baseAnchors, baseClauses, {
      tables: [degradedForm],
    });
    assert.equal(report.unreliableQualificationTables.length, 1);
    assert.equal(report.canProduceDefinitiveVerdict, false);
  });

  runTest('5. Genuine unreliable qualification table (non-proforma) still forces INCOMPLETE EXTRACTION', () => {
    const brokenQualTable: StructuredTablePayload = {
      tableIdentifier: 'QUAL_TABLE_4_1_FINANCIAL',
      title: 'Section 4.1 Financial Eligibility Criteria',
      category: 'FINANCIAL',
      startPage: 58,
      endPage: 58,
      expectedColumnCount: 3,
      headers: ['Clause', 'Parameter', 'Threshold'],
      rows: [
        { rowIndex: 1, sourcePage: 58, isHeaderRow: false, isSubtotalOrTotalRow: false, cells: [makeCell('4.1.1'), makeCell('Turnover')] },
      ],
      footnotes: [],
      isMultiPage: false,
      reconstructionConfidence: 0.6,
    };

    const report = auditExtractionCompleteness(111, basePages, baseAnchors, baseClauses, {
      tables: [...fiveForms, brokenQualTable],
    });
    assert.equal(report.bidderProformaForms?.length, 5);
    assert.equal(report.unreliableQualificationTables.length, 1);
    assert.equal(report.canProduceDefinitiveVerdict, false);
    assert.equal(report.canonicalVerdictOverride, 'INCOMPLETE EXTRACTION');
  });

  runTest('6. Mixed case: missing, unreadable, failed, or deferred pages STILL force INCOMPLETE EXTRACTION alongside blank forms', () => {
    // 6a. Missing page 111
    const pagesMissing = buildCompletePages(110);
    const repMissing = auditExtractionCompleteness(111, pagesMissing, baseAnchors, baseClauses, {
      tables: fiveForms,
    });
    assert.equal(repMissing.canProduceDefinitiveVerdict, false);
    assert.ok(repMissing.missingPages.includes(111));

    // 6b. Unreadable page 59 near qualification anchor
    const pagesUnreadable = buildCompletePages(111);
    pagesUnreadable[58] = { pageNumber: 59, disposition: 'UNREADABLE', hasQualificationCriteria: true };
    const repUnreadable = auditExtractionCompleteness(111, pagesUnreadable, baseAnchors, baseClauses, {
      tables: fiveForms,
    });
    assert.equal(repUnreadable.canProduceDefinitiveVerdict, false);
    assert.ok(repUnreadable.unreadablePageNumbers.includes(59));

    // 6c. Failed page 62
    const pagesFailed = buildCompletePages(111);
    pagesFailed[61] = { pageNumber: 62, disposition: 'FAILED', hasQualificationCriteria: true };
    const repFailed = auditExtractionCompleteness(111, pagesFailed, baseAnchors, baseClauses, {
      tables: fiveForms,
    });
    assert.equal(repFailed.canProduceDefinitiveVerdict, false);
    assert.ok(repFailed.failedPageNumbers.includes(62));

    // 6d. Pending/deferred batch in checkpointCoverage
    const repDeferred = auditExtractionCompleteness(111, basePages, baseAnchors, baseClauses, {
      tables: fiveForms,
      checkpointCoverage: {
        isComplete: false,
        totalPages: 111,
        completedPages: Array.from({ length: 108 }, (_, i) => i + 1),
        unprocessedPages: [109, 110, 111],
        failedOrUnreadablePages: [],
        pendingBatches: [36],
        failedBatches: [],
        deferredFailedBatches: [],
        completedBatches: 36,
        totalBatches: 37,
        coveragePercent: 97,
        reason: 'Batch 36 deferred/pending',
      } as any,
    });
    assert.equal(repDeferred.canProduceDefinitiveVerdict, false);
    assert.equal(repDeferred.canonicalVerdictOverride, 'INCOMPLETE EXTRACTION');
    assert.ok(repDeferred.missingOrFailedBatches.includes(36));
  });

  console.log(`\nSummary: ${passed}/${passed + failed} passed, ${failed} failed.\n`);
  if (failed > 0) process.exit(1);
}

main();
