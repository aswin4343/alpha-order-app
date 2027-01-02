// ===========================================================================
// Truck loading — Stage 3: allocate boxes to slots (A1, A2, A3…), suggest a
// LIFO plan, tick boxes as loaded, check and confirm the trip.
//
// How the admin uses it:
//   • tap boxes (or "All" for a shop) in "Boxes by shop", then tap a slot on
//     the truck → the boxes go into that slot
//   • tap a slot with nothing selected → see / take out / tick its boxes
//   • "Suggest LIFO plan" fills the truck in reverse delivery order
// Every change goes through the database functions (capacity, one slot per
// box and locking are enforced there).
// ===========================================================================
import { useMemo, useState } from 'react'
import truckImg from '../../assets/delivery_truck.webp'

// Where the cargo box's inside sits in delivery_truck.webp (percent of the image).
const BOX = { left: 40.1, top: 15.8, width: 52.4, height: 46.0 }
import { suggestLoading, checkLifo } from '../../utils/lifoLoading.js'
import { applyTripPlan, assignTripBox, markTripBoxLoaded, confirmTrip, tripErrorText, PLANNING } from '../../utils/dispatchApi.js'

// One colour per delivery position (repeats after 10).
const SHOP_COLORS = [
  { bg: '#DBEAFE', border: '#3B82F6', text: '#1E3A8A' }, { bg: '#DCFCE7', border: '#22C55E', text: '#14532D' },
  { bg: '#FEF3C7', border: '#F59E0B', text: '#78350F' }, { bg: '#FCE7F3', border: '#EC4899', text: '#831843' },
  { bg: '#EDE9FE', border: '#8B5CF6', text: '#4C1D95' }, { bg: '#CFFAFE', border: '#06B6D4', text: '#164E63' },
  { bg: '#FFEDD5', border: '#F97316', text: '#7C2D12' }, { bg: '#E0E7FF', border: '#6366F1', text: '#312E81' },
  { bg: '#ECFCCB', border: '#84CC16', text: '#365314' }, { bg: '#FEE2E2', border: '#EF4444', text: '#7F1D1D' }
]
const colorFor = (seq) => SHOP_COLORS[(Math.max(1, seq) - 1) % SHOP_COLORS.length]
const shortName = (s) => {
  const words = String(s || '').replace(/[^A-Za-z0-9 &]/g, ' ').trim().split(/\s+/)
  return (words.slice(0, 2).join(' ') || '?').slice(0, 14)
}

