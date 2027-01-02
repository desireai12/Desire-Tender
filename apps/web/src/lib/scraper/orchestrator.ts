import crypto from 'crypto';
import { STATE_PORTALS, crawlStateGePNICPortalDetailed } from '../gepnic-crawler';
import { SHPP_BASE_URL, crawlRajasthanShppPortalDetailed } from '../rajasthan-shpp-crawler';
import { crawlTelanganaPortalDetailed } from '../telangana-crawler';
import {
  CrawlOptions,
  PortalDescriptor,
  PortalExecutionStatus,
  PortalScanLogEntry,
  PortalScanResult,
  ScrapedTenderRecord,
  ScraperRunStatus,
  ScraperRunSummary,
  ScraperWriteGuardResult,
  slugifyPortalId,
} from './types';

export const SHARED_PRODUCTION_PROJECT_REF = 'udwjptggvaavoemuvjbm';

// 1 Rajasthan SHPP + 35 NIC GePNIC + 1 Telangana = 37 Automated Portals
export const DEFAULT_AUTOMATED_PORTALS: string[] = [
  'Rajasthan',
  ...Object.keys(STATE_PORTALS),
  'Telangana',
];

export const DEFAULT_SCAN_KEYWORDS: string[] = [
  'Water Supply',
  'Solar',
  'STP or treatment',
  'Turnkey',
  'Augmentation',
  'JJM',
];

/**
 * Complete 40-portal inventory with accurate automation & access classification.
 * Never claims unsupported or CAPTCHA/geo-blocked portals are automated.
 */
export function getPortalInventory(): PortalDescriptor[] {
  const list: PortalDescriptor[] = [
    {
      id: 'rajasthan-shpp',
      name: 'Rajasthan',
      url: `${SHPP_BASE_URL}/`,
      category: 'State',
      adapter: 'rajasthan_shpp',
      automated: true,
      accessNote: 'Migrated from obsolete NIC GePNIC to official Rajasthan SHPP public JSON API.',
    },
    ...Object.entries(STATE_PORTALS).map(([name, url]) => {
      const isCentral =
        name.startsWith('Central') ||
        ['BHEL', 'NTPC', 'Indian Oil (IOCL)', 'Coal India (CIL)', 'PMGSY / NRRDA', 'Defence eProcurement'].includes(name);
      return {
        id: slugifyPortalId(name),
        name,
        url,
        category: (isCentral ? 'Central' : 'State') as PortalDescriptor['category'],
        adapter: 'gepnic' as const,
        automated: true,
      };
    }),
  ];

  list.push(
    {
      id: 'telangana',
      name: 'Telangana',
      url: 'https://tender.telangana.gov.in',
      category: 'State',
      adapter: 'telangana',
      automated: true,
    },
    {
      id: 'gujarat',
      name: 'Gujarat',
      url: 'https://tender.nprocure.com',
      category: 'State',
      adapter: 'nprocure',
      automated: false,
      accessNote: 'Geo-fenced to Indian IPs on cloud serverless origins; requires manual access or Indian-egress execution.',
    },
    {
      id: 'karnataka',
      name: 'Karnataka',
      url: 'https://kppp.karnataka.gov.in',
      category: 'State',
      adapter: 'manual',
      automated: false,
      accessNote: 'Protected by Cloudflare Turnstile anti-bot challenge; manual access required.',
    },
    {
      id: 'chhattisgarh',
      name: 'Chhattisgarh',
      url: 'https://eproc.cgstate.gov.in',
      category: 'State',
      adapter: 'manual',
      automated: false,
      accessNote: 'Protected by mandatory server-side graphical CAPTCHA; manual access required.',
    }
  );

  return list;
}

function extractSupabaseRef(url: string): string | null {
  if (!url) return null;
  const m = url.match(/https:\/\/([a-zA-Z0-9_-]+)\.supabase\.co/i);
  return m ? m[1].toLowerCase() : null;
}

