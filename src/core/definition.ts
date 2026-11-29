import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { tmpdir } from 'node:os'
import { spawnSync } from 'node:child_process'
import { stringify } from 'yaml'
import { type Json, type Schema, type Values, problem } from '../contracts/types.js'
import { canonical, readPointer } from '../contracts/validation.js'
import { atomicWrite } from '../host/files.js'
import { type CatalogV2, type Executor, check, digest, localFile, schema, yaml } from './catalog.js'

export type Binding = { value: Json } | { workflowInput: string } | { input: string } | { output: string } | { item: string }
export type Route = {
  to: string; when?: { pointer: string; equals: Json }; otherwise?: boolean
  each?: string; inputs: Record<string, Binding>; joinKey?: Binding
}
export type Step = {
  id: string; operation: string; hyperparameters?: Values; derivedParameters?: Values
  inputs?: Record<string, Binding>; transitions?: Route[]; join?: { required: string[] }
}
export type Workflow = {
  schemaVersion: 2; kind: 'template' | 'resolved'; id: string; application?: string; info: Values; entry: string; inputs: Schema
  hyperparameters?: { limits?: { run?: number; operations?: Record<string, number> } }
  workflow: Step[]
}
export type Model = (prompt: string, signal: AbortSignal) => Promise<string>

export function bindings(map: Record<string, Binding>, data: {
  workflowInput: Values; input?: Values; output?: Values; item?: Json
}): Values {
  return Object.fromEntries(Object.entries(map).map(([key, binding]) => {
    if ('value' in binding) return [key, binding.value]
    const [source, pointer] = Object.entries(binding)[0] as [keyof typeof data, string]
    if (data[source] === undefined) problem('INPUT_BINDING', 'Unavailable binding source: ' + source)
    return [key, readPointer(data[source]!, pointer)]
  }))
}

export function verifyPrograms(parameters: Values, directory: string): void {
  for (const value of Object.values(parameters)) {
    if (value && typeof value === 'object' && !Array.isArray(value) && value.kind === 'python-program') {
      if (typeof value.path !== 'string' || typeof value.digest !== 'string' ||
          digest(readFileSync(localFile(directory, value.path))) !== value.digest) {
        problem('PROGRAM_DIGEST', 'The prepared Python program differs from its reference.')
      }
    }
  }
}

export function readWorkflow(source: string): { workflow: Workflow; layout: unknown } {
  const value = yaml(source)
  if (!value || typeof value !== 'object' || !('schemaVersion' in value) || value.schemaVersion !== 2) {
    problem('WORKFLOW_VERSION', 'Use workflow YAML v2. Open v1 workflows with the v1 checkout.')
  }
  check(schema('workflow'), value, 'workflow')
  const { layout, ...workflow } = value as Workflow & { layout?: unknown }
  return { workflow, layout }
}

export function inspect(source: string, catalog: CatalogV2, directory?: string, pendingFiles = false): Workflow {
  const { workflow } = readWorkflow(source)
  const { operations } = catalog.read(workflow.application)
  const steps = new Map(workflow.workflow.map(step => [step.id, step]))
  if (steps.size !== workflow.workflow.length) problem('STEP_DUPLICATE', 'Duplicate step ID.')
  const entry = steps.get(workflow.entry)
  if (!entry || entry.join) problem('ENTRY', 'The entry must name a step without a join.')
  if (workflow.inputs.type !== 'object') problem('WORKFLOW_INPUT', 'Declare an object input schema.')
  if (Object.values(entry.inputs ?? {}).some(binding => !('value' in binding || 'workflowInput' in binding))) {
    problem('INPUT_BINDING', 'The entry can use literals and workflow inputs.')
  }
  for (const id of Object.keys(workflow.hyperparameters?.limits?.operations ?? {})) {
    if (!operations.has(id)) problem('LIMIT_OPERATION', 'Unknown operation in execution limits: ' + id)
  }
  for (const step of workflow.workflow) {
    const operation = operations.get(step.operation)
    if (!operation) problem('UNKNOWN_OPERATION', 'Unknown operation: ' + step.operation)
    if (workflow.kind === 'resolved') {
      check(operation.hyperparameters, step.hyperparameters ?? {}, step.id + ' hyperparameters')
      check(operation.derivedParameters, step.derivedParameters ?? {}, step.id + ' derived parameters')
      if (directory && !pendingFiles) verifyPrograms(step.derivedParameters ?? {}, directory)
    } else {
      const declared = operation.derivedParameters.properties as Record<string, Schema> | undefined
      for (const [key, recipe] of Object.entries(step.derivedParameters ?? {})) {
        if (!declared || !Object.hasOwn(declared, key) || !recipe || typeof recipe !== 'object' || Array.isArray(recipe) ||
            Object.keys(recipe).length !== 1 ||
            !(Object.hasOwn(recipe, 'value') || typeof recipe.generatePython === 'string' || typeof recipe.generateText === 'string')) {
          problem('DERIVED_PARAMETER', 'Invalid recipe for ' + step.id + '/' + key)
        }
      }
    }
    for (const route of step.transitions ?? []) {
      const target = steps.get(route.to)
      if (!target || Boolean(target.join) !== Boolean(route.joinKey) || (route.otherwise && route.when)) {
        problem('TRANSITION', 'Invalid route from ' + step.id + ' to ' + route.to)
      }
      if (target.join && Object.keys(route.inputs).some(key => !target.join!.required.includes(key))) {
        problem('JOIN_INPUT', 'Unknown join input on route to ' + target.id)
      }
      if (route.each === undefined &&
          [...Object.values(route.inputs), ...(route.joinKey ? [route.joinKey] : [])].some(binding => 'item' in binding)) {
        problem('INPUT_BINDING', 'An item binding requires fan-out.')
      }
    }
  }
  return workflow
}

