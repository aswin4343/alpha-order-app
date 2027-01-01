import { useEffect, useState, useMemo } from 'react'
import { useAuth } from '../context/AuthContext.jsx'
import {
  loadQcDeliveries, loadQcCounts, loadQcItemsWithState, saveQcItemState,
  markQcInProgress, qcVerifyGroup, PACKING_STAFF, QC_ERROR_TYPES, updateMyName,
  loadQcDeliveryById, setQcItemDefer, loadDeferredPickList, qcMarkPartial,
  loadQcPickers, addQcPicker, setQcPickerActive, loadPickerPerformanceData, qcSetCartons
} from '../utils/cloudSync.js'
import { buildPickerPerformance, pickerPerformanceSheets, fmtDateTimeShort } from '../utils/pickerPerformance.js'
import { exportMultiSheet } from '../utils/excel.js'
import { buildFrozenPickListPdf, filterByRoutes, frozenPickListFileName, frozenTotals } from '../utils/frozenPickListPdf.js'
import { enablePush, pushStatus, pushSupported, verifyPushSubscription } from '../utils/push.js'
import appIcon from '../assets/app_icon.png'

const CHECKLIST = [
  { key: 'product', label: 'Product Checked' },
  { key: 'quantity', label: 'Quantity Checked' },
  { key: 'packaging', label: 'Packaging Checked' },
  { key: 'damage', label: 'Damage Checked' },
  { key: 'expiry', label: 'Expiry Checked' },
  { key: 'batch', label: 'Batch Checked (if applicable)' }
]
const REQUIRED = ['product', 'quantity', 'packaging', 'damage', 'expiry']

const QC_TABS = [
  ['qc_pending', '🟡 Pending'],
  ['in_progress', '🔵 In Progress'],
  ['qc_verified', '🟢 Verified'],
  ['qc_returned', '🔴 Returned']
]

