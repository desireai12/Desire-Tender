/**
 * Phase D4.4.68 Regression Test Suite — Criteria Classification & Alternative-Group Accuracy
 *
 * Verifies:
 *  1. CRIT_50 (Clause 2.4, p. 105, Form-23 pipe supply GCC compliance) cannot PASS through similar-work evidence.
 *  2. CRIT_23 (Clause (xxiii), p. 22, GWSSB approved vendor list) cannot PASS through electrical licence evidence.
 *  3. Genuine similar-work and electrical licence criteria still evaluate accurately.
 *  4. Clause 4.1.5 alternatives (CRIT_12 60%, CRIT_13 35%, CRIT_14 25%) share a deterministic OR group.
 *  5. All 7 Clause 4.1.5 OR-group boundary cases (1x60%, 2x35%, 3x25%, none, incomplete, below-threshold, multiple passing).
 *  6. Individual alternative evidence and thresholds remain visible while not counting as 3 independent FAILs.
 *  7. Clause 3.8(g) (p. 58) is recovered verbatim from page text without becoming a universal platform JV formula.
 *  8. Clause 4.2.8 Option 2 (p. 63, Rs. 41,83,40,929.39 = Rs. 41.83 Cr annual O&M payout) is recovered & OR-grouped with Option 1.
 *  9. Missing O&M payout evidence yields CANNOT_CHECK (never false PASS via turnover or general EPC value).
 * 10. Clause 4.1.6 Bid Capacity formula ([(A x N x 2) - B]), A, N = 1.5, B definitions, and 10% escalation note are retained; missing B never defaults to 0.
 * 11. D4.4.67 standalone & Combined JV behavior and Desire + VINOD H PATEL pooling remain intact.
 */

import assert from 'node:assert/strict';
import {
  buildGenericTenderSpecFromVerifiedExtraction,
  evaluateGenericTender,
  evaluateThreePerspectives,
  type VerifiedEvidenceCriterion,
} from '../apps/web/src/lib/new-eligibility/genericTenderEvaluator';
import {
  recoverMissingStructuredClausesFromPageText,
  type ExtractedClauseItem,
} from '../apps/web/src/lib/new-eligibility/geminiVisionClient';
import {
  defaultCompanyKnowledgeAdapter,
  type SimilarWorkKnowledgeRecord,
  type VerifiedCompanyKnowledgeBundle,
} from '../apps/web/src/lib/new-eligibility/verifiedCompanyKnowledge';

let passed = 0;
let failed = 0;

function runTest(name: string, fn: () => void) {
  try {
    fn();
    console.log(`  [PASS] ${name}`);
    passed++;
  } catch (err) {
    console.error(`  [FAIL] ${name}`);
    console.error(err);
    failed++;
  }
}

function makeSyntheticWork(
  id: string,
  valueCr: number,
  opts?: { verified?: boolean; omValueCr?: number; scopeSummary?: string }
): SimilarWorkKnowledgeRecord {
  const isVerified = opts?.verified !== false;
  return {
    recordId: `SYNTH:WORK:${id}`,
    category: 'SIMILAR_WORK',
    label: `Water Supply Pipeline Project ${id}`,
    sourceDocument: `Cert_${id}.pdf`,
    sourcePageOrRef: 'p.1',
    verificationStatus: isVerified ? 'VERIFIED' : 'UNVERIFIED',
    isVerified,
    validUpto: null,
    isExpired: false,
    relevantValue: valueCr,
    unit: 'Cr',
    projectId: id,
    projectName: `Bulk Water Supply Pipeline & Pumping Scheme ${id}`,
    client: 'State Water Supply Board',
    projectCategory: 'Bulk Water Supply Pipeline EPC',
    scopeTags: ['water', 'pipeline', 'pumping', 'civil'],
    contractValueCr: valueCr,
    entitySharePct: 100,
    entityShareValueCr: valueCr,
    executionValueCr: valueCr,
    omValueCr: opts?.omValueCr,
    completionYear: 2024,
    actualCompletionDate: '2024-06-15',
    isSubcontracted: false,
    issuingAuthorityRank: 'EXECUTIVE_ENGINEER',
    scopeSummary: opts?.scopeSummary || 'Bulk water supply pipeline EPC with pumping station',
  };
}

