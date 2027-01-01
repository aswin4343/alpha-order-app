-- =============================================================================
-- 80_qc_pick_later_partial.sql                                 (Alpha Flow v239)
--
-- QC "Pick later" products + Partial verification. Requires sql/79.
--   • delivery_items.qc_pick_later  — normal product kept in the other
--     warehouse, to be picked later (like Frozen, separate pick list).
--   • deliveries.qc_partial_at / qc_partial_by / qc_partial_checklist —
--     QC verified everything except the Frozen / Pick-later products; the bill
--     stays In Progress until those are added and QC verifies it fully.
--   • qc_mark_partial(delivery_id, packed_by, checklist) — QC / Admin only.
-- Additive only; nothing existing changes. Safe to re-run.
--
-- Rollback:
--   drop function if exists public.qc_mark_partial(text, text, jsonb);
--   alter table public.deliveries drop column if exists qc_partial_checklist,
--     drop column if exists qc_partial_by, drop column if exists qc_partial_at;
--   alter table public.delivery_items drop column if exists qc_pick_later;
-- =============================================================================

begin;

alter table public.delivery_items
  add column if not exists qc_pick_later boolean not null default false;

create index if not exists delivery_items_qc_pick_later_idx
  on public.delivery_items (delivery_id)
  where qc_pick_later;

alter table public.deliveries
  add column if not exists qc_partial_at        timestamptz,
  add column if not exists qc_partial_by        text,
  add column if not exists qc_partial_checklist jsonb;

create or replace function public.qc_mark_partial(
  p_delivery_id text,
  p_packed_by   text,
  p_checklist   jsonb default null
) returns void
language plpgsql
security definer
set search_path = public
as $$
declare
  v_role text;
begin
  select role into v_role from public.profiles where id = auth.uid();
  if coalesce(v_role, '') not in ('qc_team', 'admin') then
    raise exception 'Only QC or Admin can partially verify a bill';
  end if;

  update public.deliveries d
     set qc_status            = 'in_progress',
         packed_by            = coalesce(nullif(btrim(p_packed_by), ''), d.packed_by),
         qc_partial_at        = now(),
         qc_partial_by        = (select full_name from public.profiles where id = auth.uid()),
         qc_partial_checklist = p_checklist
   where d.id::text = p_delivery_id
     and coalesce(d.qc_status, '') in ('qc_pending', 'in_progress', '');
end;
$$;

revoke all on function public.qc_mark_partial(text, text, jsonb) from public;
grant execute on function public.qc_mark_partial(text, text, jsonb) to authenticated;

commit;

notify pgrst, 'reload schema';

-- Check: expect 1 | 3 | 1
select
  (select count(*) from information_schema.columns
    where table_schema = 'public' and table_name = 'delivery_items' and column_name = 'qc_pick_later') as pick_later_column,
  (select count(*) from information_schema.columns
    where table_schema = 'public' and table_name = 'deliveries'
      and column_name in ('qc_partial_at', 'qc_partial_by', 'qc_partial_checklist')) as partial_columns,
  (select count(*) from pg_proc where proname = 'qc_mark_partial') as partial_function;
