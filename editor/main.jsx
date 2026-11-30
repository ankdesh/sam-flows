import React, { useEffect, useMemo, useRef, useState } from 'react'
import { createRoot } from 'react-dom/client'
import { ReactFlowProvider } from '@xyflow/react'
import '@xyflow/react/dist/style.css'
import './style.css'
import { graphDiagnostics } from '../src/editor/graph.ts'
import { api } from './api.js'
import Canvas from './canvas.jsx'
import { StepInspector, TransitionInspector, WorkflowSettings } from './inspector.jsx'
import { Dialog, ProposalPanel, RunPanel } from './panels.jsx'
import { ActionMenu } from './menu.jsx'
import {
  addTransition, arrange, edgeKey, edgeParts, filename, folder, humanize, labelKey, nextStepId, nextStepLabel,
  reconnect, removeSteps, removeTransition, reviewEdge, stepAt, stepKey, stepLabel, stepLabels, transitionAt,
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
const views = { workflow: 'Workflow', catalog: 'Catalog', run: 'Resolve & run', assistant: 'Assistant review' }

export function WorkflowEditor({ openAssistant = defaultGrant } = {}) {
  const [catalog, setCatalog] = useState(null)
  const [keys, setKeys] = useState([])
  const [draft, showDraft] = useState(null)
  const [saved, setSaved] = useState(null)
  const [view, setView] = useState('workflow')
  const [selected, setSelected] = useState(null)
  const [selection, setSelection] = useState(new Set())
  const [menu, setMenu] = useState(null)
  const [dialog, setDialog] = useState(null)
  const [search, setSearch] = useState('')
  const [fitRequest, fit] = useState(0)
  const [snap, setSnap] = useState(false)
  const [error, setError] = useState('')
  const [pending, setPending] = useState(0)
  const [invalid, setInvalid] = useState({})
  const [yaml, setYaml] = useState('')
  const [inspected, setInspected] = useState('')
  const [busy, setBusy] = useState(false)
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

  const reload = () => api.list().then(setKeys)
  useEffect(() => {
    let active = true
    Promise.all([api.list(), api.catalog()]).then(async ([files, data]) => {
      if (!active) return
      setKeys(files)
      setCatalog(data)
      setInspected(data.operations[0]?.id ?? '')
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

  function install(snapshot, keepView = false) {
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
    setError('')
    fit(count => count + 1)
    if (!keepView) setView('workflow')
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
    if (Object.keys(invalid).some(key => !key.startsWith('run/'))) return
    setBusy(true)
    try {
      await persist(current.current)
      const base = await flush()
      if (!base) return
      latest.current = await api.save(base.key, base.version)
      setSaved(latest.current)
      setError('')
    } catch (error) { setError(error.message) } finally { setBusy(false) }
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
    setInvalid({})
    void persist(next)
  }

  function select(target, multi = false) {
    setSelected(target)
    if (!multi) setSelection(new Set(target?.kind === 'step' ? [target.id] : []))
  }

  function add(operation, position, source) {
    let target
    change(next => {
      const id = nextStepId(next, operation)
      const label = nextStepLabel(next, humanize(operation))
      next.workflow.workflow.push({ id, operation })
      next.layout[id] = { ...position, label }
      if (!next.workflow.entry) next.workflow.entry = id
      target = source ? edgeKey(addTransition(next, source, id)) : stepKey(id)
    })
    select(target)
    setDialog(null)
    setView('workflow')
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
    select(null)
  }

  function keyboard(event) {
    const modifier = event.ctrlKey || event.metaKey
    if (modifier && event.key.toLowerCase() === 'z') { event.preventDefault(); undo(event.shiftKey) }
    if (modifier && event.key.toLowerCase() === 'y') { event.preventDefault(); undo(true) }
    if (event.key === 'Delete' || event.key === 'Backspace') { event.preventDefault(); remove(selected) }
  }

  function place(source, position = { x: 55, y: 55 }, anchor) {
    setDialog({ kind: 'picker', source, position, anchor })
  }

  function menus(target, point = { x: 55, y: 55 }, anchor) {
    if (!target || target.kind === 'workflow') return [
      { label: 'Add step', run: () => place(null, point, anchor) },
      { label: 'Arrange', run: () => { move(arrange(current.current.workflow)); fit(count => count + 1) } },
      { label: 'Fit view', run: () => fit(count => count + 1) },
    ]
    if (target.kind === 'edge') return [
      { label: 'Edit transition', run: () => select(target) },
      { label: 'Reconnect', run: () => setDialog({ kind: 'reconnect', id: target.id }) },
      { label: 'Delete transition', run: () => remove(target) },
    ]
    const step = stepAt(current.current, target.id)
    const from = current.current.layout[step.id]
    return [
      { label: 'Edit parameters', run: () => { select(null); requestAnimationFrame(() => select(target)) } },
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

  async function enter(view) {
    setView(view)
    if (view === 'yaml') {
      try {
        const snapshot = await flush()
        if (snapshot) setYaml((await api.yaml(snapshot.key)).yaml)
      } catch (error) { setError(error.message) }
    }
  }

  const diagnostics = useMemo(() => draft && catalog ? graphDiagnostics(draft.workflow, catalog.operations, draft.review) : [], [draft, catalog])
  const isSelected = selected && (selected.kind === 'workflow' || (selected.kind === 'step' ? stepAt(draft, selected.id) : transitionAt(draft, selected.id)))
  const catalogOperation = catalog?.operations.find(operation => operation.id === inspected)
  const canSave = draft && !busy && !diagnostics.length && !Object.keys(invalid).some(key => !key.startsWith('run/'))
  const accept = snapshot => {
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
    setSelected(null)
  }

  return <main className="app">
    <header className="mast">
      <div className="identity">
        <span className="brand" aria-hidden="true">◇</span>
        <div><strong>Sam-flows</strong><span className="app-subtitle">Workflow editor</span></div>
      </div>
      <nav className="menubar" aria-label="Editor menu">
        <ActionMenu label="File" items={[
          { label: 'New workflow', disabled: !catalog, run: () => setDialog({ kind: 'new' }) },
          { label: 'Open workflow', disabled: !catalog, run: () => { setDialog({ kind: 'open' }); void reload().catch(problem => setError(problem.message)) } },
          { label: 'Save', disabled: !canSave, run: save },
          { label: 'YAML preview', disabled: !draft, run: () => enter('yaml') },
        ]} />
        <ActionMenu label="Edit" items={[
          { label: 'Undo', disabled: !history.current.past.length, run: () => undo() },
          { label: 'Redo', disabled: !history.current.future.length, run: () => undo(true) },
          { label: 'Workflow settings', disabled: !draft, run: () => { setView('workflow'); select({ kind: 'workflow' }) } },
        ]} />
        <ActionMenu label="View" items={[
          { label: 'Workflow', disabled: !draft, run: () => setView('workflow') },
          { label: 'Fit view', disabled: !draft, run: () => { setView('workflow'); fit(count => count + 1) } },
          { label: snap ? 'Turn off snap to grid' : 'Snap to grid', disabled: !draft, run: () => setSnap(!snap) },
        ]} />
        <ActionMenu label="Help" items={[{ label: 'Keyboard shortcuts', run: () => setDialog({ kind: 'shortcuts' }) }]} />
      </nav>
      <div className="file-actions">
        <div className="document-name" title={saved?.key}>
          <h1>{saved ? filename(saved.key) : 'Workflow editor'}</h1>
          {saved && <p>{folder(saved.key) || 'Workspace'}</p>}
        </div>
        {saved && <div className="draft-status" aria-live="polite">{pending ? 'Updating draft…' : saved.dirty ? 'Unsaved draft' : 'Saved'}</div>}
        <button className="primary" disabled={!canSave} onClick={save}>Save</button>
      </div>
    </header>
    {error && <div className="notice error" role="alert">{error}{saved && <button onClick={() => open(saved.key, true)}>Reload workflow</button>}</div>}
    {draft && catalog ? <>
      <nav className="tabs navigation" aria-label="Editor views">{Object.entries(views).map(([id, name]) =>
        <button key={id} aria-pressed={id === view} onClick={() => enter(id)}>{name}</button>)}
        <span className="draft-status"><span>{draft.workflow.kind === 'template' ? 'Template' : 'Resolved workflow'}</span></span>
      </nav>
      {view === 'workflow' && <div className="workspace">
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
          <ReactFlowProvider key={saved.key}><Canvas draft={draft} catalog={catalog} diagnostics={diagnostics} selected={selected} select={select}
            selection={selection} setSelection={setSelection} onConnect={connect} onReconnect={rewire} onPlace={place}
            onMove={move} fitRequest={fitRequest} keyboard={keyboard} menu={menu} setMenu={setMenu} menuItems={menus} snap={snap} /></ReactFlowProvider>
          <div className="canvas-footer">
            <button onClick={() => select({ kind: 'workflow' })}>Workflow settings</button>
            {diagnostics.length > 0 && <details className="diagnostics"><summary>{diagnostics.length} to review</summary>
              {diagnostics.map((issue, index) => <button key={index} onClick={() => select(issue.target.includes(':') ? edgeKey(issue.target) :
                issue.target === 'workflow' ? { kind: 'workflow' } : stepKey(issue.target))}>{issue.target !== 'workflow' && <strong>{issue.target.includes(':') ? stepLabel(draft, edgeParts(issue.target)[0]) + ' · transition' : stepLabel(draft, issue.target)} </strong>}{issue.message}</button>)}</details>}
            <details className="diagnostics"><summary>Transitions</summary>
              {draft.workflow.workflow.flatMap(step => (step.transitions ?? []).map((route, index) =>
                <button key={step.id + ':' + index} onClick={() => select(edgeKey(step.id + ':' + index))}>
                  {stepLabel(draft, step.id)} → {stepLabel(draft, route.to)} · {index + 1}</button>))}</details>
          </div>
        </section>
        <aside className="inspector" aria-label="Right inspector">
          <div className="inspector-toolbar"><span>Inspector</span>
            {isSelected && selected.kind !== 'workflow' && <ActionMenu label="Options" items={menus(selected)} />}
          </div>
          {isSelected && selected.kind === 'step' ? <StepInspector key={selected.id} draft={draft} selected={selected.id}
            catalog={catalog} change={change} errors={errors} select={select} diagnostics={diagnostics} /> :
            isSelected && selected.kind === 'edge' ? <TransitionInspector key={selected.id} draft={draft} selected={selected.id}
              catalog={catalog} change={change} errors={errors} diagnostics={diagnostics}
              review={draft.review?.includes(selected.id) ? () => change(next => reviewEdge(next, selected.id, false)) : undefined} /> :
              <WorkflowSettings draft={draft} change={change} errors={errors} />}
        </aside>
      </div>}
      {view === 'catalog' && <div className="split-panel">
        <section className="page-panel stack"><header><p className="kicker">Sam-flows catalog</p><h2>Operations</h2></header>
          <div className="operation-list">{catalog.operations.map(operation => <button key={operation.id} aria-pressed={inspected === operation.id}
            onClick={() => setInspected(operation.id)}><span>{humanize(operation.id)}</span><code>{operation.id}</code></button>)}</div></section>
        {catalogOperation && <section className="page-panel side stack"><header><p className="kicker">{catalogOperation.executor}</p><h2>{humanize(inspected)}</h2></header>
          <div><button className="primary" onClick={() => add(inspected, { x: 55, y: draft.workflow.workflow.length * 115 + 50 })}>Add to workflow</button></div>
          {['hyperparameters', 'inputs', 'outputs', 'derivedParameters'].map(key => <details key={key} open={key === 'hyperparameters'}>
            <summary>{humanize(key)}</summary><pre>{JSON.stringify(catalogOperation[key], null, 2)}</pre></details>)}
        </section>}
      </div>}
      <div hidden={view !== 'run'}><RunPanel key={saved.key} saved={saved} catalog={catalog} available={!pending && !saved.dirty && Boolean(saved.savedRevision)}
        action={flush} errors={errors} install={snapshot => install(snapshot, true)} /></div>
      {view === 'assistant' && <ProposalPanel key={saved.key} draft={saved} refresh={flush} accept={accept}
        grant={async () => { const snapshot = await flush(); return snapshot && openAssistant(snapshot.key) }} />}
      {view === 'yaml' && <section className="page-panel stack"><h2>YAML preview</h2><pre>{yaml}</pre></section>}
    </> : <section className="page-panel">{catalog ? 'Create a workflow to begin.' : 'Loading workflow catalog…'}</section>}
    {dialog?.kind === 'picker' && <Dialog title={dialog.source ? 'Add connected step' : 'Add step'} anchor={dialog.anchor} close={() => setDialog(null)}>
      <label className="field"><span>Search operations</span><input autoFocus value={search} onChange={event => setSearch(event.target.value)} /></label>
      <div className="operation-list">{catalog.operations.filter(operation => operation.id.includes(search.toLowerCase().trim()))
        .map(operation => <button key={operation.id} onClick={() => add(operation.id, dialog.position, dialog.source)}>
          <span>{humanize(operation.id)}</span><code>{operation.executor}</code></button>)}</div>
    </Dialog>}
    {dialog?.kind === 'open' && <Dialog title="Open workflow" close={() => setDialog(null)}>
      <label className="field"><span>Search workflows</span><input autoFocus value={search} onChange={event => setSearch(event.target.value)} /></label>
      <div className="file-list">{keys.filter(key => key.toLowerCase().includes(search.trim().toLowerCase())).map(key =>
        <button key={key} disabled={busy} onClick={async () => { if (await open(key)) setDialog(null) }}>
          <strong>{filename(key)}</strong><span>{folder(key) || 'Workspace'}</span>
        </button>)}</div>
      {!keys.some(key => key.toLowerCase().includes(search.trim().toLowerCase())) && <p className="muted">No workflows found.</p>}
    </Dialog>}
    {dialog?.kind === 'new' && <Dialog title="New workflow" close={() => setDialog(null)}>
      <NewWorkflowForm create={async key => {
        if (current.current && !await flush()) throw Error('Resolve the pending draft error before opening another workflow.')
        install(await api.create(key))
        setDialog(null)
      }} />
    </Dialog>}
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
        <div><dt>Graph actions</dt><dd>Shift+F10</dd></div>
        <div><dt>Undo</dt><dd>Ctrl/⌘+Z</dd></div>
        <div><dt>Redo</dt><dd>Ctrl/⌘+Shift+Z</dd></div>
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
  </main>
}

function NewWorkflowForm({ create }) {
  const [name, setName] = useState('')
  const [location, setLocation] = useState('workflows')
  const input = name.trim()
  const file = /\.ya?ml$/i.test(input) ? input : input + '.yaml'
  const destination = [location.trim().replace(/\/+$/, ''), file].filter(Boolean).join('/')
  return <FormError onSubmit={() => {
    if (!/^[a-zA-Z0-9_-][a-zA-Z0-9_.-]*\.ya?ml$/i.test(file)) throw Error('Enter a filename using letters, numbers, hyphens, underscores, or dots.')
    if (location.trim().startsWith('/')) throw Error('Enter a save location relative to the workspace.')
    return create(destination)
  }}>
    <label className="field"><span>Filename</span><input name="filename" placeholder="daily-report.yaml" required value={name}
      onChange={event => setName(event.target.value)} /></label>
    <label className="field"><span>Save location</span><input name="location" value={location}
      onChange={event => setLocation(event.target.value)} /></label>
    {input && <p className="destination"><span>Destination</span><code>{destination}</code></p>}
    <button className="primary">Create workflow</button>
  </FormError>
}

function FormError({ onSubmit, children }) {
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

createRoot(document.getElementById('root')).render(<WorkflowEditor />)
