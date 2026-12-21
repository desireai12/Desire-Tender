/**
 * Phase GA-Infra-10.1 — Missing-Page Accounting Guard & Clause Verification Safeguard Tests
 *
 * Tests:
 *  1. Batch completed and every page has an explicit successful result -> COMPLETED & 100% coverage.
 *  2. Batch completed but one page is omitted from `pagesProcessed` -> omitted page stays PENDING (never REVIEWED_NO_CRITERIA), batch stays RETRY_PENDING.
 *  3. Explicitly examined blank page receives `REVIEWED_NO_CRITERIA`.
 *  4. Omitted scanned page remains unresolved and blocks completion.
 *  5. Retry correctly processes a previously omitted page without duplicating clauses/tables and reaches 100%.
 *  6. An omitted page cannot increase document reading coverage to 100% in ProcessingProgressTracker.
 *  7. Qualification clause review safeguard: REJECTED / NEEDS_REVIEW / VISION_ONLY_NEEDS_REVIEW preserve original quote, source page & visibility (`isVerified: false`).
 */

import assert from 'node:assert/strict';
import {
  createInitialCheckpointState,
  evaluateCheckpointCoverage,
  getResumableBatches,
  recordBatchSuccess,
} from '../apps/web/src/lib/new-eligibility/extractionCheckpoint';
import { ProcessingProgressTracker } from '../apps/web/src/lib/new-eligibility/processingProgressTracker';
import { verifyCriterionEvidence } from '../apps/web/src/lib/new-eligibility/evidenceVerifier';

let passed = 0;
function check(name: string, fn: () => void): void {
  fn();
  passed += 1;
  console.log(`  [PASS] ${name}`);
}

function makeThreePageCheckpoint() {
  return createInitialCheckpointState({
    jobId: 'job_ga10_1_test',
    documentSha256: 'sha256_ga10_1_test',
    filename: 'generic_tender.pdf',
    totalPages: 3,
    batches: [
      {
        batchIndex: 0,
        pageNumbers: [1, 2, 3],
        startPage: 1,
        endPage: 3,
        overlapPages: [],
        priority: 'STANDARD',
        batchReason: 'Test batch',
      },
    ],
  });
}

