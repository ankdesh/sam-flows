import { type Model } from '../../core/definition.js'
import { processWorker, type Dispatch } from '../../workers/process.js'

export function apply(ctx: { on(name: string, handler: Dispatch): unknown; get(name: string): unknown }): void {
  ctx.on('workflow/v2/execute', (...args) => processWorker(ctx.get('workflowModel') as Model | undefined)(...args))
}
