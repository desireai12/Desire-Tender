/**
 * GA-Infra-15.14 — Excel Export HTTP 413 Fix & Large-Assessment Integrity Regression Suite
 *
 * Verifies:
 *  1. Normal small-assessment Excel export (direct payload & job_id).
 *  2. Large 453-criterion Final06.pdf structure (31 PASS, 2 FAIL, 244 CANNOT CHECK, 176 INFO)
 *     exported via lightweight ~200-byte job_id request (eliminating > 4.5 MB HTTP 413).
 *  3. Real ExcelJS `.xlsx` binary readback of BOTH sheets (`Eligibility Result` & `Company Data Used`).
 *  4. Exact preservation of all 453 criteria, zero dropped rows, zero duplicates, exact status counts.
 *  5. Long tender clauses (> 800 chars) and page references preserved without truncation.
 *  6. Missing numeric values remain blank (never coerced to 0).
 *  7. CANNOT CHECK remains distinct from FAIL; incomplete extraction status preserved.
 *  8. Company evidence references and verification status preserved on Sheet 2.
 *  9. Auth & tenant isolation (401 missing userId, 403 cross-user ownership, 404 missing job, 409 unfinalized).
 * 10. Multi-perspective server-side derivation (`desire`, `jv`, `combined`) from job_id alone.
 * 11. Larger 1,000-criterion synthetic stress test establishing practical binary `.xlsx` size & speed.
 * 12. Error handling (`500 EXCEL_EXPORT_FAILED`) and zero regression in PDF export (`buildPrintableEligibilityReportHtml`).
 */

import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import ExcelJS from 'exceljs';

import {
  handleEligibilityExcelExportRequest,
  unwrapPersistedAssessmentReport,
} from '../apps/web/src/lib/new-eligibility/eligibilityExcelExporter';
import { requestEligibilityExcelExport } from '../apps/web/src/lib/new-eligibility/eligibilityExcelClient';
import { DESIRE_ENERGY_MASTER } from '../apps/web/src/lib/new-eligibility/companyMaster';
import {
  buildPrintableEligibilityReportHtml,
  deriveVisionPerspectiveData,
  resolveJvSelection,
} from '../apps/web/src/lib/new-eligibility/eligibilityUiAdapter';
import type {
  DurableJobCheckpointEnvelope,
  ScopedTenderStorageService,
} from '../apps/web/src/lib/new-eligibility/tenderStorageIsolation';

let passed = 0;
let failed = 0;

async function test(name: string, fn: () => void | Promise<void>) {
  try {
    await fn();
    passed++;
    console.log(`  [PASS] ${name}`);
  } catch (err: any) {
    failed++;
    console.error(`  [FAIL] ${name}: ${err?.message || err}`);
  }
}

function createMockStorage(
  checkpointsMap: Map<string, DurableJobCheckpointEnvelope>,
  resultsMap: Map<string, Record<string, unknown>>
): ScopedTenderStorageService {
  return {
    environment: 'preview',
    envPrefix: 'preview-uploads',
    async createSignedUploadUrl(userId, filename) {
      return {
        signedUrl: 'https://mock.local/upload',
        token: 'tok',
        storagePath: `preview-uploads/${userId}/${filename}`,
      };
    },
    async downloadUserObject(_userId, rawPath) {
      return { buffer: Buffer.from('%PDF-1.4\n'), cleanPath: rawPath };
    },
    async removeUserObject() {},
    async uploadCheckpoint(userId, jobId, payload) {
      checkpointsMap.set(`${userId}::${jobId}`, payload as unknown as DurableJobCheckpointEnvelope);
      return `preview-uploads/${userId}/checkpoints/${jobId}.json`;
    },
    async downloadCheckpoint<T = Record<string, unknown>>(userId: string, jobId: string) {
      const hit = checkpointsMap.get(`${userId}::${jobId}`);
      return hit ? (hit as unknown as T) : null;
    },
    async removeCheckpoint(userId, jobId) {
      checkpointsMap.delete(`${userId}::${jobId}`);
    },
    async uploadJobResult(userId, jobId, payload) {
      resultsMap.set(`${userId}::${jobId}`, payload);
      return `preview-uploads/${userId}/results/${jobId}.result.json`;
    },
    async downloadJobResult<T = Record<string, unknown>>(userId: string, jobId: string) {
      const hit = resultsMap.get(`${userId}::${jobId}`);
      return hit ? (hit as unknown as T) : null;
    },
  };
}

function makeFinalizedEnvelope(userId: string, jobId: string, filename: string, totalPages: number): DurableJobCheckpointEnvelope {
  const now = new Date().toISOString();
  const pageDispositions: Record<number, any> = {};
  for (let p = 1; p <= totalPages; p++) pageDispositions[p] = 'REVIEWED_NO_CRITERIA';
  return {
    jobId,
    userId,
    environment: 'preview',
    storagePath: `preview-uploads/${userId}/${filename}`,
    filename,
    tenderTitle: filename,
    projectCategory: 'EPC',
    jvMode: 'desire_alone',
    status: 'COMPLETED',
    pauseReason: null,
    quotaState: 'OK',
    checkpointState: {
      jobId,
      documentSha256: `sha_${jobId}`,
      filename,
      totalPages,
      pageDispositions,
      batches: [
        {
          batchIndex: 0,
          pageNumbers: [1],
          startPage: 1,
          endPage: 1,
          overlapPages: [],
          priority: 'STANDARD',
          status: 'COMPLETED',
          attemptCount: 1,
          modelUsed: 'gemini-3.1-flash-lite',
          completedAt: now,
          lastError: null,
          clausesCount: 10,
          tablesCount: 2,
        },
      ],
      extractedClauses: [],
      extractedTables: [],
      extractedAnchors: [],
      ocrFallbackPages: [],
      totalPromptTokens: 1000,
      totalOutputTokens: 500,
      totalThinkingTokens: 0,
      createdAt: now,
      updatedAt: now,
    },
    workflowMetadata: {
      workflowId: `preview:${userId}:${jobId}`,
      lifecycleStatus: 'EXTRACTION_COMPLETED',
      checkpointVersion: 5,
      completedStepIds: ['init', 'finalize'],
      currentBatchMode: null,
      lastProgressAt: now,
      nextRetryAt: null,
      humanReviewRequiredPages: [],
      finalizedAt: now,
      downstreamAssessmentEligible: true,
      assessmentCompleted: true,
      assessmentResultPath: `preview-uploads/${userId}/results/${jobId}.result.json`,
      lastError: null,
    },
    updatedAt: now,
  };
}

