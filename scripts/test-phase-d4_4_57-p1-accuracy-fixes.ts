/**
 * Phase D4.4.57 — Consolidated P1 Accuracy Corrections Regression Suite (10 Tests)
 *
 * Covers:
 *  1. Null-valued FORM-4 not conflicting with numeric annual_turnover threshold.
 *  2. Complementary JV clauses on pages 46 and 58 preserved without conflict (while conflicting JV clauses still flag).
 *  3. Genuine conflicting numeric thresholds still trigger conflict review.
 *  4. Bankruptcy declaration with missing evidence -> CANNOT_CHECK (never INFO or PASS).
 *  5. Prior poor-performance termination declaration with missing evidence -> CANNOT_CHECK (never INFO or PASS).
 *  6. Verified adverse disqualification evidence -> FAIL.
 *  7. Unrelated ordinary contract termination term stays INFO (not bidder disqualification).
 *  8. Clause 4.1.5 parses minWorksCount = 1, 2, 3 across 1x60%, 2x35%, 3x25% alternatives.
 *  9. One qualifying project cannot satisfy 2-project or 3-project alternatives; undersized projects are never summed.
 * 10. Unverified project evidence remains CANNOT_CHECK (never false PASS or FAIL).
 *
 * Note: Company knowledgebase (`companyMaster.ts`) is strictly read-only; synthetic in-memory clones are used only for unit assertions.
 */

import assert from 'node:assert/strict';
import { detectCrossPageConflicts } from '../apps/web/src/lib/new-eligibility/crossPageConflictDetector';
import {
  buildGenericTenderSpecFromVerifiedExtraction,
  evaluateGenericTender,
  type VerifiedEvidenceCriterion,
} from '../apps/web/src/lib/new-eligibility/genericTenderEvaluator';
import { defaultCompanyKnowledgeAdapter } from '../apps/web/src/lib/new-eligibility/verifiedCompanyKnowledge';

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

function mkCrit(
  overrides: Partial<VerifiedEvidenceCriterion> & {
    criterionId: string;
    criterionType: 'FINANCIAL' | 'TECHNICAL' | 'OTHERS';
    sourcePage: number;
    summary: string;
    verbatimQuote: string;
  }
): VerifiedEvidenceCriterion {
  return {
    parameterKey: overrides.parameterKey || overrides.criterionId.toLowerCase(),
    clauseNumber: overrides.clauseNumber || overrides.criterionId,
    isVerified: true,
    verificationStatus: 'VERIFIED',
    ...overrides,
  };
}

