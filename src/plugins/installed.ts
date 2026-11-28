import { readFileSync, lstatSync } from 'node:fs'
import { join } from 'node:path'
import { pathToFileURL } from 'node:url'
import { canonical, validateManifest } from '../contracts/validation.js'
import { executorKey, problem, type Identity, type Manifest } from '../contracts/types.js'
import { registerExecutor, type WorkflowCordis } from '../host/cordis.js'
import { Drafts } from '../host/drafts.js'
import { fingerprint } from '../host/files.js'
import { workspace } from '../host/settings.js'

export const inject = ['workflowCatalog']
export async function apply(ctx: WorkflowCordis): Promise<void> {
  const entries: { executor: Identity; digest: string }[] = JSON.parse(process.env.WORKFLOW_EXECUTORS ?? '[]')
  if (!Array.isArray(entries)) problem('EXECUTOR_CONFIG', 'WORKFLOW_EXECUTORS must be an array.')
  if (entries.length === 0) return
  const drafts = new Drafts(workspace(), ctx.workflowCatalog)
  for (const entry of entries) {
    const path = drafts.executorPath(entry.executor)
    const read = (name: string) => {
      const target = join(path, name)
      if (!lstatSync(target).isFile()) problem('EXECUTOR_SOURCE', 'Expected a regular executor file.')
      return readFileSync(target, 'utf8')
    }
    const manifest = JSON.parse(read('manifest.json')) as Manifest
    validateManifest(manifest)
    const source = read('executor.mjs')
    const fixture = read('fixture.test.mjs')
    const expected = fingerprint(canonical({ kind: 'executor', manifest, source, fixture }))
    if (expected !== entry.digest || executorKey(manifest.identity) !== executorKey(entry.executor)) {
      problem('EXECUTOR_SOURCE', 'Executor files differ from the reviewed draft.')
    }
    const module = await import(pathToFileURL(join(path, 'executor.mjs')).href)
    if (typeof module.execute !== 'function') problem('EXECUTOR_SOURCE', 'Executor must export execute().')
    registerExecutor(ctx, { manifest, execute: module.execute, resolve: module.resolve })
  }
}
