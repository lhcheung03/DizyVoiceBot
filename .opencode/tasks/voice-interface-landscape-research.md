# Researcher task — Voice-interface landscape survey

## Context

DizyVoiceBot is the rebuild of an abandoned voice interface (`hermes-hud`) for Hermes Agent. M1 is "voice pipeline core" but we're committing to a STT/TTS stack and Hermes-integration pattern with only the hermes-hud retros as reference. A broad landscape pass reduces the chance we repeat avoidable mistakes and gives concrete options with reasoning (per `Memory/profile.md`: "wants thresholds/recs with reasoning, not menus").

This is the **first M1 story** — it gates the STT/TTS service stories that follow.

## Acceptance criteria

- [ ] `~/Projects/DizyVoiceBot/docs/research/voice-interface-landscape.md` written — the canonical artifact
- [ ] `~/Documents/Ivan's Vault/Project/DizyVoiceBot/research/voice-interface-landscape.md` — vault digest (5–15 bullet summary + link to repo)
- [ ] Survey covers (at minimum):
  - **STT providers**: Deepgram (Nova-2), OpenAI Whisper (cloud + local whisper.cpp), ElevenLabs STT, macOS native Speech, browser Web Speech API
  - **TTS providers**: Deepgram Aura-2, ElevenLabs (Flash + Turbo), OpenAI TTS (tts-1, gpt-4o-mini-tts), edge TTS, browser SpeechSynthesis
  - **Real-time / conversational APIs**: OpenAI Realtime API, ElevenLabs Conversational AI, Hume EVI, Gemini Live
  - **Hermes / AI-agent integration patterns**: subprocess spawn (hermes-hud v1), persistent Python worker (hermes-hud v2), HTTP, websocket, JSON-RPC
  - **Reference products**: ChatGPT voice mode, Claude (no official voice — note), Cursor voice mode, Vapi / Retell / Bland (voice agent SaaS)
  - **Latency budgets**: what shipped products hit end-to-end; what's "fast enough" for a secretary
  - **Streaming + interruption**: how production systems handle barge-in, partial responses, audio chunking
  - **Browser mic patterns**: MediaRecorder + webm/opus, AudioWorklet, getUserMedia gotchas (HTTPS, autoplay, permissions)
- [ ] 2–3 concrete reference implementations cited (with links) — repos, blog posts, talks
- [ ] **Recommendation section** for DizyVoiceBot M1 stack: pick STT, pick TTS, pick Hermes-integration pattern, with reasoning tied to profile.md + hermes-hud failure modes
- [ ] **Open questions** section called out for STOP 2 review with Ivan

## Files in scope

- Create: `docs/research/voice-interface-landscape.md` (repo)
- Create: `Project/DizyVoiceBot/research/voice-interface-landscape.md` (vault digest)

## Out of scope

- Do NOT pick the provider definitively — recommendation only. Final pick happens at STOP 2 with Ivan.
- Do NOT install any packages or run any code — research only.
- Do NOT touch `src/**` (coder), `designs/**` (designer), `docs/reviews/**` (reviewer).

## Methodology notes

- Use web search + web_extract freely; cite URLs in the artifact.
- Reference the `hermes-hud` skill at `~/.hermes/skills/productivity/hermes-hud/SKILL.md` for the carry-over failure modes (Python stdout buffering, Deepgram TTS REST-not-SDK, audio format, Next.js dev hangs, port EADDRINUSE) — these are the *baseline we must beat*.
- Reference `Notes/PROJECT_PLAYBOOK.md` §12 for orchestrator/dispatch patterns if relevant to the Hermes-integration comparison.
- Reference `Memory/profile.md` for Ivan's communication preferences (terse, threshold+rec+reasoning, no menus).

## Output contract

The repo file (`docs/research/voice-interface-landscape.md`) should have these sections, in this order:

1. **TL;DR** — 3–5 bullets, recommendation at top
2. **Scope of survey** — what was looked at, what was deliberately not
3. **STT landscape** — table (provider · latency · cost · quality · notable), then prose
4. **TTS landscape** — same shape
5. **Real-time / conversational APIs** — same shape
6. **AI-agent integration patterns** — table (pattern · pros · cons · latency overhead · ops burden)
7. **Reference products** — bullet list with what to learn from each
8. **Latency observations** — what's "fast enough"
9. **Streaming + interruption patterns** — short prose
10. **Browser mic gotchas** — short prose
11. **Recommendation for DizyVoiceBot M1** — STT pick, TTS pick, integration pattern pick, with reasoning
12. **Open questions** — for STOP 2 with Ivan

The vault digest (`Project/DizyVoiceBot/research/voice-interface-landscape.md`) is a thin mirror:
- TL;DR
- Recommendation summary
- Link to repo file
- 5–10 most important takeaways

## Notes

- This is a real research task, not a smoke test. Take your time; thorough is better than fast.
- D7.2: this brief is committed at `.opencode/tasks/voice-interface-landscape-research.md`. Once you confirm you've read it, this brief can stay in the repo as part of the audit trail.
- Use `web_search` + `web_extract` (Hermes tools) — do not install browser automation.