import React, { useEffect, useRef, useState } from 'react'
import { api } from './api.js'
import { Field } from './inspector.jsx'
import { edgeParts, humanize, stepLabels } from './graph-model.js'

const object = {
  validate: value => value && typeof value === 'object' && !Array.isArray(value),
  message: 'Enter a JSON object.',
}
const terminal = status => !['queued', 'running'].includes(status)

function Overrides({ saved, catalog, values, setValues, errors }) {
  const [selected, select] = useState('')
  const names = stepLabels(saved.workflow, saved.layout)
  const eligible = saved.workflow.workflow.flatMap(step => {
    const schema = catalog.operations.find(item => item.id === step.operation)?.hyperparameters
    return schema && (Object.keys(schema.properties ?? {}).length || schema.additionalProperties !== false) ? [{ step, schema }] : []
  })
  if (!eligible.length) return null
  const entry = eligible.find(item => item.step.id === selected)
  const update = next => setValues(previous => {
    const result = { ...previous }
    if (Object.keys(next).length) Object.defineProperty(result, selected, { value: next, enumerable: true, configurable: true, writable: true })
    else delete result[selected]
    return result
  })
  const overrides = Object.hasOwn(values, selected) ? values[selected] : {}
  return <section className="inset stack">
    <label className="field"><span>Override hyperparameters for step</span>
      <select value={selected} onChange={event => select(event.target.value)}>
        <option value="">Choose a step</option>
        {eligible.map(({ step }) => <option key={step.id} value={step.id}>{names.get(step.id)}</option>)}
      </select>
    </label>
    {entry && (entry.schema.additionalProperties !== false ?
      <Field key={selected} name="Overrides (JSON)" field={'run/override/' + selected} schema={object}
        value={overrides} change={update} errors={errors} /> :
      Object.entries(entry.schema.properties ?? {}).map(([name, schema]) =>
        <Field key={selected + '/' + name} name={humanize(name)} field={'run/override/' + selected + '/' + name}
          schema={{ ...schema, required: false, description: Object.hasOwn(entry.step.hyperparameters ?? {}, name) ?
            'Template value: ' + JSON.stringify(entry.step.hyperparameters[name]) : schema.description }}
          value={overrides[name]} errors={errors} change={value => {
            const next = { ...overrides }
            if (value === undefined || (value === '' && schema.type === 'string')) delete next[name]
            else Object.defineProperty(next, name, { value, enumerable: true, writable: true, configurable: true })
            update(next)
          }} />))}
    {entry && Object.keys(overrides).length > 0 && <div><button onClick={() => {
      for (const key of Object.keys(errors.values)) {
        if (key === 'run/override/' + selected || key.startsWith('run/override/' + selected + '/')) errors.set(key, null)
      }
      update({})
    }}>Clear step overrides</button></div>}
  </section>
}