/**
 * CRITICAL SAFETY GUARD:
 * Preview and Production currently share udwjptggvaavoemuvjbm.supabase.co.
 * This guard fails closed and disables all scraper DB writes whenever a non-production
 * environment (Preview or local dev) points at the shared Production Supabase project.
 */
export function evaluateScraperWriteGuard(env: Record<string, string | undefined> = process.env): ScraperWriteGuardResult {
  const supabaseUrl = (env.SUPABASE_URL || env.NEXT_PUBLIC_SUPABASE_URL || '').trim();
  const projectRef = extractSupabaseRef(supabaseUrl);
  const vercelEnv = (env.VERCEL_ENV || '').trim().toLowerCase();
  const nodeEnv = (env.NODE_ENV || '').trim().toLowerCase();
  const environment = vercelEnv || (nodeEnv === 'production' ? 'production' : 'development');

  if (!supabaseUrl) {
    return {
      writeAllowed: false,
      dryRun: true,
      environment,
      projectRef: null,
      reason: 'SUPABASE_NOT_CONFIGURED',
    };
  }

  const isSharedProductionDb = projectRef === SHARED_PRODUCTION_PROJECT_REF;

  if (isSharedProductionDb && environment !== 'production') {
    return {
      writeAllowed: false,
      dryRun: true,
      environment,
      projectRef,
      reason: `PREVIEW_SHARED_PRODUCTION_DB_GUARD: Writes disabled in '${environment}' because SUPABASE_URL points to shared Production project '${projectRef}'. Configure an isolated Preview Supabase project to enable Preview writes.`,
    };
  }

  return {
    writeAllowed: true,
    dryRun: false,
    environment,
    projectRef,
    reason: isSharedProductionDb
      ? 'Production environment authorized for Production database writes.'
      : `Isolated non-production database ('${projectRef || 'local'}') authorized for writes.`,
  };
}

export interface TenderUpsertStats {
  inserted: number;
  updated: number;
  skipped: number;
  error: string | null;
}

export interface ScraperPersistenceAdapter {
  hasActiveRun?: (excludeRunId?: string) => Promise<boolean>;
  upsertDiscoveryTenders: (tenders: ScrapedTenderRecord[]) => Promise<TenderUpsertStats>;
  createOrUpdateRun?: (summary: ScraperRunSummary) => Promise<{ error: string | null }>;
  insertPortalLogs?: (runId: string, logs: PortalScanLogEntry[]) => Promise<{ error: string | null }>;
}

/**
 * Supabase persistence adapter with strict lifecycle-row protection:
 * NEVER overwrites existing public.tenders rows whose current_stage !== 'DISCOVERY'.
 * Gracefully handles unmigrated scraper_runs / portal_scan_logs tables without breaking scans.
 */
