import { mkdirSync, readdirSync, readFileSync, realpathSync, lstatSync, existsSync } from 'node:fs'
import { basename, dirname, join, resolve } from 'node:path'
import { stringify } from 'yaml'
import { diagnostic, problem } from '../contracts/types.js'
import { canonical } from '../contracts/validation.js'
import { atomicWrite, fingerprint } from '../host/files.js'
import { CatalogV2, check, digest, localFile, schema } from '../core/catalog.js'
import { inspect, readWorkflow, type Workflow } from '../core/definition.js'
import { buildSources } from '../workers/build.js'
import { graphDiagnostics, type Contract } from './graph.js'

export type Layout = Record<string, { x: number; y: number; label?: string }>
export type Draft = { workflow: Workflow; layout: Layout; review?: string[] }
export type InspectedFile = { name: string; size: number; content?: string; truncated?: boolean; binary?: boolean }
type DraftRecord = Draft & { savedRevision: string | null; savedLayout: Layout; acceptedProposals?: string[] }
const MAX_INSPECT_BYTES = 128 * 1024
const identifier = /^[a-zA-Z][a-zA-Z0-9_.-]{0,79}$/
const keyPattern = /^(?:[a-zA-Z0-9_-][a-zA-Z0-9_.-]*\/)*[a-zA-Z0-9_-][a-zA-Z0-9_.-]*\.ya?ml$/i
const hash = (value: unknown) => fingerprint(canonical(value))
export const semanticRevision = (workflow: Workflow) => hash(workflow)
export const yamlText = (draft: Draft) => stringify(
  Object.keys(draft.layout).length ? { ...draft.workflow, layout: draft.layout } : draft.workflow,
  { aliasDuplicateObjects: false },
)

export function checkDraftWorkflow(workflow: Workflow) {
  if (Object.hasOwn(workflow, 'layout')) problem('EDITOR_LAYOUT', 'Send layout outside the workflow draft.')
  if (!Array.isArray(workflow.workflow)) problem('EDITOR_DRAFT', 'Provide an array of workflow steps.')
  check(schema('workflow'), {
    ...workflow, entry: workflow.entry || 'Pending', workflow: workflow.workflow.length ? workflow.workflow :
      [{ id: 'Pending', operation: 'Pending' }],
  }, 'workflow draft')
  if (new Set(workflow.workflow.map(step => step.id)).size !== workflow.workflow.length) problem('STEP_DUPLICATE', 'Choose a unique step ID.')
}

function positions(value: unknown, workflow: Workflow): Layout {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return {}
  const result: [string, Layout[string]][] = []
  const names = new Set<string>()
  const list = value as Layout
  for (const { id } of workflow.workflow) {
    const position = Object.hasOwn(list, id) ? list[id] : undefined
    if (position && Number.isFinite(position.x) && Number.isFinite(position.y)) {
      const entry: Layout[string] = { x: position.x, y: position.y }
      const label = typeof position.label === 'string' ? position.label.trim() : ''
      if (label && label.length <= 80 && !/[\x00-\x1f\x7f]/.test(label) && !names.has(label.toLowerCase())) {
        names.add(label.toLowerCase())
        entry.label = label
      }
      result.push([id, entry])
    }
  }
  return Object.fromEntries(result)
}

export class Drafts {
  constructor(readonly workspace: string, readonly state: string, readonly catalog: CatalogV2) {
    mkdirSync(workspace, { recursive: true })
    mkdirSync(state, { recursive: true, mode: 0o700 })
  }

  path(key: string): string {
    if (!keyPattern.test(key)) problem('WORKFLOW_KEY', 'Select a workflow within the workspace.')
    let path = this.workspace
    for (const part of key.split('/')) {
      path = join(path, part)
      if (existsSync(path) && lstatSync(path).isSymbolicLink()) problem('WORKFLOW_KEY', 'Select a regular workflow path.')
    }
    return path
  }

  private recordPath(key: string) { return join(this.state, hash(key).slice(7) + '.json') }
  private write(key: string, record: DraftRecord) { atomicWrite(this.recordPath(key), JSON.stringify({ key, ...record })) }

  keys(): string[] {
    const keys = new Set<string>()
    const walk = (directory: string, prefix: string) => {
      for (const item of readdirSync(directory, { withFileTypes: true })) {
        if (item.name.startsWith('.')) continue
        const key = prefix + item.name
        if (item.isDirectory()) walk(join(directory, item.name), key + '/')
        if (item.isFile() && keyPattern.test(key)) {
          try { readWorkflow(readFileSync(this.path(key), 'utf8')); keys.add(key) } catch { /* Other YAML files are not workflow documents. */ }
        }
      }
    }
    walk(this.workspace, '')
    for (const file of readdirSync(this.state)) {
      if (/^[0-9a-f]{64}\.json$/.test(file)) keys.add(JSON.parse(readFileSync(join(this.state, file), 'utf8')).key)
    }
    return [...keys].sort()
  }

