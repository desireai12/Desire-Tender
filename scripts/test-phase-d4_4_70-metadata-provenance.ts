/**
 * Phase D4.4.70 Regression Test Suite — Tender Metadata Provenance & Verification Hardening
 *
 * Verifies all 14 required provenance hardening guarantees:
 *  1. Explicit provenance types: EXPLICITLY_STATED, NORMALIZED, DERIVED, NOT_FOUND_IN_DOCUMENT, NEEDS_HUMAN_REVIEW.
 *  2. Verbatim fields (Name of Work, Department, Completion, DLP, O&M, Bid Validity) marked EXPLICITLY_STATED.
 *  3. Standardized currency/formula fields (Estimated Cost, Tender Fee, Bid Capacity Formula) marked NORMALIZED with rawPrintedText.
 *  4. Project Category inferred from scope text marked DERIVED (never EXPLICITLY_STATED, never upload-form RHDS).
 *  5. EMD with ambiguous PDF punctuation ("Rs 5.34,89,370.00", p.8 Item 17) preserves printed text, normalized value,
 *     calculated % (~1.00%), discrepancy (+₹3.73 vs exact 1%), and flags NEEDS_HUMAN_REVIEW (never silently corrected).
 *  6. Clean EMD punctuation ("Rs. 18,00,000.00") marked NORMALIZED & VERIFIED with printed text and derived % separate.
 *  7. Conflicting EMD values across pages flagged NEEDS_HUMAN_REVIEW with all conflictingValues preserved.
 *  8. PBG / Security Deposit distinguishes Vol-1A explicit Bank Guarantee (15 days of LOA, pp. 39, 49) vs
 *     Vol-1B GCC Clause 1 reference (pp. 15, 49) vs missing % (Volume-1B not uploaded), marked NEEDS_HUMAN_REVIEW.
 *  9. Explicit PBG percentage in PDF marked EXPLICITLY_STATED & VERIFIED.
 * 10. Missing fields marked NOT_FOUND_IN_DOCUMENT; upload-form RHDS never leaked into Tender Overview.
 * 11. completenessSummary accurately counts explicitlyStatedCount, normalizedCount, derivedCount, needsReviewCount, notFoundCount.
 * 12. NEEDS_HUMAN_REVIEW metadata fields surface in Section 9 unclearAndAudit with [METADATA REVIEW].
 * 13. All 3 ExcelJS .xlsx workbooks (Desire Alone, Partner Alone, Combined) have 100% identical Tender Overview metadata &
 *     provenance while keeping Sheet 2 company data strictly perspective-specific.
 * 14. Live 111-page VOL_1A_Technical Bid_Ank_17.11.pdf (audit_pdf_pages.json) provenance verification.
 */