export default function TruckLoader({ trip, stops, boxes, slots, busy, run }) {
  const [selected, setSelected] = useState(() => new Set())
  const [openSlot, setOpenSlot] = useState(null)
  const [mode, setMode] = useState('plan')          // plan | load
  const planning = PLANNING.includes(trip.status)

  const stopById = useMemo(() => new Map(stops.map((s) => [s.id, s])), [stops])
  const slotById = useMemo(() => new Map(slots.map((s) => [s.id, s])), [slots])
  const boxesBySlot = useMemo(() => {
    const m = new Map()
    for (const b of boxes) if (b.slot_id) { if (!m.has(b.slot_id)) m.set(b.slot_id, []); m.get(b.slot_id).push(b) }
    return m
  }, [boxes])

  // LIFO check on the current arrangement
  const lifoIssues = useMemo(() => checkLifo(boxes.filter((b) => b.slot_id && slotById.get(b.slot_id)).map((b) => {
    const st = stopById.get(b.stop_id); const sl = slotById.get(b.slot_id)
    return { id: b.id, shop: st?.shop_name || '', boxNo: b.box_no, of: st?.box_count || 0, slot: sl.slot_code, depth: sl.depth_rank, sequence: st?.delivery_sequence || 0 }
  })), [boxes, stopById, slotById])
  const blockedSlots = new Set(lifoIssues.map((i) => i.slot))
  const unplaced = boxes.filter((b) => !b.slot_id).length
  const qcWaiting = stops.reduce((t, st) => t + (st.qcWaiting || 0), 0)
  const notLoaded = boxes.filter((b) => b.status !== 'loaded' && b.status !== 'unloaded').length

  const toggle = (id) => setSelected((cur) => { const n = new Set(cur); n.has(id) ? n.delete(id) : n.add(id); return n })
  const selectShop = (stopId, onlyUnplaced) => setSelected(new Set(boxes.filter((b) => b.stop_id === stopId && (!onlyUnplaced || !b.slot_id)).map((b) => b.id)))

  // Put the selected boxes into a slot (one by one, so capacity is checked each time).
  const putInSlot = (slot) => {
    const ids = [...selected].filter((id) => boxes.find((b) => b.id === id)?.slot_id !== slot.id)
    setSelected(new Set())
    if (!ids.length) return
    run(async () => {
      const done = []
      for (const id of ids) {
        try {
          // eslint-disable-next-line no-await-in-loop
          await assignTripBox(id, slot.id); done.push(id)
        } catch (e) {
          throw new Error(`${done.length} of ${ids.length} box(es) put in ${slot.slot_code}. ${tripErrorText(e)}`)
        }
      }
    })
  }
  const onSlot = (slot) => {
    if (planning && selected.size) putInSlot(slot)
    else setOpenSlot(slot)
  }

  const suggest = () => {
    if (boxes.some((b) => b.slot_id) && !window.confirm('Replace the current slot allocation with a suggested LIFO plan?')) return
    const res = suggestLoading(
      stops.map((s) => ({ id: s.id, shop: s.shop_name, sequence: s.delivery_sequence, boxes: s.box_count })),
      slots.map((s) => ({ code: s.slot_code, depth: s.depth_rank, position: s.position_no, capacity: s.capacity_boxes })),
      { mixShops: !!trip.allow_mixing }
    )
    const codeToId = new Map(slots.map((s) => [s.slot_code, s.id]))
    const plan = []
    const placed = new Set()
    for (const p of res.boxes) {
      const box = boxes.find((b) => b.stop_id === p.stopId && b.box_no === p.boxNo)
      if (box) { plan.push({ box: box.id, slot: codeToId.get(p.slot), load: p.loadSequence }); placed.add(box.id) }
    }
    for (const b of boxes) if (!placed.has(b.id)) plan.push({ box: b.id, slot: null, load: null })
    run(async () => {
      await applyTripPlan(trip.id, plan)
      if (res.problems.length) alert(`Not everything fits:\n${res.problems.slice(0, 6).join('\n')}${res.problems.length > 6 ? `\n…and ${res.problems.length - 6} more` : ''}`)
    })
  }
  const clearAll = () => {
    if (!window.confirm('Take every box out of its slot?')) return
    run(() => applyTripPlan(trip.id, boxes.map((b) => ({ box: b.id, slot: null, load: null }))))
  }
  const doConfirm = () => run(async () => {
    let problems = await confirmTrip(trip.id)
    const lifoOnly = problems?.length === 1 && /LIFO/.test(problems[0])
    if (lifoOnly) {
      const reason = window.prompt(`${problems[0]}.\nConfirm anyway? Type the reason (it goes in the log):`)
      if (!reason || !reason.trim()) return
      problems = await confirmTrip(trip.id, reason.trim())
    }
    if (problems?.length) alert(`Can't confirm yet:\n• ${problems.join('\n• ')}`)
  })

  // Rows drawn cab-left → rear-door-right: deepest row first.
  const rows = useMemo(() => {
    const labels = [...new Set(slots.map((s) => s.row_label))]
    return labels
      .map((l) => ({ label: l, depth: slots.find((s) => s.row_label === l).depth_rank, slots: slots.filter((s) => s.row_label === l).sort((a, b) => a.position_no - b.position_no) }))
      .sort((a, b) => b.depth - a.depth)
  }, [slots])
  const positions = Math.max(1, ...slots.map((s) => s.position_no))


  // Load order from where the boxes are now: deepest slot first; at the same
  // depth, later deliveries first (so a manual move never leaves a stale order).
  const loadOrder = [...boxes].filter((b) => b.slot_id).sort((a, b) =>
    (slotById.get(b.slot_id)?.depth_rank || 0) - (slotById.get(a.slot_id)?.depth_rank || 0) ||
    (stopById.get(b.stop_id)?.delivery_sequence || 0) - (stopById.get(a.stop_id)?.delivery_sequence || 0) ||
    (slotById.get(a.slot_id)?.position_no || 0) - (slotById.get(b.slot_id)?.position_no || 0) ||
    a.box_no - b.box_no)

  if (!slots.length) return <p className="text-sm text-slate-400">This vehicle has no slots. Set them up under Vehicles.</p>

  return (
    <div>
      {/* Toolbar */}
      <div className="flex flex-wrap items-center gap-2 mb-2">
        <div className="inline-flex rounded-lg border border-slate-200 p-0.5">
          {[['plan', 'Allocate'], ['load', 'Load list']].map(([v, l]) => (
            <button key={v} onClick={() => setMode(v)} className={`px-3 py-1.5 rounded-md text-xs font-bold ${mode === v ? 'bg-brand-600 text-white' : 'text-slate-600'}`}>{l}</button>
          ))}
        </div>
        <div className="flex-1" />
        {planning && stops.length > 0 && (
          <>
            <button onClick={suggest} disabled={busy} className="rounded-lg bg-indigo-600 text-white px-3 py-1.5 text-xs font-bold disabled:bg-slate-300">✨ Suggest LIFO plan</button>
            {boxes.some((b) => b.slot_id) && <button onClick={clearAll} disabled={busy} className="rounded-lg border border-slate-200 px-3 py-1.5 text-xs font-semibold text-slate-600">Clear slots</button>}
          </>
        )}
      </div>
      {planning && selected.size > 0 && (
        <div className="mb-2 rounded-lg bg-indigo-50 border border-indigo-200 px-3 py-2 text-xs text-indigo-800 flex items-center gap-2">
          <span className="flex-1"><b>{selected.size} box{selected.size === 1 ? '' : 'es'} selected.</b> Tap a slot on the truck to put {selected.size === 1 ? 'it' : 'them'} there.</span>
          <button onClick={() => run(async () => { const ids = [...selected]; setSelected(new Set()); for (const id of ids) { /* eslint-disable-next-line no-await-in-loop */ await assignTripBox(id, null) } })}
            className="font-bold text-red-600">Take out</button>
          <button onClick={() => setSelected(new Set())} className="font-bold text-slate-500">Clear</button>
        </div>
      )}

      {/* Truck: photo with the live slot grid over its cargo box */}
      <div className="overflow-x-auto pb-1">
        <div className="relative mx-auto select-none" style={{ minWidth: 760, maxWidth: 1100 }}>
          <img src={truckImg} alt="" className="w-full h-auto block pointer-events-none" draggable="false" />
          {/* row letters above the box (A at the rear door) */}
          <div className="absolute flex" style={{ left: `${BOX.left}%`, width: `${BOX.width}%`, top: `${BOX.top - 9}%`, gap: '1%' }}>
            {rows.map((r) => (
              <div key={r.label} className="flex-1 flex justify-center">
                <span className="rounded-md bg-slate-700 text-white text-[11px] font-bold px-2.5 py-0.5 shadow">{r.label}</span>
              </div>
            ))}
          </div>
          {/* slot numbers down the side */}
          <div className="absolute flex flex-col" style={{ left: `${BOX.left - 3.2}%`, top: `${BOX.top}%`, height: `${BOX.height}%`, gap: '2%' }}>
            {Array.from({ length: positions }, (_, i) => (
              <div key={i} className="flex-1 flex items-center">
                <span className="rounded-md bg-slate-700 text-white text-[11px] font-bold h-6 w-6 flex items-center justify-center shadow">{i + 1}</span>
              </div>
            ))}
          </div>
          {/* the slots */}
          <div className="absolute grid" style={{
            left: `${BOX.left}%`, top: `${BOX.top}%`, width: `${BOX.width}%`, height: `${BOX.height}%`,
            gridTemplateColumns: `repeat(${rows.length}, minmax(0, 1fr))`, gridTemplateRows: `repeat(${positions}, minmax(0, 1fr))`,
            columnGap: '1%', rowGap: '2%'
          }}>
            {rows.map((r, ci) => Array.from({ length: positions }, (_, i) => {
              const s = r.slots.find((x) => x.position_no === i + 1)
              const style = { gridColumn: ci + 1, gridRow: i + 1 }
              if (!s) return <div key={r.label + i} style={style} />
              return (
                <div key={s.id} style={style} className="min-w-0 min-h-0">
                  <Slot slot={s} boxes={boxesBySlot.get(s.id) || []} stopById={stopById} blocked={blockedSlots.has(s.slot_code)}
                    target={planning && selected.size > 0} onClick={() => onSlot(s)} />
                </div>
              )
            }))}
          </div>
          <span className="absolute rounded-md bg-slate-700 text-white text-[9px] font-bold tracking-wider px-0.5 py-1.5 shadow" style={{ left: `${BOX.left + BOX.width + 3.4}%`, top: `${BOX.top + BOX.height / 2}%`, writingMode: 'vertical-rl', transform: 'translateY(-50%)' }}>REAR DOOR</span>
        </div>
      </div>
      <p className="text-[11px] text-slate-400 mt-1">Cab on the left, rear door on the right. Row A is unloaded first, so the first delivery belongs there.</p>

      {/* Checks */}
      <div className="mt-3 grid gap-2 sm:grid-cols-5">
        <Check ok={qcWaiting === 0 && stops.length > 0} label={!stops.length ? 'No shops yet' : qcWaiting === 0 ? 'QC done' : `${qcWaiting} bill(s) waiting for QC`} />
        <Check ok={boxes.length > 0 && unplaced === 0} label={!boxes.length ? 'No boxes yet' : unplaced === 0 ? 'All boxes in slots' : `${unplaced} box(es) not in a slot`} />
        <Check ok={boxes.length > 0 && lifoIssues.length === 0} label={lifoIssues.length === 0 ? 'LIFO order OK' : `${lifoIssues.length} box(es) blocked`} />
        <Check ok={boxes.length > 0 && notLoaded === 0} label={!boxes.length ? 'Nothing loaded' : notLoaded === 0 ? 'All boxes loaded' : `${notLoaded} box(es) not loaded`} />
        <Check ok={!!trip.driver_id} label={trip.driver_id ? 'Driver set' : 'No driver'} />
      </div>
      {lifoIssues.length > 0 && (
        <p className="text-[11px] text-red-600 mt-1">
          {lifoIssues.slice(0, 3).map((i) => `${shortName(i.box)} in ${i.slot} is behind stop ${i.blockedBySequence}`).join(' · ')}{lifoIssues.length > 3 ? ' …' : ''}
        </p>
      )}

      {mode === 'plan' ? (
        <BoxesByShop stops={stops} boxes={boxes} slotById={slotById} selected={selected} planning={planning}
          toggle={toggle} selectShop={selectShop} />
      ) : (
        <LoadList loadOrder={loadOrder} stopById={stopById} slotById={slotById} planning={planning} busy={busy}
          onTick={(b) => run(() => markTripBoxLoaded(b.id, b.status !== 'loaded'))} />
      )}

      {planning && (
        <div className="mt-3 flex justify-end">
          <button onClick={doConfirm} disabled={busy || !boxes.length}
            className="rounded-lg bg-brand-600 text-white px-5 py-2.5 text-sm font-bold disabled:bg-slate-300">✓ Confirm loading &amp; dispatch</button>
        </div>
      )}
      {!planning && trip.status !== 'cancelled' && (
        <p className="mt-3 rounded-lg bg-indigo-50 border border-indigo-200 text-indigo-800 text-xs p-2.5">
          Confirmed{trip.confirmed_at ? ` ${new Date(trip.confirmed_at).toLocaleString('en-IN')}` : ''}. The plan is locked; the driver sees it. {trip.lifo_override ? `LIFO override: ${trip.lifo_override}` : ''}
        </p>
      )}

      {openSlot && (
        <SlotDialog slot={openSlot} boxes={boxesBySlot.get(openSlot.id) || []} stopById={stopById} planning={planning} busy={busy}
          confirmed={['confirmed', 'in_transit'].includes(trip.status)}
          onClose={() => setOpenSlot(null)}
          onTakeOut={(b, reason) => { setOpenSlot(null); run(() => assignTripBox(b.id, null, reason)) }}
          onTick={(b) => { run(() => markTripBoxLoaded(b.id, b.status !== 'loaded')) }} />
      )}
    </div>
  )
}

