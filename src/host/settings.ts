import { resolve } from 'node:path'
export function workspace(): string { return resolve(process.env.WORKFLOW_WORKSPACE ?? '.workflow-state/workspace') }
export function stateDirectory(): string { return resolve(process.env.WORKFLOW_STATE ?? '.workflow-state/runs') }
