/**
 * Phase D3E — Production Database Isolation & Runtime Guard Security Suite (100% Offline)
 *
 * Verifies all 12 security requirements with synthetic env vars and mocked clients/fetch only.
 * Zero live database connections and zero secret exposure.
 */

import * as assert from 'assert';
import * as path from 'path';
import Module = require('module');

// Ensure workspace package modules hoisted under apps/web/node_modules resolve when running from scripts/dist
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
  ProductionDatabaseBlockedError,
  auditDatabaseEnvironment,
  assertSafeDatabaseWrite,
  extractProjectRef,
  sanitizeDatabaseTarget,
  shouldRunInMockMode,
} from '../apps/web/src/lib/new-eligibility/databaseEnvironmentGuard';
const { executeExtractionOrchestration } = require('../apps/web/src/inngest/orchestrator') as typeof import('../apps/web/src/inngest/orchestrator');
const { executeBatchWorker } = require('../apps/web/src/inngest/batchWorker') as typeof import('../apps/web/src/inngest/batchWorker');
const {
  retrieveRAGContextForTender,
  ingestDocumentInBackground,
} = require('../apps/web/src/lib/rag') as typeof import('../apps/web/src/lib/rag');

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
  'SUPABASE_URL',
  'NEXT_PUBLIC_SUPABASE_URL',
  'DATABASE_URL',
  'SUPABASE_SERVICE_ROLE_KEY',
  'ELIGIBILITY_MOCK_MODE',
  'ELIGIBILITY_ALLOWED_STAGING_REFS',
] as const;

