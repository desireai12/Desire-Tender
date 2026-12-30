-- ============================================================================
-- DESIRE TENDER INTELLIGENCE PORTAL — SCRAPER OBSERVABILITY SCHEMA
-- Phase 2B: scraper_runs & portal_scan_logs
--
-- IMPORTANT:
-- Do NOT execute against shared Production Supabase without explicit approval.
-- Apply to an isolated Preview/Staging database first.
-- Preserves public.tenders and all existing tender / lifecycle records.
-- ============================================================================

CREATE EXTENSION IF NOT EXISTS "uuid-ossp";

-- 1. High-level scraper run history (manual & scheduled)
CREATE TABLE IF NOT EXISTS public.scraper_runs (
    id UUID PRIMARY KEY DEFAULT uuid_generate_v4(),
    trigger_type VARCHAR(30) NOT NULL CHECK (trigger_type IN ('manual', 'scheduled')),
    triggered_by VARCHAR(100) DEFAULT 'system',
    status VARCHAR(40) NOT NULL DEFAULT 'running' CHECK (
        status IN ('running', 'completed', 'completed_with_warnings', 'partial', 'failed', 'blocked_preview_guard')
    ),
    started_at TIMESTAMP WITH TIME ZONE NOT NULL DEFAULT NOW(),
    completed_at TIMESTAMP WITH TIME ZONE,
    total_portals INTEGER NOT NULL DEFAULT 0,
    attempted_portals INTEGER NOT NULL DEFAULT 0,
    successful_portals INTEGER NOT NULL DEFAULT 0,
    failed_portals INTEGER NOT NULL DEFAULT 0,
    blocked_portals INTEGER NOT NULL DEFAULT 0,
    total_matches_found INTEGER NOT NULL DEFAULT 0,
    records_inserted INTEGER NOT NULL DEFAULT 0,
    records_updated INTEGER NOT NULL DEFAULT 0,
    records_skipped INTEGER NOT NULL DEFAULT 0,
    batch_cursor INTEGER NOT NULL DEFAULT 0,
    error_summary TEXT,
    created_at TIMESTAMP WITH TIME ZONE NOT NULL DEFAULT NOW()
);

-- 2. Per-portal execution and health logs
CREATE TABLE IF NOT EXISTS public.portal_scan_logs (
    id UUID PRIMARY KEY DEFAULT uuid_generate_v4(),
    scraper_run_id UUID NOT NULL REFERENCES public.scraper_runs(id) ON DELETE CASCADE,
    portal_id VARCHAR(100) NOT NULL,
    portal_name VARCHAR(150) NOT NULL,
    portal_url TEXT,
    status VARCHAR(40) NOT NULL CHECK (
        status IN (
            'success', 'empty', 'blocked_captcha', 'blocked_geo',
            'blocked_access', 'selector_mismatch', 'http_error',
            'timeout', 'network_error', 'needs_manual_access', 'skipped'
        )
    ),
    started_at TIMESTAMP WITH TIME ZONE NOT NULL DEFAULT NOW(),
    completed_at TIMESTAMP WITH TIME ZONE NOT NULL DEFAULT NOW(),
    duration_ms INTEGER NOT NULL DEFAULT 0,
    keywords_attempted INTEGER NOT NULL DEFAULT 0,
    records_found INTEGER NOT NULL DEFAULT 0,
    records_inserted INTEGER NOT NULL DEFAULT 0,
    records_updated INTEGER NOT NULL DEFAULT 0,
    retry_count INTEGER NOT NULL DEFAULT 0,
    http_status INTEGER,
    error_code VARCHAR(80),
    error_message TEXT
);

-- 3. Indexes for fast freshness and portal health queries
CREATE INDEX IF NOT EXISTS idx_scraper_runs_started_at
    ON public.scraper_runs (started_at DESC);

CREATE INDEX IF NOT EXISTS idx_scraper_runs_status_started
    ON public.scraper_runs (status, started_at DESC);

-- Atomic cross-instance lock: PostgreSQL guarantees at most 1 running scraper job at a time
CREATE UNIQUE INDEX IF NOT EXISTS idx_scraper_runs_single_active
    ON public.scraper_runs ((1))
    WHERE status = 'running';

CREATE INDEX IF NOT EXISTS idx_portal_scan_logs_run_id
    ON public.portal_scan_logs (scraper_run_id);

CREATE INDEX IF NOT EXISTS idx_portal_scan_logs_portal_started
    ON public.portal_scan_logs (portal_id, started_at DESC);

-- 4. Row Level Security matching existing Supabase security model
ALTER TABLE public.scraper_runs ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.portal_scan_logs ENABLE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS "service_role_all_access" ON public.scraper_runs;
CREATE POLICY "service_role_all_access" ON public.scraper_runs
    FOR ALL
    TO service_role
    USING (true)
    WITH CHECK (true);

DROP POLICY IF EXISTS "service_role_all_access" ON public.portal_scan_logs;
CREATE POLICY "service_role_all_access" ON public.portal_scan_logs
    FOR ALL
    TO service_role
    USING (true)
    WITH CHECK (true);
