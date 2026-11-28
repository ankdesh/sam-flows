import { copyFileSync, statSync } from 'node:fs'
import { resolve, join } from 'node:path'
import { createInterface } from 'node:readline'
const reader = createInterface({ input: process.stdin })
const { value: line } = await reader[Symbol.asyncIterator]().next()
reader.close()
const request = JSON.parse(line)
const file = resolve(request.workflowDirectory, request.inputs.file)
if (!statSync(file).isFile()) throw new Error('Choose a regular log file.')
const path = join(request.outputDirectory, 'input.log')
copyFileSync(file, path)
console.log(JSON.stringify({ type: 'result', status: 'succeeded', outputs: { file: path } }))
