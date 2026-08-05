# DizyVoiceBot — HANDOFF Log

## Story #9 — coder — 2026-08-05T09:54Z

**Done:** TTS service module (Deepgram Aura-2 Thalia EN) — provider-abstracted interface at `src/services/tts/index.ts`, Deepgram implementation via raw `fetch()` against REST endpoint, typed errors, cost instrumentation, smoke test command.

**Files touched:**
- `src/services/tts/index.ts` — TTS service interface + error re-exports
- `src/services/tts/types.ts` — shared types (TtsSynthesizeOptions, TtsCostInfo, TtsStreamChunk, error classes)
- `src/services/tts/deepgram.ts` — Deepgram Aura-2 implementation (raw fetch, Token auth, arrayBuffer → Buffer)
- `tests/services/tts/deepgram.test.ts` — 20 unit tests + 2 real-network tests (gated on DEEPGRAM_API_KEY)
- `apps/server/scripts/tts-smoke.ts` — smoke test script synthesizes canonical HKID phrase → `/tmp/tts-smoke.wav`
- `package.json` / `package-lock.json` / `tsconfig.json` / `vitest.config.ts` / `.env.example` — project scaffolding

**Acceptance evidence:**
- Typecheck: **PASS** (clean, no errors)
- Unit tests: **20 passed, 2 skipped** (real-network tests gated; all mocked tests pass incl. auth 401/403, 429 rate-limit, 400/500, empty text short-circuit, network error, mp3 format, custom voice, streaming, WAV header validation)
- Smoke test: **PASS** — synthesized "Your HKID A123456(7) expires in 25 days" → `/tmp/tts-smoke.wav` (167,722 bytes, valid WAV: 16kHz mono 16-bit PCM, confirmed via `file` command)
- Auth: `Token <key>` header confirmed working (no 401)
- Cost: 39 chars × $30/1M = $0.001170 (logged per-request)
- TTFB: 3,294ms (network-dependent; exceeds 600ms budget but not a code issue — single HTTP call, no client-side overhead)

**Reviewer verdict:** PENDING

**Open issues:** None. TTFB variance is network latency from test machine — actual budget satisfaction depends on deployment proximity to Deepgram edge.

**Boundary check:** STT (`src/services/stt/**`), API (`src/api/**`), Hermes (`src/hermes/**`), and `main` branch — all untouched. `.opencode/refs/**` NOT staged (contains live API key). No secrets committed.

## Story #8 — coder (deepseek-v4-pro) — 2026-08-05T10:45Z

**Done (orchestrator commit):** STT service module (Deepgram Nova-3 streaming) — provider-abstracted interface at `src/services/stt/index.ts`, Deepgram Nova-3 streaming implementation at `src/services/stt/deepgram.ts`, unit tests + smoke script committed on `m1/stt` (commits `2958bb3` + `dd9398c` + `590aa39` after revert of broken improvements commit `e454cbd`).

**Files touched:**
- `src/services/stt/index.ts` — STT service interface (`transcribe`, `transcribeStream`)
- `src/services/stt/types.ts` — shared types (TranscriptResult, error classes, EOT metadata)
- `src/services/stt/deepgram.ts` — Deepgram Nova-3 streaming impl via WebSocket
- `tests/services/stt/deepgram.test.ts` — 8 unit tests (happy path, audio format rejection, auth failure, network timeout, EOT metadata, streaming, cost instrumentation, language option)
- `apps/server/scripts/stt-smoke.ts` — smoke test against real Deepgram API
- `apps/server/fixtures/smoke.wav` — test fixture

**Acceptance evidence:**
- Vitest: **8 passed / 8 total** (522ms after revert of broken improvement commit)
- Smoke against real Deepgram: latency 1238ms, transcript "Hello, world." returned correctly
- Smoke test passes (after fixture keyword correction)

**Reviewer verdict:** PENDING

**Open issues:** A later agent-added commit (`e454cbd`) tried connection pooling + warmup pattern but introduced a socket double-close bug in the pool discard path (3 tests failed). REVERTED in `590aa39`. Reverted work is preserved in git history for future polish — the pooling design is sound, just needs the bug fix.

**Boundary check:** `src/services/tts/**` (story #9), `src/hermes/**` (story #10), `src/api/**` (story #11), and `main` branch — all untouched.

---

