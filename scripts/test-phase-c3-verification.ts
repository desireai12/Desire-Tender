/**
 * Phase C Stage C3 Verification Suite (100% Offline, Zero Live Gemini Calls)
 *
 * Tests all 9 required Stage C3 scenarios:
 *  1. Multi-number quote alignment
 *  2. Lakhs / Crores / INR cross-unit normalization & table cell consistency
 *  3. Scanned-page evidence verification (`VISION_ONLY_NEEDS_REVIEW`, never auto-VERIFIED)
 *  4. Corrigendum overriding earlier requirement (`CORRIGENDUM_SUPERSEDED`)
 *  5. Conflicting values in base tender (`CONFLICT_REQUIRES_HUMAN_REVIEW`, never auto-chosen)
 *  6. Alternative qualification scenarios preserved via `alternativeGroupId`
 *  7. Missing Financial or Technical criteria gating (`INCOMPLETE EXTRACTION`)
 *  8. Unreliable qualification tables blocking definitive verdicts
 *  9. Incomplete page/batch coverage reporting exact missing pages & unresolved batches
 */

import * as assert from 'assert';
import {
  verifyCriterionEvidence,
  normalizeCurrencyToRupees,
  extractAllNumericCandidates
} from '../apps/web/src/lib/new-eligibility/evidenceVerifier';
import {
  detectCrossPageConflicts,
  type ConflictClauseInput
} from '../apps/web/src/lib/new-eligibility/crossPageConflictDetector';
import {
  auditExtractionCompleteness,
  type PageAuditItem,
  type SectionAnchorAuditItem,
  type VerifiedClauseSummary
} from '../apps/web/src/lib/new-eligibility/completenessAuditor';
import type { StructuredTablePayload } from '../apps/web/src/lib/new-eligibility/tableReconstructor';
import type { CheckpointCoverageReport } from '../apps/web/src/lib/new-eligibility/extractionCheckpoint';

let passed = 0;

function check(label: string, fn: () => void) {
  fn();
  passed++;
  console.log(`  [PASS] ${label}`);
}

function makeCompletePages(total: number, relevantPages: Record<number, string> = {}): PageAuditItem[] {
  const out: PageAuditItem[] = [];
  for (let p = 1; p <= total; p++) {
    const cat = relevantPages[p] || null;
    out.push({
      pageNumber: p,
      disposition: cat ? 'RELEVANT' : 'REVIEWED_NO_CRITERIA',
      detectedCategory: cat
    });
  }
  return out;
}

