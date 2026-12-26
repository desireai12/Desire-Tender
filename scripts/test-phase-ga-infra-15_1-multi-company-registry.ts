/**
 * Phase GA-Infra-15.1 — Universal Multi-Company Registry & Structured Field Mapping Tests
 *
 * Verifies all 10 Phase 15.1 acceptance criteria using strictly isolated fixtures
 * without modifying any production company records, database rows, or evaluator logic.
 */

import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';

import {
  DESIRE_ENERGY_COMPANY_ID,
  GA_INFRA_COMPANY_ID,
  isEligiblePrimaryBidderRow,
  listRegisteredPrimaryBidders,
  resolvePrimaryBidderKnowledgeAdapter,
  resolveSelectablePartnersForPrimaryBidder,
  validatePrimaryBidderAndPartner,
} from '../apps/web/src/lib/new-eligibility/primaryBidderResolver';
import {
  mapPublicCompanyRowToKnowledgeBundle,
  type PublicCompanyDbRow,
} from '../apps/web/src/lib/new-eligibility/publicCompaniesKnowledgeAdapter';
import {
  GA_INFRA_FINANCIAL_STATEMENTS,
  GA_INFRA_PROPOSED_PUBLIC_COMPANIES_ROWS,
} from '../apps/web/src/lib/new-eligibility/gaInfraProfile';
import {
  buildGenericTenderSpecFromVerifiedExtraction,
  evaluateGenericTender,
} from '../apps/web/src/lib/new-eligibility/genericTenderEvaluator';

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

