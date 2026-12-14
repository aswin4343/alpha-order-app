import { memo, useState } from 'react'
import QtyStepper from './QtyStepper.jsx'
import { schemeBadge, calculateScheme, netRate } from '../utils/schemes.js'
import { availableUnits, unitOptionLabel, toPieces } from '../utils/packaging.js'
import { inventoryStatus, STATUS_DOT } from '../utils/inventoryStatus.js'
import { productPriceChangedYesterday } from '../utils/cloudSync.js'
import { priceInList, samePrice, repSetPrice, formatRupee, approvedForDefault, toPaise } from '../utils/priceApproval.js'

const UNITS = ['Piece', 'Box']

/** Compact price pill. RP/WP/BR/NR keep it short on narrow screens. */
function Tag({ label, value, accent }) {
  if (value == null || value === '') return null
  return (
    <span
      className={`inline-flex items-baseline gap-0.5 text-[10px] leading-none font-semibold px-1.5 py-1 rounded-md border ${
        accent
          ? 'bg-brand-50 border-brand-200 text-brand-700'
          : 'bg-slate-50 border-slate-200 text-slate-600'
      }`}
    >
      <span className="opacity-70">{label}</span>
      <span>₹{value}</span>
    </span>
  )
}

/**
 * Editable price pill: shows the value with a pencil. Tapping the pencil turns
 * it into an input for a ONE-TIME override (this order only). An overridden
 * value is shown in an accent colour with a small dot.
 */
function EditableTag({ label, value, overridden, onChange, accent }) {
  const [editing, setEditing] = useState(false)
  const [draft, setDraft] = useState('')
  if (value == null || value === '') return null

  const start = () => {
    setDraft(String(value))
    setEditing(true)
  }
  const commit = () => {
    const n = parseFloat(String(draft).replace(/[^0-9.]/g, ''))
    if (!isNaN(n) && n > 0) onChange(n)
    setEditing(false)
  }

  if (editing) {
    return (
      <span className="inline-flex items-center gap-1 text-[10px] font-semibold px-1.5 py-0.5 rounded-md border bg-white border-brand-300">
        <span className="opacity-70">{label}</span>
        <input
          autoFocus
          type="number"
          inputMode="decimal"
          value={draft}
          onChange={(e) => setDraft(e.target.value)}
          onBlur={commit}
          onKeyDown={(e) => e.key === 'Enter' && commit()}
          className="w-12 text-[11px] outline-none border-b border-brand-300"
        />
      </span>
    )
  }

  return (
    <button
      type="button"
      onClick={start}
      className={`inline-flex items-baseline gap-0.5 text-[10px] leading-none font-semibold px-1.5 py-1 rounded-md border ${
        overridden
          ? 'bg-amber-50 border-amber-300 text-amber-800'
          : accent
          ? 'bg-brand-50 border-brand-200 text-brand-700'
          : 'bg-slate-50 border-slate-200 text-slate-600'
      }`}
    >
      <span className="opacity-70">{label}</span>
      <span>
        ₹{value}
        {overridden && <span className="ml-0.5">•</span>}
      </span>
      <span className="ml-0.5 opacity-60">✏️</span>
    </button>
  )
}

/**
 * Editable BOX·WP tag — same click-to-edit / pencil-icon interaction as
 * EditableTag, but deliberately does NOT hide when there's no price to show.
 * A product with no master wholesale value still needs to be orderable when
 * BOX is selected, so this shows "—" and stays clickable rather than
 * disappearing, matching the read-only fallback already used elsewhere for
 * a missing wholesale value.
 */
function EditableBoxTag({ value, overridden, onChange }) {
  const [editing, setEditing] = useState(false)
  const [draft, setDraft] = useState('')

  const start = () => {
    setDraft(value != null ? String(value) : '')
    setEditing(true)
  }
  const commit = () => {
    const n = parseFloat(String(draft).replace(/[^0-9.]/g, ''))
    if (!isNaN(n) && n > 0) onChange(n)
    setEditing(false)
  }

  if (editing) {
    return (
      <span className="inline-flex items-center gap-1 text-[10px] font-semibold px-1.5 py-0.5 rounded-md border bg-white border-brand-300">
        <span className="opacity-70">BOX · WP</span>
        <input
          autoFocus
          type="number"
          inputMode="decimal"
          value={draft}
          onChange={(e) => setDraft(e.target.value)}
          onBlur={commit}
          onKeyDown={(e) => e.key === 'Enter' && commit()}
          className="w-12 text-[11px] outline-none border-b border-brand-300"
        />
      </span>
    )
  }

  return (
    <button
      type="button"
      onClick={start}
      title="Tap to set a custom price for this box order"
      className={`inline-flex items-baseline gap-0.5 text-[10px] leading-none font-semibold px-1.5 py-1 rounded-md border ${
        overridden ? 'bg-amber-50 border-amber-300 text-amber-800' : 'bg-brand-50 border-brand-200 text-brand-700'
      }`}
    >
      <span className="opacity-70">BOX · WP</span>
      {value != null ? <span>₹{value}{overridden && <span className="ml-0.5">•</span>}</span> : <span className="text-amber-600">—</span>}
      <span className="ml-0.5 opacity-60">✏️</span>
    </button>
  )
}

// How many days after a price change to show the "PRICE CHANGED" badge.
// Centralised here so it's easy to adjust without hunting through the code.
const PRICE_CHANGED_RECENT_DAYS = 7

