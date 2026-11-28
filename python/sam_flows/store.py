"""Persist runs and their event streams in one SQLite transaction."""
import json
import sqlite3
import time
from pathlib import Path

from .contracts import WorkflowError, encode


class Store:
    def __init__(self, directory):
        self.directory = Path(directory).resolve()
        self.directory.mkdir(parents=True, exist_ok=True)
        self.db = sqlite3.connect(self.directory / "runs.sqlite", timeout=5, isolation_level=None)
        deadline = time.monotonic() + 5
        while True:
            try:
                if self.db.execute("PRAGMA journal_mode").fetchone()[0] != "wal":
                    self.db.execute("PRAGMA journal_mode=WAL")
                self.db.executescript("""
                    CREATE TABLE IF NOT EXISTS runs (id TEXT PRIMARY KEY, snapshot TEXT NOT NULL);
                    CREATE TABLE IF NOT EXISTS events (
                        run_id TEXT, sequence INTEGER, body TEXT, PRIMARY KEY(run_id, sequence)
                    );
                """)
                break
            except sqlite3.OperationalError as error:
                if time.monotonic() >= deadline or not any(term in str(error).lower() for term in ("locked", "busy")):
                    self.db.close()
                    raise
                time.sleep(0.025)

    def get(self, run_id):
        row = self.db.execute("SELECT snapshot FROM runs WHERE id=?", (run_id,)).fetchone()
        if row is None:
            raise WorkflowError("UNKNOWN_RUN", f"Unknown run: {run_id}")
        return json.loads(row[0])

    def runs(self):
        return [json.loads(row[0]) for row in self.db.execute("SELECT snapshot FROM runs ORDER BY rowid")]

    def events(self, run_id):
        self.get(run_id)
        return [json.loads(row[0]) for row in self.db.execute(
            "SELECT body FROM events WHERE run_id=? ORDER BY sequence", (run_id,))]

    def save_events(self, events):
        self.db.executemany("INSERT INTO events VALUES (?,?,?)",
                            [(event["runId"], event["sequence"], encode(event)) for event in events])

    def insert(self, run, events):
        self.db.execute("BEGIN IMMEDIATE")
        with self.db:
            self.db.execute("INSERT INTO runs VALUES (?,?)", (run["id"], encode(run)))
            self.save_events(events)

    def change(self, run_id, apply):
        self.db.execute("BEGIN IMMEDIATE")
        with self.db:
            run = self.get(run_id)
            events = []
            apply(run, events)
            self.db.execute("UPDATE runs SET snapshot=? WHERE id=?", (encode(run), run_id))
            self.save_events(events)
        return run