function main() {
  console.log('\n=== Phase D4.4.57 — Consolidated P1 Accuracy Corrections Suite ===\n');

  const desire = defaultCompanyKnowledgeAdapter.retrieveVerifiedKnowledge('desire', {
    evaluationDate: '2026-12-15',
  });

  runTest('1. Null-valued FORM-4 does NOT conflict with numeric annual_turnover threshold', () => {
    const report = detectCrossPageConflicts([
      {
        criterionId: 'CRIT_10',
        criterionType: 'FINANCIAL',
        parameterKey: 'annual_turnover',
        clauseNumber: '4.1.1',
        sourcePage: 58,
        summary: 'Minimum annual financial turnover of Rs. 2,67,44,68,314.00',
        verbatimQuote: 'Minimum annual financial turnover Rs. 2,67,44,68,314.00 in any one year.',
        extractedNumericValue: 2674468314,
        extractedUnit: 'INR',
      },
      {
        criterionId: 'CRIT_18',
        criterionType: 'FINANCIAL',
        parameterKey: 'annual_turnover',
        clauseNumber: 'FORM-4',
        sourcePage: 77,
        summary: 'Bidder must provide annual turnover data for last 5 FYs in Rs. Lacs',
        verbatimQuote: 'FORM-4: Provide annual turnover data for last 5 financial years.',
        extractedNumericValue: null,
        extractedUnit: null,
      },
    ]);
    assert.equal(report.hasUnresolvedConflicts, false, 'Null-valued FORM-4 must not conflict with numeric turnover threshold');
  });

  runTest('2. Complementary JV clauses on pages 46 & 58 do NOT conflict; contradictory JV clauses DO conflict', () => {
    const complementary = detectCrossPageConflicts([
      {
        criterionId: 'JV_46',
        criterionType: 'OTHERS',
        parameterKey: 'jv_policy',
        clauseNumber: '34(a)',
        sourcePage: 46,
        summary: 'Joint venture consortium of Maximum Three firms allowed; lead >= 60%, other >= 15%',
        verbatimQuote: 'Joint venture consortium of Maximum Three firms shall be allowed; minimum share of lead member 60%.',
        extractedNumericValue: null,
        extractedUnit: null,
      },
      {
        criterionId: 'JV_58',
        criterionType: 'OTHERS',
        parameterKey: 'jv_policy',
        clauseNumber: '3.8(g)',
        sourcePage: 58,
        summary: 'JV financial strengths proportionate to stakes; physical criteria met individually by either member',
        verbatimQuote: 'Financial strengths of all the JV members will be considered proportionate to their financial stakes.',
        extractedNumericValue: null,
        extractedUnit: null,
      },
    ]);
    assert.equal(complementary.hasUnresolvedConflicts, false, 'Complementary JV clauses on pp. 46 & 58 must not conflict');

    const contradictory = detectCrossPageConflicts([
      {
        criterionId: 'JV_BAN',
        criterionType: 'OTHERS',
        parameterKey: 'jv_policy',
        clauseNumber: '1.4',
        sourcePage: 10,
        summary: 'Joint venture is prohibited',
        verbatimQuote: 'Joint Venture is prohibited for this tender.',
        extractedNumericValue: null,
        extractedUnit: null,
      },
      {
        criterionId: 'JV_ALLOW',
        criterionType: 'OTHERS',
        parameterKey: 'jv_policy',
        clauseNumber: '34(a)',
        sourcePage: 46,
        summary: 'Joint venture allowed up to 3 members',
        verbatimQuote: 'Joint venture consortium of Maximum Three firms shall be allowed.',
        extractedNumericValue: null,
        extractedUnit: null,
      },
    ]);
    assert.equal(contradictory.hasUnresolvedConflicts, true, 'Contradictory PROHIBITED vs PERMITTED JV clauses must conflict');
  });

  runTest('3. Genuine conflicting numeric thresholds still trigger conflict review', () => {
    const conflict = detectCrossPageConflicts([
      {
        criterionId: 'TO_A',
        criterionType: 'FINANCIAL',
        parameterKey: 'annual_turnover',
        clauseNumber: '1.1',
        sourcePage: 10,
        summary: 'Minimum turnover Rs. 100 Cr',
        verbatimQuote: 'Minimum annual turnover Rs. 100 Cr.',
        extractedNumericValue: 100,
        extractedUnit: 'Cr',
      },
      {
        criterionId: 'TO_B',
        criterionType: 'FINANCIAL',
        parameterKey: 'annual_turnover',
        clauseNumber: '4.1.1',
        sourcePage: 58,
        summary: 'Minimum turnover Rs. 267.45 Cr',
        verbatimQuote: 'Minimum annual turnover Rs. 267.45 Cr.',
        extractedNumericValue: 267.45,
        extractedUnit: 'Cr',
      },
    ]);
    assert.equal(conflict.hasUnresolvedConflicts, true, 'Genuine 100 Cr vs 267.45 Cr conflict must still trigger review');
  });

  runTest('4. Bankruptcy declaration with missing evidence -> CANNOT_CHECK (never INFO or PASS)', () => {
    const spec = buildGenericTenderSpecFromVerifiedExtraction({
      tenderTitle: 'Bankruptcy Check Tender',
      verifiedCriteria: [
        mkCrit({
          criterionId: 'DQ_BANKRUPTCY',
          criterionType: 'OTHERS',
          clauseNumber: '1.1(xxi)',
          sourcePage: 22,
          summary: 'Bidder shall not have suffered bankruptcy or insolvency in the last 5 years',
          verbatimQuote: 'Bidder shall not have suffered bankruptcy / insolvency in last 5 years.',
        }),
      ],
    });
    const res = evaluateGenericTender(spec, desire);
    const item = res.sections.Others.find((c) => c.ruleId === 'DQ_BANKRUPTCY')!;
    assert.equal(item.status, 'CANNOT_CHECK');
    assert.equal(item.readinessDomain, 'CORPORATE_QUALIFICATION');
  });

  runTest('5. Prior poor-performance termination declaration with missing evidence -> CANNOT_CHECK (never INFO or PASS)', () => {
    const spec = buildGenericTenderSpecFromVerifiedExtraction({
      tenderTitle: 'Termination History Check Tender',
      verifiedCriteria: [
        mkCrit({
          criterionId: 'DQ_TERM',
          criterionType: 'OTHERS',
          clauseNumber: '1.1(xvii)',
          sourcePage: 21,
          summary: 'Bidder whose contracts were earlier terminated on account of poor performance is ineligible',
          verbatimQuote: 'The bidder, whose contracts are earlier terminated on account of poor performance in GWSSB, is ineligible.',
        }),
      ],
    });
    const res = evaluateGenericTender(spec, desire);
    const item = res.sections.Others.find((c) => c.ruleId === 'DQ_TERM')!;
    assert.equal(item.status, 'CANNOT_CHECK');
    assert.equal(item.readinessDomain, 'CORPORATE_QUALIFICATION');
  });

  runTest('6. Verified adverse disqualification evidence -> FAIL', () => {
    const adverseBundle = structuredClone(desire);
    adverseBundle.blacklisting.isBlacklisted = true;
    const spec = buildGenericTenderSpecFromVerifiedExtraction({
      tenderTitle: 'Adverse Disqualification Tender',
      verifiedCriteria: [
        mkCrit({
          criterionId: 'DQ_BANKRUPTCY',
          criterionType: 'OTHERS',
          clauseNumber: '1.1(xxi)',
          sourcePage: 22,
          summary: 'No bankruptcy or insolvency in last 5 years',
          verbatimQuote: 'Bidder shall not have suffered bankruptcy / insolvency in last 5 years.',
        }),
      ],
    });
    const res = evaluateGenericTender(spec, adverseBundle);
    assert.equal(res.sections.Others.find((c) => c.ruleId === 'DQ_BANKRUPTCY')?.status, 'FAIL');
  });

  runTest('7. Unrelated ordinary contract termination clause stays INFO (not bidder disqualification)', () => {
    const spec = buildGenericTenderSpecFromVerifiedExtraction({
      tenderTitle: 'Ordinary Contract Clause Tender',
      verifiedCriteria: [
        mkCrit({
          criterionId: 'CONTRACT_TERM_CONV',
          criterionType: 'OTHERS',
          clauseNumber: 'GCC 62.1',
          sourcePage: 49,
          summary: 'Employer may terminate the contract for convenience upon 30 days written notice',
          verbatimQuote: 'The Employer may terminate the contract for convenience upon giving 30 days written notice to the Contractor.',
        }),
      ],
    });
    const res = evaluateGenericTender(spec, desire);
    assert.equal(res.sections.Others.find((c) => c.ruleId === 'CONTRACT_TERM_CONV')?.status, 'INFO');
  });

  const clause415Criteria: VerifiedEvidenceCriterion[] = [
    mkCrit({
      criterionId: 'ALT_1',
      criterionType: 'FINANCIAL',
      clauseNumber: '4.1.5',
      sourcePage: 59,
      parameterKey: 'similar_work_value',
      alternativeGroupId: 'clause_4_1_5',
      summary: 'One completed similar water supply work contract >= Rs. 320.94 Cr (60%)',
      verbatimQuote: 'Completed similar water supply work: One contract of Rs. 3,20,93,61,976.00 (60% of estimated cost)',
      extractedNumericValue: 3209361976,
      extractedUnit: 'INR',
      normalizedNumericValue: 3209361976,
      normalizedUnit: 'INR',
    }),
    mkCrit({
      criterionId: 'ALT_2',
      criterionType: 'FINANCIAL',
      clauseNumber: '4.1.5',
      sourcePage: 59,
      parameterKey: 'similar_work_value',
      alternativeGroupId: 'clause_4_1_5',
      summary: 'Two completed similar water supply work contracts >= Rs. 187.21 Cr each (35%)',
      verbatimQuote: 'Completed similar water supply work: Two contracts of Rs. 1,87,21,27,819.00 each (35% of estimated cost)',
      extractedNumericValue: 1872127819,
      extractedUnit: 'INR',
      normalizedNumericValue: 1872127819,
      normalizedUnit: 'INR',
    }),
    mkCrit({
      criterionId: 'ALT_3',
      criterionType: 'FINANCIAL',
      clauseNumber: '4.1.5',
      sourcePage: 59,
      parameterKey: 'similar_work_value',
      alternativeGroupId: 'clause_4_1_5',
      summary: 'Three completed similar water supply work contracts >= Rs. 133.72 Cr each (25%)',
      verbatimQuote: 'Completed similar water supply work: Three contracts of Rs. 1,33,72,34,157.00 each (25% of estimated cost)',
      extractedNumericValue: 1337234157,
      extractedUnit: 'INR',
      normalizedNumericValue: 1337234157,
      normalizedUnit: 'INR',
    }),
  ];

  const altSpec = buildGenericTenderSpecFromVerifiedExtraction({
    tenderTitle: 'Clause 4.1.5 Alternatives Tender',
    estimatedCostCr: 534.8937,
    verifiedCriteria: clause415Criteria,
  });

  runTest('8. Clause 4.1.5 parses minWorksCount = 1, 2, 3 across 1x60%, 2x35%, 3x25% alternatives', () => {
    assert.equal(altSpec.technicalRules.find((r) => r.ruleId === 'ALT_1')?.minWorksCount, 1);
    assert.equal(altSpec.technicalRules.find((r) => r.ruleId === 'ALT_2')?.minWorksCount, 2);
    assert.equal(altSpec.technicalRules.find((r) => r.ruleId === 'ALT_3')?.minWorksCount, 3);
    assert.equal(altSpec.alternativeGroups?.length, 1);
    assert.deepEqual(altSpec.alternativeGroups?.[0].memberRuleIds, ['ALT_1', 'ALT_2', 'ALT_3']);
  });

  runTest('9. One qualifying project (₹200 Cr) cannot satisfy 2-work or 3-work alternatives; 2 works >= ₹187.21 Cr satisfies ALT_2 only', () => {
    // 9a: Only ONE project of ₹200 Cr + two undersized ₹100 Cr projects (sum = ₹400 Cr, but only 1 meets ₹187.21 Cr!)
    const oneQualifyingBundle = structuredClone(desire);
    oneQualifyingBundle.similarWorks = [
      { ...desire.similarWorks[0], projectId: 'SYN-1', recordId: 'SYN-1', entityShareValueCr: 200, isVerified: true, isSubcontracted: false },
      { ...desire.similarWorks[0], projectId: 'SYN-2', recordId: 'SYN-2', entityShareValueCr: 100, isVerified: true, isSubcontracted: false },
      { ...desire.similarWorks[0], projectId: 'SYN-3', recordId: 'SYN-3', entityShareValueCr: 100, isVerified: true, isSubcontracted: false },
    ];
    const resOne = evaluateGenericTender(altSpec, oneQualifyingBundle);
    assert.equal(resOne.sections.Technical.find((c) => c.ruleId === 'ALT_1')?.status, 'FAIL', '200 < 320.94');
    assert.equal(resOne.sections.Technical.find((c) => c.ruleId === 'ALT_2')?.status, 'FAIL', 'Only 1/2 projects >= 187.21');
    assert.equal(resOne.sections.Technical.find((c) => c.ruleId === 'ALT_3')?.status, 'FAIL', 'Only 1/3 projects >= 133.72');
    assert.equal(resOne.alternativeGroupResults[0].status, 'FAIL');

    // 9b: TWO independent projects each >= ₹187.21 Cr -> ALT_2 PASSES & alternative group PASSES!
    const twoQualifyingBundle = structuredClone(desire);
    twoQualifyingBundle.similarWorks = [
      { ...desire.similarWorks[0], projectId: 'SYN-A', recordId: 'SYN-A', entityShareValueCr: 200, isVerified: true, isSubcontracted: false },
      { ...desire.similarWorks[0], projectId: 'SYN-B', recordId: 'SYN-B', entityShareValueCr: 190, isVerified: true, isSubcontracted: false },
    ];
    const resTwo = evaluateGenericTender(altSpec, twoQualifyingBundle);
    assert.equal(resTwo.sections.Technical.find((c) => c.ruleId === 'ALT_1')?.status, 'FAIL');
    assert.equal(resTwo.sections.Technical.find((c) => c.ruleId === 'ALT_2')?.status, 'PASS');
    assert.equal(resTwo.sections.Technical.find((c) => c.ruleId === 'ALT_3')?.status, 'FAIL');
    assert.equal(resTwo.alternativeGroupResults[0].status, 'PASS');
  });

  runTest('10. Unverified project evidence for an alternative returns CANNOT_CHECK (never false PASS or FAIL)', () => {
    const unverifiedBundle = structuredClone(desire);
    unverifiedBundle.similarWorks = [
      { ...desire.similarWorks[0], projectId: 'SYN-V', recordId: 'SYN-V', entityShareValueCr: 200, isVerified: true, isSubcontracted: false },
      { ...desire.similarWorks[0], projectId: 'SYN-U', recordId: 'SYN-U', entityShareValueCr: 195, isVerified: false, verificationStatus: 'UNVERIFIED', isSubcontracted: false },
    ];
    const resUnv = evaluateGenericTender(altSpec, unverifiedBundle);
    assert.equal(resUnv.sections.Technical.find((c) => c.ruleId === 'ALT_2')?.status, 'CANNOT_CHECK');
  });

  console.log(`\nSummary: ${passed}/${passed + failed} passed, ${failed} failed.\n`);
  if (failed > 0) process.exit(1);
}

main();