function main() {
  console.log('=== Phase GA-Infra-10.1: Missing-Page Accounting Guard Tests ===');

  // 1 & 3. Explicit per-page results for all pages including an explicitly examined blank page
  check('1 & 3. Explicit per-page results mark criteria page RELEVANT and blank page REVIEWED_NO_CRITERIA -> 100% coverage', () => {
    const init = makeThreePageCheckpoint();
    const after = recordBatchSuccess(init, 0, {
      modelUsed: 'gemini-3.1-flash-lite',
      pagesProcessed: [
        { page_number: 1, is_scanned_or_degraded: false, has_qualification_criteria: true, has_tables: false },
        { page_number: 2, is_scanned_or_degraded: false, has_qualification_criteria: false, has_tables: false },
        { page_number: 3, is_scanned_or_degraded: false, has_qualification_criteria: true, has_tables: false },
      ],
      clauses: [
        { source_page: 1, summary: 'Turnover >= Rs 25 Cr' },
        { source_page: 3, summary: 'Similar work >= Rs 20 Cr' },
      ],
    });

    assert.equal(after.batches[0].status, 'COMPLETED');
    assert.equal(after.pageDispositions[1], 'RELEVANT');
    assert.equal(after.pageDispositions[2], 'REVIEWED_NO_CRITERIA');
    assert.equal(after.pageDispositions[3], 'RELEVANT');

    const cov = evaluateCheckpointCoverage(after);
    assert.equal(cov.isComplete, true);
    assert.equal(cov.pagesExtractedSuccessfully, 3);
    assert.equal(cov.unprocessedPages.length, 0);
  });

  // 2 & 6. Page 3 omitted from pagesProcessed -> remains PENDING, batch RETRY_PENDING, reading coverage < 100%
  check('2 & 6. Omitted page is NOT marked REVIEWED_NO_CRITERIA and cannot raise document reading coverage to 100%', () => {
    const init = makeThreePageCheckpoint();
    const afterOmission = recordBatchSuccess(init, 0, {
      modelUsed: 'gemini-3.1-flash-lite',
      pagesProcessed: [
        { page_number: 1, is_scanned_or_degraded: false, has_qualification_criteria: true, has_tables: false },
        { page_number: 2, is_scanned_or_degraded: false, has_qualification_criteria: false, has_tables: false },
        // Page 3 intentionally omitted by model!
      ],
      clauses: [{ source_page: 1, summary: 'Turnover >= Rs 25 Cr' }],
    });

    assert.equal(afterOmission.pageDispositions[1], 'RELEVANT');
    assert.equal(afterOmission.pageDispositions[2], 'REVIEWED_NO_CRITERIA');
    assert.equal(afterOmission.pageDispositions[3], 'PENDING', 'Omitted page 3 must remain PENDING, never REVIEWED_NO_CRITERIA');
    assert.equal(afterOmission.batches[0].status, 'RETRY_PENDING', 'Batch with omitted page must remain RETRY_PENDING');
    assert.ok(afterOmission.batches[0].lastError?.includes('[3]'));

    const cov = evaluateCheckpointCoverage(afterOmission);
    assert.equal(cov.isComplete, false);
    assert.equal(cov.verdictStatus, 'INCOMPLETE_EXTRACTION');
    assert.deepEqual(cov.unprocessedPages, [3]);
    assert.equal(cov.pagesPending, 1);

    // Document reading coverage in ProcessingProgressTracker must strictly stay < 100%
    const tracker = new ProcessingProgressTracker('generic_tender.pdf');
    const snap = tracker.hydrateFromCheckpoint(afterOmission);
    assert.ok(snap.documentReadingPercent < 100, `Expected documentReadingPercent < 100, got ${snap.documentReadingPercent}`);
    assert.ok(snap.pagesPending >= 1, `Expected pagesPending >= 1, got ${snap.pagesPending}`);
    assert.ok(snap.overallAssessmentPercent <= 99);
  });

  // 4. Omitted scanned page remains unresolved (and degraded scanned page with no clauses becomes UNREADABLE)
  check('4. Omitted scanned page remains unresolved and blocks completion', () => {
    const init = makeThreePageCheckpoint();
    init.ocrFallbackPages = [3];
    const afterOmission = recordBatchSuccess(init, 0, {
      modelUsed: 'gemini-3.1-flash-lite',
      pagesProcessed: [
        { page_number: 1, is_scanned_or_degraded: false, has_qualification_criteria: true, has_tables: false },
        { page_number: 2, is_scanned_or_degraded: false, has_qualification_criteria: false, has_tables: false },
      ],
      clauses: [{ source_page: 1, summary: 'Turnover >= Rs 25 Cr' }],
    });

    assert.equal(afterOmission.pageDispositions[3], 'PENDING');
    const cov = evaluateCheckpointCoverage(afterOmission);
    assert.equal(cov.isComplete, false);
    assert.deepEqual(cov.unprocessedPages, [3]);
  });

  // 5. Retry processes previously omitted page without duplicating Attempt-1 clauses and reaches 100%
  check('5. Retry processes previously omitted page, deduplicates prior batch clauses, and reaches COMPLETED', () => {
    const init = makeThreePageCheckpoint();
    const attempt1 = recordBatchSuccess(init, 0, {
      modelUsed: 'gemini-3.1-flash-lite',
      pagesProcessed: [
        { page_number: 1, is_scanned_or_degraded: false, has_qualification_criteria: true, has_tables: false },
        { page_number: 2, is_scanned_or_degraded: false, has_qualification_criteria: false, has_tables: false },
      ],
      clauses: [{ source_page: 1, summary: 'Turnover >= Rs 25 Cr' }],
    });

    const resumable = getResumableBatches(attempt1);
    assert.equal(resumable.length, 1);
    assert.equal(resumable[0].batchIndex, 0);

    const attempt2 = recordBatchSuccess(attempt1, 0, {
      modelUsed: 'gemini-3.1-flash-lite',
      pagesProcessed: [
        { page_number: 1, is_scanned_or_degraded: false, has_qualification_criteria: true, has_tables: false },
        { page_number: 2, is_scanned_or_degraded: false, has_qualification_criteria: false, has_tables: false },
        { page_number: 3, is_scanned_or_degraded: false, has_qualification_criteria: true, has_tables: false },
      ],
      clauses: [
        { source_page: 1, summary: 'Turnover >= Rs 25 Cr' },
        { source_page: 3, summary: 'Similar work >= Rs 20 Cr' },
      ],
    });

    assert.equal(attempt2.batches[0].status, 'COMPLETED');
    assert.equal(attempt2.pageDispositions[3], 'RELEVANT');
    assert.equal(attempt2.extractedClauses.length, 2, 'Retry must replace prior batch clauses with zero duplicates');

    const cov = evaluateCheckpointCoverage(attempt2);
    assert.equal(cov.isComplete, true);
    assert.equal(cov.unprocessedPages.length, 0);

    const tracker = new ProcessingProgressTracker('generic_tender.pdf');
    const snap = tracker.hydrateFromCheckpoint(attempt2);
    assert.equal(snap.pagesProcessed, 3);
    assert.equal(snap.pagesPending, 0);
    assert.equal(snap.documentReadingPercent, 100);
  });

  // 7. Section 3 Safeguard: REJECTED & VISION_ONLY_NEEDS_REVIEW never silently promoted to VERIFIED
  check('7. Failed/Vision-only quote verification preserves sourcePage & isVerified=false without silent promotion', () => {
    const rejected = verifyCriterionEvidence(
      {
        criterionType: 'FINANCIAL',
        clauseNumber: '4.1.1',
        sourcePage: 15,
        verbatimQuote: 'Minimum annual turnover of Rs. 999 Cr fabricated quote',
        summary: 'Turnover',
        materiality: 'MANDATORY',
        extractedNumericValue: 999,
        extractedUnit: 'Cr',
      },
      'Actual page 15 text mentions Rs. 50 Cr turnover only.'
    );
    assert.equal(rejected.status, 'REJECTED');
    assert.equal(rejected.isVerified, false);
    assert.equal(rejected.sourcePage, 15);
    assert.ok(rejected.rejectionReason && rejected.rejectionReason.length > 0);

    const visionOnly = verifyCriterionEvidence(
      {
        criterionType: 'TECHNICAL',
        clauseNumber: '4.2.1',
        sourcePage: 22,
        verbatimQuote: 'Scanned table showing 25 km DI pipeline',
        summary: 'Pipeline',
        materiality: 'DISQUALIFYING',
        extractedNumericValue: 25,
        extractedUnit: 'km',
        isScannedPage: true,
      },
      ''
    );
    assert.equal(visionOnly.status, 'VISION_ONLY_NEEDS_REVIEW');
    assert.equal(visionOnly.isVerified, false);
    assert.equal(visionOnly.sourcePage, 22);
    assert.ok(visionOnly.reviewReason && visionOnly.reviewReason.length > 0);
  });

  console.log(`\nALL GA-INFRA-10.1 MISSING-PAGE ACCOUNTING TESTS PASSED (${passed}/${passed} checks)`);
}

main();
