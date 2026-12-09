import { describe, expect, it } from 'vitest';
import {
  absS,
  CIRC_QUANTUM_M,
  childKeys,
  deltaPosS,
  deltaS,
  floorMod,
  fromAbsS,
  normalisePos,
  parentKey,
  TILE_BASE_M,
  TILE_LEVELS,
  tileEdgeM,
  tileKeyAt,
  tilesAround,
  wrapAbsS,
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

  it('guards floorMod tiny-negative wrap & -0, normalisePos out-of-range/fractional ts0, tileEdgeM/tilesAround, and deltaS -0 (#683)', () => {
    const C = PRESETS.great;
    // Tiny negative wraps to exact 0 instead of rounding up to C (which made fromAbsS produce ts0 === tilesAround).
    expect(floorMod(-1e-5, C)).toBe(0);
    expect(Object.is(floorMod(-64, 64), 0)).toBe(true);
    const wrapped = fromAbsS(-1e-5, C);
    expect(wrapped.ts0).toBe(0);
    expect(wrapped.s).toBe(0);

    // normalisePos wraps out-of-range and fractional ts0 even when 0 <= s < 64.
    const smallC = PRESETS.small;
    const smallTiles = smallC / TILE_BASE_M;
    expect(normalisePos({ ts0: -1, s: 10, u: 0, h: 0 }, smallC)).toEqual({
      ts0: smallTiles - 1,
      s: 10,
      u: 0,
      h: 0,
    });
    expect(normalisePos({ ts0: smallTiles, s: 10, u: 0, h: 0 }, smallC)).toEqual({
      ts0: 0,
      s: 10,
      u: 0,
      h: 0,
    });
    expect(normalisePos({ ts0: 2.5, s: 10, u: 0, h: 0 }, smallC)).toEqual({
      ts0: 2,
      s: 42,
      u: 0,
      h: 0,
    });

    // deltaS / deltaPosS never return -0.
    expect(Object.is(deltaS(1000, 0, 1000), 0)).toBe(true);
    expect(
      Object.is(deltaPosS({ ts0: 1, s: 0, u: 0, h: 0 }, { ts0: 1, s: 0, u: 0, h: 0 }, smallC), 0),
    ).toBe(true);

    // tileEdgeM & tilesAround reject invalid levels and non-positive / non-finite circumferences.
    expect(() => tileEdgeM(-1)).toThrow(RangeError);
    expect(() => tileEdgeM(TILE_LEVELS)).toThrow(RangeError);
    expect(() => tileEdgeM(1.5)).toThrow(RangeError);
    expect(() => tilesAround(0, 0)).toThrow(RangeError);
    expect(() => tilesAround(0, -CIRC_QUANTUM_M)).toThrow(RangeError);
    expect(() => tilesAround(0, Number.NaN)).toThrow(RangeError);
  });

  it('rejects non-positive/non-finite circumferenceM at entry points, rejects invalid parentKey/childKeys levels, and propagates non-finite coords (#935 follow-up)', () => {
    const C = PRESETS.small;
    // Non-hot entry points reject non-positive / non-finite circumferenceM with RangeError.
    expect(() => wrapAbsS(10, 0)).toThrow(RangeError);
    expect(() => wrapAbsS(10, -C)).toThrow(RangeError);
    expect(() => wrapAbsS(10, Number.POSITIVE_INFINITY)).toThrow(RangeError);
    expect(() => wrapTs(10, 0, 0)).toThrow(RangeError);
    expect(() => fromAbsS(10, 0)).toThrow(RangeError);
    expect(() => normalisePos({ ts0: 0, s: 1, u: 0, h: 0 }, 0)).toThrow(RangeError);
    expect(() => normalisePos({ ts0: 0, s: 1, u: 0, h: 0 }, Number.NaN)).toThrow(RangeError);
    expect(() => deltaS(0, 10, 0)).toThrow(RangeError);
    expect(() => deltaPosS({ ts0: 0, s: 0, u: 0, h: 0 }, { ts0: 0, s: 1, u: 0, h: 0 }, -1)).toThrow(
      RangeError,
    );
    expect(() => tileKeyAt({ ts0: 0, s: 0, u: 0, h: 0 }, 0, 0)).toThrow(RangeError);

    // Invalid levels in parentKey / childKeys throw RangeError before overflowing TILE_LEVELS.
    expect(() => parentKey({ level: -1, ts: 0, tu: 0 })).toThrow(RangeError);
    expect(() => parentKey({ level: TILE_LEVELS - 1, ts: 0, tu: 0 })).toThrow(RangeError);
    expect(() => parentKey({ level: 1.5, ts: 0, tu: 0 })).toThrow(RangeError);
    expect(() => childKeys({ level: 0, ts: 0, tu: 0 })).toThrow(RangeError);
    expect(() => childKeys({ level: TILE_LEVELS, ts: 0, tu: 0 })).toThrow(RangeError);
    expect(() => childKeys({ level: 1.5, ts: 0, tu: 0 })).toThrow(RangeError);

    // Non-finite inputs propagate as NaN rather than silently snapping to the ring origin.
    expect(Number.isNaN(floorMod(Number.NaN, 10))).toBe(true);
    expect(Number.isNaN(floorMod(Number.POSITIVE_INFINITY, 10))).toBe(true);
    expect(Number.isNaN(wrapAbsS(Number.NaN, C))).toBe(true);
    const badAbs = fromAbsS(Number.NaN, C, Number.NaN, Number.POSITIVE_INFINITY);
    expect(Number.isNaN(badAbs.ts0)).toBe(true);
    expect(Number.isNaN(badAbs.s)).toBe(true);
    expect(Number.isNaN(badAbs.u)).toBe(true);
    expect(badAbs.h).toBe(Number.POSITIVE_INFINITY);

    const badPos = normalisePos({ ts0: Number.NaN, s: 5, u: Number.NaN, h: 1 }, C);
    expect(Number.isNaN(badPos.ts0)).toBe(true);
    expect(Number.isNaN(badPos.s)).toBe(true);
    expect(Number.isNaN(badPos.u)).toBe(true);
    expect(badPos.h).toBe(1);

    const validSNaNU = normalisePos({ ts0: 1, s: 2, u: Number.NaN, h: 0 }, C);
    expect(validSNaNU.ts0).toBe(1);
    expect(validSNaNU.s).toBe(2);
    expect(Number.isNaN(validSNaNU.u)).toBe(true);

    expect(Number.isNaN(deltaS(Number.NaN, 10, C))).toBe(true);
    expect(Number.isNaN(deltaS(10, Number.POSITIVE_INFINITY, C))).toBe(true);
    expect(
      Number.isNaN(
        deltaPosS({ ts0: Number.NaN, s: 0, u: 0, h: 0 }, { ts0: 1, s: 0, u: 0, h: 0 }, C),
      ),
    ).toBe(true);
    expect(Number.isNaN(tileKeyAt({ ts0: Number.NaN, s: 0, u: 0, h: 0 }, 0, C).ts)).toBe(true);
    expect(Number.isNaN(tileKeyAt({ ts0: 0, s: 0, u: Number.NaN, h: 0 }, 0, C).tu)).toBe(true);
  });
});
