// tests/regression/m2-stop3-fixes.test.ts
//
// M2 STOP 3 GATE — regression suite for the two bugs that kept the voice bot
// from answering queries (issue #28). These tests exist so the same failures
// can NEVER ship again:
//
//   Bug 1: fallback.ts stdout-pipe hang  → spawned `hermes chat` (a Python
//          CLI) block-buffers stdout over a pipe, so the reply never reaches
//          the OS pipe and the fallback hits its 30s timeout. Fix: spawn with
//          env PYTHONUNBUFFERED=1.
//   Bug 2: manager.chat() empty-result bypass → the worker's JSON-RPC response
//          can resolve as `result: null` (proxy 400 → no error envelope),
//          which resolves successfully (no exception) so the catch-block never
//          fires, the fallback never runs, and the voice route surfaces blank
//          text. Fix: chat() guards against null/undefined/"" and falls back
//          to the CLI when the worker returns no text.
//
// Rules applied per the task brief:
//   - Bug 3 (worker model-prefix drift, worker.py) is OUT of scope — worker.py
//     is never read or imported here.
//   - fallback.ts is asserted by mocking node:child_process.spawn and
//     inspecting the spawn options (CI-safe — no dependency on `hermes chat`
//     being installed or runnable).
//   - manager.ts is exercised with a forced-ready manager whose request() is
//     stubbed to resolve null/"" — no real python worker needed.
//   - Imports use the `.js` extension (NodeNext ESM convention used repo-wide).
//   - No product code modified — this file is purely a guard.

import { beforeEach, describe, expect, it, vi } from "vitest";

import type { ChildProcess } from "node:child_process";

import { createHermesFallback, type FallbackRunner } from "../../apps/server/src/hermes/fallback.js";
import { HermesManager } from "../../apps/server/src/hermes/manager.js";

// Mock the subprocess spawner so the fallback test is deterministic and does
// not depend on a real `hermes chat` binary. Both fallback.ts and manager.ts
// import spawn from node:child_process; the manager tests below never call it
// (request() is stubbed and readiness is forced), so mocking is safe here.
vi.mock("node:child_process", () => ({
  spawn: vi.fn(),
}));

import { spawn } from "node:child_process";

const silentLogger: Pick<Console, "error" | "info"> = { info: () => {}, error: () => {} };

/** Minimal fake ChildProcess shaped like what fallback.ts drives. */
function makeFakeChild() {
  const dataHandlers: Array<(chunk: string) => void> = [];
  const onceHandlers: Record<string, Array<(...args: unknown[]) => void>> = {};
  const child = {
    stdout: {
      setEncoding: vi.fn(),
      on: (_event: string, cb: (chunk: string) => void) => {
        dataHandlers.push(cb);
      },
    },
    stderr: {
      setEncoding: vi.fn(),
      on: vi.fn(),
    },
    once: (event: string, cb: (...args: unknown[]) => void) => {
      (onceHandlers[event] ??= []).push(cb);
    },
    kill: vi.fn(),
  };
  return { child, dataHandlers, onceHandlers };
}

const spawnMock = vi.mocked(spawn);

beforeEach(() => {
  spawnMock.mockClear();
});

/* ------------------------------------------------------------------ *
 * Bug 1 — fallback.ts stdout-pipe hang
 * ------------------------------------------------------------------ */

