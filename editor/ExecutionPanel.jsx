import React, { useEffect, useRef, useState } from 'react'
import { Panel } from '@xyflow/react'
import { humanize } from './graph-model.js'
import { Field } from './inspector.jsx'
import { Overrides } from './panels.jsx'
import { isTerminalRunStatus } from './runner-state.js'

const objectSchema = {
  validate: value => value && typeof value === 'object' && !Array.isArray(value),
  message: 'Enter a JSON object.',
}

const RUN_BADGE_LABELS = {
  queued: 'Queued',
  running: 'Running…',
  succeeded: 'Success',
  failed: 'Failed',
  interrupted: 'Interrupted',
  cancelled: 'Cancelled',
  abandoned: 'Abandoned',
}

const RUN_BADGE_CLASSES = {
  succeeded: 'badge--success',
  failed: 'badge--error',
  interrupted: 'badge--warn',
  cancelled: 'badge--warn',
}

/** Bottom-center floating canvas bar for Resolve / Run workflow without leaving the Workflow inspector. */
export function ExecutionPanel({
  saved,
  catalog,
  diagnostics,
  runner,
  errors,
  onInspectRun,
  onFocusDiagnostic,
}) {
  const [popover, setPopover] = useState(null)
  const containerRef = useRef(null)
  const popoverRef = useRef(null)
  const toggleRef = useRef(null)

  const kind = saved?.workflow?.kind
  const isTemplate = kind === 'template'
  const {
    values, setValues, context, setContext, inputs, setInputs,
    currentRun, busy, failure, canInvoke, invoke, cancel,
  } = runner

  useEffect(() => {
    setPopover(null)
  }, [saved?.key, kind])

  useEffect(() => {
    if (!popover) return
    const handleOutside = event => {
      if (containerRef.current && !containerRef.current.contains(event.target)) {
        setPopover(null)
      }
    }
    document.addEventListener('pointerdown', handleOutside)
    return () => document.removeEventListener('pointerdown', handleOutside)
  }, [popover])

  useEffect(() => {
    if (!popover) return
    const frame = requestAnimationFrame(() => {
      popoverRef.current?.querySelector('input, select, textarea, button')?.focus()
    })
    return () => cancelAnimationFrame(frame)
  }, [popover])

  if (!saved) return null

  const inputSchema = saved.workflow.inputs ?? {}
  const inputProperties = Object.entries(inputSchema.properties ?? {})
  const requiredInputs = inputSchema.required ?? []
  const missingRequired = !isTemplate
    ? requiredInputs.filter(key => !Object.hasOwn(inputs ?? {}, key) || inputs[key] === '' || inputs[key] === undefined)
    : []
  const runActive = Boolean(currentRun && !isTerminalRunStatus(currentRun.status))

  const runPrimaryAction = async () => {
    if (!isTemplate && missingRequired.length > 0 && popover !== 'inputs') {
      setPopover('inputs')
      return
    }
    const outcome = await invoke()
    if (outcome) setPopover(null)
  }

  const updateInputProperty = (key, nextValue) => {
    const next = { ...(inputs ?? {}) }
    if (nextValue === undefined || nextValue === '') delete next[key]
    else Object.defineProperty(next, key, { value: nextValue, enumerable: true, configurable: true, writable: true })
    setInputs(next)
  }

  const closePopover = () => {
    setPopover(null)
    requestAnimationFrame(() => toggleRef.current?.focus())
  }

  return <Panel position="bottom-center" className="floating-runner nopan nodrag">
    <div
      ref={containerRef}
      className="floating-runner__shell"
      onKeyDown={event => {
        if (event.key === 'Escape' && popover) {
          event.stopPropagation()
          closePopover()
        }
      }}
    >
      {popover === 'options' && isTemplate && <section
        ref={popoverRef}
        className="floating-runner__popover stack"
        role="dialog"
        aria-label="Resolution options"
      >
        <div className="spread">
          <div>
            <p className="kicker">Resolution</p>
            <h3>Hyperparameter overrides &amp; context</h3>
          </div>
          <button type="button" className="floating-runner__close" aria-label="Close resolution options" onClick={closePopover}>×</button>
        </div>
        <Overrides saved={saved} catalog={catalog} values={values} setValues={setValues} errors={errors} />
        <Field name="Preparation context (JSON)" field="run/context" value={context} schema={objectSchema} change={setContext} errors={errors} />
        <div className="floating-runner__popover-actions">
          <button type="button" onClick={onInspectRun}>Open Resolve &amp; run</button>
          <button type="button" className="primary" disabled={!canInvoke} onClick={() => void runPrimaryAction()}>
            {busy ? 'Resolving…' : 'Resolve template'}
          </button>
        </div>
      </section>}

      {popover === 'inputs' && !isTemplate && <section
        ref={popoverRef}
        className="floating-runner__popover stack"
        role="dialog"
        aria-label="Workflow inputs"
      >
        <div className="spread">
          <div>
            <p className="kicker">Run</p>
            <h3>Workflow inputs</h3>
          </div>
          <button type="button" className="floating-runner__close" aria-label="Close workflow inputs" onClick={closePopover}>×</button>
        </div>
        {inputProperties.length > 0 ? <div className="stack">
          {inputProperties.map(([key, propSchema]) => <Field
            key={key}
            name={humanize(key)}
            field={`run/inputs/${key}`}
            value={inputs?.[key]}
            schema={{ ...propSchema, required: requiredInputs.includes(key) }}
            errors={errors}
            change={val => updateInputProperty(key, val)}
          />)}
          {inputSchema.additionalProperties !== false && <details className="panel-group">
            <summary>Raw JSON</summary>
            <Field name="Workflow inputs (JSON)" field="run/inputs" value={inputs} schema={objectSchema} change={setInputs} errors={errors} />
          </details>}
        </div> : <Field name="Workflow inputs (JSON)" field="run/inputs" value={inputs} schema={objectSchema} change={setInputs} errors={errors} />}
        <div className="floating-runner__popover-actions">
          <button type="button" onClick={onInspectRun}>Open Resolve &amp; run</button>
          <button type="button" className="primary" disabled={!canInvoke} onClick={() => void invoke().then(ok => ok && setPopover(null))}>
            {busy ? 'Starting…' : 'Run workflow'}
          </button>
        </div>
      </section>}

      {failure && <div className="floating-runner__error" role="alert">{failure}</div>}

      <div className="floating-runner__bar" role="region" aria-label="Workflow execution controls">
        <span className="floating-runner__kind">
          {isTemplate ? 'Template' : 'Resolved'}
        </span>

        {currentRun && <span className={`badge ${RUN_BADGE_CLASSES[currentRun.status] ?? ''}`} aria-live="polite">
          {RUN_BADGE_LABELS[currentRun.status] ?? currentRun.status}
        </span>}

        {diagnostics.length > 0 && <button
          type="button"
          className="status-pill status-pill--warn"
          onClick={onFocusDiagnostic}
          title="Review workflow issues before saving"
        >
          {diagnostics.length} to review
        </button>}

        {isTemplate ? <>
          <button
            ref={toggleRef}
            type="button"
            aria-expanded={popover === 'options'}
            onClick={() => setPopover(current => current === 'options' ? null : 'options')}
          >
            Options
          </button>
          <button
            type="button"
            className="primary"
            disabled={!canInvoke}
            onClick={() => void runPrimaryAction()}
          >
            {busy ? 'Resolving…' : 'Resolve'}
          </button>
        </> : runActive ? <>
          <button type="button" onClick={() => void cancel()}>Cancel</button>
          <button type="button" className="primary" onClick={onInspectRun}>Progress</button>
        </> : <>
          <button
            ref={toggleRef}
            type="button"
            aria-expanded={popover === 'inputs'}
            onClick={() => setPopover(current => current === 'inputs' ? null : 'inputs')}
          >
            Inputs{missingRequired.length > 0 && <span className="floating-runner__dot" aria-label="Required inputs missing" />}
          </button>
          <button
            type="button"
            className="primary"
            disabled={!canInvoke}
            onClick={() => void runPrimaryAction()}
          >
            {busy ? 'Starting…' : 'Run workflow'}
          </button>
          {currentRun && <button type="button" onClick={onInspectRun}>Outputs</button>}
        </>}
      </div>
    </div>
  </Panel>
}
