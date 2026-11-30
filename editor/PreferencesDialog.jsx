import React from 'react'
import { Dialog } from './panels.jsx'
import { THEMES, resolveTheme, systemResolvedThemeId } from './preferences.js'

/** Visual appearance and theme preference modal modelled on Spec Editor and Circuit Designer. */
export function PreferencesDialog({ themeId, setThemeId, close }) {
  const systemDefault = systemResolvedThemeId() === 'obsidian' ? 'Dark' : 'Light'
  return <Dialog title="Preferences" className="preferences-dialog" close={close}>
    <section className="stack">
      <div className="preferences-section__header">
        <h3>Appearance & theme</h3>
        <p className="muted">Choose a visual profile. Changes apply immediately and persist in this browser.</p>
      </div>
      <div className="preferences-theme-grid" role="radiogroup" aria-label="Theme profiles">
        {THEMES.map(theme => {
          const selected = theme.id === themeId
          const preview = theme.id === 'system' ? resolveTheme('system') : theme
          const title = theme.id === 'system' ? `System (${systemDefault})` : theme.label
          return <button
            key={theme.id}
            type="button"
            role="radio"
            aria-checked={selected}
            className={'preferences-theme-card' + (selected ? ' selected' : '')}
            onClick={() => setThemeId(theme.id)}
          >
            <div className="preferences-swatch-canvas" style={{ background: preview.canvasColor, borderColor: preview.borderColor }}>
              <div className="preferences-swatch-paper" style={{ background: preview.paperColor, borderColor: preview.borderColor }}>
                <span className="preferences-swatch-accent" style={{ background: preview.accentColor }} />
                <span className="preferences-swatch-wire" style={{ background: preview.wireColor }} />
              </div>
            </div>
            <div className="preferences-theme-card__title">
              <span aria-hidden="true">{theme.icon}</span>
              <strong>{title}</strong>
              {selected && <span className="badge">Active</span>}
            </div>
            <small>{theme.description}</small>
          </button>
        })}
      </div>
      <div className="preferences-footer">
        <button type="button" className="primary" onClick={close}>Done</button>
      </div>
    </section>
  </Dialog>
}
