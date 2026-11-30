import React, { useEffect, useRef, useState } from 'react'

export const PANEL_WIDTH_STORAGE_KEY = 'sam-flows:workflow-editor:panel-width'
export const DEFAULT_PANEL_WIDTH = 390
export const MIN_PANEL_WIDTH = 320
export const MAX_PANEL_WIDTH = 560
const MIN_CANVAS_WIDTH = 420

export const PANEL_TABS = [
  { id: 'workflow', label: 'Workflow' },
  { id: 'catalog', label: 'Catalog' },
  { id: 'run', label: 'Resolve & run' },
  { id: 'assistant', label: 'Assistant review' },
]

/** Clamp sidebar width within safe desktop bounds while preserving workspace room. */
export function clampPanelWidth(width, viewportWidth = 1380) {
  const maxAllowed = Math.max(MIN_PANEL_WIDTH, Math.min(MAX_PANEL_WIDTH, viewportWidth - MIN_CANVAS_WIDTH))
  return Math.max(MIN_PANEL_WIDTH, Math.min(maxAllowed, Number.isFinite(width) ? width : DEFAULT_PANEL_WIDTH))
}

function readStoredPanelWidth() {
  try {
    const raw = window.localStorage.getItem(PANEL_WIDTH_STORAGE_KEY)
    return raw ? Number(raw) : DEFAULT_PANEL_WIDTH
  } catch { return DEFAULT_PANEL_WIDTH }
}

/** Collapsible and resizable right workbench sidebar hosting Workflow, Catalog, Resolve & run, and Assistant review. */
export function RightSidebar({ open, active, onSelect, onClose, badges = {}, children }) {
  const [viewport, setViewport] = useState(() => (typeof window === 'undefined' ? 1380 : window.innerWidth))
  const [preferredWidth, setPreferredWidth] = useState(readStoredPanelWidth)
  const sidebarRef = useRef(null)
  const tablistRef = useRef(null)
  const dragRef = useRef(null)
  const overlay = viewport <= 960
  const width = clampPanelWidth(preferredWidth, viewport)

  useEffect(() => {
    const onResize = () => setViewport(window.innerWidth)
    window.addEventListener('resize', onResize)
    return () => window.removeEventListener('resize', onResize)
  }, [])

  useEffect(() => {
    const workspace = sidebarRef.current?.closest('.workspace')
    if (!workspace) return
    workspace.style.setProperty('--panel-width', `${width}px`)
    return () => workspace.style.removeProperty('--panel-width')
  }, [width, open])

  const resize = nextWidth => {
    const clamped = clampPanelWidth(nextWidth, window.innerWidth)
    setPreferredWidth(clamped)
    try { window.localStorage.setItem(PANEL_WIDTH_STORAGE_KEY, String(clamped)) } catch { /* Ignore storage errors. */ }
  }

  const moveTabFocus = nextIndex => {
    const tab = PANEL_TABS[nextIndex]
    if (!tab) return
    onSelect(tab.id)
    tablistRef.current?.querySelectorAll('[role=tab]')[nextIndex]?.focus()
  }

  return <>
    {open && overlay && <div className="right-sidebar__backdrop" onClick={onClose} />}
    <aside
      ref={sidebarRef}
      id="editor-right-panel"
      className="right-sidebar"
      aria-label="Right panel"
      hidden={!open}
      onKeyDown={event => {
        if (event.key === 'Escape' && !event.defaultPrevented) {
          event.stopPropagation()
          onClose()
        }
      }}
    >
      {!overlay && <div
        className="right-sidebar__resizer"
        role="separator"
        tabIndex={0}
        aria-label="Resize right panel"
        aria-orientation="vertical"
        aria-valuemin={MIN_PANEL_WIDTH}
        aria-valuemax={Math.max(MIN_PANEL_WIDTH, Math.min(MAX_PANEL_WIDTH, viewport - MIN_CANVAS_WIDTH))}
        aria-valuenow={width}
        onPointerDown={event => {
          dragRef.current = { id: event.pointerId, x: event.clientX, width }
          event.currentTarget.setPointerCapture(event.pointerId)
          event.preventDefault()
        }}
        onPointerMove={event => {
          const start = dragRef.current
          if (start?.id === event.pointerId && event.currentTarget.hasPointerCapture(event.pointerId)) {
            resize(start.width + start.x - event.clientX)
          }
        }}
        onPointerUp={event => {
          dragRef.current = null
          if (event.currentTarget.hasPointerCapture(event.pointerId)) event.currentTarget.releasePointerCapture(event.pointerId)
        }}
        onPointerCancel={() => { dragRef.current = null }}
        onKeyDown={event => {
          if (!['ArrowLeft', 'ArrowRight', 'Home', 'End'].includes(event.key)) return
          event.preventDefault()
          resize(event.key === 'Home' ? MIN_PANEL_WIDTH : event.key === 'End' ? MAX_PANEL_WIDTH : width + (event.key === 'ArrowLeft' ? 20 : -20))
        }}
      />}
      <header className="right-sidebar__header">
        <div
          ref={tablistRef}
          className="right-sidebar__tablist"
          role="tablist"
          aria-label="Editor panels"
          onKeyDown={event => {
            if (!['ArrowLeft', 'ArrowRight', 'Home', 'End'].includes(event.key)) return
            event.preventDefault()
            const current = PANEL_TABS.findIndex(tab => tab.id === active)
            if (event.key === 'Home') return moveTabFocus(0)
            if (event.key === 'End') return moveTabFocus(PANEL_TABS.length - 1)
            const delta = event.key === 'ArrowRight' ? 1 : -1
            moveTabFocus((current + delta + PANEL_TABS.length) % PANEL_TABS.length)
          }}
        >
          {PANEL_TABS.map(tab => {
            const selected = active === tab.id
            const badge = badges[tab.id]
            return <button
              key={tab.id}
              id={'panel-tab-' + tab.id}
              type="button"
              role="tab"
              className="right-sidebar__tab"
              aria-selected={selected}
              tabIndex={selected ? 0 : -1}
              onClick={() => onSelect(tab.id)}
            >
              <span>{tab.label}</span>
              {badge ? <span className="tab-count">{badge}</span> : null}
            </button>
          })}
        </div>
        <button
          type="button"
          className="right-sidebar__collapse"
          aria-label="Collapse right panel"
          title="Collapse right panel"
          onClick={onClose}
        >
          ›
        </button>
      </header>
      {PANEL_TABS.map(tab => <div
        key={tab.id}
        id={'panel-content-' + tab.id}
        role="tabpanel"
        aria-labelledby={'panel-tab-' + tab.id}
        className="right-sidebar__panel"
        hidden={active !== tab.id}
      >
        {children[tab.id]}
      </div>)}
    </aside>
  </>
}
