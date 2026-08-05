// tests/regression/hermes-hud-failures.test.ts
//
// M1 GATE — regression suite for the 7 carry-over failure modes from the
// abandoned hermes-hud project (repo/AGENTS.md § Pitfalls + the hermes-hud
// skill). These tests exist so the same problems can NEVER ship in
// DizyVoiceBot.
//
//   1. Python stdout buffering kills TTS/chat calls   → line-buffered JSON-RPC,
//      PYTHONUNBUFFERED=1, no hang
//   2. Deepgram TTS REST-not-SDK                      → raw fetch + Token auth,
//      SDK speak() never called
//   3. FFmpeg webm→wav                                → /api/voice accepts
//      webm/opus, STT receives 16kHz mono PCM
//   4. HTTPS required for browser mic                 → getUserMedia guardrail
//      (runbook; next.config when the frontend ships)
//   5. Next.js dev-server hangs                       → documented restart
//      sequence in PUSH.md
//   6. Port EADDRINUSE                                → kill + sleep 1 before
//      restart
//   7. Restart order                                  → frontend 3000 FIRST,
//      then backend 3001
//
// Every test has a deterministic PASS/FAIL signal — no "may or may not work"
// outcomes. Runtime is dominated by the single python spawn (~1s) and the
// single ffmpeg conversion (~0.2s); the whole file runs in a few seconds.
//
// These are smoke-level integration checks, NOT deep unit tests — the unit
// suites for STT/TTS/Hermes live in tests/services/** and tests/hermes/**.

import { readFileSync, existsSync, readdirSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

import express from "express";
import supertest from "supertest";
import { describe, expect, it, vi } from "vitest";

import { HermesManager } from "../../apps/server/src/hermes/manager.js";
import { convertToSttWav, isSttCompatibleWav } from "../../apps/server/src/routes/voice.helpers.js";
import { createVoiceRouter } from "../../apps/server/src/routes/voice.js";
import { DeepgramTtsService } from "../../src/services/tts/deepgram.ts";

/* ------------------------------------------------------------------ *
 * Helpers
 * ------------------------------------------------------------------ */

const here = path.dirname(fileURLToPath(import.meta.url));
const root = path.join(here, "..", "..");

const WEBM_FIXTURE = path.join(here, "fixtures", "tone.webm");
const BUFFERED_WORKER = path.join(here, "fixtures", "buffered_worker.py");
const TEST_PYTHON =
  process.env.HERMES_TEST_PYTHON ??
  (existsSync("/usr/bin/python3") ? "/usr/bin/python3" : "python3");

const silentLogger: Pick<Console, "error" | "info"> = { info: () => {}, error: () => {} };
const silentTtsLogger = { info: () => {}, warn: () => {}, error: () => {} };
const silentVoiceLogger = { info: () => {}, warn: () => {}, error: () => {} };

function readText(rel: string): string {
  return readFileSync(path.join(root, rel), "utf8");
}

/** Remove // line and /* * / block comments WITHOUT touching strings (so
 *  `https://api.deepgram.com/...` survives). Used for grep-style assertions
 *  against source so the many *warning* comments in tts/deepgram.ts do not
 *  pollute "forbidden token" checks. */
function stripComments(src: string): string {
  let out = "";
  let i = 0;
  let inLine = false;
  let inBlock = false;
  let quote: string | null = null;
  while (i < src.length) {
    const c = src[i] as string;
    const n = src[i + 1] as string | undefined;
    if (inLine) {
      if (c === "\n") {
        inLine = false;
        out += c;
      }
      i += 1;
      continue;
    }
    if (inBlock) {
      if (c === "*" && n === "/") {
        inBlock = false;
        i += 2;
        continue;
      }
      i += 1;
      continue;
    }
    if (quote !== null) {
      out += c;
      if (c === "\\" && n !== undefined) {
        out += n;
        i += 2;
        continue;
      }
      if (c === quote) quote = null;
      i += 1;
      continue;
    }
    if (c === "/" && n === "/") {
      inLine = true;
      i += 2;
      continue;
    }
    if (c === "/" && n === "*") {
      inBlock = true;
      i += 2;
      continue;
    }
    if (c === '"' || c === "'" || c === "`") {
      quote = c;
      out += c;
      i += 1;
      continue;
    }
    out += c;
    i += 1;
  }
  return out;
}

/** Minimal valid RIFF/WAVE 16kHz mono 16-bit PCM buffer (TTS stub output). */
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
  buf.writeUInt16LE(2, 32); // block align
  buf.writeUInt16LE(bitsPerSample, 34);
  buf.write("data", 36, "latin1");
  buf.writeUInt32LE(dataSize, 40);
  return buf;
}

