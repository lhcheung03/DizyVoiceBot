/**
 * Deepgram STT implementation — Nova-3 streaming.
 *
 * Uses the WebSocket streaming endpoint (`listen.v1.connect`), NOT the
 * pre-recorded endpoint, so billing is per-second (no 15s rounding).
 * EOT is Nova-3's integrated end-of-turn detection — no external VAD.
 *
 * Connection pooling: `transcribe()` keeps a single reusable socket so
 * consecutive one-shot requests skip the TLS/WS handshake (~700ms saved).
 * `transcribeStream()` always opens its own socket (M6 barge-in seam).
 *
 * Carry-over guardrails baked in (hermes-hud lessons):
 * - SDK v5 API shape: `new DeepgramClient({ apiKey })`, `listen.v1.connect`.
 * - Auth header is `Token <key>` (SDK handles this internally on the socket).
 * - Audio must be wav/flac 16kHz mono PCM; everything else is rejected
 *   with a clear `FormatError` (HTTP 400).
 */

import { DeepgramClient } from '@deepgram/sdk';

import {
  AuthError,
  FormatError,
  SttError,
  SttNetworkError,
  TimeoutError,
} from './types.js';
import type {
  Logger,
  SttService,
  TranscriptChunk,
  TranscriptResult,
  TranscribeOptions,
} from './types.js';

export const STT_MODEL = 'nova-3';
export const STT_SAMPLE_RATE = 16000;
export const STT_COST_PER_MINUTE_USD = 0.0077;
export const STT_DEFAULT_TIMEOUT_MS = 15_000;
const STT_CHUNK_SIZE = 64 * 1024;

/** Minimal structural shape of the Deepgram WebSocket socket we drive. */
export interface SttSocketLike {
  on(
    event: 'open' | 'message' | 'close' | 'error',
    handler: (data?: unknown) => void,
  ): void;
  waitForOpen(): Promise<unknown>;
  /** Start the WebSocket connection (required for @deepgram/sdk v5.7+ custom client). */
  connect(): void;
  sendMedia(message: ArrayBuffer | ArrayBufferView | Blob): void;
  sendFinalize(message: { type: 'Finalize' }): void;
  sendCloseStream(message: { type: 'CloseStream' }): void;
  close(): void;
  /** WebSocket readyState — 0=CONNECTING, 1=OPEN, 2=CLOSING, 3=CLOSED.
   *  Optional for backward compat; pool uses it to detect dead sockets. */
  readonly readyState?: number;
}

/** Minimal structural shape of the Deepgram client's listen.v1.connect(). */
export interface DeepgramClientLike {
  listen: {
    v1: {
      connect(args: SttConnectArgs): Promise<SttSocketLike>;
    };
  };
}

/** Subset of listen.v1.connect() options we use. */
export interface SttConnectArgs {
  model: string;
  language?: string;
  interim_results?: string | boolean;
  encoding?: string;
  sample_rate?: number;
  smart_format?: boolean;
  punctuate?: boolean;
}

export interface DeepgramSttServiceOptions {
  apiKey?: string;
  /** Test seam — inject a preconfigured client. */
  client?: DeepgramClientLike;
  /** Default request timeout in ms. */
  timeoutMs?: number;
  logger?: Logger;
}

interface AudioFormatInfo {
  kind: 'wav' | 'flac';
  channels: number;
  sampleRate: number;
  bitsPerSample: number;
  durationSeconds: number;
}

interface WavInfo extends AudioFormatInfo {
  dataOffset: number;
  dataSize: number;
}

interface AudioPayload {
  kind: 'wav' | 'flac';
  /** Raw PCM bytes (wav, header stripped) or the whole file (flac). */
  body: Buffer;
}

interface FinalResult {
  text: string;
  confidence: number;
  duration: number;
}

interface SttResultsMessage {
  type: 'Results';
  is_final?: boolean;
  speech_final?: boolean;
  from_finalize?: boolean;
  duration?: number;
  channel?: { alternatives?: Array<{ transcript?: string; confidence?: number }> };
}

