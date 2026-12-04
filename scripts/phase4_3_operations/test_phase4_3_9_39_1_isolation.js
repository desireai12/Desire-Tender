// Phase 4.3.9.39.1 Fresh Comparison Isolation Verification Suite
// Verifies SQL migration/rollback structure, Tests A-H, Cold Start durability,
// Global versioning, Audit preservation, Auth/RBAC, and Read-Only Live Preview PG revalidation.
// STRICT: Zero permanent database writes, zero migrations executed.
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');

const rootDir = path.resolve(__dirname, '..', '..');
const ExcelJS = require(path.join(rootDir, 'apps/web/node_modules/exceljs'));
const { Pool } = require(path.join(rootDir, 'apps/web/node_modules/pg'));
const jiti = require(path.join(rootDir, 'apps/web/node_modules/jiti'))(__filename, {
  alias: { '@': path.join(rootDir, 'apps/web/src') },
});

const {
  LEGACY_BASELINE_COMPARISON_ID,
  setComparisonPersistenceAdapterForTest,
  annotateSorFiles,
  classifySorFile,
} = jiti(path.join(rootDir, 'apps/web/src/lib/boq-sor-comparison/db'));
const {
  handleSorComparisonRoute,
  clearRuntimeCachesForTest,
} = jiti(path.join(rootDir, 'apps/web/src/lib/boq-sor-comparison/api/route'));
const { buildCanonicalGroups, filterEligibleItems } = jiti(
  path.join(rootDir, 'apps/web/src/lib/boq-sor-comparison/matchingEngine'),
);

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

function signToken(payload) {
  const secret = (process.env.SESSION_SECRET || process.env.SECRET_KEY || '').trim();
  const key =
    !secret || secret.length < 32
      ? 'desire-tender-secret-key-32-chars-minimum-guard-2026'
      : secret;
  const b64 = Buffer.from(JSON.stringify(payload)).toString('base64url');
  const sig = crypto.createHmac('sha256', key).update(b64).digest('base64url');
  return `${b64}.${sig}`;
}

async function callApi(method, subPath, { token, body, formData } = {}) {
  const headers = {};
  if (token) headers['authorization'] = `Bearer ${token}`;
  if (body) headers['content-type'] = 'application/json';
  const req = new Request(`http://localhost/api/v1/sor-comparison/${subPath}`, {
    method,
    headers,
    body: formData ? formData : body ? JSON.stringify(body) : undefined,
  });
  const res = await handleSorComparisonRoute(req, { supabaseUrl: '', serviceKey: '' });
  const ct = res.headers.get('content-type') || '';
  if (ct.includes('application/json')) {
    return { status: res.status, json: await res.json(), buffer: null };
  }
  const ab = await res.arrayBuffer();
  return { status: res.status, json: null, buffer: Buffer.from(ab) };
}

async function buildWorkbookBuffer(sheetName, rows) {
  const wb = new ExcelJS.Workbook();
  const ws = wb.addWorksheet(sheetName);
  ws.addRow(['Item No', 'Description', 'Unit', 'Qty', 'Rate']);
  for (const r of rows) {
    ws.addRow([r.itemNo, r.desc, r.unit, r.qty, r.rate]);
  }
  const ab = await wb.xlsx.writeBuffer();
  return Buffer.from(ab);
}

