/**
 * Phase GA-Infra-14 — Generic Assessment Quality, Table Proforma, Conflict Semantics,
 * Percentage-of-Estimated-Cost Financial Matching, Pipeline km/m Conversion & OR-Group Tests
 */

import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import ExcelJS from 'exceljs';

import { classifyExtractedTableRole } from '../apps/web/src/lib/new-eligibility/completenessAuditor';
import {
  detectCrossPageConflicts,
  refineMisclassifiedParameterKey,
} from '../apps/web/src/lib/new-eligibility/crossPageConflictDetector';
import {
  buildGenericTenderSpecFromVerifiedExtraction,
  evaluateGenericTender,
} from '../apps/web/src/lib/new-eligibility/genericTenderEvaluator';
import { buildGaInfraVerifiedKnowledgeBundle } from '../apps/web/src/lib/new-eligibility/gaInfraProfile';
import {
  deriveVisionPerspectiveData,
  resolveJvSelection,
} from '../apps/web/src/lib/new-eligibility/eligibilityUiAdapter';
import { buildEligibilityExcelViewModel } from '../apps/web/src/lib/new-eligibility/eligibilityExcelModel';
import { generateEligibilityExcelBuffer } from '../apps/web/src/lib/new-eligibility/eligibilityExcelExporter';

let passed = 0;
let failed = 0;

async function test(name: string, fn: () => void | Promise<void>) {
  try {
    await fn();
    passed++;
    console.log(`  [PASS] ${name}`);
  } catch (err: any) {
    failed++;
    console.error(`  [FAIL] ${name}: ${err?.message || err}`);
  }
}

