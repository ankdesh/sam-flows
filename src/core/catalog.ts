import { createHash } from 'node:crypto'
import { accessSync, constants, existsSync, lstatSync, readFileSync, readdirSync, realpathSync, statSync } from 'node:fs'
import { isAbsolute, join, relative, resolve, sep } from 'node:path'
import { fileURLToPath } from 'node:url'
import { isAlias, isMap, isScalar, parseDocument, visit } from 'yaml'
import { Ajv } from 'ajv'
import { canonical } from '../contracts/validation.js'
import { problem, type Schema } from '../contracts/types.js'

export const root = fileURLToPath(new URL('../../', import.meta.url))
const APPLICATION_ID = /^[a-z][a-z0-9-]{0,79}$/
const validator = new Ajv({ strict: false, ownProperties: true, addUsedSchema: false })
const checks = new WeakMap<Schema, ReturnType<typeof validator.compile>>()
const schemas = new Map<string, Schema>()

export function schema(name: string): Schema {
  let value = schemas.get(name)
  if (!value) {
    value = JSON.parse(readFileSync(join(root, 'schemas/v2', name + '.schema.json'), 'utf8')) as Schema
    schemas.set(name, value)
  }
  return value
}

export function check(contract: Schema, value: unknown, label: string): void {
  canonical(value)
  let validate = checks.get(contract)
  if (!validate) {
    validate = validator.compile(contract)
    checks.set(contract, validate)
  }
  if (!validate(value)) problem('SCHEMA', label + ': ' + validator.errorsText(validate.errors))
}

export function yaml(source: string): unknown {
  if (Buffer.byteLength(source) > 256 * 1024) problem('YAML', 'YAML exceeds 256 KiB.')
  const doc = parseDocument(source, { version: '1.2', strict: true, uniqueKeys: true })
  if (doc.errors.length || doc.warnings.length) problem('YAML', (doc.errors[0] ?? doc.warnings[0]).message)
  if (doc.directives?.yaml.version !== '1.2') problem('YAML', 'Use YAML 1.2.')
  visit(doc, { Node(_key, node) {
    if (isAlias(node) || ('anchor' in node && node.anchor) || ('tag' in node && node.tag)) {
      problem('YAML', 'YAML aliases, anchors, and tags are unsupported.')
    }
    if (isMap(node) && node.items.some(pair => !isScalar(pair.key) || typeof pair.key.value !== 'string')) {
      problem('YAML', 'Every mapping key must be a string.')
    }
  } })
  return doc.toJS({ maxAliasCount: 0 })
}

export function digest(bytes: Buffer | string): string {
  return 'sha256:' + createHash('sha256').update(bytes).digest('hex')
}

export function localFile(directory: string, name: string): string {
  const base = realpathSync(directory)
  if (isAbsolute(name) || name.split(/[\\/]/).includes('..')) problem('FILE_REFERENCE', 'Invalid relative file: ' + name)
  const path = resolve(base, name)
  if (!existsSync(path)) problem('FILE_REFERENCE', 'Missing file: ' + path)
  const real = realpathSync(path)
  const rel = relative(base, real)
  if (rel === '..' || rel.startsWith('..' + sep) || isAbsolute(rel) || !statSync(real).isFile()) {
    problem('FILE_REFERENCE', 'Expected a regular file inside ' + base + ': ' + name)
  }
  return real
}

export type Operation = {
  id: string; executor: string; inputs: Schema; outputs: Schema; hyperparameters: Schema
  derivedParameters: Schema; timeoutMs: number; retrySafe: boolean; directory: string
}

export type Executor = {
  id: string; runtime: 'python' | 'node' | 'native'; entry: string; files?: string[]; arguments?: string[]
  model?: boolean; programVerifier?: string; directory: string
}

export function validateExecutor(executor: Executor): void {
  const entry = localFile(executor.directory, executor.entry)
  if (executor.runtime === 'native') {
    try { accessSync(entry, constants.X_OK) }
    catch { problem('EXECUTOR_ENTRY', 'Native entry is not executable: ' + entry) }
  }
  if (executor.programVerifier &&
      (executor.runtime !== 'python' || !executor.files?.includes(executor.programVerifier))) {
    problem('EXECUTOR_ENTRY', 'Declare the Python program verifier in executor files.')
  }
  for (const file of executor.files ?? []) localFile(executor.directory, file)
}

