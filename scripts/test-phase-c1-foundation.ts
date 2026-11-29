/**
 * Phase C Stage C1 Verification Suite
 *
 * Verifies:
 *  1. Pure-JS PDF slicing (`slicePdfPagesPureJs` via `pdf-lib`) on 175-page `golden/radhanpur_rwss.pdf`
 *  2. 100% page accounting (`triagePdfPages` -> `skippedPagesCount === 0`, all 1..175 covered in adaptiveBatches)
 *  3. Resumable checkpoints (`InMemoryCheckpointStore` & `FileCheckpointStore`):
 *     - Initial INCOMPLETE_EXTRACTION state
 *     - Partial completion + failure retains INCOMPLETE_EXTRACTION
 *     - Idempotency (re-completing batch does not duplicate clauses/tables/tokens)
 *     - Bisection splits large batch without losing completed batches or page coverage
 *     - Full completion transitions to READY_FOR_EVALUATION
 *  4. Security hygiene: zero hardcoded Production DB/Supabase fallbacks in `route.ts` or `rag.ts`
 *  5. Strict billing policy guard: `UNKNOWN` project tier blocks live Gemini calls
 */

import * as assert from 'assert';
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import { PDFDocument } from 'pdf-lib';
import {
  computeDocumentSha256,
  slicePdfPagesPureJs,
  triagePdfPages
} from '../apps/web/src/lib/new-eligibility/pdfPageTriage';
import {
  InMemoryCheckpointStore,
  FileCheckpointStore,
  createInitialCheckpointState,
  recordBatchSuccess,
  recordBatchFailure,
  bisectBatchInCheckpoint,
  getResumableBatches,
  evaluateCheckpointCoverage
} from '../apps/web/src/lib/new-eligibility/extractionCheckpoint';
import {
  verifyDeveloperApiFreeTier,
  enforceBillingGate
} from '../apps/web/src/lib/new-eligibility/billingSafeguards';
import { ELIGIBILITY_CONFIG } from '../apps/web/src/lib/eligibility.config';

const ROOT_DIR = process.cwd();
let passed = 0;

function check(label: string, fn: () => void) {
  fn();
  passed++;
  console.log(`  [PASS] ${label}`);
}

async function checkAsync(label: string, fn: () => Promise<void>) {
  await fn();
  passed++;
  console.log(`  [PASS] ${label}`);
}

