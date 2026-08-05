// apps/server/src/session/index.ts
//
// Thin barrel — re-export everything consumers need from the session package.

export type { SessionStore, SessionStoreKind, CreateSessionStoreOptions } from "./store.js";
export { createSessionStore } from "./store.js";

export { InMemorySessionStore } from "./in-memory.js";
export type { InMemorySessionStoreOptions } from "./in-memory.js";

export { SqliteSessionStore } from "./sqlite-store.js";
export type { SqliteSessionStoreOptions } from "./sqlite-store.js";

export {
  DEFAULT_RECALL_DAYS,
  RECALL_PREAMBLE_MAX_LEN,
  buildRecallPreamble,
  recallPriorSession,
  relativeDateLabel,
} from "./recall.js";
export type { RecallPreamble, RecallConfig } from "./recall.js";

export {
  SESSION_IDLE_TTL_MS,
  SESSION_MAX_AGE_MS,
} from "./types.js";
export type { Session, SessionMessage, SessionRole } from "./types.js";
