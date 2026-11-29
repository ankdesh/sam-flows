import assert from 'node:assert/strict'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test } from 'node:test'
import { CatalogV2, root } from '../lib/core/catalog.js'
import { inspect, resolveWorkflowV2 } from '../lib/core/definition.js'
import { DraftsV2 } from '../lib/orchestrators/dsh/drafts.js'
import { processWorker } from '../lib/workers/process.js'

const source = (...parts) => join(root, 'applications/log-analysis', ...parts)
const catalog = new CatalogV2(root)
const workflows = source('workflows')
const fixture = id => readFileSync(join(workflows, id, 'template.yaml'), 'utf8')
const settings = { log_format: '<Content>', depth: 4, st: 0.4 }

function scratch(t) {
  const directory = mkdtempSync(join(tmpdir(), 'sam-analysis-'))
  t.after(() => rmSync(directory, { force: true, recursive: true }))
  return directory
}

function worker(dir, operationId, inputs, hyperparameters = {}, model) {
  const { operations, executors } = catalog.read('log-analysis')
  const operation = operations.get(operationId)
  const executor = executors.get(operation.executor)
  const request = {
    type: 'execute', runId: 'test', stepId: 'step', operationId, executorId: executor.id,
    executionId: 'execution', attemptId: 'attempt', inputs, hyperparameters, derivedParameters: {},
    workflowDirectory: dir, outputDirectory: dir, operationDirectory: operation.directory,
  }
  return processWorker(model)(executor, request, AbortSignal.timeout(5000))
}

test('the log reader counts bytes and lines and bounds previews', async t => {
  const dir = scratch(t)
  const file = join(dir, 'sample.log')
  writeFileSync(file, '')
  assert.deepEqual((await worker(dir, 'get-log-stats', { file })).outputs, { file_size_bytes: 0, line_count: 0 })
  const data = 'é'.repeat(40000) + '\n' + 'second\n'.repeat(65000) + 'last'
  writeFileSync(file, data)
  assert.deepEqual((await worker(dir, 'get-log-stats', { file })).outputs,
    { file_size_bytes: Buffer.byteLength(data), line_count: 65002 })
  const sample = (await worker(dir, 'sample-log', { file }, { limit: 2 })).outputs
  assert.equal(Buffer.byteLength(sample.lines[0]), 512)
  assert.equal(sample.lines[1], 'second')
  assert.equal(sample.returned_count, 2)
  assert.equal((await worker(dir, 'sample-log', { file: file + '.missing' }, { limit: 2 })).error.code, 'LOG_FILE')
})

test('format inference validates scripted output and reports provider failures', async t => {
  const dir = scratch(t)
  const input = { lines: ['INFO: accepted request 410'] }
  const recovered = await worker(dir, 'infer-log-format', input, {}, async () =>
    'Format: {"log_format":"<Level>: <Content>","depth":"5","st":".6",}')
  assert.deepEqual(recovered.outputs, { log_format: '<Level>: <Content>', depth: 5, st: 0.6 })
  assert.deepEqual((await worker(dir, 'infer-log-format', input, {}, async () => 'invalid')).outputs, settings)
  assert.deepEqual((await worker(dir, 'infer-log-format', input, {}, async () =>
    '{"log_format":"[<Level>] <Content>","depth":5,"st":0.6}')).outputs, settings)
  assert.equal((await worker(dir, 'infer-log-format', { lines: [' '] }, {}, async () => {
    assert.fail('An empty sample must not call the model')
  })).error.code, 'EMPTY_LOG')
  assert.equal((await worker(dir, 'infer-log-format', input, {}, async () => {
    throw new Error('Scripted model failure')
  })).error.code, 'MODEL_PROVIDER')
})

test('resolution applies program policy before publishing and pins the exact bytes', async t => {
  const dir = scratch(t)
  const output = join(dir, 'resolved.yaml')
  const template = fixture('extract-log-values')
  for (const program of [
    'import pathlib\nRESULT = 1', 'RESULT = open("test")', 'RESULT = pd.read_csv("test")',
    'RESULT = __import__("re")', 'RESULT = df.__class__', 'df.head()',
  ]) {
    await assert.rejects(resolveWorkflowV2(template, output, {}, {}, catalog, async () => program),
      error => error.diagnostic.code === 'PROGRAM_POLICY')
    assert.equal(existsSync(output), false)
    assert.equal(existsSync(join(dir, '.workflow-programs')), false)
  }
  const resolved = await resolveWorkflowV2(template, output, {}, {}, catalog,
    async () => 'import re\nRESULT = {}\nRESULT["count"] = int(df["Content"].str.contains(re.escape("accepted")).sum())')
  const program = resolved.workflow[1].derivedParameters.program
  assert.equal(resolved.application, 'log-analysis')
  assert.equal(inspect(readFileSync(output, 'utf8'), catalog, dir).kind, 'resolved')
  writeFileSync(join(dir, program.path), 'RESULT = 2\n')
  assert.throws(() => inspect(readFileSync(output, 'utf8'), catalog, dir), /differs/)
})

test('application operation drafts bind their target and catalog revision', t => {
  const dir = scratch(t)
  const apps = join(dir, 'applications')
  const app = join(apps, 'alpha')
  mkdirSync(app, { recursive: true })
  mkdirSync(join(apps, 'beta'))
  const scoped = new CatalogV2(root, apps)
  const drafts = new DraftsV2(dir, scoped)
  const yaml = readFileSync(source('operations/read-log-format/operation.yaml'), 'utf8')
  const stage = application => drafts.stage({ kind: 'operation', application, yaml, files: { 'notes.txt': application } })
  const alpha = stage('alpha')
  const beta = stage('beta')
  assert.equal(drafts.accept(alpha.id, alpha.digest, alpha.revision).path, join(app, 'operations/read-log-format'))
  assert.equal(drafts.accept(beta.id, beta.digest, beta.revision).path, join(apps, 'beta/operations/read-log-format'))
  assert.equal(scoped.read().operations.has('read-log-format'), false)
  assert.equal(scoped.read('alpha').operations.get('read-log-format').directory, join(app, 'operations/read-log-format'))
  const changed = drafts.stage({ kind: 'operation', application: 'alpha',
    yaml: yaml.replace('id: read-log-format', 'id: new-format') })
  writeFileSync(join(app, 'operations/read-log-format/notes.txt'), 'changed')
  assert.throws(() => drafts.accept(changed.id, changed.digest, changed.revision), /changed/)
  assert.throws(() => scoped.read('missing'), /Unknown or invalid application/)
})
