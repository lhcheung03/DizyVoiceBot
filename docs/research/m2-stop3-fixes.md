# M2 STOP 3 fixes — research findings

> Author: orchestrator (D8.9.4) — researcher agent dispatched, partial findings recovered from session log (assistant ran 12 reasoning steps + 14 read/bash tool calls, hit `external_directory=ask` permission wall on `~/.hermes/hermes-agent/...`). Research consolidated from partial-findings + my own investigation during D8.9 demote. See `docs/research/m2-stop3-fixes.md` for the fix recommendations below.

## Bug 1: fallback.ts stdout-pipe hang

### Confirmed root cause

`apps/server/src/hermes/fallback.ts:21-23` spawns `hermes chat -q 'msg' -Q` with:

```typescript
const child = spawn(command, ["chat", "-q", message, "-Q"], {
  stdio: ["ignore", "pipe", "pipe"],
});
```

`hermes chat` is a Python CLI invoked via `~/.hermes/hermes-agent/venv/bin/python3`. Python's stdout is **line-buffered when attached to a TTY** and **block-buffered (typically 4-64KB chunks) when attached to a pipe**. The `hermes` CLI doesn't `sys.stdout.flush()` after the response writes — it just exits, expecting the kernel + child process lifecycle to drain the buffer.

Three things go wrong:
1. Response (e.g. `pong`) lives in the C-level buffer.
2. Buffer doesn't fill (5 bytes).
3. Process exits. Pipe never sees the data.
4. Node `child.stdout.on('data', ...)` fires zero times.
5. `close` event fires with `code: 0` and `stdout.trim() === ''`.
6. Resolves as `"Hermes fallback exited code: no response"` after 30s.

**Evidence (from D8.9 investigation):**

- Shell test: `hermes chat -q 'pong' -Q` returns `pong` in 7s (TTY mode, line-buffered).
- Node test: `fallback.ts` returns empty after 30s timeout (pipe mode, block-buffered).

**Same anti-pattern as repo/AGENTS.md pitfall #1:** *"Python stdout pipe buffering kills TTS calls — use file-based delivery + stderr signaling."* M1's worker.py itself fixed this by following the inverse pattern — write the protocol on stdout with explicit `sys.stdout.flush()`, write `READY` to stderr (so client can unblock before the protocol JSON arrives). `hermes chat` doesn't follow this contract; the caller has to work around it.

### Fix candidates compared

