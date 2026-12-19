/**
 * Phase GA-Infra-04 — Multi-Company Primary Bidder Backend Integration Test Suite
 *
 * Proves all 14 required guarantees:
 *  1. Desire Energy Alone loads only Desire Energy credentials.
 *  2. GA Infra Alone loads only GA Infra credentials from Supabase-schema row.
 *  3. Desire Energy + JV loads Desire Energy + selected partner bundles.
 *  4. GA Infra + JV loads GA Infra + selected partner bundles.
 *  5. GA Infra partner options contain exact 5 documented partners from company_jv_relationships.
 *  6. Desire Energy partner options remain unchanged.
 *  7. Self-JV selection is blocked.
 *  8. SPV (Muzaffarnagar STP Pvt. Ltd.) is not exposed or accepted as a direct partner.
 *  9. Missing partner financial credentials remain MISSING / CANNOT_CHECK.
 * 10. No Desire Energy credentials leak into GA Infra evaluation or Excel Sheet 2.
 * 11. No GA Infra credentials leak into Desire Energy evaluation.
 * 12. Durable workflow start & retry/resume preserve selected primary bidder (`leadCompanyId`).
 * 13. Historical JV shares do not create an invented pooling formula.
 * 14. Existing assessments & checkpoints without `leadCompanyId` remain backward-compatible.
 */

import assert from 'node:assert/strict';
import { DESIRE_ENERGY_MASTER } from '../apps/web/src/lib/new-eligibility/companyMaster';
import {
  GA_INFRA_COMPANY_ID,
  GA_INFRA_FINANCIAL_STATEMENTS,
  GA_INFRA_HISTORICAL_JV_RELATIONSHIPS,
  GA_INFRA_JV_PARTNER_REGISTRY,
  GA_INFRA_MASTER,
  GA_INFRA_PROJECT_CONCESSIONAIRE_REGISTRY,
  GA_INFRA_PROJECT_REGISTER,
} from '../apps/web/src/lib/new-eligibility/gaInfraProfile';
import {
  DESIRE_ENERGY_COMPANY_ID,
  resolvePrimaryBidderKnowledgeAdapter,
  resolveSelectablePartnersForPrimaryBidder,
  validateLegacyPathPrimaryBidder,
  validatePrimaryBidderAndPartner,
  type CompanyJvRelationshipDbRow,
} from '../apps/web/src/lib/new-eligibility/primaryBidderResolver';
import {
  ReadOnlyPublicCompaniesAdapter,
  type PublicCompanyDbRow,
} from '../apps/web/src/lib/new-eligibility/publicCompaniesKnowledgeAdapter';
import { evaluateThreePerspectives } from '../apps/web/src/lib/new-eligibility/genericTenderEvaluator';
import {
  buildPersistedJobProgressView,
  handleStartDurableExtractionRequest,
} from '../apps/web/src/lib/new-eligibility/durableHybridOrchestration';
import { buildEligibilityExcelViewModel } from '../apps/web/src/lib/new-eligibility/eligibilityExcelModel';
import {
  deriveVisionPerspectiveData,
  resolveJvSelection,
} from '../apps/web/src/lib/new-eligibility/eligibilityUiAdapter';
import type { DurableJobCheckpointEnvelope } from '../apps/web/src/lib/new-eligibility/tenderStorageIsolation';

