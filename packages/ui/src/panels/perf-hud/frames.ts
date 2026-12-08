// A fixed ring of frame times. No allocation per frame.

export class FrameRing {
  readonly capacity: number;
  private readonly buf: Float32Array;
  private start = 0;
  length = 0;

  constructor(capacity: number) {
    this.capacity = capacity;
    this.buf = new Float32Array(capacity);
  }

  push(ms: number): void {
    if (!Number.isFinite(ms) || ms < 0) return;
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
    return this.buf[(this.start + i) % this.capacity] ?? 0;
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
