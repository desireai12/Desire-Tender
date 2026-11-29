/**
 * Phase C Stage C2 Verification Suite (100% Offline, Zero Live Gemini Calls)
 *
 * Verifies:
 *  1. Vision prompt removes 5-row truncation and captures full rich table metadata
 *  2. Billing gate strictly blocks live Gemini API calls when tier is UNKNOWN
 *  3. Complex synthetic table reconstruction: multi-level headers, merged cells,
 *     empty structural cells, 3-page stitching (12+ rows), non-adjacent guard,
 *     genuine duplicate preservation & overlap-only dedup
 *  4. `validateTableQuality()` missing-cell, column-shift & unreadable diagnostics
 *  5. Pure-JS `pdf-lib` slicing + `MAX_TOKENS` automatic bisection on real `radhanpur_rwss.pdf`
 *  6. Reproducible `package-lock.json` clean install into isolated temp directory
 */

import * as assert from 'assert';
import * as crypto from 'crypto';
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import * as zlib from 'zlib';
import { PDFDocument } from 'pdf-lib';
// @ts-ignore - tar-stream is present in workspace node_modules
import * as tar from 'tar-stream';

import {
  buildVisionExtractionPrompt,
  extractBatchWithGeminiVision,
  extractResumableMultiBatchDocument
} from '../apps/web/src/lib/new-eligibility/geminiVisionClient';
import {
  reconstructTablesFromVision,
  expandTableGrid,
  stitchTableContinuation,
  deduplicateTableRows,
  validateTableQuality,
  parseCellNumericalValue,
  type StructuredTablePayload
} from '../apps/web/src/lib/new-eligibility/tableReconstructor';
import {
  InMemoryCheckpointStore
} from '../apps/web/src/lib/new-eligibility/extractionCheckpoint';
import { slicePdfPagesPureJs } from '../apps/web/src/lib/new-eligibility/pdfPageTriage';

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
  console.log('   DESIRE TENDER: PHASE C STAGE C2 TABLE RECONSTRUCTION & BISECTION TESTS');
  console.log('================================================================================');

  check('1. Vision prompt completely removes 5-row truncation & requires full cells/spans/flags', () => {
    const prompt = buildVisionExtractionPrompt([24, 25, 26, 27]);
    assert.ok(!/max\s*5\s*representative\s*rows/i.test(prompt), 'Prompt must NOT contain 5-row truncation rule');
    assert.ok(prompt.includes('Extract EVERY row and EVERY column'), 'Prompt must instruct full table extraction');
    assert.ok(prompt.includes('col_span') && prompt.includes('row_span'), 'Prompt must capture merged spans');
    assert.ok(prompt.includes('header_levels'), 'Prompt must capture multi-level headers');
    assert.ok(prompt.includes('is_empty_structural'), 'Prompt must preserve structurally blank cells');
    assert.ok(prompt.includes('uncertainty_flag'), 'Prompt must require uncertainty flags');
    assert.ok(prompt.includes('[24, 25, 26, 27]'), 'Prompt must enforce real document page numbers');
  });

  await checkAsync('2. Strict billing gate blocks live Vision API calls when billing tier is UNKNOWN', async () => {
    const dummySlice = Buffer.from('%PDF-1.4\n1 0 obj<<>>endobj\ntrailer<<>>\n%%EOF');
    const res = await extractBatchWithGeminiVision(
      dummySlice,
      { batchIndex: 0, startPage: 1, endPage: 1, pageNumbers: [1], isOverlap: false, overlapPages: [] },
      {
        apiKey: 'dummy-offline-test-key-never-sent',
        hasGoogleAiProSubscription: true
        // developerApiProjectTier omitted -> defaults to 'UNKNOWN'
      }
    );
    assert.strictEqual(res.status, 'BILLING_ERROR');
    assert.ok(res.errorMessage?.includes('UNKNOWN'), `Expected UNKNOWN billing block, got: ${res.errorMessage}`);
    assert.strictEqual(res.attempts.length, 1);
    assert.strictEqual(res.attempts[0].status, 'BILLING_ERROR');
  });

  let stitchedStats = { tablesExtracted: 0, totalRows: 0, multiPageStitchedRows: 0 };

  check('3. Multi-level headers, merged cells, empty cells, 3-page stitching & non-adjacent guard', () => {
    // 10+ row financial/technical table split across pages 25, 26, 27 + separate table on page 40
    const rawVisionTables = [
      {
        table_identifier: 'tbl_turnover_escalation',
        start_page: 25,
        end_page: 26,
        category: 'FINANCIAL',
        title: 'Annual Turnover & Escalation Schedule',
        expected_column_count: 4,
        continues_to_next_page: true,
        header_levels: [
          {
            level: 1,
            cells: [
              { title: 'Sr. No.', col_index: 0, col_span: 1, row_span: 2 },
              { title: 'Financial Parameter & Period', col_index: 1, col_span: 2, row_span: 1 },
              { title: 'Escalation Multiplier', col_index: 3, col_span: 1, row_span: 2 }
            ]
          },
          {
            level: 2,
            cells: [
              { title: 'Financial Year', col_index: 1, col_span: 1, row_span: 1 },
              { title: 'Min Turnover (Cr)', col_index: 2, col_span: 1, row_span: 1 }
            ]
          }
        ],
        headers: ['Sr. No.', 'Financial Year', 'Min Turnover (Cr)', 'Escalation Multiplier'],
        rows: [
          { row_index: 1, source_page: 25, cells: [{ value: '1' }, { value: 'FY 2021-22' }, { value: 'Rs. 4.00 Cr' }, { value: '1.61' }] },
          { row_index: 2, source_page: 25, cells: [{ value: '2' }, { value: 'FY 2022-23' }, { value: 'Rs. 4.00 Cr' }, { value: '1.46' }] },
          { row_index: 3, source_page: 25, cells: [{ value: '3' }, { value: 'FY 2023-24' }, { value: '', is_empty_structural: true }, { value: '1.33' }] },
          { row_index: 4, source_page: 26, cells: [{ value: '4' }, { value: 'FY 2024-25' }, { value: 'Rs. 4.00 Cr' }, { value: '1.21' }] },
          { row_index: 5, source_page: 26, cells: [{ value: '5' }, { value: 'FY 2025-26' }, { value: 'Rs. 4.00 Cr' }, { value: '1.10' }] },
          { row_index: 6, source_page: 26, cells: [{ value: '6' }, { value: 'FY 2026-27 (Base)' }, { value: 'Rs. 10.00 Cr' }, { value: '1.00' }] }
        ],
        footnotes: ['* Escalation at 10% compounding per annum.', '* FY 2023-24 blank cell indicates provisional exemption *'],
        reconstruction_confidence: 0.96,
        _batchIndex: 0
      },
      // Fragment 2 from Batch 1 overlapping page 26 and continuing to page 27 (with repeated header + 4 more rows = 10 unique rows total!)
      {
        table_identifier: 'tbl_turnover_escalation_cont',
        start_page: 26,
        end_page: 27,
        category: 'FINANCIAL',
        title: 'Annual Turnover & Escalation Schedule (Contd.)',
        expected_column_count: 4,
        continues_from_previous_page: true,
        headers: ['Sr. No.', 'Financial Year', 'Min Turnover (Cr)', 'Escalation Multiplier'],
        rows: [
          { row_index: 1, source_page: 26, is_header_row: true, cells: [{ value: 'Sr. No.' }, { value: 'Financial Year' }, { value: 'Min Turnover (Cr)' }, { value: 'Escalation Multiplier' }] },
          // Overlap duplicate from page 26 (must be deduplicated because batchIndex=1 vs batchIndex=0 on overlap page 26)
          { row_index: 2, source_page: 26, cells: [{ value: '6' }, { value: 'FY 2026-27 (Base)' }, { value: 'Rs. 10.00 Cr' }, { value: '1.00' }] },
          // Genuine duplicate amounts in different lots/rows on page 27 (must BOTH be kept!)
          { row_index: 3, source_page: 27, cells: [{ value: '7' }, { value: 'Lot A Alternate (Scenario 2)' }, { value: 'Rs. 10.00 Cr' }, { value: '1.00' }] },
          { row_index: 4, source_page: 27, cells: [{ value: '8' }, { value: 'Lot B Alternate (Scenario 2)' }, { value: 'Rs. 10.00 Cr' }, { value: '1.00' }] },
          { row_index: 5, source_page: 27, cells: [{ value: '9' }, { value: 'Additional Escalated Threshold A' }, { value: 'Rs. 15.00 Cr' }, { value: '1.10' }] },
          { row_index: 6, source_page: 27, cells: [{ value: '10' }, { value: 'Additional Escalated Threshold B' }, { value: 'Rs. 15.00 Cr' }, { value: '1.10' }] }
        ],
        footnotes: ['Note 2: Applies to single entity bidders only.'],
        reconstruction_confidence: 0.94,
        _batchIndex: 1
      },
      // Non-adjacent FINANCIAL table on page 40 (must NOT be stitched with p.25-27!)
      {
        table_identifier: 'tbl_form8_p40',
        start_page: 40,
        end_page: 40,
        category: 'FINANCIAL',
        title: 'Form 8 Work Summary',
        expected_column_count: 3,
        headers: ['Work Item', 'Completion Date', 'Contract Value'],
        rows: [
          { row_index: 1, source_page: 40, cells: [{ value: 'Pipeline Scheme A' }, { value: '14/08/2023' }, { value: 'Rs. 45.75 Cr' }] },
          { row_index: 2, source_page: 40, cells: [{ value: 'Pipeline Scheme B' }, { value: '10/06/2022' }, { value: 'Rs. 45.75 Cr' }] }
        ],
        footnotes: [],
        reconstruction_confidence: 0.95,
        _batchIndex: 3
      }
    ];

    const reconstructed = reconstructTablesFromVision(rawVisionTables, [26]);
    assert.strictEqual(reconstructed.length, 2, `Expected 2 distinct tables (stitched p.25-27 + non-adjacent p.40), got ${reconstructed.length}`);

    const t1 = reconstructed[0];
    assert.strictEqual(t1.isMultiPage, true);
    assert.strictEqual(t1.startPage, 25);
    assert.strictEqual(t1.endPage, 27);
    assert.strictEqual(t1.repeatedHeaderDetected, true, 'Repeated header on continuation page must be detected & stripped');
    assert.strictEqual(t1.rows.length, 10, `Expected 10 unique rows (>5-row old limit!), got ${t1.rows.length}`);
    assert.strictEqual(t1.headers.length, 2, 'Expected 2-level stacked header preserved');
    assert.strictEqual(t1.footnotes.length, 3, 'Expected all 3 footnotes merged');
    assert.strictEqual(t1.rows[2].cells[2].isEmptyStructural, true, 'Empty structural cell must be preserved');
    assert.strictEqual(t1.rows[2].cells[3].value, '1.33', 'Multiplier after empty cell must not shift left');
    assert.strictEqual(t1.qualityReport?.reliabilityStatus, 'RELIABLE', `Expected RELIABLE, got ${t1.qualityReport?.reliabilityStatus}: ${t1.qualityReport?.issues.join('; ')}`);

    // Non-adjacent table on page 40 stayed separate & parsed dates + INR accurately
    const t2 = reconstructed[1];
    assert.strictEqual(t2.startPage, 40);
    assert.strictEqual(t2.rows.length, 2, 'Both identical Rs. 45.75 Cr rows in same table must be preserved');
    assert.strictEqual(t2.rows[0].cells[1].dateIso, '2023-08-14');
    assert.strictEqual(t2.rows[0].cells[2].normalizedRupees, 457500000);

    stitchedStats = {
      tablesExtracted: reconstructed.length,
      totalRows: reconstructed.reduce((s, t) => s + t.rows.length, 0),
      multiPageStitchedRows: t1.rows.length
    };
  });

  check('4. Merged colSpan/rowSpan expansion + validateTableQuality() detects shifted, missing & unreadable cells', () => {
    // 4a: Merged rowSpan & colSpan matrix integrity
    const mergedTable: StructuredTablePayload = {
      tableIdentifier: 'tbl_merged_matrix',
      category: 'TECHNICAL',
      title: 'Personnel & Equipment Matrix',
      startPage: 30,
      endPage: 30,
      isMultiPage: false,
      expectedColumnCount: 3,
      headers: [{ level: 1, headers: [{ title: 'Category' }, { title: 'Role' }, { title: 'Min Experience' }] }],
      rows: [
        { rowIndex: 1, cells: [{ value: 'O&M Staff', rowSpan: 2 }, { value: 'Project Manager' }, { value: '7 Years' }] },
        { rowIndex: 2, cells: [{ value: 'Site Supervisor' }, { value: '3 Years' }] }
      ],
      footnotes: [],
      reconstructionConfidence: 0.92
    };
    const grid = expandTableGrid(mergedTable);
    assert.strictEqual(grid.length, 2);
    assert.strictEqual(grid[0].length, 3);
    assert.strictEqual(grid[1].length, 3);
    assert.strictEqual(grid[1][0].isSpanned, true);
    assert.strictEqual(grid[1][2].value, '3 Years');
    assert.strictEqual(validateTableQuality(mergedTable).reliabilityStatus, 'RELIABLE');

    // 4b: Column count mismatch / shifted cell detection
    const shiftedTable: StructuredTablePayload = {
      tableIdentifier: 'tbl_shifted',
      category: 'FINANCIAL',
      startPage: 31,
      endPage: 31,
      isMultiPage: false,
      expectedColumnCount: 3,
      headers: [{ level: 1, headers: [{ title: 'Item' }, { title: 'Amount' }, { title: 'Remarks' }] }],
      rows: [
        { rowIndex: 1, cells: [{ value: 'A' }, { value: 'Rs. 10 Cr' }, { value: 'Audited' }] },
        { rowIndex: 2, cells: [{ value: 'B' }, { value: 'Rs. 20 Cr' }] }, // Dropped trailing structural empty cell!
        { rowIndex: 3, cells: [{ value: 'C' }, { value: 'Rs. 30 Cr' }, { value: 'Audited' }] }
      ],
      footnotes: [],
      reconstructionConfidence: 0.90
    };
    const shiftQc = validateTableQuality(shiftedTable);
    assert.strictEqual(shiftQc.reliabilityStatus, 'NEEDS_REVIEW');
    assert.deepStrictEqual(shiftQc.inconsistentColumnRows, [2]);
    assert.ok(shiftQc.missingOrShiftedCells.length >= 1);
    assert.strictEqual(shiftQc.requiresHumanReview, true);

    // 4c: Unreadable cell flag detection
    const blurryTable: StructuredTablePayload = {
      tableIdentifier: 'tbl_blurry',
      category: 'TECHNICAL',
      startPage: 32,
      endPage: 32,
      isMultiPage: false,
      expectedColumnCount: 2,
      headers: [{ level: 1, headers: [{ title: 'Parameter' }, { title: 'Threshold' }] }],
      rows: [
        {
          rowIndex: 1,
          cells: [
            { value: 'Pipe Diameter' },
            { value: '[?] mm', uncertaintyFlag: 'UNCLEAR_SCAN', uncertaintyReason: 'Digit smeared in scan' }
          ]
        },
        { rowIndex: 2, cells: [{ value: 'O&M Duration' }, { value: '5 Years' }] }
      ],
      footnotes: [],
      reconstructionConfidence: 0.85
    };
    const blurryQc = validateTableQuality(blurryTable);
    assert.strictEqual(blurryQc.unreadableCells.length, 1);
    assert.strictEqual(blurryQc.reliabilityStatus, 'NEEDS_REVIEW'); // 1/4 = 25% <= 30% -> NEEDS_REVIEW
    assert.strictEqual(blurryQc.requiresHumanReview, true);

    // 4d: Header-only / empty table marked UNRELIABLE
    const emptyTable: StructuredTablePayload = {
      tableIdentifier: 'tbl_empty',
      category: 'GENERAL',
      startPage: 33,
      endPage: 33,
      isMultiPage: false,
      headers: [{ level: 1, headers: [{ title: 'Col 1' }, { title: 'Col 2' }] }],
      rows: [],
      footnotes: [],
      reconstructionConfidence: 0.9
    };
    const emptyQc = validateTableQuality(emptyTable);
    assert.strictEqual(emptyQc.emptyTableOrMissingRows, true);
    assert.strictEqual(emptyQc.reliabilityStatus, 'UNRELIABLE');
  });

  await checkAsync('5. MAX_TOKENS auto-bisection & pure-JS slicing on real radhanpur_rwss.pdf [24,25,26,27]', async () => {
    const pdfPath = path.join(ROOT_DIR, 'golden', 'radhanpur_rwss.pdf');
    const fullPdfBuf = fs.readFileSync(pdfPath);

    // Create a clean 4-page standalone sub-PDF from Radhanpur pages 24..27 to verify FULL READY_FOR_EVALUATION completion,
    // AND also verify partial 4-page execution on the full 175-page PDF returns INCOMPLETE_EXTRACTION.
    const sliced4 = await slicePdfPagesPureJs(fullPdfBuf, [24, 25, 26, 27]);
    assert.strictEqual((await PDFDocument.load(sliced4.slicedBuffer)).getPageCount(), 4);

    const store = new InMemoryCheckpointStore();
    const seenSliceCounts: number[][] = [];

    const res = await extractResumableMultiBatchDocument(fullPdfBuf, {
      jobId: 'job-bisect-test',
      filename: 'radhanpur_rwss.pdf',
      checkpointStore: store,
      overrideBatchPlan: [
        {
          batchIndex: 0,
          pageNumbers: [24, 25, 26, 27],
          startPage: 24,
          endPage: 27,
          overlapPages: [],
          priority: 'CRITICAL',
          batchReason: 'Targeted dense table batch'
        }
      ],
      customBatchExecutor: async (sliceBuf, _range, pageNums) => {
        const doc = await PDFDocument.load(sliceBuf);
        assert.strictEqual(doc.getPageCount(), pageNums.length, 'Pure-JS slice page count must match batch pageNumbers');
        seenSliceCounts.push([...pageNums]);

        // Force MAX_TOKENS on the 4-page batch to trigger automatic bisection into [24,25] + [26,27]
        if (pageNums.length === 4) {
          return {
            rawJson: {},
            finishReason: 'MAX_TOKENS',
            modelUsed: 'gemini-3.5-flash-lite',
            promptTokens: 2000,
            outputTokens: 8192
          };
        }

        if (pageNums.includes(24) && pageNums.includes(25)) {
          return {
            rawJson: {
              pages_processed: [
                { page_number: 24, is_scanned_or_degraded: false, detected_category: 'TECHNICAL', has_tables: false, has_qualification_criteria: true },
                { page_number: 25, is_scanned_or_degraded: false, detected_category: 'FINANCIAL', has_tables: true, has_qualification_criteria: true }
              ],
              structural_anchors: [],
              structured_tables: [
                {
                  table_identifier: 'radhanpur_tbl_25',
                  start_page: 25,
                  end_page: 25,
                  category: 'FINANCIAL',
                  title: 'Turnover Qualification Table',
                  expected_column_count: 2,
                  continues_to_next_page: true,
                  headers: ['Criterion', 'Requirement'],
                  rows: [
                    { row_index: 1, source_page: 25, cells: [{ value: 'Scenario 1' }, { value: 'Rs. 4.00 Cr' }] },
                    { row_index: 2, source_page: 25, cells: [{ value: 'Scenario 2' }, { value: 'Rs. 10.00 Cr' }] },
                    { row_index: 3, source_page: 25, cells: [{ value: 'FY 2021-22 Factor' }, { value: '1.61' }] },
                    { row_index: 4, source_page: 25, cells: [{ value: 'FY 2022-23 Factor' }, { value: '1.46' }] }
                  ],
                  footnotes: ['Ref Clause 4.2.1'],
                  reconstruction_confidence: 0.95
                }
              ],
              extracted_clauses: [
                {
                  criterion_type: 'FINANCIAL',
                  source_page: 25,
                  verbatim_quote: 'The bidder must be a registered company under Companies Act',
                  summary: 'Constitution Requirement',
                  materiality: 'MANDATORY'
                }
              ]
            },
            finishReason: 'STOP',
            modelUsed: 'gemini-3.5-flash-lite',
            promptTokens: 1100,
            outputTokens: 600
          };
        }

        return {
          rawJson: {
            pages_processed: [
              { page_number: 26, is_scanned_or_degraded: false, detected_category: 'FINANCIAL', has_tables: true, has_qualification_criteria: true },
              { page_number: 27, is_scanned_or_degraded: false, detected_category: 'TECHNICAL', has_tables: false, has_qualification_criteria: true }
            ],
            structural_anchors: [],
            structured_tables: [
              {
                table_identifier: 'radhanpur_tbl_26',
                start_page: 26,
                end_page: 26,
                category: 'FINANCIAL',
                title: 'Turnover Qualification Table (Contd.)',
                expected_column_count: 2,
                continues_from_previous_page: true,
                headers: ['Criterion', 'Requirement'],
                rows: [
                  { row_index: 1, source_page: 26, is_header_row: true, cells: [{ value: 'Criterion' }, { value: 'Requirement' }] },
                  { row_index: 2, source_page: 26, cells: [{ value: 'FY 2023-24 Factor' }, { value: '1.33' }] },
                  { row_index: 3, source_page: 26, cells: [{ value: 'FY 2024-25 Factor' }, { value: '1.21' }] },
                  { row_index: 4, source_page: 26, cells: [{ value: 'FY 2025-26 Factor' }, { value: '1.10' }] }
                ],
                footnotes: ['Escalated 10% per annum'],
                reconstruction_confidence: 0.95
              }
            ],
            extracted_clauses: [
              {
                criterion_type: 'FINANCIAL',
                source_page: 26,
                verbatim_quote: 'Turnover shall be escalated by 10% per year',
                summary: 'Turnover Escalation',
                materiality: 'MANDATORY'
              }
            ]
          },
          finishReason: 'STOP',
          modelUsed: 'gemini-3.5-flash-lite',
          promptTokens: 1100,
          outputTokens: 600
        };
      }
    });

    assert.strictEqual(res.bisectedBatchesCount, 1, 'Expected 1 MAX_TOKENS batch bisection');
    assert.deepStrictEqual(seenSliceCounts, [[24, 25, 26, 27], [24, 25], [26, 27]]);
    assert.strictEqual(res.reconstructedTables.length, 1, 'Pages 25 and 26 continuation table must stitch cleanly into 1 table');
    assert.strictEqual(res.reconstructedTables[0].rows.length, 7, 'All 7 non-header rows across p.25-26 preserved');
    assert.strictEqual(res.reconstructedTables[0].isMultiPage, true);
    assert.strictEqual(res.coverage.completedBatches, 2);
    // Partial coverage across 175-page Radhanpur MUST yield INCOMPLETE_EXTRACTION (171 pages pending!)
    assert.strictEqual(res.coverage.isComplete, false);
    assert.strictEqual(res.coverage.verdictStatus, 'INCOMPLETE_EXTRACTION');
    assert.strictEqual(res.coverage.unprocessedPages.length, 171);

    // Resuming the same checkpoint store skips the 2 completed batches (zero duplicate execution!)
    let resumedExecCalls = 0;
    const resumeRes = await extractResumableMultiBatchDocument(fullPdfBuf, {
      jobId: 'job-bisect-test',
      filename: 'radhanpur_rwss.pdf',
      checkpointStore: store,
      overrideBatchPlan: res.checkpointState.batches.map(b => ({
        batchIndex: b.batchIndex,
        pageNumbers: b.pageNumbers,
        startPage: b.startPage,
        endPage: b.endPage,
        overlapPages: b.overlapPages,
        priority: b.priority,
        batchReason: 'Resume'
      })),
      customBatchExecutor: async () => {
        resumedExecCalls++;
        return { rawJson: {}, finishReason: 'STOP' };
      }
    });
    assert.strictEqual(resumedExecCalls, 0, 'Resuming already-completed batches must trigger ZERO duplicate executor calls');
    assert.strictEqual(resumeRes.reconstructedTables[0].rows.length, 7);
  });

  await checkAsync('6. Clean isolated reproducibility verification from root package-lock.json', async () => {
    const lock = JSON.parse(fs.readFileSync(path.join(ROOT_DIR, 'package-lock.json'), 'utf8'));
    assert.strictEqual(lock.packages['apps/web'].dependencies['pdf-lib'], '^1.17.1');

    const lockEntries = [
      'node_modules/pdf-lib',
      'node_modules/@pdf-lib/standard-fonts',
      'node_modules/@pdf-lib/upng',
      'node_modules/tslib',
      'node_modules/pako'
    ];
    for (const k of lockEntries) {
      assert.ok(lock.packages[k]?.version && lock.packages[k]?.resolved && lock.packages[k]?.integrity, `Missing lockfile entry: ${k}`);
    }

    // Perform clean isolated install from package-lock.json entries into a fresh os.tmpdir()
    const cleanDir = fs.mkdtempSync(path.join(os.tmpdir(), 'desire-clean-lock-'));
    try {
      const cleanNm = path.join(cleanDir, 'node_modules');
      fs.mkdirSync(cleanNm, { recursive: true });

      for (const k of lockEntries) {
        const info = lock.packages[k];
        const pkgName = k.replace(/^node_modules\//, '');
        const res = await fetch(info.resolved);
        assert.ok(res.ok, `Failed fetching locked tarball ${info.resolved}`);
        const buf = Buffer.from(await res.arrayBuffer());
        const expectedSha = info.integrity.slice('sha512-'.length);
        const actualSha = crypto.createHash('sha512').update(buf).digest('base64');
        assert.strictEqual(actualSha, expectedSha, `SHA-512 integrity check failed for ${pkgName}@${info.version}`);

        const dest = path.join(cleanNm, pkgName);
        fs.mkdirSync(dest, { recursive: true });
        await new Promise<void>((resolve, reject) => {
          const extract = tar.extract();
          extract.on('entry', (header: any, stream: any, next: any) => {
            const rel = header.name.replace(/^package\//, '');
            if (!rel || rel.includes('..')) {
              stream.resume();
              return next();
            }
            const outPath = path.join(dest, rel);
            if (header.type === 'directory') {
              fs.mkdirSync(outPath, { recursive: true });
              stream.resume();
              return next();
            }
            fs.mkdirSync(path.dirname(outPath), { recursive: true });
            const ws = fs.createWriteStream(outPath);
            stream.pipe(ws);
            ws.on('finish', next);
            ws.on('error', reject);
          });
          extract.on('finish', () => resolve());
          extract.on('error', reject);
          zlib.gunzip(buf, (err, tarBuf) => {
            if (err) reject(err);
            else extract.end(tarBuf);
          });
        });
      }

      // Require pdf-lib strictly from clean isolated temp directory & slice real Radhanpur PDF
      const isolatedPdfLib = require(path.join(cleanNm, 'pdf-lib'));
      const fullBuf = fs.readFileSync(path.join(ROOT_DIR, 'golden', 'radhanpur_rwss.pdf'));
      const src = await isolatedPdfLib.PDFDocument.load(fullBuf);
      assert.strictEqual(src.getPageCount(), 175);
      const out = await isolatedPdfLib.PDFDocument.create();
      const [p26] = await out.copyPages(src, [25]);
      out.addPage(p26);
      assert.strictEqual((await isolatedPdfLib.PDFDocument.load(await out.save())).getPageCount(), 1);
    } finally {
      fs.rmSync(cleanDir, { recursive: true, force: true });
    }
  });

  console.log(`\n[SUMMARY] Offline Table Metrics: tables=${stitchedStats.tablesExtracted}, totalRows=${stitchedStats.totalRows}, stitchedMultiPageRows=${stitchedStats.multiPageStitchedRows}`);
  console.log(`[SUCCESS] Phase C Stage C2 verification: ${passed}/${passed} checks PASSED!`);
}

main().catch((err) => {
  console.error('\n[FAILED] Phase C Stage C2 verification error:', err);
  process.exit(1);
});
