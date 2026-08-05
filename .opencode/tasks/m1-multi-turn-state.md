# Coder task — Multi-turn conversation state

## Context

DizyVoiceBot M1 — Voice pipeline core. Without state, every turn is a one-shot — Hermes loses context. v1 = **in-memory, session-scoped** state. Persistence across browser sessions is M2 territory.

A "session" here is keyed by a client-provided `sessionId` cookie/header. v1 doesn't have auth, so the sessionId is whatever the browser sends — fine for a single-user tool.

## Acceptance criteria

- [ ] Session store at `apps/server/src/session/store.ts` with interface:
  ```ts
  interface SessionStore {
    get(sessionId: string): Session | undefined
    set(sessionId: string, session: Session): void
    delete(sessionId: string): void
    list(): Session[] // for /health debug
  }
  ```
- [ ] In-memory implementation (Map) at `apps/server/src/session/in-memory.ts`
- [ ] `Session` type includes: `id`, `messages: Array<{role: 'user'|'assistant', text: string, timestamp: number}>`, `createdAt`, `lastActivityAt`
- [ ] Wire into `/api/voice`: before calling Hermes, prepend prior messages to the prompt (or use Hermes' built-in conversation context if it accepts it)
- [ ] After Hermes response, append to session
- [ ] Session expiry: 30 min idle → auto-delete (prevent memory leak)
- [ ] Maximum session age: 24 hours → force new session
- [ ] Session ID strategy: accept `X-Session-Id` header from client; if absent, generate UUID and return in response header `X-Session-Id` for next request
- [ ] Unit tests at `tests/session/in-memory.test.ts`:
  - get/set/delete happy path
  - get returns undefined for unknown session
  - TTL eviction works (mock clock)
  - Session messages persist across multiple turns
- [ ] Integration test at `tests/api/voice.test.ts` extension:
  - POST text with `X-Session-Id: test-1` → response includes `X-Session-Id`
  - POST text again with same `X-Session-Id` → Hermes sees prior context (verify by asking "what did I just say?")
  - POST with no header → server generates UUID, returns in response header
  - Wait for TTL → next POST with same ID starts fresh session

## Files in scope

- Create: `apps/server/src/session/store.ts` (interface)
- Create: `apps/server/src/session/in-memory.ts` (implementation)
- Create: `apps/server/src/session/types.ts`
- Create: `tests/session/in-memory.test.ts`
- Modify: `tests/api/voice.test.ts` (extend with session tests)
- Modify: `apps/server/src/routes/voice.ts` (wire session)

## Out of scope

- DO NOT persist to disk — v1 is in-memory only. M2 = persistence.
- DO NOT add authentication — anyone with a sessionId can read it (single-user tool, localhost-bound for now)
- DO NOT touch `src/services/stt/**` / `src/services/tts/**` / `src/hermes/**`

## Notes

- Owner: coder (opencode subagent)
- Estimated effort: 1–2 hours
- "Hermes sees prior context" verification: if Hermes doesn't natively support prepending messages, fall back to including the recent message log in the new prompt (Hermes Agent's chat interface likely supports this — check `hermes-agent` source if uncertain)
- Session eviction: simple `setInterval` cleanup is fine; don't over-engineer with LRU caches for v1