// Build realistic live-Supabase-schema rows matching 20261218_ga_infra_profile_and_jv_registry.sql
const LIVE_GA_INFRA_DB_ROW: PublicCompanyDbRow = {
  id: GA_INFRA_COMPANY_ID,
  name: GA_INFRA_MASTER.name,
  type: 'Primary Bidder',
  cin_registration: GA_INFRA_MASTER.cin,
  pan_number: null,
  gst_number: null,
  average_turnover: GA_INFRA_MASTER.three_year_average_turnover,
  net_worth: GA_INFRA_MASTER.latest_net_worth_cr,
  solvency: GA_INFRA_MASTER.solvency_amount_cr,
  annual_turnover: Object.fromEntries(
    GA_INFRA_FINANCIAL_STATEMENTS.map((f) => [
      f.financialYear,
      {
        value_cr: f.annualTurnoverCr,
        value_lakhs: f.annualTurnoverLakhs,
        construction_turnover_cr: f.constructionTurnoverCr,
        accounting_standard: f.accountingStandard,
        source: `${f.provenance.sourceFile}, ${f.provenance.sourcePage}`,
        verified: true,
      },
    ])
  ),
  financials: {
    year_wise_statements: GA_INFRA_FINANCIAL_STATEMENTS,
    peak_turnover_cr: GA_INFRA_MASTER.peak_turnover_cr,
    peak_turnover_year: GA_INFRA_MASTER.peak_turnover_year,
    latest_net_worth_year: GA_INFRA_MASTER.latest_net_worth_year,
    solvency_certificate: {
      ...GA_INFRA_MASTER.solvency_certificate,
      source_file: 'solvency certificate.pdf',
      source_page: 'Page 1',
    },
    field_provenance: {
      cin_registration: { source: 'CA Certiifcate_2025-26.pdf', page: 1, verified: true },
      average_turnover: { source: 'CA Certiifcate_2025-26.pdf', page: 1, verified: true },
      net_worth: { source: 'CA Certiifcate_2025-26.pdf', page: 1, verified: true },
      solvency: { source: 'solvency certificate.pdf', page: 1, verified: true },
    },
  },
  project_register: GA_INFRA_PROJECT_REGISTER.map((p) => ({
    ...p,
    is_verified: p.completionStatus === 'WORK_IN_PROGRESS_DISCREPANCY' ? false : true,
    verification_status: p.completionStatus === 'WORK_IN_PROGRESS_DISCREPANCY' ? 'AMBIGUOUS' : 'VERIFIED',
  })),
  registrations: [],
  licences: [],
};

const LIVE_BABA_DB_ROW: PublicCompanyDbRow = {
  id: 'comp-baba-construction-01',
  name: 'BABA CONSTRUCTION PRIVATE LIMITED',
  type: 'JV Partner',
  cin_registration: null,
  pan_number: null,
  gst_number: null,
  average_turnover: null,
  net_worth: null,
  solvency: null,
  annual_turnover: {},
  financials: {
    verification_status: 'VERIFIED_PARTICIPATION_ONLY',
    standalone_credentials_status: 'MISSING',
    source_file: 'Varanasi Exprience With WO.pdf',
    source_page: 'Pages 1, 5-10',
  },
  project_register: [],
  registrations: [],
  licences: [],
};

const LIVE_VHP_DB_ROW: PublicCompanyDbRow = {
  id: 'comp-vhp-04',
  name: 'VINOD H PATEL',
  type: 'JV Partner',
  average_turnover: 191.39,
  net_worth: 33.37,
  solvency: 25.0,
  annual_turnover: {
    'FY 2023-24': { value_cr: 191.39, verified: true, source: 'VHP CA Cert' },
  },
  project_register: [],
  registrations: [],
  licences: [],
};

const MOCK_SUPABASE_ROWS: PublicCompanyDbRow[] = [
  LIVE_GA_INFRA_DB_ROW,
  LIVE_BABA_DB_ROW,
  LIVE_VHP_DB_ROW,
];

const MOCK_JV_REL_ROWS: CompanyJvRelationshipDbRow[] = GA_INFRA_HISTORICAL_JV_RELATIONSHIPS.map((r) => ({
  id: r.relationshipId,
  primary_company_id: r.primaryCompanyId,
  partner_company_id: r.partnerCompanyId,
  jv_entity_name: r.jvEntityName,
  project_concessionaire_id: r.projectConcessionaireId,
  project_id: r.projectId,
  project_name: r.projectName,
  primary_share_pct: r.primarySharePct,
  partner_share_pct: r.partnerSharePct,
  shareholding_established: r.shareholdingEstablished,
  execution_attribution: r.executionAttribution,
  relationship_type: r.relationshipType,
  source_file: r.sourceFile,
  source_page: r.sourcePage,
  verification_status: r.verificationStatus,
  review_notes: r.reviewNotes || null,
}));

