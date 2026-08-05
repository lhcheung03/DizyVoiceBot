import { spawn, type ChildProcess } from "node:child_process";
import { createInterface, type Interface as ReadlineInterface } from "node:readline";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import path from "node:path";
import { createHermesFallback, type FallbackRunner } from "./fallback.js";
import type { ChatParams, HermesWorkerHealth, JsonRpcId, JsonRpcRequest } from "./types.js";

export type WorkerStatus = HermesWorkerHealth["status"];

export interface HermesManagerOptions {
  /** Python interpreter for the worker — must be the hermes-agent venv (3.11+). */
  pythonPath?: string;
  workerPath?: string;
  /** Worker is only considered ready this many ms after spawn (AIAgent cold start). */
  readyDelayMs?: number;
  /** Per-request timeout. */
  requestTimeoutMs?: number;
  fallback?: FallbackRunner;
  logger?: Pick<Console, "error" | "info">;
}

export interface PendingRequest<T = unknown> {
  resolve: (value: T) => void;
  reject: (reason: Error) => void;
  timer: NodeJS.Timeout;
}

export const DEFAULT_READY_DELAY_MS = 3_000;
export const DEFAULT_REQUEST_TIMEOUT_MS = 30_000;

const here = path.dirname(fileURLToPath(import.meta.url));
export const DEFAULT_WORKER_PATH = path.join(here, "worker.py");
export const DEFAULT_PYTHON_PATH = path.join(
  process.env.HOME ?? "",
  ".hermes",
  "hermes-agent",
  "venv",
  "bin",
  "python3",
);

export class HermesManager {
  readonly fallback: FallbackRunner;
  protected logger: Pick<Console, "error" | "info">;

  protected child: ChildProcess | null = null;
  protected stdoutLines: ReadlineInterface | null = null;
  protected pending = new Map<JsonRpcId, PendingRequest>();
  protected ready: boolean = false;
  protected status: WorkerStatus = "starting";
  protected pid: number | null = null;
  protected startedAt: number | null = null;
  protected readyAt: number | null = null;
  protected crashCount = 0;
  protected starting = false;
  protected readyDelayMs: number;
  protected requestTimeoutMs: number;
  protected workerPath: string;
  protected pythonPath: string;
  protected readyTimer: NodeJS.Timeout | null = null;

  constructor(options: HermesManagerOptions = {}) {
    this.pythonPath = options.pythonPath ?? DEFAULT_PYTHON_PATH;
    this.workerPath = options.workerPath ?? DEFAULT_WORKER_PATH;
    this.readyDelayMs = options.readyDelayMs ?? DEFAULT_READY_DELAY_MS;
    this.requestTimeoutMs = options.requestTimeoutMs ?? DEFAULT_REQUEST_TIMEOUT_MS;
    this.logger = options.logger ?? console;
    this.fallback = options.fallback ?? createHermesFallback();
  }

  get health(): HermesWorkerHealth {
    return {
      status: this.status,
      pid: this.pid,
      startedAt: this.startedAt,
      readyAt: this.readyAt,
    };
  }

  get workerStatus(): WorkerStatus {
    return this.status;
  }

  isReady(): boolean {
    return this.ready;
  }

  isAlive(): boolean {
    return Boolean(this.child && this.child.exitCode === null);
  }

  /** Resolve once the worker is marked ready, rejecting if the deadline passes. */
  waitForReady(timeoutMs: number = 10_000): Promise<void> {
    if (this.ready) return Promise.resolve();
    return new Promise<void>((resolve, reject) => {
      const startedAt = Date.now();
      const timer = setInterval(() => {
        if (this.ready) {
          clearInterval(timer);
          resolve();
        } else if (Date.now() - startedAt >= timeoutMs) {
          clearInterval(timer);
          reject(new Error(`Hermes worker not ready within ${timeoutMs}ms`));
        }
      }, 25);
      timer.unref();
    });
  }

  spawn(): void {
    if (this.child || this.starting) return;
    this.starting = true;
    this.ready = false;
    this.status = "starting";
    this.pending.forEach((entry) => {
      clearTimeout(entry.timer);
      entry.reject(new Error("Worker respawning — pending request aborted"));
    });
    this.pending.clear();

    this.logger.info(`[hermes] spawning worker: ${this.pythonPath} ${this.workerPath}`);
    try {
      this.child = spawn(this.pythonPath, [this.workerPath], {
        stdio: ["pipe", "pipe", "pipe"],
        env: { ...process.env, PYTHONUNBUFFERED: "1" },
      });
    } catch (error) {
      this.logger.error(`[hermes] failed to spawn worker: ${String(error)}`);
      this.status = "fallback";
      this.starting = false;
      this.child = null;
      return;
    }
    this.pid = this.child.pid ?? null;
    this.startedAt = Date.now();
    this.readyAt = null;

    const stdout = this.child.stdout;
    if (stdout) {
      stdout.setEncoding("utf8");
      // Line-delimited transport: parse one JSON-RPC response per line via
      // readline. Raw 'data' events are NOT used for message framing.
      this.stdoutLines = createInterface({ input: stdout, crlfDelay: Infinity });
      this.stdoutLines.on("line", (line: string) => {
        if (!line.trim()) return;
        let message: unknown;
        try {
          message = JSON.parse(line);
        } catch {
          this.logger.error(`[hermes] non-JSON stdout (discarded): ${line.slice(0, 200)}`);
          return;
        }
        this.handleMessage(message);
      });
    }

    const stderr = this.child.stderr;
    if (stderr) {
      stderr.setEncoding("utf8");
      stderr.on("data", (chunk: string) => {
        for (const l of chunk.split("\n")) {
          const trimmed = l.trim();
          if (trimmed) this.logger.error(`[hermes] ${trimmed}`);
        }
      });
    }

    this.child.once("error", (error) => {
      this.logger.error(`[hermes] worker process error: ${String(error)}`);
      this.onWorkerExit();
    });
    this.child.once("exit", (code, signal) => {
      this.logger.error(`[hermes] worker exited code=${code} signal=${signal}`);
      this.onWorkerExit();
    });

    this.readyTimer = setTimeout(() => this.markReady(), this.readyDelayMs);
    this.readyTimer.unref();
  }

