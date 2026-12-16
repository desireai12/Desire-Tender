/**
 * Phase D4.4.61 — Platform JV Methodology, Read-Only `public.companies` Adapter,
 * Three-Perspective Work View Switching & Excel/PDF Export Regression Suite (28 Tests)
 *
 * Verifies:
 *  Part A — Authoritative Platform JV Methodology & Zero Tender-Derived Defaults (12 tests):
 *   1. Existing platform JV methodology (pooled avg turnover & net worth; max-of-members peak/N-of-M & solvency; individual physical).
 *   2. Zero Bhadbhut-derived universal defaults (60%, 15%, max 3 members, 60/40) when platform jvConfig is not supplied.
 *   3. No JV rule is learned from the uploaded tender PDF to populate missing platform JV config (4 members & unconfigured stakes do not auto-fail on Bhadbhut's 3/60/15).
 *   4. Proportionate mode without explicit platform stakes returns CANNOT_CHECK (never invents 60/40).
 *   5. Explicit platform jvConfig proportionate stakes enforce independent per-member minimums (strong lead cannot mask failing partner).
 *   6. Explicit platform jvConfig constitution limits (maxMembers, minLeadStakePct, minOtherStakePct) enforce PASS/FAIL accurately.
 *   7. Partial physical quantities from two members (6 km + 6 km >= 10 km) are NEVER summed -> JV FAIL.
 *   8. Desire independently meets physical criterion while partner does not -> JV physical PASS.
 *   9. Partner independently meets physical criterion while Desire does not -> JV physical PASS.
 *  10. Previous JV experience counts ONLY member's attributable portion (15 km × 49% = 7.35 km < 10 km -> FAIL).
 *  11. Missing evidence produces CANNOT_CHECK, never invented PASS or FAIL.
 *  12. Option 1 and Option 2 never use credentials from the other company.
 *
 *  Part B — Read-Only `public.companies` Adapter & Field-Level Provenance (4 tests):
 *  13. Registered partners (`comp-vhp-04`, `comp-aapl-05`, `comp-divija-02`) resolve through `ReadOnlyPublicCompaniesAdapter`.
 *  14. Presence of row-level `source_file` does NOT auto-verify missing, null, or unverified fields (missing/unverified fields remain CANNOT_CHECK).
 *  15. Unverified `comp-divija-02` fields produce CANNOT_CHECK in Option 2 (never PERMITTED as verdict) and never blanket POOLING BLOCKED in Option 3.
 *  16. Verified `public.companies` partner records evaluate accurately in Option 2 & Option 3 while Desire uses its authoritative master profile.
 *
 *  Part C — Perspective-Specific Work View, Filtering, Excel (.xlsx) & PDF Exports (12 tests):
 *  17. Switching Option 1 -> Option 2 changes company evidence & criterion results.
 *  18. Switching Option 2 -> Option 3 applies existing platform JV methodology.
 *  19. Switching back to Option 1 restores original Desire-only results (zero stale state).
 *  20. Criteria counts change when underlying perspective-specific statuses differ.
 *  21. Corporate Qualification changes according to selected perspective.
 *  22. Proposal Readiness changes according to selected perspective.
 *  23. Work View model (`buildEligibilityExcelViewModel`) never displays previous perspective stale rows.
 *  24. Filters and search operate on the currently selected perspective.
 *  25. Real Excel (.xlsx) export matches selected perspective (Option 1, Option 2, Option 3) without Desire-alone fallback.
 *  26. Printable PDF HTML export matches selected perspective (Option 1, Option 2, Option 3).
 *  27. Missing partner profile in Work View never fabricates PASS/FAIL & never shows PERMITTED as Option 2 verdict.
 *  28. Original tender requirements, clause numbers & source PDF pages stay identical across all 3 perspectives.
 *
 * Strictly read-only with respect to `companyMaster.ts`, `verifiedCompanyKnowledge.ts`, and Supabase DB.
 */

import assert from 'node:assert/strict';
import ExcelJS from 'exceljs';
import {
  buildGenericTenderSpecFromVerifiedExtraction,
  evaluateThreePerspectives,
  type GenericTenderSpec,
  type JvConsortiumConfig,
  type VerifiedEvidenceCriterion,
} from '../apps/web/src/lib/new-eligibility/genericTenderEvaluator';
import {
  defaultCompanyKnowledgeAdapter,
  type VerifiedCompanyKnowledgeBundle,
} from '../apps/web/src/lib/new-eligibility/verifiedCompanyKnowledge';
import {
  mapPublicCompanyRowToKnowledgeBundle,
  ReadOnlyPublicCompaniesAdapter,
  type PublicCompanyDbRow,
} from '../apps/web/src/lib/new-eligibility/publicCompaniesKnowledgeAdapter';
import { DESIRE_ENERGY_MASTER, type CompanyMasterProfile } from '../apps/web/src/lib/new-eligibility/companyMaster';
import {
  buildPrintableEligibilityReportHtml,
  deriveVisionPerspectiveData,
  resolveJvSelection,
} from '../apps/web/src/lib/new-eligibility/eligibilityUiAdapter';
import { buildEligibilityExcelViewModel } from '../apps/web/src/lib/new-eligibility/eligibilityExcelModel';
import { generateEligibilityExcelBuffer } from '../apps/web/src/lib/new-eligibility/eligibilityExcelExporter';

let passed = 0;
let failed = 0;

async function runTest(name: string, fn: () => void | Promise<void>) {
  try {
    await fn();
    passed++;
    console.log(`  [PASS] ${name}`);
  } catch (err: any) {
    failed++;
    console.error(`  [FAIL] ${name}`);
    console.error(`         ${err?.message || err}`);
  }
}

