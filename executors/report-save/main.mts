import { createInterface } from 'node:readline'
import { writeFileSync } from 'node:fs'
import { join } from 'node:path'
const reader = createInterface({ input: process.stdin })
const line = (await reader[Symbol.asyncIterator]().next()).value!
const request = JSON.parse(line) as { outputDirectory: string; inputs: { text: string } }
const path = join(request.outputDirectory, 'report.md')
writeFileSync(path, request.inputs.text)
console.log(JSON.stringify({ type: 'result', status: 'succeeded', outputs: { file: path, text: request.inputs.text } }))
reader.close()
