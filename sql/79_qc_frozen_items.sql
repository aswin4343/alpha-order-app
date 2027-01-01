-- =============================================================================
-- 79_qc_frozen_items.sql                                       (Alpha Flow v238)
--
-- QC "Frozen" products: QC can mark a product on a bill as Frozen (kept in the
-- cold storage / Warehouse 2). The bill stays In Progress until QC verifies the
-- frozen product has been added; the QC dashboard prints one Frozen Pick List
-- of every frozen product still waiting to be picked.
--
-- Adds ONE column to delivery_items. Nothing else changes. Safe to re-run.
-- Rollback: alter table public.delivery_items drop column if exists qc_frozen;
-- =============================================================================

alter table public.delivery_items
  add column if not exists qc_frozen boolean not null default false;

-- Speeds up the Frozen Pick List (only frozen rows are indexed).
create index if not exists delivery_items_qc_frozen_idx
  on public.delivery_items (delivery_id)
  where qc_frozen;

notify pgrst, 'reload schema';

-- Check: expect 1
select count(*) as qc_frozen_column
from information_schema.columns
where table_schema = 'public' and table_name = 'delivery_items' and column_name = 'qc_frozen';
