// src/services/tts/index.ts
//
// TTS service interface — provider-abstracted, asynchronous, streaming-capable.
//
// Per PLAN.md §Stack: v1 ships Deepgram Aura-2 Thalia EN. Swapping providers
// (ElevenLabs, Cartesia, etc.) is a single-file change at the implementation
// layer; pipeline code only talks to this interface.

export type {
  TtsAudioFormat,
  TtsSynthesizeOptions,
  TtsCostInfo,
  TtsSynthesizeResult,
  TtsStreamChunk,
  TtsLogger,
} from "./types.ts";
import type { TtsSynthesizeOptions, TtsStreamChunk } from "./types.ts";
export {
  TtsError,
  TtsAuthError,
  TtsBadRequestError,
  TtsServerError,
  TtsNetworkError,
  TtsRateLimitError,
} from "./types.ts";

/**
 * Provider-agnostic TTS service.
 *
 * Synchronous (batch) API:
 *   const buf = await tts.synthesize("Hello world");
 *   // → WAV 16kHz mono PCM Buffer
 *
 * Streaming API:
 *   for await (const chunk of tts.synthesizeStream("Hello world")) {
 *     // chunk.audio is a Buffer of WAV bytes
 *   }
 *
 * Implementations MUST:
 * - Resolve `synthesize()` with a Buffer containing the full audio.
 * - Validate `text` non-empty (returning an empty Buffer for empty input is
 *   acceptable but not throwing — matches brief).
 * - Surface provider errors via the typed errors in `./types.ts`.
 * - Emit a cost log line per request (char count × rate model).
 */
export interface TtsService {
  /**
   * Synthesize text to audio. Returns a Buffer of the requested format.
   *
   * @param text  Text to speak. After trim, empty strings return an empty Buffer.
   * @param opts  Optional voice/format overrides.
   */
  synthesize(
    text: string,
    opts?: TtsSynthesizeOptions,
  ): Promise<Buffer>;

  /**
   * Streaming variant. Returns an async iterator yielding audio chunks as
   * they arrive from the provider. The first chunk is yielded as soon as
   * the first bytes are available (TTFB latency).
   *
   * For batch providers, this is a single-chunk iterator over the buffer
   * returned by `synthesize()`. For true streaming providers it yields
   * as bytes arrive.
   */
  synthesizeStream(
    text: string,
    opts?: TtsSynthesizeOptions,
  ): AsyncIterable<TtsStreamChunk>;

  /** Provider identifier for diagnostics / logs ("deepgram", "elevenlabs", ...). */
  readonly provider: string;
}
