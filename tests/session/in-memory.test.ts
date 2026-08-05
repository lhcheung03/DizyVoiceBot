// tests/session/in-memory.test.ts
//
// Story #12 — unit tests for InMemorySessionStore. `now` is mocked via a
// mutable clock variable so TTL/max-age eviction is deterministic (no fake
// timers, no waiting).

import { describe, expect, it } from "vitest";

import { InMemorySessionStore } from "../../apps/server/src/session/in-memory.js";
import type { Session } from "../../apps/server/src/session/types.js";

function makeSession(id: string, at: number): Session {
  return { id, messages: [], createdAt: at, lastActivityAt: at };
}

describe("InMemorySessionStore", () => {
  it("get/set happy path: returns the exact stored session", () => {
    const store = new InMemorySessionStore({ cleanupIntervalMs: 0 });
    const session = makeSession("s1", Date.now());
    store.set("s1", session);
    expect(store.get("s1")).toBe(session);
  });

  it("get returns undefined for an unknown session", () => {
    const store = new InMemorySessionStore({ cleanupIntervalMs: 0 });
    expect(store.get("nope")).toBeUndefined();
  });

  it("delete removes a session", () => {
    const store = new InMemorySessionStore({ cleanupIntervalMs: 0 });
    store.set("s1", makeSession("s1", 1));
    store.delete("s1");
    expect(store.get("s1")).toBeUndefined();
  });

  it("evicts a session after the idle TTL expires (mock clock)", () => {
    let clock = 0;
    const store = new InMemorySessionStore({
      cleanupIntervalMs: 0,
      idleTtlMs: 1_000,
      maxAgeMs: 60_000,
      now: () => clock,
    });
    store.set("s1", makeSession("s1", clock));

    clock += 999;
    expect(store.get("s1")).toBeDefined();

    clock += 2;
    expect(store.get("s1")).toBeUndefined();
  });

  it("evicts a session once it exceeds max age even if recently active", () => {
    let clock = 0;
    const store = new InMemorySessionStore({
      cleanupIntervalMs: 0,
      idleTtlMs: 60_000,
      maxAgeMs: 1_000,
      now: () => clock,
    });
    store.set("s1", makeSession("s1", clock));

    // Keep the session "active" (refresh lastActivityAt) but let it age past maxAge.
    clock += 1_001;
    store.set("s1", { ...makeSession("s1", 0), lastActivityAt: clock });

    expect(store.get("s1")).toBeUndefined();
  });

  it("list returns only live sessions and activeSessions counts them", () => {
    let clock = 0;
    const store = new InMemorySessionStore({
      cleanupIntervalMs: 0,
      idleTtlMs: 1_000,
      maxAgeMs: 60_000,
      now: () => clock,
    });
    store.set("live", makeSession("live", clock));
    store.set("stale", makeSession("stale", clock));
    clock += 2_000;
    // Keep "live" fresh (simulating a recent turn) so only "stale" is evicted.
    store.set("live", { ...makeSession("live", 0), lastActivityAt: clock });

    expect(store.list().map((s) => s.id)).toEqual(["live"]);
    expect(store.activeSessions()).toBe(1);
  });

  it("sweep removes expired sessions and reports the count", () => {
    let clock = 0;
    const store = new InMemorySessionStore({
      cleanupIntervalMs: 0,
      idleTtlMs: 1_000,
      maxAgeMs: 60_000,
      now: () => clock,
    });
    store.set("stale", makeSession("stale", clock));
    store.set("live", makeSession("live", clock));
    clock += 2_000;
    store.set("live", { ...makeSession("live", 0), lastActivityAt: clock });

    expect(store.sweep()).toBe(1);
    expect(store.get("stale")).toBeUndefined();
    expect(store.get("live")).toBeDefined();
  });

  it("messages persist across multiple turns (append + re-set)", () => {
    const store = new InMemorySessionStore({ cleanupIntervalMs: 0 });
    const base = Date.now();
    store.set("s1", makeSession("s1", base));

    // Turn 1 — same flow the voice route performs: get, append, set.
    let session = store.get("s1");
    session!.messages.push({ role: "user", text: "hello", timestamp: base });
    session!.lastActivityAt = base;
    store.set("s1", session!);

    // Turn 2.
    session = store.get("s1");
    session!.messages.push({ role: "assistant", text: "hi there", timestamp: base + 1 });
    session!.lastActivityAt = base + 1;
    store.set("s1", session!);

    const got = store.get("s1");
    expect(got?.messages.map((m) => m.text)).toEqual(["hello", "hi there"]);
    expect(got?.messages.map((m) => m.role)).toEqual(["user", "assistant"]);
    expect(got?.lastActivityAt).toBe(base + 1);
  });
});