export function validateOperation(operation: Operation): void {
  for (const contract of [operation.inputs, operation.outputs, operation.hyperparameters, operation.derivedParameters]) {
    if (contract.type !== 'object' || !validator.validateSchema(contract)) {
      problem('CATALOG_CONTRACT', 'Invalid object contract for ' + operation.id)
    }
  }
}

export class CatalogV2 {
  constructor(
    readonly directory = resolve(process.env.WORKFLOW_CATALOG ?? process.env.WORKFLOW_ROOT ?? root),
    readonly applicationRoot = resolve(process.env.WORKFLOW_ROOT ?? root, 'applications'),
  ) {}

  applicationOperations(id: string): string {
    const directory = join(this.applicationRoot, id)
    if (!APPLICATION_ID.test(id) ||
        !existsSync(directory) || !statSync(directory).isDirectory() ||
        realpathSync(directory) !== join(realpathSync(this.applicationRoot), id)) {
      problem('APPLICATION', 'Unknown or invalid application: ' + id)
    }
    const operations = join(directory, 'operations')
    const stat = lstatSync(operations, { throwIfNoEntry: false })
    if (stat && !stat.isDirectory()) {
      problem('APPLICATION', 'Invalid operation directory for application: ' + id)
    }
    return operations
  }

  /** List application IDs that exist under applicationRoot with an operations folder. */
  applications(): string[] {
    if (!existsSync(this.applicationRoot)) return []
    const rootReal = realpathSync(this.applicationRoot)
    return readdirSync(this.applicationRoot, { withFileTypes: true })
      .filter(item => item.isDirectory() && !item.name.startsWith('.') && APPLICATION_ID.test(item.name))
      .filter(item => {
        const directory = join(this.applicationRoot, item.name)
        return realpathSync(directory) === join(rootReal, item.name) && existsSync(join(directory, 'operations'))
      })
      .map(item => item.name)
      .sort()
  }

  private load<T extends { id: string; directory: string }>(
    kind: 'operation' | 'executor', base = join(this.directory, kind + 's'),
  ): Map<string, T> {
    const entries = new Map<string, T>()
    for (const item of readdirSync(base, { withFileTypes: true })) {
      if (!item.isDirectory() || item.name.startsWith('.')) continue
      const directory = join(base, item.name)
      const manifest = yaml(readFileSync(localFile(directory, kind + '.yaml'), 'utf8'))
      check(schema(kind), manifest, kind + ' ' + item.name)
      const value = { ...(manifest as T), directory }
      if (entries.has(value.id)) problem('CATALOG_DUPLICATE', 'Duplicate ' + kind + ' ID: ' + value.id)
      entries.set(value.id, value)
    }
    return entries
  }

  private validateEntries(operations: Map<string, Operation>, executors: Map<string, Executor>): void {
    for (const executor of executors.values()) validateExecutor(executor)
    for (const operation of operations.values()) {
      if (!executors.has(operation.executor)) problem('CATALOG_REFERENCE', 'Missing executor: ' + operation.executor)
      validateOperation(operation)
    }
  }

  read(application?: string) {
    const executors = this.load<Executor>('executor')
    const operations = this.load<Operation>('operation')
    if (application !== undefined) {
      const directory = this.applicationOperations(application)
      if (existsSync(directory)) {
        for (const [id, operation] of this.load<Operation>('operation', directory)) {
          if (operations.has(id)) problem('CATALOG_DUPLICATE', 'Duplicate operation ID: ' + id)
          operations.set(id, operation)
        }
      }
    }
    this.validateEntries(operations, executors)
    return { operations, executors }
  }

  /** Return shared catalog entries and each application's scoped operations separately. */
  readHierarchy() {
    const executors = this.load<Executor>('executor')
    const operations = this.load<Operation>('operation')
    this.validateEntries(operations, executors)
    const applications = new Map<string, Map<string, Operation>>()
    for (const application of this.applications()) {
      const directory = this.applicationOperations(application)
      const scoped = existsSync(directory) ? this.load<Operation>('operation', directory) : new Map<string, Operation>()
      for (const id of scoped.keys()) {
        if (operations.has(id)) problem('CATALOG_DUPLICATE', 'Duplicate operation ID: ' + id)
      }
      this.validateEntries(scoped, executors)
      applications.set(application, scoped)
    }
    return { operations, executors, applications }
  }
}
