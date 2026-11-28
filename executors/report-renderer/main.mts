import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { createInterface } from 'node:readline'

type Value = string | number | boolean | null | Value[] | { [key: string]: Value }
const reader = createInterface({ input: process.stdin })
const line = (await reader[Symbol.asyncIterator]().next()).value!
const request = JSON.parse(line) as {
  operationDirectory: string; hyperparameters: { template: string }; inputs: Record<string, Value>
}
function field(path: string): Value {
  let value: Value = request.inputs
  for (const key of path.split('.')) {
    if (!value || typeof value !== 'object' || Array.isArray(value) || !Object.hasOwn(value, key)) {
      throw new Error('No value for template field ' + path)
    }
    value = value[key]
  }
  return value
}
const template = request.hyperparameters.template
if (!/^[a-zA-Z0-9_.-]+$/.test(template) || template.startsWith('.')) throw new Error('Invalid template name.')
const text = readFileSync(join(request.operationDirectory, template), 'utf8').replace(/{{\s*([\w.]+)\s*}}/g, (_, key: string) => {
  const value = field(key)
  if (Array.isArray(value)) return value.join('\n')
  return typeof value === 'object' ? JSON.stringify(value) : String(value)
})
const success = request.inputs.success
const retry = Boolean(success && typeof success === 'object' && !Array.isArray(success) && success.retry)
console.log(JSON.stringify({ type: 'result', status: 'succeeded', outputs: { text, retry } }))
reader.close()
