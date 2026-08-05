# Coder task — M2/Wave A: SQLite SessionStore + Cross-Session Recall (issue #19 + #20, single PR)

## Context

DizyVoiceBot M1 shipped an in-memory `SessionStore` (issue #12) that powers multi-turn
conversation state in `/api/voice` over the course of a single session. M2 starts the
"persistent memory + secretary features" milestone: the session store must survive
process restarts, and prior-session context must fold into Hermes prompts so the
secretary can reference past conversations without Ivan re-explaining.

This is Wave A of M2 — done in one PR because #19 (the disk-backed store) and #20
(the consumer that folds prior context into Hermes) are tightly coupled. Shipping
them as one PR keeps `main` whole instead of landing it in a half-state where
sessions survive restart but prior context isn't yet wired.

The planner-orchestrator shipped these as wontfix+parked on 2026-08-05 with full
refinement; Ivan un-parked on 2026-08-05 and approved this wave plan. Five total
M2 stories exist (#19–#23); #19+#20 are Wave A, #21 is Wave B, #22 is Wave C,
#23 is the reviewer gate that closes M2.

## Acceptance criteria — #19 (SQLite SessionStore)

- [ ] New package `apps/server/src/session/sqlite-store.ts` exporting `SqliteSessionStore`
      implementing the existing `SessionStore` interface verbatim (`apps/server/src/session/store.ts`):
      `get(sessionId) → Session | undefined`, `set(sessionId, session) → void`,
      `delete(sessionId) → void`, `list() → Session[]`.
- [ ] `set()` is upsert (overwrite existing row by primary key).
- [ ] `list()` returns sessions sorted by `lastActivityAt` desc. It already powers `/health`
      debug surface — that still works.
- [ ] DB file path comes from `process.env.SESSION_DB_PATH ?? "./data/sessions.db"`
      (relative to project root — keep `apps/server/data/` out of git via `.gitignore`
      if not already there).
- [ ] Schema: single table `sessions(id TEXT PRIMARY KEY, json TEXT NOT NULL, last_activity_at INTEGER NOT NULL)`,
      with `json` holding the `Session` payload (matches `types.ts`).
- [ ] On startup: `PRAGMA journal_mode=WAL;` (concurrent-read safety; one writer + many readers).
- [ ] On shutdown (SIGTERM/SIGINT): close the DB handle gracefully (no dangling locks).
- [ ] Schema migration is in-process (`CREATE TABLE IF NOT EXISTS …`). No separate migration tool.
- [ ] **Drop-in swap for in-memory**: a small factory in `session/store.ts` (or a thin
      `index.ts`) selects `SqliteSessionStore` when `process.env.SESSION_STORE === "sqlite"`
      (default for non-test), else falls back to `InMemorySessionStore`. Wire the server's
      bootstrap to read this so a one-liner env switch toggles it.
- [ ] Production never falls back to in-memory silently: if `SESSION_STORE=sqlite` but the
      path is unwritable, throw at startup (fail-fast).

### Tests — #19 (in `apps/server/tests/session/sqlite-store.test.ts`)

- [ ] `set → get` round-trips 50 sessions, preserves `messages[]` and `createdAt/lastActivityAt`.
- [ ] `set` is upsert (same id, new payload → latest wins).
- [ ] `delete` removes by id; subsequent `get` returns undefined.
- [ ] `list()` returns sorted by `lastActivityAt` desc.
- [ ] Restart simulation: open store, write, close handle, reopen → previously-written session
      still resolves via `get`.
- [ ] Concurrent reads + 1 writer (in-process): no `SQLITE_BUSY` errors with WAL pragma.
- [ ] Unwritable path → startup throws with the underlying error message (no silent fallback).
- [ ] All tests use `os.tmpdir() + "dvb-test-<uuid>.db"` + cleanup in `afterAll`.

## Acceptance criteria — #20 (Cross-Session Recall)

- [ ] When `/api/voice` receives an `X-Session-Id` that is **new** (not present in the
      store), the server fetches the most-recent prior session(s) within the last
      **N=7 days** (configurable via `CROSS_SESSION_RECALL_DAYS`, default 7) and
      injects a one-line **prior-context preamble** into the message array passed to
      Hermes: `"[system: prior session from <relative date> ended on: <last user/assistant turn, truncated to 200 chars>]"`.
- [ ] The recalled prior session is **stored as a hidden reference**, not part of the
      conversation the user sees. The user-facing response does not include the
      preamble verbatim.
- [ ] When `X-Session-Id` matches an existing session, no recall is performed (same
      session, normal multi-turn flow).
- [ ] When `X-Session-Id` is absent → no recall (existing M1 behavior preserved).
- [ ] When there is no prior session in the last N days → no preamble injected.
- [ ] The recalled payload **never crosses the 200-char truncation** (hard cap; long
      sessions get truncated, not omitted).
- [ ] Recall respects `SessionStore.list()` ordering (lastActivityAt desc); only the
      **most recent** prior session is injected (single session, not multi-recall —
      this is the v1 simplification the refinement locked).
- [ ] The preamble is added as a `{role: "system", content: <prior-context>}` message
      **before** any user/assistant messages, in the call to Hermes (not mutated on disk).

### Tests — #20 (in `apps/server/tests/session/recall.test.ts`)

- [ ] First session with no prior (within 7d) → Hermes receives no preamble; same as M1.
- [ ] Create session A (5 turns, last turn: "remember I like BTC"), close, create
      session B with new X-Session-Id → Hermes message array contains exactly one
      system message referencing "BTC" or a recognizable truncation of the last turn.
- [ ] Prior session outside the 7d window (backdated `lastActivityAt`) → no recall.
- [ ] Create session A, then create session B where X-Session-Id == A.id → no recall
      (same-session path).
- [ ] Long prior session: last turn > 200 chars → injected preamble ≤ 200 chars.
- [ ] `/api/voice` smoke (existing): same-X-Session-Id + multi-turn still works as in M1.

## Files in scope

- ADD: `apps/server/src/session/sqlite-store.ts`
- ADD: `apps/server/src/session/recall.ts` (the prior-context prepender)
- ADD: `apps/server/src/session/types.ts` (extend if RecallConfig fields don't fit elsewhere)
- EDIT: `apps/server/src/session/store.ts` (factory + selection logic — keep interface unchanged)
- EDIT: `apps/server/src/session/index.ts` (re-export `SqliteSessionStore`, `RecallPreamble`)
- EDIT: `apps/server/src/server.ts` (or wherever `/api/voice` is wired in `apps/server/src/` —
  check `routes/voice.ts`; default = `#19 wires the store, #20 wires recall`).
- EDIT: `apps/server/package.json` (add `better-sqlite3` dep + types if separate; one new dep)
- EDIT: `apps/server/.gitignore` (add `data/` if not present; never commit session DBs)
- ADD: `apps/server/tests/session/sqlite-store.test.ts`
- ADD: `apps/server/tests/session/recall.test.ts`

## Files OUT of scope (owned by future waves — do not touch)

- `apps/server/src/journal/**` (owned by Wave B / #21)
- `apps/server/src/surfacing/**` (owned by Wave C / #22)
- `apps/server/src/routes/voice.ts` text path / commitment parsing — do not add surfacing
  hooks here even if files look related; that's #22's job
- `docs/reviews/**` (reviewer-owned)
- `.opencode/**` orchestrator/agent config
- `.github/workflows/**`

## Notes

- **Single-writer rule (D6):** Only one coder is in `apps/server/src/**` this wave.
- **D7.3 orchestrator-commit pattern:** implementation + tests in the worktree, but DO NOT
  commit in the agent — orchestrator will inspect and commit. This is a hard rule.
- **HANDOFF.md section:** append a "## m2-19 — coder — <ISO timestamp>" section to
  `repo/HANDOFF.md` with: Done (one line per story), Files touched, Tests evidence
  (`npm run test -- --run sqlite-store recall`), Acceptance check-list with each
  checkbox pre-filled, Open issues.
- **better-sqlite3** is a native module. It compiles on `npm install`. Be aware:
  - macOS arm64: works via prebuilt or build-from-source (~30–60s).
  - Test in CI: the existing `.github/workflows/ci.yml` runs on `macos-latest`,
    same as your local — should work without extra steps.
  - If `npm install` fails on CI for native build reasons, surface in HANDOFF — do not
    paper over it by switching libraries.
- **One PR, both stories.** Branch name: `m2/19-sqlite-session-store`. PR title:
  `M2/Story #19+20: SQLite SessionStore + cross-session recall`. PR body must include
  `Closes #19` and `Closes #20`, plus a one-line link to `/api/voice` smoke-test results.
- **latency:** this wave adds a `get()` on every `/api/voice` call (writes happen on
  turn-end). SQLite WAL means reads are ~free. Don't add cache layers prematurely.
- **Existing tests must keep passing.** M1's 104 tests stay green. Run full suite before
  declaring done. Failures = BLOCKER, do not hand off.

## Definition of done

- [ ] All acceptance criteria checked above are met.
- [ ] All new tests pass; all old tests still pass.
- [ ] HANDOFF.md section written.
- [ ] No files touched outside scope.
- [ ] Branch `m2/19-sqlite-session-store` exists with the work; no commits to main.
- [ ] Ready for orchestrator to inspect + commit + open PR.
