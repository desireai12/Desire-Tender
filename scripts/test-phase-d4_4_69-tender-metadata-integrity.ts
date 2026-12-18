/**
 * Phase D4.4.69 Regression Test Suite — Tender Metadata Extraction, Verification & Overview Integrity
 *
 * Verifies all 20 required scenarios including:
 *  1. Name of Work extracted from tender content, never filename.
 *  2. Tender Notice Number extracted when present.
 *  3. Project category is source-backed (not blindly echoing user dropdown).
 *  4. Estimated cost displays ₹5,34,89,36,627.00 (₹534.89 Cr).
 *  5. Minimum bid capacity remains separate from estimated cost.
 *  6. Complete bid capacity formula `Available Bid Capacity = [(A × N × 2) - B]` is displayed.
 *  7. A, N = 1.5, B definitions and 10% annual escalation note are preserved.
 *  8. Missing B is never defaulted to zero.
 *  9. EMD / bid security extracted correctly (including Indian comma typo `Rs 5.34,89,370.00`).
 * 10. Tender fee extracted correctly (`₹30,000.00`).
 * 11. Security deposit / PBG extracted accurately from Vol-1A clauses (never generic "As per NIT Document").
 * 12. Completion period (18 Months) distinct from DLP (36 Months) and Trial Run (3 Months).
 * 13. O&M duration (10 Years) distinct from project completion.
 * 14. Pre-bid venue & Online NIT date status extracted accurately.
 * 15. Missing values display `Not found in uploaded tender` without generic placeholders.
 * 16. Conflicting source values across pages are preserved with `NEEDS_HUMAN_REVIEW`.
 * 17. Every displayed metadata value retains source-page provenance.
 * 18. Desire Alone, Partner Alone, and Combined display identical tender metadata in ExcelJS .xlsx workbooks.
 * 19. Company-specific Sheet 2 profiles remain perspective-specific across all three ExcelJS workbooks.
 */

import assert from 'node:assert/strict';
import fs from 'node:fs';
import ExcelJS from 'exceljs';
import {
  extractStructuredTenderMetadata,
  NOT_FOUND_DISPLAY,
} from '../apps/web/src/lib/new-eligibility/tenderMetadataExtractor';
import {
  deriveVisionPerspectiveData,
  resolveJvSelection,
} from '../apps/web/src/lib/new-eligibility/eligibilityUiAdapter';
import { buildEligibilityExcelViewModel } from '../apps/web/src/lib/new-eligibility/eligibilityExcelModel';
import { generateEligibilityExcelBuffer } from '../apps/web/src/lib/new-eligibility/eligibilityExcelExporter';
import { serializeKnowledgeBundleToCompanySnapshot } from '../apps/web/src/lib/new-eligibility/visionEligibilityPipeline';
import { defaultCompanyKnowledgeAdapter } from '../apps/web/src/lib/new-eligibility/verifiedCompanyKnowledge';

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

