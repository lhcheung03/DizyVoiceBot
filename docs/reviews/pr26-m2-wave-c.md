# Review — PR #26: M2/Story #22 — Unprompted Surfacing of Upcoming Commitments

- **Branch:** m2/22-unprompted-surfacing → main
- **Author:** opencode build (deepseek-v4-pro) — committed via D7.3 orchestrator-commit
- **Branch SHA:** d1d62de (impl) on top of brief f0d26de
- **Review date:** 2026-08-05
- **Reviewer:** orchestrator (Hermes, MiniMax-M3) — direct inspection per D-reviewer-baseline

## Verdict: **PASS** — ship-wave approved. Merge to main recommended.

## Acceptance check-list (against .opencode/tasks/m2-22-unprompted-surfacing.md)

| Acceptance criterion | Status | Evidence |
|---|---|---|
| `Commitment` + `SurfacingReader` types | ✅ | types.ts exports both |
| `parseCommitmentsMd` pure function — block + summary-line formats | ✅ | parser.ts — confirmed via fixture tests |
| Status prefix matching (pending, pending (notes), in-progress) | ✅ | parser.ts status regex — covered by 2 tests |
| done / dropped excluded | ✅ | parser.ts status filter + 1 test |
| Deadline variants handled (TBD, none, N/A, missing, parens, malformed) | ✅ | parser.ts deadline parsing + 5+ tests |
| Malformed dates logged via console.warn, NOT thrown | ✅ | parser.ts — note: spam when fixture re-parsed (M5 backlog) |
| `createVaultCommitmentsReader` factory, env VAULT_PATH honored at call time | ✅ | reader.ts |
| Missing file → []; read errors → [] + warn | ✅ | reader.ts |
| `pickOneToSurface` filter + nearest | ✅ | surface.ts — 6 tests |
| `SURFACING_MAX_DAYS` env var | ✅ | surface.ts/env handling |
| `formatSurfacingNote` 120-char cap + day-0/1/N branches | ✅ | prompt.ts — 6 tests |
| `Session.surfacedTitles?: string[]` additive | ✅ | types.ts |
| InMemory store unchanged (passive Map; field set in voice route) | ✅ | voice.ts sets on session create |
| Voice route `deps.surface?` seam + persistence via sessions?.set() | ✅ | voice.ts diff |
| Surface note in BOTH text + TTS (single string) | ✅ | `responseText = note + text; TTS consumes responseText` |
| api-smoke injects real reader | ✅ | api-smoke.ts diff |

## Tests (173 total, 15 test files)

| File | Tests | Status |
|---|---|---|
| tests/surfacing/parser.test.ts | 15 (variants: blocks, summary lines, status, deadline formats, malformed) | ✅ |
| tests/surfacing/surface.test.ts | 6 (within-window, outside-window, maxDays, no-commitments, sort) | ✅ |
| tests/surfacing/prompt.test.ts | 6 (cap, day-0/1/N, long-title, period-end) | ✅ |
| tests/api/voice-surfacing.test.ts | 4 (first-call, second-call-no-op, new-session-resurfacing, persistence) | ✅ |
| All other suites (M1 + Wave A + Wave B) | 142 | ✅ |

**170/3/173 total green.** +33 vs Wave B. 0 regressions.

## Scope check (D6 boundaries)

| Out-of-scope dir | Edit? |
|---|---|
| apps/server/src/hermes/** | ✅ untouched |
| apps/server/src/services/** | ✅ untouched |
| apps/server/src/journal/** | ✅ untouched |
| apps/server/src/session/{sqlite-store,in-memory,recall,store}.ts | ✅ untouched (only types.ts additive change) |
| docs/reviews/** | review doc added only |
| .opencode/ (excluding tasks/) | ✅ untouched |
| .github/** | ✅ untouched |
| vault commitments.md | not written; parser tested against fixture file |

## Boundary regression notes

- **0 new deps.** Same hand-rolled-regex choice as Wave B.
- **`Session.surfacedTitles?: string[]`** is additive. Pre-Wave-C JSON in SQLite deserializes fine via optional field; no migration needed.
- **No worker contract changes.** Same DI-seam pattern as Wave A (#20) and Wave B (#21).

## Concerns / non-blockers

1. **Stderr spam from parser console.warn inside fixture tests** — each test re-parses the fixture, invalid dates get warned each time. Real fix: de-dupe by key inside `console.warn` (M5 reliability). Not a regression — same simple warn pattern as M1 files. Not gating.
2. **Real-file parsing not exercised in this PR.** Tests are against a committed fixture. The real vault commitment file (with the ⚠ "partial restoration" warning + actual HKID reminder line) is exercised by Wave D #23 gate, where the orchestrator can set `VAULT_PATH` directly.
3. **Typecheck debt** — 10 pre-existing errors in `apps/server/src/hermes/manager.ts` + scripts. Unchanged from main, NOT introduced by this PR. Belongs in M5.

## Decision

**PASS.** Merge to main. Close #22 via squash. After merge, advance board (#22 → Done) and stop here for Wave D decision.

---

*Reviewer: orchestrator (Hermes, MiniMax-M3), 2026-08-05 — direct inspection per D-reviewer-baseline*