function Slot({ slot, boxes, stopById, blocked, target, onClick }) {
  const used = boxes.filter((b) => b.status !== 'unloaded').length
  const byStop = new Map()
  for (const b of boxes) { const k = b.stop_id; byStop.set(k, (byStop.get(k) || 0) + 1) }
  const first = [...byStop.keys()][0]
  const c = first ? colorFor(stopById.get(first)?.delivery_sequence || 1) : null
  const full = used >= slot.capacity_boxes
  const allUnloaded = boxes.length > 0 && used === 0
  const filled = used > 0
  return (
    <button onClick={onClick}
      className={`w-full h-full rounded-md border text-left p-1.5 flex flex-col overflow-hidden transition hover:shadow-md ${target ? 'hover:border-slate-900' : ''}`}
      style={{
        background: filled ? `repeating-linear-gradient(135deg, ${c.bg} 0 7px, #FFFFFF 7px 14px)` : 'rgba(255,255,255,0.78)',
        borderColor: blocked ? '#DC2626' : filled ? c.border : 'rgba(255,255,255,0.95)',
        borderWidth: blocked || filled ? 2 : 1
      }}>
      <span className="flex items-center justify-between w-full">
        <span className="text-[11px] font-semibold text-slate-500">{slot.slot_code}</span>
        {filled && <span className="h-2 w-2 rounded-full" style={{ background: blocked ? '#DC2626' : c.border }} />}
      </span>
      {filled ? (
        <>
          <span className="mt-auto text-[10px] text-slate-500">{used}/{slot.capacity_boxes} box{slot.capacity_boxes === 1 ? '' : 'es'}{full ? ' · full' : ''}</span>
          {[...byStop.entries()].slice(0, 2).map(([sid, n]) => {
            const st = stopById.get(sid)
            return <span key={sid} className="text-[11px] font-bold text-slate-800 leading-tight truncate w-full">#{st?.delivery_sequence} {shortName(st?.shop_name)} ×{n}</span>
          })}
          {byStop.size > 2 && <span className="text-[10px] text-slate-500">+{byStop.size - 2} more</span>}
        </>
      ) : allUnloaded ? (
        <span className="m-auto text-[11px] font-bold text-green-700">Unloaded</span>
      ) : (
        <span className={`m-auto h-6 w-6 rounded-full flex items-center justify-center text-sm ${target ? 'bg-slate-900 text-white' : 'border border-slate-300 text-slate-400'}`}>+</span>
      )}
    </button>
  )
}

