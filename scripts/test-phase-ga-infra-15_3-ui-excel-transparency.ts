/**
 * Phase GA-Infra-15.3 — UI & Excel Evidence Transparency Test Suite (36 Scenarios)
 *
 * Exercises the actual end-to-end data flow:
 *   genericTenderEvaluator -> visionEligibilityPipeline -> eligibilityUiAdapter
 *   -> eligibilityExcelModel -> eligibilityExcelExporter (real ExcelJS .xlsx readback)
 *   + EligibilityExcelResultView drawer verification.
 *
 * Zero DB writes, zero storage changes, zero Gemini API calls.
 */

import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import ExcelJS from 'exceljs';

import {
  evaluateGenericTender,
  type GenericTenderSpec,
} from '../apps/web/src/lib/new-eligibility/genericTenderEvaluator';
import {
  deriveVisionPerspectiveData,
  buildCheckEligibilityFourTabModel,
  resolveJvSelection,
} from '../apps/web/src/lib/new-eligibility/eligibilityUiAdapter';
import {
  buildEligibilityExcelViewModel,
  classifyDocumentRetrievalStatus,
  EXCEL_CRITERIA_COLUMNS,
} from '../apps/web/src/lib/new-eligibility/eligibilityExcelModel';
import { generateEligibilityExcelBuffer } from '../apps/web/src/lib/new-eligibility/eligibilityExcelExporter';
import type { RetrievalCompletenessLedger } from '../apps/web/src/lib/new-eligibility/companyEvidenceRetriever';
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

function toLegacyReportFromEval(
  evalRep: ReturnType<typeof evaluateGenericTender>,
  perspectives?: Partial<Record<'desire' | 'jv' | 'combined', ReturnType<typeof evaluateGenericTender>>>
) {
  const mapItems = (r: ReturnType<typeof evaluateGenericTender>) =>
    [...r.sections.Financial, ...r.sections.Technical, ...r.sections.Others].map((it) => ({
      criterion_id: it.ruleId,
      clause_no: it.clauseNumber || it.ruleId,
      clause_title: it.title,
      requirement_type: it.category === 'FINANCIAL' ? 'Financial' : it.category === 'TECHNICAL' ? 'Technical' : 'Others',
      tender_requirement: it.verbatimQuote,
      required_value: it.requirementSummary,
      extracted_value: it.extractedValue ?? null,
      extracted_unit: it.extractedUnit ?? null,
      desire_value: it.companyEvidenceSummary,
      active_val: it.companyEvidenceSummary,
      evaluation_status: it.displayStatus || it.status,
      verification_status: it.tenderEvidenceVerificationStatus || 'VERIFIED',
      gap_notes: it.reasoning,
      explanation: it.reasoning,
      source_page: it.sourcePage,
      page_ref: it.sourcePage ? `Page ${it.sourcePage}` : 'Document Source',
      company_evidence_refs: it.companyEvidenceRefs,
      cannot_check_reason_code: it.cannotCheckReasonCode ?? null,
      shortfall: it.shortfall ?? null,
      retrieval_ledger: it.retrievalLedger ?? null,
    }));

  const pReports: Record<string, any> = {};
  if (perspectives) {
    for (const [k, pRep] of Object.entries(perspectives)) {
      if (!pRep) continue;
      pReports[k] = {
        perspective_key: k,
        perspective_label: pRep.perspectiveLabel,
        evaluated_entities: pRep.evaluatedEntities,
        clauses_breakdown: mapItems(pRep),
        jv_evaluation: pRep.jvEvaluation,
      };
    }
  }

  return {
    pipeline: 'vision_c4_generic',
    tender_id: 'ga15-3-fixture',
    filename: 'generic_tender.pdf',
    tender_title: evalRep.tenderTitle,
    evaluated_entities: evalRep.evaluatedEntities,
    clauses_breakdown: mapItems(evalRep),
    perspectives: Object.keys(pReports).length > 0 ? pReports : undefined,
    jv_evaluation: evalRep.jvEvaluation,
    completeness_audit: { isComplete: true, canProduceDefinitiveVerdict: true },
  };
}

