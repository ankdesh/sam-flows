import { readdirSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import { buildExecutor } from '../lib/workers/build.js'

const catalog = new URL('../executors/', import.meta.url)
for (const entry of readdirSync(catalog, { withFileTypes: true })) {
  if (entry.isDirectory() && !entry.name.startsWith('.')) buildExecutor(fileURLToPath(new URL(entry.name + '/', catalog)))
}