function Check({ ok, label }) {
  return <div className={`rounded-lg px-2.5 py-1.5 text-xs font-semibold ${ok ? 'bg-green-50 text-green-700' : 'bg-amber-50 text-amber-800'}`}>{ok ? '✓' : '!'} {label}</div>
}

function BoxesByShop({ stops, boxes, slotById, selected, planning, toggle, selectShop }) {
  return (
    <div className="mt-3">
      <p className="text-sm font-bold text-slate-800 mb-1">Boxes by shop</p>
      {planning && <p className="text-[11px] text-slate-400 mb-2">Tap boxes (or “All”) and then a slot on the truck.</p>}
      <div className="space-y-1.5">
        {stops.map((s) => {
          const c = colorFor(s.delivery_sequence)
          const mine = boxes.filter((b) => b.stop_id === s.id).sort((a, b) => a.box_no - b.box_no)
          const left = mine.filter((b) => !b.slot_id).length
          return (
            <div key={s.id} className="rounded-lg border px-2.5 py-2" style={{ borderColor: c.border, background: '#fff' }}>
              <div className="flex items-center gap-2 mb-1.5">
                <span className="h-6 w-6 rounded-md text-xs font-bold flex items-center justify-center shrink-0" style={{ background: c.bg, color: c.text }}>{s.delivery_sequence}</span>
                <span className="text-sm font-semibold text-slate-800 truncate flex-1">{s.shop_name}</span>
                <span className="text-[11px] text-slate-500 shrink-0">{left ? `${left} not placed` : 'all placed'}</span>
                {planning && (
                  <button onClick={() => selectShop(s.id, left > 0)} className="text-[11px] font-bold text-indigo-600 shrink-0">{left > 0 ? 'All unplaced' : 'All'}</button>
                )}
              </div>
              <div className="flex flex-wrap gap-1.5">
                {mine.map((b) => {
                  const on = selected.has(b.id)
                  const slot = b.slot_id ? slotById.get(b.slot_id)?.slot_code : null
                  return (
                    <button key={b.id} disabled={!planning || b.status === 'unloaded'} onClick={() => toggle(b.id)}
                      className={`rounded-md border px-2 py-1 text-[11px] font-semibold ${on ? 'ring-2 ring-indigo-500' : ''}`}
                      style={{ background: slot ? c.bg : '#fff', borderColor: c.border, color: c.text }}>
                      Box {b.box_no}/{s.box_count} · {slot || '—'}{b.status === 'loaded' ? ' ✓' : ''}{b.status === 'unloaded' ? ' (unloaded)' : ''}
                    </button>
                  )
                })}
              </div>
            </div>
          )
        })}
      </div>
    </div>
  )
}

