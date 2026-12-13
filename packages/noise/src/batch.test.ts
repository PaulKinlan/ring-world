// Bit-for-bit IEEE-754 (0-ULP) parity, validation, overlap safety, and CPU budget tests
// for `@arcward/noise` pure-TS batch & tile evaluators (`src/batch.ts`).
import { measureBudget } from '@arcward/perfkit';
import { Pcg32 } from '@arcward/rng';
import { describe, expect, it } from 'vitest';
import {
  fbm2,
  fbm2Batch,
  fbm2Tile,
  type Octaves,
  ridged2,
  ridged2Batch,
  ridged2Tile,
  warp2,
  warp2Batch,
  warp2Tile,
} from './index.ts';

const f64View = new Float64Array(1);
const u64View = new BigUint64Array(f64View.buffer);

function sameBits(a: number, b: number): boolean {
  if (Number.isNaN(a) && Number.isNaN(b)) return true;
  f64View[0] = a;
  const ba = u64View[0];
  f64View[0] = b;
  const bb = u64View[0];
  return ba === bb;
}

const O_TORUS: Octaves = {
  octaves: 8,
  lacunarity: 2,
  gain: 0.5,
  firstPeriodX: 13,
  firstPeriodY: 5,
};
const O_RING: Octaves = {
  octaves: 8,
  lacunarity: 2,
  gain: 0.5,
  firstPeriodX: 4096,
  firstPeriodY: 0,
};
const O_NOWRAP: Octaves = {
  octaves: 6,
  lacunarity: 2,
  gain: 0.625,
  firstPeriodX: 0,
  firstPeriodY: 0,
};

describe('@arcward/noise batch & tile pure-TS evaluators (0-ULP)', () => {
  it('matches scalar fbm2, ridged2, and warp2 bit-for-bit across ring, torus, nowrap, partial octaves, and huge coords', () => {
    const rng = new Pcg32(0x1357_9bdfn);
    const seed = 0x4242_1337;
    const n = 256;
    const xs = new Float64Array(n);
    const ys = new Float64Array(n);
    for (let i = 0; i < n; i++) {
      xs[i] = rng.range(-5000, 5000) + (i === 0 ? 0 : 0);
      ys[i] = rng.range(-500, 500);
    }
    xs[1] = -0;
    ys[1] = -0;
    xs[2] = 2 ** 30 + 0.125;
    ys[2] = -(2 ** 20) + 0.5;

    for (const o of [O_RING, O_TORUS, O_NOWRAP]) {
      const fBatch = fbm2Batch(seed, xs, ys, o);
      const rBatch = ridged2Batch(seed, xs, ys, o);
      const fPart = fbm2Batch(seed, xs, ys, o, undefined, 2, o.octaves);
      const rPart = ridged2Batch(seed, xs, ys, o, undefined, 1, o.octaves - 1);
      const wOut = new Float64Array(n);
      const wxOut = new Float64Array(n);
      const wyOut = new Float64Array(n);
      warp2Batch(seed, xs, ys, o, 0.75, wOut, wxOut, wyOut);
      const refWarp = new Float64Array(3);

      for (let i = 0; i < n; i++) {
        const x = xs[i] as number;
        const y = ys[i] as number;
        expect(sameBits(fBatch[i] as number, fbm2(seed, x, y, o))).toBe(true);
        expect(sameBits(rBatch[i] as number, ridged2(seed, x, y, o))).toBe(true);
        expect(sameBits(fPart[i] as number, fbm2(seed, x, y, o, 2, o.octaves))).toBe(true);
        expect(sameBits(rPart[i] as number, ridged2(seed, x, y, o, 1, o.octaves - 1))).toBe(true);
        warp2(seed, x, y, o, 0.75, refWarp);
        expect(sameBits(wOut[i] as number, refWarp[0] as number)).toBe(true);
        expect(sameBits(wxOut[i] as number, refWarp[1] as number)).toBe(true);
        expect(sameBits(wyOut[i] as number, refWarp[2] as number)).toBe(true);
      }
    }

    // Tile parity including partial octave ranges and warp2Tile.
    const fTile = fbm2Tile(seed, -3.1, 4.7, 0.19, 0.13, 19, 13, O_TORUS, undefined, 2, 6);
    const rTile = ridged2Tile(seed, -3.1, 4.7, 0.19, 0.13, 19, 13, O_RING);
    const wTile = new Float64Array(9 * 7);
    const wxTile = new Float64Array(9 * 7);
    const wyTile = new Float64Array(9 * 7);
    warp2Tile(seed, 1.25, -2.5, 0.25, 0.25, 9, 7, O_TORUS, 0.5, wTile, wxTile, wyTile);
    const refWarp = new Float64Array(3);

    for (let iy = 0; iy < 13; iy++) {
      for (let ix = 0; ix < 19; ix++) {
        const idx = iy * 19 + ix;
        const x = -3.1 + ix * 0.19;
        const y = 4.7 + iy * 0.13;
        expect(sameBits(fTile[idx] as number, fbm2(seed, x, y, O_TORUS, 2, 6))).toBe(true);
        expect(sameBits(rTile[idx] as number, ridged2(seed, x, y, O_RING))).toBe(true);
        if (ix < 9 && iy < 7) {
          const wIdx = iy * 9 + ix;
          const wx = 1.25 + ix * 0.25;
          const wy = -2.5 + iy * 0.25;
          warp2(seed, wx, wy, O_TORUS, 0.5, refWarp);
          expect(sameBits(wTile[wIdx] as number, refWarp[0] as number)).toBe(true);
          expect(sameBits(wxTile[wIdx] as number, refWarp[1] as number)).toBe(true);
          expect(sameBits(wyTile[wIdx] as number, refWarp[2] as number)).toBe(true);
        }
      }
    }
  });

  it('guards aliasing buffers, empty inputs, and invalid dimensions cleanly', () => {
    const seed = 99;
    const shared = new Float64Array([0.1, 0.2, 0.3, 0.4, 0.5, 0.6]);
    const xs = shared.subarray(0, 4);
    const ys = shared.subarray(1, 5);
    const outAlias = shared.subarray(2, 6);
    const expected = fbm2Batch(seed, new Float64Array(xs), new Float64Array(ys), O_RING);
    fbm2Batch(seed, xs, ys, O_RING, outAlias);
    for (let i = 0; i < 4; i++) {
      expect(sameBits(outAlias[i] as number, expected[i] as number)).toBe(true);
    }

    expect(fbm2Tile(seed, 0, 0, 1, 1, 0, 5, O_RING).length).toBe(0);
    expect(() => fbm2Tile(seed, 0, 0, 1, 1, -1, 4, O_RING)).toThrow(RangeError);
    expect(() => fbm2Tile(seed, 0, 0, 1, 1, 1e9, 1e9, O_RING)).toThrow(RangeError);
    expect(() =>
      fbm2Tile(seed, 0, 0, 1, 1, 2, 2, O_RING, [0, 0, 0, 0] as unknown as Float64Array),
    ).toThrow(RangeError);
    expect(() => warp2Batch(seed, xs, xs, O_RING, Number.NaN)).toThrow(RangeError);
  });

  it('fills 65x65 fbm2Tile within CI budget via measureBudget', async () => {
    const out = new Float64Array(65 * 65);
    const m = await measureBudget(
      () => {
        fbm2Tile(0x1234_5678, 4095.5, -32.25, 1 / 64, 1 / 64, 65, 65, O_RING, out);
      },
      { warmups: 2, rounds: 10 },
    );
    expect(m.normalisedMs).toBeLessThan(15);
  });
});
