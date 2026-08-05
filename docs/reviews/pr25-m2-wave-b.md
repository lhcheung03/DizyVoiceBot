# Review — PR #25: M2/Story #21 — Journal ↔ Voice Integration

- **Branch:** m2/21-journal-voice-integration → main
- **Author:** opencode build (deepseek-v4-pro) — committed via D7.3 orchestrator-commit
- **Branch SHA:** 929af02 (impl) on top of brief commit 44c9a5e
- **Review date:** 2026-08-05
- **Reviewer:** orchestrator (Hermes, MiniMax-M3) — direct inspection per D-reviewer-baseline
  (reviewer subagent pattern post-PR#24: do not attempt baseline-diff against main
  worktree; verify diff-only)

## Verdict: **PASS** — ship-wave approved. Merge to main recommended.

## Acceptance check-list (against .opencode/tasks/m2-21-journal-integration.md)

| Acceptance criterion | Status | Evidence |
|---|---|---|
| `JournalDate` + `JournalSummary` types | ✅ | apps/server/src/journal/types.ts |
| `JournalReader` interface + `createVaultJournalReader` factory | ✅ | reader.ts exports both; `summary(date): Promise<string>` |
| Reads `Memory/journal.md` + `Memory/journal/YYYY-MM-DD_journal.md` | ✅ | reader.ts:readFileSafe + path construction logic; per-day file checked when relevant |
| Vault path from `VAULT_PATH` env OR `~/Documents/Ivan's Vault` | ✅ | reader.ts:resolveVaultRoot — calls `homedir()` at call time, not module load |
| Extracts headers + last user turn + commitments | ✅ | reader.ts regex set + extract() function |
| Cap at 1000 chars with `[…truncated]` marker | ✅ | `JOURNAL_SUMMARY_MAX_CHARS = 1000` + TRUNCATION_MARKER |
| Missing file → empty string (no throw) | ✅ | readFileSafe returns '' on ENOENT |
| NO new hermes method (inline file-read, fold into prompt) | ✅ | voice.ts: import is `JournalDate, JournalReader` — no hermes changes |
| `deps.journal?` seam on `VoiceRouteDeps` | ✅ | voice.ts diff lines 27, 70 |
| Trigger regex set in voice route | ✅ | JOURNAL_TRIGGERS const, 6 patterns |
| Date resolution (today / yesterday / last-7-days / YYYY-MM-DD) | ✅ | resolveJournalDate() function |
| Fold into prompt ONLY when matched + non-empty | ✅ | buildJournalPreamble — guards both |
| api-smoke wires the real reader | ✅ | api-smoke.ts diff imports + injects `createVaultJournalReader()` |

## Tests (140 total, 11 files)

| File | Tests | Status |
|---|---|---|
| tests/journal/reader.test.ts | 6 (stub-vault, missing file, 1000-char cap with marker, last-7-days, today, valid-YYYY-MM-DD) | ✅ |
| tests/api/voice-journal.test.ts | 8 (trigger match, non-match no-op, recall+journal stacked, journal-only, empty-vault no-op) | ✅ |
| All other suites (M1 + Wave A) | 123 | ✅ |

**137/3/140 total green.** +14 vs Wave A. 0 regressions.

## Scope check (D6 boundaries)

| Out-of-scope dir | Edit? |
|---|---|
| apps/server/src/hermes/** | ✅ untouched |
| apps/server/src/session/** | ✅ untouched |
| apps/server/src/services/** | ✅ untouched |
| docs/reviews/** | only review doc added |
| .opencode/ (excluding tasks/) | ✅ untouched |
| .github/** | ✅ untouched |
| vault journal files | ✅ not written (read-only by design) |

## Tests-runs-fresh (verified post-implementation, not just subagent report)

`npm test` in worktree: 11 test files, 137 passed | 3 skipped (140), 7.73s duration.

## Boundary regression notes

- No new top-level deps. Hand-rolled frontmatter skip with regex (`^---\n[\s\S]*?\n---\n`).
- `package.json` adds 1 npm script `smoke:journal` (no dep changes).
- 1 new file `apps/server/scripts/journal-smoke.ts` — bonus smoke harness, not in brief
  but scoped under `apps/server/scripts/**` which is coder-owned and reinforces D6.

## Concerns / non-blockers

1. **Trigger false-positive risk** — `JOURNAL_TRIGGERS` includes `/what.*journal.*today/i`
   which could match "what was in the news today". Mitigation: it FOLDS INTO the prompt
   rather than REPLACING; Hermes ignores irrelevant `[system: journal: …]` content.
   Future tightening: per-wave review based on real usage.
2. **Schedule-on-last-7-days** — `JournalDate` enum includes `last-7-days`. Reader
   extracts journal.md content (rolling log already covers ~14 days). Sufficient
   for v1; semantic search across older history is M3+ stretch.
3. **Typecheck debt** — 10 pre-existing errors in `apps/server/src/hermes/manager.ts`
   + scripts (chat-params shape, etc.). Unchanged from main, NOT introduced by
   this PR. Belongs in M5 reliability hardening. Non-blocking.

## Decision

**PASS.** Merge to main. Close #21 via squash. After merge, advance board
(#21 → Done) and stop here for Wave C decision.

---

*Reviewer: orchestrator (Hermes, MiniMax-M3), 2026-08-05 — direct inspection per D-reviewer-baseline*
