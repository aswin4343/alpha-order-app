// ===========================================================================
// Truck loading & LIFO dispatch — data layer (Stage 2).
// Every change goes through the database functions in sql/83, which enforce
// the rules (one slot per box, one live trip per bill, capacity, locking).
// ===========================================================================
import { supabase } from './supabase.js'
import { distanceFromHub } from './geo.js'

export const TRIP_STATUS = {
  draft: 'Draft', loading: 'Loading', loaded: 'Loaded', confirmed: 'Confirmed',
  in_transit: 'On the road', completed: 'Completed', cancelled: 'Cancelled'
}
export const PLANNING = ['draft', 'loading', 'loaded']

/** Is sql/83 installed? (missing table / function) */
export function isDispatchNotInstalled(error) {
  const m = error?.message || ''
  return error?.code === '42P01' || error?.code === 'PGRST205' || error?.code === 'PGRST202' ||
    /vehicles|dispatch/.test(m) && /does not exist|Could not find/.test(m)
}
function fail(error) {
  if (isDispatchNotInstalled(error)) { const e = new Error('DISPATCH_NOT_INSTALLED'); e.cause = error; throw e }
  throw error
}
async function rpc(name, args) {
  const { data, error } = await supabase.rpc(name, args)
  if (error) fail(error)
  return data
}

// ── Vehicles ──────────────────────────────────────────────────────────────
export async function listVehicles({ includeInactive = false } = {}) {
  let q = supabase.from('vehicles').select('id, name, reg_no, login_id, max_boxes, max_weight_kg, active, created_at').order('name')
  if (!includeInactive) q = q.eq('active', true)
  const { data, error } = await q
  if (error) fail(error)
  return data || []
}

export async function listVehicleSlots(vehicleId) {
  const { data, error } = await supabase.from('vehicle_slots')
    .select('id, vehicle_id, slot_code, row_label, position_no, depth_rank, capacity_boxes, active')
    .eq('vehicle_id', vehicleId).eq('active', true)
    .order('depth_rank').order('position_no')
  if (error) fail(error)
  return data || []
}

/** Create or update a vehicle, then (re)build its grid. */
export async function saveVehicle(v, grid) {
  const row = {
    name: String(v.name || '').trim(),
    reg_no: String(v.reg_no || '').trim() || null,
    login_id: v.login_id || null,
    max_boxes: v.max_boxes ? Number(v.max_boxes) : null,
    active: v.active !== false
  }
  if (!row.name) throw new Error('Give the vehicle a name')
  let id = v.id
  if (id) {
    const { error } = await supabase.from('vehicles').update(row).eq('id', id)
    if (error) fail(error)
  } else {
    const { data, error } = await supabase.from('vehicles').insert(row).select('id').single()
    if (error) fail(error)
    id = data.id
  }
  if (grid) await rpc('vehicle_set_grid', { p_vehicle: id, p_rows: Number(grid.rows), p_positions: Number(grid.positions), p_capacity: Number(grid.capacity) })
  return id
}

// ── Trips ─────────────────────────────────────────────────────────────────
export async function listTrips(dateStr) {
  let q = supabase.from('dispatches')
    .select('id, dispatch_date, vehicle_id, driver_id, driver_name, status, confirmed_at, created_at')
    .order('created_at', { ascending: false }).limit(200)
  if (dateStr) q = q.eq('dispatch_date', dateStr)
  const { data, error } = await q
  if (error) fail(error)
  const trips = data || []
  if (!trips.length) return []
  const ids = trips.map((t) => t.id)
  const { data: boxes, error: bErr } = await supabase.from('dispatch_boxes').select('dispatch_id, status, slot_id').in('dispatch_id', ids)
  if (bErr) fail(bErr)
  const { data: stops, error: sErr } = await supabase.from('dispatch_stops').select('dispatch_id, status').in('dispatch_id', ids)
  if (sErr) fail(sErr)
  return trips.map((t) => {
    const b = (boxes || []).filter((x) => x.dispatch_id === t.id)
    const s = (stops || []).filter((x) => x.dispatch_id === t.id)
    return {
      ...t,
      stops: s.length,
      stopsDone: s.filter((x) => x.status !== 'pending').length,
      boxes: b.length,
      placed: b.filter((x) => x.slot_id).length,
      loaded: b.filter((x) => x.status === 'loaded' || x.status === 'unloaded').length
    }
  })
}

export async function createTrip(dateStr, vehicleId, driverId, driverName) {
  return rpc('dispatch_create', { p_date: dateStr, p_vehicle: vehicleId, p_driver: driverId || null, p_driver_name: driverName || null })
}