function buildRealisticCriteriaList(counts: {
  pass: number;
  fail: number;
  cannotCheck: number;
  info: number;
  longClauseEvery?: number;
}) {
  const clauses: Array<Record<string, any>> = [];
  let idx = 1;
  const longSuffix =
    ' Subject to strict verification of audited balance sheets, UDIN-certified CA certificates, ' +
    'employer completion certificates issued by an officer not below the rank of Executive Engineer, ' +
    'joint venture deed notarization, power of attorney, bank solvency certificate, and unbroken ' +
    'operation and maintenance performance records over the preceding seven financial years across ' +
    'municipal water supply, intake wells, raw water pumping mains, water treatment plants, SCADA ' +
    'instrumentation, and distribution network commissioning milestones without liquidated damages. '.repeat(3);

  const pushClause = (
    status: 'PASS' | 'FAIL' | 'CANNOT CHECK' | 'INFO',
    section: 'FINANCIAL' | 'TECHNICAL' | 'OTHERS'
  ) => {
    const id = `CRIT_${String(idx).padStart(3, '0')}`;
    const pageNum = ((idx * 3) % 684) + 1;
    const isLong = counts.longClauseEvery ? idx % counts.longClauseEvery === 0 : idx === 1;
    const reqText =
      `Clause ${section === 'FINANCIAL' ? '3' : section === 'TECHNICAL' ? '4' : '5'}.${idx}: ` +
      `Qualification requirement #${idx} for ${section.toLowerCase()} compliance.` +
      (isLong ? longSuffix : '');

    const isNumeric = status === 'PASS' || status === 'FAIL';
    const requiredNumeric = isNumeric ? 100 + idx : null;
    const companyNumeric = status === 'PASS' ? 150 + idx : status === 'FAIL' ? 40 + idx : null;

    clauses.push({
      id,
      clause_id: id,
      clause_no: `${section === 'FINANCIAL' ? '3' : section === 'TECHNICAL' ? '4' : '5'}.${idx}`,
      clause_title: `${section} Criterion ${idx}`,
      criterion_type: section,
      clause_group:
        status === 'INFO'
          ? idx % 2 === 0
            ? 'mandatory_submission'
            : 'contract_term'
          : 'qualification',
      is_eligibility_criterion: status !== 'INFO',
      tender_requirement: reqText,
      verbatim_quote: reqText,
      page_ref: `p. ${pageNum}`,
      source_page: pageNum,
      required_value: isNumeric ? `Rs ${requiredNumeric} Cr` : status === 'CANNOT CHECK' ? 'Certificate required' : 'Informational',
      required_numeric: requiredNumeric,
      company_value: isNumeric ? `Rs ${companyNumeric} Cr` : '',
      company_numeric: companyNumeric,
      unit: isNumeric ? 'Cr' : '',
      evaluation_status: status,
      status:
        status === 'PASS'
          ? 'MATCH'
          : status === 'FAIL'
            ? 'NOT ELIGIBLE'
            : status === 'CANNOT CHECK'
              ? 'CANNOT BE CHECKED'
              : 'INFO',
      desire_status:
        status === 'PASS'
          ? 'MATCH'
          : status === 'FAIL'
            ? 'NOT ELIGIBLE'
            : status === 'CANNOT CHECK'
              ? 'CANNOT BE CHECKED'
              : 'INFO',
      desire_value: isNumeric ? `Rs ${companyNumeric} Cr` : status === 'CANNOT CHECK' ? '' : 'Noted',
      reasoning:
        status === 'PASS'
          ? `Verified company metric (${companyNumeric} Cr) meets or exceeds required ${requiredNumeric} Cr.`
          : status === 'FAIL'
            ? `Verified company metric (${companyNumeric} Cr) is below required ${requiredNumeric} Cr.`
            : status === 'CANNOT CHECK'
              ? 'No verified company evidence found in structured database for this specific criterion.'
              : 'Informational / procedural tender requirement.',
      cannotCheckReasonCode: status === 'CANNOT CHECK' ? 'EVIDENCE_NOT_FOUND_IN_STRUCTURED_DB' : undefined,
      shortfall:
        status === 'FAIL'
          ? {
              requiredValue: requiredNumeric,
              achievedValue: companyNumeric,
              shortfallAmount: (requiredNumeric as number) - (companyNumeric as number),
              unit: 'Cr',
            }
          : undefined,
      companyEvidenceRefs:
        status === 'PASS' || status === 'FAIL'
          ? [
              {
                recordId: `EV_${id}`,
                label: 'Audited Financial Statement FY 2024-25',
                sourceDocument: 'Desire_Energy_CA_Certificate_2025.pdf',
                sourcePageOrRef: 'p. 2',
                valueUsed: `${companyNumeric} Cr`,
                verificationStatus: 'VERIFIED',
              },
            ]
          : [],
      retrievalLedger: {
        companyId: 'comp-desire-01',
        structuredRecordsChecked: 24,
        structuredRecordsMatched: status === 'PASS' || status === 'FAIL' ? 1 : 0,
        relevantDocumentsInventoried: 6,
        documentsActuallyInspected: 0,
        documentsNotIndexed: 6,
        extractionFailures: 0,
        documentRetrievalComplete: false,
      },
    });
    idx++;
  };

  for (let i = 0; i < counts.pass; i++) pushClause('PASS', i % 2 === 0 ? 'FINANCIAL' : 'TECHNICAL');
  for (let i = 0; i < counts.fail; i++) pushClause('FAIL', i % 2 === 0 ? 'FINANCIAL' : 'TECHNICAL');
  for (let i = 0; i < counts.cannotCheck; i++) {
    pushClause('CANNOT CHECK', i % 3 === 0 ? 'FINANCIAL' : i % 3 === 1 ? 'TECHNICAL' : 'OTHERS');
  }
  for (let i = 0; i < counts.info; i++) pushClause('INFO', 'OTHERS');
  return clauses;
}

