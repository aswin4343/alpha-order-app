-- =============================================================================
-- 83_smoke_test.sql — run AFTER 83_truck_dispatch.sql, in the Supabase SQL Editor.
--
-- Tries the whole loading flow on a made-up truck, then THROWS AWAY everything:
-- it ends with an error on purpose, so the database undoes every change.
-- The "error" message IS the result. Nothing is saved; no bill changes.
--
-- Expected last line of the message:  RESULT: 10 passed, 0 failed
-- =============================================================================
do $$
declare
  v_admin uuid; v_bill uuid; v_shop text; v_vehicle uuid; v_trip uuid; v_stop uuid;
  v_box1 uuid; v_box2 uuid; v_a1 uuid; v_d1 uuid; v_res jsonb;
  ok int := 0; bad int := 0; log text := '';
begin
  -- act as an admin (only inside this test)
  select id into v_admin from public.profiles where role = 'admin' limit 1;
  if v_admin is null then raise exception 'SMOKE TEST: no admin profile found'; end if;
  perform set_config('request.jwt.claim.sub', v_admin::text, true);
  perform set_config('request.jwt.claims', json_build_object('sub', v_admin, 'role', 'authenticated')::text, true);

  -- one real QC-verified bill to try with (it is NOT changed: everything is undone)
  select id, shop_name into v_bill, v_shop from public.deliveries
   where qc_status = 'qc_verified' and status in ('pending','assigned') limit 1;

  -- 1. vehicle + grid
  insert into public.vehicles (name, max_boxes) values ('SMOKE TEST TRUCK', 50) returning id into v_vehicle;
  if public.vehicle_set_grid(v_vehicle, 4, 3, 2) = 12 then ok := ok + 1; log := log || E'\n✓ 12 slots created';
  else bad := bad + 1; log := log || E'\n✗ slot grid'; end if;
  select id into v_a1 from public.vehicle_slots where vehicle_id = v_vehicle and slot_code = 'A1';
  select id into v_d1 from public.vehicle_slots where vehicle_id = v_vehicle and slot_code = 'D1';

  -- 2. trip
  v_trip := public.dispatch_create(current_date, v_vehicle, v_admin, 'Test driver');
  if v_trip is not null then ok := ok + 1; log := log || E'\n✓ trip created'; else bad := bad + 1; log := log || E'\n✗ trip'; end if;

  -- 3. stop with 3 boxes
  if v_bill is null then
    log := log || E'\n– no QC-verified pending bill today: stop tests skipped';
  else
    v_stop := public.dispatch_add_stop(v_trip, null, v_shop, array[v_bill], 3, 1.5);
    if (select count(*) from public.dispatch_boxes where stop_id = v_stop) = 3 then ok := ok + 1; log := log || E'\n✓ shop added with 3 boxes';
    else bad := bad + 1; log := log || E'\n✗ boxes'; end if;

    -- 4. same bill twice refused
    begin
      perform public.dispatch_add_stop(v_trip, null, v_shop, array[v_bill], 1);
      bad := bad + 1; log := log || E'\n✗ same bill allowed twice';
    exception when others then ok := ok + 1; log := log || E'\n✓ same bill twice refused';
    end;

    select id into v_box1 from public.dispatch_boxes where stop_id = v_stop and box_no = 1;
    select id into v_box2 from public.dispatch_boxes where stop_id = v_stop and box_no = 2;

    -- 5. slot capacity (A1 holds 2)
    perform public.dispatch_assign_box(v_box1, v_a1);
    perform public.dispatch_assign_box(v_box2, v_a1);
    begin
      perform public.dispatch_assign_box((select id from public.dispatch_boxes where stop_id = v_stop and box_no = 3), v_a1);
      bad := bad + 1; log := log || E'\n✗ full slot accepted a box';
    exception when others then ok := ok + 1; log := log || E'\n✓ full slot refused';
    end;

    -- 6. confirm refuses an incomplete plan
    v_res := public.dispatch_confirm(v_trip);
    if jsonb_array_length(v_res) > 0 then ok := ok + 1; log := log || E'\n✓ incomplete plan not confirmed: ' || v_res::text;
    else bad := bad + 1; log := log || E'\n✗ incomplete plan confirmed'; end if;

    -- 7. complete it and confirm
    perform public.dispatch_assign_box((select id from public.dispatch_boxes where stop_id = v_stop and box_no = 3), v_d1);
    perform public.dispatch_mark_loaded(id, true) from public.dispatch_boxes where stop_id = v_stop;
    v_res := public.dispatch_confirm(v_trip);
    if v_res = '[]'::jsonb then ok := ok + 1; log := log || E'\n✓ complete plan confirmed';
    else bad := bad + 1; log := log || E'\n✗ confirm: ' || v_res::text; end if;

    -- 8. locked after confirm
    begin
      perform public.dispatch_assign_box(v_box1, v_d1);
      bad := bad + 1; log := log || E'\n✗ confirmed plan changed without a reason';
    exception when others then ok := ok + 1; log := log || E'\n✓ confirmed plan locked';
    end;

    -- 9. driver flow
    perform public.dispatch_start(v_trip);
    if public.dispatch_unload_stop(v_stop) = 'completed' then ok := ok + 1; log := log || E'\n✓ unloaded, trip completed';
    else bad := bad + 1; log := log || E'\n✗ unload'; end if;
  end if;

  -- 10. audit log written
  if (select count(*) from public.dispatch_activity_log where dispatch_id = v_trip) >= 2 then ok := ok + 1; log := log || E'\n✓ activity log written';
  else bad := bad + 1; log := log || E'\n✗ activity log'; end if;

  raise exception E'SMOKE TEST (nothing was saved — this message is the result):%\nRESULT: % passed, % failed', log, ok, bad;
end $$;
