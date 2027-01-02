// LIFO truck loading — suggestion + validation (pure; draft for stage 3).
//
// stops: [{ id, shop, sequence, boxes }]      sequence 1 = delivered first
// slots: [{ code, depth, position, capacity }] depth 1 = row A = nearest the rear door
// opts:  { mixShops: false }  — may one slot hold boxes of two shops?
//
// Idea: the first drop must be nearest the door. So walk the stops in DELIVERY
// order and fill slots from the door inwards; then number the load order in
// REVERSE (the last drop's boxes are loaded first, deepest inside).

export function suggestLoading(stops, slots, opts = {}) {
  const mix = !!opts.mixShops
  const order = [...slots].sort((a, b) => a.depth - b.depth || a.position - b.position)
  const free = new Map(order.map((s) => [s.code, s.capacity]))
  const byStop = [...stops].sort((a, b) => a.sequence - b.sequence)
  const boxes = []
  const problems = []
  let i = 0                       // current slot (door side first)

  for (const st of byStop) {
    if (!mix && i < order.length && free.get(order[i].code) < order[i].capacity) i++   // new shop → fresh slot
    for (let n = 1; n <= st.boxes; n++) {
      while (i < order.length && free.get(order[i].code) === 0) i++
      if (i >= order.length) { problems.push(`No space for ${st.shop} box ${n}/${st.boxes}`); continue }
      const slot = order[i]
      free.set(slot.code, free.get(slot.code) - 1)
      boxes.push({ stopId: st.id, shop: st.shop, sequence: st.sequence, boxNo: n, of: st.boxes, slot: slot.code, depth: slot.depth })
    }
  }
  // Load order: deepest first; within the same depth, later drops first.
  const loadOrder = [...boxes].sort((a, b) => b.depth - a.depth || b.sequence - a.sequence || a.boxNo - b.boxNo)
  loadOrder.forEach((b, k) => { b.loadSequence = k + 1 })
  return { boxes, problems }
}

// A plan is LIFO-safe when no box of an earlier drop sits deeper than a box of
// a later drop (the later box would be in the way at the earlier stop).
// Returns one issue per blocked box.
export function checkLifo(boxes) {
  const minDepth = new Map()      // sequence → depth of its box nearest the door
  for (const b of boxes) minDepth.set(b.sequence, Math.min(minDepth.get(b.sequence) ?? Infinity, b.depth))
  const issues = []
  for (const b of boxes) {
    for (const [seq, d] of minDepth) {
      if (seq > b.sequence && b.depth > d) {
        issues.push({ box: `${b.shop} ${b.boxNo}/${b.of}`, slot: b.slot, blockedBySequence: seq })
        break
      }
    }
  }
  return issues
}
