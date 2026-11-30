import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { cpSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { setTimeout as delay } from 'node:timers/promises'
import { test } from 'node:test'
import { inspect } from '../lib/core/definition.js'
import { CatalogV2, root } from '../lib/core/catalog.js'
import { canonical } from '../lib/contracts/validation.js'
import { createEditorServer } from '../lib/editor/server.js'
import { parse, stringify } from 'yaml'

const template = 'template.yaml'
const catalog = new CatalogV2(root)
const fixtures = join(root, 'applications/log-analysis/workflows/log-report')

async function serve(t) {
  const temporary = mkdtempSync(join(tmpdir(), 'sam-editor-test-'))
  const workspace = join(temporary, 'workflows')
  cpSync(fixtures, workspace, { recursive: true })
  const server = createEditorServer({ workspace, state: join(temporary, 'state') })
  t.after(async () => {
    await new Promise(resolve => server.close(resolve))
    rmSync(temporary, { recursive: true, force: true })
  })
  await new Promise((resolve, reject) => server.listen(0, '127.0.0.1', resolve).once('error', reject))
  const origin = 'http://127.0.0.1:' + server.address().port
  const request = async (path, body, expected = 200, extraHeaders = {}) => {
    const response = await fetch(origin + '/api/workflow-editor/v1' + path, {
      method: body === undefined ? 'GET' : 'POST',
      headers: { ...extraHeaders, ...(body === undefined ? {} : { 'Content-Type': 'application/json' }) },
      body: body === undefined ? undefined : JSON.stringify(body),
    })
    const result = await response.json()
    assert.equal(response.status, expected, JSON.stringify(result))
    return result
  }
  return { request, workspace }
}

test('the editor persists layout in YAML without changing the semantic workflow or proposal revision', async t => {
  const { request, workspace } = await serve(t)
  const path = '/workflows/' + template
  const original = await request(path)
  const { credential } = await request(path + '/assistant', {})
  const auth = { Authorization: 'Bearer ' + credential }
  const assistant = '/assistant' + path
  const { digest } = await request('/assistant/operation-schema')
  const context = await request(assistant + '/context', undefined, 200, auth)
  assert.equal(context.workflowKey, template)
  assert.equal(context.revision, original.revision)
  assert.equal((await request('/assistant/workflows/resolved.yaml/context', undefined, 403, auth)).error.code, 'ASSISTANT_SCOPE')
  assert.equal((await request(assistant + '/context', undefined, 403)).error.code, 'ASSISTANT_SCOPE')
  assert.equal((await request(path + '/save', { version: original.version }, 403, { Origin: 'https://example.org' })).error.code, 'ORIGIN')

  const { transitions, ...step } = original.workflow.workflow.find(step => step.id === 'parse')
  step.hyperparameters = { limit: 2500 }
  const proposalId = randomUUID()
  const proposal = { baseRevision: original.revision, digest, proposalId, edits: [{ kind: 'putStep', step }] }
  const preview = await request(assistant + '/preview', proposal, 200, auth)
  assert.equal(preview.changes[0].after.hyperparameters.limit, 2500)
  const staged = await request(assistant + '/proposals', proposal, 200, auth)
  assert.deepEqual(await request(assistant + '/proposals', proposal, 200, auth), staged)

  const layout = { parse: { x: 178, y: 32 } }
  const moved = await request(path + '/draft', { version: original.version, draft: { workflow: original.workflow, layout } })
  assert.equal(moved.revision, original.revision)
  assert.notEqual(moved.version, original.version)
  assert.equal((await request(path + '/draft', { version: original.version, draft: original }, 409)).error.code, 'STALE_DRAFT')
  const saved = await request(path + '/save', { version: moved.version })
  assert.equal(saved.dirty, false)
  const savedFile = join(workspace, template)
  const yaml = readFileSync(savedFile, 'utf8')
  assert.deepEqual(parse(yaml).layout, layout)
  assert.equal(canonical(inspect(yaml, catalog)), canonical(original.workflow))
  assert.equal((await request(assistant + '/proposals/' + proposalId, undefined, 200, auth)).status, 'pending')

  const accepted = await request(path + '/proposals/' + proposalId, { accept: true })
  assert.deepEqual(accepted.layout, layout)
  assert.deepEqual(parse(readFileSync(savedFile, 'utf8')).workflow.find(step => step.id === 'parse').hyperparameters, { limit: 1000 })
  assert.equal((await request(path)).workflow.workflow.find(step => step.id === 'parse').hyperparameters.limit, 2500)

  const laterId = randomUUID()
  const nextProposal = { ...proposal, baseRevision: accepted.revision, proposalId: laterId }
  await request(assistant + '/proposals', nextProposal, 200, auth)
  const next = structuredClone(accepted)
  next.workflow.workflow[1].hyperparameters.limit = 2501
  await request(path + '/draft', { version: accepted.version, draft: next })
  assert.equal((await request(assistant + '/proposals/' + laterId, undefined, 200, auth)).status, 'stale')
  assert.equal((await request(path + '/proposals/' + laterId, { accept: true }, 409)).error.code, 'STALE_PROPOSAL')
})

test('the editor rejects incomplete transitions and resolves and runs the Log report fixture', async t => {
  const { request, workspace } = await serve(t)
  const path = '/workflows/' + template
  const original = await request(path)
  const invalid = structuredClone(original)
  invalid.workflow.workflow[0].transitions[0].inputs = {}
  const updated = await request(path + '/draft', { version: original.version, draft: invalid })
  assert.equal((await request(path + '/save', { version: updated.version }, 400)).error.code, 'INVALID_GRAPH')
  const restored = await request(path + '/draft', { version: updated.version, draft: original })
  const saved = await request(path + '/save', { version: restored.version })
  const resolved = await request(path + '/resolve', { revision: saved.savedRevision, values: { parse: { limit: 100 } }, context: {} })
  assert.equal(resolved.workflow.kind, 'resolved')
  assert.equal(resolved.workflow.workflow[1].hyperparameters.limit, 100)

  for (const [fixture, parses, metrics] of [['normal.log', 1, 2], ['alternate.log', 2, 4]]) {
    const run = await request('/workflows/' + resolved.key + '/run', { revision: resolved.savedRevision, inputs: { file: fixture } })
    let result
    for (let attempt = 0; attempt < 240; attempt++) {
      const response = await request('/runs/' + run.id)
      if (!['queued', 'running'].includes(response.run.status)) { result = response; break }
      await delay(80)
    }
    assert.equal(result?.run.status, 'succeeded', JSON.stringify(result?.run.error))
    assert.equal(result.run.executions.filter(item => item.stepId === 'parse').length, parses)
    assert.equal(result.run.executions.filter(item => item.stepId === 'metrics').length, metrics)
    assert.match(result.run.executions.at(-1).outputs.text, /Successful requests/)
    assert(result.events.some(event => event.type === 'run.succeeded'))
  }

  const file = join(workspace, resolved.key)
  const arranged = parse(readFileSync(file, 'utf8'))
  arranged.layout = { parse: { x: 400, y: 280 } }
  writeFileSync(file, stringify(arranged))
  assert.equal((await request('/workflows/' + resolved.key)).revision, resolved.revision)
  delete arranged.layout
  writeFileSync(file, stringify(arranged))
  assert.equal((await request('/workflows/' + resolved.key)).revision, resolved.revision)
})
