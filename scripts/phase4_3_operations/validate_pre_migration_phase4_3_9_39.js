// Phase 4.3.9.39.2 — Read-Only Pre-Migration Readiness Validator & Real PG Constraint Proof
// STRICT: Zero permanent writes, zero public DDL. All constraint failure tests execute inside
// ephemeral pg_temp tables within BEGIN ... ROLLBACK.
const path = require('path');
const crypto = require('crypto');

const rootDir = path.resolve(__dirname, '..', '..');
const { Pool } = require(path.join(rootDir, 'apps/web/node_modules/pg'));

const LEGACY_BASELINE_ID = '00000000-0000-4000-8000-000000000001';

let passed = 0;
let failed = 0;
function check(label, cond, detail = '') {
  if (cond) {
    passed++;
    console.log(`  [PASS] ${label}${detail ? ' -> ' + detail : ''}`);
  } else {
    failed++;
    console.error(`  [FAIL] ${label}${detail ? ' -> ' + detail : ''}`);
  }
}

async function expectPgError(client, spName, sql, params, expectedCodes) {
  await client.query(`SAVEPOINT ${spName}`);
  try {
    await client.query(sql, params);
    await client.query(`ROLLBACK TO SAVEPOINT ${spName}`);
    return { ok: false, code: null, constraint: null, message: 'Unexpectedly succeeded' };
  } catch (err) {
    await client.query(`ROLLBACK TO SAVEPOINT ${spName}`);
    const ok = expectedCodes.includes(err.code);
    return { ok, code: err.code, constraint: err.constraint || null, message: err.message };
  }
}

