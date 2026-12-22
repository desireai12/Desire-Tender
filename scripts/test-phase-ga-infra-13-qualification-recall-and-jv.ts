/**
 * Phase GA-Infra-13 — Generic Qualification Extraction Recall, Adaptive Batching,
 * Structured JV Allocation & Completeness Reconciliation Regression Suite
 */

import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';

import {
  isDenseQualificationTablePage,
  planAdaptiveQualificationBatches,
  buildTextOnlyExtractionPrompt,
  validateTextOnlyExtractionSchema,
  reconcileQualificationExtractionCompleteness,
  type HybridClauseRecord,
} from '../apps/web/src/lib/new-eligibility/hybridExtractionEngine';
import { extractStructuredTenderMetadata } from '../apps/web/src/lib/new-eligibility/tenderMetadataExtractor';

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
  console.log('\n=== Phase GA-Infra-13: Qualification Recall, Adaptive Batching & JV Table Tests ===\n');

  await test('1. Adaptive batch sizing caps dense multi-column qualification tables at <= 2 pages while keeping prose larger', () => {
    const denseTablePage = `
      ELIGIBILITY CRITERIA FOR BIDDER(S) PARTICIPATING IN THE BID
      Eligibility Criteria | Compliance Requirements | Submission Requirements
      No. Factor Requirement Single Entity | Joint Venture: All parties Combined | Each Member | One Member
      (1) (2) (3) (4) (5) (6) (7) (8)
      1.1 Average Annual Turnover Rs 4,915.30 Lakh. Each Member at least 10%. Any Partner at least 51%.
      1.2 Net Worth Rs 2,621.49 Lakh.
      1.3 Credit Limit 15% of estimated cost Rs 1,966.12 Lakh.
    `;
    const prosePage =
      'General instructions to bidders regarding site visit, examination of bid documents, clarification queries, and electronic portal submission procedure without tabular qualification schedules. '.repeat(3);

    assert.equal(isDenseQualificationTablePage(denseTablePage), true);
    assert.equal(isDenseQualificationTablePage(prosePage), false);

    const plans = planAdaptiveQualificationBatches(
      [
        { pageNumber: 10, text: denseTablePage },
        { pageNumber: 11, text: denseTablePage },
        { pageNumber: 12, text: denseTablePage },
        { pageNumber: 13, text: prosePage },
        { pageNumber: 14, text: prosePage },
        { pageNumber: 15, text: prosePage },
      ],
      { denseMaxPages: 2, proseMaxPages: 4 }
    );

    assert.equal(plans.length, 3);
    assert.deepEqual(plans[0].pageNumbers, [10, 11]);
    assert.equal(plans[0].isDenseQualificationTable, true);
    assert.deepEqual(plans[1].pageNumbers, [12]);
    assert.equal(plans[1].isDenseQualificationTable, true);
    assert.deepEqual(plans[2].pageNumbers, [13, 14, 15]);
    assert.equal(plans[2].isDenseQualificationTable, false);
  });

  await test('2. Qualification extraction prompt explicitly requires all critical recall categories & structured jv_allocation', () => {
    const prompt = buildTextOnlyExtractionPrompt({
      batchIndex: 0,
      pageNumbers: [11, 12],
      startPage: 11,
      endPage: 12,
      overlapPages: [],
      linkedCorrigendaPages: [],
      pages: [
        {
          pageNumber: 11,
          bodyText: '1.1 Turnover and 1.3 Unutilized Credit Limit',
          heading: 'Qualification Criteria',
          sectionTitles: ['Qualification Criteria'],
          contextReasons: [],
          crossReferences: [],
          referencedPageNumbers: [12],
          tableReferences: [],
          linkedCorrigendaPages: [],
          relatedContextSummaries: [],
        },
      ],
    });

    assert.ok(prompt.includes('DO NOT STOP AFTER THE MAIN THRESHOLD'));
    assert.ok(prompt.includes('credit_limit'));
    assert.ok(prompt.includes('financial_stability'));
    assert.ok(prompt.includes('non_blacklisting'));
    assert.ok(prompt.includes('similar_work_definition'));
    assert.ok(prompt.includes('"jv_allocation"'));
    assert.ok(prompt.includes('"each_member_minimum"'));
    assert.ok(prompt.includes('"lead_partner_minimum"'));
    assert.ok(prompt.includes('"equity_or_share_percentage"'));
  });

  await test('3. Schema validator preserves structured jv_allocation and structured_tables without inventing missing fields', () => {
    const validated = validateTextOnlyExtractionSchema(
      {
        needs_vision_escalation: false,
        escalation_reason: null,
        escalation_pages: [],
        pages_processed: [
          {
            page_number: 12,
            is_scanned_or_degraded: false,
            detected_category: 'FINANCIAL',
            has_tables: true,
            has_qualification_criteria: true,
            extracted_text_summary: 'Credit limit and Net Worth table',
          },
        ],
        structural_anchors: [],
        structured_tables: [
          {
            table_id: 'TBL_FIN_1',
            title: 'Financial Qualification Table',
            source_page: 12,
            headers: ['No.', 'Factor', 'Combined', 'Each Member', 'Lead Partner'],
            rows: [['1.3', 'Credit Limit', '15% (1966.12 Lakh)', '10%', '51%']],
          },
        ],
        extracted_clauses: [
          {
            criterion_id: 'FIN_03',
            criterion_type: 'FINANCIAL',
            clause_number: '1.3',
            source_page: 12,
            verbatim_quote: 'Unutilized credit limit shall not be less than 15% of estimated cost (Rs 1,966.12 Lakh).',
            summary: 'Unutilized credit limit >= 15% of estimated cost',
            requirement_status: 'MANDATORY',
            materiality: 'MANDATORY',
            parameter_key: 'credit_limit',
            extracted_numeric_value: 1966.12,
            extracted_unit: 'Lakhs',
            jv_allocation: {
              combined_requirement: 'Must meet requirement (Rs 1,966.12 Lakh)',
              each_member_minimum: 'At least 10% (Rs 196.61 Lakh)',
              lead_partner_minimum: 'At least 51% (Rs 1,002.72 Lakh)',
              other_partner_minimum: null,
              equity_or_share_percentage: null,
              applicability: 'COMBINED',
              domain: 'FINANCIAL',
              source_table_column: 'Cols 5-7',
            },
            confidence: 0.96,
            review_status: 'VERIFIED',
          },
        ],
      },
      [12]
    );

    assert.equal(validated.malformed, false);
    assert.equal(validated.structuredTables.length, 1);
    assert.equal(validated.extractedClauses.length, 1);
    const cl = validated.extractedClauses[0];
    assert.ok(cl.jv_allocation, 'Expected structured jv_allocation');
    assert.equal(cl.jv_allocation!.each_member_minimum, 'At least 10% (Rs 196.61 Lakh)');
    assert.equal(cl.jv_allocation!.lead_partner_minimum, 'At least 51% (Rs 1,002.72 Lakh)');
    assert.equal(cl.jv_allocation!.equity_or_share_percentage, null);
    assert.equal(cl.jv_allocation!.applicability, 'COMBINED');
  });

  await test('4. Completeness reconciliation flags missed Credit Limit, Financial Stability, Non-Blacklisting & JV allocations', () => {
    const pages = [
      {
        pageNumber: 12,
        text: '1.3 Credit Limit: unutilized credit limit shall not be less than 15% of estimated cost Rs 1,966.12 Lakh. Each Member must meet at least 10% and Lead Partner at least 51%.',
      },
      {
        pageNumber: 14,
        text: '1.5 Financial Stability: Bidder shall not be facing insolvency proceedings under NCLT / IBC / DRT or winding up proceedings and must be profit making in at least 3 years in last 5 financial years.',
      },
      {
        pageNumber: 37,
        text: '3.1 History of non-performing contracts: Prospective bidder should not have been blacklisted/debarred in the departments of Government. Affidavit on Stamp paper of Rs. 500/-.',
      },
    ];

    // Empty extraction must NOT be declared complete
    const incomplete = reconcileQualificationExtractionCompleteness({
      pages,
      extractedClauses: [],
    });
    assert.equal(incomplete.isComplete, false);
    const cats = new Set(incomplete.missingSignals.map((g) => g.signalCategory));
    assert.ok(cats.has('CREDIT_LIMIT_OR_SOLVENCY'));
    assert.ok(cats.has('JV_MEMBER_ALLOCATION'));
    assert.ok(cats.has('FINANCIAL_STABILITY_OR_PROFITABILITY'));
    assert.ok(cats.has('NON_BLACKLISTING_OR_DEBARMENT'));
    assert.deepEqual(incomplete.unresolvedPages, [12, 14, 37]);

    // When all clauses + structured JV allocation are extracted, reconciliation passes cleanly
    const completeClauses: HybridClauseRecord[] = [
      {
        criterion_id: 'FIN_13',
        criterion_type: 'FINANCIAL',
        clause_number: '1.3',
        source_page: 12,
        verbatim_quote: 'Unutilized credit limit shall not be less than 15% of estimated cost Rs 1,966.12 Lakh.',
        summary: 'Unutilized credit limit requirement',
        requirement_status: 'MANDATORY',
        materiality: 'MANDATORY',
        parameter_key: 'credit_limit',
        extracted_numeric_value: 1966.12,
        extracted_unit: 'Lakhs',
        confidence: 0.95,
        cross_references: [],
        table_references: [],
        review_status: 'VERIFIED',
        extraction_method: 'GEMINI_TEXT_ONLY',
        jv_allocation: {
          combined_requirement: '100%',
          each_member_minimum: '10%',
          lead_partner_minimum: '51%',
          other_partner_minimum: null,
          equity_or_share_percentage: null,
          applicability: 'COMBINED',
          domain: 'FINANCIAL',
          source_table_column: null,
        },
      },
      {
        criterion_id: 'FIN_15',
        criterion_type: 'FINANCIAL',
        clause_number: '1.5',
        source_page: 14,
        verbatim_quote: 'Not facing insolvency under NCLT/IBC and profit making in 3 of last 5 FYs.',
        summary: 'Financial stability & profitability',
        requirement_status: 'MANDATORY',
        materiality: 'MANDATORY',
        parameter_key: 'financial_stability',
        extracted_numeric_value: 3,
        extracted_unit: 'Years',
        confidence: 0.95,
        cross_references: [],
        table_references: [],
        review_status: 'VERIFIED',
        extraction_method: 'GEMINI_TEXT_ONLY',
      },
      {
        criterion_id: 'OTH_31',
        criterion_type: 'OTHERS',
        clause_number: '3.1',
        source_page: 37,
        verbatim_quote: 'Should not have been blacklisted/debarred. Affidavit on Rs. 500 stamp paper.',
        summary: 'Non-blacklisting declaration',
        requirement_status: 'MANDATORY',
        materiality: 'DISQUALIFYING',
        parameter_key: 'non_blacklisting',
        extracted_numeric_value: null,
        extracted_unit: null,
        confidence: 0.95,
        cross_references: [],
        table_references: [],
        review_status: 'VERIFIED',
        extraction_method: 'GEMINI_TEXT_ONLY',
      },
    ];

    const reconciled = reconcileQualificationExtractionCompleteness({
      pages,
      extractedClauses: completeClauses,
    });
    assert.equal(reconciled.isComplete, true);
    assert.equal(reconciled.missingSignals.length, 0);
    assert.equal(reconciled.structuredJvAllocationsCount, 1);
  });

  await test('5. Multi-tier conditional EMD extracts both prose-style and roman-numeral NIB-table tiers as NEEDS_HUMAN_REVIEW', () => {
    const m1 = extractStructuredTenderMetadata({
      filename: 'sample_a.pdf',
      pageTextMap: {
        1: '5. Bid Security For enlisted bidders equal to 0.5 % of estimated cost. : Rs. 6553735.00 For outside bidders equal to 2.0 % of estimated cost. : Rs. 26214940.00',
      },
    });
    assert.equal(m1.emdBidSecurity.extractionStatus, 'NEEDS_HUMAN_REVIEW');
    assert.ok(m1.emdBidSecurity.displayValue.includes('0.5%'));
    assert.ok(m1.emdBidSecurity.displayValue.includes('2.0%'));

    const m2 = extractStructuredTenderMetadata({
      filename: 'sample_b.pdf',
      pageTextMap: {
        1: 'Amount of Bid Security (INR) i) 0.50% of project cost i.e. Rs 8,24,27,131 for enlisted contractors ii) 2% of project cost i.e. Rs 32,97,08,521 for other bidders',
      },
    });
    assert.equal(m2.emdBidSecurity.extractionStatus, 'NEEDS_HUMAN_REVIEW');
    assert.ok(m2.emdBidSecurity.displayValue.includes('0.50%'));
    assert.ok(m2.emdBidSecurity.displayValue.includes('2%'));
  });

  await test('6. Zero tender-specific hardcoding across all GA-Infra-12 & GA-Infra-13 modified production files', () => {
    const repoRoot = path.resolve(__dirname, '..');
    const prodFiles = [
      'apps/web/src/lib/new-eligibility/hybridExtractionEngine.ts',
      'apps/web/src/lib/new-eligibility/pdfIntelligenceAnalyser.ts',
      'apps/web/src/lib/new-eligibility/tenderMetadataExtractor.ts',
      'apps/web/src/lib/new-eligibility/visionEligibilityPipeline.ts',
      'apps/web/src/lib/new-eligibility/eligibilityUiAdapter.ts',
      'apps/web/src/lib/new-eligibility/eligibilityExcelModel.ts',
    ];
    const forbidden = [
      'Final06',
      'Ajmer',
      'AMRUT',
      'Udaipur',
      'Chittorgarh',
      'Pratapgarh',
      'Rajsamand',
      'Jakham',
      '10/2024-25',
      '06/2026-27',
      'Dholera',
      'DICDL',
      'DSIR',
      'RWSR',
      '2200 ML',
    ];
    for (const rel of prodFiles) {
      const src = fs.readFileSync(path.join(repoRoot, rel), 'utf8');
      for (const token of forbidden) {
        assert.ok(!src.includes(token), `Forbidden tender-specific literal "${token}" found in ${rel}`);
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
