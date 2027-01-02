// ===========================================================================
// Truck loading — Delivery Admin "Truck Loading" tab (Stage 2).
//   Trips     : list by date, create a trip
//   Trip      : date / vehicle / driver, shop queue (distance, sequence,
//               boxes), add shops, reorder, remove, cancel, activity log
//   Vehicles  : add / edit vehicles and their slot grid
// The interactive truck diagram and loading come in Stage 3.
// ===========================================================================
import { useEffect, useMemo, useState } from 'react'
import { listDeliveryStaff } from '../../utils/cloudSync.js'
import {
  TRIP_STATUS, PLANNING, listVehicles, listVehicleSlots, saveVehicle, listTrips, createTrip, updateTrip,
  loadTrip, loadTripCandidates, addTripStop, removeTripStop, setTripSequence, setTripStopBoxes, cancelTrip, tripErrorText
} from '../../utils/dispatchApi.js'
import TruckLoader from './TruckLoader.jsx'

const INPUT = 'w-full rounded-lg border border-slate-200 bg-white px-3 py-2 text-sm outline-none focus:border-brand-500 disabled:bg-slate-50 disabled:text-slate-400'
const todayIso = () => {
  const d = new Date(); const p = (n) => String(n).padStart(2, '0')
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}`
}
const STATUS_STYLE = {
  draft: 'bg-slate-100 text-slate-600', loading: 'bg-amber-50 text-amber-700', loaded: 'bg-blue-50 text-blue-700',
  confirmed: 'bg-indigo-50 text-indigo-700', in_transit: 'bg-violet-50 text-violet-700',
  completed: 'bg-green-50 text-green-700', cancelled: 'bg-red-50 text-red-700'
}
function fmtTime(iso) {
  if (!iso) return ''
  const d = new Date(iso); const p = (n) => String(n).padStart(2, '0')
  let h = d.getHours(); const ap = h >= 12 ? 'PM' : 'AM'; h = h % 12 || 12
  return `${p(d.getDate())}/${p(d.getMonth() + 1)} ${h}:${p(d.getMinutes())} ${ap}`
}
function Badge({ status }) {
  return <span className={`text-[11px] font-semibold px-2 py-0.5 rounded-full ${STATUS_STYLE[status] || ''}`}>{TRIP_STATUS[status] || status}</span>
}
function Spinner() {
  return <div className="py-8 flex justify-center"><div className="h-6 w-6 rounded-full border-4 border-brand-100 border-t-brand-600 animate-spin" /></div>
}

export default function DispatchTab() {
  const [view, setView] = useState({ name: 'trips' })   // trips | trip | vehicles
  if (view.name === 'trip') return <TripBuilder tripId={view.id} onBack={() => setView({ name: 'trips' })} />
  if (view.name === 'vehicles') return <VehicleSetup onBack={() => setView({ name: 'trips' })} />
  return <TripList onOpen={(id) => setView({ name: 'trip', id })} onVehicles={() => setView({ name: 'vehicles' })} />
}

// ── Trips list ────────────────────────────────────────────────────────────
function TripList({ onOpen, onVehicles }) {
  const [date, setDate] = useState(todayIso)
  const [trips, setTrips] = useState(null)
  const [vehicles, setVehicles] = useState([])
  const [staff, setStaff] = useState([])
  const [err, setErr] = useState('')
  const [creating, setCreating] = useState(false)

  const reload = async () => {
    setErr('')
    try {
      const [t, v, s] = await Promise.all([listTrips(date), listVehicles(), listDeliveryStaff()])
      setTrips(t); setVehicles(v); setStaff(s)
    } catch (e) { setErr(tripErrorText(e)); setTrips([]) }
  }
  useEffect(() => { setTrips(null); reload() }, [date])   // eslint-disable-line react-hooks/exhaustive-deps

  const vName = (id) => vehicles.find((v) => v.id === id)?.name || '—'
  const sName = (id) => staff.find((s) => s.id === id)?.full_name || ''

  return (
    <div>
      <div className="flex flex-wrap items-center gap-2 mb-3">
        <input type="date" value={date} onChange={(e) => setDate(e.target.value)}
          className="rounded-lg border border-slate-200 bg-white px-3 py-2 text-sm" />
        <button onClick={() => setDate(todayIso())} className="rounded-lg border border-slate-200 bg-white px-3 py-2 text-xs font-semibold text-slate-600">Today</button>
        <div className="flex-1" />
        <button onClick={onVehicles} className="rounded-lg border border-slate-200 bg-white px-3 py-2 text-sm font-semibold text-slate-700">🚚 Vehicles ({vehicles.length})</button>
        <button onClick={() => setCreating(true)} disabled={!vehicles.length}
          className="rounded-lg bg-brand-600 text-white px-4 py-2 text-sm font-bold disabled:bg-slate-300">+ New trip</button>
      </div>
      {err && <p className="rounded-lg bg-amber-50 border border-amber-200 text-amber-800 text-sm p-3 mb-3">{err}</p>}
      {!err && vehicles.length === 0 && trips && (
        <p className="rounded-lg bg-slate-50 border border-slate-200 text-slate-600 text-sm p-3 mb-3">Add your vehicles first (🚚 Vehicles), then create a trip.</p>
      )}
      {!trips && <Spinner />}
      {trips && trips.length === 0 && !err && <p className="text-center text-sm text-slate-400 py-8">No trips on this date.</p>}
      <div className="space-y-2">
        {(trips || []).map((t) => (
          <button key={t.id} onClick={() => onOpen(t.id)} className="w-full text-left rounded-xl bg-white border border-slate-200 p-3 active:bg-slate-50">
            <div className="flex items-start justify-between gap-2">
              <div className="min-w-0">
                <p className="font-semibold text-slate-800">{vName(t.vehicle_id)}</p>
                <p className="text-xs text-slate-500">Driver: {sName(t.driver_id) || 'not set'}{t.driver_name ? ` · ${t.driver_name}` : ''}</p>
              </div>
              <Badge status={t.status} />
            </div>
            <p className="text-xs text-slate-500 mt-1.5">
              {t.stops} shop{t.stops === 1 ? '' : 's'} · {t.boxes} box{t.boxes === 1 ? '' : 'es'} · {t.placed}/{t.boxes} placed · {t.loaded}/{t.boxes} loaded
              {['in_transit', 'completed'].includes(t.status) ? ` · ${t.stopsDone}/${t.stops} delivered` : ''}
            </p>
          </button>
        ))}
      </div>
      {creating && (
        <NewTripDialog date={date} vehicles={vehicles} staff={staff} onClose={() => setCreating(false)}
          onCreated={(id) => { setCreating(false); onOpen(id) }} />
      )}
    </div>
  )
}

function NewTripDialog({ date, vehicles, staff, onClose, onCreated }) {
  const [d, setD] = useState(date)
  const [vehicle, setVehicle] = useState(vehicles[0]?.id || '')
  const [driver, setDriver] = useState(() => vehicles[0]?.login_id || '')
  const [driverName, setDriverName] = useState('')
  const [busy, setBusy] = useState(false)
  const pickVehicle = (id) => { setVehicle(id); const v = vehicles.find((x) => x.id === id); if (v?.login_id) setDriver(v.login_id) }
  const create = async () => {
    setBusy(true)
    try { onCreated(await createTrip(d, vehicle, driver || null, driverName)) }
    catch (e) { alert(tripErrorText(e)); setBusy(false) }
  }
  return (
    <Modal title="New trip" onClose={onClose}>
      <Field label="Delivery date"><input type="date" value={d} onChange={(e) => setD(e.target.value)} className={INPUT} /></Field>
      <Field label="Vehicle">
        <select value={vehicle} onChange={(e) => pickVehicle(e.target.value)} className={INPUT}>
          {vehicles.map((v) => <option key={v.id} value={v.id}>{v.name}{v.reg_no ? ` (${v.reg_no})` : ''}</option>)}
        </select>
      </Field>
      <Field label="Driver login">
        <select value={driver} onChange={(e) => setDriver(e.target.value)} className={INPUT}>
          <option value="">Choose later</option>
          {staff.filter((s) => s.active !== false).map((s) => <option key={s.id} value={s.id}>{s.full_name}</option>)}
        </select>
      </Field>
      <Field label="Driver's name (optional)"><input value={driverName} onChange={(e) => setDriverName(e.target.value)} placeholder="Person driving today" className={INPUT} /></Field>
      <button onClick={create} disabled={busy || !vehicle || !d} className="w-full rounded-lg bg-brand-600 text-white py-2.5 font-bold disabled:bg-slate-300">{busy ? 'Creating…' : 'Create trip'}</button>
    </Modal>
  )
}

// ── Trip builder ──────────────────────────────────────────────────────────
function TripBuilder({ tripId, onBack }) {
  const [data, setData] = useState(null)
  const [vehicles, setVehicles] = useState([])
  const [staff, setStaff] = useState([])
  const [err, setErr] = useState('')
  const [busy, setBusy] = useState(false)
  const [adding, setAdding] = useState(false)

  const reload = async () => {
    try {
      const [t, v, s] = await Promise.all([loadTrip(tripId), listVehicles({ includeInactive: true }), listDeliveryStaff()])
      setData(t); setVehicles(v); setStaff(s); setErr('')
    } catch (e) { setErr(tripErrorText(e)) }
  }
  useEffect(() => { reload() }, [tripId])   // eslint-disable-line react-hooks/exhaustive-deps

  const run = async (fn) => {
    setBusy(true)
    try { await fn(); await reload() } catch (e) { alert(tripErrorText(e)); await reload() }
    setBusy(false)
  }

  if (err) return (<div><BackBar onBack={onBack} title="Trip" /><p className="rounded-lg bg-amber-50 border border-amber-200 text-amber-800 text-sm p-3">{err}</p></div>)
  if (!data) return (<div><BackBar onBack={onBack} title="Trip" /><Spinner /></div>)
  if (!data.trip) return (<div><BackBar onBack={onBack} title="Trip" /><p className="text-sm text-slate-500">Trip not found.</p></div>)

  const { trip, stops, boxes, log, slots } = data
  const planning = PLANNING.includes(trip.status)
  const vehicle = vehicles.find((v) => v.id === trip.vehicle_id)
  const capacity = slots.reduce((n, s) => n + s.capacity_boxes, 0)
  const boxCount = boxes.length
  const limit = vehicle?.max_boxes ? Math.min(vehicle.max_boxes, capacity || vehicle.max_boxes) : capacity
  const pct = limit ? Math.min(100, Math.round((boxCount / limit) * 100)) : 0
  const anyPlaced = boxes.some((b) => b.slot_id)

  const move = (i, dir) => {
    const order = stops.map((s) => s.id)
    const j = i + dir
    if (j < 0 || j >= order.length) return
    ;[order[i], order[j]] = [order[j], order[i]]
    run(() => setTripSequence(trip.id, order))
  }
  const sortByDistance = () => {
    const order = [...stops].sort((a, b) => (a.distance_km == null) - (b.distance_km == null) || (a.distance_km ?? 0) - (b.distance_km ?? 0)).map((s) => s.id)
    run(() => setTripSequence(trip.id, order))
  }
  const doCancel = () => {
    const reason = window.prompt('Why cancel this trip? (its bills become free for another trip)')
    if (reason && reason.trim()) run(() => cancelTrip(trip.id, reason.trim()))
  }

  return (
    <div>
      <BackBar onBack={onBack} title={vehicle?.name || 'Trip'} right={<Badge status={trip.status} />} />

      <section className="rounded-xl bg-white border border-slate-200 p-3 mb-3">
        <p className="text-sm font-bold text-slate-800 mb-2">Truck loading</p>
        <TruckLoader trip={trip} stops={stops} boxes={boxes} slots={slots} busy={busy} run={run} />
      </section>

      <div className="grid gap-3 lg:grid-cols-3">
        {/* Left: trip details + load */}
        <div className="space-y-3">
          <section className="rounded-xl bg-white border border-slate-200 p-3">
            <p className="text-sm font-bold text-slate-800 mb-2">Trip details</p>
            <TripDetails trip={trip} vehicles={vehicles} staff={staff} planning={planning} anyPlaced={anyPlaced}
              onSave={(patch) => run(() => updateTrip(trip, patch))} busy={busy} />
          </section>

          <section className="rounded-xl bg-white border border-slate-200 p-3">
            <p className="text-sm font-bold text-slate-800 mb-2">Capacity</p>
            <div className="flex items-center gap-3">
              <div className="relative h-20 w-20 shrink-0">
                <svg viewBox="0 0 36 36" className="h-20 w-20 -rotate-90">
                  <circle cx="18" cy="18" r="15.5" fill="none" stroke="#e2e8f0" strokeWidth="3" />
                  <circle cx="18" cy="18" r="15.5" fill="none" stroke={pct > 100 ? '#dc2626' : '#2563eb'} strokeWidth="3"
                    strokeDasharray={`${(pct / 100) * 97.4} 97.4`} strokeLinecap="round" />
                </svg>
                <span className="absolute inset-0 flex items-center justify-center text-sm font-bold text-slate-800">{pct}%</span>
              </div>
              <div className="text-sm">
                <p className="text-slate-500">Boxes on this trip</p>
                <p className="text-xl font-bold text-slate-900">{boxCount} <span className="text-sm font-normal text-slate-400">/ {limit || '—'}</span></p>
                <p className="text-xs text-slate-400">{slots.length} slots{vehicle?.max_boxes ? ` · vehicle limit ${vehicle.max_boxes}` : ''}</p>
              </div>
            </div>
            {boxCount > limit && limit > 0 && <p className="text-xs text-red-600 mt-2">More boxes than this vehicle can take.</p>}
          </section>

          <section className="rounded-xl bg-white border border-slate-200 p-3">
            <p className="text-sm font-bold text-slate-800 mb-2">Activity</p>
            <div className="space-y-2 max-h-72 overflow-y-auto">
              {log.length === 0 && <p className="text-xs text-slate-400">Nothing yet.</p>}
              {log.map((l) => (
                <div key={l.id} className="text-xs">
                  <span className="text-slate-400">{fmtTime(l.at)}</span>{' '}
                  <span className="text-slate-700">{logText(l)}</span>
                  {l.actor_name && <span className="text-slate-400"> · {l.actor_name}</span>}
                </div>
              ))}
            </div>
          </section>
        </div>

        {/* Right: shop queue */}
        <div className="lg:col-span-2 space-y-3">
          <section className="rounded-xl bg-white border border-slate-200 p-3">
            <div className="flex flex-wrap items-center gap-2 mb-1">
              <p className="text-sm font-bold text-slate-800 flex-1">Delivery order ({stops.length} shop{stops.length === 1 ? '' : 's'})</p>
              {planning && stops.length > 1 && (
                <button onClick={sortByDistance} disabled={busy} className="rounded-lg border border-slate-200 px-3 py-1.5 text-xs font-semibold text-slate-600">Nearest first</button>
              )}
              {planning && <button onClick={() => setAdding(true)} disabled={busy} className="rounded-lg bg-brand-600 text-white px-3 py-1.5 text-xs font-bold">+ Add shops</button>}
            </div>
            <p className="text-[11px] text-slate-400 mb-2">1 = delivered first. Distance is a straight line from the hub, not the road route. Reorder by your route knowledge.</p>
            {stops.length === 0 && <p className="text-center text-sm text-slate-400 py-6">No shops yet. Tap “Add shops”.</p>}
            <div className="space-y-1.5">
              {stops.map((s, i) => (
                <div key={s.id} className="flex items-center gap-2 rounded-lg border border-slate-100 bg-slate-50 px-2.5 py-2">
                  <span className="h-8 w-8 rounded-lg bg-white border border-slate-200 text-sm font-bold text-slate-700 flex items-center justify-center shrink-0">{s.delivery_sequence}</span>
                  <div className="min-w-0 flex-1">
                    <p className="text-sm font-semibold text-slate-800 truncate">{s.shop_name}</p>
                    <p className="text-[11px] text-slate-500 truncate">
                      {s.address || ''}{s.address ? ' · ' : ''}
                      {s.distance_km == null ? <span className="text-amber-700">location missing</span> : `${Number(s.distance_km).toFixed(1)} km`}
                      {' · '}{s.box_count} box{s.box_count === 1 ? '' : 'es'} · {s.delivery_ids.length} bill{s.delivery_ids.length === 1 ? '' : 's'}
                      {s.status !== 'pending' && ` · ${s.status}`}
                    </p>
                    {s.qcWaiting > 0 && (
                      <p className="text-[11px] font-semibold text-amber-700">⏳ Waiting for QC{s.delivery_ids.length > 1 ? ` (${s.qcWaiting} of ${s.delivery_ids.length} bills)` : ''}</p>
                    )}
                    {planning && s.qcWaiting === 0 && s.qcCartons != null && s.qcCartons !== s.box_count && (
                      <button onClick={() => run(() => setTripStopBoxes(s.id, s.qcCartons))} disabled={busy}
                        className="mt-0.5 rounded-md bg-amber-100 px-2 py-0.5 text-[11px] font-bold text-amber-800">
                        QC counted {s.qcCartons} carton{s.qcCartons === 1 ? '' : 's'} — use {s.qcCartons} boxes
                      </button>
                    )}
                  </div>
                  {planning && (
                    <button onClick={() => {
                      const v = window.prompt(`Boxes for ${s.shop_name}`, String(s.box_count))
                      if (v == null) return
                      const n = Number(String(v).trim())
                      if (!Number.isInteger(n) || n < 1 || n > 999) { window.alert('Enter a number from 1 to 999'); return }
                      if (n !== s.box_count) run(() => setTripStopBoxes(s.id, n))
                    }} disabled={busy} aria-label="Change boxes"
                      className="h-8 rounded-lg border border-slate-200 bg-white px-2 text-xs font-semibold text-slate-600 shrink-0">Boxes</button>
                  )}
                  {planning && (
                    <div className="flex items-center gap-1 shrink-0">
                      <button onClick={() => move(i, -1)} disabled={busy || i === 0} aria-label="Earlier" className="h-8 w-8 rounded-lg border border-slate-200 bg-white text-slate-600 disabled:opacity-30">▲</button>
                      <button onClick={() => move(i, 1)} disabled={busy || i === stops.length - 1} aria-label="Later" className="h-8 w-8 rounded-lg border border-slate-200 bg-white text-slate-600 disabled:opacity-30">▼</button>
                      <button onClick={() => { if (window.confirm(`Remove ${s.shop_name} from this trip?`)) run(() => removeTripStop(s.id)) }} disabled={busy}
                        aria-label="Remove" className="h-8 w-8 rounded-lg border border-red-200 bg-white text-red-600">✕</button>
                    </div>
                  )}
                </div>
              ))}
            </div>
          </section>

          {planning && (
            <div className="flex justify-end">
              <button onClick={doCancel} disabled={busy} className="rounded-lg border border-red-200 bg-white px-4 py-2 text-sm font-semibold text-red-600">Cancel trip</button>
            </div>
          )}
          {trip.status === 'cancelled' && trip.cancel_reason && <p className="text-sm text-red-700">Cancelled: {trip.cancel_reason}</p>}
        </div>
      </div>

      {adding && (
        <AddShopsDialog existing={stops} onClose={() => setAdding(false)}
          onAdd={async (picks) => {
            setAdding(false)
            await run(async () => {
              for (const p of picks) {
                // eslint-disable-next-line no-await-in-loop
                await addTripStop(trip.id, p.cand, p.boxes)
              }
            })
          }} />
      )}
    </div>
  )
}

function logText(l) {
  const d = l.details || {}
  switch (l.action) {
    case 'created': return 'Trip created'
    case 'trip_updated': return 'Trip details changed'
    case 'stop_added': return `${d.shop || 'Shop'} added (${d.boxes} box${d.boxes === 1 ? '' : 'es'}, stop ${d.sequence})`
    case 'stop_removed': return `${d.shop || 'Shop'} removed`
    case 'sequence_changed': return 'Delivery order changed'
    case 'plan_applied': return `Loading plan applied (${d.boxes} boxes)`
    case 'box_assigned': return `Box put in ${l.slot_code || ''}`
    case 'box_moved': return `Box moved ${d.from || ''} → ${d.to || 'out'}${d.reason ? ` (${d.reason})` : ''}`
    case 'box_loaded': return `Box loaded in ${l.slot_code || ''}`
    case 'box_unmarked': return `Box un-ticked in ${l.slot_code || ''}`
    case 'confirmed': return 'Trip confirmed'
    case 'started': return 'Trip started'
    case 'stop_unloaded': return `${d.shop || 'Stop'} delivered${d.out_of_order ? ' (out of order)' : ''}`
    case 'stop_skipped': return `${d.shop || 'Stop'} skipped: ${d.reason || ''}`
    case 'completed': return 'Trip completed'
    case 'cancelled': return `Trip cancelled: ${d.reason || ''}`
    default: return l.action
  }
}

function TripDetails({ trip, vehicles, staff, planning, anyPlaced, onSave, busy }) {
  const [d, setD] = useState({ dispatch_date: trip.dispatch_date, vehicle_id: trip.vehicle_id, driver_id: trip.driver_id || '', driver_name: trip.driver_name || '', allow_mixing: !!trip.allow_mixing })
  useEffect(() => { setD({ dispatch_date: trip.dispatch_date, vehicle_id: trip.vehicle_id, driver_id: trip.driver_id || '', driver_name: trip.driver_name || '', allow_mixing: !!trip.allow_mixing }) }, [trip])
  const changed = d.dispatch_date !== trip.dispatch_date || d.vehicle_id !== trip.vehicle_id || (d.driver_id || null) !== (trip.driver_id || null) ||
    (d.driver_name || '') !== (trip.driver_name || '') || d.allow_mixing !== !!trip.allow_mixing
  const dis = !planning || busy
  return (
    <div className="space-y-2">
      <Field label="Delivery date"><input type="date" value={d.dispatch_date} disabled={dis} onChange={(e) => setD({ ...d, dispatch_date: e.target.value })} className={INPUT} /></Field>
      <Field label={anyPlaced ? 'Vehicle (take boxes out of slots to change)' : 'Vehicle'}>
        <select value={d.vehicle_id} disabled={dis || anyPlaced} onChange={(e) => setD({ ...d, vehicle_id: e.target.value })} className={INPUT}>
          {vehicles.filter((v) => v.active || v.id === trip.vehicle_id).map((v) => <option key={v.id} value={v.id}>{v.name}</option>)}
        </select>
      </Field>
      <Field label="Driver login">
        <select value={d.driver_id} disabled={dis} onChange={(e) => setD({ ...d, driver_id: e.target.value })} className={INPUT}>
          <option value="">Not set</option>
          {staff.map((s) => <option key={s.id} value={s.id}>{s.full_name}</option>)}
        </select>
      </Field>
      <Field label="Driver's name"><input value={d.driver_name} disabled={dis} onChange={(e) => setD({ ...d, driver_name: e.target.value })} placeholder="Person driving today" className={INPUT} /></Field>
      <label className="flex items-center gap-2 text-sm text-slate-700">
        <input type="checkbox" checked={d.allow_mixing} disabled={dis} onChange={(e) => setD({ ...d, allow_mixing: e.target.checked })} className="h-4 w-4" />
        Allow two shops in one slot
      </label>
      {planning && changed && (
        <button onClick={() => onSave({ ...d, driver_id: d.driver_id || null })} disabled={busy} className="w-full rounded-lg bg-brand-600 text-white py-2 text-sm font-bold">Save details</button>
      )}
    </div>
  )
}

function SlotGridPreview({ slots }) {
  if (!slots.length) return <p className="text-sm text-slate-400">This vehicle has no slots. Set them up under Vehicles.</p>
  const rows = [...new Set(slots.map((s) => s.row_label))]
  const positions = Math.max(...slots.map((s) => s.position_no))
  // drawn cab-left / door-right: deepest row first, row A against the door
  const ordered = [...rows].sort((a, b) => slots.find((s) => s.row_label === b).depth_rank - slots.find((s) => s.row_label === a).depth_rank)
  return (
    <div className="overflow-x-auto">
      <div className="flex items-stretch gap-1 min-w-max">
        <div className="w-10 rounded-l-xl bg-slate-200 text-[10px] font-bold text-slate-500 flex items-center justify-center" style={{ writingMode: 'vertical-rl', transform: 'rotate(180deg)' }}>CAB</div>
        {ordered.map((r) => (
          <div key={r} className="flex flex-col gap-1">
            {Array.from({ length: positions }, (_, i) => {
              const s = slots.find((x) => x.row_label === r && x.position_no === i + 1)
              return (
                <div key={i} className="w-16 h-12 rounded-lg border border-dashed border-slate-300 bg-slate-50 flex flex-col items-center justify-center">
                  <span className="text-xs font-bold text-slate-600">{s?.slot_code || ''}</span>
                  {s && <span className="text-[10px] text-slate-400">{s.capacity_boxes} boxes</span>}
                </div>
              )
            })}
          </div>
        ))}
        <div className="w-10 rounded-r-xl bg-brand-100 text-[10px] font-bold text-brand-700 flex items-center justify-center" style={{ writingMode: 'vertical-rl' }}>REAR DOOR</div>
      </div>
    </div>
  )
}

function AddShopsDialog({ existing, onClose, onAdd }) {
  const [route, setRoute] = useState('')
  const [days, setDays] = useState(7)
  const [list, setList] = useState(null)
  const [err, setErr] = useState('')
  const [picked, setPicked] = useState({})   // shop key → boxes
  useEffect(() => {
    let live = true
    setList(null)
    loadTripCandidates({ route, sinceDays: days })
      .then((r) => { if (live) setList(r) })
      .catch((e) => { if (live) { setErr(tripErrorText(e)); setList([]) } })
    return () => { live = false }
  }, [route, days])
  const inTrip = new Set(existing.map((s) => s.shop_name.trim().toUpperCase()))
  const routes = useMemo(() => [...new Set((list || []).map((c) => c.route).filter(Boolean))].sort(), [list])
  const keyOf = (c) => c.shop.trim().toUpperCase()
  const toggle = (c) => setPicked((p) => { const n = { ...p }; if (n[keyOf(c)] != null) delete n[keyOf(c)]; else n[keyOf(c)] = c.boxes; return n })
  const chosen = (list || []).filter((c) => picked[keyOf(c)] != null)
  return (
    <Modal title="Add shops to this trip" onClose={onClose} wide>
      <div className="flex flex-wrap gap-2 mb-2">
        <select value={route} onChange={(e) => setRoute(e.target.value)} className={`${INPUT} flex-1`}>
          <option value="">All routes</option>
          {routes.map((r) => <option key={r} value={r}>{r}</option>)}
        </select>
        <select value={days} onChange={(e) => setDays(Number(e.target.value))} className={INPUT} style={{ width: 'auto' }}>
          {[1, 3, 7, 14].map((n) => <option key={n} value={n}>Bills from last {n} day{n === 1 ? '' : 's'}</option>)}
        </select>
      </div>
      <p className="text-[11px] text-slate-400 mb-2">Open bills not on another trip (QC can still be pending), one line per shop, nearest first. Boxes = QC carton count when QC is done; otherwise enter your estimate. The trip can only be confirmed after QC verifies every bill.</p>
      {err && <p className="text-sm text-amber-800 mb-2">{err}</p>}
      {!list && <Spinner />}
      {list && list.length === 0 && !err && <p className="text-center text-sm text-slate-400 py-6">No open bills waiting.</p>}
      <div className="space-y-1.5 max-h-[50vh] overflow-y-auto">
        {(list || []).map((c) => {
          const k = keyOf(c); const on = picked[k] != null; const dup = inTrip.has(k)
          return (
            <div key={k} className={`flex items-center gap-2 rounded-lg border px-2.5 py-2 ${on ? 'border-brand-300 bg-brand-50' : 'border-slate-100 bg-slate-50'}`}>
              <input type="checkbox" checked={on} onChange={() => toggle(c)} className="h-5 w-5 shrink-0" />
              <button onClick={() => toggle(c)} className="min-w-0 flex-1 text-left">
                <p className="text-sm font-semibold text-slate-800 truncate">{c.shop}</p>
                <p className="text-[11px] text-slate-500 truncate">
                  {c.route || 'No route'} · {c.distanceKm == null ? <span className="text-amber-700">location missing</span> : `${c.distanceKm} km`} · {c.deliveryIds.length} bill{c.deliveryIds.length === 1 ? '' : 's'}
                  {c.qcWaiting > 0 && <span className="text-amber-700"> · QC pending{c.deliveryIds.length > 1 ? ` (${c.qcWaiting})` : ''}</span>}
                  {c.qcWaiting === 0 && c.cartons === 0 && <span className="text-amber-700"> · cartons not entered</span>}
                  {dup && <span className="text-amber-700"> · already a stop on this trip</span>}
                </p>
              </button>
              {on && (
                <input value={picked[k]} inputMode="numeric" aria-label="Boxes"
                  onChange={(e) => setPicked((p) => ({ ...p, [k]: e.target.value.replace(/\D/g, '').slice(0, 3) }))}
                  className="w-14 rounded-lg border border-slate-200 bg-white px-2 py-1.5 text-center text-sm font-bold" />
              )}
            </div>
          )
        })}
      </div>
      <button onClick={() => onAdd(chosen.map((c) => ({ cand: c, boxes: Math.max(1, Number(picked[keyOf(c)]) || 1) })))}
        disabled={!chosen.length} className="mt-3 w-full rounded-lg bg-brand-600 text-white py-2.5 font-bold disabled:bg-slate-300">
        Add {chosen.length || ''} shop{chosen.length === 1 ? '' : 's'}
      </button>
    </Modal>
  )
}

// ── Vehicles ──────────────────────────────────────────────────────────────
function VehicleSetup({ onBack }) {
  const [list, setList] = useState(null)
  const [staff, setStaff] = useState([])
  const [err, setErr] = useState('')
  const [editing, setEditing] = useState(null)
  const reload = async () => {
    try { const [v, s] = await Promise.all([listVehicles({ includeInactive: true }), listDeliveryStaff()]); setList(v); setStaff(s); setErr('') }
    catch (e) { setErr(tripErrorText(e)); setList([]) }
  }
  useEffect(() => { reload() }, [])
  return (
    <div>
      <BackBar onBack={onBack} title="Vehicles" right={<button onClick={() => setEditing({})} className="rounded-lg bg-brand-600 text-white px-3 py-1.5 text-xs font-bold">+ Add vehicle</button>} />
      {err && <p className="rounded-lg bg-amber-50 border border-amber-200 text-amber-800 text-sm p-3 mb-3">{err}</p>}
      {!list && <Spinner />}
      {list && list.length === 0 && !err && <p className="text-center text-sm text-slate-400 py-8">No vehicles yet.</p>}
      <div className="space-y-2">
        {(list || []).map((v) => (
          <button key={v.id} onClick={() => setEditing(v)} className={`w-full text-left rounded-xl bg-white border border-slate-200 p-3 ${v.active ? '' : 'opacity-50'}`}>
            <p className="font-semibold text-slate-800">{v.name}{v.reg_no ? ` · ${v.reg_no}` : ''}{!v.active && ' (inactive)'}</p>
            <p className="text-xs text-slate-500">Login: {staff.find((s) => s.id === v.login_id)?.full_name || 'not linked'}{v.max_boxes ? ` · limit ${v.max_boxes} boxes` : ''}</p>
          </button>
        ))}
      </div>
      {editing && <VehicleDialog vehicle={editing} staff={staff} onClose={() => setEditing(null)} onSaved={() => { setEditing(null); reload() }} />}
    </div>
  )
}

function VehicleDialog({ vehicle, staff, onClose, onSaved }) {
  const [v, setV] = useState({ name: '', reg_no: '', active: true, ...vehicle, login_id: vehicle.login_id || '', max_boxes: vehicle.max_boxes || '' })
  const [grid, setGrid] = useState({ rows: 4, positions: 3, capacity: 10 })
  const [slots, setSlots] = useState(null)
  const [changeGrid, setChangeGrid] = useState(!vehicle.id)
  const [busy, setBusy] = useState(false)
  useEffect(() => {
    if (!vehicle.id) { setSlots([]); return }
    listVehicleSlots(vehicle.id).then((s) => {
      setSlots(s)
      if (s.length) setGrid({ rows: new Set(s.map((x) => x.row_label)).size, positions: Math.max(...s.map((x) => x.position_no)), capacity: s[0].capacity_boxes })
    }).catch(() => setSlots([]))
  }, [vehicle.id])
  const save = async () => {
    setBusy(true)
    try { await saveVehicle(v, changeGrid || !slots?.length ? grid : null); onSaved() }
    catch (e) { alert(tripErrorText(e)); setBusy(false) }
  }
  const previewSlots = []
  for (let r = 1; r <= Number(grid.rows || 0) && r <= 26; r++) for (let p = 1; p <= Number(grid.positions || 0) && p <= 9; p++) {
    const L = String.fromCharCode(64 + r); previewSlots.push({ slot_code: L + p, row_label: L, position_no: p, depth_rank: r, capacity_boxes: Number(grid.capacity) || 0 })
  }
  const num = (k) => (e) => setGrid({ ...grid, [k]: e.target.value.replace(/\D/g, '').slice(0, 2) })
  return (
    <Modal title={vehicle.id ? 'Edit vehicle' : 'Add vehicle'} onClose={onClose} wide>
      <div className="grid gap-2 sm:grid-cols-2">
        <Field label="Name *"><input value={v.name} onChange={(e) => setV({ ...v, name: e.target.value })} placeholder="e.g. Tata Ace 1" className={INPUT} /></Field>
        <Field label="Registration"><input value={v.reg_no || ''} onChange={(e) => setV({ ...v, reg_no: e.target.value })} placeholder="KL-16 AB 1234" className={INPUT} /></Field>
        <Field label="Delivery login used in it">
          <select value={v.login_id} onChange={(e) => setV({ ...v, login_id: e.target.value })} className={INPUT}>
            <option value="">Not linked</option>
            {staff.map((s) => <option key={s.id} value={s.id}>{s.full_name}</option>)}
          </select>
        </Field>
        <Field label="Box limit (optional)"><input value={v.max_boxes} inputMode="numeric" onChange={(e) => setV({ ...v, max_boxes: e.target.value.replace(/\D/g, '').slice(0, 4) })} className={INPUT} /></Field>
      </div>
      <div className="mt-3 rounded-lg border border-slate-200 p-3">
        <div className="flex items-center justify-between mb-2">
          <p className="text-sm font-bold text-slate-800">Cargo slots</p>
          {vehicle.id && slots?.length > 0 && !changeGrid && <button onClick={() => setChangeGrid(true)} className="text-xs font-semibold text-brand-600">Change layout</button>}
        </div>
        {(changeGrid || !slots?.length) && (
          <div className="grid grid-cols-3 gap-2 mb-3">
            <Field label="Rows (A = door)"><input value={grid.rows} inputMode="numeric" onChange={num('rows')} className={INPUT} /></Field>
            <Field label="Slots per row"><input value={grid.positions} inputMode="numeric" onChange={num('positions')} className={INPUT} /></Field>
            <Field label="Boxes per slot"><input value={grid.capacity} inputMode="numeric" onChange={num('capacity')} className={INPUT} /></Field>
          </div>
        )}
        <SlotGridPreview slots={changeGrid || !slots?.length ? previewSlots : slots} />
        {(changeGrid || !slots?.length) && <p className="text-[11px] text-slate-400 mt-2">{previewSlots.length} slots · {previewSlots.length * (Number(grid.capacity) || 0)} boxes in total.</p>}
      </div>
      <label className="flex items-center gap-2 text-sm text-slate-700 mt-3">
        <input type="checkbox" checked={v.active !== false} onChange={(e) => setV({ ...v, active: e.target.checked })} className="h-4 w-4" /> Active (can be picked for trips)
      </label>
      <button onClick={save} disabled={busy || !String(v.name).trim()} className="mt-3 w-full rounded-lg bg-brand-600 text-white py-2.5 font-bold disabled:bg-slate-300">{busy ? 'Saving…' : 'Save vehicle'}</button>
    </Modal>
  )
}

// ── Small shared pieces ───────────────────────────────────────────────────
function BackBar({ onBack, title, right }) {
  return (
    <div className="flex items-center gap-2 mb-3">
      <button onClick={onBack} className="h-9 w-9 rounded-lg bg-white border border-slate-200 text-slate-600" aria-label="Back">‹</button>
      <p className="font-bold text-slate-800 flex-1 truncate">{title}</p>
      {right}
    </div>
  )
}
function Field({ label, children }) {
  return (<label className="block"><span className="block text-[11px] font-semibold text-slate-500 mb-1">{label}</span>{children}</label>)
}
function Modal({ title, onClose, children, wide }) {
  return (
    <div className="fixed inset-0 z-50 bg-black/40 flex items-end sm:items-center justify-center p-0 sm:p-4" onClick={onClose}>
      <div onClick={(e) => e.stopPropagation()} className={`bg-white w-full ${wide ? 'sm:max-w-2xl' : 'sm:max-w-md'} rounded-t-2xl sm:rounded-2xl p-4 max-h-[92vh] overflow-y-auto`}>
        <div className="flex items-center justify-between mb-3">
          <p className="font-bold text-slate-900">{title}</p>
          <button onClick={onClose} className="h-8 w-8 rounded-full hover:bg-slate-100 text-slate-500" aria-label="Close">✕</button>
        </div>
        <div className="space-y-2">{children}</div>
      </div>
    </div>
  )
}
