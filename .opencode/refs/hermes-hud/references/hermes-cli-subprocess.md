# Hermes CLI — Non-Interactive / Subprocess Patterns

## The Problem

When calling `hermes chat` from a Node.js subprocess (`spawn()`) or in a shell pipeline, there are quirks around how it accepts input and how its output behaves in non-TTY mode.

## What Works

### Single-query non-interactive (from shell or subprocess)
```bash
hermes chat -q "hello, how are you?" --provider minimax-cn
# Output: clean text response, no TTY formatting
# Session created with 1 user message
```

The `-q` flag activates "programmatic / quiet mode" — suppresses banner, spinner, tool previews. Output is just the response text plus a session info footer.

### From Node.js subprocess (verified working 2026-05-24)
```typescript
const proc = spawn('hermes', [
  'chat', '-q', fullInput,
  '-Q', '--provider', 'minimax-cn'
], {
  cwd: process.env.HOME,
  stdio: ['ignore', 'pipe', 'pipe']
});

let output = '';
proc.stdout.on('data', (d) => { output += d.toString(); });
proc.on('close', (code) => { resolve(output.trim()); });
```

Key: `stdio: ['ignore', 'pipe', 'pipe']` — ignore stdin (don't leave it open), pipe stdout and stderr. Resolve on `'close'` not `'exit'`. 30s timeout.

## What Does NOT Work

### Piping stdin with `-` argument
```bash
echo "hello" | hermes chat -q - --provider minimax-cn
# Result: "Query: -" → treats "-" literally → session cuts off immediately
```

The `-` is treated as a literal query string, not as stdin placeholder. This is NOT how `cat` or `python -c` behave.

### Interactive mode blocking
If the subprocess hangs, it's usually because stdin is still open waiting for input. Always use `stdio: ['ignore', ...]` in Node.js spawn calls.

## Backend Integration (hermes-hud/server/src/index.ts)

The `generateAssistantResponse()` function (lines 258-301) uses this pattern:
```typescript
const fullInput = `${systemPrompt}\n\nUser: ${input}`;
const args = ['chat', '-q', fullInput, '-Q', '--provider', 'minimax-cn'];
```

Where `systemPrompt` is:
```
You are Hermes, the voice assistant for the Hermes Tactical HUD. You are direct, concise, and personal — like Apple's Siri. Keep responses short (1-3 sentences max) and conversational. Never be verbose or use bullet points. Answer questions directly. If you need to do something, confirm briefly then act. The user is speaking to you through a voice interface on a tactical heads-up display.
```

Full transcript is passed as a single `-q` argument. The resulting `fullInput` string can be several hundred tokens, which is fine.

## Provider Flag

`--provider minimax-cn` is required when the default provider (set in `~/.hermes/config.yaml`) differs from the desired one. The China MiniMax endpoint (`https://api.minimaxi.com/anthropic`) requires this flag when the default is another provider.

## stdout Behavior in Background (Non-TTY)

stdout is delivered via pipe correctly. No special handling needed beyond the standard `proc.stdout.on('data')` accumulation. The `-q` flag suppresses the TTY formatting — you get raw text responses.

## Timing (Production Observations)

- STT (Deepgram nova-2): ~1.3–2.4s per request
- Hermes subprocess: ~6–23s depending on query complexity
- TTS (Deepgram aura-2-thalia-en): ~0.9–9s depending on response length
- End-to-end voice request: ~8–30s total