async function main() {
  console.log('================================================================================');
  console.log('   DESIRE TENDER: PHASE C STAGE C1 FOUNDATION VERIFICATION');
  console.log('================================================================================');

  const pdfPath = path.join(ROOT_DIR, 'golden', 'radhanpur_rwss.pdf');
  assert.ok(fs.existsSync(pdfPath), `Missing golden PDF at ${pdfPath}`);
  const pdfBuffer = fs.readFileSync(pdfPath);

  await checkAsync('Pure-JS pdf-lib contiguous slicing preserves page count & original page mapping [25,26,27]', async () => {
    const sliced = await slicePdfPagesPureJs(pdfBuffer, [25, 26, 27]);
    assert.strictEqual(sliced.sourceTotalPages, 175);
    assert.strictEqual(sliced.slicedBuffer.subarray(0, 5).toString('utf8'), '%PDF-');
    const reloaded = await PDFDocument.load(sliced.slicedBuffer);
    assert.strictEqual(reloaded.getPageCount(), 3);
    assert.deepStrictEqual(sliced.originalPageNumbers, [25, 26, 27]);
    assert.deepStrictEqual(sliced.sliceIndexToOriginalPage, { 1: 25, 2: 26, 3: 27 });
  });

  await checkAsync('Pure-JS pdf-lib non-contiguous slicing deduplicates & maps priority pages [8,14,26,40,41]', async () => {
    const sliced = await slicePdfPagesPureJs(pdfBuffer, [41, 8, 26, 14, 40, 26]);
    const reloaded = await PDFDocument.load(sliced.slicedBuffer);
    assert.strictEqual(reloaded.getPageCount(), 5);
    assert.deepStrictEqual(sliced.originalPageNumbers, [8, 14, 26, 40, 41]);
    assert.deepStrictEqual(sliced.sliceIndexToOriginalPage, { 1: 8, 2: 14, 3: 26, 4: 40, 5: 41 });
  });

  let triageReport: Awaited<ReturnType<typeof triagePdfPages>>;

  await checkAsync('100% page accounting (175/175) on radhanpur_rwss.pdf with zero skipped pages', async () => {
    triageReport = await triagePdfPages(pdfBuffer);
    assert.strictEqual(triageReport.totalPages, 175);
    assert.strictEqual(triageReport.pages.length, 175);
    assert.strictEqual(triageReport.skippedPagesCount, 0);
    assert.strictEqual(triageReport.documentSha256, computeDocumentSha256(pdfBuffer));

    const coveredPages = new Set<number>();
    for (const batch of triageReport.adaptiveBatches) {
      for (const pg of batch.pageNumbers) {
        coveredPages.add(pg);
      }
    }
    assert.strictEqual(coveredPages.size, 175, 'Adaptive batch plan must cover every page 1..175');
    for (let p = 1; p <= 175; p++) {
      assert.ok(coveredPages.has(p), `Missing page ${p} from adaptive batch schedule`);
      assert.ok(Boolean(triageReport.pages[p - 1].routingReason), `Missing routingReason on page ${p}`);
    }

    // Priority Radhanpur pages (p.8, p.14, p.25, p.26, p.27, p.40, p.41) must be critical or scanned
    for (const keyPage of [8, 14, 25, 26, 27, 40, 41]) {
      const rec = triageReport.pages[keyPage - 1];
      assert.ok(
        rec.triageDisposition === 'CRITICAL_VISION_REQUIRED' || rec.triageDisposition === 'SCANNED_NEEDS_VISION',
        `Expected key page ${keyPage} to be CRITICAL/SCANNED, got ${rec.triageDisposition}`
      );
    }
    console.log(
      `    (Triage breakdown: critical=${triageReport.criticalPageNumbers.length}, scanned=${triageReport.scannedPageNumbers.length}, uncertain=${triageReport.uncertainPageNumbers.length}, standard=${triageReport.standardPageNumbers.length}, batches=${triageReport.adaptiveBatches.length})`
    );
  });

  await checkAsync('Resumable checkpoint enforces INCOMPLETE_EXTRACTION, idempotency, bisection & disk persistence', async () => {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'desire-ckpt-'));
    try {
      const memStore = new InMemoryCheckpointStore();
      const fileStore = new FileCheckpointStore(tmpDir);

      let state = createInitialCheckpointState({
        jobId: 'job-c1-test',
        documentSha256: triageReport.documentSha256,
        filename: 'radhanpur_rwss.pdf',
        totalPages: triageReport.totalPages,
        batches: triageReport.adaptiveBatches
      });

      await memStore.save(state);
      await fileStore.save(state);

      // Initially INCOMPLETE
      let cov = evaluateCheckpointCoverage(state);
      assert.strictEqual(cov.isComplete, false);
      assert.strictEqual(cov.verdictStatus, 'INCOMPLETE_EXTRACTION');
      assert.strictEqual(cov.unprocessedPages.length, 175);

      // Complete batch 0
      const b0 = state.batches[0];
      state = recordBatchSuccess(state, b0.batchIndex, {
        modelUsed: 'gemini-3.5-flash-lite',
        clauses: [{ source_page: b0.startPage, summary: 'Sample Clause 1' }],
        tables: [{ start_page: b0.startPage, end_page: b0.startPage, title: 'Sample Table 1' }],
        promptTokens: 500,
        outputTokens: 120
      });

      // Idempotent repeat call must not duplicate
      const afterDuplicate = recordBatchSuccess(state, b0.batchIndex, {
        modelUsed: 'gemini-3.5-flash-lite',
        clauses: [{ source_page: b0.startPage, summary: 'Sample Clause 1' }],
        tables: [{ start_page: b0.startPage, end_page: b0.startPage, title: 'Sample Table 1' }],
        promptTokens: 500,
        outputTokens: 120
      });
      assert.strictEqual(afterDuplicate.extractedClauses.length, 1);
      assert.strictEqual(afterDuplicate.totalPromptTokens, 500);

      // Fail batch 1 -> still INCOMPLETE
      const b1 = state.batches[1];
      state = recordBatchFailure(state, b1.batchIndex, 'Simulated HTTP 429 quota exhaustion', false);
      cov = evaluateCheckpointCoverage(state);
      assert.strictEqual(cov.isComplete, false);
      assert.strictEqual(cov.verdictStatus, 'INCOMPLETE_EXTRACTION');
      assert.ok(cov.failedBatches.includes(b1.batchIndex));

      // Resumable list skips batch 0
      const remaining = getResumableBatches(state);
      assert.ok(!remaining.some(b => b.batchIndex === b0.batchIndex), 'Completed batch 0 must not re-run on resume');
      assert.strictEqual(remaining.length, state.batches.length - 1);

      // Bisect an unfinished multi-page batch if length > 1
      const multiBatch = state.batches.find(b => b.status !== 'COMPLETED' && b.pageNumbers.length > 1);
      assert.ok(multiBatch, 'Expected at least one multi-page unfinished batch');
      const countBefore = state.batches.length;
      state = bisectBatchInCheckpoint(state, multiBatch!.batchIndex);
      assert.strictEqual(state.batches.length, countBefore + 1);

      await fileStore.save(state);
      const reloaded = await fileStore.findByDocumentHash(triageReport.documentSha256);
      assert.ok(reloaded && reloaded.jobId === 'job-c1-test');
      assert.strictEqual(reloaded.batches[0].status, 'COMPLETED');

      // Complete all remaining batches -> READY_FOR_EVALUATION
      for (const b of getResumableBatches(state)) {
        state = recordBatchSuccess(state, b.batchIndex, {
          modelUsed: 'gemini-3.5-flash-lite',
          clauses: b.pageNumbers.map(pg => ({ source_page: pg, summary: `Clause p.${pg}` }))
        });
      }
      cov = evaluateCheckpointCoverage(state);
      assert.strictEqual(cov.isComplete, true, cov.reason);
      assert.strictEqual(cov.verdictStatus, 'READY_FOR_EVALUATION');
      assert.strictEqual(cov.unprocessedPages.length, 0);
      assert.strictEqual(cov.failedOrUnreadablePages.length, 0);
    } finally {
      fs.rmSync(tmpDir, { recursive: true, force: true });
    }
  });

  check('Security hygiene: zero hardcoded Production DB/Supabase fallbacks in route.ts and rag.ts', () => {
    const routeTxt = fs.readFileSync(
      path.join(ROOT_DIR, 'apps', 'web', 'src', 'app', 'api', 'v1', '[...path]', 'route.ts'),
      'utf8'
    );
    const ragTxt = fs.readFileSync(path.join(ROOT_DIR, 'apps', 'web', 'src', 'lib', 'rag.ts'), 'utf8');
    const badPatterns = [/postgresql:\/\/postgres\.udwjptggvaavoemuvjbm/i, /https:\/\/udwjptggvaavoemuvjbm\.supabase\.co/i];
    for (const rx of badPatterns) {
      assert.ok(!rx.test(routeTxt), `Hardcoded Production DB ref still in route.ts (${rx})`);
      assert.ok(!rx.test(ragTxt), `Hardcoded Production Supabase URL still in rag.ts (${rx})`);
    }
  });

  check('Billing gate blocks live calls when Developer API project tier is UNKNOWN (even with AI Pro subscription)', () => {
    assert.strictEqual(ELIGIBILITY_CONFIG.models.developerApiProjectTierDefault, 'UNKNOWN');
    assert.strictEqual(ELIGIBILITY_CONFIG.models.requireExplicitFreeTierVerification, true);
    const status = verifyDeveloperApiFreeTier({
      apiKeyPresent: true,
      developerApiProjectTier: ELIGIBILITY_CONFIG.models.developerApiProjectTierDefault,
      hasGoogleAiProSubscription: true,
      modelName: 'gemini-3.5-flash-lite'
    });
    assert.strictEqual(status, 'UNKNOWN');
    const gate = enforceBillingGate(status);
    assert.strictEqual(gate.permitted, false);
  });

  console.log(`\n[SUCCESS] Phase C Stage C1 verification: ${passed}/${passed} checks PASSED!`);
}

main().catch((err) => {
  console.error('\n[FAILED] Phase C Stage C1 verification error:', err);
  process.exit(1);
});

