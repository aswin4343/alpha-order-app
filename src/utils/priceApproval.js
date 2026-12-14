// =============================================================================
// Shop-specific price approval + Last Price validity — pure helpers (v227).
//
// BUSINESS RULE
//   One Product + One Shop + One Master Price Revision + One Approved Price
//   = One reusable approval permission.
//
// The DATABASE is the authority (migration 74: shop_price_approvals +
// order_items trigger). These helpers only decide what the rep SEES, so the
// screen agrees with what the server will enforce. They never grant anything
// on their own — a line the server does not recognise is still sent to Admin.
//
// No React, no Supabase — safe to unit-test in plain Node.
// =============================================================================

/** Rupees → integer paise. Avoids floating-point comparisons (28 vs 28.000001). */
export function toPaise(v) {
  if (v == null || v === '') return null
  const n = typeof v === 'number' ? v : parseFloat(String(v).replace(/[^0-9.-]/g, ''))
  if (!Number.isFinite(n)) return null
  return Math.round(n * 100)
}

/** Exact currency equality to the paisa. */
export function samePrice(a, b) {
  const pa = toPaise(a)
  const pb = toPaise(b)
  return pa != null && pb != null && pa === pb
}

/**
 * Build a lookup from shop_price_approvals rows for ONE customer.
 * rows: [{ product_id, price_revision_id, revision_number, approved_price, status }]
 * Returns Map<product_id, Array<{ paise, price, revisionId, revisionNumber }>>
 */
export function buildShopApprovalIndex(rows) {
  const index = new Map()
  for (const r of rows || []) {
    if (!r || r.status !== 'approved' || r.product_id == null) continue
    const paise = toPaise(r.approved_price)
    if (paise == null) continue
    const list = index.get(r.product_id) || []
    list.push({
      paise,
      price: paise / 100,
      revisionId: r.price_revision_id ?? null,
      revisionNumber: r.revision_number ?? null,
      approvedAt: r.approved_at ? String(r.approved_at) : ''
    })
    index.set(r.product_id, list)
  }
  return index
}

/** Does this approval belong to the product's CURRENT master price revision? */
function isCurrentRevision(entry, product) {
  if (!entry || !product) return false
  // Prefer the exact revision id; fall back to the revision number for a
  // catalogue cached before migration 74 added current_price_revision_id.
  if (entry.revisionId != null && product.current_price_revision_id != null) {
    return String(entry.revisionId) === String(product.current_price_revision_id)
  }
  return entry.revisionNumber != null && product.price_version != null &&
    Number(entry.revisionNumber) === Number(product.price_version)
}

/**
 * All approved prices for this shop + product at the current revision
 * (rupees), MOST RECENTLY APPROVED FIRST — the first one is the shop's
 * current agreed price and becomes the card's default (v233).
 */
export function approvedPricesFor(index, product) {
  if (!index || !product) return []
  const list = (index.get(product.id) || [])
    .filter((e) => isCurrentRevision(e, product))
    .sort((a, b) => b.approvedAt.localeCompare(a.approvedAt) || a.paise - b.paise)
  const seen = new Set()
  const out = []
  for (const e of list) {
    if (seen.has(e.paise)) continue
    seen.add(e.paise)
    out.push(e.price)
  }
  return out
}

/**
 * Did the rep set this line's price by hand on the card (v233)?
 * Only REAL price choices count. Harmless leftovers do not — before v233 any
 * override object at all (e.g. tapping "Scheme: ON", or opening the BR pencil
 * and saving the same value) made the order silently skip the Last / approved
 * price and bill the normal price, while the card still showed Last selected.
 */
export function repSetPrice(override, product, unit) {
  if (!override) return false
  if (override.finalRate != null) return true
  if (override.schemeEnabled === false) return true
  if (unit === 'Box' && override.boxRate != null && !samePrice(override.boxRate, product?.wholesale)) return true
  if (override.base != null) return true   // any BR the rep set — incl. the normal BR, which is how a rep bills the normal price on a scheme product
  if (override.net != null) return true
  if (override.wholesale != null || override.retail != null) return true
  return false
}

/**
 * Approved prices are per piece: only a PIECE line defaults to one. Outer and
 * Box keep their existing defaults (the Approved chip is still offered).
 */
export function approvedForDefault(approvedPrices, unit) {
  return (unit || 'Piece') === 'Piece' ? (approvedPrices || []) : []
}

/**
 * The price a line gets when the rep has NOT set one (v233), shared by the
 * order screen and the product card so they can never disagree:
 *   1. this shop's most recently approved price (valid at the current revision)
 *   2. else this shop's Last Price (current revision)
 *   3. else null → caller uses the customer-category default (RP / WP)
 * type: 'LAST' when the Last Price equals the approved price (same chip),
 *       'APPROVED' for an approved price, 'LAST' for a plain Last Price.
 */