function cloneWithWorks(
  base: VerifiedCompanyKnowledgeBundle,
  works: SimilarWorkKnowledgeRecord[]
): VerifiedCompanyKnowledgeBundle {
  return {
    ...base,
    similarWorks: works,
  };
}

function makeClause415Criteria(): VerifiedEvidenceCriterion[] {
  return [
    {
      criterionId: 'CRIT_12',
      criterionType: 'FINANCIAL',
      parameterKey: 'similar_work_value',
      clauseNumber: '4.1.5',
      sourcePage: 59,
      summary: 'Similar water supply work experience requirement - 1 contract of 60% estimated cost',
      verbatimQuote: 'One contract of similar water supply work of Rs. 3,20,93,61,976.00 (60% of the estimated cost)',
      verificationStatus: 'VERIFIED',
      isVerified: true,
      extractedNumericValue: 3209361976,
      extractedUnit: 'INR',
      normalizedNumericValue: 3209361976,
      normalizedUnit: 'INR',
      alternativeGroupId: null,
    },
    {
      criterionId: 'CRIT_13',
      criterionType: 'FINANCIAL',
      parameterKey: 'similar_work_value',
      clauseNumber: '4.1.5',
      sourcePage: 59,
      summary: 'Similar water supply work experience requirement - 2 contracts of 35% estimated cost each',
      verbatimQuote: 'Or Two contracts of similar water supply work of Rs. 1,87,21,27,819.00 each (35% of the estimated cost)',
      verificationStatus: 'VERIFIED',
      isVerified: true,
      extractedNumericValue: 1872127819,
      extractedUnit: 'INR',
      normalizedNumericValue: 1872127819,
      normalizedUnit: 'INR',
      alternativeGroupId: null,
    },
    {
      criterionId: 'CRIT_14',
      criterionType: 'FINANCIAL',
      parameterKey: 'similar_work_value',
      clauseNumber: '4.1.5',
      sourcePage: 59,
      summary: 'Similar water supply work experience requirement - 3 contracts of 25% estimated cost each',
      verbatimQuote: 'Or Three contracts of similar water supply work of Rs. 1,33,72,34,157.00 each (25% of the estimated cost)',
      verificationStatus: 'VERIFIED',
      isVerified: true,
      extractedNumericValue: 1337234157,
      extractedUnit: 'INR',
      normalizedNumericValue: 1337234157,
      normalizedUnit: 'INR',
      alternativeGroupId: null,
    },
  ];
}

