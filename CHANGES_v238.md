# Alpha Flow v238 (includes v235–v237)

QC: Frozen products + Frozen Pick List. QC module only.

- On a QC bill, each product has a "❄ Frozen" button (undo: "Not frozen").
  A frozen product stays "To add", so the bill cannot be QC verified and stays
  under In Progress until QC taps "✓ Added — Verify" on it.
- QC dashboard → "❄ Frozen Pick List": choose routes (or all), then
  Download PDF or Print. The PDF has (1) totals per product for one
  cold-storage trip and (2) the same products by route and shop, with tick
  boxes and Picked by / Checked by lines. A route that runs onto the next
  page repeats its heading as "(continued)".
- Bills with frozen products waiting show "❄ N frozen to add" in the lists.

Files: src/pages/QcDashboard.jsx, src/utils/frozenPickListPdf.js (new),
src/utils/cloudSync.js (QC functions only: setQcItemFrozen, loadFrozenPickList,
QC item read falls back if sql/79 is missing), sql/79_qc_frozen_items.sql (new),
build label v238.

Deploy: run sql/79 (adds delivery_items.qc_frozen), then deploy the app.
If the app goes first, QC works as before and the Frozen button asks for sql/79.