// Durable in-test relational store simulating PostgreSQL tables across cold starts
function createDurableMockAdapter({ seedFiles = [], seedItems = [], seedLegacyName = 'Legacy Historical Baseline (Pre-Isolation)' } = {}) {
  const comparisons = new Map();
  const files = new Map();
  const items = new Map();
  const skipped = new Map();
  const compFiles = new Map(); // compId -> Map<fileId, compFileLink>
  const groups = new Map(); // compId -> Map<groupId, group>
  const audits = [];

  comparisons.set(LEGACY_BASELINE_COMPARISON_ID, {
    id: LEGACY_BASELINE_COMPARISON_ID,
    name: seedLegacyName,
    reference_code: 'LEGACY-BASELINE',
    status: 'historical',
    is_legacy_baseline: true,
    is_test: false,
    created_by: 'system_migration',
    created_by_employee_id: 'SYSTEM',
    created_at: '2026-11-16T06:42:07.231Z',
    updated_at: '2026-11-16T06:42:07.231Z',
  });
  compFiles.set(LEGACY_BASELINE_COMPARISON_ID, new Map());

  for (const f of seedFiles) {
    files.set(f.id, { ...f });
    compFiles.get(LEGACY_BASELINE_COMPARISON_ID).set(f.id, {
      id: crypto.randomUUID(),
      comparison_id: LEGACY_BASELINE_COMPARISON_ID,
      file_id: f.id,
      association_type: 'legacy_backfill',
      source_comparison_id: null,
      is_active: f.is_active !== false,
      added_by: 'system_migration',
      added_by_employee_id: 'SYSTEM',
      added_at: f.created_at || '2026-11-16T06:42:07.231Z',
    });
  }
  for (const it of seedItems) {
    const arr = items.get(it.file_id) || [];
    arr.push({ ...it });
    items.set(it.file_id, arr);
  }

  function enrichCompStats(c) {
    const linkMap = compFiles.get(c.id) || new Map();
    const links = Array.from(linkMap.values());
    const activeLinks = links.filter((l) => l.is_active);
    const states = new Set();
    for (const l of activeLinks) {
      const f = files.get(l.file_id);
      if (f?.state_name) states.add(f.state_name);
    }
    return {
      ...c,
      file_count: links.length,
      active_file_count: activeLinks.length,
      states_list: Array.from(states),
    };
  }

  return {
    isPersistentRequired: true,
    _stats: () => ({
      comparisons: comparisons.size,
      physicalFiles: files.size,
      totalItems: Array.from(items.values()).reduce((a, b) => a + b.length, 0),
    }),
    async createComparison(input) {
      const id = crypto.randomUUID();
      const rec = {
        id,
        name: input.name,
        reference_code: input.reference_code || null,
        status: input.status || 'draft',
        is_legacy_baseline: false,
        is_test: Boolean(input.is_test),
        created_by: input.created_by,
        created_by_employee_id: input.created_by_employee_id || null,
        created_at: new Date().toISOString(),
        updated_at: new Date().toISOString(),
      };
      comparisons.set(id, rec);
      compFiles.set(id, new Map());
      return enrichCompStats(rec);
    },
    async listComparisons(includeArchived = true) {
      return Array.from(comparisons.values())
        .filter((c) => !c.is_test && (includeArchived || c.status !== 'archived'))
        .map(enrichCompStats);
    },
    async getComparisonById(id) {
      const c = comparisons.get(id);
      return c ? enrichCompStats(c) : null;
    },
    async updateComparison(id, patch) {
      const c = comparisons.get(id);
      if (!c || c.is_legacy_baseline) return null;
      const next = {
        ...c,
        ...patch,
        updated_at: new Date().toISOString(),
        ...(patch.status === 'completed' ? { completed_at: new Date().toISOString() } : {}),
        ...(patch.status === 'archived' ? { archived_at: new Date().toISOString() } : {}),
      };
      comparisons.set(id, next);
      return enrichCompStats(next);
    },
    async attachFileToComparison(input) {
      const map = compFiles.get(input.comparison_id) || new Map();
      const link = {
        id: crypto.randomUUID(),
        comparison_id: input.comparison_id,
        file_id: input.file_id,
        association_type: input.association_type,
        source_comparison_id: input.source_comparison_id || null,
        is_active: true,
        added_by: input.added_by,
        added_by_employee_id: input.added_by_employee_id || null,
        added_at: new Date().toISOString(),
      };
      map.set(input.file_id, link);
      compFiles.set(input.comparison_id, map);
      const comp = comparisons.get(input.comparison_id);
      if (comp && comp.status === 'draft') comp.status = 'active';
      return link;
    },
    async detachFileFromComparison(input) {
      const map = compFiles.get(input.comparison_id);
      if (!map || !map.has(input.file_id)) return false;
      const existing = map.get(input.file_id);
      existing.is_active = false;
      existing.removed_at = new Date().toISOString();
      existing.removed_by = input.removed_by;
      return true;
    },
    async getComparisonFiles(comparisonId) {
      const map = compFiles.get(comparisonId);
      if (!map) return [];
      const list = [];
      for (const link of map.values()) {
        const f = files.get(link.file_id);
        if (!f || f.is_test) continue;
        const srcComp = link.source_comparison_id ? comparisons.get(link.source_comparison_id) : null;
        list.push({
          ...f,
          is_active: link.is_active,
          comparison_id: comparisonId,
          comparison_is_active: link.is_active,
          association_type: link.association_type,
          source_comparison_id: link.source_comparison_id || null,
          source_comparison_name: srcComp?.name || null,
          added_by: link.added_by,
          added_at: link.added_at,
        });
      }
      return annotateSorFiles(list);
    },
    async listHistoricalFilesForReuse(excludeCompId) {
      const activeInExcluded = new Set();
      for (const l of (compFiles.get(excludeCompId) || new Map()).values()) {
        if (l.is_active) activeInExcluded.add(l.file_id);
      }
      const candidates = [];
      for (const f of files.values()) {
        if (f.is_test || f.status !== 'extracted' || activeInExcluded.has(f.id)) continue;
        let originLink = null;
        for (const [cid, lmap] of compFiles.entries()) {
          if (cid !== excludeCompId && lmap.has(f.id)) {
            originLink = lmap.get(f.id);
            break;
          }
        }
        const srcComp = originLink ? comparisons.get(originLink.comparison_id) : null;
        candidates.push({
          file: classifySorFile(f),
          source_comparison_id: originLink?.comparison_id || null,
          source_comparison_name: srcComp?.name || null,
          source_comparison_status: srcComp?.status || null,
          association_type: originLink?.association_type,
          added_at: originLink?.added_at || f.created_at,
        });
      }
      return candidates;
    },
    async loadComparisonGroups(comparisonId) {
      const gMap = groups.get(comparisonId);
      return gMap ? Array.from(gMap.values()).map((g) => JSON.parse(JSON.stringify(g))) : [];
    },
    async saveCanonicalGroup(group) {
      const cid = group.comparison_id || LEGACY_BASELINE_COMPARISON_ID;
      const gMap = groups.get(cid) || new Map();
      gMap.set(group.id, JSON.parse(JSON.stringify(group)));
      groups.set(cid, gMap);
    },
    async saveFileAndItemsAtomic(file, itemRows, opts = {}) {
      if (file.content_fingerprint) {
        for (const existing of files.values()) {
          if (existing.content_fingerprint === file.content_fingerprint && !existing.is_test) {
            return existing;
          }
        }
      }
      const compId = opts.comparisonId;
      let storedDocKey = file.document_key;
      if (opts.isRevision) {
        const siblings = Array.from(files.values()).filter((x) => x.document_key === storedDocKey);
        if (siblings.length > 0) {
          file.version_number = Math.max(...siblings.map((s) => s.version_number || 1)) + 1;
          file.parent_file_id = siblings[0].id;
        }
        if (compId && compFiles.has(compId)) {
          for (const l of compFiles.get(compId).values()) {
            const sf = files.get(l.file_id);
            if (sf && sf.document_key === storedDocKey) {
              l.is_active = false;
            }
          }
        }
      } else if (compId && storedDocKey) {
        const curLinks = compFiles.get(compId) || new Map();
        const sameCompConflict = Array.from(curLinks.values()).some((l) => {
          const sf = files.get(l.file_id);
          return l.is_active && sf && sf.document_key === storedDocKey && sf.id !== file.id;
        });
        if (sameCompConflict && !opts.confirmIndependent) {
          const err = new Error(`Conflict within comparison for "${storedDocKey}"`);
          err.code = 'DOCUMENT_IDENTITY_CONFLICT';
          throw err;
        }
        const globalConflict = Array.from(files.values()).some((sf) => sf.document_key === storedDocKey && sf.id !== file.id);
        if (globalConflict || sameCompConflict) {
          storedDocKey = `${storedDocKey}::series_${files.size + 1}`;
          file.document_key = storedDocKey;
        }
      }

      files.set(file.id, { ...file });
      items.set(file.id, itemRows.map((it) => ({ ...it })));
      if (compId) {
        await this.attachFileToComparison({
          comparison_id: compId,
          file_id: file.id,
          association_type: 'uploaded',
          source_comparison_id: null,
          added_by: opts.addedBy || 'user',
          added_by_employee_id: opts.addedByEmployeeId || null,
        });
      }
      return { ...file };
    },
    async loadExtractedItemsFromDb() {
      return Array.from(items.values()).flat();
    },
    async loadExtractedItemsForFileFromDb(fileId) {
      return (items.get(fileId) || []).map((x) => ({ ...x }));
    },
    async findFileById(fileId) {
      return files.get(fileId) || null;
    },
    async findFileByFingerprint(fp) {
      for (const f of files.values()) {
        if (f.content_fingerprint === fp && !f.is_test) return f;
      }
      return null;
    },
    async logAuditAction(entry) {
      audits.unshift({ ...entry });
    },
    async getAuditLogsForComparison(comparisonId) {
      return audits.filter((a) => a.comparison_id === comparisonId);
    },
    async getPaginatedFiles(params) {
      const compList = await this.getComparisonFiles(params.comparisonId);
      let list = compList;
      if (params.originFilter === 'uploaded') list = list.filter((f) => f.file_origin === 'uploaded' && f.is_active !== false);
      if (params.originFilter === 'sample') list = list.filter((f) => f.file_origin === 'sample' && f.is_active !== false);
      if (params.originFilter === 'archived') list = list.filter((f) => f.is_active === false);
      const page = Math.max(1, params.page || 1);
      const pageSize = Math.max(10, params.pageSize || 25);
      const start = (page - 1) * pageSize;
      return {
        data: list.slice(start, start + pageSize),
        pagination: {
          total: list.length,
          page,
          pageSize,
          totalPages: Math.ceil(list.length / pageSize),
          hasNextPage: start + pageSize < list.length,
          hasPrevPage: page > 1,
        },
      };
    },
    async getPaginatedItems(params) {
      const compList = (await this.getComparisonFiles(params.comparisonId)).filter((f) => f.is_active !== false);
      let rows = [];
      for (const f of compList) rows.push(...(items.get(f.id) || []));
      const page = Math.max(1, params.page || 1);
      const pageSize = Math.max(10, params.pageSize || 50);
      return {
        data: rows.slice((page - 1) * pageSize, page * pageSize),
        pagination: { total: rows.length, page, pageSize, totalPages: Math.ceil(rows.length / pageSize), hasNextPage: false, hasPrevPage: false },
      };
    },
    async getPaginatedGroups(params) {
      const gList = await this.loadComparisonGroups(params.comparisonId);
      const page = Math.max(1, params.page || 1);
      const pageSize = Math.max(10, params.pageSize || 25);
      return {
        data: gList.slice((page - 1) * pageSize, page * pageSize),
        pagination: { total: gList.length, page, pageSize, totalPages: Math.ceil(gList.length / pageSize), hasNextPage: false, hasPrevPage: false },
      };
    },
    async getDashboardMetrics(comparisonId) {
      const compFiles = (await this.getComparisonFiles(comparisonId)).filter((f) => f.is_active !== false);
      return { comparison_id: comparisonId, totalItems: 0, totalGroups: 0, totalStates: 0, statesList: [], totalFiles: compFiles.length, tier1Count: 0, tier2Count: 0, conflictCount: 0, pendingReviewCount: 0, stateCounts: {}, categoryDistribution: [] };
    },
    async loadSkippedRowsForFile(fileId) {
      return skipped.get(fileId) || [];
    },
  };
}

