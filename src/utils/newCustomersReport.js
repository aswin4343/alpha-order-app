// =============================================================================
// New Customers report — aggregation (v230). Pure; unit-tested in Node.
//
// Input comes from loadNewCustomersReport (cloudSync.js):
//   customers   — customers created in the range
//   orders      — orders of those customers: { customer_id, order_date, created_at,
//                 hidden, intro_phone, intro_area }. Hidden orders are not counted,
//                 but can supply the contact details from a shop's first order.
//   creatorNames— { [profile id]: full_name }
//   allNames    — every customer (any date): { id, shop_name, created_at }, used to
//                 spot a new shop whose name already existed before.
// All dates/times are India time (Asia/Kolkata), whatever the device timezone.
// =============================================================================

const IST_OFFSET_MIN = 330

/** ISO timestamp → { y, m, d, hh, mm } in IST. */
export function istParts(value) {
  if (!value) return null
  const iso = typeof value === 'string'
    ? value.trim().replace(' ', 'T').replace(/(\.\d{3})\d+/, '$1').replace(/([+-]\d{2})$/, '$1:00')
    : value
  const t = new Date(iso).getTime()
  if (Number.isNaN(t)) return null
  const d = new Date(t + IST_OFFSET_MIN * 60000)
  return { y: d.getUTCFullYear(), m: d.getUTCMonth() + 1, d: d.getUTCDate(), hh: d.getUTCHours(), mm: d.getUTCMinutes() }
}

const pad = (n) => String(n).padStart(2, '0')
export const ymd = (p) => `${p.y}-${pad(p.m)}-${pad(p.d)}`
export const dmy = (s) => (s ? s.split('-').reverse().join('/') : '')

/** 'YYYY-MM-DD' → Excel serial day number (1900 date system). */
export function excelSerial(ymdStr) {
  const [y, m, d] = ymdStr.split('-').map(Number)
  return Math.round((Date.UTC(y, m - 1, d) - Date.UTC(1899, 11, 30)) / 86400000)
}

/** Mobile as text: digits only; a leading +91 / 91 / 0 on a 10-digit number is dropped. */
export function cleanPhone(v) {
  const d = String(v ?? '').replace(/\D/g, '')
  if (!d) return ''
  if (d.length === 12 && d.startsWith('91')) return d.slice(2)
  if (d.length === 11 && d.startsWith('0')) return d.slice(1)
  return d
}
const cleanName = (s) => String(s || '').replace(/\s+/g, ' ').trim().toUpperCase()
const nameKey = (s) => cleanName(s).replace(/[^A-Z0-9]/g, '')
export function cleanRoute(s) {
  return String(s || '').replace(/\s+/g, ' ').trim().toUpperCase()
    .replace(/^(STD|EXP)\s*[:;]\s*/, '$1 : ')
}

function addDays(ymdStr, n) {
  const [y, m, d] = ymdStr.split('-').map(Number)
  const t = new Date(Date.UTC(y, m - 1, d + n))
  return `${t.getUTCFullYear()}-${pad(t.getUTCMonth() + 1)}-${pad(t.getUTCDate())}`
}

/** Periods for the trend table: weeks for ranges up to 62 days, months beyond. */
export function periodsFor(from, to) {
  const out = []
  const days = Math.round((Date.parse(to) - Date.parse(from)) / 86400000) + 1
  if (days <= 62) {
    for (let a = from; a <= to; a = addDays(a, 7)) {
      const b = addDays(a, 6) < to ? addDays(a, 6) : to
      out.push({ label: `${dmy(a).slice(0, 5)} – ${dmy(b).slice(0, 5)}`, from: a, to: b })
    }
  } else {
    const MON = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec']
    let [y, m] = from.split('-').map(Number)
    while (`${y}-${pad(m)}-01` <= to) {
      const first = `${y}-${pad(m)}-01`
      const last = addDays(m === 12 ? `${y + 1}-01-01` : `${y}-${pad(m + 1)}-01`, -1)
      out.push({ label: `${MON[m - 1]} ${y}`, from: first < from ? from : first, to: last > to ? to : last })
      m += 1; if (m > 12) { m = 1; y += 1 }
    }
  }
  return out
}

