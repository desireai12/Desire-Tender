'use client';

import React, { useState, useEffect, useCallback, useRef } from 'react';
import { RefreshCw, AlertTriangle, CheckCircle2, Loader2, ShieldAlert, Play } from 'lucide-react';
import { STATE_PORTALS } from '@/lib/gepnic-crawler';
import { getAuthHeaders, clearUserSession, clearAdminSession } from '@/lib/store';

export interface LatestRunMeta {
  id?: string;
  trigger_type?: string;
  status?: string;
  started_at?: string | null;
  completed_at?: string | null;
  total_portals?: number;
  attempted_portals?: number;
  successful_portals?: number;
  failed_portals?: number;
  blocked_portals?: number;
  total_matches_found?: number;
  records_inserted?: number;
  records_updated?: number;
  records_skipped?: number;
  error_summary?: string | null;
}

export interface ScanTelemetrySummary {
  runId: string | null;
  status:
    | 'idle'
    | 'running'
    | 'completed'
    | 'completed_with_warnings'
    | 'failed'
    | 'blocked_portal_access'
    | 'blocked_preview_guard';
  attemptedPortals: number;
  successfulPortals: number;
  emptyPortals: number;
  failedPortals: number;
  blockedPortals: number;
  totalMatchesFound: number;
  recordsInserted: number;
  recordsUpdated: number;
  recordsSkipped: number;
  dbSyncError: string | null;
  writeBlockedReason: string | null;
  nextCursor: number | null;
  message: string;
}

interface DataFreshnessBarProps {
  lastUpdated: string | null;
  lastAttempted?: string | null;
  lastSuccessful?: string | null;
  latestRun?: LatestRunMeta | null;
  onRefreshComplete: () => Promise<void> | void;
  className?: string;
  compact?: boolean;
}

const COOLDOWN_SECONDS = 120; // 2 minutes rate limit cooldown
const STORAGE_KEY = 'desire_last_govt_scan_timestamp';
const BATCH_SIZE = 5;

// 1 Rajasthan SHPP + 35 NIC GePNIC + 1 Telangana = 37 Automated Portals
// (Excludes manual-only Gujarat, Karnataka, Chhattisgarh)
const AUTOMATED_SCAN_PORTALS: string[] = [
  'Rajasthan',
  ...Object.keys(STATE_PORTALS),
  'Telangana',
];
const TOTAL_AUTOMATED_PORTALS = AUTOMATED_SCAN_PORTALS.length;

const DEFAULT_SCAN_KEYWORDS = [
  'Water Supply',
  'Solar',
  'STP or treatment',
  'Turnkey',
  'Augmentation',
  'JJM',
];

export const formatRelativeTime = (isoString: string | null, nowMs: number = Date.now()): string => {
  if (!isoString) return 'No successful refresh yet';
  const timestamp = new Date(isoString).getTime();
  if (isNaN(timestamp)) return 'Unknown';

  const diffMs = nowMs - timestamp;
  if (diffMs < 0) return 'Just now';

  const diffSec = Math.floor(diffMs / 1000);
  const diffMin = Math.floor(diffSec / 60);
  const diffHours = Math.floor(diffMin / 60);
  const diffDays = Math.floor(diffHours / 24);

  if (diffSec < 60) return 'Just now';
  if (diffMin === 1) return '1 minute ago';
  if (diffMin < 60) return `${diffMin} minutes ago`;
  if (diffHours === 1) return '1 hour ago';
  if (diffHours < 24) return `${diffHours} hours ago`;
  if (diffDays === 1) return '1 day ago';
  return `${diffDays} days ago`;
};

export const formatExactTimestampIST = (isoString: string | null): string => {
  if (!isoString) return 'No sync recorded';
  const d = new Date(isoString);
  if (isNaN(d.getTime())) return 'Unknown';

  try {
    const formatted = new Intl.DateTimeFormat('en-IN', {
      timeZone: 'Asia/Kolkata',
      day: 'numeric',
      month: 'short',
      year: 'numeric',
      hour: 'numeric',
      minute: '2-digit',
      hour12: true,
    }).format(d);
    return `${formatted} IST`;
  } catch {
    return d.toLocaleString('en-IN') + ' IST';
  }
};

