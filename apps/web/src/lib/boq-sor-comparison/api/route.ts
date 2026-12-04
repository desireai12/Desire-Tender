// API Route Handler for BOQ SOR Comparison Module.
// Self-contained and isolated from existing app routes.
import crypto from 'crypto';
import { NextResponse } from 'next/server';
import ExcelJS from 'exceljs';
import { enforceApiAuth } from '../auth';
import {
  detectStateAndAuthority,
  addAuthorityMapping,
  getAuthorityMappings,
  resetAuthorityMappings,
  detectSorYear,
  detectSorYearDetailed,
  detectDiscipline,
  computeDocumentKey,
  getAuthoritiesByState,
  loadPersistedAuthorityMappings,
} from '../stateAuthorityRegistry';
import { rankSheets } from '../sheetScorer';
import { detectColumns } from '../headerDetector';
import { extractItemsFromSheet } from '../itemExtractor';
import { consolidateStateItems } from '../stateConsolidator';
import { buildCanonicalGroups, filterEligibleItems } from '../matchingEngine';
import { buildComparisonDataset } from '../comparisonEngine';
import { generateVerifiedInsights } from '../insightsEngine';
import { generateComparisonWorkbookBuffer } from '../excelExporter';
import {
  LEGACY_BASELINE_COMPARISON_ID,
  saveFileAndItemsAtomic,
  isPersistentDbRequired,
  saveCanonicalGroup,
  persistApprovedMapping,
  getApprovedMapping,
  getAllApprovedMappings,
  computeMappingHash,
  logAuditAction,
  getAuditLogs,
  getAuditLogsForComparisonFromDb,
  addUnitConversion,
  getUnitConversion,
  purgeProjectData,
  loadFilesFromDb,
  loadExtractedItemsFromDb,
  loadExtractedItemsForFileFromDb,
  loadSkippedRowsFromDb,
  findFileById,
  findFileByFingerprint,
  setActiveVersionInDb,
  archiveFileInDb,
  restoreFileInDb,
  classifySorFile,
  annotateSorFiles,
  saveAuthorityMappingToDb,
  loadAuthorityMappingsFromDb,
  getPaginatedItemsFromDb,
  getPaginatedGroupsFromDb,
  getPaginatedFilesFromDb,
  getDashboardMetricsFromDb,
  createComparisonInDb,
  listComparisonsFromDb,
  getComparisonByIdFromDb,
  updateComparisonInDb,
  attachFileToComparisonInDb,
  detachFileFromComparisonInDb,
  getComparisonFilesFromDb,
  listHistoricalFilesForReuseFromDb,
  loadComparisonGroupsFromDb,
} from '../db';
import type {
  ComparisonStatus,
  DashboardMetricSummary,
  GstBasis,
  HistoricalFileReuseCandidate,
  MatchClass,
  PaginatedResult,
  PaginationParams,
  ReviewStatus,
  SorComparisonRecord,
  SorFileRecord,
  SorItemRecord,
  SkippedRowRecord,
  SorItemGroupRecord,
  SorItemGroupMemberRecord,
  SorMatchAuditRecord,
} from '../types';

const UUID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;

// Scoped runtime caches (re-hydrated cleanly from PostgreSQL on cold start; never authoritative)
const memoryFiles = new Map<string, SorFileRecord>();
const memoryItems = new Map<string, SorItemRecord[]>();
const memorySkipped = new Map<string, SkippedRowRecord[]>();
const memoryFileBuffers = new Map<string, Buffer>();
const memoryComparisons = new Map<string, SorComparisonRecord>();
const memoryComparisonFiles = new Map<string, SorFileRecord[]>();
const memoryGroupsByComparison = new Map<string, Map<string, SorItemGroupRecord>>();
const memoryAuditLogsByComparison = new Map<string, SorMatchAuditRecord[]>();
let authoritiesHydrated = false;

export function clearRuntimeCachesForTest(): void {
  memoryFiles.clear();
  memoryItems.clear();
  memorySkipped.clear();
  memoryFileBuffers.clear();
  memoryComparisons.clear();
  memoryComparisonFiles.clear();
  memoryGroupsByComparison.clear();
  memoryAuditLogsByComparison.clear();
  authoritiesHydrated = false;
}

function paginateArray<T>(items: T[], page: number, pageSize: number): PaginatedResult<T> {
  const safePage = Math.max(1, page);
  const safePageSize = Math.min(100, Math.max(10, pageSize));
  const total = items.length;
  const totalPages = Math.ceil(total / safePageSize);
  const offset = (safePage - 1) * safePageSize;
  const data = items.slice(offset, offset + safePageSize);
  return {
    data,
    pagination: {
      total,
      page: safePage,
      pageSize: safePageSize,
      totalPages,
      hasNextPage: safePage < totalPages,
      hasPrevPage: safePage > 1,
    },
  };
}

async function ensureAuthoritiesHydrated(): Promise<void> {
  if (authoritiesHydrated) return;
  authoritiesHydrated = true;
  try {
    const dbAuthorities = await loadAuthorityMappingsFromDb();
    if (dbAuthorities.length > 0) {
      loadPersistedAuthorityMappings(dbAuthorities);
    }
  } catch (e) {
    console.warn('Failed to hydrate authority mappings from DB:', e);
  }
}

async function resolveAndHydrateComparison(comparisonId: string): Promise<SorComparisonRecord | null> {
  if (!UUID_PATTERN.test(comparisonId)) return null;
  let comp = memoryComparisons.get(comparisonId) || null;
  if (!comp) {
    try {
      comp = await getComparisonByIdFromDb(comparisonId);
      if (comp) memoryComparisons.set(comparisonId, comp);
    } catch {
      comp = null;
    }
  }
  if (!comp) return null;

  if (!memoryComparisonFiles.has(comparisonId)) {
    try {
      const dbCompFiles = await getComparisonFilesFromDb(comparisonId);
      memoryComparisonFiles.set(comparisonId, dbCompFiles);
      for (const f of dbCompFiles) {
        memoryFiles.set(f.id, f);
      }
    } catch {
      memoryComparisonFiles.set(comparisonId, []);
    }
  }

  const attachedFiles = memoryComparisonFiles.get(comparisonId) || [];
  for (const f of attachedFiles) {
    if (f.is_active !== false && f.status === 'extracted' && !memoryItems.has(f.id)) {
      try {
        const items = await loadExtractedItemsForFileFromDb(f.id);
        memoryItems.set(f.id, items);
      } catch {
        // Keep empty on DB failure
      }
    }
  }

  return comp;
}

async function ensureComparisonGroupsHydrated(comparisonId: string, forceRefresh = false): Promise<Map<string, SorItemGroupRecord>> {
  const existingMap = memoryGroupsByComparison.get(comparisonId);
  if (existingMap && !forceRefresh) {
    return existingMap;
  }

  const groupMap = new Map<string, SorItemGroupRecord>();
  const compFiles = memoryComparisonFiles.get(comparisonId) || [];
  const extractedItems: (SorItemRecord & { filename?: string })[] = [];

  for (const file of compFiles) {
    if (
      file.is_test === true ||
      file.status !== 'extracted' ||
      !file.state_confirmed ||
      file.gst_basis === 'unknown' ||
      file.is_active === false ||
      file.comparison_is_active === false
    ) {
      continue;
    }
    const items = memoryItems.get(file.id) || [];
    for (const it of items) {
      extractedItems.push({ ...it, filename: file.filename });
    }
  }

  if (extractedItems.length === 0) {
    memoryGroupsByComparison.set(comparisonId, groupMap);
    return groupMap;
  }

  const { eligible } = filterEligibleItems(extractedItems);
  const { groups: freshGroups } = buildCanonicalGroups(eligible, { comparisonId });

  // Restore decisions/conflict resolutions strictly from this comparison's own persisted groups
  // NEVER reuse global sor_approved_mappings across separate comparisons
  let persistedGroups: SorItemGroupRecord[] = [];
  try {
    persistedGroups = await loadComparisonGroupsFromDb(comparisonId);
  } catch {
    persistedGroups = [];
  }

  const persistedMemberByItem = new Map<string, SorItemGroupMemberRecord>();
  const persistedByGroupId = new Map<string, SorItemGroupRecord>();
  for (const pg of persistedGroups) {
    persistedByGroupId.set(pg.id, pg);
    for (const pm of pg.members || []) {
      if (pm.item_id) persistedMemberByItem.set(pm.item_id, pm);
    }
  }

  for (const fg of freshGroups) {
    const pg = persistedByGroupId.get(fg.id);
    if (pg?.attributes && Object.keys(pg.attributes).length > 0) {
      fg.attributes = { ...fg.attributes, ...pg.attributes };
    }
    if (fg.members) {
      for (const mem of fg.members) {
        const persistedMem =
          (pg?.members || []).find((pm) => pm.id === mem.id || pm.item_id === mem.item_id) ||
          (mem.item_id ? persistedMemberByItem.get(mem.item_id) : undefined);
        if (persistedMem) {
          mem.review_status = persistedMem.review_status;
          mem.match_class = persistedMem.match_class;
          mem.reviewer_notes = persistedMem.reviewer_notes ?? null;
          mem.reviewed_by = persistedMem.reviewed_by ?? null;
          mem.reviewed_at = persistedMem.reviewed_at ?? null;
          if (persistedMem.state_rate_status === 'consolidated' && persistedMem.selected_rate_ex_gst != null) {
            mem.state_rate_status = 'consolidated';
            mem.selected_rate_ex_gst = persistedMem.selected_rate_ex_gst;
          }
        }
      }
    }
    groupMap.set(fg.id, fg);
  }

  memoryGroupsByComparison.set(comparisonId, groupMap);
  return groupMap;
}

function computeGroupMembershipCounts(comparisonId: string, compFiles: SorFileRecord[]): Map<string, number> {
  const activeByFilename = new Map<string, string[]>();
  const activeIds = new Set<string>();
  for (const f of compFiles) {
    if (f.is_active !== false && f.comparison_is_active !== false && f.is_test !== true && f.status === 'extracted') {
      activeIds.add(f.id);
      const arr = activeByFilename.get(f.filename) || [];
      arr.push(f.id);
      activeByFilename.set(f.filename, arr);
    }
  }

  const groupMap = memoryGroupsByComparison.get(comparisonId);
  const membershipCounts = new Map<string, number>();
  if (!groupMap) return membershipCounts;

  for (const g of Array.from(groupMap.values())) {
    if (g.status !== 'active') continue;
    const seenFiles = new Set<string>();
    for (const m of g.members || []) {
      const candidateIds = new Set<string>();
      if (Array.isArray(m.source_file_ids)) {
        for (const fid of m.source_file_ids) {
          if (fid) candidateIds.add(fid);
        }
      }
      if (m.file_id) candidateIds.add(m.file_id);
      if (Array.isArray(m.source_files)) {
        for (const fn of m.source_files) {
          for (const matchedId of activeByFilename.get(fn) || []) {
            candidateIds.add(matchedId);
          }
        }
      }
      for (const fid of Array.from(candidateIds)) {
        if (activeIds.has(fid)) {
          seenFiles.add(fid);
        }
      }
    }
    for (const fid of Array.from(seenFiles)) {
      membershipCounts.set(fid, (membershipCounts.get(fid) || 0) + 1);
    }
  }
  return membershipCounts;
}

function getAnnotatedComparisonFiles(comparisonId: string): SorFileRecord[] {
  const rawList = (memoryComparisonFiles.get(comparisonId) || []).filter(
    (f) => f.is_test !== true && f.status !== 'pending_confirmation',
  );
  const annotated = annotateSorFiles(rawList);
  const membershipCounts = computeGroupMembershipCounts(comparisonId, annotated);
  return annotated.map((f) => {
    const isActiveInComparison = f.is_active !== false && f.comparison_is_active !== false;
    return {
      ...f,
      comparison_id: comparisonId,
      is_active: isActiveInComparison,
      active_items_count: isActiveInComparison ? (memoryItems.get(f.id)?.length ?? f.extracted_items_count ?? 0) : 0,
      group_membership_count: isActiveInComparison ? (membershipCounts.get(f.id) || 0) : 0,
    };
  });
}

function getAuthenticatedActor(session: any): { name: string; employeeId: string } {
  const employeeId = String(session?.employee_id || '').trim();
  const fullName = String(session?.full_name || '').trim();
  return {
    name: fullName || employeeId,
    employeeId,
  };
}

function isComparisonReadOnly(comparison: SorComparisonRecord): boolean {
  return (
    comparison.is_legacy_baseline ||
    comparison.status === 'completed' ||
    comparison.status === 'archived' ||
    comparison.status === 'historical'
  );
}

function extractComparisonIdParam(url: URL, body?: any): { comparisonId?: string; errorResponse?: Response } {
  const raw = (body?.comparison_id ?? url.searchParams.get('comparison_id') ?? '').toString().trim();
  if (!raw) {
    return {
      errorResponse: NextResponse.json(
        { error: 'comparison_id is required to access or modify a comparison workspace.', code: 'COMPARISON_ID_REQUIRED' },
        { status: 400 },
      ),
    };
  }
  if (!UUID_PATTERN.test(raw)) {
    return {
      errorResponse: NextResponse.json(
        { error: `Invalid comparison_id UUID "${raw}".`, code: 'INVALID_COMPARISON_ID' },
        { status: 400 },
      ),
    };
  }
  return { comparisonId: raw };
}

function hasFileMutationPermission(session: any): boolean {
  const role = String(session?.role || '').toLowerCase();
  if (!role) return false;
  return !['viewer', 'readonly', 'read_only', 'guest'].includes(role);
}

function isAdminUser(session: any): boolean {
  const role = String(session?.role || '').toLowerCase();
  return role === 'administrator' || role === 'admin';
}

function pushComparisonAuditLog(comparisonId: string, entry: SorMatchAuditRecord): void {
  const list = memoryAuditLogsByComparison.get(comparisonId) || [];
  list.unshift({ ...entry, comparison_id: comparisonId });
  memoryAuditLogsByComparison.set(comparisonId, list);
}

