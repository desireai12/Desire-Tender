/**
 * Phase D3L — Criterion-by-Criterion Gemini Vision Results & 4-Tab Check Eligibility Verification Suite (12 Checks)
 *
 * Strictly offline: 0 live Gemini API calls, 0 live DB calls, mocked fetch only.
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
  buildVisionExtractionPrompt,
  reconcileClauses,
  runVisionEligibilityPipeline,
  formatPipelineResponseForLegacyContract,
  reconstructTablesFromVision,
  buildCheckEligibilityFourTabModel,
  applyCriterionReviewAction,
  buildFinalReportMarkdown,
  resolveJvSelection,
  validateEligibilitySubmissionJvConfig,
  DEFAULT_MODELS_CHAIN,
  PERMISSIBLE_FREE_MODELS,
  PAID_ONLY_OR_BLOCKED_MODELS,
  type ExtractedClauseItem,
  type ExtractedTableItem,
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

async function createSyntheticPdfBuffer(pageCount: number): Promise<Buffer> {
  const doc = await PDFDocument.create();
  for (let i = 0; i < pageCount; i++) {
    doc.addPage([595, 842]);
  }
  return Buffer.from(await doc.save());
}

function createSample12RowTable(startPage: number): ExtractedTableItem {
  const rows: any[] = [];
  for (let r = 1; r <= 11; r++) {
    rows.push({
      row_index: r,
      source_page: r > 7 ? startPage + 1 : startPage,
      is_header_row: false,
      is_subtotal_or_total_row: false,
      cells: [
        { value: `W-${r}`, col_span: 1, row_span: 1 },
        { value: `FY 202${r % 5}`, col_span: 1, row_span: 1 },
        { value: String(10 * r), col_span: 1, row_span: 1, unit: 'Cr' },
        { value: 'Audited CA Certificate', col_span: 1, row_span: 1 },
      ],
    });
  }
  rows.push({
    row_index: 12,
    source_page: startPage + 1,
    is_header_row: false,
    is_subtotal_or_total_row: true,
    cells: [
      { value: 'TOTAL', col_span: 2, row_span: 1 },
      { value: '999', col_span: 1, row_span: 1, unit: 'Cr' }, // Intentional mismatch with 660 sum to test cross-check
      { value: 'Verified Total', col_span: 1, row_span: 1 },
    ],
  });

  return {
    table_identifier: 'TBL_FIN_01',
    start_page: startPage,
    end_page: startPage + 1,
    category: 'FINANCIAL',
    title: 'Multi-Year Financial & Project Qualification Table',
    continues_from_previous_page: false,
    continues_to_next_page: false,
    is_multi_page: true,
    header_levels: [
      {
        level: 1,
        cells: [
          { title: 'Item', col_index: 0, col_span: 1, row_span: 2 },
          { title: 'Period & Quantitative Metrics', col_index: 1, col_span: 2, row_span: 1 },
          { title: 'Documentary Proof', col_index: 3, col_span: 1, row_span: 2 },
        ],
      },
      {
        level: 2,
        cells: [
          { title: 'Financial Year', col_index: 1, col_span: 1, row_span: 1 },
          { title: 'Amount (Cr)', col_index: 2, col_span: 1, row_span: 1 },
        ],
      },
    ],
    headers: ['Item', 'Financial Year', 'Amount (Cr)', 'Documentary Proof'],
    rows,
    footnotes: ['All figures in INR Crore; audited UDIN certificate mandatory.'],
    reconstruction_confidence: 0.94,
  };
}

async function main() {
  console.log('\n=== Phase D3L: Unified 4-Tab Check Eligibility Verification Suite ===');

  // Check 1: Radhanpur Golden Benchmark (175 pages accounted, 41 criteria = 4/12/6/19, 23 tables, dual eval, JV ban p.25)
  await checkAsync('1. Radhanpur golden benchmark fidelity & 175-page accounting', async () => {
    const goldenPath = path.resolve(ROOT_DIR, 'golden/radhanpur_41_criteria_master.json');
    assert(fs.existsSync(goldenPath), 'golden/radhanpur_41_criteria_master.json must exist');
    const golden = JSON.parse(fs.readFileSync(goldenPath, 'utf8'));

    assert.equal(golden.total_criteria_count, 41, 'Total Radhanpur golden criteria must be 41');
    assert.equal(golden.total_document_pages, 175, 'Radhanpur source pages must be 175');
    assert.equal(golden.tables.length, 23, 'Radhanpur tables count must be 23');

    const criteriaList: any[] = golden.criteria;
    assert.equal(criteriaList.length, 41);

    const countByCat = (cat: string) => criteriaList.filter((c) => c.audited_category === cat).length;
    assert.equal(countByCat('A. FINANCIAL_ELIGIBILITY'), 4);
    assert.equal(countByCat('B. TECHNICAL_ELIGIBILITY'), 12);
    assert.equal(countByCat('C. OTHER_ELIGIBILITY'), 6);
    const dCount = countByCat('D. BID_SUBMISSION_CHECKLIST');
    const eCount = countByCat('E. CONTRACT_TERMS');
    const fCount = countByCat('F. TECHNICAL_SPECS_AND_SCOPE');
    assert.equal(dCount, 5);
    assert.equal(eCount, 12);
    assert.equal(fCount, 2);
    assert.equal(dCount + eCount + fCount, 19);

    assert.equal(golden.jv_policy?.tender_specific_jv_allowed, false, 'Radhanpur JV policy must prohibit JV');
    assert(String(golden.jv_policy?.source_evidence || '').includes('Page 25'), 'JV policy source must cite Page 25');
    const jvBan = criteriaList.find(
      (c) =>
        Number(c.source_page) === 25 &&
        /joint venture|jv/i.test(`${c.title} ${c.verbatim_quote}`)
    );
    assert(jvBan, 'JV prohibition rule on page 25 must be present in criteria master');

    const detReport = evaluateCompanyForRadhanpur(DESIRE_ENERGY_MASTER);
    for (const id of ['CRIT_15', 'CRIT_16', 'CRIT_17', 'CRIT_18']) {
      const evaluatedCrit = detReport.allCriteria.find((c) => c.id === id);
      assert(evaluatedCrit, `Expected ${id} in deterministic evaluation output`);
      assert.equal(evaluatedCrit.status, 'CANNOT_CHECK', `${id} must evaluate to CANNOT_CHECK`);
    }

    assert.equal(detReport.corporateQualification.financialGroup.status, 'PASS');
    assert.equal(detReport.corporateQualification.technicalGroup.status, 'CANNOT_CHECK');
    assert.equal(detReport.corporateQualification.otherGroup.status, 'PASS');
    assert.equal(detReport.corporateQualification.status, 'CANNOT_CHECK');
    assert.equal(detReport.proposalReadiness.status, 'INCOMPLETE');
    assert.equal(detReport.overallVerdict, 'CANNOT_DETERMINE');

    const pdf175 = await createSyntheticPdfBuffer(175);
    const triage = await triagePdfPages(pdf175);
    assert.equal(triage.totalPages, 175);
    assert.equal(triage.skippedPagesCount, 0);
    assert.equal(triage.pages.length, 175);

    const evalMap = new Map(detReport.allCriteria.map((c) => [c.id, c]));
    const legacyFromGolden = {
      tender_id: golden.tender_id || 'radhanpur-golden',
      tender_title: golden.tender_title,
      pipeline_engine: 'VISION_ELIGIBILITY_V2',
      verdict: detReport.overallVerdictText,
      canonical_overall_verdict: detReport.overallVerdict,
      corporate_qualification_status: detReport.corporateQualification.status,
      proposal_readiness_status: detReport.proposalReadiness.status,
      dual_evaluation: {
        corporate_qualification: {
          status: detReport.corporateQualification.status,
          summary: detReport.corporateQualification.verdictSummary,
          financial_status: detReport.corporateQualification.financialGroup.status,
          technical_status: detReport.corporateQualification.technicalGroup.status,
          others_status: detReport.corporateQualification.otherGroup.status,
        },
        proposal_readiness: {
          status: detReport.proposalReadiness.status,
          summary: detReport.proposalReadiness.verdictSummary,
          missing_items: detReport.proposalReadiness.missingItems,
        },
        overall_verdict: detReport.overallVerdict,
      },
      clauses_breakdown: criteriaList.map((c) => {
        const evalItem = evalMap.get(c.criterion_id);
        const rawStatus = evalItem?.status || 'CANNOT_CHECK';
        return {
          criterion_id: c.criterion_id,
          clause_no: c.clause_number,
          clause_title: c.title,
          audited_category: c.audited_category,
          requirement_type:
            c.audited_category === 'A. FINANCIAL_ELIGIBILITY'
              ? 'Financial'
              : c.audited_category === 'B. TECHNICAL_ELIGIBILITY'
                ? 'Technical'
                : c.audited_category === 'C. OTHER_ELIGIBILITY'
                  ? 'Others'
                  : 'Technical Specs & Scope',
          materiality: c.materiality || 'MANDATORY',
          page_ref: `Page ${c.source_page}`,
          source_page: c.source_page,
          tender_requirement: c.title,
          verbatim_quote: c.verbatim_quote,
          parameter_key: c.parameter_key,
          required_value: c.title,
          extracted_value: c.extracted_numeric_value ?? null,
          extracted_unit: c.extracted_unit ?? null,
          evaluation_status: rawStatus === 'CANNOT_CHECK' ? 'CANNOT CHECK' : rawStatus,
          verification_status: c.evidence_state || 'VERIFIED',
          company_evidence_refs: [],
          explanation: evalItem?.actualAchieved || c.verification_notes || '',
          missing_evidence: evalItem?.missingField || '',
        };
      }),
      reconstructed_tables: (golden.tables as any[]).map((t, idx) => ({
        table_identifier: `GOLDEN_TBL_${t.table_index || idx + 1}`,
        table_index: t.table_index || idx + 1,
        title: t.title,
        start_page: t.start_page,
        end_page: t.end_page,
        category: t.category,
        flat_headers: t.headers || [],
        rows: t.rows || [],
        footnotes: t.footnotes || [],
      })),
    };
    const model = buildCheckEligibilityFourTabModel(
      legacyFromGolden,
      null,
      resolveJvSelection('', [], legacyFromGolden)
    );
    assert.equal(model.counts.total, 41);
    assert.equal(model.counts.financial, 4);
    assert.equal(model.counts.technical, 12);
    assert.equal(model.counts.others, 6);
    assert.equal(model.counts.checklistTermsScope, 19);
    assert.equal(model.tables.length, 23);
    assert.equal(model.dualEvaluation.corporate_qualification.financial_status, 'PASS');
    assert.equal(model.dualEvaluation.corporate_qualification.technical_status, 'CANNOT CHECK');
    assert.equal(model.dualEvaluation.corporate_qualification.others_status, 'PASS');
    assert.equal(model.dualEvaluation.corporate_qualification.status, 'CANNOT CHECK');
    assert.equal(model.dualEvaluation.proposal_readiness.status, 'INCOMPLETE');
    assert.equal(model.dualEvaluation.overall_verdict, 'CANNOT DETERMINE');
  });

  // Check 2: Prompt includes required_period / reference_period / measurement_conditions & reconcileClauses deduplication
  await checkAsync('2. Vision prompt schema fields & reconcileClauses duplicate removal', async () => {
    const prompt = buildVisionExtractionPrompt([1, 2, 3]);
    assert(prompt.includes('required_period'), 'Prompt must instruct extraction of required_period');
    assert(prompt.includes('reference_period'), 'Prompt must instruct extraction of reference_period');
    assert(prompt.includes('measurement_conditions'), 'Prompt must instruct extraction of measurement_conditions');
    assert(prompt.includes('materiality'), 'Prompt must classify materiality');

    const baseClause: ExtractedClauseItem = {
      criterion_type: 'FINANCIAL',
      clause_number: '3.2.1',
      source_page: 10,
      summary: 'Minimum Average Annual Turnover of Rs. 20 Cr over last 3 FYs',
      verbatim_quote: 'Average Annual Financial Turnover during last 3 years ending 31st March shall be at least Rs. 20.00 Crore.',
      parameter_key: 'ANNUAL_TURNOVER_CR',
      extracted_numeric_value: 20,
      extracted_unit: 'Cr',
      confidence: 0.95,
      materiality: 'MANDATORY',
      alternative_group_id: null,
      required_period: 'Last 3 Financial Years',
      reference_period: 'FY 2022-25',
      measurement_conditions: 'Ending 31st March 2025',
    };
    const crossSectionDup: ExtractedClauseItem = {
      ...baseClause,
      source_page: 28,
    };
    const distinctTechnicalClause: ExtractedClauseItem = {
      ...baseClause,
      criterion_type: 'TECHNICAL',
      clause_number: '4.1.2',
      source_page: 12,
      summary: 'Minimum 1 similar rural water supply O&M work of Rs. 15 Cr',
      verbatim_quote: 'Executed at least one similar rural water supply O&M work costing Rs. 15.00 Crore.',
      parameter_key: 'SIMILAR_WORK_VALUE_CR',
      extracted_numeric_value: 15,
    };

    const reconciled = reconcileClauses([baseClause], [crossSectionDup, distinctTechnicalClause]);
    assert.equal(reconciled.length, 2, 'Cross-section identical duplicate should be deduplicated while preserving distinct criteria');
    assert.equal(reconciled[0].clause_number, '3.2.1');
    assert.equal(reconciled[1].clause_number, '4.1.2');
  });

  // Check 3: Offline runVisionEligibilityPipeline + formatPipelineResponseForLegacyContract emits full tables, dual_eval & markdown
  await checkAsync('3. Offline Vision pipeline -> full legacy contract payload (untruncated tables & dual evaluation)', async () => {
    const pdfBuf = await createSyntheticPdfBuffer(2);
    const p1Text = 'Minimum Average Annual Turnover during last 3 financial years should be at least Rs. 10.00 Crore.';
    const p2Text = 'Joint Venture is allowed. Submit notarized affidavit and checklist Annexure-A.';

    const sampleTable = createSample12RowTable(1);

    const fakeVisionPayload = {
      pages_processed: [
        {
          page_number: 1,
          is_scanned_or_degraded: false,
          detected_category: 'FINANCIAL',
          has_tables: true,
          has_qualification_criteria: true,
        },
        {
          page_number: 2,
          is_scanned_or_degraded: false,
          detected_category: 'OTHERS',
          has_tables: true,
          has_qualification_criteria: true,
        },
      ],
      structural_anchors: [{ anchor_type: 'QUALIFICATION_CRITERIA', anchor_name: 'Eligibility', page_number: 1, confidence: 0.9 }],
      structured_tables: [sampleTable],
      extracted_clauses: [
        {
          criterion_type: 'FINANCIAL',
          taxonomy_group: 'FINANCIAL',
          clause_number: 'ITB 4.2',
          source_page: 1,
          summary: 'Average Annual Turnover >= Rs. 10 Crore',
          verbatim_quote: p1Text,
          parameter_key: 'ANNUAL_TURNOVER_CR',
          extracted_numeric_value: 10,
          extracted_unit: 'Cr',
          confidence: 0.98,
          materiality: 'MANDATORY',
          required_period: 'Last 3 Financial Years',
          reference_period: 'Last 3 FYs',
          measurement_conditions: 'CA Certified Audited Turnover',
        },
        {
          criterion_type: 'OTHERS',
          taxonomy_group: 'BID_SUBMISSION',
          clause_number: 'NIT 9.1',
          source_page: 2,
          summary: 'Submit notarized affidavit and Annexure-A',
          verbatim_quote: p2Text,
          parameter_key: 'SUBMISSION_ANNEXURE_A',
          confidence: 0.92,
          materiality: 'MANDATORY',
        },
      ],
    };

    const origFetch = globalThis.fetch;
    process.env.GEMINI_API_KEY = 'AIzaFakeTestKeyOnlyForOfflineUnitCheck123456';
    globalThis.fetch = (async () => ({
      ok: true,
      status: 200,
      json: async () => ({
        candidates: [{ content: { parts: [{ text: JSON.stringify(fakeVisionPayload) }] } }],
        usageMetadata: { promptTokenCount: 100, candidatesTokenCount: 200, totalTokenCount: 300 },
      }),
    })) as any;

    try {
      const result = await runVisionEligibilityPipeline(pdfBuf, {
        filename: 'synthetic_d3l_test.pdf',
        tenderTitle: 'Synthetic Rural Water Supply Tender',
        geminiApiKey: 'AIzaFakeTestKeyOnlyForOfflineUnitCheck123456',
        developerApiProjectTier: 'FREE',
        pageTexts: [
          { pageNumber: 1, text: p1Text },
          { pageNumber: 2, text: p2Text },
        ],
        disableHistoricalHints: true,
      });

      const formatted = formatPipelineResponseForLegacyContract(result, {
        tenderId: 'synthetic-d3l-01',
        filename: 'synthetic_d3l_test.pdf',
        projectCategory: 'RHDS',
      });
      const rpt = formatted.report;
      assert.equal(rpt.pipeline, 'vision_c4_generic');
      assert(rpt.reconstructed_tables.length >= 1, 'Must emit reconstructed_tables');
      assert.equal(rpt.reconstructed_tables[0].rows.length, 12, 'Must preserve all 12 table rows without truncation');
      assert(rpt.dual_evaluation, 'Must emit dual_evaluation object');
      assert(typeof rpt.markdown_report === 'string' && rpt.markdown_report.includes('Overall Verdict'));
      assert(rpt.clauses_breakdown.length >= 2);
      for (const c of rpt.clauses_breakdown) {
        assert(c.clause_no, 'Every breakdown row must carry source clause number');
        assert(c.page_ref, 'Every breakdown row must carry source page reference');
        assert(c.audited_category, 'Every breakdown row must carry audited_category');
        assert(c.measurement_conditions !== undefined, 'Every breakdown row must carry measurement_conditions');
      }
    } finally {
      globalThis.fetch = origFetch;
      delete process.env.GEMINI_API_KEY;
    }
  });

  // Check 4: buildCheckEligibilityFourTabModel enforces strict ordering (Financial -> Technical -> Others -> Checklist) & all 14 fields
  await checkAsync('4. 4-tab view model populates all 14 criterion fields in strict Financial -> Technical -> Others order', () => {
    const mixedReport = {
      tender_id: 'T-ORDER',
      tender_title: 'Ordering Verification Tender',
      pipeline_engine: 'VISION_ELIGIBILITY_V2',
      clauses_breakdown: [
        {
          criterion_id: 'C4',
          clause_no: 'CT-1',
          page_ref: 'Page 40',
          requirement_type: 'Contract Terms',
          clause_title: 'Defect Liability Period 24 months',
          materiality: 'CONTRACT_TERM',
          tender_requirement: 'Defect Liability Period shall be 24 months',
          verbatim_quote: 'Defect Liability Period shall be 24 months from completion.',
          parameter_key: 'DLP_MONTHS',
          extracted_value: 24,
          extracted_unit: 'Months',
          measurement_conditions: 'Post-completion',
          evaluation_status: 'INFO',
          verification_status: 'VERIFIED',
          desire_value: '24 Months acknowledged',
        },
        {
          criterion_id: 'C3',
          clause_no: 'OT-1',
          page_ref: 'Page 14',
          requirement_type: 'Others',
          clause_title: 'Class-A Electrical & Civil Registration',
          materiality: 'MANDATORY_ELIGIBILITY',
          tender_requirement: 'Valid Class-AA/A contractor registration',
          verbatim_quote: 'Bidder must possess valid Class AA registration.',
          parameter_key: 'CONTRACTOR_CLASS',
          evaluation_status: 'PASS',
          verification_status: 'VERIFIED',
          desire_value: 'Class AA verified',
          company_evidence_refs: [
            {
              sourceDocument: 'Desire PWD Registration.pdf',
              sourcePageOrRef: 'p.1',
              verificationStatus: 'VERIFIED',
              fieldKey: 'registrations.pwd',
              fieldValueSummary: 'Class AA',
            },
          ],
        },
        {
          criterion_id: 'C2',
          clause_no: 'TECH-1',
          page_ref: 'Page 8',
          requirement_type: 'Technical',
          clause_title: 'O&M Manpower & SCADA Telemetry Experience',
          materiality: 'MANDATORY_ELIGIBILITY',
          tender_requirement: '10 years O&M experience with RTU SCADA',
          verbatim_quote: 'Minimum 10 years SCADA O&M experience required.',
          parameter_key: 'SCADA_EXPERIENCE_YEARS',
          evaluation_status: 'CANNOT CHECK',
          verification_status: 'NEEDS_REVIEW',
          missing_evidence: 'SCADA tenure record not uploaded in Verified Company Knowledge.',
        },
        {
          criterion_id: 'C1',
          clause_no: 'FIN-1',
          page_ref: 'Page 4',
          requirement_type: 'Financial',
          clause_title: 'Average Annual Turnover',
          materiality: 'MANDATORY_ELIGIBILITY',
          tender_requirement: 'Rs. 25 Cr avg annual turnover',
          verbatim_quote: 'Minimum average annual turnover Rs. 25.00 Crore.',
          parameter_key: 'ANNUAL_TURNOVER_CR',
          extracted_value: 25,
          extracted_unit: 'Cr',
          required_period: 'Last 3 FYs',
          reference_period: 'FY 2022-25',
          evaluation_status: 'PASS',
          verification_status: 'VERIFIED',
          desire_value: 'Rs. 136.12 Cr',
        },
      ],
      reconstructed_tables: [],
    };

    const model = buildCheckEligibilityFourTabModel(
      mixedReport,
      null,
      resolveJvSelection('', [], mixedReport)
    );
    assert.deepEqual(
      model.criteria.map((c) => c.category),
      ['Financial', 'Technical', 'Others', 'Checklist / Terms / Scope']
    );

    const requiredStringOrPresentFields = [
      'criterion_id',
      'clause_number',
      'category',
      'audited_category',
      'materiality',
      'requirement_summary',
      'verbatim_quote',
      'parameter_key',
      'measurement_conditions',
      'company_evidence_summary',
      'verification_status',
      'review_status',
      'evaluation_status',
      'missing_evidence_or_explanation',
    ] as const;

    for (const item of model.criteria) {
      for (const k of requiredStringOrPresentFields) {
        assert(item[k] !== undefined && String(item[k]).length > 0, `Field ${k} must be populated on ${item.criterion_id}`);
      }
      assert(item.source_page !== null, `source_page must be populated on ${item.criterion_id}`);
    }
    assert(model.criteria[1].missing_evidence_or_explanation.includes('SCADA tenure'));
    assert.equal(model.criteria[2].evidence_sources[0], 'Desire PWD Registration.pdf [p.1] — VERIFIED');
  });

  // Check 5: Reconstructed Tables preserve multi-level headers, spans, units, continuation & financial mismatch warning
  await checkAsync('5. Reconstructed tables preserve multi-level headers, spans, 12 rows & arithmetic mismatch warning', () => {
    const tbl12 = createSample12RowTable(5);
    const reconstructed = reconstructTablesFromVision([
      {
        ...tbl12,
        continues_from_previous_page: true,
      },
    ]);
    const report = {
      tender_title: 'Table Test',
      reconstructed_tables: reconstructed,
      clauses_breakdown: [],
    };

    const model = buildCheckEligibilityFourTabModel(report, null, resolveJvSelection('', [], report));
    assert.equal(model.tables.length, 1);
    const t = model.tables[0];
    assert.equal(t.rows.length, 12, 'All 12 rows must be preserved without truncation');
    assert.equal(t.header_levels.length, 2, 'Both multi-level header rows must be preserved');
    assert.equal(t.header_levels[0].headers[1].colSpan, 2);
    assert.equal(t.header_levels[0].headers[0].rowSpan, 2);
    assert.equal(t.continues_from_previous_page, true);
    assert.equal(t.rows[11].isSubtotalOrTotalRow, true);
    assert.equal(t.rows[11].cells[0].colSpan, 2);
    assert(t.financial_total_checks.length >= 1, 'Financial total cross-check must inspect total row');
    assert.equal(t.financial_total_checks[0].matches, false, 'Declared 999 vs 660 sum must flag mismatch');
  });

  // Check 6: Dual evaluation separates Corporate Qualification and Proposal Readiness (never merged % score)
  await checkAsync('6. Dual evaluation keeps Corporate Qualification & Proposal Readiness strictly separate', () => {
    const report = {
      tender_title: 'Dual Eval Separation Test',
      pipeline_engine: 'VISION_ELIGIBILITY_V2',
      clauses_breakdown: [
        {
          criterion_id: 'FIN_1',
          clause_no: '1.1',
          page_ref: 'Page 2',
          requirement_type: 'Financial',
          clause_title: 'Turnover',
          materiality: 'MANDATORY_ELIGIBILITY',
          evaluation_status: 'PASS',
        },
        {
          criterion_id: 'TECH_1',
          clause_no: '2.1',
          page_ref: 'Page 5',
          requirement_type: 'Technical',
          clause_title: 'Work Experience',
          materiality: 'MANDATORY_ELIGIBILITY',
          evaluation_status: 'PASS',
        },
        {
          criterion_id: 'OTH_1',
          clause_no: '3.1',
          page_ref: 'Page 6',
          requirement_type: 'Others',
          clause_title: 'GST Registration',
          materiality: 'MANDATORY_ELIGIBILITY',
          evaluation_status: 'PASS',
        },
        {
          criterion_id: 'CHK_1',
          clause_no: '4.1',
          page_ref: 'Page 18',
          requirement_type: 'Checklist',
          clause_title: 'Signed Undertaking Annexure-B',
          materiality: 'BID_SUBMISSION_CHECKLIST',
          evaluation_status: 'CANNOT CHECK',
        },
      ],
    };
    const model = buildCheckEligibilityFourTabModel(report, null, resolveJvSelection('', [], report));
    assert.equal(model.dualEvaluation.corporate_qualification.status, 'PASS');
    assert.equal(model.dualEvaluation.proposal_readiness.status, 'INCOMPLETE');
    assert.equal(model.dualEvaluation.proposal_readiness.missing_items.length, 1);
    assert.equal(model.dualEvaluation.overall_verdict, 'CANNOT DETERMINE');
    const md = buildFinalReportMarkdown(report, model);
    assert(md.includes('**Corporate Qualification:** PASS'));
    assert(md.includes('**Proposal Readiness:** INCOMPLETE'));
    assert(!/\bScore:\s*\d+%/.test(md), 'Never reduce evaluation to a single merged % score');
  });

  // Check 7: Incomplete extraction overrides overall_verdict to INCOMPLETE EXTRACTION
  await checkAsync('7. Incomplete extraction blocks eligible verdict and outputs INCOMPLETE EXTRACTION', () => {
    const report = {
      tender_title: 'Incomplete Extraction Test',
      pipeline_engine: 'VISION_ELIGIBILITY_V2',
      completeness_audit: {
        isComplete: false,
        canProduceDefinitiveVerdict: false,
        verdictOverrideReason: 'Page 14 failed Vision OCR extraction',
      },
      clauses_breakdown: [
        {
          criterion_id: 'FIN_1',
          clause_no: '1.1',
          page_ref: 'Page 2',
          requirement_type: 'Financial',
          clause_title: 'Turnover',
          evaluation_status: 'PASS',
        },
        {
          criterion_id: 'TECH_1',
          clause_no: '2.1',
          page_ref: 'Page 3',
          requirement_type: 'Technical',
          clause_title: 'Work Experience',
          evaluation_status: 'PASS',
        },
      ],
    };
    const model = buildCheckEligibilityFourTabModel(report, null, resolveJvSelection('', [], report));
    assert(model.dualEvaluation.completeness_warnings.length > 0);
    assert.equal(model.dualEvaluation.overall_verdict, 'INCOMPLETE EXTRACTION');
    assert.notEqual(model.dualEvaluation.overall_verdict, 'ELIGIBLE');
  });

  // Check 8: Reviewer workflow Approve / Edit / Reject never fabricates evidence or overrides FAIL/CANNOT CHECK to PASS
  await checkAsync('8. Reviewer actions (Approve / Edit / Reject) never fabricate evidence or override status to PASS', () => {
    const report = {
      tender_title: 'Reviewer Guardrail Test',
      clauses_breakdown: [
        {
          criterion_id: 'CRIT_X',
          clause_no: '5.3',
          page_ref: 'Page 11',
          requirement_type: 'Technical',
          clause_title: 'SCADA Capacity Threshold',
          tender_requirement: '50 MLD SCADA plant',
          extracted_value: 50,
          extracted_unit: 'MLD',
          evaluation_status: 'CANNOT CHECK',
          verification_status: 'NEEDS_REVIEW',
        },
      ],
    };
    const model = buildCheckEligibilityFourTabModel(report, null, resolveJvSelection('', [], report));
    const orig = model.criteria[0];

    const approved = applyCriterionReviewAction(orig, { type: 'APPROVE', reason: 'Confirmed quote exists' });
    assert.equal(approved.review_status, 'APPROVED');
    assert.equal(approved.evaluation_status, 'CANNOT CHECK', 'Approve must NEVER flip CANNOT CHECK to PASS');
    assert.deepEqual(approved.company_evidence_refs, [], 'Approve must NEVER fabricate evidence refs');

    const edited = applyCriterionReviewAction(orig, {
      type: 'EDIT',
      editedValue: '60',
      editedUnit: 'MLD',
      reason: 'Typo in unit extraction',
    });
    assert.equal(edited.review_status, 'EDITED');
    assert.equal(edited.extracted_value, 60);
    assert.equal(edited.edited_value, '60');
    assert.equal(edited.evaluation_status, 'CANNOT CHECK', 'Edit must NEVER flip CANNOT CHECK to PASS');
    assert.deepEqual(edited.company_evidence_refs, []);

    const rejected = applyCriterionReviewAction(orig, { type: 'REJECT', reason: 'Duplicate table footnote' });
    assert.equal(rejected.review_status, 'REJECTED');
    assert.equal(rejected.evaluation_status, 'CANNOT CHECK');
  });

  // Check 9: Desire Alone default, Select JV Partner ('') default, and With JV explicit validation remain intact
  await checkAsync('9. JV dropdown default ("Select JV Partner", "") and With JV validation remain enforced', () => {
    const validStandalone = validateEligibilitySubmissionJvConfig('desire_alone', '');
    assert.equal(validStandalone.valid, true);
    assert.equal(validStandalone.jvMode, 'desire_alone');
    assert.equal(validStandalone.effectiveJvPartnerId, '');

    const missingPartner = validateEligibilitySubmissionJvConfig('with_jv', '');
    assert.equal(missingPartner.valid, false, 'With JV with empty partner must be rejected');

    const uiSrc = fs.readFileSync(
      path.resolve(ROOT_DIR, 'apps/web/src/components/EligibilityChecker.tsx'),
      'utf8'
    );
    assert(uiSrc.includes("useState<string>('')"));
    assert(uiSrc.includes('<option value="">Select JV Partner</option>'));
    assert(uiSrc.includes("useState<EvaluationJvMode>('desire_alone')"));
  });

  // Check 10: Single Check Eligibility navigation item & EligibilityResultTabs integration
  await checkAsync('10. Single Check Eligibility nav preserved, no Phase 4 UI, EligibilityResultTabs mounted', () => {
    const sidebarSrc = fs.readFileSync(
      path.resolve(ROOT_DIR, 'apps/web/src/components/Sidebar.tsx'),
      'utf8'
    );
    assert(!sidebarSrc.includes('Tender Eligibility (Phase 4)'), 'Sidebar must not contain Tender Eligibility (Phase 4)');
    assert(sidebarSrc.includes('Check Eligibility'), 'Sidebar must contain Check Eligibility');

    const pageSrc = fs.readFileSync(
      path.resolve(ROOT_DIR, 'apps/web/src/app/page.tsx'),
      'utf8'
    );
    assert(!pageSrc.includes('Tender Eligibility (Phase 4)'));

    const checkerSrc = fs.readFileSync(
      path.resolve(ROOT_DIR, 'apps/web/src/components/EligibilityChecker.tsx'),
      'utf8'
    );
    assert(checkerSrc.includes("import { EligibilityResultTabs } from './EligibilityResultTabs';"));
    assert(checkerSrc.includes('<EligibilityResultTabs'));
  });

  // Check 11: Zero-cost Gemini 3 safeguards remain untouched
  await checkAsync('11. Gemini 3 free-tier model chain and UNKNOWN billing tier default preserved', () => {
    assert.equal(ELIGIBILITY_CONFIG.models.developerApiProjectTierDefault, 'UNKNOWN');
    assert.deepEqual(ELIGIBILITY_CONFIG.models.allowed, ['gemini-3.8-flash', 'gemini-3.5-flash-lite']);
    assert.deepEqual(DEFAULT_MODELS_CHAIN, ['gemini-3.8-flash', 'gemini-3.5-flash-lite']);
    assert(PERMISSIBLE_FREE_MODELS.has('gemini-3.8-flash'));
    assert(PERMISSIBLE_FREE_MODELS.has('gemini-3.5-flash-lite'));
    assert(PAID_ONLY_OR_BLOCKED_MODELS.has('gemini-2.5-pro'));
  });

  // Check 12: Protected core & BOQ/SOR files exist intact and untouched by D3L tab component
  await checkAsync('12. Protected files & golden benchmark integrity preserved', () => {
    const protectedPaths = [
      'apps/web/src/lib/new-eligibility/evaluator.ts',
      'apps/web/src/lib/new-eligibility/companyMaster.ts',
      'apps/web/src/lib/new-eligibility/reportRenderer.ts',
      'golden/radhanpur_41_criteria_master.json',
    ];
    for (const rel of protectedPaths) {
      const full = path.resolve(ROOT_DIR, rel);
      assert(fs.existsSync(full), `Protected file missing: ${rel}`);
      assert(fs.statSync(full).size > 100, `Protected file unexpectedly small: ${rel}`);
    }
    const evaluatorSrc = fs.readFileSync(
      path.resolve(ROOT_DIR, 'apps/web/src/lib/new-eligibility/evaluator.ts'),
      'utf8'
    );
    assert(!evaluatorSrc.includes('EligibilityResultTabs'), 'evaluator.ts must remain clean');
  });

  console.log(`\nSUMMARY: ${passed}/12 Phase D3L verification tests passed.`);
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});

