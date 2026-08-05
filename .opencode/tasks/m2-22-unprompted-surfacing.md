# Coder task — M2/Wave C: Unprompted surfacing of upcoming commitments (issue #22)

## Context

M2's headline feature. After Wave A (#19, #20: SQLite + cross-session recall) and
Wave B (#21: journal integration), the voice loop has two DI seams:
`deps.recall?` and `deps.journal?`. Wave C adds a third: `deps.surface?`, which
folds a single-line "by the way, your HKID expires in 26 days" note into the
assistant's text reply — unprompted. This is what makes DizyVoiceBot a
*secretary* instead of a *chatbot*.

The HKID reminder is the canonical use case.

## ⚠ Scope risks orchestrator has already identified

1. **Real commitments.md has wild format variance** (verified at
   ~/Documents/Ivan's Vault/Memory/commitments.md):
   - The HKID reminder — the literal use case for this feature — sits as a
     *summary line* outside the `### [date]` block structure:
     `- Renew HKID — do it before end of August — [pending] · due: 2026-08-31 · reminder set for Aug 24`
   - Block `Deadline:` field variants seen: `TBD`, `none`, `N/A`,
     `within week of 2026-06-18`, `2026-06-17 (event date)`, `2026-08-31`
   - Status values: `pending`, `done (2026-07-17 ...)`, `dropped (...)`,
     `in-progress` (likely exists)
   - Some blocks have malformed date variants (`2026-99-99`)
   - One block `[2026-06-17] AWS AI League` is `Status: done` with deadline
     `2026-06-17` — past-due + completed must NOT surface
   The parser must be tolerant of all these. Acceptance test uses a fixture
   built in-test (NOT the real vault file) so this is verifiable inside the
   project root.

2. **Surfacing the same commitment twice in a row is annoying.** Brief pins
   "max once per session per commitment" — in-memory `Set<string>` on the
   session (NOT server-global). Cleared on new `X-Session-Id`. Locked by
   `#23` test (M2 gate).

3. **opencode permission-wall gotcha (D7.1):** the agent cannot read files
   outside `~/Projects/DizyVoiceBot-m2-22/`. **All tests in this wave must
   use temp-dir fixtures, NOT the real vault.** Real-file parsing is
   exercised by Wave D (#23) gate with orchestrator-driven fixtures.

## Acceptance criteria — #22

- [ ] New `apps/server/src/surfacing/types.ts`: export `Commitment` interface
  `{ title: string; deadline?: Date; source?: string; reminderPolicy?: string;
  status?: string; raw?: string }`; export `SurfacingReader` interface
  `{ upcoming(now?: Date): Promise<Commitment[]> }`.

- [ ] New `apps/server/src/surfacing/parser.ts`: export pure-function
  `parseCommitmentsMd(markdown: string): Commitment[]`.
  - Two source formats to support:
    1. **`### [date] title` blocks** with `**Status:**`, `**Deadline:**`,
       `**Source:**`, `**Reminder policy:**`, `**Last touched:**` body fields.
    2. **Summary lines** outside blocks: `* <title> — [status] · due: <date>
       · reminder set for <date>` — at least one summary line exists in the
       real file (HKID reminder — line 124) and the parser must surface it.
  - Deadline parsing:
    - Strip parens content from `2026-06-17 (event date)` → keep `2026-06-17`.
    - `TBD`, `none`, `N/A`, missing, or unparseable → `deadline = undefined`
      (NOT a parse error; commitment excluded from surfacing).
  - Status parsing:
    - Filter to `status ∈ {pending, in-progress}` (and parsed variants like
      `pending (with notes)` — match `pending` as prefix). Anything with
      `done` or `dropped` → drop.
  - Each parse error is logged via `console.warn` and skipped — DO NOT throw.

- [ ] New `apps/server/src/surfacing/reader.ts`: export
  `createVaultCommitmentsReader(options)` factory.
  - Reads `Memory/commitments.md` from `process.env.VAULT_PATH ?? "~/Documents/Ivan's Vault"`.
    Path resolved at call time via `homedir() + path.resolve` (same pattern as
    Wave B journal).
  - Returns `{ upcoming: (now?) => Promise<Commitment[]> }` where
    `upcoming()` filters: `deadline != null AND deadline >= now AND
    deadline <= now + 30 days`, sorted by deadline asc.
  - Missing file → `[]`. Read errors → `[]` + console.warn.

- [ ] New `apps/server/src/surfacing/surface.ts`: export
  `pickOneToSurface(commitments, now?: Date, maxDays = 30): Commitment | undefined`.
  - Filters commitments within `[now, now + maxDays]`, picks nearest deadline.
  - Configurable via `SURFACING_MAX_DAYS` env var (default 30); injected via
    factory opts.

- [ ] New `apps/server/src/surfacing/prompt.ts`: export
  `formatSurfacingNote(c: Commitment, now?: Date): string`.
  - **Hard cap 120 chars.** Truncate title with `…`; preserve `(due YYYY-MM-DD)`.
  - Day math (relative to `now`):
    - `0 days`: `[By the way — <title> is due today (due <date>).]`
    - `1 day`:  `[By the way — <title> expires tomorrow (due <date>).]`
    - `N days`: `[By the way — <title> expires in <N> days (due <date>).]`

- [ ] New `apps/server/src/surfacing/index.ts`: barrel re-export.

- [ ] `apps/server/src/session/types.ts` (edit): extend `Session` with
  `surfacedTitles?: string[]`. **Additive, backwards-compat** (default =
  empty array). Pre-Wave-C sessions in SQLite will JSON-parse fine; new field
  defaults to `[]`.

- [ ] `apps/server/src/session/in-memory.ts` (edit): initialize
  `surfacedTitles: []` on create.

- [ ] `apps/server/src/session/sqlite-store.ts`: no change needed — payload
  is JSON.stringify'd, the new field round-trips automatically.

- [ ] `apps/server/src/routes/voice.ts` (edit): add
  `surface?: SurfacingReader` to `VoiceRouteDeps`. Surfacing logic:
  - After Hermes returns `responseText` (and AFTER recall/journal folded in),
    run:
    ```
    const all = await deps.surface?.upcoming() ?? [];
    const pick = pickOneToSurface(all, deps.now?.() ?? Date.now());
    if (pick && !session.surfacedTitles?.includes(pick.title)) {
      const note = formatSurfacingNote(pick, deps.now?.() ?? Date.now());
      responseText = `${note}\n\n${responseText}`;
      session.surfacedTitles = [...(session.surfacedTitles ?? []), pick.title];
      await sessions?.set(sessionId, session);  // persist updated set
    }
    ```
  - This way the surface note is BOTH in the TTS audio (one utterance, since
    TTS consumes the same string) AND the text reply. No separate TTS call.

- [ ] `apps/server/scripts/api-smoke.ts` (edit): instantiate the real
  `createVaultCommitmentsReader()` and inject into voice deps. The default
  smoke should now prepend a surfacing note if the real file has any within
  30 days.

## Acceptance criteria — #22 (tests — fixtures only, no real vault reads)

- [ ] `tests/surfacing/parser.test.ts`: snapshot fixture file
  `tests/surfacing/fixtures/realistic-commitments.md` (committed in the PR).
  Test cases (~8):
  - **Block with status=pending + Deadline=YYYY-MM-DD** → parse ok, surfaceable
  - **Block with status=done + past deadline** → parse ok, NOT surfaceable
    (status filter)
  - **Block with Deadline=TBD / none / N/A / missing** → parse ok, deadline = undefined, NOT surfaceable
  - **Block with malformed date `2026-99-99`** → dropped silently
    (warn logged)
  - **Summary line outside blocks** (`- X — [pending] · due: YYYY-MM-DD · reminder ...`)
    → parse ok, treated as Commitment with title + deadline
  - **Block with `2026-06-17 (event date)`** → deadline = 2026-06-17 (parens stripped)
  - **Empty markdown** → []
  - **Garbage markdown with no recognizable patterns** → []

- [ ] `tests/surfacing/surface.test.ts`: ~3 tests.
  - `pickOneToSurface` returns the nearest deadline within window.
  - All outside window → returns undefined.
  - `maxDays` config honored.

- [ ] `tests/surfacing/prompt.test.ts`: ~5 tests.
  - Format matches: `[By the way — HKID renewal expires in 26 days (due 2026-08-31).]`
  - Day-of-0 / day-of-1 / day-of-N branches.
  - 120-char cap enforced with long-title commitment.
  - Note format ends with period.

- [ ] `tests/api/voice-surfacing.test.ts`: ~4 tests.
  - First call (no surfacedTitles yet) → reply prefix starts with
    `[By the way — `.
  - Second call (same session, same commitment) → no surfacing
    (already in set).
  - Third call (new `X-Session-Id`) → surfaces again.
  - Session persists the `surfacedTitles` set round-trip via SQLite-backed
    store (smoke-level, not full integration).

- [ ] All M1 + Wave A + Wave B tests stay green. Target:
  **162 pass / 3 skipped (165)** (+22 net over Wave B's 140). Note:
  A previous draft said 158/161; raise to 162/165 to absorb the parser
  test growth from the realistic-format fixture.

## Files in scope (D6 boundaries)

- ADD `apps/server/src/surfacing/{types.ts,parser.ts,reader.ts,surface.ts,prompt.ts,index.ts}`
- ADD `tests/surfacing/{parser.test.ts,surface.test.ts,prompt.test.ts}`
- ADD `tests/surfacing/fixtures/realistic-commitments.md`
- ADD `tests/api/voice-surfacing.test.ts`
- EDIT `apps/server/src/session/types.ts` (additive `surfacedTitles?`)
- EDIT `apps/server/src/session/in-memory.ts` (init [])
- EDIT `apps/server/src/routes/voice.ts` (deps.surface? seam + inject + persist)
- EDIT `apps/server/scripts/api-smoke.ts` (instantiate + inject real reader)

## Files OUT of scope

- Calendar event surfacing (M3+).
- Multiple commitment stacking (v1 = nearest only).
- User-configurable thresholds (30 days fixed in v1).
- Voice writes to commitments.md — read-only.
- **`hermes.surface(...)` worker method** — NO. Same lesson as Wave B:
  per-call tool dispatch adds 1s+ latency, breaks the 2.5s budget. Same
  inline file-read + fold-into-reply-string pattern that Waves A + B use.
- `apps/server/src/hermes/manager.ts` — typecheck debt stays M5.
- `Memory/commitments.md` — read-only; the parser must handle the
  ⚠-warned "partial restoration" state gracefully via the parsed fixture.
- **Real-file parsing** — exercised by Wave D (#23) gate. Not here.
- Wave B's #21 journal work — independent.

## Notes

- **D7.3 orchestrator-commit pattern:** implementation + tests in the worktree,
  but DO NOT commit in the agent — orchestrator will inspect and commit.
- **HANDOFF.md section:** append "## m2-22 — coder — <ISO timestamp>" per Wave A template.
- **Latency:** `upcoming()` = one file read. <10ms wall-time. Surfacing compute
  is string ops only. Total budget impact: <15ms per turn.
- **Pre-build sanity check:** the parser MUST be tested against a fixture file
  committed to the repo (`tests/surfacing/fixtures/realistic-commitments.md`).
  Do NOT reach for `process.env.VAULT_PATH` in tests — keep them self-contained.
- **Surface order in the prompt string (locked):** `recall → journal → surfacing
  → conversation`. Surfacing applies whether or not recall/journal hit (independent).

## Definition of done

- [ ] All acceptance criteria checked above are met.
- [ ] All new tests pass; all 140 Wave B tests still pass.
- [ ] HANDOFF.md section written.
- [ ] No files touched outside scope.
- [ ] Branch `m2/22-unprompted-surfacing` exists with the work; no commits to main.
- [ ] Ready for orchestrator to inspect + commit + open PR.
