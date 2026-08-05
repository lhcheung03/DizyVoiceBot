// apps/server/src/session/in-memory.ts
//
// Story #12 — in-memory SessionStore backed by a Map. Expiry (idle TTL + max
// age) is enforced lazily on get/list and via an optional periodic sweep, so a
// dead session is auto-deleted without leaking memory. `now` is injectable for
// deterministic tests.

import { SESSION_IDLE_TTL_MS, SESSION_MAX_AGE_MS, type Session } from "./types.js";
import type { SessionStore } from "./store.js";

export interface InMemorySessionStoreOptions {
  /** Idle timeout before eviction. Default SESSION_IDLE_TTL_MS (30 min). */
  idleTtlMs?: number;
  /** Absolute max session age. Default SESSION_MAX_AGE_MS (24 h). */
  maxAgeMs?: number;
  /** Injectable clock for deterministic tests. Defaults to Date.now. */
  now?: () => number;
  /** Periodic sweep interval in ms. Default 60s; 0 disables the timer. */
  cleanupIntervalMs?: number;
}

export class InMemorySessionStore implements SessionStore {
  private readonly sessions = new Map<string, Session>();
  private readonly idleTtlMs: number;
  private readonly maxAgeMs: number;
  private readonly now: () => number;
  private readonly cleanupTimer: NodeJS.Timeout | null = null;

  constructor(options: InMemorySessionStoreOptions = {}) {
    this.idleTtlMs = options.idleTtlMs ?? SESSION_IDLE_TTL_MS;
    this.maxAgeMs = options.maxAgeMs ?? SESSION_MAX_AGE_MS;
    this.now = options.now ?? (() => Date.now());

    const interval = options.cleanupIntervalMs ?? 60_000;
    if (interval > 0) {
      this.cleanupTimer = setInterval(() => {
        this.sweep();
      }, interval);
      // Don't keep the process alive just for the sweeper.
      this.cleanupTimer.unref?.();
    }
  }

  get(sessionId: string): Session | undefined {
    const session = this.sessions.get(sessionId);
    if (session === undefined) return undefined;
    if (this.isExpired(session)) {
      this.sessions.delete(sessionId);
      return undefined;
    }
    return session;
  }

  set(sessionId: string, session: Session): void {
    this.sessions.set(sessionId, session);
  }

  delete(sessionId: string): void {
    this.sessions.delete(sessionId);
  }

  list(): Session[] {
    for (const [id, session] of this.sessions) {
      if (this.isExpired(session)) this.sessions.delete(id);
    }
    return [...this.sessions.values()];
  }

  /** Count of live (non-expired) sessions — /health surface. */
  activeSessions(): number {
    return this.list().length;
  }

  /** Evict all expired sessions. Returns the number removed. */
  sweep(): number {
    let removed = 0;
    for (const [id, session] of this.sessions) {
      if (this.isExpired(session)) {
        this.sessions.delete(id);
        removed += 1;
      }
    }
    return removed;
  }

  stop(): void {
    if (this.cleanupTimer) clearInterval(this.cleanupTimer);
  }

  private isExpired(session: Session): boolean {
    const t = this.now();
    return t - session.lastActivityAt > this.idleTtlMs || t - session.createdAt > this.maxAgeMs;
  }
}
