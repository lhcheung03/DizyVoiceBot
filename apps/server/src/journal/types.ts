// apps/server/src/journal/types.ts
//
// Shared types for vault journal reading (story #21).

export type JournalDate = "today" | "YYYY-MM-DD" | "last-7-days";

export interface JournalSummary {
  header: string;
  lastTurn: string;
  commitments: string[];
  raw: string;
}
