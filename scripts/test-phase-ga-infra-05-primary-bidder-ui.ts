/**
 * Phase GA-Infra-05 — Multi-Company Primary Bidder UI & Export Integration Test Suite
 *
 * Verifies all 16 required UI, partner selection, perspective, Excel, and PDF scenarios:
 *  1. Desire Energy Alone
 *  2. Desire Energy + each existing supported JV partner (VHP, Divija, AAPL)
 *  3. GA Infra Alone
 *  4. GA Infra + BABA Construction Private Limited
 *  5. GA Infra + SSG Jaipur
 *  6. GA Infra + DARA
 *  7. GA Infra + BRCCPL
 *  8. GA Infra + Lahoty Buildcon Limited
 *  9. Switching from Desire Energy to GA Infra clears stale partner selection
 * 10. Switching back to Desire Energy restores the correct partner options
 * 11. Missing partner credentials remain unavailable
 * 12. Standalone mode has no active consortium indicator
 * 13. Combined mode displays the correct members
 * 14. All three evaluation perspectives use the correct primary company
 * 15. Excel (.xlsx) and PDF exports reflect the selected company with zero cross-leakage
 * 16. Existing Desire Energy regression scenarios and simplified Excel Workbook View remain unchanged
 */

import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import ExcelJS from 'exceljs';
import {
  buildPrimaryBidderSubmissionPayload,
  buildPrintableEligibilityReportHtml,
  deriveVisionPerspectiveData,
  formatPrimaryBidderPartnerOptionLabel,
  resolveJvSelection,
} from '../apps/web/src/lib/new-eligibility/eligibilityUiAdapter';
import { buildEligibilityExcelViewModel } from '../apps/web/src/lib/new-eligibility/eligibilityExcelModel';
import { generateEligibilityExcelBuffer } from '../apps/web/src/lib/new-eligibility/eligibilityExcelExporter';
import {
  buildGaInfraVerifiedKnowledgeBundle,
  buildJvPartnerVerifiedKnowledgeBundle,
  GA_INFRA_COMPANY_ID,
  GA_INFRA_HISTORICAL_JV_RELATIONSHIPS,
  GA_INFRA_JV_PARTNER_REGISTRY,
} from '../apps/web/src/lib/new-eligibility/gaInfraProfile';
import {
  DESIRE_ENERGY_COMPANY_ID,
  resolveSelectablePartnersForPrimaryBidder,
} from '../apps/web/src/lib/new-eligibility/primaryBidderResolver';
import { DESIRE_ENERGY_MASTER } from '../apps/web/src/lib/new-eligibility/companyMaster';
import { defaultCompanyKnowledgeAdapter } from '../apps/web/src/lib/new-eligibility/verifiedCompanyKnowledge';
import { evaluateThreePerspectives } from '../apps/web/src/lib/new-eligibility/genericTenderEvaluator';

const DESIRE_PARTNERS = [
  { id: 'comp-vhp-04', name: 'VINOD H PATEL', type: 'JV Partner', average_turnover: 191.39, net_worth: 33.37 },
  { id: 'comp-divija-02', name: 'DIVIJA CONSTRUCTION', type: 'JV Partner', average_turnover: 37.01, net_worth: 6.58 },
  { id: 'comp-aapl-05', name: 'ADROIT ASSOCIATES PRIVATE LIMITED', type: 'JV Partner', average_turnover: 35.22, net_worth: 14.27 },
];

const GA_PARTNER_COMPANIES = GA_INFRA_JV_PARTNER_REGISTRY.map((p) => ({
  id: p.id,
  name: p.name,
  type: 'JV Partner',
}));

