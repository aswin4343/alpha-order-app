# Alpha Flow v240 (includes v235–v239)

QC: pickers managed by QC + Picker Performance report. QC module only.

- Bill screen: "Picked & packed by" is now the first box (highlighted until chosen).
- QC dashboard → "Pickers & performance" (sidebar; people icon on phones):
  • Performance: This month / Last month / Last 7 days / any dates. Per picker:
    bills packed, products checked, mistakes, mistake rate, status
    (Needs training / Watch / Good), most common mistake, last mistake; tap a
    picker for every mistake (date, shop, route, product, qty, type, remarks).
    Download Excel (Summary + Mistakes sheets).
    Needs training = 3+ mistakes and ≥5% of checked, or the same mistake 3+ times.
    Watch = any mistakes at ≥2%.
  • Manage pickers: add, remove (hidden, history kept), restore.
- Packed By list now comes from the managed list (falls back to the old fixed
  list until sql/81 is run).

Files: src/pages/QcDashboard.jsx, src/utils/pickerPerformance.js (new),
src/utils/cloudSync.js (QC functions only), sql/81_qc_pickers.sql (new),
build label v240.

Deploy: run sql/81 (expect 6), then deploy the app.
