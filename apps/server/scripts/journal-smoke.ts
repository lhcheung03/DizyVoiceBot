#!/usr/bin/env tsx
// apps/server/scripts/journal-smoke.ts
//
// Smoke test for journal ↔ voice integration (story #21).
//
// Boots an Express app with STUBBED stt/tts/hermes (no API keys needed) but
// a REAL vault journal reader. Fires a POST with a journal trigger phrase
// and asserts the Hermes prompt contains the [system: journal: ...] block.
//
// Usage:
//   npm run smoke:journal
//
// Port 3312 (avoids conflict with api-smoke on 3311).

import { createServer } from "node:http";
import express from "express";

import { createVaultJournalReader } from "../src/journal/index.js";
import { createVoiceRouter } from "../src/routes/voice.js";

const PORT = 3312;

function fail(message: string): never {
  console.error(`SMOKE FAIL: ${message}`);
  process.exit(1);
}

async function main(): Promise<void> {
  // Capture the prompt Hermes would receive.
  let capturedPrompt = "";

  const stt = {
    transcribe: async () => ({
      text: "what did we talk about today?",
      confidence: 0.98,
      duration: 1.0,
      costEstimateUsd: 0.0001,
      model: "nova-3",
    }),
  };
  const tts = { synthesize: async () => Buffer.alloc(44) } as {
    synthesize: () => Promise<Buffer>;
  };
  const hermes = {
    chat: async (message: string): Promise<string> => {
      capturedPrompt = message;
      return "Understood.";
    },
  };

  const journal = createVaultJournalReader();

  const app = express();
  app.use(express.json({ limit: "25mb" }));
  app.use(
    "/api/voice",
    createVoiceRouter({
      stt,
      tts,
      hermes,
      journal,
    }),
  );

  const server = createServer(app);
  server.listen(PORT);
  const baseUrl = `http://127.0.0.1:${PORT}/api/voice`;

  try {
    const res = await fetch(baseUrl, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ text: "what did we talk about today?" }),
    });

    if (!res.ok) {
      const body = await res.json().catch(() => ({}));
      fail(`expected 200, got ${res.status}: ${JSON.stringify(body)}`);
    }

    if (!capturedPrompt.includes("[system: journal: ")) {
      fail(
        `prompt does not contain "[system: journal: ".\nCaptured prompt:\n${capturedPrompt.slice(0, 500)}`,
      );
    }

    console.log("SMOKE PASS — journal context injected into Hermes prompt");
  } catch (err) {
    fail(`unexpected failure: ${(err as Error).message}`);
  } finally {
    server.close();
  }
}

main().catch((err) => {
  console.error(`[journal-smoke] fatal: ${(err as Error).message}`);
  process.exit(1);
});
