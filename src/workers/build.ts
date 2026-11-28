import { spawnSync } from 'node:child_process'
import { existsSync, mkdirSync } from 'node:fs'
import { join } from 'node:path'
import { problem } from '../contracts/types.js'
import { root } from '../core/catalog.js'

export const buildSources: Readonly<Record<string, string>> = {
  'build/main.mjs': 'main.mts',
  'build/main': 'main.c',
}

export function buildExecutor(directory: string): void {
  for (const [entry, source] of Object.entries(buildSources)) {
    const path = join(directory, source)
    if (!existsSync(path)) continue
    const output = join(directory, 'build')
    mkdirSync(output, { recursive: true })
    const command = source.endsWith('.c') ? process.env.CC ?? 'cc' : process.execPath
    const args = source.endsWith('.c') ?
      ['-std=c11', '-Wall', '-Wextra', '-O2', path, '-o', join(directory, entry)] :
      [join(root, 'node_modules/typescript/bin/tsc'), '--target', 'ES2024', '--module', 'NodeNext', '--strict',
        '--types', 'node', '--skipLibCheck', '--ignoreConfig', '--outDir', output, path]
    const result = spawnSync(command, args, { cwd: root, encoding: 'utf8' })
    if (result.status !== 0) problem('EXECUTOR_BUILD', result.error?.message ?? (result.stdout + result.stderr).slice(-4096))
  }
}
