import { randomUUID } from 'node:crypto'
import { existsSync, lstatSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, realpathSync, renameSync, rmSync, writeFileSync } from 'node:fs'
import { basename, join } from 'node:path'
import { diagnostic, executorKey, problem, type Catalog, type Identity, type Manifest } from '../contracts/types.js'
import { canonical, parseYaml, validateManifest } from '../contracts/validation.js'
import { inspect } from '../core/workflow.js'
import { atomicWrite, fingerprint } from './files.js'

type WorkflowArtifact = { kind: 'workflow'; yaml: string }
type ExecutorArtifact = { kind: 'executor'; manifest: Manifest; source: string; fixture: string }
type Artifact = WorkflowArtifact | ExecutorArtifact
type Draft = { id: string; workspace: string; revision: string; digest: string; artifact: Artifact }
type Receipt = { id: string; digest: string; revision: string; path: string }

function ensureDirectory(path: string): string {
  mkdirSync(path, { recursive: true, mode: 0o700 })
  if (!lstatSync(path).isDirectory()) problem('WORKSPACE', 'Expected a workspace directory: ' + path)
  return path
}

export class Drafts {
  private workspace: string
  private records: string
  private workflows: string
  private executors: string

  constructor(directory: string, private catalog: Catalog) {
    this.workspace = realpathSync(ensureDirectory(directory))
    this.records = ensureDirectory(join(this.workspace, '.drafts'))
    this.workflows = ensureDirectory(join(this.workspace, 'workflows'))
    this.executors = ensureDirectory(join(this.workspace, 'executors'))
  }

  private readDigestTree(path: string): string {
    const stat = lstatSync(path)
    if (stat.isFile()) return fingerprint(readFileSync(path, 'utf8'))
    if (!stat.isDirectory()) problem('WORKSPACE', 'Unexpected file type in managed workspace.')
    return fingerprint(JSON.stringify(readdirSync(path).filter(name => !name.startsWith('.')).sort()
      .map(name => [name, this.readDigestTree(join(path, name))])))
  }

  revision(): string {
    return fingerprint(this.readDigestTree(this.workflows) + this.readDigestTree(this.executors))
  }

  validate(yaml: string) {
    try {
      const document = parseYaml(yaml)
      const executors = inspect(document, this.catalog)
      return { valid: true, kind: document.kind, executors, diagnostics: [] }
    } catch (error) {
      return { valid: false, diagnostics: [diagnostic(error)] }
    }
  }

  stage(artifact: Artifact) {
    canonical(artifact)
    if (artifact.kind === 'workflow') {
      const result = this.validate(artifact.yaml)
      if (!result.valid) return result
    } else {
      validateManifest(artifact.manifest)
      if (!artifact.source.trim() || !artifact.fixture.trim()) problem('DRAFT', 'Provide implementation and fixture source.')
    }
    const id = randomUUID()
    const draft: Draft = {
      id, workspace: this.workspace, revision: this.revision(), digest: fingerprint(canonical(artifact)), artifact,
    }
    atomicWrite(join(this.records, id + '.json'), JSON.stringify(draft))
    return { id, digest: draft.digest, revision: draft.revision, diagnostics: [] }
  }

  get(id: string): Draft {
    if (!/^[0-9a-f-]{36}$/.test(id)) problem('DRAFT', 'Invalid draft identity.')
    const path = join(this.records, id + '.json')
    if (!existsSync(path) || !lstatSync(path).isFile()) problem('UNKNOWN_DRAFT', 'Draft is unavailable in this workspace.')
    const draft = JSON.parse(readFileSync(path, 'utf8')) as Draft
    if (draft.workspace !== this.workspace || draft.id !== id || draft.digest !== fingerprint(canonical(draft.artifact))) {
      problem('DRAFT_IDENTITY', 'Draft identity or content differs.')
    }
    return draft
  }

  accept(id: string, digest: string, revision: string): Receipt {
    const draft = this.get(id)
    if (draft.digest !== digest || draft.revision !== revision) problem('DRAFT_IDENTITY', 'Draft digest or base revision differs.')
    const receiptPath = join(this.records, id + '.receipt.json')
    if (existsSync(receiptPath)) return JSON.parse(readFileSync(receiptPath, 'utf8')) as Receipt
    const intentPath = join(this.records, id + '.intent.json')
    let path: string
    let files: [string, string][]
    if (draft.artifact.kind === 'workflow') {
      const document = parseYaml(draft.artifact.yaml)
      inspect(document, this.catalog)
      path = join(this.workflows, document.id + '.yaml')
      files = [[path, draft.artifact.yaml]]
    } else {
      const { manifest, source, fixture } = draft.artifact
      path = join(this.executors, executorKey(manifest.identity))
      files = [
        [join(path, 'manifest.json'), JSON.stringify(manifest, null, 2) + '\n'],
        [join(path, 'executor.mjs'), source], [join(path, 'fixture.test.mjs'), fixture],
      ]
    }
    const committed = existsSync(intentPath) && files.every(([target, expected]) =>
      existsSync(target) && lstatSync(target).isFile() && readFileSync(target, 'utf8') === expected)
    if (!committed) {
      if (this.revision() !== revision) problem('STALE_DRAFT', 'Workspace changed. Stage a new draft against the current revision.')
      if (draft.artifact.kind === 'executor' && existsSync(path)) {
        problem('EXECUTOR_EXISTS', 'Use a new version for a changed executor.')
      }
      atomicWrite(intentPath, JSON.stringify({ id, digest, revision }))
      if (draft.artifact.kind === 'workflow') {
        atomicWrite(path, draft.artifact.yaml)
      } else {
        const temporary = mkdtempSync(join(this.executors, '.pending-'))
        try {
          for (const [target, value] of files) writeFileSync(join(temporary, basename(target)), value)
          renameSync(temporary, path)
        } finally { rmSync(temporary, { recursive: true, force: true }) }
      }
    }
    const receipt = { id, digest, revision: this.revision(), path }
    atomicWrite(receiptPath, JSON.stringify(receipt))
    rmSync(intentPath, { force: true })
    return receipt
  }

  status(id: string) {
    const { digest, revision, artifact } = this.get(id)
    const path = join(this.records, id + '.receipt.json')
    const receipt = existsSync(path) ? JSON.parse(readFileSync(path, 'utf8')) as Receipt : null
    return { id, digest, revision, kind: artifact.kind, stale: !receipt && revision !== this.revision(), receipt }
  }

  executorPath(identity: Identity): string {
    const key = executorKey(identity)
    if (!/^[A-Za-z][A-Za-z0-9_.-]{0,79}@[0-9]+\.[0-9]+\.[0-9]+(?:-[0-9A-Za-z.-]+)?$/.test(key)) {
      problem('EXECUTOR_IDENTITY', 'Malformed executor identity.')
    }
    const path = join(this.executors, key)
    if (!existsSync(path) || !lstatSync(path).isDirectory()) problem('UNKNOWN_EXECUTOR', 'No accepted source for ' + key)
    return path
  }
}
