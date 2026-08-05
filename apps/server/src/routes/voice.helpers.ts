// apps/server/src/routes/voice.helpers.ts
//
// Audio plumbing for POST /api/voice (story #11).
//
// Carry-over guardrails from hermes-hud (see .opencode/refs/hermes-hud/SKILL.md):
//   - Browser sends webm/opus; Deepgram STT requires wav/flac 16kHz mono PCM.
//   - FFmpeg conversion: `ffmpeg -y -i input.webm -ar 16000 -ac 1 -c:a pcm_s16le output.wav`.
//   - Fast path: if the uploaded bytes are ALREADY an STT-compatible wav
//     (RIFF/WAVE, 16kHz mono 16-bit PCM), skip the ffmpeg subprocess entirely —
//     keeps the common case inside the latency budget.

import { randomUUID } from "node:crypto";
import { execFile } from "node:child_process";
import { promisify } from "node:util";
import { mkdtempSync, readFileSync, rmdirSync, unlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

const execFileAsync = promisify(execFile);

/** Client sent a bad / unparseable payload — maps to HTTP 400. */
export class VoiceInputError extends Error {
  readonly code = "bad_input";
  constructor(message: string) {
    super(message);
    this.name = "VoiceInputError";
  }
}

/** Local audio conversion (ffmpeg) failed — maps to HTTP 500. */
export class VoiceConversionError extends Error {
  readonly code = "audio_conversion_failed";
  constructor(message: string) {
    super(message);
    this.name = "VoiceConversionError";
  }
}

/**
 * Decode a base64 string to a Buffer, validating the alphabet up-front so a
 * malformed payload fails fast with a clear 400 instead of producing a
 * garbage buffer that fails later as a cryptic upstream error.
 */
export function decodeBase64Audio(base64: string): Buffer {
  const compact = base64.trim();
  if (compact.length === 0) {
    throw new VoiceInputError("audio is empty — expected a base64-encoded audio payload");
  }
  if (!/^[A-Za-z0-9+/]*={0,2}$/.test(compact)) {
    throw new VoiceInputError("audio is not valid base64");
  }
  const buffer = Buffer.from(compact, "base64");
  if (buffer.length === 0) {
    throw new VoiceInputError("audio decoded to zero bytes — nothing to transcribe");
  }
  return buffer;
}

/**
 * True when the buffer is already a wav container that the STT service
 * accepts without conversion: PCM (format 1), 16kHz, mono, 16-bit.
 */
export function isSttCompatibleWav(buf: Buffer): boolean {
  if (buf.length < 44) return false;
  if (buf.toString("latin1", 0, 4) !== "RIFF") return false;
  if (buf.toString("latin1", 8, 12) !== "WAVE") return false;
  let offset = 12;
  while (offset + 8 <= buf.length) {
    const id = buf.toString("latin1", offset, offset + 4);
    const size = buf.readUInt32LE(offset + 4);
    if (id === "fmt ") {
      if (offset + 8 + 16 > buf.length) return false;
      const audioFormat = buf.readUInt16LE(offset + 8);
      const channels = buf.readUInt16LE(offset + 8 + 2);
      const sampleRate = buf.readUInt32LE(offset + 8 + 4);
      const bitsPerSample = buf.readUInt16LE(offset + 8 + 14);
      return audioFormat === 1 && channels === 1 && sampleRate === 16000 && bitsPerSample === 16;
    }
    offset += 8 + size + (size % 2);
  }
  return false;
}

export interface ConvertToWavOptions {
  /** ffmpeg binary path. Defaults to `ffmpeg` on PATH. */
  ffmpegPath?: string;
  /** Target sample rate. Defaults to 16000 (STT contract). */
  sampleRate?: number;
  /** Target channel count. Defaults to 1 (mono). */
  channels?: number;
  /** ffmpeg timeout in ms. Defaults to 30s. */
  timeoutMs?: number;
}

/**
 * Convert arbitrary audio bytes (webm/opus/mp3/...) to 16kHz mono PCM wav
 * using ffmpeg. Input and output are staged in a temp dir and cleaned up in
 * all paths. Throws VoiceConversionError when ffmpeg is missing or the input
 * is unreadable.
 */
export async function convertToSttWav(
  input: Buffer,
  options: ConvertToWavOptions = {},
): Promise<Buffer> {
  const ffmpegPath = options.ffmpegPath ?? "ffmpeg";
  const sampleRate = options.sampleRate ?? 16000;
  const channels = options.channels ?? 1;
  const timeoutMs = options.timeoutMs ?? 30_000;

  const dir = mkdtempSync(join(tmpdir(), "dvb-ffmpeg-"));
  const inPath = join(dir, `in-${randomUUID()}.bin`);
  const outPath = join(dir, `out-${randomUUID()}.wav`);
  try {
    writeFileSync(inPath, input);
    await execFileAsync(
      ffmpegPath,
      ["-y", "-i", inPath, "-ar", String(sampleRate), "-ac", String(channels), "-c:a", "pcm_s16le", outPath],
      { timeout: timeoutMs },
    );
    return readFileSync(outPath);
  } catch (err) {
    const detail = err instanceof Error ? err.message : String(err);
    throw new VoiceConversionError(
      `ffmpeg failed to convert audio to 16kHz mono wav: ${detail}`,
    );
  } finally {
    for (const file of [inPath, outPath]) {
      try {
        unlinkSync(file);
      } catch {
        /* already gone */
      }
    }
    try {
      rmdirSync(dir);
    } catch {
      /* already gone */
    }
  }
}

export interface PreparedAudio {
  /** Bytes ready to hand to `stt.transcribe()`. */
  buffer: Buffer;
  /** True when ffmpeg was invoked (input was not already STT-compatible). */
  converted: boolean;
}

/**
 * Prepare uploaded audio for STT: fast-path pass-through when already
 * compatible, otherwise ffmpeg conversion. `convertToWav` is injectable for
 * tests; it defaults to the real ffmpeg wrapper.
 */
export async function prepareAudioForStt(
  input: Buffer,
  convertToWav: (buf: Buffer, options?: ConvertToWavOptions) => Promise<Buffer> = convertToSttWav,
): Promise<PreparedAudio> {
  if (isSttCompatibleWav(input)) {
    return { buffer: input, converted: false };
  }
  return { buffer: await convertToWav(input), converted: true };
}
