/**
 * Phase GA-Infra-02 — Verification & Data Isolation Test Suite
 *
 * Verifies:
 * 1. GA Infra verified profile completeness, 7-year CA financials, HDFC solvency, and 6 projects.
 * 2. Historical JV relationship register (5 JV/SPV links) & Deeg-Nagar non-JV substitution.
 * 3. JV partner profiles (5 partners) + separate SPV entity have zero fabricated credentials.
 * 4. Strict bidirectional isolation between Desire Energy, GA Infra, and all JV partners.
 * 5. Primary-bidder-aware partner selection prevents self-JV and unrelated partner leakage.
 * 6. Proposed `public.companies` rows map cleanly through `mapPublicCompanyRowToKnowledgeBundle`
 *    without auto-verifying missing partner fields.
 */

import assert from 'node:assert/strict';
import { DESIRE_ENERGY_MASTER } from '../apps/web/src/lib/new-eligibility/companyMaster';
import { defaultCompanyKnowledgeAdapter } from '../apps/web/src/lib/new-eligibility/verifiedCompanyKnowledge';
import { mapPublicCompanyRowToKnowledgeBundle } from '../apps/web/src/lib/new-eligibility/publicCompaniesKnowledgeAdapter';
import {
  buildGaInfraVerifiedKnowledgeBundle,
  buildJvPartnerVerifiedKnowledgeBundle,
  DESIRE_ENERGY_COMPANY_ID,
  GA_INFRA_CA_CERTIFICATE_META,
  GA_INFRA_COMPANY_ID,
  GA_INFRA_FINANCIAL_STATEMENTS,
  GA_INFRA_HISTORICAL_JV_RELATIONSHIPS,
  GA_INFRA_JV_PARTNER_REGISTRY,
  GA_INFRA_MASTER,
  GA_INFRA_MISSING_INFORMATION_REGISTER,
  GA_INFRA_PROJECT_CONCESSIONAIRE_REGISTRY,
  GA_INFRA_PROJECT_REGISTER,
  GA_INFRA_PROPOSED_PUBLIC_COMPANIES_ROWS,
  getPrimaryBidderPartnerOptions,
  PROPOSED_MINIMAL_ADDITIVE_DDL,
} from '../apps/web/src/lib/new-eligibility/gaInfraProfile';

let passed = 0;
function check(name: string, fn: () => void): void {
  fn();
  passed += 1;
  console.log(`  [PASS] ${name}`);
}

console.log('=== Phase GA-Infra-02: GA Infra Profile, JV Registry & Isolation Tests ===');

// 1. GA Infra Core Identity & 7-Year Audited Financials
check('1. GA Infra identity, CIN, and 7-year financial statements (FY 2019-20 to FY 2025-26)', () => {
  assert.equal(GA_INFRA_MASTER.id, 'comp-ga-infra-01');
  assert.equal(GA_INFRA_MASTER.name, 'GA INFRA PRIVATE LIMITED');
  assert.equal(GA_INFRA_MASTER.cin, 'U45400RJ2012PTC045417');
  assert.equal(GA_INFRA_MASTER.pan, '');
  assert.equal(GA_INFRA_MASTER.gst, '');

  assert.equal(GA_INFRA_FINANCIAL_STATEMENTS.length, 7);
  assert.equal(GA_INFRA_CA_CERTIFICATE_META.udin, '26146268WBJCDN9257');
  assert.equal(GA_INFRA_CA_CERTIFICATE_META.sourceFile, 'CA Certiifcate_2025-26.pdf');

  const fy1920 = GA_INFRA_FINANCIAL_STATEMENTS[0];
  assert.equal(fy1920.financialYear, 'FY 2019-20');
  assert.equal(fy1920.annualTurnoverLakhs, 20364.52);
  assert.equal(fy1920.constructionTurnoverLakhs, 20227.44);
  assert.equal(fy1920.netWorthLakhs, 6416.94);
  assert.equal(fy1920.workingCapitalLakhs, 4357.23);

  const fy2324 = GA_INFRA_FINANCIAL_STATEMENTS.find((f) => f.financialYear === 'FY 2023-24');
  assert.ok(fy2324);
  assert.equal(fy2324.annualTurnoverLakhs, 179924.74);
  assert.equal(fy2324.annualTurnoverCr, 1799.25);

  const fy2526 = GA_INFRA_FINANCIAL_STATEMENTS[6];
  assert.equal(fy2526.financialYear, 'FY 2025-26');
  assert.equal(fy2526.annualTurnoverLakhs, 109074.85);
  assert.equal(fy2526.constructionTurnoverLakhs, 105238.27);
  assert.equal(fy2526.netWorthLakhs, 53734.42);
  assert.equal(fy2526.workingCapitalLakhs, 30985.0);

  assert.equal(GA_INFRA_MASTER.peak_turnover_cr, 1799.25);
  assert.equal(GA_INFRA_MASTER.peak_turnover_year, 'FY 2023-24');
  assert.equal(GA_INFRA_MASTER.latest_net_worth_cr, 537.34);
  assert.equal(GA_INFRA_MASTER.latest_net_worth_year, 'FY 2025-26');
  assert.equal(GA_INFRA_MASTER.three_year_average_turnover, 1512.78);
});

