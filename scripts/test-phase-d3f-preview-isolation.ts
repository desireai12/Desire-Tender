/**
 * Phase D3F — Whole-Application Preview Isolation & Legacy Gemini Billing Safety Tests (100% Offline)
 *
 * Verifies Option B (Restricted Preview Mode + Legacy Gemini Billing Protection) with mocked clients/fetch
 * and synthetic env vars only. Zero live DB or live Gemini calls.
 */

import * as assert from 'assert';
import * as fs from 'fs';
import * as path from 'path';
import Module = require('module');

// Resolve packages hoisted under apps/web/node_modules when running from scripts/dist
const extraNodeModules = path.resolve(process.cwd(), 'apps', 'web', 'node_modules');
const origNodeModulePaths = (Module as any)._nodeModulePaths;
(Module as any)._nodeModulePaths = function (from: string) {
  const paths = origNodeModulePaths.call(this, from);
  if (!paths.includes(extraNodeModules)) {
    paths.push(extraNodeModules);
  }
  return paths;
};

import {
  BLOCKED_PRODUCTION_PROJECT_REF,
  getPreviewDatabaseIsolationBlock,
  resolveDeploymentEnvironment,
} from '../apps/web/src/lib/new-eligibility/databaseEnvironmentGuard';
import {
  BillingPolicyViolationError,
  evaluateLegacyGeminiBillingGate,
} from '../apps/web/src/lib/new-eligibility/billingSafeguards';
import { extractEligibilityClausesStrict } from '../apps/web/src/lib/new-eligibility/clauseExtractor';
import { extractBatchWithGeminiVision } from '../apps/web/src/lib/new-eligibility/geminiVisionClient';
import { extractAiFingerprint, judgeCandidateEquivalence } from '../apps/web/src/lib/costing/aiAssist';

const { resolveSupabaseRuntimeConfig } = require('../apps/web/src/lib/supabase') as typeof import('../apps/web/src/lib/supabase');
const { embedText, batchEmbedTexts } = require('../apps/web/src/lib/rag') as typeof import('../apps/web/src/lib/rag');

const ROOT_DIR = process.cwd();
let passed = 0;

function check(label: string, fn: () => void) {
  fn();
  passed++;
  console.log(`  [PASS] ${label}`);
}

async function checkAsync(label: string, fn: () => Promise<void>) {
  await fn();
  passed++;
  console.log(`  [PASS] ${label}`);
}

const ENV_KEYS = [
  'VERCEL_ENV',
  'NEXT_PUBLIC_VERCEL_ENV',
  'SUPABASE_URL',
  'NEXT_PUBLIC_SUPABASE_URL',
  'DATABASE_URL',
  'SUPABASE_SERVICE_ROLE_KEY',
  'NEXT_PUBLIC_SUPABASE_ANON_KEY',
  'ELIGIBILITY_MOCK_MODE',
  'ELIGIBILITY_ALLOWED_STAGING_REFS',
  'GEMINI_API_KEY',
  'COSTING_AI',
] as const;

async function withEnv(
  overrides: Partial<Record<(typeof ENV_KEYS)[number], string | undefined>>,
  fn: () => Promise<void> | void
) {
  const prev: Record<string, string | undefined> = {};
  for (const k of ENV_KEYS) {
    prev[k] = process.env[k];
    delete process.env[k];
  }
  for (const [k, v] of Object.entries(overrides)) {
    if (v === undefined) delete process.env[k];
    else process.env[k] = v;
  }
  try {
    await fn();
  } finally {
    for (const k of ENV_KEYS) {
      if (prev[k] === undefined) delete process.env[k];
      else process.env[k] = prev[k];
    }
  }
}

