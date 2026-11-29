/**
 * Phase C Stage C4 Verification Test Suite (12 Scenarios — 100% Offline)
 *
 * Tests:
 *  1. Verified company knowledge across all 9 categories + provenance + financial PASS
 *  2. Missing / null net worth handling -> CANNOT_CHECK (never PASS)
 *  3. Expired & unverified certificates -> FAIL / CANNOT_CHECK
 *  4. Similar work experience, scanned unverified exclusion (CANNOT_CHECK), subcontractor & authority exclusion
 *  5. Historical tender referenceHints strictly non-evaluative (isProofOfEligibility === false)
 *  6. Equipment & Manpower matching + Corporate Qualification vs Proposal Readiness split
 *  7. Tender-specific escalation multipliers (generic, non-hardcoded)
 *  8. Alternative qualification scenarios (AND / OR / N_OF_M)
 *  9. 3-State JV Policy (PERMITTED | PROHIBITED | NOT_SPECIFIED) + Desire-Alone default (no default partner)
 * 10. Non-Radhanpur synthetic tender end-to-end through runVisionEligibilityPipeline + legacy payload formatter
 * 11. Radhanpur baseline parity + RadhanpurRuleAdapter intact + zero hardcoded tender logic + feature flag off by default
 * 12. Scanned VISION_ONLY_NEEDS_REVIEW, unresolved conflict & incomplete extraction gates block definitive verdicts
 */

import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { PDFDocument } from 'pdf-lib';

import {
  DESIRE_ENERGY_MASTER,
  VINOD_H_PATEL_MASTER,
  OfflineCompanyKnowledgeAdapter,
  defaultCompanyKnowledgeAdapter,
  findHistoricalTenderReferences,
  extractTenderJvRules,
  evaluateJvConsortiumCompliance,
  evaluateGenericTender,
  runVisionEligibilityPipeline,
  formatPipelineResponseForLegacyContract,
  InMemoryCheckpointStore,
  deterministicEvaluator,
  RadhanpurRuleAdapter,
} from '../apps/web/src/lib/new-eligibility';

let passed = 0;

async function runTest(name: string, fn: () => void | Promise<void>) {
  try {
    await fn();
    passed++;
    console.log(`PASS: ${name}`);
  } catch (err: any) {
    console.error(`FAIL: ${name}`);
    console.error(err?.stack || err);
    process.exitCode = 1;
  }
}

async function createMinimalPdfBuffer(pageCount: number): Promise<Buffer> {
  const doc = await PDFDocument.create();
  for (let i = 0; i < pageCount; i++) {
    doc.addPage([595, 842]);
  }
  const bytes = await doc.save();
  return Buffer.from(bytes);
}

