import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { createRoot } from 'react-dom/client'
import { ReactFlowProvider } from '@xyflow/react'
import '@xyflow/react/dist/style.css'
import './style.css'
import { graphDiagnostics } from '../src/editor/graph.ts'
import { api } from './api.js'
import Canvas from './canvas.jsx'
import { CatalogPanel } from './CatalogPanel.jsx'
import { StepInspector, TransitionInspector, WorkflowSettings } from './inspector.jsx'
import { ActionMenu } from './menu.jsx'
import { Dialog, ProposalPanel, RunPanel } from './panels.jsx'
import { PreferencesDialog } from './PreferencesDialog.jsx'
import { useThemePreference } from './preferences.js'
import { RightSidebar } from './RightSidebar.jsx'
import { useWorkflowRunner } from './runner-state.js'
import { StepDetailsModal } from './StepDetailsModal.jsx'
import { Toast } from './Toast.jsx'
import { FormError, NewWorkflowForm, OpenWorkflowDialog } from './WorkflowDialogs.jsx'
import {
  addTransition, arrange, edgeKey, edgeParts, filename, folder, hierarchicalCatalogEntries, humanize,
  insertStepOnTransition, labelKey, nextStepId, nextStepLabel, operationsForWorkflow, reconnect, removeSteps, removeTransition,
  reviewEdge, stepAt, stepKey, stepLabel, stepLabels, transitionAt,
} from './graph-model.js'

const draftFrom = (snapshot, previous = {}) => {
  const arranged = arrange(snapshot.workflow)
  const layout = Object.fromEntries(snapshot.workflow.workflow.map(({ id }) =>
    [id, { ...arranged[id], ...previous[id], ...snapshot.layout[id] }]))
  for (const [id, label] of stepLabels(snapshot.workflow, layout)) layout[id].label = label
  return { workflow: snapshot.workflow, layout, review: snapshot.review }
}
const graphState = draft => JSON.stringify(draft)
const defaultGrant = key => api.grant(key)

