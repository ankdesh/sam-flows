import {
  diagnostic, executorKey, problem, type Catalog, type Completion, type Diagnostic, type ExecutionRequest,
  type Fingerprint, type Json, type Outcome, type Resolved, type RunEvent, type Transport,
} from '../contracts/types.js'
import { canonical, readPointer, validate, validateCompletion } from '../contracts/validation.js'
import { inspect } from './workflow.js'

export type Status = 'queued' | 'running' | 'interrupted' | 'succeeded' | 'failed' | 'cancelled' | 'abandoned'
type Attempt = { id: string; started?: number }
export type Run = {
  id: string; workflow: Resolved; digest: string; status: Status; index: number; sequence: number
  attempt: Attempt; outputs: Record<string, Json>; error?: Diagnostic
}
export interface RunStore {
  get(id: string): Run | undefined
  save(previousSequence: number, next: Run, events: RunEvent[]): void
  events(id: string): RunEvent[]
  active(): string[]
  requestCancellation(id: string): void
  cancellationRequested(id: string): boolean
}
type Runtime = { id(): string; now(): number; fingerprint: Fingerprint }
type EventData = Omit<RunEvent, 'schemaVersion' | 'eventId' | 'runId' | 'sequence' | 'timestamp'>

export class WorkflowRunner {
  constructor(private store: RunStore, private catalog: Catalog, private transport: Transport, private runtime: Runtime) {}

  status(id: string): Run {
    const run = this.store.get(id)
    if (!run) problem('UNKNOWN_RUN', 'Unknown run ' + id)
    return run
  }

  private transition(run: Run, ...data: EventData[]): Run {
    const previous = run.sequence
    const events = data.map(event => ({
      ...event, schemaVersion: 1 as const, eventId: this.runtime.id(), runId: run.id,
      sequence: ++run.sequence, timestamp: new Date(this.runtime.now()).toISOString(),
    }))
    this.store.save(previous, run, events)
    return run
  }

  private operation(run: Run) {
    const operation = run.workflow.workflow[run.index]
    return { operationId: operation.id, attemptId: run.attempt.id, executor: operation.executor }
  }

  admit(workflow: Resolved): Run {
    if (workflow.kind !== 'resolved') problem('WORKFLOW_KIND', 'Execution requires resolved YAML.')
    inspect(workflow, this.catalog)
    const run: Run = {
      id: this.runtime.id(), workflow: structuredClone(workflow), digest: this.runtime.fingerprint(canonical(workflow)),
      index: 0, status: 'queued', sequence: 0, attempt: { id: this.runtime.id() }, outputs: {},
    }
    return this.transition(run, { type: 'run.accepted', workflowDigest: run.digest })
  }

  recover(): void {
    for (const id of this.store.active()) {
      const run = this.status(id)
      if (run.status === 'running') {
        this.complete({
          schemaVersion: 1, runId: id, ...this.completionIdentity(run), status: 'interrupted',
          error: { code: 'OUTCOME_UNKNOWN', message: 'The runner stopped after dispatch was claimed.' },
        })
      }
    }
  }

  private completionIdentity(run: Run) {
    return { operationId: this.operation(run).operationId, attemptId: run.attempt.id }
  }

  private cancelQueued(run: Run): Run {
    run.status = 'cancelled'
    return this.transition(run, { type: 'run.cancelled' })
  }

  cancel(id: string): Run {
    const run = this.status(id)
    if (run.status === 'queued' || run.status === 'running') this.store.requestCancellation(id)
    return run
  }

  async retry(id: string, acknowledge: boolean): Promise<Run> {
    const run = this.status(id)
    if (run.status !== 'interrupted' || !acknowledge) {
      problem('RETRY_DECISION', 'Retry requires an interrupted run and acknowledgement of its uncertain outcome.')
    }
    if (!this.catalog.describe(this.operation(run).executor).retrySafe) {
      problem('UNSAFE_RETRY', 'The executor does not support retry after an uncertain outcome.')
    }
    // The interruption event stays in history. The new claim receives its own ID.
    delete run.error
    run.status = 'queued'
    run.attempt = { id: this.runtime.id() }
    this.store.save(run.sequence, run, [])
    return this.resume(id)
  }

  abandon(id: string): Run {
    const run = this.status(id)
    if (run.status !== 'interrupted') problem('RUN_STATUS', 'Only an interrupted run can be abandoned.')
    run.status = 'abandoned'
    return this.transition(run, { type: 'run.abandoned' })
  }

  async resume(id: string): Promise<Run> {
    let run = this.status(id)
    while (run.status === 'queued') {
      if (this.store.cancellationRequested(id)) return this.cancelQueued(run)
      const operation = run.workflow.workflow[run.index]
      const identity = this.operation(run)
      const path = '/workflow/' + run.index
      let request: ExecutionRequest
      let timeoutMs: number
      try {
        const manifest = this.catalog.describe(identity.executor)
        const inputs = Object.fromEntries(Object.entries(operation.inputs).map(([key, binding]) => {
          if ('value' in binding) return [key, binding.value]
          if (!Object.hasOwn(run.outputs, binding.fromOperation)) problem('OUTPUT_LINK', 'Prior output is missing.', path + '/inputs/' + key)
          try {
            return [key, readPointer(run.outputs[binding.fromOperation], binding.pointer)]
          } catch (error) {
            problem('OUTPUT_LINK', diagnostic(error).message, path + '/inputs/' + key)
          }
        }))
        canonical(inputs)
        validate(manifest.inputSchema, inputs, path + '/inputs')
        validate(manifest.hyperparameterSchema, operation.hyperparameters, path + '/hyperparameters')
        timeoutMs = manifest.timeoutMs
        request = {
          schemaVersion: 1, runId: run.id, operationId: identity.operationId, attemptId: identity.attemptId,
          executor: identity.executor, operationKey: run.id + '/' + identity.operationId,
          hyperparameters: operation.hyperparameters, inputs,
        }
      } catch (error) {
        return this.fail(run, diagnostic(error), 0)
      }
      run.status = 'running'
      run.attempt.started = this.runtime.now()
      this.transition(run, { type: 'operation.requested', ...identity })
      const outcome = await this.dispatch(request, timeoutMs)
      const completion: Completion = { ...outcome, schemaVersion: 1, runId: run.id, ...this.completionIdentity(run) }
      try {
        validateCompletion(completion)
      } catch (error) {
        return this.fail(run, diagnostic(error, 'INVALID_OUTPUT'), Math.max(0, this.runtime.now() - run.attempt.started))
      }
      run = this.complete(completion)
    }
    return run
  }

