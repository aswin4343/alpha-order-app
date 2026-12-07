// SheetJS is heavy (~400KB). Load it on demand so the order screen stays light.
let _xlsx = null
export async function getXLSX() {
  if (!_xlsx) _xlsx = await import('xlsx')
  return _xlsx
}

// Normalise a header key: lowercase, remove spaces/underscores.
function norm(k) {
  return String(k || '').toLowerCase().replace(/[\s_]+/g, '')
}

// Try to find a value in a row object across several possible header names.
function pick(row, candidates) {
  const keys = Object.keys(row)
  for (const cand of candidates) {
    const target = norm(cand)
    const found = keys.find((k) => norm(k) === target)
    if (found != null && row[found] != null && String(row[found]).trim() !== '') {
      return String(row[found]).trim()
    }
  }
  return ''
}

// Read the first non-empty sheet from an xlsx/csv file into row objects.
async function readSheet(file, sheetHint) {
  const XLSX = await getXLSX()
  const buf = await file.arrayBuffer()
  const wb = XLSX.read(buf, { type: 'array' })
  let sheetName = wb.SheetNames[0]
  if (sheetHint) {
    const match = wb.SheetNames.find((n) =>
      n.toLowerCase().includes(sheetHint.toLowerCase())
    )
    if (match) sheetName = match
  }
  const ws = wb.Sheets[sheetName]
  return XLSX.utils.sheet_to_json(ws, { defval: '' })
}

// Import products. Accepts a column named ItemName / Product / Name / Product Name.
export async function importProducts(file) {
  const rows = await readSheet(file, 'product')
  const out = []
  let id = 0
  for (const row of rows) {
    const name = pick(row, ['ItemName', 'Product Name', 'Product', 'Name', 'Item'])
    if (!name) continue
    out.push({
      id: `p${id++}`,
      name,
      brand: pick(row, ['Brand']),
      category: pick(row, ['Category']),
      unit: pick(row, ['Unit'])
    })
  }
  return out
}

// Import customers. Accepts Name / Shop Name and RouteName / Area etc.
export async function importCustomers(file) {
  const rows = await readSheet(file, 'customer')
  const out = []
  let id = 0
  for (const row of rows) {
    const name = pick(row, ['Name', 'Shop Name', 'ShopName', 'Customer', 'Customer Name'])
    if (!name) continue
    out.push({
      id: `c${id++}`,
      name,
      owner: pick(row, ['Owner Name', 'Owner']),
      phone: pick(row, ['Phone', 'Mobile', 'Contact']),
      area: pick(row, ['RouteName', 'Route', 'Area', 'Location'])
    })
  }
  return out
}

// Export an array of objects to an .xlsx download.
export async function exportToExcel(records, sheetName, fileName) {
  const XLSX = await getXLSX()
  const ws = XLSX.utils.json_to_sheet(records)
  const wb = XLSX.utils.book_new()
  XLSX.utils.book_append_sheet(wb, ws, sheetName)
  XLSX.writeFile(wb, fileName)
}

// Trigger a JSON file download (used for full backup).
export function downloadJson(obj, fileName) {
  const blob = new Blob([JSON.stringify(obj, null, 2)], { type: 'application/json' })
  const url = URL.createObjectURL(blob)
  const a = document.createElement('a')
  a.href = url
  a.download = fileName
  a.click()
  URL.revokeObjectURL(url)
}

// Read a JSON file back (used for restore backup).
export async function readJsonFile(file) {
  const text = await file.text()
  return JSON.parse(text)
}

