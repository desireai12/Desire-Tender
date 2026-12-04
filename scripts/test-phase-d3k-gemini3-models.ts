/**
 * Phase D3K — Gemini 3 Model Compatibility & Free-Tier Verification Suite (10 Checks)
 *
 * Strictly offline (0 live Gemini API calls, 0 live DB calls, mocked fetch only).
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
  validateModelFallbackSafety,
  BillingPolicyViolationError,
  DEFAULT_MODELS_CHAIN,
  extractBatchWithGeminiVision,
  validateEligibilitySubmissionJvConfig,
  reconstructTablesFromVision,
  deterministicEvaluator,
  DESIRE_ENERGY_MASTER,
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

function buildValidMockVisionResponse(clauseSummary: string) {
  return {
    usageMetadata: { promptTokenCount: 1500, candidatesTokenCount: 300, totalTokenCount: 1800 },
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
                    extracted_text_summary: clauseSummary,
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
                    summary: clauseSummary,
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
  };
}

async function main() {
  console.log('================================================================================');
  console.log('   DESIRE TENDER: PHASE D3K GEMINI 3 COMPATIBILITY & FREE-TIER VERIFICATION SUITE');
  console.log('================================================================================');

  check('1. ELIGIBILITY_CONFIG configures gemini-3.8-flash primary & gemini-3.5-flash-lite fallback with UNKNOWN default', () => {
    assert.strictEqual(ELIGIBILITY_CONFIG.models.primary, 'gemini-3.8-flash');
    assert.strictEqual(ELIGIBILITY_CONFIG.models.fallback, 'gemini-3.5-flash-lite');
    assert.deepStrictEqual(ELIGIBILITY_CONFIG.models.allowed, ['gemini-3.8-flash', 'gemini-3.5-flash-lite']);
    assert.strictEqual(ELIGIBILITY_CONFIG.models.developerApiProjectTierDefault, 'UNKNOWN');
    assert.strictEqual(ELIGIBILITY_CONFIG.models.requireExplicitFreeTierVerification, true);

    const catalog = ELIGIBILITY_CONFIG.models.verifiedModelsEndpointCatalog;
    assert.strictEqual(catalog.length, 2);
    for (const spec of catalog) {
      assert.strictEqual(spec.inputTokenLimit, 1048576);
      assert.strictEqual(spec.outputTokenLimit, 65536);
      assert.strictEqual(spec.supportsMultimodalPdf, true);
      assert.strictEqual(spec.requiresVerifiedFreeTierQuota, true);
    }
  });

  check('2. DEFAULT_MODELS_CHAIN contains only gemini-3.8-flash and gemini-3.5-flash-lite on free list', () => {
    assert.deepStrictEqual(DEFAULT_MODELS_CHAIN, ['gemini-3.8-flash', 'gemini-3.5-flash-lite']);
    for (const m of DEFAULT_MODELS_CHAIN) {
      assert.ok(PERMISSIBLE_FREE_MODELS.has(m), `${m} must be in PERMISSIBLE_FREE_MODELS`);
      assert.ok(!PAID_ONLY_OR_BLOCKED_MODELS.has(m), `${m} must not be in PAID_ONLY_OR_BLOCKED_MODELS`);
    }
  });

  await checkAsync('3. gemini-3.8-flash succeeds when explicitly verified FREE with native PDF JSON payload', async () => {
    const origFetch = global.fetch;
    let fetchCalls = 0;
    const pdfSlice = await makePdfBuffer(1);

    (global as any).fetch = async (url: string, init: any) => {
      fetchCalls++;
      assert.ok(url.includes('/models/gemini-3.8-flash:generateContent'));
      const parsedBody = JSON.parse(init.body);
      assert.strictEqual(parsedBody.generationConfig.responseMimeType, 'application/json');
      assert.strictEqual(parsedBody.contents[0].parts[0].inlineData.mimeType, 'application/pdf');
      return {
        ok: true,
        status: 200,
        json: async () => buildValidMockVisionResponse('Turnover >= Rs 20 Cr via gemini-3.8-flash'),
      } as any;
    };

    try {
      const res = await extractBatchWithGeminiVision(
        pdfSlice,
        { batchIndex: 0, startPage: 1, endPage: 1, pageNumbers: [1], isOverlap: false, overlapPages: [] },
        {
          apiKey: 'AIzaSySyntheticD3KTestKey1234567890',
          developerApiProjectTier: 'FREE',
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

  await checkAsync('4. Unavailable primary (404 on gemini-3.8-flash) falls back cleanly ONLY to free-tier gemini-3.5-flash-lite', async () => {
    const origFetch = global.fetch;
    const calledModels: string[] = [];
    const pdfSlice = await makePdfBuffer(1);

    (global as any).fetch = async (url: string) => {
      const match = url.match(/models\/([^:]+):generateContent/);
      const modelCalled = match ? match[1] : 'unknown';
      calledModels.push(modelCalled);
      if (modelCalled === 'gemini-3.8-flash') {
        return {
          ok: false,
          status: 404,
          json: async () => ({ error: { message: 'models/gemini-3.8-flash is not found for API version v1beta' } }),
        } as any;
      }
      return {
        ok: true,
        status: 200,
        json: async () => buildValidMockVisionResponse('Fallback via gemini-3.5-flash-lite'),
      } as any;
    };

    try {
      const res = await extractBatchWithGeminiVision(
        pdfSlice,
        { batchIndex: 0, startPage: 1, endPage: 1, pageNumbers: [1], isOverlap: false, overlapPages: [] },
        {
          apiKey: 'AIzaSySyntheticD3KTestKey1234567890',
          developerApiProjectTier: 'FREE',
          maxRetries: 1,
        }
      );
      assert.deepStrictEqual(calledModels, ['gemini-3.8-flash', 'gemini-3.5-flash-lite']);
      assert.strictEqual(res.status, 'SUCCESS');
      assert.strictEqual(res.modelUsed, 'gemini-3.5-flash-lite');
      assert.strictEqual(res.token_metrics.payableCostUsd, 0);
    } finally {
      global.fetch = origFetch;
    }
  });

  await checkAsync('5. Unavailable primary + fallback (404 on both) stops cleanly with FAILED and zero paid fallback', async () => {
    const origFetch = global.fetch;
    const calledModels: string[] = [];
    const pdfSlice = await makePdfBuffer(1);

    (global as any).fetch = async (url: string) => {
      const match = url.match(/models\/([^:]+):generateContent/);
      const modelCalled = match ? match[1] : 'unknown';
      calledModels.push(modelCalled);
      return {
        ok: false,
        status: 404,
        json: async () => ({ error: { message: `models/${modelCalled} not found` } }),
      } as any;
    };

    try {
      const res = await extractBatchWithGeminiVision(
        pdfSlice,
        { batchIndex: 0, startPage: 1, endPage: 1, pageNumbers: [1], isOverlap: false, overlapPages: [] },
        {
          apiKey: 'AIzaSySyntheticD3KTestKey1234567890',
          developerApiProjectTier: 'FREE',
          maxRetries: 1,
        }
      );
      assert.deepStrictEqual(calledModels, ['gemini-3.8-flash', 'gemini-3.5-flash-lite']);
      assert.strictEqual(res.status, 'FAILED');
    } finally {
      global.fetch = origFetch;
    }
  });

  await checkAsync('6. Free-tier quota exhaustion (429 daily limit / limit: 0) halts immediately with key redacted and zero paid fallback', async () => {
    const origFetch = global.fetch;
    let fetchCalls = 0;
    const pdfSlice = await makePdfBuffer(1);
    const fakeKey = 'AIzaSyD3KFakeSecretShouldNeverAppear99';

    (global as any).fetch = async () => {
      fetchCalls++;
      return {
        ok: false,
        status: 429,
        json: async () => ({
          error: {
            message: `Resource has been exhausted (e.g. check quota) limit: 0 on free tier for key=${fakeKey}`,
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
      assert.strictEqual(fetchCalls, 1);
      assert.strictEqual(res.status, 'BILLING_ERROR');
      assert.ok(res.errorMessage && !res.errorMessage.includes(fakeKey));
    } finally {
      global.fetch = origFetch;
    }
  });

  await checkAsync('7. UNKNOWN billing tier blocks both gemini-3.8-flash and gemini-3.5-flash-lite with 0 fetch calls (even with AI Pro)', async () => {
    const origFetch = global.fetch;
    let fetchCalls = 0;
    const pdfSlice = await makePdfBuffer(1);

    (global as any).fetch = async () => {
      fetchCalls++;
      throw new Error('Must not call Gemini API when developerApiProjectTier is UNKNOWN');
    };

    try {
      for (const m of ['gemini-3.8-flash', 'gemini-3.5-flash-lite']) {
        const res = await extractBatchWithGeminiVision(
          pdfSlice,
          { batchIndex: 0, startPage: 1, endPage: 1, pageNumbers: [1], isOverlap: false, overlapPages: [] },
          {
            apiKey: 'AIzaSySyntheticD3KTestKey1234567890',
            developerApiProjectTier: 'UNKNOWN',
            hasGoogleAiProSubscription: true,
            modelName: m,
          }
        );
        assert.strictEqual(res.status, 'BILLING_ERROR');
      }
      assert.strictEqual(fetchCalls, 0);
    } finally {
      global.fetch = origFetch;
    }
  });

  await checkAsync('8. Paid-only & external models remain blocked with 0 fetch calls', async () => {
    const origFetch = global.fetch;
    let fetchCalls = 0;
    const pdfSlice = await makePdfBuffer(1);

    (global as any).fetch = async () => {
      fetchCalls++;
      throw new Error('Must not call paid or external models');
    };

    try {
      for (const m of ['gemini-2.5-pro', 'gemini-1.5-pro', 'gemini-3.6-pro', 'gemini-4-argon', 'gpt-4o', 'claude-3-5-sonnet']) {
        const tier = verifyDeveloperApiFreeTier({
          apiKeyPresent: true,
          developerApiProjectTier: 'FREE',
          hasGoogleAiProSubscription: true,
          modelName: m,
        });
        assert.strictEqual(enforceBillingGate(tier).permitted, false);

        const res = await extractBatchWithGeminiVision(
          pdfSlice,
          { batchIndex: 0, startPage: 1, endPage: 1, pageNumbers: [1], isOverlap: false, overlapPages: [] },
          {
            apiKey: 'AIzaSySyntheticD3KTestKey1234567890',
            developerApiProjectTier: 'FREE',
            modelName: m,
          }
        );
        assert.strictEqual(res.status, 'BILLING_ERROR');
      }
      assert.strictEqual(fetchCalls, 0);
    } finally {
      global.fetch = origFetch;
    }
  });

  check('9. Fallback validator permits 3.8 Flash -> 3.5 Flash-Lite and rejects paid fallback models', () => {
    assert.doesNotThrow(() => validateModelFallbackSafety('gemini-3.8-flash', 'gemini-3.5-flash-lite'));
    assert.throws(
      () => validateModelFallbackSafety('gemini-3.8-flash', 'gemini-2.5-pro'),
      BillingPolicyViolationError
    );
  });

  check('10. Existing JV default rules, financial table cross-checks & Radhanpur benchmark preserved', () => {
    const badWithJv = validateEligibilitySubmissionJvConfig('with_jv', '');
    assert.strictEqual(badWithJv.valid, false);
    const tables = reconstructTablesFromVision([
      {
        table_identifier: 'T_D3K',
        start_page: 1,
        end_page: 1,
        category: 'FINANCIAL',
        headers: ['FY', 'Turnover'],
        rows: [
          { row_index: 1, cells: [{ value: 'FY23' }, { value: '50 Cr' }] },
          { row_index: 2, cells: [{ value: 'FY24' }, { value: '60 Cr' }] },
          { row_index: 3, is_subtotal_or_total_row: true, cells: [{ value: 'Total' }, { value: '125 Cr' }] },
        ],
        is_multi_page: false,
        reconstruction_confidence: 0.99,
      },
    ]);
    assert.strictEqual(tables[0].qualityReport?.reliabilityStatus, 'NEEDS_REVIEW');

    const adapter = deterministicEvaluator.getAdapter('RADHANPUR_RWSS_2026_2030')!;
    assert.strictEqual(adapter.jvPolicy.isJvPermitted, false);
    assert.strictEqual(deterministicEvaluator.evaluateTender('radhanpur', DESIRE_ENERGY_MASTER).overallVerdict, 'CANNOT_DETERMINE');
  });

  console.log(`\n[SUCCESS] Phase D3K Gemini 3 compatibility suite: ${passed}/10 checks PASSED!`);
}

main().catch((err) => {
  console.error('\n[FAILED] Phase D3K verification error:', err);
  process.exit(1);
});

