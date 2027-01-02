# Alpha Flow v245 — Truck loading, Stage 3 (slot allocation + loading)

Delivery Admin → Trucks → a trip: new "Truck loading" panel. No SQL needed
(uses the functions already installed by sql/83).
- Truck drawing (original SVG, full width): realistic cab, cargo box, chassis, twin rear wheels; cab left, rear door right, slots A1… (row A at the door), each
  showing its shops (colour per delivery position), boxes used / capacity.
- Allocate: tap boxes (or "All unplaced" for a shop) under "Boxes by shop",
  then tap a slot → they go there. A full slot refuses extra boxes (the
  database checks it). Tap a slot with nothing selected to see its boxes,
  tick them loaded or take them out.
- "✨ Suggest LIFO plan": fills the truck in reverse delivery order (first
  delivery at the door); "Clear slots" empties it.
- Checks: all boxes in slots, LIFO order (a box behind a later delivery is
  outlined red and listed), all loaded, driver set.
- "Load list": boxes in loading order (deepest first) with a tick per box.
- "✓ Confirm loading & dispatch": refuses until complete; a LIFO problem can be
  overridden with a reason (logged). Confirming locks the plan and assigns the
  trip's bills to the driver (they appear in the driver's My Deliveries).
- The driver's truck view and unloading are Stage 4.

Files: src/components/dispatch/TruckLoader.jsx (new), src/components/dispatch/TruckArt.jsx (new),
src/components/dispatch/DispatchTab.jsx, src/utils/dispatchApi.js.
