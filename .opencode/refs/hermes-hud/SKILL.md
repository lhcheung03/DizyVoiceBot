---
name: hermes-hud
description: Voice-UI HUD built on Hermes Agent — push-to-talk mic, Deepgram STT/TTS, Next.js frontend with Express backend. Accessed via Cloudflare tunnel at hermeshub.dizycow.com. Runs on MacBook Pro via Tailscale.
triggers:
  - "hermes hud"
  - "voice assistant"
  - "push to talk"
  - "microphone button"
  - "voice pipeline"
  - "hermeshub.dizycow.com"
---

# Hermes HUD — Voice UI Assistant

## Architecture

```
Browser (HTTPS) → Cloudflare Tunnel → Next.js (port 3000) → /api/voice proxy → Express (port 3001) → Deepgram STT + Deepgram TTS
```

**Frontend**: Next.js 14 (App Router), port 3000. Cloudflare tunnel at `https://hermeshub.dizycow.com/`
**Backend**: Express + Socket.IO, port 3001. Handles STT, TTS, response generation.
**Voice**: Deepgram Nova-2 (cloud STT) + Deepgram Aura-2-Thalia-EN (cloud TTS)
**AI**: Real Hermes agent connected via `spawn('hermes', ['chat', '-q', ...])` subprocess (connected 2026-05-24)

## Key Routes

- `POST /api/voice` — Full pipeline: **accepts `{audio: base64}` (voice) or `{text: string}` (text chat)**. Text mode skips STT, goes straight to response + TTS. Returns `{text, response, audio: base64Wav, success}`.
- `POST /api/stt` — Deepgram STT only (nova-2)
- `POST /api/speak` — Deepgram TTS only (aura-2-thalia-en)
- `GET /health` — Health check with STT/TTS status

## Voice Pipeline Flow

**Text input** (chat): `POST /api/voice {text}` → skip STT → generate response → Deepgram TTS → return `{response, audio}`

**Voice input** (mic): `POST /api/voice {audio: base64}` → Deepgram STT → response → Deepgram TTS → return `{text, response, audio}`

