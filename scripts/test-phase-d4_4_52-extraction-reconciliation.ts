/**
 * Phase D4.4.52 — Missing Eligibility Criteria Extraction & Reconciliation Suite
 *
 * Verifies:
 *  1. All 10 D4.4.50 missing/colliding criteria survive `reconcileClauses()` intact with
 *     distinct granular `parameter_key` values (even when input uses coarse keys like
 *     "similar_work" or "physical_qualification" or null).
 *  2. All 3 Clause 4.1.5 alternatives (1x60%, 2x35%, 3x25%) on page 59 survive same-page
 *     reconciliation AND are preserved as `ALTERNATIVE_SCENARIO_PRESERVED` in conflict detection.
 *  3. Exact duplicate clauses from overlapping batches are still deduplicated cleanly.
 *  4. INR monetary thresholds NEVER conflict with km/mm/kW/MLD/ML physical requirements in
 *     `detectCrossPageConflicts()`, while genuine same-dimension conflicts and corrigendum
 *     overrides continue to work deterministically.
 *  5. Form-23 / Form-24 / Clause 3.7(d) Assured Pipe Supply MOU requirements survive cleanly.
 *  6. Vision & Text-Only extraction prompts include granular parameter_key and alternative rules.
 *  7. End-to-end compatibility with D4.4.51 `genericTenderEvaluator.ts`.
 */

import assert from 'node:assert/strict';
import {
  buildVisionExtractionPrompt,
  normalizeGranularParameterKey,
  reconcileClauses,
  type ExtractedClauseItem,
} from '../apps/web/src/lib/new-eligibility/geminiVisionClient';
import { buildTextOnlyExtractionPrompt } from '../apps/web/src/lib/new-eligibility/hybridExtractionEngine';
import {
  detectCrossPageConflicts,
  type ConflictClauseInput,
} from '../apps/web/src/lib/new-eligibility/crossPageConflictDetector';
import {
  buildGenericTenderSpecFromVerifiedExtraction,
  evaluateGenericTender,
} from '../apps/web/src/lib/new-eligibility/genericTenderEvaluator';
import { defaultCompanyKnowledgeAdapter } from '../apps/web/src/lib/new-eligibility/verifiedCompanyKnowledge';

let passed = 0;
let failed = 0;

function runTest(name: string, fn: () => void) {
  try {
    fn();
    passed++;
    console.log(`  [PASS] ${name}`);
  } catch (err: any) {
    failed++;
    console.error(`  [FAIL] ${name}`);
    console.error(`         ${err?.message || err}`);
  }
}

function mkClause(
  overrides: Partial<ExtractedClauseItem> & {
    criterion_type: 'FINANCIAL' | 'TECHNICAL' | 'OTHERS';
    clause_number: string | null;
    source_page: number;
    verbatim_quote: string;
    summary: string;
  }
): ExtractedClauseItem {
  return {
    taxonomy_group:
      overrides.criterion_type === 'FINANCIAL'
        ? 'FINANCIAL'
        : overrides.criterion_type === 'TECHNICAL'
          ? 'TECHNICAL'
          : 'BID_SUBMISSION',
    materiality: 'MANDATORY',
    parameter_key: null,
    alternative_group_id: null,
    extracted_numeric_value: null,
    extracted_unit: null,
    required_period: null,
    reference_period: null,
    measurement_conditions: null,
    confidence: 0.95,
    ...overrides,
  };
}