export const isDataStale = (
  isoString: string | null,
  thresholdHours = 12,
  nowMs: number = Date.now()
): boolean => {
  if (!isoString) return true;
  const timestamp = new Date(isoString).getTime();
  if (isNaN(timestamp)) return true;
  const diffMs = nowMs - timestamp;
  return diffMs > thresholdHours * 60 * 60 * 1000;
};

/**
 * Pure state classifier for scan telemetry (exported for unit testing).
 */
export function classifyScanOutcome(agg: {
  attemptedPortals: number;
  successfulPortals: number;
  emptyPortals: number;
  failedPortals: number;
  blockedPortals: number;
  totalMatchesFound: number;
  recordsInserted: number;
  recordsUpdated: number;
  recordsSkipped: number;
  dbSyncError: string | null;
  writeBlockedReason: string | null;
}): { status: ScanTelemetrySummary['status']; statusType: 'info' | 'success' | 'warning' | 'error'; message: string } {
  const validResponses = agg.successfulPortals + agg.emptyPortals;

  if (agg.writeBlockedReason) {
    return {
      status: 'blocked_preview_guard',
      statusType: 'warning',
      message: `Preview write-protected (dry run): ${agg.attemptedPortals} portals checked (${agg.totalMatchesFound} matches found, 0 written to shared Production DB).`,
    };
  }

  if (agg.dbSyncError) {
    return {
      status: 'failed',
      statusType: 'error',
      message: `Database sync failed: ${agg.dbSyncError} (${agg.totalMatchesFound} discovered, ${agg.recordsInserted} inserted, ${agg.recordsUpdated} updated).`,
    };
  }

  if (agg.attemptedPortals > 0 && validResponses === 0) {
    if (agg.blockedPortals > 0 && agg.failedPortals === 0) {
      return {
        status: 'blocked_portal_access',
        statusType: 'error',
        message: `Blocked portal access: All ${agg.blockedPortals} portal(s) blocked (CAPTCHA / Geo / Access Denied). 0 tenders extracted.`,
      };
    }
    return {
      status: 'failed',
      statusType: 'error',
      message: `Scan failed: 0 of ${agg.attemptedPortals} portals extracted valid responses (${agg.failedPortals} failed, ${agg.blockedPortals} blocked).`,
    };
  }

  if (agg.failedPortals > 0 || agg.blockedPortals > 0) {
    return {
      status: 'completed_with_warnings',
      statusType: 'warning',
      message: `Completed with warnings — ${validResponses}/${agg.attemptedPortals} portals OK (${agg.failedPortals} failed, ${agg.blockedPortals} blocked). ${agg.totalMatchesFound} found, ${agg.recordsInserted} inserted, ${agg.recordsUpdated} updated.`,
    };
  }

  if (agg.totalMatchesFound === 0) {
    return {
      status: 'completed',
      statusType: 'success',
      message: `Scan complete — ${validResponses}/${agg.attemptedPortals} portals verified OK; 0 new matching tenders in this cycle.`,
    };
  }

  return {
    status: 'completed',
    statusType: 'success',
    message: `Scan complete — ${validResponses}/${agg.attemptedPortals} portals OK. ${agg.totalMatchesFound} tenders found (${agg.recordsInserted} inserted, ${agg.recordsUpdated} updated, ${agg.recordsSkipped} skipped).`,
  };
}

