/**
 * Phase D3M.1 — AI-First Tender Eligibility, Autonomous Evidence Verification
 * & Genuine PDF Processing Progress Verification Suite (14 Checks)
 *
 * Strictly offline: 0 live Gemini API calls, 0 Production Supabase calls, mocked fetch only.
 */

import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import Module from 'node:module';
import { PDFDocument } from 'pdf-lib';

const ROOT_DIR = fs.existsSync(path.resolve(__dirname, '../apps/web/package.json'))
  ? path.resolve(__dirname, '..')
  : fs.existsSync(path.resolve(__dirname, '../../../apps/web/package.json'))
    ? path.resolve(__dirname, '../../..')
    : process.cwd();

const webNodeModules = path.resolve(ROOT_DIR, 'apps/web/node_modules');
const origNodeModulePaths = (Module as any)._nodeModulePaths;
(Module as any)._nodeModulePaths = function (from: string) {
  const paths = origNodeModulePaths.call(this, from);
  if (!paths.includes(webNodeModules)) {
    paths.push(webNodeModules);
  }
  return paths;
};

import { ELIGIBILITY_CONFIG } from '../apps/web/src/lib/eligibility.config';
import {
  DESIRE_ENERGY_MASTER,
  evaluateCompanyForRadhanpur,
  triagePdfPages,
  runVisionEligibilityPipeline,
  formatPipelineResponseForLegacyContract,
  deriveVisionPerspectiveData,
  buildCheckEligibilityFourTabModel,
  deduplicateProposalReadinessItems,
  deriveBannerPresentationSummary,
  resolveJvSelection,
  ProcessingProgressTracker,
  assessSimilarWorkSemantics,
  reconcileAiWithAuthoritativeRules,
  verifyCriterionAutonomously,
  verifyEvaluationReportWithAi,
  evaluateGenericTender,
  buildGenericTenderSpecFromVerifiedExtraction,
  defaultCompanyKnowledgeAdapter,
  InMemoryCheckpointStore,
  createInitialCheckpointState,
  recordBatchSuccess,
  type TenderProcessingProgressSnapshot,
  type SimilarWorkKnowledgeRecord,
  type GenericEvaluatedItem,
} from '../apps/web/src/lib/new-eligibility';

let passed = 0;

async function checkAsync(name: string, fn: () => Promise<void> | void) {
  try {
    await fn();
    passed++;
    console.log(`  [PASS] ${name}`);
  } catch (err: any) {
    console.error(`  [FAIL] ${name}`);
    console.error(err?.stack || err);
    process.exitCode = 1;
  }
}

async function createPdfBuffer(pageCount: number): Promise<Buffer> {
  const doc = await PDFDocument.create();
  for (let i = 0; i < pageCount; i++) {
    doc.addPage([595, 842]);
  }
  return Buffer.from(await doc.save());
}

