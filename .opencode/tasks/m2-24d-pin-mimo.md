# Coder task — M2/STOP3 fix round 2: pin voice worker to `mimo-v2.5-pro` (issue #28 follow-up)

## Context

STOP 3 (live voice demo) was re-verified after PR #29. Two facts emerged:

1. **The proxy path works with `mimo-v2.5-pro`** — a model the credential pool resolves to and the litellm proxy accepts. Verified live: worker + surfacing + TTS all returned a real reply (`[By the way — Renew HKID expires in 26 days (due 2026-08-31).]\n\nHey Ivan! 👋 W…`).
2. **The `deepseek-v4-flash` path is broken for TWO independent reasons** (both operator/upstream, out of scope for this repo):
   - Model-name prefix: the AIAgent library sends `deepseek/deepseek-v4-flash` to the proxy, which expects `deepseek-v4-flash` (no prefix). 400.
   - Config key non-expansion: `~/.hermes/config.yaml` has `api_key: $DEEPSEEK_API_KEY` (literal string). hermes_cli passes it verbatim. Direct provider gets 401 `your api key: ****_KEY is invalid`.

**Decision (D8.9.7, Ivan-approved):** pin the **voice worker** to `mimo-v2.5-pro` — scoped to the voice worker ONLY. The rest of Hermes stays untouched (MiniMax-M3 for orchestrator, deepseek for coder/designer, etc.). Voice worker is latency-critical; mimo is the only currently-working model that routes through the pool without prefix/key bugs.

## Change surface

`apps/server/src/hermes/worker.py` — the voice worker's model resolution + provider selection.

### Current behavior (lines 50-105)

```python
def _resolve_model(requested: str | None) -> str:
    # explicit -> env (HERMES_INFERENCE_MODEL) -> config default -> "deepseek-v4-flash"
    ...

def _get_agent(provider=None, model=None):
    requested_provider = (provider or "").strip() or None
    requested_model = _resolve_model(model)
    runtime = resolve_runtime_provider(
        requested=requested_provider,
        target_model=requested_model or None,
    )
    # ... creates AIAgent with runtime's provider/base_url/api_key + effective_model
```

The problem: even when `_resolve_model()` returns `deepseek-v4-flash`, `resolve_runtime_provider(requested=None, target_model='deepseek-v4-flash')` resolves to the **credential pool** (`custom:litellm`), which overrides the model and adds the `deepseek/` prefix. So pinning the model name alone is NOT enough — the provider must also be pinned so the pool doesn't hijack it.

### Desired behavior

Voice worker ALWAYS resolves to `mimo-v2.5-pro` via the working pool path. Scope: this file only.

Two implementation options — pick the cleaner one, justify in HANDOFF:

**Option A — pin via explicit request.** Change `_get_agent`'s default `requested_provider`/`requested_model` so that when nothing is explicitly passed:
- `requested_model = "mimo-v2.5-pro"` (default, replacing the `deepseek-v4-flash` fallback)
- Keep `requested_provider = None` so `resolve_runtime_provider` uses the pool (which already resolves to `custom:litellm` → mimo works)
- Env override preserved: explicit `HERMES_INFERENCE_MODEL` still wins (env var beats default, but an explicit `params.model` from the caller beats env per current chain)

**Option B — pin provider explicitly.** Set a new env `DIZY_VOICE_MODEL` (or reuse `HERMES_INFERENCE_MODEL`) that the worker checks BEFORE the config default, and pass `provider="custom:litellm"` explicitly so the pool can't pick a different provider. More explicit, but adds a new env var + provider coupling.

**My recommendation: Option A.** Minimal change (swap the fallback string `deepseek-v4-flash` → `mimo-v2.5-pro` + update the docstring), relies on the pool's existing correct resolution for mimo, and keeps the env-override chain intact. The worker then sends `mimo-v2.5-pro` (no prefix) → proxy accepts → real reply.

## Acceptance criteria

- [ ] `apps/server/src/hermes/worker.py::_resolve_model()` default returns `mimo-v2.5-pro` (was `deepseek-v4-flash`)
- [ ] Docstring updated: voice worker defaults to mimo-v2.5-pro (fast + working via pool), NOT deepseek-v4-flash (prefix 400 + key non-expansion 401)
- [ ] Explicit `params.model` still wins over the default
- [ ] `HERMES_INFERENCE_MODEL` env still wins over the default (preserve existing override chain)
- [ ] **No behavior change for any other caller** — this is voice-worker-only (worker.py is the voice worker; there is no other caller)
- [ ] The worker's `_get_agent` still passes the resolved model to AIAgent correctly; no new provider string coupling beyond what exists
- [ ] All 187 tests still pass (0 regressions)
- [ ] No new deps. No package.json change.

## Tests

- [ ] Update/extend `tests/hermes/manager.test.ts` (or wherever the worker model resolution is tested) — if there's an existing test asserting `deepseek-v4-flash` default, update it to `mimo-v2.5-pro`
- [ ] Add a unit test: `_resolve_model()` returns `mimo-v2.5-pro` when no explicit/env/config default is set (stub config or env empty)
- [ ] Add a unit test: explicit `model` param still overrides the default (e.g. `_resolve_model("deepseek-v4-flash")` → `"deepseek-v4-flash"`)
- [ ] Add a unit test: `HERMES_INFERENCE_MODEL` env still overrides the default

## Files in scope

- `apps/server/src/hermes/worker.py` (the only source change)
- `tests/hermes/manager.test.ts` or a new `tests/hermes/worker-model.test.ts` (test change)
- `HANDOFF.md` (append "## m2-24-round2 — coder" section)

## Files OUT of scope

- `~/.hermes/config.yaml` — operator-owned, don't touch (the `$DEEPSEEK_API_KEY` expansion bug is hermes-agent upstream, will be filed separately)
- Any other hermes-agent file
- `apps/server/src/hermes/manager.ts`, `fallback.ts` — already fixed in PR #29, don't touch
- Any other project code

## Rules

1. D7.3: DO NOT commit. Orchestrator commits.
2. D-reviewer-baseline: NO baseline-diff against `~/Projects/DizyVoiceBot/`.
3. D7.1: NO real-vault reads. NO reading `~/.hermes/config.yaml` (operator-owned, permission wall).
4. Stay in scope. If you find something else, note it in HANDOFF "Open issues" — don't fix it.
5. Time budget: ~25 minutes.

When done, print:

```
READY FOR HANDOFF
files_modified: <list>
test_result: <pass/skip counts>
new_typecheck_errors: <should be 0>
handoff_section_appended: yes
```
