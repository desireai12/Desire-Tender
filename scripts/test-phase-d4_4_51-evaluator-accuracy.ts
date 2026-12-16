/**
 * Phase D4.4.51 — Critical Eligibility Evaluation Accuracy Regression Suite
 *
 * Tests all verified D4.4.50 defects against `genericTenderEvaluator.ts`:
 *  1. CRIT_12 (Net Cash Accrual) -> CANNOT_CHECK (never turnover proxy)
 *  2. CRIT_13 (Net Working Capital) -> CANNOT_CHECK (never turnover proxy)
 *  3. CRIT_14 (Similar Work value 4.1.5, even when tagged FINANCIAL) -> FAIL against Desire projects (never PASS against turnover)
 *  4. CRIT_35 (Metallic Pipeline >=600mm, 34.85 km) -> CANNOT_CHECK when no verified pipeline km/diameter; FAIL when below; PASS only when verified >= threshold & diameter
 *  5. CRIT_21 / CRIT_24 (10-year O&M contract scope) -> INFO (never false PASS via solar project)
 *  6. CRIT_31 / CRIT_33 / CRIT_34 (Personnel & Years in Business) -> Personnel=CANNOT_CHECK; Years-in-business=PASS via CIN incorporation year (not Electrical Licence)
 *  7. CRIT_05-09 & CRIT_15-19 -> Zero ₹0 auto-PASSes (INFO or CANNOT_CHECK)
 *  8. CRIT_01/02 (Estimated cost), CRIT_25 (DLP), CRIT_32 (Completion period), CRIT_51 (Bid validity) -> INFO (never false FAIL)
 *  9. CRIT_11 (Net Worth ₹53.49 Cr vs ₹52.62 Cr) -> Preserves genuine FAIL; CRIT_10 (Turnover ₹267.45 Cr vs ₹350.66 Cr) -> Preserves genuine PASS
 * 10. Direct null/zero thresholds on turnover/net worth/solvency -> CANNOT_CHECK (never coerced to ₹0 PASS)
 * 11. Unrecognized Financial / Technical clauses -> CANNOT_CHECK (never defaulted to ANNUAL_TURNOVER or SIMILAR_WORK)
 */

import assert from 'node:assert/strict';
import {
  buildGenericTenderSpecFromVerifiedExtraction,
  evaluateGenericTender,
  type GenericTenderSpec,
} from '../apps/web/src/lib/new-eligibility/genericTenderEvaluator';
import { defaultCompanyKnowledgeAdapter } from '../apps/web/src/lib/new-eligibility/verifiedCompanyKnowledge';
import type { VerifiedEvidenceCriterion } from '../apps/web/src/lib/new-eligibility/genericTenderEvaluator';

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

function makeCrit(overrides: Partial<VerifiedEvidenceCriterion> & {
  criterionId: string;
  criterionType: 'FINANCIAL' | 'TECHNICAL' | 'OTHERS';
  summary: string;
  verbatimQuote: string;
  sourcePage: number;
}): VerifiedEvidenceCriterion {
  return {
    parameterKey: overrides.parameterKey || overrides.criterionId.toLowerCase(),
    clauseNumber: overrides.clauseNumber || overrides.criterionId,
    extractedNumericValue: overrides.extractedNumericValue ?? null,
    extractedUnit: overrides.extractedUnit ?? null,
    normalizedNumericValue: overrides.normalizedNumericValue ?? overrides.extractedNumericValue ?? null,
    normalizedUnit: overrides.normalizedUnit ?? overrides.extractedUnit ?? null,
    isVerified: overrides.isVerified ?? true,
    verificationStatus: overrides.verificationStatus ?? 'VERIFIED',
    ...overrides,
  };
}

