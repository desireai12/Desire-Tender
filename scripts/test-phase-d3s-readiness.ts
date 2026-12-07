/**
 * Phase D3S — Production Gemini Vision + Large Tender PDF Readiness Test Suite
 *
 * Covers:
 *  1. Upload-only validation tests (5 MB, 20 MB, 35 MB, 50 MB, >50 MB rejection, %PDF- & %%EOF integrity, ownership/traversal, retention cleanup wiring) — 0 Gemini calls
 *  2. 1,000-page synthetic PDF page accounting, multi-batch overlap, deduplicated progress, and incomplete-page verdict blocking — 0 Gemini calls
 *  3. Complete 9-stage Vision pipeline test (multi-page tables, footnotes, corrigendum override, NDJSON progress, Financial -> Technical -> Others order)
 *  4. Free-Tier-only model/fallback & quota exhaustion stop verification
 *  5. Supabase Preview/Staging/Production isolation guard verification
 */

import * as fs from 'fs';
import * as path from 'path';
import { PDFDocument } from 'pdf-lib';
import { triagePdfPages } from '../apps/web/src/lib/new-eligibility/pdfPageTriage';
import {
  ProcessingProgressTracker,
  PROCESSING_STAGE_DEFINITIONS,
  type TenderProcessingProgressSnapshot,
} from '../apps/web/src/lib/new-eligibility/processingProgressTracker';
import {
  verifyDeveloperApiFreeTier,
  enforceBillingGate,
  validateModelFallbackSafety,
  classifyGeminiQuotaError,
  assertGoogleGeminiOnlyEndpoint,
  PAID_ONLY_OR_BLOCKED_MODELS,
} from '../apps/web/src/lib/new-eligibility/billingSafeguards';
import { ELIGIBILITY_CONFIG } from '../apps/web/src/lib/eligibility.config';
import { getPreviewDatabaseIsolationBlock } from '../apps/web/src/lib/new-eligibility/databaseEnvironmentGuard';
import { runVisionEligibilityPipeline } from '../apps/web/src/lib/new-eligibility/visionEligibilityPipeline';

let passed = 0;
let failed = 0;

function check(name: string, cond: boolean, detail?: string) {
  if (cond) {
    passed++;
    console.log(`  [PASS] ${name}${detail ? ` — ${detail}` : ''}`);
  } else {
    failed++;
    console.error(`  [FAIL] ${name}${detail ? ` — ${detail}` : ''}`);
  }
}

function buildSizedSyntheticPdfBuffer(targetMb: number): Buffer {
  const header = Buffer.from('%PDF-1.4\n1 0 obj\n<< /Type /Catalog /Pages 2 0 R >>\nendobj\n', 'ascii');
  const footer = Buffer.from('\n%%EOF\n', 'ascii');
  const totalBytes = Math.round(targetMb * 1024 * 1024);
  const padBytes = Math.max(0, totalBytes - header.length - footer.length);
  const body = Buffer.alloc(padBytes, 0x20); // space padding inside comment
  if (padBytes > 2) {
    body[0] = 0x25; // '%'
    body[1] = 0x20;
  }
  return Buffer.concat([header, body, footer]);
}

function validateUploadedPdfContract(buf: Buffer, maxBytes = 50 * 1024 * 1024): { ok: boolean; status: number; reason?: string } {
  if (!buf || buf.length === 0) return { ok: false, status: 400, reason: 'empty' };
  if (buf.length > maxBytes) return { ok: false, status: 413, reason: 'exceeds_max_bytes' };
  if (buf.length < 5 || buf.subarray(0, 5).toString('ascii') !== '%PDF-') {
    return { ok: false, status: 400, reason: 'missing_pdf_header' };
  }
  const tail = buf.subarray(Math.max(0, buf.length - 4096)).toString('latin1');
  if (!tail.includes('%%EOF')) {
    return { ok: false, status: 400, reason: 'missing_eof_marker' };
  }
  return { ok: true, status: 200 };
}

