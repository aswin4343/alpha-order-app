# v247 — Plan truck trips before QC

- Add shops now lists every open bill (QC pending or verified), not only QC-verified ones. QC-returned, cancelled and delivered bills stay out.
- Each stop shows "⏳ Waiting for QC" until QC verifies its bills.
- New "Boxes" button on each stop changes the box count. When QC later enters a different carton count, a "QC counted N cartons — use N boxes" button appears.
- Confirm loading & dispatch is refused while any bill is waiting for QC (checked in the database too).
- Checks row: new "QC done" check; checks no longer show green when the trip has no boxes.
- Needs sql/84_dispatch_plan_before_qc.sql (changes only the dispatch functions from sql/83).