// 2. HDFC Solvency Certificate
check('2. HDFC Bank solvency certificate (Rs 475.11 Cr, 03/06/2025)', () => {
  assert.equal(GA_INFRA_MASTER.solvency_amount_cr, 475.11);
  assert.equal(GA_INFRA_MASTER.solvency_certificate.amount_cr, 475.11);
  assert.equal(GA_INFRA_MASTER.solvency_certificate.issue_date, '03/06/2025');
  assert.match(GA_INFRA_MASTER.solvency_certificate.bank_name, /HDFC BANK LTD/i);
  assert.equal(GA_INFRA_MASTER.solvency_certificate.verified, true);
});

// 3. All 6 Projects & Preserved Inconsistencies
check('3. All 6 projects carry exact provenance and preserve internal inconsistencies', () => {
  assert.equal(GA_INFRA_PROJECT_REGISTER.length, 6);
  for (const p of GA_INFRA_PROJECT_REGISTER) {
    assert.ok(p.project_id.startsWith('GA-PRJ-'), `Project ID must use GA-PRJ prefix: ${p.project_id}`);
    assert.ok(p.source_file && p.source_file.endsWith('.pdf'), `Missing PDF source_file on ${p.project_id}`);
    assert.ok(p.sourcePage && p.sourcePage.length > 0, `Missing sourcePage on ${p.project_id}`);
  }

  // Ramganj-Mandi: Work in Progress vs completed solely preserved without silent reconciliation
  const ramganj = GA_INFRA_PROJECT_REGISTER.find((p) => p.project_id === 'GA-PRJ-03');
  assert.ok(ramganj);
  assert.equal(ramganj.completionStatus, 'WORK_IN_PROGRESS_DISCREPANCY');
  assert.equal(ramganj.documentedGaInfraSharePct, null);
  assert.equal(ramganj.documentedPartnerSharePct, null);
  assert.match(ramganj.reviewNotes || '', /Work in Progress/i);

  // Mahauri: 60:40 original share AND sole execution approval preserved
  const mahauri = GA_INFRA_PROJECT_REGISTER.find((p) => p.project_id === 'GA-PRJ-04');
  assert.ok(mahauri);
  assert.equal(mahauri.documentedGaInfraSharePct, 60);
  assert.equal(mahauri.documentedPartnerSharePct, 40);
  assert.equal(mahauri.soleExecutionClaimed, true);
  assert.match(mahauri.executionAttribution, /60:40/);
  assert.match(mahauri.executionAttribution, /sole execution/i);

  // Muzaffarnagar STP: 51:49 via distinct SPV + 15-year O&M
  const muzaffar = GA_INFRA_PROJECT_REGISTER.find((p) => p.project_id === 'GA-PRJ-05');
  assert.ok(muzaffar);
  assert.equal(muzaffar.documentedGaInfraSharePct, 51);
  assert.equal(muzaffar.documentedPartnerSharePct, 49);
  assert.equal(muzaffar.omDurationYears, 15);
  assert.equal(muzaffar.projectConcessionaireId, 'comp-muzaffarnagar-stp-spv-01');

  // Deeg-Nagar: Contractor substitution, NO JV invented
  const deeg = GA_INFRA_PROJECT_REGISTER.find((p) => p.project_id === 'GA-PRJ-06');
  assert.ok(deeg);
  assert.equal(deeg.hasJvRelationship, false);
  assert.equal(deeg.jvEntityName, null);
  assert.equal(deeg.jvPartnerCompanyId, null);
  assert.equal(deeg.completedValueCr, 260.99);
});

