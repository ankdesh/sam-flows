import { randomUUID } from 'node:crypto'
import { readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { parseYaml } from '../../lib/contracts/validation.js'
import { WorkflowRunner } from '../../lib/core/run.js'
import { ExecutorRegistry } from '../../lib/host/cordis.js'
import { fingerprint } from '../../lib/host/files.js'
import { SqliteRunStore } from '../../lib/host/sqlite.js'
import { report } from '../../lib/plugins/report.js'
import { sample } from '../../lib/plugins/sample.js'

const [directory, boundary] = process.argv.slice(2)
const stop = () => process.kill(process.pid, 'SIGKILL')
const target = boundary === 'claimed' ? 'operation.requested' : 'operation.succeeded'
class CrashStore extends SqliteRunStore {
  save(previous, run, events) {
    super.save(previous, run, events)
    if (events.some(event => event.type === target)) stop()
  }
}
const store = new CrashStore(directory)
const catalog = new ExecutorRegistry()
for (const plugin of [sample, report]) catalog.register(plugin.manifest)
const runner = new WorkflowRunner(store, catalog, {
  async dispatch(request, signal) {
    return { status:'succeeded', output: await sample.execute(request, signal) }
  },
}, { id:randomUUID, now:Date.now, fingerprint })
const workflow = parseYaml(readFileSync(new URL('../../examples/log-report.resolved.yaml', import.meta.url), 'utf8'))
const run = runner.admit(workflow)
writeFileSync(join(directory, 'id'), run.id)
if (boundary === 'queued') stop()
await runner.resume(run.id)
