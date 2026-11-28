import { diagnostic, type Identity, type Json, type Manifest } from '../contracts/types.js'
import type { WorkflowCordis } from '../host/cordis.js'
import { Drafts } from '../host/drafts.js'
import { workspace } from '../host/settings.js'
import { readFileSync } from 'node:fs'

export const inject = ['workflowCatalog', 'tools', 'systemPrompt']
const toolNames = ['workflow_list_executors', 'workflow_describe_executor', 'workflow_validate', 'workflow_stage', 'workflow_stage_executor', 'workflow_draft_status']
type Scoped = { tools: { register(tool: unknown): void; restrict(filter: { allow: string[] }): void }; systemPrompt: { section(section: unknown): void } }
type AuthorContext = WorkflowCordis & { on(event: 'agent/created', listener: (value: { agent: { ctx: Scoped } }) => void): void }
type Define = (options: Record<string, unknown>) => unknown
const text = { type: 'string', required: true }
export const instructions =
  'You author workflow drafts for the configured workspace. Inspect executor contracts first. Use the workflow tools to validate and stage YAML or executor source. ' +
  'Report the draft ID, digest, and revision. The operator reviews and accepts drafts. Workflow YAML is version 1 and is either template or resolved. ' +
  'Only operation inputs can link to earlier outputs. Hyperparameters are fixed before a run. Executor drafts must export execute(request, signal) and optional resolve(request, signal), and include a node:test fixture.'

export async function apply(ctx: AuthorContext): Promise<void> {
  const library = '@ankdesh/dsh-tools'
  const { defineTool } = await import(library) as { defineTool: Define }
  const drafts = new Drafts(workspace(), ctx.workflowCatalog)
  ctx.on('agent/created', ({ agent }) => {
    const scope = agent.ctx
    scope.tools.restrict({ allow: [] })
    scope.systemPrompt.section({ name: 'workflow-authoring', order: 150, interpolate: false, text: instructions })
    const tool = (name: string, description: string, parameters: Record<string, unknown>, execute: (args: Record<string, string>) => unknown) => {
      scope.tools.register(defineTool({
        name, description, parameters,
        output: { schema: { type: 'json' }, render: (_args: unknown, value: Json) => [{ type: 'text', text: JSON.stringify(value) }] },
        execute: (args: Record<string, string>) => {
          try { return execute(args) } catch (error) { return { diagnostics: [diagnostic(error)] } }
        },
      }))
    }
    tool(toolNames[0], 'List exact executor contracts available in the workspace.', {}, () => ctx.workflowCatalog.list())
    tool(toolNames[1], 'Inspect one exact executor contract.', { id: text, version: text },
      args => ctx.workflowCatalog.describe(args as Identity))
    tool(toolNames[2], 'Validate workflow YAML. With no yaml argument, return the portable workflow schema.', { yaml: { type: 'string' } },
      ({ yaml }) => yaml === undefined ? JSON.parse(readFileSync(new URL('../../schemas/workflow.schema.json', import.meta.url), 'utf8')) : drafts.validate(yaml))
    tool(toolNames[3], 'Stage workflow YAML for operator review.', { yaml: text },
      ({ yaml }) => drafts.stage({ kind: 'workflow', yaml }))
    tool(toolNames[4], 'Stage executor manifest JSON, JavaScript module source, and node:test fixture.', { manifest: text, source: text, fixture: text },
      ({ manifest, source, fixture }) => drafts.stage({ kind: 'executor', manifest: JSON.parse(manifest) as Manifest, source, fixture }))
    tool(toolNames[5], 'Read status of a workflow or executor draft.', { id: text }, ({ id }) => drafts.status(id))
  })
}
