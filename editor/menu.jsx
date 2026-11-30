import React, { useEffect, useRef } from 'react'

export function ActionMenu({ label, items }) {
  const menu = useRef(null)
  const summary = useRef(null)
  useEffect(() => {
    const closeOutside = event => {
      if (menu.current && !menu.current.contains(event.target)) menu.current.open = false
    }
    document.addEventListener('pointerdown', closeOutside)
    document.addEventListener('focusin', closeOutside)
    return () => {
      document.removeEventListener('pointerdown', closeOutside)
      document.removeEventListener('focusin', closeOutside)
    }
  }, [])
  const key = event => {
    const buttons = [...menu.current.querySelectorAll('button:not(:disabled)')]
    if (event.key === 'Escape' && menu.current.open) {
      event.preventDefault()
      menu.current.open = false
      summary.current.focus()
      return
    }
    if (!buttons.length || !['ArrowDown', 'ArrowUp', 'Home', 'End'].includes(event.key)) return
    event.preventDefault()
    menu.current.open = true
    const last = buttons.length - 1
    const current = buttons.indexOf(document.activeElement)
    const next = event.key === 'Home' ? 0 : event.key === 'End' ? last :
      event.key === 'ArrowDown' ? (current + 1) % buttons.length :
        current <= 0 ? last : current - 1
    buttons[next].focus()
  }
  return <details className="action-menu" ref={menu} onKeyDown={key}>
    <summary ref={summary}>{label}</summary>
    <div className="menu-list" role="menu" aria-label={label}>
      {items.map(item => <button key={item.label} type="button" role="menuitem" disabled={item.disabled}
        onClick={() => { menu.current.open = false; summary.current.focus(); item.run() }}>
        {item.label}
      </button>)}
    </div>
  </details>
}
