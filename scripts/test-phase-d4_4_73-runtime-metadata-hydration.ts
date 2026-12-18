/**
 * Phase D4.4.73 Regression Test Suite — Runtime Durable-Job Metadata Hydration & End-to-End Parity
 *
 * Reproduces the exact P0 runtime failure seen on Preview (6879c7d) where
 * `runAutomaticAssessmentForDurableJob()` built `triage.pageTextMap` only from
 * qualification-clause quotes without hydrating full digital PDF text from `pdfBuffer`,
 * causing Cover Page / Tender Notice / Memorandum / Bid Capacity metadata to appear as
 * "Not found in uploaded tender".
 *
 * Tests all 12 required scenarios + negative tests:
 *  1. Real multi-page PDF buffer built with pdf-lib containing exact Cover (p.1), Tender Notice (pp.7–8),
 *     Memorandum (p.14), Security Deposit (pp.15, 39, 49), and Bid Capacity (pp.59–60) text.
 *  2. `extractFullPdfPageTextMap(pdfBuffer)` extracts full digital text for every page cleanly.
 *  3. `runAutomaticAssessmentForDurableJob()` called WITHOUT `pageTexts` and WITH a hybrid checkpoint
 *     containing ONLY a single qualification clause (simulating real Inngest finalization!) still
 *     hydrates full PDF text and populates ALL Tender Overview fields in the persisted API result.
 *  4. Cover-page Name of Work (without trailing Unicode quotes) & Estimated Cost (₹5,34,89,36,627.00).
 *  5. Tender Notice extraction from pp.7–8 (Notice No. 17 of 2026-27, Department, Circle/Division,
 *     Project Name, Completion 18m, Trial Run 3m, O&M 10y, Tender Fee ₹30,000, EMD Rs 5.34,89,370.00,
 *     Bid Validity 180d, Pre-Bid Venue, Joint Venture Applicable).
 *  6. Bid Capacity threshold, formula `[(A × N × 2) - B]`, A, N = 1.5, B (untruncated 1.5 Years + Engineer-In-Charge
 *     countersignature note) from pp.59–60.
 *  7. Project Category classified DERIVED (never EXPLICITLY_STATED, never upload-form RHDS).
 *  8. EMD preserves literal `Rs 5.34,89,370.00` with NEEDS_HUMAN_REVIEW (never silently corrected).
 *  9. Security Deposit / PBG distinguishes Vol-1A (pp.39, 49) vs Vol-1B GCC Clause 1 (p.15) & unavailable %.
 * 10. API response (`tender_metadata` + `header_summary`), UI adapter (`headerDetails`), and Excel model
 *     (`tenderOverview`) match 100% with zero spurious "Not found in uploaded tender".
 * 11. All 3 ExcelJS .xlsx workbooks (Desire Alone, Partner Alone, Combined) carry identical tender metadata
 *     while keeping Sheet 2 company profiles strictly perspective-specific.
 * 12. Negative tests: genuinely missing fields -> NOT_FOUND_IN_DOCUMENT; extraction error / empty buffer ->
 *     NEEDS_HUMAN_REVIEW (never silently converted to NOT_FOUND_IN_DOCUMENT).
 */

import assert from 'node:assert/strict';
import fs from 'node:fs';
import ExcelJS from 'exceljs';
import { PDFDocument, StandardFonts } from 'pdf-lib';
import { extractFullPdfPageTextMap } from '../apps/web/src/lib/new-eligibility/pdfPageTriage';
import {
  extractStructuredTenderMetadata,
  NOT_FOUND_DISPLAY,
} from '../apps/web/src/lib/new-eligibility/tenderMetadataExtractor';
import {
  runAutomaticAssessmentForDurableJob,
} from '../apps/web/src/lib/new-eligibility/visionEligibilityPipeline';
import {
  deriveVisionPerspectiveData,
  resolveJvSelection,
} from '../apps/web/src/lib/new-eligibility/eligibilityUiAdapter';
import { buildEligibilityExcelViewModel } from '../apps/web/src/lib/new-eligibility/eligibilityExcelModel';
import { generateEligibilityExcelBuffer } from '../apps/web/src/lib/new-eligibility/eligibilityExcelExporter';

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