export function RunPanel({ saved, catalog, available, action, errors, install, onRunUpdate, onFocusStep }) {
  const [values, setValues] = useState({})
  const [context, setContext] = useState({})
  const [inputs, setInputs] = useState({})
  const [result, setResult] = useState(null)
  const [runNames, setRunNames] = useState(new Map())
  const [executionId, setExecutionId] = useState('')
  const [busy, setBusy] = useState(false)
  const [failure, setFailure] = useState('')
  const lastRunKeyRef = useRef('')
  const lastStatusRef = useRef('')
  const current = result?.run
  const id = current?.id
  const status = current?.status

  useEffect(() => {
    if (!onRunUpdate) return
    if (!current) {
      if (lastRunKeyRef.current !== '') {
        lastRunKeyRef.current = ''
        lastStatusRef.current = ''
        onRunUpdate(null)
      }
      return
    }
    const stepStatuses = {}
    for (const item of current.executions ?? []) {
      const prev = stepStatuses[item.stepId]
      if (item.status === 'active' || item.status === 'failed' || !prev) stepStatuses[item.stepId] = item.status
      else if (item.status === 'succeeded' && prev !== 'active' && prev !== 'failed') stepStatuses[item.stepId] = item.status
    }
    const previous = lastStatusRef.current
    const transitioned = Boolean(previous && previous !== current.status && terminal(current.status))
    const payload = { id: current.id, status: current.status, stepStatuses, transitioned }
    const signature = JSON.stringify(payload)
    if (lastRunKeyRef.current === signature) return
    lastRunKeyRef.current = signature
    lastStatusRef.current = current.status
    onRunUpdate(payload)
  }, [current, onRunUpdate])

  useEffect(() => {
    if (!id || terminal(status)) return
    let active = true
    const refresh = async () => {
      try {
        const latest = await api.status(id)
        if (active) setResult(latest)
      } catch (error) {
        if (active) setFailure(error.message)
      }
    }
    const timer = setInterval(refresh, 650)
    void refresh()
    return () => { active = false; clearInterval(timer) }
  }, [id, status])
  const invoke = async () => {
    setBusy(true)
    setFailure('')
    try {
      const snapshot = await action()
      if (!snapshot) return
      if (snapshot.workflow.kind === 'template') {
        const resolved = await api.resolve(snapshot.key, snapshot.savedRevision, values, context)
        install(resolved)
      } else {
        const run = await api.run(snapshot.key, snapshot.savedRevision, inputs)
        setRunNames(stepLabels(run.workflow, snapshot.layout))
        setResult({ run, events: [] })
        setExecutionId('')
      }
    } catch (error) { setFailure(error.message) } finally { setBusy(false) }
  }
  const execution = current?.executions.find(item => item.id === executionId)
  return <div className="stack">
    <section className="stack">
      <header><p className="kicker">Workflow runner</p><h2>{saved.workflow.kind === 'template' ? 'Resolve template' : 'Start a run'}</h2></header>
      <code>{saved.key}</code>
      {saved.workflow.kind === 'template' ? <>
        <Overrides saved={saved} catalog={catalog} values={values} setValues={setValues} errors={errors} />
        <Field name="Preparation context (JSON)" field="run/context" value={context} schema={object} change={setContext} errors={errors} />
      </> : <>
        <Field name="Workflow inputs (JSON)" field="run/inputs" value={inputs} schema={object} change={setInputs} errors={errors} />
        <details><summary>Input schema</summary><pre>{JSON.stringify(saved.workflow.inputs, null, 2)}</pre></details>
      </>}
      {!available && <p className="muted">Save the workflow to use the current revision.</p>}
      {failure && <p role="alert" className="error">{failure}</p>}
      <div><button className="primary" disabled={!available || busy ||
        Object.keys(errors.values).some(key => key.startsWith('run/'))} onClick={invoke}>
        {busy ? 'Working…' : saved.workflow.kind === 'template' ? 'Resolve' : 'Run workflow'}
      </button></div>
    </section>
    <section className="form-section stack">
      <header><p className="kicker">Run progress</p><h2>Step executions</h2></header>
      {current ? <>
        <div className="spread"><span className="badge" aria-live="polite">{current.status}</span>
          {!terminal(current.status) && <button onClick={() => api.cancel(id).catch(error => setFailure(error.message))}>Cancel run</button>}</div>
        {current.error && <details className="panel-group"><summary className="error">Run failed</summary><pre>{current.error.message}</pre></details>}
        <div className="execution-list">{current.executions.map(item =>
          <button key={item.id} aria-pressed={executionId === item.id} onClick={() => { setExecutionId(item.id); onFocusStep?.(item.stepId) }}>
            <span>{runNames.get(item.stepId) ?? 'Step'}</span><span>{item.status}</span></button>)}</div>
        {execution && <><h3>{runNames.get(execution.stepId) ?? 'Step'} outputs</h3><pre>{JSON.stringify(execution.outputs ?? null, null, 2)}</pre></>}
        <details className="panel-group"><summary>Run events</summary><ol>{result.events.map(event => <li key={event.id}>
          <code>{event.type}</code> {runNames.get(event.stepId)} {event.error?.message}</li>)}</ol></details>
      </> : <p className="muted">Step executions and outputs appear here after you start a run.</p>}
    </section>
  </div>
}