export async function updateTrip(trip, patch) {
  const t = { ...trip, ...patch }
  return rpc('dispatch_update', {
    p_dispatch: trip.id, p_date: t.dispatch_date, p_vehicle: t.vehicle_id,
    p_driver: t.driver_id || null, p_driver_name: t.driver_name || null, p_allow_mixing: !!t.allow_mixing
  })
}

/** Everything the builder needs for one trip. */
export async function loadTrip(id) {
  const { data: trip, error } = await supabase.from('dispatches').select('*').eq('id', id).maybeSingle()
  if (error) fail(error)
  if (!trip) return null
  const [{ data: stops, error: e1 }, { data: boxes, error: e2 }, { data: log, error: e3 }] = await Promise.all([
    supabase.from('dispatch_stops').select('*').eq('dispatch_id', id).order('delivery_sequence'),
    supabase.from('dispatch_boxes').select('*').eq('dispatch_id', id).order('box_no'),
    supabase.from('dispatch_activity_log').select('id, at, actor_name, action, slot_code, details').eq('dispatch_id', id).order('at', { ascending: false }).limit(200)
  ])
  if (e1 || e2 || e3) fail(e1 || e2 || e3)
  const slots = await listVehicleSlots(trip.vehicle_id)
  // v247: QC state + QC carton count of each stop's bills
  const billIds = [...new Set((stops || []).flatMap((s) => s.delivery_ids || []))]
  const bills = new Map()
  for (let k = 0; k < billIds.length; k += 200) {
    const part = billIds.slice(k, k + 200)
    // eslint-disable-next-line no-await-in-loop
    let { data: rows, error: bErr } = await supabase.from('deliveries').select('id, qc_status, qc_cartons').in('id', part)
    if (bErr && /qc_cartons/.test(bErr.message || '')) {
      // eslint-disable-next-line no-await-in-loop
      ;({ data: rows, error: bErr } = await supabase.from('deliveries').select('id, qc_status').in('id', part))
    }
    if (bErr) fail(bErr)
    for (const r of rows || []) bills.set(r.id, r)
  }
  const withQc = (stops || []).map((s) => {
    const list = (s.delivery_ids || []).map((id) => bills.get(id)).filter(Boolean)
    const qcWaiting = list.filter((b) => b.qc_status !== 'qc_verified').length
    const qcCartons = list.every((b) => b.qc_status === 'qc_verified' && b.qc_cartons > 0)
      ? list.reduce((t, b) => t + b.qc_cartons, 0) : null
    return { ...s, qcWaiting, qcCartons }
  })
  return { trip, stops: withQc, boxes: boxes || [], log: log || [], slots }
}

/**
 * Bills that can go on a trip (v247): not cancelled / delivered, not returned
 * by QC, not in another live trip — QC may still be pending (the trip cannot
 * be confirmed until QC verifies them). Grouped by shop (one stop per shop),
 * with the QC carton count as boxes and straight-line distance from the hub.
 */