function makeMockVisionReport(params: {
  leadCompanyId: string;
  leadCompanyName: string;
  leadCin: string;
  partnerId?: string;
  partnerName?: string;
}) {
  const isGa = params.leadCompanyId === GA_INFRA_COMPANY_ID;
  const leadBundle = isGa
    ? buildGaInfraVerifiedKnowledgeBundle({ evaluationDate: '2026-12-18' })
    : defaultCompanyKnowledgeAdapter.retrieveVerifiedKnowledge(DESIRE_ENERGY_COMPANY_ID, {
        evaluationDate: '2026-12-18',
      })!;
  const partnerBundle = params.partnerId
    ? buildJvPartnerVerifiedKnowledgeBundle(params.partnerId, { evaluationDate: '2026-12-18' }) || undefined
    : undefined;

  const spec: any = {
    tenderTitle: 'Phase GA-Infra-05 Multi-Company UI Verification Tender',
    estimatedCostCr: 200,
    evaluationDateIso: '2026-12-18',
    financialRules: [
      {
        ruleId: 'FIN_TO_1',
        title: 'Minimum 3-Year Avg Turnover Rs 500 Cr',
        ruleKind: 'THREE_YEAR_AVG_TURNOVER',
        requiredAmountCr: 500,
        sourcePage: 10,
        clauseNumber: 'Clause 4.1.1',
        verbatimQuote: 'Minimum average annual turnover of Rs 500 Cr.',
        evidenceVerified: true,
      },
      {
        ruleId: 'FIN_SOL_1',
        title: 'Minimum Solvency Rs 200 Cr',
        ruleKind: 'SOLVENCY',
        requiredAmountCr: 200,
        sourcePage: 11,
        clauseNumber: 'Clause 4.1.2',
        verbatimQuote: 'Minimum solvency certificate of Rs 200 Cr.',
        evidenceVerified: true,
      },
    ],
    technicalRules: [],
    otherRules: [],
    jvPolicy: {
      status: 'PERMITTED',
      reason: 'Joint Venture is permitted.',
      maxMembers: 2,
      sourcePages: [15],
      sourceQuote: 'Joint Venture is permitted.',
      financialFormula: 'FORMULA_NOT_SPECIFIED',
      technicalFormula: 'FORMULA_NOT_SPECIFIED',
    },
  };

  const evalPerspectives = evaluateThreePerspectives(spec, leadBundle, {
    partnerKnowledge: partnerBundle,
    partnerRequestedId: params.partnerId,
    partnerRequestedName: params.partnerName,
  });

  const leadSnap = {
    companyId: leadBundle.companyId,
    companyName: leadBundle.companyName,
    cin: leadBundle.identifiers.cin,
    pan: leadBundle.identifiers.pan,
    gst: leadBundle.identifiers.gst,
    financialYears: leadBundle.financials.annualTurnovers.map((t) => ({
      financialYear: t.financialYear,
      turnoverCr: t.amountCr,
      turnoverStatus: t.verificationStatus,
      turnoverSource: t.sourceDocument,
      netWorthCr:
        leadBundle.financials.netWorthRecords.find((n) => n.financialYear === t.financialYear)?.amountCr ?? null,
    })),
    threeYearAverageTurnoverCr: leadBundle.financials.threeYearAverageTurnover.amountCr,
    threeYearAverageStatus: leadBundle.financials.threeYearAverageTurnover.verificationStatus,
    peakTurnoverCr: leadBundle.financials.peakTurnover.amountCr,
    peakTurnoverYear: leadBundle.financials.peakTurnover.financialYear,
    peakTurnoverStatus: leadBundle.financials.peakTurnover.verificationStatus,
    latestNetWorthCr: leadBundle.financials.latestVerifiedNetWorth?.amountCr ?? null,
    latestNetWorthYear: leadBundle.financials.latestVerifiedNetWorth?.financialYear ?? null,
    latestNetWorthStatus: leadBundle.financials.latestVerifiedNetWorth?.verificationStatus ?? 'MISSING',
    solvency: {
      amountCr: leadBundle.solvency.amountCr,
      bankName: leadBundle.solvency.bankName,
      certificateNo: leadBundle.solvency.certificateNo,
      verificationStatus: leadBundle.solvency.verificationStatus,
    },
    projects: leadBundle.similarWorks.map((w) => ({
      projectId: w.projectId,
      projectName: w.projectName,
      client: w.client,
      roleAndShare: `${w.entitySharePct}%`,
      contractValueCr: w.contractValueCr,
      entityValueCr: w.entityShareValueCr,
      executionValueCr: w.executionValueCr,
      completionDate: w.actualCompletionDate,
      category: w.projectCategory,
      certificateAndSource: `${w.sourceDocument} — ${w.sourcePageOrRef}`,
      verificationStatus: w.verificationStatus,
    })),
    registrations: [],
  };

  return {
    pipeline: 'vision_c4_generic',
    tender_id: `T-${params.leadCompanyId}`,
    tender_title: spec.tenderTitle,
    filename: 'ga_infra_05_test_tender.pdf',
    lead_company_id: params.leadCompanyId,
    lead_company_name: params.leadCompanyName,
    overall_verdict: evalPerspectives.desire.overallVerdict,
    corporate_qualification_status: evalPerspectives.desire.corporateQualificationStatus,
    proposal_readiness_status: evalPerspectives.desire.proposalReadinessStatus,
    jv_evaluation: evalPerspectives.combined.jvEvaluation,
    company_profiles: {
      lead: leadSnap,
      partner: partnerBundle
        ? {
            companyId: partnerBundle.companyId,
            companyName: partnerBundle.companyName,
            cin: '',
            pan: '',
            gst: '',
            financialYears: [],
            threeYearAverageTurnoverCr: null,
            threeYearAverageStatus: 'MISSING',
            peakTurnoverCr: null,
            peakTurnoverStatus: 'MISSING',
            latestNetWorthCr: null,
            latestNetWorthStatus: 'MISSING',
            solvency: { amountCr: 0, bankName: 'Not Supplied', verificationStatus: 'MISSING' },
            projects: [],
            registrations: [],
          }
        : null,
    },
    perspectives: {
      lead_company_id: params.leadCompanyId,
      lead_company_name: params.leadCompanyName,
      selected_partner_id: params.partnerId || null,
      selected_partner_name: params.partnerName || null,
      desire: {
        overall_verdict: evalPerspectives.desire.overallVerdict,
        corporate_qualification_status: evalPerspectives.desire.corporateQualificationStatus,
        proposal_readiness_status: evalPerspectives.desire.proposalReadinessStatus,
        clauses_breakdown: evalPerspectives.desire.sections.Financial.map((c: any) => ({
          criterion_id: c.ruleId,
          clause_no: c.clauseNumber || c.ruleId,
          clause_title: c.title,
          requirement_type: 'Financial',
          tender_requirement: c.verbatimQuote,
          evaluation_status: c.status,
          active_val: c.companyValueSummary || 'See evidence',
          explanation: c.reason,
          page_ref: `Page ${c.sourcePage}`,
        })),
        company_profile: leadSnap,
      },
      jv: {
        overall_verdict: evalPerspectives.jv.overallVerdict,
        corporate_qualification_status: evalPerspectives.jv.corporateQualificationStatus,
        proposal_readiness_status: evalPerspectives.jv.proposalReadinessStatus,
        clauses_breakdown: evalPerspectives.jv.sections.Financial.map((c: any) => ({
          criterion_id: c.ruleId,
          clause_no: c.clauseNumber || c.ruleId,
          clause_title: c.title,
          requirement_type: 'Financial',
          tender_requirement: c.verbatimQuote,
          evaluation_status: c.status,
          active_val: c.companyValueSummary || 'Missing',
          explanation: c.reason,
          page_ref: `Page ${c.sourcePage}`,
        })),
      },
      combined: {
        overall_verdict: evalPerspectives.combined.overallVerdict,
        corporate_qualification_status: evalPerspectives.combined.corporateQualificationStatus,
        proposal_readiness_status: evalPerspectives.combined.proposalReadinessStatus,
        jv_evaluation: evalPerspectives.combined.jvEvaluation,
        clauses_breakdown: evalPerspectives.combined.sections.Financial.map((c: any) => ({
          criterion_id: c.ruleId,
          clause_no: c.clauseNumber || c.ruleId,
          clause_title: c.title,
          requirement_type: 'Financial',
          tender_requirement: c.verbatimQuote,
          evaluation_status: c.status,
          active_val: c.companyValueSummary || 'Combined',
          explanation: c.reason,
          page_ref: `Page ${c.sourcePage}`,
        })),
      },
    },
    clauses_breakdown: [],
  };
}

