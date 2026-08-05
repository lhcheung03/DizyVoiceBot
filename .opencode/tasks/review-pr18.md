---
task_id: review-pr18-smoke-budget
github_pr: https://github.com/lhcheung03/DizyVoiceBot/pull/18
title: "Review PR #18 — soften api-smoke audio-path budget to 5000ms"
assignee: reviewer
created: 2026-08-05
orchestrator: Hermes (litellm/MiniMax-M3)
---

# Task: Review PR #18 (api-smoke audio-path budget softening)

## What

PR #18 applies D7.4's soft-budget pattern to the api-smoke audio-path assertion in `apps/server/scripts/api-smoke.ts`. Single file, 10/-3.

Changes:
- New constant `AUDIO_BUDGET_SOFT_MS = 5000`
- New constant `STRICT = process.env.STRICT_LATENCY === "1"`
- New constant `AUDIO_BUDGET_MS = STRICT ? LATENCY_BUDGET_MS : AUDIO_BUDGET_SOFT_MS`
- Audio-path assertion now uses `AUDIO_BUDGET_MS`
- Logs soft-budget warning when `!STRICT && audioTotalMs > LATENCY_BUDGET_MS`

## Your job (reviewer gate per Workflow.md STOP 5)

1. **Read the PR diff** end-to-end (`gh pr diff 18 --repo lhcheung03/DizyVoiceBot`).
2. **Verify the change is correct** — specifically check:
   - `AUDIO_BUDGET_MS` correctly resolves to 5000 in default mode, 4000 in STRICT mode
   - The soft-budget warning only fires when `!STRICT && audioTotalMs > LATENCY_BUDGET_MS` (i.e., not in strict mode AND over the original 4000ms)
   - The hard fail only fires when `audioTotalMs >= AUDIO_BUDGET_MS` (so >5000 in default mode fails, >4000 in strict mode fails)
3. **Read the corresponding D7.4 entry** in `Decisions.md` to confirm pattern consistency (TTS test budget already uses this pattern).
4. **No need to run smoke** — orchestrator already verified locally (text 2610ms, audio 4651ms within soft budget, transcript "Hello, world." matches fixture).
5. **Boundary check:** confirm `src/**`, `tests/**`, other smoke scripts (`stt:smoke`, `tts:smoke`, `hermes:smoke`, `health:smoke`) untouched.
6. **Note the orchestrator-commit fallback** — branch was committed by Hermes because the coder subagent exited before committing (got stuck probing for API key in a shell context where it wasn't present). See commit message + HANDOFF for attribution.
7. **Post verdict on PR #18** as a comment.
8. **Write a review note** to `docs/reviews/pr18-smoke-budget.md`.

## Acceptance criteria for PASS

- [ ] Diff is the 10/-3 described above (no scope creep)
- [ ] Constants + assertion logic correctly mirror D7.4's pattern
- [ ] `STRICT_LATENCY` env var gating works as described
- [ ] No out-of-scope files touched
- [ ] HANDOFF.md entry present (orchestrator will append this if missing — call it out as MINOR if so)

## Verdict format

Post on PR as a comment:

> ## Reviewer verdict: PASS | FAIL
>
> **Evidence:**
> - diff: <paste summary line>
> - boundary check: clean / <list>
> - D7.4 pattern consistency: confirmed
>
> **BLOCKER:** none / <list>
>
> **MINOR:** <list or "none">

## Pitfalls

- `bash: deny` per your config — use `gh pr comment` for the PR reply; do not edit repo files except the review note in `docs/reviews/**`.
- Don't dispatch sub-agents from inside your reviewer context.