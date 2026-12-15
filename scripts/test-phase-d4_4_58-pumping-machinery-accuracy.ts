/**
 * Phase D4.4.58 — Pumping Machinery Qualification Accuracy Regression Suite
 *
 * Verifies Clause 4.2.2 (1,845 kW single-contract electromechanical pumping machinery)
 * evaluation accuracy without modifying the read-only company knowledgebase:
 * 1. Qualifying centralized pumping station with verified single-contract capacity -> PASS
 * 2. Distributed off-grid solar pump capacity (DES-PRJ-01) without electromechanical equivalence -> CANNOT_CHECK
 * 3. Project below required capacity -> FAIL
 * 4. Multiple contracts whose capacities must NOT be summed -> FAIL
 * 5. Project outside the required five-year time period -> FAIL
 * 6. Verified eligible Category A pump manufacturer MOU alternative route -> PASS
 * 7. Missing or unverified MOU -> CANNOT_CHECK (never PASS)
 * 8. JV project shareholding treatment (proportionate below threshold -> FAIL; proportionate >= threshold -> PASS)
 * 9. Missing pumping capacity evidence -> CANNOT_CHECK (never automatic PASS)
 * 10. Unrelated physical qualification criteria (pipeline / WTP) remain unchanged
 */

import assert from 'node:assert/strict';
import {
  buildGenericTenderSpecFromVerifiedExtraction,
  evaluateGenericTender,
  type GenericTenderSpec,
  type VerifiedEvidenceCriterion,
} from '../apps/web/src/lib/new-eligibility/genericTenderEvaluator';
import {
  defaultCompanyKnowledgeAdapter,
  type CompanyKnowledgeSupplement,
} from '../apps/web/src/lib/new-eligibility/verifiedCompanyKnowledge';
import { DESIRE_ENERGY_MASTER, type CompanyMasterProfile } from '../apps/web/src/lib/new-eligibility/companyMaster';

let passed = 0;
let failed = 0;

function runTest(name: string, fn: () => void) {
  try {
    fn();
    console.log(`  [PASS] ${name}`);
    passed++;
  } catch (err: any) {
    console.error(`  [FAIL] ${name}`);
    console.error(`         ${err?.message || err}`);
    failed++;
  }
}

const CLAUSE_4_2_2_QUOTE =
  '4.2.2. PUMPING MACHINERY: The bidder must have experience of supply, installation, testing and commissioning of electromechanical works not less than 1845.00 KW in single contract during last 05 financial years i.e. from 2021-22 to 2025-26 and up to one month prior to last date of submission of the bid. The bidder not having above experience may associate through a MOU (Memorandum of Understanding) with an approved pump manufacturer (GWSSB approved manufacturer/vendor of "A category" for pumps) on Rs. 300 non-judicial stamp paper.';

function buildClause422Spec(quote = CLAUSE_4_2_2_QUOTE): GenericTenderSpec {
  const criteria: VerifiedEvidenceCriterion[] = [
    {
      criterionId: 'CRIT_FIN_01',
      criterionType: 'FINANCIAL',
      parameterKey: 'annual_turnover',
      clauseNumber: '4.1.1',
      sourcePage: 59,
      summary: 'Minimum average annual turnover Rs. 50 Cr',
      verbatimQuote: 'Minimum average annual turnover of Rs. 50.00 Crore during last 3 financial years.',
      verificationStatus: 'VERIFIED',
      isVerified: true,
      extractedNumericValue: 50,
      extractedUnit: 'Cr',
      normalizedNumericValue: 50,
      normalizedUnit: 'Cr',
    },
    {
      criterionId: 'CRIT_PUMP_422',
      criterionType: 'TECHNICAL',
      parameterKey: 'physical_pumping_machinery',
      clauseNumber: '4.2.2',
      sourcePage: 62,
      summary: 'Pumping machinery / electromechanical works >= 1845 kW in single contract',
      verbatimQuote: quote,
      verificationStatus: 'VERIFIED',
      isVerified: true,
      extractedNumericValue: 1845,
      extractedUnit: 'kW',
      normalizedNumericValue: 1845,
      normalizedUnit: 'kW',
    },
  ];
  return buildGenericTenderSpecFromVerifiedExtraction({
    tenderTitle: 'Synthetic Water Supply Pumping Tender',
    evaluationDateIso: '2026-04-01',
    verifiedCriteria: criteria,
  });
}

