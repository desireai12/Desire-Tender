/**
 * Phase D4.4.55 — Joint Venture Policy Detection & Verification Suite
 *
 * Verifies:
 *  1. Audited Clause 34 (p.46) + Clause 3.8(g) (p.58) detect PERMITTED with maxMembers=3,
 *     leadMinFinancialSharePct=0.60, partnerMinFinancialSharePct=0.15,
 *     financialProportionateRule=true (WEIGHTED_SUM), physicalFulfillmentRule=ANY_ONE_MEMBER_INDIVIDUALLY,
 *     and sourcePages=[46, 58].
 *  2. Explicit JV prohibition detects PROHIBITED and blocks partner credential pooling.
 *  3. Incidental JV mentions (blacklisting, "if applicable", guarantees) remain NOT_SPECIFIED
 *     (never infer PERMITTED merely because "JV" or "consortium" appears).
 *  4. Conflicting base-tender JV clauses (PROHIBITED vs PERMITTED) fail closed and block pooling.
 *  5. Corrigendum precedence: corrigendum supersedes base-tender JV policy cleanly.
 *  6. Default Desire Alone mode when no JV partner is selected: zero automatic partner selection
 *     or credential pooling even when tender permits JV.
 *  7. Standalone criteria are not misclassified as JV requirements, and conditional JV clauses
 *     do not cause false FAIL on a standalone bid.
 */

