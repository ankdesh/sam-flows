import assert from 'node:assert/strict'
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test } from 'node:test'
import { CatalogV2, root } from '../lib/core/catalog.js'
import { inspect, resolveWorkflowV2 } from '../lib/core/definition.js'
import { Engine } from '../lib/core/engine.js'
import { SqliteStore } from '../lib/orchestrators/dsh/store.js'

test('resolved workflow contains an exact generated program and rejects modified bytes', async () => {
  const scratch = mkdtempSync(join(tmpdir(), 'sam-derive-'))
  try {
    const catalog = new CatalogV2(root)
    const template = readFileSync(join(root, 'applications/log-analysis/workflows/log-report/generated.template.yaml'), 'utf8')
    const output = join(scratch, 'resolved.yaml')
    let calls = 0
    const resolved = await resolveWorkflowV2(template, output, { parse: { limit: 3 } }, { sample: 'SAMPLE RECORD' },
      catalog, async prompt => {
        ++calls
        assert.match(prompt, /SAMPLE RECORD/)
        return 'def parse(lines, timestamp_format):\n    return [1], [2], 0'
      })
    assert.equal(calls, 1)
    const parser = resolved.workflow.find(step => step.id === 'parse')
    assert.equal(parser.hyperparameters.limit, 3)
    const yaml = readFileSync(output, 'utf8')
    assert.equal(inspect(yaml, catalog, scratch).kind, 'resolved')
    writeFileSync(join(scratch, parser.derivedParameters.program.path), '# altered\n')
    assert.throws(() => inspect(yaml, catalog, scratch), /differs/)
  } finally { rmSync(scratch, { recursive: true, force: true }) }
})

test('a repeated or late result does not change a committed run', async () => {
  const scratch = mkdtempSync(join(tmpdir(), 'sam-events-'))
  const store = new SqliteStore(scratch)
  try {
    const catalog = new CatalogV2(root)
    const file = join(root, 'applications/log-analysis/workflows/log-preview/resolved.yaml')
    const result = { type: 'result', status: 'succeeded', outputs: { text: 'Preview', retry: false } }
    const runner = new Engine(store, catalog, async () => result)
    const { id } = runner.admit(inspect(readFileSync(file, 'utf8'), catalog), {}, file)
    await runner.drive(id)
    const committed = store.get(id)
    const task = committed.executions[0]
    assert.equal(committed.status, 'succeeded')
    runner.recover()
    runner.complete(id, task.id, task.attempts[0], result)
    runner.complete(id, task.id, 'late-attempt', result)
    assert.deepEqual(store.get(id), committed)
    assert.equal(store.events(id).filter(event => event.type === 'step.succeeded').length, 1)
  } finally {
    store.close()
    rmSync(scratch, { recursive: true, force: true })
  }
})
