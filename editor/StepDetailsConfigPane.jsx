import React, { useEffect, useState } from 'react'
import { api } from './api.js'
import { humanize, labelKey, operationLimit, setOperationLimit, stepAt, stepLabel } from './graph-model.js'
import { Derived, Field, SchemaFields } from './inspector.jsx'

const COPY_RESET_MS = 1600
const RUNTIME_LABELS = { node: 'Node.js', python: 'Python', native: 'Native' }
const CONFIG_TABS = [
  { id: 'config', label: 'Step configuration' },
  { id: 'operation', label: 'Operation manifest & assets' },
  { id: 'executor', label: 'Executor & source' },
]

function FileViewer({ files = [], emptyText }) {
  const [selectedName, setSelectedName] = useState('')
  const [copied, setCopied] = useState('')

  useEffect(() => {
    if (!files.length) {
      setSelectedName('')
      return
    }
    if (!files.some(file => file.name === selectedName)) {
      setSelectedName(files[0].name)
    }
  }, [files, selectedName])

  if (!files.length) return <p className="muted">{emptyText}</p>

  const active = files.find(file => file.name === selectedName) ?? files[0]
  const copyContent = async () => {
    if (!active?.content) return
    try {
      await navigator.clipboard?.writeText(active.content)
      setCopied(active.name)
      window.setTimeout(() => setCopied(current => (current === active.name ? '' : current)), COPY_RESET_MS)
    } catch {
      /* Clipboard write can fail in restricted browser contexts. */
    }
  }

  return <div className="stack">
    <div className="file-tabs" role="tablist" aria-label="Read-only files">
      {files.map(file => <button
        key={file.name}
        type="button"
        role="tab"
        aria-selected={file.name === active.name}
        onClick={() => setSelectedName(file.name)}
      >
        <code>{file.name}</code>
      </button>)}
    </div>
    <div className="code-viewer">
      <div className="code-viewer__bar">
        <small className="muted">
          {active.name} · {active.size.toLocaleString()} B
          {active.truncated ? ' · truncated' : ''}
        </small>
        {active.content !== undefined && <button type="button" className="schema-list__copy" onClick={() => void copyContent()}>
          {copied === active.name ? 'Copied' : 'Copy'}
        </button>}
      </div>
      {active.binary
        ? <p className="muted">Binary file ({active.size.toLocaleString()} B). Source files are listed beside it when present.</p>
        : <pre className="code-viewer__pre">{active.content ?? ''}</pre>}
    </div>
  </div>
}

function ResolvedProgramViewer({ savedKey, stepId, paramKey, reference }) {
  const [state, setState] = useState({ status: 'idle', data: null, error: '' })

  const load = () => {
    if (!savedKey || state.status === 'loading' || state.status === 'ready') return
    setState({ status: 'loading', data: null, error: '' })
    api.stepProgram(savedKey, stepId, paramKey)
      .then(data => setState({ status: 'ready', data, error: '' }))
      .catch(error => setState({ status: 'error', data: null, error: error.message }))
  }

  return <details
    className="panel-group"
    onToggle={event => {
      if (event.currentTarget.open) load()
    }}
  >
    <summary>Resolved Python program · <code>{reference.path}</code></summary>
    <div className="stack">
      <small className="muted">Digest: <code>{reference.digest}</code></small>
      {state.status === 'loading' && <p className="muted">Loading Python program…</p>}
      {state.status === 'error' && <p role="alert" className="error">{state.error}</p>}
      {state.status === 'ready' && <>
        <span className={`badge ${state.data.verified ? 'badge--success' : 'badge--warn'}`}>
          {state.data.verified ? 'Digest verified' : 'Digest mismatch'}
        </span>
        <pre className="code-viewer__pre">{state.data.content}</pre>
      </>}
    </div>
  </details>
}

