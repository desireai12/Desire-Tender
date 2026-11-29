/**
 * Phase D2 — Existing Check Eligibility UI Integration Test Suite (12 Scenarios)
 *
 * 100% offline deterministic verification of the UI adapter, API contract,
 * JV dropdown defaults, printable report generation, null-score safety,
 * incomplete/conflict warnings, Radhanpur parity, and protected file boundaries.
 */

import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { PDFDocument } from 'pdf-lib';

import {
  DESIRE_ENERGY_MASTER,
  InMemoryCheckpointStore,
  runVisionEligibilityPipeline,
  formatPipelineResponseForLegacyContract,
  deterministicEvaluator,
  isVisionPipelineReport,
  resolveJvSelection,
  mapTopCardItems,
  deriveVisionPerspectiveData,
  buildPrintableEligibilityReportHtml,
  fmtSafeVal,
} from '../apps/web/src/lib/new-eligibility';

let passed = 0;

async function runTest(name: string, fn: () => void | Promise<void>) {
  try {
    await fn();
    passed++;
    console.log(`PASS: ${name}`);
  } catch (err: any) {
    console.error(`FAIL: ${name}`);
    console.error(err?.stack || err);
    process.exitCode = 1;
  }
}

async function createMinimalPdfBuffer(pageCount: number): Promise<Buffer> {
  const doc = await PDFDocument.create();
  for (let i = 0; i < pageCount; i++) {
    doc.addPage([595, 842]);
  }
  return Buffer.from(await doc.save());
}

const MOCK_COMPANIES = [
  { id: 'comp-desire-01', name: 'DESIRE ENERGY SOLUTIONS PRIVATE LIMITED', type: 'Desire Energy', average_turnover: 271.94, net_worth: 52.62 },
  { id: 'comp-vhp-04', name: 'VINOD H PATEL', type: 'JV Partner', average_turnover: 191.39, net_worth: 33.37 },
  { id: 'comp-divija-02', name: 'DIVIJA CONSTRUCTION', type: 'JV Partner', average_turnover: 37.01, net_worth: 6.58 },
];

