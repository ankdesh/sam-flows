import React, { useMemo, useState } from 'react'
import { hierarchicalCatalogEntries, humanize } from './graph-model.js'

const SCOPE_ALL = 'all'
const SCOPE_COMPATIBLE = 'compatible'
const SCOPE_GLOBAL = 'global'
const RUNTIME_ALL = 'all'

const runtimeLabels = { node: 'Node.js', python: 'Python', native: 'Native' }
const keyFor = (scope, id) => `${scope}:${id}`

/** Hierarchical Global + Application operation catalog browser for the right panel. */
export function CatalogPanel({ catalog, workflow, onAdd }) {
  const [search, setSearch] = useState('')
  const [scopeFilter, setScopeFilter] = useState(SCOPE_ALL)
  const [runtimeFilter, setRuntimeFilter] = useState(RUNTIME_ALL)
  const [selectedKey, setSelectedKey] = useState('')

  const hierarchy = useMemo(() => hierarchicalCatalogEntries(catalog), [catalog])
  const executorById = useMemo(
    () => new Map((catalog?.executors ?? []).map(executor => [executor.id, executor])),
    [catalog],
  )
  const appIds = useMemo(() => Object.keys(hierarchy.applications ?? {}).sort(), [hierarchy])
  const workflowApp = workflow?.application ?? ''
  const query = search.trim().toLowerCase()

  const matches = (operation, scopeName) => {
    if (query) {
      const haystack = `${operation.id} ${humanize(operation.id)} ${operation.executor} ${scopeName}`.toLowerCase()
      if (!haystack.includes(query)) return false
    }
    if (runtimeFilter !== RUNTIME_ALL && executorById.get(operation.executor)?.runtime !== runtimeFilter) {
      return false
    }
    return true
  }

  const showGlobal = scopeFilter === SCOPE_ALL || scopeFilter === SCOPE_COMPATIBLE || scopeFilter === SCOPE_GLOBAL
  const globalOps = useMemo(
    () => (showGlobal ? (hierarchy.global ?? []).filter(op => matches(op, 'global')) : []),
    [hierarchy, showGlobal, query, runtimeFilter, executorById],
  )

  const appGroups = useMemo(() => appIds.flatMap(appId => {
    const visibleByScope = scopeFilter === SCOPE_ALL ||
      scopeFilter === appId ||
      (scopeFilter === SCOPE_COMPATIBLE && workflowApp === appId)
    if (!visibleByScope) return []
    const ops = (hierarchy.applications[appId] ?? []).filter(op => matches(op, appId))
    return [{ appId, ops }]
  }), [appIds, hierarchy, scopeFilter, workflowApp, query, runtimeFilter, executorById])

  const allVisible = useMemo(() => [
    ...globalOps.map(op => ({ key: keyFor('global', op.id), scope: 'global', application: null, operation: op })),
    ...appGroups.flatMap(group => group.ops.map(op => ({
      key: keyFor(group.appId, op.id), scope: 'application', application: group.appId, operation: op,
    }))),
  ], [globalOps, appGroups])

  const inspected = allVisible.find(entry => entry.key === selectedKey) ?? allVisible[0] ?? null
  const incompatibleApp = inspected?.application && workflowApp && inspected.application !== workflowApp
  const needsBinding = Boolean(inspected?.application && !workflowApp)

  return <div className="stack">
    <header>
      <p className="kicker">Hierarchical catalog</p>
      <h2>Operations</h2>
    </header>
    <label className="field">
      <span>Search operations</span>
      <input
        type="search"
        placeholder="Filter by name, ID, or app…"
        value={search}
        onChange={event => setSearch(event.target.value)}
      />
    </label>
    <div className="catalog-filters">
      <label className="field">
        <span>Scope</span>
        <select value={scopeFilter} onChange={event => setScopeFilter(event.target.value)}>
          <option value={SCOPE_ALL}>All scopes</option>
          <option value={SCOPE_COMPATIBLE}>Compatible with workflow</option>
          <option value={SCOPE_GLOBAL}>Global (shared)</option>
          {appIds.map(appId => <option key={appId} value={appId}>App: {appId}</option>)}
        </select>
      </label>
      <label className="field">
        <span>Runtime</span>
        <select value={runtimeFilter} onChange={event => setRuntimeFilter(event.target.value)}>
          <option value={RUNTIME_ALL}>All runtimes</option>
          <option value="node">Node.js</option>
          <option value="python">Python</option>
          <option value="native">Native</option>
        </select>
      </label>
    </div>

    <div className="catalog-tree" role="region" aria-label="Catalog hierarchy">
      {showGlobal && <details className="catalog-group" open>
        <summary>
          <span>Global (operations/)</span>
          <span className="badge">{globalOps.length}</span>
        </summary>
        {globalOps.length ? <div className="operation-list">
          {globalOps.map(operation => {
            const itemKey = keyFor('global', operation.id)
            return <button
              key={itemKey}
              type="button"
              aria-pressed={inspected?.key === itemKey}
              onClick={() => setSelectedKey(itemKey)}
            >
              <span>{humanize(operation.id)}</span>
              <code>{operation.id}</code>
            </button>
          })}
        </div> : <p className="muted">No matching global operations.</p>}
      </details>}

      {appGroups.length > 0 && <details className="catalog-group" open>
        <summary>
          <span>Applications (applications/*/operations/)</span>
          <span className="badge">{appGroups.reduce((sum, group) => sum + group.ops.length, 0)}</span>
        </summary>
        {appGroups.map(({ appId, ops }) => <details className="catalog-subgroup" key={appId} open>
          <summary>
            <span>{appId}{workflowApp === appId ? ' · Active' : ''}</span>
            <span className="badge">{ops.length}</span>
          </summary>
          {ops.length ? <div className="operation-list">
            {ops.map(operation => {
              const itemKey = keyFor(appId, operation.id)
              return <button
                key={itemKey}
                type="button"
                aria-pressed={inspected?.key === itemKey}
                onClick={() => setSelectedKey(itemKey)}
              >
                <span>{humanize(operation.id)}</span>
                <code>{operation.id}</code>
              </button>
            })}
          </div> : <p className="muted">No matching operations in {appId}.</p>}
        </details>)}
      </details>}

      {!allVisible.length && <p className="muted">No operations match the active search or filters.</p>}
    </div>

    {inspected && <section className="catalog-detail stack" aria-label="Selected operation">
      <header>
        <p className="kicker">
          {inspected.application ? `Application · ${inspected.application}` : 'Global catalog'} · {runtimeLabels[executorById.get(inspected.operation.executor)?.runtime] ?? inspected.operation.executor}
        </p>
        <h3>{humanize(inspected.operation.id)}</h3>
        <code>{inspected.operation.id} → {inspected.operation.executor}</code>
      </header>
      {incompatibleApp && <p className="error">
        Belongs to application <code>{inspected.application}</code>. Current workflow uses <code>{workflowApp}</code>.
      </p>}
      {needsBinding && <p className="muted">
        Adding this operation sets the workflow application to <code>{inspected.application}</code>.
      </p>}
      <div>
        <button
          type="button"
          className="primary"
          disabled={Boolean(incompatibleApp)}
          onClick={() => onAdd(inspected.operation.id, inspected.application)}
        >
          Add to workflow
        </button>
      </div>
      {['hyperparameters', 'inputs', 'outputs', 'derivedParameters'].map(field => <details key={field} open={field === 'hyperparameters'}>
        <summary>{humanize(field)}</summary>
        <pre>{JSON.stringify(inspected.operation[field], null, 2)}</pre>
      </details>)}
    </section>}
  </div>
}
