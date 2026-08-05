// src/services/tts/deepgram.ts
//
// Deepgram Aura-2 Thalia EN TTS implementation.
//
//// CRITICAL — carry-over from hermes-hud (see ~/.hermes/skills/productivity/hermes-hud/SKILL.md
// § "Deepgram TTS — Must Use REST API, Not SDK (v5.3.0)"):
//
//   - The @deepgram/sdk v5.x SDK's `speak.v1.audio.generate().toBuffer()` does
//     NOT exist. We MUST use raw `fetch()` against the REST endpoint.
//   - Authorization header MUST be `Authorization: Token <key>`, NOT `Bearer`.
//   - Read response as `arrayBuffer()`, convert to Node.js `Buffer` via
//     `Buffer.from(arrayBuffer)`. Don't try to stream-decode — file-based
//     delivery (or a single in-memory buffer) is the safe pattern.
//
// Endpoint: POST https://api.deepgram.com/v1/speak?model=aura-2-thalia-en
// Doc: https://developers.deepgram.com/reference/text-to-speech-api
//
// Audio format negotiation (query params):
//   - encoding=linear16 + sample_rate=16000 + channels=1 → raw 16-bit PCM
//   - container=none → no WAV header, just raw PCM bytes
//   - We want WAV with a proper header (so the browser can play it), so we
//     use container=wav + encoding=linear16 + sample_rate=16000 + channels=1.
//     Deepgram prepends a WAV header matching the PCM params. The output
//     is a valid .wav file consumable by both browsers and STT inputs.
//
// Cost: $30 per 1M characters (per deepgram.com pricing). 400 char response
// ≈ $0.012 per turn. We log per-request cost for billing/diagnostics.

import type {
  TtsLogger,
  TtsStreamChunk,
  TtsSynthesizeOptions,
  TtsSynthesizeResult,
} from "./types.ts";
import {
  TtsAuthError,
  TtsBadRequestError,
  TtsNetworkError,
  TtsRateLimitError,
  TtsServerError,
} from "./types.ts";
import type { TtsService } from "./index.ts";

/** Default model — the brief specifies Aura-2 Thalia EN. */
export const DEFAULT_MODEL = "aura-2-thalia-en";

/** Default sample rate — 16kHz to match STT input. */
export const DEFAULT_SAMPLE_RATE = 16_000;

/** Default channel count — mono to match STT input. */
export const DEFAULT_CHANNELS = 1;

/** Default output format — wav (raw PCM with WAV header). */
export const DEFAULT_FORMAT = "wav" as const;

/** PAYG rate: $30 per 1,000,000 characters. */
export const COST_PER_CHAR_USD = 30 / 1_000_000;

/** Rate model identifier, surfaced in cost telemetry. */
export const RATE_MODEL = "deepgram-aura-2-30usd-per-1M";

/** Default request timeout (ms). 30s is generous for a single sentence. */
export const DEFAULT_TIMEOUT_MS = 30_000;

/** Default fetch implementation — overridable for tests. */
export type FetchLike = (
  input: string | URL,
  init?: RequestInit,
) => Promise<Response>;

/** Default abort signal — overridable for tests. */
export type AbortSignalFactory = (ms: number) => AbortSignal;

/** Configuration for the Deepgram TTS service. */
export interface DeepgramTtsConfig {
  /** API key. Falls back to `process.env.DEEPGRAM_API_KEY`. */
  apiKey?: string;
  /** Default voice. Defaults to `aura-2-thalia-en`. */
  defaultVoice?: string;
  /** Default sample rate. Defaults to 16000. */
  sampleRate?: number;
  /** Default channel count. Defaults to 1. */
  channels?: number;
  /** Default output format. Defaults to "wav". */
  defaultFormat?: "wav" | "mp3";
  /** Request timeout in ms. Defaults to 30000. */
  timeoutMs?: number;
  /** Override fetch (for tests). */
  fetchImpl?: FetchLike;
  /** Override AbortSignal.timeout (for tests). */
  abortSignalFactory?: AbortSignalFactory;
  /** Logger. Defaults to console. */
  logger?: TtsLogger;
}

