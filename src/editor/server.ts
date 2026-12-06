import { createReadStream, existsSync, statSync } from 'node:fs'
import { createServer, type IncomingMessage, type ServerResponse } from 'node:http'
import { extname, join, resolve } from 'node:path'
import { diagnostic, problem, type Values } from '../contracts/types.js'
import { canonical } from '../contracts/validation.js'
import { CatalogV2, root } from '../core/catalog.js'
import { fingerprint } from '../host/files.js'
import { Drafts, editorWorkspace, yamlText, type Draft } from './draft.js'
import { graphDiagnostics } from './graph.js'
import { editSchema, Proposals, schemaDigest } from './proposals.js'
import { EditorRunner } from './runner.js'

const prefix = '/api/workflow-editor/v1'
const workflow = '/workflows/{workflowKey}'
const actions = {
  operation_schema: { method: 'GET', path: '/assistant/operation-schema' },
  context_workflow: { method: 'GET', path: '/assistant' + workflow + '/context' },
  preview_proposal: { method: 'POST', path: '/assistant' + workflow + '/preview' },
  stage_proposal: { method: 'POST', path: '/assistant' + workflow + '/proposals' },
  proposal_status: { method: 'GET', path: '/assistant' + workflow + '/proposals/{proposalId}' },
}
const metadata = { format_version: 1, service_kind: 'sam-flows', interface_version: '1.0.0', actions }
const media: Record<string, string> = { '.html': 'text/html; charset=utf-8', '.js': 'text/javascript', '.css': 'text/css', '.svg': 'image/svg+xml' }

async function body(request: IncomingMessage): Promise<Values> {
  if (!request.headers['content-type']?.startsWith('application/json')) problem('CONTENT_TYPE', 'Send a JSON object.')
  const chunks: Buffer[] = []
  let bytes = 0
  for await (const chunk of request) {
    bytes += chunk.length
    if (bytes > 1024 * 1024) problem('REQUEST_SIZE', 'The request exceeds 1 MiB.')
    chunks.push(chunk)
  }
  return record(JSON.parse(Buffer.concat(chunks).toString('utf8')))
}

function record(value: unknown): Values {
  if (!value || typeof value !== 'object' || Array.isArray(value)) problem('JSON_INPUT', 'Send a JSON object.')
  return value as Values
}

function string(value: unknown): string {
  if (typeof value !== 'string') problem('JSON_INPUT', 'Expected a string.')
  return value
}

