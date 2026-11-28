import { Ajv, type ValidateFunction } from 'ajv'
import { isAlias, isMap, isScalar, parseDocument, stringify, visit } from 'yaml'
import { problem, type Document, type Json, type Manifest, type Schema, type Values } from './types.js'
import workflowSchema from '../../schemas/workflow.schema.json' with { type: 'json' }
import executorSchema from '../../schemas/executor.schema.json' with { type: 'json' }
import completionSchema from '../../schemas/execution-completion.schema.json' with { type: 'json' }

const MAX_BYTES = 256 * 1024
const ajv = new Ajv({ strict: true, allErrors: true, ownProperties: true, addUsedSchema: false })
const compiled = new WeakMap<Schema, ValidateFunction>()

export function validate(schema: Schema, value: unknown, path: string): void {
  let check = compiled.get(schema)
  if (!check) {
    check = ajv.compile(schema)
    compiled.set(schema, check)
  }
  if (!check(value)) {
    const detail = check.errors?.find(error => error.keyword !== 'oneOf')
    problem('SCHEMA', ajv.errorsText(check.errors, { dataVar: path }), path + (detail?.instancePath ?? ''))
  }
}

export function validateManifest(value: unknown): asserts value is Manifest {
  validate(executorSchema, value, '/executor')
  const manifest = value as Manifest
  if (manifest.resolverUsesModel && !manifest.hasResolver) {
    problem('EXECUTOR_CONTRACT', 'An executor without a resolver cannot declare resolver model use.', '/executor/resolverUsesModel')
  }
  for (const key of ['hyperparameterSchema', 'inputSchema', 'outputSchema'] as const) {
    const schema = manifest[key]
    if (key !== 'outputSchema' && schema.type !== 'object') {
      problem('EXECUTOR_CONTRACT', 'Declare an object schema at ' + key, '/executor/' + key)
    }
    try {
      ajv.compile(schema)
    } catch (error) {
      problem('EXECUTOR_CONTRACT', (error as Error).message, '/executor/' + key)
    }
  }
}
export function validateCompletion(value: unknown): void { validate(completionSchema, value, '/completion') }

export function checkJson(value: unknown, path = '', depth = 0): asserts value is Json {
  if (depth > 32) problem('LIMIT', 'JSON nesting exceeds 32 levels.', path)
  if (value === null || typeof value === 'string' || typeof value === 'boolean') return
  if (typeof value === 'number' && Number.isFinite(value) && (!Number.isInteger(value) || Number.isSafeInteger(value))) return
  if (Array.isArray(value)) {
    for (const [i, entry] of value.entries()) checkJson(entry, path + '/' + i, depth + 1)
    return
  }
  if (typeof value === 'object' && (Object.getPrototypeOf(value) === Object.prototype || Object.getPrototypeOf(value) === null)) {
    for (const [key, entry] of Object.entries(value)) checkJson(entry, path + '/' + key, depth + 1)
    return
  }
  problem('JSON_VALUE', 'Expected a portable JSON value.', path)
}

export function canonical(value: unknown): string {
  checkJson(value)
  const sort = (entry: Json): Json => {
    if (Array.isArray(entry)) return entry.map(sort)
    if (entry === null || typeof entry !== 'object') return entry
    return Object.fromEntries(Object.keys(entry).sort().map(key => [key, sort(entry[key])]))
  }
  const json = JSON.stringify(sort(value))
  if (new TextEncoder().encode(json).length > MAX_BYTES) problem('LIMIT', 'JSON exceeds 256 KiB.')
  return json
}

function shape(value: unknown): Document {
  if (value === null || typeof value !== 'object' || Array.isArray(value) || !Object.hasOwn(value, 'schemaVersion')) {
    problem('WORKFLOW_VERSION', 'Use the version 1 workflow mapping. Convert any legacy saf-wfs YAML first.', '/schemaVersion')
  }
  canonical(value)
  validate(workflowSchema, value, '')
  const document = value as Document
  const previous = new Set<string>()
  for (const [index, operation] of document.workflow.entries()) {
    const path = '/workflow/' + index
    if (previous.has(operation.id)) problem('DUPLICATE_OPERATION', 'Duplicate operation ' + operation.id, path + '/id')
    for (const [key, input] of Object.entries(operation.inputs)) {
      if ('fromOperation' in input && !previous.has(input.fromOperation)) {
        problem('OUTPUT_LINK', 'An input must reference an earlier operation.', path + '/inputs/' + key)
      }
    }
    previous.add(operation.id)
  }
  return document
}

export function parseYaml(source: string): Document {
  if (new TextEncoder().encode(source).length > MAX_BYTES) problem('LIMIT', 'YAML exceeds 256 KiB.')
  const parsed = parseDocument(source, { version: '1.2', strict: true, uniqueKeys: true })
  if (parsed.errors.length || parsed.warnings.length) {
    problem('YAML', (parsed.errors[0] ?? parsed.warnings[0]).message)
  }
  if (parsed.directives?.yaml.version !== '1.2') problem('YAML', 'Use YAML 1.2.')
  visit(parsed, {
    Node(_key, node) {
      if (isAlias(node) || ('anchor' in node && node.anchor) || ('tag' in node && node.tag)) {
        problem('YAML', 'YAML aliases, anchors, and tags are unsupported.')
      }
      if (isMap(node) && node.items.some(pair => !isScalar(pair.key) || typeof pair.key.value !== 'string')) {
        problem('YAML', 'Every YAML mapping key must be a string.')
      }
    },
  })
  return shape(parsed.toJS({ maxAliasCount: 0 }))
}

export function printYaml(document: Document): string { return stringify(document, { aliasDuplicateObjects: false }) }
export function validateDocument(value: unknown): Document { return shape(value) }

export function readPointer(value: Json, pointer: string): Json {
  for (const token of pointer ? pointer.slice(1).split('/') : []) {
    const key = token.replace(/~1/g, '/').replace(/~0/g, '~')
    if (value === null || typeof value !== 'object' ||
      (Array.isArray(value) && !/^(0|[1-9][0-9]*)$/.test(key)) || !Object.hasOwn(value, key)) {
      problem('OUTPUT_LINK', 'Output has no value at ' + pointer, pointer)
    }
    value = (value as Values)[key]
  }
  return value
}
