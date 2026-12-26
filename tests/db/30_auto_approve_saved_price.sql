-- Migration 78 scenarios (run after 74, 77, 78 on a fresh mirror)
\set ON_ERROR_STOP 1
\set QUIET 1
\pset footer off
\set admin '00000000-0000-0000-0000-00000000000a'
\set rep1  '00000000-0000-0000-0000-0000000000e1'
\set bill  '00000000-0000-0000-0000-0000000000b1'

create table if not exists test_results (n serial, name text, pass boolean, detail text);
truncate test_results restart identity;
grant all on test_results to authenticated; grant usage on sequence test_results_n_seq to authenticated;
create or replace function t_check(p_name text, p_pass boolean, p_detail text default null) returns void
language sql as $$ insert into test_results(name, pass, detail) values (p_name, coalesce(p_pass,false), p_detail) $$;

insert into profiles values (:'admin','Admin','admin',null),(:'rep1','Rep','salesperson','R1'),(:'bill','Bill','billing_team',null);
insert into customers (id, shop_name, route, ledger_category) values
  ('aaaaaaaa-0000-0000-0000-00000000000a','ROYAL','R1','RETAIL'),
  ('bbbbbbbb-0000-0000-0000-00000000000b','OTHER','R1','RETAIL');
\set shop  '''aaaaaaaa-0000-0000-0000-00000000000a'''
\set other '''bbbbbbbb-0000-0000-0000-00000000000b'''
insert into products (id, name, retail, wholesale, mrp, sort_order) values
  ('pH','HUNGRITOS', 348.99, 330, 520, 1), ('pS','SHOESTRING', 348.01, 330, 520, 2), ('pN','NORMAL ITEM', 50, 45, 60, 3);

-- helper: one order with given lines, as the current user, like the app does
-- (order row first, then all lines in ONE insert, then optional "hide" flip)
create or replace function t_place(p_customer uuid, p_shop text, p_hide boolean, p_lines jsonb, p_date date default current_date)
returns uuid language plpgsql as $$
declare o uuid;
begin
  insert into orders (customer_id, shop_name, sales_rep_id, order_date, billing_status, bill_approval_required, bill_approval_status)
  values (p_customer, p_shop, auth.uid(), p_date,
          case when p_hide then 'pending_approval' else 'pending' end, p_hide, case when p_hide then 'pending' end)
  returning id into o;
  insert into order_items (order_id, product_name, qty, unit_price, entered_unit, unit, approval_status)
  select o, l->>'p', 1, (l->>'price')::numeric, coalesce(l->>'unit','Piece'), coalesce(l->>'unit','Piece'), l->>'st'
  from jsonb_array_elements(p_lines) l;
  if p_hide then   -- the app's follow-up flip of the shop's orders for that date
    update orders set billing_status='pending_approval', bill_approval_required=true, bill_approval_status='pending'
     where shop_name = p_shop and order_date = p_date and hidden = false and billing_status <> 'verified';
  end if;
  return o;
end $$;
grant execute on function t_place(uuid,text,boolean,jsonb,date) to authenticated;
create or replace function t_st(p_order uuid, p_prod text) returns text language sql as
$$ select coalesce(approval_status,'') from order_items where order_id=p_order and product_name=p_prod $$;
create or replace function t_bs(p_order uuid) returns text language sql as
$$ select billing_status from orders where id=p_order $$;

-- Day 1: rep asks ₹275 for Hungritos, Admin approves (saved approval/lock).
select set_config('request.jwt.claim.sub', :'rep1', false); set role authenticated;
select t_place(:shop, 'ROYAL', true, '[{"p":"HUNGRITOS","price":275,"st":"pending"}]', current_date - 7) as d1 \gset
reset role;
select t_check('Day 1: first ₹275 request goes to Admin', t_st(:'d1','HUNGRITOS')='pending' and t_bs(:'d1')='pending_approval');
select set_config('request.jwt.claim.sub', :'admin', false); set role authenticated;
update order_items set approval_status='approved', approved_by='Admin', approved_at=now() where order_id=:'d1';
update orders set billing_status='pending', bill_approval_status='approved' where id=:'d1';
reset role;
select t_check('Day 1: approval saved', public.locked_shop_price('pH', :shop) = 275);

