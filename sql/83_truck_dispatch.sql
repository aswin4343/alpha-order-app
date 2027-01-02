-- =============================================================================
-- 83_truck_dispatch.sql                                  (Alpha Flow, Stage 1)
--
-- Truck loading & LIFO dispatch — database foundation.
-- See the plan doc "Truck loading & LIFO dispatch plan".
--
-- ADDS ONLY. No existing table, column, policy or function is changed.
-- The app does not use any of this until Stage 2, so running it changes
-- nothing people see. Safe to re-run (everything is "if not exists" /
-- "create or replace").
--
-- Adds:
--   tables    vehicles, vehicle_slots, dispatches, dispatch_stops,
--             dispatch_boxes, dispatch_deliveries, dispatch_activity_log
--   rules     one slot per box, no duplicate box, a bill in one live trip,
--             slot capacity, plan locked after confirmation, insert-only log
--   functions vehicle_set_grid, dispatch_create, dispatch_add_stop,
--             dispatch_remove_stop, dispatch_set_sequence, dispatch_apply_plan,
--             dispatch_assign_box, dispatch_mark_loaded, dispatch_confirm,
--             dispatch_start, dispatch_unload_stop, dispatch_cancel, dispatch_update
--   security  admins + delivery admins plan trips; drivers read their own
--             confirmed trips and record unloading. Nobody else sees trips.
--
-- Rollback (only while no trips exist):
--   drop table if exists public.dispatch_activity_log, public.dispatch_deliveries,
--     public.dispatch_boxes, public.dispatch_stops, public.dispatches,
--     public.vehicle_slots, public.vehicles cascade;
--   (then drop the functions listed above and is_dispatch_admin)
-- =============================================================================

begin;

-- ── 0. Preconditions: stop before changing anything if the schema differs ──
do $$
begin
  if to_regclass('public.deliveries') is null or to_regclass('public.customers') is null
     or to_regclass('public.profiles') is null then
    raise exception 'Migration 83 aborted — deliveries / customers / profiles table missing. Nothing was changed.';
  end if;
  if (select data_type from information_schema.columns
       where table_schema='public' and table_name='deliveries' and column_name='id') <> 'uuid'
     or (select data_type from information_schema.columns
       where table_schema='public' and table_name='customers' and column_name='id') <> 'uuid' then
    raise exception 'Migration 83 aborted — deliveries.id / customers.id are not uuid. Nothing was changed.';
  end if;
  if not exists (select 1 from information_schema.columns where table_schema='public' and table_name='profiles' and column_name='role')
     or not exists (select 1 from information_schema.columns where table_schema='public' and table_name='deliveries' and column_name='assigned_to')
     or not exists (select 1 from information_schema.columns where table_schema='public' and table_name='deliveries' and column_name='qc_status') then
    raise exception 'Migration 83 aborted — profiles.role / deliveries.assigned_to / deliveries.qc_status missing. Nothing was changed.';
  end if;
end $$;

-- ── 1. Who may plan trips ──────────────────────────────────────────────────
create or replace function public.is_dispatch_admin()
returns boolean language sql stable security definer set search_path = public as $$
  select exists (select 1 from public.profiles where id = auth.uid() and role in ('admin', 'delivery_admin'))
$$;
grant execute on function public.is_dispatch_admin() to authenticated;

-- ── 2. Tables ─────────────────────────────────────────────────────────────
create table if not exists public.vehicles (
  id             uuid primary key default gen_random_uuid(),
  name           text not null,
  reg_no         text,
  login_id       uuid references public.profiles(id),
  max_boxes      integer check (max_boxes is null or max_boxes > 0),
  max_weight_kg  numeric(10,2),
  active         boolean not null default true,
  created_at     timestamptz not null default now()
);

create table if not exists public.vehicle_slots (
  id             uuid primary key default gen_random_uuid(),
  vehicle_id     uuid not null references public.vehicles(id),
  slot_code      text not null,
  row_label      text not null,
  position_no    integer not null check (position_no >= 1),
  depth_rank     integer not null check (depth_rank >= 1),     -- 1 = row A = rear door
  capacity_boxes integer not null check (capacity_boxes > 0),
  active         boolean not null default true,
  unique (vehicle_id, slot_code)
);