1. **Browser (text)**: User types in chat input, `page.tsx handleSendMessage` calls `/api/voice {text}`, then plays returned audio via `new Audio(blobURL)`
2. **Browser (voice)**: MediaRecorder captures audio as webm/opus, base64 encodes, POSTs to `/api/voice`
3. **Next.js proxy**: `/app/api/voice/route.ts` forwards to `http://localhost:3001/api/voice`
4. **Backend STT**: FFmpeg converts webm → wav (16kHz mono PCM), then `deepgram.listen.v1.media.transcribeFile()` with Nova-2 model
5. **Response**: `generateAssistantResponse()` — **connected to real Hermes agent** via `spawn('hermes', ['chat', '-q', ...])` subprocess (2026-05-24)
6. **Backend TTS**: Deepgram REST API `POST https://api.deepgram.com/v1/speak?model=aura-2-thalia-en` with raw `fetch` (SDK's `toBuffer()` not available in v5.3.0), returns raw WAV bytes, base64-encoded back to browser
7. **Browser**: Audio played, conversation log updated

## Hermes Agent Integration (2026-05-25)

Real Hermes agent connected via **persistent Python worker** (`hermes_worker.py`). Eliminates the ~6s cold-start penalty of `spawn('hermes', ['chat', ...])` CLI invocations.

Implementation: `server/src/hermes_worker.py` (Python 3.11 subprocess) + `server/src/index.ts` (worker management + JSON-RPC IPC).

**Architecture**: Backend spawns a persistent Python worker → imports AIAgent directly → keeps it resident in memory. Chat requests go through JSON-RPC over stdin/stdout. No CLI subprocess is spawned per request.

**Key details**:
- Worker Python path: `~/.hermes/hermes-agent/venv/bin/python3` (3.11.15) — NOT system Python (3.9 lacks `|` union types)
- Worker path: `/Users/ivanmini/hermes-hud/server/src/hermes_worker.py`
- JSON-RPC 2.0 over stdin/stdout — structured, no TTY noise
- Worker marked `ready` 3s after spawn (time to import AIAgent)
- **Fallback**: if worker is down or crashes, `generateAssistantResponse()` falls back to CLI spawn (slow but reliable)

See `references/hermes-worker.md` for full protocol spec, performance data, and debugging commands.

## Bugs Fixed (Historical)

1. `/api/voice` only accepted `{audio}` — text chat got `{"error":"No audio provided"}`. Added text-mode branch.
2. `page.tsx handleSendMessage` was using fake `setTimeout` mock responses. Patched to call real `/api/voice {text}`.
3. Python code in Node.js template literals causes esbuild TransformError. Python worker must be written to `/tmp/melo_worker.py` via `fs.writeFileSync` before executing.
4. Frontend died (port 3000 not listening) → tunnel returned 502 → restarted with `npm run dev`.
5. Layout reorganization: removed ContextCards and SystemMetrics panels, moved chat to left panel.
6. `generateAssistantResponse()` was mock — replaced with real `spawn('hermes', ['chat', '-q', ...])` (2026-05-24).

## Deepgram TTS — Must Use REST API, Not SDK (v5.3.0)

The SDK's `speak.v1.audio.generate().toBuffer()` method does NOT exist in `@deepgram/sdk` v5.3.0 — it returns `HttpResponsePromise<BinaryResponse>` which has `arrayBuffer()` but not `toBuffer()`. Workaround: use raw `fetch()` against `https://api.deepgram.com/v1/speak?model=aura-2-thalia-en`. Authorization header format MUST be `Authorization: Token <key>` (NOT `Bearer`). The API returns raw WAV bytes — read as `arrayBuffer()`, convert to Node.js `Buffer` via `Buffer.from(arrayBuffer)`, then base64-encode.

```javascript
// Correct — raw fetch, NOT SDK speak()
const dgKey = process.env.DEEPGRAM_API_KEY;
const response = await fetch(`https://api.deepgram.com/v1/speak?model=aura-2-thalia-en`, {
  method: 'POST',
  headers: { 'Authorization': `Token ${dgKey}`, 'Content-Type': 'application/json' },
  body: JSON.stringify({ text })
});
const arrayBuffer = await response.arrayBuffer();
const buffer = Buffer.from(arrayBuffer);
const base64Audio = buffer.toString('base64');
```

## Deepgram SDK v5 API (Critical — Breaking Change)

Old versions used `deepgram.transcription.syncPrerecorded()`. v5 uses:
```javascript
const { DeepgramClient } = require('@deepgram/sdk');
const deepgram = new DeepgramClient(apiKey);
const result = await deepgram.listen.v1.media.transcribeFile(
  fs.createReadStream(audioPath),
  { model: 'nova-2', smart_format: true }
);
```

## Audio Format Requirement

Deepgram requires wav/flac. FFmpeg conversion from browser webm/opus:
```bash
ffmpeg -y -i input.webm -ar 16000 -ac 1 -c:a pcm_s16le output.wav
```

## HTTPS Required for Microphone

Browser `getUserMedia` API requires HTTPS or localhost. HTTP origins get `undefined` for `navigator.mediaDevices`. Use Cloudflare tunnel for remote access.

## Deepgram TTS Performance

Deepgram Aura-2-Thalia-EN is fast and cloud-hosted. Measured timings:
- STT (Deepgram Nova-2): ~1,500ms
- Response generation (Hermes subprocess): varies
- TTS (Deepgram aura-2-thalia-en): ~400-600ms
- Total per request: ~2-5s end-to-end

MeloTTS is deprecated — it had a chronic stdout pipe buffering bug. Deepgram TTS is simpler and faster, so MeloTTS was removed entirely.

## Latency diagnosis — probe the provider directly FIRST (verified 2026-08-05, DizyVoiceBot M1)

**A "slow agent" finding can hide an exhausted upstream API quota.** Do not conclude latency is architectural until you have probed the model provider directly.

Story: Hermes warm-chat measured **37.3s** (and up to 110s in e2e). We initially labeled it "LLM-inference-dominated / edge distance" (D7.4). The real cause was **MiniMax-M3's exhausted Token Plan quota** — every call returned `429 rate_limit_error` ("已达到 Token Plan 用量上限"), and Hermes was hanging on retry/backoff (`api_max_retries: 3`), not on inference.

**The probe that revealed it** (curl the provider endpoint directly, bypassing the agent, same prompt + key):

```bash
# Through LiteLLM proxy at 127.0.0.1:4000 — response arrives in <2s either way,
# so elapsed time alone doesn't tell you; READ THE BODY
curl -s --max-time 120 http://127.0.0.1:4000/v1/chat/completions \
  -H "Content-Type: application/json" \
  -H "Authorization: Bearer $LITELLM_API_KEY" \
  -d '{"model":"MiniMax-M3","messages":[{"role":"user","content":"say pong"}],"max_tokens":200}'
