# DizyVoiceBot — STATUS

> Public 1-screen status. The vault's `Project/DizyVoiceBot/Status.md` is the detailed private mirror.

**Version:** v0.1.0-dev (M1 in progress — voice pipeline core)
**Last updated:** 2026-08-05

## What's running

- Nothing deployed yet (M3 = frontend, M4 = deploy). Backend pipeline works headlessly.

## What's next

- **M1 — Voice pipeline core** (in progress)
  - ✅ Wave 1: STT + TTS services merged
  - ✅ Wave 2: `/api/voice` endpoint + `/health` + Hermes integration tests merged
  - ⏳ Wave 3: #12 multi-turn conversation state
  - ⏳ Gate: #14 hermes-hud regression suite
  - ⏳ STOP 3: first live demo (headless backend → voice UI)

## Recent milestones

- **M0 — Scaffold + verify-the-loop** ✅ closed 2026-08-05, v0.0.0 tagged
- **M1 wave 1 (2026-08-05):** STT (#8) + TTS (#9) merged — 30 tests pass
- **M1 wave 2 (2026-08-05):** /api/voice (#11) + /health (#13) + Hermes tests (#15) merged — 72 tests pass

## Key findings (2026-08-05)

- **Latency mystery SOLVED:** MiniMax-M3 API quota exhausted (429) → Hermes hung 30-110s on retries. Voice worker now defaults to **deepseek-v4-flash** (`be863d4`). Measured warm chat **1.1s** vs 37s before. See `Project/DizyVoiceBot/Decisions.md` D7.5.
- **TTS real-network TTFB** 1.5–3s vs 600ms budget — genuine edge distance (Deepgram HK region), tolerated in pipeline budget. STOP 3 decision pending.

## Open questions

- Voice provider choice: confirmed cloud-first; Deepgram locked in STOP 2
- Domain name for production deploy: `voice.dizycow.com` proposed (M4)

## See also

- `PLAN.md` — milestone plan
- `CHANGELOG.md` — version history
- `Project/DizyVoiceBot/Status.md` — detailed vault-side status