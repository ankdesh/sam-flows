import { registerExecutor, type WorkflowCordis, type ExecutorPlugin } from '../host/cordis.js'

export const inject = ['workflowCatalog']
export const report: ExecutorPlugin = {
  manifest: {
    identity: { id: 'text.report', version: '1.0.0' },
    hyperparameterSchema: { type: 'object', properties: { title: { type: 'string', minLength: 1, maxLength: 200 } }, required: ['title'], additionalProperties: false },
    inputSchema: { type: 'object', properties: { lines: { type: 'array', items: { type: 'string' }, maxItems: 1000 } }, required: ['lines'], additionalProperties: false },
    outputSchema: { type: 'object', properties: { text: { type: 'string' } }, required: ['text'], additionalProperties: false },
    hasResolver: true, resolverUsesModel: false, executionUsesModel: false, timeoutMs: 5000, retrySafe: true,
  },
  resolve: ({ context }) => ({ title: typeof context.title === 'string' ? context.title : 'Log preview' }),
  execute: ({ inputs, hyperparameters }) => ({ text: [hyperparameters.title, ...inputs.lines as string[]].join('\n') }),
}
export function apply(ctx: WorkflowCordis): void { registerExecutor(ctx, report) }