const DEFAULT_LOGGER: TtsLogger = {
  info: (msg, meta) => console.log(`[tts:deepgram] ${msg}`, meta ?? ""),
  warn: (msg, meta) => console.warn(`[tts:deepgram] ${msg}`, meta ?? ""),
  error: (msg, meta) => console.error(`[tts:deepgram] ${msg}`, meta ?? ""),
};

/**
 * Build the Deepgram REST endpoint URL with the audio format query params.
 * Pure function — easy to unit-test.
 */
export function buildSpeakUrl(params: {
  model: string;
  format: "wav" | "mp3";
  sampleRate: number;
  channels: number;
}): string {
  const url = new URL("https://api.deepgram.com/v1/speak");
  url.searchParams.set("model", params.model);
  // container=wav → Deepgram prepends a WAV header. container=mp3 → MP3
  // container. (For raw PCM we would use container=none.)
  url.searchParams.set("container", params.format);
  // encoding=linear16 for wav; encoding=mp3 for mp3.
  url.searchParams.set(
    "encoding",
    params.format === "wav" ? "linear16" : "mp3",
  );
  url.searchParams.set("sample_rate", String(params.sampleRate));
  url.searchParams.set("channels", String(params.channels));
  return url.toString();
}

/**
 * Compute cost in USD for a given character count.
 * Pure function — easy to unit-test.
 */
export function computeCostUsd(chars: number): number {
  return chars * COST_PER_CHAR_USD;
}

/**
 * Map a non-ok Response to a typed TtsError. The body is consumed as text
 * (capped) so we can include it in the error message.
 */
async function mapHttpError(response: Response): Promise<Error> {
  const body = await response.text().catch(() => "<unreadable body>");
  const truncated = body.length > 500 ? body.slice(0, 500) + "…" : body;
  const message = `Deepgram TTS ${response.status}: ${truncated}`;
  switch (response.status) {
    case 401:
    case 403:
      return new TtsAuthError(message);
    case 429: {
      const retryAfter = response.headers.get("retry-after");
      const retryAfterMs = retryAfter
        ? Number.parseInt(retryAfter, 10) * 1000
        : undefined;
      return new TtsRateLimitError(message, retryAfterMs);
    }
    case 400:
    case 404:
    case 422:
      return new TtsBadRequestError(message, response.status, truncated);
    default:
      if (response.status >= 500) {
        return new TtsServerError(message, response.status, truncated);
      }
      return new TtsBadRequestError(message, response.status, truncated);
  }
}

/**
 * Deepgram Aura-2 TTS service.
 *
 * Constructor takes a config object; the API key is resolved from `apiKey`
 * or `process.env.DEEPGRAM_API_KEY`. Missing key throws at construction
 * time (fail-fast) — we don't want to discover a missing key at request time.
 */
export class DeepgramTtsService implements TtsService {
  readonly provider: string = "deepgram";
  private readonly apiKey: string;
  private readonly defaultVoice: string;
  private readonly sampleRate: number;
  private readonly channels: number;
  private readonly defaultFormat: "wav" | "mp3";
  private readonly timeoutMs: number;
  private readonly fetchImpl: FetchLike;
  private readonly abortSignalFactory: AbortSignalFactory;
  private readonly logger: TtsLogger;

  constructor(config: DeepgramTtsConfig = {}) {
    const apiKey = config.apiKey ?? process.env.DEEPGRAM_API_KEY;
    if (!apiKey) {
      throw new TtsAuthError(
        "Deepgram API key missing — set DEEPGRAM_API_KEY env var or pass apiKey in config",
      );
    }
    this.apiKey = apiKey;
    this.defaultVoice = config.defaultVoice ?? DEFAULT_MODEL;
    this.sampleRate = config.sampleRate ?? DEFAULT_SAMPLE_RATE;
    this.channels = config.channels ?? DEFAULT_CHANNELS;
    this.defaultFormat = config.defaultFormat ?? DEFAULT_FORMAT;
    this.timeoutMs = config.timeoutMs ?? DEFAULT_TIMEOUT_MS;
    this.fetchImpl = config.fetchImpl ?? fetch;
    this.abortSignalFactory =
      config.abortSignalFactory ??
      ((ms: number) => AbortSignal.timeout(ms));
    this.logger = config.logger ?? DEFAULT_LOGGER;
  }

