import { spawn } from 'node:child_process'
import { createInterface } from 'node:readline'
import { readPointer } from '../contracts/validation.js'
import { type Json, type Values } from '../contracts/types.js'
import { check, localFile, schema, type Executor } from '../core/catalog.js'
import type { Model } from '../core/definition.js'

export type WorkerRequest = {
  type: 'execute'; runId: string; stepId: string; operationId: string; executorId: string; executionId: string
  attemptId: string; inputs: Values; hyperparameters: Values; derivedParameters: Values
  operationDirectory: string; workflowDirectory: string; outputDirectory: string
}
export type Result = { type: 'result'; status: 'succeeded'; outputs: Values } |
  { type: 'result'; status: 'failed' | 'interrupted' | 'cancelled'; error: { code: string; message: string } }
export type Dispatch = (executor: Executor, request: WorkerRequest, signal: AbortSignal) => Promise<Result>

export function failure(code: string, message: string, status: 'failed' | 'interrupted' | 'cancelled' = 'failed'): Result {
  return { type: 'result', status, error: { code, message } }
}

export function processWorker(model?: Model): Dispatch {
  return async (executor, request, signal) => {
    check(schema('request'), request, 'worker request')
    if (signal.aborted) return failure('CANCELLED', 'Dispatch cancelled.', 'cancelled')
    const entry = localFile(executor.directory, executor.entry)
    const command = executor.runtime === 'python' ? [process.env.WORKFLOW_PYTHON ?? 'python3', entry] :
      executor.runtime === 'node' ? [process.execPath, entry] : [entry, ...(executor.arguments ?? []).map(pointer => {
        const value = readPointer(request as unknown as Json, pointer)
        if (!['string', 'number', 'boolean'].includes(typeof value)) throw new Error('Use scalar native arguments.')
        return String(value)
      })]
    const env = Object.fromEntries(['PATH', 'LANG', 'LC_ALL', 'TZ', 'TMPDIR', 'SYSTEMROOT']
      .flatMap(key => process.env[key] === undefined ? [] : [[key, process.env[key]]]))
    return new Promise<Result>(resolve => {
      const child = spawn(command[0], command.slice(1), {
        cwd: request.outputDirectory, stdio: ['pipe', 'pipe', 'pipe'], env, detached: true,
      })
      let stderr = ''
      let result: Result | undefined
      let protocolError: string | undefined
      let stopping = false
      let modelPending = false
      let killTimer: ReturnType<typeof setTimeout> | undefined
      const killGroup = (killSignal: NodeJS.Signals) => {
        if (child.pid) try { process.kill(-child.pid, killSignal) } catch { /* The group already exited. */ }
      }
      const stop = () => {
        if (stopping) return
        stopping = true
        killGroup('SIGTERM')
        killTimer = setTimeout(() => killGroup('SIGKILL'), 250)
      }
      signal.addEventListener('abort', stop, { once: true })
      child.stderr.on('data', chunk => { stderr = (stderr + String(chunk)).slice(-4096) })
      child.stdin.on('error', () => { /* The close event reports the exit. */ })
      const lines = createInterface({ input: child.stdout, crlfDelay: Infinity })
      lines.on('line', (line: string) => {
        try {
          if (Buffer.byteLength(line) > 256 * 1024 || result) throw new Error('Unexpected worker output.')
          const message = JSON.parse(line)
          if (message?.type === 'model.request') {
            if (!executor.model || typeof message.prompt !== 'string' || modelPending) throw new Error('Invalid model request.')
            modelPending = true
            const send = (value: object) => {
              modelPending = false
              if (child.stdin.writable) child.stdin.write(JSON.stringify(value) + '\n')
            }
            if (!model) send({ type: 'model.result', error: 'No model route is configured.' })
            else void model(message.prompt, signal).then(
              text => send({ type: 'model.result', text }),
              error => send({ type: 'model.result', error: String(error.message ?? error) }),
            )
          } else {
            check(schema('result'), message, 'worker result')
            result = message as Result
            child.stdin.end()
          }
        } catch (error) {
          protocolError = (error as Error).message
          stop()
        }
      })
      child.once('error', error => { protocolError = error.message })
      child.once('close', code => {
        signal.removeEventListener('abort', stop)
        if (killTimer) { clearTimeout(killTimer); killGroup('SIGKILL') }
        if (signal.aborted) resolve(failure('CANCELLED', 'Worker was stopped.', 'cancelled'))
        else if (protocolError || code !== 0 || !result) {
          resolve(failure('WORKER', protocolError ?? (stderr.trim() || 'Worker exited without a valid result.')))
        } else resolve(result)
      })
      const input = JSON.stringify(request) + '\n'
      if (executor.model) child.stdin.write(input)
      else child.stdin.end(executor.runtime === 'native' && executor.arguments?.length ? undefined : input)
    })
  }
}
