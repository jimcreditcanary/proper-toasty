-- Enable row level security on the eight public tables that earlier
-- migrations created without it.
--
-- Confirmed from this repository only. The live database was not
-- inspected, so this migration is written to be re-runnable and to
-- skip any table that is not present. Do not apply it until the
-- checks at the bottom of this header have been run on that database.
--
-- Why these eight:
--   installer_meetings      homeowner name, email, phone, notes
--   installer_availability  weekly booking windows
--   epc_area_aggregates     programmatic page rollups
--   ai_visibility_checks    admin AI-search audit, includes model text
--   la_energy_stats         published DESNZ heat-pump counts
--   region_solar_stats      published DESNZ solar cost data
--   social_posts            social-agent copy (migration 082 said "No RLS")
--   blog_gen_runs           blog-generator audit log
--
-- Every read and write of these tables in this repository goes through
-- the service-role client (src/lib/supabase/admin.ts). The service role
-- has BYPASSRLS, so those server routes keep working with no policies.
-- The browser client (src/lib/supabase/client.ts) uses the anon key.
-- With RLS on and no policies, anon and authenticated are denied.
--
-- This migration does not FORCE row level security. FORCE would also
-- subject the table owner, which can lock the SQL editor out of a table
-- that has no policies. PostgREST does not connect as the owner.
--
-- Existing policies are left in place. REVOKE still removes Data API
-- access for anon and authenticated even if a policy exists, because
-- Postgres requires both a grant and a passing policy.
--
-- Run on the live database BEFORE applying this file:
--
--   select c.relname, c.relrowsecurity
--   from pg_class c
--   join pg_namespace n on n.oid = c.relnamespace
--   where n.nspname = 'public'
--     and c.relkind = 'r'
--     and c.relname in (
--       'installer_meetings', 'installer_availability',
--       'epc_area_aggregates', 'ai_visibility_checks',
--       'la_energy_stats', 'region_solar_stats',
--       'social_posts', 'blog_gen_runs'
--     )
--   order by 1;
--
--   select tablename, policyname, roles, cmd, qual
--   from pg_policies
--   where schemaname = 'public'
--     and tablename in (
--       'installer_meetings', 'installer_availability',
--       'epc_area_aggregates', 'ai_visibility_checks',
--       'la_energy_stats', 'region_solar_stats',
--       'social_posts', 'blog_gen_runs'
--     );
--
--   select table_name, grantee, privilege_type
--   from information_schema.role_table_grants
--   where table_schema = 'public'
--     and grantee in ('anon', 'authenticated', 'public')
--     and table_name in (
--       'installer_meetings', 'installer_availability',
--       'epc_area_aggregates', 'ai_visibility_checks',
--       'la_energy_stats', 'region_solar_stats',
--       'social_posts', 'blog_gen_runs'
--     )
--   order by 1, 2, 3;
--
--   select c.relname as view_name
--   from pg_rewrite r
--   join pg_class c on c.oid = r.ev_class
--   join pg_depend d on d.objid = r.oid
--   join pg_class t on t.oid = d.refobjid
--   join pg_namespace n on n.oid = t.relnamespace
--   where n.nspname = 'public'
--     and t.relname in (
--       'installer_meetings', 'installer_availability',
--       'epc_area_aggregates', 'ai_visibility_checks',
--       'la_energy_stats', 'region_solar_stats',
--       'social_posts', 'blog_gen_runs'
--     );
--
-- Stop if a policy or a view is in use by something other than the
-- service role, or if API logs show the anon key reading these tables.
-- After applying, re-run the Supabase security advisor and confirm
-- service-role calls (booking, town pages, crons) still succeed.

do $rls$
declare
  t text;
  seq text;
  tables text[] := array[
    'installer_meetings',
    'installer_availability',
    'epc_area_aggregates',
    'ai_visibility_checks',
    'la_energy_stats',
    'region_solar_stats',
    'social_posts',
    'blog_gen_runs'
  ];
  sequences text[] := array[
    'epc_area_aggregates_id_seq',
    'ai_visibility_checks_id_seq'
  ];
begin
  foreach t in array tables loop
    if to_regclass(format('public.%I', t)) is not null then
      execute format('alter table public.%I enable row level security', t);
      if exists (select 1 from pg_roles where rolname = 'anon') then
        execute format('revoke all on table public.%I from anon', t);
      end if;
      if exists (select 1 from pg_roles where rolname = 'authenticated') then
        execute format('revoke all on table public.%I from authenticated', t);
      end if;
      execute format('revoke all on table public.%I from public', t);
    else
      raise notice '089: skipping public.% — table is not present', t;
    end if;
  end loop;

  foreach seq in array sequences loop
    if to_regclass(format('public.%I', seq)) is not null then
      if exists (select 1 from pg_roles where rolname = 'anon') then
        execute format('revoke all on sequence public.%I from anon', seq);
      end if;
      if exists (select 1 from pg_roles where rolname = 'authenticated') then
        execute format('revoke all on sequence public.%I from authenticated', seq);
      end if;
      execute format('revoke all on sequence public.%I from public', seq);
    else
      raise notice '089: skipping public.% — sequence is not present', seq;
    end if;
  end loop;
end
$rls$;

notify pgrst, 'reload schema';