create table if not exists public.dispatches (
  id             uuid primary key default gen_random_uuid(),
  dispatch_date  date not null,
  vehicle_id     uuid not null references public.vehicles(id),
  driver_id      uuid references public.profiles(id),
  driver_name    text,
  allow_mixing   boolean not null default false,
  status         text not null default 'draft'
                 check (status in ('draft','loading','loaded','confirmed','in_transit','completed','cancelled')),
  confirmed_at   timestamptz,
  confirmed_by   uuid references public.profiles(id),
  lifo_override  text,
  cancel_reason  text,
  created_by     uuid default auth.uid(),
  created_at     timestamptz not null default now()
);
create index if not exists dispatches_date_idx on public.dispatches (dispatch_date);
create index if not exists dispatches_driver_idx on public.dispatches (driver_id);

create table if not exists public.dispatch_stops (
  id                uuid primary key default gen_random_uuid(),
  dispatch_id       uuid not null references public.dispatches(id),
  customer_id       uuid references public.customers(id),
  shop_name         text not null,
  address           text,
  delivery_ids      uuid[] not null,
  delivery_sequence integer not null check (delivery_sequence >= 1),
  distance_km       numeric(8,2),
  box_count         integer not null check (box_count >= 1),
  weight_kg         numeric(10,2),
  status            text not null default 'pending' check (status in ('pending','unloaded','skipped')),
  skip_reason       text,
  unloaded_at       timestamptz,
  constraint dispatch_stops_sequence_key unique (dispatch_id, delivery_sequence) deferrable initially deferred
);

create table if not exists public.dispatch_boxes (
  id             uuid primary key default gen_random_uuid(),
  dispatch_id    uuid not null references public.dispatches(id),
  stop_id        uuid not null references public.dispatch_stops(id) on delete cascade,
  box_no         integer not null check (box_no >= 1),
  slot_id        uuid references public.vehicle_slots(id),
  load_sequence  integer,
  status         text not null default 'unassigned'
                 check (status in ('unassigned','assigned','loaded','unloaded')),
  loaded_at      timestamptz,
  unloaded_at    timestamptz,
  unique (stop_id, box_no)
);
create index if not exists dispatch_boxes_slot_idx on public.dispatch_boxes (dispatch_id, slot_id);

create table if not exists public.dispatch_deliveries (
  delivery_id    uuid not null,
  dispatch_id    uuid not null references public.dispatches(id),
  stop_id        uuid references public.dispatch_stops(id) on delete set null,
  active         boolean not null default true,
  created_at     timestamptz not null default now()
);
create unique index if not exists dispatch_deliveries_one_live on public.dispatch_deliveries (delivery_id) where active;

create table if not exists public.dispatch_activity_log (
  id           bigserial primary key,
  dispatch_id  uuid not null references public.dispatches(id),
  at           timestamptz not null default now(),
  actor_id     uuid default auth.uid(),
  actor_name   text,
  action       text not null,
  box_id       uuid,
  slot_code    text,
  details      jsonb
);
create index if not exists dispatch_activity_log_dispatch_idx on public.dispatch_activity_log (dispatch_id, at desc);

-- ── 3. Rules enforced by triggers ─────────────────────────────────────────

-- Slot capacity + the slot must belong to the trip's vehicle.
create or replace function public.trg_dispatch_boxes_slot()
returns trigger language plpgsql security definer set search_path = public as $$
declare v_cap integer; v_used integer; v_slot_vehicle uuid; v_trip_vehicle uuid;
begin
  if NEW.slot_id is null then return NEW; end if;
  if TG_OP = 'UPDATE' and NEW.slot_id is not distinct from OLD.slot_id then return NEW; end if;
  select capacity_boxes, vehicle_id into v_cap, v_slot_vehicle from public.vehicle_slots where id = NEW.slot_id;
  select vehicle_id into v_trip_vehicle from public.dispatches where id = NEW.dispatch_id;
  if v_slot_vehicle is distinct from v_trip_vehicle then
    raise exception 'That slot belongs to a different vehicle';
  end if;
  select count(*) into v_used from public.dispatch_boxes
   where dispatch_id = NEW.dispatch_id and slot_id = NEW.slot_id and id <> NEW.id and status <> 'unloaded';
  if v_used + 1 > v_cap then
    raise exception 'Slot is full (% of % boxes)', v_used, v_cap;
  end if;
  return NEW;
end $$;
drop trigger if exists dispatch_boxes_slot on public.dispatch_boxes;
create trigger dispatch_boxes_slot before insert or update of slot_id on public.dispatch_boxes
  for each row execute function public.trg_dispatch_boxes_slot();