// 4. Historical JV Relationship Register (5 relationships, Deeg-Nagar excluded)
check('4. Historical JV relationship register covers exact 5 JV/SPV projects and excludes Deeg-Nagar', () => {
  assert.equal(GA_INFRA_HISTORICAL_JV_RELATIONSHIPS.length, 5);
  assert.ok(!GA_INFRA_HISTORICAL_JV_RELATIONSHIPS.some((r) => r.projectId === 'GA-PRJ-06'));

  const byId = new Map(GA_INFRA_HISTORICAL_JV_RELATIONSHIPS.map((r) => [r.projectId, r]));
  assert.equal(byId.get('GA-PRJ-01')?.primarySharePct, 90);
  assert.equal(byId.get('GA-PRJ-01')?.partnerSharePct, 10);
  assert.equal(byId.get('GA-PRJ-02')?.primarySharePct, 90);
  assert.equal(byId.get('GA-PRJ-02')?.partnerSharePct, 10);
  assert.equal(byId.get('GA-PRJ-03')?.shareholdingEstablished, false);
  assert.equal(byId.get('GA-PRJ-03')?.verificationStatus, 'AMBIGUOUS');
  assert.equal(byId.get('GA-PRJ-04')?.primarySharePct, 60);
  assert.equal(byId.get('GA-PRJ-04')?.partnerSharePct, 40);
  assert.equal(byId.get('GA-PRJ-05')?.primarySharePct, 51);
  assert.equal(byId.get('GA-PRJ-05')?.partnerSharePct, 49);
  assert.equal(byId.get('GA-PRJ-05')?.projectConcessionaireId, 'comp-muzaffarnagar-stp-spv-01');
});

// 5. Partner Profiles & Separate SPV — Zero Fabricated Credentials
check('5. All 5 JV partner profiles + Muzaffarnagar SPV have zero fabricated financials or projects', () => {
  assert.equal(GA_INFRA_JV_PARTNER_REGISTRY.length, 5);
  assert.equal(GA_INFRA_PROJECT_CONCESSIONAIRE_REGISTRY.length, 1);

  const allPartnerEntities = [
    ...GA_INFRA_JV_PARTNER_REGISTRY,
    ...GA_INFRA_PROJECT_CONCESSIONAIRE_REGISTRY,
  ];

  for (const entity of allPartnerEntities) {
    assert.equal(entity.turnoverStatus, 'MISSING');
    assert.equal(entity.netWorthStatus, 'MISSING');
    assert.equal(entity.solvencyStatus, 'MISSING');
    assert.equal(entity.projectRegisterStatus, 'MISSING');

    const bundle = buildJvPartnerVerifiedKnowledgeBundle(entity.id, { evaluationDate: '2026-12-18' });
    assert.ok(bundle, `Bundle must build for ${entity.id}`);
    assert.equal(bundle.companyId, entity.id);
    assert.equal(bundle.financials.annualTurnovers.length, 0);
    assert.equal(bundle.financials.threeYearAverageTurnover.amountCr, null);
    assert.equal(bundle.financials.threeYearAverageTurnover.isVerified, false);
    assert.equal(bundle.financials.threeYearAverageTurnover.verificationStatus, 'MISSING');
    assert.equal(bundle.financials.latestVerifiedNetWorth, null);
    assert.equal(bundle.solvency.isVerified, false);
    assert.equal(bundle.solvency.verificationStatus, 'MISSING');
    assert.equal(bundle.similarWorks.length, 0, `${entity.id} must NOT inherit GA Infra or JV total projects`);
    assert.equal(bundle.auditSummary.verifiedCount, 0);
  }
});