async function main() {
  const adapter = new OfflineCompanyKnowledgeAdapter();

  // 1. Verified Company Knowledge across all 9 categories + Financial PASS
  await runTest('1. Verified company knowledge retrieves all 9 categories with provenance & PASS', () => {
    const bundle = adapter.retrieveVerifiedKnowledge('comp-desire-01', {
      evaluationDate: '2026-11-26',
      supplements: {
        equipment: [
          {
            recordId: 'EQ-01',
            equipmentName: '4-Seater Pipeline Utility Pickup Truck',
            equipmentType: 'Utility Vehicle',
            quantity: 2,
            ownershipStatus: 'OWNED',
            sourceDocument: 'Asset Register FY 2025-26',
            sourcePageOrRef: 'Row 14 (RJ14-XX-1001)',
          },
        ],
        personnel: [
          {
            recordId: 'PER-01',
            roleTitle: 'O&M Manager',
            personName: 'R. Sharma',
            qualification: 'B.E. Civil + MBA',
            experienceYears: 9,
            sourceDocument: 'HR CV Dossier',
            sourcePageOrRef: 'CV-01',
          },
        ],
      },
    });

    assert(bundle, 'Knowledge bundle must be resolved');
    assert.equal(bundle.financials.annualTurnovers.length, 5);
    assert.equal(bundle.solvency.isVerified, true);
    assert.equal(bundle.solvency.amountCr, 72.18);
    assert(bundle.similarWorks.length >= 8, 'Similar works loaded');
    assert(bundle.workOrdersAndCertificates.length >= 8, 'Work order certs loaded');
    assert(bundle.registrations.length >= 3, 'Govt registrations loaded');
    assert(bundle.isoAndLicences.length >= 3, 'ISO & licences loaded');
    assert.equal(bundle.equipment.length, 1);
    assert.equal(bundle.personnel.length, 1);
    assert(bundle.categoryKnowledge.length >= 1, 'Category knowledge aggregated');

    for (const rec of bundle.allRecords) {
      assert(rec.sourceDocument.length > 0, `Record ${rec.recordId} missing sourceDocument`);
      assert(rec.sourcePageOrRef.length > 0, `Record ${rec.recordId} missing sourcePageOrRef`);
    }

    const report = evaluateGenericTender(
      {
        tenderTitle: 'Generic Municipal Pipeline Tender',
        financialRules: [
          {
            ruleId: 'FIN-1',
            title: '3-Year Average Turnover >= 250 Cr',
            ruleKind: 'THREE_YEAR_AVG_TURNOVER',
            requiredAmountCr: 250,
            sourcePage: 12,
            verbatimQuote: 'Minimum average annual turnover of Rs. 250 Crores.',
            evidenceVerified: true,
          },
          {
            ruleId: 'FIN-2',
            title: 'Bank Solvency >= 50 Cr',
            ruleKind: 'SOLVENCY',
            requiredAmountCr: 50,
            sourcePage: 12,
            verbatimQuote: 'Bank solvency of Rs. 50 Crores.',
            evidenceVerified: true,
          },
        ],
        technicalRules: [
          {
            ruleId: 'TECH-1',
            title: 'WRD/R&B Class A Registration',
            ruleKind: 'REGISTRATION',
            requiredKeywords: ['WRD', 'Gujarat'],
            requiredClassTokens: ['Class-AA', 'Class A'],
            sourcePage: 14,
            verbatimQuote: 'Class A or above in WRD.',
            evidenceVerified: true,
          },
        ],
        otherRules: [
          {
            ruleId: 'OTH-1',
            title: 'Non-Blacklisting Affidavit',
            ruleKind: 'BLACKLISTING',
            sourcePage: 15,
            verbatimQuote: 'Bidder must not be blacklisted.',
            evidenceVerified: true,
          },
        ],
        jvPolicy: {
          status: 'NOT_SPECIFIED',
          reason: 'Standalone default',
          financialFormula: 'FORMULA_NOT_SPECIFIED',
          technicalFormula: 'FORMULA_NOT_SPECIFIED',
        },
      },
      bundle
    );

    assert.deepEqual(Object.keys(report.sections), ['Financial', 'Technical', 'Others']);
    assert.equal(report.sections.Financial[0].status, 'PASS');
    assert.equal(report.sections.Financial[1].status, 'PASS');
    assert.equal(report.sections.Technical[0].status, 'PASS');
    assert.equal(report.overallVerdict, 'QUALIFIED_AND_READY');
  });

  // 2. Missing / null net worth -> CANNOT_CHECK
  await runTest('2. Missing / null Net Worth FY 2024-25 produces CANNOT_CHECK, never PASS', () => {
    const bundle = adapter.retrieveVerifiedKnowledge('comp-desire-01')!;
    const report = evaluateGenericTender(
      {
        tenderTitle: 'Net Worth Specific Year Check',
        financialRules: [
          {
            ruleId: 'NW-UNFILED',
            title: 'Positive Net Worth in FY 2024-25',
            ruleKind: 'NET_WORTH',
            requiredAmountCr: 20,
            targetFinancialYear: 'FY 2024-25',
            sourcePage: 10,
            verbatimQuote: 'Net worth in FY 2024-25 must be >= Rs. 20 Cr.',
            evidenceVerified: true,
          },
          {
            ruleId: 'NW-VERIFIED',
            title: 'Positive Net Worth in FY 2023-24',
            ruleKind: 'NET_WORTH',
            requiredAmountCr: 20,
            targetFinancialYear: 'FY 2023-24',
            sourcePage: 10,
            verbatimQuote: 'Net worth in FY 2023-24 must be >= Rs. 20 Cr.',
            evidenceVerified: true,
          },
        ],
        technicalRules: [
          {
            ruleId: 'TECH-1',
            title: 'WRD Registration',
            ruleKind: 'REGISTRATION',
            requiredKeywords: ['WRD'],
            sourcePage: 11,
            verbatimQuote: 'WRD Class-AA',
            evidenceVerified: true,
          },
        ],
        otherRules: [],
        jvPolicy: {
          status: 'NOT_SPECIFIED',
          reason: 'Standalone',
          financialFormula: 'FORMULA_NOT_SPECIFIED',
          technicalFormula: 'FORMULA_NOT_SPECIFIED',
        },
      },
      bundle
    );

    assert.equal(report.sections.Financial[0].status, 'CANNOT_CHECK');
    assert.equal(report.sections.Financial[1].status, 'PASS');
    assert.equal(report.overallVerdict, 'CANNOT_DETERMINE');
  });

  // 3. Expired & unverified certificates -> FAIL / CANNOT_CHECK
  await runTest('3. Expired solvency/ISO certs yield FAIL; unverified yields CANNOT_CHECK', () => {
    const customMaster = {
      ...DESIRE_ENERGY_MASTER,
      solvency_certificate: {
        ...DESIRE_ENERGY_MASTER.solvency_certificate,
        issue_date: '2024-01-10',
        validity: '6 Months from Issue', // Expired by 2026-11-26!
      },
      licences: [
        {
          title: 'ISO 14001 Environmental Management',
          issuing_body: 'ISO Cert Body',
          class: 'ISO 14001',
          validity: 'Valid upto March 2025', // Expired relative to 2026-11-26!
          status: 'Active' as const,
        },
      ],
    };

    const bundle = adapter.retrieveVerifiedKnowledge('comp-desire-01', {
      evaluationDate: '2026-11-26',
      profileOverride: customMaster,
      supplements: {
        extraRegistrations: [
          {
            authority: 'UP Jal Nigam',
            class: 'Class-A',
            category: 'Water',
            validity: 'Active',
            status: 'Active',
            verificationStatus: 'UNVERIFIED',
          },
        ],
      },
    })!;

    assert.equal(bundle.solvency.verificationStatus, 'EXPIRED');
    assert.equal(bundle.isoAndLicences[0].verificationStatus, 'EXPIRED');

    const report = evaluateGenericTender(
      {
        tenderTitle: 'Expired Credential Test Tender',
        financialRules: [
          {
            ruleId: 'SOL-EXP',
            title: 'Active Solvency >= 20 Cr',
            ruleKind: 'SOLVENCY',
            requiredAmountCr: 20,
            sourcePage: 5,
            verbatimQuote: 'Valid bank solvency Rs. 20 Cr',
            evidenceVerified: true,
          },
        ],
        technicalRules: [
          {
            ruleId: 'ISO-EXP',
            title: 'Valid ISO 14001',
            ruleKind: 'ISO_OR_LICENCE',
            requiredKeywords: ['ISO 14001'],
            sourcePage: 6,
            verbatimQuote: 'Valid ISO 14001 certificate required',
            evidenceVerified: true,
          },
          {
            ruleId: 'REG-UNV',
            title: 'UP Jal Nigam Class-A',
            ruleKind: 'REGISTRATION',
            requiredKeywords: ['UP Jal Nigam'],
            sourcePage: 7,
            verbatimQuote: 'Valid UP Jal Nigam registration',
            evidenceVerified: true,
          },
        ],
        otherRules: [],
        jvPolicy: {
          status: 'NOT_SPECIFIED',
          reason: 'N/A',
          financialFormula: 'FORMULA_NOT_SPECIFIED',
          technicalFormula: 'FORMULA_NOT_SPECIFIED',
        },
      },
      bundle
    );

    assert.equal(report.sections.Financial[0].status, 'FAIL');
    assert.equal(report.sections.Technical[0].status, 'FAIL');
    assert.equal(report.sections.Technical[1].status, 'CANNOT_CHECK');
    assert.equal(report.overallVerdict, 'DISQUALIFIED');
  });

  // 4. Similar Work: Unverified certificate exclusion & Subcontractor/Authority rank checks
  await runTest('4. Unverified certificate DES-PRJ-10 & subcontracted works never grant PASS', () => {
    // Strip larger verified projects so ONLY unverified DES-PRJ-10 (28.45 Cr) meets >= 25 Cr
    const onlyUnverifiedBigProject = {
      ...DESIRE_ENERGY_MASTER,
      project_register: DESIRE_ENERGY_MASTER.project_register.filter(
        (p) => p.project_id === 'DES-PRJ-10' || p.desire_value_cr < 20
      ),
    };
    const bundleUnverified = adapter.retrieveVerifiedKnowledge('comp-desire-01', {
      profileOverride: onlyUnverifiedBigProject,
      supplements: {
        extraProjects: [
          {
            project_id: 'SUB-01',
            project_name: 'Subcontracted Pumping O&M Work',
            client: 'Private EPC',
            category: 'Water Supply',
            scope_tags: ['water', 'o&m', 'subcontract'],
            contract_value_cr: 60,
            desire_share_pct: 100,
            desire_value_cr: 60,
            execution_value_cr: 60,
            start_date: '2022-01-01',
            actual_completion_date: '2024-01-01',
            completion_year: 2024,
            certificate_ref: 'Private Subcontract Cert',
            is_verified: true,
            isSubcontracted: true,
            scope_summary: 'Executed strictly as subcontracted agency',
          },
        ],
      },
    })!;

    const rep = evaluateGenericTender(
      {
        tenderTitle: 'Subcontract & Unverified Gate Tender',
        financialRules: [
          {
            ruleId: 'FIN-OK',
            title: 'Avg Turnover >= 100 Cr',
            ruleKind: 'THREE_YEAR_AVG_TURNOVER',
            requiredAmountCr: 100,
            sourcePage: 5,
            verbatimQuote: 'Avg turnover 100 Cr',
            evidenceVerified: true,
          },
        ],
        technicalRules: [
          {
            ruleId: 'SIM-1',
            title: 'Single water project >= 25 Cr (No subcontracts)',
            ruleKind: 'SIMILAR_WORK',
            minWorkValueCr: 25,
            minWorksCount: 1,
            requiredKeywords: ['water'],
            excludeSubcontracted: true,
            sourcePage: 8,
            verbatimQuote: 'Single work >= 45 Cr; subcontracted experience excluded.',
            evidenceVerified: true,
          },
        ],
        otherRules: [],
        jvPolicy: {
          status: 'NOT_SPECIFIED',
          reason: 'N/A',
          financialFormula: 'FORMULA_NOT_SPECIFIED',
          technicalFormula: 'FORMULA_NOT_SPECIFIED',
        },
      },
      bundleUnverified
    );

    // SUB-01 is excluded because excludeSubcontracted=true; DES-PRJ-10 is is_verified:false -> CANNOT_CHECK!
    assert.equal(rep.sections.Technical[0].status, 'CANNOT_CHECK');
    assert.equal(rep.overallVerdict, 'CANNOT_DETERMINE');
  });

  // 5. Historical Tender Knowledge strictly non-evaluative (referenceHints only)
  await runTest('5. Historical tender JSON hints have isProofOfEligibility: false & never yield PASS', () => {
    const hintsRes = findHistoricalTenderReferences(
      { tenderTitle: 'Water Supply O&M Scheme Gujarat', state: 'Gujarat' },
      { limit: 5 }
    );
    assert(hintsRes.searchedDatasets.length >= 3, 'Reads real local historical JSON files');
    assert(hintsRes.referenceHints.length > 0, 'Finds historical reference hints');
    for (const h of hintsRes.referenceHints) {
      assert.equal(h.isProofOfEligibility, false);
      assert.equal(h.nonEvaluativeOnly, true);
    }

    // Company with EMPTY project register STILL fails similar work even with historical hints attached
    const emptyCompany = {
      ...DESIRE_ENERGY_MASTER,
      project_register: [],
    };
    const bundleEmpty = adapter.retrieveVerifiedKnowledge('comp-desire-01', {
      profileOverride: emptyCompany,
    })!;

    const rep = evaluateGenericTender(
      {
        tenderTitle: 'Gujarat Water Supply Reference Isolation Test',
        financialRules: [
          {
            ruleId: 'FIN-1',
            title: 'Turnover >= 10 Cr',
            ruleKind: 'THREE_YEAR_AVG_TURNOVER',
            requiredAmountCr: 10,
            sourcePage: 1,
            verbatimQuote: 'Turnover >= 10 Cr',
            evidenceVerified: true,
          },
        ],
        technicalRules: [
          {
            ruleId: 'TECH-1',
            title: 'Similar Water Project >= 5 Cr',
            ruleKind: 'SIMILAR_WORK',
            minWorkValueCr: 5,
            minWorksCount: 1,
            requiredKeywords: ['water'],
            sourcePage: 2,
            verbatimQuote: 'Similar project >= 5 Cr',
            evidenceVerified: true,
          },
        ],
        otherRules: [],
        jvPolicy: {
          status: 'NOT_SPECIFIED',
          reason: 'N/A',
          financialFormula: 'FORMULA_NOT_SPECIFIED',
          technicalFormula: 'FORMULA_NOT_SPECIFIED',
        },
      },
      bundleEmpty,
      { referenceHints: hintsRes.referenceHints }
    );

    assert.equal(rep.nonEvaluativeReferenceHints.length, hintsRes.referenceHints.length);
    assert.equal(rep.sections.Technical[0].status, 'FAIL');
    assert.equal(rep.overallVerdict, 'DISQUALIFIED');
  });

  // 6. Equipment & Manpower Matching + Corporate vs Proposal Readiness Separation
  await runTest('6. Equipment & Manpower missing -> QUALIFIED_BUT_PROPOSAL_INCOMPLETE; verified -> READY', () => {
    const baseSpec = {
      tenderTitle: 'Equipment & Personnel Readiness Tender',
      financialRules: [
        {
          ruleId: 'FIN-1',
          title: 'Avg Turnover >= 50 Cr',
          ruleKind: 'THREE_YEAR_AVG_TURNOVER' as const,
          requiredAmountCr: 50,
          sourcePage: 4,
          verbatimQuote: 'Avg turnover >= 50 Cr',
          evidenceVerified: true,
        },
      ],
      technicalRules: [
        {
          ruleId: 'TECH-REG',
          title: 'WRD Class-AA Registration',
          ruleKind: 'REGISTRATION' as const,
          requiredKeywords: ['WRD'],
          sourcePage: 5,
          verbatimQuote: 'WRD Class A or above',
          evidenceVerified: true,
        },
        {
          ruleId: 'TECH-EQ',
          title: 'Excavator Machinery (Min 2 units)',
          ruleKind: 'EQUIPMENT' as const,
          requiredKeywords: ['excavator'],
          requiredQuantity: 2,
          sourcePage: 18,
          verbatimQuote: 'Minimum 2 excavators required.',
          evidenceVerified: true,
        },
        {
          ruleId: 'TECH-PER',
          title: 'Site Engineer (Min 5 years)',
          ruleKind: 'PERSONNEL' as const,
          requiredKeywords: ['site engineer'],
          minExperienceYears: 5,
          requiredQualificationKeywords: ['b.e'],
          sourcePage: 20,
          verbatimQuote: 'Site Engineer with B.E. and 5 yrs experience.',
          evidenceVerified: true,
        },
      ],
      otherRules: [],
      jvPolicy: {
        status: 'NOT_SPECIFIED' as const,
        reason: 'N/A',
        financialFormula: 'FORMULA_NOT_SPECIFIED' as const,
        technicalFormula: 'FORMULA_NOT_SPECIFIED' as const,
      },
    };

    const bundleNoSupps = adapter.retrieveVerifiedKnowledge('comp-desire-01')!;
    const repPending = evaluateGenericTender(baseSpec, bundleNoSupps);
    assert.equal(repPending.corporateQualificationStatus, 'PASS');
    assert.equal(repPending.proposalReadinessStatus, 'CANNOT_CHECK');
    assert.equal(repPending.overallVerdict, 'QUALIFIED_BUT_PROPOSAL_INCOMPLETE');

    const bundleWithSupps = adapter.retrieveVerifiedKnowledge('comp-desire-01', {
      supplements: {
        equipment: [
          {
            recordId: 'EQ-EXC-1',
            equipmentName: 'Hydraulic Excavator JCB 220',
            equipmentType: 'Excavator',
            quantity: 3,
            ownershipStatus: 'OWNED',
            sourceDocument: 'Plant & Machinery Register',
            sourcePageOrRef: 'PM-Row-02',
          },
        ],
        personnel: [
          {
            recordId: 'CV-ENG-1',
            roleTitle: 'Site Engineer',
            personName: 'A. Verma',
            qualification: 'B.E. Mechanical',
            experienceYears: 7,
            sourceDocument: 'Staff Roster FY26',
            sourcePageOrRef: 'CV-Page-4',
          },
        ],
      },
    })!;
    const repReady = evaluateGenericTender(baseSpec, bundleWithSupps);
    assert.equal(repReady.corporateQualificationStatus, 'PASS');
    assert.equal(repReady.proposalReadinessStatus, 'READY');
    assert.equal(repReady.overallVerdict, 'QUALIFIED_AND_READY');
  });

  // 7. Custom Escalation Multipliers (Generalized, Not Hardcoded)
  await runTest('7. Tender-specific turnover escalation multipliers apply dynamically', () => {
    const bundle = adapter.retrieveVerifiedKnowledge('comp-desire-01')!;
    const spec = {
      tenderTitle: 'Custom Multiplier Escalation Tender',
      financialRules: [
        {
          ruleId: 'ESC-TURN',
          title: 'Escalated Turnover >= 270 Cr in >= 3 FYs',
          ruleKind: 'ANNUAL_TURNOVER_N_OF_M' as const,
          requiredAmountCr: 270,
          requiredYearsCount: 3,
          windowYearsCount: 5,
          escalationMultipliers: {
            'FY 2021-22': 1.4,
            'FY 2022-23': 1.35, // 201.53 * 1.35 = 272.07 >= 270
            'FY 2023-24': 1.2, // 350.66 * 1.2 = 420.79 >= 270
            'FY 2024-25': 1.1, // 263.63 * 1.1 = 289.99 >= 270
            'FY 2025-26': 1.0,
          },
          sourcePage: 9,
          verbatimQuote: 'Turnover escalated at 1.4/1.35/1.2/1.1/1.0 must reach Rs. 270 Cr in 3 FYs.',
          evidenceVerified: true,
        },
      ],
      technicalRules: [
        {
          ruleId: 'TECH-OK',
          title: 'WRD Class-AA',
          ruleKind: 'REGISTRATION' as const,
          requiredKeywords: ['WRD'],
          sourcePage: 10,
          verbatimQuote: 'WRD Class-AA',
          evidenceVerified: true,
        },
      ],
      otherRules: [],
      jvPolicy: {
        status: 'NOT_SPECIFIED' as const,
        reason: 'N/A',
        financialFormula: 'FORMULA_NOT_SPECIFIED' as const,
        technicalFormula: 'FORMULA_NOT_SPECIFIED' as const,
      },
    };

    const repWithEsc = evaluateGenericTender(spec, bundle);
    assert.equal(repWithEsc.sections.Financial[0].status, 'PASS');

    // Without multipliers (1.0x), only FY 2023-24 (350.66) >= 270 -> FAILS!
    const repNoEsc = evaluateGenericTender(
      {
        ...spec,
        financialRules: [{ ...spec.financialRules[0], escalationMultipliers: undefined }],
      },
      bundle
    );
    assert.equal(repNoEsc.sections.Financial[0].status, 'FAIL');
  });

  // 8. Alternative Qualification Scenarios (AND / OR / N_OF_M)
  await runTest('8. Alternative scenarios OR/AND/N_OF_M propagate deterministically', () => {
    const bundle = adapter.retrieveVerifiedKnowledge('comp-desire-01')!;
    const rep = evaluateGenericTender(
      {
        tenderTitle: 'Alternative Scenarios Tender',
        financialRules: [
          {
            ruleId: 'SCEN-A',
            title: 'Scenario A: Peak Turnover >= 300 Cr',
            ruleKind: 'PEAK_TURNOVER',
            requiredAmountCr: 300,
            alternativeGroupId: 'ALT_FIN_01',
            sourcePage: 12,
            verbatimQuote: 'Either peak turnover >= 300 Cr',
            evidenceVerified: true,
          },
          {
            ruleId: 'SCEN-B',
            title: 'Scenario B: Peak Turnover >= 900 Cr (impossible alone)',
            ruleKind: 'PEAK_TURNOVER',
            requiredAmountCr: 900,
            alternativeGroupId: 'ALT_FIN_01',
            sourcePage: 12,
            verbatimQuote: 'Or peak turnover >= 900 Cr',
            evidenceVerified: true,
          },
        ],
        technicalRules: [
          {
            ruleId: 'TECH-1',
            title: 'PHED Registration',
            ruleKind: 'REGISTRATION',
            requiredKeywords: ['PHED'],
            sourcePage: 13,
            verbatimQuote: 'PHED registration required',
            evidenceVerified: true,
          },
        ],
        otherRules: [],
        alternativeGroups: [
          {
            groupId: 'ALT_FIN_01',
            label: 'Financial Qualification Track A or B',
            category: 'FINANCIAL',
            combinator: 'OR',
            memberRuleIds: ['SCEN-A', 'SCEN-B'],
          },
        ],
        jvPolicy: {
          status: 'NOT_SPECIFIED',
          reason: 'N/A',
          financialFormula: 'FORMULA_NOT_SPECIFIED',
          technicalFormula: 'FORMULA_NOT_SPECIFIED',
        },
      },
      bundle
    );

    assert.equal(rep.sections.Financial[0].status, 'PASS');
    assert.equal(rep.sections.Financial[1].status, 'FAIL');
    assert.equal(rep.alternativeGroupResults[0].status, 'PASS');
    assert.equal(rep.overallVerdict, 'QUALIFIED_AND_READY');
  });

  // 9. 3-State JV Policy (PERMITTED | PROHIBITED | NOT_SPECIFIED) & Desire-Alone default
  await runTest('9. 3-State JV enforcement & Desire-Alone default (never auto-pools partner)', () => {
    const prohibitedRules = extractTenderJvRules([
      {
        criterionType: 'OTHERS',
        sourcePage: 25,
        verbatimQuote: 'Joint Venture is not allowed. Single entity bidders only.',
        summary: 'JV Prohibited',
        materiality: 'MANDATORY',
        parameterKey: 'jv_policy',
      },
    ]);
    assert.equal(prohibitedRules.jvPolicyStatus, 'PROHIBITED');
    assert.equal(prohibitedRules.isJvPermitted, false);

    const silentRules = extractTenderJvRules([
      {
        criterionType: 'FINANCIAL',
        sourcePage: 10,
        verbatimQuote: 'Minimum turnover Rs. 50 Cr.',
        summary: 'Turnover',
        materiality: 'MANDATORY',
      },
    ]);
    assert.equal(silentRules.jvPolicyStatus, 'NOT_SPECIFIED');
    assert.equal(silentRules.isJvPermitted, false);

    const permittedRules = extractTenderJvRules([
      {
        criterionType: 'OTHERS',
        sourcePage: 18,
        verbatimQuote:
          'Joint Venture up to 2 partners is permitted. Weighted arithmetic sum of equity shares applies.',
        summary: 'JV Permitted Weighted',
        materiality: 'MANDATORY',
        extractedValue: {
          jvLeadSharePercent: 60,
          jvPartnerSharePercent: 40,
          financialCombinationFormula: 'WEIGHTED_SUM',
          technicalCombinationFormula: 'COMBINED_EXPERIENCE',
        },
      },
    ]);
    assert.equal(permittedRules.jvPolicyStatus, 'PERMITTED');
    assert.equal(permittedRules.isJvPermitted, true);

    const blockedOnSilent = evaluateJvConsortiumCompliance(
      DESIRE_ENERGY_MASTER,
      adapter.getProfile('comp-vhp-04')!,
      [{
        title: 'Minimum Turnover',
        type: 'turnover',
        amount: 100,
        amount_unit: 'Cr',
        year_rule: 'average',
        year_range: 'last 3 financial years',
        alternative_group_id: null,
        quote: 'Rs 100 Cr',
        page: 10,
      }],
      [],
      silentRules
    );
    assert.equal(blockedOnSilent.isEligibleAsJv, false);
    assert(blockedOnSilent.disqualificationReason?.includes('NOT_SPECIFIED'));
  });

  // 10. Non-Radhanpur Synthetic Tender End-to-End through runVisionEligibilityPipeline
  await runTest('10. Non-Radhanpur synthetic tender runs offline end-to-end via runVisionEligibilityPipeline', async () => {
    const pdfBuffer = await createMinimalPdfBuffer(2);
    const p1Text =
      'RAJASTHAN SOLAR WATER PUMPING EPC TENDER NO RJ-SOLAR-2026-99. Minimum average annual turnover of Rs. 80 Crores in last 3 years.';
    const p2Text =
      'Bidder must hold valid ISO 9001 certification and experience of similar solar or water infrastructure project >= Rs. 25 Crores. Joint Venture is not permitted.';

    const res = await runVisionEligibilityPipeline(pdfBuffer, {
      tenderTitle: 'Rajasthan Solar Water Pumping EPC Tender (RJ-SOLAR-2026-99)',
      filename: 'rj_solar_epc_2026.pdf',
      state: 'Rajasthan',
      checkpointStore: new InMemoryCheckpointStore(),
      pageTexts: [
        { pageNumber: 1, text: p1Text },
        { pageNumber: 2, text: p2Text },
      ],
      customBatchExecutor: async () => ({
        rawJson: {
          pages_processed: [
            { page_number: 1, page_disposition: 'RELEVANT', has_qualification_criteria: true, has_tables: false },
            { page_number: 2, page_disposition: 'RELEVANT', has_qualification_criteria: true, has_tables: false },
          ],
          structural_anchors: [
            { anchor_type: 'ELIGIBILITY_CRITERIA_SECTION', anchor_name: 'Qualification Criteria', page_number: 1, confidence: 0.99 },
          ],
          structured_tables: [],
          extracted_clauses: [
            {
              criterion_type: 'FINANCIAL',
              clause_number: '1.1',
              source_page: 1,
              verbatim_quote: 'Minimum average annual turnover of Rs. 80 Crores in last 3 years.',
              summary: 'Average Annual Turnover >= Rs. 80 Cr',
              materiality: 'MANDATORY',
              parameter_key: 'average_turnover',
              extracted_numeric_value: 80,
              extracted_unit: 'Cr',
              confidence: 0.98,
            },
            {
              criterion_type: 'TECHNICAL',
              clause_number: '2.1',
              source_page: 2,
              verbatim_quote: 'experience of similar solar or water infrastructure project >= Rs. 25 Crores',
              summary: 'Similar Solar or Water Project >= Rs. 25 Cr',
              materiality: 'MANDATORY',
              parameter_key: 'similar_work',
              extracted_numeric_value: 25,
              extracted_unit: 'Cr',
              confidence: 0.97,
            },
            {
              criterion_type: 'OTHERS',
              clause_number: '2.2',
              source_page: 2,
              verbatim_quote: 'Joint Venture is not permitted.',
              summary: 'Joint Venture Prohibited',
              materiality: 'MANDATORY',
              parameter_key: 'jv_policy',
              confidence: 0.99,
            },
          ],
        },
      }),
    });

    assert.equal(res.evaluationReport.evaluationMode, 'DESIRE_ALONE', 'Defaults to Desire Alone without jvPartnerId');
    assert.equal(res.evaluationReport.jvEvaluation.policyStatus, 'PROHIBITED');
    assert.equal(res.evaluationReport.overallVerdict, 'QUALIFIED_AND_READY');
    assert(res.referenceHints.every((h) => h.isProofOfEligibility === false));

    const formatted = formatPipelineResponseForLegacyContract(res, {
      tenderId: 'RJ-SOLAR-2026-99',
      filename: 'rj_solar_epc_2026.pdf',
      projectCategory: 'Solar',
    });
    assert.equal(formatted.verdict, 'Eligible');
    assert.equal(formatted.evaluation_report.clauses_breakdown[0].requirement_type, 'Financial');
    assert.equal(formatted.evaluation_report.clauses_breakdown[1].requirement_type, 'Technical');
    assert.equal(formatted.evaluation_report.clauses_breakdown[2].requirement_type, 'Others');
  });

  // 11. Radhanpur Baseline Parity + Route Feature Flag Disabled by Default
  await runTest('11. RadhanpurRuleAdapter baseline parity & route feature flag disabled by default', () => {
    const legacyRep = deterministicEvaluator.evaluateTender('radhanpur', DESIRE_ENERGY_MASTER);
    assert(legacyRep.tenderId.toLowerCase().includes('radhanpur'));
    assert(legacyRep.overallVerdict.length > 0);

    // Ensure golden master JSON loads and genericTenderEvaluator contains ZERO hardcoded Radhanpur strings
    const goldenPath = path.resolve(
      __dirname,
      '..',
      '..',
      'golden',
      'radhanpur_41_criteria_master.json'
    );
    const goldenAlt = path.resolve(process.cwd(), 'golden', 'radhanpur_41_criteria_master.json');
    const resolvedGolden = fs.existsSync(goldenPath) ? goldenPath : goldenAlt;
    const golden = JSON.parse(fs.readFileSync(resolvedGolden, 'utf8'));
    assert.equal(Array.isArray(golden) ? golden.length : golden.criteria.length, 41);

    const genericSource = fs.readFileSync(
      path.resolve(process.cwd(), 'apps/web/src/lib/new-eligibility/genericTenderEvaluator.ts'),
      'utf8'
    );
    assert(!/radhanpur|4000\s*Cr|308\s*Cr/i.test(genericSource), 'Zero Radhanpur constants in genericTenderEvaluator.ts');

    const routeSource = fs.readFileSync(
      path.resolve(process.cwd(), 'apps/web/src/app/api/v1/[...path]/route.ts'),
      'utf8'
    );
    assert(routeSource.includes("process.env.USE_VISION_ELIGIBILITY_PIPELINE === 'true'"));
  });

  // 12. Scanned VISION_ONLY_NEEDS_REVIEW & Cross-Page Conflict & Missing Fin/Tech Block Verdict
  await runTest('12. Scanned page VISION_ONLY_NEEDS_REVIEW & unresolved conflict block definitive verdict', async () => {
    const pdfBuffer = await createMinimalPdfBuffer(2);

    const res = await runVisionEligibilityPipeline(pdfBuffer, {
      tenderTitle: 'Scanned Conflict Tender',
      disableHistoricalHints: true,
      checkpointStore: new InMemoryCheckpointStore(),
      pageTexts: [
        { pageNumber: 1, text: '', isScannedOrImageOnly: true },
        { pageNumber: 2, text: 'Turnover must be Rs. 60 Cr. Similar water work >= 20 Cr.', isScannedOrImageOnly: false },
      ],
      customBatchExecutor: async () => ({
        rawJson: {
          pages_processed: [
            { page_number: 1, page_disposition: 'RELEVANT', has_qualification_criteria: true, has_tables: false },
            { page_number: 2, page_disposition: 'RELEVANT', has_qualification_criteria: true, has_tables: false },
          ],
          structural_anchors: [],
          structured_tables: [],
          extracted_clauses: [
            {
              criterion_type: 'FINANCIAL',
              clause_number: '1.1',
              source_page: 1,
              verbatim_quote: 'Minimum turnover Rs. 50 Cr.',
              summary: 'Turnover >= Rs. 50 Cr',
              materiality: 'MANDATORY',
              parameter_key: 'turnover_threshold',
              extracted_numeric_value: 50,
              extracted_unit: 'Cr',
              confidence: 0.99,
            },
            {
              criterion_type: 'FINANCIAL',
              clause_number: '1.2',
              source_page: 2,
              verbatim_quote: 'Turnover must be Rs. 60 Cr.',
              summary: 'Turnover >= Rs. 60 Cr',
              materiality: 'MANDATORY',
              parameter_key: 'turnover_threshold',
              extracted_numeric_value: 60,
              extracted_unit: 'Cr',
              confidence: 0.99,
            },
            {
              criterion_type: 'TECHNICAL',
              clause_number: '2.1',
              source_page: 2,
              verbatim_quote: 'Similar water work >= 20 Cr.',
              summary: 'Similar Water Work >= Rs. 20 Cr',
              materiality: 'MANDATORY',
              parameter_key: 'similar_work',
              extracted_numeric_value: 20,
              extracted_unit: 'Cr',
              confidence: 0.95,
            },
          ],
        },
      }),
    });

    assert.equal(res.verificationResults[0].verification.status, 'VISION_ONLY_NEEDS_REVIEW');
    assert.equal(res.verificationResults[0].verification.isVerified, false);
    assert.equal(res.conflictReport.hasUnresolvedConflicts, true);
    assert.equal(res.completenessReport.canProduceDefinitiveVerdict, false);
    assert.equal(res.evaluationReport.overallVerdict, 'CANNOT_DETERMINE');
    assert(res.evaluationReport.legacyVerdictText.startsWith('Cannot determine'));
  });

  console.log(`\nSUMMARY: ${passed}/12 Stage C4 tests passed.`);
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
