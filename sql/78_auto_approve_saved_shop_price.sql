-- =============================================================================
-- 78_auto_approve_saved_shop_price.sql                         (Alpha Flow v235)
--
-- PROBLEM (found 21/12/2026, Royal Club House → FRIES HUNGRITOS 6MM):
--   Admin approved ₹275 on 19/11 and the approval was saved, but on 20/11,
--   30/11, 07/12 and 14/12 the same shop + product + unit + ₹275 went to Admin
--   again. The rep's phone decides whether a line "needs approval", and the
--   database kept whatever the phone sent. A phone running an old copy of the
--   app never used the saved approval.
--
-- WHAT THIS CHANGES (requires migrations 74 and 77; safe to re-run):
--   1. order_items guard (sales reps): a line sent as 'pending' at EXACTLY the
--      shop's saved (locked) price for that product is approved automatically
--      (approved_by = 'Auto: saved shop price'). Works for every app version,
--      for new orders and for edited / re-sent lines.
--      Lines at any other price still go to Admin, exactly as in migration 77.
--   2. An order is no longer hidden from Billing ("pending_approval") when, after
--      that, nothing is actually waiting for Admin for that shop on that date:
--        • after the lines are saved, such an order is released to Billing;
--        • a later "hide for approval" update is ignored while nothing is pending.
--      Orders that really have a line waiting for Admin behave exactly as before.
--   Admin decisions, Billing edits and the approval toggle are unchanged.
--
-- ROLLBACK: re-run 77_lock_approved_shop_price.sql, then:
--   drop trigger if exists order_items_release_auto_approved on public.order_items;
--   drop trigger if exists orders_keep_visible_when_nothing_pending on public.orders;
-- =============================================================================

begin;

do $$
begin
  if to_regprocedure('public.locked_shop_price(text,uuid)') is null then
    raise exception 'Migration 78 aborted — run migration 77 first. Nothing was changed.';
  end if;
  if not exists (select 1 from information_schema.columns
                 where table_schema = 'public' and table_name = 'orders'
                   and column_name = 'bill_approved_at') then
    raise exception 'Migration 78 aborted — orders.bill_approved_at is missing. Nothing was changed.';
  end if;
end $$;

-- -----------------------------------------------------------------------------
-- 1. Guard: auto-approve a line at the shop's saved price.
--    Identical to migration 77 except the block marked "v235".
-- -----------------------------------------------------------------------------
create or replace function public.trg_order_items_price_guard()
returns trigger
language plpgsql
security definer
set search_path = public
as $$
declare
  v_prod     public.products%rowtype;
  v_customer uuid;
  v_ledger   text;
  v_enabled  boolean;
  v_role     text;
  v_floor    numeric;
  v_price    numeric;
  v_locked   numeric;
begin
  -- Unchanged price/product → nothing to check, EXCEPT (v235) when the line is
  -- being sent to Admin again (e.g. an edited order re-sends 'pending').
  if TG_OP = 'UPDATE'
     and NEW.unit_price   is not distinct from OLD.unit_price
     and NEW.product_name is not distinct from OLD.product_name
     and NEW.product_id   is not distinct from OLD.product_id
     and not (NEW.approval_status = 'pending'
              and OLD.approval_status is distinct from 'pending') then
    return NEW;
  end if;

  select * into v_prod
  from public.products
  where upper(btrim(name)) = upper(btrim(NEW.product_name))
  order by id
  limit 1;
  if not found and NEW.product_id is not null then
    select * into v_prod from public.products where id = NEW.product_id;
  end if;
  if v_prod.id is null then
    NEW.product_id := null;
    return NEW;
  end if;
  NEW.product_id := v_prod.id;

  NEW.price_revision_id      := v_prod.current_price_revision_id;
  NEW.approved_price_version := v_prod.price_version;

  select role into v_role from public.profiles where id = auth.uid();
  if coalesce(v_role, '') <> 'salesperson' then return NEW; end if;

  select price_approval_enabled into v_enabled from public.app_settings where id = 1;
  if v_enabled is false then return NEW; end if;

  if NEW.unit_price is null or coalesce(NEW.removed, false) then return NEW; end if;
  if NEW.approval_status = 'rejected' then return NEW; end if;

  select o.customer_id into v_customer from public.orders o where o.id = NEW.order_id;
  v_price := round(NEW.unit_price::numeric, 2);

  -- v235: the phone asked for approval, but this shop already has exactly this
  -- price approved for this product (current master price) → approve it now.
  if NEW.approval_status = 'pending' then
    if v_customer is not null then
      v_locked := public.locked_shop_price(NEW.product_id, v_customer);
      if v_locked is not null and v_price = v_locked then
        NEW.approval_status := 'approved';
        NEW.approved_price  := v_locked;
        NEW.approved_by     := 'Auto: saved shop price';
        NEW.approved_by_id  := null;
        NEW.approved_at     := now();
        return NEW;
      end if;
    end if;
    return NEW;     -- a genuine request: Admin decides (unchanged)
  end if;

  -- v234 LOCK (unchanged from migration 77).
  if v_customer is not null then
    v_locked := public.locked_shop_price(NEW.product_id, v_customer);
    if v_locked is not null then
      if v_price = v_locked then
        return NEW;
      end if;
      NEW.approval_status  := 'pending';
      NEW.is_special_price := true;
      return NEW;
    end if;
    select c.ledger_category into v_ledger from public.customers c where c.id = v_customer;
  end if;

  -- No locked price: the existing rules (unchanged from migration 74).
  if upper(btrim(coalesce(v_ledger, ''))) = 'WHOLESALE-CUSTOMER' then
    v_floor := coalesce(v_prod.wholesale, v_prod.retail, v_prod.mrp);
  else
    v_floor := coalesce(v_prod.retail, v_prod.wholesale, v_prod.mrp);
  end if;
  v_floor := round(v_floor::numeric, 2);

  if v_floor is null or v_price >= v_floor then return NEW; end if;

  if upper(coalesce(NEW.entered_unit, '')) = 'BOX'
     and v_prod.wholesale is not null
     and v_price >= round(v_prod.wholesale::numeric, 2) then
    return NEW;
  end if;

  if v_customer is not null
     and public.has_valid_shop_price_approval(NEW.product_id, v_customer, v_price) then
    return NEW;
  end if;

  NEW.approval_status  := 'pending';
  NEW.is_special_price := true;
  return NEW;
