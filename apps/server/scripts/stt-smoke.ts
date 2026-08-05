#!/usr/bin/env tsx
/**
 * STT smoke test — hits the real Deepgram Nova-3 streaming endpoint.
 *
 * Usage:
 *   DEEPGRAM_API_KEY=<key> npm run smoke:stt
 *   DEEPGRAM_API_KEY=<key> npm run smoke:stt -- --iterations 5 --assert-latency
 *
 * Options:
 *   --key <key>          Deepgram API key (defaults to $DEEPGRAM_API_KEY)
 *   --fixture <path>     wav fixture (defaults to ../fixtures/smoke.wav)
 *   --iterations <n>     how many times to transcribe (default 1)
 *   --assert-latency     assert p95 latency < 800ms (needs >= 2 iterations)
 *   --verbose            log each intermediate transcript
 *
 * With connection pooling in DeepgramSttService, iteration 1 is a "cold"
 * start (includes TLS/WS handshake), while iterations 2+ reuse the pooled
 * socket and reflect steady-state STT latency.  The smoke test now runs one
 * warmup call BEFORE the timed iterations so the p95 gate measures warm
 * (steady-state) performance.
 *
 * Exits non-zero on: missing key, bad fixture, missing expected keywords,
 * or (with --assert-latency) exceeding the p95 latency budget.
 */

import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

import { createSttService } from '../../../src/services/stt/index.js';

const here = dirname(fileURLToPath(import.meta.url));
const DEFAULT_FIXTURE = join(here, '..', 'fixtures', 'smoke.wav');

const EXPECTED_KEYWORDS = ['hello', 'world'];
const P95_BUDGET_MS = 800;
const LATENCY_TARGET_MS = 300;

interface SmokeArgs {
  key?: string;
  fixture: string;
  iterations: number;
  assertLatency: boolean;
  verbose: boolean;
}

function printUsage(): void {
  console.log(`STT smoke test — Deepgram Nova-3 streaming

Usage:
  DEEPGRAM_API_KEY=<key> npm run smoke:stt [-- --iterations 5 --assert-latency]

Options:
  --key <key>          Deepgram API key (defaults to $DEEPGRAM_API_KEY)
  --fixture <path>     wav fixture (default: ${DEFAULT_FIXTURE})
  --iterations <n>     transcribe N times (default 1)
  --assert-latency     assert p95 latency < ${P95_BUDGET_MS}ms (needs >= 2 iterations)
  --verbose            log every intermediate transcript
`);
}

function parseArgs(argv: string[]): SmokeArgs {
  const args: SmokeArgs = {
    fixture: DEFAULT_FIXTURE,
    iterations: 1,
    assertLatency: false,
    verbose: false,
  };
  for (let i = 0; i < argv.length; i++) {
    const flag = argv[i];
    if (flag === '--key') args.key = argv[++i] ?? '';
    else if (flag === '--fixture') args.fixture = argv[++i] ?? '';
    else if (flag === '--iterations') args.iterations = Number(argv[++i]);
    else if (flag === '--assert-latency') args.assertLatency = true;
    else if (flag === '--verbose') args.verbose = true;
    else if (flag === '--help') {
      printUsage();
      process.exit(0);
    }
  }
  return args;
}

function p95(values: number[]): number {
  const sorted = [...values].sort((a, b) => a - b);
  const idx = Math.min(sorted.length - 1, Math.ceil(sorted.length * 0.95) - 1);
  return sorted[idx] ?? values[0] ?? 0;
}

async function main(): Promise<void> {
  const args = parseArgs(process.argv.slice(2));
  const apiKey = args.key ?? process.env.DEEPGRAM_API_KEY;
  if (!apiKey) {
    console.error('error: DEEPGRAM_API_KEY is not set. Export it or pass --key <key>.');
    process.exit(1);
  }

  let fixture: Buffer;
  try {
    fixture = readFileSync(args.fixture);
  } catch (err) {
    console.error(`error: cannot read fixture at ${args.fixture}: ${(err as Error).message}`);
    console.error(`Generate one with: say -o /tmp/smoke.aiff "Hello world. This is a transcription test." && ffmpeg -y -i /tmp/smoke.aiff -ar 16000 -ac 1 -c:a pcm_s16le ${DEFAULT_FIXTURE}`);
    process.exit(1);
  }

  const service = createSttService({ apiKey });

  // ── Warmup: one call to prime the connection pool ──────────────────
  let coldLatencyMs = 0;
  const warmupStartedAt = performance.now();
  const warmupResult = await service.transcribe(fixture);
  coldLatencyMs = performance.now() - warmupStartedAt;
  console.log(
    `warmup (cold): latency=${Math.round(coldLatencyMs)}ms ` +
      `text="${warmupResult.text.substring(0, 80)}"`,
  );

  // ── Timed iterations ───────────────────────────────────────────────
  const latencies: number[] = [];
  let finalText = '';
  for (let i = 0; i < args.iterations; i++) {
    const startedAt = performance.now();
    const result = await service.transcribe(fixture);
    const latencyMs = performance.now() - startedAt;
    latencies.push(latencyMs);
    finalText = result.text;
    console.log(
      `iter ${i + 1}: latency=${Math.round(latencyMs)}ms cost≈$${result.costEstimateUsd.toFixed(6)} ` +
        `duration=${result.duration.toFixed(2)}s model=${result.model}`,
    );
    if (args.verbose) console.log(`  transcript: "${finalText}"`);
  }

  // ── Keyword check ──────────────────────────────────────────────────
  const lower = finalText.toLowerCase();
  const missing = EXPECTED_KEYWORDS.filter((keyword) => !lower.includes(keyword));
  if (missing.length > 0) {
    console.error(`FAIL: transcript missing expected keyword(s): ${missing.join(', ')}`);
    console.error(`      got: "${finalText}"`);
    await service.close?.();
    process.exit(1);
  }
  console.log(`PASS: transcript contains all expected keywords (${EXPECTED_KEYWORDS.join(', ')})`);

  // ── Latency gate ───────────────────────────────────────────────────
  if (args.assertLatency && latencies.length >= 2) {
    const measured = p95(latencies);
    console.log(
      `cold latency: ${Math.round(coldLatencyMs)}ms ` +
        `(TLS/WS handshake + STT processing)`,
    );
    console.log(
      `warm p95 over ${latencies.length} timed iterations: ${Math.round(measured)}ms ` +
        `(target ${LATENCY_TARGET_MS}ms, budget < ${P95_BUDGET_MS}ms)`,
    );
    console.log(`  cold-warm gap: ${Math.round(coldLatencyMs - measured)}ms saved by pooling`);
    if (measured > P95_BUDGET_MS) {
      console.error(`FAIL: warm p95 latency ${Math.round(measured)}ms exceeds budget ${P95_BUDGET_MS}ms`);
      await service.close?.();
      process.exit(1);
    }
    console.log(`PASS: warm p95 latency ${Math.round(measured)}ms < ${P95_BUDGET_MS}ms budget`);
  }

  await service.close?.();
}

main().catch((err) => {
  console.error(`error: smoke test failed: ${(err as Error).message}`);
  process.exit(1);
});
