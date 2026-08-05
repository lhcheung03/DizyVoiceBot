# Reviewer task — M2/Wave D: regression gate (#23) — closes M2

## Context

This is **Wave D** of M2 — the gate that closes milestone 2. The previous waves (PR #24, #25, #26) shipped the three production stories:

- **#19 + #20** SQLite SessionStore + cross-session recall (`apps/server/src/session/{sqlite-store,recall}.ts`)
- **#21** Journal ↔ voice integration (`apps/server/src/journal/`)
- **#22** Unprompted surfacing of upcoming commitments (`apps/server/src/surfacing/`)

The voice route at `apps/server/src/routes/voice.ts` is the only caller of all three modules — three DI seams (`deps.recall?`, `deps.journal?`, `deps.surface?`) fold into the prompt + reply.

This gate **verifies** the three modules don't reintroduce hermes-hud-style failure modes AND that the new persistence + memory + surfacing behave correctly. Output: 7 regression tests + a gate verdict doc. **No new product code** unless a regression surfaces — in which case you file BLOCKER + re-dispatch a coder for the fix wave (not in this gate).

## ⛔ Critical process rules

1. **You are the reviewer agent.** Model pin: `litellm/MiniMax-M3`. Don't dispatch another subagent for the test-writing work — you do it yourself. Don't nest reviewer-dispatch (this is what killed Wave A's #14 first try; lessons in `Workflow Feedback.md`).
2. **Output is 2 files + 0 product code** (in the happy path):
   - `tests/regression/m2-failures.test.ts` — the 7 tests
   - `docs/reviews/m2-gate.md` — review doc with verdict, per-criterion evidence, concerns
3. **D7.3 orchestrator-commit pattern**: implementation + review in the worktree, but DO NOT commit. Orchestrator inspects + commits. (D7.3 won't fire cleanly in this case because the agent IS the reviewer — same pattern applies for consistency: subagents don't commit.)
4. **D-reviewer-baseline** = do NOT attempt baseline-diff against `~/Projects/DizyVoiceBot/` (opencode `external_directory=ask` auto-rejects). Verify your own work via `npm test` + `git diff` in this worktree only.
5. **No real-vault reads.** Real commitments.md and journal.md are NOT to be read by this agent (D7.1 permission wall gotcha). Use tmpdir stubs (`mkdtempSync`) for everything.

## Acceptance criteria — the 7 failure modes (mirror issue #23 verbatim)

Each failure mode becomes ONE test in `tests/regression/m2-failures.test.ts`. Numbering MUST match issue #23 — both for traceability and so a regression points at the right source-of-truth section.

### Failure mode 1: SQLite cold-restart recall
A prior session survives `close()` and is found again on a new `SqliteSessionStore` instance. Round-trip via `recallPriorSession()` after process restart. Assert: preamble resolves + contains the prior turn text.

### Failure mode 2: WAL mode contention
Concurrent readers (10x) + 1 writer running rapid `set()` calls for 500ms do not throw `SQLITE_BUSY`. Assert: zero busy errors, all readers returned non-zero counts, writer completed >0 writes.

### Failure mode 3: Prior-context bloat
Seed 1000 sessions with ~900-char last-turn text. New session's recall preamble MUST be bounded by `RECALL_PREAMBLE_MAX_LEN` (200). Assert: `preamble.length <= RECALL_PREAMBLE_MAX_LEN`.

### Failure mode 4: Surfacing correctness against corrupted commitments file
Garbage markdown (no recognizable patterns) → `upcoming()` returns `[]`, no throw. YAML-frontmatter-only file → `[]`, no throw. Malformed date `2026-99-99` in a block → block silently dropped (no throw on parse).

### Failure mode 5: Journal fallback on missing or malformed file
Missing `journal.md` → `summary('today')` returns empty string, no 5xx-throw. Binary garbage in journal.md → empty string (or partial), no throw.

### Failure mode 6: Cross-session privacy
Computing a recall preamble MUST NOT make any outbound network call. Assert: monkey-patch `globalThis.fetch` (Node 22 has it), call `recallPriorSession()`, assert `fetch` spy never invoked. This locks D-privacy-by-construction into a regression test — if anyone ever routes recall through an LLM summarizer, this test fails loud.

### Failure mode 7: Surfacing max-once-per-session rate limit
Per-session: `session.surfacedTitles` Set persists across `sessions?.set()` calls, and the route filters on `session.surfacedTitles.includes(pick.title)` before surfacing. This test asserts:
- `pickOneToSurface()` returns the nearest commitment within `maxDays` window.
- Caller's `surfacedTitles.has(title)` route guard prevents the same title from surfacing twice in one session.
- `formatSurfacingNote()` is ≤120 chars + ends with period + contains "due YYYY-MM-DD".

For unit-test ergonomics, you may not need to wire the full voice route — assert the underlying state-machine behavior at the seam boundary (parser → pick → format → caller-side filter), and reference `apps/server/src/routes/voice.ts` in the test as the canonical assembly point. Don't try to test the full Express handler — too much surface for this gate.

## Test file requirements

- Path: `tests/regression/m2-failures.test.ts` (NOT `tests/regression/m2-gate.test.ts` — match M1's hermes-hud-failures.test.ts naming convention).
- Style: vitest (`describe` / `it` / `expect`) — same as `tests/regression/hermes-hud-failures.test.ts`.
- Each test must have a `// Files in scope` comment listing source paths it locks.
- Fixture data: inline (no committed fixtures for regression tests; this is intentional — keeps the gate fast and self-contained).
- No real-vault reads. `mkdtempSync` everywhere.
- Module imports use the `.js` extension convention (test runs via vitest with `transformMode: { ssr: 'external' }`-ish — match what other tests do).

## Review doc (`docs/reviews/m2-gate.md`) requirements

Per-story review doc — match the M1 PR #14 reviewer template at `docs/reviews/M1-gate.md` (read this from the repo to get the exact format):

```
# M2 Gate Review (closes milestone 2)

- Verdict: **PASS** / **FAIL**
- Date: 2026-08-05
- Reviewer: opencode reviewer (litellm/MiniMax-M3, hybrid topology per D7)
- Tests added: tests/regression/m2-failures.test.ts (N tests across 7 failure modes)

## Per-criterion evidence

[one paragraph per failure mode 1–7, citing the file:line of the test and the command that proved it]

## Boundary check

[confirm no scope creep — only 2 files added, no product code]

## Concerns / non-blockers

[list anything — typecheck debt (10 pre-existing, pre-M2) stays M5; etc.]

## Decision

[final PASS/FAIL + suggested follow-up waves if any]
```

## Files in scope

- ADD: `tests/regression/m2-failures.test.ts`
- ADD: `docs/reviews/m2-gate.md`
- **No other files.** Not even a brief commit on main for review-gate waves (D8.5 was for coder waves where the brief serves as design record; reviewer-gate waves have the issue body + this task brief = sufficient record).

## Files OUT of scope

- ANY product code (route, parser, recall, surface, store).
- `.opencode/tasks/*` (don't add a brief — issue body is enough).
- `package.json` / `package-lock.json` (no deps).
- `apps/server/**`.
- Anything outside `tests/regression/` and `docs/reviews/`.

## D7 lessons applied (so you don't re-discover them)

- **D7.1 (external_directory)** — don't try to read `/Users/ivanmini/Documents/Ivan's Vault/*`. Use mkdtempSync in tests; use `process.env.VAULT_PATH` set to the tmpdir for reader tests.
- **D7.3 (orchestrator-commit)** — don't `git commit` in this worktree. Orchestrator commits on your behalf.
- **D-reviewer-baseline** — don't try to typecheck against `~/Projects/DizyVoiceBot/` (main worktree). Run `npm test` and `npx tsc --noEmit` (or `npm run typecheck`) **in this worktree only** to verify your own diff.
- **D-install-after-squash** — N/A; you're not merging anything.

## Definition of done

- [ ] 7 tests written (one per failure mode), each with a `Files in scope` comment.
- [ ] `npm test` runs full suite + new tests, all green, 0 regressions, total +7 (or more if you split).
- [ ] `npm run typecheck` — new-error count = 0 (pre-existing 10 in `manager.ts` stay).
- [ ] `docs/reviews/m2-gate.md` written with PASS verdict + per-criterion evidence + concerns.
- [ ] No files touched outside scope.
- [ ] Branch `m2/23-regression-gate` exists with the work; no commits to main.
- [ ] Ready for orchestrator to inspect + commit + open PR.

When done, print:
```
READY FOR HANDOFF
files_created: <list>
files_modified: <list>
test_result: <pass/fail from full 'npm test'>
typecheck_lines: <new-error count, ideally 0>
review_doc_path: docs/reviews/m2-gate.md
verdict: PASS or FAIL
```

Time budget: ~25 minutes.