async function uploadAndConfirm(compId, filename, stateName, authority, wbBuffer, token, extraConfirm = {}) {
  const fd = new FormData();
  fd.append('comparison_id', compId);
  fd.append('file', new File([wbBuffer], filename, { type: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet' }));
  const up = await callApi('POST', 'upload', { token, formData: fd });
  if (up.json?.is_duplicate) return { upload: up, confirm: null };
  const conf = await callApi('POST', 'confirm-and-extract', {
    token,
    body: {
      comparison_id: compId,
      file_id: up.json.file.id,
      state_name: stateName,
      authority_code: authority,
      sor_year: '2024',
      gst_basis: 'ex_gst',
      selected_sheet: up.json.recommendedSheet || 'SOR',
      ...extraConfirm,
    },
  });
  return { upload: up, confirm: conf };
}

async function run() {
  console.log('=== PHASE 4.3.9.39.1 FRESH COMPARISON ISOLATION VERIFICATION ===\n');

  // ── 1. Migration & Rollback SQL Audit ──
  const migPath = path.join(rootDir, 'scripts/phase4_3_operations/migration_phase4_3_9_39_comparison_isolation.sql');
  const rbPath = path.join(rootDir, 'scripts/phase4_3_operations/rollback_phase4_3_9_39_comparison_isolation.sql');
  const migSql = fs.readFileSync(migPath, 'utf8');
  const migBody = migSql.replace(/--.*$/gm, '');
  const rbSql = fs.readFileSync(rbPath, 'utf8');

  check('1.1 Forward migration uses single BEGIN...COMMIT without CONCURRENTLY or DELETE', /^BEGIN;/m.test(migSql) && /COMMIT;\s*$/m.test(migSql) && !/CONCURRENTLY/i.test(migBody) && !/\bDELETE\s+FROM\b/i.test(migBody));
  check('1.2 Forward migration creates sor_comparisons & sor_comparison_files and backfills legacy baseline UUID', migSql.includes('CREATE TABLE IF NOT EXISTS public.sor_comparisons') && migSql.includes('CREATE TABLE IF NOT EXISTS public.sor_comparison_files') && migSql.includes(LEGACY_BASELINE_COMPARISON_ID));
  check('1.3 Forward migration enforces NOT NULL, scoped unique indexes, composite FKs & provenance checks', migSql.includes('ALTER COLUMN comparison_id SET NOT NULL') && migSql.includes('uq_sor_item_groups_comp_key') && migSql.includes('uq_sor_group_members_comp_item') && migSql.includes('fk_sor_members_comp_group') && migSql.includes('fk_sor_members_comp_file') && migSql.includes('fk_sor_audit_comp_group') && migSql.includes('fk_sor_audit_comp_member') && migSql.includes('chk_sor_comp_files_source_diff') && migSql.includes('ON DELETE RESTRICT'));
  check('1.4 Rollback SQL guards against deleting non-legacy data/links and restores original unique indexes', /^BEGIN;/m.test(rbSql) && rbSql.includes('UNSAFE ROLLBACK BLOCKED') && rbSql.includes('sor_comparison_files') && rbSql.includes('fk_sor_members_comp_group') && rbSql.includes('sor_item_groups_group_key_idx') && rbSql.includes('idx_sor_item_group_members_unique_item'));

  // ── 2. Isolation Tests A-H, Auth/RBAC, Versioning, Audit & Cold Start (Mocked Durable Adapter) ──
  const legacyFileId = crypto.randomUUID();
  const legacyItemId = crypto.randomUUID();
  const adapter = createDurableMockAdapter({
    seedFiles: [
      {
        id: legacyFileId,
        filename: 'sample_ruidp.xlsx',
        state_name: 'Rajasthan',
        authority_code: 'RUIDP',
        state_confirmed: true,
        gst_basis: 'ex_gst',
        status: 'extracted',
        is_active: true,
        is_test: false,
        extracted_items_count: 1,
        skipped_rows_count: 0,
        created_at: '2026-11-16T06:42:07.231Z',
      },
    ],
    seedItems: [
      {
        id: legacyItemId,
        file_id: legacyFileId,
        state_name: 'Rajasthan',
        item_no: 'L1',
        raw_description: 'Legacy Historical WMM',
        full_description: 'Providing and laying Wet Mix Macadam (WMM) Clause 406',
        unit: 'cum',
        unit_norm: 'cum',
        rate_as_stated: 1200,
        rate_ex_gst: 1200,
        gst_basis: 'ex_gst',
        is_addon: false,
        is_percentage_based: false,
        is_lump_sum: false,
        rate_derived: false,
        sheet_name: 'SOR',
        source_row: 10,
      },
    ],
  });
  setComparisonPersistenceAdapterForTest(adapter);
  clearRuntimeCachesForTest();

  const aliceToken = signToken({ employee_id: 'ENG-101', role: 'Administrator', full_name: 'Engineer Alice', exp: Math.floor(Date.now() / 1000) + 3600 });
  const viewerToken = signToken({ employee_id: 'VIEW-01', role: 'Viewer', full_name: 'Viewer Bob', exp: Math.floor(Date.now() / 1000) + 3600 });

  // Auth & comparison_id validation checks
  const unauthRes = await callApi('GET', 'comparisons');
  const viewerCreateRes = await callApi('POST', 'comparisons', { token: viewerToken, body: { name: 'Blocked' } });
  const missingCompRes = await callApi('GET', 'files', { token: aliceToken });
  const badCompRes = await callApi('GET', `groups?comparison_id=${crypto.randomUUID()}`, { token: aliceToken });
  check('2.0A Auth/RBAC & comparison_id validation', unauthRes.status === 401 && viewerCreateRes.status === 403 && missingCompRes.status === 400 && badCompRes.status === 404, `${unauthRes.status}/${viewerCreateRes.status}/${missingCompRes.status}/${badCompRes.status}`);

  // TEST A: Start Comparison 1 empty
  const create1 = await callApi('POST', 'comparisons', { token: aliceToken, body: { name: 'Tender 1 RJ vs MP', reference_code: 'TND-01' } });
  const comp1 = create1.json.comparison;
  const f1Empty = await callApi('GET', `files?comparison_id=${comp1.id}`, { token: aliceToken });
  const g1Empty = await callApi('GET', `groups?comparison_id=${comp1.id}`, { token: aliceToken });
  const m1Empty = await callApi('GET', `dashboard-metrics?comparison_id=${comp1.id}`, { token: aliceToken });
  const d1Empty = await callApi('GET', `dashboard?comparison_id=${comp1.id}`, { token: aliceToken });
  check(
    'TEST A: New comparison starts with 0 files, 0 items, 0 groups, 0 metrics & ignores legacy files',
    create1.status === 201 &&
      comp1.created_by === 'Engineer Alice' &&
      comp1.created_by_employee_id === 'ENG-101' &&
      f1Empty.json.files.length === 0 &&
      g1Empty.json.groups.length === 0 &&
      m1Empty.json.totalFiles === 0 &&
      m1Empty.json.totalItems === 0 &&
      d1Empty.json.insights.length === 0,
  );

  // TEST B: Upload 2 new workbooks into Comparison 1 (WMM + Concrete M-20)
  const bufC1Rj = await buildWorkbookBuffer('SOR', [
    { itemNo: '1.1', desc: 'Providing and laying Wet Mix Macadam (WMM) MoRTH Clause 406 in Comp1', unit: 'cum', qty: 10, rate: 1450 },
    { itemNo: '1.2', desc: 'Providing and laying Cement concrete M-20 grade 1:1.5:3 nominal mix', unit: 'cum', qty: 5, rate: 5800 },
  ]);
  const bufC1Mp = await buildWorkbookBuffer('SOR', [
    { itemNo: '2.1', desc: 'Providing and laying Wet Mix Macadam (WMM) MoRTH Clause 406 compaction', unit: 'cum', qty: 12, rate: 1620 },
  ]);
  const u1 = await uploadAndConfirm(comp1.id, 'Comp1_RJ.xlsx', 'Rajasthan', 'RUIDP', bufC1Rj, aliceToken);
  const u2 = await uploadAndConfirm(comp1.id, 'Comp1_MP.xlsx', 'Madhya Pradesh', 'MP_UADD', bufC1Mp, aliceToken);
  const viewerAttachErr = await callApi('POST', `comparisons/${comp1.id}/attach-file`, { token: viewerToken, body: { file_id: legacyFileId } });
  const g1Data = await callApi('GET', `groups?comparison_id=${comp1.id}`, { token: aliceToken });
  const m1Data = await callApi('GET', `dashboard-metrics?comparison_id=${comp1.id}`, { token: aliceToken });
  const files1Data = await callApi('GET', `files?comparison_id=${comp1.id}`, { token: aliceToken });
  check(
    'TEST B: Only Comparison 1 uploaded workbooks contribute (2 files, 3 items, 2 groups, viewer attach blocked 403)',
    u1.confirm.status === 200 &&
      u2.confirm.status === 200 &&
      viewerAttachErr.status === 403 &&
      files1Data.json.files.length === 2 &&
      m1Data.json.totalItems === 3 &&
      g1Data.json.groups.length === 2 &&
      !files1Data.json.files.some((f) => f.id === legacyFileId),
  );

  // Approve WMM group in Comp 1, then Complete Comp 1
  const wmmGrp1 = g1Data.json.groups.find((g) => /Wet Mix Macadam/i.test(g.canonical_name));
  for (const mem of wmmGrp1.members) {
    await callApi('POST', 'groups/decision', {
      token: aliceToken,
      body: { comparison_id: comp1.id, group_id: wmmGrp1.id, member_id: mem.id, action: 'approved', notes: 'Comp1 verified' },
    });
  }
  const complete1 = await callApi('PATCH', `comparisons/${comp1.id}`, { token: aliceToken, body: { status: 'completed' } });
  const blockedAttach = await callApi('POST', `comparisons/${comp1.id}/attach-file`, { token: aliceToken, body: { file_id: legacyFileId } });

  // TEST C: Create Comparison 2 -> starts empty
  const create2 = await callApi('POST', 'comparisons', { token: aliceToken, body: { name: 'Tender 2 GJ vs MH', reference_code: 'TND-02' } });
  const comp2 = create2.json.comparison;
  const f2Empty = await callApi('GET', `files?comparison_id=${comp2.id}`, { token: aliceToken });
  const g2Empty = await callApi('GET', `groups?comparison_id=${comp2.id}`, { token: aliceToken });
  const m2Empty = await callApi('GET', `dashboard-metrics?comparison_id=${comp2.id}`, { token: aliceToken });
  check(
    'TEST C: Completed Comp1 becomes read-only (409) and Comp2 starts empty',
    complete1.json.comparison.status === 'completed' &&
      blockedAttach.status === 409 &&
      f2Empty.json.files.length === 0 &&
      g2Empty.json.groups.length === 0 &&
      m2Empty.json.totalFiles === 0 &&
      m2Empty.json.totalItems === 0,
  );

  // TEST D: Upload 2 different workbooks into Comp 2 (DI K9 Pipe 200mm GJ vs MH)
  const bufC2Gj = await buildWorkbookBuffer('SOR', [
    { itemNo: 'G1', desc: 'Providing and laying Ductile Iron DI K9 pipe 200mm dia with push fit joint', unit: 'rm', qty: 100, rate: 2150 },
  ]);
  const bufC2Mh = await buildWorkbookBuffer('SOR', [
    { itemNo: 'M1', desc: 'Providing laying and jointing Ductile Iron DI K9 pipes 200mm diameter rubber joint', unit: 'rm', qty: 100, rate: 2390 },
  ]);
  await uploadAndConfirm(comp2.id, 'Comp2_GJ.xlsx', 'Gujarat', 'GWSSB', bufC2Gj, aliceToken);
  await uploadAndConfirm(comp2.id, 'Comp2_MH.xlsx', 'Maharashtra', 'MJP', bufC2Mh, aliceToken);
  const f2Data = await callApi('GET', `files?comparison_id=${comp2.id}`, { token: aliceToken });
  const g2Data = await callApi('GET', `groups?comparison_id=${comp2.id}`, { token: aliceToken });
  const states2 = new Set(f2Data.json.files.map((f) => f.state_name));
  check(
    'TEST D: Comp2 contains strictly GJ & MH records; zero Comp1 (RJ/MP) records appear',
    f2Data.json.files.length === 2 &&
      states2.has('Gujarat') &&
      states2.has('Maharashtra') &&
      !states2.has('Rajasthan') &&
      !states2.has('Madhya Pradesh') &&
      g2Data.json.groups.every((g) => /Ductile Iron/i.test(g.canonical_name)),
  );

  // TEST E: Historical workbook reuse requires explicit user selection and does NOT duplicate physical records or leak approvals
  const histBefore = await callApi('GET', `comparisons/historical-files?exclude_comparison_id=${comp2.id}`, { token: aliceToken });
  const comp1RjCandidate = histBefore.json.candidates.find((c) => c.file.filename === 'Comp1_RJ.xlsx');
  const physicalBeforeAttach = adapter._stats().physicalFiles;
  const itemsBeforeAttach = adapter._stats().totalItems;
  const attachRes = await callApi('POST', `comparisons/${comp2.id}/attach-file`, {
    token: aliceToken,
    body: { file_id: comp1RjCandidate.file.id, source_comparison_id: comp1RjCandidate.source_comparison_id },
  });
  const g2AfterAttach = await callApi('GET', `groups?comparison_id=${comp2.id}`, { token: aliceToken });
  const reusedWmmGroup = g2AfterAttach.json.groups.find((g) => /Wet Mix Macadam/i.test(g.canonical_name));
  const reusedWmmAllPending = Boolean(reusedWmmGroup && reusedWmmGroup.members.every((m) => m.review_status === 'pending'));
  check(
    'TEST E: Explicit historical reuse links with source provenance, 0 duplicate physical records, 0 leaked approvals',
    Boolean(comp1RjCandidate) &&
      comp1RjCandidate.source_comparison_id === comp1.id &&
      comp1RjCandidate.source_comparison_name === 'Tender 1 RJ vs MP' &&
      attachRes.status === 200 &&
      attachRes.json.attached_file.association_type === 'reused_historical' &&
      adapter._stats().physicalFiles === physicalBeforeAttach &&
      adapter._stats().totalItems === itemsBeforeAttach &&
      reusedWmmAllPending,
  );

  // TEST F: Duplicate detection within vs across comparisons + concurrent uploads
  const dupWithinFd = new FormData();
  dupWithinFd.append('comparison_id', comp2.id);
  dupWithinFd.append('file', new File([bufC2Gj], 'Copy_Comp2_GJ.xlsx'));
  const dupWithinRes = await callApi('POST', 'upload', { token: aliceToken, formData: dupWithinFd });

  const create3 = await callApi('POST', 'comparisons', { token: aliceToken, body: { name: 'Tender 3 Duplicate & Revision' } });
  const comp3 = create3.json.comparison;
  const dupAcrossFd = new FormData();
  dupAcrossFd.append('comparison_id', comp3.id);
  dupAcrossFd.append('file', new File([bufC1Mp], 'Same_As_Comp1_MP.xlsx'));
  const dupAcrossRes = await callApi('POST', 'upload', { token: aliceToken, formData: dupAcrossFd });

  // Concurrent identical new uploads into Comp3
  const concBuf = await buildWorkbookBuffer('SOR', [
    { itemNo: 'C1', desc: 'Excavation in hard rock beyond 1.5m upto 3.0m', unit: 'cum', qty: 10, rate: 750 },
  ]);
  const concUp1 = await callApi('POST', 'upload', { token: aliceToken, formData: (() => { const f = new FormData(); f.append('comparison_id', comp3.id); f.append('file', new File([concBuf], 'ConcA.xlsx')); return f; })() });
  const concUp2 = await callApi('POST', 'upload', { token: aliceToken, formData: (() => { const f = new FormData(); f.append('comparison_id', comp3.id); f.append('file', new File([concBuf], 'ConcB.xlsx')); return f; })() });
  const [concConf1, concConf2] = await Promise.all([
    callApi('POST', 'confirm-and-extract', { token: aliceToken, body: { comparison_id: comp3.id, file_id: concUp1.json.file.id, state_name: 'Karnataka', authority_code: 'KRWSSA', gst_basis: 'ex_gst', selected_sheet: 'SOR' } }),
    callApi('POST', 'confirm-and-extract', { token: aliceToken, body: { comparison_id: comp3.id, file_id: concUp2.json.file.id, state_name: 'Karnataka', authority_code: 'KRWSSA', gst_basis: 'ex_gst', selected_sheet: 'SOR' } }),
  ]);
  const concFiles3 = await callApi('GET', `files?comparison_id=${comp3.id}`, { token: aliceToken });
  check(
    'TEST F: Duplicate detection distinguishes current_comparison vs historical_library & concurrent uploads stay atomic',
    dupWithinRes.json.is_duplicate === true &&
      dupWithinRes.json.duplicate_scope === 'current_comparison' &&
      dupAcrossRes.json.is_duplicate === true &&
      dupAcrossRes.json.duplicate_scope === 'historical_library' &&
      dupAcrossRes.json.can_attach_existing === true &&
      (concConf1.json.is_duplicate === true || concConf2.json.is_duplicate === true) &&
      concFiles3.json.files.length === 1,
  );

  // Global revision / independent doc isolation + Archive Audit preservation
  const comp3V2Buf = await buildWorkbookBuffer('SOR', [
    { itemNo: '1.1', desc: 'Providing and laying Wet Mix Macadam (WMM) MoRTH Clause 406 Comp3 v2', unit: 'cum', qty: 10, rate: 1510 },
  ]);
  await uploadAndConfirm(comp3.id, 'Comp1_RJ.xlsx', 'Rajasthan', 'RUIDP', comp3V2Buf, aliceToken);
  const comp1AfterComp3Upload = await callApi('GET', `files?comparison_id=${comp1.id}`, { token: aliceToken });

  const archComp1 = await callApi('PATCH', `comparisons/${comp1.id}`, { token: aliceToken, body: { status: 'archived' } });
  const comp1Audits = await callApi('GET', `audit-logs?comparison_id=${comp1.id}`, { token: aliceToken });
  const comp1GroupsArchived = await callApi('GET', `groups?comparison_id=${comp1.id}`, { token: aliceToken });
  check(
    '3A/3B: Cross-comparison uploads do not deactivate Comp1 files, and Archived Comp1 preserves files, approvals & audits',
    comp1AfterComp3Upload.json.files.filter((f) => f.is_active !== false).length === 2 &&
      archComp1.json.comparison.status === 'archived' &&
      comp1Audits.json.logs.length >= 3 &&
      comp1GroupsArchived.json.groups.some((g) => g.members.every((m) => m.review_status === 'approved')),
  );

  // TEST G: Dashboard, AI Insights & Excel Export scoped strictly to Comp2 (approve Pipe group in Comp2 first)
  const pipeGrp2 = g2AfterAttach.json.groups.find((g) => /Ductile Iron/i.test(g.canonical_name));
  for (const mem of pipeGrp2.members) {
    await callApi('POST', 'groups/decision', {
      token: aliceToken,
      body: { comparison_id: comp2.id, group_id: pipeGrp2.id, member_id: mem.id, action: 'approved', notes: 'Comp2 verified' },
    });
  }
  const comp2Dash = await callApi('GET', `dashboard?comparison_id=${comp2.id}`, { token: aliceToken });
  const comp2Export = await callApi('GET', `export/excel?comparison_id=${comp2.id}`, { token: aliceToken });
  const expWb = new ExcelJS.Workbook();
  await expWb.xlsx.load(comp2Export.buffer);
  const tier1Sheet = expWb.getWorksheet('Tier 1 Comparison');
  const sheetText = [];
  tier1Sheet.eachRow((row) => sheetText.push(row.values.join(' | ')));
  const joinedExport = sheetText.join('\n');
  check(
    'TEST G: Comp2 Dashboard, AI Insights & Excel Export contain Comp2 Pipe item and zero Comp1/Comp3 items',
    comp2Dash.json.rows.length === 1 &&
      /Ductile Iron/i.test(comp2Dash.json.rows[0].canonical_name) &&
      comp2Dash.json.insights.length > 0 &&
      comp2Export.status === 200 &&
      /Ductile Iron/i.test(joinedExport) &&
      !/Madhya Pradesh/i.test(joinedExport),
  );

  // TEST H: Simulated Serverless Cold Start + Browser Reload (clear ALL runtime caches completely)
  clearRuntimeCachesForTest();
  const coldComps = await callApi('GET', 'comparisons', { token: aliceToken });
  const coldF1 = await callApi('GET', `files?comparison_id=${comp1.id}`, { token: aliceToken });
  const coldF2 = await callApi('GET', `files?comparison_id=${comp2.id}`, { token: aliceToken });
  const coldG1 = await callApi('GET', `groups?comparison_id=${comp1.id}`, { token: aliceToken });
  const coldG2 = await callApi('GET', `groups?comparison_id=${comp2.id}`, { token: aliceToken });
  const coldA2 = await callApi('GET', `audit-logs?comparison_id=${comp2.id}`, { token: aliceToken });
  const coldWmm1 = coldG1.json.groups.find((g) => /Wet Mix Macadam/i.test(g.canonical_name));
  const coldWmm2 = coldG2.json.groups.find((g) => /Wet Mix Macadam/i.test(g.canonical_name));
  const coldPipe2 = coldG2.json.groups.find((g) => /Ductile Iron/i.test(g.canonical_name));
  check(
    'TEST H: After clearing all runtime caches (cold start), Comp1 & Comp2 isolation, files, approvals & audits persist identically',
    coldComps.json.comparisons.length === 4 &&
      coldF1.json.files.length === 2 &&
      coldF2.json.files.length === 3 &&
      coldWmm1.members.every((m) => m.review_status === 'approved') &&
      coldWmm2.members.every((m) => m.review_status === 'pending') &&
      coldPipe2.members.every((m) => m.review_status === 'approved') &&
      coldA2.json.logs.length >= 3,
  );

  // ── 3. Read-Only Live Preview PostgreSQL Revalidation (Zero Writes!) ──
  setComparisonPersistenceAdapterForTest(null);
  clearRuntimeCachesForTest();

  const dbUrl = (process.env.DATABASE_URL || '').trim();
  if (!dbUrl) {
    console.log('  [SKIP] 3.1/3.2 Live Preview PostgreSQL checks skipped (DATABASE_URL not set in environment).');
    console.log(`\n=== SUMMARY: ${passed} PASSED, ${failed} FAILED ===`);
    if (failed > 0) process.exit(1);
    return;
  }
  const pool = new Pool({ connectionString: dbUrl, ssl: { rejectUnauthorized: false }, connectionTimeoutMillis: 10000 });
  const baselineSql = `SELECT
    (SELECT count(*)::int FROM public.sor_files) AS sor_files,
    (SELECT count(*)::int FROM public.sor_items) AS sor_items,
    (SELECT count(*)::int FROM public.sor_item_groups) AS sor_item_groups,
    (SELECT count(*)::int FROM public.sor_item_group_members) AS sor_item_group_members`;

  try {
    const baseBefore = (await pool.query(baselineSql)).rows[0];
    const liveFilesRows = (await pool.query('SELECT * FROM public.sor_files WHERE is_test = false ORDER BY created_at ASC')).rows;
    const liveItemsRows = (await pool.query('SELECT * FROM public.sor_items WHERE is_test = false ORDER BY source_row ASC')).rows;

    const roFiles = liveFilesRows.map((r) => ({
      id: r.id,
      filename: r.filename,
      file_size: r.file_size,
      storage_path: r.storage_path || undefined,
      state_confirmed: Boolean(r.state_confirmed),
      state_name: r.state_name,
      authority_code: r.authority_code,
      sor_year: r.sor_year,
      gst_basis: r.gst_basis,
      selected_sheet: r.selected_sheet,
      extracted_items_count: r.extracted_items_count,
      skipped_rows_count: r.skipped_rows_count,
      status: r.status,
      document_key: r.document_key || undefined,
      is_active: Boolean(r.is_active),
      is_test: Boolean(r.is_test),
      created_at: new Date(r.created_at).toISOString(),
    }));
    const roItems = liveItemsRows.map((r) => ({
      id: r.id,
      file_id: r.file_id,
      state_name: r.state_name,
      item_no: r.item_no,
      raw_description: r.raw_description,
      parent_description: r.parent_description,
      section_heading: r.section_heading,
      full_description: r.full_description,
      unit: r.unit,
      unit_norm: r.unit_norm,
      quantity: r.quantity !== null ? Number(r.quantity) : null,
      rate_as_stated: r.rate_as_stated !== null ? Number(r.rate_as_stated) : null,
      rate_ex_gst: r.rate_ex_gst !== null ? Number(r.rate_ex_gst) : null,
      rate_incl_gst: r.rate_incl_gst !== null ? Number(r.rate_incl_gst) : null,
      gst_basis: r.gst_basis,
      amount: r.amount !== null ? Number(r.amount) : null,
      category: r.category,
      is_addon: r.is_addon,
      is_percentage_based: r.is_percentage_based,
      is_lump_sum: r.is_lump_sum,
      rate_derived: r.rate_derived,
      flag_notes: r.flag_notes,
      sheet_name: r.sheet_name,
      source_row: r.source_row,
    }));

    const roAdapter = createDurableMockAdapter({ seedFiles: roFiles, seedItems: roItems });
    setComparisonPersistenceAdapterForTest(roAdapter);
    clearRuntimeCachesForTest();

    // Fresh empty comparison on live read-only baseline MUST have 0 files/groups/metrics
    const freshRo = await callApi('POST', 'comparisons', { token: aliceToken, body: { name: 'ReadOnly Empty Workspace' } });
    const freshMetrics = await callApi('GET', `dashboard-metrics?comparison_id=${freshRo.json.comparison.id}`, { token: aliceToken });

    // Legacy Historical Baseline comparison MUST preserve 291 / 28 / 141-141-167 / 3 MP excavation bands / AI attribution
    const legGroups = await callApi('GET', `groups?comparison_id=${LEGACY_BASELINE_COMPARISON_ID}&page=1&pageSize=10`, { token: aliceToken });
    const legMetrics = await callApi('GET', `dashboard-metrics?comparison_id=${LEGACY_BASELINE_COMPARISON_ID}`, { token: aliceToken });
    const legFilesUnp = await callApi('GET', `files?comparison_id=${LEGACY_BASELINE_COMPARISON_ID}`, { token: aliceToken });
    const legFilesPag = await callApi('GET', `files?comparison_id=${LEGACY_BASELINE_COMPARISON_ID}&page=1&pageSize=10`, { token: aliceToken });
    const legDash = await callApi('GET', `dashboard?comparison_id=${LEGACY_BASELINE_COMPARISON_ID}`, { token: aliceToken });

    const fMap = new Map(roFiles.map((f) => [f.id, f]));
    const { groups: engGroups } = buildCanonicalGroups(
      filterEligibleItems(roItems.map((it) => ({ ...it, filename: fMap.get(it.file_id)?.filename }))).eligible,
      { comparisonId: LEGACY_BASELINE_COMPARISON_ID },
    );
    const mpExc = engGroups.filter((g) => g.category === 'Excavation' && /70%\s*\(i\.e\.\s*132492\.05cum\)/i.test(g.canonical_name));
    const countMap = (arr) => Object.fromEntries(arr.map((f) => [f.filename, f.group_membership_count]));
    const uCounts = countMap(legFilesUnp.json.files);
    const pCounts = countMap(legFilesPag.json.data);
    const highCostIns = (legDash.json.insights || []).find((i) => i.id === 'ins_high_cost_cat_source');

    const baseAfter = (await pool.query(baselineSql)).rows[0];
    check(
      '3.1 Live Preview RO: Empty workspace returns 0 while Legacy Baseline preserves 291 groups, 28 conflicts, 3 MP excavation bands, 141/141/167 counts & Rajasthan-only insights',
      freshMetrics.json.totalFiles === 0 &&
        freshMetrics.json.totalGroups === 0 &&
        engGroups.length === 291 &&
        legGroups.json.pagination.total === 291 &&
        legMetrics.json.totalGroups === 291 &&
        legMetrics.json.conflictCount === 28 &&
        mpExc.length >= 3 &&
        uCounts['sample_ruidp.xlsx'] === 141 &&
        uCounts['RUIDP SOR working DLB.xlsx'] === 141 &&
        uCounts['sample_mp.xlsx'] === 167 &&
        pCounts['sample_mp.xlsx'] === 167 &&
        Boolean(highCostIns) &&
        !highCostIns.workbooks_and_authorities.some((w) => w.includes('sample_mp.xlsx')),
      `groups=${engGroups.length}/${legMetrics.json.totalGroups}, conflicts=${legMetrics.json.conflictCount}, counts=${JSON.stringify(uCounts)}`,
    );
    check(
      '3.2 Live Preview PostgreSQL baseline untouched (read-only SELECT only: 3 / 635 / 210 / 243)',
      baseBefore.sor_files === 3 &&
        baseAfter.sor_files === 3 &&
        baseAfter.sor_items === 635 &&
        baseAfter.sor_item_groups === 210 &&
        baseAfter.sor_item_group_members === 243,
      JSON.stringify(baseAfter),
    );
  } finally {
    setComparisonPersistenceAdapterForTest(null);
    clearRuntimeCachesForTest();
    await pool.end();
  }

  console.log(`\n=== SUMMARY: ${passed} PASSED, ${failed} FAILED ===`);
  if (failed > 0) process.exit(1);
}

run().catch((err) => {
  console.error('ISOLATION SUITE CRASHED:', err);
  process.exit(1);
});
