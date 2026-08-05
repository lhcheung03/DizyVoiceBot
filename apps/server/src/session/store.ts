// apps/server/src/session/store.ts
//
// Story #12 — session store contract. Implementations own persistence (v1:
// in-memory Map; M2: disk/DB). `list()` powers the /health debug surface.
//
// Story #19 — factory `createSessionStore` selects the implementation based on
// the SESSION_STORE env var (or explicit opts). Default: sqlite for non-test,
// in-memory for test. Fail-fast if the requested store is unknown.

import type { Session } from "./types.js";
import { InMemorySessionStore } from "./in-memory.js";
import { SqliteSessionStore } from "./sqlite-store.js";

export interface SessionStore {
  get(sessionId: string): Session | undefined;
  set(sessionId: string, session: Session): void;
  delete(sessionId: string): void;
  list(): Session[];
}

export type SessionStoreKind = "sqlite" | "in-memory";

export interface CreateSessionStoreOptions {
  store?: SessionStoreKind;
  dbPath?: string;
}

export function createSessionStore(options: CreateSessionStoreOptions = {}): SessionStore {
  const kind = (options.store ?? process.env.SESSION_STORE) as SessionStoreKind | undefined;

  if (kind === "sqlite") {
    return new SqliteSessionStore({
      dbPath: options.dbPath ?? process.env.SESSION_DB_PATH,
    });
  }

  if (kind === "in-memory") {
    return new InMemorySessionStore();
  }

  if (kind === undefined) {
    // Default: in-memory for test, sqlite for everything else.
    if (process.env.NODE_ENV === "test") return new InMemorySessionStore();
    return new SqliteSessionStore();
  }

  throw new Error(`Unknown SESSION_STORE value: "${String(kind)}". Expected "sqlite" or "in-memory".`);
}
