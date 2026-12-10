// A fixed ring of frame times. No allocation per frame.

/** Upper bound on FrameRing capacity to prevent accidental multi-GB Float32Array allocations. */
export const MAX_FRAME_RING_CAPACITY = 65_536;
/** Maximum finite millisecond duration that fits in Float32 without overflowing to Infinity. */
const MAX_FRAME_F32_MS = 3.4e38;

export class FrameRing {
  readonly capacity: number;
  private readonly buf: Float32Array;
  private start = 0;
  length = 0;

  constructor(capacity: number) {
    this.capacity =
      Number.isFinite(capacity) && capacity >= 1
        ? Math.min(Math.floor(capacity), MAX_FRAME_RING_CAPACITY)
        : 1;
    this.buf = new Float32Array(this.capacity);
  }

  push(ms: number): void {
    if (!Number.isFinite(ms) || ms < 0 || ms > MAX_FRAME_F32_MS) return;
    if (this.length < this.capacity) {
      this.buf[(this.start + this.length) % this.capacity] = ms;
      this.length++;
    } else {
      this.buf[this.start] = ms;
      this.start = (this.start + 1) % this.capacity;
    }
  }

  /** Resets all stored samples without reallocating the backing buffer. */
  clear(): void {
    this.start = 0;
    this.length = 0;
  }

  /** The i-th oldest frame time. */
  at(i: number): number {
    if (!Number.isFinite(i)) return 0;
    const idx = Math.floor(i);
    if (idx < 0 || idx >= this.length) return 0;
    return this.buf[(this.start + idx) % this.capacity] ?? 0;
  }

  stats(): { count: number; mean: number; max: number } {
    let sum = 0;
    let max = 0;
    for (let i = 0; i < this.length; i++) {
      const v = this.at(i);
      sum += v;
      if (v > max) max = v;
    }
    return { count: this.length, mean: this.length > 0 ? sum / this.length : 0, max };
  }
}
