# Coder task — TTS service module

## Context

DizyVoiceBot M1 — Voice pipeline core. TTS is the second half of the pipeline. Per the voice-interface landscape research (`docs/research/voice-interface-landscape.md`, STOP 2 approved), the pick is **Deepgram Aura-2 Thalia EN**. The hermes-hud carry-over has a **CRITICAL bug** to avoid: the SDK's `speak.v1.audio.generate().toBuffer()` does NOT exist in `@deepgram/sdk` v5.x. Must use raw `fetch()` against the REST endpoint.

This is a **provider-abstracted** service module. v1 ships the Deepgram implementation.

## Acceptance criteria

- [ ] TTS service interface at `src/services/tts/index.ts` with method `synthesize(text: string, opts?: { voice?: string; format?: 'wav' | 'mp3' }): Promise<Buffer>`
- [ ] Deepgram implementation at `src/services/tts/deepgram.ts` using **Aura-2 Thalia EN** model
- [ ] **MUST use raw `fetch()` against `https://api.deepgram.com/v1/speak?model=aura-2-thalia-en`** — NOT the SDK
- [ ] **Authorization header MUST be `Token <key>`** — NOT `Bearer`
- [ ] Read response as `arrayBuffer()`, convert to Node.js `Buffer` via `Buffer.from(arrayBuffer)`
- [ ] Default output: wav (16kHz mono PCM to match STT input format)
- [ ] Streaming interface: `synthesizeStream(text)` returns an async iterator of audio chunks (for future first-chunk latency work)
- [ ] Latency budget verification: TTFB < 600ms for a typical 50-word response (target: 200ms)
- [ ] Unit tests at `tests/services/tts/deepgram.test.ts`:
  - Happy path: text → non-empty wav buffer with valid header
  - Auth failure: invalid key → throws AuthError
  - Empty text: returns empty buffer (not error)
  - Special characters: HKID, phone numbers, dates — verify alphanumeric accuracy (Aura-2's 90%+ claim)
- [ ] Cost instrumentation: log per-request cost based on char count × $30/1M
- [ ] Smoke test command at `apps/server/scripts/tts-smoke.ts` that synthesizes "Your HKID A123456(7) expires in 25 days" and saves to `/tmp/tts-smoke.wav`

## Files in scope

- Create: `src/services/tts/index.ts` (interface)
- Create: `src/services/tts/deepgram.ts` (implementation)
- Create: `src/services/tts/types.ts`
- Create: `tests/services/tts/deepgram.test.ts`
- Create: `apps/server/scripts/tts-smoke.ts`

## Out of scope

- DO NOT touch `src/services/stt/**` (story #8)
- DO NOT touch `src/api/**` (story #11)
- DO NOT use the Deepgram SDK's `speak()` method (carry-over bug)

## Carry-over from hermes-hud (regression baseline)

- REST-not-SDK is mandatory (documented in hermes-hud skill)
- Auth header: `Token`, not `Bearer`
- Audio output: raw WAV bytes (16kHz mono PCM), NOT MP3 by default
- NO Python stdout buffering — we're in Node.js land; this is the hermes-hud Python worker bug, doesn't apply here, but the lesson stands: file-based delivery + explicit signaling > streaming pipes

## Notes

- Owner: coder (opencode subagent)
- Estimated effort: 1–2 hours
- HKID alphanumeric test is the headline — that's why we picked Aura-2 over ElevenLabs
- Smoke test must produce an audible file Ivan can listen to (verification by ear at STOP 3)