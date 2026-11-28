import { executorKey, problem, type Catalog, type Document, type Fingerprint, type Manifest, type Resolved, type Resolver, type Schema, type Template, type Values } from '../contracts/types.js'
import { canonical, validate, validateDocument } from '../contracts/validation.js'

function bind(document: Template, supplied: Values): Values {
  canonical(supplied)
  for (const key of Object.keys(supplied)) {
    if (!Object.hasOwn(document.hyperparameters, key)) problem('UNKNOWN_HYPERPARAMETER', 'Unknown hyperparameter ' + key, '/hyperparameters/' + key)
  }
  const bindings: [string, Values[string]][] = []
  for (const [key, spec] of Object.entries(document.hyperparameters)) {
    const path = '/hyperparameters/' + key
    if (Object.hasOwn(spec, 'default')) validate({ type: spec.type }, spec.default, path + '/default')
    const value = Object.hasOwn(supplied, key) ? supplied[key] : spec.default
    if (value === undefined) problem('MISSING_HYPERPARAMETER', 'Supply a value for ' + key, path)
    validate({ type: spec.type }, value, path)
    bindings.push([key, value])
  }
  return Object.fromEntries(bindings)
}

// A partial object must satisfy each supplied property's constraints. The final
// complete object is checked against the full schema after links or resolution.
function checkPartial(schema: Schema, values: Values, path: string): void {
  const propertyKeywords = ['type', 'properties', 'patternProperties', 'additionalProperties', 'propertyNames',
    '$id', '$schema', '$defs', 'definitions']
  const partial = Object.fromEntries(propertyKeywords.filter(key => Object.hasOwn(schema, key)).map(key => [key, schema[key]]))
  validate(partial, values, path)
}

function checkNames(schema: Schema, object: object, path: string): void {
  for (const key of (schema.required ?? []) as string[]) {
    if (!Object.hasOwn(object, key)) problem('SCHEMA', 'Missing required field ' + key, path + '/' + key)
  }
  if (schema.additionalProperties === false && !schema.patternProperties) {
    const properties = (schema.properties ?? {}) as object
    for (const key of Object.keys(object)) {
      if (!Object.hasOwn(properties, key)) problem('SCHEMA', 'Unknown field ' + key, path + '/' + key)
    }
  }
}

export function inspect(document: Document, catalog: Catalog): Manifest[] {
  validateDocument(document)
  return document.workflow.map((operation, index) => {
    const manifest = catalog.describe(operation.executor)
    const path = '/workflow/' + index
    const literals = Object.fromEntries(Object.entries(operation.inputs).flatMap(([key, input]) =>
      'value' in input ? [[key, input.value]] : []))
    if (Object.keys(literals).length === Object.keys(operation.inputs).length) {
      validate(manifest.inputSchema, literals, path + '/inputs')
    } else {
      checkNames(manifest.inputSchema, operation.inputs, path + '/inputs')
      checkPartial(manifest.inputSchema, literals, path + '/inputs')
    }
    if (document.kind === 'resolved') validate(manifest.hyperparameterSchema, operation.hyperparameters, path + '/hyperparameters')
    else {
      const template = document.workflow[index]
      if (!template.resolve) checkNames(manifest.hyperparameterSchema, template.hyperparameters, path + '/hyperparameters')
      const explicit = Object.fromEntries(Object.entries(template.hyperparameters).flatMap(([key, binding]) =>
        'value' in binding ? [[key, binding.value]] : []))
      checkPartial(manifest.hyperparameterSchema, explicit, path + '/hyperparameters')
      for (const [key, binding] of Object.entries(template.hyperparameters)) {
        if ('workflowHyperparameter' in binding && !Object.hasOwn(document.hyperparameters, binding.workflowHyperparameter)) {
          problem('UNKNOWN_HYPERPARAMETER', 'Unknown hyperparameter ' + binding.workflowHyperparameter, path + '/hyperparameters/' + key)
        }
      }
      if (template.resolve && !manifest.hasResolver) problem('MISSING_RESOLVER', 'No resolver for ' + executorKey(operation.executor), path + '/resolve')
    }
    return manifest
  })
}

export async function resolveWorkflow(document: Template, supplied: Values, context: Values,
  catalog: Catalog, resolver: Resolver, fingerprint: Fingerprint): Promise<Resolved> {
  if (document.kind !== 'template') problem('WORKFLOW_KIND', 'Resolve a template document.')
  const manifests = inspect(document, catalog)
  const bindings = bind(document, supplied)
  canonical(context)
  const prepared = document.workflow.map((operation, index) => {
    const hyperparameters = Object.fromEntries(Object.entries(operation.hyperparameters).map(([key, binding]) =>
      [key, 'value' in binding ? binding.value : bindings[binding.workflowHyperparameter]]))
    const check = operation.resolve ? checkPartial : validate
    check(manifests[index].hyperparameterSchema, hyperparameters, '/workflow/' + index + '/hyperparameters')
    return hyperparameters
  })
  const workflow: Resolved['workflow'] = []
  for (const [index, operation] of document.workflow.entries()) {
    const hyperparameters = prepared[index]
    if (operation.resolve) {
      const preparedValues = await resolver.resolve({
        executor: operation.executor, hyperparameters: structuredClone(hyperparameters), context: structuredClone(context),
      })
      canonical(preparedValues)
      if (preparedValues === null || typeof preparedValues !== 'object' || Array.isArray(preparedValues)) {
        problem('RESOLVER_OUTPUT', 'Resolver must return a JSON object.')
      }
      for (const key of Object.keys(preparedValues)) {
        if (Object.hasOwn(hyperparameters, key)) problem('RESOLVER_OVERRIDE', 'Resolver cannot change ' + key)
      }
      Object.defineProperties(hyperparameters, Object.getOwnPropertyDescriptors(preparedValues))
      validate(manifests[index].hyperparameterSchema, hyperparameters, '/workflow/' + index + '/hyperparameters')
    }
    workflow.push({ id: operation.id, executor: operation.executor, inputs: operation.inputs, hyperparameters })
  }
  const resolved: Resolved = {
    schemaVersion: 1, kind: 'resolved', id: document.id, info: document.info,
    sourceTemplateDigest: fingerprint(canonical(document)), workflow,
  }
  inspect(resolved, catalog)
  return resolved
}