export default function QcDashboard() {
  const { profile, signOut, refreshProfile } = useAuth()
  const [tab, setTab] = useState('qc_pending')
  const [qcDate, setQcDate] = useState('') // '' = all dates (unchanged default)
  const [counts, setCounts] = useState({ pending: 0, inProgress: 0, verifiedToday: 0, returned: 0 })
  const [list, setList] = useState(null)
  const [error, setError] = useState(false)
  // v238/v239: products still to add — Frozen (cold storage) and Pick later
  // (other warehouse) — for the pick lists and the chips on bills.
  const [frozenRows, setFrozenRows] = useState([])
  const [laterRows, setLaterRows] = useState([])
  const [pickList, setPickList] = useState(null)   // 'frozen' | 'later' | null
  const [showPickers, setShowPickers] = useState(false)   // v240
  const [open, setOpenRaw] = useState(() => {
    // Restore the order the QC user was working on (survives tab switch/reload).
    try { return JSON.parse(sessionStorage.getItem('qc_open_delivery') || 'null') } catch { return null }
  })
  const setOpen = (d) => {
    setOpenRaw(d)
    try {
      if (d) sessionStorage.setItem('qc_open_delivery', JSON.stringify(d))
      else sessionStorage.removeItem('qc_open_delivery')
    } catch {}
  }

  // First-login name prompt: if the QC user's name is empty or still the
  // default email-based placeholder (e.g. "qc1"), ask them to enter it.
  const needsName = (() => {
    const n = (profile?.full_name || '').trim().toLowerCase()
    return !n || /^qc\d*$/.test(n)
  })()
  const [showNamePrompt, setShowNamePrompt] = useState(false)
  useEffect(() => { if (needsName) setShowNamePrompt(true) }, [needsName])
  // Silent, no-prompt re-verify that this device's push row still exists in
  // Supabase (repairs the "app thinks it's subscribed but the server-side row
  // was deleted" case — see verifyPushSubscription for why that happens).
  useEffect(() => { verifyPushSubscription('qc_team') }, [])

  // --- Push notifications: show an enable banner until subscribed/denied. ----
  const [push, setPush] = useState({ supported: pushSupported(), permission: 'default', subscribed: false })
  const [pushBusy, setPushBusy] = useState(false)
  useEffect(() => {
    let active = true
    pushStatus().then((s) => { if (active) setPush(s) }).catch(() => {})
    return () => { active = false }
  }, [])
  const onEnablePush = async () => {
    setPushBusy(true)
    try {
      const res = await enablePush('qc_team')
      const s = await pushStatus()
      setPush(s)
      if (!res.ok && res.reason === 'denied') {
        alert('Notifications are blocked for this site. Enable them in your browser settings to receive QC alerts.')
      } else if (!res.ok && res.reason === 'unsupported') {
        alert('This browser does not support notifications. On iPhone, add the app to your Home Screen first, then open it from there.')
      } else if (!res.ok) {
        alert('Could not enable notifications.\n\nReason: ' + (res.reason || 'unknown') + (res.detail ? ('\n' + res.detail) : ''))
      }
    } catch (e) {
      console.error(e)
      alert('Could not enable notifications on this device.\n' + ((e && e.message) ? e.message : String(e)))
    } finally {
      setPushBusy(false)
    }
  }

  // --- Deep-link: open a specific delivery from a push notification. ----------
  // Handles BOTH the ?qc_delivery= URL param (cold open) and the SW postMessage
  // (app already open). Defined here so both paths reuse it.
  const openDeliveryById = async (id) => {
    if (!id) return
    try {
      const d = await loadQcDeliveryById(id)
      if (d) setOpen(d)
    } catch (e) { console.error('deep-link open failed', e) }
  }
  useEffect(() => {
    // Cold-open deep link.
    try {
      const params = new URLSearchParams(window.location.search)
      const id = params.get('qc_delivery')
      if (id) {
        openDeliveryById(id)
        // Clean the URL so a refresh doesn't reopen it.
        const url = new URL(window.location.href)
        url.searchParams.delete('qc_delivery')
        window.history.replaceState({}, '', url.toString())
      }
    } catch {}
    // Live deep link while app is open.
    const onMsg = (event) => {
      const msg = event.data
      if (msg && msg.type === 'qc_open' && msg.data && msg.data.delivery_id) {
        openDeliveryById(msg.data.delivery_id)
      }
    }
    if ('serviceWorker' in navigator) navigator.serviceWorker.addEventListener('message', onMsg)
    return () => {
      if ('serviceWorker' in navigator) navigator.serviceWorker.removeEventListener('message', onMsg)
    }
    // eslint-disable-next-line
  }, [])

  const refresh = async (showSpinner = true) => {
    setError(false)
    if (showSpinner) setList(null)
    try {
      const [items, c] = await Promise.all([loadQcDeliveries(tab, qcDate || null), loadQcCounts()])
      setList(items); setCounts(c)
    } catch (e) { console.error(e); if (showSpinner) setError(true) }
    // Pick lists are extra: a failure here never blocks the QC list.
    loadDeferredPickList('frozen').then((r) => setFrozenRows(r || [])).catch((e) => console.warn('frozen list', e))
    loadDeferredPickList('later').then((r) => setLaterRows(r || [])).catch((e) => console.warn('pick later list', e))
  }
  useEffect(() => {
    refresh(true)
    const iv = setInterval(() => refresh(false), 20000)
    const onFocus = () => refresh(false)
    window.addEventListener('focus', onFocus)
    return () => { clearInterval(iv); window.removeEventListener('focus', onFocus) }
    // eslint-disable-next-line
  }, [tab, qcDate])

  if (showPickers) return <PickersScreen onBack={() => setShowPickers(false)} />

  if (open) {
    return <QcDetail delivery={open} qcUser={profile}
      onBack={() => { setOpen(null); refresh(true) }}
      onDone={() => { setOpen(null); refresh(true) }} />
  }

  const firstName = (profile?.full_name && !needsName) ? profile.full_name : ''
  const showPushBanner = push.supported && !push.subscribed && push.permission !== 'denied'
  const todayLabel = new Date().toLocaleDateString('en-IN', { weekday: 'long', day: 'numeric', month: 'long', year: 'numeric' })
  const byDelivery = (rows) => rows.reduce((m, r) => { m[r.deliveryId] = (m[r.deliveryId] || 0) + 1; return m }, {})
  const frozenByDelivery = byDelivery(frozenRows)
  const laterByDelivery = byDelivery(laterRows)
  const countFor = (val) => val === 'qc_pending' ? counts.pending : val === 'in_progress' ? counts.inProgress
    : val === 'qc_verified' ? counts.verifiedToday : counts.returned

  return (
    <div className="min-h-screen pb-28 lg:pb-8" style={{ background: QC_BG }}>
      <div className="mx-auto max-w-7xl lg:flex lg:gap-6 lg:p-6">

        {/* ── Sidebar (desktop) ─────────────────────────────────────────── */}
        <aside className="hidden lg:flex lg:flex-col w-64 shrink-0 rounded-3xl bg-white p-5 sticky top-6 self-start" style={{ minHeight: 'calc(100vh - 3rem)' }}>
          <div className="flex items-center gap-3 mb-8">
            <img src={appIcon} alt="" className="h-10 w-10 rounded-xl" />
            <div className="min-w-0">
              <p className="font-bold text-slate-800 leading-tight">Quality Control</p>
              <p className="text-[11px] text-slate-400">Alpha Flow</p>
            </div>
          </div>

          <p className="text-[11px] font-semibold text-slate-400 uppercase tracking-wider mb-2 px-3">Menu</p>
          <nav className="space-y-1 mb-6">
            {QC_TABS.map(([val]) => (
              <button key={val} onClick={() => setTab(val)}
                className={`w-full flex items-center gap-3 rounded-2xl px-3 py-2.5 text-sm font-semibold transition ${tab === val ? 'bg-indigo-600 text-white shadow-lg' : 'text-slate-600 hover:bg-slate-50'}`}>
                <TabIcon val={val} className="h-5 w-5" />
                <span className="flex-1 text-left">{TAB_NAMES[val]}</span>
                <span className={`text-[11px] font-bold rounded-full px-2 py-0.5 ${tab === val ? 'bg-white text-indigo-700' : 'bg-slate-100 text-slate-500'}`}>{countFor(val)}</span>
              </button>
            ))}
          </nav>

          <p className="text-[11px] font-semibold text-slate-400 uppercase tracking-wider mb-2 px-3">Tools</p>
          <nav className="space-y-1">
            <button onClick={() => setPickList('frozen')} className="w-full flex items-center gap-3 rounded-2xl px-3 py-2.5 text-sm font-semibold text-sky-700 hover:bg-sky-50">
              <span className="h-5 w-5 flex items-center justify-center">❄</span>
              <span className="flex-1 text-left">Frozen Pick List</span>
              <span className="text-[11px] font-bold rounded-full px-2 py-0.5 bg-sky-100 text-sky-700">{frozenRows.length}</span>
            </button>
            <button onClick={() => setPickList('later')} className="w-full flex items-center gap-3 rounded-2xl px-3 py-2.5 text-sm font-semibold text-violet-700 hover:bg-violet-50">
              <span className="h-5 w-5 flex items-center justify-center">📦</span>
              <span className="flex-1 text-left">Pick Later List</span>
              <span className="text-[11px] font-bold rounded-full px-2 py-0.5 bg-violet-100 text-violet-700">{laterRows.length}</span>
            </button>
            <button onClick={() => setShowPickers(true)} className="w-full flex items-center gap-3 rounded-2xl px-3 py-2.5 text-sm font-semibold text-slate-600 hover:bg-slate-50">
              <Icon name="users" className="h-5 w-5" /> Pickers &amp; performance
            </button>
            <button onClick={() => refresh(true)} className="w-full flex items-center gap-3 rounded-2xl px-3 py-2.5 text-sm font-semibold text-slate-600 hover:bg-slate-50">
              <Icon name="refresh" className="h-5 w-5" /> Refresh
            </button>
            <button onClick={() => setShowNamePrompt(true)} className="w-full flex items-center gap-3 rounded-2xl px-3 py-2.5 text-sm font-semibold text-slate-600 hover:bg-slate-50">
              <Icon name="user" className="h-5 w-5" /> Edit my name
            </button>
            <button onClick={signOut} className="w-full flex items-center gap-3 rounded-2xl px-3 py-2.5 text-sm font-semibold text-red-600 hover:bg-red-50">
              <Icon name="logout" className="h-5 w-5" /> Sign Out
            </button>
          </nav>

          <div className="mt-auto rounded-3xl bg-slate-900 text-white p-4">
            <p className="text-[11px] text-slate-400">Signed in as</p>
            <p className="font-bold truncate">{firstName || 'Set your name'}</p>
            <p className="text-[11px] text-slate-400 mt-2">{counts.verifiedToday} bill{counts.verifiedToday === 1 ? '' : 's'} verified today</p>
          </div>
        </aside>

        {/* ── Main ──────────────────────────────────────────────────────── */}
        <main className="flex-1 min-w-0 px-4 pt-4 lg:p-0">
          {/* Top bar */}
          <div className="flex items-center gap-3 mb-5">
            <img src={appIcon} alt="" className="h-10 w-10 rounded-xl lg:hidden" />
            <div className="min-w-0 flex-1">
              <h1 className="text-lg lg:text-2xl font-bold text-slate-900 truncate">
                <span className="lg:hidden">Quality Control</span>
                <span className="hidden lg:inline">QC Dashboard</span>
              </h1>
              <p className="text-[12px] text-slate-400 truncate">{todayLabel}</p>
            </div>
            {showPushBanner && (
              <button onClick={onEnablePush} disabled={pushBusy} title="Turn on QC alerts"
                className="relative h-11 w-11 rounded-full bg-white hidden lg:flex items-center justify-center text-slate-600 shadow-sm">
                <Icon name="bell" className="h-5 w-5" />
                <span className="absolute top-2.5 right-3 h-2 w-2 rounded-full bg-red-500" />
              </button>
            )}
            <button onClick={() => setShowNamePrompt(true)} className="flex items-center gap-2 rounded-full bg-white pl-1 pr-3 py-1 shadow-sm">
              <span className="h-9 w-9 rounded-full bg-indigo-100 text-indigo-700 font-bold flex items-center justify-center">
                {(firstName || '?').trim().charAt(0).toUpperCase()}
              </span>
              <span className="hidden sm:block text-left">
                <span className="block text-sm font-semibold text-slate-800 leading-tight truncate" style={{ maxWidth: 160 }}>{firstName || 'Set your name'}</span>
                <span className="block text-[11px] text-slate-400">QC Team ✎</span>
              </span>
            </button>
            <button onClick={() => setShowPickers(true)} className="lg:hidden h-11 w-11 rounded-full bg-white flex items-center justify-center text-indigo-600 shadow-sm" title="Pickers">
              <Icon name="users" className="h-5 w-5" />
            </button>
            <button onClick={signOut} className="lg:hidden h-11 w-11 rounded-full bg-white flex items-center justify-center text-red-500 shadow-sm" title="Sign Out">
              <Icon name="logout" className="h-5 w-5" />
            </button>
          </div>

          {/* Push banners */}
          {showPushBanner && (
            <div className="mb-5 rounded-3xl bg-white p-4 flex items-center gap-3">
              <div className="h-11 w-11 rounded-2xl bg-indigo-50 text-indigo-600 flex items-center justify-center shrink-0"><Icon name="bell" className="h-5 w-5" /></div>
              <div className="min-w-0 flex-1">
                <p className="text-sm font-bold text-slate-800">Turn on QC alerts</p>
                <p className="text-[12px] text-slate-500">Get notified the moment Billing verifies a bill — even when the app is closed.</p>
              </div>
              <button onClick={onEnablePush} disabled={pushBusy}
                className="shrink-0 rounded-2xl bg-indigo-600 text-white text-sm font-bold px-4 py-2.5 active:bg-indigo-700 disabled:bg-indigo-300">
                {pushBusy ? '…' : 'Enable'}
              </button>
            </div>
          )}
          {push.supported && push.permission === 'denied' && (
            <div className="mb-5 rounded-3xl bg-amber-50 border border-amber-200 p-4">
              <p className="text-[12px] text-amber-800">
                Notifications are blocked for this site. To receive QC alerts, enable notifications for this app in your browser settings.
              </p>
            </div>
          )}

          {/* Stat cards (tap to open that list) */}
          <div className="grid grid-cols-2 xl:grid-cols-4 gap-3 lg:gap-4 mb-5">
            <StatCard val="qc_pending" label="Pending" hint="Waiting for QC" value={counts.pending} active={tab === 'qc_pending'} onClick={() => setTab('qc_pending')} hero />
            <StatCard val="in_progress" label="In Progress" hint="Being checked" value={counts.inProgress} active={tab === 'in_progress'} onClick={() => setTab('in_progress')} tone="blue" />
            <StatCard val="qc_verified" label="Verified Today" hint="Ready for delivery" value={counts.verifiedToday} active={tab === 'qc_verified'} onClick={() => setTab('qc_verified')} tone="green" />
            <StatCard val="qc_returned" label="Returned" hint="Sent back" value={counts.returned} active={tab === 'qc_returned'} onClick={() => setTab('qc_returned')} tone="red" />
          </div>

          {/* List panel */}
          <section className="rounded-3xl bg-white p-4 lg:p-6">
            <div className="flex flex-wrap items-center gap-3 mb-4">
              <div className="min-w-0 flex-1 basis-full sm:basis-auto">
                <h2 className="text-lg font-bold text-slate-900">{TAB_NAMES[tab]} bills</h2>
                <p className="text-[12px] text-slate-400">
                  {qcDate ? `Showing ${qcDate}${tab === 'qc_verified' ? ' (verified)' : ''}` : 'Showing all dates'}
                  {list ? ` · ${list.length} bill${list.length === 1 ? '' : 's'}` : ''}
                </p>
              </div>
              <div className="flex items-center gap-2 w-full sm:w-auto">
                <input
                  type="date"
                  value={qcDate}
                  onChange={(e) => setQcDate(e.target.value)}
                  className="flex-1 sm:flex-none min-w-0 rounded-2xl bg-slate-50 border border-slate-200 px-3 py-2 text-sm outline-none focus:border-indigo-400"
                />
                <button
                  onClick={() => setQcDate(new Date().toISOString().slice(0, 10))}
                  className="rounded-2xl bg-slate-50 border border-slate-200 px-3 py-2 text-xs font-bold text-slate-600 hover:bg-slate-100">
                  Today
                </button>
                {qcDate && (
                  <button
                    onClick={() => setQcDate('')}
                    className="rounded-2xl border border-indigo-200 bg-indigo-50 px-3 py-2 text-xs font-bold text-indigo-700">
                    Clear
                  </button>
                )}
              </div>
              <div className="flex gap-2 w-full sm:w-auto">
                <button onClick={() => setPickList('frozen')}
                  className="flex-1 sm:flex-none rounded-2xl bg-sky-50 border border-sky-200 px-3 py-2 text-sm font-bold text-sky-700 hover:bg-sky-100">
                  ❄ Frozen{frozenRows.length ? ` (${frozenRows.length})` : ''}
                </button>
                <button onClick={() => setPickList('later')}
                  className="flex-1 sm:flex-none rounded-2xl bg-violet-50 border border-violet-200 px-3 py-2 text-sm font-bold text-violet-700 hover:bg-violet-100">
                  📦 Pick later{laterRows.length ? ` (${laterRows.length})` : ''}
                </button>
              </div>
            </div>

            {error && <p className="text-center text-sm text-red-500 py-6">Could not load.</p>}
            {!list && !error && (<div className="py-10 flex justify-center"><div className="h-7 w-7 rounded-full border-4 border-indigo-100 border-t-indigo-600 animate-spin" /></div>)}
            {list && list.length === 0 && (
              <div className="py-12 text-center">
                <div className="mx-auto h-14 w-14 rounded-2xl bg-slate-50 text-slate-300 flex items-center justify-center mb-3"><TabIcon val={tab} className="h-7 w-7" /></div>
                <p className="text-sm text-slate-400">Nothing here.</p>
              </div>
            )}
            {list && list.length > 0 && (
              <div className="grid gap-3 md:grid-cols-2">
                {list.map((d) => (
                  <button key={d.id} onClick={() => setOpen(d)}
                    className="w-full min-w-0 text-left rounded-2xl border border-slate-100 bg-slate-50 p-4 hover:bg-white hover:shadow-md hover:border-indigo-100 transition flex gap-3">
                    <span className="h-11 w-11 rounded-2xl bg-white text-indigo-600 font-bold flex items-center justify-center shrink-0 shadow-sm">
                      {(d.shop_name || '?').trim().charAt(0).toUpperCase()}
                    </span>
                    <span className="block min-w-0 flex-1">
                      <span className="flex items-start justify-between gap-2">
                        <span className="block min-w-0 font-semibold text-slate-800 break-words">{d.shop_name}</span>
                        <QcBadge status={d.qc_status} />
                      </span>
                      <span className="block text-[12px] text-slate-500 truncate mt-0.5">{d.route || 'No route'} · {d.sales_rep_name || ''}</span>
                      <span className="flex items-center gap-1 text-[11px] text-slate-400 mt-1">
                        <Icon name="clock" className="h-3.5 w-3.5" /> Billing: {fmtTime(d.created_at)}
                      </span>
                      {d.packed_by && <span className="block text-[11px] text-slate-500 mt-0.5">Packed by: <b>{d.packed_by}</b></span>}
                      {(d.qc_cartons > 0 || d.qc_partial_at || frozenByDelivery[d.id] > 0 || laterByDelivery[d.id] > 0) && (
                        <span className="flex flex-wrap gap-1.5 mt-1.5">
                          {d.qc_cartons > 0 && (
                            <span className="text-[11px] font-bold rounded-full bg-indigo-100 text-indigo-700 px-2.5 py-0.5">📦 {d.qc_cartons} carton{d.qc_cartons === 1 ? '' : 's'}</span>
                          )}
                          {d.qc_partial_at && d.qc_status !== 'qc_verified' && (
                            <span className="text-[11px] font-bold rounded-full bg-amber-100 text-amber-800 px-2.5 py-0.5">Partially verified</span>
                          )}
                          {frozenByDelivery[d.id] > 0 && (
                            <span className="text-[11px] font-bold rounded-full bg-sky-100 text-sky-700 px-2.5 py-0.5">❄ {frozenByDelivery[d.id]} frozen to add</span>
                          )}
                          {laterByDelivery[d.id] > 0 && (
                            <span className="text-[11px] font-bold rounded-full bg-violet-100 text-violet-700 px-2.5 py-0.5">📦 {laterByDelivery[d.id]} to pick later</span>
                          )}
                        </span>
                      )}
                    </span>
                  </button>
                ))}
              </div>
            )}
          </section>
        </main>
      </div>

      {/* ── Bottom navigation (phones/tablets) with centre Refresh button ── */}
      <nav className="lg:hidden fixed bottom-0 inset-x-0 z-30 safe-bottom">
        <div className="mx-3 mb-3 rounded-3xl bg-white shadow-2xl border border-slate-100 grid grid-cols-5 items-end px-1 pt-2 pb-2">
          {QC_TABS.slice(0, 2).map(([val]) => (
            <BottomTab key={val} val={val} active={tab === val} count={countFor(val)} onClick={() => setTab(val)} />
          ))}
          <div className="flex justify-center">
            <button onClick={() => refresh(true)} aria-label="Refresh"
              className="-mt-9 h-16 w-16 rounded-full bg-indigo-600 text-white shadow-xl border-4 flex items-center justify-center active:bg-indigo-700"
              style={{ borderColor: QC_BG }}>
              <Icon name="refresh" className="h-7 w-7" />
            </button>
          </div>
          {QC_TABS.slice(2).map(([val]) => (
            <BottomTab key={val} val={val} active={tab === val} count={countFor(val)} onClick={() => setTab(val)} />
          ))}
        </div>
      </nav>

      {pickList && (
        <FrozenPickModal key={pickList} kind={pickList} rows={pickList === 'later' ? laterRows : frozenRows} printedBy={firstName}
          onClose={() => setPickList(null)}
          onReload={async () => {
            const r = (await loadDeferredPickList(pickList)) || []
            if (pickList === 'later') setLaterRows(r); else setFrozenRows(r)
            return r
          }} />
      )}

      {showNamePrompt && (
        <NamePrompt
          current={needsName ? '' : (profile?.full_name || '')}
          mandatory={needsName}
          onClose={() => { if (!needsName) setShowNamePrompt(false) }}
          onSaved={async (name) => {
            await updateMyName(name)
            await refreshProfile()
            setShowNamePrompt(false)
          }}
        />
      )}
    </div>
  )
}