// 6. Strict Bidirectional Isolation with Desire Energy
check('6. Strict isolation: Desire Energy untouched; zero cross-leakage between Desire and GA Infra', () => {
  // Desire Energy Master integrity check
  assert.equal(DESIRE_ENERGY_MASTER.id, 'comp-desire-01');
  assert.equal(DESIRE_ENERGY_MASTER.name, 'DESIRE ENERGY SOLUTIONS PRIVATE LIMITED');
  assert.equal(DESIRE_ENERGY_MASTER.cin, 'U40106RJ2011PTC034878');
  assert.equal(DESIRE_ENERGY_MASTER.solvency_amount_cr, 72.18);
  assert.ok(DESIRE_ENERGY_MASTER.project_register.every((p) => p.project_id.startsWith('DES-PRJ-')));

  const desireBundle = defaultCompanyKnowledgeAdapter.retrieveVerifiedKnowledge(DESIRE_ENERGY_COMPANY_ID, {
    evaluationDate: '2026-12-18',
  });
  const gaBundle = buildGaInfraVerifiedKnowledgeBundle({ evaluationDate: '2026-12-18' });

  assert.ok(desireBundle);
  assert.notEqual(desireBundle.companyId, gaBundle.companyId);
  assert.notEqual(desireBundle.identifiers.cin, gaBundle.identifiers.cin);
  assert.notEqual(desireBundle.solvency.amountCr, gaBundle.solvency.amountCr);

  // Zero Desire project IDs in GA Infra
  assert.ok(!gaBundle.similarWorks.some((w) => w.projectId.startsWith('DES-PRJ-')));
  // Zero GA Infra project IDs in Desire
  assert.ok(!desireBundle.similarWorks.some((w) => w.projectId.startsWith('GA-PRJ-')));

  // GA Infra missing fields remain strictly empty/MISSING (never borrowed from Desire)
  assert.equal(gaBundle.identifiers.pan, '');
  assert.equal(gaBundle.identifiers.gst, '');
  assert.equal(gaBundle.registrations.length, 0);
  assert.equal(gaBundle.isoAndLicences.length, 0);
  assert.equal(gaBundle.personnel.length, 0);
  assert.equal(gaBundle.blacklisting.verificationStatus, 'MISSING');

  // Ramganj-Mandi is marked AMBIGUOUS (isVerified: false) in GA Infra bundle so it cannot silently auto-pass
  const ramganjWork = gaBundle.similarWorks.find((w) => w.projectId === 'GA-PRJ-03');
  assert.ok(ramganjWork);
  assert.equal(ramganjWork.verificationStatus, 'AMBIGUOUS');
  assert.equal(ramganjWork.isVerified, false);
});

// 7. Primary-Bidder-Aware Partner Selection
check('7. Primary-bidder-aware partner selection enforces self-JV block and partner isolation', () => {
  const samplePlatformCompanies = [
    { id: 'comp-desire-01', name: 'DESIRE ENERGY SOLUTIONS PRIVATE LIMITED', type: 'Desire Energy' },
    { id: 'comp-ga-infra-01', name: 'GA INFRA PRIVATE LIMITED', type: 'Primary Bidder' },
    { id: 'comp-vhp-04', name: 'VINOD H PATEL', type: 'JV Partner' },
    { id: 'comp-divija-02', name: 'DIVIJA CONSTRUCTION', type: 'JV Partner' },
    { id: 'comp-aapl-05', name: 'ADROIT ASSOCIATES PRIVATE LIMITED', type: 'JV Partner' },
    { id: 'comp-lt-03', name: 'LARSEN & TOUBRO WATER & EFFLUENT IC', type: 'Competitor' },
    ...GA_INFRA_JV_PARTNER_REGISTRY.map((p) => ({ id: p.id, name: p.name, type: 'JV Partner' })),
    ...GA_INFRA_PROJECT_CONCESSIONAIRE_REGISTRY.map((s) => ({
      id: s.id,
      name: s.name,
      type: 'Project Concessionaire / SPV',
    })),
  ];

  // When GA Infra is selected
  const gaPartners = getPrimaryBidderPartnerOptions(GA_INFRA_COMPANY_ID, samplePlatformCompanies);
  assert.equal(gaPartners.length, 5);
  const gaPartnerIds = gaPartners.map((p) => p.partnerId);
  assert.deepEqual(gaPartnerIds.sort(), [
    'comp-baba-construction-01',
    'comp-brccpl-01',
    'comp-dara-01',
    'comp-lahoty-buildcon-01',
    'comp-ssg-jaipur-01',
  ]);
  assert.ok(!gaPartnerIds.includes(GA_INFRA_COMPANY_ID), 'GA Infra must NEVER select itself as JV partner');
  assert.ok(!gaPartnerIds.includes('comp-muzaffarnagar-stp-spv-01'), 'SPV must not be conflated as a partner');
  assert.ok(!gaPartnerIds.includes('comp-vhp-04'), 'Unrelated Desire partner must not appear for GA Infra');
  assert.ok(!gaPartnerIds.includes('comp-desire-01'), 'Desire Energy must not appear as GA Infra historical partner');

  // Every GA Infra partner option carries associated project name and documented share (or null if unestablished)
  const babaOpt = gaPartners.find((p) => p.partnerId === 'comp-baba-construction-01');
  assert.equal(babaOpt?.documentedPartnerSharePct, 10);
  assert.match(babaOpt?.associatedProjectName || '', /Varanasi/i);

  const daraOpt = gaPartners.find((p) => p.partnerId === 'comp-dara-01');
  assert.equal(daraOpt?.documentedPartnerSharePct, null);
  assert.equal(daraOpt?.shareholdingEstablished, false);

  // When Desire Energy is selected — preserves Desire's existing partner list
  const desirePartners = getPrimaryBidderPartnerOptions(DESIRE_ENERGY_COMPANY_ID, samplePlatformCompanies);
  const desirePartnerIds = desirePartners.map((p) => p.partnerId).sort();
  assert.deepEqual(desirePartnerIds, ['comp-aapl-05', 'comp-divija-02', 'comp-vhp-04']);
  assert.ok(!desirePartnerIds.includes(DESIRE_ENERGY_COMPANY_ID), 'Desire must not select itself');
  assert.ok(!desirePartnerIds.includes(GA_INFRA_COMPANY_ID), 'GA Infra excluded from default Desire partner list');
  assert.ok(!desirePartnerIds.includes('comp-baba-construction-01'), 'GA Infra partner excluded from Desire list');
});

