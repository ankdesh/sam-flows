import { createHash, randomUUID } from 'node:crypto'
import { closeSync, fsyncSync, openSync, renameSync, rmSync, writeFileSync } from 'node:fs'
import { dirname, join } from 'node:path'

export function fingerprint(text: string): string {
  return 'sha256:' + createHash('sha256').update(text).digest('hex')
}
export function atomicWrite(path: string, content: string): void {
  const temporary = join(dirname(path), '.workflow-' + randomUUID())
  try {
    const file = openSync(temporary, 'wx', 0o600)
    try {
      writeFileSync(file, content)
      fsyncSync(file)
    } finally {
      closeSync(file)
    }
    renameSync(temporary, path)
  } finally {
    rmSync(temporary, { force: true })
  }
}
