/**
 * STT service module entry point — interface + provider factory.
 *
 * The provider is abstracted behind `SttService`. v1 wires the Deepgram
 * Nova-3 streaming implementation; swapping to Flux / OpenAI Realtime /
 * AssemblyAI is a single-file change in `createSttService`.
 */

import { DeepgramSttService } from './deepgram.js';
import type { Logger, SttProvider, SttService } from './types.js';

export interface CreateSttServiceOptions {
  provider?: SttProvider;
  /** Deepgram API key. Falls back to `process.env.DEEPGRAM_API_KEY`. */
  apiKey?: string;
  /** Default request timeout in ms (default 15_000). */
  timeoutMs?: number;
  logger?: Logger;
}

export function createSttService(
  opts: CreateSttServiceOptions = {},
): SttService {
  switch (opts.provider ?? 'deepgram') {
    case 'deepgram':
      return new DeepgramSttService({
        apiKey: opts.apiKey,
        timeoutMs: opts.timeoutMs,
        logger: opts.logger,
      });
    default:
      throw new Error(`Unknown STT provider: ${String(opts.provider)}`);
  }
}

export * from './types.js';
