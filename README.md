# DizyVoiceBot

> A voice chat interface for Hermes Agent. Push-to-talk, low-latency, persistent memory. Replacement for the abandoned `hermes-hud` prototype.

**Status:** M1 in progress — voice pipeline core (waves 1+2 merged, 72 tests).
**Repo:** https://github.com/lhcheung03/DizyVoiceBot
**Vault:** `Project/DizyVoiceBot/` (working memory + decisions)
**Live (planned):** TBD — `voice.dizycow.com` (Cloudflare tunnel, like hermes-hud had `hermeshub.dizycow.com`)

## Quick start

> M0 = scaffold + verify-the-loop: build/run/test/ship a no-op end-to-end. ✅ closed 2026-08-05 (v0.0.0 tagged)
> M1 = voice pipeline core (in progress): STT + TTS + Hermes worker + `/api/voice` + `/health` merged to main.

## Why this exists

Ivan's previous voice project (`hermes-hud`) was abandoned. Key lesson: **local STT/TTS = bottleneck, slow**. DizyVoiceBot starts fresh with cloud-first voice + cheap/free model pins + memory that survives between conversations.

## What "done" looks like

At the highest level: Ivan can talk to his AI secretary from any device with a browser, get a useful answer back in <5s, and the secretary remembers context across conversations + surfaces things unprompted (per SOUL.md).

## Core decision (the anchor)

> **What's the canonical way for Ivan to talk to his AI secretary?**

Everything (push-to-talk vs continuous, where it lives, latency budget, deployment) verifies against this. See `Project/DizyVoiceBot/Decisions.md`.

## Operating model

Per `Notes/PROJECT_PLAYBOOK.md` §0a: **GitHub-native agile**. Work-of-record = GitHub Issues + Projects. Trunk-based, ship-on-merge.

## Architecture (planned)

```
Browser (HTTPS) → Cloudflare Tunnel → Web frontend (port 3000)
                                       ↓
                                   /api/voice proxy
                                       ↓
                                   Backend (port 3001)
                                       ↓
                                   STT (cloud) → Hermes Agent → TTS (cloud)
```

**Voice stack (proposed):** Deepgram STT + Deepgram TTS (proven, cloud-hosted, fast — see hermes-hud skill for gotchas). Open for revision in M0.

**Hermes integration:** subprocess or persistent worker pattern, TBD in M1.

See `docs/architecture.md` (to be written in M1).

## License

TBD — MIT default for personal projects.

## See also

- `STATUS.md` — public 1-screen status
- `PLAN.md` — locked plan: scope, stack, decisions, M0..Mn
- `CHANGELOG.md` — versioned, append-only
- `AGENTS.md` — AI/human orientation
- `Project/DizyVoiceBot/0_quick.md` — agent session-start brief (vault)