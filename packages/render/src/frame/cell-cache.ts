// Bounded per-cell spatial cache helper eliminating redundant height probes across
// sliding-window scenery passes at any ring scale (including 1 AU Great Rings) (#5009).

/** Maximum supported local offset along S or U around the active cache origin (`2^18`). */
export const SCENERY_MAX_LOCAL_CELL_OFFSET = 262_144;
/** Stride for bijective local-origin IEEE-754 integer cell key packing (`2^20`). */
export const SCENERY_LOCAL_STRIDE = 1_048_576;
/** Rebase cache origin after camera travels half the local range (`2^17` cells). */
export const SCENERY_ORIGIN_REBASE_OFFSET = 131_072;
/** Default bounded entry cap keeping memory strictly capped during long ring flights. */
export const SCENERY_DEFAULT_CELL_MAP_CAP = 4096;

/**
 * Bounded per-cell spatial cache storing `T | null` across sliding-window cell steps.
 * Uses local-origin wrapped coordinates so bijective IEEE-754 integer keys work across every
 * ring circumference (from compact O'Neill cylinders to `~10^11 m` Great Rings) without heap
 * allocations or `s = 0 / C` wrap bugs. Storing `null` skips re-probing empty terrain too.
 */
export class BoundedCellCache<T> {
  readonly #map = new Map<number, T | null>();
  readonly #maxEntries: number;

  #ringRef: object | null = null;
  #seed: bigint | number | undefined = undefined;
  #circ = Number.NaN;
  #width = Number.NaN;
  #ends = '';
  #bands = -1;
  #gen = '';
  #samplerRef: unknown = null;
  #cellSizeM = Number.NaN;
  #paramA = Number.NaN;
  #paramB = Number.NaN;
  #totalCellsS = 0;
  #originCellS = 0;
  #originCellU = 0;

  constructor(maxEntries = SCENERY_DEFAULT_CELL_MAP_CAP) {
    this.#maxEntries = Math.max(16, Math.floor(maxEntries));
  }

  get size(): number {
    return this.#map.size;
  }

  clear(): void {
    this.#map.clear();
    this.#ringRef = null;
    this.#seed = undefined;
    this.#circ = Number.NaN;
    this.#width = Number.NaN;
    this.#ends = '';
    this.#bands = -1;
    this.#gen = '';
    this.#samplerRef = null;
    this.#cellSizeM = Number.NaN;
    this.#paramA = Number.NaN;
    this.#paramB = Number.NaN;
    this.#totalCellsS = 0;
    this.#originCellS = 0;
    this.#originCellU = 0;
  }

  /**
   * Ensures cached entries match the current ring, sampler, and grid parameterization,
   * clearing stale cells or rebasing the local origin when the camera teleports far away.
   */
  ensureScope(
    ringRef: object | null,
    seed: bigint | number | undefined,
    circ: number,
    width: number,
    ends: string,
    bands: number,
    gen: string,
    samplerRef: unknown,
    cellSizeM: number,
    paramA = 0,
    paramB = 0,
    centerCellS = 0,
    centerCellU = 0,
    totalCellsS = 0,
  ): void {
    const scopeUnchanged =
      this.#ringRef === ringRef &&
      this.#seed === seed &&
      this.#circ === circ &&
      this.#width === width &&
      this.#ends === ends &&
      this.#bands === bands &&
      this.#gen === gen &&
      this.#samplerRef === samplerRef &&
      this.#cellSizeM === cellSizeM &&
      this.#paramA === paramA &&
      this.#paramB === paramB &&
      this.#totalCellsS === totalCellsS;

    if (scopeUnchanged) {
      if (totalCellsS > 0 && Number.isInteger(centerCellS) && Number.isInteger(centerCellU)) {
        let ds = centerCellS - this.#originCellS;
        const half = totalCellsS * 0.5;
        if (ds >= half) ds -= totalCellsS;
        else if (ds < -half) ds += totalCellsS;
        const du = centerCellU - this.#originCellU;
        if (
          Math.abs(ds) < SCENERY_ORIGIN_REBASE_OFFSET &&
          Math.abs(du) < SCENERY_ORIGIN_REBASE_OFFSET
        ) {
          return;
        }
        this.#map.clear();
        this.#originCellS = centerCellS;
        this.#originCellU = centerCellU;
        return;
      }
      return;
    }

    this.#map.clear();
    this.#ringRef = ringRef;
    this.#seed = seed;
    this.#circ = circ;
    this.#width = width;
    this.#ends = ends;
    this.#bands = bands;
    this.#gen = gen;
    this.#samplerRef = samplerRef;
    this.#cellSizeM = cellSizeM;
    this.#paramA = paramA;
    this.#paramB = paramB;
    this.#totalCellsS = totalCellsS;
    this.#originCellS = Number.isInteger(centerCellS) ? centerCellS : 0;
    this.#originCellU = Number.isInteger(centerCellU) ? centerCellU : 0;
  }

  /**
   * Packs wrapped `cellS in [0, totalCellsS)` and signed `cellU` relative to the active
   * origin into an exact IEEE-754 integer key, or returns `null` if out of safe bounds.
   */
  keyFor(cellS: number, cellU: number, totalCellsS: number): number | null {
    if (
      !Number.isSafeInteger(totalCellsS) ||
      totalCellsS <= 0 ||
      !Number.isInteger(cellS) ||
      cellS < 0 ||
      cellS >= totalCellsS ||
      !Number.isInteger(cellU)
    ) {
      return null;
    }
    let ds = cellS - this.#originCellS;
    const half = totalCellsS * 0.5;
    if (ds >= half) ds -= totalCellsS;
    else if (ds < -half) ds += totalCellsS;
    const du = cellU - this.#originCellU;
    if (
      Math.abs(ds) >= SCENERY_MAX_LOCAL_CELL_OFFSET ||
      Math.abs(du) >= SCENERY_MAX_LOCAL_CELL_OFFSET
    ) {
      return null;
    }
    const key = du * SCENERY_LOCAL_STRIDE + ds;
    return key === 0 ? 0 : key;
  }

  /** Returns `undefined` on miss, `null` on cached barren cell, or `T` on cached active cell. */
  get(key: number): T | null | undefined {
    return this.#map.get(key);
  }

  /** Stores `value` (or `null` for barren cells) with hard bounded cap eviction. */
  set(key: number, value: T | null): void {
    if (this.#map.size >= this.#maxEntries && !this.#map.has(key)) {
      this.#map.clear();
    }
    this.#map.set(key, value);
  }
}
