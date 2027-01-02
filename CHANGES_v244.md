# Alpha Flow v244 — Truck loading, Stage 2 (vehicles + trip building)

Delivery Admin → new "Trucks" tab. Other tabs unchanged.
- Vehicles: add / edit a vehicle (name, registration, linked delivery login,
  box limit), set its cargo grid (rows — A at the rear door —, slots per row,
  boxes per slot) with a live preview.
- Trips: list by date with progress; New trip (date, vehicle, driver login,
  driver's name).
- Trip screen: details (date, vehicle, driver, allow two shops per slot),
  capacity ring, cargo slot preview (cab left, rear door right), delivery order
  with ▲▼ reorder, "Nearest first", remove, "Add shops" (QC-verified bills not
  on another trip, grouped by shop, nearest first, boxes = QC cartons,
  editable), cancel trip with a reason, activity log.
- Loading the truck (diagram, LIFO plan, tick-off) is Stage 3.

Files: src/components/dispatch/DispatchTab.jsx (new), src/utils/dispatchApi.js
(new), src/pages/DeliveryAdminDashboard.jsx (one tab added),
sql/83_truck_dispatch.sql (adds dispatch_update; re-run is safe).

Deploy: run (or re-run) sql/83 — expect 7 | 14 | 0 — then deploy the app.
