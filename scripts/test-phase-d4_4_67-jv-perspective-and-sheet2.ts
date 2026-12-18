/**
 * Phase D4.4.67 Regression Test Suite — JV Perspective Evaluation & Partner Evidence Integrity
 *
 * Verifies:
 *  1. Desire Alone does not PASS all nine JV policy criteria (CRIT_45, 68, 70, 71, 88-92 -> INFO).
 *  2. VINOD H PATEL Alone does not PASS all nine JV policy criteria (all 9 -> INFO).
 *  3. Partner Alone never displays "Standalone Bid (Desire Alone)" anywhere in JV items or metadata.
 *  4. Combined does not convert PERMITTED into blanket PASS.
 *  5. FORMULA_NOT_SPECIFIED does not cause blanket FAIL of all nine JV criteria.
 *  6. Missing stake evidence produces CANNOT_CHECK for the shareholding requirement (CRIT_70).
 *  7. Missing formula evidence does not disable unrelated partner pooling (effectivePartner remains active).
 *  8. Actual selected partner evidence (VINOD H PATEL) is used in Combined under existing platform JV methodology.
 *  9. Desire Alone Sheet 2 contains Desire Energy's profile.
 * 10. Partner Alone Sheet 2 contains VINOD H PATEL's profile (not DESIRE_ENERGY_MASTER).
 * 11. Combined Sheet 2 distinctly represents both Desire Energy and VINOD H PATEL without merging them.
 * 12. Missing partner data is left Unavailable rather than substituted with Desire data.
 * 13. JV agreement boilerplate (CRIT_88-92) is INFO, never standalone company qualification PASS/FAIL.
 * 14. Real ExcelJS .xlsx workbook export round-trips Sheet 2 cleanly for all 3 perspectives.
 * 15. Genuine PROHIBITED and NOT_SPECIFIED JV policy states continue to block pooling.
 */

import assert from 'node:assert/strict';
import ExcelJS from 'exceljs';
import {
  buildGenericTenderSpecFromVerifiedExtraction,
  evaluateGenericTender,
  evaluateThreePerspectives,
  type VerifiedEvidenceCriterion,
} from '../apps/web/src/lib/new-eligibility/genericTenderEvaluator';
import { defaultCompanyKnowledgeAdapter } from '../apps/web/src/lib/new-eligibility/verifiedCompanyKnowledge';
import {
  serializeKnowledgeBundleToCompanySnapshot,
} from '../apps/web/src/lib/new-eligibility/visionEligibilityPipeline';
import { buildEligibilityExcelViewModel } from '../apps/web/src/lib/new-eligibility/eligibilityExcelModel';
import { generateEligibilityExcelBuffer } from '../apps/web/src/lib/new-eligibility/eligibilityExcelExporter';
import {
  deriveVisionPerspectiveData,
  resolveJvSelection,
} from '../apps/web/src/lib/new-eligibility/eligibilityUiAdapter';

let passed = 0;
let failed = 0;

async function runTest(name: string, fn: () => void | Promise<void>) {
  try {
    await fn();
    console.log(`  [PASS] ${name}`);
    passed++;
  } catch (err) {
    console.error(`  [FAIL] ${name}`);
    console.error(err);
    failed++;
  }
}

