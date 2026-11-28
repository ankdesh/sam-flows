import { mkdirSync, readFileSync, statSync, writeFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { digest, localFile, type Executor } from '../core/catalog.js'

export function snapshot(executor: Executor, output: string): { executor: Executor; code: string } {
  const directory = join(output, '.executor')
  const entries = [executor.entry, ...new Set(executor.files ?? [])].map(name => {
    const source = localFile(executor.directory, name)
    const target = join(directory, name)
    const bytes = readFileSync(source)
    mkdirSync(dirname(target), { recursive: true })
    writeFileSync(target, bytes, { mode: statSync(source).mode & 0o777 })
    return name + '\0' + digest(bytes)
  })
  return { executor: { ...executor, directory }, code: digest(entries.join('\n')) }
}