// 8. Proposed `public.companies` Rows Map Cleanly Through Read-Only Adapter
check('8. Proposed public.companies rows map cleanly through mapPublicCompanyRowToKnowledgeBundle', () => {
  assert.equal(GA_INFRA_PROPOSED_PUBLIC_COMPANIES_ROWS.length, 7); // 1 GA Infra + 5 JV Partners + 1 SPV

  const gaRow = GA_INFRA_PROPOSED_PUBLIC_COMPANIES_ROWS.find((r) => r.id === GA_INFRA_COMPANY_ID);
  assert.ok(gaRow);
  const mappedGa = mapPublicCompanyRowToKnowledgeBundle(gaRow, { evaluationDate: '2026-12-18' });
  assert.equal(mappedGa.companyId, GA_INFRA_COMPANY_ID);
  assert.equal(mappedGa.financials.annualTurnovers.length, 7);
  assert.equal(mappedGa.solvency.amountCr, 475.11);
  assert.equal(mappedGa.solvency.isVerified, true);
  assert.equal(mappedGa.similarWorks.length, 6);

  // Partner rows must NEVER be auto-verified even though `source_file` is populated
  const babaRow = GA_INFRA_PROPOSED_PUBLIC_COMPANIES_ROWS.find((r) => r.id === 'comp-baba-construction-01');
  assert.ok(babaRow);
  const mappedBaba = mapPublicCompanyRowToKnowledgeBundle(babaRow, { evaluationDate: '2026-12-18' });
  assert.equal(mappedBaba.financials.threeYearAverageTurnover.verificationStatus, 'MISSING');
  assert.equal(mappedBaba.financials.threeYearAverageTurnover.isVerified, false);
  assert.equal(mappedBaba.solvency.verificationStatus, 'MISSING');
  assert.equal(mappedBaba.similarWorks.length, 0);
  assert.equal(mappedBaba.auditSummary.verifiedCount, 0);

  // Missing information register & minimal additive DDL check
  assert.ok(GA_INFRA_MISSING_INFORMATION_REGISTER.length >= 14);
  assert.match(PROPOSED_MINIMAL_ADDITIVE_DDL, /CREATE TABLE IF NOT EXISTS public\.company_jv_relationships/);
  assert.match(PROPOSED_MINIMAL_ADDITIVE_DDL, /chk_no_self_jv/);
});

console.log(`\nALL ${passed}/${passed} PHASE GA-INFRA-02 ASSERTIONS PASSED.`);
