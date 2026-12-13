import { FAUNA_DRAW_DISTANCE_M } from './types.ts';

// Cumulative automatic draw limits. Overflow steps down before any animals are
// dropped. The live sim (192 animals) always fits the last tier. With the v2
// atlas maxima (2370/546/234 tris), this bounds a live herd to 94,080 triangles.
const MAX_FULL_DETAIL = 16;
const MAX_WITH_CONTACT = 64;
const MAX_AUTO_DRAWN = 512;
const DISTANCE_BINS = FAUNA_DRAW_DISTANCE_M * 2 + 1;

/** Shared by the plan and species packers. -1 means culled. */
export class FaunaLodBudget {
  readonly lod: Int8Array;
  readonly #distanceSq: Float32Array;
  readonly #ranks = new Int32Array(DISTANCE_BINS);
  #full = 0;
  #near = 0;
  #visible = 0;

  constructor(capacity: number) {
    this.lod = new Int8Array(capacity);
    this.#distanceSq = new Float32Array(capacity);
  }

  reset(): void {
    this.#full = this.#near = this.#visible = 0;
  }

  add(index: number, lod: number, distanceSq: number): void {
    this.lod[index] = lod;
    this.#distanceSq[index] = distanceSq;
    if (lod === 0) this.#full++;
    if (lod < 2) this.#near++;
    this.#visible++;
  }

  apply(count: number): void {
    if (
      this.#full <= MAX_FULL_DETAIL &&
      this.#near <= MAX_WITH_CONTACT &&
      this.#visible <= MAX_AUTO_DRAWN
    )
      return;

    // Rank visible candidates globally in metre bins, breaking ties in stable
    // input order. Only crowded frames pay for the histogram, never a sort.
    const ranks = this.#ranks;
    ranks.fill(0);
    for (let i = 0; i < count; i++) {
      if (this.lod[i] === -1) continue;
      const bin = Math.min(DISTANCE_BINS - 1, Math.floor(Math.sqrt(this.#distanceSq[i] ?? 0)));
      this.#distanceSq[i] = bin;
      ranks[bin] = (ranks[bin] ?? 0) + 1;
    }
    let closer = 0;
    for (let bin = 0; bin < ranks.length; bin++) {
      const n = ranks[bin] ?? 0;
      ranks[bin] = closer;
      closer += n;
    }
    for (let i = 0; i < count; i++) {
      if (this.lod[i] === -1) continue;
      const bin = this.#distanceSq[i] ?? 0;
      const rank = ranks[bin] ?? 0;
      ranks[bin] = rank + 1;
      if (rank >= MAX_AUTO_DRAWN) this.lod[i] = -1;
      else if (rank >= MAX_WITH_CONTACT) this.lod[i] = 2;
      else if (rank >= MAX_FULL_DETAIL && this.lod[i] === 0) this.lod[i] = 1;
    }
  }
}
