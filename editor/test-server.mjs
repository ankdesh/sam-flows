import { cpSync, mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { createEditorServer } from '../lib/editor/server.js'
import { root } from '../lib/core/catalog.js'

const temporary = mkdtempSync(join(tmpdir(), 'sam-editor-browser-'))
const workspace = join(temporary, 'workspace')
cpSync(join(root, 'applications'), workspace, { recursive: true })
cpSync(join(root, 'applications/log-analysis/workflows/log-report'), join(workspace, 'practice/log-report'), { recursive: true })
const server = createEditorServer({ workspace, state: join(temporary, 'state') })
server.listen(Number(process.env.WORKFLOW_EDITOR_TEST_PORT), '127.0.0.1')
for (const signal of ['SIGINT', 'SIGTERM']) {
  process.once(signal, () => server.close(() => rmSync(temporary, { recursive: true, force: true })))
}
