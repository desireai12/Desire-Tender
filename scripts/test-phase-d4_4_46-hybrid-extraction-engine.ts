/**
 * Phase D4.4.46 Offline Verification Suite & Benchmark
 *
 * Tests all 18 required scenarios + real Final06.pdf page-accounting reconciliation +
 * independent Text-Only vs. Vision offline benchmark (ZERO live Gemini API calls).
 */

import * as assert from 'assert';
import * as fs from 'fs';
import { PDFDocument } from 'pdf-lib';

import {
  analysePdfIntelligence,
  buildReconciledPageAccounting,
  type PdfIntelligenceAnalysisResult,
} from '../apps/web/src/lib/new-eligibility/pdfIntelligenceAnalyser';
import {
  InMemoryCheckpointStore,
  createInitialCheckpointState,
  createHybridCheckpointStateFromIntelligencePlan,
  evaluateCheckpointCoverage,
  type ExtractionCheckpointState,
} from '../apps/web/src/lib/new-eligibility/extractionCheckpoint';
import {
  extractBatchWithGeminiTextOnly,
  runHybridDocumentExtraction,
  executeSingleHybridBatchStep,
  consolidateHybridCriteria,
  buildTextOnlyGeminiRequestPayload,
  validateTextOnlyExtractionSchema,
  type TextOnlyBatchInput,
  type MockTextExecutorOutput,
  type TextOnlyGeminiRequestPayload,
} from '../apps/web/src/lib/new-eligibility/hybridExtractionEngine';
import type {
  BatchPageRange,
  GeminiVisionOptions,
  VisionBatchResult,
} from '../apps/web/src/lib/new-eligibility/geminiVisionClient';
import { calculateTokenCost } from '../apps/web/src/lib/new-eligibility/geminiVisionClient';

const MODEL = 'gemini-3.1-flash-lite';
const REAL_PDF_PATH = 'C:\\Users\\Garv Khandelwal\\Downloads\\Final06.pdf';

let passed = 0;
let failed = 0;

async function runTest(name: string, fn: () => Promise<void> | void): Promise<void> {
  try {
    await fn();
    passed++;
    console.log(`  [PASS] ${name}`);
  } catch (err: any) {
    failed++;
    console.error(`  [FAIL] ${name}: ${err?.message || err}`);
    if (err?.stack) console.error(err.stack);
  }
}

async function createSyntheticPdf(pageCount: number): Promise<Buffer> {
  const doc = await PDFDocument.create();
  for (let i = 0; i < pageCount; i++) {
    doc.addPage([595, 842]);
  }
  const bytes = await doc.save();
  return Buffer.from(bytes);
}

function makeVisionSuccess(
  range: BatchPageRange,
  pageNumbers: number[],
  opts?: {
    clauses?: VisionBatchResult['extracted_clauses'];
    tables?: VisionBatchResult['structured_tables'];
    scannedPages?: number[];
    promptTokens?: number;
    outputTokens?: number;
    latencyMs?: number;
    method?: VisionBatchResult['extractionMethod'];
  }
): VisionBatchResult {
  const promptTokens = opts?.promptTokens ?? pageNumbers.length * 620 + 750;
  const outputTokens = opts?.outputTokens ?? pageNumbers.length * 310 + 180;
  const latencyMs = opts?.latencyMs ?? pageNumbers.length * 110;
  const scannedSet = new Set(opts?.scannedPages || []);
  const market = calculateTokenCost(MODEL, promptTokens, outputTokens, 0);

  return {
    batchIndex: range.batchIndex,
    startPage: range.startPage,
    endPage: range.endPage,
    pageNumbers,
    modelUsed: MODEL,
    finishReason: 'STOP',
    pages_processed: pageNumbers.map(p => ({
      page_number: p,
      is_scanned_or_degraded: scannedSet.has(p),
      detected_category: 'FINANCIAL',
      has_tables: Boolean(opts?.tables && opts.tables.length > 0),
      has_qualification_criteria: Boolean(opts?.clauses && opts.clauses.length > 0),
      extracted_text_summary: `Vision summary p.${p}`,
    })),
    structural_anchors: [],
    structured_tables: opts?.tables || [],
    extracted_clauses: opts?.clauses || [],
    token_metrics: {
      promptTokenCount: promptTokens,
      candidatesTokenCount: outputTokens,
      thinkingTokenCount: 0,
      totalTokenCount: promptTokens + outputTokens,
      estimatedMarketValueUsd: market,
      payableCostUsd: 0,
      costUsd: market,
      latencyMs,
    },
    attempts: [
      {
        attemptNumber: 1,
        model: MODEL,
        status: 'SUCCEEDED',
        promptTokens,
        candidatesTokens: outputTokens,
        thinkingTokens: 0,
        totalTokens: promptTokens + outputTokens,
        estimatedMarketValueUsd: market,
        payableCostUsd: 0,
        costUsd: market,
        latencyMs,
        error: null,
      },
    ],
    status: scannedSet.size > 0 ? 'OCR_FALLBACK_REQUIRED' : 'SUCCESS',
    extractionMethod: opts?.method || 'GEMINI_VISION',
    ocrFallbackPages: Array.from(scannedSet),
    errorMessage: null,
  };
}

function makeVisionStatus(
  range: BatchPageRange,
  pageNumbers: number[],
  status: VisionBatchResult['status'],
  opts?: {
    errorMessage?: string;
    finishReason?: string;
    quotaKind?: VisionBatchResult['quotaKind'];
    pauseStatus?: VisionBatchResult['recommendedPauseStatus'];
    retryAfterMs?: number;
    latencyMs?: number;
  }
): VisionBatchResult {
  const promptTokens = pageNumbers.length * 520 + 600;
  const latencyMs = opts?.latencyMs ?? 95;
  return {
    batchIndex: range.batchIndex,
    startPage: range.startPage,
    endPage: range.endPage,
    pageNumbers,
    modelUsed: MODEL,
    finishReason: opts?.finishReason || 'STOP',
    pages_processed: [],
    structural_anchors: [],
    structured_tables: [],
    extracted_clauses: [],
    token_metrics: {
      promptTokenCount: promptTokens,
      candidatesTokenCount: 0,
      thinkingTokenCount: 0,
      totalTokenCount: promptTokens,
      estimatedMarketValueUsd: 0,
      payableCostUsd: 0,
      costUsd: 0,
      latencyMs,
    },
    attempts: [
      {
        attemptNumber: 1,
        model: MODEL,
        status:
          status === 'RATE_LIMITED'
            ? 'RATE_LIMITED'
            : status === 'BILLING_ERROR'
              ? 'BILLING_ERROR'
              : status === 'TRUNCATED_NEEDS_BISECTION'
                ? 'MAX_TOKENS_TRUNCATED'
                : 'FAILED',
        promptTokens,
        candidatesTokens: 0,
        thinkingTokens: 0,
        totalTokens: promptTokens,
        estimatedMarketValueUsd: 0,
        payableCostUsd: 0,
        costUsd: 0,
        latencyMs,
        error: opts?.errorMessage || status,
      },
    ],
    status,
    ocrFallbackPages: [],
    errorMessage: opts?.errorMessage || status,
    quotaKind: opts?.quotaKind ?? null,
    recommendedPauseStatus: opts?.pauseStatus ?? null,
    recommendedRetryAfterMs: opts?.retryAfterMs ?? null,
  };
}

