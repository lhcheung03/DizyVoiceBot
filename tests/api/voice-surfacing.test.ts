// tests/api/voice-surfacing.test.ts
//
// Story #22 — integration tests for unprompted surfacing in the voice pipeline.
// Stubs the surfacing reader and asserts the [By the way — ...] note is
// prepended to the Hermes response before TTS synthesizes.

import { randomUUID } from "node:crypto";
import { unlinkSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import express from "express";
import supertest from "supertest";
import { afterAll, describe, expect, it, vi } from "vitest";

import { createVoiceRouter } from "../../apps/server/src/routes/voice.js";
import type { VoiceLogger } from "../../apps/server/src/routes/voice.js";
import { InMemorySessionStore } from "../../apps/server/src/session/in-memory.js";
import { SqliteSessionStore } from "../../apps/server/src/session/sqlite-store.js";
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

interface SurfacingStubs {
  stt: { transcribe: ReturnType<typeof vi.fn> };
  tts: { synthesize: ReturnType<typeof vi.fn> };
  hermes: { chat: ReturnType<typeof vi.fn> };
  session?: InMemorySessionStore;
  surface?: { upcoming: ReturnType<typeof vi.fn> };
  now?: () => number;
}

function makeApp(stubs: SurfacingStubs) {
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
      surface: stubs.surface,
      now: stubs.now,
    }),
  );
  return app;
}

function defaultStubs(): SurfacingStubs {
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
      chat: vi.fn().mockResolvedValue("Ok. Got it."),
    },
  };
}

// Fixed clock: "now" is 2026-08-05T12:00:00 UTC.
const FIXED_NOW = new Date("2026-08-05T12:00:00Z").getTime();

// A commitment due 26 days from the fixed now.
const SURFACE_COMMITMENT = {
  title: "HKID renewal",
  deadline: new Date("2026-08-31T00:00:00Z"),
  status: "pending",
};

// ---------------------------------------------------------------------------
// Tests
// ---------------------------------------------------------------------------

describe("POST /api/voice — surfacing (story #22)", () => {
  it("first call surfaces → reply prefix starts with [By the way —", async () => {
    const now = vi.fn(() => FIXED_NOW);
    const stubs = defaultStubs();
    stubs.session = new InMemorySessionStore({ cleanupIntervalMs: 0, now });
    stubs.surface = {
      upcoming: vi.fn().mockResolvedValue([SURFACE_COMMITMENT]),
    };
    stubs.now = now;

    const app = makeApp(stubs);

    const res = await supertest(app)
      .post("/api/voice")
      .set("X-Session-Id", "surf-1")
      .send({ text: "hello" });

    expect(res.status).toBe(200);
    expect(res.body.success).toBe(true);
    expect(res.body.response).toMatch(/^\[By the way — /);
    expect(res.body.response).toContain("Got it.");

    // TTS must receive the surfaced string.
    const ttsArg = stubs.tts.synthesize.mock.calls[0]?.[0] as string;
    expect(ttsArg).toMatch(/^\[By the way — /);
    expect(ttsArg).toContain("Got it.");
  });

  it("second call same session → no surfacing (already in set)", async () => {
    const now = vi.fn(() => FIXED_NOW);
    const stubs = defaultStubs();
    stubs.session = new InMemorySessionStore({ cleanupIntervalMs: 0, now });
    stubs.surface = {
      upcoming: vi.fn().mockResolvedValue([SURFACE_COMMITMENT]),
    };
    stubs.now = now;

    const app = makeApp(stubs);
    const sid = "surf-2";

    // First call — surfaces.
    const res1 = await supertest(app)
      .post("/api/voice")
      .set("X-Session-Id", sid)
      .send({ text: "hello" });
    expect(res1.status).toBe(200);
    expect(res1.body.response).toMatch(/^\[By the way — /);

    // Second call — should NOT surface.
    const res2 = await supertest(app)
      .post("/api/voice")
      .set("X-Session-Id", sid)
      .send({ text: "what else?" });
    expect(res2.status).toBe(200);
    expect(res2.body.response).not.toMatch(/^\[By the way — /);
    expect(res2.body.response).toContain("Got it.");
  });

  it("new X-Session-Id → surfaces again (different session)", async () => {
    const now = vi.fn(() => FIXED_NOW);
    const stubs = defaultStubs();
    stubs.session = new InMemorySessionStore({ cleanupIntervalMs: 0, now });
    stubs.surface = {
      upcoming: vi.fn().mockResolvedValue([SURFACE_COMMITMENT]),
    };
    stubs.now = now;

    const app = makeApp(stubs);

    const res1 = await supertest(app)
      .post("/api/voice")
      .set("X-Session-Id", "surf-a")
      .send({ text: "hello" });
    expect(res1.status).toBe(200);
    expect(res1.body.response).toMatch(/^\[By the way — /);

    const res2 = await supertest(app)
      .post("/api/voice")
      .set("X-Session-Id", "surf-b")
      .send({ text: "hello" });
    expect(res2.status).toBe(200);
    expect(res2.body.response).toMatch(/^\[By the way — /);
  });

  it("no surface dep → response unchanged, no error", async () => {
    const stubs = defaultStubs();
    const app = makeApp(stubs);

    const res = await supertest(app)
      .post("/api/voice")
      .send({ text: "hello" });

    expect(res.status).toBe(200);
    expect(res.body.success).toBe(true);
    expect(res.body.response).toBe("Ok. Got it.");
  });
});

// ---------------------------------------------------------------------------
// SQLite persistence round-trip
// ---------------------------------------------------------------------------

function uniqueDbPath(prefix = "dvb-surfacing-test"): string {
  return join(tmpdir(), `${prefix}-${randomUUID()}.db`);
}

function cleanupDb(dbPath: string): void {
  for (const suffix of ["", "-wal", "-shm"]) {
    try { unlinkSync(dbPath + suffix); } catch { /* best-effort */ }
  }
}

describe("SqliteSessionStore — surfacing persistence", () => {
  it("surfacedTitles round-trips through SQLite", () => {
    const dbPath = uniqueDbPath();
    const store = new SqliteSessionStore({ dbPath });

    const session: Session = {
      id: "persist-surf",
      messages: [],
      createdAt: FIXED_NOW,
      lastActivityAt: FIXED_NOW,
      surfacedTitles: ["HKID renewal"],
    };

    store.set(session.id, session);

    const got = store.get(session.id);
    expect(got).toBeDefined();
    expect(got!.surfacedTitles).toEqual(["HKID renewal"]);

    // Update with a new title.
    session.surfacedTitles = ["HKID renewal", "Tax filing"];
    store.set(session.id, session);

    const got2 = store.get(session.id);
    expect(got2!.surfacedTitles).toEqual(["HKID renewal", "Tax filing"]);

    store.close();
    cleanupDb(dbPath);
  });

  it("pre-Wave-C session (no surfacedTitles field) → parses as undefined → works", () => {
    const dbPath = uniqueDbPath();
    const store = new SqliteSessionStore({ dbPath });

    const session: Session = {
      id: "legacy",
      messages: [],
      createdAt: FIXED_NOW,
      lastActivityAt: FIXED_NOW,
      // No surfacedTitles.
    };

    store.set(session.id, session);
    const got = store.get(session.id);
    expect(got).toBeDefined();
    expect(got!.surfacedTitles).toBeUndefined();

    store.close();
    cleanupDb(dbPath);
  });
});