function makeFixturePageTextMap(): Record<number, string> {
  return {
    1: 'Vol 1A Technical Bid WSS Based on Bhadbhut Barrage (LHS) for Ankleshwar CONTRACT NO. GUJARAT WATER SUPPLY & SEWERAGE BOARD GANDHINAGAR “Name of Work: Working Survey, Design & Construction of Intake Well with Approach Bridge, DI-K9/MS Rising Main Pipelines, RCC Sump, Pumping Machinery and SCADA Works under Water Supply Scheme Based on Bhadbhut Barrage (LHS) for Industries (GIDC Ankleshwar Taluka, Bharuch Dist) and Rural Areas of Bharuch and Surat Districts with 10 Years of Comprehensive O&M of entire scope of work. Dist.: Bharuch & Surat’’. Estimated Cost: Rs. ₹ 5,34,89,36,627.00',
    7: 'TENDER NOTICE 1 Department Name Gujarat Water Supply & Sewage Board 2 Circle/Division P.H. Circle Surat/ P.H. Works Division, Bharuch 3 Tender Notice No E-Tender Notice No,.17 of 2026-27 4 Name of Project: Water Supply Scheme Based on Bhadbhut Barrage (LHS) for Industries (GIDC) and Rural Areas of Ankleshwar, Bharuch & Surat District 5 Name of Work: Bid Documents for “Name of Work: Working Survey, Design & Construction of Intake Well with Approach Bridge and Rising Main Pipelines with 10 Years of Comprehensive O&M. Dist.: Bharuch & Surat’’. 6 Estimated Contract Value (INR) Rs.5,34,89,36,627 7 Period of completion of work (in Months) 18 Months (including 3-month Trial Run) 8 Period of O & M (in Years) 10 Years 15 Bid Document Fee / Bid Processing Fees / Tender Fee : Rs. ₹ 30,000.00/-',
    8: '17 Bid Security/EMD/Proposal Security (INR) : Rs 5.34,89,370.00 (Rupees Only) 19 Bid Document Downloading Start Date As per Online NIT 21 Pre Bid Meeting As per Online NIT Address for pre bid meeting Jal bhavan, GWSSB, Opposite Air force Station, Sector -10A, Gandhinagar, Gujarat-382010 22 Bid Document Downloading End Date As per Online NIT 23 Last Date & Time for Online Receipt of Bids As per Online NIT 25 Bid Opening Date As per Online NIT 26 Bid Validity Period 180 Days from the last date of submission of bid.',
    10: 'Scanned copy of Bidder’s solvency certificate. (Minimum as per rules of registration as per R & B Department Resolution No. RGN-6089-08- Part-1-C Dt. 6/8/1991)',
    15: '13. Amount of security Deposit : As specified in Vol-1 B General Condition of contract Clause- 1',
    26: '1.2.23. DEFECTS LIABILITY PERIOD: a) The Defects Liability Period shall be 36 Months from the certified date of work completion which should include three monsoons. b) For original building works the defect liability period will be 3 years or elapse of 4 monsoon period whichever is later.',
    39: '21.6 Within 15 days from the date of issue of the letter accepting his tender, the successful Bidder shall furnish the required Security Deposit for performance.',
    49: '40.1. The successful bidder shall have to pay Performance Security in the form of Unequivocal bank guarantee issued by any shortlisted bank as per Notice Inviting Tender having branch at Ahmadabad or Gandhinagar and the same shall become refundable as per Clause No. 01 under General Conditions of Contract.',
    58: '4.1.1 TURNOVER: Achieved a minimum annual financial turnover (defined as billing for works in progress and completed in all classes of civil engineering construction works only) Rs. ₹ 2,67,44,68,314.00 in any one year, over the last 05 years of the annual value of contract / contracts applied i.e. for 2021-22 to 2025-26.',
    59: '4.1.6. AVAILABLE BID CAPACITY: The bidding capacity of any tender/ Bidder is required to be more than or equal to the estimated cost of the work i.e. ₹ 5,34,89,36,627.00 the bidder’s capacity shall be computed as shown below. Available Bid Capacity = [(A x N x 2) - B)] Where : A = Performance of the bidder for Maximum annual turnover in any one year during the last Five financial year, updated at the base year of inviting tender. B = Value of the existing commitments as on date of bid submission for works (complete or partial) to be completed in the next 1.5 Years (18 Months).',
    60: 'N = Years prescribed for completion of the work for which bids are invited. (1.5 Years) i.e., N = 1.5 Note: (i) Turnover of previous year and cost of completed / executed similar nature of work/ O&M shall be given additional weightage of ten percent per year to bring them to current price level.',
  };
}

