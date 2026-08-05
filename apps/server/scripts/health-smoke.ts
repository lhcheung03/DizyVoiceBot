#!/usr/bin/env tsx
/**
 * Health endpoint smoke test — boots the health router, hits `/health`,
 * and asserts the response shape + overall status.
 *
 * Usage:
 *   DEEPGRAM_API_KEY=<key> npm run health:smoke
 *
 * The key is only used to check presence — no network calls are made.
 * The smoke fails fast if DEEPGRAM_API_KEY is not set, matching the
 * convention of the sibling STT/TTS smoke tests.
 */

import express from 'express';

import { RollingP95 } from '../src/metrics/rolling-p95.js';
import { createHealthRouter } from '../src/routes/health.js';
import type { HealthDeps, HealthResponse, SubsystemStatus } from '../src/routes/health.js';

/* ------------------------------------------------------------------ *
 * Helpers
 * ------------------------------------------------------------------ */

function fail(msg: string): never {
  console.error(`\n✗ ${msg}`);
  process.exit(1);
}

async function startServer(
  deps: HealthDeps,
): Promise<{ baseUrl: string; close: () => Promise<void> }> {
  const app = express();
  app.use(createHealthRouter(deps));

  return new Promise((resolve) => {
    const server = app.listen(0, () => {
      const addr = server.address() as { port: number };
      resolve({
        baseUrl: `http://127.0.0.1:${addr.port}`,
        close: () => new Promise((res) => server.close(() => res())),
      });
    });
  });
}

function validateShape(body: unknown): body is HealthResponse {
  if (typeof body !== 'object' || body === null) return false;
  const b = body as Record<string, unknown>;

  if (typeof b.status !== 'string') return false;
  if (typeof b.uptime !== 'number') return false;

  const subs = b.subsystems as Record<string, unknown> | undefined;
  if (!subs || typeof subs !== 'object') return false;

  for (const name of ['stt', 'tts', 'hermes', 'session_store']) {
    const sub = subs[name] as Record<string, unknown> | undefined;
    if (!sub || typeof sub !== 'object') return false;
    if (typeof sub.status !== 'string') return false;
    if (name === 'stt' || name === 'tts') {
      if (!('latency_p95_ms' in sub)) return false;
    }
    if (name === 'hermes' && typeof sub.uptime_s !== 'number') return false;
    if (name === 'session_store' && typeof sub.active_sessions !== 'number') return false;
  }

  return true;
}

/* ------------------------------------------------------------------ *
 * Main
 * ------------------------------------------------------------------ */

async function main(): Promise<void> {
  const apiKey = process.env.DEEPGRAM_API_KEY;
  if (!apiKey) {
    fail('DEEPGRAM_API_KEY env var is not set. Run with: DEEPGRAM_API_KEY=<key> npm run health:smoke');
  }

  // Build "real-ish" deps — checks are based on key presence, no network.
  const sttLatency = new RollingP95();
  const ttsLatency = new RollingP95();
  sttLatency.record(1238);
  sttLatency.record(1350);
  ttsLatency.record(420);
  ttsLatency.record(580);

  const deps: HealthDeps = {
    stt: { check: async (): Promise<SubsystemStatus> => 'ok', latency: sttLatency },
    tts: { check: async (): Promise<SubsystemStatus> => 'ok', latency: ttsLatency },
    hermes: { getHealth: () => ({ status: 'ready', startedAt: Date.now() - 5000 }) },
    sessionStore: { activeSessions: () => 0 },
  };

  console.log('[health-smoke] Starting Express server on ephemeral port...');
  const { baseUrl, close } = await startServer(deps);

  try {
    const url = `${baseUrl}/health`;
    console.log(`[health-smoke] GET ${url}`);

    const res = await fetch(url);
    const body = await res.json();

    console.log(`[health-smoke] Response ${res.status}:\n${JSON.stringify(body, null, 2)}`);

    // Schema check
    if (!validateShape(body)) {
      fail('Response shape does NOT match HealthResponse schema');
    }
    console.log('✓ Response shape matches HealthResponse schema');

    // Status check
    if (body.status !== 'ok') {
      fail(`Expected status "ok", got "${body.status}"`);
    }
    console.log('✓ Overall status: ok');

    // HTTP code check
    if (res.status !== 200) {
      fail(`Expected HTTP 200, got ${res.status}`);
    }
    console.log('✓ HTTP status: 200');

    // Latency check (should be non-null since we recorded samples)
    if (body.subsystems.stt.latency_p95_ms === null) {
      fail('STT latency_p95_ms is null — expected non-null after recording samples');
    }
    if (body.subsystems.tts.latency_p95_ms === null) {
      fail('TTS latency_p95_ms is null — expected non-null after recording samples');
    }
    console.log(
      `✓ Latencies: stt.p95=${body.subsystems.stt.latency_p95_ms}ms ` +
        `tts.p95=${body.subsystems.tts.latency_p95_ms}ms`,
    );

    // Session store
    if (body.subsystems.session_store.active_sessions !== 0) {
      fail(`Expected 0 active sessions, got ${body.subsystems.session_store.active_sessions}`);
    }
    console.log('✓ Session store: 0 active sessions');

    console.log('\n✓ Health smoke test PASSED');
  } finally {
    await close();
  }
}

main().catch((err: unknown) => {
  console.error(`\n✗ health-smoke failed: ${(err as Error).message ?? err}`);
  process.exit(1);
});
