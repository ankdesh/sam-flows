import React, { useEffect, useState } from 'react'

const TOAST_TIMEOUT_MS = 5000

/** Auto-dismissing bottom-right notification toast that pauses on hover or keyboard focus. */
export function Toast({ toast, onDismiss, onInspect }) {
  const [paused, setPaused] = useState(false)

  useEffect(() => {
    if (!toast || paused) return
    const timer = window.setTimeout(onDismiss, TOAST_TIMEOUT_MS)
    return () => window.clearTimeout(timer)
  }, [toast?.id, paused, onDismiss])

  if (!toast) return null
  return <div
    className="app-toast"
    role="status"
    aria-live="polite"
    onMouseEnter={() => setPaused(true)}
    onMouseLeave={() => setPaused(false)}
    onFocus={() => setPaused(true)}
    onBlur={() => setPaused(false)}
  >
    <span>{toast.message}</span>
    {toast.tab && <button type="button" onClick={() => { onInspect(toast.tab); onDismiss() }}>View details</button>}
    <button type="button" aria-label="Dismiss notification" onClick={onDismiss}>×</button>
  </div>
}