  private async dispatch(request: ExecutionRequest, timeoutMs: number): Promise<Outcome> {
    const controller = new AbortController()
    let timeout: ReturnType<typeof setTimeout> | undefined
    let cancelDeadline: ReturnType<typeof setTimeout> | undefined
    let poll: ReturnType<typeof setInterval> | undefined
    const uncertain = (code: string, message: string): Outcome => ({ status: 'interrupted', error: { code, message } })
    try {
      return await Promise.race([
        new Promise<Outcome>(resolve => {
          timeout = setTimeout(() => {
            controller.abort('timeout')
            resolve(uncertain('TIMEOUT', 'The operation deadline expired. Its outcome is uncertain.'))
          }, timeoutMs)
          poll = setInterval(() => {
            if (!this.store.cancellationRequested(request.runId) || controller.signal.aborted) return
            controller.abort('cancel')
            cancelDeadline = setTimeout(() => resolve(uncertain('CANCEL_UNCONFIRMED', 'The executor did not confirm cancellation.')), 250)
          }, 25)
        }),
        Promise.resolve().then(() => this.transport.dispatch(structuredClone(request), controller.signal)).catch((error: unknown) =>
          controller.signal.aborted ? uncertain('OUTCOME_UNKNOWN', 'Dispatch stopped without a confirmed outcome.') :
            ({ status: 'failed', error: diagnostic(error, 'DISPATCH_FAILED') } as const)),
      ])
    } finally {
      clearTimeout(timeout)
      clearTimeout(cancelDeadline)
      clearInterval(poll)
    }
  }

  complete(completion: Completion): Run {
    validateCompletion(completion)
    const run = this.status(completion.runId)
    const identity = this.operation(run)
    if (run.status !== 'running' || identity.attemptId !== completion.attemptId || identity.operationId !== completion.operationId) return run
    const elapsedMs = Math.max(0, this.runtime.now() - (run.attempt.started ?? this.runtime.now()))
    switch (completion.status) {
      case 'interrupted':
        run.status = 'interrupted'
        run.error = completion.error
        return this.transition(run, { type: 'run.interrupted', ...identity, error: completion.error, elapsedMs })
      case 'failed':
        return this.fail(run, completion.error, elapsedMs)
      case 'cancelled':
        run.status = 'cancelled'
        return this.transition(run, { type: 'run.cancelled' })
      case 'succeeded': {
        try {
          canonical(completion.output)
          const manifest = this.catalog.describe(identity.executor)
          validate(manifest.outputSchema, completion.output, '/workflow/' + run.index + '/output')
        } catch (error) {
          return this.fail(run, diagnostic(error, 'INVALID_OUTPUT'), elapsedMs)
        }
        Object.defineProperty(run.outputs, identity.operationId, {
          enumerable: true, writable: true, configurable: true, value: completion.output,
        })
        const completed: EventData = { type: 'operation.succeeded', ...identity, output: completion.output, elapsedMs }
        if (run.index + 1 === run.workflow.workflow.length) {
          run.status = 'succeeded'
          return this.transition(run, completed, { type: 'run.succeeded' })
        }
        run.index++
        run.status = 'queued'
        run.attempt = { id: this.runtime.id() }
        return this.transition(run, completed)
      }
    }
  }

  private fail(run: Run, error: Diagnostic, elapsedMs: number): Run {
    run.error = error
    run.status = 'failed'
    return this.transition(run, { type: 'operation.failed', ...this.operation(run), error, elapsedMs }, { type: 'run.failed', error })
  }
}

export class MemoryRunStore implements RunStore {
  private records = new Map<string, Run>()
  private history = new Map<string, RunEvent[]>()
  private cancellations = new Set<string>()

  get(id: string): Run | undefined { return structuredClone(this.records.get(id)) }
  events(id: string): RunEvent[] { return structuredClone(this.history.get(id) ?? []) }
  active(): string[] { return [...this.records.values()].filter(run => run.status === 'running').map(run => run.id) }
  requestCancellation(id: string): void { this.cancellations.add(id) }
  cancellationRequested(id: string): boolean { return this.cancellations.has(id) }
  save(previousSequence: number, next: Run, events: RunEvent[]): void {
    if ((this.records.get(next.id)?.sequence ?? 0) !== previousSequence) problem('RUN_CONFLICT', 'Run state changed.')
    this.records.set(next.id, structuredClone(next))
    this.history.set(next.id, [...(this.history.get(next.id) ?? []), ...structuredClone(events)])
    if (next.status !== 'queued' && next.status !== 'running') this.cancellations.delete(next.id)
  }
}