-- After confirmation the plan is locked: slot / load order / stop order can't
-- change except inside a function that sets alpha.dispatch_override (admins only).
create or replace function public.trg_dispatch_plan_lock()
returns trigger language plpgsql security definer set search_path = public as $$
declare v_status text;
begin
  select status into v_status from public.dispatches where id = coalesce(NEW.dispatch_id, OLD.dispatch_id);
  if v_status in ('confirmed','in_transit','completed','cancelled')
     and coalesce(current_setting('alpha.dispatch_override', true), '') = '' then
    if TG_TABLE_NAME = 'dispatch_boxes' then
      if TG_OP = 'DELETE' or NEW.slot_id is distinct from OLD.slot_id or NEW.load_sequence is distinct from OLD.load_sequence then
        raise exception 'This trip is confirmed: its loading plan is locked';
      end if;
    elsif TG_TABLE_NAME = 'dispatch_stops' then
      if TG_OP = 'DELETE' or NEW.delivery_sequence is distinct from OLD.delivery_sequence then
        raise exception 'This trip is confirmed: its stop order is locked';
      end if;
    end if;
  end if;
  return coalesce(NEW, OLD);
end $$;
drop trigger if exists dispatch_boxes_lock on public.dispatch_boxes;
create trigger dispatch_boxes_lock before update or delete on public.dispatch_boxes
  for each row execute function public.trg_dispatch_plan_lock();
drop trigger if exists dispatch_stops_lock on public.dispatch_stops;
create trigger dispatch_stops_lock before update or delete on public.dispatch_stops
  for each row execute function public.trg_dispatch_plan_lock();

-- ── 4. Internal helpers ───────────────────────────────────────────────────
create or replace function public._dispatch_log(p_dispatch uuid, p_action text, p_box uuid default null,
                                                p_slot text default null, p_details jsonb default null)
returns void language sql security definer set search_path = public as $$
  insert into public.dispatch_activity_log (dispatch_id, actor_id, actor_name, action, box_id, slot_code, details)
  values (p_dispatch, auth.uid(), (select full_name from public.profiles where id = auth.uid()),
          p_action, p_box, p_slot, p_details)
$$;
revoke all on function public._dispatch_log(uuid, text, uuid, text, jsonb) from public;

create or replace function public._dispatch_require_admin()
returns void language plpgsql stable security definer set search_path = public as $$
begin
  if not public.is_dispatch_admin() then raise exception 'Only Admin or Delivery Admin can change trips'; end if;
end $$;
revoke all on function public._dispatch_require_admin() from public;

create or replace function public._dispatch_status(p_dispatch uuid)
returns text language sql stable security definer set search_path = public as $$
  select status from public.dispatches where id = p_dispatch
$$;
revoke all on function public._dispatch_status(uuid) from public;

-- ── 5. Functions the app calls ────────────────────────────────────────────

-- Build or extend a vehicle's slot grid: rows A.. (A = rear door), positions 1..n.
-- Existing slots keep their codes; slots outside the new grid are deactivated.
create or replace function public.vehicle_set_grid(p_vehicle uuid, p_rows integer, p_positions integer, p_capacity integer)
returns integer language plpgsql security definer set search_path = public as $$
declare r integer; p integer; v_label text; n integer := 0;
begin
  perform public._dispatch_require_admin();
  if p_rows < 1 or p_rows > 26 or p_positions < 1 or p_positions > 9 or p_capacity < 1 then
    raise exception 'Rows 1–26, positions 1–9, capacity at least 1';
  end if;
  update public.vehicle_slots set active = false where vehicle_id = p_vehicle;
  for r in 1..p_rows loop
    v_label := chr(64 + r);
    for p in 1..p_positions loop
      insert into public.vehicle_slots (vehicle_id, slot_code, row_label, position_no, depth_rank, capacity_boxes, active)
      values (p_vehicle, v_label || p, v_label, p, r, p_capacity, true)
      on conflict (vehicle_id, slot_code)
      do update set active = true, depth_rank = excluded.depth_rank, capacity_boxes = excluded.capacity_boxes;
      n := n + 1;
    end loop;
  end loop;
  return n;
end $$;

create or replace function public.dispatch_create(p_date date, p_vehicle uuid, p_driver uuid default null, p_driver_name text default null)
returns uuid language plpgsql security definer set search_path = public as $$
declare v_id uuid;
begin
  perform public._dispatch_require_admin();
  if not exists (select 1 from public.vehicles where id = p_vehicle and active) then raise exception 'Vehicle not found or inactive'; end if;
  insert into public.dispatches (dispatch_date, vehicle_id, driver_id, driver_name)
  values (p_date, p_vehicle, p_driver, p_driver_name) returning id into v_id;
  perform public._dispatch_log(v_id, 'created', null, null, jsonb_build_object('date', p_date, 'vehicle', p_vehicle, 'driver', p_driver));
  return v_id;