# → {"error":{"message":"... rate_limit_error ... Token Plan 用量上限 ... 429 ..."}}
```

**Diagnostic order when a latency finding surfaces (STOP-3 review checklist):**
1. Curl the model provider directly (bypass the agent) with the same prompt + key — read the **body**, not just the timing
2. Compare healthy vs failing models through the same proxy (e.g. deepseek-v4-flash = 1.3s healthy vs MiniMax-M3 = 429)
3. Look for `429` / `rate_limit` / `quota` / credit-exhausted errors in provider responses
4. Only then conclude architecture vs infra. (This nearly sent us into an architecture redesign that would have fixed nothing.)

**Fix pattern (voice worker model default):** a latency-critical voice worker should **default to a fast inference model, not the global orchestrator model.** DizyVoiceBot's `worker.py::_resolve_model()` returns `deepseek-v4-flash` instead of the config default when the config default is MiniMax-M3 (explicit request + `HERMES_INFERENCE_MODEL` env var still win). Measured after fix:

| Model | Warm chat round-trip |
|---|---|
| MiniMax-M3 (quota exhausted) | 37–110s (429 retry hell) |
| deepseek-v4-flash (cold, first call) | 2.7s |
| deepseek-v4-flash (warm, cached) | **1.09s** |

Worker spawn → READY stays ~4.8s regardless (Python import + the hardcoded 3s startup sleep) — that's per-worker, not per-turn, so it amortizes.

**Related skill note:** `opencode` skill's wave-dispatch reference has the same "a dying smoke test is usually latency, not code" observation; the DizyVoiceBot stack (Deepgram Nova-3 STT + Aura-2 TTS + persistent Python worker) is the validated successor to this hermes-hud project.

## Deepgram API Key

Working key stored in `server/.env` as `DEEPGRAM_API_KEY=26493597f58cba662bb49d48248a8a54edbc3f28`. If STT or TTS starts returning 401, the key has likely expired or been rotated — update `server/.env`.

## Pitfalls

**Next.js server hangs at high CPU**: Next.js dev server sometimes hangs at 105% CPU with no requests completing (hot-reload can cause this). Symptom: browser requests time out. Fix: `kill $(lsof -ti:3000)` then `npm run dev` from `/Users/ivanmini/hermes-hud`. Backend stays on 3001.

**Python stdout pipe buffering causes all TTS calls to hang**: Python's stdout is fully buffered when spawned via `spawn('python3', ['-c', ...])` with stdin/stdout pipes. `print()` with `flush=True` only flushes userland stdio — data never arrives at Node.js `on('data')`. TTS completes (visible in stderr logs) but Node.js never gets the signal. Fix: use file-based delivery + stderr signaling — Python writes WAV to `/tmp/melo_out_<jobId>.wav`, signals `READY|{jobId}` on stderr, Node.js reads the file directly. See `references/melo-worker-python.md` for the full fix pattern.

**Python code in template literals breaks esbuild**: Complex Python code (multi-line with backticks, newlines) inside Node.js template literals causes `esbuild` to fail with `Expected "(" but found "'\\n'"`. Always write Python to `/tmp/melo_worker.py` via `fs.writeFileSync` and exec from there — never inline it in the spawn/exec call.

## Restart Sequence (Critical Pattern)

**Symptom:** `https://hermeshub.dizycow.com/` returns 502 or times out.

