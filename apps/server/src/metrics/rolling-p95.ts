/**
 * Rolling-p95 latency tracker — fixed-size circular buffer.
 *
 * Each subsystem (STT, TTS) gets its own instance. The `/health` endpoint
 * reads the p95 from here. Kept deliberately simple: nearest-rank/ceil
 * percentile, no t-digest or HDR histogram needed for v1.
 */

export class RollingP95 {
  private samples: number[] = [];
  private readonly capacity: number;

  /** @param capacity Maximum number of samples to retain (default 100). */
  constructor(capacity = 100) {
    this.capacity = capacity;
  }

  /** Append a latency value; evicts the oldest sample past capacity. */
  record(ms: number): void {
    this.samples.push(ms);
    if (this.samples.length > this.capacity) {
      this.samples.shift();
    }
  }

  /**
   * Return the p95 latency across the current sample buffer, rounded to the
   * nearest integer ms. Uses the nearest-rank / ceil method.
   *
   * Returns `null` when the buffer is empty so `/health` can report
   * `latency_p95_ms: null` before any requests have been processed.
   */
  get(): number | null {
    if (this.samples.length === 0) return null;
    const sorted = [...this.samples].sort((a, b) => a - b);
    const idx = Math.min(sorted.length - 1, Math.ceil(sorted.length * 0.95) - 1);
    return Math.round(sorted[idx] ?? 0);
  }

  /** Number of samples currently in the buffer. */
  get size(): number {
    return this.samples.length;
  }

  /** Reset the sample buffer (e.g. between test cases). */
  clear(): void {
    this.samples = [];
  }
}
