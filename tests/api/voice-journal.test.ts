// tests/api/voice-journal.test.ts
//
// Story #21 — integration tests for journal context injection into
// the voice pipeline. Builds Express apps with stubbed services and
// asserts the [system: journal: ...] preamble is injected (or not)
// based on trigger patterns.

import express from "express";
import supertest from "supertest";
import { describe, expect, it, vi } from "vitest";

import { createVoiceRouter } from "../../apps/server/src/routes/voice.js";
import type { VoiceLogger } from "../../apps/server/src/routes/voice.js";
import { InMemorySessionStore } from "../../apps/server/src/session/in-memory.js";
import { recallPriorSession } from "../../apps/server/src/session/recall.js";
import type { RecallPreamble } from "../../apps/server/src/session/recall.js";
import type { Session } from "../../apps/server/src/session/types.js";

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

interface JournalStubs {
  stt: { transcribe: ReturnType<typeof vi.fn> };
  tts: { synthesize: ReturnType<typeof vi.fn> };
  hermes: { chat: ReturnType<typeof vi.fn> };
  session?: InMemorySessionStore;
  recall?: (sid: string) => RecallPreamble | undefined;
  journal?: { summary: ReturnType<typeof vi.fn> };
  now?: () => number;
}

function makeApp(stubs: JournalStubs) {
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
      journal: stubs.journal,
      now: stubs.now,
    }),
  );
  return app;
}

function defaultStubs(): JournalStubs {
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
      chat: vi.fn().mockResolvedValue("Ok."),
    },
    journal: {
      summary: vi.fn(),
    },
  };
}

/**
 * Helper to compute yesterday's date string (YYYY-MM-DD) at test time,
 * matching the formatting used in resolveJournalDate.
 */
function yesterdayStr(): string {
  const d = new Date();
  d.setDate(d.getDate() - 1);
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
}

// ---------------------------------------------------------------------------
// Tests
// ---------------------------------------------------------------------------

describe("POST /api/voice — journal context injection (story #21)", () => {
  it("journal trigger folds [system: journal:] alongside the recall preamble", async () => {
    const now = Date.now();
    const store = new InMemorySessionStore({ cleanupIntervalMs: 0 });
    // Seed a prior session so recall fires — use recent timestamp so the
    // store's default Date.now clock doesn't evict it.
    store.set("prior-1", {
      id: "prior-1",
      messages: [{ role: "user", text: "goodbye from before", timestamp: now - 1000 }],
      createdAt: now - 2000,
      lastActivityAt: now - 1000,
    });

    const stubs = defaultStubs();
    stubs.session = store;
    stubs.recall = (sid) => recallPriorSession(store, sid, {
      days: 7,
      now: () => now,
    });
    stubs.journal!.summary = vi.fn().mockResolvedValue("today: knowledge graph work");

    const app = makeApp(stubs);

    const res = await supertest(app)
      .post("/api/voice")
      .set("X-Session-Id", "new-1")
      .send({ text: "what did we talk about today?" });

    expect(res.status).toBe(200);

    const prompt = stubs.hermes.chat.mock.calls[0]?.[0] as string;
    expect(prompt).toContain("[system: prior session from");
    expect(prompt).toContain("[system: journal: today: knowledge graph work");
    expect(stubs.journal!.summary).toHaveBeenCalledWith("today");
  });

  it("non-journal query does not inject journal context", async () => {
    const stubs = defaultStubs();
    stubs.journal!.summary = vi.fn().mockResolvedValue("should not appear");

    const app = makeApp(stubs);

    const res = await supertest(app)
      .post("/api/voice")
      .send({ text: "what's the weather" });

    expect(res.status).toBe(200);

    const prompt = stubs.hermes.chat.mock.calls[0]?.[0] as string;
    expect(prompt).not.toContain("[system: journal:");
    expect(stubs.journal!.summary).not.toHaveBeenCalled();
  });

  it("journal trigger with empty summary → no prefix", async () => {
    const stubs = defaultStubs();
    stubs.journal!.summary = vi.fn().mockResolvedValue("");

    const app = makeApp(stubs);

    const res = await supertest(app)
      .post("/api/voice")
      .send({ text: "what did we talk about today?" });

    expect(res.status).toBe(200);

    const prompt = stubs.hermes.chat.mock.calls[0]?.[0] as string;
    expect(prompt).not.toContain("[system: journal:");
  });

  it('"summarize yesterday" maps to yesterday\'s date', async () => {
    const stubs = defaultStubs();
    stubs.journal!.summary = vi.fn().mockResolvedValue("stub");

    const app = makeApp(stubs);

    const yesterday = yesterdayStr();
    const res = await supertest(app)
      .post("/api/voice")
      .send({ text: "summarize yesterday please" });

    expect(res.status).toBe(200);

    expect(stubs.journal!.summary).toHaveBeenCalledTimes(1);
    const calledWith = stubs.journal!.summary.mock.calls[0]?.[0] as string;
    // Should be a YYYY-MM-DD string equal to yesterday.
    expect(calledWith).toMatch(/^\d{4}-\d{2}-\d{2}$/);
    expect(calledWith).toBe(yesterday);

    const prompt = stubs.hermes.chat.mock.calls[0]?.[0] as string;
    expect(prompt).toContain("[system: journal: stub]");
  });

  it("last-7-days trigger maps to the enum", async () => {
    const stubs = defaultStubs();
    stubs.journal!.summary = vi.fn().mockResolvedValue("last week summary");

    const app = makeApp(stubs);

    const res = await supertest(app)
      .post("/api/voice")
      .send({ text: "what's in the journal for the last-7-days" });

    expect(res.status).toBe(200);

    expect(stubs.journal!.summary).toHaveBeenCalledWith("last-7-days");
    const prompt = stubs.hermes.chat.mock.calls[0]?.[0] as string;
    expect(prompt).toContain("[system: journal:");
  });

  it("trigger is case-insensitive", async () => {
    const stubs = defaultStubs();
    stubs.journal!.summary = vi.fn().mockResolvedValue("case test");

    const app = makeApp(stubs);

    const res = await supertest(app)
      .post("/api/voice")
      .send({ text: "WHAT DID WE TALK ABOUT TODAY" });

    expect(res.status).toBe(200);

    const prompt = stubs.hermes.chat.mock.calls[0]?.[0] as string;
    expect(prompt).toContain("[system: journal:");
  });

  it("audio path also injects journal on trigger", async () => {
    const stubs = defaultStubs();
    stubs.stt.transcribe = vi.fn().mockResolvedValue({
      text: "what did we talk about today?",
      confidence: 0.98,
      duration: 1.0,
      costEstimateUsd: 0.000128,
      model: "nova-3",
    });
    stubs.journal!.summary = vi.fn().mockResolvedValue("audio trigger test");

    const app = makeApp(stubs);

    const res = await supertest(app)
      .post("/api/voice")
      .send({ audio: buildWavBase64() });

    expect(res.status).toBe(200);

    const prompt = stubs.hermes.chat.mock.calls[0]?.[0] as string;
    expect(prompt).toContain("[system: journal:");
  });

  it("no journal dep → trigger query still succeeds without injection", async () => {
    const stubs = defaultStubs();
    delete stubs.journal; // No journal dep.

    const app = makeApp(stubs);

    const res = await supertest(app)
      .post("/api/voice")
      .send({ text: "what did we talk about today?" });

    expect(res.status).toBe(200);

    const prompt = stubs.hermes.chat.mock.calls[0]?.[0] as string;
    expect(prompt).not.toContain("[system: journal:");
  });
});
