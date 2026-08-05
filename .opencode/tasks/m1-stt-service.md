# Coder task — STT service module

## Context

DizyVoiceBot M1 — Voice pipeline core. STT is the first half of the pipeline. Per the voice-interface landscape research (`docs/research/voice-interface-landscape.md`, STOP 2 approved), the pick is **Deepgram Nova-3 streaming**. The hermes-hud skill at `~/.hermes/skills/productivity/hermes-hud/` documents the carry-over failure modes — bake them in from day one.

This is a **provider-abstracted** service module. v1 ships the Deepgram implementation. The interface must allow swapping to Deepgram Flux Multilingual, OpenAI Realtime-Whisper, or AssemblyAI without changing the rest of the pipeline.

## Acceptance criteria

- [ ] STT service interface defined at `src/services/stt/index.ts` with method `transcribe(audio: Buffer | Stream, opts?: { language?: string; interim?: boolean }): Promise<TranscriptResult>`
- [ ] Deepgram implementation at `src/services/stt/deepgram.ts` using **Nova-3 streaming** model
- [ ] Per-second billing honored (no 15-second rounding — use Deepgram's streaming endpoint, NOT pre-recorded)
- [ ] End-of-turn (EOT) detection enabled (Nova-3's integrated EOT — do NOT add an external VAD)
- [ ] Audio format requirement enforced: input must be wav/flac 16kHz mono PCM. Reject other formats with a clear error.
- [ ] Streaming interface: `transcribeStream(stream)` returns an async iterator of partial transcripts (for future M6 barge-in)
- [ ] Latency budget verification: 95th percentile < 800ms for a 3-second utterance (target: 300ms)
- [ ] Unit tests at `tests/services/stt/deepgram.test.ts`:
  - Happy path: 3-second wav → correct transcript
  - Audio format rejection: mp3 → 400 error
  - Auth failure: invalid key → throws AuthError
  - Network timeout: slow response → throws TimeoutError, NOT hangs
- [ ] Cost instrumentation: log per-request cost estimate based on audio duration × $0.0077/min
- [ ] Smoke test command at `apps/server/scripts/stt-smoke.ts` that hits a real Deepgram key + asserts transcript quality on a fixture

## Files in scope

- Create: `src/services/stt/index.ts` (interface)
- Create: `src/services/stt/deepgram.ts` (implementation)
- Create: `src/services/stt/types.ts` (TranscriptResult, errors)
- Create: `tests/services/stt/deepgram.test.ts`
- Create: `apps/server/scripts/stt-smoke.ts`

## Out of scope

- DO NOT touch `src/services/tts/**` (story #9)
- DO NOT touch `src/api/**` (story #11)
- DO NOT add an external VAD — Nova-3 has integrated EOT
- DO NOT implement local STT fallback — research rejected it

## Carry-over from hermes-hud (regression baseline)

- Deepgram SDK v5: use `deepgram.listen.v1.media.transcribeFile()` for pre-recorded fallback; for streaming use the WebSocket endpoint
- Don't use the deprecated `deepgram.transcription.syncPrerecorded()`
- API key from `process.env.DEEPGRAM_API_KEY` (existing key at `hermes-hud/server/.env` may work for dev; rotate if expired)

## Notes

- Owner: coder (opencode subagent, model `deepseek/deepseek-v4-pro`)
- Estimated effort: 1–2 hours of focused work
- Test fixtures: use the same audio files hermes-hud used, OR record a fresh 3-second test clip