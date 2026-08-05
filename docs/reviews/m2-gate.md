# M2 Gate Review (closes milestone 2)

- Verdict: **PASS**
- Date: 2026-08-05
- Reviewer: opencode reviewer (litellm/MiniMax-M3, hybrid topology per D7)
- Tests added: tests/regression/m2-failures.test.ts (7 tests across 7 failure modes, mirroring issue #23 verbatim)

Gate scope: issue #23 — the M2 close-out gate. Verifies the three production
stories shipped in waves A–C — #19/#20 (SQLite SessionStore + cross-session
recall, `apps/server/src/session/{sqlite-store,recall}.ts`), #21 (journal
integration, `apps/server/src/journal/`), #22 (unprompted surfacing,
`apps/server/src/surfacing/`) — do not reintroduce hermes-hud-style failure
modes and that persistence + memory + surfacing behave correctly at the three
DI seams folded into `apps/server/src/routes/voice.ts` (`deps.recall?`,
`deps.journal?`, `deps.surface?`). No product code was modified (out of scope).

## Per-criterion evidence

### 1. SQLite cold-restart recall
- Status: PASS
- Evidence: `describe 1` at `tests/regression/m2-failures.test.ts:70`. Writes a session ("remember the green umbrella") via `SqliteSessionStore`, `close()`s it, then instantiates a brand-new store over the same `sessions.db` (simulated process restart) and runs `recallPriorSession()`. Asserts the preamble resolves and contains the prior turn text. Proven by `npm test` (passed).

### 2. WAL mode contention
- Status: PASS
- Evidence: `describe 2` at `tests/regression/m2-failures.test.ts:105`. Opens 11 connections (10 readers + 1 writer) on one SQLite file, runs the writer's rapid `set()` loop and all readers' `list()` loops for 500ms with `setImmediate` yields for genuine interleaving. Asserts zero `SQLITE_BUSY`/`database is locked` errors, every reader returned >0 counts, and the writer completed >0 writes. This is the concrete lock on the `journal_mode = WAL` + `busy_timeout = 5000` choice in `sqlite-store.ts:33-34`.

### 3. Prior-context bloat
- Status: PASS
- Evidence: `describe 3` at `tests/regression/m2-failures.test.ts:163`. Seeds 1000 sessions, each with a ~900-char last-turn text, then recalls for a new session. Asserts `preamble.length <= RECALL_PREAMBLE_MAX_LEN` (200), locking the truncation in `recall.ts:62-65` (`maxTurnLen` budget math) and the exported constant at `recall.ts:17`.

### 4. Surfacing correctness against corrupted commitments file
- Status: PASS
- Evidence: `describe 4` at `tests/regression/m2-failures.test.ts:188`. Three inline fixtures against a `mkdtempSync` vault (`process.env.VAULT_PATH`, never the real vault): garbage markdown → `upcoming()` resolves `[]`; YAML-frontmatter-only file → `[]`; block with malformed date `2026-99-99` → block silently dropped (returns `[]`, no throw on parse — the parser's `new Date(...)` NaN path in `parser.ts:39-43` logs via `console.warn` and returns `undefined` deadline, which the reader's deadline filter excludes). This is the "commitments corruption never crashes the voice loop" contract.

### 5. Journal fallback on missing or malformed file
- Status: PASS
- Evidence: `describe 5` at `tests/regression/m2-failures.test.ts:224`. Missing `journal.md` → `summary('today')` resolves `""` (no 5xx). Binary garbage (2048 random bytes) → returns a string with no throw (the `readFileSafe`/parse path degrades to empty/partial output, `reader.ts:60-66` + `parseJournal`). Proved via `npm test`.

### 6. Cross-session privacy
- Status: PASS
- Evidence: `describe 6` at `tests/regression/m2-failures.test.ts:251`. Monkey-patches `globalThis.fetch` with a spy (Node 22), runs `recallPriorSession()` over a prior session containing private text, and asserts the preamble resolves AND the fetch spy was never invoked. This locks D-privacy-by-construction — if anyone ever routes recall through an LLM summarizer or any network call, this test fails loud.

### 7. Surfacing max-once-per-session rate limit
- Status: PASS
- Evidence: `describe 7` at `tests/regression/m2-failures.test.ts:282`. Exercises the seam boundary (parser → pick → format → caller-side filter) rather than the full Express handler: `parseCommitmentsMd` → `pickOneToSurface` returns the nearest commitment within the `maxDays` window; a `surfaceOnce()` closure mirrors the route guard at `routes/voice.ts:285` (`pick && !session.surfacedTitles?.includes(pick.title)`), asserting first turn surfaces and second is blocked; `session.surfacedTitles` persists across `sessions.set()` (read back via `store.get`). `formatSurfacingNote()` is ≤120 chars (`SURFACING_NOTE_MAX_CHARS`), sentence ends with a period, and contains `due YYYY-MM-DD`.

## Boundary check

No scope creep — exactly 2 files added, no product code touched:

- `tests/regression/m2-failures.test.ts` (ADD)
- `docs/reviews/m2-gate.md` (ADD, this file)

`git diff` against the branch confirms zero modifications to `apps/server/**`,
`src/**`, `package.json`, `package-lock.json`, or any fixture. The task brief
forbid touching anything outside `tests/regression/` and `docs/reviews/`, and
that boundary held. `mkdtempSync` + `process.env.VAULT_PATH` used throughout —
no real vault reads, no committed fixtures (inline data only).

## Concerns / non-blockers

- **Typecheck debt stays pre-M2**: `npm run typecheck` shows 11 pre-existing errors (8 in `apps/server/src/hermes/manager.ts`, 3 in `apps/server/scripts/{api,hermes}-smoke.ts`) that predate this gate. New-error count from `tests/regression/m2-failures.test.ts` is 0. This debt is deferred to M5 per the playbook, not introduced here.
- **FM4 emits an expected `console.warn`**: the malformed-date fixture (`2026-99-99`) logs `[surfacing] invalid date from deadline` via `console.warn` — this is the designed "silently dropped" behavior (diagnostics on stderr, never a throw), consistent with the pre-existing unit tests in `tests/surfacing/parser.test.ts`. Not a defect.
- **FM2 test budget**: the 500ms contention window adds ~0.5s to the regression suite (matches the brief's spec exactly). Suite still runs in ~8s, well under the 30s budget.
- **FM7 is seam-level, not full-route**: per the brief, the max-once behavior is asserted at the parser→pick→format→caller-filter seam rather than through the full Express handler, keeping the gate fast and self-contained. `routes/voice.ts` is cited in the test as the canonical assembly point.

## Decision

**PASS** — M2 closes. All 7 failure modes from issue #23 are guarded by
deterministic PASS/FAIL regression tests in the standard vitest suite
(`vitest.config.ts` includes `tests/**/*.test.ts`), the full suite is green
(177 passed + 3 gated-skips, 16 files), the regression file adds exactly 7
tests, and typecheck introduces 0 new errors. No product code was touched and
no real-vault reads occurred.

Suggested follow-ups (non-blocking, future waves): no immediate wave needed.
When M5 lands, fold the manager.ts typecheck debt fix into its workstream.