interface SttUtteranceEndMessage {
  type: 'UtteranceEnd';
  last_word_end?: number;
}

interface SttErrorMessage {
  type: 'error';
  message?: string;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null;
}

function isResultsMessage(msg: unknown): msg is SttResultsMessage {
  return isRecord(msg) && msg.type === 'Results';
}

function isUtteranceEndMessage(msg: unknown): msg is SttUtteranceEndMessage {
  return isRecord(msg) && msg.type === 'UtteranceEnd';
}

function isErrorMessage(msg: unknown): msg is SttErrorMessage {
  return isRecord(msg) && msg.type === 'error';
}

const consoleLogger: Logger = {
  info: (message) => console.log(message),
  warn: (message) => console.warn(message),
  error: (message) => console.error(message),
};

/** Connect args used for all one-shot transcribe calls. */
function connectOpts(
  encoding: 'linear16' | 'flac',
  language?: string,
  interim = false,
): SttConnectArgs {
  return {
    model: STT_MODEL,
    language,
    interim_results: interim,
    encoding,
    sample_rate: STT_SAMPLE_RATE,
    smart_format: true,
    punctuate: true,
  };
}

export class DeepgramSttService implements SttService {
  private readonly client: DeepgramClientLike;
  private readonly logger: Logger;
  private readonly defaultTimeoutMs: number;

  // ── Connection pool ────────────────────────────────────────────────
  private pooledSocket: SttSocketLike | null = null;
  private socketInUse = false;

  /** Close handler registered on idle pooled sockets to detect server-side close. */
  private readonly onPoolSocketClosed = (): void => {
    if (this.pooledSocket) {
      this.pooledSocket = null;
      this.socketInUse = false;
    }
  };

  constructor(opts: DeepgramSttServiceOptions = {}) {
    const apiKey = opts.apiKey ?? process.env.DEEPGRAM_API_KEY;
    if (!apiKey) {
      throw new SttError(
        'config',
        500,
        'DEEPGRAM_API_KEY is required — set the env var or pass `apiKey` to createSttService().',
      );
    }
    this.client = (opts.client ??
      new DeepgramClient({ apiKey })) as unknown as DeepgramClientLike;
    this.logger = opts.logger ?? consoleLogger;
    this.defaultTimeoutMs = opts.timeoutMs ?? STT_DEFAULT_TIMEOUT_MS;
  }

  /** Close the pooled socket (graceful shutdown / test teardown). */
  async close(): Promise<void> {
    if (this.pooledSocket) {
      try { this.pooledSocket.close(); } catch { /* best-effort */ }
      this.pooledSocket = null;
      this.socketInUse = false;
    }
  }