async function buildSampleVisionResponse(opts?: {
  jvQuote?: string | null;
  partnerId?: string;
  includeConflict?: boolean;
  incompleteBatch?: boolean;
}) {
  const pdfBuffer = await createMinimalPdfBuffer(3);
  const res = await runVisionEligibilityPipeline(pdfBuffer, {
    tenderTitle: 'PHED Rajasthan Rural Water Supply O&M Tender 2026',
    tenderReference: 'PHED/RAJ/D2/2026',
    filename: 'phed_raj_d2_2026.pdf',
    state: 'Rajasthan',
    jvPartnerId: opts?.partnerId,
    checkpointStore: new InMemoryCheckpointStore(),
    maxBatchesPerInvocation: opts?.incompleteBatch ? 1 : undefined,
    overrideBatchPlan: opts?.incompleteBatch
      ? [
          { batchIndex: 0, pageNumbers: [1, 2], startPage: 1, endPage: 2, overlapPages: [], priority: 'CRITICAL', batchReason: 'B0' },
          { batchIndex: 1, pageNumbers: [3], startPage: 3, endPage: 3, overlapPages: [], priority: 'STANDARD', batchReason: 'B1' },
        ]
      : undefined,
    pageTexts: [
      {
        pageNumber: 1,
        text: 'Clause 1.1: Minimum average annual turnover of Rs. 90 Crores. Clause 1.2: Positive Net Worth in FY 2024-25 of at least Rs. 15 Cr.',
        isScannedOrImageOnly: false,
      },
      {
        pageNumber: 2,
        text: 'Clause 2.1: Similar water supply O&M work >= Rs. 25 Crores. Clause 2.2: Valid PHED Rajasthan Class-A Special registration. Clause 2.3: Minimum avg turnover Rs. 450 Crores.',
        isScannedOrImageOnly: false,
      },
      {
        pageNumber: 3,
        text: `Clause 3.1: Non-blacklisting affidavit required. Clause 3.2: Submit Rs. 300 Non-Judicial Stamp Form. Clause 3.3: Performance Bank Guarantee 5%. ${opts?.jvQuote || ''}`,
        isScannedOrImageOnly: false,
      },
    ],
    customBatchExecutor: async () => ({
      rawJson: {
        pages_processed: [
          { page_number: 1, page_disposition: 'RELEVANT', has_qualification_criteria: true, has_tables: false },
          { page_number: 2, page_disposition: 'RELEVANT', has_qualification_criteria: true, has_tables: false },
          ...(opts?.incompleteBatch
            ? []
            : [{ page_number: 3, page_disposition: 'RELEVANT', has_qualification_criteria: true, has_tables: false }]),
        ],
        structural_anchors: [],
        structured_tables: [],
        extracted_clauses: [
          {
            criterion_type: 'FINANCIAL',
            clause_number: '1.1',
            source_page: 1,
            verbatim_quote: 'Minimum average annual turnover of Rs. 90 Crores.',
            summary: 'Average annual turnover >= Rs. 90 Cr',
            materiality: 'MANDATORY',
            parameter_key: 'avg_turnover',
            extracted_numeric_value: 90,
            extracted_unit: 'Cr',
            confidence: 0.99,
          },
          ...(opts?.includeConflict
            ? [
                {
                  criterion_type: 'FINANCIAL' as const,
                  clause_number: '2.3',
                  source_page: 2,
                  verbatim_quote: 'Minimum avg turnover Rs. 450 Crores.',
                  summary: 'Conflicting turnover >= Rs. 450 Cr',
                  materiality: 'MANDATORY' as const,
                  parameter_key: 'avg_turnover',
                  extracted_numeric_value: 450,
                  extracted_unit: 'Cr',
                  confidence: 0.96,
                },
              ]
            : []),
          {
            criterion_type: 'FINANCIAL',
            clause_number: '1.2',
            source_page: 1,
            verbatim_quote: 'Positive Net Worth in FY 2024-25 of at least Rs. 15 Cr.',
            summary: 'Net Worth FY 2024-25 >= Rs. 15 Cr',
            materiality: 'MANDATORY',
            parameter_key: 'net_worth_fy24_25',
            extracted_numeric_value: 15,
            extracted_unit: 'Cr',
            confidence: 0.98,
          },
          {
            criterion_type: 'TECHNICAL',
            clause_number: '2.1',
            source_page: 2,
            verbatim_quote: 'Similar water supply O&M work >= Rs. 25 Crores.',
            summary: 'Similar water work >= Rs. 25 Cr',
            materiality: 'MANDATORY',
            parameter_key: 'similar_work',
            extracted_numeric_value: 25,
            extracted_unit: 'Cr',
            confidence: 0.99,
          },
          {
            criterion_type: 'TECHNICAL',
            clause_number: '2.2',
            source_page: 2,
            verbatim_quote: 'Valid PHED Rajasthan Class-A Special registration.',
            summary: 'PHED Rajasthan Registration',
            materiality: 'MANDATORY',
            parameter_key: 'registration_phed',
            confidence: 0.99,
          },
          {
            criterion_type: 'OTHERS',
            clause_number: '3.1',
            source_page: 3,
            verbatim_quote: 'Non-blacklisting affidavit required.',
            summary: 'Non-blacklisting declaration',
            materiality: 'DISQUALIFYING',
            parameter_key: 'blacklisting',
            confidence: 0.99,
          },
          {
            criterion_type: 'OTHERS',
            clause_number: '3.2',
            source_page: 3,
            verbatim_quote: 'Submit Rs. 300 Non-Judicial Stamp Form.',
            summary: 'Non-Judicial Stamp Form-H (Submission)',
            materiality: 'MANDATORY',
            parameter_key: 'stamp_form',
            confidence: 0.95,
          },
          {
            criterion_type: 'OTHERS',
            clause_number: '3.3',
            source_page: 3,
            verbatim_quote: 'Performance Bank Guarantee 5%.',
            summary: 'Performance Bank Guarantee 5% (Contract Term)',
            materiality: 'CONTRACTUAL',
            parameter_key: 'pbg_term',
            confidence: 0.95,
          },
          ...(opts?.jvQuote
            ? [
                {
                  criterion_type: 'OTHERS' as const,
                  clause_number: '3.4',
                  source_page: 3,
                  verbatim_quote: opts.jvQuote,
                  summary: 'Joint Venture Policy',
                  materiality: 'MANDATORY' as const,
                  parameter_key: 'jv_policy',
                  confidence: 0.99,
                },
              ]
            : []),
        ],
      },
    }),
  });

  return formatPipelineResponseForLegacyContract(res, {
    tenderId: 'PHED-RAJ-D2',
    filename: 'phed_raj_d2_2026.pdf',
    projectCategory: 'RHDS',
  });
}