function main() {
  console.log('\n=== Phase D4.4.52 — Extraction & Reconciliation Regression Suite ===\n');

  // Batch covering pp. 57, 59-63, 109-111 with intentionally coarse keys to stress-test refinement
  const batchClauses: ExtractedClauseItem[] = [
    // 1. Clause 4.1.6 Bid Capacity (pp. 59-60)
    mkClause({
      criterion_type: 'FINANCIAL',
      clause_number: '4.1.6',
      source_page: 59,
      parameter_key: 'financial_qualification',
      summary: 'Available Bid Capacity >= Estimated Cost (2*A*N - B, N = 1.5 Years)',
      verbatim_quote: '4.1.6. AVAILABLE BID CAPACITY: The bidding capacity of any tender/ Bidder is required to be more than or equal to Rs. 534.89 Cr (N = 1.5 Years).',
      extracted_numeric_value: 534.8937,
      extracted_unit: 'Cr',
    }),
    // 9. Clause 4.1.5 — All 3 alternative qualification tiers on page 59 with same clause_number!
    mkClause({
      criterion_type: 'FINANCIAL',
      clause_number: '4.1.5',
      source_page: 59,
      parameter_key: 'similar_work',
      alternative_group_id: 'clause_4_1_5_similar_work',
      summary: 'One completed similar work contract >= Rs. 320.94 Cr (60% of estimated cost)',
      verbatim_quote: 'One contract of Rs. 3,20,93,61,976.00 (60% of the estimated cost)',
      extracted_numeric_value: 3209361976,
      extracted_unit: 'INR',
    }),
    mkClause({
      criterion_type: 'FINANCIAL',
      clause_number: '4.1.5',
      source_page: 59,
      parameter_key: 'similar_work',
      alternative_group_id: 'clause_4_1_5_similar_work',
      summary: 'Two completed similar work contracts >= Rs. 187.21 Cr each (35% of estimated cost)',
      verbatim_quote: 'Or Two contracts of Rs. 1,87,21,27,819.00 each (35% of the estimated cost)',
      extracted_numeric_value: 1872127819,
      extracted_unit: 'INR',
    }),
    mkClause({
      criterion_type: 'FINANCIAL',
      clause_number: '4.1.5',
      source_page: 59,
      parameter_key: 'similar_work',
      alternative_group_id: 'clause_4_1_5_similar_work',
      summary: 'Three completed similar work contracts >= Rs. 133.72 Cr each (25% of estimated cost)',
      verbatim_quote: 'Or Three contracts of Rs. 1,33,72,34,157.00 each (25% of the estimated cost)',
      extracted_numeric_value: 1337234157,
      extracted_unit: 'INR',
    }),
    // 4.2.1.A Metallic Pipeline (p. 61)
    mkClause({
      criterion_type: 'TECHNICAL',
      clause_number: '4.2.1.A',
      source_page: 61,
      parameter_key: 'similar_work',
      summary: 'Metallic pipeline >= 600mm diameter, minimum 34.85 km',
      verbatim_quote: 'Metallic pipeline >= 600 mm diameter, minimum length 34.85 km.',
      extracted_numeric_value: 34.85,
      extracted_unit: 'km',
    }),
    // 2. Clause 4.2.1.B Non-Metallic Pipeline (p. 62) — shares coarse "4.2" parent clause on p.62 in stress test
    mkClause({
      criterion_type: 'TECHNICAL',
      clause_number: '4.2',
      source_page: 62,
      parameter_key: 'physical_qualification',
      summary: 'Non-Metallic pipeline >= 90 mm diameter, minimum 20.70 km',
      verbatim_quote: 'Non Metallic >= 90 mm >= 20.70 km',
      extracted_numeric_value: 20.7,
      extracted_unit: 'km',
    }),
    // 3. Clause 4.2.2 Pumping Machinery (p. 62) — same page 62 & coarse clause_number "4.2"!
    mkClause({
      criterion_type: 'TECHNICAL',
      clause_number: '4.2',
      source_page: 62,
      parameter_key: 'physical_qualification',
      summary: 'Pumping machinery / electromechanical works >= 1845.00 KW in single contract',
      verbatim_quote: '4.2.2. PUMPING MACHINERY: electromechanical works not less than 1845.00 KW in single contract.',
      extracted_numeric_value: 1845,
      extracted_unit: 'kW',
    }),
    // 4. Clause 4.2.3 WTP (p. 62)
    mkClause({
      criterion_type: 'TECHNICAL',
      clause_number: '4.2.3',
      source_page: 62,
      parameter_key: 'physical_qualification',
      summary: 'Water Treatment Plant (WTP) construction & commissioning >= 4.50 MLD',
      verbatim_quote: 'Construction & Commissioning of Water Treatment Plant of at least 4.50 MLD.',
      extracted_numeric_value: 4.5,
      extracted_unit: 'MLD',
    }),
    // 5. Clause 4.2.4 ESR (p. 62)
    mkClause({
      criterion_type: 'TECHNICAL',
      clause_number: '4.2.4',
      source_page: 62,
      parameter_key: 'physical_qualification',
      summary: 'Elevated Water Storage Reservoir (ESR) >= 0.15 ML',
      verbatim_quote: 'Construction of Elevated Water Storage Reservoir of at least 0.15 ML.',
      extracted_numeric_value: 0.15,
      extracted_unit: 'ML',
    }),
    // 6. Clause 4.2.5 Storage Sump (p. 63)
    mkClause({
      criterion_type: 'TECHNICAL',
      clause_number: '4.2.5',
      source_page: 63,
      parameter_key: 'physical_qualification',
      summary: 'Storage Sump / Reservoir >= 6.0 ML capacity',
      verbatim_quote: '4.2.5. STORAGE SUMP: Construction of Storage Sump / Reservoir of at least 6.0 ML.',
      extracted_numeric_value: 6.0,
      extracted_unit: 'ML',
    }),
    // 7. Clause 4.2.6 Intake Well (p. 63)
    mkClause({
      criterion_type: 'TECHNICAL',
      clause_number: '4.2.6',
      source_page: 63,
      parameter_key: 'physical_qualification',
      summary: 'Construction of Intake Well in wet conditions >= 82 MLD',
      verbatim_quote: '4.2.6. CONSTRUCTION OF INTAKE WELL: Intake Well with approach bridge in wet conditions of at least 82 MLD.',
      extracted_numeric_value: 82,
      extracted_unit: 'MLD',
    }),
    // 8. Clause 4.2.7 & 4.2.8 O&M Experience (p. 63)
    mkClause({
      criterion_type: 'TECHNICAL',
      clause_number: '4.2.7',
      source_page: 63,
      parameter_key: 'physical_qualification',
      summary: 'Completed Operation & Maintenance experience (min 1 year, project value >= Rs. 534.89 Cr or annual O&M >= Rs. 41.83 Cr)',
      verbatim_quote: '4.2.7. OPERATION & MAINTENANCE: successfully completed operation & maintenance experience for minimum 1 year.',
      extracted_numeric_value: 41.83,
      extracted_unit: 'Cr',
    }),
    // 10. Clause 3.7(d), Form-23 & Form-24 Assured Pipe Supply / Manufacturer MOU (pp. 57, 109-111)
    mkClause({
      criterion_type: 'OTHERS',
      clause_number: '3.7(d)',
      source_page: 57,
      parameter_key: null,
      summary: 'Submit Memorandum of Understanding (MOU) with pipe manufacturer (Form-23 / Form-24)',
      verbatim_quote: 'Submit Memorandum of Understanding (MoU) with pipe manufacturer per Form-23 and Form-24.',
    }),
    mkClause({
      criterion_type: 'OTHERS',
      clause_number: 'Form-23',
      source_page: 109,
      parameter_key: null,
      summary: 'Form-23(v) Assured Pipe Supply Declaration with O-PVC pipe manufacturer (60 days delivery)',
      verbatim_quote: 'Form-23 (v) Assured Pipe Supply Declaration (MOU with Manufacturer of O-P.V.C., PN-12.5 Pipe).',
      extracted_numeric_value: 60,
      extracted_unit: 'days',
    }),
    mkClause({
      criterion_type: 'OTHERS',
      clause_number: 'Form-24',
      source_page: 110,
      parameter_key: null,
      summary: 'Form-24 Memorandum of Understanding (MOU) between Pipe Manufacturer and Bidder',
      verbatim_quote: 'FORM - 24 (Applicable) MEMORANDUM OF UNDERSTANDING (MOU) between Pipe Manufacturer and Bidder.',
    }),
  ];

  // Simulate an overlapping batch re-emitting exact duplicates of 4.1.6 and 4.2.5
  const overlappingBatchDuplicates: ExtractedClauseItem[] = [
    { ...batchClauses[0] },
    { ...batchClauses[9] },
  ];

  const reconciled = reconcileClauses(batchClauses, overlappingBatchDuplicates);

  runTest('1. All 15 distinct criteria (including all 10 D4.4.52 targets & 3 Clause 4.1.5 alternatives) survive reconciliation', () => {
    assert.equal(reconciled.length, 15, `Expected 15 reconciled clauses, got ${reconciled.length}`);

    const clause415Options = reconciled.filter((c) => c.clause_number === '4.1.5');
    assert.equal(clause415Options.length, 3, 'All 3 Clause 4.1.5 alternatives preserved on p.59');
    assert.deepEqual(
      clause415Options.map((c) => c.extracted_numeric_value).sort((a, b) => Number(b) - Number(a)),
      [3209361976, 1872127819, 1337234157]
    );
  });

  runTest('2. Every physical & financial criterion receives its own distinct granular parameter_key', () => {
    const keys = new Set(reconciled.map((c) => c.parameter_key));
    for (const expectedKey of [
      'bid_capacity',
      'similar_work_value',
      'physical_metallic_pipeline',
      'physical_non_metallic_pipeline',
      'physical_pumping_machinery',
      'physical_wtp',
      'physical_esr',
      'physical_storage_sump',
      'physical_intake_well',
      'om_experience',
      'assured_pipe_supply_mou',
    ]) {
      assert.ok(keys.has(expectedKey), `Missing granular parameter_key "${expectedKey}"`);
    }
    assert.ok(!keys.has('physical_qualification'), 'Coarse physical_qualification must be refined');
    assert.ok(!keys.has('similar_work'), 'Coarse similar_work must be refined');
  });

  runTest('3. Form-23, Form-24 & Clause 3.7(d) supporting MOU requirements are all preserved without overwriting', () => {
    const mouItems = reconciled.filter((c) => c.parameter_key === 'assured_pipe_supply_mou');
    assert.equal(mouItems.length, 3, 'All 3 MOU/Assured Pipe Supply entries (p.57, p.109, p.110) preserved');
    assert.deepEqual(
      mouItems.map((c) => c.source_page).sort((a, b) => a - b),
      [57, 109, 110]
    );
  });

  runTest('4. INR thresholds NEVER conflict with km/mm/kW/MLD physical requirements, even under identical parameterKey', () => {
    const mixedDimensionInputs: ConflictClauseInput[] = [
      {
        criterionId: 'C_415_1',
        criterionType: 'FINANCIAL',
        parameterKey: 'similar_work',
        clauseNumber: '4.1.5',
        sourcePage: 59,
        verbatimQuote: 'One contract of Rs. 3,20,93,61,976.00 (60%)',
        extractedNumericValue: 3209361976,
        extractedUnit: 'INR',
        alternativeGroupId: 'alt_415',
      },
      {
        criterionId: 'C_415_2',
        criterionType: 'FINANCIAL',
        parameterKey: 'similar_work',
        clauseNumber: '4.1.5',
        sourcePage: 59,
        verbatimQuote: 'Two contracts of Rs. 1,87,21,27,819.00 each (35%)',
        extractedNumericValue: 1872127819,
        extractedUnit: 'INR',
        alternativeGroupId: 'alt_415',
      },
      {
        criterionId: 'C_415_3',
        criterionType: 'FINANCIAL',
        parameterKey: 'similar_work',
        clauseNumber: '4.1.5',
        sourcePage: 59,
        verbatimQuote: 'Three contracts of Rs. 1,33,72,34,157.00 each (25%)',
        extractedNumericValue: 1337234157,
        extractedUnit: 'INR',
        alternativeGroupId: 'alt_415',
      },
      {
        criterionId: 'C_421A',
        criterionType: 'TECHNICAL',
        parameterKey: 'similar_work',
        clauseNumber: '4.2.1.A',
        sourcePage: 61,
        verbatimQuote: 'Metallic pipeline >= 600mm, 34.85 km',
        extractedNumericValue: 34.85,
        extractedUnit: 'km',
      },
    ];

    const report = detectCrossPageConflicts(mixedDimensionInputs);
    assert.equal(report.hasUnresolvedConflicts, false, 'INR vs km must NOT produce an unresolved conflict');
    assert.equal(report.preservedAlternatives.length, 1, 'All 3 Clause 4.1.5 alternatives preserved as 1 alternative group');
    assert.equal(report.preservedAlternatives[0].clauses.length, 3);
  });

  runTest('5. Genuine same-dimension conflicts and corrigendum overrides remain 100% enforced', () => {
    const genuineConflict = detectCrossPageConflicts([
      {
        criterionId: 'TO_1',
        criterionType: 'FINANCIAL',
        parameterKey: 'annual_turnover',
        sourcePage: 10,
        verbatimQuote: 'Minimum turnover Rs. 100 Cr',
        extractedNumericValue: 100,
        extractedUnit: 'Cr',
      },
      {
        criterionId: 'TO_2',
        criterionType: 'FINANCIAL',
        parameterKey: 'annual_turnover',
        sourcePage: 58,
        verbatimQuote: 'Minimum turnover Rs. 250 Cr',
        extractedNumericValue: 250,
        extractedUnit: 'Cr',
      },
    ]);
    assert.equal(genuineConflict.hasUnresolvedConflicts, true, 'Genuine base-tender Cr vs Cr conflict still caught');

    const corrigendumCase = detectCrossPageConflicts([
      {
        criterionId: 'TO_BASE',
        criterionType: 'FINANCIAL',
        parameterKey: 'annual_turnover',
        sourcePage: 58,
        verbatimQuote: 'Minimum turnover Rs. 250 Cr',
        extractedNumericValue: 250,
        extractedUnit: 'Cr',
      },
      {
        criterionId: 'TO_CORR',
        criterionType: 'FINANCIAL',
        parameterKey: 'annual_turnover',
        sourcePage: 112,
        verbatimQuote: 'Corrigendum-1: Minimum turnover revised to Rs. 200 Cr',
        extractedNumericValue: 200,
        extractedUnit: 'Cr',
        isAddendum: true,
        corrigendumSequence: 1,
      },
    ]);
    assert.equal(corrigendumCase.hasUnresolvedConflicts, false);
    assert.equal(corrigendumCase.corrigendumOverrides.length, 1);
    assert.equal(corrigendumCase.corrigendumOverrides[0].effectiveClause?.criterionId, 'TO_CORR');
  });

  runTest('6. Vision & Text-Only extraction prompts enforce granular parameter_key and alternative-group rules', () => {
    const visionPrompt = buildVisionExtractionPrompt([59, 60, 61, 62, 63]);
    assert.ok(visionPrompt.includes('bid_capacity'));
    assert.ok(visionPrompt.includes('physical_metallic_pipeline'));
    assert.ok(visionPrompt.includes('physical_non_metallic_pipeline'));
    assert.ok(visionPrompt.includes('physical_intake_well'));
    assert.ok(visionPrompt.includes('assured_pipe_supply_mou'));
    assert.ok(visionPrompt.includes('alternative_group_id'));

    const textPrompt = buildTextOnlyExtractionPrompt({
      batchIndex: 0,
      pageNumbers: [59, 60],
      startPage: 59,
      endPage: 60,
      overlapPages: [],
      linkedCorrigendaPages: [],
      pages: [
        {
          pageNumber: 59,
          bodyText: '4.1.5 Similar work',
          heading: '4.1.5 SIMILAR NATURE OF WORK',
          sectionTitles: ['4.1.5 SIMILAR NATURE OF WORK'],
          contextReasons: [],
          crossReferences: [],
          referencedPageNumbers: [],
          tableReferences: [],
          linkedCorrigendaPages: [],
          relatedContextSummaries: [],
        },
      ],
    });
    assert.ok(textPrompt.includes('bid_capacity'));
    assert.ok(textPrompt.includes('physical_metallic_pipeline'));
    assert.ok(textPrompt.includes('assured_pipe_supply_mou'));
    assert.ok(textPrompt.includes('alternative_group_id'));
  });

  runTest('7. Reconciled D4.4.52 criteria integrate cleanly with D4.4.51 genericTenderEvaluator', () => {
    const desireBundle = defaultCompanyKnowledgeAdapter.retrieveVerifiedKnowledge('desire', {
      evaluationDate: '2026-12-15',
    });
    const verifiedCriteria = reconciled.map((c, idx) => ({
      criterionId: `REC_${idx + 1}`,
      criterionType: c.criterion_type,
      parameterKey: c.parameter_key ?? undefined,
      clauseNumber: c.clause_number ?? undefined,
      sourcePage: c.source_page,
      summary: c.summary,
      verbatimQuote: c.verbatim_quote,
      isVerified: true,
      verificationStatus: 'VERIFIED' as const,
      extractedNumericValue: c.extracted_numeric_value,
      extractedUnit: c.extracted_unit,
      normalizedNumericValue: c.extracted_numeric_value,
      normalizedUnit: c.extracted_unit,
      alternativeGroupId: c.alternative_group_id,
    }));

    const spec = buildGenericTenderSpecFromVerifiedExtraction({
      tenderTitle: 'D4.4.52 Integration Tender',
      estimatedCostCr: 534.8937,
      verifiedCriteria,
    });
    const evalReport = evaluateGenericTender(spec, desireBundle);

    // Bid Capacity -> CANNOT_CHECK (needs commitments B)
    const bidCap = evalReport.sections.Financial.find((c) => c.clauseNumber === '4.1.6');
    assert.equal(bidCap?.status, 'CANNOT_CHECK');

    // All 3 Clause 4.1.5 alternatives evaluated as Technical SIMILAR_WORK (all 3 FAIL against Desire max ₹45.75 Cr)
    const simWorkAlts = evalReport.sections.Technical.filter((c) => c.clauseNumber === '4.1.5');
    assert.equal(simWorkAlts.length, 3);
    assert.ok(simWorkAlts.every((c) => c.status === 'FAIL'), 'All 3 4.1.5 options FAIL against Desire max ₹45.75 Cr');
    assert.equal(evalReport.alternativeGroupResults.length, 1);

    // Physical criteria without matching Desire measurements (pipeline km, WTP, ESR, Sump, Intake Well) must NOT false-PASS
    const unmeasuredPhysical = evalReport.sections.Technical.filter((c) =>
      ['4.2.1.A', '4.2.3', '4.2.4', '4.2.5', '4.2.6'].includes(c.clauseNumber || '') ||
      (c.clauseNumber === '4.2' && c.title.toLowerCase().includes('non-metallic'))
    );
    assert.equal(unmeasuredPhysical.length, 6, 'All 6 unmeasured physical criteria present in Technical evaluation');
    assert.ok(
      unmeasuredPhysical.every((c) => c.status === 'CANNOT_CHECK'),
      'None of the 6 unmeasured physical criteria false-PASS without verified matching physical specs'
    );
    // D4.4.58 (P2 fix): Pumping machinery (1845 kW) must NOT auto-PASS on DES-PRJ-01 distributed
    // off-grid solar agricultural pumps (7500 kW) without proof of centralized electromechanical scope equivalence
    const pumpingItem = evalReport.sections.Technical.find((c) => c.title.toLowerCase().includes('pumping machinery'));
    assert.equal(pumpingItem?.status, 'CANNOT_CHECK');
  });

  runTest('8. normalizeGranularParameterKey preserves already-specific custom keys untouched', () => {
    const custom = normalizeGranularParameterKey({
      parameter_key: 'custom_scada_rtu_spec',
      clause_number: '7.1',
      summary: 'SCADA RTU specification',
      verbatim_quote: 'SCADA RTU shall support Modbus.',
      extracted_unit: null,
      criterion_type: 'TECHNICAL',
    });
    assert.equal(custom, 'custom_scada_rtu_spec');
  });

  console.log(`\nSummary: ${passed}/${passed + failed} passed, ${failed} failed.\n`);
  if (failed > 0) process.exit(1);
}

main();