// ── v237 QC look: shared pieces (used only inside this file) ────────────────
const QC_BG = '#EEF0F8'
const TAB_NAMES = { qc_pending: 'Pending', in_progress: 'In Progress', qc_verified: 'Verified', qc_returned: 'Returned' }

function Icon({ name, className = 'h-5 w-5' }) {
  const p = { fill: 'none', stroke: 'currentColor', strokeWidth: 1.8, strokeLinecap: 'round', strokeLinejoin: 'round' }
  const paths = {
    clock: <><circle cx="12" cy="12" r="9" /><path d="M12 7v5l3 2" /></>,
    spinner: <><path d="M21 12a9 9 0 1 1-3-6.7" /><path d="M21 4v5h-5" /></>,
    check: <><circle cx="12" cy="12" r="9" /><path d="m8 12 3 3 5-6" /></>,
    back: <><path d="M9 14 4 9l5-5" /><path d="M4 9h11a5 5 0 0 1 0 10h-3" /></>,
    refresh: <><path d="M20 11a8 8 0 0 0-14.9-3.5" /><path d="M4 4v4h4" /><path d="M4 13a8 8 0 0 0 14.9 3.5" /><path d="M20 20v-4h-4" /></>,
    bell: <><path d="M6 8a6 6 0 1 1 12 0c0 7 3 8 3 8H3s3-1 3-8" /><path d="M10.3 21a1.9 1.9 0 0 0 3.4 0" /></>,
    user: <><circle cx="12" cy="8" r="4" /><path d="M4 21a8 8 0 0 1 16 0" /></>,
    logout: <><path d="M9 21H5a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2h4" /><path d="m16 17 5-5-5-5" /><path d="M21 12H9" /></>,
    box: <><path d="M21 8 12 3 3 8v8l9 5 9-5z" /><path d="m3 8 9 5 9-5" /><path d="M12 13v8" /></>,
    chevron: <path d="m15 18-6-6 6-6" />,
    users: <><circle cx="9" cy="8" r="3.5" /><path d="M2.5 20a6.5 6.5 0 0 1 13 0" /><path d="M16 4.5a3.5 3.5 0 0 1 0 7" /><path d="M18 14a6.5 6.5 0 0 1 3.5 6" /></>,
  }
  return <svg viewBox="0 0 24 24" className={className} {...p}>{paths[name] || null}</svg>
}

function TabIcon({ val, className }) {
  const name = val === 'qc_pending' ? 'clock' : val === 'in_progress' ? 'spinner' : val === 'qc_verified' ? 'check' : 'back'
  return <Icon name={name} className={className} />
}

function StatCard({ val, label, hint, value, active, onClick, hero = false, tone = 'blue' }) {
  const tones = {
    blue: 'bg-blue-50 text-blue-600',
    green: 'bg-green-50 text-green-600',
    red: 'bg-red-50 text-red-600'
  }
  if (hero) {
    return (
      <button onClick={onClick}
        className={`text-left rounded-3xl p-4 lg:p-5 text-white shadow-lg transition ${active ? 'ring-4 ring-indigo-200' : ''}`}
        style={{ background: 'linear-gradient(135deg, #4F5BF0 0%, #3B44D6 100%)' }}>
        <div className="flex items-start justify-between">
          <span className="h-11 w-11 rounded-2xl bg-white text-indigo-600 flex items-center justify-center"><TabIcon val={val} className="h-5 w-5" /></span>
          <span className="text-[10px] font-bold rounded-full bg-white text-indigo-700 px-2 py-0.5">{hint}</span>
        </div>
        <p className="text-[13px] text-indigo-100 mt-4">{label}</p>
        <p className="text-3xl font-bold leading-tight">{Number(value || 0).toLocaleString('en-IN')}</p>
      </button>
    )
  }
  return (
    <button onClick={onClick}
      className={`text-left rounded-3xl bg-white p-4 lg:p-5 transition hover:shadow-md ${active ? 'ring-2 ring-indigo-400' : ''}`}>
      <div className="flex items-start justify-between">
        <span className={`h-11 w-11 rounded-2xl flex items-center justify-center ${tones[tone]}`}><TabIcon val={val} className="h-5 w-5" /></span>
        <span className={`text-[10px] font-bold rounded-full px-2 py-0.5 ${tones[tone]}`}>{hint}</span>
      </div>
      <p className="text-[13px] text-slate-500 mt-4">{label}</p>
      <p className="text-3xl font-bold text-slate-900 leading-tight">{Number(value || 0).toLocaleString('en-IN')}</p>
    </button>
  )
}

function BottomTab({ val, active, count, onClick }) {
  return (
    <button onClick={onClick} className={`flex flex-col items-center gap-0.5 py-1 ${active ? 'text-indigo-600' : 'text-slate-400'}`}>
      <span className="relative">
        <TabIcon val={val} className="h-6 w-6" />
        {count > 0 && (
          <span style={{ minWidth: 18, height: 18, fontSize: 9 }} className={`absolute -top-1.5 -right-3 px-1 rounded-full font-bold flex items-center justify-center ${active ? 'bg-indigo-600 text-white' : 'bg-slate-200 text-slate-600'}`}>
            {count > 999 ? '999+' : count}
          </span>
        )}
      </span>
      <span className="text-[10px] font-semibold">{TAB_NAMES[val]}</span>
    </button>
  )
}