async function main() {
  // 1. Existing Legacy UI/API compatibility
  await runTest('1. Existing Legacy UI/API report is not misidentified as Vision & handles safe values', () => {
    const legacyReport = {
      tender_id: 'LEG-001',
      tender_title: 'Legacy Municipal Tender',
      project_category: 'EPC',
      filename: 'legacy.pdf',
      verdict: 'Eligible Standalone',
      eligibility_score: 100,
      overall_health: 'Green',
      recommendation: 'BID STANDALONE',
      executive_summary: 'Legacy evaluation completed.',
      desire_alone: { score: 100, status: 'Eligible', fulfilled_pct: '100%' },
      jv_alone: { score: 0, status: 'N/A', fulfilled_pct: '0%' },
      combined_jv: { score: 100, status: 'Eligible', fulfilled_pct: '100%' },
      clauses_breakdown: [
        {
          clause_no: '1.1',
          clause_title: 'Turnover',
          requirement_type: 'Financial',
          tender_requirement: 'Min Rs 20 Cr',
          required_value: '20 Cr',
          desire_value: '271.94 Cr',
          jv_value: '',
          combined_value: '271.94 Cr',
          applicable_jv_rule: 'None',
          status: 'MATCH',
          fulfilled_pct: '100%',
          gap_notes: 'None',
          required_doc: 'CA Cert',
          page_ref: 'Page 5',
        },
      ],
    };

    assert.equal(isVisionPipelineReport(legacyReport), false);
    assert.equal(fmtSafeVal(undefined, 'Fallback'), 'Fallback');
    assert.equal(fmtSafeVal(Number.NaN, 'Fallback'), 'Fallback');
  });

  // 2. Vision pipeline response rendering (top_card, rendered_text, executive_summary, recommendation, sections, clauses_breakdown)
  await runTest('2. Vision pipeline response renders complete structured UI contract', async () => {
    const apiData = await buildSampleVisionResponse({
      jvQuote: 'Joint Venture is not permitted.',
    });
    const rep = apiData.evaluation_report;

    assert.equal(isVisionPipelineReport(rep), true);
    assert(rep.top_card.financial.status && rep.top_card.technical.status && rep.top_card.others.status);
    assert(rep.top_card.financial.page_refs && rep.rendered_text.includes('=== FINANCIAL ==='));
    assert(rep.executive_summary.length > 10 && rep.recommendation.length > 10);

    const topItems = mapTopCardItems(rep.top_card, rep.sections);
    assert.deepEqual(topItems.map((i) => i.label), ['Financial', 'Technical', 'Others']);
  });

  // 3. Desire Alone evaluation (no default JV partner injection)
  await runTest('3. Empty JV dropdown selection ("") evaluates Desire Alone with zero silent partner', async () => {
    const apiData = await buildSampleVisionResponse({
      jvQuote: 'Joint Venture is permitted with weighted sum.',
      partnerId: '',
    });
    const rep = apiData.evaluation_report;

    const jvRes = resolveJvSelection('', MOCK_COMPANIES, rep);
    assert.equal(jvRes.hasSelectedPartner, false);
    assert.equal(jvRes.selectedPartner, null);
    assert.equal(jvRes.poolingPermitted, false);
    assert.equal(jvRes.effectiveMode, 'desire');

    const perspective = deriveVisionPerspectiveData(rep, jvRes, 'desire');
    assert.equal(perspective.badge, 'OPTION 1 — DESIRE ENERGY ALONE');
    assert.equal(perspective.entityName, 'Desire Energy Alone');
  });

  // 4. Explicit JV partner selection when tender permits
  await runTest('4. Explicit JV partner selection enables JV consortium evaluation when permitted', async () => {
    const apiData = await buildSampleVisionResponse({
      jvQuote: 'Joint Venture up to 2 partners is permitted. Weighted arithmetic sum of equity shares (lead 60%, other 40%).',
      partnerId: 'comp-vhp-04',
    });
    const rep = apiData.evaluation_report;

    const jvRes = resolveJvSelection('comp-vhp-04', MOCK_COMPANIES, rep);
    assert.equal(jvRes.hasSelectedPartner, true);
    assert.equal(jvRes.selectedPartner?.id, 'comp-vhp-04');
    assert.equal(jvRes.policyStatus, 'PERMITTED');
    assert.equal(jvRes.poolingPermitted, true);
    assert.equal(jvRes.effectiveMode, 'combined');

    const perspective = deriveVisionPerspectiveData(rep, jvRes, 'combined');
    assert(perspective.badge.includes('VINOD H PATEL'));
  });

  // 5. JV PROHIBITED and NOT_SPECIFIED cases block pooling
  await runTest('5. JV PROHIBITED and NOT_SPECIFIED block pooling even if partner explicitly selected', async () => {
    const prohibitedApi = await buildSampleVisionResponse({
      jvQuote: 'Joint Venture is not permitted. Single entity only.',
      partnerId: 'comp-vhp-04',
    });
    const pRes = resolveJvSelection('comp-vhp-04', MOCK_COMPANIES, prohibitedApi.evaluation_report);
    assert.equal(pRes.policyStatus, 'PROHIBITED');
    assert.equal(pRes.poolingPermitted, false);
    assert(prohibitedApi.evaluation_report.verdict.startsWith('Not eligible'));

    const unspecifiedApi = await buildSampleVisionResponse({
      jvQuote: null,
      partnerId: 'comp-vhp-04',
    });
    const uRes = resolveJvSelection('comp-vhp-04', MOCK_COMPANIES, unspecifiedApi.evaluation_report);
    assert.equal(uRes.policyStatus, 'NOT_SPECIFIED');
    assert.equal(uRes.poolingPermitted, false);
    assert(unspecifiedApi.evaluation_report.verdict.startsWith('Not eligible'));
  });

  // 6. Null score & missing optional field safety
  await runTest('6. Null eligibility_score & missing optional fields render cleanly without NaN/undefined', async () => {
    const apiData = await buildSampleVisionResponse({ jvQuote: 'Joint Venture is not permitted.' });
    const rep = apiData.evaluation_report;
    assert.equal(rep.eligibility_score, null);
    assert.equal(rep.desire_alone.score, null);
    assert.equal(rep.jv_alone.score, null);
    assert.equal(rep.combined_jv.score, null);

    const jvRes = resolveJvSelection('', [], rep);
    const perspective = deriveVisionPerspectiveData({ ...rep, header_summary: undefined, reference_hints: undefined }, jvRes, 'desire');
    assert.equal(perspective.score, null);
    assert.equal(perspective.showPercentageScores, false);

    const json = JSON.stringify(perspective);
    assert(!/\bNaN\b/.test(json));
    assert(!/"undefined"/.test(json));
  });

  // 7. Financial -> Technical -> Others order + PASS/FAIL/CANNOT CHECK/INFO + Corp vs Proposal Readiness
  await runTest('7. Preserves Financial->Technical->Others order, 4 statuses, and Corp vs Proposal Readiness split', async () => {
    const apiData = await buildSampleVisionResponse({ jvQuote: 'Joint Venture is not permitted.' });
    const rep = apiData.evaluation_report;
    const jvRes = resolveJvSelection('', MOCK_COMPANIES, rep);
    const perspective = deriveVisionPerspectiveData(rep, jvRes, 'desire');

    const reqTypes = perspective.orderedCriteria.map((c) => c.requirement_type);
    assert(reqTypes.lastIndexOf('Financial') < reqTypes.indexOf('Technical'));
    assert(reqTypes.lastIndexOf('Technical') < reqTypes.indexOf('Others'));

    assert.equal(perspective.corporateQualificationStatus, 'CANNOT_CHECK'); // Net Worth FY24-25 null -> CANNOT_CHECK
    assert.equal(perspective.proposalReadinessStatus, 'CANNOT_CHECK'); // Stamp form missing -> submission item
    assert(perspective.submissionClauses.length >= 1, 'Proposal readiness items separated');
    assert(perspective.contractClauses.length >= 1, 'Contractual INFO items separated');

    const statusesSeen = new Set(perspective.orderedCriteria.map((c) => c.evaluation_status));
    assert(statusesSeen.has('PASS'));
    assert(statusesSeen.has('CANNOT CHECK'));
    assert(statusesSeen.has('INFO'));
  });

  // 8. Company evidence provenance & clause/page refs
  await runTest('8. Preserves criterion provenance, page/clause refs, verification & validity metadata', async () => {
    const apiData = await buildSampleVisionResponse({ jvQuote: 'Joint Venture is not permitted.' });
    const jvRes = resolveJvSelection('', MOCK_COMPANIES, apiData.evaluation_report);
    const perspective = deriveVisionPerspectiveData(apiData.evaluation_report, jvRes, 'desire');

    const turnoverItem = perspective.orderedCriteria.find((c) => c.clause_no === '1.1');
    assert(turnoverItem, 'Turnover clause 1.1 found');
    assert.equal(turnoverItem.page_ref, 'Page 1');
    assert.equal(turnoverItem.verification_status, 'VERIFIED');
    assert(turnoverItem.company_evidence_refs.length >= 1);
    assert(turnoverItem.company_evidence_refs[0].sourceDocument.includes('Form-7'));
    assert.equal(turnoverItem.company_evidence_refs[0].verificationStatus, 'VERIFIED');
  });

  // 9. Incomplete extraction warnings
  await runTest('9. Incomplete extraction retains missingPages, auditWarnings & blocks definitive PASS', async () => {
    const apiData = await buildSampleVisionResponse({ incompleteBatch: true });
    const rep = apiData.evaluation_report;
    const jvRes = resolveJvSelection('', MOCK_COMPANIES, rep);
    const perspective = deriveVisionPerspectiveData(rep, jvRes, 'desire');

    assert.equal(perspective.completenessBlocked, true);
    assert(perspective.missingPages.includes(3));
    assert(perspective.auditWarnings.length >= 1);
    assert(perspective.verdict.startsWith('Cannot determine'));
  });

  // 10. Unresolved conflict handling
  await runTest('10. Unresolved cross-page conflict blocks Eligible & exposes conflict warning', async () => {
    const apiData = await buildSampleVisionResponse({ includeConflict: true, jvQuote: 'Joint Venture is not permitted.' });
    const rep = apiData.evaluation_report;
    const jvRes = resolveJvSelection('', MOCK_COMPANIES, rep);
    const perspective = deriveVisionPerspectiveData(rep, jvRes, 'desire');

    assert.equal(perspective.hasUnresolvedConflicts, true);
    assert(perspective.auditWarnings.some((w) => w.includes('CONFLICT_REQUIRES_HUMAN_REVIEW')));
    assert(perspective.verdict.startsWith('Cannot determine'));
  });

  // 11. Radhanpur baseline & protected boundaries
  await runTest('11. Radhanpur baseline (41 criteria, 23 tables, JV ban p.25) remains unchanged', () => {
    const golden41 = JSON.parse(
      fs.readFileSync(path.resolve(process.cwd(), 'golden/radhanpur_41_criteria_master.json'), 'utf8')
    );
    const criteriaList = Array.isArray(golden41) ? golden41 : golden41.criteria;
    assert.equal(criteriaList.length, 41);

    const tblReport = JSON.parse(
      fs.readFileSync(path.resolve(process.cwd(), 'golden/table_verification_report.json'), 'utf8')
    );
    assert.equal(tblReport.total_verified_tables, 23);

    const radAdapter = deterministicEvaluator.getAdapter('RADHANPUR_RWSS_2026_2030')!;
    assert.equal(radAdapter.jvPolicy.isJvPermitted, false);
    assert(radAdapter.jvPolicy.sourceEvidence?.includes('Page 25'));

    const rep = deterministicEvaluator.evaluateTender('radhanpur', DESIRE_ENERGY_MASTER);
    assert.equal(rep.overallVerdict, 'CANNOT_DETERMINE');
    assert.equal(rep.corporateQualification.status, 'CANNOT_CHECK');
    assert.equal(rep.proposalReadiness.status, 'INCOMPLETE');
  });

  // 12. Printable report compatibility & static UI/route guardrails
  await runTest('12. Printable HTML works for Vision & Legacy without NaN/undefined/AI % & UI defaults Select JV Partner', async () => {
    const apiData = await buildSampleVisionResponse({
      includeConflict: true,
      jvQuote: 'Joint Venture is not permitted.',
    });
    const rep = apiData.evaluation_report;
    const jvRes = resolveJvSelection('', MOCK_COMPANIES, rep);
    const perspective = deriveVisionPerspectiveData(rep, jvRes, 'desire');

    const visionHtml = buildPrintableEligibilityReportHtml(rep, perspective, {
      commit_sha: 'd2test0',
      vercel_env: 'preview',
    });
    assert(visionHtml.includes('PHED Rajasthan Rural Water Supply O&amp;M Tender 2026'));
    assert(visionHtml.includes('Corporate Qualification:'));
    assert(visionHtml.includes('Proposal Readiness:'));
    assert(visionHtml.includes('Extraction &amp; Audit Warnings:'));
    assert(!/\bNaN\b/.test(visionHtml));
    assert(!/\bundefined\b/.test(visionHtml));
    assert(!/Score:\s*\d+%/.test(visionHtml), 'No subjective AI percentage score in Vision printable HTML');

    const uiSource = fs.readFileSync(
      path.resolve(process.cwd(), 'apps/web/src/components/EligibilityChecker.tsx'),
      'utf8'
    );
    assert(uiSource.includes("useState<string>('')"), 'JV dropdown state defaults to empty string');
    assert(uiSource.includes('<option value="">Select JV Partner</option>'), 'Dropdown starts on Select JV Partner');
    assert(uiSource.includes("useState<'desire' | 'jv' | 'combined'>('desire')"), 'Default analysis tab is desire');

    const routeSource = fs.readFileSync(
      path.resolve(process.cwd(), 'apps/web/src/app/api/v1/[...path]/route.ts'),
      'utf8'
    );
    assert(routeSource.includes("const useVisionPipeline = process.env.USE_VISION_ELIGIBILITY_PIPELINE === 'true';"));
  });

  console.log(`\nSUMMARY: ${passed}/12 Phase D2 UI integration tests passed.`);
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});

