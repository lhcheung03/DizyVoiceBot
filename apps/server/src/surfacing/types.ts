// apps/server/src/surfacing/types.ts
//
// Story #22 — unprompted surfacing of upcoming commitments.
// Shared types for the surfacing module.

export interface Commitment {
  title: string;
  deadline?: Date;
  source?: string;
  reminderPolicy?: string;
  status?: string;
  raw?: string;
}

export interface SurfacingReader {
  upcoming(now?: Date): Promise<Commitment[]>;
}
