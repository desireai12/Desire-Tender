/**
 * Phase D4.4.64 Regression Test Suite — Cross-Page Conflict False-Positive Corrections
 *
 * Verifies:
 *  1. 10-year O&M and 36-month DLP are separated (`om_experience` vs `defect_liability_period`) and do not conflict.
 *  2. Genuine contradictory O&M periods for the same requirement still trigger `CONFLICT_REQUIRES_HUMAN_REVIEW`.
 *  3. AA-class contractor registration is separated from digital-signature requirements (`digital_signature`).
 *  4. AA-class contractor registration is separated from portal registration (`e_procurement_portal`).
 *  5. Power of Attorney (`power_of_attorney`) is separated from portal / IT Act digital-certificate requirements.
 *  6. Repeated/identical POA clauses across pages (pp. 12 & 68) do not create a false conflict.
 *  7. Genuine contradictory POA requirements (different stamp-paper values or notarization polarity) still trigger review.
 *  8. Genuine same-parameter registration threshold/class conflicts remain detectable.
 *  9. Existing corrigendum precedence still works for both numeric and non-numeric clauses.
 * 10. All original criteria and page citations are preserved through reconciliation and conflict detection.
 */

import assert from 'node:assert/strict';
import {
  detectCrossPageConflicts,
  refineMisclassifiedParameterKey,
  type ConflictClauseInput,
} from '../apps/web/src/lib/new-eligibility/crossPageConflictDetector';
import {
  normalizeGranularParameterKey,
  reconcileClauses,
  type ExtractedClauseItem,
} from '../apps/web/src/lib/new-eligibility/geminiVisionClient';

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

function makeExtractedClause(overrides: Partial<ExtractedClauseItem>): ExtractedClauseItem {
  return {
    criterion_type: 'OTHERS',
    clause_number: '1.0',
    source_page: 1,
    verbatim_quote: 'Sample tender clause text.',
    summary: 'Sample tender clause summary.',
    materiality: 'MANDATORY',
    parameter_key: null,
    extracted_numeric_value: null,
    extracted_unit: null,
    confidence: 0.95,
    ...overrides,
  };
}

function toConflictInput(c: ExtractedClauseItem, idx: number): ConflictClauseInput {
  return {
    id: `CRIT_${idx + 1}`,
    criterionType: c.criterion_type,
    parameterKey: c.parameter_key,
    clauseNumber: c.clause_number,
    sourcePage: c.source_page,
    title: c.summary,
    summary: c.summary,
    verbatimQuote: c.verbatim_quote,
    extractedNumericValue: c.extracted_numeric_value,
    extractedUnit: c.extracted_unit,
    alternativeGroupId: c.alternative_group_id ?? null,
    isAddendum: /corrigendum|addendum|amendment/i.test(`${c.clause_number || ''} ${c.summary}`),
  };
}

