import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { existsSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { createServer } from 'node:net'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test } from 'node:test'
import { fileURLToPath } from 'node:url'

const script = fileURLToPath(new URL('../scripts/serve-all.sh', import.meta.url))

test('launcher resolves config paths and checks CLI ports without writing state', async t => {
  const directory = mkdtempSync(join(tmpdir(), 'sam-launch-config-'))
  t.after(() => rmSync(directory, { recursive: true, force: true }))
  const occupied = createServer()
  t.after(() => new Promise(resolve => occupied.close(resolve)))
  await new Promise((resolve, reject) => occupied.listen(0, '127.0.0.1', resolve).once('error', reject))
  const { port } = occupied.address()
  const range = port < 65528 ? [port, port + 7] : [port - 7, port]
  const paths = { launcher: join(directory, 'launcher.toml'), state: join(directory, 'launcher-state') }
  writeFileSync(join(directory, 'services.json'), JSON.stringify({
    schema_version: 1,
    workflow_editor: { service: { port }, workspace: 'json-workspace' },
  }))
  writeFileSync(paths.launcher, [
    'service_config = "services.json"', 'launcher_state = "launcher-state"',
    'workspace = "toml-workspace"', 'port_range = "' + range.join('-') + '"',
  ].join('\n'))

  const dryRun = (...args) => spawnSync(script, ['start', '--dry-run', '--launcher-config', paths.launcher, ...args],
    { cwd: tmpdir(), encoding: 'utf8', timeout: 5000 })
  const automatic = dryRun()
  assert.equal(automatic.status, 0, automatic.stderr)
  const address = automatic.stdout.match(/127\.0\.0\.1:(\d+)/)
  const chosen = Number(address?.[1])
  assert(chosen >= range[0] && chosen <= range[1] && chosen !== port)
  assert(automatic.stdout.includes(join(directory, 'toml-workspace')))

  const pinned = dryRun('--editor-port', String(port))
  assert.equal(pinned.status, 1)
  assert.match(pinned.stderr, /unavailable/)
  const workspace = dryRun('--workspace', directory)
  assert.equal(workspace.status, 0, workspace.stderr)
  assert(workspace.stdout.includes('(workspace ' + directory + ')'))
  assert.equal(existsSync(paths.state), false)
})

test('launcher rejects listeners outside loopback', () => {
  const output = spawnSync(script, ['start', '--dry-run', '--host', '0.0.0.0'], { encoding: 'utf8', timeout: 5000 })
  assert.equal(output.status, 1)
  assert.match(output.stderr, /Use a local listener host/)
})
