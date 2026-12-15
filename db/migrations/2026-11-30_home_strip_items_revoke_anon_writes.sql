-- ============================================================================
-- 2026-11-30 HOME 2: home_strip_items is read-only for the public roles.
-- APPLIED in the Manager write window 2026-11-30 17:25–17:43 (Supabase migration
-- home_strip_items_revoke_anon_writes_2026_11_30). This file keeps the repo in sync.
-- Why: RLS already blocked INSERT/UPDATE/DELETE for anon/authenticated (only a SELECT
-- policy exists), but TRUNCATE is not covered by RLS, so the table-level write grants go.
-- The site only reads this table (lib/home-strip.ts, at ISR regen), so nothing changes for it.
-- ============================================================================
SET lock_timeout = '3s';

REVOKE INSERT, UPDATE, DELETE, TRUNCATE ON public.home_strip_items FROM anon, authenticated;

-- Check (read back 2026-11-30: both roles = REFERENCES,SELECT,TRIGGER; anon SELECT = 103 rows):
--   select grantee, string_agg(privilege_type, ',' order by privilege_type)
--     from information_schema.role_table_grants
--    where table_schema = 'public' and table_name = 'home_strip_items'
--      and grantee in ('anon', 'authenticated')
--    group by 1;
-- Rollback:
--   GRANT INSERT, UPDATE, DELETE, TRUNCATE ON public.home_strip_items TO anon, authenticated;
