-- Rollback for 20261230_preview_bootstrap_schema.sql
-- WARNING: Execute ONLY on the isolated Preview Supabase project, NEVER on Production!
DROP TABLE IF EXISTS public.portal_scan_logs;
DROP TABLE IF EXISTS public.scraper_runs;
DROP TABLE IF EXISTS public.tenders;
DROP TABLE IF EXISTS public.users;