describe("Bug 1: fallback.ts spawns the CLI with PYTHONUNBUFFERED=1 (pipe, not TTY)", () => {
  it("the spawned child receives env PYTHONUNBUFFERED=1 alongside process.env", async () => {
    const { child, dataHandlers, onceHandlers } = makeFakeChild();
    spawnMock.mockReturnValue(child as unknown as ChildProcess);

    const fallback = createHermesFallback({ logger: silentLogger });
    const pending = fallback("ping me");

    // Reply arrives as one stdout chunk, then the child exits cleanly.
    dataHandlers[0]?.("pong\n");
    onceHandlers["close"]?.[0]?.(0, null);

    await expect(pending).resolves.toBe("pong");

    expect(spawnMock).toHaveBeenCalledTimes(1);
    const [cmd, args, opts] = spawnMock.mock.calls[0] as unknown as [
      string,
      string[],
      { stdio: unknown[]; env: Record<string, string> },
    ];

    expect(cmd).toBe("hermes");
    expect(args).toEqual(["chat", "-q", "ping me", "-Q"]);
    expect(opts.stdio).toEqual(["ignore", "pipe", "pipe"]);
    // The env var is what defeats Python's block-buffering over the pipe.
    expect(opts.env.PYTHONUNBUFFERED).toBe("1");
    expect(opts.env).toEqual({ ...process.env, PYTHONUNBUFFERED: "1" });
  });

  it("spawn env still carries the parent's environment (no env-stripping)", async () => {
    const { child } = makeFakeChild();
    spawnMock.mockReturnValue(child as unknown as ChildProcess);

    process.env.HERMES_FALLBACK_SENTINEL = "carried";
    try {
      createHermesFallback({ logger: silentLogger })("hello");
    } finally {
      delete process.env.HERMES_FALLBACK_SENTINEL;
    }

    const [, , opts] = spawnMock.mock.calls[0] as unknown as [
      string,
      string[],
      { env: Record<string, string> },
    ];
    expect(opts.env.HERMES_FALLBACK_SENTINEL).toBe("carried");
    expect(opts.env.PYTHONUNBUFFERED).toBe("1");
  });
});

/* ------------------------------------------------------------------ *
 * Bug 2 — manager.chat() empty-result bypass
 * ------------------------------------------------------------------ */

/** Test subclass that flips the protected `ready` flag without a real worker. */
class ReadyManager extends HermesManager {
  forceReady(): void {
    (this as unknown as { ready: boolean }).ready = true;
  }
}

function makeReadyManager(fallback: FallbackRunner): ReadyManager {
  const manager = new ReadyManager({ fallback, logger: silentLogger });
  manager.forceReady();
  return manager;
}

describe("Bug 2: manager.chat() falls back when the worker resolves an empty result", () => {
  it("request() resolving null → chat() invokes the fallback and returns its reply", async () => {
    const fallback = vi.fn(async (message: string) => `fallback: ${message}`);
    const manager = makeReadyManager(fallback);
    const request = vi.spyOn(manager, "request").mockResolvedValue(null);

    await expect(manager.chat("hello")).resolves.toBe("fallback: hello");

    expect(request).toHaveBeenCalledWith({ method: "chat", params: { message: "hello" } });
    expect(fallback).toHaveBeenCalledWith("hello");
  });

  it("request() resolving '' → chat() invokes the fallback and returns its reply", async () => {
    const fallback = vi.fn(async (message: string) => `fallback: ${message}`);
    const manager = makeReadyManager(fallback);
    vi.spyOn(manager, "request").mockResolvedValue("");

    await expect(manager.chat("hello")).resolves.toBe("fallback: hello");

    expect(fallback).toHaveBeenCalledWith("hello");
  });

  it("request() resolving undefined → chat() invokes the fallback and returns its reply", async () => {
    const fallback = vi.fn(async (message: string) => `fallback: ${message}`);
    const manager = makeReadyManager(fallback);
    vi.spyOn(manager, "request").mockResolvedValue(undefined);

    await expect(manager.chat("hello")).resolves.toBe("fallback: hello");

    expect(fallback).toHaveBeenCalledWith("hello");
  });

  it("request() resolving non-empty text → chat() returns it WITHOUT invoking the fallback", async () => {
    const fallback = vi.fn(async (message: string) => `fallback: ${message}`);
    const manager = makeReadyManager(fallback);
    vi.spyOn(manager, "request").mockResolvedValue("worker reply");

    await expect(manager.chat("hello")).resolves.toBe("worker reply");

    expect(fallback).not.toHaveBeenCalled();
  });

  it("request() rejecting → chat() still invokes the fallback and returns its reply", async () => {
    const fallback = vi.fn(async (message: string) => `fallback: ${message}`);
    const manager = makeReadyManager(fallback);
    vi.spyOn(manager, "request").mockRejectedValue(new Error("worker exploded"));

    await expect(manager.chat("hello")).resolves.toBe("fallback: hello");

    expect(fallback).toHaveBeenCalledWith("hello");
  });
});
