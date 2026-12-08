// Estimates summed whole-frame GPU pass durations (ms) strictly inside `frame/` by watching
// `GpuTimer`'s existing per-segment `obs.hist(gpuPassMetric(name))` bucket counters.
// Allocation-free on `poll()`. Bucket width in @arcward/obs is ~8%, so per-segment geometric
// midpoints stay within ~4% without modifying `packages/render/src/device/gpu-timer.ts`.
import { gpuPassMetric } from '@arcward/core';
import { HIST_BUCKETS, HIST_MAX_MS, HIST_MIN_MS, type Hist, obs } from '@arcward/obs';

const LOG_MIN = Math.log(HIST_MIN_MS);
const LOG_STEP = (Math.log(HIST_MAX_MS) - LOG_MIN) / HIST_BUCKETS;

// Bucket 0 holds samples <= HIST_MIN_MS (including idle segments recorded as 0 ms); map it to 0
// so inactive passes do not add synthetic bias to the frame total.
const BUCKET_MID_MS = new Float64Array(HIST_BUCKETS);
for (let i = 1; i < HIST_BUCKETS; i++) {
  BUCKET_MID_MS[i] = Math.exp(LOG_MIN + (i + 0.5) * LOG_STEP);
}

interface TrackedSegment {
  readonly hist: Hist;
  lastCount: number;
  readonly lastBuckets: Uint32Array;
}

export class GpuTotalTracker {
  readonly #segments: TrackedSegment[] = [];

  /** Replaces the tracked segment list whenever the renderer's active passes change. */
  setSegments(
    names: readonly string[],
    lookup: (name: string) => Hist | null = defaultLookup,
  ): void {
    this.#segments.length = 0;
    for (let i = 0; i < names.length; i++) {
      const name = names[i];
      if (!name) continue;
      const hist = lookup(name);
      if (!hist) continue;
      const lastBuckets = new Uint32Array(HIST_BUCKETS);
      lastBuckets.set(hist.buckets);
      this.#segments.push({ hist, lastCount: hist.count, lastBuckets });
    }
  }

  /**
   * Returns the mean summed GPU frame time (ms) across newly completed readbacks since the last
   * call, or `-1` when no segment has recorded a new sample yet. Allocates nothing.
   */
  poll(): number {
    const segs = this.#segments;
    const len = segs.length;
    if (len === 0) return -1;

    let anyAdvanced = false;
    let totalMs = 0;
    for (let i = 0; i < len; i++) {
      const seg = segs[i] as TrackedSegment;
      const h = seg.hist;
      const count = h.count;
      const buckets = h.buckets;
      const prev = seg.lastBuckets;
      if (count === seg.lastCount) continue;

      if (count < seg.lastCount) {
        // Histogram was reset externally; treat current contents as the new samples.
        prev.fill(0);
        seg.lastCount = 0;
      }

      const added = count - seg.lastCount;
      let segSum = 0;
      for (let b = 0; b < HIST_BUCKETS; b++) {
        const cur = buckets[b] ?? 0;
        const delta = cur - (prev[b] ?? 0);
        if (delta > 0 && b > 0) {
          segSum += delta * (BUCKET_MID_MS[b] ?? 0);
        }
        prev[b] = cur;
      }
      seg.lastCount = count;
      if (added > 0) {
        anyAdvanced = true;
        totalMs += segSum / added;
      }
    }
    return anyAdvanced ? totalMs : -1;
  }

  clear(): void {
    this.#segments.length = 0;
  }
}

function defaultLookup(name: string): Hist | null {
  try {
    return obs.hist(gpuPassMetric(name));
  } catch {
    return null;
  }
}
