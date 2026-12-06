export const stepSize = { width: 196, height: 94 }
const clearance = 13
const lead = 24
const laneWidth = 38

function crosses(a, b, box) {
  const [x1, x2] = a.x < b.x ? [a.x, b.x] : [b.x, a.x]
  const [y1, y2] = a.y < b.y ? [a.y, b.y] : [b.y, a.y]
  return x2 > box.left && x1 < box.right && y2 > box.top && y1 < box.bottom
}

function segments(points) {
  return points.slice(1).flatMap((b, index) => {
    const a = points[index]
    const length = Math.abs(a.x - b.x) + Math.abs(a.y - b.y)
    return length ? [{ a, b, length }] : []
  })
}

function straightRuns(points) {
  const runs = []
  for (const run of segments(points)) {
    const last = runs.at(-1)
    if (last &&
        Math.sign(last.b.x - last.a.x) === Math.sign(run.b.x - run.a.x) &&
        Math.sign(last.b.y - last.a.y) === Math.sign(run.b.y - run.a.y)) {
      runs[runs.length - 1] = { a: last.a, b: run.b, length: last.length + run.length }
    } else runs.push(run)
  }
  return runs
}

/** Use the shortest clear orthogonal channel and offset parallel transitions in source order. */
export function transitionRoute(source, target, geometry, { index = 0, count = 1, loop = false, returnLane = 0 } = {}) {
  const boxes = geometry.map(node => ({
    left: node.x - clearance, right: node.x + node.width + clearance,
    top: node.y - clearance, bottom: node.y + node.height + clearance,
  }))
  const centered = index - (count - 1) / 2
  const lane = centered * laneWidth
  const gap = target.x - source.x
  const baseLead = !loop && gap > 0
    ? Math.min(lead, count === 1 ? gap / 2 : gap / 3)
    : lead
  const xShift = count > 1 ? centered * 10 : 0
  const out = { x: source.x + Math.max(12, baseLead - xShift), y: source.y }
  const into = { x: target.x - Math.max(12, baseLead + xShift), y: target.y }
  const top = Math.min(source.y, target.y, ...boxes.map(box => box.top))
  const bottom = Math.max(source.y, target.y, ...boxes.map(box => box.bottom))
  const center = (out.x + into.x) / 2
  const xChannels = new Set([center, ...boxes.flatMap(box => [box.left, box.right])])
  const gutter = index * laneWidth + returnLane * 8
  const yChannels = new Set([(source.y + target.y) / 2 + lane,
    ...boxes.flatMap(box => [box.top - gutter, box.bottom + gutter]),
    top - laneWidth - gutter, bottom + laneWidth + gutter])
  const candidates = []
  if (!loop && out.x <= into.x && count === 1) {
    for (const x of xChannels) candidates.push([out, { x, y: out.y }, { x, y: into.y }, into])
  }
  for (const y of yChannels) {
    candidates.push([out, { x: out.x, y }, { x: into.x, y }, into])
  }
  const score = candidate => {
    const runs = segments(candidate)
    const collisions = runs.reduce((total, { a, b }) => total + boxes.filter(box => crosses(a, b, box)).length, 0)
    const middle = candidate[1].y
    const lanePenalty = count > 1 && middle === source.y && middle === target.y ? 200 : 0
    return collisions * 1e6 + lanePenalty + runs.reduce((sum, run) => sum + run.length + 8, 0)
  }
  let best
  let lowest = Infinity
  for (const candidate of candidates) {
    const cost = score(candidate)
    if (cost < lowest) { lowest = cost; best = candidate }
  }
  const points = [source, ...best, target]
  const runs = straightRuns(points)
  const longest = runs.reduce((a, b) => a.length >= b.length ? a : b)
  const midX = (longest.a.x + longest.b.x) / 2
  const midY = (longest.a.y + longest.b.y) / 2
  return {
    path: 'M ' + source.x + ',' + source.y + runs.map(({ b }) => ' L ' + b.x + ',' + b.y).join(''),
    label: { x: midX, y: midY - 7 },
    pill: { x: midX, y: midY },
  }
}