function main() {
  console.log('\n=== Phase D4.4.51 — Critical Eligibility Evaluation Accuracy Suite ===\n');

  const desireBundle = defaultCompanyKnowledgeAdapter.retrieveVerifiedKnowledge('desire', {
    evaluationDate: '2026-12-15',
  });

  const d4450Criteria: VerifiedEvidenceCriterion[] = [
    // Contract conditions -> INFO
    makeCrit({
      criterionId: 'CRIT_01',
      criterionType: 'FINANCIAL',
      summary: 'Estimated cost of the project',
      verbatimQuote: 'Estimated Cost: Rs. 5,34,89,36,627.00',
      extractedNumericValue: 5348936627,
      extractedUnit: 'INR',
      sourcePage: 1,
    }),
    makeCrit({
      criterionId: 'CRIT_02',
      criterionType: 'FINANCIAL',
      summary: 'Estimated contract value is Rs. 5,34,89,36,627.',
      verbatimQuote: 'Estimated contract value is Rs. 5,34,89,36,627.',
      extractedNumericValue: 5348936627,
      extractedUnit: 'INR',
      sourcePage: 7,
    }),
    // CRIT_05-09: No ₹0 auto-PASS
    makeCrit({
      criterionId: 'CRIT_05',
      criterionType: 'FINANCIAL',
      summary: 'Tender fee amount is Rs. 30,000.',
      verbatimQuote: 'Tender fee amount is Rs. 30,000.',
      extractedNumericValue: 30000,
      extractedUnit: 'INR',
      sourcePage: 9,
    }),
    makeCrit({
      criterionId: 'CRIT_06',
      criterionType: 'FINANCIAL',
      summary: 'EMD submission procedure involving online upload and physical submission in a sealed envelope.',
      verbatimQuote: 'EMD submission procedure involving online upload and physical submission.',
      sourcePage: 20,
    }),
    makeCrit({
      criterionId: 'CRIT_07',
      criterionType: 'FINANCIAL',
      summary: 'Contractor must pay labor registration fee of Rs. 25 per labor and annual contribution of Rs. 75.',
      verbatimQuote: 'Contractor must pay labor registration fee of Rs. 25 per labor.',
      extractedNumericValue: 25,
      extractedUnit: 'INR',
      sourcePage: 22,
    }),
    makeCrit({
      criterionId: 'CRIT_08',
      criterionType: 'FINANCIAL',
      summary: 'Prices must be in INR and on a fixed/firm basis.',
      verbatimQuote: 'Prices must be in INR and on a fixed/firm basis.',
      sourcePage: 38,
    }),
    makeCrit({
      criterionId: 'CRIT_09',
      criterionType: 'FINANCIAL',
      summary: 'Revision of rates for quantity variations is capped at the original quoted rate.',
      verbatimQuote: 'Revision of rates for quantity variations is capped at the original quoted rate.',
      sourcePage: 45,
    }),
    // CRIT_10 (genuine PASS) & CRIT_11 (genuine FAIL)
    makeCrit({
      criterionId: 'CRIT_10',
      criterionType: 'FINANCIAL',
      summary: 'Minimum annual financial turnover of Rs. 2,67,44,68,314.00 in any one year over the last 5 years.',
      verbatimQuote: 'Minimum annual financial turnover of Rs. 2,67,44,68,314.00 in any one year.',
      extractedNumericValue: 2674468314,
      extractedUnit: 'INR',
      sourcePage: 58,
    }),
    makeCrit({
      criterionId: 'CRIT_11',
      criterionType: 'FINANCIAL',
      summary: 'Minimum net worth of Rs. 53,48,93,663.00 in any one year during the last 3 financial years.',
      verbatimQuote: 'Minimum net worth of Rs. 53,48,93,663.00 in any one year.',
      extractedNumericValue: 534893663,
      extractedUnit: 'INR',
      sourcePage: 58,
    }),
    // CRIT_12 & CRIT_13: Never turnover proxy
    makeCrit({
      criterionId: 'CRIT_12',
      criterionType: 'FINANCIAL',
      summary: 'Minimum net cash accruals of Rs. 26,74,46,831.00 in any one year during the last 3 financial years.',
      verbatimQuote: 'Minimum net cash accruals of Rs. 26,74,46,831.00 in any one year.',
      extractedNumericValue: 267446831,
      extractedUnit: 'INR',
      sourcePage: 58,
    }),
    makeCrit({
      criterionId: 'CRIT_13',
      criterionType: 'FINANCIAL',
      summary: 'Minimum net working capital of Rs. 1,06,97,87,325.00 in any one year during the last 3 financial years.',
      verbatimQuote: 'Minimum net working capital of Rs. 1,06,97,87,325.00 in any one year.',
      extractedNumericValue: 1069787325,
      extractedUnit: 'INR',
      sourcePage: 58,
    }),
    // CRIT_14: Similar work value (4.1.5) mis-tagged FINANCIAL -> must evaluate against projects -> FAIL
    makeCrit({
      criterionId: 'CRIT_14',
      criterionType: 'FINANCIAL',
      summary: 'Minimum financial value for one similar nature contract',
      verbatimQuote: 'The bidder must have completed similar nature of work of value not less than One contract of Rs. 3,20,93,61,976.00 (60% of the estimated cost).',
      extractedNumericValue: 3209361976,
      extractedUnit: 'INR',
      sourcePage: 59,
    }),
    // CRIT_15-19: No ₹0 solvency/turnover auto-PASS
    makeCrit({
      criterionId: 'CRIT_15',
      criterionType: 'FINANCIAL',
      summary: 'Bidder must not have suffered bankruptcy or insolvency in the last 5 years.',
      verbatimQuote: 'Bidder shall not have suffered bankruptcy or insolvency in the last 5 years.',
      sourcePage: 69,
    }),
    makeCrit({
      criterionId: 'CRIT_16',
      criterionType: 'FINANCIAL',
      summary: 'Bidder must submit a solvency certificate of a specified amount in Crores.',
      verbatimQuote: 'Bidder must submit a solvency certificate as per registration class rules.',
      sourcePage: 71,
    }),
    makeCrit({
      criterionId: 'CRIT_17',
      criterionType: 'FINANCIAL',
      summary: 'Bidder must provide EMD via FDR, DCR, DD, or Bank Guarantee.',
      verbatimQuote: 'Bidder must provide EMD via FDR, DCR, DD, or Bank Guarantee.',
      sourcePage: 71,
    }),
    makeCrit({
      criterionId: 'CRIT_19',
      criterionType: 'FINANCIAL',
      summary: 'Requirement to provide audited balance sheets and P&L statements for the last 5 financial years.',
      verbatimQuote: 'Provide audited balance sheets and P&L statements for the last 5 financial years.',
      sourcePage: 78,
    }),
    // CRIT_21 & CRIT_24: O&M scope (contract term) -> INFO
    makeCrit({
      criterionId: 'CRIT_21',
      criterionType: 'TECHNICAL',
      summary: 'Requirement for 10 years of comprehensive operation and maintenance',
      verbatimQuote: 'Water Supply Scheme with 10 Years of Comprehensive O&M of entire scope of work.',
      extractedNumericValue: 10,
      extractedUnit: 'Years',
      sourcePage: 1,
    }),
    makeCrit({
      criterionId: 'CRIT_24',
      criterionType: 'TECHNICAL',
      summary: 'Requirement for 10 years of comprehensive O&M for the project scope.',
      verbatimQuote: '10 years of comprehensive O&M of the project scope.',
      extractedNumericValue: 10,
      extractedUnit: 'Years',
      sourcePage: 20,
    }),
    // CRIT_25 (DLP) & CRIT_32 (Completion period) -> INFO
    makeCrit({
      criterionId: 'CRIT_25',
      criterionType: 'TECHNICAL',
      summary: 'Defect liability period duration',
      verbatimQuote: 'Defect liability period is 36 Months.',
      extractedNumericValue: 36,
      extractedUnit: 'Months',
      sourcePage: 32,
    }),
    makeCrit({
      criterionId: 'CRIT_32',
      criterionType: 'TECHNICAL',
      summary: 'Completion period for the work is 18 months including a 3-month trial run.',
      verbatimQuote: 'Completion period for the work is 18 months including a 3-month trial run.',
      extractedNumericValue: 18,
      extractedUnit: 'Months',
      sourcePage: 54,
    }),
    // CRIT_31, CRIT_33, CRIT_34: Personnel & Years in business
    makeCrit({
      criterionId: 'CRIT_31',
      criterionType: 'TECHNICAL',
      summary: 'Bidder must employ specified technical staff and key personnel.',
      verbatimQuote: 'Bidder must employ specified technical staff and key personnel.',
      sourcePage: 50,
    }),
    makeCrit({
      criterionId: 'CRIT_33',
      criterionType: 'TECHNICAL',
      summary: 'Bidder must be a well-established Civil Engineering contractor with at least 5 years of experience.',
      verbatimQuote: 'The Bidder shall be a well-established Civil Engineering contractor with at least 5 years of experience.',
      extractedNumericValue: 5,
      extractedUnit: 'Years',
      sourcePage: 56,
    }),
    makeCrit({
      criterionId: 'CRIT_34',
      criterionType: 'TECHNICAL',
      summary: 'Requirement for Project Manager (5+ years experience) and specific key personnel (2 Engineers, 3 Supervisors, 4 Technical Assistants).',
      verbatimQuote: 'Project Manager with 5+ years experience, 2 Engineers, 3 Supervisors, 4 Technical Assistants.',
      sourcePage: 56,
    }),
    // CRIT_35: Metallic pipeline >=600mm, 34.85 km -> CANNOT_CHECK (no verified pipeline km/dia in Desire master)
    makeCrit({
      criterionId: 'CRIT_35',
      criterionType: 'TECHNICAL',
      summary: 'Minimum length of metallic pipeline (>=600mm diameter) required',
      verbatimQuote: 'Lowering, laying and jointing of minimum 34.85 km metallic pipeline of >=600mm diameter.',
      extractedNumericValue: 34.85,
      extractedUnit: 'km',
      sourcePage: 61,
    }),
    // CRIT_51: Bid validity -> INFO
    makeCrit({
      criterionId: 'CRIT_51',
      criterionType: 'OTHERS',
      summary: 'Bid validity period is 180 days.',
      verbatimQuote: 'Bid validity period is 180 days from opening.',
      extractedNumericValue: 180,
      extractedUnit: 'days',
      sourcePage: 13,
    }),
    // Unrecognized Financial & Technical clauses -> CANNOT_CHECK (never default to turnover or similar work)
    makeCrit({
      criterionId: 'CRIT_UNREC_FIN',
      criterionType: 'FINANCIAL',
      summary: 'Special escrow account maintenance covenant for foreign consortium partners.',
      verbatimQuote: 'Special escrow account maintenance covenant applies.',
      sourcePage: 65,
    }),
    makeCrit({
      criterionId: 'CRIT_UNREC_TECH',
      criterionType: 'TECHNICAL',
      summary: 'Telemetry encryption protocol must conform to departmental cybersecurity advisory.',
      verbatimQuote: 'Telemetry encryption protocol must conform to departmental cybersecurity advisory.',
      sourcePage: 66,
    }),
  ];

  const spec = buildGenericTenderSpecFromVerifiedExtraction({
    tenderTitle: 'D4.4.51 Accuracy Verification Tender',
    estimatedCostCr: 534.8937,
    verifiedCriteria: d4450Criteria,
  });
  const evalResult = evaluateGenericTender(spec, desireBundle);
  const allItems = [
    ...evalResult.sections.Financial,
    ...evalResult.sections.Technical,
    ...evalResult.sections.Others,
  ];
  const byId = new Map(allItems.map((c) => [c.ruleId, c]));

  runTest('1. CRIT_12 (Net Cash Accrual) & CRIT_13 (Net Working Capital) return CANNOT_CHECK and never use turnover proxy', () => {
    const c12 = byId.get('CRIT_12')!;
    const c13 = byId.get('CRIT_13')!;
    assert.equal(c12.status, 'CANNOT_CHECK');
    assert.equal(c13.status, 'CANNOT_CHECK');
    assert.ok(!c12.companyEvidenceSummary.includes('350.66'), 'CRIT_12 must not cite turnover');
    assert.ok(!c13.companyEvidenceSummary.includes('350.66'), 'CRIT_13 must not cite turnover');
  });

  runTest('2. CRIT_14 (Similar Work value 4.1.5) evaluates against project register -> genuine FAIL (not turnover PASS)', () => {
    const c14 = byId.get('CRIT_14')!;
    assert.equal(c14.category, 'TECHNICAL');
    assert.equal(c14.status, 'FAIL');
    assert.ok(!c14.companyEvidenceSummary.includes('350.66'), 'CRIT_14 must not cite annual turnover');
  });

  runTest('3. CRIT_35 (Metallic Pipeline >=600mm, 34.85 km) returns CANNOT_CHECK (never false PASS via solar project)', () => {
    const c35 = byId.get('CRIT_35')!;
    assert.equal(c35.status, 'CANNOT_CHECK');
    assert.ok(!c35.companyEvidenceSummary.includes('DES-PRJ-01'), 'Must not pass via unrelated solar project');
  });

  runTest('4. PHYSICAL_QUANTITY passes ONLY with verified matching quantity + diameter, and FAILS when verified value is below threshold', () => {
    const customBundleLow = structuredClone(desireBundle);
    customBundleLow.similarWorks.push({
      ...desireBundle.similarWorks[0],
      projectId: 'TEST-PIPE-LOW',
      recordId: 'REC-PIPE-LOW',
      quantities: { metallic_pipeline_km: 14.27, max_diameter_mm: 700 },
    });
    const resLow = evaluateGenericTender(spec, customBundleLow);
    assert.equal(resLow.sections.Technical.find((c) => c.ruleId === 'CRIT_35')?.status, 'FAIL');

    const customBundlePass = structuredClone(desireBundle);
    customBundlePass.similarWorks.push({
      ...desireBundle.similarWorks[0],
      projectId: 'TEST-PIPE-PASS',
      recordId: 'REC-PIPE-PASS',
      entitySharePct: 100,
      quantities: { metallic_pipeline_km: 40.5, max_diameter_mm: 700 },
    });
    const resPass = evaluateGenericTender(spec, customBundlePass);
    assert.equal(resPass.sections.Technical.find((c) => c.ruleId === 'CRIT_35')?.status, 'PASS');

    // Wrong diameter (400mm < 600mm) must NOT pass even if km >= 34.85
    const customBundleWrongDia = structuredClone(desireBundle);
    customBundleWrongDia.similarWorks.push({
      ...desireBundle.similarWorks[0],
      projectId: 'TEST-PIPE-SMALLDIA',
      recordId: 'REC-PIPE-SMALLDIA',
      quantities: { metallic_pipeline_km: 50.0, max_diameter_mm: 400 },
    });
    const resSmallDia = evaluateGenericTender(spec, customBundleWrongDia);
    assert.equal(resSmallDia.sections.Technical.find((c) => c.ruleId === 'CRIT_35')?.status, 'FAIL');
  });

  runTest('5. CRIT_21 & CRIT_24 (10-year O&M contract scope) classify as INFO (never false PASS)', () => {
    assert.equal(byId.get('CRIT_21')?.status, 'INFO');
    assert.equal(byId.get('CRIT_24')?.status, 'INFO');
  });

  runTest('6. CRIT_31 & CRIT_34 (Personnel) return CANNOT_CHECK; CRIT_33 (Years in business) passes via CIN (not Electrical Licence)', () => {
    assert.equal(byId.get('CRIT_31')?.status, 'CANNOT_CHECK');
    assert.equal(byId.get('CRIT_34')?.status, 'CANNOT_CHECK');
    const c33 = byId.get('CRIT_33')!;
    assert.equal(c33.status, 'PASS');
    assert.ok(c33.companyEvidenceSummary.includes('2011'), 'Uses CIN incorporation year 2011');
    assert.ok(!c33.companyEvidenceSummary.toLowerCase().includes('electrical'), 'Never uses Electrical Licence');
  });

  runTest('7. CRIT_05-09 & CRIT_15-19 never auto-PASS via ₹0 threshold', () => {
    for (const id of ['CRIT_05', 'CRIT_06', 'CRIT_07', 'CRIT_08', 'CRIT_09', 'CRIT_15', 'CRIT_16', 'CRIT_17', 'CRIT_19']) {
      const c = byId.get(id)!;
      assert.notEqual(c.status, 'PASS', `${id} must never auto-PASS`);
      assert.notEqual(c.status, 'FAIL', `${id} must not false-FAIL`);
      assert.ok(!c.requirementSummary.includes('₹0'), `${id} must not fabricate ₹0 threshold`);
    }
  });

  runTest('8. Contract conditions (Estimated cost CRIT_01/02, DLP CRIT_25, Completion CRIT_32, Bid validity CRIT_51) classify as INFO', () => {
    for (const id of ['CRIT_01', 'CRIT_02', 'CRIT_25', 'CRIT_32', 'CRIT_51']) {
      assert.equal(byId.get(id)?.status, 'INFO', `${id} must be INFO`);
    }
  });

  runTest('9. Preserves genuine FAIL (CRIT_11 Net Worth) & genuine PASS (CRIT_10 Turnover) and verdict structure', () => {
    assert.equal(byId.get('CRIT_11')?.status, 'FAIL');
    assert.equal(byId.get('CRIT_10')?.status, 'PASS');
    assert.equal(evalResult.corporateQualificationStatus, 'FAIL');
    assert.equal(evalResult.proposalReadinessStatus, 'CANNOT_CHECK');
    assert.equal(evalResult.overallVerdict, 'DISQUALIFIED');
  });

  runTest('10. Unrecognized Financial/Technical clauses & direct null/0 thresholds return CANNOT_CHECK (never auto-PASS)', () => {
    assert.equal(byId.get('CRIT_UNREC_FIN')?.status, 'CANNOT_CHECK');
    assert.equal(byId.get('CRIT_UNREC_TECH')?.status, 'CANNOT_CHECK');

    const nullThresholdSpec: GenericTenderSpec = {
      tenderTitle: 'Null Threshold Guard Test',
      financialRules: [
        {
          ruleId: 'NULL_TO',
          title: 'Turnover without numeric threshold',
          ruleKind: 'ANNUAL_TURNOVER_N_OF_M',
          requiredAmountCr: null,
          sourcePage: 10,
          verbatimQuote: 'Turnover as applicable.',
          evidenceVerified: true,
        },
        {
          ruleId: 'ZERO_SOL',
          title: 'Solvency without numeric threshold',
          ruleKind: 'SOLVENCY',
          requiredAmountCr: 0,
          sourcePage: 11,
          verbatimQuote: 'Solvency certificate as per rules.',
          evidenceVerified: true,
        },
        {
          ruleId: 'NULL_NW',
          title: 'Net worth without numeric threshold',
          ruleKind: 'NET_WORTH',
          requiredAmountCr: null,
          sourcePage: 12,
          verbatimQuote: 'Positive net worth.',
          evidenceVerified: true,
        },
      ],
      technicalRules: [],
      otherRules: [],
      jvPolicy: {
        status: 'NOT_SPECIFIED',
        financialFormula: 'FORMULA_NOT_SPECIFIED',
        technicalFormula: 'FORMULA_NOT_SPECIFIED',
      },
    };
    const res = evaluateGenericTender(nullThresholdSpec, desireBundle);
    for (const item of res.sections.Financial) {
      assert.equal(item.status, 'CANNOT_CHECK', `${item.ruleId} must return CANNOT_CHECK on null/0 threshold`);
    }
  });

  console.log(`\nSummary: ${passed}/${passed + failed} passed, ${failed} failed.\n`);
  if (failed > 0) process.exit(1);
}

main();
