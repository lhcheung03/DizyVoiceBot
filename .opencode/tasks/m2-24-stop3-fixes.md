# Researcher → Coder → Reviewer task — M2 STOP 3 fixes (issue #28)

## Context

D8.9 demoted M2 from CLOSED → IN PROGRESS because STOP 3 demo was incomplete. The surfacing layer fires live (HKID reminder rendered against real `commitments.md`), Deepgram STT + TTS work end-to-end, but the live LLM reply path is broken. Two real bugs:

1. **`apps/server/src/hermes/fallback.ts` stdout-pipe hang.** Node `child_process.spawn` with `stdio: ['ignore', 'pipe', 'pipe']` invokes `hermes chat -q 'msg' -Q`. Python stdout is line-buffered to TTY but block-buffered to pipes; small replies stay in the C-level buffer, never reach the OS pipe, and we hit the 30s timeout. Same anti-pattern as repo/AGENTS.md pitfall #1.
2. **`apps/server/src/hermes/manager.ts` `chat()` doesn't fall back on empty result.** Line 185 does `return await this.request(...)`. The JSON-RPC path with `result: null` resolves successfully (no exception), so the catch-block never fires and `this.fallback(message)` is never invoked. Surfacing layer prepends the HKID note to blank text.

Plus a third known thing (out of scope for this story, file separately if research surfaces it):

3. **Worker model-prefix drift.** `worker.py::_resolve_model()` returns `deepseek/deepseek-v4-flash` when the Litellm proxy at `127.0.0.1:4000/v1` expects `deepseek-v4-flash` (no prefix). 400. D7.5 evidence was 1.3s healthy at M1; root cause unconfirmed (likely `hermes_cli.runtime_provider` library version drift or proxy config drift between M1 and now).

## Dispatch flow (3 agents, sequential)

1. **Researcher (this brief, step 1)** — see "Researcher scope" below. Produces `docs/research/m2-stop3-fixes.md`.
2. **Coder (separate brief, step 2)** — produces the fix + tests in a worktree.
3. **Reviewer (separate brief, step 3)** — closes the gate.

This dispatch IS the researcher step. The coder + reviewer briefs will be drafted **after** research completes; this prevents the same ship-ship-ship failure mode from D8.9 (where coders skip edge cases the researcher would have caught).

## Researcher scope

**Goal:** produce a written research document at `docs/research/m2-stop3-fixes.md` that:

- Confirms or refutes each of the two proposed root causes with code-level evidence.
- Surfaces any other stop-3-relevant findings (e.g., does the worker dispatch ever succeed in practice? what's the exact stdout behavior of `hermes chat -q -Q` under the three fix strategies?).
- **Recommends 1 fix per bug** with code-level justification. Compare at minimum:
  - Fix A: `PYTHONUNBUFFERED=1` env var in fallback `spawn`.
  - Fix B: pass `-u` flag to underlying Python interpreter invocation (probably not exposed by `hermes chat` CLI; verify).
  - Fix C: file-based delivery — write message to a tempfile, spawn with stdin, read response from a tempfile.
  - Fix D: pseudo-tty via `node-pty` (heavyweight dep).
- For the manager.ts bug, recommend whether to fix in `chat()` (early return check) or in `handleMessage()` (reject on null result).
- **Estimate the risk of each approach**: which one will hit tests, which needs a deps change, which one changes behavior under load.

### Files to read

- `apps/server/src/hermes/fallback.ts` — full file
- `apps/server/src/hermes/manager.ts` — focus on `chat()`, `request()`, `handleMessage()` (lines 180-290)
- `apps/server/src/hermes/worker.py` — `_resolve_model()` (lines ~50-80) + `_get_agent()` (lines ~80-110) + `_handle()` request dispatcher
- `repo/AGENTS.md` — pitfall #1 (root cause reference)
- `~/Documents/Ivan's Vault/Project/DizyVoiceBot/Decisions.md` — D7.5 (M1 latency proof) + D8.9 (this story)
- `~/.hermes/config.yaml` — confirm `deepseek-flash` provider's exact `base_url` + `api_key` shape; confirm the Litellm proxy's accepted model list

### Experiments you can run

- `PYTHONUNBUFFERED=1 hermes chat -q "test" -Q 2>/dev/null` (compare wall-time vs default — should still be ~7s if it works)
- Capture the stdout via Node `spawn` with and without `PYTHONUNBUFFERED=1` (mini script; commit-or-not at your discretion). Use `mkdtemp` + `mkfifo` for the file-based test.
- `HERMES_HOME=~/.hermes ~/.hermes/hermes-agent/venv/bin/python3 -u -c "import sys; print('hi'); sys.exit()" | cat` vs without `-u`.
- Check whether `hermes chat` exposes a `--pass-session-id` flag that you could use to set up a persistent conversation session (eliminates spawn-per-call).

### Output

A single doc at `docs/research/m2-stop3-fixes.md` with sections:

```
# M2 STOP 3 fixes — research findings

## Bug 1: fallback.ts stdout-pipe hang
- Confirmed root cause (with evidence)
- Fix candidates compared
- Recommendation + reasoning
- Estimated effort / risk

## Bug 2: manager.ts empty-result bypass
- Confirmed root cause (with evidence)
- Fix candidates compared
- Recommendation + reasoning

## Additional findings (if any)
- Worker model-prefix bug (out of scope but document for separate story)

## Open questions for reviewer
- (anything you couldn't decide)
```

Commits:
- `.opencode/tasks/m2-24-stop3-fixes.md` (this brief) — committed on main BEFORE dispatch (D7.2).
- `docs/research/m2-stop3-fixes.md` — committed on the worktree branch.

## Rules

1. NO baseline-diff against main worktree (D-reviewer-baseline).
2. NO real-vault reads.
3. NO commits to main (orchestrator commits per D7.3).
4. You are the **researcher**, not the coder. Output = the research doc + a clear handoff brief for the coder. Do NOT begin fixing code.
5. Time budget: ~25 minutes.

When done, print:
```
RESEARCH COMPLETE
doc_path: docs/research/m2-stop3-fixes.md
coder_handoff: <2-3 sentences telling coder exactly what to build, based on your recommendations>
open_questions: <list any unresolved questions for reviewer>
```