**Root cause:** Frontend (port 3000) died but backend (port 3001) and cloudflared tunnel are still running.

**Always restart frontend FIRST, then backend:**
1. `kill $(lsof -ti:3000)` — kill stuck Next.js process
2. `cd /Users/ivanmini/hermes-hud && npm run dev &` — restart frontend
3. Verify: `lsof -i :3000 | grep LISTEN`
4. Verify tunnel: `curl -s --max-time 5 -I https://hermeshub.dizycow.com/`

Backend can stay up independently. Only restart it if `/health` on port 3001 is down.

**If HermesAgentWorker is down** (backend is up but responses are slow/late):
- Worker is managed by the backend process — restart backend to restart worker
- `kill $(lsof -ti:3001)` then restart backend (worker auto-spawns on backend startup)

**Diagnostic sequence (in order):**
```bash
curl -s --max-time 5 -I https://hermeshub.dizycow.com/   # tunnel check
ps aux | grep cloudflared | grep -v grep                 # tunnel process alive?
lsof -i :3000 | grep LISTEN                              # frontend listening?
ps aux | grep "next" | grep -v grep                      # Next.js process alive?
```

**Why restart order matters:** The cloudflared tunnel connects to port 3000. If port 3000 is down, tunnel returns 502 even though tunnel process is healthy. Backend on port 3001 is independent — it only goes down if the Node process dies.

## Next.js Development Patterns

> Content demoted from `nextjs-development` skill (archived). That skill's full body is preserved here as a reference section.

### Production server lifecycle
```
# Always build FIRST after code changes
npm run build

# Then start — NOT just `npm start` blindly
npm start

# Restart sequence to avoid EADDRINUSE
pkill -f "next start"  # or kill by port
sleep 1
npm start
```

### Dev server
```
npm run dev
```
Dev server auto-reloads on file changes. No build step needed.

### Rebuild trigger checklist
After any `.tsx` or `.ts` file change in the `src/` tree, you MUST `npm run build` before `npm start`, or the server fails with:
```
Error: Could not find a production build in the '.next' directory
```

### Layout debugging pattern (Flexbox + overflow)

When a chat/message panel grows unbounded and takes over the page:
1. Check the parent `GlassPanel` — does it have an explicit `height` or `h-[Npx]`?
2. Check the messages container — `flex-1 overflow-y-auto` alone does NOT constrain height; add `min-h-0` to allow flex shrinking
3. The messages container needs a hard height constraint or `maxHeight` from its parent to enable proper scrolling
4. Verify: hardcoding `h-[320px]` on the panel forces a fixed boundary

```
# Wrong — messages container grows unbounded
<div className="flex flex-col h-full">
  <div className="flex-1 overflow-y-auto">

# Correct — explicit height constraint on panel + min-h-0 on flex children
<div className="flex flex-col h-full min-h-0">           {/* outer: allow shrink */}
  <div className="flex-1 overflow-y-auto min-h-0">       {/* inner: scrollable */}
```

### Common failures
- **Missing build before prod start**: Next.js prod mode requires `.next/` build artifacts. Forgetting `npm run build` after code changes is the most common failure mode.
- **EADDRINUSE on port 3000**: Old server process didn't release the port. Always kill explicitly or wait 1s after kill before starting.
- **`flex-1` alone doesn't cap height**: A flex child with `flex-1` will grow to fill available space but won't shrink below its content size unless `min-h-0` is set AND the parent has a fixed height constraint.
- **Background process exit code 137**: Means the process was killed (SIGKILL), not a crash. Check if another server grabbed the port.
- **Next.js hot-reload doesn't propagate over Tailscale**: When the dev server runs and you access the app via a remote Tailscale IP (e.g. `100.96.38.53:3000`), hot-reload doesn't push to the remote browser — it still shows stale cached JS. Fix: kill the dev server process, restart with `npm run dev`, then ask the user to do a hard refresh (`Cmd+Shift+R` / `Ctrl+Shift+R`).