function main() {
  console.log('================================================================================');
  console.log('   DESIRE TENDER: PHASE C STAGE C3 EVIDENCE, CONFLICT & COMPLETENESS TESTS');
  console.log('================================================================================');

  check('1. Multi-number quote alignment extracts ALL numbers and matches target without 1st-number bias', () => {
    const pageText =
      'Clause 4.2.1 (Turnover): The bidder must have achieved minimum annual financial turnover of Rs. 4.00 Crores in any 3 of the last 5 financial years with at least 1 year of water supply O&M experience.';

    const allNums = extractAllNumericCandidates(pageText);
    assert.ok(allNums.length >= 4, `Expected >=4 numeric candidates, got ${allNums.length}`);

    const resOk = verifyCriterionEvidence(
      {
        criterionType: 'FINANCIAL',
        clauseNumber: '4.2.1',
        sourcePage: 26,
        verbatimQuote:
          'minimum annual financial turnover of Rs. 4.00 Crores in any 3 of the last 5 financial years',
        summary: 'Scenario 1 Turnover Rs. 4.00 Cr',
        materiality: 'MANDATORY',
        parameterKey: 'annual_turnover',
        extractedNumericValue: 4.0,
        extractedUnit: 'Cr'
      },
      pageText
    );
    assert.strictEqual(resOk.status, 'VERIFIED');
    assert.strictEqual(resOk.isVerified, true);
    assert.strictEqual(resOk.verifiedNumericValue, 4.0);

    // Negative check: claiming 9.50 Cr against the same multi-number quote MUST be REJECTED
    const resBad = verifyCriterionEvidence(
      {
        criterionType: 'FINANCIAL',
        clauseNumber: '4.2.1',
        sourcePage: 26,
        verbatimQuote:
          'minimum annual financial turnover of Rs. 4.00 Crores in any 3 of the last 5 financial years',
        summary: 'Wrong Turnover Rs. 9.50 Cr',
        materiality: 'MANDATORY',
        extractedNumericValue: 9.5,
        extractedUnit: 'Cr'
      },
      pageText
    );
    assert.strictEqual(resBad.status, 'REJECTED');
    assert.strictEqual(resBad.isVerified, false);
  });

  check('2. Lakhs / Crores / INR normalization aligns across quote and table cell', () => {
    assert.strictEqual(normalizeCurrencyToRupees(4.0, 'Cr'), 40_000_000);
    assert.strictEqual(normalizeCurrencyToRupees(400, 'Lakhs'), 40_000_000);
    assert.strictEqual(normalizeCurrencyToRupees(20.23, 'Lakhs'), 2_023_000);
    assert.strictEqual(normalizeCurrencyToRupees(2023000, 'INR'), 2_023_000);

    const emdTable: StructuredTablePayload = {
      tableIdentifier: 'tbl_nit_fees',
      category: 'BID_SUBMISSION',
      startPage: 8,
      endPage: 8,
      isMultiPage: false,
      expectedColumnCount: 2,
      headers: [{ level: 1, headers: [{ title: 'Item' }, { title: 'Amount' }] }],
      rows: [
        { rowIndex: 1, sourcePage: 8, cells: [{ value: 'Earnest Money Deposit (EMD)' }, { value: 'Rs. 20,23,000/-' }] }
      ],
      footnotes: [],
      reconstructionConfidence: 0.96
    };

    const pageText = 'Earnest Money Deposit (EMD): Rs. 20,23,000/- valid for 180 days from bid due date.';
    const resEquiv = verifyCriterionEvidence(
      {
        criterionType: 'OTHERS',
        sourcePage: 8,
        verbatimQuote: 'Earnest Money Deposit (EMD): Rs. 20,23,000/- valid for 180 days',
        summary: 'EMD 20.23 Lakhs',
        materiality: 'MANDATORY',
        extractedNumericValue: 20.23,
        extractedUnit: 'Lakhs',
        tableIdentifier: 'tbl_nit_fees',
        tableCellAddress: 'R1C2'
      },
      pageText,
      emdTable
    );
    assert.strictEqual(resEquiv.status, 'VERIFIED', resEquiv.rejectionReason || resEquiv.reviewReason);
    assert.strictEqual(resEquiv.isVerified, true);

    // Table cell contradiction: quote mentions 400 Lakhs, but associated cell says Rs. 15.00 Cr -> REJECTED
    const conflictTable: StructuredTablePayload = {
      ...emdTable,
      rows: [{ rowIndex: 1, sourcePage: 8, cells: [{ value: 'Turnover' }, { value: 'Rs. 15.00 Cr' }] }]
    };
    const resCellMismatch = verifyCriterionEvidence(
      {
        criterionType: 'FINANCIAL',
        sourcePage: 8,
        verbatimQuote: 'Minimum required turnover Rs. 400 Lakhs',
        summary: 'Turnover 4.00 Cr',
        materiality: 'MANDATORY',
        extractedNumericValue: 4.0,
        extractedUnit: 'Cr',
        tableIdentifier: 'tbl_nit_fees',
        tableCellAddress: 'R1C2'
      },
      'Minimum required turnover Rs. 400 Lakhs',
      conflictTable
    );
    assert.strictEqual(resCellMismatch.status, 'REJECTED');
  });

  check('3. Scanned / image-only page evidence returns VISION_ONLY_NEEDS_REVIEW (never VERIFIED) & still catches math mismatches', () => {
    const resScanned = verifyCriterionEvidence(
      {
        criterionType: 'TECHNICAL',
        sourcePage: 19,
        verbatimQuote: 'Bidder must hold valid Electrical Contractor License from Licensing Board',
        summary: 'Electrical License (Scanned Page)',
        materiality: 'MANDATORY',
        isScannedPage: true
      },
      '' // Empty PDF text layer on scanned page
    );
    assert.strictEqual(resScanned.status, 'VISION_ONLY_NEEDS_REVIEW');
    assert.strictEqual(resScanned.isVerified, false, 'Vision-only evidence must NEVER set isVerified = true');
    assert.ok(resScanned.reviewReason?.includes('scanned/image-only'));

    // Numerical contradiction on scanned page must STILL return REJECTED
    const resScannedWrongNum = verifyCriterionEvidence(
      {
        criterionType: 'FINANCIAL',
        sourcePage: 19,
        verbatimQuote: 'Minimum Solvency Certificate of Rs. 2.50 Crores required',
        summary: 'Solvency Rs. 5.00 Cr',
        materiality: 'MANDATORY',
        extractedNumericValue: 5.0,
        extractedUnit: 'Cr',
        isScannedPage: true
      },
      ''
    );
    assert.strictEqual(resScannedWrongNum.status, 'REJECTED');
    assert.strictEqual(resScannedWrongNum.isVerified, false);
  });

  check('4. Corrigendum overrides earlier requirement (CORRIGENDUM_SUPERSEDED)', () => {
    const clauses: ConflictClauseInput[] = [
      {
        criterionType: 'FINANCIAL',
        parameterKey: 'annual_turnover',
        clauseNumber: 'ITB 4.2.1',
        sourcePage: 14,
        summary: 'Average annual turnover Rs. 69.78 Cr',
        verbatimQuote: 'Average annual turnover shall be Rs. 69.78 Crores',
        extractedNumericValue: 69.78,
        extractedUnit: 'Cr'
      },
      {
        criterionType: 'FINANCIAL',
        parameterKey: 'annual_turnover',
        clauseNumber: 'Corrigendum-1 Clause 4.2.1',
        sourcePage: 55,
        summary: 'Amended average annual turnover Rs. 55.00 Cr',
        verbatimQuote: 'Clause 4.2.1 amended: Minimum turnover reduced to Rs. 55.00 Crores',
        extractedNumericValue: 55.0,
        extractedUnit: 'Cr',
        isAddendum: true,
        corrigendumSequence: 1
      }
    ];
    const report = detectCrossPageConflicts(clauses);
    assert.strictEqual(report.hasUnresolvedConflicts, false);
    assert.strictEqual(report.corrigendumOverrides.length, 1);
    const ov = report.corrigendumOverrides[0];
    assert.strictEqual(ov.status, 'CORRIGENDUM_SUPERSEDED');
    assert.strictEqual(ov.effectiveClause?.sourcePage, 55);
    assert.strictEqual(ov.effectiveClause?.extractedNumericValue, 55.0);
    assert.strictEqual(ov.supersededClauses.length, 1);
    assert.strictEqual(ov.supersededClauses[0].sourcePage, 14);
  });

  check('5. Base-tender conflict raises CONFLICT_REQUIRES_HUMAN_REVIEW without auto-selecting one value', () => {
    const clauses: ConflictClauseInput[] = [
      {
        criterionType: 'OTHERS',
        parameterKey: 'emd_amount',
        clauseNumber: 'NIT 1.4',
        sourcePage: 4,
        summary: 'EMD Rs. 18.00 Lakhs',
        verbatimQuote: 'Earnest Money Deposit: Rs. 18,00,000/-',
        extractedNumericValue: 18.0,
        extractedUnit: 'Lakhs'
      },
      {
        criterionType: 'OTHERS',
        parameterKey: 'emd_amount',
        clauseNumber: 'BDS 12.1',
        sourcePage: 22,
        summary: 'EMD Rs. 20.23 Lakhs',
        verbatimQuote: 'EMD amount payable shall be Rs. 20.23 Lakhs',
        extractedNumericValue: 20.23,
        extractedUnit: 'Lakhs'
      },
      // Cross-unit equivalent restatement across pages MUST NOT trigger a conflict:
      {
        criterionType: 'FINANCIAL',
        parameterKey: 'solvency_amount',
        clauseNumber: 'ITB 4.3',
        sourcePage: 15,
        summary: 'Solvency Rs. 4.00 Cr',
        verbatimQuote: 'Solvency of Rs. 4.00 Cr',
        extractedNumericValue: 4.0,
        extractedUnit: 'Cr'
      },
      {
        criterionType: 'FINANCIAL',
        parameterKey: 'solvency_amount',
        clauseNumber: 'BDS 4.3',
        sourcePage: 28,
        summary: 'Solvency Rs. 400 Lakhs',
        verbatimQuote: 'Bank solvency of Rs. 400 Lakhs',
        extractedNumericValue: 400,
        extractedUnit: 'Lakhs'
      }
    ];
    const report = detectCrossPageConflicts(clauses);
    assert.strictEqual(report.hasUnresolvedConflicts, true);
    assert.strictEqual(report.unresolvedConflicts.length, 1);
    const conflict = report.unresolvedConflicts[0];
    assert.strictEqual(conflict.parameterKey, 'emd_amount');
    assert.strictEqual(conflict.status, 'CONFLICT_REQUIRES_HUMAN_REVIEW');
    assert.strictEqual(conflict.effectiveClause, null, 'Must NEVER auto-select a conflicting base value');
    assert.deepStrictEqual(conflict.pages, [4, 22]);
    console.log(`    (Conflict Example: ${conflict.explanation})`);
  });

  check('6. Alternative qualification scenarios sharing alternativeGroupId are preserved safely', () => {
    const clauses: ConflictClauseInput[] = [
      {
        criterionType: 'FINANCIAL',
        parameterKey: 'annual_turnover',
        clauseNumber: '4.2.1 (Scenario 1)',
        sourcePage: 26,
        summary: 'Turnover Rs. 4.00 Cr with 1 year O&M experience',
        verbatimQuote: 'Minimum turnover Rs. 4.00 Crores with 1 year O&M',
        extractedNumericValue: 4.0,
        extractedUnit: 'Cr',
        alternativeGroupId: 'radhanpur_turnover_s1_s2'
      },
      {
        criterionType: 'FINANCIAL',
        parameterKey: 'annual_turnover',
        clauseNumber: '4.2.1 (Scenario 2)',
        sourcePage: 26,
        summary: 'Turnover Rs. 10.00 Cr without prior O&M experience',
        verbatimQuote: 'Minimum turnover Rs. 10.00 Crores without O&M experience',
        extractedNumericValue: 10.0,
        extractedUnit: 'Cr',
        alternativeGroupId: 'radhanpur_turnover_s1_s2'
      }
    ];
    const report = detectCrossPageConflicts(clauses);
    assert.strictEqual(report.hasUnresolvedConflicts, false);
    assert.strictEqual(report.preservedAlternatives.length, 1);
    assert.strictEqual(report.preservedAlternatives[0].status, 'ALTERNATIVE_SCENARIO_PRESERVED');
  });

  check('7. Missing Financial or Technical criteria blocks verdict unless conclusively ABSENT_FROM_TENDER', () => {
    // 7a: Others-only extracted across 100% pages (both Fin & Tech 0 clauses) -> blocked!
    const pagesAllClear = makeCompletePages(10, { 2: 'OTHERS' });
    const othersOnlyRes = auditExtractionCompleteness(
      10,
      pagesAllClear,
      [{ anchorType: 'ANNEXURE', anchorName: 'Annexure A', pageNumber: 2, isReviewed: true }],
      [{ criterionType: 'OTHERS', sourcePage: 2, summary: 'EMD Rs. 20.23 Lakhs', materiality: 'MANDATORY' }]
    );
    assert.strictEqual(othersOnlyRes.canProduceDefinitiveVerdict, false);
    assert.strictEqual(othersOnlyRes.canonicalVerdictOverride, 'INCOMPLETE EXTRACTION');

    // 7b: Missing Technical with incomplete discovery (only 10/20 pages) -> blocked!
    const partialPages = makeCompletePages(10, { 5: 'FINANCIAL' });
    const partialAudit = auditExtractionCompleteness(
      20,
      partialPages,
      [{ anchorType: 'FINANCIAL_FORMAT', anchorName: 'Turnover', pageNumber: 5, isReviewed: true }],
      [{ criterionType: 'FINANCIAL', sourcePage: 5, summary: 'Turnover Rs. 4.00 Cr', materiality: 'MANDATORY' }]
    );
    assert.strictEqual(partialAudit.canProduceDefinitiveVerdict, false);
    assert.strictEqual(partialAudit.canonicalVerdictOverride, 'INCOMPLETE EXTRACTION');
    assert.strictEqual(partialAudit.missingPages.length, 10);
  });

  check('8. UNRELIABLE qualification tables block definitive verdict with INCOMPLETE EXTRACTION', () => {
    const pages = makeCompletePages(10, { 4: 'FINANCIAL', 6: 'TECHNICAL' });
    const anchors: SectionAnchorAuditItem[] = [
      { anchorType: 'FINANCIAL_FORMAT', anchorName: 'Turnover Table', pageNumber: 4, isReviewed: true },
      { anchorType: 'TECHNICAL_SPECS', anchorName: 'Experience', pageNumber: 6, isReviewed: true }
    ];
    const clauses: VerifiedClauseSummary[] = [
      { criterionType: 'FINANCIAL', sourcePage: 4, summary: 'Turnover Rs. 4.00 Cr', materiality: 'MANDATORY' },
      { criterionType: 'TECHNICAL', sourcePage: 6, summary: '1 Year O&M', materiality: 'MANDATORY' }
    ];
    const unreliableTable: StructuredTablePayload = {
      tableIdentifier: 'tbl_escalation_broken',
      title: 'Turnover Escalation Schedule',
      category: 'FINANCIAL',
      startPage: 4,
      endPage: 4,
      isMultiPage: false,
      expectedColumnCount: 3,
      headers: [{ level: 1, headers: [{ title: 'FY' }, { title: 'Factor' }, { title: 'Threshold' }] }],
      rows: [
        { rowIndex: 1, cells: [{ value: 'FY 21-22' }, { value: '1.61' }] }, // ragged -> shifted!
        { rowIndex: 2, cells: [{ value: 'FY 22-23' }, { value: '[?]', uncertaintyFlag: 'UNCLEAR_SCAN' }] } // ragged & blurry -> UNRELIABLE!
      ],
      footnotes: [],
      reconstructionConfidence: 0.55
    };

    const auditRes = auditExtractionCompleteness(10, pages, anchors, clauses, {
      tables: [unreliableTable]
    });
    assert.strictEqual(auditRes.canProduceDefinitiveVerdict, false);
    assert.strictEqual(auditRes.canonicalVerdictOverride, 'INCOMPLETE EXTRACTION');
    assert.strictEqual(auditRes.unreliableQualificationTables.length, 1);
    assert.strictEqual(auditRes.unreliableQualificationTables[0].tableIdentifier, 'tbl_escalation_broken');
    assert.ok(auditRes.verdictOverrideReason?.includes('tbl_escalation_broken'));
  });

  check('9. Incomplete page/batch coverage & unresolved conflict report exact gaps & block verdict', () => {
    const pages = makeCompletePages(8, { 2: 'FINANCIAL', 3: 'TECHNICAL' });
    pages.push({ pageNumber: 9, disposition: 'UNREADABLE', detectedCategory: 'TECHNICAL' });
    // Page 10 intentionally absent (missing)

    const mockCoverage: CheckpointCoverageReport = {
      isComplete: false,
      verdictStatus: 'INCOMPLETE_EXTRACTION',
      totalPages: 10,
      terminalPagesCount: 9,
      unprocessedPages: [10],
      failedOrUnreadablePages: [9],
      totalBatches: 3,
      completedBatches: 2,
      pendingBatches: [2],
      failedBatches: [],
      reason: 'INCOMPLETE EXTRACTION: 1 unprocessed page(s), 1 failed/unreadable page(s)'
    };

    const conflictReport = detectCrossPageConflicts([
      {
        criterionType: 'FINANCIAL',
        parameterKey: 'bid_capacity_n',
        clauseNumber: '4.4',
        sourcePage: 2,
        summary: 'N = 1 year',
        verbatimQuote: 'Multiplier N = 1',
        extractedNumericValue: 1,
        extractedUnit: 'Years'
      },
      {
        criterionType: 'FINANCIAL',
        parameterKey: 'bid_capacity_n',
        clauseNumber: '5.1',
        sourcePage: 5,
        summary: 'N = 2 years',
        verbatimQuote: 'Multiplier N = 2',
        extractedNumericValue: 2,
        extractedUnit: 'Years'
      }
    ]);

    const res = auditExtractionCompleteness(
      10,
      pages,
      [
        { anchorType: 'FINANCIAL_FORMAT', anchorName: 'Fin', pageNumber: 2, isReviewed: true },
        { anchorType: 'TECHNICAL_SPECS', anchorName: 'Tech', pageNumber: 3, isReviewed: true }
      ],
      [
        { criterionType: 'FINANCIAL', sourcePage: 2, summary: 'Turnover Rs 4 Cr', materiality: 'MANDATORY' },
        { criterionType: 'TECHNICAL', sourcePage: 3, summary: 'Similar work', materiality: 'MANDATORY' }
      ],
      { checkpointCoverage: mockCoverage, conflictReport }
    );

    assert.strictEqual(res.canProduceDefinitiveVerdict, false);
    assert.strictEqual(res.canonicalVerdictOverride, 'INCOMPLETE EXTRACTION');
    assert.deepStrictEqual(res.missingPages, [10]);
    assert.deepStrictEqual(res.unreadablePageNumbers, [9]);
    assert.deepStrictEqual(res.missingOrFailedBatches, [2]);
    assert.strictEqual(res.unresolvedConflicts.length, 1);

    // Pure conflict on an otherwise 100%-covered complete document yields CANNOT DETERMINE
    const completePages = makeCompletePages(5, { 2: 'FINANCIAL', 3: 'TECHNICAL' });
    const pureConflictRes = auditExtractionCompleteness(
      5,
      completePages,
      [
        { anchorType: 'FINANCIAL_FORMAT', anchorName: 'Fin', pageNumber: 2, isReviewed: true },
        { anchorType: 'TECHNICAL_SPECS', anchorName: 'Tech', pageNumber: 3, isReviewed: true }
      ],
      [
        { criterionType: 'FINANCIAL', sourcePage: 2, summary: 'Turnover Rs 4 Cr', materiality: 'MANDATORY' },
        { criterionType: 'TECHNICAL', sourcePage: 3, summary: 'Similar work', materiality: 'MANDATORY' }
      ],
      { conflictReport }
    );
    assert.strictEqual(pureConflictRes.canProduceDefinitiveVerdict, false);
    assert.strictEqual(pureConflictRes.canonicalVerdictOverride, 'CANNOT DETERMINE');
    console.log(`    (Completeness Summary: unresolved=${res.unresolvedConflicts.length}, missingPages=[${res.missingPages}], unreadable=[${res.unreadablePageNumbers}], batches=[${res.missingOrFailedBatches}])`);
  });

  console.log(`\n[SUCCESS] Phase C Stage C3 verification: ${passed}/${passed} checks PASSED!`);
}

main();

