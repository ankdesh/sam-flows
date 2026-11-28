import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { spawnSync } from 'node:child_process'
import { fileURLToPath } from 'node:url'
import { mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test } from 'node:test'
import { canonical, parseYaml, printYaml, validate, validateDocument } from '../lib/contracts/validation.js'
import { inspect, resolveWorkflow } from '../lib/core/workflow.js'
import { MemoryRunStore, WorkflowRunner } from '../lib/core/run.js'
import { ExecutorRegistry } from '../lib/host/cordis.js'
import { Drafts } from '../lib/host/drafts.js'
import { fingerprint } from '../lib/host/files.js'
import { SqliteRunStore } from '../lib/host/sqlite.js'
import { modelExecutors } from '../lib/plugins/model.js'
import { sample } from '../lib/plugins/sample.js'
import { report } from '../lib/plugins/report.js'
import eventSchema from '../schemas/event.schema.json' with {type:'json'}

const source = readFileSync(new URL('../examples/log-report.template.yaml', import.meta.url), 'utf8')
const template = () => parseYaml(source)
const runtime = { id: randomUUID, now: Date.now, fingerprint }
function setup(plugins = [sample, report]) {
  const catalog = new ExecutorRegistry()
  const registered = new Map()
  for (const plugin of plugins) {
    catalog.register(plugin.manifest)
    registered.set(plugin.manifest.identity.id, plugin)
  }
  const resolver = { resolve: request => registered.get(request.executor.id).resolve(request, new AbortController().signal) }
  const transport = { dispatch: async (request, signal) => ({status:'succeeded',
    output: await registered.get(request.executor.id).execute(request, signal) }) }
  const resolve = (document = template(), values = {}, context = {}) =>
    resolveWorkflow(document, values, context, catalog, resolver, fingerprint)
  return { catalog, transport, resolve }
}

test('strict YAML and semantic validation reject mixed, legacy and invalid links', () => {
  const { catalog } = setup()
  const examples = [
    'workflow: []', source.replace('kind: template', 'kind: resolved'), source.replace('/lines', '/~9'),
    source.replace('fromOperation: sample', 'fromOperation: report'), source.replace('id: report', 'id: sample'),
    source.replace('kind: template', 'kind: template\nkind: template'),
    source.replace('tags: [log-analysis]', 'tags: &shared [log-analysis]'), source.replace('tags: [log-analysis]', 'tags: !!seq [log-analysis]'),
  ]
  for (const value of examples) assert.throws(() => parseYaml(value))
  const unknown = template()
  unknown.workflow[0].executor.version = '3.0.0'
  assert.throws(() => inspect(unknown, catalog), /unavailable/)
})

test('resolution builds inspectable YAML and invokes the resolver alone', async () => {
  let resolutions = 0
  const { resolve } = setup([sample, {
    ...report, execute: () => { throw new Error('Execution during resolve') },
    resolve: (...args) => { resolutions++; return report.resolve(...args) },
  }])
  const resolved = await resolve()
  assert.equal(resolutions, 1)
  assert.deepEqual(resolved.workflow.map(op => op.hyperparameters), [{ limit: 2 }, { title: 'Log preview' }])
  assert.equal(canonical(parseYaml(printYaml(resolved))), canonical(resolved))
  const invalid = template()
  delete invalid.hyperparameters.previewLimit.default
  await assert.rejects(resolve(invalid), /Supply a value/)
  await assert.rejects(resolve(template(), { previewLimit: '2' }), /integer/)
  assert.equal(resolutions, 1)
})

test('execution waits for the committed predecessor, rejects stale outcomes and validates event schemas', async () => {
  const { catalog, transport, resolve } = setup()
  const store = new MemoryRunStore()
  const requests = []
  const runner = new WorkflowRunner(store, catalog, { async dispatch(request, signal) {
    requests.push(request)
    if (request.operationId === 'report') {
      assert.equal(store.events(request.runId).at(-2).type, 'operation.succeeded')
      assert.deepEqual(request.inputs.lines, ['INFO start', 'WARN retry'])
      assert.equal(request.hyperparameters.title, 'Log preview')
    }
    return transport.dispatch(request, signal)
  } }, runtime)
  const admitted = runner.admit(await resolve())
  const result = await runner.resume(admitted.id)
  assert.equal(result.status, 'succeeded')
  assert.deepEqual(requests.map(request => request.operationId), ['sample','report'])
  assert.equal(result.outputs.report.text, 'Log preview\nINFO start\nWARN retry')
  const current = store.events(result.id)
  for (const event of current) validate(eventSchema, event, '/event')
  runner.complete({ schemaVersion: 1, runId: result.id, operationId: 'sample', attemptId: requests[0].attemptId, status: 'succeeded', output: {} })
  assert.deepEqual(store.events(result.id), current)
})