  create(key: string, id?: string, application?: string) {
    const path = this.path(key)
    const stem = basename(key).replace(/\.ya?ml$/i, '')
    id ??= (/^[a-zA-Z]/.test(stem) ? stem : 'workflow-' + stem).slice(0, 80)
    if (!identifier.test(id)) problem('WORKFLOW_ID', 'Enter a valid workflow ID.')
    if (application !== undefined) this.catalog.applicationOperations(application)
    if (existsSync(path) || existsSync(this.recordPath(key))) problem('WORKFLOW_EXISTS', 'Choose another workflow file.')
    const workflow: Workflow = {
      schemaVersion: 2, kind: 'template', id, ...(application ? { application } : {}), info: {}, entry: '',
      inputs: { type: 'object', properties: {}, additionalProperties: false }, workflow: [],
    }
    this.write(key, { workflow, layout: {}, savedRevision: null, savedLayout: {} })
    return this.get(key)
  }

  private disk(key: string) {
    const path = this.path(key)
    if (!existsSync(path)) return
    const { workflow, layout } = readWorkflow(readFileSync(path, 'utf8'))
    return { workflow, layout: positions(layout, workflow) }
  }

  private load(key: string): DraftRecord {
    const disk = this.disk(key)
    const current = disk ? semanticRevision(disk.workflow) : null
    const path = this.recordPath(key)
    if (!existsSync(path)) {
      if (!disk) problem('UNKNOWN_WORKFLOW', 'Open or create the workflow first.')
      return { ...disk, savedRevision: current, savedLayout: disk.layout }
    }
    const record = JSON.parse(readFileSync(path, 'utf8')) as DraftRecord
    if (current !== record.savedRevision) {
      const draftRevision = semanticRevision(record.workflow)
      if (!disk || (draftRevision !== current && draftRevision !== record.savedRevision)) {
        problem('STALE_SOURCE', 'The saved YAML changed while this draft had unsaved edits.')
      }
      const replaced = { ...disk, savedRevision: current, savedLayout: disk.layout, acceptedProposals: record.acceptedProposals }
      this.write(key, replaced)
      return replaced
    }
    if (disk && hash(record.savedLayout) !== hash(disk.layout) && hash(record.layout) === hash(record.savedLayout)) {
      return { ...record, layout: disk.layout, savedLayout: disk.layout }
    }
    return record
  }

  private snapshot(key: string, record: DraftRecord) {
    const { workflow, layout, review = [], savedRevision, savedLayout } = record
    return {
      key, workflow, layout, review, savedRevision,
      revision: semanticRevision(workflow),
      version: hash({ workflow, layout, review }),
      dirty: savedRevision !== semanticRevision(workflow) || hash(layout) !== hash(savedLayout),
    }
  }

  get(key: string) { return this.snapshot(key, this.load(key)) }

  update(key: string, draft: Draft, version: string, acceptedProposal?: string) {
    const record = this.load(key)
    if (version !== this.snapshot(key, record).version) problem('STALE_DRAFT', 'Reopen the workflow before applying this edit.')
    const { workflow } = draft
    checkDraftWorkflow(workflow)
    const review = draft.review ?? []
    if (!Array.isArray(review) || review.some(item => typeof item !== 'string')) problem('REVIEW', 'Expected transition references.')
    const updated = { ...record, workflow, layout: positions(draft.layout, workflow), review }
    if (acceptedProposal) updated.acceptedProposals = [...(record.acceptedProposals ?? []), acceptedProposal]
    this.write(key, updated)
    return this.snapshot(key, updated)
  }

  wasAccepted(key: string, proposalId: string) {
    return this.load(key).acceptedProposals?.includes(proposalId) ?? false
  }

  save(key: string, version: string) {
    const record = this.load(key)
    const snapshot = this.snapshot(key, record)
    if (version !== snapshot.version) problem('STALE_DRAFT', 'Reopen the workflow before saving.')
    const path = this.path(key)
    const source = yamlText(record)
    inspect(source, this.catalog, dirname(path))
    const diagnostics = graphDiagnostics(record.workflow, this.contracts(record.workflow.application).operations, record.review)
    if (diagnostics.length) problem('INVALID_GRAPH', diagnostics[0].message, diagnostics[0].target)
    const disk = this.disk(key)
    if (disk && hash(disk.layout) !== hash(record.savedLayout)) problem('STALE_LAYOUT', 'The saved layout changed. Reopen the workflow before saving.')
    mkdirSync(dirname(path), { recursive: true })
    atomicWrite(path, source)
    const saved = { ...record, savedRevision: snapshot.revision, savedLayout: record.layout }
    this.write(key, saved)
    return this.snapshot(key, saved)
  }

  saved(key: string, revision: string) {
    const path = this.path(key)
    if (!existsSync(path)) problem('SAVE_REQUIRED', 'Save the workflow first.')
    const source = readFileSync(path, 'utf8')
    const workflow = inspect(source, this.catalog, dirname(path))
    if (semanticRevision(workflow) !== revision) problem('STALE_SOURCE', 'The saved workflow changed. Open the latest revision.')
    return { path, source, workflow }
  }

