-- Stage 1 dispatch scenarios (run after setup.sql + 83 on a fresh DB)
\set QUIET 1
\pset footer off
create table if not exists t_results (n serial, name text, pass boolean, detail text);
truncate t_results restart identity;
create or replace function t_check(p_name text, p_pass boolean, p_detail text default null) returns void
language sql as $$ insert into t_results(name, pass, detail) values (p_name, coalesce(p_pass,false), p_detail) $$;
-- run a statement as a user; returns null on success or the error text
create or replace function t_as(p_user uuid, p_sql text) returns text language plpgsql as $$
begin
  perform set_config('request.jwt.claim.sub', p_user::text, true);
  execute 'set local role authenticated';
  execute p_sql;
  execute 'reset role';
  return null;
exception when others then
  execute 'reset role';
  return sqlerrm;
end $$;
create or replace function t_val(p_user uuid, p_sql text) returns text language plpgsql as $$
declare r text;
begin
  perform set_config('request.jwt.claim.sub', p_user::text, true);
  execute 'set local role authenticated';
  execute p_sql into r;
  execute 'reset role';
  return r;
exception when others then
  execute 'reset role';
  return 'ERR: ' || sqlerrm;
end $$;

\set ADM '''00000000-0000-0000-0000-00000000000a'''
\set DADM '''00000000-0000-0000-0000-0000000000da'''
\set DRV '''00000000-0000-0000-0000-0000000000d1'''
\set DRV2 '''00000000-0000-0000-0000-0000000000d2'''
\set REP '''00000000-0000-0000-0000-0000000000e1'''

-- vehicles
insert into vehicles (id, name, login_id, max_boxes) values ('a0000000-0000-0000-0000-000000000001','Truck 1',:DRV, 30),('a0000000-0000-0000-0000-000000000002','Van 2',:DRV2, 4);
select t_check('Salesperson cannot build a slot grid', t_as(:REP, $$select vehicle_set_grid('a0000000-0000-0000-0000-000000000001',4,3,2)$$) like 'Only Admin%');
select t_check('Delivery admin builds 4 rows x 3 positions', t_val(:DADM, $$select vehicle_set_grid('a0000000-0000-0000-0000-000000000001',4,3,2)$$) = '12');
select t_check('Row A is nearest the door (depth 1), D deepest', (select string_agg(slot_code||':'||depth_rank, ',' order by depth_rank, position_no) from vehicle_slots where vehicle_id='a0000000-0000-0000-0000-000000000001' and slot_code in ('A1','D3')) = 'A1:1,D3:4');
select t_check('Rebuilding the grid keeps codes, no duplicates', t_val(:ADM, $$select vehicle_set_grid('a0000000-0000-0000-0000-000000000001',4,3,2)$$) = '12' and (select count(*) from vehicle_slots where vehicle_id='a0000000-0000-0000-0000-000000000001') = 12);
select t_val(:ADM, $$select vehicle_set_grid('a0000000-0000-0000-0000-000000000002',1,2,2)$$);

