// Ring coordinates, tiles and the one safe way to subtract positions (plan section 4).

/** Edge of a level-0 tile, metres. */
export const TILE_BASE_M = 64;
/** Quads per tile edge at every level. Level 0 samples every metre. */
export const TILE_QUADS = 64;
/** Levels 0..12: 64 m to 262,144 m tiles. */
export const TILE_LEVELS = 13;
/** The circumference is a whole multiple of this (2^18 m, the largest tile), so every level wraps exactly. */
export const CIRC_QUANTUM_M = 262144;

/**
 * A position on the ring. `ts0` is the whole level-0 tile index along the ring, `s` the
 * offset inside that tile (0 <= s < 64), `u` metres across from the centre line, `h`
 * metres above the foundation datum (toward the axis). Always float64.
 */
export interface RingPos {
  ts0: number;
  s: number;
  u: number;
  h: number;
}

/** A terrain tile: level, index along the ring (wraps) and across (does not). */
export interface TileKey {
  level: number;
  ts: number;
  tu: number;
}

/** Radians, in the local frame: yaw 0 = spin direction (+s), positive toward +u; pitch up positive. */
export interface Orientation {
  yaw: number;
  pitch: number;
}

function assertPositiveFinite(name: string, value: number): void {
  if (!Number.isFinite(value) || value <= 0) {
    throw new RangeError(`${name} ${value} must be finite and positive`);
  }
}

/** Floor modulo: result in [0, n). Exact for the magnitudes used here; non-finite `a` collapses to 0. */
export function floorMod(a: number, n: number): number {
  assertPositiveFinite('modulus', n);
  if (!Number.isFinite(a)) return 0;
  const r = a % n;
  if (r === 0) return 0;
  if (r < 0) {
    const wrapped = r + n;
    return wrapped >= n ? 0 : wrapped;
  }
  return r;
}

/** Tile edge in metres at a level. */
export function tileEdgeM(level: number): number {
  if (!Number.isInteger(level) || level < 0 || level >= TILE_LEVELS) {
    throw new RangeError(`tile level must be an integer in [0, ${TILE_LEVELS - 1}], got ${level}`);
  }
  return TILE_BASE_M * (1 << level);
}

/** How many tiles of a level fit round the ring. Throws if the circumference is not quantised. */
export function tilesAround(level: number, circumferenceM: number): number {
  assertPositiveFinite('circumference', circumferenceM);
  const n = circumferenceM / tileEdgeM(level);
  if (!Number.isInteger(n)) {
    throw new Error(
      `circumference ${circumferenceM} m is not a whole number of level ${level} tiles`,
    );
  }
  return n;
}

/** Wraps a tile index along the ring into [0, tilesAround). */
export function wrapTs(ts: number, level: number, circumferenceM: number): number {
  return floorMod(ts, tilesAround(level, circumferenceM));
}

/**
 * Absolute distance along the ring, metres, in [0, C) when pos is normalised. Rounded to
 * float64: on a great ring that is about 0.1 mm, so use it for display and coarse maths,
 * never to find a tile (tileKeyAt) or a difference (deltaPosS).
 */
export function absS(pos: RingPos): number {
  return pos.ts0 * TILE_BASE_M + pos.s;
}

/** Wraps an absolute distance along the ring into [0, C). */
export function wrapAbsS(absSM: number, circumferenceM: number): number {
  assertPositiveFinite('circumference', circumferenceM);
  return floorMod(absSM, circumferenceM);
}

/** Builds a normalised RingPos from an absolute s (wrapped into [0, C)). */
export function fromAbsS(absSM: number, circumferenceM: number, u = 0, h = 0): RingPos {
  assertPositiveFinite('circumference', circumferenceM);
  const x = floorMod(absSM, circumferenceM);
  const ts0 = Math.floor(x / TILE_BASE_M);
  return {
    ts0,
    s: x - ts0 * TILE_BASE_M,
    u: Number.isFinite(u) ? u + 0 : 0,
    h: Number.isFinite(h) ? h + 0 : 0,
  };
}