end $$;

-- Change a trip's date, driver, mixing setting or vehicle while planning.
-- The vehicle can change only while no box is in a slot.
create or replace function public.dispatch_update(p_dispatch uuid, p_date date, p_vehicle uuid, p_driver uuid,
                                                  p_driver_name text, p_allow_mixing boolean)
returns void language plpgsql security definer set search_path = public as $$
declare d record;
begin
  perform public._dispatch_require_admin();
  select * into d from public.dispatches where id = p_dispatch for update;
  if d.id is null then raise exception 'Trip not found'; end if;
  if d.status not in ('draft','loading','loaded') then raise exception 'A confirmed trip cannot be edited'; end if;
  if p_vehicle is distinct from d.vehicle_id then
    if exists (select 1 from public.dispatch_boxes where dispatch_id = p_dispatch and slot_id is not null) then
      raise exception 'Take the boxes out of their slots before changing the vehicle';
    end if;
    if not exists (select 1 from public.vehicles where id = p_vehicle and active) then raise exception 'Vehicle not found or inactive'; end if;
  end if;
  update public.dispatches
     set dispatch_date = coalesce(p_date, dispatch_date), vehicle_id = coalesce(p_vehicle, vehicle_id),
         driver_id = p_driver, driver_name = nullif(btrim(coalesce(p_driver_name, '')), ''),
         allow_mixing = coalesce(p_allow_mixing, allow_mixing)
   where id = p_dispatch;
  perform public._dispatch_log(p_dispatch, 'trip_updated', null, null,
    jsonb_build_object('date', p_date, 'vehicle', p_vehicle, 'driver', p_driver, 'driver_name', p_driver_name, 'allow_mixing', p_allow_mixing));
end $$;

-- Add a shop (its bills) as the next stop. Boxes 1..n are created from p_boxes.
create or replace function public.dispatch_add_stop(p_dispatch uuid, p_customer uuid, p_shop text, p_delivery_ids uuid[],
                                                    p_boxes integer, p_distance_km numeric default null,
                                                    p_address text default null, p_weight_kg numeric default null)
returns uuid language plpgsql security definer set search_path = public as $$
declare v_stop uuid; v_seq integer; n integer; v_bad integer;
begin
  perform public._dispatch_require_admin();
  if public._dispatch_status(p_dispatch) not in ('draft','loading') then raise exception 'Stops can only be added while planning'; end if;
  if p_boxes is null or p_boxes < 1 or p_boxes > 999 then raise exception 'Boxes must be 1–999'; end if;
  if coalesce(array_length(p_delivery_ids, 1), 0) = 0 then raise exception 'A stop needs at least one bill'; end if;
  select count(*) into v_bad from public.deliveries
   where id = any(p_delivery_ids) and (status = 'cancelled' or coalesce(qc_status, '') <> 'qc_verified');
  if v_bad > 0 then raise exception 'Only QC-verified, not cancelled bills can be loaded (% not ready)', v_bad; end if;
  select coalesce(max(delivery_sequence), 0) + 1 into v_seq from public.dispatch_stops where dispatch_id = p_dispatch;
  insert into public.dispatch_stops (dispatch_id, customer_id, shop_name, address, delivery_ids, delivery_sequence, distance_km, box_count, weight_kg)
  values (p_dispatch, p_customer, p_shop, p_address, p_delivery_ids, v_seq, p_distance_km, p_boxes, p_weight_kg)
  returning id into v_stop;
  insert into public.dispatch_deliveries (delivery_id, dispatch_id, stop_id)
  select unnest(p_delivery_ids), p_dispatch, v_stop;      -- unique index refuses a bill already in a live trip
  for n in 1..p_boxes loop
    insert into public.dispatch_boxes (dispatch_id, stop_id, box_no) values (p_dispatch, v_stop, n);
  end loop;
  perform public._dispatch_log(p_dispatch, 'stop_added', null, null,
    jsonb_build_object('stop', v_stop, 'shop', p_shop, 'boxes', p_boxes, 'sequence', v_seq, 'bills', to_jsonb(p_delivery_ids)));
  return v_stop;
exception when unique_violation then
  raise exception 'One of these bills is already in another live trip';
end $$;

