import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { cpSync, mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'

const [forkPath, outputPath] = process.argv.slice(2)
if (!outputPath) throw new Error('Usage: node scripts/pack-fork.mjs BUILT_FORK ABSENT_OUTPUT_DIRECTORY')
const fork = resolve(forkPath)
const output = resolve(outputPath)
const source = resolve(import.meta.dirname, '..')
const expected = 'ddab9f2589912c0e309a38a3cdd56a9ec6a49bea'
function git(cwd, ...args) {
  const result = spawnSync('git', args, { cwd, encoding: 'utf8' })
  if (result.status !== 0) throw result.error ?? new Error(result.stderr.trim())
  return result.stdout.trim()
}
assert.equal(git(fork, 'rev-parse', 'HEAD'), expected, 'Expected the pinned dsh fork checkout.')
assert.equal(git(fork, 'status', '--porcelain'), '', 'The fork checkout must be clean.')
const recipe = mkdtempSync(join(tmpdir(), 'workflow-package-recipe-'))
try {
  for (const file of ['package.json', 'harness.product.json', 'profiles']) {
    cpSync(join(source, file), join(recipe, file), { recursive: true })
  }
  git(recipe, 'init', '-q')
  git(recipe, 'add', '.')
  git(recipe, '-c', 'user.name=Workflow Product', '-c', 'user.email=workflow@example.invalid', 'commit', '-qm', 'Pin the packaging recipe')
  const result = spawnSync(process.execPath, [join(fork, 'scripts/package-release/pack.mjs'),
    '--product', recipe, '--out', output, '--suffix', 'ankdesh.0', '--stock-cli'], { cwd: fork, stdio: 'inherit' })
  if (result.status !== 0) throw result.error ?? new Error('Fork packaging failed.')
} finally {
  rmSync(recipe, { recursive: true, force: true })
}