async function withEnv(overrides: Partial<Record<(typeof ENV_KEYS)[number], string | undefined>>, fn: () => Promise<void> | void) {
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

function createMockDbRecorder() {
  const calls: string[] = [];
  const chain: any = {
    select: () => chain,
    eq: () => chain,
    maybeSingle: async () => ({ data: { id: 'job-1', status: 'PENDING', total_pages: 2 }, error: null }),
    upsert: () => ({
      select: async () => ({
        data: [{ id: 'batch-1', batch_index: 1, start_page: 1, end_page: 2 }],
        error: null,
      }),
      then: (resolve: any) => resolve({ error: null }),
    }),
    update: () => ({
      eq: async () => ({ error: null }),
    }),
  };
  const dbClient: any = {
    from: (table: string) => {
      calls.push(`from:${table}`);
      return {
        select: () => chain,
        upsert: (...args: any[]) => {
          calls.push(`upsert:${table}:${args.length}`);
          return chain.upsert();
        },
        update: () => {
          calls.push(`update:${table}`);
          return chain.update();
        },
      };
    },
    rpc: async (fnName: string) => {
      calls.push(`rpc:${fnName}`);
      if (fnName === 'claim_extraction_batch') {
        return {
          data: [{ claimed: true, status: 'CLAIMED', attempt_number: 1, attempt_id: 'att-1' }],
          error: null,
        };
      }
      return { data: null, error: null };
    },
  };
  return { calls, dbClient };
}

function createStepRunner() {
  return {
    run: async <T>(_id: string, fn: () => Promise<T>): Promise<T> => fn(),
  };
}

async function main() {
  console.log('================================================================================');
  console.log('   DESIRE TENDER: PHASE D3E DATABASE ISOLATION & RUNTIME GUARD SECURITY SUITE');
  console.log('================================================================================');

  await checkAsync('1. Production Supabase HTTPS URL detected, blocked & throws', async () => {
    const prodHttps = `https://${BLOCKED_PRODUCTION_PROJECT_REF}.supabase.co`;
    await withEnv({ SUPABASE_URL: prodHttps }, () => {
      assert.strictEqual(extractProjectRef(prodHttps), BLOCKED_PRODUCTION_PROJECT_REF);
      const audit = auditDatabaseEnvironment();
      assert.strictEqual(audit.isProduction, true);
      assert.strictEqual(audit.persistenceMode, 'BLOCKED');
      assert.strictEqual(audit.writePermitted, false);
      assert.ok(shouldRunInMockMode());
      assert.throws(() => assertSafeDatabaseWrite(), ProductionDatabaseBlockedError);
    });
  });

  await checkAsync('2. Production PostgreSQL DATABASE_URL detected, blocked & password redacted', async () => {
    const synthPg = `postgresql://postgres:synthetic-secret-pw@db.${BLOCKED_PRODUCTION_PROJECT_REF}.supabase.co:5432/postgres?sslmode=require`;
    await withEnv({ DATABASE_URL: synthPg }, () => {
      assert.strictEqual(extractProjectRef(synthPg), BLOCKED_PRODUCTION_PROJECT_REF);
      const audit = auditDatabaseEnvironment();
      assert.strictEqual(audit.isProduction, true);
      assert.strictEqual(audit.persistenceMode, 'BLOCKED');
      assert.strictEqual(audit.writePermitted, false);
      assert.ok(!JSON.stringify(audit).includes('synthetic-secret-pw'), 'Must never leak DB password');
      assert.ok(sanitizeDatabaseTarget(synthPg).includes('redacted@'));
      assert.throws(() => assertSafeDatabaseWrite(), ProductionDatabaseBlockedError);
    });
  });

  await checkAsync('3. Production pooler & options host formats detected and blocked', async () => {
    const poolerUrl = `postgres://postgres.${BLOCKED_PRODUCTION_PROJECT_REF}:synth@aws-0-ap-south-1.pooler.supabase.com:6543/postgres`;
    const optUrl = `postgresql://postgres:synth@aws-0-ap-south-1.pooler.supabase.com:5432/postgres?options=project%3D${BLOCKED_PRODUCTION_PROJECT_REF}`;
    for (const target of [poolerUrl, optUrl]) {
      assert.strictEqual(extractProjectRef(target), BLOCKED_PRODUCTION_PROJECT_REF);
      await withEnv({ DATABASE_URL: target }, () => {
        const audit = auditDatabaseEnvironment();
        assert.strictEqual(audit.isProduction, true);
        assert.strictEqual(audit.persistenceMode, 'BLOCKED');
        assert.strictEqual(audit.writePermitted, false);
        assert.throws(() => assertSafeDatabaseWrite(), ProductionDatabaseBlockedError);
      });
    }
  });

  await checkAsync('4. Unknown remote database URLs fail closed (BLOCKED, writePermitted=false)', async () => {
    const unknownTargets = [
      'https://abcdefghijklmnopqrst.supabase.co',
      'https://unknown-remote-db.example.com',
      'postgresql://user:pass@10.20.30.40:5432/postgres',
      'https://localhost.evil.com',
      'postgresql://localhost:pass@remote-host.example.com:5432/db',
    ];
    for (const target of unknownTargets) {
      const direct = auditDatabaseEnvironment(target);
      assert.strictEqual(direct.persistenceMode, 'BLOCKED', `Expected BLOCKED for ${target}`);
      assert.strictEqual(direct.writePermitted, false, `Expected writePermitted=false for ${target}`);
      assert.ok(shouldRunInMockMode(target), `Expected safe mock fallback for ${target}`);

      await withEnv({ SUPABASE_URL: target, DATABASE_URL: target }, () => {
        const envAudit = auditDatabaseEnvironment();
        assert.strictEqual(envAudit.persistenceMode, 'BLOCKED');
        assert.strictEqual(envAudit.writePermitted, false);
        assert.throws(() => assertSafeDatabaseWrite(), ProductionDatabaseBlockedError);
      });
    }
  });

  await checkAsync('5. Explicitly recognized staging database & allowlisted staging ref are permitted', async () => {
    const namedStaging = 'https://desire-staging-12345.supabase.co';
    await withEnv({ SUPABASE_URL: namedStaging, NEXT_PUBLIC_SUPABASE_URL: namedStaging }, () => {
      const audit = auditDatabaseEnvironment();
      assert.strictEqual(audit.persistenceMode, 'STAGING_DB');
      assert.strictEqual(audit.writePermitted, true);
      assert.strictEqual(audit.isProduction, false);
      assertSafeDatabaseWrite();
    });

    const allowlistedOpaque = 'https://stagedref9876543210.supabase.co';
    await withEnv(
      {
        SUPABASE_URL: allowlistedOpaque,
        ELIGIBILITY_ALLOWED_STAGING_REFS: 'stagedref9876543210',
      },
      () => {
        const audit = auditDatabaseEnvironment();
        assert.strictEqual(audit.persistenceMode, 'STAGING_DB');
        assert.strictEqual(audit.writePermitted, true);
      }
    );
  });

  await checkAsync('6. Explicit local development database URLs (HTTP & Postgres) permit local writes', async () => {
    for (const localTarget of [
      'http://localhost:54321',
      'http://127.0.0.1:54321',
      'postgresql://postgres:postgres@127.0.0.1:54322/postgres',
    ]) {
      await withEnv({ SUPABASE_URL: localTarget }, () => {
        const audit = auditDatabaseEnvironment();
        assert.strictEqual(audit.persistenceMode, 'LOCAL_DB');
        assert.strictEqual(audit.isLocal, true);
        assert.strictEqual(audit.writePermitted, true);
        assertSafeDatabaseWrite();
      });
    }
  });

  await checkAsync('7. Missing database configuration fails closed in MOCK mode with writePermitted=false', async () => {
    await withEnv({}, () => {
      const audit = auditDatabaseEnvironment();
      assert.strictEqual(audit.persistenceMode, 'MOCK');
      assert.strictEqual(audit.writePermitted, false);
      assert.strictEqual(audit.configuredUrl, null);
      assert.throws(() => assertSafeDatabaseWrite(), ProductionDatabaseBlockedError);
    });
  });

  await checkAsync('8. Inngest orchestrator guard executes BEFORE database access (0 DB calls when blocked)', async () => {
    const prodUrl = `https://${BLOCKED_PRODUCTION_PROJECT_REF}.supabase.co`;
    const unknownUrl = 'https://abcdefghijklmnopqrst.supabase.co';
    for (const badEnv of [
      { SUPABASE_URL: prodUrl },
      { DATABASE_URL: `postgresql://postgres:pw@db.${BLOCKED_PRODUCTION_PROJECT_REF}.supabase.co:5432/postgres` },
      { SUPABASE_URL: unknownUrl },
      {},
    ]) {
      const { calls, dbClient } = createMockDbRecorder();
      await withEnv(badEnv, async () => {
        await assert.rejects(
          () =>
            executeExtractionOrchestration(
              { jobId: 'job-1', tenderId: 't-1', totalPages: 2 },
              createStepRunner(),
              dbClient
            ),
          ProductionDatabaseBlockedError
        );
      });
      assert.strictEqual(calls.length, 0, `Expected 0 DB calls when blocked, saw ${calls.join(', ')}`);
    }

    // Verified local step executes DB calls cleanly after passing guard
    const { calls: localCalls, dbClient: localDb } = createMockDbRecorder();
    await withEnv({ SUPABASE_URL: 'http://127.0.0.1:54321' }, async () => {
      // Only check first DB step (step 3 calls inngest.send if step 1+2 pass) — verify guard passes and queries begin
      try {
        await executeExtractionOrchestration(
          { jobId: 'job-1', tenderId: 't-1', totalPages: 2 },
          {
            run: async (id, fn) => {
              if (id === 'dispatch-batch-events') return { eventsDispatched: 1 } as any;
              return fn();
            },
          },
          localDb
        );
      } catch {
        // Ignore non-DB step errors if any
      }
      assert.ok(localCalls.some((c) => c.startsWith('from:extraction_jobs')));
    });
  });

  await checkAsync('9. Inngest batch worker guard executes BEFORE database access (0 RPC calls including failure handler)', async () => {
    const badEnvs = [
      { SUPABASE_URL: `https://${BLOCKED_PRODUCTION_PROJECT_REF}.supabase.co` },
      { DATABASE_URL: `postgresql://postgres:pw@db.${BLOCKED_PRODUCTION_PROJECT_REF}.supabase.co:5432/postgres` },
      { SUPABASE_URL: 'https://unknown-opaque-project.supabase.co' },
      {},
    ];
    for (const envCfg of badEnvs) {
      const { calls, dbClient } = createMockDbRecorder();
      await withEnv(envCfg, async () => {
        await assert.rejects(
          () =>
            executeBatchWorker(
              { jobId: 'job-1', tenderId: 't-1', batchId: 'b-1', batchIndex: 1, startPage: 1, endPage: 2 },
              createStepRunner(),
              dbClient
            ),
          ProductionDatabaseBlockedError
        );
      });
      assert.strictEqual(calls.length, 0, `Expected 0 RPC calls when blocked, saw ${calls.join(', ')}`);
    }

    // Verified staging target executes claim & complete RPCs
    const { calls: okCalls, dbClient: okDb } = createMockDbRecorder();
    await withEnv({ SUPABASE_URL: 'https://desire-staging-12345.supabase.co' }, async () => {
      const res = await executeBatchWorker(
        { jobId: 'job-1', tenderId: 't-1', batchId: 'b-1', batchIndex: 1, startPage: 1, endPage: 2 },
        createStepRunner(),
        okDb
      );
      assert.strictEqual(res.status, 'SUCCEEDED');
      assert.ok(okCalls.includes('rpc:claim_extraction_batch'));
      assert.ok(okCalls.includes('rpc:complete_extraction_batch'));
    });
  });

  const longText = Array.from({ length: 20 }, (_, i) => `Page ${i + 1}: Annual financial turnover clause ${i + 1} `.repeat(30)).join('\n\n');

  await checkAsync('10. RAG retrieval blocks Production & unknown remote targets with zero fetch calls', async () => {
    const origFetch = global.fetch;
    let fetchCalls = 0;
    (global as any).fetch = async () => {
      fetchCalls++;
      throw new Error('Network fetch must never execute when blocked');
    };
    try {
      for (const envCfg of [
        {
          SUPABASE_URL: `https://${BLOCKED_PRODUCTION_PROJECT_REF}.supabase.co`,
          SUPABASE_SERVICE_ROLE_KEY: 'synthetic-service-role',
        },
        {
          SUPABASE_URL: 'https://desire-staging-12345.supabase.co',
          DATABASE_URL: `postgresql://postgres:pw@db.${BLOCKED_PRODUCTION_PROJECT_REF}.supabase.co:5432/postgres`,
          SUPABASE_SERVICE_ROLE_KEY: 'synthetic-service-role',
        },
        {
          SUPABASE_URL: 'https://unverified-remote-project.supabase.co',
          SUPABASE_SERVICE_ROLE_KEY: 'synthetic-service-role',
        },
      ]) {
        await withEnv(envCfg, async () => {
          const res = await retrieveRAGContextForTender('t-sec-1', longText, 'synthetic-gemini-key');
          assert.ok(res.chunkCount > 15);
          assert.ok(res.ragContextText.length > 0);
        });
      }
      assert.strictEqual(fetchCalls, 0, 'Expected zero network/fetch calls during blocked RAG retrieval');
    } finally {
      global.fetch = origFetch;
    }
  });

  await checkAsync('11. RAG ingestion blocks Production & unknown remote targets with zero fetch calls', async () => {
    const origFetch = global.fetch;
    let fetchCalls = 0;
    (global as any).fetch = async () => {
      fetchCalls++;
      throw new Error('Network fetch must never execute when blocked');
    };
    try {
      for (const envCfg of [
        {
          SUPABASE_URL: `https://${BLOCKED_PRODUCTION_PROJECT_REF}.supabase.co`,
          SUPABASE_SERVICE_ROLE_KEY: 'synthetic-service-role',
        },
        {
          DATABASE_URL: `postgresql://postgres.${BLOCKED_PRODUCTION_PROJECT_REF}:pw@aws-0-ap-south-1.pooler.supabase.com:6543/postgres`,
          SUPABASE_URL: 'https://desire-staging-12345.supabase.co',
          SUPABASE_SERVICE_ROLE_KEY: 'synthetic-service-role',
        },
        {
          SUPABASE_URL: 'https://unverified-remote.example.com',
          SUPABASE_SERVICE_ROLE_KEY: 'synthetic-service-role',
        },
      ]) {
        await withEnv(envCfg, async () => {
          const res = await ingestDocumentInBackground('t-sec-2', longText, 'synthetic-gemini-key');
          assert.strictEqual(res.success, false);
          assert.strictEqual(res.count, 0);
        });
      }
      assert.strictEqual(fetchCalls, 0, 'Expected zero network/fetch calls during blocked RAG ingestion');
    } finally {
      global.fetch = origFetch;
    }
  });

  await checkAsync('12. No fallback (NEXT_PUBLIC_SUPABASE_URL, mixed vars, ELIGIBILITY_MOCK_MODE) bypasses guard', async () => {
    // a) SUPABASE_URL unset, NEXT_PUBLIC_SUPABASE_URL targets Production -> BLOCKED
    await withEnv({ NEXT_PUBLIC_SUPABASE_URL: `https://${BLOCKED_PRODUCTION_PROJECT_REF}.supabase.co` }, () => {
      const a = auditDatabaseEnvironment();
      assert.strictEqual(a.isProduction, true);
      assert.strictEqual(a.writePermitted, false);
    });

    // b) SUPABASE_URL looks like local/staging, but DATABASE_URL targets Production -> BLOCKED
    await withEnv(
      {
        SUPABASE_URL: 'http://localhost:54321',
        DATABASE_URL: `postgresql://postgres:pw@db.${BLOCKED_PRODUCTION_PROJECT_REF}.supabase.co:5432/postgres`,
      },
      () => {
        const a = auditDatabaseEnvironment();
        assert.strictEqual(a.isProduction, true);
        assert.strictEqual(a.persistenceMode, 'BLOCKED');
        assert.strictEqual(a.writePermitted, false);
        assert.throws(() => assertSafeDatabaseWrite(), ProductionDatabaseBlockedError);
      }
    );

    // c) Split-brain staging vs local -> BLOCKED
    await withEnv(
      {
        SUPABASE_URL: 'http://localhost:54321',
        DATABASE_URL: 'https://desire-staging-12345.supabase.co',
      },
      () => {
        const a = auditDatabaseEnvironment();
        assert.strictEqual(a.persistenceMode, 'BLOCKED');
        assert.strictEqual(a.writePermitted, false);
      }
    );

    // d) ELIGIBILITY_MOCK_MODE=true disables writes even on local URL
    await withEnv({ SUPABASE_URL: 'http://localhost:54321', ELIGIBILITY_MOCK_MODE: 'true' }, () => {
      const a = auditDatabaseEnvironment();
      assert.strictEqual(a.persistenceMode, 'MOCK');
      assert.strictEqual(a.writePermitted, false);
    });
  });

  console.log(`\n[SUCCESS] Phase D3E DB security verification: ${passed}/${passed} checks PASSED!`);
}

main().catch((err) => {
  console.error('\n[FAILED] Phase D3E DB security verification error:', err);
  process.exit(1);
});

