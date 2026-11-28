import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { spawn, spawnSync } from 'node:child_process'
import { cpSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs'
import { createServer } from 'node:http'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { createInterface } from 'node:readline'
import { prepareProductProfile } from '@ankdesh/ankdesh-product-tools'

const root = resolve(import.meta.dirname, '..')
const trial = mkdtempSync(join(tmpdir(), 'workflow-dsh-smoke-'))
const home = join(trial, 'dsh')
const workspace = join(trial, 'workspace')
const launcher = join(root, 'scripts/launch.mjs')
const catalog = join(trial, 'catalog')
mkdirSync(catalog)
for (const kind of ['operations', 'executors']) cpSync(join(root, kind), join(catalog, kind), { recursive: true })
const baseEnv = { ...process.env, DSH_HOME: home, WORKFLOW_WORKSPACE: workspace,
  WORKFLOW_STATE: join(trial, 'runs'), WORKFLOW_DSH_HOME: home, DSH_TELEMETRY_DISABLED: '1', WORKFLOW_CATALOG: catalog }
const preview = join(root, 'applications/log-analysis/workflows/log-preview/template.yaml')
const template = readFileSync(preview, 'utf8')
const object = (properties = {}) => ({ type: 'object', properties, required: Object.keys(properties), additionalProperties: false })
const executorManifest = { id: 'smoke-count', runtime: 'node', entry: 'main.mjs' }
const operationManifest = { id: 'smoke-count', executor: 'smoke-count', inputs: object({ lines: { type: 'array' } }),
  outputs: object({ count: { type: 'integer' } }), hyperparameters: object(), derivedParameters: object(),
  timeoutMs: 5000, retrySafe: true }
const source = `import { createInterface } from 'node:readline';
const reader = createInterface({ input: process.stdin });
const { value } = await reader[Symbol.asyncIterator]().next();
console.log(JSON.stringify({ type: 'result', status: 'succeeded', outputs: { count: JSON.parse(value).inputs.lines.length } }));
reader.close();`
const countTemplate = JSON.stringify({ schemaVersion: 2, kind: 'template', id: 'smoke-count', info: {}, entry: 'count',
  inputs: object(), workflow: [{ id: 'count', operation: 'smoke-count', inputs: { lines: { value: ['a', 'b'] } } }] })
const script = [
  { name: 'workflow_stage', args: { yaml: template.replace('"kind": "template"', '"kind": "invalid"') } },
  { name: 'workflow_stage', args: { yaml: template } },
  { content: 'Template staged.' },
  { name: 'workflow_stage_executor', args: { yaml: JSON.stringify(executorManifest), files: JSON.stringify({ 'main.mjs': source }) } },
  { content: 'Executor staged.' },
]
let turn = 0
let providerError
const server = createServer(async (request, response) => {
  let raw = ''
  for await (const chunk of request) raw += chunk
  try {
    const body = JSON.parse(raw)
    const next = script[turn++]
    assert(next, 'Unexpected model call')
    const names = (body.tools ?? []).map(tool => tool.function?.name ?? tool.name)
    if (turn === 1) assert(names.includes('workflow_stage'), JSON.stringify(body.tools))
    assert(!names.some(name => ['bash','write','edit'].includes(name)))
    if (turn === 2) assert(JSON.stringify(body.messages).includes('diagnostics'), JSON.stringify(body.messages.at(-1)))
    const send = event => response.write('event: ' + event.type + '\ndata: ' + JSON.stringify(event) + '\n\n')
    response.writeHead(200, { 'content-type':'text/event-stream' })
    send({ type:'message_start', message:{ id:'message_' + turn, type:'message', role:'assistant',
      model:'deepseek-flash', content:[], usage:{ input_tokens:3, output_tokens:0 } } })
    const block = next.name ? { type:'tool_use', id:'call_' + turn, name:next.name, input:{} } : { type:'text', text:'' }
    const delta = next.name ? { type:'input_json_delta', partial_json:JSON.stringify(next.args) } : { type:'text_delta', text:next.content }
    send({ type:'content_block_start', index:0, content_block:block })
    send({ type:'content_block_delta', index:0, delta })
    send({ type:'content_block_stop', index:0 })
    send({ type:'message_delta', delta:{ stop_reason:next.name ? 'tool_use' : 'end_turn', stop_sequence:null }, usage:{ output_tokens:2 } })
    send({ type:'message_stop' })
    response.end()
  } catch (error) {
    providerError = error
    response.writeHead(500).end(JSON.stringify({error:{message: error.message}}))
  }
})
await new Promise((ready, fail) => { server.once('error', fail); server.listen(0,'127.0.0.1',ready) })
let child
function cli(args, extra = {}) {
  const result = spawnSync(process.execPath, [launcher, 'workflow-runner', ...args], {
    cwd:root, env:{...baseEnv,...extra}, encoding:'utf8', timeout:30000,
  })
  assert.equal(result.status, 0, result.stderr)
  return JSON.parse(result.stdout)
}
async function aiCli(args) {
  const env = { ...baseEnv, DEEPSEEK_API_KEY:'workflow-test-token', DEEPSEEK_BASE_URL:'http://127.0.0.1:' + server.address().port,
    WORKFLOW_MODEL_PROVIDER:'deepseek-official', WORKFLOW_MODEL_NAME:'deepseek-flash' }
  const processHandle = spawn(process.execPath, [launcher, 'workflow-runner-ai', ...args], {
    cwd:root, env, stdio:['ignore','pipe','pipe'], timeout:30000,
  })
  let stdout = ''
  let stderr = ''
  processHandle.stdout.on('data', chunk => { stdout += chunk })
  processHandle.stderr.on('data', chunk => { stderr += chunk })
  const code = await new Promise((done, fail) => {
    processHandle.on('error', fail)
    processHandle.on('close', done)
  })
  if (providerError) throw providerError
  assert.equal(code,0,stderr)
  return JSON.parse(stdout)
}
try {
  mkdirSync(workspace)
  prepareProductProfile(root, home, {
    profileName:'workflow-author-test',
    bundles:['@ankdesh/dsh-base','@ankdesh/dsh-sdk-app','workflow-author-profile'],
    localBundles:[join(root,'profiles/author')],
  })
  child = spawn(process.execPath, [join(root,'node_modules/@ankdesh/dsh/lib/bin.js'), '--profile', 'workflow-author-test'], {
    cwd:root, env:{...baseEnv, DEEPSEEK_API_KEY:'workflow-test-token', DEEPSEEK_BASE_URL:'http://127.0.0.1:' + server.address().port},
    stdio:['pipe','pipe','pipe'],
  })
  let stderr = ''
  child.stderr.on('data', chunk => { stderr += chunk })
  const requests = new Map()
  let index = 0
  createInterface({input:child.stdout}).on('line', line => {
    const message = JSON.parse(line)
    requests.get(message.id)?.(message)
  })
  function send(method, params) {
    const id = ++index
    return new Promise((done, fail) => {
      const timeout = setTimeout(() => fail(new Error(method + ' timed out. ' + stderr)), 20000)
      requests.set(id, message => {
        clearTimeout(timeout)
        requests.delete(id)
        if (message.error) fail(new Error(JSON.stringify(message.error) + '\n' + stderr))
        else done(message.result)
      })
      child.stdin.write(JSON.stringify({jsonrpc:'2.0',id,method,params})+'\n')
    })
  }
  await send('initialize', {cwd:workspace, provider:'deepseek-official', model:'deepseek-flash', maxTokens:512})
  const sessionId = randomUUID()
  for (const text of ['Draft and revise the example workflow.', 'Draft and revise a line-count executor.']) {
    await send('session/prompt', {sessionId, contentBlocks:[{type:'text',text}]})
    await send('session/wait', {sessionId})
    if (providerError) throw providerError
  }
  assert.equal(turn, script.length, stderr)
  const records = join(workspace, '.v2-drafts')
  const drafts = () => readdirSync(records).filter(name => name.endsWith('.json'))
    .map(name => JSON.parse(readFileSync(join(records, name), 'utf8')))
  const accept = record => cli(['accept-draft', record.id, '--digest', record.digest, '--revision', record.revision])
  const workflowDraft = drafts().find(record => record.draft.kind === 'workflow')
  const executorDraft = drafts().find(record => record.draft.kind === 'executor')
  assert(workflowDraft && executorDraft)
  accept(executorDraft)
  const stale = spawnSync(process.execPath, [launcher, 'workflow-runner', 'accept-draft', workflowDraft.id,
    '--digest', workflowDraft.digest, '--revision', workflowDraft.revision],
  { cwd: root, env: baseEnv, encoding: 'utf8', timeout: 30000 })
  assert.notEqual(stale.status, 0)
  assert.match(stale.stderr, /STALE_DRAFT/)

  const stage = async (name, args) => {
    script.push({ name, args }, { content: 'Draft staged.' })
    await send('session/prompt', { sessionId, contentBlocks: [{ type: 'text', text: 'Stage the next draft.' }] })
    await send('session/wait', { sessionId })
    if (providerError) throw providerError
  }
  await stage('workflow_stage_operation', { yaml: JSON.stringify(operationManifest) })
  accept(drafts().find(record => record.draft.kind === 'operation'))
  await stage('workflow_stage', { yaml: countTemplate })
  const saved = accept(drafts().find(record => record.draft.yaml === countTemplate))
  const resolved = join(trial, 'resolved.yaml')
  cli(['resolve', saved.path, '--output', resolved])
  assert.deepEqual(cli(['run', resolved]).executions.at(-1).outputs, { count: 2 })
  await send('shutdown', {})

  const folder = join(root, 'applications/log-analysis/workflows/log-report')
  const generated = join(folder, 'generated.template.yaml')
  script.push({ content: 'def parse(lines, timestamp_format):\n    return [10], [20], 0' }, { content: 'Hello from the scripted model.' })
  await aiCli(['resolve', generated, '--output', resolved])
  const inputs = join(trial, 'inputs.json')
  writeFileSync(inputs, JSON.stringify({ file: join(folder, 'normal.log') }))
  const prepared = cli(['run', resolved, '--inputs', inputs])
  assert.match(prepared.executions.at(-1).outputs.text, /Failed requests: 1/)
  const live = await aiCli(['run', join(folder, 'model-smoke.resolved.yaml')])
  assert.equal(live.executions.at(-1).outputs.text, 'Hello from the scripted model.')
  assert.equal(turn, script.length)
  console.log('Packaged dsh staged workflow, operation, and executor drafts, rejected a stale draft, and ran reviewed code.')
  console.log('Scripted model calls covered Python generation and runtime model access.')
} finally {
  child?.kill()
  await new Promise(done => server.close(done))
  rmSync(trial,{recursive:true,force:true})
}
