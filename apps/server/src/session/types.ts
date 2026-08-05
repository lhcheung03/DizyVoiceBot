// apps/server/src/session/types.ts
//
// Story #12 — multi-turn conversation state (in-memory, session-scoped).
//
// A "session" is a client-scoped conversation buffer keyed by a client-provided
// `X-Session-Id` header (no auth in v1 — single-user, localhost-bound). v1 is
// in-memory only; M2 adds persistence.

/** Idle timeout: a session untouched for this long is auto-evicted (30 min). */
export const SESSION_IDLE_TTL_MS = 30 * 60 * 1000;

/** Absolute max age: a session older than this is discarded (24 hours). */
export const SESSION_MAX_AGE_MS = 24 * 60 * 60 * 1000;

export type SessionRole = "user" | "assistant";

export interface SessionMessage {
  role: SessionRole;
  text: string;
  timestamp: number;
}

export interface Session {
  id: string;
  messages: SessionMessage[];
  createdAt: number;
  lastActivityAt: number;
  /** Story #22: titles already surfaced this session (max once per commitment). */
  surfacedTitles?: string[];
}