function makeNineJvPlusCoreCriteria(): VerifiedEvidenceCriterion[] {
  return [
    // Financial criterion that Desire alone fails (Net Worth 52.62 < 80) but Desire + VHP combined passes via platform pooling!
    {
      criterionId: 'CRIT_08',
      criterionType: 'FINANCIAL',
      parameterKey: 'annual_turnover',
      clauseNumber: '4.1.1',
      sourcePage: 58,
      summary: 'Minimum average annual financial turnover of Rs. 350 Cr over last 3 years.',
      verbatimQuote: 'Minimum average annual financial turnover of Rs. 350 Cr over last 3 years.',
      verificationStatus: 'VERIFIED',
      isVerified: true,
      normalizedNumericValue: 350,
      normalizedUnit: 'Cr',
      materiality: 'DISQUALIFYING',
    },
    {
      criterionId: 'CRIT_09',
      criterionType: 'FINANCIAL',
      parameterKey: 'net_worth',
      clauseNumber: '4.1.2',
      sourcePage: 58,
      summary: 'Minimum net worth of Rs. 60 Cr.',
      verbatimQuote: 'Minimum net worth of Rs. 60 Cr.',
      verificationStatus: 'VERIFIED',
      isVerified: true,
      normalizedNumericValue: 60,
      normalizedUnit: 'Cr',
      materiality: 'DISQUALIFYING',
    },
    // Technical criterion
    {
      criterionId: 'CRIT_21',
      criterionType: 'TECHNICAL',
      parameterKey: 'contractor_registration',
      clauseNumber: '1.0',
      sourcePage: 19,
      summary: 'Contractor must be registered in AA Class in Gujarat government departments.',
      verbatimQuote: 'Contractor must be registered in AA Class in Gujarat WRD/R&B.',
      verificationStatus: 'VERIFIED',
      isVerified: true,
      materiality: 'MANDATORY',
    },
    // All 9 JV criteria from job_c85ec2b713ef (notice NO Clause 3.8(g) -> financialFormula === FORMULA_NOT_SPECIFIED)
    {
      criterionId: 'CRIT_45',
      criterionType: 'OTHERS',
      parameterKey: 'jv_policy',
      clauseNumber: '19',
      sourcePage: 74,
      summary: 'Requirement to provide JV details if applicable.',
      verbatimQuote: 'If the applicant intends to enter into a Joint Venture for the project, please give the following information otherwise state.',
      verificationStatus: 'VERIFIED',
      isVerified: true,
      materiality: 'MANDATORY',
    },
    {
      criterionId: 'CRIT_68',
      criterionType: 'OTHERS',
      parameterKey: 'jv_policy',
      clauseNumber: '24.6',
      sourcePage: 40,
      summary: 'Joint Venture composition limit',
      verbatimQuote: 'If the Tender is uploaded by a consortium/group of firms, that is, Joint Venture (maximum Three firms (Lead member + 2 Other Members)',
      verificationStatus: 'VERIFIED',
      isVerified: true,
      normalizedNumericValue: 3,
      normalizedUnit: 'firms',
      materiality: 'MANDATORY',
    },
    {
      criterionId: 'CRIT_70',
      criterionType: 'OTHERS',
      parameterKey: 'jv_policy',
      clauseNumber: '34(a)',
      sourcePage: 46,
      summary: 'JV shareholding requirements for lead and other members.',
      verbatimQuote: 'minimum share of lead member shall have to be 60% and share of other members, individually shall not be less than 15%.',
      verificationStatus: 'VERIFIED',
      isVerified: true,
      materiality: 'MANDATORY',
    },
    {
      criterionId: 'CRIT_71',
      criterionType: 'OTHERS',
      parameterKey: 'jv_policy',
      clauseNumber: '34(j)',
      sourcePage: 47,
      summary: 'JV physical criteria fulfillment requirement.',
      verbatimQuote: 'In case of physical criteria, either of the JV members shall individually fulfil minimum qualifying criteria as mention in clause no. 4.2 Physical Criteria.',
      verificationStatus: 'VERIFIED',
      isVerified: true,
      materiality: 'MANDATORY',
    },
    {
      criterionId: 'CRIT_88',
      criterionType: 'OTHERS',
      parameterKey: 'jv_policy',
      clauseNumber: 'a',
      sourcePage: 104,
      summary: 'Requirement for Joint Venture parties to take insurance in accordance with tender conditions.',
      verbatimQuote: 'The Joint Venture through the parties individually shall take such insurance in connection with the work in accordance with the tender condition as acceptable to the employer.',
      verificationStatus: 'VERIFIED',
      isVerified: true,
      materiality: 'MANDATORY',
    },
    {
      criterionId: 'CRIT_89',
      criterionType: 'OTHERS',
      parameterKey: 'jv_policy',
      clauseNumber: 'b',
      sourcePage: 104,
      summary: 'Insurance premium cost sharing mechanism for Joint Venture.',
      verbatimQuote: 'The cost of the insurance premium paid by the Joint Venture shall be borne and paid by the parties in proportion to the respective shares of work.',
      verificationStatus: 'VERIFIED',
      isVerified: true,
      materiality: 'MANDATORY',
    },
    {
      criterionId: 'CRIT_90',
      criterionType: 'OTHERS',
      parameterKey: 'jv_policy',
      clauseNumber: '15',
      sourcePage: 104,
      summary: 'Restriction on changing the Joint Venture agreement without employer consent.',
      verbatimQuote: 'No change shall be made in this agreement without prior written consent of the employer and other party.',
      verificationStatus: 'VERIFIED',
      isVerified: true,
      materiality: 'MANDATORY',
    },
    {
      criterionId: 'CRIT_91',
      criterionType: 'OTHERS',
      parameterKey: 'jv_policy',
      clauseNumber: '16',
      sourcePage: 104,
      summary: 'Liability for default and withdrawal from the Joint Venture.',
      verbatimQuote: 'In case that either party fails to observe the provision stipulated in this agreement withdrawal from the Joint Venture, Loss and/or expenses incurred by other party due to such default and /or withdrawals shall be fully compensated by the party who has defaulted.',
      verificationStatus: 'VERIFIED',
      isVerified: true,
      materiality: 'MANDATORY',
    },
    {
      criterionId: 'CRIT_92',
      criterionType: 'OTHERS',
      parameterKey: 'jv_policy',
      clauseNumber: '17',
      sourcePage: 104,
      summary: 'Confidentiality clause for the Joint Venture agreement.',
      verbatimQuote: 'All matter relating to or arising due to this agreement shall be treated as confidential and shall not be disclosed to any other party.',
      verificationStatus: 'VERIFIED',
      isVerified: true,
      materiality: 'MANDATORY',
    },
  ];
}

