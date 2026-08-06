# Coder task — M2/STOP3 round 3: voice-worker env isolation (D8.9.8)

## Context

D8.9.7 pinned the voice worker default to `mimo-v2.5-pro` (PR #30, merged). STOP 3 re-verify revealed an **env-inheritance leak**:

- When DizyVoiceBot runs **under Hermes** (which is the whole point — it's a voice surface for Hermes), the parent Hermes session sets `HERMES_INFERENCE_MODEL=deepseek/deepseek-v4-flash` in its own env.
- The voice worker inherits `process.env` from the Node process, which inherits from the parent shell, which inherits from the Hermes session.
- `worker.py::_resolve_model()` checks `HERMES_INFERENCE_MODEL` env **before** the hardcoded default → picks up the parent session's deepseek → sends `deepseek/deepseek-v4-flash` to the proxy → 400 → bot falls back to CLI → 30s timeout → empty reply.
- **Root cause:** the voice worker must have its own scoped model pin that the parent Hermes session's env cannot override.

## Change surface

`apps/server/src/hermes/worker.py` only.

### Current `_resolve_model()` (lines 50-83, after PR #30)

```python
def _resolve_model(requested: str | None) -> str:
    """Resolve the effective model: explicit request -> env var -> config default."""
    explicit = (requested or "").strip()
    if explicit:
        return explicit
    env_model = os.environ.get("HERMES_INFERENCE_MODEL", "").strip()   # <-- LEAK HERE
    if env_model:
        return env_model
    try:
        from hermes_cli.config import load_config
        model_cfg = load_config().get("model") or {}
        if isinstance(model_cfg, str):
            return model_cfg
        default = model_cfg.get("default") or model_cfg.get("model") or ""
        if default and "minimax" not in default.lower():
            return default
        return "mimo-v2.5-pro"
    except Exception:
        return "mimo-v2.5-pro"
```

### Desired behavior

The voice worker's model resolution must be:

1. **Explicit request from the caller** (`params.model`) — wins. (Keep.)
2. **`DIZY_VOICE_MODEL` env var** — NEW, dedicated to the voice bot. Wins over everything except explicit.
3. **Hardcoded voice default** `mimo-v2.5-pro` — wins over config.
4. **`HERMES_INFERENCE_MODEL`** — **MUST BE IGNORED.** It's a parent-Hermes-session leak; the voice worker must NOT honor it. (This is the bug.)

Rule of thumb: the voice worker is a **separate inference consumer**. It does not want the parent session's model. Only explicit params, its own env var, or its own default.

## Acceptance criteria

- [ ] `_resolve_model()` no longer reads `HERMES_INFERENCE_MODEL`
- [ ] New `DIZY_VOICE_MODEL` env var is honored (if set, wins over the hardcoded default)
- [ ] Explicit `params.model` still wins over `DIZY_VOICE_MODEL`
- [ ] Hardcoded default remains `mimo-v2.5-pro`
- [ ] The env-leak regression is covered by a test: with `HERMES_INFERENCE_MODEL=deepseek/deepseek-v4-flash` in the environment (simulating a parent Hermes session), `_resolve_model(None)` returns `mimo-v2.5-pro` (NOT the leak value)
- [ ] With `DIZY_VOICE_MODEL=some-other-model` set, `_resolve_model(None)` returns `some-other-model`
- [ ] With explicit `_resolve_model("deepseek-v4-flash")`, returns `deepseek-v4-flash`
- [ ] All 192 tests still pass (0 regressions)
- [ ] No new deps

## Tests

Extend `tests/hermes/worker-model.test.ts` (already exists from PR #30) or the `resolve_model_harness.py` fixture:

- [ ] Test: `HERMES_INFERENCE_MODEL=deepseek/deepseek-v4-flash` in env → `_resolve_model(None)` → `mimo-v2.5-pro` (the leak regression)
- [ ] Test: `DIZY_VOICE_MODEL=mimo-v2.5-pro` in env → `_resolve_model(None)` → `mimo-v2.5-pro`
- [ ] Test: explicit `_resolve_model("deepseek-v4-flash")` → `deepseek-v4-flash` (unchanged)
- [ ] Test: `DIZY_VOICE_MODEL=X` + explicit `_resolve_model("Y")` → `Y` (explicit wins)

## Files in scope

- `apps/server/src/hermes/worker.py` (the only source change)
- `tests/hermes/worker-model.test.ts` (extend)
- `tests/hermes/fixtures/resolve_model_harness.py` (extend if needed)
- `HANDOFF.md` (append section)

## Files OUT of scope

- Everything else. `manager.ts`, `fallback.ts`, `package.json` untouched.
- `~/.hermes/config.yaml` (operator-owned; `$DEEPSEEK_API_KEY` expansion bug is upstream).
- README/STATUS/vault docs (orchestrator handles).

## Rules

1. D7.3: DO NOT commit. Orchestrator commits.
2. D-reviewer-baseline: NO baseline-diff against `~/Projects/DizyVoiceBot/`.
3. D7.1: NO real-vault reads, NO reading `~/.hermes/config.yaml`.
4. Stay in scope. Note findings in HANDOFF "Open issues", don't fix extras.
5. Time budget: ~20 minutes.

When done, print:

```
READY FOR HANDOFF
files_modified: <list>
test_result: <pass/skip counts>
new_typecheck_errors: <should be 0>
handoff_section_appended: yes
```
