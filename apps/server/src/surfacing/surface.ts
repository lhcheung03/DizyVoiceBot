// apps/server/src/surfacing/surface.ts
//
// Story #22 — pick the single commitment to surface in this turn.
// Filters for commitments within [now, now + maxDays], returns the one with
// the nearest deadline (ascending sort → first). Returns undefined when no
// commitment falls within the window.

import type { Commitment } from "./types.js";

const MS_PER_DAY = 86_400_000;

/**
 * Select the nearest upcoming commitment within the given window.
 * @param commitments  parsed commitments (pre-filtered or raw — this function
 *                     applies its own deadline+window filter).
 * @param now          reference clock (defaults to current time).
 * @param maxDays      window size in days (default 30).
 */
export function pickOneToSurface(
  commitments: Commitment[],
  now?: Date,
  maxDays = 30,
): Commitment | undefined {
  const n = now ?? new Date();
  const windowEnd = n.getTime() + maxDays * MS_PER_DAY;

  const eligible = commitments
    .filter(
      (c) =>
        c.deadline != null &&
        c.deadline.getTime() >= n.getTime() &&
        c.deadline.getTime() <= windowEnd,
    )
    .sort((a, b) => a.deadline!.getTime() - b.deadline!.getTime());

  return eligible[0];
}
