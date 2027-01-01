# Alpha Flow v239 (includes v235–v238)

QC: Pick later + Partial verification. QC module only.

- Each product on a QC bill now has "❄ Frozen" and "📦 Pick later"
  (normal product kept in the other warehouse). Undo: "Not frozen" / "Pick now".
- When every product is checked except the Frozen / Pick-later ones, the bottom
  button becomes "Partially Verify" (needs Packed By + required checks).
  The bill stays under In Progress marked "Partially verified" (checklist and
  packer are remembered).
- Later, QC opens the bill under In Progress, taps "✓ Added — Verify" on each
  Frozen / Pick-later product, then the full "QC Verify — Ready for Delivery".
- QC dashboard: "❄ Frozen" and "📦 Pick later" list buttons → choose routes →
  Download PDF / Print. Bills show "Partially verified", "❄ N frozen to add",
  "📦 N to pick later" chips.

Files: src/pages/QcDashboard.jsx, src/utils/frozenPickListPdf.js,
src/utils/cloudSync.js (QC functions only), sql/80_qc_pick_later_partial.sql
(new; needs sql/79), build label v239.

Deploy: run sql/80 (expect 1 | 3 | 1), then deploy the app.
