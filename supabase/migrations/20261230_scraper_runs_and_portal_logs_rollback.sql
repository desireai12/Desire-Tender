-- Rollback for 20261230_scraper_runs_and_portal_logs.sql
DROP TABLE IF EXISTS public.portal_scan_logs;
DROP TABLE IF EXISTS public.scraper_runs;
