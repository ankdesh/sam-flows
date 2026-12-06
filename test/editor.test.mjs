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

test('workflow creation derives internal IDs from filenames and keeps paths distinct', async t => {
  const { request } = await serve(t)
  const first = await request('/workflows', { key: 'one/Daily-report.yaml' })
  const second = await request('/workflows', { key: 'two/Daily-report.yaml' })
  const prefixed = await request('/workflows', { key: '2026.yml' })
  const legacy = await request('/workflows', { key: 'legacy.yaml', id: 'Original-ID' })
  assert.equal(first.workflow.id, 'Daily-report')
  assert.equal(second.workflow.id, first.workflow.id)
  assert.notEqual(first.key, second.key)
  assert.equal(prefixed.workflow.id, 'workflow-2026')
  assert.equal(legacy.workflow.id, 'Original-ID')
  assert.equal((await request('/workflows', { key: first.key }, 409)).error.code, 'WORKFLOW_EXISTS')
  assert.equal((await request('/workflows/template.yaml')).workflow.id, 'log-report')
  const { credential } = await request('/workflows/' + encodeURIComponent(first.key) + '/assistant', {})
  const path = '/assistant/workflows/' + encodeURIComponent(second.key) + '/context'
  assert.equal((await request(path, undefined, 403, { Authorization: 'Bearer ' + credential })).error.code, 'ASSISTANT_SCOPE')
})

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

  const layout = { parse: { x: 178, y: 32, label: 'Read request rows' } }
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
  const reopened = await request(path)
  assert.deepEqual(reopened.layout, layout)
  assert.equal(reopened.revision, original.revision)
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

test('catalog hierarchy exposes application operations and supports application-scoped editor checks', async t => {
  const { request, workspace } = await serve(t)
  const catalogResponse = await request('/catalog')
  assert(catalogResponse.hierarchy.shared.some(op => op.id === 'parse-log'))
  assert(!catalogResponse.hierarchy.shared.some(op => op.id === 'drain-parse-log'))
  assert(catalogResponse.hierarchy.applications['log-analysis']?.some(op => op.id === 'drain-parse-log'))

  const scopedCatalog = await request('/catalog?application=log-analysis')
  assert(scopedCatalog.operations.some(op => op.id === 'drain-parse-log'))
  assert(scopedCatalog.operations.some(op => op.id === 'parse-log'))

  const appFlowDir = join(root, 'applications/log-analysis/workflows/extract-log-values')
  cpSync(appFlowDir, join(workspace, 'extract-log-values'), { recursive: true })
  const key = 'extract-log-values/template.yaml'
  const opened = await request('/workflows/' + encodeURIComponent(key))
  assert.equal(opened.workflow.application, 'log-analysis')
  assert.deepEqual(await request('/workflows/' + encodeURIComponent(key) + '/diagnostics'), [])

  const { credential } = await request('/workflows/' + encodeURIComponent(key) + '/assistant', {})
  const auth = { Authorization: 'Bearer ' + credential }
  const { digest } = await request('/assistant/operation-schema')
  const context = await request('/assistant/workflows/' + encodeURIComponent(key) + '/context', undefined, 200, auth)
  assert(context.operations.some(op => op.id === 'drain-parse-log'))

  const parseStep = opened.workflow.workflow.find(step => step.id === 'parse')
  const updatedStep = { ...parseStep, hyperparameters: { ...parseStep.hyperparameters, depth: 5 } }
  delete updatedStep.transitions
  const preview = await request('/assistant/workflows/' + encodeURIComponent(key) + '/preview', {
    baseRevision: opened.revision, digest, edits: [{ kind: 'putStep', step: updatedStep }],
  }, 200, auth)
  assert.equal(preview.changes[0].after.hyperparameters.depth, 5)
})

test('catalog operation details and step program endpoints expose read-only manifests, assets, and sources safely', async t => {
  const { request, workspace } = await serve(t)

  const parseDetails = await request('/catalog/operations/parse-log')
  assert.equal(parseDetails.scope, 'shared')
  assert.equal(parseDetails.application, null)
  assert.equal(parseDetails.operation.id, 'parse-log')
  assert.equal(Object.hasOwn(parseDetails.operation, 'directory'), false)
  assert.equal(Object.hasOwn(parseDetails.executor, 'directory'), false)
  assert(parseDetails.operationFiles.some(file => file.name === 'operation.yaml' && file.content.includes('parse-log')))
  assert.equal(parseDetails.executor.id, 'python-parser')
  assert(parseDetails.executorFiles.some(file => file.name === 'executor.yaml'))
  assert(parseDetails.executorFiles.some(file => file.name === 'main.py' && file.content.length > 0))

  const reportDetails = await request('/catalog/operations/build-report')
  assert(reportDetails.operationFiles.some(file => file.name === 'report.md' && file.content.includes('Log report')))
  assert(reportDetails.operationFiles.some(file => file.name === 'fixture.json'))
  assert(reportDetails.executorFiles.some(file => file.name === 'main.mts' && file.content.length > 0))

  const metricsDetails = await request('/catalog/operations/calculate-metrics')
  assert.equal(metricsDetails.executor.id, 'native-metrics')
  assert(metricsDetails.executorFiles.some(file => file.name === 'main.c' && file.content.length > 0))
  const binaryEntry = metricsDetails.executorFiles.find(file => file.name === 'build/main')
  assert.equal(binaryEntry?.binary, true)

  assert.equal((await request('/catalog/operations/execute-log-extraction', undefined, 404)).error.code, 'UNKNOWN_OPERATION')
  const scopedDetails = await request('/catalog/operations/execute-log-extraction?application=log-analysis')
  assert.equal(scopedDetails.scope, 'application')
  assert.equal(scopedDetails.application, 'log-analysis')
  assert(scopedDetails.executorFiles.some(file => file.name === 'main.py'))
  assert(scopedDetails.executorFiles.some(file => file.name === 'verify.py'))

  cpSync(join(root, 'applications/log-analysis/workflows/extract-log-values'), join(workspace, 'extract-log-values'), { recursive: true })
  const resolvedKey = encodeURIComponent('extract-log-values/resolved.yaml')
  const program = await request(`/workflows/${resolvedKey}/steps/extract/program?param=program`)
  assert.equal(program.path, 'example.py')
  assert.equal(program.verified, true)
  assert.match(program.content, /RESULT/)
  assert.equal((await request(`/workflows/${resolvedKey}/steps/missing/program?param=program`, undefined, 404)).error.code, 'UNKNOWN_STEP')
  assert.equal((await request(`/workflows/${resolvedKey}/steps/extract/program?param=missing`, undefined, 404)).error.code, 'UNKNOWN_PROGRAM')
})