-- Day 2: OLD phone sends ₹275 as pending + hides the bill (exactly what happened).
select set_config('request.jwt.claim.sub', :'rep1', false); set role authenticated;
select t_place(:shop, 'ROYAL', true, '[{"p":"HUNGRITOS","price":275,"st":"pending"}]') as d2 \gset
reset role;
select t_check('Day 2: same ₹275 auto-approved by the database', t_st(:'d2','HUNGRITOS')='approved');
select t_check('Day 2: marked as automatic', (select approved_by='Auto: saved shop price' and approved_price=275 and approved_at is not null from order_items where order_id=:'d2'));
select t_check('Day 2: bill NOT hidden from Billing', t_bs(:'d2')='pending', t_bs(:'d2'));
select t_check('Day 2: bill marked approved', (select bill_approval_status='approved' and bill_approved_at is not null and bill_approval_required=false from orders where id=:'d2'));
select t_check('Day 2: approval still the single active one', (select count(*)=1 from shop_price_approvals where customer_id=:shop and status='approved'));

-- Day 2b: phone sends ₹275 WITHOUT pending (new app) → passes, unchanged.
select set_config('request.jwt.claim.sub', :'rep1', false); set role authenticated;
select t_place(:shop, 'ROYAL', false, '[{"p":"HUNGRITOS","price":275}]', current_date + 1) as d2b \gset
reset role;
select t_check('New app at ₹275 → no approval needed', t_st(:'d2b','HUNGRITOS')='' and t_bs(:'d2b')='pending');

-- Box unit at the saved price (lock covers all units)
select set_config('request.jwt.claim.sub', :'rep1', false); set role authenticated;
select t_place(:shop, 'ROYAL', true, '[{"p":"HUNGRITOS","price":275,"st":"pending","unit":"Box"}]', current_date + 2) as dbox \gset
reset role;
select t_check('Box unit at saved ₹275 → auto-approved', t_st(:'dbox','HUNGRITOS')='approved' and t_bs(:'dbox')='pending');

-- Different price for a locked product still goes to Admin (lock rule kept)
select set_config('request.jwt.claim.sub', :'rep1', false); set role authenticated;
select t_place(:shop, 'ROYAL', true, '[{"p":"HUNGRITOS","price":348.99}]', current_date + 3) as d3 \gset
select t_place(:shop, 'ROYAL', true, '[{"p":"HUNGRITOS","price":280,"st":"pending"}]', current_date + 4) as d4 \gset
reset role;
select t_check('Old phone at normal ₹348.99 on locked product → Admin (unchanged)', t_st(:'d3','HUNGRITOS')='pending' and t_bs(:'d3')='pending_approval');
select t_check('Request ₹280 on locked ₹275 → Admin, bill hidden', t_st(:'d4','HUNGRITOS')='pending' and t_bs(:'d4')='pending_approval');

-- Mixed order: one line auto-approved, one genuinely pending → bill stays hidden
select set_config('request.jwt.claim.sub', :'rep1', false); set role authenticated;
select t_place(:shop, 'ROYAL', true, '[{"p":"HUNGRITOS","price":275,"st":"pending"},{"p":"SHOESTRING","price":275,"st":"pending"}]', current_date + 5) as d5 \gset
reset role;
select t_check('Mixed: saved-price line auto-approved', t_st(:'d5','HUNGRITOS')='approved');
select t_check('Mixed: Shoestring (never approved) still pending', t_st(:'d5','SHOESTRING')='pending');
select t_check('Mixed: bill stays hidden until Admin decides', t_bs(:'d5')='pending_approval');

-- Add-on scenario: parent order in Billing, add-on with a real request → parent hidden (unchanged)
select set_config('request.jwt.claim.sub', :'rep1', false); set role authenticated;
select t_place(:shop, 'ROYAL', false, '[{"p":"NORMAL ITEM","price":50}]', current_date + 6) as par \gset
select t_place(:shop, 'ROYAL', true, '[{"p":"SHOESTRING","price":270,"st":"pending"}]', current_date + 6) as addon \gset
reset role;
select t_check('Add-on with real request hides the parent too (unchanged)', t_bs(:'par')='pending_approval' and t_bs(:'addon')='pending_approval');

-- Add-on scenario with only the saved price → parent stays in Billing
select set_config('request.jwt.claim.sub', :'rep1', false); set role authenticated;
select t_place(:shop, 'ROYAL', false, '[{"p":"NORMAL ITEM","price":50}]', current_date + 7) as par2 \gset
select t_place(:shop, 'ROYAL', true, '[{"p":"HUNGRITOS","price":275,"st":"pending"}]', current_date + 7) as addon2 \gset
reset role;
select t_check('Add-on at saved price: parent stays in Billing', t_bs(:'par2')='pending' and t_bs(:'addon2')='pending');

