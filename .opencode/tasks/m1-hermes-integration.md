# Coder task — Hermes integration (persistent Python worker)

## Context

DizyVoiceBot M1 — Voice pipeline core. Without a persistent worker, every request pays the ~6s `spawn('hermes', ['chat', '-q', ...])` cold-start penalty. The hermes-hud v2 pattern eliminates this via a long-lived Python subprocess that imports `AIAgent` directly and exposes JSON-RPC over stdin/stdout.

This is the **highest-risk** story in M1 — the failure modes are subtle (Python stdout buffering, TTY noise, wrong Python version). The hermes-hud skill documents all of them; absorb them.

## Acceptance criteria

- [ ] Persistent Python worker at `apps/server/src/hermes/worker.py` that:
  - Spawns using `~/.hermes/hermes-agent/venv/bin/python3` (3.11.15) — NOT system Python (3.9 lacks `|` union types)
  - Imports `AIAgent` directly from the hermes-agent package
  - Listens on stdin for JSON-RPC 2.0 requests
  - Writes JSON-RPC 2.0 responses to stdout (one per line)
  - Status/health output goes to stderr (separate from response stream)
  - Worker is marked "ready" 3 seconds after spawn (time for AIAgent import)
- [ ] Node.js manager at `apps/server/src/hermes/manager.ts` that:
  - Spawns the worker as a child process
  - Sends JSON-RPC requests via stdin.write()
  - Reads JSON-RPC responses line-by-line from stdout (NOT character-by-character — line-buffered readline)
  - Routes stderr to logger (NOT response stream)
  - Implements request/response correlation via `id` field
  - Implements 30-second timeout per request (no silent hangs)
- [ ] **Fallback to subprocess spawn** (`hermes chat -q ...`) if the worker crashes — slow but reliable
- [ ] Health endpoint reports worker status: `ready` / `starting` / `crashed` / `fallback`
- [ ] Integration tests at `tests/hermes/manager.test.ts`:
  - Worker spawns within 5s
  - Worker ready signal arrives within 5s
  - Simple chat request returns within 2s (NOT 6s — that's the whole point)
  - Worker crash triggers fallback (mock crash scenario)
  - Worker recovery: restart after crash, ready within 5s
- [ ] Smoke test at `apps/server/scripts/hermes-smoke.ts`:
  - Send "say 'pong'" via JSON-RPC
  - Assert response contains "pong"
  - Assert total round-trip < 2s
  - Verify worker stays alive after smoke (no crash on first request)

## Files in scope

- Create: `apps/server/src/hermes/worker.py`
- Create: `apps/server/src/hermes/manager.ts`
- Create: `apps/server/src/hermes/types.ts` (JSON-RPC types)
- Create: `apps/server/src/hermes/fallback.ts` (subprocess fallback)
- Create: `tests/hermes/manager.test.ts`
- Create: `apps/server/scripts/hermes-smoke.ts`

## Out of scope

- DO NOT touch `src/services/stt/**` or `src/services/tts/**` (stories #8 and #9)
- DO NOT touch `src/api/**` (story #11)
- DO NOT use system Python 3.9 (carry-over bug — no `|` union types)

## Carry-over from hermes-hud (regression baseline — READ FIRST)

These are the documented failure modes from `~/.hermes/skills/productivity/hermes-hud/SKILL.md` § Hermes Agent Integration:

1. **Python stdout buffering** — `print()` with `flush=True` flushes userland stdio only; data never arrives at Node.js `on('data')` when pipes are involved. Fix: **JSON-RPC responses are line-delimited JSON; use readline-based line splitter in Node, NOT raw stream events.**
2. **TTY noise** — Python may write ANSI escape codes / progress bars to stdout. Fix: redirect any non-JSON stdout to stderr in the worker.
3. **Wrong Python** — system Python 3.9 lacks `|` union types used by hermes-agent. Use `~/.hermes/hermes-agent/venv/bin/python3` (3.11.15).
4. **Cold-start 3s** — worker marked ready 3s after spawn. Don't send requests before ready signal.

See `~/.hermes/skills/productivity/hermes-hud/references/hermes-worker.md` for the full protocol spec.

## Notes

- Owner: coder (opencode subagent)
- Estimated effort: 3–4 hours (highest in M1 — Python + Node interop is tricky)
- Test framework: vitest or jest (TBD by coder — match whichever the team uses elsewhere)
- The "request returns < 2s" acceptance criterion is the headline. If we can't hit it, the persistent worker pattern isn't worth it.