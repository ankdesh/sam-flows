import { defineConfig } from '@playwright/test'
import { fileURLToPath } from 'node:url'

const root = fileURLToPath(new URL('..', import.meta.url))
const port = process.env.WORKFLOW_EDITOR_TEST_PORT ?? '4179'

export default defineConfig({
  testDir: '.',
  testMatch: 'workflow.spec.js',
  timeout: 30000,
  workers: 1,
  use: {
    baseURL: 'http://127.0.0.1:' + port,
    viewport: { width: 1380, height: 880 },
    launchOptions: process.env.WORKFLOW_EDITOR_CHROMIUM ? { executablePath: process.env.WORKFLOW_EDITOR_CHROMIUM } : {},
  },
  webServer: {
    command: 'node editor/test-server.mjs',
    cwd: root,
    url: 'http://127.0.0.1:' + port,
    env: { WORKFLOW_EDITOR_TEST_PORT: port },
  },
})
