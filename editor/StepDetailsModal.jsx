import React, { useEffect, useId, useMemo, useRef, useState } from 'react'
import { api } from './api.js'
import { backEdges, incomingTransitions, outgoingTransitions, stepAt, stepLabel } from './graph-model.js'
import { StepDetailsConfigPane } from './StepDetailsConfigPane.jsx'
import { StepDetailsInputsPane } from './StepDetailsInputsPane.jsx'
import { StepDetailsOutputsPane } from './StepDetailsOutputsPane.jsx'

const RUNTIME_LABELS = { node: 'Node.js', python: 'Python', native: 'Native' }
const STATUS_LABELS = {
  ready: 'Queued',
  queued: 'Queued',
  active: 'Running…',
  succeeded: 'Success',
  failed: 'Failed',
  interrupted: 'Interrupted',
  cancelled: 'Cancelled',
}
const PANE_TABS = [
  { id: 'inputs', label: 'Inputs' },
  { id: 'config', label: 'Config & operation' },
  { id: 'outputs', label: 'Outputs & run' },
]

function isPointerOutsideDialog(event, dialog) {
  const rect = dialog.getBoundingClientRect()
  return event.clientX < rect.left || event.clientX > rect.right || event.clientY < rect.top || event.clientY > rect.bottom
}

