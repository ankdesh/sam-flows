import { randomUUID } from 'node:crypto'
import { readFileSync } from 'node:fs'
import { parseArgs } from 'node:util'
import { diagnostic, problem, type Resolved, type Template, type Values } from '../contracts/types.js'
import { parseYaml, printYaml } from '../contracts/validation.js'
import { WorkflowRunner } from '../core/run.js'
import { inspect, resolveWorkflow } from '../core/workflow.js'
import { CordisAdapter, type WorkflowCordis } from '../host/cordis.js'
import { Drafts } from '../host/drafts.js'
import { atomicWrite, fingerprint } from '../host/files.js'
import { stateDirectory, workspace } from '../host/settings.js'
import { SqliteRunStore } from '../host/sqlite.js'

type CommandContext = WorkflowCordis & {
  cmdlineArgs: { get(): readonly string[] }; loader: { await(): Promise<unknown> }
  get(name: 'appExit'): (code: number) => void
}
export const inject = ['cmdlineArgs', 'loader', 'workflowCatalog']
const usage = [
  'validate FILE', 'resolve TEMPLATE --output FILE [--values JSON_FILE] [--context JSON_FILE]',
  'run RESOLVED [--queue]', 'status RUN', 'events RUN', 'resume RUN', 'retry RUN --acknowledge',
  'cancel RUN', 'abandon RUN', 'accept-draft ID --digest DIGEST --revision REVISION', 'catalog',
].join('\n')

export async function command(ctx: WorkflowCordis, argv: readonly string[]): Promise<{ value: unknown; code?: number }> {
  const [action, ...rest] = argv
  if (!action || action === '--help' || action === 'help') return { value: usage }
  const options = {
    output: { type: 'string' }, values: { type: 'string' }, context: { type: 'string' },
    digest: { type: 'string' }, revision: { type: 'string' }, acknowledge: { type: 'boolean' }, queue: { type: 'boolean' },
  } as const
  const valid = {
    validate: [], resolve: ['output', 'values', 'context'], run: ['queue'], status: [], events: [],
    resume: [], retry: ['acknowledge'], cancel: [], abandon: [], 'accept-draft': ['digest', 'revision'], catalog: [],
  } as const
  if (!Object.hasOwn(valid, action)) problem('USAGE', 'Unknown command ' + action)
  const allowed = valid[action as keyof typeof valid]
  const { values, positionals } = parseArgs({
    args: rest, allowPositionals: true, options: Object.fromEntries(allowed.map(name => [name, options[name]])),
  })
  if (positionals.length !== (action === 'catalog' ? 0 : 1)) problem('USAGE', 'Check command arguments: ' + action)
  const [target] = positionals
  if (action === 'catalog') return { value: ctx.workflowCatalog.list() }
  if (action === 'accept-draft') {
    if (typeof values.digest !== 'string' || typeof values.revision !== 'string') problem('USAGE', 'Supply --digest and --revision.')
    return { value: new Drafts(workspace(), ctx.workflowCatalog).accept(target, values.digest, values.revision) }
  }
  const adapter = new CordisAdapter(ctx)
  if (action === 'validate' || action === 'resolve') {
    const document = parseYaml(readFileSync(target, 'utf8'))
    if (action === 'validate') return { value: { valid: true, executors: inspect(document, ctx.workflowCatalog) } }
    if (typeof values.output !== 'string') problem('USAGE', 'Supply --output.')
    const read = (value: unknown): Values => {
      if (typeof value !== 'string') return {}
      const result: unknown = JSON.parse(readFileSync(value, 'utf8'))
      if (!result || Array.isArray(result) || typeof result !== 'object') problem('USAGE', 'Use a JSON object in ' + value)
      return result as Values
    }
    const resolved = await resolveWorkflow(document as Template, read(values.values), read(values.context), ctx.workflowCatalog, adapter, fingerprint)
    atomicWrite(values.output, printYaml(resolved))
    return { value: { output: values.output, sourceTemplateDigest: resolved.sourceTemplateDigest } }
  }
  const store = new SqliteRunStore(stateDirectory())
  try {
    const runner = new WorkflowRunner(store, ctx.workflowCatalog, adapter, { id: randomUUID, now: Date.now, fingerprint })
    if (action === 'status') return { value: runner.status(target) }
    if (action === 'events') {
      runner.status(target)
      return { value: store.events(target) }
    }
    if (action === 'cancel') return { value: { run: runner.cancel(target), requested: store.cancellationRequested(target) } }
    runner.recover()
    if (action === 'abandon') return { value: runner.abandon(target) }
    if (action === 'run') {
      const admitted = runner.admit(parseYaml(readFileSync(target, 'utf8')) as Resolved)
      if (values.queue) return { value: admitted }
      const completed = await runner.resume(admitted.id)
      return { value: completed, code: completed.status === 'succeeded' ? 0 : 1 }
    }
    const resumed = action === 'retry' ? await runner.retry(target, values.acknowledge === true) : await runner.resume(target)
    return { value: resumed, code: resumed.status === 'succeeded' ? 0 : 1 }
  } finally {
    store.close()
  }
}

export function apply(ctx: CommandContext): void {
  const exit = ctx.get('appExit')
  void ctx.loader.await().then(async () => {
    const result = await command(ctx, ctx.cmdlineArgs.get())
    process.stdout.write((typeof result.value === 'string' ? result.value : JSON.stringify(result.value)) + '\n')
    exit(result.code ?? 0)
  }).catch(error => {
    process.stderr.write(JSON.stringify({ error: diagnostic(error) }) + '\n')
    exit(1)
  })
}
