/**
 * Phase D3J — JV Dropdown Default & Zero-Additional-Cost Gemini Vision Verification Suite (12 Checks)
 *
 * Strictly offline (0 live Gemini calls, 0 live DB calls, mock fetch only).
 */

import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import Module from 'node:module';
import { PDFDocument } from 'pdf-lib';

const ROOT_DIR = fs.existsSync(path.resolve(__dirname, '../apps/web/package.json'))
  ? path.resolve(__dirname, '..')
  : fs.existsSync(path.resolve(__dirname, '../../../apps/web/package.json'))
    ? path.resolve(__dirname, '../../..')
    : process.cwd();
const webNodeModules = path.resolve(ROOT_DIR, 'apps/web/node_modules');
const origNodeModulePaths = (Module as any)._nodeModulePaths;
(Module as any)._nodeModulePaths = function (from: string) {
  const paths = origNodeModulePaths.call(this, from);
  if (!paths.includes(webNodeModules)) {
    paths.push(webNodeModules);
  }
  return paths;
};

import { ELIGIBILITY_CONFIG } from '../apps/web/src/lib/eligibility.config';
import {
  PERMISSIBLE_FREE_MODELS,
  PAID_ONLY_OR_BLOCKED_MODELS,
  verifyDeveloperApiFreeTier,
  enforceBillingGate,
  assertGoogleGeminiOnlyEndpoint,
  BillingPolicyViolationError,
  DEFAULT_MODELS_CHAIN,
  extractBatchWithGeminiVision,
  extractResumableMultiBatchDocument,
  estimateVisionBatchTokens,
  InMemoryCheckpointStore,
  reconstructTablesFromVision,
  deterministicEvaluator,
  DESIRE_ENERGY_MASTER,
  validateEligibilitySubmissionJvConfig,
} from '../apps/web/src/lib/new-eligibility';

let passed = 0;

function check(name: string, fn: () => void) {
  try {
    fn();
    passed++;
    console.log(`  [PASS] ${name}`);
  } catch (err: any) {
    console.error(`  [FAIL] ${name}`);
    console.error(err?.stack || err);
    process.exitCode = 1;
  }
}

async function checkAsync(name: string, fn: () => Promise<void>) {
  try {
    await fn();
    passed++;
    console.log(`  [PASS] ${name}`);
  } catch (err: any) {
    console.error(`  [FAIL] ${name}`);
    console.error(err?.stack || err);
    process.exitCode = 1;
  }
}

async function makePdfBuffer(pageCount: number): Promise<Buffer> {
  const doc = await PDFDocument.create();
  for (let i = 0; i < pageCount; i++) {
    doc.addPage([595, 842]);
  }
  return Buffer.from(await doc.save());
}