import assert from 'node:assert/strict';
import fs from 'node:fs';
import ExcelJS from 'exceljs';
import {
  extractStructuredTenderMetadata,
  NOT_FOUND_DISPLAY,
  type MetadataProvenanceType,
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
  console.log('\n=== Phase D4.4.70 — Tender Metadata Provenance & Verification Hardening Tests ===\n');

  const meta = extractStructuredTenderMetadata({
    filename: 'VOL_1A_Technical Bid_Ank_17.11.pdf',
    pageTextMap: makeFixturePageTextMap(),
    jvPolicySummary: {
      status: 'PERMITTED',
      reason: 'JV Permitted (pp. 40, 46, 47)',
      sourcePage: 40,
      sourceQuote: 'Joint Venture (maximum Three firms)',
    },
  });

  const VALID_PROVENANCE = new Set<MetadataProvenanceType>([
    'EXPLICITLY_STATED',
    'NORMALIZED',
    'DERIVED',
    'NOT_FOUND_IN_DOCUMENT',
    'NEEDS_HUMAN_REVIEW',
  ]);

  await runTest('1. Every metadata field carries a valid explicit provenanceType classification', () => {
    for (const f of meta.allFields) {
      assert.ok(VALID_PROVENANCE.has(f.provenanceType), `Invalid provenanceType "${f.provenanceType}" on ${f.fieldKey}`);
    }
  });

  await runTest('2. Verbatim printed fields are classified EXPLICITLY_STATED with sourcePage & rawPrintedText', () => {
    const explicitFields = [
      meta.nameOfWork,
      meta.departmentOrAuthority,
      meta.circleOrDivision,
      meta.projectName,
      meta.completionPeriod,
      meta.trialRunPeriod,
      meta.defectLiabilityPeriod,
      meta.omDuration,
      meta.bidValidityPeriod,
    ];
    for (const f of explicitFields) {
      assert.equal(f.provenanceType, 'EXPLICITLY_STATED', `Expected EXPLICITLY_STATED on ${f.fieldKey}, got ${f.provenanceType}`);
      assert.equal(f.verificationStatus, 'VERIFIED');
      assert.ok(f.sourcePage !== null && f.sourcePage > 0);
      assert.ok(Boolean(f.rawPrintedText));
    }
  });

  await runTest('3. Standardized currency/formula fields are classified NORMALIZED and retain rawPrintedText', () => {
    assert.equal(meta.estimatedProjectCost.provenanceType, 'NORMALIZED');
    assert.equal(meta.estimatedProjectCost.normalizedValue, '₹5,34,89,36,627.00 (₹534.89 Cr)');
    assert.ok(meta.estimatedProjectCost.rawPrintedText?.includes('5,34,89,36,627'));

    assert.equal(meta.tenderFee.provenanceType, 'NORMALIZED');
    assert.ok(meta.tenderFee.normalizedValue?.includes('₹30,000.00'));
    assert.ok(Boolean(meta.tenderFee.rawPrintedText));

    assert.equal(meta.bidCapacityFormula.provenanceType, 'NORMALIZED');
    assert.equal(meta.bidCapacityFormula.displayValue, 'Available Bid Capacity = [(A × N × 2) - B]');
    assert.ok(meta.bidCapacityFormula.rawPrintedText?.includes('[(A x N x 2) - B)]'));
  });

  await runTest('4. Project Category inferred from scope text is DERIVED (never EXPLICITLY_STATED, never upload-form RHDS)', () => {
    assert.equal(meta.projectCategoryFromDocument.provenanceType, 'DERIVED');
    assert.equal(meta.projectCategoryFromDocument.isDerived, true);
    assert.notEqual(meta.projectCategoryFromDocument.provenanceType, 'EXPLICITLY_STATED');
    assert.ok(meta.projectCategoryFromDocument.displayValue.includes('Water Supply Scheme (EPC with Comprehensive O&M)'));
    assert.ok(meta.projectCategoryFromDocument.displayValue.includes('[Derived from scope text]'));
    assert.equal(meta.projectCategoryFromDocument.displayValue.includes('RHDS'), false);
    assert.ok(meta.projectCategoryFromDocument.derivationNote?.includes('not explicitly printed'));
    assert.equal(meta.projectCategoryFromDocument.sourcePage, 1);
  });

  await runTest('5. EMD ambiguous PDF punctuation ("Rs 5.34,89,370.00") is preserved, normalized separately, % calculated, discrepancy noted, and flagged NEEDS_HUMAN_REVIEW', () => {
    const emd = meta.emdBidSecurity;
    assert.equal(emd.provenanceType, 'NEEDS_HUMAN_REVIEW');
    assert.equal(emd.verificationStatus, 'NEEDS_HUMAN_REVIEW');
    assert.equal(emd.sourcePage, 8);
    assert.equal(emd.rawPrintedText, 'Rs 5.34,89,370.00');
    assert.equal(emd.normalizedValue, '₹5,34,89,370.00 (₹5.35 Cr)');
    assert.equal(emd.calculatedPercentage, '~1.00% of Estimated Cost');
    assert.ok(emd.discrepancyNote?.includes('Ambiguous PDF punctuation'));
    assert.ok(emd.discrepancyNote?.includes('+₹3.73'));
    assert.ok(emd.displayValue.includes('Printed: Rs 5.34,89,370.00'));
    assert.ok(emd.displayValue.includes('Normalized: ₹5,34,89,370.00 (₹5.35 Cr)'));
    assert.ok(emd.displayValue.includes('~1.00%'));
    assert.ok(emd.displayValue.includes('NEEDS HUMAN REVIEW'));
  });

  await runTest('6. Clean EMD punctuation ("Rs. 18,00,000.00") is NORMALIZED & VERIFIED without false typo review flag', () => {
    const cleanMeta = extractStructuredTenderMetadata({
      filename: 'clean_emd.pdf',
      pageTextMap: {
        1: 'Estimated Cost: Rs. 18,00,00,000.00',
        8: '17 Bid Security/EMD (INR) : Rs. 18,00,000.00',
      },
    });
    assert.equal(cleanMeta.emdBidSecurity.provenanceType, 'NORMALIZED');
    assert.equal(cleanMeta.emdBidSecurity.verificationStatus, 'VERIFIED');
    assert.equal(cleanMeta.emdBidSecurity.rawPrintedText, 'Rs. 18,00,000.00');
    assert.equal(cleanMeta.emdBidSecurity.normalizedValue, '₹18,00,000.00 (₹0.18 Cr)');
    assert.equal(cleanMeta.emdBidSecurity.calculatedPercentage, '~1.00% of Estimated Cost');
  });

  await runTest('7. Conflicting EMD values across pages flagged NEEDS_HUMAN_REVIEW with both conflictingValues preserved', () => {
    const conflictMeta = extractStructuredTenderMetadata({
      filename: 'conflict_emd.pdf',
      pageTextMap: {
        7: 'Bid Security/EMD (INR) : Rs. 18,00,000.00',
        22: 'Earnest Money Deposit (EMD) : Rs. 20,23,000.00',
      },
    });
    assert.equal(conflictMeta.emdBidSecurity.provenanceType, 'NEEDS_HUMAN_REVIEW');
    assert.equal(conflictMeta.emdBidSecurity.verificationStatus, 'NEEDS_HUMAN_REVIEW');
    assert.equal(conflictMeta.emdBidSecurity.conflictingValues?.length, 2);
  });

  await runTest('8. PBG / Security Deposit clearly distinguishes Vol-1A explicit clause vs Vol-1B reference vs missing percentage (NEEDS_HUMAN_REVIEW)', () => {
    const pbg = meta.securityDepositPbg;
    assert.equal(pbg.provenanceType, 'NEEDS_HUMAN_REVIEW');
    assert.equal(pbg.verificationStatus, 'NEEDS_HUMAN_REVIEW');
    assert.ok(pbg.displayValue.includes('Unequivocal Bank Guarantee required within 15 days of LOA'));
    assert.ok(pbg.displayValue.includes('Vol-1 B General Condition of contract'));
    assert.ok(pbg.displayValue.includes('Exact percentage not stated in uploaded document'));
    assert.ok(pbg.displayValue.includes('[NEEDS HUMAN REVIEW]'));
    assert.ok(pbg.externalReferenceNote?.includes('Vol-1 B'));
    // Must NEVER invent a percentage like 5% or 10%
    assert.equal(/\b\d+\s*%/.test(pbg.displayValue), false);
  });

  await runTest('9. Explicit PBG percentage printed in PDF is marked EXPLICITLY_STATED & VERIFIED', () => {
    const explicitPbgMeta = extractStructuredTenderMetadata({
      filename: 'explicit_pbg.pdf',
      pageTextMap: {
        12: 'Performance Bank Guarantee shall be 5% of the accepted contract value within 15 days of LOA.',
      },
    });
    assert.equal(explicitPbgMeta.securityDepositPbg.provenanceType, 'EXPLICITLY_STATED');
    assert.equal(explicitPbgMeta.securityDepositPbg.verificationStatus, 'VERIFIED');
    assert.equal(explicitPbgMeta.securityDepositPbg.extractedValue, '5%');
  });

  await runTest('10. Missing fields are NOT_FOUND_IN_DOCUMENT and upload-form RHDS never leaks into Tender Overview', () => {
    const sparseMeta = extractStructuredTenderMetadata({
      filename: 'sparse.pdf',
      pageTextMap: { 1: 'Cover sheet only without scope or commercial numbers.' },
    });
    assert.equal(sparseMeta.projectCategoryFromDocument.provenanceType, 'NOT_FOUND_IN_DOCUMENT');
    assert.equal(sparseMeta.projectCategoryFromDocument.displayValue, NOT_FOUND_DISPLAY);

    const mockReport: any = {
      tender_id: 'job_sparse',
      filename: 'sparse.pdf',
      project_category: 'RHDS', // Upload form value must NOT leak as authoritative tender category
      tender_metadata: sparseMeta,
      clauses_breakdown: [],
    };
    const jvRes = resolveJvSelection('', [], mockReport);
    const vm = buildEligibilityExcelViewModel(mockReport, deriveVisionPerspectiveData(mockReport, jvRes, 'desire'));
    const catRow = vm.tenderOverview.find((r) => r.label === 'Project category');
    assert.equal(catRow?.value, NOT_FOUND_DISPLAY);
    assert.equal(catRow?.value.includes('RHDS'), false);
  });

  await runTest('11. completenessSummary accurately counts all provenance buckets', () => {
    const s = meta.completenessSummary;
    assert.equal(
      s.explicitlyStatedCount + s.normalizedCount + s.derivedCount + s.needsReviewCount + s.notFoundCount,
      s.totalFields
    );
    assert.ok(s.explicitlyStatedCount >= 10);
    assert.ok(s.normalizedCount >= 5);
    assert.equal(s.derivedCount, 1); // Project Category
    assert.equal(s.needsReviewCount, 2); // EMD punctuation + PBG Vol-1B missing %
  });

  await runTest('12-13. All 3 ExcelJS .xlsx workbooks share identical Tender Overview metadata & provenance + Section 9 [METADATA REVIEW], while Sheet 2 remains perspective-specific', async () => {
    const desire = defaultCompanyKnowledgeAdapter.retrieveVerifiedKnowledge('desire', { evaluationDate: '2026-12-18' });
    const vhp = defaultCompanyKnowledgeAdapter.retrieveVerifiedKnowledge('vhp', { evaluationDate: '2026-12-18' });
    const leadSnap = serializeKnowledgeBundleToCompanySnapshot(desire);
    const partnerSnap = serializeKnowledgeBundleToCompanySnapshot(vhp);

    const mockReport: any = {
      tender_id: 'job_c85ec2b713ef',
      tender_title: meta.nameOfWork.displayValue,
      tender_reference: meta.tenderNoticeNumber.displayValue,
      project_category: 'RHDS', // Must be ignored in favor of derived document category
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

    // Section 9 must surface [METADATA REVIEW] for EMD and PBG on all 3 perspectives
    for (const vm of [vm1, vm2, vm3]) {
      const metaAuditNotes = vm.unclearAndAudit.filter((n) => n.detail.includes('[METADATA REVIEW]'));
      assert.equal(metaAuditNotes.length, 2, 'Expected 2 [METADATA REVIEW] notes (EMD + PBG)');
      assert.ok(metaAuditNotes.some((n) => n.detail.includes('EMD / Bid Security')));
      assert.ok(metaAuditNotes.some((n) => n.detail.includes('Security Deposit / PBG')));
    }

    // Tender Overview fields must be 100% identical across all 3 perspectives
    for (const label of ['Project category', 'EMD / Bid security', 'Security deposit / PBG', 'Estimated cost / Tender value']) {
      const v1 = vm1.tenderOverview.find((r) => r.label === label)?.value;
      const v2 = vm2.tenderOverview.find((r) => r.label === label)?.value;
      const v3 = vm3.tenderOverview.find((r) => r.label === label)?.value;
      assert.equal(v1, v2, `Mismatch on ${label} between Desire Alone and Partner Alone`);
      assert.equal(v1, v3, `Mismatch on ${label} between Desire Alone and Combined`);
    }

    // ExcelJS round-trip across all 3 workbooks
    for (const [tag, vm, expectedSheet2, forbiddenSheet2] of [
      ['Desire Alone', vm1, desire.companyName, vhp.companyName],
      ['Partner Alone', vm2, vhp.companyName, 'DESIRE ENERGY SOLUTIONS'],
      ['Combined', vm3, vhp.companyName, null],
    ] as const) {
      const buf = await generateEligibilityExcelBuffer(vm);
      const wb = new ExcelJS.Workbook();
      await wb.xlsx.load(buf as any);
      const ws1Text = wb.worksheets[0]!.getSheetValues().flat().filter(Boolean).join(' ');
      const ws2Text = wb.getWorksheet('Company Data Used')!.getSheetValues().flat().filter(Boolean).join(' ');

      assert.ok(ws1Text.includes('Printed: Rs 5.34,89,370.00'), `${tag}: missing literal EMD printed text`);
      assert.ok(ws1Text.includes('Normalized: ₹5,34,89,370.00 (₹5.35 Cr)'), `${tag}: missing normalized EMD`);
      assert.ok(ws1Text.includes('[Derived from scope text]'), `${tag}: missing DERIVED marker on Project Category`);
      assert.ok(ws1Text.includes('Exact percentage not stated in uploaded document'), `${tag}: missing PBG limitation`);
      assert.ok(ws1Text.includes('[METADATA REVIEW]'), `${tag}: missing [METADATA REVIEW] in Section 9`);
      assert.equal(ws1Text.includes('RHDS'), false, `${tag}: upload-form RHDS must not appear`);
      assert.ok(ws2Text.includes(expectedSheet2), `${tag}: Sheet 2 missing ${expectedSheet2}`);
      if (forbiddenSheet2) {
        assert.equal(ws2Text.includes(forbiddenSheet2), false, `${tag}: Sheet 2 leaked ${forbiddenSheet2}`);
      }
    }
  });

  const localAuditPdfPath =
    'C:/Users/Garv Khandelwal/.gemini/antigravity/brain/072bd473-c4e9-4c88-b48f-a58902e0941c/scratch/audit_pdf_pages.json';
  if (fs.existsSync(localAuditPdfPath)) {
    await runTest('14. Live 111-page VOL_1A_Technical Bid_Ank_17.11.pdf provenance audit verification', () => {
      const raw = JSON.parse(fs.readFileSync(localAuditPdfPath, 'utf8'));
      const pMap = new Map<number, string>(raw.pages.map((p: any) => [Number(p.page), String(p.text || '')]));
      const liveMeta = extractStructuredTenderMetadata({
        filename: 'VOL_1A_Technical Bid_Ank_17.11.pdf',
        pageTextMap: pMap,
      });
      assert.equal(liveMeta.emdBidSecurity.provenanceType, 'NEEDS_HUMAN_REVIEW');
      assert.equal(liveMeta.emdBidSecurity.rawPrintedText, 'Rs 5.34,89,370.00');
      assert.equal(liveMeta.emdBidSecurity.normalizedValue, '₹5,34,89,370.00 (₹5.35 Cr)');
      assert.equal(liveMeta.projectCategoryFromDocument.provenanceType, 'DERIVED');
      assert.equal(liveMeta.securityDepositPbg.provenanceType, 'NEEDS_HUMAN_REVIEW');
      assert.equal(liveMeta.nameOfWork.provenanceType, 'EXPLICITLY_STATED');
      assert.equal(liveMeta.estimatedProjectCost.provenanceType, 'NORMALIZED');
    });
  }

  console.log(`\nSummary: ${passed}/${passed + failed} passed, ${failed} failed.\n`);
  if (failed > 0) process.exit(1);
}

main();
