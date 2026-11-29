import { spawn } from 'node:child_process'
import { readFileSync } from 'node:fs'
import { dirname, join, resolve } from 'node:path'
import { createInterface } from 'node:readline'
import { setTimeout as delay } from 'node:timers/promises'
import { parseArgs } from 'node:util'
import { diagnostic, problem, type Values } from '../../contracts/types.js'
import { CatalogV2 } from '../../core/catalog.js'
import { inspect, resolveWorkflowV2, type Model } from '../../core/definition.js'
import { Engine } from '../../core/engine.js'
import { workspace } from '../../host/settings.js'
import { processWorker, type Dispatch } from '../../workers/process.js'
import { DraftsV2 } from './drafts.js'
import { SqliteStore } from './store.js'

type CommandContext = {
  cmdlineArgs: { get(): readonly string[] }; loader: { await(): Promise<unknown> }
  serial(name: string, ...args: Parameters<Dispatch>): ReturnType<Dispatch> | undefined
  get(name: string): unknown
}
export const inject = ['cmdlineArgs', 'loader']
const usage = [
  'validate FILE', 'resolve TEMPLATE --output FILE [--values JSON_FILE] [--context JSON_FILE]',
  'run RESOLVED [--inputs JSON_FILE] [--queue]', 'serve', 'status RUN', 'events RUN', 'resume RUN',
  'retry RUN --execution ID --acknowledge', 'cancel RUN', 'abandon RUN',
  'catalog [--application ID]',
  'accept-draft ID --digest DIGEST --revision REVISION',
].join('\n')

async function lock(directory: string, name = 'scheduler.lock'): Promise<(() => void) | undefined> {
  const child = spawn('flock', ['-n', join(directory, name), 'sh', '-c', 'printf "locked\\n"; cat >/dev/null'],
    { stdio: ['pipe', 'pipe', 'inherit'] })
  child.stdin.on('error', () => {})
  return new Promise((resolve, reject) => {
    child.once('error', reject)
    child.once('close', code => {
      if (code === 1) resolve(undefined)
      else if (code !== 0) reject(new Error('Could not acquire the scheduler lock.'))
    })
    createInterface({ input: child.stdout }).once('line', () => resolve(() => child.stdin.end()))
  })
}

