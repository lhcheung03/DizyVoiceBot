/**
 * Tests for `GET /health` endpoint.
 *
 * Covers every acceptance criterion from the M1 brief:
 * - All subsystems ok → 200, status: ok
 * - Hermes crashed/fallback → 200, status: degraded
 * - STT down (single subsystem) → 200, status: degraded
 * - Both STT and TTS down → 503, status: down
 * - RollingP95: p95 computation, circular buffer, empty, single sample.
 */

import express from 'express';
import { afterEach, describe, expect, it } from 'vitest';

import { RollingP95 } from '../../apps/server/src/metrics/rolling-p95.js';
import {
  createHealthRouter,
  type HealthDeps,
  type HealthResponse,
  type SubsystemStatus,
} from '../../apps/server/src/routes/health.js';

/* ------------------------------------------------------------------ *
 * Test helpers
 * ------------------------------------------------------------------ */

interface ServerHandle {
  baseUrl: string;
  close: () => Promise<void>;
}

async function startServer(deps: HealthDeps): Promise<ServerHandle> {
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

function makeDeps(overrides?: Partial<HealthDeps>): HealthDeps {
  const sttLatency = new RollingP95();
  const ttsLatency = new RollingP95();
  const hermesLatency = new RollingP95();
  // Record a few latencies so latency_p95_ms is non-null in ok-path tests
  sttLatency.record(100);
  sttLatency.record(200);
  ttsLatency.record(150);
  ttsLatency.record(250);

  return {
    stt: { check: async (): Promise<SubsystemStatus> => 'ok', latency: sttLatency },
    tts: { check: async (): Promise<SubsystemStatus> => 'ok', latency: ttsLatency },
    hermes: { getHealth: () => ({ status: 'ready', startedAt: Date.now() - 5000 }) },
    sessionStore: { activeSessions: () => 0 },
    ...overrides,
  };
}

async function fetchHealth(
  baseUrl: string,
): Promise<{ status: number; body: HealthResponse }> {
  const res = await fetch(`${baseUrl}/health`);
  const body = (await res.json()) as HealthResponse;
  return { status: res.status, body };
}

/* ------------------------------------------------------------------ *
 * Tests: Acceptance criteria
 * ------------------------------------------------------------------ */

describe('GET /health', () => {
  const servers: ServerHandle[] = [];

  afterEach(async () => {
    await Promise.all(servers.map((s) => s.close()));
    servers.length = 0;
  });

  it('all subsystems ok → 200, status: ok', async () => {
    const deps = makeDeps();
    const server = await startServer(deps);
    servers.push(server);

    const { status, body } = await fetchHealth(server.baseUrl);

    expect(status).toBe(200);
    expect(body.status).toBe('ok');
    expect(typeof body.uptime).toBe('number');
    expect(body.subsystems.stt.status).toBe('ok');
    expect(body.subsystems.tts.status).toBe('ok');
    expect(body.subsystems.hermes.status).toBe('ok');
    expect(body.subsystems.session_store.status).toBe('ok');
    expect(body.subsystems.session_store.active_sessions).toBe(0);
    expect(body.subsystems.stt.latency_p95_ms).toBeGreaterThan(0);
    expect(body.subsystems.tts.latency_p95_ms).toBeGreaterThan(0);
  });

  it('hermes worker crashed → 200, status: degraded, hermes status: crashed', async () => {
    const deps = makeDeps({
      hermes: { getHealth: () => ({ status: 'crashed', startedAt: null }) },
    });
    const server = await startServer(deps);
    servers.push(server);

    const { status, body } = await fetchHealth(server.baseUrl);

    expect(status).toBe(200);
    expect(body.status).toBe('degraded');
    expect(body.subsystems.hermes.status).toBe('crashed');
    expect(body.subsystems.hermes.uptime_s).toBe(0);
  });

  it('hermes in fallback → 200, status: degraded', async () => {
    const deps = makeDeps({
      hermes: { getHealth: () => ({ status: 'fallback', startedAt: Date.now() - 1000 }) },
    });
    const server = await startServer(deps);
    servers.push(server);

    const { status, body } = await fetchHealth(server.baseUrl);

    expect(status).toBe(200);
    expect(body.status).toBe('degraded');
    expect(body.subsystems.hermes.status).toBe('fallback');
    expect(body.subsystems.hermes.uptime_s).toBeGreaterThanOrEqual(0);
  });

  it('STT down (single subsystem) → 200, status: degraded, stt: down', async () => {
    const deps = makeDeps({
      stt: { check: async (): Promise<SubsystemStatus> => 'down', latency: new RollingP95() },
    });
    const server = await startServer(deps);
    servers.push(server);

    const { status, body } = await fetchHealth(server.baseUrl);

    expect(status).toBe(200);
    expect(body.status).toBe('degraded');
    expect(body.subsystems.stt.status).toBe('down');
    expect(body.subsystems.tts.status).toBe('ok');
  });

  it('TTS down (single subsystem) → 200, status: degraded', async () => {
    const deps = makeDeps({
      tts: { check: async (): Promise<SubsystemStatus> => 'down', latency: new RollingP95() },
    });
    const server = await startServer(deps);
    servers.push(server);

    const { status, body } = await fetchHealth(server.baseUrl);

    expect(status).toBe(200);
    expect(body.status).toBe('degraded');
    expect(body.subsystems.tts.status).toBe('down');
    expect(body.subsystems.stt.status).toBe('ok');
  });

  it('both STT and TTS down → 503, status: down', async () => {
    const deps = makeDeps({
      stt: { check: async (): Promise<SubsystemStatus> => 'down', latency: new RollingP95() },
      tts: { check: async (): Promise<SubsystemStatus> => 'down', latency: new RollingP95() },
    });
    const server = await startServer(deps);
    servers.push(server);

    const { status, body } = await fetchHealth(server.baseUrl);

    expect(status).toBe(503);
    expect(body.status).toBe('down');
    expect(body.subsystems.stt.status).toBe('down');
    expect(body.subsystems.tts.status).toBe('down');
  });

  it('hermes starting (not yet ready) → 200, status: degraded', async () => {
    const deps = makeDeps({
      hermes: { getHealth: () => ({ status: 'starting', startedAt: null }) },
    });
    const server = await startServer(deps);
    servers.push(server);

    const { status, body } = await fetchHealth(server.baseUrl);

    expect(status).toBe(200);
    expect(body.status).toBe('degraded');
    expect(body.subsystems.hermes.status).toBe('starting');
  });

  it('uptime field is a non-negative number', async () => {
    const deps = makeDeps();
    const server = await startServer(deps);
    servers.push(server);

    const { body } = await fetchHealth(server.baseUrl);

    expect(typeof body.uptime).toBe('number');
    expect(body.uptime).toBeGreaterThanOrEqual(0);
  });

  it('body shape has all four subsystem keys', async () => {
    const deps = makeDeps();
    const server = await startServer(deps);
    servers.push(server);

    const { body } = await fetchHealth(server.baseUrl);

    expect(body.subsystems).toHaveProperty('stt');
    expect(body.subsystems).toHaveProperty('tts');
    expect(body.subsystems).toHaveProperty('hermes');
    expect(body.subsystems).toHaveProperty('session_store');
  });

  it('hermes ready maps to ok in the payload', async () => {
    const deps = makeDeps({
      hermes: { getHealth: () => ({ status: 'ready', startedAt: Date.now() - 10000 }) },
    });
    const server = await startServer(deps);
    servers.push(server);

    const { body } = await fetchHealth(server.baseUrl);

    expect(body.subsystems.hermes.status).toBe('ok');
  });

  it('hermes uptime_s is computed from startedAt', async () => {
    const startedAt = Date.now() - 3000; // 3 seconds ago
    const deps = makeDeps({
      hermes: { getHealth: () => ({ status: 'ready', startedAt }) },
    });
    const server = await startServer(deps);
    servers.push(server);

    const { body } = await fetchHealth(server.baseUrl);

    // uptime_s should be ≥ 3 (allow slight clock drift)
    expect(body.subsystems.hermes.uptime_s).toBeGreaterThanOrEqual(3);
  });
});

/* ------------------------------------------------------------------ *
 * Tests: RollingP95
 * ------------------------------------------------------------------ */

describe('RollingP95', () => {
  it('empty buffer returns null', () => {
    const r = new RollingP95();
    expect(r.get()).toBeNull();
    expect(r.size).toBe(0);
  });

  it('single sample returns that value', () => {
    const r = new RollingP95();
    r.record(42);
    expect(r.get()).toBe(42);
    expect(r.size).toBe(1);
  });

  it('p95 over 100 samples equals the 95th percentile value', () => {
    const r = new RollingP95(100);
    // Value 1-99: latency 10ms each. Value 100: latency 1000ms. p95 index = ceil(100*0.95)-1 = 94
    // Values 1-94 (sorted) are 10ms, value 95 is 10ms, value 96-100 are 10ms... wait.
    // Actually: values 1-99 are 10ms, value 100 is 1000ms.
    // Sorted: 99×10, 1×1000. index = ceil(100*0.95)-1 = 95-1 = 94. sorted[94] = 10.
    // But the p95 should be the 95th percentile — which means 95% of values ≤ p95.
    // So 100 samples: ceil(100*0.95) = 95. Index = 95-1 = 94.
    // In the sorted array: indices 0-98 are 10ms, index 99 is 1000ms. sorted[94] = 10ms.
    for (let i = 0; i < 99; i++) r.record(10);
    r.record(1000);
    expect(r.get()).toBe(10);
  });

  it('circular buffer evicts oldest samples beyond capacity', () => {
    const r = new RollingP95(3);
    r.record(1);
    r.record(2);
    r.record(3);
    expect(r.size).toBe(3);
    r.record(4); // should evict 1
    expect(r.size).toBe(3);
    // 2, 3, 4 → p95 = 4 (ceil(3*0.95)-1 = 2, sorted[2] = 4)
    expect(r.get()).toBe(4);
  });

  it('p95 stays at the last N samples after overflow', () => {
    const r = new RollingP95(10);
    // Fill with 20 samples: 1..20
    for (let i = 1; i <= 20; i++) r.record(i);
    expect(r.size).toBe(10);
    // Last 10 samples: 11..20. Sorted: [11,12,...,20]. p95 index: ceil(10*0.95)-1 = 9.
    // sorted[9] = 20
    expect(r.get()).toBe(20);
  });

  it('clear resets the buffer', () => {
    const r = new RollingP95();
    r.record(100);
    r.clear();
    expect(r.get()).toBeNull();
    expect(r.size).toBe(0);
  });

  it('records and reads back multiple values correctly', () => {
    const r = new RollingP95(5);
    r.record(100);
    r.record(200);
    r.record(300);
    r.record(400);
    r.record(500);
    // 100,200,300,400,500. p95: ceil(5*0.95)-1 = 4. sorted[4] = 500.
    expect(r.get()).toBe(500);
  });

  it('non-integer ms values are rounded in get()', () => {
    const r = new RollingP95();
    r.record(100.3);
    r.record(200.7);
    // 100.3, 200.7. p95: ceil(2*0.95)-1 = 1. sorted[1] = 200.7 → round = 201
    expect(r.get()).toBe(201);
  });
});