/**
 * Click-to-select selling price: MRP / Retail / Wholesale, one always active
 * (Wholesale by default — per spec section 1). Tapping a pill selects that
 * price type as the Final Selling Rate for this order line; tapping the
 * pencil lets the rep type a one-off CUSTOM rate instead. This never touches
 * the product's own MRP/Retail/Wholesale master values — only the order
 * line's own priceType + finalRate (stored in `override`), so the master
 * catalogue is completely unaffected by a rep's per-order choice.
 *
 * approvedPrices — prices Admin has approved for THIS shop + product at the
 *   product's CURRENT master price revision (shop_price_approvals, v227).
 *   Shown as "Approved ₹x" chips and used to skip the approval prompt for that
 *   exact price. Another shop's approval, or one from an older revision, is
 *   never in this list.
 *
 * onRequestApproval — callback fired when the rep taps "Request Admin Approval"
 *   from the inline banner. Receives { priceType, finalRate, lastPriceStale }.
 *   Provided by OrderPage; the card stays stateless about the approval request
 *   itself so OrderPage (which owns items[]) can mark the line and run
 *   checkViolations consistently.
 */
function PriceSelector({ product, override, onOverride, lastPrice, lastPriceVersion, approvedPrices = [], defaultPriceType, onRemoveProduct, onRequestApproval, schemeOnly, boxMode, priceSetElsewhere = false, unit = 'Piece' }) {
  const [editing, setEditing] = useState(false)
  const [draft, setDraft] = useState('')
  // Warning modal state: shown when rep selects LAST price but the official
  // price has increased since that last price was created (spec §17-24).
  // null = hidden; object = visible with selectedRecommendedPrice state.
  const [showLastPriceWarning, setShowLastPriceWarning] = useState(false)
  // Which recommended price chip the rep has picked (null = none selected yet)
  const [selectedRecommendedPrice, setSelectedRecommendedPrice] = useState(null)

  // Selectable price options. MRP is deliberately NOT offered as a
  // selectable chip — it is already shown once as a display-only tag on the
  // card, and having it in both places was a confusing duplicate.
  //
  // The one exception is a product that has NO retail and NO wholesale price:
  // dropping MRP there would leave the selector with nothing to choose and it
  // would render nothing at all, so the rep could not price the line. In that
  // case only, MRP is kept so the product stays orderable.
  const sellingOptions = [
    { type: 'RETAIL', value: product.retail },
    { type: 'WHOLESALE', value: product.wholesale },
    // "Last Price" — this customer's most recent price for this product. Only
    // present when a last price is known (undefined = no customer selected or
    // never purchased), so it simply doesn't appear otherwise. It's a full
    // selectable option like the rest: selecting it stores priceType 'LAST' +
    // finalRate = lastPrice, which flows to Billing unchanged.
    { type: 'LAST', value: lastPrice }
  ].filter((o) => o.value != null && o.value !== '')
   // schemeOnly = this PriceSelector is embedded inside a scheme product card
   // solely to show the LAST chip. RP and WP chips are irrelevant there — the
   // rep already controls pricing through the BR/NR editable tags — so we drop
   // everything except LAST, and return null when there's no LAST to show.
   .filter((o) => !schemeOnly || o.type === 'LAST')

  const baseOptions = sellingOptions.length > 0
    ? sellingOptions
    : (schemeOnly ? [] : [{ type: 'MRP', value: product.mrp }].filter((o) => o.value != null && o.value !== ''))
  // "Approved ₹x" — a custom price Admin already approved for THIS shop at the
  // current master price revision. Reusable without a new approval until the
  // next price revision. Skipped when it equals a chip already shown.
  const approvedOptions = (approvedPrices || [])
    .filter((v) => !baseOptions.some((o) => samePrice(o.value, v)))
    .map((v) => ({ type: 'APPROVED', value: v }))
  const options = [...baseOptions, ...approvedOptions]

  if (options.length === 0) return null

  // Default selection: the customer's own LAST price for this product wins when
  // one exists (a real prior sale to this exact customer), matching the
  // requirement that the default price equals the persistent last price. When
  // there is NO last price (never bought before / no customer), fall back to
  // the existing business rule — the customer's CATEGORY:
  //   FMCG - WHOLESALE STORE  -> Wholesale (WP)
  //   every other / no category -> Retail (RP)
  // then WHOLESALE, then first available. The rep can still override any of it.
  const preferred = defaultPriceType || 'RETAIL'
  const has = (t) => options.some((o) => o.type === t)
  // v233 default (same rule as OrderPage via defaultShopPrice): this shop's
  // most recently approved price first, else Last Price, else category RP/WP.
  const preferredApproved = approvedForDefault(approvedPrices, unit)[0]   // Piece lines only
  const defaultType = preferredApproved != null
    ? (lastPrice != null && samePrice(lastPrice, preferredApproved) ? 'LAST' : 'APPROVED')
    : has('LAST')
      ? 'LAST'
      : (has(preferred) ? preferred : (has('WHOLESALE') ? 'WHOLESALE' : (baseOptions[0] || options[0]).type))
  // boxMode: the LAST chip is offered as an alternative to the EditableBoxTag (WP),
  // but WP is the actual billing price when no override is set. The LAST chip starts
  // INACTIVE — the rep must explicitly tap it to select it. Without this, the schemeOnly
  // PriceSelector in Box mode would auto-default activeType='LAST' (the only option it
  // shows) and fire the approval banner even when the rep hasn't selected Last at all.
  // priceSetElsewhere: the rep set this line's price on the card itself (BR /
  // NR / scheme off) — then no chip here is what gets billed, so none is
  // highlighted. Before v233 the Last chip stayed highlighted while the order
  // billed a different price.
  const activeType = boxMode
    ? (override?.priceType || null)   // null = nothing active in box mode
    : (override?.priceType || (priceSetElsewhere ? null : defaultType))
  const isCustom = activeType === 'CUSTOM'
  const activeOption = activeType === 'APPROVED'
    ? options.find((o) => o.type === 'APPROVED' && samePrice(o.value, preferredApproved))
    : options.find((o) => o.type === activeType)
  const finalRate = isCustom
    ? (override?.finalRate ?? activeOption?.value)
    : (activeOption?.value ?? options[0].value)

  const selectType = (type) => {
    // When rep selects LAST price, check three conditions — any one can
    // trigger the Admin Approval warning modal:
    //
    // Condition A — Version mismatch (spec §4-5):
    //   The Last Price was established under an older price_version. Any price
    //   change bumps price_version, so this catches both increases and decreases.
    //
    // Condition B — Below current retail (spec §1-2, §7):
    //   Last Price < current retail, regardless of version. This catches the
    //   case where versioning info is absent (older order rows) but the price
    //   is still clearly below the current authorized floor.
    //
    // Condition C — Price changed yesterday (spec §PRICE_CHANGE_MONITORING):
    //   Product's price_changed_at was yesterday (IST). Even if the LAST price
    //   happens to equal the new price, Admin must re-confirm that this customer's
    //   last price is still valid after the change. The approval is mandatory and
    //   cannot be waived by an existing approval (the version bump from the price
    //   change already invalidates any prior shop approval).
    //
    // Conditions A and B: the warning is skipped when a valid shop-specific approval
    // already exists for this exact product + customer + price (spec §3, §8).
    // Condition C: never skipped — the price changed yesterday so any prior approval
    // (which was for an older price_version) is always invalid by definition.
    if (type === 'LAST' && lastPrice != null) {
      const priceVer = product.price_version ?? 1
      // Category-aware floor: compare against the customer's own default price
      // (Wholesale for WHOLESALE customers, Retail for Retail customers), so a
      // wholesale customer's last price is checked against WP, not RP.
      const currentFloor = defaultPriceType === 'WHOLESALE'
        ? (product.wholesale ?? product.retail ?? null)
        : (product.retail ?? product.wholesale ?? null)

      // Is this exact Last Price approved for THIS shop at the current revision?
      const lastApprovedValid = priceInList(approvedPrices, lastPrice)

      // Condition C: price changed yesterday — requires approval unless this
      // shop already has an approval at the CURRENT revision for this price.
      const priceChangedYesterday = productPriceChangedYesterday(product)
      if (priceChangedYesterday && !lastApprovedValid) {
        setShowLastPriceWarning(true)
        return
      }

      // Condition A: version mismatch
      const lastPriceIsStale = lastPriceVersion != null &&
        product.price_version != null &&
        lastPriceVersion !== product.price_version

      // Condition B: last price is below the customer's category price floor
      // (requires approval even if versioning info is absent — spec §7)
      const lastPriceBelowFloor = currentFloor != null && lastPrice < currentFloor - 0.001

      if ((lastPriceIsStale || lastPriceBelowFloor) && !lastApprovedValid) {
        setShowLastPriceWarning(true)
        return
      }
    }
    const opt = options.find((o) => o.type === type)
    onOverride(product.id, { priceType: type, finalRate: opt?.value ?? null })
  }
  // Reuse an approved shop price: stored as a CUSTOM rate (same as typing it).
  const selectApproved = (value) => {
    onOverride(product.id, { priceType: 'CUSTOM', finalRate: value })
  }
  const startEdit = () => {
    setDraft(String(finalRate ?? ''))
    setEditing(true)
  }
  const commitEdit = () => {
    const n = parseFloat(String(draft).replace(/[^0-9.]/g, ''))
    if (!isNaN(n) && n > 0) onOverride(product.id, { priceType: 'CUSTOM', finalRate: n })
    setEditing(false)
  }

  if (editing) {
    return (
      <span className="inline-flex items-center gap-1 text-[10px] font-semibold px-1.5 py-1 rounded-md border bg-white border-brand-300">
        <span className="opacity-70">₹</span>
        <input
          autoFocus
          type="number"
          inputMode="decimal"
          value={draft}
          onChange={(e) => setDraft(e.target.value)}
          onBlur={commitEdit}
          onKeyDown={(e) => e.key === 'Enter' && commitEdit()}
          className="w-14 text-[11px] outline-none border-b border-brand-300"
        />
      </span>
    )
  }

  // ── Inline approval banner ──────────────────────────────────────────────
  // Compute whether the CURRENTLY ACTIVE price (whatever is selected right now,
  // including auto-defaulted LAST) requires Admin approval but has no valid
  // approval yet. This fires regardless of how the price got selected —
  // user click, auto-default, or custom entry — fixing the bug where LAST was
  // auto-selected as default below retail with no visible approval action.
  //
  // Uses the same logic as selectType() / chip rendering above, but applied to
  // the ACTIVE rate (finalRate) rather than just the LAST chip.
  const activeApprovalBannerState = (() => {
    // Only evaluate when the order is still editable (onRequestApproval present)
    if (!onRequestApproval) return null
    // boxMode: the billing price is WP (controlled by EditableBoxTag), not the LAST
    // chip. The LAST chip starts inactive and only becomes active if explicitly tapped.
    // No auto-approval-banner here — if the rep taps LAST, selectType() handles it.
    if (boxMode) return null

    const activeFinalRate = finalRate  // the price that will actually be charged
    if (activeFinalRate == null) return null

    const isLastType = activeType === 'LAST'

    // Condition C (price changed yesterday + LAST price auto-defaulted):
    // The rep never had a chance to see the selectType() guard because the price
    // was auto-defaulted to LAST. Show the approval banner immediately.
    // Already in pending state = rep already clicked Request Approval this session.
    if (isLastType && productPriceChangedYesterday(product) && !priceInList(approvedPrices, activeFinalRate)) {
      if (override?.lastPriceStale === true) return 'pending'
      const currentFloor = defaultPriceType === 'WHOLESALE'
        ? (product.wholesale ?? product.retail ?? null)
        : (product.retail ?? product.wholesale ?? null)
      return { isBelowFloor: false, versionMismatch: false, priceChangedYesterday: true, activeFinalRate, currentFloor }
    }

    // Category-aware floor: Wholesale customer → WP floor, Retail → RP floor.
    const currentFloor = defaultPriceType === 'WHOLESALE'
      ? (product.wholesale ?? product.retail ?? null)
      : (product.retail ?? product.wholesale ?? null)
    if (currentFloor == null) return null

    // Below-floor check (floor is category-specific, not always retail)
    const isBelowFloor = activeFinalRate < currentFloor - 0.001
    if (!isBelowFloor) return null

    // Valid only for THIS shop + current master price revision + exact price.
    const approvalValid = priceInList(approvedPrices, activeFinalRate)

    if (approvalValid) return null  // valid approval — no banner needed

    // Determine if this is a stale-LAST scenario (version mismatch on top of
    // below-retail). We mark lastPriceStale=true so checkViolations can catch
    // the edge case where a stale Last is ABOVE the new floor (price decreased).
    const versionMismatch = isLastType &&
      lastPriceVersion != null &&
      product.price_version != null &&
      lastPriceVersion !== product.price_version

    // Already in pending state (rep already clicked Request Approval this session)
    if (override?.lastPriceStale === true) return 'pending'

    return { isBelowFloor, versionMismatch, priceChangedYesterday: false, activeFinalRate, currentFloor }
  })()

  return (
    <>
    <div className="flex flex-wrap items-center gap-1">
      {options.map((o) => {
        const isActive = o.type === 'APPROVED'
          ? ((isCustom && samePrice(finalRate, o.value)) || (activeType === 'APPROVED' && samePrice(o.value, preferredApproved)))
          : (!isCustom && activeType === o.type)
        // Show amber ⚠ on LAST chip when approval is needed for this price.
        // Three conditions trigger it (matching selectType above):
        //   A) Version mismatch — price_version changed since last price was set
        //   B) Last price is below current retail floor
        //   C) Price changed yesterday — always requires approval regardless of value
        // Conditions A and B are suppressed when a valid per-shop OR product-level
        // approval exists. Condition C is never suppressed.
        if (o.type === 'LAST' && lastPrice != null) {
          const priceVer = product.price_version ?? 1
          // Category-aware floor for chip warning ⚠ — same rule as selectType().
          const currentFloor = defaultPriceType === 'WHOLESALE'
            ? (product.wholesale ?? product.retail ?? null)
            : (product.retail ?? product.wholesale ?? null)
          const chipApprovalValid = priceInList(approvedPrices, lastPrice)
          const chipPriceChangedYesterday = productPriceChangedYesterday(product) && !chipApprovalValid
          const chipPriceIsStale = lastPriceVersion != null &&
            product.price_version != null &&
            lastPriceVersion !== product.price_version
          const chipBelowFloor = currentFloor != null && lastPrice < currentFloor - 0.001
          var lastPriceNeedsApproval = chipPriceChangedYesterday || ((chipPriceIsStale || chipBelowFloor) && !chipApprovalValid)
        } else {
          var lastPriceNeedsApproval = false  // eslint-disable-line no-redeclare
        }
        return (
          <button
            key={`${o.type}-${o.value}`}
            type="button"
            onClick={() => (o.type === 'APPROVED' ? selectApproved(o.value) : selectType(o.type))}
            className={`text-[10px] leading-none font-semibold px-1.5 py-1 rounded-md border ${
              isActive
                ? (o.type === 'LAST' || o.type === 'APPROVED'
                    ? 'bg-emerald-600 border-emerald-600 text-white'
                    : 'bg-brand-600 border-brand-600 text-white')
                : (lastPriceNeedsApproval
                    ? 'bg-amber-50 border-amber-300 text-amber-800'
                    : o.type === 'LAST' || o.type === 'APPROVED'
                    ? 'bg-emerald-50 border-emerald-300 text-emerald-700'
                    : 'bg-slate-50 border-slate-200 text-slate-600')
            }`}
          >
            {o.type === 'WHOLESALE' ? 'WP' : o.type === 'RETAIL' ? 'RP' : o.type === 'LAST' ? 'Last' : o.type === 'APPROVED' ? '✓ Approved' : 'MRP'} ₹{o.value}
            {lastPriceNeedsApproval && ' ⚠'}
          </button>
        )
      })}
      {/* Custom pencil is hidden in schemeOnly mode — scheme products use the
          BR/NR editable tags for custom pricing; the LAST chip here is for
          one-tap reuse of the previous price only. */}
      {!schemeOnly && (
        <button
          type="button"
          onClick={startEdit}
          className={`text-[10px] leading-none font-semibold px-1.5 py-1 rounded-md border ${
            isCustom && !priceInList(approvedPrices, finalRate)
              ? 'bg-amber-50 border-amber-300 text-amber-800'
              : 'bg-white border-dashed border-slate-300 text-slate-400'
          }`}
        >
          {isCustom && !priceInList(approvedPrices, finalRate) ? `✎ ₹${finalRate}` : '✎ Custom'}
        </button>
      )}
    </div>

    {/* ── Inline Approval Banner ───────────────────────────────────────────
        Shows below the price chips whenever the CURRENTLY ACTIVE price is
        below retail and has no valid approval — regardless of whether it
        was set by clicking a chip or auto-defaulted (the main bug fix).

        Two states:
          'pending' — rep already clicked Request Approval this session
          object    — needs approval, show action button                      */}
    {activeApprovalBannerState === 'pending' && (
      <div className="mt-2 rounded-xl bg-amber-50 border border-amber-200 px-3 py-2.5 flex items-center gap-2">
        <span className="text-amber-500 text-base leading-none">⏳</span>
        <div className="min-w-0">
          <p className="text-[11px] font-bold text-amber-800 leading-tight">Approval Pending</p>
          <p className="text-[10px] text-amber-700 leading-tight mt-0.5">Admin has been notified. You can still submit the order.</p>
        </div>
      </div>
    )}
    {activeApprovalBannerState && activeApprovalBannerState !== 'pending' && (
      <div className="mt-2 rounded-xl bg-red-50 border border-red-200 px-3 py-2.5">
        <div className="flex items-center gap-1.5 mb-2">
          <span className="text-red-500 text-base leading-none">⚠</span>
          <p className="text-[11px] font-bold text-red-800 leading-tight">Admin Approval Required</p>
        </div>
        <p className="text-[10px] text-red-700 leading-snug mb-2.5">
          {activeApprovalBannerState.priceChangedYesterday
            ? <>Price was updated yesterday. Admin must confirm the Last Price of <span className="font-bold">₹{activeApprovalBannerState.activeFinalRate}</span> is still valid for this customer.</>
            : <>Selected price <span className="font-bold">₹{activeApprovalBannerState.activeFinalRate}</span> is below the current {defaultPriceType === 'WHOLESALE' ? 'wholesale' : 'retail'} price of <span className="font-bold">₹{activeApprovalBannerState.currentFloor}</span>. Admin must approve this before billing.</>
          }
        </p>
        <button
          type="button"
          onClick={() => {
            onRequestApproval({
              priceType: activeType,
              finalRate: finalRate,
              lastPriceStale: true
            })
            // Apply the override with lastPriceStale so checkViolations picks it up
            onOverride(product.id, {
              ...(override || {}),
              priceType: activeType,
              finalRate: finalRate,
              lastPriceStale: true
            })
          }}
          className="w-full rounded-lg bg-red-600 text-white text-[11px] font-bold py-2 active:bg-red-700"
        >
          Request Admin Approval
        </button>
      </div>
    )}

    {/* ── Last Price Warning Modal ─────────────────────────────────────────
        Fires when rep taps LAST chip and the official price has increased.
        Two actions:
          1. Remove Product & Continue
          2. Request Admin Approval (keep rep's selected price, send for approval)
          3. Cancel — Go Back to Edit (rep adjusts price themselves)          */}
    {showLastPriceWarning && (() => {
      // Category-aware current floor: wholesale customer → WP, retail customer → RP.
      // Previously hardcoded to product.retail, which showed the wrong "current price"
      // and calculated a wrong % change for wholesale customers in this modal.
      const currentFloor = defaultPriceType === 'WHOLESALE'
        ? (product.wholesale ?? product.retail ?? 0)
        : (product.retail ?? product.wholesale ?? 0)
      const diff = currentFloor - lastPrice
      const absPct = lastPrice > 0 ? Math.abs(diff / lastPrice) * 100 : 0
      const priceWentUp = diff > 0.001
      const priceWentDown = diff < -0.001
      // Condition C: price changed yesterday is the trigger (may or may not be a floor issue)
      const changedYesterdayTrigger = productPriceChangedYesterday(product)
      return (
        <div className="fixed inset-0 z-[100] bg-black/50 flex items-end sm:items-center justify-center px-0 sm:px-4">
          <div className="bg-white w-full sm:max-w-sm rounded-t-3xl sm:rounded-3xl p-5 shadow-2xl max-h-[92vh] overflow-y-auto">
            <div className="text-center mb-3">
              <div className="text-3xl mb-1.5">⚠️</div>
              <p className="font-bold text-slate-800 text-base">
                {changedYesterdayTrigger ? 'Price Changed Yesterday' : 'Price Has Been Revised'}
              </p>
              <p className="text-sm text-slate-500 mt-0.5 truncate px-2">{product.name}</p>
            </div>

            {/* Price comparison */}
            <div className="rounded-xl bg-amber-50 border border-amber-200 p-3 text-sm mb-4 space-y-1.5">
              <div className="flex justify-between items-center">
                <span className="text-slate-500">Last Price</span>
                <span className="font-bold text-purple-700">₹{lastPrice}</span>
              </div>
              <div className="flex justify-between items-center">
                <span className="text-slate-500">Current Price</span>
                <span className="font-bold text-slate-800">₹{currentFloor}</span>
              </div>
              {changedYesterdayTrigger ? (
                <div className="flex justify-between items-center border-t border-amber-200 pt-1.5 mt-1">
                  <span className="text-slate-500 text-[11px]">Price updated yesterday — Admin confirmation needed</span>
                </div>
              ) : (
                <div className="flex justify-between items-center border-t border-amber-200 pt-1.5 mt-1">
                  <span className="text-slate-500">Change</span>
                  <span className={`font-bold ${priceWentUp ? 'text-red-700' : priceWentDown ? 'text-emerald-700' : 'text-slate-600'}`}>
                    {priceWentUp ? '+' : ''}{diff.toFixed(2)} ({priceWentUp ? '+' : priceWentDown ? '-' : ''}{absPct.toFixed(1)}%)
                  </span>
                </div>
              )}
            </div>

            <div className="space-y-2.5">
              {/* Option 1: Remove */}
              <button
                onClick={() => {
                  setShowLastPriceWarning(false)
                  setSelectedRecommendedPrice(null)
                  onRemoveProduct?.()
                }}
                className="w-full rounded-2xl border-2 border-slate-200 py-3 text-sm font-bold text-slate-700 active:bg-slate-50"
              >
                Remove Product &amp; Continue
              </button>

              {/* Option 2: Request Admin Approval — keep rep's selected price as-is */}
              <button
                onClick={() => {
                  setShowLastPriceWarning(false)
                  setSelectedRecommendedPrice(null)
                  // Apply LAST price — evaluatePriceApproval at saveCloudOrder
                  // time will detect it's below floor and mark bill pending_approval.
                  // Also flag lastPriceStale: true so checkViolations can catch the
                  // case where the stale Last Price is ABOVE the new current floor
                  // (e.g. price decreased: old ₹115, new ₹110). Without this flag,
                  // evaluatePriceApproval wouldn't fire on that case since ₹115 > ₹110
                  // doesn't trigger the "price below floor" rule — but it's still a
                  // stale price that needs Admin sign-off.
                  const opt = options.find((o) => o.type === 'LAST')
                  onOverride(product.id, { priceType: 'LAST', finalRate: opt?.value ?? lastPrice, lastPriceStale: true })
                }}
                className="w-full rounded-2xl bg-amber-500 text-white py-3 text-sm font-bold active:bg-amber-600"
              >
                Request Admin Approval
              </button>

              <button
                onClick={() => {
                  setShowLastPriceWarning(false)
                  setSelectedRecommendedPrice(null)
                }}
                className="w-full text-sm text-slate-400 py-1.5 hover:text-slate-600"
              >
                Cancel — Go Back to Edit
              </button>
            </div>
          </div>
        </div>
      )
    })()}
    </>
  )
}