-- create trip + stops
select t_check('Salesperson cannot create a trip', t_as(:REP, $$select dispatch_create('2027-01-02','a0000000-0000-0000-0000-000000000001',null,null)$$) like 'Only Admin%');
select t_val(:DADM, $$select dispatch_create('2027-01-02','a0000000-0000-0000-0000-000000000001','00000000-0000-0000-0000-0000000000d1','Anil')$$) as trip \gset
select t_check('Trip created as draft', (select status from dispatches where id = :'trip') = 'draft');
select t_val(:DADM, format($$select dispatch_add_stop(%L,'c0000000-0000-0000-0000-00000000000a','SHOP A',array['b0000000-0000-0000-0000-0000000000a1','b0000000-0000-0000-0000-0000000000a2']::uuid[],3,1.2)$$, :'trip')) as sa \gset
select t_val(:DADM, format($$select dispatch_add_stop(%L,'c0000000-0000-0000-0000-00000000000b','SHOP B',array['b0000000-0000-0000-0000-0000000000b1']::uuid[],2,3.4)$$, :'trip')) as sb \gset
select t_val(:DADM, format($$select dispatch_add_stop(%L,'c0000000-0000-0000-0000-00000000000c','SHOP C',array['b0000000-0000-0000-0000-0000000000c1']::uuid[],4,7.9)$$, :'trip')) as sc \gset
select t_check('3 stops, sequence 1-2-3', (select string_agg(shop_name||delivery_sequence, ',' order by delivery_sequence) from dispatch_stops where dispatch_id = :'trip') = 'SHOP A1,SHOP B2,SHOP C3');
select t_check('Boxes created from carton counts (3+2+4)', (select count(*) from dispatch_boxes where dispatch_id = :'trip') = 9);
select t_check('Box numbers 1..n per shop', (select string_agg(box_no::text, ',' order by box_no) from dispatch_boxes where stop_id = :'sc') = '1,2,3,4');
select t_check('Not-QC-verified bill refused', t_as(:DADM, format($$select dispatch_add_stop(%L,null,'SHOP F',array['b0000000-0000-0000-0000-0000000000f1']::uuid[],1)$$, :'trip')) like 'Only QC-verified%');

-- dispatch_update
select t_check('Salesperson cannot edit a trip', t_as(:REP, format($$select dispatch_update(%L,null,'a0000000-0000-0000-0000-000000000001',null,null,null)$$, :'trip')) like 'Only Admin%');
select (t_as(:DADM, format($$select dispatch_update(%L,'2027-01-05','a0000000-0000-0000-0000-000000000001','00000000-0000-0000-0000-0000000000d1','Anil K',true)$$, :'trip'))) is null as ok_step \gset
select t_check('Delivery admin edits date, driver name, mixing', :'ok_step'::boolean and (select dispatch_date::text||'/'||driver_name||'/'||allow_mixing from dispatches where id=:'trip') = '2027-01-05/Anil K/true');
select t_as(:DADM, format($$select dispatch_update(%L,'2027-01-02','a0000000-0000-0000-0000-000000000001','00000000-0000-0000-0000-0000000000d1','Anil',false)$$, :'trip'));

-- second trip cannot take the same bill
select t_val(:ADM, $$select dispatch_create('2027-01-02','a0000000-0000-0000-0000-000000000002',null,null)$$) as trip2 \gset
select t_check('Same bill in two live trips refused', t_as(:ADM, format($$select dispatch_add_stop(%L,null,'SHOP A',array['b0000000-0000-0000-0000-0000000000a1']::uuid[],1)$$, :'trip2')) like '%already in another live trip%');
select t_check('…and nothing half-saved in trip 2', (select count(*) from dispatch_stops where dispatch_id = :'trip2') = 0);

-- sequence change
select t_check('Sequence must list every stop', t_as(:DADM, format($$select dispatch_set_sequence(%L, array[%L]::uuid[])$$, :'trip', :'sa')) like 'The new order must list%');
select (t_as(:DADM, format($$select dispatch_set_sequence(%L, array[%L,%L,%L]::uuid[])$$, :'trip', :'sc', :'sa', :'sb'))) is null as ok_step \gset
select t_check('Reorder to C, A, B', :'ok_step'::boolean and (select string_agg(shop_name, ',' order by delivery_sequence) from dispatch_stops where dispatch_id = :'trip') = 'SHOP C,SHOP A,SHOP B');
select t_as(:DADM, format($$select dispatch_set_sequence(%L, array[%L,%L,%L]::uuid[])$$, :'trip', :'sa', :'sb', :'sc'));

-- slots: capacity, other vehicle, one slot per box
create temp view slot as select s.slot_code, s.id from vehicle_slots s where vehicle_id='a0000000-0000-0000-0000-000000000001';
select (select id from slot where slot_code='A1') as a1, (select id from slot where slot_code='A2') as a2, (select id from slot where slot_code='A3') as a3,
       (select id from slot where slot_code='B1') as b1, (select id from slot where slot_code='B2') as b2, (select id from slot where slot_code='D1') as d1 \gset
