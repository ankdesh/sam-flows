import React, { useEffect, useRef } from 'react'
import { NodeToolbar, Position } from '@xyflow/react'
import { stepAt, stepLabel } from './graph-model.js'
import { SchemaFields } from './inspector.jsx'

const RUNTIME_LABELS = { node: 'Node.js', native: 'Native', python: 'Python' }
const STATUS_LABELS = {
  ready: 'Queued',
  queued: 'Queued',
  active: 'Running…',
  succeeded: 'Success',
  failed: 'Failed',
  interrupted: 'Interrupted',
  cancelled: 'Cancelled',
}

/** Short quick-edit popup tethered to a clicked workflow step via React Flow NodeToolbar. */
export function StepPopup({
  stepId,
  isVisible,
  draft,
  catalog,
  change,
  errors,
  runStatus,
  executionCount = 0,
  onClose,
  onInspectDetails,
}) {
  const popupRef = useRef(null)
  const step = stepAt(draft, stepId)
  const contract = step ? catalog?.operations.find(item => item.id === step.operation) : null
  const executor = contract ? catalog?.executors.find(item => item.id === contract.executor) : null

  useEffect(() => {
    if (!isVisible) return
    const frame = requestAnimationFrame(() => {
      popupRef.current?.querySelector('input, select, textarea, button')?.focus()
    })
    return () => cancelAnimationFrame(frame)
  }, [isVisible, stepId])

  if (!step) return null

  const title = stepLabel(draft, step.id)
  const runtime = RUNTIME_LABELS[executor?.runtime] ?? 'Operation'
  const inputProps = Object.keys(contract?.inputs?.properties ?? {})
  const requiredInputs = new Set(contract?.inputs?.required ?? [])
  const outputProps = Object.keys(contract?.outputs?.properties ?? {})
  const isEntry = draft.workflow.entry === step.id

  return <NodeToolbar
    isVisible={isVisible}
    position={Position.Bottom}
    offset={10}
    align="center"
  >
    <section
      ref={popupRef}
      className="step-popup nopan nodrag"
      role="dialog"
      aria-label={`${title} quick inspector`}
      onClick={event => event.stopPropagation()}
      onDoubleClick={event => event.stopPropagation()}
      onKeyDown={event => {
        if (event.key === 'Escape') {
          event.stopPropagation()
          onClose()
        }
      }}
    >
      <header className="step-popup__header">
        <div className="step-popup__title-group">
          <p className="kicker">{runtime} · <code>{step.operation}</code></p>
          <h3>{title}</h3>
        </div>
        <button
          type="button"
          className="step-popup__close"
          aria-label="Close step popup"
          onClick={onClose}
        >
          ×
        </button>
      </header>

      <div className="step-popup__body stack">
        <section className="step-popup__section stack">
          <small className="step-popup__label">Hyperparameters</small>
          <SchemaFields
            schema={contract?.hyperparameters}
            values={step.hyperparameters}
            prefix={'step/' + step.id + '/parameters'}
            update={value => change(next => { stepAt(next, step.id).hyperparameters = value })}
            errors={errors}
          />
        </section>

        <dl className="step-popup__meta">
          {contract?.executor && <div><dt>Executor</dt><dd><code>{contract.executor}</code></dd></div>}
          {contract?.timeoutMs && <div><dt>Timeout</dt><dd>{contract.timeoutMs / 1000} s</dd></div>}
          {contract && <div><dt>Retry safe</dt><dd>{contract.retrySafe ? 'Yes' : 'No'}</dd></div>}
          {isEntry && <div><dt>Role</dt><dd>Entry step</dd></div>}
          {step.join && <div><dt>Join</dt><dd>{step.join.required.join(', ')}</dd></div>}
          {runStatus && <div>
            <dt>Run state</dt>
            <dd>{STATUS_LABELS[runStatus] ?? runStatus}{executionCount > 1 ? ` (${executionCount})` : ''}</dd>
          </div>}
        </dl>

        {(inputProps.length > 0 || outputProps.length > 0) && <div className="step-popup__io">
          {inputProps.length > 0 && <div className="step-popup__io-row">
            <small className="step-popup__label">Inputs</small>
            <div className="step-popup__chips">
              {inputProps.map(key => <code key={key} className="step-popup__chip">
                {key}{requiredInputs.has(key) ? '*' : ''}
              </code>)}
            </div>
          </div>}
          {outputProps.length > 0 && <div className="step-popup__io-row">
            <small className="step-popup__label">Outputs</small>
            <div className="step-popup__chips">
              {outputProps.map(key => <code key={key} className="step-popup__chip">{key}</code>)}
            </div>
          </div>}
        </div>}
      </div>

      <footer className="step-popup__footer">
        <button type="button" onClick={() => onInspectDetails(step.id)}>
          Inspect details
        </button>
      </footer>
    </section>
  </NodeToolbar>
}
