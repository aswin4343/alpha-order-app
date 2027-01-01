// ===========================================================================
// v238 — Frozen Pick List PDF (QC module only)
//
// One sheet for the cold-storage pick before the routes leave:
//   1. TOTALS  — each frozen product once, total quantity across all shops,
//                so the picker collects everything in one trip.
//   2. BY SHOP — route → shop → frozen products, to add into each order.
// Built with jsPDF (already used by the Warehouse Slip), plain A4 portrait.
// ===========================================================================
import jsPDF from 'jspdf'

/** Keep only the chosen routes (empty/undefined = all). Pure, for tests too. */
export function filterByRoutes(rows, routes) {
  if (!routes || routes.length === 0) return rows || []
  const set = new Set(routes)
  return (rows || []).filter((r) => set.has(r.route))
}

/** Totals per product + unit. Pure. */
export function frozenTotals(rows) {
  const map = new Map()
  for (const r of rows || []) {
    const key = `${(r.product || '').trim().toUpperCase()}||${(r.unit || 'Piece').trim().toUpperCase()}`
    const cur = map.get(key) || { product: r.product, unit: r.unit || 'Piece', qty: 0, shops: new Set() }
    cur.qty += Number(r.qty) || 0
    cur.shops.add(r.deliveryId || r.shop)
    map.set(key, cur)
  }
  return Array.from(map.values())
    .map((t) => ({ product: t.product, unit: t.unit, qty: t.qty, shops: t.shops.size }))
    .sort((a, b) => a.product.localeCompare(b.product))
}

/** route → [{ shop, rep, items: [...] }] in print order. Pure. */
export function frozenByShop(rows) {
  const routes = new Map()
  for (const r of rows || []) {
    if (!routes.has(r.route)) routes.set(r.route, new Map())
    const shops = routes.get(r.route)
    const key = r.deliveryId || r.shop
    if (!shops.has(key)) shops.set(key, { shop: r.shop, rep: r.rep, items: [] })
    shops.get(key).items.push(r)
  }
  return Array.from(routes.entries())
    .sort((a, b) => a[0].localeCompare(b[0]))
    .map(([route, shops]) => ({
      route,
      shops: Array.from(shops.values()).sort((a, b) => a.shop.localeCompare(b.shop))
    }))
}

function fmtNow(d = new Date()) {
  const dd = String(d.getDate()).padStart(2, '0')
  const mm = String(d.getMonth() + 1).padStart(2, '0')
  let h = d.getHours(); const ap = h >= 12 ? 'PM' : 'AM'; h = h % 12 || 12
  return `${dd}/${mm}/${d.getFullYear()}, ${String(h).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')} ${ap}`
}

function fmtQty(q) {
  const n = Number(q) || 0
  return Number.isInteger(n) ? String(n) : String(Math.round(n * 100) / 100)
}

/**
 * Build the PDF. rows = loadFrozenPickList() output (already route-filtered).
 * opts: { routesLabel, printedBy }
 */
// v239: the same sheet serves both lists.
export const PICK_LIST_KINDS = {
  frozen: { title: 'FROZEN PICK LIST', place: 'Cold storage pick', totals: '1. Pick from cold storage (totals)', file: 'Frozen Pick List' },
  later: { title: 'PICK LATER LIST', place: 'Other warehouse pick (pick later)', totals: '1. Pick from the other warehouse (totals)', file: 'Pick Later List' }
}

