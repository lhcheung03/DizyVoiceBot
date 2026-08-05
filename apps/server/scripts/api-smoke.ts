#!/usr/bin/env tsx
// apps/server/scripts/api-smoke.ts
//
// End-to-end smoke test for POST /api/voice (story #11).
//
// Boots a real Express app with REAL STT/TTS/Hermes deps (Deepgram + hermes
// worker), then:
//   1. POST { text: "hello" }       → assert response shape + total < 4s
//   2. POST { audio: <fixture> }    → assert STT transcript matches fixture
//
// Usage:
//   DEEPGRAM_API_KEY=<key> npm run smoke:api
//
// Requires: ffmpeg on PATH (for non-wav inputs), and the hermes worker
// python venv at ~/.hermes/hermes-agent/venv/bin/python3. If the worker is
// unavailable the manager falls back to the CLI (slow but works — degraded
// path is still exercised, just not asserted for latency).

import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

import express from "express";

import { createSttService } from "../../../src/services/stt/index.js";
import { createDeepgramTtsService } from "../../../src/services/tts/deepgram.js";
import { HermesManager } from "../src/hermes/manager.js";
import { createSessionStore } from "../src/session/store.js";
import { DEFAULT_RECALL_DAYS, recallPriorSession } from "../src/session/recall.js";
import { createVaultJournalReader } from "../src/journal/index.js";
import { createVaultCommitmentsReader } from "../src/surfacing/index.js";
import { createVoiceRouter } from "../src/routes/voice.js";

const here = dirname(fileURLToPath(import.meta.url));
const FIXTURE_PATH = join(here, "..", "fixtures", "smoke.wav");
const LATENCY_BUDGET_MS = 4_000;
const AUDIO_BUDGET_SOFT_MS = 5_000;
const STRICT = process.env.STRICT_LATENCY === "1";
const AUDIO_BUDGET_MS = STRICT ? LATENCY_BUDGET_MS : AUDIO_BUDGET_SOFT_MS;
const TEXT_INPUT = "hello";
const EXPECTED_FIXTURE_TEXT = "hello";
const PORT = 3311;
function fail(message: string): never {
  console.error(`SMOKE FAIL: ${message}`);
  process.exit(1);
}

function parseWavHeader(audioBase64: string): void {
  const buf = Buffer.from(audioBase64, "base64");
  if (buf.subarray(0, 4).toString("latin1") !== "RIFF") fail("audio is not a WAV (no RIFF header)");
  if (buf.subarray(8, 12).toString("latin1") !== "WAVE") fail("audio is not a WAV (no WAVE marker)");
  const sampleRate = buf.readUInt32LE(24);
  const channels = buf.readUInt16LE(22);
  const bits = buf.readUInt16LE(34);
  console.log(`  wav: ${sampleRate}Hz / ${channels}ch / ${bits}bit PCM (${buf.length} bytes)`);
}

