# Alpha Flow v243 — Truck loading, Stage 1 (database foundation)

No screen changes. Only sql/83 needs to be run; deploying the app is optional
(it only adds an unused helper and the new build label).

sql/83_truck_dispatch.sql — adds only, changes nothing existing:
- Tables: vehicles, vehicle_slots, dispatches, dispatch_stops, dispatch_boxes,
  dispatch_deliveries, dispatch_activity_log.
- Functions: vehicle_set_grid, dispatch_create, dispatch_add_stop,
  dispatch_remove_stop, dispatch_set_sequence, dispatch_apply_plan,
  dispatch_assign_box, dispatch_mark_loaded, dispatch_confirm, dispatch_start,
  dispatch_unload_stop, dispatch_cancel (+ is_dispatch_admin).
- Rules: one slot per box, no duplicate box, a bill in one live trip, slot
  capacity, slot must belong to the trip's vehicle, only QC-verified bills,
  confirm refuses incomplete / over-capacity / LIFO-blocked plans, plan locked
  after confirm (admin change needs a reason), insert-only log, no deletes.
- Permissions: admin + delivery_admin plan; drivers see only their own
  confirmed trips and record unloading; everyone else sees nothing.
- Confirming a trip assigns its bills to the trip's driver (same fields as
  assigning a delivery today).
- Stops its work and changes nothing if the live schema differs.

Tests: tests/db/83_dispatch_setup.sql + 83_dispatch_scenarios.sql (57 checks),
tests/js/lifo_loading.test.mjs (10 checks). src/utils/lifoLoading.js is the
LIFO suggestion used from Stage 3 (not used by any screen yet).

Check after running: expect 7 | 13 | 0
