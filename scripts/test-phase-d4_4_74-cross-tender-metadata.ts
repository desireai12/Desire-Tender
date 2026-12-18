/**
 * Phase D4.4.74 Regression & Cross-Tender Leakage Test Suite
 *
 * Validates tender-agnostic metadata extraction across:
 *  - Three real, structurally different PDFs (Ankleshwar 111p, PHED Rajasthan Solar Pumping 117p, Radhanpur RWSS 175p)
 *  - Synthetic negative / generalization tests for:
 *      * Dynamic state extraction without any hardcoded state dictionary (e.g. Meghalaya / Assam)
 *      * Arbitrary Bid Capacity formula extraction (e.g. (2 × A × N) - B, not hardcoded [(A × N × 2) - B])
 *      * Dynamic clause/section detection (never hardcoded Clause 4.1.6 / Tender Notice Item 17)
 *      * Pure O&M vs EPC+O&M classification (never inferring EPC merely because O&M is present)
 *      * O&M duration in both Months and Years
 *      * Non-Vol-1A/1B PBG instrument, deadline & external reference extraction (e.g. 21 days, Volume-II)
 *      * Incomplete tender reference ("of 2026-27") flagged NEEDS_HUMAN_REVIEW
 *      * Zero cross-tender leakage across Ankleshwar, PHED, and Radhanpur outputs
 */

import assert from 'node:assert/strict';
import fs from 'node:fs';
import { extractFullPdfPageTextMap } from '../apps/web/src/lib/new-eligibility/pdfPageTriage';
import {
  extractStructuredTenderMetadata,
  NOT_FOUND_DISPLAY,
} from '../apps/web/src/lib/new-eligibility/tenderMetadataExtractor';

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

