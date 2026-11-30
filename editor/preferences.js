import { useEffect, useState } from 'react'

export const PREFERENCES_STORAGE_KEY = 'sam-flows:workflow-editor:preferences'
export const DEFAULT_THEME_ID = 'system'

export const THEMES = [
  {
    id: 'system',
    label: 'System',
    description: 'Match your operating system light or dark appearance automatically.',
    icon: '◐',
    colorScheme: 'light dark',
  },
  {
    id: 'light',
    label: 'Clean (Light)',
    description: 'Crisp sage paper canvas with forest green accents and slate blue wires.',
    icon: '☀️',
    colorScheme: 'light',
    canvasColor: '#edf4ee',
    paperColor: '#ffffff',
    accentColor: '#185e47',
    wireColor: '#27759c',
    problemWireColor: '#a34825',
    borderColor: '#d9e4dc',
  },
  {
    id: 'obsidian',
    label: 'Obsidian (Dark)',
    description: 'High-contrast dark canvas with violet accents and electric cyan wires.',
    icon: '🌙',
    colorScheme: 'dark',
    canvasColor: '#09090b',
    paperColor: '#18181b',
    accentColor: '#8b5cf6',
    wireColor: '#38bdf8',
    problemWireColor: '#fb923c',
    borderColor: '#27272a',
  },
]

const VALID_THEME_IDS = new Set(THEMES.map(theme => theme.id))

/** Return the current OS preferred concrete theme id ('light' or 'obsidian'). */
export function systemResolvedThemeId() {
  if (typeof window !== 'undefined' && window.matchMedia?.('(prefers-color-scheme: dark)').matches) return 'obsidian'
  return 'light'
}

/** Resolve a stored preference ('system' | 'light' | 'obsidian') to its active concrete theme definition. */
export function resolveTheme(themeId) {
  const effectiveId = themeId === 'obsidian' || themeId === 'light' ? themeId : systemResolvedThemeId()
  return THEMES.find(theme => theme.id === effectiveId) ?? THEMES[1]
}

/** Read persisted editor preferences from localStorage safely. */
export function loadPreferences() {
  try {
    const raw = typeof window !== 'undefined' ? window.localStorage.getItem(PREFERENCES_STORAGE_KEY) : null
    if (raw) {
      const parsed = JSON.parse(raw)
      if (parsed && typeof parsed === 'object' && VALID_THEME_IDS.has(parsed.themeId)) {
        return { schemaVersion: 1, themeId: parsed.themeId }
      }
    }
  } catch { /* Ignore storage errors and use system default. */ }
  return { schemaVersion: 1, themeId: DEFAULT_THEME_ID }
}

/** Persist editor preferences to localStorage (or clear theme override when returning to system). */
export function savePreferences(preferences) {
  try {
    if (typeof window === 'undefined') return
    if (preferences.themeId === DEFAULT_THEME_ID) window.localStorage.removeItem(PREFERENCES_STORAGE_KEY)
    else window.localStorage.setItem(PREFERENCES_STORAGE_KEY, JSON.stringify(preferences))
  } catch { /* Ignore storage quota/permission errors. */ }
}

/** Sync root data-theme attribute and meta[name="color-scheme"] with the selected preference. */
export function applyTheme(themeId) {
  if (typeof document === 'undefined') return
  const resolved = resolveTheme(themeId)
  document.documentElement.dataset.theme = resolved.id
  let meta = document.querySelector('meta[name="color-scheme"]')
  if (!meta) {
    meta = document.createElement('meta')
    meta.name = 'color-scheme'
    document.head.appendChild(meta)
  }
  meta.content = themeId === 'obsidian' ? 'dark' : themeId === 'light' ? 'light' : 'light dark'
}

/** Compute next theme preference when clicking the quick toggle; reverts to 'system' when matching OS. */
export function nextToggledThemeId(currentThemeId) {
  const target = resolveTheme(currentThemeId).id === 'obsidian' ? 'light' : 'obsidian'
  return target === systemResolvedThemeId() ? 'system' : target
}

/** React hook keeping theme preference synchronized across system changes and browser tabs. */
export function useThemePreference() {
  const [themeId, setThemeId] = useState(() => loadPreferences().themeId)
  const [resolved, setResolved] = useState(() => resolveTheme(loadPreferences().themeId))

  useEffect(() => {
    applyTheme(themeId)
    setResolved(resolveTheme(themeId))
    savePreferences({ schemaVersion: 1, themeId })
  }, [themeId])

  useEffect(() => {
    const media = window.matchMedia?.('(prefers-color-scheme: dark)')
    const syncSystem = () => {
      applyTheme(themeId)
      setResolved(resolveTheme(themeId))
    }
    const syncStorage = event => {
      if (event.key === null || event.key === PREFERENCES_STORAGE_KEY) {
        setThemeId(loadPreferences().themeId)
      }
    }
    media?.addEventListener('change', syncSystem)
    window.addEventListener('storage', syncStorage)
    return () => {
      media?.removeEventListener('change', syncSystem)
      window.removeEventListener('storage', syncStorage)
    }
  }, [themeId])

  return {
    themeId,
    theme: resolved,
    setThemeId,
    toggleTheme: () => setThemeId(current => nextToggledThemeId(current)),
  }
}