  async chat(message: string, params: ChatParams = {}): Promise<string> {
    if (this.ready) {
      try {
        const result = await this.request({ method: "chat", params: { message, ...params } });
        // Degraded path: the worker's JSON-RPC response can resolve as
        // null/empty (e.g. proxy 400 → result:null with no error envelope).
        // That resolves successfully — no exception — so fall through to the
        // CLI fallback rather than returning blank text that the secretary
        // layer would fold a surfacing note onto.
        if (result !== null && result !== undefined && result !== "") {
          return String(result);
        }
        this.logger.error(`[hermes] worker returned empty result; falling back`);
      } catch (error) {
        this.logger.error(`[hermes] worker chat failed (${String(error)}); falling back`);
      }
    }
    return this.fallback(message);
  }

  async ping(): Promise<string> {
    return this.request({ method: "ping", params: {} });
  }

  request<T = unknown>(
    req: Omit<JsonRpcRequest<ChatParams>, "id" | "jsonrpc">,
  ): Promise<T> {
    if (!this.child) throw new Error("Hermes worker is not running");
    const id = ++this.nextId;
    const payload: JsonRpcRequest = { jsonrpc: "2.0", id, ...req };

    return new Promise<T>((resolve, reject) => {
      const timer = setTimeout(() => {
        this.pending.delete(id);
        reject(
          new Error(`Hermes worker request ${id} timed out after ${this.requestTimeoutMs}ms`),
        );
      }, this.requestTimeoutMs);
      timer.unref();
      this.pending.set(id, { resolve, reject, timer });

      try {
        this.child?.stdin?.write(JSON.stringify(payload) + "\n");
      } catch (error) {
        this.pending.delete(id);
        clearTimeout(timer);
        reject(error instanceof Error ? error : new Error(String(error)));
      }
    });
  }

  restart(): void {
    this.stop();
    this.spawn();
  }

  stop(): void {
    if (this.readyTimer) {
      clearTimeout(this.readyTimer);
      this.readyTimer = null;
    }
    this.pending.forEach((entry) => {
      clearTimeout(entry.timer);
      entry.reject(new Error("Hermes worker stopped"));
    });
    this.pending.clear();
    const child = this.child;
    this.child = null;
    this.stdoutLines?.close();
    this.stdoutLines = null;
    if (child && child.exitCode === null) {
      child.stdin?.end();
      const killTimer = setTimeout(() => {
        try {
          child.kill("SIGKILL");
        } catch {
          /* already gone */
        }
      }, 2_000);
      killTimer.unref();
    }
    this.ready = false;
    this.pid = null;
    if (this.status !== "crashed") this.status = "starting";
  }

  protected nextId = 0;

  protected markReady(): void {
    this.ready = true;
    this.status = "ready";
    this.readyAt = Date.now();
    this.starting = false;
    this.logger.info(
      `[hermes] worker ready in ${this.readyAt - (this.startedAt ?? this.readyAt)}ms`,
    );
  }

  protected handleMessage(message: unknown): void {
    if (typeof message !== "object" || message === null) return;
    const msg = message as Record<string, unknown>;
    const id = msg.id;
    const entry = typeof id === "number" || typeof id === "string" ? this.pending.get(id) : undefined;
    if (!entry) {
      this.logger.error(`[hermes] unmatched response id=${String(id)}`);
      return;
    }
    clearTimeout(entry.timer);
    this.pending.delete(id);
    if ("error" in msg && msg.error != null) {
      entry.reject(new Error(JSON.stringify(msg.error)));
    } else {
      entry.resolve(msg.result as T);
    }
  }

  protected onWorkerExit(): void {
    if (!this.child) return;
    this.child = null;
    this.stdoutLines?.close();
    this.stdoutLines = null;
    if (this.readyTimer) {
      clearTimeout(this.readyTimer);
      this.readyTimer = null;
    }
    this.ready = false;
    this.crashCount += 1;
    this.pending.forEach((entry) => {
      clearTimeout(entry.timer);
      entry.reject(new Error("Hermes worker crashed"));
    });
    this.pending.clear();
    this.status = "crashed";
    this.pid = null;
    this.logger.error(`[hermes] worker marked crashed (crash #${this.crashCount})`);
  }
}

export function resolvePythonPath(envValue?: string): string {
  if (envValue) return envValue;
  const candidates = [
    path.join(process.env.HOME ?? "", ".hermes", "hermes-agent", "venv", "bin", "python3"),
    "/usr/local/bin/python3",
  ];
  for (const candidate of candidates) {
    try {
      readFileSync(candidate);
      return candidate;
    } catch {
      /* try next */
    }
  }
  return candidates[0];
}

