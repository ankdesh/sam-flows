import assert from 'node:assert/strict'
import { test } from 'node:test'
import { transitionRoute } from '../editor/routing.js'

const source = { x: 166, y: 39 }
const target = { x: 432, y: 39 }
const nodes = [
  { x: 0, y: 0, width: 166, height: 78 },
  { x: 216, y: 10, width: 166, height: 78 },
  { x: 432, y: 0, width: 166, height: 78 },
]

function points(path) {
  const route = [...path.matchAll(/[ML] ([^, ]+),([^ ]+)/g)].map(match => ({ x: Number(match[1]), y: Number(match[2]) }))
  for (const [index, point] of route.entries()) {
    if (index) assert(point.x === route[index - 1].x || point.y === route[index - 1].y)
  }
  return route
}

test('orthogonal transitions route around cards and separate parallel paths and self loops', () => {
  const routes = [0, 1].map(index => transitionRoute(source, target, nodes, { index, count: 2 }))
  assert.notEqual(routes[0].path, routes[1].path)
  for (const { path } of routes) {
    const route = points(path)
    assert.deepEqual(route[0], source)
    assert.deepEqual(route.at(-1), target)
    for (const [index, point] of route.entries()) {
      const previous = route[index - 1]
      if (!previous) continue
      const xs = [point.x, previous.x].sort((a, b) => a - b)
      const ys = [point.y, previous.y].sort((a, b) => a - b)
      assert(!(xs[1] > 216 && xs[0] < 382 && ys[1] > 10 && ys[0] < 88), 'no segment crosses the third step')
    }
  }
  const loop = points(transitionRoute(source, { x: 0, y: 39 }, nodes, { loop: true }).path)
  assert(loop.some(point => point.y < 0 || point.y > 78))
})

test('return transitions on the same row use separate horizontal lanes', () => {
  const geometry = [0, 222, 444].map(x => ({ x, y: 0, width: 166, height: 78 }))
  const row = (start, end, returnLane) => points(transitionRoute(
    { x: start, y: 39 }, { x: end, y: 39 }, geometry, { returnLane },
  ).path).find((point, index, route) => index > 0 && point.x < route[index - 1].x).y
  assert.notEqual(row(610, 222, 0), row(388, 0, 1))
})

test('nearby steps have a straight transition with a centered label', () => {
  const geometry = [0, 212].map(x => ({ x, y: 0, width: 166, height: 78 }))
  const end = { x: 212, y: 39 }
  const route = transitionRoute(source, end, geometry)
  assert.deepEqual(points(route.path), [source, end])
  assert.deepEqual(route.label, { x: 189, y: 32 })
  assert.deepEqual(route.pill, { x: 189, y: 39 })
})

test('parallel transitions between two steps use symmetric mirrored offsets with pill clearance', () => {
  const geometry = [0, 260].map(x => ({ x, y: 0, width: 196, height: 94 }))
  const [first, second] = [0, 1].map(index =>
    transitionRoute({ x: 196, y: 47 }, { x: 260, y: 47 }, geometry, { index, count: 2 }))
  assert.equal(Math.abs(first.pill.y - 47), Math.abs(second.pill.y - 47))
  assert(Math.abs(first.pill.y - second.pill.y) >= 36, 'parallel pills stay vertically separated')
  assert.notEqual(Math.sign(first.pill.y - 47), Math.sign(second.pill.y - 47))
})
