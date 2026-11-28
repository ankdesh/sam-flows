export type Json = null | boolean | number | string | Json[] | Values
export interface Values { [key: string]: Json }
export type Identity = { id: string; version: string }
export type Schema = Record<string, unknown>
export type Literal = { value: Json }
export type InputBinding = Literal | { fromOperation: string; pointer: string }
export type HyperparameterBinding = Literal | { workflowHyperparameter: string }
type Operation = { id: string; executor: Identity; inputs: Record<string, InputBinding> }
export type TemplateOperation = Operation & { hyperparameters: Record<string, HyperparameterBinding>; resolve?: true }
export type ResolvedOperation = Operation & { hyperparameters: Values }
type Workflow = { schemaVersion: 1; id: string; info: { description?: string; tags?: string[] } }
export type Template = Workflow & {
  kind: 'template'
  hyperparameters: Record<string, { type: string; default?: Json }>
  workflow: TemplateOperation[]
}
export type Resolved = Workflow & { kind: 'resolved'; sourceTemplateDigest: string; workflow: ResolvedOperation[] }
export type Document = Template | Resolved
export type Manifest = {
  identity: Identity
  hyperparameterSchema: Schema
  inputSchema: Schema
  outputSchema: Schema
  hasResolver: boolean
  resolverUsesModel: boolean
  executionUsesModel: boolean
  timeoutMs: number
  retrySafe: boolean
}
export type Diagnostic = { code: string; message: string; path?: string }
export type ResolverRequest = { executor: Identity; hyperparameters: Values; context: Values }
export type ExecutionRequest = {
  schemaVersion: 1
  runId: string
  operationId: string
  attemptId: string
  operationKey: string
  executor: Identity
  hyperparameters: Values
  inputs: Values
}
export type Outcome =
  | { status: 'succeeded'; output: Json }
  | { status: 'failed' | 'interrupted' | 'cancelled'; error: Diagnostic }
export type Completion = Pick<ExecutionRequest, 'schemaVersion' | 'runId' | 'operationId' | 'attemptId'> & Outcome
export type EventType = 'run.accepted' | 'operation.requested' | 'operation.succeeded' | 'operation.failed' |
  'run.interrupted' | 'run.succeeded' | 'run.failed' | 'run.cancelled' | 'run.abandoned'
export type RunEvent = {
  schemaVersion: 1; eventId: string; sequence: number; timestamp: string; runId: string; type: EventType
  operationId?: string; attemptId?: string; executor?: Identity; workflowDigest?: string
  error?: Diagnostic; output?: Json; elapsedMs?: number
}
export interface Catalog {
  describe(identity: Identity): Manifest
  list(): Manifest[]
}
export interface Resolver { resolve(request: ResolverRequest): Promise<Values> }
export interface Transport { dispatch(request: ExecutionRequest, signal: AbortSignal): Promise<Outcome> }
export type Fingerprint = (canonical: string) => string

export class WorkflowError extends Error {
  constructor(readonly diagnostic: Diagnostic) { super(diagnostic.message) }
}

export function problem(code: string, message: string, path?: string): never {
  throw new WorkflowError({ code, message, ...(path === undefined ? {} : { path }) })
}
export function diagnostic(error: unknown, code = 'INTERNAL'): Diagnostic {
  return error instanceof WorkflowError ? error.diagnostic :
    { code, message: error instanceof Error ? error.message : String(error) }
}
export function executorKey(identity: Identity): string { return identity.id + '@' + identity.version }
