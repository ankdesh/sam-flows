import React from 'react'
import { ContractSchemaList } from './ContractSchemaList.jsx'
import { reviewEdge, stepAt, stepLabel, transitionPill } from './graph-model.js'
import { BindingFields, Field, TransitionFields } from './inspector.jsx'

const STEP_ID_KEY_PATTERN = /^[a-zA-Z][a-zA-Z0-9_.-]{0,79}$/
const hasOwn = (object, key) => Object.hasOwn(object ?? {}, key)

/** Left pane of StepDetailsModal: operation input contract, entry bindings, incoming transitions, join rule, and live inputs. */
export function StepDetailsInputsPane({
  draft,
  step,
  contract,
  catalog,
  incoming,
  loops,
  diagnostics,
  errors,
  change,
  execution,
  onSelectStep,
}) {
  const isEntry = draft.workflow.entry === step.id
  const inputProps = Object.keys(contract?.inputs?.properties ?? {})
  const requiredInputs = contract?.inputs?.required ?? []
  const boundKeys = new Set(
    isEntry
      ? Object.keys(step.inputs ?? {})
      : incoming.flatMap(item => Object.keys(item.route.inputs ?? {})),
  )
  const edgeIssues = new Set(diagnostics.map(item => item.target))
  const canEnableJoin = !isEntry && (Boolean(step.join) || inputProps.length >= 2)
  const joinKeys = [...new Set([...inputProps, ...(step.join?.required ?? [])])]

  const updateEntryInput = (key, binding) => change(next => {
    const target = stepAt(next, step.id)
    const inputs = Object.fromEntries(Object.entries(target.inputs ?? {}).filter(([name]) => name !== key))
    if (binding) Object.defineProperty(inputs, key, { value: binding, enumerable: true })
    target.inputs = inputs
  })

  const toggleJoin = enabled => change(next => {
    const target = stepAt(next, step.id)
    if (enabled) {
      const defaults = requiredInputs.length >= 2 ? [...requiredInputs] : inputProps.slice(0, Math.max(2, inputProps.length))
      target.join = { required: defaults }
    } else {
      delete target.join
      for (const source of next.workflow.workflow) {
        for (const route of source.transitions ?? []) {
          if (route.to === step.id) delete route.joinKey
        }
      }
    }
  })

  const toggleJoinField = (fieldKey, checked) => {
    const current = step.join?.required ?? []
    const nextRequired = checked ? [...new Set([...current, fieldKey])] : current.filter(item => item !== fieldKey)
    if (nextRequired.length < 2) {
      errors.set('step/' + step.id + '/join', {
        text: JSON.stringify(current),
        message: 'Join requires at least 2 required input names.',
      })
      return
    }
    errors.set('step/' + step.id + '/join', null)
    change(next => {
      stepAt(next, step.id).join = { required: nextRequired }
    })
  }

  return <section className="step-details__pane stack" aria-label="Inputs and upstream">
    <header className="step-details__pane-header">
      <div>
        <p className="kicker">Upstream &amp; data links</p>
        <h2>Inputs &amp; upstream</h2>
      </div>
      <span className="badge">{isEntry ? 'Entry step' : `${incoming.length} incoming`}</span>
    </header>

    {isEntry && <section className="step-details__section stack">
      <h3>Entry step bindings</h3>
      {inputProps.length > 0 ? inputProps.map(key => <BindingFields
        key={key}
        name={key}
        binding={hasOwn(step.inputs, key) ? step.inputs[key] : undefined}
        schema={contract.inputs.properties[key]}
        required={requiredInputs.includes(key)}
        choices={['workflowInput', 'value']}
        sources={{ workflowInput: draft.workflow.inputs }}
        errors={errors}
        prefix={'step/' + step.id + '/input/' + key}
        update={binding => updateEntryInput(key, binding)}
      />) : <p className="muted">This operation declares no input properties.</p>}
      {contract?.inputs?.additionalProperties !== false && <Field
        name="Entry bindings (JSON)"
        field={'step/' + step.id + '/entry-bindings'}
        value={step.inputs ?? {}}
        change={value => change(next => { stepAt(next, step.id).inputs = value })}
        errors={errors}
      />}
    </section>}

    {!isEntry && <section className="step-details__section stack">
      <h3>Incoming transitions</h3>
      {incoming.length > 0 ? incoming.map(({ id, source, index, route }) => {
        const hasProblem = edgeIssues.has(id)
        const needsReview = draft.review?.includes(id)
        const pill = transitionPill(route, { isLoop: loops.has(id), hasProblem }) ?? { icon: '→', text: 'always', tone: 'neutral' }
        const linkCount = Object.keys(route.inputs ?? {}).length
        return <article key={id} className="inset stack">
          <div className="step-details__route-head">
            <button
              type="button"
              className="step-details__step-jump"
              title={`Inspect ${stepLabel(draft, source)}`}
              onClick={() => onSelectStep(source)}
            >
              ← {stepLabel(draft, source)}
            </button>
            <div className="step-details__badges">
              <span className={`edge-pill edge-pill--${pill.tone}`}>
                <span aria-hidden="true">{pill.icon}</span>
                <span>{pill.text}</span>
              </span>
              {needsReview && <span className="badge badge--warn">Needs review</span>}
            </div>
          </div>
          <details className="panel-group" open={hasProblem || needsReview || incoming.length === 1}>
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
      }) : <p className="muted">No incoming transitions connect to this step yet.</p>}
    </section>}

    {!isEntry && <section className="step-details__section stack">
      <h3>Join</h3>
      <label className="check">
        <input
          type="checkbox"
          checked={Boolean(step.join)}
          disabled={!canEnableJoin}
          onChange={event => toggleJoin(event.target.checked)}
        />
        Wait for related inputs (join)
      </label>
      {!canEnableJoin && <small className="muted">Join requires an operation with at least 2 declared input fields.</small>}
      {step.join && <>
        {joinKeys.length > 0 && <div className="step-details__join-grid">
          {joinKeys.map(key => <label key={key} className="check">
            <input
              type="checkbox"
              checked={step.join.required.includes(key)}
              onChange={event => toggleJoinField(key, event.target.checked)}
            />
            <code>{key}</code>
          </label>)}
        </div>}
        <Field
          name="Required join inputs (JSON)"
          field={'step/' + step.id + '/join'}
          value={step.join.required}
          schema={{
            validate: value => Array.isArray(value) && value.length >= 2 &&
              new Set(value).size === value.length &&
              value.every(item => typeof item === 'string' && STEP_ID_KEY_PATTERN.test(item)),
            message: 'Enter a JSON array of at least 2 unique input names.',
          }}
          change={required => change(next => { stepAt(next, step.id).join = { required } })}
          errors={errors}
        />
      </>}
    </section>}

    <section className="step-details__section stack">
      <h3>Input contract</h3>
      <ContractSchemaList schema={contract?.inputs} boundKeys={boundKeys} emptyText="No inputs declared." />
    </section>

    {execution && <section className="step-details__section stack">
      <div className="spread">
        <h3>Latest execution inputs</h3>
        <span className="badge">{execution.status}</span>
      </div>
      <small className="muted">Parents: {execution.parents?.length ?? 0}</small>
      <pre className="code-viewer__pre">{JSON.stringify(execution.inputs ?? {}, null, 2)}</pre>
    </section>}
  </section>
}
