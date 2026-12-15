/**
 * Phase D4.4.54 — Evidence Verification & Numerical Alignment Regression Suite
 *
 * Verifies:
 *  1. Digital pages with selectable text (>=40 chars) verify as VERIFIED and are NEVER
 *     misclassified as VISION_ONLY_NEEDS_REVIEW even if a stale scanned flag is set.
 *  2. Genuine scanned/image-only pages (<40 chars + scanned flag) still return
 *     VISION_ONLY_NEEDS_REVIEW (isVerified = false) and never auto-PASS.
 *  3. Missing page text / empty page maps return NEEDS_REVIEW (isVerified = false),
 *     never VERIFIED and never falsely labeled "scanned/image-only".
 *  4. Number words ("Six", "Five", "Two", "Twenty-one") align cleanly with digits
 *     (6 days, 5 Years, 2 candidates, 21 days).
 *  5. Malformed Indian currency punctuation ("Rs 5.34,89,370.00") and redundant symbols
 *     ("Rs. ₹ 53,48,93,663.00") normalize cleanly without corrupting true decimals
 *     ("5.34 Cr", "34.85 km", "0.15 ML").
 *  6. Genuine numerical mismatches still return REJECTED (isVerified = false).
 *  7. `runVisionEligibilityPipeline` propagates `triage.pageTextMap` with exact 1-indexed
 *     page numbers when `options.pageTexts` is omitted.
 */

import assert from 'node:assert/strict';
import { PDFDocument } from 'pdf-lib';
import {
  extractAllNumericCandidates,
  normalizeIndianCurrencyFormatting,
  normalizeNumberWordsToDigits,
  verifyCriterionEvidence,
  verifyNumericalAlignment,
} from '../apps/web/src/lib/new-eligibility/evidenceVerifier';
import { runVisionEligibilityPipeline } from '../apps/web/src/lib/new-eligibility/visionEligibilityPipeline';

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

async function createMinimalPdfBuffer(pageCount: number): Promise<Buffer> {
  const doc = await PDFDocument.create();
  for (let i = 0; i < pageCount; i++) {
    doc.addPage([595, 842]);
  }
  return Buffer.from(await doc.save());
}

