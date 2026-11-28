import { spawn } from 'node:child_process'
import { existsSync, mkdirSync, readFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import { join, resolve } from 'node:path'
import { pathToFileURL } from 'node:url'

const [profileName, ...args] = process.argv.slice(2)
const root = resolve(import.meta.dirname, '..')
const product = JSON.parse(readFileSync(join(root, 'harness.product.json'), 'utf8'))
if (!Object.hasOwn(product.profiles, profileName)) {
  throw new Error('Choose a profile: ' + Object.keys(product.profiles).join(', '))
}
const home = resolve(process.env.WORKFLOW_DSH_HOME ?? '.workflow-state/dsh')
const state = resolve(process.env.WORKFLOW_STATE ?? '.workflow-state/runs')
const workspace = resolve(process.env.WORKFLOW_WORKSPACE ?? '.workflow-state/workspace')
mkdirSync(state, { recursive: true, mode: 0o700 })
mkdirSync(workspace, { recursive: true, mode: 0o700 })
const require = createRequire(import.meta.url)
const dsh = join(root, 'node_modules/@ankdesh/dsh/lib/bin.js')
const { prepareProductProfile } = await import(pathToFileURL(require.resolve('@ankdesh/ankdesh-product-tools')).href)
const profile = product.profiles[profileName]
if (!existsSync(join(home, 'profiles', profileName, 'package.json')) || process.env.WORKFLOW_REFRESH_PROFILE === '1') {
  prepareProductProfile(root, home, {
    profileName, bundles: profile.bundles, localBundles: profile.localBundles.map(path => resolve(root, path)), patchReload: profile.patchReload,
  })
}
const command = [process.execPath, dsh, '--profile', profileName, ...args]
const stateLock = ['run', 'resume', 'retry', 'abandon'].includes(args[0]) ? join(state, 'runner.lock') : undefined
const workspaceLock = args[0] === 'accept-draft' ? join(workspace, 'accept.lock') : undefined
const lock = profileName.startsWith('workflow-runner') ? stateLock ?? workspaceLock : undefined
const [program, ...argv] = lock ? ['flock', '--exclusive', '--nonblock', '--no-fork', '--conflict-exit-code', '75', lock, ...command] : command
const child = spawn(program, argv, {
  stdio: 'inherit',
  env: { ...process.env, WORKFLOW_WORKSPACE: workspace, WORKFLOW_STATE: state, DSH_HOME: home, DSH_TELEMETRY_DISABLED: '1' },
})
child.on('error', error => { process.stderr.write(error.message + '\n'); process.exitCode = 1 })
child.on('exit', (code, signal) => {
  if (lock && code === 75) process.stderr.write('Another workflow process holds the state or workspace lock.\n')
  process.exitCode = code ?? (signal === 'SIGINT' ? 130 : 1)
})
for (const signal of ['SIGINT', 'SIGTERM']) process.on(signal, () => child.kill(signal))
