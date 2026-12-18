/**
 * Phase D4.4.66 Regression Test Suite — Conflict Classification & Overview Display Corrections
 *
 * Verifies:
 *  1. Page 54 completion period (CRIT_75, 18 months incl. 3-month trial run) is mapped to `contract_completion_period`, not DLP.
 *  2. Pages 26 and 32 (CRIT_24, CRIT_25, 36 months) remain `defect_liability_period` with zero false conflict.
 *  3. Genuine DLP contradictions (36 months vs 24 months) are still detected (`CONFLICT_REQUIRES_HUMAN_REVIEW`).
 *  4. Genuine completion-period contradictions (18 months vs 24 months) are still detected.
 *  5. Clause 3.4 (p.56) and Form-13 (p.90) are recognized as complementary `key_personnel` requirements, not conflicting.
 *  6. Genuine contradictory key-personnel experience requirements (Project Manager 5 yrs vs 10 yrs) are still detected.
 *  7. Genuine contradictory key-personnel headcounts (Civil Engineers 2 Nos. vs 5 Nos.) are still detected.
 *  8. Authoritative document page coverage displays `111/111 pages (pp. 1–111)` even when last criterion is on p. 110.
 *  9. Missing / unreadable / pending pages are never falsely counted as full coverage.
 * 10. Estimated Tender Value displays `₹5,34,89,36,627.00 (₹534.89 Cr)` instead of descriptive label `"Estimated cost of the project"`.
 * 11. Minimum Required Bid Capacity remains separately identified and never invents missing B.
 * 12. Full Excel view model & workbook export reflect corrected coverage and tender value cleanly.
 */

import assert from 'node:assert/strict';
import {
  detectCrossPageConflicts,
  refineMisclassifiedParameterKey,
  type ConflictClauseInput,
} from '../apps/web/src/lib/new-eligibility/crossPageConflictDetector';
import {
  deriveVisionPerspectiveData,
  resolveJvSelection,
} from '../apps/web/src/lib/new-eligibility/eligibilityUiAdapter';
import { buildEligibilityExcelViewModel } from '../apps/web/src/lib/new-eligibility/eligibilityExcelModel';

let passed = 0;
let failed = 0;

function runTest(name: string, fn: () => void) {
  try {
    fn();
    console.log(`  [PASS] ${name}`);
    passed++;
  } catch (err) {
    console.error(`  [FAIL] ${name}`);
    console.error(err);
    failed++;
  }
}

