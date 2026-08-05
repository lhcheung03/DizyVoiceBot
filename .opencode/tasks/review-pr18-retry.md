---
task_id: review-pr18-retry
github_pr: https://github.com/lhcheung03/DizyVoiceBot/pull/18
title: "Review PR #18 (re-dispatch, tighter scope)"
assignee: reviewer
created: 2026-08-05
orchestrator: Hermes (litellm/MiniMax-M3)
---

# Task: Review PR #18 (retry, narrow scope)

Previous dispatch timed out mid-investigation. Tighten scope: the diff is small and verified.

## What

PR #18: `apps/server/scripts/api-smoke.ts` — 10 lines added, 3 removed. Adds D7.4-style soft budget (5000ms default, 4000ms under `STRICT_LATENCY=1`) + warning log for soft-budget overruns.

## Your job (RE-READ this brief, not the prior one)

1. **Read the diff:** `gh pr diff 18 --repo lhcheung03/DizyVoiceBot -- apps/server/scripts/api-smoke.ts`
2. **Verify pattern match with D7.4:** Read D7.4 in `Decisions.md` (lines ~272–287) — confirms the TTS test already uses `<5000ms` soft + `<600ms` strict via `STRICT_LATENCY=1`. This PR mirrors that pattern.
3. **Skip:** Don't read HANDOFF.md entries, don't read PR #17 review, don't read the previous reviewer brief — focus on the 1-file diff.
4. **Post a verdict comment** on PR #18: PASS or FAIL with evidence. Keep it short.
5. **Write `docs/reviews/pr18-smoke-budget.md`** with verdict + 1-line evidence.

## Acceptance

- [ ] diff matches described 10/-3
- [ ] `AUDIO_BUDGET_MS` correctly: 5000 default, 4000 under STRICT
- [ ] Soft-budget warning only fires when `!STRICT && audioTotalMs > LATENCY_BUDGET_MS`
- [ ] No `src/**` or `tests/**` touched
- [ ] Verdict posted on PR + doc written

## Verdict format (be terse)

```
## Reviewer verdict: PASS | FAIL

- diff: <10/-3 or whatever it is>
- D7.4 pattern: confirmed
- boundary check: clean
- BLOCKER: none | <list>
- MINOR: none | <list>
```

Do not narrate. Post the verdict, write the doc, report back.