import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { spawn } from 'node:child_process'
import { cpSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { join, relative, resolve } from 'node:path'
import { pathToFileURL } from 'node:url'

const [archivePath, outputPath, forkPath] = process.argv.slice(2)
if (!forkPath) throw new Error('Usage: node scripts/verify-archives.mjs ARCHIVES NEW_DIRECTORY FORK')
const archives = resolve(archivePath)
const output = resolve(outputPath)
const root = resolve(import.meta.dirname, '..')
const { archiveRegistry } = await import(pathToFileURL(resolve(forkPath, 'scripts/package-release/registry.mjs')).href)
const digest = (bytes, algorithm = 'sha256', encoding = 'hex') => createHash(algorithm).update(bytes).digest(encoding)
const manifest = readFileSync(join(archives, 'release-manifest.json'))
assert.equal(digest(manifest), readFileSync(join(archives, 'release-manifest.sha256'), 'utf8').trim())
const release = JSON.parse(manifest)
assert.equal(release.sourceCommit, 'ddab9f2589912c0e309a38a3cdd56a9ec6a49bea')
assert.equal(release.sourceDirty, false)
for (const entry of release.packages) {
  const bytes = readFileSync(join(archives, 'packages', entry.file))
  assert.equal(digest(bytes), entry.sha256, entry.name)
  assert.equal('sha512-' + digest(bytes, 'sha512', 'base64'), entry.integrity, entry.name)
}
mkdirSync(output)
for (const name of ['package.json', 'package-lock.json', 'tsconfig.json', 'harness.product.json', 'src', 'profiles', 'schemas', 'scripts', 'examples', 'applications', 'operations', 'executors', 'python', 'test']) {
  cpSync(join(root, name), join(output, name), { recursive: true })
}
const registry = await archiveRegistry(release, join(archives, 'packages'))
try {
  const pkg = JSON.parse(readFileSync(join(output, 'package.json'), 'utf8'))
  for (const profile of Object.values(release.profiles)) Object.assign(pkg.dependencies, profile.roots)
  // The stock fork packer rescopes this external dependency along with its own
  // packages. Keep the original published package at the same pinned version.
  pkg.overrides = { '@ankdesh/libreoffice-kit': 'npm:@deepseek-ai/libreoffice-kit@0.2.3' }
  writeFileSync(join(output, 'package.json'), JSON.stringify(pkg, null, 2) + '\n')
  const command = (program, args) => new Promise((resolve, reject) => {
    const child = spawn(program, args, { cwd: output, stdio: 'inherit', timeout: 240000 })
    child.on('error', reject)
    child.on('close', (code, signal) => code === 0 ? resolve() : reject(new Error(program + ' exited ' + (signal ?? code))))
  })
  await command('npm', ['install', '--ignore-scripts', '--no-audit', '--no-fund', '--fetch-retries=1', '--@ankdesh:registry=' + registry.url])
  const known = new Map(release.packages.map(entry => [entry.name, entry]))
  const lock = JSON.parse(readFileSync(join(output, 'package-lock.json'), 'utf8'))
  for (const [location, value] of Object.entries(lock.packages)) {
    const name = location.split('node_modules/').at(-1)
    if (!name.startsWith('@ankdesh/')) continue
    if (name === '@ankdesh/libreoffice-kit') {
      assert.equal(value.name, '@deepseek-ai/libreoffice-kit')
      assert.equal(value.version, '0.2.3')
      continue
    }
    assert.equal(value.version, known.get(name)?.version, name)
    assert.equal(value.integrity, known.get(name)?.integrity, name)
    const archive = known.get(name)
    value.resolved = 'file:' + relative(output, join(archives, 'packages', archive.file))
  }
  writeFileSync(join(output, 'package-lock.json'), JSON.stringify(lock, null, 2) + '\n')
  await command('npm', ['run', 'build'])
} finally {
  await registry.close()
}
