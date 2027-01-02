-- =============================================================================
-- 84_dispatch_plan_before_qc.sql                        (Alpha Flow, v247)
--
-- Truck trips can be PLANNED before QC, but only CONFIRMED after QC.
--   • dispatch_add_stop  : accepts bills that are not cancelled / delivered,
--                          whatever their QC status (was: QC-verified only).
--   • dispatch_set_stop_boxes (new): change a stop's box count while planning
--                          (e.g. when QC's carton count differs).
--   • dispatch_confirm   : refuses while any bill on the trip is not
--                          QC-verified ("N bill(s) waiting for QC").
-- Requires sql/83. Changes only these dispatch functions. Safe to re-run.
-- Rollback: re-run 83_truck_dispatch.sql (restores the QC-verified-only rule).
-- =============================================================================

begin;

do $$
begin
  if to_regprocedure('public.dispatch_confirm(uuid,text)') is null then
    raise exception 'Migration 84 aborted — run 83_truck_dispatch.sql first. Nothing was changed.';
  end if;
end $$;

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
  -- v84: any open bill (QC can still be pending; confirm waits for QC)
  select count(*) into v_bad from public.deliveries
   where id = any(p_delivery_ids) and status in ('cancelled','delivered','partial','failed');
  if v_bad > 0 then raise exception 'Cancelled or already delivered bills cannot be loaded (% of them)', v_bad; end if;
  if (select count(*) from public.deliveries where id = any(p_delivery_ids)) <> array_length(p_delivery_ids, 1) then
    raise exception 'One of these bills was not found';
  end if;
  select coalesce(max(delivery_sequence), 0) + 1 into v_seq from public.dispatch_stops where dispatch_id = p_dispatch;
  insert into public.dispatch_stops (dispatch_id, customer_id, shop_name, address, delivery_ids, delivery_sequence, distance_km, box_count, weight_kg)
  values (p_dispatch, p_customer, p_shop, p_address, p_delivery_ids, v_seq, p_distance_km, p_boxes, p_weight_kg)
  returning id into v_stop;
  insert into public.dispatch_deliveries (delivery_id, dispatch_id, stop_id)
  select unnest(p_delivery_ids), p_dispatch, v_stop;
  for n in 1..p_boxes loop
    insert into public.dispatch_boxes (dispatch_id, stop_id, box_no) values (p_dispatch, v_stop, n);
  end loop;
  perform public._dispatch_log(p_dispatch, 'stop_added', null, null,
    jsonb_build_object('stop', v_stop, 'shop', p_shop, 'boxes', p_boxes, 'sequence', v_seq, 'bills', to_jsonb(p_delivery_ids)));
  return v_stop;
exception when unique_violation then
  raise exception 'One of these bills is already in another live trip';
end $$;

-- Change how many boxes a stop has. New boxes start unplaced; when lowering,
-- the highest-numbered boxes are removed (even if they were in a slot).
create or replace function public.dispatch_set_stop_boxes(p_stop uuid, p_boxes integer)
returns integer language plpgsql security definer set search_path = public as $$
declare s record; n integer;
begin
  perform public._dispatch_require_admin();
  select * into s from public.dispatch_stops where id = p_stop;
  if s.id is null then raise exception 'Stop not found'; end if;
  if public._dispatch_status(s.dispatch_id) not in ('draft','loading','loaded') then raise exception 'Boxes can only change while planning'; end if;
  if p_boxes is null or p_boxes < 1 or p_boxes > 999 then raise exception 'Boxes must be 1–999'; end if;
  if p_boxes > s.box_count then
    for n in (s.box_count + 1)..p_boxes loop
      insert into public.dispatch_boxes (dispatch_id, stop_id, box_no) values (s.dispatch_id, p_stop, n);
    end loop;
  elsif p_boxes < s.box_count then
    delete from public.dispatch_boxes where stop_id = p_stop and box_no > p_boxes;
  end if;
  update public.dispatch_stops set box_count = p_boxes where id = p_stop;
  if p_boxes > s.box_count then
    update public.dispatches set status = 'loading' where id = s.dispatch_id and status = 'loaded';
  end if;
  perform public._dispatch_log(s.dispatch_id, 'boxes_changed', null, null,
    jsonb_build_object('stop', p_stop, 'shop', s.shop_name, 'from', s.box_count, 'to', p_boxes));
  return p_boxes;
end $$;
revoke all on function public.dispatch_set_stop_boxes(uuid, integer) from public;
grant execute on function public.dispatch_set_stop_boxes(uuid, integer) to authenticated;

-- Confirm: same checks as sql/83 plus "every bill is QC-verified".
create or replace function public.dispatch_confirm(p_dispatch uuid, p_lifo_override text default null)
returns jsonb language plpgsql security definer set search_path = public as $$
declare v jsonb := '[]'::jsonb; d record; v_boxes integer; v_unplaced integer; v_unloaded integer; v_blocked integer; v_qc integer;
begin
  perform public._dispatch_require_admin();
  select * into d from public.dispatches where id = p_dispatch for update;
  if d.id is null then raise exception 'Trip not found'; end if;
  if d.status not in ('draft','loading','loaded') then raise exception 'This trip is already %', d.status; end if;
  if d.driver_id is null then v := v || jsonb_build_array('Assign a driver'); end if;

  select count(*) into v_qc from public.deliveries
   where id in (select delivery_id from public.dispatch_deliveries where dispatch_id = p_dispatch and active)
     and coalesce(qc_status, '') <> 'qc_verified';
  if v_qc > 0 then v := v || jsonb_build_array(format('%s bill(s) waiting for QC', v_qc)); end if;

  select count(*), count(*) filter (where slot_id is null), count(*) filter (where status <> 'loaded')
    into v_boxes, v_unplaced, v_unloaded from public.dispatch_boxes where dispatch_id = p_dispatch;
  if v_boxes = 0 then v := v || jsonb_build_array('Add at least one shop'); end if;
  if v_unplaced > 0 then v := v || jsonb_build_array(format('%s box(es) not in a slot', v_unplaced)); end if;
  if v_unloaded > 0 then v := v || jsonb_build_array(format('%s box(es) not marked loaded', v_unloaded)); end if;
  if exists (select 1 from public.vehicles where id = d.vehicle_id and max_boxes is not null and v_boxes > max_boxes) then
    v := v || jsonb_build_array('More boxes than the vehicle can carry');
  end if;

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
  update public.deliveries
     set assigned_to = d.driver_id, assigned_at = now(), status = 'assigned', updated_at = now()
   where id in (select delivery_id from public.dispatch_deliveries where dispatch_id = p_dispatch and active)
     and status in ('pending','assigned');
  perform public._dispatch_log(p_dispatch, 'confirmed', null, null,
    jsonb_build_object('boxes', v_boxes, 'lifo_override', case when v_blocked > 0 then p_lifo_override end));
  return '[]'::jsonb;
end $$;

commit;

notify pgrst, 'reload schema';

-- Check: expect 1 | 1
select
  (select count(*) from pg_proc where proname = 'dispatch_set_stop_boxes') as set_boxes_function,
  (select count(*) from pg_proc where proname = 'dispatch_confirm') as confirm_function;
