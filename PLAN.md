# DizyVoiceBot — PLAN

> Locked plan. Scope, stack, decisions, M0..Mn. Source of truth for what this project is.
> Mirrored to `Project/DizyVoiceBot/Roadmap.md` (vault side, with bucket-level detail).

## Goal (the real one)

**A voice chat interface for Hermes Agent** — Ivan's AI secretary. Replaces the abandoned `hermes-hud` prototype.

## Why it exists

- `hermes-hud` was abandoned (2026 mid-year) due to local TTS/STT bottlenecks + complexity. Cloud-first restarts the design.
- Per `Memory/profile.md`: Ivan wants a "mommy secretary" — voice is the most natural interface to that.

## Who it's for

- **Primary:** Ivan. Personal use.
- **Stretch:** anyone who shares his preferred way of working with an AI (low-stakes if it leaks).

## What "done" looks like

Ivan can talk to his AI secretary from any browser-equipped device, get a useful answer in <5s, the secretary remembers across conversations, and surfaces things unprompted.

## Core decision

> **What's the canonical way for Ivan to talk to his AI secretary?**

Verifies every later choice: push-to-talk (faster iteration) vs continuous (more natural), web (cross-device) vs native (best UX), local (private but slow) vs cloud (fast but costs $).

## Stack (proposed, finalized per milestone)

| Layer | Choice | Status |
|---|---|---|
| Frontend | TBD (Next.js proven in hermes-hud, but open to lighter) | M3 |
| Backend | Node.js (Express + Socket.IO proven in hermes-hud) | M0/M1 |
| STT | Cloud-first; Deepgram Nova-2 candidate, eval in M1 | M1 |
| TTS | Cloud-first; Deepgram Aura-2 candidate, eval in M1 | M1 |
| Hermes integration | Persistent Python worker (hermes-hud pattern) | M1 |
| Deploy | Cloudflare tunnel → public URL (hermes-hud pattern) | M4 |
| Domain | `voice.dizycow.com` (proposed) | M4 |
| Repo | github.com/lhcheung03/DizyVoiceBot | ✅ |

## Milestones

| # | Title | What ships | Status |
|---|---|---|---|
| **M0** | Scaffold + verify-the-loop | Repo + GitHub board + CI green on no-op; build/run/test/ship a no-op end-to-end; tag v0.0.0 | 🟡 in progress |
| **M1** | Voice pipeline core | STT → Hermes → TTS pipeline, multi-turn conversation state, known hermes-hud bugs avoided | ⏳ planned |
| **M2** | Conversation memory + secretary features | Context across turns, unprompted surfacing (SOUL.md behaviors), daily journal integration | ⏳ planned |
| **M3** | Frontend UI | Web app at `voice.dizycow.com` (or chosen domain), push-to-talk button, transcript + audio playback | ⏳ planned |
| **M4** | Deployment + remote access | Cloudflare tunnel, HTTPS for mic, Tailscale fallback, restart sequences documented | ⏳ planned |
| **M5** | Reliability hardening | Health checks, observability, restart playbooks, fallbacks (hermes-hud lesson: bake restart-sequences in from M1) | ⏳ planned |
| **M6** | Multi-surface expansion | *(stretch)* Telegram voice, macOS overlay, CLI voice — only after M0–M5 ship | ⏳ stretch |

**Execution mode:** sequential. Each milestone is one or more waves; waves ship a runnable artifact at end.

## Team / topology

Per `Project/DizyVoiceBot/agent-roster.md` (vault) and `Project/DizyVoiceBot/Decisions.md` D7:

| Role | Home | Model pin |
|---|---|---|
| orchestrator | Hermes (this agent) | `litellm/MiniMax-M3` |
| researcher | Hermes (this agent) | `litellm/MiniMax-M3` |
| coder | opencode | `deepseek/deepseek-v4-pro` |
| designer | opencode | `deepseek/deepseek-v4-flash` |
| reviewer | opencode | `litellm/MiniMax-M3` |

**Topology pattern:** hybrid (`hermes-orchestrator` variant) — orchestrator + researcher in Hermes; designer + coder + reviewer in opencode.

## Non-goals (v1)

- No mobile native app (web is enough)
- No multi-user / auth (single-user personal)
- No offline mode (cloud-first is the design choice)
- No continuous-listening mode (push-to-talk v1; continuous is M6+)
- No custom STT/TTS model training

## Open risks

- **Voice provider lock-in:** if Deepgram costs blow up or breaks, no fallback. Mitigation: keep STT/TTS behind an interface so swapping is a single-file change.
- **Hermes subprocess reliability:** the hermes-hud skill documents several known failures (Python stdout buffering, Next.js dev hangs, port EADDRINUSE). M1 must absorb those lessons from day one.
- **Persistent memory between conversations:** M2 epic is un-specced. Will need design before M2 starts.

## See also

- `STATUS.md` — current state
- `CHANGELOG.md` — version history
- `Project/DizyVoiceBot/Roadmap.md` — vault-side roadmap with bucket detail
- `Project/DizyVoiceBot/Decisions.md` — append-only ADR log