// tests/session/recall.test.ts
//
// Story #20 — integration tests for cross-session recall. Builds a real
// Express app with createVoiceRouter, wires an InMemorySessionStore + recall
// dep, and asserts the preamble injected (or absent) in Hermes' prompt string.
//
// Uses stubbed STT/TTS/Hermes (no network) via pattern from voice.test.ts.

import express from "express";
import supertest from "supertest";
import { describe, expect, it, vi } from "vitest";

import {
  buildRecallPreamble,
  recallPriorSession,
  relativeDateLabel,
  type RecallPreamble,
} from "../../apps/server/src/session/recall.js";
import { InMemorySessionStore } from "../../apps/server/src/session/in-memory.js";
import type { Session } from "../../apps/server/src/session/types.js";
import { createVoiceRouter } from "../../apps/server/src/routes/voice.js";
import type { VoiceLogger } from "../../apps/server/src/routes/voice.js";

// ---------------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------------

const silentLogger: VoiceLogger = { info: () => {}, warn: () => {}, error: () => {} };

function makeWav(durationSeconds = 1, sampleRate = 16000): Buffer {
  const numChannels = 1;
  const bitsPerSample = 16;
  const byteRate = sampleRate * numChannels * (bitsPerSample / 8);
  const dataSize = Math.round(durationSeconds * byteRate);
  const buf = Buffer.alloc(44 + dataSize);
  buf.write("RIFF", 0, "latin1");
  buf.writeUInt32LE(36 + dataSize, 4);
  buf.write("WAVE", 8, "latin1");
  buf.write("fmt ", 12, "latin1");
  buf.writeUInt32LE(16, 16);
  buf.writeUInt16LE(1, 20);
  buf.writeUInt16LE(numChannels, 22);
  buf.writeUInt32LE(sampleRate, 24);
  buf.writeUInt32LE(byteRate, 28);
  buf.writeUInt16LE(2, 32);
  buf.writeUInt16LE(bitsPerSample, 34);
  buf.write("data", 36, "latin1");
  buf.writeUInt32LE(dataSize, 40);
  return buf;
}

function buildWavBase64(durationSeconds = 1): string {
  return makeWav(durationSeconds).toString("base64");
}

interface RecallStubs {
  stt: { transcribe: ReturnType<typeof vi.fn> };
  tts: { synthesize: ReturnType<typeof vi.fn> };
  hermes: { chat: ReturnType<typeof vi.fn> };
  session: InMemorySessionStore;
  recall?: (sid: string) => RecallPreamble | undefined;
  now?: () => number;
}

function makeApp(stubs: RecallStubs) {
  const app = express();
  app.use(express.json());
  app.use(
    "/api/voice",
    createVoiceRouter({
      stt: stubs.stt,
      tts: stubs.tts,
      hermes: stubs.hermes,
      logger: silentLogger,
      session: stubs.session,
      recall: stubs.recall,
      now: stubs.now,
    }),
  );
  return app;
}

function defaultStubs(): RecallStubs {
  return {
    stt: {
      transcribe: vi.fn().mockResolvedValue({
        text: "hello world",
        confidence: 0.98,
        duration: 1.0,
        costEstimateUsd: 0.000128,
        model: "nova-3",
      }),
    },
    tts: {
      synthesize: vi.fn().mockResolvedValue(makeWav(2)),
    },
    hermes: {
      chat: vi.fn().mockResolvedValue("Hello, human. How can I help?"),
    },
    session: new InMemorySessionStore({ cleanupIntervalMs: 0 }),
  };
}

/** Seed a session directly into the store. */
function seedSession(
  store: InMemorySessionStore,
  id: string,
  lastActivityAt: number,
  messages: Session["messages"],
): void {
  store.set(id, {
    id,
    messages,
    createdAt: lastActivityAt - 60_000,
    lastActivityAt,
  });
}

// ---------------------------------------------------------------------------
// Unit tests — recall primitives
// ---------------------------------------------------------------------------

