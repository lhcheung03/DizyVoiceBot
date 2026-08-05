# Reviewer task — M1 hermes-hud regression suite

## Context

DizyVoiceBot M1 — Voice pipeline core. The hermes-hud project was abandoned in part because of accumulated failure modes. We've documented 7 of them in `repo/AGENTS.md` and the hermes-hud skill. **This is the regression suite that prevents the same problems from shipping in DizyVoiceBot.**

This is the M1 gate (STOP 3 = LIVE DEMO with Ivan). Reviewer writes the suite and the gate PASS/FAIL verdict.

## Acceptance criteria

- [ ] Regression test file at `tests/regression/hermes-hud-failures.test.ts` covering all 7 carry-over failure modes from `repo/AGENTS.md`:

  1. **Python stdout buffering kills TTS calls** — verify the persistent worker uses line-buffered JSON-RPC, NOT raw stream events (mock a scenario where stdout is fully buffered; assert no hang)
  2. **Deepgram TTS REST-not-SDK** — verify the TTS service uses raw `fetch()` with `Authorization: Token <key>` header; assert the SDK's `speak()` method is NEVER called (grep test)
  3. **Audio format conversion (FFmpeg webm→wav)** — verify the `/api/voice` endpoint accepts webm/opus input and produces a wav STT call; assert STT receives 16kHz mono PCM
  4. **HTTPS required for browser mic** — verify Next.js dev config or production config requires HTTPS for non-localhost; assert dev config doesn't accidentally allow plain HTTP for mic APIs
  5. **Next.js dev-server hangs** — verify the project has a documented restart sequence in `repo/PUSH.md` or similar (if `PUSH.md` doesn't exist, create it with the front-3000-then-back-3001 pattern)
  6. **Port EADDRINUSE** — verify the project has restart scripts that explicitly `kill` + `sleep 1` before restart (or alternatively, document in PUSH.md)
  7. **Restart order (frontend 3000 FIRST, then backend 3001)** — verify `PUSH.md` documents this order

- [ ] Each test has a clear PASS/FAIL signal — no "may or may not work" outcomes
- [ ] Tests run as part of the standard test suite (vitest/jest config includes them)
- [ ] Total test runtime < 30 seconds (these are integration smoke tests, not deep)
- [ ] Verification report at `docs/reviews/M1-gate.md` with:
  - **PASS/FAIL verdict per failure mode**
  - Evidence: command output, file path, grep result
  - **Overall M1 verdict: PASS / FAIL**
  - If FAIL: list of BLOCKERs that must be fixed before M1 closes

## Files in scope

- Create: `tests/regression/hermes-hud-failures.test.ts`
- Create: `docs/reviews/M1-gate.md`
- Create (if missing): `repo/PUSH.md` (restart sequences + deploy runbook)

## Out of scope

- DO NOT modify the production source code — this is a test/verification story. If a regression is found, file it as a separate bug-fix story.
- DO NOT add tests beyond the 7 failure modes (M5 expands the suite)
- DO NOT test business logic (that's #8–#13's responsibility)

## Notes

- Owner: reviewer (opencode subagent, model `litellm/MiniMax-M3`)
- Estimated effort: 2–3 hours (writing the tests is faster; the verification report + PUSH.md may take longer)
- **This is the M1 close-out gate.** It must PASS before the M1 epic can be marked Done on the board.
- Reference: `repo/AGENTS.md` § Pitfalls (carry-over from hermes-hud, M1 will absorb)
- Reference: `~/.hermes/skills/productivity/hermes-hud/SKILL.md` § Pitfalls (canonical source of the 7 failure modes)

## Output contract

`docs/reviews/M1-gate.md` must include:

```markdown
# M1 Gate Review — <YYYY-MM-DD>

**Reviewer:** reviewer (litellm/MiniMax-M3)
**Verdict:** **PASS** / **FAIL**

## Per-failure-mode results

### 1. Python stdout buffering
- Status: PASS / FAIL
- Evidence: <one line>

### 2. Deepgram TTS REST-not-SDK
...

## Overall

- Tests run: <N>
- Tests passed: <N>
- Tests failed: <N>
- Wall-clock: <N>s

## Verdict

PASS — M1 closes
or
FAIL — blocking issues:
- [ ] <issue 1>
- [ ] <issue 2>
```