// Rich product import for admin management. Reads name + prices + scheme.
// Accepts flexible column names. Scheme via Buy/Free columns or a "6+1" text.
export async function importFullProducts(file) {
  const rows = await readSheet(file, 'product')
  // Group by product name so a product with several scheme rows becomes ONE
  // product with multiple slabs — not several duplicate product cards.
  const byName = new Map() // upperName -> product
  const order = [] // preserve first-seen order
  let id = 0

  for (const row of rows) {
    const name = pick(row, ['ItemName', 'Item Name', 'Product Name', 'Product', 'Name', 'Item'])
    if (!name) continue
    const numOrNull = (v) => {
      const s = pick(row, Array.isArray(v) ? v : [v])
      if (s === '') return null
      const n = parseFloat(s.replace(/[^0-9.]/g, ''))
      return isNaN(n) ? null : n
    }
    const mrp = numOrNull(['MRP', 'M.R.P'])
    const retail = numOrNull(['rtpAfterTax', 'RTP', 'Retail', 'Retail Price', 'RP', 'Rate'])
    const wholesale = numOrNull(['Wholesale', 'WSP', 'WP', 'Wholesale Price'])
    const base = numOrNull(['baseRate', 'Base', 'Base Rate'])
    const buy = numOrNull(['buy', 'Buy'])
    const free = numOrNull(['free', 'Free'])
    const net = numOrNull(['netAfterTax', 'Net', 'Net Rate', 'NR'])
    const gst = numOrNull(['GST', 'GST%', 'GST %', 'Tax', 'Tax %', 'Tax Rate'])
    const hsn = pick(row, ['HSN', 'HSN Code', 'HSN CODE', 'HSNCode'])
    // Packaging/conversion master data (new). Product-specific; used to convert
    // an Outer/Box order quantity into individual pieces before billing.
    const qtyInBox = numOrNull(['Quantity In Box', 'QuantityInBox', 'Qty In Box', 'Pieces Per Box'])
    const outerQty = numOrNull(['Outer Quantity', 'OuterQuantity', 'Outer Qty', 'Outers Per Box'])
    const box = numOrNull(['Box'])
    // QT = "Without Tax" flag. The Admin types "QT" (any case) in the QT column
    // to mark a product tax-free; blank = normal taxable. We also record whether
    // the QT COLUMN was present in this file at all (qtColPresent) so the merge
    // can distinguish "file doesn't carry QT info, leave it alone" (old files)
    // from "file carries QT and this row is blank, so unmark it".
    const qtRaw = pick(row, ['QT', 'Qt', 'qt', 'Without Tax', 'WithoutTax'])
    const qtColPresent = Object.keys(row).some((k) => /^\s*(qt|without\s*tax)\s*$/i.test(k))
    const isQt = /^\s*qt\s*$/i.test(String(qtRaw || '').trim())

    // Selling-unit permissions. Admin enters YES / NO (case-insensitive) in
    // SELL BY PIECE / SELL BY OUTER / SELL BY BOX columns. Blank = not provided
    // by this file (preserve existing DB value). "YES" = allowed; anything else
    // (including "NO") = not allowed. We track _sellByColPresent so the merge
    // can distinguish "file doesn't carry this column" from "column is blank".
    const sellByPieceRaw = pick(row, ['SELL BY PIECE', 'Sell By Piece', 'sell_by_piece', 'SellByPiece'])
    const sellByOuterRaw = pick(row, ['SELL BY OUTER', 'Sell By Outer', 'sell_by_outer', 'SellByOuter'])
    const sellByBoxRaw   = pick(row, ['SELL BY BOX',   'Sell By Box',   'sell_by_box',   'SellByBox'])
    const sellColPresent = Object.keys(row).some((k) => /^\s*sell\s*by\s*(piece|outer|box)\s*$/i.test(k))
    const parseYesNo = (v) => v == null || v === '' ? null : /^\s*yes\s*$/i.test(String(v).trim())

    const sellByPiece = parseYesNo(sellByPieceRaw)
    const sellByOuter = parseYesNo(sellByOuterRaw)
    const sellByBox   = parseYesNo(sellByBoxRaw)

    const key = name.trim().toUpperCase()
    let prod = byName.get(key)
    if (!prod) {
      prod = {
        id: `p${id++}`,
        name: name.trim(),
        slabs: [],
        base: base ?? null,
        mrp: mrp ?? null,
        retail: retail ?? null,
        wholesale: wholesale ?? null,
        gst: gst ?? null,
        hsn: hsn || null,
        net: [],
        // Packaging conversion master data (null when not provided).
        qty_in_box: qtyInBox ?? null,
        outer_qty: outerQty ?? null,
        box: box ?? null,
        // QT (Without Tax). is_qt is the parsed flag; _qtColPresent tells the
        // merge whether this file even had a QT column, so old files (no column)
        // never touch existing QT status.
        is_qt: isQt,
        _qtColPresent: qtColPresent,
        // Sell-by permissions (null = not provided by this file, keep DB value)
        sell_by_piece: sellByPiece,
        sell_by_outer: sellByOuter,
        sell_by_box:   sellByBox,
        _sellColPresent: sellColPresent
      }
      byName.set(key, prod)
      order.push(prod)
    } else {
      // Fill any missing price fields from later rows (first non-null wins).
      if (prod.mrp == null && mrp != null) prod.mrp = mrp
      if (prod.retail == null && retail != null) prod.retail = retail
      if (prod.wholesale == null && wholesale != null) prod.wholesale = wholesale
      if (prod.base == null && base != null) prod.base = base
      if (prod.gst == null && gst != null) prod.gst = gst
      if (prod.hsn == null && hsn) prod.hsn = hsn
      if (prod.qty_in_box == null && qtyInBox != null) prod.qty_in_box = qtyInBox
      if (prod.outer_qty == null && outerQty != null) prod.outer_qty = outerQty
      if (prod.box == null && box != null) prod.box = box
      // If ANY row for this product carried the QT column, that value wins for
      // the whole product (a later explicit value overrides). This lets Admin
      // both mark (QT) and unmark (blank) via the file.
      if (qtColPresent) { prod._qtColPresent = true; prod.is_qt = isQt }
      // Sell-by: if file has the column, later non-null values override
      if (sellColPresent) {
        prod._sellColPresent = true
        if (sellByPiece != null) prod.sell_by_piece = sellByPiece
        if (sellByOuter != null) prod.sell_by_outer = sellByOuter
        if (sellByBox   != null) prod.sell_by_box   = sellByBox
      }
    }

    // Append this row's scheme (if it has one) to the product's slab list.
    if (buy && free) {
      prod.slabs.push([buy, free])
      // Keep net aligned to slabs when a base+net is provided.
      if (net != null) prod.net.push(net)
    }
  }

  return order
}