async function main() {
  console.log('================================================================================');
  console.log('   DESIRE TENDER: PHASE D3J JV DEFAULT & ZERO-COST GEMINI VISION SUITE');
  console.log('================================================================================');

  check('1. JV dropdown defaults to empty Select JV Partner without auto-selecting DIVIJA or VHP', () => {
    const checkerSource = fs.readFileSync(
      path.join(ROOT_DIR, 'apps/web/src/components/EligibilityChecker.tsx'),
      'utf8'
    );
    assert.ok(checkerSource.includes("useState<string>('')"), 'selectedJvPartnerId must default to empty string');
    assert.ok(checkerSource.includes('<option value="">Select JV Partner</option>'), 'Dropdown must start with Select JV Partner');
    assert.ok(!checkerSource.includes("useState<string>('comp-divija-02')"), 'Must never auto-select DIVIJA CONSTRUCTION');
    assert.ok(!checkerSource.includes("useState<string>('comp-vhp-04')"), 'Must never auto-select VHP');
  });

  check('2. Desire Alone is the default evaluation mode', () => {
    const checkerSource = fs.readFileSync(
      path.join(ROOT_DIR, 'apps/web/src/components/EligibilityChecker.tsx'),
      'utf8'
    );
    assert.ok(checkerSource.includes("useState<EvaluationJvMode>('desire_alone')"), 'jvMode must default to desire_alone');
    assert.ok(checkerSource.includes("useState<'desire' | 'jv' | 'combined'>('desire')"), 'activeAnalysisOption defaults to desire');

    const desireRes = validateEligibilitySubmissionJvConfig('desire_alone', 'comp-divija-02');
    assert.strictEqual(desireRes.valid, true);
    assert.strictEqual(desireRes.effectiveJvPartnerId, '');
  });

  check('3. With JV without explicit partner is blocked in UI validation and backend route without silent partner injection', () => {
    const invalidWithJv = validateEligibilitySubmissionJvConfig('with_jv', '');
    assert.strictEqual(invalidWithJv.valid, false);
    assert.ok(invalidWithJv.error && invalidWithJv.error.includes('Select a JV Partner'.replace('Select', 'select')));

    const routeSource = fs.readFileSync(
      path.join(ROOT_DIR, 'apps/web/src/app/api/v1/[...path]/route.ts'),
      'utf8'
    );
    assert.ok(!routeSource.includes("formJvPartnerId || body.jv_partner_id || 'comp-vhp-04'"), 'Must never silently default jvPartnerId to comp-vhp-04');
    assert.ok(routeSource.includes("error_type: 'JV_PARTNER_REQUIRED'"), 'Backend must reject missing partner in With JV mode');
  });

  check('4. With JV with explicit partner passes validation cleanly', () => {
    const validWithJv = validateEligibilitySubmissionJvConfig('with_jv', 'comp-vhp-04');
    assert.strictEqual(validWithJv.valid, true);
    assert.strictEqual(validWithJv.jvMode, 'with_jv');
    assert.strictEqual(validWithJv.effectiveJvPartnerId, 'comp-vhp-04');
  });

  check('5. Recommended Gemini 3.8 Flash primary & 3.5 Flash-Lite fallback are strictly on Free Tier list', () => {
    assert.strictEqual(ELIGIBILITY_CONFIG.models.primary, 'gemini-3.8-flash');
    assert.strictEqual(ELIGIBILITY_CONFIG.models.fallback, 'gemini-3.5-flash-lite');
    assert.strictEqual(ELIGIBILITY_CONFIG.models.developerApiProjectTierDefault, 'UNKNOWN');
    assert.deepStrictEqual(DEFAULT_MODELS_CHAIN, ['gemini-3.8-flash', 'gemini-3.5-flash-lite']);
    assert.ok(PERMISSIBLE_FREE_MODELS.has('gemini-3.8-flash'));
    assert.ok(PERMISSIBLE_FREE_MODELS.has('gemini-3.5-flash-lite'));
  });

  await checkAsync('6. Verified FREE-tier Gemini Vision request executes cleanly when explicitly permitted (mocked fetch)', async () => {
    const origFetch = global.fetch;
    let fetchCalls = 0;
    const pdfSlice = await makePdfBuffer(1);

    (global as any).fetch = async (url: string) => {
      fetchCalls++;
      assert.ok(url.includes('generativelanguage.googleapis.com/v1beta/models/gemini-3.8-flash:generateContent'));
      return {
        ok: true,
        status: 200,
        json: async () => ({
          usageMetadata: { promptTokenCount: 1200, candidatesTokenCount: 250, totalTokenCount: 1450 },
          candidates: [
            {
              finishReason: 'STOP',
              content: {
                parts: [
                  {
                    text: JSON.stringify({
                      pages_processed: [
                        {
                          page_number: 1,
                          is_scanned_or_degraded: false,
                          detected_category: 'FINANCIAL',
                          has_tables: false,
                          has_qualification_criteria: true,
                          extracted_text_summary: 'Turnover >= Rs 20 Cr',
                        },
                      ],
                      structural_anchors: [],
                      structured_tables: [],
                      extracted_clauses: [
                        {
                          criterion_type: 'FINANCIAL',
                          clause_number: '1.1',
                          source_page: 1,
                          verbatim_quote: 'Minimum average annual turnover of Rs. 20 Cr.',
                          summary: 'Min turnover Rs. 20 Cr',
                          materiality: 'MANDATORY',
                          confidence: 0.99,
                        },
                      ],
                    }),
                  },
                ],
              },
            },
          ],
        }),
      } as any;
    };

    try {
      const res = await extractBatchWithGeminiVision(
        pdfSlice,
        { batchIndex: 0, startPage: 1, endPage: 1, pageNumbers: [1], isOverlap: false, overlapPages: [] },
        {
          apiKey: 'AIzaSySyntheticTestKeyForUnitTestOnly1234',
          developerApiProjectTier: 'FREE',
          modelName: 'gemini-3.8-flash',
        }
      );
      assert.strictEqual(fetchCalls, 1);
      assert.strictEqual(res.status, 'SUCCESS');
      assert.strictEqual(res.modelUsed, 'gemini-3.8-flash');
      assert.strictEqual(res.token_metrics.payableCostUsd, 0);
    } finally {
      global.fetch = origFetch;
    }
  });

  await checkAsync('7. UNKNOWN billing tier blocks live Gemini Vision requests with 0 fetch calls (even with Google AI Pro)', async () => {
    const origFetch = global.fetch;
    let fetchCalls = 0;
    const pdfSlice = await makePdfBuffer(1);
    (global as any).fetch = async () => {
      fetchCalls++;
      throw new Error('Must not call fetch when billing tier is UNKNOWN');
    };
    try {
      const res = await extractBatchWithGeminiVision(
        pdfSlice,
        { batchIndex: 0, startPage: 1, endPage: 1, pageNumbers: [1], isOverlap: false, overlapPages: [] },
        {
          apiKey: 'AIzaSySyntheticTestKeyForUnitTestOnly1234',
          developerApiProjectTier: 'UNKNOWN',
          hasGoogleAiProSubscription: true,
        }
      );
      assert.strictEqual(fetchCalls, 0);
      assert.strictEqual(res.status, 'BILLING_ERROR');
    } finally {
      global.fetch = origFetch;
    }
  });

  await checkAsync('8. Paid-only and external models are strictly blocked with 0 fetch calls', async () => {
    const origFetch = global.fetch;
    let fetchCalls = 0;
    const pdfSlice = await makePdfBuffer(1);
    (global as any).fetch = async () => {
      fetchCalls++;
      throw new Error('Must not call fetch for paid/external models');
    };
    try {
      for (const blockedModel of ['gemini-2.5-pro', 'gemini-1.5-pro', 'gemini-4-argon', 'gpt-4o', 'claude-3-5-sonnet']) {
        assert.ok(PAID_ONLY_OR_BLOCKED_MODELS.has(blockedModel));
        const tierStatus = verifyDeveloperApiFreeTier({
          apiKeyPresent: true,
          developerApiProjectTier: 'FREE',
          hasGoogleAiProSubscription: true,
          modelName: blockedModel,
        });
        assert.strictEqual(enforceBillingGate(tierStatus).permitted, false);

        const res = await extractBatchWithGeminiVision(
          pdfSlice,
          { batchIndex: 0, startPage: 1, endPage: 1, pageNumbers: [1], isOverlap: false, overlapPages: [] },
          {
            apiKey: 'AIzaSySyntheticTestKeyForUnitTestOnly1234',
            developerApiProjectTier: 'FREE',
            modelName: blockedModel,
          }
        );
        assert.strictEqual(res.status, 'BILLING_ERROR');
      }
      assert.strictEqual(fetchCalls, 0);
    } finally {
      global.fetch = origFetch;
    }
  });

  await checkAsync('9. Free-tier quota exhaustion (HTTP 429 daily limit / limit: 0) stops cleanly without paid fallback or key leak', async () => {
    const origFetch = global.fetch;
    let fetchCalls = 0;
    const pdfSlice = await makePdfBuffer(1);
    const fakeKey = 'AIzaSySecretUnitKeyShouldBeRedacted99999';

    (global as any).fetch = async () => {
      fetchCalls++;
      return {
        ok: false,
        status: 429,
        json: async () => ({
          error: {
            message: `Quota exceeded for metric: generativelanguage.googleapis.com/generate_requests_per_model_per_day, limit: 0 on free tier (?key=${fakeKey})`,
          },
        }),
      } as any;
    };

    try {
      const res = await extractBatchWithGeminiVision(
        pdfSlice,
        { batchIndex: 0, startPage: 1, endPage: 1, pageNumbers: [1], isOverlap: false, overlapPages: [] },
        {
          apiKey: fakeKey,
          developerApiProjectTier: 'FREE',
          maxRetries: 3,
        }
      );
      assert.strictEqual(fetchCalls, 1, 'Hard limit: 0 / daily quota exhaustion must halt on first attempt with 0 retries and 0 fallback');
      assert.strictEqual(res.status, 'BILLING_ERROR');
      assert.ok(res.errorMessage && !res.errorMessage.includes(fakeKey), 'API key must be redacted from error messages');
      assert.ok(!DEFAULT_MODELS_CHAIN.some((m) => PAID_ONLY_OR_BLOCKED_MODELS.has(m)));
    } finally {
      global.fetch = origFetch;
    }
  });

  check('10. Provider restriction guard blocks OpenAI, Anthropic, AWS Textract, Azure Document Intelligence & Vertex AI', () => {
    assert.doesNotThrow(() =>
      assertGoogleGeminiOnlyEndpoint('https://generativelanguage.googleapis.com/v1beta/models/gemini-2.5-flash:generateContent')
    );
    for (const forbiddenUrl of [
      'https://api.openai.com/v1/responses',
      'https://api.anthropic.com/v1/messages',
      'https://textract.us-east-1.amazonaws.com/',
      'https://myresource.cognitiveservices.azure.com/documentintelligence',
      'https://us-central1-aiplatform.googleapis.com/v1/projects/p/locations/us-central1',
    ]) {
      assert.throws(() => assertGoogleGeminiOnlyEndpoint(forbiddenUrl), BillingPolicyViolationError);
    }
  });

  await checkAsync('11. Cost controls (pre-request token bisection, checkpoint reuse) & financial table total cross-check', async () => {
    const pdfBuf = await makePdfBuffer(4);
    const est = estimateVisionBatchTokens(pdfBuf, [1, 2, 3, 4], 'test', 100);
    assert.strictEqual(est.exceedsFreeTierBatchLimit, true);

    const store = new InMemoryCheckpointStore();
    let seenBatches = 0;
    const res = await extractResumableMultiBatchDocument(pdfBuf, {
      filename: 'token_budget_test.pdf',
      checkpointStore: store,
      enforceTokenBudgetBisection: true,
      maxEstimatedTokensPerBatch: 1500, // Forces pre-flight bisection of [1,2,3,4] before execution
      customBatchExecutor: async (_buf, _range, pageNumbers) => {
        seenBatches++;
        return {
          rawJson: {
            pages_processed: pageNumbers.map((p) => ({
              page_number: p,
              is_scanned_or_degraded: false,
              detected_category: 'FINANCIAL',
              has_tables: false,
              has_qualification_criteria: false,
            })),
            structural_anchors: [],
            structured_tables: [],
            extracted_clauses: [],
          },
        };
      },
    });
    assert.ok(res.bisectedBatchesCount >= 1, 'Oversized batch must be bisected pre-flight via token budget guard');
    assert.strictEqual(res.coverage.isComplete, true);

    // Resuming same document hash must reuse checkpoint with 0 duplicate page submissions
    let rerunCalls = 0;
    await extractResumableMultiBatchDocument(pdfBuf, {
      filename: 'token_budget_test.pdf',
      checkpointStore: store,
      customBatchExecutor: async () => {
        rerunCalls++;
        return { rawJson: { pages_processed: [], structural_anchors: [], structured_tables: [], extracted_clauses: [] } };
      },
    });
    assert.strictEqual(rerunCalls, 0, 'Completed checkpoint must prevent duplicate page submissions');
    assert.ok(seenBatches >= 2);

    // Deterministic financial table total mismatch check
    const tables = reconstructTablesFromVision([
      {
        table_identifier: 'T_FIN_CHECK',
        start_page: 2,
        end_page: 2,
        category: 'FINANCIAL',
        headers: ['Year', 'Turnover'],
        rows: [
          { row_index: 1, cells: [{ value: 'FY 2022-23' }, { value: '100.00 Cr' }] },
          { row_index: 2, cells: [{ value: 'FY 2023-24' }, { value: '150.00 Cr' }] },
          { row_index: 3, is_subtotal_or_total_row: true, cells: [{ value: 'Total' }, { value: '300.00 Cr' }] },
        ],
        is_multi_page: false,
        reconstruction_confidence: 0.99,
      },
    ]);
    assert.strictEqual(tables[0].qualityReport?.reliabilityStatus, 'NEEDS_REVIEW');
    assert.ok(
      tables[0].qualityReport?.financialTotalChecks?.some((c) => !c.matches && c.declaredTotal === 300 && c.computedSum === 250)
    );
  });

  check('12. Radhanpur golden benchmark (41 criteria, 23 tables, JV ban p.25, CANNOT_DETERMINE) remains unchanged', () => {
    const golden41 = JSON.parse(fs.readFileSync(path.join(ROOT_DIR, 'golden/radhanpur_41_criteria_master.json'), 'utf8'));
    const list = Array.isArray(golden41) ? golden41 : golden41.criteria;
    assert.strictEqual(list.length, 41);
    const tblReport = JSON.parse(fs.readFileSync(path.join(ROOT_DIR, 'golden/table_verification_report.json'), 'utf8'));
    assert.strictEqual(tblReport.total_verified_tables, 23);

    const adapter = deterministicEvaluator.getAdapter('RADHANPUR_RWSS_2026_2030')!;
    assert.strictEqual(adapter.jvPolicy.isJvPermitted, false);
    assert.ok(adapter.jvPolicy.sourceEvidence?.includes('Page 25'));

    const rep = deterministicEvaluator.evaluateTender('radhanpur', DESIRE_ENERGY_MASTER);
    assert.strictEqual(rep.overallVerdict, 'CANNOT_DETERMINE');
  });

  console.log(`\n[SUCCESS] Phase D3J JV & Zero-Cost Gemini Vision suite: ${passed}/12 checks PASSED!`);
}

main().catch((err) => {
  console.error('\n[FAILED] Phase D3J verification error:', err);
  process.exit(1);
});