async function run() {
  console.log('=== PHASE 4.3.9.39.2 READ-ONLY PRE-MIGRATION VALIDATION & PG CONSTRAINT PROOF ===\n');

  const dbUrl = (process.env.DATABASE_URL || '').trim();
  if (!dbUrl) {
    throw new Error('[DB_CONFIG_ERROR] DATABASE_URL environment variable is required to run pre-migration validation.');
  }
  const pool = new Pool({
    connectionString: dbUrl,
    ssl: { rejectUnauthorized: false },
    connectionTimeoutMillis: 10000,
  });

  const client = await pool.connect();
  try {
    // ── PART A: STRICTLY READ-ONLY LIVE PREVIEW AUDIT ──
    console.log('--- PART A: LIVE PREVIEW DATABASE READINESS AUDIT (SELECT ONLY) ---');

    const tablesRes = await client.query(
      `SELECT table_name
       FROM information_schema.tables
       WHERE table_schema = 'public' AND table_name LIKE 'sor_%'
       ORDER BY table_name`,
    );
    const existingTables = new Set(tablesRes.rows.map((r) => r.table_name));
    check(
      'A.1 Core SOR tables present & comparison isolation tables not yet created',
      existingTables.has('sor_files') &&
        existingTables.has('sor_items') &&
        existingTables.has('sor_item_groups') &&
        existingTables.has('sor_item_group_members') &&
        existingTables.has('sor_match_audit') &&
        !existingTables.has('sor_comparisons') &&
        !existingTables.has('sor_comparison_files'),
      `tables=${Array.from(existingTables).length}`,
    );

    const idxRes = await client.query(
      `SELECT c.relname AS index_name, pg_get_indexdef(c.oid) AS index_def
       FROM pg_class c
       JOIN pg_namespace n ON n.oid = c.relnamespace
       WHERE n.nspname = 'public'
         AND c.relname IN ('sor_item_groups_group_key_idx', 'idx_sor_item_group_members_unique_item')`,
    );
    const idxMap = Object.fromEntries(idxRes.rows.map((r) => [r.index_name, r.index_def]));
    check(
      'A.2 Exact pre-migration global unique index definitions verified',
      idxMap.sor_item_groups_group_key_idx ===
        'CREATE UNIQUE INDEX sor_item_groups_group_key_idx ON public.sor_item_groups USING btree (group_key)' &&
        idxMap.idx_sor_item_group_members_unique_item ===
          'CREATE UNIQUE INDEX idx_sor_item_group_members_unique_item ON public.sor_item_group_members USING btree (item_id)',
      JSON.stringify(idxMap),
    );

    const fkRes = await client.query(
      `SELECT conrelid::regclass::text AS table_name, conname, confdeltype, pg_get_constraintdef(oid) AS def
       FROM pg_constraint
       WHERE connamespace = 'public'::regnamespace
         AND contype = 'f'
         AND conrelid::regclass::text LIKE 'sor_%'
       ORDER BY table_name, conname`,
    );
    check(
      'A.3 Existing foreign keys cataloged cleanly',
      fkRes.rows.length >= 9,
      `fk_count=${fkRes.rows.length}`,
    );
    for (const r of fkRes.rows) {
      console.log(`      FK: ${r.table_name} | ${r.conname} | deltype=${r.confdeltype} | ${r.def}`);
    }

    const rowCountsRes = await client.query(`
      SELECT
        (SELECT count(*)::int FROM public.sor_files) AS sor_files,
        (SELECT count(*)::int FROM public.sor_files WHERE is_test = false) AS sor_files_nontest,
        (SELECT count(*)::int FROM public.sor_items) AS sor_items,
        (SELECT count(*)::int FROM public.sor_item_groups) AS sor_item_groups,
        (SELECT count(*)::int FROM public.sor_item_group_members) AS sor_item_group_members,
        (SELECT count(*)::int FROM public.sor_match_audit) AS sor_match_audit,
        (SELECT count(*)::int FROM public.sor_matches) AS sor_matches,
        (SELECT count(*)::int FROM public.sor_approved_mappings) AS sor_approved_mappings,
        (SELECT count(*)::int FROM public.sor_skipped_rows) AS sor_skipped_rows
    `);
    const countsBefore = rowCountsRes.rows[0];
    check(
      'A.4 Baseline row counts verified (3 / 635 / 210 / 243)',
      countsBefore.sor_files === 3 &&
        countsBefore.sor_files_nontest === 3 &&
        countsBefore.sor_items === 635 &&
        countsBefore.sor_item_groups === 210 &&
        countsBefore.sor_item_group_members === 243,
      JSON.stringify(countsBefore),
    );

    const integrityRes = await client.query(`
      SELECT
        (SELECT count(*)::int FROM public.sor_item_groups WHERE group_key IS NULL) AS null_group_keys,
        (SELECT count(*)::int FROM public.sor_item_group_members m LEFT JOIN public.sor_item_groups g ON g.id = m.group_id WHERE g.id IS NULL) AS orphan_group_refs,
        (SELECT count(*)::int FROM public.sor_item_group_members m LEFT JOIN public.sor_items i ON i.id = m.item_id WHERE i.id IS NULL) AS orphan_item_refs,
        (SELECT count(*)::int FROM public.sor_item_group_members m LEFT JOIN public.sor_files f ON f.id = m.file_id WHERE f.id IS NULL) AS orphan_file_refs,
        (SELECT count(*)::int FROM public.sor_item_group_members m JOIN public.sor_files f ON f.id = m.file_id WHERE f.is_test = true) AS test_file_member_refs,
        (SELECT count(*)::int FROM (SELECT group_key FROM public.sor_item_groups WHERE group_key IS NOT NULL GROUP BY group_key HAVING count(*) > 1) d1) AS dup_group_keys,
        (SELECT count(*)::int FROM (SELECT item_id FROM public.sor_item_group_members GROUP BY item_id HAVING count(*) > 1) d2) AS dup_item_ids,
        (SELECT count(*)::int FROM public.sor_files WHERE is_test = false AND is_active IS NOT NULL) AS legacy_backfill_eligible
    `);
    const integ = integrityRes.rows[0];
    check(
      'A.5 Zero orphan refs, zero duplicates, zero test-file members, 3 legacy files eligible for backfill',
      integ.null_group_keys === 0 &&
        integ.orphan_group_refs === 0 &&
        integ.orphan_item_refs === 0 &&
        integ.orphan_file_refs === 0 &&
        integ.test_file_member_refs === 0 &&
        integ.dup_group_keys === 0 &&
        integ.dup_item_ids === 0 &&
        integ.legacy_backfill_eligible === 3,
      JSON.stringify(integ),
    );

    const compColCheck = await client.query(
      `SELECT table_name, column_name
       FROM information_schema.columns
       WHERE table_schema = 'public'
         AND table_name IN ('sor_item_groups', 'sor_item_group_members', 'sor_match_audit')
         AND column_name = 'comparison_id'`,
    );
    check(
      'A.6 Pre-migration schema confirmed unmigrated (0 existing comparison_id columns)',
      compColCheck.rows.length === 0,
      `cols=${compColCheck.rows.length}`,
    );

    // ── PART B: REAL POSTGRESQL COMPOSITE FK & RESTRICT PROOF (EPHEMERAL pg_temp ONLY) ──
    console.log('\n--- PART B: REAL POSTGRESQL COMPOSITE FK & DELETE RESTRICT PROOF (pg_temp) ---');
    await client.query('BEGIN');

    await client.query(`
      CREATE TEMP TABLE pg_temp.sim_comparisons (
        id uuid PRIMARY KEY,
        name text NOT NULL
      ) ON COMMIT DROP;

      CREATE TEMP TABLE pg_temp.sim_files (
        id uuid PRIMARY KEY,
        filename text NOT NULL
      ) ON COMMIT DROP;

      CREATE TEMP TABLE pg_temp.sim_items (
        id uuid PRIMARY KEY,
        file_id uuid NOT NULL REFERENCES pg_temp.sim_files(id) ON DELETE RESTRICT
      ) ON COMMIT DROP;

      CREATE TEMP TABLE pg_temp.sim_comparison_files (
        id uuid PRIMARY KEY,
        comparison_id uuid NOT NULL REFERENCES pg_temp.sim_comparisons(id) ON DELETE RESTRICT,
        file_id uuid NOT NULL REFERENCES pg_temp.sim_files(id) ON DELETE RESTRICT,
        association_type text NOT NULL CHECK (association_type IN ('uploaded', 'reused_historical', 'legacy_backfill')),
        source_comparison_id uuid REFERENCES pg_temp.sim_comparisons(id) ON DELETE RESTRICT,
        CONSTRAINT uq_sim_cf_comp_file UNIQUE (comparison_id, file_id),
        CONSTRAINT chk_sim_cf_source_diff CHECK (source_comparison_id IS NULL OR source_comparison_id <> comparison_id),
        CONSTRAINT chk_sim_cf_legacy_no_src CHECK (association_type <> 'legacy_backfill' OR source_comparison_id IS NULL)
      ) ON COMMIT DROP;

      CREATE TEMP TABLE pg_temp.sim_item_groups (
        id uuid PRIMARY KEY,
        comparison_id uuid NOT NULL REFERENCES pg_temp.sim_comparisons(id) ON DELETE RESTRICT,
        group_key text NOT NULL,
        CONSTRAINT uq_sim_groups_comp_key UNIQUE (comparison_id, group_key),
        CONSTRAINT uq_sim_groups_comp_id UNIQUE (comparison_id, id)
      ) ON COMMIT DROP;

      CREATE TEMP TABLE pg_temp.sim_item_group_members (
        id uuid PRIMARY KEY,
        comparison_id uuid NOT NULL REFERENCES pg_temp.sim_comparisons(id) ON DELETE RESTRICT,
        group_id uuid NOT NULL,
        item_id uuid NOT NULL REFERENCES pg_temp.sim_items(id) ON DELETE RESTRICT,
        file_id uuid NOT NULL,
        CONSTRAINT uq_sim_members_comp_item UNIQUE (comparison_id, item_id),
        CONSTRAINT uq_sim_members_comp_id UNIQUE (comparison_id, id),
        CONSTRAINT fk_sim_members_comp_group FOREIGN KEY (comparison_id, group_id)
          REFERENCES pg_temp.sim_item_groups (comparison_id, id) ON DELETE RESTRICT,
        CONSTRAINT fk_sim_members_comp_file FOREIGN KEY (comparison_id, file_id)
          REFERENCES pg_temp.sim_comparison_files (comparison_id, file_id) ON DELETE RESTRICT
      ) ON COMMIT DROP;

      CREATE TEMP TABLE pg_temp.sim_match_audit (
        id uuid PRIMARY KEY,
        comparison_id uuid NOT NULL REFERENCES pg_temp.sim_comparisons(id) ON DELETE RESTRICT,
        group_id uuid,
        member_id uuid,
        CONSTRAINT fk_sim_audit_comp_group FOREIGN KEY (comparison_id, group_id)
          REFERENCES pg_temp.sim_item_groups (comparison_id, id) ON DELETE RESTRICT,
        CONSTRAINT fk_sim_audit_comp_member FOREIGN KEY (comparison_id, member_id)
          REFERENCES pg_temp.sim_item_group_members (comparison_id, id) ON DELETE RESTRICT
      ) ON COMMIT DROP;
    `);

    const compA = crypto.randomUUID();
    const compB = crypto.randomUUID();
    const file1 = crypto.randomUUID();
    const file2 = crypto.randomUUID();
    const item1 = crypto.randomUUID();
    const item2 = crypto.randomUUID();
    const item3 = crypto.randomUUID();
    const grpA = crypto.randomUUID();
    const grpB = crypto.randomUUID();
    const memA = crypto.randomUUID();
    const memB = crypto.randomUUID();

    await client.query(`INSERT INTO pg_temp.sim_comparisons VALUES ($1, 'Comp A'), ($2, 'Comp B')`, [compA, compB]);
    await client.query(`INSERT INTO pg_temp.sim_files VALUES ($1, 'RJ.xlsx'), ($2, 'MP.xlsx')`, [file1, file2]);
    await client.query(`INSERT INTO pg_temp.sim_items VALUES ($1, $2), ($3, $2), ($4, $5)`, [item1, file1, item2, item3, file2]);
    await client.query(
      `INSERT INTO pg_temp.sim_comparison_files VALUES
       ($1, $2, $3, 'uploaded', NULL),
       ($4, $5, $3, 'reused_historical', $2),
       ($6, $2, $7, 'uploaded', NULL)`,
      [crypto.randomUUID(), compA, file1, crypto.randomUUID(), compB, crypto.randomUUID(), file2],
    );
    await client.query(
      `INSERT INTO pg_temp.sim_item_groups VALUES ($1, $2, 'wmm|cum'), ($3, $4, 'wmm|cum')`,
      [grpA, compA, grpB, compB],
    );
    // Same item_id & file_id validly reused in BOTH Comp A and Comp B with independent comparison-local groups
    await client.query(
      `INSERT INTO pg_temp.sim_item_group_members VALUES
       ($1, $2, $3, $4, $5),
       ($6, $7, $8, $4, $5)`,
      [memA, compA, grpA, item1, file1, memB, compB, grpB],
    );
    // File-level audit with comparison_id NOT NULL and group_id/member_id NULL works
    await client.query(
      `INSERT INTO pg_temp.sim_match_audit VALUES ($1, $2, NULL, NULL)`,
      [crypto.randomUUID(), compA],
    );

    check('B.1 Same item_id & file_id allowed across distinct comparisons with matching composite FKs', true);

    const errCrossGroup = await expectPgError(
      client,
      'sp_cross_grp',
      `INSERT INTO pg_temp.sim_item_group_members VALUES ($1, $2, $3, $4, $5)`,
      [crypto.randomUUID(), compB, grpA, item2, file1],
      ['23503'],
    );
    check(
      'B.2 PostgreSQL rejects cross-comparison group_id reference (fk_sim_members_comp_group)',
      errCrossGroup.ok && errCrossGroup.constraint === 'fk_sim_members_comp_group',
      `${errCrossGroup.code} (${errCrossGroup.constraint})`,
    );

    const errCrossFile = await expectPgError(
      client,
      'sp_cross_file',
      `INSERT INTO pg_temp.sim_item_group_members VALUES ($1, $2, $3, $4, $5)`,
      [crypto.randomUUID(), compB, grpB, item3, file2],
      ['23503'],
    );
    check(
      'B.3 PostgreSQL rejects membership referencing unattached file_id (fk_sim_members_comp_file)',
      errCrossFile.ok && errCrossFile.constraint === 'fk_sim_members_comp_file',
      `${errCrossFile.code} (${errCrossFile.constraint})`,
    );

    const errCrossAudit = await expectPgError(
      client,
      'sp_cross_aud',
      `INSERT INTO pg_temp.sim_match_audit VALUES ($1, $2, $3, $4)`,
      [crypto.randomUUID(), compB, grpA, memA],
      ['23503'],
    );
    check(
      'B.4 PostgreSQL rejects cross-comparison audit group/member reference (23503)',
      errCrossAudit.ok,
      `${errCrossAudit.code} (${errCrossAudit.constraint})`,
    );

    const errNullComp = await expectPgError(
      client,
      'sp_null_comp',
      `INSERT INTO pg_temp.sim_item_groups VALUES ($1, NULL, 'k')`,
      [crypto.randomUUID()],
      ['23502'],
    );
    check(
      'B.5 PostgreSQL rejects NULL comparison_id (23502 NOT NULL)',
      errNullComp.ok,
      `${errNullComp.code}`,
    );

    const errSelfSrc = await expectPgError(
      client,
      'sp_self_src',
      `INSERT INTO pg_temp.sim_comparison_files VALUES ($1, $2, $3, 'reused_historical', $2)`,
      [crypto.randomUUID(), compA, file2],
      ['23514'],
    );
    check(
      'B.6 PostgreSQL rejects self-source provenance source_comparison_id = comparison_id (23514)',
      errSelfSrc.ok,
      `${errSelfSrc.code} (${errSelfSrc.constraint})`,
    );

    const errDelComp = await expectPgError(
      client,
      'sp_del_comp',
      `DELETE FROM pg_temp.sim_comparisons WHERE id = $1`,
      [compA],
      ['23503'],
    );
    const errDelGroup = await expectPgError(
      client,
      'sp_del_grp',
      `DELETE FROM pg_temp.sim_item_groups WHERE id = $1`,
      [grpA],
      ['23503'],
    );
    check(
      'B.7 PostgreSQL blocks physical deletion of referenced comparison or group (ON DELETE RESTRICT 23503)',
      errDelComp.ok && errDelGroup.ok,
      `${errDelComp.code}/${errDelGroup.code}`,
    );

    await client.query('ROLLBACK');

    const countsAfter = (
      await client.query(`
        SELECT
          (SELECT count(*)::int FROM public.sor_files) AS sor_files,
          (SELECT count(*)::int FROM public.sor_items) AS sor_items,
          (SELECT count(*)::int FROM public.sor_item_groups) AS sor_item_groups,
          (SELECT count(*)::int FROM public.sor_item_group_members) AS sor_item_group_members
      `)
    ).rows[0];
    check(
      'B.8 Public schema strictly unchanged after validation (3 / 635 / 210 / 243)',
      countsAfter.sor_files === 3 &&
        countsAfter.sor_items === 635 &&
        countsAfter.sor_item_groups === 210 &&
        countsAfter.sor_item_group_members === 243,
      JSON.stringify(countsAfter),
    );

    console.log('\nPRECONDITIONS SATISFIED:', failed === 0 ? 'YES — READY FOR AUTHORIZED MIGRATION' : 'NO');
  } finally {
    client.release();
    await pool.end();
  }

  console.log(`\n=== SUMMARY: ${passed} PASSED, ${failed} FAILED ===`);
  if (failed > 0) process.exit(1);
}

run().catch((err) => {
  console.error('PRE-MIGRATION VALIDATION FAILED:', err);
  process.exit(1);
});