  async transcribe(
    audio: Buffer | NodeJS.ReadableStream,
    opts: TranscribeOptions = {},
  ): Promise<TranscriptResult> {
    const buf = await toBuffer(audio);
    const info = validateFormat(buf);
    const payload = extractPayload(buf, info);
    const timeoutMs = opts.timeoutMs ?? this.defaultTimeoutMs;
    const encoding = info.kind === 'flac' ? 'flac' as const : 'linear16' as const;

    const startedAt = performance.now();

    // ── Acquire socket: reuse pooled if idle, else open fresh ──
    let socket: SttSocketLike;
    let pooled = false;

    if (this.pooledSocket && !this.socketInUse) {
      const rs = this.pooledSocket.readyState;
      if (rs === undefined || rs === 1 /* OPEN */) {
        socket = this.pooledSocket;
        this.socketInUse = true;
        pooled = true;
      } else {
        // Stale pooled socket — discard
        try { this.pooledSocket.close(); } catch { /* ignore */ }
        this.pooledSocket = null;
        socket = await this.client.listen.v1.connect(connectOpts(encoding, opts.language, opts.interim ?? false));
      }
    } else {
      socket = await this.client.listen.v1.connect(connectOpts(encoding, opts.language, opts.interim ?? false));
    }

    try {
      const final = await this.transcribeBuffer(payload, {
        language: opts.language,
        interim: opts.interim ?? false,
        timeoutMs,
        encoding,
      }, socket);

      // ── Success: return socket to pool ──
      if (pooled) {
        // Re-register idle-close detection
        socket.on('close', this.onPoolSocketClosed);
        socket.on('error', this.onPoolSocketClosed);
        this.socketInUse = false;
      } else {
        this.addSocketToPool(socket);
      }

      const latencyMs = Math.round(performance.now() - startedAt);
      const costEstimateUsd = estimateCostUsd(info.durationSeconds);

      this.logger.info(
        `[stt] model=${STT_MODEL} duration=${info.durationSeconds.toFixed(2)}s ` +
          `cost≈$${costEstimateUsd.toFixed(6)} latency=${latencyMs}ms text="${final.text}"`,
      );

      return {
        text: final.text,
        confidence: final.confidence,
        duration: info.durationSeconds,
        language: opts.language,
        costEstimateUsd,
        model: STT_MODEL,
      };
    } catch (err) {
      // ── Failure: discard socket, don't return to pool ──
      if (pooled) {
        try { socket.close(); } catch { /* ignore */ }
        this.pooledSocket = null;
        this.socketInUse = false;
      } else {
        try { socket.close(); } catch { /* ignore */ }
      }
      throw err;
    }
  }

  async *transcribeStream(
    audio: NodeJS.ReadableStream,
    opts: TranscribeOptions = {},
  ): AsyncIterable<TranscriptChunk> {
    const timeoutMs = opts.timeoutMs ?? this.defaultTimeoutMs;
    const socket = await this.client.listen.v1.connect({
      model: STT_MODEL,
      language: opts.language,
      interim_results: opts.interim ?? true,
      encoding: 'linear16',
      sample_rate: STT_SAMPLE_RATE,
      smart_format: true,
      punctuate: true,
    });

    const queue = new AsyncQueue<TranscriptChunk | SttError>();
    let lastText = '';

    socket.on('message', (msg: unknown) => {
      if (isResultsMessage(msg)) {
        const alt = msg.channel?.alternatives?.[0];
        const text = alt?.transcript ?? '';
        lastText = text;
        if (msg.is_final === true || msg.speech_final === true || msg.from_finalize === true) {
          queue.push({
            type: 'final',
            text,
            confidence: alt?.confidence ?? 0,
            duration: msg.duration ?? 0,
          });
        } else {
          queue.push({ type: 'partial', text });
        }
      } else if (isUtteranceEndMessage(msg)) {
        queue.push({ type: 'end_of_turn', text: lastText, lastWordEndMs: msg.last_word_end ?? 0 });
      } else if (isErrorMessage(msg)) {
        queue.push(mapDeepgramError(msg));
      }
    });
    socket.on('error', (err: unknown) => queue.push(mapDeepgramError(err)));
    socket.on('close', () => queue.close());

    // Start the WebSocket connection (required for @deepgram/sdk v5.7+ custom client).
    socket.connect();

    try {
      try {
        await this.withTimeout(socket.waitForOpen(), timeoutMs, () => socket.close());
      } catch (err) {
        throw mapDeepgramError(err);
      }

      for await (const chunk of readStreamChunks(audio)) {
        socket.sendMedia(chunk);
      }
      socket.sendFinalize({ type: 'Finalize' });

      while (true) {
        const next = await this.withTimeout(queue.next(), timeoutMs, () => socket.close());
        if (next.done) break;
        const value = next.value;
        if (value instanceof SttError) throw value;
        yield value;
      }
    } finally {
      socket.close();
    }
  }

  // ── Pool helpers ────────────────────────────────────────────────────

