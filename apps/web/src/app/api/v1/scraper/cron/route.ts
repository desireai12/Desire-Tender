import { NextRequest, NextResponse } from 'next/server';
import crypto from 'crypto';
import { supabase } from '@/lib/supabase';
import {
  DEFAULT_AUTOMATED_PORTALS,
  DEFAULT_SCAN_KEYWORDS,
  GLOBAL_SCRAPER_LOCK_KEY,
  acquireRunLock,
  createSupabaseScraperAdapter,
  evaluateScraperWriteGuard,
  releaseRunLock,
  runScraperBatch,
} from '@/lib/scraper/orchestrator';

export const maxDuration = 300;
export const dynamic = 'force-dynamic';
export const runtime = 'nodejs';

/**
 * Scheduled Live Tender Refresh Endpoint (Vercel Cron compatible — Hobby plan: 1x/day).
 *
 * Security & Safety Gates:
 * 1. Requires valid CRON_SECRET Bearer token (or x-vercel-cron header when CRON_SECRET is unset in dev).
 * 2. Fails closed via evaluateScraperWriteGuard() so Preview NEVER writes to shared Production Supabase.
 * 3. Prevents overlapping runs via in-memory lock + DB running-run check.
 * 4. Processes portals in resumable batches of 5 inside a 240s wall-clock budget.
 */
export async function GET(req: NextRequest) {
  const cronSecret = (process.env.CRON_SECRET || '').trim();
  const authHeader = (req.headers.get('authorization') || '').trim();
  const vercelCronHeader = req.headers.get('x-vercel-cron');

  if (cronSecret) {
    if (authHeader !== `Bearer ${cronSecret}`) {
      return NextResponse.json(
        { status: 'error', error_code: 'UNAUTHORIZED', message: 'Invalid or missing CRON_SECRET bearer token.' },
        { status: 401 }
      );
    }
  } else if (process.env.VERCEL_ENV === 'production' && !vercelCronHeader) {
    return NextResponse.json(
      { status: 'error', error_code: 'CRON_SECRET_NOT_CONFIGURED', message: 'CRON_SECRET must be set in Production.' },
      { status: 401 }
    );
  }

  // Strict Preview-to-Production DB isolation guard
  const writeGuard = evaluateScraperWriteGuard();
  if (!writeGuard.writeAllowed) {
    return NextResponse.json(
      {
        status: 'blocked_preview_guard',
        message: 'Scheduled scraper write disabled by Preview/Production database isolation guard.',
        write_guard: writeGuard,
      },
      { status: 200 }
    );
  }

  const runIdParam = req.nextUrl.searchParams.get('run_id');
  const cursorParam = req.nextUrl.searchParams.get('cursor');
  const runId = runIdParam && runIdParam.trim() ? runIdParam.trim() : crypto.randomUUID();
  const initialCursor = cursorParam ? Math.max(0, parseInt(cursorParam, 10) || 0) : 0;

  const lockKey = GLOBAL_SCRAPER_LOCK_KEY;
  if (!acquireRunLock(lockKey, runId)) {
    return NextResponse.json(
      { status: 'skipped', reason: 'DUPLICATE_SCHEDULED_RUN_IN_PROGRESS' },
      { status: 409 }
    );
  }

  const adapter = supabase ? createSupabaseScraperAdapter(supabase) : null;
  if (adapter?.hasActiveRun) {
    const alreadyRunning = await adapter.hasActiveRun(runId);
    if (alreadyRunning) {
      releaseRunLock(lockKey);
      return NextResponse.json(
        { status: 'skipped', reason: 'ACTIVE_RUN_FOUND_IN_DB' },
        { status: 409 }
      );
    }
  }

  const startTime = Date.now();
  const WALL_CLOCK_BUDGET_MS = 240000; // 240s safe ceiling inside 300s Fluid Compute timeout
  const batchSize = 5;

  let cursor: number | null = initialCursor;
  let batchesCompleted = 0;
  let totalAttempted = 0;
  let totalSucceeded = 0;
  let totalEmpty = 0;
  let totalFailed = 0;
  let totalBlocked = 0;
  let totalMatches = 0;
  let totalInserted = 0;
  let totalUpdated = 0;
  let totalSkipped = 0;
  let lastDbError: string | null = null;

  try {
    while (cursor !== null && Date.now() - startTime < WALL_CLOCK_BUDGET_MS) {
      const batchSummary = await runScraperBatch({
        states: DEFAULT_AUTOMATED_PORTALS,
        keywords: DEFAULT_SCAN_KEYWORDS,
        minValueCr: 1.0,
        maxPerKw: 3,
        batchSize,
        cursor,
        concurrency: 5, // Run all 5 portals per batch in 1 wave: 8 batches * 16s max = 128s <= 240s budget
        portalTimeoutMs: 16000,
        maxRetries: 1,
        runId,
        triggerType: 'scheduled',
        triggeredBy: 'vercel-cron',
        skipLock: true,
        writeGuard,
        adapter,
      });

      batchesCompleted++;
      totalAttempted += batchSummary.attemptedPortals;
      totalSucceeded += batchSummary.successfulPortals;
      totalEmpty += batchSummary.emptyPortals;
      totalFailed += batchSummary.failedPortals;
      totalBlocked += batchSummary.blockedPortals;
      totalMatches += batchSummary.totalMatchesFound;
      totalInserted += batchSummary.recordsInserted;
      totalUpdated += batchSummary.recordsUpdated;
      totalSkipped += batchSummary.recordsSkipped;
      if (batchSummary.dbSyncError) lastDbError = batchSummary.dbSyncError;

      cursor = batchSummary.nextCursor;
    }

    return NextResponse.json({
      status: cursor === null ? 'completed' : 'partial',
      run_id: runId,
      batches_completed: batchesCompleted,
      next_cursor: cursor,
      attempted_portals: totalAttempted,
      successful_portals: totalSucceeded,
      empty_portals: totalEmpty,
      failed_portals: totalFailed,
      blocked_portals: totalBlocked,
      total_matches_found: totalMatches,
      records_inserted: totalInserted,
      records_updated: totalUpdated,
      records_skipped: totalSkipped,
      db_sync_error: lastDbError,
      duration_sec: Math.round((Date.now() - startTime) / 1000),
    });
  } finally {
    releaseRunLock(lockKey);
  }
}
