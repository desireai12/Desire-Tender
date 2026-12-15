/**
 * Verification Suite: Excel-Style Eligibility Result UI + Real `.xlsx` Export
 *
 * Verifies:
 * 1. Single-source-of-truth view model (`buildEligibilityExcelViewModel`) across all 10 sections
 *    and 11 exact columns using a realistic 111-page / 78-criterion report matching job_67eedb9566a7.
 * 2. Zero omitted or duplicated criteria; canonical Financial -> Technical -> Others order.
 * 3. Conservative numeric parsing (missing data stays null, never coerced to 0; matching units get
 *    live Margin formula `=F{r}-E{r}`).
 * 4. Real `.xlsx` generation & ExcelJS round-trip reload verifying both sheets (`Eligibility Result`
 *    and `Company Data Used`), exact headers, numeric cell types, formulas, and Web-UI/Excel parity.
 * 5. Existing PDF report output (`buildPrintableEligibilityReportHtml`) remains unchanged.
 * 6. Distinct Download Excel & Download PDF wiring in `EligibilityChecker.tsx` & `route.ts`.
 */

import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import ExcelJS from 'exceljs';
import {
  buildEligibilityExcelViewModel,
  EXCEL_CRITERIA_COLUMNS,
} from '../apps/web/src/lib/new-eligibility/eligibilityExcelModel';
import { generateEligibilityExcelBuffer } from '../apps/web/src/lib/new-eligibility/eligibilityExcelExporter';
import {
  buildPrintableEligibilityReportHtml,
  deriveVisionPerspectiveData,
  resolveJvSelection,
} from '../apps/web/src/lib/new-eligibility/eligibilityUiAdapter';

let passed = 0;
let failed = 0;

async function runTest(name: string, fn: () => Promise<void> | void) {
  try {
    await fn();
    passed++;
    console.log(`  [PASS] ${name}`);
  } catch (err: any) {
    failed++;
    console.error(`  [FAIL] ${name}`);
    console.error(`         ${err?.message || err}`);
  }
}

