-- ============================================================================
-- SCRIPT: migration_phase4_3_9_39_comparison_isolation.sql
-- PURPOSE: Phase 4.3.9.39.2 — Hardened Fresh Comparison Isolation Migration
-- SAFETY: Fully transactional (BEGIN...COMMIT), zero data deletion, zero
--         CONCURRENTLY, NOT NULL enforcement, composite FKs on (comparison_id, *),
--         ON DELETE RESTRICT historical protection, strict pre/post validation.
-- NOTE: DO NOT EXECUTE AUTOMATICALLY. WAIT FOR EXPLICIT MIGRATION AUTHORIZATION.
-- ============================================================================

BEGIN;

-- ----------------------------------------------------------------------------
-- STEP 1: PRE-MIGRATION INTEGRITY, INDEX & REFERENTIAL SNAPSHOT
-- ----------------------------------------------------------------------------
CREATE TEMP TABLE pg_temp.pre_migration_counts (
  tbl text PRIMARY KEY,
  row_count bigint NOT NULL
) ON COMMIT DROP;

DO $$
DECLARE
  v_missing text := '';
  v_idx_def text;
  v_orphan_members bigint := 0;
  v_test_file_members bigint := 0;
BEGIN
  IF NOT EXISTS (SELECT 1 FROM information_schema.tables WHERE table_schema = 'public' AND table_name = 'sor_files') THEN
    v_missing := v_missing || ' sor_files';
  END IF;
  IF NOT EXISTS (SELECT 1 FROM information_schema.tables WHERE table_schema = 'public' AND table_name = 'sor_items') THEN
    v_missing := v_missing || ' sor_items';
  END IF;
  IF NOT EXISTS (SELECT 1 FROM information_schema.tables WHERE table_schema = 'public' AND table_name = 'sor_item_groups') THEN
    v_missing := v_missing || ' sor_item_groups';
  END IF;
  IF NOT EXISTS (SELECT 1 FROM information_schema.tables WHERE table_schema = 'public' AND table_name = 'sor_item_group_members') THEN
    v_missing := v_missing || ' sor_item_group_members';
  END IF;
  IF NOT EXISTS (SELECT 1 FROM information_schema.tables WHERE table_schema = 'public' AND table_name = 'sor_match_audit') THEN
    v_missing := v_missing || ' sor_match_audit';
  END IF;

  IF v_missing <> '' THEN
    RAISE EXCEPTION 'PRE-MIGRATION ASSERTION FAILED: Missing required tables:%', v_missing;
  END IF;

  -- Verify exact pre-migration index definitions before replacement (or allow already-migrated state)
  SELECT pg_get_indexdef(c.oid) INTO v_idx_def
  FROM pg_class c
  JOIN pg_namespace n ON n.oid = c.relnamespace
  WHERE n.nspname = 'public' AND c.relname = 'sor_item_groups_group_key_idx';

  IF v_idx_def IS NOT NULL THEN
    IF v_idx_def <> 'CREATE UNIQUE INDEX sor_item_groups_group_key_idx ON public.sor_item_groups USING btree (group_key)' THEN
      RAISE EXCEPTION 'PRE-MIGRATION ASSERTION FAILED: Unexpected definition for sor_item_groups_group_key_idx: %', v_idx_def;
    END IF;
  ELSIF NOT EXISTS (
    SELECT 1 FROM pg_indexes WHERE schemaname = 'public' AND indexname = 'uq_sor_item_groups_comp_key'
  ) THEN
    RAISE EXCEPTION 'PRE-MIGRATION ASSERTION FAILED: Neither sor_item_groups_group_key_idx nor uq_sor_item_groups_comp_key exists.';
  END IF;

  SELECT pg_get_indexdef(c.oid) INTO v_idx_def
  FROM pg_class c
  JOIN pg_namespace n ON n.oid = c.relnamespace
  WHERE n.nspname = 'public' AND c.relname = 'idx_sor_item_group_members_unique_item';

  IF v_idx_def IS NOT NULL THEN
    IF v_idx_def <> 'CREATE UNIQUE INDEX idx_sor_item_group_members_unique_item ON public.sor_item_group_members USING btree (item_id)' THEN
      RAISE EXCEPTION 'PRE-MIGRATION ASSERTION FAILED: Unexpected definition for idx_sor_item_group_members_unique_item: %', v_idx_def;
    END IF;
  ELSIF NOT EXISTS (
    SELECT 1 FROM pg_indexes WHERE schemaname = 'public' AND indexname = 'uq_sor_group_members_comp_item'
  ) THEN
    RAISE EXCEPTION 'PRE-MIGRATION ASSERTION FAILED: Neither idx_sor_item_group_members_unique_item nor uq_sor_group_members_comp_item exists.';
  END IF;

  -- Verify existing members cleanly map to non-test sor_files and sor_item_groups
  SELECT count(*) INTO v_orphan_members
  FROM public.sor_item_group_members m
  LEFT JOIN public.sor_item_groups g ON g.id = m.group_id
  LEFT JOIN public.sor_files f ON f.id = m.file_id
  WHERE g.id IS NULL OR f.id IS NULL;

  IF v_orphan_members > 0 THEN
    RAISE EXCEPTION 'PRE-MIGRATION ASSERTION FAILED: % orphan sor_item_group_members rows exist.', v_orphan_members;
  END IF;

  SELECT count(*) INTO v_test_file_members
  FROM public.sor_item_group_members m
  JOIN public.sor_files f ON f.id = m.file_id
  WHERE f.is_test = true;

  IF v_test_file_members > 0 THEN
    RAISE EXCEPTION 'PRE-MIGRATION ASSERTION FAILED: % group member rows reference test files excluded from legacy backfill.', v_test_file_members;
  END IF;
