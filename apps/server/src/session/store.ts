// apps/server/src/session/store.ts
//
// Story #12 — session store contract. Implementations own persistence (v1:
// in-memory Map; M2: disk/DB). `list()` powers the /health debug surface.

import type { Session } from "./types.js";

export interface SessionStore {
  get(sessionId: string): Session | undefined;
  set(sessionId: string, session: Session): void;
  delete(sessionId: string): void;
  list(): Session[];
}