/**
 * Product row. Scheme products show BR/NR; all others show RP/WP.
 * Layout is tuned for one-hand use on a phone.
 */
// ── v234: LOCKED shop price ───────────────────────────────────────────────
// Shown instead of every price control (chips, BR/NR, Box rate) when this shop
// has an Admin-approved price for the product at the current master price.
// The rep cannot pick another price; "Request new price" sends a different
// price to Admin (the line is held for approval). If Admin approves it, it
// becomes the shop's new locked price. An Excel price update releases the lock.
function LockedShopPrice({ product, lockedPrice, override, onOverride }) {
  const [editing, setEditing] = useState(false)
  const [val, setVal] = useState('')
  const requesting = override?.priceType === 'REQUEST' && override?.finalRate != null
    && !samePrice(override.finalRate, lockedPrice)
  const cancel = () => onOverride(product.id, { priceType: null, finalRate: null })
  const send = () => {
    const n = parseFloat(val)
    if (!(n > 0) || toPaise(n) === toPaise(lockedPrice)) return
    onOverride(product.id, { priceType: 'REQUEST', finalRate: Math.round(n * 100) / 100 })
    setEditing(false)
  }
  return (
    <div className="w-full mt-1">
      <div className="flex flex-wrap items-center gap-1.5">
        <span className={`text-[11px] leading-none font-bold px-2 py-1 rounded-md border ${requesting ? 'bg-white border-emerald-300 text-emerald-700 line-through' : 'bg-emerald-600 border-emerald-600 text-white'}`}>
          🔒 Approved {formatRupee(lockedPrice)}
        </span>
        {requesting ? (
          <>
            <span className="text-[11px] leading-none font-bold px-2 py-1 rounded-md border bg-amber-50 border-amber-300 text-amber-800">
              Requested {formatRupee(override.finalRate)} · needs Admin approval
            </span>
            <button type="button" onClick={cancel} className="text-[10px] font-semibold text-slate-500 underline">Cancel request</button>
          </>
        ) : editing ? (
          <span className="inline-flex items-center gap-1">
            <input
              type="number" inputMode="decimal" min="0" step="0.01" autoFocus
              value={val} onChange={(e) => setVal(e.target.value)}
              onKeyDown={(e) => { if (e.key === 'Enter') send(); if (e.key === 'Escape') setEditing(false) }}
              placeholder="New price"
              className="w-20 text-[11px] px-1.5 py-1 rounded-md border border-slate-300"
            />
            <button type="button" onClick={send} className="text-[10px] font-bold px-2 py-1 rounded-md bg-amber-500 text-white">Request</button>
            <button type="button" onClick={() => setEditing(false)} className="text-[10px] font-semibold text-slate-500 underline">Cancel</button>
          </span>
        ) : (
          <button type="button" onClick={() => { setVal(''); setEditing(true) }} className="text-[10px] font-semibold text-brand-700 underline">
            Request new price
          </button>
        )}
      </div>
      <p className="text-[10px] text-slate-400 mt-1">Locked for this shop until the next price update.</p>
    </div>
  )
}