/* ------------------------------------------------------------------ *
 * 1. Python stdout buffering
 * ------------------------------------------------------------------ */

describe("1. Python stdout buffering — line-buffered JSON-RPC, no hang", () => {
  const managerSrc = stripComments(readText("apps/server/src/hermes/manager.ts"));
  const workerSrc = readText("apps/server/src/hermes/worker.py");

  it("manager spawns the worker with PYTHONUNBUFFERED=1 (stdout is a pipe)", () => {
    expect(managerSrc).toContain('PYTHONUNBUFFERED: "1"');
    expect(managerSrc).toMatch(/env:\s*\{\s*\.\.\.process\.env,\s*PYTHONUNBUFFERED:\s*"1"\s*\}/);
  });

  it("stdout framing is line-delimited JSON-RPC via readline — NOT raw stream events", () => {
    expect(managerSrc).toContain("createInterface({ input: stdout");
    expect(managerSrc).toContain('stdoutLines.on("line"');
    // The transport must never frame protocol JSON on raw 'data' events —
    // that is exactly the hermes-hud deadlock (partial lines, backpressure).
    expect(managerSrc).not.toMatch(/stdout\.on\("data"/);
  });

  it("worker writes one JSON-RPC object per line and flushes stdout; stderr holds diagnostics", () => {
    expect(workerSrc).toContain('sys.stdout.write(line + "\\n")');
    expect(workerSrc).toContain("sys.stdout.flush()");
    // AIAgent UI noise is redirected off stdout so it can never corrupt the
    // transport (worker.py wraps AIAgent calls in redirect_stdout(sys.stderr)).
    expect(workerSrc).toContain("redirect_stdout(sys.stderr)");
    // Protocol only on stdout, log() goes to stderr.
    expect(workerSrc).toContain("sys.stderr.write");
  });

  it(
    "no hang when stdout is fully buffered — PYTHONUNBUFFERED forces delivery",
    { timeout: 15_000 },
    async () => {
      // buffered_worker.py NEVER flushes stdout: it depends 100% on the
      // manager's PYTHONUNBUFFERED=1. Without that env var the pong sits in
      // the 4-8KB pipe buffer, the request times out, and this test FAILS.
      const manager = new HermesManager({
        pythonPath: TEST_PYTHON,
        workerPath: BUFFERED_WORKER,
        readyDelayMs: 300,
        requestTimeoutMs: 3_000,
        logger: silentLogger,
      });
      try {
        manager.spawn();
        await manager.waitForReady(5_000);
        const startedAt = Date.now();
        await expect(manager.ping()).resolves.toBe("pong");
        const elapsed = Date.now() - startedAt;
        // Resolved well before the 3s request timeout → no hang.
        expect(elapsed).toBeLessThan(3_000);
      } finally {
        manager.stop();
      }
    },
  );
});

/* ------------------------------------------------------------------ *
 * 2. Deepgram TTS REST-not-SDK
 * ------------------------------------------------------------------ */

describe("2. Deepgram TTS REST-not-SDK (raw fetch + Token, never SDK speak())", () => {
  const ttsDir = path.join(root, "src", "services", "tts");
  const ttsSrc = readdirSync(ttsDir)
    .filter((f) => f.endsWith(".ts") || f.endsWith(".js"))
    .map((f) => readFileSync(path.join(ttsDir, f), "utf8"))
    .join("\n");
  const ttsCode = stripComments(ttsSrc);

  it("grep: TTS tree issues the request via a raw fetch (fetchImpl) against the REST speak endpoint", () => {
    expect(ttsCode).toContain("api.deepgram.com/v1/speak");
    // The request is issued with fetch-family HTTP (fetchImpl), not the SDK.
    expect(ttsCode).toContain("fetchImpl");
    expect(ttsCode).toMatch(/fetchImpl\(\s*url/);
  });

  it("grep: the SDK's speak()/toBuffer()/DeepgramClient are NEVER called in the TTS tree", () => {
    expect(ttsCode).not.toMatch(/@deepgram\/sdk/);
    expect(ttsCode).not.toMatch(/\.speak\(/);
    expect(ttsCode).not.toMatch(/toBuffer\(/);
    expect(ttsCode).not.toMatch(/new DeepgramClient/);
  });

  it("grep: Authorization header is `Token <key>`, NOT Bearer", () => {
    expect(ttsCode).toMatch(/Authorization:\s*`Token \$\{this\.apiKey\}`/);
    expect(ttsCode).not.toMatch(/Bearer/);
  });

  it("runtime: the only HTTP call is a raw fetch to the REST URL with a Token header", async () => {
    const fetchMock = vi.fn().mockResolvedValue(
      new Response(new Uint8Array(makeWav(1)), { status: 200 }),
    );
    const service = new DeepgramTtsService({
      apiKey: "test-key-123",
      fetchImpl: fetchMock as unknown as typeof fetch,
      abortSignalFactory: () => new AbortController().signal,
      logger: silentTtsLogger,
    });

    // Defensive: the REST service surface has no SDK speak() method to call.
    expect((service as unknown as Record<string, unknown>).speak).toBeUndefined();

    const buf = await service.synthesize("hello");

    expect(fetchMock).toHaveBeenCalledTimes(1);
    const [url, init] = fetchMock.mock.calls[0] as [string, RequestInit];
    expect(url).toContain("https://api.deepgram.com/v1/speak");
    expect((init as RequestInit).method).toBe("POST");
    const headers = (init as RequestInit).headers as Record<string, string>;
    expect(headers["Authorization"]).toBe("Token test-key-123");
    expect(headers["Authorization"]).not.toMatch(/^Bearer /);
    expect(buf.length).toBeGreaterThan(0);
  });
});

/* ------------------------------------------------------------------ *
 * 3. FFmpeg webm→wav (16kHz mono PCM for STT)
 * ------------------------------------------------------------------ */

describe("3. FFmpeg webm→wav — /api/voice accepts webm/opus → STT gets 16kHz mono PCM", () => {
  it("fixture tone.webm is a valid webm/opus container (reused, not regenerated)", () => {
    const webm = readFileSync(WEBM_FIXTURE);
    // EBML magic bytes: 0x1A 0x45 0xDF 0xA3
    expect(webm.subarray(0, 4)).toEqual(Buffer.from([0x1a, 0x45, 0xdf, 0xa3]));
    expect(webm.length).toBeGreaterThan(0);
    // spot-check the container advertises itself as webm
    expect(webm.toString("latin1").includes("webm")).toBe(true);
  });

  it("convertToSttWav: ffmpeg converts webm/opus → wav 16kHz mono 16-bit PCM", async () => {
    const webm = readFileSync(WEBM_FIXTURE);
    const out = await convertToSttWav(webm, { sampleRate: 16000, channels: 1 });

    expect(out.subarray(0, 4).toString("latin1")).toBe("RIFF");
    expect(out.subarray(8, 12).toString("latin1")).toBe("WAVE");
    expect(out.readUInt32LE(24)).toBe(16000); // sample rate
    expect(out.readUInt16LE(22)).toBe(1); // mono
    expect(out.readUInt16LE(34)).toBe(16); // 16-bit PCM
    expect(out.length).toBeGreaterThan(44); // has audio data
    // The STT fast-path gate must now accept it as-is (no double conversion).
    expect(isSttCompatibleWav(out)).toBe(true);
  });

  it("/api/voice route: posts webm/opus and STT receives a 16kHz mono PCM wav", async () => {
    const webm = readFileSync(WEBM_FIXTURE);
    const sttSpy = vi.fn().mockResolvedValue({
      text: "tone",
      confidence: 0.9,
      duration: 0.1,
      costEstimateUsd: 0,
      model: "nova-3",
    });

    const app = express();
    app.use(express.json({ limit: "10mb" }));
    app.use(
      "/api/voice",
      createVoiceRouter({
        stt: { transcribe: sttSpy },
        tts: { synthesize: vi.fn().mockResolvedValue(makeWav(1)) },
        hermes: { chat: vi.fn().mockResolvedValue("ok") },
        logger: silentVoiceLogger,
      }),
    );

    const res = await supertest(app)
      .post("/api/voice")
      .send({ audio: webm.toString("base64") });

    expect(res.status).toBe(200);
    expect(res.body.success).toBe(true);
    expect(sttSpy).toHaveBeenCalledTimes(1);

    // The exact bytes handed to STT must be wav 16kHz mono 16-bit PCM.
    const received = sttSpy.mock.calls[0]![0] as Buffer;
    expect(received.subarray(0, 4).toString("latin1")).toBe("RIFF");
    expect(received.subarray(8, 12).toString("latin1")).toBe("WAVE");
    expect(received.readUInt32LE(24)).toBe(16000);
    expect(received.readUInt16LE(22)).toBe(1);
    expect(received.readUInt16LE(34)).toBe(16);
  });
});

/* ------------------------------------------------------------------ *
 * 4. HTTPS required for browser mic
 * ------------------------------------------------------------------ */

describe("4. HTTPS required for browser mic (getUserMedia)", () => {
  it("PUSH.md documents that getUserMedia requires HTTPS (or localhost) and plain HTTP is unsupported", () => {
    const push = readText("PUSH.md");
    expect(push).toMatch(/getUserMedia/);
    expect(push).toMatch(/https/i);
    expect(push).toMatch(/localhost/i);
    // Explicit guardrail: non-localhost plain HTTP must never be blessed.
    expect(push).toMatch(/not supported|never|must not/i);
  });

  it("dev/prod config must not allow plain HTTP for mic APIs", () => {
    const nextConfig = ["next.config.js", "next.config.ts", "next.config.mjs"].find((f) =>
      existsSync(path.join(root, f)),
    );
    if (nextConfig) {
      // Frontend exists: config must enforce HTTPS for non-localhost origins.
      const src = readText(nextConfig);
      expect(src.toLowerCase()).toMatch(/https/);
    } else {
      // Frontend ships later (M3) — the M1 runbook carries the guardrail so
      // it cannot be forgotten when the Next.js app lands.
      const push = readText("PUSH.md");
      expect(push.toLowerCase()).toMatch(/https/);
      expect(push.toLowerCase()).toMatch(/getusermedia/);
      expect(push.toLowerCase()).toMatch(/tunnel/);
    }
  });
});

/* ------------------------------------------------------------------ *
 * 5. Next.js dev-server hangs
 * ------------------------------------------------------------------ */

describe("5. Next.js dev-server hangs — documented restart sequence", () => {
  it("PUSH.md documents the hang symptom + kill-and-restart recovery", () => {
    const push = readText("PUSH.md");
    expect(push).toMatch(/hang/i); // symptom
    expect(push).toContain("3000");
    expect(push).toMatch(/lsof/); // kill by port
    expect(push).toMatch(/npm run dev/); // restart the dev server
  });
});

/* ------------------------------------------------------------------ *
 * 6. Port EADDRINUSE
 * ------------------------------------------------------------------ */

describe("6. Port EADDRINUSE — explicit kill + sleep 1 before restart", () => {
  it("PUSH.md restart commands kill the port and sleep 1s before rebinding", () => {
    const push = readText("PUSH.md");
    expect(push).toMatch(/EADDRINUSE/i);
    expect(push).toMatch(/lsof -ti/); // explicit port kill
    expect(push).toContain("sleep 1"); // grace period before rebind
  });
});

/* ------------------------------------------------------------------ *
 * 7. Restart order — frontend 3000 FIRST, then backend 3001
 * ------------------------------------------------------------------ */

describe("7. Restart order — frontend (3000) FIRST, then backend (3001)", () => {
  it("PUSH.md states the ordering explicitly and places frontend before backend", () => {
    const push = readText("PUSH.md");
    // Canonical statement, e.g. "Restart order — frontend (3000) FIRST, then
    // backend (3001)". FIRST must sit between 3000 and 3001.
    expect(push).toMatch(/3000[^]*FIRST[^]*3001/i);
    // Structural order: the frontend (3000) restart block precedes the
    // backend (3001) restart block in the document.
    const idxFront = push.indexOf("3000");
    const idxBack = push.indexOf("3001");
    expect(idxFront).toBeGreaterThanOrEqual(0);
    expect(idxBack).toBeGreaterThan(idxFront);
  });
});

/* ------------------------------------------------------------------ *
 * Suite membership (acceptance: tests run as part of the standard suite)
 * ------------------------------------------------------------------ */

describe("Suite membership", () => {
  it("vitest config includes tests/**/*.test.ts so this file runs in the standard suite", () => {
    const cfg = readText("vitest.config.ts");
    expect(cfg).toContain("tests/**/*.test.ts");
  });
});
