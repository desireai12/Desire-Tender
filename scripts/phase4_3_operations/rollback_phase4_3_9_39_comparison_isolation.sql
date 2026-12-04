-- ============================================================================
-- SCRIPT: rollback_phase4_3_9_39_comparison_isolation.sql
-- PURPOSE: Phase 4.3.9.39.2 — Hardened Safe Atomic Rollback for Comparison Isolation
-- SAFETY: Aborts immediately if non-legacy comparisons, non-legacy file links,
--         or multi-comparison groups/members/audits exist. Restores exact
--         pre-isolation indexes and asserts zero row loss.
-- NOTE: DO NOT EXECUTE AUTOMATICALLY.
-- ============================================================================

BEGIN;

CREATE TEMP TABLE pg_temp.pre_rollback_counts (
  tbl text PRIMARY KEY,
  row_count bigint NOT NULL
) ON COMMIT DROP;

INSERT INTO pg_temp.pre_rollback_counts (tbl, row_count)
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
-- STEP 1: SAFETY GATE — BLOCK ROLLBACK IF NEW COMPARISONS CONTAIN DATA
-- ----------------------------------------------------------------------------
DO $$
DECLARE
  v_non_legacy_comps bigint := 0;
  v_non_legacy_links bigint := 0;
  v_non_legacy_groups bigint := 0;
  v_non_legacy_members bigint := 0;
  v_non_legacy_audit bigint := 0;
  v_dup_group_keys bigint := 0;
  v_dup_item_ids bigint := 0;
BEGIN
  IF EXISTS (SELECT 1 FROM information_schema.tables WHERE table_schema = 'public' AND table_name = 'sor_comparisons') THEN
    SELECT count(*) INTO v_non_legacy_comps
    FROM public.sor_comparisons
    WHERE id <> '00000000-0000-4000-8000-000000000001'::uuid;

    IF v_non_legacy_comps > 0 THEN
      RAISE EXCEPTION 'UNSAFE ROLLBACK BLOCKED: % non-legacy comparison workspace(s) exist in public.sor_comparisons. Rollback refuses to delete or corrupt new comparison data.', v_non_legacy_comps;
    END IF;
  END IF;

  IF EXISTS (SELECT 1 FROM information_schema.tables WHERE table_schema = 'public' AND table_name = 'sor_comparison_files') THEN
    SELECT count(*) INTO v_non_legacy_links
    FROM public.sor_comparison_files
    WHERE comparison_id <> '00000000-0000-4000-8000-000000000001'::uuid
       OR association_type <> 'legacy_backfill';

    IF v_non_legacy_links > 0 THEN
      RAISE EXCEPTION 'UNSAFE ROLLBACK BLOCKED: % non-legacy sor_comparison_files association(s) exist.', v_non_legacy_links;
    END IF;
  END IF;

  IF EXISTS (
    SELECT 1 FROM information_schema.columns
    WHERE table_schema = 'public' AND table_name = 'sor_item_groups' AND column_name = 'comparison_id'
  ) THEN
    SELECT count(*) INTO v_non_legacy_groups
    FROM public.sor_item_groups
    WHERE comparison_id IS DISTINCT FROM '00000000-0000-4000-8000-000000000001'::uuid;

    IF v_non_legacy_groups > 0 THEN
      RAISE EXCEPTION 'UNSAFE ROLLBACK BLOCKED: % sor_item_groups rows belong to non-legacy comparisons.', v_non_legacy_groups;
    END IF;

    SELECT count(*) INTO v_dup_group_keys
    FROM (
      SELECT group_key
      FROM public.sor_item_groups
      WHERE group_key IS NOT NULL
      GROUP BY group_key
      HAVING count(*) > 1
    ) d;

    IF v_dup_group_keys > 0 THEN
      RAISE EXCEPTION 'UNSAFE ROLLBACK BLOCKED: % duplicate group_key values exist; restoring global UNIQUE (group_key) would fail.', v_dup_group_keys;
    END IF;
  END IF;

  IF EXISTS (
    SELECT 1 FROM information_schema.columns
    WHERE table_schema = 'public' AND table_name = 'sor_item_group_members' AND column_name = 'comparison_id'
  ) THEN
    SELECT count(*) INTO v_non_legacy_members
    FROM public.sor_item_group_members
    WHERE comparison_id IS DISTINCT FROM '00000000-0000-4000-8000-000000000001'::uuid;

    IF v_non_legacy_members > 0 THEN
      RAISE EXCEPTION 'UNSAFE ROLLBACK BLOCKED: % sor_item_group_members rows belong to non-legacy comparisons.', v_non_legacy_members;
    END IF;

    SELECT count(*) INTO v_dup_item_ids
    FROM (
      SELECT item_id
      FROM public.sor_item_group_members
      GROUP BY item_id
      HAVING count(*) > 1
    ) d;

    IF v_dup_item_ids > 0 THEN
      RAISE EXCEPTION 'UNSAFE ROLLBACK BLOCKED: % items belong to multiple comparison groups; restoring global UNIQUE (item_id) would fail.', v_dup_item_ids;
    END IF;
  END IF;

  IF EXISTS (
    SELECT 1 FROM information_schema.columns
    WHERE table_schema = 'public' AND table_name = 'sor_match_audit' AND column_name = 'comparison_id'
  ) THEN
    SELECT count(*) INTO v_non_legacy_audit
    FROM public.sor_match_audit
    WHERE comparison_id IS DISTINCT FROM '00000000-0000-4000-8000-000000000001'::uuid;

    IF v_non_legacy_audit > 0 THEN
      RAISE EXCEPTION 'UNSAFE ROLLBACK BLOCKED: % sor_match_audit rows belong to non-legacy comparisons.', v_non_legacy_audit;
    END IF;
  END IF;
