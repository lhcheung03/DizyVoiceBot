// apps/server/src/surfacing/prompt.ts
//
// Story #22 — format a surfacing note string for prepending to the Hermes
// response. The note is a one-liner bracketed hint like:
//   [By the way — HKID renewal expires in 26 days (due 2026-08-31).]
//
// Hard cap: 120 characters. Title is truncated with '…'; the "(due YYYY-MM-DD)"
// suffix is preserved. Always ends with a period.

import type { Commitment } from "./types.js";

/** Maximum output length in characters. */
export const SURFACING_NOTE_MAX_CHARS = 120;

const MS_PER_DAY = 86_400_000;

function dueSuffix(date: Date): string {
  return `(due ${date.toISOString().slice(0, 10)}).`;
}

/**
 * Build a single-line surfacing note. 0 days → "is due today", 1 day →
 * "expires tomorrow", N days → "expires in N days".
 */
export function formatSurfacingNote(c: Commitment, now?: Date): string {
  const n = now ?? new Date();
  const deadline = c.deadline!;
  const diffMs = deadline.getTime() - n.getTime();
  const diffDays = Math.max(0, Math.ceil(diffMs / MS_PER_DAY));

  function buildWithTitle(t: string): string {
    let body: string;
    if (diffDays === 0) {
      body = `${t} is due today ${dueSuffix(deadline)}`;
    } else if (diffDays === 1) {
      body = `${t} expires tomorrow ${dueSuffix(deadline)}`;
    } else {
      body = `${t} expires in ${diffDays} days ${dueSuffix(deadline)}`;
    }
    return `[By the way — ${body}]`;
  }

  const note = buildWithTitle(c.title);

  // Within the cap: return as-is.
  if (note.length <= SURFACING_NOTE_MAX_CHARS) return note;

  // Truncate title to fit the cap while preserving the suffix pattern.
  // The suffix " (due YYYY-MM-DD).]" is invariant — add back after truncation.
  const prefix = "[By the way — ";
  const suffix = ` ${dueSuffix(deadline)}]`;

  // Compute how many chars remain for the truncated-title + "…" + action text.
  const actionBudget = SURFACING_NOTE_MAX_CHARS - prefix.length - suffix.length;
  // Action text: "expires in N days" or "is due today" or "expires tomorrow".
  let action: string;
  if (diffDays === 0) action = "is due today";
  else if (diffDays === 1) action = "expires tomorrow";
  else action = `expires in ${diffDays} days`;

  // The action text + "…" eats space; whatever's left is the title budget.
  const ellipsis = "…";
  const titleBudget = actionBudget - action.length - ellipsis.length - 1; // -1 for space

  if (titleBudget <= 0) {
    // Barely fits anything — just the action + suffix.
    return `${prefix}${action} ${suffix}`;
  }

  const truncatedTitle = c.title.slice(0, Math.max(0, titleBudget)) + ellipsis;

  let body: string;
  if (diffDays === 0) {
    body = `${truncatedTitle} is due today ${dueSuffix(deadline)}`;
  } else if (diffDays === 1) {
    body = `${truncatedTitle} expires tomorrow ${dueSuffix(deadline)}`;
  } else {
    body = `${truncatedTitle} expires in ${diffDays} days ${dueSuffix(deadline)}`;
  }

  return `[By the way — ${body}]`;
}
