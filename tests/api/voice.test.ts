// tests/api/voice.test.ts
//
// Integration tests for POST /api/voice (story #11). STT, TTS and Hermes are
// stubbed — no network, no ffmpeg. Focus: request validation, pipeline wiring,
// error contract, response shape.

import express from "express";
import supertest from "supertest";
import { describe, expect, it, vi } from "vitest";

import { createVoiceRouter } from "../../apps/server/src/routes/voice.js";
import type { VoiceLogger } from "../../apps/server/src/routes/voice.js";

const silentLogger: VoiceLogger = { info: () => {}, warn: () => {}, error: () => {} };

/** Build a minimal valid RIFF/WAVE 16kHz mono 16-bit PCM buffer. */
function makeWav(durationSeconds: number, sampleRate = 16000): Buffer {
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
  buf.writeUInt16LE(1, 20); // PCM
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

function parseWav(audioBase64: string): { sampleRate: number; channels: number; bits: number } {
  const buf = Buffer.from(audioBase64, "base64");
  expect(buf.subarray(0, 4).toString("latin1")).toBe("RIFF");
  expect(buf.subarray(8, 12).toString("latin1")).toBe("WAVE");
  return {
    sampleRate: buf.readUInt32LE(24),
    channels: buf.readUInt16LE(22),
    bits: buf.readUInt16LE(34),
  };
}

interface Stubs {
  stt: {
    transcribe: ReturnType<typeof vi.fn>;
  };
  tts: {
    synthesize: ReturnType<typeof vi.fn>;
  };
  hermes: {
    chat: ReturnType<typeof vi.fn>;
  };
  convertToWav?: (buf: Buffer) => Promise<Buffer>;
}

function makeApp(stubs: Stubs) {
  const app = express();
  app.use(express.json());
  app.use(
    "/api/voice",
    createVoiceRouter({
      stt: stubs.stt,
      tts: stubs.tts,
      hermes: stubs.hermes,
      logger: silentLogger,
      convertToWav: stubs.convertToWav,
    }),
  );
  return app;
}

function defaultStubs(): Stubs {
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
  };
}