describe("recall primitives", () => {
  it("relativeDateLabel returns today / yesterday / N days ago", () => {
    const now = 10_000_000_000;
    expect(relativeDateLabel(now, now - 100)).toBe("today");
    expect(relativeDateLabel(now, now - 86_400_000)).toBe("yesterday");
    expect(relativeDateLabel(now, now - 3 * 86_400_000)).toBe("3 days ago");
    expect(relativeDateLabel(now, now - 7 * 86_400_000)).toBe("7 days ago");
  });

  it("buildRecallPreamble returns undefined for empty-message session", () => {
    const session: Session = {
      id: "empty",
      messages: [],
      createdAt: 1000,
      lastActivityAt: 2000,
    };
    expect(buildRecallPreamble(session, { now: () => 3000 })).toBeUndefined();
  });

  it("buildRecallPreamble returns undefined for out-of-window session", () => {
    const now = 10 * 86_400_000; // day 10
    const session: Session = {
      id: "old",
      messages: [{ role: "user", text: "hello", timestamp: 1000 }],
      createdAt: 1000,
      lastActivityAt: 1 * 86_400_000, // day 1 — older than 7 days
    };
    expect(buildRecallPreamble(session, { now: () => now, days: 7 })).toBeUndefined();
  });

  it("buildRecallPreamble builds a preamble with last turn text", () => {
    const now = 5_000_000;
    const session: Session = {
      id: "rec",
      messages: [
        { role: "user", text: "old msg", timestamp: 1_000_000 },
        { role: "assistant", text: "old reply", timestamp: 2_000_000 },
        { role: "user", text: "remember I like BTC", timestamp: 3_000_000 },
      ],
      createdAt: 1_000_000,
      lastActivityAt: 3_000_000,
    };
    const preamble = buildRecallPreamble(session, {
      now: () => now,
      days: 7,
    });
    expect(preamble).toBeDefined();
    expect(preamble).toContain("[system: prior session from");
    expect(preamble).toContain("BTC");
    expect(preamble!.length).toBeLessThanOrEqual(200);
  });

  it("buildRecallPreamble truncates long last turns to 200 char cap", () => {
    const now = 5_000_000;
    const longText = "x".repeat(500);
    const session: Session = {
      id: "long",
      messages: [{ role: "user", text: longText, timestamp: 3_000_000 }],
      createdAt: 1_000_000,
      lastActivityAt: 3_000_000,
    };
    const preamble = buildRecallPreamble(session, { now: () => now });
    expect(preamble).toBeDefined();
    expect(preamble!.length).toBeLessThanOrEqual(200);
    expect(preamble).toContain("[system:");
    expect(preamble).toContain("x".repeat(50));
  });

  it("recallPriorSession picks the most recent prior session", () => {
    const nowReal = Date.now();
    const store = new InMemorySessionStore({ cleanupIntervalMs: 0 });
    seedSession(store, "older", nowReal - 2000, [
      { role: "user", text: "I am old", timestamp: nowReal - 2000 },
    ]);
    seedSession(store, "newer", nowReal - 1000, [
      { role: "user", text: "I am newer and like ETH", timestamp: nowReal - 1000 },
    ]);
    // Session C: the current session — must not be selected.
    store.set("current", {
      id: "current",
      messages: [{ role: "user", text: "hi", timestamp: nowReal }],
      createdAt: nowReal,
      lastActivityAt: nowReal,
    });

    const preamble = recallPriorSession(store, "current", {
      now: () => nowReal + 1,
      days: 7,
    });
    expect(preamble).toBeDefined();
    expect(preamble).toContain("ETH");
    expect(preamble).not.toContain("I am old");
  });
});

// ---------------------------------------------------------------------------
// Integration tests — voice route + recall
// ---------------------------------------------------------------------------

