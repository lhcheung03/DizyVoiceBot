// apps/server/src/journal/reader.ts
//
// Story #21 — vault journal reader. Reads Memory/journal.md (rolling log) and
// optionally Memory/journal/YYYY-MM-DD_journal.md (per-day deep dives).
// Extract: section headers, last user turn per session, open commitments,
// and entry headers — capped at JOURNAL_SUMMARY_MAX_CHARS.
//
// Vault root resolved at call time via env VAULT_PATH or ~/Documents/Ivan's Vault.

import { readFile } from "node:fs/promises";
import { homedir } from "node:os";
import { join, resolve as pathResolve } from "node:path";

import type { JournalDate, JournalSummary } from "./types.js";

/** Maximum output string length (characters) from summary(). */
export const JOURNAL_SUMMARY_MAX_CHARS = 1000;

/** Reader interface — callers inject into the voice route. */
export interface JournalReader {
  summary(date: JournalDate): Promise<string>;
}

/** Options for createVaultJournalReader. */
export interface JournalReaderOptions {
  /** Vault root directory. Default: process.env.VAULT_PATH ?? "~/Documents/Ivan's Vault". */
  vaultPath?: string;
}

// ---------------------------------------------------------------------------
// Private helpers
// ---------------------------------------------------------------------------

const RE_FRONTMATTER = /^---\n[\s\S]*?\n---\n/;
const RE_SECTION_HEADING = /^##\s+(.+)$/;
const RE_ENTRY_HEADING = /^###\s+\[[^\]]+\]/;
const RE_USER_TURN = /^>\s*"(.*)"\s*$/;
const RE_COMMITMENT = /commitment/i;
const TRUNCATION_MARKER = "\n[…truncated]";

function resolveVaultRoot(raw?: string): string {
  const candidate = raw ?? process.env.VAULT_PATH ?? "~/Documents/Ivan's Vault";
  if (candidate.startsWith("~/")) {
    return pathResolve(join(homedir(), candidate.slice(2)));
  }
  return pathResolve(candidate);
}

/** Return today's date as YYYY-MM-DD (local time). */
function todayStr(): string {
  const d = new Date();
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
}

function isValidDate(date: JournalDate): boolean {
  if (date === "today" || date === "last-7-days") return true;
  return /^\d{4}-\d{2}-\d{2}$/.test(date);
}

async function readFileSafe(filePath: string): Promise<string> {
  try {
    return await readFile(filePath, "utf-8");
  } catch {
    return "";
  }
}

// ---------------------------------------------------------------------------
// Internal parse result (richer than JournalSummary — carries entries too)
// ---------------------------------------------------------------------------

interface ParseResult {
  sections: string[];
  lastUserTurns: string[];
  commitments: string[];
  entries: string[];
}

function parseJournal(raw: string): ParseResult {
  // Strip YAML frontmatter.
  const stripped = raw.replace(RE_FRONTMATTER, "");

  const sections: string[] = [];
  const entries: string[] = [];
  const commitments: string[] = [];
  let currentSessionLastTurn: string | null = null;
  const lastUserTurns: string[] = [];

  const lines = stripped.split("\n");
  for (const line of lines) {
    // Section heading: ## ...
    const secMatch = RE_SECTION_HEADING.exec(line);
    if (secMatch && secMatch[1]) {
      sections.push(secMatch[1].trim());
      continue;
    }

    // Entry heading: ### [YYYY-MM-DD HH:MM] ...
    if (RE_ENTRY_HEADING.test(line)) {
      entries.push(line.trim());
      // Flush the current session's last user turn.
      if (currentSessionLastTurn) {
        lastUserTurns.push(currentSessionLastTurn);
        currentSessionLastTurn = null;
      }
      continue;
    }

    // User turn: > "..." (only if we're inside a session)
    const turnMatch = RE_USER_TURN.exec(line);
    if (turnMatch && turnMatch[1] !== undefined) {
      currentSessionLastTurn = turnMatch[1];
      continue;
    }

    // Commitment line.
    if (RE_COMMITMENT.test(line)) {
      commitments.push(line.trim());
    }
  }

  // Flush the final session's last user turn.
  if (currentSessionLastTurn) {
    lastUserTurns.push(currentSessionLastTurn);
  }

  return { sections, lastUserTurns, commitments, entries };
}

// ---------------------------------------------------------------------------
// Formatting
// ---------------------------------------------------------------------------

function formatSummary(parsed: ParseResult): string {
  const blocks: string[] = [];

  if (parsed.sections.length > 0) {
    blocks.push(`Sections: ${parsed.sections.join(" / ")}`);
  }

  if (parsed.lastUserTurns.length > 0) {
    blocks.push(`Last user turns: ${parsed.lastUserTurns.join(" ; ")}`);
  }

  if (parsed.commitments.length > 0) {
    const top5 = parsed.commitments.slice(0, 5).join(" ; ");
    blocks.push(`Commitments: ${top5}`);
  }

  if (parsed.entries.length > 0) {
    blocks.push(`Entries:\n${parsed.entries.join("\n")}`);
  }

  return blocks.join("\n\n");
}

function capOutput(text: string, maxLen: number): string {
  if (text.length <= maxLen) return text;
  const markerLen = TRUNCATION_MARKER.length;
  const chopAt = maxLen - markerLen;
  return text.slice(0, Math.max(0, chopAt)) + TRUNCATION_MARKER;
}

// ---------------------------------------------------------------------------
// Public factory
// ---------------------------------------------------------------------------

/**
 * Create a vault-backed JournalReader. Reads files from the resolved vault
 * root at call time (not module load) so env changes in tests are honoured.
 */
export function createVaultJournalReader(options?: JournalReaderOptions): JournalReader {
  const root = resolveVaultRoot(options?.vaultPath);

  return {
    async summary(date: JournalDate): Promise<string> {
      // Validate date — invalid input → empty string, no throw.
      if (!isValidDate(date)) return "";

      // Read journal.md (always).
      const journalPath = join(root, "Memory", "journal.md");
      const journalRaw = await readFileSafe(journalPath);

      // Read per-day deep dive when date is specific or "today".
      let deepRaw = "";
      if (date !== "last-7-days") {
        const day = date === "today" ? todayStr() : date;
        const deepPath = join(root, "Memory", "journal", `${day}_journal.md`);
        deepRaw = await readFileSafe(deepPath);
      }

      // Concatenate sources.
      const sources = [journalRaw, deepRaw].filter((s) => s.trim().length > 0);
      if (sources.length === 0) return "";

      const raw = sources.join("\n\n");

      // Parse and format.
      const parsed = parseJournal(raw);
      const formatted = formatSummary(parsed);

      // Build JournalSummary (for callers that may want structured access).
      // Formatted output uses all per-session last turns; the struct keeps
      // the final one as the canonical "last turn".
      const js: JournalSummary = {
        header: parsed.sections.join(" / "),
        lastTurn: parsed.lastUserTurns.at(-1) ?? "",
        commitments: parsed.commitments,
        raw,
      };
      // Suppress unused-locals — keep the type-compliant construction available
      // for future structured consumers while returning the cap-safe string.
      void js;

      return capOutput(formatted, JOURNAL_SUMMARY_MAX_CHARS);
    },
  };
}