import assert from 'node:assert/strict';
import {
  buildGenericTenderSpecFromVerifiedExtraction,
  evaluateGenericTender,
  parseJvPolicyFromVerifiedCriteria,
  type VerifiedEvidenceCriterion,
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

function mkCrit(
  overrides: Partial<VerifiedEvidenceCriterion> & {
    criterionId: string;
    criterionType: 'FINANCIAL' | 'TECHNICAL' | 'OTHERS';
    sourcePage: number;
    summary: string;
    verbatimQuote: string;
  }
): VerifiedEvidenceCriterion {
  return {
    parameterKey: overrides.parameterKey || 'jv_policy',
    clauseNumber: overrides.clauseNumber || overrides.criterionId,
    isVerified: true,
    verificationStatus: 'VERIFIED',
    ...overrides,
  };
}

function main() {
  console.log('\n=== Phase D4.4.55 — Joint Venture Policy Detection & Verification Suite ===\n');

  const clause34Page46 = mkCrit({
    criterionId: 'JV_34',
    criterionType: 'OTHERS',
    clauseNumber: '34(a)',
    sourcePage: 46,
    summary: 'Joint Venture Consortium allowed up to maximum three members (lead >= 60%, other >= 15%)',
    verbatimQuote:
      '34 JOINT VENTURE CONSORTIUM (JV): Joint venture consortium of Maximum Three firms / members / companies, as partners shall be allowed for the works. (a) A Joint venture agreement must be submitted along with the documents in which minimum share of lead member shall have to be 60% and share of other members, individually shall not be less than 15%.',
  });

  const clause38gPage58 = mkCrit({
    criterionId: 'JV_3_8_G',
    criterionType: 'OTHERS',
    clauseNumber: '3.8(g)',
    sourcePage: 58,
    summary: 'JV financial strength proportionate to stakes; physical criteria fulfilled individually by either member',
    verbatimQuote:
      '(g) In case of Joint Venture technical strengths of all the members shall be grouped together for evaluation. Financial strengths of all the JV members will be considered proportionate to their financial stakes. In case of Joint Venture, financial strengths of each of the JV members individually shall not be less than Minimum Qualifying Criteria worked out in proportionate to their financial stakes in the JV. In case of physical criteria, either of the JV members shall individually fulfil minimum qualifying criteria as mention in clause no. 4.2 Physical Criteria.',
  });

  runTest('1. Audited Clause 34 (p.46) + Clause 3.8(g) (p.58) detect PERMITTED with all exact JV rules & pages', () => {
    const policy = parseJvPolicyFromVerifiedCriteria([clause34Page46, clause38gPage58]);
    assert.equal(policy.status, 'PERMITTED');
    assert.equal(policy.maxMembers, 3, 'Maximum 3 members extracted from "Maximum Three firms / members"');
    assert.equal(policy.leadMinFinancialSharePct, 0.6, 'Lead member min share = 60%');
    assert.equal(policy.partnerMinFinancialSharePct, 0.15, 'Other member min share = 15%');
    assert.equal(policy.financialProportionateRule, true, 'Financial proportionate rule detected');
    assert.equal(policy.financialFormula, 'WEIGHTED_SUM');
    assert.equal(policy.physicalFulfillmentRule, 'ANY_ONE_MEMBER_INDIVIDUALLY', 'Physical criteria fulfilled individually by any one member');
    assert.deepEqual(policy.sourcePages, [46, 58], 'Both source pages [46, 58] preserved');
    assert.equal(policy.sourcePage, 46);
  });

  runTest('2. Explicit JV prohibition detects PROHIBITED and blocks partner credential pooling', () => {
    const prohibitedCrit = mkCrit({
      criterionId: 'JV_BAN',
      criterionType: 'OTHERS',
      clauseNumber: '2.5',
      sourcePage: 25,
      summary: 'Joint Venture is not allowed for this tender',
      verbatimQuote: 'Joint Venture / Consortium is strictly not allowed for this work.',
    });
    const policy = parseJvPolicyFromVerifiedCriteria([prohibitedCrit]);
    assert.equal(policy.status, 'PROHIBITED');
    assert.equal(policy.financialFormula, 'LEAD_ONLY');
    assert.equal(policy.technicalFormula, 'LEAD_ONLY');
    assert.equal(policy.sourcePage, 25);

    // Verify evaluator blocks pooling even when partner is passed
    const desire = defaultCompanyKnowledgeAdapter.retrieveVerifiedKnowledge('desire', { evaluationDate: '2026-12-15' });
    const vhp = defaultCompanyKnowledgeAdapter.retrieveVerifiedKnowledge('vhp', { evaluationDate: '2026-12-15' });
    const spec = buildGenericTenderSpecFromVerifiedExtraction({
      tenderTitle: 'JV Prohibited Tender',
      verifiedCriteria: [prohibitedCrit],
    });
    const report = evaluateGenericTender(spec, desire, { partnerKnowledge: vhp });
    assert.equal(report.jvEvaluation.policyStatus, 'PROHIBITED');
    assert.equal(report.jvEvaluation.poolingPermitted, false);
  });

  runTest('3. Incidental JV mentions (blacklisting, "if applicable", no policy) remain NOT_SPECIFIED', () => {
    const incidental = [
      mkCrit({
        criterionId: 'INC_1',
        criterionType: 'OTHERS',
        sourcePage: 21,
        parameterKey: 'blacklisting',
        summary: 'Bidder (individual or any member in case of JV) shall not be blacklisted',
        verbatimQuote: 'Bidder (individual or any member in case of JV/ consortium) shall not have suffered bankruptcy or blacklisting.',
      }),
      mkCrit({
        criterionId: 'INC_2',
        criterionType: 'OTHERS',
        sourcePage: 58,
        parameterKey: 'guarantees',
        summary: 'All guarantees shall be in the name of the JV if applicable',
        verbatimQuote: 'All guarantees shall be in the name of the joint venture if the bid is submitted in the form of a joint venture.',
      }),
      mkCrit({
        criterionId: 'INC_3',
        criterionType: 'OTHERS',
        sourcePage: 74,
        parameterKey: 'jv_details',
        summary: 'Requirement to provide JV details if applicable.',
        verbatimQuote: 'Provide JV details if applicable.',
      }),
    ];
    const policy = parseJvPolicyFromVerifiedCriteria(incidental);
    assert.equal(policy.status, 'NOT_SPECIFIED', 'Incidental mentions must NEVER infer PERMITTED');
    assert.equal(policy.financialFormula, 'FORMULA_NOT_SPECIFIED');
    assert.equal(policy.technicalFormula, 'FORMULA_NOT_SPECIFIED');

    // Empty criteria also returns NOT_SPECIFIED
    assert.equal(parseJvPolicyFromVerifiedCriteria([]).status, 'NOT_SPECIFIED');
  });

  runTest('4. Conflicting base-tender JV clauses (PROHIBITED vs PERMITTED) fail closed and block pooling', () => {
    const baseProhibit = mkCrit({
      criterionId: 'JV_CONFLICT_BAN',
      criterionType: 'OTHERS',
      clauseNumber: '1.4',
      sourcePage: 10,
      summary: 'Joint venture is prohibited',
      verbatimQuote: 'Joint Venture is prohibited for this bid.',
    });
    const policy = parseJvPolicyFromVerifiedCriteria([baseProhibit, clause34Page46]);
    assert.equal(policy.status, 'PROHIBITED', 'Conflicting base clauses must fail closed');
    assert.equal(policy.hasConflictingPolicy, true);
    assert.deepEqual(policy.sourcePages, [10, 46]);
    assert.equal(policy.financialFormula, 'LEAD_ONLY');
  });

  runTest('5. Corrigendum precedence: corrigendum supersedes conflicting base-tender JV policy', () => {
    const baseProhibit = mkCrit({
      criterionId: 'JV_BASE_BAN',
      criterionType: 'OTHERS',
      clauseNumber: '1.4',
      sourcePage: 10,
      summary: 'Joint venture is not permitted',
      verbatimQuote: 'Joint Venture is not permitted.',
    });
    const corrigendumPermit = mkCrit({
      criterionId: 'JV_CORR_PERMIT',
      criterionType: 'OTHERS',
      clauseNumber: 'Corrigendum-1 Clause 34',
      sourcePage: 115,
      summary: 'Corrigendum-1: Joint Venture is allowed up to max 3 members (lead >= 60%, other >= 15%)',
      verbatimQuote:
        'Corrigendum-1: Joint venture consortium of maximum 3 members shall be allowed; minimum share of lead member 60%, other members 15%.',
    });

    const policyPermitted = parseJvPolicyFromVerifiedCriteria([baseProhibit, corrigendumPermit]);
    assert.equal(policyPermitted.status, 'PERMITTED', 'Corrigendum PERMITTED supersedes base PROHIBITED');
    assert.equal(policyPermitted.maxMembers, 3);
    assert.equal(policyPermitted.leadMinFinancialSharePct, 0.6);
    assert.equal(policyPermitted.partnerMinFinancialSharePct, 0.15);

    const corrigendumBan = mkCrit({
      criterionId: 'JV_CORR_BAN',
      criterionType: 'OTHERS',
      clauseNumber: 'Addendum-2 Clause 34',
      sourcePage: 120,
      summary: 'Addendum-2: Joint Venture is prohibited',
      verbatimQuote: 'Addendum-2: Joint Venture / Consortium is prohibited for this tender.',
    });
    const policyBanned = parseJvPolicyFromVerifiedCriteria([clause34Page46, corrigendumBan]);
    assert.equal(policyBanned.status, 'PROHIBITED', 'Corrigendum PROHIBITED supersedes base PERMITTED');
  });

  runTest('6. Default Desire Alone mode when no JV partner selected (no auto partner selection or pooling)', () => {
    const desire = defaultCompanyKnowledgeAdapter.retrieveVerifiedKnowledge('desire', { evaluationDate: '2026-12-15' });
    const turnoverCrit = mkCrit({
      criterionId: 'FIN_TO',
      criterionType: 'FINANCIAL',
      parameterKey: 'annual_turnover',
      clauseNumber: '4.1.1',
      sourcePage: 58,
      summary: 'Minimum annual financial turnover of Rs. 267.45 Cr',
      verbatimQuote: 'Minimum annual financial turnover Rs. 267.45 Cr.',
      extractedNumericValue: 267.45,
      extractedUnit: 'Cr',
      normalizedNumericValue: 267.45,
      normalizedUnit: 'Cr',
    });
    const spec = buildGenericTenderSpecFromVerifiedExtraction({
      tenderTitle: 'JV Permitted Standalone Default Test',
      verifiedCriteria: [turnoverCrit, clause34Page46, clause38gPage58],
    });
    const report = evaluateGenericTender(spec, desire);

    assert.equal(report.evaluationMode, 'DESIRE_ALONE', 'Defaults strictly to DESIRE_ALONE');
    assert.equal(report.evaluatedEntities.partnerCompanyId, null, 'No automatic JV partner selected');
    assert.equal(report.jvEvaluation.policyStatus, 'PERMITTED');
    assert.equal(report.jvEvaluation.partnerRequested, false);
    assert.equal(report.jvEvaluation.poolingPermitted, false, 'No pooling when no partner selected');
    // Standalone turnover passes cleanly and JV clauses do not cause false FAIL on standalone bid
    assert.equal(report.sections.Financial.find((c) => c.ruleId === 'FIN_TO')?.status, 'PASS');
    assert.ok(
      report.sections.Others.every((c) => c.status !== 'FAIL'),
      'JV clauses must not produce false FAIL on a standalone bid'
    );
  });

  console.log(`\nSummary: ${passed}/${passed + failed} passed, ${failed} failed.\n`);
  if (failed > 0) process.exit(1);
}

main();