END $$;

-- ----------------------------------------------------------------------------
-- STEP 2: DROP COMPOSITE FKs, SCOPED INDEXES & RESTORE ORIGINAL SCHEMA
-- ----------------------------------------------------------------------------
ALTER TABLE public.sor_match_audit
  DROP CONSTRAINT IF EXISTS fk_sor_audit_comp_member,
  DROP CONSTRAINT IF EXISTS fk_sor_audit_comp_group;

ALTER TABLE public.sor_item_group_members
  DROP CONSTRAINT IF EXISTS fk_sor_members_comp_file,
  DROP CONSTRAINT IF EXISTS fk_sor_members_comp_group,
  DROP CONSTRAINT IF EXISTS uq_sor_members_comp_id,
  DROP CONSTRAINT IF EXISTS chk_sor_members_state_rate_status;

ALTER TABLE public.sor_item_groups
  DROP CONSTRAINT IF EXISTS uq_sor_item_groups_comp_id;

DROP INDEX IF EXISTS public.uq_sor_item_groups_comp_key;
DROP INDEX IF EXISTS public.idx_sor_item_groups_comp_status;
DROP INDEX IF EXISTS public.uq_sor_group_members_comp_item;
DROP INDEX IF EXISTS public.idx_sor_members_comp_group;
DROP INDEX IF EXISTS public.idx_sor_match_audit_comp_created;

ALTER TABLE public.sor_match_audit
  DROP COLUMN IF EXISTS comparison_id;

ALTER TABLE public.sor_item_group_members
  DROP COLUMN IF EXISTS state_rate_status,
  DROP COLUMN IF EXISTS selected_rate_ex_gst,
  DROP COLUMN IF EXISTS comparison_id;

ALTER TABLE public.sor_item_groups
  DROP COLUMN IF EXISTS comparison_id;

CREATE UNIQUE INDEX IF NOT EXISTS sor_item_groups_group_key_idx
  ON public.sor_item_groups (group_key);

CREATE UNIQUE INDEX IF NOT EXISTS idx_sor_item_group_members_unique_item
  ON public.sor_item_group_members (item_id);

DROP TABLE IF EXISTS public.sor_comparison_files;
DROP TABLE IF EXISTS public.sor_comparisons;

-- ----------------------------------------------------------------------------
-- STEP 3: POST-ROLLBACK ASSERTIONS
-- ----------------------------------------------------------------------------
DO $$
DECLARE
  v_post bigint;
  v_rec record;
BEGIN
  FOR v_rec IN SELECT tbl, row_count FROM pg_temp.pre_rollback_counts LOOP
    EXECUTE format('SELECT count(*)::bigint FROM public.%I', v_rec.tbl) INTO v_post;
    IF v_post <> v_rec.row_count THEN
      RAISE EXCEPTION 'POST-ROLLBACK COUNT MISMATCH on %: expected %, got %', v_rec.tbl, v_rec.row_count, v_post;
    END IF;
  END LOOP;

  IF NOT EXISTS (SELECT 1 FROM pg_indexes WHERE schemaname = 'public' AND indexname = 'sor_item_groups_group_key_idx')
     OR NOT EXISTS (SELECT 1 FROM pg_indexes WHERE schemaname = 'public' AND indexname = 'idx_sor_item_group_members_unique_item') THEN
    RAISE EXCEPTION 'ROLLBACK VALIDATION FAILED: Original unique indexes were not restored.';
  END IF;

  RAISE NOTICE 'ROLLBACK VALIDATION SUCCEEDED: Original pre-isolation schema and constraints restored with zero row loss.';
END $$;

COMMIT;
