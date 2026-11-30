export const stepKey = id => ({ kind: 'step', id })
export const edgeKey = id => ({ kind: 'edge', id })
export const humanize = id => id.replaceAll('-', ' ').replace(/^./, first => first.toUpperCase())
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

export function renameStep(draft, from, to) {
  stepAt(draft, from).id = to
  if (draft.workflow.entry === from) draft.workflow.entry = to
  for (const step of draft.workflow.workflow) {
    for (const route of step.transitions ?? []) if (route.to === from) route.to = to
  }
  if (Object.hasOwn(draft.layout, from)) {
    Object.defineProperty(draft.layout, to, { value: draft.layout[from], enumerable: true, configurable: true, writable: true })
    delete draft.layout[from]
  }
  draft.review = (draft.review ?? []).map(id => {
    const [source, index] = edgeParts(id)
    return source === from ? edgeId(to, index) : id
  })
}