function makeMockSupabaseClient(rows: PublicCompanyDbRow[]) {
  return {
    from(table: string) {
      return {
        select() {
          return {
            in(_col: string, ids: string[]) {
              const filtered = rows.filter((r) => ids.includes(r.id));
              return Promise.resolve({ data: filtered, error: null });
            },
            eq(_col: string, val: string) {
              return {
                order() {
                  if (table === 'company_jv_relationships') {
                    return Promise.resolve({
                      data: MOCK_JV_REL_ROWS.filter((r) => r.primary_company_id === val),
                      error: null,
                    });
                  }
                  return Promise.resolve({ data: [], error: null });
                },
              };
            },
            order() {
              return Promise.resolve({ data: rows, error: null });
            },
          };
        },
      };
    },
  } as any;
}

const SYNTHETIC_TENDER_SPEC: any = {
  tenderTitle: 'Synthetic Multi-Company Verification Tender',
  estimatedCostCr: 200,
  evaluationDateIso: '2026-12-18',
  financialRules: [
    {
      ruleId: 'FIN_TO_1',
      title: 'Minimum Average Annual Turnover Rs 500 Cr',
      ruleKind: 'THREE_YEAR_AVG_TURNOVER',
      requiredAmountCr: 500,
      sourcePage: 10,
      clauseNumber: 'Clause 4.1.1',
      verbatimQuote: 'Minimum average annual turnover of Rs 500 Cr in last 3 financial years.',
      evidenceVerified: true,
    },
    {
      ruleId: 'FIN_NW_1',
      title: 'Minimum Net Worth Rs 100 Cr',
      ruleKind: 'NET_WORTH',
      requiredAmountCr: 100,
      sourcePage: 10,
      clauseNumber: 'Clause 4.1.2',
      verbatimQuote: 'Minimum positive net worth of Rs 100 Cr.',
      evidenceVerified: true,
    },
    {
      ruleId: 'FIN_SOL_1',
      title: 'Bank Solvency Rs 200 Cr',
      ruleKind: 'SOLVENCY',
      requiredAmountCr: 200,
      sourcePage: 11,
      clauseNumber: 'Clause 4.1.3',
      verbatimQuote: 'Bank solvency certificate of at least Rs 200 Cr.',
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

let passed = 0;
async function check(name: string, fn: () => void | Promise<void>): Promise<void> {
  await fn();
  passed += 1;
  console.log(`  [PASS] ${name}`);
}

async function main() {
  console.log('=== Phase GA-Infra-04: Multi-Company Primary Bidder Backend Tests ===');
  const mockSb = makeMockSupabaseClient(MOCK_SUPABASE_ROWS);

  // 1. Desire Energy Alone loads only Desire Energy credentials
  await check('1. Desire Energy Alone loads only Desire Energy credentials', async () => {
    const res = await resolvePrimaryBidderKnowledgeAdapter({
      leadCompanyId: DESIRE_ENERGY_COMPANY_ID,
      supabaseClientOverride: mockSb,
    });
    assert.equal(res.leadCompanyId, 'comp-desire-01');
    const bundle = res.adapter.retrieveVerifiedKnowledge('comp-desire-01', { evaluationDate: '2026-12-18' });
    assert.ok(bundle);
    assert.equal(bundle.companyId, 'comp-desire-01');
    assert.equal(bundle.identifiers.cin, DESIRE_ENERGY_MASTER.cin);
    assert.equal(bundle.solvency.amountCr, 72.18);
    assert.ok(bundle.similarWorks.every((w) => w.projectId.startsWith('DES-PRJ-')));
  });

  // 2. GA Infra Alone loads only GA Infra credentials from Supabase row
  await check('2. GA Infra Alone loads only GA Infra credentials from Supabase-schema row', async () => {
    const res = await resolvePrimaryBidderKnowledgeAdapter({
      leadCompanyId: GA_INFRA_COMPANY_ID,
      supabaseClientOverride: mockSb,
    });
    assert.equal(res.leadCompanyId, 'comp-ga-infra-01');
    const bundle = res.adapter.retrieveVerifiedKnowledge('comp-ga-infra-01', { evaluationDate: '2026-12-18' });
    assert.ok(bundle);
    assert.equal(bundle.companyId, 'comp-ga-infra-01');
    assert.equal(bundle.companyName, 'GA INFRA PRIVATE LIMITED');
    assert.equal(bundle.identifiers.cin, 'U45400RJ2012PTC045417');
    assert.equal(bundle.identifiers.pan, '');
    assert.equal(bundle.identifiers.gst, '');
    assert.equal(bundle.financials.annualTurnovers.length, 7);
    assert.equal(bundle.financials.threeYearAverageTurnover.amountCr, 1512.78);
    assert.equal(bundle.financials.latestVerifiedNetWorth?.amountCr, 537.34);
    assert.equal(bundle.solvency.amountCr, 475.11);
    assert.equal(bundle.solvency.isVerified, true);
    assert.equal(bundle.similarWorks.length, 6);
    const ramganj = bundle.similarWorks.find((w) => w.projectId === 'GA-PRJ-03');
    assert.equal(ramganj?.verificationStatus, 'AMBIGUOUS');
    assert.equal(ramganj?.isVerified, false);
    assert.equal(bundle.registrations.length, 0);
    assert.equal(bundle.blacklisting.verificationStatus, 'MISSING');
  });

  // 3. Desire Energy + JV loads Desire Energy + selected partner
  await check('3. Desire Energy + JV loads Desire Energy and selected partner bundles', async () => {
    const res = await resolvePrimaryBidderKnowledgeAdapter({
      leadCompanyId: DESIRE_ENERGY_COMPANY_ID,
      jvPartnerId: 'comp-vhp-04',
      supabaseClientOverride: mockSb,
    });
    const lead = res.adapter.retrieveVerifiedKnowledge('comp-desire-01');
    const partner = res.adapter.retrieveVerifiedKnowledge('comp-vhp-04');
    assert.equal(lead?.companyId, 'comp-desire-01');
    assert.equal(partner?.companyId, 'comp-vhp-04');
    assert.equal(partner?.companyName, 'VINOD H PATEL');
  });

  // 4. GA Infra + JV loads GA Infra + selected partner
  await check('4. GA Infra + JV loads GA Infra and selected partner bundles', async () => {
    const res = await resolvePrimaryBidderKnowledgeAdapter({
      leadCompanyId: GA_INFRA_COMPANY_ID,
      jvPartnerId: 'comp-baba-construction-01',
      supabaseClientOverride: mockSb,
    });
    const lead = res.adapter.retrieveVerifiedKnowledge('comp-ga-infra-01', { evaluationDate: '2026-12-18' });
    const partner = res.adapter.retrieveVerifiedKnowledge('comp-baba-construction-01', { evaluationDate: '2026-12-18' });
    assert.equal(lead?.companyId, 'comp-ga-infra-01');
    assert.equal(partner?.companyId, 'comp-baba-construction-01');
    assert.equal(partner?.companyName, 'BABA CONSTRUCTION PRIVATE LIMITED');
  });

  // 5. GA Infra partner options contain exact 5 documented partners
  await check('5. GA Infra partner options contain exact 5 documented partners from company_jv_relationships', async () => {
    const res = await resolveSelectablePartnersForPrimaryBidder({
      primaryCompanyId: GA_INFRA_COMPANY_ID,
      supabaseClientOverride: mockSb,
    });
    assert.equal(res.source, 'supabase_relationships');
    assert.equal(res.partners.length, 5);
    assert.deepEqual(
      res.partners.map((p) => p.partnerId).sort(),
      [
        'comp-baba-construction-01',
        'comp-brccpl-01',
        'comp-dara-01',
        'comp-lahoty-buildcon-01',
        'comp-ssg-jaipur-01',
      ]
    );
    const muz = res.partners.find((p) => p.partnerId === 'comp-lahoty-buildcon-01');
    assert.equal(muz?.projectConcessionaireId, 'comp-muzaffarnagar-stp-spv-01');
    assert.equal(muz?.primarySharePct, 51);
    assert.equal(muz?.partnerSharePct, 49);
  });

  // 6. Desire Energy partner options remain unchanged
  await check('6. Desire Energy partner options remain unchanged and exclude GA Infra entities', async () => {
    const res = await resolveSelectablePartnersForPrimaryBidder({
      primaryCompanyId: DESIRE_ENERGY_COMPANY_ID,
      companiesOverride: [
        { id: 'comp-desire-01', name: 'DESIRE ENERGY SOLUTIONS PRIVATE LIMITED', type: 'Desire Energy' },
        { id: 'comp-ga-infra-01', name: 'GA INFRA PRIVATE LIMITED', type: 'Primary Bidder' },
        { id: 'comp-vhp-04', name: 'VINOD H PATEL', type: 'JV Partner' },
        { id: 'comp-divija-02', name: 'DIVIJA CONSTRUCTION', type: 'JV Partner' },
        { id: 'comp-aapl-05', name: 'ADROIT ASSOCIATES PRIVATE LIMITED', type: 'JV Partner' },
        { id: 'comp-lt-03', name: 'LARSEN & TOUBRO', type: 'Competitor' },
        ...GA_INFRA_JV_PARTNER_REGISTRY.map((p) => ({ id: p.id, name: p.name, type: 'JV Partner' })),
        ...GA_INFRA_PROJECT_CONCESSIONAIRE_REGISTRY.map((s) => ({
          id: s.id,
          name: s.name,
          type: 'Project Concessionaire / SPV',
        })),
      ],
    });
    assert.deepEqual(
      res.partners.map((p) => p.partnerId).sort(),
      ['comp-aapl-05', 'comp-divija-02', 'comp-vhp-04']
    );
  });

  // 7. Self-JV selection is blocked
  await check('7. Self-JV selection is blocked for both Desire Energy and GA Infra', () => {
    const v1 = validatePrimaryBidderAndPartner({
      leadCompanyId: GA_INFRA_COMPANY_ID,
      jvMode: 'with_jv',
      jvPartnerId: GA_INFRA_COMPANY_ID,
    });
    assert.equal(v1.valid, false);
    assert.match(v1.error || '', /Self-JV/i);

    const v2 = validatePrimaryBidderAndPartner({
      leadCompanyId: DESIRE_ENERGY_COMPANY_ID,
      jvMode: 'with_jv',
      jvPartnerId: DESIRE_ENERGY_COMPANY_ID,
    });
    assert.equal(v2.valid, false);
    assert.match(v2.error || '', /Self-JV/i);
  });

  // 8. SPV is not exposed or accepted as a direct partner; unrelated partner rejected for GA Infra
  await check('8. SPV and unrelated Desire partners are rejected for GA Infra', () => {
    const spvCheck = validatePrimaryBidderAndPartner({
      leadCompanyId: GA_INFRA_COMPANY_ID,
      jvMode: 'with_jv',
      jvPartnerId: 'comp-muzaffarnagar-stp-spv-01',
    });
    assert.equal(spvCheck.valid, false);
    assert.match(spvCheck.error || '', /SPV/i);

    const unrelatedCheck = validatePrimaryBidderAndPartner({
      leadCompanyId: GA_INFRA_COMPANY_ID,
      jvMode: 'with_jv',
      jvPartnerId: 'comp-vhp-04',
    });
    assert.equal(unrelatedCheck.valid, false);
    assert.match(unrelatedCheck.error || '', /not a documented historical JV partner/i);
  });

  // 9 & 13. Missing partner financials remain MISSING/CANNOT_CHECK and historical shares do NOT invent a pooling formula
  await check('9 & 13. Missing partner financials stay CANNOT_CHECK and historical JV shares invent no pooling formula', async () => {
    const adapter = new ReadOnlyPublicCompaniesAdapter([LIVE_GA_INFRA_DB_ROW, LIVE_BABA_DB_ROW]);
    const gaBundle = adapter.retrieveVerifiedKnowledge('comp-ga-infra-01', { evaluationDate: '2026-12-18' })!;
    const babaBundle = adapter.retrieveVerifiedKnowledge('comp-baba-construction-01', { evaluationDate: '2026-12-18' })!;

    assert.equal(babaBundle.financials.threeYearAverageTurnover.verificationStatus, 'MISSING');
    assert.equal(babaBundle.solvency.verificationStatus, 'MISSING');
    assert.equal(babaBundle.similarWorks.length, 0);

    const perspectives = evaluateThreePerspectives(SYNTHETIC_TENDER_SPEC, gaBundle, {
      partnerKnowledge: babaBundle,
      partnerRequestedId: 'comp-baba-construction-01',
      partnerRequestedName: 'BABA CONSTRUCTION PRIVATE LIMITED',
    });

    // GA Infra Alone passes Rs 500 Cr turnover, Rs 100 Cr NW, Rs 200 Cr solvency
    assert.equal(
      perspectives.desire.sections.Financial.every((c: any) => c.status === 'PASS'),
      true,
      'GA Infra Alone should PASS financial thresholds using GA Infra credentials'
    );
    // BABA Alone has missing financials -> CANNOT_CHECK (never inherits GA Infra)
    assert.equal(
      perspectives.jv.sections.Financial.every((c: any) => c.status === 'CANNOT_CHECK'),
      true,
      'BABA Alone must return CANNOT_CHECK on missing financial credentials'
    );
    // Combined with FORMULA_NOT_SPECIFIED does NOT invent a 90:10 pooling formula
    assert.equal(
      perspectives.combined.jvEvaluation?.financialRuleMode,
      'FORMULA_NOT_SPECIFIED',
      'Historical JV share must never invent an automatic pooling formula when tender formula is unspecified'
    );
  });

  // 10. Zero Desire Energy leakage into GA Infra (fail-closed adapter + fail-closed Excel Sheet 2)
  await check('10. Zero Desire Energy leakage into GA Infra when DB unavailable or snapshot absent', async () => {
    const emptyAdapter = new ReadOnlyPublicCompaniesAdapter([]);
    assert.equal(
      emptyAdapter.retrieveVerifiedKnowledge('comp-ga-infra-01'),
      null,
      'Missing GA Infra DB row must return null, never DESIRE_ENERGY_MASTER'
    );

    const gaExcelNoSnapshot = buildEligibilityExcelViewModel(
      {
        tender_id: 'T-GA-01',
        filename: 'test.pdf',
        lead_company_id: 'comp-ga-infra-01',
        lead_company_name: 'GA INFRA PRIVATE LIMITED',
        clauses_breakdown: [],
      },
      { activePerspectiveKey: 'desire' }
    );
    const sheet2Primary = gaExcelNoSnapshot.companyDataUsed.companies![0];
    assert.equal(sheet2Primary.companyId, 'comp-ga-infra-01');
    assert.equal(sheet2Primary.profileAvailable, false);
    assert.notEqual(sheet2Primary.cin, DESIRE_ENERGY_MASTER.cin);
  });

  // 11. Zero GA Infra leakage into Desire Energy
  await check('11. Zero GA Infra leakage into Desire Energy evaluation', async () => {
    const adapter = new ReadOnlyPublicCompaniesAdapter([LIVE_GA_INFRA_DB_ROW]);
    const desireBundle = adapter.retrieveVerifiedKnowledge('comp-desire-01', { evaluationDate: '2026-12-18' })!;
    const perspectives = evaluateThreePerspectives(SYNTHETIC_TENDER_SPEC, desireBundle, {});
    // Desire Energy (avg 271.94 Cr, NW 52.62 Cr, Solvency 72.18 Cr) must FAIL 500 Cr / 100 Cr / 200 Cr (proving GA Infra's 1512.78 / 537.34 / 475.11 did NOT leak!)
    assert.equal(
      perspectives.desire.sections.Financial.every((c: any) => c.status === 'FAIL'),
      true,
      'Desire Energy must use its own financials and FAIL thresholds above Desire capacity'
    );
  });

  // 12. Durable workflow start & retry/resume preserve `leadCompanyId`
  await check('12. Durable workflow start and retry/resume preserve leadCompanyId', async () => {
    const storedCheckpoints = new Map<string, DurableJobCheckpointEnvelope>();
    const dispatchedEvents: any[] = [];
    const mockStorage: any = {
      environment: 'preview',
      async downloadCheckpoint(_u: string, jobId: string) {
        return storedCheckpoints.get(jobId) || null;
      },
      async uploadCheckpoint(_u: string, jobId: string, env: DurableJobCheckpointEnvelope) {
        storedCheckpoints.set(jobId, env);
      },
    };

    const mockInngestDiag: any = {
      ready: true,
      configured: true,
      eventKeyPresent: true,
      signingKeyPresent: true,
      warnings: [],
    };

    const startRes = await handleStartDurableExtractionRequest({
      userId: 'EMP001',
      storage: mockStorage,
      inngestDiag: mockInngestDiag,
      body: {
        job_id: 'job_ga_infra_test_01',
        storage_path: 'preview-uploads/EMP001/1700000000_test.pdf',
        filename: 'test.pdf',
        lead_company_id: 'comp-ga-infra-01',
        jv_mode: 'with_jv',
        jv_partner_id: 'comp-baba-construction-01',
      },
      sendEvent: async (evt: any) => {
        dispatchedEvents.push(evt);
      },
    });
    assert.equal(startRes.httpStatus, 202);
    assert.equal(dispatchedEvents.length, 1);
    assert.equal(dispatchedEvents[0].data.leadCompanyId, 'comp-ga-infra-01');
    assert.equal(dispatchedEvents[0].data.jvPartnerId, 'comp-baba-construction-01');

    const savedEnv = storedCheckpoints.get('job_ga_infra_test_01')!;
    assert.equal(savedEnv.leadCompanyId, 'comp-ga-infra-01');
    const progressView = buildPersistedJobProgressView(savedEnv);
    assert.equal(progressView.lead_company_id, 'comp-ga-infra-01');

    // Simulate retry/resume call omitting lead_company_id in retry body -> preserves persisted comp-ga-infra-01
    const retryRes = await handleStartDurableExtractionRequest({
      userId: 'EMP001',
      storage: mockStorage,
      inngestDiag: mockInngestDiag,
      body: {
        job_id: 'job_ga_infra_test_01',
        storage_path: 'preview-uploads/EMP001/1700000000_test.pdf',
        retry_deferred_batches: true,
      },
      sendEvent: async (evt: any) => {
        dispatchedEvents.push(evt);
      },
    });
    assert.equal(retryRes.httpStatus, 202);
    assert.equal(dispatchedEvents[1].data.leadCompanyId, 'comp-ga-infra-01');
    assert.equal(storedCheckpoints.get('job_ga_infra_test_01')?.leadCompanyId, 'comp-ga-infra-01');
  });

  // 14. Backward compatibility for legacy checkpoints & reports omitting `leadCompanyId`
  await check('14. Legacy checkpoints and UI/Excel contracts without leadCompanyId default cleanly to Desire Energy', () => {
    const legacyEnvelope: DurableJobCheckpointEnvelope = {
      jobId: 'job_legacy_desire',
      userId: 'EMP001',
      environment: 'preview',
      storagePath: 'preview-uploads/EMP001/legacy.pdf',
      filename: 'legacy.pdf',
      tenderTitle: 'Legacy Tender',
      projectCategory: 'EPC',
      jvMode: 'desire_alone',
      status: 'COMPLETED',
      pauseReason: null,
      quotaState: 'OK',
      checkpointState: {
        jobId: 'job_legacy_desire',
        documentSha256: 'abc',
        filename: 'legacy.pdf',
        totalPages: 10,
        pageDispositions: {},
        batches: [],
        extractedClauses: [],
        extractedTables: [],
        extractedAnchors: [],
        ocrFallbackPages: [],
        totalPromptTokens: 0,
        totalOutputTokens: 0,
        totalThinkingTokens: 0,
        createdAt: '2026-12-01T00:00:00Z',
        updatedAt: '2026-12-01T00:00:00Z',
      },
      updatedAt: '2026-12-01T00:00:00Z',
    };
    const progress = buildPersistedJobProgressView(legacyEnvelope);
    assert.equal(progress.lead_company_id, 'comp-desire-01');

    const legacyReport = {
      pipeline: 'vision_c4_generic',
      overall_verdict: 'ELIGIBLE',
      clauses_breakdown: [],
    };
    const legacyUi = deriveVisionPerspectiveData(
      legacyReport,
      resolveJvSelection('', [], legacyReport),
      'desire'
    );
    assert.equal(legacyUi.entityName, 'Desire Energy Alone');
    assert.equal(legacyUi.badge, 'OPTION 1 — DESIRE ENERGY ALONE');

    const gaReport = {
      pipeline: 'vision_c4_generic',
      lead_company_id: 'comp-ga-infra-01',
      lead_company_name: 'GA INFRA PRIVATE LIMITED',
      overall_verdict: 'ELIGIBLE',
      clauses_breakdown: [],
    };
    const gaUi = deriveVisionPerspectiveData(
      gaReport,
      resolveJvSelection('', [], gaReport),
      'desire'
    );
    assert.equal(gaUi.entityName, 'GA INFRA PRIVATE LIMITED Alone');
    assert.equal(gaUi.badge, 'OPTION 1 — GA INFRA PRIVATE LIMITED ALONE');
  });

  // 15. Legacy synchronous fallback rejects GA Infra fail-closed while preserving Desire Energy
  await check('15. Legacy synchronous evaluation path rejects GA Infra fail-closed and preserves Desire Energy', () => {
    const gaLegacy = validateLegacyPathPrimaryBidder(GA_INFRA_COMPANY_ID);
    assert.equal(gaLegacy.supported, false);
    assert.equal(gaLegacy.errorCode, 'UNSUPPORTED_PRIMARY_BIDDER_PATH');
    assert.match(gaLegacy.message || '', /comp-ga-infra-01/);
    assert.match(gaLegacy.message || '', /legacy synchronous/i);

    const desireLegacy = validateLegacyPathPrimaryBidder(DESIRE_ENERGY_COMPANY_ID);
    assert.equal(desireLegacy.supported, true);
    assert.equal(desireLegacy.leadCompanyId, 'comp-desire-01');

    const defaultLegacy = validateLegacyPathPrimaryBidder(undefined);
    assert.equal(defaultLegacy.supported, true);
    assert.equal(defaultLegacy.leadCompanyId, 'comp-desire-01');
  });

  console.log(`\nALL ${passed}/${passed} PHASE GA-INFRA-04 ASSERTIONS PASSED.`);
}

main().catch((err) => {
  console.error('TEST FAILED:', err);
  process.exit(1);
});
