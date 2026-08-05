// apps/server/src/session/sqlite-store.ts
//
// Story #19 — SQLite-backed SessionStore (disk persistence, WAL for concurrent
// reads, in-process schema migration). Drop-in replacement for
// InMemorySessionStore — same interface, same `activeSessions()` for /health.
//
// DB schema: single table `sessions` storing the full Session payload as JSON.
// No separate migration tool — `CREATE TABLE IF NOT EXISTS` on construct.

import { mkdirSync } from "node:fs";
import { dirname } from "node:path";
import Database from "better-sqlite3";

import type { Session } from "./types.js";
import type { SessionStore } from "./store.js";

export interface SqliteSessionStoreOptions {
  dbPath?: string;
}

export class SqliteSessionStore implements SessionStore {
  private readonly db: Database.Database;
  private closed = false;

  constructor(options: SqliteSessionStoreOptions = {}) {
    const dbPath =
      options.dbPath ?? process.env.SESSION_DB_PATH ?? "./data/sessions.db";

    // Ensure the parent directory exists (fail-fast on unwritable path).
    mkdirSync(dirname(dbPath), { recursive: true });

    this.db = new Database(dbPath);
    this.db.pragma("journal_mode = WAL");
    this.db.pragma("busy_timeout = 5000");

    this.db.exec(`
      CREATE TABLE IF NOT EXISTS sessions (
        id TEXT PRIMARY KEY,
        json TEXT NOT NULL,
        last_activity_at INTEGER NOT NULL
      );
    `);
  }

  get(sessionId: string): Session | undefined {
    const row = this.db
      .prepare("SELECT json FROM sessions WHERE id = ?")
      .get(sessionId) as { json: string } | undefined;
    if (!row) return undefined;
    return JSON.parse(row.json) as Session;
  }

  set(sessionId: string, session: Session): void {
    this.db
      .prepare(
        `INSERT INTO sessions (id, json, last_activity_at)
         VALUES (?, ?, ?)
         ON CONFLICT(id) DO UPDATE SET
           json = excluded.json,
           last_activity_at = excluded.last_activity_at`,
      )
      .run(sessionId, JSON.stringify(session), session.lastActivityAt);
  }

  delete(sessionId: string): void {
    this.db.prepare("DELETE FROM sessions WHERE id = ?").run(sessionId);
  }

  list(): Session[] {
    const rows = this.db
      .prepare("SELECT json FROM sessions ORDER BY last_activity_at DESC")
      .all() as { json: string }[];
    return rows.map((row) => JSON.parse(row.json) as Session);
  }

  /** Count of live sessions — /health surface. */
  activeSessions(): number {
    return this.list().length;
  }

  /** Close the DB handle. No-op if already closed. */
  close(): void {
    if (this.closed) return;
    this.closed = true;
    this.db.close();
  }
}
