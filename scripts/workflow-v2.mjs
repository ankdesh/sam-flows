import { command } from '../lib/orchestrators/dsh/command.js'
import { diagnostic } from '../lib/contracts/types.js'

const controller = new AbortController()
process.once('SIGTERM', () => controller.abort())
process.once('SIGINT', () => controller.abort())
try {
  const result = await command(process.argv.slice(2), undefined, undefined, controller.signal)
  console.log(typeof result.value === 'string' ? result.value : JSON.stringify(result.value))
  process.exitCode = result.code ?? 0
} catch (error) {
  console.error(JSON.stringify({ error: diagnostic(error) }))
  process.exitCode = 1
}