  /** Try to add `socket` to the idle pool. If pool already has a socket,
   *  close the incoming one (we never replace a live pooled socket). */
  private addSocketToPool(socket: SttSocketLike): void {
    if (this.pooledSocket) {
      try { socket.close(); } catch { /* ignore */ }
      return;
    }
    this.pooledSocket = socket;
    this.socketInUse = false;
    socket.on('close', this.onPoolSocketClosed);
    socket.on('error', this.onPoolSocketClosed);
  }

  /**
   * One-shot transcription over the streaming socket. Resolves on the first
   * final result (is_final/speech_final/from_finalize) or when the socket
   * closes with accumulated finals. Rejects on timeout / auth / network error.
   *
   * @param reuseSocket  If provided, skips `connect()` + `waitForOpen()` —
   *                     the socket is presumed already open by the pool.
   */
  private async transcribeBuffer(
    payload: AudioPayload,
    opts: {
      language?: string;
      interim: boolean;
      timeoutMs: number;
      encoding: 'linear16' | 'flac';
    },
    reuseSocket?: SttSocketLike,
  ): Promise<FinalResult> {
    const socket = reuseSocket ?? await this.client.listen.v1.connect(connectOpts(
      opts.encoding,
      opts.language,
      opts.interim,
    ));
    // A socket is "already open" if its readyState === 1 (OPEN).
    // Fresh sockets from client.listen.v1.connect() are CONNECTING (0).
    const alreadyOpen = socket.readyState === 1;
    let timedOut = false;

    const result = new Promise<FinalResult>((resolve, reject) => {
      const finals: string[] = [];
      let settled = false;

      const settleResolve = (final: FinalResult) => {
        if (settled) return;
        settled = true;
        resolve(final);
      };
      const settleReject = (error: unknown) => {
        if (settled) return;
        settled = true;
        reject(error instanceof Error ? error : new SttNetworkError(String(error)));
      };

      socket.on('message', (msg: unknown) => {
        if (settled) return;
        if (isResultsMessage(msg)) {
          const alt = msg.channel?.alternatives?.[0];
          const text = alt?.transcript ?? '';
          if (msg.is_final === true || msg.speech_final === true || msg.from_finalize === true) {
            if (text.trim()) finals.push(text.trim());
            settleResolve({
              text: finals.join(' '),
              confidence: alt?.confidence ?? 0,
              duration: msg.duration ?? 0,
            });
          }
        } else if (isErrorMessage(msg)) {
          settleReject(mapDeepgramError(msg));
        }
      });
      socket.on('error', (err: unknown) => settleReject(mapDeepgramError(err)));
      socket.on('close', () => {
        if (settled) return;
        if (timedOut) {
          settleReject(new TimeoutError(`STT timed out after ${opts.timeoutMs}ms`));
        } else if (finals.length > 0) {
          settleResolve({ text: finals.join(' '), confidence: 0, duration: 0 });
        } else {
          settleReject(
            new SttNetworkError('STT connection closed before a transcript was produced'),
          );
        }
      });

      // Start the WebSocket connection (only if not already open).
      if (!alreadyOpen) {
        socket.connect();
      }

      // Kick off the send phase; waitForOpen failures (e.g. 401) surface here.
      // Always await waitForOpen — for already-open sockets it resolves immediately.
      (async () => {
        await socket.waitForOpen();
        for (const chunk of chunkBuffer(payload.body)) {
          socket.sendMedia(chunk);
        }
        socket.sendFinalize({ type: 'Finalize' });
      })().catch((err: unknown) => settleReject(mapDeepgramError(err)));
    });

    return await this.withTimeout(result, opts.timeoutMs, () => {
      timedOut = true;
      socket.close();
    });
  }

  private withTimeout<T>(promise: Promise<T>, ms: number, onTimeout: () => void): Promise<T> {
    if (!Number.isFinite(ms) || ms <= 0) return promise;
    let timer: NodeJS.Timeout | undefined;
    const timeout = new Promise<never>((_, reject) => {
      timer = setTimeout(() => {
        onTimeout();
        reject(new TimeoutError(`STT timed out after ${ms}ms`));
      }, ms);
    });
    const raced = Promise.race([promise, timeout]);
    raced.then(
      () => clearTimeout(timer),
      () => clearTimeout(timer),
    );
    return raced;
  }
}