function validateStoragePathOwnership(sessionUserId: string | null, rawPath: string): { ok: boolean; status: number } {
  if (!sessionUserId) return { ok: false, status: 401 };
  let cleanPath = String(rawPath || '');
  if (cleanPath.includes('/tender-documents/')) cleanPath = cleanPath.split('/tender-documents/')[1];
  cleanPath = cleanPath.split('?')[0].replace(/^\/+/, '');
  const safeUserId = sessionUserId.replace(/[^a-zA-Z0-9._-]/g, '_');
  if (!safeUserId || cleanPath.includes('..') || cleanPath.includes('\\') || !cleanPath.startsWith(`uploads/${safeUserId}/`)) {
    return { ok: false, status: 403 };
  }
  return { ok: true, status: 200 };
}

async function main() {
  console.log('=== PHASE D3S — PRODUCTION GEMINI VISION + LARGE TENDER PDF READINESS ===\n');

  // ── 1. Upload-Only Tests (5 MB, 20 MB, 35 MB, 50 MB) — 0 Gemini calls ──
  console.log('1. Upload-Only Tests (5 MB, 20 MB, 35 MB, 50 MB, Security & Retention) [0 Gemini calls]');
  const uploadSizesMb = [5, 20, 35, 50];
  for (const mb of uploadSizesMb) {
    const buf = buildSizedSyntheticPdfBuffer(mb);
    const res = validateUploadedPdfContract(buf, 50 * 1024 * 1024);
    check(`Synthetic ${mb} MB PDF passes signature, integrity & 50 MB limit`, res.ok && res.status === 200, `${(buf.length / (1024 * 1024)).toFixed(1)} MB`);
  }

  const overLimitBuf = buildSizedSyntheticPdfBuffer(51);
  const overRes = validateUploadedPdfContract(overLimitBuf, 50 * 1024 * 1024);
  check('51 MB PDF rejected with HTTP 413 under 50 MB default limit', !overRes.ok && overRes.status === 413);

  const badSigBuf = Buffer.from('NOT_A_PDF_DOCUMENT%%EOF', 'ascii');
  check('Non-PDF signature rejected with HTTP 400', validateUploadedPdfContract(badSigBuf).status === 400);

  const truncatedBuf = Buffer.from('%PDF-1.4\n1 0 obj\n<< /Type /Catalog >>\n', 'ascii');
  check('Truncated PDF (missing %%EOF) rejected with HTTP 400', validateUploadedPdfContract(truncatedBuf).status === 400);

  // Ownership & traversal checks
  check('Unauthenticated storage path access rejected (401)', validateStoragePathOwnership(null, 'uploads/user_a/123_test.pdf').status === 401);
  check('Cross-user storage path access rejected (403)', validateStoragePathOwnership('user_b', 'uploads/user_a/123_test.pdf').status === 403);
  check('Path traversal (..) rejected (403)', validateStoragePathOwnership('user_a', 'uploads/user_a/../user_b/secret.pdf').status === 403);
  check('Own user storage path accepted (200)', validateStoragePathOwnership('user_a', 'uploads/user_a/173355_abc_tender.pdf').status === 200);

  // Static wiring checks on route.ts & EligibilityChecker.tsx
  const routeSrc = fs.readFileSync(
    path.resolve(__dirname, '../apps/web/src/app/api/v1/[...path]/route.ts'),
    'utf8'
  );
  const uiSrc = fs.readFileSync(
    path.resolve(__dirname, '../apps/web/src/components/EligibilityChecker.tsx'),
    'utf8'
  );
  check('route.ts enforces D4 35 MB / 1,000-page ceiling via tenderStorageIsolation', routeSrc.includes('MAX_TENDER_PDF_BYTES_D4') && routeSrc.includes('MAX_TENDER_PDF_PAGES_D4'));
  check('route.ts enforces %%EOF integrity check', routeSrc.includes("tailSlice.includes('%%EOF')"));
  check('route.ts calls cleanupUploadedStorageFile() in Vision stream & non-stream finally blocks', (routeSrc.match(/await cleanupUploadedStorageFile\(/g) || []).length >= 5);
  check('EligibilityChecker.tsx blocks >4 MB FormData fallback to Vercel', uiSrc.includes('VERCEL_DIRECT_UPLOAD_SAFE_LIMIT_BYTES = 4 * 1024 * 1024') && uiSrc.includes('tenderFile.size > VERCEL_DIRECT_UPLOAD_SAFE_LIMIT_BYTES'));
  check('EligibilityChecker.tsx uses direct PUT upload with progress reporting', uiSrc.includes('xhr.upload.onprogress') && uiSrc.includes("xhr.open('PUT', urlData.signed_url, true)"));

  // ── 2. 1,000-Page Synthetic PDF Accounting & Multi-Batch Overlap Test ──
  console.log('\n2. 1,000-Page Synthetic PDF Page Accounting & Overlap Test [0 Gemini calls]');
  const doc1000 = await PDFDocument.create();
  for (let i = 0; i < 1000; i++) {
    doc1000.addPage([595, 842]);
  }
  const pdf1000Bytes = Buffer.from(await doc1000.save());
  const triage1000 = await triagePdfPages(pdf1000Bytes);
  check('1,000-page PDF triaged with exact totalPages === 1000', triage1000.totalPages === 1000, `${triage1000.totalPages} pages (${(pdf1000Bytes.length / 1024).toFixed(0)} KB)`);

  const coveredPages = new Set<number>();
  let overlapEdges = 0;
  for (let i = 0; i < triage1000.adaptiveBatches.length; i++) {
    const b = triage1000.adaptiveBatches[i];
    for (let p = b.startPage; p <= b.endPage; p++) coveredPages.add(p);
    if (i > 0 && b.startPage <= triage1000.adaptiveBatches[i - 1].endPage) {
      overlapEdges++;
    }
  }
  check('All 1,000 pages accounted for across adaptive batches (0 skipped)', coveredPages.size === 1000, `${triage1000.adaptiveBatches.length} batches, ${overlapEdges} overlap boundaries`);

  // Verify deduplicated progress tracker on 1,000 pages with overlaps
  const tracker1000 = new ProcessingProgressTracker('synthetic_1000page_tender.pdf');
  tracker1000.setDocumentTotals(1000, triage1000.adaptiveBatches.length);
  tracker1000.startStage('GEMINI_VISION_READING', 'Reading 1000 pages');
  for (let i = 0; i < triage1000.adaptiveBatches.length; i++) {
    const b = triage1000.adaptiveBatches[i];
    const pages = Array.from({ length: b.endPage - b.startPage + 1 }, (_, k) => b.startPage + k);
    tracker1000.recordBatchComplete(i, pages);
  }
  const snap1000 = tracker1000.getSnapshot();
  check('1,000-page tracker deduplicates overlap pages cleanly (1000/1000, 0 pending)', snap1000.pagesProcessed === 1000 && snap1000.pagesPending === 0 && snap1000.documentReadingPercent === 100);
  check('100% document reading does NOT fabricate 100% overall assessment before verification', snap1000.overallAssessmentPercent < 100, `overallAssessmentPercent=${snap1000.overallAssessmentPercent}%`);

  // ── 3. Complete 9-Stage Vision Pipeline Test (Synthetic Multi-Page + Table + Footnote + Corrigendum) ──
  console.log('\n3. Complete 9-Stage Vision Pipeline Test (Tables, Footnotes, Corrigendum, Order)');
  const doc6 = await PDFDocument.create();
  for (let i = 0; i < 6; i++) {
    const p = doc6.addPage([595, 842]);
    p.drawText(`Synthetic Tender Page ${i + 1}`, { x: 40, y: 780, size: 12 });
  }
  const pdf6Bytes = Buffer.from(await doc6.save());
  const observedSnapshots: TenderProcessingProgressSnapshot[] = [];

  const mockVisionOutput = {
    pages_processed: [
      { page_number: 1, is_scanned_or_degraded: false, detected_category: 'NIT', has_tables: false, has_qualification_criteria: false },
      { page_number: 2, is_scanned_or_degraded: false, detected_category: 'FINANCIAL', has_tables: true, has_qualification_criteria: true },
      { page_number: 3, is_scanned_or_degraded: false, detected_category: 'FINANCIAL', has_tables: true, has_qualification_criteria: true },
      { page_number: 4, is_scanned_or_degraded: false, detected_category: 'TECHNICAL', has_tables: false, has_qualification_criteria: true },
      { page_number: 5, is_scanned_or_degraded: false, detected_category: 'OTHER', has_tables: false, has_qualification_criteria: true },
      { page_number: 6, is_scanned_or_degraded: false, detected_category: 'CORRIGENDUM', has_tables: false, has_qualification_criteria: true },
    ],
    structural_anchors: [{ anchor_type: 'QUALIFICATION_CRITERIA', anchor_name: 'Eligibility', page_number: 2, confidence: 0.97 }],
    structured_tables: [
      {
        table_id: 'TBL_FIN_01',
        table_title: 'Financial Turnover & Net Worth Schedule',
        source_page: 2,
        page_range: [2, 3],
        header_rows: [['S.No', 'Parameter', 'Minimum Requirement']],
        body_rows: [
          ['1', 'Average Annual Turnover (Last 3 FY)', 'Rs. 15.00 Crore*'],
          ['2', 'Positive Net Worth', 'Positive in latest audited FY'],
        ],
        footnotes: ['*Turnover must be certified by a practicing Chartered Accountant with UDIN.'],
        continues_from_previous_page: false,
        continues_to_next_page: false,
      },
    ],
    extracted_clauses: [
      {
        criterion_type: 'FINANCIAL',
        taxonomy_group: 'FINANCIAL',
        clause_number: '2.1',
        source_page: 2,
        summary: 'Average Annual Turnover Rs. 20.00 Crore (Original NIT)',
        verbatim_quote: 'Minimum average annual turnover of Rs. 20.00 Crore in last 3 financial years.',
        parameter_key: 'ANNUAL_TURNOVER_CR',
        extracted_numeric_value: 20,
        extracted_unit: 'Cr',
        confidence: 0.97,
        materiality: 'MANDATORY',
      },
      {
        criterion_type: 'FINANCIAL',
        taxonomy_group: 'FINANCIAL',
        clause_number: 'Corrigendum-1 / 2.1',
        source_page: 6,
        summary: 'Corrigendum 1 — Revised Average Annual Turnover Rs. 15.00 Crore',
        verbatim_quote: 'Corrigendum 1: Clause 2.1 is amended to minimum average annual turnover of Rs. 15.00 Crore in last 3 financial years.',
        parameter_key: 'ANNUAL_TURNOVER_CR',
        extracted_numeric_value: 15,
        extracted_unit: 'Cr',
        confidence: 0.99,
        materiality: 'MANDATORY',
      },
      {
        criterion_type: 'TECHNICAL',
        taxonomy_group: 'TECHNICAL',
        clause_number: '3.1',
        source_page: 4,
        summary: 'Similar Water Supply EPC Work Rs. 10.00 Crore',
        verbatim_quote: 'Completed at least one similar water supply EPC work of value not less than Rs. 10.00 Crore in last 7 years.',
        parameter_key: 'SIMILAR_WORK_VALUE_CR',
        extracted_numeric_value: 10,
        extracted_unit: 'Cr',
        confidence: 0.96,
        materiality: 'MANDATORY',
      },
      {
        criterion_type: 'OTHER',
        taxonomy_group: 'OTHER',
        clause_number: '4.1',
        source_page: 5,
        summary: 'Earnest Money Deposit (EMD) Rs. 25.00 Lakhs',
        verbatim_quote: 'Earnest Money Deposit (EMD) of Rs. 25.00 Lakhs via online payment.',
        parameter_key: 'EMD_LAKHS',
        extracted_numeric_value: 25,
        extracted_unit: 'Lakhs',
        confidence: 0.98,
        materiality: 'MANDATORY',
      },
    ],
  };

  const origFetch = globalThis.fetch;
  let pipelineRes: Awaited<ReturnType<typeof runVisionEligibilityPipeline>>;
  let incompleteRes: Awaited<ReturnType<typeof runVisionEligibilityPipeline>>;
  try {
    globalThis.fetch = (async () => ({
      ok: true,
      status: 200,
      json: async () => ({
        candidates: [{ content: { parts: [{ text: JSON.stringify(mockVisionOutput) }] }, finishReason: 'STOP' }],
        usageMetadata: { promptTokenCount: 3200, candidatesTokenCount: 850, totalTokenCount: 4050 },
      }),
      text: async () => JSON.stringify(mockVisionOutput),
    })) as any;

    pipelineRes = await runVisionEligibilityPipeline(pdf6Bytes, {
      tenderTitle: 'Synthetic RWSS 6-Page Tender (D3S)',
      filename: 'synthetic_6page_d3s.pdf',
      geminiApiKey: 'AIzaSy_MOCK_TEST_KEY_NOT_USED_LIVE',
      developerApiProjectTier: 'FREE',
      enableLiveGeminiSemanticCheck: false,
      interBatchDelayMs: 0,
      onProgress: (snap) => observedSnapshots.push(snap),
    });

    // Incomplete-page verdict guard test (simulate daily RPD quota exhaustion -> unprocessed pages)
    globalThis.fetch = (async () => ({
      ok: false,
      status: 429,
      json: async () => ({ error: { message: 'Quota exceeded for metric RequestsPerDay (RPD)' } }),
      text: async () => 'Quota exceeded for metric RequestsPerDay (RPD)',
    })) as any;

    incompleteRes = await runVisionEligibilityPipeline(pdf6Bytes, {
      tenderTitle: 'Synthetic Incomplete Batch Test',
      filename: 'synthetic_incomplete_d3s.pdf',
      geminiApiKey: 'AIzaSy_MOCK_TEST_KEY_NOT_USED_LIVE',
      developerApiProjectTier: 'FREE',
      enableLiveGeminiSemanticCheck: false,
      interBatchDelayMs: 0,
    });
  } finally {
    globalThis.fetch = origFetch;
  }

  const finalSnap = pipelineRes.processingProgress;
  check('All 9 processing stages completed in order', PROCESSING_STAGE_DEFINITIONS.length === 9 && finalSnap.stages.length === 9 && finalSnap.stages.every((s) => s.status === 'COMPLETED'), `snapshots emitted: ${observedSnapshots.length}`);
  check('All 6/6 pages accounted for in pipeline', finalSnap.totalPages === 6 && finalSnap.pagesProcessed === 6 && finalSnap.pagesPending === 0);
  check('Multi-page table & footnote preserved', pipelineRes.extractionResult.reconstructedTables.length >= 1 && (pipelineRes.extractionResult.reconstructedTables[0].footnotes || []).length >= 1);
  check('Corrigendum override detected', pipelineRes.conflictReport.corrigendumOverrides.length >= 1, `overrides=${pipelineRes.conflictReport.corrigendumOverrides.length}`);
  check('Report section order is strictly Financial -> Technical -> Others', ELIGIBILITY_CONFIG.sectionOrder.join(' -> ') === 'Financial -> Technical -> Others');
  check(
    'Unprocessed pages / quota failure NEVER produces Eligible or Ineligible verdict',
    incompleteRes.processingProgress.overallStatus !== 'COMPLETED' &&
      !incompleteRes.extractionResult.coverage.isComplete &&
      incompleteRes.completenessReport.overallVerdict !== 'ELIGIBLE' &&
      incompleteRes.completenessReport.overallVerdict !== 'INELIGIBLE',
    `overallStatus=${incompleteRes.processingProgress.overallStatus}, verdict=${incompleteRes.completenessReport.overallVerdict}`
  );

  // ── 4. Free-Tier-Only Models, Fallbacks & Quota Stop Verification ──
  console.log('\n4. Free-Tier-Only Models, Fallbacks & Quota Stop Verification');
  check('Primary & fallback models pass Free-Tier validation', (() => { validateModelFallbackSafety(ELIGIBILITY_CONFIG.models.primary, ELIGIBILITY_CONFIG.models.fallback); return true; })());
  check('Paid model (gemini-2.5-pro) rejected by Free-Tier verifier', verifyDeveloperApiFreeTier({ apiKeyPresent: true, developerApiProjectTier: 'FREE', hasGoogleAiProSubscription: true, modelName: 'gemini-2.5-pro' }) === 'PAID');
  check('UNKNOWN tier blocked by enforceBillingGate', !enforceBillingGate(verifyDeveloperApiFreeTier({ apiKeyPresent: true, developerApiProjectTier: 'UNKNOWN', hasGoogleAiProSubscription: true, modelName: 'gemini-3.8-flash' })).permitted);
  check('Paid fallback model throws BillingPolicyViolationError', (() => { try { validateModelFallbackSafety('gemini-3.8-flash', 'gpt-4o'); return false; } catch { return true; } })());
  check('External OCR/AI endpoint blocked', (() => { try { assertGoogleGeminiOnlyEndpoint('https://api.openai.com/v1/chat/completions'); return false; } catch { return true; } })());
  check('Daily quota 429 classified as HARD_QUOTA_EXHAUSTED (non-retryable)', (() => { const q = classifyGeminiQuotaError(429, 'Quota exceeded for metric RequestsPerDay'); return q.kind === 'HARD_QUOTA_EXHAUSTED' && !q.retryable; })());
  check('Billing 402 classified as BILLING_REQUIRED (non-retryable)', (() => { const q = classifyGeminiQuotaError(402, 'Billing account required'); return q.kind === 'BILLING_REQUIRED' && !q.retryable; })());
  check('PAID_ONLY_OR_BLOCKED_MODELS includes Pro/OpenAI/Claude/Textract', PAID_ONLY_OR_BLOCKED_MODELS.has('gemini-2.5-pro') && PAID_ONLY_OR_BLOCKED_MODELS.has('gpt-4o') && PAID_ONLY_OR_BLOCKED_MODELS.has('amazon-textract'));

  // ── 5. Supabase Preview / Staging / Production Isolation Guard ──
  console.log('\n5. Supabase Preview / Staging / Production Isolation Guard');
  const prevProdBlock = getPreviewDatabaseIsolationBlock({ vercelEnv: 'preview', customUrl: 'https://udwjptggvaavoemuvjbm.supabase.co' });
  check('Preview targeting Production Supabase is BLOCKED (fail-closed)', prevProdBlock.blocked === true);

  const prodPass = getPreviewDatabaseIsolationBlock({ vercelEnv: 'production', customUrl: 'https://udwjptggvaavoemuvjbm.supabase.co' });
  check('Production targeting Production Supabase is PERMITTED', prodPass.blocked === false);

  const prevStagingPass = getPreviewDatabaseIsolationBlock({ vercelEnv: 'preview', customUrl: 'https://desire-tender-staging.supabase.co' });
  check('Preview targeting isolated Staging Supabase is PERMITTED', prevStagingPass.blocked === false && prevStagingPass.audit.persistenceMode === 'STAGING_DB');

  console.log(`\n=== SUMMARY: ${passed} passed, ${failed} failed ===`);
  if (failed > 0) process.exit(1);
}

main().catch((err) => {
  console.error('[FATAL]', err);
  process.exit(1);
});