export async function loadTripCandidates({ route = '', sinceDays = 7 } = {}) {
  const since = new Date(Date.now() - sinceDays * 86400000).toISOString()
  let q = supabase.from('deliveries')
    .select('id, shop_name, route, status, qc_status, qc_cartons, created_at')
    .or('qc_status.is.null,qc_status.neq.qc_returned')
    .in('status', ['pending', 'assigned'])
    .gte('created_at', since)
    .order('created_at', { ascending: true })
    .limit(2000)
  if (route) q = q.eq('route', route)
  let { data, error } = await q
  if (error && /qc_cartons/.test(error.message || '')) {
    // sql/82 not run: carton counts unknown
    ;({ data, error } = await supabase.from('deliveries')
      .select('id, shop_name, route, status, qc_status, created_at')
      .or('qc_status.is.null,qc_status.neq.qc_returned').in('status', ['pending', 'assigned']).gte('created_at', since).limit(2000))
  }
  if (error) fail(error)
  const rows = data || []
  if (!rows.length) return []

  // drop bills already in a live trip
  const ids = rows.map((r) => r.id)
  const taken = new Set()
  for (let k = 0; k < ids.length; k += 200) {
    // eslint-disable-next-line no-await-in-loop
    const { data: live, error: lErr } = await supabase.from('dispatch_deliveries')
      .select('delivery_id').in('delivery_id', ids.slice(k, k + 200)).eq('active', true)
    if (lErr) fail(lErr)
    for (const l of live || []) taken.add(l.delivery_id)
  }

  const groups = new Map()
  for (const r of rows) {
    if (taken.has(r.id)) continue
    const key = (r.shop_name || '').trim().toUpperCase()
    if (!groups.has(key)) groups.set(key, { shop: r.shop_name, route: r.route, deliveryIds: [], cartons: 0, missingCartons: 0, qcWaiting: 0, firstAt: r.created_at })
    const g = groups.get(key)
    g.deliveryIds.push(r.id)
    if (r.qc_status !== 'qc_verified') g.qcWaiting += 1
    if (r.qc_cartons > 0) g.cartons += r.qc_cartons
    else g.missingCartons += 1
  }
  const list = Array.from(groups.values())
  if (!list.length) return []

  // customer id + location
  const names = list.map((g) => g.shop)
  const { data: custs } = await supabase.from('customers')
    .select('id, shop_name, route, shop_latitude, shop_longitude').in('shop_name', names)
  const byName = new Map()
  for (const c of custs || []) {
    const k = (c.shop_name || '').trim().toUpperCase()
    if (!byName.has(k)) byName.set(k, [])
    byName.get(k).push(c)
  }
  for (const g of list) {
    const matches = byName.get(g.shop.trim().toUpperCase()) || []
    const c = matches.find((m) => m.route === g.route) || (matches.length === 1 ? matches[0] : null)
    g.customerId = c?.id || null
    g.latitude = c?.shop_latitude ?? null
    g.longitude = c?.shop_longitude ?? null
    const d = distanceFromHub({ latitude: g.latitude, longitude: g.longitude })
    g.distanceKm = d == null ? null : Math.round(d * 10) / 10
    g.boxes = Math.max(1, g.cartons)
  }
  // nearest first; no location at the end
  return list.sort((a, b) => (a.distanceKm == null) - (b.distanceKm == null) || (a.distanceKm ?? 0) - (b.distanceKm ?? 0) || a.shop.localeCompare(b.shop))
}

export async function setTripStopBoxes(stopId, boxes) {
  return rpc('dispatch_set_stop_boxes', { p_stop: stopId, p_boxes: boxes })
}

export async function addTripStop(tripId, cand, boxes) {
  return rpc('dispatch_add_stop', {
    p_dispatch: tripId, p_customer: cand.customerId || null, p_shop: cand.shop,
    p_delivery_ids: cand.deliveryIds, p_boxes: Number(boxes), p_distance_km: cand.distanceKm, p_address: cand.route || null, p_weight_kg: null
  })
}
export async function removeTripStop(stopId) { return rpc('dispatch_remove_stop', { p_stop: stopId }) }
export async function setTripSequence(tripId, stopIds) { return rpc('dispatch_set_sequence', { p_dispatch: tripId, p_stop_ids: stopIds }) }
export async function cancelTrip(tripId, reason) { return rpc('dispatch_cancel', { p_dispatch: tripId, p_reason: reason }) }

/** Turn a database refusal into a short message for the screen. */
export function tripErrorText(e) {
  if (e?.message === 'DISPATCH_NOT_INSTALLED') return 'Truck loading is not switched on yet. Ask Admin to run sql/83_truck_dispatch.sql in Supabase.'
  const m = e?.message || ''
  if (/Only QC-verified/i.test(m) || /dispatch_set_stop_boxes/i.test(m)) return 'Planning before QC is not switched on yet. Ask Admin to run sql/84_dispatch_plan_before_qc.sql in Supabase.'
  return (e?.message || 'Could not save. Try again.').replace(/^.*?ERROR:\s*/, '')
}

// ── Stage 3: slot allocation, loading, confirm ───────────────────────────
/** Whole plan in one call: [{ box, slot, load }] (slot null = take out). */
export async function applyTripPlan(tripId, plan) { return rpc('dispatch_apply_plan', { p_dispatch: tripId, p_plan: plan }) }
/** One box into a slot (null = take out). reason is needed after confirmation. */
export async function assignTripBox(boxId, slotId, reason = null) { return rpc('dispatch_assign_box', { p_box: boxId, p_slot: slotId || null, p_reason: reason }) }
export async function markTripBoxLoaded(boxId, loaded) { return rpc('dispatch_mark_loaded', { p_box: boxId, p_loaded: !!loaded }) }
/** Returns [] when confirmed, else the list of problems (nothing changed). */
export async function confirmTrip(tripId, lifoOverride = null) { return rpc('dispatch_confirm', { p_dispatch: tripId, p_lifo_override: lifoOverride }) }
