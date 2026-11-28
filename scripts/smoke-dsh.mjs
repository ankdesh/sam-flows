import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { spawn, spawnSync } from 'node:child_process'
import { mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs'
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
const baseEnv = { ...process.env, DSH_HOME: home, WORKFLOW_WORKSPACE: workspace,
  WORKFLOW_STATE: join(trial, 'runs'), WORKFLOW_DSH_HOME: home, DSH_TELEMETRY_DISABLED: '1', WORKFLOW_EXECUTORS: '[]' }
const template = readFileSync(join(root, 'examples/log-report.template.yaml'), 'utf8')
const manifest = {
  identity: { id: 'text.count', version: '1.0.0' },
  hyperparameterSchema: { type:'object', additionalProperties:false },
  inputSchema: { type:'object', properties:{lines:{type:'array',items:{type:'string'}}}, required:['lines'], additionalProperties:false },
  outputSchema: { type:'object', properties:{count:{type:'integer'}}, required:['count'], additionalProperties:false },
  hasResolver:false, resolverUsesModel:false, executionUsesModel:false, timeoutMs:5000, retrySafe:true,
}
const source = 'export function execute({ inputs }) { return { count: inputs.lines.length } }\n'
const fixture = "import assert from 'node:assert/strict'; import { test } from 'node:test'; import { execute } from './executor.mjs'; test('count', () => assert.deepEqual(execute({ inputs:{lines:['a','b']} }), {count:2}));\n"
const script = [
  { name:'workflow_stage', args:{ yaml:template.replace('kind: template','kind: invalid') } },
  { name:'workflow_stage', args:{ yaml:template } },
  { content:'Template draft revised.' },
  { name:'workflow_stage_executor', args:{ manifest:JSON.stringify(manifest), source:'', fixture } },
  { name:'workflow_stage_executor', args:{ manifest:JSON.stringify(manifest), source, fixture } },
  { content:'Executor draft revised.' },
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
    if (turn === 2 || turn === 5) assert(JSON.stringify(body.messages).includes('diagnostics'), JSON.stringify(body.messages.at(-1)))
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
  const records = join(workspace,'.drafts')
  const drafts = readdirSync(records).map(name => JSON.parse(readFileSync(join(records,name),'utf8')))
  assert.equal(drafts.length, 2)
  const workflow = drafts.find(draft => draft.artifact.kind === 'workflow')
  const executor = drafts.find(draft => draft.artifact.kind === 'executor')
  // Accept the executor first to prove stale workflow drafts are rejected.
  const accepted = cli(['accept-draft',executor.id,'--digest',executor.digest,'--revision',executor.revision])
  const stale = spawnSync(process.execPath, [launcher,'workflow-runner','accept-draft',workflow.id,'--digest',workflow.digest,'--revision',workflow.revision],
    { cwd:root, env:baseEnv, encoding:'utf8', timeout:30000 })
  assert.notEqual(stale.status,0)
  assert.match(stale.stderr,/STALE_DRAFT/)
  const check = spawnSync(process.execPath, ['--test','--test-isolation=none',join(accepted.path,'fixture.test.mjs')], { encoding:'utf8' })
  assert.equal(check.status,0,check.stdout+check.stderr)
  const enabled = { WORKFLOW_EXECUTORS: JSON.stringify([{executor:manifest.identity,digest:executor.digest}]) }
  // The existing conversation has the previous catalog. Verify a new host
  // sees the explicitly enabled package, then run a fresh published workflow.
  assert(cli(['catalog'],enabled).some(entry=>entry.identity.id === manifest.identity.id))
  // Complete the first draft path by staging the same reviewed YAML against
  // the current revision through a second scripted chat turn.
  script.push({ name:'workflow_stage', args:{ yaml:template } }, { content:'Workflow staged.' })
  await send('session/prompt',{sessionId,contentBlocks:[{type:'text',text:'Stage the workflow against the current workspace revision.'}]})
  await send('session/wait',{sessionId})
  if (providerError) throw providerError
  const newest = readdirSync(records).filter(name => !name.endsWith('.receipt.json'))
    .map(name => JSON.parse(readFileSync(join(records,name),'utf8')))
    .find(draft => draft.artifact.kind === 'workflow' && draft.id !== workflow.id)
  assert(newest)
  const saved = cli(['accept-draft',newest.id,'--digest',newest.digest,'--revision',newest.revision])
  const resolved = join(trial,'resolved.yaml')
  cli(['resolve',saved.path,'--output',resolved])
  assert.equal(cli(['run',resolved]).outputs.report.text,'Log preview\nINFO start\nWARN retry')
  const countTemplate = join(trial, 'count.template.yaml')
  writeFileSync(countTemplate, template.replace('text.report', 'text.count').replace('    resolve: true\n', ''))
  cli(['resolve',countTemplate,'--output',resolved], enabled)
  assert.deepEqual(cli(['run',resolved], enabled).outputs.report, {count:2})
  await send('shutdown',{})
  const beforeAi = turn
  script.push({ content:'Generated title' }, { content:'Generated summary' })
  const aiTemplate = join(trial, 'ai.template.yaml')
  writeFileSync(aiTemplate, template.replace('text.report', 'text.ai-title'))
  await aiCli(['resolve',aiTemplate,'--output',resolved])
  assert.equal(turn, beforeAi + 1)
  assert.match((await aiCli(['run',resolved])).outputs.report.text, /^Generated title/)
  assert.equal(turn, beforeAi + 1)
  writeFileSync(resolved, readFileSync(resolved,'utf8').replace('text.ai-title', 'text.ai-summary'))
  assert.equal((await aiCli(['run',resolved])).outputs.report.text,'Generated summary')
  assert.equal(turn, beforeAi + 2)
  console.log('Packaged dsh chat staged and revised both draft kinds. The runner accepted, activated, resolved, and executed reviewed artifacts.')
  console.log('The AI runner made separate scripted provider calls for resolution and execution.')
} finally {
  child?.kill()
  await new Promise(done => server.close(done))
  rmSync(trial,{recursive:true,force:true})
}