test('reordering independent operations changes dispatch order', async () => {
  const { catalog, resolve, transport } = setup()
  const document = template()
  document.workflow[1].inputs.lines = { value: ['independent'] }
  document.workflow.reverse()
  const run = new WorkflowRunner(new MemoryRunStore(), catalog, transport, runtime)
  const result = await run.resume(run.admit(await resolve(document)).id)
  assert.deepEqual(Object.keys(result.outputs), ['report','sample'])
})

test('invalid output and missing output pointer stop before the next dispatch', async () => {
  const { catalog, transport, resolve } = setup()
  const document = await resolve()
  const bad = new WorkflowRunner(new MemoryRunStore(), catalog, { dispatch: async () => ({ status: 'succeeded', output: {} }) }, runtime)
  assert.equal((await bad.resume(bad.admit(document).id)).status, 'failed')
  document.workflow[1].inputs.lines.pointer = '/missing'
  const invalidLink = new WorkflowRunner(new MemoryRunStore(), catalog, transport, runtime)
  const result = await invalidLink.resume(invalidLink.admit(document).id)
  assert.equal(result.error.code, 'OUTPUT_LINK')
  assert.deepEqual(Object.keys(result.outputs), ['sample'])
})

test('SQLite recovery distinguishes unclaimed, claimed, and committed operations', async t => {
  const directory = mkdtempSync(join(tmpdir(), 'workflow-sqlite-'))
  t.after(() => rmSync(directory, { recursive:true, force:true }))
  const { catalog, resolve } = setup()
  const resolved = await resolve()
  let store = new SqliteRunStore(directory)
  const forbidden = { dispatch: () => { throw new Error('Unexpected dispatch') } }
  let engine = new WorkflowRunner(store, catalog, forbidden, runtime)
  const queued = engine.admit(resolved)
  const claimed = engine.admit(resolved)
  const committed = engine.admit(resolved)
  for (const run of [claimed, committed]) {
    run.status = 'running'
    run.attempt.started = Date.now()
    store.save(run.sequence, run, [])
  }
  engine.complete({ schemaVersion: 1, runId: committed.id, operationId: 'sample', attemptId: committed.attempt.id,
    status: 'succeeded', output: { lines: ['already committed'] } })
  store.close()
  store = new SqliteRunStore(directory)
  try {
    const called = []
    engine = new WorkflowRunner(store, catalog, { async dispatch(request) {
      called.push(request)
      const output = request.operationId === 'sample' ? { lines: ['retried'] } : { text: request.inputs.lines.join() }
      return {status:'succeeded', output}
    } }, runtime)
    engine.recover()
    assert.equal(engine.status(queued.id).status, 'queued')
    assert.equal(engine.status(claimed.id).status, 'interrupted')
    assert.equal((await engine.resume(committed.id)).outputs.report.text, 'already committed')
    assert.deepEqual(called.map(request => request.operationId), ['report'])
    await assert.rejects(engine.retry(claimed.id, false), /acknowledgement/)
    assert.equal((await engine.retry(claimed.id, true)).status, 'succeeded')
    assert.equal(called[1].operationKey, claimed.id + '/sample')
    assert.notEqual(called[1].attemptId, claimed.attempt.id)
  } finally { store.close() }
})