create or replace function public.dispatch_remove_stop(p_stop uuid)
returns void language plpgsql security definer set search_path = public as $$
declare v_dispatch uuid; v_shop text;
begin
  perform public._dispatch_require_admin();
  select dispatch_id, shop_name into v_dispatch, v_shop from public.dispatch_stops where id = p_stop;
  if public._dispatch_status(v_dispatch) not in ('draft','loading','loaded') then raise exception 'Stops can only be removed while planning'; end if;
  update public.dispatch_deliveries set active = false where stop_id = p_stop;
  delete from public.dispatch_stops where id = p_stop;      -- its boxes go with it
  perform public._dispatch_log(v_dispatch, 'stop_removed', null, null, jsonb_build_object('stop', p_stop, 'shop', v_shop));
end $$;

-- New delivery order: p_stop_ids in the order they'll be delivered (first = 1).
create or replace function public.dispatch_set_sequence(p_dispatch uuid, p_stop_ids uuid[])
returns void language plpgsql security definer set search_path = public as $$
declare i integer; v_count integer;
begin
  perform public._dispatch_require_admin();
  if public._dispatch_status(p_dispatch) not in ('draft','loading','loaded') then raise exception 'Stop order can only change while planning'; end if;
  select count(*) into v_count from public.dispatch_stops where dispatch_id = p_dispatch;
  if v_count <> coalesce(array_length(p_stop_ids, 1), 0)
     or (select count(*) from public.dispatch_stops where dispatch_id = p_dispatch and id = any(p_stop_ids)) <> v_count then
    raise exception 'The new order must list every stop of this trip exactly once';
  end if;
  for i in 1..v_count loop
    update public.dispatch_stops set delivery_sequence = i where id = p_stop_ids[i] and dispatch_id = p_dispatch;
  end loop;
  perform public._dispatch_log(p_dispatch, 'sequence_changed', null, null, jsonb_build_object('order', to_jsonb(p_stop_ids)));
end $$;

-- Apply a whole plan (the LIFO suggestion): [{box, slot, load}] — slot null = unassign.
create or replace function public.dispatch_apply_plan(p_dispatch uuid, p_plan jsonb)
returns integer language plpgsql security definer set search_path = public as $$
declare e jsonb; n integer := 0;
begin
  perform public._dispatch_require_admin();
  if public._dispatch_status(p_dispatch) not in ('draft','loading','loaded') then raise exception 'The plan can only change while planning'; end if;
  -- clear first so boxes can swap places without tripping slot capacity
  update public.dispatch_boxes set slot_id = null, load_sequence = null, status = 'unassigned', loaded_at = null
   where dispatch_id = p_dispatch and id in (select (x->>'box')::uuid from jsonb_array_elements(p_plan) x);
  for e in select * from jsonb_array_elements(p_plan) loop
    update public.dispatch_boxes
       set slot_id = nullif(e->>'slot', '')::uuid,
           load_sequence = nullif(e->>'load', '')::integer,
           status = case when nullif(e->>'slot', '') is null then 'unassigned' else 'assigned' end
     where id = (e->>'box')::uuid and dispatch_id = p_dispatch;
    if found then n := n + 1; end if;
  end loop;
  update public.dispatches set status = 'loading' where id = p_dispatch and status in ('draft','loaded');
  perform public._dispatch_log(p_dispatch, 'plan_applied', null, null, jsonb_build_object('boxes', n));
  return n;
end $$;

-- Move one box to a slot (or null = take out). After confirmation: admins only, with a reason.
create or replace function public.dispatch_assign_box(p_box uuid, p_slot uuid, p_reason text default null)
returns void language plpgsql security definer set search_path = public as $$
declare v_dispatch uuid; v_status text; v_from text; v_to text; v_box_status text;
begin
  perform public._dispatch_require_admin();
  select b.dispatch_id, b.status, s.slot_code into v_dispatch, v_box_status, v_from
    from public.dispatch_boxes b left join public.vehicle_slots s on s.id = b.slot_id where b.id = p_box;
  if v_dispatch is null then raise exception 'Box not found'; end if;
  if v_box_status = 'unloaded' then raise exception 'This box has already been unloaded'; end if;
  v_status := public._dispatch_status(v_dispatch);
  if v_status in ('completed','cancelled') then raise exception 'This trip is closed'; end if;
  if v_status in ('confirmed','in_transit') then
    if coalesce(btrim(p_reason), '') = '' then raise exception 'Give a reason to change a confirmed plan'; end if;
    perform set_config('alpha.dispatch_override', p_reason, true);
  end if;
  select slot_code into v_to from public.vehicle_slots where id = p_slot;
  update public.dispatch_boxes
     set slot_id = p_slot,
         status = case when p_slot is null then 'unassigned' when status = 'loaded' then 'loaded' else 'assigned' end
   where id = p_box;
  perform set_config('alpha.dispatch_override', '', true);
  if v_status in ('draft','loaded') then update public.dispatches set status = 'loading' where id = v_dispatch; end if;
  perform public._dispatch_log(v_dispatch, case when v_from is null then 'box_assigned' else 'box_moved' end, p_box, v_to,
    jsonb_build_object('from', v_from, 'to', v_to, 'reason', p_reason));
