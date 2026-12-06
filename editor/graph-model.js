export const stepKey = id => ({ kind: 'step', id })
export const edgeKey = id => ({ kind: 'edge', id })
export const humanize = id => id.replaceAll('-', ' ').replace(/^./, first => first.toUpperCase())
export const filename = key => key.split('/').at(-1)
export const folder = key => key.split('/').slice(0, -1).join('/')

/** Return the merged operations valid for a workflow's declared application. */
export function operationsForWorkflow(catalog, application) {
  if (!catalog) return []
  if (!catalog.hierarchy) return catalog.operations ?? []
  const shared = catalog.hierarchy.shared ?? []
  const scoped = application ? (catalog.hierarchy.applications?.[application] ?? []) : []
  return [...shared, ...scoped]
}

/** Return hierarchical catalog entries annotated with their scope ('shared' or 'application'). */
export function hierarchicalCatalogEntries(catalog) {
  if (!catalog) return { shared: [], applications: {} }
  if (catalog.hierarchy) return catalog.hierarchy
  return { shared: catalog.operations ?? [], applications: {} }
}
export const labelKey = label => label.trim().toLowerCase()
export const edgeId = (source, index) => source + ':' + index
export const edgeParts = id => {
  const [source, index] = id.split(':')
  return [source, Number(index)]
}
export const stepAt = (draft, id) => draft.workflow.workflow.find(step => step.id === id)
export const transitionAt = (draft, id) => {
  const [source, index] = edgeParts(id)
  return stepAt(draft, source)?.transitions?.[index]
}

function uniqueLabel(base, used) {
  let name = base.slice(0, 80)
  for (let number = 2; used.has(labelKey(name)); number++) {
    const suffix = ' ' + number
    name = base.slice(0, 80 - suffix.length) + suffix
  }
  return name
}

export function stepLabels(workflow, layout = {}) {
  const used = new Set()
  const labels = new Map()
  for (const step of workflow.workflow) {
    const label = layout[step.id]?.label
    if (label && !used.has(labelKey(label))) {
      labels.set(step.id, label)
      used.add(labelKey(label))
    }
  }
  for (const step of workflow.workflow) {
    if (labels.has(step.id)) continue
    const label = uniqueLabel(humanize(step.operation), used)
    labels.set(step.id, label)
    used.add(labelKey(label))
  }
  return labels
}

export const stepLabel = (draft, id) => draft.layout[id]?.label ?? stepLabels(draft.workflow, draft.layout).get(id) ?? 'Missing step'

export function nextStepLabel(draft, base) {
  const used = new Set([...stepLabels(draft.workflow, draft.layout).values()].map(labelKey))
  return uniqueLabel(base, used)
}

export function arrange(workflow) {
  const byId = new Map(workflow.workflow.map(step => [step.id, step]))
  const placed = new Set()
  const positions = []
  let row = 0
  const starts = [workflow.entry, ...byId.keys()]
  for (const id of starts) {
    if (placed.has(id) || !byId.has(id)) continue
    const queue = [{ id, depth: 0 }]
    const levels = new Map()
    for (const { id, depth } of queue) {
      if (placed.has(id) || !byId.has(id)) continue
      placed.add(id)
      if (!levels.has(depth)) levels.set(depth, [])
      levels.get(depth).push(id)
      for (const route of byId.get(id).transitions ?? []) queue.push({ id: route.to, depth: depth + 1 })
    }
    // Wrap long paths without overlapping branches in the same set of columns.
    for (let depth = 0; depth < levels.size; depth += 3) {
      const columns = [0, 1, 2].map(column => levels.get(depth + column) ?? [])
      columns.forEach((steps, column) => {
        const x = Math.floor(depth / 3) % 2 ? 2 - column : column
        steps.forEach((step, lane) => positions.push([step, { x: x * 222 + 35, y: (row + lane) * 136 + 40 }]))
      })
      row += Math.max(...columns.map(steps => steps.length)) + 1
    }
  }
  return Object.fromEntries(positions)
}

export function backEdges(workflow) {
  const steps = new Map(workflow.workflow.map(step => [step.id, step]))
  const visited = new Set()
  const active = new Set()
  const result = new Set()
  const visit = id => {
    const step = steps.get(id)
    if (!step || visited.has(id)) return
    visited.add(id)
    active.add(id)
    for (const [index, route] of (step.transitions ?? []).entries()) {
      if (active.has(route.to)) result.add(edgeId(id, index))
      else visit(route.to)
    }
    active.delete(id)
  }
  visit(workflow.entry)
  for (const id of steps.keys()) visit(id)
  return result
}

export function nextStepId(draft, base) {
  const stem = base.slice(0, 74)
  let id = stem
  let copy = 2
  while (stepAt(draft, id)) id = stem + '-' + copy++
  return id
}

export function addTransition(draft, source, to) {
  const step = stepAt(draft, source)
  step.transitions ??= []
  const id = edgeId(source, step.transitions.length)
  step.transitions.push({ to, inputs: {} })
  return id
}

export function reviewEdge(draft, id, enabled) {
  const review = (draft.review ?? []).filter(item => item !== id)
  if (enabled) review.push(id)
  draft.review = review
}

export function removeTransition(draft, id) {
  const [source, index] = edgeParts(id)
  const [removed] = stepAt(draft, source).transitions.splice(index, 1)
  draft.review = (draft.review ?? []).flatMap(item => {
    const [step, itemIndex] = edgeParts(item)
    if (step !== source || itemIndex < index) return [item]
    return itemIndex === index ? [] : [edgeId(step, itemIndex - 1)]
  })
  return removed
}

