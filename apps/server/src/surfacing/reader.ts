// apps/server/src/surfacing/reader.ts
//
// Story #22 — vault commitments reader. Reads Memory/commitments.md from the
// resolved vault root, parses it, and filters to upcoming (deadline within a
// 30-day window, default).
//
// Mirror of the journal reader pattern: vault root resolved at call time
// (env VAULT_PATH or ~/Documents/Ivan's Vault), readFileSafe returns "" on
// missing file, errors → [] + console.warn.

import { readFile } from "node:fs/promises";
import { homedir } from "node:os";
import { join, resolve as pathResolve } from "node:path";

import type { Commitment, SurfacingReader } from "./types.js";
import { parseCommitmentsMd } from "./parser.js";

/** Default max-days window for upcoming(). */
export const DEFAULT_MAX_DAYS = 30;

const MS_PER_DAY = 86_400_000;

/** Options for createVaultCommitmentsReader. */
export interface CommitmentsReaderOptions {
  /** Vault root directory. Default: process.env.VAULT_PATH ?? "~/Documents/Ivan's Vault". */
  vaultPath?: string;
  /** Days ahead to consider "upcoming". Default: SURFACING_MAX_DAYS env or 30. */
  maxDays?: number;
}

// ---------------------------------------------------------------------------
// Private helpers
// ---------------------------------------------------------------------------

function resolveVaultRoot(raw?: string): string {
  const candidate = raw ?? process.env.VAULT_PATH ?? "~/Documents/Ivan's Vault";
  if (candidate.startsWith("~/")) {
    return pathResolve(join(homedir(), candidate.slice(2)));
  }
  return pathResolve(candidate);
}

async function readFileSafe(filePath: string): Promise<string> {
  try {
    return await readFile(filePath, "utf-8");
  } catch {
    return "";
  }
}

// ---------------------------------------------------------------------------
// Public factory
// ---------------------------------------------------------------------------

/**
 * Create a vault-backed SurfacingReader. Reads `Memory/commitments.md` from
 * the resolved vault root at call time (not module load) so env changes in
 * tests are honoured.
 */
export function createVaultCommitmentsReader(
  options?: CommitmentsReaderOptions,
): SurfacingReader {
  const root = resolveVaultRoot(options?.vaultPath);
  const maxDays = options?.maxDays
    ?? (() => {
      const v = Number(process.env.SURFACING_MAX_DAYS);
      return Number.isFinite(v) && v > 0 ? v : DEFAULT_MAX_DAYS;
    })();

  return {
    async upcoming(now?: Date): Promise<Commitment[]> {
      const n = now ?? new Date();
      const windowEnd = n.getTime() + maxDays * MS_PER_DAY;

      const filePath = join(root, "Memory", "commitments.md");
      const raw = await readFileSafe(filePath);
      if (!raw.trim()) return [];

      let all: Commitment[];
      try {
        all = parseCommitmentsMd(raw);
      } catch (err) {
        console.warn(`[surfacing] parse error: ${err instanceof Error ? err.message : String(err)}`);
        return [];
      }

      // Filter: deadline exists, within [now, now + maxDays].
      const upcoming = all
        .filter((c) => c.deadline != null && c.deadline.getTime() >= n.getTime() && c.deadline.getTime() <= windowEnd)
        .sort((a, b) => a.deadline!.getTime() - b.deadline!.getTime());

      return upcoming;
    },
  };
}