function main() {
  console.log('\n=== Phase D4.4.66 — Conflict Classification & Overview Display Tests ===\n');

  runTest('1-2. CRIT_75 (p.54, 18m completion) maps to contract_completion_period; CRIT_24/25 (pp.26,32) stay defect_liability_period with zero conflict', () => {
    const crit24: ConflictClauseInput = {
      id: 'CRIT_24',
      criterionType: 'OTHERS',
      parameterKey: 'defect_liability_period',
      clauseNumber: '1.2.23(a)',
      sourcePage: 26,
      summary: 'Defect Liability Period for the work is 36 months including three monsoons.',
      verbatimQuote: 'The Defects Liability Period shall be 36 Months from the certified date of work completion which should include three monsoons.',
      extractedNumericValue: 36,
      extractedUnit: 'Months',
    };
    const crit25: ConflictClauseInput = {
      id: 'CRIT_25',
      criterionType: 'OTHERS',
      parameterKey: 'defect_liability_period',
      clauseNumber: '4.1(b)',
      sourcePage: 32,
      summary: 'Defect Liability Period is 36 months from the certified date of completion.',
      verbatimQuote: 'The defects liability period shall commence from the date of successful commissioning of work and will be 36 months from the certified date of completion of work as per clause 1.2.23 above.',
      extractedNumericValue: 36,
      extractedUnit: 'Months',
    };
    const crit75: ConflictClauseInput = {
      id: 'CRIT_75',
      criterionType: 'OTHERS',
      parameterKey: 'defect_liability_period', // Misclassified by LLM in job_c85ec2b713ef
      clauseNumber: '1.6',
      sourcePage: 54,
      summary: 'Project completion timeline including trial run.',
      verbatimQuote: "The time for completion of the work is 18 Months (including 3 month Trial Run) from the date of 'Letter of Intent'.",
      extractedNumericValue: 18,
      extractedUnit: 'Months',
    };
    const crit62: ConflictClauseInput = {
      id: 'CRIT_62',
      criterionType: 'OTHERS',
      parameterKey: 'contract_completion_period',
      clauseNumber: '4.2',
      sourcePage: 31,
      summary: 'The total time for completion of works is 18 months including 3-month trial run.',
      verbatimQuote: 'The total time for completion of works is 18 months, which includes a 3-month trial run and monsoon periods.',
      extractedNumericValue: 18,
      extractedUnit: 'Months',
    };

    assert.equal(refineMisclassifiedParameterKey(crit24), 'defect_liability_period');
    assert.equal(refineMisclassifiedParameterKey(crit25), 'defect_liability_period');
    assert.equal(refineMisclassifiedParameterKey(crit75), 'contract_completion_period');
    assert.equal(refineMisclassifiedParameterKey(crit62), 'contract_completion_period');

    const report = detectCrossPageConflicts([crit24, crit25, crit75, crit62]);
    assert.equal(report.hasUnresolvedConflicts, false);
    assert.equal(report.unresolvedConflicts.length, 0);
  });

  runTest('3. Genuine DLP contradictions (36 months vs 24 months) are still detected', () => {
    const dlp36: ConflictClauseInput = {
      id: 'DLP_1',
      criterionType: 'OTHERS',
      parameterKey: 'defect_liability_period',
      clauseNumber: '1.2.23(a)',
      sourcePage: 26,
      summary: 'Defect Liability Period is 36 months.',
      verbatimQuote: 'The Defects Liability Period shall be 36 Months.',
      extractedNumericValue: 36,
      extractedUnit: 'Months',
    };
    const dlp24: ConflictClauseInput = {
      id: 'DLP_2',
      criterionType: 'OTHERS',
      parameterKey: 'defect_liability_period',
      clauseNumber: '9.2',
      sourcePage: 64,
      summary: 'Defect Liability Period is 24 months.',
      verbatimQuote: 'The Defects Liability Period shall be 24 Months from completion.',
      extractedNumericValue: 24,
      extractedUnit: 'Months',
    };

    const report = detectCrossPageConflicts([dlp36, dlp24]);
    assert.equal(report.hasUnresolvedConflicts, true);
    assert.equal(report.unresolvedConflicts[0].parameterKey, 'defect_liability_period');
    assert.equal(report.unresolvedConflicts[0].status, 'CONFLICT_REQUIRES_HUMAN_REVIEW');
    assert.equal(report.unresolvedConflicts[0].effectiveClause, null);
  });

  runTest('4. Genuine completion-period contradictions (18 months vs 24 months) are still detected', () => {
    const comp18: ConflictClauseInput = {
      id: 'COMP_1',
      criterionType: 'OTHERS',
      parameterKey: 'contract_completion_period',
      clauseNumber: '1.6',
      sourcePage: 54,
      summary: 'Time for completion of the work is 18 months.',
      verbatimQuote: 'The time for completion of the work is 18 Months including 3 month Trial Run.',
      extractedNumericValue: 18,
      extractedUnit: 'Months',
    };
    const comp24: ConflictClauseInput = {
      id: 'COMP_2',
      criterionType: 'OTHERS',
      parameterKey: 'contract_completion_period',
      clauseNumber: '4.2',
      sourcePage: 31,
      summary: 'Time for completion of the work is 24 months.',
      verbatimQuote: 'The time for completion of works shall be 24 Months.',
      extractedNumericValue: 24,
      extractedUnit: 'Months',
    };

    const report = detectCrossPageConflicts([comp18, comp24]);
    assert.equal(report.hasUnresolvedConflicts, true);
    assert.equal(report.unresolvedConflicts[0].parameterKey, 'contract_completion_period');
    assert.equal(report.unresolvedConflicts[0].status, 'CONFLICT_REQUIRES_HUMAN_REVIEW');
  });

  runTest('5. Clause 3.4 (p.56) and Form-13 (p.90) are complementary key_personnel clauses, not conflicting', () => {
    const crit31: ConflictClauseInput = {
      id: 'CRIT_31',
      criterionType: 'TECHNICAL',
      parameterKey: 'key_personnel',
      clauseNumber: '3.4',
      sourcePage: 56,
      summary: 'Requirement for Project Manager (5 years experience) and specific key personnel counts.',
      verbatimQuote:
        'The Bidders/Bidder must have a Project Manager with not less than 5 (Five) years experience in managing construction in the field of Civil Engineering works, similar works, as mentioned in Clause 3.1 along with minimum number of engineering, technical and other key personnel with adequate experience in civil engineering work as under: (1) Civil/Electromechanical Engineers (Degree holders) : 2 Nos. (2) Supervisors (Diploma holders) : 3 Nos. (3) Technical Assistants (Diploma / ITI) : 4 Nos.',
      extractedNumericValue: null,
      extractedUnit: null,
    };
    const crit47: ConflictClauseInput = {
      id: 'CRIT_47',
      criterionType: 'TECHNICAL',
      parameterKey: 'key_personnel',
      clauseNumber: 'TECH-22',
      sourcePage: 90,
      summary:
        'Requirement to provide at least two qualified candidates for each essential position (Project Manager, Civil & Structural Engineer, Mechanical Engineer, Procurement Engineer).',
      verbatimQuote:
        'For specific positions essential to contract implementation, applicants should provide the names of at least two candidates qualified to meet the specified requirements stated for each position.',
      extractedNumericValue: null,
      extractedUnit: null,
    };

    const report = detectCrossPageConflicts([crit31, crit47]);
    assert.equal(report.hasUnresolvedConflicts, false);
    assert.equal(report.unresolvedConflicts.length, 0);
  });

  runTest('6. Genuine contradictory key-personnel experience requirements (Project Manager 5 yrs vs 10 yrs) are still detected', () => {
    const pm5: ConflictClauseInput = {
      id: 'PM_5',
      criterionType: 'TECHNICAL',
      parameterKey: 'key_personnel',
      clauseNumber: '3.4',
      sourcePage: 56,
      summary: 'Project Manager must have minimum 5 years experience.',
      verbatimQuote: 'The Bidder must have a Project Manager with not less than 5 (Five) years experience.',
    };
    const pm10: ConflictClauseInput = {
      id: 'PM_10',
      criterionType: 'TECHNICAL',
      parameterKey: 'key_personnel',
      clauseNumber: '6.2',
      sourcePage: 75,
      summary: 'Project Manager must have minimum 10 years experience.',
      verbatimQuote: 'The Project Manager shall have at least 10 years of relevant experience.',
    };

    const report = detectCrossPageConflicts([pm5, pm10]);
    assert.equal(report.hasUnresolvedConflicts, true);
    assert.equal(report.unresolvedConflicts[0].parameterKey, 'key_personnel');
    assert.equal(report.unresolvedConflicts[0].status, 'CONFLICT_REQUIRES_HUMAN_REVIEW');
  });

  runTest('7. Genuine contradictory key-personnel headcounts (Civil Engineers 2 Nos. vs 5 Nos.) are still detected', () => {
    const eng2: ConflictClauseInput = {
      id: 'ENG_2',
      criterionType: 'TECHNICAL',
      parameterKey: 'key_personnel',
      clauseNumber: '3.4',
      sourcePage: 56,
      summary: 'Minimum 2 Civil/Electromechanical Engineers required.',
      verbatimQuote: 'Civil/Electromechanical Engineers (Degree holders) : 2 Nos.',
    };
    const eng5: ConflictClauseInput = {
      id: 'ENG_5',
      criterionType: 'TECHNICAL',
      parameterKey: 'key_personnel',
      clauseNumber: '6.3',
      sourcePage: 76,
      summary: 'Minimum 5 Civil/Electromechanical Engineers required.',
      verbatimQuote: 'Civil/Electromechanical Engineers (Degree holders) : 5 Nos.',
    };

    const report = detectCrossPageConflicts([eng2, eng5]);
    assert.equal(report.hasUnresolvedConflicts, true);
    assert.equal(report.unresolvedConflicts[0].parameterKey, 'key_personnel');
    assert.equal(report.unresolvedConflicts[0].status, 'CONFLICT_REQUIRES_HUMAN_REVIEW');
  });

  runTest('8-12. Authoritative 111/111 page coverage, missing-page protection, and ₹5,34,89,36,627.00 (₹534.89 Cr) Tender Value vs Bid Capacity', () => {
    const baseReport: any = {
      tender_id: 'job_c85ec2b713ef',
      tender_title: 'VOL_1A_Technical Bid_Ank_17.11.pdf',
      filename: 'VOL_1A_Technical Bid_Ank_17.11.pdf',
      processing_progress: {
        totalPages: 111,
        pagesProcessed: 111,
        pagesPending: 0,
        pagesLocallyReviewed: 2,
      },
      completeness_audit: {
        isComplete: true,
        canProduceDefinitiveVerdict: true,
        missingPages: [],
        unreadablePages: [],
      },
      stage_telemetry: {
        triageTotalPages: 111,
        missingPages: [],
        unreadablePages: [],
      },
      clauses_breakdown: [
        {
          criterion_id: 'CRIT_01',
          clause_no: 'OTH-1',
          clause_title: 'Estimated cost of the project',
          requirement_type: 'Others',
          parameter_key: 'estimated_cost',
          clause_group: 'contract_term',
          evaluation_status: 'INFO',
          required_value: 'Estimated cost of the project',
          tender_requirement: 'Estimated Cost: Rs. ₹ 5,34,89,36,627.00',
          extracted_value: 5348936627,
          extracted_unit: 'INR',
          source_page: 1,
          page_ref: 'Page 1',
        },
        {
          criterion_id: 'CRIT_15',
          clause_no: '4.1.6',
          clause_title: 'Minimum Bid Capacity requirement',
          requirement_type: 'Financial',
          parameter_key: 'bid_capacity',
          clause_group: 'qualification_criterion',
          evaluation_status: 'CANNOT CHECK',
          required_value: 'Bid Capacity >= ₹534.8937 Cr (Threshold: 5348936627 INR)',
          tender_requirement: 'The bidding capacity of any tender/ Bidder is required to be more than or equal to the estimated cost of the work i.e. ₹ 5,34,89,36,627.00. Available Bid Capacity = [(A x N x 2) - B]',
          extracted_value: 5348936627,
          extracted_unit: 'INR',
          source_page: 59,
          page_ref: 'Page 59',
        },
        {
          criterion_id: 'CRIT_93',
          clause_no: 'Form-24',
          clause_title: 'MOU between Bidder and Pipe Manufacturer',
          requirement_type: 'Others',
          clause_group: 'mandatory_submission',
          evaluation_status: 'CANNOT CHECK',
          required_value: 'MOU with Pipe Manufacturer',
          source_page: 110,
          page_ref: 'Page 110',
        },
      ],
    };

    const jvRes = resolveJvSelection('', [], baseReport);
    const persp = deriveVisionPerspectiveData(baseReport, jvRes, 'desire');
    const vm = buildEligibilityExcelViewModel(baseReport, persp);

    // 8. Total physical page coverage is 111/111 (pp. 1–111), NOT pp. 1–110!
    assert.equal(persp.dynamicPageRange, '111/111 pages (pp. 1–111)');
    const covRow = vm.runInformation.find((r) => r.label === 'Document page coverage')!;
    assert.equal(covRow.value, '111/111 pages (pp. 1–111)');

    // 10. Estimated Tender Value displays ₹5,34,89,36,627.00 (₹534.89 Cr), never bare label
    assert.equal(persp.headerDetails.tenderValue, '₹5,34,89,36,627.00 (₹534.89 Cr)');
    const tenderValRow = vm.tenderOverview.find((r) => /estimated cost|tender value/i.test(r.label))!;
    assert.equal(tenderValRow.value, '₹5,34,89,36,627.00 (₹534.89 Cr)');

    // 11. Minimum Bid Capacity remains separate and actual bidder capacity stays CANNOT CHECK (never invents B=0)
    assert.ok(persp.headerDetails.minimumRequiredBidCapacity?.includes('534.8937'));
    assert.ok(persp.headerDetails.actualBidderBidCapacity?.toLowerCase().includes('cannot check'));

    // 9. Missing pages are NEVER falsely counted as 111/111!
    const incompleteReport = {
      ...baseReport,
      processing_progress: { totalPages: 111, pagesProcessed: 109, pagesPending: 2 },
      completeness_audit: { isComplete: false, canProduceDefinitiveVerdict: false, missingPages: [60, 111], unreadablePages: [] },
    };
    const perspInc = deriveVisionPerspectiveData(incompleteReport, jvRes, 'desire');
    assert.ok(!perspInc.dynamicPageRange.includes('111/111'));
    assert.ok(perspInc.dynamicPageRange.includes('109/111'));
    assert.ok(perspInc.dynamicPageRange.includes('missing/pending'));
  });

  console.log(`\nSummary: ${passed}/${passed + failed} passed, ${failed} failed.\n`);
  if (failed > 0) process.exit(1);
}

main();
