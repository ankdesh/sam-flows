import { randomUUID, timingSafeEqual } from 'node:crypto'
import { existsSync, mkdirSync, readdirSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import { problem } from '../contracts/types.js'
import { atomicWrite, fingerprint } from '../host/files.js'
import { canonical } from '../contracts/validation.js'
import { check } from '../core/catalog.js'
import type { Route, Step, Workflow } from '../core/definition.js'
import { checkDraftWorkflow, type Drafts } from './draft.js'
import { graphDiagnostics } from './graph.js'

type Settings = Pick<Workflow, 'info' | 'entry' | 'inputs' | 'hyperparameters'>
type Edit = { kind: 'settings'; value: Settings }
  | { kind: 'putStep'; step: Omit<Step, 'transitions'> }
  | { kind: 'removeStep'; id: string }
  | { kind: 'transitions'; source: string; transitions: Route[] }

const id = { type: 'string', pattern: '^[a-zA-Z][a-zA-Z0-9_.-]{0,79}$' }
const object = (properties: object, required: string[]) => ({ type: 'object', properties, required, additionalProperties: false })
const tagged = (kind: Edit['kind'], properties: object, required: string[]) => object({ kind: { const: kind }, ...properties }, ['kind', ...required])
const binding = { oneOf: [
  object({ value: {} }, ['value']),
  ...['workflowInput', 'input', 'output', 'item'].map(key => object({ [key]: { type: 'string' } }, [key])),
] }
const transitions = { type: 'array', items: object({
  to: id, when: object({ pointer: { type: 'string' }, equals: {} }, ['pointer', 'equals']),
  otherwise: { type: 'boolean' }, each: { type: 'string' }, joinKey: binding,
  inputs: { type: 'object', additionalProperties: binding },
}, ['to', 'inputs']) }

export const editSchema = { type: 'array', minItems: 1, maxItems: 100, items: { oneOf: [
  tagged('settings', { value: object({
    info: { type: 'object' }, entry: { type: 'string' }, inputs: { type: 'object' }, hyperparameters: { type: 'object' },
  }, ['info', 'entry', 'inputs']) }, ['value']),
  tagged('putStep', { step: object({
    id, operation: id, hyperparameters: { type: 'object' }, derivedParameters: { type: 'object' },
    inputs: { type: 'object', additionalProperties: binding }, join: object({ required: { type: 'array', items: { type: 'string' } } }, ['required']),
  }, ['id', 'operation']) }, ['step']),
  tagged('removeStep', { id }, ['id']),
  tagged('transitions', { source: id, transitions }, ['source', 'transitions']),
] } }

export const schemaDigest = fingerprint(canonical(editSchema))

function applyEdits(original: Workflow, edits: Edit[]): Workflow {
  const workflow = structuredClone(original)
  for (const edit of edits) {
    if (edit.kind === 'settings') {
      delete workflow.hyperparameters
      Object.assign(workflow, edit.value)
    } else if (edit.kind === 'putStep') {
      const index = workflow.workflow.findIndex(step => step.id === edit.step.id)
      if (index < 0) workflow.workflow.push(edit.step)
      else {
        const transitions = workflow.workflow[index].transitions
        workflow.workflow[index] = { ...edit.step, ...(transitions ? { transitions } : {}) }
      }
    } else if (edit.kind === 'removeStep') {
      if (!workflow.workflow.some(step => step.id === edit.id)) problem('UNKNOWN_STEP', 'The step does not exist.')
      workflow.workflow = workflow.workflow.filter(step => step.id !== edit.id)
      if (workflow.entry === edit.id) workflow.entry = ''
      for (const step of workflow.workflow) {
        if (step.transitions) step.transitions = step.transitions.filter(route => route.to !== edit.id)
      }
    } else {
      const step = workflow.workflow.find(step => step.id === edit.source)
      if (!step) problem('UNKNOWN_STEP', 'The transition source does not exist.')
      step.transitions = edit.transitions
    }
  }
  return workflow
}

export class Proposals {
  private readonly grants = new Map<string, string>()
  constructor(readonly drafts: Drafts, readonly directory: string) {
    mkdirSync(directory, { recursive: true, mode: 0o700 })
  }

  grant(key: string) {
    this.drafts.get(key)
    const credential = randomUUID() + randomUUID()
    this.grants.set(key, credential)
    return { workflowKey: key, credential }
  }

  authorize(key: string, authorization?: string) {
    const secret = this.grants.get(key)
    const received = Buffer.from(authorization ?? '')
    const expected = Buffer.from('Bearer ' + secret)
    if (!secret || received.length !== expected.length || !timingSafeEqual(expected, received)) {
      problem('ASSISTANT_SCOPE', 'The Assistant is not bound to this workflow.')
    }
  }

  preview(key: string, baseRevision: string, digest: string, changeset: unknown) {
    if (digest !== schemaDigest) problem('STALE_SCHEMA', 'Read the current graph edit schema.')
    const draft = this.drafts.get(key)
    if (baseRevision !== draft.revision) problem('STALE_PROPOSAL', 'Read the current draft before proposing changes.')
    check(editSchema, changeset, 'graph edits')
    const edits = changeset as Edit[]
    const workflow = applyEdits(draft.workflow, edits)
    checkDraftWorkflow(workflow)
    const { operations } = this.drafts.contracts(workflow.application)
    const available = new Set(operations.map(operation => operation.id))
    for (const step of workflow.workflow) {
      if (!available.has(step.operation)) problem('UNKNOWN_OPERATION', 'Select an operation from the catalog.')
    }
    const before = new Map(draft.workflow.workflow.map(step => [step.id, step]))
    const after = new Map(workflow.workflow.map(step => [step.id, step]))
    const ids = new Set([...before.keys(), ...after.keys()])
    const changes = [...ids].flatMap(id => {
      const previous = before.get(id) ?? null
      const next = after.get(id) ?? null
      return canonical(previous) === canonical(next) ? [] : [{ id, before: previous, after: next }]
    })
    const settings = ({ workflow: _steps, ...value }: Workflow) => value
    return { baseRevision, workflow, changes, settings: { before: settings(draft.workflow), after: settings(workflow) },
      diagnostics: graphDiagnostics(workflow, operations) }
  }

  private path(key: string, proposalId: string) {
    if (!/^[0-9a-f-]{36}$/.test(proposalId)) problem('PROPOSAL_ID', 'Select a proposal.')
    return join(this.directory, fingerprint(key).slice(7) + '-' + proposalId + '.json')
  }

  stage(key: string, proposalId: string, baseRevision: string, digest: string, edits: unknown) {
    const path = this.path(key, proposalId)
    if (existsSync(path)) {
      const existing = this.read(key, proposalId)
      if (canonical([baseRevision, digest, edits]) !== canonical([existing.baseRevision, existing.digest, existing.edits])) {
        problem('PROPOSAL_EXISTS', 'The proposal ID belongs to different edits.')
      }
      return this.get(key, proposalId)
    }
    this.preview(key, baseRevision, digest, edits)
    atomicWrite(path, JSON.stringify({ proposalId, baseRevision, digest, edits, status: 'pending' }))
    return this.get(key, proposalId)
  }

  private read(key: string, proposalId: string): {
    proposalId: string; baseRevision: string; digest: string; edits: Edit[]; status: 'pending' | 'accepted' | 'dismissed'
  } {
    const path = this.path(key, proposalId)
    if (!existsSync(path)) problem('UNKNOWN_PROPOSAL', 'The proposal is unavailable for this workflow.')
    return JSON.parse(readFileSync(path, 'utf8'))
  }

  get(key: string, proposalId: string) {
    const record = this.read(key, proposalId)
    if (record.status !== 'pending') return record
    if (this.drafts.wasAccepted(key, proposalId)) return { ...record, status: 'accepted' as const }
    if (record.baseRevision !== this.drafts.get(key).revision) return { ...record, status: 'stale' as const }
    return { ...record, preview: this.preview(key, record.baseRevision, record.digest, record.edits) }
  }

  list(key: string) {
    this.drafts.get(key)
    const prefix = fingerprint(key).slice(7) + '-'
    return readdirSync(this.directory).filter(file => file.startsWith(prefix))
      .map(file => this.get(key, file.slice(prefix.length, -5)))
  }

  decide(key: string, proposalId: string, accept: boolean) {
    const record = this.read(key, proposalId)
    if (record.status !== 'pending') return this.drafts.get(key)
    const draft = this.drafts.get(key)
    if (this.drafts.wasAccepted(key, proposalId)) return draft
    if (accept) {
      const preview = this.preview(key, record.baseRevision, record.digest, record.edits)
      const review = draft.review.filter(reference => {
        const [source, index] = reference.split(':')
        const route = (workflow: Workflow) => workflow.workflow.find(step => step.id === source)?.transitions?.[Number(index)] ?? null
        return route(preview.workflow) && canonical(route(preview.workflow)) === canonical(route(draft.workflow))
      })
      return this.drafts.update(key, { workflow: preview.workflow, layout: draft.layout, review }, draft.version, proposalId)
    }
    atomicWrite(this.path(key, proposalId), JSON.stringify({ ...record, status: 'dismissed' }))
    return draft
  }
}
