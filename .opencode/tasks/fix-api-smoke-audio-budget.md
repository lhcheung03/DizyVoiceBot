---
task_id: soften-api-smoke-audio-budget
github_issue: (none — M1 closure follow-up)
title: "Soften /api/voice audio-path budget to 5000ms (D7.4-style: strict mode behind env var)"
assignee: coder
branch_suggestion: fix/api-smoke-audio-budget
created: 2026-08-05
orchestrator: Hermes (litellm/MiniMax-M3)
---

# Task: Soften api-smoke audio-path latency budget

## What

`apps/server/scripts/api-smoke.ts` currently asserts `audio path < 4000ms`. STOP 3 live demo run (2026-08-05) hit 4407ms (407ms over) on a real run due to TTS TTFB variance (Deepgram HK region edge distance). D7.4 already documented this variance (1.5–3s TTFB) and softened the TTS test budget to `<5000ms` with strict mode (`<600ms`) gated on `STRICT_LATENCY=1`.

Apply the same pattern to the api-smoke audio path:

1. **Default budget**: bump from `4000` to `5000` for the audio-path latency assertion
2. **Strict mode**: if `STRICT_LATENCY=1`, keep budget at `4000` for tight CI/staging gates
3. **Text-path budget**: keep at `4000` (already passes reliably per STOP 3 run)
4. **Log**: when running in non-strict mode and audio exceeds 4000ms but stays under 5000ms, print a clear message: `[api-smoke] audio path latency ${ms}ms (over soft budget 4000, within 5000 tolerance — TTS TTFB variance, D7.4)`

## Exact change

In `apps/server/scripts/api-smoke.ts`:

```ts
const LATENCY_BUDGET_MS = 4_000;
const AUDIO_BUDGET_SOFT_MS = 5_000;
const STRICT = process.env.STRICT_LATENCY === "1";
const AUDIO_BUDGET_MS = STRICT ? LATENCY_BUDGET_MS : AUDIO_BUDGET_SOFT_MS;
```

Where the audio-path latency is currently asserted (`SMOKE FAIL: audio path took ${...}ms — exceeded ${LATENCY_BUDGET_MS}ms budget`), update:

- use `AUDIO_BUDGET_MS` instead of `LATENCY_BUDGET_MS`
- if `audioTotalMs > LATENCY_BUDGET_MS && audioTotalMs <= AUDIO_BUDGET_MS` and not STRICT: print a warning instead of failing

## Acceptance criteria

1. `npm run smoke:api` exits 0 with the STOP 3 audio-path content (transcript "Hello, world.", valid WAV) under the new 5000ms budget
2. With `STRICT_LATENCY=1 npm run smoke:api`, behavior is unchanged from the 4000ms assertion (still fails on >4000ms)
3. No changes to other scripts or tests
4. No changes to `src/**` (coder boundary per D6)

## Files in scope

- `apps/server/scripts/api-smoke.ts` — only

## Out of scope

- `src/**`, `tests/**`, other smoke scripts (`stt:smoke`, `tts:smoke`, `hermes:smoke`, `health:smoke`)
- Don't change the text-path budget (it already passes)
- Don't touch the TTS test assertion (D7.4 already handled that)

## Verification

```
cd ~/Projects/DizyVoiceBot
git checkout -b fix/api-smoke-audio-budget
npm run smoke:api 2>&1 | tail -25
```

Expected: `audio path` line shows latency, then a PASS summary (no `SMOKE FAIL`).

```
STRICT_LATENCY=1 npm run smoke:api 2>&1 | tail -25
```

Expected: behavior unchanged from before — still fails on >4000ms (we'll run this once to confirm the strict path works; it's fine if it fails here, since the audio spike was 4407ms which is over 4000).

## HANDOFF append

Append to `~/Projects/DizyVoiceBot/HANDOFF.md`:

```markdown
## fix/api-smoke-audio-budget — 2026-08-05

- Coder: <your name>
- Branch: fix/api-smoke-audio-budget
- Files: apps/server/scripts/api-smoke.ts
- npm run smoke:api: <PASS/FAIL>
- STRICT_LATENCY=1 npm run smoke:api: <PASS/FAIL — expected FAIL on >4000ms>
- Notes: applies D7.4 pattern to api-smoke audio path
```

## Pitfalls

- Don't change other smoke scripts.
- Don't modify src/.
- Don't merge to main; orchestrator merges after review.
- If you exit before committing, orchestrator commits per D7.3.