async function main() {
  console.log('\n=== Phase GA-Infra-14: Generic Assessment Quality Regression Suite ===\n');

  const gaKnowledge = buildGaInfraVerifiedKnowledgeBundle({ evaluationDate: '2026-12-22' });
  assert.ok(gaKnowledge, 'Expected GA Infra verified knowledge bundle');

  await test('1. Blank bidder proforma appendix/letterhead tables excluded while populated/degraded qualification tables remain audited', () => {
    const emptyP44 = classifyExtractedTableRole({
      tableIdentifier: 'table_p44_15',
      title: 'Annexures of ITB Page 15',
      startPage: 44,
      endPage: 44,
      headers: ['Sr. No.', 'Financial Year', 'Turnover'],
      rows: [{ rowIndex: 0, isHeaderRow: true, cells: [{ colIndex: 0, value: 'Sr. No.' }] }],
    } as any);
    assert.equal(emptyP44.role, 'BIDDER_PROFORMA_FORM');

    const appX = classifyExtractedTableRole({
      tableIdentifier: 'APPENDIX_X_BID_CAPACITY_A',
      title: 'Table to calculate the value of A',
      startPage: 49,
      endPage: 49,
      headers: ['Sr. No.', 'Financial Year', 'Value (a)', 'Enhancement factor (b)'],
      rows: [
        { rowIndex: 0, isHeaderRow: true, cells: [{ colIndex: 0, value: 'Sr. No.' }] },
        {
          rowIndex: 1,
          isHeaderRow: false,
          cells: [
            { colIndex: 0, value: '1' },
            { colIndex: 1, value: '2026-27' },
            { colIndex: 2, value: '' },
          ],
        },
      ],
    } as any);
    assert.equal(appX.role, 'BIDDER_PROFORMA_FORM');

    // Populated qualification table inside an Appendix MUST stay QUALIFICATION_TABLE
    const populatedAppTable = classifyExtractedTableRole({
      tableIdentifier: 'APPENDIX_I_QUAL_TABLE',
      title: 'Appendix I — Qualification Thresholds',
      startPage: 100,
      endPage: 100,
      headers: ['Criteria', 'Minimum Requirement'],
      rows: [
        { rowIndex: 0, isHeaderRow: true, cells: [{ colIndex: 0, value: 'Criteria' }] },
        {
          rowIndex: 1,
          isHeaderRow: false,
          cells: [
            { colIndex: 0, value: 'Annual Turnover' },
            { colIndex: 1, value: 'Rs. 219.37 Cr (50% of Estimated Cost)' },
          ],
        },
      ],
    } as any);
    assert.equal(populatedAppTable.role, 'QUALIFICATION_TABLE');
  });

  await test('2. Cross-page conflict detector preserves 18 calendar months vs 540 calendar days discrepancy (with SCC note), supports explicit tender-defined conversions & exact year/week conversions, and separates audited statements from financial_stability', () => {
    const refined = refineMisclassifiedParameterKey({
      parameterKey: 'financial_stability',
      clauseNumber: '4.2',
      summary: 'Submission of audited balance sheets for the last 5 financial years',
      verbatimQuote: 'The Bidder shall attach copies of the audited balance sheets for immediately preceding past 5 financial years.',
    });
    assert.equal(refined, 'audited_financial_statements_submission');

    // Complementary bid_capacity prose and exact 1 year = 12 months / 1 week = 7 days conversions have ZERO false conflicts
    const noConflictRep = detectCrossPageConflicts([
      {
        id: 'C3',
        criterionType: 'FINANCIAL',
        parameterKey: 'bid_capacity',
        sourcePage: 27,
        summary: 'Contract award is conditional upon available bid capacity >= evaluated bid price.',
        verbatimQuote: 'Contract award is conditional upon available bid capacity >= evaluated bid price.',
      },
      {
        id: 'C4',
        criterionType: 'FINANCIAL',
        parameterKey: 'bid_capacity',
        sourcePage: 50,
        summary: 'Formula for calculating Available Bid Capacity.',
        verbatimQuote: 'Available Bid Capacity = (A*N*2 - B)',
      },
      {
        id: 'D1',
        criterionType: 'OTHERS',
        parameterKey: 'defect_liability_period',
        sourcePage: 10,
        summary: 'DLP is 3 years',
        verbatimQuote: 'Defects Liability Period shall be 3 years',
        extractedNumericValue: 3,
        extractedUnit: 'years',
      },
      {
        id: 'D2',
        criterionType: 'OTHERS',
        parameterKey: 'defect_liability_period',
        sourcePage: 40,
        summary: 'DLP is 36 months',
        verbatimQuote: 'Defects Liability Period shall be 36 months',
        extractedNumericValue: 36,
        extractedUnit: 'months',
      },
      {
        id: 'W1',
        criterionType: 'OTHERS',
        parameterKey: 'bid_validity',
        sourcePage: 12,
        summary: 'Bid validity 4 weeks',
        verbatimQuote: 'Bid validity is 4 weeks',
        extractedNumericValue: 4,
        extractedUnit: 'weeks',
      },
      {
        id: 'W2',
        criterionType: 'OTHERS',
        parameterKey: 'bid_validity',
        sourcePage: 52,
        summary: 'Bid validity 28 days',
        verbatimQuote: 'Bid validity is 28 days',
        extractedNumericValue: 28,
        extractedUnit: 'days',
      },
    ]);
    assert.equal(noConflictRep.hasUnresolvedConflicts, false, `Unexpected conflicts: ${JSON.stringify(noConflictRep.unresolvedConflicts)}`);

    // GA-Infra-14.1 (#10): 18 calendar months (IFB/BDS) vs 540 calendar days (SCC) MUST NOT be silently suppressed!
    const calendarMonthDiscrepancy = detectCrossPageConflicts([
      {
        id: 'C1',
        criterionType: 'OTHERS',
        parameterKey: 'completion_period',
        clauseNumber: 'IFB Table',
        sourcePage: 4,
        summary: 'Completion period 18 Months',
        verbatimQuote: 'Period of Completion: 18 Months',
        extractedNumericValue: 18,
        extractedUnit: 'Months',
      },
      {
        id: 'C_GCC',
        criterionType: 'OTHERS',
        parameterKey: 'definitions',
        clauseNumber: 'GCC 1.1',
        sourcePage: 107,
        summary: 'Definitions of days and months',
        verbatimQuote: 'Days are calendar days: months are calendar months.',
      },
      {
        id: 'C2',
        criterionType: 'OTHERS',
        parameterKey: 'completion_period',
        clauseNumber: 'SCC Sr. 5',
        sourcePage: 141,
        summary: 'Intended Completion Date 540 Days (SCC)',
        verbatimQuote: 'Special Conditions of Contract: The Intended Completion Date for the whole of the works is 540 Days.',
        extractedNumericValue: 540,
        extractedUnit: 'days',
      },
    ]);
    assert.equal(calendarMonthDiscrepancy.hasUnresolvedConflicts, true, '18 calendar months vs 540 calendar days must remain visible for human review');
    assert.equal(calendarMonthDiscrepancy.unresolvedConflicts.length, 1);
    assert.equal(calendarMonthDiscrepancy.unresolvedConflicts[0].effectiveClause, null);
    assert.ok(
      calendarMonthDiscrepancy.unresolvedConflicts[0].explanation.includes('Special Conditions of Contract (SCC)'),
      'Conflict explanation should note SCC contractual precedence for human review'
    );

    // GA-Infra-14.1 (#11): Explicit tender-defined conversion ("1 month = 30 days") MUST remain supported!
    const explicitConversionRep = detectCrossPageConflicts([
      {
        id: 'E1',
        criterionType: 'OTHERS',
        parameterKey: 'completion_period',
        sourcePage: 4,
        summary: 'Completion period 18 Months',
        verbatimQuote: 'Period of Completion: 18 Months',
        extractedNumericValue: 18,
        extractedUnit: 'Months',
      },
      {
        id: 'E_DEF',
        criterionType: 'OTHERS',
        parameterKey: 'definitions',
        sourcePage: 20,
        summary: 'Contract month definition',
        verbatimQuote: 'For the purpose of this contract, 1 month = 30 days.',
      },
      {
        id: 'E2',
        criterionType: 'OTHERS',
        parameterKey: 'completion_period',
        sourcePage: 80,
        summary: 'Completion period 540 days',
        verbatimQuote: 'Time for completion shall be 540 days',
        extractedNumericValue: 540,
        extractedUnit: 'days',
      },
    ]);
    assert.equal(explicitConversionRep.hasUnresolvedConflicts, false, 'Explicit tender-defined 1 month = 30 days conversion must equate 18 months and 540 days');
  });

  await test('3. GA-Infra-14.1 (#1, #2): Solvency certificate cannot satisfy unutilized credit facility (CRIT_04 = CANNOT_CHECK), while genuine solvency requirement still PASSes', () => {
    const spec = buildGenericTenderSpecFromVerifiedExtraction({
      tenderTitle: 'RWSR 2200 ML Credit Facility vs Solvency Separation',
      estimatedCostCr: 438.7458,
      verifiedCriteria: [
        {
          criterionId: 'CRIT_36',
          clauseNumber: '3.III',
          criterionType: 'FINANCIAL',
          parameterKey: 'annual_turnover',
          sourcePage: 101,
          summary: 'MAAT for best 3 of last 5 years must be 50% of estimated cost.',
          verbatimQuote: 'Minimum Average Annual Construction Turnover (MAAT) of 50% of Estimated Cost during last 5 financial years.',
          verificationStatus: 'VERIFIED',
          isVerified: true,
          extractedNumericValue: 50,
          extractedUnit: '%',
        },
        {
          criterionId: 'CRIT_04',
          clauseNumber: '3.IV',
          criterionType: 'FINANCIAL',
          parameterKey: 'credit_limit',
          sourcePage: 101,
          summary: 'Requirement for unutilized credit facilities equal to 25% of the estimated cost.',
          verbatimQuote: 'The Bidder should have unutilized credit facilities of not less than 25% of Estimated Cost.',
          verificationStatus: 'VERIFIED',
          isVerified: true,
          extractedNumericValue: 25,
          extractedUnit: '%',
        },
        {
          criterionId: 'CRIT_SOLV_GENUINE',
          clauseNumber: '4.1.4',
          criterionType: 'FINANCIAL',
          parameterKey: 'solvency',
          sourcePage: 55,
          summary: 'Bidder must submit a Bank Solvency Certificate of at least 20% of estimated cost.',
          verbatimQuote: 'Bank Solvency Certificate of minimum 20% of Estimated Cost.',
          verificationStatus: 'VERIFIED',
          isVerified: true,
          extractedNumericValue: 20,
          extractedUnit: '%',
        },
        {
          criterionId: 'CRIT_34',
          clauseNumber: '3.I',
          criterionType: 'FINANCIAL',
          parameterKey: 'financial_stability',
          sourcePage: 101,
          summary: 'Bidder must be net profit making in at least 3 of the last 5 financial years.',
          verbatimQuote: 'Bidder must be net profit making in at least 3 of the last 5 financial years.',
          verificationStatus: 'VERIFIED',
          isVerified: true,
        },
      ],
    });

    const evalRep = evaluateGenericTender(spec, gaKnowledge);
    const byId = new Map(evalRep.sections.Financial.map((i) => [i.ruleId, i]));

    assert.equal(byId.get('CRIT_36')?.status, 'PASS');
    assert.ok((byId.get('CRIT_36')?.companyEvidenceRefs.length || 0) > 0);
    // #1: Unutilized credit facility MUST NOT be satisfied by general bank solvency certificate
    assert.equal(byId.get('CRIT_04')?.status, 'CANNOT_CHECK');
    assert.ok(
      /solvency/i.test(byId.get('CRIT_04')?.reasoning || '') &&
        /unutilized credit/i.test(byId.get('CRIT_04')?.reasoning || ''),
      'CRIT_04 reasoning must explain general solvency exists but unutilized credit-facility certificate is not verified'
    );
    // #2: Genuine bank solvency requirement MUST still PASS using verified HDFC solvency certificate
    assert.equal(byId.get('CRIT_SOLV_GENUINE')?.status, 'PASS');
    assert.ok((byId.get('CRIT_SOLV_GENUINE')?.companyEvidenceRefs.length || 0) > 0);
    // Profitability PAT not stored -> must stay CANNOT_CHECK with PAT-specific explanation
    assert.equal(byId.get('CRIT_34')?.status, 'CANNOT_CHECK');
    assert.ok(byId.get('CRIT_34')?.reasoning.includes('Profit After Tax'));
  });

  await test('3b. GA-Infra-14.1 (#3, #4, #5, #6): Multi-year Net Worth verifies all 3 years, missing FY -> CANNOT_CHECK, negative FY -> FAIL, revaluation reserve exclusion respected', () => {
    // (#3) 3-year Net Worth WITHOUT revaluation reserve exclusion -> PASS citing all 3 FYs (FY 2023-24, FY 2024-25, FY 2025-26)
    const specNoReval = buildGenericTenderSpecFromVerifiedExtraction({
      tenderTitle: 'Multi-Year Net Worth (Standard)',
      estimatedCostCr: 438.7458,
      verifiedCriteria: [
        {
          criterionId: 'CRIT_35_STD',
          clauseNumber: '3.II',
          criterionType: 'FINANCIAL',
          parameterKey: 'net_worth',
          sourcePage: 101,
          summary: 'Net Worth for last 3 financial years should be positive and >= 25% of estimated cost at close of FY 2025-26.',
          verbatimQuote: 'The Bidder Net Worth for last 3 financial years should be positive. Minimum Net Worth 25% of Estimated Cost at close of FY 2025-26.',
          verificationStatus: 'VERIFIED',
          isVerified: true,
          extractedNumericValue: 25,
          extractedUnit: '%',
        },
      ],
    });
    const evalStd = evaluateGenericTender(specNoReval, gaKnowledge);
    const stdItem = evalStd.sections.Financial.find((i) => i.ruleId === 'CRIT_35_STD');
    assert.equal(stdItem?.status, 'PASS');
    assert.equal(stdItem?.companyEvidenceRefs.length, 3, 'Must cite all 3 consecutive verified FY records');
    assert.ok(stdItem?.reasoning.includes('FY 2023-24') && stdItem?.reasoning.includes('FY 2024-25') && stdItem?.reasoning.includes('FY 2025-26'));

    // (#6) Revaluation reserve exclusion (RWSR p.44 Clause 4(iii) + p.101 Clause 3.II) -> IND AS records without breakout MUST NOT unconditionally PASS
    const specWithReval = buildGenericTenderSpecFromVerifiedExtraction({
      tenderTitle: 'Multi-Year Net Worth (Excluding Revaluation Reserve)',
      estimatedCostCr: 438.7458,
      verifiedCriteria: [
        {
          criterionId: 'CRIT_35',
          clauseNumber: '3.II',
          criterionType: 'FINANCIAL',
          parameterKey: 'net_worth',
          sourcePage: 101,
          summary: 'Net Worth for last 3 financial years should be positive and >= 25% of estimated cost at close of FY 2025-26.',
          verbatimQuote: 'The Bidder Net Worth for last 3 financial years should be positive. Minimum Net Worth 25% of Estimated Cost at close of FY 2025-26.',
          verificationStatus: 'VERIFIED',
          isVerified: true,
          extractedNumericValue: 25,
          extractedUnit: '%',
        },
        {
          criterionId: 'CRIT_DEF_NW',
          clauseNumber: '4(iii)',
          criterionType: 'OTHERS',
          parameterKey: 'net_worth_definition',
          sourcePage: 44,
          summary: 'Net Worth definition excluding revaluation reserves',
          verbatimQuote: 'Net Worth shall mean (Subscribed and Paid-up Equity + Reserves) less (Revaluation reserves + miscellaneous expenditure not written off).',
          verificationStatus: 'VERIFIED',
          isVerified: true,
        },
      ],
    });
    const evalReval = evaluateGenericTender(specWithReval, gaKnowledge);
    const revalItem = evalReval.sections.Financial.find((i) => i.ruleId === 'CRIT_35');
    assert.equal(revalItem?.status, 'CANNOT_CHECK', 'IND AS Net Worth without revaluation reserve breakout must return CANNOT_CHECK when tender excludes revaluation reserves');
    assert.equal(revalItem?.companyEvidenceRefs.length, 3, 'Must still cite all 3 verified FY records');
    assert.ok(/revaluation reserve/i.test(revalItem?.reasoning || ''));

    // (#4) Missing financial year (only 2 verified FYs available when 3 required) -> CANNOT_CHECK
    const twoYearKnowledge = {
      ...gaKnowledge,
      financials: {
        ...gaKnowledge.financials,
        netWorthRecords: gaKnowledge.financials.netWorthRecords.slice(-2),
      },
    };
    const evalMissingFy = evaluateGenericTender(specNoReval, twoYearKnowledge);
    assert.equal(evalMissingFy.sections.Financial.find((i) => i.ruleId === 'CRIT_35_STD')?.status, 'CANNOT_CHECK');

    // (#5) Negative qualifying net worth in one of the 3 years -> FAIL
    const negYearKnowledge = {
      ...gaKnowledge,
      financials: {
        ...gaKnowledge.financials,
        netWorthRecords: gaKnowledge.financials.netWorthRecords.map((r) =>
          r.financialYear === 'FY 2024-25' ? { ...r, amountCr: -12.5 } : r
        ),
      },
    };
    const evalNegFy = evaluateGenericTender(specNoReval, negYearKnowledge);
    const negItem = evalNegFy.sections.Financial.find((i) => i.ruleId === 'CRIT_35_STD');
    assert.equal(negItem?.status, 'FAIL');
    assert.ok(negItem?.reasoning.includes('FY 2024-25'));
  });

  await test('4. GA-Infra-14.1 (#7, #8, #9): Mixed-diameter bucket (ms_pipe_500_1200mm_m) is NOT over-counted; exact di_700mm_pipe_m (2886.5 m × 90% = 2597.85 m >= 1000 m) PASSes', () => {
    const spec = buildGenericTenderSpecFromVerifiedExtraction({
      tenderTitle: 'Pipeline Strict Diameter & JV Share Test',
      estimatedCostCr: 438.7458,
      verifiedCriteria: [
        {
          criterionId: 'CRIT_69',
          clauseNumber: '2.B',
          criterionType: 'TECHNICAL',
          parameterKey: 'physical_metallic_pipeline',
          sourcePage: 100,
          summary: 'Experience in pipeline: 600mm diameter, 1000m length.',
          verbatimQuote: 'Laid and commissioned pipeline of minimum 600 mm diameter and 1000 m length.',
          verificationStatus: 'VERIFIED',
          isVerified: true,
          extractedNumericValue: 1000,
          extractedUnit: 'm',
        },
      ],
    });
    // (#8 & #9): GA-PRJ-02 has di_700mm_pipe_m = 2886.5 m and 90% share -> 2597.85 m >= 1000 m -> PASS (NOT 15025 m!)
    const evalRep = evaluateGenericTender(spec, gaKnowledge);
    const item = evalRep.sections.Technical.find((i) => i.ruleId === 'CRIT_69');
    assert.ok(item, 'Expected CRIT_69');
    assert.equal(item!.status, 'PASS');
    assert.ok(item!.companyEvidenceRefs.length > 0);
    assert.ok(
      item!.companyEvidenceSummary.includes('2597.85') || item!.reasoning.includes('2597.85'),
      `Expected exact 90%-share 700mm DI quantity 2597.85 m, got summary="${item!.companyEvidenceSummary}" reasoning="${item!.reasoning}"`
    );
    assert.ok(
      !item!.companyEvidenceSummary.includes('13522.5') && !item!.reasoning.includes('13522.5'),
      'Mixed 500-1200mm MS bucket (15025 m × 90% = 13522.5 m) must NOT be over-counted'
    );

    // (#7): Synthetic project with ONLY mixed-diameter 500_1200mm bucket (no >=600mm exact bucket) MUST NOT PASS >=600mm
    const mixedOnlyKnowledge = {
      ...gaKnowledge,
      similarWorks: gaKnowledge.similarWorks.map((w) => ({
        ...w,
        quantities:
          w.projectId === 'GA-PRJ-02'
            ? { ms_pipe_500_1200mm_m: 15025 }
            : {},
      })),
    };
    const evalMixedOnly = evaluateGenericTender(spec, mixedOnlyKnowledge);
    const mixedItem = evalMixedOnly.sections.Technical.find((i) => i.ruleId === 'CRIT_69');
    assert.notEqual(mixedItem?.status, 'PASS', 'Mixed 500-1200mm bucket alone must NOT PASS a >= 600mm requirement');
  });

  await test('5. Undefined similar-work threshold (CRIT_61) stays CANNOT_CHECK (never false FAIL); satisfied OR-group prevents false sibling FAILs; CRIT_147 payment timeline is INFO (never EQUIPMENT)', () => {
    const spec = buildGenericTenderSpecFromVerifiedExtraction({
      tenderTitle: 'Safety & Classification Test',
      estimatedCostCr: 438.7458,
      verifiedCriteria: [
        {
          criterionId: 'CRIT_61',
          clauseNumber: '4.2.2(b)',
          criterionType: 'TECHNICAL',
          parameterKey: 'similar_work_value',
          sourcePage: 13,
          summary: 'Experience in completing projects for a percentage of the estimated cost (90% financial completion).',
          verbatimQuote: 'Substantially completed means 90% financial completion of a percentage of the estimated cost.',
          verificationStatus: 'VERIFIED',
          isVerified: true,
          extractedNumericValue: null,
          extractedUnit: null,
        },
        {
          criterionId: 'CRIT_66',
          clauseNumber: '2.A.a',
          criterionType: 'TECHNICAL',
          parameterKey: 'similar_work_value',
          sourcePage: 100,
          summary: 'One similar completed work costing not less than 80% of estimated cost.',
          verbatimQuote: 'One similar completed work costing not less than 80% of estimated cost.',
          verificationStatus: 'VERIFIED',
          isVerified: true,
          extractedNumericValue: 80,
          extractedUnit: '%',
          alternativeGroupId: 'ALT_SIMILAR_2A',
        },
        {
          criterionId: 'CRIT_67',
          clauseNumber: '2.A.b',
          criterionType: 'TECHNICAL',
          parameterKey: 'similar_work_value',
          sourcePage: 100,
          summary: 'Two similar completed works each costing not less than 50% of estimated cost.',
          verbatimQuote: 'Two similar completed works each costing not less than 50% of estimated cost.',
          verificationStatus: 'VERIFIED',
          isVerified: true,
          extractedNumericValue: 50,
          extractedUnit: '%',
          alternativeGroupId: 'ALT_SIMILAR_2A',
        },
        {
          criterionId: 'CRIT_147',
          clauseNumber: '41.11',
          criterionType: 'TECHNICAL',
          parameterKey: 'payment_timeline',
          sourcePage: 125,
          summary: 'Standard payment timeline is 45 days after certification; final bill payment is within 75 days of receipt of invoice.',
          verbatimQuote: 'Standard payment timeline is 45 days after certification; final bill payment is within 75 days.',
          verificationStatus: 'VERIFIED',
          isVerified: true,
        },
        {
          criterionId: 'CRIT_38',
          clauseNumber: '4.I',
          criterionType: 'FINANCIAL',
          parameterKey: 'jv_policy',
          sourcePage: 102,
          summary: 'JV Lead member must meet 70% of financial capacity, other members 30%.',
          verbatimQuote: 'JV Lead member must meet 70% of financial capacity, other members 30%.',
          verificationStatus: 'VERIFIED',
          isVerified: true,
        },
      ],
    });

    const evalRep = evaluateGenericTender(spec, gaKnowledge);
    const all = [...evalRep.sections.Financial, ...evalRep.sections.Technical, ...evalRep.sections.Others];
    const byId = new Map(all.map((i) => [i.ruleId, i]));

    assert.equal(byId.get('CRIT_61')?.status, 'CANNOT_CHECK');
    assert.equal(byId.get('CRIT_66')?.status, 'PASS');
    assert.equal(byId.get('CRIT_67')?.status, 'FAIL', 'Individual alternative result is preserved');
    assert.ok(byId.get('CRIT_67')?.reasoning.includes('SATISFIED by CRIT_66'));
    const orGroup = evalRep.alternativeGroupResults.find((g) => g.groupId === 'ALT_SIMILAR_2A');
    assert.equal(orGroup?.status, 'PASS', 'OR group must resolve to PASS');
    assert.notEqual(evalRep.corporateQualificationStatus, 'FAIL', 'Satisfied OR group must not disqualify corporate qualification');
    assert.equal(byId.get('CRIT_147')?.status, 'INFO');
    assert.ok(!byId.get('CRIT_147')?.companyEvidenceSummary.toLowerCase().includes('equipment'));
    assert.equal(byId.get('CRIT_38')?.status, 'INFO');
  });

  await test('6. End-to-end API -> UI -> ExcelJS .xlsx readback preserves PASS/CANNOT_CHECK/INFO parity & zero false FAIL', async () => {
    const spec = buildGenericTenderSpecFromVerifiedExtraction({
      tenderTitle: 'RWSR GA-Infra-14 Parity Check',
      estimatedCostCr: 438.7458,
      verifiedCriteria: [
        {
          criterionId: 'CRIT_36',
          clauseNumber: '3.III',
          criterionType: 'FINANCIAL',
          parameterKey: 'annual_turnover',
          sourcePage: 101,
          summary: 'MAAT >= 50% of estimated cost.',
          verbatimQuote: 'MAAT >= 50% of estimated cost.',
          verificationStatus: 'VERIFIED',
          isVerified: true,
          extractedNumericValue: 50,
          extractedUnit: '%',
        },
        {
          criterionId: 'CRIT_69',
          clauseNumber: '2.B',
          criterionType: 'TECHNICAL',
          parameterKey: 'physical_metallic_pipeline',
          sourcePage: 100,
          summary: 'Pipeline 600mm dia, 1000m length.',
          verbatimQuote: 'Pipeline 600mm dia, 1000m length.',
          verificationStatus: 'VERIFIED',
          isVerified: true,
          extractedNumericValue: 1000,
          extractedUnit: 'm',
        },
        {
          criterionId: 'CRIT_147',
          clauseNumber: '41.11',
          criterionType: 'TECHNICAL',
          parameterKey: 'payment_timeline',
          sourcePage: 125,
          summary: 'Standard payment timeline is 45 days after certification.',
          verbatimQuote: 'Standard payment timeline is 45 days after certification.',
          verificationStatus: 'VERIFIED',
          isVerified: true,
        },
      ],
    });
    const evalRep = evaluateGenericTender(spec, gaKnowledge);
    const toRow = (it: any, cat: string) => ({
      criterion_id: it.ruleId,
      clause_no: it.clauseNumber || it.ruleId,
      clause_title: it.title,
      requirement_type: cat,
      tender_requirement: it.verbatimQuote,
      required_value: it.requirementSummary,
      desire_value: it.companyEvidenceSummary,
      evaluation_status: it.displayStatus || it.status,
      explanation: it.reasoning,
      source_page: it.sourcePage,
    });
    const mockRep = {
      pipeline: 'vision_c4_generic',
      tender_id: 'ga14-parity',
      filename: 'rwsr.pdf',
      tender_title: 'RWSR GA-Infra-14 Parity Check',
      clauses_breakdown: [
        ...evalRep.sections.Financial.map((x) => toRow(x, 'Financial')),
        ...evalRep.sections.Technical.map((x) => toRow(x, 'Technical')),
        ...evalRep.sections.Others.map((x) => toRow(x, 'Others')),
      ],
      jv_evaluation: evalRep.jvEvaluation,
      completeness_audit: { isComplete: true, canProduceDefinitiveVerdict: true },
    };
    const uiPersp = deriveVisionPerspectiveData(mockRep, resolveJvSelection('', [], mockRep), 'desire');
    const vm = buildEligibilityExcelViewModel(mockRep, uiPersp);
    const buf = await generateEligibilityExcelBuffer(vm);
    const wb = new ExcelJS.Workbook();
    await wb.xlsx.load(buf);
    assert.equal(wb.worksheets.length, 2);
    assert.equal(vm.criteriaCounts.pass, 2);
    assert.equal(vm.criteriaCounts.fail, 0);
    assert.equal(vm.criteriaCounts.info, 1);
  });

  await test('7. Static zero-hardcoding guard across all 3 GA-Infra-14 modified production files', () => {
    const repoRoot = path.resolve(__dirname, '..');
    const files = [
      'apps/web/src/lib/new-eligibility/completenessAuditor.ts',
      'apps/web/src/lib/new-eligibility/crossPageConflictDetector.ts',
      'apps/web/src/lib/new-eligibility/genericTenderEvaluator.ts',
    ];
    const forbidden = ['Dholera', 'DICDL', 'DSIR', 'RWSR', '2200 ML', '438.7458', 'GA-PRJ-01', 'GA-PRJ-02'];
    for (const rel of files) {
      const src = fs.readFileSync(path.join(repoRoot, rel), 'utf8');
      for (const token of forbidden) {
        assert.ok(!src.includes(token), `Forbidden literal "${token}" found in ${rel}`);
      }
    }
  });

  console.log(`\nResult: ${passed}/${passed + failed} passed, ${failed} failed.`);
  if (failed > 0) process.exit(1);
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