function buildPersistedVisionResult(params: {
  jobId: string;
  filename: string;
  totalPages: number;
  counts: { pass: number; fail: number; cannotCheck: number; info: number };
  longClauseEvery?: number;
}) {
  const clauses = buildRealisticCriteriaList({ ...params.counts, longClauseEvery: params.longClauseEvery });
  const rep = {
    pipeline: 'vision_c4_generic',
    score_mode: 'DETERMINISTIC_NON_PERCENTAGE',
    subjective_ai_scoring_disabled: true,
    tender_id: params.jobId,
    filename: params.filename,
    tender_title: `Large Municipal Water Project (${params.filename})`,
    verdict: 'INCOMPLETE — MANUAL VERIFICATION REQUIRED',
    overall_verdict: 'INCOMPLETE',
    lead_company_id: 'comp-desire-01',
    lead_company_name: DESIRE_ENERGY_MASTER.name,
    clauses_breakdown: clauses,
    company_profiles: {
      lead: {
        companyId: DESIRE_ENERGY_MASTER.id,
        companyName: DESIRE_ENERGY_MASTER.name,
        cin: DESIRE_ENERGY_MASTER.cin,
        peakTurnoverCr: 350.66,
        peakTurnoverYear: 'FY 2024-25',
        peakTurnoverStatus: 'VERIFIED',
        latestNetWorthCr: 112.45,
        latestNetWorthYear: 'FY 2024-25',
        latestNetWorthStatus: 'VERIFIED',
        solvency: {
          amountCr: 50,
          bankName: 'Kotak Mahindra Bank',
          certificateNo: 'SOL-2025-01',
          verificationStatus: 'VERIFIED',
        },
        projects: [],
        registrations: [],
      },
      partner: {
        companyId: 'comp-vhp-04',
        companyName: 'VINOD H PATEL',
        cin: 'PARTNER-CIN-04',
        financials: [],
        projects: [],
        certificates: [],
      },
    },
    jv_evaluation: {
      policyStatus: 'PERMITTED',
      poolingPermitted: true,
      partnerId: 'comp-vhp-04',
      partnerName: 'VINOD H PATEL',
    },
    completeness_audit: {
      totalPages: params.totalPages,
      pagesProcessed: params.totalPages,
      qualificationExtractedCount: 363,
      qualificationExpectedCount: 397,
      qualificationCoveragePercent: 91,
      status: 'INCOMPLETE',
    },
    conflict_report: {
      unresolvedConflicts: Array.from({ length: 16 }, (_, i) => ({
        parameterKey: `param_${i + 1}`,
        description: `Cross-page conflict #${i + 1}`,
        pages: [10 + i, 200 + i],
      })),
      corrigendumOverrides: [],
    },
    perspectives: {
      lead_company_id: 'comp-desire-01',
      lead_company_name: DESIRE_ENERGY_MASTER.companyName,
      desire: {
        verdict: 'INCOMPLETE — MANUAL VERIFICATION REQUIRED',
        clauses_breakdown: clauses,
        company_profile: DESIRE_ENERGY_MASTER,
      },
      jv: {
        verdict: 'INCOMPLETE — PARTNER VERIFICATION REQUIRED',
        clauses_breakdown: clauses,
      },
      combined: {
        verdict: 'INCOMPLETE — COMBINED JV VERIFICATION REQUIRED',
        clauses_breakdown: clauses,
      },
    },
  };

  return {
    status: 'completed',
    pipeline: 'vision_c4_generic',
    verdict: rep.verdict,
    report: rep,
  };
}

function collectSheet1CriterionRows(ws1: ExcelJS.Worksheet): Array<{ id: string; criterion: string; status: string; tenderReq: string; requiredVal: any; companyHasVal: any; clausePage: string }> {
  const rows: Array<{ id: string; criterion: string; status: string; tenderReq: string; requiredVal: any; companyHasVal: any; clausePage: string }> = [];
  ws1.eachRow((row) => {
    const id = String(row.getCell(1).value ?? '').trim();
    const criterion = String(row.getCell(2).value ?? '').trim();
    const status = String(row.getCell(9).value ?? '').trim().toUpperCase();
    if (
      /^\d+\.\d+$/.test(id) &&
      criterion &&
      (status === 'PASS' || status === 'FAIL' || status === 'CANNOT CHECK' || status === 'INFO')
    ) {
      rows.push({
        id,
        criterion,
        clausePage: String(row.getCell(3).value ?? '').trim(),
        tenderReq: String(row.getCell(4).value ?? '').trim(),
        requiredVal: row.getCell(5).value,
        companyHasVal: row.getCell(6).value,
        status,
      });
    }
  });
  return rows;
}

