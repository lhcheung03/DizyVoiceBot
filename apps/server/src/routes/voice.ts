// apps/server/src/routes/voice.ts
//
// POST /api/voice — the M1 voice pipeline core (story #11).
//
// One surface for BOTH input modalities (the hermes-hud proven pattern):
//   - { audio: base64 }  → decode → (ffmpeg) → STT → Hermes → TTS
//   - { text: string }   → skip STT → Hermes → TTS
//
// Returns { success, text, response, audio: base64Wav }. Audio is always
// synthesized (even for text input) so the caller can play the reply.
//
// Error contract (per brief):
//   400  bad input (both/missing fields, invalid base64, empty text)
//   502  STT/TTS upstream failure (Deepgram)
//   500  Hermes worker crash or local audio conversion failure
//
// Latency budget: < 4s end-to-end (target 2.5s). Per-request timing is
// logged for the cost/latency dashboards planned in M5.

import { randomUUID } from "node:crypto";
import { Router, type Request, type Response } from "express";

import type { SttService } from "../../../../src/services/stt/types.js";
import type { TtsService } from "../../../../src/services/tts/index.js";
import type { Session } from "../session/types.js";
import type { SessionStore } from "../session/store.js";
import type { RecallPreamble } from "../session/recall.js";
import type { JournalDate, JournalReader } from "../journal/index.js";
import type { SurfacingReader } from "../surfacing/index.js";
import { pickOneToSurface } from "../surfacing/index.js";
import { formatSurfacingNote } from "../surfacing/index.js";
import {
  VoiceConversionError,
  VoiceInputError,
  decodeBase64Audio,
  prepareAudioForStt,
  type ConvertToWavOptions,
} from "./voice.helpers.js";

/** Default end-to-end latency budget — brief: < 4s, target 2.5s. */
export const LATENCY_BUDGET_MS = 4_000;

/** Max prior messages folded into each Hermes prompt (oldest→newest). */
export const MAX_CONTEXT_MESSAGES = 20;

export interface VoiceLogger {
  info(message: string, meta?: Record<string, unknown>): void;
  warn(message: string, meta?: Record<string, unknown>): void;
  error(message: string, meta?: Record<string, unknown>): void;
}

const silentLogger: VoiceLogger = { info: () => {}, warn: () => {}, error: () => {} };

export interface VoiceRouteDeps {
  stt: Pick<SttService, "transcribe">;
  tts: Pick<TtsService, "synthesize">;
  /**
   * Hermes client. The committed manager API is `chat(message)` (story #10);
   * the brief's `sendMessage` name is normalized here in the adapter below.
   */
  hermes: { chat(message: string): Promise<string> };
  logger?: VoiceLogger;
  /** Injectable ffmpeg wrapper for tests. Defaults to the real one. */
  convertToWav?: (buf: Buffer, options?: ConvertToWavOptions) => Promise<Buffer>;
  /** Injectable latency budget override for tests. */
  latencyBudgetMs?: number;
  /** Story #12: optional session store. Absent → one-shot turns (no state). */
  session?: SessionStore;
  /** Story #12: injectable clock for deterministic expiry tests. */
  now?: () => number;
  /** Story #12: cap on prior messages prepended to each Hermes prompt. */
  maxContextMessages?: number;
  /** Story #20: cross-session recall. Called for new sessions with a known id. */
  recall?: (sessionId: string) => RecallPreamble | undefined;
  /** Story #21: vault journal reader (read-only). */
  journal?: JournalReader;
  /** Story #22: unprompted surfacing of upcoming commitments. */
  surface?: SurfacingReader;
}

// ---------------------------------------------------------------------------
// Journal trigger helpers (story #21)
// ---------------------------------------------------------------------------

const JOURNAL_TRIGGERS: RegExp[] = [
  /what did we talk about today/i,
  /summarize.*yesterday/i,
  /what's in.*journal/i,
  /what.*journal.*today/i,
  /today's journal/i,
  /last[ -]?7[ -]?days/i,
];

function yyyyMmDdFor(d: Date): string {
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
}

function resolveJournalDate(text: string): JournalDate {
  const lower = text.toLowerCase();
  if (/last[ -]?7[ -]?days/.test(lower)) return "last-7-days";
  if (/\byesterday\b/.test(lower)) {
    const d = new Date();
    d.setDate(d.getDate() - 1);
    return yyyyMmDdFor(d) as JournalDate;
  }
  return "today";
}

async function buildJournalPreamble(
  text: string,
  journal?: JournalReader,
): Promise<string | undefined> {
  if (!journal || !JOURNAL_TRIGGERS.some((r) => r.test(text))) return undefined;
  const date = resolveJournalDate(text);
  const summary = await journal.summary(date);
  if (!summary) return undefined;
  return `[system: journal: ${summary}]`;
}

