import { randomUUID } from 'node:crypto'
import { mkdirSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { setTimeout as delay } from 'node:timers/promises'
import { diagnostic, problem, type Diagnostic, type Json, type Schema, type Values } from '../contracts/types.js'
import { canonical, readPointer } from '../contracts/validation.js'
import { type CatalogV2, check, schema } from './catalog.js'
import { bindings, verifyPrograms, type Step, type Workflow } from './definition.js'
import { failure, type Dispatch, type Result, type WorkerRequest } from '../workers/process.js'
import { snapshot } from '../workers/snapshot.js'

export type Execution = {
  id: string; stepId: string; operationId: string; inputs: Values; parents: string[]
  status: 'ready' | 'active' | 'succeeded' | 'failed' | 'interrupted' | 'cancelled'
  attempts: string[]; executorId?: string; executorDigest?: string; outputContract?: Schema; outputs?: Values
}
export type Event = Omit<Values, 'type'> & { id: string; runId: string; sequence: number; type: string; timestamp: string }
export type Run = {
  id: string; workflow: Workflow; directory: string; inputs: Values; sequence: number
  status: 'queued' | 'running' | 'succeeded' | 'interrupted' | 'failed' | 'cancelled' | 'abandoned'
  executions: Execution[]; joins: Record<string, { inputs: Values; parents: string[]; fired?: boolean }>
  cancelRequested?: boolean; error?: Diagnostic
}
export interface Store {
  directory: string
  insert(run: Run, events: Event[]): void
  get(id: string): Run
  list(): Run[]
  events(id: string): Event[]
  change(id: string, fn: (run: Run, events: Event[]) => void): Run
}
const active = (run: Run) => run.status === 'queued' || run.status === 'running'
const stepFor = (run: Run, execution: Execution) => run.workflow.workflow.find(step => step.id === execution.stepId)!

function addEvent(run: Run, events: Event[], type: string, execution?: Execution, extra: Values = {}): Event {
  const event: Event = {
    id: randomUUID(), runId: run.id, sequence: ++run.sequence, timestamp: new Date().toISOString(), type, ...extra,
  }
  if (execution) {
    Object.assign(event, { executionId: execution.id, stepId: execution.stepId, operationId: execution.operationId, parents: execution.parents })
    if (execution.attempts.length) event.attemptId = execution.attempts.at(-1)!
    if (execution.executorId) event.executorId = execution.executorId
    if (execution.executorDigest) event.executorDigest = execution.executorDigest
  }
  check(schema('event'), event, 'event')
  events.push(event)
  return event
}

function enqueue(run: Run, events: Event[], step: Step, inputs: Values, parents: string[]): void {
  const limits = run.workflow.hyperparameters?.limits
  const all = limits?.run ?? 10000
  const perOperation = Object.hasOwn(limits?.operations ?? {}, step.operation) ? limits!.operations![step.operation] : 1000
  if ((all !== -1 && run.executions.length >= all) ||
      (perOperation !== -1 && run.executions.filter(execution => execution.operationId === step.operation).length >= perOperation)) {
    problem('EXECUTION_LIMIT', 'Execution limit reached for ' + step.operation)
  }
  const execution: Execution = {
    id: randomUUID(), stepId: step.id, operationId: step.operation, inputs, parents,
    attempts: [], status: 'ready',
  }
  run.executions.push(execution)
  addEvent(run, events, 'step.ready', execution)
}

function route(run: Run, events: Event[], execution: Execution, output: Values, parent: string): void {
  const transitions = stepFor(run, execution).transitions ?? []
  const matched = transitions.filter(rule => !rule.otherwise && (!rule.when ||
    canonical(readPointer(output, rule.when.pointer)) === canonical(rule.when.equals)))
  for (const rule of matched.length ? matched : transitions.filter(rule => rule.otherwise)) {
    const target = run.workflow.workflow.find(step => step.id === rule.to)!
    const items = rule.each === undefined ? [undefined] : readPointer(output, rule.each)
    if (!Array.isArray(items)) problem('FAN_OUT', 'Fan-out requires an array.')
    for (const item of items) {
      const data = { workflowInput: run.inputs, input: execution.inputs, output, item }
      const input = bindings(rule.inputs, data)
      if (!target.join) { enqueue(run, events, target, input, [parent]); continue }
      const key = bindings({ key: rule.joinKey! }, data).key
      if (typeof key !== 'string' && typeof key !== 'number') problem('JOIN_KEY', 'Use a string or number join key.')
      const record = run.joins[canonical([target.id, key])] ??= { inputs: {}, parents: [] }
      for (const [name, value] of Object.entries(input)) {
        if (Object.hasOwn(record.inputs, name)) problem('JOIN_DUPLICATE', 'Repeated join input: ' + target.id + '/' + name)
        Object.defineProperty(record.inputs, name, { value, enumerable: true })
      }
      record.parents.push(parent)
      if (target.join.required.every(name => Object.hasOwn(record.inputs, name))) {
        enqueue(run, events, target, record.inputs, record.parents)
        record.fired = true
      }
    }
  }
}

function failRun(run: Run, events: Event[], error: Diagnostic): void {
  if (!active(run)) return
  run.error = error
  run.status = 'failed'
  addEvent(run, events, 'run.failed', undefined, { error })
}

function settle(run: Run, events: Event[]): void {
  if (!active(run) || run.executions.some(execution => execution.status === 'active')) return
  if (run.cancelRequested) {
    for (const execution of run.executions) if (execution.status === 'ready') execution.status = 'cancelled'
    run.status = 'cancelled'
  } else if (run.executions.some(execution => execution.status === 'ready')) return
  else if (run.executions.some(execution => execution.status === 'interrupted')) run.status = 'interrupted'
  else if (Object.values(run.joins).some(join => !join.fired)) {
    failRun(run, events, { code: 'INCOMPLETE_JOIN', message: 'Required join inputs did not arrive.' })
    return
  } else run.status = 'succeeded'
  addEvent(run, events, 'run.' + run.status)
}

export class Engine {
  private stopping = false
  private running = new Map<string, { runId: string; controller: AbortController; done: Promise<void> }>()
  constructor(private store: Store, private catalog: CatalogV2, private dispatch: Dispatch, private concurrency = 4) {}

  admit(workflow: Workflow, inputs: Values, file: string): Run {
    if (workflow.kind !== 'resolved') problem('WORKFLOW_KIND', 'Start a run with resolved workflow YAML.')
    check(workflow.inputs, inputs, 'workflow inputs')
    const run: Run = {
      id: randomUUID(), workflow, directory: dirname(file), inputs, status: 'queued', sequence: 0,
      executions: [], joins: {},
    }
    const events: Event[] = []
    addEvent(run, events, 'run.accepted')
    const entry = workflow.workflow.find(step => step.id === workflow.entry)!
    enqueue(run, events, entry, bindings(entry.inputs ?? {}, { workflowInput: inputs }), [events[0].id])
    this.store.insert(run, events)
    return run
  }

  recover(): void {
    for (const stored of this.store.list()) {
      if (!stored.executions.some(execution => execution.status === 'active')) continue
      this.store.change(stored.id, (run, events) => {
        for (const execution of run.executions.filter(item => item.status === 'active')) {
          execution.status = 'interrupted'
          addEvent(run, events, 'step.interrupted', execution, {
            error: { code: 'OUTCOME_UNKNOWN', message: 'Scheduler stopped with an active attempt.' },
          })
        }
        settle(run, events)
      })
    }
  }

  retry(id: string, executionId: string): Run {
    return this.store.change(id, (run, events) => {
      const execution = run.executions.find(item => item.id === executionId)
      if (!execution || execution.status !== 'interrupted' || !['interrupted', 'queued', 'running'].includes(run.status)) {
        problem('RETRY_DECISION', 'Select an interrupted step execution in an unfinished run.')
      }
      if (!this.catalog.read(run.workflow.application).operations.get(execution.operationId)?.retrySafe) problem('UNSAFE_RETRY', 'Operation does not allow retry.')
      run.status = 'queued'
      execution.status = 'ready'
      delete execution.executorId
      delete execution.executorDigest
      delete execution.outputContract
      addEvent(run, events, 'step.retry', execution)
    })
  }

  cancel(id: string): Run {
    return this.store.change(id, (run, events) => {
      if (!active(run) && run.status !== 'interrupted') return
      if (run.status === 'interrupted') run.status = 'running'
      run.cancelRequested = true
      settle(run, events)
    })
  }

  abandon(id: string): Run {
    return this.store.change(id, (run, events) => {
      if (run.status !== 'interrupted') problem('RUN_STATUS', 'Only interrupted runs can be abandoned.')
      run.status = 'abandoned'
      addEvent(run, events, 'run.abandoned')
    })
  }

  complete(id: string, executionId: string, attemptId: string, result: Result): void {
    this.store.change(id, (run, events) => {
      const execution = run.executions.find(item => item.id === executionId)
      if (!execution || execution.status !== 'active' || execution.attempts.at(-1) !== attemptId) return
      try {
        check(schema('result'), result, 'worker result')
        if (result.status === 'succeeded') {
          check(execution.outputContract!, result.outputs, 'operation outputs')
          execution.outputs = result.outputs
          execution.status = 'succeeded'
          const event = addEvent(run, events, 'step.succeeded', execution, { outputs: result.outputs })
          if (active(run) && !run.cancelRequested) {
            const size = run.executions.length
            const joins = structuredClone(run.joins)
            try { route(run, events, execution, result.outputs, event.id) }
            catch (error) {
              run.executions.length = size
              run.joins = joins
              events.splice(events.indexOf(event) + 1)
              run.sequence = event.sequence
              failRun(run, events, diagnostic(error, 'TRANSITION'))
            }
          }
        } else {
          execution.status = result.status
          addEvent(run, events, 'step.' + result.status, execution, { error: result.error })
          if (result.status === 'failed' && !run.cancelRequested) failRun(run, events, result.error)
        }
      } catch (error) {
        execution.status = 'failed'
        const detail = diagnostic(error, 'RESULT')
        addEvent(run, events, 'step.failed', execution, { error: detail })
        failRun(run, events, detail)
      }
      settle(run, events)
    })
  }

  private launch(id: string, executionId: string): void {
    const run = this.store.get(id)
    const execution = run.executions.find(item => item.id === executionId)!
    const step = stepFor(run, execution)
    const attemptId = randomUUID()
    try {
      const { operations, executors } = this.catalog.read(run.workflow.application)
      const operation = operations.get(execution.operationId)
      if (!operation) problem('UNKNOWN_OPERATION', 'Unknown operation: ' + execution.operationId)
      const executor = executors.get(operation.executor)!
      const hyperparameters = step.hyperparameters ?? {}
      const derivedParameters = step.derivedParameters ?? {}
      check(operation.hyperparameters, hyperparameters, 'hyperparameters')
      check(operation.derivedParameters, derivedParameters, 'derived parameters')
      check(operation.inputs, execution.inputs, 'inputs')
      verifyPrograms(derivedParameters, run.directory)
      const outputDirectory = join(this.store.directory, 'artifacts', run.id, execution.id, attemptId)
      mkdirSync(outputDirectory, { recursive: true })
      const pinned = snapshot(executor, outputDirectory)
      const request: WorkerRequest = {
        type: 'execute', runId: id, stepId: step.id, operationId: operation.id, executorId: executor.id, executionId,
        attemptId, inputs: execution.inputs, hyperparameters, derivedParameters, operationDirectory: operation.directory,
        workflowDirectory: run.directory, outputDirectory,
      }
      const updated = this.store.change(id, (current, events) => {
        if (current.cancelRequested || !active(current)) return
        const item = current.executions.find(value => value.id === executionId)!
        item.status = 'active'
        item.attempts.push(attemptId)
        item.executorId = executor.id
        item.executorDigest = pinned.code
        item.outputContract = operation.outputs
        current.status = 'running'
        addEvent(current, events, 'step.dispatched', item)
      })
      if (!updated.executions.some(item => item.attempts.at(-1) === attemptId)) return
      const controller = new AbortController()
      let timeout = false
      const timer = setTimeout(() => { timeout = true; controller.abort() }, operation.timeoutMs)
      const done = Promise.resolve().then(() => this.dispatch(pinned.executor, request, controller.signal))
        .catch(error => failure('DISPATCH', diagnostic(error).message))
        .then(result => this.complete(id, executionId, attemptId,
          timeout ? failure('TIMEOUT', 'The attempt exceeded its deadline.', 'interrupted') :
          this.stopping && result.status === 'cancelled' && !this.store.get(id).cancelRequested ?
            failure('OUTCOME_UNKNOWN', 'The scheduler stopped during an attempt.', 'interrupted') : result))
        .finally(() => { clearTimeout(timer); this.running.delete(executionId) })
      this.running.set(executionId, { runId: id, controller, done })
    } catch (error) {
      this.store.change(id, (current, events) => failRun(current, events, diagnostic(error, 'DISPATCH')))
    }
  }

  async drive(until?: string, signal?: AbortSignal): Promise<void> {
    while (!signal?.aborted) {
      const runs = this.store.list()
      for (const run of runs) {
        if (run.cancelRequested || run.status === 'failed') {
          for (const work of this.running.values()) if (work.runId === run.id) work.controller.abort()
          if (active(run)) this.store.change(run.id, settle)
          continue
        }
        if (!active(run)) continue
        for (const execution of run.executions) {
          if (this.running.size >= this.concurrency) break
          if (execution.status === 'ready') this.launch(run.id, execution.id)
        }
      }
      if (until && !active(this.store.get(until)) && ![...this.running.values()].some(work => work.runId === until)) break
      await Promise.race([delay(40), ...[...this.running.values()].map(work => work.done)])
    }
    if (signal?.aborted) {
      this.stopping = true
      for (const work of this.running.values()) work.controller.abort()
    }
    // Finish dispatches owned by this process before releasing the scheduler lock.
    await Promise.all([...this.running.values()].map(work => work.done))
  }
}
