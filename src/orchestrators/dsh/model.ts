import { problem } from '../../contracts/types.js'
import type { Model } from '../../core/definition.js'

type StreamingModel = { stream(options: {
  provider: string; model: string; messages: { role: 'user'; content: { type: 'text'; text: string }[] }[]
  maxTokens: number; signal: AbortSignal
}): AsyncIterable<{ type: string; text?: string; reason?: { kind: string; failure?: { code?: string; status?: number } } }> }
type ModelContext = {
  llm: StreamingModel
  provide(name: string, value: unknown): unknown
}
export const inject = ['llm']
export function apply(ctx: ModelContext): void {
  const provider = process.env.WORKFLOW_MODEL_PROVIDER
  const model = process.env.WORKFLOW_MODEL_NAME
  if (!provider && !model) return
  if (!provider || !model) problem('MODEL_CONFIG', 'Set both WORKFLOW_MODEL_PROVIDER and WORKFLOW_MODEL_NAME.')
  const generate: Model = async (prompt, signal) => {
    let result = ''
    let stop: string | undefined
    for await (const event of ctx.llm.stream({
      provider, model, signal, maxTokens: 4096, messages: [{ role: 'user', content: [{ type: 'text', text: prompt }] }],
    })) {
      if (event.type === 'text-delta') result += event.text ?? ''
      if (event.type === 'finish') {
        stop = event.reason?.kind
        const failure = event.reason?.failure
        if (failure) problem('MODEL_PROVIDER', 'Model request failed (' + [failure.code, failure.status].filter(Boolean).join(' ') + ').')
      }
      if (result.length > 65536) problem('MODEL_OUTPUT', 'Model output exceeds the size limit.')
    }
    if (stop !== 'stop' || !result.trim()) problem('MODEL_OUTPUT', 'Model did not return a complete text result (' + (stop ?? 'unfinished') + ').')
    return result.trim()
  }
  ctx.provide('workflowModel', generate)
}
