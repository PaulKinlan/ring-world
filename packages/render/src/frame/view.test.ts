import {
  CIRC_QUANTUM_M,
  deltaPosS,
  emptyInputState,
  emptyViewState,
  LOOK_RAD_PER_PX,
  LOOK_PITCH_LIMIT_RAD as PITCH_LIMIT_RAD,
  TILE_BASE_M,
  type ViewState,
} from '@arcward/core';
import { describe, expect, it } from 'vitest';
import {
  deltaAlong,
  emptyOrigin,
  interpolateView,
  REBASE_M,
  ringFraction,
  tickAlpha,
  updateOrigin,
} from './view.ts';

// A great ring: about 9.6e11 m, a whole number of CIRC_QUANTUM_M.
const GREAT = Math.round(9.6e11 / CIRC_QUANTUM_M) * CIRC_QUANTUM_M;
const TILES = GREAT / TILE_BASE_M;

function snap(p: Partial<ViewState>): ViewState {
  return { ...emptyViewState(), ...p };
}

describe('deltaAlong', () => {
  it('matches core deltaPosS, including across s = 0 on a great ring', () => {
    const cases: [number, number, number, number][] = [
      [0, 1, 0, 5],
      [TILES - 1, 63, 0, 1],
      [0, 1, TILES - 1, 63],
      [12345678, 3.25, 12345679, 0.5],
      [0, 0, TILES / 2, 0],
    ];
    for (const [a0, as, b0, bs] of cases) {
      const want = deltaPosS({ ts0: a0, s: as, u: 0, h: 0 }, { ts0: b0, s: bs, u: 0, h: 0 }, GREAT);
      expect(deltaAlong(a0, as, b0, bs, GREAT)).toBe(want);
    }
    expect(deltaAlong(TILES - 1, 63, 0, 1, GREAT)).toBeCloseTo(2, 9);
  });

  it('handles extreme tile/offset spans and tiny circumference without NaN (#2043)', () => {
    const dExtremeTs = deltaAlong(-1e308, 0, 1e308, 0, GREAT);
    expect(Number.isFinite(dExtremeTs)).toBe(true);
    expect(Math.abs(dExtremeTs)).toBeLessThanOrEqual(GREAT / 2);

    const dExtremeS = deltaAlong(0, -1e308, 0, 1e308, GREAT);
    expect(Number.isFinite(dExtremeS)).toBe(true);
    expect(Math.abs(dExtremeS)).toBeLessThanOrEqual(GREAT / 2);

    // Subnormal circumference where circumferenceM / TILE_BASE_M underflows to 0.
    expect(deltaAlong(0, 0, 1, 0, 1e-320)).toBe(0);
  });
});