function LoadList({ loadOrder, stopById, slotById, planning, busy, onTick }) {
  if (!loadOrder.length) return <p className="mt-3 text-sm text-slate-400">Put boxes in slots first (or tap “Suggest LIFO plan”).</p>
  return (
    <div className="mt-3">
      <p className="text-sm font-bold text-slate-800 mb-1">Load list — top first</p>
      <p className="text-[11px] text-slate-400 mb-2">The deepest boxes (last deliveries) go in first. Tick each box as it goes into the truck.</p>
      <div className="space-y-1">
        {loadOrder.map((b, i) => {
          const st = stopById.get(b.stop_id); const sl = slotById.get(b.slot_id); const c = colorFor(st?.delivery_sequence || 1)
          const done = b.status === 'loaded' || b.status === 'unloaded'
          return (
            <label key={b.id} className={`flex items-center gap-2 rounded-lg border px-2.5 py-2 ${done ? 'bg-green-50 border-green-200' : 'bg-white border-slate-200'}`}>
              <input type="checkbox" checked={done} disabled={!planning || busy || b.status === 'unloaded'} onChange={() => onTick(b)} className="h-5 w-5" />
              <span className="w-8 text-xs font-bold text-slate-400">#{i + 1}</span>
              <span className="rounded-md px-1.5 py-0.5 text-xs font-extrabold" style={{ background: c.bg, color: c.text }}>{sl?.slot_code}</span>
              <span className="text-sm text-slate-800 truncate flex-1">{st?.shop_name} · box {b.box_no}/{st?.box_count}</span>
              <span className="text-[11px] text-slate-400 shrink-0">stop {st?.delivery_sequence}</span>
            </label>
          )
        })}
      </div>
    </div>
  )
}

