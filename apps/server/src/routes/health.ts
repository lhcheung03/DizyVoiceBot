/**
 * `/health` endpoint — subsystem status + rolling p95 latencies.
 *
 * Uses dependency injection so each subsystem can be mocked in tests and
 * wired to real providers later (STT/TTS services, HermesManager, session
 * store). The Express Router is created via `createHealthRouter(deps)`.
 *
 * Response shape follows the M1 brief: overall status (ok/degraded/down),
 * process uptime, and per-subsystem reports with latency_p95_ms.
 */

import { Router } from 'express';
import type { Request, Response } from 'express';

import type { RollingP95 } from '../metrics/rolling-p95.js';

/* ------------------------------------------------------------------ *
 * Types
 * ------------------------------------------------------------------ */

export type HealthStatus = 'ok' | 'degraded' | 'down';
export type SubsystemStatus = 'ok' | 'down';

/** Raw Hermes worker status as returned by HermesManager (before mapping). */
export type HermesRawStatus = 'ready' | 'starting' | 'crashed' | 'fallback';

/** Mapped Hermes status exposed in the health payload. */
export type HermesWorkerStatus = 'ok' | 'starting' | 'crashed' | 'fallback';

export interface SubsystemReport {
  status: SubsystemStatus;
  latency_p95_ms: number | null;
}

export interface HermesReport {
  status: HermesWorkerStatus;
  uptime_s: number;
}

export interface SessionStoreReport {
  status: 'ok';
  active_sessions: number;
}

export interface HealthResponse {
  status: HealthStatus;
  uptime: number;
  subsystems: {
    stt: SubsystemReport;
    tts: SubsystemReport;
    hermes: HermesReport;
    session_store: SessionStoreReport;
  };
}

/* ------------------------------------------------------------------ *
 * Dependency-injection shapes
 * ------------------------------------------------------------------ */

/** A subsystem probe: check health + shared latency tracker. */
export interface SubsystemDep {
  check(): Promise<SubsystemStatus> | SubsystemStatus;
  latency: RollingP95;
}

/** Hermes worker health source (structurally matches HermesManager.health). */
export interface HermesDep {
  getHealth(): { status: HermesRawStatus; startedAt: number | null };
}

/** Session-store facade. */
export interface SessionStoreDep {
  activeSessions(): number;
}

/** All injectable dependencies for the health route. */
export interface HealthDeps {
  stt: SubsystemDep;
  tts: SubsystemDep;
  hermes: HermesDep;
  sessionStore: SessionStoreDep;
}

/* ------------------------------------------------------------------ *
 * Helpers
 * ------------------------------------------------------------------ */

function mapHermesStatus(raw: HermesRawStatus): HermesWorkerStatus {
  if (raw === 'ready') return 'ok';
  return raw; // 'starting', 'crashed', 'fallback' pass through
}

function hermesUptime(startedAt: number | null): number {
  if (startedAt === null) return 0;
  return Math.floor((Date.now() - startedAt) / 1000);
}

function computeOverallStatus(
  sttStatus: SubsystemStatus,
  ttsStatus: SubsystemStatus,
  hermesStatus: HermesWorkerStatus,
): HealthStatus {
  // Both STT and TTS down → server cannot function
  if (sttStatus === 'down' && ttsStatus === 'down') return 'down';
  // Any single subsystem down OR Hermes not fully ok → degraded
  if (sttStatus === 'down' || ttsStatus === 'down' || hermesStatus !== 'ok') return 'degraded';
  return 'ok';
}

/* ------------------------------------------------------------------ *
 * Router factory
 * ------------------------------------------------------------------ */

/** Default (no-op) Hermes provider used when none is injected. */
const defaultHermesDep: HermesDep = {
  getHealth: () => ({ status: 'starting', startedAt: null }),
};

/** Default session-store provider returning 0 sessions. */
const defaultSessionStoreDep: SessionStoreDep = {
  activeSessions: () => 0,
};

/**
 * Create an Express Router that serves `GET /health`.
 *
 * Every subsystem is injected so callers can pass real STT/TTS services,
 * the Hermes manager, and a session store later without this module
 * importing any of them directly.
 */
export function createHealthRouter(deps: HealthDeps): Router {
  const hermes = deps.hermes ?? defaultHermesDep;
  const sessionStore = deps.sessionStore ?? defaultSessionStoreDep;

  const router = Router();

  router.get('/health', async (_req: Request, res: Response) => {
    try {
      const [sttStatus, ttsStatus] = await Promise.all([
        deps.stt.check(),
        deps.tts.check(),
      ]);

      const hermesRaw = hermes.getHealth();
      const hermesStatus = mapHermesStatus(hermesRaw.status);
      const hUptime = hermesUptime(hermesRaw.startedAt);

      const overall = computeOverallStatus(sttStatus, ttsStatus, hermesStatus);
      const statusCode = overall === 'down' ? 503 : 200;

      const body: HealthResponse = {
        status: overall,
        uptime: Math.floor(process.uptime()),
        subsystems: {
          stt: { status: sttStatus, latency_p95_ms: deps.stt.latency.get() },
          tts: { status: ttsStatus, latency_p95_ms: deps.tts.latency.get() },
          hermes: { status: hermesStatus, uptime_s: hUptime },
          session_store: {
            status: 'ok',
            active_sessions: sessionStore.activeSessions(),
          },
        },
      };

      res.status(statusCode).json(body);
    } catch {
      // Unexpected error in the health probe itself → report down.
      res.status(503).json({
        status: 'down' as const,
        uptime: Math.floor(process.uptime()),
        subsystems: {
          stt: { status: 'down' as const, latency_p95_ms: null },
          tts: { status: 'down' as const, latency_p95_ms: null },
          hermes: { status: 'crashed' as const, uptime_s: 0 },
          session_store: { status: 'ok' as const, active_sessions: 0 },
        },
      });
    }
  });

  return router;
}