end $$;

-- Loading crew ticks a box in (or out). Trip becomes "loaded" when every box is in.
create or replace function public.dispatch_mark_loaded(p_box uuid, p_loaded boolean)
returns text language plpgsql security definer set search_path = public as $$
declare v_dispatch uuid; v_slot uuid; v_code text; v_left integer; v_status text;
begin
  perform public._dispatch_require_admin();
  select dispatch_id, slot_id into v_dispatch, v_slot from public.dispatch_boxes where id = p_box;
  if v_dispatch is null then raise exception 'Box not found'; end if;
  if public._dispatch_status(v_dispatch) not in ('draft','loading','loaded') then raise exception 'Loading is already confirmed'; end if;
  if p_loaded and v_slot is null then raise exception 'Put the box in a slot before marking it loaded'; end if;
  update public.dispatch_boxes
     set status = case when p_loaded then 'loaded' else 'assigned' end,
         loaded_at = case when p_loaded then now() else null end
   where id = p_box;
  select slot_code into v_code from public.vehicle_slots where id = v_slot;
  perform public._dispatch_log(v_dispatch, case when p_loaded then 'box_loaded' else 'box_unmarked' end, p_box, v_code, null);
  select count(*) into v_left from public.dispatch_boxes where dispatch_id = v_dispatch and status <> 'loaded';
  v_status := case when v_left = 0 then 'loaded' else 'loading' end;
  update public.dispatches set status = v_status where id = v_dispatch;
  return v_status;
end $$;

-- Validate and lock. Returns the problems found (empty = confirmed).
create or replace function public.dispatch_confirm(p_dispatch uuid, p_lifo_override text default null)
returns jsonb language plpgsql security definer set search_path = public as $$
declare v jsonb := '[]'::jsonb; d record; v_boxes integer; v_unplaced integer; v_unloaded integer; v_blocked integer;
begin
  perform public._dispatch_require_admin();
  select * into d from public.dispatches where id = p_dispatch for update;
  if d.id is null then raise exception 'Trip not found'; end if;
  if d.status not in ('draft','loading','loaded') then raise exception 'This trip is already %', d.status; end if;
  if d.driver_id is null then v := v || jsonb_build_array('Assign a driver'); end if;

  select count(*), count(*) filter (where slot_id is null), count(*) filter (where status <> 'loaded')
    into v_boxes, v_unplaced, v_unloaded from public.dispatch_boxes where dispatch_id = p_dispatch;
  if v_boxes = 0 then v := v || jsonb_build_array('Add at least one shop'); end if;
  if v_unplaced > 0 then v := v || jsonb_build_array(format('%s box(es) not in a slot', v_unplaced)); end if;
  if v_unloaded > 0 then v := v || jsonb_build_array(format('%s box(es) not marked loaded', v_unloaded)); end if;
  if exists (select 1 from public.vehicles where id = d.vehicle_id and max_boxes is not null and v_boxes > max_boxes) then
    v := v || jsonb_build_array('More boxes than the vehicle can carry');
  end if;

  -- LIFO: an earlier drop's box deeper than a later drop's box is blocked in.
  select count(distinct b1.id) into v_blocked
    from public.dispatch_boxes b1
    join public.dispatch_stops s1 on s1.id = b1.stop_id
    join public.vehicle_slots  v1 on v1.id = b1.slot_id
    join public.dispatch_boxes b2 on b2.dispatch_id = b1.dispatch_id
    join public.dispatch_stops s2 on s2.id = b2.stop_id
    join public.vehicle_slots  v2 on v2.id = b2.slot_id
   where b1.dispatch_id = p_dispatch and s1.delivery_sequence < s2.delivery_sequence and v1.depth_rank > v2.depth_rank;
  if v_blocked > 0 and coalesce(btrim(p_lifo_override), '') = '' then
    v := v || jsonb_build_array(format('%s box(es) blocked by later deliveries (LIFO)', v_blocked));
  end if;

  if jsonb_array_length(v) > 0 then return v; end if;

  update public.dispatches
     set status = 'confirmed', confirmed_at = now(), confirmed_by = auth.uid(),
         lifo_override = case when v_blocked > 0 then p_lifo_override end
   where id = p_dispatch;
  -- The trip's bills go to its driver (same fields as assigning a delivery today).
  update public.deliveries
     set assigned_to = d.driver_id, assigned_at = now(), status = 'assigned', updated_at = now()
   where id in (select delivery_id from public.dispatch_deliveries where dispatch_id = p_dispatch and active)
     and status in ('pending','assigned');
  perform public._dispatch_log(p_dispatch, 'confirmed', null, null,
    jsonb_build_object('boxes', v_boxes, 'lifo_override', case when v_blocked > 0 then p_lifo_override end));
  return '[]'::jsonb;