async function main() {
  console.log('\n=== Phase D3M.1: AI-First Verification & Live Progress Suite ===');

  // 1. Radhanpur Golden Benchmark Baseline (175/175 pages, 41 criteria, 23 tables, JV ban p.25 & p.36)
  await checkAsync('1. Radhanpur golden benchmark preserves 175 pages, 41 criteria, 23 tables & deterministic verdicts', async () => {
    const golden = JSON.parse(
      fs.readFileSync(path.resolve(ROOT_DIR, 'golden/radhanpur_41_criteria_master.json'), 'utf8')
    );
    assert.equal(golden.total_document_pages, 175);
    assert.equal(golden.total_criteria_count, 41);
    assert.equal(golden.tables.length, 23);
    assert.equal(golden.jv_policy.tender_specific_jv_allowed, false);
    assert(String(golden.jv_policy.source_evidence).includes('Page 25'));
    assert(String(golden.jv_policy.source_evidence).includes('Page 36'));

    const det = evaluateCompanyForRadhanpur(DESIRE_ENERGY_MASTER);
    assert.equal(det.corporateQualification.financialGroup.status, 'PASS');
    assert.equal(det.corporateQualification.technicalGroup.status, 'CANNOT_CHECK');
    assert.equal(det.corporateQualification.otherGroup.status, 'PASS');
    assert.equal(det.corporateQualification.status, 'CANNOT_CHECK');
    assert.equal(det.proposalReadiness.status, 'INCOMPLETE');
    assert.equal(det.overallVerdict, 'CANNOT_DETERMINE');

    const pdf175 = await createPdfBuffer(175);
    const triage = await triagePdfPages(pdf175);
    assert.equal(triage.totalPages, 175);
    assert.equal(triage.skippedPagesCount, 0);
  });

  // 2. Normal text-based PDF -> Autonomous AI verification produces all 14 structured fields + real progress events
  await checkAsync('2. Normal text-based PDF runs end-to-end with 9 progress stages & 14 AI verification fields', async () => {
    const pdfBuf = await createPdfBuffer(2);
    const p1 = 'Minimum Average Annual Turnover during last 3 financial years shall be at least Rs. 15.00 Crore.';
    const p2 = 'Bidder must hold valid Class-AA contractor registration and must have executed at least one similar rural water supply O&M work of Rs. 5.00 Crore.';

    const fakePayload = {
      pages_processed: [
        { page_number: 1, is_scanned_or_degraded: false, detected_category: 'FINANCIAL', has_tables: false, has_qualification_criteria: true },
        { page_number: 2, is_scanned_or_degraded: false, detected_category: 'TECHNICAL', has_tables: false, has_qualification_criteria: true },
      ],
      structural_anchors: [{ anchor_type: 'QUALIFICATION_CRITERIA', anchor_name: 'Eligibility', page_number: 1, confidence: 0.96 }],
      structured_tables: [],
      extracted_clauses: [
        {
          criterion_type: 'FINANCIAL',
          taxonomy_group: 'FINANCIAL',
          clause_number: 'ITB 3.1',
          source_page: 1,
          summary: 'Minimum Average Annual Turnover Rs. 15 Cr over last 3 FYs',
          verbatim_quote: p1,
          parameter_key: 'ANNUAL_TURNOVER_CR',
          extracted_numeric_value: 15,
          extracted_unit: 'Cr',
          confidence: 0.98,
          materiality: 'MANDATORY',
          required_period: 'Last 3 Financial Years',
        },
        {
          criterion_type: 'TECHNICAL',
          taxonomy_group: 'TECHNICAL',
          clause_number: 'ITB 4.1',
          source_page: 2,
          summary: 'Executed at least one similar rural water supply O&M work of Rs. 5 Cr',
          verbatim_quote: p2,
          parameter_key: 'SIMILAR_WORK_VALUE_CR',
          extracted_numeric_value: 5,
          extracted_unit: 'Cr',
          confidence: 0.96,
          materiality: 'MANDATORY',
        },
      ],
    };

    const progressEvents: TenderProcessingProgressSnapshot[] = [];
    const origFetch = globalThis.fetch;
    globalThis.fetch = (async () => ({
      ok: true,
      status: 200,
      json: async () => ({
        candidates: [{ content: { parts: [{ text: JSON.stringify(fakePayload) }] } }],
        usageMetadata: { promptTokenCount: 80, candidatesTokenCount: 150, totalTokenCount: 230 },
      }),
    })) as any;

    try {
      const res = await runVisionEligibilityPipeline(pdfBuf, {
        filename: 'text_based_tender.pdf',
        tenderTitle: 'Normal Text-Based Water Supply O&M Tender',
        geminiApiKey: 'AIzaSyFakeOfflineD3M1Key1234567890',
        developerApiProjectTier: 'FREE',
        pageTexts: [
          { pageNumber: 1, text: p1, isScannedOrImageOnly: false },
          { pageNumber: 2, text: p2, isScannedOrImageOnly: false },
        ],
        disableHistoricalHints: true,
        onProgress: (snap) => progressEvents.push(snap),
      });

      assert(progressEvents.length >= 9, 'Must emit live progress events across all 9 stages');
      const finalProg = res.processingProgress;
      assert.equal(finalProg.totalPages, 2);
      assert.equal(finalProg.pagesProcessed, 2);
      assert.equal(finalProg.pagesPending, 0);
      assert.equal(finalProg.documentReadingPercent, 100);
      assert.equal(finalProg.overallAssessmentPercent, 100);
      assert.equal(finalProg.overallStatus, 'COMPLETED');
      assert.equal(finalProg.stages.length, 9);
      assert(finalProg.stages.every((s) => s.status === 'COMPLETED'), 'All 9 stages must be COMPLETED');

      const aiVerifValues = Object.values(res.aiVerifications);
      assert(aiVerifValues.length >= 2, 'Autonomous AI verifier must evaluate all criteria');
      for (const v of aiVerifValues) {
        assert(v.criterion_id && v.category && v.original_tender_requirement && v.interpreted_requirement);
        assert(v.minimum_threshold_or_condition && v.tender_page_ref && v.company_evidence_identified);
        assert(v.company_evidence_source_and_ref && v.extracted_company_values && v.comparison_or_calculation_performed);
        assert(v.ai_verification_reasoning && v.evaluation_status && v.final_explanation);
      }

      const formatted = formatPipelineResponseForLegacyContract(res, {
        tenderId: 'd3m1-text-01',
        filename: 'text_based_tender.pdf',
      });
      assert(formatted.report.processing_progress);
      assert.equal(formatted.report.processing_progress.overallAssessmentPercent, 100);
      assert(formatted.report.clauses_breakdown[0].ai_verification_reasoning);
      assert(formatted.report.clauses_breakdown[0].comparison_or_calculation_performed);
    } finally {
      globalThis.fetch = origFetch;
    }
  });

  // 3. Scanned / image-based PDF -> flagged SCANNED_NEEDS_VISION & VISION_ONLY_NEEDS_REVIEW
  await checkAsync('3. Scanned / image-only PDF flags SCANNED_NEEDS_VISION and VISION_ONLY_NEEDS_REVIEW', async () => {
    const pdfBuf = await createPdfBuffer(1);
    const fakePayload = {
      pages_processed: [
        { page_number: 1, is_scanned_or_degraded: true, detected_category: 'FINANCIAL', has_tables: false, has_qualification_criteria: true },
      ],
      structural_anchors: [],
      structured_tables: [],
      extracted_clauses: [
        {
          criterion_type: 'FINANCIAL',
          taxonomy_group: 'FINANCIAL',
          clause_number: 'SCAN-1',
          source_page: 1,
          summary: 'Minimum Annual Turnover Rs. 12 Crore',
          verbatim_quote: 'Minimum Annual Turnover Rs. 12 Crore (scanned page)',
          parameter_key: 'ANNUAL_TURNOVER_CR',
          extracted_numeric_value: 12,
          extracted_unit: 'Cr',
          confidence: 0.86,
          materiality: 'MANDATORY',
        },
      ],
    };
    const origFetch = globalThis.fetch;
    globalThis.fetch = (async () => ({
      ok: true,
      status: 200,
      json: async () => ({
        candidates: [{ content: { parts: [{ text: JSON.stringify(fakePayload) }] } }],
        usageMetadata: { promptTokenCount: 50, candidatesTokenCount: 80, totalTokenCount: 130 },
      }),
    })) as any;

    try {
      const res = await runVisionEligibilityPipeline(pdfBuf, {
        filename: 'scanned_tender.pdf',
        tenderTitle: 'Scanned Image Tender',
        geminiApiKey: 'AIzaSyFakeOfflineD3M1Key1234567890',
        developerApiProjectTier: 'FREE',
        pageTexts: [{ pageNumber: 1, text: '', isScannedOrImageOnly: true }],
        disableHistoricalHints: true,
      });
      assert.equal(res.triage.pages[0].triageDisposition, 'SCANNED_NEEDS_VISION');
      assert.equal(res.verificationResults[0].verification.status, 'VISION_ONLY_NEEDS_REVIEW');
      assert(res.evaluationReport.auditWarnings.some((w) => w.includes('VISION_ONLY_NEEDS_REVIEW')));
    } finally {
      globalThis.fetch = origFetch;
    }
  });

  // 4. Complex multi-page table PDF -> zero row truncation, spans, empty cells & arithmetic mismatch
  await checkAsync('4. Complex multi-page 12-row table preserves full rows, spans, empty cells & mismatch diagnostics', async () => {
    const pdfBuf = await createPdfBuffer(2);
    const rows = [
      ...Array.from({ length: 11 }, (_, i) => ({
        row_index: i + 1,
        source_page: i < 6 ? 1 : 2,
        is_header_row: false,
        is_subtotal_or_total_row: false,
        cells: [
          { value: `Item ${i + 1}`, col_span: 1, row_span: 1 },
          { value: i % 2 === 0 ? `FY 202${i % 5}` : '', col_span: 1, row_span: 1, is_empty_structural: i % 2 !== 0 },
          { value: String(10 * (i + 1)), col_span: 1, row_span: 1, unit: 'Cr' },
        ],
      })),
      {
        row_index: 12,
        source_page: 2,
        is_header_row: false,
        is_subtotal_or_total_row: true,
        cells: [
          { value: 'GRAND TOTAL', col_span: 2, row_span: 1 },
          { value: '999', col_span: 1, row_span: 1, unit: 'Cr' },
        ],
      },
    ];
    const fakePayload = {
      pages_processed: [
        { page_number: 1, is_scanned_or_degraded: false, detected_category: 'FINANCIAL', has_tables: true, has_qualification_criteria: true },
        { page_number: 2, is_scanned_or_degraded: false, detected_category: 'FINANCIAL', has_tables: true, has_qualification_criteria: false },
      ],
      structural_anchors: [],
      structured_tables: [
        {
          table_identifier: 'MULTI_TBL_1',
          start_page: 1,
          end_page: 2,
          category: 'FINANCIAL',
          title: 'Multi-Page Turnover Table',
          is_multi_page: true,
          continues_from_previous_page: false,
          continues_to_next_page: false,
          header_levels: [
            {
              level: 1,
              cells: [
                { title: 'Item', col_index: 0, col_span: 1, row_span: 2 },
                { title: 'Financial Audit', col_index: 1, col_span: 2, row_span: 1 },
              ],
            },
            {
              level: 2,
              cells: [
                { title: 'Year', col_index: 1, col_span: 1, row_span: 1 },
                { title: 'Amount (Cr)', col_index: 2, col_span: 1, row_span: 1 },
              ],
            },
          ],
          headers: ['Item', 'Year', 'Amount (Cr)'],
          rows,
          footnotes: ['All values audited.'],
          reconstruction_confidence: 0.95,
        },
      ],
      extracted_clauses: [
        {
          criterion_type: 'FINANCIAL',
          taxonomy_group: 'FINANCIAL',
          clause_number: '3.1',
          source_page: 1,
          summary: 'Minimum turnover Rs. 10 Cr',
          verbatim_quote: 'Minimum turnover Rs. 10 Cr',
          parameter_key: 'ANNUAL_TURNOVER_CR',
          extracted_numeric_value: 10,
          extracted_unit: 'Cr',
          confidence: 0.95,
          materiality: 'MANDATORY',
        },
      ],
    };

    const origFetch = globalThis.fetch;
    globalThis.fetch = (async () => ({
      ok: true,
      status: 200,
      json: async () => ({
        candidates: [{ content: { parts: [{ text: JSON.stringify(fakePayload) }] } }],
        usageMetadata: { promptTokenCount: 100, candidatesTokenCount: 200, totalTokenCount: 300 },
      }),
    })) as any;

    try {
      const res = await runVisionEligibilityPipeline(pdfBuf, {
        filename: 'multipage_table.pdf',
        tenderTitle: 'Multi-Page Table Tender',
        geminiApiKey: 'AIzaSyFakeOfflineD3M1Key1234567890',
        developerApiProjectTier: 'FREE',
        pageTexts: [
          { pageNumber: 1, text: 'Minimum turnover Rs. 10 Cr' },
          { pageNumber: 2, text: 'GRAND TOTAL 999 Cr' },
        ],
        disableHistoricalHints: true,
      });
      assert.equal(res.extractionResult.reconstructedTables.length, 1);
      const tbl = res.extractionResult.reconstructedTables[0];
      assert.equal(tbl.rows.length, 12, 'Must preserve all 12 rows without truncation');
      assert(tbl.qualityReport?.financialTotalChecks?.some((c) => c.matches === false), 'Arithmetic mismatch 999 vs 660 must be flagged');
    } finally {
      globalThis.fetch = origFetch;
    }
  });

  // 5. Missing / unreadable pages -> INCOMPLETE EXTRACTION & overall progress strictly < 100%
  await checkAsync('5. Missing / unreadable pages force INCOMPLETE EXTRACTION and hold progress below 100%', async () => {
    const pdfBuf = await createPdfBuffer(4);
    const origFetch = globalThis.fetch;
    globalThis.fetch = (async () => ({
      ok: true,
      status: 200,
      json: async () => ({
        candidates: [
          {
            content: {
              parts: [
                {
                  text: JSON.stringify({
                    pages_processed: [
                      { page_number: 1, is_scanned_or_degraded: false, detected_category: 'FINANCIAL', has_tables: false, has_qualification_criteria: true },
                      { page_number: 2, is_scanned_or_degraded: false, detected_category: 'TECHNICAL', has_tables: false, has_qualification_criteria: true },
                    ],
                    structural_anchors: [],
                    structured_tables: [],
                    extracted_clauses: [
                      {
                        criterion_type: 'FINANCIAL',
                        taxonomy_group: 'FINANCIAL',
                        clause_number: '3.1',
                        source_page: 1,
                        summary: 'Minimum turnover Rs. 10 Cr',
                        verbatim_quote: 'Minimum turnover Rs. 10 Cr',
                        parameter_key: 'ANNUAL_TURNOVER_CR',
                        extracted_numeric_value: 10,
                        extracted_unit: 'Cr',
                        confidence: 0.95,
                        materiality: 'MANDATORY',
                      },
                    ],
                  }),
                },
              ],
            },
          },
        ],
        usageMetadata: { promptTokenCount: 50, candidatesTokenCount: 80, totalTokenCount: 130 },
      }),
    })) as any;

    try {
      const res = await runVisionEligibilityPipeline(pdfBuf, {
        filename: 'partial_4p.pdf',
        tenderTitle: 'Partial Extraction Tender',
        geminiApiKey: 'AIzaSyFakeOfflineD3M1Key1234567890',
        developerApiProjectTier: 'FREE',
        overrideBatchPlan: [
          { batchIndex: 0, pageNumbers: [1, 2], startPage: 1, endPage: 2, overlapPages: [], priority: 'CRITICAL', batchReason: 'Batch 1' },
          { batchIndex: 1, pageNumbers: [3, 4], startPage: 3, endPage: 4, overlapPages: [], priority: 'CRITICAL', batchReason: 'Batch 2' },
        ],
        maxBatchesPerInvocation: 1, // Leaves pages 3 & 4 pending!
        pageTexts: [
          { pageNumber: 1, text: 'Minimum turnover Rs. 10 Cr' },
          { pageNumber: 2, text: 'Technical requirements' },
          { pageNumber: 3, text: 'Unprocessed page 3' },
          { pageNumber: 4, text: 'Unprocessed page 4' },
        ],
        disableHistoricalHints: true,
      });

      assert.equal(res.processingProgress.totalPages, 4);
      assert.equal(res.processingProgress.pagesProcessed, 2);
      assert.equal(res.processingProgress.pagesPending, 2);
      assert.equal(res.processingProgress.documentReadingPercent, 50);
      assert(res.processingProgress.overallAssessmentPercent < 100, 'Must NEVER report 100% when pages are pending');
      assert.equal(res.processingProgress.overallStatus, 'INCOMPLETE');

      const formatted = formatPipelineResponseForLegacyContract(res, {
        tenderId: 'partial-01',
        filename: 'partial_4p.pdf',
      });
      assert.equal(formatted.report.canonical_overall_verdict, 'INCOMPLETE EXTRACTION');
    } finally {
      globalThis.fetch = origFetch;
    }
  });

  // 6. Tender with corrigendum override & conflicting base-tender conditions
  await checkAsync('6. Corrigendum supersedes earlier clause while base-tender conflict blocks premature ELIGIBLE', async () => {
    const pdfBuf = await createPdfBuffer(3);
    const p1 = 'Minimum Average Annual Turnover shall be Rs. 10 Crore.';
    const p2 = 'Corrigendum 1: Minimum Average Annual Turnover is amended to Rs. 12 Crore.';
    const p3 = 'EMD amount shall be Rs. 18 Lakh (Page 3) vs EMD amount shall be Rs. 25 Lakh (Page 3 conflict).';

    const fakePayload = {
      pages_processed: [
        { page_number: 1, is_scanned_or_degraded: false, detected_category: 'FINANCIAL', has_tables: false, has_qualification_criteria: true },
        { page_number: 2, is_scanned_or_degraded: false, detected_category: 'FINANCIAL', has_tables: false, has_qualification_criteria: true },
        { page_number: 3, is_scanned_or_degraded: false, detected_category: 'OTHERS', has_tables: false, has_qualification_criteria: true },
      ],
      structural_anchors: [],
      structured_tables: [],
      extracted_clauses: [
        {
          criterion_type: 'FINANCIAL',
          taxonomy_group: 'FINANCIAL',
          clause_number: '3.1',
          source_page: 1,
          summary: 'Minimum Average Annual Turnover Rs. 10 Cr',
          verbatim_quote: p1,
          parameter_key: 'annual_turnover',
          extracted_numeric_value: 10,
          extracted_unit: 'Cr',
          confidence: 0.95,
          materiality: 'MANDATORY',
        },
        {
          criterion_type: 'FINANCIAL',
          taxonomy_group: 'FINANCIAL',
          clause_number: 'Corrigendum 1 (3.1)',
          source_page: 2,
          summary: 'Corrigendum 1: Minimum Average Annual Turnover amended to Rs. 12 Cr',
          verbatim_quote: p2,
          parameter_key: 'annual_turnover',
          extracted_numeric_value: 12,
          extracted_unit: 'Cr',
          confidence: 0.97,
          materiality: 'MANDATORY',
        },
        {
          criterion_type: 'OTHERS',
          taxonomy_group: 'BID_SUBMISSION',
          clause_number: 'NIT 5',
          source_page: 1,
          summary: 'EMD amount Rs. 18 Lakh',
          verbatim_quote: p3,
          parameter_key: 'emd_amount',
          extracted_numeric_value: 18,
          extracted_unit: 'Lakhs',
          confidence: 0.9,
          materiality: 'MANDATORY',
        },
        {
          criterion_type: 'OTHERS',
          taxonomy_group: 'BID_SUBMISSION',
          clause_number: 'BDS 14',
          source_page: 3,
          summary: 'EMD amount Rs. 25 Lakh',
          verbatim_quote: p3,
          parameter_key: 'emd_amount',
          extracted_numeric_value: 25,
          extracted_unit: 'Lakhs',
          confidence: 0.9,
          materiality: 'MANDATORY',
        },
      ],
    };

    const origFetch = globalThis.fetch;
    globalThis.fetch = (async () => ({
      ok: true,
      status: 200,
      json: async () => ({
        candidates: [{ content: { parts: [{ text: JSON.stringify(fakePayload) }] } }],
        usageMetadata: { promptTokenCount: 100, candidatesTokenCount: 150, totalTokenCount: 250 },
      }),
    })) as any;

    try {
      const res = await runVisionEligibilityPipeline(pdfBuf, {
        filename: 'corrigendum_conflict.pdf',
        tenderTitle: 'Corrigendum & Conflict Tender',
        geminiApiKey: 'AIzaSyFakeOfflineD3M1Key1234567890',
        developerApiProjectTier: 'FREE',
        pageTexts: [
          { pageNumber: 1, text: `${p1} ${p3}` },
          { pageNumber: 2, text: p2 },
          { pageNumber: 3, text: p3 },
        ],
        disableHistoricalHints: true,
      });
      assert(res.conflictReport.corrigendumOverrides.length >= 1, 'Corrigendum override must be detected');
      assert(res.conflictReport.hasUnresolvedConflicts, 'Base-tender EMD conflict must remain unresolved for human review');
      assert.notEqual(res.evaluationReport.overallVerdict, 'QUALIFIED_AND_READY');
    } finally {
      globalThis.fetch = origFetch;
    }
  });

  // 7. Sufficient vs Insufficient company evidence + Financial calculation audit
  await checkAsync('7. Sufficient evidence yields EVIDENCE_VERIFIED PASS; insufficient yields FAIL/CANNOT CHECK without fabrication', () => {
    const knowledge = defaultCompanyKnowledgeAdapter.retrieveVerifiedKnowledge('comp-desire-01')!;

    const finPassItem: GenericEvaluatedItem = {
      ruleId: 'FIN_TURNOVER',
      category: 'FINANCIAL',
      readinessDomain: 'CORPORATE_QUALIFICATION',
      title: 'Minimum Average Annual Turnover Rs. 20 Cr (Last 3 FYs)',
      status: 'PASS',
      displayStatus: 'PASS',
      extractedValue: 20,
      extractedUnit: 'Cr',
      requirementSummary: 'Average Annual Turnover >= Rs. 20 Cr in last 3 FYs',
      companyEvidenceSummary: 'Verified 3-Yr Average Turnover ₹271.94 Cr',
      reasoning: 'Desire Energy 3-year average turnover ₹271.94 Cr exceeds ₹20 Cr.',
      sourcePage: 12,
      clauseNumber: 'ITB 4.2',
      verbatimQuote: 'Minimum average annual turnover of Rs. 20 crore during last three financial years.',
      companyEvidenceRefs: [
        {
          recordId: 'fin-avg-3y',
          label: '3-Year Average Turnover',
          sourceDocument: 'Audited CA Turnover Certificate.pdf',
          sourcePageOrRef: 'Page 19',
          verificationStatus: 'VERIFIED',
          validUpto: null,
          isExpired: false,
          valueUsed: 271.94,
        },
      ],
    };

    const verifiedPass = verifyCriterionAutonomously(finPassItem, knowledge);
    assert.equal(verifiedPass.evaluation_status, 'PASS');
    assert.equal(verifiedPass.evidence_assessment_state, 'EVIDENCE_VERIFIED');
    assert(verifiedPass.comparison_or_calculation_performed.includes('20 Cr'));
    assert(verifiedPass.company_evidence_source_and_ref.includes('Audited CA Turnover Certificate.pdf'));

    const missingEvidenceItem: GenericEvaluatedItem = {
      ...finPassItem,
      ruleId: 'FIN_NETWORTH_MISSING',
      title: 'Net Worth for FY 2024-25 >= Rs. 30 Cr',
      status: 'CANNOT_CHECK',
      displayStatus: 'CANNOT CHECK',
      companyEvidenceSummary: 'Audited FY 2024-25 Net Worth certificate unavailable',
      reasoning: 'FY 2024-25 Net Worth record is missing in Company Master.',
      companyEvidenceRefs: [],
    };
    const verifiedMissing = verifyCriterionAutonomously(missingEvidenceItem, knowledge);
    assert.equal(verifiedMissing.evaluation_status, 'CANNOT CHECK');
    assert.equal(verifiedMissing.evidence_assessment_state, 'EVIDENCE_UNAVAILABLE');
    assert(verifiedMissing.missing_information && verifiedMissing.missing_information.includes('unavailable'));
  });

  // 8. Similar-looking but non-qualifying work experience (pure pipe supply / subcontracted work)
  await checkAsync('8. Similar-looking non-qualifying work (pipe supply only & subcontracted) is rejected -> FAIL', () => {
    const misleadingProjects: SimilarWorkKnowledgeRecord[] = [
      {
        recordId: 'proj-supply-only',
        category: 'SIMILAR_WORK',
        label: 'Water Supply PVC Pipe Supply Only',
        sourceDocument: 'Invoice_Bundle_2024.pdf',
        sourcePageOrRef: 'p.3',
        verificationStatus: 'VERIFIED',
        isVerified: true,
        validUpto: null,
        isExpired: false,
        relevantValue: 18,
        unit: 'Cr',
        projectId: 'P-SUP-1',
        projectName: 'Rural Water Supply PVC Pipe Supply Only',
        client: 'State Water Dept',
        projectCategory: 'WATER_SUPPLY',
        scopeTags: ['supply only', 'material supply'],
        contractValueCr: 18,
        entitySharePct: 100,
        entityShareValueCr: 18,
        executionValueCr: 0,
        completionYear: 2024,
        actualCompletionDate: '2024-03-15',
        isSubcontracted: false,
        scopeSummary: 'Pure material supply of PVC pipes only without installation or O&M.',
      },
      {
        recordId: 'proj-subcontract',
        category: 'SIMILAR_WORK',
        label: 'Subcontracted Water Supply O&M',
        sourceDocument: 'Subcontract_Letter.pdf',
        sourcePageOrRef: 'p.1',
        verificationStatus: 'VERIFIED',
        isVerified: true,
        validUpto: null,
        isExpired: false,
        relevantValue: 15,
        unit: 'Cr',
        projectId: 'P-SUB-2',
        projectName: 'Rural Water Supply O&M (Subcontractor)',
        client: 'Private EPC Contractor',
        projectCategory: 'WATER_SUPPLY',
        scopeTags: ['water', 'o&m'],
        contractValueCr: 15,
        entitySharePct: 100,
        entityShareValueCr: 15,
        executionValueCr: 15,
        completionYear: 2024,
        actualCompletionDate: '2024-05-01',
        isSubcontracted: true,
        scopeSummary: 'O&M executed as subcontractor.',
      },
    ];

    const sem = assessSimilarWorkSemantics(
      'Bidder as prime contractor must have completed at least one similar rural water supply O&M work worth Rs. 10 Crore. Subcontracted experience excluded.',
      10,
      misleadingProjects
    );
    assert.equal(sem.qualifyingProjects.length, 0, 'Neither supply-only nor subcontracted project may qualify');
    assert.equal(sem.rejectedSimilarLookingProjects.length, 2);

    const baseKnowledge = defaultCompanyKnowledgeAdapter.retrieveVerifiedKnowledge('comp-desire-01')!;
    const mockBundle = { ...baseKnowledge, similarWorks: misleadingProjects };
    const looseKeywordItem: GenericEvaluatedItem = {
      ruleId: 'TECH_SIMILAR_1',
      category: 'TECHNICAL',
      readinessDomain: 'CORPORATE_QUALIFICATION',
      title: 'Similar Rural Water Supply O&M Project >= Rs. 10 Cr (Prime Contractor)',
      status: 'PASS', // Simulate loose keyword matcher incorrectly granting PASS
      displayStatus: 'PASS',
      extractedValue: 10,
      extractedUnit: 'Cr',
      requirementSummary: '1 similar rural water supply O&M project >= Rs. 10 Cr as prime contractor',
      companyEvidenceSummary: 'Keyword matched Water Supply title',
      reasoning: 'Keyword match on Water Supply',
      sourcePage: 15,
      clauseNumber: '4.3',
      verbatimQuote: 'Bidder as prime contractor must have completed at least one similar rural water supply O&M work worth Rs. 10 Crore; subcontracted experience not permitted.',
      companyEvidenceRefs: [
        {
          recordId: 'proj-supply-only',
          label: 'Water Supply PVC Pipe Supply Only',
          sourceDocument: 'Invoice_Bundle_2024.pdf',
          sourcePageOrRef: 'p.3',
          verificationStatus: 'VERIFIED',
          validUpto: null,
          isExpired: false,
          valueUsed: 18,
        },
      ],
    };

    const audited = verifyCriterionAutonomously(looseKeywordItem, mockBundle);
    assert.equal(audited.evaluation_status, 'FAIL', 'Autonomous AI semantic audit must downgrade non-qualifying pipe-supply / subcontracted work to FAIL');
    assert(audited.ai_verification_reasoning.includes('Pure material/pipe supply'));
    assert(audited.ai_verification_reasoning.includes('subcontractor'));
  });

  // 9. Authoritative rule reconciliation prevents AI from overriding deterministic FAIL / CANNOT CHECK -> PASS
  await checkAsync('9. Authoritative rule reconciliation blocks AI from elevating FAIL or CANNOT CHECK to PASS', () => {
    const rFail = reconcileAiWithAuthoritativeRules('FAIL', 'PASS', true);
    assert.equal(rFail.finalStatus, 'FAIL');

    const rCannot = reconcileAiWithAuthoritativeRules('CANNOT CHECK', 'PASS', true);
    assert.equal(rCannot.finalStatus, 'CANNOT CHECK');

    const rNoRef = reconcileAiWithAuthoritativeRules('PASS', 'PASS', false);
    assert.equal(rNoRef.finalStatus, 'CANNOT CHECK');

    const rTighten = reconcileAiWithAuthoritativeRules('PASS', 'FAIL', true);
    assert.equal(rTighten.finalStatus, 'FAIL');
  });

  // 10. Prohibited JV condition blocks credential pooling even with explicit partner selected
  await checkAsync('10. Prohibited JV condition blocks credential pooling even when partner is explicitly selected', () => {
    const report = {
      tender_title: 'Prohibited JV Tender',
      jv_evaluation: {
        policyStatus: 'PROHIBITED',
        poolingPermitted: false,
        reason: 'JV prohibited under Clause 4.2 (Page 25).',
        sourcePage: 25,
      },
      clauses_breakdown: [],
    };
    const jvRes = resolveJvSelection(
      'comp-divija-02',
      [{ id: 'comp-divija-02', name: 'DIVIJA CONSTRUCTION' }],
      report
    );
    assert.equal(jvRes.policyStatus, 'PROHIBITED');
    assert.equal(jvRes.poolingPermitted, false);
    assert.equal(jvRes.effectiveMode, 'desire');
  });

  // 11. Live Gemini semantic verifier strictly respects UNKNOWN billing tier gate (0 fetch calls)
  await checkAsync('11. Live Gemini semantic verifier blocks network calls when billing tier is UNKNOWN', async () => {
    assert.equal(ELIGIBILITY_CONFIG.models.developerApiProjectTierDefault, 'UNKNOWN');
    let fetchCalls = 0;
    const origFetch = globalThis.fetch;
    globalThis.fetch = (async () => {
      fetchCalls++;
      throw new Error('Must not call fetch when tier is UNKNOWN');
    }) as any;

    try {
      const knowledge = defaultCompanyKnowledgeAdapter.retrieveVerifiedKnowledge('comp-desire-01')!;
      const dummyReport: any = {
        sections: { Financial: [], Technical: [], Others: [] },
      };
      const out = await verifyEvaluationReportWithAi(dummyReport, knowledge, null, {
        geminiApiKey: 'AIzaSyFakeUnknownTierKey1234567890',
        enableLiveGeminiSemanticCheck: true,
        // developerApiProjectTier omitted -> defaults to UNKNOWN
      });
      assert.equal(fetchCalls, 0, 'Must perform 0 live fetch calls when billing tier is UNKNOWN');
      assert.equal(out.liveGeminiUsed, false);
      assert(out.gateNotice.includes('Billing gate'));
    } finally {
      globalThis.fetch = origFetch;
    }
  });

  // 12. Progress tracker: page counts, documentReadingPercent vs overallAssessmentPercent, retries (no double counting), failure/pause, checkpoint resume
  await checkAsync('12. ProcessingProgressTracker handles counts, retries without double-counting, failure/pause & checkpoint resume', async () => {
    const tracker = new ProcessingProgressTracker('radhanpur_175p.pdf');
    tracker.startStage('PDF_VALIDATION_AND_COUNTING');
    tracker.setDocumentTotals(175, 12);
    tracker.completeStage('PDF_VALIDATION_AND_COUNTING');
    tracker.completeStage('PAGE_PREPARATION_AND_BATCHING');

    // Process 70 pages (40% reading)
    tracker.startBatch(0, Array.from({ length: 70 }, (_, i) => i + 1));
    tracker.recordBatchComplete(0, Array.from({ length: 70 }, (_, i) => i + 1));
    const snap40 = tracker.getSnapshot();
    assert.equal(snap40.totalPages, 175);
    assert.equal(snap40.pagesProcessed, 70);
    assert.equal(snap40.pagesPending, 105);
    assert.equal(snap40.documentReadingPercent, 40);
    assert(snap40.overallAssessmentPercent < 40, 'Overall assessment % must remain below 40% while post-reading stages are pending');

    // Retry overlapping pages 65..70 -> MUST NOT double count!
    tracker.recordBatchRetry(0, [65, 66, 67, 68, 69, 70], 'Transient 429 retry');
    tracker.recordBatchComplete(0, [65, 66, 67, 68, 69, 70]);
    const snapAfterRetry = tracker.getSnapshot();
    assert.equal(snapAfterRetry.pagesProcessed, 70, 'Retrying overlapping pages must NEVER double-count');
    assert.equal(snapAfterRetry.pagesPending, 105);
    assert.equal(snapAfterRetry.retryCount, 1);

    // Complete remaining 105 pages -> 100% document reading, STILL < 100% overall until verification completes!
    tracker.recordBatchComplete(1, Array.from({ length: 105 }, (_, i) => i + 71));
    tracker.completeStage('GEMINI_VISION_READING');
    const snapReadDone = tracker.getSnapshot();
    assert.equal(snapReadDone.documentReadingPercent, 100);
    assert(snapReadDone.overallAssessmentPercent < 100, '100% PDF pages read must NOT mean 100% eligibility verification complete');

    // Failed batch scenario -> explicit FAILED state, strictly < 100%
    const failTracker = new ProcessingProgressTracker('failing_10p.pdf');
    failTracker.setDocumentTotals(10, 2);
    failTracker.recordBatchComplete(0, [1, 2, 3, 4, 5]);
    failTracker.recordBatchFailure(1, [6, 7, 8, 9, 10], 'Free-tier daily quota exhausted', 'PAUSED');
    const failSnap = failTracker.getSnapshot();
    assert.equal(failSnap.overallStatus, 'PAUSED');
    assert.equal(failSnap.failedBatches, 1);
    assert.equal(failSnap.pagesProcessed, 5);
    assert.equal(failSnap.pagesPending, 5);
    assert(failSnap.overallAssessmentPercent < 100);

    // Checkpoint resume scenario -> restores completed pages without double counting
    const store = new InMemoryCheckpointStore();
    let ckpt = createInitialCheckpointState({
      jobId: 'resume-job-1',
      documentSha256: 'abc123',
      filename: 'resumed_20p.pdf',
      totalPages: 20,
      batches: [
        { batchIndex: 0, pageNumbers: [1, 2, 3, 4, 5, 6, 7, 8, 9, 10], startPage: 1, endPage: 10, overlapPages: [], priority: 'CRITICAL', batchReason: 'B1' },
        { batchIndex: 1, pageNumbers: [10, 11, 12, 13, 14, 15, 16, 17, 18, 19, 20], startPage: 10, endPage: 20, overlapPages: [10], priority: 'CRITICAL', batchReason: 'B2' },
      ],
    });
    ckpt = recordBatchSuccess(ckpt, 0, {
      modelUsed: 'gemini-3.8-flash',
      pagesProcessed: [],
      clauses: [],
      tables: [],
      anchors: [],
      promptTokens: 10,
      outputTokens: 10,
      thinkingTokens: 0,
    });
    await store.save(ckpt);

    const resumedTracker = new ProcessingProgressTracker('resumed_20p.pdf');
    resumedTracker.hydrateFromCheckpoint(ckpt);
    assert.equal(resumedTracker.getSnapshot().resumedFromCheckpoint, true);
    assert.equal(resumedTracker.getSnapshot().pagesProcessed, 10);
    // Complete batch 1 (includes overlap page 10) -> unique total must be exactly 20, NOT 21!
    resumedTracker.recordBatchComplete(1, [10, 11, 12, 13, 14, 15, 16, 17, 18, 19, 20]);
    assert.equal(resumedTracker.getSnapshot().pagesProcessed, 20);
    assert.equal(resumedTracker.getSnapshot().pagesPending, 0);
  });

  // 13. Tab 1 separates Evaluation Status filters from Reviewer Workflow Status filters & displays AI verification fields
  await checkAsync('13. Tab 1 UI separates Evaluation Status & Reviewer Workflow Status filters cleanly', () => {
    const tabsSrc = fs.readFileSync(
      path.resolve(ROOT_DIR, 'apps/web/src/components/EligibilityResultTabs.tsx'),
      'utf8'
    );
    assert(tabsSrc.includes('Evaluation Status:'), 'Tab 1 must expose Evaluation Status filter label');
    assert(tabsSrc.includes('Reviewer Workflow Status:'), 'Tab 1 must expose Reviewer Workflow Status filter label');
    assert(tabsSrc.includes("id: 'PASS'"));
    assert(tabsSrc.includes("id: 'FAIL'"));
    assert(tabsSrc.includes("id: 'CANNOT CHECK'"));
    assert(tabsSrc.includes("id: 'INFO'"));
    assert(tabsSrc.includes('Gemini AI & Rule Verification'));
    assert(tabsSrc.includes('Evidence Verification Reasoning & Comparison'));
    assert(tabsSrc.includes('Deterministic Rule Audit (Offline)'));
    assert(tabsSrc.includes('Legacy Engine (Non-Vision)'));

    const model = buildCheckEligibilityFourTabModel(
      {
        tender_title: 'Filter Test',
        clauses_breakdown: [
          {
            criterion_id: 'C1',
            clause_no: '1.1',
            page_ref: 'Page 2',
            requirement_type: 'Financial',
            clause_title: 'Turnover',
            evaluation_status: 'PASS',
            ai_verification_reasoning: 'Audited turnover meets threshold.',
            comparison_or_calculation_performed: '271.94 Cr >= 20 Cr',
            evidence_assessment_state: 'EVIDENCE_VERIFIED',
          },
        ],
      },
      null,
      resolveJvSelection('', [], {})
    );
    assert.equal(model.criteria[0].evidence_assessment_state, 'EVIDENCE_VERIFIED');
    assert.equal(model.criteria[0].comparison_or_calculation_performed, '271.94 Cr >= 20 Cr');
    assert.equal(model.criteria[0].verification_mode, 'LEGACY_RULE_AUDIT');
  });

  // 14. Check Eligibility wires live NDJSON streaming & ProcessingProgressPanel with zero fake timers
  await checkAsync('14. EligibilityChecker wires ProcessingProgressPanel & NDJSON streaming with zero fake timers', () => {
    const checkerSrc = fs.readFileSync(
      path.resolve(ROOT_DIR, 'apps/web/src/components/EligibilityChecker.tsx'),
      'utf8'
    );
    assert(checkerSrc.includes('<ProcessingProgressPanel'));
    assert(checkerSrc.includes('application/x-ndjson'));
    assert(!/\bsetInterval\s*\(/.test(checkerSrc), 'Must NOT use fake setInterval timer for progress');
    assert(!checkerSrc.includes('AbortSignal.timeout(120000)'), 'Must NOT hard-abort NDJSON streams at 120s');
    assert(checkerSrc.includes('resetInactivityTimer'), 'Must reset stream watchdog on incoming progress chunks');

    const routeSrc = fs.readFileSync(
      path.resolve(ROOT_DIR, 'apps/web/src/app/api/v1/[...path]/route.ts'),
      'utf8'
    );
    assert(routeSrc.includes("const useVisionPipeline = process.env.USE_VISION_ELIGIBILITY_PIPELINE === 'true';"));
    assert(routeSrc.includes('GEMINI_DEVELOPER_API_TIER'));
    assert(routeSrc.includes('enableLiveGeminiSemanticCheck'));
    assert(routeSrc.includes('application/x-ndjson'));
    assert(routeSrc.includes('onProgress:'));
  });

  // 15. Grounded Gemini semantic verifier: header auth, full company/table context, 503 fallback to gemini-3.5-flash-lite & post-AI verdict recomputation
  await checkAsync('15. Gemini verifier uses x-goog-api-key header, sends full knowledge+tables, uses gemini-3.1-flash-lite & recomputes verdict', async () => {
    const knowledge = defaultCompanyKnowledgeAdapter.retrieveVerifiedKnowledge('comp-desire-01')!;
    const spec: any = {
      tenderTitle: 'Grounded Gemini Semantic Test Tender',
      evaluationDateIso: '2026-12-02',
      financialRules: [
        {
          ruleId: 'FIN_1',
          title: 'Minimum 3-Year Avg Turnover Rs. 15 Cr',
          ruleKind: 'THREE_YEAR_AVG_TURNOVER',
          requiredAmountCr: 15,
          sourcePage: 10,
          clauseNumber: 'ITB 3.1',
          verbatimQuote: 'Minimum average annual turnover of Rs. 15 Cr.',
          evidenceVerified: true,
        },
      ],
      technicalRules: [
        {
          ruleId: 'TECH_1',
          title: 'Valid Class-AA Registration',
          ruleKind: 'REGISTRATION',
          requiredClassTokens: ['AA'],
          sourcePage: 11,
          clauseNumber: 'ITB 4.1',
          verbatimQuote: 'Valid Class-AA registration required.',
          evidenceVerified: true,
        },
        {
          ruleId: 'TECH_2',
          title: 'Key Personnel O&M Manager',
          ruleKind: 'PERSONNEL',
          minExperienceYears: 7,
          sourcePage: 12,
          clauseNumber: 'ITB 5.1',
          verbatimQuote: 'O&M Manager with 7 years experience.',
          evidenceVerified: true,
          readinessDomain: 'CORPORATE_QUALIFICATION',
        },
      ],
      otherRules: [],
      jvPolicy: {
        status: 'PROHIBITED',
        reason: 'Standalone only',
        financialFormula: 'LEAD_ONLY',
        technicalFormula: 'LEAD_ONLY',
      },
    };
    const evalRep = evaluateGenericTender(spec, knowledge);
    assert.equal(evalRep.corporateQualificationStatus, 'CANNOT_CHECK');

    const calledUrls: string[] = [];
    const seenHeaders: Record<string, string>[] = [];
    let capturedPromptObj: any = null;
    let capturedSchema: any = null;
    const origFetch = globalThis.fetch;

    globalThis.fetch = (async (url: string, init: any) => {
      calledUrls.push(url);
      seenHeaders.push(init?.headers || {});
      const bodyObj = JSON.parse(init.body);
      capturedPromptObj = JSON.parse(bodyObj.contents[0].parts[0].text);
      capturedSchema = bodyObj.generationConfig?.responseSchema;

      if (url.includes('gemini-3.8-flash')) {
        return {
          ok: false,
          status: 503,
          json: async () => ({ error: { message: 'High demand temporary spike' } }),
        } as any;
      }
      return {
        ok: true,
        status: 200,
        json: async () => ({
          candidates: [
            {
              content: {
                parts: [
                  {
                    text: JSON.stringify([
                      {
                        criterion_id: 'FIN_1',
                        ai_proposed_status: 'FAIL',
                        evidence_assessment_state: 'EVIDENCE_INSUFFICIENT',
                        comparison_or_calculation_performed: 'Audited scope excluded non-water turnover per footnote',
                        ai_verification_reasoning: 'Table footnote restricts turnover strictly to municipal STP works.',
                      },
                      {
                        criterion_id: 'TECH_2',
                        ai_proposed_status: 'PASS', // Must be BLOCKED by authoritative rule (missing CV!)
                        evidence_assessment_state: 'EVIDENCE_UNAVAILABLE',
                        comparison_or_calculation_performed: 'Attempted upgrade without CV',
                        ai_verification_reasoning: 'Should be blocked from upgrading CANNOT CHECK to PASS.',
                      },
                    ]),
                  },
                ],
              },
            },
          ],
        }),
      } as any;
    }) as any;

    try {
      const out = await verifyEvaluationReportWithAi(evalRep, knowledge, null, {
        geminiApiKey: 'AIzaSyFakeFreeTierHeaderTest12345',
        developerApiProjectTier: 'FREE',
        enableLiveGeminiSemanticCheck: true,
        reconstructedTables: [
          {
            tableIdentifier: 'TBL_FIN_10',
            title: 'Turnover Schedule',
            startPage: 10,
            endPage: 10,
            category: 'FINANCIAL',
            isMultiPage: false,
            continuesFromPreviousPage: false,
            continuesToNextPage: false,
            headers: ['FY', 'Amount'],
            rows: [{ rowIndex: 1, sourcePage: 10, isHeaderRow: false, isSubtotalOrTotalRow: false, cells: [{ value: 'FY24', colSpan: 1, rowSpan: 1 }, { value: '15 Cr', colSpan: 1, rowSpan: 1 }] }],
            footnotes: ['*Only municipal STP turnover qualifies.'],
            reconstructionConfidence: 0.95,
          } as any,
        ],
      });

      assert.equal(out.liveGeminiUsed, true);
      assert.equal(out.modelUsed, 'gemini-3.1-flash-lite', 'Must use stable gemini-3.1-flash-lite with zero hidden gemini-3.8-flash calls');
      assert(calledUrls.every((u) => !u.includes('gemini-3.8-flash')), 'Must NEVER call deprecated gemini-3.8-flash');
      assert(calledUrls.every((u) => !u.includes('key=')), 'API key must NEVER appear in request URL');
      assert(seenHeaders.every((h) => h['x-goog-api-key'] === 'AIzaSyFakeFreeTierHeaderTest12345'), 'Must authenticate via x-goog-api-key header');
      assert(capturedSchema && capturedSchema.type === 'ARRAY', 'Must pass strict responseSchema');
      assert(capturedPromptObj.company_knowledge.lead_company.similar_works.length >= 7, 'Must send full company similar_works to Gemini');
      assert.equal(capturedPromptObj.relevant_tables.length, 1, 'Must attach relevant reconstructed tables & footnotes');

      // Authoritative rule enforcement & verdict recomputation:
      assert.equal(out.verifications['FIN_1'].evaluation_status, 'FAIL');
      assert.equal(out.verifications['FIN_1'].verification_mode, 'GEMINI_AI_RECONCILED');
      assert.equal(out.verifications['FIN_1'].model_used, 'gemini-3.1-flash-lite');
      assert.equal(out.verifications['TECH_2'].evaluation_status, 'CANNOT CHECK', 'Gemini must NEVER elevate CANNOT CHECK to PASS');
      assert.equal(evalRep.sections.Financial[0].status, 'FAIL', 'Downgrade must propagate onto evaluationReport.sections');
      assert.equal(evalRep.corporateQualificationStatus, 'FAIL', 'Corporate qualification must recompute to FAIL');
      assert.equal(evalRep.overallVerdict, 'DISQUALIFIED', 'Overall verdict must recompute to DISQUALIFIED');
    } finally {
      globalThis.fetch = origFetch;
    }
  });

  // 16. CRIT_11 work completion cert routing/unit fix & CRIT_34 O&M duration parsing fix
  await checkAsync('16. CRIT_11 avoids Cr unit corruption & registration misrouting; CRIT_34 parses 10-year O&M duration', () => {
    const knowledge = defaultCompanyKnowledgeAdapter.retrieveVerifiedKnowledge('comp-desire-01')!;
    const spec: any = {
      tenderTitle: 'Radhanpur CRIT_11 & CRIT_34 Audit',
      evaluationDateIso: '2026-12-02',
      financialRules: [],
      technicalRules: [
        {
          ruleId: 'CRIT_11',
          title: 'Experience certificates must be issued by an officer not below the rank of Executive Engineer.',
          ruleKind: 'SIMILAR_WORK',
          minWorkValueCr: 4,
          minWorksCount: 1,
          requiredKeywords: ['water', 'o&m'],
          requiredIssuingAuthorityRank: 'EXECUTIVE_ENGINEER_OR_ABOVE',
          sourcePage: 27,
          clauseNumber: 'Clause 4.2.2 Note 4',
          verbatimQuote: 'The experience certificate from the client equivalent to not below the rank of Executive Engineer shall be considered.',
          evidenceVerified: true,
          extractedValue: 'Executive Engineer or above',
          extractedUnit: null,
        },
        {
          ruleId: 'CRIT_34',
          title: 'Minimum O&M Experience Duration (3 years)',
          ruleKind: 'SIMILAR_WORK',
          minWorkValueCr: 4,
          minWorksCount: 1,
          minDurationYears: 3,
          requiredKeywords: ['water', 'o&m', 'pumping'],
          sourcePage: 26,
          clauseNumber: 'Clause 4.2.2 (Scenario-1 b)',
          verbatimQuote: 'Completed operation and maintenance for minimum 3 years.',
          evidenceVerified: true,
          extractedValue: 3,
          extractedUnit: 'Years',
        },
      ],
      otherRules: [],
      jvPolicy: {
        status: 'PROHIBITED',
        reason: 'Prohibited',
        financialFormula: 'LEAD_ONLY',
        technicalFormula: 'LEAD_ONLY',
      },
    };
    const rep = evaluateGenericTender(spec, knowledge);
    const crit11 = rep.sections.Technical.find((i) => i.ruleId === 'CRIT_11')!;
    const crit34 = rep.sections.Technical.find((i) => i.ruleId === 'CRIT_34')!;
    assert.equal(crit11.extractedUnit, null, 'String rank threshold must NOT be suffixed with Cr');
    assert.equal(crit34.status, 'PASS', '10 years O&M verified pumping projects must satisfy >= 3 years O&M duration');

    const audited11 = verifyCriterionAutonomously(crit11, knowledge);
    assert(!audited11.minimum_threshold_or_condition.includes('above Cr'), 'Threshold text must NOT say "above Cr"');
    assert(!audited11.comparison_or_calculation_performed.includes('registration/licence'), 'CRIT_11 must NOT be misrouted to registration check');
    assert.equal(audited11.evaluation_status, 'CANNOT CHECK', 'Missing EE signatory rank metadata must flag CANNOT CHECK');
  });

  // 17. ProcessingProgressTracker never reports 100% / COMPLETED when totalPages === 0
  await checkAsync('17. ProcessingProgressTracker blocks 100% / COMPLETED when totalPages === 0', () => {
    const t0 = new ProcessingProgressTracker('legacy_fallback.pdf');
    const snap = t0.finalize({ extractionComplete: true, verificationComplete: true });
    assert.equal(snap.totalPages, 0);
    assert.equal(snap.overallStatus, 'INCOMPLETE');
    assert(snap.overallAssessmentPercent < 100, '0/0 pages must NEVER report 100%');
  });

  // 18. GeminiVisionClient uses x-goog-api-key header (never ?key= in URL)
  await checkAsync('18. geminiVisionClient.ts passes API key via x-goog-api-key header instead of URL query string', () => {
    const visionSrc = fs.readFileSync(
      path.resolve(ROOT_DIR, 'apps/web/src/lib/new-eligibility/geminiVisionClient.ts'),
      'utf8'
    );
    assert(!visionSrc.includes(':generateContent?key='), 'Must NOT embed API key in generateContent URL');
    assert(visionSrc.includes("'x-goog-api-key': apiKey"), 'Must send API key via x-goog-api-key header');
  });

  // 19. deriveVisionPerspectiveData forwards GEMINI_AI_RECONCILED + verification_model_used to Tab 1 UI model
  await checkAsync('19. deriveVisionPerspectiveData & 4-tab model preserve Gemini AI Verified mode and model name', () => {
    const visionReport = {
      pipeline: 'vision_c4_generic',
      tender_title: 'Live Badge Verification Tender',
      verdict: 'Cannot determine',
      overall_verdict: 'CANNOT_DETERMINE',
      corporate_qualification_status: 'CANNOT_CHECK',
      proposal_readiness_status: 'INCOMPLETE',
      clauses_breakdown: [
        {
          criterion_id: 'CRIT_01',
          clause_no: '3.1',
          source_page: 1,
          requirement_type: 'Financial',
          clause_group: 'qualification_criterion',
          clause_title: 'Min Avg Turnover Rs. 20 Cr',
          tender_requirement: 'Minimum Average Annual Turnover of Rs. 20.00 Crore.',
          evaluation_status: 'PASS',
          verification_mode: 'GEMINI_AI_RECONCILED',
          verification_model_used: 'gemini-3.5-flash-lite',
          evidence_assessment_state: 'EVIDENCE_VERIFIED',
          comparison_or_calculation_performed: '271.94 Cr >= 20.00 Cr',
          ai_verification_reasoning: 'Certified 3-yr avg turnover exceeds Rs. 20.00 Crore.',
          rule_constraint_applied: 'Authoritative deterministic rule and verified company evidence both confirmed PASS.',
          company_evidence_refs: [],
        },
      ],
    };
    const jvRes = resolveJvSelection('', [], visionReport);
    const persp = deriveVisionPerspectiveData(visionReport, jvRes, 'desire');
    assert.equal(persp.orderedCriteria[0].verification_mode, 'GEMINI_AI_RECONCILED');
    assert.equal(persp.orderedCriteria[0].verification_model_used, 'gemini-3.5-flash-lite');

    const fourTab = buildCheckEligibilityFourTabModel(visionReport, persp, jvRes);
    assert.equal(fourTab.criteria[0].verification_mode, 'GEMINI_AI_RECONCILED');
    assert.equal(fourTab.criteria[0].verification_model_used, 'gemini-3.5-flash-lite');
    assert.equal(fourTab.criteria[0].comparison_or_calculation_performed, '271.94 Cr >= 20.00 Cr');
  });

  // 20. Live-discovered fixes: "Crore" normalization, EE signatory cert authority -> CANNOT_CHECK, OTHERS Personnel/Equipment -> PROPOSAL_READINESS
  await checkAsync('20. Crore unit normalization, EE signatory rank routing (CANNOT_CHECK), and OTHERS Personnel/Equipment -> PROPOSAL_READINESS', () => {
    const knowledge = defaultCompanyKnowledgeAdapter.retrieveVerifiedKnowledge('comp-desire-01')!;
    const spec = buildGenericTenderSpecFromVerifiedExtraction({
      tenderTitle: 'Synthetic Live Defect Guard Tender',
      verifiedCriteria: [
        {
          criterionId: 'CRIT_01',
          criterionType: 'FINANCIAL',
          parameterKey: 'Average Annual Turnover',
          clauseNumber: '3.1',
          sourcePage: 1,
          summary: 'Minimum average annual turnover of Rs. 20.00 Crore over last 3 FYs',
          verbatimQuote: 'Minimum average annual turnover of Rs. 20.00 Crore during last 3 financial years.',
          isVerified: true,
          verificationStatus: 'VERIFIED',
          extractedNumericValue: 20,
          extractedUnit: 'Crore',
          normalizedNumericValue: 20,
          normalizedUnit: 'Crore',
        },
        {
          criterionId: 'CRIT_05',
          criterionType: 'TECHNICAL',
          parameterKey: 'Completion Certificate Signatory',
          clauseNumber: '4.3',
          sourcePage: 2,
          summary: 'Work completion / experience certificates issued by officer not below Executive Engineer',
          verbatimQuote: 'All work completion / experience certificates must be issued by an officer not below the rank of Executive Engineer.',
          isVerified: true,
          verificationStatus: 'VERIFIED',
          extractedNumericValue: null,
          extractedUnit: null,
          normalizedNumericValue: null,
          normalizedUnit: null,
        },
        {
          criterionId: 'CRIT_08',
          criterionType: 'OTHERS',
          parameterKey: 'Key Personnel',
          clauseNumber: '5.3',
          sourcePage: 3,
          summary: 'Deploy 1 full-time O&M Manager with min 7 years experience (CV required)',
          verbatimQuote: 'Bidder shall propose one full-time O&M Manager with minimum 7 years experience (CV required).',
          isVerified: true,
          verificationStatus: 'VERIFIED',
          extractedNumericValue: 7,
          extractedUnit: 'Years',
          normalizedNumericValue: 7,
          normalizedUnit: 'Years',
        },
        {
          criterionId: 'CRIT_09',
          criterionType: 'OTHERS',
          parameterKey: 'Field Equipment',
          clauseNumber: '5.4',
          sourcePage: 3,
          summary: 'Provide 1 4-seater Utility Pickup Vehicle for pipeline inspection',
          verbatimQuote: 'Agency shall provide at least one (1) 4-seater Utility Pickup Vehicle for pipeline inspection.',
          isVerified: true,
          verificationStatus: 'VERIFIED',
          extractedNumericValue: 1,
          extractedUnit: 'Vehicle',
          normalizedNumericValue: 1,
          normalizedUnit: 'Vehicle',
        },
      ],
    });

    assert.equal(spec.financialRules[0].requiredAmountCr, 20, '"Crore" unit must normalize to 20 Cr (not 0)');
    const c5Rule = spec.technicalRules.find((r) => r.ruleId === 'CRIT_05')!;
    assert.equal(c5Rule.ruleKind, 'WORK_COMPLETION_CERT_AUTHORITY');
    const c8Rule = spec.technicalRules.find((r) => r.ruleId === 'CRIT_08')!;
    const c9Rule = spec.technicalRules.find((r) => r.ruleId === 'CRIT_09')!;
    assert.equal(c8Rule.ruleKind, 'PERSONNEL');
    assert.equal(c8Rule.readinessDomain, 'PROPOSAL_READINESS');
    assert.equal(c9Rule.ruleKind, 'EQUIPMENT');
    assert.equal(c9Rule.readinessDomain, 'PROPOSAL_READINESS');

    const rep = evaluateGenericTender(spec, knowledge);
    assert(rep.sections.Financial[0].requirementSummary.includes('20 Cr'), 'Requirement summary must display >= ₹20 Cr, not ₹0 Cr');
    assert.equal(rep.sections.Technical.find((i) => i.ruleId === 'CRIT_05')!.status, 'CANNOT_CHECK', 'Missing EE signatory metadata must be CANNOT_CHECK, never false FAIL');
    assert.equal(rep.sections.Technical.find((i) => i.ruleId === 'CRIT_08')!.status, 'CANNOT_CHECK');
    assert.equal(rep.sections.Technical.find((i) => i.ruleId === 'CRIT_09')!.status, 'CANNOT_CHECK');
    assert.notEqual(rep.proposalReadinessStatus, 'READY', 'Proposal Readiness must NOT be READY when CV and vehicle are pending');
    assert.equal(rep.overallVerdict, 'CANNOT_DETERMINE', 'Overall verdict must be CANNOT_DETERMINE, not false DISQUALIFIED');
  });

  // 21. Phase D3M.5: Synthetic 9-criterion RWSS fixture — Tab 3 deduplication, top banner verdict consistency, and unified summary/provenance counts
  await checkAsync('21. Phase D3M.5: Tab 3 deduplicates CRIT_08/CRIT_09, banner avoids raw CANNOT_CHECK, and summary/provenance counts agree on synthetic 9-criterion fixture', async () => {
    const pdfBuf = await createPdfBuffer(3);
    const p1 = 'Clause 3.1: Minimum Average Annual Financial Turnover of Rs. 20.00 Crore during last 3 financial years. Clause 3.2: Positive audited Net Worth of at least Rs. 15.00 Crore for FY 2024-25.';
    const p2 = 'Clause 4.1: Completed at least one similar Rural Water Supply O&M work worth not less than Rs. 10.00 Crore as prime contractor in last 7 years. Clause 4.2: Valid Class-AA or Class-A registration with Gujarat WRD or Gujarat R&B. Clause 4.3: All work completion certificates must be issued by an officer not below the rank of Executive Engineer.';
    const p3 = 'Clause 5.1: Bidder must not be blacklisted or debarred by any government body. Clause 5.2: Joint Venture (JV) or Consortium bidding is strictly NOT PERMITTED. Clause 5.3: Bidder shall propose one full-time O&M Manager with minimum 7 years water supply O&M experience (CV required). Clause 5.4: Agency shall provide at least one 4-seater Utility Pickup Vehicle for maintenance (ownership or lease undertaking required).';

    const syntheticVisionPayload = {
      pages_processed: [
        { page_number: 1, is_scanned_or_degraded: false, detected_category: 'FINANCIAL', has_tables: false, has_qualification_criteria: true },
        { page_number: 2, is_scanned_or_degraded: false, detected_category: 'TECHNICAL', has_tables: false, has_qualification_criteria: true },
        { page_number: 3, is_scanned_or_degraded: false, detected_category: 'OTHERS', has_tables: false, has_qualification_criteria: true },
      ],
      structural_anchors: [],
      structured_tables: [],
      extracted_clauses: [
        { criterion_type: 'FINANCIAL', clause_number: '3.1', source_page: 1, summary: 'Minimum average annual turnover of Rs. 20.00 Crore for last 3 financial years.', verbatim_quote: 'Minimum Average Annual Financial Turnover of Rs. 20.00 Crore during last 3 financial years.', parameter_key: 'average_annual_turnover', extracted_numeric_value: 20, extracted_unit: 'Crore', confidence: 0.99, materiality: 'MANDATORY' },
        { criterion_type: 'FINANCIAL', clause_number: '3.2', source_page: 1, summary: 'Minimum audited net worth of Rs. 15.00 Crore for FY 2024-25.', verbatim_quote: 'Positive audited Net Worth of at least Rs. 15.00 Crore for FY 2024-25.', parameter_key: 'net_worth', extracted_numeric_value: 15, extracted_unit: 'Crore', confidence: 0.99, materiality: 'MANDATORY' },
        { criterion_type: 'TECHNICAL', clause_number: '4.1', source_page: 2, summary: 'At least one similar Rural Water Supply O&M work >= Rs. 10.00 Crore as prime contractor in last 7 years.', verbatim_quote: 'Completed at least one similar Rural Water Supply O&M work worth not less than Rs. 10.00 Crore as prime contractor in last 7 years.', parameter_key: 'similar_work_experience', extracted_numeric_value: 10, extracted_unit: 'Crore', confidence: 0.99, materiality: 'MANDATORY' },
        { criterion_type: 'TECHNICAL', clause_number: '4.2', source_page: 2, summary: 'Valid Class-AA or Class-A registration with Gujarat WRD or R&B.', verbatim_quote: 'Valid Class-AA or Class-A registration with Gujarat WRD or Gujarat R&B.', parameter_key: 'contractor_registration', extracted_numeric_value: null, extracted_unit: null, confidence: 0.99, materiality: 'MANDATORY' },
        { criterion_type: 'TECHNICAL', clause_number: '4.3', source_page: 2, summary: 'Work completion certificates must be issued by an officer not below the rank of Executive Engineer.', verbatim_quote: 'All work completion certificates must be issued by an officer not below the rank of Executive Engineer.', parameter_key: 'certificate_authority', extracted_numeric_value: null, extracted_unit: null, confidence: 0.99, materiality: 'MANDATORY' },
        { criterion_type: 'OTHERS', clause_number: '5.1', source_page: 3, summary: 'Bidder must not be blacklisted or debarred.', verbatim_quote: 'Bidder must not be blacklisted or debarred by any government body.', parameter_key: 'non_blacklisting', extracted_numeric_value: null, extracted_unit: null, confidence: 0.99, materiality: 'MANDATORY' },
        { criterion_type: 'OTHERS', clause_number: '5.2', source_page: 3, summary: 'JV or Consortium bidding is prohibited.', verbatim_quote: 'Joint Venture (JV) or Consortium bidding is strictly NOT PERMITTED.', parameter_key: 'jv_prohibition', extracted_numeric_value: null, extracted_unit: null, confidence: 0.99, materiality: 'MANDATORY' },
        { criterion_type: 'OTHERS', clause_number: '5.3', source_page: 3, summary: 'Deployment of 1 full-time O&M Manager with 7+ years water supply O&M experience.', verbatim_quote: 'Bidder shall propose one full-time O&M Manager with minimum 7 years water supply O&M experience (CV required).', parameter_key: 'key_personnel', extracted_numeric_value: 7, extracted_unit: 'Years', confidence: 0.99, materiality: 'MANDATORY' },
        { criterion_type: 'OTHERS', clause_number: '5.4', source_page: 3, summary: 'Provision of at least one 4-seater Utility Pickup Vehicle for maintenance.', verbatim_quote: 'Agency shall provide at least one 4-seater Utility Pickup Vehicle for maintenance (ownership or lease undertaking required).', parameter_key: 'mandatory_equipment', extracted_numeric_value: 1, extracted_unit: 'Vehicle', confidence: 0.99, materiality: 'MANDATORY' },
      ],
    };

    const res = await runVisionEligibilityPipeline(pdfBuf, {
      filename: 'synthetic_3page_rwss_tender.pdf',
      tenderTitle: 'synthetic_3page_rwss_tender.pdf',
      checkpointStore: new InMemoryCheckpointStore(),
      disableHistoricalHints: true,
      pageTexts: [
        { pageNumber: 1, text: p1 },
        { pageNumber: 2, text: p2 },
        { pageNumber: 3, text: p3 },
      ],
      customBatchExecutor: async () => ({ rawJson: syntheticVisionPayload }),
    });

    const formatted = formatPipelineResponseForLegacyContract(res, {
      tenderId: 'SYNTH-D3M5-01',
      filename: 'synthetic_3page_rwss_tender.pdf',
      projectCategory: 'RHDS',
    });
    const rep = formatted.evaluation_report;
    const jvRes = resolveJvSelection('', [], rep);
    const persp = deriveVisionPerspectiveData(rep, jvRes, 'desire');
    const fourTab = buildCheckEligibilityFourTabModel(rep, persp, jvRes);

    // 1. Tab 3 Proposal Readiness deduplication: CRIT_08 once, CRIT_09 once (2 items total, NOT 4!)
    const pendingItems = fourTab.dualEvaluation.proposal_readiness.missing_items;
    assert.equal(pendingItems.length, 2, `Expected exactly 2 deduplicated proposal readiness items, got ${pendingItems.length}: ${JSON.stringify(pendingItems)}`);
    assert.equal(pendingItems.filter((s) => s.includes('CRIT_08')).length, 1, 'CRIT_08 must appear exactly once');
    assert.equal(pendingItems.filter((s) => s.includes('CRIT_09')).length, 1, 'CRIT_09 must appear exactly once');
    assert(pendingItems[0].includes('O&M Manager') && pendingItems[0].includes('[CANNOT CHECK]'), 'CRIT_08 description & status preserved');
    assert(pendingItems[1].includes('Utility Pickup Vehicle') && pendingItems[1].includes('[CANNOT CHECK]'), 'CRIT_09 description & status preserved');
    assert(fourTab.dualEvaluation.proposal_readiness.summary.startsWith('2 submission / readiness item(s)'), 'Tab 3 summary must report 2 items, not 4');

    // 2. Top Banner verdict & readiness consistency (no raw CANNOT_CHECK, consistent across Banner, Tab 3, Tab 4)
    assert.equal(persp.bannerPresentation.canonicalOverallVerdict, 'CANNOT DETERMINE');
    assert.equal(persp.bannerPresentation.compactOverallVerdictBadge, 'CANNOT DETERMINE');
    assert.equal(persp.tabScores.desire, 'CANNOT DETERMINE', 'Option 1 tab badge must display canonical overall verdict, not raw CANNOT_CHECK');
    assert.equal(persp.bannerPresentation.corporateQualificationLabel, 'CANNOT CHECK');
    assert.equal(persp.bannerPresentation.proposalReadinessLabel, 'INCOMPLETE');
    assert.equal(persp.bannerPresentation.corporateQualificationLabel, fourTab.dualEvaluation.corporate_qualification.status);
    assert.equal(persp.bannerPresentation.proposalReadinessLabel, fourTab.dualEvaluation.proposal_readiness.status);
    assert.equal(persp.bannerPresentation.canonicalOverallVerdict, fourTab.dualEvaluation.overall_verdict);

    // 3. Summary text, Provenance strip, Tab 1 counts, Tab 3 summary & Tab 4 summary all agree mathematically
    assert.equal(persp.totalClauseCount, 9);
    assert.equal(fourTab.counts.total, 9);
    assert.deepEqual(persp.canonical_counts, fourTab.counts);
    assert.equal(persp.canonical_counts.passCount, 5);
    assert.equal(persp.canonical_counts.failCount, 0);
    assert.equal(persp.canonical_counts.cannotCheckCount, 4);
    assert.equal(persp.canonical_counts.infoCount, 0);
    assert.equal(persp.executive_summary, fourTab.finalReport.executiveSummary);
    assert(persp.executive_summary.includes('Financial: 1 PASS, 0 FAIL, 1 CANNOT CHECK.'), 'Financial summary matches Tab 1');
    assert(persp.executive_summary.includes('Technical: 2 PASS, 0 FAIL, 1 CANNOT CHECK.'), 'Technical summary excludes Proposal Readiness items (1 CANNOT CHECK, not 3)');
    assert(persp.executive_summary.includes('Others: 2 PASS, 0 FAIL, 0 CANNOT CHECK.'), 'Others summary matches Tab 1');
    assert(persp.executive_summary.includes('Proposal Readiness / Checklist: 0 PASS, 0 FAIL, 2 CANNOT CHECK.'), 'Proposal Readiness items explicitly counted without dropping');
    assert(fourTab.dualEvaluation.corporate_qualification.summary.includes('Technical: 2 PASS, 0 FAIL, 1 CANNOT CHECK.'), 'Tab 3 Corporate Qualification summary agrees on Technical count');
  });

  // 22. Phase D3M.5: Canonical verdict presentation mapping edge cases (INCOMPLETE EXTRACTION -> INCOMPLETE; Corp PASS + Proposal INCOMPLETE != PASS)
  await checkAsync('22. Phase D3M.5: INCOMPLETE EXTRACTION maps to INCOMPLETE and Corporate PASS never substitutes for Overall Verdict', () => {
    const incompleteReport = {
      pipeline: 'vision_c4_generic',
      tender_title: 'Incomplete Extraction Banner Test',
      verdict: 'Cannot determine (Incomplete extraction)',
      canonical_overall_verdict: 'INCOMPLETE EXTRACTION',
      corporate_qualification_status: 'CANNOT_CHECK',
      proposal_readiness_status: 'CANNOT_CHECK',
      completeness_audit: {
        isComplete: false,
        canProduceDefinitiveVerdict: false,
        verdictOverrideReason: 'Page 3 missing from Vision output',
      },
      clauses_breakdown: [
        { criterion_id: 'CRIT_01', clause_no: '1.1', source_page: 1, requirement_type: 'Financial', clause_group: 'qualification_criterion', clause_title: 'Turnover', evaluation_status: 'PASS' },
      ],
    };
    const incPersp = deriveVisionPerspectiveData(incompleteReport, resolveJvSelection('', [], incompleteReport), 'desire');
    assert.equal(incPersp.bannerPresentation.canonicalOverallVerdict, 'INCOMPLETE EXTRACTION');
    assert.equal(incPersp.bannerPresentation.compactOverallVerdictBadge, 'INCOMPLETE', 'INCOMPLETE EXTRACTION must display INCOMPLETE in compact banner badge');
    assert.equal(incPersp.bannerPresentation.bannerVerdictText, 'INCOMPLETE', 'Top banner must display INCOMPLETE where canonical verdict is INCOMPLETE EXTRACTION');
    assert.equal(incPersp.tabScores.desire, 'INCOMPLETE');
    assert.equal(incPersp.bannerPresentation.verdictTone, 'amber');
    assert.equal(incPersp.bannerPresentation.corporateQualificationLabel, 'CANNOT CHECK');
    assert.equal(incPersp.bannerPresentation.proposalReadinessLabel, 'INCOMPLETE');

    // Corporate PASS + Proposal INCOMPLETE must NOT substitute Corporate PASS for Overall Verdict
    const corpPassPropIncompleteReport = {
      pipeline: 'vision_c4_generic',
      tender_title: 'Corp PASS but Proposal Incomplete Test',
      verdict: 'Cannot determine (Proposal submission items pending)',
      overall_verdict: 'QUALIFIED_BUT_PROPOSAL_INCOMPLETE',
      canonical_overall_verdict: 'CANNOT DETERMINE',
      corporate_qualification_status: 'PASS',
      proposal_readiness_status: 'CANNOT_CHECK',
      dual_evaluation: {
        corporate_qualification: { status: 'PASS' },
        proposal_readiness: {
          status: 'CANNOT_CHECK',
          missing_items: [
            'CRIT_08 (p.3): O&M Manager CV — Missing CV',
            'CRIT_08 (p.3): O&M Manager CV — Missing CV',
          ],
        },
        overall_verdict: 'CANNOT DETERMINE',
      },
      clauses_breakdown: [
        { criterion_id: 'CRIT_01', clause_no: '1.1', source_page: 1, requirement_type: 'Financial', clause_group: 'qualification_criterion', clause_title: 'Turnover', evaluation_status: 'PASS' },
        { criterion_id: 'CRIT_08', clause_no: '5.3', source_page: 3, requirement_type: 'Others', clause_group: 'mandatory_submission', clause_title: 'O&M Manager CV', evaluation_status: 'CANNOT CHECK' },
      ],
    };
    const splitPersp = deriveVisionPerspectiveData(corpPassPropIncompleteReport, resolveJvSelection('', [], corpPassPropIncompleteReport), 'desire');
    assert.equal(splitPersp.bannerPresentation.corporateQualificationLabel, 'PASS');
    assert.equal(splitPersp.bannerPresentation.proposalReadinessLabel, 'INCOMPLETE');
    assert.equal(splitPersp.bannerPresentation.canonicalOverallVerdict, 'CANNOT DETERMINE');
    assert.equal(splitPersp.tabScores.desire, 'CANNOT DETERMINE', 'Must NEVER substitute Corporate PASS for Overall Verdict');

    const dedup = deduplicateProposalReadinessItems(
      ['CRIT_08 (p.3): O&M Manager — Missing CV', 'CRIT_08 (5.3, p.3): O&M Manager'],
      [{ criterion_id: 'CRIT_08', clause_number: '5.3', source_page: 3, requirement_summary: 'O&M Manager', evaluation_status: 'CANNOT CHECK' }]
    );
    assert.equal(dedup.length, 1);
    const directBanner = deriveBannerPresentationSummary(corpPassPropIncompleteReport, [], 1);
    assert.equal(directBanner.proposalReadinessLabel, 'INCOMPLETE');
  });

  console.log(`\nSUMMARY: ${passed}/22 Phase D3M.1+D3M.3+D3M.5 AI verification, progress & UI consistency tests passed.`);
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});