function SlotDialog({ slot, boxes, stopById, planning, confirmed, busy, onClose, onTakeOut, onTick }) {
  return (
    <div className="fixed inset-0 z-50 bg-black/40 flex items-end sm:items-center justify-center p-0 sm:p-4" onClick={onClose}>
      <div onClick={(e) => e.stopPropagation()} className="bg-white w-full sm:max-w-md rounded-t-2xl sm:rounded-2xl p-4 max-h-[85vh] overflow-y-auto">
        <div className="flex items-center justify-between mb-2">
          <p className="font-bold text-slate-900">Slot {slot.slot_code} · {boxes.length}/{slot.capacity_boxes} boxes</p>
          <button onClick={onClose} className="h-8 w-8 rounded-full hover:bg-slate-100 text-slate-500" aria-label="Close">✕</button>
        </div>
        {!boxes.length && <p className="text-sm text-slate-400 py-4">Empty. Select boxes under “Boxes by shop”, then tap this slot.</p>}
        <div className="space-y-1.5">
          {boxes.map((b) => {
            const st = stopById.get(b.stop_id); const c = colorFor(st?.delivery_sequence || 1)
            return (
              <div key={b.id} className="flex items-center gap-2 rounded-lg border px-2.5 py-2" style={{ borderColor: c.border }}>
                <span className="h-6 w-6 rounded-md text-xs font-bold flex items-center justify-center" style={{ background: c.bg, color: c.text }}>{st?.delivery_sequence}</span>
                <span className="text-sm text-slate-800 flex-1 truncate">{st?.shop_name} · box {b.box_no}/{st?.box_count}</span>
                <span className="text-[11px] text-slate-500">{b.status}</span>
                {planning && (
                  <button onClick={() => onTick(b)} disabled={busy} className="text-[11px] font-bold text-green-700">{b.status === 'loaded' ? 'Un-tick' : 'Loaded'}</button>
                )}
                {(planning || confirmed) && b.status !== 'unloaded' && (
                  <button onClick={() => {
                    if (confirmed) { const r = window.prompt('This trip is confirmed. Why take this box out?'); if (r && r.trim()) onTakeOut(b, r.trim()) }
                    else onTakeOut(b, null)
                  }} disabled={busy} className="text-[11px] font-bold text-red-600">Take out</button>
                )}
              </div>
            )
          })}
        </div>
      </div>
    </div>
  )
}