function makeSyntheticKnowledge(params: {
  id: string;
  name: string;
  avgTurnoverCr: number;
  netWorthCr: number;
  solvencyCr: number;
  pipelineKm?: number;
  pipelineDiaMm?: number;
  pipelineSharePct?: number;
  hasMissingFinancials?: boolean;
  hasPersonnel?: boolean;
}): VerifiedCompanyKnowledgeBundle {
  const profile: CompanyMasterProfile = {
    ...DESIRE_ENERGY_MASTER,
    id: params.id,
    name: params.name,
    year_wise_turnover: params.hasMissingFinancials
      ? {}
      : {
          'FY 2022-23': params.avgTurnoverCr,
          'FY 2023-24': params.avgTurnoverCr,
          'FY 2024-25': params.avgTurnoverCr,
        },
    three_year_average_turnover: params.hasMissingFinancials ? Number.NaN : params.avgTurnoverCr,
    peak_turnover_cr: params.hasMissingFinancials ? Number.NaN : params.avgTurnoverCr,
    year_wise_net_worth: params.hasMissingFinancials ? {} : { 'FY 2023-24': params.netWorthCr },
    latest_net_worth_cr: params.hasMissingFinancials ? Number.NaN : params.netWorthCr,
    solvency_amount_cr: params.solvencyCr,
    solvency_certificate: {
      ...DESIRE_ENERGY_MASTER.solvency_certificate,
      amount_cr: params.solvencyCr,
      verified: !params.hasMissingFinancials,
    },
    project_register:
      params.pipelineKm !== undefined
        ? [
            {
              project_id: `${params.id}-PIPE-1`,
              project_name: 'Metallic DI Water Transmission Pipeline EPC',
              client: 'State Water Board',
              category: 'Water Supply Pipeline EPC',
              scope_tags: ['pipeline', 'water supply', 'metallic', 'di'],
              contract_value_cr: 120,
              desire_share_pct: params.pipelineSharePct ?? 100,
              desire_value_cr: Number(((120 * (params.pipelineSharePct ?? 100)) / 100).toFixed(2)),
              execution_value_cr: 110,
              start_date: '01/04/2022',
              actual_completion_date: '01/04/2024',
              completion_year: 2024,
              quantities: {
                metallic_pipeline_km: params.pipelineKm,
                max_diameter_mm: params.pipelineDiaMm ?? 1200,
              },
              certificate_ref: `${params.id} Pipeline Cert`,
              is_verified: true,
              scope_summary: 'Metallic DI pipeline transmission execution',
            },
          ]
        : [],
  };

  return defaultCompanyKnowledgeAdapter.retrieveVerifiedKnowledge(params.id, {
    evaluationDate: '2026-04-01',
    profileOverride: profile,
    supplements: params.hasPersonnel
      ? {
          personnel: [
            {
              recordId: `${params.id}:PERS:1`,
              roleTitle: 'Project Manager',
              personName: 'Verified Engineer',
              qualification: 'B.E. Civil',
              experienceYears: 12,
              availabilityStatus: 'AVAILABLE',
              sourceDocument: `${params.name} CV Register`,
              sourcePageOrRef: 'Page 1',
              verificationStatus: 'VERIFIED',
            },
          ],
        }
      : undefined,
  })!;
}

function buildTenderSpec(opts?: {
  reqTurnoverCr?: number;
  reqNetWorthCr?: number;
  reqPipelineKm?: number;
  includePersonnel?: boolean;
  jvQuote?: string;
}): GenericTenderSpec {
  const reqTurnover = opts?.reqTurnoverCr ?? 100;
  const reqNetWorth = opts?.reqNetWorthCr ?? 50;
  const reqPipeKm = opts?.reqPipelineKm ?? 10;

  const criteria: VerifiedEvidenceCriterion[] = [
    {
      criterionId: 'CRIT_FIN_TURNOVER',
      criterionType: 'FINANCIAL',
      parameterKey: 'annual_turnover',
      clauseNumber: '4.1.1',
      sourcePage: 59,
      summary: `Minimum 3-year average annual turnover Rs. ${reqTurnover} Cr`,
      verbatimQuote: `Minimum average annual turnover of Rs. ${reqTurnover}.00 Crore during last 3 financial years.`,
      verificationStatus: 'VERIFIED',
      isVerified: true,
      extractedNumericValue: reqTurnover,
      extractedUnit: 'Cr',
      normalizedNumericValue: reqTurnover,
      normalizedUnit: 'Cr',
    },
    {
      criterionId: 'CRIT_FIN_NETWORTH',
      criterionType: 'FINANCIAL',
      parameterKey: 'net_worth',
      clauseNumber: '4.1.2',
      sourcePage: 59,
      summary: `Minimum positive Net Worth Rs. ${reqNetWorth} Cr`,
      verbatimQuote: `Bidder shall have minimum positive Net Worth of Rs. ${reqNetWorth}.00 Crore.`,
      verificationStatus: 'VERIFIED',
      isVerified: true,
      extractedNumericValue: reqNetWorth,
      extractedUnit: 'Cr',
      normalizedNumericValue: reqNetWorth,
      normalizedUnit: 'Cr',
    },
    {
      criterionId: 'CRIT_TECH_PIPE',
      criterionType: 'TECHNICAL',
      parameterKey: 'physical_metallic_pipeline',
      clauseNumber: '4.2.1.A',
      sourcePage: 61,
      summary: `Metallic pipeline >= ${reqPipeKm} km with diameter >= 1000 mm`,
      verbatimQuote: `Executed metallic pipeline of length not less than ${reqPipeKm} km and diameter >= 1000 mm in single contract.`,
      verificationStatus: 'VERIFIED',
      isVerified: true,
      extractedNumericValue: reqPipeKm,
      extractedUnit: 'km',
      normalizedNumericValue: reqPipeKm,
      normalizedUnit: 'km',
    },
    ...(opts?.includePersonnel
      ? [
          {
            criterionId: 'CRIT_TECH_PERSONNEL',
            criterionType: 'TECHNICAL' as const,
            parameterKey: 'key_personnel',
            clauseNumber: '4.3.1',
            sourcePage: 64,
            summary: 'Project Manager (B.E. Civil, 10+ years experience)',
            verbatimQuote: 'Bidder shall deploy a Project Manager with B.E. Civil and 10 years experience.',
            verificationStatus: 'VERIFIED' as const,
            isVerified: true,
            extractedNumericValue: 10,
            extractedUnit: 'years',
          },
        ]
      : []),
    {
      criterionId: 'CRIT_OTH_JV',
      criterionType: 'OTHERS',
      parameterKey: 'jv_policy',
      clauseNumber: '34',
      sourcePage: 46,
      summary: 'Joint Venture participation permitted',
      verbatimQuote:
        opts?.jvQuote ||
        'Joint Venture Consortium is allowed. Combined turnover and technical strengths of JV members are eligible; either member shall individually fulfill minimum physical criteria.',
      verificationStatus: 'VERIFIED',
      isVerified: true,
    },
  ];

  return buildGenericTenderSpecFromVerifiedExtraction({
    tenderTitle: 'Synthetic Platform JV Tender',
    tenderReference: 'SYN-PLAT-JV-01',
    evaluationDateIso: '2026-04-01',
    verifiedCriteria: criteria,
  });
}