describe('interpolateView', () => {
  const input = emptyInputState();
  it('moves smoothly across s = 0', () => {
    const s = snap({ prevTs0: TILES - 1, prevS: 62, ts0: 0, s: 2 });
    const out = emptyViewState();
    interpolateView(s, input, false, 0, GREAT, out);
    expect([out.ts0, out.s]).toEqual([TILES - 1, 62]);
    interpolateView(s, input, false, 0.5, GREAT, out);
    expect(out.ts0).toBe(0);
    expect(out.s).toBeCloseTo(0, 9);
    interpolateView(s, input, false, 1, GREAT, out);
    expect(out.ts0).toBe(0);
    expect(out.s).toBeCloseTo(2, 9);
  });

  it('applies only look the sim has not consumed, and clamps pitch', () => {
    const s = snap({ yaw: 1, pitch: 0, lookConsumedX: 100, lookConsumedY: 50 });
    const inp = { ...emptyInputState(), lookAccumX: 140, lookAccumY: 50 };
    const out = emptyViewState();
    interpolateView(s, inp, true, 1, GREAT, out);
    expect(out.yaw).toBeCloseTo(1 + 40 * LOOK_RAD_PER_PX, 12);
    expect(out.pitch).toBe(0);
    interpolateView(s, inp, false, 1, GREAT, out);
    expect(out.yaw).toBe(1);
    inp.lookAccumY = 50 - 1e6; // mouse far up
    interpolateView(s, inp, true, 1, GREAT, out);
    expect(out.pitch).toBe(PITCH_LIMIT_RAD);
  });

  it('writes into the object it is given', () => {
    const s = snap({ prevTs0: 5, prevS: 1, ts0: 5, s: 3 });
    const out = emptyViewState();
    expect(interpolateView(s, input, false, 0.5, GREAT, out)).toBe(out);
    expect(out.s).toBe(2);
  });

  it('guards non-finite alpha, fovRad, yaw, pitch, and look deltas', () => {
    const s = snap({
      prevTs0: 5,
      prevS: 1,
      ts0: 5,
      s: 3,
      fovRad: Number.POSITIVE_INFINITY,
      yaw: Number.NaN,
      pitch: Number.NaN,
    });
    const badInput = {
      ...emptyInputState(),
      lookAccumX: Number.NaN,
      lookAccumY: Number.POSITIVE_INFINITY,
    };
    const out = emptyViewState();
    interpolateView(s, badInput, true, Number.NaN, GREAT, out);
    expect(out.s).toBe(1);
    expect(out.fovRad).toBe(1.2);
    expect(out.yaw).toBe(0);
    expect(out.pitch).toBe(0);

    const wide = snap({ fovRad: Math.PI });
    interpolateView(wide, input, false, 1, GREAT, out);
    expect(out.fovRad).toBe(1.2);
  });

  it('guards non-positive or non-finite circumferenceM and positions without NaN (#884)', () => {
    const s = snap({ prevTs0: 5, prevS: 1, ts0: 5, s: 3, u: 2, h: 4 });
    const out = emptyViewState();
    for (const badCirc of [0, -100, Number.NaN]) {
      expect(deltaAlong(0, 1, 2, 3, badCirc)).toBe(0);
      expect(ringFraction(10, 5, badCirc)).toBe(0);
      interpolateView(s, input, false, 0.5, badCirc, out);
      expect(Number.isFinite(out.ts0)).toBe(true);
      expect(Number.isFinite(out.s)).toBe(true);
      expect(Number.isFinite(out.u)).toBe(true);
      expect(Number.isFinite(out.h)).toBe(true);
    }

    const nanSnap = snap({
      prevTs0: Number.NaN,
      prevS: 1,
      ts0: 2,
      s: 3,
      prevU: Number.NaN,
      u: 5,
      h: Number.POSITIVE_INFINITY,
    });
    interpolateView(nanSnap, input, false, 0.5, GREAT, out);
    expect([
      Number.isFinite(out.ts0),
      Number.isFinite(out.s),
      Number.isFinite(out.u),
      Number.isFinite(out.h),
    ]).toEqual([true, true, true, true]);

    // Opposing finite extremes must not overflow `(cur - prev) * alpha` to Infinity * 0 = NaN (#736).
    const extremeSnap = snap({ prevU: -1e308, u: 1e308, prevH: -1e308, h: 1e308 });
    for (const alpha of [0, 0.5, 1]) {
      interpolateView(extremeSnap, input, false, alpha, GREAT, out);
      expect(Number.isFinite(out.u)).toBe(true);
      expect(Number.isFinite(out.h)).toBe(true);
    }
    interpolateView(extremeSnap, input, false, 0, GREAT, out);
    expect(out.u).toBe(-1e308);
    expect(out.h).toBe(-1e308);
    interpolateView(extremeSnap, input, false, 1, GREAT, out);
    expect(out.u).toBe(1e308);
    expect(out.h).toBe(1e308);
  });

  it('avoids 1-ULP drift on stationary u/h and guards overflowing yaw (#2043)', () => {
    const stationary = snap({ prevU: 0.3, u: 0.3, prevH: 0.7, h: 0.7, yaw: 1e308 });
    const out = emptyViewState();
    for (const alpha of [0.1, 0.3, 0.5, 0.7, 0.9]) {
      interpolateView(stationary, input, false, alpha, GREAT, out);
      expect(out.u).toBe(0.3);
      expect(out.h).toBe(0.7);
    }
    const hugeLook = { ...emptyInputState(), lookAccumX: 1e308, lookAccumY: 0 };
    const overflowYaw = snap({ yaw: 1e308, lookConsumedX: -1e308 });
    interpolateView(overflowYaw, hugeLook, true, 0.5, GREAT, out);
    expect(Number.isFinite(out.yaw)).toBe(true);
    expect(out.yaw).toBeGreaterThanOrEqual(0);
  });
});