function displayStep(step, names) {
  if (!step) return null
  const { id: _, operation, transitions, ...fields } = step
  return {
    operation: humanize(operation), ...fields,
    ...(transitions && { transitions: transitions.map(({ to, ...route }) => ({ to: names.get(to) ?? 'Missing step', ...route })) }),
  }
}

function displaySettings({ id: _, entry, ...settings }, names) {
  return { ...settings, entry: names.get(entry) ?? '' }
}

function Difference({ before, after }) {
  return <div className="diff">
    <div><h3>Before</h3><pre>{JSON.stringify(before, null, 2)}</pre></div>
    <div><h3>Proposed</h3><pre>{JSON.stringify(after, null, 2)}</pre></div>
  </div>
}

export function ProposalPanel({ draft, refresh, accept, grant, onProposalUpdate }) {
  const [proposals, setProposals] = useState([])
  const [error, setError] = useState('')
  const [stub, setStub] = useState(null)
  const [pending, setPending] = useState(false)
  const [chosen, setChosen] = useState('')
  const load = () => api.proposals(draft.key).then(setProposals).catch(error => setError(error.message))
  useEffect(() => { void load() }, [draft.key, draft.revision])
  const open = async () => {
    setError('')
    try {
      const credential = await grant()
      if (!credential) return
      const context = await api.context(credential.workflowKey, credential.credential)
      const contract = await api.graphSchema()
      const step = context.workflow.workflow.find(step => Number.isInteger(step.hyperparameters?.limit))
      if (step) {
        const { transitions: _transitions, ...value } = step
        value.hyperparameters = { ...value.hyperparameters, limit: value.hyperparameters.limit + 500 }
        setStub({ credential, digest: contract.digest, context, edits: [{ kind: 'putStep', step: value }] })
      } else {
        const { info, entry, inputs, hyperparameters } = context.workflow
        setStub({ credential, digest: contract.digest, context, edits: [{
          kind: 'settings', value: { info: { ...info, description: info.description || 'Workflow draft' }, entry, inputs, hyperparameters },
        }] })
      }
    } catch (error) { setError(error.message) }
  }
  const stage = async () => {
    setPending(true)
    setError('')
    try {
      const { credential, context, digest, edits } = stub
      const payload = { baseRevision: context.revision, digest, edits }
      await api.preview(credential.workflowKey, credential.credential, payload)
      const result = await api.stage(credential.workflowKey, credential.credential, { ...payload, proposalId: crypto.randomUUID() })
      setChosen(result.proposalId)
      setStub(null)
      await load()
    } catch (error) { setError(error.message) } finally { setPending(false) }
  }
  const decide = async (id, decision) => {
    setError('')
    try {
      if (!await refresh()) return
      const snapshot = await api.decide(draft.key, id, decision)
      accept(snapshot)
      await load()
    } catch (error) { setError(error.message) }
  }
  const proposal = proposals.find(item => item.proposalId === chosen) ?? proposals.at(-1)
  const preview = proposal?.preview
  const before = stepLabels(draft.workflow, draft.layout)
  const after = preview ? stepLabels(preview.workflow, draft.layout) : before

  const lastProposalSigRef = useRef('')

  useEffect(() => {
    if (!onProposalUpdate) return
    const pendingCount = proposals.filter(item => item.status === 'pending' || item.status === 'stale').length
    const diff = {}
    if (preview?.changes && ['pending', 'stale'].includes(proposal?.status)) {
      for (const item of preview.changes) {
        diff[item.id] = !item.before ? 'added' : !item.after ? 'removed' : 'changed'
      }
    }
    const payload = { pendingCount, diff }
    const signature = JSON.stringify(payload)
    if (lastProposalSigRef.current === signature) return
    lastProposalSigRef.current = signature
    onProposalUpdate(payload)
  }, [proposals, proposal?.proposalId, proposal?.status, preview, onProposalUpdate])

  return <div className="stack">
    <section className="stack">
      <header><p className="kicker">Bound workflow</p><h2>Assistant review</h2></header>
      <code>{draft.key}</code>
      <div className="actions"><button className="primary" onClick={open}>Open Assistant</button><button onClick={load}>Refresh proposals</button></div>
      {stub && <section className="inset stack"><h3>Assistant stub</h3>
        <p className="muted">This sample proposes an edit against the current draft.</p>
        <button disabled={pending} onClick={stage}>Stage sample proposal</button></section>}
      {error && <p className="error" role="alert">{error}</p>}
      <div className="operation-list">
        {proposals.map((item, index) => <button key={item.proposalId} onClick={() => setChosen(item.proposalId)}
          aria-pressed={item.proposalId === proposal?.proposalId}>
          Proposal {index + 1} · {item.status}
        </button>)}
      </div>
    </section>
    <section className="form-section stack">
      <header><p className="kicker">Review changes</p><h2>Draft impact</h2></header>
      {proposal ? <>
        <span className="badge">{proposal.status}</span>
        {preview?.changes.map(change => <details key={change.id} className="panel-group" open>
          <summary>{before.get(change.id) ?? after.get(change.id) ?? 'Step'}</summary>
          <Difference before={displayStep(change.before, before)} after={displayStep(change.after, after)} />
        </details>)}
        {preview && JSON.stringify(preview.settings.before) !== JSON.stringify(preview.settings.after) &&
          <details className="panel-group" open><summary>Workflow configuration</summary>
            <Difference before={displaySettings(preview.settings.before, before)} after={displaySettings(preview.settings.after, after)} />
          </details>}
        {preview?.diagnostics.map(item => <p key={item.target + item.message} className="error">
          {after.get(item.target.includes(':') ? edgeParts(item.target)[0] : item.target) && <strong>
            {after.get(item.target.includes(':') ? edgeParts(item.target)[0] : item.target)}{' '}
          </strong>}{item.message}</p>)}
        {preview && <details className="panel-group"><summary>Technical details</summary>
          <pre>{JSON.stringify(proposal.edits, null, 2)}</pre>
        </details>}
        {proposal.status === 'stale' && <p className="error">The draft changed. Ask the Assistant for a fresh proposal.</p>}
        {['pending', 'stale'].includes(proposal.status) && <div className="actions">
          <button className="primary" disabled={proposal.status !== 'pending'} onClick={() => decide(proposal.proposalId, true)}>Accept into draft</button>
          <button onClick={() => decide(proposal.proposalId, false)}>Dismiss</button></div>}
      </> : <p className="muted">Staged proposals appear here.</p>}
    </section>
  </div>
}

export function Dialog({ title, close, children, anchor, className = '' }) {
  const element = useRef(null)
  useEffect(() => {
    element.current.showModal()
    return () => element.current?.close()
  }, [])
  const width = Math.min(380, window.innerWidth - 24)
  const height = Math.min(500, window.innerHeight * 0.75)
  const placement = anchor ? {
    position: 'fixed', inset: 'auto', margin: 0, width, maxHeight: height,
    left: Math.max(12, Math.min(window.innerWidth - width - 12, anchor.x)),
    top: Math.max(12, Math.min(window.innerHeight - height - 12, anchor.y)),
  } : undefined
  return <dialog ref={element} className={'dialog' + (className ? ' ' + className : '')} style={placement} aria-label={title} onCancel={event => { event.preventDefault(); close() }}
    onClick={event => { if (event.target === element.current) close() }}>
    <section className="stack">
      <div className="spread"><h2>{title}</h2><button aria-label="Close dialog" onClick={close}>Close</button></div>
      {children}
    </section>
  </dialog>
}