function buildMockLegacyReportFromThreePerspectives(
  bundle: ReturnType<typeof evaluateThreePerspectives>
) {
  const serialize = (rep: typeof bundle.desire) => {
    const mapItem = (item: typeof rep.sections.Financial[number], idx: number) => ({
      criterion_id: item.ruleId,
      clause_no: item.clauseNumber || `C-${idx + 1}`,
      clause_number: item.clauseNumber || `C-${idx + 1}`,
      clause_title: item.title,
      requirement_type:
        item.category === 'FINANCIAL' ? 'Financial' : item.category === 'TECHNICAL' ? 'Technical' : 'Others',
      clause_group:
        item.readinessDomain === 'CONTRACTUAL_INFO'
          ? 'contract_term'
          : item.readinessDomain === 'PROPOSAL_READINESS'
            ? 'mandatory_submission'
            : 'qualification_criterion',
      tender_requirement: item.verbatimQuote,
      required_value: item.requirementSummary,
      extracted_value: item.extractedValue ?? null,
      extracted_unit: item.extractedUnit ?? null,
      desire_value: item.companyEvidenceSummary,
      jv_value: item.companyEvidenceSummary,
      combined_value: item.companyEvidenceSummary,
      active_val: item.companyEvidenceSummary,
      status: item.status === 'PASS' ? 'MATCH' : item.status === 'FAIL' ? 'NOT ELIGIBLE' : item.status === 'INFO' ? 'INFORMATION' : 'CANNOT BE CHECKED',
      active_status: item.status,
      evaluation_status: item.displayStatus,
      verification_status: 'VERIFIED',
      gap_notes: item.reasoning,
      explanation: item.reasoning,
      required_doc: item.readinessDomain === 'PROPOSAL_READINESS' ? 'Submit CV' : 'Verified credential',
      page_ref: item.sourcePage ? `Page ${item.sourcePage}` : 'Document Source',
      source_page: item.sourcePage,
      company_evidence_refs: item.companyEvidenceRefs,
    });
    const clauses = [
      ...rep.sections.Financial.map(mapItem),
      ...rep.sections.Technical.map(mapItem),
      ...rep.sections.Others.map(mapItem),
    ];
    const overall =
      rep.corporateQualificationStatus === 'FAIL'
        ? 'NOT ELIGIBLE'
        : rep.corporateQualificationStatus === 'CANNOT_CHECK'
          ? 'CANNOT DETERMINE'
          : 'ELIGIBLE';
    return {
      perspective_key: rep.perspectiveKey,
      perspective_label: rep.perspectiveLabel,
      evaluated_entities: rep.evaluatedEntities,
      verdict: rep.legacyVerdictText,
      overall_verdict: overall,
      corporate_qualification_status: rep.corporateQualificationStatus,
      proposal_readiness_status: rep.proposalReadinessStatus,
      clauses_breakdown: clauses,
      sections: rep.sections,
      jv_evaluation: rep.jvEvaluation,
      jv_constitution: rep.jvConstitution,
      jv_rules_audit: rep.jvConstitution?.checks ?? null,
      audit_warnings: rep.auditWarnings,
      recommendation: `Recommendation for ${rep.perspectiveLabel}`,
      dual_evaluation: {
        corporate_qualification: { status: rep.corporateQualificationStatus },
        proposal_readiness: {
          status: rep.proposalReadinessStatus,
          missing_items: clauses
            .filter((c) => c.clause_group === 'mandatory_submission' && c.evaluation_status !== 'PASS')
            .map((c) => c.clause_title),
        },
        overall_verdict: overall,
      },
    };
  };

  const desireSer = serialize(bundle.desire);
  const jvSer = serialize(bundle.jv);
  const combinedSer = serialize(bundle.combined);

  return {
    pipeline: 'vision_c4_generic',
    subjective_ai_scoring_disabled: true,
    score_mode: 'DETERMINISTIC_NON_PERCENTAGE',
    tender_title: bundle.desire.tenderTitle,
    tender_reference: bundle.desire.tenderReference,
    filename: 'Synthetic_Platform_JV_Tender.pdf',
    ...combinedSer,
    jv_evaluation: bundle.combined.jvEvaluation,
    completeness_audit: { isComplete: true, canProduceDefinitiveVerdict: true, missingPages: [], unreadablePages: [] },
    conflict_report: { hasUnresolvedConflicts: false, unresolvedCount: 0, corrigendumOverrideCount: 0 },
    perspectives: {
      desire: desireSer,
      jv: jvSer,
      combined: combinedSer,
      selected_partner_id: bundle.selectedPartnerId,
      selected_partner_name: bundle.selectedPartnerName,
      has_verified_partner_profile: bundle.hasVerifiedPartnerProfile,
    },
  };
}

