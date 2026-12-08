import { describe, expect, it } from 'vitest';
import {
  absS,
  CIRC_QUANTUM_M,
  childKeys,
  deltaPosS,
  deltaS,
  fromAbsS,
  normalisePos,
  parentKey,
  TILE_BASE_M,
  TILE_LEVELS,
  tileEdgeM,
  tileKeyAt,
  tilesAround,
  wrapTs,
} from './coords.ts';

const quantise = (radiusM: number) =>
  Math.round((2 * Math.PI * radiusM) / CIRC_QUANTUM_M) * CIRC_QUANTUM_M;
// The four reference sizes from 01 plus the tuned ring.
const PRESETS = {
  great: quantise(153e9),
  orbital: quantise(1.86e9),
  tuned: quantise(1e8),
  small: quantise(5e6),
  bishop: quantise(1e6),
};

describe('tiles', () => {
  it('largest tile is the circumference quantum', () => {
    expect(tileEdgeM(TILE_LEVELS - 1)).toBe(CIRC_QUANTUM_M);
    expect(tileEdgeM(0)).toBe(TILE_BASE_M);
  });

  for (const [name, C] of Object.entries(PRESETS)) {
    it(`${name}: every level fits a whole number of times and wraps at both ends`, () => {
      for (let level = 0; level < TILE_LEVELS; level++) {
        const n = tilesAround(level, C);
        expect(Number.isInteger(n)).toBe(true);
        expect(wrapTs(n, level, C)).toBe(0);
        expect(wrapTs(-1, level, C)).toBe(n - 1);
        expect(wrapTs(n - 1, level, C)).toBe(n - 1);
      }
    });
  }

  it('rejects a circumference that is not quantised', () => {
    expect(() => tilesAround(0, CIRC_QUANTUM_M + 1)).toThrow('not a whole number');
  });

  it('parent and children round-trip', () => {
    const k = { level: 3, ts: 1234567, tu: -5 };
    for (const c of childKeys(k)) expect(parentKey(c)).toEqual(k);
  });

  it('finds the tile containing a position, including negative u', () => {
    const C = PRESETS.small;
    const pos = fromAbsS(1000.5, C, -10, 0);
    expect(tileKeyAt(pos, 0, C)).toEqual({ level: 0, ts: 15, tu: -1 });
    expect(tileKeyAt(fromAbsS(C - 1, C), 4, C).ts).toBe(tilesAround(4, C) - 1);
  });
  it('finds the tile exactly on a great ring, where absolute s runs out of float bits', () => {
    const great = 262144 * 3_662_110; // about 9.6e11 m, a whole number of quanta
    // ts0 * 64 + s rounds up to the next tile edge here, so the tile must come from ts0.
    const pos = { ts0: 14_000_000_000, s: 63.999999, u: 0, h: 0 };
    expect(pos.ts0 * 64 + pos.s).toBe((pos.ts0 + 1) * 64);
    expect(tileKeyAt(pos, 0, great).ts).toBe(14_000_000_000);
    expect(tileKeyAt(pos, 3, great).ts).toBe(1_750_000_000);
    // A position that has not been normalised yet still lands in the right tile.
    expect(tileKeyAt({ ...pos, s: 64.5 }, 0, great).ts).toBe(14_000_000_001);
    expect(tileKeyAt({ ts0: 0, s: -0.5, u: 0, h: 0 }, 0, great).ts).toBe(great / 64 - 1);
  });
});

describe('positions along the ring', () => {
  it('fromAbsS and absS round-trip exactly on a great ring', () => {
    const C = PRESETS.great;
    for (const x of [0, 0.001, 63.999, 64, C / 3 + 0.125, C - 0.001]) {
      const p = fromAbsS(x, C);
      expect(p.s).toBeGreaterThanOrEqual(0);
      expect(p.s).toBeLessThan(TILE_BASE_M);
      expect(absS(p)).toBe(x);
    }
    expect(absS(fromAbsS(C + 5, C))).toBe(5);
    expect(absS(fromAbsS(-5, C))).toBe(C - 5);
  });

  it('normalisePos keeps s below one tile when a tiny negative s rounds up', () => {
    const C = 1024 * CIRC_QUANTUM_M;
    for (const tiny of [-1e-15, -Number.MIN_VALUE, -1e-300]) {
      const p = normalisePos({ ts0: 5, s: tiny, u: 0, h: 0 }, C);
      expect(p.s).toBeGreaterThanOrEqual(0);
      expect(p.s).toBeLessThan(64);
      expect(p).toEqual({ ts0: 5, s: 0, u: 0, h: 0 });
    }
    expect(normalisePos({ ts0: 0, s: -1e-15, u: 0, h: 0 }, C).ts0).toBe(0);
  });

  it('normalisePos carries s across tiles and round the ring', () => {
    const C = PRESETS.small;
    const last = C / TILE_BASE_M - 1;
    expect(normalisePos({ ts0: last, s: 70, u: 0, h: 0 }, C)).toEqual({ ts0: 0, s: 6, u: 0, h: 0 });
    expect(normalisePos({ ts0: 0, s: -1, u: 0, h: 0 }, C)).toEqual({
      ts0: last,
      s: 63,
      u: 0,
      h: 0,
    });
  });

  it('deltaS takes the short way round', () => {
    const C = 1000;
    expect(deltaS(10, 20, C)).toBe(10);
    expect(deltaS(20, 10, C)).toBe(-10);
    expect(deltaS(990, 10, C)).toBe(20);
    expect(deltaS(10, 990, C)).toBe(-20);
    expect(deltaS(0, 500, C)).toBe(500);
    expect(deltaS(500, 0, C)).toBe(500);
  });

  it('deltaPosS is exact across s = 0 on a great ring', () => {
    const C = PRESETS.great;
    const a = fromAbsS(C - 0.25, C);
    const b = fromAbsS(0.5, C);
    expect(deltaPosS(a, b, C)).toBe(0.75);
    expect(deltaPosS(b, a, C)).toBe(-0.75);
  });
});
