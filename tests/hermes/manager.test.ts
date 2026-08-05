import { existsSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import path from 'node:path';

import { describe, expect, it, vi } from 'vitest';

import {
  DEFAULT_PYTHON_PATH,
  DEFAULT_READY_DELAY_MS,
  DEFAULT_REQUEST_TIMEOUT_MS,
  HermesManager,
} from '../../apps/server/src/hermes/manager.js';
import type { FallbackRunner } from '../../apps/server/src/hermes/fallback.js';

const here = path.dirname(fileURLToPath(import.meta.url));
const MOCK_WORKER = path.join(here, 'fixtures', 'mock_worker.py');
const TEST_PYTHON =
  process.env.HERMES_TEST_PYTHON ??
  (existsSync('/usr/bin/python3') ? '/usr/bin/python3' : 'python3');

const silentLogger: Pick<Console, 'error' | 'info'> = { info: () => {}, error: () => {} };

function delay(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

async function waitFor(cond: () => boolean, timeoutMs = 3_000): Promise<void> {
  const start = Date.now();
  while (!cond()) {
    if (Date.now() - start > timeoutMs) throw new Error('waitFor timed out');
    await delay(25);
  }
}

interface ManagerOverrides {
  readyDelayMs?: number;
  requestTimeoutMs?: number;
  fallback?: FallbackRunner;
  logger?: Pick<Console, 'error' | 'info'>;
}

function makeManager(overrides: ManagerOverrides = {}): HermesManager {
  return new HermesManager({
    pythonPath: TEST_PYTHON,
    workerPath: MOCK_WORKER,
    logger: silentLogger,
    ...overrides,
  });
}

async function withManager(
  overrides: ManagerOverrides,
  fn: (manager: HermesManager) => Promise<void>,
): Promise<void> {
  const manager = makeManager(overrides);
  try {
    await fn(manager);
  } finally {
    manager.stop();
  }
}

describe('HermesManager (mocked worker)', () => {
  it('spawns the worker within 5 seconds', async () => {
    await withManager({ readyDelayMs: 3_000 }, async (manager) => {
      const startedAt = Date.now();
      manager.spawn();
      await manager.waitForReady(5_000);

      expect(Date.now() - startedAt).toBeLessThan(5_000);
      expect(manager.isReady()).toBe(true);
    });
  });

  it('signals ready within 5s of spawn, honoring the 3s startup delay, READY on stderr', async () => {
    const logs: string[] = [];
    const manager = makeManager({
      readyDelayMs: 3_000,
      logger: {
        info: (m) => logs.push(String(m)),
        error: (m) => logs.push(String(m)),
      },
    });
    try {
      manager.spawn();
      await manager.waitForReady(5_000);

      const readyDelay = manager.health.readyAt! - manager.health.startedAt!;
      expect(readyDelay).toBeGreaterThanOrEqual(3_000);
      expect(readyDelay).toBeLessThan(5_000);
      expect(logs.some((line) => line.includes('READY'))).toBe(true);
      expect(DEFAULT_READY_DELAY_MS).toBe(3_000);
    } finally {
      manager.stop();
    }
  });

  it('returns predictable responses and ping round-trips', async () => {
    await withManager({ readyDelayMs: 100 }, async (manager) => {
      manager.spawn();
      await manager.waitForReady(2_000);

      await expect(manager.ping()).resolves.toBe('pong');
      await expect(manager.chat('hello')).resolves.toBe('mock echo: hello');
      expect(manager.isAlive()).toBe(true);
    });
  });

  it('warm chat round-trip is under 2 seconds (second call)', async () => {
    await withManager({ readyDelayMs: 100 }, async (manager) => {
      manager.spawn();
      await manager.waitForReady(2_000);

      await manager.chat('warm up');
      const startedAt = Date.now();
      await expect(manager.chat('hello')).resolves.toBe('mock echo: hello');
      expect(Date.now() - startedAt).toBeLessThan(2_000);
    });
  });

  it('worker crash mid-flight rejects the pending request and triggers fallback', async () => {
    const fallback = vi.fn(async (message: string) => `fallback: ${message}`);
    process.env.MOCK_CHAT_DELAY_MS = '5000';
    try {
      await withManager({ readyDelayMs: 100, fallback }, async (manager) => {
        manager.spawn();
        await manager.waitForReady(2_000);

        const pid = manager.health.pid!;
        const pending = manager.chat('hello');
        await delay(150); // let the request reach the (slow) worker
        process.kill(pid, 'SIGKILL');

        await waitFor(() => manager.workerStatus === 'crashed');
        await expect(pending).resolves.toBe('fallback: hello');
        expect(manager.workerStatus).toBe('crashed');
        expect(manager.health.pid).toBeNull();
        expect(fallback).toHaveBeenCalledWith('hello');
      });
    } finally {
      delete process.env.MOCK_CHAT_DELAY_MS;
    }
  });

  it('worker chat while crashed falls back to the subprocess runner', async () => {
    const fallback = vi.fn(async (message: string) => `fallback: ${message}`);
    await withManager({ readyDelayMs: 100, fallback }, async (manager) => {
      manager.spawn();
      await manager.waitForReady(2_000);

      const pid = manager.health.pid!;
      process.kill(pid, 'SIGKILL');
      await waitFor(() => manager.workerStatus === 'crashed');

      await expect(manager.chat('after crash')).resolves.toBe('fallback: after crash');
      expect(fallback).toHaveBeenCalledWith('after crash');
    });
  });

  it('recovers after a crash: restart spawns a fresh ready worker and chat succeeds', async () => {
    await withManager({ readyDelayMs: 100 }, async (manager) => {
      manager.spawn();
      await manager.waitForReady(2_000);

      const firstPid = manager.health.pid!;
      await expect(manager.chat('before')).resolves.toBe('mock echo: before');

      process.kill(firstPid, 'SIGKILL');
      await waitFor(() => manager.workerStatus === 'crashed');

      manager.restart();
      await manager.waitForReady(5_000);
      expect(manager.isReady()).toBe(true);
      expect(manager.health.pid).not.toBeNull();
      expect(manager.health.pid).not.toBe(firstPid);

      await expect(manager.chat('after')).resolves.toBe('mock echo: after');
    });
  });

  it('enforces the per-request timeout (default 30s, override respected)', async () => {
    process.env.MOCK_PING_DELAY_MS = '5000';
    try {
      await withManager({ readyDelayMs: 100, requestTimeoutMs: 150 }, async (manager) => {
        manager.spawn();
        await manager.waitForReady(2_000);

        await expect(manager.ping()).rejects.toThrow(/timed out after 150ms/);
      });
    } finally {
      delete process.env.MOCK_PING_DELAY_MS;
    }
    expect(DEFAULT_REQUEST_TIMEOUT_MS).toBe(30_000);
  });

  it('isolation: a second manager after stop() can spawn its own worker', async () => {
    await withManager({ readyDelayMs: 100 }, async (manager) => {
      manager.spawn();
      await manager.waitForReady(2_000);
      await expect(manager.chat('one')).resolves.toBe('mock echo: one');
    });

    await withManager({ readyDelayMs: 100 }, async (manager) => {
      manager.spawn();
      await manager.waitForReady(2_000);
      await expect(manager.chat('two')).resolves.toBe('mock echo: two');
    });
  });
});

const realWorkerAvailable =
  process.env.HERMES_E2E === '1' && existsSync(DEFAULT_PYTHON_PATH);
const realSuite = realWorkerAvailable ? describe : describe.skip;

realSuite('HermesManager real worker (HERMES_E2E=1)', () => {
  it(
    'spawns <5s, ready <5s, and stays alive for warm chat',
    async () => {
      const manager = new HermesManager({ requestTimeoutMs: 120_000 });
      try {
        const spawnedAt = Date.now();
        manager.spawn();
        await manager.waitForReady(5_000);
        const spawnMs = Date.now() - spawnedAt;

        expect(spawnMs).toBeLessThan(5_000);
        expect(manager.isReady()).toBe(true);

        await expect(manager.ping()).resolves.toBe('pong');

        // Warm chat: first call warms the agent, second is the measured round-trip.
        await manager.chat("say 'warm up'");
        const warmStartedAt = Date.now();
        const warm = await manager.chat("say 'pong'");
        const warmMs = Date.now() - warmStartedAt;

        console.log(
          `[hermes-e2e] spawn=${spawnMs}ms readyMs=${spawnMs}ms warmChat=${warmMs}ms`,
        );
        expect(String(warm).length).toBeGreaterThan(0);
        expect(manager.isAlive()).toBe(true);
      } finally {
        manager.stop();
      }
    },
    180_000,
  );
});