function NamePrompt({ current, mandatory, onClose, onSaved }) {
  const [name, setName] = useState(current || '')
  const [busy, setBusy] = useState(false)
  const save = async () => {
    if (!name.trim()) { alert('Please enter your name.'); return }
    setBusy(true)
    try { await onSaved(name.trim()) }
    catch (e) { console.error(e); alert('Could not save. Try again.'); setBusy(false) }
  }
  return (
    <div className="fixed inset-0 z-[60] flex items-center justify-center bg-black/50 p-4">
      <div className="bg-white w-full max-w-sm rounded-3xl p-6">
        <h3 className="font-bold text-slate-800 text-lg mb-1">{mandatory ? 'Welcome! What\u2019s your name?' : 'Edit your name'}</h3>
        <p className="text-sm text-slate-500 mb-3">
          {mandatory
            ? 'Enter your name so your QC work is tracked correctly in reports.'
            : 'Update the name shown on your QC activity.'}
        </p>
        <input value={name} onChange={(e) => setName(e.target.value)} placeholder="Your name" autoFocus
          onKeyDown={(e) => e.key === 'Enter' && save()}
          className="w-full rounded-2xl bg-slate-50 border border-slate-200 px-3 py-3 text-sm outline-none focus:border-indigo-400 mb-4" />
        <div className="flex gap-2">
          {!mandatory && (
            <button onClick={onClose} className="flex-1 rounded-2xl border border-slate-200 py-3 font-semibold text-slate-600">Cancel</button>
          )}
          <button onClick={save} disabled={busy} className="flex-1 rounded-2xl bg-indigo-600 text-white py-3 font-bold disabled:bg-slate-300">
            {busy ? 'Saving…' : 'Save'}
          </button>
        </div>
      </div>
    </div>
  )
}

function QcBadge({ status }) {
  const map = {
    qc_pending: ['Pending', 'bg-amber-50 text-amber-700', 'bg-amber-400'],
    in_progress: ['In Progress', 'bg-blue-50 text-blue-700', 'bg-blue-500'],
    qc_partial: ['Partially verified', 'bg-amber-50 text-amber-800', 'bg-amber-500'],
    qc_verified: ['Verified', 'bg-green-50 text-green-700', 'bg-green-500'],
    qc_returned: ['Returned', 'bg-red-50 text-red-700', 'bg-red-500']
  }
  const [text, cls, dot] = map[status] || ['', '', '']
  if (!text) return null
  return (
    <span className={`inline-flex items-center gap-1.5 text-[11px] font-semibold px-2.5 py-1 rounded-full shrink-0 ${cls}`}>
      <span className={`h-1.5 w-1.5 rounded-full ${dot}`} />{text}
    </span>
  )
}

function fmtTime(iso) {
  return iso ? new Date(iso).toLocaleString('en-IN', { day: 'numeric', month: 'short', hour: 'numeric', minute: '2-digit', hour12: true }) : ''
}

