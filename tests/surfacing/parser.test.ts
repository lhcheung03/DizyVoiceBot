// tests/surfacing/parser.test.ts
//
// Story #22 — unit tests for parseCommitmentsMd against a committed fixture
// and inline strings. Covers every acceptance-criteria bullet in the brief.

import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it, vi } from "vitest";

import { parseCommitmentsMd } from "../../apps/server/src/surfacing/parser.js";

const FIXTURE_PATH = join(__dirname, "fixtures", "realistic-commitments.md");

function loadFixture(): string {
  return readFileSync(FIXTURE_PATH, "utf-8");
}

function parseFixture() {
  return parseCommitmentsMd(loadFixture());
}

// ---------------------------------------------------------------------------
// Tests
// ---------------------------------------------------------------------------

describe("parseCommitmentsMd", () => {
  // --- Block-format tests (against the fixture) -----------------------------

  it("block with status=pending + valid deadline → surfaceable", () => {
    const result = parseFixture();
    const tax = result.find((c) => c.title === "Submit tax return");
    expect(tax).toBeDefined();
    expect(tax!.deadline?.toISOString().slice(0, 10)).toBe("2026-08-31");
    expect(tax!.status).toBe("pending");
    expect(tax!.source).toBe("email reminder");
    expect(tax!.reminderPolicy).toBe("weekly");
  });

  it("block with status=done + past deadline → excluded (status filter)", () => {
    const result = parseFixture();
    const aws = result.find((c) => c.title === "AWS AI League");
    expect(aws).toBeUndefined();
  });

  it("block with status=dropped → excluded", () => {
    const result = parseFixture();
    const old = result.find((c) => c.title === "Old proposal");
    expect(old).toBeUndefined();
  });

  it("block with Deadline=TBD / none / N/A → deadline undefined", () => {
    const result = parseFixture();
    const tbd = result.find((c) => c.title === "TBD task");
    const none = result.find((c) => c.title === "None deadline");
    const na = result.find((c) => c.title === "N/A deadline");

    expect(tbd).toBeDefined();
    expect(tbd!.deadline).toBeUndefined();

    expect(none).toBeDefined();
    expect(none!.deadline).toBeUndefined();

    expect(na).toBeDefined();
    expect(na!.deadline).toBeUndefined();
  });

  it("block with missing deadline field → deadline undefined", () => {
    const result = parseFixture();
    const missing = result.find((c) => c.title === "Missing deadline");
    expect(missing).toBeDefined();
    expect(missing!.deadline).toBeUndefined();
  });

  it("malformed date 2026-99-99 → drops silently with console.warn", () => {
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});

    const result = parseFixture();
    const malformed = result.find((c) => c.title === "Unparseable deadline example");

    expect(malformed).toBeDefined();
    expect(malformed!.deadline).toBeUndefined();
    expect(warn).toHaveBeenCalledWith(
      expect.stringContaining("[surfacing] invalid date from deadline"),
    );

    warn.mockRestore();
  });

  it("block with 2026-06-01 (event date earlier) → deadline parsed as 2026-06-01 (parens stripped)", () => {
    const result = parseFixture();
    const past = result.find((c) => c.title === "Past pending");
    expect(past).toBeDefined();
    expect(past!.deadline?.toISOString().slice(0, 10)).toBe("2026-06-01");
  });

  it("block with status pending (with notes) → surfaceable (prefix match)", () => {
    const result = parseFixture();
    const vac = result.find((c) => c.title === "Vacation planning");
    expect(vac).toBeDefined();
    expect(vac!.status).toBe("pending (with notes)");
  });

  it("block with status=in-progress → surfaceable", () => {
    const result = parseFixture();
    const refactor = result.find((c) => c.title === "Refactor hermes manager");
    expect(refactor).toBeDefined();
    expect(refactor!.status).toBe("in-progress");
  });

  // --- Summary-line tests ---------------------------------------------------

  it("summary line outside blocks → parsed as Commitment with title + deadline", () => {
    const result = parseFixture();
    const hkid = result.find((c) => c.title === "HKID renewal");
    expect(hkid).toBeDefined();
    expect(hkid!.deadline?.toISOString().slice(0, 10)).toBe("2026-08-31");
    expect(hkid!.status).toBe("pending");
  });

  it("summary line with [done] → excluded", () => {
    const result = parseFixture();
    const done = result.find((c) => c.title === "Completed chore");
    expect(done).toBeUndefined();
  });

  // --- Edge cases ------------------------------------------------------------

  it("block with no Status field → excluded (cannot prove surfaceable)", () => {
    const result = parseFixture();
    const noStatus = result.find((c) => c.title === "No status block");
    expect(noStatus).toBeUndefined();
  });

  it("empty markdown → []", () => {
    expect(parseCommitmentsMd("")).toEqual([]);
  });

  it("garbage markdown with no recognizable patterns → []", () => {
    const garbage = "This is just\nsome random text\nwithout any commitment format.";
    expect(parseCommitmentsMd(garbage)).toEqual([]);
  });

  // --- Inline string tests --------------------------------------------------

  it("summary line with in-progress status and due date → parsed correctly", () => {
    const input = "- Dentist appointment — [in-progress] · due: 2026-09-10";
    const result = parseCommitmentsMd(input);
    expect(result).toHaveLength(1);
    expect(result[0]!.title).toBe("Dentist appointment");
    expect(result[0]!.status).toBe("in-progress");
    expect(result[0]!.deadline?.toISOString().slice(0, 10)).toBe("2026-09-10");
  });
});