select (select id from dispatch_boxes where stop_id=:'sa' and box_no=1) as ba1, (select id from dispatch_boxes where stop_id=:'sa' and box_no=2) as ba2, (select id from dispatch_boxes where stop_id=:'sa' and box_no=3) as ba3,
       (select id from dispatch_boxes where stop_id=:'sb' and box_no=1) as bb1, (select id from dispatch_boxes where stop_id=:'sb' and box_no=2) as bb2,
       (select id from dispatch_boxes where stop_id=:'sc' and box_no=1) as bc1, (select id from dispatch_boxes where stop_id=:'sc' and box_no=2) as bc2,
       (select id from dispatch_boxes where stop_id=:'sc' and box_no=3) as bc3, (select id from dispatch_boxes where stop_id=:'sc' and box_no=4) as bc4 \gset
select t_check('Assign box to slot', t_as(:DADM, format($$select dispatch_assign_box(%L,%L)$$, :'ba1', :'a1')) is null);
select t_as(:DADM, format($$select dispatch_assign_box(%L,%L)$$, :'ba2', :'a1'));
select t_check('Third box into a 2-box slot refused', t_as(:DADM, format($$select dispatch_assign_box(%L,%L)$$, :'ba3', :'a1')) like 'Slot is full%');
select t_check('Slot of another vehicle refused', t_as(:DADM, format($$select dispatch_assign_box(%L,(select id from vehicle_slots where vehicle_id='a0000000-0000-0000-0000-000000000002' limit 1))$$, :'ba3')) like '%different vehicle%');
select (t_as(:DADM, format($$select dispatch_assign_box(%L,%L)$$, :'ba1', :'a2'))) is null as ok_step \gset
select t_check('Moving a box leaves it in one slot only', :'ok_step'::boolean and (select count(*) from dispatch_boxes where id = :'ba1') = 1 and (select slot_id from dispatch_boxes where id = :'ba1') = :'a2');
select t_check('Trip moved to loading', (select status from dispatches where id = :'trip') = 'loading');

select t_check('Vehicle cannot change while boxes are in slots', t_as(:DADM, format($$select dispatch_update(%L,null,'a0000000-0000-0000-0000-000000000002','00000000-0000-0000-0000-0000000000d1','Anil',false)$$, :'trip')) like 'Take the boxes out%');