export const DataFreshnessBar: React.FC<DataFreshnessBarProps> = ({
  lastUpdated,
  lastAttempted = null,
  lastSuccessful = null,
  latestRun = null,
  onRefreshComplete,
  className = '',
}) => {
  const [isScanning, setIsScanning] = useState(false);
  const [statusMessage, setStatusMessage] = useState<string | null>(null);
  const [statusType, setStatusType] = useState<'info' | 'success' | 'warning' | 'error'>('info');
  const [telemetry, setTelemetry] = useState<ScanTelemetrySummary | null>(null);
  const [resumeCursor, setResumeCursor] = useState<number | null>(null);
  const [resumeRunId, setResumeRunId] = useState<string | null>(null);
  const [cooldownRemaining, setCooldownRemaining] = useState<number>(0);
  const abortRef = useRef(false);

  // Initialize and tick cooldown timer from shared localStorage
  useEffect(() => {
    const checkCooldown = () => {
      try {
        const stored = localStorage.getItem(STORAGE_KEY);
        if (stored) {
          const lastScanTime = parseInt(stored, 10);
          if (!isNaN(lastScanTime)) {
            const elapsedSec = Math.floor((Date.now() - lastScanTime) / 1000);
            const remaining = COOLDOWN_SECONDS - elapsedSec;
            if (remaining > 0) {
              setCooldownRemaining(remaining);
              return;
            }
          }
        }
      } catch {}
      setCooldownRemaining(0);
    };

    checkCooldown();
    const interval = setInterval(checkCooldown, 1000);
    return () => clearInterval(interval);
  }, []);

  const effectiveSuccessful = lastSuccessful || lastUpdated;
  const effectiveAttempted = lastAttempted || latestRun?.started_at || null;
  const stale = isDataStale(effectiveSuccessful, 12);
  const relativeTime = formatRelativeTime(effectiveSuccessful);
  const exactTime = formatExactTimestampIST(effectiveSuccessful);

  const runBatchedScan = useCallback(
    async (startCursor: number = 0, existingRunId?: string | null) => {
      if (isScanning) return;
      if (startCursor === 0 && cooldownRemaining > 0) return;

      abortRef.current = false;
      setIsScanning(true);
      setStatusType('info');
      setResumeCursor(null);

      const totalBatches = Math.ceil(TOTAL_AUTOMATED_PORTALS / BATCH_SIZE);
      let cursor: number | null = startCursor;
      let runId: string | null = existingRunId || null;

      const agg = {
        attemptedPortals: 0,
        successfulPortals: 0,
        emptyPortals: 0,
        failedPortals: 0,
        blockedPortals: 0,
        totalMatchesFound: 0,
        recordsInserted: 0,
        recordsUpdated: 0,
        recordsSkipped: 0,
        dbSyncError: null as string | null,
        writeBlockedReason: null as string | null,
      };

      try {
        while (cursor !== null && !abortRef.current) {
          const batchNum = Math.floor(cursor / BATCH_SIZE) + 1;
          setStatusMessage(
            `Running batch ${batchNum}/${totalBatches} (${agg.attemptedPortals}/${TOTAL_AUTOMATED_PORTALS} portals checked)...`
          );

          const res: Response = await fetch('/api/v1/scraper/scan', {
            method: 'POST',
            headers: {
              'Content-Type': 'application/json',
              ...getAuthHeaders(),
            },
            body: JSON.stringify({
              states: AUTOMATED_SCAN_PORTALS,
              keywords: DEFAULT_SCAN_KEYWORDS,
              min_value_cr: 1.0,
              max_per_kw: 3,
              batch_size: BATCH_SIZE,
              cursor,
              run_id: runId || undefined,
            }),
          });

          if (res.status === 401) {
            clearUserSession();
            clearAdminSession();
            setStatusType('error');
            setStatusMessage('Scan failed: Session expired (12-hour limit). Please log in again.');
            return;
          }

          if (!res.ok) {
            const errData = await res.json().catch(() => ({}));
            setResumeCursor(cursor);
            setResumeRunId(runId);
            setStatusType('error');
            setStatusMessage(
              `Batch ${batchNum}/${totalBatches} failed (HTTP ${res.status}): ${errData.message || errData.error || 'Server error'}. You can resume from portal #${cursor + 1}.`
            );
            return;
          }

          const data: any = await res.json();
          if (data.run_id && !runId) runId = data.run_id;

          agg.attemptedPortals += Number(data.attempted_portals || 0);
          agg.successfulPortals += Number(data.successful_portals || 0);
          agg.emptyPortals += Number(data.empty_portals || 0);
          agg.failedPortals += Number(data.failed_portals || 0);
          agg.blockedPortals += Number(data.blocked_portals || 0);
          agg.totalMatchesFound += Number(data.total_matches_found || 0);
          agg.recordsInserted += Number(data.records_inserted ?? data.supabase_sync?.inserted_count ?? 0);
          agg.recordsUpdated += Number(data.records_updated ?? data.supabase_sync?.updated_count ?? 0);
          agg.recordsSkipped += Number(data.records_skipped ?? data.supabase_sync?.skipped_count ?? 0);

          if (data.supabase_sync?.last_error) {
            agg.dbSyncError = data.supabase_sync.last_error;
          }
          if (data.supabase_sync?.write_blocked_reason) {
            agg.writeBlockedReason = data.supabase_sync.write_blocked_reason;
          }

          cursor = data.has_more && typeof data.next_cursor === 'number' ? data.next_cursor : null;
        }

        // Record scan timestamp in localStorage for cooldown
        try {
          localStorage.setItem(STORAGE_KEY, Date.now().toString());
          setCooldownRemaining(COOLDOWN_SECONDS);
        } catch {}

        const outcome = classifyScanOutcome(agg);
        setStatusType(outcome.statusType);
        setStatusMessage(outcome.message);
        setTelemetry({
          runId,
          status: outcome.status,
          ...agg,
          nextCursor: cursor,
          message: outcome.message,
        });

        await onRefreshComplete();
      } catch (err: any) {
        setResumeCursor(cursor);
        setResumeRunId(runId);
        setStatusType('error');
        setStatusMessage(`Scan interrupted: ${err?.message || 'Network request failed'}`);
      } finally {
        setIsScanning(false);
      }
    },
    [isScanning, cooldownRemaining, onRefreshComplete]
  );

  const handleTriggerScan = useCallback(() => {
    void runBatchedScan(0, null);
  }, [runBatchedScan]);

  const handleResumeScan = useCallback(() => {
    if (resumeCursor !== null) {
      void runBatchedScan(resumeCursor, resumeRunId);
    }
  }, [runBatchedScan, resumeCursor, resumeRunId]);

  return (
    <div className={`flex flex-col gap-2 ${className}`}>
      <div className="flex flex-wrap items-center justify-between gap-3 text-xs">
        {/* Left: Freshness Indicator */}
        <div
          className={`flex items-center space-x-2 px-3 py-1.5 rounded-xl border font-mono transition-all ${
            !effectiveSuccessful
              ? 'border-rose-300 dark:border-rose-800 bg-rose-50 dark:bg-rose-950/50 text-rose-900 dark:text-rose-200'
              : stale
              ? 'border-amber-300 dark:border-amber-800 bg-amber-50 dark:bg-amber-950/50 text-amber-900 dark:text-amber-200'
              : 'border-emerald-300 dark:border-emerald-800 bg-emerald-50 dark:bg-emerald-950/50 text-emerald-900 dark:text-emerald-300'
          }`}
          title={
            !effectiveSuccessful
              ? 'No successful government portal sync recorded yet.'
              : stale
              ? 'Data is over 12 hours old. Click Refresh Data to sync latest tenders from live portals.'
              : 'Data is fresh (< 12 hours old).'
          }
        >
          <span
            className={`w-2 h-2 rounded-full shrink-0 ${
              !effectiveSuccessful
                ? 'bg-rose-500 animate-pulse'
                : stale
                ? 'bg-amber-500 animate-pulse'
                : 'bg-emerald-500 animate-pulse'
            }`}
          />
          <div className="flex flex-wrap items-center gap-x-1.5">
            <span className="font-semibold">Last successful refresh:</span>
            <span className="font-bold underline decoration-dotted">{relativeTime}</span>
            <span className="text-[11px] opacity-80">({exactTime})</span>
            {effectiveAttempted && effectiveAttempted !== effectiveSuccessful && (
              <span className="text-[10px] opacity-75">
                • Last attempt: {formatRelativeTime(effectiveAttempted)}
              </span>
            )}
          </div>
          {!effectiveSuccessful ? (
            <span className="px-1.5 py-0.5 rounded text-[10px] font-bold uppercase bg-rose-200 dark:bg-rose-900 text-rose-900 dark:text-rose-100 shrink-0">
              No Sync
            </span>
          ) : stale ? (
            <span className="px-1.5 py-0.5 rounded text-[10px] font-bold uppercase bg-amber-200 dark:bg-amber-900 text-amber-900 dark:text-amber-100 shrink-0">
              Stale
            </span>
          ) : null}
        </div>

        {/* Right: Manual Refresh & Resume Controls */}
        <div className="flex items-center space-x-2">
          {resumeCursor !== null && !isScanning && (
            <button
              type="button"
              onClick={handleResumeScan}
              className="px-3 py-1.5 rounded-xl font-bold flex items-center space-x-1.5 transition-all text-xs cursor-pointer bg-amber-600 hover:bg-amber-500 text-white border border-amber-500 shadow-sm"
              title={`Resume incomplete scan from portal #${resumeCursor + 1}`}
            >
              <Play className="w-3.5 h-3.5" />
              <span>Resume ({resumeCursor}/{TOTAL_AUTOMATED_PORTALS})</span>
            </button>
          )}

          <button
            type="button"
            onClick={handleTriggerScan}
            disabled={isScanning || cooldownRemaining > 0}
            className={`px-3 py-1.5 rounded-xl font-bold flex items-center space-x-1.5 transition-all text-xs cursor-pointer shadow-xs ${
              isScanning
                ? 'bg-blue-600 text-white cursor-not-allowed opacity-90'
                : cooldownRemaining > 0
                ? 'bg-slate-100 dark:bg-slate-800 border border-slate-300 dark:border-slate-700 text-slate-400 dark:text-slate-500 cursor-not-allowed'
                : 'bg-emerald-700 hover:bg-emerald-600 dark:bg-emerald-600 dark:hover:bg-emerald-500 text-white border border-emerald-600 shadow-sm active:scale-95'
            }`}
            title={
              isScanning
                ? 'Batched government portal scan in progress...'
                : cooldownRemaining > 0
                ? `Portal scan cooldown active (${cooldownRemaining}s remaining)`
                : `Trigger batched scan across ${TOTAL_AUTOMATED_PORTALS} automated portals (${BATCH_SIZE} portals/batch)`
            }
          >
            <RefreshCw className={`w-3.5 h-3.5 ${isScanning ? 'animate-spin' : ''}`} />
            <span>
              {isScanning
                ? 'Scanning Batches...'
                : cooldownRemaining > 0
                ? `Cooldown (${cooldownRemaining}s)`
                : 'Refresh Data'}
            </span>
          </button>
        </div>
      </div>

      {/* Dynamic Status / Progress Banner */}
      {statusMessage && (
        <div
          className={`px-3 py-2 rounded-xl text-xs flex flex-col gap-1.5 animate-fadeIn border ${
            statusType === 'info'
              ? 'bg-blue-50 dark:bg-blue-950/60 border-blue-200 dark:border-blue-800 text-blue-900 dark:text-blue-200'
              : statusType === 'success'
              ? 'bg-emerald-50 dark:bg-emerald-950/60 border-emerald-200 dark:border-emerald-800 text-emerald-900 dark:text-emerald-200'
              : statusType === 'warning'
              ? 'bg-amber-50 dark:bg-amber-950/60 border-amber-200 dark:border-amber-800 text-amber-900 dark:text-amber-200'
              : 'bg-rose-50 dark:bg-rose-950/60 border-rose-200 dark:border-rose-800 text-rose-900 dark:text-rose-200'
          }`}
        >
          <div className="flex items-center space-x-2">
            {statusType === 'info' && <Loader2 className="w-4 h-4 animate-spin shrink-0 text-blue-600" />}
            {statusType === 'success' && <CheckCircle2 className="w-4 h-4 shrink-0 text-emerald-600" />}
            {statusType === 'warning' && <AlertTriangle className="w-4 h-4 shrink-0 text-amber-600" />}
            {statusType === 'error' && <ShieldAlert className="w-4 h-4 shrink-0 text-rose-600" />}
            <span className="font-medium leading-tight">{statusMessage}</span>
          </div>

          {telemetry && !isScanning && (
            <div className="flex flex-wrap items-center gap-x-3 gap-y-1 text-[11px] font-mono opacity-90 pl-6">
              <span>Portals: {telemetry.attemptedPortals} attempted</span>
              <span>• {telemetry.successfulPortals + telemetry.emptyPortals} OK</span>
              <span>• {telemetry.failedPortals} failed</span>
              <span>• {telemetry.blockedPortals} blocked</span>
              <span>| Tenders: {telemetry.totalMatchesFound} found</span>
              <span>• {telemetry.recordsInserted} inserted</span>
              <span>• {telemetry.recordsUpdated} updated</span>
              <span>• {telemetry.recordsSkipped} skipped</span>
            </div>
          )}
        </div>
      )}
    </div>
  );
};