// Export multiple sheets: sheets = [{ name, rows: [{...}] }, ...]
export async function exportMultiSheet(sheets, fileName) {
  const XLSX = await getXLSX()
  const wb = XLSX.utils.book_new()
  sheets.forEach((s) => {
    const ws = XLSX.utils.json_to_sheet(s.rows.length ? s.rows : [{ Note: 'No data' }])
    // Sheet names max 31 chars, no special chars.
    const safe = (s.name || 'Sheet').replace(/[\\/?*[\]:]/g, '').slice(0, 31) || 'Sheet'
    XLSX.utils.book_append_sheet(wb, ws, safe)
  })
  XLSX.writeFile(wb, fileName)
}

/**
 * Excel export for the Product Shortage Sales Loss report. A dedicated
 * function rather than reusing exportMultiSheet above: that function is a
 * simple json_to_sheet with no styling, used elsewhere for plain data dumps,
 * and this report has specific requirements (frozen header, auto-filter,
 * numeric currency cells, a totals row) that would be wrong to bolt onto a
 * shared helper other callers rely on staying simple. Reuses the same
 * lazy-loaded xlsx instance via getXLSX rather than importing the library a
 * second time.
 *
 * rows: [{ date, shopName, salesRepName, itemName, quantity, amount }]
 * summary: { totalItems, totalQty, uniqueProducts, totalLostValue,
 *            byProduct: [{ product, qty, amount }] } (byProduct pre-sorted
 *            by amount descending by the caller)
 */