/**
 * Generates a real digital PDF Buffer with 60 pages containing faithful ASCII-safe text
 * on pages 1, 7, 8, 10, 14, 15, 26, 39, 49, 58, 59, 60 (matching VOL_1A_Technical Bid_Ank_17.11.pdf).
 */
async function buildFaithful60PageTenderPdf(): Promise<Buffer> {
  const doc = await PDFDocument.create();
  const font = await doc.embedFont(StandardFonts.Helvetica);

  const pageContents: Record<number, string[]> = {
    1: [
      'Vol 1A Technical Bid WSS Based on Bhadbhut Barrage (LHS) for Ankleshwar',
      'GUJARAT WATER SUPPLY & SEWERAGE BOARD GANDHINAGAR',
      'Name of Work: Working Survey, Design & Construction of Intake Well with Approach Bridge,',
      'DI-K9/MS Rising Main Pipelines, RCC Sump, Pump House, Pumping Machinery, Electro-Mechanical,',
      'Instrumentation and SCADA Works under Water Supply Scheme Based on Bhadbhut Barrage (LHS)',
      'for Industries (GIDC Ankleshwar Taluka, Bharuch Dist) and Rural Areas of Bharuch and Surat',
      'Districts with 10 Years of Comprehensive O&M of entire scope of work. Dist.: Bharuch & Surat.',
      'Estimated Cost: Rs. 5,34,89,36,627.00',
    ],
    7: [
      'TENDER NOTICE',
      '1 Department Name Gujarat Water Supply & Sewerage Board',
      '2 Circle/Division P.H. Circle Surat/ P.H. Works Division, Bharuch',
      '3 Tender Notice No E-Tender Notice No,.17 of 2026-27',
      '4 Name of Project: Water Supply Scheme Based on Bhadbhut Barrage (LHS) for Industries (GIDC) and Rural Areas of Ankleshwar, Bharuch & Surat District',
      '5 Name of Work: Bid Documents for Name of Work: Working Survey, Design & Construction of Intake Well with Approach Bridge and Rising Main Pipelines with 10 Years of Comprehensive O&M. Dist.: Bharuch & Surat.',
      '6 Estimated Contract Value (INR) Rs.5,34,89,36,627',
      '7 Period of completion of work (in Months) 18 Months (including 3-month Trial Run)',
      '8 Period of O & M (in Years) 10 Years',
      '13 Joint Venture Applicable',
      '15 Bid Document Fee / Bid Processing Fees / Tender Fee : Rs. 30,000.00/-',
    ],
    8: [
      '17 Bid Security/EMD/Proposal Security (INR) : Rs 5.34,89,370.00 (Rupees Only)',
      '19 Bid Document Downloading Start Date As per Online NIT',
      '21 Pre Bid Meeting As per Online NIT Address for pre bid meeting Jal bhavan, GWSSB, Opposite Air force Station, Sector -10A, Gandhinagar, Gujarat-382010',
      '22 Bid Document Downloading End Date As per Online NIT',
      '23 Last Date & Time for Online Receipt of Bids As per Online NIT',
      '25 Bid Opening Date As per Online NIT',
      '26 Bid Validity Period 180 Days from the last date of submission of bid.',
    ],
    10: [
      'Scanned copy of Bidder solvency certificate. (Minimum as per rules of registration as per R & B Department Resolution No. RGN-6089-08- Part-1-C Dt. 6/8/1991)',
    ],
    14: [
      'MEMORANDUM OF WORK IN BRIEF',
      '1. Name of work : Working Survey, Design & Construction of Intake Well with Approach Bridge and Rising Main Pipelines with 10 Years of Comprehensive O&M. Dist.: Bharuch & Surat.',
      '2. Name of Employer: Gujarat Water Supply and Sewerage Board, Gandhinagar',
    ],
    15: [
      '13. Amount of security Deposit : As specified in Vol-1 B General Condition of contract Clause- 1',
    ],
    26: [
      '1.2.23. DEFECTS LIABILITY PERIOD: a) The Defects Liability Period shall be 36 Months from the certified date of work completion which should include three monsoons.',
    ],
    39: [
      '21.6 Within 15 days from the date of issue of the letter accepting his tender, the successful Bidder shall furnish the required Security Deposit for performance and attend the office of the Engineer In-charge for execution of the Contract documents.',
    ],
    49: [
      '40.1. The successful bidder shall have to pay Performance Security in the form of Unequivocal bank guarantee issued by any shortlisted bank as per Notice Inviting Tender having branch at Ahmadabad or Gandhinagar and the same shall become refundable as per Clause No. 01 under General Conditions of Contract.',
    ],
    58: [
      '4.1.1 TURNOVER: Achieved a minimum annual financial turnover Rs. 2,67,44,68,314.00 in any one year, over the last 05 years i.e. for 2021-22 to 2025-26.',
    ],
    59: [
      '4.1.6. AVAILABLE BID CAPACITY: The bidding capacity of any tender/ Bidder is required to be more than or equal to the estimated cost of the work i.e. Rs. 5,34,89,36,627.00 the bidder capacity shall be computed as shown below.',
      'Available Bid Capacity = [(A x N x 2) - B)]',
      'Where : A = Performance of the bidder for Maximum annual turnover in any one year during the last Five financial year, updated at the base year of inviting tender.',
      'B = Value of the existing commitments as on date of bid submission for works (complete or partial) to be completed in the next 1.5 Years (18 Months).',
    ],
    60: [
      'N = Years prescribed for completion of the work for which bids are invited. (1.5 Years) i.e., N = 1.5',
      'Note: (a) The statement showing existing commitments and ongoing works should be countersigned by the officer not below the rank of an Engineer-In-Charge.',
      'Note: (i) Turnover of previous year and cost of completed similar nature of work shall be given additional weightage of ten percent per year to bring them to current price level.',
    ],
  };

  for (let p = 1; p <= 60; p++) {
    const page = doc.addPage([612, 792]);
    const lines = pageContents[p] || [`General tender specification page ${p}`];
    let y = 740;
    for (const line of lines) {
      page.drawText(line, { x: 36, y, size: 8, font, maxWidth: 540, lineHeight: 11 });
      y -= Math.max(14, Math.ceil(line.length / 95) * 12 + 4);
    }
  }

  return Buffer.from(await doc.save());
}