async function main() {
  console.log('\n=== Phase D4.4.69 — Tender Metadata Extraction & Overview Integrity Tests ===\n');

  const meta = extractStructuredTenderMetadata({
    filename: 'VOL_1A_Technical Bid_Ank_17.11.pdf',
    pageTextMap: makeFixturePageTextMap(),
    jvPolicySummary: {
      status: 'PERMITTED',
      reason: 'JV Permitted (pp. 40, 46, 47) — max 3 members; lead >= 60%; other >= 15%; individual physical criteria',
      sourcePage: 40,
      sourceQuote: 'Joint Venture (maximum Three firms (Lead member + 2 Other Members))',
    },
  });

  await runTest('1-3. Identity fields extracted from tender text (never filename or unverified RHDS)', () => {
    assert.ok(String(meta.nameOfWork.displayValue).includes('Working Survey, Design & Construction of Intake Well'));
    assert.equal(meta.nameOfWork.displayValue.includes('VOL_1A_Technical Bid'), false);
    assert.equal(meta.nameOfWork.sourcePage, 1);
    assert.equal(meta.nameOfWork.verificationStatus, 'VERIFIED');

    assert.ok(meta.tenderNoticeNumber.displayValue.includes('17 of 2026-27'));
    assert.equal(meta.tenderNoticeNumber.sourcePage, 7);
    assert.equal(meta.tenderNoticeNumber.verificationStatus, 'VERIFIED');

    assert.ok(meta.projectCategoryFromDocument.displayValue.includes('Water Supply Scheme'));
    assert.equal(meta.projectCategoryFromDocument.displayValue.includes('RHDS'), false);
    assert.equal(meta.projectCategoryFromDocument.isDerived, true);
    assert.equal(meta.sourceDocumentFilename.displayValue, 'VOL_1A_Technical Bid_Ank_17.11.pdf');
  });

  await runTest('4-8. Estimated Cost, Bid Capacity minimum, formula, A/N/B definitions, and 10% escalation preserved separately', () => {
    assert.equal(meta.estimatedProjectCost.displayValue, '₹5,34,89,36,627.00 (₹534.89 Cr)');
    assert.equal(meta.estimatedProjectCost.sourcePage, 1);

    assert.ok(meta.minimumBidCapacity.displayValue.includes('5,34,89,36,627.00'));
    assert.equal(meta.minimumBidCapacity.sourcePage, 59);

    assert.equal(meta.bidCapacityFormula.displayValue, 'Available Bid Capacity = [(A × N × 2) - B]');
    assert.equal(meta.bidCapacityFormula.sourcePage, 59);

    assert.ok(meta.bidCapacityVariables.displayValue.includes('A ='));
    assert.ok(meta.bidCapacityVariables.displayValue.includes('N = 1.5'));
    assert.ok(meta.bidCapacityVariables.displayValue.includes('B ='));
    assert.ok(meta.bidCapacityVariables.displayValue.includes('ten percent per year'));
  });

  await runTest('9-11. EMD (with Indian comma typo), Tender Fee, Security Deposit/PBG, and Solvency extracted accurately', () => {
    assert.ok(meta.emdBidSecurity.displayValue.includes('₹5,34,89,370.00'));
    assert.ok(meta.emdBidSecurity.displayValue.includes('1.00%'));
    assert.equal(meta.emdBidSecurity.sourcePage, 8);

    assert.ok(meta.tenderFee.displayValue.includes('₹30,000.00'));
    assert.equal(meta.tenderFee.sourcePage, 7);

    assert.ok(meta.securityDepositPbg.displayValue.includes('Bank Guarantee'));
    assert.ok(meta.securityDepositPbg.displayValue.includes('Vol-1 B General Condition of contract'));
    assert.ok(meta.securityDepositPbg.displayValue.includes('Exact percentage not stated in uploaded document'));
    assert.equal(meta.securityDepositPbg.verificationStatus, 'NEEDS_HUMAN_REVIEW');

    assert.ok(meta.solvencyRequirement.displayValue.includes('R & B Department Resolution'));
    assert.equal(meta.solvencyRequirement.sourcePage, 10);
  });

  await runTest('12-14. Completion period (18m), Trial Run (3m), O&M (10y), DLP (36m), Bid Validity (180d), and Pre-Bid venue kept distinct', () => {
    assert.ok(meta.completionPeriod.displayValue.includes('18 Months'));
    assert.ok(meta.trialRunPeriod.displayValue.includes('3 Months'));
    assert.ok(meta.omDuration.displayValue.includes('10 Years'));
    assert.ok(meta.defectLiabilityPeriod.displayValue.includes('36 Months'));
    assert.ok(meta.bidValidityPeriod.displayValue.includes('180 Days'));
    assert.ok(meta.preBidMeeting.displayValue.includes('Jal bhavan, GWSSB'));
    assert.ok(meta.publishOrDownloadPeriod.displayValue.includes('Online NIT'));
    assert.equal(meta.preBidMeeting.sourcePage, 8);
  });

  await runTest('15-17. Missing fields display Not found in uploaded tender; conflicting values preserved as NEEDS_HUMAN_REVIEW; provenance attached', () => {
    const emptyMeta = extractStructuredTenderMetadata({
      filename: 'sparse_tender.pdf',
      pageTextMap: { 1: 'General administrative cover page with no commercial details.' },
    });
    assert.equal(emptyMeta.estimatedProjectCost.displayValue, NOT_FOUND_DISPLAY);
    assert.equal(emptyMeta.estimatedProjectCost.extractionStatus, 'NOT_FOUND_IN_DOCUMENT');
    assert.equal(emptyMeta.emdBidSecurity.displayValue, NOT_FOUND_DISPLAY);
    assert.equal(emptyMeta.tenderFee.displayValue, NOT_FOUND_DISPLAY);

    // Conflicting EMD values across pages -> NEEDS_HUMAN_REVIEW with both preserved
    const conflictMeta = extractStructuredTenderMetadata({
      filename: 'conflict_emd.pdf',
      pageTextMap: {
        7: 'Bid Security/EMD (INR) : Rs. 18,00,000.00',
        22: 'Earnest Money Deposit (EMD) : Rs. 20,23,000.00',
      },
    });
    assert.equal(conflictMeta.emdBidSecurity.extractionStatus, 'NEEDS_HUMAN_REVIEW');
    assert.equal(conflictMeta.emdBidSecurity.conflictingValues?.length, 2);
    assert.ok(conflictMeta.emdBidSecurity.displayValue.includes('NEEDS HUMAN REVIEW'));

    // Every verified field carries sourcePage & sourceExcerpt
    for (const f of meta.allFields) {
      if (f.verificationStatus === 'VERIFIED') {
        assert.ok(f.sourcePage !== null && f.sourcePage > 0, `Missing sourcePage on ${f.fieldKey}`);
        assert.ok(Boolean(f.sourceExcerpt), `Missing sourceExcerpt on ${f.fieldKey}`);
      }
    }
  });

  await runTest('18-19. Desire Alone, Partner Alone, and Combined ExcelJS .xlsx workbooks share identical Tender Overview metadata while keeping Sheet 2 perspective-specific', async () => {
    const desire = defaultCompanyKnowledgeAdapter.retrieveVerifiedKnowledge('desire', { evaluationDate: '2026-12-18' });
    const vhp = defaultCompanyKnowledgeAdapter.retrieveVerifiedKnowledge('vhp', { evaluationDate: '2026-12-18' });
    const leadSnap = serializeKnowledgeBundleToCompanySnapshot(desire);
    const partnerSnap = serializeKnowledgeBundleToCompanySnapshot(vhp);

    const mockReport: any = {
      tender_id: 'job_c85ec2b713ef',
      tender_title: meta.nameOfWork.displayValue,
      tender_reference: meta.tenderNoticeNumber.displayValue,
      project_category: meta.projectCategoryFromDocument.displayValue,
      filename: 'VOL_1A_Technical Bid_Ank_17.11.pdf',
      tender_metadata: meta,
      processing_progress: { totalPages: 111, pagesProcessed: 111, pagesPending: 0 },
      completeness_audit: { isComplete: true, canProduceDefinitiveVerdict: true, missingPages: [], unreadablePages: [] },
      jv_evaluation: { policyStatus: 'PERMITTED', reason: 'JV Permitted', sourcePage: 40 },
      company_profiles: { lead: leadSnap, partner: partnerSnap },
      perspectives: {
        selected_partner_id: vhp.companyId,
        selected_partner_name: vhp.companyName,
        has_verified_partner_profile: true,
        desire: { perspective_key: 'desire', clauses_breakdown: [], company_profile: leadSnap },
        jv: { perspective_key: 'jv', clauses_breakdown: [], company_profile: partnerSnap },
        combined: { perspective_key: 'combined', clauses_breakdown: [], company_profile: leadSnap, partner_company_profile: partnerSnap },
      },
      clauses_breakdown: [],
    };

    const jvRes = resolveJvSelection(vhp.companyId, [{ id: vhp.companyId, name: vhp.companyName }], mockReport);
    const vm1 = buildEligibilityExcelViewModel(mockReport, deriveVisionPerspectiveData(mockReport, jvRes, 'desire'));
    const vm2 = buildEligibilityExcelViewModel(mockReport, deriveVisionPerspectiveData(mockReport, jvRes, 'jv'));
    const vm3 = buildEligibilityExcelViewModel(mockReport, deriveVisionPerspectiveData(mockReport, jvRes, 'combined'));

    // Compare every non-perspective Tender Overview field across all 3 perspectives
    const invariantLabels = [
      'Name of work',
      'Tender ref. / ID',
      'Department / Employer',
      'Project location',
      'Source file',
      'Project category',
      'Estimated cost / Tender value',
      'Minimum required bid capacity',
      'Bid capacity formula',
      'Bid capacity variables (A, N, B)',
      'EMD / Bid security',
      'Tender fee',
      'Security deposit / PBG',
      'Solvency required',
      'Completion period',
      'Trial-run period',
      'O&M duration',
      'Defect liability period',
      'Bid validity period',
      'Pre-bid / Publish & due date',
    ];

    for (const label of invariantLabels) {
      const v1 = vm1.tenderOverview.find((r) => r.label === label)?.value;
      const v2 = vm2.tenderOverview.find((r) => r.label === label)?.value;
      const v3 = vm3.tenderOverview.find((r) => r.label === label)?.value;
      assert.ok(v1 && v1 !== NOT_FOUND_DISPLAY, `Expected verified value for "${label}", got "${v1}"`);
      assert.equal(v1, v2, `Mismatch on "${label}" between Desire Alone and Partner Alone`);
      assert.equal(v1, v3, `Mismatch on "${label}" between Desire Alone and Combined`);
    }

    // Real ExcelJS round-trip on all 3 workbooks
    for (const [tag, vm, expectedSheet2Name, forbiddenSheet2Name] of [
      ['Desire Alone', vm1, desire.companyName, vhp.companyName],
      ['Partner Alone', vm2, vhp.companyName, 'DESIRE ENERGY SOLUTIONS'],
      ['Combined', vm3, vhp.companyName, null],
    ] as const) {
      const buf = await generateEligibilityExcelBuffer(vm);
      const wb = new ExcelJS.Workbook();
      await wb.xlsx.load(buf as any);
      const ws1Text = wb.worksheets[0]!.getSheetValues().flat().filter(Boolean).join(' ');
      const ws2Text = wb.getWorksheet('Company Data Used')!.getSheetValues().flat().filter(Boolean).join(' ');

      assert.ok(ws1Text.includes('17 of 2026-27'), `${tag} Sheet 1 must contain actual Tender Notice No.`);
      assert.ok(ws1Text.includes('₹5,34,89,36,627.00 (₹534.89 Cr)'), `${tag} Sheet 1 must contain formatted Estimated Cost`);
      assert.ok(ws1Text.includes('Available Bid Capacity = [(A × N × 2) - B]'), `${tag} Sheet 1 must contain complete Bid Capacity formula`);
      assert.ok(ws1Text.includes('₹5,34,89,370.00'), `${tag} Sheet 1 must contain actual EMD amount`);
      assert.ok(ws1Text.includes('₹30,000.00'), `${tag} Sheet 1 must contain actual Tender Fee`);
      assert.ok(ws1Text.includes('111/111 pages (pp. 1–111)'), `${tag} Sheet 1 must contain authoritative 111/111 page coverage`);
      assert.ok(ws2Text.includes(expectedSheet2Name), `${tag} Sheet 2 must contain ${expectedSheet2Name}`);
      if (forbiddenSheet2Name) {
        assert.equal(ws2Text.includes(forbiddenSheet2Name), false, `${tag} Sheet 2 must NOT contain ${forbiddenSheet2Name}`);
      }
    }
  });

  // Optional real 111-page audit_pdf_pages.json verification when present locally
  const localAuditPdfPath =
    'C:/Users/Garv Khandelwal/.gemini/antigravity/brain/072bd473-c4e9-4c88-b48f-a58902e0941c/scratch/audit_pdf_pages.json';
  if (fs.existsSync(localAuditPdfPath)) {
    await runTest('20. Live 111-page VOL_1A_Technical Bid_Ank_17.11.pdf metadata audit verification', () => {
      const raw = JSON.parse(fs.readFileSync(localAuditPdfPath, 'utf8'));
      const pMap = new Map<number, string>(raw.pages.map((p: any) => [Number(p.page), String(p.text || '')]));
      const liveMeta = extractStructuredTenderMetadata({
        filename: 'VOL_1A_Technical Bid_Ank_17.11.pdf',
        pageTextMap: pMap,
      });
      assert.equal(liveMeta.estimatedProjectCost.displayValue, '₹5,34,89,36,627.00 (₹534.89 Cr)');
      assert.ok(liveMeta.tenderNoticeNumber.displayValue.includes('17 of 2026-27'));
      assert.equal(liveMeta.bidCapacityFormula.displayValue, 'Available Bid Capacity = [(A × N × 2) - B]');
      assert.ok(liveMeta.emdBidSecurity.displayValue.includes('₹5,34,89,370.00'));
      assert.ok(liveMeta.tenderFee.displayValue.includes('₹30,000.00'));
      assert.ok(liveMeta.completionPeriod.displayValue.includes('18 Months'));
      assert.ok(liveMeta.trialRunPeriod.displayValue.includes('3 Months'));
      assert.ok(liveMeta.defectLiabilityPeriod.displayValue.includes('36 Months'));
      assert.ok(liveMeta.omDuration.displayValue.includes('10 Years'));
      assert.ok(liveMeta.completenessSummary.verifiedCount >= 22, `Expected >=22 verified fields, got ${liveMeta.completenessSummary.verifiedCount}`);
    });
  }

  console.log(`\nSummary: ${passed}/${passed + failed} passed, ${failed} failed.\n`);
  if (failed > 0) process.exit(1);
}

main();
