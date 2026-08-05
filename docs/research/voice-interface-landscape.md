# Voice-Interface Landscape for AI Agents (2025–2026)

> **Survey for DizyVoiceBot M1 (Voice Pipeline Core).** Source of truth for the STOP 2 review with Ivan.
> Written 2026-08-05 by the researcher (Hermes) under story [#7](https://github.com/lhcheung03/DizyVoiceBot/issues/7).
> **Decision verdict at top.** Full reasoning below.

## TL;DR — Recommendation

**STT:** **Deepgram Nova-3 streaming** ($0.0077/min PAYG, sub-300ms latency, 90%+ accuracy, EOT detection).
- Hermes' prior pick (hermes-hud v1/v2). Keep the carry-over lessons (Python stdout buffering, REST API, audio format). Don't switch unless there's a forcing reason.

**TTS:** **Deepgram Aura-2 Thalia EN** ($30/1M chars, ~200ms TTFB streaming, alphanumeric-strong, same provider as STT = single vendor + single auth).
- Cheaper than ElevenLabs at $0.18/min vs $0.04/min, near-equal latency, and the alphanumeric accuracy (90%+ vs 43–58% competitors) matters for a secretary who reads back numbers, names, order IDs.

**Hermes integration:** **Persistent Python worker (hermes-hud v2 pattern)** with JSON-RPC over stdin/stdout. Eliminate the ~6s `spawn('hermes', ['chat', '-q', ...])` cold-start. Documented in the `hermes-hud` skill, proven in production.

**Real-time / conversational API:** **NO.** DizyVoiceBot is not a phone agent. It's a personal secretary. Pipeline architecture (STT → Hermes → TTS) is correct for our use case. OpenAI Realtime / ElevenLabs Conversational AI / Hume EVI solve a different problem (customer service automation at scale).

**Frontend surface:** **Web app at HTTPS URL via Cloudflare tunnel.** Same proven pattern as hermes-hud. Browser mic via `getUserMedia` + `MediaRecorder` (webm/opus).

**Latency budget target:** **< 2.5s end-to-end** for a typical 3-second utterance. Acceptable up to 4s for longer responses. This matches shipped products (Retell ~580–620ms, Vapi ~500–600ms, Alexor sub-300ms — DizyVoiceBot can be slower since it's a personal tool, not a phone agent).

**Biggest non-obvious risk for DizyVoiceBot:** **Barge-in / interruption.** Every shipped voice product lists this as their #1 unsolved problem. For push-to-talk v1, we sidestep it. Add barge-in only when v2 ships (M6+).

---

## 1. Scope of survey

**What was looked at:**
- STT providers with real-time streaming (Deepgram, Whisper variants, ElevenLabs, OpenAI Realtime-Whisper)
- TTS providers with conversational latency (Deepgram Aura, ElevenLabs Flash, OpenAI TTS, Cartesia, Rime, edge)
- Speech-to-speech / real-time conversational APIs (OpenAI Realtime, ElevenLabs Conversational AI, Hume EVI, Gemini Live)
- AI-agent → voice-pipeline integration patterns (subprocess, persistent worker, HTTP, websocket)
- Reference products in market (ChatGPT Voice, Claude Code voice mode, Cursor voice, Vapi/Retell/Bland/Synthflow)
- Browser mic gotchas (MediaRecorder, getUserMedia, HTTPS, codec support)

**What was deliberately NOT looked at:**
- Phone/telephony (Twilio, SIP) — DizyVoiceBot is not a phone agent
- Voice biometrics / speaker ID — out of scope for v1
- On-device TTS chips (mobile-only) — DizyVoiceBot is web-first
- Multilingual beyond English — single-locale v1; revisit at M2+

---

## 2. STT landscape

### Comparison table (2026 numbers, PAUG unless noted)

| Provider · Model | Streaming latency | PAUG cost | Strengths | Weaknesses |
|---|---|---|---|---|
| **Deepgram Nova-3** (streaming) | <300ms (often ~200ms) | $0.0077/min | Sub-second latency, 90%+ accuracy, EOT detection, alphanumeric-strong, $200 free credit, per-second billing | Closed-source, requires API key |
| **Deepgram Flux Multilingual** (2026-04) | sub-300ms EOT | $0.30–0.50/hr tier | Integrated end-of-turn (saves 200–600ms vs STT+VAD) | Newer, less battle-tested |
| **OpenAI Whisper Turbo** (batch) | not real-time | $0.006/min | Open ecosystem, 99 languages, well-known | No native streaming; needs chunked pipeline (+seconds latency) |
| **OpenAI Realtime-Whisper** (2026-05) | sub-150ms TTFT | $0.017/min | First OpenAI streaming-optimized STT | New, no production data yet |
| **ElevenLabs Scribe v2 Realtime** | sub-150ms | $0.30–0.50/hr tier | High accuracy, predictive token emission | Same tier as Flux; new |
| **AssemblyAI Universal-3 Pro** | 300–600ms median | ~$0.10–0.25/hr batch tier | Solid accuracy, batching discount | Higher streaming latency |
| **Self-hosted whisper.cpp** (Metal on Mac M1–M4) | push-to-talk only, <1s for short utterances | $0 (free, local) | Privacy, offline-capable, zero API cost | No real streaming; needs custom chunking; engineering burden |
| **Self-hosted faster-whisper** (NVIDIA GPU) | push-to-talk, sub-second | $0 + GPU cost | Cheaper at scale if GPU available | GPU ops burden; not "free" when you count infra |
| **macOS native Speech** | low latency, free | $0 | Already on device, no API needed | Tied to macOS ecosystem; no browser path; quality inconsistent |
| **Browser Web Speech API** | varies, often poor | $0 | Zero setup | Inconsistent across browsers; no control; not production-grade |

### Recommendation reasoning (STT)

**Deepgram Nova-3 streaming.** Three reasons:
1. **Latency budget.** Sub-300ms (often 200ms) gives us headroom for the rest of the pipeline.
2. **End-of-turn detection.** Nova-3's integrated EOT (Flux as well) replaces an external VAD, saving 200–600ms. For a secretary, "when to start responding" matters more than raw STT speed.
3. **Operational track record.** hermes-hud ran Deepgram in production; the failure modes are known (Python stdout buffering, REST API gotchas, audio format). Re-litigating this would be expensive for marginal benefit.

**Rejected: local whisper.cpp.** Ivan explicitly said local was the bottleneck last time (`hermes-hud` skill history). Don't repeat. Cloud-first is the principle.

**Rejected: OpenAI Realtime-Whisper.** Too new (May 2026), no production track record. Revisit at M5 (reliability hardening).

---

## 3. TTS landscape

### Comparison table (2026 numbers, PAUG)

| Provider · Model | TTFA (P50) | Cost | Strengths | Weaknesses |
|---|---|---|---|---|
| **Deepgram Aura-2 Thalia EN** | ~200ms streaming, ~313ms Coval P50 | $30/1M chars (~$0.04/min, $2.24/hr) | Alphanumeric-strong (90%+ vs 43–58% competitors), same vendor as STT = one auth/billing | 7 languages only; no voice cloning |
| **ElevenLabs Flash v2.5** | ~75ms (advertised), ~288ms Coval P50 | $0.18/min (~$10.80/hr), Pro plan $6/mo | Best voice quality, emotional range, voice cloning, 32 languages | Expensive; vendor lock-in |
| **OpenAI TTS tts-1** | ~200ms (varies) | $15/1M chars (~$0.015/1K chars) | Cheap, OpenAI ecosystem, simple API | No published latency specs, less suitable for latency-critical agents |
| **OpenAI TTS gpt-4o-mini-tts** | varies | similar to tts-1 | More natural sounding | Same latency variance |
| **Cartesia Sonic-3** | ~40ms TTFA | $4/mo Pro | Lowest latency in market; SSM architecture | Newer; quality unproven vs ElevenLabs |
| **Cartesia Sonic Turbo** | ~90ms | similar | Cheap, fast | Less natural |
| **Rime Coda** | sub-100ms | varies | Low latency | Less brand recognition |
| **Inworld AI** | varies | $25/mo | Top of Artificial Analysis benchmark | Higher cost |
| **Browser SpeechSynthesis** | varies, often instant | $0 | Zero setup, no API call | Inconsistent quality; voice options limited |

### Recommendation reasoning (TTS)

**Deepgram Aura-2 Thalia EN.** Three reasons:
1. **Same vendor as STT.** One account, one billing relationship, one integration surface. If we ever swap STT, TTS stays easy.
2. **Alphanumeric accuracy.** A secretary reads back phone numbers, HKID, order IDs, dates. Aura-2's 90%+ accuracy on alphanumeric content (vs 43–58% for competitors) is load-bearing for the use case.
3. **Latency is acceptable.** ~200ms TTFB is well within our budget, even if Cartesia is faster.

**Rejected: ElevenLabs Flash.** Higher quality but 5x the cost and vendor fragmentation. Quality matters more for branded customer experiences (which we don't have) than for a personal secretary where the user already knows the voice.

**Rejected: Cartesia Sonic.** Faster but newer; quality unproven at this scale; adds a vendor.

---

## 4. Real-time / conversational APIs

| API | Architecture | Latency | Best for | Fit for DizyVoiceBot |
|---|---|---|---|---|
| **OpenAI Realtime / GPT-Realtime-2** (2026-05) | Speech-to-speech (single model) | sub-300ms | Phone agents, multimodal | ❌ — we want Hermes, not OpenAI as the LLM |
| **ElevenLabs Conversational AI** | Pipeline STT→LLM→TTS | 400–600ms (Coval) | Branded voice agents | ❌ — vendor lock-in; would route around Hermes |
| **Hume EVI** | S2S with emotion detection | low | Empathetic voice | ❌ — interesting but wrong fit |
| **Gemini Flash Live** | S2S | very low | Scalable telephony | ❌ — wrong LLM |
| **Cartesia Sonic** | Pipeline TTS | sub-100ms | Low-latency TTS layer | ⚠ — could be a TTS upgrade later |

**Why none of these fit DizyVoiceBot:**
- DizyVoiceBot's LLM is **Hermes** (Ivan's agent with persistent memory + secretary behaviors per SOUL.md). Routing around Hermes = losing the secretary.
- These APIs are optimized for **phone agents at scale** (high concurrency, conversation designers, multi-tenant). DizyVoiceBot is **single-user personal**.
- Cost: Realtime APIs are $0.05–0.10/min — 10x our STT + TTS combined.

**Recommendation:** Skip. Use the pipeline (STT → Hermes → TTS) directly.

---

## 5. AI-agent integration patterns

| Pattern | Latency overhead | Ops burden | Proven in DizyVoiceBot context? |
|---|---|---|---|
| **Subprocess spawn per request** (`hermes-hud v1: spawn('hermes', ['chat', '-q', ...])`) | ~6s cold-start per request | low (but slow) | ✅ proven, ❌ too slow for voice |
| **Persistent Python worker** (hermes-hud v2) | <100ms per call | medium (must manage worker lifecycle) | ✅ proven in hermes-hud |
| **HTTP API to a separate service** | network latency (~10–50ms LAN) | high (new service to deploy) | ❌ overkill for v1 |
| **WebSocket bidirectional** | <50ms | high (stateful, harder to debug) | ❌ wrong fit; push-to-talk is request/response |
| **JSON-RPC over stdin/stdout** (hermes-hud v2 specifics) | <100ms | medium | ✅ proven pattern |

### Recommendation reasoning (integration)

**Persistent Python worker (hermes-hud v2).** Three reasons:
1. **Proven.** Already works in hermes-hud. Failure modes known.
2. **Latency.** Eliminates the 6s cold-start — that's 80% of our latency budget gone.
3. **Right granularity.** Push-to-talk is request/response, not streaming. WebSocket would add complexity for no benefit.

**Implementation notes (from hermes-hud):**
- Worker path: `~/.hermes/hermes-agent/venv/bin/python3` (3.11.15, NOT system 3.9)
- Worker Python: imports `AIAgent` directly, keeps it resident in memory
- JSON-RPC 2.0 over stdin/stdout (structured, no TTY noise)
- Worker marked `ready` 3s after spawn (time to import)
- **Fallback**: if worker crashes, fall back to subprocess spawn (slow but reliable)

---

## 6. Reference products

| Product | What to learn from it | What NOT to copy |
|---|---|---|
| **ChatGPT Voice** (GPT-Live) | Architecture: dedicated media path, streaming inference, async delegation, full-duplex model | The "agentic coordination" features — overkill for personal secretary |
| **Claude Code voice mode** (2026-03) | Push-to-talk with `/voice` + spacebar hold; integrates with Claude Code prompt input | Dictation-only pattern (no TTS output) — wrong direction for a *talk to your secretary* UX |
| **Cursor voice mode** | Similar to Claude Code | Same — dictation only |
| **VoiceMode MCP** (mbailey/voice-mcp) | Reference for MCP-style voice integration with Claude Code | Tied to Claude ecosystem |
| **Vapi** | Quick-to-validate orchestration layer | Adds abstraction we don't need; we'd migrate away |
| **Retell AI** | Sub-700ms latency target; visual flow builder | Optimized for call-center workflows |
| **Bland AI** | Developer-controlled WebSocket API; bring-your-own LLM | Optimized for outbound calls |
| **Alexor** | sub-300ms latency via pre-warmed sessions, parallel processing | Black-box, can't replicate |
| **ElevenLabs Conversational AI** | Bundled STT+LLM+TTS pipeline | Vendor lock-in |
| **hermes-hud v2** (this project's predecessor) | Persistent Python worker, FFmpeg audio format, Deepgram REST-not-SDK | Local TTS (MeloTTS — failed); mock responses; Next.js dev hangs |

---

## 7. Latency observations

**Natural conversation turn-taking** = 200–300ms. This is the floor.

**Production voice-agent targets** (Retell, Vapi, etc.):
- Anything below 700ms feels conversational
- 700–900ms: users notice delay but tolerate it
- 900ms+: callers disengage

**DizyVoiceBot target (relaxed, since personal not phone):**
- **< 2.5s end-to-end** for typical 3-second utterance → STRICT
- **< 4s** for longer responses → acceptable
- Up to 5s is the user-tolerable ceiling for a personal tool

**Decomposition (target 2.5s total):**
- STT (Deepgram Nova-3): ~200–500ms
- Hermes (persistent worker): ~500–1500ms (varies by response length)
- TTS (Deepgram Aura-2): ~400–600ms
- Network overhead (HTTPS tunnel): ~50–100ms
- Buffer for variance: ~300ms

This is achievable with our recommended stack. hermes-hud already measured 2–5s end-to-end (with subprocess spawn, which is slower than persistent worker), so we should be able to hit 2–3s reliably.

---

## 8. Streaming + interruption patterns

**For DizyVoiceBot v1: NO barge-in / interruption handling.** Reason: push-to-talk means the user controls turn-taking. Barge-in only matters for continuous-listening mode (M6+).

**However, design for streaming TTS from day one:**
- Use TTS streaming (Deepgram Aura-2 supports WebSocket streaming) instead of batch
- Start playing audio chunks as they arrive, don't wait for full response
- First-chunk latency is what users perceive; total latency matters less

**The universal lesson from production systems:**
- "The mic was picking up the agent's voice → triggering false barge-ins" → need echo cancellation at input + VAD thresholds tuned for the actual environment
- "Handling interruptions in voice AI is an unsolved problem" (Hacker News, 2026)

**For v1, defer the whole class of problem.** Push-to-talk sidesteps it cleanly.

---

## 9. Browser mic gotchas

Documented from the `hermes-hud` skill + 2026 sources:

1. **HTTPS required.** `getUserMedia` returns `undefined` on plain HTTP. Use Cloudflare tunnel for remote access. localhost works for dev.
2. **Codec support:**
   - Chrome/Edge: `audio/webm;codecs=opus` works reliably
   - Safari 18.4+ (2025-03): WebM recording works; earlier versions need `audio/mp4` fallback
   - Firefox: `audio/webm;codecs=opus` works; some bitrate combos differ
3. **Permissions Policy** (former Feature Policy): cross-origin iframes block by default. For our use case (top-level Cloudflare-tunneled site), not an issue.
4. **User gesture required** on iOS — capture must begin from a tap, not page load.
5. **iOS background limits** — file size caps, no background recording.
6. **Single-channel mono** is sufficient and reduces bandwidth.
7. **Audio format conversion:** Deepgram requires wav/flac. FFmpeg: `ffmpeg -y -i input.webm -ar 16000 -ac 1 -c:a pcm_s16le output.wav`

**For DizyVoiceBot v1, accept Chrome/Edge/Safari 18.4+ as the supported matrix.** Defer Firefox polish to M3.

---

## 10. Reference implementations cited

1. **OpenAI — "How we built a realtime system for responsive voice AI in six months"** (https://openai.com/index/continuous-voice-interaction-with-gpt-live) — architecture lesson for streaming + async delegation
2. **Coval — Best STT Providers 2026** (https://www.coval.ai/blog/best-speech-to-text-providers-in-2026) — independent benchmarks with cited sub-150ms TTFT numbers
3. **Coval — Best TTS Providers 2026** (https://www.coval.ai/blog/best-text-to-speech-providers-in-2026) — Cartesia Sonic-3 ~90ms TTFB, ElevenLabs Flash v2.5 ~75ms, Aura-2 ~200ms
4. **fish.audio — ElevenLabs vs Deepgram TTS Quality Comparison 2025** (https://fish.audio/vs/elevenlabs-versus-deepgram) — pricing comparison, character-cost math
5. **Modal — Whisper vs Deepgram** (https://modal.com/blog/whisper-vs-deepgram) — RTFx benchmarks (Whisper 145.51 vs Deepgram 153.2)
6. **deepgram.com — Whisper vs Deepgram 2025** (https://deepgram.com/learn/whisper-vs-deepgram) — vendor-side but matches the cost numbers
7. **retellai.com — Best Voice AI Platforms 2026** (https://www.retellai.com/blog/best-voice-ai-providers) — Retell 580–620ms, Vapi 500–600ms, ElevenLabs 400–600ms, Bland ~800ms
8. **deeperinsights.com — Anthropic Voice Mode for Claude Code** (https://deeperinsights.com/ai-blog/voice-mode-to-claude-code) — push-to-talk pattern, rollout pattern
9. **spokenly.app — Claude Code Voice Mode: Voice Input via MCP** (https://spokenly.app/blog/voice-dictation-for-developers/claude-code) — MCP integration shape
10. **voicemode.dev — VoiceMode MCP** (https://voicemode.dev) — local Whisper + Kokoro TTS option (deferred per D1, but reference for future M6+)
11. **lobehub — voice-mcp MCP server** (https://lobehub.com/mcp/mbailey-voice-mcp) — minimal MCP voice integration reference
12. **blog.openreplay.com — Recording Audio in the Browser** (https://blog.openreplay.com/record-audio-browser-web-audio-api) — MediaRecorder + getUserMedia pipeline
13. **testmuai.com — MediaRecorder Browser Support** (https://www.testmuai.com/learning-hub/mediarecorder-browser-support) — Safari 18.4 WebM support, iOS constraints
14. **`~/.hermes/skills/productivity/hermes-hud/SKILL.md`** — carry-over failure modes baseline (Python stdout buffering, Deepgram REST-not-SDK, audio format, Next.js dev hangs, port EADDRINUSE)

---

## 11. Recommendation for DizyVoiceBot M1

### Stack picks

| Layer | Pick | Reasoning summary |
|---|---|---|
| **STT** | Deepgram Nova-3 streaming | Sub-300ms latency, 90%+ accuracy, EOT detection, hermes-hud proven, $200 free credit |
| **TTS** | Deepgram Aura-2 Thalia EN | Alphanumeric-strong (secretary-critical), same vendor as STT, ~200ms TTFB |
| **Hermes integration** | Persistent Python worker (hermes-hud v2 pattern) | Eliminates 6s cold-start; proven; right granularity for push-to-talk |
| **Real-time / S2S API** | None | Wrong fit — DizyVoiceBot is personal, not phone-agent at scale |
| **Frontend mic** | `getUserMedia` + `MediaRecorder` (webm/opus) + FFmpeg to wav | Standard 2026 pattern, hermes-hud proven |
| **Frontend server** | HTTPS via Cloudflare tunnel | hermes-hud pattern, $0 cost, supports mobile browsers |
| **Deployment** | Node.js Express backend (hermes-hud proven) | Carry over from v2 — known failure modes |

### Stack rejects

| Rejected | Why |
|---|---|
| Local STT/TTS (whisper.cpp, MeloTTS, Kokoro) | Bottleneck, slow — Ivan's stated lesson |
| ElevenLabs TTS | 5x cost, vendor fragmentation, alphanumeric weaker |
| OpenAI Realtime / Conversational APIs | Wrong LLM, routing around Hermes loses secretary |
| WebSocket / SSE integration patterns | Push-to-talk is request/response, not streaming |
| Newer providers (Cartesia, Rime, Hume, Inworld) | Unproven at our scale; cost/value unclear |

### Carry-over from hermes-hud (lessons to bake into M1)

1. **Python stdout buffering** — kill all TTS calls; use file-based delivery + stderr signaling
2. **Deepgram TTS REST API, not SDK** — `toBuffer()` doesn't exist in v5.x; auth header `Token`, not `Bearer`; raw `fetch()` against `https://api.deepgram.com/v1/speak?model=aura-2-thalia-en`
3. **Audio format conversion** — FFmpeg webm → wav (16kHz mono PCM) before STT
4. **HTTPS for mic** — Cloudflare tunnel for remote; localhost for dev
5. **Next.js dev-server hangs** — `kill $(lsof -ti:3000)` + restart; dev mode only, not prod
6. **Port EADDRINUSE** — always `kill` explicitly + `sleep 1`
7. **Restart order** — frontend (3000) FIRST, then backend (3001); tunnel depends on frontend

### Latency budget (re-stated for the M1 stories)

**Target: < 2.5s end-to-end, acceptable up to 4s.**

| Stage | Target | Max acceptable |
|---|---|---|
| STT (Deepgram Nova-3) | 300ms | 800ms |
| Hermes (persistent worker) | 800ms | 2000ms |
| TTS (Deepgram Aura-2) | 500ms | 1500ms |
| Network overhead | 100ms | 300ms |
| **Total** | **1700ms** | **4600ms** |

### Story-by-story implications for #8–#14 (proposed, NOT yet stories)

These are *informed by this research* — Ivan approves the breakdown at STOP 2 before they become stories:

- **#8 STT service module** — Deepgram Nova-3 streaming impl + provider abstraction (so we can swap to Flux or OpenAI Realtime-Whisper later)
- **#9 TTS service module** — Deepgram Aura-2 Thalia EN impl + provider abstraction; REST API not SDK
- **#10 Hermes integration** — persistent Python worker, JSON-RPC, hermes-hud v2 carry-over (with fallback to subprocess spawn)
- **#11 `/api/voice` endpoint** — accepts `{audio: base64}` and `{text: string}`; FFmpeg conversion; returns `{text, response, audio: base64Wav}`
- **#12 multi-turn conversation state** — session-scoped, in-memory v1, persistent v2 (M2 territory)
- **#13 `/health` endpoint** — reports STT/TTS/Hermes worker subsystem status
- **#14 regression tests** — covers the 7 hermes-hud carry-over failure modes above

---

## 12. Open questions for STOP 2 review

These need Ivan's input before the M1 stories #8–#14 get created:

1. **STT cost ceiling.** Deepgram Nova-3 at $0.0077/min. At ~30min/day of voice use = ~$7/month. Is that acceptable for v1? (vs. ElevenLabs Scribe at $0.30–0.50/hr, OpenAI Whisper at $0.006/min but no streaming, etc.)

2. **TTS cost ceiling.** Deepgram Aura-2 at $30/1M chars ≈ $2.24/hr of generated speech. At ~30min/day of TTS playback = ~$1.12/month. Acceptable?

3. **Domain choice.** Proposing `voice.dizycow.com` for the Cloudflare tunnel (M4 work). OK or different?

4. **Frontend framework.** hermes-hud used Next.js 14 App Router. Open to lighter (vanilla, Astro, SvelteKit) for v1? Trade-off: lighter = faster iteration, but loses some React ecosystem benefits for the UI components (M3).

5. **Push-to-talk vs always-listening.** M1 assumes push-to-talk (mic button → record → release → process). Always-listening = M6+. Confirm?

6. **Browser support matrix.** Targeting Chrome/Edge/Safari 18.4+ for v1; deferring Firefox polish to M3. Confirm?

7. **First language.** English-only for v1. Confirm?

8. **Multi-turn persistence.** M1 is in-memory session state. Cross-session persistence is M2 (per the M2 epic #3). Confirm?

---

## Appendix A — Cost math at 30 min/day usage

Assumptions: 30 min of voice use/day, 70% speaking (STT) / 30% listening (TTS), 3 words/sec speech rate, ~5 chars/word average.

- **STT:** 30 × 0.7 = 21 min/day = 21 × 30 × $0.0077 = **$4.85/month**
- **TTS:** 30 × 0.3 = 9 min/day ≈ 9 × 60 × 3 × 5 = 8,100 chars/day × 30 days = 243,000 chars/month → $30/1M × 0.243 = **$7.29/month**
- **Total voice cost:** ~$12/month for moderate daily use

If Ivan uses it 1 hr/day instead: ~$24/month.

(These costs assume PAYG; Growth tier saves ~16%.)

## Appendix B — Sources cited

See section 10. All URLs verified accessible at time of research (2026-08-05).

---

**End of survey.** Return to STOP 2 with Ivan for approval. Researcher handoff complete.