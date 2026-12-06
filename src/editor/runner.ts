import { execFile, spawn } from 'node:child_process'
import { randomUUID } from 'node:crypto'
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { promisify } from 'node:util'
import { problem, type Values } from '../contracts/types.js'
import { root } from '../core/catalog.js'
import { resolveWorkflowV2 } from '../core/definition.js'
import { Engine } from '../core/engine.js'
import { processWorker } from '../workers/process.js'
import { SqliteStore } from '../orchestrators/dsh/store.js'
import type { Drafts } from './draft.js'

const execute = promisify(execFile)

export class EditorRunner {
  private status: string | undefined
  private readonly controller = new AbortController()
  private readonly product = process.env.WORKFLOW_EDITOR_DSH_PRODUCT
  private readonly environment: NodeJS.ProcessEnv
  private readonly store: SqliteStore
  private readonly engine: Engine

  constructor(readonly drafts: Drafts, state: string) {
    this.environment = { ...process.env, WORKFLOW_STATE: state, WORKFLOW_CATALOG: drafts.catalog.directory }
    this.store = new SqliteStore(state)
    this.engine = new Engine(this.store, drafts.catalog, processWorker())
    if (this.product) {
      const [launcher, ...args] = this.launch('serve')
      const scheduler = spawn(process.execPath, [launcher, ...args], {
        cwd: this.product, env: this.environment, stdio: ['ignore', 'ignore', 'inherit'],
      })
      this.controller.signal.addEventListener('abort', () => scheduler.kill('SIGTERM'), { once: true })
      scheduler.once('error', error => { this.status = error.message })
      scheduler.once('exit', code => { this.status = 'The dsh scheduler stopped with status ' + code + '.' })
    } else {
      // The CLI scheduler owns the same SQLite state and its scheduler lock.
      // Use a child process so the editor can select its state independently.
      const scheduler = spawn(process.execPath, [join(root, 'scripts/workflow-v2.mjs'), 'serve'], {
        cwd: root, env: this.environment, stdio: ['ignore', 'ignore', 'inherit'],
      })
      this.controller.signal.addEventListener('abort', () => scheduler.kill('SIGTERM'), { once: true })
      scheduler.once('error', error => { this.status = error.message })
      scheduler.once('exit', code => { this.status = 'The scheduler stopped with status ' + code + '.' })
    }
  }

  private launch(...args: string[]) {
    return [resolve(this.product!, 'scripts/launch.mjs'), 'workflow-runner-ai', ...args]
  }

  close() { this.controller.abort(); this.store.close() }

  async resolve(key: string, revision: string, supplied: Values, context: Values) {
    const { path, source, workflow } = this.drafts.saved(key, revision)
    if (workflow.kind !== 'template') problem('WORKFLOW_KIND', 'Resolve a saved workflow template.')
    const suffix = '.resolved-' + randomUUID().slice(0, 8) + '.yaml'
    const output = path.replace(/\.ya?ml$/i, suffix)
    const generated = workflow.workflow.some(step => Object.values(step.derivedParameters ?? {}).some(recipe =>
      recipe && typeof recipe === 'object' && ('generatePython' in recipe || 'generateText' in recipe)))
    if (!generated) await resolveWorkflowV2(source, output, supplied, context, this.drafts.catalog)
    else {
      if (!this.product) problem('MODEL_REQUIRED', 'Configure WORKFLOW_EDITOR_DSH_PRODUCT and the dsh model provider.')
      const temporary = mkdtempSync(join(tmpdir(), 'sam-flows-resolve-'))
      try {
        const input = join(temporary, 'template.yaml')
        const values = join(temporary, 'values.json')
        const preparation = join(temporary, 'context.json')
        writeFileSync(input, source)
        writeFileSync(values, JSON.stringify(supplied))
        writeFileSync(preparation, JSON.stringify(context))
        await execute(process.execPath, this.launch('resolve', input, '--output', output, '--values', values, '--context', preparation), {
          cwd: this.product, env: this.environment, signal: this.controller.signal,
        }).catch(error => problem('RESOLUTION_FAILED', String(error.stderr || error.message).trim()))
      } finally { rmSync(temporary, { recursive: true, force: true }) }
    }
    return this.drafts.get(key.replace(/\.ya?ml$/i, suffix))
  }

  start(key: string, revision: string, inputs: Values) {
    if (this.status) problem('SCHEDULER', this.status)
    const { path, workflow } = this.drafts.saved(key, revision)
    return this.engine.admit(workflow, inputs, path)
  }

  statusOf(id: string) { return { run: this.store.get(id), events: this.store.events(id) } }
  cancel(id: string) { return this.engine.cancel(id) }
}