async function main() {
  console.log('\n=== Phase D4.4.54 — Evidence Verification & Numerical Alignment Suite ===\n');

  await runTest('1. Digital page with selectable text verifies as VERIFIED even with stale scanned flag', () => {
    const digitalPage95 =
      'FORM-18 PROFORMA FOR LETTER OF UNDERTAKING. vi. Tender validity period is 180 days from the date of opening of the technical bid.';
    const res = verifyCriterionEvidence(
      {
        criterionType: 'OTHERS',
        clauseNumber: 'vi',
        sourcePage: 95,
        verbatimQuote: 'Tender validity period is 180 days from the date of opening',
        summary: 'Tender validity period is 180 days',
        materiality: 'INFORMATIONAL',
        extractedNumericValue: 180,
        extractedUnit: 'days',
        isScannedPage: true, // stale false-positive flag
      },
      digitalPage95,
      undefined,
      { isScannedOrImageOnly: true }
    );
    assert.equal(res.status, 'VERIFIED', 'Digital text page must verify as VERIFIED, not VISION_ONLY_NEEDS_REVIEW');
    assert.equal(res.isVerified, true);
    assert.equal(res.numericalVerified, true);
  });

  await runTest('2. Genuine scanned/image-only page still returns VISION_ONLY_NEEDS_REVIEW (never auto-VERIFIED)', () => {
    const res = verifyCriterionEvidence(
      {
        criterionType: 'FINANCIAL',
        clauseNumber: '4.1.1',
        sourcePage: 12,
        verbatimQuote: 'Minimum annual turnover of Rs. 250 Crores',
        summary: 'Minimum turnover Rs. 250 Cr',
        materiality: 'MANDATORY',
        extractedNumericValue: 250,
        extractedUnit: 'Cr',
        isScannedPage: true,
      },
      '', // genuinely no selectable text layer
      undefined,
      { isScannedOrImageOnly: true }
    );
    assert.equal(res.status, 'VISION_ONLY_NEEDS_REVIEW');
    assert.equal(res.isVerified, false);
  });

  await runTest('3. Missing page text (non-scanned) returns NEEDS_REVIEW (never VERIFIED and never mislabeled scanned)', () => {
    const res = verifyCriterionEvidence(
      {
        criterionType: 'FINANCIAL',
        clauseNumber: '4.1.1',
        sourcePage: 58,
        verbatimQuote: 'Minimum annual turnover of Rs. 267.45 Crores',
        summary: 'Minimum turnover Rs. 267.45 Cr',
        materiality: 'MANDATORY',
        extractedNumericValue: 267.45,
        extractedUnit: 'Cr',
        isScannedPage: false,
      },
      '', // missing pageTextMap entry
      undefined,
      { isScannedOrImageOnly: false }
    );
    assert.equal(res.status, 'NEEDS_REVIEW');
    assert.equal(res.isVerified, false);
    assert.ok(res.reviewReason?.includes('Source page text unavailable'));
  });

  await runTest('4. Number words (Six = 6, Five = 5, Two = 2, Twenty-one = 21) align cleanly', () => {
    assert.equal(normalizeNumberWordsToDigits('Within Six days of bidding'), 'Within 6 days of bidding');
    assert.equal(normalizeNumberWordsToDigits('last Five financial years'), 'last 5 financial years');
    assert.equal(normalizeNumberWordsToDigits('at least Two qualified candidates'), 'at least 2 qualified candidates');
    assert.equal(normalizeNumberWordsToDigits('within Twenty-one days'), 'within 21 days');

    // CRIT_04 (p.9): Six days
    const c04 = verifyNumericalAlignment(6, 'days', 'reach Executive Engineer Within Six days of last date of bidding');
    assert.equal(c04.isConsistent, true);
    assert.equal(c04.isMismatch, false);

    // CRIT_26 (p.41): Five years
    const c26 = verifyNumericalAlignment(5, 'Years', 'audited turnover statement for last five years');
    assert.equal(c26.isConsistent, true);
    assert.equal(c26.isMismatch, false);

    // CRIT_41 (p.90): Two candidates
    const c41 = verifyNumericalAlignment(2, 'candidates', 'provide at least two qualified candidates for each essential position');
    assert.equal(c41.isConsistent, true);
    assert.equal(c41.isMismatch, false);

    // CRIT_72 (p.89): Twenty-one days
    const c72 = verifyNumericalAlignment(21, 'days', 'submit modified JV agreement within twenty-one days upon request');
    assert.equal(c72.isConsistent, true);
    assert.equal(c72.isMismatch, false);
  });

  await runTest('5. Indian currency punctuation typo (Rs 5.34,89,370.00) & equivalent representations normalize without corrupting decimals', () => {
    assert.equal(
      normalizeIndianCurrencyFormatting('Bid Security/EMD (INR) : Rs 5.34,89,370.00 (Rupees Only)'),
      'Bid Security/EMD (INR) : Rs 5,34,89,370.00 (Rupees Only)'
    );
    // True decimals must stay untouched
    assert.equal(normalizeIndianCurrencyFormatting('Rs. 5.34 Cr and 34.85 km and 0.15 ML'), 'Rs. 5.34 Cr and 34.85 km and 0.15 ML');

    // CRIT_03 (p.8): Rs 5.34,89,370.00 == 53489370 INR
    const c03 = verifyNumericalAlignment(
      53489370,
      'INR',
      '17 Bid Security/EMD/Proposal Security (INR) : Rs 5.34,89,370.00 (Rupees Only)'
    );
    assert.equal(c03.isConsistent, true);
    assert.equal(c03.isMismatch, false);

    // Equivalent Rs. ₹ 53,48,93,663.00 == 53.4894 Cr
    const c11 = verifyNumericalAlignment(
      53.4894,
      'Cr',
      'Minimum net worth amounting to Rs. ₹ 53,48,93,663.00 in any one year'
    );
    assert.equal(c11.isConsistent, true);
    assert.equal(c11.isMismatch, false);

    // Verify extractAllNumericCandidates returns exact rupees
    const candidates = extractAllNumericCandidates('Rs 5.34,89,370.00');
    assert.equal(candidates[0]?.normalizedRupees, 53489370);
  });

  await runTest('6. Genuine numerical mismatches still return REJECTED (never weakened)', () => {
    const mismatchWords = verifyNumericalAlignment(60, 'days', 'Within Six days of last date of bidding');
    assert.equal(mismatchWords.isConsistent, false);
    assert.equal(mismatchWords.isMismatch, true);

    const mismatchCurrency = verifyNumericalAlignment(500, 'Cr', 'Minimum annual turnover of Rs. 50 Crores');
    assert.equal(mismatchCurrency.isConsistent, false);
    assert.equal(mismatchCurrency.isMismatch, true);

    const res = verifyCriterionEvidence(
      {
        criterionType: 'FINANCIAL',
        clauseNumber: '4.1.1',
        sourcePage: 58,
        verbatimQuote: 'Minimum annual turnover of Rs. 50 Crores in any one financial year.',
        summary: 'Minimum turnover Rs. 500 Cr',
        materiality: 'MANDATORY',
        extractedNumericValue: 500,
        extractedUnit: 'Cr',
      },
      'Section 4.1.1 Eligibility Criteria: Minimum annual turnover of Rs. 50 Crores in any one financial year.'
    );
    assert.equal(res.status, 'REJECTED');
    assert.equal(res.isVerified, false);
  });

  await runTest('7. runVisionEligibilityPipeline propagates triage.pageTextMap by exact 1-indexed page number', async () => {
    const pdfBuf = await createMinimalPdfBuffer(2);
    const p1Text =
      'Section 4.1.1 Financial Eligibility: Minimum annual financial turnover of Rs. 150.00 Crores in any one year during the last five years.';
    const p2Text =
      'Section 4.2.1 Technical Eligibility: Bidder must have completed similar water supply work of Rs. 20.00 Crores within last five years.';

    const res = await runVisionEligibilityPipeline(pdfBuf, {
      tenderTitle: 'D4.4.54 PageTextMap Propagation Test',
      filename: 'test_d4454.pdf',
      // Intentionally omit options.pageTexts so pipeline MUST fall back to precomputedTriage.pageTextMap!
      precomputedTriage: {
        totalPages: 2,
        documentSha256: 'd4454testsha',
        pages: [
          {
            pageNumber: 1,
            charCount: p1Text.length,
            textPreview: p1Text.slice(0, 80),
            fullPageText: '', // empty here to test triage.pageTextMap[1] fallback!
            isScannedOrImageOnly: true, // stale false-positive flag
            hasTableSignals: false,
            hasQualificationSignals: true,
            hasAnnexureOrScheduleSignals: false,
            hasJvSignals: false,
            hasCorrigendumSignals: false,
            triageDisposition: 'CRITICAL_VISION_REQUIRED',
            routingReason: 'test',
          },
          {
            pageNumber: 2,
            charCount: p2Text.length,
            textPreview: p2Text.slice(0, 80),
            fullPageText: '',
            isScannedOrImageOnly: false,
            hasTableSignals: false,
            hasQualificationSignals: true,
            hasAnnexureOrScheduleSignals: false,
            hasJvSignals: false,
            hasCorrigendumSignals: false,
            triageDisposition: 'CRITICAL_VISION_REQUIRED',
            routingReason: 'test',
          },
        ],
        pageTextMap: { 1: p1Text, 2: p2Text },
        skippedPagesCount: 0,
        scannedPageNumbers: [1],
        criticalPageNumbers: [1, 2],
        uncertainPageNumbers: [],
        standardPageNumbers: [],
        adaptiveBatches: [
          {
            batchIndex: 0,
            pageNumbers: [1, 2],
            startPage: 1,
            endPage: 2,
            overlapPages: [],
            priority: 'CRITICAL',
            batchReason: 'test',
          },
        ],
      },
      precomputedExtractionResult: {
        documentSha256: 'd4454testsha',
        totalPages: 2,
        extraction: {
          pages_processed: [
            { page_number: 1, is_scanned_or_degraded: false, detected_category: 'FINANCIAL', has_tables: false, has_qualification_criteria: true, extracted_text_summary: p1Text },
            { page_number: 2, is_scanned_or_degraded: false, detected_category: 'TECHNICAL', has_tables: false, has_qualification_criteria: true, extracted_text_summary: p2Text },
          ],
          all_anchors: [],
          all_tables: [],
          all_clauses: [
            {
              criterion_type: 'FINANCIAL',
              taxonomy_group: 'FINANCIAL',
              clause_number: '4.1.1',
              source_page: 1,
              verbatim_quote: 'Minimum annual financial turnover of Rs. 150.00 Crores in any one year',
              summary: 'Minimum annual financial turnover of Rs. 150.00 Crores',
              materiality: 'MANDATORY',
              parameter_key: 'annual_turnover',
              alternative_group_id: null,
              extracted_numeric_value: 150,
              extracted_unit: 'Cr',
              required_period: null,
              reference_period: 'last five years',
              measurement_conditions: null,
              confidence: 0.98,
            },
            {
              criterion_type: 'TECHNICAL',
              taxonomy_group: 'TECHNICAL',
              clause_number: '4.2.1',
              source_page: 2,
              verbatim_quote: 'completed similar water supply work of Rs. 20.00 Crores within last five years',
              summary: 'Similar water supply work >= Rs. 20.00 Crores',
              materiality: 'MANDATORY',
              parameter_key: 'similar_work_value',
              alternative_group_id: null,
              extracted_numeric_value: 20,
              extracted_unit: 'Cr',
              required_period: null,
              reference_period: 'last five years',
              measurement_conditions: null,
              confidence: 0.98,
            },
          ],
          batches: [
            {
              batchIndex: 0,
              startPage: 1,
              endPage: 2,
              pageNumbers: [1, 2],
              status: 'COMPLETED',
              pages_processed: [],
              structural_anchors: [],
              structured_tables: [],
              extracted_clauses: [],
              model_used: 'gemini-3.1-flash-lite',
            } as any,
          ],
          total_pages_sent: 2,
          failed_batches: [],
          checkpoint: {
            jobId: 'd4454-test-job',
            documentSha256: 'd4454testsha',
            totalPages: 2,
            batches: [{ batchIndex: 0, pageNumbers: [1, 2], startPage: 1, endPage: 2, overlapPages: [], status: 'COMPLETED', attempts: 1 }],
            pageDispositions: { 1: 'EXTRACTED_WITH_CRITERIA', 2: 'EXTRACTED_WITH_CRITERIA' },
            extractedClauses: [],
            extractedTables: [],
            extractedAnchors: [],
          } as any,
          estimated_cost_usd: 0,
          model_used: 'gemini-3.1-flash-lite',
        },
        reconstructedTables: [],
        checkpoint: {
          jobId: 'd4454-test-job',
          documentSha256: 'd4454testsha',
          totalPages: 2,
          batches: [{ batchIndex: 0, pageNumbers: [1, 2], startPage: 1, endPage: 2, overlapPages: [], status: 'COMPLETED', attempts: 1 }],
          pageDispositions: { 1: 'EXTRACTED_WITH_CRITERIA', 2: 'EXTRACTED_WITH_CRITERIA' },
          extractedClauses: [],
          extractedTables: [],
          extractedAnchors: [],
        } as any,
        coverage: {
          isComplete: true,
          verdictStatus: 'READY_FOR_EVALUATION',
          totalPages: 2,
          terminalPagesCount: 2,
          completedPages: [1, 2],
          unprocessedPages: [],
          failedOrUnreadablePages: [],
          pendingBatches: [],
          failedBatches: [],
          deferredFailedBatches: [],
          completedBatches: 1,
          totalBatches: 1,
          coveragePercent: 100,
          reason: 'All pages complete',
        } as any,
        pageDispositions: { 1: 'EXTRACTED_WITH_CRITERIA', 2: 'EXTRACTED_WITH_CRITERIA' },
      },
    });

    assert.equal(res.verificationResults.length, 2);
    assert.equal(res.verificationResults[0].verification.status, 'VERIFIED', 'Page 1 verified via triage.pageTextMap[1]');
    assert.equal(res.verificationResults[1].verification.status, 'VERIFIED', 'Page 2 verified via triage.pageTextMap[2]');
  });

  console.log(`\nSummary: ${passed}/${passed + failed} passed, ${failed} failed.\n`);
  if (failed > 0) process.exit(1);
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
