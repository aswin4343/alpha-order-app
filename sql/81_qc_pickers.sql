-- =============================================================================
-- 81_qc_pickers.sql                                            (Alpha Flow v240)
--
-- Pickers / packing staff managed by QC (was a fixed list in the app).
--   • qc_pickers: name, active. Removing a picker only hides them (active =
--     false) so their past bills and mistakes stay in the reports.
--   • Seeded with the current list: Aswin, Rashmi, Sathi, Bindu,
--     Jishnu (Achu), Shivan.
--   • Everyone signed in can read the list; only QC / Admin can change it.
-- Bills keep storing the picker's name in deliveries.packed_by (unchanged).
-- Additive only. Safe to re-run.
--
-- Rollback: drop table if exists public.qc_pickers;
-- =============================================================================

begin;

create table if not exists public.qc_pickers (
  id         uuid primary key default gen_random_uuid(),
  name       text not null,
  active     boolean not null default true,
  created_at timestamptz not null default now(),
  created_by uuid default auth.uid(),
  updated_at timestamptz not null default now()
);

-- One row per name (case-insensitive), so re-adding a removed picker revives them.
create unique index if not exists qc_pickers_name_key on public.qc_pickers (upper(btrim(name)));

insert into public.qc_pickers (name)
select n from (values ('Aswin'), ('Rashmi'), ('Sathi'), ('Bindu'), ('Jishnu (Achu)'), ('Shivan')) v(n)
on conflict (upper(btrim(name))) do nothing;

alter table public.qc_pickers enable row level security;

drop policy if exists qc_pickers_read on public.qc_pickers;
create policy qc_pickers_read on public.qc_pickers
  for select to authenticated using (true);

drop policy if exists qc_pickers_write on public.qc_pickers;
create policy qc_pickers_write on public.qc_pickers
  for all to authenticated
  using      (exists (select 1 from public.profiles p where p.id = auth.uid() and p.role in ('qc_team', 'admin')))
  with check (exists (select 1 from public.profiles p where p.id = auth.uid() and p.role in ('qc_team', 'admin')));

grant select, insert, update on public.qc_pickers to authenticated;

commit;

notify pgrst, 'reload schema';

-- Check: expect 6 (or more if pickers were added before)
select count(*) as active_pickers from public.qc_pickers where active;
