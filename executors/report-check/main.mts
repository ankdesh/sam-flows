import { createInterface } from 'node:readline'
const reader = createInterface({ input: process.stdin })
const line = (await reader[Symbol.asyncIterator]().next()).value!
const { inputs } = JSON.parse(line) as { inputs: { text: string; retry: boolean } }
console.log(JSON.stringify({ type: 'result', status: 'succeeded', outputs: { ...inputs } }))
reader.close()