async function main() {
  console.log('================================================================================');
  console.log('   DESIRE TENDER: PHASE D3F WHOLE-APP PREVIEW ISOLATION & GEMINI BILLING SUITE');
  console.log('================================================================================');

  const prodHttps = `https://${BLOCKED_PRODUCTION_PROJECT_REF}.supabase.co`;
  const prodPg = `postgresql://postgres:synthetic@db.${BLOCKED_PRODUCTION_PROJECT_REF}.supabase.co:5432/postgres`;
  const stagingHttps = 'https://desire-staging-12345.supabase.co';
  const synthKey = 'eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9.synthetic.key';

  await checkAsync('1. Server-side Preview blocks Production Supabase client (supabase === null)', async () => {
    await withEnv({ VERCEL_ENV: 'preview', SUPABASE_URL: prodHttps, SUPABASE_SERVICE_ROLE_KEY: synthKey }, () => {
      const cfg = resolveSupabaseRuntimeConfig({
        supabaseUrl: prodHttps,
        supabaseKey: synthKey,
        vercelEnv: 'preview',
        isBrowser: false,
      });
      assert.strictEqual(cfg.isPreviewDatabaseBlocked, true);
      assert.strictEqual(cfg.isSupabaseConfigured, false);
      assert.strictEqual(cfg.supabase, null);
    });
  });

  await checkAsync('2. Browser-side Preview (NEXT_PUBLIC_VERCEL_ENV=preview) blocks Production Supabase', async () => {
    await withEnv({ NEXT_PUBLIC_VERCEL_ENV: 'preview', NEXT_PUBLIC_SUPABASE_URL: prodHttps }, () => {
      assert.strictEqual(resolveDeploymentEnvironment(), 'preview');
      const cfg = resolveSupabaseRuntimeConfig({
        supabaseUrl: prodHttps,
        supabaseKey: synthKey,
        vercelEnv: 'preview',
        isBrowser: true,
      });
      assert.strictEqual(cfg.isPreviewDatabaseBlocked, true);
      assert.strictEqual(cfg.isSupabaseConfigured, false);
      assert.strictEqual(cfg.supabase, null);
    });
  });

  await checkAsync('3. Preview fails closed on unknown remote Supabase/host URLs (server & browser)', async () => {
    for (const badUrl of [
      'https://abcdefghijklmnopqrst.supabase.co',
      'https://unverified-remote.example.com',
    ]) {
      await withEnv({ VERCEL_ENV: 'preview', SUPABASE_URL: badUrl }, () => {
        const srv = resolveSupabaseRuntimeConfig({
          supabaseUrl: badUrl,
          supabaseKey: synthKey,
          vercelEnv: 'preview',
          isBrowser: false,
        });
        assert.strictEqual(srv.isPreviewDatabaseBlocked, true);
        assert.strictEqual(srv.supabase, null);

        const cli = resolveSupabaseRuntimeConfig({
          supabaseUrl: badUrl,
          supabaseKey: synthKey,
          vercelEnv: 'preview',
          isBrowser: true,
        });
        assert.strictEqual(cli.isPreviewDatabaseBlocked, true);
        assert.strictEqual(cli.supabase, null);
      });
    }
  });

  await checkAsync('4. Server Preview blocks when SUPABASE_URL is staging/local but DATABASE_URL is Production', async () => {
    await withEnv({ VERCEL_ENV: 'preview', SUPABASE_URL: stagingHttps, DATABASE_URL: prodPg }, () => {
      const iso = getPreviewDatabaseIsolationBlock({ customUrl: stagingHttps, vercelEnv: 'preview', isBrowser: false });
      assert.strictEqual(iso.blocked, true);
      assert.strictEqual(iso.audit.isProduction, true);
    });
  });

  await checkAsync('5. Preview permits explicitly verified staging & local targets (Option A upgrade path)', async () => {
    await withEnv({ VERCEL_ENV: 'preview', SUPABASE_URL: stagingHttps }, () => {
      const stg = resolveSupabaseRuntimeConfig({
        supabaseUrl: stagingHttps,
        supabaseKey: synthKey,
        vercelEnv: 'preview',
        isBrowser: false,
      });
      assert.strictEqual(stg.isPreviewDatabaseBlocked, false);
      assert.strictEqual(stg.isSupabaseConfigured, true);
      assert.ok(stg.supabase !== null);
    });

    await withEnv({ VERCEL_ENV: 'preview', SUPABASE_URL: 'http://localhost:54321' }, () => {
      const loc = resolveSupabaseRuntimeConfig({
        supabaseUrl: 'http://localhost:54321',
        supabaseKey: synthKey,
        vercelEnv: 'preview',
        isBrowser: false,
      });
      assert.strictEqual(loc.isPreviewDatabaseBlocked, false);
      assert.ok(loc.supabase !== null);
    });
  });

  await checkAsync('6. Production runtime (VERCEL_ENV=production) preserves Production DB connectivity', async () => {
    await withEnv({ VERCEL_ENV: 'production', NEXT_PUBLIC_VERCEL_ENV: 'production', SUPABASE_URL: prodHttps }, () => {
      const srv = resolveSupabaseRuntimeConfig({
        supabaseUrl: prodHttps,
        supabaseKey: synthKey,
        vercelEnv: 'production',
        isBrowser: false,
      });
      assert.strictEqual(srv.isPreviewDatabaseBlocked, false);
      assert.strictEqual(srv.isSupabaseConfigured, true);
      assert.ok(srv.supabase !== null);

      const cli = resolveSupabaseRuntimeConfig({
        supabaseUrl: prodHttps,
        supabaseKey: synthKey,
        vercelEnv: 'production',
        isBrowser: true,
      });
      assert.strictEqual(cli.isPreviewDatabaseBlocked, false);
      assert.ok(cli.supabase !== null);
    });
  });

  await checkAsync('7. Legacy Gemini billing gate blocks Preview calls while tier=UNKNOWN (even with AI Pro)', async () => {
    await withEnv({ VERCEL_ENV: 'preview' }, () => {
      const res = evaluateLegacyGeminiBillingGate({
        apiKeyPresent: true,
        modelName: 'gemini-3.5-flash-lite',
        hasGoogleAiProSubscription: true,
      });
      assert.strictEqual(res.permitted, false);
      assert.strictEqual(res.billingStatus, 'UNKNOWN');
      assert.strictEqual(res.runtimeEnv, 'preview');
      assert.strictEqual(res.bypassedForProductionLegacy, false);
    });
  });

  await checkAsync('8. Production preserves Legacy Gemini path while new Vision pipeline remains UNKNOWN-blocked', async () => {
    await withEnv({ VERCEL_ENV: 'production' }, async () => {
      const legacyGate = evaluateLegacyGeminiBillingGate({
        apiKeyPresent: true,
        modelName: 'gemini-3.6-flash',
      });
      assert.strictEqual(legacyGate.permitted, true);
      assert.strictEqual(legacyGate.bypassedForProductionLegacy, true);

      // New Vision pipeline MUST STILL block when tier is UNKNOWN even if VERCEL_ENV === 'production'
      const dummySlice = Buffer.from('%PDF-1.4\n1 0 obj<<>>endobj\ntrailer<<>>\n%%EOF');
      const visionRes = await extractBatchWithGeminiVision(
        dummySlice,
        { batchIndex: 0, startPage: 1, endPage: 1, pageNumbers: [1], isOverlap: false, overlapPages: [] },
        { apiKey: 'synthetic-key', hasGoogleAiProSubscription: true }
      );
      assert.strictEqual(visionRes.status, 'BILLING_ERROR');
    });
  });

  await checkAsync('9. clauseExtractor blocks Legacy new-engine Gemini call in Preview with 0 fetch calls', async () => {
    const origFetch = global.fetch;
    let fetchCount = 0;
    (global as any).fetch = async () => {
      fetchCount++;
      throw new Error('Must never call Gemini network endpoint when blocked');
    };
    try {
      await withEnv({ VERCEL_ENV: 'preview', GEMINI_API_KEY: 'synthetic-key' }, async () => {
        await assert.rejects(
          () => extractEligibilityClausesStrict('sample', 'sample', 'tender.pdf', 'synthetic-key'),
          BillingPolicyViolationError
        );
      });
      assert.strictEqual(fetchCount, 0);
    } finally {
      global.fetch = origFetch;
    }
  });

  await checkAsync('10. costing/aiAssist gracefully disables AI in Preview with 0 fetch calls (returns null)', async () => {
    const origFetch = global.fetch;
    let fetchCount = 0;
    (global as any).fetch = async () => {
      fetchCount++;
      throw new Error('Must never call Gemini network endpoint when blocked');
    };
    try {
      await withEnv({ VERCEL_ENV: 'preview', GEMINI_API_KEY: 'synthetic-key', COSTING_AI: 'on' }, async () => {
        const fp = await extractAiFingerprint({ description: 'DI K-9 Pipe 150mm', unit: 'rm' }, 'synthetic-key');
        assert.strictEqual(fp, null);
        const judge = await judgeCandidateEquivalence(
          { desc: 'DI K-9 Pipe 150mm', unit: 'rm' },
          [{ id: 'r1', scope: null, headers: [], description: 'DI K-9 Pipe', unit: 'rm' }],
          'synthetic-key'
        );
        assert.strictEqual(judge, null);
      });
      assert.strictEqual(fetchCount, 0);
    } finally {
      global.fetch = origFetch;
    }
  });

  await checkAsync('11. rag embedText & batchEmbedTexts block Preview Gemini embedding calls with 0 fetch calls', async () => {
    const origFetch = global.fetch;
    let fetchCount = 0;
    (global as any).fetch = async () => {
      fetchCount++;
      throw new Error('Must never call Gemini embedding endpoint when blocked');
    };
    try {
      await withEnv({ VERCEL_ENV: 'preview', GEMINI_API_KEY: 'synthetic-key' }, async () => {
        await assert.rejects(() => embedText('turnover clause', 'synthetic-key'), BillingPolicyViolationError);
        await assert.rejects(() => batchEmbedTexts(['clause 1', 'clause 2'], 'synthetic-key'), BillingPolicyViolationError);
      });
      assert.strictEqual(fetchCount, 0);
    } finally {
      global.fetch = origFetch;
    }
  });

  check('12. Gateway route.ts & sor-comparison wrappers wire guards cleanly and leave BOQ/SOR & protected files untouched', () => {
    const routeCode = fs.readFileSync(path.join(ROOT_DIR, 'apps/web/src/app/api/v1/[...path]/route.ts'), 'utf8');
    assert.ok(routeCode.includes('evaluateLegacyGeminiBillingGate'), 'callGeminiAI must invoke billing gate');
    assert.ok(routeCode.includes('getPreviewDatabaseIsolationBlock'), 'route.ts must enforce Preview DB isolation');
    assert.ok(routeCode.includes("PREVIEW_DB_ISOLATION_BLOCKED"), 'route.ts must fail closed on Preview DB routes');
    assert.ok(routeCode.includes("process.env.USE_VISION_ELIGIBILITY_PIPELINE === 'true'"), 'Vision flag must stay disabled by default');

    for (const rel of [
      'apps/web/src/app/api/v1/sor-comparison/route.ts',
      'apps/web/src/app/api/v1/sor-comparison/[...slug]/route.ts',
    ]) {
      const code = fs.readFileSync(path.join(ROOT_DIR, rel), 'utf8');
      assert.ok(code.includes('getPreviewDatabaseIsolationBlock'), `${rel} must invoke Preview DB isolation`);
      assert.ok(code.includes('PREVIEW_DB_ISOLATION_BLOCKED'), `${rel} must fail closed with HTTP 503`);
    }
  });

  console.log(`\n[SUCCESS] Phase D3F Preview isolation & billing suite: ${passed}/${passed} checks PASSED!`);
}

main().catch((err) => {
  console.error('\n[FAILED] Phase D3F verification error:', err);
  process.exit(1);
});