export function createSupabaseScraperAdapter(supabaseClient: any): ScraperPersistenceAdapter {
  return {
    async hasActiveRun(excludeRunId?: string) {
      if (!supabaseClient) return false;
      try {
        const fiveMinAgo = new Date(Date.now() - 5 * 60 * 1000).toISOString();
        const { data, error } = await supabaseClient
          .from('scraper_runs')
          .select('id')
          .eq('status', 'running')
          .gte('started_at', fiveMinAgo)
          .limit(5);
        if (error) return false; // Table may not exist yet before migration
        if (!Array.isArray(data) || data.length === 0) return false;
        return data.some((row: any) => !excludeRunId || String(row.id) !== String(excludeRunId));
      } catch {
        return false;
      }
    },

    async upsertDiscoveryTenders(tenders: ScrapedTenderRecord[]): Promise<TenderUpsertStats> {
      if (!supabaseClient || tenders.length === 0) {
        return { inserted: 0, updated: 0, skipped: 0, error: null };
      }

      // Deduplicate by normalized tender ID
      const uniqueMap = new Map<string, ScrapedTenderRecord>();
      let skipped = 0;
      for (const t of tenders) {
        const rawId = String(t.tender_id || '').trim().slice(0, 95);
        if (!rawId || !t.title || !String(t.title).trim()) {
          skipped++;
          continue;
        }
        if (!uniqueMap.has(rawId)) {
          uniqueMap.set(rawId, t);
        } else {
          skipped++;
        }
      }

      const candidateIds = Array.from(uniqueMap.keys());
      if (candidateIds.length === 0) {
        return { inserted: 0, updated: 0, skipped, error: null };
      }

      try {
        // Check existing rows to protect internal lifecycle records (current_stage !== 'DISCOVERY')
        const { data: existingRows, error: lookupErr } = await supabaseClient
          .from('tenders')
          .select('id, current_stage')
          .in('id', candidateIds);

        if (lookupErr) {
          return { inserted: 0, updated: 0, skipped, error: lookupErr.message || String(lookupErr) };
        }

        const existingStageById = new Map<string, string>();
        for (const r of existingRows || []) {
          existingStageById.set(String(r.id), String(r.current_stage || ''));
        }

        const rowsToUpsert: any[] = [];
        let inserted = 0;
        let updated = 0;

        for (const [uniqueId, t] of uniqueMap.entries()) {
          const existingStage = existingStageById.get(uniqueId);
          // STRICT PROTECTION: Never overwrite internal lifecycle tenders
          if (existingStage && existingStage !== 'DISCOVERY') {
            skipped++;
            continue;
          }

          if (existingStage === 'DISCOVERY') {
            updated++;
          } else {
            inserted++;
          }

          rowsToUpsert.push({
            id: uniqueId,
            tender_name: String(t.title || 'Untitled Tender').trim().slice(0, 250),
            project_category: String(t.sector || 'Infrastructure EPC').trim().slice(0, 50),
            department_assigned: String(t.department || t.state || 'General').trim().slice(0, 95),
            current_stage: 'DISCOVERY',
            stage_status: String(t.status || 'Live').trim().slice(0, 50),
            eligibility_result: {
              state: t.state,
              amount_inr: t.amount_inr,
              value_cr: t.value_cr,
              value_status: t.value_status || (t.value_cr !== null ? 'extracted' : 'unknown'),
              detail_fetch_status: t.detail_fetch_status || 'ok',
              emd_lakhs: t.emd_lakhs ?? null,
              due_date: t.due_date || null,
              publish_date: t.pre_bid_date || null,
              portal_url: t.detail_url || t.document_link || null,
              source_status: t.raw_status || t.status || 'Live',
              source: t.remarks || 'Live Government Portal',
            },
            updated_at: new Date().toISOString(),
          });
        }

        if (rowsToUpsert.length === 0) {
          return { inserted: 0, updated: 0, skipped, error: null };
        }

        const { error: upsertErr } = await supabaseClient
          .from('tenders')
          .upsert(rowsToUpsert, { onConflict: 'id' });

        if (upsertErr) {
          return { inserted: 0, updated: 0, skipped, error: upsertErr.message || String(upsertErr) };
        }

        return { inserted, updated, skipped, error: null };
      } catch (err: any) {
        return { inserted: 0, updated: 0, skipped, error: err?.message || String(err) };
      }
    },

    async createOrUpdateRun(summary: ScraperRunSummary) {
      if (!supabaseClient) return { error: null };
      try {
        const { error } = await supabaseClient.from('scraper_runs').upsert(
          [
            {
              id: summary.runId,
              trigger_type: summary.triggerType,
              triggered_by: summary.triggeredBy,
              status: summary.status,
              started_at: summary.startedAt,
              completed_at: summary.hasMore ? null : summary.completedAt,
              total_portals: summary.totalPortals,
              attempted_portals: summary.attemptedPortals,
              successful_portals: summary.successfulPortals,
              failed_portals: summary.failedPortals,
              blocked_portals: summary.blockedPortals,
              total_matches_found: summary.totalMatchesFound,
              records_inserted: summary.recordsInserted,
              records_updated: summary.recordsUpdated,
              records_skipped: summary.recordsSkipped,
              batch_cursor: summary.nextCursor ?? summary.totalPortals,
              error_summary: summary.errorSummary,
            },
          ],
          { onConflict: 'id' }
        );
        return { error: error ? error.message || String(error) : null };
      } catch (err: any) {
        return { error: err?.message || String(err) };
      }
    },

    async insertPortalLogs(runId: string, logs: PortalScanLogEntry[]) {
      if (!supabaseClient || logs.length === 0) return { error: null };
      try {
        const rows = logs.map((l) => ({
          scraper_run_id: runId,
          portal_id: l.portal_id,
          portal_name: l.portal_name,
          portal_url: l.portal_url,
          status: l.status,
          started_at: l.started_at,
          completed_at: l.completed_at,
          duration_ms: l.duration_ms,
          keywords_attempted: l.keywords_attempted,
          records_found: l.records_found,
          records_inserted: l.records_inserted,
          records_updated: l.records_updated,
          retry_count: l.retry_count,
          http_status: l.http_status,
          error_code: l.error_code,
          error_message: l.error_message,
        }));
        const { error } = await supabaseClient.from('portal_scan_logs').insert(rows);
        return { error: error ? error.message || String(error) : null };
      } catch (err: any) {
        return { error: err?.message || String(err) };
      }
    },
  };
}