async function main() {
  console.log('\n=== Phase D4.4.74 — Tender-Agnostic Metadata Generalization & Cross-Tender Leakage Tests ===\n');

  await runTest('1. Zero hardcoded state dictionary: dynamically extracts Meghalaya & Assam from document context', () => {
    const m1 = extractStructuredTenderMetadata({
      filename: 'meghalaya_ws.pdf',
      pageTextMap: {
        1: 'Office of the Chief Engineer, PHE Department, Government of Meghalaya. Place of Work: East Khasi Hills.',
      },
    });
    assert.equal(m1.projectLocation.displayValue, 'East Khasi Hills, Meghalaya');
    assert.equal(m1.projectLocation.sourcePage, 1);

    const m2 = extractStructuredTenderMetadata({
      filename: 'assam_pump.pdf',
      pageTextMap: {
        2: 'Site Location: Kamrup Metro. Address: Jal Bhawan, Guwahati, Assam - 781001.',
      },
    });
    assert.equal(m2.projectLocation.displayValue, 'Kamrup Metro, Assam');
    assert.equal(m2.projectLocation.sourcePage, 2);
  });

  await runTest('2. Arbitrary Bid Capacity formula & dynamic clause label (never hardcoded Clause 4.1.6 or [(A × N × 2) - B])', () => {
    const m = extractStructuredTenderMetadata({
      filename: 'alt_bidcap.pdf',
      pageTextMap: {
        34: 'Clause 3.5 AVAILABLE BID CAPACITY: The bidder capacity shall be at least Rs. 85.00 Crores. Assessed Available Bid Capacity = (2.5 * A * N) - B Where A = Max turnover in last 3 years. N = 2 Years. B = Existing commitments.',
      },
    });
    assert.equal(m.bidCapacityFormula.displayValue, 'Available Bid Capacity = (2.5 × A × N) - B');
    assert.equal(m.bidCapacityFormula.sourcePage, 34);
    assert.equal(m.bidCapacityFormula.sourceClause, 'Clause 3.5');
    assert.equal(m.bidCapacityFormula.displayValue.includes('[(A × N × 2) - B]'), false);
    assert.ok(m.minimumBidCapacity.displayValue.includes('₹85.00 Cr'));
  });

  await runTest('3. Pure O&M contract is NOT classified as EPC and supports Months duration', () => {
    const m = extractStructuredTenderMetadata({
      filename: 'pure_om.pdf',
      pageTextMap: {
        1: 'Name of Work: Comprehensive Operation & Maintenance of Water Treatment Plant and Distribution Network for 60 months period. Estimated Cost: Rs. 20,22,72,820.61',
      },
    });
    assert.equal(m.projectCategoryFromDocument.provenanceType, 'DERIVED');
    assert.equal(m.projectCategoryFromDocument.displayValue, 'Water Supply Scheme (Comprehensive O&M) [Derived from scope text]');
    assert.equal(m.projectCategoryFromDocument.displayValue.includes('EPC'), false);
    assert.equal(m.omDuration.extractedValue, 60);
    assert.equal(m.omDuration.unitOrCurrency, 'Months');
    assert.equal(m.omDuration.displayValue, '60 Months (Comprehensive O&M)');
  });

  await runTest('4. PBG without hardcoded Vol-1A/Vol-1B/15-day assumptions dynamically extracts 21 days & Volume-II reference', () => {
    const m = extractStructuredTenderMetadata({
      filename: 'vol2_pbg.pdf',
      pageTextMap: {
        18: 'Clause 7.2 Within 21 days of Letter of Acceptance, the successful bidder shall furnish Performance Security in the form of Bank Guarantee. Amount of security Deposit: As specified in Volume-II Special Conditions Clause 4',
      },
    });
    assert.equal(m.securityDepositPbg.provenanceType, 'NEEDS_HUMAN_REVIEW');
    assert.ok(m.securityDepositPbg.displayValue.includes('within 21 days'));
    assert.ok(m.securityDepositPbg.displayValue.includes('Volume-II Special Conditions Clause 4'));
    assert.equal(m.securityDepositPbg.displayValue.includes('Vol-1A'), false);
    assert.equal(m.securityDepositPbg.displayValue.includes('Vol-1B'), false);
    assert.equal(m.securityDepositPbg.displayValue.includes('15 days'), false);
  });

  await runTest('5. Incomplete tender reference ("of 2026-27") is flagged NEEDS_HUMAN_REVIEW (never falsely VERIFIED)', () => {
    const m = extractStructuredTenderMetadata({
      filename: 'incomplete_ref.pdf',
      pageTextMap: {
        7: 'BID DATA SHEET 3 Tender Notice No of 2026-27 4 Name of Project: Regional Water Supply Scheme',
      },
    });
    assert.equal(m.tenderNoticeNumber.provenanceType, 'NEEDS_HUMAN_REVIEW');
    assert.equal(m.tenderNoticeNumber.verificationStatus, 'NEEDS_HUMAN_REVIEW');
    assert.ok(m.tenderNoticeNumber.displayValue.includes('NEEDS HUMAN REVIEW'));
  });

  await runTest('6. Zero hardcoded Ankleshwar literals in tenderMetadataExtractor.ts production source', () => {
    const src = fs.readFileSync('apps/web/src/lib/new-eligibility/tenderMetadataExtractor.ts', 'utf8');
    const forbidden = [
      'Ankleshwar',
      'Bharuch',
      'Surat',
      'Bhadbhut',
      'Gujarat',
      'Rajasthan',
      'GWSSB',
      'VINOD H PATEL',
      'DESIRE ENERGY',
      '5348936627',
      '53489370',
      '17 of 2026-27',
      'Vol-1A',
      'Vol-1B',
      'Clause 4.1.6',
      'Clause 1.2.23',
      'Tender Notice Item 17',
      'Tender Notice Item 15',
      '15 days of LOA',
    ];
    for (const token of forbidden) {
      assert.equal(src.includes(token), false, `Forbidden tender-specific literal "${token}" found in tenderMetadataExtractor.ts`);
    }
  });

  // 7–9. Real 3-PDF Cross-Tender Validation & Leakage Checks (when local PDFs exist)
  const ankPath = 'C:/Users/Garv Khandelwal/Downloads/VOL_1A_Technical Bid_Ank_17.11.pdf';
  const phedPath =
    'C:/Users/Garv Khandelwal/OneDrive - Desire Energy Solutions Pvt Ltd/Desire-Tender/Desire-Tender/scratch/PHED_Rajasthan_Solar_Pumping_Tender.pdf';
  const radhPath =
    'C:/Users/Garv Khandelwal/OneDrive - Desire Energy Solutions Pvt Ltd/Desire-Tender/Desire-Tender/golden/radhanpur_rwss.pdf';

  if (fs.existsSync(ankPath) && fs.existsSync(phedPath) && fs.existsSync(radhPath)) {
    await runTest('7. Real 3-PDF Cross-Tender Validation (Ankleshwar 111p, PHED 117p, Radhanpur 175p) with zero cross-tender leakage', async () => {
      const [ankPages, phedPages, radhPages] = await Promise.all([
        extractFullPdfPageTextMap(fs.readFileSync(ankPath)),
        extractFullPdfPageTextMap(fs.readFileSync(phedPath)),
        extractFullPdfPageTextMap(fs.readFileSync(radhPath)),
      ]);

      const ank = extractStructuredTenderMetadata({ filename: 'VOL_1A_Technical Bid_Ank_17.11.pdf', pageTextMap: ankPages.pageTextMap });
      const phed = extractStructuredTenderMetadata({ filename: 'PHED_Rajasthan_Solar_Pumping_Tender.pdf', pageTextMap: phedPages.pageTextMap });
      const radh = extractStructuredTenderMetadata({ filename: 'radhanpur_rwss.pdf', pageTextMap: radhPages.pageTextMap });

      // Tender 1: Ankleshwar
      assert.equal(ank.tenderNoticeNumber.displayValue, 'E-Tender Notice No. 17 of 2026-27');
      assert.equal(ank.projectLocation.displayValue, 'Ankleshwar, Bharuch & Surat Districts, Gujarat');
      assert.equal(ank.estimatedProjectCost.displayValue, '₹5,34,89,36,627.00 (₹534.89 Cr)');
      assert.equal(ank.emdBidSecurity.provenanceType, 'NEEDS_HUMAN_REVIEW');
      assert.equal(ank.emdBidSecurity.rawPrintedText, 'Rs 5.34,89,370.00');
      assert.equal(ank.bidCapacityFormula.displayValue, 'Available Bid Capacity = [(A × N × 2) - B]');
      assert.equal(ank.projectCategoryFromDocument.displayValue, 'Water Supply Scheme (EPC with Comprehensive O&M) [Derived from scope text]');

      // Tender 2: PHED / Kankrej Solar Pumping (117p)
      assert.equal(phed.tenderNoticeNumber.displayValue, 'NIT/WRD/GUJARAT/2026/8892');
      assert.equal(phed.departmentOrAuthority.displayValue, 'Water Resources Department, Government of Gujarat');
      assert.equal(phed.projectLocation.displayValue, 'Banaskantha, Gujarat');
      assert.equal(phed.estimatedProjectCost.displayValue, '₹69,78,00,000.00 (₹69.78 Cr)');
      assert.equal(phed.emdBidSecurity.provenanceType, 'NEEDS_HUMAN_REVIEW');
      assert.equal(phed.emdBidSecurity.rawPrintedText, 'Rs 69.79 Lakhs');
      assert.ok(phed.emdBidSecurity.displayValue.includes('Printed: Rs 69.79 Lakhs'));
      assert.ok(phed.emdBidSecurity.displayValue.includes('+₹1,000.00'));
      assert.equal(phed.jvPolicySummary.provenanceType, 'EXPLICITLY_STATED');
      assert.equal(phed.jvPolicySummary.extractedValue, 'PERMITTED');
      assert.equal(phed.jvPolicySummary.sourcePage, 18);
      assert.equal(phed.projectCategoryFromDocument.displayValue, 'Solar Water Pumping System (EPC) [Derived from scope text]');
      assert.equal(phed.bidCapacityFormula.displayValue, NOT_FOUND_DISPLAY);
      assert.equal(phed.omDuration.displayValue, NOT_FOUND_DISPLAY);

      // Tender 3: Radhanpur RWSS (175p)
      assert.equal(radh.tenderNoticeNumber.provenanceType, 'NEEDS_HUMAN_REVIEW');
      assert.equal(radh.estimatedProjectCost.displayValue, '₹20,22,72,820.61 (₹20.23 Cr)');
      assert.ok(radh.emdBidSecurity.displayValue.includes('₹20,23,000.00'));
      assert.ok(radh.tenderFee.displayValue.includes('₹18,000.00'));
      assert.equal(radh.projectCategoryFromDocument.displayValue, 'Water Supply Scheme (Comprehensive O&M) [Derived from scope text]');
      assert.equal(radh.omDuration.displayValue, '60 Months (Comprehensive O&M)');
      assert.equal(radh.projectLocation.provenanceType, 'NEEDS_HUMAN_REVIEW');
      assert.ok(radh.projectLocation.rawPrintedText?.includes('Radhanapur, Santlapur'));
      assert.equal(radh.projectLocation.displayValue.includes('based on NMC'), false);
      assert.ok(radh.projectLocation.displayValue.includes('Patan'));
      assert.equal(radh.bidCapacityFormula.displayValue, NOT_FOUND_DISPLAY);

      // Strict Cross-Tender Leakage Checks
      const phedBlob = JSON.stringify(phed);
      const radhBlob = JSON.stringify(radh);
      for (const ankToken of ['Ankleshwar', 'Bharuch', 'Bhadbhut', '17 of 2026-27', '5,34,89,36,627', '5.34,89,370', '30,000.00', '[(A × N × 2) - B]']) {
        assert.equal(phedBlob.includes(ankToken), false, `Ankleshwar token "${ankToken}" leaked into PHED output`);
        assert.equal(radhBlob.includes(ankToken), false, `Ankleshwar token "${ankToken}" leaked into Radhanpur output`);
      }
    });
  }

  console.log(`\nSummary: ${passed}/${passed + failed} passed, ${failed} failed.\n`);
  if (failed > 0) process.exit(1);
}

main();
