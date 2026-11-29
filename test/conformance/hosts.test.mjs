import assert from 'node:assert/strict'
import { cpSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { spawn, spawnSync } from 'node:child_process'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { setTimeout as delay } from 'node:timers/promises'
import { test } from 'node:test'
import { parse } from 'yaml'

const root = resolve(import.meta.dirname, '../..')
const example = join(root, 'applications/log-analysis/workflows/log-report')
const workflow = join(example, 'resolved.yaml')
const inputs = name => join(example, name + '.inputs.json')

function cli(host, directory, args, extra = {}) {
  const command = host === 'dsh'
    ? [process.execPath, join(root, 'scripts/workflow-v2.mjs')]
    : ['python3', '-m', 'sam_flows']
  const child = spawn(command[0], [...command.slice(1), ...args], {
    env: { ...process.env, WORKFLOW_STATE: directory, PYTHONPATH: join(root, 'python'),
      WORKFLOW_NODE: process.execPath, ...extra },
    stdio: ['ignore', 'pipe', 'pipe'], cwd: root,
  })
  let stdout = '', stderr = ''
  child.stdout.on('data', chunk => { stdout += chunk })
  child.stderr.on('data', chunk => { stderr += chunk })
  const result = new Promise((done, fail) => {
    child.on('error', fail)
    child.on('close', code => {
      try { done({ code, value: stdout ? JSON.parse(stdout) : undefined, stderr }) }
      catch (error) { fail(new Error('Invalid command output: ' + stdout + stderr, { cause: error })) }
    })
  })
  return { child, result }
}
async function ok(...args) {
  const result = await cli(...args).result
  assert.equal(result.code, 0, result.stderr || JSON.stringify(result.value?.error))
  return result.value
}
async function waitFor(check) {
  for (let retry = 0; retry < 80; retry++) {
    const value = await check()
    if (value) return value
    await delay(80)
  }
  throw new Error('Run did not reach the expected state.')
}

for (const host of ['dsh', 'python']) {
  test(host + ' runs the shared workflow, fan-out, join, and back edge', async () => {
    const directory = mkdtempSync(join(tmpdir(), 'sam-conformance-'))
    const exampleCopy = join(directory, 'definitions')
    cpSync(example, exampleCopy, { recursive: true })
    const withLayout = join(exampleCopy, 'resolved.yaml')
    const definition = JSON.parse(readFileSync(withLayout, 'utf8'))
    definition.layout = { parse: { x: -130, y: 37, label: 'Read request rows' }, metrics: { x: 481.5, y: 92 } }
    writeFileSync(withLayout, JSON.stringify(definition))
    const daemon = cli(host, directory, ['serve'])
    try {
      const [first, second] = await Promise.all(['normal', 'alternate'].map(name =>
        ok(host, directory, ['run', withLayout, '--inputs', inputs(name), '--queue'])))
      const runs = await Promise.all([first, second].map(run =>
        waitFor(async () => {
          const current = await ok(host, directory, ['status', run.id])
          return ['queued', 'running'].includes(current.status) ? null : current
        })))
      assert.deepEqual(runs.map(run => run.status), ['succeeded', 'succeeded'])
      assert.deepEqual(runs.map(run => run.executions.filter(task => task.stepId === 'parse').length), [1, 2])
      assert.deepEqual(runs.map(run => run.executions.filter(task => task.stepId === 'metrics').length), [2, 4])
      assert.match(runs[0].executions.at(-1).outputs.text, /Successful requests: 2 .*20 ms/)
      assert.match(runs[1].executions.at(-1).outputs.text, /Successful requests: 1 .*11 ms/)
      for (const run of runs) {
        assert(!Object.hasOwn(run.workflow, 'layout'))
        const events = await ok(host, directory, ['events', run.id])
        assert.deepEqual(events.map(event => event.sequence), events.map((_, index) => index + 1))
        assert(events.filter(event => event.type === 'step.ready' && event.stepId === 'report')
          .every(event => event.parents.length === 2))
      }
    } finally {
      daemon.child.kill('SIGTERM')
      await daemon.result
      rmSync(directory, { recursive: true, force: true })
    }
  })

  test(host + ' reports limits and incomplete joins', async () => {
    const directory = mkdtempSync(join(tmpdir(), 'sam-guards-'))
    try {
      const document = JSON.parse(readFileSync(workflow, 'utf8'))
      const source = join(directory, 'workflow.yaml')
      const sourceInputs = join(directory, 'inputs.json')
      writeFileSync(sourceInputs, JSON.stringify({ file: join(example, 'normal.log') }))
      const changed = async (options, expected) => {
        writeFileSync(source, JSON.stringify(options))
        const result = await cli(host, directory, ['run', source, '--inputs', sourceInputs]).result
        assert.equal(result.value?.error?.code, expected, result.stderr)
        assert.equal(result.code, expected ? 1 : 0)
      }
      await changed({ ...document, hyperparameters: { limits: { run: 2 } } }, 'EXECUTION_LIMIT')
      await changed({ ...document, hyperparameters: { limits: { operations: { 'calculate-metrics': 1 } } } }, 'EXECUTION_LIMIT')
      await changed({ ...document, hyperparameters: { limits: { run: -1, operations: { 'calculate-metrics': -1 } } } }, undefined)
      document.workflow.find(step => step.id === 'metrics').transitions.pop()
      await changed(document, 'INCOMPLETE_JOIN')
    } finally {
      rmSync(directory, { recursive: true, force: true })
    }
  })

  test(host + ' recovers an interrupted claim and uses a shared replacement', async () => {
    const directory = mkdtempSync(join(tmpdir(), 'sam-recovery-'))
    const catalog = join(directory, 'catalog')
    for (const kind of ['operations', 'executors']) cpSync(join(root, kind), join(catalog, kind), { recursive: true })
    const entry = join(catalog, 'executors/report-renderer/build/main.mjs')
    const original = readFileSync(entry, 'utf8')
    const extra = { WORKFLOW_CATALOG: catalog }
    const preview = join(directory, 'preview.yaml')
    const source = JSON.parse(readFileSync(join(root, 'applications/log-analysis/workflows/log-preview/resolved.yaml')))
    const first = source.workflow[0]
    source.workflow.push({ ...first, id: 'second' })
    first.transitions = [{ to: 'second', inputs: first.inputs }]
    writeFileSync(preview, JSON.stringify(source))
    const daemon = cli(host, directory, ['serve'], extra)
    try {
      writeFileSync(entry, `import { createInterface } from 'node:readline';
const reader = createInterface({ input: process.stdin });
const { value } = await reader[Symbol.asyncIterator]().next();
if (JSON.parse(value).stepId === 'second') await new Promise(done => setTimeout(done, 2500));
console.log(JSON.stringify({ type: 'result', status: 'succeeded', outputs: { text: 'Initial output', retry: false } }));
reader.close();`)
      const { id } = await ok(host, directory, ['run', preview, '--queue'], extra)
      const active = await waitFor(async () => {
        const run = await ok(host, directory, ['status', id], extra)
        return run.executions[1]?.status === 'active' ? run : null
      })
      daemon.child.kill('SIGKILL')
      await daemon.result
      const interrupted = await cli(host, directory, ['resume', id], extra).result
      assert.equal(interrupted.value.status, 'interrupted')
      writeFileSync(entry, original + '\n// shared replacement\n')
      const run = await ok(host, directory, ['retry', id, '--execution', active.executions[1].id, '--acknowledge'], extra)
      assert.equal(run.executions[1].attempts.length, 2)
      assert.notEqual(run.executions[1].executorDigest, active.executions[1].executorDigest)
      assert.equal(run.executions[0].attempts.length, 1)
      assert.equal(run.executions[0].outputs.text, 'Initial output')
      const other = await ok(host, directory, ['run', workflow, '--inputs', inputs('normal')], extra)
      assert.equal(other.executions.find(task => task.stepId === 'report').executorDigest, run.executions[1].executorDigest)
      const cancelled = await ok(host, directory, ['run', preview, '--queue'], extra)
      assert.equal((await ok(host, directory, ['cancel', cancelled.id], extra)).status, 'cancelled')
    } finally {
      daemon.child.kill('SIGKILL')
      await daemon.result
      rmSync(directory, { recursive: true, force: true })
    }
  })
}

for (const host of ['dsh', 'python']) {
  test(host + ' rejects invalid catalog references, duplicates, and v1 YAML', async () => {
    const directory = mkdtempSync(join(tmpdir(), 'sam-catalog-'))
    const catalog = join(directory, 'catalog')
    for (const kind of ['operations', 'executors']) cpSync(join(root, kind), join(catalog, kind), { recursive: true })
    const extra = { WORKFLOW_CATALOG: catalog }
    try {
      const version = await cli(host, directory, ['validate', join(root, 'examples/log-report.template.yaml')], extra).result
      assert.match(version.stderr, /WORKFLOW_VERSION/)
      const manifest = join(catalog, 'operations/open-log/operation.yaml')
      const operation = JSON.parse(readFileSync(manifest, 'utf8'))
      writeFileSync(manifest, JSON.stringify({ ...operation, executor: 'missing' }))
      const missing = await cli(host, directory, ['catalog'], extra).result
      assert.match(missing.stderr, /CATALOG_REFERENCE/)
      writeFileSync(manifest, JSON.stringify(operation))
      cpSync(join(catalog, 'executors/native-metrics'), join(catalog, 'executors/duplicate'), { recursive: true })
      const duplicate = await cli(host, directory, ['catalog'], extra).result
      assert.match(duplicate.stderr, /CATALOG_DUPLICATE/)
    } finally { rmSync(directory, { recursive: true, force: true }) }
  })
}

for (const host of ['dsh', 'python']) {
  test(host + ' joins inputs that arrive in reverse order', async () => {
    const directory = mkdtempSync(join(tmpdir(), 'sam-join-order-'))
    const catalog = join(directory, 'catalog')
    for (const kind of ['operations', 'executors']) cpSync(join(root, kind), join(catalog, kind), { recursive: true })
    const executor = join(catalog, 'executors/native-metrics')
    writeFileSync(join(executor, 'executor.yaml'), JSON.stringify({ id: 'native-metrics', runtime: 'node', entry: 'fixture.mjs' }))
    writeFileSync(join(executor, 'fixture.mjs'), `import { createInterface } from 'node:readline';
const reader = createInterface({ input: process.stdin });
const { value } = await reader[Symbol.asyncIterator]().next();
const { group, retry } = JSON.parse(value).inputs;
if (group === 'success') await new Promise(done => setTimeout(done, 750));
console.log(JSON.stringify({ type: 'result', status: 'succeeded', outputs: { group, retry, count: 1, averageMs: 15 } }));
reader.close();`)
    try {
      const run = await ok(host, directory, ['run', workflow, '--inputs', inputs('normal')], { WORKFLOW_CATALOG: catalog })
      const events = await ok(host, directory, ['events', run.id], { WORKFLOW_CATALOG: catalog })
      const finished = events.filter(event => event.type === 'step.succeeded' && event.stepId === 'metrics')
      assert.deepEqual(finished.map(event => event.outputs.group), ['failure', 'success'])
      assert.equal(run.executions.filter(task => task.stepId === 'report').length, 1)
      const report = events.find(event => event.type === 'step.ready' && event.stepId === 'report')
      assert.deepEqual(report.parents, finished.map(event => event.id))
    } finally { rmSync(directory, { recursive: true, force: true }) }
  })
}

for (const host of ['dsh', 'python']) {
  test(host + ' isolates application operations and uses the saved application on retry', async () => {
    const directory = mkdtempSync(join(tmpdir(), 'sam-application-'))
    const catalog = join(directory, 'catalog')
    const apps = join(directory, 'applications')
    const extra = { WORKFLOW_ROOT: directory, WORKFLOW_CATALOG: catalog }
    const localName = 'read-log-format'
    for (const category of ['operations', 'executors']) cpSync(join(root, category), join(catalog, category), { recursive: true })
    cpSync(join(root, 'schemas'), join(directory, 'schemas'), { recursive: true })
    for (const application of ['alpha', 'beta']) {
      cpSync(join(root, 'applications/log-analysis/operations', localName),
        join(apps, application, 'operations', localName), { recursive: true })
    }
    const executor = join(catalog, 'executors/log-format/main.mjs')
    const original = readFileSync(executor, 'utf8')
    const blocked = 'setTimeout(() => {}, 5000)\n'
    writeFileSync(executor, blocked)
    const scheduler = cli(host, directory, ['serve'], extra)
    try {
      const scope = await ok(host, directory, ['catalog', '--application', 'alpha'], extra)
      assert(scope.operations.some(op => op.id === localName))
      const shared = await ok(host, directory, ['catalog'], extra)
      assert(!shared.operations.some(op => op.id === localName))
      assert.match((await cli(host, directory, ['catalog', '--application', 'missing'], extra).result).stderr, /APPLICATION/)
      const writeWorkflow = (application, file) => {
        writeFileSync(file, JSON.stringify({
          schemaVersion: 2, kind: 'resolved', id: 'scoped', application,
          info: {}, entry: 'format', inputs: { type: 'object' },
          workflow: [{ id: 'format', operation: localName, hyperparameters: { log_format: '<Content>', depth: 4, st: 0.4 } }],
        }))
      }
      const resolved = join(directory, 'resolved.yaml')
      writeWorkflow('alpha', resolved)
      const run = await ok(host, directory, ['run', resolved, '--queue'], extra)
      await waitFor(async () => (await ok(host, directory, ['status', run.id], extra)).executions[0]?.status === 'active')
      scheduler.child.kill('SIGKILL')
      await scheduler.result
      writeFileSync(executor, original)
      const resumed = await cli(host, directory, ['resume', run.id], extra).result
      assert.equal(resumed.value.status, 'interrupted')
      writeWorkflow('beta', resolved)
      const [beta, result] = await Promise.all([
        ok(host, directory, ['run', resolved], extra),
        ok(host, directory, ['retry', run.id, '--execution', run.executions[0].id, '--acknowledge'], extra),
      ])
      assert.equal(beta.workflow.application, 'beta')
      assert.equal(result.workflow.application, 'alpha')
      assert.equal(result.executions[0].attempts.length, 2)
      assert.equal(result.executions[0].outputs.log_format, '<Content>')
      cpSync(join(apps, 'alpha/operations', localName), join(catalog, 'operations', localName), { recursive: true })
      assert.match((await cli(host, directory, ['catalog', '--application', 'alpha'], extra).result).stderr, /CATALOG_DUPLICATE/)
    } finally {
      scheduler.child.kill('SIGKILL')
      await scheduler.result
      rmSync(directory, { recursive: true, force: true })
    }
  })
}

test('both hosts parse malformed logs, use artifacts, and replay the same Python answer', async t => {
  const interpreter = process.env.WORKFLOW_PYTHON ?? 'python3'
  const dependencies = spawnSync(interpreter, ['-c', 'import pandas; from logparser.Drain import LogParser'],
    { stdio: 'ignore' })
  if (!process.env.WORKFLOW_PYTHON && dependencies.status !== 0) {
    t.skip('Install the log-analysis extra or select an interpreter with WORKFLOW_PYTHON.')
    return
  }
  assert.equal(dependencies.status, 0, 'Install the log-analysis extra in WORKFLOW_PYTHON.')
  const directory = mkdtempSync(join(tmpdir(), 'sam-log-replay-'))
  try {
    const sample = join(directory, 'mixed.log')
    const input = join(directory, 'inputs.json')
    const workflow = id => join(root, 'applications/log-analysis/workflows', id, 'resolved.yaml')
    writeFileSync(sample, 'INFO: accepted request 410\ninvalid line\nINFO: accepted request 420\n\n')
    writeFileSync(input, JSON.stringify({ file: sample, event_id: '6a01755d' }))
    const settings = { WORKFLOW_MODEL_PROVIDER: '', WORKFLOW_MODEL_NAME: '', OPENAI_API_KEY: '' }
    const outputs = (result, id) => result.executions.find(step => step.stepId === id).outputs
    const literalFormat = parse(readFileSync(workflow('log-templates'), 'utf8'))
    literalFormat.workflow[0].hyperparameters.log_format = '<A> <B> <C> <D> <E> <F> <Level>: <Content>'
    const literalWorkflow = join(directory, 'literal-format.yaml')
    const longInput = join(directory, 'long-line.json')
    const longLine = join(directory, 'long-line.log')
    writeFileSync(literalWorkflow, JSON.stringify(literalFormat))
    writeFileSync(longLine, 'word '.repeat(1200) + 'last\n')
    writeFileSync(longInput, JSON.stringify({ file: longLine }))
    for (const host of ['dsh', 'python']) {
      const skipped = await ok(host, directory, ['run', literalWorkflow, '--inputs', longInput], settings)
      assert.equal(outputs(skipped, 'parse').skipped_lines, 1)
      const params = await ok(host, directory, ['run', workflow('log-parameters'), '--inputs', input], settings)
      const parsed = outputs(params, 'parse')
      assert.deepEqual([parsed.total_lines_parsed, parsed.total_templates_found, parsed.skipped_lines], [2, 1, 2])
      assert.match(readFileSync(parsed.structuredFile, 'utf8'), /accepted request 410/)
      const csv = readFileSync(parsed.templatesFile, 'utf8')
      const eventId = csv.split('\n')[1].split(',')[0]
      writeFileSync(input, JSON.stringify({ file: sample, event_id: eventId }))
      const captured = await ok(host, directory, ['run', workflow('log-parameters'), '--inputs', input], settings)
      assert.deepEqual(outputs(captured, 'parameters').parameters, [['410'], ['420']])
      writeFileSync(input, JSON.stringify({ file: sample }))
      const ranked = await ok(host, directory, ['run', workflow('log-templates'), '--inputs', input], settings)
      assert.deepEqual(outputs(ranked, 'rank').templates, [
        { EventId: eventId, EventTemplate: 'accepted request <*>', Occurrences: 2 },
      ])
      const extracted = await ok(host, directory, ['run', workflow('extract-log-values'), '--inputs', input], settings)
      assert.deepEqual(JSON.parse(readFileSync(outputs(extracted, 'extract').resultFile, 'utf8')), { accepted: 2 })
      writeFileSync(input, JSON.stringify({ file: sample, query: 'Find request 420.' }))
      const prepared = await ok(host, directory, ['run', workflow('log-extraction-context'), '--inputs', input], settings)
      assert.equal(outputs(prepared, 'describe').matching_records[0].Content, 'accepted request 420')
      const empty = join(directory, 'empty.log')
      writeFileSync(empty, '')
      writeFileSync(input, JSON.stringify({ file: empty }))
      const noRecords = await ok(host, directory, ['run', workflow('log-templates'), '--inputs', input], settings)
      assert.deepEqual(outputs(noRecords, 'rank').templates, [])
      writeFileSync(input, JSON.stringify({ file: sample, event_id: eventId }))
    }
  } finally { rmSync(directory, { recursive: true, force: true }) }
})
