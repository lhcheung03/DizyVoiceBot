# Coder task — M2/Wave B: Journal cron ↔ voice integration (issue #21)

## Context

M1 ships `/api/voice` with STT → Hermes → TTS + multi-turn session state. M2/Wave A
(PR #24, merged `1de3e26`) shipped SQLite SessionStore + cross-session recall.
Wave B (this) wires the voice pipeline to Ivan's vault journal so the secretary
can answer "what did we talk about today?" and reference journal entries in
conversation.

The vault journal has 3 entry points: `Memory/journal.md` (append-only session log,
~3-week rolling window, auto-rotated to `journal.archive.md`), `Memory/journal/INDEX.md`
(short index), `Memory/journal/YYYY-MM-DD_journal.md` (per-day deep dives). The
11pm HKT cron is the **sole writer** to these files; voice only reads.

Wave C (#22, commitments surfacing) depends on this story landing first per the
refinement — surfacing "today's journal" becomes trivial once the voice loop can
summarize on demand.

## Scope decision (locked)

**Read-only**: voice reads the journal on demand. No writes from voice. No LLM
summarization this wave — extractive summary (section headers + last user/assistant
turns + open commitments mentioned) capped at ~1000 chars. Semantic summarization
is M3+ stretch per the issue body.

## Acceptance criteria — #21

- [ ] New file `apps/server/src/journal/types.ts`: export `JournalDate =
  'today' | 'YYYY-MM-DD' | 'last-7-days'`; export `JournalSummary` type
  `{ header: string; lastTurn: string; commitments: string[]; raw: string }`.
- [ ] New file `apps/server/src/journal/reader.ts`: export `JournalReader`
  interface `{ summary(date: JournalDate): Promise<string> }` and
  `createVaultJournalReader(options)` factory.
  - Reads `Memory/journal.md` (rolling log) + `Memory/journal/YYYY-MM-DD_journal.md`
    if `date` is specific day or `today`. Falls back to empty string when files
    don't exist.
  - **Vault root** comes from `process.env.VAULT_PATH ?? "~/Documents/Ivan's Vault"`
    (resolve `~` at call time, not at process start — env may change in tests).
  - Extract per-day or last-7-days: section headers (`## …`), last user message
    in each session, any `### [... YYYY-MM-DD HH:MM]` headers from journal.md.
  - Cap output at **1000 chars**. Truncate, never omit; append `[…truncated]`
    marker if hit.
  - Missing files → return empty string (no throw, no 5xx).
- [ ] New file `apps/server/src/journal/index.ts`: barrel re-export.
- [ ] **No new hermes method.** The issue body references `hermes.journalSummary(...)`
  but that's a Hermes Agent concept, not a Hermes Worker concept. The voice route
  should NOT add a per-session tool call — *summerize inline from the vault file*
  before calling Hermes. This keeps the worker contract unchanged and avoids
  re-dispatching for what's already a file-read.
- [ ] `apps/server/src/routes/voice.ts` (edit): add `journal?: JournalReader` to
  `VoiceRouteDeps`. In the route handler, **after** cross-session recall
  (`deps.recall(...)`) and **before** `buildContextPrompt(...)`:
  - Match `userText` against the trigger patterns: `what did we talk about today`,
    `summarize.*yesterday`, `what's in.*journal`, `what.*journal.*today`,
    `today's journal`. Case-insensitive substring/regex match.
  - When matched: `const journal = await deps.journal?.summary(date) ?? '';`
    where `date = 'today'` unless user explicitly said 'yesterday'/'last-7-days'
    → then map to that enum.
  - Fold into prompt ONLY when non-empty: prepend `[system: journal: <summary>]`
    alongside the recall preamble (same system-context shape).
  - Non-matched queries: `journal = ''`, no prompt injection. (Constant cost is
    a no-op empty string; this preserves latency budget.)
- [ ] `apps/server/scripts/api-smoke.ts` (edit): instantiate a `JournalReader`
  pointed at the real vault root (default), inject into the voice route. Add
  a `npm run smoke:journal` script (or extend `smoke:api`) that fires
  `POST /api/voice {"text": "what did we talk about today?"}` and asserts the
  response text or hermes-prompt contains a recognizable journal fragment.

## Acceptance criteria — #21 (tests)

- [ ] `tests/journal/reader.test.ts`: stub `VAULT_PATH` to a temp dir with a fake
  `journal.md` containing 3 known sessions → assert `summary('today')` returns
  header lines + last-user-turn fragments; cap-at-1000 enforced with a 2KB stub
  (truncation marker present); missing file → empty string; bad date string →
  empty string (no throw).
- [ ] `tests/api/voice-journal.test.ts`: instantiate a `voice router` with
  a stubbed `JournalReader` (returns a known string). Hit
  `POST /api/voice {"text": "what did we talk about today?"}`. Assert the
  outbound `sendMessage` prompt contains BOTH the recall preamble shape
  AND `[system: journal: <stub>]` prefix. Then hit a non-journal query
  (`"what's the weather"`) → assert no `[system: journal:` prefix.
- [ ] All M1 + M2/Wave A tests stay green. Total target: **137 pass / 3 skipped (140)**
  (Wave B adds 14 net tests, ~1 file).

## Files in scope (D6 boundaries)

- ADD: `apps/server/src/journal/{types.ts,reader.ts,index.ts}`
- ADD: `tests/journal/reader.test.ts`
- ADD: `tests/api/voice-journal.test.ts`
- EDIT: `apps/server/src/routes/voice.ts` (deps.journal + fold into prompt)
- EDIT: `apps/server/scripts/api-smoke.ts` (instantiate + inject JournalReader)
- EDIT: `package.json` (only if you need a new dep — `gray-matter` for frontmatter
  parsing is one option, OR parse the YAML header yourself with a tiny regex; the
  journal is well-structured enough that hand-rolled parsing beats a dep here)

## Files OUT of scope

- **Voice writes to the journal** — cron stays the sole writer. Story is read-only.
- **`hermes.journalSummary(...)`** — no new worker method; do NOT add. The voice
  route reads the journal file and folds into the prompt, that's it. Adding a
  worker tool call would re-dispatch per call → 1s+ added latency → blows budget.
- **`Memory/journal.md` format / cron** — neither touched.
- **`Memory/_quick.md` or `AGENTS.md`** — not touched.
- **`apps/server/src/hermes/manager.ts`** — out of scope (the typecheck debt
  stays an M5 problem).
- **Semantic / LLM summarization** — M3+ stretch, not here.
- **#22 commitments surfacing** — separate wave.

## Notes

- **D7.3 orchestrator-commit pattern:** implementation + tests in the worktree,
  but DO NOT commit in the agent — orchestrator will inspect and commit. Same
  pattern as Wave A.
- **HANDOFF.md section:** append "## m2-21 — coder — <ISO timestamp>" per the
  Wave A template.
- **Latency budget:** `journal?.summary()` is a file read. Use `fs/promises`
  readFile. No need to cache for v1 (single call per `/api/voice`). Expected
  wall-time: <5ms for typical journal.md size.
- **Trigger-pattern matching:** keep it narrow + literal. Don't get clever with
  NLP — the issue says "voice query like 'what did we talk about today?'", so
  match exactly that phrase + 2-3 obvious variants. False positives (a user says
  "what was in the news today" gets matched → fold journal is a real risk) are
  mitigated by the FOLD-into-prompt-not-replace pattern: if there's nothing
  relevant in today's journal, Hermes ignores the system context and answers the
  user normally.
- **Vault path resolution:** use `path.resolve` + `os.homedir` at call time, not
  at module load time. env must be honored.
- **No new top-level dep required.** Hand-roll the YAML frontmatter skip with
  a regex (frontmatter is `^---\n.*?\n---\n` at file top). If you find yourself
  reaching for `gray-matter`, stop — the journal is simple enough.

## Definition of done

- [ ] All acceptance criteria checked above are met.
- [ ] All new tests pass; all 126 Wave A tests still pass.
- [ ] HANDOFF.md section written.
- [ ] No files touched outside scope.
- [ ] Branch `m2/21-journal-voice-integration` exists with the work; no commits
  to main.
- [ ] Ready for orchestrator to inspect + commit + open PR.
