import { createInterface } from 'node:readline'
const reader = createInterface({ input: process.stdin })[Symbol.asyncIterator]()
const request = JSON.parse((await reader.next()).value)
console.log(JSON.stringify({ type: 'model.request', prompt: request.inputs.prompt }))
const result = JSON.parse((await reader.next()).value)
if (result.error) throw new Error(result.error)
console.log(JSON.stringify({ type: 'result', status: 'succeeded', outputs: { text: result.text } }))