-- apply a full LIFO plan (what the app's suggestion sends)
select t_check('Apply full plan (swaps allowed)', t_val(:DADM, format($$select dispatch_apply_plan(%L, %L::jsonb)$$, :'trip', json_build_array(
  json_build_object('box',:'ba1','slot',:'a1','load',7), json_build_object('box',:'ba2','slot',:'a1','load',8), json_build_object('box',:'ba3','slot',:'a2','load',9),
  json_build_object('box',:'bb1','slot',:'a3','load',5), json_build_object('box',:'bb2','slot',:'a3','load',6),
  json_build_object('box',:'bc1','slot',:'b1','load',1), json_build_object('box',:'bc2','slot',:'b1','load',2),
  json_build_object('box',:'bc3','slot',:'b2','load',3), json_build_object('box',:'bc4','slot',:'b2','load',4))::text)) = '9');
select t_check('Load order stored separately from slot', (select load_sequence from dispatch_boxes where id = :'bc1') = 1 and (select load_sequence from dispatch_boxes where id = :'ba3') = 9);

-- confirm blocked until complete
select t_check('Confirm lists "not marked loaded"', t_val(:DADM, format($$select dispatch_confirm(%L)$$, :'trip')) like '%9 box(es) not marked loaded%');
select (t_as(:DADM, format($$select dispatch_assign_box(%L,null)$$, :'bc4'))) is null as ok_step \gset
select t_check('Box outside a slot cannot be marked loaded', :'ok_step'::boolean and t_as(:DADM, format($$select dispatch_mark_loaded(%L,true)$$, :'bc4')) like 'Put the box in a slot%');
select t_as(:DADM, format($$select dispatch_assign_box(%L,%L)$$, :'bc4', :'b2'));
select t_as(:DADM, format($$select dispatch_mark_loaded(id,true) from dispatch_boxes where dispatch_id = %L$$, :'trip'));
select t_check('All boxes loaded → trip "loaded"', (select status from dispatches where id = :'trip') = 'loaded');

-- LIFO violation: put a first-drop box deep (D1) → confirm refuses
select t_as(:DADM, format($$select dispatch_assign_box(%L,%L)$$, :'ba3', :'d1'));
select t_check('Blocked box (first drop deep inside) stops confirmation', t_val(:DADM, format($$select dispatch_confirm(%L)$$, :'trip')) like '%blocked by later deliveries%');
select t_check('…moving a box put the trip back to loading', (select status from dispatches where id = :'trip') = 'loading');
select t_as(:DADM, format($$select dispatch_assign_box(%L,%L)$$, :'ba3', :'a2'));

-- confirm
select t_check('Driver cannot confirm', t_as(:DRV, format($$select dispatch_confirm(%L)$$, :'trip')) like 'Only Admin%');
select t_check('Driver cannot see a draft trip', t_val(:DRV, format($$select count(*) from dispatches where id = %L$$, :'trip')) = '0');
select t_check('Confirm succeeds when complete', t_val(:DADM, format($$select dispatch_confirm(%L)$$, :'trip')) = '[]');
select t_check('Trip confirmed', (select status from dispatches where id = :'trip') = 'confirmed');
select t_check('Bills assigned to the trip driver', (select count(*) from deliveries where assigned_to = '00000000-0000-0000-0000-0000000000d1' and status='assigned') = 4);
select t_check('Driver now sees the trip, its stops and boxes', t_val(:DRV, format($$select (select count(*) from dispatches where id=%1$L)::text||'/'||(select count(*) from dispatch_stops where dispatch_id=%1$L)||'/'||(select count(*) from dispatch_boxes where dispatch_id=%1$L)$$, :'trip')) = '1/3/9');
select t_check('Another driver cannot see it', t_val(:DRV2, format($$select count(*) from dispatches where id = %L$$, :'trip')) = '0');
select t_check('Salesperson cannot see trips', t_val(:REP, $$select count(*) from dispatches$$) = '0');

-- locked after confirmation
select t_check('Driver cannot move a box', t_as(:DRV, format($$select dispatch_assign_box(%L,%L)$$, :'bc1', :'b2')) like 'Only Admin%');
select t_check('Direct table edit refused (no write rights)', t_as(:DADM, format($$update dispatch_boxes set slot_id = %L where id = %L$$, :'d1', :'bc1')) is not null
   or (select slot_id from dispatch_boxes where id=:'bc1') = :'b1');
select t_check('Admin change after confirm needs a reason', t_as(:ADM, format($$select dispatch_assign_box(%L,%L)$$, :'bc1', :'d1')) like 'Give a reason%');
select (t_as(:ADM, format($$select dispatch_assign_box(%L,%L,'B1 door stuck')$$, :'bc1', :'d1'))) is null as ok_step \gset
select t_check('Admin change with a reason is allowed and logged', :'ok_step'::boolean and exists (select 1 from dispatch_activity_log where dispatch_id = :'trip' and action='box_moved' and details->>'reason'='B1 door stuck'));
select t_check('Stop order locked after confirm', t_as(:DADM, format($$select dispatch_set_sequence(%L, array[%L,%L,%L]::uuid[])$$, :'trip', :'sc', :'sb', :'sa')) like 'Stop order can only change%');
select t_check('Confirmed trip cannot be edited', t_as(:DADM, format($$select dispatch_update(%L,null,'a0000000-0000-0000-0000-000000000001',null,null,null)$$, :'trip')) like 'A confirmed trip cannot be edited%');
select t_check('Stops cannot be added after confirm', t_as(:DADM, format($$select dispatch_add_stop(%L,null,'X',array[gen_random_uuid()],1)$$, :'trip')) like 'Stops can only be added%');

-- driver run
select t_check('Other driver cannot start it', t_as(:DRV2, format($$select dispatch_start(%L)$$, :'trip')) like 'Not your trip%');
select (t_as(:DRV, format($$select dispatch_start(%L)$$, :'trip'))) is null as ok_step \gset
select t_check('Driver starts the trip', :'ok_step'::boolean and (select status from dispatches where id=:'trip') = 'in_transit');
select t_check('Skip needs a reason', t_as(:DRV, format($$select dispatch_unload_stop(%L,true,null)$$, :'sb')) like 'Give a reason%');
select (t_val(:DRV, format($$select dispatch_unload_stop(%L)$$, :'sa'))) = 'in_transit' as ok_step \gset
select t_check('Unload stop A', :'ok_step'::boolean and (select count(*) from dispatch_boxes where stop_id = :'sa' and status='unloaded') = 3);
select t_check('Same stop twice refused', t_as(:DRV, format($$select dispatch_unload_stop(%L)$$, :'sa')) like 'This stop is already done%');
select t_check('Unloaded box cannot be moved', t_as(:ADM, format($$select dispatch_assign_box(%L,%L,'test')$$, :'ba1', :'b2')) like '%already been unloaded%');
select (t_val(:DRV, format($$select dispatch_unload_stop(%L)$$, :'sc'))) = 'in_transit' as ok_step \gset
select t_check('Out-of-order drop allowed and flagged', :'ok_step'::boolean and exists (select 1 from dispatch_activity_log where action='stop_unloaded' and details->>'shop'='SHOP C' and (details->>'out_of_order')::boolean));
select (t_val(:DRV, format($$select dispatch_unload_stop(%L,true,'Shop closed')$$, :'sb'))) = 'completed' as ok_step \gset
select t_check('Skipping the last stop completes the trip', :'ok_step'::boolean and (select status from dispatches where id = :'trip') = 'completed');

-- history & log
select t_check('Log is insert-only for users', t_as(:ADM, format($$delete from dispatch_activity_log where dispatch_id = %L$$, :'trip')) is not null
   or (select count(*) from dispatch_activity_log where dispatch_id = :'trip') > 0);
select t_check('Log has the full story', (select count(distinct action) from dispatch_activity_log where dispatch_id = :'trip') >= 10,
   (select string_agg(distinct action, ',') from dispatch_activity_log where dispatch_id = :'trip'));
select t_check('Trips cannot be deleted by users', t_as(:ADM, format($$delete from dispatches where id = %L$$, :'trip')) is not null
   or (select count(*) from dispatches where id = :'trip') = 1);
select t_check('Cancelling a completed trip refused', t_as(:ADM, format($$select dispatch_cancel(%L,'x')$$, :'trip')) like '%already closed%');

-- cancel frees the bills
select t_val(:ADM, $$select dispatch_create('2027-01-03','a0000000-0000-0000-0000-000000000002',null,null)$$) as trip3 \gset
select (t_as(:ADM, format($$select dispatch_add_stop(%L,null,'SHOP B',array['b0000000-0000-0000-0000-0000000000b1']::uuid[],5)$$, :'trip3'))) is null as ok_step \gset
select t_check('A skipped bill can go on the next trip', :'ok_step'::boolean);
select t_check('Bill of an unloaded stop is released too', (select count(*) from dispatch_deliveries where delivery_id='b0000000-0000-0000-0000-0000000000a1' and active) = 0);
select t_check('Cancel needs a reason', t_as(:ADM, format($$select dispatch_cancel(%L,'')$$, :'trip2')) like 'Give a reason%');
select (t_as(:ADM, format($$select dispatch_cancel(%L,'wrong van')$$, :'trip2'))) is null as ok_step \gset
select t_check('Cancel keeps the record and frees its bills', :'ok_step'::boolean and (select status from dispatches where id = :'trip2') = 'cancelled');
select t_val(:ADM, format($$select dispatch_confirm(%L)$$, :'trip3')) as c3 \gset
select t_check('5 boxes on a 4-box van: confirm refuses', :'c3' like '%More boxes than the vehicle can carry%' and :'c3' like '%Assign a driver%', :'c3');

select n, case when pass then 'PASS' else 'FAIL' end as result, name, coalesce(detail,'') from t_results order by n;
select count(*) filter (where pass) as passed, count(*) filter (where not pass) as failed from t_results;
