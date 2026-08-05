# Coder task — `/health` endpoint

## Context

DizyVoiceBot M1 — Voice pipeline core. Without `/health`, we can't tell if the system is degraded. This is the smallest story in M1 but the most operationally important for M5 (reliability hardening).

The hermes-hud skill documents a `/health` endpoint at port 3001; this is the DizyVoiceBot equivalent.

## Acceptance criteria

- [ ] Express route at `apps/server/src/routes/health.ts` — `GET /health`
- [ ] Response shape:
  ```json
  {
    "status": "ok" | "degraded" | "down",
    "uptime": <seconds>,
    "subsystems": {
      "stt": { "status": "ok" | "down", "latency_p95_ms": <number> },
      "tts": { "status": "ok" | "down", "latency_p95_ms": <number> },
      "hermes": { "status": "ok" | "starting" | "crashed" | "fallback", "uptime_s": <number> },
      "session_store": { "status": "ok", "active_sessions": <number> }
    }
  }
  ```
- [ ] Overall `status`:
  - `ok` if all subsystems ok
  - `degraded` if Hermes is `fallback` or any subsystem is down but server still responds
  - `down` if STT and TTS both down (server can't function)
- [ ] HTTP code: 200 for `ok`/`degraded`, 503 for `down`
- [ ] Latency tracking: rolling p95 over the last 100 requests per subsystem (simple in-memory)
- [ ] Tests at `tests/api/health.test.ts`:
  - All subsystems ok → 200, status: ok
  - Hermes worker crashed (mock) → 200, status: degraded, hermes: fallback
  - STT key invalid (mock) → 200, status: degraded, stt: down
  - Both STT and TTS down (mock) → 503, status: down
- [ ] Smoke test at `apps/server/scripts/health-smoke.ts`:
  - GET /health → assert status: ok after server boot
  - Verify shape matches schema

## Files in scope

- Create: `apps/server/src/routes/health.ts`
- Create: `apps/server/src/metrics/rolling-p95.ts` (simple helper)
- Create: `tests/api/health.test.ts`
- Create: `apps/server/scripts/health-smoke.ts`

## Out of scope

- DO NOT add Prometheus / OpenTelemetry integration — M5 territory
- DO NOT touch `src/services/**` or `src/hermes/**` (read-only access)
- DO NOT add per-request timing to logs (just p95 in /health response)

## Notes

- Owner: coder (opencode subagent)
- Estimated effort: 1 hour
- The rolling p95 is intentionally simple — a fixed-size circular buffer per subsystem. No need for t-digest or HDR histograms in v1.