/**
 * STT service — provider-abstracted speech-to-text.
 *
 * v1 ships the Deepgram Nova-3 streaming implementation (`deepgram.ts`).
 * The `SttService` interface is the seam that lets the rest of the pipeline
 * swap providers (Deepgram Flux, OpenAI Realtime-Whisper, AssemblyAI)
 * without touching callers.
 */

export interface TranscriptResult {
  /** Final, stable transcript text. */
  text: string;
  /** Model confidence in [0, 1]. 0 when unknown. */
  confidence: number;
  /** Audio duration in seconds (derived from the container header). */
  duration: number;
  language?: string;
  /**
   * Estimated cost in USD for this request, based on
   * audio duration × $0.0077/min (Deepgram Nova-3 PAYG).
   */
  costEstimateUsd: number;
  /** Model id used (e.g. `nova-3`). */
  model: string;
}

/**
 * Chunks yielded by `SttService.transcribeStream`.
 * `partial` = interim hypothesis, `final` = stable result,
 * `end_of_turn` = Nova-3 integrated EOT signal (no external VAD).
 */
export type TranscriptChunk =
  | { type: 'partial'; text: string }
  | { type: 'final'; text: string; confidence: number; duration: number }
  | { type: 'end_of_turn'; text: string; lastWordEndMs: number };

export interface TranscribeOptions {
  /** BCP-47 language hint, e.g. `en`. Optional; Deepgram auto-detects. */
  language?: string;
  /** Emit interim results. For `transcribe` this is a no-op on the returned value. */
  interim?: boolean;
  /** Abort the request after this many ms. Defaults to the service default (15s). */
  timeoutMs?: number;
  /** Override the default logger (defaults to console). */
  logger?: Logger;
}

export interface Logger {
  info(message: string): void;
  warn(message: string): void;
  error(message: string): void;
}

export interface SttService {
  /**
   * Transcribe a wav/flac 16kHz mono PCM buffer or readable stream.
   * Uses the Deepgram streaming (WebSocket) endpoint so billing is
   * per-second, not the 15-second pre-recorded minimum.
   *
   * Rejects with `FormatError` for unsupported audio formats.
   */
  transcribe(
    audio: Buffer | NodeJS.ReadableStream,
    opts?: TranscribeOptions,
  ): Promise<TranscriptResult>;

  /**
   * Stream partial transcripts from a readable stream of audio.
   * Async iterator of `TranscriptChunk` (partial / final / end_of_turn).
   * Reserved for M6 barge-in.
   */
  transcribeStream(
    audio: NodeJS.ReadableStream,
    opts?: TranscribeOptions,
  ): AsyncIterable<TranscriptChunk>;

  /** Close any pooled connection (graceful shutdown / test teardown).
   *  Optional — callers use `service.close?.()`. */
  close?(): Promise<void> | void;
}

export type SttProvider = 'deepgram';

/** Base class for all STT errors. `status` maps to an HTTP status. */
export class SttError extends Error {
  readonly code: string;
  readonly status: number;

  constructor(code: string, status: number, message: string) {
    super(message);
    this.name = new.target.name;
    this.code = code;
    this.status = status;
  }
}

/** Invalid or missing API key (HTTP 401). */
export class AuthError extends SttError {
  constructor(message: string) {
    super('auth_failed', 401, message);
  }
}

/** Audio format rejected — only wav/flac 16kHz mono PCM is accepted (HTTP 400). */
export class FormatError extends SttError {
  constructor(message: string) {
    super('unsupported_audio_format', 400, message);
  }
}

/** The request exceeded the latency budget (HTTP 408). */
export class TimeoutError extends SttError {
  constructor(message: string) {
    super('timeout', 408, message);
  }
}

/** Transport-level failure talking to the provider (HTTP 502). */
export class SttNetworkError extends SttError {
  constructor(message: string) {
    super('network', 502, message);
  }
}
