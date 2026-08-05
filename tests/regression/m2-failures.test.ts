// tests/regression/m2-failures.test.ts
//
// M2 GATE — regression suite for the 7 failure modes that the M2 persistence +
// memory + surfacing stories must never reintroduce (issue #23, mirrors the
// M1 gate at tests/regression/hermes-hud-failures.test.ts). Numbering of the
// describe blocks matches issue #23 VERBATIM so a regression points at the
// right source-of-truth section:
//
//   1. SQLite cold-restart recall   → session survives close() + fresh store
//   2. WAL mode contention          → 10 readers + 1 writer, zero SQLITE_BUSY
//   3. Prior-context bloat          → 1000 prior sessions, preamble ≤ 200 chars
//   4. Surfacing correctness        → corrupted commitments file → [], no throw
//   5. Journal fallback             → missing/binary journal.md → "", no throw
//   6. Cross-session privacy        → recall makes zero outbound fetch calls
//   7. Surfacing max-once-per-session → surfacedTitles guard blocks repeats
//
// Rules applied per the task brief:
//   - No real-vault reads. mkdtempSync + process.env.VAULT_PATH everywhere.
//   - Inline fixture data only (no committed fixtures for regression tests).
//   - Imports use the `.js` extension (NodeNext ESM convention used repo-wide).
//   - No product code modified — this file is purely a read-only guard.

import { randomBytes } from "node:crypto";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { describe, expect, it, vi } from "vitest";

import { recallPriorSession, RECALL_PREAMBLE_MAX_LEN } from "../../apps/server/src/session/recall.js";
import { InMemorySessionStore } from "../../apps/server/src/session/in-memory.js";
import { SqliteSessionStore } from "../../apps/server/src/session/sqlite-store.js";
import type { Session } from "../../apps/server/src/session/types.js";
import { createVaultJournalReader } from "../../apps/server/src/journal/reader.js";
import { createVaultCommitmentsReader } from "../../apps/server/src/surfacing/reader.js";
import { parseCommitmentsMd } from "../../apps/server/src/surfacing/parser.js";
import { pickOneToSurface } from "../../apps/server/src/surfacing/surface.js";
import { formatSurfacingNote, SURFACING_NOTE_MAX_CHARS } from "../../apps/server/src/surfacing/prompt.js";

/* ------------------------------------------------------------------ *
 * Helpers
 * ------------------------------------------------------------------ */

function makeSession(id: string, at: number, messages?: Session["messages"]): Session {
  return { id, messages: messages ?? [], createdAt: at, lastActivityAt: at };
}

function makeTmpDir(prefix: string): string {
  return mkdtempSync(join(tmpdir(), prefix));
}

function writeVaultFile(dir: string, relPath: string, content: string | Buffer): void {
  const full = join(dir, relPath);
  mkdirSync(dirname(full), { recursive: true });
  writeFileSync(full, content);
}

/** A store that never auto-evicts (deterministic seed / read tests). */
function makeStableStore(): InMemorySessionStore {
  return new InMemorySessionStore({
    cleanupIntervalMs: 0,
    idleTtlMs: 1_000_000_000,
    maxAgeMs: 1_000_000_000,
  });
}

/* ------------------------------------------------------------------ *
 * 1. SQLite cold-restart recall
 * ------------------------------------------------------------------ */