export async function command(argv: readonly string[], model?: Model, dispatch: Dispatch = processWorker(model),
  signal = new AbortController().signal): Promise<{ value: unknown; code?: number }> {
  const [action, ...args] = argv
  if (!action || action === 'help' || action === '--help') return { value: usage }
  const options = {
    output: { type: 'string' }, values: { type: 'string' }, context: { type: 'string' }, inputs: { type: 'string' },
    queue: { type: 'boolean' }, digest: { type: 'string' }, revision: { type: 'string' },
    application: { type: 'string' }, execution: { type: 'string' }, acknowledge: { type: 'boolean' },
  } as const
  const valid = {
    validate: [], resolve: ['output', 'values', 'context'], run: ['inputs', 'queue'], serve: [], status: [], events: [],
    resume: [], retry: ['execution', 'acknowledge'], cancel: [], abandon: [], catalog: ['application'], 'accept-draft': ['digest', 'revision'],
  } as const
  if (!Object.hasOwn(valid, action)) problem('USAGE', 'Unknown command: ' + action)
  const { values, positionals } = parseArgs({ args, options: Object.fromEntries(
    valid[action as keyof typeof valid].map(key => [key, options[key]])), allowPositionals: true })
  if (positionals.length !== (['catalog', 'serve'].includes(action) ? 0 : 1)) problem('USAGE', usage)
  const [target] = positionals
  const catalog = new CatalogV2()
  const read = (file: unknown): Values => {
    if (typeof file !== 'string') return {}
    const value = JSON.parse(readFileSync(file, 'utf8'))
    if (!value || typeof value !== 'object' || Array.isArray(value)) problem('JSON_INPUT', 'Expected an object in ' + file)
    return value
  }
  if (action === 'catalog') {
    const { operations, executors } = catalog.read(values.application as string | undefined)
    return { value: { operations: [...operations.values()], executors: [...executors.values()] } }
  }
  if (action === 'validate') {
    const workflow = inspect(readFileSync(target, 'utf8'), catalog, dirname(resolve(target)))
    return { value: { valid: true, kind: workflow.kind } }
  }
  if (action === 'resolve') {
    if (typeof values.output !== 'string') problem('USAGE', 'Supply --output.')
    await resolveWorkflowV2(readFileSync(target, 'utf8'), resolve(values.output), read(values.values), read(values.context), catalog, model)
    return { value: { output: values.output } }
  }
  if (action === 'accept-draft') {
    if (typeof values.digest !== 'string' || typeof values.revision !== 'string') problem('USAGE', 'Supply --digest and --revision.')
    const unlock = await lock(catalog.directory, '.accept.lock')
    if (!unlock) problem('DRAFT_LOCK', 'Another operator is accepting a draft in this catalog.')
    try { return { value: new DraftsV2(workspace(), catalog).accept(target, values.digest, values.revision) } }
    finally { unlock() }
  }
  const store = new SqliteStore(process.env.WORKFLOW_STATE ?? '.workflow-state/v2-dsh')
  const engine = new Engine(store, catalog, dispatch)
  try {
    if (action === 'serve') {
      const unlock = await lock(store.directory)
      if (!unlock) problem('SCHEDULER_LOCK', 'A scheduler already owns this state directory.')
      try { engine.recover(); await engine.drive(undefined, signal) } finally { unlock() }
      return { value: { stopped: true } }
    }
    if (action === 'status') return { value: store.get(target) }
    if (action === 'events') return { value: store.events(target) }
    if (action === 'cancel') return { value: engine.cancel(target) }
    if (action === 'abandon') return { value: engine.abandon(target) }
    let id = target
    if (action === 'retry') {
      if (typeof values.execution !== 'string' || values.acknowledge !== true) problem('USAGE', 'Select --execution and --acknowledge.')
      engine.retry(id, values.execution)
    }
    if (action === 'run') {
      const file = resolve(target)
      const workflow = inspect(readFileSync(file, 'utf8'), catalog, dirname(file))
      const run = engine.admit(workflow, read(values.inputs), file)
      if (values.queue) return { value: run }
      id = run.id
    }
    while (!signal.aborted) {
      const state = store.get(id)
      if (!['queued', 'running'].includes(state.status)) return { value: state, code: state.status === 'succeeded' ? 0 : 1 }
      const unlock = await lock(store.directory)
      if (unlock) {
        try { engine.recover(); await engine.drive(id, signal) } finally { unlock() }
      } else await delay(80)
    }
    return { value: store.get(id), code: 130 }
  } finally { store.close() }
}

export function apply(ctx: CommandContext): void {
  const controller = new AbortController()
  const abort = () => controller.abort()
  process.once('SIGINT', abort)
  process.once('SIGTERM', abort)
  const exit = ctx.get('appExit') as (code: number) => void
  void ctx.loader.await().then(async () => {
    const result = await command(ctx.cmdlineArgs.get(), ctx.get('workflowModel') as Model | undefined,
      async (...args) => (await ctx.serial('workflow/v2/execute', ...args)) ??
        problem('DISPATCH', 'No workflow worker is registered.'), controller.signal)
    process.stdout.write((typeof result.value === 'string' ? result.value : JSON.stringify(result.value)) + '\n')
    exit(result.code ?? 0)
  }).catch(error => {
    process.stderr.write(JSON.stringify({ error: diagnostic(error) }) + '\n')
    exit(1)
  }).finally(() => {
    process.removeListener('SIGINT', abort)
    process.removeListener('SIGTERM', abort)
  })
}