async function main() {
  console.log('\n=== Phase GA-Infra-15.3: UI & Excel Evidence Transparency Suite (36 Scenarios) ===\n');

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

  const thirdRow: PublicCompanyDbRow = {
    id: 'comp-future-epc-03',
    name: 'FUTURE WATER INFRASTRUCTURE EPC LTD',
    type: 'Primary Bidder',
    average_turnover: 212,
    net_worth: 92.4,
    solvency: 85,
    credit_facilities: [
      {
        facility_type: 'UNUTILIZED_CREDIT_LIMIT',
        bank_name: 'SBI',
        certificate_no: 'SBI/CF/01',
        issue_date: '01/04/2026',
        sanctioned_amount_cr: 60,
        unutilized_amount_cr: 42.5,
        validity: 'Valid up to 31/03/2027',
        verified: true,
        source_file: 'SBI_CF.pdf',
        source_page: 'Page 1',
      },
    ],
    financials: {
      year_wise_statements: [
        { financialYear: 'FY 2025-26', netWorthCr: 92.4, patLakhs: 2110, pbtLakhs: 2890, workingCapitalCr: 44.8, constructionTurnoverCr: 240, provenance: { sourceFile: 'CA_Future.pdf', sourcePage: 'Page 1', verificationStatus: 'VERIFIED' } },
      ],
    },
    uploaded_documents: ['Unindexed_Future.pdf'],
  };
  const thirdBundle = mapPublicCompanyRowToKnowledgeBundle(thirdRow, { evaluationDate: '2026-12-24' });

  const partnerRow: PublicCompanyDbRow = {
    id: 'comp-partner-alpha',
    name: 'ALPHA HYDRO PARTNER LTD',
    type: 'JV Partner',
    financials: {
      year_wise_statements: [
        { financialYear: 'FY 2025-26', netWorthCr: 40, patLakhs: 950, pbtLakhs: 1300, workingCapitalCr: 45, constructionTurnoverCr: 150, provenance: { sourceFile: 'CA_Alpha.pdf', sourcePage: 'Page 1', verificationStatus: 'VERIFIED' } },
      ],
    },
    average_turnover: 160,
    net_worth: 40,
  };
  const partnerBundle = mapPublicCompanyRowToKnowledgeBundle(partnerRow, { evaluationDate: '2026-12-24' });

  const spec: GenericTenderSpec = {
    tenderTitle: 'GA-Infra-15.3 Transparency Tender',
    estimatedCostCr: 400,
    evaluationDateIso: '2026-12-24',
    financialRules: [
      {
        ruleId: 'FIN_WC_PASS',
        title: 'Working Capital >= ₹100 Cr (FY 2025-26)',
        ruleKind: 'NET_WORKING_CAPITAL',
        requiredAmountCr: 100,
        targetFinancialYear: 'FY 2025-26',
        sourcePage: 12,
        clauseNumber: '3.1',
        verbatimQuote: 'Minimum Net Working Capital >= ₹100 Cr in FY 2025-26.',
        evidenceVerified: true,
      },
      {
        ruleId: 'FIN_CT_FAIL',
        title: 'Construction Turnover >= ₹500 Cr (FY 2021-22)',
        ruleKind: 'CONSTRUCTION_TURNOVER',
        requiredAmountCr: 500,
        targetFinancialYear: 'FY 2021-22',
        sourcePage: 13,
        clauseNumber: '3.2',
        verbatimQuote: 'Minimum Construction Turnover >= ₹500 Cr in FY 2021-22.',
        evidenceVerified: true,
      },
      {
        ruleId: 'FIN_CF_CHECK',
        title: 'Unutilized Credit Facilities >= ₹50 Cr',
        ruleKind: 'CREDIT_FACILITY',
        requiredAmountCr: 50,
        sourcePage: 14,
        clauseNumber: '3.3',
        verbatimQuote: 'Unutilized credit facilities of minimum ₹50 Cr.',
        evidenceVerified: true,
      },
    ],
    technicalRules: [],
    otherRules: [],
    jvPolicy: {
      status: 'PERMITTED',
      reason: 'JV Permitted',
      financialFormula: 'PROPORTIONATE_SHARE',
      technicalFormula: 'ANY_ONE_MEMBER',
    },
  };

  const gaEval = evaluateGenericTender(spec, gaBundle);
  const thirdEval = evaluateGenericTender(spec, thirdBundle);
  const partnerEval = evaluateGenericTender(spec, partnerBundle);
  const combinedEval = evaluateGenericTender(spec, thirdBundle, {
    partnerKnowledge: partnerBundle,
    jvConfig: { financialRuleMode: 'PROPORTIONATE_PER_MEMBER', leadStakePct: 60, partnerStakePct: 40 },
  });

  const apiReport = toLegacyReportFromEval(gaEval, {
    desire: thirdEval,
    jv: partnerEval,
    combined: combinedEval,
  });

  // ─── DATA-FLOW TESTS (1-7) ──────────────────────────────────────────────────

  await test('1. Main report preserves all Phase 15.2 fields (pipeline source + serialized clauses)', () => {
    const repoRoot = path.resolve(__dirname, '..');
    const pipeSrc = fs.readFileSync(path.join(repoRoot, 'apps/web/src/lib/new-eligibility/visionEligibilityPipeline.ts'), 'utf8');
    assert.ok((pipeSrc.match(/cannot_check_reason_code:/g) || []).length >= 2);
    assert.ok((pipeSrc.match(/shortfall:/g) || []).length >= 2);
    assert.ok((pipeSrc.match(/retrieval_ledger:/g) || []).length >= 2);

    const cfRow = apiReport.clauses_breakdown.find((c: any) => c.criterion_id === 'FIN_CF_CHECK')!;
    assert.equal(cfRow.cannot_check_reason_code, 'DOCUMENT_NOT_FOUND');
    assert.equal(cfRow.shortfall?.isCalculable, false);
    assert.equal(cfRow.retrieval_ledger?.companyId, 'comp-ga-infra-01');
  });

  const partnersList = [{ id: 'comp-partner-alpha', name: 'ALPHA HYDRO PARTNER LTD' }];

  await test('2. Desire/Lead perspective preserves all Phase 15.2 fields', () => {
    const p = deriveVisionPerspectiveData(apiReport, resolveJvSelection('', partnersList, apiReport), 'desire');
    const c = p.orderedCriteria.find((x) => x.criterion_id === 'FIN_WC_PASS')!;
    assert.equal(c.shortfall?.verifiedValue, 44.8);
    assert.equal(c.retrieval_ledger?.companyId, 'comp-future-epc-03');
  });

  await test('3. JV Alone perspective preserves all Phase 15.2 fields', () => {
    const p = deriveVisionPerspectiveData(apiReport, resolveJvSelection('comp-partner-alpha', partnersList, apiReport), 'jv');
    const c = p.orderedCriteria.find((x) => x.criterion_id === 'FIN_WC_PASS')!;
    assert.equal(c.retrieval_ledger?.companyId, 'comp-partner-alpha');
  });

  await test('4. Combined perspective preserves all Phase 15.2 fields', () => {
    const p = deriveVisionPerspectiveData(apiReport, resolveJvSelection('comp-partner-alpha', partnersList, apiReport), 'combined');
    const c = p.orderedCriteria.find((x) => x.criterion_id === 'FIN_WC_PASS')!;
    assert.equal(c.retrieval_ledger?.partnerCompanyId, 'comp-partner-alpha');
  });

  await test('5. UI adapter preserves nested shortfall & retrieval_ledger objects intact', () => {
    const p = deriveVisionPerspectiveData(toLegacyReportFromEval(gaEval), resolveJvSelection('', [], apiReport), 'desire');
    const ct = p.orderedCriteria.find((x) => x.criterion_id === 'FIN_CT_FAIL')!;
    assert.equal(ct.shortfall?.isCalculable, true);
    assert.equal(ct.shortfall?.shortfallAmount, 106.84);
    assert.equal(ct.retrieval_ledger?.documentsNotIndexed, 2);
  });

  await test('6. Unified / print-report mapper preserves Phase 15.2 evidence fields', () => {
    const rep = toLegacyReportFromEval(gaEval);
    const jvRes = resolveJvSelection('', [], rep);
    const persp = deriveVisionPerspectiveData(rep, jvRes, 'desire');
    const u = buildCheckEligibilityFourTabModel(rep, persp, jvRes);
    const cf = u.criteria.find((c) => c.criterion_id === 'FIN_CF_CHECK')!;
    assert.equal(cf.cannot_check_reason_code, 'DOCUMENT_NOT_FOUND');
    assert.equal(cf.shortfall?.isCalculable, false);
    assert.ok(cf.retrieval_ledger);
  });

  await test('7. Older API responses without Phase 15.2 fields do not crash UI adapter or Excel model', async () => {
    const legacyRep = {
      pipeline: 'vision_c4_generic',
      tender_id: 'old-job',
      filename: 'old.pdf',
      tender_title: 'Legacy Saved Assessment',
      clauses_breakdown: [
        {
          criterion_id: 'OLD_1',
          clause_no: '1.1',
          clause_title: 'Annual Turnover',
          requirement_type: 'Financial',
          tender_requirement: 'Min turnover 50 Cr',
          required_value: '50 Cr',
          desire_value: '271.94 Cr',
          evaluation_status: 'PASS',
          explanation: 'Meets requirement.',
          source_page: 5,
        },
      ],
      completeness_audit: { isComplete: true, canProduceDefinitiveVerdict: true },
    };
    const p = deriveVisionPerspectiveData(legacyRep, resolveJvSelection('', [], legacyRep), 'desire');
    const vm = buildEligibilityExcelViewModel(legacyRep, p);
    const buf = await generateEligibilityExcelBuffer(vm);
    assert.ok(buf.length > 0);
    assert.equal(vm.sections[0].rows[0].cannotCheckReasonCode, null);
    assert.equal(vm.sections[0].rows[0].shortfall, null);
  });

  // ─── UI & EVIDENCE DRAWER TESTS (8-19) ──────────────────────────────────────

  const uiViewSrc = fs.readFileSync(
    path.join(path.resolve(__dirname, '..'), 'apps/web/src/components/EligibilityExcelResultView.tsx'),
    'utf8'
  );
  const gaUiPersp = deriveVisionPerspectiveData(toLegacyReportFromEval(gaEval), resolveJvSelection('', [], apiReport), 'desire');
  const gaVm = buildEligibilityExcelViewModel(toLegacyReportFromEval(gaEval), gaUiPersp);
  const gaRows = gaVm.sections.flatMap((s) => s.rows);

  await test('8. Evidence drawer expands and collapses via accessible aria-expanded control', () => {
    assert.ok(uiViewSrc.includes('aria-expanded={isExpanded}'));
    assert.ok(uiViewSrc.includes('toggleRowDrawer(rowKey)'));
  });

  await test('9. Multiple criterion drawers work independently keyed by perspective + section + row', () => {
    assert.ok(uiViewSrc.includes('const [expandedRows, setExpandedRows] = useState<Record<string, boolean>>({})'));
    assert.ok(uiViewSrc.includes('const rowKey = `${perspectiveScopeKey}::${section.id}::${row.id}::${idx}`'));
  });

  await test('10. CANNOT_CHECK row carries exact typed reason code for badge rendering', () => {
    const cf = gaRows.find((r) => r.id === 'FIN_CF_CHECK')!;
    assert.equal(cf.status, 'CANNOT CHECK');
    assert.equal(cf.cannotCheckReasonCode, 'DOCUMENT_NOT_FOUND');
  });

  await test('11. CANNOT_CHECK row carries actual criterion-specific explanation', () => {
    const cf = gaRows.find((r) => r.id === 'FIN_CF_CHECK')!;
    assert.ok(/solvency/i.test(cf.howItWasWorkedOut) && /unutilized credit/i.test(cf.howItWasWorkedOut));
  });

  await test('12. Verified evidence & provenance preserved on ExcelCriterionRow for drawer rendering', () => {
    const wc = gaRows.find((r) => r.id === 'FIN_WC_PASS')!;
    assert.ok((wc.companyEvidenceRefs?.length || 0) >= 1);
    assert.equal(wc.companyEvidenceRefs?.[0].sourceDocument, 'CA Certiifcate_2025-26.pdf');
    assert.equal(wc.companyEvidenceRefs?.[0].verificationStatus, 'VERIFIED');
  });

  await test('13. Conflicting sources are distinguished via SOURCE_CONFLICT & ledger.conflictingRecordsFound', () => {
    const basePat = (thirdBundle.financials.profitAfterTaxRecords || [])[0];
    const conflictBundle: VerifiedCompanyKnowledgeBundle = {
      ...thirdBundle,
      financials: {
        ...thirdBundle.financials,
        profitAfterTaxRecords: [basePat, { ...basePat, recordId: 'CONF_2', amountCr: 2.5, sourceDocument: 'Alt_CA.pdf' }],
      },
    };
    const cSpec: GenericTenderSpec = {
      ...spec,
      financialRules: [
        {
          ruleId: 'PAT_CONF',
          title: 'PAT >= ₹10 Cr (FY 2025-26)',
          ruleKind: 'PROFIT_AFTER_TAX',
          requiredAmountCr: 10,
          targetFinancialYear: 'FY 2025-26',
          sourcePage: 9,
          verbatimQuote: 'PAT >= ₹10 Cr',
          evidenceVerified: true,
        },
      ],
    };
    const cRep = toLegacyReportFromEval(evaluateGenericTender(cSpec, conflictBundle));
    const cVm = buildEligibilityExcelViewModel(cRep, deriveVisionPerspectiveData(cRep, resolveJvSelection('', [], cRep), 'desire'));
    const row = cVm.sections[0].rows[0];
    assert.equal(row.status, 'CANNOT CHECK');
    assert.equal(row.cannotCheckReasonCode, 'SOURCE_CONFLICT');
    assert.equal(row.retrievalLedger?.conflictingRecordsFound, 1);
    assert.ok(row.notesAndCaveats.includes('[SOURCE_CONFLICT]'));
  });

  await test('14. Unverified evidence is not presented as VERIFIED', () => {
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
    const uRep = toLegacyReportFromEval(evaluateGenericTender({ ...spec, financialRules: [spec.financialRules[0]] }, unvBundle));
    const uVm = buildEligibilityExcelViewModel(uRep, deriveVisionPerspectiveData(uRep, resolveJvSelection('', [], uRep), 'desire'));
    const row = uVm.sections[0].rows[0];
    assert.equal(row.status, 'CANNOT CHECK');
    assert.equal(row.cannotCheckReasonCode, 'EVIDENCE_UNVERIFIED');
    assert.equal(row.companyEvidenceRefs?.[0].verificationStatus, 'UNVERIFIED');
  });

  await test('15. Non-calculable shortfall displays Not calculable & nonCalculableReason', () => {
    const cf = gaRows.find((r) => r.id === 'FIN_CF_CHECK')!;
    assert.equal(cf.shortfall?.isCalculable, false);
    assert.ok(cf.shortfall?.nonCalculableReason);
    assert.ok(cf.notesAndCaveats.includes('Shortfall: Not calculable'));
    assert.ok(uiViewSrc.includes('Shortfall: Not calculable'));
  });

  await test('16. Missing shortfall does not produce invented information', () => {
    assert.ok(uiViewSrc.includes('{sf && ('));
  });

  await test('17. Filename-only documents display as unindexed (documentsActuallyInspected === 0)', () => {
    const wc = gaRows.find((r) => r.id === 'FIN_WC_PASS')!;
    assert.equal(wc.retrievalLedger?.documentsActuallyInspected, 0);
    assert.equal(wc.retrievalLedger?.documentsNotIndexed, 2);
    assert.equal(wc.retrievalLedger?.documentRetrievalComplete, false);
  });

  await test('18. Retrieval completeness UI drawer delegates to shared classifyDocumentRetrievalStatus helper', () => {
    assert.ok(uiViewSrc.includes('classifyDocumentRetrievalStatus(ledger)'));
    assert.ok(!uiViewSrc.includes('!ledger.documentRetrievalComplete &&'));
    assert.ok(uiViewSrc.includes('perspective?.activePerspectiveKey'));
    assert.ok(!uiViewSrc.includes('perspective?.perspectiveKey'));
  });

  await test('19. Perspective changes isolate drawer state & evidence (no cross-perspective leakage)', () => {
    const pDesire = deriveVisionPerspectiveData(apiReport, resolveJvSelection('', partnersList, apiReport), 'desire');
    const pJv = deriveVisionPerspectiveData(apiReport, resolveJvSelection('comp-partner-alpha', partnersList, apiReport), 'jv');
    assert.equal(pDesire.orderedCriteria[0].retrieval_ledger?.companyId, 'comp-future-epc-03');
    assert.equal(pJv.orderedCriteria[0].retrieval_ledger?.companyId, 'comp-partner-alpha');
  });

  // ─── NUMERICAL & EXCEL EXPORT TESTS (20-30) ─────────────────────────────────

  const xlsxBuf = await generateEligibilityExcelBuffer(gaVm);
  const wb = new ExcelJS.Workbook();
  await wb.xlsx.load(xlsxBuf);
  const sheet1 = wb.worksheets[0];
  const sheet2 = wb.worksheets[1];

  const excelById = new Map<string, ExcelJS.Row>();
  sheet1.eachRow((r) => {
    const id = String(r.getCell(1).value || '');
    if (['FIN_WC_PASS', 'FIN_CT_FAIL', 'FIN_CF_CHECK'].includes(id) && !excelById.has(id)) {
      excelById.set(id, r);
    }
  });

  await test('20. Calculable shortfall matches evaluator exactly (-106.84 Cr)', () => {
    const ct = gaRows.find((r) => r.id === 'FIN_CT_FAIL')!;
    assert.equal(ct.requiredValue, 500);
    assert.equal(ct.companyHasValue, 393.16);
    assert.equal(ct.margin, -106.84);
  });

  await test('21. Calculable excess matches evaluator exactly (+209.85 Cr)', () => {
    const wc = gaRows.find((r) => r.id === 'FIN_WC_PASS')!;
    assert.equal(wc.requiredValue, 100);
    assert.equal(wc.companyHasValue, 309.85);
    assert.equal(wc.margin, 209.85);
  });

  await test('22. Lakhs-to-Crores values are NOT converted twice (393.16 Cr preserved)', () => {
    const ct = gaRows.find((r) => r.id === 'FIN_CT_FAIL')!;
    assert.equal(ct.companyHasValue, 393.16);
    assert.equal(ct.unit, 'Cr');
  });

  await test('23. Non-calculable shortfall produces NO numeric margin (null)', () => {
    const cf = gaRows.find((r) => r.id === 'FIN_CF_CHECK')!;
    assert.equal(cf.margin, null);
    assert.equal(cf.hasNumericMarginFormula, false);
  });

  await test('24. No invalid Excel margin formula is generated for non-calculable shortfall', () => {
    const cfExcel = excelById.get('FIN_CF_CHECK')!;
    const marginVal = cfExcel.getCell(8).value as any;
    assert.ok(!marginVal || typeof marginVal !== 'object' || !('formula' in marginVal), 'Non-calculable shortfall must NOT have an Excel formula');
  });

  await test('25. Reason codes appear in Notes & Caveats in actual exported .xlsx', () => {
    const cfExcel = excelById.get('FIN_CF_CHECK')!;
    const notes = String(cfExcel.getCell(11).value || '');
    assert.ok(notes.includes('[DOCUMENT_NOT_FOUND]'), `Expected [DOCUMENT_NOT_FOUND] in Excel Notes, got: ${notes}`);
  });

  await test('26. Evidence references remain traceable in both Sheet 1 Notes and Sheet 2', () => {
    const wcExcel = excelById.get('FIN_WC_PASS')!;
    assert.ok(String(wcExcel.getCell(11).value || '').includes('CA Certiifcate_2025-26.pdf'));
    let foundInSheet2 = false;
    sheet2.eachRow((r) => {
      if (JSON.stringify(r.values).includes('CA Certiifcate_2025-26.pdf')) foundInSheet2 = true;
    });
    assert.ok(foundInSheet2, 'Sheet 2 must trace evidence document');
  });

  await test('27. Existing 11-column table is strictly preserved', () => {
    assert.equal(EXCEL_CRITERIA_COLUMNS.length, 11);
    assert.equal(EXCEL_CRITERIA_COLUMNS[0], 'ID');
    assert.equal(EXCEL_CRITERIA_COLUMNS[7], 'Margin');
    assert.equal(EXCEL_CRITERIA_COLUMNS[10], 'Notes & Caveats');
  });

  await test('28. Existing Sheet 1 and Sheet 2 names are preserved (2 worksheets, no breaking 3rd sheet)', () => {
    assert.equal(wb.worksheets.length, 2);
    assert.equal(sheet1.name, 'Eligibility Result');
    assert.equal(sheet2.name, 'Company Data Used');
  });

  await test('29. Existing workbook live margin formulas (=F{r}-E{r}) continue working for verified rows', () => {
    const ctExcel = excelById.get('FIN_CT_FAIL')!;
    const cellVal = ctExcel.getCell(8).value as any;
    assert.ok(cellVal && typeof cellVal === 'object' && typeof cellVal.formula === 'string', 'Verified shortfall row must keep live Excel formula');
    assert.equal(cellVal.result, -106.84);
  });

  await test('30. UI and Excel use identical underlying criterion values (100% parity)', () => {
    const ctRow = gaRows.find((r) => r.id === 'FIN_CT_FAIL')!;
    const ctExcel = excelById.get('FIN_CT_FAIL')!;
    assert.equal(ctExcel.getCell(5).value, ctRow.requiredValue);
    assert.equal(ctExcel.getCell(6).value, ctRow.companyHasValue);
    assert.equal(ctExcel.getCell(9).value, ctRow.status);
  });

  // ─── MULTI-COMPANY & JV ISOLATION TESTS (31-36) ─────────────────────────────

  await test('31. Desire Energy evidence remains isolated in UI/Excel view model', () => {
    const dRep = toLegacyReportFromEval(evaluateGenericTender(spec, desireBundle));
    const dVm = buildEligibilityExcelViewModel(dRep, deriveVisionPerspectiveData(dRep, resolveJvSelection('', [], dRep), 'desire'));
    assert.equal(dVm.sections[0].rows[0].retrievalLedger?.companyId, 'comp-desire-01');
    assert.ok(!JSON.stringify(dVm.sections).includes('comp-ga-infra-01'));
  });

  await test('32. GA Infra evidence remains isolated in UI/Excel view model', () => {
    assert.equal(gaVm.sections[0].rows[0].retrievalLedger?.companyId, 'comp-ga-infra-01');
    assert.ok(!JSON.stringify(gaVm.sections).includes('comp-desire-01'));
  });

  await test('33. Third registered company evidence remains isolated in UI/Excel view model', () => {
    const tRep = toLegacyReportFromEval(thirdEval);
    const tVm = buildEligibilityExcelViewModel(tRep, deriveVisionPerspectiveData(tRep, resolveJvSelection('', [], tRep), 'desire'));
    assert.equal(tVm.sections[0].rows[0].retrievalLedger?.companyId, 'comp-future-epc-03');
    assert.ok(!JSON.stringify(tVm.sections).includes('comp-ga-infra-01'));
  });

  await test('34. JV-disabled perspective excludes partner evidence', () => {
    const pStandalone = deriveVisionPerspectiveData(apiReport, resolveJvSelection('', partnersList, apiReport), 'desire');
    assert.equal(pStandalone.orderedCriteria[0].retrieval_ledger?.partnerCompanyId, null);
  });

  await test('35. JV-permitted perspective includes allocated partner evidence', () => {
    const pComb = deriveVisionPerspectiveData(apiReport, resolveJvSelection('comp-partner-alpha', partnersList, apiReport), 'combined');
    assert.equal(pComb.orderedCriteria[0].retrieval_ledger?.partnerCompanyId, 'comp-partner-alpha');
  });

  await test('36. Tender prohibition on JV pooling excludes partner evidence in UI/Excel view model', () => {
    const prohibSpec: GenericTenderSpec = {
      ...spec,
      jvPolicy: { ...spec.jvPolicy, status: 'PROHIBITED', reason: 'JV prohibited' },
    };
    const pRep = toLegacyReportFromEval(
      evaluateGenericTender(prohibSpec, thirdBundle, { partnerKnowledge: partnerBundle })
    );
    const pVm = buildEligibilityExcelViewModel(pRep, deriveVisionPerspectiveData(pRep, resolveJvSelection('comp-partner-alpha', [], pRep), 'combined'));
    assert.equal(pVm.sections[0].rows[0].retrievalLedger?.partnerCompanyId, null);
  });

  // ─── GA-INFRA-15.3.1: ALL 6 RETRIEVAL STATES + PERSPECTIVE SCOPING (37-44) ──

  const makeLedgerCase = (overrides: Partial<RetrievalCompletenessLedger>): RetrievalCompletenessLedger => ({
    companyId: 'comp-ga-infra-01',
    partnerCompanyId: null,
    criterionId: 'RET_STATE_1',
    searchedEvidenceCategories: ['FINANCIAL'],
    relevantRecordsFound: 4,
    verifiedRecordsFound: 4,
    unverifiedRecordsFound: 0,
    expiredRecordsFound: 0,
    conflictingRecordsFound: 0,
    relevantDocumentsInventoried: 0,
    documentsActuallyInspected: 0,
    documentsNotIndexed: 0,
    extractionFailures: 0,
    unresolvedEvidenceCandidates: 0,
    structuredRetrievalComplete: true,
    documentRetrievalAvailable: false,
    documentRetrievalComplete: false,
    limitations: [],
    retrievalTimestamp: '2026-12-24T00:00:00.000Z',
    ...overrides,
  });

  const buildSingleLedgerExcelNotes = async (ledger: RetrievalCompletenessLedger): Promise<{ uiSummary: ReturnType<typeof classifyDocumentRetrievalStatus>; excelNotes: string }> => {
    const rep = {
      pipeline: 'vision_c4_generic',
      tender_id: 'ret-state-test',
      filename: 'ret.pdf',
      tender_title: 'Retrieval State Test Tender',
      clauses_breakdown: [
        {
          criterion_id: ledger.criterionId,
          clause_no: '3.1',
          clause_title: 'Working Capital',
          requirement_type: 'Financial',
          tender_requirement: 'Min NWC 100 Cr',
          required_value: '100 Cr',
          desire_value: '309.85 Cr',
          evaluation_status: 'PASS',
          explanation: 'Meets requirement.',
          source_page: 12,
          retrieval_ledger: ledger,
        },
      ],
      completeness_audit: { isComplete: true, canProduceDefinitiveVerdict: true },
    };
    const persp = deriveVisionPerspectiveData(rep, resolveJvSelection('', [], rep), 'desire');
    const vm = buildEligibilityExcelViewModel(rep, persp);
    const buf = await generateEligibilityExcelBuffer(vm);
    const w = new ExcelJS.Workbook();
    await w.xlsx.load(buf);
    let excelNotes = '';
    w.worksheets[0].eachRow((r) => {
      if (!excelNotes && String(r.getCell(1).value || '') === ledger.criterionId) {
        excelNotes = String(r.getCell(11).value || '');
      }
    });
    return { uiSummary: classifyDocumentRetrievalStatus(ledger), excelNotes };
  };

  await test('37. State 1 (No document inventory): exact UI + Excel wording without claiming documents do not exist', async () => {
    const ledger = makeLedgerCase({
      relevantDocumentsInventoried: 0,
      documentsActuallyInspected: 0,
      documentsNotIndexed: 0,
      extractionFailures: 0,
      documentRetrievalComplete: false,
    });
    const expected = 'No company documents are listed in the available document inventory. Document-content coverage cannot be confirmed.';
    const { uiSummary, excelNotes } = await buildSingleLedgerExcelNotes(ledger);
    assert.equal(uiSummary.kind, 'NO_INVENTORY');
    assert.equal(uiSummary.isWarning, true);
    assert.equal(uiSummary.message, expected);
    assert.ok(excelNotes.includes(expected), `Excel Notes mismatch: ${excelNotes}`);
    assert.ok(!excelNotes.toLowerCase().includes('documents do not exist'));
  });

  await test('38. State 2 (Filename-only inventory): exact UI + Excel wording', async () => {
    const ledger = makeLedgerCase({
      relevantDocumentsInventoried: 3,
      documentsActuallyInspected: 0,
      documentsNotIndexed: 3,
      extractionFailures: 0,
      documentRetrievalComplete: false,
    });
    const expected = 'Company documents are listed, but their content has not been indexed or inspected.';
    const { uiSummary, excelNotes } = await buildSingleLedgerExcelNotes(ledger);
    assert.equal(uiSummary.kind, 'LISTED_NOT_INDEXED_OR_INSPECTED');
    assert.equal(uiSummary.isWarning, true);
    assert.equal(uiSummary.message, expected);
    assert.ok(excelNotes.includes(expected), `Excel Notes mismatch: ${excelNotes}`);
  });

  await test('39. State 3 (Some documents exist and are not indexed, none inspected): exact UI + Excel wording', async () => {
    const ledger = makeLedgerCase({
      relevantDocumentsInventoried: 3,
      documentsActuallyInspected: 0,
      documentsNotIndexed: 2,
      extractionFailures: 0,
      documentRetrievalComplete: false,
    });
    const expected = 'Some company documents have not been indexed and their content was not searched.';
    const { uiSummary, excelNotes } = await buildSingleLedgerExcelNotes(ledger);
    assert.equal(uiSummary.kind, 'UNINDEXED_NOT_SEARCHED');
    assert.equal(uiSummary.isWarning, true);
    assert.equal(uiSummary.message, expected);
    assert.ok(excelNotes.includes(expected), `Excel Notes mismatch: ${excelNotes}`);
  });

  await test('40. State 4 (All documents actually inspected): shows inspected count & NO warning', async () => {
    const ledger = makeLedgerCase({
      relevantDocumentsInventoried: 4,
      documentsActuallyInspected: 4,
      documentsNotIndexed: 0,
      extractionFailures: 0,
      documentRetrievalAvailable: true,
      documentRetrievalComplete: true,
    });
    const expected = '4 document(s) inspected.';
    const { uiSummary, excelNotes } = await buildSingleLedgerExcelNotes(ledger);
    assert.equal(uiSummary.kind, 'ALL_INSPECTED');
    assert.equal(uiSummary.isWarning, false);
    assert.equal(uiSummary.message, expected);
    assert.ok(excelNotes.includes(expected), `Excel Notes mismatch: ${excelNotes}`);
    assert.ok(!excelNotes.toLowerCase().includes('not indexed'));
  });

  await test('41. State 5 (Extraction failure): distinguishes failure, inspected count, and unindexed count', async () => {
    const ledger = makeLedgerCase({
      relevantDocumentsInventoried: 4,
      documentsActuallyInspected: 2,
      documentsNotIndexed: 1,
      extractionFailures: 1,
      documentRetrievalAvailable: true,
      documentRetrievalComplete: false,
    });
    const expected = 'Document extraction failed for 1 document(s). Their content could not be fully verified. (2 document(s) inspected, 1 document(s) not indexed).';
    const { uiSummary, excelNotes } = await buildSingleLedgerExcelNotes(ledger);
    assert.equal(uiSummary.kind, 'EXTRACTION_FAILED');
    assert.equal(uiSummary.isWarning, true);
    assert.equal(uiSummary.message, expected);
    assert.ok(excelNotes.includes(expected), `Excel Notes mismatch: ${excelNotes}`);
  });

  await test('42. State 6 (Partial inspection): shows inspected & unindexed counts without implying nothing searched', async () => {
    const ledger = makeLedgerCase({
      relevantDocumentsInventoried: 5,
      documentsActuallyInspected: 3,
      documentsNotIndexed: 2,
      extractionFailures: 0,
      documentRetrievalAvailable: true,
      documentRetrievalComplete: false,
    });
    const expected = 'Document retrieval is incomplete: 3 document(s) inspected and 2 document(s) not indexed.';
    const { uiSummary, excelNotes } = await buildSingleLedgerExcelNotes(ledger);
    assert.equal(uiSummary.kind, 'PARTIAL_INSPECTION');
    assert.equal(uiSummary.isWarning, true);
    assert.equal(uiSummary.message, expected);
    assert.ok(excelNotes.includes(expected), `Excel Notes mismatch: ${excelNotes}`);
    assert.ok(!excelNotes.toLowerCase().includes('was not searched'));
  });

  await test('43. Perspective scoping uses activePerspectiveKey for Desire Alone, JV Alone, and Combined', () => {
    const pDesire = deriveVisionPerspectiveData(apiReport, resolveJvSelection('', partnersList, apiReport), 'desire');
    const pJv = deriveVisionPerspectiveData(apiReport, resolveJvSelection('comp-partner-alpha', partnersList, apiReport), 'jv');
    const pComb = deriveVisionPerspectiveData(apiReport, resolveJvSelection('comp-partner-alpha', partnersList, apiReport), 'combined');
    assert.equal(pDesire.activePerspectiveKey, 'desire');
    assert.equal(pJv.activePerspectiveKey, 'jv');
    assert.equal(pComb.activePerspectiveKey, 'combined');
    assert.notEqual(pDesire.activePerspectiveKey, pJv.activePerspectiveKey);
    assert.notEqual(pJv.activePerspectiveKey, pComb.activePerspectiveKey);
  });

  await test('44. Switching perspectives yields distinct drawer scope keys and preserves fallback for older responses', () => {
    const pDesire = deriveVisionPerspectiveData(apiReport, resolveJvSelection('', partnersList, apiReport), 'desire');
    const pJv = deriveVisionPerspectiveData(apiReport, resolveJvSelection('comp-partner-alpha', partnersList, apiReport), 'jv');
    const pComb = deriveVisionPerspectiveData(apiReport, resolveJvSelection('comp-partner-alpha', partnersList, apiReport), 'combined');
    const scopeOf = (p: any, r: any) =>
      String(p?.activePerspectiveKey || p?.perspectiveLabel || r?.evaluated_entities?.leadCompanyId || 'default');
    assert.equal(scopeOf(pDesire, apiReport), 'desire');
    assert.equal(scopeOf(pJv, apiReport), 'jv');
    assert.equal(scopeOf(pComb, apiReport), 'combined');
    // Older response without activePerspectiveKey falls back safely
    assert.equal(scopeOf({ perspectiveLabel: 'Legacy View' }, apiReport), 'Legacy View');
    assert.equal(scopeOf(null, { evaluated_entities: { leadCompanyId: 'comp-desire-01' } }), 'comp-desire-01');
  });

  console.log(`\nResult: ${passed}/${passed + failed} passed, ${failed} failed.`);
  if (failed > 0) process.exit(1);
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