describe("POST /api/voice", () => {
  it("voice path: audio base64 → valid wav audio, text matches transcript, response non-empty", async () => {
    const stubs = defaultStubs();
    const app = makeApp(stubs);

    const res = await supertest(app)
      .post("/api/voice")
      .send({ audio: buildWavBase64() });

    expect(res.status).toBe(200);
    expect(res.body.success).toBe(true);
    expect(res.body.text).toBe("hello world");
    expect(res.body.response).toBe("Hello, human. How can I help?");
    expect(typeof res.body.audio).toBe("string");
    const wav = parseWav(res.body.audio);
    expect(wav.sampleRate).toBe(16000);
    expect(wav.channels).toBe(1);
    expect(wav.bits).toBe(16);
    expect(stubs.stt.transcribe).toHaveBeenCalledTimes(1);
    expect(stubs.tts.synthesize).toHaveBeenCalledWith("Hello, human. How can I help?");
  });

  it("voice path: non-wav input is routed through the ffmpeg converter", async () => {
    const convertToWav = vi.fn().mockResolvedValue(makeWav(1));
    const stubs = defaultStubs();
    stubs.convertToWav = convertToWav;
    const app = makeApp(stubs);

    const res = await supertest(app)
      .post("/api/voice")
      .send({ audio: Buffer.from("this is definitely not wav").toString("base64") });

    expect(res.status).toBe(200);
    expect(convertToWav).toHaveBeenCalledTimes(1);
  });

  it("text path: skips STT, still returns audio wav + hermes response", async () => {
    const stubs = defaultStubs();
    const app = makeApp(stubs);

    const res = await supertest(app).post("/api/voice").send({ text: "hello" });

    expect(res.status).toBe(200);
    expect(res.body.success).toBe(true);
    expect(res.body.text).toBe("hello");
    expect(res.body.response).toBe("Hello, human. How can I help?");
    expect(stubs.stt.transcribe).not.toHaveBeenCalled();
    parseWav(res.body.audio);
    expect(stubs.tts.synthesize).toHaveBeenCalledTimes(1);
  });

  it("empty body → 400", async () => {
    const app = makeApp(defaultStubs());
    const res = await supertest(app).post("/api/voice").send({});
    expect(res.status).toBe(400);
    expect(res.body.success).toBe(false);
    expect(res.body.error).toMatch(/audio|text/);
  });

  it("both audio and text present → 400", async () => {
    const app = makeApp(defaultStubs());
    const res = await supertest(app)
      .post("/api/voice")
      .send({ audio: buildWavBase64(), text: "hello" });
    expect(res.status).toBe(400);
    expect(res.body.success).toBe(false);
    expect(res.body.error).toMatch(/not both/);
  });

  it("invalid base64 → 400 with clear error", async () => {
    const app = makeApp(defaultStubs());
    const res = await supertest(app)
      .post("/api/voice")
      .send({ audio: "@@@@not-base64@@@@not-a-real-string" });
    expect(res.status).toBe(400);
    expect(res.body.success).toBe(false);
    expect(res.body.error).toMatch(/base64|audio/i);
  });

  it("empty audio string → 400 (treated as missing input)", async () => {
    const app = makeApp(defaultStubs());
    const res = await supertest(app).post("/api/voice").send({ audio: "" });
    expect(res.status).toBe(400);
  });

  it("empty text → 400 (treated as missing input)", async () => {
    const app = makeApp(defaultStubs());
    const res = await supertest(app).post("/api/voice").send({ text: "   " });
    expect(res.status).toBe(400);
  });

  it("STT returns empty transcript → 400 'no speech detected'", async () => {
    const stubs = defaultStubs();
    stubs.stt.transcribe.mockResolvedValue({
      text: "   ",
      confidence: 0,
      duration: 1.0,
      costEstimateUsd: 0,
      model: "nova-3",
    });
    const app = makeApp(stubs);
    const res = await supertest(app).post("/api/voice").send({ audio: buildWavBase64() });
    expect(res.status).toBe(400);
    expect(res.body.error).toMatch(/speech/i);
  });

  it("STT failure → 502 with clear error", async () => {
    const stubs = defaultStubs();
    stubs.stt.transcribe.mockRejectedValue(new Error("Deepgram 500: upstream exploded"));
    const app = makeApp(stubs);
    const res = await supertest(app).post("/api/voice").send({ audio: buildWavBase64() });
    expect(res.status).toBe(502);
    expect(res.body.success).toBe(false);
    expect(res.body.error).toMatch(/STT failed/);
  });

  it("Hermes worker down → 200 with degraded (fallback) response", async () => {
    // The manager's fallback path is inside deps.hermes.chat — it resolves with
    // a degraded response instead of rejecting (slow but works).
    const stubs = defaultStubs();
    stubs.hermes.chat.mockResolvedValue(
      "[degraded] worker unavailable — fallback CLI response",
    );
    const app = makeApp(stubs);
    const res = await supertest(app).post("/api/voice").send({ text: "hello" });
    expect(res.status).toBe(200);
    expect(res.body.success).toBe(true);
    expect(res.body.response).toMatch(/degraded/);
    parseWav(res.body.audio);
  });

  it("Hermes worker crash (no fallback) → 500", async () => {
    const stubs = defaultStubs();
    stubs.hermes.chat.mockRejectedValue(new Error("worker exited code=1"));
    const app = makeApp(stubs);
    const res = await supertest(app).post("/api/voice").send({ text: "hello" });
    expect(res.status).toBe(500);
    expect(res.body.success).toBe(false);
    expect(res.body.error).toMatch(/Hermes failed/);
  });

  it("TTS failure → 502 with clear error", async () => {
    const stubs = defaultStubs();
    stubs.tts.synthesize.mockRejectedValue(new Error("Deepgram TTS 429 rate limited"));
    const app = makeApp(stubs);
    const res = await supertest(app).post("/api/voice").send({ text: "hello" });
    expect(res.status).toBe(502);
    expect(res.body.success).toBe(false);
    expect(res.body.error).toMatch(/TTS failed/);
  });

  it("ffmpeg conversion failure → 500", async () => {
    const stubs = defaultStubs();
    stubs.convertToWav = async () => {
      throw new Error("ffmpeg: no such file");
    };
    const app = makeApp(stubs);
    const res = await supertest(app)
      .post("/api/voice")
      .send({ audio: Buffer.from("webm-bytes-not-wav").toString("base64") });
    expect(res.status).toBe(500);
    expect(res.body.success).toBe(false);
  });
});
