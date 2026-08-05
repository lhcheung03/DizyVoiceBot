# Changelog

> Append-only. Newest at top. Format per Keep-a-Changelog (loose).

## [Unreleased]

### M1 — Voice pipeline core (in progress)

Pending refinement session → Ready stories.

## [0.0.0] — 2026-08-05

### M0 — Scaffold + verify-the-loop (closed)

#### Added

- Repo skeleton (`README.md`, `STATUS.md`, `PLAN.md`, `CHANGELOG.md`, `AGENTS.md`)
- `LICENSE` (MIT), `.gitignore`, `.editorconfig`
- CI workflow at `.github/workflows/ci.yml` — verify-the-loop gate (skeleton-file presence + vault reference shape)
- Pull request template at `.github/PULL_REQUEST_TEMPLATE.md`
- GitHub Projects board (project #2) with lanes: Backlog / Ready / In Progress / Review / Done
- 7 labels: `epic`, `story`, `task`, `priority:{high|medium,low}`, `project:DizyVoiceBot`
- 6 milestones: M0 (closed), M1–M5
- 6 epic issues (#1–#6) wired to milestones and the board
- Opencode subagent definitions: `.opencode/agent/{coder,designer,reviewer}.md` — all 3 smoke-tested end-to-end
- Vault reading-room at `Project/DizyVoiceBot/` (10 files: 0_quick, README, Status, Roadmap, Backlog, Decisions D0–D7.2, ideas, agent-roster, Workflow)
- Post-creation sweep: vault `index.md`, `Project/Home.md`, `Memory/_quick.md`, `Memory/journal.md` updated

#### Notes

- Tagged `v0.0.0` at commit `a1554e5`
- M0 issue #1 closed
- Squad verified end-to-end (orchestrator + researcher in Hermes; coder + designer + reviewer in opencode via primary-invokes-subagent shape — see D7.1)
- Brief-location convention locked in D7.2: `~/Projects/DizyVoiceBot/.opencode/tasks/<slug>.md`, committed by default