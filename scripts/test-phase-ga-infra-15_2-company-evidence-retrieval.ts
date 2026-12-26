/**
 * Phase GA-Infra-15.2 — Universal Company Evidence Retrieval & Deterministic Evaluation Suite
 *
 * Covers all 40 mandatory scenarios across:
 *  - Retrieval (1-10)
 *  - Deterministic Evaluation & Shortfall (11-24)
 *  - Multi-Company Isolation & JV Rules (25-33)
 *  - Output Correctness & Completeness Ledger Integrity (34-40)
 *
 * Strictly isolated fixtures; zero DB/storage writes; zero Gemini API calls.
 */

import assert from 'node:assert/strict';

import {
  ALL_CANNOT_CHECK_REASON_CODES,
  buildCannotCheckExplanation,
  calculateDeterministicShortfall,
  classifyCannotCheckReasonCode,
  retrieveCompanyEvidenceForCriterion,
} from '../apps/web/src/lib/new-eligibility/companyEvidenceRetriever';
import {
  buildGenericTenderSpecFromVerifiedExtraction,
  evaluateGenericTender,
  type GenericTenderSpec,
} from '../apps/web/src/lib/new-eligibility/genericTenderEvaluator';
import {
  mapPublicCompanyRowToKnowledgeBundle,
  type PublicCompanyDbRow,
} from '../apps/web/src/lib/new-eligibility/publicCompaniesKnowledgeAdapter';
import {
  GA_INFRA_FINANCIAL_STATEMENTS,
  GA_INFRA_PROPOSED_PUBLIC_COMPANIES_ROWS,
} from '../apps/web/src/lib/new-eligibility/gaInfraProfile';
import {
  defaultCompanyKnowledgeAdapter,
  type VerifiedCompanyKnowledgeBundle,
} from '../apps/web/src/lib/new-eligibility/verifiedCompanyKnowledge';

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

function makeSimpleSpec(
  financialRules: GenericTenderSpec['financialRules'],
  jvOverrides?: Partial<GenericTenderSpec['jvPolicy']>
): GenericTenderSpec {
  return {
    tenderTitle: 'GA-Infra-15.2 Generic Evaluation Fixture',
    estimatedCostCr: 400,
    evaluationDateIso: '2026-12-24',
    financialRules,
    technicalRules: [],
    otherRules: [],
    jvPolicy: {
      status: 'PERMITTED',
      reason: 'JV permitted in test fixture',
      financialFormula: 'PROPORTIONATE_SHARE',
      technicalFormula: 'ANY_ONE_MEMBER',
      ...jvOverrides,
    },
  };
}

