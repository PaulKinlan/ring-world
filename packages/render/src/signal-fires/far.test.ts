// Node tests for the far-fire maths of `render-signal-fires` (#4925, design 52).
import { CIRC_QUANTUM_M, type RingPos, type RingSpec, TILE_BASE_M } from '@arcward/core';
import { describe, expect, it } from 'vitest';
import { debugRing } from '../debug/ring.ts';
import { intersectRing, makeSkyCameraSetup } from '../sky/geometry.ts';
import { farFireRelPosInto, packFarFiresInto, splitSignalFires } from './far.ts';
import {
  SIGNAL_FIRES_FAR_FLOATS,
  SIGNAL_FIRES_MAX_FAR,
  SIGNAL_FIRES_MAX_NEAR,
  SIGNAL_FIRES_NEAR_MAX_DISTANCE_M,
  SIGNAL_FIRES_PEAK_EXPOSED_LUMINANCE,
  type SignalFireRenderInput,
} from './types.ts';

function at(ring: RingSpec, sNorm: number, u = 0, h = 0): RingPos {
  const absS = sNorm * ring.circumferenceM;
  const ts0 = Math.floor(absS / TILE_BASE_M);
  return { ts0, s: absS - ts0 * TILE_BASE_M, u, h };
}

const GREAT = debugRing(Math.round((2 * Math.PI * 1.5e11) / CIRC_QUANTUM_M) * CIRC_QUANTUM_M);
const PIXEL = 1.15 / 1440; // radians per pixel at 1440p

describe('a far fire lands on the right spot of the arch', () => {
  for (const [name, baseRing] of [
    ['orbital ring', debugRing()],
    ['great ring', { ...GREAT, widthM: 1.6e9 }],
  ] as const) {
    for (const sNorm of [0.02, 0.25, 0.5, 0.8]) {
      it(`${name}, ${sNorm} of the way round: the sky's own ring intersection agrees`, () => {
        const ring = baseRing as RingSpec;
        const cam = at(ring, 0.1, ring.widthM * 0.1, 2);
        const fireU = -ring.widthM * 0.3;
        const fire = at(ring, 0.1 + sNorm, fireU, 0);
        const rel = new Float64Array(3);
        expect(farFireRelPosInto(ring, cam, fire, rel)).toBe(true);
        const len = Math.hypot(rel[0] ?? 0, rel[1] ?? 0, rel[2] ?? 0);
        const setup = makeSkyCameraSetup(ring, cam.ts0, cam.s, cam.u, cam.h);
        const hit = intersectRing(
          setup,
          (rel[0] ?? 0) / len,
          (rel[1] ?? 0) / len,
          (rel[2] ?? 0) / len,
        );
        expect(hit).not.toBeNull();
        expect(hit?.side).toBe('inner');
        expect(hit?.sNorm).toBeCloseTo((0.1 + sNorm) % 1, 6);
        expect(hit?.uNorm).toBeCloseTo(fireU / (ring.widthM / 2), 6);
        expect((hit?.distanceM ?? 0) / len).toBeCloseTo(1, 6);
      });
    }
  }

  it('refuses positions that are not finite', () => {
    const ring = debugRing();
    const out = new Float64Array(3);
    expect(farFireRelPosInto(ring, at(ring, 0), { ts0: 0, s: Number.NaN, u: 0, h: 0 }, out)).toBe(
      false,
    );
  });
});

describe('clustering before upload', () => {
  const ring = debugRing();
  const cam = at(ring, 0, 0, 2);
  const out = new Float32Array(SIGNAL_FIRES_MAX_FAR * SIGNAL_FIRES_FAR_FLOATS);

  it('merges fires within one arch pixel into one brighter point', () => {
    const a = at(ring, 0.25, 100);
    const b = { ...a, s: a.s + 10 > TILE_BASE_M ? a.s - 10 : a.s + 10 };
    const one = packFarFiresInto(out, ring, cam, PIXEL, [{ pos: a }]);
    expect(one).toBe(1);
    const single = out[3] ?? 0;
    const two = packFarFiresInto(out, ring, cam, PIXEL, [{ pos: a }, { pos: b }]);
    expect(two).toBe(1);
    expect(out[3]).toBeGreaterThan(single);
    expect(out[3]).toBeLessThanOrEqual(1);
  });

  it('keeps fires that are pixels apart as separate points', () => {
    const fires = [{ pos: at(ring, 0.25, 0) }, { pos: at(ring, 0.26, 0) }];
    expect(packFarFiresInto(out, ring, cam, PIXEL, fires)).toBe(2);
  });

  it('writes each point relative to the anchor so float32 keeps its place', () => {
    const fire = at(ring, 0.75, -3_000, 40);
    expect(packFarFiresInto(out, ring, cam, PIXEL, [{ pos: fire, strength: 1 }])).toBe(1);
    // Three quarters round is a quarter round the other way: the short way is negative.
    expect(out[0]).toBeCloseTo(-0.25 * ring.circumferenceM, -1);
    expect(out[1]).toBe(-3_000);
    expect(out[2]).toBe(40);
  });

  it('a ring of 2,000 fires becomes at most the buffer, and never brighter than 1', () => {
    const fires: SignalFireRenderInput[] = [];
    for (let i = 0; i < 2_000; i++) fires.push({ pos: at(ring, (i + 0.5) / 2_000, (i % 7) * 900) });
    const n = packFarFiresInto(out, ring, cam, PIXEL, fires);
    expect(n).toBeGreaterThan(500);
    expect(n).toBeLessThanOrEqual(SIGNAL_FIRES_MAX_FAR);
    for (let i = 0; i < n; i++) expect(out[i * 4 + 3]).toBeLessThanOrEqual(1);
  });

  it('ignores bad entries and empty lists', () => {
    expect(packFarFiresInto(out, ring, cam, PIXEL, [])).toBe(0);
    expect(
      packFarFiresInto(out, ring, cam, PIXEL, [
        null as never,
        { pos: { ts0: 0, s: Number.NaN, u: 0, h: 0 } },
        { pos: at(ring, 0.5), strength: 0 },
      ]),
    ).toBe(0);
  });
});

describe('near and far', () => {
  it('the nearest four within reach are near; everything else is far', () => {
    const ring = debugRing();
    const cam = at(ring, 0.5, 0, 2);
    const mk = (dM: number): SignalFireRenderInput => {
      const p = at(ring, 0.5);
      return { pos: { ...p, u: dM } };
    };
    const fires = [mk(900), mk(100), mk(5_000), mk(300), mk(200), mk(50), mk(1_100)];
    const { near, far } = splitSignalFires(ring, cam, fires);
    expect(SIGNAL_FIRES_MAX_NEAR).toBe(4);
    expect(near.map((f) => f.pos.u)).toEqual([50, 100, 200, 300]);
    expect(far.map((f) => f.pos.u).sort((a, b) => a - b)).toEqual([900, 1_100, 5_000]);
    expect(SIGNAL_FIRES_NEAR_MAX_DISTANCE_M).toBeLessThanOrEqual(1_200);
  });
});

describe('HDR (design 42)', () => {
  it('a fire on the arch peaks just under the highlight threshold of one stop over white', () => {
    expect(Math.log2(SIGNAL_FIRES_PEAK_EXPOSED_LUMINANCE)).toBeLessThan(1);
    expect(Math.log2(SIGNAL_FIRES_PEAK_EXPOSED_LUMINANCE)).toBeGreaterThan(0.7);
  });
});
