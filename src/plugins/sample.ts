import { registerExecutor, type WorkflowCordis, type ExecutorPlugin } from '../host/cordis.js'

export const inject = ['workflowCatalog']
const lines = { type: 'array', items: { type: 'string' }, maxItems: 1000 }
export const sample: ExecutorPlugin = {
  manifest: {
    identity: { id: 'text.sample', version: '1.0.0' },
    hyperparameterSchema: { type: 'object', properties: { limit: { type: 'integer', minimum: 0, maximum: 1000 } }, required: ['limit'], additionalProperties: false },
    inputSchema: { type: 'object', properties: { lines }, required: ['lines'], additionalProperties: false },
    outputSchema: { type: 'object', properties: { lines }, required: ['lines'], additionalProperties: false },
    hasResolver: false, resolverUsesModel: false, executionUsesModel: false, timeoutMs: 5000, retrySafe: true,
  },
  execute({ inputs, hyperparameters }) {
    return { lines: (inputs.lines as string[]).slice(0, hyperparameters.limit as number) }
  },
}
export function apply(ctx: WorkflowCordis): void { registerExecutor(ctx, sample) }