END $$;

INSERT INTO pg_temp.pre_migration_counts (tbl, row_count)
SELECT 'sor_files', count(*)::bigint FROM public.sor_files
UNION ALL
SELECT 'sor_items', count(*)::bigint FROM public.sor_items
UNION ALL
SELECT 'sor_item_groups', count(*)::bigint FROM public.sor_item_groups
UNION ALL
SELECT 'sor_item_group_members', count(*)::bigint FROM public.sor_item_group_members
UNION ALL
SELECT 'sor_match_audit', count(*)::bigint FROM public.sor_match_audit;

-- ----------------------------------------------------------------------------
-- STEP 2: CREATE COMPARISON WORKSPACE & ASSOCIATION TABLES
-- ----------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS public.sor_comparisons (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  name text NOT NULL,
  reference_code text,
  status text NOT NULL DEFAULT 'draft'
    CHECK (status IN ('draft', 'active', 'completed', 'archived', 'historical')),
  is_legacy_baseline boolean NOT NULL DEFAULT false,
  is_test boolean NOT NULL DEFAULT false,
  created_by text NOT NULL,
  created_by_employee_id text,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  completed_at timestamptz,
  archived_at timestamptz
);

CREATE INDEX IF NOT EXISTS idx_sor_comparisons_status_created
  ON public.sor_comparisons (status, created_at DESC)
  WHERE is_test = false;

CREATE UNIQUE INDEX IF NOT EXISTS uq_sor_comparisons_legacy_baseline
  ON public.sor_comparisons (is_legacy_baseline)
  WHERE is_legacy_baseline = true AND is_test = false;

CREATE TABLE IF NOT EXISTS public.sor_comparison_files (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  comparison_id uuid NOT NULL REFERENCES public.sor_comparisons(id) ON DELETE RESTRICT,
  file_id uuid NOT NULL REFERENCES public.sor_files(id) ON DELETE RESTRICT,
  association_type text NOT NULL DEFAULT 'uploaded'
    CHECK (association_type IN ('uploaded', 'reused_historical', 'legacy_backfill')),
  source_comparison_id uuid REFERENCES public.sor_comparisons(id) ON DELETE RESTRICT,
  is_active boolean NOT NULL DEFAULT true,
  added_by text NOT NULL,
  added_by_employee_id text,
  added_at timestamptz NOT NULL DEFAULT now(),
  removed_at timestamptz,
  removed_by text,
  CONSTRAINT uq_sor_comparison_files_comp_file UNIQUE (comparison_id, file_id),
  CONSTRAINT chk_sor_comp_files_source_diff CHECK (source_comparison_id IS NULL OR source_comparison_id <> comparison_id),
  CONSTRAINT chk_sor_comp_files_legacy_no_src CHECK (association_type <> 'legacy_backfill' OR source_comparison_id IS NULL)
);

CREATE INDEX IF NOT EXISTS idx_sor_comparison_files_comp_active
  ON public.sor_comparison_files (comparison_id, is_active, added_at DESC);

CREATE INDEX IF NOT EXISTS idx_sor_comparison_files_file
  ON public.sor_comparison_files (file_id);

-- ----------------------------------------------------------------------------
-- STEP 3: SEED DETERMINISTIC LEGACY HISTORICAL BASELINE & BACKFILL FILES
-- ----------------------------------------------------------------------------
INSERT INTO public.sor_comparisons (
  id,
  name,
  reference_code,
  status,
  is_legacy_baseline,
  is_test,
  created_by,
  created_by_employee_id,
  created_at,
  updated_at
)
VALUES (
  '00000000-0000-4000-8000-000000000001'::uuid,
  'Legacy Historical Baseline (Pre-Isolation)',
  'LEGACY-BASELINE',
  'historical',
  true,
  false,
  'system_migration',
  'SYSTEM',
  now(),
  now()
)
ON CONFLICT (id) DO NOTHING;

