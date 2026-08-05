# PR #17 Review — STT test rewire to raw-WS wsFactory seam

**Date:** 2026-08-05
**Reviewer:** reviewer (litellm/MiniMax-M3)
**PR:** https://github.com/lhcheung03/DizyVoiceBot/pull/17
**Issue:** #16 (STT test repair)
**Verdict:** **PASS**

## Scope

Branch `fix/16-stt-test-repair` (head `7039b04`). The PR diff contains exactly
3 files:

- `tests/services/stt/deepgram.test.ts` — 5 one-shot `transcribe()` tests
  rewired from `client.listen.v1.connect` (FakeSocket) → `wsFactory`
  (new `FakeWebSocket` + `fakeWs()` helper, `TEST_KEY` const);
  `sendKeepAlive()` no-op added to streaming-path FakeSocket.
- `src/services/stt/deepgram.ts` — the raw-WS rewrite (previously uncommitted
  in the working tree) committed so the branch is self-consistent. This is the
  actual D7.6 fix: one-shot path now drives a raw WebSocket instead of the SDK
  socket that never opens.
- `.opencode/tasks/fix-16-stt-test-repair.md` — coder task brief.

## Evidence

### npm test

```
Test Files  7 passed (7)
     Tests  102 passed | 3 skipped (105)
   Start at  16:12:45
   Duration  7.75s
```

- Total 105 ≥ 104 (the Status.md M1-close claim).
- **All 8 STT tests pass** (`tests/services/stt/deepgram.test.ts (8 tests)`).
- 3 skipped vs the PR body's "104 passed | 1 skipped": my env has no
  `DEEPGRAM_API_KEY` (skips 2 real-network TTS tests) and no `HERMES_E2E`
  (skips 1 real-worker Hermes test). Pass/skip split is env-dependent;
  total is stable at 105.

### grep (syntax-clean check)

```
grep -nE 'apiKey: TEST_KEY[[:space:]]+wsFactory' tests/services/stt/deepgram.test.ts
# → exit 1, 0 matches
```

All 7 `apiKey: TEST_KEY,` occurrences are single-line, comma-terminated.
No merged property lines, no missing commas.

### raw-WS protocol check (`transcribeBuffer`, src/services/stt/deepgram.ts:288–411)

- URL params: model, encoding, sample_rate, smart_format, punctuate,
  interim_results, language (conditional) — all present. ✓
- Audio chunks sent via `ws.send(chunk)`; then `CloseStream` (NOT Finalize). ✓
  (Finalize is only for mid-stream VAD; documented inline with Deepgram docs link.)
- KeepAlive every 3s as belt-and-suspenders, `clearInterval` on settle. ✓
- Resolves on `is_final`/`speech_final`/`from_finalize`; accumulated finals on
  clean close. ✓
- Close code `1008` → `AuthError`; otherwise `SttNetworkError(code=…)`. ✓

### Boundary check

No changes to `src/services/tts/**`, `src/hermes/**`, `src/api/**`,
`docs/research/**`. Clean.

### Hand-off check

`HANDOFF.md` has the section `## fix/16-stt-test-repair — 2026-08-05` with
correct title + content (files touched, npm test result, notes). Note: the
append is **uncommitted** in the local working tree — not part of PR head
`7039b04`. Flagged as MINOR; orchestrator to commit on merge per D7.3.

## Verdict

**PASS**

**BLOCKER:** none

**MINOR:**
- `src/services/stt/deepgram.ts:308` — `const authHeader = \`Token ${this.apiKey}\`;`
  is dead code (the default `wsFactory` already applies the header). Remove or use.
- HANDOFF.md append is uncommitted (see above).
- Stray untracked `orker-latency-test.py` (0-byte) in repo root — clean up.

## Note for future (D7.6 / next milestone)

The raw-WS path — KeepAlive emission and the `1008 → AuthError` branch — is
currently only covered indirectly by the happy-path rewiring. A targeted
regression test asserting KeepAlive frames are sent and a close-code-1008
AuthError case would harden the D7.6 follow-up story.

`typecheck` was run: no errors in `src/services/stt/**`. (Pre-existing errors
in `apps/server/src/hermes/manager.ts` / smoke scripts are outside this PR's
scope.)