### Quick reference
```
Port:     3000 (frontend Next.js), 3001 (backend Express/Socket.IO)
Build:    npm run build
Start:    npm start
Dev:      npm run dev
Restart:  lsof -ti :3000 | xargs kill -9 && sleep 1 && npm start
```

### Hermes HUD voice pipeline note
The voice stack content (Deepgram STT, Deepgram TTS, Socket.IO backend, Cloudflare tunnel, common failure modes) is embedded in the main Hermes HUD skill above — no separate skill to load.

The Hermes HUD project layout:
```
/Users/ivanmini/hermes-hud/
├── src/app/page.tsx              # Main page, owns hermesState + messages
├── src/components/ConversationLog/ConversationLog.tsx  # Chat UI + mic button
├── src/app/api/voice/route.ts    # Backend proxy (same-origin for remote access)
└── server/src/index.ts           # Express + Socket.IO + Python voice backend
```

## Response Style

User wants direct, concise, "boss's executive assistant" responses — no methodology explanations, just the answer.

## Files
## Key Paths

| Component | Path |
|-----------|------|
| Frontend | `/Users/ivanmini/hermes-hud/` — Next.js 14, port 3000 |
| Backend | `/Users/ivanmini/hermes-hud/server/` — Express + Socket.IO, port 3001 |
| Backend entry | `server/src/index.ts` — voice pipeline, Hermes subprocess, Deepgram STT/TTS |
| Next.js proxy | `src/app/api/voice/route.ts` — forwards to backend |
| ConversationLog | `src/components/ConversationLog/ConversationLog.tsx` — mic button + chat |
| HermesCore | `src/components/HermesCore/HermesCore.tsx` — 4-state canvas visualizer |
| Main page | `src/app/page.tsx` — left: conversation log, right: HermesCore |
| API key | `server/.env` — `DEEPGRAM_API_KEY=264935...` |

## Start / Restart Commands

```bash
# Restart frontend (port 3000)
kill $(lsof -ti:3000) 2>/dev/null; sleep 1
cd /Users/ivanmini/hermes-hud && npm run dev &
sleep 8 && lsof -i :3000 | grep LISTEN

# Restart backend (port 3001)
kill $(lsof -ti:3001) 2>/dev/null; sleep 1
cd /Users/ivanmini/hermes-hud/server && \
DEEPGRAM_API_KEY=26493597f58cba662bb49d48248a8a54edbc3f28 \
node --require ./node_modules/tsx/dist/preflight.cjs \
--import file:///Users/ivanmini/hermes-hud/server/node_modules/tsx/dist/loader.mjs \
src/index.ts > /tmp/server.log 2>&1 &
sleep 5 && lsof -i :3001 | grep LISTEN
```

Working PIDs (2026-05-24 evening): frontend 95454, backend 95539.

## Reference Files

- `references/hermes-worker.md` — HermesWorker persistent Python subprocess: architecture, JSON-RPC protocol, performance data, debugging commands (NEW 2026-05-25)
- `references/melo-worker-python.md` — deprecated: MeloTTS persistent worker (superseded by Deepgram TTS)
- `references/hermes-cli-subprocess.md` — Hermes CLI non-interactive patterns: how to call `hermes chat -q` from subprocess (Node spawn, shell pipelines), stdin behavior, `-Q` flag, provider flag. Critical integration knowledge not in the main CLI help.
- `references/hermes-hud-project.md` — full project state, bugs fixed, integration notes
- `references/deepgram-v5-api.md` — complete Deepgram v5 API reference for STT and TTS