end;
$$;

-- -----------------------------------------------------------------------------
-- 2. Is anything really waiting for Admin for this shop on this date?
--    (Same scope the app uses when it hides a shop's orders for approval.)
-- -----------------------------------------------------------------------------
create or replace function public.shop_day_has_pending_approval(p_shop text, p_date date)
returns boolean
language sql
stable
security definer
set search_path = public
as $$
  select exists (
    select 1
    from public.order_items i
    join public.orders o on o.id = i.order_id
    where o.shop_name = p_shop
      and o.order_date is not distinct from p_date
      and coalesce(o.hidden, false) = false
      and coalesce(o.billing_status, '') <> 'verified'
      and i.approval_status = 'pending'
      and coalesce(i.removed, false) = false
  );
$$;
revoke all on function public.shop_day_has_pending_approval(text, date) from public;

-- 2a. After lines are saved: an order hidden for approval whose new lines were
--     auto-approved, with nothing else pending, goes to Billing.
create or replace function public.trg_order_items_release_auto_approved()
returns trigger
language plpgsql
security definer
set search_path = public
as $$
begin
  update public.orders o
     set billing_status         = 'pending',
         bill_approval_status   = 'approved',
         bill_approval_required = false,
         bill_approved_at       = now()
   where o.id in (select distinct n.order_id from new_rows n
                  where n.approval_status = 'approved'
                    and n.approved_by = 'Auto: saved shop price')
     and o.billing_status = 'pending_approval'
     and coalesce(o.bill_approval_status, '') <> 'rejected'
     and not public.shop_day_has_pending_approval(o.shop_name, o.order_date);
  return null;
end;
$$;

drop trigger if exists order_items_release_auto_approved on public.order_items;
create trigger order_items_release_auto_approved
  after insert on public.order_items
  referencing new table as new_rows
  for each statement execute function public.trg_order_items_release_auto_approved();

-- 2b. A request to hide an order for approval is ignored while nothing for that
--     shop + date is waiting for Admin (the app sends this after saving).
create or replace function public.trg_orders_keep_visible_when_nothing_pending()
returns trigger
language plpgsql
security definer
set search_path = public
as $$
begin
  if NEW.billing_status = 'pending_approval'
     and OLD.billing_status is distinct from 'pending_approval'
     and coalesce(NEW.bill_approval_status, '') <> 'rejected'
     and not public.shop_day_has_pending_approval(NEW.shop_name, NEW.order_date) then
    NEW.billing_status         := OLD.billing_status;
    NEW.bill_approval_status   := OLD.bill_approval_status;
    NEW.bill_approval_required := OLD.bill_approval_required;
  end if;
  return NEW;
end;
$$;

drop trigger if exists orders_keep_visible_when_nothing_pending on public.orders;
create trigger orders_keep_visible_when_nothing_pending
  before update of billing_status on public.orders
  for each row execute function public.trg_orders_keep_visible_when_nothing_pending();

commit;

notify pgrst, 'reload schema';

-- Read-only check: the three pieces are installed (expect 1 / 1 / 1).
select
  (select count(*) from pg_trigger where tgname = 'order_items_price_guard')                  as guard_trigger,
  (select count(*) from pg_trigger where tgname = 'order_items_release_auto_approved')        as release_trigger,
  (select count(*) from pg_trigger where tgname = 'orders_keep_visible_when_nothing_pending') as orders_trigger;