async function main() {
  console.log('\n=== Phase GA-Infra-15.2: Universal Company Evidence Retrieval & Deterministic Evaluation (40 Scenarios) ===\n');

  const desireBundle = defaultCompanyKnowledgeAdapter.retrieveVerifiedKnowledge('comp-desire-01', {
    evaluationDate: '2026-12-24',
  })!;

  const gaDbRow: PublicCompanyDbRow = {
    ...GA_INFRA_PROPOSED_PUBLIC_COMPANIES_ROWS[0],
    financials: {
      year_wise_statements: GA_INFRA_FINANCIAL_STATEMENTS,
      solvency_certificate: GA_INFRA_PROPOSED_PUBLIC_COMPANIES_ROWS[0].solvency_certificate,
    },
    uploaded_documents: ['CA Certiifcate_2025-26.pdf', 'solvency certificate.pdf'],
  };
  const gaBundle = mapPublicCompanyRowToKnowledgeBundle(gaDbRow, { evaluationDate: '2026-12-24' });

  const thirdCompanyRow: PublicCompanyDbRow = {
    id: 'comp-future-epc-03',
    name: 'FUTURE WATER INFRASTRUCTURE EPC LTD',
    type: 'Primary Bidder',
    annual_turnover: {
      'FY 2023-24': { value_cr: 180.5, construction_turnover_cr: 175.0, source: 'CA_Future.pdf', verified: true },
      'FY 2024-25': { value_cr: 210.0, construction_turnover_cr: 205.2, source: 'CA_Future.pdf', verified: true },
      'FY 2025-26': { value_cr: 245.5, construction_turnover_cr: 240.0, source: 'CA_Future.pdf', verified: true },
    },
    average_turnover: 212.0,
    net_worth: 92.4,
    solvency: 85.0,
    solvency_certificate: {
      bank_name: 'SBI',
      certificate_no: 'SBI/001',
      issue_date: '01/04/2026',
      amount_cr: 85.0,
      validity: 'Valid up to 31/03/2027',
      verified: true,
      source_file: 'SBI_Solvency.pdf',
    },
    credit_facilities: [
      {
        facility_type: 'UNUTILIZED_CREDIT_LIMIT',
        bank_name: 'SBI',
        certificate_no: 'SBI/CF/01',
        issue_date: '01/04/2026',
        sanctioned_amount_cr: 60.0,
        unutilized_amount_cr: 42.5,
        validity: 'Valid up to 31/03/2027',
        verified: true,
        source_file: 'SBI_CF.pdf',
        source_page: 'Page 1',
      },
    ],
    financials: {
      year_wise_statements: [
        { financialYear: 'FY 2023-24', netWorthCr: 64.2, patLakhs: 1450, pbtLakhs: 1980, workingCapitalCr: 31.5, constructionTurnoverCr: 175.0, provenance: { sourceFile: 'CA_Future.pdf', sourcePage: 'Page 1', verificationStatus: 'VERIFIED' } },
        { financialYear: 'FY 2024-25', netWorthCr: 78.1, patLakhs: 1820, pbtLakhs: 2450, workingCapitalCr: 38.0, constructionTurnoverCr: 205.2, provenance: { sourceFile: 'CA_Future.pdf', sourcePage: 'Page 1', verificationStatus: 'VERIFIED' } },
        { financialYear: 'FY 2025-26', netWorthCr: 92.4, patLakhs: 2110, pbtLakhs: 2890, workingCapitalCr: 44.8, constructionTurnoverCr: 240.0, provenance: { sourceFile: 'CA_Future.pdf', sourcePage: 'Page 1', verificationStatus: 'VERIFIED' } },
      ],
    },
    equipment_machinery: ['4 Excavators'],
    manpower_technical_staff: ['10 Civil Engineers'],
    uploaded_documents: ['Unindexed_1.pdf', 'Unindexed_2.pdf'],
  };
  const thirdBundle = mapPublicCompanyRowToKnowledgeBundle(thirdCompanyRow, { evaluationDate: '2026-12-24' });

  const partnerRow: PublicCompanyDbRow = {
    id: 'comp-partner-alpha',
    name: 'ALPHA HYDRO PARTNER LTD',
    type: 'JV Partner',
    financials: {
      year_wise_statements: [
        { financialYear: 'FY 2025-26', netWorthCr: 40.0, patLakhs: 950, pbtLakhs: 1300, workingCapitalCr: 45.0, constructionTurnoverCr: 150.0, provenance: { sourceFile: 'CA_Alpha.pdf', sourcePage: 'Page 1', verificationStatus: 'VERIFIED' } },
      ],
    },
    annual_turnover: {
      'FY 2025-26': { value_cr: 160.0, construction_turnover_cr: 150.0, source: 'CA_Alpha.pdf', verified: true },
    },
    average_turnover: 160.0,
    net_worth: 40.0,
  };
  const partnerBundle = mapPublicCompanyRowToKnowledgeBundle(partnerRow, { evaluationDate: '2026-12-24' });

  // ─── RETRIEVAL TESTS (1-10) ────────────────────────────────────────────────

  await test('1. Multiple relevant records across financial years retrieved completely', () => {
    const res = retrieveCompanyEvidenceForCriterion({
      authorizedCompanyId: gaBundle.companyId,
      criterionId: 'RET_1',
      categories: ['FINANCIAL'],
      financialMetrics: ['PROFIT_AFTER_TAX'],
      leadBundle: gaBundle,
    });
    assert.equal(res.verifiedRecords.length, 7, 'All 7 FY PAT records must be retrieved');
    assert.equal(res.ledger.structuredRetrievalComplete, true);
  });

  await test('2. Multiple categories of evidence retrieved for one criterion', () => {
    const res = retrieveCompanyEvidenceForCriterion({
      authorizedCompanyId: thirdBundle.companyId,
      criterionId: 'RET_2',
      categories: ['CREDIT_FACILITY', 'SOLVENCY', 'EQUIPMENT', 'PERSONNEL'],
      leadBundle: thirdBundle,
    });
    assert.ok(res.ledger.searchedEvidenceCategories.length === 4);
    assert.ok(res.records.some((r) => r.record.category === 'CREDIT_FACILITY'));
    assert.ok(res.records.some((r) => r.record.category === 'SOLVENCY'));
    assert.ok(res.records.some((r) => r.record.category === 'EQUIPMENT'));
    assert.ok(res.records.some((r) => r.record.category === 'PERSONNEL'));
  });

  await test('3. No arbitrary top-K truncation across large structured record sets', () => {
    const manyProjects = Array.from({ length: 25 }, (_, i) => ({
      ...gaBundle.similarWorks[0],
      recordId: `BULK_PRJ_${i + 1}`,
      projectId: `BULK-${i + 1}`,
      projectName: `Bulk Project ${i + 1}`,
    }));
    const bigBundle: VerifiedCompanyKnowledgeBundle = { ...gaBundle, similarWorks: manyProjects };
    const res = retrieveCompanyEvidenceForCriterion({
      authorizedCompanyId: bigBundle.companyId,
      criterionId: 'RET_3',
      categories: ['SIMILAR_WORK'],
      leadBundle: bigBundle,
    });
    assert.equal(res.records.length, 25, 'All 25 structured records must be retrieved without top-K cutoff');
  });

  await test('4. Exact duplicate records are deduplicated without losing distinct records', () => {
    const dupBundle: VerifiedCompanyKnowledgeBundle = {
      ...thirdBundle,
      financials: {
        ...thirdBundle.financials,
        profitAfterTaxRecords: [
          ...(thirdBundle.financials.profitAfterTaxRecords || []),
          ...(thirdBundle.financials.profitAfterTaxRecords || []),
        ],
      },
    };
    const res = retrieveCompanyEvidenceForCriterion({
      authorizedCompanyId: dupBundle.companyId,
      criterionId: 'RET_4',
      categories: ['FINANCIAL'],
      financialMetrics: ['PROFIT_AFTER_TAX'],
      leadBundle: dupBundle,
    });
    assert.equal(res.records.length, 3, 'Duplicate identical PAT records must be deduplicated');
    assert.equal(res.conflicts.length, 0);
  });

  await test('5. Conflicting verified records for same FY are preserved and flagged as conflicts', () => {
    const basePat = (thirdBundle.financials.profitAfterTaxRecords || [])[2];
    const conflictBundle: VerifiedCompanyKnowledgeBundle = {
      ...thirdBundle,
      financials: {
        ...thirdBundle.financials,
        profitAfterTaxRecords: [
          ...(thirdBundle.financials.profitAfterTaxRecords || []),
          { ...basePat, recordId: 'CONFLICT_PAT_2526', amountCr: 15.0, sourceDocument: 'Revised_CA.pdf' },
        ],
      },
    };
    const res = retrieveCompanyEvidenceForCriterion({
      authorizedCompanyId: conflictBundle.companyId,
      criterionId: 'RET_5',
      categories: ['FINANCIAL'],
      financialMetrics: ['PROFIT_AFTER_TAX'],
      leadBundle: conflictBundle,
    });
    assert.equal(res.conflicts.length, 1);
    assert.equal(res.ledger.conflictingRecordsFound, 1);
  });

  await test('6. Missing structured fields reflected accurately in ledger (0 verified records)', () => {
    const res = retrieveCompanyEvidenceForCriterion({
      authorizedCompanyId: gaBundle.companyId,
      criterionId: 'RET_6',
      categories: ['CREDIT_FACILITY'],
      leadBundle: gaBundle,
    });
    assert.equal(res.verifiedRecords.length, 0);
    assert.equal(res.ledger.relevantRecordsFound, 0);
  });

  await test('7. Filename-only document inventory is never treated as searched or complete document retrieval', () => {
    const res = retrieveCompanyEvidenceForCriterion({
      authorizedCompanyId: gaBundle.companyId,
      criterionId: 'RET_7',
      categories: ['FINANCIAL'],
      leadBundle: gaBundle,
    });
    assert.equal(res.ledger.relevantDocumentsInventoried, 2);
    assert.equal(res.ledger.documentsActuallyInspected, 0);
    assert.equal(res.ledger.documentsNotIndexed, 2);
    assert.equal(res.ledger.documentRetrievalComplete, false);
  });

  await test('8. Unindexed documents are counted separately and surfaced in ledger limitations', () => {
    const res = retrieveCompanyEvidenceForCriterion({
      authorizedCompanyId: thirdBundle.companyId,
      criterionId: 'RET_8',
      categories: ['EQUIPMENT'],
      leadBundle: thirdBundle,
    });
    assert.equal(res.ledger.documentsNotIndexed, 2);
    assert.ok(res.ledger.limitations.some((l) => /not indexed/i.test(l)));
  });

  await test('9. Extraction failures in document inventory are tracked explicitly in ledger', () => {
    const failedDocBundle: VerifiedCompanyKnowledgeBundle = {
      ...thirdBundle,
      documentInventory: [
        {
          documentId: 'DOC_FAIL_1',
          companyId: thirdBundle.companyId,
          fileName: 'Corrupted_CA.pdf',
          category: 'FINANCIAL',
          sourceOrigin: 'UPLOADED_DOCUMENTS_METADATA',
          extractionStatus: 'FAILED',
          indexingStatus: 'NOT_INDEXED',
          verificationStatus: 'UNVERIFIED',
          isFilenameOnly: false,
        },
      ],
    };
    const res = retrieveCompanyEvidenceForCriterion({
      authorizedCompanyId: failedDocBundle.companyId,
      criterionId: 'RET_9',
      categories: ['FINANCIAL'],
      leadBundle: failedDocBundle,
    });
    assert.equal(res.ledger.extractionFailures, 1);
    assert.equal(res.ledger.documentRetrievalComplete, false);
    assert.ok(res.ledger.limitations.some((l) => /failed content extraction/i.test(l)));
  });

  await test('10. Incomplete retrieval when bundle companyId mismatches authorizedCompanyId fails closed', () => {
    const res = retrieveCompanyEvidenceForCriterion({
      authorizedCompanyId: 'comp-other-unauthorized',
      criterionId: 'RET_10',
      categories: ['FINANCIAL'],
      leadBundle: gaBundle,
    });
    assert.equal(res.records.length, 0);
    assert.equal(res.ledger.structuredRetrievalComplete, false);
    assert.equal(res.ledger.documentRetrievalComplete, false);
  });

  // ─── EVALUATION TESTS (11-24) ──────────────────────────────────────────────

  await test('11. Verified PAT meets requirement (GA Infra 3 of last 5 FYs positive PAT -> PASS)', () => {
    const spec = buildGenericTenderSpecFromVerifiedExtraction({
      tenderTitle: 'PAT Positive Test',
      estimatedCostCr: 438.7458,
      verifiedCriteria: [
        {
          criterionId: 'PAT_PASS',
          clauseNumber: '3.I',
          criterionType: 'FINANCIAL',
          parameterKey: 'financial_stability',
          sourcePage: 101,
          summary: 'Bidder must be profit making in at least 3 financial years out of the last 5 financial years.',
          verbatimQuote: 'Bidder must have made net profit in at least 3 financial years out of the last 5 financial years.',
          verificationStatus: 'VERIFIED',
          isVerified: true,
        },
      ],
    });
    const rep = evaluateGenericTender(spec, gaBundle);
    const it = rep.sections.Financial.find((x) => x.ruleId === 'PAT_PASS')!;
    assert.equal(it.status, 'PASS');
    assert.equal(it.companyEvidenceRefs.length, 5);
  });

  await test('12. Verified PAT below monetary threshold -> FAIL with exact shortfall', () => {
    const spec = makeSimpleSpec([
      {
        ruleId: 'PAT_FAIL',
        title: 'Minimum PAT >= ₹80 Cr in FY 2025-26',
        ruleKind: 'PROFIT_AFTER_TAX',
        requiredAmountCr: 80,
        targetFinancialYear: 'FY 2025-26',
        sourcePage: 10,
        verbatimQuote: 'Minimum Profit After Tax (PAT) of ₹80 Cr in FY 2025-26.',
        evidenceVerified: true,
      },
    ]);
    const rep = evaluateGenericTender(spec, gaBundle);
    const it = rep.sections.Financial[0];
    assert.equal(it.status, 'FAIL');
    assert.equal(it.shortfall?.isCalculable, true);
    assert.equal(it.shortfall?.verifiedValue, 62.08);
    assert.equal(it.shortfall?.shortfallAmount, 17.92);
  });

  await test('13. Verified PBT meets requirement (and never substitutes PAT)', () => {
    const spec = makeSimpleSpec([
      {
        ruleId: 'PBT_PASS',
        title: 'Minimum PBT >= ₹80 Cr in FY 2025-26',
        ruleKind: 'PROFIT_BEFORE_TAX',
        requiredAmountCr: 80,
        targetFinancialYear: 'FY 2025-26',
        sourcePage: 10,
        verbatimQuote: 'Minimum Profit Before Tax (PBT) of ₹80 Cr in FY 2025-26.',
        evidenceVerified: true,
      },
    ]);
    const rep = evaluateGenericTender(spec, gaBundle);
    const it = rep.sections.Financial[0];
    assert.equal(it.status, 'PASS');
    assert.equal(it.shortfall?.verifiedValue, 85.38);
    assert.equal(it.shortfall?.excessAmount, 5.38);
  });

  await test('14. Verified Working Capital meets requirement (GA Infra FY 2025-26 = ₹309.85 Cr >= ₹100 Cr -> PASS)', () => {
    const spec = makeSimpleSpec([
      {
        ruleId: 'WC_PASS',
        title: 'Minimum Net Working Capital >= ₹100 Cr',
        ruleKind: 'NET_WORKING_CAPITAL',
        requiredAmountCr: 100,
        targetFinancialYear: 'FY 2025-26',
        sourcePage: 12,
        verbatimQuote: 'Minimum Net Working Capital of ₹100 Cr in FY 2025-26.',
        evidenceVerified: true,
      },
    ]);
    const rep = evaluateGenericTender(spec, gaBundle);
    const it = rep.sections.Financial[0];
    assert.equal(it.status, 'PASS');
    assert.equal(it.shortfall?.verifiedValue, 309.85);
    assert.equal(it.shortfall?.shortfallAmount, 0);
  });

  await test('15. Working Capital below requirement -> FAIL with exact shortfall (and solvency is NOT substituted)', () => {
    const spec = makeSimpleSpec([
      {
        ruleId: 'WC_FAIL',
        title: 'Minimum Net Working Capital >= ₹100 Cr',
        ruleKind: 'NET_WORKING_CAPITAL',
        requiredAmountCr: 100,
        targetFinancialYear: 'FY 2025-26',
        sourcePage: 12,
        verbatimQuote: 'Minimum Net Working Capital of ₹100 Cr.',
        evidenceVerified: true,
      },
    ]);
    const rep = evaluateGenericTender(spec, thirdBundle);
    const it = rep.sections.Financial[0];
    assert.equal(it.status, 'FAIL');
    assert.equal(it.shortfall?.isCalculable, true);
    assert.equal(it.shortfall?.verifiedValue, 44.8);
    assert.equal(it.shortfall?.shortfallAmount, 55.2);
  });

  await test('16. Construction Turnover shortfall (Req ₹500 Cr vs Verified ₹393.16 Cr in FY 2021-22 -> Shortfall ₹106.84 Cr)', () => {
    const spec = makeSimpleSpec([
      {
        ruleId: 'CT_SHORTFALL',
        title: 'Minimum Construction Turnover >= ₹500 Cr in FY 2021-22',
        ruleKind: 'CONSTRUCTION_TURNOVER',
        requiredAmountCr: 500,
        targetFinancialYear: 'FY 2021-22',
        sourcePage: 15,
        verbatimQuote: 'Minimum construction turnover of ₹500 Cr in FY 2021-22.',
        evidenceVerified: true,
      },
    ]);
    const rep = evaluateGenericTender(spec, gaBundle);
    const it = rep.sections.Financial[0];
    assert.equal(it.status, 'FAIL');
    assert.equal(it.shortfall?.isCalculable, true);
    assert.equal(it.shortfall?.requiredValue, 500);
    assert.equal(it.shortfall?.verifiedValue, 393.16);
    assert.equal(it.shortfall?.shortfallAmount, 106.84);
  });

  await test('17. Lakhs-to-Crores conversion occurs exactly once (39316.47 Lakhs === 393.16 Cr)', () => {
    const sf = calculateDeterministicShortfall({
      metricKey: 'CONSTRUCTION_TURNOVER',
      evidenceMetricKey: 'CONSTRUCTION_TURNOVER',
      requiredValue: 500,
      requiredUnit: 'Cr',
      verifiedValue: 39316.47,
      verifiedUnit: 'Lakhs',
      isVerified: true,
    });
    assert.equal(sf.isCalculable, true);
    assert.equal(sf.verifiedValue, 393.16);
    assert.equal(sf.shortfallAmount, 106.84);
    assert.equal(sf.unit, 'Cr');
  });

  await test('18. Missing target financial year returns CANNOT_CHECK (never substitutes another FY)', () => {
    const spec = makeSimpleSpec([
      {
        ruleId: 'PAT_MISSING_FY',
        title: 'Minimum PAT >= ₹10 Cr in FY 2026-27',
        ruleKind: 'PROFIT_AFTER_TAX',
        requiredAmountCr: 10,
        targetFinancialYear: 'FY 2026-27',
        sourcePage: 10,
        verbatimQuote: 'Minimum PAT >= ₹10 Cr in FY 2026-27.',
        evidenceVerified: true,
      },
    ]);
    const rep = evaluateGenericTender(spec, gaBundle);
    const it = rep.sections.Financial[0];
    assert.equal(it.status, 'CANNOT_CHECK');
    assert.equal(it.cannotCheckReasonCode, 'REQUIRED_FIELD_MISSING');
  });

  await test('19. Consecutive financial-year requirement detects FY gap -> CANNOT_CHECK', () => {
    const gapBundle: VerifiedCompanyKnowledgeBundle = {
      ...thirdBundle,
      financials: {
        ...thirdBundle.financials,
        profitAfterTaxRecords: [
          (thirdBundle.financials.profitAfterTaxRecords || [])[0], // FY 2023-24
          (thirdBundle.financials.profitAfterTaxRecords || [])[2], // FY 2025-26 (gap at FY 2024-25!)
        ],
      },
    };
    const spec = makeSimpleSpec([
      {
        ruleId: 'PAT_CONSEC',
        title: 'Positive PAT for 2 consecutive financial years',
        ruleKind: 'PROFIT_AFTER_TAX',
        requiredAmountCr: null,
        requiredYearsCount: 2,
        requireConsecutiveYears: true,
        sourcePage: 11,
        verbatimQuote: 'Positive Profit After Tax for 2 consecutive financial years.',
        evidenceVerified: true,
      },
    ]);
    const rep = evaluateGenericTender(spec, gapBundle);
    const it = rep.sections.Financial[0];
    assert.equal(it.status, 'CANNOT_CHECK');
    assert.equal(it.cannotCheckReasonCode, 'REQUIRED_FIELD_MISSING');
  });

  await test('20. Expired certificate returns CANNOT_CHECK with CERTIFICATE_EXPIRED (never PASS)', () => {
    const expBundle: VerifiedCompanyKnowledgeBundle = {
      ...thirdBundle,
      creditFacilities: [
        {
          ...(thirdBundle.creditFacilities || [])[0],
          isVerified: false,
          isExpired: true,
          verificationStatus: 'EXPIRED',
        },
      ],
    };
    const spec = makeSimpleSpec([
      {
        ruleId: 'CF_EXP',
        title: 'Unutilized credit facilities >= ₹30 Cr',
        ruleKind: 'CREDIT_FACILITY',
        requiredAmountCr: 30,
        sourcePage: 14,
        verbatimQuote: 'Unutilized credit facilities >= ₹30 Cr.',
        evidenceVerified: true,
      },
    ]);
    const rep = evaluateGenericTender(spec, expBundle);
    const it = rep.sections.Financial[0];
    assert.equal(it.status, 'CANNOT_CHECK');
    assert.equal(it.cannotCheckReasonCode, 'CERTIFICATE_EXPIRED');
    assert.equal(it.shortfall?.isCalculable, false);
  });

  await test('21. Unverified evidence returns CANNOT_CHECK with EVIDENCE_UNVERIFIED (never PASS or shortfall)', () => {
    const unvBundle: VerifiedCompanyKnowledgeBundle = {
      ...thirdBundle,
      financials: {
        ...thirdBundle.financials,
        workingCapitalRecords: (thirdBundle.financials.workingCapitalRecords || []).map((r) => ({
          ...r,
          isVerified: false,
          verificationStatus: 'UNVERIFIED',
        })),
      },
    };
    const spec = makeSimpleSpec([
      {
        ruleId: 'WC_UNV',
        title: 'Working Capital >= ₹30 Cr',
        ruleKind: 'NET_WORKING_CAPITAL',
        requiredAmountCr: 30,
        sourcePage: 14,
        verbatimQuote: 'Minimum Net Working Capital of ₹30 Cr.',
        evidenceVerified: true,
      },
    ]);
    const rep = evaluateGenericTender(spec, unvBundle);
    const it = rep.sections.Financial[0];
    assert.equal(it.status, 'CANNOT_CHECK');
    assert.equal(it.cannotCheckReasonCode, 'EVIDENCE_UNVERIFIED');
    assert.equal(it.shortfall?.isCalculable, false);
  });

  await test('22. General solvency (₹475.11 Cr) must NOT satisfy unutilized credit-facility requirement (₹50 Cr)', () => {
    const spec = makeSimpleSpec([
      {
        ruleId: 'CF_NO_SOLV',
        title: 'Unutilized credit facility >= ₹50 Cr',
        ruleKind: 'CREDIT_FACILITY',
        requiredAmountCr: 50,
        sourcePage: 14,
        verbatimQuote: 'Unutilized credit facility of minimum ₹50 Cr.',
        evidenceVerified: true,
      },
    ]);
    const rep = evaluateGenericTender(spec, gaBundle);
    const it = rep.sections.Financial[0];
    assert.equal(it.status, 'CANNOT_CHECK');
    assert.equal(it.cannotCheckReasonCode, 'DOCUMENT_NOT_FOUND');
    assert.ok(/solvency/i.test(it.reasoning) && /unutilized credit/i.test(it.reasoning));
  });

  await test('23. Missing credit facility must NOT produce an invented numerical shortfall', () => {
    const spec = makeSimpleSpec([
      {
        ruleId: 'CF_NO_SF',
        title: 'Unutilized credit facility >= ₹50 Cr',
        ruleKind: 'CREDIT_FACILITY',
        requiredAmountCr: 50,
        sourcePage: 14,
        verbatimQuote: 'Unutilized credit facility of minimum ₹50 Cr.',
        evidenceVerified: true,
      },
    ]);
    const rep = evaluateGenericTender(spec, gaBundle);
    const it = rep.sections.Financial[0];
    assert.equal(it.shortfall?.isCalculable, false);
    assert.equal(it.shortfall?.shortfallAmount, null);
  });

  await test('24. Source conflict on verified PAT must NOT silently produce PASS -> CANNOT_CHECK (SOURCE_CONFLICT)', () => {
    const basePat = (thirdBundle.financials.profitAfterTaxRecords || [])[2];
    const conflictBundle: VerifiedCompanyKnowledgeBundle = {
      ...thirdBundle,
      financials: {
        ...thirdBundle.financials,
        profitAfterTaxRecords: [
          ...(thirdBundle.financials.profitAfterTaxRecords || []),
          { ...basePat, recordId: 'CONFLICT_PAT_2', amountCr: 5.0, sourceDocument: 'Alt_CA.pdf' },
        ],
      },
    };
    const spec = makeSimpleSpec([
      {
        ruleId: 'PAT_CONFLICT',
        title: 'Minimum PAT >= ₹10 Cr in FY 2025-26',
        ruleKind: 'PROFIT_AFTER_TAX',
        requiredAmountCr: 10,
        targetFinancialYear: 'FY 2025-26',
        sourcePage: 10,
        verbatimQuote: 'Minimum PAT >= ₹10 Cr in FY 2025-26.',
        evidenceVerified: true,
      },
    ]);
    const rep = evaluateGenericTender(spec, conflictBundle);
    const it = rep.sections.Financial[0];
    assert.equal(it.status, 'CANNOT_CHECK');
    assert.equal(it.cannotCheckReasonCode, 'SOURCE_CONFLICT');
    assert.equal(it.shortfall?.isCalculable, false);
  });

  // ─── MULTI-COMPANY AND JV TESTS (25-33) ────────────────────────────────────

  await test('25. Desire Energy data isolation (no GA Infra or 3rd company records in ledger)', () => {
    const res = retrieveCompanyEvidenceForCriterion({
      authorizedCompanyId: desireBundle.companyId,
      criterionId: 'ISO_DESIRE',
      categories: ['FINANCIAL', 'SOLVENCY'],
      leadBundle: desireBundle,
    });
    assert.equal(res.ledger.companyId, 'comp-desire-01');
    assert.ok(res.records.every((r) => r.ownerCompanyId === 'comp-desire-01'));
  });

  await test('26. GA Infra data isolation (no Desire Energy or 3rd company records)', () => {
    const res = retrieveCompanyEvidenceForCriterion({
      authorizedCompanyId: gaBundle.companyId,
      criterionId: 'ISO_GA',
      categories: ['FINANCIAL', 'SOLVENCY'],
      leadBundle: gaBundle,
    });
    assert.equal(res.ledger.companyId, 'comp-ga-infra-01');
    assert.ok(res.records.every((r) => r.ownerCompanyId === 'comp-ga-infra-01'));
  });

  await test('27. Third registered company data isolation (evaluates own verified credit facility ₹42.5 Cr)', () => {
    const spec = makeSimpleSpec([
      {
        ruleId: 'CF_THIRD',
        title: 'Unutilized credit facility >= ₹40 Cr',
        ruleKind: 'CREDIT_FACILITY',
        requiredAmountCr: 40,
        sourcePage: 14,
        verbatimQuote: 'Unutilized credit facility >= ₹40 Cr.',
        evidenceVerified: true,
      },
    ]);
    const rep = evaluateGenericTender(spec, thirdBundle);
    assert.equal(rep.sections.Financial[0].status, 'PASS');
    assert.equal(rep.sections.Financial[0].retrievalLedger?.companyId, 'comp-future-epc-03');
  });

  await test('28. Unauthorized company ID blocked by retriever isolation guard', () => {
    const res = retrieveCompanyEvidenceForCriterion({
      authorizedCompanyId: 'comp-rogue-999',
      criterionId: 'ISO_UNAUTH',
      categories: ['FINANCIAL'],
      leadBundle: thirdBundle,
    });
    assert.equal(res.records.length, 0);
    assert.equal(res.ledger.structuredRetrievalComplete, false);
  });

  await test('29. JV mode disabled excludes partner records even if partner bundle is passed', () => {
    const res = retrieveCompanyEvidenceForCriterion({
      authorizedCompanyId: thirdBundle.companyId,
      criterionId: 'JV_OFF',
      categories: ['FINANCIAL'],
      leadBundle: thirdBundle,
      partnerBundle,
      jvModeEnabled: false,
      jvPoolingPermitted: true,
    });
    assert.equal(res.partnerCompanyId, null);
    assert.ok(res.records.every((r) => r.ownerRole === 'LEAD'));
  });

  await test('30. JV mode enabled where tender permits pooling includes both Lead and Partner records', () => {
    const res = retrieveCompanyEvidenceForCriterion({
      authorizedCompanyId: thirdBundle.companyId,
      criterionId: 'JV_ON',
      categories: ['FINANCIAL'],
      financialMetrics: ['WORKING_CAPITAL'],
      leadBundle: thirdBundle,
      partnerBundle,
      jvModeEnabled: true,
      jvPoolingPermitted: true,
    });
    assert.equal(res.partnerCompanyId, partnerBundle.companyId);
    assert.ok(res.records.some((r) => r.ownerRole === 'PARTNER'));
  });

  await test('31. JV allocation calculation (60/40 proportionate working capital: Lead >= ₹42 Cr & Partner >= ₹28 Cr -> PASS)', () => {
    const spec = makeSimpleSpec([
      {
        ruleId: 'JV_WC_PROP',
        title: 'Working Capital >= ₹70 Cr',
        ruleKind: 'NET_WORKING_CAPITAL',
        requiredAmountCr: 70,
        sourcePage: 20,
        verbatimQuote: 'Minimum Net Working Capital ₹70 Cr.',
        evidenceVerified: true,
      },
    ]);
    const rep = evaluateGenericTender(spec, thirdBundle, {
      partnerKnowledge: partnerBundle,
      jvConfig: {
        financialRuleMode: 'PROPORTIONATE_PER_MEMBER',
        leadStakePct: 60,
        partnerStakePct: 40,
      },
    });
    // Lead 44.8 >= 42 (60% of 70), Partner 45.0 >= 28 (40% of 70) -> PASS!
    assert.equal(rep.sections.Financial[0].status, 'PASS');
  });

  await test('32. JV allocation missing/unverified returns CANNOT_CHECK with JV_ALLOCATION_UNVERIFIED', () => {
    const spec = makeSimpleSpec([
      {
        ruleId: 'JV_WC_NOSTAKES',
        title: 'Working Capital >= ₹70 Cr',
        ruleKind: 'NET_WORKING_CAPITAL',
        requiredAmountCr: 70,
        sourcePage: 20,
        verbatimQuote: 'Minimum Net Working Capital ₹70 Cr.',
        evidenceVerified: true,
      },
    ]);
    const rep = evaluateGenericTender(spec, thirdBundle, {
      partnerKnowledge: partnerBundle,
      jvConfig: { financialRuleMode: 'PROPORTIONATE_PER_MEMBER' },
    });
    assert.equal(rep.sections.Financial[0].status, 'CANNOT_CHECK');
    assert.equal(rep.sections.Financial[0].cannotCheckReasonCode, 'JV_ALLOCATION_UNVERIFIED');
  });

  await test('33. Tender prohibition on JV pooling excludes partner records completely', () => {
    const res = retrieveCompanyEvidenceForCriterion({
      authorizedCompanyId: thirdBundle.companyId,
      criterionId: 'JV_PROHIBITED',
      categories: ['FINANCIAL'],
      leadBundle: thirdBundle,
      partnerBundle,
      jvModeEnabled: true,
      jvPoolingPermitted: false,
    });
    assert.equal(res.partnerCompanyId, null);
    assert.ok(res.records.every((r) => r.ownerRole === 'LEAD'));
  });

  // ─── OUTPUT CORRECTNESS TESTS (34-40) ──────────────────────────────────────

  await test('34. Every CANNOT_CHECK item carries a valid typed CannotCheckReasonCode', () => {
    const spec = makeSimpleSpec([
      { ruleId: 'O1', title: 'Unutilized credit facility >= ₹50 Cr', ruleKind: 'CREDIT_FACILITY', requiredAmountCr: 50, sourcePage: 10, verbatimQuote: 'Unutilized credit facility >= ₹50 Cr', evidenceVerified: true },
      { ruleId: 'O2', title: 'Working Capital >= ₹50 Cr', ruleKind: 'NET_WORKING_CAPITAL', requiredAmountCr: 50, sourcePage: 11, verbatimQuote: 'Working capital >= ₹50 Cr', evidenceVerified: true },
      { ruleId: 'O3', title: 'Net Cash Accrual >= ₹50 Cr', ruleKind: 'NET_CASH_ACCRUAL', requiredAmountCr: 50, sourcePage: 12, verbatimQuote: 'Net cash accrual >= ₹50 Cr', evidenceVerified: true },
    ]);
    const rep = evaluateGenericTender(spec, desireBundle);
    for (const it of rep.sections.Financial) {
      assert.equal(it.status, 'CANNOT_CHECK');
      assert.ok(
        it.cannotCheckReasonCode && ALL_CANNOT_CHECK_REASON_CODES.includes(it.cannotCheckReasonCode),
        `Expected valid typed reason code on ${it.ruleId}, got ${it.cannotCheckReasonCode}`
      );
    }
  });

  await test('35. CANNOT_CHECK explanation is criterion-specific and actionable (never vague)', () => {
    const msg = buildCannotCheckExplanation({
      reasonCode: 'DOCUMENT_NOT_FOUND',
      requirementLabel: 'Unutilized credit facility >= ₹50 Cr',
      searchedCategories: ['CREDIT_FACILITY', 'SOLVENCY'],
      foundSummary: 'General bank solvency ₹475.11 Cr only',
      missingOrBlocker: 'Solvency cannot substitute for unutilized credit facility',
      requiredNextEvidence: 'Bank certificate confirming unutilized credit limit >= ₹50 Cr',
    });
    assert.ok(msg.includes('[DOCUMENT_NOT_FOUND]'));
    assert.ok(msg.includes('Next required evidence:'));
    assert.ok(!/^insufficient data\.?$/i.test(msg));
  });

  await test('36. Shortfall calculated ONLY when both values are verified and metrics are compatible', () => {
    const incompat = calculateDeterministicShortfall({
      metricKey: 'WORKING_CAPITAL',
      evidenceMetricKey: 'SOLVENCY',
      requiredValue: 100,
      requiredUnit: 'Cr',
      verifiedValue: 475.11,
      verifiedUnit: 'Cr',
      isVerified: true,
    });
    assert.equal(incompat.isCalculable, false);
    assert.equal(incompat.shortfallAmount, null);
    assert.ok(/incompatible/i.test(incompat.nonCalculableReason || ''));
  });

  await test('37. No false PASS from missing evidence (Desire Energy has no Working Capital -> CANNOT_CHECK, never PASS)', () => {
    const spec = makeSimpleSpec([
      { ruleId: 'NO_FP', title: 'Working Capital >= ₹10 Cr', ruleKind: 'NET_WORKING_CAPITAL', requiredAmountCr: 10, sourcePage: 11, verbatimQuote: 'Working capital >= ₹10 Cr', evidenceVerified: true },
    ]);
    const rep = evaluateGenericTender(spec, desireBundle);
    assert.notEqual(rep.sections.Financial[0].status, 'PASS');
    assert.equal(rep.sections.Financial[0].status, 'CANNOT_CHECK');
  });

  await test('38. No false FAIL from missing evidence (Desire Energy missing PAT -> CANNOT_CHECK, never FAIL)', () => {
    const spec = makeSimpleSpec([
      { ruleId: 'NO_FF', title: 'Positive PAT for 3 years', ruleKind: 'PROFIT_AFTER_TAX', requiredAmountCr: null, requiredYearsCount: 3, sourcePage: 11, verbatimQuote: 'Positive PAT for 3 years', evidenceVerified: true },
    ]);
    const rep = evaluateGenericTender(spec, desireBundle);
    assert.notEqual(rep.sections.Financial[0].status, 'FAIL');
    assert.equal(rep.sections.Financial[0].status, 'CANNOT_CHECK');
  });

  await test('39. Completeness ledger attached to every evaluated item reflects actual retrieval counts', () => {
    const spec = makeSimpleSpec([
      { ruleId: 'LEDGER_CHK', title: 'Working Capital >= ₹100 Cr', ruleKind: 'NET_WORKING_CAPITAL', requiredAmountCr: 100, targetFinancialYear: 'FY 2025-26', sourcePage: 12, verbatimQuote: 'Working capital >= ₹100 Cr', evidenceVerified: true },
    ]);
    const rep = evaluateGenericTender(spec, gaBundle);
    const ledger = rep.sections.Financial[0].retrievalLedger!;
    assert.ok(ledger, 'retrievalLedger must be attached');
    assert.equal(ledger.companyId, 'comp-ga-infra-01');
    assert.equal(ledger.verifiedRecordsFound, 7);
    assert.equal(ledger.structuredRetrievalComplete, true);
  });

  await test('40. Document retrieval is NEVER falsely reported complete when uploaded_documents are filename-only', () => {
    const spec = makeSimpleSpec([
      { ruleId: 'DOC_HONEST', title: 'Working Capital >= ₹100 Cr', ruleKind: 'NET_WORKING_CAPITAL', requiredAmountCr: 100, targetFinancialYear: 'FY 2025-26', sourcePage: 12, verbatimQuote: 'Working capital >= ₹100 Cr', evidenceVerified: true },
    ]);
    const rep = evaluateGenericTender(spec, gaBundle);
    const ledger = rep.sections.Financial[0].retrievalLedger!;
    assert.equal(ledger.structuredRetrievalComplete, true);
    assert.equal(ledger.documentRetrievalComplete, false);
    assert.equal(ledger.documentsActuallyInspected, 0);
    assert.equal(
      classifyCannotCheckReasonCode({
        reasoning: 'Filename listed but not indexed',
        companyEvidenceSummary: 'No verified record',
        ledger: { ...ledger, verifiedRecordsFound: 0 },
      }),
      'DOCUMENT_NOT_INDEXED'
    );
  });

  console.log(`\nResult: ${passed}/${passed + failed} passed, ${failed} failed.`);
  if (failed > 0) process.exit(1);
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