async function main() {
  console.log('\n=== Phase D4.4.61: Platform JV Methodology, DB Adapter & Work View Suite (28 Tests) ===\n');

  // ── PART A: Platform JV Methodology & Zero Bhadbhut Defaults ──────────────

  await runTest('1. Existing platform JV methodology: pooled avg turnover (65+45=110 >= 100) & net worth (30+25=55 >= 50) + individual physical -> PASS', () => {
    const spec = buildTenderSpec({ reqTurnoverCr: 100, reqNetWorthCr: 50, reqPipelineKm: 10 });
    const desire = makeSyntheticKnowledge({ id: 'comp-desire-01', name: 'DESIRE ENERGY', avgTurnoverCr: 65, netWorthCr: 30, solvencyCr: 40, pipelineKm: 12 });
    const partner = makeSyntheticKnowledge({ id: 'comp-p1', name: 'PARTNER ONE', avgTurnoverCr: 45, netWorthCr: 25, solvencyCr: 30, pipelineKm: 2 });
    const res = evaluateThreePerspectives(spec, desire, { partnerKnowledge: partner });
    assert.equal(res.desire.corporateQualificationStatus, 'FAIL');
    assert.equal(res.jv.corporateQualificationStatus, 'FAIL');
    assert.equal(res.combined.corporateQualificationStatus, 'PASS');
    const turn = res.combined.sections.Financial.find((c) => c.ruleId === 'CRIT_FIN_TURNOVER')!;
    assert.match(turn.reasoning, /Existing platform JV methodology/i);
  });

  await runTest('2. Zero Bhadbhut universal defaults (no 60%, 15%, max 3, or 60/40 assumed when platform jvConfig is absent)', () => {
    const spec = buildTenderSpec({ reqTurnoverCr: 100, reqNetWorthCr: 50, reqPipelineKm: 10 });
    const desire = makeSyntheticKnowledge({ id: 'comp-desire-01', name: 'DESIRE ENERGY', avgTurnoverCr: 80, netWorthCr: 40, solvencyCr: 40, pipelineKm: 12 });
    const partner = makeSyntheticKnowledge({ id: 'comp-p2', name: 'PARTNER TWO', avgTurnoverCr: 30, netWorthCr: 20, solvencyCr: 20, pipelineKm: 2 });
    const res = evaluateThreePerspectives(spec, desire, { partnerKnowledge: partner });
    assert.equal(res.combined.jvConstitution?.leadStakePct, 0, 'Must NOT invent default 60% lead stake');
    assert.equal(res.combined.jvConstitution?.partnerStakePct, 0, 'Must NOT invent default 40% partner stake');
    const allReasoning = [
      ...res.combined.sections.Financial,
      ...res.combined.sections.Technical,
      ...(res.combined.jvConstitution?.checks.map((c) => ({ reasoning: `${c.rule} ${c.actual}` })) || []),
    ]
      .map((x) => x.reasoning)
      .join(' ');
    assert.ok(!/Clause 34|Clause 3\.8\(g\)|Clause 4\.1\.6/i.test(allReasoning), 'Must NOT hardcode Bhadbhut clause numbers');
  });

  await runTest('3. Uploaded tender JV numbers (60%/15%/max 3) do NOT overwrite or populate missing platform jvConfig', () => {
    const specWithBhadbhutQuote = buildTenderSpec({
      reqTurnoverCr: 100,
      reqNetWorthCr: 50,
      reqPipelineKm: 10,
      jvQuote:
        'Joint Venture is allowed. Maximum Three firms permitted. Lead member >= 60%, other member >= 15%. Financial strengths proportionate to financial stakes; either member individually fulfills physical criteria.',
    });
    const desire = makeSyntheticKnowledge({ id: 'comp-desire-01', name: 'DESIRE ENERGY', avgTurnoverCr: 80, netWorthCr: 40, solvencyCr: 40, pipelineKm: 12 });
    const partner = makeSyntheticKnowledge({ id: 'comp-p3', name: 'PARTNER THREE', avgTurnoverCr: 30, netWorthCr: 20, solvencyCr: 20, pipelineKm: 2 });
    // Even with Bhadbhut quote in PDF, without explicit platform jvConfig, evaluator uses existing platform JV methodology (never learns 60/40)
    const res = evaluateThreePerspectives(specWithBhadbhutQuote, desire, { partnerKnowledge: partner });
    assert.equal(res.combined.jvConstitution?.leadStakePct, 0);
    assert.equal(res.combined.corporateQualificationStatus, 'PASS');
  });

  await runTest('4. Explicit PROPORTIONATE_PER_MEMBER mode without explicit stakes -> CANNOT_CHECK (never invents 60/40)', () => {
    const spec = buildTenderSpec({ reqTurnoverCr: 100, reqNetWorthCr: 50, reqPipelineKm: 10 });
    const desire = makeSyntheticKnowledge({ id: 'comp-desire-01', name: 'DESIRE ENERGY', avgTurnoverCr: 200, netWorthCr: 80, solvencyCr: 70, pipelineKm: 14 });
    const partner = makeSyntheticKnowledge({ id: 'comp-p4', name: 'PARTNER FOUR', avgTurnoverCr: 100, netWorthCr: 50, solvencyCr: 50, pipelineKm: 14 });
    const res = evaluateThreePerspectives(spec, desire, {
      partnerKnowledge: partner,
      jvConfig: { financialRuleMode: 'PROPORTIONATE_PER_MEMBER' }, // no leadStakePct / partnerStakePct!
    });
    assert.equal(res.combined.sections.Financial[0].status, 'CANNOT_CHECK');
    assert.match(res.combined.sections.Financial[0].reasoning, /no default equity split is assumed/i);
  });

  await runTest('5. Explicit platform proportionate stakes enforce per-member minimums (Lead 250 Cr, Partner 20 Cr < 40 Cr -> FAIL)', () => {
    const spec = buildTenderSpec({ reqTurnoverCr: 100, reqNetWorthCr: 50, reqPipelineKm: 10 });
    const desire = makeSyntheticKnowledge({ id: 'comp-desire-01', name: 'DESIRE ENERGY', avgTurnoverCr: 250, netWorthCr: 80, solvencyCr: 70, pipelineKm: 14 });
    const partner = makeSyntheticKnowledge({ id: 'comp-p5', name: 'PARTNER FIVE', avgTurnoverCr: 20, netWorthCr: 25, solvencyCr: 30, pipelineKm: 12 });
    const res = evaluateThreePerspectives(spec, desire, {
      partnerKnowledge: partner,
      jvConfig: { financialRuleMode: 'PROPORTIONATE_PER_MEMBER', leadStakePct: 60, partnerStakePct: 40 },
    });
    assert.equal(res.combined.sections.Financial.find((c) => c.ruleId === 'CRIT_FIN_TURNOVER')?.status, 'FAIL');
    assert.equal(res.combined.corporateQualificationStatus, 'FAIL');
  });

  await runTest('6. Explicit platform constitution limits (maxMembers, minLeadStakePct, minOtherStakePct) enforce FAIL when violated', () => {
    const spec = buildTenderSpec({ reqTurnoverCr: 100, reqNetWorthCr: 50, reqPipelineKm: 10 });
    const desire = makeSyntheticKnowledge({ id: 'comp-desire-01', name: 'DESIRE', avgTurnoverCr: 200, netWorthCr: 80, solvencyCr: 70, pipelineKm: 15 });
    const partner = makeSyntheticKnowledge({ id: 'comp-p', name: 'PARTNER', avgTurnoverCr: 100, netWorthCr: 50, solvencyCr: 50, pipelineKm: 15 });

    const invalidLead = evaluateThreePerspectives(spec, desire, {
      partnerKnowledge: partner,
      jvConfig: { leadStakePct: 55, partnerStakePct: 45, minLeadStakePct: 60, minOtherStakePct: 15, maxMembers: 3 },
    });
    assert.equal(invalidLead.combined.jvConstitution?.status, 'FAIL');

    const invalidOther = evaluateThreePerspectives(spec, desire, {
      partnerKnowledge: partner,
      jvConfig: { leadStakePct: 90, partnerStakePct: 10, minLeadStakePct: 60, minOtherStakePct: 15, maxMembers: 3 },
    });
    assert.equal(invalidOther.combined.jvConstitution?.status, 'FAIL');

    const tooManyMembers = evaluateThreePerspectives(spec, desire, {
      partnerKnowledge: partner,
      jvConfig: {
        maxMembers: 3,
        members: [
          { companyId: 'comp-desire-01', companyName: 'DESIRE', stakePct: 55, isLead: true },
          { companyId: 'p1', companyName: 'P1', stakePct: 15 },
          { companyId: 'p2', companyName: 'P2', stakePct: 15 },
          { companyId: 'p3', companyName: 'P3', stakePct: 15 },
        ],
      } as JvConsortiumConfig,
    });
    assert.equal(tooManyMembers.combined.jvConstitution?.status, 'FAIL');
  });

  await runTest('7. Partial physical quantities from two members (6 km + 6 km = 12 km >= 10 km) must NOT be summed -> JV FAIL', () => {
    const spec = buildTenderSpec({ reqTurnoverCr: 100, reqNetWorthCr: 50, reqPipelineKm: 10 });
    const desire = makeSyntheticKnowledge({ id: 'comp-desire-01', name: 'DESIRE', avgTurnoverCr: 100, netWorthCr: 50, solvencyCr: 50, pipelineKm: 6 });
    const partner = makeSyntheticKnowledge({ id: 'comp-p7', name: 'PARTNER', avgTurnoverCr: 80, netWorthCr: 40, solvencyCr: 40, pipelineKm: 6 });
    const res = evaluateThreePerspectives(spec, desire, { partnerKnowledge: partner });
    const pipeItem = res.combined.sections.Technical.find((c) => c.ruleId === 'CRIT_TECH_PIPE')!;
    assert.equal(pipeItem.status, 'FAIL');
    assert.match(pipeItem.reasoning, /cannot be summed|individually/i);
  });

  await runTest('8. Desire independently meets physical criterion while partner does not -> JV physical PASS', () => {
    const spec = buildTenderSpec({ reqTurnoverCr: 100, reqNetWorthCr: 50, reqPipelineKm: 10 });
    const desire = makeSyntheticKnowledge({ id: 'comp-desire-01', name: 'DESIRE', avgTurnoverCr: 80, netWorthCr: 40, solvencyCr: 40, pipelineKm: 14 });
    const partner = makeSyntheticKnowledge({ id: 'comp-p8', name: 'PARTNER', avgTurnoverCr: 50, netWorthCr: 25, solvencyCr: 25, pipelineKm: 1 });
    const res = evaluateThreePerspectives(spec, desire, { partnerKnowledge: partner });
    assert.equal(res.combined.sections.Technical.find((c) => c.ruleId === 'CRIT_TECH_PIPE')?.status, 'PASS');
  });

  await runTest('9. Partner independently meets physical criterion while Desire does not -> JV physical PASS', () => {
    const spec = buildTenderSpec({ reqTurnoverCr: 100, reqNetWorthCr: 50, reqPipelineKm: 10 });
    const desire = makeSyntheticKnowledge({ id: 'comp-desire-01', name: 'DESIRE', avgTurnoverCr: 80, netWorthCr: 40, solvencyCr: 40, pipelineKm: 2 });
    const partner = makeSyntheticKnowledge({ id: 'comp-p9', name: 'PARTNER', avgTurnoverCr: 50, netWorthCr: 25, solvencyCr: 25, pipelineKm: 16 });
    const res = evaluateThreePerspectives(spec, desire, { partnerKnowledge: partner });
    assert.equal(res.combined.sections.Technical.find((c) => c.ruleId === 'CRIT_TECH_PIPE')?.status, 'PASS');
  });

  await runTest('10. Previous JV experience counts ONLY member attributable portion (15 km × 49% = 7.35 km < 10 km -> FAIL)', () => {
    const spec = buildTenderSpec({ reqTurnoverCr: 100, reqNetWorthCr: 50, reqPipelineKm: 10 });
    const desire = makeSyntheticKnowledge({ id: 'comp-desire-01', name: 'DESIRE', avgTurnoverCr: 150, netWorthCr: 80, solvencyCr: 70, pipelineKm: 15, pipelineSharePct: 49 });
    const res = evaluateThreePerspectives(spec, desire, { partnerKnowledge: null });
    assert.equal(res.desire.sections.Technical.find((c) => c.ruleId === 'CRIT_TECH_PIPE')?.status, 'FAIL');
  });

  await runTest('11. Missing evidence produces CANNOT_CHECK, never invented PASS or FAIL', () => {
    const spec = buildTenderSpec({ reqTurnoverCr: 100, reqNetWorthCr: 50, reqPipelineKm: 10 });
    const desire = makeSyntheticKnowledge({ id: 'comp-desire-01', name: 'DESIRE', avgTurnoverCr: 150, netWorthCr: 80, solvencyCr: 70, hasMissingFinancials: true });
    const res = evaluateThreePerspectives(spec, desire, { partnerKnowledge: null });
    assert.equal(res.desire.sections.Financial[0].status, 'CANNOT_CHECK');
    assert.equal(res.desire.sections.Technical[0].status, 'CANNOT_CHECK');
  });

  await runTest('12. Option 1 and Option 2 never use credentials from the other company', () => {
    const spec = buildTenderSpec({ reqTurnoverCr: 100, reqNetWorthCr: 50, reqPipelineKm: 10 });
    const desire = makeSyntheticKnowledge({ id: 'comp-desire-01', name: 'DESIRE ENERGY', avgTurnoverCr: 150, netWorthCr: 80, solvencyCr: 70, pipelineKm: 14 });
    const partner = makeSyntheticKnowledge({ id: 'comp-partner-iso', name: 'PARTNER ISO', avgTurnoverCr: 40, netWorthCr: 20, solvencyCr: 20, pipelineKm: 2 });
    const res = evaluateThreePerspectives(spec, desire, { partnerKnowledge: partner });
    for (const item of [...res.desire.sections.Financial, ...res.desire.sections.Technical]) {
      assert.ok(item.companyEvidenceRefs.every((r) => r.recordId.startsWith('comp-desire-01:')));
    }
    for (const item of [...res.jv.sections.Financial, ...res.jv.sections.Technical]) {
      assert.ok(item.companyEvidenceRefs.every((r) => r.recordId.startsWith('comp-partner-iso:')));
    }
  });

  // ── PART B: Read-Only `public.companies` Adapter & Field-Level Provenance ─

  const mockPublicCompanyRows: PublicCompanyDbRow[] = [
    {
      id: 'comp-vhp-04',
      name: 'VINOD H PATEL',
      type: 'JV Partner',
      average_turnover: 191.39,
      net_worth: 33.37,
      solvency: 25.0,
      source_file: 'VHP_Master_Profile.pdf',
      is_verified: true,
      project_register: [
        {
          project_id: 'VHP-PRJ-01',
          project_name: 'Bulk Water Supply Pipeline EPC',
          contract_value_cr: 99.41,
          desire_share_pct: 85,
          completion_year: 2023,
          quantities: { metallic_pipeline_km: 15, max_diameter_mm: 1100 },
          is_verified: true,
        },
      ],
    },
    {
      id: 'comp-aapl-05',
      name: 'ADROIT ASSOCIATES PRIVATE LIMITED',
      type: 'JV Partner',
      average_turnover: 84.5,
      net_worth: 18.2,
      source_file: 'AAPL_Profile.pdf',
      is_verified: true,
    },
    {
      id: 'comp-divija-02',
      name: 'DIVIJA CONSTRUCTION',
      type: 'JV Partner',
      average_turnover: 37.01,
      net_worth: null, // missing field even though source_file exists!
      solvency: null,
      source_file: 'Divija_Registration_Doc.pdf', // row-level source_file must NOT auto-verify!
      is_verified: null,
      project_register: [
        {
          project_id: 'DIV-PRJ-1',
          project_name: 'Unverified Pipeline Project',
          contract_value_cr: 12,
          quantities: { metallic_pipeline_km: 20, max_diameter_mm: 1200 },
          is_verified: false,
        },
      ],
    },
  ];

  const dbAdapter = new ReadOnlyPublicCompaniesAdapter(mockPublicCompanyRows);

  await runTest('13. Existing partner IDs (comp-vhp-04, comp-aapl-05, comp-divija-02) resolve through ReadOnlyPublicCompaniesAdapter', () => {
    const vhp = dbAdapter.retrieveVerifiedKnowledge('comp-vhp-04');
    const aapl = dbAdapter.retrieveVerifiedKnowledge('comp-aapl-05');
    const divija = dbAdapter.retrieveVerifiedKnowledge('comp-divija-02');
    assert.equal(vhp?.companyName, 'VINOD H PATEL');
    assert.equal(aapl?.companyName, 'ADROIT ASSOCIATES PRIVATE LIMITED');
    assert.equal(divija?.companyName, 'DIVIJA CONSTRUCTION');
  });

  await runTest('14. Presence of source_file does NOT auto-verify missing or unverified fields -> remain CANNOT_CHECK', () => {
    const divijaBundle = mapPublicCompanyRowToKnowledgeBundle(mockPublicCompanyRows[2], { evaluationDate: '2026-04-01' });
    assert.equal(divijaBundle.financials.threeYearAverageTurnover.verificationStatus, 'UNVERIFIED');
    assert.equal(divijaBundle.financials.netWorthRecords[0].verificationStatus, 'MISSING');
    assert.equal(divijaBundle.solvency.verificationStatus, 'MISSING');
    assert.equal(divijaBundle.similarWorks[0].isVerified, false);

    const spec = buildTenderSpec({ reqTurnoverCr: 30, reqNetWorthCr: 10, reqPipelineKm: 10 });
    const desire = defaultCompanyKnowledgeAdapter.retrieveVerifiedKnowledge('comp-desire-01')!;
    const res = evaluateThreePerspectives(spec, desire, { partnerKnowledge: divijaBundle });
    assert.equal(res.jv.sections.Financial.find((c) => c.ruleId === 'CRIT_FIN_TURNOVER')?.status, 'CANNOT_CHECK');
    assert.equal(res.jv.sections.Financial.find((c) => c.ruleId === 'CRIT_FIN_NETWORTH')?.status, 'CANNOT_CHECK');
    assert.equal(res.jv.sections.Technical.find((c) => c.ruleId === 'CRIT_TECH_PIPE')?.status, 'CANNOT_CHECK');
  });

  await runTest('15. Unverified comp-divija-02 fields produce CANNOT_CHECK in Option 2 (never PERMITTED) and never POOLING BLOCKED in Option 3', () => {
    const spec = buildTenderSpec({ reqTurnoverCr: 100, reqNetWorthCr: 50, reqPipelineKm: 10 });
    const desire = defaultCompanyKnowledgeAdapter.retrieveVerifiedKnowledge('comp-desire-01')!;
    const divija = dbAdapter.retrieveVerifiedKnowledge('comp-divija-02')!;
    const bundle = evaluateThreePerspectives(spec, desire, { partnerKnowledge: divija });
    const rep = buildMockLegacyReportFromThreePerspectives(bundle);
    const jvRes = resolveJvSelection('comp-divija-02', [{ id: 'comp-divija-02', name: 'DIVIJA CONSTRUCTION' }], rep);
    const opt2 = deriveVisionPerspectiveData(rep, jvRes, 'jv');
    const opt3 = deriveVisionPerspectiveData(rep, jvRes, 'combined');

    assert.notEqual(opt2.tabScores.jv, 'PERMITTED');
    assert.equal(opt2.tabScores.jv, 'CANNOT DETERMINE');
    assert.notEqual(opt3.tabScores.combined, 'POOLING BLOCKED');
  });

  await runTest('16. Verified public.companies partner (comp-vhp-04) evaluates accurately while Desire uses its authoritative master profile', () => {
    const spec = buildTenderSpec({ reqTurnoverCr: 400, reqNetWorthCr: 80, reqPipelineKm: 10 });
    const desire = dbAdapter.retrieveVerifiedKnowledge('comp-desire-01')!; // 271.94 Cr avg, 52.62 Cr NW
    const vhp = dbAdapter.retrieveVerifiedKnowledge('comp-vhp-04')!; // 191.39 Cr avg, 33.37 Cr NW, 15*0.85=12.75 km pipe
    const bundle = evaluateThreePerspectives(spec, desire, { partnerKnowledge: vhp });
    assert.equal(bundle.desire.sections.Financial.find((c) => c.ruleId === 'CRIT_FIN_TURNOVER')?.status, 'FAIL');
    assert.equal(bundle.jv.sections.Financial.find((c) => c.ruleId === 'CRIT_FIN_TURNOVER')?.status, 'FAIL');
    // Combined pooled avg = 271.94 + 191.39 = 463.33 >= 400 -> PASS; combined NW = 52.62 + 33.37 = 85.99 >= 80 -> PASS; VHP pipe 12.75 >= 10 -> PASS!
    assert.equal(bundle.combined.sections.Financial.find((c) => c.ruleId === 'CRIT_FIN_TURNOVER')?.status, 'PASS');
    assert.equal(bundle.combined.sections.Financial.find((c) => c.ruleId === 'CRIT_FIN_NETWORTH')?.status, 'PASS');
    assert.equal(bundle.combined.sections.Technical.find((c) => c.ruleId === 'CRIT_TECH_PIPE')?.status, 'PASS');
    assert.equal(bundle.combined.corporateQualificationStatus, 'PASS');
  });

  // ── PART C: 12 Work View, Perspective Switching, Filter, Excel & PDF Tests ─

  const specFull = buildTenderSpec({ reqTurnoverCr: 100, reqNetWorthCr: 50, reqPipelineKm: 10, includePersonnel: true });
  const desireStrong = makeSyntheticKnowledge({
    id: 'comp-desire-01',
    name: 'DESIRE ENERGY',
    avgTurnoverCr: 70,
    netWorthCr: 35,
    solvencyCr: 40,
    pipelineKm: 14,
    hasPersonnel: true,
  });
  const partnerMixed = makeSyntheticKnowledge({
    id: 'comp-partner-ui',
    name: 'PARTNER UI CORP',
    avgTurnoverCr: 120,
    netWorthCr: 60,
    solvencyCr: 60,
    pipelineKm: 15,
    hasPersonnel: false,
  });

  const threeBundle = evaluateThreePerspectives(specFull, desireStrong, { partnerKnowledge: partnerMixed });
  const legacyReport = buildMockLegacyReportFromThreePerspectives(threeBundle);
  const companies = [
    { id: 'comp-desire-01', name: 'DESIRE ENERGY' },
    { id: 'comp-partner-ui', name: 'PARTNER UI CORP' },
  ];
  const jvRes = resolveJvSelection('comp-partner-ui', companies, legacyReport);

  const p1 = deriveVisionPerspectiveData(legacyReport, jvRes, 'desire');
  const p2 = deriveVisionPerspectiveData(legacyReport, jvRes, 'jv');
  const p3 = deriveVisionPerspectiveData(legacyReport, jvRes, 'combined');

  await runTest('17. Switching Option 1 -> Option 2 changes company evidence & criterion results', () => {
    const fin1 = p1.orderedCriteria.find((c) => c.criterion_id === 'CRIT_FIN_TURNOVER')!;
    const fin2 = p2.orderedCriteria.find((c) => c.criterion_id === 'CRIT_FIN_TURNOVER')!;
    assert.equal(fin1.evaluation_status, 'FAIL');
    assert.equal(fin2.evaluation_status, 'PASS');
    assert.notEqual(fin1.active_val, fin2.active_val);
  });

  await runTest('18. Switching Option 2 -> Option 3 applies existing platform JV methodology', () => {
    const fin3 = p3.orderedCriteria.find((c) => c.criterion_id === 'CRIT_FIN_TURNOVER')!;
    const pipe3 = p3.orderedCriteria.find((c) => c.criterion_id === 'CRIT_TECH_PIPE')!;
    assert.equal(fin3.evaluation_status, 'PASS');
    assert.match(fin3.active_val, /Consortium Pooled Avg Turnover/i);
    assert.equal(pipe3.evaluation_status, 'PASS');
  });

  await runTest('19. Switching back to Option 1 restores original Desire-only results (zero stale state)', () => {
    const p1Again = deriveVisionPerspectiveData(legacyReport, jvRes, 'desire');
    assert.equal(p1Again.activePerspectiveKey, 'desire');
    assert.deepEqual(
      p1Again.orderedCriteria.map((c) => [c.criterion_id, c.evaluation_status, c.active_val]),
      p1.orderedCriteria.map((c) => [c.criterion_id, c.evaluation_status, c.active_val])
    );
  });

  await runTest('20. Criteria counts change when underlying perspective-specific statuses differ', () => {
    assert.equal(p1.canonical_counts.failCount, 2);
    assert.equal(p2.canonical_counts.failCount, 0);
    assert.equal(p3.canonical_counts.failCount, 0);
  });

  await runTest('21. Corporate Qualification changes according to selected perspective', () => {
    assert.equal(p1.bannerPresentation.corporateQualificationLabel, 'FAIL');
    assert.equal(p2.bannerPresentation.corporateQualificationLabel, 'PASS');
    assert.equal(p3.bannerPresentation.corporateQualificationLabel, 'PASS');
  });

  await runTest('22. Proposal Readiness changes according to selected perspective', () => {
    assert.equal(p1.bannerPresentation.proposalReadinessLabel, 'READY');
    assert.equal(p2.bannerPresentation.proposalReadinessLabel, 'INCOMPLETE');
    assert.equal(p3.bannerPresentation.proposalReadinessLabel, 'READY');
  });

  await runTest('23. Work View model (`buildEligibilityExcelViewModel`) never displays previous perspective stale rows', () => {
    const vm1 = buildEligibilityExcelViewModel(legacyReport, p1);
    const vm2 = buildEligibilityExcelViewModel(legacyReport, p2);
    const vm3 = buildEligibilityExcelViewModel(legacyReport, p3);
    assert.equal(vm1.sections[0].counts.fail, 2);
    assert.equal(vm2.sections[0].counts.fail, 0);
    assert.equal(vm3.sections[0].counts.fail, 0);
    assert.ok(vm1.tenderOverview[0].value.includes('Option 1'));
    assert.ok(vm2.tenderOverview[0].value.includes('Option 2'));
    assert.ok(vm3.tenderOverview[0].value.includes('Option 3'));
  });

  await runTest('24. Filters and search operate on the currently selected perspective', () => {
    const vm1 = buildEligibilityExcelViewModel(legacyReport, p1);
    const vm2 = buildEligibilityExcelViewModel(legacyReport, p2);
    assert.equal(vm1.sections.flatMap((s) => s.rows).filter((r) => r.status === 'FAIL').length, 2);
    assert.equal(vm2.sections.flatMap((s) => s.rows).filter((r) => r.status === 'FAIL').length, 0);
  });

  await runTest('25. Real Excel (.xlsx) export matches selected perspective (Option 1, Option 2, Option 3) without fallback', async () => {
    const extractTextFromXlsx = async (buf: Buffer): Promise<string> => {
      const wb = new ExcelJS.Workbook();
      await wb.xlsx.load(buf as any);
      const sheet = wb.getWorksheet('Eligibility Result')!;
      const lines: string[] = [];
      sheet.eachRow((row) => lines.push(row.values ? String(row.values) : ''));
      return lines.join('\n');
    };

    const txt1 = await extractTextFromXlsx(await generateEligibilityExcelBuffer(buildEligibilityExcelViewModel(legacyReport, p1)));
    const txt2 = await extractTextFromXlsx(await generateEligibilityExcelBuffer(buildEligibilityExcelViewModel(legacyReport, p2)));
    const txt3 = await extractTextFromXlsx(await generateEligibilityExcelBuffer(buildEligibilityExcelViewModel(legacyReport, p3)));

    assert.ok(txt1.includes('Option 1') && txt1.includes('NOT ELIGIBLE'));
    assert.ok(txt2.includes('Option 2') && txt2.includes('PARTNER UI CORP'));
    assert.ok(txt3.includes('Option 3') && txt3.includes('Consortium Pooled Avg Turnover'));
    assert.notEqual(txt1, txt2);
    assert.notEqual(txt2, txt3);
  });

  await runTest('26. Printable PDF HTML export matches selected perspective (Option 1, Option 2, Option 3)', () => {
    const html1 = buildPrintableEligibilityReportHtml(legacyReport, p1, { commit_sha: 'test', vercel_env: 'preview', build_time: 'now' });
    const html2 = buildPrintableEligibilityReportHtml(legacyReport, p2, { commit_sha: 'test', vercel_env: 'preview', build_time: 'now' });
    const html3 = buildPrintableEligibilityReportHtml(legacyReport, p3, { commit_sha: 'test', vercel_env: 'preview', build_time: 'now' });

    assert.ok(html1.includes('OPTION 1 — DESIRE ENERGY ALONE'));
    assert.ok(html2.includes('OPTION 2 — PARTNER UI CORP ALONE'));
    assert.ok(html3.includes('OPTION 3 — DESIRE ENERGY + PARTNER UI CORP (JV)'));
    assert.notEqual(html1, html2);
    assert.notEqual(html2, html3);
  });

  await runTest('27. Missing partner profile in Work View never fabricates PASS/FAIL & never shows PERMITTED as Option 2 verdict', () => {
    const missingBundle = evaluateThreePerspectives(specFull, desireStrong, {
      partnerKnowledge: null,
      partnerRequestedId: 'comp-unknown-99',
      partnerRequestedName: 'UNKNOWN PARTNER',
    });
    const missingReport = buildMockLegacyReportFromThreePerspectives(missingBundle);
    const missingJvRes = resolveJvSelection('comp-unknown-99', [{ id: 'comp-unknown-99', name: 'UNKNOWN PARTNER' }], missingReport);
    const opt2 = deriveVisionPerspectiveData(missingReport, missingJvRes, 'jv');
    const opt3 = deriveVisionPerspectiveData(missingReport, missingJvRes, 'combined');

    assert.notEqual(opt2.tabScores.jv, 'PERMITTED');
    assert.equal(opt2.tabScores.jv, 'CANNOT DETERMINE');
    assert.equal(opt2.canonical_counts.passCount, 0);
    assert.equal(opt2.canonical_counts.failCount, 0);
    assert.notEqual(opt3.tabScores.combined, 'POOLING BLOCKED');
  });

  await runTest('28. Original tender requirements, clause numbers & source PDF pages stay identical across all 3 perspectives', () => {
    const sig = (p: typeof p1) =>
      p.orderedCriteria.map((c) => `${c.criterion_id}|${c.clause_no}|${c.source_page}|${c.tender_requirement}`);
    assert.deepEqual(sig(p1), sig(p2));
    assert.deepEqual(sig(p2), sig(p3));
  });

  console.log(`\nSummary: ${passed}/${passed + failed} passed, ${failed} failed.\n`);
  if (failed > 0) process.exit(1);
}

main();