function validatePython(program: string, executor: Executor): void {
  const directory = mkdtempSync(join(tmpdir(), 'sam-program-'))
  try {
    const candidate = join(directory, 'candidate.py')
    writeFileSync(candidate, program, { mode: 0o600 })
    const args = executor.programVerifier
      ? [localFile(executor.directory, executor.programVerifier), candidate]
      : ['-c', 'import ast,sys; from pathlib import Path; ast.parse(Path(sys.argv[1]).read_text(encoding="utf-8"))', candidate]
    const result = spawnSync(process.env.WORKFLOW_PYTHON ?? 'python3', args, {
      cwd: directory, encoding: 'utf8', timeout: 5000, stdio: ['ignore', 'ignore', 'pipe'],
    })
    if (result.error) problem('PROGRAM_VERIFIER', 'Could not complete Python program verification: ' + result.error.message)
    if (result.status !== 0) {
      if (executor.programVerifier) problem('PROGRAM_POLICY', result.stderr.trim().slice(0, 1024) || 'The Python program violates the executor policy.')
      problem('PROGRAM_SYNTAX', 'The generated Python program did not pass syntax validation.')
    }
  } finally { rmSync(directory, { recursive: true, force: true }) }
}

export async function resolveWorkflowV2(
  source: string, output: string, supplied: Values, context: Values, catalog: CatalogV2, model?: Model,
): Promise<Workflow> {
  const workflow = inspect(source, catalog)
  if (workflow.kind !== 'template') problem('WORKFLOW_KIND', 'Resolve a workflow template.')
  const { operations, executors } = catalog.read(workflow.application)
  for (const key of Object.keys(supplied)) {
    if (!workflow.workflow.some(step => step.id === key)) problem('UNKNOWN_STEP', 'Unknown hyperparameter step: ' + key)
  }
  const files = new Map<string, string>()
  for (const step of workflow.workflow) {
    const operation = operations.get(step.operation)!
    const executor = executors.get(operation.executor)!
    const overrides = supplied[step.id] ?? {}
    if (typeof overrides !== 'object' || !overrides || Array.isArray(overrides)) {
      problem('HYPERPARAMETERS', 'Use a mapping for ' + step.id)
    }
    step.hyperparameters = { ...step.hyperparameters, ...overrides }
    check(operation.hyperparameters, step.hyperparameters, step.id + ' hyperparameters')
    const resolved: Values = {}
    for (const [key, raw] of Object.entries(step.derivedParameters ?? {})) {
      const recipe = raw as Values
      if (Object.hasOwn(recipe, 'value')) {
        const value = recipe.value
        if (executor.programVerifier && value && typeof value === 'object' && !Array.isArray(value) &&
            value.kind === 'python-program' && typeof value.path === 'string') {
          const directory = dirname(output)
          verifyPrograms({ [key]: value }, directory)
          validatePython(readFileSync(localFile(directory, value.path), 'utf8'), executor)
        }
        Object.defineProperty(resolved, key, { value, enumerable: true })
        continue
      }
      if (!model) problem('MODEL_REQUIRED', 'Select a dsh model route to resolve ' + step.id)
      const python = typeof recipe.generatePython === 'string'
      const prompt = String(python ? recipe.generatePython : recipe.generateText)
      const response = (await model(prompt + '\nPreparation data (JSON):\n' +
        canonical({ context, hyperparameters: step.hyperparameters }), AbortSignal.timeout(operation.timeoutMs))).trim()
      let value: Json = response
      if (python) {
        const program = response.replace(/^\x60\x60\x60(?:python)?\s*\n([\s\S]*?)\n\x60\x60\x60$/, '$1') + '\n'
        validatePython(program, executor)
        const hash = digest(program)
        const path = '.workflow-programs/' + hash.slice(7) + '.py'
        files.set(path, program)
        value = { kind: 'python-program', path, digest: hash }
      }
      Object.defineProperty(resolved, key, { value, enumerable: true })
    }
    step.derivedParameters = resolved
  }
  workflow.kind = 'resolved'
  const { layout } = readWorkflow(source)
  const encoded = stringify(layout === undefined ? workflow : { ...workflow, layout }, { aliasDuplicateObjects: false })
  const directory = dirname(output)
  inspect(encoded, catalog, directory, true)
  for (const [path, program] of files) {
    mkdirSync(dirname(join(directory, path)), { recursive: true })
    atomicWrite(join(directory, path), program)
  }
  inspect(encoded, catalog, directory)
  atomicWrite(output, encoded)
  return workflow
}
