-- New shops added in November 2026 (India time), with mobile number and area. Read-only.
-- Mobile and area come from the shop's first order: the app keeps them there
-- (for Billing), not on the customer record.
select
  row_number() over (order by c.created_at)                                     as "SL",
  to_char(c.created_at at time zone 'Asia/Kolkata', 'DD/MM/YYYY HH12:MI AM')    as "Added On",
  c.shop_name                                                                   as "Shop Name",
  coalesce(intro.intro_phone, '')                                               as "Mobile Number",
  coalesce(intro.intro_area, '')                                                as "Area / Address",
  c.route                                                                       as "Route",
  coalesce(c.ledger_category, c.category, '')                                   as "Customer Type",
  coalesce(p.full_name, '—')                                                    as "Added By",
  case when c.is_rep_created then 'Sales Rep' else 'Admin / Import / First order' end as "Source",
  case when c.is_active is false then 'Inactive' else 'Active' end              as "Status",
  (select count(*) from orders o where o.customer_id = c.id and o.hidden is not true)        as "Orders So Far",
  (select to_char(min(o.order_date), 'DD/MM/YYYY') from orders o
    where o.customer_id = c.id and o.hidden is not true)                        as "First Order Date"
from customers c
left join profiles p on p.id = c.created_by
left join lateral (
  select o.intro_phone, o.intro_area
  from orders o
  where o.customer_id = c.id
    and (nullif(btrim(o.intro_phone), '') is not null or nullif(btrim(o.intro_area), '') is not null)
  order by o.created_at
  limit 1
) intro on true
where c.created_at >= '2026-11-01 00:00:00+05:30'
  and c.created_at <  '2026-12-01 00:00:00+05:30'
order by c.created_at;
