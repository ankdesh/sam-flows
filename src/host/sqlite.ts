import { mkdirSync } from 'node:fs'
import { join } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { problem, type RunEvent } from '../contracts/types.js'
import type { Run, RunStore } from '../core/run.js'

export class SqliteRunStore implements RunStore {
  private db: DatabaseSync

  constructor(directory: string) {
    mkdirSync(directory, { recursive: true, mode: 0o700 })
    this.db = new DatabaseSync(join(directory, 'runs.sqlite'))
    this.db.exec(`
      PRAGMA busy_timeout = 5000;
      PRAGMA journal_mode = WAL;
      PRAGMA synchronous = FULL;
      CREATE TABLE IF NOT EXISTS runs (id TEXT PRIMARY KEY, sequence INTEGER NOT NULL, status TEXT NOT NULL, snapshot TEXT NOT NULL);
      CREATE TABLE IF NOT EXISTS events (run_id TEXT NOT NULL, sequence INTEGER NOT NULL, event TEXT NOT NULL, PRIMARY KEY(run_id, sequence));
      CREATE TABLE IF NOT EXISTS cancellation (run_id TEXT PRIMARY KEY);
    `)
  }

  close(): void { this.db.close() }
  get(id: string): Run | undefined {
    const row = this.db.prepare('SELECT snapshot FROM runs WHERE id = ?').get(id)
    return row ? JSON.parse(String(row.snapshot)) as Run : undefined
  }
  events(id: string): RunEvent[] {
    return this.db.prepare('SELECT event FROM events WHERE run_id = ? ORDER BY sequence').all(id)
      .map(row => JSON.parse(String(row.event)) as RunEvent)
  }
  active(): string[] {
    return this.db.prepare("SELECT id FROM runs WHERE status = 'running' ORDER BY id").all().map(row => String(row.id))
  }
  requestCancellation(id: string): void {
    this.db.prepare("INSERT OR IGNORE INTO cancellation SELECT id FROM runs WHERE id = ? AND status IN ('queued','running')").run(id)
  }
  cancellationRequested(id: string): boolean {
    return !!this.db.prepare('SELECT run_id FROM cancellation WHERE run_id = ?').get(id)
  }
  save(previousSequence: number, run: Run, events: RunEvent[]): void {
    this.db.exec('BEGIN IMMEDIATE')
    try {
      const current = this.db.prepare('SELECT sequence FROM runs WHERE id = ?').get(run.id)
      if ((current?.sequence ?? 0) !== previousSequence) problem('RUN_CONFLICT', 'Run state changed.')
      this.db.prepare(`
        INSERT INTO runs VALUES (?, ?, ?, ?)
        ON CONFLICT(id) DO UPDATE SET sequence = excluded.sequence, status = excluded.status, snapshot = excluded.snapshot
      `).run(run.id, run.sequence, run.status, JSON.stringify(run))
      const insert = this.db.prepare('INSERT INTO events VALUES (?, ?, ?)')
      for (const event of events) insert.run(run.id, event.sequence, JSON.stringify(event))
      if (run.status !== 'queued' && run.status !== 'running') {
        this.db.prepare('DELETE FROM cancellation WHERE run_id = ?').run(run.id)
      }
      this.db.exec('COMMIT')
    } catch (error) {
      this.db.exec('ROLLBACK')
      throw error
    }
  }
}