describe('tickAlpha', () => {
  it('clamps to 0..1 and returns 0 for non-finite inputs or non-positive tickMs', () => {
    expect(tickAlpha(100, 100)).toBe(0);
    expect(tickAlpha(100 + 1000 / 120, 100)).toBeCloseTo(0.5, 9);
    expect(tickAlpha(1e9, 100)).toBe(1);
    expect(tickAlpha(0, 100)).toBe(0);
    expect(tickAlpha(Number.NaN, 100)).toBe(0);
    expect(tickAlpha(100, Number.NaN)).toBe(0);
    expect(tickAlpha(100, 90, 0)).toBe(0);
    expect(tickAlpha(100, 90, -16)).toBe(0);
    expect(tickAlpha(100, 90, Number.NaN)).toBe(0);
  });
});

describe('updateOrigin', () => {
  it(`rebases only beyond ${REBASE_M} m, across s = 0 too`, () => {
    const o = emptyOrigin();
    o.ts0 = TILES - 1;
    o.s = 0;
    const to = new Float64Array(3);
    const cam = snap({ ts0: TILES - 1, s: 63, u: 10, h: 2 });
    expect(updateOrigin(o, cam, GREAT, to)).toBe(false);
    expect([...to]).toEqual([63, 10, 2]);
    // 1,001 m further on, past s = 0.
    cam.ts0 = 15;
    cam.s = 0;
    expect(deltaAlong(o.ts0, o.s, cam.ts0, cam.s, GREAT)).toBe(1024);
    expect(updateOrigin(o, cam, GREAT, to)).toBe(true);
    expect([o.ts0, o.s, o.u, o.h, o.epoch]).toEqual([15, 0, 10, 2, 1]);
    expect([...to]).toEqual([0, 0, 0]);
  });

  it('ignores non-finite camera positions or non-positive circumference without corrupting origin', () => {
    const o = emptyOrigin();
    o.ts0 = 7;
    o.s = 12;
    const to = new Float64Array([9, 9, 9]);
    expect(updateOrigin(o, snap({ ts0: Number.NaN, s: 0, u: 0, h: 0 }), GREAT, to)).toBe(false);
    expect([...to]).toEqual([0, 0, 0]);
    expect([o.ts0, o.s, o.epoch]).toEqual([7, 12, 0]);
    expect(updateOrigin(o, snap({ ts0: 100, s: 0, u: 0, h: 0 }), 0, to)).toBe(false);
    expect([...to]).toEqual([0, 0, 0]);
    expect([o.ts0, o.s, o.epoch]).toEqual([7, 12, 0]);

    // A previously corrupted non-finite origin recovers by rebasing cleanly onto a finite camera.
    o.u = Number.NaN;
    const finiteCam = snap({ ts0: 10, s: 4, u: 25, h: 12 });
    expect(updateOrigin(o, finiteCam, GREAT, to)).toBe(true);
    expect([o.ts0, o.s, o.u, o.h]).toEqual([10, 4, 25, 12]);
    expect([...to]).toEqual([0, 0, 0]);

    // Corrupted ts0/s/epoch also forces rebase rather than returning ds=0 (#2043).
    o.ts0 = Number.NaN;
    o.s = Number.POSITIVE_INFINITY;
    o.epoch = Number.NaN;
    expect(updateOrigin(o, finiteCam, GREAT, to)).toBe(true);
    expect([o.ts0, o.s, o.u, o.h, o.epoch]).toEqual([10, 4, 25, 12, 1]);
    expect([...to]).toEqual([0, 0, 0]);
  });
});

describe('ringFraction', () => {
  it('is exact near the seam of a great ring', () => {
    expect(ringFraction(0, 0, GREAT)).toBe(0);
    expect(ringFraction(TILES / 2, 0, GREAT)).toBe(0.5);
    const f = ringFraction(TILES - 1, 63.999, GREAT);
    expect(f).toBeLessThan(1);
    // 1 mm short of the seam: within a float64 step (1.1e-16) of the true fraction.
    expect(Math.abs(1 - f - 0.001 / GREAT)).toBeLessThan(2.3e-16);
  });

  it('stays finite in [0, 1) for extreme tile indices and tiny negative offsets (#2043)', () => {
    const fExtreme = ringFraction(1e308, 12.5, GREAT);
    expect(Number.isFinite(fExtreme)).toBe(true);
    expect(fExtreme).toBeGreaterThanOrEqual(0);
    expect(fExtreme).toBeLessThan(1);

    // IEEE 754: (-1e-20) - Math.floor(-1e-20) === 1.0 unless clamped into [0, 1).
    const fNegTiny = ringFraction(0, -1e-20, 1);
    expect(fNegTiny).toBeGreaterThanOrEqual(0);
    expect(fNegTiny).toBeLessThan(1);
  });
});
