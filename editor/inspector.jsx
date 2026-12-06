import React, { useState } from 'react'
import { edgeId, edgeParts, humanize, stepAt, stepLabel, transitionAt } from './graph-model.js'

const equal = (a, b) => JSON.stringify(a) === JSON.stringify(b)
const has = (object, key) => Object.hasOwn(object ?? {}, key)
const label = id => humanize(id.replace(/([a-z])([A-Z])/g, '$1 $2'))
const available = { value: 'Literal', workflowInput: 'Workflow input', input: 'Step input', output: 'Step output', item: 'Fan-out item' }
const pointer = /^([/](?:[^~]|~[01])*)?$/

export function Field({ name, value, schema = {}, change, errors, field, disabled = false, suggestions = [] }) {
  const key = field ?? name
  const [editing, setEditing] = useState(null)
  const editable = schema.type === 'number' || schema.type === 'integer' ? 'number' : schema.type === 'string' ? 'text' : 'json'
  const shown = editing ?? errors?.values[key]?.text ?? (value === undefined ? '' : editable === 'json' ? JSON.stringify(value, null, 2) : String(value))
  const fail = message => errors?.set(key, { text: shown, message })
  const commit = () => {
    if (editing === null) return
    setEditing(null)
    let parsed
    try {
      parsed = shown === '' && editable !== 'text' ? undefined : editable === 'json' ? JSON.parse(shown) : editable === 'number' ? Number(shown) : shown
      if (parsed !== undefined && editable === 'number' && (!Number.isFinite(parsed) ||
        (schema.type === 'integer' && !Number.isInteger(parsed)) || parsed < (schema.minimum ?? -Infinity) || parsed > (schema.maximum ?? Infinity))) {
        fail('Enter a valid ' + schema.type + (schema.minimum === undefined ? '.' : ' of at least ' + schema.minimum + '.'))
        return
      }
      if (schema.required === true && (parsed === undefined || (schema.nonempty && parsed === ''))) {
        fail('Enter a value.')
        return
      }
      if (parsed !== undefined && (
        (schema.type === 'object' && (!parsed || typeof parsed !== 'object' || Array.isArray(parsed))) ||
        (schema.type === 'array' && !Array.isArray(parsed)) ||
        (schema.type === 'null' && parsed !== null))) {
        fail('Enter a JSON ' + schema.type + '.')
        return
      }
      if (typeof parsed === 'string' && (parsed.length < (schema.minLength ?? 0) ||
        parsed.length > (schema.maxLength ?? Infinity) || (schema.pattern && !new RegExp(schema.pattern).test(parsed)))) {
        fail('Enter text that matches the operation contract.')
        return
      }
      if (schema.validate && !schema.validate(parsed)) { fail(schema.message); return }
    } catch {
      fail('Enter valid JSON.')
      return
    }
    errors?.set(key, null)
    if (!equal(parsed, value)) change(parsed)
  }
  const error = errors?.values[key]?.message
  const keyboard = event => {
    if (event.key === 'Enter' && (editable !== 'json' || event.ctrlKey || event.metaKey)) event.currentTarget.blur()
    if (event.key === 'Escape') { setEditing(null); errors?.set(key, null); event.stopPropagation() }
  }
  const common = { disabled, onBlur: commit, onKeyDown: keyboard, 'aria-invalid': Boolean(error), value: shown,
    onChange: event => setEditing(event.target.value) }
  const choices = schema.enum
  return <label className="field">
    <span>{name}{schema.required === true && <small> Required</small>}</span>
    {choices ? <select disabled={disabled} value={choices.findIndex(choice => equal(choice, value))}
      onChange={event => { errors?.set(key, null); if (event.target.value !== '-1') change(choices[Number(event.target.value)]) }}>
      <option value={-1} disabled>Choose a value</option>{choices.map((choice, index) => <option key={index} value={index}>{String(choice)}</option>)}
    </select> : schema.type === 'boolean' ? <select disabled={disabled} value={value === undefined ? '' : String(value)}
      onChange={event => change(event.target.value === '' ? undefined : event.target.value === 'true')}>
      <option value="">Choose a value</option><option value="true">True</option><option value="false">False</option>
    </select> : editable === 'json' ? <textarea rows={3} className="mono" {...common} /> :
      <><input type={editable} step={schema.type === 'integer' ? '1' : 'any'} min={schema.minimum}
        list={suggestions.length ? 'suggestions-' + field : undefined} {...common} />
      {suggestions.length > 0 && <datalist id={'suggestions-' + field}>{suggestions.map(option => <option value={option} key={option} />)}</datalist>}</>}
    {error ? <small role="alert" className="error">{error}</small> : schema.description && <small>{schema.description}</small>}
  </label>
}

