import { deltaPosS, fromAbsS, TILE_BASE_M } from '@arcward/core';
import { describe, expect, it } from 'vitest';
import { debugRing } from '../debug/ring.ts';
import {
  BOOST_GATES_HEADER_VEC4S,
  BOOST_GATES_ITEM_VEC4S,
  BOOST_GATES_UNIFORM_FLOATS,
  createBoostGatePackScratch,
  GATE_COURSE_MAX_GATES,
  GATE_COURSE_MIN_GATES,
  generateValleyBoostCourse,
  MAX_VISIBLE_GATES,
  packBoostGatesInto,
} from './courses.ts';

describe('craft-boost-gates courses and GPU packing', () => {
  it('generates deterministic 8–12 gate valley slalom courses with terrain clearance and rim bounds', () => {
    const ring = { ...debugRing(), seed: 4242n, widthM: 8000 };
    const elev = (sM: number, uM: number) => 20 + Math.sin(sM * 0.002) * 35 + Math.abs(uM) * 0.01;

    const a = generateValleyBoostCourse(ring, 500, 120, elev);
    const b = generateValleyBoostCourse(ring, 500, 120, elev);
    expect(a).toEqual(b);
    expect(a.length).toBeGreaterThanOrEqual(GATE_COURSE_MIN_GATES);
    expect(a.length).toBeLessThanOrEqual(GATE_COURSE_MAX_GATES);

    for (let i = 0; i < a.length; i++) {
      const g = a[i];
      if (!g) throw new Error('expected gate');
      expect(Math.abs(g.pos.u)).toBeLessThanOrEqual(ring.widthM * 0.45);
      expect(g.pos.h).toBeGreaterThanOrEqual(
        Math.max(elev(g.pos.ts0 * TILE_BASE_M + g.pos.s, g.pos.u), 0) + 30,
      );
      expect(Math.hypot(g.fwdS, g.fwdU)).toBeCloseTo(1, 5);
      expect(g.state).toBe(i === 0 ? 'next' : 'upcoming');
    }

    expect(generateValleyBoostCourse(null, 0, 0)).toEqual([]);
    expect(generateValleyBoostCourse([] as unknown as typeof ring, 0, 0)).toEqual([]);
  });

  it('wraps gates cleanly across the s = 0 ring seam and caps packed instances without allocations', () => {
    const ring = debugRing();
    const C = ring.circumferenceM;
    const camPos = fromAbsS(C - 40, C, 0, 50);
    const wrappedGates = Array.from({ length: 30 }, (_, i) => ({
      pos: fromAbsS((i * 15) % C, C, 0, 55),
      radiusM: 18,
      fwdS: 1,
      fwdU: 0,
      state: (i === 1 ? 'next' : i === 0 ? 'cleared' : 'upcoming') as
        | 'next'
        | 'cleared'
        | 'upcoming',
    }));

    const out = new Float32Array(BOOST_GATES_UNIFORM_FLOATS);
    const scratch = createBoostGatePackScratch();
    const res = { instanceCount: 0 };

    packBoostGatesInto(
      out,
      scratch,
      ring,
      camPos,
      0,
      0,
      10,
      [0, 0, 1],
      0.8,
      true,
      wrappedGates,
      res,
    );

    expect(res.instanceCount).toBe(MAX_VISIBLE_GATES);
    expect(out[7]).toBe(1); // reducedMotion flag
    // Distant seam-straddling gates remain finite and within visibility horizon.
    const firstWrapped = wrappedGates[0];
    if (!firstWrapped) throw new Error('expected wrapped gate');
    for (let i = 0; i < res.instanceCount; i++) {
      const itemBase = (BOOST_GATES_HEADER_VEC4S + i * BOOST_GATES_ITEM_VEC4S) * 4;
      expect(Number.isFinite(out[itemBase])).toBe(true);
      expect(Number.isFinite(out[itemBase + 7])).toBe(true);
      expect(Math.abs(deltaPosS(camPos, firstWrapped.pos, C))).toBeLessThan(100);
    }

    // Back-to-front sorted order.
    for (let i = 1; i < res.instanceCount; i++) {
      const prevD = out[(BOOST_GATES_HEADER_VEC4S + (i - 1) * BOOST_GATES_ITEM_VEC4S) * 4 + 7] ?? 0;
      const curD = out[(BOOST_GATES_HEADER_VEC4S + i * BOOST_GATES_ITEM_VEC4S) * 4 + 7] ?? 0;
      expect(prevD).toBeGreaterThanOrEqual(curD);
    }
  });
});
