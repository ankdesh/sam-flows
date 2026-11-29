import { diagnostic, type Json } from '../../contracts/types.js'
import { workspace } from '../../host/settings.js'
import { CatalogV2, schema } from '../../core/catalog.js'
import { inspect } from '../../core/definition.js'
import { DraftsV2 } from './drafts.js'

type Scoped = {
  tools: { register(tool: unknown): void; restrict(filter: { allow: string[] }): void }
  systemPrompt: { section(section: unknown): void }
}
type Context = { on(event: 'agent/created', listener: (value: { agent: { ctx: Scoped } }) => void): void }
type Define = (options: Record<string, unknown>) => unknown
const text = { type: 'string', required: true }
export const inject = ['tools', 'systemPrompt']
export async function apply(ctx: Context): Promise<void> {
  const library = '@ankdesh/dsh-tools'
  const { defineTool } = await import(library) as { defineTool: Define }
  const catalog = new CatalogV2()
  const drafts = new DraftsV2(workspace(), catalog)
  ctx.on('agent/created', ({ agent }) => {
    const scope = agent.ctx
    scope.tools.restrict({ allow: [] })
    scope.systemPrompt.section({
      name: 'workflow-authoring', order: 150, interpolate: false,
      text: 'Inspect the operation catalog. Draft workflow YAML v2, operations, or executor source. ' +
        'Each step names one operation. Each operation names one executor. ' +
        'Stage the draft and report its ID, digest, and revision. The operator accepts the exact draft.',
    })
    const tool = (name: string, description: string, parameters: Record<string, unknown>,
      execute: (args: Record<string, string>) => unknown) => {
      scope.tools.register(defineTool({
        name, description, parameters,
        output: { schema: { type: 'json' }, render: (_args: unknown, value: Json) => [{ type: 'text', text: JSON.stringify(value) }] },
        execute: (args: Record<string, string>) => {
          try { return execute(args) } catch (error) { return { diagnostics: [diagnostic(error)] } }
        },
      }))
    }
    tool('workflow_list_operations', 'List operation contracts and their shared executors.',
      { application: { type: 'string' } }, ({ application }) => {
      const { operations, executors } = catalog.read(application)
      return { operations: [...operations.values()], executors: [...executors.values()] }
    })
    tool('workflow_validate', 'Validate workflow YAML. Without YAML, return the workflow schema.', { yaml: { type: 'string' } },
      ({ yaml }) => yaml === undefined ? schema('workflow') : { valid: true, kind: inspect(yaml, catalog).kind })
    tool('workflow_stage', 'Stage workflow YAML for review.', { yaml: text }, ({ yaml }) => drafts.stage({ kind: 'workflow', yaml }))
    for (const kind of ['operation', 'executor'] as const) {
      tool('workflow_stage_' + kind, 'Stage a ' + kind + ' manifest and its local text files.',
        { yaml: text, files: { type: 'string' }, ...(kind === 'operation' ? { application: { type: 'string' } } : {}) },
        ({ yaml, files, application }) => drafts.stage({
          kind, yaml, files: files === undefined ? {} : JSON.parse(files),
          ...(kind === 'operation' && application !== undefined ? { application } : {}),
        }))
    }
    tool('workflow_draft_status', 'Read draft status and its acceptance receipt.', { id: text }, ({ id }) => drafts.status(id))
  })
}
