// tests/surfacing/surface.test.ts
//
// Story #22 — unit tests for pickOneToSurface.

import { describe, expect, it } from "vitest";

import { pickOneToSurface } from "../../apps/server/src/surfacing/surface.js";
import type { Commitment } from "../../apps/server/src/surfacing/types.js";

function c(title: string, deadline: Date, status = "pending"): Commitment {
  return { title, deadline, status };
}

function d(iso: string): Date {
  return new Date(iso + "T00:00:00Z");
}

describe("pickOneToSurface", () => {
  it("returns the nearest deadline within the window", () => {
    const now = d("2026-08-05");
    const commitments = [
      c("Far", d("2026-09-15")),
      c("Near", d("2026-08-10")),
      c("Mid", d("2026-08-20")),
    ];

    const pick = pickOneToSurface(commitments, now, 30);
    expect(pick).toBeDefined();
    expect(pick!.title).toBe("Near");
  });

  it("all outside window → returns undefined", () => {
    const now = d("2026-08-05");
    const commitments = [
      c("Far", d("2026-10-01")),
      c("Past", d("2026-06-01")),
    ];

    const pick = pickOneToSurface(commitments, now, 30);
    expect(pick).toBeUndefined();
  });

  it("maxDays config honored (smaller window excludes mid-range)", () => {
    const now = d("2026-08-05");
    const commitments = [
      c("Day 25", d("2026-08-30")), // within 30-day default but outside 14
      c("Day 5", d("2026-08-10")),
    ];

    const pick = pickOneToSurface(commitments, now, 14);
    expect(pick).toBeDefined();
    expect(pick!.title).toBe("Day 5");
  });

  it("boundary edge: now == deadline → included", () => {
    const now = d("2026-08-05");
    const commitments = [c("Today", d("2026-08-05"))];

    const pick = pickOneToSurface(commitments, now, 30);
    expect(pick).toBeDefined();
    expect(pick!.title).toBe("Today");
  });

  it("commitment with no deadline → filtered out", () => {
    const now = d("2026-08-05");
    const commitments: Commitment[] = [
      { title: "No deadline", status: "pending" },
      c("Has deadline", d("2026-08-10")),
    ];

    const pick = pickOneToSurface(commitments, now, 30);
    expect(pick).toBeDefined();
    expect(pick!.title).toBe("Has deadline");
  });

  it("empty array → undefined", () => {
    expect(pickOneToSurface([], d("2026-08-05"))).toBeUndefined();
  });
});
