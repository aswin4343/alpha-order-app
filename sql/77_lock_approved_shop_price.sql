-- =============================================================================
-- 77_lock_approved_shop_price.sql                              (Alpha Flow v234)
--
-- BUSINESS RULE (from the business owner, 09/12/2026):
--   Once Admin approves a price for a shop + product, that shop's orders for
--   that product use that price — in every unit (Piece, Outer, Box) — until the
--   product's master price changes through an Excel upload. A sales rep cannot
--   pick another price; they can only REQUEST a new one, which goes to Admin.
--   If Admin approves the request, it becomes the shop's new locked price.
--
-- WHAT THIS CHANGES (requires migration 74; additive; safe to re-run):
--   1. One active approval per shop + product + price revision: approving a
--      new price retires (status 'revoked') the shop's previous one.
--      One-time cleanup applies the same rule to approvals already stored
--      (keeps the most recent per shop + product + revision).
--   2. order_items guard (sales reps only, when price approval is switched
--      on): if the shop has a locked price for the product, a line at any
--      other price — in any unit, above or below normal — is set to
--      'pending' so Admin decides. A line at the locked price passes.
--      Shops/products without a locked price keep the existing rules.
--   Billing / Admin edits are not affected (as before).
--
-- ROLLBACK: re-run the two trigger functions from 74_price_revisions_shop_approvals.sql
--           (approvals revoked by the cleanup stay revoked; they are kept for audit).
-- =============================================================================

begin;

do $$
begin
  if not exists (select 1 from information_schema.tables
                 where table_schema = 'public' and table_name = 'shop_price_approvals') then
    raise exception 'Migration 77 aborted — run migration 74 first. Nothing was changed.';
  end if;
end $$;

-- -----------------------------------------------------------------------------
-- 1a. One-time cleanup: keep only the most recent active approval per
--     shop + product + revision (older ones were superseded by later approvals).
-- -----------------------------------------------------------------------------
with ranked as (
  select id,
         row_number() over (partition by product_id, customer_id, price_revision_id
                            order by approved_at desc, id desc) as rn
  from public.shop_price_approvals
  where status = 'approved'
)
update public.shop_price_approvals a
   set status = 'revoked', revoked_at = now()
  from ranked r
 where a.id = r.id and r.rn > 1;

-- The locked price of a shop + product at the product's CURRENT revision.
create or replace function public.locked_shop_price(p_product_id text, p_customer_id uuid)
returns numeric
language sql
stable
security definer
set search_path = public
as $$
  select a.approved_price
  from public.shop_price_approvals a
  join public.products p on p.id = a.product_id
  where a.product_id        = p_product_id
    and a.customer_id       = p_customer_id
    and a.price_revision_id = p.current_price_revision_id
    and a.status            = 'approved'
  order by a.approved_at desc, a.id desc
  limit 1;
$$;
revoke all     on function public.locked_shop_price(text, uuid) from public;
grant  execute on function public.locked_shop_price(text, uuid) to authenticated;

-- -----------------------------------------------------------------------------
-- 1b. Recording an approval retires the shop's previous price for that product.
-- -----------------------------------------------------------------------------
create or replace function public.trg_order_items_record_approval()
returns trigger
language plpgsql
security definer
set search_path = public
as $$
declare
  v_customer uuid;
  v_rev_no   integer;
  v_price    numeric;
begin
  if NEW.approval_status = 'approved' and OLD.approval_status is distinct from 'approved' then
    if NEW.product_id is null or NEW.price_revision_id is null then return null; end if;

    select o.customer_id into v_customer from public.orders o where o.id = NEW.order_id;
    if v_customer is null then return null; end if;

    select revision_number into v_rev_no
    from public.product_price_revisions where id = NEW.price_revision_id;
    if v_rev_no is null then return null; end if;

    v_price := round(coalesce(NEW.approved_price, NEW.unit_price)::numeric, 2);
    if v_price is null then return null; end if;

    insert into public.shop_price_approvals
      (product_id, product_name, customer_id, price_revision_id, revision_number,
       approved_price, requested_price, status, source_order_id, source_order_item_id,
       approved_by, approved_by_name, approved_at)
    values
      (NEW.product_id, NEW.product_name, v_customer, NEW.price_revision_id, v_rev_no,
       v_price, round(NEW.unit_price::numeric, 2), 'approved', NEW.order_id::text, NEW.id::text,
       auth.uid(), NEW.approved_by::text, now())
    on conflict (product_id, customer_id, price_revision_id, approved_price) do update
      set status           = 'approved',
          revoked_at       = null,
          approved_by      = excluded.approved_by,
          approved_by_name = excluded.approved_by_name,
          approved_at      = excluded.approved_at,
          source_order_id      = excluded.source_order_id,
          source_order_item_id = excluded.source_order_item_id;

    -- v234: one active price per shop + product + revision — the new approval
    -- replaces the previous one.
    update public.shop_price_approvals
       set status = 'revoked', revoked_at = now()
     where product_id = NEW.product_id
       and customer_id = v_customer
       and price_revision_id = NEW.price_revision_id
       and status = 'approved'
       and approved_price <> v_price;

  elsif OLD.approval_status = 'approved' and NEW.approval_status = 'rejected' then
    update public.shop_price_approvals
       set status = 'revoked', revoked_at = now()
     where source_order_item_id = NEW.id::text and status = 'approved';
  end if;
  return null;
end;
$$;

-- -----------------------------------------------------------------------------
-- 2. order_items guard with the lock rule.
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
  if TG_OP = 'UPDATE'
     and NEW.unit_price   is not distinct from OLD.unit_price
     and NEW.product_name is not distinct from OLD.product_name
     and NEW.product_id   is not distinct from OLD.product_id then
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
  if NEW.approval_status in ('pending', 'rejected') then return NEW; end if;

  select o.customer_id into v_customer from public.orders o where o.id = NEW.order_id;
  v_price := round(NEW.unit_price::numeric, 2);

  -- v234 LOCK: the shop has an Admin-approved price for this product at the
  -- current master price revision → only that price passes, in every unit.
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

commit;

notify pgrst, 'reload schema';

-- Read-only summary: how many shops now have a locked price, per product revision.
select count(*) as active_locked_prices,
       count(distinct customer_id) as shops_with_locked_prices
from public.shop_price_approvals a
join public.products p on p.id = a.product_id and p.current_price_revision_id = a.price_revision_id
where a.status = 'approved';