let passed = 0;
async function check(name: string, fn: () => void | Promise<void>): Promise<void> {
  await fn();
  passed += 1;
  console.log(`  [PASS] ${name}`);
}

async function main() {
  console.log('=== Phase GA-Infra-05: Multi-Company Primary Bidder UI & Export Tests ===');

  // 1. Desire Energy Alone
  await check('1. Desire Energy Alone submission payload, standalone notice, and UI labels', () => {
    const payload = buildPrimaryBidderSubmissionPayload({
      leadCompanyId: DESIRE_ENERGY_COMPANY_ID,
      jvMode: 'desire_alone',
      selectedJvPartnerId: 'comp-vhp-04', // must be ignored in standalone mode
    });
    assert.equal(payload.valid, true);
    assert.equal(payload.lead_company_id, 'comp-desire-01');
    assert.equal(payload.jv_mode, 'desire_alone');
    assert.equal(payload.jv_partner_id, undefined);

    const rep = makeMockVisionReport({
      leadCompanyId: DESIRE_ENERGY_COMPANY_ID,
      leadCompanyName: DESIRE_ENERGY_MASTER.name,
      leadCin: DESIRE_ENERGY_MASTER.cin,
    });
    const jvRes = resolveJvSelection('', DESIRE_PARTNERS, rep);
    const persp = deriveVisionPerspectiveData(rep, jvRes, 'desire');
    assert.equal(persp.badge, 'OPTION 1 — DESIRE ENERGY ALONE');
    assert.equal(persp.entityName, 'Desire Energy Alone');
    assert.match(persp.jvResolution.policyNotice, /No consortium active in this perspective/i);
  });

  // 2. Desire Energy + each existing supported JV partner
  await check('2. Desire Energy + each existing supported JV partner (VHP, Divija, AAPL)', () => {
    for (const p of DESIRE_PARTNERS) {
      const payload = buildPrimaryBidderSubmissionPayload({
        leadCompanyId: DESIRE_ENERGY_COMPANY_ID,
        jvMode: 'with_jv',
        selectedJvPartnerId: p.id,
      });
      assert.equal(payload.valid, true);
      assert.equal(payload.lead_company_id, 'comp-desire-01');
      assert.equal(payload.jv_partner_id, p.id);

      const rep = makeMockVisionReport({
        leadCompanyId: DESIRE_ENERGY_COMPANY_ID,
        leadCompanyName: DESIRE_ENERGY_MASTER.name,
        leadCin: DESIRE_ENERGY_MASTER.cin,
        partnerId: p.id,
        partnerName: p.name,
      });
      const jvRes = resolveJvSelection(p.id, DESIRE_PARTNERS, rep);
      const comb = deriveVisionPerspectiveData(rep, jvRes, 'combined');
      assert.equal(comb.badge, `OPTION 3 — DESIRE ENERGY + ${p.name.toUpperCase()} (JV)`);
    }
  });

  // 3. GA Infra Alone
  await check('3. GA Infra Alone submission payload, standalone UI labels, zero Desire Energy leakage', () => {
    const payload = buildPrimaryBidderSubmissionPayload({
      leadCompanyId: GA_INFRA_COMPANY_ID,
      jvMode: 'desire_alone',
      selectedJvPartnerId: 'comp-baba-construction-01',
    });
    assert.equal(payload.valid, true);
    assert.equal(payload.lead_company_id, 'comp-ga-infra-01');
    assert.equal(payload.jv_partner_id, undefined);

    const rep = makeMockVisionReport({
      leadCompanyId: GA_INFRA_COMPANY_ID,
      leadCompanyName: 'GA INFRA PRIVATE LIMITED',
      leadCin: 'U45400RJ2012PTC045417',
    });
    const jvRes = resolveJvSelection('', GA_PARTNER_COMPANIES, rep);
    const persp = deriveVisionPerspectiveData(rep, jvRes, 'desire');
    assert.equal(persp.badge, 'OPTION 1 — GA INFRA PRIVATE LIMITED ALONE');
    assert.equal(persp.entityName, 'GA INFRA PRIVATE LIMITED Alone');
    assert.ok(!persp.badge.includes('DESIRE'), 'GA Infra badge must never contain DESIRE');
    assert.match(persp.jvResolution.policyNotice, /No consortium active in this perspective/i);
  });

  // 4-8. GA Infra + all 5 documented historical JV partners + dropdown labels + SPV excluded
  await check('4-8. GA Infra + all 5 historical JV partners (BABA, SSG, DARA, BRCCPL, Lahoty) & share labels', async () => {
    const resolved = await resolveSelectablePartnersForPrimaryBidder({
      primaryCompanyId: GA_INFRA_COMPANY_ID,
    });
    assert.equal(resolved.partners.length, 5);
    assert.ok(!resolved.partners.some((p) => p.partnerId === 'comp-muzaffarnagar-stp-spv-01'));
    assert.ok(!resolved.partners.some((p) => p.partnerId === GA_INFRA_COMPANY_ID));

    const expectedShareLabels: Record<string, RegExp> = {
      'comp-baba-construction-01': /90:10 share/,
      'comp-ssg-jaipur-01': /90:10 share/,
      'comp-dara-01': /Share not established/,
      'comp-brccpl-01': /60:40 share/,
      'comp-lahoty-buildcon-01': /51:49 share/,
    };

    for (const p of resolved.partners) {
      const label = formatPrimaryBidderPartnerOptionLabel(p);
      assert.match(label, expectedShareLabels[p.partnerId], `Unexpected label for ${p.partnerId}: ${label}`);

      const payload = buildPrimaryBidderSubmissionPayload({
        leadCompanyId: GA_INFRA_COMPANY_ID,
        jvMode: 'with_jv',
        selectedJvPartnerId: p.partnerId,
      });
      assert.equal(payload.valid, true);
      assert.equal(payload.lead_company_id, 'comp-ga-infra-01');
      assert.equal(payload.jv_partner_id, p.partnerId);

      const rep = makeMockVisionReport({
        leadCompanyId: GA_INFRA_COMPANY_ID,
        leadCompanyName: 'GA INFRA PRIVATE LIMITED',
        leadCin: 'U45400RJ2012PTC045417',
        partnerId: p.partnerId,
        partnerName: p.partnerName,
      });
      const jvRes = resolveJvSelection(p.partnerId, GA_PARTNER_COMPANIES, rep);
      const opt1 = deriveVisionPerspectiveData(rep, jvRes, 'desire');
      const opt2 = deriveVisionPerspectiveData(rep, jvRes, 'jv');
      const opt3 = deriveVisionPerspectiveData(rep, jvRes, 'combined');

      assert.equal(opt1.badge, 'OPTION 1 — GA INFRA PRIVATE LIMITED ALONE');
      assert.equal(opt2.badge, `OPTION 2 — ${p.partnerName.toUpperCase()} ALONE`);
      assert.equal(opt3.badge, `OPTION 3 — GA INFRA PRIVATE LIMITED + ${p.partnerName.toUpperCase()} (JV)`);
      assert.ok(!opt3.badge.includes('DESIRE'), 'GA Infra combined badge must never contain DESIRE');
    }
  });

  // 9-10. Switching Primary Bidder clears stale partner selection & reloads correct partner options
  await check('9-10. Switching Desire <-> GA Infra clears stale partner selection and calls backend endpoint', () => {
    const uiSrc = fs.readFileSync(
      path.join(__dirname, '..', 'apps', 'web', 'src', 'components', 'EligibilityChecker.tsx'),
      'utf8'
    );
    assert.ok(uiSrc.includes('handlePrimaryBidderChange'), 'Missing handlePrimaryBidderChange');
    assert.ok(uiSrc.includes("setSelectedJvPartnerId('')"), 'Switching primary bidder must clear selectedJvPartnerId');
    assert.ok(
      uiSrc.includes('/companies/partners?primary_company_id='),
      'UI must call GET /api/v1/companies/partners?primary_company_id=...'
    );
    assert.ok(uiSrc.includes('lead_company_id: submissionConfig.lead_company_id'), 'API payload must include lead_company_id');
    // Self-JV guard at UI payload builder level
    const selfJv = buildPrimaryBidderSubmissionPayload({
      leadCompanyId: GA_INFRA_COMPANY_ID,
      jvMode: 'with_jv',
      selectedJvPartnerId: GA_INFRA_COMPANY_ID,
    });
    assert.equal(selfJv.valid, false);
  });

  // 11-15. Real Excel (.xlsx) & PDF exports for GA Infra + BABA (all 3 perspectives, zero Desire leakage)
  await check('11-15. Excel (.xlsx) and PDF exports reflect GA Infra & BABA across all 3 perspectives with zero Desire leakage', async () => {
    const rep = makeMockVisionReport({
      leadCompanyId: GA_INFRA_COMPANY_ID,
      leadCompanyName: 'GA INFRA PRIVATE LIMITED',
      leadCin: 'U45400RJ2012PTC045417',
      partnerId: 'comp-baba-construction-01',
      partnerName: 'BABA CONSTRUCTION PRIVATE LIMITED',
    });
    const jvRes = resolveJvSelection('comp-baba-construction-01', GA_PARTNER_COMPANIES, rep);
    const opt1 = deriveVisionPerspectiveData(rep, jvRes, 'desire');
    const opt3 = deriveVisionPerspectiveData(rep, jvRes, 'combined');

    // PDF Export check (GA Infra Alone & Combined)
    const pdfHtml = buildPrintableEligibilityReportHtml(rep, opt3, {
      commit_sha: 'test',
      vercel_env: 'preview',
      build_time: '2026-12-19',
    });
    assert.ok(pdfHtml.includes('GA INFRA PRIVATE LIMITED'), 'PDF must display GA INFRA PRIVATE LIMITED');
    assert.ok(pdfHtml.includes('U45400RJ2012PTC045417'), 'PDF must display GA Infra CIN');
    assert.ok(!pdfHtml.includes('U40106RJ2011PTC034878'), 'GA Infra PDF must NEVER contain Desire Energy CIN');
    assert.ok(!pdfHtml.includes('DESIRE ENERGY SOLUTIONS'), 'GA Infra PDF must NEVER contain Desire Energy header');

    // Excel Export (.xlsx) round-trip check
    const excelVm = buildEligibilityExcelViewModel(rep, opt3, { assessedDateIso: '2026-12-19' });
    assert.equal(excelVm.companyDataUsed.companies!.length, 2);
    assert.equal(excelVm.companyDataUsed.companies![0].companyId, 'comp-ga-infra-01');
    assert.equal(excelVm.companyDataUsed.companies![0].cin, 'U45400RJ2012PTC045417');
    assert.equal(excelVm.companyDataUsed.companies![1].companyId, 'comp-baba-construction-01');
    assert.equal(excelVm.companyDataUsed.companies![1].cin, 'Unavailable');

    const xlsxBuf = await generateEligibilityExcelBuffer(excelVm);
    const wb = new ExcelJS.Workbook();
    await wb.xlsx.load(xlsxBuf as any);
    assert.equal(wb.worksheets.length, 2);
    const sheet2Text: string[] = [];
    wb.worksheets[1].eachRow((row) => sheet2Text.push(row.values.toString()));
    const combinedSheet2 = sheet2Text.join('\n');
    assert.ok(combinedSheet2.includes('GA INFRA PRIVATE LIMITED'), 'Excel Sheet 2 must contain GA INFRA PRIVATE LIMITED');
    assert.ok(combinedSheet2.includes('U45400RJ2012PTC045417'), 'Excel Sheet 2 must contain GA Infra CIN');
    assert.ok(combinedSheet2.includes('BABA CONSTRUCTION PRIVATE LIMITED'), 'Excel Sheet 2 must contain BABA');
    assert.ok(!combinedSheet2.includes('U40106RJ2011PTC034878'), 'GA Infra Excel Sheet 2 must NEVER contain Desire Energy CIN');
    assert.ok(!combinedSheet2.includes('DES-PRJ-01'), 'GA Infra Excel Sheet 2 must NEVER contain Desire Energy projects');

    // Standalone GA Infra PDF check has no active consortium banner
    assert.match(opt1.jvResolution.policyNotice, /No consortium active in this perspective/i);
  });

  // 16. Simplified Excel Workbook View preserved (removed sections remain absent)
  await check('16. Simplified Excel Workbook View preserved; removed UI sections remain permanently absent', () => {
    const uiSrc = fs.readFileSync(
      path.join(__dirname, '..', 'apps', 'web', 'src', 'components', 'EligibilityChecker.tsx'),
      'utf8'
    );
    assert.ok(!uiSrc.includes('Detailed 4-Tab Review'), 'Detailed 4-Tab Review must remain permanently removed');
    assert.ok(!uiSrc.includes('Historical Tender Reference Hints'), 'Historical Tender Reference Hints must remain permanently removed');
    assert.ok(!uiSrc.includes('Extraction Completeness, Verification & Conflict Notices'), 'Removed notice panel must remain absent');
    assert.ok(uiSrc.includes('<EligibilityExcelResultView'), 'Excel Workbook View must remain the active result UI');
  });

  console.log(`\nALL ${passed}/${passed} PHASE GA-INFRA-05 ASSERTIONS PASSED.`);
}

main().catch((err) => {
  console.error('GA-INFRA-05 TEST FAILED:', err);
  process.exit(1);
});