// --- QC detail: per-product verification, auto-save, resume -----------------
function QcDetail({ delivery, qcUser, onBack, onDone }) {
  const [items, setItems] = useState(null)
  const [packedBy, setPackedBy] = useState(delivery.packed_by || '')
  // v239: a partially verified bill remembers its checklist.
  const [checks, setChecks] = useState(() => (delivery.qc_partial_checklist && typeof delivery.qc_partial_checklist === 'object') ? delivery.qc_partial_checklist : {})
  const [partialAt, setPartialAt] = useState(delivery.qc_partial_at || null)
  // v240: Packed By list comes from QC's picker list (falls back to the old fixed list).
  const [pickers, setPickers] = useState(() => PACKING_STAFF.map((name) => ({ name })))
  useEffect(() => { loadQcPickers().then((l) => { if (l && l.length) setPickers(l) }).catch(() => {}) }, [])
  const pickerNames = pickers.map((p) => p.name)
  if (packedBy && !pickerNames.includes(packedBy)) pickerNames.push(packedBy)   // a removed picker on an older bill
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState(false)
  const [errorModal, setErrorModal] = useState(null) // item being error-reported
  const isVerified = delivery.qc_status === 'qc_verified'

  useEffect(() => {
    (async () => {
      try { setItems(await loadQcItemsWithState(delivery)) }
      catch (e) { console.error(e); setError(true) }
    })()
  }, [delivery])

  // Progress: a product is "processed" when verified OR an error was reported.
  const processed = useMemo(() => (items || []).filter((i) => i.qc_state === 'verified' || i.qc_state === 'error').length, [items])
  const total = items?.length || 0
  const pct = total ? Math.round((processed / total) * 100) : 0
  const allProcessed = total > 0 && processed === total

  const allRequiredChecked = REQUIRED.every((k) => checks[k])
  // v242: how many cartons the bill was packed into — required for the final verify.
  const [cartons, setCartons] = useState(() => (delivery.qc_cartons ? String(delivery.qc_cartons) : ''))
  const cartonCount = /^\d+$/.test(cartons) ? Number(cartons) : 0
  const cartonsOk = cartonCount >= 1 && cartonCount <= 999
  const stepCartons = (d) => setCartons((c) => String(Math.min(999, Math.max(1, (/^\d+$/.test(c) ? Number(c) : 0) + d))))
  const canVerify = !!packedBy && allProcessed && allRequiredChecked && cartonsOk && !isVerified

  // Update one item locally + auto-save to DB, and mark delivery in-progress.
  const patchItem = async (item, patch) => {
    setItems((cur) => cur.map((x) => x.id === item.id ? { ...x, ...patch } : x))
    try {
      await saveQcItemState(item.id, { ...patch, qc_packed_by: packedBy || item.qc_packed_by || null })
      await markQcInProgress(delivery)
    } catch (e) { console.error('auto-save failed', e) }
  }

  const verifyProduct = (item) => patchItem(item, { qc_state: 'verified', qc_error_type: null })

  // v238/v239: Frozen (cold storage) or Pick later (other warehouse): the
  // product stays "to add" (bill In Progress) until QC verifies it was added.
  const toggleDefer = async (item, kind, on) => {
    const before = { qc_frozen: !!item.qc_frozen, qc_pick_later: !!item.qc_pick_later }
    const next = kind === 'frozen'
      ? { qc_frozen: on, qc_pick_later: on ? false : before.qc_pick_later }
      : { qc_pick_later: on, qc_frozen: on ? false : before.qc_frozen }
    setItems((cur) => cur.map((x) => x.id === item.id ? { ...x, ...next } : x))
    try {
      await setQcItemDefer(item.id, kind, on)
      await markQcInProgress(delivery)
    } catch (e) {
      setItems((cur) => cur.map((x) => x.id === item.id ? { ...x, ...before } : x))
      alert(e?.message === 'DEFER_NOT_INSTALLED'
        ? `This button is not switched on yet. Ask Admin to run ${kind === 'frozen' ? 'sql/79_qc_frozen_items.sql' : 'sql/80_qc_pick_later_partial.sql'} in Supabase.`
        : 'Could not save. Try again.')
    }
  }
  const isWaiting = (i) => (i.qc_frozen || i.qc_pick_later) && i.qc_state !== 'verified' && i.qc_state !== 'error'
  const frozenLeft = (items || []).filter((i) => i.qc_frozen && isWaiting(i)).length
  const laterLeft = (items || []).filter((i) => i.qc_pick_later && isWaiting(i)).length
  const deferLeft = frozenLeft + laterLeft
  const unverifyProduct = (item) => patchItem(item, { qc_state: 'pending' })

  const doVerify = async () => {
    if (!canVerify) return
    setBusy(true)
    try {
      // v242: save the carton count first. If sql/82 isn't installed yet the
      // bill is still verified (the count just isn't stored).
      try { await qcSetCartons(delivery, cartonCount) }
      catch (e) { if (e?.message !== 'CARTONS_NOT_INSTALLED') throw e; console.warn('cartons not saved: run sql/82') }
      await qcVerifyGroup(delivery, packedBy, checks); onDone()
    }
    catch (e) { console.error(e); alert('Could not verify. Try again.'); setBusy(false) }
  }

  const remaining = total - processed
  // v239: everything is checked except products still to add.
  const onlyDeferredLeft = !allProcessed && deferLeft > 0 && deferLeft === remaining
  const canPartial = onlyDeferredLeft && !!packedBy && allRequiredChecked && !isVerified && !partialAt
  const doPartial = async () => {
    if (!canPartial) return
    setBusy(true)
    try {
      await qcMarkPartial(delivery, packedBy, checks)
      if (cartonsOk) { try { await qcSetCartons(delivery, cartonCount) } catch (_) { /* entered again at final verify */ } }
      setPartialAt(new Date().toISOString())
      onDone()
    } catch (e) {
      console.error(e)
      alert(e?.message === 'PARTIAL_NOT_INSTALLED'
        ? 'Partial verification is not switched on yet. Ask Admin to run sql/80_qc_pick_later_partial.sql in Supabase.'
        : 'Could not save. Try again.')
      setBusy(false)
    }
  }
  const statusNow = isVerified ? 'qc_verified' : partialAt ? 'qc_partial' : (processed > 0 ? 'in_progress' : 'qc_pending')
  const actionProps = { canVerify, busy, doVerify, onlyDeferredLeft, canPartial, doPartial, partialAt, allProcessed, remaining, frozenLeft, laterLeft, packedBy, allRequiredChecked, cartonsOk }

  return (
    <div className="min-h-screen pb-36 lg:pb-10" style={{ background: QC_BG }}>
      <div className="mx-auto max-w-5xl px-4 pt-4 lg:px-6 lg:pt-6">
        {/* Top bar */}
        <div className="flex items-center gap-3 mb-5">
          <button onClick={onBack} aria-label="Back" className="h-11 w-11 rounded-full bg-white flex items-center justify-center text-slate-600 shadow-sm hover:bg-slate-50">
            <Icon name="chevron" className="h-5 w-5" />
          </button>
          <div className="min-w-0 flex-1">
            <h1 className="text-lg lg:text-2xl font-bold text-slate-900 truncate">{delivery.shop_name}</h1>
            <p className="text-[12px] text-slate-400 truncate">{delivery.route || 'No route'} · {delivery.sales_rep_name || ''}</p>
          </div>
          <QcBadge status={statusNow} />
        </div>

        {/* v240: Picker first — who picked & packed this bill. */}
        <div className={`rounded-3xl bg-white p-4 mb-4 flex flex-col sm:flex-row sm:items-center gap-3 ${!packedBy && !isVerified ? 'ring-2 ring-amber-300' : ''}`}>
          <div className="flex items-center gap-3 sm:w-56 shrink-0">
            <span className="h-11 w-11 rounded-2xl bg-indigo-50 text-indigo-600 flex items-center justify-center"><Icon name="users" className="h-5 w-5" /></span>
            <div>
              <p className="text-sm font-bold text-slate-900">Picked &amp; packed by *</p>
              <p className="text-[11px] text-slate-400">Used for picker performance</p>
            </div>
          </div>
          <select value={packedBy} onChange={(e) => setPackedBy(e.target.value)} disabled={isVerified}
            className="w-full flex-1 rounded-2xl bg-slate-50 border border-slate-200 px-3 py-3 text-sm font-semibold outline-none focus:border-indigo-400">
            <option value="">Select picker…</option>
            {pickerNames.map((n) => <option key={n} value={n}>{n}</option>)}
          </select>
        </div>

        {/* Phones: progress → products → checklist.
            Desktop: progress + checklist on the left, products on the right. */}
        <div className="grid gap-4 lg:grid-cols-3 lg:gap-6">
          <div className="lg:col-span-1">
            {total > 0 && (
              <div className="rounded-3xl p-5 text-white shadow-lg" style={{ background: 'linear-gradient(135deg, #4F5BF0 0%, #3B44D6 100%)' }}>
                <div className="flex items-center justify-between">
                  <span className="h-11 w-11 rounded-2xl bg-white text-indigo-600 flex items-center justify-center"><Icon name="box" className="h-5 w-5" /></span>
                  <span className="text-[11px] font-bold rounded-full bg-white text-indigo-700 px-2.5 py-0.5">{pct}% done</span>
                </div>
                <p className="text-[13px] text-indigo-100 mt-4">Products checked</p>
                <p className="text-3xl font-bold leading-tight">{processed} <span className="text-lg text-indigo-200">/ {total}</span></p>
                <div className="h-2 rounded-full bg-indigo-400 overflow-hidden mt-3">
                  <div className="h-full bg-white transition-all" style={{ width: `${pct}%` }} />
                </div>

                {/* v242: number of cartons — required before the final QC Verify */}
                <div className="mt-4 pt-4 border-t border-indigo-400">
                  <p className="text-[13px] text-indigo-100">Cartons packed {!isVerified && <span className="text-white font-bold">*</span>}</p>
                  {isVerified ? (
                    <p className="text-3xl font-bold leading-tight">{delivery.qc_cartons || cartons || '—'} <span className="text-lg text-indigo-200">carton{(delivery.qc_cartons || cartonCount) === 1 ? '' : 's'}</span></p>
                  ) : (
                    <div className="flex items-center gap-2 mt-1.5">
                      <button type="button" onClick={() => stepCartons(-1)} aria-label="One carton less"
                        className="h-11 w-11 rounded-2xl bg-white text-indigo-700 text-2xl font-bold shrink-0 active:bg-indigo-50">−</button>
                      <input value={cartons} inputMode="numeric" placeholder="0" aria-label="Number of cartons"
                        onChange={(e) => setCartons(e.target.value.replace(/\D/g, '').slice(0, 3))}
                        className={`min-w-0 flex-1 h-11 rounded-2xl bg-white text-center text-2xl font-extrabold text-indigo-800 outline-none ${!cartonsOk && allProcessed ? 'ring-4 ring-amber-300' : ''}`} />
                      <button type="button" onClick={() => stepCartons(1)} aria-label="One carton more"
                        className="h-11 w-11 rounded-2xl bg-white text-indigo-700 text-2xl font-bold shrink-0 active:bg-indigo-50">+</button>
                    </div>
                  )}
                  {!isVerified && !cartonsOk && <p className="text-[11px] text-indigo-200 mt-1.5">How many cartons is this order packed in?</p>}
                </div>
              </div>
            )}

          </div>

          <section className="lg:col-span-2 lg:row-span-2 lg:self-start rounded-3xl bg-white p-4 lg:p-5">
            <div className="flex items-center justify-between mb-3">
              <h2 className="text-lg font-bold text-slate-900">Products</h2>
              {total > 0 && <span className="text-[12px] text-slate-400">{remaining > 0 ? `${remaining} left` : 'All checked'}</span>}
            </div>
            {error && <p className="text-center text-sm text-red-500 py-4">Could not load items.</p>}
            {!items && !error && (<div className="py-8 flex justify-center"><div className="h-6 w-6 rounded-full border-4 border-indigo-100 border-t-indigo-600 animate-spin" /></div>)}
            {items && (
              <div className="space-y-3">
                {items.map((it) => {
                  const waiting = isWaiting(it)
                  const frozenWaiting = waiting && it.qc_frozen
                  const laterWaiting = waiting && !it.qc_frozen && it.qc_pick_later
                  const cardCls = it.qc_state === 'verified' ? 'border-green-200 bg-green-50'
                    : it.qc_state === 'error' ? 'border-amber-200 bg-amber-50'
                    : frozenWaiting ? 'border-sky-200 bg-sky-50'
                    : laterWaiting ? 'border-violet-200 bg-violet-50' : 'border-slate-100 bg-slate-50'
                  return (
                  <div key={it.id} className={`rounded-2xl border p-4 ${cardCls}`}>
                    <div className="flex items-start justify-between gap-3">
                      <div className="min-w-0">
                        <p className="text-sm font-semibold text-slate-800">{it.product_name}</p>
                        <div className="mt-2 flex flex-wrap items-center gap-2">
                          <span className="inline-flex items-center gap-1.5 rounded-xl bg-white border border-indigo-100 px-3 py-1.5">
                            <span className="text-[10px] font-semibold text-indigo-500 uppercase">Qty</span>
                            <span className="text-base font-extrabold text-indigo-800">{it.ordered_qty}</span>
                            <span className="text-xs font-semibold text-indigo-500">{it.unit}</span>
                          </span>
                          {it.qc_frozen && <span className="text-[11px] font-bold rounded-full bg-sky-100 text-sky-700 px-2.5 py-1">❄ Frozen</span>}
                          {!it.qc_frozen && it.qc_pick_later && <span className="text-[11px] font-bold rounded-full bg-violet-100 text-violet-700 px-2.5 py-1">📦 Pick later</span>}
                        </div>
                        {frozenWaiting && (
                          <p className="text-[12px] text-sky-800 mt-1.5">On the Frozen Pick List. Add it from cold storage, then tap Verify.</p>
                        )}
                        {laterWaiting && (
                          <p className="text-[12px] text-violet-800 mt-1.5">On the Pick Later List. Add it from the other warehouse, then tap Verify.</p>
                        )}
                        {it.qc_state === 'error' && (
                          <p className="text-[12px] text-amber-700 mt-1.5">⚠ {it.qc_error_type}{it.qc_remarks ? ` — ${it.qc_remarks}` : ''}</p>
                        )}
                      </div>
                      <StateChip state={frozenWaiting ? 'frozen' : laterWaiting ? 'later' : it.qc_state} />
                    </div>
                    {!isVerified && (
                      <div className="flex flex-wrap gap-2 mt-3">
                        {it.qc_state === 'verified' ? (
                          <button onClick={() => unverifyProduct(it)}
                            className="flex-1 sm:flex-none text-xs font-bold text-slate-600 bg-white border border-slate-200 rounded-xl px-4 py-2 hover:bg-slate-50">Undo</button>
                        ) : (
                          <button onClick={() => verifyProduct(it)}
                            className="flex-1 sm:flex-none text-xs font-bold text-white bg-green-600 rounded-xl px-4 py-2 hover:bg-green-700">{waiting ? '✓ Added — Verify' : '✓ Verify'}</button>
                        )}
                        <button onClick={() => setErrorModal(it)}
                          className="flex-1 sm:flex-none text-xs font-bold text-amber-700 bg-white border border-amber-200 rounded-xl px-4 py-2 hover:bg-amber-50">⚠ Report Error</button>
                        {it.qc_state !== 'verified' && it.qc_state !== 'error' && (
                          it.qc_frozen ? (
                            <button onClick={() => toggleDefer(it, 'frozen', false)}
                              className="flex-1 sm:flex-none text-xs font-bold text-sky-700 bg-white border border-sky-200 rounded-xl px-4 py-2 hover:bg-sky-50">Not frozen</button>
                          ) : it.qc_pick_later ? (
                            <button onClick={() => toggleDefer(it, 'later', false)}
                              className="flex-1 sm:flex-none text-xs font-bold text-violet-700 bg-white border border-violet-200 rounded-xl px-4 py-2 hover:bg-violet-50">Pick now</button>
                          ) : (
                            <>
                              <button onClick={() => toggleDefer(it, 'frozen', true)}
                                className="flex-1 sm:flex-none text-xs font-bold text-sky-700 bg-white border border-sky-200 rounded-xl px-4 py-2 hover:bg-sky-50">❄ Frozen</button>
                              <button onClick={() => toggleDefer(it, 'later', true)}
                                className="flex-1 sm:flex-none text-xs font-bold text-violet-700 bg-white border border-violet-200 rounded-xl px-4 py-2 hover:bg-violet-50">📦 Pick later</button>
                            </>
                          )
                        )}
                      </div>
                    )}
                  </div>
                  )
                })}
              </div>
            )}
          </section>

          <div className="lg:col-span-1 space-y-4">
            {!isVerified && (
              <div className="rounded-3xl bg-white p-4">
                <p className="text-[11px] font-semibold text-slate-400 uppercase tracking-wider mb-1">QC Checklist</p>
                {CHECKLIST.map((c) => (
                  <label key={c.key} className="flex items-center gap-3 py-2.5 cursor-pointer border-b border-slate-50 last:border-0">
                    <input type="checkbox" checked={!!checks[c.key]}
                      onChange={(e) => setChecks((cur) => ({ ...cur, [c.key]: e.target.checked }))}
                      className="h-5 w-5 accent-indigo-600" />
                    <span className="text-sm text-slate-700">{c.label}</span>
                    {REQUIRED.includes(c.key) && <span className="text-[10px] font-semibold text-red-400 ml-auto">required</span>}
                  </label>
                ))}
              </div>
            )}

            {/* Verify (desktop: in the column; phones: fixed at the bottom) */}
            {!isVerified && (
              <div className="hidden lg:block">
                <QcActions {...actionProps} />
              </div>
            )}
            {isVerified && (
              <div className="rounded-3xl bg-green-50 border border-green-200 text-green-700 p-4 font-bold text-center">
                ✓ QC Verified — Ready for Delivery{delivery.packed_by ? ` · Packed by ${delivery.packed_by}` : ''}
              </div>
            )}
          </div>
        </div>
      </div>

      {/* Phones: verify button fixed at the bottom */}
      {!isVerified && (
        <div className="lg:hidden fixed bottom-0 inset-x-0 z-30 safe-bottom">
          <div className="mx-3 mb-3 rounded-3xl bg-white shadow-2xl border border-slate-100 p-3">
            <QcActions {...actionProps} />
          </div>
        </div>
      )}

      {errorModal && (
        <ErrorModal item={errorModal} onClose={() => setErrorModal(null)}
          onSave={async (errType, remarks) => {
            await patchItem(errorModal, { qc_state: 'error', qc_error_type: errType, qc_remarks: remarks })
            setErrorModal(null)
          }} />
      )}
    </div>
  )
}

