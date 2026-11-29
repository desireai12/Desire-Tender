/**
 * Phase D1 — End-to-End Integration & Offline Validation Suite (10 Scenarios)
 *
 * Strictly offline, zero live Gemini calls, zero Production Supabase connections.
 * Covers Scenarios 1–10 and Section 6/8 reporting invariants.
 */

import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { PDFDocument } from 'pdf-lib';

import {
  DESIRE_ENERGY_MASTER,
  OfflineCompanyKnowledgeAdapter,
  InMemoryCheckpointStore,
  runVisionEligibilityPipeline,
  formatPipelineResponseForLegacyContract,
  deterministicEvaluator,
} from '../apps/web/src/lib/new-eligibility';

let passed = 0;

async function runScenario(name: string, fn: () => void | Promise<void>) {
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

async function main() {
  const adapter = new OfflineCompanyKnowledgeAdapter();

  // Scenario 1 – Financial eligibility
  await runScenario('Scenario 1 – Financial eligibility (turnover, INR/Lakhs->Cr, escalation, missing net worth -> CANNOT_CHECK)', async () => {
    const pdfBuffer = await createMinimalPdfBuffer(2);
    const p1Text =
      'Clause 3.1: Minimum average annual turnover of Rs. 25,000 Lakhs in last 3 years. ' +
      'Clause 3.2: Escalated annual turnover >= Rs. 270 Crores in any 3 out of 5 FYs. ' +
      'Clause 3.3: Bidder shall have positive Net Worth in FY 2024-25 of at least Rs. 20 Cr.';
    const p2Text = 'Clause 4.1: Valid WRD registration Class A required.';

    const res = await runVisionEligibilityPipeline(pdfBuffer, {
      tenderTitle: 'Synthetic Financial Escalation Tender',
      filename: 'fin_test.pdf',
      disableHistoricalHints: true,
      checkpointStore: new InMemoryCheckpointStore(),
      escalationMultipliers: {
        'FY 2021-22': 1.4,
        'FY 2022-23': 1.35, // 201.53 * 1.35 = 272.07 >= 270
        'FY 2023-24': 1.2,  // 350.66 * 1.2 = 420.79 >= 270
        'FY 2024-25': 1.1,  // 263.63 * 1.1 = 289.99 >= 270
        'FY 2025-26': 1.0,
      },
      pageTexts: [
        { pageNumber: 1, text: p1Text, isScannedOrImageOnly: false },
        { pageNumber: 2, text: p2Text, isScannedOrImageOnly: false },
      ],
      customBatchExecutor: async () => ({
        rawJson: {
          pages_processed: [
            { page_number: 1, page_disposition: 'RELEVANT', has_qualification_criteria: true, has_tables: false },
            { page_number: 2, page_disposition: 'RELEVANT', has_qualification_criteria: true, has_tables: false },
          ],
          structural_anchors: [],
          structured_tables: [],
          extracted_clauses: [
            {
              criterion_type: 'FINANCIAL',
              clause_number: '3.1',
              source_page: 1,
              verbatim_quote: 'Minimum average annual turnover of Rs. 25,000 Lakhs in last 3 years.',
              summary: 'Average annual turnover >= Rs. 250 Cr',
              materiality: 'MANDATORY',
              parameter_key: 'avg_turnover',
              extracted_numeric_value: 25000,
              extracted_unit: 'Lakhs',
              confidence: 0.99,
            },
            {
              criterion_type: 'FINANCIAL',
              clause_number: '3.2',
              source_page: 1,
              verbatim_quote: 'Escalated annual turnover >= Rs. 270 Crores in any 3 out of 5 FYs.',
              summary: 'Annual turnover >= Rs. 270 Cr in 3 out of 5 years',
              materiality: 'MANDATORY',
              parameter_key: 'annual_turnover_3of5',
              extracted_numeric_value: 270,
              extracted_unit: 'Crores',
              confidence: 0.99,
            },
            {
              criterion_type: 'FINANCIAL',
              clause_number: '3.3',
              source_page: 1,
              verbatim_quote: 'Bidder shall have positive Net Worth in FY 2024-25 of at least Rs. 20 Cr.',
              summary: 'Positive Net Worth in FY 2024-25 >= Rs. 20 Cr',
              materiality: 'MANDATORY',
              parameter_key: 'net_worth_fy24_25',
              extracted_numeric_value: 20,
              extracted_unit: 'Cr',
              confidence: 0.98,
            },
            {
              criterion_type: 'TECHNICAL',
              clause_number: '4.1',
              source_page: 2,
              verbatim_quote: 'Valid WRD registration Class A required.',
              summary: 'WRD Class A registration',
              materiality: 'MANDATORY',
              parameter_key: 'registration_wrd',
              confidence: 0.98,
            },
          ],
        },
      }),
    });

    const finItems = res.evaluationReport.sections.Financial;
    assert.equal(finItems.length, 3);
    assert.equal(finItems[0].status, 'PASS'); // 25,000 Lakhs = 250 Cr <= 271.94 Cr
    assert.equal(finItems[1].status, 'PASS'); // Escalation brings FY 22-23, 23-24, 24-25 >= 270 Cr
    assert.equal(finItems[2].status, 'CANNOT_CHECK'); // FY 2024-25 net worth is null in companyMaster
    assert.equal(finItems[2].displayStatus, 'CANNOT CHECK');
    assert(finItems[0].companyEvidenceRefs[0].sourceDocument.includes('Form-7'));
    assert.equal(res.evaluationReport.overallVerdict, 'CANNOT_DETERMINE');
  });

  // Scenario 2 – Technical eligibility (subcontractor & issuing authority exclusion by default)
  await runScenario('Scenario 2 – Technical eligibility excludes subcontracted & private issuer experience by default', async () => {
    const pdfBuffer = await createMinimalPdfBuffer(2);
    const p1Text = 'Clause 2.1: Average annual turnover >= Rs. 100 Crores.';
    const p2Text =
      'Clause 4.2: Executed one similar water project >= Rs. 55 Cr certified not below the rank of Executive Engineer.';

    // Restrict verified projects to small ones (< 55 Cr) + add a large subcontracted & private-certified project
    const customProfile = {
      ...DESIRE_ENERGY_MASTER,
      project_register: DESIRE_ENERGY_MASTER.project_register.filter((p) => p.desire_value_cr < 50),
    };
    const customAdapter = {
      adapterName: 'TestSubcontractAdapter',
      getProfile: () => customProfile,
      retrieveVerifiedKnowledge: (id?: string, opts?: any) =>
        adapter.retrieveVerifiedKnowledge(id, {
          ...opts,
          profileOverride: customProfile,
          supplements: {
            extraProjects: [
              {
                project_id: 'SUB-ONLY-01',
                project_name: 'Subcontracted Water Pipeline',
                client: 'ABC Private Infra',
                category: 'Water Supply',
                scope_tags: ['water'],
                contract_value_cr: 80,
                desire_share_pct: 100,
                desire_value_cr: 80,
                execution_value_cr: 80,
                start_date: '2022-01-01',
                actual_completion_date: '2024-01-01',
                completion_year: 2024,
                certificate_ref: 'Subcontract Cert',
                is_verified: true,
                isSubcontracted: true,
                scope_summary: 'Subcontracted water supply pipeline works',
              },
              {
                project_id: 'PVT-ONLY-01',
                project_name: 'Private Township Water Works',
                client: 'Private Real Estate Developer',
                category: 'Water Supply',
                scope_tags: ['water'],
                contract_value_cr: 70,
                desire_share_pct: 100,
                desire_value_cr: 70,
                execution_value_cr: 70,
                start_date: '2022-01-01',
                actual_completion_date: '2024-01-01',
                completion_year: 2024,
                certificate_ref: 'Private Architect Cert',
                issuingAuthorityRank: 'Private Entity',
                is_verified: true,
                scope_summary: 'Water distribution work for private client',
              },
            ],
          },
        }),
    };

    const res = await runVisionEligibilityPipeline(pdfBuffer, {
      tenderTitle: 'Subcontract & Authority Exclusion Tender',
      disableHistoricalHints: true,
      knowledgeAdapter: customAdapter,
      checkpointStore: new InMemoryCheckpointStore(),
      pageTexts: [
        { pageNumber: 1, text: p1Text, isScannedOrImageOnly: false },
        { pageNumber: 2, text: p2Text, isScannedOrImageOnly: false },
      ],
      customBatchExecutor: async () => ({
        rawJson: {
          pages_processed: [
            { page_number: 1, page_disposition: 'RELEVANT', has_qualification_criteria: true, has_tables: false },
            { page_number: 2, page_disposition: 'RELEVANT', has_qualification_criteria: true, has_tables: false },
          ],
          structural_anchors: [],
          structured_tables: [],
          extracted_clauses: [
            {
              criterion_type: 'FINANCIAL',
              clause_number: '2.1',
              source_page: 1,
              verbatim_quote: 'Average annual turnover >= Rs. 100 Crores.',
              summary: 'Avg turnover >= Rs. 100 Cr',
              materiality: 'MANDATORY',
              extracted_numeric_value: 100,
              extracted_unit: 'Cr',
              confidence: 0.99,
            },
            {
              criterion_type: 'TECHNICAL',
              clause_number: '4.2',
              source_page: 2,
              verbatim_quote: 'Executed one similar water project >= Rs. 55 Cr certified not below the rank of Executive Engineer.',
              summary: 'Similar water work >= Rs. 55 Cr (Executive Engineer)',
              materiality: 'MANDATORY',
              extracted_numeric_value: 55,
              extracted_unit: 'Cr',
              confidence: 0.99,
            },
          ],
        },
      }),
    });

    const tech = res.evaluationReport.sections.Technical[0];
    assert.equal(tech.status, 'FAIL');
    assert.equal(res.evaluationReport.overallVerdict, 'DISQUALIFIED');
  });

  // Scenario 3 – Certificates and registrations
  await runScenario('Scenario 3 – Certificates: verified->PASS, expired->FAIL, unverified->CANNOT_CHECK, missing->CANNOT_CHECK', async () => {
    const pdfBuffer = await createMinimalPdfBuffer(2);
    const p1Text = 'Minimum average annual turnover >= Rs. 50 Cr.';
    const p2Text =
      'C1: Valid WRD Gujarat registration. C2: Valid ISO 14001 certificate. C3: Valid PWD Maharashtra registration. C4: Valid Nuclear Handling Licence.';

    const expiredIsoMaster = {
      ...DESIRE_ENERGY_MASTER,
      licences: [
        {
          title: 'ISO 14001 Environmental Management',
          issuing_body: 'BSI',
          class: 'ISO 14001',
          validity: 'Valid upto March 2024',
          status: 'Active' as const,
        },
      ],
    };

    const certAdapter = {
      adapterName: 'CertMatrixAdapter',
      getProfile: () => expiredIsoMaster,
      retrieveVerifiedKnowledge: (id?: string, opts?: any) =>
        adapter.retrieveVerifiedKnowledge(id, {
          ...opts,
          evaluationDate: '2026-11-26',
          profileOverride: expiredIsoMaster,
          supplements: {
            extraRegistrations: [
              {
                authority: 'PWD Maharashtra',
                class: 'Class-A',
                category: 'Civil',
                validity: 'Active',
                status: 'Active',
                sourceDocument: 'PWD_MH_Scan.pdf',
                sourcePageOrRef: 'Reg #MH-99',
                verificationStatus: 'UNVERIFIED',
              },
            ],
          },
        }),
    };

    const res = await runVisionEligibilityPipeline(pdfBuffer, {
      tenderTitle: 'Certificate States Tender',
      disableHistoricalHints: true,
      knowledgeAdapter: certAdapter,
      checkpointStore: new InMemoryCheckpointStore(),
      pageTexts: [
        { pageNumber: 1, text: p1Text, isScannedOrImageOnly: false },
        { pageNumber: 2, text: p2Text, isScannedOrImageOnly: false },
      ],
      customBatchExecutor: async () => ({
        rawJson: {
          pages_processed: [
            { page_number: 1, page_disposition: 'RELEVANT', has_qualification_criteria: true, has_tables: false },
            { page_number: 2, page_disposition: 'RELEVANT', has_qualification_criteria: true, has_tables: false },
          ],
          structural_anchors: [],
          structured_tables: [],
          extracted_clauses: [
            {
              criterion_type: 'FINANCIAL',
              source_page: 1,
              verbatim_quote: 'Minimum average annual turnover >= Rs. 50 Cr.',
              summary: 'Avg turnover >= Rs. 50 Cr',
              materiality: 'MANDATORY',
              extracted_numeric_value: 50,
              extracted_unit: 'Cr',
              confidence: 0.99,
            },
            {
              criterion_type: 'TECHNICAL',
              source_page: 2,
              verbatim_quote: 'Valid WRD Gujarat registration.',
              summary: 'WRD Gujarat Registration',
              materiality: 'MANDATORY',
              parameter_key: 'reg_wrd',
              confidence: 0.99,
            },
            {
              criterion_type: 'TECHNICAL',
              source_page: 2,
              verbatim_quote: 'Valid ISO 14001 certificate.',
              summary: 'ISO 14001 Certificate',
              materiality: 'MANDATORY',
              parameter_key: 'iso_14001',
              confidence: 0.99,
            },
            {
              criterion_type: 'TECHNICAL',
              source_page: 2,
              verbatim_quote: 'Valid PWD Maharashtra registration.',
              summary: 'PWD Maharashtra Registration',
              materiality: 'MANDATORY',
              parameter_key: 'reg_pwd_mh',
              confidence: 0.99,
            },
            {
              criterion_type: 'TECHNICAL',
              source_page: 2,
              verbatim_quote: 'Valid Nuclear Handling Licence.',
              summary: 'Nuclear Licence (missing)',
              materiality: 'MANDATORY',
              parameter_key: 'licence_nuclear',
              confidence: 0.99,
            },
          ],
        },
      }),
    });

    const tech = res.evaluationReport.sections.Technical;
    assert.equal(tech[0].status, 'PASS');
    assert.equal(tech[0].companyEvidenceRefs[0].isExpired, false);
    assert.equal(tech[1].status, 'FAIL');
    assert.equal(tech[1].companyEvidenceRefs[0].isExpired, true);
    assert.equal(tech[2].status, 'CANNOT_CHECK');
    assert.equal(tech[3].status, 'CANNOT_CHECK');
  });

  // Scenario 4 – Multi-page tables & unrelated table non-stitching + table cell alignment
  await runScenario('Scenario 4 – Multi-page table reconstruction preserves spans/empty cells & does not stitch unrelated table', async () => {
    const pdfBuffer = await createMinimalPdfBuffer(3);
    const p1Text = 'Minimum turnover required Rs. 150 Cr as per Table T1.';
    const p2Text = 'Table T1 Turnover Matrix & Table T2 Machinery Schedule.';
    const p3Text = 'WRD Gujarat Class-AA registration mandatory.';

    const res = await runVisionEligibilityPipeline(pdfBuffer, {
      tenderTitle: 'Multi-Page Table Integrity Tender',
      disableHistoricalHints: true,
      checkpointStore: new InMemoryCheckpointStore(),
      pageTexts: [
        { pageNumber: 1, text: p1Text, isScannedOrImageOnly: false },
        { pageNumber: 2, text: p2Text, isScannedOrImageOnly: false },
        { pageNumber: 3, text: p3Text, isScannedOrImageOnly: false },
      ],
      customBatchExecutor: async () => ({
        rawJson: {
          pages_processed: [
            { page_number: 1, page_disposition: 'RELEVANT', has_qualification_criteria: true, has_tables: true },
            { page_number: 2, page_disposition: 'RELEVANT', has_qualification_criteria: true, has_tables: true },
            { page_number: 3, page_disposition: 'RELEVANT', has_qualification_criteria: true, has_tables: false },
          ],
          structural_anchors: [],
          structured_tables: [
            {
              table_identifier: 'T_FIN_P1',
              start_page: 1,
              end_page: 1,
              category: 'FINANCIAL_ELIGIBILITY',
              title: 'Turnover Requirement Table',
              expected_column_count: 3,
              continues_to_next_page: true,
              header_levels: [
                [
                  { title: 'Financial Metric', col_span: 2 },
                  { title: 'Threshold', col_span: 1 },
                ],
                [
                  { title: 'Item' },
                  { title: 'Note' },
                  { title: 'Amount' },
                ],
              ],
              rows: [
                {
                  row_index: 0,
                  cells: [
                    { col_index: 0, value: 'Min Avg Turnover' },
                    { col_index: 1, value: '', is_empty_structural: true },
                    { col_index: 2, value: 'Rs. 150 Cr' },
                  ],
                },
              ],
            },
            {
              table_identifier: 'T_FIN_P2',
              start_page: 2,
              end_page: 2,
              category: 'FINANCIAL_ELIGIBILITY',
              title: 'Turnover Requirement Table (Cont.)',
              expected_column_count: 3,
              continues_from_previous_page: true,
              header_levels: [
                [
                  { title: 'Item' },
                  { title: 'Note' },
                  { title: 'Amount' },
                ],
              ],
              rows: [
                {
                  row_index: 0,
                  cells: [
                    { col_index: 0, value: 'Min Bank Solvency' },
                    { col_index: 1, value: 'Nationalised/Scheduled Bank' },
                    { col_index: 2, value: 'Rs. 40 Cr' },
                  ],
                },
              ],
            },
            {
              table_identifier: 'T_UNRELATED_P2',
              start_page: 2,
              end_page: 2,
              category: 'TECHNICAL_SPECS',
              title: 'Unrelated Pipe Schedule',
              expected_column_count: 2,
              continues_from_previous_page: false,
              headers: ['Pipe Dia', 'Length'],
              rows: [
                {
                  row_index: 0,
                  cells: [
                    { col_index: 0, value: '300 mm DI' },
                    { col_index: 1, value: '12 km' },
                  ],
                },
              ],
            },
          ],
          extracted_clauses: [
            {
              criterion_type: 'FINANCIAL',
              source_page: 1,
              verbatim_quote: 'Minimum turnover required Rs. 150 Cr as per Table T1.',
              summary: 'Average annual turnover >= Rs. 150 Cr',
              materiality: 'MANDATORY',
              extracted_numeric_value: 150,
              extracted_unit: 'Cr',
              table_identifier: 'T_FIN_P1',
              table_cell_address: 'R1C3',
              confidence: 0.99,
            },
            {
              criterion_type: 'TECHNICAL',
              source_page: 3,
              verbatim_quote: 'WRD Gujarat Class-AA registration mandatory.',
              summary: 'WRD Class-AA registration',
              materiality: 'MANDATORY',
              confidence: 0.99,
            },
          ],
        },
      }),
    });

    assert.equal(res.extractionResult.reconstructedTables.length, 2, 'T_FIN_P1+P2 stitched; T_UNRELATED_P2 NOT stitched');
    const stitched = res.extractionResult.reconstructedTables[0];
    assert.equal(stitched.rows.length, 2);
    assert.equal(stitched.rows[0].cells[1].isEmptyStructural, true);
    assert.equal(res.verificationResults[0].verification.tableAssociationVerified, true);
    assert.equal(res.verificationResults[0].verification.status, 'VERIFIED');
  });

  // Scenario 5 – Conflicting clauses & corrigenda
  await runScenario('Scenario 5 – Corrigendum supersedes base clause; unresolved conflict blocks verdict', async () => {
    const pdfBuffer = await createMinimalPdfBuffer(2);

    // 5a: Corrigendum resolves earlier requirement cleanly
    const resCorrigendum = await runVisionEligibilityPipeline(pdfBuffer, {
      tenderTitle: 'Corrigendum Override Tender',
      disableHistoricalHints: true,
      checkpointStore: new InMemoryCheckpointStore(),
      pageTexts: [
        { pageNumber: 1, text: 'Minimum avg turnover Rs. 400 Cr required.' },
        { pageNumber: 2, text: 'Corrigendum-1: Minimum avg turnover revised to Rs. 100 Cr. WRD Class-AA mandatory.' },
      ],
      customBatchExecutor: async () => ({
        rawJson: {
          pages_processed: [
            { page_number: 1, page_disposition: 'RELEVANT', has_qualification_criteria: true, has_tables: false },
            { page_number: 2, page_disposition: 'RELEVANT', has_qualification_criteria: true, has_tables: false },
          ],
          structural_anchors: [],
          structured_tables: [],
          extracted_clauses: [
            {
              criterion_type: 'FINANCIAL',
              clause_number: '2.1',
              source_page: 1,
              verbatim_quote: 'Minimum avg turnover Rs. 400 Cr required.',
              summary: 'Average turnover >= Rs. 400 Cr',
              materiality: 'MANDATORY',
              parameter_key: 'avg_turnover',
              extracted_numeric_value: 400,
              extracted_unit: 'Cr',
              confidence: 0.99,
            },
            {
              criterion_type: 'FINANCIAL',
              clause_number: 'Corrigendum-1 Clause 2.1',
              source_page: 2,
              verbatim_quote: 'Minimum avg turnover revised to Rs. 100 Cr.',
              summary: 'Corrigendum Average turnover >= Rs. 100 Cr',
              materiality: 'MANDATORY',
              parameter_key: 'avg_turnover',
              extracted_numeric_value: 100,
              extracted_unit: 'Cr',
              confidence: 0.99,
            },
            {
              criterion_type: 'TECHNICAL',
              clause_number: '3.1',
              source_page: 2,
              verbatim_quote: 'WRD Class-AA mandatory.',
              summary: 'WRD Class-AA registration',
              materiality: 'MANDATORY',
              confidence: 0.99,
            },
          ],
        },
      }),
    });

    assert.equal(resCorrigendum.conflictReport.corrigendumOverrides.length, 1);
    assert.equal(resCorrigendum.conflictReport.hasUnresolvedConflicts, false);
    assert.equal(resCorrigendum.evaluationReport.sections.Financial[0].sourcePage, 2);
    assert.equal(resCorrigendum.evaluationReport.overallVerdict, 'QUALIFIED_AND_READY');

    // 5b: Unresolved conflict between p.1 and p.2 blocks PASS
    const resUnresolved = await runVisionEligibilityPipeline(pdfBuffer, {
      tenderTitle: 'Unresolved Conflict Tender',
      disableHistoricalHints: true,
      checkpointStore: new InMemoryCheckpointStore(),
      pageTexts: [
        { pageNumber: 1, text: 'Minimum avg turnover Rs. 50 Cr required.' },
        { pageNumber: 2, text: 'Minimum avg turnover Rs. 120 Cr required. WRD Class-AA mandatory.' },
      ],
      customBatchExecutor: async () => ({
        rawJson: {
          pages_processed: [
            { page_number: 1, page_disposition: 'RELEVANT', has_qualification_criteria: true, has_tables: false },
            { page_number: 2, page_disposition: 'RELEVANT', has_qualification_criteria: true, has_tables: false },
          ],
          structural_anchors: [],
          structured_tables: [],
          extracted_clauses: [
            {
              criterion_type: 'FINANCIAL',
              clause_number: '2.1',
              source_page: 1,
              verbatim_quote: 'Minimum avg turnover Rs. 50 Cr required.',
              summary: 'Average turnover >= Rs. 50 Cr',
              materiality: 'MANDATORY',
              parameter_key: 'avg_turnover',
              extracted_numeric_value: 50,
              extracted_unit: 'Cr',
              confidence: 0.99,
            },
            {
              criterion_type: 'FINANCIAL',
              clause_number: '5.4',
              source_page: 2,
              verbatim_quote: 'Minimum avg turnover Rs. 120 Cr required.',
              summary: 'Average turnover >= Rs. 120 Cr',
              materiality: 'MANDATORY',
              parameter_key: 'avg_turnover',
              extracted_numeric_value: 120,
              extracted_unit: 'Cr',
              confidence: 0.99,
            },
            {
              criterion_type: 'TECHNICAL',
              clause_number: '3.1',
              source_page: 2,
              verbatim_quote: 'WRD Class-AA mandatory.',
              summary: 'WRD Class-AA registration',
              materiality: 'MANDATORY',
              confidence: 0.99,
            },
          ],
        },
      }),
    });

    assert.equal(resUnresolved.conflictReport.hasUnresolvedConflicts, true);
    assert.deepEqual(resUnresolved.conflictReport.unresolvedConflicts[0].pages, [1, 2]);
    assert.equal(resUnresolved.evaluationReport.conflictGatePassed, false);
    assert.equal(resUnresolved.evaluationReport.overallVerdict, 'CANNOT_DETERMINE');
  });

  // Scenario 6 – JV evaluation (4 states: Desire Alone, PERMITTED, PROHIBITED, NOT_SPECIFIED)
  await runScenario('Scenario 6 – JV evaluation enforces Desire-Alone default, PERMITTED rules, PROHIBITED, and NOT_SPECIFIED', async () => {
    const pdfBuffer = await createMinimalPdfBuffer(2);

    const runWithJvClause = async (jvQuote: string | null, partnerId?: string) =>
      runVisionEligibilityPipeline(pdfBuffer, {
        tenderTitle: 'JV Matrix Tender',
        jvPartnerId: partnerId,
        disableHistoricalHints: true,
        checkpointStore: new InMemoryCheckpointStore(),
        pageTexts: [
          { pageNumber: 1, text: 'Average turnover >= Rs. 350 Cr.' },
          { pageNumber: 2, text: `WRD Class-AA required. ${jvQuote || ''}` },
        ],
        customBatchExecutor: async () => ({
          rawJson: {
            pages_processed: [
              { page_number: 1, page_disposition: 'RELEVANT', has_qualification_criteria: true, has_tables: false },
              { page_number: 2, page_disposition: 'RELEVANT', has_qualification_criteria: true, has_tables: false },
            ],
            structural_anchors: [],
            structured_tables: [],
            extracted_clauses: [
              {
                criterion_type: 'FINANCIAL',
                source_page: 1,
                verbatim_quote: 'Average turnover >= Rs. 350 Cr.',
                summary: 'Average turnover >= Rs. 350 Cr',
                materiality: 'MANDATORY',
                extracted_numeric_value: 350,
                extracted_unit: 'Cr',
                confidence: 0.99,
              },
              {
                criterion_type: 'TECHNICAL',
                source_page: 2,
                verbatim_quote: 'WRD Class-AA required.',
                summary: 'WRD Class-AA registration',
                materiality: 'MANDATORY',
                confidence: 0.99,
              },
              ...(jvQuote
                ? [
                    {
                      criterion_type: 'OTHERS' as const,
                      source_page: 2,
                      verbatim_quote: jvQuote,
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

    // No partner -> Desire Alone (271.94 < 350 -> DISQUALIFIED; partnerKnowledge === null)
    const desireAlone = await runWithJvClause('Joint Venture is permitted with arithmetic sum of turnover.', undefined);
    assert.equal(desireAlone.partnerKnowledge, null);
    assert.equal(desireAlone.evaluationReport.evaluationMode, 'DESIRE_ALONE');
    assert.equal(desireAlone.evaluationReport.overallVerdict, 'DISQUALIFIED');

    // Explicit partner + PERMITTED arithmetic sum (271.94 + 191.39 = 463.33 >= 350 -> QUALIFIED_AND_READY)
    const jvPermitted = await runWithJvClause('Joint Venture is permitted with arithmetic sum of turnover.', 'comp-vhp-04');
    assert.equal(jvPermitted.evaluationReport.evaluationMode, 'JOINT_VENTURE');
    assert.equal(jvPermitted.evaluationReport.jvEvaluation.poolingPermitted, true);
    assert.equal(jvPermitted.evaluationReport.overallVerdict, 'QUALIFIED_AND_READY');

    // Explicit partner + PROHIBITED -> DISQUALIFIED
    const jvProhibited = await runWithJvClause('Joint Venture is not permitted. Single entity only.', 'comp-vhp-04');
    assert.equal(jvProhibited.evaluationReport.jvEvaluation.policyStatus, 'PROHIBITED');
    assert.equal(jvProhibited.evaluationReport.jvEvaluation.poolingPermitted, false);
    assert.equal(jvProhibited.evaluationReport.overallVerdict, 'DISQUALIFIED');

    // Explicit partner + NOT_SPECIFIED -> pooling blocked -> DISQUALIFIED
    const jvSilent = await runWithJvClause(null, 'comp-vhp-04');
    assert.equal(jvSilent.evaluationReport.jvEvaluation.policyStatus, 'NOT_SPECIFIED');
    assert.equal(jvSilent.evaluationReport.jvEvaluation.poolingPermitted, false);
    assert.equal(jvSilent.evaluationReport.overallVerdict, 'DISQUALIFIED');
  });

  // Scenario 7 – Historical references strictly non-evaluative
  await runScenario('Scenario 7 – Historical tender references inform context but never establish PASS', async () => {
    const pdfBuffer = await createMinimalPdfBuffer(2);
    const noProjectsProfile = { ...DESIRE_ENERGY_MASTER, project_register: [] };
    const noProjAdapter = {
      adapterName: 'EmptyProjectsAdapter',
      getProfile: () => noProjectsProfile,
      retrieveVerifiedKnowledge: (id?: string, opts?: any) =>
        adapter.retrieveVerifiedKnowledge(id, { ...opts, profileOverride: noProjectsProfile }),
    };

    const res = await runVisionEligibilityPipeline(pdfBuffer, {
      tenderTitle: 'Gujarat Water Supply O&M Scheme',
      state: 'Gujarat',
      keywords: ['Water', 'O&M', 'Gujarat'],
      knowledgeAdapter: noProjAdapter,
      checkpointStore: new InMemoryCheckpointStore(),
      pageTexts: [
        { pageNumber: 1, text: 'Minimum avg turnover >= Rs. 20 Cr.' },
        { pageNumber: 2, text: 'Similar water O&M project >= Rs. 5 Cr required.' },
      ],
      customBatchExecutor: async () => ({
        rawJson: {
          pages_processed: [
            { page_number: 1, page_disposition: 'RELEVANT', has_qualification_criteria: true, has_tables: false },
            { page_number: 2, page_disposition: 'RELEVANT', has_qualification_criteria: true, has_tables: false },
          ],
          structural_anchors: [],
          structured_tables: [],
          extracted_clauses: [
            {
              criterion_type: 'FINANCIAL',
              source_page: 1,
              verbatim_quote: 'Minimum avg turnover >= Rs. 20 Cr.',
              summary: 'Average turnover >= Rs. 20 Cr',
              materiality: 'MANDATORY',
              extracted_numeric_value: 20,
              extracted_unit: 'Cr',
              confidence: 0.99,
            },
            {
              criterion_type: 'TECHNICAL',
              source_page: 2,
              verbatim_quote: 'Similar water O&M project >= Rs. 5 Cr required.',
              summary: 'Similar water work >= Rs. 5 Cr',
              materiality: 'MANDATORY',
              extracted_numeric_value: 5,
              extracted_unit: 'Cr',
              confidence: 0.99,
            },
          ],
        },
      }),
    });

    assert(res.referenceHints.length > 0, 'Historical tender datasets should yield hints');
    for (const h of res.referenceHints) {
      assert.equal(h.isProofOfEligibility, false);
      assert.equal(h.nonEvaluativeOnly, true);
    }
    assert.equal(res.evaluationReport.sections.Technical[0].status, 'FAIL');
    assert.equal(res.evaluationReport.overallVerdict, 'DISQUALIFIED');
  });

  // Scenario 8 – Incomplete extraction blocks unsupported eligibility verdict
  await runScenario('Scenario 8 – Missing pages, pending batch, UNRELIABLE table, and scanned page block definitive PASS', async () => {
    const pdfBuffer = await createMinimalPdfBuffer(3);

    const res = await runVisionEligibilityPipeline(pdfBuffer, {
      tenderTitle: 'Incomplete & Scanned Pipeline Gate Tender',
      disableHistoricalHints: true,
      checkpointStore: new InMemoryCheckpointStore(),
      maxBatchesPerInvocation: 1,
      overrideBatchPlan: [
        { batchIndex: 0, pageNumbers: [1, 2], startPage: 1, endPage: 2, overlapPages: [], priority: 'CRITICAL', batchReason: 'B0' },
        { batchIndex: 1, pageNumbers: [3], startPage: 3, endPage: 3, overlapPages: [], priority: 'STANDARD', batchReason: 'B1' },
      ],
      pageTexts: [
        { pageNumber: 1, text: '', isScannedOrImageOnly: true },
        { pageNumber: 2, text: 'WRD Class-AA registration.', isScannedOrImageOnly: false },
        { pageNumber: 3, text: '', isScannedOrImageOnly: true },
      ],
      customBatchExecutor: async () => ({
        rawJson: {
          pages_processed: [
            { page_number: 1, page_disposition: 'RELEVANT', has_qualification_criteria: true, has_tables: true },
            { page_number: 2, page_disposition: 'UNREADABLE', has_qualification_criteria: true, has_tables: false },
          ],
          structural_anchors: [],
          structured_tables: [
            {
              table_identifier: 'BAD_TBL',
              start_page: 1,
              end_page: 1,
              category: 'FINANCIAL_ELIGIBILITY',
              expected_column_count: 4,
              headers: ['A', 'B', 'C', 'D'],
              rows: [
                {
                  row_index: 0,
                  cells: [{ col_index: 0, value: 'Shifted', uncertainty_flag: 'UNREADABLE_TEXT' }],
                },
              ],
            },
          ],
          extracted_clauses: [
            {
              criterion_type: 'FINANCIAL',
              source_page: 1,
              verbatim_quote: 'Minimum avg turnover >= Rs. 20 Cr.',
              summary: 'Average turnover >= Rs. 20 Cr',
              materiality: 'MANDATORY',
              extracted_numeric_value: 20,
              extracted_unit: 'Cr',
              confidence: 0.99,
            },
            {
              criterion_type: 'TECHNICAL',
              source_page: 2,
              verbatim_quote: 'WRD Class-AA registration.',
              summary: 'WRD Class-AA registration',
              materiality: 'MANDATORY',
              confidence: 0.99,
            },
          ],
        },
      }),
    });

    assert.equal(res.completenessReport.canProduceDefinitiveVerdict, false);
    assert(res.stageTelemetry.failedOrPendingBatches.includes(1));
    assert(res.stageTelemetry.missingPages.includes(3));
    assert.equal(res.verificationResults[0].verification.status, 'VISION_ONLY_NEEDS_REVIEW');
    assert.equal(res.evaluationReport.completenessGatePassed, false);
    assert.equal(res.evaluationReport.overallVerdict, 'CANNOT_DETERMINE');
    assert(res.evaluationReport.auditWarnings.length >= 2);
  });

  // Scenario 9 – Complete end-to-end synthetic Rajasthan tender + Section 6 fields + API contract + no percentages
  await runScenario('Scenario 9 – Full 12-stage synthetic Rajasthan tender validates Section 6 fields & legacy API contract', async () => {
    const pdfBuffer = await createMinimalPdfBuffer(3);
    const p1 = 'NIT No: PHED/RAJ/2026/01. Minimum average annual turnover of Rs. 90 Crores in last 3 years.';
    const p2 = 'Bank solvency of Rs. 30 Crores. Similar water supply O&M work >= Rs. 25 Crores executed.';
    const p3 = 'Valid PHED Rajasthan Class-A Special registration. Non-blacklisting declaration. Submit Rs. 300 Non-Judicial Stamp Form. Joint Venture is not permitted.';

    const res = await runVisionEligibilityPipeline(pdfBuffer, {
      tenderTitle: 'PHED Rajasthan Water Supply O&M Tender 2026',
      tenderReference: 'PHED/RAJ/2026/01',
      filename: 'phed_raj_2026.pdf',
      state: 'Rajasthan',
      department: 'PHED',
      checkpointStore: new InMemoryCheckpointStore(),
      pageTexts: [
        { pageNumber: 1, text: p1, isScannedOrImageOnly: false },
        { pageNumber: 2, text: p2, isScannedOrImageOnly: false },
        { pageNumber: 3, text: p3, isScannedOrImageOnly: false },
      ],
      customBatchExecutor: async () => ({
        rawJson: {
          pages_processed: [
            { page_number: 1, page_disposition: 'RELEVANT', has_qualification_criteria: true, has_tables: false },
            { page_number: 2, page_disposition: 'RELEVANT', has_qualification_criteria: true, has_tables: false },
            { page_number: 3, page_disposition: 'RELEVANT', has_qualification_criteria: true, has_tables: false },
          ],
          structural_anchors: [
            { anchor_type: 'ELIGIBILITY_CRITERIA_SECTION', anchor_name: 'Qualification Criteria', page_number: 1, confidence: 0.99 },
          ],
          structured_tables: [],
          extracted_clauses: [
            {
              criterion_type: 'FINANCIAL',
              clause_number: '1.1',
              source_page: 1,
              verbatim_quote: 'Minimum average annual turnover of Rs. 90 Crores in last 3 years.',
              summary: 'Average annual turnover >= Rs. 90 Cr',
              materiality: 'MANDATORY',
              parameter_key: 'avg_turnover',
              extracted_numeric_value: 90,
              extracted_unit: 'Cr',
              confidence: 0.99,
            },
            {
              criterion_type: 'FINANCIAL',
              clause_number: '1.2',
              source_page: 2,
              verbatim_quote: 'Bank solvency of Rs. 30 Crores.',
              summary: 'Bank solvency >= Rs. 30 Cr',
              materiality: 'MANDATORY',
              parameter_key: 'solvency',
              extracted_numeric_value: 30,
              extracted_unit: 'Cr',
              confidence: 0.98,
            },
            {
              criterion_type: 'TECHNICAL',
              clause_number: '2.1',
              source_page: 2,
              verbatim_quote: 'Similar water supply O&M work >= Rs. 25 Crores executed.',
              summary: 'Similar water supply O&M work >= Rs. 25 Cr',
              materiality: 'MANDATORY',
              parameter_key: 'similar_work',
              extracted_numeric_value: 25,
              extracted_unit: 'Cr',
              confidence: 0.98,
            },
            {
              criterion_type: 'TECHNICAL',
              clause_number: '2.2',
              source_page: 3,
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
              verbatim_quote: 'Non-blacklisting declaration.',
              summary: 'Non-blacklisting affidavit',
              materiality: 'DISQUALIFYING',
              parameter_key: 'blacklisting',
              confidence: 0.99,
            },
            {
              criterion_type: 'OTHERS',
              clause_number: '3.2',
              source_page: 3,
              verbatim_quote: 'Joint Venture is not permitted.',
              summary: 'Joint Venture Prohibited',
              materiality: 'MANDATORY',
              parameter_key: 'jv_policy',
              confidence: 0.99,
            },
            {
              criterion_type: 'OTHERS',
              clause_number: '3.3',
              source_page: 3,
              verbatim_quote: 'Submit Rs. 300 Non-Judicial Stamp Form.',
              summary: 'Non-Judicial Stamp Form-H',
              materiality: 'MANDATORY',
              parameter_key: 'stamp_form',
              confidence: 0.95,
            },
          ],
        },
      }),
    });

    assert.equal(res.evaluationReport.overallVerdict, 'QUALIFIED_BUT_PROPOSAL_INCOMPLETE');
    const apiPayload = formatPipelineResponseForLegacyContract(res, {
      tenderId: 'PHED-RAJ-01',
      filename: 'phed_raj_2026.pdf',
      projectCategory: 'Water Supply O&M',
    });

    const er = apiPayload.evaluation_report;
    assert.equal(er.eligibility_score, null, 'No subjective AI percentage allowed');
    assert.equal(er.subjective_ai_scoring_disabled, true);
    assert(er.top_card && er.rendered_text, 'Must expose top_card & rendered_text so UI does not fall back to % score heuristics');

    const serialized = JSON.stringify(apiPayload);
    assert(!/\bNaN\b/.test(serialized), 'Zero NaN in serialized API payload');
    assert(!/"undefined"/.test(serialized), 'Zero literal "undefined" strings in API payload');

    const typesInOrder = er.clauses_breakdown.map((c) => c.requirement_type);
    const finLast = typesInOrder.lastIndexOf('Financial');
    const techFirst = typesInOrder.indexOf('Technical');
    const techLast = typesInOrder.lastIndexOf('Technical');
    const othFirst = typesInOrder.indexOf('Others');
    assert(finLast < techFirst && techLast < othFirst, 'Order must be Financial -> Technical -> Others');

    for (const c of er.clauses_breakdown) {
      assert(c.criterion_id, 'criterion_id present');
      assert(c.tender_requirement, 'tender_requirement present');
      assert(c.page_ref && c.source_page !== undefined, 'page reference present');
      assert(c.evaluation_status, 'evaluation_status present');
      assert(c.verification_status, 'verification_status present');
      assert(c.explanation, 'explanation present');
    }

    const routeSrc = fs.readFileSync(
      path.resolve(process.cwd(), 'apps/web/src/app/api/v1/[...path]/route.ts'),
      'utf8'
    );
    assert(routeSrc.includes("const useVisionPipeline = process.env.USE_VISION_ELIGIBILITY_PIPELINE === 'true';"));
    assert(routeSrc.includes('NEVER silently fall back to Legacy PASS'));
  });

  // Scenario 10 – Radhanpur regression benchmark (41 criteria, 23 tables, rules unchanged)
  await runScenario('Scenario 10 – Radhanpur regression benchmark preserves 41 criteria, 23 tables, and baseline verdict', () => {
    const golden41 = JSON.parse(
      fs.readFileSync(path.resolve(process.cwd(), 'golden/radhanpur_41_criteria_master.json'), 'utf8')
    );
    const criteriaList = Array.isArray(golden41) ? golden41 : golden41.criteria;
    assert.equal(criteriaList.length, 41);

    const tblReport = JSON.parse(
      fs.readFileSync(path.resolve(process.cwd(), 'golden/table_verification_report.json'), 'utf8')
    );
    assert.equal(tblReport.total_verified_tables, 23);

    const radAdapter = deterministicEvaluator.getAdapter('RADHANPUR_RWSS_2026_2030');
    assert(radAdapter, 'Radhanpur adapter registered');
    assert.equal(radAdapter.jvPolicy.isJvPermitted, false);
    assert(radAdapter.jvPolicy.sourceEvidence?.includes('Page 25'));

    const rep = deterministicEvaluator.evaluateTender('radhanpur', DESIRE_ENERGY_MASTER);
    assert.equal(rep.tenderId, 'RADHANPUR_RWSS_2026_2030');
    assert.equal(rep.overallVerdict, 'CANNOT_DETERMINE');
    assert.equal(rep.corporateQualification.status, 'CANNOT_CHECK');
    assert.equal(rep.proposalReadiness.status, 'INCOMPLETE');

    const jvCrit = rep.corporateQualification.otherGroup.criteria.find(
      (c) => /joint venture|jv/i.test(`${c.id} ${c.title} ${c.quote}`)
    );
    assert(jvCrit, 'JV policy criterion evaluated in Radhanpur otherGroup');
  });

  console.log(`\nSUMMARY: ${passed}/10 Phase D1 E2E scenarios passed.`);
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