function send(response: ServerResponse, status: number, value: unknown) {
  response.writeHead(status, { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store' })
  response.end(JSON.stringify(value))
}

export function createEditorServer(options: { workspace?: string; state?: string; assets?: string } = {}) {
  const state = resolve(options.state ?? process.env.WORKFLOW_EDITOR_STATE ?? '.workflow-state/editor')
  const assets = resolve(options.assets ?? join(root, 'editor-dist'))
  const drafts = new Drafts(resolve(options.workspace ?? editorWorkspace()), join(state, 'drafts'), new CatalogV2())
  const proposals = new Proposals(drafts, join(state, 'proposals'))
  const runner = new EditorRunner(drafts, resolve(process.env.WORKFLOW_STATE ?? join(state, 'runs')))

  async function route(request: IncomingMessage, response: ServerResponse) {
    const method = request.method
    const host = request.headers.host ?? ''
    if (!/^(?:localhost|127\.0\.0\.1)(?::\d+)?$/.test(host) ||
        (request.headers.origin && request.headers.origin !== 'http://' + host) ||
        request.headers['sec-fetch-site'] === 'cross-site') {
      problem('ORIGIN', 'Use the local editor address.')
    }
    const url = new URL(request.url ?? '/', 'http://127.0.0.1')
    if (!url.pathname.startsWith(prefix + '/')) {
      if (method !== 'GET' || (url.pathname !== '/' && !/^\/assets\/[\w.-]+$/.test(url.pathname))) return send(response, 404, {})
      const file = join(assets, url.pathname === '/' ? 'index.html' : url.pathname.slice(1))
      if (!existsSync(file) || !statSync(file).isFile()) problem('EDITOR_BUILD', 'Build the editor with npm run build:editor.')
      response.writeHead(200, { 'Content-Type': media[extname(file)] ?? 'application/octet-stream' })
      createReadStream(file).pipe(response)
      return
    }
    const path = url.pathname.slice(prefix.length + 1).split('/').map(decodeURIComponent)
    const [domain, key, action, id] = path
    if (request.headers.authorization && domain !== 'assistant') problem('ASSISTANT_SCOPE', 'Use the Assistant interface with this credential.')
    const data = method === 'POST' ? await body(request) : {}
    const get = method === 'GET'
    const post = method === 'POST'
    let result: unknown
    if (domain === 'catalog' && !key && get) {
      const application = url.searchParams.get('application') || undefined
      const hierarchy = drafts.catalogHierarchy()
      result = application === undefined ? hierarchy : { ...drafts.contracts(application), hierarchy: hierarchy.hierarchy }
    }
    else if (domain === 'catalog' && key === 'operations' && action && path.length === 3 && get) {
      const application = url.searchParams.get('application') || undefined
      result = drafts.operationDetails(action, application)
    }
    else if (domain === 'workflows' && !key && get) result = drafts.keys()
    else if (domain === 'workflows' && !key && post) {
      result = drafts.create(
        string(data.key),
        data.id === undefined ? undefined : string(data.id),
        data.application === undefined ? undefined : string(data.application),
      )
    }
    else if (domain === 'workflows' && key) {
      if (!action && get) result = drafts.get(key)
      else if (action === 'draft' && post) result = drafts.update(key, record(data.draft) as unknown as Draft, string(data.version))
      else if (action === 'save' && post) result = drafts.save(key, string(data.version))
      else if (action === 'yaml' && post) result = { yaml: yamlText(drafts.get(key)) }
      else if (action === 'diagnostics' && get) {
        const draft = drafts.get(key)
        result = graphDiagnostics(draft.workflow, drafts.contracts(draft.workflow.application).operations, draft.review)
      }
      else if (action === 'steps' && id && path[4] === 'program' && path.length === 5 && get) {
        result = drafts.stepProgram(key, id, url.searchParams.get('param') ?? '')
      } else if (action === 'resolve' && post) result = await runner.resolve(key, string(data.revision), record(data.values), record(data.context))
      else if (action === 'run' && post) result = runner.start(key, string(data.revision), record(data.inputs))
      else if (action === 'assistant' && post) result = proposals.grant(key)
      else if (action === 'proposals' && get) result = proposals.list(key)
      else if (action === 'proposals' && id && post && typeof data.accept === 'boolean') result = proposals.decide(key, id, data.accept)
    } else if (domain === 'runs' && key && get) result = runner.statusOf(key)
    else if (domain === 'runs' && key && action === 'cancel' && post) result = runner.cancel(key)
    else if (domain === 'assistant') {
      if (key === 'integration-metadata' && get) result = { ...metadata, digest: fingerprint(canonical(metadata)), operation_schema_action: 'operation_schema' }
      else if (key === 'operation-schema' && get) result = { schema_version: 1, digest: schemaDigest, operation_schema: editSchema }
      else if (key === 'workflows' && action && id) {
        proposals.authorize(action, request.headers.authorization)
        const { workflow, revision } = drafts.get(action)
        if (id === 'context' && get) result = { workflowKey: action, revision, workflow, ...drafts.contracts(workflow.application) }
        else if (id === 'preview' && post) result = proposals.preview(action, string(data.baseRevision), string(data.digest), data.edits)
        else if (id === 'proposals' && post) result = proposals.stage(action, string(data.proposalId), string(data.baseRevision), string(data.digest), data.edits)
        else if (id === 'proposals' && path[4] && get) result = proposals.get(action, path[4])
      }
    }
    send(response, result === undefined ? 404 : 200, result ?? { error: { code: 'UNKNOWN_ROUTE', message: 'The action is unavailable.' } })
  }

  const server = createServer((request, response) => {
    response.setHeader('X-Content-Type-Options', 'nosniff')
    response.setHeader('Cross-Origin-Resource-Policy', 'same-origin')
    void route(request, response).catch(error => {
      const detail = diagnostic(error)
      const status = /^(ORIGIN|ASSISTANT_SCOPE)$/.test(detail.code) ? 403 :
        /^STALE_|_EXISTS$/.test(detail.code) ? 409 : /^UNKNOWN_/.test(detail.code) ? 404 : 400
      if (!response.headersSent) send(response, status, { error: detail })
      else response.destroy()
    })
  })
  server.once('close', () => runner.close())
  return server
}

if (import.meta.main) {
  const server = createEditorServer()
  server.listen(Number(process.env.WORKFLOW_EDITOR_PORT ?? 5174), '127.0.0.1', () => {
    const address = server.address()
    if (address && typeof address === 'object') console.log('sam-flows editor at http://127.0.0.1:' + address.port)
  })
  for (const signal of ['SIGINT', 'SIGTERM']) process.once(signal, () => server.close())
}