/* ------------------------------------------------------------------ *
 * WAV / FLAC format inspection
 * ------------------------------------------------------------------ */

function parseWav(buf: Buffer): WavInfo | null {
  if (buf.length < 12) return null;
  if (
    buf.toString('latin1', 0, 4) !== 'RIFF' ||
    buf.toString('latin1', 8, 12) !== 'WAVE'
  ) {
    return null;
  }
  let offset = 12;
  let audioFormat = -1;
  let channels = -1;
  let sampleRate = -1;
  let bitsPerSample = -1;
  let dataOffset = -1;
  let dataSize = 0;
  while (offset + 8 <= buf.length) {
    const id = buf.toString('latin1', offset, offset + 4);
    const size = buf.readUInt32LE(offset + 4);
    const bodyStart = offset + 8;
    if (id === 'fmt ') {
      if (bodyStart + 16 > buf.length) return null;
      audioFormat = buf.readUInt16LE(bodyStart);
      channels = buf.readUInt16LE(bodyStart + 2);
      sampleRate = buf.readUInt32LE(bodyStart + 4);
      bitsPerSample = buf.readUInt16LE(bodyStart + 14);
    } else if (id === 'data') {
      dataOffset = bodyStart;
      dataSize = size;
      break;
    }
    offset = bodyStart + size + (size % 2);
  }
  if (audioFormat < 0 || channels < 0 || sampleRate < 0 || bitsPerSample < 0 || dataOffset < 0) {
    return null;
  }
  const byteRate = sampleRate * channels * (bitsPerSample / 8);
  const durationSeconds = byteRate > 0 ? dataSize / byteRate : 0;
  return {
    kind: 'wav',
    channels,
    sampleRate,
    bitsPerSample,
    durationSeconds,
    dataOffset,
    dataSize,
  };
}

function parseFlac(buf: Buffer): AudioFormatInfo | null {
  if (buf.length < 12) return null;
  if (buf.toString('latin1', 0, 4) !== 'fLaC') return null;
  const blockHeader = buf.readUInt32BE(4);
  const blockType = (blockHeader >>> 24) & 0x7f;
  const blockLen = blockHeader & 0xffffff;
  if (blockType !== 0 || blockLen < 34) return null;
  const s = 8;
  if (buf.length < s + blockLen) return null;
  const sampleRate =
    (((buf[s + 10] ?? 0) << 12) | ((buf[s + 11] ?? 0) << 4) | ((buf[s + 12] ?? 0) >>> 4)) &
    0xfffff;
  const channels = (((buf[s + 12] ?? 0) >>> 1) & 0x07) + 1;
  const bitsPerSample = ((((buf[s + 12] ?? 0) & 0x01) << 4) | ((buf[s + 13] ?? 0) >>> 4)) + 1;
  const totalSamples = ((buf[s + 13] ?? 0) & 0x0f) * 2 ** 32 + buf.readUInt32BE(s + 14);
  const durationSeconds = sampleRate > 0 ? totalSamples / sampleRate : 0;
  return { kind: 'flac', channels, sampleRate, bitsPerSample, durationSeconds };
}

function inspectAudioFormat(buf: Buffer): AudioFormatInfo | null {
  if (buf.length >= 12) {
    const wav = parseWav(buf);
    if (wav) return wav;
  }
  return parseFlac(buf);
}

function validateFormat(buf: Buffer): AudioFormatInfo {
  const info = inspectAudioFormat(buf);
  if (!info) {
    const preview = buf.subarray(0, Math.min(buf.length, 12)).toString('hex');
    throw new FormatError(
      `Unsupported audio format (magic=${preview || 'empty'}). Expected wav or flac, 16kHz mono PCM.`,
    );
  }
  if (info.sampleRate !== STT_SAMPLE_RATE) {
    throw new FormatError(
      `Unsupported sample rate ${info.sampleRate} Hz. Expected ${STT_SAMPLE_RATE} Hz.`,
    );
  }
  if (info.channels !== 1) {
    throw new FormatError(`Unsupported channel count ${info.channels}. Expected mono (1 channel).`);
  }
  if (info.bitsPerSample !== 16) {
    throw new FormatError(
      `Unsupported bit depth ${info.bitsPerSample}. Expected 16-bit PCM.`,
    );
  }
  return info;
}