describe("1. SQLite cold-restart recall (issue #23 FM1)", () => {
  it("prior session survives close() and is recalled via recallPriorSession on a fresh store instance", () => {
    // Files in scope: apps/server/src/session/sqlite-store.ts, apps/server/src/session/recall.ts
    const dir = makeTmpDir("m2-gate-fm1-");
    try {
      const dbPath = join(dir, "sessions.db");
      const storeA = new SqliteSessionStore({ dbPath });
      storeA.set("prior", makeSession("prior", Date.now() - 60_000, [
        { role: "user", text: "remember the green umbrella", timestamp: Date.now() - 60_000 },
      ]));
      storeA.close();

      // "Process restart": a brand-new store instance over the same file.
      const storeB = new SqliteSessionStore({ dbPath });
      storeB.set("current", makeSession("current", Date.now(), []));

      const preamble = recallPriorSession(storeB, "current", {
        now: () => Date.now(),
        days: 7,
      });

      // Preamble resolves and contains the prior turn's text.
      expect(preamble).toBeDefined();
      expect(preamble).toContain("green umbrella");
      storeB.close();
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});

/* ------------------------------------------------------------------ *
 * 2. WAL mode contention
 * ------------------------------------------------------------------ */

describe("2. WAL mode contention — no SQLITE_BUSY (issue #23 FM2)", () => {
  it("10 concurrent readers + 1 writer for 500ms: zero busy errors, every reader returned data, writer wrote >0", async () => {
    // Files in scope: apps/server/src/session/sqlite-store.ts
    const dir = makeTmpDir("m2-gate-fm2-");
    const dbPath = join(dir, "sessions.db");
    const writer = new SqliteSessionStore({ dbPath });
    const readers = Array.from({ length: 10 }, () => new SqliteSessionStore({ dbPath }));
    try {
      const deadline = Date.now() + 500;
      let writes = 0;

      const writeLoop = (async () => {
        let i = 0;
        while (Date.now() < deadline) {
          writer.set(`w${i}`, makeSession(`w${i}`, Date.now()));
          writes += 1;
          i += 1;
          if (writes % 25 === 0) await new Promise((r) => setImmediate(r));
        }
      })();

      const readResults = await Promise.all(
        readers.map(async (r) => {
          let reads = 0;
          let busy = 0;
          while (Date.now() < deadline) {
            try {
              r.list();
              reads += 1;
            } catch (err) {
              if (/SQLITE_BUSY|database is locked/i.test(String(err))) busy += 1;
            }
            if (reads % 25 === 0) await new Promise((r) => setImmediate(r));
          }
          return { reads, busy };
        }),
      );

      await writeLoop;

      // Writer completed writes, no reader starved, no SQLITE_BUSY anywhere.
      expect(writes).toBeGreaterThan(0);
      for (const res of readResults) {
        expect(res.busy).toBe(0);
        expect(res.reads).toBeGreaterThan(0);
      }
    } finally {
      writer.close();
      for (const r of readers) r.close();
      rmSync(dir, { recursive: true, force: true });
    }
  });
});

/* ------------------------------------------------------------------ *
 * 3. Prior-context bloat
 * ------------------------------------------------------------------ */

describe("3. Prior-context bloat — recall preamble bounded (issue #23 FM3)", () => {
  it("1000 prior sessions with ~900-char last turns → preamble ≤ RECALL_PREAMBLE_MAX_LEN", () => {
    // Files in scope: apps/server/src/session/recall.ts
    const now = Date.now();
    const store = makeStableStore();
    const longText = "x".repeat(900);

    for (let i = 0; i < 1000; i++) {
      store.set(`prior-${i}`, makeSession(`prior-${i}`, now - i, [
        { role: "user", text: longText, timestamp: now - i },
      ]));
    }
    store.set("current", makeSession("current", now, []));

    const preamble = recallPriorSession(store, "current", { now: () => now, days: 7 });

    expect(preamble).toBeDefined();
    expect(preamble!.length).toBeLessThanOrEqual(RECALL_PREAMBLE_MAX_LEN);
  });
});

/* ------------------------------------------------------------------ *
 * 4. Surfacing correctness — corrupted commitments file
 * ------------------------------------------------------------------ */

describe("4. Surfacing correctness — corrupted commitments file (issue #23 FM4)", () => {
  it("garbage / YAML-frontmatter-only / malformed-date files → [] with no throw", async () => {
    // Files in scope: apps/server/src/surfacing/reader.ts, apps/server/src/surfacing/parser.ts
    const dir = makeTmpDir("m2-gate-fm4-");
    process.env.VAULT_PATH = dir;
    try {
      mkdirSync(join(dir, "Memory"), { recursive: true });
      const reader = createVaultCommitmentsReader();

      // (a) Garbage markdown with no recognizable patterns → [], no throw.
      writeVaultFile(dir, "Memory/commitments.md", "Just some\nrandom prose\nwithout any structure.");
      await expect(reader.upcoming()).resolves.toEqual([]);

      // (b) YAML-frontmatter-only file → [], no throw.
      writeVaultFile(dir, "Memory/commitments.md", "---\ncreated: 2026-08-05\nupdated: 2026-08-05\n---\n");
      await expect(reader.upcoming()).resolves.toEqual([]);

      // (c) Malformed date 2026-99-99 in a block → block silently dropped, no throw.
      writeVaultFile(
        dir,
        "Memory/commitments.md",
        "### [2026-08-10] Dentist appointment\n**Status:** pending\n**Deadline:** 2026-99-99\n",
      );
      const upcoming = await reader.upcoming(new Date("2026-08-05T00:00:00Z"));
      expect(upcoming).toEqual([]);
    } finally {
      delete process.env.VAULT_PATH;
      rmSync(dir, { recursive: true, force: true });
    }
  });
});

/* ------------------------------------------------------------------ *
 * 5. Journal fallback — missing or malformed file
 * ------------------------------------------------------------------ */

describe("5. Journal fallback — missing or malformed file (issue #23 FM5)", () => {
  it("missing journal.md → '' and binary garbage → string, both without throw", async () => {
    // Files in scope: apps/server/src/journal/reader.ts
    const dir = makeTmpDir("m2-gate-fm5-");
    process.env.VAULT_PATH = dir;
    try {
      mkdirSync(join(dir, "Memory"), { recursive: true });
      const reader = createVaultJournalReader();

      // (a) Missing journal.md → empty string, no throw (never a 5xx).
      await expect(reader.summary("today")).resolves.toBe("");

      // (b) Binary garbage → returns a string (empty or partial), no throw.
      writeVaultFile(dir, "Memory/journal.md", randomBytes(2048));
      const s = await reader.summary("today");
      expect(typeof s).toBe("string");
    } finally {
      delete process.env.VAULT_PATH;
      rmSync(dir, { recursive: true, force: true });
    }
  });
});

/* ------------------------------------------------------------------ *
 * 6. Cross-session privacy
 * ------------------------------------------------------------------ */

describe("6. Cross-session privacy — no outbound network on recall (issue #23 FM6)", () => {
  it("recallPriorSession never invokes globalThis.fetch (privacy-by-construction)", () => {
    // Files in scope: apps/server/src/session/recall.ts
    const now = Date.now();
    const store = makeStableStore();
    store.set("prior", makeSession("prior", now - 1000, [
      { role: "user", text: "private detail: kimono in the closet", timestamp: now - 1000 },
    ]));
    store.set("current", makeSession("current", now, []));

    const fetchSpy = vi.fn();
    const original = (globalThis as { fetch?: unknown }).fetch;
    (globalThis as { fetch?: unknown }).fetch = fetchSpy;
    try {
      const preamble = recallPriorSession(store, "current", { now: () => now, days: 7 });

      expect(preamble).toBeDefined();
      expect(preamble).toContain("private detail");
      // Recall must be purely local — routing it through an LLM summarizer
      // (or any fetch) would make this test fail loud.
      expect(fetchSpy).not.toHaveBeenCalled();
    } finally {
      (globalThis as { fetch?: unknown }).fetch = original;
    }
  });
});

/* ------------------------------------------------------------------ *
 * 7. Surfacing max-once-per-session rate limit
 * ------------------------------------------------------------------ */

describe("7. Surfacing max-once-per-session (issue #23 FM7)", () => {
  it("nearest pick + caller-side surfacedTitles guard (max once) + note format contract", () => {
    // Files in scope: apps/server/src/surfacing/{parser,surface,prompt}.ts,
    //                 apps/server/src/routes/voice.ts (caller-side guard, line ~285)
    const now = new Date("2026-08-05T00:00:00Z");
    const md = `### [2026-08-10] Dentist appointment
**Status:** pending
**Deadline:** 2026-08-10

### [2026-08-20] Tax filing
**Status:** pending
**Deadline:** 2026-08-20
`;

    // parser → pick: nearest commitment within the maxDays window wins.
    const parsed = parseCommitmentsMd(md);
    const pick = pickOneToSurface(parsed, now, 30);
    expect(pick).toBeDefined();
    expect(pick!.title).toBe("Dentist appointment");

    // format: ≤120 chars, ends with period, contains "due YYYY-MM-DD".
    const note = formatSurfacingNote(pick!, now);
    expect(note.length).toBeLessThanOrEqual(SURFACING_NOTE_MAX_CHARS);
    expect(note).toMatch(/\.\]$/); // sentence ends with a period before the closing bracket
    expect(note).toMatch(/due 2026-08-10/);

    // caller-side filter at the seam boundary (voice.ts:285):
    //   if (pick && !session.surfacedTitles?.includes(pick.title)) { surface }
    // surfacedTitles must persist across sessions?.set() calls.
    const store = makeStableStore();
    const session: Session = {
      id: "s1",
      messages: [],
      createdAt: now.getTime(),
      lastActivityAt: now.getTime(),
      surfacedTitles: [],
    };
    store.set(session.id, session);

    const surfaceOnce = (): boolean => {
      const p = pickOneToSurface(parsed, now, 30);
      const s = store.get("s1");
      if (p && s && !s.surfacedTitles?.includes(p.title)) {
        s.surfacedTitles = [...(s.surfacedTitles ?? []), p.title];
        store.set("s1", s);
        return true;
      }
      return false;
    };

    expect(surfaceOnce()).toBe(true); // first turn surfaces
    expect(surfaceOnce()).toBe(false); // second turn → blocked (max once per session)
    expect(store.get("s1")!.surfacedTitles).toEqual(["Dentist appointment"]);
  });
});