export function defaultShopPrice(approvedPrices, lastPrice) {
  const approved = (approvedPrices || [])[0]
  if (approved != null) {
    return { type: lastPrice != null && samePrice(lastPrice, approved) ? 'LAST' : 'APPROVED', price: approved }
  }
  if (lastPrice != null) return { type: 'LAST', price: lastPrice }
  return null
}

/**
 * v234 LOCK: the shop's locked price for this product — the most recently
 * approved price at the current master price revision — or null.
 * Database twin: public.locked_shop_price (migration 77).
 */
export function lockedPriceFor(index, product) {
  const list = approvedPricesFor(index, product)
  return list.length ? list[0] : null
}

/** Is `price` this shop's locked price for the product? (v234: only the locked price counts.) */
export function isShopApproved(index, product, price) {
  const locked = lockedPriceFor(index, product)
  return locked != null && samePrice(locked, price)
}

/**
 * v234: the price a LOCKED line bills — the locked price, unless the rep sent
 * a "Request new price" (override.priceType === 'REQUEST'), which bills the
 * requested price and goes to Admin for approval.
 */
export function lockedLinePrice(override, lockedPrice) {
  if (override?.priceType === 'REQUEST' && override.finalRate != null) return override.finalRate
  return lockedPrice
}

/** Same check when the caller already has the approvedPricesFor() list. */
export function priceInList(approvedPrices, price) {
  const p = toPaise(price)
  return p != null && (approvedPrices || []).some((v) => toPaise(v) === p)
}

/**
 * Is a Last Price entry still usable for this product?
 *   entry: { price, priceVersion, verifiedAt } from loadCustomerLastPrices
 * Rule: a master price revision resets Last Price. The entry is valid only
 * when it was established at the product's CURRENT revision. An entry with no
 * recorded revision is valid only if the product's price has not changed
 * since that sale — otherwise there is not enough information, so it is hidden.
 */
export function isLastPriceCurrent(entry, product) {
  if (!entry || entry.price == null || !product) return false
  if (entry.priceVersion != null && product.price_version != null) {
    return Number(entry.priceVersion) === Number(product.price_version)
  }
  if (!product.price_changed_at) return true
  if (!entry.verifiedAt) return false
  return new Date(entry.verifiedAt).getTime() > new Date(product.price_changed_at).getTime()
}

/**
 * The Last Price entry the rep may use for this product + unit, or null.
 * lastPrices is the map from loadCustomerLastPrices ("NAME||Unit" and "NAME"
 * keys). An entry from an older master price revision is treated as absent:
 * after a price change the Last Price option simply disappears and the card
 * falls back to the customer's current default price.
 */
export function currentLastPriceEntry(lastPrices, product, unit) {
  if (!lastPrices || !product) return null
  const nameKey = (product.name || '').trim().toUpperCase()
  const u = (unit || 'Piece').trim()
  const raw = lastPrices[`${nameKey}||${u}`] ?? lastPrices[nameKey]
  if (raw == null) return null
  const entry = typeof raw === 'number' ? { price: raw, priceVersion: null, verifiedAt: null } : raw
  return isLastPriceCurrent(entry, product) ? entry : null
}

/** The customer's default price floor (same order as OrderPage.defaultPriceValueFor). */
export function customerFloor(product, defaultPriceType) {
  if (!product) return null
  const order = defaultPriceType === 'WHOLESALE'
    ? ['wholesale', 'retail', 'mrp']
    : ['retail', 'wholesale', 'mrp']
  for (const k of order) if (product[k] != null && product[k] !== '') return Number(product[k])
  return null
}

/**
 * Does this price need Admin approval for this customer (ignoring approvals)?
 * Mirrors the server rule in trg_order_items_price_guard:
 *   below the customer's floor → approval, except Box at/above wholesale.
 */
export function needsApprovalBelowFloor({ product, price, defaultPriceType, isBoxUnit }) {
  const floor = customerFloor(product, defaultPriceType)
  const p = toPaise(price)
  const f = toPaise(floor)
  if (p == null || f == null || p >= f) return false
  const w = toPaise(product?.wholesale)
  if (isBoxUnit && w != null && p >= w) return false
  return true
}

/** ₹ label without needless decimals: 156 → "₹156", 156.5 → "₹156.50". */
export function formatRupee(v) {
  const p = toPaise(v)
  if (p == null) return ''
  return p % 100 === 0 ? `₹${p / 100}` : `₹${(p / 100).toFixed(2)}`
}