end $$;

-- Driver (or admin) starts the trip.
create or replace function public.dispatch_start(p_dispatch uuid)
returns void language plpgsql security definer set search_path = public as $$
declare d record;
begin
  select * into d from public.dispatches where id = p_dispatch;
  if d.id is null then raise exception 'Trip not found'; end if;
  if not (public.is_dispatch_admin() or d.driver_id = auth.uid()) then raise exception 'Not your trip'; end if;
  if d.status <> 'confirmed' then raise exception 'Only a confirmed trip can start'; end if;
  update public.dispatches set status = 'in_transit' where id = p_dispatch;
  perform public._dispatch_log(p_dispatch, 'started', null, null, null);
end $$;

-- Driver unloads (or skips, with a reason) a stop. Out-of-order drops are allowed but logged.
-- Either way the stop's bills are released from the trip.
create or replace function public.dispatch_unload_stop(p_stop uuid, p_skipped boolean default false, p_reason text default null)
returns text language plpgsql security definer set search_path = public as $$
declare s record; d record; v_earlier integer; v_left integer;
begin
  select * into s from public.dispatch_stops where id = p_stop;
  if s.id is null then raise exception 'Stop not found'; end if;
  select * into d from public.dispatches where id = s.dispatch_id;
  if not (public.is_dispatch_admin() or d.driver_id = auth.uid()) then raise exception 'Not your trip'; end if;
  if d.status not in ('confirmed','in_transit') then raise exception 'Start the trip first'; end if;
  if s.status <> 'pending' then raise exception 'This stop is already done'; end if;
  if p_skipped and coalesce(btrim(p_reason), '') = '' then raise exception 'Give a reason for skipping'; end if;
  select count(*) into v_earlier from public.dispatch_stops
   where dispatch_id = s.dispatch_id and delivery_sequence < s.delivery_sequence and status = 'pending';
  update public.dispatch_stops
     set status = case when p_skipped then 'skipped' else 'unloaded' end,
         skip_reason = case when p_skipped then p_reason end, unloaded_at = now()
   where id = p_stop;
  if not p_skipped then
    update public.dispatch_boxes set status = 'unloaded', unloaded_at = now() where stop_id = p_stop;
  end if;
  -- The stop is done: its bills are free again (a skipped bill can go on another trip).
  update public.dispatch_deliveries set active = false where stop_id = p_stop;
  if d.status = 'confirmed' then update public.dispatches set status = 'in_transit' where id = d.id; end if;
  perform public._dispatch_log(d.id, case when p_skipped then 'stop_skipped' else 'stop_unloaded' end, null, null,
    jsonb_build_object('stop', p_stop, 'shop', s.shop_name, 'sequence', s.delivery_sequence,
                       'out_of_order', v_earlier > 0, 'reason', p_reason));
  select count(*) into v_left from public.dispatch_stops where dispatch_id = d.id and status = 'pending';
  if v_left = 0 then
    update public.dispatches set status = 'completed' where id = d.id;
    perform public._dispatch_log(d.id, 'completed', null, null, null);
    return 'completed';
  end if;
  return 'in_transit';
end $$;

-- Cancel a trip: its bills become free for another trip. Nothing is deleted.
create or replace function public.dispatch_cancel(p_dispatch uuid, p_reason text)
returns void language plpgsql security definer set search_path = public as $$
begin
  perform public._dispatch_require_admin();
  if coalesce(btrim(p_reason), '') = '' then raise exception 'Give a reason for cancelling'; end if;
  if public._dispatch_status(p_dispatch) in ('completed','cancelled') then raise exception 'This trip is already closed'; end if;
  update public.dispatches set status = 'cancelled', cancel_reason = p_reason where id = p_dispatch;
  update public.dispatch_deliveries set active = false where dispatch_id = p_dispatch;
  perform public._dispatch_log(p_dispatch, 'cancelled', null, null, jsonb_build_object('reason', p_reason));
end $$;