/**
 * Fold prior conversation into the next Hermes prompt. Hermes' `chat(message)`
 * takes a single string, so we prepend the recent transcript instead of a
 * native history object (brief note: fallback is permitted).
 *
 * Story #20: an optional recall preamble is injected BEFORE all user/assistant
 * content, acting as a system-level hint on the single-string Hermes API.
 */
function buildContextPrompt(
  messages: Session["messages"],
  currentText: string,
  maxContextMessages: number,
  preamble?: RecallPreamble,
  journalPreamble?: string,
): string {
  const conversation = (() => {
    if (messages.length === 0) return currentText;
    const recent = messages.slice(-maxContextMessages);
    const transcript = recent
      .map((m) => `${m.role === "user" ? "User" : "Assistant"}: ${m.text}`)
      .join("\n");
    return `Prior conversation:\n${transcript}\n\nUser: ${currentText}`;
  })();

  const systemBlocks = [preamble, journalPreamble].filter(Boolean).join("\n");
  if (systemBlocks) return `${systemBlocks}\n\n${conversation}`;
  return conversation;
}

interface VoiceRequestShape {
  audio?: unknown;
  text?: unknown;
}

function isString(value: unknown): value is string {
  return typeof value === "string";
}

function sanitizeText(value: unknown): string {
  if (isString(value)) return value.trim();
  return "";
}

/** Normalize whichever Hermes method the manager exposes. */
function toSendMessage(hermes: { chat(message: string): Promise<string> }): (message: string) => Promise<string> {
  return (message) => hermes.chat(message);
}

/**
 * Build the POST /api/voice router. Deps are injected so tests can stub STT,
 * TTS and Hermes without touching the network.
 */
