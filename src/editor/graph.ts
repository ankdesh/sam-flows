import type { Values } from '../contracts/types.js'
import type { Workflow } from '../core/definition.js'

export type FieldSchema = {
  type?: string; required?: string[]; properties?: Record<string, FieldSchema>
  enum?: unknown[]; minimum?: number; maximum?: number; description?: string
}
export type Contract = {
  id: string; executor: string; timeoutMs: number; retrySafe: boolean
  inputs: FieldSchema; outputs: FieldSchema; hyperparameters: FieldSchema; derivedParameters: FieldSchema
}

export function graphDiagnostics(workflow: Workflow, operations: Contract[], review: string[] = []) {
  const catalog = new Map(operations.map(operation => [operation.id, operation]))
  const steps = new Map(workflow.workflow.map(step => [step.id, step]))
  const problems: { target: string; message: string }[] = []
  const missing = (required: string[] = [], values: Values | object = {}) => required.filter(key => !Object.hasOwn(values, key))
  const entry = steps.get(workflow.entry)
  if (!entry || entry.join) problems.push({ target: 'workflow', message: 'Select an entry step without a join.' })
  else for (const key of missing(catalog.get(entry.operation)?.inputs.required, entry.inputs)) {
    problems.push({ target: entry.id, message: `Bind the entry input ${key}.` })
  }
  for (const step of steps.values()) {
    const incoming = [...steps.values()].flatMap(source => (source.transitions ?? []).filter(route => route.to === step.id))
    if (step.join) {
      const supplied = new Set(incoming.flatMap(route => Object.keys(route.inputs)))
      const absent = step.join.required.filter(key => !supplied.has(key))
      const unjoined = (catalog.get(step.operation)?.inputs.required ?? []).filter(key => !step.join!.required.includes(key))
      if (absent.length || unjoined.length) problems.push({
        target: step.id, message: `Join ${step.id} needs inputs ${[...new Set([...absent, ...unjoined])].join(', ')}.`,
      })
    }
    const transitions = step.transitions ?? []
    transitions.forEach((route, index) => {
      const target = steps.get(route.to)
      const id = `${step.id}:${index}`
      if (!target) problems.push({ target: id, message: 'Select a destination step.' })
      else if (target.join && !route.joinKey) problems.push({ target: id, message: 'Set a join key.' })
      else if (!target.join) {
        const absent = missing(catalog.get(target.operation)?.inputs.required, route.inputs)
        if (absent.length) problems.push({ target: id, message: `Bind ${absent.join(', ')} before saving.` })
      }
      if (review.includes(id)) problems.push({ target: id, message: 'Review the bindings for the new endpoints.' })
    })
  }
  return problems
}