INSERT INTO public.sor_comparison_files (
  comparison_id,
  file_id,
  association_type,
  source_comparison_id,
  is_active,
  added_by,
  added_by_employee_id,
  added_at
)
SELECT
  '00000000-0000-4000-8000-000000000001'::uuid,
  f.id,
  'legacy_backfill',
  NULL,
  COALESCE(f.is_active, true),
  'system_migration',
  'SYSTEM',
  COALESCE(f.created_at, now())
FROM public.sor_files f
WHERE f.is_test = false
ON CONFLICT (comparison_id, file_id) DO NOTHING;

-- ----------------------------------------------------------------------------
-- STEP 4: ADD comparison_id COLUMNS, BACKFILL & ENFORCE NOT NULL
-- ----------------------------------------------------------------------------
ALTER TABLE public.sor_item_groups
  ADD COLUMN IF NOT EXISTS comparison_id uuid REFERENCES public.sor_comparisons(id) ON DELETE RESTRICT;

UPDATE public.sor_item_groups
SET comparison_id = '00000000-0000-4000-8000-000000000001'::uuid
WHERE comparison_id IS NULL;

ALTER TABLE public.sor_item_groups
  ALTER COLUMN comparison_id SET NOT NULL;

DROP INDEX IF EXISTS public.sor_item_groups_group_key_idx;

CREATE UNIQUE INDEX IF NOT EXISTS uq_sor_item_groups_comp_key
  ON public.sor_item_groups (comparison_id, group_key)
  WHERE group_key IS NOT NULL;

CREATE INDEX IF NOT EXISTS idx_sor_item_groups_comp_status
  ON public.sor_item_groups (comparison_id, status)
  WHERE is_test = false;

ALTER TABLE public.sor_item_group_members
  ADD COLUMN IF NOT EXISTS comparison_id uuid REFERENCES public.sor_comparisons(id) ON DELETE RESTRICT,
  ADD COLUMN IF NOT EXISTS selected_rate_ex_gst double precision,
  ADD COLUMN IF NOT EXISTS state_rate_status text;

DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint WHERE conname = 'chk_sor_members_state_rate_status'
  ) THEN
    ALTER TABLE public.sor_item_group_members
      ADD CONSTRAINT chk_sor_members_state_rate_status
      CHECK (state_rate_status IS NULL OR state_rate_status IN ('consolidated', 'state_rate_conflict'));
  END IF;
END $$;

UPDATE public.sor_item_group_members m
SET comparison_id = g.comparison_id
FROM public.sor_item_groups g
WHERE m.group_id = g.id
  AND m.comparison_id IS NULL;

UPDATE public.sor_item_group_members
SET comparison_id = '00000000-0000-4000-8000-000000000001'::uuid
WHERE comparison_id IS NULL;

ALTER TABLE public.sor_item_group_members
  ALTER COLUMN comparison_id SET NOT NULL;

DROP INDEX IF EXISTS public.idx_sor_item_group_members_unique_item;

CREATE UNIQUE INDEX IF NOT EXISTS uq_sor_group_members_comp_item
  ON public.sor_item_group_members (comparison_id, item_id);

CREATE INDEX IF NOT EXISTS idx_sor_members_comp_group
  ON public.sor_item_group_members (comparison_id, group_id);

ALTER TABLE public.sor_match_audit
  ADD COLUMN IF NOT EXISTS comparison_id uuid REFERENCES public.sor_comparisons(id) ON DELETE RESTRICT;

UPDATE public.sor_match_audit a
SET comparison_id = g.comparison_id
FROM public.sor_item_groups g
WHERE a.group_id = g.id
  AND a.comparison_id IS NULL;

UPDATE public.sor_match_audit
SET comparison_id = '00000000-0000-4000-8000-000000000001'::uuid
WHERE comparison_id IS NULL;

ALTER TABLE public.sor_match_audit
  ALTER COLUMN comparison_id SET NOT NULL;

CREATE INDEX IF NOT EXISTS idx_sor_match_audit_comp_created
  ON public.sor_match_audit (comparison_id, created_at DESC);