test('timeouts are uncertain, cancellation requires explicit confirmation', async () => {
  const quick = { ...sample, manifest: { ...sample.manifest, timeoutMs: 50 } }
  const { catalog, resolve } = setup([quick, report])
  const document = await resolve()
  const timed = new WorkflowRunner(new MemoryRunStore(), catalog, { dispatch: async () => await new Promise(() => {}) }, runtime)
  assert.equal((await timed.resume(timed.admit(document).id)).error.code, 'TIMEOUT')
  const cancelled = new WorkflowRunner(new MemoryRunStore(), catalog, { dispatch: async (_request, signal) =>
    await new Promise(resolve => signal.addEventListener('abort', () => resolve({
      status:'cancelled', error:{ code:'CANCELLED', message:'Stopped before any effects.' },
    }))) }, runtime)
  const run = cancelled.admit(document)
  const result = cancelled.resume(run.id)
  cancelled.cancel(run.id)
  assert.equal((await result).status, 'cancelled')
})

test('workspace drafts accept an exact digest and reject stale and foreign drafts', t => {
  const directory = mkdtempSync(join(tmpdir(), 'workflow-drafts-'))
  t.after(() => rmSync(directory, { recursive:true, force:true }))
  const { catalog } = setup()
  const first = new Drafts(join(directory, 'a'), catalog)
  const second = new Drafts(join(directory, 'b'), catalog)
  const stale = first.stage({kind:'workflow', yaml: source})
  const accepted = first.stage({kind:'workflow', yaml: source.replace('log-report','another-report')})
  assert.throws(() => second.get(accepted.id), /unavailable/)
  assert.throws(() => first.accept(accepted.id,'bad',accepted.revision), /digest/)
  const receipt = first.accept(accepted.id,accepted.digest,accepted.revision)
  assert.match(readFileSync(receipt.path, 'utf8'), /another-report/)
  assert.deepEqual(first.accept(accepted.id,accepted.digest,accepted.revision), receipt)
  assert.throws(() => first.accept(stale.id,stale.digest,stale.revision), /Workspace changed/)
})

test('AI resolution and AI execution consume separate scripted model calls', async () => {
  const replies = ['Model title','Model summary']
  const calls = []
  const llm = { async *stream(options) {
    calls.push(options)
    yield {type:'text-delta', text: replies.shift()}
    yield {type:'finish', reason:{kind:'stop'}}
  } }
  const { catalog, transport, resolve } = setup([sample, ...modelExecutors(llm,'scripted','fixture')])
  const first = template()
  first.workflow[1].executor.id = 'text.ai-title'
  const prepared = await resolve(first)
  assert.equal(prepared.workflow[1].hyperparameters.title, 'Model title')
  const runner = new WorkflowRunner(new MemoryRunStore(), catalog, transport, runtime)
  const result = await runner.resume(runner.admit(prepared).id)
  assert.match(result.outputs.report.text, /^Model title/)
  assert.equal(calls.length, 1)
  prepared.workflow[1].executor.id = 'text.ai-summary'
  validateDocument(prepared)
  const live = await runner.resume(runner.admit(prepared).id)
  assert.equal(live.outputs.report.text, 'Model summary')
  assert.equal(calls.length, 2)
})

test('an abrupt runner exit preserves the actual SQLite dispatch and commit boundaries', async t => {
  const { catalog, transport } = setup()
  for (const boundary of ['queued', 'claimed', 'committed']) {
    const directory = mkdtempSync(join(tmpdir(), 'workflow-abrupt-'))
    t.after(() => rmSync(directory, { recursive:true, force:true }))
    const child = spawnSync(process.execPath, [
      fileURLToPath(new URL('./fixtures/crash-worker.mjs', import.meta.url)), directory, boundary,
    ], { timeout: 10000, encoding:'utf8' })
    assert.equal(child.signal, 'SIGKILL', child.stderr)
    const id = readFileSync(join(directory, 'id'), 'utf8')
    const store = new SqliteRunStore(directory)
    try {
      const called = []
      const runner = new WorkflowRunner(store, catalog, { async dispatch(request, signal) {
        called.push(request.operationId)
        return transport.dispatch(request, signal)
      } }, runtime)
      runner.recover()
      if (boundary === 'claimed') {
        assert.equal(runner.status(id).status, 'interrupted')
        assert.equal(called.length, 0)
        assert.equal((await runner.retry(id, true)).status, 'succeeded')
      } else {
        assert.equal((await runner.resume(id)).status, 'succeeded')
      }
      assert.deepEqual(called, boundary === 'committed' ? ['report'] : ['sample', 'report'])
    } finally { store.close() }
  }
})
