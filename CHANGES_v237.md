# Alpha Flow v237 (includes v235 + v236)

QC module new look — only src/pages/QcDashboard.jsx changed (plus build label).
No other module, no database change.

- Desktop: left sidebar (Pending / In Progress / Verified / Returned with counts,
  Refresh, Edit my name, Sign Out), date header, profile chip, stat cards
  (Pending highlighted), bills panel with date filter.
- Phones: compact header, 2×2 stat cards, bottom navigation with a centre
  Refresh button.
- Bill screen: progress card, products, Packed By and checklist; on phones the
  products come first and the QC Verify button stays fixed at the bottom.
- Stat cards can be tapped to open that list.
- All QC behaviour (auto-save, resume, verify rules, error reports, push alerts,
  deep links, 20-second auto refresh) is unchanged.