/** Re-normalises a position whose `s` has run outside [0, 64), wrapping round the ring. */
export function normalisePos(pos: RingPos, circumferenceM: number): RingPos {
  assertPositiveFinite('circumference', circumferenceM);
  const tiles = circumferenceM / TILE_BASE_M;
  if (
    pos.s >= 0 &&
    pos.s < TILE_BASE_M &&
    Number.isInteger(pos.ts0) &&
    pos.ts0 >= 0 &&
    pos.ts0 < tiles &&
    Number.isFinite(pos.u) &&
    Number.isFinite(pos.h)
  ) {
    return pos;
  }
  const safeU = Number.isFinite(pos.u) ? pos.u + 0 : 0;
  const safeH = Number.isFinite(pos.h) ? pos.h + 0 : 0;
  if (!Number.isFinite(pos.ts0) || !Number.isFinite(pos.s)) {
    return { ts0: 0, s: 0, u: safeU, h: safeH };
  }
  const ts0Floor = Math.floor(pos.ts0);
  const sTotal = pos.s + (pos.ts0 - ts0Floor) * TILE_BASE_M;
  let carry = Math.floor(sTotal / TILE_BASE_M);
  let s = sTotal - carry * TILE_BASE_M;
  // A tiny negative s (say -1e-15) rounds up to exactly one tile; it is the start of the next one.
  if (s >= TILE_BASE_M) {
    s = 0;
    carry += 1;
  } else if (s < 0) {
    // A denormal negative s divides to -0, so no carry was taken; it is the start of this tile.
    s = 0;
  }
  return {
    ts0: floorMod(ts0Floor + carry, tiles),
    s: s === 0 ? 0 : s,
    u: safeU,
    h: safeH,
  };
}

/**
 * The shortest signed distance from a to b along the ring, in (-C/2, C/2].
 * The only way to subtract positions along s (21, precision rule 3).
 */
export function deltaS(a: number, b: number, circumferenceM: number): number {
  assertPositiveFinite('circumference', circumferenceM);
  if (!Number.isFinite(a) || !Number.isFinite(b)) return 0;
  let d = (b - a) % circumferenceM;
  if (d > circumferenceM / 2) d -= circumferenceM;
  else if (d <= -circumferenceM / 2) d += circumferenceM;
  return d === 0 ? 0 : d;
}

/** deltaS between two RingPos, computed from tile indices first so it stays exact far from 0. */
export function deltaPosS(a: RingPos, b: RingPos, circumferenceM: number): number {
  assertPositiveFinite('circumference', circumferenceM);
  if (
    !Number.isFinite(a.ts0) ||
    !Number.isFinite(a.s) ||
    !Number.isFinite(b.ts0) ||
    !Number.isFinite(b.s)
  ) {
    return 0;
  }
  const tiles = circumferenceM / TILE_BASE_M;
  let dt = (b.ts0 - a.ts0) % tiles;
  if (dt > tiles / 2) dt -= tiles;
  else if (dt < -tiles / 2) dt += tiles;
  return deltaS(0, dt * TILE_BASE_M + (b.s - a.s), circumferenceM);
}

/** The tile of a level containing a position. */
export function tileKeyAt(pos: RingPos, level: number, circumferenceM: number): TileKey {
  const edge = tileEdgeM(level);
  const safeTs0 = Number.isFinite(pos.ts0) ? pos.ts0 : 0;
  const safeS = Number.isFinite(pos.s) ? pos.s : 0;
  const safeU = Number.isFinite(pos.u) ? pos.u : 0;
  // From the tile index, not from absS: on a great ring ts0 * 64 + s needs more bits than a
  // float64 has, and a position just short of a tile edge would round into the next tile.
  const carry = Math.floor(safeS / TILE_BASE_M);
  const ts = Math.floor((safeTs0 + carry) / (edge / TILE_BASE_M));
  return { level, ts: wrapTs(ts, level, circumferenceM), tu: Math.floor(safeU / edge) + 0 };
}

/** The parent tile one level up. */
export function parentKey(k: TileKey): TileKey {
  if (!Number.isInteger(k.level) || k.level < 0 || k.level >= TILE_LEVELS - 1) {
    throw new RangeError(
      `parentKey level must be an integer in [0, ${TILE_LEVELS - 2}], got ${k.level}`,
    );
  }
  return {
    level: k.level + 1,
    ts: Math.floor(k.ts / 2) + 0,
    tu: Math.floor(k.tu / 2) + 0,
  };
}

/** The four children one level down, ordered (ts, tu), (ts+1, tu), (ts, tu+1), (ts+1, tu+1). */
export function childKeys(k: TileKey): [TileKey, TileKey, TileKey, TileKey] {
  if (!Number.isInteger(k.level) || k.level < 1 || k.level >= TILE_LEVELS) {
    throw new RangeError(
      `childKeys level must be an integer in [1, ${TILE_LEVELS - 1}], got ${k.level}`,
    );
  }
  const level = k.level - 1;
  const ts = k.ts * 2 + 0;
  const tu = k.tu * 2 + 0;
  return [
    { level, ts, tu },
    { level, ts: ts + 1, tu },
    { level, ts, tu: tu + 1 },
    { level, ts: ts + 1, tu: tu + 1 },
  ];
}

/** Stable string form for maps and caches: `L/ts/tu`. */
export function tileKeyString(k: TileKey): string {
  return `${k.level}/${k.ts}/${k.tu}`;
}
