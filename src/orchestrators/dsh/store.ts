import { DatabaseSync } from 'node:sqlite'
import { mkdirSync } from 'node:fs'
import { join, resolve } from 'node:path'
import { problem } from '../../contracts/types.js'
import type { Event, Run, Store } from '../../core/engine.js'

export class SqliteStore implements Store {
  readonly directory: string
  private db: DatabaseSync
  constructor(directory: string) {
    this.directory = resolve(directory)
    mkdirSync(this.directory, { recursive: true })
    this.db = new DatabaseSync(join(this.directory, 'runs.sqlite'))
    this.db.exec('PRAGMA busy_timeout=5000')
    const deadline = Date.now() + 5000
    while (true) {
      try {
        if (this.db.prepare('PRAGMA journal_mode').get()?.journal_mode !== 'wal') this.db.exec('PRAGMA journal_mode=WAL')
        this.db.exec(`CREATE TABLE IF NOT EXISTS runs (id TEXT PRIMARY KEY, snapshot TEXT NOT NULL);
          CREATE TABLE IF NOT EXISTS events (run_id TEXT, sequence INTEGER, body TEXT, PRIMARY KEY(run_id, sequence));`)
        break
      } catch (error) {
        if (Date.now() >= deadline || !/locked|busy/i.test((error as Error).message)) {
          this.db.close()
          throw error
        }
        Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 25)
      }
    }
  }
  close(): void { this.db.close() }
  get(id: string): Run {
    const row = this.db.prepare('SELECT snapshot FROM runs WHERE id=?').get(id)
    if (!row) problem('UNKNOWN_RUN', 'Unknown run: ' + id)
    return JSON.parse(String(row.snapshot))
  }
  list(): Run[] {
    return this.db.prepare('SELECT snapshot FROM runs ORDER BY rowid').all().map(row => JSON.parse(String(row.snapshot)))
  }
  events(id: string): Event[] {
    this.get(id)
    return this.db.prepare('SELECT body FROM events WHERE run_id=? ORDER BY sequence').all(id).map(row => JSON.parse(String(row.body)))
  }
  private transaction(fn: () => void): void {
    this.db.exec('BEGIN IMMEDIATE')
    try { fn(); this.db.exec('COMMIT') } catch (error) { this.db.exec('ROLLBACK'); throw error }
  }
  private saveEvents(events: Event[]): void {
    const insert = this.db.prepare('INSERT INTO events VALUES (?,?,?)')
    for (const event of events) insert.run(event.runId, event.sequence, JSON.stringify(event))
  }
  insert(run: Run, events: Event[]): void {
    this.transaction(() => {
      this.db.prepare('INSERT INTO runs VALUES (?,?)').run(run.id, JSON.stringify(run))
      this.saveEvents(events)
    })
  }
  change(id: string, fn: (run: Run, events: Event[]) => void): Run {
    let run!: Run
    this.transaction(() => {
      run = this.get(id)
      const events: Event[] = []
      fn(run, events)
      this.db.prepare('UPDATE runs SET snapshot=? WHERE id=?').run(JSON.stringify(run), id)
      this.saveEvents(events)
    })
    return run
  }
}
