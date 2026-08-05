// tests/journal/reader.test.ts
//
// Story #21 — unit tests for the vault journal reader.
// Creates temporary vault directories, seeds realistic journal.md files,
// and asserts the extractive summary output.

import { mkdir, mkdtemp, writeFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, sep } from "node:path";
import { beforeEach, afterEach, describe, expect, it } from "vitest";

import {
  createVaultJournalReader,
  type JournalReader,
  JOURNAL_SUMMARY_MAX_CHARS,
} from "../../apps/server/src/journal/reader.js";
import type { JournalDate } from "../../apps/server/src/journal/types.js";

// ---------------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------------

let testDir = "";

beforeEach(async () => {
  // Create a unique temp directory per test.
  testDir = await mkdtemp(join(tmpdir(), "dizy-journal-test-"));
  process.env.VAULT_PATH = testDir;
});

afterEach(async () => {
  if (testDir) {
    await rm(testDir, { recursive: true, force: true }).catch(() => {});
  }
  delete process.env.VAULT_PATH;
});

async function writeVault(relPath: string, content: string): Promise<void> {
  const fullPath = join(testDir!, relPath);
  const dir = join(fullPath, "..");
  await mkdir(dir, { recursive: true });
  await writeFile(fullPath, content, "utf-8");
}

/** A realistic journal.md with YAML frontmatter, 2 sections, 3 entries. */
function threeSessions(): string {
  return `---
created: 2026-01-01
updated: 2026-08-05
---

## How to use

This is the voice journal. Entries are appended by the nightly cron.

## Recent

### [2026-08-04 21:00] Sweep — 1 catch

- 🟡 **commitment** (msg #1)
> "Call the dentist about the molar"
→ Filed to: commitments.md

**Status:** Filed.

### [2026-08-04 18:00] Knowledge graph planning

- 🟡 **commitment** (msg #2)
> "I want to build a knowledge graph index"
→ Filed to: commitments.md

**Status:** Filed.

### [2026-08-04 09:00] Morning review

- 🟡 **commitment** (msg #3)
> "Please review the 3 key decisions"
→ Filed to: commitments.md

**Status:** Filed.
`;
}

// ---------------------------------------------------------------------------
// Tests
// ---------------------------------------------------------------------------

describe("createVaultJournalReader", () => {
  it("summary('today') returns section headers and last user turn per session", async () => {
    await writeVault("Memory/journal.md", threeSessions());
    const reader = createVaultJournalReader();
    const s = await reader.summary("today");

    expect(s.length).toBeGreaterThan(0);
    expect(s).toContain("Sections:");
    expect(s).toContain("Recent");
    expect(s).toContain("How to use");
    expect(s).toContain("Call the dentist about the molar");
    expect(s).toContain("I want to build a knowledge graph index");
    expect(s).toContain("Please review the 3 key decisions");
    expect(s).toContain("### [2026-08-04 21:00]");
  });

  it("specific day merges the per-day deep-dive file", async () => {
    await writeVault("Memory/journal.md", threeSessions());
    await writeVault(
      "Memory/journal/2026-08-04_journal.md",
      "## Deep Dive\n\nDeep dive notes about the knowledge graph",
    );
    const reader = createVaultJournalReader();
    const s = await reader.summary("2026-08-04" as JournalDate);

    expect(s).toContain("Deep Dive");
    expect(s).toContain("knowledge graph");
  });

  it("output capped at 1000 chars with truncation marker", async () => {
    // Generate a large journal.md (~15 sessions, each with a long quote).
    let big = `---
created: 2026-01-01
---

## Recent

`;
    for (let i = 0; i < 15; i++) {
      const hour = String(20 - i).padStart(2, "0");
      big += `
### [2026-08-04 ${hour}:00] Session ${i + 1}

- 🟡 **commitment** (msg ${i})
> "${"x".repeat(150)}"
→ Filed to: commitments.md

**Status:** Filed.
`;
    }
    await writeVault("Memory/journal.md", big);
    const reader = createVaultJournalReader();
    const s = await reader.summary("today");

    expect(s.length).toBeLessThanOrEqual(JOURNAL_SUMMARY_MAX_CHARS);
    expect(s).toContain("[…truncated]");
  });

  it("missing files → empty string, no throw", async () => {
    // Empty temp dir — no journal.md.
    const reader = createVaultJournalReader();
    const s = await reader.summary("today");
    expect(s).toBe("");
  });

  it("invalid date string → empty string, no throw", async () => {
    await writeVault("Memory/journal.md", threeSessions());
    const reader = createVaultJournalReader();

    const s1 = await reader.summary("not-a-date" as JournalDate);
    expect(s1).toBe("");

    const s2 = await reader.summary("YYYY-MM-DD" as JournalDate);
    expect(s2).toBe("");
  });

  it("last-7-days returns section headers", async () => {
    await writeVault("Memory/journal.md", threeSessions());
    const reader = createVaultJournalReader();
    const s = await reader.summary("last-7-days");

    expect(s.length).toBeGreaterThan(0);
    expect(s).toContain("Recent");
  });
});