export function createVoiceRouter(deps: VoiceRouteDeps): Router {
  const router = Router();
  const logger = deps.logger ?? silentLogger;
  const sendMessage = toSendMessage(deps.hermes);
  const latencyBudgetMs = deps.latencyBudgetMs ?? LATENCY_BUDGET_MS;
  const sessions = deps.session;
  const now = deps.now ?? (() => Date.now());
  const maxContextMessages = deps.maxContextMessages ?? MAX_CONTEXT_MESSAGES;

  router.post("/", async (req: Request, res: Response) => {
    const totalStartedAt = performance.now();
    const body = (req.body ?? {}) as VoiceRequestShape;
    const hasAudio = isString(body.audio) && body.audio.trim().length > 0;
    const hasText = sanitizeText(body.text).length > 0;

    // Exactly one of {audio, text} — both present or both missing → 400.
    if (hasAudio === hasText) {
      const error = hasAudio && hasText
        ? "Provide exactly one of \"audio\" or \"text\", not both"
        : "Provide either \"audio\" (base64) or \"text\" (string)";
      return res.status(400).json({ success: false, error });
    }

    const mode = hasAudio ? "audio" : "text";

    // ---- session state (story #12 + #20) --------------------------------------
    // Client-provided X-Session-Id, else a fresh UUID echoed back in the
    // response header so the client can resume context next turn. Expired or
    // max-age sessions fall through to a fresh buffer via lazy eviction.
    // Story #20: track whether the header id was provided AND found in the
    // store so we can trigger cross-session recall only for genuinely new
    // sessions (same-session path or absent header → no recall).
    const headerSessionId = req.header("X-Session-Id")?.trim();
    const hadHeader = headerSessionId !== undefined && headerSessionId.length > 0;
    const sessionId = hadHeader ? headerSessionId : randomUUID();
    const stored = sessions?.get(sessionId);
    const session: Session =
      stored ?? { id: sessionId, messages: [], createdAt: now(), lastActivityAt: now(), surfacedTitles: [] };

    try {
      // ---- input acquisition -------------------------------------------------
      let userText: string;
      let sttMs = 0;

      if (hasAudio) {
        const sttStartedAt = performance.now();
        let wavBuffer: Buffer;
        try {
          // Strict base64 validation — a malformed payload is a 400, not a
          // cryptic upstream failure.
          const decoded = decodeBase64Audio(body.audio as string);
          const prepared = await prepareAudioForStt(decoded, deps.convertToWav);
          wavBuffer = prepared.buffer;
        } catch (err) {
          // Bad input (400) and local ffmpeg failure (500) — never 502.
          if (err instanceof VoiceInputError || err instanceof VoiceConversionError) {
            throw err;
          }
          throw new VoiceConversionError(
            `audio preparation failed: ${err instanceof Error ? err.message : String(err)}`,
          );
        }
        let transcriptText: string;
        try {
          const transcript = await deps.stt.transcribe(wavBuffer);
          transcriptText = transcript.text.trim();
        } catch (err) {
          // STT upstream failure (auth/network/format/timeout) → 502.
          const detail = err instanceof Error ? err.message : String(err);
          logger.error(`[voice] STT failed: ${detail}`, { mode, sttMs: Math.round(performance.now() - sttStartedAt) });
          return res.status(502).json({ success: false, error: `STT failed: ${detail}` });
        }
        sttMs = performance.now() - sttStartedAt;
        userText = transcriptText;

        if (!userText) {
          return res.status(400).json({ success: false, error: "No speech detected in audio" });
        }
      } else {
        userText = sanitizeText(body.text);
      }

      // ---- Hermes --------------------------------------------------------------
      // Story #20: recall preamble for genuinely new sessions (header provided
      // but not found in store). Same-session path and absent header → no recall.
      const preamble =
        hadHeader && !stored && deps.recall ? deps.recall(sessionId) : undefined;

      // Story #21: journal preamble — fold vault journal context when the
      // user asks a journal-related question. Non-trigger queries → undefined
      // (constant regex cost, no file I/O).
      const journalPreamble = await buildJournalPreamble(userText, deps.journal);

      const hermesStartedAt = performance.now();
      let responseText: string;
      try {
        const prompt = buildContextPrompt(session.messages, userText, maxContextMessages, preamble, journalPreamble);
        responseText = await sendMessage(prompt);
      } catch (err) {
        const detail = err instanceof Error ? err.message : String(err);
        logger.error(`[voice] Hermes failed: ${detail}`, { mode, hermesMs: Math.round(performance.now() - hermesStartedAt) });
        return res.status(500).json({ success: false, error: `Hermes failed: ${detail}` });
      }
      const hermesMs = performance.now() - hermesStartedAt;

      // ---- surfacing (story #22) ------------------------------------------------
      // After Hermes returns (and after recall/journal already folded into the
      // prompt), prepend a one-line "by the way" reminder if an upcoming
      // commitment has not been surfaced this session yet.
      if (deps.surface) {
        const surfaceNow = new Date(now());
        const all = (await deps.surface.upcoming(surfaceNow)) ?? [];
        const pick = pickOneToSurface(all, surfaceNow);
        if (pick && !session.surfacedTitles?.includes(pick.title)) {
          const note = formatSurfacingNote(pick, surfaceNow);
          responseText = `${note}\n\n${responseText}`;
          session.surfacedTitles = [...(session.surfacedTitles ?? []), pick.title];
          sessions?.set(sessionId, session);
        }
      }

      // ---- TTS ------------------------------------------------------------------
      const ttsStartedAt = performance.now();
      let audioBuffer: Buffer;
      try {
        audioBuffer = await deps.tts.synthesize(responseText);
      } catch (err) {
        const detail = err instanceof Error ? err.message : String(err);
        logger.error(`[voice] TTS failed: ${detail}`, { mode, ttsMs: Math.round(performance.now() - ttsStartedAt) });
        return res.status(502).json({ success: false, error: `TTS failed: ${detail}` });
      }
      const ttsMs = performance.now() - ttsStartedAt;

      const totalMs = performance.now() - totalStartedAt;

      // Per-request timing — the M5 cost/latency dashboard breadcrumb.
      logger.info(
        `[voice] mode=${mode} text_len=${userText.length} resp_len=${responseText.length} ` +
          `stt=${Math.round(sttMs)}ms hermes=${Math.round(hermesMs)}ms tts=${Math.round(ttsMs)}ms total=${Math.round(totalMs)}ms`,
      );
      if (totalMs > latencyBudgetMs) {
        logger.warn(`[voice] exceeded latency budget ${latencyBudgetMs}ms`, { mode, totalMs });
      }

      // ---- session write-back (story #12) ---------------------------------------
      // Persist the completed turn only when a store is wired in. On upstream
      // failure the turn is NOT appended, so a retry doesn't double the context.
      if (sessions) {
        const nowMs = now();
        session.messages.push(
          { role: "user", text: userText, timestamp: nowMs },
          { role: "assistant", text: responseText, timestamp: nowMs },
        );
        session.lastActivityAt = nowMs;
        sessions.set(session.id, session);
      }

      // Always echo the session id so the client can resume context next turn.
      res.setHeader("X-Session-Id", session.id);

      return res.json({
        success: true,
        text: userText,
        response: responseText,
        audio: audioBuffer.toString("base64"),
      });
    } catch (err) {
      // Local processing errors — never crash the process.
      if (err instanceof VoiceInputError) {
        return res.status(400).json({ success: false, error: err.message });
      }
      if (err instanceof VoiceConversionError) {
        return res.status(500).json({ success: false, error: err.message });
      }
      const detail = err instanceof Error ? err.message : String(err);
      logger.error(`[voice] unexpected error: ${detail}`, { mode });
      return res.status(500).json({ success: false, error: `Internal error: ${detail}` });
    }
  });

  return router;
}