function extractPayload(buf: Buffer, info: AudioFormatInfo): AudioPayload {
  if (info.kind === 'wav') {
    const wav = info as WavInfo;
    return { kind: 'wav', body: buf.subarray(wav.dataOffset, wav.dataOffset + wav.dataSize) };
  }
  return { kind: 'flac', body: buf };
}

/* ------------------------------------------------------------------ *
 * Helpers
 * ------------------------------------------------------------------ */

function estimateCostUsd(durationSeconds: number): number {
  const usd = (durationSeconds / 60) * STT_COST_PER_MINUTE_USD;
  return Number(usd.toFixed(6));
}

function chunkBuffer(buf: Buffer, size = STT_CHUNK_SIZE): Buffer[] {
  const chunks: Buffer[] = [];
  for (let i = 0; i < buf.length; i += size) {
    chunks.push(buf.subarray(i, i + size));
  }
  return chunks;
}

async function* readStreamChunks(stream: NodeJS.ReadableStream): AsyncGenerator<Buffer, void, void> {
  for await (const chunk of stream as AsyncIterable<Buffer | Uint8Array>) {
    yield Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk);
  }
}

async function toBuffer(audio: Buffer | NodeJS.ReadableStream): Promise<Buffer> {
  if (Buffer.isBuffer(audio)) return audio;
  if (ArrayBuffer.isView(audio)) {
    return Buffer.from(audio.buffer, audio.byteOffset, audio.byteLength);
  }
  if (audio instanceof ArrayBuffer) return Buffer.from(audio);
  if (typeof (audio as { pipe?: unknown }).pipe === 'function') {
    const chunks: Buffer[] = [];
    for await (const chunk of audio as AsyncIterable<Buffer | Uint8Array>) {
      chunks.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk));
    }
    return Buffer.concat(chunks);
  }
  throw new TypeError('STT input must be a Buffer or a readable stream of audio bytes');
}

function mapDeepgramError(err: unknown): SttError {
  if (err instanceof SttError) return err;
  const raw = err instanceof Error ? err : new Error(String(err));
  const message = raw.message ?? String(err);
  const lower = String(message).toLowerCase();
  if (
    lower.includes('401') ||
    lower.includes('unauthorized') ||
    lower.includes('api key') ||
    lower.includes('authentication') ||
    lower.includes('invalid key')
  ) {
    return new AuthError(`Deepgram authentication failed: ${message}`);
  }
  if (lower.includes('400') || lower.includes('bad request') || lower.includes('invalid request')) {
    return new FormatError(`Deepgram rejected the audio request: ${message}`);
  }
  return new SttNetworkError(`Deepgram STT failed: ${message}`);
}

/** FIFO async queue used to bridge socket events into the async iterator. */
class AsyncQueue<T> {
  private items: T[] = [];
  private waiters: Array<(result: IteratorResult<T>) => void> = [];
  private closed = false;

  push(item: T): void {
    const waiter = this.waiters.shift();
    if (waiter) waiter({ value: item, done: false });
    else this.items.push(item);
  }

  close(): void {
    this.closed = true;
    for (const waiter of this.waiters.splice(0)) {
      waiter({ value: undefined as unknown as T, done: true });
    }
  }

  next(): Promise<IteratorResult<T>> {
    if (this.items.length > 0) {
      return Promise.resolve({ value: this.items.shift() as T, done: false });
    }
    if (this.closed) {
      return Promise.resolve({ value: undefined as unknown as T, done: true });
    }
    return new Promise((resolve) => this.waiters.push(resolve));
  }
}