export function WorkflowEditor({ openAssistant = defaultGrant } = {}) {
  const { themeId, theme, setThemeId, toggleTheme } = useThemePreference()
  const [catalog, setCatalog] = useState(null)
  const [keys, setKeys] = useState([])
  const [draft, showDraft] = useState(null)
  const [saved, setSaved] = useState(null)
  const [panelTab, setPanelTab] = useState('workflow')
  const [panelOpen, setPanelOpen] = useState(true)
  const [yamlOpen, setYamlOpen] = useState(false)
  const [selected, setSelected] = useState(null)
  const [selection, setSelection] = useState(new Set())
  const [menu, setMenu] = useState(null)
  const [dialog, setDialog] = useState(null)
  const [search, setSearch] = useState('')
  const [fitRequest, fit] = useState(0)
  const [focusRequest, setFocusRequest] = useState(null)
  const [snap, setSnap] = useState(false)
  const [error, setError] = useState('')
  const [pending, setPending] = useState(0)
  const [invalid, setInvalid] = useState({})
  const [yaml, setYaml] = useState('')
  const [busy, setBusy] = useState(false)
  const [popupStepId, setPopupStepId] = useState(null)
  const [detailsStepId, setDetailsStepId] = useState(null)
  const [proposalInfo, setProposalInfo] = useState({ pendingCount: 0, diff: {} })
  const [toast, setToast] = useState(null)
  const toastId = useRef(0)
  const panelsToggleRef = useRef(null)
  const current = useRef(null)
  const latest = useRef(null)
  const history = useRef({ past: [], future: [] })
  const queue = useRef(Promise.resolve(true))
  const errors = {
    values: invalid,
    set: (key, value) => setInvalid(previous => {
      const next = { ...previous }
      if (value) next[key] = value
      else delete next[key]
      return next
    }),
  }

  const notify = useCallback((message, tab) => {
    setToast({ id: ++toastId.current, message, tab })
  }, [])

  const openPanel = useCallback(tab => {
    setYamlOpen(false)
    if (tab) setPanelTab(tab)
    setPanelOpen(true)
  }, [])

  const closeSidebar = useCallback(() => {
    setPanelOpen(false)
    requestAnimationFrame(() => panelsToggleRef.current?.focus())
  }, [])

  const reload = () => api.list().then(setKeys)
  useEffect(() => {
    let active = true
    Promise.all([api.list(), api.catalog()]).then(async ([files, data]) => {
      if (!active) return
      setKeys(files)
      setCatalog(data)
      const initial = files.find(key => key.endsWith('/log-report/template.yaml')) ?? files[0]
      if (initial) {
        const snapshot = await api.open(initial)
        if (active) install(snapshot)
      }
    }).catch(error => { if (active) setError(error.message) })
    return () => { active = false }
  }, [])

  useEffect(() => {
    if (!dialog) return
    setSearch('')
  }, [dialog?.kind])

  useEffect(() => {
    const onShortcut = event => {
      if ((event.ctrlKey || event.metaKey) && event.key === ',') {
        event.preventDefault()
        setDialog({ kind: 'preferences' })
      }
    }
    window.addEventListener('keydown', onShortcut)
    return () => window.removeEventListener('keydown', onShortcut)
  }, [])

  function install(snapshot, keepPanel = false) {
    const document = draftFrom(snapshot)
    const first = document.workflow.workflow.find(step => Object.keys(step.hyperparameters ?? {}).length) ??
      document.workflow.workflow.find(step => step.id === document.workflow.entry)
    latest.current = snapshot
    current.current = document
    history.current = { past: [], future: [] }
    showDraft(document)
    setSaved(snapshot)
    setSelection(new Set(first ? [first.id] : []))
    setSelected(first ? stepKey(first.id) : null)
    setInvalid({})
    setMenu(null)
    setPopupStepId(null)
    setDetailsStepId(null)
    setError('')
    setYamlOpen(false)
    setProposalInfo({ pendingCount: 0, diff: {} })
    fit(count => count + 1)
    if (!keepPanel) setPanelTab('workflow')
    void reload().catch(error => setError(error.message))
  }

  function persist(document) {
    setPending(count => count + 1)
    queue.current = queue.current.then(async () => {
      const base = latest.current
      try {
        const next = await api.update(base.key, document, base.version)
        latest.current = next
        setSaved(next)
        setError('')
        return true
      } catch (error) {
        setError(error.message)
        return false
      } finally { setPending(count => count - 1) }
    })
    return queue.current
  }

  function change(update) {
    const before = current.current
    const next = structuredClone(before)
    update(next)
    if (graphState(before) === graphState(next)) return
    history.current.past.push(before)
    history.current.future = []
    current.current = next
    showDraft(next)
    void persist(next)
  }

  async function flush() {
    const ok = await queue.current
    if (!ok) return null
    return latest.current
  }

  async function open(key, reload = false) {
    setBusy(true)
    try {
      if (current.current && !await flush() && !reload) return
      install(await api.open(key))
      queue.current = Promise.resolve(true)
      return true
    } catch (error) { setError(error.message) } finally { setBusy(false) }
  }

  async function save() {
    if (Object.keys(invalid).some(key => !key.startsWith('run/'))) return null
    setBusy(true)
    try {
      await persist(current.current)
      const base = await flush()
      if (!base) return null
      latest.current = await api.save(base.key, base.version)
      setSaved(latest.current)
      setError('')
      return latest.current
    } catch (error) {
      setError(error.message)
      return null
    } finally { setBusy(false) }
  }

  function undo(redo = false) {
    const { past, future } = history.current
    const source = redo ? future : past
    const target = redo ? past : future
    if (!source.length) return
    target.push(current.current)
    const next = source.pop()
    current.current = next
    showDraft(next)
    setSelected(null)
    setSelection(new Set())
    setPopupStepId(null)
    setDetailsStepId(currentId => (currentId && stepAt(next, currentId) ? currentId : null))
    setInvalid({})
    void persist(next)
  }

  function select(target, multi = false) {
    setSelected(target)
    if (!multi) setSelection(new Set(target?.kind === 'step' ? [target.id] : []))
  }

  function add(operation, position, source, application) {
    let target
    let boundApp = false
    change(next => {
      if (application && !next.workflow.application) {
        next.workflow.application = application
        boundApp = true
      }
      const id = nextStepId(next, operation)
      const label = nextStepLabel(next, humanize(operation))
      next.workflow.workflow.push({ id, operation })
      next.layout[id] = { ...position, label }
      if (!next.workflow.entry) next.workflow.entry = id
      target = source ? edgeKey(addTransition(next, source, id)) : stepKey(id)
    })
    select(target)
    setDialog(null)
    setYamlOpen(false)
    if (boundApp) notify(`Bound workflow to application "${application}".`, 'workflow')
  }

  function connect(source, target) {
    let id
    change(next => { id = addTransition(next, source, target) })
    select(edgeKey(id))
  }

  function rewire(id, source, target) {
    let replacement
    change(next => { replacement = reconnect(next, id, source, target) })
    select(edgeKey(replacement))
    setDialog(null)
  }

  function move(positions) {
    change(next => {
      for (const [id, { x, y }] of Object.entries(positions)) {
        next.layout[id] = { ...next.layout[id], x, y }
      }
    })
  }

  function remove(target) {
    if (!target) return
    change(next => {
      if (target.kind === 'edge') removeTransition(next, target.id)
      else removeSteps(next, selection.has(target.id) && selection.size > 1 ? selection : new Set([target.id]))
    })
    setInvalid(previous => Object.fromEntries(Object.entries(previous).filter(([key]) => !key.startsWith('step/') && !key.startsWith('edge/'))))
    setPopupStepId(null)
    setDetailsStepId(null)
    select(null)
  }

  function keyboard(event) {
    const modifier = event.ctrlKey || event.metaKey
    if (event.key === 'Escape' && popupStepId) { event.preventDefault(); setPopupStepId(null); return }
    if (modifier && event.key.toLowerCase() === 'z') { event.preventDefault(); undo(event.shiftKey) }
    if (modifier && event.key.toLowerCase() === 'y') { event.preventDefault(); undo(true) }
    if (event.key === 'Delete' || event.key === 'Backspace') { event.preventDefault(); remove(selected) }
  }

  function place(source, position = { x: 55, y: 55 }, anchor) {
    setDialog({ kind: 'picker', source, position, anchor })
  }

  function placeInsert(insertEdgeId, anchor) {
    setDialog({ kind: 'picker', insertEdgeId, anchor })
  }

  function insertStep(edgeIdToSplit, operation, application) {
    let inserted
    let boundApp = false
    change(next => {
      if (application && !next.workflow.application) {
        next.workflow.application = application
        boundApp = true
      }
      inserted = insertStepOnTransition(next, edgeIdToSplit, operation)
    })
    if (inserted) select(stepKey(inserted.stepId))
    setDialog(null)
    setYamlOpen(false)
    if (boundApp) notify(`Bound workflow to application "${application}".`, 'workflow')
  }

  function menus(target, point = { x: 55, y: 55 }, anchor) {
    if (!target || target.kind === 'workflow') return [
      { label: 'Add step', run: () => place(null, point, anchor) },
      { label: 'Arrange', run: () => { move(arrange(current.current.workflow)); fit(count => count + 1) } },
      { label: 'Fit view', run: () => fit(count => count + 1) },
    ]
    if (target.kind === 'edge') return [
      { label: 'Edit transition', run: () => { select(target); openPanel('workflow') } },
      { label: 'Reconnect', run: () => setDialog({ kind: 'reconnect', id: target.id }) },
      { label: 'Delete transition', run: () => remove(target) },
    ]
    const step = stepAt(current.current, target.id)
    const from = current.current.layout[step.id]
    return [
      { label: 'Inspect step details', run: () => { setPopupStepId(null); select(target); setDetailsStepId(step.id) } },
      { label: 'Edit parameters', run: () => { select(null); requestAnimationFrame(() => select(target)); openPanel('workflow') } },
      { label: 'Rename step', run: () => setDialog({ kind: 'rename', id: step.id }) },
      { label: 'Duplicate step', run: () => {
        const id = nextStepId(current.current, step.id)
        change(next => {
          const { transitions: _, ...copy } = structuredClone(step)
          const label = nextStepLabel(next, from.label)
          next.workflow.workflow.push({ ...copy, id })
          next.layout[id] = { x: from.x + 45, y: from.y + 55, label }
        })
        select(stepKey(id))
      } },
      { label: 'Add connected step', run: () => place(step.id, { x: from.x + 225, y: from.y }) },
      { label: 'Set as entry', disabled: Boolean(step.join) || current.current.workflow.entry === step.id,
        run: () => change(next => { next.workflow.entry = step.id }) },
      { label: selection.size > 1 && selection.has(step.id) ? 'Delete selected steps' : 'Delete step', run: () => remove(target) },
    ]
  }

  async function openYamlPreview() {
    setYamlOpen(true)
    try {
      const snapshot = await flush()
      if (snapshot) setYaml((await api.yaml(snapshot.key)).yaml)
    } catch (error) { setError(error.message) }
  }

  const scopedCatalog = useMemo(
    () => (catalog ? { ...catalog, operations: operationsForWorkflow(catalog, draft?.workflow.application) } : null),
    [catalog, draft?.workflow.application],
  )
  const hierarchy = useMemo(() => hierarchicalCatalogEntries(catalog), [catalog])
  const applicationIds = useMemo(() => Object.keys(hierarchy.applications ?? {}).sort(), [hierarchy])
  const diagnostics = useMemo(
    () => (draft && scopedCatalog ? graphDiagnostics(draft.workflow, scopedCatalog.operations, draft.review) : []),
    [draft, scopedCatalog],
  )
  const isSelected = selected && (selected.kind === 'workflow' || (selected.kind === 'step' ? stepAt(draft, selected.id) : transitionAt(draft, selected.id)))
  const canSave = draft && !busy && !diagnostics.length && !Object.keys(invalid).some(key => !key.startsWith('run/'))

  const accept = useCallback(snapshot => {
    const before = current.current
    const next = draftFrom(snapshot, before.layout)
    if (graphState(before) !== graphState(next)) {
      history.current.past.push(before)
      history.current.future = []
    }
    current.current = next
    latest.current = snapshot
    showDraft(next)
    setSaved(snapshot)
    setPopupStepId(null)
    setDetailsStepId(null)
    setSelected(null)
  }, [])

  const runner = useWorkflowRunner({
    saved,
    pending,
    canSave,
    flush,
    save,
    errors,
    install,
    onNotify: notify,
  })

  const handleProposalUpdate = useCallback(info => {
    setProposalInfo(info)
  }, [])

  const focusTarget = target => {
    select(target)
    openPanel('workflow')
    const stepId = target.kind === 'step' ? target.id : target.kind === 'edge' ? edgeParts(target.id)[0] : null
    if (stepId) setFocusRequest({ id: stepId, nonce: Date.now() })
  }

  const focusFirstDiagnostic = () => {
    if (!diagnostics.length) return
    const first = diagnostics[0]
    focusTarget(first.target.includes(':') ? edgeKey(first.target) : first.target === 'workflow' ? { kind: 'workflow' } : stepKey(first.target))
  }

  const pickerQuery = search.trim().toLowerCase()
  const pickerGroups = useMemo(() => {
    if (!catalog) return []
    const workflowApp = draft?.workflow.application
    const matchesQuery = operation =>
      !pickerQuery ||
      operation.id.toLowerCase().includes(pickerQuery) ||
      humanize(operation.id).toLowerCase().includes(pickerQuery) ||
      operation.executor.toLowerCase().includes(pickerQuery)
    const groups = [{ label: 'Shared catalog', application: undefined, operations: (hierarchy.shared ?? []).filter(matchesQuery) }]
    const appScope = workflowApp ? [workflowApp] : applicationIds
    for (const appId of appScope) {
      const ops = (hierarchy.applications?.[appId] ?? []).filter(matchesQuery)
      if (ops.length) groups.push({ label: `Application · ${appId}`, application: appId, operations: ops })
    }
    return groups.filter(group => group.operations.length > 0)
  }, [catalog, hierarchy, applicationIds, draft?.workflow.application, pickerQuery])

  const tabBadges = {
    workflow: diagnostics.length || 0,
    run: runner.currentRun && ['queued', 'running'].includes(runner.currentRun.status) ? '●' : 0,
    assistant: proposalInfo.pendingCount || 0,
  }

  return <main className="app">
    <header className="mast">
      <div className="identity">
        <span className="brand" aria-hidden="true">◇</span>
        <div><strong>sam-flows</strong><span className="app-subtitle">Workflow editor</span></div>
      </div>
      <nav className="menubar" aria-label="Editor menu">
        <ActionMenu label="File" items={[
          { label: 'New workflow', disabled: !catalog, run: () => setDialog({ kind: 'new' }) },
          { label: 'Open workflow', disabled: !catalog, run: () => { setDialog({ kind: 'open' }); void reload().catch(problem => setError(problem.message)) } },
          { label: 'Save', disabled: !canSave, run: save },
          { label: 'YAML preview', disabled: !draft, run: () => { void openYamlPreview() } },
        ]} />
        <ActionMenu label="Edit" items={[
          { label: 'Undo', disabled: !history.current.past.length, run: () => undo() },
          { label: 'Redo', disabled: !history.current.future.length, run: () => undo(true) },
          { label: 'Workflow configuration', disabled: !draft, run: () => { select({ kind: 'workflow' }); openPanel('workflow') } },
          { label: 'Preferences…', run: () => setDialog({ kind: 'preferences' }) },
        ]} />
        <ActionMenu label="View" items={[
          { label: 'Workflow', disabled: !draft, run: () => openPanel('workflow') },
          { label: 'Catalog', disabled: !draft, run: () => openPanel('catalog') },
          { label: 'Resolve & run', disabled: !draft, run: () => openPanel('run') },
          { label: 'Assistant review', disabled: !draft, run: () => openPanel('assistant') },
          { label: panelOpen ? 'Hide right panel' : 'Show right panel', disabled: !draft, run: () => setPanelOpen(open => !open) },
          { label: 'Fit view', disabled: !draft, run: () => { setYamlOpen(false); fit(count => count + 1) } },
          { label: snap ? 'Turn off snap to grid' : 'Snap to grid', disabled: !draft, run: () => setSnap(!snap) },
        ]} />
        <ActionMenu label="Help" items={[{ label: 'Keyboard shortcuts', run: () => setDialog({ kind: 'shortcuts' }) }]} />
      </nav>
      <div className="file-actions">
        <div className="document-name" title={saved?.key}>
          <h1>{saved ? filename(saved.key) : 'Workflow editor'}</h1>
          {saved && <p>{folder(saved.key) || 'Workspace'}</p>}
        </div>
        <button
          type="button"
          className="theme-quick-toggle"
          aria-label={`Switch theme (currently ${theme.id === 'obsidian' ? 'Dark' : 'Light'})`}
          title={`Switch to ${theme.id === 'obsidian' ? 'Clean (Light)' : 'Obsidian (Dark)'}`}
          onClick={toggleTheme}
        >
          <span aria-hidden="true">{theme.id === 'obsidian' ? '☀️' : '🌙'}</span>
        </button>
        {draft && <button
          ref={panelsToggleRef}
          type="button"
          className="panels-toggle"
          aria-expanded={panelOpen && !yamlOpen}
          aria-controls="editor-right-panel"
          onClick={() => { setYamlOpen(false); setPanelOpen(open => !open) }}
        >
          Panels
        </button>}
        <button className="primary" disabled={!canSave} onClick={save}>Save</button>
      </div>
    </header>

    {draft && saved && <div className="status-strip">
      <span className="status-strip__dot" aria-hidden="true" />
      <div className="draft-status" aria-live="polite">{pending ? 'Updating draft…' : saved.dirty ? 'Unsaved draft' : 'Saved'}</div>
      <span className="badge">{draft.workflow.kind === 'template' ? 'Template' : 'Resolved workflow'}</span>
      {draft.workflow.application && <span className="badge">App · {draft.workflow.application}</span>}
      <div className="status-strip__end">
        {diagnostics.length > 0 && <button type="button" className="status-pill status-pill--warn"
          onClick={() => {
            const first = diagnostics[0]
            focusTarget(first.target.includes(':') ? edgeKey(first.target) : first.target === 'workflow' ? { kind: 'workflow' } : stepKey(first.target))
          }}>
          {diagnostics.length} to review
        </button>}
        {proposalInfo.pendingCount > 0 && <button type="button" className="status-pill status-pill--accent"
          onClick={() => openPanel('assistant')}>
          {proposalInfo.pendingCount} proposal{proposalInfo.pendingCount === 1 ? '' : 's'}
        </button>}
        {runner.currentRun && <button type="button" className="status-pill" onClick={() => openPanel('run')}>
          Run · {runner.currentRun.status}
        </button>}
      </div>
    </div>}

    {error && <div className="notice error" role="alert">{error}{saved && <button onClick={() => open(saved.key, true)}>Reload workflow</button>}</div>}

    {draft && scopedCatalog ? (yamlOpen ? <section className="page-panel stack">
      <div className="spread">
        <h2>YAML preview</h2>
        <button type="button" onClick={() => setYamlOpen(false)}>Back to workflow</button>
      </div>
      <pre>{yaml}</pre>
    </section> : <div className={'workspace' + (panelOpen ? '' : ' workspace--collapsed')}>
      <section className="workbench">
        <div className="canvas-toolbar">
          <h2>Workflow graph</h2>
          <div className="actions">
            <button onClick={() => place(null)}>Add step</button>
            <button onClick={() => menus(null)[1].run()}>Arrange</button>
            <button onClick={() => fit(count => count + 1)}>Fit view</button>
            <button onClick={() => undo()} disabled={!history.current.past.length}>Undo</button>
            <button onClick={() => undo(true)} disabled={!history.current.future.length}>Redo</button>
            <label className="check"><input type="checkbox" checked={snap} onChange={event => setSnap(event.target.checked)} /> Snap to grid</label>
          </div>
        </div>
        <ReactFlowProvider key={saved.key}>
          <Canvas
            draft={draft}
            saved={saved}
            catalog={scopedCatalog}
            diagnostics={diagnostics}
            selected={selected}
            select={select}
            selection={selection}
            setSelection={setSelection}
            onConnect={connect}
            onReconnect={rewire}
            onPlace={place}
            onMove={move}
            onInsertEdge={placeInsert}
            onDeleteEdge={id => remove(edgeKey(id))}
            change={change}
            errors={errors}
            fitRequest={fitRequest}
            focusRequest={focusRequest}
            keyboard={keyboard}
            menu={menu}
            setMenu={setMenu}
            menuItems={menus}
            snap={snap}
            theme={theme}
            stepStatuses={runner.stepStatuses}
            stepExecutionCounts={runner.stepExecutionCounts}
            proposalDiff={panelTab === 'assistant' ? proposalInfo.diff : {}}
            popupStepId={popupStepId}
            onOpenPopup={stepId => setPopupStepId(stepId)}
            onClosePopup={() => setPopupStepId(null)}
            onInspectDetails={stepId => {
              setPopupStepId(null)
              select(stepKey(stepId))
              setDetailsStepId(stepId)
            }}
            onOpenStepDetails={stepId => {
              setPopupStepId(null)
              select(stepKey(stepId))
              setDetailsStepId(stepId)
            }}
            runner={runner}
            onInspectRun={() => openPanel('run')}
            onFocusDiagnostic={focusFirstDiagnostic}
          />
        </ReactFlowProvider>
        <div className="canvas-footer">
          <button onClick={() => { select({ kind: 'workflow' }); openPanel('workflow') }}>Workflow configuration</button>
          {diagnostics.length > 0 && <details className="diagnostics"><summary>{diagnostics.length} to review</summary>
            {diagnostics.map((issue, index) => <button key={index} onClick={() => focusTarget(issue.target.includes(':') ? edgeKey(issue.target) :
              issue.target === 'workflow' ? { kind: 'workflow' } : stepKey(issue.target))}>
              {issue.target !== 'workflow' && <strong>{issue.target.includes(':') ? stepLabel(draft, edgeParts(issue.target)[0]) + ' · transition' : stepLabel(draft, issue.target)} </strong>}
              {issue.message}</button>)}</details>}
          <details className="diagnostics"><summary>Transitions</summary>
            {draft.workflow.workflow.flatMap(step => (step.transitions ?? []).map((route, index) =>
              <button key={step.id + ':' + index} onClick={() => focusTarget(edgeKey(step.id + ':' + index))}>
                {stepLabel(draft, step.id)} → {stepLabel(draft, route.to)} · {index + 1}</button>))}</details>
        </div>
      </section>

      <RightSidebar open={panelOpen} active={panelTab} onSelect={setPanelTab} onClose={closeSidebar} badges={tabBadges}>
        {{
          workflow: <div className="stack" aria-label="Right inspector">
            <div className="inspector-toolbar">
              <span>Inspector</span>
              {isSelected && selected.kind !== 'workflow' && <ActionMenu label="Options" items={menus(selected)} />}
            </div>
            {isSelected && selected.kind === 'step' ? <StepInspector
              key={selected.id}
              draft={draft}
              selected={selected.id}
              catalog={scopedCatalog}
              change={change}
              errors={errors}
              select={select}
              diagnostics={diagnostics}
            /> : isSelected && selected.kind === 'edge' ? <TransitionInspector
              key={selected.id}
              draft={draft}
              selected={selected.id}
              catalog={scopedCatalog}
              change={change}
              errors={errors}
              diagnostics={diagnostics}
              review={draft.review?.includes(selected.id) ? () => change(next => reviewEdge(next, selected.id, false)) : undefined}
            /> : <WorkflowSettings draft={draft} change={change} errors={errors} applications={applicationIds} catalog={catalog} />}
          </div>,
          catalog: <CatalogPanel
            catalog={catalog}
            workflow={draft.workflow}
            onAdd={(operationId, application) => add(operationId, { x: 55, y: draft.workflow.workflow.length * 115 + 50 }, null, application)}
          />,
          run: <RunPanel
            saved={saved}
            catalog={scopedCatalog}
            canSave={canSave}
            runner={runner}
            errors={errors}
            onFocusStep={stepId => setFocusRequest({ id: stepId, nonce: Date.now() })}
          />,
          assistant: <ProposalPanel
            key={saved.key}
            draft={saved}
            refresh={flush}
            accept={accept}
            grant={async () => { const snapshot = await flush(); return snapshot && openAssistant(snapshot.key) }}
            onProposalUpdate={handleProposalUpdate}
          />,
        }}
      </RightSidebar>
    </div>) : <section className="page-panel">{catalog ? 'Create a workflow to begin.' : 'Loading workflow catalog…'}</section>}

    <Toast toast={toast} onDismiss={() => setToast(null)} onInspect={tab => openPanel(tab)} />

    {dialog?.kind === 'picker' && <Dialog title={dialog.insertEdgeId ? 'Insert step' : dialog.source ? 'Add connected step' : 'Add step'} anchor={dialog.anchor} close={() => setDialog(null)}>
      <label className="field"><span>Search operations</span><input autoFocus value={search} onChange={event => setSearch(event.target.value)} /></label>
      <div className="catalog-tree">
        {pickerGroups.map(group => <div key={group.label} className="stack">
          <small className="kicker">{group.label}</small>
          <div className="operation-list">
            {group.operations.map(operation => <button key={(group.application ?? 'shared') + ':' + operation.id}
              onClick={() => dialog.insertEdgeId
                ? insertStep(dialog.insertEdgeId, operation.id, group.application)
                : add(operation.id, dialog.position, dialog.source, group.application)}>
              <span>{humanize(operation.id)}</span><code>{operation.executor}</code>
            </button>)}
          </div>
        </div>)}
        {!pickerGroups.length && <p className="muted">No matching operations.</p>}
      </div>
    </Dialog>}

    {dialog?.kind === 'open' && <Dialog title="Open workflow" close={() => setDialog(null)}>
      <OpenWorkflowDialog keys={keys} busy={busy} onOpen={async key => { if (await open(key)) setDialog(null) }} />
    </Dialog>}

    {dialog?.kind === 'new' && <Dialog title="New workflow" close={() => setDialog(null)}>
      <NewWorkflowForm applications={applicationIds} create={async (key, application) => {
        if (current.current && !await flush()) throw Error('Resolve the pending draft error before opening another workflow.')
        install(await api.create(key, application))
        setDialog(null)
      }} />
    </Dialog>}

    {dialog?.kind === 'preferences' && <PreferencesDialog themeId={themeId} setThemeId={setThemeId} close={() => setDialog(null)} />}

    {dialog?.kind === 'rename' && <Dialog title="Rename step" close={() => setDialog(null)}>
      <FormError onSubmit={data => {
        const name = data.get('name').trim()
        if (!name || name.length > 80 || /[\x00-\x1f\x7f]/.test(name)) throw Error('Enter a step name of 1 to 80 characters.')
        if (draft.workflow.workflow.some(step => step.id !== dialog.id && labelKey(stepLabel(draft, step.id)) === labelKey(name))) {
          throw Error('Choose a unique step name.')
        }
        change(next => { next.layout[dialog.id].label = name })
        select(stepKey(dialog.id))
        setDialog(null)
      }}>
        <label className="field"><span>Step name</span><input name="name" required maxLength={80} defaultValue={stepLabel(draft, dialog.id)} /></label>
        <button className="primary">Rename</button>
      </FormError>
    </Dialog>}

    {dialog?.kind === 'shortcuts' && <Dialog title="Keyboard shortcuts" close={() => setDialog(null)}>
      <dl className="contract">
        <div><dt>Inspect focused step details</dt><dd>Enter</dd></div>
        <div><dt>Graph actions</dt><dd>Shift+F10</dd></div>
        <div><dt>Undo</dt><dd>Ctrl/⌘+Z</dd></div>
        <div><dt>Redo</dt><dd>Ctrl/⌘+Shift+Z</dd></div>
        <div><dt>Preferences</dt><dd>Ctrl/⌘+,</dd></div>
        <div><dt>Delete selection</dt><dd>Delete</dd></div>
      </dl>
    </Dialog>}

    {dialog?.kind === 'reconnect' && <Dialog title="Reconnect transition" close={() => setDialog(null)}>
      <FormError onSubmit={data => rewire(dialog.id, data.get('source'), data.get('target'))}>
        <label className="field"><span>Source step</span><select name="source" defaultValue={edgeParts(dialog.id)[0]}>
          {draft.workflow.workflow.map(step => <option key={step.id} value={step.id}>{stepLabel(draft, step.id)}</option>)}</select></label>
        <label className="field"><span>Destination step</span><select name="target" defaultValue={transitionAt(draft, dialog.id).to}>
          {draft.workflow.workflow.map(step => <option key={step.id} value={step.id}>{stepLabel(draft, step.id)}</option>)}</select></label>
        <button className="primary">Reconnect</button>
      </FormError>
    </Dialog>}

    {detailsStepId && draft && scopedCatalog && stepAt(draft, detailsStepId) && <StepDetailsModal
      saved={saved}
      draft={draft}
      catalog={scopedCatalog}
      stepId={detailsStepId}
      diagnostics={diagnostics}
      errors={errors}
      change={change}
      runner={runner}
      undo={undo}
      canUndo={history.current.past.length > 0}
      canRedo={history.current.future.length > 0}
      pending={pending}
      onSelectStep={stepId => {
        select(stepKey(stepId))
        setDetailsStepId(stepId)
      }}
      onClose={() => setDetailsStepId(null)}
    />}
  </main>
}

createRoot(document.getElementById('root')).render(<WorkflowEditor />)