async function main(): Promise<void> {
  const apiKey = process.env.DEEPGRAM_API_KEY;
  if (!apiKey) {
    fail("DEEPGRAM_API_KEY is not set. Run with: DEEPGRAM_API_KEY=<key> npm run smoke:api");
  }

  console.log("[api-smoke] booting real pipeline: Deepgram STT + Hermes worker + Deepgram TTS");

  const stt = createSttService({ apiKey });
  const tts = createDeepgramTtsService({ apiKey });
  const hermes = new HermesManager();
  hermes.spawn();

  // Give the persistent worker time to import AIAgent (ready ~3s after spawn).
  // If it never comes up, the manager's CLI fallback still serves requests —
  // just slower, so latency is not asserted in that case.
  await hermes.waitForReady(5_000).catch((err: unknown) => {
    console.log(`[api-smoke] worker not ready (${(err as Error).message}); exercising degraded fallback path`);
  });

  // Optional model override (e.g. SMOKE_HERMES_MODEL=deepseek-v4-pro) for
  // environments where the default MiniMax model quota is exhausted.
  const chatParams: { provider?: string; model?: string } = {};
  if (process.env.SMOKE_HERMES_PROVIDER) chatParams.provider = process.env.SMOKE_HERMES_PROVIDER;
  if (process.env.SMOKE_HERMES_MODEL) chatParams.model = process.env.SMOKE_HERMES_MODEL;

  const session = createSessionStore();

  const recallDays = (() => {
    const v = Number(process.env.CROSS_SESSION_RECALL_DAYS);
    return Number.isFinite(v) && v > 0 ? v : DEFAULT_RECALL_DAYS;
  })();

  const app = express();
  app.use(express.json({ limit: "25mb" }));
  app.use(
    "/api/voice",
    createVoiceRouter({
      stt,
      tts,
      hermes: {
        chat: (message: string) => hermes.chat(message, chatParams),
      },
      // Stories #12 + #19: disk-backed session store (SQLite default).
      session,
      latencyBudgetMs: LATENCY_BUDGET_MS,
      // Story #20: cross-session recall (7-day window, most-recent prior).
      recall: (sid: string) => recallPriorSession(session, sid, { days: recallDays }),
      // Story #21: vault journal reader (real vault default).
      journal: createVaultJournalReader(),
      // Story #22: unprompted surfacing of upcoming commitments.
      surface: createVaultCommitmentsReader(),
    }),
  );

  const server = app.listen(PORT);
  const baseUrl = `http://127.0.0.1:${PORT}/api/voice`;
  try {
    // ---- warm-up (unasserted) ------------------------------------------------
    // The hermes worker lazily initializes its AIAgent on the FIRST chat call
    // (~6s cold-start, story #10 behavior). Fire one request so the steady-state
    // latency asserted below reflects a warm pipeline, not a cold worker.
    console.log("[api-smoke] warm-up round (lazy AIAgent init, unasserted)…");
    await fetch(baseUrl, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ text: "warmup" }),
    }).catch(() => {});

    // ---- text path ---------------------------------------------------------
    console.log(`\n[api-smoke] text path: POST { text: "${TEXT_INPUT}" }`);
    const textStartedAt = performance.now();
    const textRes = await fetch(baseUrl, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ text: TEXT_INPUT }),
    });
    const textTotalMs = performance.now() - textStartedAt;
    const textBody = (await textRes.json()) as {
      success?: boolean;
      text?: string;
      response?: string;
      audio?: string;
      error?: string;
    };

    if (!textRes.ok) fail(`text path returned ${textRes.status}: ${textBody.error ?? "?"}`);
    if (textBody.success !== true) fail("text path success !== true");
    if (textBody.text !== TEXT_INPUT) fail(`text echoed wrong: "${textBody.text}"`);
    if (!textBody.response || textBody.response.trim().length === 0) fail("hermes response empty");
    if (!textBody.audio) fail("text path missing audio field");
    console.log(`  response: "${textBody.response.slice(0, 80)}${textBody.response.length > 80 ? "…" : ""}"`);
    parseWavHeader(textBody.audio);
    console.log(`  total: ${Math.round(textTotalMs)}ms (budget < ${LATENCY_BUDGET_MS}ms)`);
    if (textTotalMs >= LATENCY_BUDGET_MS) {
      fail(`text path took ${Math.round(textTotalMs)}ms — exceeded ${LATENCY_BUDGET_MS}ms budget`);
    }

    // ---- audio path --------------------------------------------------------
    console.log(`\n[api-smoke] audio path: POST fixture ${FIXTURE_PATH}`);
    let fixture: Buffer;
    try {
      fixture = readFileSync(FIXTURE_PATH);
    } catch (err) {
      fail(`cannot read fixture: ${(err as Error).message}`);
    }

    const audioStartedAt = performance.now();
    const audioRes = await fetch(baseUrl, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ audio: fixture.toString("base64") }),
    });
    const audioTotalMs = performance.now() - audioStartedAt;
    const audioBody = (await audioRes.json()) as {
      success?: boolean;
      text?: string;
      response?: string;
      audio?: string;
      error?: string;
    };

    if (!audioRes.ok) fail(`audio path returned ${audioRes.status}: ${audioBody.error ?? "?"}`);
    if (audioBody.success !== true) fail("audio path success !== true");
    const lower = (audioBody.text ?? "").toLowerCase();
    if (!lower.includes(EXPECTED_FIXTURE_TEXT)) {
      fail(`STT transcript "${audioBody.text}" does not contain expected "${EXPECTED_FIXTURE_TEXT}"`);
    }
    if (!audioBody.response || audioBody.response.trim().length === 0) fail("audio path hermes response empty");
    if (!audioBody.audio) fail("audio path missing audio field");
    console.log(`  transcript: "${audioBody.text}"`);
    console.log(`  response: "${audioBody.response.slice(0, 80)}${audioBody.response.length > 80 ? "…" : ""}"`);
    parseWavHeader(audioBody.audio);
    console.log(`  total: ${Math.round(audioTotalMs)}ms (budget < ${AUDIO_BUDGET_MS}ms)`);
    if (audioTotalMs >= AUDIO_BUDGET_MS) {
      fail(`audio path took ${Math.round(audioTotalMs)}ms — exceeded ${AUDIO_BUDGET_MS}ms budget`);
    } else if (!STRICT && audioTotalMs > LATENCY_BUDGET_MS) {
      console.log(
        `[api-smoke] audio path latency ${Math.round(audioTotalMs)}ms (over soft budget 4000, within 5000 tolerance — TTS TTFB variance, D7.4)`,
      );
    }

    console.log("\n[api-smoke] PASS — text + audio paths both green");
  } catch (err) {
    fail(`unexpected failure: ${(err as Error).message}`);
  } finally {
    server.close();
    hermes.stop();
    // Graceful shutdown: close the session store if it has a close() method.
    if (typeof (session as unknown as { close?: unknown }).close === "function") {
      (session as unknown as { close: () => void }).close();
    }
  }
}

main().catch((err) => {
  console.error(`[api-smoke] fatal: ${(err as Error).message}`);
  process.exit(1);
});
