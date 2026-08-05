# Coder task — Hermes integration tests (story #15)

## Context

Story #10 (Hermes integration via persistent Python worker) shipped its **implementation** on `m1/hermes` branch (commits `51210e4`, `62aba0e`) — but **integration tests are missing**. The worker is implemented correctly; what we need is the test suite.

This is the bug-fix story tracked in [#15](https://github.com/lhcheung03/DizyVoiceBot/issues/15).

## What exists already (DO NOT redo)

The committed `m1/hermes` branch already has:
- `apps/server/src/hermes/worker.py` — Python worker, JSON-RPC over stdin/stdout, status on stderr
- `apps/server/src/hermes/manager.ts` — Node manager with readline line splitter
- `apps/server/src/hermes/fallback.ts` — subprocess spawn fallback
- `apps/server/src/hermes/types.ts` — JSON-RPC types + health enum
- `apps/server/src/hermes/index.ts` — module exports
- `apps/server/scripts/hermes-smoke.ts` — smoke test
- `HANDOFF.md` documenting the gap

Your job: **add the missing tests**, NOT rewrite the implementation.

## Acceptance criteria

- [ ] `tests/hermes/manager.test.ts` — integration tests covering (per original brief):
  - **Worker spawn < 5s** — measure time from `HermesManager.start()` call to "ready" signal
  - **Ready signal within 5s of spawn** — verify the 3-second startup delay and READY emission on stderr
  - **Chat request round-trip (warm)** — second call should be <2s (the headline acceptance per brief)
  - **Worker crash triggers subprocess fallback** — kill the worker mid-flight, verify fallback path activates
  - **Worker recovery after crash** — restart worker, verify next request succeeds
  - **30s timeout enforcement** — verify requests that exceed timeout are rejected
- [ ] Tests run as part of `npm test` (vitest config already includes `tests/**/*.test.ts`)
- [ ] All tests **mock the worker subprocess** by default (so CI doesn't need a real Hermes Python env)
- [ ] **One optional real-worker test** gated behind `process.env.HERMES_E2E === "1"` for end-to-end verification
- [ ] Latency budgets in test assertions match the brief (5s spawn, 5s ready, 2s warm chat, 30s timeout)
- [ ] Worker stub returns predictable responses for assertions

## Known pitfalls (from D-agent-failmode)

- **Python stdout buffering** — when tests spawn the real worker, use the same JSON-RPC over stdin/stdout pattern the manager uses. Do NOT use raw `on('data')` event listeners.
- **Worker stderr deadlock** — if the test captures stderr as a pipe (not a file), the worker will block writing to a full stderr pipe. Use `spawn(worker, { stdio: ['pipe', 'pipe', 'ignore'] })` or redirect to a file in tests.
- **Test isolation** — each test should start/stop its own manager. Don't share manager instances across tests.
- **Real-worker test isolation** — if running `HERMES_E2E=1`, only one real worker can be spawned at a time (single Hermes Python env, port conflict potential). Use a serial-only `describe.serial`.

## Files in scope

- Create: `tests/hermes/manager.test.ts` (and supporting fixtures under `tests/hermes/fixtures/`)
- Modify: `apps/server/src/hermes/manager.ts` only if a small refactor makes testability dramatically better (e.g., extract a `WorkerTransport` interface). Do NOT redesign the implementation.
- Modify: `package.json` to add `test:hermes` script (matches TTS/STT convention)

## Out of scope

- DO NOT rewrite the worker (it's correct)
- DO NOT redesign the manager (only refactor if testability demands it)
- DO NOT touch `src/services/stt/**`, `src/services/tts/**`, `src/api/**`
- DO NOT touch the `m1/hermes` branch directly (work on `m1/bugfix-15`, get merged later)

## Carry-over from hermes-hud (read first)

`~/.hermes/skills/productivity/hermes-hud/SKILL.md` § Hermes Agent Integration — same 4 pitfalls listed there.

## When done

1. Commit on the `m1/bugfix-15` branch (do NOT merge to main)
2. Append your section to `HANDOFF.md` at repo root (create if missing — the existing HANDOFF is on `m1/hermes`, this branch may not have it)
3. Report: commit SHA + branch + test count + any blockers

**Do NOT merge to main.** Orchestrator handles sequential merges.

## Open questions to note in HANDOFF

- Did warm chat hit <2s in your real-worker test (if you ran `HERMES_E2E=1`)? If yes → close D7.4 latency question. If no → leave as D7.4 finding.
- Any new failure modes discovered? Add to HANDOFF Open issues.

## Notes

- Owner: coder (deepseek/deepseek-v4-pro via opencode)
- Estimated effort: 2–3 hours
- Reference HANDOFF on `m1/hermes` for full implementation context
- The `~/.hermes/hermes-agent/venv/bin/python3` interpreter path must be used (NOT system Python) — for real-worker test, mock this if env not present