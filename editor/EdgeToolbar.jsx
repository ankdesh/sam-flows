import React from 'react'

/** Hover/selection action toolbar for inserting a step or deleting a transition. */
export function EdgeToolbar({ edgeId, visible, onInsert, onDelete }) {
  if (!visible) return null
  return <div className="edge-toolbar nopan nodrag" role="toolbar" aria-label="Transition actions">
    <button
      type="button"
      className="edge-toolbar__btn"
      aria-label="Insert step on transition"
      title="Insert step"
      onClick={event => {
        event.stopPropagation()
        const rect = event.currentTarget.getBoundingClientRect()
        onInsert?.(edgeId, { x: rect.left, y: rect.bottom + 6 })
      }}
    >
      <svg width="12" height="12" viewBox="0 0 12 12" fill="none" aria-hidden="true">
        <path d="M6 2.2v7.6M2.2 6h7.6" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" />
      </svg>
    </button>
    <button
      type="button"
      className="edge-toolbar__btn edge-toolbar__btn--danger"
      aria-label="Delete transition"
      title="Delete transition"
      onClick={event => {
        event.stopPropagation()
        onDelete?.(edgeId)
      }}
    >
      <svg width="12" height="12" viewBox="0 0 12 12" fill="none" aria-hidden="true">
        <path d="M2.5 3.3h7M4.6 3.3V2.2h2.8v1.1M3.4 3.3l.4 6.5h4.4l.4-6.5" stroke="currentColor" strokeWidth="1.25" strokeLinecap="round" strokeLinejoin="round" />
      </svg>
    </button>
  </div>
}
