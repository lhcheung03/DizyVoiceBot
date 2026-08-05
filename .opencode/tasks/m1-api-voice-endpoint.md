# Coder task — `/api/voice` endpoint

## Context

DizyVoiceBot M1 — Voice pipeline core. This is the composition of #8 + #9 + #10. The endpoint accepts both voice (`{audio: base64}`) and text (`{text: string}`) so the same surface works for mic input AND text chat (the hermes-hud pattern).

The whole point: a single POST that turns input into a fully-formed audio response. Caller doesn't care about STT/TTS/Hermes internals.

## Acceptance criteria

- [ ] Express route at `apps/server/src/routes/voice.ts` — `POST /api/voice`
- [ ] Accepts `{audio: string /* base64 */}` OR `{text: string}` — exactly one of the two (return 400 if both missing or both present)
- [ ] **Audio input flow:** base64 decode → write to temp wav → FFmpeg convert to STT-compatible format if needed (browser sends webm/opus) → call `stt.transcribe()` → got text
- [ ] **Text input flow:** skip STT entirely (text mode per hermes-hud)
- [ ] Both flows: call `hermesManager.sendMessage(text)` → got response text
- [ ] Both flows: call `tts.synthesize(response)` → got audio buffer
- [ ] Return shape: `{ success: true, text: <user input>, response: <hermes response>, audio: <base64 wav> }`
- [ ] Errors return `{ success: false, error: <message> }` with appropriate HTTP code (400 for bad input, 502 for STT/TTS upstream, 500 for Hermes worker crash)
- [ ] Latency budget verified end-to-end: < 4s for a typical 3-second voice input OR a 50-word text input (target: 2.5s)
- [ ] Request logging: input mode (audio/text), STT duration, Hermes duration, TTS duration, total — for cost/latency dashboards later
- [ ] Integration tests at `tests/api/voice.test.ts`:
  - Voice path: POST audio base64 → response.audio is valid wav, response.text matches input, response.response is non-empty
  - Text path: POST text → response.audio is valid wav, response.response is non-empty
  - Bad input: empty body → 400
  - Hermes worker down: fallback path returns 200 with degraded response (slow but works)
  - STT failure: returns 502 with clear error
- [ ] Smoke test at `apps/server/scripts/api-smoke.ts`:
  - POST text "hello" → assert response shape, assert total time < 4s
  - POST pre-recorded audio fixture → assert response shape, assert STT transcript matches expected text

## Files in scope

- Create: `apps/server/src/routes/voice.ts`
- Create: `apps/server/src/routes/voice.helpers.ts` (FFmpeg conversion, base64 decode)
- Create: `tests/api/voice.test.ts`
- Create: `apps/server/scripts/api-smoke.ts`

## Out of scope

- DO NOT touch `src/services/stt/**` or `src/services/tts/**` (stories #8 and #9)
- DO NOT touch `src/hermes/**` (story #10)
- DO NOT add streaming/SSE response — v1 is request/response only
- DO NOT add authentication — single-user personal tool

## Carry-over from hermes-hud

- Same endpoint shape as `~/.hermes/skills/productivity/hermes-hud/SKILL.md` describes — proven
- FFmpeg conversion: `ffmpeg -y -i input.webm -ar 16000 -ac 1 -c:a pcm_s16le output.wav` (16kHz mono PCM)
- Text mode is not a hack — it's the fallback for environments where the mic doesn't work (browser permission denied, Safari pre-18.4, etc.)
- Always include `{success, response, audio}` shape even on text mode (audio is useful even when input was text)

## Notes

- Owner: coder (opencode subagent)
- Estimated effort: 2–3 hours
- Express + TypeScript (hermes-hud proven)
- **Story is blocked by #8, #9, AND #10 — cannot dispatch until all three are merged**