export async function handleSorComparisonRoute(
  req: Request,
  env: { supabaseUrl: string; serviceKey: string },
): Promise<Response> {
  const url = new URL(req.url);
  const subPath = url.pathname.replace(/^\/api\/v1\/sor-comparison\/?/, '');
  const method = req.method;

  // Enforce session authentication identical to rest of the API
  const { session, errorResponse } = await enforceApiAuth(req);
  if (errorResponse) return errorResponse;
  const actor = getAuthenticatedActor(session);
  if (!actor.name || !actor.employeeId) {
    return NextResponse.json(
      { error: 'Authenticated user identity is required.', code: 'INVALID_USER_IDENTITY' },
      { status: 401 },
    );
  }

  await ensureAuthoritiesHydrated();

  try {
    // 0. Comparison Workspace Lifecycle & Historical File Reuse (Phase 4.3.9.39.1)
    if (method === 'GET' && subPath === 'comparisons') {
      const includeArchived = url.searchParams.get('include_archived') !== 'false';
      let comparisons: SorComparisonRecord[] = [];
      try {
        comparisons = await listComparisonsFromDb(includeArchived);
      } catch (dbErr) {
        if (isPersistentDbRequired()) {
          return NextResponse.json(
            { error: 'Failed to list comparisons from database.', code: 'DB_LIST_COMPARISONS_FAILED' },
            { status: 503 },
          );
        }
      }
      if (!isPersistentDbRequired() && comparisons.length === 0 && memoryComparisons.size > 0) {
        comparisons = Array.from(memoryComparisons.values()).filter((c) =>
          includeArchived ? true : c.status !== 'archived',
        );
      }
      for (const c of comparisons) {
        memoryComparisons.set(c.id, c);
      }
      return NextResponse.json({ comparisons });
    }

    if (method === 'POST' && subPath === 'comparisons') {
      if (!hasFileMutationPermission(session)) {
        return NextResponse.json(
          { error: 'Forbidden: Only authorized engineers or administrators can create comparison workspaces.' },
          { status: 403 },
        );
      }
      const body = await req.json().catch(() => ({}));
      const rawName = typeof body.name === 'string' ? body.name.trim() : '';
      const name = rawName || `BOQ/SOR Comparison ${new Date().toISOString().slice(0, 16).replace('T', ' ')}`;
      const referenceCode = typeof body.reference_code === 'string' && body.reference_code.trim()
        ? body.reference_code.trim()
        : null;

      let created: SorComparisonRecord;
      try {
        created = await createComparisonInDb({
          name,
          reference_code: referenceCode,
          status: 'draft',
          created_by: actor.name,
          created_by_employee_id: actor.employeeId,
        });
      } catch (dbErr: any) {
        if (isPersistentDbRequired()) {
          return NextResponse.json(
            { error: 'Failed to create comparison workspace in database.', code: dbErr?.code || 'DB_CREATE_COMPARISON_FAILED' },
            { status: 503 },
          );
        }
        created = {
          id: crypto.randomUUID(),
          name,
          reference_code: referenceCode,
          status: 'draft',
          is_legacy_baseline: false,
          is_test: false,
          created_by: actor.name,
          created_by_employee_id: actor.employeeId,
          created_at: new Date().toISOString(),
          updated_at: new Date().toISOString(),
          file_count: 0,
          active_file_count: 0,
          states_list: [],
        };
      }

      memoryComparisons.set(created.id, created);
      memoryComparisonFiles.set(created.id, []);
      memoryGroupsByComparison.set(created.id, new Map());

      const auditEntry: SorMatchAuditRecord = {
        id: crypto.randomUUID(),
        comparison_id: created.id,
        action: 'created',
        actor: actor.name,
        new_value: { name: created.name, reference_code: created.reference_code, status: created.status },
        notes: `Created empty comparison workspace "${created.name}"`,
        created_at: new Date().toISOString(),
      };
      pushComparisonAuditLog(created.id, auditEntry);
      await logAuditAction(auditEntry).catch(() => {});

      return NextResponse.json(
        {
          comparison: created,
          files: [],
          metrics: {
            comparison_id: created.id,
            totalItems: 0,
            totalGroups: 0,
            totalStates: 0,
            statesList: [],
            totalFiles: 0,
            activeFilesCount: 0,
            sampleFilesCount: 0,
            archivedFilesCount: 0,
            tier1Count: 0,
            tier2Count: 0,
            conflictCount: 0,
            pendingReviewCount: 0,
            approvedReviewCount: 0,
            rejectedReviewCount: 0,
            stateCounts: {},
            categoryDistribution: [],
          },
        },
        { status: 201 },
      );
    }

    if (method === 'GET' && subPath === 'comparisons/historical-files') {
      const excludeCompId = (url.searchParams.get('exclude_comparison_id') || url.searchParams.get('comparison_id') || '').trim();
      if (!excludeCompId || !UUID_PATTERN.test(excludeCompId)) {
        return NextResponse.json(
          { error: 'Valid exclude_comparison_id UUID is required.', code: 'COMPARISON_ID_REQUIRED' },
          { status: 400 },
        );
      }

      let candidates: HistoricalFileReuseCandidate[] = [];
      try {
        candidates = await listHistoricalFilesForReuseFromDb(excludeCompId);
      } catch (dbErr: any) {
        if (isPersistentDbRequired()) {
          return NextResponse.json(
            { error: 'Failed to load historical workbooks.', code: dbErr?.code || 'DB_HISTORICAL_FILES_FAILED' },
            { status: 503 },
          );
        }
      }

      if (!isPersistentDbRequired() && candidates.length === 0) {
        const currentIds = new Set(
          (memoryComparisonFiles.get(excludeCompId) || [])
            .filter((f) => f.is_active !== false && f.comparison_is_active !== false)
            .map((f) => f.id),
        );
        const seenFileIds = new Set<string>();
        for (const [compId, cFiles] of Array.from(memoryComparisonFiles.entries())) {
          if (compId === excludeCompId) continue;
          const comp = memoryComparisons.get(compId);
          for (const f of cFiles) {
            if (currentIds.has(f.id) || seenFileIds.has(f.id) || f.status !== 'extracted' || f.is_test === true) continue;
            seenFileIds.add(f.id);
            candidates.push({
              file: classifySorFile(f),
              source_comparison_id: compId,
              source_comparison_name: comp?.name || null,
              source_comparison_status: comp?.status || null,
              association_type: f.association_type,
              added_at: f.added_at || f.created_at,
            });
          }
        }
      }

      return NextResponse.json({ candidates });
    }

    const compAttachMatch = subPath.match(/^comparisons\/([^/]+)\/attach-file$/);
    if (method === 'POST' && compAttachMatch) {
      if (!hasFileMutationPermission(session)) {
        return NextResponse.json(
          { error: 'Forbidden: Only authorized engineers or administrators can attach workbooks to a comparison.' },
          { status: 403 },
        );
      }
      const comparisonId = compAttachMatch[1];
      if (!UUID_PATTERN.test(comparisonId)) {
        return NextResponse.json({ error: 'Invalid comparison ID', code: 'INVALID_COMPARISON_ID' }, { status: 400 });
      }
      const comparison = await resolveAndHydrateComparison(comparisonId);
      if (!comparison) {
        return NextResponse.json({ error: 'Comparison not found', code: 'COMPARISON_NOT_FOUND' }, { status: 404 });
      }
      if (isComparisonReadOnly(comparison)) {
        return NextResponse.json(
          { error: `Cannot attach files to a ${comparison.status} comparison.`, code: 'COMPARISON_READ_ONLY' },
          { status: 409 },
        );
      }

      const body = await req.json().catch(() => ({}));
      const fileId = typeof body?.file_id === 'string' ? body.file_id.trim() : '';
      if (!fileId || !UUID_PATTERN.test(fileId)) {
        return NextResponse.json({ error: 'Valid file_id UUID is required.' }, { status: 400 });
      }

      let targetFile = memoryFiles.get(fileId) || null;
      if (!targetFile) {
        targetFile = await findFileById(fileId).catch(() => null);
      }
      if (!targetFile || targetFile.is_test === true || targetFile.status !== 'extracted') {
        return NextResponse.json({ error: 'Historical workbook not found or not extracted.' }, { status: 404 });
      }

      const sourceComparisonId =
        typeof body?.source_comparison_id === 'string' && UUID_PATTERN.test(body.source_comparison_id)
          ? body.source_comparison_id
          : null;

      try {
        await attachFileToComparisonInDb({
          comparison_id: comparisonId,
          file_id: fileId,
          association_type: 'reused_historical',
          source_comparison_id: sourceComparisonId,
          added_by: actor.name,
          added_by_employee_id: actor.employeeId,
        });
      } catch (dbErr: any) {
        if (isPersistentDbRequired()) {
          return NextResponse.json(
            { error: 'Failed to attach historical file to comparison.', code: dbErr?.code || 'DB_ATTACH_FILE_FAILED' },
            { status: 503 },
          );
        }
      }

      // Hydrate items for attached file (never duplicating sor_files / sor_items rows)
      memoryFiles.set(fileId, targetFile);
      if (!memoryItems.has(fileId)) {
        const items = await loadExtractedItemsForFileFromDb(fileId).catch(() => []);
        memoryItems.set(fileId, items);
      }

      const srcComp = sourceComparisonId ? await getComparisonByIdFromDb(sourceComparisonId).catch(() => memoryComparisons.get(sourceComparisonId) || null) : null;
      const attachedRecord: SorFileRecord = classifySorFile({
        ...targetFile,
        is_active: true,
        comparison_id: comparisonId,
        comparison_is_active: true,
        association_type: 'reused_historical',
        source_comparison_id: sourceComparisonId,
        source_comparison_name: srcComp?.name || null,
        added_by: actor.name,
        added_at: new Date().toISOString(),
      });

      const currentList = (memoryComparisonFiles.get(comparisonId) || []).filter((f) => f.id !== fileId);
      currentList.push(attachedRecord);
      memoryComparisonFiles.set(comparisonId, currentList);

      if (comparison.status === 'draft') {
        comparison.status = 'active';
        memoryComparisons.set(comparisonId, comparison);
      }

      await ensureComparisonGroupsHydrated(comparisonId, true);

      const auditEntry: SorMatchAuditRecord = {
        id: crypto.randomUUID(),
        comparison_id: comparisonId,
        action: 'modified',
        actor: actor.name,
        new_value: { attached_file_id: fileId, filename: targetFile.filename, association_type: 'reused_historical', source_comparison_id: sourceComparisonId },
        notes: `Explicitly reused historical workbook "${targetFile.filename}" without duplicating extraction records`,
        created_at: new Date().toISOString(),
      };
      pushComparisonAuditLog(comparisonId, auditEntry);
      await logAuditAction(auditEntry).catch(() => {});

      const filesList = getAnnotatedComparisonFiles(comparisonId);
      return NextResponse.json({
        success: true,
        attached_file: filesList.find((f) => f.id === fileId) || attachedRecord,
        files: filesList,
      });
    }

    const compDetachMatch = subPath.match(/^comparisons\/([^/]+)\/detach-file$/);
    if (method === 'POST' && compDetachMatch) {
      if (!hasFileMutationPermission(session)) {
        return NextResponse.json(
          { error: 'Forbidden: Only authorized engineers or administrators can remove workbooks from a comparison.' },
          { status: 403 },
        );
      }
      const comparisonId = compDetachMatch[1];
      if (!UUID_PATTERN.test(comparisonId)) {
        return NextResponse.json({ error: 'Invalid comparison ID', code: 'INVALID_COMPARISON_ID' }, { status: 400 });
      }
      const comparison = await resolveAndHydrateComparison(comparisonId);
      if (!comparison) {
        return NextResponse.json({ error: 'Comparison not found', code: 'COMPARISON_NOT_FOUND' }, { status: 404 });
      }
      if (isComparisonReadOnly(comparison)) {
        return NextResponse.json(
          { error: `Cannot modify files in a ${comparison.status} comparison.`, code: 'COMPARISON_READ_ONLY' },
          { status: 409 },
        );
      }

      const body = await req.json().catch(() => ({}));
      const fileId = typeof body?.file_id === 'string' ? body.file_id.trim() : '';
      if (!fileId || !UUID_PATTERN.test(fileId)) {
        return NextResponse.json({ error: 'Valid file_id UUID is required.' }, { status: 400 });
      }

      try {
        await detachFileFromComparisonInDb({
          comparison_id: comparisonId,
          file_id: fileId,
          removed_by: actor.name,
        });
      } catch (dbErr: any) {
        if (isPersistentDbRequired()) {
          return NextResponse.json(
            { error: 'Failed to detach file from comparison.', code: dbErr?.code || 'DB_DETACH_FILE_FAILED' },
            { status: 503 },
          );
        }
      }

      const updated = (memoryComparisonFiles.get(comparisonId) || []).map((f) =>
        f.id === fileId ? { ...f, is_active: false, comparison_is_active: false } : f,
      );
      memoryComparisonFiles.set(comparisonId, updated);
      await ensureComparisonGroupsHydrated(comparisonId, true);

      const auditEntry: SorMatchAuditRecord = {
        id: crypto.randomUUID(),
        comparison_id: comparisonId,
        action: 'modified',
        actor: actor.name,
        old_value: { file_id: fileId, is_active: true },
        new_value: { file_id: fileId, is_active: false },
        notes: `Detached workbook ${fileId} from comparison without modifying global library or other comparisons`,
        created_at: new Date().toISOString(),
      };
      pushComparisonAuditLog(comparisonId, auditEntry);
      await logAuditAction(auditEntry).catch(() => {});

      return NextResponse.json({
        success: true,
        files: getAnnotatedComparisonFiles(comparisonId),
      });
    }

    const compSingleMatch = subPath.match(/^comparisons\/([^/]+)$/);
    if (compSingleMatch && (method === 'GET' || method === 'PATCH')) {
      const comparisonId = compSingleMatch[1];
      if (!UUID_PATTERN.test(comparisonId)) {
        return NextResponse.json({ error: 'Invalid comparison ID', code: 'INVALID_COMPARISON_ID' }, { status: 400 });
      }
      const comparison = await resolveAndHydrateComparison(comparisonId);
      if (!comparison) {
        return NextResponse.json({ error: 'Comparison not found', code: 'COMPARISON_NOT_FOUND' }, { status: 404 });
      }

      if (method === 'GET') {
        await ensureComparisonGroupsHydrated(comparisonId);
        return NextResponse.json({
          comparison,
          files: getAnnotatedComparisonFiles(comparisonId),
        });
      }

      // PATCH /comparisons/:id
      if (!hasFileMutationPermission(session)) {
        return NextResponse.json(
          { error: 'Forbidden: Only authorized engineers or administrators can update comparisons.' },
          { status: 403 },
        );
      }
      if (comparison.is_legacy_baseline) {
        return NextResponse.json(
          { error: 'Legacy Historical Baseline comparison is preserved read-only.', code: 'COMPARISON_READ_ONLY' },
          { status: 409 },
        );
      }
      const body = await req.json().catch(() => ({}));
      const validStatuses: ComparisonStatus[] = ['draft', 'active', 'completed', 'archived'];
      if (body.status !== undefined && !validStatuses.includes(body.status)) {
        return NextResponse.json(
          { error: `status must be one of: ${validStatuses.join(', ')}` },
          { status: 400 },
        );
      }

      const patch: { name?: string; reference_code?: string | null; status?: ComparisonStatus } = {};
      if (typeof body.name === 'string' && body.name.trim()) patch.name = body.name.trim();
      if (body.reference_code !== undefined) {
        patch.reference_code = typeof body.reference_code === 'string' ? body.reference_code.trim() || null : null;
      }
      if (body.status !== undefined) patch.status = body.status;

      let updatedComp: SorComparisonRecord | null = null;
      try {
        updatedComp = await updateComparisonInDb(comparisonId, patch);
      } catch (dbErr: any) {
        if (isPersistentDbRequired()) {
          return NextResponse.json(
            { error: 'Failed to update comparison.', code: dbErr?.code || 'DB_UPDATE_COMPARISON_FAILED' },
            { status: 503 },
          );
        }
      }
      if (!updatedComp) {
        updatedComp = {
          ...comparison,
          ...patch,
          updated_at: new Date().toISOString(),
          ...(patch.status === 'completed' ? { completed_at: new Date().toISOString() } : {}),
          ...(patch.status === 'archived' ? { archived_at: new Date().toISOString() } : {}),
        };
      }
      memoryComparisons.set(comparisonId, updatedComp);

      const auditEntry: SorMatchAuditRecord = {
        id: crypto.randomUUID(),
        comparison_id: comparisonId,
        action: 'modified',
        actor: actor.name,
        old_value: { name: comparison.name, status: comparison.status, reference_code: comparison.reference_code },
        new_value: { name: updatedComp.name, status: updatedComp.status, reference_code: updatedComp.reference_code },
        notes: `Updated comparison metadata/lifecycle`,
        created_at: new Date().toISOString(),
      };
      pushComparisonAuditLog(comparisonId, auditEntry);
      await logAuditAction(auditEntry).catch(() => {});

      return NextResponse.json({ comparison: updatedComp });
    }

    // 1. Upload & Analyze Workbook (Strictly Scoped to comparison_id)
    if (method === 'POST' && (subPath === 'upload' || subPath === '')) {
      if (!hasFileMutationPermission(session)) {
        return NextResponse.json(
          { error: 'Forbidden: Only authorized engineers or administrators can upload workbooks.' },
          { status: 403 },
        );
      }
      const form = await req.formData();
      const rawCompId = String(form.get('comparison_id') || url.searchParams.get('comparison_id') || '').trim();
      if (!rawCompId) {
        return NextResponse.json(
          { error: 'comparison_id is required when uploading a workbook.', code: 'COMPARISON_ID_REQUIRED' },
          { status: 400 },
        );
      }
      if (!UUID_PATTERN.test(rawCompId)) {
        return NextResponse.json({ error: 'Invalid comparison_id UUID.', code: 'INVALID_COMPARISON_ID' }, { status: 400 });
      }
      const comparison = await resolveAndHydrateComparison(rawCompId);
      if (!comparison) {
        return NextResponse.json({ error: 'Comparison not found.', code: 'COMPARISON_NOT_FOUND' }, { status: 404 });
      }
      if (isComparisonReadOnly(comparison)) {
        return NextResponse.json(
          { error: `Cannot upload to a ${comparison.status} comparison.`, code: 'COMPARISON_READ_ONLY' },
          { status: 409 },
        );
      }

      const file = form.get('file');
      if (!(file instanceof File)) {
        return NextResponse.json({ error: 'Please upload an Excel file (.xlsx or .xls)' }, { status: 400 });
      }

      const buffer = Buffer.from(await file.arrayBuffer());
      const fingerprint = crypto.createHash('sha256').update(buffer).digest('hex');

      // 1A. Check for Exact Duplicate Content via SHA-256 Fingerprint
      let existingFile = Array.from(memoryFiles.values()).find(
        (f) => f.content_fingerprint === fingerprint && f.status !== 'pending_confirmation',
      );
      if (!existingFile) {
        existingFile = (await findFileByFingerprint(fingerprint).catch(() => null)) || undefined;
      }

      if (existingFile) {
        const compFiles = memoryComparisonFiles.get(rawCompId) || [];
        const matchInCurrentComp = compFiles.find((f) => f.id === existingFile!.id);
        const annotatedExisting = classifySorFile(existingFile, compFiles);
        const duplicateScope: 'current_comparison' | 'historical_library' = matchInCurrentComp
          ? 'current_comparison'
          : 'historical_library';
        const isArchivedInCurrent = Boolean(
          matchInCurrentComp && (matchInCurrentComp.is_active === false || matchInCurrentComp.comparison_is_active === false),
        );

        let sourceComparisonId: string | null = null;
        let sourceComparisonName: string | null = null;
        if (duplicateScope === 'historical_library') {
          try {
            const histList = await listHistoricalFilesForReuseFromDb(rawCompId);
            const hit = histList.find((c) => c.file.id === existingFile!.id);
            if (hit) {
              sourceComparisonId = hit.source_comparison_id;
              sourceComparisonName = hit.source_comparison_name;
            }
          } catch {
            // Non-fatal
          }
          if (!sourceComparisonId) {
            for (const [cid, list] of Array.from(memoryComparisonFiles.entries())) {
              if (cid !== rawCompId && list.some((f) => f.id === existingFile!.id)) {
                sourceComparisonId = cid;
                sourceComparisonName = memoryComparisons.get(cid)?.name || null;
                break;
              }
            }
          }
        }

        return NextResponse.json({
          is_duplicate: true,
          duplicate_scope: duplicateScope,
          comparison_id: rawCompId,
          is_archived_duplicate: isArchivedInCurrent || (duplicateScope === 'current_comparison' && annotatedExisting.is_active === false),
          can_attach_existing: duplicateScope === 'historical_library',
          source_comparison_id: sourceComparisonId,
          source_comparison_name: sourceComparisonName,
          fingerprint,
          message:
            duplicateScope === 'current_comparison'
              ? isArchivedInCurrent
                ? `This workbook is already in this comparison (currently detached/archived): "${annotatedExisting.filename}". Restore it instead of re-uploading.`
                : `Identical file content "${annotatedExisting.filename}" is already part of this comparison. Duplicate extraction skipped.`
              : `This file matches existing workbook "${annotatedExisting.filename}"${sourceComparisonName ? ` from "${sourceComparisonName}"` : ''}. Attach it explicitly to this comparison to reuse it without duplicating extraction.`,
          existing_file: annotatedExisting,
          file: annotatedExisting,
        });
      }

      const wb = new ExcelJS.Workbook();
      await wb.xlsx.load(buffer as any);

      // Rank sheets to find recommended data sheet
      const sheetScores = rankSheets(wb);
      const recommendedSheet = sheetScores.find((s) => s.isRecommended)?.sheetName || sheetScores[0]?.sheetName || 'Sheet1';

      // Detect state, authority, SOR year, and engineering discipline
      const allSheetNames = sheetScores.map((s) => s.sheetName).join(' ');
      const detection = detectStateAndAuthority(file.name, allSheetNames);
      const yearDetailed = detectSorYearDetailed(file.name, allSheetNames);
      const detectedDiscipline = detectDiscipline(`${file.name} ${allSheetNames}`);
      const defaultTitle = file.name.replace(/\.[^/.]+$/, '');

      const docKey = computeDocumentKey({
        state_name: detection.detected_state,
        authority_code: detection.authority_code,
        sor_year: yearDetailed.detected_sor_year,
        discipline: detectedDiscipline,
        document_title: defaultTitle,
        tender_reference: null,
      });

      // Only look for revision candidates WITHIN the active comparison so other comparisons stay isolated
      const compFilesForRevision = memoryComparisonFiles.get(rawCompId) || [];
      const candidateRevisions = compFilesForRevision.filter(
        (f) => f.document_key === docKey && f.content_fingerprint !== fingerprint && f.status !== 'pending_confirmation',
      );
      const hasCandidateRevision = candidateRevisions.length > 0;

      const fileId = crypto.randomUUID();
      const fileRecord: SorFileRecord = {
        id: fileId,
        comparison_id: rawCompId,
        filename: file.name,
        file_size: file.size,
        storage_path: `sor-uploads/${fileId}-${file.name}`,
        content_fingerprint: fingerprint,
        document_key: docKey,
        version_number: 1,
        is_active: true,
        is_test: false,
        discipline: detectedDiscipline,
        document_title: defaultTitle,
        tender_reference: null,
        detected_sor_year_raw: yearDetailed.raw_year_text,
        is_revision: false,
        revision_confirmed: false,
        detected_state: detection.detected_state || undefined,
        detection_confidence: detection.confidence,
        state_confirmed: false,
        state_name: null,
        authority_code: detection.authority_code,
        sor_year: yearDetailed.detected_sor_year,
        gst_basis: 'unknown',
        selected_sheet: recommendedSheet,
        header_row: null,
        total_rows: 0,
        extracted_items_count: 0,
        skipped_rows_count: 0,
        status: 'pending_confirmation',
        created_at: new Date().toISOString(),
      };

      memoryFiles.set(fileId, fileRecord);
      memoryFileBuffers.set(fileId, buffer);

      return NextResponse.json({
        file: fileRecord,
        comparison_id: rawCompId,
        sheets: sheetScores,
        recommendedSheet,
        detection,
        year_detection: yearDetailed,
        detected_discipline: detectedDiscipline,
        is_duplicate: false,
        has_candidate_revision: hasCandidateRevision,
        candidate_revisions: candidateRevisions.map((pv) => ({
          id: pv.id,
          filename: pv.filename,
          version_number: pv.version_number,
          discipline: pv.discipline,
          tender_reference: pv.tender_reference,
          document_key: pv.document_key,
          created_at: pv.created_at,
          is_active: pv.is_active,
        })),
      });
    }

    // 2. Confirm State & Extract Items (Strictly Scoped to comparison_id)
    if (method === 'POST' && subPath === 'confirm-and-extract') {
      if (!hasFileMutationPermission(session)) {
        return NextResponse.json(
          { error: 'Forbidden: Only authorized engineers or administrators can confirm and extract workbooks.' },
          { status: 403 },
        );
      }
      const body = await req.json();
      const {
        file_id,
        comparison_id: bodyCompId,
        state_name,
        authority_code,
        sor_year,
        discipline,
        document_title,
        tender_reference,
        upload_type, // 'new_document' | 'revision'
        target_revision_doc_key,
        confirm_independent,
        gst_basis,
        selected_sheet,
        set_active,
      } = body;

      if (!file_id || !state_name) {
        return NextResponse.json({ error: 'file_id and state_name are required' }, { status: 400 });
      }
      const originalFileRecord = memoryFiles.get(file_id);
      const effectiveCompId = String(bodyCompId || originalFileRecord?.comparison_id || url.searchParams.get('comparison_id') || '').trim();
      if (!effectiveCompId) {
        return NextResponse.json(
          { error: 'comparison_id is required to confirm and extract a workbook.', code: 'COMPARISON_ID_REQUIRED' },
          { status: 400 },
        );
      }
      if (!UUID_PATTERN.test(effectiveCompId)) {
        return NextResponse.json({ error: 'Invalid comparison_id UUID.', code: 'INVALID_COMPARISON_ID' }, { status: 400 });
      }
      const comparison = await resolveAndHydrateComparison(effectiveCompId);
      if (!comparison) {
        return NextResponse.json({ error: 'Comparison not found.', code: 'COMPARISON_NOT_FOUND' }, { status: 404 });
      }
      if (isComparisonReadOnly(comparison)) {
        return NextResponse.json(
          { error: `Cannot extract into a ${comparison.status} comparison.`, code: 'COMPARISON_READ_ONLY' },
          { status: 409 },
        );
      }
      if (upload_type === 'revision' && !target_revision_doc_key) {
        return NextResponse.json(
          { error: 'target_revision_doc_key is required when upload_type is "revision".', code: 'REVISION_TARGET_REQUIRED' },
          { status: 400 },
        );
      }

      // Idempotent replay guard: if this file_id was already confirmed and persisted, return it without re-persisting or incrementing version
      if (originalFileRecord && originalFileRecord.status === 'extracted' && originalFileRecord.state_confirmed) {
        const committedItems = memoryItems.get(file_id) || [];
        const committedSkipped = memorySkipped.get(file_id) || [];
        return NextResponse.json({
          file: originalFileRecord,
          comparison_id: effectiveCompId,
          persisted: true,
          already_persisted: true,
          summary: {
            extracted: committedItems.length,
            skipped: committedSkipped.length,
            sampleSkipped: committedSkipped.slice(0, 5),
            sampleExtracted: committedItems.slice(0, 5),
          },
        });
      }

      const buffer = memoryFileBuffers.get(file_id);
      if (!originalFileRecord || !buffer) {
        return NextResponse.json({ error: 'File session expired or not found' }, { status: 404 });
      }

      const wb = new ExcelJS.Workbook();
      await wb.xlsx.load(buffer as any);

      const sheetName = selected_sheet || originalFileRecord.selected_sheet || wb.worksheets[0].name;
      const ws = wb.getWorksheet(sheetName);
      if (!ws) {
        return NextResponse.json({ error: `Sheet "${sheetName}" not found in workbook` }, { status: 404 });
      }

      const mapping = detectColumns(ws);
      if (!mapping) {
        return NextResponse.json({ error: `Could not identify header columns in sheet "${sheetName}"` }, { status: 422 });
      }

      const basis: GstBasis = (gst_basis as GstBasis) || originalFileRecord.gst_basis;
      const extraction = extractItemsFromSheet(ws, mapping, {
        file_id,
        state_name,
        gst_basis: basis,
      });

      const confirmedYear = sor_year || originalFileRecord.sor_year || detectSorYear(originalFileRecord.filename);
      const confirmedDiscipline = discipline || originalFileRecord.discipline || 'Civil';
      const confirmedTitle =
        document_title !== undefined
          ? (typeof document_title === 'string' ? document_title.trim() : '') || null
          : originalFileRecord.document_title || null;
      const confirmedTenderRef =
        tender_reference !== undefined
          ? (typeof tender_reference === 'string' ? tender_reference.trim() : '') || null
          : originalFileRecord.tender_reference || null;
      const isRevision = upload_type === 'revision' && Boolean(target_revision_doc_key);

      const confirmedDocKey =
        isRevision && target_revision_doc_key
          ? target_revision_doc_key
          : computeDocumentKey({
              state_name,
              authority_code: authority_code || originalFileRecord.authority_code,
              sor_year: confirmedYear,
              discipline: confirmedDiscipline,
              document_title: confirmedTitle,
              tender_reference: confirmedTenderRef,
            });

      // Global physical version lineage checks existing physical files without mutating other comparisons
      const siblingVersions = Array.from(memoryFiles.values()).filter(
        (f) => f.id !== file_id && f.status !== 'pending_confirmation' && f.document_key === confirmedDocKey,
      );

      let candidateVersion = 1;
      let candidateParentFileId: string | null = null;
      if (isRevision && siblingVersions.length > 0) {
        const maxVer = Math.max(...siblingVersions.map((v) => v.version_number || 1));
        candidateVersion = Math.max(originalFileRecord.version_number || 1, maxVer + 1);
        candidateParentFileId = siblingVersions[0].parent_file_id || siblingVersions[0].id;
      }

      const shouldSetActive = set_active !== false;

      const candidateRecord: SorFileRecord = {
        ...originalFileRecord,
        comparison_id: effectiveCompId,
        comparison_is_active: shouldSetActive,
        association_type: 'uploaded',
        added_by: actor.name,
        added_at: new Date().toISOString(),
        state_name,
        state_confirmed: true,
        authority_code: authority_code || originalFileRecord.authority_code,
        sor_year: confirmedYear,
        discipline: confirmedDiscipline,
        document_title: confirmedTitle,
        tender_reference: confirmedTenderRef,
        document_key: confirmedDocKey,
        gst_basis: basis,
        selected_sheet: sheetName,
        header_row: mapping.headerRow,
        total_rows: ws.rowCount,
        extracted_items_count: extraction.items.length,
        skipped_rows_count: extraction.skippedRows.length,
        status: 'extracted',
        is_revision: isRevision,
        revision_confirmed: isRevision,
        version_number: candidateVersion,
        parent_file_id: candidateParentFileId,
        is_active: shouldSetActive,
      };

      // Persist to PostgreSQL inside a single atomic transaction (including sor_comparison_files)
      let dbPersisted = false;
      let committedRecord: SorFileRecord = candidateRecord;
      const requireDb = isPersistentDbRequired();

      try {
        const saved = await saveFileAndItemsAtomic(candidateRecord, extraction.items, {
          isRevision,
          targetRevisionDocKey: isRevision ? target_revision_doc_key : undefined,
          confirmIndependent: Boolean(confirm_independent),
          comparisonId: effectiveCompId,
          addedBy: actor.name,
          addedByEmployeeId: actor.employeeId,
        });
        if (saved && saved.id !== candidateRecord.id) {
          memoryFiles.delete(file_id);
          memoryFileBuffers.delete(file_id);
          return NextResponse.json({
            is_duplicate: true,
            fingerprint: candidateRecord.content_fingerprint,
            message: `Concurrent upload resolved: identical file content stored under "${saved.filename}".`,
            existing_file: saved,
            file: saved,
          });
        }
        committedRecord = {
          ...candidateRecord,
          document_key: saved.document_key,
          version_number: saved.version_number,
          parent_file_id: saved.parent_file_id,
        };
        dbPersisted = true;
      } catch (dbErr: any) {
        if (dbErr?.code === 'DOCUMENT_IDENTITY_CONFLICT') {
          return NextResponse.json(
            {
              error: dbErr.message,
              code: 'DOCUMENT_IDENTITY_CONFLICT',
              conflicting_file: dbErr.conflictingFile,
              document_key: confirmedDocKey,
            },
            { status: 409 },
          );
        }
        if (dbErr?.code === 'REVISION_TARGET_NOT_FOUND') {
          return NextResponse.json(
            { error: dbErr.message, code: 'REVISION_TARGET_NOT_FOUND' },
            { status: 409 },
          );
        }
        if (dbErr?.code === 'ITEM_PROVENANCE_ERROR') {
          return NextResponse.json(
            { error: dbErr.message, code: 'ITEM_PROVENANCE_ERROR' },
            { status: 422 },
          );
        }

        const errorRef = crypto.randomUUID();
        const rawMsg = typeof dbErr?.message === 'string' ? dbErr.message : 'Database operation failed';
        const sanitizedMsg = rawMsg
          .replace(/postgres(?:ql)?:\/\/[^@\s]+@/gi, 'postgresql://***@')
          .replace(/(?:password|pwd)\s*=\s*(?:'[^']*'|"[^"]*"|[^\s;]+)/gi, 'password=***')
          .replace(/(?:user|username)\s*=\s*(?:'[^']*'|"[^"]*"|[^\s;]+)/gi, 'user=***')
          .slice(0, 300);

        const isConfigError = rawMsg.includes('DATABASE_URL') || dbErr?.code === 'DB_CONFIG_ERROR';
        const sanitizedCode = dbErr?.code || (isConfigError ? 'DB_CONFIG_ERROR' : 'UNKNOWN');

        console.error(`[SOR_DB_PERSIST_ERROR] [Correlation: ${errorRef}]`, {
          code: sanitizedCode,
          message: sanitizedMsg,
        });
        if (requireDb) {
          return NextResponse.json(
            {
              error: isConfigError
                ? 'Database configuration error: DATABASE_URL is not configured or unreachable in this environment.'
                : 'Database persistence failed. The file could not be permanently saved. Please check database connectivity and retry.',
              code: isConfigError ? 'DB_CONFIG_ERROR' : (dbErr?.code ? `DB_ERROR_${dbErr.code}` : 'DB_PERSISTENCE_FAILED'),
              correlation_id: errorRef,
            },
            { status: 503 },
          );
        } else {
          console.warn(`[SOR_DB_PERSIST_WARN] [Correlation: ${errorRef}] Development fallback to in-memory store:`, sanitizedMsg);
        }
      }

      // Only after successful persistence: populate comparison-scoped runtime caches
      // In non-DB fallback mode, ensure same-comparison conflict or cross-comparison series separation
      if (!dbPersisted && isRevision && shouldSetActive) {
        const curList = memoryComparisonFiles.get(effectiveCompId) || [];
        for (const sib of curList) {
          if (sib.id !== file_id && sib.document_key === committedRecord.document_key) {
            sib.is_active = false;
            sib.comparison_is_active = false;
          }
        }
      }

      memoryFiles.set(file_id, committedRecord);
      memoryItems.set(file_id, extraction.items);
      memorySkipped.set(file_id, extraction.skippedRows);
      memoryFileBuffers.delete(file_id);

      const compFilesList = (memoryComparisonFiles.get(effectiveCompId) || []).filter((f) => f.id !== file_id);
      compFilesList.push(committedRecord);
      memoryComparisonFiles.set(effectiveCompId, compFilesList);

      if (comparison.status === 'draft') {
        comparison.status = 'active';
        memoryComparisons.set(effectiveCompId, comparison);
      }

      await ensureComparisonGroupsHydrated(effectiveCompId, true);

      const auditEntry: SorMatchAuditRecord = {
        id: crypto.randomUUID(),
        comparison_id: effectiveCompId,
        action: 'created',
        actor: actor.name,
        new_value: {
          file_id: committedRecord.id,
          filename: committedRecord.filename,
          state_name: committedRecord.state_name,
          extracted_items: extraction.items.length,
        },
        notes: `Confirmed and extracted "${committedRecord.filename}" (${extraction.items.length} items) into comparison`,
        created_at: new Date().toISOString(),
      };
      pushComparisonAuditLog(effectiveCompId, auditEntry);
      await logAuditAction(auditEntry).catch(() => {});

      return NextResponse.json({
        file: committedRecord,
        comparison_id: effectiveCompId,
        mapping,
        persisted: dbPersisted,
        summary: {
          extracted: extraction.items.length,
          skipped: extraction.skippedRows.length,
          sampleSkipped: extraction.skippedRows.slice(0, 5),
          sampleExtracted: extraction.items.slice(0, 5),
        },
      });
    }

    // 2.5 Set Active File Version (Scoped to comparison when comparison_id provided)
    if (method === 'POST' && subPath === 'set-active-version') {
      if (!hasFileMutationPermission(session)) {
        return NextResponse.json(
          { error: 'Forbidden: Only authorized engineers or administrators can change active versions.' },
          { status: 403 },
        );
      }
      const body = await req.json();
      const { file_id, comparison_id: rawCompId } = body || {};
      if (!file_id) {
        return NextResponse.json({ error: 'file_id is required' }, { status: 400 });
      }
      const targetCompId = rawCompId ? String(rawCompId).trim() : '';
      if (!targetCompId || !UUID_PATTERN.test(targetCompId)) {
        return NextResponse.json(
          { error: 'Valid comparison_id UUID is required.', code: 'COMPARISON_ID_REQUIRED' },
          { status: 400 },
        );
      }
      const comparison = await resolveAndHydrateComparison(targetCompId);
      if (!comparison) {
        return NextResponse.json({ error: 'Comparison not found.', code: 'COMPARISON_NOT_FOUND' }, { status: 404 });
      }
      if (isComparisonReadOnly(comparison)) {
        return NextResponse.json(
          { error: `Cannot modify active versions in a ${comparison.status} comparison.`, code: 'COMPARISON_READ_ONLY' },
          { status: 409 },
        );
      }

      const compFiles = memoryComparisonFiles.get(targetCompId) || [];
      const targetFile = compFiles.find((f) => f.id === file_id) || memoryFiles.get(file_id);
      if (!targetFile || targetFile.status === 'pending_confirmation') {
        return NextResponse.json({ error: 'File not found' }, { status: 404 });
      }
      const docKey =
        targetFile.document_key ||
        computeDocumentKey({
          state_name: targetFile.state_name,
          authority_code: targetFile.authority_code,
          sor_year: targetFile.sor_year,
          discipline: targetFile.discipline,
          document_title: targetFile.document_title,
          tender_reference: targetFile.tender_reference,
        });

      // Toggle active version strictly within the current comparison without altering other comparisons
      try {
        for (const f of compFiles) {
          if (f.document_key === docKey && f.id !== file_id && f.is_active !== false) {
            await detachFileFromComparisonInDb({
              comparison_id: targetCompId,
              file_id: f.id,
              removed_by: actor.name,
            });
          }
        }
        await attachFileToComparisonInDb({
          comparison_id: targetCompId,
          file_id: targetFile.id,
          association_type: targetFile.association_type || 'uploaded',
          source_comparison_id: targetFile.source_comparison_id || null,
          added_by: actor.name,
          added_by_employee_id: actor.employeeId,
        });
      } catch (dbErr: any) {
        if (isPersistentDbRequired()) {
          return NextResponse.json(
            { error: `Version activation failed: ${dbErr?.message || 'DB error'}` },
            { status: 500 },
          );
        }
      }

      for (const f of compFiles) {
        if (f.document_key === docKey) {
          const activeNow = f.id === file_id;
          f.is_active = activeNow;
          f.comparison_is_active = activeNow;
        }
      }

      await ensureComparisonGroupsHydrated(targetCompId, true);

      return NextResponse.json({
        success: true,
        comparison_id: targetCompId,
        active_file_id: targetFile.id,
        document_key: docKey,
        files: getAnnotatedComparisonFiles(targetCompId),
      });
    }

    // 2.5A Reversible File Archive (Comparison-local detach when comparison_id provided, or global library archive when scope='library')
    if (method === 'POST' && subPath === 'files/archive') {
      if (!hasFileMutationPermission(session)) {
        return NextResponse.json(
          { error: 'Forbidden: Only authorized engineers or administrators can archive uploaded workbooks.' },
          { status: 403 },
        );
      }

      const body = await req.json();
      const { file_id, reason, comparison_id: bodyCompId, scope } = body || {};
      if (!file_id || typeof file_id !== 'string') {
        return NextResponse.json({ error: 'file_id is required' }, { status: 400 });
      }

      const requireDb = isPersistentDbRequired();
      const compId = bodyCompId ? String(bodyCompId).trim() : '';

      if (compId) {
        if (!UUID_PATTERN.test(compId)) {
          return NextResponse.json({ error: 'Invalid comparison_id UUID.', code: 'INVALID_COMPARISON_ID' }, { status: 400 });
        }
        const comparison = await resolveAndHydrateComparison(compId);
        if (!comparison) {
          return NextResponse.json({ error: 'Comparison not found.', code: 'COMPARISON_NOT_FOUND' }, { status: 404 });
        }
        if (isComparisonReadOnly(comparison)) {
          return NextResponse.json(
            { error: `Cannot archive files inside a ${comparison.status} comparison.`, code: 'COMPARISON_READ_ONLY' },
            { status: 409 },
          );
        }

        const compFiles = memoryComparisonFiles.get(compId) || [];
        const targetFile = compFiles.find((f) => f.id === file_id);
        if (!targetFile) {
          return NextResponse.json({ error: 'File not found in this comparison.' }, { status: 404 });
        }

        const alreadyArchived = targetFile.is_active === false || targetFile.comparison_is_active === false;
        try {
          await detachFileFromComparisonInDb({
            comparison_id: compId,
            file_id,
            removed_by: actor.name,
          });
        } catch (dbErr: any) {
          if (requireDb) {
            return NextResponse.json(
              { error: 'Database archive failed safely.', code: dbErr?.code || 'DB_ARCHIVE_FAILED' },
              { status: 503 },
            );
          }
        }

        memoryComparisonFiles.set(
          compId,
          compFiles.map((f) =>
            f.id === file_id ? { ...f, is_active: false, comparison_is_active: false } : f,
          ),
        );
        await ensureComparisonGroupsHydrated(compId, true);

        const auditEntry: SorMatchAuditRecord = {
          id: crypto.randomUUID(),
          comparison_id: compId,
          action: 'modified',
          actor: actor.name,
          old_value: { file_id, is_active: true },
          new_value: { file_id, is_active: false },
          notes: reason ? `[FILE_DETACHED] ${reason}` : `[FILE_DETACHED] Removed from comparison`,
          created_at: new Date().toISOString(),
        };
        pushComparisonAuditLog(compId, auditEntry);
        await logAuditAction(auditEntry).catch(() => {});

        const filesList = getAnnotatedComparisonFiles(compId);
        const updatedFile = filesList.find((f) => f.id === file_id) || { ...targetFile, is_active: false, comparison_is_active: false };
        return NextResponse.json({
          success: true,
          comparison_id: compId,
          already_archived: alreadyArchived,
          archived_file: updatedFile,
          affected_items_count: memoryItems.get(file_id)?.length ?? targetFile.extracted_items_count ?? 0,
          remaining_active_files: filesList.filter((f) => f.is_active !== false).length,
          files: filesList,
        });
      }

      if (scope !== 'library') {
        return NextResponse.json(
          { error: 'comparison_id is required when archiving a comparison workbook (or specify scope="library").', code: 'COMPARISON_ID_REQUIRED' },
          { status: 400 },
        );
      }

      // Global physical library archive (Phase 4.3.9.38.2 cold-cache PG fallback preserved)
      let targetFile = memoryFiles.get(file_id);
      if (!targetFile) {
        try {
          targetFile = (await findFileById(file_id)) || undefined;
        } catch (dbLookupErr: any) {
          if (requireDb) {
            return NextResponse.json(
              {
                error: 'Database lookup failed while locating file for archive.',
                code: dbLookupErr?.code || 'DB_LOOKUP_FAILED',
              },
              { status: 503 },
            );
          }
        }
      }

      if (!targetFile || targetFile.is_test === true || targetFile.status === 'pending_confirmation') {
        return NextResponse.json({ error: 'File not found or not yet extracted' }, { status: 404 });
      }

      let affectedItemsCount = memoryItems.get(file_id)?.length ?? targetFile.extracted_items_count ?? 0;
      let alreadyArchived = targetFile.is_active === false;
      let committedFile = targetFile;

      try {
        const resDb = await archiveFileInDb(file_id, actor.name, reason);
        affectedItemsCount = resDb.affected_items_count;
        alreadyArchived = resDb.already_archived;
        committedFile = resDb.archived_file;
      } catch (dbErr: any) {
        if (dbErr?.statusCode === 404) {
          return NextResponse.json({ error: dbErr.message }, { status: 404 });
        }
        if (requireDb) {
          return NextResponse.json(
            {
              error: 'Database archive failed safely; file state was not altered.',
              code: dbErr?.code || 'DB_ARCHIVE_FAILED',
            },
            { status: 503 },
          );
        }
      }

      memoryFiles.set(file_id, { ...committedFile, is_active: false });
      return NextResponse.json({
        success: true,
        already_archived: alreadyArchived,
        archived_file: classifySorFile({ ...committedFile, is_active: false }),
        affected_items_count: affectedItemsCount,
      });
    }

    // 2.5B Restore Archived File (Comparison-local re-attach when comparison_id provided, or library restore when scope='library')
    if (method === 'POST' && subPath === 'files/restore') {
      if (!hasFileMutationPermission(session)) {
        return NextResponse.json(
          { error: 'Forbidden: Only authorized engineers or administrators can restore workbooks.' },
          { status: 403 },
        );
      }

      const body = await req.json();
      const { file_id, replace_active, comparison_id: bodyCompId, scope } = body || {};
      if (!file_id || typeof file_id !== 'string') {
        return NextResponse.json({ error: 'file_id is required' }, { status: 400 });
      }

      const requireDb = isPersistentDbRequired();
      const compId = bodyCompId ? String(bodyCompId).trim() : '';

      if (compId) {
        if (!UUID_PATTERN.test(compId)) {
          return NextResponse.json({ error: 'Invalid comparison_id UUID.', code: 'INVALID_COMPARISON_ID' }, { status: 400 });
        }
        const comparison = await resolveAndHydrateComparison(compId);
        if (!comparison) {
          return NextResponse.json({ error: 'Comparison not found.', code: 'COMPARISON_NOT_FOUND' }, { status: 404 });
        }
        if (isComparisonReadOnly(comparison)) {
          return NextResponse.json(
            { error: `Cannot restore files inside a ${comparison.status} comparison.`, code: 'COMPARISON_READ_ONLY' },
            { status: 409 },
          );
        }

        const compFiles = memoryComparisonFiles.get(compId) || [];
        const targetFile = compFiles.find((f) => f.id === file_id) || (await findFileById(file_id).catch(() => null));
        if (!targetFile || targetFile.is_test === true || targetFile.status === 'pending_confirmation') {
          return NextResponse.json({ error: 'File not found' }, { status: 404 });
        }

        const activeSibling = targetFile.document_key
          ? compFiles.find(
              (f) => f.id !== file_id && f.is_active !== false && f.comparison_is_active !== false && f.document_key === targetFile.document_key,
            )
          : undefined;
        let replacedFileId: string | null = null;
        if (activeSibling) {
          if (!replace_active) {
            return NextResponse.json(
              {
                error: `Another active version ("${activeSibling.filename}") exists in this comparison.`,
                code: 'ACTIVE_VERSION_EXISTS',
                conflicting_file: activeSibling,
              },
              { status: 409 },
            );
          }
          replacedFileId = activeSibling.id;
          await detachFileFromComparisonInDb({
            comparison_id: compId,
            file_id: activeSibling.id,
            removed_by: actor.name,
          }).catch(() => {});
        }

        try {
          await attachFileToComparisonInDb({
            comparison_id: compId,
            file_id,
            association_type: targetFile.association_type || 'uploaded',
            source_comparison_id: targetFile.source_comparison_id || null,
            added_by: actor.name,
            added_by_employee_id: actor.employeeId,
          });
        } catch (dbErr: any) {
          if (requireDb) {
            return NextResponse.json(
              { error: 'Database restore failed safely.', code: dbErr?.code || 'DB_RESTORE_FAILED' },
              { status: 503 },
            );
          }
        }

        if (!memoryItems.has(file_id)) {
          const items = await loadExtractedItemsForFileFromDb(file_id).catch(() => []);
          if (items.length > 0) memoryItems.set(file_id, items);
        }

        const nextList = compFiles
          .filter((f) => f.id !== file_id)
          .map((f) => (f.id === replacedFileId ? { ...f, is_active: false, comparison_is_active: false } : f));
        nextList.push({ ...targetFile, is_active: true, comparison_is_active: true, comparison_id: compId });
        memoryComparisonFiles.set(compId, nextList);

        await ensureComparisonGroupsHydrated(compId, true);
        const filesList = getAnnotatedComparisonFiles(compId);
        return NextResponse.json({
          success: true,
          comparison_id: compId,
          restored_file: filesList.find((f) => f.id === file_id) || targetFile,
          replaced_file_id: replacedFileId,
          files: filesList,
        });
      }

      if (scope !== 'library') {
        return NextResponse.json(
          { error: 'comparison_id is required when restoring a comparison workbook (or specify scope="library").', code: 'COMPARISON_ID_REQUIRED' },
          { status: 400 },
        );
      }

      let targetFile = memoryFiles.get(file_id);
      if (!targetFile) {
        try {
          targetFile = (await findFileById(file_id)) || undefined;
        } catch (dbLookupErr: any) {
          if (requireDb) {
            return NextResponse.json(
              {
                error: 'Database lookup failed while locating file for restore.',
                code: dbLookupErr?.code || 'DB_LOOKUP_FAILED',
              },
              { status: 503 },
            );
          }
        }
      }

      if (!targetFile || targetFile.is_test === true || targetFile.status === 'pending_confirmation') {
        return NextResponse.json({ error: 'File not found' }, { status: 404 });
      }

      let replacedFileId: string | null = null;
      let committedFile = targetFile;

      try {
        const resDb = await restoreFileInDb(file_id, actor.name, Boolean(replace_active));
        replacedFileId = resDb.replaced_file_id;
        committedFile = resDb.restored_file;
      } catch (dbErr: any) {
        if (dbErr?.statusCode === 409) {
          return NextResponse.json(
            {
              error: dbErr.message,
              code: 'ACTIVE_VERSION_EXISTS',
              conflicting_file: dbErr.conflictingFile || null,
            },
            { status: 409 },
          );
        }
        if (dbErr?.statusCode === 404) {
          return NextResponse.json({ error: dbErr.message }, { status: 404 });
        }
        if (requireDb) {
          return NextResponse.json(
            { error: 'Database restore failed safely.', code: dbErr?.code || 'DB_RESTORE_FAILED' },
            { status: 503 },
          );
        }
      }

      if (replacedFileId) {
        const prevActive = memoryFiles.get(replacedFileId);
        if (prevActive) {
          memoryFiles.set(replacedFileId, { ...prevActive, is_active: false });
        }
      }

      memoryFiles.set(file_id, { ...committedFile, is_active: true });
      if (!memoryItems.has(file_id)) {
        try {
          const restoredItems = await loadExtractedItemsForFileFromDb(file_id);
          if (restoredItems.length > 0) {
            memoryItems.set(file_id, restoredItems);
          }
        } catch {
          // Non-fatal
        }
      }

      return NextResponse.json({
        success: true,
        restored_file: classifySorFile({ ...committedFile, is_active: true }),
        replaced_file_id: replacedFileId,
      });
    }

    // 2.6 Dynamic State & Authority Registry Endpoints
    if (method === 'GET' && subPath === 'authorities') {
      const stateFilter = url.searchParams.get('state');
      const authorities = stateFilter ? getAuthoritiesByState(stateFilter) : getAuthorityMappings();
      return NextResponse.json({ authorities });
    }

    if (method === 'POST' && subPath === 'authorities') {
      const body = await req.json();
      if (!body.authority_code || !body.authority_name || !body.state_name) {
        return NextResponse.json(
          { error: 'authority_code, authority_name, and state_name are required' },
          { status: 400 }
        );
      }

      const mappingToAdd = {
        authority_code: body.authority_code.trim().toUpperCase(),
        authority_name: body.authority_name.trim(),
        state_name: body.state_name.trim(),
        department_type: body.department_type || 'General',
        keywords: body.keywords || [body.authority_code.toLowerCase(), body.authority_name.toLowerCase()],
        supported_sor_years: body.supported_sor_years || [],
        is_central_agency: Boolean(body.is_central_agency),
        is_custom: true,
      };

      const result = addAuthorityMapping(mappingToAdd);
      if (!result.success) {
        return NextResponse.json({ error: result.error }, { status: 409 });
      }

      // Persist to PostgreSQL database
      try {
        await saveAuthorityMappingToDb(mappingToAdd);
      } catch (dbErr: any) {
        console.error('[DB_ERROR] Failed to persist authority mapping to DB:', dbErr);
        if (isPersistentDbRequired()) {
          return NextResponse.json(
            {
              error: 'Failed to persist authority mapping to database.',
              code: 'DB_PERSISTENCE_FAILED',
              details: dbErr?.code ? `PostgreSQL error [${dbErr.code}]` : undefined,
            },
            { status: 503 },
          );
        }
      }

      return NextResponse.json({
        success: true,
        authorities: getAuthorityMappings(),
      });
    }

    // 3. List Files (Strictly Scoped to comparison_id; supports pagination & origin filtering)
    if (method === 'GET' && subPath === 'files') {
      const compCheck = extractComparisonIdParam(url);
      if (compCheck.errorResponse) return compCheck.errorResponse;
      const comparisonId = compCheck.comparisonId!;

      const comparison = await resolveAndHydrateComparison(comparisonId);
      if (!comparison) {
        return NextResponse.json({ error: 'Comparison not found.', code: 'COMPARISON_NOT_FOUND' }, { status: 404 });
      }

      const isPaginated = url.searchParams.has('page');
      const page = Math.max(1, Number(url.searchParams.get('page')) || 1);
      const pageSize = Math.min(100, Math.max(10, Number(url.searchParams.get('pageSize')) || 25));
      const stateFilter = url.searchParams.get('state') || undefined;
      const originFilter = (url.searchParams.get('origin') || undefined) as
        | 'all'
        | 'uploaded'
        | 'sample'
        | 'archived'
        | undefined;
      const search = url.searchParams.get('search') || undefined;

      await ensureComparisonGroupsHydrated(comparisonId);
      const comparisonFiles = getAnnotatedComparisonFiles(comparisonId);

      if (isPaginated) {
        try {
          const dbFiles = await getPaginatedFilesFromDb({
            comparisonId,
            page,
            pageSize,
            stateFilter,
            search,
            originFilter,
          });
          if (dbFiles) {
            const annotatedById = new Map(comparisonFiles.map((af) => [af.id, af]));
            const membershipFallback = computeGroupMembershipCounts(comparisonId, dbFiles.data);
            dbFiles.data = dbFiles.data.map((df) => {
              const enriched = annotatedById.get(df.id);
              const isAct = df.is_active !== false && df.comparison_is_active !== false;
              return {
                ...df,
                is_active: isAct,
                active_items_count: enriched?.active_items_count ?? (isAct ? df.extracted_items_count : 0),
                group_membership_count:
                  enriched?.group_membership_count ??
                  (isAct ? (membershipFallback.get(df.id) || 0) : 0),
              };
            });
            return NextResponse.json({ ...dbFiles, comparison_id: comparisonId });
          }
        } catch {
          // Fallback to hydrated comparison files
        }

        let filtered = comparisonFiles;
        if (originFilter === 'sample') {
          filtered = filtered.filter((f) => f.file_origin === 'sample' && f.is_active !== false);
        } else if (originFilter === 'uploaded') {
          filtered = filtered.filter((f) => f.file_origin === 'uploaded' && f.is_active !== false);
        } else if (originFilter === 'archived') {
          filtered = filtered.filter((f) => f.is_active === false);
        }
        if (stateFilter && stateFilter !== 'all') {
          filtered = filtered.filter((f) => f.state_name?.toLowerCase() === stateFilter.toLowerCase());
        }
        if (search) {
          const s = search.toLowerCase();
          filtered = filtered.filter(
            (f) =>
              f.filename.toLowerCase().includes(s) ||
              (f.document_key && f.document_key.toLowerCase().includes(s)) ||
              (f.authority_code && f.authority_code.toLowerCase().includes(s)),
          );
        }
        return NextResponse.json({ ...paginateArray(filtered, page, pageSize), comparison_id: comparisonId });
      }
      return NextResponse.json({
        comparison_id: comparisonId,
        files: comparisonFiles,
      });
    }

    // 3A. Server-Side Paginated BOQ Source Items (Strictly Scoped to comparison_id)
    if (method === 'GET' && subPath === 'items') {
      const compCheck = extractComparisonIdParam(url);
      if (compCheck.errorResponse) return compCheck.errorResponse;
      const comparisonId = compCheck.comparisonId!;

      const comparison = await resolveAndHydrateComparison(comparisonId);
      if (!comparison) {
        return NextResponse.json({ error: 'Comparison not found.', code: 'COMPARISON_NOT_FOUND' }, { status: 404 });
      }

      const page = Math.max(1, Number(url.searchParams.get('page')) || 1);
      const pageSize = Math.min(100, Math.max(10, Number(url.searchParams.get('pageSize')) || 50));
      const sortBy = url.searchParams.get('sortBy') || 'source_row';
      const sortOrder = (url.searchParams.get('sortOrder') === 'desc' ? 'desc' : 'asc') as 'asc' | 'desc';
      const stateFilter = url.searchParams.get('state') || undefined;
      const categoryFilter = url.searchParams.get('category') || undefined;
      const search = url.searchParams.get('search') || undefined;
      const fileId = url.searchParams.get('file_id') || undefined;

      try {
        const dbResult = await getPaginatedItemsFromDb({
          comparisonId,
          page,
          pageSize,
          sortBy,
          sortOrder,
          stateFilter,
          categoryFilter,
          search,
        });
        if (dbResult && !fileId) {
          return NextResponse.json({ ...dbResult, comparison_id: comparisonId });
        }
      } catch {
        // Fallback to comparison-scoped hydrated items
      }

      let allItems: SorItemRecord[] = [];
      const activeCompFiles = getAnnotatedComparisonFiles(comparisonId).filter((f) => f.is_active !== false);
      for (const file of activeCompFiles) {
        if (fileId && file.id !== fileId) continue;
        allItems.push(...(memoryItems.get(file.id) || []));
      }

      if (stateFilter && stateFilter !== 'all') {
        allItems = allItems.filter((i) => i.state_name?.toLowerCase() === stateFilter.toLowerCase());
      }
      if (categoryFilter && categoryFilter !== 'all') {
        allItems = allItems.filter((i) => i.category?.toLowerCase() === categoryFilter.toLowerCase());
      }
      if (search) {
        const s = search.toLowerCase();
        allItems = allItems.filter(
          (i) =>
            i.raw_description.toLowerCase().includes(s) ||
            i.full_description.toLowerCase().includes(s) ||
            (i.item_no && i.item_no.toLowerCase().includes(s)),
        );
      }

      allItems.sort((a, b) => {
        let cmp = 0;
        if (sortBy === 'rate_ex_gst') {
          cmp = (a.rate_ex_gst || 0) - (b.rate_ex_gst || 0);
        } else if (sortBy === 'state_name') {
          cmp = (a.state_name || '').localeCompare(b.state_name || '');
        } else if (sortBy === 'category') {
          cmp = (a.category || '').localeCompare(b.category || '');
        } else {
          cmp = (a.source_row || 0) - (b.source_row || 0);
        }
        if (cmp === 0) cmp = (a.id || '').localeCompare(b.id || '');
        return sortOrder === 'desc' ? -cmp : cmp;
      });

      return NextResponse.json({ ...paginateArray(allItems, page, pageSize), comparison_id: comparisonId });
    }

    // 4. Skipped Rows
    if (method === 'GET' && subPath === 'skipped-rows') {
      const fileId = url.searchParams.get('file_id');
      if (!fileId) {
        return NextResponse.json({ error: 'file_id required' }, { status: 400 });
      }
      let skipped = memorySkipped.get(fileId);
      if (!skipped) {
        skipped = await loadSkippedRowsFromDb(fileId).catch(() => []);
        memorySkipped.set(fileId, skipped);
      }
      return NextResponse.json({
        file_id: fileId,
        count: skipped.length,
        skipped,
      });
    }

    // 5. State Consolidation Summary (Strictly Scoped to comparison_id)
    if (method === 'GET' && subPath === 'state-summary') {
      const compCheck = extractComparisonIdParam(url);
      if (compCheck.errorResponse) return compCheck.errorResponse;
      const comparisonId = compCheck.comparisonId!;

      const comparison = await resolveAndHydrateComparison(comparisonId);
      if (!comparison) {
        return NextResponse.json({ error: 'Comparison not found.', code: 'COMPARISON_NOT_FOUND' }, { status: 404 });
      }

      const activeFilesList = getAnnotatedComparisonFiles(comparisonId).filter(
        (f) => f.is_active !== false && f.status === 'extracted',
      );
      const allExtractedItems: (SorItemRecord & { filename?: string })[] = [];
      for (const file of activeFilesList) {
        const items = memoryItems.get(file.id) || [];
        for (const it of items) {
          allExtractedItems.push({ ...it, filename: file.filename });
        }
      }

      const consolidated = consolidateStateItems(allExtractedItems);

      const stateGroups = Object.entries(consolidated).map(([state, stateItems]) => {
        const stateFiles = activeFilesList.filter((f) => f.state_name === state);
        const distinctRateItems = stateItems.filter((i) => i.rates_differ);
        return {
          state_name: state,
          file_count: stateFiles.length,
          files: stateFiles.map((f) => f.filename),
          total_items: stateItems.length,
          differing_rate_items_count: distinctRateItems.length,
        };
      });

      return NextResponse.json({
        comparison_id: comparisonId,
        stateGroups,
        consolidated,
      });
    }

    // 6. Canonical Item Groups (Strictly Scoped to comparison_id)
    if (method === 'GET' && subPath === 'groups') {
      const compCheck = extractComparisonIdParam(url);
      if (compCheck.errorResponse) return compCheck.errorResponse;
      const comparisonId = compCheck.comparisonId!;

      const comparison = await resolveAndHydrateComparison(comparisonId);
      if (!comparison) {
        return NextResponse.json({ error: 'Comparison not found.', code: 'COMPARISON_NOT_FOUND' }, { status: 404 });
      }

      const isPaginated = url.searchParams.has('page');
      const page = Math.max(1, Number(url.searchParams.get('page')) || 1);
      const pageSize = Math.min(100, Math.max(10, Number(url.searchParams.get('pageSize')) || 25));
      const categoryFilter = url.searchParams.get('category') || undefined;
      const search = url.searchParams.get('search') || undefined;
      const classFilter = url.searchParams.get('match_class') || undefined;
      const conflictsOnly = url.searchParams.get('conflicts_only') === 'true';

      const compGroupMap = await ensureComparisonGroupsHydrated(comparisonId);
      const activeFileIds = new Set(
        getAnnotatedComparisonFiles(comparisonId)
          .filter((f) => f.is_active !== false && f.status === 'extracted' && f.state_confirmed && f.gst_basis !== 'unknown')
          .map((f) => f.id),
      );

      const activeGroups = Array.from(compGroupMap.values()).filter(
        (g) => g.status === 'active' && (g.members || []).some((m) => activeFileIds.has(m.file_id)),
      );

      if (isPaginated) {
        let groupList = activeGroups;
        if (categoryFilter && categoryFilter !== 'all') {
          groupList = groupList.filter((g) => g.category?.toLowerCase() === categoryFilter.toLowerCase());
        }
        if (search) {
          const s = search.toLowerCase();
          groupList = groupList.filter(
            (g) =>
              g.canonical_name.toLowerCase().includes(s) ||
              (g.members &&
                g.members.some(
                  (m) =>
                    m.item?.full_description?.toLowerCase().includes(s) ||
                    m.state_name.toLowerCase().includes(s) ||
                    m.item?.item_no?.toLowerCase().includes(s),
                )),
          );
        }
        if (classFilter && classFilter !== 'all') {
          groupList = groupList.filter((g) =>
            g.members?.some((m) => m.match_class?.toLowerCase() === classFilter.toLowerCase()),
          );
        }
        if (conflictsOnly) {
          groupList = groupList.filter((g) =>
            g.members?.some((m) => m.state_rate_status === 'state_rate_conflict'),
          );
        }

        return NextResponse.json({ ...paginateArray(groupList, page, pageSize), comparison_id: comparisonId });
      }

      const activeItemsForExclusions: SorItemRecord[] = [];
      for (const fId of Array.from(activeFileIds)) {
        const list = memoryItems.get(fId) || [];
        activeItemsForExclusions.push(...list);
      }
      const { eligible, exclusions } = filterEligibleItems(activeItemsForExclusions);

      return NextResponse.json({
        comparison_id: comparisonId,
        groups: activeGroups,
        totalGroups: activeGroups.length,
        eligibleCount: eligible.length,
        exclusions,
        pairsCount: activeGroups.reduce((acc, g) => acc + Math.max(0, (g.members?.length || 1) - 1), 0),
      });
    }

    // 7. Review Decision on Group Member (Scoped to comparison_id)
    if (method === 'POST' && subPath === 'groups/decision') {
      if (!hasFileMutationPermission(session)) {
        return NextResponse.json(
          { error: 'Forbidden: Only authorized engineers or administrators can submit matching decisions.' },
          { status: 403 },
        );
      }
      const body = await req.json();
      const compCheck = extractComparisonIdParam(url, body);
      if (compCheck.errorResponse) return compCheck.errorResponse;
      const comparisonId = compCheck.comparisonId!;

      const comparison = await resolveAndHydrateComparison(comparisonId);
      if (!comparison) {
        return NextResponse.json({ error: 'Comparison not found.', code: 'COMPARISON_NOT_FOUND' }, { status: 404 });
      }
      if (isComparisonReadOnly(comparison)) {
        return NextResponse.json(
          { error: `Cannot modify decisions in a ${comparison.status} comparison.`, code: 'COMPARISON_READ_ONLY' },
          { status: 409 },
        );
      }

      const { group_id, member_id, action, notes } = body;
      if (!group_id || !member_id || !action) {
        return NextResponse.json({ error: 'group_id, member_id, and action are required' }, { status: 400 });
      }

      const validActions = ['approved', 'rejected', 'promoted_strong', 'marked_conditional'];
      if (!validActions.includes(action)) {
        return NextResponse.json(
          { error: `action must be one of: ${validActions.join(', ')}` },
          { status: 400 },
        );
      }

      if (action === 'promoted_strong' && (!notes || !notes.trim())) {
        return NextResponse.json(
          { error: 'A justification note is strictly required when promoting a Conditional match to Strong.' },
          { status: 400 },
        );
      }

      const compGroupMap = await ensureComparisonGroupsHydrated(comparisonId);
      const group = compGroupMap.get(group_id);
      if (!group || !group.members) {
        return NextResponse.json({ error: `Group "${group_id}" not found in this comparison` }, { status: 404 });
      }

      const member = group.members.find((m) => m.id === member_id);
      if (!member) {
        return NextResponse.json({ error: `Member "${member_id}" not found in group` }, { status: 404 });
      }

      const oldStatus = member.review_status;
      const oldClass = member.match_class;

      if (action === 'marked_conditional') {
        member.match_class = 'Conditional';
        member.review_status = 'pending';
      } else {
        member.review_status = action;
        if (action === 'promoted_strong') {
          member.match_class = 'Strong';
        }
      }

      member.comparison_id = comparisonId;
      group.comparison_id = comparisonId;
      member.reviewer_notes = notes || null;
      member.reviewed_by = actor.name;
      member.reviewed_at = new Date().toISOString();

      const auditEntry: SorMatchAuditRecord = {
        id: crypto.randomUUID(),
        comparison_id: comparisonId,
        group_id,
        member_id,
        action,
        actor: actor.name,
        old_value: { review_status: oldStatus, match_class: oldClass },
        new_value: { review_status: member.review_status, match_class: member.match_class },
        notes: notes || null,
        created_at: new Date().toISOString(),
      };
      pushComparisonAuditLog(comparisonId, auditEntry);

      try {
        await saveCanonicalGroup(group);
        await logAuditAction(auditEntry);
      } catch (dbErr: any) {
        console.error('[SOR_DB_PERSIST_ERROR] Review decision persistence failed:', dbErr);
        if (isPersistentDbRequired()) {
          member.review_status = oldStatus;
          member.match_class = oldClass;
          return NextResponse.json(
            {
              error: 'Failed to persist review decision to database.',
              code: 'DB_PERSISTENCE_FAILED',
              details: dbErr?.code ? `PostgreSQL error [${dbErr.code}]` : undefined,
            },
            { status: 503 },
          );
        }
      }

      return NextResponse.json({
        success: true,
        comparison_id: comparisonId,
        member,
        audit: auditEntry,
      });
    }

    // 8. Resolve State Rate Conflict (Scoped to comparison_id)
    if (method === 'POST' && subPath === 'groups/resolve-conflict') {
      if (!hasFileMutationPermission(session)) {
        return NextResponse.json(
          { error: 'Forbidden: Only authorized engineers or administrators can resolve rate conflicts.' },
          { status: 403 },
        );
      }
      const body = await req.json();
      const compCheck = extractComparisonIdParam(url, body);
      if (compCheck.errorResponse) return compCheck.errorResponse;
      const comparisonId = compCheck.comparisonId!;

      const comparison = await resolveAndHydrateComparison(comparisonId);
      if (!comparison) {
        return NextResponse.json({ error: 'Comparison not found.', code: 'COMPARISON_NOT_FOUND' }, { status: 404 });
      }
      if (isComparisonReadOnly(comparison)) {
        return NextResponse.json(
          { error: `Cannot resolve conflicts in a ${comparison.status} comparison.`, code: 'COMPARISON_READ_ONLY' },
          { status: 409 },
        );
      }

      const { group_id, member_id, selected_rate_ex_gst, notes } = body;
      if (!group_id || !member_id || selected_rate_ex_gst == null) {
        return NextResponse.json(
          { error: 'group_id, member_id, and selected_rate_ex_gst are required' },
          { status: 400 },
        );
      }

      const compGroupMap = await ensureComparisonGroupsHydrated(comparisonId);
      const group = compGroupMap.get(group_id);
      if (!group || !group.members) {
        return NextResponse.json({ error: `Group "${group_id}" not found in this comparison` }, { status: 404 });
      }

      const member = group.members.find((m) => m.id === member_id);
      if (!member) {
        return NextResponse.json({ error: `Member "${member_id}" not found in group` }, { status: 404 });
      }

      const oldRate = member.selected_rate_ex_gst;
      const oldStatus = member.state_rate_status;
      member.selected_rate_ex_gst = Number(selected_rate_ex_gst);
      member.state_rate_status = 'consolidated';
      member.comparison_id = comparisonId;
      group.comparison_id = comparisonId;

      const auditEntry: SorMatchAuditRecord = {
        id: crypto.randomUUID(),
        comparison_id: comparisonId,
        group_id,
        member_id,
        action: 'state_rate_selected',
        actor: actor.name,
        old_value: { selected_rate_ex_gst: oldRate, status: 'state_rate_conflict' },
        new_value: { selected_rate_ex_gst: member.selected_rate_ex_gst, status: 'consolidated' },
        notes: notes || 'User resolved state rate conflict by selecting applicable rate',
        created_at: new Date().toISOString(),
      };
      pushComparisonAuditLog(comparisonId, auditEntry);

      try {
        await saveCanonicalGroup(group);
        await logAuditAction(auditEntry);
      } catch (dbErr: any) {
        console.error('[SOR_DB_PERSIST_ERROR] Conflict resolution persistence failed:', dbErr);
        if (isPersistentDbRequired()) {
          member.selected_rate_ex_gst = oldRate;
          member.state_rate_status = oldStatus;
          return NextResponse.json(
            {
              error: 'Failed to persist conflict resolution to database.',
              code: 'DB_PERSISTENCE_FAILED',
              details: dbErr?.code ? `PostgreSQL error [${dbErr.code}]` : undefined,
            },
            { status: 503 },
          );
        }
      }

      return NextResponse.json({
        success: true,
        comparison_id: comparisonId,
        member,
        audit: auditEntry,
      });
    }

    // 9. Attribute Override (Scoped to comparison_id)
    if (method === 'POST' && subPath === 'groups/override-attributes') {
      if (!hasFileMutationPermission(session)) {
        return NextResponse.json(
          { error: 'Forbidden: Only authorized engineers or administrators can override group attributes.' },
          { status: 403 },
        );
      }
      const body = await req.json();
      const compCheck = extractComparisonIdParam(url, body);
      if (compCheck.errorResponse) return compCheck.errorResponse;
      const comparisonId = compCheck.comparisonId!;

      const comparison = await resolveAndHydrateComparison(comparisonId);
      if (!comparison) {
        return NextResponse.json({ error: 'Comparison not found.', code: 'COMPARISON_NOT_FOUND' }, { status: 404 });
      }
      if (isComparisonReadOnly(comparison)) {
        return NextResponse.json(
          { error: `Cannot override attributes in a ${comparison.status} comparison.`, code: 'COMPARISON_READ_ONLY' },
          { status: 409 },
        );
      }

      const { group_id, attributes, notes } = body;
      if (!group_id || !attributes) {
        return NextResponse.json({ error: 'group_id and attributes are required' }, { status: 400 });
      }

      const compGroupMap = await ensureComparisonGroupsHydrated(comparisonId);
      const group = compGroupMap.get(group_id);
      if (!group) {
        return NextResponse.json({ error: `Group "${group_id}" not found in this comparison` }, { status: 404 });
      }

      const oldAttrs = { ...group.attributes };
      group.attributes = { ...group.attributes, ...attributes };
      group.comparison_id = comparisonId;

      const auditEntry: SorMatchAuditRecord = {
        id: crypto.randomUUID(),
        comparison_id: comparisonId,
        group_id,
        action: 'modified',
        actor: actor.name,
        old_value: oldAttrs,
        new_value: group.attributes,
        notes: notes || 'Attribute override by reviewer',
        created_at: new Date().toISOString(),
      };
      pushComparisonAuditLog(comparisonId, auditEntry);

      try {
        await saveCanonicalGroup(group);
        await logAuditAction(auditEntry);
      } catch (dbErr: any) {
        console.error('[SOR_DB_PERSIST_ERROR] Override attributes persistence failed:', dbErr);
        if (isPersistentDbRequired()) {
          group.attributes = oldAttrs;
          return NextResponse.json(
            {
              error: 'Failed to persist attribute override to database.',
              code: 'DB_PERSISTENCE_FAILED',
              details: dbErr?.code ? `PostgreSQL error [${dbErr.code}]` : undefined,
            },
            { status: 503 },
          );
        }
      }

      return NextResponse.json({
        success: true,
        comparison_id: comparisonId,
        group,
        audit: auditEntry,
      });
    }

    // 10. Merge Groups (Scoped to comparison_id)
    if (method === 'POST' && subPath === 'groups/merge') {
      if (!hasFileMutationPermission(session)) {
        return NextResponse.json(
          { error: 'Forbidden: Only authorized engineers or administrators can merge groups.' },
          { status: 403 },
        );
      }
      const body = await req.json();
      const compCheck = extractComparisonIdParam(url, body);
      if (compCheck.errorResponse) return compCheck.errorResponse;
      const comparisonId = compCheck.comparisonId!;

      const comparison = await resolveAndHydrateComparison(comparisonId);
      if (!comparison) {
        return NextResponse.json({ error: 'Comparison not found.', code: 'COMPARISON_NOT_FOUND' }, { status: 404 });
      }
      if (isComparisonReadOnly(comparison)) {
        return NextResponse.json(
          { error: `Cannot merge groups in a ${comparison.status} comparison.`, code: 'COMPARISON_READ_ONLY' },
          { status: 409 },
        );
      }

      const { source_group_id, target_group_id, notes } = body;
      if (!source_group_id || !target_group_id) {
        return NextResponse.json({ error: 'source_group_id and target_group_id are required' }, { status: 400 });
      }

      const compGroupMap = await ensureComparisonGroupsHydrated(comparisonId);
      const srcGroup = compGroupMap.get(source_group_id);
      const tgtGroup = compGroupMap.get(target_group_id);
      if (!srcGroup || !tgtGroup) {
        return NextResponse.json({ error: 'Source or target group not found in this comparison' }, { status: 404 });
      }

      tgtGroup.members = tgtGroup.members || [];
      tgtGroup.comparison_id = comparisonId;
      srcGroup.comparison_id = comparisonId;
      for (const m of srcGroup.members || []) {
        m.group_id = tgtGroup.id;
        m.comparison_id = comparisonId;
        tgtGroup.members.push(m);
      }

      srcGroup.members = [];
      srcGroup.status = 'merged';

      const auditEntry: SorMatchAuditRecord = {
        id: crypto.randomUUID(),
        comparison_id: comparisonId,
        group_id: target_group_id,
        action: 'modified',
        actor: actor.name,
        old_value: { merged_from: source_group_id },
        new_value: { status: 'merged_into', target_group: target_group_id },
        notes: notes || `Merged group ${source_group_id} into ${target_group_id}`,
        created_at: new Date().toISOString(),
      };
      pushComparisonAuditLog(comparisonId, auditEntry);

      try {
        await saveCanonicalGroup(tgtGroup);
        await saveCanonicalGroup(srcGroup);
        await logAuditAction(auditEntry);
      } catch (dbErr: any) {
        console.error('[SOR_DB_PERSIST_ERROR] Merge groups persistence failed:', dbErr);
        if (isPersistentDbRequired()) {
          return NextResponse.json(
            {
              error: 'Failed to persist group merge to database.',
              code: 'DB_PERSISTENCE_FAILED',
              details: dbErr?.code ? `PostgreSQL error [${dbErr.code}]` : undefined,
            },
            { status: 503 },
          );
        }
      }

      return NextResponse.json({
        success: true,
        comparison_id: comparisonId,
        targetGroup: tgtGroup,
        audit: auditEntry,
      });
    }

    // 11. Split Member (Scoped to comparison_id)
    if (method === 'POST' && subPath === 'groups/split') {
      if (!hasFileMutationPermission(session)) {
        return NextResponse.json(
          { error: 'Forbidden: Only authorized engineers or administrators can split groups.' },
          { status: 403 },
        );
      }
      const body = await req.json();
      const compCheck = extractComparisonIdParam(url, body);
      if (compCheck.errorResponse) return compCheck.errorResponse;
      const comparisonId = compCheck.comparisonId!;

      const comparison = await resolveAndHydrateComparison(comparisonId);
      if (!comparison) {
        return NextResponse.json({ error: 'Comparison not found.', code: 'COMPARISON_NOT_FOUND' }, { status: 404 });
      }
      if (isComparisonReadOnly(comparison)) {
        return NextResponse.json(
          { error: `Cannot split groups in a ${comparison.status} comparison.`, code: 'COMPARISON_READ_ONLY' },
          { status: 409 },
        );
      }

      const { group_id, member_id, notes } = body;
      if (!group_id || !member_id) {
        return NextResponse.json({ error: 'group_id and member_id are required' }, { status: 400 });
      }

      const compGroupMap = await ensureComparisonGroupsHydrated(comparisonId);
      const group = compGroupMap.get(group_id);
      if (!group || !group.members) {
        return NextResponse.json({ error: `Group "${group_id}" not found in this comparison` }, { status: 404 });
      }

      const memIndex = group.members.findIndex((m) => m.id === member_id);
      if (memIndex === -1) {
        return NextResponse.json({ error: `Member "${member_id}" not found in group` }, { status: 404 });
      }

      const [member] = group.members.splice(memIndex, 1);
      const newGroupId = crypto.randomUUID();
      member.group_id = newGroupId;
      member.comparison_id = comparisonId;
      member.match_class = 'Strong';
      member.confidence = 100;
      member.review_status = 'approved';

      const newGroup: SorItemGroupRecord = {
        id: newGroupId,
        comparison_id: comparisonId,
        canonical_name: (member.item?.raw_description || member.item?.full_description || 'Split Group Item').slice(0, 80),
        category: member.item?.category || group.category,
        canonical_unit: member.item?.unit_norm || group.canonical_unit,
        attributes: { ...group.attributes },
        status: 'active',
        members: [member],
      };

      compGroupMap.set(newGroupId, newGroup);

      const auditEntry: SorMatchAuditRecord = {
        id: crypto.randomUUID(),
        comparison_id: comparisonId,
        group_id: newGroupId,
        member_id,
        action: 'modified',
        actor: actor.name,
        old_value: { split_from_group: group_id },
        new_value: { new_group_id: newGroupId },
        notes: notes || `Split member ${member_id} from group ${group_id} into ${newGroupId}`,
        created_at: new Date().toISOString(),
      };
      pushComparisonAuditLog(comparisonId, auditEntry);

      try {
        await saveCanonicalGroup(group);
        await saveCanonicalGroup(newGroup);
        await logAuditAction(auditEntry);
      } catch (dbErr: any) {
        console.error('[SOR_DB_PERSIST_ERROR] Split member persistence failed:', dbErr);
        if (isPersistentDbRequired()) {
          compGroupMap.delete(newGroupId);
          group.members.splice(memIndex, 0, member);
          member.group_id = group_id;
          return NextResponse.json(
            {
              error: 'Failed to persist split member to database.',
              code: 'DB_PERSISTENCE_FAILED',
              details: dbErr?.code ? `PostgreSQL error [${dbErr.code}]` : undefined,
            },
            { status: 503 },
          );
        }
      }

      return NextResponse.json({
        success: true,
        comparison_id: comparisonId,
        newGroup,
        remainingGroup: group,
        audit: auditEntry,
      });
    }

    // 12. Unit Conversion via sor_unit_map
    if (method === 'POST' && subPath === 'unit-conversion') {
      const body = await req.json();
      const { source_unit, canonical_unit, dimension, conversion_factor, reason } = body;

      if (!source_unit || !canonical_unit || conversion_factor == null) {
        return NextResponse.json(
          { error: 'source_unit, canonical_unit, and conversion_factor are required' },
          { status: 400 },
        );
      }

      try {
        await addUnitConversion(
          source_unit,
          canonical_unit,
          dimension || 'unsupported',
          Number(conversion_factor),
          reason || 'User defined unit conversion',
        );
      } catch (dbErr: any) {
        console.error('[SOR_DB_PERSIST_ERROR] Unit conversion persistence failed:', dbErr);
        if (isPersistentDbRequired()) {
          return NextResponse.json(
            {
              error: 'Failed to persist unit conversion to database.',
              code: 'DB_PERSISTENCE_FAILED',
              details: dbErr?.code ? `PostgreSQL error [${dbErr.code}]` : undefined,
            },
            { status: 503 },
          );
        }
        console.warn('[SOR_DB_PERSIST_WARN]', dbErr);
      }

      return NextResponse.json({
        success: true,
        conversion: { source_unit, canonical_unit, factor: conversion_factor, reason },
      });
    }

    // 13. Audit Logs (Strictly Scoped to comparison_id)
    if (method === 'GET' && subPath === 'audit-logs') {
      const compCheck = extractComparisonIdParam(url);
      if (compCheck.errorResponse) return compCheck.errorResponse;
      const comparisonId = compCheck.comparisonId!;

      const comparison = await resolveAndHydrateComparison(comparisonId);
      if (!comparison) {
        return NextResponse.json({ error: 'Comparison not found.', code: 'COMPARISON_NOT_FOUND' }, { status: 404 });
      }

      let logs = memoryAuditLogsByComparison.get(comparisonId) || [];
      try {
        const dbLogs = await getAuditLogsForComparisonFromDb(comparisonId);
        if (dbLogs && dbLogs.length > 0) {
          logs = dbLogs;
        }
      } catch {
        // Fallback to comparison memory logs
      }

      return NextResponse.json({
        comparison_id: comparisonId,
        total: logs.length,
        logs,
      });
    }

    // 11. Authorities Management
    if (method === 'GET' && subPath === 'authorities') {
      return NextResponse.json({
        mappings: getAuthorityMappings(),
      });
    }

    if (method === 'POST' && subPath === 'authorities') {
      const body = await req.json();
      const { authority_code, authority_name, state_name, keywords } = body;
      if (!authority_code || !state_name) {
        return NextResponse.json({ error: 'authority_code and state_name are required' }, { status: 400 });
      }

      addAuthorityMapping({
        authority_code,
        authority_name: authority_name || authority_code,
        state_name,
        keywords: keywords || [authority_code],
      });

      return NextResponse.json({
        success: true,
        mappings: getAuthorityMappings(),
      });
    }

    // 13B. Server-Side Dashboard Metrics Aggregation (Strictly Scoped to comparison_id)
    if (method === 'GET' && subPath === 'dashboard-metrics') {
      const compCheck = extractComparisonIdParam(url);
      if (compCheck.errorResponse) return compCheck.errorResponse;
      const comparisonId = compCheck.comparisonId!;

      const comparison = await resolveAndHydrateComparison(comparisonId);
      if (!comparison) {
        return NextResponse.json({ error: 'Comparison not found.', code: 'COMPARISON_NOT_FOUND' }, { status: 404 });
      }

      const compGroupMap = await ensureComparisonGroupsHydrated(comparisonId);
      const allAnnotated = getAnnotatedComparisonFiles(comparisonId);
      const files = allAnnotated.filter(
        (f) => f.is_active !== false && f.status === 'extracted',
      );
      const sampleFilesCount = files.filter((f) => f.file_origin === 'sample').length;
      const archivedFilesCount = allAnnotated.filter((f) => f.is_active === false).length;
      const groups = Array.from(compGroupMap.values());

      let totalItems = 0;
      const stateCounts: Record<string, number> = {};
      const catCounts: Record<string, number> = {};

      for (const file of files) {
        const items = memoryItems.get(file.id) || [];
        for (const it of items) {
          totalItems++;
          if (it.state_name) {
            stateCounts[it.state_name] = (stateCounts[it.state_name] || 0) + 1;
          }
          const cat = it.category || 'Other';
          catCounts[cat] = (catCounts[cat] || 0) + 1;
        }
      }

      const statesList = Object.keys(stateCounts);
      const categoryDistribution = Object.entries(catCounts).map(([category, count]) => ({
        category,
        count,
        percentage: totalItems > 0 ? Number(((count / totalItems) * 100).toFixed(1)) : 0,
      }));

      let tier1Count = 0;
      let tier2Count = 0;
      let conflictCount = 0;
      let pendingReviewCount = 0;
      let approvedReviewCount = 0;
      let rejectedReviewCount = 0;
      const activeFileIds = new Set(files.map((f) => f.id));

      for (const g of groups) {
        if (g.status !== 'active') continue;
        const mems = (g.members || []).filter((m) => activeFileIds.has(m.file_id));
        if (mems.length === 0) continue;

        const proposalStates = new Set(mems.map((m) => m.state_name));
        if (mems.some((m) => m.state_rate_status === 'state_rate_conflict')) {
          conflictCount++;
        }
        if (proposalStates.size >= 2 && mems.some((m) => m.review_status === 'pending')) {
          pendingReviewCount++;
        }
        for (const m of mems) {
          if (m.review_status === 'approved' || m.review_status === 'promoted_strong') approvedReviewCount++;
          else if (m.review_status === 'rejected') rejectedReviewCount++;
        }

        const fileMap = new Map(files.map((f) => [f.id, f]));
        const approvedMems = mems.filter((m) => {
          const f = m.file_id ? fileMap.get(m.file_id) : undefined;
          const gstKnown = !f || f.gst_basis !== 'unknown';
          const rate = m.selected_rate_ex_gst ?? m.item?.rate_ex_gst;
          return (
            (m.review_status === 'approved' || m.review_status === 'promoted_strong') &&
            m.state_rate_status !== 'state_rate_conflict' &&
            gstKnown &&
            rate != null &&
            rate > 0 &&
            (m.match_class === 'Strong' || m.match_class === 'Conditional')
          );
        });

        const qualifyingStates = new Set(approvedMems.map((m) => m.state_name));
        if (qualifyingStates.size >= 2) {
          const hasConditional = approvedMems.some((m) => m.match_class === 'Conditional');
          if (hasConditional) {
            tier2Count++;
          } else {
            tier1Count++;
          }
        }
      }

      const activeGroups = groups.filter(
        (g) => g.status === 'active' && g.is_test !== true && (g.members || []).some((m) => activeFileIds.has(m.file_id)),
      );

      const summary: DashboardMetricSummary = {
        comparison_id: comparisonId,
        totalItems,
        totalGroups: activeGroups.length,
        totalStates: statesList.length,
        statesList,
        totalFiles: files.length,
        activeFilesCount: files.length,
        sampleFilesCount,
        archivedFilesCount,
        tier1Count,
        tier2Count,
        conflictCount,
        pendingReviewCount,
        approvedReviewCount,
        rejectedReviewCount,
        stateCounts,
        categoryDistribution,
      };

      return NextResponse.json(summary);
    }

    // 14. Phase 3 Comparison Dashboard Data (Strictly Scoped to comparison_id)
    if (method === 'GET' && subPath === 'dashboard') {
      const compCheck = extractComparisonIdParam(url);
      if (compCheck.errorResponse) return compCheck.errorResponse;
      const comparisonId = compCheck.comparisonId!;

      const comparison = await resolveAndHydrateComparison(comparisonId);
      if (!comparison) {
        return NextResponse.json({ error: 'Comparison not found.', code: 'COMPARISON_NOT_FOUND' }, { status: 404 });
      }

      const includeConditional = url.searchParams.get('include_conditional') === 'true';
      const referenceState = url.searchParams.get('reference_state') || undefined;

      const compGroupMap = await ensureComparisonGroupsHydrated(comparisonId);
      const annotatedFiles = getAnnotatedComparisonFiles(comparisonId).filter(
        (f) => f.is_active !== false && f.status === 'extracted',
      );
      const activeIds = new Set(annotatedFiles.map((f) => f.id));
      const groups = Array.from(compGroupMap.values()).filter(
        (g) => g.status === 'active' && (g.members || []).some((m) => activeIds.has(m.file_id)),
      );
      const activeItems: SorItemRecord[] = [];
      for (const fId of Array.from(activeIds)) {
        activeItems.push(...(memoryItems.get(fId) || []));
      }
      const { exclusions } = filterEligibleItems(activeItems);
      const realExclusions: Record<string, number> = {
        'Add-on items': exclusions.is_addon,
        'Percentage-based items': exclusions.is_percentage_based,
        'Lump-sum packages': exclusions.is_lump_sum,
        'Missing unit / headings': exclusions.unit_missing + exclusions.zero_rate + exclusions.null_rate,
      };

      const dataset = buildComparisonDataset(groups, annotatedFiles, {
        includeConditional,
        referenceState,
        exclusions: realExclusions,
        activeItems,
      });

      const insights =
        annotatedFiles.length === 0
          ? []
          : generateVerifiedInsights(
              dataset.rows,
              dataset.categorySummaries,
              dataset.sourceAnalytics,
              dataset.kpis,
            );

      return NextResponse.json({
        comparison_id: comparisonId,
        ...dataset,
        insights,
      });
    }

    // 15. Phase 3 Excel Export (Strictly Scoped to comparison_id)
    if (method === 'GET' && subPath === 'export/excel') {
      const compCheck = extractComparisonIdParam(url);
      if (compCheck.errorResponse) return compCheck.errorResponse;
      const comparisonId = compCheck.comparisonId!;

      const comparison = await resolveAndHydrateComparison(comparisonId);
      if (!comparison) {
        return NextResponse.json({ error: 'Comparison not found.', code: 'COMPARISON_NOT_FOUND' }, { status: 404 });
      }

      const referenceState = url.searchParams.get('reference_state') || undefined;
      const compGroupMap = await ensureComparisonGroupsHydrated(comparisonId);
      const annotatedFiles = getAnnotatedComparisonFiles(comparisonId).filter(
        (f) => f.is_active !== false && f.status === 'extracted',
      );
      const activeIds = new Set(annotatedFiles.map((f) => f.id));
      const groups = Array.from(compGroupMap.values()).filter(
        (g) => g.status === 'active' && (g.members || []).some((m) => activeIds.has(m.file_id)),
      );
      const activeItems: SorItemRecord[] = [];
      for (const fId of Array.from(activeIds)) {
        activeItems.push(...(memoryItems.get(fId) || []));
      }
      const { exclusions } = filterEligibleItems(activeItems);
      const realExclusions: Record<string, number> = {
        'Add-on items': exclusions.is_addon,
        'Percentage-based items': exclusions.is_percentage_based,
        'Lump-sum packages': exclusions.is_lump_sum,
        'Missing unit / headings': exclusions.unit_missing + exclusions.zero_rate + exclusions.null_rate,
      };
      const files = annotatedFiles;

      const tier1Dataset = buildComparisonDataset(groups, files, {
        includeConditional: false,
        referenceState,
        exclusions: realExclusions,
        activeItems,
      });
      const tier2Dataset = buildComparisonDataset(groups, files, {
        includeConditional: true,
        referenceState,
        exclusions: realExclusions,
        activeItems,
      });

      const insights =
        files.length === 0
          ? []
          : generateVerifiedInsights(
              tier2Dataset.rows,
              tier2Dataset.categorySummaries,
              tier2Dataset.sourceAnalytics,
              tier2Dataset.kpis,
            );

      const pendingAndConflicts: any[] = [];
      for (const g of groups) {
        const mems = g.members || [];
        const states = Array.from(new Set(mems.map((m) => m.state_name)));
        const isConflict = mems.some((m) => m.state_rate_status === 'state_rate_conflict');
        const isPending = mems.some((m) => m.review_status === 'pending');
        if (isConflict || (isPending && states.length >= 2)) {
          pendingAndConflicts.push({
            group_id: g.id,
            canonical_name: g.canonical_name,
            category: g.category,
            unit: g.canonical_unit,
            states_involved: states.join(', '),
            status: isConflict ? 'State Rate Conflict' : 'Pending Cross-State Review',
            details: mems.flatMap((m) => m.warnings || []).join('; ') || `${mems.length} sources matched across ${states.length} states`,
          });
        }
      }

      const excludedItems: any[] = [];
      for (const f of files) {
        const items = memoryItems.get(f.id) || [];
        for (const it of items) {
          let reason: string | null = null;
          if (it.is_addon) reason = 'Add-on item';
          else if (it.is_percentage_based) reason = 'Percentage-based pricing';
          else if (it.is_lump_sum) reason = 'Lump-sum package';
          else if (!it.unit || it.flag_notes?.includes('unit_missing')) reason = 'Missing unit';
          else if (it.rate_as_stated == null && it.rate_ex_gst == null) reason = 'Unpriced / null rate';
          else if (it.rate_as_stated === 0 || it.rate_ex_gst === 0 || it.flag_notes?.includes('zero_rate')) reason = 'Zero rate';

          if (reason) {
            excludedItems.push({
              file_name: f.filename || 'Uploaded File',
              sheet_name: it.sheet_name || f.selected_sheet || 'Sheet1',
              source_row: it.source_row,
              item_no: it.item_no || '—',
              description: it.full_description,
              unit: it.unit || '—',
              rate: it.rate_as_stated,
              reason,
            });
          }
        }
      }

      const skippedRows: any[] = [];
      for (const f of files) {
        let skipped = memorySkipped.get(f.id);
        if (!skipped) {
          skipped = await loadSkippedRowsFromDb(f.id).catch(() => []);
        }
        for (const sk of skipped) {
          skippedRows.push({
            file_name: f.filename || 'Uploaded File',
            sheet_name: sk.sheet_name || f.selected_sheet || 'Sheet1',
            source_row: sk.source_row,
            description: (sk.raw_data?.desc as string) || (sk.raw_data?.raw_description as string) || (sk.raw_data as any)?.full_description || 'Non-item structural row',
            skip_reason: sk.skip_reason || 'Structural non-item row',
          });
        }
      }

      const crossStateRowKeys = new Set<string>();
      const crossStateItemIds = new Set<string>();

      for (const g of groups) {
        const mems = g.members || [];
        const states = new Set(mems.map((m) => m.state_name));
        if (states.size >= 2) {
          for (const m of mems) {
            if (m.item_id) crossStateItemIds.add(m.item_id);
            if (m.file_id && m.source_rows) {
              for (const r of m.source_rows) {
                crossStateRowKeys.add(`${m.file_id}_${r}`);
              }
            }
            if (m.item?.file_id && m.item?.source_row) {
              crossStateRowKeys.add(`${m.item.file_id}_${m.item.source_row}`);
            }
          }
        }
      }

      const activeConfirmedStates = new Set(
        files
          .filter((f) => f.state_confirmed && f.state_name)
          .map((f) => f.state_name!)
      );
      const multiStateAvailable = activeConfirmedStates.size >= 2;

      const unmatchedRows: any[] = [];
      for (const f of files) {
        if (!f.state_confirmed || !f.state_name || f.is_active === false) continue;
        const items = memoryItems.get(f.id) || [];

        for (const it of items) {
          if (
            it.is_addon ||
            it.is_percentage_based ||
            it.is_lump_sum ||
            !it.unit ||
            it.rate_ex_gst == null ||
            it.rate_ex_gst <= 0 ||
            it.flag_notes?.includes('unit_missing') ||
            it.flag_notes?.includes('zero_rate')
          ) {
            continue;
          }

          const rowKey = `${f.id}_${it.source_row}`;
          const isCrossStateMatched = (it.id && crossStateItemIds.has(it.id)) || crossStateRowKeys.has(rowKey);

          if (!isCrossStateMatched) {
            const reason = multiStateAvailable
              ? 'No comparable canonical item found across other active state schedules in this comparison'
              : 'Single-state schedule in this comparison; add a second state workbook to compare';

            unmatchedRows.push({
              source_state: f.state_name,
              authority_code: f.authority_code || '—',
              sor_year: f.sor_year || '—',
              file_name: f.filename,
              sheet_name: it.sheet_name || f.selected_sheet || 'Sheet1',
              source_row: it.source_row,
              item_no: it.item_no || '—',
              original_description: it.raw_description || it.full_description,
              normalized_description: it.full_description,
              original_unit: it.unit || '—',
              normalized_unit: it.unit_norm || it.unit || '—',
              original_rate: it.rate_as_stated ?? it.rate_ex_gst,
              category: it.category || 'Other',
              reason,
            });
          }
        }
      }

      unmatchedRows.sort((a, b) => {
        if (a.source_state !== b.source_state) return a.source_state.localeCompare(b.source_state);
        return a.source_row - b.source_row;
      });

      const buffer = await generateComparisonWorkbookBuffer({
        tier1Rows: tier1Dataset.rows,
        tier2Rows: tier2Dataset.rows,
        availableStates: tier1Dataset.availableStates,
        referenceState: tier1Dataset.referenceState,
        categorySummaries: tier1Dataset.categorySummaries,
        insights,
        excludedItems,
        skippedRows,
        pendingAndConflicts,
        unmatchedRows,
      });

      return new Response(new Uint8Array(buffer), {
        status: 200,
        headers: {
          'Content-Type': 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
          'Content-Disposition': `attachment; filename="State_SOR_Comparison_${comparison.reference_code || comparisonId.slice(0, 8)}.xlsx"`,
        },
      });
    }

    // 16. Admin Data Purge (Admin role required)
    if (method === 'POST' && subPath === 'admin/purge') {
      if (!isAdminUser(session)) {
        return NextResponse.json(
          { error: 'Forbidden: Only administrators may run purge operations.' },
          { status: 403 },
        );
      }
      const body = await req.json().catch(() => ({}));
      const testOnly = !!body.testOnly;
      const includeApprovedMappings = !!body.includeApprovedMappings;

      try {
        await purgeProjectData({ testOnly, includeApprovedMappings });
      } catch (dbErr) {
        console.warn('[SOR_DB_PURGE_WARN]', dbErr);
      }

      if (!testOnly) {
        clearRuntimeCachesForTest();
      }

      return NextResponse.json({
        success: true,
        message: testOnly ? 'Test project data purged successfully' : 'All project data purged successfully',
      });
    }

    return NextResponse.json({ error: `Not found: ${subPath}` }, { status: 404 });
  } catch (err: any) {
    console.error('[SOR_COMPARISON_API_ERROR]', err);
    return NextResponse.json({ error: err.message || 'Internal server error in SOR comparison' }, { status: 500 });
  }
}

