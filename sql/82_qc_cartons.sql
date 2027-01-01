-- =============================================================================
-- 82_qc_cartons.sql                                            (Alpha Flow v242)
--
-- Number of cartons a bill was packed into, entered by QC before the final
-- "QC Verify — Ready for Delivery".
--   • deliveries.qc_cartons (1–999). Saved on the bill's main delivery row.
--   • qc_set_cartons(delivery_id, cartons) — QC / Admin only.
-- Additive only; nothing existing changes. Safe to re-run.
--
-- Rollback:
--   drop function if exists public.qc_set_cartons(text, integer);
--   alter table public.deliveries drop column if exists qc_cartons;
-- =============================================================================

begin;

alter table public.deliveries
  add column if not exists qc_cartons integer;

do $$
begin
  if not exists (select 1 from pg_constraint where conname = 'deliveries_qc_cartons_range') then
    alter table public.deliveries
      add constraint deliveries_qc_cartons_range check (qc_cartons is null or qc_cartons between 1 and 999);
  end if;
end $$;

create or replace function public.qc_set_cartons(p_delivery_id text, p_cartons integer)
returns void
language plpgsql
security definer
set search_path = public
as $$
declare
  v_role text;
begin
  select role into v_role from public.profiles where id = auth.uid();
  if coalesce(v_role, '') not in ('qc_team', 'admin') then
    raise exception 'Only QC or Admin can set the carton count';
  end if;
  if p_cartons is null or p_cartons < 1 or p_cartons > 999 then
    raise exception 'Cartons must be between 1 and 999';
  end if;
  update public.deliveries set qc_cartons = p_cartons where id::text = p_delivery_id;
end;
$$;

revoke all on function public.qc_set_cartons(text, integer) from public;
grant execute on function public.qc_set_cartons(text, integer) to authenticated;

commit;

notify pgrst, 'reload schema';

-- Check: expect 1 | 1
select
  (select count(*) from information_schema.columns
    where table_schema = 'public' and table_name = 'deliveries' and column_name = 'qc_cartons') as cartons_column,
  (select count(*) from pg_proc where proname = 'qc_set_cartons') as cartons_function;
