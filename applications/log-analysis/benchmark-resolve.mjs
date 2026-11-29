import { readFileSync } from 'node:fs'
import { command } from '../../lib/orchestrators/dsh/command.js'
import { diagnostic } from '../../lib/contracts/types.js'

const [response, ...args] = process.argv.slice(2)
try {
  const result = await command(args, async () => JSON.parse(readFileSync(response, 'utf8')))
  console.log(JSON.stringify(result.value))
  process.exitCode = result.code ?? 0
} catch (error) {
  console.error(JSON.stringify({ error: diagnostic(error) }))
  process.exitCode = 1
}