function VerifyButton({ onClick, disabled, busy }) {
  return (
    <button onClick={onClick} disabled={disabled}
      className="w-full rounded-2xl bg-indigo-600 text-white py-3.5 font-bold shadow-lg hover:bg-indigo-700 disabled:bg-slate-300 disabled:shadow-none">
      {busy ? 'Verifying…' : '✓ QC Verify — Ready for Delivery'}
    </button>
  )
}

function fmtShort(iso) {
  if (!iso) return ''
  const d = new Date(iso)
  const p = (n) => String(n).padStart(2, '0')
  let h = d.getHours(); const ap = h >= 12 ? 'PM' : 'AM'; h = h % 12 || 12
  return `${p(d.getDate())}/${p(d.getMonth() + 1)}, ${h}:${p(d.getMinutes())} ${ap}`
}

// v239: bottom action area — Partially Verify while only Frozen / Pick-later
// products are left; the full QC Verify once everything has been added.
function QcActions({ canVerify, busy, doVerify, onlyDeferredLeft, canPartial, doPartial, partialAt, allProcessed, remaining, frozenLeft, laterLeft, packedBy, allRequiredChecked, cartonsOk = true }) {
  const toAdd = [frozenLeft ? `❄ ${frozenLeft} frozen` : '', laterLeft ? `📦 ${laterLeft} pick later` : ''].filter(Boolean).join(' · ')

  if (onlyDeferredLeft && !partialAt) {
    return (
      <>
        <button onClick={doPartial} disabled={!canPartial || busy}
          className="w-full rounded-2xl bg-amber-500 text-white py-3.5 font-bold shadow-lg hover:bg-amber-600 disabled:bg-slate-300 disabled:shadow-none">
          {busy ? 'Saving…' : 'Partially Verify'}
        </button>
        <p className="text-center text-[11px] text-slate-500 mt-2">
          {!packedBy ? 'Select who packed this order' : !allRequiredChecked ? 'Complete all required checks' : `To add later: ${toAdd}. The bill stays In Progress.`}
        </p>
      </>
    )
  }
  if (onlyDeferredLeft && partialAt) {
    return (
      <>
        <div className="rounded-2xl bg-amber-50 border border-amber-200 px-3 py-2 mb-2 text-center">
          <p className="text-[12px] font-bold text-amber-800">Partially verified · {fmtShort(partialAt)}</p>
          <p className="text-[11px] text-amber-700">Still to add: {toAdd}. Tap “Added — Verify” on each, then QC Verify.</p>
        </div>
        <VerifyButton onClick={doVerify} disabled busy={false} />
      </>
    )
  }
  return (
    <>
      <VerifyButton onClick={doVerify} disabled={!canVerify || busy} busy={busy} />
      {!canVerify && !busy && (
        <p className="text-center text-[11px] text-slate-400 mt-2">
          {!allProcessed ? `${remaining} product(s) still pending` : !packedBy ? 'Select who packed this order' : !allRequiredChecked ? 'Complete all required checks' : !cartonsOk ? 'Enter the number of cartons (blue box)' : 'Complete the bill'} to verify.
        </p>
      )}
    </>
  )
}

function StateChip({ state }) {
  if (state === 'verified') return <span className="text-[11px] font-semibold px-2.5 py-1 rounded-full bg-white text-green-700 border border-green-200 shrink-0">✓ Verified</span>
  if (state === 'error') return <span className="text-[11px] font-semibold px-2.5 py-1 rounded-full bg-white text-amber-700 border border-amber-200 shrink-0">⚠ Error</span>
  if (state === 'frozen') return <span className="text-[11px] font-semibold px-2.5 py-1 rounded-full bg-white text-sky-700 border border-sky-200 shrink-0">❄ To add</span>
  if (state === 'later') return <span className="text-[11px] font-semibold px-2.5 py-1 rounded-full bg-white text-violet-700 border border-violet-200 shrink-0">📦 To add</span>
  return <span className="text-[11px] font-semibold px-2.5 py-1 rounded-full bg-white text-slate-500 border border-slate-200 shrink-0">⏳ Pending</span>
}

function ErrorModal({ item, onClose, onSave }) {
  const [errType, setErrType] = useState(item.qc_error_type || '')
  const [remarks, setRemarks] = useState(item.qc_remarks || '')
  const [busy, setBusy] = useState(false)
  const save = async () => {
    if (!errType) { alert('Select an error type.'); return }
    setBusy(true)
    try { await onSave(errType, remarks.trim()) }
    catch (e) { console.error(e); alert('Could not save.'); setBusy(false) }
  }
  return (
    <div className="fixed inset-0 z-50 flex items-end sm:items-center justify-center bg-black/40 p-0 sm:p-4" onClick={onClose}>
      <div className="bg-white w-full sm:max-w-md rounded-t-3xl sm:rounded-3xl p-5 max-h-[85vh] overflow-y-auto" onClick={(e) => e.stopPropagation()}>
        <h3 className="font-bold text-slate-800 mb-1">Report Error</h3>
        <p className="text-sm text-slate-500 mb-3">{item.product_name}</p>
        <label className="block text-xs font-semibold text-slate-400 mb-1">Error Type</label>
        <select value={errType} onChange={(e) => setErrType(e.target.value)}
          className="w-full rounded-2xl bg-slate-50 border border-slate-200 px-3 py-3 text-sm outline-none focus:border-indigo-400 mb-3">
          <option value="">Select…</option>
          {QC_ERROR_TYPES.map((t) => <option key={t} value={t}>{t}</option>)}
        </select>
        <label className="block text-xs font-semibold text-slate-400 mb-1">Remarks</label>
        <textarea value={remarks} onChange={(e) => setRemarks(e.target.value)} rows={3}
          className="w-full rounded-2xl bg-slate-50 border border-slate-200 px-3 py-2.5 text-sm outline-none focus:border-indigo-400 mb-4" placeholder="Optional details…" />
        <div className="flex gap-2">
          <button onClick={onClose} className="flex-1 rounded-2xl border border-slate-200 py-3 font-semibold text-slate-600">Cancel</button>
          <button onClick={save} disabled={busy} className="flex-1 rounded-2xl bg-amber-500 text-white py-3 font-bold disabled:bg-slate-300">
            {busy ? 'Saving…' : 'Save Error'}
          </button>
        </div>
      </div>
    </div>
  )
}

// ── v238: Frozen Pick List (choose routes → Download PDF / Print) ───────────
const PICK_UI = {
  frozen: { icon: '❄', title: 'Frozen Pick List', sub: 'Frozen products still to add, on bills that are not QC verified yet.', empty: 'No frozen products waiting. Mark a product ❄ Frozen on a bill to add it here.', tone: 'sky' },
  later: { icon: '📦', title: 'Pick Later List', sub: 'Products to pick from the other warehouse, on bills that are not QC verified yet.', empty: 'Nothing to pick later. Mark a product 📦 Pick later on a bill to add it here.', tone: 'violet' }
}
const TONE = {
  sky: { tile: 'bg-sky-100 text-sky-700', on: 'bg-sky-600 text-white border-sky-600', outline: 'border-sky-200 text-sky-700', solid: 'bg-sky-600', spin: 'border-sky-100 border-t-sky-600' },
  violet: { tile: 'bg-violet-100 text-violet-700', on: 'bg-violet-600 text-white border-violet-600', outline: 'border-violet-200 text-violet-700', solid: 'bg-violet-600', spin: 'border-violet-100 border-t-violet-600' }
}

