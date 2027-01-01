import React from 'react'
import ReactDOM from 'react-dom/client'
import App from './App.jsx'
import { AuthProvider } from './context/AuthContext.jsx'
import { AppProvider } from './context/AppContext.jsx'
import './index.css'

// Register the service worker (enables offline caching AND Web Push for QC).
//
// A new deploy is still fetched and pre-cached in the background, but it is NO
// LONGER activated mid-session: the previous setup hard-reloaded the open page
// the moment a new worker took control, which happened whenever the window
// regained focus (e.g. right after dismissing the native "verify?" confirm),
// throwing Billing out of the order they were verifying. We now let the new
// worker sit in "waiting" and take over only on the next natural full load —
// so users still get fresh code promptly, without any surprise page refresh.
import { registerSW } from 'virtual:pwa-register'

// When a new service worker is installed and ready, show a small non-intrusive
// "Update available" banner the user can tap when convenient. This avoids both
// failure modes: (a) silent stale cache — users stuck on old builds indefinitely
// without knowing, and (b) forced mid-session reload — Billing yanked out of an
// order when the window regained focus. The user sees the banner and taps it
// whenever it's safe to refresh.
let _swUpdateSW = null
const _swUpdateAvailableEvent = new Event('sw-update-available')
const _updateSW = registerSW({
  immediate: true,
  onNeedRefresh() {
    // New SW is installed and waiting. Notify the app so it can show a banner.
    // v235: also remember it — this can fire before React has mounted and
    // started listening, which used to lose the banner for that whole session.
    _swUpdateSW = _updateSW
    window.__swUpdateReady = true
    window.dispatchEvent(_swUpdateAvailableEvent)
  },
  onOfflineReady() {},
  // v235: phones keep the app open for days, and the browser only looks for a
  // new version when the app is fully reloaded. Check for a new deploy when the
  // app comes back to the foreground (at most every 5 minutes) and every 30
  // minutes while open; the existing "Update available" banner then appears.
  onRegisteredSW(_swUrl, registration) {
    if (!registration) return
    let lastCheck = Date.now()
    const check = () => {
      if (!navigator.onLine) return
      lastCheck = Date.now()
      registration.update().catch(() => {})
    }
    setInterval(check, 30 * 60 * 1000)
    document.addEventListener('visibilitychange', () => {
      if (document.visibilityState === 'visible' && Date.now() - lastCheck > 5 * 60 * 1000) check()
    })
  },
})
// Expose so the banner component can call it.
window.__swUpdate = () => _updateSW && _updateSW(true)

// Prints on every load, on every screen — a fast way to confirm whether a
// device is actually running the latest deploy or a stale cached bundle,
// without needing to navigate to any specific feature to check.
console.log('%cAlpha Flow build v240', 'color:#059669;font-weight:bold;font-size:14px')

function Root() {
  return (
    <AuthProvider>
      <AppProvider>
        <App />
      </AppProvider>
    </AuthProvider>
  )
}

ReactDOM.createRoot(document.getElementById('root')).render(
  <React.StrictMode>
    <Root />
  </React.StrictMode>
)
