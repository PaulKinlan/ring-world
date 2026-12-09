// Fixed-bucket histograms for per-frame timings (plan section 10). `add` writes into a
// typed array and never allocates; percentiles are read at flush time.

/** Smallest bucket edge, milliseconds. Anything below lands in bucket 0. */
export const HIST_MIN_MS = 0.05;
/** Largest bucket edge, milliseconds. Anything above lands in the last bucket. */
export const HIST_MAX_MS = 1000;
/** Log-spaced buckets between the two edges. 128 gives about 8% bucket width. */
export const HIST_BUCKETS = 128;

const LOG_MIN = Math.log(HIST_MIN_MS);
const LOG_SPAN = Math.log(HIST_MAX_MS) - LOG_MIN;
const SCALE = HIST_BUCKETS / LOG_SPAN;

/** Lower edge of bucket `i` in milliseconds. */
export function bucketLow(i: number): number {
  if (!Number.isFinite(i)) return HIST_MIN_MS;
  return Math.exp(LOG_MIN + i / SCALE);
}

export interface HistSummary {
  count: number;
  p50: number;
  p95: number;
  p99: number;
  max: number;
}

export class Hist {
  readonly name: string;
  readonly buckets = new Uint32Array(HIST_BUCKETS);
  count = 0;
  max = 0;

  constructor(name: string) {
    this.name = name;
  }

  /** Records one value in milliseconds. Allocation-free. */
  add(ms: number): void {
    if (!Number.isFinite(ms) || ms < 0) return;
    let i = ms > HIST_MIN_MS ? ((Math.log(ms) - LOG_MIN) * SCALE) | 0 : 0;
    if (i >= HIST_BUCKETS) i = HIST_BUCKETS - 1;
    this.buckets[i] = (this.buckets[i] ?? 0) + 1;
    this.count++;
    if (ms > this.max) this.max = ms;
  }

  /**
   * The value below which `q` (0..1) of the samples fall, interpolated geometrically
   * inside the bucket. Error is at most one bucket width (about 8%), and the result never
   * exceeds the largest sample.
   */
  percentile(q: number): number {
    if (this.count === 0 || !Number.isFinite(q)) return 0;
    const clampedQ = Math.min(1, Math.max(0, q));
    const rank = clampedQ * this.count;
    let seen = 0;
    for (let i = 0; i < HIST_BUCKETS; i++) {
      const c = this.buckets[i] ?? 0;
      if (c === 0) continue;
      if (seen + c >= rank) {
        const frac = c === 0 ? 0 : (rank - seen) / c;
        const lo = i === 0 ? 0 : bucketLow(i);
        // The top bucket is open-ended: it reaches up to the largest sample.
        const hi = i === HIST_BUCKETS - 1 ? Math.max(bucketLow(i + 1), this.max) : bucketLow(i + 1);
        const v = i === 0 ? hi * frac : lo * (hi / lo) ** frac;
        return Math.min(v, this.max);
      }
      seen += c;
    }
    return this.max;
  }

  summary(): HistSummary {
    return {
      count: this.count,
      p50: this.percentile(0.5),
      p95: this.percentile(0.95),
      p99: this.percentile(0.99),
      max: this.max,
    };
  }

  reset(): void {
    this.buckets.fill(0);
    this.count = 0;
    this.max = 0;
  }
}