export async function exportShortageSalesLossExcel(rows, summary, fileName) {
  const XLSX = await getXLSX()
  const wb = XLSX.utils.book_new()

  // --- Sheet 1: Shortage Sales Loss (the primary, line-level data) --------
  const header = ['DATE', 'SHOP NAME', 'SALES REP', 'ITEM (REMOVED)', 'QUANTITY', 'AMOUNT']
  const aoa = [header]
  for (const r of rows) {
    aoa.push([r.date, r.shopName, r.salesRepName, r.itemName, r.quantity, r.amount])
  }
  // Totals row at the bottom, per spec — label spans the first four columns,
  // QUANTITY and AMOUNT columns carry the actual numeric sums so a formula
  // dragged from this row (or a simple visual check) matches the KPI above.
  aoa.push(['TOTAL LOST SALES VALUE', '', '', '', summary.totalQty, summary.totalLostValue])

  const ws1 = XLSX.utils.aoa_to_sheet(aoa)

  // QUANTITY (col E) and AMOUNT (col F) as real numbers, not text, on every
  // data row plus the totals row — this is what the spec means by "usable
  // for SUM/filtering", not stored as a string with a ₹ prefix baked in.
  const lastRow = aoa.length // 1-based, includes header
  for (let r = 2; r <= lastRow; r++) {
    const qCell = ws1[`E${r}`]
    const aCell = ws1[`F${r}`]
    if (qCell) qCell.t = 'n'
    if (aCell) { aCell.t = 'n'; aCell.z = '₹#,##,##0' } // Indian grouping-style currency format
  }

  ws1['!cols'] = [
    { wch: 12 }, // DATE
    { wch: 26 }, // SHOP NAME
    { wch: 16 }, // SALES REP
    { wch: 32 }, // ITEM (REMOVED)
    { wch: 10 }, // QUANTITY
    { wch: 14 } // AMOUNT
  ]
  ws1['!freeze'] = { xSplit: 0, ySplit: 1 } // freeze header row
  ws1['!autofilter'] = { ref: `A1:F${lastRow - 1}` } // filter on data rows only, not the totals row
  XLSX.utils.book_append_sheet(wb, ws1, 'Shortage Sales Loss')

  // --- Sheet 2: Summary (KPIs + product-wise breakdown) --------------------
  const summaryAoa = [
    ['Metric', 'Value'],
    ['Total Shortage Items', summary.totalItems],
    ['Total Shortage Quantity', summary.totalQty],
    ['Unique Products Short', summary.uniqueProducts],
    ['Total Lost Sales Value', summary.totalLostValue],
    [],
    ['Product', 'Total Shortage Quantity', 'Total Lost Sales Value']
  ]
  for (const p of summary.byProduct) summaryAoa.push([p.product, p.qty, p.amount])

  const ws2 = XLSX.utils.aoa_to_sheet(summaryAoa)
  // Numeric formatting for the KPI value cells and every product-row cell.
  ws2['B2'] = { t: 'n', v: summary.totalItems }
  ws2['B3'] = { t: 'n', v: summary.totalQty }
  ws2['B4'] = { t: 'n', v: summary.uniqueProducts }
  ws2['B5'] = { t: 'n', v: summary.totalLostValue, z: '₹#,##,##0' }
  const productHeaderRow = 7 // 1-based row of the "Product | Qty | Amount" header
  for (let r = productHeaderRow + 1; r <= summaryAoa.length; r++) {
    const qCell = ws2[`B${r}`]
    const aCell = ws2[`C${r}`]
    if (qCell) qCell.t = 'n'
    if (aCell) { aCell.t = 'n'; aCell.z = '₹#,##,##0' }
  }
  ws2['!cols'] = [{ wch: 30 }, { wch: 22 }, { wch: 20 }]
  XLSX.utils.book_append_sheet(wb, ws2, 'Summary')

  XLSX.writeFile(wb, fileName)
}

/**
 * Excel export for the Billing Team's Loading Sheet. Same reasoning as
 * exportShortageSalesLossExcel above for using a dedicated function rather
 * than the shared exportMultiSheet: this needs numeric currency cells,
 * frozen header, and auto-filter, which that simpler shared helper
 * (correctly) doesn't do for its other, plainer callers.
 *
 * rows: [{ shopName, salesRepName, grandTotal, verificationStatus }]
 * SL is generated here, sequential from 1, fresh for every export — never
 * stored, so there's nothing to keep in sync across exports.
 */