| Fix | Mechanism | Pros | Cons | Effort / risk |
|---|---|---|---|---|
| **A. `PYTHONUNBUFFERED=1` env in spawn** | Python honors env var to override block buffering | One-line change. No subprocess shape change. | Mostly reliable across Python, but `hermes chat`'s venv package may strip env or the CLI may re-set stdout buffering | **5 min, low risk** — should be tried first |
| **B. Pass `-u` to Python interpreter** | Same effect as A but at interpreter level | Not exposed by `hermes chat` (it's an entry-point script, not the Python interpreter itself) | Doesn't apply — `hermes chat` invokes its own venv's Python with whatever flags it wants | n/a |
| **C. File-based delivery** | Write `message` to tempfile; spawn with stdin=`messagePath`; read response tempfile | Most robust, matches the Python worker.py pattern; no buffering issues | Larger change; must work with whatever stdin handler `hermes chat` uses (it doesn't currently read from stdin in non-interactive mode, so this would need additional reasoning) | **30-60 min, medium risk** |
| **D. Allocate pseudo-tty via `node-pty`** | Forces line-buffered mode in child | Highest reliability | New `node-pty` dep; compile-from-source on macOS; bigger move than needed | **1-2 hours, high risk** for the deps change |

### Recommendation: **Fix A**, with C as fallback

PYTHONUNBUFFERED is the lowest-risk, highest-leverage fix. If it doesn't resolve cleanly (rare), fall back to file-based delivery (C) using a `--workdir` tmpdir and reading the response via a known marker on stderr (which `hermes chat` already does — `Warning: Unknown toolsets: messaging` and `session_id: ...` go to stderr).

For the brief to the coder: implement Fix A by passing `env: { ...process.env, PYTHONUNBUFFERED: "1" }` to the `spawn` call. Add a regression test (mock the child via dependency injection so the test isn't subject to real `hermes chat` behavior).

## Bug 2: manager.ts empty-result bypass

### Confirmed root cause

`apps/server/src/hermes/manager.ts:182-191` does:

```typescript
async chat(message: string, params: ChatParams = {}): Promise<string> {
    if (this.ready) {
      try {
        return await this.request({ method: "chat", params: { message, ...params } });
      } catch (error) {
        this.logger.error(`[hermes] worker chat failed (${String(error)}); falling back`);
      }
    }
    return this.fallback(message);
  }
```

The worker's JSON-RPC response can carry `result: null` (the proxy's 400 path produces `error: null, result: null` because the worker's own logger aborts without forming a JSON-RPC error envelope — see the request dump at `~/.hermes/sessions/request_dump_20260806_065943_d24895_*.json`: `reason: non_retryable_client_error, response: null`).

In that case, `await this.request(...)` resolves successfully with `null`. No exception, the catch-block never runs, and `this.fallback(message)` is never called. The voice route proceeds with an empty `responseText` — surfacing layer prepends the HKID note to blank text.

### Fix candidates compared

| Fix | Mechanism | Pros | Cons | Effort / risk |
|---|---|---|---|---|
| **α. Empty-result guard in `chat()`** | After `await this.request(...)`, check if `result` is null/empty; if so, log + fall back | Surgical, doesn't touch `handleMessage`; same code path as the existing catch-block, easy to reason about | Two places to maintain `if-empty-fallback` if we add a second method that calls request() | **5 min, low risk** |
| **β. Reject null in `handleMessage()`** | Make the JSON-RPC dispatcher reject when result is null | Catches the bug at the boundary; all `request()` callers benefit | The dispatcher also serves `ping()` which legitimately returns null on success (a "pong" payload) — would need a per-method policy | **15 min, medium risk** — pin down which `method` values must always have non-null results |

### Recommendation: **Fix α** — empty-result guard in `chat()`

The bug is local to `chat()`. Fixing at the request boundary (`handleMessage`) would require a per-method nullability policy, which is wider scope. The `chat()` guard is the same shape as the existing catch block — three lines.

For the brief to the coder:

```typescript
async chat(message: string, params: ChatParams = {}): Promise<string> {
    if (this.ready) {
      try {
        const result = await this.request({ method: "chat", params: { message, ...params } });
        if (result !== null && result !== undefined && result !== "") return String(result);
        this.logger.error(`[hermes] worker returned empty result; falling back`);
      } catch (error) {
        this.logger.error(`[hermes] worker chat failed (${String(error)}); falling back`);
      }
    }
    return this.fallback(message);
  }
```

Add a regression test that:
- Mocks `chat()` returning `Promise.resolve(null)` (via stubbed manager.request).
- Asserts `this.fallback()` is invoked.
- Asserts the fallback's return is what `chat()` returns.

## Additional finding (out of scope)

**Worker model-prefix drift (D7.4/D8.9.3 — third bug):** `worker.py::_resolve_model()` resolves `deepseek-v4-flash` to a model name that the proxy rejects with 400. The proxy at `127.0.0.1:4000/v1` lists `deepseek-v4-flash` (no prefix) as a valid model; worker dispatches as `deepseek/deepseek-v4-flash` (with prefix). D7.5 evidence (`LiteLLM → deepseek-v4-flash: 1.3s healthy`) doesn't reproduce today. Root cause unconfirmed — could be:
- `hermes_cli.runtime_provider` library version drift.
- Proxy config drift (`deepseek/...` was once an accepted alias).
- D8.9.4 (separate JIRA-track) — file this as a separate story once STOP 3 is fixed.

**Note:** even after fixing bugs 1 and 2 above, the worker path will still 400 on the model prefix. The fallback path will only kick in IF Bug 2's guard fires. With the guard, the voice bot WILL route through the CLI fallback even when the worker is broken — which gives us real Hermes replies. But it's slower (CLI spawn overhead per call). To restore the worker fast-path (sub-second warm), the third bug needs a separate fix (operator config or `hermes_cli` upgrade).

## Open questions for reviewer

1. **Should the coder introduce a dependency on `process.env.PYTHONUNBUFFERED`?** Setting it on every spawn is correct, but could the fallback itself lazy-inject that as part of its constructor? Marginal — defer to the coder's judgment.
2. **Should the regression test for fallback.ts use a real `hermes chat` invocation or a mock?** Mocking is deterministic and CI-safe. A real-process integration test would also catch the actual buffering, but locks tests to env state. Mock-first, integration-only-if-cheap.
3. **Should we add a `mocks/hermes-cli-fallback-stub.ts`** to fixtures/, so the unit test for fallback.ts exercises the buffering behavior under controlled conditions? Same recommendation as above: only if cheap.
4. **Bug 3 (worker model-prefix) — file it separately or roll into this wave?** Recommendation: file separately. The fallback fix alone makes STOP 3 work; the worker fix is a perf optimization, not a correctness fix.

## Coder handoff (2-3 sentences)

Implement two minimal, surgical fixes: (a) in `fallback.ts:21`, add `env: { ...process.env, PYTHONUNBUFFERED: "1" }` to the spawn options so `hermes chat`'s Python CLI doesn't block-buffer its reply into the void; (b) in `manager.ts:182-191`, after `const result = await this.request(...)`, add a `result !== null && result !== undefined && result !== ""` guard that logs "worker returned empty result; falling back" and proceeds to `this.fallback(message)` so that degraded worker responses still produce a voice reply. Add focused regression tests for both: one mocking the fallback subprocess via a fake Python fixture that exhibits the buffering behavior (or a `process.env.PYTHONUNBUFFERED=1`-round-trip test), and one stubbing `manager.request()` to resolve with `null` and asserting `chat()` invokes the fallback. Stay strictly in `apps/server/src/hermes/` and add a single new test file per fix; do NOT touch `apps/server/src/hermes/worker.py` (Bug 3 is out of scope).