/** Three-pane modal dialog for inspecting and editing a workflow step, its operation, and its executor. */
export function StepDetailsModal({
  saved,
  draft,
  catalog,
  stepId,
  diagnostics,
  errors,
  change,
  runner,
  undo,
  canUndo,
  canRedo,
  pending,
  onSelectStep,
  onClose,
}) {
  const titleId = useId()
  const dialogRef = useRef(null)
  const pressedOutsideRef = useRef(false)
  const operationCacheRef = useRef(new Map())

  const [configTab, setConfigTab] = useState('config')
  const [mobilePane, setMobilePane] = useState('config')
  const [selectedExecutionId, setSelectedExecutionId] = useState('')
  const [detailState, setDetailState] = useState({ key: '', loading: false, data: null, error: '' })

  const step = stepAt(draft, stepId)
  const contract = step ? catalog?.operations.find(item => item.id === step.operation) ?? null : null
  const executor = contract ? catalog?.executors.find(item => item.id === contract.executor) ?? null : null

  const loops = useMemo(() => backEdges(draft.workflow), [draft.workflow])
  const incoming = useMemo(() => (step ? incomingTransitions(draft, step.id) : []), [draft, step?.id])
  const outgoing = useMemo(() => (step ? outgoingTransitions(draft, step.id) : []), [draft, step?.id])
  const stepDiagnostics = useMemo(() => {
    if (!step) return []
    const incomingIds = new Set(incoming.map(item => item.id))
    return diagnostics.filter(
      item => item.target === step.id || item.target.startsWith(step.id + ':') || incomingIds.has(item.target),
    )
  }, [diagnostics, incoming, step])

  const stepExecutions = useMemo(
    () => (step ? (runner?.currentRun?.executions ?? []).filter(item => item.stepId === step.id) : []),
    [runner?.currentRun?.executions, step?.id],
  )
  const activeExecution = stepExecutions.find(item => item.id === selectedExecutionId) ?? stepExecutions.at(-1) ?? null

  useEffect(() => {
    const dialog = dialogRef.current
    if (!dialog) return
    if (!dialog.open) dialog.showModal()
    return () => {
      if (dialog.open) dialog.close()
    }
  }, [])

  useEffect(() => {
    if (!step) onClose()
  }, [step, onClose])

  useEffect(() => {
    if (!stepExecutions.length) {
      setSelectedExecutionId('')
      return
    }
    if (!stepExecutions.some(item => item.id === selectedExecutionId)) {
      setSelectedExecutionId(stepExecutions.at(-1).id)
    }
  }, [stepId, stepExecutions, selectedExecutionId])

  const application = draft.workflow.application
  const operationId = step?.operation ?? ''
  const cacheKey = `${application ?? ''}::${operationId}`

  useEffect(() => {
    if (!operationId) return
    const cached = operationCacheRef.current.get(cacheKey)
    if (cached) {
      setDetailState({ key: cacheKey, loading: false, data: cached, error: '' })
      return
    }
    let active = true
    setDetailState({ key: cacheKey, loading: true, data: null, error: '' })
    api.operationDetails(operationId, application)
      .then(data => {
        operationCacheRef.current.set(cacheKey, data)
        if (active) setDetailState({ key: cacheKey, loading: false, data, error: '' })
      })
      .catch(error => {
        if (active) setDetailState({ key: cacheKey, loading: false, data: null, error: error.message })
      })
    return () => { active = false }
  }, [cacheKey, operationId, application])

  const requestClose = () => {
    const activeElement = document.activeElement
    if (activeElement instanceof HTMLElement && dialogRef.current?.contains(activeElement)) {
      activeElement.blur()
    }
    onClose()
  }

  if (!step) return null

  const title = stepLabel(draft, step.id)
  const runtime = RUNTIME_LABELS[executor?.runtime] ?? 'Operation'
  const runStatus = runner?.stepStatuses?.[step.id]
  const executionCount = runner?.stepExecutionCounts?.[step.id] ?? 0
  const scopeBadge = application ? `App · ${application}` : 'Shared catalog'

  return <dialog
    ref={dialogRef}
    className="dialog step-details-dialog"
    closedby="any"
    aria-labelledby={titleId}
    onCancel={event => {
      event.preventDefault()
      requestClose()
    }}
    onClose={() => {
      onClose()
    }}
    onPointerDown={event => {
      if ('closedBy' in HTMLDialogElement.prototype) return
      pressedOutsideRef.current = isPointerOutsideDialog(event, dialogRef.current)
    }}
    onPointerUp={event => {
      if ('closedBy' in HTMLDialogElement.prototype) return
      if (pressedOutsideRef.current && isPointerOutsideDialog(event, dialogRef.current)) {
        requestClose()
      }
      pressedOutsideRef.current = false
    }}
  >
    <header className="step-details__header">
      <div className="step-details__title-group">
        <p className="kicker">{runtime} · <code>{step.operation}</code> · {scopeBadge}</p>
        <div className="step-details__title-row">
          <h1 id={titleId}>{title}</h1>
          <code className="step-details__id">{step.id}</code>
          {draft.workflow.entry === step.id && <span className="badge">Entry step</span>}
          {runStatus && <span className="badge">
            {STATUS_LABELS[runStatus] ?? runStatus}{executionCount > 1 ? ` (${executionCount})` : ''}
          </span>}
          {stepDiagnostics.length > 0 && <button
            type="button"
            className="status-pill status-pill--warn"
            onClick={() => {
              setMobilePane('config')
              setConfigTab('config')
            }}
          >
            {stepDiagnostics.length} to review
          </button>}
        </div>
      </div>
      <button
        type="button"
        className="step-popup__close"
        aria-label="Close step details"
        onClick={requestClose}
      >
        ×
      </button>
    </header>

    <div className="step-details__pane-tabs" role="tablist" aria-label="Step detail panes">
      {PANE_TABS.map(tab => <button
        key={tab.id}
        type="button"
        role="tab"
        aria-selected={mobilePane === tab.id}
        onClick={() => setMobilePane(tab.id)}
      >
        {tab.label}
      </button>)}
    </div>

    <div className="step-details__body">
      <div className="step-details__slot" data-active={mobilePane === 'inputs'}>
        <StepDetailsInputsPane
          key={step.id}
          draft={draft}
          step={step}
          contract={contract}
          catalog={catalog}
          incoming={incoming}
          loops={loops}
          diagnostics={diagnostics}
          errors={errors}
          change={change}
          execution={activeExecution}
          onSelectStep={onSelectStep}
        />
      </div>
      <div className="step-details__slot" data-active={mobilePane === 'config'}>
        <StepDetailsConfigPane
          key={step.id}
          savedKey={saved?.key}
          draft={draft}
          step={step}
          contract={contract}
          executor={executor}
          stepDiagnostics={stepDiagnostics}
          errors={errors}
          change={change}
          runner={runner}
          detailState={detailState}
          activeTab={configTab}
          onTabChange={setConfigTab}
        />
      </div>
      <div className="step-details__slot" data-active={mobilePane === 'outputs'}>
        <StepDetailsOutputsPane
          key={step.id}
          draft={draft}
          step={step}
          contract={contract}
          catalog={catalog}
          outgoing={outgoing}
          loops={loops}
          diagnostics={diagnostics}
          errors={errors}
          change={change}
          stepExecutions={stepExecutions}
          selectedExecutionId={activeExecution?.id ?? ''}
          onSelectExecutionId={setSelectedExecutionId}
          runEvents={runner?.result?.events ?? []}
          onSelectStep={onSelectStep}
        />
      </div>
    </div>

    <footer className="step-details__footer">
      <span className="draft-status" aria-live="polite">
        {pending ? 'Updating draft…' : saved?.dirty ? 'Unsaved draft' : 'Saved'}
      </span>
      <div className="actions">
        <button type="button" disabled={!canUndo} onClick={() => undo(false)}>Undo</button>
        <button type="button" disabled={!canRedo} onClick={() => undo(true)}>Redo</button>
        <button type="button" className="primary" onClick={requestClose}>Done</button>
      </div>
    </footer>
  </dialog>
}