export async function exportLoadingSheetExcel(rows, fileName, meta = {}) {
  const XLSX = await getXLSX()
  const wb = XLSX.utils.book_new()

  // Four-row heading section requested for the Loading Sheet export. Everything
  // below is the EXISTING table, unchanged, just shifted down by these 4 rows.
  const routeLabel = (meta.routeLabel || 'ALL ROUTES')
  const dateRangeLabel = (meta.dateRangeLabel || '')
  const HEADING_ROWS = 4
  const NUM_COLS = 5 // SL, Shop Name, Sales Rep, Grand Total, Verification Status

  const header = ['SL', 'Shop Name', 'Sales Rep', 'Grand Total', 'Verification Status']
  const aoa = [
    ['ALPHA TRADE LINKS'],
    [routeLabel],
    ['REPORT NAME: LOADING SHEET'],
    [dateRangeLabel],
    header
  ]
  rows.forEach((r, i) => {
    aoa.push([i + 1, r.shopName, r.salesRepName, r.grandTotal, r.verificationStatus])
  })

  const ws = XLSX.utils.aoa_to_sheet(aoa)

  // Merge each heading line across the full table width so it reads as a title
  // banner rather than sitting in column A only.
  ws['!merges'] = [
    { s: { r: 0, c: 0 }, e: { r: 0, c: NUM_COLS - 1 } },
    { s: { r: 1, c: 0 }, e: { r: 1, c: NUM_COLS - 1 } },
    { s: { r: 2, c: 0 }, e: { r: 2, c: NUM_COLS - 1 } },
    { s: { r: 3, c: 0 }, e: { r: 3, c: NUM_COLS - 1 } }
  ]

  // The data table's header row is now row 5 (index 4). Grand Total is column D;
  // first data row is spreadsheet row 6. Number-format from there down.
  const firstDataRow = HEADING_ROWS + 2 // heading(4) + table header(1) => data starts at row 6
  for (let r = firstDataRow; r <= aoa.length; r++) {
    const cell = ws[`D${r}`]
    if (cell) { cell.t = 'n'; cell.z = '₹#,##,##0' }
  }

  ws['!cols'] = [
    { wch: 6 },  // SL
    { wch: 28 }, // Shop Name
    { wch: 18 }, // Sales Rep
    { wch: 14 }, // Grand Total
    { wch: 18 }  // Verification Status
  ]
  // Freeze through the table header row (now row 5) so the heading + column
  // titles stay visible while scrolling.
  ws['!freeze'] = { xSplit: 0, ySplit: HEADING_ROWS + 1 }
  // Autofilter applies to the data table only (header row 5 downward).
  ws['!autofilter'] = { ref: `A${HEADING_ROWS + 1}:E${aoa.length}` }
  XLSX.utils.book_append_sheet(wb, ws, 'Loading Sheet')

  XLSX.writeFile(wb, fileName)
}

/**
 * Excel export: Top Selling Products report (v228), from the Admin Dashboard.
 * report: output of buildTopProductsReport (utils/topProductsReport.js)
 * meta:   { dateRangeLabel, routeLabel, repLabel }
 * Three sheets, each with the same 4-line title banner as the Loading Sheet,
 * frozen header, auto-filter, and real numeric cells (₹ format on values).
 */