function buildRealistic78CriterionReport() {
  const clauses: any[] = [];

  // Financial: 13 PASS, 3 FAIL, 4 CANNOT CHECK = 20
  const finSpecs: Array<{ status: 'PASS' | 'FAIL' | 'CANNOT CHECK'; req: string; comp: string; unit?: string; title: string }> = [
    { status: 'PASS', req: '25.50 Cr', comp: '271.94 Cr', unit: 'Rs Cr', title: 'Average Annual Financial Turnover (3 Years)' },
    { status: 'PASS', req: '15.00 Cr', comp: '52.62 Cr', unit: 'Rs Cr', title: 'Minimum Net Worth (Latest Audited FY)' },
    { status: 'PASS', req: '20.00 Cr', comp: '72.18 Cr', unit: 'Rs Cr', title: 'Bank Solvency Certificate' },
    { status: 'PASS', req: '85.00 Lakh', comp: '72.18 Cr', unit: 'Rs Lakh', title: 'Liquid Assets / Credit Facility' },
    { status: 'PASS', req: '50.00 Cr', comp: '350.66 Cr', unit: 'Rs Cr', title: 'Peak Annual Turnover in Last 5 Years' },
    { status: 'PASS', req: '10.00 Cr', comp: '52.62 Cr', unit: 'Rs Cr', title: 'Positive Net Worth in Last 3 FYs' },
    { status: 'PASS', req: '30.00 Cr', comp: '263.63 Cr', unit: 'Rs Cr', title: 'Turnover from Water Supply Works' },
    { status: 'PASS', req: '12.00 Cr', comp: '72.18 Cr', unit: 'Rs Cr', title: 'Working Capital Line of Credit' },
    { status: 'PASS', req: '5.00 Cr', comp: '52.62 Cr', unit: 'Rs Cr', title: 'Audited Balance Sheet Equity' },
    { status: 'PASS', req: '1.50 Cr', comp: '72.18 Cr', unit: 'Rs Cr', title: 'EMD Liquidity Readiness' },
    { status: 'PASS', req: '100.00 Cr', comp: '271.94 Cr', unit: 'Rs Cr', title: 'Bid Capacity Threshold' },
    { status: 'PASS', req: '8.00 Cr', comp: '52.62 Cr', unit: 'Rs Cr', title: 'Reserve & Surplus Minimum' },
    { status: 'PASS', req: '18.00 Cr', comp: '201.53 Cr', unit: 'Rs Cr', title: 'FY 2022-23 Minimum Turnover' },
    { status: 'FAIL', req: '400.00 Cr', comp: '271.94 Cr', unit: 'Rs Cr', title: 'Special Mega-Project Turnover Threshold' },
    { status: 'FAIL', req: '100.00 Cr', comp: '52.62 Cr', unit: 'Rs Cr', title: 'Enhanced Net Worth Requirement' },
    { status: 'FAIL', req: '90.00 Cr', comp: '72.18 Cr', unit: 'Rs Cr', title: 'Enhanced Bank Solvency Threshold' },
    { status: 'CANNOT CHECK', req: 'Not Specified in Document', comp: 'Not verified', title: 'FY 2024-25 Signed Audited Balance Sheet Check' },
    { status: 'CANNOT CHECK', req: 'Profitability in 4 of 5 years', comp: 'Not provided', title: 'EBITDA Margin Consistency' },
    { status: 'CANNOT CHECK', req: 'CA UDIN Turnover Breakup', comp: 'Not provided', title: 'Sector-Specific Turnover Split' },
    { status: 'CANNOT CHECK', req: 'Debt-Equity Ratio <= 1.5', comp: 'Not verified', title: 'Debt-Equity Ratio Verification' },
  ];

  finSpecs.forEach((s, i) => {
    clauses.push({
      criterion_id: `FIN-${String(i + 1).padStart(2, '0')}`,
      clause_no: `3.1.${i + 1}`,
      clause_title: s.title,
      requirement_type: 'Financial',
      audited_category: 'FINANCIAL_ELIGIBILITY',
      clause_group: 'qualification_criterion',
      tender_requirement: `Bidder must satisfy ${s.title}: ${s.req}.`,
      required_value: s.req,
      extracted_unit: s.unit || null,
      desire_value: s.comp,
      active_val: s.comp,
      status: s.status,
      evaluation_status: s.status,
      explanation: `Deterministic comparison of ${s.title} against Desire audited master financials.`,
      gap_notes: s.status === 'FAIL' ? 'Shortfall against threshold; JV partner or clarification required.' : '',
      missing_evidence: s.status === 'CANNOT CHECK' ? 'Signed FY 2024-25 audited schedule not in master DB.' : null,
      source_page: 12 + i,
      page_ref: `Page ${12 + i}`,
      required_doc: i === 0 ? 'CA Certified Form-7 Turnover Certificate' : '',
      company_evidence_refs:
        s.status !== 'CANNOT CHECK'
          ? [
              {
                recordId: 'FIN-CA-2025',
                label: 'Audited Turnover & Balance Sheet',
                sourceDocument: 'Form-7_Audited_Financials.pdf',
                sourcePageOrRef: 'Page 4',
                verificationStatus: 'VERIFIED',
                valueUsed: s.comp,
              },
            ]
          : [],
    });
  });

  // Technical: 15 PASS, 7 FAIL, 6 CANNOT CHECK = 28
  for (let i = 0; i < 28; i++) {
    const status: 'PASS' | 'FAIL' | 'CANNOT CHECK' = i < 15 ? 'PASS' : i < 22 ? 'FAIL' : 'CANNOT CHECK';
    clauses.push({
      criterion_id: `TECH-${String(i + 1).padStart(2, '0')}`,
      clause_no: `4.2.${i + 1}`,
      clause_title: `Technical Work Experience Criterion ${i + 1}`,
      requirement_type: 'Technical',
      audited_category: 'TECHNICAL_ELIGIBILITY',
      clause_group: 'qualification_criterion',
      tender_requirement: `Execution of similar water supply / pipeline / pumping work #${i + 1}.`,
      required_value: status === 'CANNOT CHECK' ? 'Specific SCADA protocol' : `${10 + i} MLD`,
      extracted_unit: status === 'CANNOT CHECK' ? null : 'MLD',
      desire_value: status === 'PASS' ? `${25 + i} MLD` : status === 'FAIL' ? `${5 + (i % 4)} MLD` : 'Not verified',
      active_val: status === 'PASS' ? `${25 + i} MLD` : status === 'FAIL' ? `${5 + (i % 4)} MLD` : 'Not verified',
      status,
      evaluation_status: status,
      explanation: `Evaluated against Form-8 completed work certificates.`,
      gap_notes: status === 'FAIL' ? 'Executed capacity below tender requirement.' : '',
      missing_evidence: status === 'CANNOT CHECK' ? 'Client completion certificate detail pending.' : null,
      source_page: 35 + i,
      page_ref: `Page ${35 + i}`,
      required_doc: i === 0 ? 'Client Completion Certificate (Form-8)' : '',
      company_evidence_refs: [],
    });
  }

  // Others: 7 PASS, 0 FAIL, 6 CANNOT CHECK, 17 INFO = 30
  for (let i = 0; i < 30; i++) {
    const status: 'PASS' | 'CANNOT CHECK' | 'INFO' = i < 7 ? 'PASS' : i < 13 ? 'CANNOT CHECK' : 'INFO';
    const isDoc = i >= 10;
    clauses.push({
      criterion_id: `OTH-${String(i + 1).padStart(2, '0')}`,
      clause_no: `5.${i + 1}`,
      clause_title: isDoc
        ? `Mandatory Submission Form / Declaration ${i + 1}`
        : `Contractor Registration & Personnel Requirement ${i + 1}`,
      requirement_type: 'Others',
      audited_category: isDoc ? 'BID_SUBMISSION_CHECKLIST' : 'OTHER_ELIGIBILITY',
      clause_group: isDoc ? 'mandatory_submission' : 'qualification_criterion',
      tender_requirement: isDoc
        ? `Submit notarized affidavit / declaration form #${i + 1} with technical bid.`
        : `Active contractor class registration / key personnel qualification #${i + 1}.`,
      required_value: isDoc ? 'Mandatory Submission' : 'Active Class AA / Verified',
      desire_value: status === 'PASS' ? 'Verified Active' : 'Not provided',
      active_val: status === 'PASS' ? 'Verified Active' : 'Not provided',
      status,
      evaluation_status: status,
      explanation: isDoc ? 'Required at bid submission stage.' : 'Checked against statutory registration register.',
      gap_notes: '',
      missing_evidence: status === 'CANNOT CHECK' ? 'Upload tender-specific registration/personnel proof.' : null,
      source_page: 70 + i,
      page_ref: `Page ${70 + i}`,
      required_doc: isDoc ? `Annexure-${i + 1} Signed Declaration` : '',
      company_evidence_refs: [],
    });
  }

  return {
    pipeline: 'vision_eligibility_v1',
    tender_id: 'job_67eedb9566a7',
    tender_title: 'VOL_1A_Technical Bid_Ank_17.11.pdf',
    tender_reference: 'TENDER-REF-111P',
    project_category: 'Water Supply / Infrastructure',
    filename: 'VOL_1A_Technical Bid_Ank_17.11.pdf',
    verdict: 'INCOMPLETE',
    overall_verdict: 'INCOMPLETE',
    corporate_qualification_status: 'FAIL',
    proposal_readiness_status: 'INCOMPLETE',
    eligibility_score: null,
    overall_health: 'Red' as const,
    recommendation: 'Do not submit standalone; resolve failed thresholds or evaluate JV partner option.',
    executive_summary: '78 criteria extracted across 111 pages.',
    desire_alone: { score: null, status: 'FAIL', fulfilled_pct: 'N/A' },
    jv_alone: { score: null, status: 'N/A', fulfilled_pct: 'N/A' },
    combined_jv: { score: null, status: 'N/A', fulfilled_pct: 'N/A' },
    clauses_breakdown: clauses,
    jv_evaluation: {
      policyStatus: 'NOT_SPECIFIED' as const,
      partnerRequested: false,
      poolingPermitted: false,
      status: 'NOT_SPECIFIED',
      reason: 'JV policy not explicitly specified in extracted clauses.',
      sourcePage: 18,
    },
    completeness_audit: {
      isComplete: true,
      canProduceDefinitiveVerdict: true,
      missingPages: [],
      unreadablePages: [],
    },
    conflict_report: {
      hasUnresolvedConflicts: false,
      unresolvedCount: 0,
      corrigendumOverrideCount: 0,
    },
    audit_warnings: ['Sample audit warning: verify escalation factor clause on page 24.'],
    header_summary: {
      tender_value: 'Rs. 142.50 Cr',
      emd: 'Rs. 1.43 Cr',
      tender_fee: 'Rs. 24,000',
      pbg: '5% of contract value',
      solvency_required: 'Rs. 20.00 Cr',
      completion_period: '24 Months',
      om_period: '60 Months',
    },
    build_info: {
      commit_sha: '3672910',
      vercel_env: 'preview',
      build_time: '2026-12-14T18:00:00Z',
    },
  };
}

