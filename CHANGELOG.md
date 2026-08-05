# Changelog

> Append-only. Newest at top. Format per Keep-a-Changelog (loose).

## [Unreleased]

### M1 — Voice pipeline core (in progress)

#### Added (wave 2 — 2026-08-05)

- `/api/voice` endpoint (#11) — accepts `{audio: base64}` OR `{text: string}`, composes STT → Hermes → TTS, returns `{success, text, response, audio: base64Wav}`
- `/health` endpoint (#13) — subsystem status (STT/TTS/Hermes/session store) + rolling p95 latencies
- Hermes integration tests (#15) — 9 mocked-worker tests + e2e gated on `HERMES_E2E=1`
- Express 5 backend runtime (added in #13, aligned in #11)

#### Fixed (2026-08-05)

- **Latency root cause:** MiniMax-M3 API quota exhausted (429) → voice worker now defaults to `deepseek-v4-flash` (`be863d4`). Warm chat 37s → 1.1s.
- **Typecheck:** added `allowImportingTsExtensions` + `noEmit` to tsconfig (`fe6c4ac`) — fixed 5 pre-existing TTS `.ts` import errors
- **Deps:** added `@deepgram/sdk@^5.3.0` (was dropped during package.json merge conflict resolution)

#### Added (wave 1 — 2026-08-05)

- STT service module (#8) — Deepgram Nova-3 streaming via WebSocket, per-second billing, integrated EOT, wav/flac enforcement, cost instrumentation
- TTS service module (#9) — Deepgram Aura-2 Thalia EN via raw `fetch()` REST (NOT SDK), Token auth, WAV output, HKID alphanumeric accuracy verified
- Hermes integration (#10/#15) — persistent Python worker (JSON-RPC over stdin/stdout), Node manager with readline, subprocess fallback
- Project scaffolding: package.json, tsconfig, vitest.config, `.env.example`

## [0.0.0] — 2026-08-05

### M0 — Scaffold + verify-the-loop (closed)

#### Added

- Repo skeleton (`README.md`, `STATUS.md`, `PLAN.md`, `CHANGELOG.md`, `AGENTS.md`)
- `LICENSE` (MIT), `.gitignore`, `.editorconfig`
- CI workflow at `.github/workflows/ci.yml`
- Pull request template at `.github/PULL_REQUEST_TEMPLATE.md`
- GitHub Projects board (project #2) with lanes: Backlog / Ready / In Progress / Review / Done
- 7 labels, 6 milestones (M0–M5), 6 epic issues (#1–#6)
- Opencode subagent definitions: `.opencode/agent/{coder,designer,reviewer}.md`
- Vault reading-room at `Project/DizyVoiceBot/`
- Post-creation sweep: vault `index.md`, `Project/Home.md`, `Memory/_quick.md`, `Memory/journal.md` updated