function makeEmptyProjectProfile(): CompanyMasterProfile {
  return {
    ...DESIRE_ENERGY_MASTER,
    project_register: [],
  };
}

function main() {
  console.log('\n=== Phase D4.4.58: Pumping Machinery Qualification Accuracy ===\n');
  const adapter = defaultCompanyKnowledgeAdapter;

  runTest('1. Qualifying centralized pumping station with verified single-contract capacity -> PASS', () => {
    const spec = buildClause422Spec();
    const supp: CompanyKnowledgeSupplement = {
      extraProjects: [
        {
          project_id: 'SYN-PUMP-01',
          project_name: 'SITC of Centralized Raw Water Pumping Station Electromechanical Works (2200 kW)',
          client: 'State Water Supply Board',
          category: 'Centralized Pumping Station / Electromechanical Works',
          scope_tags: ['pumping station', 'electromechanical', 'water supply', 'sitc'],
          contract_value_cr: 65,
          desire_share_pct: 100,
          desire_value_cr: 65,
          execution_value_cr: 60,
          start_date: '01/04/2022',
          actual_completion_date: '30/09/2023',
          completion_year: 2023,
          quantities: { pumping_capacity_kw: 2200 },
          certificate_ref: 'EE Water Board Completion Certificate dt 30/09/2023',
          is_verified: true,
          scope_summary: 'SITC of 2200 kW grid-connected centralized pumping station electromechanical works',
        },
      ],
    };
    const knowledge = adapter.retrieveVerifiedKnowledge('comp-desire-01', {
      evaluationDate: '2026-04-01',
      profileOverride: makeEmptyProjectProfile(),
      supplements: supp,
    })!;
    const report = evaluateGenericTender(spec, knowledge);
    const pumpItem = report.sections.Technical.find((c) => c.ruleId === 'CRIT_PUMP_422')!;
    assert.equal(pumpItem.status, 'PASS');
    assert.ok(pumpItem.companyEvidenceSummary.includes('SYN-PUMP-01'));
    assert.ok(pumpItem.companyEvidenceSummary.includes('2200'));
  });

  runTest('2. Distributed solar pump capacity (DES-PRJ-01, 7500 kW) without proof of electromechanical scope -> CANNOT_CHECK', () => {
    const spec = buildClause422Spec();
    const knowledge = adapter.retrieveVerifiedKnowledge('comp-desire-01', {
      evaluationDate: '2026-04-01',
    })!;
    const report = evaluateGenericTender(spec, knowledge);
    const pumpItem = report.sections.Technical.find((c) => c.ruleId === 'CRIT_PUMP_422')!;
    assert.equal(pumpItem.status, 'CANNOT_CHECK', 'Must not auto-PASS or auto-FAIL on distributed off-grid solar pumps');
    assert.ok(pumpItem.companyEvidenceSummary.includes('DES-PRJ-01'));
    assert.match(pumpItem.reasoning, /distributed|off-grid|solar|equivalence/i);
    assert.match(pumpItem.reasoning, /MOU/i);
  });

  runTest('3. Centralized pumping project below required capacity (1200 kW < 1845 kW) -> FAIL', () => {
    const spec = buildClause422Spec();
    const supp: CompanyKnowledgeSupplement = {
      extraProjects: [
        {
          project_id: 'SYN-PUMP-LOW',
          project_name: 'SITC of Clear Water Pumping Station Electromechanical Works (1200 kW)',
          client: 'Municipal Water Board',
          category: 'Centralized Pumping Station',
          scope_tags: ['pumping station', 'electromechanical', 'water supply'],
          contract_value_cr: 32,
          desire_share_pct: 100,
          desire_value_cr: 32,
          execution_value_cr: 30,
          start_date: '01/06/2022',
          actual_completion_date: '15/11/2023',
          completion_year: 2023,
          quantities: { pumping_capacity_kw: 1200 },
          certificate_ref: 'Completion Cert 1200 kW',
          is_verified: true,
          scope_summary: 'SITC of 1200 kW centralized pumping station electromechanical works',
        },
      ],
    };
    const knowledge = adapter.retrieveVerifiedKnowledge('comp-desire-01', {
      evaluationDate: '2026-04-01',
      profileOverride: makeEmptyProjectProfile(),
      supplements: supp,
    })!;
    const report = evaluateGenericTender(spec, knowledge);
    const pumpItem = report.sections.Technical.find((c) => c.ruleId === 'CRIT_PUMP_422')!;
    assert.equal(pumpItem.status, 'FAIL');
    assert.match(pumpItem.reasoning, /1200.*below.*1845/i);
  });

  runTest('4. Multiple centralized contracts (1000 kW + 1100 kW = 2100 kW) must NOT be summed -> FAIL', () => {
    const spec = buildClause422Spec();
    const supp: CompanyKnowledgeSupplement = {
      extraProjects: [
        {
          project_id: 'SYN-PUMP-A',
          project_name: 'SITC of Booster Pumping Station A (1000 kW)',
          client: 'Water Board',
          category: 'Centralized Pumping Station',
          scope_tags: ['pumping station', 'electromechanical'],
          contract_value_cr: 25,
          desire_share_pct: 100,
          desire_value_cr: 25,
          execution_value_cr: 25,
          start_date: '01/05/2022',
          actual_completion_date: '01/05/2023',
          completion_year: 2023,
          quantities: { pumping_capacity_kw: 1000 },
          certificate_ref: 'Cert A',
          is_verified: true,
          scope_summary: 'SITC of 1000 kW booster pumping station',
        },
        {
          project_id: 'SYN-PUMP-B',
          project_name: 'SITC of Booster Pumping Station B (1100 kW)',
          client: 'Water Board',
          category: 'Centralized Pumping Station',
          scope_tags: ['pumping station', 'electromechanical'],
          contract_value_cr: 28,
          desire_share_pct: 100,
          desire_value_cr: 28,
          execution_value_cr: 28,
          start_date: '01/06/2023',
          actual_completion_date: '01/06/2024',
          completion_year: 2024,
          quantities: { pumping_capacity_kw: 1100 },
          certificate_ref: 'Cert B',
          is_verified: true,
          scope_summary: 'SITC of 1100 kW booster pumping station',
        },
      ],
    };
    const knowledge = adapter.retrieveVerifiedKnowledge('comp-desire-01', {
      evaluationDate: '2026-04-01',
      profileOverride: makeEmptyProjectProfile(),
      supplements: supp,
    })!;
    const report = evaluateGenericTender(spec, knowledge);
    const pumpItem = report.sections.Technical.find((c) => c.ruleId === 'CRIT_PUMP_422')!;
    assert.equal(pumpItem.status, 'FAIL');
    assert.match(pumpItem.reasoning, /cannot be summed|single-contract/i);
  });

  runTest('5. Centralized pumping project outside eligible 5-year period (2018) -> FAIL', () => {
    const spec = buildClause422Spec();
    const supp: CompanyKnowledgeSupplement = {
      extraProjects: [
        {
          project_id: 'SYN-PUMP-OLD',
          project_name: 'SITC of Raw Water Pumping Station (2400 kW)',
          client: 'Water Board',
          category: 'Centralized Pumping Station',
          scope_tags: ['pumping station', 'electromechanical'],
          contract_value_cr: 55,
          desire_share_pct: 100,
          desire_value_cr: 55,
          execution_value_cr: 55,
          start_date: '01/04/2017',
          actual_completion_date: '30/06/2018',
          completion_year: 2018,
          quantities: { pumping_capacity_kw: 2400 },
          certificate_ref: 'Cert 2018',
          is_verified: true,
          scope_summary: 'SITC of 2400 kW centralized pumping station completed in 2018',
        },
      ],
    };
    const knowledge = adapter.retrieveVerifiedKnowledge('comp-desire-01', {
      evaluationDate: '2026-04-01',
      profileOverride: makeEmptyProjectProfile(),
      supplements: supp,
    })!;
    const report = evaluateGenericTender(spec, knowledge);
    const pumpItem = report.sections.Technical.find((c) => c.ruleId === 'CRIT_PUMP_422')!;
    assert.equal(pumpItem.status, 'FAIL');
    assert.match(pumpItem.reasoning, /outside.*eligible period|2018/i);
  });

  runTest('6. Verified eligible Category A pump manufacturer MOU satisfies alternative route -> PASS', () => {
    const spec = buildClause422Spec();
    const supp: CompanyKnowledgeSupplement = {
      extraLicences: [
        {
          title: 'MOU with GWSSB Approved Category A Pump Manufacturer (Kirloskar Brothers Ltd)',
          issuing_body: 'GWSSB Approved Category A Pump Manufacturer',
          class: 'Category A',
          validity: 'Valid up to 31/12/2027',
          status: 'Valid',
          sourceDocument: 'MOU_Pump_Manufacturer_Rs300_Stamp.pdf',
          sourcePageOrRef: 'Page 1-4 (Notarized Rs. 300 Stamp Paper)',
          verificationStatus: 'VERIFIED',
        },
      ],
    };
    const knowledge = adapter.retrieveVerifiedKnowledge('comp-desire-01', {
      evaluationDate: '2026-04-01',
      profileOverride: makeEmptyProjectProfile(),
      supplements: supp,
    })!;
    const report = evaluateGenericTender(spec, knowledge);
    const pumpItem = report.sections.Technical.find((c) => c.ruleId === 'CRIT_PUMP_422')!;
    assert.equal(pumpItem.status, 'PASS');
    assert.match(pumpItem.reasoning, /MOU alternative route/i);
    assert.ok(pumpItem.companyEvidenceRefs.length > 0);
  });

  runTest('7. Unverified manufacturer MOU cannot establish PASS -> CANNOT_CHECK', () => {
    const spec = buildClause422Spec();
    const supp: CompanyKnowledgeSupplement = {
      extraLicences: [
        {
          title: 'Draft MOU with GWSSB Approved Category A Pump Manufacturer',
          issuing_body: 'Pump Manufacturer',
          class: 'Category A',
          validity: 'Active',
          status: 'Valid',
          sourceDocument: 'Draft_MOU_Unsigned.pdf',
          sourcePageOrRef: 'Unsigned draft',
          verificationStatus: 'UNVERIFIED',
        },
      ],
    };
    const knowledge = adapter.retrieveVerifiedKnowledge('comp-desire-01', {
      evaluationDate: '2026-04-01',
      profileOverride: makeEmptyProjectProfile(),
      supplements: supp,
    })!;
    const report = evaluateGenericTender(spec, knowledge);
    const pumpItem = report.sections.Technical.find((c) => c.ruleId === 'CRIT_PUMP_422')!;
    assert.equal(pumpItem.status, 'CANNOT_CHECK');
    assert.match(pumpItem.reasoning, /unverified|expired/i);
  });

  runTest('8. JV project shareholding treatment: 49% of 2500 kW (1225 kW) -> FAIL; 60% of 4000 kW (2400 kW) -> PASS', () => {
    const spec = buildClause422Spec();

    // 8a: 2500 kW raw, 49% JV share -> 1225 kW < 1845 kW -> FAIL
    const lowShareKnowledge = adapter.retrieveVerifiedKnowledge('comp-desire-01', {
      evaluationDate: '2026-04-01',
      profileOverride: makeEmptyProjectProfile(),
      supplements: {
        extraProjects: [
          {
            project_id: 'SYN-JV-LOW',
            project_name: 'SITC of Centralized Pumping Station (2500 kW, 49% JV)',
            client: 'State Water Board',
            category: 'Centralized Pumping Station',
            scope_tags: ['pumping station', 'electromechanical'],
            contract_value_cr: 80,
            desire_share_pct: 49,
            desire_value_cr: 39.2,
            execution_value_cr: 35,
            start_date: '01/04/2022',
            actual_completion_date: '01/04/2024',
            completion_year: 2024,
            quantities: { pumping_capacity_kw: 2500 },
            certificate_ref: 'JV Cert Low',
            is_verified: true,
            scope_summary: 'SITC of 2500 kW centralized pumping station in 49% JV',
          },
        ],
      },
    })!;
    const lowReport = evaluateGenericTender(spec, lowShareKnowledge);
    const lowItem = lowReport.sections.Technical.find((c) => c.ruleId === 'CRIT_PUMP_422')!;
    assert.equal(lowItem.status, 'FAIL');
    assert.match(lowItem.reasoning, /49%|1225/i);

    // 8b: 4000 kW raw, 60% JV share -> 2400 kW >= 1845 kW -> PASS
    const highShareKnowledge = adapter.retrieveVerifiedKnowledge('comp-desire-01', {
      evaluationDate: '2026-04-01',
      profileOverride: makeEmptyProjectProfile(),
      supplements: {
        extraProjects: [
          {
            project_id: 'SYN-JV-HIGH',
            project_name: 'SITC of Centralized Pumping Station (4000 kW, 60% JV)',
            client: 'State Water Board',
            category: 'Centralized Pumping Station',
            scope_tags: ['pumping station', 'electromechanical'],
            contract_value_cr: 120,
            desire_share_pct: 60,
            desire_value_cr: 72,
            execution_value_cr: 68,
            start_date: '01/04/2022',
            actual_completion_date: '01/04/2024',
            completion_year: 2024,
            quantities: { pumping_capacity_kw: 4000 },
            certificate_ref: 'JV Cert High',
            is_verified: true,
            scope_summary: 'SITC of 4000 kW centralized pumping station in 60% JV',
          },
        ],
      },
    })!;
    const highReport = evaluateGenericTender(spec, highShareKnowledge);
    const highItem = highReport.sections.Technical.find((c) => c.ruleId === 'CRIT_PUMP_422')!;
    assert.equal(highItem.status, 'PASS');
    assert.match(highItem.companyEvidenceSummary, /2400/);
    assert.match(highItem.companyEvidenceSummary, /60%/);
  });

  runTest('9. Missing pumping capacity evidence and missing MOU -> CANNOT_CHECK (never automatic PASS)', () => {
    const spec = buildClause422Spec();
    const knowledge = adapter.retrieveVerifiedKnowledge('comp-desire-01', {
      evaluationDate: '2026-04-01',
      profileOverride: makeEmptyProjectProfile(),
    })!;
    const report = evaluateGenericTender(spec, knowledge);
    const pumpItem = report.sections.Technical.find((c) => c.ruleId === 'CRIT_PUMP_422')!;
    assert.equal(pumpItem.status, 'CANNOT_CHECK');
    assert.match(pumpItem.reasoning, /No verified approved pump manufacturer MOU/i);
  });

  runTest('10. Unrelated physical qualification criteria (metallic pipeline, WTP) remain unchanged', () => {
    const criteria: VerifiedEvidenceCriterion[] = [
      {
        criterionId: 'CRIT_PIPE',
        criterionType: 'TECHNICAL',
        parameterKey: 'physical_metallic_pipeline',
        clauseNumber: '4.2.1.A',
        sourcePage: 61,
        summary: 'Metallic pipeline >= 10 km with diameter >= 1200 mm',
        verbatimQuote: 'Executed metallic pipeline of length not less than 10 km and diameter >= 1200 mm.',
        verificationStatus: 'VERIFIED',
        isVerified: true,
        extractedNumericValue: 10,
        extractedUnit: 'km',
        normalizedNumericValue: 10,
        normalizedUnit: 'km',
      },
      {
        criterionId: 'CRIT_WTP',
        criterionType: 'TECHNICAL',
        parameterKey: 'physical_wtp',
        clauseNumber: '4.2.3',
        sourcePage: 62,
        summary: 'WTP capacity >= 50 MLD',
        verbatimQuote: 'Executed Water Treatment Plant (WTP) of capacity not less than 50 MLD.',
        verificationStatus: 'VERIFIED',
        isVerified: true,
        extractedNumericValue: 50,
        extractedUnit: 'MLD',
        normalizedNumericValue: 50,
        normalizedUnit: 'MLD',
      },
    ];
    const spec = buildGenericTenderSpecFromVerifiedExtraction({
      tenderTitle: 'Unrelated Physical Criteria Check',
      evaluationDateIso: '2026-04-01',
      verifiedCriteria: criteria,
    });
    const knowledge = adapter.retrieveVerifiedKnowledge('comp-desire-01', {
      evaluationDate: '2026-04-01',
    })!;
    const report = evaluateGenericTender(spec, knowledge);
    const pipeItem = report.sections.Technical.find((c) => c.ruleId === 'CRIT_PIPE')!;
    const wtpItem = report.sections.Technical.find((c) => c.ruleId === 'CRIT_WTP')!;
    assert.equal(pipeItem.status, 'CANNOT_CHECK');
    assert.equal(wtpItem.status, 'CANNOT_CHECK');
  });

  console.log(`\nSummary: ${passed}/${passed + failed} passed, ${failed} failed.\n`);
  if (failed > 0) process.exit(1);
}

main();