export function buildFrozenPickListPdf(rows, opts = {}) {
  const K = PICK_LIST_KINDS[opts.kind] || PICK_LIST_KINDS.frozen
  const doc = new jsPDF({ unit: 'mm', format: 'a4', orientation: 'portrait' })
  const W = 210, H = 297, M = 12
  let y = M

  const totals = frozenTotals(rows)
  const groups = frozenByShop(rows)
  const shopCount = groups.reduce((n, g) => n + g.shops.length, 0)

  const header = (first) => {
    doc.setFont('helvetica', 'bold'); doc.setFontSize(first ? 16 : 11)
    doc.text(K.title, M, y + (first ? 6 : 4))
    doc.setFont('helvetica', 'normal'); doc.setFontSize(8.5)
    doc.text(`Printed ${fmtNow()}${opts.printedBy ? ' · ' + opts.printedBy : ''}`, W - M, y + 4, { align: 'right' })
    y += first ? 10 : 7
    if (first) {
      doc.setFontSize(9.5)
      doc.text(`Alpha Trade Links · ${K.place} · Routes: ${opts.routesLabel || 'All routes'}`, M, y + 2)
      y += 5
      doc.text(`${totals.length} product${totals.length === 1 ? '' : 's'} · ${shopCount} shop${shopCount === 1 ? '' : 's'} · ${rows.length} line${rows.length === 1 ? '' : 's'}`, M, y + 2)
      y += 5
    }
    doc.setDrawColor(180); doc.line(M, y, W - M, y); y += 4
  }
  let contRoute = null   // route being printed in section 2 (repeated on a new page)
  const routeBar = (label) => {
    doc.setFillColor(79, 91, 240); doc.rect(M, y - 4, W - 2 * M, 6.5, 'F')
    doc.setTextColor(255); doc.setFont('helvetica', 'bold'); doc.setFontSize(9.5)
    doc.text(label, M + 2, y)
    doc.setTextColor(0); doc.setFont('helvetica', 'normal'); doc.setFontSize(10); y += 7
  }
  const need = (h) => {
    if (y + h > H - 16) {
      doc.addPage(); y = M; header(false)
      if (contRoute) routeBar(`ROUTE: ${contRoute} (continued)`)
    }
  }
  const box = (x, yy) => { doc.setDrawColor(90); doc.rect(x, yy - 3.4, 4, 4) }

  header(true)

  // ── 1. Totals ──────────────────────────────────────────────────────────
  doc.setFont('helvetica', 'bold'); doc.setFontSize(11)
  doc.text(K.totals, M, y + 2); y += 6
  doc.setFontSize(8.5); doc.setFillColor(238, 240, 248); doc.rect(M, y - 3.8, W - 2 * M, 6, 'F')
  doc.text('#', M + 2, y); doc.text('Product', M + 10, y)
  doc.text('Total qty', W - M - 64, y); doc.text('Shops', W - M - 30, y, { align: 'center' }); doc.text('Picked', W - M - 11, y, { align: 'center' })
  y += 6
  doc.setFont('helvetica', 'normal'); doc.setFontSize(10)
  totals.forEach((t, i) => {
    const lines = doc.splitTextToSize(t.product, W - 2 * M - 80)
    const h = Math.max(6, lines.length * 4.6 + 1.6)
    need(h)
    doc.text(String(i + 1), M + 2, y)
    doc.text(lines, M + 10, y)
    doc.setFont('helvetica', 'bold'); doc.text(`${fmtQty(t.qty)} ${t.unit}`, W - M - 64, y); doc.setFont('helvetica', 'normal')
    doc.text(String(t.shops), W - M - 30, y, { align: 'center' })
    box(W - M - 13, y)
    y += h
    doc.setDrawColor(230); doc.line(M, y - 3.8, W - M, y - 3.8)
  })

  // ── 2. By shop ─────────────────────────────────────────────────────────
  y += 4; need(14)
  doc.setFont('helvetica', 'bold'); doc.setFontSize(11)
  doc.text('2. Add to each order (by route and shop)', M, y + 2); y += 7
  groups.forEach((g) => {
    contRoute = null
    need(20)
    routeBar(`ROUTE: ${g.route}`)
    contRoute = g.route
    g.shops.forEach((sh) => {
      need(6 + sh.items.length * 6)
      doc.setFont('helvetica', 'bold'); doc.setFontSize(10)
      const shopLines = doc.splitTextToSize(sh.shop, W - 2 * M - 40)
      doc.text(shopLines, M + 2, y)
      doc.setFont('helvetica', 'normal'); doc.setFontSize(8.5)
      if (sh.rep) doc.text(sh.rep, W - M - 2, y, { align: 'right' })
      y += shopLines.length * 4.6 + 1
      doc.setFontSize(10)
      sh.items.forEach((it) => {
        const lines = doc.splitTextToSize(it.product, W - 2 * M - 62)
        const h = Math.max(5.6, lines.length * 4.6 + 1)
        need(h)
        box(M + 4, y)
        doc.text(lines, M + 11, y)
        doc.setFont('helvetica', 'bold'); doc.text(`${fmtQty(it.qty)} ${it.unit}`, W - M - 2, y, { align: 'right' }); doc.setFont('helvetica', 'normal')
        y += h
      })
      doc.setDrawColor(220); doc.line(M, y - 2.5, W - M, y - 2.5); y += 2
    })
    y += 2
  })

  // ── Sign-off + page numbers ───────────────────────────────────────────
  contRoute = null
  need(14); y += 4
  doc.setFontSize(9.5)
  doc.text('Picked by: ____________________', M, y + 4)
  doc.text('Checked by (QC): ____________________', W - M, y + 4, { align: 'right' })
  const pages = doc.getNumberOfPages()
  for (let p = 1; p <= pages; p++) {
    doc.setPage(p); doc.setFontSize(8); doc.setTextColor(120)
    doc.text(`Page ${p} of ${pages}`, W / 2, H - 7, { align: 'center' })
    doc.setTextColor(0)
  }
  return doc
}

export function frozenPickListFileName(d = new Date(), kind = 'frozen') {
  const p = (n) => String(n).padStart(2, '0')
  const K = PICK_LIST_KINDS[kind] || PICK_LIST_KINDS.frozen
  return `${K.file} ${p(d.getDate())}-${p(d.getMonth() + 1)}-${d.getFullYear()} ${p(d.getHours())}${p(d.getMinutes())}.pdf`
}