async function main() {
  console.log('\n=== Phase GA-Infra-15.1: Universal Multi-Company Registry & Structured Mapping Suite ===\n');

  const gaInfraDbRow: PublicCompanyDbRow = {
    ...GA_INFRA_PROPOSED_PUBLIC_COMPANIES_ROWS[0],
    financials: {
      year_wise_statements: GA_INFRA_FINANCIAL_STATEMENTS,
      solvency_certificate: GA_INFRA_PROPOSED_PUBLIC_COMPANIES_ROWS[0].solvency_certificate,
    },
    uploaded_documents: ['CA Certiifcate_2025-26.pdf', 'solvency certificate.pdf'],
  };

  // Synthetic 3rd registered primary bidder (isolated test fixture only — never written to DB)
  const futureEpcRow: PublicCompanyDbRow = {
    id: 'comp-future-epc-03',
    name: 'FUTURE WATER INFRASTRUCTURE EPC LTD',
    type: 'Primary Bidder',
    cin_registration: 'U45200GJ2018PLC099999',
    pan_number: 'AABCF9999Z',
    gst_number: '24AABCF9999Z1Z5',
    annual_turnover: {
      'FY 2023-24': { value_cr: 180.5, construction_turnover_cr: 175.0, source: 'CA_Future_2026.pdf, p.1', verified: true },
      'FY 2024-25': { value_cr: 210.0, construction_turnover_cr: 205.2, source: 'CA_Future_2026.pdf, p.1', verified: true },
      'FY 2025-26': { value_cr: 245.5, construction_turnover_cr: 240.0, source: 'CA_Future_2026.pdf, p.1', verified: true },
    },
    average_turnover: 212.0,
    net_worth: 92.4,
    solvency: 85.0,
    solvency_certificate: {
      bank_name: 'State Bank of India',
      certificate_no: 'SBI/SOL/2026/001',
      issue_date: '01/04/2026',
      amount_cr: 85.0,
      validity: 'Valid up to 31/03/2027',
      verified: true,
      source_file: 'SBI_Solvency_Future.pdf',
    },
    credit_facilities: [
      {
        facility_type: 'UNUTILIZED_CREDIT_LIMIT',
        bank_name: 'State Bank of India',
        certificate_no: 'SBI/CF/2026/009',
        issue_date: '10/04/2026',
        sanctioned_amount_cr: 60.0,
        unutilized_amount_cr: 42.5,
        validity: 'Valid up to 31/03/2027',
        verified: true,
        source_file: 'SBI_CreditFacility_Future.pdf',
        source_page: 'Page 1',
      },
    ],
    financials: {
      year_wise_statements: [
        {
          financialYear: 'FY 2023-24',
          accountingStandard: 'INDIAN_GAAP',
          netWorthCr: 64.2,
          patLakhs: 1450.0,
          pbtLakhs: 1980.0,
          workingCapitalCr: 31.5,
          constructionTurnoverCr: 175.0,
          provenance: { sourceFile: 'CA_Future_2026.pdf', sourcePage: 'Page 1', verificationStatus: 'VERIFIED', reviewNotes: 'Net Worth per Indian GAAP excluding Revaluation Reserve.' },
        },
        {
          financialYear: 'FY 2024-25',
          accountingStandard: 'INDIAN_GAAP',
          netWorthCr: 78.1,
          patLakhs: 1820.0,
          pbtLakhs: 2450.0,
          workingCapitalCr: 38.0,
          constructionTurnoverCr: 205.2,
          provenance: { sourceFile: 'CA_Future_2026.pdf', sourcePage: 'Page 1', verificationStatus: 'VERIFIED', reviewNotes: 'Net Worth per Indian GAAP excluding Revaluation Reserve.' },
        },
        {
          financialYear: 'FY 2025-26',
          accountingStandard: 'INDIAN_GAAP',
          netWorthCr: 92.4,
          patLakhs: 2110.0,
          pbtLakhs: 2890.0,
          workingCapitalCr: 44.8,
          constructionTurnoverCr: 240.0,
          provenance: { sourceFile: 'CA_Future_2026.pdf', sourcePage: 'Page 1', verificationStatus: 'VERIFIED', reviewNotes: 'Net Worth per Indian GAAP excluding Revaluation Reserve.' },
        },
      ],
    },
    equipment_machinery: [
      '4 Hydraulic Excavators', // plain string -> MUST stay UNVERIFIED
      {
        equipment_name: 'Horizontal Directional Drilling Rig',
        equipment_type: 'Pipeline Drilling',
        quantity: 2,
        ownership_status: 'OWNED',
        verified: true,
        source_file: 'Equipment_Invoices_Future.pdf',
        source_page: 'Page 3',
      },
    ],
    manpower_technical_staff: [
      '12 Civil Engineers', // plain string -> MUST stay UNVERIFIED
      {
        role_title: 'Project Manager',
        person_name: 'A. K. Mehta',
        qualification: 'B.E. Civil',
        experience_years: 15,
        verified: true,
        source_file: 'CV_AK_Mehta.pdf',
        source_page: 'Page 1',
      },
    ],
    statutory_docs: ['GST Registration Certificate'],
    uploaded_documents: ['Unindexed_Profile_Future.pdf', 'Random_Annex_Future.pdf'],
    project_register: [
      {
        project_id: 'FUT-PRJ-01',
        project_name: 'Bulk Water Transmission Main (1200mm MS, 8 km)',
        client: 'State Water Board',
        category: 'Bulk Water Supply Pipeline EPC',
        scope_tags: ['water supply', 'pipeline', 'ms pipe'],
        contract_value_cr: 120.0,
        desire_share_pct: 100,
        desire_value_cr: 120.0,
        execution_value_cr: 120.0,
        completion_year: 2025,
        quantities: { ms_1200mm_pipe_m: 8000 },
        certificate_ref: 'Cert-FUT-01',
        source_file: 'FUT_PRJ_01_Cert.pdf',
        is_verified: true,
      },
    ],
  };

  const futurePartnerRow: PublicCompanyDbRow = {
    id: 'comp-future-partner-01',
    name: 'FUTURE HYDRO PARTNER LLP',
    type: 'JV Partner',
    average_turnover: 65.0,
    net_worth: 22.0,
  };

  const competitorRow: PublicCompanyDbRow = {
    id: 'comp-competitor-99',
    name: 'RIVAL INFRA CORP',
    type: 'Competitor',
  };

  const allFixtureCompanies: PublicCompanyDbRow[] = [
    { id: DESIRE_ENERGY_COMPANY_ID, name: 'DESIRE ENERGY SOLUTIONS PRIVATE LIMITED', type: 'Desire Energy' },
    gaInfraDbRow,
    futureEpcRow,
    futurePartnerRow,
    competitorRow,
  ];

  await test('1. Desire Energy remains selectable and preserves existing DESIRE_ENERGY_MASTER standalone evaluation behavior', async () => {
    const resolved = await resolvePrimaryBidderKnowledgeAdapter({
      leadCompanyId: DESIRE_ENERGY_COMPANY_ID,
      companiesOverride: allFixtureCompanies,
    });
    assert.equal(resolved.leadCompanyId, DESIRE_ENERGY_COMPANY_ID);
    const bundle = resolved.adapter.retrieveVerifiedKnowledge(DESIRE_ENERGY_COMPANY_ID, {
      evaluationDate: '2026-12-23',
    });
    assert.ok(bundle, 'Desire Energy bundle must resolve');
    assert.equal(bundle!.companyName, 'DESIRE ENERGY SOLUTIONS PRIVATE LIMITED');
    assert.equal(bundle!.financials.threeYearAverageTurnover.amountCr, 271.94);
    assert.equal(bundle!.solvency.amountCr, 72.18);
  });

  await test('2. GA Infra remains selectable and preserves verified 7-year financials & project data', async () => {
    const resolved = await resolvePrimaryBidderKnowledgeAdapter({
      leadCompanyId: GA_INFRA_COMPANY_ID,
      companiesOverride: allFixtureCompanies,
    });
    assert.equal(resolved.leadCompanyId, GA_INFRA_COMPANY_ID);
    const bundle = resolved.adapter.retrieveVerifiedKnowledge(GA_INFRA_COMPANY_ID, {
      evaluationDate: '2026-12-23',
    });
    assert.ok(bundle, 'GA Infra bundle must resolve');
    assert.equal(bundle!.companyName, 'GA INFRA PRIVATE LIMITED');
    assert.equal(bundle!.financials.threeYearAverageTurnover.amountCr, 1512.78);
    assert.equal(bundle!.financials.netWorthRecords.length, 7);
    assert.equal(bundle!.similarWorks.length, 6);
  });

  await test('3. Synthetic third company is dynamically discovered, validated, and evaluated with zero company-specific code', async () => {
    const listed = await listRegisteredPrimaryBidders({ companiesOverride: allFixtureCompanies });
    assert.equal(listed.source, 'supabase_companies');
    const ids = listed.bidders.map((b) => b.id);
    assert.ok(ids.includes(DESIRE_ENERGY_COMPANY_ID));
    assert.ok(ids.includes(GA_INFRA_COMPANY_ID));
    assert.ok(ids.includes('comp-future-epc-03'));
    assert.ok(!ids.includes('comp-future-partner-01'), 'JV Partner must not appear as Primary Bidder');
    assert.ok(!ids.includes('comp-competitor-99'), 'Competitor must not appear as Primary Bidder');
    assert.equal(isEligiblePrimaryBidderRow(competitorRow), false);

    const resolved = await resolvePrimaryBidderKnowledgeAdapter({
      leadCompanyId: 'comp-future-epc-03',
      companiesOverride: allFixtureCompanies,
    });
    const bundle = resolved.adapter.retrieveVerifiedKnowledge('comp-future-epc-03', {
      evaluationDate: '2026-12-23',
    });
    assert.ok(bundle, 'Future company bundle must resolve');
    assert.equal(bundle!.companyId, 'comp-future-epc-03');
    assert.equal(bundle!.financials.threeYearAverageTurnover.amountCr, 212);

    // Evaluate against a generic tender spec using the exact same evaluator
    const spec = buildGenericTenderSpecFromVerifiedExtraction({
      tenderTitle: 'Generic Water Transmission Tender',
      estimatedCostCr: 200,
      verifiedCriteria: [
        {
          criterionId: 'T_MAAT',
          clauseNumber: '3.1',
          criterionType: 'FINANCIAL',
          parameterKey: 'annual_turnover',
          sourcePage: 10,
          summary: 'Minimum average annual turnover >= 50% of estimated cost.',
          verbatimQuote: 'Minimum average annual turnover >= 50% of estimated cost.',
          verificationStatus: 'VERIFIED',
          isVerified: true,
          extractedNumericValue: 50,
          extractedUnit: '%',
        },
      ],
    });
    const evalRep = evaluateGenericTender(spec, bundle!);
    assert.equal(evalRep.sections.Financial[0].status, 'PASS');
  });

  await test('4. Strict company-ID isolation: switching companies never leaks another company data', async () => {
    const gaResolved = await resolvePrimaryBidderKnowledgeAdapter({
      leadCompanyId: GA_INFRA_COMPANY_ID,
      companiesOverride: allFixtureCompanies,
    });
    assert.equal(
      gaResolved.adapter.retrieveVerifiedKnowledge('comp-future-epc-03'),
      null,
      'GA Infra scoped adapter must NOT expose Future EPC data'
    );

    const futResolved = await resolvePrimaryBidderKnowledgeAdapter({
      leadCompanyId: 'comp-future-epc-03',
      companiesOverride: allFixtureCompanies,
    });
    assert.equal(
      futResolved.adapter.retrieveVerifiedKnowledge(GA_INFRA_COMPANY_ID),
      null,
      'Future EPC scoped adapter must NOT expose GA Infra data'
    );
  });

  await test('5. JV partner loading obeys company-specific relationships and blocks self-JV / invalid partners', async () => {
    const selfJv = validatePrimaryBidderAndPartner({
      leadCompanyId: 'comp-future-epc-03',
      jvMode: 'with_jv',
      jvPartnerId: 'comp-future-epc-03',
      registeredPrimaryBidderIds: ['comp-desire-01', 'comp-ga-infra-01', 'comp-future-epc-03'],
    });
    assert.equal(selfJv.valid, false, 'Self-JV must be rejected');

    const partners = await resolveSelectablePartnersForPrimaryBidder({
      primaryCompanyId: 'comp-future-epc-03',
      companiesOverride: allFixtureCompanies,
      relationshipsOverride: [
        {
          id: 'rel-fut-1',
          primary_company_id: 'comp-future-epc-03',
          partner_company_id: 'comp-future-partner-01',
          jv_entity_name: 'Future-Hydro JV',
          project_id: 'FUT-PRJ-01',
          project_name: 'Bulk Water Transmission Main',
          primary_share_pct: 70,
          partner_share_pct: 30,
          shareholding_established: true,
          execution_attribution: '70:30 JV',
          source_file: 'JV_MOU_Future.pdf',
          source_page: 'Page 2',
        },
      ],
    });
    assert.equal(partners.partners.length, 1);
    assert.equal(partners.partners[0].partnerId, 'comp-future-partner-01');
  });

  await test('6. PAT, PBT, Working Capital, and Construction Turnover map accurately with units (Cr) and FYs for GA Infra & Future EPC', () => {
    const gaBundle = mapPublicCompanyRowToKnowledgeBundle(gaInfraDbRow, { evaluationDate: '2026-12-23' });
    assert.equal(gaBundle.financials.constructionTurnovers?.length, 7);
    assert.equal(gaBundle.financials.profitAfterTaxRecords?.length, 7);
    assert.equal(gaBundle.financials.profitBeforeTaxRecords?.length, 7);
    assert.equal(gaBundle.financials.workingCapitalRecords?.length, 7);

    const pat2526 = gaBundle.financials.profitAfterTaxRecords?.find((r) => r.financialYear === 'FY 2025-26');
    assert.equal(pat2526?.amountCr, 62.08);
    assert.equal(pat2526?.unit, 'Cr');
    assert.equal(pat2526?.isVerified, true);
    assert.equal(pat2526?.sourceDocument, 'CA Certiifcate_2025-26.pdf');

    const wc2526 = gaBundle.financials.workingCapitalRecords?.find((r) => r.financialYear === 'FY 2025-26');
    assert.equal(wc2526?.amountCr, 309.85);
    assert.equal(wc2526?.isVerified, true);

    const ct2324 = gaBundle.financials.constructionTurnovers?.find((r) => r.financialYear === 'FY 2023-24');
    assert.equal(ct2324?.amountCr, 1793.47);
    assert.equal(ct2324?.isVerified, true);
  });

  await test('7. Missing credit-facility evidence is NEVER synthesized from general solvency; explicit credit facilities map separately', () => {
    const gaBundle = mapPublicCompanyRowToKnowledgeBundle(gaInfraDbRow, { evaluationDate: '2026-12-23' });
    assert.equal(gaBundle.solvency.isVerified, true);
    assert.equal(gaBundle.solvency.amountCr, 475.11);
    assert.equal(gaBundle.creditFacilities?.length, 0, 'GA Infra general solvency must NOT populate creditFacilities');

    const futBundle = mapPublicCompanyRowToKnowledgeBundle(futureEpcRow, { evaluationDate: '2026-12-23' });
    assert.equal(futBundle.creditFacilities?.length, 1);
    assert.equal(futBundle.creditFacilities?.[0].unutilizedAmountCr, 42.5);
    assert.equal(futBundle.creditFacilities?.[0].isVerified, true);
    assert.equal(futBundle.creditFacilities?.[0].sourceDocument, 'SBI_CreditFacility_Future.pdf');
  });

  await test('8. Equipment, personnel, and statutory docs are NOT marked VERIFIED without explicit verified source provenance', () => {
    const futBundle = mapPublicCompanyRowToKnowledgeBundle(futureEpcRow, { evaluationDate: '2026-12-23' });
    assert.equal(futBundle.equipment.length, 2);
    assert.equal(futBundle.equipment[0].verificationStatus, 'UNVERIFIED', 'Plain string equipment must stay UNVERIFIED');
    assert.equal(futBundle.equipment[0].isVerified, false);
    assert.equal(futBundle.equipment[1].verificationStatus, 'VERIFIED', 'Provenance-backed equipment is VERIFIED');
    assert.equal(futBundle.equipment[1].isVerified, true);

    assert.equal(futBundle.personnel.length, 2);
    assert.equal(futBundle.personnel[0].verificationStatus, 'UNVERIFIED', 'Plain string personnel must stay UNVERIFIED');
    assert.equal(futBundle.personnel[0].isVerified, false);
    assert.equal(futBundle.personnel[1].verificationStatus, 'VERIFIED', 'Provenance-backed personnel is VERIFIED');

    assert.equal(futBundle.statutoryDocuments?.length, 1);
    assert.equal(futBundle.statutoryDocuments?.[0].verificationStatus, 'UNVERIFIED');
    assert.equal(futBundle.statutoryDocuments?.[0].isVerified, false);
  });

  await test('9. Filename-only uploaded_documents remain NOT_EXTRACTED, NOT_INDEXED, UNVERIFIED, and excluded from verified records', () => {
    const futBundle = mapPublicCompanyRowToKnowledgeBundle(futureEpcRow, { evaluationDate: '2026-12-23' });
    assert.equal(futBundle.documentInventory?.length, 2);
    for (const doc of futBundle.documentInventory || []) {
      assert.equal(doc.isFilenameOnly, true);
      assert.equal(doc.sourceOrigin, 'UPLOADED_DOCUMENTS_METADATA');
      assert.equal(doc.extractionStatus, 'NOT_EXTRACTED');
      assert.equal(doc.indexingStatus, 'NOT_INDEXED');
      assert.equal(doc.verificationStatus, 'UNVERIFIED');
    }
    const docInAll = futBundle.allRecords.some((r) => r.recordId.includes('UPLOAD_META'));
    assert.equal(docInAll, false, 'Filename-only metadata must never be counted in allRecords');
  });

  await test('10. Legacy RAG cleanup: unused retrieveRAGContextForTender & ingestDocumentInBackground removed from route.ts while rag.ts remains intact', () => {
    const repoRoot = path.resolve(__dirname, '..');
    const routeSrc = fs.readFileSync(path.join(repoRoot, 'apps/web/src/app/api/v1/[...path]/route.ts'), 'utf8');
    assert.ok(!routeSrc.includes('retrieveRAGContextForTender'), 'Unused retrieveRAGContextForTender import must be removed');
    assert.ok(!routeSrc.includes('ingestDocumentInBackground'), 'Unused ingestDocumentInBackground import must be removed');
    assert.ok(routeSrc.includes('INGESTION_TRACKER'), 'Active INGESTION_TRACKER import must be preserved');
    assert.ok(fs.existsSync(path.join(repoRoot, 'apps/web/src/lib/rag.ts')), 'rag.ts must NOT be deleted in Phase 15.1');
  });

  await test('11. GA-Infra-15.1.1 API wiring: route.ts GET /companies/partners and POST /tender/analyze dynamically validate against authorized DB primary bidders (all 9 scenarios)', async () => {
    const repoRoot = path.resolve(__dirname, '..');
    const routeSrc = fs.readFileSync(path.join(repoRoot, 'apps/web/src/app/api/v1/[...path]/route.ts'), 'utf8');
    assert.ok(routeSrc.includes('listRegisteredPrimaryBidders'), 'route.ts must import and call listRegisteredPrimaryBidders');
    assert.ok(
      (routeSrc.match(/listRegisteredPrimaryBidders\(\)/g) || []).length >= 2,
      'route.ts must call listRegisteredPrimaryBidders() in both GET /companies/partners and POST /tender/analyze'
    );

    // Invoke the actual Next.js route handlers (GET & POST) with a mocked read-only Supabase REST response
    const crypto = await import('node:crypto');
    const prevUrl = process.env.SUPABASE_URL;
    const prevKey = process.env.SUPABASE_SERVICE_ROLE_KEY;
    const prevSecret = process.env.SESSION_SECRET;
    const prevFetch = globalThis.fetch;
    const testSecret = 'ga-infra-15-1-1-isolated-test-session-secret-0123456789abcdef';
    process.env.SUPABASE_URL = 'https://mock-readonly.supabase.co';
    process.env.SUPABASE_SERVICE_ROLE_KEY = 'mock-readonly-key';
    process.env.SESSION_SECRET = testSecret;

    const payloadB64 = Buffer.from(
      JSON.stringify({
        employee_id: 'TEST-EMP-01',
        role: 'Admin',
        full_name: 'Isolated Test User',
        exp: Math.floor(Date.now() / 1000) + 3600,
      })
    ).toString('base64url');
    const sigB64 = crypto.createHmac('sha256', testSecret).update(payloadB64).digest('base64url');
    const testAuthHeader = `Bearer ${payloadB64}.${sigB64}`;

    const mockDbRows = [
      ...allFixtureCompanies,
      {
        id: 'comp-muzaffarnagar-stp-spv-01',
        name: 'MUZAFFARNAGAR STP PRIVATE LIMITED',
        type: 'Project Concessionaire / SPV',
      },
    ];

    globalThis.fetch = (async (input: any) => {
      const urlStr = String(typeof input === 'string' ? input : input?.url || '');
      if (urlStr.includes('/rest/v1/companies')) {
        return new Response(JSON.stringify(mockDbRows), {
          status: 200,
          headers: { 'Content-Type': 'application/json' },
        });
      }
      if (urlStr.includes('/rest/v1/company_jv_relationships')) {
        return new Response(JSON.stringify([]), {
          status: 200,
          headers: { 'Content-Type': 'application/json' },
        });
      }
      return new Response(JSON.stringify([]), {
        status: 200,
        headers: { 'Content-Type': 'application/json' },
      });
    }) as any;

    const Module = (await import('node:module')).default as any;
    const origResolveFilename = Module._resolveFilename;
    const webSrcDir = path.join(repoRoot, 'apps/web/src');
    const webNodeModulesDir = path.join(repoRoot, 'apps/web/node_modules');
    Module._resolveFilename = function (request: string, parent: any, isMain: boolean, options: any) {
      if (typeof request === 'string' && request.startsWith('@/')) {
        return origResolveFilename.call(this, path.join(webSrcDir, request.slice(2)), parent, isMain, options);
      }
      try {
        return origResolveFilename.call(this, request, parent, isMain, options);
      } catch (err) {
        return origResolveFilename.call(this, path.join(webNodeModulesDir, request), parent, isMain, options);
      }
    };

    try {
      const { NextRequest } = await import('../apps/web/node_modules/next/server');
      const { GET, POST } = await import('../apps/web/src/app/api/v1/[...path]/route');

      const callPartnersGet = async (primaryId: string, withAuth = true) => {
        const req = new NextRequest(
          `http://localhost:3000/api/v1/companies/partners?primary_company_id=${encodeURIComponent(primaryId)}`,
          { method: 'GET', headers: withAuth ? { Authorization: testAuthHeader } : {} }
        );
        const res = await GET(req, { params: { path: ['companies', 'partners'] } });
        return { status: res.status, body: await res.json() };
      };

      const callAnalyzePost = async (payload: Record<string, any>, withAuth = true) => {
        const req = new NextRequest('http://localhost:3000/api/v1/tender/analyze', {
          method: 'POST',
          headers: withAuth
            ? { 'Content-Type': 'application/json', Authorization: testAuthHeader }
            : { 'Content-Type': 'application/json' },
          body: JSON.stringify(payload),
        });
        const res = await POST(req, { params: { path: ['tender', 'analyze'] } });
        return { status: res.status, body: await res.json() };
      };

      // 0. Unauthenticated request -> rejected (401)
      const rNoAuth = await callPartnersGet('comp-future-epc-03', false);
      assert.equal(rNoAuth.status, 401, 'Unauthenticated GET /companies/partners must be rejected with 401');

      // 1. Desire Energy -> 200
      const rDesire = await callPartnersGet(DESIRE_ENERGY_COMPANY_ID);
      assert.equal(rDesire.status, 200);
      assert.equal(rDesire.body.primary_company_id, DESIRE_ENERGY_COMPANY_ID);

      // 2. GA Infra -> 200
      const rGa = await callPartnersGet(GA_INFRA_COMPANY_ID);
      assert.equal(rGa.status, 200);
      assert.equal(rGa.body.primary_company_id, GA_INFRA_COMPANY_ID);

      // 3. Third registered primary bidder -> accepted by GET /companies/partners (200) AND passes bidder validation in POST /tender/analyze
      const rThirdGet = await callPartnersGet('comp-future-epc-03');
      assert.equal(rThirdGet.status, 200, `Expected 200 for 3rd registered primary bidder, got ${rThirdGet.status}: ${JSON.stringify(rThirdGet.body)}`);
      assert.equal(rThirdGet.body.primary_company_id, 'comp-future-epc-03');

      const rThirdPost = await callAnalyzePost({ lead_company_id: 'comp-future-epc-03', filename: 'test.pdf' });
      assert.notEqual(
        rThirdPost.body?.error_type,
        'INVALID_PRIMARY_BIDDER_OR_PARTNER',
        `3rd registered primary bidder must pass POST bidder validation, got: ${JSON.stringify(rThirdPost.body)}`
      );

      // 4. Competitor -> rejected (400)
      const rCompGet = await callPartnersGet('comp-competitor-99');
      assert.equal(rCompGet.status, 400);
      assert.equal(rCompGet.body.error_type, 'INVALID_PRIMARY_BIDDER');
      const rCompPost = await callAnalyzePost({ lead_company_id: 'comp-competitor-99' });
      assert.equal(rCompPost.status, 400);
      assert.equal(rCompPost.body.error_type, 'INVALID_PRIMARY_BIDDER_OR_PARTNER');

      // 5. SPV -> rejected (400)
      const rSpvGet = await callPartnersGet('comp-muzaffarnagar-stp-spv-01');
      assert.equal(rSpvGet.status, 400);
      const rSpvPost = await callAnalyzePost({ lead_company_id: 'comp-muzaffarnagar-stp-spv-01' });
      assert.equal(rSpvPost.status, 400);
      assert.equal(rSpvPost.body.error_type, 'INVALID_PRIMARY_BIDDER_OR_PARTNER');

      // 6. Unregistered company ID -> rejected (400) even if client tries to forge registeredPrimaryBidderIds
      const rUnregGet = await callPartnersGet('comp-unregistered-77');
      assert.equal(rUnregGet.status, 400);
      const rUnregPost = await callAnalyzePost({
        lead_company_id: 'comp-unregistered-77',
        registeredPrimaryBidderIds: ['comp-unregistered-77'],
      });
      assert.equal(rUnregPost.status, 400);
      assert.equal(rUnregPost.body.error_type, 'INVALID_PRIMARY_BIDDER_OR_PARTNER');

      // 7. Invalid primary bidder ID -> rejected (400)
      const rInvGet = await callPartnersGet('invalid-bidder-$$$');
      assert.equal(rInvGet.status, 400);
      const rInvPost = await callAnalyzePost({ lead_company_id: 'invalid-bidder-$$$' });
      assert.equal(rInvPost.status, 400);
      assert.equal(rInvPost.body.error_type, 'INVALID_PRIMARY_BIDDER_OR_PARTNER');

      // 8. Invalid JV partner (self-JV and unrelated partner for GA Infra) -> rejected (400)
      const rSelfJv = await callAnalyzePost({
        lead_company_id: 'comp-future-epc-03',
        jv_mode: 'with_jv',
        jv_partner_id: 'comp-future-epc-03',
      });
      assert.equal(rSelfJv.status, 400);
      assert.equal(rSelfJv.body.error_type, 'INVALID_PRIMARY_BIDDER_OR_PARTNER');

      const rBadGaPartner = await callAnalyzePost({
        lead_company_id: GA_INFRA_COMPANY_ID,
        jv_mode: 'with_jv',
        jv_partner_id: 'comp-future-partner-01',
      });
      assert.equal(rBadGaPartner.status, 400);
      assert.equal(rBadGaPartner.body.error_type, 'INVALID_PRIMARY_BIDDER_OR_PARTNER');

      // 9. Unauthorized company access (JV Partner row masquerading as Primary Bidder) -> rejected (400)
      const rUnauthPrimary = await callAnalyzePost({ lead_company_id: 'comp-future-partner-01' });
      assert.equal(rUnauthPrimary.status, 400);
      assert.equal(rUnauthPrimary.body.error_type, 'INVALID_PRIMARY_BIDDER_OR_PARTNER');
    } finally {
      Module._resolveFilename = origResolveFilename;
      globalThis.fetch = prevFetch;
      if (prevUrl === undefined) delete process.env.SUPABASE_URL;
      else process.env.SUPABASE_URL = prevUrl;
      if (prevKey === undefined) delete process.env.SUPABASE_SERVICE_ROLE_KEY;
      else process.env.SUPABASE_SERVICE_ROLE_KEY = prevKey;
      if (prevSecret === undefined) delete process.env.SESSION_SECRET;
      else process.env.SESSION_SECRET = prevSecret;
    }
  });

  console.log(`\nResult: ${passed}/${passed + failed} passed, ${failed} failed.`);
  if (failed > 0) process.exit(1);
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
