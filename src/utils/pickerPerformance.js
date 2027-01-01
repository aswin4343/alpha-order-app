// ===========================================================================
// v240 — Picker performance (QC module). Pure functions, no Supabase/React,
// so they can be tested on their own.
//
// A bill's picker = deliveries.packed_by (set when QC verifies / partially
// verifies), falling back to the picker saved on each product.
// "Checked" = a product QC verified or reported an error on.
// "Mistake"  = a product QC reported an error on (wrong product, quantity…).
// ===========================================================================

export const STATUS_RULES = {
  trainingMinMistakes: 3,   // Needs training: at least 3 mistakes …
  trainingRate: 0.05,       // … and 5% or more of checked products
  repeatSameType: 3,        // … or the same mistake type 3+ times
  watchRate: 0.02           // Watch: any mistake at 2% or more
}

export function pickerStatus(checked, mistakes, topTypeCount) {
  const R = STATUS_RULES
  const rate = checked > 0 ? mistakes / checked : 0
  if ((mistakes >= R.trainingMinMistakes && rate >= R.trainingRate) || topTypeCount >= R.repeatSameType) return 'training'
  if (mistakes > 0 && rate >= R.watchRate) return 'watch'
  return 'good'
}

const clean = (s) => String(s || '').trim()
const key = (s) => clean(s).toUpperCase()

/**
 * deliveries: [{ id, packed_by, shop_name, route, created_at, qc_status }]
 * items:      [{ delivery_id, product_name, qc_state, qc_error_type, qc_remarks, qc_checked_at, qc_packed_by, ordered_qty, unit }]
 * pickers:    ['Aswin', …] — current pickers, so someone with no bills still shows
 * Returns { rows, mistakes, totals }
 */
export function buildPickerPerformance(deliveries, items, pickers = []) {
  const byId = new Map((deliveries || []).map((d) => [String(d.id), d]))
  const stats = new Map()
  const ensure = (name) => {
    const k = key(name)
    if (!stats.has(k)) stats.set(k, { name: clean(name), bills: new Set(), checked: 0, mistakes: 0, types: new Map(), lastMistakeAt: null, mistakeList: [] })
    return stats.get(k)
  }
  for (const p of pickers) if (clean(p)) ensure(p)

  for (const d of deliveries || []) if (clean(d.packed_by)) ensure(d.packed_by).bills.add(String(d.id))

  const mistakes = []
  for (const it of items || []) {
    const d = byId.get(String(it.delivery_id))
    const picker = clean(d?.packed_by) || clean(it.qc_packed_by)
    if (!picker) continue
    const s = ensure(picker)
    if (d) s.bills.add(String(d.id))
    if (it.qc_state === 'verified' || it.qc_state === 'error') s.checked += 1
    if (it.qc_state === 'error') {
      s.mistakes += 1
      const type = clean(it.qc_error_type) || 'Other'
      s.types.set(type, (s.types.get(type) || 0) + 1)
      const at = it.qc_checked_at || d?.created_at || null
      if (at && (!s.lastMistakeAt || at > s.lastMistakeAt)) s.lastMistakeAt = at
      const m = {
        picker: s.name, at, shop: d?.shop_name || '', route: d?.route || '',
        product: it.product_name || '', qty: it.ordered_qty ?? null, unit: it.unit || '',
        type, remarks: clean(it.qc_remarks)
      }
      s.mistakeList.push(m); mistakes.push(m)
    }
  }

  const rows = Array.from(stats.values()).map((s) => {
    const types = Array.from(s.types.entries()).sort((a, b) => b[1] - a[1])
    const top = types[0] || null
    return {
      name: s.name,
      bills: s.bills.size,
      checked: s.checked,
      mistakes: s.mistakes,
      rate: s.checked > 0 ? s.mistakes / s.checked : 0,
      types: types.map(([type, count]) => ({ type, count })),
      topType: top ? top[0] : '',
      topTypeCount: top ? top[1] : 0,
      lastMistakeAt: s.lastMistakeAt,
      status: pickerStatus(s.checked, s.mistakes, top ? top[1] : 0),
      mistakeList: s.mistakeList.sort((a, b) => String(b.at || '').localeCompare(String(a.at || '')))
    }
  })
  const order = { training: 0, watch: 1, good: 2 }
  rows.sort((a, b) => order[a.status] - order[b.status] || b.rate - a.rate || b.mistakes - a.mistakes || a.name.localeCompare(b.name))
  mistakes.sort((a, b) => String(b.at || '').localeCompare(String(a.at || '')))

  const totals = rows.reduce((t, r) => ({ bills: t.bills + r.bills, checked: t.checked + r.checked, mistakes: t.mistakes + r.mistakes }), { bills: 0, checked: 0, mistakes: 0 })
  return { rows, mistakes, totals }
}

export const STATUS_LABEL = { training: 'Needs training', watch: 'Watch', good: 'Good' }

export function fmtDateTimeShort(iso) {
  if (!iso) return ''
  const d = new Date(iso)
  const p = (n) => String(n).padStart(2, '0')
  let h = d.getHours(); const ap = h >= 12 ? 'PM' : 'AM'; h = h % 12 || 12
  return `${p(d.getDate())}/${p(d.getMonth() + 1)}/${d.getFullYear()}, ${p(h)}:${p(d.getMinutes())} ${ap}`
}

/** Rows for the Excel download: [{ name, rows }] sheets. */
export function pickerPerformanceSheets(report, rangeLabel) {
  const summary = report.rows.map((r) => ({
    Picker: r.name,
    Status: STATUS_LABEL[r.status],
    'Bills packed': r.bills,
    'Products checked': r.checked,
    Mistakes: r.mistakes,
    'Mistake rate %': Math.round(r.rate * 1000) / 10,
    'Most common mistake': r.topType ? `${r.topType} (${r.topTypeCount})` : '',
    'All mistake types': r.types.map((t) => `${t.type} ${t.count}`).join(', '),
    'Last mistake': fmtDateTimeShort(r.lastMistakeAt),
    Period: rangeLabel
  }))
  const mistakes = report.mistakes.map((m) => ({
    'Date & time': fmtDateTimeShort(m.at),
    Picker: m.picker,
    Shop: m.shop,
    Route: m.route,
    Product: m.product,
    Qty: m.qty == null ? '' : `${m.qty} ${m.unit}`.trim(),
    'Mistake type': m.type,
    Remarks: m.remarks
  }))
  return [{ name: 'Summary', rows: summary }, { name: 'Mistakes', rows: mistakes }]
}