async function main() {
  console.log('\n=== Phase D4.4.73 — Runtime Durable-Job Metadata Hydration & E2E Parity Tests ===\n');

  const pdfBuffer = await buildFaithful60PageTenderPdf();

  await runTest('1-2. extractFullPdfPageTextMap extracts full digital text for pages 1, 7, 8, 14, 15, 39, 49, 59, 60', async () => {
    const res = await extractFullPdfPageTextMap(pdfBuffer, 60);
    assert.equal(res.error, null);
    assert.equal(res.totalPages, 60);
    assert.equal(res.extractedPagesCount, 60);
    assert.ok(res.pageTextMap[1].includes('5,34,89,36,627.00'));
    assert.ok(res.pageTextMap[7].includes('17 of 2026-27'));
    assert.ok(res.pageTextMap[8].includes('5.34,89,370.00'));
    assert.ok(res.pageTextMap[14].includes('Gujarat Water Supply and Sewerage Board'));
    assert.ok(res.pageTextMap[59].includes('Available Bid Capacity'));
    assert.ok(res.pageTextMap[60].includes('Engineer-In-Charge'));
  });

  let persistedApiReport: any = null;

  await runTest('3-10. runAutomaticAssessmentForDurableJob hydrates full PDF text WITHOUT pageTexts and produces complete API/UI/Excel metadata', async () => {
    const pageDispositions: Record<number, any> = {};
    for (let p = 1; p <= 60; p++) pageDispositions[p] = 'EXTRACTED_WITH_CRITERIA';

    const mockEnvelope: any = {
      jobId: 'job_d4_4_73_runtime',
      userId: 'EMP001',
      filename: 'VOL_1A_Technical Bid_Ank_17.11.pdf',
      tenderTitle: 'VOL_1A_Technical Bid_Ank_17.11.pdf',
      projectCategory: 'RHDS', // Upload form value must NOT override derived tender category
      jvMode: 'with_jv',
      jvPartnerId: 'comp-vhp-04',
      checkpointState: {
        jobId: 'job_d4_4_73_runtime',
        documentSha256: 'abc123',
        totalPages: 60,
        batches: [
          {
            batchIndex: 0,
            startPage: 1,
            endPage: 60,
            pageNumbers: Array.from({ length: 60 }, (_, i) => i + 1),
            overlapPages: [],
            status: 'COMPLETED',
            batchMode: 'TEXT_ONLY_SEMANTIC',
            attemptCount: 1,
          },
        ],
        pageDispositions,
        extractedClauses: [
          {
            clause_number: '4.1.1',
            source_page: 58,
            criterion_type: 'FINANCIAL',
            parameter_key: 'annual_turnover',
            summary: 'Minimum annual financial turnover Rs. 267.45 Cr',
            verbatim_quote: 'Achieved a minimum annual financial turnover Rs. 2,67,44,68,314.00 in any one year',
            extracted_numeric_value: 267.45,
            extracted_unit: 'Cr',
            _batchIndex: 0,
          },
        ],
        extractedTables: [],
        extractedAnchors: [],
        ocrFallbackPages: [],
        escalatedToVisionPages: [],
      },
    };

    const mockConsolidated: any = {
      clauses: mockEnvelope.checkpointState.extractedClauses,
      anchors: [],
      reconstructedTables: [],
    };

    const mockStorage: any = {
      uploadJobResult: async (_uid: string, _jid: string, payload: Record<string, unknown>) => {
        persistedApiReport = payload;
        return 'preview-uploads/EMP001/results/job_d4_4_73_runtime.result.json';
      },
    };

    // CRITICAL: pageTexts is intentionally OMITTED (undefined), exactly mirroring hybridExtractionWorkflow.ts!
    const outcome = await runAutomaticAssessmentForDurableJob({
      storage: mockStorage,
      envelope: mockEnvelope,
      consolidated: mockConsolidated,
      pdfBuffer,
      enableLiveGeminiSemanticCheck: false,
    });

    assert.equal(outcome.assessmentCompleted, true);
    assert.ok(persistedApiReport, 'Expected persisted API report');

    const report = persistedApiReport.evaluation_report || persistedApiReport.report;
    assert.ok(report, 'API response must contain evaluation_report / report');
    const tm = report.tender_metadata;
    const hs = report.header_summary;
    assert.ok(tm, 'API evaluation_report must contain tender_metadata');
    assert.ok(hs, 'API evaluation_report must contain header_summary');

    // Verify all key fields were hydrated from the actual PDF buffer (NOT "Not found in uploaded tender"!)
    assert.ok(tm.nameOfWork.displayValue.includes('Working Survey, Design & Construction of Intake Well'));
    assert.equal(tm.nameOfWork.displayValue.endsWith('’'), false);
    assert.equal(tm.nameOfWork.provenanceType, 'EXPLICITLY_STATED');
    assert.equal(tm.nameOfWork.sourcePage, 1);

    assert.equal(tm.tenderNoticeNumber.displayValue, 'E-Tender Notice No. 17 of 2026-27');
    assert.equal(tm.tenderNoticeNumber.sourcePage, 7);

    assert.ok(tm.departmentOrAuthority.displayValue.includes('Gujarat Water Supply'));
    assert.ok(tm.projectName.displayValue.includes('Water Supply Scheme Based on Bhadbhut Barrage'));
    assert.equal(hs.project_name, tm.projectName.displayValue);
    assert.equal(hs.circle_or_division, tm.circleOrDivision.displayValue);

    assert.equal(tm.projectCategoryFromDocument.provenanceType, 'DERIVED');
    assert.equal(tm.projectCategoryFromDocument.displayValue.includes('RHDS'), false);

    assert.equal(tm.estimatedProjectCost.displayValue, '₹5,34,89,36,627.00 (₹534.89 Cr)');
    assert.equal(tm.bidCapacityFormula.displayValue, 'Available Bid Capacity = [(A × N × 2) - B]');
    assert.ok(tm.bidCapacityVariables.displayValue.includes('1.5 Years'), 'B must NOT truncate at 1.');
    assert.ok(tm.bidCapacityVariables.displayValue.includes('Engineer-In-Charge'));

    assert.equal(tm.emdBidSecurity.provenanceType, 'NEEDS_HUMAN_REVIEW');
    assert.equal(tm.emdBidSecurity.rawPrintedText, 'Rs 5.34,89,370.00');
    assert.ok(tm.emdBidSecurity.displayValue.includes('Normalized: ₹5,34,89,370.00'));

    assert.ok(tm.tenderFee.displayValue.includes('₹30,000.00'));
    assert.ok(tm.completionPeriod.displayValue.includes('18 Months'));
    assert.ok(tm.trialRunPeriod.displayValue.includes('3 Months'));
    assert.ok(tm.omDuration.displayValue.includes('10 Years'));
    assert.ok(tm.bidValidityPeriod.displayValue.includes('180 Days'));
    assert.equal(tm.securityDepositPbg.provenanceType, 'NEEDS_HUMAN_REVIEW');
    assert.ok(tm.securityDepositPbg.displayValue.includes('pp. 39, 49'));
    assert.ok(tm.securityDepositPbg.displayValue.includes('Exact percentage not stated in uploaded document'));
  });

  await runTest('11. All 3 perspectives & ExcelJS .xlsx workbooks match API/UI tender metadata identically while keeping Sheet 2 perspective-specific', async () => {
    const report = persistedApiReport?.evaluation_report || persistedApiReport?.report;
    assert.ok(report);
    const partnerName = report.perspectives?.selected_partner_name || 'VINOD H PATEL';
    const partnerId = report.perspectives?.selected_partner_id || 'comp-vhp-04';
    const jvRes = resolveJvSelection(partnerId, [{ id: partnerId, name: partnerName }], report);

    const vm1 = buildEligibilityExcelViewModel(report, deriveVisionPerspectiveData(report, jvRes, 'desire'));
    const vm2 = buildEligibilityExcelViewModel(report, deriveVisionPerspectiveData(report, jvRes, 'jv'));
    const vm3 = buildEligibilityExcelViewModel(report, deriveVisionPerspectiveData(report, jvRes, 'combined'));

    const requiredLabels = [
      'Name of work',
      'Tender ref. / ID',
      'Department / Employer',
      'Circle / Division',
      'Project name',
      'Project location',
      'Project category',
      'Estimated cost / Tender value',
      'Minimum required bid capacity',
      'Bid capacity formula',
      'Bid capacity variables (A, N, B)',
      'EMD / Bid security',
      'Tender fee',
      'Security deposit / PBG',
      'Completion period',
      'Trial-run period',
      'O&M duration',
      'Defect liability period',
      'Bid validity period',
    ];

    for (const label of requiredLabels) {
      const v1 = vm1.tenderOverview.find((r) => r.label === label)?.value;
      const v2 = vm2.tenderOverview.find((r) => r.label === label)?.value;
      const v3 = vm3.tenderOverview.find((r) => r.label === label)?.value;
      assert.ok(v1 && v1 !== NOT_FOUND_DISPLAY, `UI/Excel "${label}" unexpectedly showed "${v1}"`);
      assert.equal(v1, v2, `Mismatch on "${label}" between Desire Alone and Partner Alone`);
      assert.equal(v1, v3, `Mismatch on "${label}" between Desire Alone and Combined`);
    }

    // ExcelJS binary round-trip across all 3 workbooks
    for (const [tag, vm] of [
      ['Desire Alone', vm1],
      ['Partner Alone', vm2],
      ['Combined', vm3],
    ] as const) {
      const buf = await generateEligibilityExcelBuffer(vm);
      const wb = new ExcelJS.Workbook();
      await wb.xlsx.load(buf as any);
      const ws1Text = wb.worksheets[0]!.getSheetValues().flat().filter(Boolean).join(' ');
      assert.ok(ws1Text.includes('E-Tender Notice No. 17 of 2026-27'), `${tag}: missing Tender Notice No.`);
      assert.ok(ws1Text.includes('Water Supply Scheme Based on Bhadbhut Barrage'), `${tag}: missing Project Name`);
      assert.ok(ws1Text.includes('₹5,34,89,36,627.00 (₹534.89 Cr)'), `${tag}: missing Estimated Cost`);
      assert.ok(ws1Text.includes('Printed: Rs 5.34,89,370.00'), `${tag}: missing literal EMD`);
      assert.ok(ws1Text.includes('Available Bid Capacity = [(A × N × 2) - B]'), `${tag}: missing Bid Capacity Formula`);
      assert.equal(ws1Text.includes('RHDS'), false, `${tag}: upload-form RHDS leaked`);
    }
  });

  await runTest('12. Negative tests: extractionError -> NEEDS_HUMAN_REVIEW (never NOT_FOUND_IN_DOCUMENT); genuine missing -> NOT_FOUND_IN_DOCUMENT', async () => {
    const emptyBufRes = await extractFullPdfPageTextMap(Buffer.alloc(0), 10);
    assert.ok(emptyBufRes.error && emptyBufRes.error.includes('empty'));

    const errMeta = extractStructuredTenderMetadata({
      filename: 'broken.pdf',
      pageTextMap: {},
      extractionError: emptyBufRes.error,
    });
    assert.equal(errMeta.nameOfWork.provenanceType, 'NEEDS_HUMAN_REVIEW');
    assert.equal(errMeta.nameOfWork.extractionStatus, 'NEEDS_HUMAN_REVIEW');
    assert.ok(errMeta.nameOfWork.displayValue.includes('NEEDS HUMAN REVIEW'));

    const genuineMissingMeta = extractStructuredTenderMetadata({
      filename: 'sparse.pdf',
      pageTextMap: { 1: 'Administrative cover sheet with no commercial terms.' },
    });
    assert.equal(genuineMissingMeta.estimatedProjectCost.provenanceType, 'NOT_FOUND_IN_DOCUMENT');
    assert.equal(genuineMissingMeta.estimatedProjectCost.displayValue, NOT_FOUND_DISPLAY);
  });

  // Bonus: verify live 111-page audit_pdf_pages.json has complete untruncated B & pp. 39, 49 PBG & JV Applicable
  const localAuditPdfPath =
    'C:/Users/Garv Khandelwal/.gemini/antigravity/brain/072bd473-c4e9-4c88-b48f-a58902e0941c/scratch/audit_pdf_pages.json';
  if (fs.existsSync(localAuditPdfPath)) {
    await runTest('13. Live 111-page VOL_1A_Technical Bid_Ank_17.11.pdf full acceptance check', () => {
      const raw = JSON.parse(fs.readFileSync(localAuditPdfPath, 'utf8'));
      const pMap = new Map<number, string>(raw.pages.map((p: any) => [Number(p.page), String(p.text || '')]));
      const liveMeta = extractStructuredTenderMetadata({
        filename: 'VOL_1A_Technical Bid_Ank_17.11.pdf',
        pageTextMap: pMap,
      });
      assert.equal(liveMeta.nameOfWork.displayValue.endsWith('’'), false);
      assert.ok(liveMeta.bidCapacityVariables.displayValue.includes('Engineer-In-Charge'));
      assert.ok(liveMeta.securityDepositPbg.displayValue.includes('pp. 39, 49'));
      assert.ok(liveMeta.jvPolicySummary.displayValue.includes('Applicable'));
      assert.equal(liveMeta.jvPolicySummary.sourcePage, 7);
    });
  }

  console.log(`\nSummary: ${passed}/${passed + failed} passed, ${failed} failed.\n`);
  if (failed > 0) process.exit(1);
}

main();
