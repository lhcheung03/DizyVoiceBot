# DizyVoiceBot — STATUS

> Public 1-screen status. The vault's `Project/DizyVoiceBot/Status.md` is the detailed private mirror.

**Version:** v0.0.0 (M0 closed 2026-08-05; M1 in progress)

## What's running

- Nothing yet. M1 = voice pipeline core (in progress).

## What's next

- **M1 — Voice pipeline core** (in progress, this milestone)
  - Refinement session → Ready stories (STT service, TTS service, Hermes integration, `/api/voice` endpoint, multi-turn state, `/health`, tests)
  - See `Project/DizyVoiceBot/Roadmap.md` and issue #2

## Recent milestones

- **M0 — Scaffold + verify-the-loop** ✅ closed 2026-08-05, v0.0.0 tagged
  - Repo skeleton (README, PLAN, STATUS, CHANGELOG, AGENTS, LICENSE, .gitignore, .editorconfig)
  - CI workflow at `.github/workflows/ci.yml`
  - GitHub Projects board (lanes Backlog / Ready / In Progress / Review / Done)
  - 7 labels + 6 milestones + 6 epic issues
  - Opencode subagent definitions (coder/designer/reviewer) — smoke tested
  - v0.0.0 tagged

## Open questions

- Voice provider choice: confirmed cloud-first; Deepgram vs alternatives TBD in M1 evaluation
- Domain name for production deploy: `voice.dizycow.com` proposed (matches `hermeshub.dizycow.com` convention)

## See also

- `PLAN.md` — milestone plan
- `CHANGELOG.md` — version history
- `Project/DizyVoiceBot/Status.md` — detailed vault-side status