do $$
declare f text;
begin
  foreach f in array array[
    'vehicle_set_grid(uuid,integer,integer,integer)', 'dispatch_update(uuid,date,uuid,uuid,text,boolean)',
    'dispatch_create(date,uuid,uuid,text)', 'dispatch_add_stop(uuid,uuid,text,uuid[],integer,numeric,text,numeric)',
    'dispatch_remove_stop(uuid)', 'dispatch_set_sequence(uuid,uuid[])', 'dispatch_apply_plan(uuid,jsonb)',
    'dispatch_assign_box(uuid,uuid,text)', 'dispatch_mark_loaded(uuid,boolean)', 'dispatch_confirm(uuid,text)',
    'dispatch_start(uuid)', 'dispatch_unload_stop(uuid,boolean,text)', 'dispatch_cancel(uuid,text)']
  loop
    if to_regprocedure('public.' || f) is not null then
      execute format('revoke all on function public.%s from public', f);
      execute format('grant execute on function public.%s to authenticated', f);
    end if;
  end loop;
end $$;

-- ── 6. Row-level security ─────────────────────────────────────────────────
-- Reads: admins / delivery admins see everything; a driver sees their own
-- trips once confirmed. Direct writes: admins / delivery admins only on
-- vehicles and slots; trips change through the functions above.
alter table public.vehicles              enable row level security;
alter table public.vehicle_slots         enable row level security;
alter table public.dispatches            enable row level security;
alter table public.dispatch_stops        enable row level security;
alter table public.dispatch_boxes        enable row level security;
alter table public.dispatch_deliveries   enable row level security;
alter table public.dispatch_activity_log enable row level security;

drop policy if exists vehicles_read on public.vehicles;
create policy vehicles_read on public.vehicles for select to authenticated using (true);
drop policy if exists vehicles_write on public.vehicles;
create policy vehicles_write on public.vehicles for all to authenticated
  using (public.is_dispatch_admin()) with check (public.is_dispatch_admin());

drop policy if exists vehicle_slots_read on public.vehicle_slots;
create policy vehicle_slots_read on public.vehicle_slots for select to authenticated using (true);
drop policy if exists vehicle_slots_write on public.vehicle_slots;
create policy vehicle_slots_write on public.vehicle_slots for all to authenticated
  using (public.is_dispatch_admin()) with check (public.is_dispatch_admin());

drop policy if exists dispatches_read on public.dispatches;
create policy dispatches_read on public.dispatches for select to authenticated
  using (public.is_dispatch_admin()
         or (driver_id = auth.uid() and status in ('confirmed','in_transit','completed')));

drop policy if exists dispatch_stops_read on public.dispatch_stops;
create policy dispatch_stops_read on public.dispatch_stops for select to authenticated
  using (exists (select 1 from public.dispatches d where d.id = dispatch_id));

drop policy if exists dispatch_boxes_read on public.dispatch_boxes;
create policy dispatch_boxes_read on public.dispatch_boxes for select to authenticated
  using (exists (select 1 from public.dispatches d where d.id = dispatch_id));

drop policy if exists dispatch_deliveries_read on public.dispatch_deliveries;
create policy dispatch_deliveries_read on public.dispatch_deliveries for select to authenticated
  using (exists (select 1 from public.dispatches d where d.id = dispatch_id));

drop policy if exists dispatch_activity_log_read on public.dispatch_activity_log;
create policy dispatch_activity_log_read on public.dispatch_activity_log for select to authenticated
  using (exists (select 1 from public.dispatches d where d.id = dispatch_id));

grant select on public.vehicles, public.vehicle_slots, public.dispatches, public.dispatch_stops,
  public.dispatch_boxes, public.dispatch_deliveries, public.dispatch_activity_log to authenticated;
grant insert, update on public.vehicles, public.vehicle_slots to authenticated;

commit;

notify pgrst, 'reload schema';

-- Check: expect 7 | 14 | 0
select
  (select count(*) from information_schema.tables where table_schema = 'public'
     and table_name in ('vehicles','vehicle_slots','dispatches','dispatch_stops','dispatch_boxes',
                        'dispatch_deliveries','dispatch_activity_log')) as tables,
  (select count(*) from pg_proc p join pg_namespace n on n.oid = p.pronamespace
    where n.nspname = 'public' and p.proname in ('vehicle_set_grid','dispatch_create','dispatch_add_stop',
      'dispatch_remove_stop','dispatch_set_sequence','dispatch_apply_plan','dispatch_assign_box',
      'dispatch_mark_loaded','dispatch_confirm','dispatch_start','dispatch_unload_stop','dispatch_cancel','dispatch_update',
      'is_dispatch_admin')) as functions,
  (select count(*) from public.dispatches) as trips;
