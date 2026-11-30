import { randomUUID } from 'node:crypto'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, renameSync, rmSync, lstatSync, writeFileSync } from 'node:fs'
import { basename, join, resolve } from 'node:path'
import { problem } from '../../contracts/types.js'
import { canonical } from '../../contracts/validation.js'
import { atomicWrite } from '../../host/files.js'
import { type CatalogV2, type Executor, type Operation, check, digest, schema, validateExecutor, validateOperation, yaml } from '../../core/catalog.js'
import { inspect, readWorkflow } from '../../core/definition.js'
import { buildExecutor, buildSources } from '../../workers/build.js'

type Draft = {kind: 'workflow' | 'operation' | 'executor'; yaml: string; files?: Record<string, string>}
type Staged = {id: string; digest: string; revision: string; draft: Draft}

function tree(path: string, workflows = false): unknown {
  if (!existsSync(path)) return null
  const stat = lstatSync(path)
  if (stat.isFile()) {
    const source = readFileSync(path)
    if (workflows && /\.ya?ml$/i.test(path)) {
      try { return digest(canonical(readWorkflow(source.toString()).workflow)) } catch { /* Hash invalid drafts as bytes. */ }
    }
    return digest(source)
  }
  if (!stat.isDirectory()) problem('DRAFT_FILE', 'Expected a regular file or directory: ' + path)
  return readdirSync(path).filter(name => !name.startsWith('.')).sort().map(name => [name, tree(join(path, name), workflows)])
}

export class DraftsV2 {
  private readonly records: string
  constructor(private workspace: string, private catalog: CatalogV2) {
    this.records = join(workspace, '.v2-drafts')
    mkdirSync(this.records, { recursive: true })
  }
  private target(draft: Draft): string {
    if (draft.kind === 'workflow') {
      const workflow = inspect(draft.yaml, this.catalog)
      return join(this.workspace, 'workflows', workflow.id + '.' + workflow.kind + '.yaml')
    }
    const manifest = yaml(draft.yaml) as {id: string; executor?: string; entry?: string; files?: string[]}
    check(schema(draft.kind), manifest, draft.kind)
    if (draft.kind === 'operation') {
      validateOperation(manifest as Operation)
      if (!this.catalog.read().executors.has(manifest.executor!)) {
        problem('CATALOG_REFERENCE', 'Accept the executor before using it in an operation.')
      }
    }
    const files = draft.files ?? {}
    for (const [name, source] of Object.entries(files)) {
      if (basename(name) !== name || name.startsWith('.') || ['operation.yaml', 'executor.yaml'].includes(name) ||
          typeof source !== 'string') problem('DRAFT_FILE', 'Use regular, operation-local file names and text source.')
    }
    const entrySource = Object.hasOwn(buildSources, manifest.entry ?? '') ? buildSources[manifest.entry!] : manifest.entry!
    if (draft.kind === 'executor' && ![entrySource, ...(manifest.files ?? [])].every(name => Object.hasOwn(files, name))) {
      problem('DRAFT_FILE', 'Supply the entry point and its declared files.')
    }
    return join(this.catalog.directory, draft.kind + 's', manifest.id)
  }
  private revision(): string {
    return digest(JSON.stringify([tree(join(this.workspace, 'workflows'), true), tree(join(this.catalog.directory, 'operations')),
      tree(join(this.catalog.directory, 'executors'))]))
  }
  stage(draft: Draft) {
    this.target(draft)
    const record: Staged = { id: randomUUID(), digest: digest(canonical(draft)), revision: this.revision(), draft }
    atomicWrite(join(this.records, record.id + '.json'), JSON.stringify(record))
    return { id: record.id, digest: record.digest, revision: record.revision }
  }
  status(id: string) {
    const record = this.read(id)
    const path = join(this.records, id + '.receipt')
    return { id, digest: record.digest, revision: record.revision, kind: record.draft.kind,
      receipt: existsSync(path) ? JSON.parse(readFileSync(path, 'utf8')) : null }
  }
  private read(id: string): Staged {
    if (!/^[a-f0-9-]{36}$/.test(id)) problem('DRAFT_ID', 'Invalid draft ID.')
    const record = JSON.parse(readFileSync(join(this.records, id + '.json'), 'utf8')) as Staged
    if (record.id !== id || digest(canonical(record.draft)) !== record.digest) problem('DRAFT_ID', 'Draft content changed.')
    return record
  }
  accept(id: string, expected: string, revision: string) {
    const record = this.read(id)
    if (record.digest !== expected || record.revision !== revision) problem('DRAFT_ID', 'Draft digest or revision differs.')
    const receipt = join(this.records, id + '.receipt')
    if (existsSync(receipt)) return JSON.parse(readFileSync(receipt, 'utf8'))
    const path = this.target(record.draft)
    const intent = join(this.records, id + '.intent')
    const manifest = record.draft.kind + '.yaml'
    const files = record.draft.kind === 'workflow' ? [[path, record.draft.yaml]] :
      Object.entries({ ...record.draft.files, [manifest]: record.draft.yaml }).map(([name, source]) => [join(path, name), source])
    const committed = existsSync(intent) && files.every(([file, source]) => existsSync(file) && readFileSync(file, 'utf8') === source)
    if (!committed) {
      if (this.revision() !== revision) problem('STALE_DRAFT', 'The workspace or catalog changed. Stage the draft again.')
      atomicWrite(intent, path)
      if (record.draft.kind === 'workflow') {
        mkdirSync(resolve(path, '..'), { recursive: true })
        atomicWrite(path, record.draft.yaml)
      } else {
        if (existsSync(path)) problem('DRAFT_EXISTS', 'Use a new ID for this draft or edit the existing catalog entry directly.')
        const temporary = mkdtempSync(join(resolve(path, '..'), '.pending-'))
        try {
          for (const [file, source] of files) writeFileSync(join(temporary, basename(file)), source)
          if (record.draft.kind === 'executor') {
            buildExecutor(temporary)
            validateExecutor({ ...(yaml(record.draft.yaml) as Executor), directory: temporary })
          }
          renameSync(temporary, path)
        } finally { rmSync(temporary, { recursive: true, force: true }) }
      }
    }
    const result = { id, digest: expected, revision: this.revision(), path }
    atomicWrite(receipt, JSON.stringify(result))
    rmSync(intent, { force: true })
    return result
  }
}
