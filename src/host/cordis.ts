import { canonical, validateManifest } from '../contracts/validation.js'
import {
  diagnostic, executorKey, problem, type Catalog, type ExecutionRequest, type Identity, type Json, type Manifest,
  type Outcome, type Resolver, type ResolverRequest, type Transport, type Values,
} from '../contracts/types.js'

type RequestHandler = (request: ExecutionRequest, signal: AbortSignal) => Promise<Outcome | undefined>
type ResolveHandler = (request: ResolverRequest, signal: AbortSignal) => Promise<Values | undefined>
export interface WorkflowCordis {
  workflowCatalog: ExecutorRegistry
  provide(name: string, value: unknown): () => void
  on(name: 'workflow/execute', handler: RequestHandler): () => void
  on(name: 'workflow/resolve', handler: ResolveHandler): () => void
  serial(name: 'workflow/execute', request: ExecutionRequest, signal: AbortSignal): Promise<Outcome | undefined>
  serial(name: 'workflow/resolve', request: ResolverRequest, signal: AbortSignal): Promise<Values | undefined>
  effect(dispose: () => () => void): unknown
}

export class ExecutorRegistry implements Catalog {
  private entries = new Map<string, Manifest>()
  register(value: Manifest): () => void {
    canonical(value)
    validateManifest(value)
    const manifest = structuredClone(value)
    const key = executorKey(manifest.identity)
    if (this.entries.has(key)) problem('DUPLICATE_EXECUTOR', 'Duplicate registration for ' + key)
    this.entries.set(key, manifest)
    return () => { if (this.entries.get(key) === manifest) this.entries.delete(key) }
  }
  describe(identity: Identity): Manifest {
    const manifest = this.entries.get(executorKey(identity))
    if (!manifest) problem('UNKNOWN_EXECUTOR', 'Executor is unavailable: ' + executorKey(identity))
    return structuredClone(manifest)
  }
  list(): Manifest[] { return structuredClone([...this.entries.values()]) }
}

export interface ExecutorPlugin {
  manifest: Manifest
  execute(request: ExecutionRequest, signal: AbortSignal): Json | Promise<Json>
  resolve?(request: ResolverRequest, signal: AbortSignal): Values | Promise<Values>
}

export function registerExecutor(ctx: WorkflowCordis, plugin: ExecutorPlugin): void {
  const { manifest } = plugin
  if (!!plugin.resolve !== manifest.hasResolver) problem('EXECUTOR_CONTRACT', 'Resolver registration differs from manifest.')
  const key = executorKey(manifest.identity)
  ctx.effect(() => ctx.workflowCatalog.register(manifest))
  ctx.on('workflow/execute', async (request, signal) => {
    if (executorKey(request.executor) !== key) return
    try {
      return { status: 'succeeded', output: await plugin.execute(request, signal) }
    } catch (error) {
      if (signal.aborted) return {
        status: signal.reason === 'cancel' && error instanceof ConfirmedCancellation ? 'cancelled' : 'interrupted',
        error: diagnostic(error, 'OUTCOME_UNKNOWN'),
      }
      return { status: 'failed', error: diagnostic(error, 'EXECUTOR_FAILED') }
    }
  })
  ctx.on('workflow/resolve', async (request, signal) => {
    if (executorKey(request.executor) !== key || !plugin.resolve) return
    return await plugin.resolve(request, signal)
  })
}

export class ConfirmedCancellation extends Error {}

export class CordisAdapter implements Transport, Resolver {
  constructor(private ctx: WorkflowCordis) {}
  async dispatch(request: ExecutionRequest, signal: AbortSignal): Promise<Outcome> {
    this.ctx.workflowCatalog.describe(request.executor)
    const outcome = await this.ctx.serial('workflow/execute', request, signal)
    if (!outcome) problem('MISSING_HANDLER', 'No executor handled ' + executorKey(request.executor))
    return outcome
  }
  async resolve(request: ResolverRequest): Promise<Values> {
    const manifest = this.ctx.workflowCatalog.describe(request.executor)
    const controller = new AbortController()
    let timer: ReturnType<typeof setTimeout> | undefined
    try {
      const value = await Promise.race([
        this.ctx.serial('workflow/resolve', request, controller.signal),
        new Promise<never>((_resolve, reject) => {
          timer = setTimeout(() => {
            controller.abort('timeout')
            reject(new Error('Resolver deadline expired for ' + executorKey(request.executor)))
          }, manifest.timeoutMs)
        }),
      ])
      if (!value) problem('MISSING_RESOLVER', 'No resolver handled ' + executorKey(request.executor))
      return value
    } finally {
      clearTimeout(timer)
    }
  }
}