function FrozenPickModal({ kind = 'frozen', rows: initialRows, printedBy, onClose, onReload }) {
  const ui = PICK_UI[kind] || PICK_UI.frozen
  const T = TONE[ui.tone]
  const [rows, setRows] = useState(initialRows || [])
  const [loading, setLoading] = useState(false)
  const routeCounts = useMemo(() => {
    const m = new Map()
    for (const r of rows) m.set(r.route, (m.get(r.route) || 0) + 1)
    return Array.from(m.entries()).sort((a, b) => a[0].localeCompare(b[0]))
  }, [rows])
  const [picked, setPicked] = useState(() => new Set())   // empty = all routes
  useEffect(() => {
    let live = true
    setLoading(true)
    onReload().then((r) => { if (live) setRows(r) }).catch(() => {}).finally(() => { if (live) setLoading(false) })
    return () => { live = false }
    // eslint-disable-next-line
  }, [])

  const chosen = filterByRoutes(rows, Array.from(picked))
  const totals = frozenTotals(chosen)
  const routesLabel = picked.size === 0 ? 'All routes' : Array.from(picked).join(', ')
  const toggle = (route) => setPicked((cur) => { const n = new Set(cur); n.has(route) ? n.delete(route) : n.add(route); return n })

  const makeDoc = () => buildFrozenPickListPdf(chosen, { routesLabel, printedBy, kind })
  const fileName = () => frozenPickListFileName(new Date(), kind)
  const download = () => { try { makeDoc().save(fileName()) } catch (e) { console.error(e); alert('Could not create the PDF.') } }
  const print = () => {
    try {
      const doc = makeDoc(); doc.autoPrint()
      const url = doc.output('bloburl')
      const w = window.open(url, '_blank')
      if (!w) doc.save(fileName())   // pop-up blocked → download instead
    } catch (e) { console.error(e); alert('Could not print the PDF.') }
  }

  return (
    <div className="fixed inset-0 z-50 flex items-end sm:items-center justify-center bg-black/40 p-0 sm:p-4" onClick={onClose}>
      <div className="bg-white w-full sm:max-w-lg rounded-t-3xl sm:rounded-3xl p-5 max-h-[90vh] overflow-y-auto" onClick={(e) => e.stopPropagation()}>
        <div className="flex items-start gap-3 mb-4">
          <div className={`h-11 w-11 rounded-2xl flex items-center justify-center text-xl shrink-0 ${T.tile}`}>{ui.icon}</div>
          <div className="min-w-0 flex-1">
            <h3 className="font-bold text-slate-900 text-lg leading-tight">{ui.title}</h3>
            <p className="text-[12px] text-slate-500">{ui.sub}</p>
          </div>
          <button onClick={onClose} aria-label="Close" className="h-9 w-9 rounded-full hover:bg-slate-100 text-slate-500 text-lg">✕</button>
        </div>

        {loading && rows.length === 0 && (<div className="py-8 flex justify-center"><div className={`h-6 w-6 rounded-full border-4 animate-spin ${T.spin}`} /></div>)}
        {!loading && rows.length === 0 && (
          <p className="text-center text-sm text-slate-400 py-8">{ui.empty}</p>
        )}

        {rows.length > 0 && (
          <>
            <p className="text-[11px] font-semibold text-slate-400 uppercase tracking-wider mb-2">Routes</p>
            <div className="flex flex-wrap gap-2 mb-4">
              <button onClick={() => setPicked(new Set())}
                className={`rounded-2xl px-3 py-2 text-xs font-bold border ${picked.size === 0 ? T.on : 'bg-white text-slate-600 border-slate-200'}`}>
                All routes ({rows.length})
              </button>
              {routeCounts.map(([route, n]) => (
                <button key={route} onClick={() => toggle(route)}
                  className={`rounded-2xl px-3 py-2 text-xs font-bold border ${picked.has(route) ? T.on : 'bg-white text-slate-600 border-slate-200'}`}>
                  {route} ({n})
                </button>
              ))}
            </div>

            <div className="rounded-2xl bg-slate-50 border border-slate-100 p-3 mb-4">
              <p className="text-[11px] font-semibold text-slate-400 uppercase tracking-wider mb-2">Totals to pick</p>
              {totals.length === 0 && <p className="text-sm text-slate-400">Nothing on the chosen routes.</p>}
              <div className="space-y-1.5">
                {totals.map((t) => (
                  <div key={t.product + t.unit} className="flex items-start justify-between gap-3 text-sm">
                    <span className="text-slate-700 min-w-0">{t.product}</span>
                    <span className="font-bold text-slate-900 shrink-0">{t.qty} {t.unit} <span className="text-[11px] font-normal text-slate-400">· {t.shops} shop{t.shops === 1 ? '' : 's'}</span></span>
                  </div>
                ))}
              </div>
            </div>

            <div className="flex gap-2">
              <button onClick={download} disabled={chosen.length === 0}
                className={`flex-1 rounded-2xl border bg-white py-3 font-bold disabled:opacity-40 ${T.outline}`}>⬇ Download PDF</button>
              <button onClick={print} disabled={chosen.length === 0}
                className={`flex-1 rounded-2xl py-3 font-bold text-white disabled:bg-slate-300 ${T.solid}`}>🖨 Print</button>
            </div>
            <p className="text-center text-[11px] text-slate-400 mt-3">
              After adding, open each bill under In Progress, tap “Added — Verify” on the product, then QC Verify the bill.
            </p>
          </>
        )}
      </div>
    </div>
  )
}