-- ----------------------------------------------------------------------------
-- STEP 5: COMPOSITE UNIQUE & COMPOSITE FOREIGN-KEY BOUNDARIES (CROSS-COMPARISON LOCKDOWN)
-- ----------------------------------------------------------------------------
DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint WHERE conname = 'uq_sor_item_groups_comp_id'
  ) THEN
    ALTER TABLE public.sor_item_groups
      ADD CONSTRAINT uq_sor_item_groups_comp_id UNIQUE (comparison_id, id);
  END IF;

  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint WHERE conname = 'uq_sor_members_comp_id'
  ) THEN
    ALTER TABLE public.sor_item_group_members
      ADD CONSTRAINT uq_sor_members_comp_id UNIQUE (comparison_id, id);
  END IF;

  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint WHERE conname = 'fk_sor_members_comp_group'
  ) THEN
    ALTER TABLE public.sor_item_group_members
      ADD CONSTRAINT fk_sor_members_comp_group
      FOREIGN KEY (comparison_id, group_id)
      REFERENCES public.sor_item_groups (comparison_id, id)
      ON DELETE RESTRICT;
  END IF;

  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint WHERE conname = 'fk_sor_members_comp_file'
  ) THEN
    ALTER TABLE public.sor_item_group_members
      ADD CONSTRAINT fk_sor_members_comp_file
      FOREIGN KEY (comparison_id, file_id)
      REFERENCES public.sor_comparison_files (comparison_id, file_id)
      ON DELETE RESTRICT;
  END IF;

  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint WHERE conname = 'fk_sor_audit_comp_group'
  ) THEN
    ALTER TABLE public.sor_match_audit
      ADD CONSTRAINT fk_sor_audit_comp_group
      FOREIGN KEY (comparison_id, group_id)
      REFERENCES public.sor_item_groups (comparison_id, id)
      ON DELETE RESTRICT;
  END IF;

  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint WHERE conname = 'fk_sor_audit_comp_member'
  ) THEN
    ALTER TABLE public.sor_match_audit
      ADD CONSTRAINT fk_sor_audit_comp_member
      FOREIGN KEY (comparison_id, member_id)
      REFERENCES public.sor_item_group_members (comparison_id, id)
      ON DELETE RESTRICT;
  END IF;
END $$;

-- ----------------------------------------------------------------------------
-- STEP 6: POST-MIGRATION VALIDATION ASSERTIONS
-- ----------------------------------------------------------------------------
DO $$
DECLARE
  v_post bigint;
  v_rec record;
  v_nullable text;
  v_con_count integer;
BEGIN
  FOR v_rec IN SELECT tbl, row_count FROM pg_temp.pre_migration_counts LOOP
    EXECUTE format('SELECT count(*)::bigint FROM public.%I', v_rec.tbl) INTO v_post;
    IF v_post <> v_rec.row_count THEN
      RAISE EXCEPTION 'POST-MIGRATION COUNT MISMATCH on %: expected %, got %', v_rec.tbl, v_rec.row_count, v_post;
    END IF;
  END LOOP;

  FOR v_rec IN
    SELECT table_name
    FROM information_schema.columns
    WHERE table_schema = 'public'
      AND table_name IN ('sor_item_groups', 'sor_item_group_members', 'sor_match_audit')
      AND column_name = 'comparison_id'
  LOOP
    SELECT is_nullable INTO v_nullable
    FROM information_schema.columns
    WHERE table_schema = 'public' AND table_name = v_rec.table_name AND column_name = 'comparison_id';
    IF v_nullable <> 'NO' THEN
      RAISE EXCEPTION 'POST-MIGRATION ASSERTION FAILED: %.comparison_id is still nullable.', v_rec.table_name;
    END IF;
  END LOOP;

  SELECT count(*) INTO v_con_count
  FROM pg_constraint
  WHERE connamespace = 'public'::regnamespace
    AND conname IN (
      'uq_sor_comparison_files_comp_file',
      'chk_sor_comp_files_source_diff',
      'chk_sor_comp_files_legacy_no_src',
      'uq_sor_item_groups_comp_id',
      'uq_sor_members_comp_id',
      'fk_sor_members_comp_group',
      'fk_sor_members_comp_file',
      'fk_sor_audit_comp_group',
      'fk_sor_audit_comp_member',
      'chk_sor_members_state_rate_status'
    );

  IF v_con_count <> 10 THEN
    RAISE EXCEPTION 'POST-MIGRATION ASSERTION FAILED: Expected 10 hardening constraints, found %.', v_con_count;
  END IF;

  IF EXISTS (SELECT 1 FROM pg_indexes WHERE schemaname = 'public' AND indexname IN ('sor_item_groups_group_key_idx', 'idx_sor_item_group_members_unique_item')) THEN
    RAISE EXCEPTION 'POST-MIGRATION ASSERTION FAILED: Legacy global unique indexes still present.';
  END IF;

  IF NOT EXISTS (SELECT 1 FROM pg_indexes WHERE schemaname = 'public' AND indexname = 'uq_sor_item_groups_comp_key')
     OR NOT EXISTS (SELECT 1 FROM pg_indexes WHERE schemaname = 'public' AND indexname = 'uq_sor_group_members_comp_item') THEN
    RAISE EXCEPTION 'POST-MIGRATION ASSERTION FAILED: Comparison-scoped unique indexes missing.';
  END IF;

  RAISE NOTICE 'POST-MIGRATION VALIDATION SUCCEEDED: Comparison isolation schema and composite referential integrity verified with zero row loss.';
END $$;

COMMIT;
