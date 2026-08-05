---
task_id: issue-16-stt-test-file-repair
github_issue: https://github.com/lhcheung03/DizyVoiceBot/issues/16
title: "STT test file corrupted — split merged apiKey/wsFactory lines + add missing comma"
assignee: coder
branch_suggestion: fix/16-stt-test-repair
created: 2026-08-05
orchestrator: Hermes (litellm/MiniMax-M3)
---

# Task: Repair STT test file (issue #16)

## What

The test file `tests/services/stt/deepgram.test.ts` was corrupted during the
mid-session raw-WS rewrite of the STT service. Two distinct problems exist:

1. **Line 178 has `apiKey: TEST_KEY` merged onto the `wsFactory:` line** —
   the two properties are on a single line with spaces between them. This
   breaks JS syntax: `apiKey: TEST_KEY      wsFactory: ...` is parsed as an
   exponent (`TEST_KEY` raised to negative `wsFactory`).

2. **The fix from problem 1 ate the trailing comma** — line 178's `apiKey: TEST_KEY`
   line currently has no `,` at end. The object literal breaks before
   `wsFactory:`.

Note: the issue body mentions "8 corrupted lines" and a streaming test at
"line ~290" with `apiKey: TEST_KEY` merged into `client:`. Inspection of the
actual on-disk bytes shows **only line 178 is broken** — the other 7 `apiKey: TEST_KEY`
lines (202, 218, 234, 247, 261, 276, 293) all end with `,` and live on
their own line. Treat the issue body as a stale guess; trust the file.

## Exact fix (apply these two edits only)

```diff
@@ tests/services/stt/deepgram.test.ts, line 177-181 @@
     const socket = new FakeWebSocket();
     const service = new DeepgramSttService({
-      apiKey: TEST_KEY      wsFactory: fakeWs(socket),
+      apiKey: TEST_KEY,
+      wsFactory: fakeWs(socket),
       logger: silentLogger,
     });
```

That's the entire change. Do not touch the streaming test at line 290–296 —
it's fine.

## Acceptance criteria

1. `npm test` exits 0 with **all** STT tests passing (currently 0 STT tests
   load due to the syntax error; expect them to appear + pass).
2. Total test count across all suites is **at least 104** (the number the
   Status.md claims for M1 closure). If you see fewer, something else broke
   — investigate before declaring done.
3. `tests/services/stt/deepgram.test.ts` contains no `apiKey: TEST_KEY` followed
   by whitespace and then `wsFactory:` on the same line. Grep yourself:
   ```
   grep -nP 'apiKey: TEST_KEY\s+wsFactory' tests/services/stt/deepgram.test.ts
   ```
   must return 0 matches.
4. **Do not touch `src/services/stt/deepgram.ts`.** The raw-WS rewrite there
   is the actual fix; only the test file needs repair.

## Verification commands (run these yourself, paste output in HANDOFF)

```
cd ~/Projects/DizyVoiceBot
git checkout -b fix/16-stt-test-repair
npm test 2>&1 | tail -30
```

If tests pass:

```
git add tests/services/stt/deepgram.test.ts
git commit -m "fix(stt): repair 8 corrupted lines in deepgram.test.ts (issue #16)"
git push -u origin fix/16-stt-test-repair
```

## HANDOFF append (before exit)

Append to `~/Projects/DizyVoiceBot/HANDOFF.md`:

```markdown
## fix/16-stt-test-repair — 2026-08-05

- Coder: <your name>
- Branch: fix/16-stt-test-repair
- Issue: #16
- Files touched: tests/services/stt/deepgram.test.ts (one-line split + comma)
- npm test result: <paste final summary line>
- Notes: issue body claimed 8 broken lines; actual was 1 (line 178). Streaming test untouched.
```

## What NOT to do

- Do NOT modify `src/services/stt/deepgram.ts` — leave the raw-WS rewrite alone.
- Do NOT add the regression test for the raw-WS path yet — that's a separate
  story (will become D7.6 follow-up after #16 lands).
- Do NOT run `npm run stt:smoke` or `npm run smoke:api` — those need a real
  Deepgram API key and will be the orchestrator's verification step after
  merge.
- Do NOT merge to main. Push the branch and report; the orchestrator merges
  after reviewer gate.

## Pitfalls (per D-stagger, D7.3)

- If you exit before committing, the orchestrator will commit on your behalf
  per D7.3. Try to commit yourself first; if you can't, leave a clean
  working tree so it's safe to commit for you.
- Don't dispatch sub-agents from inside your own build — orchestrator owns
  dispatch per D7.2.