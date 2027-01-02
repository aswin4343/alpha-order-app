create schema if not exists auth;
create or replace function auth.uid() returns uuid language sql stable as $$ select nullif(current_setting('request.jwt.claim.sub', true),'')::uuid $$;
grant usage on schema auth to authenticated;
create table profiles (id uuid primary key, full_name text, role text);
create table customers (id uuid primary key, shop_name text);
create table deliveries (id uuid primary key default gen_random_uuid(), shop_name text, status text default 'pending', qc_status text default 'qc_verified', assigned_to uuid, assigned_at timestamptz, updated_at timestamptz);
grant all on profiles, customers, deliveries to authenticated;
insert into profiles values ('00000000-0000-0000-0000-00000000000a','Admin','admin'),('00000000-0000-0000-0000-0000000000da','Delivery Admin','delivery_admin'),
 ('00000000-0000-0000-0000-0000000000d1','Vehicle 1','delivery_rep'),('00000000-0000-0000-0000-0000000000d2','Vehicle 2','delivery_rep'),('00000000-0000-0000-0000-0000000000e1','Siyad','salesperson');
insert into customers values ('c0000000-0000-0000-0000-00000000000a','SHOP A'),('c0000000-0000-0000-0000-00000000000b','SHOP B'),('c0000000-0000-0000-0000-00000000000c','SHOP C');
insert into deliveries (id, shop_name) values ('b0000000-0000-0000-0000-0000000000a1','SHOP A'),('b0000000-0000-0000-0000-0000000000a2','SHOP A'),('b0000000-0000-0000-0000-0000000000b1','SHOP B'),('b0000000-0000-0000-0000-0000000000c1','SHOP C');
insert into deliveries (id, shop_name, qc_status) values ('b0000000-0000-0000-0000-0000000000f1','SHOP F','qc_pending');