async function main() {
  console.log('\n=== Phase D4.4.46 Hybrid Text & Vision Extraction Engine Test Suite ===\n');

  // ── Test 1: Digital financial prose ────────────────────────────────────────
  await runTest('1. Digital financial prose uses TEXT_ONLY_SEMANTIC with zero binary PDF/images', async () => {
    const pdfBuf = await createSyntheticPdf(1);
    const pageTexts = [
      {
        pageNumber: 1,
        text: 'Clause 3.1 Financial Eligibility: Bidder must have Average Annual Financial Turnover of INR 45.00 Crore during the last 3 financial years and positive net worth.',
      },
    ];
    let sawPayload = false;
    const res = await runHybridDocumentExtraction(pdfBuf, {
      jobId: 'test_fin_1',
      customPerPageExtractor: async () => pageTexts,
      customTextBatchExecutor: async (_input, payload): Promise<MockTextExecutorOutput> => {
        sawPayload = true;
        // Strict guarantee: ZERO inlineData / base64 PDF or images
        assert.strictEqual(payload.contents[0].parts.length, 1);
        assert.ok(typeof payload.contents[0].parts[0].text === 'string');
        assert.ok(!('inlineData' in (payload.contents[0].parts[0] as any)));
        return {
          modelUsed: MODEL,
          promptTokens: 320,
          outputTokens: 140,
          latencyMs: 35,
          rawJson: {
            needs_vision_escalation: false,
            escalation_reason: null,
            escalation_pages: [],
            pages_processed: [
              {
                page_number: 1,
                is_scanned_or_degraded: false,
                detected_category: 'FINANCIAL',
                has_tables: false,
                has_qualification_criteria: true,
                extracted_text_summary: 'Financial turnover INR 45.00 Cr',
              },
            ],
            structural_anchors: [],
            extracted_clauses: [
              {
                criterion_id: 'FIN_TURNOVER_01',
                criterion_type: 'FINANCIAL',
                clause_number: '3.1',
                source_page: 1,
                verbatim_quote: 'Average Annual Financial Turnover of INR 45.00 Crore during the last 3 financial years',
                summary: 'Minimum average annual turnover of INR 45.00 Crore over last 3 FYs',
                requirement_status: 'MANDATORY',
                materiality: 'MANDATORY',
                parameter_key: 'average_annual_turnover',
                extracted_numeric_value: 45.0,
                extracted_unit: 'Cr',
                reference_period: 'Last 3 financial years',
                confidence: 0.96,
                review_status: 'VERIFIED',
              },
            ],
          },
        };
      },
    });

    assert.strictEqual(sawPayload, true);
    assert.strictEqual(res.coverage.isComplete, true);
    assert.strictEqual(res.consolidated.clauses.length, 1);
    assert.strictEqual(res.consolidated.clauses[0].criterion_type, 'FINANCIAL');
    assert.strictEqual(res.consolidated.clauses[0].extracted_numeric_value, 45);
    assert.strictEqual(res.consolidated.clauses[0].extracted_unit, 'Cr');
    assert.strictEqual(res.consolidated.clauses[0].extraction_method, 'GEMINI_TEXT_ONLY');
    assert.strictEqual(res.metrics.visionPath.callsCount, 0);
  });

  // ── Test 2: Digital technical clauses ──────────────────────────────────────
  await runTest('2. Digital technical clauses extract similar work, capacity & O&M periods cleanly', async () => {
    const pdfBuf = await createSyntheticPdf(1);
    const res = await runHybridDocumentExtraction(pdfBuf, {
      jobId: 'test_tech_2',
      customPerPageExtractor: async () => [
        {
          pageNumber: 1,
          text: 'Clause 4.2 Technical Qualification: Bidder shall have completed similar work of water supply pipeline with 15 MLD WTP and 3 years O&M experience worth INR 32 Crore.',
        },
      ],
      customTextBatchExecutor: async () => ({
        modelUsed: MODEL,
        rawJson: {
          needs_vision_escalation: false,
          pages_processed: [
            {
              page_number: 1,
              is_scanned_or_degraded: false,
              detected_category: 'TECHNICAL',
              has_tables: false,
              has_qualification_criteria: true,
            },
          ],
          extracted_clauses: [
            {
              criterion_id: 'TECH_SIM_01',
              criterion_type: 'TECHNICAL',
              clause_number: '4.2',
              source_page: 1,
              verbatim_quote: 'completed similar work of water supply pipeline with 15 MLD WTP and 3 years O&M experience',
              summary: 'Similar water supply work with 15 MLD WTP & 3 years O&M',
              requirement_status: 'MANDATORY',
              parameter_key: 'similar_work_experience',
              extracted_numeric_value: 32,
              extracted_unit: 'Cr',
              required_period: '3 years O&M',
              confidence: 0.94,
              review_status: 'VERIFIED',
            },
          ],
        },
      }),
    });

    assert.strictEqual(res.coverage.isComplete, true);
    assert.strictEqual(res.consolidated.clauses[0].criterion_type, 'TECHNICAL');
    assert.strictEqual(res.consolidated.clauses[0].required_period, '3 years O&M');
  });

  // ── Test 3: Others & statutory requirements + Financial->Technical->Others order ──
  await runTest('3. Others & statutory clauses classify accurately and report order stays Financial -> Technical -> Others', async () => {
    const pdfBuf = await createSyntheticPdf(3);
    const res = await runHybridDocumentExtraction(pdfBuf, {
      jobId: 'test_others_3',
      customPerPageExtractor: async () => [
        {
          pageNumber: 1,
          text: 'Mandatory Statutory Documents: Valid GSTIN registration, PAN Card, Class AA contractor licence, and notarized non-blacklisting affidavit.',
        },
        {
          pageNumber: 2,
          text: 'Technical Experience: Successful commissioning of 25 km DI pipeline project in last 5 years.',
        },
        {
          pageNumber: 3,
          text: 'Financial Turnover: Minimum average annual turnover Rs. 20 Crore in last 3 years.',
        },
      ],
      customTextBatchExecutor: async input => ({
        modelUsed: MODEL,
        rawJson: {
          needs_vision_escalation: false,
          pages_processed: input.pageNumbers.map(p => ({
            page_number: p,
            is_scanned_or_degraded: false,
            detected_category: p === 1 ? 'OTHERS' : p === 2 ? 'TECHNICAL' : 'FINANCIAL',
            has_tables: false,
            has_qualification_criteria: true,
          })),
          extracted_clauses: [
            {
              criterion_id: 'OTH_STAT_1',
              criterion_type: 'OTHERS',
              clause_number: '2.1',
              source_page: 1,
              verbatim_quote: 'Valid GSTIN registration, PAN Card, Class AA contractor licence, and non-blacklisting affidavit',
              summary: 'GST, PAN, Class AA contractor licence, non-blacklisting affidavit',
              requirement_status: 'MANDATORY',
              parameter_key: 'statutory_registrations',
              confidence: 0.93,
            },
            {
              criterion_id: 'TECH_PIPE_2',
              criterion_type: 'TECHNICAL',
              clause_number: '5.1',
              source_page: 2,
              verbatim_quote: 'Successful commissioning of 25 km DI pipeline project in last 5 years',
              summary: 'Commissioned 25 km DI pipeline project',
              requirement_status: 'MANDATORY',
              extracted_numeric_value: 25,
              extracted_unit: 'km',
              confidence: 0.92,
            },
            {
              criterion_id: 'FIN_TURN_3',
              criterion_type: 'FINANCIAL',
              clause_number: '6.1',
              source_page: 3,
              verbatim_quote: 'Minimum average annual turnover Rs. 20 Crore in last 3 years',
              summary: 'Average annual turnover Rs. 20 Cr',
              requirement_status: 'MANDATORY',
              extracted_numeric_value: 20,
              extracted_unit: 'Cr',
              confidence: 0.95,
            },
          ],
        },
      }),
    });

    assert.strictEqual(res.consolidated.clauses.length, 3);
    assert.deepStrictEqual(
      res.consolidated.clauses.map(c => c.criterion_type),
      ['FINANCIAL', 'TECHNICAL', 'OTHERS']
    );
  });

  // ── Test 4: Scanned pages routed exclusively to VISION_MULTIMODAL ──────────
  await runTest('4. Scanned / low-body-text pages route strictly to VISION_MULTIMODAL', async () => {
    const pdfBuf = await createSyntheticPdf(1);
    let visionPagesSeen: number[] = [];
    let textCalls = 0;

    const res = await runHybridDocumentExtraction(pdfBuf, {
      jobId: 'test_scanned_4',
      customPerPageExtractor: async () => [
        { pageNumber: 1, text: 'AMRUT 2.0 Work of Augmentation\n1 | P a g e' }, // after header/footer strip -> 0 body chars -> scanned
      ],
      customTextBatchExecutor: async () => {
        textCalls++;
        return { rawJson: { pages_processed: [], extracted_clauses: [] } };
      },
      customVisionBatchRunner: async (_buf, range, _opts) => {
        visionPagesSeen = range.pageNumbers || [range.startPage];
        return makeVisionSuccess(range, visionPagesSeen, {
          scannedPages: visionPagesSeen,
          clauses: [
            {
              criterion_type: 'FINANCIAL',
              source_page: 1,
              verbatim_quote: 'Scanned bank solvency certificate requirement INR 5 Crore',
              summary: 'Solvency INR 5 Cr from scanned annexure',
              materiality: 'MANDATORY',
              extracted_numeric_value: 5,
              extracted_unit: 'Cr',
              confidence: 0.82,
            },
          ],
        });
      },
    });

    assert.strictEqual(textCalls, 0);
    assert.deepStrictEqual(visionPagesSeen, [1]);
    assert.strictEqual(res.checkpointState.batches[0].batchMode, 'VISION_MULTIMODAL');
    assert.strictEqual(res.consolidated.clauses[0].extracted_numeric_value, 5);
  });

  // ── Test 5: Complex eligibility table routed to VISION_MULTIMODAL ──────────
  await runTest('5. Complex eligibility tables route to VISION_MULTIMODAL and reconstruct all rows/cells', async () => {
    const pdfBuf = await createSyntheticPdf(1);
    let hitVision = false;

    const res = await runHybridDocumentExtraction(pdfBuf, {
      jobId: 'test_table_5',
      customPerPageExtractor: async () => [
        {
          pageNumber: 1,
          text:
            'Financial Qualification Schedule\n' +
            'Sl No | Criterion Description | Single Entity | Lead JV Partner | Other Partner\n' +
            '1 | Annual Financial Turnover | Rs. 50.00 Cr | 50% (Rs. 25.00 Cr) | 25% (Rs. 12.50 Cr)\n' +
            '2 | Net Worth (Positive) | Must be positive | Positive | Positive\n' +
            '3 | Solvency Certificate | Rs. 15.00 Cr | Rs. 10.00 Cr | Rs. 5.00 Cr\n' +
            '4 | Bid Capacity | >= PAC | 50% of PAC | 25% of PAC',
        },
      ],
      customVisionBatchRunner: async (_buf, range) => {
        hitVision = true;
        return makeVisionSuccess(range, [1], {
          tables: [
            {
              table_identifier: 'tbl_fin_jv',
              start_page: 1,
              end_page: 1,
              category: 'FINANCIAL',
              title: 'JV Financial Qualification Matrix',
              expected_column_count: 5,
              header_levels: [
                {
                  level: 1,
                  cells: [
                    { title: 'Sl No', col_index: 0, col_span: 1, row_span: 1 },
                    { title: 'Criterion', col_index: 1, col_span: 1, row_span: 1 },
                    { title: 'Single', col_index: 2, col_span: 1, row_span: 1 },
                    { title: 'Lead JV', col_index: 3, col_span: 1, row_span: 1 },
                    { title: 'Other JV', col_index: 4, col_span: 1, row_span: 1 },
                  ],
                },
              ],
              headers: ['Sl No', 'Criterion', 'Single', 'Lead JV', 'Other JV'],
              rows: [
                {
                  row_index: 1,
                  source_page: 1,
                  cells: [
                    { value: '1', col_span: 1, row_span: 1, is_empty_structural: false, uncertainty_flag: 'NONE', source_page: 1 },
                    { value: 'Annual Financial Turnover', col_span: 1, row_span: 1, is_empty_structural: false, uncertainty_flag: 'NONE', source_page: 1 },
                    { value: 'Rs. 50.00 Cr', col_span: 1, row_span: 1, is_empty_structural: false, uncertainty_flag: 'NONE', source_page: 1 },
                    { value: '50%', col_span: 1, row_span: 1, is_empty_structural: false, uncertainty_flag: 'NONE', source_page: 1 },
                    { value: '25%', col_span: 1, row_span: 1, is_empty_structural: false, uncertainty_flag: 'NONE', source_page: 1 },
                  ],
                },
              ],
              is_multi_page: false,
              reconstruction_confidence: 0.97,
            },
          ],
          clauses: [
            {
              criterion_type: 'FINANCIAL',
              source_page: 1,
              verbatim_quote: 'Annual Financial Turnover Rs. 50.00 Cr Lead JV 50%',
              summary: 'JV Annual Turnover matrix',
              materiality: 'MANDATORY',
              extracted_numeric_value: 50,
              extracted_unit: 'Cr',
              confidence: 0.95,
            },
          ],
        });
      },
    });

    assert.strictEqual(hitVision, true);
    assert.strictEqual(res.consolidated.reconstructedTables.length, 1);
    assert.strictEqual(res.consolidated.reconstructedTables[0].qualityReport.reliabilityStatus, 'RELIABLE');
  });

  // ── Test 6: Multi-page tables kept intact in Vision & stitched ─────────────
  await runTest('6. Multi-page eligibility table preserves continuation across pages in VISION_MULTIMODAL', async () => {
    const pdfBuf = await createSyntheticPdf(2);
    const res = await runHybridDocumentExtraction(pdfBuf, {
      jobId: 'test_multipage_tbl_6',
      customPerPageExtractor: async () => [
        {
          pageNumber: 1,
          text:
            'Table 1: Key Technical Equipment Required\n' +
            'Sl No | Equipment | Min Nos\n' +
            '1 | Excavator 1.2 cum | 2\n' +
            '2 | Crane 20T | 1',
        },
        {
          pageNumber: 2,
          text:
            'Continued from previous page\n' +
            'Sl No | Equipment | Min Nos\n' +
            '3 | Welding Generator | 4\n' +
            '4 | Hydro-testing Pump | 3\n' +
            'Total Units | | 10',
        },
      ],
      customVisionBatchRunner: async (_buf, range) => {
        const pgs = range.pageNumbers || [1, 2];
        return makeVisionSuccess(range, pgs, {
          tables: [
            {
              table_identifier: 'tbl_equip_1',
              start_page: 1,
              end_page: 2,
              category: 'TECHNICAL',
              title: 'Key Technical Equipment Required',
              expected_column_count: 3,
              headers: ['Sl No', 'Equipment', 'Min Nos'],
              rows: [
                { row_index: 1, source_page: 1, cells: [{ value: '1' }, { value: 'Excavator' }, { value: '2' }] },
                { row_index: 2, source_page: 2, is_subtotal_or_total_row: true, cells: [{ value: 'Total' }, { value: '' }, { value: '10' }] },
              ],
              continues_from_previous_page: false,
              continues_to_next_page: false,
              is_multi_page: true,
              reconstruction_confidence: 0.94,
            },
          ],
          clauses: [
            {
              criterion_type: 'TECHNICAL',
              source_page: 1,
              verbatim_quote: 'Key Technical Equipment Required Excavator 2 nos',
              summary: 'Key technical equipment requirement',
              materiality: 'MANDATORY',
              confidence: 0.9,
            },
          ],
        });
      },
    });

    assert.strictEqual(res.consolidated.tableQualitySummary.multiPageTables, 1);
    assert.strictEqual(res.consolidated.reconstructedTables[0].startPage, 1);
    assert.strictEqual(res.consolidated.reconstructedTables[0].endPage, 2);
  });

  // ── Test 7: Legacy KrutiDev Hindi page escalates to Vision ─────────────────
  await runTest('7. Legacy KrutiDev Hindi page escalates strictly to VISION_MULTIMODAL', async () => {
    const pdfBuf = await createSyntheticPdf(1);
    let visionHit = false;
    const res = await runHybridDocumentExtraction(pdfBuf, {
      jobId: 'test_krutidev_7',
      customPerPageExtractor: async () => [
        {
          pageNumber: 1,
          text: "ANNEXURE – 2\nizi=& ^^l^^ 'kiFk&i= ¼ :i;s 500@& ds ukWu T;wfMf'k;y LVkEi isij ij½ fu;kstd ds uke fooj.k",
        },
      ],
      customVisionBatchRunner: async (_buf, range) => {
        visionHit = true;
        return makeVisionSuccess(range, [1], {
          clauses: [
            {
              criterion_type: 'OTHERS',
              source_page: 1,
              verbatim_quote: 'ANNEXURE – 2 Non-judicial stamp paper Rs. 500 affidavit undertaking',
              summary: 'Affidavit on Rs. 500 non-judicial stamp paper (KrutiDev Hindi)',
              materiality: 'MANDATORY',
              confidence: 0.88,
            },
          ],
        });
      },
    });

    assert.strictEqual(visionHit, true);
    assert.strictEqual(res.intelligenceUsed?.ledger[0].hasLegacyNonUnicodeFont, true);
    assert.strictEqual(res.intelligenceUsed?.ledger[0].ledgerStatus, 'VISUAL_REVIEW_REQUIRED');
    assert.strictEqual(res.consolidated.clauses[0].criterion_type, 'OTHERS');
  });

  // ── Test 8: Drawings & diagrams routed to Vision ───────────────────────────
  await runTest('8. Drawings and engineering diagrams route to VISION_MULTIMODAL', async () => {
    const pdfBuf = await createSyntheticPdf(1);
    // Construct page text matching DRAWING_TITLEBLOCK_RULES (>= 85 chars so scanned check stays false and drawing signal routes to Vision)
    let visionCalls = 0;
    const res = await runHybridDocumentExtraction(pdfBuf, {
      jobId: 'test_drawing_8',
      customPerPageExtractor: async () => [
        {
          pageNumber: 1,
          text: 'GENERAL ARRANGEMENT DRAWING\nINTAKE WELL & ELEVATION LAYOUT PLAN\nSCALE: 1:100\nDRG NO: DES-GA-01\nREV-02\nALL DIMENSIONS IN MILLIMETERS',
        },
      ],
      customVisionBatchRunner: async (_buf, range) => {
        visionCalls++;
        return makeVisionSuccess(range, [1], {
          clauses: [],
        });
      },
    });

    assert.strictEqual(visionCalls, 1);
    assert.strictEqual(res.intelligenceUsed?.ledger[0].hasDrawingOrDiagramSignals, true);
    assert.strictEqual(res.checkpointState.batches[0].batchMode, 'VISION_MULTIMODAL');
  });

  // ── Test 9: Corrigenda & amendment superseding without deleting original ───
  await runTest('9. Corrigenda supersede earlier threshold while preserving original requirement & provenance', async () => {
    const pdfBuf = await createSyntheticPdf(2);
    const res = await runHybridDocumentExtraction(pdfBuf, {
      jobId: 'test_corrigendum_9',
      customPerPageExtractor: async () => [
        {
          pageNumber: 1,
          text: 'Clause 3.1 Financial Eligibility: Average annual financial turnover shall be at least Rs. 50.00 Crore over the last 3 years.',
        },
        {
          pageNumber: 2,
          text: 'Corrigendum No. 1 Amendment to Clause 3.1: The required average annual turnover is revised and reduced to Rs. 35.00 Crore.',
        },
      ],
      customTextBatchExecutor: async input => ({
        modelUsed: MODEL,
        rawJson: {
          needs_vision_escalation: false,
          pages_processed: input.pageNumbers.map(p => ({
            page_number: p,
            is_scanned_or_degraded: false,
            detected_category: 'FINANCIAL',
            has_tables: false,
            has_qualification_criteria: true,
          })),
          extracted_clauses: input.pageNumbers.map(p =>
            p === 1
              ? {
                  criterion_id: 'FIN_TURN_BASE',
                  criterion_type: 'FINANCIAL',
                  clause_number: '3.1',
                  source_page: 1,
                  verbatim_quote: 'Average annual financial turnover shall be at least Rs. 50.00 Crore',
                  summary: 'Base annual turnover requirement Rs. 50.00 Cr',
                  requirement_status: 'MANDATORY',
                  parameter_key: 'annual_turnover',
                  extracted_numeric_value: 50,
                  extracted_unit: 'Cr',
                  is_addendum: false,
                  confidence: 0.95,
                }
              : {
                  criterion_id: 'FIN_TURN_CORR1',
                  criterion_type: 'FINANCIAL',
                  clause_number: 'Corrigendum 1 / Clause 3.1',
                  source_page: 2,
                  verbatim_quote: 'The required average annual turnover is revised and reduced to Rs. 35.00 Crore',
                  summary: 'Corrigendum 1 revised annual turnover Rs. 35.00 Cr',
                  requirement_status: 'MANDATORY',
                  parameter_key: 'annual_turnover',
                  extracted_numeric_value: 35,
                  extracted_unit: 'Cr',
                  is_addendum: true,
                  corrigendum_sequence: 1,
                  supersedes_clause_number: '3.1',
                  confidence: 0.97,
                }
          ),
        },
      }),
    });

    assert.strictEqual(res.consolidated.conflictReport.corrigendumOverrides.length, 1);
    assert.strictEqual(res.consolidated.clauses.length, 2); // Original retained!
    const base = res.consolidated.clauses.find(c => c.criterion_id === 'FIN_TURN_BASE')!;
    const corr = res.consolidated.clauses.find(c => c.criterion_id === 'FIN_TURN_CORR1')!;
    assert.strictEqual(base.source_page, 1);
    assert.strictEqual(base.amendment_status, 'SUPERSEDED_BY_CORRIGENDUM');
    assert.strictEqual(base.superseded_by_page, 2);
    assert.strictEqual(corr.source_page, 2);
    assert.strictEqual(corr.amendment_status, 'ACTIVE_AMENDMENT');
  });

  // ── Test 10: Text-only RECITATION bisection + paraphrased single-page recovery ──
  await runTest('10. Text-only RECITATION bisects multi-page batch and uses paraphrased prompt without repeating identical prompt', async () => {
    const pdfBuf = await createSyntheticPdf(2);
    const seenPrompts: string[] = [];

    const res = await runHybridDocumentExtraction(pdfBuf, {
      jobId: 'test_text_recitation_10',
      customPerPageExtractor: async () => [
        {
          pageNumber: 1,
          text: 'Clause 3.2 Financial Solvency Eligibility: Bidder must furnish a minimum solvency certificate of INR 8.00 Crore issued by a nationalized or scheduled commercial bank.',
        },
        {
          pageNumber: 2,
          text: 'Standard GCC Clause 9.1 Mandatory Non-Blacklisting Undertaking: Bidder shall submit a sworn declaration and undertaking confirming compliance with statutory safety and tender terms.',
        },
      ],
      customTextBatchExecutor: async (input, payload) => {
        const promptText = payload.contents[0].parts[0].text;
        seenPrompts.push(promptText);
        // Multi-page triggers RECITATION
        if (input.pageNumbers.length > 1) {
          return { finishReason: 'RECITATION', rawText: '' };
        }
        // Page 2 single-page STANDARD triggers RECITATION -> must switch to RECITATION_PARAPHRASED
        if (input.pageNumbers[0] === 2 && !promptText.includes('STRICT RECITATION-SAFE MODE')) {
          return { finishReason: 'RECITATION', rawText: '' };
        }
        if (input.pageNumbers[0] === 2) {
          return {
            modelUsed: MODEL,
            rawJson: {
              needs_vision_escalation: false,
              pages_processed: [
                {
                  page_number: 2,
                  is_scanned_or_degraded: false,
                  detected_category: 'OTHERS',
                  has_tables: false,
                  has_qualification_criteria: true,
                },
              ],
              extracted_clauses: [
                {
                  criterion_id: 'OTH_GCC_2',
                  criterion_type: 'OTHERS',
                  clause_number: '9.1',
                  source_page: 2,
                  verbatim_quote: 'Mandatory safety and statutory environmental compliance per GCC 9.1',
                  summary: 'Mandatory statutory safety compliance (paraphrased)',
                  requirement_status: 'MANDATORY',
                  confidence: 0.9,
                },
              ],
            },
          };
        }
        return {
          modelUsed: MODEL,
          rawJson: {
            needs_vision_escalation: false,
            pages_processed: [
              {
                page_number: 1,
                is_scanned_or_degraded: false,
                detected_category: 'FINANCIAL',
                has_tables: false,
                has_qualification_criteria: true,
              },
            ],
            extracted_clauses: [
              {
                criterion_id: 'FIN_SOLV_1',
                criterion_type: 'FINANCIAL',
                clause_number: '3.2',
                source_page: 1,
                verbatim_quote: 'Minimum solvency of INR 8 Crore from a scheduled bank',
                summary: 'Solvency certificate INR 8 Cr',
                requirement_status: 'MANDATORY',
                extracted_numeric_value: 8,
                extracted_unit: 'Cr',
                confidence: 0.95,
              },
            ],
          },
        };
      },
    });

    assert.strictEqual(res.coverage.isComplete, true);
    assert.ok(seenPrompts.some(p => p.includes('STRICT RECITATION-SAFE MODE')));
    // Ensure Page 2 STANDARD prompt was never sent twice
    const page2StandardCalls = seenPrompts.filter(
      p => p.includes('ORIGINAL DOCUMENT PAGE 2') && !p.includes('STRICT RECITATION-SAFE MODE') && !p.includes('ORIGINAL DOCUMENT PAGE 1')
    );
    assert.strictEqual(page2StandardCalls.length, 1);
    const recoveredBatch = res.checkpointState.batches.find(b => b.pageNumbers.includes(2))!;
    assert.strictEqual(recoveredBatch.extractionMethod, 'GEMINI_TEXT_PARAPHRASED');
  });

  // ── Test 11: Vision RECITATION + DEFERRED_FAILED non-blocking behavior ──────
  await runTest('11. Vision RECITATION bisects, falls back, defers unrecoverable page, and continues pending batches', async () => {
    const pdfBuf = await createSyntheticPdf(3);
    const res = await runHybridDocumentExtraction(pdfBuf, {
      jobId: 'test_vision_recitation_11',
      customPerPageExtractor: async () => [
        { pageNumber: 1, text: '' }, // Scanned -> Vision
        { pageNumber: 2, text: '' }, // Scanned -> Vision
        {
          pageNumber: 3,
          text: 'Clause 3.1 Financial Turnover Eligibility: The bidder must demonstrate Minimum Average Annual Financial Turnover of Rs. 30.00 Crore over the last 3 consecutive financial years.',
        }, // Digital eligibility text (>= 80 chars) -> TEXT_ONLY_SEMANTIC
      ],
      customLocalTextExtractor: async () => null, // Page 2 truly scanned -> unreadable text
      customVisionBatchRunner: async (_buf, range, opts) => {
        const pgs = range.pageNumbers || [range.startPage];
        if (pgs.length > 1) {
          return makeVisionStatus(range, pgs, 'TRUNCATED_NEEDS_BISECTION', {
            finishReason: 'RECITATION',
            errorMessage: 'Multi-page Vision RECITATION',
          });
        }
        if (pgs[0] === 2) {
          return makeVisionStatus(range, pgs, opts?.promptMode === 'RECITATION_PARAPHRASED' ? 'FAILED' : 'RECITATION_SINGLE_PAGE', {
            finishReason: 'RECITATION',
            errorMessage: 'Single-page Vision RECITATION',
          });
        }
        return makeVisionSuccess(range, pgs, {
          scannedPages: [1],
          clauses: [
            {
              criterion_type: 'OTHERS',
              source_page: 1,
              verbatim_quote: 'Scanned Page 1 declaration recovered cleanly',
              summary: 'Scanned undertaking p.1',
              materiality: 'MANDATORY',
              confidence: 0.85,
            },
          ],
        });
      },
      customTextBatchExecutor: async () => ({
        modelUsed: MODEL,
        rawJson: {
          needs_vision_escalation: false,
          pages_processed: [
            {
              page_number: 3,
              is_scanned_or_degraded: false,
              detected_category: 'FINANCIAL',
              has_tables: false,
              has_qualification_criteria: true,
            },
          ],
          extracted_clauses: [
            {
              criterion_id: 'FIN_TURN_3',
              criterion_type: 'FINANCIAL',
              source_page: 3,
              verbatim_quote: 'Minimum Rs. 30 Crore required over last 3 years',
              summary: 'Turnover Rs. 30 Cr',
              requirement_status: 'MANDATORY',
              extracted_numeric_value: 30,
              extracted_unit: 'Cr',
              confidence: 0.94,
            },
          ],
        },
      }),
    });

    // Page 2 deferred as DEFERRED_FAILED, yet independent Page 3 Text batch STILL completed!
    assert.strictEqual(res.coverage.isComplete, false);
    assert.strictEqual(res.coverage.verdictStatus, 'INCOMPLETE_EXTRACTION');
    assert.strictEqual(res.coverage.deferredFailedBatches?.length, 1);
    assert.strictEqual(res.coverage.pagesFailed, 1);
    assert.ok(res.consolidated.clauses.some(c => c.source_page === 3 && c.extracted_numeric_value === 30));
  });

  // ── Test 12: Text-only timeout bisects & preserves completed work ───────────
  await runTest('12. Text-only timeout bisects multi-page batch and resumes remaining pages durably', async () => {
    const pdfBuf = await createSyntheticPdf(2);
    const store = new InMemoryCheckpointStore();
    const extractor = async () => [
      {
        pageNumber: 1,
        text: 'Clause 3.1 Annual Financial Turnover Eligibility Requirement: Average annual financial turnover must be at least INR 15.00 Crore over last three FYs.',
      },
      {
        pageNumber: 2,
        text: 'Clause 3.2 Net Worth Qualification Requirement: Positive net worth certificate certified by a practicing Chartered Accountant with valid UDIN for the last financial year.',
      },
    ];

    const run1 = await runHybridDocumentExtraction(pdfBuf, {
      jobId: 'test_text_timeout_12',
      checkpointStore: store,
      customPerPageExtractor: extractor,
      customTextBatchExecutor: async input => {
        if (input.pageNumbers.length > 1) {
          return { timedOut: true, errorMessage: 'TimeoutError: operation aborted after 42000ms' };
        }
        return { rawJson: { pages_processed: [], extracted_clauses: [] } };
      },
    });

    assert.strictEqual(run1.stepResults[0].outcome, 'BISECTED');
    assert.strictEqual(run1.coverage.isComplete, false);
    assert.strictEqual(run1.checkpointState.batches.length, 2);

    // Next invocation completes the 2 bisected single-page batches without timeout
    const run2 = await runHybridDocumentExtraction(pdfBuf, {
      jobId: 'test_text_timeout_12',
      checkpointStore: store,
      customPerPageExtractor: extractor,
      customTextBatchExecutor: async input => ({
        modelUsed: MODEL,
        rawJson: {
          needs_vision_escalation: false,
          pages_processed: [
            {
              page_number: input.pageNumbers[0],
              is_scanned_or_degraded: false,
              detected_category: 'FINANCIAL',
              has_tables: false,
              has_qualification_criteria: true,
            },
          ],
          extracted_clauses: [
            {
              criterion_id: `FIN_${input.pageNumbers[0]}`,
              criterion_type: 'FINANCIAL',
              source_page: input.pageNumbers[0],
              verbatim_quote: `Financial criterion on Page ${input.pageNumbers[0]}`,
              summary: `Criterion p.${input.pageNumbers[0]}`,
              requirement_status: 'MANDATORY',
              confidence: 0.92,
            },
          ],
        },
      }),
    });

    assert.strictEqual(run2.regeneratedIntelligenceLedger, true); // Only loaded text ledger for pending text batches
    assert.strictEqual(run2.coverage.isComplete, true);
    assert.strictEqual(run2.consolidated.clauses.length, 2);
  });

  // ── Test 13: Vision timeout bisects / pauses cleanly and resumes ───────────
  await runTest('13. Vision timeout bisects / records RETRY_PENDING cleanly and resumes without duplicate work', async () => {
    const pdfBuf = await createSyntheticPdf(2);
    const store = new InMemoryCheckpointStore();
    const extractor = async () => [
      { pageNumber: 1, text: '' },
      { pageNumber: 2, text: '' },
    ];

    const run1 = await runHybridDocumentExtraction(pdfBuf, {
      jobId: 'test_vision_timeout_13',
      checkpointStore: store,
      customPerPageExtractor: extractor,
      customVisionBatchRunner: async (_buf, range) => {
        return makeVisionStatus(range, range.pageNumbers || [1, 2], 'RATE_LIMITED', {
          errorMessage: 'TimeoutError: The operation timed out',
          pauseStatus: 'PAUSED_RETRY',
          quotaKind: 'TRANSIENT_RATE_LIMIT',
        });
      },
    });

    assert.strictEqual(run1.stepResults[0].outcome, 'BISECTED');
    assert.strictEqual(run1.coverage.isComplete, false);
    assert.strictEqual(run1.checkpointState.batches.length, 2);

    const run2 = await runHybridDocumentExtraction(pdfBuf, {
      jobId: 'test_vision_timeout_13',
      checkpointStore: store,
      customPerPageExtractor: extractor,
      customVisionBatchRunner: async (_buf, range) => {
        const pg = (range.pageNumbers || [range.startPage])[0];
        if (pg === 2) {
          return makeVisionStatus(range, [2], 'RATE_LIMITED', {
            errorMessage: 'Transient 503 overload',
            pauseStatus: 'PAUSED_RETRY',
            quotaKind: 'MODEL_OVERLOADED',
          });
        }
        return makeVisionSuccess(range, [pg], {
          scannedPages: [pg],
          clauses: [
            {
              criterion_type: 'FINANCIAL',
              source_page: pg,
              verbatim_quote: `Recovered scanned page ${pg} financial requirement`,
              summary: `Recovered p.${pg}`,
              materiality: 'MANDATORY',
              confidence: 0.9,
            },
          ],
        });
      },
    });

    // Page 1 completed & saved while Page 2 paused cleanly as RETRY_PENDING
    assert.strictEqual(run2.checkpointState.batches.find(b => b.startPage === 1)?.status, 'COMPLETED');
    assert.strictEqual(run2.checkpointState.batches.find(b => b.startPage === 2)?.status, 'RETRY_PENDING');
    assert.strictEqual(run2.checkpointState.pageDispositions[2], 'PROCESSING_RETRY');
    assert.strictEqual(run2.coverage.pagesRetryPending, 1);

    // Run 3 completes ONLY Page 2; Page 1 must NOT execute again!
    const executedPagesRun3: number[] = [];
    const run3 = await runHybridDocumentExtraction(pdfBuf, {
      jobId: 'test_vision_timeout_13',
      checkpointStore: store,
      customPerPageExtractor: extractor,
      customVisionBatchRunner: async (_buf, range) => {
        const pgs = range.pageNumbers || [range.startPage];
        executedPagesRun3.push(...pgs);
        return makeVisionSuccess(range, pgs, {
          scannedPages: pgs,
          clauses: [
            {
              criterion_type: 'TECHNICAL',
              source_page: pgs[0],
              verbatim_quote: `Recovered scanned page ${pgs[0]} technical requirement`,
              summary: `Recovered p.${pgs[0]}`,
              materiality: 'MANDATORY',
              confidence: 0.9,
            },
          ],
        });
      },
    });

    assert.deepStrictEqual(executedPagesRun3, [2]);
    assert.strictEqual(run3.regeneratedIntelligenceLedger, false);
    assert.strictEqual(run3.coverage.isComplete, true);
  });

  // ── Test 14: 429 & quota cooldown ──────────────────────────────────────────
  await runTest('14. 429 RPM/TPM rate limit & RPD quota exhaustion pause cleanly with Retry-After preservation', async () => {
    const input: TextOnlyBatchInput = {
      batchIndex: 0,
      pageNumbers: [1],
      startPage: 1,
      endPage: 1,
      overlapPages: [],
      linkedCorrigendaPages: [],
      pages: [
        {
          pageNumber: 1,
          bodyText: 'Annual turnover Rs. 10 Crore mandatory eligibility clause.',
          heading: 'Turnover',
          sectionTitles: [],
          contextReasons: [],
          crossReferences: [],
          referencedPageNumbers: [],
          tableReferences: [],
          linkedCorrigendaPages: [],
          relatedContextSummaries: [],
        },
      ],
    };

    let callCount = 0;
    const res = await extractBatchWithGeminiTextOnly(input, {
      maxRetries: 2,
      customTextBatchExecutor: async () => {
        callCount++;
        return {
          httpStatus: 429,
          errorMessage: 'Quota exceeded for quota metric generate_content_free_tier_requests per day. Please retry in 2h15m0s.',
          retryAfterMs: 8_100_000,
        };
      },
    });

    // Must stop immediately on daily RPD exhaustion without looping retries or switching models
    assert.strictEqual(callCount, 1);
    assert.strictEqual(res.status, 'RATE_LIMITED');
    assert.strictEqual(res.modelUsed, MODEL);
    assert.strictEqual(res.quotaKind, 'HARD_QUOTA_EXHAUSTED');
    assert.strictEqual(res.recommendedPauseStatus, 'PAUSED_QUOTA');
    assert.strictEqual(res.recommendedRetryAfterMs, 8_100_000);
  });

  // ── Test 15: Duplicate overlapping pages ───────────────────────────────────
  await runTest('15. Duplicate overlapping pages deduplicate cleanly without double-counting', async () => {
    const pdfBuf = await createSyntheticPdf(2);
    const store = new InMemoryCheckpointStore();
    const state: ExtractionCheckpointState = {
      jobId: 'test_overlap_15',
      documentSha256: 'sha_overlap_15',
      filename: 'overlap.pdf',
      totalPages: 2,
      pageDispositions: { 1: 'PENDING', 2: 'PENDING' },
      batches: [
        {
          batchIndex: 0,
          pageNumbers: [1, 2],
          startPage: 1,
          endPage: 2,
          overlapPages: [],
          priority: 'STANDARD',
          status: 'PENDING',
          attemptCount: 0,
          batchMode: 'TEXT_ONLY_SEMANTIC',
          clausesCount: 0,
          tablesCount: 0,
        },
        {
          batchIndex: 1,
          pageNumbers: [2],
          startPage: 2,
          endPage: 2,
          overlapPages: [2],
          priority: 'STANDARD',
          status: 'PENDING',
          attemptCount: 0,
          batchMode: 'TEXT_ONLY_SEMANTIC',
          clausesCount: 0,
          tablesCount: 0,
        },
      ],
      extractedClauses: [
        {
          _batchIndex: 99,
          criterion_id: 'FIN_OV_1',
          criterion_type: 'FINANCIAL',
          clause_number: '3.1',
          source_page: 2,
          verbatim_quote: 'Positive net worth required for the last 3 consecutive years',
          summary: 'Positive net worth',
          materiality: 'MANDATORY',
          confidence: 0.9,
        },
      ],
      extractedTables: [],
      extractedAnchors: [],
      ocrFallbackPages: [],
      totalPromptTokens: 0,
      totalOutputTokens: 0,
      totalThinkingTokens: 0,
      createdAt: new Date().toISOString(),
      updatedAt: new Date().toISOString(),
    };
    await store.save(state);

    let batch1Executed = false;
    const res = await runHybridDocumentExtraction(pdfBuf, {
      jobId: 'test_overlap_15',
      checkpointStore: store,
      customPerPageExtractor: async () => [
        { pageNumber: 1, text: 'Turnover Rs 20 Cr for water infrastructure.' },
        { pageNumber: 2, text: 'Positive net worth required for the last 3 consecutive years.' },
      ],
      customTextBatchExecutor: async input => {
        if (input.batchIndex === 1) batch1Executed = true;
        return {
          modelUsed: MODEL,
          rawJson: {
            needs_vision_escalation: false,
            pages_processed: input.pageNumbers.map(p => ({
              page_number: p,
              is_scanned_or_degraded: false,
              detected_category: 'FINANCIAL',
              has_tables: false,
              has_qualification_criteria: true,
            })),
            extracted_clauses: [
              {
                criterion_id: 'FIN_OV_1_DUP',
                criterion_type: 'FINANCIAL',
                clause_number: '3.1',
                source_page: 2,
                verbatim_quote: 'Positive net worth required for the last 3 consecutive years',
                summary: 'Positive net worth',
                requirement_status: 'MANDATORY',
                confidence: 0.92,
              },
            ],
          },
        };
      },
    });

    // Batch 1 is 100% covered after Batch 0 completes, so it must be reused via CHECKPOINT_REUSED
    assert.strictEqual(batch1Executed, false);
    assert.strictEqual(res.checkpointState.batches.find(b => b.batchIndex === 1)?.extractionMethod, 'CHECKPOINT_REUSED');
    // Duplicate clause on Page 2 must be consolidated to 1 unique clause
    assert.strictEqual(res.consolidated.clauses.length, 1);
    assert.strictEqual(res.coverage.terminalPagesCount, 2);
  });

  // ── Test 16: Missing / malformed structured output escalates to Vision ─────
  await runTest('16. Missing or malformed text-only structured output escalates safely to VISION_MULTIMODAL', async () => {
    const pdfBuf = await createSyntheticPdf(1);
    let visionFallbackHit = false;

    const res = await runHybridDocumentExtraction(pdfBuf, {
      jobId: 'test_malformed_16',
      customPerPageExtractor: async () => [
        { pageNumber: 1, text: 'Financial Eligibility: Average annual turnover INR 18 Crore required in water supply.' },
      ],
      customTextBatchExecutor: async () => ({
        modelUsed: MODEL,
        rawText: '{ "unexpected_field": "missing arrays" }',
      }),
      customVisionBatchRunner: async (_buf, range) => {
        visionFallbackHit = true;
        return makeVisionSuccess(range, [1], {
          clauses: [
            {
              criterion_type: 'FINANCIAL',
              source_page: 1,
              verbatim_quote: 'Average annual turnover INR 18 Crore required in water supply',
              summary: 'Turnover INR 18 Cr recovered via Vision escalation',
              materiality: 'MANDATORY',
              extracted_numeric_value: 18,
              extracted_unit: 'Cr',
              confidence: 0.93,
            },
          ],
        });
      },
    });

    assert.strictEqual(visionFallbackHit, true);
    assert.strictEqual(res.coverage.isComplete, true);
    assert.deepStrictEqual(res.metrics.escalatedPages, [1]);
    assert.strictEqual(res.checkpointState.batches[0].escalatedFromText, true);
    assert.strictEqual(res.checkpointState.batches[0].extractionMethod, 'HYBRID_TEXT_ESCALATED_TO_VISION');
    assert.strictEqual(res.consolidated.clauses[0].extracted_numeric_value, 18);
  });

  // ── Test 17: Backward compatibility with legacy batches[] checkpoint ───────
  await runTest('17. Legacy Vision-only batches[] checkpoint loads without migration or regenerating ledger', async () => {
    const pdfBuf = await createSyntheticPdf(4);
    const store = new InMemoryCheckpointStore();
    const legacyState = createInitialCheckpointState({
      jobId: 'legacy_job_compat_test',
      documentSha256: 'sha_legacy_compat',
      filename: 'legacy.pdf',
      totalPages: 4,
      batches: [
        {
          batchIndex: 0,
          pageNumbers: [1, 2],
          startPage: 1,
          endPage: 2,
          overlapPages: [],
          priority: 'STANDARD',
          reason: 'Legacy batch 0',
        },
        {
          batchIndex: 1,
          pageNumbers: [3, 4],
          startPage: 3,
          endPage: 4,
          overlapPages: [],
          priority: 'STANDARD',
          reason: 'Legacy batch 1',
        },
      ],
    });
    // Mark Batch 0 completed in legacy format (no batchMode field anywhere)
    legacyState.batches[0].status = 'COMPLETED';
    legacyState.pageDispositions[1] = 'RELEVANT';
    legacyState.pageDispositions[2] = 'REVIEWED_NO_CRITERIA';
    legacyState.extractedClauses.push({
      _batchIndex: 0,
      criterion_type: 'FINANCIAL',
      source_page: 1,
      verbatim_quote: 'Legacy extracted turnover clause Rs. 12 Cr',
      summary: 'Legacy clause p.1',
      materiality: 'MANDATORY',
      extracted_numeric_value: 12,
      extracted_unit: 'Cr',
      confidence: 0.9,
    });
    await store.save(legacyState);

    let reprocessedBatch0 = false;
    let ranBatch1Vision = false;
    let analyserCalls = 0;

    const res = await runHybridDocumentExtraction(pdfBuf, {
      jobId: 'legacy_job_compat_test',
      checkpointStore: store,
      customPerPageExtractor: async () => {
        analyserCalls++;
        return [];
      },
      customVisionBatchRunner: async (_buf, range) => {
        if (range.batchIndex === 0) reprocessedBatch0 = true;
        if (range.batchIndex === 1) ranBatch1Vision = true;
        return makeVisionSuccess(range, range.pageNumbers || [3, 4], {
          clauses: [
            {
              criterion_type: 'TECHNICAL',
              source_page: 3,
              verbatim_quote: 'Legacy Batch 1 Vision clause completed',
              summary: 'Technical clause p.3',
              materiality: 'MANDATORY',
              confidence: 0.91,
            },
          ],
        });
      },
    });

    assert.strictEqual(analyserCalls, 0);
    assert.strictEqual(res.regeneratedIntelligenceLedger, false);
    assert.strictEqual(reprocessedBatch0, false);
    assert.strictEqual(ranBatch1Vision, true);
    assert.strictEqual(res.coverage.isComplete, true);
    assert.strictEqual(res.consolidated.clauses.length, 2);
  });

  // ── Test 18: Intelligent batch plan execution + D4.4.47 step API ───────────
  await runTest('18. Versioned intelligent batch plan runs via D4.4.47 single-step interface & preserves low-relevance accounting', async () => {
    const pdfBuf = await createSyntheticPdf(3);
    const store = new InMemoryCheckpointStore();
    const analysis = await analysePdfIntelligence(pdfBuf, {
      customPerPageExtractor: async () => [
        { pageNumber: 1, text: 'Turnover Eligibility: Minimum Average Annual Financial Turnover of Rs. 25.00 Crore over the preceding three audited financial years.' },
        { pageNumber: 2, text: 'Administrative index and regional logistics background notes describing local terrain elevation contours, nearest railway stations, road connectivity distances, seasonal rainfall averages, soil strata observations, and municipal office visiting hours across site locations exceeding two hundred fifty characters cleanly.' },
        { pageNumber: 3, text: '' }, // Scanned -> Vision
      ],
    });

    assert.strictEqual(analysis.accounting.reconciliation.mutuallyExclusivePrimaryBuckets.sum, 3);
    assert.strictEqual(analysis.accounting.pagesLowRelevanceLocallyAccounted, 1);

    let checkpoint = createHybridCheckpointStateFromIntelligencePlan({
      jobId: 'test_plan_18',
      filename: 'hybrid_plan.pdf',
      analysis,
    });
    await store.save(checkpoint);

    // Before executing queued batches, coverage MUST remain INCOMPLETE_EXTRACTION
    assert.strictEqual(evaluateCheckpointCoverage(checkpoint).isComplete, false);
    assert.strictEqual(checkpoint.locallyAccountedLowRelevancePages?.length, 1);

    const intelMap = new Map(analysis.ledger.map(r => [r.pageNumber, r]));
    for (const batch of [...checkpoint.batches]) {
      const step = await executeSingleHybridBatchStep({
        pdfBuffer: pdfBuf,
        checkpointState: checkpoint,
        batchIndex: batch.batchIndex,
        intelligenceByPage: intelMap,
        checkpointStore: store,
        options: {
          customTextBatchExecutor: async input => ({
            modelUsed: MODEL,
            rawJson: {
              needs_vision_escalation: false,
              pages_processed: input.pageNumbers.map(p => ({
                page_number: p,
                is_scanned_or_degraded: false,
                detected_category: 'FINANCIAL',
                has_tables: false,
                has_qualification_criteria: true,
              })),
              extracted_clauses: [
                {
                  criterion_id: 'FIN_STEP_1',
                  criterion_type: 'FINANCIAL',
                  source_page: input.pageNumbers[0],
                  verbatim_quote: 'Minimum Average Annual Financial Turnover of Rs. 25 Crore',
                  summary: 'Turnover Rs. 25 Cr',
                  requirement_status: 'MANDATORY',
                  extracted_numeric_value: 25,
                  extracted_unit: 'Cr',
                  confidence: 0.95,
                },
              ],
            },
          }),
          customVisionBatchRunner: async (_buf, range) =>
            makeVisionSuccess(range, range.pageNumbers || [3], {
              scannedPages: [3],
              clauses: [
                {
                  criterion_type: 'OTHERS',
                  source_page: 3,
                  verbatim_quote: 'Scanned Page 3 declaration verified cleanly by Vision',
                  summary: 'Scanned Page 3 declaration',
                  materiality: 'MANDATORY',
                  confidence: 0.9,
                },
              ],
            }),
        },
      });
      checkpoint = step.updatedState;
    }

    const finalCov = evaluateCheckpointCoverage(checkpoint);
    assert.strictEqual(finalCov.isComplete, true);
    assert.strictEqual(finalCov.verdictStatus, 'READY_FOR_EVALUATION');
    assert.strictEqual(finalCov.terminalPagesCount, 3);
  });

  // ── Test 19: Real Final06.pdf Page Accounting Reconciliation ───────────────
  let realAnalysis: PdfIntelligenceAnalysisResult | null = null;
  if (fs.existsSync(REAL_PDF_PATH)) {
    await runTest('19. Real Final06.pdf (684 pages) mutually exclusive page accounting reconciles 684 / 657 / 27 / 94 / 1 cleanly', async () => {
      const pdfBytes = fs.readFileSync(REAL_PDF_PATH);
      realAnalysis = await analysePdfIntelligence(pdfBytes);
      const rec = realAnalysis.accounting.reconciliation;

      assert.strictEqual(realAnalysis.totalPages, 684);
      assert.strictEqual(rec.mutuallyExclusivePrimaryBuckets.sum, 684);
      assert.strictEqual(rec.processingAssignments.queuedForGeminiTotalCount, 657);
      assert.strictEqual(rec.processingAssignments.queuedForVisionCount, 260);
      assert.strictEqual(rec.processingAssignments.queuedForTextCount, 397);
      assert.strictEqual(rec.mutuallyExclusivePrimaryBuckets.lowRelevanceLocal, 27);
      assert.strictEqual(rec.mutuallyExclusivePrimaryBuckets.visualReviewRequired, 94);
      assert.strictEqual(rec.mutuallyExclusivePrimaryBuckets.unreadable, 1);
      assert.strictEqual(rec.processingAssignments.successfullyExtractedAndValidatedCount, 0);

      // Verify exact overlaps: 94 visual-review + 1 unreadable are ALL inside the 260 Vision queue!
      assert.strictEqual(rec.overlaps.visualReviewPagesInVisionQueue.length, 94);
      assert.strictEqual(rec.overlaps.unreadablePagesInVisionQueue.length, 1);
      assert.strictEqual(
        rec.overlaps.relevantVisualPagesInVisionQueue.length +
          rec.overlaps.contextPagesInVisionQueue.length +
          rec.overlaps.visualReviewPagesInVisionQueue.length +
          rec.overlaps.unreadablePagesInVisionQueue.length,
        260
      );
      assert.strictEqual(
        rec.overlaps.relevantTextPagesInTextQueue.length +
          rec.overlaps.contextPagesInTextQueue.length,
        397
      );

      console.log(`      Reconciliation Equation: ${rec.overlaps.equationSummary}`);
      console.log(`      Unreadable Page IDs: [${rec.overlaps.unreadablePages.join(', ')}]`);
      console.log(
        `      Low Relevance Locally Accounted (${rec.overlaps.locallyAccountedLowRelevancePages.length} pages): [${rec.overlaps.locallyAccountedLowRelevancePages.join(', ')}]`
      );
    });
  } else {
    console.log(`  [SKIP] Final06.pdf not present at ${REAL_PDF_PATH}`);
  }

  // ── Offline Benchmark: Independent Text-Only vs. Vision-Only Comparison ────
  console.log('\n=== Offline Benchmark: Hybrid (Text + Vision) vs. Full-Document Vision Baseline ===');
  if (realAnalysis) {
    const analysis = realAnalysis as PdfIntelligenceAnalysisResult;
    const visionBatchesCount = analysis.extractionPlan.batches.filter(b => b.mode === 'VISION_MULTIMODAL').length;
    const textBatchesCount = analysis.extractionPlan.batches.filter(b => b.mode === 'TEXT_ONLY_SEMANTIC').length;
    const textPagesCount = analysis.accounting.pagesQueuedForGeminiText;
    const visionPagesCount = analysis.accounting.pagesQueuedForGeminiVision;
    const textBodyChars = analysis.extractionPlan.batches
      .filter(b => b.mode === 'TEXT_ONLY_SEMANTIC')
      .reduce((acc, b) => acc + b.totalTextChars, 0);

    // Run full 192-batch Final06.pdf Hybrid plan offline (real ledger texts for all 92 Text batches, simulated latency/output tokens)
    const hybridBenchStore = new InMemoryCheckpointStore();
    const hybridBenchRes = await runHybridDocumentExtraction(Buffer.alloc(0), {
      jobId: 'bench_final06_hybrid',
      checkpointStore: hybridBenchStore,
      precomputedAnalysis: analysis,
      interBatchDelayMs: 0,
      customTextBatchExecutor: async (input, payload) => {
        const promptTok = Math.ceil(payload.contents[0].parts[0].text.length / 4);
        const simLatencyMs = 1200 + input.pageNumbers.length * 140;
        return {
          modelUsed: MODEL,
          promptTokens: promptTok,
          outputTokens: 380 + input.pageNumbers.length * 60,
          latencyMs: simLatencyMs,
          rawJson: {
            needs_vision_escalation: false,
            pages_processed: input.pageNumbers.map(p => ({
              page_number: p,
              is_scanned_or_degraded: false,
              detected_category: 'FINANCIAL',
              has_tables: false,
              has_qualification_criteria: true,
            })),
            extracted_clauses: [
              {
                criterion_id: `FIN_BENCH_${input.batchIndex}`,
                criterion_type: 'FINANCIAL',
                source_page: input.pageNumbers[0],
                verbatim_quote: `Benchmarked text-only extraction for Batch ${input.batchIndex}`,
                summary: `Batch ${input.batchIndex} summary`,
                requirement_status: 'MANDATORY',
                confidence: 0.94,
              },
            ],
          },
        };
      },
      customVisionBatchRunner: async (_buf, range) => {
        const pgs = range.pageNumbers || [range.startPage];
        const simLatencyMs = 6800 + pgs.length * 1400;
        return makeVisionSuccess(range, pgs, {
          promptTokens: pgs.length * 520 + 900,
          outputTokens: pgs.length * 260 + 220,
          latencyMs: simLatencyMs,
          clauses: [
            {
              criterion_type: 'TECHNICAL',
              source_page: pgs[0],
              verbatim_quote: `Benchmarked Vision extraction for Batch ${range.batchIndex}`,
              summary: `Vision Batch ${range.batchIndex}`,
              materiality: 'MANDATORY',
              confidence: 0.9,
            },
          ],
        });
      },
    });

    // Independent Full-Document 228-Batch Vision-Only Baseline (D4.4.40 deterministic 4-page / 1-overlap)
    const visionOnlyStore = new InMemoryCheckpointStore();
    const legacyFixedVisionBatches = 228;
    const visionOnlyCheckpoint = createInitialCheckpointState({
      jobId: 'bench_final06_vision_only',
      documentSha256: 'bench_sha_vision_only',
      filename: 'Final06_vision_baseline.pdf',
      totalPages: analysis.totalPages,
      batches: Array.from({ length: legacyFixedVisionBatches }, (_, idx) => {
        const start = idx * 3 + 1;
        const end = Math.min(start + 3, analysis.totalPages);
        const pageNumbers: number[] = [];
        for (let p = start; p <= end; p++) pageNumbers.push(p);
        return {
          batchIndex: idx,
          pageNumbers,
          startPage: start,
          endPage: end,
          overlapPages: idx > 0 ? [start] : [],
          priority: 'STANDARD' as const,
          reason: 'Fixed 4-page Vision baseline',
        };
      }),
    });
    await visionOnlyStore.save(visionOnlyCheckpoint);

    const visionOnlyRes = await runHybridDocumentExtraction(Buffer.alloc(0), {
      jobId: 'bench_final06_vision_only',
      checkpointStore: visionOnlyStore,
      interBatchDelayMs: 0,
      customVisionBatchRunner: async (_buf, range) => {
        const pgs = range.pageNumbers || [range.startPage];
        return makeVisionSuccess(range, pgs, {
          promptTokens: pgs.length * 520 + 900,
          outputTokens: 1100,
          latencyMs: 9200, // Simulated average observed in live D4.4.38/43 Vision slices (~9.2s)
          clauses: [
            {
              criterion_type: 'FINANCIAL',
              source_page: pgs[0],
              verbatim_quote: `Baseline Vision extraction Batch ${range.batchIndex}`,
              summary: `Baseline ${range.batchIndex}`,
              materiality: 'MANDATORY',
              confidence: 0.88,
            },
          ],
        });
      },
    });

    const tm = hybridBenchRes.metrics.textPath;
    const vm = hybridBenchRes.metrics.visionPath;
    const baselineVm = visionOnlyRes.metrics.visionPath;

    const estSavedTokens = baselineVm.totalTokens - hybridBenchRes.metrics.combinedTokens;
    const estSavedTimeMs = baselineVm.totalLatencyMs - hybridBenchRes.metrics.combinedLatencyMs;
    const estSavedMarketCost = baselineVm.estimatedMarketValueUsd - (tm.estimatedMarketValueUsd + vm.estimatedMarketValueUsd);

    console.log(`  [MEASURED — Local Structure & Exact Prompt Token Counts on Final06.pdf (684 pages)]`);
    console.log(`    Total Pages: ${analysis.totalPages} | Local Analysis Time: ${analysis.timingsMs.totalMs} ms`);
    console.log(`    Text Path Payload (all 397 real pages): ${textBodyChars.toLocaleString()} raw chars | ${tm.promptTokens.toLocaleString()} exact built prompt tokens across ${tm.callsCount} calls`);
    console.log(`    Hybrid Plan Batches: ${analysis.extractionPlan.batches.length} (${visionBatchesCount} Vision for ${visionPagesCount} pp. + ${textBatchesCount} Text for ${textPagesCount} pp., ${analysis.accounting.pagesLowRelevanceLocallyAccounted} local)`);
    console.log(`  [BENCHMARK METRICS — Simulated API Output & Latencies (Zero Live Gemini Calls)]`);
    console.log(`    Independent Text Path (Hybrid):   calls=${tm.callsCount}, inputTokens=${tm.promptTokens.toLocaleString()} [measured], outputTokens=${tm.outputTokens.toLocaleString()} [sim], avgLatency=${tm.avgLatencyMs}ms [sim], maxLatency=${tm.maxLatencyMs}ms [sim], retries=${tm.retryCount}, pagesExtracted=${tm.pagesSucceededCount}, pagesEscalated=${tm.pagesEscalatedCount}`);
    console.log(`    Independent Vision Path (Hybrid): calls=${vm.callsCount}, inputTokens=${vm.promptTokens.toLocaleString()} [est], outputTokens=${vm.outputTokens.toLocaleString()} [sim], avgLatency=${vm.avgLatencyMs}ms [sim], maxLatency=${vm.maxLatencyMs}ms [sim], retries=${vm.retryCount}, pagesExtracted=${vm.pagesSucceededCount}, pagesEscalated=${hybridBenchRes.metrics.escalatedPages.length}`);
    console.log(`    Vision-Only 228-Batch Baseline:   calls=${baselineVm.callsCount}, inputTokens=${baselineVm.promptTokens.toLocaleString()} [est], outputTokens=${baselineVm.outputTokens.toLocaleString()} [sim], avgLatency=${baselineVm.avgLatencyMs}ms [sim], maxLatency=${baselineVm.maxLatencyMs}ms [sim], retries=${baselineVm.retryCount}, pagesExtracted=${baselineVm.pagesSucceededCount}`);
    console.log(`  [ESTIMATED SAVINGS — Hybrid vs. 228-Batch Vision-Only Baseline]`);
    console.log(`    API Call Reduction:   ${baselineVm.callsCount} -> ${hybridBenchRes.metrics.combinedCallsCount} calls (-${baselineVm.callsCount - hybridBenchRes.metrics.combinedCallsCount}, -${(((baselineVm.callsCount - hybridBenchRes.metrics.combinedCallsCount) / baselineVm.callsCount) * 100).toFixed(1)}%)`);
    console.log(`    Token Reduction:      ${baselineVm.totalTokens.toLocaleString()} -> ${hybridBenchRes.metrics.combinedTokens.toLocaleString()} tokens (-${estSavedTokens.toLocaleString()}, -${((estSavedTokens / baselineVm.totalTokens) * 100).toFixed(1)}%)`);
    console.log(`    Latency Savings:      ${(baselineVm.totalLatencyMs / 1000).toFixed(1)}s -> ${(hybridBenchRes.metrics.combinedLatencyMs / 1000).toFixed(1)}s (-${(estSavedTimeMs / 1000).toFixed(1)}s, -${((estSavedTimeMs / baselineVm.totalLatencyMs) * 100).toFixed(1)}%)`);
    console.log(`    Commercial Valuation Equivalent (Free Tier = $0.00 payable): $${baselineVm.estimatedMarketValueUsd.toFixed(4)} -> $${(tm.estimatedMarketValueUsd + vm.estimatedMarketValueUsd).toFixed(4)} (-$${estSavedMarketCost.toFixed(4)}, -${((estSavedMarketCost / baselineVm.estimatedMarketValueUsd) * 100).toFixed(1)}%)`);
  }

  console.log(`\nSummary: ${passed} passed, ${failed} failed\n`);
  if (failed > 0) process.exit(1);
}

main().catch(err => {
  console.error(err);
  process.exit(1);
});
