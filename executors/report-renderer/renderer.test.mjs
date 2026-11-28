import assert from 'node:assert/strict'
import { mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test } from 'node:test'
import { CatalogV2, check } from '../../lib/core/catalog.js'
import { processWorker } from '../../lib/workers/process.js'

test('one renderer satisfies the preview and full report operation contracts', async () => {
  const outputDirectory = mkdtempSync(join(tmpdir(), 'sam-renderer-'))
  try {
    const { operations, executors } = new CatalogV2().read()
    const executor = executors.get('report-renderer')
    for (const operationId of ['format-preview', 'build-report']) {
      const operation = operations.get(operationId)
      assert.equal(operation.executor, executor.id)
      const fixture = JSON.parse(readFileSync(join(operation.directory, 'fixture.json'), 'utf8'))
      check(operation.inputs, fixture.inputs, 'fixture inputs')
      const result = await processWorker()(executor, {
        type: 'execute', runId: 'fixture', stepId: operationId, operationId, executorId: executor.id,
        executionId: operationId, attemptId: operationId, inputs: fixture.inputs,
        hyperparameters: fixture.hyperparameters, derivedParameters: {}, operationDirectory: operation.directory,
        workflowDirectory: outputDirectory, outputDirectory,
      }, AbortSignal.timeout(5000))
      assert.equal(result.status, 'succeeded', JSON.stringify(result))
      check(operation.outputs, result.outputs, 'fixture outputs')
      assert.deepEqual(result.outputs, fixture.outputs)
    }
  } finally { rmSync(outputDirectory, { recursive: true, force: true }) }
})