// ── v240: Pickers — performance report + manage list (QC only) ──────────────
function isoDay(d) {
  const p = (n) => String(n).padStart(2, '0')
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}`
}
function rangeFor(preset) {
  const now = new Date()
  if (preset === 'last_month') {
    const a = new Date(now.getFullYear(), now.getMonth() - 1, 1)
    const b = new Date(now.getFullYear(), now.getMonth(), 0)
    return [isoDay(a), isoDay(b)]
  }
  if (preset === 'last_7') {
    const a = new Date(now); a.setDate(a.getDate() - 6)
    return [isoDay(a), isoDay(now)]
  }
  return [isoDay(new Date(now.getFullYear(), now.getMonth(), 1)), isoDay(now)]   // this month
}
const STATUS_STYLE = {
  training: { chip: 'bg-red-50 text-red-700 border-red-200', bar: 'bg-red-500', label: 'Needs training' },
  watch: { chip: 'bg-amber-50 text-amber-800 border-amber-200', bar: 'bg-amber-500', label: 'Watch' },
  good: { chip: 'bg-green-50 text-green-700 border-green-200', bar: 'bg-green-500', label: 'Good' }
}

function PickersScreen({ onBack }) {
  const [view, setView] = useState('performance')
  return (
    <div className="min-h-screen pb-10" style={{ background: QC_BG }}>
      <div className="mx-auto max-w-5xl px-4 pt-4 lg:px-6 lg:pt-6">
        <div className="flex items-center gap-3 mb-5">
          <button onClick={onBack} aria-label="Back" className="h-11 w-11 rounded-full bg-white flex items-center justify-center text-slate-600 shadow-sm hover:bg-slate-50">
            <Icon name="chevron" className="h-5 w-5" />
          </button>
          <div className="min-w-0 flex-1">
            <h1 className="text-lg lg:text-2xl font-bold text-slate-900">Pickers</h1>
            <p className="text-[12px] text-slate-400">Who packed what, their mistakes, and who needs training</p>
          </div>
        </div>
        <div className="inline-flex rounded-2xl bg-white p-1 mb-5">
          {[['performance', 'Performance'], ['manage', 'Manage pickers']].map(([v, l]) => (
            <button key={v} onClick={() => setView(v)}
              className={`rounded-xl px-4 py-2 text-sm font-bold ${view === v ? 'bg-indigo-600 text-white' : 'text-slate-600'}`}>{l}</button>
          ))}
        </div>
        {view === 'performance' ? <PickerPerformance /> : <ManagePickers />}
      </div>
    </div>
  )
}

function PickerPerformance() {
  const [preset, setPreset] = useState('this_month')
  const [[from, to], setRange] = useState(() => rangeFor('this_month'))
  const [report, setReport] = useState(null)
  const [error, setError] = useState(false)
  const [open, setOpenName] = useState(null)

  useEffect(() => {
    let live = true
    setReport(null); setError(false)
    ;(async () => {
      try {
        const [{ deliveries, items }, pickers] = await Promise.all([loadPickerPerformanceData(from, to), loadQcPickers()])
        if (live) setReport(buildPickerPerformance(deliveries, items, pickers.map((p) => p.name)))
      } catch (e) { console.error(e); if (live) setError(true) }
    })()
    return () => { live = false }
  }, [from, to])

  const choose = (p) => { setPreset(p); setRange(rangeFor(p)) }
  const rangeLabel = `${from.split('-').reverse().join('/')} to ${to.split('-').reverse().join('/')}`
  const download = async () => {
    if (!report) return
    try { await exportMultiSheet(pickerPerformanceSheets(report, rangeLabel), `Picker Performance ${from} to ${to}.xlsx`) }
    catch (e) { console.error(e); alert('Could not create the Excel file.') }
  }
  const needTraining = report ? report.rows.filter((r) => r.status === 'training').length : 0
  const overallRate = report && report.totals.checked ? (report.totals.mistakes / report.totals.checked) * 100 : 0

  return (
    <>
      <section className="rounded-3xl bg-white p-4 mb-4">
        <div className="flex flex-wrap items-center gap-2">
          {[['this_month', 'This month'], ['last_month', 'Last month'], ['last_7', 'Last 7 days']].map(([v, l]) => (
            <button key={v} onClick={() => choose(v)}
              className={`rounded-2xl px-3 py-2 text-xs font-bold border ${preset === v ? 'bg-indigo-600 text-white border-indigo-600' : 'bg-white text-slate-600 border-slate-200'}`}>{l}</button>
          ))}
          <div className="flex items-center gap-2 w-full sm:w-auto sm:ml-auto">
            <input type="date" value={from} max={to} onChange={(e) => { setPreset('custom'); setRange([e.target.value || from, to]) }}
              className="flex-1 min-w-0 rounded-2xl bg-slate-50 border border-slate-200 px-3 py-2 text-sm" />
            <span className="text-xs text-slate-400">to</span>
            <input type="date" value={to} min={from} onChange={(e) => { setPreset('custom'); setRange([from, e.target.value || to]) }}
              className="flex-1 min-w-0 rounded-2xl bg-slate-50 border border-slate-200 px-3 py-2 text-sm" />
          </div>
        </div>
      </section>

      {error && <p className="text-center text-sm text-red-500 py-6">Could not load the report.</p>}
      {!report && !error && (<div className="py-10 flex justify-center"><div className="h-7 w-7 rounded-full border-4 border-indigo-100 border-t-indigo-600 animate-spin" /></div>)}

      {report && (
        <>
          <div className="grid grid-cols-2 lg:grid-cols-4 gap-3 mb-4">
            <div className="rounded-3xl p-4 text-white shadow-lg" style={{ background: 'linear-gradient(135deg, #4F5BF0 0%, #3B44D6 100%)' }}>
              <p className="text-[12px] text-indigo-100">Needs training</p>
              <p className="text-3xl font-bold">{needTraining}</p>
              <p className="text-[11px] text-indigo-200">of {report.rows.length} pickers</p>
            </div>
            <div className="rounded-3xl bg-white p-4"><p className="text-[12px] text-slate-500">Bills packed</p><p className="text-3xl font-bold text-slate-900">{report.totals.bills.toLocaleString('en-IN')}</p></div>
            <div className="rounded-3xl bg-white p-4"><p className="text-[12px] text-slate-500">Products checked</p><p className="text-3xl font-bold text-slate-900">{report.totals.checked.toLocaleString('en-IN')}</p></div>
            <div className="rounded-3xl bg-white p-4"><p className="text-[12px] text-slate-500">Mistakes</p><p className="text-3xl font-bold text-red-600">{report.totals.mistakes}</p><p className="text-[11px] text-slate-400">{overallRate.toFixed(1)}% of checked</p></div>
          </div>

          <section className="rounded-3xl bg-white p-4 lg:p-5 mb-4">
            <div className="flex flex-wrap items-center gap-3 mb-3">
              <div className="min-w-0 flex-1">
                <h2 className="text-lg font-bold text-slate-900">Picker performance</h2>
                <p className="text-[12px] text-slate-400">{rangeLabel} · worst first · tap a picker to see each mistake</p>
              </div>
              <button onClick={download} className="w-full sm:w-auto rounded-2xl bg-green-600 text-white px-4 py-2 text-sm font-bold hover:bg-green-700">⬇ Download Excel</button>
            </div>
            {report.rows.length === 0 && <p className="text-center text-sm text-slate-400 py-8">No packed bills in this period.</p>}
            <div className="space-y-3">
              {report.rows.map((r) => {
                const st = STATUS_STYLE[r.status]
                const isOpen = open === r.name
                return (
                  <div key={r.name} className="rounded-2xl border border-slate-100 bg-slate-50">
                    <button onClick={() => setOpenName(isOpen ? null : r.name)} className="w-full text-left p-4">
                      <div className="flex items-start gap-3">
                        <span className="h-11 w-11 rounded-2xl bg-white text-indigo-600 font-bold flex items-center justify-center shrink-0 shadow-sm">{r.name.charAt(0).toUpperCase()}</span>
                        <div className="min-w-0 flex-1">
                          <div className="flex flex-wrap items-center gap-2">
                            <span className="font-bold text-slate-900">{r.name}</span>
                            <span className={`text-[11px] font-bold rounded-full border px-2.5 py-0.5 ${st.chip}`}>{st.label}</span>
                          </div>
                          <p className="text-[12px] text-slate-500 mt-0.5">
                            {r.bills} bill{r.bills === 1 ? '' : 's'} · {r.checked} checked · <b className={r.mistakes ? 'text-red-600' : 'text-slate-700'}>{r.mistakes} mistake{r.mistakes === 1 ? '' : 's'}</b> ({(r.rate * 100).toFixed(1)}%)
                          </p>
                          <div className="h-1.5 rounded-full bg-slate-200 overflow-hidden mt-2">
                            <div className={`h-full ${st.bar}`} style={{ width: `${Math.min(100, r.rate * 100 * 10)}%` }} />
                          </div>
                          {r.topType && (
                            <p className="text-[12px] text-slate-600 mt-2">
                              Most common: <b>{r.topType}</b> ×{r.topTypeCount}
                              {r.status === 'training' && <span className="text-red-600"> → train on {r.topType.toLowerCase()}</span>}
                              {r.lastMistakeAt && <span className="text-slate-400"> · last {fmtDateTimeShort(r.lastMistakeAt)}</span>}
                            </p>
                          )}
                        </div>
                        <span className="text-slate-400 text-sm shrink-0">{isOpen ? '▲' : '▼'}</span>
                      </div>
                    </button>
                    {isOpen && (
                      <div className="px-4 pb-4">
                        {r.types.length > 0 && (
                          <div className="flex flex-wrap gap-1.5 mb-3">
                            {r.types.map((t) => <span key={t.type} className="text-[11px] font-semibold rounded-full bg-white border border-slate-200 text-slate-600 px-2.5 py-0.5">{t.type} {t.count}</span>)}
                          </div>
                        )}
                        {r.mistakeList.length === 0 && <p className="text-sm text-slate-400">No mistakes in this period. 👍</p>}
                        <div className="space-y-2">
                          {r.mistakeList.map((m, i) => (
                            <div key={i} className="rounded-xl bg-white border border-slate-100 p-3">
                              <div className="flex items-start justify-between gap-2">
                                <span className="text-sm font-semibold text-slate-800">{m.product}</span>
                                <span className="text-[11px] font-bold rounded-full bg-amber-50 text-amber-800 px-2 py-0.5 shrink-0">{m.type}</span>
                              </div>
                              <p className="text-[12px] text-slate-500 mt-0.5">{m.shop}{m.route ? ` · ${m.route}` : ''}</p>
                              <p className="text-[11px] text-slate-400 mt-0.5">{fmtDateTimeShort(m.at)}{m.qty != null ? ` · Qty ${m.qty} ${m.unit}` : ''}</p>
                              {m.remarks && <p className="text-[12px] text-slate-700 mt-1">“{m.remarks}”</p>}
                            </div>
                          ))}
                        </div>
                      </div>
                    )}
                  </div>
                )
              })}
            </div>
          </section>

          <section className="rounded-3xl bg-white p-4 text-[12px] text-slate-500 space-y-1">
            <p className="font-semibold text-slate-700">How the status is worked out</p>
            <p><b className="text-red-600">Needs training</b>: 3 or more mistakes and 5% or more of checked products, or the same mistake 3 or more times.</p>
            <p><b className="text-amber-700">Watch</b>: any mistakes at 2% or more of checked products.</p>
            <p><b className="text-green-700">Good</b>: below that.</p>
            <p>A bill counts for the picker selected in “Packed By”. A mistake is a product QC marked with “Report Error”.</p>
          </section>
        </>
      )}
    </>
  )
}

function ManagePickers() {
  const [list, setList] = useState(null)
  const [name, setName] = useState('')
  const [busy, setBusy] = useState(false)
  const reload = async () => { try { setList(await loadQcPickers({ includeInactive: true })) } catch (e) { console.error(e); setList([]) } }
  useEffect(() => { reload() }, [])
  const fixed = (list || []).some((p) => p.fixed)
  const explain = (e) => {
    const m = e?.message
    if (m === 'PICKERS_NOT_INSTALLED') return 'Picker editing is not switched on yet. Ask Admin to run sql/81_qc_pickers.sql in Supabase.'
    if (m === 'ALREADY_EXISTS') return 'That picker is already in the list.'
    if (m === 'EMPTY_NAME') return 'Type the picker’s name.'
    return 'Could not save. Try again.'
  }
  const add = async () => {
    setBusy(true)
    try { await addQcPicker(name); setName(''); await reload() } catch (e) { alert(explain(e)) }
    setBusy(false)
  }
  const setActive = async (p, active) => {
    if (!active && !window.confirm(`Remove ${p.name} from the Packed By list? Their past bills and mistakes stay in the reports.`)) return
    try { await setQcPickerActive(p.id, active); await reload() } catch (e) { alert(explain(e)) }
  }
  const active = (list || []).filter((p) => p.active)
  const removed = (list || []).filter((p) => !p.active)

  return (
    <section className="rounded-3xl bg-white p-4 lg:p-5 max-w-xl">
      <h2 className="text-lg font-bold text-slate-900 mb-1">Packed By list</h2>
      <p className="text-[12px] text-slate-400 mb-4">These names appear in “Packed By” on every bill.</p>
      {fixed && (
        <p className="rounded-2xl bg-amber-50 border border-amber-200 text-[12px] text-amber-800 p-3 mb-4">
          This is the old fixed list. To add or remove pickers, ask Admin to run sql/81_qc_pickers.sql in Supabase.
        </p>
      )}
      <div className="flex gap-2 mb-4">
        <input value={name} onChange={(e) => setName(e.target.value)} onKeyDown={(e) => e.key === 'Enter' && add()}
          placeholder="New picker name" disabled={fixed}
          className="flex-1 min-w-0 rounded-2xl bg-slate-50 border border-slate-200 px-3 py-3 text-sm outline-none focus:border-indigo-400" />
        <button onClick={add} disabled={busy || fixed || !name.trim()}
          className="rounded-2xl bg-indigo-600 text-white px-5 font-bold disabled:bg-slate-300">{busy ? '…' : 'Add'}</button>
      </div>
      {!list && (<div className="py-6 flex justify-center"><div className="h-6 w-6 rounded-full border-4 border-indigo-100 border-t-indigo-600 animate-spin" /></div>)}
      <div className="divide-y divide-slate-100">
        {active.map((p) => (
          <div key={p.id || p.name} className="flex items-center gap-3 py-3">
            <span className="h-9 w-9 rounded-xl bg-indigo-50 text-indigo-700 font-bold flex items-center justify-center">{p.name.charAt(0).toUpperCase()}</span>
            <span className="flex-1 font-semibold text-slate-800">{p.name}</span>
            {!p.fixed && <button onClick={() => setActive(p, false)} className="rounded-xl border border-red-200 text-red-600 text-xs font-bold px-3 py-1.5 hover:bg-red-50">Remove</button>}
          </div>
        ))}
      </div>
      {removed.length > 0 && (
        <>
          <p className="text-[11px] font-semibold text-slate-400 uppercase tracking-wider mt-5 mb-1">Removed</p>
          <div className="divide-y divide-slate-100">
            {removed.map((p) => (
              <div key={p.id} className="flex items-center gap-3 py-3">
                <span className="flex-1 text-slate-400 line-through">{p.name}</span>
                <button onClick={() => setActive(p, true)} className="rounded-xl border border-slate-200 text-slate-600 text-xs font-bold px-3 py-1.5 hover:bg-slate-50">Restore</button>
              </div>
            ))}
          </div>
        </>
      )}
    </section>
  )
}
