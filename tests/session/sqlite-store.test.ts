// tests/session/sqlite-store.test.ts
//
// Story #19 — unit tests for SqliteSessionStore. Each describe block uses a
// unique temp path and cleans up in afterAll. ALWAYS close the store handle
// so tmp files can be deleted.

import { randomUUID } from "node:crypto";
import { unlinkSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, describe, expect, it } from "vitest";

import { SqliteSessionStore } from "../../apps/server/src/session/sqlite-store.js";
import type { Session } from "../../apps/server/src/session/types.js";

function makeSession(id: string, at: number, messages?: Session["messages"]): Session {
  return {
    id,
    messages: messages ?? [],
    createdAt: at,
    lastActivityAt: at,
  };
}

function uniqueDbPath(prefix = "dvb-test"): string {
  return join(tmpdir(), `${prefix}-${randomUUID()}.db`);
}

function cleanup(dbPath: string): void {
  for (const suffix of ["", "-wal", "-shm"]) {
    try {
      unlinkSync(dbPath + suffix);
    } catch {
      // Best-effort — cleanup helper files that may not exist.
    }
  }
}

describe("SqliteSessionStore", () => {
  it("1. set → get round-trips 50 sessions with full payload fidelity", () => {
    const dbPath = uniqueDbPath();
    const store = new SqliteSessionStore({ dbPath });
    const sessions: Session[] = [];

    for (let i = 0; i < 50; i++) {
      const messages = i === 7
        ? [
            { role: "user" as const, text: `hello-${i}`, timestamp: 1000 * i },
            { role: "assistant" as const, text: `hi back-${i}`, timestamp: 1000 * i + 1 },
            { role: "user" as const, text: `follow-up-${i}`, timestamp: 1000 * i + 2 },
          ]
        : i === 49
        ? [{ role: "user" as const, text: `msg-${i}`, timestamp: 2000 * i }]
        : [];
      const s = makeSession(`s-${i}`, 1_000_000 + i * 100, messages);
      sessions.push(s);
      store.set(s.id, s);
    }

    for (const s of sessions) {
      const got = store.get(s.id);
      expect(got).toBeDefined();
      expect(got).toEqual(s);
    }

    store.close();
    cleanup(dbPath);
  });

  it("2. set is upsert — same id, new payload wins", () => {
    const dbPath = uniqueDbPath();
    const store = new SqliteSessionStore({ dbPath });

    store.set("dup", makeSession("dup", 100));
    store.set("dup", makeSession("dup", 200, [
      { role: "user", text: "updated", timestamp: 200 },
    ]));

    const got = store.get("dup");
    expect(got?.lastActivityAt).toBe(200);
    expect(got?.messages.map((m) => m.text)).toEqual(["updated"]);

    store.close();
    cleanup(dbPath);
  });

  it("3. delete removes by id; subsequent get returns undefined", () => {
    const dbPath = uniqueDbPath();
    const store = new SqliteSessionStore({ dbPath });

    store.set("del-1", makeSession("del-1", 100));
    expect(store.get("del-1")).toBeDefined();

    store.delete("del-1");
    expect(store.get("del-1")).toBeUndefined();

    // Deleting a non-existent id should not throw.
    store.delete("nonexistent");

    store.close();
    cleanup(dbPath);
  });

  it("4. list() returns sorted by lastActivityAt desc", () => {
    const dbPath = uniqueDbPath();
    const store = new SqliteSessionStore({ dbPath });

    // Write out of order.
    store.set("mid", makeSession("mid", 200));
    store.set("newest", makeSession("newest", 400));
    store.set("oldest", makeSession("oldest", 100));

    const ids = store.list().map((s) => s.id);
    expect(ids).toEqual(["newest", "mid", "oldest"]);

    store.close();
    cleanup(dbPath);
  });

  it("5. restart simulation: close and reopen — session survives", () => {
    const dbPath = uniqueDbPath();
    const storeA = new SqliteSessionStore({ dbPath });

    storeA.set("ss1", makeSession("ss1", 999, [
      { role: "user", text: "persist me", timestamp: 999 },
    ]));

    storeA.close();

    const storeB = new SqliteSessionStore({ dbPath });
    const got = storeB.get("ss1");
    expect(got).toBeDefined();
    expect(got?.messages[0]?.text).toBe("persist me");
    expect(got?.lastActivityAt).toBe(999);

    storeB.close();
    cleanup(dbPath);
  });

  it("6. concurrent reads + 1 writer — no SQLITE_BUSY with WAL", async () => {
    const dbPath = uniqueDbPath();
    const writer = new SqliteSessionStore({ dbPath });

    // Pre-seed the DB.
    for (let i = 0; i < 20; i++) {
      writer.set(`s${i}`, makeSession(`s${i}`, i));
    }

    const readers: SqliteSessionStore[] = [
      new SqliteSessionStore({ dbPath }),
      new SqliteSessionStore({ dbPath }),
      new SqliteSessionStore({ dbPath }),
    ];

    try {
      // Writer: batch writes.
      const writeOp = (async () => {
        for (let i = 20; i < 40; i++) {
          writer.set(`s${i}`, makeSession(`s${i}`, i));
        }
      })();

      // Readers: many gets.
      const readOps = readers.map((r) =>
        (async () => {
          for (let i = 0; i < 20; i++) {
            r.get(`s${i % 20}`);
            r.list();
          }
        })(),
      );

      await Promise.all([writeOp, ...readOps]);
    } finally {
      writer.close();
      for (const r of readers) r.close();
      cleanup(dbPath);
    }
  });

  it("7. unwritable path → constructor throws", () => {
    // macOS: /dev/null is a character device, not a directory → mkdir fails.
    expect(
      () => new SqliteSessionStore({ dbPath: "/dev/null/sessions.db" }),
    ).toThrow(/ENOTDIR|not a directory|EACCES|permission|EEXIST/i);
  });

  it("activeSessions() returns the count of sessions", () => {
    const dbPath = uniqueDbPath();
    const store = new SqliteSessionStore({ dbPath });

    expect(store.activeSessions()).toBe(0);
    store.set("a", makeSession("a", 100));
    store.set("b", makeSession("b", 200));
    expect(store.activeSessions()).toBe(2);

    store.close();
    cleanup(dbPath);
  });
});
