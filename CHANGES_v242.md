# Alpha Flow v242 (includes v235–v241)

QC: number of cartons. QC module only.

- The blue box on a QC bill now has "Cartons packed *" (− / number / +).
- The final "QC Verify — Ready for Delivery" stays disabled until it is filled
  (1–999); the hint says "Enter the number of cartons (blue box)".
- Partially Verify does not need it (entered at the final verify); if typed
  already, it is saved then too.
- Verified bills show the count in the blue box and "📦 N cartons" in the lists.

Files: src/pages/QcDashboard.jsx, src/utils/cloudSync.js (QC functions only),
sql/82_qc_cartons.sql (new), build label v242.

Deploy: run sql/82 (expect 1 | 1), then deploy the app. If the app goes first,
verify still works but the count is not stored until sql/82 is run.