  /**
   * Synthesize text → audio buffer. Raw fetch against Deepgram REST.
   * See module-level comments for the carry-over bug we're avoiding.
   */
  async synthesize(
    text: string,
    opts: TtsSynthesizeOptions = {},
  ): Promise<Buffer> {
    const result = await this.synthesizeWithMeta(text, opts);
    return result.audio;
  }

  /**
   * Same as `synthesize` but returns the full result envelope (with timing
   * + cost telemetry). Internal use + tests.
   */
  async synthesizeWithMeta(
    text: string,
    opts: TtsSynthesizeOptions = {},
  ): Promise<TtsSynthesizeResult> {
    const trimmed = text.trim();
    if (trimmed.length === 0) {
      // Empty text → empty buffer (per acceptance criteria). No upstream call.
      // Still emit a cost log so accounting isn't gamed by short-circuiting.
      this.logger.info("synthesize: empty text, returning empty buffer", {
        chars: 0,
      });
      return {
        audio: Buffer.alloc(0),
        format: opts.format ?? this.defaultFormat,
        voice: opts.voice ?? this.defaultVoice,
        ttfbMs: 0,
        totalMs: 0,
        cost: { chars: 0, costUsd: 0, rateModel: RATE_MODEL },
      };
    }

    const voice = opts.voice ?? this.defaultVoice;
    const format = opts.format ?? this.defaultFormat;
    const url = buildSpeakUrl({
      model: voice,
      format,
      sampleRate: this.sampleRate,
      channels: this.channels,
    });

    const start = performance.now();
    let response: Response;
    try {
      response = await this.fetchImpl(url, {
        method: "POST",
        headers: {
          // CRITICAL: Token, not Bearer. (See hermes-hud skill.)
          Authorization: `Token ${this.apiKey}`,
          "Content-Type": "application/json",
          Accept: format === "wav" ? "audio/wav" : "audio/mpeg",
        },
        body: JSON.stringify({ text }),
        signal: this.abortSignalFactory(this.timeoutMs),
      });
    } catch (err) {
      // AbortError, network failure, DNS, etc.
      const e = err as Error;
      throw new TtsNetworkError(
        `Deepgram TTS network error: ${e.message ?? "unknown"}`,
        err,
      );
    }

    if (!response.ok) {
      throw await mapHttpError(response);
    }

    // Read body as ArrayBuffer, convert to Node.js Buffer. Same pattern as
    // hermes-hud/server/src/index.ts.
    const arrayBuffer = await response.arrayBuffer();
    const ttfbMs = performance.now() - start;
    const buffer = Buffer.from(arrayBuffer);
    const totalMs = performance.now() - start;

    const costUsd = computeCostUsd(trimmed.length);
    this.logger.info("synthesize: ok", {
      chars: trimmed.length,
      voice,
      format,
      bytes: buffer.length,
      ttfbMs: Math.round(ttfbMs),
      totalMs: Math.round(totalMs),
      costUsd: Number(costUsd.toFixed(6)),
      rateModel: RATE_MODEL,
    });

    return {
      audio: buffer,
      format,
      voice,
      ttfbMs,
      totalMs,
      cost: {
        chars: trimmed.length,
        costUsd,
        rateModel: RATE_MODEL,
      },
    };
  }

  /**
   * Streaming interface. The Deepgram REST API returns a single response body
   * (not an SSE/WS stream), so v1 yields one chunk per call. This is a
   * placeholder for future first-chunk latency work — when Deepgram ships
   * chunked REST or we wire up WebSocket TTS, only this method needs to
   * change. The async-iterator shape is already correct for that future.
   */
  async *synthesizeStream(
    text: string,
    opts: TtsSynthesizeOptions = {},
  ): AsyncIterable<TtsStreamChunk> {
    const result = await this.synthesizeWithMeta(text, opts);
    if (result.audio.length === 0) {
      return;
    }
    let bytesSoFar = 0;
    yield {
      audio: result.audio,
      index: 0,
      bytesSoFar: result.audio.length,
    };
    bytesSoFar += result.audio.length;
    this.logger.info("synthesizeStream: yielded single chunk", {
      bytesSoFar,
    });
  }
}

/** Convenience factory for the default config. */
export function createDeepgramTtsService(
  config: DeepgramTtsConfig = {},
): DeepgramTtsService {
  return new DeepgramTtsService(config);
}