  private strip<T extends { directory: string }>(entries: Iterable<T>) {
    return [...entries].map(({ directory: _, ...entry }) => entry)
  }

  private readInspectFile(directory: string, name: string): InspectedFile {
    const filePath = localFile(directory, name)
    const buffer = readFileSync(filePath)
    if (buffer.includes(0)) return { name, size: buffer.length, binary: true }
    const truncated = buffer.length > MAX_INSPECT_BYTES
    const slice = truncated ? buffer.subarray(0, MAX_INSPECT_BYTES) : buffer
    return { name, size: buffer.length, content: slice.toString('utf8'), truncated }
  }

  private listDirectoryFiles(directory: string, manifestName: string, extraNames: string[] = []): InspectedFile[] {
    const names = new Set<string>()
    for (const item of readdirSync(directory, { withFileTypes: true })) {
      if (!item.name.startsWith('.') && !item.isSymbolicLink() && item.isFile()) names.add(item.name)
    }
    for (const candidate of extraNames) {
      if (candidate && existsSync(join(directory, candidate))) names.add(candidate)
    }
    const ordered = [...names].sort((a, b) => (a === manifestName ? -1 : b === manifestName ? 1 : a.localeCompare(b)))
    return ordered.map(name => this.readInspectFile(directory, name))
  }

  /** Return read-only operation contract, operation folder files, and referenced executor files. */
  operationDetails(operationId: string, application?: string) {
    if (!identifier.test(operationId)) problem('UNKNOWN_OPERATION', 'Unknown operation: ' + operationId)
    const { operations, executors } = this.catalog.read(application)
    const operation = operations.get(operationId)
    if (!operation) problem('UNKNOWN_OPERATION', 'Unknown operation: ' + operationId)
    const executor = executors.get(operation.executor)
    if (!executor) problem('CATALOG_REFERENCE', 'Missing executor: ' + operation.executor)
    const sharedRoot = realpathSync(join(this.catalog.directory, 'operations'))
    const scope = realpathSync(dirname(operation.directory)) === sharedRoot ? 'shared' : 'application'
    const { directory: operationDirectory, ...operationContract } = operation
    const { directory: executorDirectory, ...executorManifest } = executor
    const sourceEntry = Object.hasOwn(buildSources, executor.entry) ? buildSources[executor.entry] : undefined
    const executorCandidates = [sourceEntry, executor.entry, executor.programVerifier, ...(executor.files ?? [])].filter(
      (value): value is string => Boolean(value),
    )
    return {
      scope,
      application: scope === 'application' ? (application ?? null) : null,
      operation: operationContract as Contract,
      operationFiles: this.listDirectoryFiles(operationDirectory, 'operation.yaml'),
      executor: executorManifest,
      executorFiles: this.listDirectoryFiles(executorDirectory, 'executor.yaml', executorCandidates),
    }
  }

  /** Return the resolved Python derived-parameter program for a workflow step when present on disk. */
  stepProgram(key: string, stepId: string, paramKey: string) {
    if (!paramKey) problem('UNKNOWN_PROGRAM', 'Specify a derived parameter name.')
    const { workflow } = this.get(key)
    const step = workflow.workflow.find(item => item.id === stepId)
    if (!step) problem('UNKNOWN_STEP', 'Unknown step: ' + stepId)
    const raw = step.derivedParameters?.[paramKey]
    if (!raw || typeof raw !== 'object' || Array.isArray(raw) || raw.kind !== 'python-program' ||
        typeof raw.path !== 'string' || typeof raw.digest !== 'string') {
      problem('UNKNOWN_PROGRAM', 'No resolved Python program for ' + stepId + '/' + paramKey)
    }
    const workflowDir = dirname(this.path(key))
    if (!existsSync(workflowDir)) problem('UNKNOWN_PROGRAM', 'Save the workflow before inspecting resolved program files.')
    const file = this.readInspectFile(workflowDir, raw.path)
    const rawBytes = readFileSync(localFile(workflowDir, raw.path))
    return {
      param: paramKey,
      path: raw.path,
      digest: raw.digest,
      verified: digest(rawBytes) === raw.digest,
      ...file,
    }
  }

  contracts(application?: string) {
    const { operations, executors } = this.catalog.read(application)
    return {
      operations: this.strip(operations.values()) as Contract[],
      executors: this.strip(executors.values()),
    }
  }

  catalogHierarchy() {
    const { operations, executors, applications } = this.catalog.readHierarchy()
    const shared = this.strip(operations.values()) as Contract[]
    return {
      operations: shared,
      executors: this.strip(executors.values()),
      hierarchy: {
        shared,
        applications: Object.fromEntries(
          [...applications.entries()].map(([id, scoped]) => [id, this.strip(scoped.values()) as Contract[]]),
        ),
      },
    }
  }
}

export const editorWorkspace = () => resolve(process.env.WORKFLOW_EDITOR_WORKSPACE ?? 'applications')
