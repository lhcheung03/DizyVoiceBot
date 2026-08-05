---
task_id: review-pr17-stt-test-repair
github_pr: https://github.com/lhcheung03/DizyVoiceBot/pull/17
github_issue: https://github.com/lhcheung03/DizyVoiceBot/issues/16
title: "Review PR #17 — STT test rewire to raw-WS wsFactory seam"
assignee: reviewer
created: 2026-08-05
orchestrator: Hermes (litellm/MiniMax-M3)
---

# Task: Review PR #17 (issue #16 — STT test rewire)

## What

PR #17 closes issue #16. Branch `fix/16-stt-test-repair` (commit `7039b04`)
+ HANDOFF append. Two files:

- `tests/services/stt/deepgram.test.ts` — rewired 5 one-shot tests from
  `client.listen.v1.connect` (FakeSocket) → `wsFactory` (new FakeWebSocket +
  `fakeWs()` helper, TEST_KEY const); added `sendKeepAlive()` no-op to
  FakeSocket; streaming test untouched.
- `src/services/stt/deepgram.ts` — committed the existing uncommitted
  raw-WS rewrite in the working tree so the branch is self-consistent.
  This is the D7.6 fix (raw-WS bypass of broken SDK socket). Content
  not changed beyond what was already on disk.

## CI

Already green: `noop  pass  7s`.

## Your job (reviewer gate per Workflow.md STOP 5)

1. **Read the PR diff** end-to-end (`gh pr diff 17 --repo lhcheung03/DizyVoiceBot`).
2. **Run `npm test`** yourself in the repo — confirm 104+ pass.
3. **Verify the test file is syntactically clean** — no merged property lines,
   no missing commas. Grep yourself:
   ```
   grep -nP 'apiKey: TEST_K...wsFa...ory' tests/services/stt/deepgram.test.ts
   ```
   must return 0 matches.
4. **Verify the raw-WS service path is sound** — read
   `src/services/stt/deepgram.ts` lines ~280–320 (the new `transcribeBuffer`).
   Specifically check:
   - URL params (model, encoding, sample_rate, smart_format, punctuate)
   - Send audio chunks → `CloseStream` (not Finalize)
   - KeepAlive every 3s as belt-and-suspenders
   - Resolves on is_final/speech_final/from_finalize; 1008 → AuthError
5. **Boundary check:** confirm `src/services/tts/**`, `src/hermes/**`,
   `src/api/**`, `docs/research/**` untouched.
6. **Hand-off check:** verify `HANDOFF.md` has a new section with the
   correct title + content.
7. **Comment on the PR** with PASS / FAIL verdict. If FAIL: list BLOCKER
   items (must-fix to merge) + MINOR items (nice-to-have, can merge anyway).
8. **Write a review note** to `docs/reviews/pr17-stt-test-repair.md` with
   your verdict, evidence (npm test output, grep results), and any
   concerns for future work.

## Acceptance criteria for PASS

- [ ] `npm test` passes with ≥104 tests (the Status.md claim)
- [ ] All 8 STT tests pass
- [ ] No `apiKey: TEST_K...wsFa...ory` merged lines anywhere
- [ ] `transcribeBuffer` in `src/services/stt/deepgram.ts` follows the
      documented raw-WS protocol (CloseStream, KeepAlive, etc.)
- [ ] No out-of-scope files touched
- [ ] HANDOFF.md entry present and complete
- [ ] PR comment posted on GitHub with verdict + evidence

## Verdict format

Post on PR as a comment:

> ## Reviewer verdict: PASS | FAIL
>
> **Evidence:**
> - npm test: <paste summary line>
> - grep: 0 matches
> - boundary check: clean
>
> **BLOCKER:** none / <list>
>
> **MINOR:** <list or "none">
>
> **Note for future:** <any concerns for D7.6 follow-up / next milestone>

## Pitfalls (per D-stagger, D7.3)

- This is a `bash: deny` agent. You can READ but not WRITE outside
  `docs/reviews/**`. Use `gh pr comment` for the PR reply; do not edit
  repo files except the review note.
- Don't dispatch sub-agents from inside your reviewer context — orchestrator
  owns dispatch.