// tests/surfacing/prompt.test.ts
//
// Story #22 — unit tests for formatSurfacingNote.

import { describe, expect, it } from "vitest";

import { formatSurfacingNote, SURFACING_NOTE_MAX_CHARS } from "../../apps/server/src/surfacing/prompt.js";
import type { Commitment } from "../../apps/server/src/surfacing/types.js";

function c(title: string, deadline: Date): Commitment {
  return { title, deadline, status: "pending" };
}

function d(iso: string): Date {
  return new Date(iso + "T00:00:00Z");
}

describe("formatSurfacingNote", () => {
  it("HKID — 26 days out → 'expires in 26 days' format", () => {
    const now = d("2026-08-05");
    const note = formatSurfacingNote(c("HKID renewal", d("2026-08-31")), now);
    expect(note).toBe(
      "[By the way — HKID renewal expires in 26 days (due 2026-08-31).]",
    );
  });

  it("day of (0 days) → 'is due today'", () => {
    const now = d("2026-08-05");
    const note = formatSurfacingNote(c("Tax filing", d("2026-08-05")), now);
    expect(note).toContain("is due today");
    expect(note).toContain("(due 2026-08-05).]");
  });

  it("1 day → 'expires tomorrow'", () => {
    const now = d("2026-08-05");
    const note = formatSurfacingNote(c("Meeting", d("2026-08-06")), now);
    expect(note).toContain("expires tomorrow");
    expect(note).toContain("(due 2026-08-06).]");
  });

  it("N days → 'expires in N days'", () => {
    const now = d("2026-08-05");
    const note = formatSurfacingNote(c("License", d("2026-08-15")), now);
    expect(note).toContain("expires in 10 days");
  });

  it("ends with period", () => {
    const now = d("2026-08-05");
    const note = formatSurfacingNote(c("Test", d("2026-08-05")), now);
    expect(note).toMatch(/\.\]$/);
  });

  it("120-char cap enforced — long title truncated with … and (due ...) preserved", () => {
    const longTitle = "A".repeat(200);
    const now = d("2026-08-05");
    const commitment = c(longTitle, d("2026-09-01"));

    const note = formatSurfacingNote(commitment, now);
    expect(note.length).toBeLessThanOrEqual(SURFACING_NOTE_MAX_CHARS);
    // Should preserve the deadline suffix.
    expect(note).toContain("(due 2026-09-01).]");
    // Should contain the ellipsis.
    expect(note).toContain("…");
  });
});