describe("POST /api/voice — cross-session recall (story #20)", () => {
  it("1. first session with no prior → NO preamble in Hermes prompt", async () => {
    const stubs = defaultStubs();
    stubs.recall = (sid) => recallPriorSession(stubs.session, sid, {
      now: () => Date.now(),
      days: 7,
    });
    const app = makeApp(stubs);

    const res = await supertest(app)
      .post("/api/voice")
      .set("X-Session-Id", "first-ever")
      .send({ text: "hello" });

    expect(res.status).toBe(200);
    const prompt = stubs.hermes.chat.mock.calls[0]?.[0] as string;
    expect(prompt).not.toContain("[system:");
  });

  it("2. prior session → recall preamble injected into Hermes prompt", async () => {
    const store = new InMemorySessionStore({ cleanupIntervalMs: 0 });

    // --- create session A (5 turns) ---
    const stubsA = {
      ...defaultStubs(),
      session: store,
    } as RecallStubs;
    const app = makeApp(stubsA);

    const turns = [
      "hello",
      "my name is ivan",
      "I work from home",
      "my favorite color is blue",
      "remember I like BTC",
    ];

    let lastRes: supertest.Response | undefined;
    for (let i = 0; i < turns.length; i++) {
      const headers: Record<string, string> = i === 0
        ? { "X-Session-Id": "session-a" }
        : { "X-Session-Id": (lastRes?.headers?.["x-session-id"] as string) ?? "session-a" };
      lastRes = await supertest(app)
        .post("/api/voice")
        .set(headers)
        .send({ text: turns[i] });
      expect(lastRes.status).toBe(200);
    }

    // --- create session B (new) with recall wired ---
    const stubsB = {
      ...defaultStubs(),
      session: store,
      recall: (sid: string) => recallPriorSession(store, sid, {
        now: () => Date.now(),
        days: 7,
      }),
    };
    const appB = makeApp(stubsB);

    const resB = await supertest(appB)
      .post("/api/voice")
      .set("X-Session-Id", "session-b")
      .send({ text: "what did I tell you?" });

    expect(resB.status).toBe(200);

    const bPrompt = stubsB.hermes.chat.mock.calls[0]?.[0] as string;
    // Should contain exactly one [system: preamble.
    const matches = bPrompt.match(/\[system:/g);
    expect(matches?.length ?? 0).toBe(1);
    // The preamble references the prior session's last turn — which is the
    // assistant response appended by the voice route after the user's "BTC"
    // turn.
    expect(bPrompt).toContain("How can I help?");
    // Preamble should appear before "Prior conversation" and "User:".
    expect(bPrompt.indexOf("[system:")).toBeLessThan(bPrompt.indexOf("what did I tell you?"));
    // Should start with "[system:" (preamble before all user/assistant content).
    expect(bPrompt.startsWith("[system:")).toBe(true);
  });

  it("3. prior session outside recall window → NO preamble", async () => {
    // Use a store with TTL disabled so the 8-day-old session isn't evicted
    // by InMemorySessionStore before recall gets to see it.
    const store = new InMemorySessionStore({
      cleanupIntervalMs: 0,
      idleTtlMs: 1_000_000_000,
      maxAgeMs: 1_000_000_000,
    });
    const ancient = Date.now() - 8 * 86_400_000; // 8 days ago

    seedSession(store, "ancient-session", ancient, [
      { role: "user", text: "remember I like BTC", timestamp: ancient },
    ]);

    const stubs = {
      ...defaultStubs(),
      session: store,
      recall: (sid: string) => recallPriorSession(store, sid, {
        now: () => Date.now(),
        days: 7,
      }),
    };
    const app = makeApp(stubs);

    const res = await supertest(app)
      .post("/api/voice")
      .set("X-Session-Id", "new-session")
      .send({ text: "what did I say?" });

    expect(res.status).toBe(200);
    const prompt = stubs.hermes.chat.mock.calls[0]?.[0] as string;
    expect(prompt).not.toContain("[system:");
  });

  it("4. same-session path (existing id) → NO recall preamble", async () => {
    const store = new InMemorySessionStore({ cleanupIntervalMs: 0 });
    const stubs = {
      ...defaultStubs(),
      session: store,
      recall: (sid: string) => recallPriorSession(store, sid, {
        now: () => Date.now(),
        days: 7,
      }),
    };
    const app = makeApp(stubs);

    // Turn 1 — creates session.
    const res1 = await supertest(app)
      .post("/api/voice")
      .set("X-Session-Id", "same-sesh")
      .send({ text: "turn one" });
    expect(res1.status).toBe(200);
    const prompt1 = stubs.hermes.chat.mock.calls[0]?.[0] as string;
    // Turn 1 has no prior, so no preamble expected (normal).
    expect(prompt1).not.toContain("[system:");

    // Turn 2 — same session, should have prior conversation but NO recall preamble.
    const res2 = await supertest(app)
      .post("/api/voice")
      .set("X-Session-Id", res1.headers["x-session-id"] as string)
      .send({ text: "turn two" });
    expect(res2.status).toBe(200);
    const prompt2 = stubs.hermes.chat.mock.calls[1]?.[0] as string;
    // Should contain prior conversation ("turn one") but NO system preamble.
    expect(prompt2).toContain("turn one");
    expect(prompt2).not.toContain("[system:");
  });

  it("5. long prior session last turn > 200 chars → truncated to ≤ 200", async () => {
    const store = new InMemorySessionStore({ cleanupIntervalMs: 0 });
    const longText = "I think ".repeat(50); // ~450 chars

    seedSession(store, "long-session", Date.now() - 1000, [
      { role: "user", text: longText, timestamp: Date.now() - 1000 },
    ]);

    const stubs = {
      ...defaultStubs(),
      session: store,
      recall: (sid: string) => recallPriorSession(store, sid, {
        now: () => Date.now(),
        days: 7,
      }),
    };
    const app = makeApp(stubs);

    const res = await supertest(app)
      .post("/api/voice")
      .set("X-Session-Id", "fresh-session")
      .send({ text: "hello" });

    expect(res.status).toBe(200);
    const prompt = stubs.hermes.chat.mock.calls[0]?.[0] as string;
    expect(prompt).toContain("[system:");
    // The FULL preamble (from start to the closing bracket) should be ≤ 200.
    const preambleEnd = prompt.indexOf("]\n\n");
    const fullPreamble = preambleEnd > 0 ? prompt.slice(0, preambleEnd + 1) : prompt;
    expect(fullPreamble.length).toBeLessThanOrEqual(200);
  });

  it("6. user-facing response never leaks the preamble", async () => {
    const store = new InMemorySessionStore({ cleanupIntervalMs: 0 });

    // Create session A with a distinctive message.
    seedSession(store, "priv-session-a", Date.now() - 1000, [
      { role: "user", text: "remember I like BTC", timestamp: Date.now() - 1000 },
    ]);

    const stubs = {
      ...defaultStubs(),
      session: store,
      recall: (sid: string) => recallPriorSession(store, sid, {
        now: () => Date.now(),
        days: 7,
      }),
    };
    const app = makeApp(stubs);

    const res = await supertest(app)
      .post("/api/voice")
      .set("X-Session-Id", "priv-session-b")
      .send({ text: "hello" });

    expect(res.status).toBe(200);
    // The response body is the TTS text — it must not contain the system preamble.
    const responseText: string = res.body.response as string;
    expect(responseText).not.toContain("[system:");
    expect(responseText).not.toContain("prior session from");
  });

  it("X-Session-Id absent → no recall (existing M1 behavior)", async () => {
    const store = new InMemorySessionStore({ cleanupIntervalMs: 0 });
    seedSession(store, "old-session", Date.now() - 1000, [
      { role: "user", text: "secret", timestamp: Date.now() - 1000 },
    ]);

    const stubs = {
      ...defaultStubs(),
      session: store,
      recall: (sid: string) => recallPriorSession(store, sid, {
        now: () => Date.now(),
        days: 7,
      }),
    };
    const app = makeApp(stubs);

    const res = await supertest(app)
      .post("/api/voice")
      .send({ text: "hello" }); // No X-Session-Id header.

    expect(res.status).toBe(200);
    const prompt = stubs.hermes.chat.mock.calls[0]?.[0] as string;
    expect(prompt).not.toContain("[system:");
  });
});
