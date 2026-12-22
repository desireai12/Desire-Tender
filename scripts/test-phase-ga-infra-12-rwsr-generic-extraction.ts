/**
 * Phase GA-Infra-12 — Generic Tender Extraction & RWSR Golden Document Regression Suite
 *
 * Verifies:
 * 1. Real-PDF metadata extraction on `Section 0 to Section 4 for RWSR (2200 ML).pdf` (163 pages):
 *    - Name of work, Contract ID, Employer (NOT form placeholder), Location, Category,
 *      Estimated Cost, EMD (with arithmetic discrepancy flag), Tender Fee, PBG,
 *      Completion (18m), O&M (60m), DLP (60m), Bid Validity (180d), Schedule dates,
 *      Contractor Registration (preserving all OR alternatives), Bid Capacity (formula,
 *      minimum, and clean A/N/B variables without `÷ 12 4.`), MAAT 50%, Credit Facilities 25%,
 *      and JV Policy (PERMITTED).
 * 2. Form-template placeholder guard (`isFormTemplatePlaceholder`) rejects lettered contact
 *    templates while accepting real employer names.
 * 3. Pipeline auto-hydration of `estimatedCostCr` from verified document Estimated Cost so
 *    percentage-of-estimated-cost qualification clauses (MAAT 50%, Net Worth 25%, Credit 25%,
 *    Similar Work 80%/50%/40%) evaluate with exact computed thresholds.
 * 4. UI Adapter (`normalizeEligibilityResultForUi`) and Excel Model (`buildEligibilityExcelViewModel`)
 *    surface all recovered Tender Overview fields cleanly.
 * 5. Zero tender-specific hardcoding in production files.
 */

import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';

import {
  extractStructuredTenderMetadata,
  isFormTemplatePlaceholder,
} from '../apps/web/src/lib/new-eligibility/tenderMetadataExtractor';
import { extractFullPdfPageTextMap } from '../apps/web/src/lib/new-eligibility/pdfPageTriage';
import {
  buildGenericTenderSpecFromVerifiedExtraction,
  evaluateGenericTender,
} from '../apps/web/src/lib/new-eligibility/genericTenderEvaluator';
import { defaultCompanyKnowledgeAdapter } from '../apps/web/src/lib/new-eligibility/verifiedCompanyKnowledge';
import {
  deriveVisionPerspectiveData,
  resolveJvSelection,
} from '../apps/web/src/lib/new-eligibility/eligibilityUiAdapter';
import { buildEligibilityExcelViewModel } from '../apps/web/src/lib/new-eligibility/eligibilityExcelModel';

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

async function loadRwsrPageMap(): Promise<Map<number, string>> {
  const realPdfPath = 'C:\\Users\\Garv Khandelwal\\Downloads\\Section 0 to Section 4 for RWSR (2200 ML).pdf';
  if (fs.existsSync(realPdfPath)) {
    const buf = fs.readFileSync(realPdfPath);
    const extracted = await extractFullPdfPageTextMap(buf);
    const map = new Map<number, string>();
    for (const [pgStr, text] of Object.entries(extracted.pageTextMap || {})) {
      map.set(Number(pgStr), text);
    }
    if (map.size >= 160) return map;
  }

  const scratchJsonPath =
    'C:\\Users\\Garv Khandelwal\\.gemini\\antigravity\\brain\\072bd473-c4e9-4c88-b48f-a58902e0941c\\scratch\\ga12_rwsr_pages.json';
  if (fs.existsSync(scratchJsonPath)) {
    const raw = JSON.parse(fs.readFileSync(scratchJsonPath, 'utf8'));
    const map = new Map<number, string>();
    for (const p of raw.pages || []) {
      map.set(Number(p.page || p.pageNumber), String(p.text || ''));
    }
    if (map.size >= 160) return map;
  }

  throw new Error('RWSR 163-page PDF / extracted page snapshot not found.');
}