// Process-level global lock to prevent overlapping manual/scheduled runs within an instance.
// Cross-instance atomicity is enforced by DB hasActiveRun() + partial unique index on scraper_runs (status='running').
export const GLOBAL_SCRAPER_LOCK_KEY = 'scraper:global:active';
const ACTIVE_IN_MEMORY_RUNS = new Map<string, { runId: string; acquiredAt: number }>();
const LOCK_TTL_MS = 120000;

export function clearInMemoryRunLocks(): void {
  ACTIVE_IN_MEMORY_RUNS.clear();
}

export function acquireRunLock(lockKey: string, runId: string = 'global', now: number = Date.now()): boolean {
  const existing = ACTIVE_IN_MEMORY_RUNS.get(lockKey);
  if (existing && now - existing.acquiredAt < LOCK_TTL_MS) {
    return false;
  }
  ACTIVE_IN_MEMORY_RUNS.set(lockKey, { runId, acquiredAt: now });
  return true;
}

export function releaseRunLock(lockKey: string): void {
  ACTIVE_IN_MEMORY_RUNS.delete(lockKey);
}

export function isBlockedStatus(status: PortalExecutionStatus): boolean {
  return (
    status === 'blocked_captcha' ||
    status === 'blocked_geo' ||
    status === 'blocked_access' ||
    status === 'needs_manual_access'
  );
}

export function isFailedStatus(status: PortalExecutionStatus): boolean {
  return (
    status === 'http_error' ||
    status === 'timeout' ||
    status === 'network_error' ||
    status === 'selector_mismatch'
  );
}

export interface RunScraperBatchParams {
  states?: string[];
  keywords?: string[];
  minValueCr?: number;
  maxPerKw?: number;
  batchSize?: number;
  cursor?: number;
  concurrency?: number;
  portalTimeoutMs?: number;
  maxRetries?: number;
  runId?: string;
  triggerType?: 'manual' | 'scheduled';
  triggeredBy?: string;
  dryRun?: boolean;
  skipLock?: boolean;
  writeGuard?: ScraperWriteGuardResult;
  adapter?: ScraperPersistenceAdapter | null;
  portalExecutor?: (state: string, keywords: string[], opts: CrawlOptions) => Promise<PortalScanResult>;
}