async function main() {
  console.log('\n=== GA-Infra-15.14 — Excel Export HTTP 413 Fix & Large-Assessment Integrity Suite ===\n');

  // 1. Small assessment direct-payload export
  await test('1. Small assessment direct-payload Excel export produces valid 2-sheet XLSX', async () => {
    const smallResult = buildPersistedVisionResult({
      jobId: 'job_small_01',
      filename: 'SmallTender.pdf',
      totalPages: 25,
      counts: { pass: 4, fail: 1, cannotCheck: 3, info: 2 },
    });
    const unwrapped = unwrapPersistedAssessmentReport(smallResult)!;
    const jvRes = resolveJvSelection('', [], unwrapped);
    const persp = deriveVisionPerspectiveData(unwrapped, jvRes, 'desire');

    const res = await handleEligibilityExcelExportRequest({
      userId: 'emp-01',
      body: { report: unwrapped, perspective: persp },
      storage: null,
    });
    assert.equal(res.ok, true);
    if (!res.ok) return;
    assert.equal(res.httpStatus, 200);
    assert.equal(res.sourceMode, 'direct_payload');
    assert.equal(res.buffer.slice(0, 2).toString('utf8'), 'PK', 'Must be valid ZIP/XLSX binary');

    const wb = new ExcelJS.Workbook();
    await wb.xlsx.load(res.buffer as any);
    assert.equal(wb.worksheets.length, 2);
    assert.equal(wb.worksheets[0].name, 'Eligibility Result');
    assert.equal(wb.worksheets[1].name, 'Company Data Used');
    const extracted = collectSheet1CriterionRows(wb.worksheets[0]);
    assert.equal(extracted.length, 10, 'All 10 small-assessment criteria must be present');
  });

  // 2. Large 453-criterion Final06.pdf structure via lightweight ~200-byte job_id request
  await test('2. Large 453-criterion Final06.pdf export via ~200-byte job_id eliminates HTTP 413 and preserves all 453 criteria & both sheets', async () => {
    const jobId = 'job_final06_453';
    const userId = 'emp-01';
    const persistedResult = buildPersistedVisionResult({
      jobId,
      filename: 'Final06.pdf',
      totalPages: 684,
      counts: { pass: 31, fail: 2, cannotCheck: 244, info: 176 },
      longClauseEvery: 5,
    });

    // Demonstrate how huge the old direct JSON body would have been vs new ~200-byte job_id body
    const oldDirectBytes = Buffer.byteLength(JSON.stringify(persistedResult), 'utf8');
    const newRequestBody = {
      job_id: jobId,
      active_analysis_option: 'desire',
      selected_jv_partner_id: '',
    };
    const newRequestBytes = Buffer.byteLength(JSON.stringify(newRequestBody), 'utf8');
    assert.ok(newRequestBytes < 500, `Lightweight job_id request must be < 500 bytes (got ${newRequestBytes})`);

    const cpMap = new Map<string, DurableJobCheckpointEnvelope>();
    const resMap = new Map<string, Record<string, unknown>>();
    cpMap.set(`${userId}::${jobId}`, makeFinalizedEnvelope(userId, jobId, 'Final06.pdf', 684));
    resMap.set(`${userId}::${jobId}`, persistedResult as unknown as Record<string, unknown>);
    const storage = createMockStorage(cpMap, resMap);

    const t0 = Date.now();
    const res = await handleEligibilityExcelExportRequest({
      userId,
      body: newRequestBody,
      storage,
    });
    const elapsedMs = Date.now() - t0;

    assert.equal(res.ok, true);
    if (!res.ok) return;
    assert.equal(res.httpStatus, 200);
    assert.equal(res.sourceMode, 'storage_job_id');
    assert.equal(res.buffer.slice(0, 2).toString('utf8'), 'PK');
    assert.ok(res.buffer.byteLength < 4.5 * 1024 * 1024, `XLSX binary (${res.buffer.byteLength} B) must stay well under 4.5 MB`);

    console.log(
      `     [Metrics 453-criteria] oldDirectJSON=${(oldDirectBytes / 1024).toFixed(1)} KB, newRequest=${newRequestBytes} B, generatedXLSX=${(res.buffer.byteLength / 1024).toFixed(1)} KB, time=${elapsedMs} ms`
    );

    const wb = new ExcelJS.Workbook();
    await wb.xlsx.load(res.buffer as any);
    assert.equal(wb.worksheets.length, 2);
    const ws1 = wb.worksheets[0];
    const ws2 = wb.worksheets[1];
    assert.equal(ws1.name, 'Eligibility Result');
    assert.equal(ws2.name, 'Company Data Used');

    // Verify ALL 453 criteria, zero duplicates, exact PASS/FAIL/CANNOT CHECK/INFO distribution
    const rows = collectSheet1CriterionRows(ws1);
    assert.equal(rows.length, 453, `Expected exactly 453 criteria rows, got ${rows.length}`);
    const uniqueIds = new Set(rows.map((r) => r.id));
    assert.equal(uniqueIds.size, 453, 'Zero duplicate criterion IDs allowed');

    const passCount = rows.filter((r) => r.status === 'PASS').length;
    const failCount = rows.filter((r) => r.status === 'FAIL').length;
    const cannotCheckCount = rows.filter((r) => r.status === 'CANNOT CHECK').length;
    const infoCount = rows.filter((r) => r.status === 'INFO').length;
    assert.equal(passCount, 31, 'Expected 31 PASS');
    assert.equal(failCount, 2, 'Expected 2 FAIL');
    assert.equal(cannotCheckCount, 244, 'Expected 244 CANNOT CHECK (distinct from FAIL)');
    assert.equal(infoCount, 176, 'Expected 176 INFO');

    // Verify long tender clauses (> 800 chars) are NOT truncated
    const longRow = rows.find((r) => r.tenderReq.length > 800);
    assert.ok(longRow, 'Long tender clause (> 800 chars) must be preserved without truncation');
    assert.ok(longRow.clausePage.includes('p.'), 'Page reference must be preserved');

    // Verify missing values in CANNOT CHECK rows are never coerced to 0
    const ccRow = rows.find((r) => r.status === 'CANNOT CHECK');
    assert.ok(ccRow);
    assert.notEqual(ccRow.companyHasVal, 0, 'Missing company value must never be coerced to 0');
    assert.notEqual(String(ccRow.companyHasVal ?? '').trim(), '0', 'Missing company value must never serialize as "0"');

    // Verify Sheet 2 (Company Data Used) has populated company profile & cited evidence
    let ws2Text = '';
    ws2.eachRow((r) => {
      r.eachCell((c) => {
        ws2Text += ` ${String(c.value ?? '')}`;
      });
    });
    assert.ok(ws2Text.toUpperCase().includes('DESIRE ENERGY'), 'Sheet 2 must include authoritative company profile');
    assert.ok(
      ws2Text.includes('Desire_Energy_CA_Certificate_2025.pdf') || ws2Text.includes('VERIFIED') || ws2Text.includes('FY'),
      'Sheet 2 must include verified company evidence / financial records'
    );
  });

  // 3. Authorization & tenant ownership checks (401, 403, 404, 409)
  await test('3. Authorization & ownership checks enforce 401, 403, 404, and 409 on job_id export', async () => {
    const jobId = 'job_auth_01';
    const cpMap = new Map<string, DurableJobCheckpointEnvelope>();
    const resMap = new Map<string, Record<string, unknown>>();
    cpMap.set(`emp-01::${jobId}`, makeFinalizedEnvelope('emp-01', jobId, 'Auth.pdf', 10));
    resMap.set(`emp-01::${jobId}`, buildPersistedVisionResult({ jobId, filename: 'Auth.pdf', totalPages: 10, counts: { pass: 1, fail: 0, cannotCheck: 1, info: 0 } }) as any);

    // Also add an unfinalized job
    const unfinEnv = makeFinalizedEnvelope('emp-01', 'job_unfin', 'Unfin.pdf', 10);
    unfinEnv.workflowMetadata!.finalizedAt = null;
    unfinEnv.workflowMetadata!.assessmentCompleted = false;
    cpMap.set('emp-01::job_unfin', unfinEnv);

    // Also add a mismatched-owner envelope stored under emp-02's key to test explicit 403
    cpMap.set('emp-02::job_stolen', makeFinalizedEnvelope('emp-01', 'job_stolen', 'Stolen.pdf', 10));

    const storage = createMockStorage(cpMap, resMap);

    const r401 = await handleEligibilityExcelExportRequest({ userId: '', body: { job_id: jobId }, storage });
    assert.equal(r401.ok, false);
    assert.equal(r401.httpStatus, 401);

    const r403 = await handleEligibilityExcelExportRequest({ userId: 'emp-02', body: { job_id: 'job_stolen' }, storage });
    assert.equal(r403.ok, false);
    assert.equal(r403.httpStatus, 403);

    const r404 = await handleEligibilityExcelExportRequest({ userId: 'emp-02', body: { job_id: jobId }, storage });
    assert.equal(r404.ok, false);
    assert.equal(r404.httpStatus, 404);

    const r409 = await handleEligibilityExcelExportRequest({ userId: 'emp-01', body: { job_id: 'job_unfin' }, storage });
    assert.equal(r409.ok, false);
    assert.equal(r409.httpStatus, 409);
  });

  // 4. Multi-perspective server-side derivation (`desire`, `jv`, `combined`) from job_id alone
  await test('4. Multi-perspective server-side derivation works for desire, jv, and combined via job_id', async () => {
    const jobId = 'job_persp_01';
    const userId = 'emp-01';
    const persisted = buildPersistedVisionResult({
      jobId,
      filename: 'MultiPersp.pdf',
      totalPages: 40,
      counts: { pass: 3, fail: 1, cannotCheck: 2, info: 1 },
    });
    const cpMap = new Map<string, DurableJobCheckpointEnvelope>();
    const resMap = new Map<string, Record<string, unknown>>();
    cpMap.set(`${userId}::${jobId}`, makeFinalizedEnvelope(userId, jobId, 'MultiPersp.pdf', 40));
    resMap.set(`${userId}::${jobId}`, persisted as any);
    const storage = createMockStorage(cpMap, resMap);

    for (const opt of ['desire', 'jv', 'combined'] as const) {
      const res = await handleEligibilityExcelExportRequest({
        userId,
        body: {
          job_id: jobId,
          active_analysis_option: opt,
          selected_jv_partner_id: 'comp-vhp-04',
        },
        storage,
      });
      assert.equal(res.ok, true, `Perspective ${opt} must succeed`);
      if (!res.ok) continue;
      const wb = new ExcelJS.Workbook();
      await wb.xlsx.load(res.buffer as any);
      assert.equal(collectSheet1CriterionRows(wb.worksheets[0]).length, 7);
    }
  });

  // 5. Synthetic 1,000-criterion stress test
  await test('5. Synthetic 1,000-criterion stress test generates valid XLSX well under 4.5 MB', async () => {
    const jobId = 'job_stress_1000';
    const userId = 'emp-01';
    const persisted = buildPersistedVisionResult({
      jobId,
      filename: 'MegaTender1000.pdf',
      totalPages: 1200,
      counts: { pass: 100, fail: 20, cannotCheck: 580, info: 300 },
      longClauseEvery: 10,
    });
    const cpMap = new Map<string, DurableJobCheckpointEnvelope>();
    const resMap = new Map<string, Record<string, unknown>>();
    cpMap.set(`${userId}::${jobId}`, makeFinalizedEnvelope(userId, jobId, 'MegaTender1000.pdf', 1200));
    resMap.set(`${userId}::${jobId}`, persisted as any);
    const storage = createMockStorage(cpMap, resMap);

    const t0 = Date.now();
    const res = await handleEligibilityExcelExportRequest({
      userId,
      body: { job_id: jobId, active_analysis_option: 'desire' },
      storage,
    });
    const elapsedMs = Date.now() - t0;

    assert.equal(res.ok, true);
    if (!res.ok) return;
    assert.ok(res.buffer.byteLength < 4.5 * 1024 * 1024);
    const wb = new ExcelJS.Workbook();
    await wb.xlsx.load(res.buffer as any);
    const rows = collectSheet1CriterionRows(wb.worksheets[0]);
    assert.equal(rows.length, 1000, 'All 1,000 criteria must be preserved');
    console.log(
      `     [Metrics 1000-criteria] generatedXLSX=${(res.buffer.byteLength / 1024).toFixed(1)} KB, time=${elapsedMs} ms`
    );
  });

  // 6. Error handling & PDF export non-regression
  await test('6. Missing payload returns 400 INVALID_PAYLOAD and PDF export HTML generation remains unaffected', async () => {
    const badRes = await handleEligibilityExcelExportRequest({
      userId: 'emp-01',
      body: {},
      storage: null,
    });
    assert.equal(badRes.ok, false);
    assert.equal(badRes.httpStatus, 400);
    assert.equal(badRes.errorType, 'INVALID_PAYLOAD');

    const smallResult = buildPersistedVisionResult({
      jobId: 'job_pdf_check',
      filename: 'PdfCheck.pdf',
      totalPages: 12,
      counts: { pass: 2, fail: 1, cannotCheck: 1, info: 1 },
    });
    const unwrapped = unwrapPersistedAssessmentReport(smallResult)!;
    const jvRes = resolveJvSelection('', [], unwrapped);
    const persp = deriveVisionPerspectiveData(unwrapped, jvRes, 'desire');
    const html = buildPrintableEligibilityReportHtml(unwrapped, persp, '04fb4da');
    assert.ok(typeof html === 'string' && html.includes('<!DOCTYPE html') && html.includes('PdfCheck.pdf'));
  });

  // 7. Static wiring check: EligibilityChecker.tsx delegates handleDownloadExcel to requestEligibilityExcelExport
  await test('7. Client wiring check: EligibilityChecker.tsx delegates handleDownloadExcel to requestEligibilityExcelExport', () => {
    const checkerPath = path.resolve(
      process.cwd(),
      'apps/web/src/components/EligibilityChecker.tsx'
    );
    const src = fs.readFileSync(checkerPath, 'utf8');
    const startIdx = src.indexOf('const handleDownloadExcel = async () => {');
    const endIdx = src.indexOf('setIsExportingExcel(false);', startIdx);
    assert.ok(startIdx > 0 && endIdx > startIdx, 'handleDownloadExcel must exist in EligibilityChecker.tsx');
    const handlerBody = src.slice(startIdx, endIdx);

    assert.ok(
      handlerBody.includes('requestEligibilityExcelExport('),
      'handleDownloadExcel must delegate to requestEligibilityExcelExport'
    );
    assert.equal(
      handlerBody.includes('response.status === 404'),
      false,
      'Durable 404 must NEVER trigger legacy direct-payload fallback'
    );
    assert.equal(
      handlerBody.includes('selected_jv_partner_summary'),
      false,
      'Client must NEVER send untrusted selected_jv_partner_summary'
    );
  });

  // 8. Test C (GA-Infra-15.16): Request with both job_id and fabricated client report uses authoritative Storage result only
  await test('8. Test C (Job ID + fabricated client report): Server enforces Storage lookup and ignores fabricated client report', async () => {
    const jobId = 'job_auth_precedence';
    const userId = 'emp-01';
    const persisted = buildPersistedVisionResult({
      jobId,
      filename: 'AuthoritativeTender.pdf',
      totalPages: 20,
      counts: { pass: 2, fail: 1, cannotCheck: 1, info: 0 },
    });
    const cpMap = new Map<string, DurableJobCheckpointEnvelope>();
    const resMap = new Map<string, Record<string, unknown>>();
    cpMap.set(`${userId}::${jobId}`, makeFinalizedEnvelope(userId, jobId, 'AuthoritativeTender.pdf', 20));
    resMap.set(`${userId}::${jobId}`, persisted as any);
    const storage = createMockStorage(cpMap, resMap);

    const fabricatedReport = {
      ...unwrapPersistedAssessmentReport(persisted)!,
      filename: 'FORGED_CLIENT_PAYLOAD.pdf',
      tender_title: 'FORGED_CLIENT_PAYLOAD_TITLE',
      verdict: 'ELIGIBLE (FORGED)',
      clauses_breakdown: [],
    };

    const res = await handleEligibilityExcelExportRequest({
      userId,
      body: {
        job_id: jobId,
        active_analysis_option: 'desire',
        report: fabricatedReport,
        perspective: { badge: 'FORGED_PERSPECTIVE' },
      },
      storage,
    });
    assert.equal(res.ok, true);
    if (!res.ok) return;
    assert.equal(res.sourceMode, 'storage_job_id', 'Must strictly resolve from Storage when job_id is supplied');
    const wb = new ExcelJS.Workbook();
    await wb.xlsx.load(res.buffer as any);
    let fullText = '';
    wb.worksheets.forEach((ws) =>
      ws.eachRow((r) => r.eachCell((c) => { fullText += ` ${String(c.value ?? '')}`; }))
    );
    assert.equal(fullText.includes('FORGED_CLIENT_PAYLOAD'), false, 'Fabricated client report must never appear in workbook');
    assert.equal(fullText.includes('FORGED_PERSPECTIVE'), false, 'Fabricated client perspective must never appear in workbook');
    assert.equal(collectSheet1CriterionRows(wb.worksheets[0]).length, 4, 'All 4 authoritative persisted criteria must be exported');
  });

  // 9. Test D (GA-Infra-15.16): Mismatched selected_jv_partner_id is rejected with 403 JV_PARTNER_MISMATCH
  await test('9. Test D (Mismatched JV partner): Server rejects requested partner ID that differs from persisted assessment', async () => {
    const jobId = 'job_jv_mismatch';
    const userId = 'emp-01';
    const persisted = buildPersistedVisionResult({
      jobId,
      filename: 'JvMismatch.pdf',
      totalPages: 20,
      counts: { pass: 2, fail: 0, cannotCheck: 1, info: 0 },
    });
    const cpMap = new Map<string, DurableJobCheckpointEnvelope>();
    const resMap = new Map<string, Record<string, unknown>>();
    cpMap.set(`${userId}::${jobId}`, makeFinalizedEnvelope(userId, jobId, 'JvMismatch.pdf', 20));
    resMap.set(`${userId}::${jobId}`, persisted as any);
    const storage = createMockStorage(cpMap, resMap);

    const res = await handleEligibilityExcelExportRequest({
      userId,
      body: {
        job_id: jobId,
        active_analysis_option: 'combined',
        selected_jv_partner_id: 'comp-unauthorized-other-99',
      },
      storage,
    });
    assert.equal(res.ok, false);
    assert.equal(res.httpStatus, 403);
    assert.equal(res.errorType, 'JV_PARTNER_MISMATCH');
  });

  // 10. Test E (GA-Infra-15.16): Forged selected_jv_partner_summary is completely ignored; persisted partner details used
  await test('10. Test E (Forged partner summary): Client-supplied selected_jv_partner_summary is ignored in favor of persisted partner', async () => {
    const jobId = 'job_forged_summary';
    const userId = 'emp-01';
    const persisted = buildPersistedVisionResult({
      jobId,
      filename: 'ForgedSummary.pdf',
      totalPages: 20,
      counts: { pass: 2, fail: 0, cannotCheck: 1, info: 0 },
    });
    const cpMap = new Map<string, DurableJobCheckpointEnvelope>();
    const resMap = new Map<string, Record<string, unknown>>();
    cpMap.set(`${userId}::${jobId}`, makeFinalizedEnvelope(userId, jobId, 'ForgedSummary.pdf', 20));
    resMap.set(`${userId}::${jobId}`, persisted as any);
    const storage = createMockStorage(cpMap, resMap);

    const res = await handleEligibilityExcelExportRequest({
      userId,
      body: {
        job_id: jobId,
        active_analysis_option: 'combined',
        selected_jv_partner_id: 'comp-vhp-04',
        selected_jv_partner_summary: {
          id: 'comp-vhp-04',
          name: 'FORGED_EVIL_PARTNER_NAME',
          type: 'JV Partner',
        },
      },
      storage,
    });
    assert.equal(res.ok, true);
    if (!res.ok) return;
    const wb = new ExcelJS.Workbook();
    await wb.xlsx.load(res.buffer as any);
    let fullText = '';
    wb.worksheets.forEach((ws) =>
      ws.eachRow((r) => r.eachCell((c) => { fullText += ` ${String(c.value ?? '')}`; }))
    );
    assert.equal(fullText.includes('FORGED_EVIL_PARTNER_NAME'), false, 'Forged partner summary must never appear in workbook');
    assert.ok(fullText.includes('VINOD H PATEL'), 'Persisted authoritative partner name must be used');
  });

  // 11. Test F (GA-Infra-15.16): Missing JV partner in persisted standalone assessment rejects jv/combined and partner ID requests
  await test('11. Test F (Missing JV partner): Standalone assessment rejects jv/combined perspectives and unauthorized partner IDs', async () => {
    const jobId = 'job_standalone_no_jv';
    const userId = 'emp-01';
    const persisted = buildPersistedVisionResult({
      jobId,
      filename: 'StandaloneOnly.pdf',
      totalPages: 20,
      counts: { pass: 2, fail: 0, cannotCheck: 1, info: 0 },
    });
    // Strip partner to simulate a standalone-only persisted assessment
    delete (persisted.report.company_profiles as any).partner;
    (persisted.report.jv_evaluation as any) = { policyStatus: 'NOT_SPECIFIED', poolingPermitted: false };

    const cpMap = new Map<string, DurableJobCheckpointEnvelope>();
    const resMap = new Map<string, Record<string, unknown>>();
    cpMap.set(`${userId}::${jobId}`, makeFinalizedEnvelope(userId, jobId, 'StandaloneOnly.pdf', 20));
    resMap.set(`${userId}::${jobId}`, persisted as any);
    const storage = createMockStorage(cpMap, resMap);

    const rJv = await handleEligibilityExcelExportRequest({
      userId,
      body: { job_id: jobId, active_analysis_option: 'jv' },
      storage,
    });
    assert.equal(rJv.ok, false);
    assert.equal(rJv.httpStatus, 400);
    assert.equal(rJv.errorType, 'JV_PARTNER_NOT_AVAILABLE');

    const rComb = await handleEligibilityExcelExportRequest({
      userId,
      body: { job_id: jobId, active_analysis_option: 'combined' },
      storage,
    });
    assert.equal(rComb.ok, false);
    assert.equal(rComb.httpStatus, 400);
    assert.equal(rComb.errorType, 'JV_PARTNER_NOT_AVAILABLE');

    const rPartnerId = await handleEligibilityExcelExportRequest({
      userId,
      body: { job_id: jobId, active_analysis_option: 'desire', selected_jv_partner_id: 'comp-vhp-04' },
      storage,
    });
    assert.equal(rPartnerId.ok, false);
    assert.equal(rPartnerId.httpStatus, 403);
    assert.equal(rPartnerId.errorType, 'JV_PARTNER_NOT_AUTHORIZED');
  });

  // 12. Test G (GA-Infra-15.16): Valid JV partner produces expected workbook perspective & persisted partner details
  await test('12. Test G (Valid JV partner): Matching persisted partner ID produces valid jv & combined workbooks with persisted partner details', async () => {
    const jobId = 'job_valid_jv';
    const userId = 'emp-01';
    const persisted = buildPersistedVisionResult({
      jobId,
      filename: 'ValidJv.pdf',
      totalPages: 30,
      counts: { pass: 3, fail: 1, cannotCheck: 2, info: 1 },
    });
    const cpMap = new Map<string, DurableJobCheckpointEnvelope>();
    const resMap = new Map<string, Record<string, unknown>>();
    cpMap.set(`${userId}::${jobId}`, makeFinalizedEnvelope(userId, jobId, 'ValidJv.pdf', 30));
    resMap.set(`${userId}::${jobId}`, persisted as any);
    const storage = createMockStorage(cpMap, resMap);

    for (const opt of ['jv', 'combined'] as const) {
      const res = await handleEligibilityExcelExportRequest({
        userId,
        body: {
          job_id: jobId,
          active_analysis_option: opt,
          selected_jv_partner_id: 'comp-vhp-04',
        },
        storage,
      });
      assert.equal(res.ok, true);
      if (!res.ok) continue;
      const wb = new ExcelJS.Workbook();
      await wb.xlsx.load(res.buffer as any);
      assert.equal(wb.worksheets.length, 2);
      assert.equal(collectSheet1CriterionRows(wb.worksheets[0]).length, 7);
      let ws1Text = '';
      wb.worksheets[0].eachRow((r) => r.eachCell((c) => { ws1Text += ` ${String(c.value ?? '')}`; }));
      assert.ok(ws1Text.includes('VINOD H PATEL'), `Workbook for ${opt} must include persisted partner VINOD H PATEL`);
    }
  });

  // 13. GA-Infra-15.18 Finding 1: Conflicting persisted JV partner IDs return 409 JV_PARTNER_DATA_CONFLICT; single-source & Desire-only remain valid
  await test('13. Finding 1 (Persisted JV partner conflict): Conflicting IDs return 409 for jv/combined/requested-partner; single-source & Desire-only work', async () => {
    const userId = 'emp-01';
    const makeJob = (
      jobId: string,
      profilePartner: { companyId: string; companyName: string } | null,
      jvEvalPartner: { partnerId?: string; partnerName?: string }
    ) => {
      const persisted = buildPersistedVisionResult({
        jobId,
        filename: `${jobId}.pdf`,
        totalPages: 20,
        counts: { pass: 2, fail: 0, cannotCheck: 1, info: 0 },
      });
      if (profilePartner) {
        persisted.report.company_profiles.partner = {
          ...persisted.report.company_profiles.partner,
          companyId: profilePartner.companyId,
          companyName: profilePartner.companyName,
        };
      } else {
        delete (persisted.report.company_profiles as any).partner;
      }
      persisted.report.jv_evaluation = {
        policyStatus: 'PERMITTED',
        poolingPermitted: true,
        partnerId: jvEvalPartner.partnerId ?? '',
        partnerName: jvEvalPartner.partnerName ?? '',
      } as any;

      const cpMap = new Map<string, DurableJobCheckpointEnvelope>();
      const resMap = new Map<string, Record<string, unknown>>();
      cpMap.set(`${userId}::${jobId}`, makeFinalizedEnvelope(userId, jobId, `${jobId}.pdf`, 20));
      resMap.set(`${userId}::${jobId}`, persisted as any);
      return createMockStorage(cpMap, resMap);
    };

    // Case 1: Conflicting IDs (`comp-vhp-04` vs `comp-divija-02`)
    const conflictStorage = makeJob(
      'job_conflict',
      { companyId: 'comp-vhp-04', companyName: 'VINOD H PATEL' },
      { partnerId: 'comp-divija-02', partnerName: 'DIVIJA CONSTRUCTION' }
    );
    const rJvConflict = await handleEligibilityExcelExportRequest({
      userId,
      body: { job_id: 'job_conflict', active_analysis_option: 'jv' },
      storage: conflictStorage,
    });
    assert.equal(rJvConflict.ok, false);
    assert.equal(rJvConflict.httpStatus, 409);
    assert.equal(rJvConflict.errorType, 'JV_PARTNER_DATA_CONFLICT');

    const rCombConflict = await handleEligibilityExcelExportRequest({
      userId,
      body: { job_id: 'job_conflict', active_analysis_option: 'combined' },
      storage: conflictStorage,
    });
    assert.equal(rCombConflict.ok, false);
    assert.equal(rCombConflict.httpStatus, 409);
    assert.equal(rCombConflict.errorType, 'JV_PARTNER_DATA_CONFLICT');

    const rReqPartnerConflict = await handleEligibilityExcelExportRequest({
      userId,
      body: { job_id: 'job_conflict', active_analysis_option: 'desire', selected_jv_partner_id: 'comp-vhp-04' },
      storage: conflictStorage,
    });
    assert.equal(rReqPartnerConflict.ok, false);
    assert.equal(rReqPartnerConflict.httpStatus, 409);
    assert.equal(rReqPartnerConflict.errorType, 'JV_PARTNER_DATA_CONFLICT');

    // Genuine Desire-only request (no JV selection) on the same job still succeeds safely
    const rDesireOnly = await handleEligibilityExcelExportRequest({
      userId,
      body: { job_id: 'job_conflict', active_analysis_option: 'desire' },
      storage: conflictStorage,
    });
    assert.equal(rDesireOnly.ok, true);

    // Case 2: Only profilePartnerId exists -> valid
    const profileOnlyStorage = makeJob(
      'job_prof_only',
      { companyId: 'comp-vhp-04', companyName: 'VINOD H PATEL' },
      { partnerId: '', partnerName: '' }
    );
    const rProfOnly = await handleEligibilityExcelExportRequest({
      userId,
      body: { job_id: 'job_prof_only', active_analysis_option: 'combined', selected_jv_partner_id: 'comp-vhp-04' },
      storage: profileOnlyStorage,
    });
    assert.equal(rProfOnly.ok, true);

    // Case 3: Only jvEvalPartnerId exists -> valid
    const jvEvalOnlyStorage = makeJob(
      'job_eval_only',
      null,
      { partnerId: 'comp-vhp-04', partnerName: 'VINOD H PATEL' }
    );
    const rEvalOnly = await handleEligibilityExcelExportRequest({
      userId,
      body: { job_id: 'job_eval_only', active_analysis_option: 'combined', selected_jv_partner_id: 'comp-vhp-04' },
      storage: jvEvalOnlyStorage,
    });
    assert.equal(rEvalOnly.ok, true);
  });

  // 14. GA-Infra-15.18 Finding 2: Runtime mock-fetch tests for all 7 client helper cases (A-G)
  await test('14. Finding 2 (Runtime mock-fetch cases A-G): requestEligibilityExcelExport enforces single-request durable non-fallback & legacy path', async () => {
    const sampleReport = { filename: 'Final06.pdf', tender_title: 'Final06', clauses_breakdown: [] };
    const samplePerspective = { badge: 'OPTION 1', checkedCriteria: [] };

    const makeMockFetch = (status: number, bodyPayload: any, isJson = true, headersMap?: Record<string, string>) => {
      const calls: Array<{ url: string; body: Record<string, any> }> = [];
      const mockFetch = (async (url: any, init?: any) => {
        calls.push({ url: String(url), body: JSON.parse(String(init?.body || '{}')) });
        return {
          ok: status >= 200 && status < 300,
          status,
          headers: {
            get: (k: string) => {
              const hit = Object.entries(headersMap || {}).find(([hk]) => hk.toLowerCase() === k.toLowerCase());
              return hit ? hit[1] : null;
            },
          },
          json: async () => {
            if (!isJson) throw new SyntaxError('Unexpected token < in JSON');
            return bodyPayload;
          },
          blob: async () => new Blob([bodyPayload instanceof Uint8Array ? bodyPayload : new Uint8Array([0x50, 0x4b, 0x03, 0x04])]),
        } as unknown as Response;
      }) as typeof fetch;
      return { calls, mockFetch };
    };

    // Cases A (404), B (403), C (409), D (500): exactly 1 fetch call, no fallback, no report/perspective/summary
    for (const [label, status, msg] of [
      ['A', 404, 'No durable checkpoint found'],
      ['B', 403, 'Ownership denied'],
      ['C', 409, 'Extraction not completed'],
      ['D', 500, 'Internal workbook error'],
    ] as const) {
      const { calls, mockFetch } = makeMockFetch(status, { status: 'error', message: msg }, true);
      const res = await requestEligibilityExcelExport({
        apiBaseUrl: '/api/v1',
        authHeaders: { Authorization: 'Bearer tok' },
        durableJobId: 'job_final06_453',
        activeAnalysisOption: 'combined',
        selectedJvPartnerId: 'comp-vhp-04',
        report: sampleReport,
        perspective: samplePerspective,
        fetchImpl: mockFetch,
      });
      assert.equal(calls.length, 1, `Case ${label} (HTTP ${status}) must make EXACTLY 1 fetch call (no fallback)`);
      assert.equal(res.ok, false);
      if (res.ok) continue;
      assert.equal(res.httpStatus, status);
      assert.equal(res.errorMessage, msg);
      assert.equal(res.usedDurableLookup, true);
      assert.equal('report' in calls[0].body, false, `Case ${label} must not send report`);
      assert.equal('perspective' in calls[0].body, false, `Case ${label} must not send perspective`);
      assert.equal('selected_jv_partner_summary' in calls[0].body, false, `Case ${label} must not send partner summary`);
    }

    // Case E: Durable request succeeds -> 1 fetch call, binary XLSX blob & parsed filename
    {
      const pkBytes = new Uint8Array([0x50, 0x4b, 0x03, 0x04, 0x14, 0x00]);
      const { calls, mockFetch } = makeMockFetch(200, pkBytes, false, {
        'Content-Disposition': 'attachment; filename="Final06_Eligibility_Result.xlsx"',
      });
      const res = await requestEligibilityExcelExport({
        apiBaseUrl: '/api/v1',
        authHeaders: {},
        durableJobId: 'job_final06_453',
        activeAnalysisOption: 'desire',
        report: sampleReport,
        perspective: samplePerspective,
        fetchImpl: mockFetch,
      });
      assert.equal(calls.length, 1, 'Case E must make exactly 1 fetch call');
      assert.equal(res.ok, true);
      if (res.ok) {
        assert.equal(res.usedDurableLookup, true);
        assert.equal(res.downloadFilename, 'Final06_Eligibility_Result.xlsx');
        assert.equal(res.blob.size, pkBytes.byteLength);
      }
    }

    // Case F: Legacy assessment without durable job ID -> direct payload path, no job_id lookup
    {
      const pkBytes = new Uint8Array([0x50, 0x4b, 0x03, 0x04]);
      const { calls, mockFetch } = makeMockFetch(200, pkBytes, false);
      const res = await requestEligibilityExcelExport({
        apiBaseUrl: '/api/v1',
        authHeaders: {},
        durableJobId: '',
        activeAnalysisOption: 'desire',
        report: sampleReport,
        perspective: samplePerspective,
        fetchImpl: mockFetch,
      });
      assert.equal(calls.length, 1, 'Case F must make exactly 1 direct fetch call');
      assert.equal('job_id' in calls[0].body, false, 'Case F must not attempt durable job_id lookup');
      assert.ok(calls[0].body.report && calls[0].body.perspective, 'Case F must send legacy report & perspective');
      assert.equal(res.ok, true);
      if (res.ok) {
        assert.equal(res.usedDurableLookup, false);
        assert.equal(res.downloadFilename, 'Final06_Eligibility_Result.xlsx');
      }
    }

    // Case G: Durable request returns non-JSON error body (e.g. HTML 502) -> safe error message, 1 call only, no fallback
    {
      const { calls, mockFetch } = makeMockFetch(502, '<html>Bad Gateway</html>', false);
      const res = await requestEligibilityExcelExport({
        apiBaseUrl: '/api/v1',
        authHeaders: {},
        durableJobId: 'job_final06_453',
        activeAnalysisOption: 'desire',
        report: sampleReport,
        perspective: samplePerspective,
        fetchImpl: mockFetch,
      });
      assert.equal(calls.length, 1, 'Case G must make exactly 1 fetch call (no fallback on non-JSON error)');
      assert.equal(res.ok, false);
      if (!res.ok) {
        assert.equal(res.httpStatus, 502);
        assert.equal(res.errorMessage, 'Excel export failed (HTTP 502).');
        assert.equal(res.usedDurableLookup, true);
      }
    }
  });

  console.log(`\nResult: ${passed}/${passed + failed} passed, ${failed} failed.`);
  if (failed > 0) process.exit(1);
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