function main() {
  console.log('\n=== Phase D4.4.68 — Criteria Classification & Alternative-Group Accuracy Tests ===\n');

  const desire = defaultCompanyKnowledgeAdapter.retrieveVerifiedKnowledge('desire', { evaluationDate: '2026-12-17' });
  const vhp = defaultCompanyKnowledgeAdapter.retrieveVerifiedKnowledge('vhp', { evaluationDate: '2026-12-17' });

  runTest('1. CRIT_50 (Clause 2.4, p.105, Form-23 pipe supply GCC) never PASSes via SIMILAR_WORK', () => {
    const crit50: VerifiedEvidenceCriterion = {
      criterionId: 'CRIT_50',
      criterionType: 'TECHNICAL',
      clauseNumber: '2.4',
      sourcePage: 105,
      summary: 'Supply of pipes must adhere to Clause 2.4 of General Conditions of Contract Volume-I(B).',
      verbatimQuote:
        'Form-23(i) Assured Pipe Supply Declaration: Total number of days for supply of pipe shall be 60 days from the date of work order. Supply of pipes must adhere to Clause 2.4 of General Conditions of Contract Volume-I(B).',
      verificationStatus: 'VERIFIED',
      isVerified: true,
    };

    const spec = buildGenericTenderSpecFromVerifiedExtraction({
      tenderTitle: 'CRIT_50 Test',
      verifiedCriteria: [crit50],
    });
    assert.equal(spec.technicalRules.length, 0, 'CRIT_50 must not route to technical SIMILAR_WORK');
    assert.equal(spec.otherRules.length, 1);
    assert.equal(spec.otherRules[0].ruleKind, 'CHECKLIST_DOCUMENT');

    const report = evaluateGenericTender(spec, desire);
    const evaluated = report.sections.Others.find((i) => i.ruleId === 'CRIT_50')!;
    assert.equal(evaluated.status, 'CANNOT_CHECK');
    assert.equal(evaluated.readinessDomain, 'PROPOSAL_READINESS');
    assert.equal(evaluated.companyEvidenceRefs.length, 0);
  });

  runTest('2. CRIT_23 (Clause (xxiii), p.22, Approved Vendor List) never PASSes via Electrical Licence', () => {
    const crit23: VerifiedEvidenceCriterion = {
      criterionId: 'CRIT_23',
      criterionType: 'TECHNICAL',
      clauseNumber: '(xxiii)',
      sourcePage: 22,
      summary: 'Contractor must use the approved vendor list available on the GWSSB website.',
      verbatimQuote:
        '(xxiii) Contractor must use the approved vendor list available on the GWSSB website for mechanical and electrical items.',
      verificationStatus: 'VERIFIED',
      isVerified: true,
    };
    const genuineElecLic: VerifiedEvidenceCriterion = {
      criterionId: 'ELEC_LIC_REAL',
      criterionType: 'TECHNICAL',
      clauseNumber: '3.9',
      sourcePage: 56,
      summary: 'Bidder must hold a valid Electrical Contractor Licence.',
      verbatimQuote: 'Bidder must hold a valid Electrical Contractor Licence.',
      verificationStatus: 'VERIFIED',
      isVerified: true,
    };

    const spec = buildGenericTenderSpecFromVerifiedExtraction({
      tenderTitle: 'CRIT_23 Test',
      verifiedCriteria: [crit23, genuineElecLic],
    });
    const report = evaluateGenericTender(spec, desire);

    const evalCrit23 = report.sections.Others.find((i) => i.ruleId === 'CRIT_23')!;
    assert.equal(evalCrit23.status, 'INFO', 'Approved vendor list must be INFO, never Electrical Licence PASS');
    assert.equal(evalCrit23.companyEvidenceRefs.length, 0);

    // Genuine Electrical Contractor Licence still PASSes properly
    const evalLic = report.sections.Technical.find((i) => i.ruleId === 'ELEC_LIC_REAL')!;
    assert.equal(evalLic.status, 'PASS');
  });

  runTest('3-6. Clause 4.1.5 (CRIT_12/13/14) deterministic OR-group + all 7 boundary scenarios', () => {
    const spec = buildGenericTenderSpecFromVerifiedExtraction({
      tenderTitle: 'Clause 4.1.5 Boundary Test',
      verifiedCriteria: makeClause415Criteria(),
    });

    // Deterministic shared OR group synthesized even when alternativeGroupId was null
    assert.equal(spec.alternativeGroups.length, 1);
    assert.equal(spec.alternativeGroups[0].combinator, 'OR');
    assert.deepEqual(spec.alternativeGroups[0].memberRuleIds, ['CRIT_12', 'CRIT_13', 'CRIT_14']);
    const sharedGroupId = spec.alternativeGroups[0].groupId;
    assert.ok(spec.technicalRules.every((r) => r.alternativeGroupId === sharedGroupId));

    // Boundary A: Exactly 1 qualifying 60% project (>= 320.94 Cr) -> Group PASS
    const b1 = cloneWithWorks(desire, [makeSyntheticWork('P60', 325)]);
    const r1 = evaluateGenericTender(spec, b1);
    assert.equal(r1.sections.Technical.find((i) => i.ruleId === 'CRIT_12')!.status, 'PASS');
    assert.equal(r1.sections.Technical.find((i) => i.ruleId === 'CRIT_13')!.status, 'FAIL');
    assert.equal(r1.sections.Technical.find((i) => i.ruleId === 'CRIT_14')!.status, 'FAIL');
    assert.equal(r1.alternativeGroupResults[0].status, 'PASS');

    // Boundary B: Exactly 2 qualifying 35% projects (>= 187.22 Cr each) -> Group PASS
    const b2 = cloneWithWorks(desire, [makeSyntheticWork('P35_A', 190), makeSyntheticWork('P35_B', 195)]);
    const r2 = evaluateGenericTender(spec, b2);
    assert.equal(r2.sections.Technical.find((i) => i.ruleId === 'CRIT_12')!.status, 'FAIL');
    assert.equal(r2.sections.Technical.find((i) => i.ruleId === 'CRIT_13')!.status, 'PASS');
    assert.equal(r2.sections.Technical.find((i) => i.ruleId === 'CRIT_14')!.status, 'FAIL');
    assert.equal(r2.alternativeGroupResults[0].status, 'PASS');

    // Boundary C: Exactly 3 qualifying 25% projects (>= 133.73 Cr each) -> Group PASS
    const b3 = cloneWithWorks(desire, [
      makeSyntheticWork('P25_A', 135),
      makeSyntheticWork('P25_B', 140),
      makeSyntheticWork('P25_C', 145),
    ]);
    const r3 = evaluateGenericTender(spec, b3);
    assert.equal(r3.sections.Technical.find((i) => i.ruleId === 'CRIT_12')!.status, 'FAIL');
    assert.equal(r3.sections.Technical.find((i) => i.ruleId === 'CRIT_13')!.status, 'FAIL');
    assert.equal(r3.sections.Technical.find((i) => i.ruleId === 'CRIT_14')!.status, 'PASS');
    assert.equal(r3.alternativeGroupResults[0].status, 'PASS');

    // Boundary D: No qualifying alternative (actual Desire profile) -> Group FAIL (counted as 1 group FAIL, not 3 independent corporate failures)
    const r4 = evaluateGenericTender(spec, desire);
    assert.equal(r4.alternativeGroupResults[0].status, 'FAIL');
    assert.equal(r4.sections.Technical.length, 3, 'All 3 individual alternatives remain visible for auditability');

    // Boundary E: Project below threshold (2 projects of 180 Cr < 187.21 Cr; cannot aggregate 180+180 into 360 for 1x60%) -> Group FAIL
    const b5 = cloneWithWorks(desire, [makeSyntheticWork('LOW_A', 180), makeSyntheticWork('LOW_B', 180)]);
    const r5 = evaluateGenericTender(spec, b5);
    assert.equal(r5.sections.Technical.find((i) => i.ruleId === 'CRIT_12')!.status, 'FAIL');
    assert.equal(r5.sections.Technical.find((i) => i.ruleId === 'CRIT_13')!.status, 'FAIL');
    assert.equal(r5.sections.Technical.find((i) => i.ruleId === 'CRIT_14')!.status, 'FAIL');
    assert.equal(r5.alternativeGroupResults[0].status, 'FAIL');

    // Boundary F: Incomplete/unverified evidence on an alternative -> Group CANNOT_CHECK
    const unverifiedCriteria = makeClause415Criteria();
    unverifiedCriteria[2].isVerified = false;
    const specUnv = buildGenericTenderSpecFromVerifiedExtraction({
      tenderTitle: 'Clause 4.1.5 Incomplete Test',
      verifiedCriteria: unverifiedCriteria,
    });
    const r6 = evaluateGenericTender(specUnv, desire);
    assert.equal(r6.alternativeGroupResults[0].status, 'CANNOT_CHECK');

    // Boundary G: Multiple alternatives passing (3 projects of 350 Cr) -> Group PASS
    const b7 = cloneWithWorks(desire, [
      makeSyntheticWork('BIG_1', 350),
      makeSyntheticWork('BIG_2', 350),
      makeSyntheticWork('BIG_3', 350),
    ]);
    const r7 = evaluateGenericTender(spec, b7);
    assert.equal(r7.sections.Technical.find((i) => i.ruleId === 'CRIT_12')!.status, 'PASS');
    assert.equal(r7.sections.Technical.find((i) => i.ruleId === 'CRIT_13')!.status, 'PASS');
    assert.equal(r7.sections.Technical.find((i) => i.ruleId === 'CRIT_14')!.status, 'PASS');
    assert.equal(r7.alternativeGroupResults[0].status, 'PASS');
  });

  runTest('7-10. Deterministic recovery of Clause 3.8(g), Clause 4.2.8 Option 2 (Rs. 41.83 Cr), and Clause 4.1.6 Bid Capacity formula', () => {
    const pageTextMap: Record<number, string> = {
      57: '3.8 Joint Venture conditions continued on next page.',
      58: '(g) In case of Joint Venture technical strengths of all the members shall be grouped together for evaluation. Financial strengths of all the JV members will be considered proportionate to their financial stakes. Note: In case of Joint Venture, financial strengths of each of the JV members individually shall not be less than Minimum Qualifying Criteria worked out in proportionate to their financial stakes in the JV.',
      59: '4.1.6. AVAILABLE BID CAPACITY: The bidding capacity of any tender/ Bidder is required to be more than or equal to the estimated cost of the work i.e. ₹ 5,34,89,36,627.00 the bidder’s capacity shall be computed as shown below. Available Bid Capacity = [(A x N x 2) - B)] Where : A = Performance of the bidder for Maximum annual turnover in any one year during the last Five financial year, updated at the base year of inviting tender. B = Value of the existing commitments as on date of bid submission for works (complete or partial) to be completed in the next 1.5 Years (18 Months). The details shall be countersigned by the Executive Engineer or the equivalent officer.',
      60: 'N = Years prescribed for completion of the work for which bids are invited. (1.5 Years) i.e., N = 1.5 Note: (i) Turnover of previous year and cost of completed / executed similar nature of work/ O&M shall be given additional weightage of ten percent per year to bring them to current price level.',
      63: '4.2.7. OPERATION & MAINTENANCE: 4.2.8. The bidder shall have successfully completed operation & maintenance (for minimum 1 year after commissioning, inclusive of defect liability period), in single contract of similar nature amounting to Rs. 5,34,89,36,627.00 in last five (5) years. Or The bidder shall have successfully completed operation & maintenance for minimum 1 years in single contract of similar nature (as narrated above) amounting to Rs. 41,83,40,929.39 in last five (5) years from one month prior to last date of submission of bid. Note: The amount of works shown above means annual payout to the contractor for O&M work for one year of the project.',
    };

    const existingBeforeRecovery: ExtractedClauseItem[] = [
      {
        criterion_type: 'FINANCIAL',
        clause_number: '4.1.6',
        source_page: 59,
        verbatim_quote: 'The bidding capacity of any tender/ Bidder is required to be more than or equal to the estimated cost of the work i.e. ₹ 5,34,89,36,627.00',
        summary: 'Minimum Bid Capacity requirement',
        materiality: 'DISQUALIFYING',
        parameter_key: 'bid_capacity',
        extracted_numeric_value: 5348936627,
        extracted_unit: 'INR',
        measurement_conditions: 'Bid capacity >= estimated cost',
        confidence: 0.96,
      },
      {
        criterion_type: 'TECHNICAL',
        clause_number: '4.2.7',
        source_page: 63,
        verbatim_quote: 'The bidder shall have successfully completed operation & maintenance in single contract of similar nature amounting to Rs. 5,34,89,36,627.00',
        summary: 'O&M experience requirement (Option 1)',
        materiality: 'DISQUALIFYING',
        parameter_key: 'om_experience',
        extracted_numeric_value: 5348936627,
        extracted_unit: 'INR',
        confidence: 0.95,
      },
    ];

    const recovered = recoverMissingStructuredClausesFromPageText(pageTextMap, existingBeforeRecovery);

    // 7. Clause 3.8(g) recovered verbatim with exact page 58
    const cl38g = recovered.find((c) => c.source_page === 58 && c.parameter_key === 'jv_policy');
    assert.ok(cl38g, 'Clause 3.8(g) must be recovered from page 58');
    assert.equal(cl38g.clause_number, '3.8(g)');
    assert.ok(cl38g.verbatim_quote.includes('proportionate to their financial stakes'));

    // 8. Clause 4.2.8 Option 2 recovered with exact Rs. 41,83,40,929.39 threshold and shared OR group
    const omOpt1 = recovered.find((c) => c.source_page === 63 && c.extracted_numeric_value === 5348936627)!;
    const omOpt2 = recovered.find(
      (c) => c.source_page === 63 && Math.abs((c.extracted_numeric_value || 0) - 418340929.39) < 1
    );
    assert.ok(omOpt2, 'Clause 4.2.8 Option 2 (Rs. 41,83,40,929.39) must be recovered');
    assert.equal(omOpt2.parameter_key, 'om_experience');
    assert.ok(omOpt1.alternative_group_id && omOpt1.alternative_group_id === omOpt2.alternative_group_id);

    // 9. Clause 4.1.6 Bid Capacity enriched with complete formula, A, N=1.5, B, and 10% escalation note
    const bidCap = recovered.find((c) => c.parameter_key === 'bid_capacity')!;
    assert.ok(bidCap.measurement_conditions?.includes('Available Bid Capacity = [(A x N x 2) - B)]'));
    assert.ok(bidCap.measurement_conditions?.includes('N = 1.5'));
    assert.ok(bidCap.measurement_conditions?.includes('existing commitments'));
    assert.ok(bidCap.measurement_conditions?.includes('ten percent per year'));
    assert.equal(bidCap.extracted_numeric_value, 5348936627);

    // 10. Evaluate recovered criteria: Bid Capacity stays CANNOT_CHECK (never defaults B=0); O&M Option 2 never false-PASSes via turnover
    const verifiedRecovered: VerifiedEvidenceCriterion[] = recovered.map((c, idx) => ({
      criterionId: `REC_${idx + 1}`,
      criterionType: c.criterion_type,
      parameterKey: c.parameter_key ?? undefined,
      clauseNumber: c.clause_number ?? undefined,
      sourcePage: c.source_page,
      summary: c.summary,
      verbatimQuote: c.verbatim_quote,
      verificationStatus: 'VERIFIED',
      isVerified: true,
      extractedNumericValue: c.extracted_numeric_value,
      extractedUnit: c.extracted_unit,
      normalizedNumericValue: c.extracted_numeric_value,
      normalizedUnit: c.extracted_unit,
      alternativeGroupId: c.alternative_group_id ?? null,
    }));

    const spec = buildGenericTenderSpecFromVerifiedExtraction({
      tenderTitle: 'Recovered Criteria Eval Test',
      verifiedCriteria: verifiedRecovered,
    });
    const evalDesire = evaluateGenericTender(spec, desire);

    // Bid Capacity -> CANNOT_CHECK (missing B never defaulted to 0)
    const evalBidCap = evalDesire.sections.Financial.find((i) => i.clauseNumber === '4.1.6')!;
    assert.equal(evalBidCap.status, 'CANNOT_CHECK');

    // O&M Option 1 & Option 2 -> OR group exists; Option 2 never PASSes on Desire's annual turnover!
    assert.ok(spec.alternativeGroups.some((g) => g.memberRuleIds.length === 2));
    const evalOmOpt2 = evalDesire.sections.Technical.find((i) => i.title.includes('Option 2'))!;
    assert.notEqual(evalOmOpt2.status, 'PASS');

    // Missing O&M payout data on a company with zero omValueCr -> CANNOT_CHECK (never assumed PASS or FAIL)
    const noOmBundle = cloneWithWorks(desire, [makeSyntheticWork('NO_OM', 500, { scopeSummary: 'Civil building works only' })]);
    const evalNoOm = evaluateGenericTender(spec, noOmBundle);
    assert.equal(evalNoOm.sections.Technical.find((i) => i.title.includes('Option 2'))!.status, 'CANNOT_CHECK');

    // Explicit verified O&M annual payout >= 41.83 Cr -> Option 2 PASS -> O&M OR-group PASS!
    const withOmBundle = cloneWithWorks(desire, [
      makeSyntheticWork('OM_QUAL', 120, { omValueCr: 45.0, scopeSummary: 'Water Supply Comprehensive O&M' }),
    ]);
    const evalWithOm = evaluateGenericTender(spec, withOmBundle);
    assert.equal(evalWithOm.sections.Technical.find((i) => i.title.includes('Option 2'))!.status, 'PASS');
    assert.equal(evalWithOm.alternativeGroupResults[0].status, 'PASS');
  });

  runTest('11. D4.4.67 compatibility: Clause 3.8(g) does not break standalone INFO or Combined platform JV pooling', () => {
    const criteria: VerifiedEvidenceCriterion[] = [
      {
        criterionId: 'FIN_TO',
        criterionType: 'FINANCIAL',
        parameterKey: 'annual_turnover',
        clauseNumber: '4.1.1',
        sourcePage: 58,
        summary: 'Minimum average annual turnover Rs. 350 Cr over last 3 years.',
        verbatimQuote: 'Minimum average annual turnover Rs. 350 Cr over last 3 years.',
        verificationStatus: 'VERIFIED',
        isVerified: true,
        normalizedNumericValue: 350,
        normalizedUnit: 'Cr',
      },
      {
        criterionId: 'JV_38G',
        criterionType: 'OTHERS',
        parameterKey: 'jv_policy',
        clauseNumber: '3.8(g)',
        sourcePage: 58,
        summary: 'JV technical and financial evaluation rule: financial strengths considered proportionate to member financial stakes.',
        verbatimQuote:
          '(g) In case of Joint Venture technical strengths of all the members shall be grouped together for evaluation. Financial strengths of all the JV members will be considered proportionate to their financial stakes.',
        verificationStatus: 'VERIFIED',
        isVerified: true,
      },
    ];

    const spec = buildGenericTenderSpecFromVerifiedExtraction({
      tenderTitle: 'D4.4.67 + D4.4.68 Integration Test',
      verifiedCriteria: criteria,
    });
    const three = evaluateThreePerspectives(spec, desire, {
      partnerKnowledge: vhp,
      partnerRequestedId: vhp.companyId,
      partnerRequestedName: vhp.companyName,
    });

    // Standalone perspectives treat JV_38G as INFO (no false PASS/FAIL)
    assert.equal(three.desire.sections.Others[0].status, 'INFO');
    assert.equal(three.jv.sections.Others[0].status, 'INFO');

    // Combined still pools Desire + VHP using existing platform JV methodology (350 Cr avg turnover PASS!)
    assert.equal(three.combined.jvEvaluation.poolingPermitted, true);
    assert.equal(three.desire.sections.Financial[0].status, 'FAIL');
    assert.equal(three.combined.sections.Financial[0].status, 'PASS');
  });

  console.log(`\nSummary: ${passed}/${passed + failed} passed, ${failed} failed.\n`);
  if (failed > 0) process.exit(1);
}

main();