async function defaultPortalExecutor(
  state: string,
  keywords: string[],
  opts: CrawlOptions
): Promise<PortalScanResult> {
  const startedAt = new Date().toISOString();
  const portalId = slugifyPortalId(state);

  if (state === 'Gujarat') {
    return {
      portalId: 'gujarat',
      portalName: 'Gujarat',
      portalUrl: 'https://tender.nprocure.com',
      status: 'blocked_geo',
      httpStatus: null,
      formFound: null,
      captchaDetected: false,
      contentType: null,
      keywordsAttempted: 0,
      recordsFound: 0,
      detailFetchFailures: 0,
      recordsFilteredOut: 0,
      retryCount: 0,
      durationMs: 0,
      startedAt,
      completedAt: new Date().toISOString(),
      errorCode: 'GEO_FENCED_MANUAL_SEARCH_ONLY',
      errorMessage: 'Gujarat (nProcure) enforces India-only IP geofencing on cloud serverless origins. Manual search required.',
      partialResult: false,
      tenders: [],
    };
  }

  if (state === 'Karnataka' || state === 'Chhattisgarh') {
    return {
      portalId,
      portalName: state,
      portalUrl: state === 'Karnataka' ? 'https://kppp.karnataka.gov.in' : 'https://eproc.cgstate.gov.in',
      status: 'needs_manual_access',
      httpStatus: null,
      formFound: null,
      captchaDetected: true,
      contentType: null,
      keywordsAttempted: 0,
      recordsFound: 0,
      detailFetchFailures: 0,
      recordsFilteredOut: 0,
      retryCount: 0,
      durationMs: 0,
      startedAt,
      completedAt: new Date().toISOString(),
      errorCode: state === 'Karnataka' ? 'CLOUDFLARE_TURNSTILE' : 'MANDATORY_CAPTCHA',
      errorMessage: `${state} portal requires interactive human verification and cannot be automated.`,
      partialResult: false,
      tenders: [],
    };
  }

  if (state === 'Rajasthan') {
    return await crawlRajasthanShppPortalDetailed(keywords, opts);
  }

  if (state === 'Telangana') {
    return await crawlTelanganaPortalDetailed(keywords, opts);
  }

  const portalUrl = STATE_PORTALS[state];
  if (!portalUrl) {
    return {
      portalId,
      portalName: state,
      portalUrl: '',
      status: 'skipped',
      httpStatus: null,
      formFound: null,
      captchaDetected: false,
      contentType: null,
      keywordsAttempted: 0,
      recordsFound: 0,
      detailFetchFailures: 0,
      recordsFilteredOut: 0,
      retryCount: 0,
      durationMs: 0,
      startedAt,
      completedAt: new Date().toISOString(),
      errorCode: 'UNKNOWN_PORTAL',
      errorMessage: `No portal adapter configured for '${state}'`,
      partialResult: false,
      tenders: [],
    };
  }

  return await crawlStateGePNICPortalDetailed(state, portalUrl, keywords, opts);
}

/**
 * Executes a single controlled, resumable batch of portals with independent
 * failure isolation, partial-result preservation, Preview write guard, and
 * duplicate-run protection.
 */
