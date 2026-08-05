// apps/server/src/surfacing/parser.ts
//
// Story #22 — parse commitments.md into Commitment objects.
// Two source formats: `### [date] title` blocks and summary lines
// (`- Title — [status] · due: YYYY-MM-DD`).
//
// Implementation: two-pass. Pass 1 extracts block-format commitments by
// splitting on `### [...]` headers. Pass 2 scans every line for summary-line
// format independently (summary lines can appear anywhere — between blocks,
// after the last block, or even in preamble).
//
// Status filter: only `pending` and `in-progress` (prefix match).
// `done`/`dropped` → dropped. No status → excluded ("cannot be proven
// surfaceable"). Each parse anomaly is logged via console.warn; never throws.

import type { Commitment } from "./types.js";

// ---------------------------------------------------------------------------
// Deadline helpers
// ---------------------------------------------------------------------------

const RE_DATE_PATTERN = /^\d{4}-\d{2}-\d{2}$/;

function parseDeadline(raw: string | undefined): Date | undefined {
  if (!raw || !raw.trim()) return undefined;
  const cleaned = raw.trim();

  // Common sentinel values → undefined (excluded from surfacing).
  if (/^(TBD|none|N\/A)$/i.test(cleaned)) return undefined;

  // Strip trailing parens content: "2026-06-17 (event date)" → "2026-06-17".
  const dateStr = cleaned.replace(/\s*\(.*\)\s*$/, "").trim();

  if (!RE_DATE_PATTERN.test(dateStr)) {
    console.warn(`[surfacing] unparseable deadline: "${cleaned}"`);
    return undefined;
  }

  const parsed = new Date(dateStr + "T00:00:00Z");
  if (isNaN(parsed.getTime())) {
    console.warn(`[surfacing] invalid date from deadline: "${cleaned}" → "${dateStr}"`);
    return undefined;
  }

  return parsed;
}

// ---------------------------------------------------------------------------
// Status filter
// ---------------------------------------------------------------------------

function isSurfaceableStatus(status: string): boolean {
  const s = status.toLowerCase().trim();
  if (s.startsWith("done") || s.startsWith("dropped")) return false;
  return s.startsWith("pending") || s.startsWith("in-progress");
}

// ---------------------------------------------------------------------------
// Field extractor (for block bodies)
// ---------------------------------------------------------------------------

function extractField(body: string, fieldName: string): string | undefined {
  const re = new RegExp(`^\\*\\*${fieldName}:\\*\\*\\s*(.+)$`, "m");
  const m = re.exec(body);
  return m?.[1]?.trim();
}

// ---------------------------------------------------------------------------
// Summary-line parser (pass 2 — global line scan)
// ---------------------------------------------------------------------------

const RE_SUMMARY_PREFIX = /^[-*]\s+(.+)$/;

function parseSummaryLine(line: string): Commitment | null {
  const trimmed = line.trim();
  if (!trimmed) return null;

  const contentMatch = RE_SUMMARY_PREFIX.exec(trimmed);
  if (!contentMatch || !contentMatch[1]) return null;
  const content = contentMatch[1];

  // Status: [pending] or [in-progress] (prefix match).
  const statusMatch = content.match(/\[(pending|in-progress)[^\]]*\]/i);
  if (!statusMatch || !statusMatch[1]) return null;

  const status = statusMatch[1].toLowerCase();
  if (!isSurfaceableStatus(status)) return null;

  // Deadline: due: YYYY-MM-DD.
  const dueMatch = content.match(/due:\s*(\d{4}-\d{2}-\d{2})/);
  const deadlineStr = dueMatch?.[1];
  const deadline = parseDeadline(deadlineStr);

  // Title: text before the first ' — ' or ' - ' separator.
  const sepMatch = content.match(/\s+[—–-]\s+/);
  const title = sepMatch && sepMatch.index !== undefined
    ? content.slice(0, sepMatch.index).trim()
    : content.replace(/\s*\[[^\]]*\].*$/, "").trim();

  if (!title) return null;

  return { title, deadline, status, raw: trimmed };
}

// ---------------------------------------------------------------------------
// Block header regex — `### [date] title`
// ---------------------------------------------------------------------------

const RE_BLOCK_HEADER = /^###\s+\[([^\]]+)\]\s+(.+)$/;

// ---------------------------------------------------------------------------
// Public API
// ---------------------------------------------------------------------------

/**
 * Parse raw commitments.md content into a flat list of Commitment objects.
 * Never throws — anomalies are logged via console.warn and the offending item
 * is skipped.
 */
export function parseCommitmentsMd(markdown: string): Commitment[] {
  const result: Commitment[] = [];

  // --- Pass 1: block-format commitments (### [date] title) ---

  interface HeaderPos {
    index: number;
    endIndex: number; // end of the header line
    title: string;
  }
  const headers: HeaderPos[] = [];
  const re = new RegExp(RE_BLOCK_HEADER.source, "gm");
  let m: RegExpExecArray | null;
  while ((m = re.exec(markdown)) !== null) {
    const lineEnd = markdown.indexOf("\n", m.index);
    headers.push({
      index: m.index,
      endIndex: lineEnd >= 0 ? lineEnd + 1 : markdown.length,
      title: (m[2] ?? "").trim(),
    });
  }

  for (let i = 0; i < headers.length; i++) {
    const hdr = headers[i]!;
    const bodyEnd = i + 1 < headers.length ? headers[i + 1]!.index : markdown.length;
    const body = markdown.slice(hdr.endIndex, bodyEnd);

    const status = extractField(body, "Status");
    if (!status || !isSurfaceableStatus(status)) continue;

    const deadlineStr = extractField(body, "Deadline");
    const deadline = parseDeadline(deadlineStr ?? undefined);
    const source = extractField(body, "Source");
    const reminder = extractField(body, "Reminder policy");

    result.push({
      title: hdr.title,
      deadline,
      source: source || undefined,
      reminderPolicy: reminder || undefined,
      status: status.trim(),
      raw: body.trim() || undefined,
    });
  }

  // --- Pass 2: summary lines (global scan, every line) ---
  for (const line of markdown.split("\n")) {
    const parsed = parseSummaryLine(line);
    if (parsed) result.push(parsed);
  }

  return result;
}
