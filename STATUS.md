# DizyVoiceBot — STATUS

> Public 1-screen status. The vault's `Project/DizyVoiceBot/Status.md` is the detailed private mirror.

**Version:** v0.2.0-dev (M1 CLOSED — voice pipeline core)
**Last updated:** 2026-08-05

## What's running

- Backend voice pipeline complete (headless): STT → Hermes → TTS with session memory. Frontend = M3.

## What's next

- **STOP 3 live demo** — first talk-to-secretary (headless `/api/voice`)
- **M2 — Conversation memory + secretary features** (backlog, issue #3)
- M3 frontend · M4 deploy · M5 reliability

## Milestones

- **M0 — Scaffold + verify-the-loop** ✅ closed 2026-08-05, v0.0.0 tagged
- **M1 — Voice pipeline core** ✅ **CLOSED 2026-08-05**, v0.1.0-dev
  - All 7 stories merged: STT, TTS, Hermes worker + tests, `/api/voice`, `/health`, multi-turn state, regression gate
  - **104 tests pass / 1 skipped** (7.7s runtime)
  - Gate verdict: **PASS** (docs/reviews/M1-gate.md)
  - Latency fixed: voice worker → deepseek-v4-flash (warm chat 1.1s)

## Key findings (2026-08-05)

- **Latency mystery SOLVED:** MiniMax-M3 API quota exhausted (429) → Hermes hung 30-110s on retries. Voice worker now defaults to **deepseek-v4-flash**. Warm chat **1.1s**. See `Project/DizyVoiceBot/Decisions.md` D7.5.
- **TTS real-network TTFB** 1.5–3s vs 600ms budget — edge distance (Deepgram HK region), tolerated. STOP 3 decision.

## See also

- `PLAN.md` — milestone plan
- `CHANGELOG.md` — version history
- `Project/DizyVoiceBot/Status.md` — detailed vault-side status