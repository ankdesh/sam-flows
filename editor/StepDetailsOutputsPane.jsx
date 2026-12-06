import React, { useEffect, useState } from 'react'
import { ContractSchemaList } from './ContractSchemaList.jsx'
import { addTransition, removeTransition, reviewEdge, stepLabel, transitionPill } from './graph-model.js'
import { TransitionFields } from './inspector.jsx'

const COPY_RESET_MS = 1600

/** Right pane of StepDetailsModal: output contract, outgoing transitions, and live run step executions. */
export function StepDetailsOutputsPane({
  draft,
  step,
  contract,
  catalog,
  outgoing,
  loops,
  diagnostics,
  errors,
  change,
  stepExecutions,
  selectedExecutionId,
  onSelectExecutionId,
  runEvents,
  onSelectStep,
}) {
  const defaultTarget = draft.workflow.workflow.find(item => item.id !== step.id)?.id ?? step.id
  const [targetId, setTargetId] = useState(defaultTarget)
  const [copiedOutput, setCopiedOutput] = useState(false)

  useEffect(() => {
    setTargetId(draft.workflow.workflow.find(item => item.id !== step.id)?.id ?? step.id)
  }, [step.id, draft.workflow.workflow.length])

  const edgeIssues = new Set(diagnostics.map(item => item.target))
  const selectedExecution = stepExecutions.find(item => item.id === selectedExecutionId) ?? stepExecutions.at(-1) ?? null
  const matchingEvents = selectedExecution
    ? runEvents.filter(event => event.executionId === selectedExecution.id || (!event.executionId && event.stepId === step.id))
    : []

  const copyOutputs = async () => {
    if (!selectedExecution) return
    try {
      await navigator.clipboard?.writeText(JSON.stringify(selectedExecution.outputs ?? null, null, 2))
      setCopiedOutput(true)
      window.setTimeout(() => setCopiedOutput(false), COPY_RESET_MS)
    } catch {
      /* Clipboard write can fail in restricted browser contexts. */
    }
  }

  return <section className="step-details__pane stack" aria-label="Outputs and downstream">
    <header className="step-details__pane-header">
      <div>
        <p className="kicker">Downstream &amp; results</p>
        <h2>Outputs &amp; downstream</h2>
      </div>
      <span className="badge">{outgoing.length} outgoing</span>
    </header>

    <section className="step-details__section stack">
      <h3>Output contract</h3>
      <ContractSchemaList schema={contract?.outputs} pointers emptyText="No outputs declared." />
    </section>

    <section className="step-details__section stack">
      <h3>Outgoing transitions</h3>
      {outgoing.length > 0 ? outgoing.map(({ id, index, route }) => {
        const hasProblem = edgeIssues.has(id)
        const needsReview = draft.review?.includes(id)
        const pill = transitionPill(route, { isLoop: loops.has(id), hasProblem }) ?? { icon: '→', text: 'always', tone: 'neutral' }
        const linkCount = Object.keys(route.inputs ?? {}).length
        return <article key={id} className="inset stack">
          <div className="step-details__route-head">
            <button
              type="button"
              className="step-details__step-jump"
              title={`Inspect ${stepLabel(draft, route.to)}`}
              onClick={() => onSelectStep(route.to)}
            >
              → {stepLabel(draft, route.to)}
            </button>
            <div className="step-details__badges">
              <span className={`edge-pill edge-pill--${pill.tone}`}>
                <span aria-hidden="true">{pill.icon}</span>
                <span>{pill.text}</span>
              </span>
              <button
                type="button"
                className="schema-list__copy"
                aria-label={`Remove transition to ${stepLabel(draft, route.to)}`}
                onClick={() => change(next => removeTransition(next, id))}
              >
                Remove
              </button>
            </div>
          </div>
          <details className="panel-group" open={hasProblem || needsReview || outgoing.length === 1}>
            <summary>Route {index + 1} · {linkCount} data {linkCount === 1 ? 'link' : 'links'}</summary>
            <TransitionFields
              draft={draft}
              edgeId={id}
              catalog={catalog}
              change={change}
              errors={errors}
              diagnostics={diagnostics}
              review={needsReview ? () => change(next => reviewEdge(next, id, false)) : undefined}
              showHeader={false}
            />
          </details>
        </article>
      }) : <p className="muted">No outgoing transitions from this step.</p>}

      {draft.workflow.workflow.length > 0 && <div className="step-details__add-route">
        <label className="field">
          <span>Connect to step</span>
          <select value={targetId} onChange={event => setTargetId(event.target.value)}>
            {draft.workflow.workflow.map(candidate => <option key={candidate.id} value={candidate.id}>
              {stepLabel(draft, candidate.id)}
            </option>)}
          </select>
        </label>
        <button
          type="button"
          disabled={!targetId}
          onClick={() => change(next => { addTransition(next, step.id, targetId) })}
        >
          Add transition
        </button>
      </div>}
    </section>

    <section className="step-details__section stack">
      <h3>Step executions &amp; outputs</h3>
      {stepExecutions.length > 0 ? <>
        {stepExecutions.length > 1 && <div className="execution-list" aria-label="Step executions">
          {stepExecutions.map((item, idx) => <button
            key={item.id}
            type="button"
            aria-pressed={selectedExecution?.id === item.id}
            onClick={() => onSelectExecutionId(item.id)}
          >
            <span>Execution {idx + 1}</span>
            <span>{item.status}</span>
          </button>)}
        </div>}
        {selectedExecution && <div className="stack">
          <dl className="contract">
            <div><dt>Status</dt><dd><span className="badge">{selectedExecution.status}</span></dd></div>
            <div><dt>Attempts</dt><dd>{selectedExecution.attempts?.length ?? 0}</dd></div>
            {selectedExecution.executorId && <div><dt>Executor</dt><dd><code>{selectedExecution.executorId}</code></dd></div>}
            {selectedExecution.executorDigest && <div>
              <dt>Executor digest</dt>
              <dd title={selectedExecution.executorDigest}><code>{selectedExecution.executorDigest.slice(0, 19)}…</code></dd>
            </div>}
          </dl>
          <div className="code-viewer">
            <div className="code-viewer__bar">
              <small className="muted">Step execution outputs</small>
              <button type="button" className="schema-list__copy" onClick={() => void copyOutputs()}>
                {copiedOutput ? 'Copied' : 'Copy'}
              </button>
            </div>
            <pre className="code-viewer__pre">{JSON.stringify(selectedExecution.outputs ?? null, null, 2)}</pre>
          </div>
          {matchingEvents.length > 0 && <details className="panel-group">
            <summary>Execution events ({matchingEvents.length})</summary>
            <ol className="step-details__events">
              {matchingEvents.map(event => <li key={event.id}>
                <code>{event.type}</code>
                {event.error?.message && <span className="error"> · {event.error.message}</span>}
              </li>)}
            </ol>
          </details>}
        </div>}
      </> : <p className="muted">
        No step executions yet. Resolve and run the workflow to inspect live inputs, attempts, and outputs.
      </p>}
    </section>
  </section>
}