function main() {
  console.log('\n=== Phase D4.4.64 — Cross-Page Conflict & Parameter Classification Tests ===\n');

  runTest('1. 10-year O&M and 36-month DLP are separated and do not conflict', () => {
    const omP1 = makeExtractedClause({
      clause_number: 'OTH-4',
      source_page: 1,
      parameter_key: 'om_experience',
      summary: 'Requirement for 10 years of comprehensive operation and maintenance',
      verbatim_quote: 'with 10 Years of Comprehensive O&M of entire scope of work',
      extracted_numeric_value: 10,
      extracted_unit: 'Years',
    });
    const omP5 = makeExtractedClause({
      clause_number: 'OTH-5',
      source_page: 5,
      parameter_key: 'om_experience',
      summary: 'Requirement for 10 years of comprehensive O&M',
      verbatim_quote: 'with 10 Years of Comprehensive O&M of entire scope of work.',
      extracted_numeric_value: 10,
      extracted_unit: 'Years',
    });
    const dlpP32 = makeExtractedClause({
      clause_number: '4.1(b)',
      source_page: 32,
      parameter_key: 'om_experience', // Misclassified by LLM
      summary: 'Defect liability period is 36 months from the certified date of completion.',
      verbatim_quote:
        'The defects liability period shall commence from the date of successful commissioning of work and will be 36 months from the certified date of completion of work',
      extracted_numeric_value: 36,
      extracted_unit: 'Months',
    });

    assert.equal(normalizeGranularParameterKey(omP1), 'om_experience');
    assert.equal(normalizeGranularParameterKey(omP5), 'om_experience');
    assert.equal(normalizeGranularParameterKey(dlpP32), 'defect_liability_period');

    const reconciled = reconcileClauses([], [omP1, omP5, dlpP32]);
    assert.equal(reconciled.length, 3);
    assert.equal(reconciled[2].parameter_key, 'defect_liability_period');

    // Works both after reconciliation AND when passed directly with raw misclassified key
    const reportReconciled = detectCrossPageConflicts(reconciled.map(toConflictInput));
    assert.equal(reportReconciled.hasUnresolvedConflicts, false);

    const reportDirect = detectCrossPageConflicts([omP1, omP5, dlpP32].map(toConflictInput));
    assert.equal(reportDirect.hasUnresolvedConflicts, false);
  });

  runTest('2. Different O&M periods for the same requirement still trigger a conflict', () => {
    const om10Years: ConflictClauseInput = {
      id: 'OM_1',
      criterionType: 'OTHERS',
      parameterKey: 'om_experience',
      clauseNumber: 'OTH-4',
      sourcePage: 1,
      summary: 'Requirement for 10 years of comprehensive O&M',
      verbatimQuote: 'with 10 Years of Comprehensive O&M of entire scope of work',
      extractedNumericValue: 10,
      extractedUnit: 'Years',
    };
    const om5Years: ConflictClauseInput = {
      id: 'OM_2',
      criterionType: 'OTHERS',
      parameterKey: 'om_experience',
      clauseNumber: '4.9',
      sourcePage: 44,
      summary: 'Requirement for 5 years of comprehensive O&M',
      verbatimQuote: 'The contractor shall perform 5 Years of Comprehensive O&M of the plant.',
      extractedNumericValue: 5,
      extractedUnit: 'Years',
    };

    const report = detectCrossPageConflicts([om10Years, om5Years]);
    assert.equal(report.hasUnresolvedConflicts, true);
    assert.equal(report.unresolvedConflicts.length, 1);
    assert.equal(report.unresolvedConflicts[0].parameterKey, 'om_experience');
    assert.equal(report.unresolvedConflicts[0].status, 'CONFLICT_REQUIRES_HUMAN_REVIEW');
    assert.equal(report.unresolvedConflicts[0].effectiveClause, null);
    assert.deepEqual(report.unresolvedConflicts[0].pages, [1, 44]);
  });

  runTest('3. AA-class contractor registration is separated from digital-signature requirements', () => {
    const regAA = makeExtractedClause({
      clause_number: '33',
      source_page: 10,
      parameter_key: 'contractor_registration',
      summary: "Contractor must hold 'AA' class registration in State Govt or equivalent.",
      verbatim_quote:
        'Scanned copy of contractor’s registration certificate (“AA” Class) in Govt. of Gujarat or equivalent.',
    });
    const dscClause = makeExtractedClause({
      clause_number: '1.2.5',
      source_page: 25,
      parameter_key: 'contractor_registration', // Misclassified by LLM
      summary: 'Requirement for digital signature on electronic documents.',
      verbatim_quote:
        'Any electronic documents, which contains encrypted message digest using hash algorithm and Tender public key is known as Digitally Signed Documents',
    });

    assert.equal(normalizeGranularParameterKey(regAA), 'contractor_registration');
    assert.equal(normalizeGranularParameterKey(dscClause), 'digital_signature');

    const report = detectCrossPageConflicts([regAA, dscClause].map(toConflictInput));
    assert.equal(report.hasUnresolvedConflicts, false);
  });

  runTest('4. AA-class registration is separated from portal registration', () => {
    const regProof = makeExtractedClause({
      clause_number: '2.3',
      source_page: 54,
      parameter_key: 'contractor_registration',
      summary: 'Requirement for contractor registration as AA class in Gujarat State or equivalent proof of application.',
      verbatim_quote:
        'A Certificate of registration as approved contractor of concerned State Government/ Railway/CPWD/ Government bodies. The applicant(s) shall submit proof of application made for registration for “AA” class in Gujarat State',
    });
    const portalReg = makeExtractedClause({
      clause_number: '1.7',
      source_page: 54,
      parameter_key: 'contractor_registration', // Misclassified by LLM
      summary: 'Mandatory registration with nproucre.com for digital signature and unique ID.',
      verbatim_quote:
        'The intending Bidder shall get himself registered with nproucre.com for obtaining his unique identification number and digital signature required for participating in the bid.',
    });

    assert.equal(normalizeGranularParameterKey(regProof), 'contractor_registration');
    assert.equal(normalizeGranularParameterKey(portalReg), 'e_procurement_portal');

    const report = detectCrossPageConflicts([regProof, portalReg].map(toConflictInput));
    assert.equal(report.hasUnresolvedConflicts, false);
  });

  runTest('5. POA is separated from portal and IT Act digital-certificate requirements', () => {
    const poa = makeExtractedClause({
      clause_number: '1.0',
      source_page: 12,
      parameter_key: 'power_of_attorney',
      summary: 'Power of attorney on Rs. 300/- non-judicial stamp paper is required if the bid is signed by someone other than the applicant.',
      verbatim_quote:
        'A power of attorney on Rs. 300/- Non Judicial stamp paper of appropriate value duly notarized, if power is delegated for signing the bid to other persons by applicant. (Scanned Copy).',
    });
    const portalAndDsc = makeExtractedClause({
      clause_number: '1.0',
      source_page: 12,
      parameter_key: 'power_of_attorney', // Misclassified by LLM
      summary: 'Bidders must register on the portal and possess a valid Digital Certificate as per the IT Act-2000.',
      verbatim_quote:
        'Bidders, who wish to participate in this tender, will have to register on www.gwssb.nprocure.com. Further, Bidders who wish to participate in online tenders will have to procure Digital Certificate as per Information Technology Act-2000',
    });
    const pureDsc = makeExtractedClause({
      clause_number: '1.1',
      source_page: 13,
      parameter_key: 'power_of_attorney', // Misclassified by LLM
      summary: 'Valid Digital Signature Certificate as per IT Act-2000 required.',
      verbatim_quote: 'Bidders must possess a valid Class-3 Digital Signature Certificate as per Information Technology Act-2000.',
    });

    assert.equal(normalizeGranularParameterKey(poa), 'power_of_attorney');
    assert.equal(normalizeGranularParameterKey(portalAndDsc), 'e_procurement_portal');
    assert.equal(normalizeGranularParameterKey(pureDsc), 'digital_signature');

    const report = detectCrossPageConflicts([poa, portalAndDsc, pureDsc].map(toConflictInput));
    assert.equal(report.hasUnresolvedConflicts, false);
  });

  runTest('6. Identical POA clauses across pages (pp. 12 & 68) do not create a false conflict', () => {
    const poaP12: ConflictClauseInput = {
      id: 'CRIT_45',
      criterionType: 'OTHERS',
      parameterKey: 'power_of_attorney',
      clauseNumber: '1.0',
      sourcePage: 12,
      summary:
        'Power of attorney on Rs. 300/- non-judicial stamp paper is required if the bid is signed by someone other than the applicant.',
      verbatimQuote:
        'A power of attorney on Rs. 300/- Non Judicial stamp paper of appropriate value duly notarized, if power is delegated for signing the bid to other persons by applicant. (Scanned Copy).',
    };
    const poaP68: ConflictClauseInput = {
      id: 'CRIT_71',
      criterionType: 'OTHERS',
      parameterKey: 'power_of_attorney',
      clauseNumber: 'OTH-44',
      sourcePage: 68,
      summary: 'Power of Attorney requirement for bid signing.',
      verbatimQuote:
        'Power of attorney on Rs. 300/-Non Judicial stamp paper duly notarised, if power is delegated for signing the bid to other persons by applicant.',
    };

    const report = detectCrossPageConflicts([poaP12, poaP68]);
    assert.equal(report.hasUnresolvedConflicts, false);
    assert.equal(report.unresolvedConflicts.length, 0);
  });

  runTest('7. Genuine contradictory POA requirements still trigger review', () => {
    const poa300: ConflictClauseInput = {
      id: 'POA_1',
      criterionType: 'OTHERS',
      parameterKey: 'power_of_attorney',
      clauseNumber: '1.0',
      sourcePage: 12,
      summary: 'Power of attorney on Rs. 300/- non-judicial stamp paper duly notarized.',
      verbatimQuote: 'A power of attorney on Rs. 300/- Non Judicial stamp paper duly notarized.',
    };
    const poa500: ConflictClauseInput = {
      id: 'POA_2',
      criterionType: 'OTHERS',
      parameterKey: 'power_of_attorney',
      clauseNumber: '12.4',
      sourcePage: 68,
      summary: 'Power of attorney on Rs. 500/- non-judicial stamp paper duly notarized.',
      verbatimQuote: 'Power of attorney on Rs. 500/- Non Judicial stamp paper duly notarized.',
    };
    const poaGeneric: ConflictClauseInput = {
      id: 'POA_GENERIC',
      criterionType: 'OTHERS',
      parameterKey: 'power_of_attorney',
      clauseNumber: '1.2',
      sourcePage: 5,
      summary: 'Power of Attorney required for authorized signatory.',
      verbatimQuote: 'Power of Attorney must be submitted for authorized signatory.',
    };

    // Even when a generic POA clause appears first, Rs. 300 vs Rs. 500 must still flag a genuine conflict
    const report = detectCrossPageConflicts([poaGeneric, poa300, poa500]);
    assert.equal(report.hasUnresolvedConflicts, true);
    assert.equal(report.unresolvedConflicts.length, 1);
    assert.equal(report.unresolvedConflicts[0].parameterKey, 'power_of_attorney');
    assert.equal(report.unresolvedConflicts[0].status, 'CONFLICT_REQUIRES_HUMAN_REVIEW');
    assert.equal(report.unresolvedConflicts[0].effectiveClause, null);
  });

  runTest('8. Genuine same-parameter registration threshold/class conflicts remain detectable', () => {
    // 8a. Conflicting registration classes (Class AA vs Class B) even with a generic clause present
    const regGeneric: ConflictClauseInput = {
      id: 'REG_GEN',
      criterionType: 'TECHNICAL',
      parameterKey: 'contractor_registration',
      clauseNumber: '1.0(i)',
      sourcePage: 19,
      summary: 'Contractor must submit registration certificate from relevant state/government bodies.',
      verbatimQuote: 'The concerned Contractor shall submit the certificate of registration.',
    };
    const regAA: ConflictClauseInput = {
      id: 'REG_AA',
      criterionType: 'OTHERS',
      parameterKey: 'contractor_registration',
      clauseNumber: '33',
      sourcePage: 10,
      summary: 'Contractor must hold AA class registration.',
      verbatimQuote: 'Scanned copy of contractor’s registration certificate (“AA” Class).',
    };
    const regB: ConflictClauseInput = {
      id: 'REG_B',
      criterionType: 'OTHERS',
      parameterKey: 'contractor_registration',
      clauseNumber: '52',
      sourcePage: 68,
      summary: 'Contractor must hold Class-B registration.',
      verbatimQuote: 'Certificate of registration as approved contractor in Class-B.',
    };

    const classConflict = detectCrossPageConflicts([regGeneric, regAA, regB]);
    assert.equal(classConflict.hasUnresolvedConflicts, true);
    assert.equal(classConflict.unresolvedConflicts[0].parameterKey, 'contractor_registration');
    assert.equal(classConflict.unresolvedConflicts[0].status, 'CONFLICT_REQUIRES_HUMAN_REVIEW');

    // 8b. Conflicting numeric registration thresholds
    const numReg1: ConflictClauseInput = {
      id: 'REG_NUM_1',
      criterionType: 'TECHNICAL',
      parameterKey: 'contractor_registration',
      clauseNumber: '2.1',
      sourcePage: 10,
      summary: 'Contractor registration limit at least Rs. 50 Cr.',
      verbatimQuote: 'Contractor registration limit of at least Rs. 50 Cr.',
      extractedNumericValue: 50,
      extractedUnit: 'Cr',
    };
    const numReg2: ConflictClauseInput = {
      id: 'REG_NUM_2',
      criterionType: 'TECHNICAL',
      parameterKey: 'contractor_registration',
      clauseNumber: '2.9',
      sourcePage: 68,
      summary: 'Contractor registration limit at least Rs. 100 Cr.',
      verbatimQuote: 'Contractor registration limit of at least Rs. 100 Cr.',
      extractedNumericValue: 100,
      extractedUnit: 'Cr',
    };
    const numConflict = detectCrossPageConflicts([numReg1, numReg2]);
    assert.equal(numConflict.hasUnresolvedConflicts, true);
    assert.equal(numConflict.unresolvedConflicts[0].parameterKey, 'contractor_registration');
  });

  runTest('9. Existing corrigendum precedence still works', () => {
    // 9a. Numeric O&M corrigendum override
    const baseOm: ConflictClauseInput = {
      id: 'OM_BASE',
      criterionType: 'OTHERS',
      parameterKey: 'om_experience',
      clauseNumber: 'OTH-4',
      sourcePage: 1,
      summary: '10 years comprehensive O&M.',
      verbatimQuote: 'with 10 Years of Comprehensive O&M.',
      extractedNumericValue: 10,
      extractedUnit: 'Years',
    };
    const corrOm: ConflictClauseInput = {
      id: 'OM_CORR',
      criterionType: 'OTHERS',
      parameterKey: 'om_experience',
      clauseNumber: 'Corrigendum-1',
      sourcePage: 112,
      summary: 'Corrigendum amends O&M period to 5 years.',
      verbatimQuote: 'Corrigendum-1: Comprehensive O&M period revised to 5 Years.',
      extractedNumericValue: 5,
      extractedUnit: 'Years',
      isAddendum: true,
      corrigendumSequence: 1,
    };

    const omCorrReport = detectCrossPageConflicts([baseOm, corrOm]);
    assert.equal(omCorrReport.hasUnresolvedConflicts, false);
    assert.equal(omCorrReport.corrigendumOverrides.length, 1);
    assert.equal(omCorrReport.corrigendumOverrides[0].effectiveClause?.id, 'OM_CORR');
    assert.equal(omCorrReport.corrigendumOverrides[0].supersededClauses.length, 1);
    assert.equal(omCorrReport.corrigendumOverrides[0].supersededClauses[0].id, 'OM_BASE');

    // 9b. Non-numeric POA corrigendum override (Rs. 300 superseded by Corrigendum Rs. 500)
    const basePoa: ConflictClauseInput = {
      id: 'POA_BASE',
      criterionType: 'OTHERS',
      parameterKey: 'power_of_attorney',
      clauseNumber: '1.0',
      sourcePage: 12,
      summary: 'Power of attorney on Rs. 300/- non-judicial stamp paper duly notarized.',
      verbatimQuote: 'Power of attorney on Rs. 300/- Non Judicial stamp paper duly notarized.',
    };
    const corrPoa: ConflictClauseInput = {
      id: 'POA_CORR',
      criterionType: 'OTHERS',
      parameterKey: 'power_of_attorney',
      clauseNumber: 'Corrigendum-2',
      sourcePage: 115,
      summary: 'Corrigendum: Power of attorney on Rs. 500/- non-judicial stamp paper duly notarized.',
      verbatimQuote: 'Corrigendum-2: Power of attorney shall be on Rs. 500/- Non Judicial stamp paper duly notarized.',
      isAddendum: true,
      corrigendumSequence: 2,
    };

    const poaCorrReport = detectCrossPageConflicts([basePoa, corrPoa]);
    assert.equal(poaCorrReport.hasUnresolvedConflicts, false);
    assert.equal(poaCorrReport.corrigendumOverrides.length, 1);
    assert.equal(poaCorrReport.corrigendumOverrides[0].effectiveClause?.id, 'POA_CORR');
    assert.equal(poaCorrReport.corrigendumOverrides[0].supersededClauses[0].id, 'POA_BASE');
  });

  runTest('10. Full 13-clause replay preserves all original criteria, page citations, and produces zero false conflicts', () => {
    const rawClauses: ExtractedClauseItem[] = [
      // O&M + DLP group (pp. 1, 5, 32)
      makeExtractedClause({
        clause_number: 'OTH-4',
        source_page: 1,
        parameter_key: 'om_experience',
        summary: 'Requirement for 10 years of comprehensive operation and maintenance',
        verbatim_quote: 'with 10 Years of Comprehensive O&M of entire scope of work',
        extracted_numeric_value: 10,
        extracted_unit: 'Years',
      }),
      makeExtractedClause({
        clause_number: 'OTH-5',
        source_page: 5,
        parameter_key: 'om_experience',
        summary: 'Requirement for 10 years of comprehensive O&M',
        verbatim_quote: 'with 10 Years of Comprehensive O&M of entire scope of work.',
        extracted_numeric_value: 10,
        extracted_unit: 'Years',
      }),
      makeExtractedClause({
        clause_number: '4.1(b)',
        source_page: 32,
        parameter_key: 'om_experience',
        summary: 'Defect liability period is 36 months from the certified date of completion.',
        verbatim_quote:
          'The defects liability period shall commence from the date of successful commissioning of work and will be 36 months from the certified date of completion of work',
        extracted_numeric_value: 36,
        extracted_unit: 'Months',
      }),
      // Contractor registration + DSC + Portal group (pp. 10, 19, 25, 50, 54x2, 68)
      makeExtractedClause({
        clause_number: '33',
        source_page: 10,
        parameter_key: 'contractor_registration',
        summary: "Contractor must hold 'AA' class registration in Govt. of Gujarat (R&B/WRD/GWSSB) or equivalent.",
        verbatim_quote:
          'Scanned copy of contractor’s registration certificate (“AA” Class) in Govt. of Gujarat (R&B/WRD/GWSSB) and equivalent.',
      }),
      makeExtractedClause({
        criterion_type: 'TECHNICAL',
        clause_number: '1.0(i)',
        source_page: 19,
        parameter_key: 'contractor_registration',
        summary: 'Contractor must submit registration certificate from relevant state/government bodies.',
        verbatim_quote:
          'The concerned Contractor shall submit the certificate of registration as in concerned State/ Government bodies/ Authority along with the tender.',
      }),
      makeExtractedClause({
        clause_number: '1.2.5',
        source_page: 25,
        parameter_key: 'contractor_registration',
        summary: 'Requirement for digital signature on electronic documents.',
        verbatim_quote:
          'Any electronic documents, which contains encrypted message digest using hash algorithm and Tender public key is known as Digitally Signed Documents',
      }),
      makeExtractedClause({
        criterion_type: 'TECHNICAL',
        clause_number: '44.1',
        source_page: 50,
        parameter_key: 'contractor_registration',
        summary: 'Contractor must be well established and registered in the required class.',
        verbatim_quote:
          'The applicant in the same name and style shall be a well established Civil/Mechanical/Electrical Engineering Contractor and shall have Registration in the required class for the work.',
      }),
      makeExtractedClause({
        clause_number: '1.7',
        source_page: 54,
        parameter_key: 'contractor_registration',
        summary: 'Mandatory registration with nproucre.com for digital signature and unique ID.',
        verbatim_quote:
          'The intending Bidder shall get himself registered with nproucre.com for obtaining his unique identification number and digital signature required for participating in the bid.',
      }),
      makeExtractedClause({
        clause_number: '2.3',
        source_page: 54,
        parameter_key: 'contractor_registration',
        summary: 'Requirement for contractor registration as AA class in Gujarat State or equivalent proof of application.',
        verbatim_quote:
          'A Certificate of registration as approved contractor of concerned State Government/ Railway/CPWD/ Government bodies. The applicant(s) shall submit proof of application made for registration for “AA” class in Gujarat State',
      }),
      makeExtractedClause({
        clause_number: 'OTH-45',
        source_page: 68,
        parameter_key: 'contractor_registration',
        summary: 'Contractor registration requirement for AA class in Gujarat.',
        verbatim_quote:
          'Certificate of registration as approved contractor of concerned State Government/ Railway/ CPWD/ Government bodies. The applicant(s) shall submit proof of application made for registration for “AA” class in Gujarat State',
      }),
      // Power of Attorney + Portal/IT Act group (pp. 12x2, 68)
      makeExtractedClause({
        clause_number: '1.0',
        source_page: 12,
        parameter_key: 'power_of_attorney',
        summary:
          'Power of attorney on Rs. 300/- non-judicial stamp paper is required if the bid is signed by someone other than the applicant.',
        verbatim_quote:
          'A power of attorney on Rs. 300/- Non Judicial stamp paper of appropriate value duly notarized, if power is delegated for signing the bid to other persons by applicant. (Scanned Copy).',
      }),
      makeExtractedClause({
        clause_number: '1.0',
        source_page: 12,
        parameter_key: 'power_of_attorney',
        summary: 'Bidders must register on the portal and possess a valid Digital Certificate as per the IT Act-2000.',
        verbatim_quote:
          'Bidders, who wish to participate in this tender, will have to register on www.gwssb.nprocure.com. Further, Bidders who wish to participate in online tenders will have to procure Digital Certificate as per Information Technology Act-2000',
      }),
      makeExtractedClause({
        clause_number: 'OTH-44',
        source_page: 68,
        parameter_key: 'power_of_attorney',
        summary: 'Power of Attorney requirement for bid signing.',
        verbatim_quote:
          'Power of attorney on Rs. 300/-Non Judicial stamp paper duly notarised, if power is delegated for signing the bid to other persons by applicant.',
      }),
    ];

    const reconciled = reconcileClauses([], rawClauses);
    // All 13 distinct clauses preserved (none discarded)
    assert.equal(reconciled.length, 13);

    // Every original page citation preserved
    const preservedPages = Array.from(new Set(reconciled.map((c) => c.source_page))).sort((a, b) => a - b);
    assert.deepEqual(preservedPages, [1, 5, 10, 12, 19, 25, 32, 50, 54, 68]);

    // Verify exact corrected parameter keys
    const byKey = (key: string) => reconciled.filter((c) => c.parameter_key === key);
    assert.deepEqual(byKey('om_experience').map((c) => c.source_page), [1, 5]);
    assert.deepEqual(byKey('defect_liability_period').map((c) => c.source_page), [32]);
    assert.deepEqual(byKey('contractor_registration').map((c) => c.source_page), [10, 19, 50, 54, 68]);
    assert.deepEqual(byKey('digital_signature').map((c) => c.source_page), [25]);
    assert.deepEqual(byKey('e_procurement_portal').map((c) => c.source_page).sort((a, b) => a - b), [12, 54]);
    assert.deepEqual(byKey('power_of_attorney').map((c) => c.source_page), [12, 68]);

    // Zero unresolved conflicts across the entire 13-clause set
    const conflictReport = detectCrossPageConflicts(reconciled.map(toConflictInput));
    assert.equal(conflictReport.hasUnresolvedConflicts, false);
    assert.equal(conflictReport.unresolvedConflicts.length, 0);

    // Custom unrelated keys remain untouched
    assert.equal(
      refineMisclassifiedParameterKey({
        parameterKey: 'custom_scada_rtu_spec',
        summary: 'SCADA RTU specification',
        verbatimQuote: 'SCADA RTU shall support Modbus.',
      }),
      'custom_scada_rtu_spec'
    );
  });

  console.log(`\nSummary: ${passed}/${passed + failed} passed, ${failed} failed.\n`);
  if (failed > 0) process.exit(1);
}

main();