export function SchemaFields({ schema, values, update, errors, prefix }) {
  const keys = [...new Set([...Object.keys(schema?.properties ?? {}), ...Object.keys(values ?? {})])]
  if (!keys.length && schema?.additionalProperties === false) return <p className="muted">No hyperparameters.</p>
  if (!keys.length || schema?.additionalProperties !== false) return <Field name="Values (JSON)" field={prefix} value={values ?? {}}
    schema={{ validate: value => value && typeof value === 'object' && !Array.isArray(value), message: 'Enter a JSON object.' }}
    change={update} errors={errors} />
  return keys.map(key => <Field key={key} name={label(key)} field={prefix + '/' + key} value={values?.[key]}
    schema={{ ...schema?.properties?.[key], required: schema?.required?.includes(key) }} errors={errors}
    change={value => {
      const next = { ...values }
      if (value === undefined) delete next[key]
      else Object.defineProperty(next, key, { value, enumerable: true, configurable: true, writable: true })
      update(next)
    }} />)
}

export function mapPointers(schema, prefix = '') {
  return Object.entries(schema?.properties ?? {}).flatMap(([key, child]) => {
    const path = prefix + '/' + key.replaceAll('~', '~0').replaceAll('/', '~1')
    return [path, ...mapPointers(child, path)]
  })
}

export function BindingFields({ name, binding, choices, schema, sources, update, errors, prefix, required }) {
  const source = Object.keys(binding ?? {})[0] ?? ''
  const bindingValue = binding?.[source]
  return <div className="binding">
    <label className="field"><span>{name}{required && !source && <small className="error"> Missing binding</small>}</span>
      <select aria-label={name + ' source'} value={source} onChange={event => {
        errors.set(prefix, null)
        const next = event.target.value
        update(next ? { [next]: next === 'value' ? (schema?.enum?.[0] ?? null) : '' } : undefined)
      }}>
        <option value="">Choose source</option>{Object.entries(available).filter(([key]) => choices.includes(key) || source === key)
          .map(([key, text]) => <option value={key} key={key}>{text}</option>)}
      </select>
    </label>
    {source && <Field name={source === 'value' ? name + ' value' : name + ' JSON Pointer'} field={prefix} value={bindingValue}
      schema={source === 'value' ? (schema ?? {}) : { type: 'string', validate: value => pointer.test(value), message: 'Enter a JSON Pointer.' }}
      errors={errors} suggestions={source === 'value' ? [] : mapPointers(sources[source])}
      change={value => update({ [source]: value ?? null })} />}
  </div>
}

export function Contract({ schema }) {
  return Object.keys(schema?.properties ?? {}).length ? <dl className="contract">{Object.entries(schema.properties).map(([key, value]) =>
    <div key={key}><dt>{key}</dt><dd>{value.type ?? value.enum?.join(' | ') ?? 'JSON'}{schema.required?.includes(key) ? ' · required' : ''}</dd></div>
  )}</dl> : <p className="muted">No fields declared.</p>
}

export function Derived({ step, kind, contract, change, errors }) {
  const keys = Object.keys(contract?.derivedParameters.properties ?? {})
  if (!keys.length) return null
  return <details className="panel-group" open={Object.keys(step.derivedParameters ?? {}).length > 0}>
    <summary>Derived parameters</summary><div className="stack">{keys.map(key => {
    const existing = step.derivedParameters?.[key]
    const prefix = 'step/' + step.id + '/derived/' + key
    const update = value => change(draft => {
      const selected = stepAt(draft, step.id)
      selected.derivedParameters ??= {}
      if (value === undefined) delete selected.derivedParameters[key]
      else Object.defineProperty(selected.derivedParameters, key, { value, enumerable: true, configurable: true, writable: true })
    })
    if (kind === 'resolved') return <div key={key}><p>{label(key)}</p><pre>{JSON.stringify(existing ?? null, null, 2)}</pre></div>
    const recipe = Object.keys(existing ?? {})[0] ?? ''
    return <div className="stack" key={key}><label className="field"><span>{key === 'program' ? 'Parser program' : label(key)}</span>
      <select value={recipe} onChange={event => {
        errors.set(prefix, null)
        const value = event.target.value
        update(value ? { [value]: value === 'value' ? null : '' } : undefined)
      }}><option value="">Use executor default</option><option value="value">Literal value</option>
        <option value="generatePython">Generate Python during resolution</option><option value="generateText">Generate text during resolution</option></select></label>
      {recipe && <Field name={recipe === 'value' ? 'Derived value' : 'Generation prompt'} field={prefix}
        value={existing[recipe]} schema={recipe === 'value' ? contract.derivedParameters.properties[key] : { type: 'string', required: true, nonempty: true }}
        change={value => update({ [recipe]: value })} errors={errors} />}</div>
    })}</div>
  </details>
}