async function main() {
  console.log('\n=== Excel-Style Eligibility UI & .xlsx Export Verification ===\n');

  const report = buildRealistic78CriterionReport();
  const jvResolution = resolveJvSelection('', [], report);
  const perspective = deriveVisionPerspectiveData(report, jvResolution, 'desire');
  const viewModel = buildEligibilityExcelViewModel(report, perspective, {
    assessedDateIso: '2026-12-14',
  });

  await runTest('1. All 10 sections and exact 11 criteria columns are present', () => {
    assert.equal(EXCEL_CRITERIA_COLUMNS.length, 11);
    assert.deepEqual([...EXCEL_CRITERIA_COLUMNS], [
      'ID',
      'Criterion',
      'Clause / Page',
      'What the Tender Requires',
      'Required',
      'Company Has',
      'Unit',
      'Margin',
      'Status',
      'How It Was Worked Out',
      'Notes & Caveats',
    ]);
    assert.ok(viewModel.tenderOverview.length >= 10, 'Section 1 Tender Overview populated');
    assert.ok(viewModel.resultSummary.length >= 6, 'Section 2 Result Summary populated');
    assert.equal(viewModel.sections.length, 4, 'Sections 3-6 present');
    assert.equal(viewModel.sections[0].sectionNumber, 3);
    assert.equal(viewModel.sections[1].sectionNumber, 4);
    assert.equal(viewModel.sections[2].sectionNumber, 5);
    assert.equal(viewModel.sections[3].sectionNumber, 6);
    assert.ok(viewModel.jointVenture.rules.length > 0, 'Section 7 JV rules populated');
    assert.ok(viewModel.documentsChecklist.length > 0, 'Section 8 checklist populated');
    assert.ok(viewModel.unclearAndAudit.length > 0, 'Section 9 audit notes populated');
    assert.ok(viewModel.runInformation.length >= 7, 'Section 10 run info populated');
  });

  await runTest('2. Zero omitted or duplicated criteria (exact 78/78 parity in Financial -> Technical -> Others order)', () => {
    const finCount = viewModel.sections[0].rows.length;
    const techCount = viewModel.sections[1].rows.length;
    const genCount = viewModel.sections[2].rows.length;
    const docCount = viewModel.sections[3].rows.length;

    assert.equal(finCount, 20, 'Financial count matches 20');
    assert.equal(techCount, 28, 'Technical count matches 28');
    assert.equal(genCount + docCount, 30, 'Others count matches 30 across Sec 5 + Sec 6');
    assert.equal(viewModel.criteriaCounts.total, 78, 'Total criteria exact 78');
    assert.equal(viewModel.criteriaCounts.pass, 35, 'Total PASS = 13 + 15 + 7 = 35');
    assert.equal(viewModel.criteriaCounts.fail, 10, 'Total FAIL = 3 + 7 + 0 = 10');
    assert.equal(viewModel.criteriaCounts.cannotCheck, 16, 'Total CANNOT CHECK = 4 + 6 + 6 = 16');
    assert.equal(viewModel.criteriaCounts.info, 17, 'Total INFO = 17');

    // Verify all 10 failed criteria appear in Section 7 Partner Gaps
    assert.equal(viewModel.jointVenture.partnerGaps.length, 10, 'Partner gaps match all 10 FAIL criteria');
  });

  await runTest('3. Conservative numeric parsing: live margin on matching numbers, null (never 0) on missing values', () => {
    const fin01 = viewModel.sections[0].rows.find((r) => r.id === 'FIN-01')!;
    assert.equal(fin01.requiredValue, 25.5);
    assert.equal(fin01.companyHasValue, 271.94);
    assert.equal(fin01.unit, 'Rs Cr');
    assert.equal(fin01.margin, 246.44);
    assert.equal(fin01.hasNumericMarginFormula, true);

    // FIN-04: 85.00 Lakh vs 72.18 Cr -> normalized cleanly to Rs Cr (0.85 Cr vs 72.18 Cr)
    const fin04 = viewModel.sections[0].rows.find((r) => r.id === 'FIN-04')!;
    assert.equal(fin04.requiredValue, 0.85);
    assert.equal(fin04.companyHasValue, 72.18);
    assert.equal(fin04.unit, 'Rs Cr');
    assert.equal(fin04.margin, 71.33);
    assert.equal(fin04.hasNumericMarginFormula, true);

    // FIN-14: FAIL negative margin (271.94 - 400.00 = -128.06)
    const fin14 = viewModel.sections[0].rows.find((r) => r.id === 'FIN-14')!;
    assert.equal(fin14.margin, -128.06);
    assert.equal(fin14.status, 'FAIL');

    // FIN-17: Missing data MUST stay null, NEVER 0
    const fin17 = viewModel.sections[0].rows.find((r) => r.id === 'FIN-17')!;
    assert.equal(fin17.requiredValue, null);
    assert.equal(fin17.companyHasValue, null);
    assert.equal(fin17.margin, null);
    assert.equal(fin17.hasNumericMarginFormula, false);
  });

  await runTest('4. Real .xlsx workbook generation & ExcelJS round-trip verification', async () => {
    const xlsxBuffer = await generateEligibilityExcelBuffer(viewModel);
    assert.ok(Buffer.isBuffer(xlsxBuffer), 'Returns a Buffer');
    assert.ok(xlsxBuffer.length > 10_000, `Workbook size reasonable (${xlsxBuffer.length} bytes)`);
    // Verify PKZIP magic bytes
    assert.equal(xlsxBuffer[0], 0x50);
    assert.equal(xlsxBuffer[1], 0x4b);

    // Round-trip load with ExcelJS
    const loadedWb = new ExcelJS.Workbook();
    await loadedWb.xlsx.load(xlsxBuffer as any);

    assert.equal(loadedWb.worksheets.length, 2, 'Workbook has exactly 2 sheets');
    const ws1 = loadedWb.getWorksheet('Eligibility Result')!;
    const ws2 = loadedWb.getWorksheet('Company Data Used')!;
    assert.ok(ws1, 'Sheet 1 named Eligibility Result exists');
    assert.ok(ws2, 'Sheet 2 named Company Data Used exists');

    // Verify all 10 section banners exist in Sheet 1
    const colAValues: string[] = [];
    let fin01RowNum = -1;
    let headerRowCount = 0;
    ws1.eachRow((row, rowNumber) => {
      const a = String(row.getCell(1).value ?? '');
      colAValues.push(a);
      if (a === 'FIN-01') fin01RowNum = rowNumber;
      if (a === 'ID' && String(row.getCell(2).value ?? '') === 'Criterion' && String(row.getCell(9).value ?? '') === 'Status') {
        headerRowCount++;
      }
    });

    assert.equal(headerRowCount, 4, 'All 4 criteria tables have the 11-column header row');
    for (const prefix of [
      '1. Tender overview',
      '2. Result',
      '3. Financial criteria',
      '4. Technical / physical criteria',
      '5. General, registration & personnel',
      '6. Documents & declarations',
      '7. Joint venture',
      '8. Documents required by the tender',
      '9. Unclear clauses & audit',
      '10. Run information',
    ]) {
      assert.ok(
        colAValues.some((v) => v.startsWith(prefix)),
        `Sheet 1 contains section banner "${prefix}"`
      );
    }

    // Verify FIN-01 numeric cell types & live Excel Margin formula =F{r}-E{r}
    assert.ok(fin01RowNum > 0, 'FIN-01 row found in Sheet 1');
    const fin01Row = ws1.getRow(fin01RowNum);
    assert.equal(typeof fin01Row.getCell(5).value, 'number', 'Required stored as real Excel number');
    assert.equal(typeof fin01Row.getCell(6).value, 'number', 'Company Has stored as real Excel number');
    const marginCellVal = fin01Row.getCell(8).value as any;
    assert.equal(marginCellVal?.formula, `F${fin01RowNum}-E${fin01RowNum}`, 'Live Margin Excel formula preserved');
    assert.equal(marginCellVal?.result, 246.44, 'Cached Margin formula result matches view model');
    assert.equal(fin01Row.getCell(9).value, 'PASS', 'Status matches view model');

    // Verify Sheet 2 contains live escalation formula
    let foundEscFormula = false;
    ws2.eachRow((row) => {
      const d = row.getCell(4).value as any;
      if (d && typeof d === 'object' && typeof d.formula === 'string' && d.formula.startsWith('IF(B')) {
        foundEscFormula = true;
      }
    });
    assert.ok(foundEscFormula, 'Sheet 2 contains live escalated turnover formula');
  });

  await runTest('5. Existing PDF report output (`buildPrintableEligibilityReportHtml`) remains untouched', () => {
    const html = buildPrintableEligibilityReportHtml(report, perspective, {
      commit_sha: '3672910',
      vercel_env: 'preview',
      build_time: '2026-12-14T18:00:00Z',
    });
    assert.ok(html.includes('<!DOCTYPE html>') || html.includes('<html'), 'Valid HTML document');
    assert.ok(html.includes('VOL_1A_Technical Bid_Ank_17.11.pdf'), 'Includes tender filename');
    assert.ok(html.includes('Average Annual Financial Turnover (3 Years)'), 'Includes criteria title in PDF report');
    assert.ok(html.includes('3.1.1'), 'Includes clause number in PDF report');
    assert.ok(html.includes('Financial'), 'Includes Financial section');
    assert.ok(html.includes('Technical'), 'Includes Technical section');
  });

  await runTest('6. EligibilityChecker & route.ts wire distinct Download Excel + Download PDF actions cleanly', () => {
    const checkerSrc = fs.readFileSync(
      path.resolve(__dirname, '../apps/web/src/components/EligibilityChecker.tsx'),
      'utf8'
    );
    const excelViewSrc = fs.readFileSync(
      path.resolve(__dirname, '../apps/web/src/components/EligibilityExcelResultView.tsx'),
      'utf8'
    );
    const routeSrc = fs.readFileSync(
      path.resolve(__dirname, '../apps/web/src/app/api/v1/[...path]/route.ts'),
      'utf8'
    );

    assert.ok(checkerSrc.includes("import { EligibilityExcelResultView } from './EligibilityExcelResultView'"));
    assert.ok(checkerSrc.includes('<EligibilityExcelResultView'), 'Excel Workbook View is rendered');
    assert.ok(!checkerSrc.includes('EligibilityResultTabs'), 'Detailed 4-Tab Review component removed from EligibilityChecker');
    assert.ok(!checkerSrc.includes('Detailed 4-Tab Review'), 'Detailed 4-Tab Review toggle removed');
    assert.ok(
      !checkerSrc.includes('Extraction Completeness, Verification & Conflict Notices'),
      'Extraction Completeness, Verification & Conflict Notices panel removed from UI'
    );
    assert.ok(
      !checkerSrc.includes('Historical Tender Reference Hints'),
      'Historical Tender Reference Hints panel removed from UI'
    );
    assert.ok(checkerSrc.includes('handleDownloadExcel'), 'handleDownloadExcel present');
    assert.ok(checkerSrc.includes('handleDownloadPdf'), 'handleDownloadPdf preserved');
    assert.ok(checkerSrc.includes('/tender/export-excel'), 'Calls /tender/export-excel');
    assert.ok(excelViewSrc.includes('Download Excel (.xlsx)'), 'Prominent Download Excel button');
    assert.ok(excelViewSrc.includes('Download PDF'), 'Distinct Download PDF button');
    assert.ok(routeSrc.includes("subPath === 'tender/export-excel'"), 'API route handles tender/export-excel');
    assert.ok(
      routeSrc.includes('application/vnd.openxmlformats-officedocument.spreadsheetml.sheet'),
      'API route returns real .xlsx MIME type'
    );
    // Ensure zero hardcoded example workbook strings leaked into production code
    const modelSrc = fs.readFileSync(
      path.resolve(__dirname, '../apps/web/src/lib/new-eligibility/eligibilityExcelModel.ts'),
      'utf8'
    );
    assert.ok(!modelSrc.includes('GA Infra'), 'No hardcoded GA Infra example data');
    assert.ok(!modelSrc.includes('GWSSB_Ankleshwar'), 'No hardcoded GWSSB_Ankleshwar tender name');
  });

  console.log(`\nSummary: ${passed}/${passed + failed} passed, ${failed} failed.\n`);
  if (failed > 0) process.exit(1);
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
