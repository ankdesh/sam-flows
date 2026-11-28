import { ExecutorRegistry, type WorkflowCordis } from '../host/cordis.js'

export function apply(ctx: WorkflowCordis): void {
  ctx.provide('workflowCatalog', new ExecutorRegistry())
}
