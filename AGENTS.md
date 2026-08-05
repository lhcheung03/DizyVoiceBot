# AGENTS.md — DizyVoiceBot

> AI/human orientation. **Read this first when starting a new session on this repo.**
> Governance: `Notes/PROJECT_PLAYBOOK.md` (vault) — full project playbook.

## Vault orientation (the canonical pointer)

The **vault** at `/Users/ivanmini/Documents/Ivan's Vault/` is the orientation layer for this project. Before doing anything substantive, an AI agent must read:

1. **`Memory/_quick.md`** — one-file session-start brief (~3 KB)
2. **`Project/DizyVoiceBot/0_quick.md`** — project brief (current epic/story, next step, blocker)
3. Drill into `Project/DizyVoiceBot/Status.md`, `Roadmap.md`, or `Decisions.md` only when needed

**What NOT to read first:** vault `index.md` end-to-end · `.sources/*.source.md` (read-only git mirrors) · archived retros · `Templates/*` contents.

## Repo layout

```
DizyVoiceBot/
├── README.md              # public landing
├── STATUS.md              # public 1-screen status
├── PLAN.md                # locked plan: scope, stack, M0..Mn
├── CHANGELOG.md           # versioned, append-only
├── AGENTS.md              # this file
├── PUSH.md                # "how to ship a milestone" runbook (TBD M1)
├── LICENSE                # TBD
├── .gitignore
├── .editorconfig
├── docs/                  # architecture.md, api.md, deploy.md (TBD)
├── apps/                  # app code (TBD)
├── packages/              # shared libs (TBD)
├── deploy/                # deploy artifacts (TBD)
├── docker/                # Dockerfiles (TBD)
└── .github/
    ├── issue-templates/   # epic.yaml, story.yaml, task.yaml (TBD M1)
    ├── PR-template.md     # PR checklist
    └── workflows/
        ├── ci.yml         # full gate on every PR (TBD M1)
        └── deploy.yml     # auto-deploy on merge (TBD M4)
```

## Operating model

Per vault `Notes/PROJECT_PLAYBOOK.md` §0a: **GitHub-native agile** — work-of-record = GitHub Issues + Projects. Trunk-based, ship-on-merge.

- **WIP = 1 task per owner.** Pull the next only when current ships.
- **Small PRs** — one task per PR, CI green + reviewer PASS before merge.
- **Checkpoints are state-based, not clock-based** (playbook §12): STOP 1–5 are blocking gates.

## Roster / topology

| Role | Home | Model pin |
|---|---|---|
| orchestrator | Hermes (me) | `litellm/MiniMax-M3` |
| researcher | Hermes (me) | `litellm/MiniMax-M3` |
| coder | opencode | `deepseek/deepseek-v4-pro` |
| designer | opencode | `deepseek/deepseek-v4-flash` |
| reviewer | opencode | `litellm/MiniMax-M3` |

Full squad: `Project/DizyVoiceBot/agent-roster.md` (vault). Opencode agent definitions live in `repo/.opencode/agent/*.md` (TBD M1).

## Pitfalls (carry-over from hermes-hud, M1 will absorb)

These are documented in the `hermes-hud` skill (`~/.hermes/skills/productivity/hermes-hud/`). **Do not relearn them the hard way.**

1. **Python stdout pipe buffering** kills TTS calls — use file-based delivery + stderr signaling.
2. **Deepgram TTS REST API, not SDK** (`toBuffer()` doesn't exist in v5.3.0; auth header MUST be `Token`, not `Bearer`).
3. **Audio format conversion:** FFmpeg webm→wav (16kHz mono PCM) before STT.
4. **HTTPS required for browser mic** (`getUserMedia` returns `undefined` on plain HTTP).
5. **Next.js dev-server hangs at high CPU** — `kill $(lsof -ti:3000)` + restart.
6. **Port EADDRINUSE:** always `kill` explicitly or `sleep 1` after kill.
7. **Restart order:** frontend (3000) first, then backend (3001); tunnel depends on frontend.

## See also

- `Project/DizyVoiceBot/0_quick.md` — vault brief
- `Notes/PROJECT_PLAYBOOK.md` — full playbook
- `Notes/HOW_I_WORK.md` — human/agent shareable overview