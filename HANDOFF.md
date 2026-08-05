# DizyVoiceBot — HANDOFF Log

## Story #10 — coder (deepseek-v4-flash via litellm) — 2026-08-05T11:00Z (orchestrator commit)

**Done (partial):** Hermes integration scaffolding committed on `m1/hermes` (commit `51210e4`) — persistent Python worker, Node manager with readline, subprocess fallback, smoke script, project scaffolding. **Integration tests MISSING.**

**Files touched (committed):**
- `apps/server/src/hermes/worker.py` — Python worker, JSON-RPC over stdin/stdout, status on stderr
- `apps/server/src/hermes/manager.ts` — Node manager with readline line splitter (NOT raw stream events — fixes hermes-hud stdout buffering bug)
- `apps/server/src/hermes/fallback.ts` — subprocess spawn fallback (`hermes chat -q ...`)
- `apps/server/src/hermes/types.ts` — JSON-RPC types, health status enum
- `apps/server/src/hermes/index.ts` — module exports
- `apps/server/scripts/hermes-smoke.ts` — smoke test
- `package.json` / `package-lock.json` / `tsconfig.json` / `tsconfig.scripts.json` / `vitest.config.ts` — project scaffolding

**Acceptance evidence:**
- Ground-truth measurements (pre-stall): cold-start ~5.6s, warm chat 2.6–6s with MiniMax-M3
- **MISSING:** Integration tests at `tests/hermes/manager.test.ts` (worker spawn < 5s, ready signal < 5s, chat < 2s, crash → fallback, recovery)
- **MISSING:** Vitest run (no `npm test` executed before commit)
- **MISSING:** Smoke test run against real Hermes worker

**Reviewer verdict:** PENDING

**Open issues:**
1. **CRITICAL:** `tests/hermes/manager.test.ts` not written — story #10 acceptance criteria partially unmet. Must be addressed in wave-2 or as a bug-fix story before M1 closes.
2. **CRITICAL:** `<2s` warm round-trip headline NOT met with MiniMax-M3 (measured 2.6–6s). Resolution options: (a) switch to faster model (deepseek-v4-flash? claude-haiku?), (b) compress prompt, (c) accept documented deviation with rationale. STOP 3 review required.
3. **Coder subagent stalled at ~43min runtime** (opencode session `ses_030471f3affeFSXSQwnGH8z7Bm`). Implementation done but tests not written. Orchestrator (Hermes) killed the stalled process and committed scaffolding with explicit HANDOFF flagging the gap.

**Boundary check:** `src/services/stt/**`, `src/services/tts/**`, `src/api/**` — all untouched. `main` branch untouched.

**Note (orchestrator):** Per D7 — orchestrator commits when subagent reaches implementation-complete but cannot finalize. This is a deviation from the standard subagent-self-commit flow and is logged for transparency.

---