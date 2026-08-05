// src/services/tts/types.ts
//
// Shared types for the TTS service module. The provider abstraction boundary
// lives here so swapping Deepgram → ElevenLabs → Cartesia is a single-file
// change. Per D7 / PLAN.md, M1 keeps the surface minimal.

/** Audio output format. Defaults to wav (16kHz mono PCM) to match STT input. */
export type TtsAudioFormat = "wav" | "mp3";

/** Optional per-request overrides. All fields are optional. */
export interface TtsSynthesizeOptions {
  /** Voice model ID; provider-specific. Defaults to provider's default voice. */
  voice?: string;
  /** Output container. Defaults to "wav". */
  format?: TtsAudioFormat;
}

/**
 * Cost telemetry for a single synthesis request. Attached to logs and to the
 * `(req, cost)` callback so callers can bill / track spend. Computed locally
 * from char count × rate model — the provider does not return this in-band
 * on the speak endpoint.
 */
export interface TtsCostInfo {
  /** Character count of input text (post-trim). */
  chars: number;
  /** Cost in USD. */
  costUsd: number;
  /** Rate model used (e.g. "deepgram-aura-2-30usd-per-1M"). */
  rateModel: string;
}

/** Metadata returned alongside the audio buffer for diagnostics. */
export interface TtsSynthesizeResult {
  /** Raw audio bytes (WAV 16kHz mono PCM by default). */
  audio: Buffer;
  /** Echoed format. */
  format: TtsAudioFormat;
  /** Echoed voice ID. */
  voice: string;
  /** Wall-clock TTFB in ms (time-to-first-byte). For batch synthesize this is
   * effectively the round-trip time; for streaming it's the time to yield the
   * first chunk. */
  ttfbMs: number;
  /** Wall-clock duration in ms (time from request start to last byte). */
  totalMs: number;
  /** Cost telemetry. */
  cost: TtsCostInfo;
}

/** A single chunk yielded by the streaming interface. */
export interface TtsStreamChunk {
  /** Audio bytes for this chunk. */
  audio: Buffer;
  /** 0-based sequence index. */
  index: number;
  /** Cumulative bytes streamed so far. */
  bytesSoFar: number;
}

/** Optional logger injected by the host (defaults to console). */
export interface TtsLogger {
  info: (msg: string, meta?: Record<string, unknown>) => void;
  warn: (msg: string, meta?: Record<string, unknown>) => void;
  error: (msg: string, meta?: Record<string, unknown>) => void;
}

// ---------------------------------------------------------------------------
// Errors (so callers can distinguish auth/network/format failures)
// ---------------------------------------------------------------------------

/** Base class for all TTS errors. */
export abstract class TtsError extends Error {
  abstract readonly code: string;
  override readonly name: string = "TtsError";
  constructor(message: string, public readonly cause?: unknown) {
    super(message);
  }
}

/** 401 / 403 from the provider — invalid or missing API key. */
export class TtsAuthError extends TtsError {
  readonly code: string = "tts_auth_error";
  override readonly name = "TtsAuthError";
}

/** 4xx other than auth — bad request, unsupported voice, etc. */
export class TtsBadRequestError extends TtsError {
  readonly code: string = "tts_bad_request";
  override readonly name = "TtsBadRequestError";
  constructor(
    message: string,
    public readonly status: number,
    public readonly body: string,
  ) {
    super(message);
  }
}

/** 5xx from the provider — transient, caller should retry. */
export class TtsServerError extends TtsError {
  readonly code: string = "tts_server_error";
  override readonly name = "TtsServerError";
  constructor(
    message: string,
    public readonly status: number,
    public readonly body: string,
  ) {
    super(message);
  }
}

/** Network failure (DNS, TCP, TLS, timeout). */
export class TtsNetworkError extends TtsError {
  readonly code: string = "tts_network_error";
  override readonly name = "TtsNetworkError";
}

/** Provider-specific rate limit (429). */
export class TtsRateLimitError extends TtsError {
  readonly code: string = "tts_rate_limit";
  override readonly name = "TtsRateLimitError";
  constructor(
    message: string,
    public readonly retryAfterMs?: number,
  ) {
    super(message);
  }
}