export function buildNewCustomersReport({ customers = [], orders = [], creatorNames = {}, allNames = [], from, to }) {
  // orders per customer
  const ordersBy = new Map()
  const contactBy = new Map()   // customer_id -> { at, phone, area } from the EARLIEST order carrying them
  const blank = (v) => v == null || String(v).trim() === ''
  for (const o of orders) {
    if (!o?.customer_id) continue
    if (!o.hidden) {
      const e = ordersBy.get(o.customer_id) || { count: 0, first: null }
      e.count += 1
      if (o.order_date && (!e.first || o.order_date < e.first)) e.first = o.order_date
      ordersBy.set(o.customer_id, e)
    }
    if (!blank(o.intro_phone) || !blank(o.intro_area)) {
      const at = String(o.created_at || o.order_date || '')
      const cur = contactBy.get(o.customer_id)
      if (!cur || at < cur.at) contactBy.set(o.customer_id, { at, phone: o.intro_phone, area: o.intro_area })
    }
  }

  const sorted = [...customers].sort((a, b) => String(a.created_at).localeCompare(String(b.created_at)))
  const rows = sorted.map((c, i) => {
    const p = istParts(c.created_at)
    const o = ordersBy.get(c.id) || { count: 0, first: null }
    const contact = contactBy.get(c.id) || {}
    return {
      sl: i + 1,
      id: c.id,
      dateYmd: p ? ymd(p) : '',
      timeFraction: p ? (p.hh * 60 + p.mm) / 1440 : null,
      timeLabel: p ? `${pad(((p.hh + 11) % 12) + 1)}:${pad(p.mm)} ${p.hh < 12 ? 'AM' : 'PM'}` : '',
      createdAt: c.created_at,
      shop: cleanName(c.shop_name),
      mobile: cleanPhone(contact.phone),
      area: String(contact.area || '').replace(/\s+/g, ' ').trim(),
      route: cleanRoute(c.route) || 'NOT SET',
      type: (String(c.ledger_category || c.category || '').trim().toUpperCase()) || 'NOT SET',
      addedBy: (c.created_by && creatorNames[c.created_by]) || '—',
      addedVia: c.is_rep_created ? 'Sales Rep (new shop)' : 'Office / first order',
      status: c.is_active === false ? 'Inactive' : 'Active',
      orders: o.count,
      firstOrderYmd: o.first || null,
      remark: ''
    }
  })

  // Remarks: same name twice in this report, same name existing before the range, no order yet.
  const inReport = new Map()
  for (const r of rows) {
    const k = nameKey(r.shop)
    inReport.set(k, [...(inReport.get(k) || []), r.sl])
  }
  const ids = new Set(rows.map((r) => r.id))
  const older = new Map()
  for (const c of allNames) {
    if (ids.has(c.id)) continue
    const k = nameKey(c.shop_name)
    if (!k) continue
    const prev = older.get(k)
    if (!prev || String(c.created_at) < String(prev)) older.set(k, c.created_at)
  }
  for (const r of rows) {
    const notes = []
    const k = nameKey(r.shop)
    const same = (inReport.get(k) || []).filter((n) => n !== r.sl)
    if (same.length) notes.push(`Possible duplicate of #${same.join(', #')}`)
    if (older.has(k)) {
      const p = istParts(older.get(k))
      notes.push(`Name already existed${p ? ` (added ${dmy(ymd(p))})` : ''}`)
    }
    if (r.orders === 0) notes.push('No order placed yet')
    r.remark = notes.join('; ')
  }

  // Summary
  const total = rows.length
  const sumOrders = rows.reduce((s, r) => s + r.orders, 0)
  const ordered = rows.filter((r) => r.orders > 0).length
  const group = (key) => {
    const m = new Map()
    for (const r of rows) {
      const g = m.get(r[key]) || { label: r[key], count: 0, orders: 0 }
      g.count += 1; g.orders += r.orders; m.set(r[key], g)
    }
    return [...m.values()].sort((a, b) => b.count - a.count || b.orders - a.orders || a.label.localeCompare(b.label))
  }
  const periods = periodsFor(from, to).map((p) => {
    const inP = rows.filter((r) => r.dateYmd >= p.from && r.dateYmd <= p.to)
    return { ...p, count: inP.length, orders: inP.reduce((s, r) => s + r.orders, 0) }
  })

  return {
    from, to, rows,
    summary: {
      total,
      byRep: rows.filter((r) => r.addedVia === 'Sales Rep (new shop)').length,
      byOffice: rows.filter((r) => r.addedVia !== 'Sales Rep (new shop)').length,
      ordered,
      notOrdered: total - ordered,
      conversion: total ? ordered / total : 0,
      orders: sumOrders,
      avgOrders: total ? sumOrders / total : 0,
      flagged: rows.filter((r) => r.remark && r.remark !== 'No order placed yet').length
    },
    byAddedBy: group('addedBy'),
    byType: group('type'),
    byRoute: group('route'),
    periods
  }
}
