# M1 Gate Review — 2026-08-05

**Reviewer:** reviewer (litellm/MiniMax-M3)
**Verdict:** **PASS**

Gate scope: story #14 — hermes-hud regression suite (the M1 close-out gate).
The 7 carry-over failure modes from the abandoned hermes-hud project are
covered by `tests/regression/hermes-hud-failures.test.ts` (17 tests, all
passing) + `PUSH.md` (created this story — restart/deploy runbook). No
production source was modified (out of scope by the story brief).

## Per-failure-mode results

### 1. Python stdout buffering
- Status: PASS
- Evidence: `manager.ts` spawns with `env: { ...process.env, PYTHONUNBUFFERED: "1" }` and frames stdout via readline `createInterface({ input: stdout })` + `stdoutLines.on("line")` — never raw `stdout.on("data")` (asserted, `tests/regression/hermes-hud-failures.test.ts:169`). `worker.py` writes `json.dumps(...) + "\n"` then `sys.stdout.flush()` (asserted) and redirects AIAgent UI noise to stderr. Behavioral test `no hang when stdout is fully buffered` spawns `fixtures/buffered_worker.py` (a worker with **zero explicit `flush()`** — depends 100% on the parent's env var) through `HermesManager` and `ping()` resolves to `"pong"` in 330ms, far under the 3s request timeout. Environment note: Apple CLT `/usr/bin/python3` 3.9.6 uses `write_through=True` so it never block-buffers on this machine; the hang-proofing is therefore enforced by the static `PYTHONUNBUFFERED=1` + `flush()` asserts (environment-independent), with the behavioral test confirming the protocol wires end-to-end without timeout.

### 2. Deepgram TTS REST-not-SDK
- Status: PASS
- Evidence: grep over the TTS tree (`src/services/tts/**`, comments stripped) asserts `api.deepgram.com/v1/speak` present, `fetchImpl(` present, and `@deepgram/sdk` / `.speak(` / `toBuffer(` / `new DeepgramClient` **absent** (never called). Auth grep asserts `` Authorization: `Token ${this.apiKey}` `` with no `Bearer`. Runtime test drives `DeepgramTtsService` with a mocked `fetchImpl`: exactly one raw fetch to `https://api.deepgram.com/v1/speak`, header `Authorization: Token test-key-123` (not `Bearer`), and the service surface has no `.speak` method. (Unit-level coverage already in `tests/services/tts/deepgram.test.ts`.)

### 3. FFmpeg webm→wav
- Status: PASS
- Evidence: reused `tests/regression/fixtures/tone.webm` (valid webm/opus, verified `ffprobe: codec_name=opus`, EBML magic `1a45dfa3`). `convertToSttWav` produces RIFF/WAVE, 16000 Hz, 1 ch, 16-bit PCM with audio data; `isSttCompatibleWav()` returns true. End-to-end: POST `/api/voice` with the webm base64 → 200, and the captured `stt.transcribe()` input parses as wav 16000 Hz mono 16-bit PCM.

### 4. HTTPS required for browser mic
- Status: PASS
- Evidence: no Next.js app/config exists yet in the monorepo (frontend is a later milestone), so the guardrail lives in `PUSH.md` § "HTTPS required for browser mic (getUserMedia)": documents `getUserMedia` requires HTTPS or `http://localhost`, states plain HTTP for mic is "NOT supported", and mandates the Cloudflare tunnel for remote access. The test asserts these anchors and additionally requires any future `next.config.*` to enforce https. This closes the "HTTPS required" gap deterministically so it cannot be forgotten when the frontend lands.

### 5. Next.js dev-server hangs
- Status: PASS
- Evidence: `PUSH.md` § "Next.js dev-server hang (high CPU) — documented restart sequence" documents the symptom (hang at high CPU, e.g. 105%, requests time out), the kill-by-port recovery (`kill $(lsof -ti:3000)` + `npm run dev`), and the build-before-prod-start rule. Asserted in `tests/regression/hermes-hud-failures.test.ts`.

### 6. Port EADDRINUSE
- Status: PASS
- Evidence: `PUSH.md` § "Port EADDRINUSE" documents `kill $(lsof -ti:<port>)` / `pkill` + `sleep 1` before rebinding, the 137-exit-code note, and "never blindly start over a stale listener". Asserted (grep `EADDRINUSE`, `lsof -ti`, `sleep 1`).

### 7. Restart order (frontend 3000 FIRST, then backend 3001)
- Status: PASS
- Evidence: `PUSH.md` § "Restart order — frontend (3000) FIRST, then backend (3001)" states the order explicitly and places the frontend (3000) restart block before the backend (3001) block (structural assertion `indexOf("3000") < indexOf("3001")`), plus why it matters (tunnel → 3000 → 502 if frontend down; backend 3001 is independent).

## Overall

- Tests run: 17 (regression suite) / 90 (full suite, 87 passed + 3 gated-skips)
- Tests passed: 17 (regression) / 87 (full)
- Tests failed: 0
- Wall-clock: regression suite **1.0s** (tests 567ms) · full suite **7.7s** — both well under the 30s budget
- New files: `tests/regression/hermes-hud-failures.test.ts` (17 tests), `tests/regression/fixtures/buffered_worker.py`, `PUSH.md`, `docs/reviews/M1-gate.md`
- Production source: untouched (boundaries in story brief + `.opencode/agent/coder.md` respected)

## Verdict

PASS — M1 closes. No blockers. All 7 carry-over failure modes are now guarded
by deterministic PASS/FAIL regression tests running in the standard vitest
suite (`vitest.config.ts` includes `tests/**/*.test.ts`), and the operational
runbook (`PUSH.md`) carries the restart/HTTPS guardrails the tests assert
against.