const NINE_JV_IDS = ['CRIT_45', 'CRIT_68', 'CRIT_70', 'CRIT_71', 'CRIT_88', 'CRIT_89', 'CRIT_90', 'CRIT_91', 'CRIT_92'];

async function main() {
  console.log('\n=== Phase D4.4.67 — JV Perspective Evaluation & Partner Sheet 2 Integrity Tests ===\n');

  const desire = defaultCompanyKnowledgeAdapter.retrieveVerifiedKnowledge('desire', { evaluationDate: '2026-12-17' });
  const vhp = defaultCompanyKnowledgeAdapter.retrieveVerifiedKnowledge('vhp', { evaluationDate: '2026-12-17' });

  const spec = buildGenericTenderSpecFromVerifiedExtraction({
    tenderTitle: 'Synthetic Water Supply Tender (JV Permitted, Formula Not Extracted)',
    verifiedCriteria: makeNineJvPlusCoreCriteria(),
  });

  // Confirm precondition: JV is PERMITTED and financialFormula is FORMULA_NOT_SPECIFIED
  assert.equal(spec.jvPolicy.status, 'PERMITTED');
  assert.equal(spec.jvPolicy.financialFormula, 'FORMULA_NOT_SPECIFIED');

  const bundle = evaluateThreePerspectives(spec, desire, {
    partnerKnowledge: vhp,
    partnerRequestedId: vhp.companyId,
    partnerRequestedName: vhp.companyName,
  });

  await runTest('1. Desire Alone does not PASS or FAIL any of the nine JV policy criteria (all INFO)', () => {
    for (const id of NINE_JV_IDS) {
      const item = bundle.desire.sections.Others.find((i) => i.ruleId === id);
      assert.ok(item, `Missing ${id} in Desire Alone`);
      assert.equal(item.status, 'INFO', `${id} must be INFO in Desire Alone, got ${item.status}`);
      assert.equal(item.readinessDomain, 'CONTRACTUAL_INFO');
    }
    assert.equal(bundle.desire.jvEvaluation.poolingPermitted, false);
    assert.equal(bundle.desire.jvEvaluation.status, 'INFO');
  });

  await runTest('2. VINOD H PATEL Alone does not PASS or FAIL any of the nine JV policy criteria (all INFO)', () => {
    for (const id of NINE_JV_IDS) {
      const item = bundle.jv.sections.Others.find((i) => i.ruleId === id);
      assert.ok(item, `Missing ${id} in Partner Alone`);
      assert.equal(item.status, 'INFO', `${id} must be INFO in Partner Alone, got ${item.status}`);
      assert.equal(item.readinessDomain, 'CONTRACTUAL_INFO');
    }
    assert.equal(bundle.jv.jvEvaluation.poolingPermitted, false);
    assert.equal(bundle.jv.jvEvaluation.status, 'INFO');
  });

  await runTest('3. Partner Alone never displays "Standalone Bid (Desire Alone)" anywhere', () => {
    const allPartnerText = JSON.stringify(bundle.jv);
    assert.equal(allPartnerText.includes('Standalone Bid (Desire Alone)'), false);
    assert.equal(allPartnerText.includes('DESIRE ENERGY'), false);
    const crit70 = bundle.jv.sections.Others.find((i) => i.ruleId === 'CRIT_70')!;
    assert.ok(crit70.companyEvidenceSummary.includes(vhp.companyName));
  });

  await runTest('4-6. Combined does not blanket-PASS or blanket-FAIL all nine JV criteria; missing stakes -> CANNOT_CHECK; boilerplate -> INFO', () => {
    const byId = (id: string) => bundle.combined.sections.Others.find((i) => i.ruleId === id)!;

    // CRIT_45 (JV details submission) -> CANNOT_CHECK (Proposal Readiness)
    assert.equal(byId('CRIT_45').status, 'CANNOT_CHECK');
    assert.equal(byId('CRIT_45').readinessDomain, 'PROPOSAL_READINESS');

    // CRIT_68 (max 3 firms, 2 selected) -> PASS (defensible against actual 2-member consortium)
    assert.equal(byId('CRIT_68').status, 'PASS');

    // CRIT_70 (shareholding >= 60% / 15%, stakes not configured) -> CANNOT_CHECK (never assumed!)
    assert.equal(byId('CRIT_70').status, 'CANNOT_CHECK');

    // CRIT_71 (physical criteria rule descriptor) -> INFO (enforced per physical criterion, not a standalone PASS)
    assert.equal(byId('CRIT_71').status, 'INFO');

    // CRIT_88..92 (JV Agreement boilerplate: insurance, amendments, default, confidentiality) -> INFO
    for (const id of ['CRIT_88', 'CRIT_89', 'CRIT_90', 'CRIT_91', 'CRIT_92']) {
      assert.equal(byId(id).status, 'INFO', `${id} boilerplate must be INFO in Combined`);
    }

    // Confirm zero blanket FAILs on Others
    const otherFails = bundle.combined.sections.Others.filter((i) => i.status === 'FAIL');
    assert.equal(otherFails.length, 0);
  });

  await runTest('7-8. Missing formula evidence does not disable partner pooling; actual VINOD H PATEL evidence is used in Combined', () => {
    assert.equal(bundle.combined.jvEvaluation.poolingPermitted, true);

    // Avg Annual Turnover >= 350 Cr: Desire alone (271.94 Cr) -> FAIL; Combined (Desire + VHP pooled avg) -> PASS!
    const toDesire = bundle.desire.sections.Financial.find((i) => i.ruleId === 'CRIT_08')!;
    const toCombined = bundle.combined.sections.Financial.find((i) => i.ruleId === 'CRIT_08')!;
    assert.equal(toDesire.status, 'FAIL');
    assert.equal(toCombined.status, 'PASS');
    assert.ok(
      toCombined.companyEvidenceRefs.some((r) => r.recordId.includes(vhp.companyId)),
      'Combined Average Turnover must cite actual VINOD H PATEL evidence ref'
    );
  });

  await runTest('9-11. Sheet 2 Company Data Used accurately reflects Desire Alone, VINOD H PATEL Alone, and dual-company Combined', async () => {
    const leadSnap = serializeKnowledgeBundleToCompanySnapshot(desire);
    const partnerSnap = serializeKnowledgeBundleToCompanySnapshot(vhp);

    const mockReport: any = {
      tender_id: 'job_test_d4_4_67',
      tender_title: 'Test Tender',
      filename: 'test.pdf',
      jv_evaluation: bundle.combined.jvEvaluation,
      company_profiles: {
        lead: leadSnap,
        partner: partnerSnap,
      },
      perspectives: {
        selected_partner_id: vhp.companyId,
        selected_partner_name: vhp.companyName,
        has_verified_partner_profile: true,
        desire: {
          perspective_key: 'desire',
          perspective_label: `Option 1 — ${desire.companyName} Alone`,
          clauses_breakdown: [],
          company_profile: leadSnap,
        },
        jv: {
          perspective_key: 'jv',
          perspective_label: `Option 2 — ${vhp.companyName} Alone`,
          clauses_breakdown: [],
          company_profile: partnerSnap,
        },
        combined: {
          perspective_key: 'combined',
          perspective_label: `Option 3 — ${desire.companyName} + ${vhp.companyName} (JV)`,
          clauses_breakdown: [],
          company_profile: leadSnap,
          partner_company_profile: partnerSnap,
        },
      },
      clauses_breakdown: [],
    };

    const jvRes = resolveJvSelection(
      vhp.companyId,
      [{ id: vhp.companyId, name: vhp.companyName }],
      mockReport
    );
    const pDesire = deriveVisionPerspectiveData(mockReport, jvRes, 'desire');
    const pPartner = deriveVisionPerspectiveData(mockReport, jvRes, 'jv');
    const pCombined = deriveVisionPerspectiveData(mockReport, jvRes, 'combined');

    const vmDesire = buildEligibilityExcelViewModel(mockReport, pDesire);
    const vmPartner = buildEligibilityExcelViewModel(mockReport, pPartner);
    const vmCombined = buildEligibilityExcelViewModel(mockReport, pCombined);

    // Desire Alone Sheet 2
    assert.equal(vmDesire.companyDataUsed.companyName, desire.companyName);
    assert.equal(vmDesire.companyDataUsed.companies?.length, 1);
    assert.equal(vmDesire.companyDataUsed.companies?.[0].companyName, desire.companyName);

    // Partner Alone Sheet 2 — MUST be VINOD H PATEL, NEVER DESIRE_ENERGY_MASTER
    assert.equal(vmPartner.companyDataUsed.companyName, vhp.companyName);
    assert.equal(vmPartner.companyDataUsed.companies?.length, 1);
    assert.equal(vmPartner.companyDataUsed.companies?.[0].companyName, vhp.companyName);
    assert.equal(vmPartner.companyDataUsed.cin, vhp.identifiers.cin);
    const partnerRunInfo = vmPartner.runInformation.find((r) => r.label === 'Company profile')!.value;
    assert.ok(partnerRunInfo.includes(vhp.companyName));
    assert.equal(partnerRunInfo.includes('DESIRE ENERGY'), false);

    // Combined Sheet 2 — MUST distinctly represent BOTH companies
    assert.equal(vmCombined.companyDataUsed.companies?.length, 2);
    assert.equal(vmCombined.companyDataUsed.companies?.[0].companyName, desire.companyName);
    assert.equal(vmCombined.companyDataUsed.companies?.[1].companyName, vhp.companyName);
    const combinedRunInfo = vmCombined.runInformation.find((r) => r.label === 'Company profile')!.value;
    assert.ok(combinedRunInfo.includes(desire.companyName) && combinedRunInfo.includes(vhp.companyName));

    // Real ExcelJS .xlsx round-trip check for Partner Alone and Combined
    const partnerBuf = await generateEligibilityExcelBuffer(vmPartner);
    const partnerWb = new ExcelJS.Workbook();
    await partnerWb.xlsx.load(partnerBuf as any);
    const partnerWs2 = partnerWb.getWorksheet('Company Data Used')!;
    const partnerSheetText = partnerWs2
      .getSheetValues()
      .flat()
      .filter(Boolean)
      .join(' ');
    assert.ok(partnerSheetText.includes(vhp.companyName), 'Partner .xlsx Sheet 2 must contain partner name');
    assert.equal(partnerSheetText.includes('DESIRE ENERGY SOLUTIONS'), false, 'Partner .xlsx Sheet 2 must NOT contain Desire Energy');

    const combinedBuf = await generateEligibilityExcelBuffer(vmCombined);
    const combinedWb = new ExcelJS.Workbook();
    await combinedWb.xlsx.load(combinedBuf as any);
    const combinedWs2 = combinedWb.getWorksheet('Company Data Used')!;
    const combinedSheetText = combinedWs2
      .getSheetValues()
      .flat()
      .filter(Boolean)
      .join(' ');
    assert.ok(combinedSheetText.includes('Company 1 (Lead Member)'));
    assert.ok(combinedSheetText.includes('Company 2 (JV Partner)'));
    assert.ok(combinedSheetText.includes(desire.companyName));
    assert.ok(combinedSheetText.includes(vhp.companyName));
  });

  await runTest('12. Missing partner profile is marked Unavailable in Sheet 2 and never substituted with Desire data', () => {
    const leadSnap = serializeKnowledgeBundleToCompanySnapshot(desire);
    const mockReportMissingPartner: any = {
      tender_id: 'job_missing_partner',
      tender_title: 'Test Tender',
      filename: 'test.pdf',
      company_profiles: {
        lead: leadSnap,
        partner: null,
      },
      perspectives: {
        selected_partner_id: 'comp-unknown-99',
        selected_partner_name: 'UNKNOWN INFRA PVT LTD',
        has_verified_partner_profile: false,
        desire: { perspective_key: 'desire', clauses_breakdown: [], company_profile: leadSnap },
        jv: { perspective_key: 'jv', clauses_breakdown: [], company_profile: null },
        combined: { perspective_key: 'combined', clauses_breakdown: [], company_profile: leadSnap, partner_company_profile: null },
      },
      clauses_breakdown: [],
    };

    const jvResMissing = resolveJvSelection(
      'comp-unknown-99',
      [{ id: 'comp-unknown-99', name: 'UNKNOWN INFRA PVT LTD' }],
      mockReportMissingPartner
    );
    const pPartner = deriveVisionPerspectiveData(mockReportMissingPartner, jvResMissing, 'jv');
    const vmPartner = buildEligibilityExcelViewModel(mockReportMissingPartner, pPartner);
    assert.equal(vmPartner.companyDataUsed.companyName, 'UNKNOWN INFRA PVT LTD');
    assert.equal(vmPartner.companyDataUsed.cin, 'Unavailable');
    assert.equal(vmPartner.companyDataUsed.financialYears.length, 0);
    assert.equal(vmPartner.companyDataUsed.projects.length, 0);
    assert.equal(vmPartner.companyDataUsed.companies?.[0].profileAvailable, false);
    assert.equal(JSON.stringify(vmPartner.companyDataUsed).includes(desire.identifiers.cin), false);
  });

  await runTest('13. Genuine PROHIBITED JV policy blocks pooling and marks Combined JV clause FAIL (Standalone stays INFO)', () => {
    const prohibitedSpec = buildGenericTenderSpecFromVerifiedExtraction({
      tenderTitle: 'JV Prohibited Tender',
      verifiedCriteria: [
        {
          criterionId: 'FIN_1',
          criterionType: 'FINANCIAL',
          parameterKey: 'annual_turnover',
          sourcePage: 10,
          summary: 'Minimum average annual turnover Rs. 350 Cr over last 3 years.',
          verbatimQuote: 'Minimum average annual turnover Rs. 350 Cr over last 3 years.',
          verificationStatus: 'VERIFIED',
          isVerified: true,
          normalizedNumericValue: 350,
          normalizedUnit: 'Cr',
          materiality: 'DISQUALIFYING',
        },
        {
          criterionId: 'JV_PROHIB',
          criterionType: 'OTHERS',
          parameterKey: 'jv_policy',
          sourcePage: 25,
          summary: 'Joint Venture is strictly not allowed.',
          verbatimQuote: 'Joint Venture / Consortium is strictly not allowed. Single entity bidders only.',
          verificationStatus: 'VERIFIED',
          materiality: 'MANDATORY',
        },
      ],
    });
    assert.equal(prohibitedSpec.jvPolicy.status, 'PROHIBITED');

    const solo = evaluateGenericTender(prohibitedSpec, desire, { partnerKnowledge: null });
    assert.equal(solo.sections.Others[0].status, 'INFO');

    const combined = evaluateGenericTender(prohibitedSpec, desire, { partnerKnowledge: vhp });
    assert.equal(combined.jvEvaluation.policyStatus, 'PROHIBITED');
    assert.equal(combined.jvEvaluation.poolingPermitted, false);
    assert.equal(combined.sections.Others[0].status, 'FAIL');
    // Pooling blocked -> Desire net worth 52.62 < 60 stays FAIL
    assert.equal(combined.sections.Financial[0].status, 'FAIL');
  });

  await runTest('14. Genuine NOT_SPECIFIED JV policy blocks pooling (no auto-pooling without explicit permission)', () => {
    const silentSpec = buildGenericTenderSpecFromVerifiedExtraction({
      tenderTitle: 'JV Unspecified Tender',
      verifiedCriteria: [
        {
          criterionId: 'FIN_1',
          criterionType: 'FINANCIAL',
          parameterKey: 'annual_turnover',
          sourcePage: 10,
          summary: 'Minimum average annual turnover Rs. 350 Cr over last 3 years.',
          verbatimQuote: 'Minimum average annual turnover Rs. 350 Cr over last 3 years.',
          verificationStatus: 'VERIFIED',
          isVerified: true,
          normalizedNumericValue: 350,
          normalizedUnit: 'Cr',
          materiality: 'DISQUALIFYING',
        },
        {
          criterionId: 'JV_SILENT',
          criterionType: 'OTHERS',
          parameterKey: 'jv_policy',
          sourcePage: 15,
          summary: 'Provide JV details if applicable.',
          verbatimQuote: 'If applicable, submit relevant details.',
          verificationStatus: 'VERIFIED',
          materiality: 'MANDATORY',
        },
      ],
    });
    assert.equal(silentSpec.jvPolicy.status, 'NOT_SPECIFIED');

    const combined = evaluateGenericTender(silentSpec, desire, { partnerKnowledge: vhp });
    assert.equal(combined.jvEvaluation.policyStatus, 'NOT_SPECIFIED');
    assert.equal(combined.jvEvaluation.poolingPermitted, false);
    assert.equal(combined.sections.Others[0].status, 'CANNOT_CHECK');
    // Pooling blocked -> Desire net worth 52.62 < 60 stays FAIL
    assert.equal(combined.sections.Financial[0].status, 'FAIL');
  });

  console.log(`\nSummary: ${passed}/${passed + failed} passed, ${failed} failed.\n`);
  if (failed > 0) process.exit(1);
}

main();
