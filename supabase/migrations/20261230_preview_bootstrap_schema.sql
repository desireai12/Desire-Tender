-- ============================================================================
-- DESIRE TENDER INTELLIGENCE PORTAL — ISOLATED PREVIEW SUPABASE BOOTSTRAP
-- Phase 2C: Minimum Required Schema for Isolated Free-Tier Preview Project
--
-- IMPORTANT:
-- 1. Execute ONLY on a newly created, isolated Preview Supabase project
--    (project ref MUST NOT be udwjptggvaavoemuvjbm).
-- 2. Do NOT execute against Production Supabase.
-- ============================================================================

CREATE EXTENSION IF NOT EXISTS "uuid-ossp";

-- 1. Users table (required by session auth guard in /api/v1/[...path]/route.ts)
CREATE TABLE IF NOT EXISTS public.users (
    id UUID PRIMARY KEY DEFAULT uuid_generate_v4(),
    employee_id VARCHAR(50) UNIQUE NOT NULL,
    full_name VARCHAR(255) NOT NULL,
    email VARCHAR(255) UNIQUE NOT NULL,
    phone VARCHAR(20) NOT NULL,
    password_hash VARCHAR(255) NOT NULL,
    role VARCHAR(100) DEFAULT 'User',
    department VARCHAR(100) DEFAULT 'Tender Team',
    status VARCHAR(50) DEFAULT 'Pending',
    permissions JSONB DEFAULT '["eligibility"]'::jsonb,
    assigned_projects JSONB DEFAULT '["SOLAR", "RHDS", "KUSUM", "EPC", "ESCO", "STP"]'::jsonb,
    created_at TIMESTAMP WITH TIME ZONE DEFAULT NOW(),
    updated_at TIMESTAMP WITH TIME ZONE DEFAULT NOW()
);

-- 2. Tenders table (exact schema compatibility with Production public.tenders)
CREATE TABLE IF NOT EXISTS public.tenders (
    id VARCHAR(100) PRIMARY KEY,
    tender_name TEXT NOT NULL,
    project_category VARCHAR(50) NOT NULL,
    project_locked BOOLEAN DEFAULT FALSE,
    department_assigned VARCHAR(100) NOT NULL,
    current_stage VARCHAR(50) NOT NULL DEFAULT '1_ELIGIBILITY',
    stage_status VARCHAR(50) NOT NULL DEFAULT 'In Progress',
    eligibility_result JSONB,
    ai_report JSONB,
    bid_decision JSONB,
    bid_submission JSONB,
    tender_result JSONB,
    audit_trail JSONB DEFAULT '[]'::jsonb,
    created_at TIMESTAMP WITH TIME ZONE DEFAULT NOW(),
    updated_at TIMESTAMP WITH TIME ZONE DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_tenders_stage_updated
    ON public.tenders (current_stage, updated_at DESC);

-- 3. Scraper run history (manual & scheduled)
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

CREATE INDEX IF NOT EXISTS idx_scraper_runs_started_at
    ON public.scraper_runs (started_at DESC);

CREATE INDEX IF NOT EXISTS idx_scraper_runs_status_started
    ON public.scraper_runs (status, started_at DESC);

CREATE UNIQUE INDEX IF NOT EXISTS idx_scraper_runs_single_active
    ON public.scraper_runs ((1))
    WHERE status = 'running';

-- 4. Per-portal execution and health logs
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

CREATE INDEX IF NOT EXISTS idx_portal_scan_logs_run_id
    ON public.portal_scan_logs (scraper_run_id);

CREATE INDEX IF NOT EXISTS idx_portal_scan_logs_portal_started
    ON public.portal_scan_logs (portal_id, started_at DESC);

-- 5. Row Level Security (service_role_all_access, matching Production)
ALTER TABLE public.users ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.tenders ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.scraper_runs ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.portal_scan_logs ENABLE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS "service_role_all_access" ON public.users;
CREATE POLICY "service_role_all_access" ON public.users
    FOR ALL TO service_role USING (true) WITH CHECK (true);

DROP POLICY IF EXISTS "service_role_all_access" ON public.tenders;
CREATE POLICY "service_role_all_access" ON public.tenders
    FOR ALL TO service_role USING (true) WITH CHECK (true);

DROP POLICY IF EXISTS "service_role_all_access" ON public.scraper_runs;
CREATE POLICY "service_role_all_access" ON public.scraper_runs
    FOR ALL TO service_role USING (true) WITH CHECK (true);

DROP POLICY IF EXISTS "service_role_all_access" ON public.portal_scan_logs;
CREATE POLICY "service_role_all_access" ON public.portal_scan_logs
    FOR ALL TO service_role USING (true) WITH CHECK (true);