export function StepInspector({ draft, selected, catalog, change, errors, select, diagnostics }) {
  const [tab, setTab] = useState('Hyperparameters')
  const step = stepAt(draft, selected)
  if (!step) return null
  const contract = catalog.operations.find(operation => operation.id === step.operation)
  const executor = catalog.executors.find(executor => executor.id === contract?.executor)
  const edit = (key, value) => change(draft => { stepAt(draft, step.id)[key] = value })
  const prefix = 'step/' + step.id
  const incoming = draft.workflow.workflow.flatMap(source => (source.transitions ?? []).flatMap((route, index) =>
    route.to === step.id ? [{ id: edgeId(source.id, index), source: source.id, index }] : []))
  const entry = draft.workflow.entry === step.id
  const hasJoin = Boolean(step.join)
  return <div className="stack">
    <header><p className="kicker">Workflow step</p><h2>{stepLabel(draft, step.id)}</h2>
      {stepLabel(draft, step.id) !== humanize(step.operation) && <p className="muted">{humanize(step.operation)}</p>}</header>
    <div className="tabs" aria-label="Step inspector">{['Hyperparameters', 'Inputs', 'Outputs'].map(name =>
      <button key={name} aria-pressed={tab === name} onClick={() => setTab(name)}>{name}</button>)}</div>
    {diagnostics.filter(item => item.target === step.id).map(item => <p className="error" key={item.message}>{item.message}</p>)}
    {tab === 'Hyperparameters' && <>
      <SchemaFields schema={contract?.hyperparameters} values={step.hyperparameters} prefix={prefix + '/parameters'}
        update={value => edit('hyperparameters', value)} errors={errors} />
      <Derived step={step} kind={draft.workflow.kind} contract={contract} change={change} errors={errors} />
      <details className="panel-group" open={hasJoin}><summary>Join</summary><div className="stack">
        <label className="check"><input type="checkbox" checked={hasJoin} disabled={entry} onChange={event => {
          const enabled = event.target.checked
          change(draft => {
            const selected = stepAt(draft, step.id)
            if (enabled) selected.join = { required: contract?.inputs.required ?? [] }
            else delete selected.join
            if (!enabled) for (const source of draft.workflow.workflow) for (const route of source.transitions ?? []) {
              if (route.to === step.id) delete route.joinKey
            }
          })
        }} /> Wait for related inputs</label>
        {hasJoin && <Field name="Required join inputs" field={prefix + '/join'} value={step.join.required}
          schema={{ validate: value => Array.isArray(value) && value.length > 0 && value.every(key => typeof key === 'string'),
            message: 'Enter a JSON array of input names.' }}
          change={required => edit('join', { required })} errors={errors} />}
      </div></details>
    </>}
    {tab === 'Inputs' && <>
      <Contract schema={contract?.inputs} />
      {entry && Object.keys(contract?.inputs.properties ?? {}).map(key =>
        <BindingFields key={key} name={key} binding={has(step.inputs, key) ? step.inputs[key] : undefined}
          schema={contract.inputs.properties[key]} required={contract.inputs.required?.includes(key)}
          choices={['workflowInput', 'value']} sources={{ workflowInput: draft.workflow.inputs }} errors={errors}
          prefix={prefix + '/input/' + key} update={binding => {
            const inputs = Object.fromEntries(Object.entries(step.inputs ?? {}).filter(([name]) => name !== key))
            if (binding) Object.defineProperty(inputs, key, { value: binding, enumerable: true })
            edit('inputs', inputs)
          }} />)}
      {entry && contract?.inputs.additionalProperties !== false && <Field name="Entry bindings (JSON)" field={prefix + '/entry-bindings'}
        value={step.inputs ?? {}} change={value => edit('inputs', value)} errors={errors} />}
      {incoming.map(route => <button key={route.id} onClick={() => select({ kind: 'edge', id: route.id })}>
        {stepLabel(draft, route.source)} → {stepLabel(draft, step.id)} · route {route.index + 1}</button>)}
    </>}
    {tab === 'Outputs' && <Contract schema={contract?.outputs} />}
    <details className="panel-group"><summary>Executor details</summary><dl className="contract">
      <div><dt>Executor ID</dt><dd>{contract?.executor}</dd></div><div><dt>Runtime</dt><dd>{executor?.runtime}</dd></div>
      <div><dt>Timeout</dt><dd>{contract?.timeoutMs / 1000} s</dd></div><div><dt>Retry safe</dt><dd>{contract?.retrySafe ? 'Yes' : 'No'}</dd></div>
      {executor?.model && <div><dt>Model</dt><dd>Provider configured on the runner</dd></div>}
    </dl></details>
  </div>
}

