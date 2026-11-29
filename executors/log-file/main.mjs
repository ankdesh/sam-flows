import { createReadStream } from 'node:fs'
import { stat } from 'node:fs/promises'
import { resolve } from 'node:path'
import { createInterface } from 'node:readline'

const reader = createInterface({ input: process.stdin })
const { value } = await reader[Symbol.asyncIterator]().next()
reader.close()

async function run(request) {
  const file = resolve(request.workflowDirectory, request.inputs.file)
  if (!(await stat(file)).isFile()) throw new Error('Choose a regular log file.')
  const sample = request.operationId === 'sample-log'
  const limit = request.hyperparameters.limit
  const lines = []
  let size = 0
  let count = 0
  let partial = false
  let preview = Buffer.alloc(0)
  if (sample && limit === 0) return { lines, returned_count: 0 }
  function append(bytes) {
    const remaining = 512 - preview.length
    if (remaining > 0) preview = Buffer.concat([preview, bytes.subarray(0, remaining)])
  }
  for await (const chunk of createReadStream(file)) {
    size += chunk.length
    let start = 0
    for (let end; (end = chunk.indexOf(10, start)) !== -1; start = end + 1) {
      count++
      if (sample) {
        append(chunk.subarray(start, end))
        lines.push(preview.toString('utf8').replace(/\r$/, ''))
        if (lines.length === limit) return { lines, returned_count: lines.length }
        preview = Buffer.alloc(0)
      }
    }
    if (sample) append(chunk.subarray(start))
    partial = start < chunk.length
  }
  if (partial) {
    count++
    if (sample) lines.push(preview.toString('utf8'))
  }
  return sample ? { lines, returned_count: lines.length } : { file_size_bytes: size, line_count: count }
}

try {
  const outputs = await run(JSON.parse(value))
  console.log(JSON.stringify({ type: 'result', status: 'succeeded', outputs }))
} catch (error) {
  console.log(JSON.stringify({ type: 'result', status: 'failed', error: { code: 'LOG_FILE', message: error.message } }))
}