export async function exportTopProductsExcel(report, fileName, meta = {}) {
  const XLSX = await getXLSX()
  const wb = XLSX.utils.book_new()
  const RUPEE = '₹#,##,##0.00'

  const addSheet = (sheetName, reportName, header, rows, opts = {}) => {
    const banner = [
      ['ALPHA TRADE LINKS'],
      [`REPORT NAME: ${reportName}`],
      [`DATE: ${meta.dateRangeLabel || ''}`],
      [`ROUTE: ${meta.routeLabel || 'All Routes'}   ·   SALES REP: ${meta.repLabel || 'All Representatives'}`]
    ]
    const aoa = [...banner, header, ...rows]
    if (opts.totalRow) aoa.push(opts.totalRow)
    const ws = XLSX.utils.aoa_to_sheet(aoa)
    const nCols = header.length
    ws['!merges'] = banner.map((_, r) => ({ s: { r, c: 0 }, e: { r, c: nCols - 1 } }))
    const headerRow = banner.length + 1               // 1-based
    const firstData = headerRow + 1
    const lastData = headerRow + rows.length
    for (let r = firstData; r <= aoa.length; r++) {
      for (const c of opts.rupeeCols || []) {
        const cell = ws[XLSX.utils.encode_cell({ r: r - 1, c })]
        if (cell && typeof cell.v === 'number') cell.z = RUPEE
      }
    }
    ws['!cols'] = opts.widths || header.map(() => ({ wch: 14 }))
    ws['!freeze'] = { xSplit: 0, ySplit: headerRow }
    if (rows.length) ws['!autofilter'] = { ref: `A${headerRow}:${XLSX.utils.encode_col(nCols - 1)}${lastData}` }
    XLSX.utils.book_append_sheet(wb, ws, sheetName)
  }

  const t = report.totals

  // Sheet 1 — product ranking
  addSheet('Top Products', 'TOP SELLING PRODUCTS',
    ['RANK', 'PRODUCT', 'QTY (PCS)', 'ORDERS', 'SHOPS', 'VALUE (₹)', 'REMOVED / STOCK-OUT QTY', 'SALES REPS', 'TOP SALES REP', 'TOP REP QTY'],
    report.products.map((p) => [p.rank, p.name, p.qty, p.orderCount, p.shopCount, p.value, p.removedQty,
      p.repCount, p.topRep, p.reps[0]?.qty ?? 0]),
    {
      rupeeCols: [5],
      totalRow: ['', `TOTAL (${t.products} products, ${t.orders} orders)`, t.qty, t.orders, '', t.value, t.removedQty, '', '', ''],
      widths: [{ wch: 6 }, { wch: 40 }, { wch: 11 }, { wch: 9 }, { wch: 8 }, { wch: 14 }, { wch: 14 }, { wch: 10 }, { wch: 22 }, { wch: 11 }]
    })

  // Sheet 2 — every product broken down by sales rep (product rank order)
  const pr = []
  for (const p of report.products) {
    for (const r of p.reps) {
      pr.push([p.rank, p.name, r.repName, r.qty, r.orderCount, r.shopCount, r.value,
        p.qty ? Math.round((r.qty / p.qty) * 1000) / 10 : 0])
    }
  }
  addSheet('Product x Sales Rep', 'TOP SELLING PRODUCTS BY SALES REP',
    ['PRODUCT RANK', 'PRODUCT', 'SALES REP', 'QTY (PCS)', 'ORDERS', 'SHOPS', 'VALUE (₹)', '% OF PRODUCT QTY'],
    pr,
    { rupeeCols: [6], widths: [{ wch: 8 }, { wch: 40 }, { wch: 22 }, { wch: 11 }, { wch: 9 }, { wch: 8 }, { wch: 14 }, { wch: 12 }] })

  // Sheet 3 — sales rep summary
  addSheet('Sales Rep Summary', 'SALES REP SUMMARY',
    ['SALES REP', 'ORDERS', 'SHOPS', 'PRODUCTS SOLD', 'QTY (PCS)', 'VALUE (₹)', 'TOP PRODUCT', 'TOP PRODUCT QTY'],
    report.reps.map((r) => [r.repName, r.orderCount, r.shopCount, r.productCount, r.qty, r.value, r.topProduct, r.topProductQty]),
    {
      rupeeCols: [5],
      totalRow: ['TOTAL', t.orders, '', t.products, t.qty, t.value, '', ''],
      widths: [{ wch: 22 }, { wch: 9 }, { wch: 8 }, { wch: 10 }, { wch: 11 }, { wch: 14 }, { wch: 40 }, { wch: 12 }]
    })

  XLSX.writeFile(wb, fileName)
}

/**
 * Excel export: New Customers report (v230), from the Admin Dashboard.
 * report: output of buildNewCustomersReport (utils/newCustomersReport.js)
 * Two sheets — "Summary" and "New Shops List" — matching the November 2026
 * report layout. Summary cells carry a formula over the list AND its value,
 * so they show correctly in any viewer and update if a row is corrected.
 * (SheetJS community edition writes no colours/bold — content only.)
 */