/** Reusable transition condition, fan-out, join key, and destination data-link editor. */
export function TransitionFields({ draft, edgeId: selected, catalog, change, errors, diagnostics = [], review, showHeader = true }) {
  const route = transitionAt(draft, selected)
  const [source] = edgeParts(selected)
  const from = stepAt(draft, source)
  if (!route || !from) return null
  const to = stepAt(draft, route.to)
  const sourceContract = catalog.operations.find(operation => operation.id === from.operation)
  const destination = catalog.operations.find(operation => operation.id === to?.operation)
  const inputs = destination?.inputs ?? {}
  const sources = { workflowInput: draft.workflow.inputs, input: sourceContract?.inputs, output: sourceContract?.outputs }
  const own = (object, key) => has(object, key) ? object[key] : undefined
  if (route.each) {
    const items = route.each.split('/').slice(1).reduce((schema, key) => own(schema?.properties, key.replaceAll('~1', '/').replaceAll('~0', '~')), sourceContract?.outputs)
    sources.item = items?.items
  }
  const choices = ['output', 'input', 'workflowInput', 'value', ...(route.each ? ['item'] : [])]
  const mode = route.when ? 'equals' : route.otherwise ? 'otherwise' : 'always'
  const update = (key, value) => change(draft => {
    const current = transitionAt(draft, selected)
    if (value === undefined) delete current[key]
    else current[key] = value
  })
  const setCondition = value => change(draft => {
    const current = transitionAt(draft, selected)
    delete current.when
    delete current.otherwise
    if (value === 'equals') current.when = { pointer: '', equals: true }
    if (value === 'otherwise') current.otherwise = true
  })
  const prefix = 'edge/' + selected
  const keys = [...new Set([...Object.keys(inputs.properties ?? {}), ...Object.keys(route.inputs)])]
    .filter(key => !to?.join || to.join.required.includes(key) || has(route.inputs, key))
  return <div className="stack">
    {showHeader && <header><p className="kicker">Transition</p><h2>{stepLabel(draft, source)} → {stepLabel(draft, route.to)}</h2></header>}
    {diagnostics.filter(item => item.target === selected).map(item => <p key={item.message} className="error">{item.message}</p>)}
    <label className="field"><span>Condition</span><select value={mode} onChange={event => setCondition(event.target.value)}>
      <option value="always">Always</option><option value="equals">Output equals</option><option value="otherwise">Otherwise</option>
    </select></label>
    {route.when && <>
      <Field name="Output JSON Pointer" field={prefix + '/when'} value={route.when.pointer}
        schema={{ type: 'string', validate: value => pointer.test(value), message: 'Enter a JSON Pointer.' }}
        suggestions={mapPointers(sourceContract?.outputs)} errors={errors}
        change={value => update('when', { ...route.when, pointer: value })} />
      <Field name="Equals (JSON)" field={prefix + '/equals'} value={route.when.equals}
        schema={{ required: true }} change={value => update('when', { ...route.when, equals: value })} errors={errors} />
    </>}
    <details className="panel-group" open={route.each !== undefined || Boolean(to?.join)}><summary>Fan-out and join</summary>
      <div className="stack"><label className="check"><input type="checkbox" checked={route.each !== undefined}
      onChange={event => update('each', event.target.checked ? '' : undefined)} /> Fan-out</label>
    {route.each !== undefined && <Field name="Array output JSON Pointer" field={prefix + '/each'} value={route.each}
      schema={{ type: 'string', validate: value => pointer.test(value), message: 'Enter a JSON Pointer.' }}
      suggestions={mapPointers(sourceContract?.outputs)} change={value => update('each', value)} errors={errors} />}
    {to?.join && <BindingFields name="Join key" required binding={route.joinKey} schema={{}}
      choices={choices} sources={sources} prefix={prefix + '/join'} errors={errors} update={value => update('joinKey', value)} />}
      </div>
    </details>
    <section className="form-section"><h3>Destination inputs</h3>
      {keys.map(key => <BindingFields key={key} name={key} binding={own(route.inputs, key)} schema={own(inputs.properties, key)}
        required={!to?.join && inputs.required?.includes(key)} choices={choices} sources={sources} prefix={prefix + '/input/' + key} errors={errors}
        update={binding => {
          const next = Object.fromEntries(Object.entries(route.inputs).filter(([name]) => key !== name))
          if (binding) Object.defineProperty(next, key, { value: binding, enumerable: true })
          update('inputs', next)
        }} />)}
      {inputs.additionalProperties !== false && <details className="panel-group"><summary>Advanced bindings</summary>
        <Field name="Bindings (JSON)" field={prefix + '/bindings'} value={route.inputs}
          change={value => update('inputs', value)} errors={errors} /></details>}
    </section>
    {review && <button type="button" className="primary" onClick={review}>Mark bindings reviewed</button>}
  </div>
}

