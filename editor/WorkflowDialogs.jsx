import React, { useMemo, useState } from 'react'
import { filename, folder } from './graph-model.js'

/** Submit wrapper showing async validation or server errors inline. */
export function FormError({ onSubmit, children }) {
  const [error, setError] = useState('')
  const [busy, setBusy] = useState(false)
  return <form className="stack" onSubmit={async event => {
    event.preventDefault()
    const data = new FormData(event.currentTarget)
    setError('')
    setBusy(true)
    try { await onSubmit(data) }
    catch (error) { setError(error.message) }
    finally { setBusy(false) }
  }}><fieldset className="stack" disabled={busy}>{children}</fieldset>{error && <p role="alert" className="error">{error}</p>}</form>
}

/** Folder-browsable workflow open dialog supporting both breadcrumb drill-down and workspace-wide search. */
export function OpenWorkflowDialog({ keys, busy, onOpen }) {
  const [search, setSearch] = useState('')
  const [currentFolder, setCurrentFolder] = useState('')
  const query = search.trim().toLowerCase()

  const breadcrumbs = useMemo(() => {
    const parts = currentFolder ? currentFolder.split('/') : []
    return [
      { label: 'Workspace', path: '' },
      ...parts.map((part, index) => ({ label: part, path: parts.slice(0, index + 1).join('/') })),
    ]
  }, [currentFolder])

  const { folders, files, matches } = useMemo(() => {
    if (query) {
      return {
        folders: [],
        files: [],
        matches: keys.filter(key => key.toLowerCase().includes(query)),
      }
    }
    const prefix = currentFolder ? currentFolder + '/' : ''
    const folderSet = new Set()
    const directFiles = []
    for (const key of keys) {
      if (!key.startsWith(prefix)) continue
      const rest = key.slice(prefix.length)
      const slash = rest.indexOf('/')
      if (slash === -1) directFiles.push(key)
      else folderSet.add(rest.slice(0, slash))
    }
    return {
      folders: [...folderSet].sort(),
      files: directFiles.sort(),
      matches: [],
    }
  }, [keys, currentFolder, query])

  return <div className="stack">
    <label className="field">
      <span>Search workflows</span>
      <input
        autoFocus
        type="search"
        placeholder="Filter workflows or browse folders below…"
        value={search}
        onChange={event => setSearch(event.target.value)}
      />
    </label>
    {!query && <nav className="folder-browser__breadcrumbs" aria-label="Workflow folders">
      {breadcrumbs.map((crumb, index) => <span key={crumb.path || 'root'}>
        {index > 0 && <span aria-hidden="true"> / </span>}
        <button
          type="button"
          aria-current={crumb.path === currentFolder ? 'location' : undefined}
          disabled={crumb.path === currentFolder}
          onClick={() => setCurrentFolder(crumb.path)}
        >
          {crumb.label}
        </button>
      </span>)}
    </nav>}
    <div className="file-list">
      {query ? matches.map(key => <button key={key} type="button" disabled={busy} onClick={() => void onOpen(key)}>
        <strong>{filename(key)}</strong>
        <span>{folder(key) || 'Workspace'}</span>
      </button>) : <>
        {folders.map(name => {
          const target = currentFolder ? `${currentFolder}/${name}` : name
          return <button key={target} type="button" className="folder-browser__row" onClick={() => setCurrentFolder(target)}>
            <span className="folder-browser__row-main"><span aria-hidden="true">📁</span><strong>{name}</strong></span>
            <span aria-hidden="true">›</span>
          </button>
        })}
        {files.map(key => <button key={key} type="button" disabled={busy} onClick={() => void onOpen(key)}>
          <strong>{filename(key)}</strong>
          <span>{folder(key) || 'Workspace'}</span>
        </button>)}
      </>}
    </div>
    {query && !matches.length && <p className="muted">No workflows found.</p>}
    {!query && !folders.length && !files.length && <p className="muted">No workflows in this folder.</p>}
  </div>
}

/** Form for creating a new workflow template with optional application binding. */
export function NewWorkflowForm({ applications = [], create }) {
  const [name, setName] = useState('')
  const [location, setLocation] = useState('workflows')
  const [application, setApplication] = useState('')
  const [appTouched, setAppTouched] = useState(false)
  const input = name.trim()
  const file = /\.ya?ml$/i.test(input) ? input : input + '.yaml'
  const destination = [location.trim().replace(/\/+$/, ''), file].filter(Boolean).join('/')

  const onLocationChange = nextLocation => {
    setLocation(nextLocation)
    if (!appTouched) {
      const rootFolder = nextLocation.trim().split('/')[0]
      setApplication(applications.includes(rootFolder) ? rootFolder : '')
    }
  }

  return <FormError onSubmit={() => {
    if (!/^[a-zA-Z0-9_-][a-zA-Z0-9_.-]*\.ya?ml$/i.test(file)) throw Error('Enter a filename using letters, numbers, hyphens, underscores, or dots.')
    if (location.trim().startsWith('/')) throw Error('Enter a save location relative to the workspace.')
    return create(destination, application || undefined)
  }}>
    <label className="field">
      <span>Filename</span>
      <input name="filename" placeholder="daily-report.yaml" required value={name} onChange={event => setName(event.target.value)} />
    </label>
    <label className="field">
      <span>Save location</span>
      <input name="location" value={location} onChange={event => onLocationChange(event.target.value)} />
    </label>
    {applications.length > 0 && <label className="field">
      <span>Application (optional)</span>
      <select value={application} onChange={event => { setAppTouched(true); setApplication(event.target.value) }}>
        <option value="">Global catalog only</option>
        {applications.map(appId => <option key={appId} value={appId}>{appId}</option>)}
      </select>
    </label>}
    {input && <p className="destination"><span>Destination</span><code>{destination}</code></p>}
    <button className="primary">Create workflow</button>
  </FormError>
}
