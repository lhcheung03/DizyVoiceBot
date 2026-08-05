// apps/server/src/session/recall.ts
//
// Story #20 — cross-session recall. When a new session comes in (X-Session-Id
// not found in the store), the most-recent prior session within the last N days
// is summarised as a single-line preamble injected before Hermes' prompt.
//
// The preamble is call-time only — it never mutates the stored session.
// User-facing responses never contain it verbatim.

import type { Session } from "./types.js";
import type { SessionStore } from "./store.js";

/** Window to consider a prior session "recent enough" for recall (days). */
export const DEFAULT_RECALL_DAYS = 7;

/** Hard cap on the total preamble length (characters). */
export const RECALL_PREAMBLE_MAX_LEN = 200;

/** A pre-formatted system-context string injected into the Hermes prompt. */
export type RecallPreamble = string;

export interface RecallConfig {
  days?: number;
  now?: () => number;
}

const MS_PER_DAY = 86_400_000;

/**
 * Return a human-friendly label for how long ago `thenMs` was relative to
 * `nowMs`, e.g. "today", "yesterday", or "3 days ago".
 */
export function relativeDateLabel(nowMs: number, thenMs: number): string {
  const diffDays = (nowMs - thenMs) / MS_PER_DAY;
  if (diffDays < 1) return "today";
  if (diffDays < 2) return "yesterday";
  return `${Math.floor(diffDays)} days ago`;
}

/**
 * Build a recall preamble for a specific prior session.
 * Returns `undefined` when the prior is outside the time window or has no
 * messages. The resulting string is capped to RECALL_PREAMBLE_MAX_LEN chars
 * (last-turn text is truncated, never omitted).
 */
export function buildRecallPreamble(
  prior: Session,
  config?: RecallConfig,
): RecallPreamble | undefined {
  const now = config?.now?.() ?? Date.now();
  const days = config?.days ?? DEFAULT_RECALL_DAYS;

  // Outside the recall window → skip.
  if (prior.lastActivityAt < now - days * MS_PER_DAY) return undefined;

  const lastTurn = prior.messages.at(-1)?.text;
  if (!lastTurn) return undefined;

  const prefix = `[system: prior session from ${relativeDateLabel(now, prior.lastActivityAt)} ended on: `;
  const suffix = "]";

  const maxTurnLen = Math.max(RECALL_PREAMBLE_MAX_LEN - prefix.length - suffix.length, 0);
  const turn = lastTurn.slice(0, maxTurnLen);

  return `${prefix}${turn}${suffix}`;
}

/**
 * Look up the most-recent prior session (different id) and return its
 * recall preamble if within the window. Returns `undefined` when there is no
 * eligible prior session. Sorts by lastActivityAt desc to be store-independent.
 */
export function recallPriorSession(
  store: SessionStore,
  currentSessionId: string,
  config?: RecallConfig,
): RecallPreamble | undefined {
  const others = store.list()
    .filter((s) => s.id !== currentSessionId)
    .sort((a, b) => b.lastActivityAt - a.lastActivityAt);
  const prior = others[0];
  return prior ? buildRecallPreamble(prior, config) : undefined;
}