/** Center pane of StepDetailsModal: step editing, operation contract/assets, and executor source inspection. */
export function StepDetailsConfigPane({
  savedKey,
  draft,
  step,
  contract,
  executor,
  stepDiagnostics,
  errors,
  change,
  runner,
  detailState,
  activeTab,
  onTabChange,
}) {
  const isEntry = draft.workflow.entry === step.id
  const currentLimit = operationLimit(draft.workflow, step.operation)
  const queuedOverrides = runner?.values?.[step.id]
  const hasQueuedOverrides = Boolean(queuedOverrides && Object.keys(queuedOverrides).length > 0)
  const hasDerived = Object.keys(contract?.derivedParameters?.properties ?? {}).length > 0 ||
    Object.keys(step.derivedParameters ?? {}).length > 0
  const resolvedPrograms = draft.workflow.kind === 'resolved'
    ? Object.entries(step.derivedParameters ?? {}).filter(([, value]) =>
      value && typeof value === 'object' && !Array.isArray(value) && value.kind === 'python-program')
    : []

  const moveTab = nextIndex => {
    const target = CONFIG_TABS[nextIndex]
    if (!target) return
    onTabChange(target.id)
    document.getElementById('step-details-tab-' + target.id)?.focus()
  }

  const operationMeta = detailState.data?.operation ?? contract
  const executorMeta = detailState.data?.executor ?? executor
  const scopeLabel = detailState.data
    ? (detailState.data.scope === 'application' ? `Application · ${detailState.data.application}` : 'Shared catalog')
    : (draft.workflow.application ? 'Combined catalog' : 'Shared catalog')

  return <section className="step-details__pane step-details__pane--center stack" aria-label="Step configuration and contracts">
    <div
      className="tabs"
      role="tablist"
      aria-label="Step detail sections"
      onKeyDown={event => {
        if (!['ArrowLeft', 'ArrowRight', 'Home', 'End'].includes(event.key)) return
        event.preventDefault()
        const index = CONFIG_TABS.findIndex(item => item.id === activeTab)
        if (event.key === 'Home') return moveTab(0)
        if (event.key === 'End') return moveTab(CONFIG_TABS.length - 1)
        const delta = event.key === 'ArrowRight' ? 1 : -1
        moveTab((index + delta + CONFIG_TABS.length) % CONFIG_TABS.length)
      }}
    >
      {CONFIG_TABS.map(tab => {
        const selected = activeTab === tab.id
        return <button
          key={tab.id}
          id={'step-details-tab-' + tab.id}
          type="button"
          role="tab"
          aria-selected={selected}
          tabIndex={selected ? 0 : -1}
          autoFocus={tab.id === 'config'}
          onClick={() => onTabChange(tab.id)}
        >
          {tab.label}
        </button>
      })}
    </div>

    <div
      role="tabpanel"
      aria-labelledby="step-details-tab-config"
      hidden={activeTab !== 'config'}
      className="stack"
    >
      {!contract && <p role="alert" className="error">
        Operation <code>{step.operation}</code> is missing from the combined catalog.
      </p>}

      {stepDiagnostics.length > 0 && <section className="inset stack" aria-label="Step diagnostics">
        <h3>Review issues</h3>
        {stepDiagnostics.map((item, index) => <p key={item.target + ':' + index} className="error">
          <code>{item.target}</code> · {item.message}
        </p>)}
      </section>}

      <section className="step-details__section stack">
        <h3>Identity &amp; execution role</h3>
        <Field
          name="Step name"
          field={'step/' + step.id + '/label'}
          value={stepLabel(draft, step.id)}
          schema={{
            type: 'string',
            required: true,
            nonempty: true,
            validate: value => {
              const trimmed = value.trim()
              if (!trimmed || trimmed.length > 80 || /[\x00-\x1f\x7f]/.test(trimmed)) return false
              return !draft.workflow.workflow.some(
                other => other.id !== step.id && labelKey(stepLabel(draft, other.id)) === labelKey(trimmed),
              )
            },
            message: 'Enter a unique step name of 1 to 80 characters.',
          }}
          change={value => change(next => {
            next.layout[step.id] = { ...next.layout[step.id], label: value.trim() }
          })}
          errors={errors}
        />
        <dl className="contract">
          <div><dt>Step ID</dt><dd><code>{step.id}</code></dd></div>
          <div><dt>Operation ID</dt><dd><code>{step.operation}</code></dd></div>
          <div>
            <dt>Entry step</dt>
            <dd>
              {isEntry
                ? <span className="badge">Active entry</span>
                : <button
                    type="button"
                    disabled={Boolean(step.join)}
                    onClick={() => change(next => { next.workflow.entry = step.id })}
                  >
                    Set as entry
                  </button>}
            </dd>
          </div>
        </dl>
        <div className="stack">
          <Field
            name="Per-operation execution limit"
            field={'workflow/limit/' + step.operation}
            value={currentLimit}
            schema={{
              type: 'integer',
              description: 'Default is 1000 per run. Enter -1 for unlimited or clear to use the default.',
              validate: value => value === undefined || value === -1 || value > 0,
              message: 'Enter a positive integer, -1 for unlimited, or clear the field.',
            }}
            change={value => change(next => { setOperationLimit(next.workflow, step.operation, value) })}
            errors={errors}
          />
          {currentLimit !== undefined && <div>
            <button
              type="button"
              onClick={() => {
                errors.set('workflow/limit/' + step.operation, null)
                change(next => { setOperationLimit(next.workflow, step.operation, undefined) })
              }}
            >
              Reset limit to default (1000)
            </button>
          </div>}
        </div>
      </section>

      <section className="step-details__section stack">
        <h3>Hyperparameters</h3>
        <SchemaFields
          schema={contract?.hyperparameters}
          values={step.hyperparameters}
          prefix={'step/' + step.id + '/parameters'}
          update={value => change(next => { stepAt(next, step.id).hyperparameters = value })}
          errors={errors}
        />
        {draft.workflow.kind === 'template' && hasQueuedOverrides && <p className="muted">
          Queued resolution overrides for this step: <code>{JSON.stringify(queuedOverrides)}</code>
        </p>}
      </section>

      {hasDerived && <section className="step-details__section stack">
        <Derived step={step} kind={draft.workflow.kind} contract={contract} change={change} errors={errors} />
        {resolvedPrograms.map(([paramKey, ref]) => <ResolvedProgramViewer
          key={paramKey}
          savedKey={savedKey}
          stepId={step.id}
          paramKey={paramKey}
          reference={ref}
        />)}
      </section>}
    </div>

    <div
      role="tabpanel"
      aria-labelledby="step-details-tab-operation"
      hidden={activeTab !== 'operation'}
      className="stack"
    >
      <dl className="contract">
        <div><dt>Operation ID</dt><dd><code>{step.operation}</code></dd></div>
        <div><dt>Catalog scope</dt><dd>{scopeLabel}</dd></div>
        <div>
          <dt>Executor</dt>
          <dd>
            <code>{operationMeta?.executor ?? 'Unknown'}</code>{' '}
            {operationMeta?.executor && <button type="button" className="schema-list__copy" onClick={() => onTabChange('executor')}>
              Inspect
            </button>}
          </dd>
        </div>
        {operationMeta?.timeoutMs && <div><dt>Timeout</dt><dd>{operationMeta.timeoutMs / 1000} s</dd></div>}
        {operationMeta && <div><dt>Retry safe</dt><dd>{operationMeta.retrySafe ? 'Yes' : 'No'}</dd></div>}
      </dl>

      {detailState.loading && <p className="muted">Loading operation manifest and assets…</p>}
      {detailState.error && <p role="alert" className="error">{detailState.error}</p>}
      {detailState.data && <section className="step-details__section stack">
        <h3>Operation folder files</h3>
        <FileViewer files={detailState.data.operationFiles} emptyText="No operation files available." />
      </section>}

      {operationMeta && ['hyperparameters', 'inputs', 'outputs', 'derivedParameters'].map(field => <details key={field} className="panel-group">
        <summary>Schema · {humanize(field)}</summary>
        <pre className="code-viewer__pre">{JSON.stringify(operationMeta[field], null, 2)}</pre>
      </details>)}
    </div>

    <div
      role="tabpanel"
      aria-labelledby="step-details-tab-executor"
      hidden={activeTab !== 'executor'}
      className="stack"
    >
      {executorMeta ? <dl className="contract">
        <div><dt>Executor ID</dt><dd><code>{executorMeta.id}</code></dd></div>
        <div><dt>Runtime</dt><dd>{RUNTIME_LABELS[executorMeta.runtime] ?? executorMeta.runtime}</dd></div>
        <div><dt>Entry</dt><dd><code>{executorMeta.entry}</code></dd></div>
        <div><dt>Model access</dt><dd>{executorMeta.model ? 'Yes' : 'No'}</dd></div>
        {executorMeta.programVerifier && <div><dt>Program verifier</dt><dd><code>{executorMeta.programVerifier}</code></dd></div>}
        {executorMeta.arguments?.length > 0 && <div><dt>CLI arguments</dt><dd><code>{executorMeta.arguments.join(', ')}</code></dd></div>}
        {executorMeta.files?.length > 0 && <div><dt>Declared files</dt><dd><code>{executorMeta.files.join(', ')}</code></dd></div>}
      </dl> : <p className="muted">No executor metadata available for this operation.</p>}

      {detailState.loading && <p className="muted">Loading executor manifest and source files…</p>}
      {detailState.error && <p role="alert" className="error">{detailState.error}</p>}
      {detailState.data && <section className="step-details__section stack">
        <h3>Executor files</h3>
        <FileViewer files={detailState.data.executorFiles} emptyText="No executor files available." />
      </section>}
    </div>
  </section>
}
