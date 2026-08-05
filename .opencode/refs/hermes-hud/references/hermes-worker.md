# HermesWorker — Persistent Python Subprocess for Fast Voice Responses

## What It Is

`server/src/hermes_worker.py` — a persistent Python worker that loads the Hermes AIAgent once at startup, then handles chat requests via JSON-RPC over stdin/stdout. Eliminates the ~6s cold-start penalty of `hermes chat` CLI spawns.

## Why It Exists

Every `spawn('hermes', ['chat', '-q', ...])` CLI invocation cold-starts the Python venv and loads the full agent (~6s overhead). For a voice HUD that needs Siri-like sub-second responses, that overhead was unacceptable. The worker keeps the agent resident in memory.

## Architecture

```
Backend (Node.js)              HermesWorker (Python subprocess)
┌──────────────────┐         ┌──────────────────────────────┐
│ generateAssistant │         │  AIAgent loaded once at      │
│ Response()       │ stdin → │  startup. Receives JSON-RPC  │
│                  │ stdout←│  requests. Responds with      │
│ workerChat()     │         │  JSON-RPC results.            │
│ pendingRequests  │ stderr←│  Logs written to stderr.      │
└──────────────────┘         └──────────────────────────────┘
```

## JSON-RPC Protocol

**Request (Node → Python):**
```json
{"id":1,"method":"chat","params":{"message":"hi, how are you?"}}
```

**Response (Python → Node):**
```json
{"id":1,"result":"Hey! I'm doing well."}
{"id":1,"error":"error message"}
```

**Ping (health check):**
```json
{"id":0,"method":"ping","params":{}}
```
Response: `{"id":0,"result":"pong"}`

## Performance Results

| Query | Before (CLI spawn) | After (Worker) | Savings |
|-------|---------------------|-----------------|---------|
| "hi" (no tools) | ~13s | ~8-10s | ~5s |
| "what is 2+2" | ~13s | ~8-10s | ~5s |
| "weather in SF" (tool call) | ~29s | ~18s | ~11s |

The ~6s CLI cold-start is gone. Remaining latency is pure LLM inference, which is inherent to the model.

## Key Implementation Details

### Python side
- Use `~/.hermes/hermes-agent/venv/bin/python3` (Python 3.11) — not system Python
- Must flush stdout after each write: `sys.stdout.write(json.dumps(resp) + '\n'); sys.stdout.flush()`
- Print `READY` and `ERROR:<msg>` to stderr for startup signaling
- Wrap AIAgent init in try/except — fail fast and loud on stderr if imports break

### Node.js side
- Spawn with `spawn(WORKER_PYTHON, [WORKER_SCRIPT], {stdio: ['pipe', 'pipe', 'pipe']})`
- Accumulate stdout buffer, split on `\n`, parse each complete JSON line
- Pending request map: `pendingRequests.set(id, [resolve, reject])` → resolve on result
- Worker marked ready after 3s delay (gives Python time to load AIAgent)
- Fall back to CLI spawn if worker is unavailable

### Fallback pattern (critical for reliability)
```typescript
async function generateAssistantResponse(input) {
  if (workerProc && workerReady) {
    try { return await workerChat(input); }  // fast path
    catch (err) { /* log and fall through */ }
  }
  return generateAssistantResponseCLI(input);  // slow but reliable
}
```

## Startup Sequence

```
1. Backend starts → spawnWorker()
2. Worker process starts, Python venv activates
3. Worker imports AIAgent from run_agent.py (~2-3s)
4. Worker prints "READY" to stderr
5. Node.js marks workerReady=true after 3s grace period
6. Next /api/voice request hits workerChat() fast path
```

## Debugging

```bash
# See worker logs
tail -f /tmp/server.log | grep -i "hermes.*worker"

# Test worker directly
echo '{"id":1,"method":"chat","params":{"message":"hi"}}' | \
  ~/.hermes/hermes-agent/venv/bin/python3 server/src/hermes_worker.py

# Ping test
echo '{"id":0,"method":"ping","params":{}}' | \
  ~/.hermes/hermes-agent/venv/bin/python3 server/src/hermes_worker.py

# Check if worker is running
ps aux | grep hermes_worker | grep -v grep
```

## Known Limitations

- Agent re-imported per worker start — first request after restart still pays import time
- Worker stdin/stdout pipes can theoretically deadlock on large responses — monitor stderr for `BrokenPipe`
- If worker dies, Node.js falls back to CLI spawn (slow but works)

## File Locations

| File | Path |
|------|------|
| Worker script | `/Users/ivanmini/hermes-hud/server/src/hermes_worker.py` |
| Backend | `/Users/ivanmini/hermes-hud/server/src/index.ts` |
| Hermes agent venv | `~/.hermes/hermes-agent/venv/bin/python3` |
| Hermes agent source | `~/.hermes/hermes-agent/run_agent.py` (AIAgent at line ~1028) |