export function TransitionInspector({ draft, selected, catalog, change, errors, diagnostics, review }) {
  return <TransitionFields
    draft={draft}
    edgeId={selected}
    catalog={catalog}
    change={change}
    errors={errors}
    diagnostics={diagnostics}
    review={review}
  />
}

export function WorkflowSettings({ draft, change, errors, applications = [], catalog }) {
  const workflow = draft.workflow
  const [appError, setAppError] = useState('')
  const update = (key, value) => change(draft => {
    if (value === undefined) delete draft.workflow[key]
    else draft.workflow[key] = value
  })
  const changeApplication = nextApp => {
    const sharedOps = new Set((catalog?.hierarchy?.shared ?? catalog?.operations ?? []).map(op => op.id))
    const allowedScoped = new Set((nextApp ? (catalog?.hierarchy?.applications?.[nextApp] ?? []) : []).map(op => op.id))
    const incompatible = workflow.workflow.filter(step => !sharedOps.has(step.operation) && !allowedScoped.has(step.operation))
    if (incompatible.length) {
      setAppError(`Steps (${incompatible.map(step => stepLabel(draft, step.id)).join(', ')}) require application "${workflow.application}".`)
      return
    }
    setAppError('')
    update('application', nextApp || undefined)
  }
  return <div className="stack"><header><p className="kicker">Workflow</p><h2>Workflow configuration</h2></header>
    {applications.length > 0 && <label className="field"><span>Application</span>
      <select value={workflow.application ?? ''} onChange={event => changeApplication(event.target.value)}>
        <option value="">Shared catalog only</option>
        {applications.map(appId => <option key={appId} value={appId}>{appId}</option>)}
      </select>
      {appError && <small role="alert" className="error">{appError}</small>}
    </label>}
    <Field name="Description" field="workflow/description" value={workflow.info.description ?? ''} schema={{ type: 'string' }}
      change={value => update('info', { ...workflow.info, description: value })} />
    <Field name="Tags (JSON)" field="workflow/tags" value={workflow.info.tags ?? []} errors={errors}
      schema={{ validate: value => Array.isArray(value) && value.every(tag => typeof tag === 'string' && tag.length > 0), message: 'Enter a JSON array of tags.' }}
      change={value => update('info', { ...workflow.info, tags: value })} />
    <label className="field"><span>Entry step</span><select value={workflow.entry} onChange={event => update('entry', event.target.value)}>
      <option value="">Choose a step</option>{workflow.workflow.filter(step => !step.join).map(step =>
        <option key={step.id} value={step.id}>{stepLabel(draft, step.id)}</option>)}
    </select></label>
    <Field name="Workflow input schema (JSON)" field="workflow/inputs" value={workflow.inputs} errors={errors}
      schema={{ validate: value => value?.type === 'object', message: 'Declare a JSON object schema.' }}
      change={value => update('inputs', value)} />
    <Field name="Run execution limit" field="workflow/limits" value={workflow.hyperparameters?.limits?.run ?? 10000} errors={errors}
      schema={{ type: 'integer', validate: value => value === -1 || value > 0, message: 'Enter a positive number or −1 for unlimited.' }}
      change={run => update('hyperparameters', { ...workflow.hyperparameters, limits: { ...workflow.hyperparameters?.limits, run } })} />
    <details className="panel-group"><summary>Advanced limits</summary>
      <Field name="Per-operation limits (JSON)" field="workflow/operations" value={workflow.hyperparameters?.limits?.operations ?? {}} errors={errors}
      schema={{ validate: value => value && typeof value === 'object' && !Array.isArray(value) && Object.values(value).every(limit =>
        limit === -1 || (Number.isInteger(limit) && limit > 0)), message: 'Use operation IDs and positive limits or −1.' }}
      change={operations => update('hyperparameters', { ...workflow.hyperparameters, limits: { ...workflow.hyperparameters?.limits, operations } })} />
    </details>
  </div>
}
