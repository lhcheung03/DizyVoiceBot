# Coder task — M2 STOP 3 fixes (issue #28) — coder step

## Context

D8.9 demoted M2 from CLOSED → IN PROGRESS because STOP 3 was incomplete. Two real bugs prevent the voice bot from answering queries:

1. **`fallback.ts` stdout-pipe hang.** Spawned `hermes chat` block-buffers stdout, reply never reaches the OS pipe, fallback hits 30s timeout.
2. **`manager.chat()` empty-result bypass.** Worker's JSON-RPC `result: null` resolves successfully (no exception), so the catch-block never fires, fallback never runs, surfacing prefaces nothing.

**Read first:** `docs/research/m2-stop3-fixes.md` (in this worktree) — the researcher doc with all the evidence + fix comparison. This brief restates the implementation; the research doc carries the rationale.

## Acceptance criteria (mirrored from issue #28)

- [ ] `apps/server/src/hermes/fallback.ts` — add `PYTHONUNBUFFERED=1` env to `spawn` options so the child Python CLI is line-buffered over pipes
- [ ] `apps/server/src/hermes/manager.ts` — `chat()` guards against empty/null/empty-string worker responses; falls back to CLI when the worker returns no text
- [ ] `tests/regression/m2-stop3-fixes.test.ts` — new regression test file (mirror m2-failures.test.ts style) covering:
  - [ ] `fallback.ts` test: PYTHONUNBUFFERED env is set on the spawned child (assert via mock `child_process.spawn` and inspecting the env option) — OR a real-process integration test under `HERMES_FALLBACK_E2E=1` env that proves the env actually unblocks a real subprocess
  - [ ] `manager.ts` test: when `request()` resolves with `null`, `chat()` invokes `fallback()` and returns the fallback's reply, NOT `null` or empty
- [ ] All 180 existing tests still pass (177/3 from main + 3 from m2-failures that flipped to pass after deps reinstall) — **0 regressions**
- [ ] No new top-level deps
- [ ] Reviewer PASS verdict at `docs/reviews/pr29-stop3-fixes.md`

## Files in scope

- `apps/server/src/hermes/fallback.ts` — one-line env addition to `spawn` options (plus a test seam if you need it)
- `apps/server/src/hermes/manager.ts` — three-line empty-result guard around `await this.request(...)`
- `tests/regression/m2-stop3-fixes.test.ts` — new
- `HANDOFF.md` — append a "## m2-24 — coder" section per Wave A template
- `apps/server/package.json` — only if you add a test script (e.g. `test:fallback`); otherwise don't touch

## Files OUT of scope

- **`apps/server/src/hermes/worker.py`** — Bug 3 (worker model-prefix drift) is OUT. Do NOT touch. Don't even read it unless you need to confirm the JSON-RPC contract; the research doc covers what you'd need.
- `.opencode/tasks/` — research doc + this brief live here, don't add others
- Anything outside `apps/server/src/hermes/` + `tests/regression/`
- `package-lock.json`/`package.json` deps — must stay flat

## Implementation notes

### Fix 1 — fallback.ts

Change line 21-23:

```typescript
// Before
const child = spawn(command, ["chat", "-q", message, "-Q"], {
  stdio: ["ignore", "pipe", "pipe"],
});
```

To:

```typescript
// After
const child = spawn(command, ["chat", "-q", message, "-Q"], {
  stdio: ["ignore", "pipe", "pipe"],
  env: { ...process.env, PYTHONUNBUFFERED: "1" },
});
```

That's it for the implementation. One env var. The reasoning is in `docs/research/m2-stop3-fixes.md`.

### Fix 2 — manager.ts

Change `chat()` (lines 182-191):

```typescript
// Before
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

To:

```typescript
// After
async chat(message: string, params: ChatParams = {}): Promise<string> {
  if (this.ready) {
    try {
      const result = await this.request({ method: "chat", params: { message, ...params } });
      // D8.9.5 — degraded path: worker returned no result (e.g. proxy 400 →
      // result:null). Fall through to CLI fallback rather than returning empty
      // (which causes the secretary layer to fold a surfacing note onto blank
      // text). See docs/research/m2-stop3-fixes.md#bug-2.
      if (result !== null && result !== undefined && result !== "") {
        return String(result);
      }
      this.logger.error(`[hermes] worker returned empty result; falling back`);
    } catch (error) {
      this.logger.error(`[hermes] worker chat failed (${String(error)}); falling back`);
    }
  }
  return this.fallback(message);
}
```

### Tests — design guidance

For `fallback.ts`: the simplest CI-safe test is to **mock `child_process.spawn`** (use `vi.mock('node:child_process')` per `tests/hermes/manager.test.ts` style) and assert the spawn options include `env: { ..., PYTHONUNBUFFERED: '1' }`. This proves the implementation applies the env var without depending on `hermes chat` being installed/runnable in CI.

```typescript
// Suggested shape — adapt to your repo's existing patterns
vi.mock('node:child_process', () => ({
  spawn: vi.fn(),
}));

it('fallback spawns with PYTHONUNBUFFERED=1 to bypass stdout pipe buffering', () => {
  // ...assert spawn called with env containing PYTHONUNBUFFERED: '1' ...
});
```

For `manager.ts`: stub `request()` to resolve `null`. Assert `chat()` invokes the fallback and returns the fallback's reply. Use the same pattern as the existing M2 manager tests if any.

If `tests/hermes/manager.test.ts` (from M1) already exercises `chat()` paths, **add your test in the same file** rather than create a separate `m2-stop3-fixes.test.ts`. Check the existing structure before creating a new file.

### Typecheck debt

The manager.ts file has pre-existing typecheck errors (per D8.9, M5 reliability scope). Your changes will likely keep the same debt. Do NOT refactor for typecheck cleanliness — that's M5 work. Just don't introduce **new** typecheck errors.

## Commits + D7 conventions

- DO NOT commit. Orchestrator commits per D7.3 pattern (subagent exits before committing).
- Append a `## m2-24 — coder` section to `HANDOFF.md` with: Done, Branch, Commit (orchestrator attr), Files touched, Acceptance evidence (full `npm test` results: 16+ files, N passed), Open issues (probably none beyond typecheck debt carry).
- When done, print exactly:

```
READY FOR HANDOFF
files_modified: <list>
files_created: <list>
test_result: <pass/skip counts from full 'npm test'>
new_typecheck_errors: <should be 0>
handoff_section_appended: yes
review_doc_path: <leave empty — reviewer writes this>
```

## Rules

1. NO baseline-diff against `~/Projects/DizyVoiceBot/` main worktree (D-reviewer-baseline).
2. NO real-vault reads (D7.1).
3. NO commits (D7.3).
4. Stay strictly in scope. If you find a third bug, file it as a SEPARATE issue comment on #28 — don't roll it in.
5. No scope creep. No "while I'm here, let me also clean up this typecheck debt" — that's M5.
6. If you hit a blocker, STOP. Don't loop.

Time budget: ~40 minutes (the two fixes are tiny, but writing good tests + handling deps takes time).
