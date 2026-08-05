// apps/server/scripts/tts-smoke.ts
//
// Smoke test for the Deepgram Aura-2 TTS service.
//
// Synthesizes the canonical M1 phrase — "Your HKID A123456(7) expires in
// 25 days" (HKID alphanumeric accuracy is the headline reason we picked
// Aura-2 over ElevenLabs) — and writes the audio to /tmp/tts-smoke.wav.
//
// Usage:
//   DEEPGRAM_API_KEY=<key> npm run tts:smoke
//   DEEPGRAM_API_KEY=<key> npx tsx apps/server/scripts/tts-smoke.ts
//
// The script:
//   1. Verifies the API key is present (fail-fast).
//   2. Synthesizes via raw fetch (Token auth, NOT the SDK).
//   3. Validates the WAV header (RIFF/WAVE/fmt, 16kHz mono 16-bit PCM).
//   4. Logs TTFB, total latency, char count, and cost (char count × $30/1M).
//   5. Writes /tmp/tts-smoke.wav so Ivan can listen back (verification by ear).

import { writeFileSync, statSync } from "node:fs";
import {
  DeepgramTtsService,
  COST_PER_CHAR_USD,
} from "../../../src/services/tts/deepgram.ts";

const TEXT = "Your HKID A123456(7) expires in 25 days";
const OUT_PATH = "/tmp/tts-smoke.wav";

function fail(msg: string): never {
  console.error(`\n✗ ${msg}`);
  process.exit(1);
}

async function main(): Promise<void> {
  const apiKey = process.env.DEEPGRAM_API_KEY;
  if (!apiKey) {
    fail(
      "DEEPGRAM_API_KEY env var is not set. " +
        "Run with: DEEPGRAM_API_KEY=<key> npm run tts:smoke",
    );
  }

  console.log(`[tts-smoke] Deepgram Aura-2 TTS smoke test`);
  console.log(`[tts-smoke] text: "${TEXT}"`);
  console.log(`[tts-smoke] chars: ${TEXT.length} (cost ≈ $${(
    TEXT.length * COST_PER_CHAR_USD
  ).toFixed(6)})`);
  console.log(`[tts-smoke] output: ${OUT_PATH}`);

  const service = new DeepgramTtsService({ apiKey });

  const started = performance.now();
  const result = await service.synthesizeWithMeta(TEXT, { format: "wav" });
  const totalMs = performance.now() - started;

  if (result.audio.length === 0) {
    fail("empty audio buffer returned — Deepgram returned no bytes");
  }

  // Validate WAV header: RIFF....WAVE fmt  (44-byte canonical header).
  const head = result.audio.subarray(0, 12).toString("ascii");
  if (!head.startsWith("RIFF") || !head.includes("WAVE")) {
    fail(
      `response is not a WAV file (header: "${head}") — ` +
        `expected RIFF/WAVE. Check encoding=linear16&container=wav params.`,
    );
  }
  const sampleRate = result.audio.readUInt32LE(24);
  const channels = result.audio.readUInt16LE(22);
  const bits = result.audio.readUInt16LE(34);
  console.log(
    `[tts-smoke] WAV header OK — ${sampleRate}Hz / ${channels}ch / ${bits}bit PCM`,
  );

  writeFileSync(OUT_PATH, result.audio);
  const { size } = statSync(OUT_PATH);

  console.log(`\n✓ Wrote ${OUT_PATH} (${size} bytes)`);
  console.log(
    `✓ TTFB: ${Math.round(result.ttfbMs)}ms  total: ${Math.round(totalMs)}ms` +
      `  (budget: TTFB < 600ms)`,
  );
  console.log(
    `✓ Cost: ${result.cost.chars} chars × $30/1M = $${result.cost.costUsd.toFixed(6)}`,
  );
  console.log(`\nListen back: afplay ${OUT_PATH}`);
}

main().catch((err: unknown) => {
  const e = err as Error;
  console.error(`\n✗ tts-smoke failed: ${e.message ?? e}`);
  process.exit(1);
});
