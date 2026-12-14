-- =============================================================================
-- 76_fix_approval_history.sql                                  (Alpha Flow v232)
--
-- PROBLEM: since v227 (19/11/2026) no approval was written to Approval History.
--   v227 started saving the product on each order line, so the app began
--   sending approved_price_version with every approval history row. The live
--   price_approval_history table has no such column, so the database rejected
--   every approval row, and the app ignored the error. Rejections (which do not
--   send that field) kept working. Whole-bill approvals never wrote per-product
--   rows at all (design gap, also fixed in v232).
--
-- THIS SCRIPT (additive, one transaction, safe to re-run):
--   1. Adds price_approval_history.approved_price_version if it is missing.
--   2. Restores the missing history: one 'approved' row for every approved
--      order line that has no history row (built from order_items + orders),
--      and updates a line's older 'rejected' row when it was later approved.
--   3. Restored rows get decided_at = the approval time the app saved on the
--      order line, or — for old lines approved before that was saved — the
--      bill's approval time (orders.bill_approved_at). Lines with neither are
--      skipped (decided_at is required and no time is invented); the script
--      reports how many. approved_at = NULL ("—"): the server-side approval
--      time was never recorded for these rows (rule from migration 75).
--   Nothing is deleted; existing history rows are only updated in case 2.
-- =============================================================================

begin;

do $$
declare v_missing text;
begin
  select string_agg(v.t || '.' || v.c, ', ') into v_missing
  from (values
    ('price_approval_history','order_item_id'), ('price_approval_history','decision'),
    ('price_approval_history','decided_at'), ('price_approval_history','approved_at'),
    ('order_items','approval_status'), ('order_items','approved_at'), ('order_items','approved_by'),
    ('order_items','approved_by_id'), ('order_items','approved_price'), ('order_items','normal_price'),
    ('order_items','price_type'), ('order_items','unit'),
    ('order_items','approval_reason_type'), ('order_items','approval_competitor_name'),
    ('order_items','approval_other_reason'), ('order_items','approved_price_version'),
    ('orders','sales_rep_id'), ('orders','shop_name'), ('orders','route'), ('orders','order_date'),
    ('orders','bill_approved_at')
  ) as v(t, c)
  where not exists (select 1 from information_schema.columns
                    where table_schema='public' and table_name=v.t and column_name=v.c);
  if v_missing is not null then
    raise exception 'Migration 76 aborted — missing columns: %. Nothing was changed. (Migration 75 must be run first.)', v_missing;
  end if;
end $$;

-- 1. The missing column (this is the bug)
do $$
begin
  if exists (select 1 from information_schema.columns where table_schema='public'
             and table_name='price_approval_history' and column_name='approved_price_version') then
    raise notice 'approved_price_version already exists (added earlier, or this script was run before) — history check continues below.';
  else
    alter table public.price_approval_history add column approved_price_version numeric;
    raise notice 'CONFIRMED: approved_price_version was missing — added. This is what blocked every approval row.';
  end if;
end $$;

-- Restored rows must not be stamped with "now" as their Approved At.
alter table public.price_approval_history disable trigger price_approval_history_approved_at;

-- 2a. A line rejected earlier and approved later: bring its row up to date.
update public.price_approval_history h
     set decision        = 'approved',
         decided_by      = oi.approved_by,
         decided_by_id   = oi.approved_by_id,
         decided_at      = coalesce(oi.approved_at, o.bill_approved_at),
         approved_price  = coalesce(oi.approved_price, oi.unit_price),
         approved_price_version = oi.approved_price_version,
         reason_type     = oi.approval_reason_type,
         competitor_name = oi.approval_competitor_name,
         other_reason    = oi.approval_other_reason,
         approved_at     = null
    from public.order_items oi
    join public.orders o on o.id = oi.order_id
   where h.order_item_id = oi.id
     and oi.approval_status = 'approved'
     and coalesce(oi.approved_at, o.bill_approved_at) is not null
     and h.decision is distinct from 'approved'
     and (h.decided_at is null or coalesce(oi.approved_at, o.bill_approved_at) > h.decided_at);

-- 2b. Approved lines with no history row at all.
insert into public.price_approval_history
  (order_item_id, order_id, product_name, shop_name, route, sales_rep_name,
   normal_price, requested_price, qty, unit, price_type, order_date,
   decision, decided_by, decided_by_id, decided_at,
   reason_type, competitor_name, other_reason,
   approved_price, approved_price_version, approved_at)
select oi.id, oi.order_id, oi.product_name, o.shop_name, o.route, p.full_name,
       oi.normal_price, oi.unit_price, oi.qty, oi.unit, oi.price_type, o.order_date,
       'approved', oi.approved_by, oi.approved_by_id, coalesce(oi.approved_at, o.bill_approved_at),
       oi.approval_reason_type, oi.approval_competitor_name, oi.approval_other_reason,
       coalesce(oi.approved_price, oi.unit_price), oi.approved_price_version, null
from public.order_items oi
join public.orders o on o.id = oi.order_id
left join public.profiles p on p.id = o.sales_rep_id
where oi.approval_status = 'approved'
  and coalesce(oi.approved_at, o.bill_approved_at) is not null
  and not exists (select 1 from public.price_approval_history h where h.order_item_id = oi.id);

-- Report lines that could not be restored (no approval time recorded anywhere).
do $$
declare v_skipped integer;
begin
  select count(*) into v_skipped
  from public.order_items oi join public.orders o on o.id = oi.order_id
  where oi.approval_status = 'approved'
    and oi.approved_at is null and o.bill_approved_at is null
    and not exists (select 1 from public.price_approval_history h where h.order_item_id = oi.id);
  raise notice '% approved line(s) skipped: no approval time recorded anywhere (old data).', v_skipped;
end $$;

alter table public.price_approval_history enable trigger price_approval_history_approved_at;

commit;

notify pgrst, 'reload schema';

-- Result check (read-only): approval rows now in history per day, last 21 days.
select (decided_at at time zone 'Asia/Kolkata')::date as day, count(*) as approval_rows
from public.price_approval_history
where decision = 'approved' and decided_at > now() - interval '21 days'
group by 1 order by 1 desc;