function ProductCard({ product, qty, unit, onQty, onUnit, override, onOverride, lastPrice, lastPriceVersion, approvedPrices, defaultPriceType, inventory, onRemoveProduct, onRequestApproval }) {
  const selected = qty > 0
  const units = availableUnits(product)
  const stockStatus = inventoryStatus(inventory)
  const badge = schemeBadge(product.slabs)
  const hasScheme = !!badge
  // Defaults ON (per spec) — only OFF when the rep has explicitly toggled it
  // for this order/line. This never touches the product's own configured
  // scheme; it's purely a per-order-line exception held in `override`.
  const schemeOff = override?.schemeEnabled === false

  // BOX selected: this line bills at the master Wholesale Price regardless of
  // customer category (see the rate tags below and the matching rule in
  // OrderPage's finalSellingPrice).
  const boxSelected = unit === 'Box'

  // Scheme must be calculated on the PIECES actually ordered, not on the raw
  // entered number. Entering 1 Box of a 24-piece product with a 6+1 scheme is
  // 24 pieces -> 4 free, but calculating on the entered "1" would find no
  // scheme at all. The order itself already converts to pieces before saving,
  // so computing on the entered value here made the card disagree with what
  // was actually billed.
  const pieces = selected ? toPieces(product, qty, unit) : 0
  const result = selected && !schemeOff ? calculateScheme(pieces, product.slabs) : null

  // The rate the scheme works on top of: WP when Box is selected, otherwise
  // the product's base rate. This keeps the displayed Net Rate consistent with
  // the price the line will actually bill at.
  const rateBasis = boxSelected ? (override?.boxRate != null ? override.boxRate : product.wholesale) : product.base
  const currentNet =
    result?.slab && rateBasis != null && rateBasis !== ''
      ? netRate(rateBasis, result.slab.buy, result.slab.free)
      : null

  return (
    <div
      className={`rounded-2xl bg-white shadow-card px-3 py-2.5 border ${
        selected ? 'border-brand-500' : 'border-transparent'
      }`}
    >
      {/* Name */}
      <p className="text-[14px] leading-snug font-medium text-slate-800 break-words">
        {product.name}
      </p>

      {/* Brand + scheme + price tags, all compact */}
      <div className="flex flex-wrap items-center gap-1 mt-1.5">
        {/* Live stock status. Neutral "Stock Not Updated" when the Purchase
            Manager hasn't initialized this product — never red/orange/green,
            never shown as 0. Otherwise a small colored pill with the count. */}
        {stockStatus.state === 'NOT_INITIALIZED' ? (
          <span className="text-[10px] leading-none font-semibold text-slate-400 bg-slate-50 border border-slate-200 px-1.5 py-1 rounded-md">
            Stock Not Updated
          </span>
        ) : (
          <span className={`text-[10px] leading-none font-semibold px-1.5 py-1 rounded-md border ${
            stockStatus.state === 'OUT' ? 'text-red-700 bg-red-50 border-red-200'
              : stockStatus.state === 'LOW' ? 'text-amber-700 bg-amber-50 border-amber-200'
              : 'text-emerald-700 bg-emerald-50 border-emerald-200'
          }`}>
            {STATUS_DOT[stockStatus.state]} {stockStatus.label} · {stockStatus.stock}
          </span>
        )}

        {hasScheme && (
          <span className="text-[10px] leading-none font-semibold text-amber-700 bg-amber-50 border border-amber-200 px-1.5 py-1 rounded-md">
            🎁 {badge}
          </span>
        )}

        {/* MRP — shown only when a value exists (no placeholder otherwise). */}
        <Tag label="MRP" value={product.mrp} />

        {approvedPrices?.length > 0 ? (
          <LockedShopPrice product={product} lockedPrice={approvedPrices[0]} override={override} onOverride={onOverride} />
        ) : hasScheme ? (
          <>
            {boxSelected ? (
              // BOX on a scheme product: the line bills at the master
              // Wholesale Price, so show that as the rate basis rather than
              // the editable base rate. Now editable (pencil icon) — a
              // custom value writes to its OWN dedicated override (boxRate),
              // deliberately kept separate from the Piece-based finalRate
              // override the normal price selector uses. If it reused
              // finalRate, a custom Box price would leak into Piece pricing
              // the moment the rep switched the unit back, since nothing
              // clears that override on a unit change — boxRate is only ever
              // consulted while Box is selected, so switching back to Piece
              // cleanly reverts to normal pricing with no cross-contamination.
              // The NR tag below still reflects this same WP (custom or
              // master) as its rate basis, and the scheme's free quantity is
              // still calculated on the converted pieces — so what the card
              // shows and what the order bills keep agreeing.
              <EditableBoxTag
                value={override?.boxRate != null ? override.boxRate : product.wholesale}
                overridden={override?.boxRate != null}
                onChange={(v) => onOverride(product.id, { boxRate: v })}
              />
            ) : (
              <EditableTag
                label="BR"
                value={override?.base != null ? override.base : product.base}
                overridden={override?.base != null}
                onChange={(v) => onOverride(product.id, { base: v })}
              />
            )}
            {schemeOff ? (
              // Scheme OFF: the Net Rate no longer applies (there are no free
              // units to average in), so show the product's Wholesale Price
              // from the master file instead. Read-only — it is a master
              // value, not a per-order override.
              //
              // Rendered with an explicit dash when the master file has no
              // wholesale value for this product, rather than using <Tag>
              // (which hides itself when empty). Silently showing nothing made
              // it look like the feature was broken when the real cause was a
              // blank Wholesale column in the master file.
              <span className="inline-flex items-baseline gap-0.5 text-[10px] leading-none font-semibold px-1.5 py-1 rounded-md border bg-slate-50 border-slate-200 text-slate-600">
                <span className="opacity-70">WP</span>
                {product.wholesale != null && product.wholesale !== ''
                  ? <span>₹{product.wholesale}</span>
                  : <span className="text-amber-600">—</span>}
              </span>
            ) : (
              <EditableTag
                label="NR"
                value={override?.net != null ? override.net : currentNet}
                overridden={override?.net != null}
                accent
                onChange={(v) => onOverride(product.id, { net: v })}
              />
            )}
            {/* LAST chip for scheme products — shown when this customer has a
                previous verified purchase price. Scheme products skipped
                PriceSelector entirely (which is where LAST normally appears),
                so it was invisible for all scheme products regardless of history.
                The PriceSelector handles all approval logic (version mismatch,
                below-floor banner) identically to non-scheme products. */}
            {!boxSelected && (
              <PriceSelector
                product={product}
                override={override}
                onOverride={onOverride}
                lastPrice={lastPrice}
                lastPriceVersion={lastPriceVersion}
                approvedPrices={approvedPrices}
                defaultPriceType={defaultPriceType}
                onRemoveProduct={onRemoveProduct}
                onRequestApproval={onRequestApproval}
                schemeOnly
                priceSetElsewhere={repSetPrice(override, product, unit)}
                unit={unit}
              />
            )}
          </>
        ) : unit === 'Box' ? (
          // BOX selected: shows the editable WP tag (bills at Wholesale Price)
          // plus a LAST chip when the customer has a previous purchase price.
          // The LAST chip uses schemeOnly mode so only the LAST button shows —
          // RP/WP chips are irrelevant here since Box always bills at WP. This
          // matches the scheme-product pattern (line above) for consistency:
          // rep can reuse their last agreed price even while Box is selected.
          // Switching back to Piece restores the full PriceSelector normally.
          <>
            <EditableBoxTag
              value={override?.boxRate != null ? override.boxRate : product.wholesale}
              overridden={override?.boxRate != null}
              onChange={(v) => onOverride(product.id, { boxRate: v })}
            />
            {lastPrice != null && (
              <PriceSelector
                product={product}
                override={override}
                onOverride={onOverride}
                lastPrice={lastPrice}
                lastPriceVersion={lastPriceVersion}
                approvedPrices={approvedPrices}
                defaultPriceType={defaultPriceType}
                onRemoveProduct={onRemoveProduct}
                onRequestApproval={onRequestApproval}
                schemeOnly
                boxMode
              />
            )}
          </>
        ) : (
          <PriceSelector product={product} override={override} onOverride={onOverride} lastPrice={lastPrice} lastPriceVersion={lastPriceVersion} approvedPrices={approvedPrices} defaultPriceType={defaultPriceType} onRemoveProduct={onRemoveProduct} onRequestApproval={onRequestApproval} priceSetElsewhere={repSetPrice(override, product, unit)} unit={unit} />
        )}
      </div>

      {/* ── Price Change Indicator (spec §11-14) ─────────────────────────── */}
      {/* Shows a small "PRICE CHANGED" badge when the product's retail or
          wholesale price changed within the last PRICE_CHANGED_RECENT_DAYS days.
          Uses price_changed_at (set by mergeUpdateCloudProducts on any retail/
          wholesale change). Does NOT show for metadata-only edits (name, image,
          stock, schemes) — those don't update price_changed_at.
          No percentage, no old/new comparison — just the badge (spec §11). */}
      {(() => {
        if (!product.price_changed_at) return null
        const changedMs = new Date(product.price_changed_at).getTime()
        if (isNaN(changedMs)) return null
        const ageMs = Date.now() - changedMs
        const recentMs = PRICE_CHANGED_RECENT_DAYS * 24 * 60 * 60 * 1000
        if (ageMs > recentMs) return null
        return (
          <div className="mt-1.5">
            <span className="inline-flex items-center text-[10px] leading-none font-bold px-1.5 py-1 rounded-md border text-amber-700 bg-amber-50 border-amber-200">
              PRICE CHANGED
            </span>
          </div>
        )
      })()}

      {/* Controls */}
      <div className="flex items-center justify-between gap-2 mt-2">
        <select
          value={units.includes(unit) ? unit : 'Piece'}
          onChange={(e) => onUnit(product.id, e.target.value)}
          className="h-10 max-w-[10rem] rounded-lg border border-slate-200 bg-white pl-2 pr-1 text-xs text-slate-600 outline-none focus:border-brand-500"
          aria-label="Quantity type"
        >
          {units.map((u) => (
            <option key={u} value={u}>
              {unitOptionLabel(product, u)}
            </option>
          ))}
        </select>

        <QtyStepper qty={qty} onChange={(v) => onQty(product.id, v)} />
      </div>

      {/* Live scheme feedback + per-order Scheme ON/OFF toggle */}
      {selected && hasScheme && (
        <div className="flex items-center justify-between mt-1.5">
          <p className="text-[11px] font-medium">
            {schemeOff ? (
              <span className="text-slate-400">Scheme off — {qty} only, no free qty</span>
            ) : result.free > 0 ? (
              <span className="text-brand-700">
                ✓ {result.free} free
                {result.leftover > 0 && (
                  <span className="text-slate-400 font-normal"> · {result.leftover} no scheme</span>
                )}
              </span>
            ) : (
              <span className="text-slate-400">
                +{product.slabs[0][0] - qty} more → {product.slabs[0][1]} free
              </span>
            )}
          </p>
          <button
            type="button"
            onClick={() => onOverride(product.id, { schemeEnabled: schemeOff })}
            className={`shrink-0 text-[10px] font-bold px-2 py-1 rounded-full ${
              schemeOff ? 'bg-slate-100 text-slate-500' : 'bg-brand-50 text-brand-700'
            }`}
          >
            Scheme: {schemeOff ? 'OFF' : 'ON'}
          </button>
        </div>
      )}
    </div>
  )
}

export default memo(ProductCard)
