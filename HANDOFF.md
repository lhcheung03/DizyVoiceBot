# DizyVoiceBot — HANDOFF Log

## Story #8 — coder (deepseek-v4-pro) — 2026-08-05T10:45Z

**Done:** STT service module (Deepgram Nova-3 streaming) — provider-abstracted interface at `src/services/stt/index.ts`, Deepgram Nova-3 streaming implementation at `src/services/stt/deepgram.ts`, unit tests + smoke script committed on `m1/stt` (commit `2958bb3`).

**Files touched:**
- `src/services/stt/index.ts` — STT service interface (`transcribe`, `transcribeStream`)
- `src/services/stt/types.ts` — shared types (TranscriptResult, error classes, EOT metadata)
- `src/services/stt/deepgram.ts` — Deepgram Nova-3 streaming impl via WebSocket
- `tests/services/stt/deepgram.test.ts` — 8 unit tests (happy path, audio format rejection, auth failure, network timeout, EOT metadata, streaming, cost instrumentation, language option)
- `apps/server/scripts/stt-smoke.ts` — smoke test against real Deepgram API
- `apps/server/fixtures/smoke.wav` — test fixture
- `package.json` / `package-lock.json` / `tsconfig.json` / `vitest.config.ts` — project scaffolding

**Acceptance evidence:**
- Vitest: **8 passed / 8 total** (645ms)
- Typecheck: clean
- Smoke script: real Deepgram call (gated on `DEEPGRAM_API_KEY`)

**Reviewer verdict:** PENDING

**Open issues:** None blocking. Real Deepgram latency for the smoke call should be verified once Hermes is in (#11 wires the cost benchmark).

**Boundary check:** `src/services/tts/**` (story #9), `src/hermes/**` (story #10), `src/api/**` (story #11), and `main` branch — all untouched. `.opencode/refs/**` NOT staged (contains live API key reference).

**Note (orchestrator):** Coder subagent reached the "ready to commit" stage and exited cleanly without committing. Orchestrator (Hermes) committed the staged changes on Ivan's behalf per D7 — file boundaries respected, no behavioral changes.

---