export async function runScraperBatch(params: RunScraperBatchParams): Promise<ScraperRunSummary> {
  const startedAt = new Date().toISOString();
  const states = params.states && params.states.length > 0 ? params.states : DEFAULT_AUTOMATED_PORTALS;
  const keywords = params.keywords && params.keywords.length > 0 ? params.keywords : DEFAULT_SCAN_KEYWORDS;
  const minValueCr = params.minValueCr ?? 1.0;
  const maxPerKw = params.maxPerKw ?? (states.length > 6 ? 3 : 6);
  const batchSize = Math.max(1, Math.min(params.batchSize ?? 5, 10));
  const cursor = Math.max(0, Math.min(params.cursor ?? 0, states.length));
  const concurrency = Math.max(1, Math.min(params.concurrency ?? 4, batchSize));
  const portalTimeoutMs = params.portalTimeoutMs ?? 18000;
  const maxRetries = params.maxRetries ?? 1;
  const triggerType = params.triggerType ?? 'manual';
  const triggeredBy = params.triggeredBy ?? 'user';
  const runId = params.runId || crypto.randomUUID();
  const executor = params.portalExecutor ?? defaultPortalExecutor;

  const writeGuard = params.writeGuard ?? evaluateScraperWriteGuard();
  const effectiveDryRun = Boolean(params.dryRun) || !writeGuard.writeAllowed;

  const batchStates = states.slice(cursor, cursor + batchSize);
  const totalBatches = Math.max(1, Math.ceil(states.length / batchSize));
  const batchIndex = Math.floor(cursor / batchSize);
  const nextCursor = cursor + batchStates.length < states.length ? cursor + batchStates.length : null;
  const hasMore = nextCursor !== null;

  const lockKey = GLOBAL_SCRAPER_LOCK_KEY;
  if (!params.skipLock) {
    if (!acquireRunLock(lockKey, runId)) {
      return {
        runId,
        triggerType,
        triggeredBy,
        status: 'failed',
        startedAt,
        completedAt: new Date().toISOString(),
        totalPortals: states.length,
        attemptedPortals: 0,
        successfulPortals: 0,
        emptyPortals: 0,
        failedPortals: 0,
        blockedPortals: 0,
        totalMatchesFound: 0,
        recordsInserted: 0,
        recordsUpdated: 0,
        recordsSkipped: 0,
        batchIndex,
        totalBatches,
        cursor,
        nextCursor,
        hasMore,
        writeGuard,
        dbSyncError: null,
        errorSummary: 'DUPLICATE_SCAN_IN_PROGRESS: Another manual or scheduled scan is already running.',
        portalResults: [],
      };
    }

    if (!effectiveDryRun && params.adapter?.hasActiveRun) {
      const dbActive = await params.adapter.hasActiveRun(runId);
      if (dbActive) {
        releaseRunLock(lockKey);
        return {
          runId,
          triggerType,
          triggeredBy,
          status: 'failed',
          startedAt,
          completedAt: new Date().toISOString(),
          totalPortals: states.length,
          attemptedPortals: 0,
          successfulPortals: 0,
          emptyPortals: 0,
          failedPortals: 0,
          blockedPortals: 0,
          totalMatchesFound: 0,
          recordsInserted: 0,
          recordsUpdated: 0,
          recordsSkipped: 0,
          batchIndex,
          totalBatches,
          cursor,
          nextCursor,
          hasMore,
          writeGuard,
          dbSyncError: null,
          errorSummary: 'DUPLICATE_SCAN_IN_PROGRESS: Another scan is already active in database.',
          portalResults: [],
        };
      }
    }
  }

  const portalResults: PortalScanResult[] = [];
  let recordsInserted = 0;
  let recordsUpdated = 0;
  let recordsSkipped = 0;
  let dbSyncError: string | null = null;

  try {
    // Run batch with bounded concurrency
    for (let i = 0; i < batchStates.length; i += concurrency) {
      const slice = batchStates.slice(i, i + concurrency);
      const settled = await Promise.all(
        slice.map(async (state) => {
          try {
            return await executor(state, keywords, {
              minValueCr,
              maxPerKw,
              portalTimeoutMs,
              maxRetries,
              preserveUnknownValue: true,
            });
          } catch (err: any) {
            const nowIso = new Date().toISOString();
            return {
              portalId: slugifyPortalId(state),
              portalName: state,
              portalUrl: STATE_PORTALS[state] || '',
              status: 'network_error' as PortalExecutionStatus,
              httpStatus: null,
              formFound: null,
              captchaDetected: false,
              contentType: null,
              keywordsAttempted: 0,
              recordsFound: 0,
              detailFetchFailures: 0,
              recordsFilteredOut: 0,
              retryCount: 0,
              durationMs: 0,
              startedAt: nowIso,
              completedAt: nowIso,
              errorCode: 'UNHANDLED_EXECUTOR_ERROR',
              errorMessage: err?.message || String(err),
              partialResult: false,
              tenders: [],
            };
          }
        })
      );
      portalResults.push(...settled);
    }

    const batchTenders: ScrapedTenderRecord[] = [];
    for (const r of portalResults) {
      if (r.tenders.length > 0) batchTenders.push(...r.tenders);
    }

    // Persist tenders ONLY when write guard allows and not dryRun
    const portalLogEntries: PortalScanLogEntry[] = [];
    if (!effectiveDryRun && params.adapter && batchTenders.length > 0) {
      const upsertRes = await params.adapter.upsertDiscoveryTenders(batchTenders);
      recordsInserted += upsertRes.inserted;
      recordsUpdated += upsertRes.updated;
      recordsSkipped += upsertRes.skipped;
      if (upsertRes.error) {
        dbSyncError = upsertRes.error;
      }
    } else if (effectiveDryRun && batchTenders.length > 0) {
      recordsSkipped += batchTenders.length;
    }

    for (const r of portalResults) {
      portalLogEntries.push({
        portal_id: r.portalId,
        portal_name: r.portalName,
        portal_url: r.portalUrl,
        status: r.status,
        started_at: r.startedAt,
        completed_at: r.completedAt,
        duration_ms: r.durationMs,
        keywords_attempted: r.keywordsAttempted,
        records_found: r.recordsFound,
        records_inserted: 0,
        records_updated: 0,
        retry_count: r.retryCount,
        http_status: r.httpStatus,
        error_code: r.errorCode,
        error_message: r.errorMessage,
      });
    }

    const attemptedPortals = portalResults.filter((r) => r.status !== 'skipped').length;
    const successfulPortals = portalResults.filter((r) => r.status === 'success').length;
    const emptyPortals = portalResults.filter((r) => r.status === 'empty').length;
    const blockedPortals = portalResults.filter((r) => isBlockedStatus(r.status)).length;
    const failedPortals = portalResults.filter((r) => isFailedStatus(r.status)).length;
    const totalMatchesFound = batchTenders.length;

    let status: ScraperRunStatus;
    if (!writeGuard.writeAllowed && !params.dryRun) {
      status = 'blocked_preview_guard';
    } else if (dbSyncError) {
      status = 'failed';
    } else if (attemptedPortals > 0 && successfulPortals === 0 && emptyPortals === 0) {
      status = 'failed';
    } else if (failedPortals > 0 || blockedPortals > 0) {
      status = hasMore ? 'partial' : 'completed_with_warnings';
    } else {
      status = hasMore ? 'partial' : 'completed';
    }

    const errorParts: string[] = [];
    if (!writeGuard.writeAllowed) errorParts.push(writeGuard.reason);
    if (dbSyncError) errorParts.push(`DB Sync Error: ${dbSyncError}`);
    if (blockedPortals > 0) errorParts.push(`${blockedPortals} portal(s) blocked (CAPTCHA/Geo/Access)`);
    if (failedPortals > 0) errorParts.push(`${failedPortals} portal(s) failed (Timeout/HTTP/Selector)`);

    const summary: ScraperRunSummary = {
      runId,
      triggerType,
      triggeredBy,
      status,
      startedAt,
      completedAt: new Date().toISOString(),
      totalPortals: states.length,
      attemptedPortals,
      successfulPortals,
      emptyPortals,
      failedPortals,
      blockedPortals,
      totalMatchesFound,
      recordsInserted,
      recordsUpdated,
      recordsSkipped,
      batchIndex,
      totalBatches,
      cursor,
      nextCursor,
      hasMore,
      writeGuard,
      dbSyncError,
      errorSummary: errorParts.length > 0 ? errorParts.join(' | ') : null,
      portalResults,
    };

    // Persist scan history & portal logs when writes are allowed
    if (!effectiveDryRun && params.adapter) {
      await params.adapter.createOrUpdateRun?.(summary);
      await params.adapter.insertPortalLogs?.(runId, portalLogEntries);
    }

    return summary;
  } finally {
    if (!params.skipLock) {
      releaseRunLock(lockKey);
    }
  }
}