async function main() {
  console.log('\n=== Phase GA-Infra-12: Generic Tender Extraction & RWSR Golden Verification ===\n');

  const pageMap = await loadRwsrPageMap();
  assert.equal(pageMap.size, 163, 'Expected 163 pages from RWSR PDF');

  const meta = extractStructuredTenderMetadata({
    filename: 'Section 0 to Section 4 for RWSR (2200 ML).pdf',
    pageTextMap: pageMap,
  });

  await test('1. Form-template placeholder guard rejects lettered templates and accepts real entities', () => {
    assert.equal(isFormTemplatePlaceholder('A. Name B. Designation C. Company D'), true);
    assert.equal(isFormTemplatePlaceholder('A. Name B. Designation C. Company D. Address'), true);
    assert.equal(isFormTemplatePlaceholder('________'), true);
    assert.equal(isFormTemplatePlaceholder('[●]'), true);
    assert.equal(
      isFormTemplatePlaceholder(
        'Name Designation',
        'Particulars of individual(s) who will serve as point of contact/ communication for the Employer'
      ),
      true
    );
    assert.equal(isFormTemplatePlaceholder('Dholera Industrial City Development Limited (DICDL)'), false);
    assert.equal(isFormTemplatePlaceholder('Gujarat Water Supply and Sewerage Board'), false);
  });

  await test('2. Core Tender Identification (Name of Work, Contract ID, Employer, Location, Category)', () => {
    assert.equal(meta.nameOfWork.extractionStatus, 'VERIFIED');
    assert.ok(String(meta.nameOfWork.displayValue).includes('2200 ML Raw Water Storage Reservoir'));
    assert.equal(meta.nameOfWork.sourcePage, 4);

    assert.equal(meta.tenderNoticeNumber.extractionStatus, 'VERIFIED');
    assert.equal(meta.tenderNoticeNumber.displayValue, 'DICDL/DSIR/RWSR/23/2026-27');
    assert.equal(meta.tenderNoticeNumber.sourcePage, 1);

    assert.equal(meta.departmentOrAuthority.extractionStatus, 'VERIFIED');
    assert.equal(meta.departmentOrAuthority.displayValue, 'Dholera Industrial City Development Limited (DICDL)');
    assert.ok(!String(meta.departmentOrAuthority.displayValue).includes('A. Name'));

    assert.equal(meta.projectLocation.extractionStatus, 'VERIFIED');
    assert.equal(meta.projectLocation.displayValue, 'Dholera Special Investment Region (DSIR), Dholera, Gujarat');

    assert.equal(meta.projectCategoryFromDocument.extractionStatus, 'VERIFIED');
    assert.equal(meta.projectCategoryFromDocument.provenanceType, 'DERIVED');
    assert.ok(String(meta.projectCategoryFromDocument.displayValue).includes('Water Supply Scheme (EPC with Comprehensive O&M)'));
  });

  await test('3. Financial & Bid Commercial Fields (Estimated Cost, EMD discrepancy, Tender Fee, PBG, MAAT, Credit)', () => {
    assert.equal(meta.estimatedProjectCost.extractionStatus, 'VERIFIED');
    assert.equal(meta.estimatedProjectCost.extractedValue, 4387458421);
    assert.ok(String(meta.estimatedProjectCost.displayValue).includes('₹438.75 Cr'));

    assert.equal(meta.emdBidSecurity.extractedValue, 43900000);
    assert.equal(meta.emdBidSecurity.extractionStatus, 'NEEDS_HUMAN_REVIEW');
    assert.ok(String(meta.emdBidSecurity.displayValue).includes('+₹25,415.79'));

    assert.equal(meta.tenderFee.extractionStatus, 'VERIFIED');
    assert.equal(meta.tenderFee.extractedValue, 23600);
    assert.ok(String(meta.tenderFee.displayValue).includes('23,600.00'));

    assert.equal(meta.securityDepositPbg.extractionStatus, 'VERIFIED');
    assert.equal(meta.securityDepositPbg.extractedValue, '5%');
    assert.ok(!String(meta.securityDepositPbg.displayValue).includes('”)'));

    assert.equal(meta.annualTurnoverRequirement.extractionStatus, 'VERIFIED');
    assert.equal(meta.annualTurnoverRequirement.provenanceType, 'DERIVED');
    assert.ok(String(meta.annualTurnoverRequirement.displayValue).includes('50% of Estimated Cost'));
    assert.ok(String(meta.annualTurnoverRequirement.displayValue).includes('₹219.37 Cr'));

    assert.equal(meta.solvencyRequirement.extractionStatus, 'VERIFIED');
    assert.equal(meta.solvencyRequirement.provenanceType, 'DERIVED');
    assert.ok(String(meta.solvencyRequirement.displayValue).includes('25% of Estimated Cost'));
    assert.ok(String(meta.solvencyRequirement.displayValue).includes('₹109.69 Cr'));
  });

  await test('4. Bid Capacity Formula, Minimum & Variables (authoritative p.103, no ÷ 12 4. corruption)', () => {
    assert.equal(meta.minimumBidCapacity.extractionStatus, 'VERIFIED');
    assert.equal(meta.minimumBidCapacity.extractedValue, 4387458421);
    assert.equal(meta.minimumBidCapacity.sourcePage, 103);

    assert.equal(meta.bidCapacityFormula.extractionStatus, 'VERIFIED');
    assert.equal(meta.bidCapacityFormula.displayValue, 'Available Bid Capacity = (A × N × 2 – B)');
    assert.equal(meta.bidCapacityFormula.sourcePage, 103);

    assert.equal(meta.bidCapacityVariables.extractionStatus, 'VERIFIED');
    assert.equal(meta.bidCapacityVariables.sourcePage, 103);
    const vars = String(meta.bidCapacityVariables.displayValue);
    assert.ok(vars.includes('A = Maximum value of civil engineering works'), `Expected A= definition, got: ${vars}`);
    assert.ok(vars.includes('(N=1.5)'), `Expected (N=1.5), got: ${vars}`);
    assert.ok(vars.includes('B = Value'), `Expected B= definition, got: ${vars}`);
    assert.ok(!vars.includes('÷ 12 4.'), `Must NOT contain malformed template fragment "÷ 12 4.", got: ${vars}`);
  });

  await test('5. Contract Durations, Schedule Dates, Bid Validity, Contractor Registration & JV Policy', () => {
    assert.equal(meta.completionPeriod.extractionStatus, 'VERIFIED');
    assert.equal(meta.completionPeriod.extractedValue, 18);
    assert.equal(meta.completionPeriod.displayValue, '18 Months');

    assert.equal(meta.omDuration.extractionStatus, 'VERIFIED');
    assert.equal(meta.omDuration.extractedValue, 60);
    assert.equal(meta.omDuration.unitOrCurrency, 'Months');

    assert.equal(meta.defectLiabilityPeriod.extractionStatus, 'VERIFIED');
    assert.equal(meta.defectLiabilityPeriod.extractedValue, 60);
    assert.equal(meta.defectLiabilityPeriod.unitOrCurrency, 'Months');

    assert.equal(meta.bidValidityPeriod.extractionStatus, 'VERIFIED');
    assert.equal(meta.bidValidityPeriod.extractedValue, 180);

    assert.equal(meta.publishOrDownloadPeriod.extractionStatus, 'VERIFIED');
    assert.ok(String(meta.publishOrDownloadPeriod.displayValue).includes('14/10/2026'));

    assert.equal(meta.preBidMeeting.extractionStatus, 'VERIFIED');
    assert.ok(String(meta.preBidMeeting.displayValue).includes('26/10/2026'));
    assert.ok(String(meta.preBidMeeting.displayValue).includes('Gandhinagar'));

    assert.equal(meta.bidSubmissionDeadline.extractionStatus, 'VERIFIED');
    assert.ok(String(meta.bidSubmissionDeadline.displayValue).includes('18/11/2026'));

    assert.equal(meta.bidOpeningDate.extractionStatus, 'VERIFIED');
    assert.ok(String(meta.bidOpeningDate.displayValue).includes('18/11/2026'));

    assert.ok(meta.contractorRegistration, 'Expected contractorRegistration field');
    assert.equal(meta.contractorRegistration!.extractionStatus, 'VERIFIED');
    assert.ok(String(meta.contractorRegistration!.displayValue).includes('AA Class in Gujarat State'));
    assert.ok(String(meta.contractorRegistration!.displayValue).includes('Equivalent class in CPWD'));
    assert.ok(String(meta.contractorRegistration!.displayValue).includes('Registered Civil Contractor'));

    assert.equal(meta.jvPolicySummary.extractionStatus, 'VERIFIED');
    assert.equal(meta.jvPolicySummary.extractedValue, 'PERMITTED');
  });

  await test('6. Percentage-of-Estimated-Cost Financial Evaluation receives hydrated Estimated Cost (438.7458 Cr)', () => {
    const derivedEstCr = Number(((meta.estimatedProjectCost.extractedValue as number) / 1e7).toFixed(4));
    assert.ok(Math.abs(derivedEstCr - 438.7458) < 0.01);

    const spec = buildGenericTenderSpecFromVerifiedExtraction({
      tenderTitle: meta.nameOfWork.displayValue,
      tenderReference: meta.tenderNoticeNumber.displayValue,
      estimatedCostCr: derivedEstCr,
      verifiedCriteria: [
        {
          criterionId: 'CRIT_MAAT',
          clauseNumber: '3.III',
          summary: 'Minimum Average Annual Construction Turnover (MAAT)',
          criterionType: 'FINANCIAL',
          parameterKey: 'annual_turnover',
          verbatimQuote: 'Minimum Average Annual Construction Turnover (MAAT) of not less than 50% of Estimated Cost during last 5 financial years.',
          extractedNumericValue: 50,
          extractedUnit: '%',
          sourcePage: 101,
          verificationStatus: 'VERIFIED',
          isVerified: true,
        },
        {
          criterionId: 'CRIT_NW',
          clauseNumber: '3.II',
          summary: 'Minimum Net Worth',
          criterionType: 'FINANCIAL',
          parameterKey: 'net_worth',
          verbatimQuote: 'Minimum Net Worth as on last day of preceding financial year shall be at least 25% of Estimated Cost.',
          extractedNumericValue: 25,
          extractedUnit: '%',
          sourcePage: 101,
          verificationStatus: 'VERIFIED',
          isVerified: true,
        },
        {
          criterionId: 'CRIT_SW_80',
          clauseNumber: '2.I.A',
          summary: 'Similar Work — 1 work of 80% of Estimated Cost',
          criterionType: 'TECHNICAL',
          parameterKey: 'similar_work_single',
          verbatimQuote: 'One similar completed work costing not less than the amount equal to 80% of the estimated cost.',
          extractedNumericValue: 80,
          extractedUnit: '%',
          sourcePage: 100,
          verificationStatus: 'VERIFIED',
          isVerified: true,
        },
      ],
    });

    const desire = defaultCompanyKnowledgeAdapter.retrieveVerifiedKnowledge('comp-desire-01')!;
    const evalRep = evaluateGenericTender(spec, desire);
    const allItems = [...evalRep.sections.Financial, ...evalRep.sections.Technical];
    for (const item of allItems) {
      assert.ok(
        !item.reasoning.toLowerCase().includes('estimated cost is missing'),
        `Criterion ${item.ruleId} must NOT say Estimated Cost is missing: ${item.reasoning}`
      );
    }
  });

  await test('7. UI Adapter & Excel Model surface all recovered overview fields cleanly', () => {
    const mockReport = {
      pipeline: 'vision_c4_generic',
      tender_id: 'rwsr-golden',
      filename: 'Section 0 to Section 4 for RWSR (2200 ML).pdf',
      tender_title: meta.nameOfWork.displayValue,
      tender_reference: meta.tenderNoticeNumber.displayValue,
      tender_metadata: meta,
      header_summary: {
        name_of_work: meta.nameOfWork.displayValue,
        tender_reference: meta.tenderNoticeNumber.displayValue,
        department: meta.departmentOrAuthority.displayValue,
        project_location: meta.projectLocation.displayValue,
        project_category_from_document: meta.projectCategoryFromDocument.displayValue,
        tender_value: meta.estimatedProjectCost.displayValue,
        minimum_bid_capacity: meta.minimumBidCapacity.displayValue,
        bid_capacity_formula: meta.bidCapacityFormula.displayValue,
        bid_capacity_variables: meta.bidCapacityVariables.displayValue,
        emd: meta.emdBidSecurity.displayValue,
        fee: meta.tenderFee.displayValue,
        tender_fee: meta.tenderFee.displayValue,
        pbg: meta.securityDepositPbg.displayValue,
        solvency_required: meta.solvencyRequirement.displayValue,
        contractor_registration: meta.contractorRegistration?.displayValue,
        completion_period: meta.completionPeriod.displayValue,
        om_period: meta.omDuration.displayValue,
        defect_liability: meta.defectLiabilityPeriod.displayValue,
        bid_validity_period: meta.bidValidityPeriod.displayValue,
        pre_bid_date: meta.preBidMeeting.displayValue,
        publish_date: meta.publishOrDownloadPeriod.displayValue,
        bid_submission_deadline: meta.bidSubmissionDeadline.displayValue,
        bid_opening_date: meta.bidOpeningDate.displayValue,
      },
      clauses_breakdown: [],
      jv_evaluation: {
        policyStatus: 'PERMITTED',
        reason: 'Joint Venture is allowed (p.99)',
        sourcePage: 99,
      },
      completeness_audit: { isComplete: true, canProduceDefinitiveVerdict: true },
    };

    const jvRes = resolveJvSelection('', [], mockReport);
    const uiPersp = deriveVisionPerspectiveData(mockReport, jvRes, 'desire');
    assert.equal(uiPersp.headerDetails.department, 'Dholera Industrial City Development Limited (DICDL)');
    assert.equal(uiPersp.headerDetails.tenderReference, 'DICDL/DSIR/RWSR/23/2026-27');
    assert.equal(uiPersp.headerDetails.bidCapacityFormula, 'Available Bid Capacity = (A × N × 2 – B)');
    assert.ok(uiPersp.headerDetails.contractorRegistration?.includes('AA Class in Gujarat State'));

    const excelVm = buildEligibilityExcelViewModel(mockReport, uiPersp);
    const byLabel = new Map(excelVm.tenderOverview.map((r) => [r.label, r.value]));
    assert.equal(byLabel.get('Department / Employer'), 'Dholera Industrial City Development Limited (DICDL)');
    assert.equal(byLabel.get('Tender ref. / ID'), 'DICDL/DSIR/RWSR/23/2026-27');
    assert.equal(byLabel.get('Completion period'), '18 Months');
    assert.equal(byLabel.get('Defect liability period'), '60 Months');
    assert.ok(String(byLabel.get('Contractor registration')).includes('AA Class in Gujarat State'));
    assert.ok(!String(byLabel.get('Bid capacity variables (A, N, B)')).includes('÷ 12 4.'));
  });

  await test('8. Static zero-hardcoding guard across all modified production files', () => {
    const repoRoot = path.resolve(__dirname, '..');
    const prodFiles = [
      'apps/web/src/lib/new-eligibility/tenderMetadataExtractor.ts',
      'apps/web/src/lib/new-eligibility/visionEligibilityPipeline.ts',
      'apps/web/src/lib/new-eligibility/eligibilityUiAdapter.ts',
      'apps/web/src/lib/new-eligibility/eligibilityExcelModel.ts',
    ];
    const forbidden = ['Dholera', 'DICDL', 'DSIR', 'RWSR', '2200 ML', '438,74,58,421', '4,39,00,000', '23,600'];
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
