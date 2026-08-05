import { Readable } from 'node:stream';

import { describe, expect, it } from 'vitest';

import {
  DeepgramSttService,
  type DeepgramClientLike,
  type SttSocketLike,
} from '../../../src/services/stt/deepgram.js';
import {
  AuthError,
  FormatError,
  TimeoutError,
  type Logger,
  type TranscriptChunk,
} from '../../../src/services/stt/types.js';

const silentLogger: Logger = { info: () => {}, warn: () => {}, error: () => {} };

type SocketHandler = (data?: unknown) => void;

/** Minimal fake of the Deepgram v1 listen WebSocket socket.
 *
 *  `.on()` replaces any previous handler for the same event (matches real
 *  V1Socket semantics where `eventHandlers` is a single callback per event). */
class FakeSocket implements SttSocketLike {
  handlers: Record<string, SocketHandler> = {};
  sentMedia: Buffer[] = [];
  closeCount = 0;
  /** Simulate WebSocket readyState: 1 = OPEN. */
  readonly readyState = 1;

  on(event: string, handler: SocketHandler): void {
    // Replace, don't append — matches real V1Socket behaviour
    this.handlers[event] = handler;
  }

  async waitForOpen(): Promise<unknown> {
    return this;
  }

  connect(): void {
    /* no-op: fake is already "connected" */
  }

  sendMedia(message: ArrayBuffer | ArrayBufferView | Blob): void {
    this.sentMedia.push(Buffer.from(message as Uint8Array));
  }

  sendFinalize(): void {
    /* no-op; tests override to synthesize the final result */
  }

  sendCloseStream(): void {}

  close(): void {
    this.closeCount += 1;
    this.emit('close', { code: 1000 });
  }

  emit(event: string, data?: unknown): void {
    const handler = this.handlers[event];
    if (handler) handler(data);
  }
}

function fakeClient(socket: FakeSocket): DeepgramClientLike {
  return {
    listen: {
      v1: {
        connect: async () => socket,
      },
    },
  };
}

/** Build a minimal valid RIFF/WAVE 16kHz mono 16-bit PCM buffer. */
function makeWav(durationSeconds: number, sampleRate = 16000): Buffer {
  const numChannels = 1;
  const bitsPerSample = 16;
  const byteRate = sampleRate * numChannels * (bitsPerSample / 8);
  const dataSize = Math.round(durationSeconds * byteRate);
  const buf = Buffer.alloc(44 + dataSize);
  buf.write('RIFF', 0, 'latin1');
  buf.writeUInt32LE(36 + dataSize, 4);
  buf.write('WAVE', 8, 'latin1');
  buf.write('fmt ', 12, 'latin1');
  buf.writeUInt32LE(16, 16);
  buf.writeUInt16LE(1, 20); // PCM
  buf.writeUInt16LE(numChannels, 22);
  buf.writeUInt32LE(sampleRate, 24);
  buf.writeUInt32LE(byteRate, 28);
  buf.writeUInt16LE(2, 32); // block align
  buf.writeUInt16LE(bitsPerSample, 34);
  buf.write('data', 36, 'latin1');
  buf.writeUInt32LE(dataSize, 40);
  return buf;
}

/** Build a minimal fLaC container with a STREAMINFO block (16kHz mono 16-bit). */
function makeFlac(durationSeconds: number, sampleRate = 16000): Buffer {
  const channels = 1;
  const bitsPerSample = 16;
  const totalSamples = Math.round(durationSeconds * sampleRate);
  const bpsMinus1 = bitsPerSample - 1;
  const buf = Buffer.alloc(42);
  buf.write('fLaC', 0, 'latin1');
  buf.writeUInt32BE(0, 4); // block type 0 (STREAMINFO)
  buf.writeUIntBE(34, 5, 3); // 24-bit block length
  const s = 8;
  buf.writeUInt16BE(4096, s); // min block size
  buf.writeUInt16BE(4096, s + 2); // max block size
  // sample rate (20 bits), channels-1 (3 bits), bps-1 (5 bits)
  const b12 = ((sampleRate & 0x0f) << 4) | ((channels - 1) << 1) | ((bpsMinus1 >>> 4) & 0x01);
  const b13 = ((bpsMinus1 & 0x0f) << 4) | ((totalSamples >>> 32) & 0x0f);
  buf[s + 10] = (sampleRate >>> 12) & 0xff;
  buf[s + 11] = (sampleRate >>> 4) & 0xff;
  buf[s + 12] = b12;
  buf[s + 13] = b13;
  buf.writeUInt32BE(totalSamples & 0xffffffff, s + 14);
  return buf;
}