export function reconnect(draft, id, source, target) {
  const [oldSource] = edgeParts(id)
  const route = transitionAt(draft, id)
  if (oldSource === source && route.to === target) return id
  if (source !== oldSource) {
    removeTransition(draft, id)
    const step = stepAt(draft, source)
    step.transitions ??= []
    id = edgeId(source, step.transitions.length)
    step.transitions.push(route)
  }
  route.to = target
  reviewEdge(draft, id, true)
  return id
}

export function removeSteps(draft, ids) {
  for (const step of draft.workflow.workflow) {
    for (let index = (step.transitions?.length ?? 0) - 1; index >= 0; index--) {
      if (ids.has(step.id) || ids.has(step.transitions[index].to)) removeTransition(draft, edgeId(step.id, index))
    }
  }
  draft.workflow.workflow = draft.workflow.workflow.filter(step => !ids.has(step.id))
  if (ids.has(draft.workflow.entry)) draft.workflow.entry = ''
  for (const id of ids) delete draft.layout[id]
}

/** Insert a new workflow step along an existing transition, keeping source conditions and flagging bindings for review. */
export function insertStepOnTransition(draft, edgeIdToSplit, operation, fallbackPosition) {
  const [sourceId] = edgeParts(edgeIdToSplit)
  const route = transitionAt(draft, edgeIdToSplit)
  if (!route) return null
  const targetId = route.to
  const id = nextStepId(draft, operation)
  const label = nextStepLabel(draft, humanize(operation))
  const fromPos = draft.layout[sourceId] ?? { x: 55, y: 55 }
  const toPos = draft.layout[targetId] ?? fallbackPosition ?? { x: fromPos.x + 250, y: fromPos.y }
  if (toPos.x > fromPos.x && toPos.x - fromPos.x < 420) {
    const shift = 420 - (toPos.x - fromPos.x)
    for (const step of draft.workflow.workflow) {
      const pos = draft.layout[step.id]
      if (pos && pos.x >= toPos.x) pos.x += shift
    }
  }
  const insertedPos = {
    x: Math.round((fromPos.x + (draft.layout[targetId]?.x ?? toPos.x)) / 2),
    y: Math.round((fromPos.y + toPos.y) / 2),
  }
  draft.workflow.workflow.push({ id, operation })
  draft.layout[id] = { ...insertedPos, label }

  const joinKey = route.joinKey
  delete route.joinKey
  route.to = id
  route.inputs = {}
  reviewEdge(draft, edgeIdToSplit, true)

  const outgoingEdgeId = addTransition(draft, id, targetId)
  if (joinKey) transitionAt(draft, outgoingEdgeId).joinKey = joinKey
  reviewEdge(draft, outgoingEdgeId, true)

  return { stepId: id, incomingEdgeId: edgeIdToSplit, outgoingEdgeId }
}

/** Build visual pill metadata (icon, text, tone) for a workflow transition route. */
export function transitionPill(route, { isLoop = false, hasProblem = false } = {}) {
  if (hasProblem) return { icon: '!', text: 'Needs input', tone: 'warn' }
  if (isLoop) return { icon: '↻', text: route.when?.pointer === '/retry' ? 'retry' : 'loop', tone: 'loop' }
  if (route.each !== undefined) return { icon: '⑂', text: `each: ${route.each || '/'}`, tone: 'fanout' }
  if (route.when) {
    const value = String(route.when.equals)
    if (value === 'success' || value === 'true') return { icon: '✓', text: value, tone: 'success' }
    if (value === 'failure' || value === 'error' || value === 'false') return { icon: '✕', text: value, tone: 'failure' }
    return { icon: '◇', text: value, tone: 'condition' }
  }
  if (route.otherwise) return { icon: '↳', text: 'otherwise', tone: 'neutral' }
  if (route.joinKey) return { icon: '⇢', text: 'join', tone: 'neutral' }
  return null
}

/** Return incoming transition descriptors targeting stepId. */
export function incomingTransitions(draft, stepId) {
  return draft.workflow.workflow.flatMap(source =>
    (source.transitions ?? []).flatMap((route, index) =>
      route.to === stepId ? [{ id: edgeId(source.id, index), source: source.id, index, route }] : [],
    ),
  )
}

/** Return outgoing transition descriptors leaving stepId. */
export function outgoingTransitions(draft, stepId) {
  const step = stepAt(draft, stepId)
  return (step?.transitions ?? []).map((route, index) => ({
    id: edgeId(stepId, index),
    index,
    route,
  }))
}

/** Read the per-operation execution limit override if configured. */
export function operationLimit(workflow, operationId) {
  const operations = workflow?.hyperparameters?.limits?.operations
  return operations && Object.hasOwn(operations, operationId) ? operations[operationId] : undefined
}

/** Update or clear a per-operation execution limit without leaving empty limit containers. */
export function setOperationLimit(workflow, operationId, limit) {
  if (limit === undefined) {
    const operations = workflow.hyperparameters?.limits?.operations
    if (!operations || !Object.hasOwn(operations, operationId)) return
    delete operations[operationId]
    if (!Object.keys(operations).length) delete workflow.hyperparameters.limits.operations
    if (!Object.keys(workflow.hyperparameters.limits).length) delete workflow.hyperparameters.limits
    if (!Object.keys(workflow.hyperparameters).length) delete workflow.hyperparameters
    return
  }
  workflow.hyperparameters ??= {}
  workflow.hyperparameters.limits ??= {}
  workflow.hyperparameters.limits.operations ??= {}
  Object.defineProperty(workflow.hyperparameters.limits.operations, operationId, {
    value: limit,
    enumerable: true,
    configurable: true,
    writable: true,
  })
}