-- Other shop has no approval → still goes to Admin
select set_config('request.jwt.claim.sub', :'rep1', false); set role authenticated;
select t_place(:other, 'OTHER', true, '[{"p":"HUNGRITOS","price":275,"st":"pending"}]', current_date) as d6 \gset
reset role;
select t_check('Other shop ₹275 (no approval) → Admin', t_st(:'d6','HUNGRITOS')='pending' and t_bs(:'d6')='pending_approval');

-- Edited order re-sends pending at the saved price (update path)
select set_config('request.jwt.claim.sub', :'rep1', false); set role authenticated;
select t_place(:shop, 'ROYAL', false, '[{"p":"HUNGRITOS","price":275}]', current_date + 8) as d7 \gset
update order_items set approval_status='pending' where order_id=:'d7';
update orders set billing_status='pending_approval', bill_approval_required=true, bill_approval_status='pending' where id=:'d7';
reset role;
select t_check('Edit re-sends pending at saved price → auto-approved', t_st(:'d7','HUNGRITOS')='approved');
select t_check('Edit: hide request ignored, bill stays in Billing', t_bs(:'d7')='pending');

-- Resubmit of a rejected request at a different price → still Admin
select set_config('request.jwt.claim.sub', :'admin', false); set role authenticated;
update order_items set approval_status='rejected' where order_id=:'d4';
reset role;
select set_config('request.jwt.claim.sub', :'rep1', false); set role authenticated;
update order_items set approval_status='pending' where order_id=:'d4';
reset role;
select t_check('Resubmitted ₹280 request → still pending for Admin', t_st(:'d4','HUNGRITOS')='pending');

-- Rejected lines are never touched
select set_config('request.jwt.claim.sub', :'rep1', false); set role authenticated;
select t_place(:shop, 'ROYAL', false, '[{"p":"HUNGRITOS","price":275,"st":"rejected"}]', current_date + 9) as d8 \gset
reset role;
select t_check('A line sent as rejected stays rejected', t_st(:'d8','HUNGRITOS')='rejected');

-- Bill-level rejection: Admin rejects whole bill → stays hidden (not overridden)
select set_config('request.jwt.claim.sub', :'rep1', false); set role authenticated;
select t_place(:shop, 'ROYAL', false, '[{"p":"NORMAL ITEM","price":50}]', current_date + 10) as d9 \gset
reset role;
update orders set billing_status='pending_approval', bill_approval_status='rejected' where id=:'d9';
select t_check('Bill-level rejection is not overridden', t_bs(:'d9')='pending_approval');

-- Billing team / Admin edits not affected
select set_config('request.jwt.claim.sub', :'bill', false); set role authenticated;
update order_items set unit_price=200, approval_status='pending' where order_id=:'d2b';
reset role;
select t_check('Billing-team edit not auto-approved or re-gated', t_st(:'d2b','HUNGRITOS')='pending');

-- Approval switched OFF → no server gating, nothing auto-changed
update app_settings set price_approval_enabled=false where id=1;
select set_config('request.jwt.claim.sub', :'rep1', false); set role authenticated;
select t_place(:shop, 'ROYAL', false, '[{"p":"HUNGRITOS","price":275,"st":"pending"}]', current_date + 11) as d10 \gset
reset role;
update app_settings set price_approval_enabled=true where id=1;
select t_check('Approval OFF: line left as the app sent it', t_st(:'d10','HUNGRITOS')='pending');

-- After an Excel price change, the old ₹275 is no longer auto-approved
select set_config('request.jwt.claim.sub', :'admin', false); set role authenticated;
select import_products_catalogue('merge', '[{"id":"pH","name":"HUNGRITOS","retail":360,"wholesale":340}]'::jsonb, 'new.xlsx') is not null as ok \gset
reset role;
select set_config('request.jwt.claim.sub', :'rep1', false); set role authenticated;
select t_place(:shop, 'ROYAL', true, '[{"p":"HUNGRITOS","price":275,"st":"pending"}]', current_date + 12) as d11 \gset
reset role;
select t_check('After Excel price change: ₹275 goes to Admin again', t_st(:'d11','HUNGRITOS')='pending' and t_bs(:'d11')='pending_approval');

select n, case when pass then 'PASS' else 'FAIL' end as result, name, detail from test_results order by n;
select count(*) filter (where pass) as passed, count(*) filter (where not pass) as failed from test_results;