describe('DeepgramSttService', () => {
  it('transcribes a 3-second wav via the streaming endpoint', async () => {
    const socket = new FakeSocket();
    const service = new DeepgramSttService({
      apiKey: 'test-key',
      client: fakeClient(socket),
      logger: silentLogger,
    });

    socket.sendFinalize = () => {
      socket.emit('message', {
        type: 'Results',
        is_final: true,
        duration: 3.0,
        channel: { alternatives: [{ transcript: 'hello world', confidence: 0.98 }] },
      });
    };

    const result = await service.transcribe(makeWav(3));

    expect(result.text).toBe('hello world');
    expect(result.confidence).toBe(0.98);
    expect(result.duration).toBeCloseTo(3.0, 1);
    expect(result.model).toBe('nova-3');
    // cost = 3s / 60s * $0.0077
    expect(result.costEstimateUsd).toBeCloseTo((3 / 60) * 0.0077, 6);
    expect(socket.sentMedia.length).toBeGreaterThan(0);
    expect(socket.closeCount).toBe(0); // pooled, not closed

    await service.close();
  });

  it('accepts a readable stream of wav bytes', async () => {
    const socket = new FakeSocket();
    socket.sendFinalize = () => {
      socket.emit('message', {
        type: 'Results',
        is_final: true,
        duration: 1.0,
        channel: { alternatives: [{ transcript: 'streamed ok', confidence: 1 }] },
      });
    };
    const service = new DeepgramSttService({
      apiKey: 'test-key',
      client: fakeClient(socket),
      logger: silentLogger,
    });

    const wav = makeWav(1);
    const audio = Readable.from([wav.subarray(0, 100), wav.subarray(100)]);

    const result = await service.transcribe(audio);

    expect(result.text).toBe('streamed ok');

    await service.close();
  });

  it('accepts a flac input', async () => {
    const socket = new FakeSocket();
    socket.sendFinalize = () => {
      socket.emit('message', {
        type: 'Results',
        is_final: true,
        duration: 1.0,
        channel: { alternatives: [{ transcript: 'flac works', confidence: 1 }] },
      });
    };
    const service = new DeepgramSttService({
      apiKey: 'test-key',
      client: fakeClient(socket),
      logger: silentLogger,
    });

    const result = await service.transcribe(makeFlac(1));

    expect(result.text).toBe('flac works');
    expect(result.duration).toBeCloseTo(1.0, 1);

    await service.close();
  });

  it('rejects an mp3-style buffer with a clear 400 FormatError', async () => {
    const socket = new FakeSocket();
    const service = new DeepgramSttService({
      apiKey: 'test-key',
      client: fakeClient(socket),
      logger: silentLogger,
    });
    const mp3 = Buffer.from('ID3\x04\x00\x00\x00\x00\x00\x00\x00\x00\x00\x00\x00');

    await expect(service.transcribe(mp3)).rejects.toBeInstanceOf(FormatError);
    await expect(service.transcribe(mp3)).rejects.toMatchObject({ status: 400 });
    await expect(service.transcribe(mp3)).rejects.toThrow(/wav|flac/);
    expect(socket.closeCount).toBe(0); // never opened — format rejected before socket acquire
  });

  it('rejects a wav that is not 16kHz mono', async () => {
    const socket = new FakeSocket();
    const service = new DeepgramSttService({
      apiKey: 'test-key',
      client: fakeClient(socket),
      logger: silentLogger,
    });

    await expect(service.transcribe(makeWav(1, 48000))).rejects.toMatchObject({
      status: 400,
      code: 'unsupported_audio_format',
    });
    expect(socket.closeCount).toBe(0); // format rejected before socket acquire
  });

  it('throws AuthError on an invalid API key (401)', async () => {
    const socket = new FakeSocket();
    socket.waitForOpen = async () => {
      socket.emit('error', new Error('HTTP 401 Unauthorized'));
      return socket;
    };
    const service = new DeepgramSttService({
      apiKey: 'bad-key',
      client: fakeClient(socket),
      logger: silentLogger,
    });

    await expect(service.transcribe(makeWav(1))).rejects.toBeInstanceOf(AuthError);
    await expect(service.transcribe(makeWav(1))).rejects.toMatchObject({ status: 401 });
    // Error during transcribe → socket discarded from pool
    expect(socket.closeCount).toBe(1);
  });

  it('throws TimeoutError instead of hanging when the provider is slow', async () => {
    const socket = new FakeSocket(); // never emits a final result
    const service = new DeepgramSttService({
      apiKey: 'test-key',
      client: fakeClient(socket),
      logger: silentLogger,
    });

    await expect(service.transcribe(makeWav(1), { timeoutMs: 100 })).rejects.toBeInstanceOf(
      TimeoutError,
    );
    await expect(service.transcribe(makeWav(1), { timeoutMs: 100 })).rejects.toMatchObject({
      status: 408,
    });
    // Timeout closes the socket + the pool discards it
    expect(socket.closeCount).toBe(2);
  });

  it('streams partial, end_of_turn and final chunks', async () => {
    const socket = new FakeSocket();
    const service = new DeepgramSttService({
      apiKey: 'test-key',
      client: fakeClient(socket),
      logger: silentLogger,
    });
    const audio = Readable.from([Buffer.from('pcm')]);

    const pump = (async () => {
      await new Promise((resolve) => setTimeout(resolve, 10));
      socket.emit('message', {
        type: 'Results',
        is_final: false,
        duration: 1.5,
        channel: { alternatives: [{ transcript: 'hello', confidence: 0.9 }] },
      });
      socket.emit('message', { type: 'UtteranceEnd', last_word_end: 1500 });
      socket.emit('message', {
        type: 'Results',
        is_final: true,
        duration: 1.5,
        channel: { alternatives: [{ transcript: 'hello world', confidence: 0.95 }] },
      });
      socket.emit('close');
    })();

    const chunks: TranscriptChunk[] = [];
    for await (const chunk of service.transcribeStream(audio)) {
      chunks.push(chunk);
    }
    await pump;

    expect(chunks.some((c) => c.type === 'partial' && c.text === 'hello')).toBe(true);
    expect(chunks.some((c) => c.type === 'end_of_turn' && c.lastWordEndMs === 1500)).toBe(true);
    expect(chunks.some((c) => c.type === 'final' && c.text === 'hello world')).toBe(true);
  });

  it('reuses the pooled socket across transcribe calls', async () => {
    const socket = new FakeSocket();
    let callCount = 0;
    // Each sendFinalize call produces a different transcript
    socket.sendFinalize = () => {
      callCount += 1;
      socket.emit('message', {
        type: 'Results',
        is_final: true,
        duration: 1.0,
        channel: { alternatives: [{ transcript: `call-${callCount}`, confidence: 1 }] },
      });
    };

    const service = new DeepgramSttService({
      apiKey: 'test-key',
      client: fakeClient(socket),
      logger: silentLogger,
    });

    // First call: creates socket, adds to pool
    const r1 = await service.transcribe(makeWav(1));
    expect(r1.text).toBe('call-1');
    // Socket should NOT be closed (it was pooled)
    expect(socket.closeCount).toBe(0);

    // Second call: reuses pooled socket (new handler replaces old)
    const r2 = await service.transcribe(makeWav(1));
    expect(r2.text).toBe('call-2');
    expect(socket.closeCount).toBe(0); // still open, returned to pool

    // Third call: still reuses
    const r3 = await service.transcribe(makeWav(1));
    expect(r3.text).toBe('call-3');
    expect(socket.closeCount).toBe(0);

    // Close the service
    await service.close();
    expect(socket.closeCount).toBe(1); // now closed by dispose
  });

  it('close() disposes the pooled socket', async () => {
    const socket = new FakeSocket();
    socket.sendFinalize = () => {
      socket.emit('message', {
        type: 'Results',
        is_final: true,
        duration: 1.0,
        channel: { alternatives: [{ transcript: 'ok', confidence: 1 }] },
      });
    };
    const service = new DeepgramSttService({
      apiKey: 'test-key',
      client: fakeClient(socket),
      logger: silentLogger,
    });

    await service.transcribe(makeWav(1));
    expect(socket.closeCount).toBe(0); // pooled, not closed

    await service.close();
    expect(socket.closeCount).toBe(1); // disposed now
  });

  it('discards pooled socket after timeout and opens fresh for next call', async () => {
    const socket = new FakeSocket(); // never emits a final — triggers timeout
    const service = new DeepgramSttService({
      apiKey: 'test-key',
      client: fakeClient(socket),
      logger: silentLogger,
    });

    // First call times out; pool discards socket
    await expect(service.transcribe(makeWav(1), { timeoutMs: 50 })).rejects.toBeInstanceOf(
      TimeoutError,
    );
    expect(socket.closeCount).toBe(1); // closed by timeout

    // Second call: pool is empty, creates a fresh socket
    // The fakeClient always returns the SAME FakeSocket instance, so the
    // "fresh" one is the same object. This is fine — it's already been
    // closed, and its handlers reset by the next transcribe call.
    socket.sendFinalize = () => {
      socket.emit('message', {
        type: 'Results',
        is_final: true,
        duration: 1.0,
        channel: { alternatives: [{ transcript: 'recovered', confidence: 1 }] },
      });
    };

    const result = await service.transcribe(makeWav(1));
    expect(result.text).toBe('recovered');

    await service.close();
  });

  it('discards pooled socket on error and opens fresh for next call', async () => {
    const socket = new FakeSocket();
    let firstCall = true;
    socket.sendFinalize = () => {
      if (firstCall) {
        firstCall = false;
        socket.emit('error', new Error('simulated network failure'));
      } else {
        socket.emit('message', {
          type: 'Results',
          is_final: true,
          duration: 1.0,
          channel: { alternatives: [{ transcript: 'recovered', confidence: 1 }] },
        });
      }
    };

    const service = new DeepgramSttService({
      apiKey: 'test-key',
      client: fakeClient(socket),
      logger: silentLogger,
    });

    // First call: errors out
    await expect(service.transcribe(makeWav(1))).rejects.toThrow('Deepgram STT failed');
    expect(socket.closeCount).toBe(1); // discarded

    // Second call: pool is empty, opens fresh (same FakeSocket, now recovered)
    const result = await service.transcribe(makeWav(1));
    expect(result.text).toBe('recovered');

    await service.close();
  });

  it('can transcribe twice with different fake sockets via separate client returns', async () => {
    // Simulate a client that returns different sockets per connect call
    let connectCount = 0;
    const client: DeepgramClientLike = {
      listen: {
        v1: {
          connect: async () => {
            connectCount += 1;
            const s = new FakeSocket();
            s.sendFinalize = () => {
              s.emit('message', {
                type: 'Results',
                is_final: true,
                duration: 1.0,
                channel: { alternatives: [{ transcript: `sock-${connectCount}`, confidence: 1 }] },
              });
            };
            return s;
          },
        },
      },
    };

    const service = new DeepgramSttService({
      apiKey: 'test-key',
      client,
      logger: silentLogger,
    });

    // First call: creates socket 1, pools it
    const r1 = await service.transcribe(makeWav(1));
    expect(r1.text).toBe('sock-1');
    expect(connectCount).toBe(1);

    // Second call: reuses socket 1 (connectCount stays 1)
    const r2 = await service.transcribe(makeWav(1));
    expect(r2.text).toBe('sock-1'); // same socket, same transcript
    expect(connectCount).toBe(1); // not incremented!

    await service.close();
  });
});