export async function exportNewCustomersExcel(report, fileName) {
  const XLSX = await getXLSX()
  const { excelSerial, dmy } = await import('./newCustomersReport.js')
  const wb = XLSX.utils.book_new()
  const enc = (r, c) => XLSX.utils.encode_cell({ r, c })
  const sheet = () => ({ _maxR: 0, _maxC: 0 })
  const put = (ws, r, c, cell) => {
    ws[enc(r, c)] = cell
    ws._maxR = Math.max(ws._maxR, r); ws._maxC = Math.max(ws._maxC, c)
  }
  const str = (v) => ({ t: 's', v: String(v ?? '') })
  const num = (v, z, f) => ({ t: 'n', v: Number(v) || 0, ...(z ? { z } : {}), ...(f ? { f } : {}) })
  const finish = (ws) => { ws['!ref'] = `A1:${enc(ws._maxR, ws._maxC)}`; delete ws._maxR; delete ws._maxC; return ws }
  const period = `${dmy(report.from)} to ${dmy(report.to)}`
  const today = dmy(new Date(Date.now() + 330 * 60000).toISOString().slice(0, 10))

  // ---------------- New Shops List ----------------
  const L = sheet()
  const headers = ['SL', 'Date Added', 'Time', 'Shop Name', 'Mobile Number', 'Area / Address', 'Route', 'Customer Type',
    'Added By', 'Added Via', 'Orders', 'First Order Date', 'Status', 'Remarks']
  put(L, 0, 0, str('ALPHA TRADE LINKS'))
  put(L, 1, 0, str(`New Shops Added – ${period}`))
  put(L, 2, 0, str(`Source: Alpha Flow customer records, downloaded ${today}. Times in IST. "Orders" = orders placed up to the download date. Mobile / Area as entered by the sales rep for the shop's first order.`))
  const HR = 4 // 0-based header row (Excel row 5)
  headers.forEach((h, c) => put(L, HR, c, str(h)))
  report.rows.forEach((x, i) => {
    const r = HR + 1 + i
    put(L, r, 0, num(x.sl))
    put(L, r, 1, x.dateYmd ? num(excelSerial(x.dateYmd), 'dd/mm/yyyy') : str(''))
    put(L, r, 2, x.timeFraction != null ? num(x.timeFraction, 'hh:mm AM/PM') : str(''))
    put(L, r, 3, str(x.shop))
    put(L, r, 4, str(x.mobile || 'Not recorded'))   // text, so no 9.8E+09 and no lost digits
    put(L, r, 5, str(x.area || 'Not recorded'))
    put(L, r, 6, str(x.route))
    put(L, r, 7, str(x.type))
    put(L, r, 8, str(x.addedBy))
    put(L, r, 9, str(x.addedVia))
    put(L, r, 10, num(x.orders))
    put(L, r, 11, x.firstOrderYmd ? num(excelSerial(x.firstOrderYmd), 'dd/mm/yyyy') : str('No order yet'))
    put(L, r, 12, str(x.status))
    put(L, r, 13, str(x.remark))
  })
  const n = report.rows.length
  const FIRST = HR + 2, LAST = HR + 1 + n // 1-based Excel rows
  const totalRow = HR + 1 + n
  if (n) {
    put(L, totalRow, 0, num(n, null, `COUNTA(D${FIRST}:D${LAST})`))
    put(L, totalRow, 3, str('TOTAL'))
    put(L, totalRow, 10, num(report.summary.orders, null, `SUM(K${FIRST}:K${LAST})`))
  } else {
    put(L, HR + 1, 3, str('No new shops in this period.'))
  }
  finish(L)
  L['!merges'] = [0, 1, 2].map((r) => ({ s: { r, c: 0 }, e: { r, c: headers.length - 1 } }))
  L['!cols'] = [5, 12, 10, 42, 14, 34, 32, 22, 14, 21, 8, 14, 9, 40].map((wch) => ({ wch }))
  if (n) L['!autofilter'] = { ref: `A${HR + 1}:N${LAST}` }
  L['!freeze'] = { xSplit: 4, ySplit: HR + 1 }

  // ---------------- Summary ----------------
  const S = sheet()
  const LN = "'New Shops List'"
  const rng = (col) => `${LN}!$${col}$${FIRST}:$${col}$${Math.max(LAST, FIRST)}`
  const s = report.summary
  let r = 0
  put(S, r++, 1, str('ALPHA TRADE LINKS'))
  put(S, r++, 1, str(`New Shops Report – ${period}`))
  put(S, r++, 1, str(`Downloaded ${today} · Full list on the "New Shops List" sheet`))
  r++
  put(S, r++, 1, str('Key Figures'))
  put(S, r, 1, str('Measure')); put(S, r++, 2, str('Value'))
  const totalCell = `C${r + 1}`
  const kpi = (label, v, f, z) => { put(S, r, 1, str(label)); put(S, r, 2, num(v, z, f)); return `C${++r}` }
  kpi('Total new shops added', s.total, `COUNTA(${rng('D')})`)
  kpi('Added by sales reps as new shops', s.byRep, `COUNTIF(${rng('J')},"Sales Rep (new shop)")`)
  kpi('Added by office / on first order', s.byOffice, `COUNTIF(${rng('J')},"Office / first order")`)
  const orderedCell = kpi('Shops that have ordered', s.ordered, `COUNTIF(${rng('K')},">0")`)
  kpi('Shops with no order yet', s.notOrdered, `COUNTIF(${rng('K')},0)`)
  kpi('Conversion (shops that ordered)', s.conversion, `IF(${totalCell}=0,0,${orderedCell}/${totalCell})`, '0.0%')
  const ordersCell = kpi('Total orders from these shops', s.orders, `SUM(${rng('K')})`)
  kpi('Average orders per shop', s.avgOrders, `IF(${totalCell}=0,0,${ordersCell}/${totalCell})`, '0.0')
  kpi('Rows flagged as possible duplicates', s.flagged, `COUNTIF(${rng('N')},"*duplicate*")+COUNTIF(${rng('N')},"*already existed*")-COUNTIFS(${rng('N')},"*duplicate*",${rng('N')},"*already existed*")`)

  const breakdown = (title, label, groups, col) => {
    r++
    put(S, r++, 1, str(title))
    ;[label, 'New Shops', '% of Total', 'Orders Placed'].forEach((h, i) => put(S, r, 1 + i, str(h)))
    r++
    const first = r + 1
    for (const g of groups) {
      const row = r + 1
      put(S, r, 1, str(g.label))
      put(S, r, 2, num(g.count, null, `COUNTIF(${rng(col)},B${row})`))
      put(S, r, 3, num(s.total ? g.count / s.total : 0, '0.0%', `IF(${totalCell}=0,0,C${row}/${totalCell})`))
      put(S, r, 4, num(g.orders, null, `SUMIF(${rng(col)},B${row},${rng('K')})`))
      r++
    }
    const last = r
    put(S, r, 1, str('Total'))
    put(S, r, 2, num(s.total, null, groups.length ? `SUM(C${first}:C${last})` : null))
    put(S, r, 3, num(s.total ? 1 : 0, '0.0%', groups.length ? `SUM(D${first}:D${last})` : null))
    put(S, r, 4, num(s.orders, null, groups.length ? `SUM(E${first}:E${last})` : null))
    r++
  }
  breakdown('By Sales Representative', 'Added By', report.byAddedBy, 'I')
  breakdown('By Customer Type', 'Customer Type', report.byType, 'H')
  breakdown('By Route', 'Route', report.byRoute, 'G')

  // Trend by week / month (date-range formulas on the Date Added column)
  r++
  put(S, r++, 1, str(report.periods.length && report.periods[0].label.includes('–') ? 'By Week' : 'By Month'))
  ;['Period', 'New Shops', '% of Total', 'Orders Placed'].forEach((h, i) => put(S, r, 1 + i, str(h)))
  r++
  const pFirst = r + 1
  for (const p of report.periods) {
    const row = r + 1
    const a = excelSerial(p.from), b = excelSerial(p.to)
    put(S, r, 1, str(p.label))
    put(S, r, 2, num(p.count, null, `COUNTIFS(${rng('B')},">=${a}",${rng('B')},"<=${b}")`))
    put(S, r, 3, num(s.total ? p.count / s.total : 0, '0.0%', `IF(${totalCell}=0,0,C${row}/${totalCell})`))
    put(S, r, 4, num(p.orders, null, `SUMIFS(${rng('K')},${rng('B')},">=${a}",${rng('B')},"<=${b}")`))
    r++
  }
  put(S, r, 1, str('Total'))
  put(S, r, 2, num(s.total, null, report.periods.length ? `SUM(C${pFirst}:C${r})` : null))
  put(S, r, 3, num(s.total ? 1 : 0, '0.0%', report.periods.length ? `SUM(D${pFirst}:D${r})` : null))
  put(S, r, 4, num(s.orders, null, report.periods.length ? `SUM(E${pFirst}:E${r})` : null))
  r += 2
  ;[
    'Notes',
    '• "Added Via – Office / first order": the shop record was created from the office side or automatically when its first order reached the system.',
    '• Shop names are shown in capitals and route spellings standardised; no shop is removed.',
    '• Remarks flag possible duplicates (same name twice, or a name that already existed) and shops with no order yet.'
  ].forEach((t) => put(S, r++, 1, str(t)))
  finish(S)
  S['!merges'] = [0, 1, 2].map((row) => ({ s: { r: row, c: 1 }, e: { r: row, c: 4 } }))
  S['!cols'] = [2, 44, 13, 12, 15].map((wch) => ({ wch }))

  XLSX.utils.book_append_sheet(wb, S, 'Summary')
  XLSX.utils.book_append_sheet(wb, L, 'New Shops List')
  XLSX.writeFile(wb, fileName)
}
