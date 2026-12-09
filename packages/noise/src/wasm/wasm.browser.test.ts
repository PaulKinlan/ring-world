// Browser verification: synchronous WebAssembly compilation of both <= 4,096 B modules on
// Chromium's main thread and bit-for-bit parity with the TypeScript reference.
import { measureBudget } from '@arcward/perfkit';
import { describe, expect, it } from 'vitest';
import { fbm2, type Octaves, ridged2 } from '../fractal.ts';
import {
  fbm2Batch,
  fbm2Tile,
  fbm2Wasm,
  getNoiseFractalWasmBytes,
  getNoiseTileWasmBytes,
  ridged2Batch,
  ridged2Tile,
  ridged2Wasm,
} from './runtime.ts';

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

const SEED = 0x2468_ace0;
const O_RING: Octaves = {
  octaves: 8,
  lacunarity: 2,
  gain: 0.5,
  firstPeriodX: 4096,
  firstPeriodY: 0,
};

describe('noise WebAssembly modules (chromium)', () => {
  it('compile synchronously on the browser main thread within the 4096-byte spec cap', () => {
    for (const bytes of [getNoiseFractalWasmBytes(), getNoiseTileWasmBytes()]) {
      expect(bytes.byteLength).toBeLessThanOrEqual(4096);
      expect(new WebAssembly.Module(bytes)).toBeInstanceOf(WebAssembly.Module);
    }
  });

  it('match TypeScript fbm2 and ridged2 bit-for-bit across scalar, 65x65 tile, and batch calls', () => {
    const x0 = 4095.5;
    const y0 = -32.25;
    const dx = 1 / 64;
    const dy = 1 / 64;
    const fbmOut = fbm2Tile(SEED, x0, y0, dx, dy, 65, 65, O_RING);
    const ridOut = ridged2Tile(SEED, x0, y0, dx, dy, 65, 65, O_RING);

    for (let iy = 0; iy < 65; iy++) {
      const y = y0 + iy * dy;
      for (let ix = 0; ix < 65; ix++) {
        const x = x0 + ix * dx;
        const idx = iy * 65 + ix;
        expect(sameBits(fbmOut[idx] as number, fbm2(SEED, x, y, O_RING))).toBe(true);
        expect(sameBits(ridOut[idx] as number, ridged2(SEED, x, y, O_RING))).toBe(true);
      }
    }

    const xs = Float64Array.from({ length: 256 }, (_, i) => (i - 128) * 0.37);
    const ys = Float64Array.from({ length: 256 }, (_, i) => (i - 64) * 0.53);
    xs[5] = Number.NaN;
    ys[6] = Number.POSITIVE_INFINITY;
    const bFbm = fbm2Batch(SEED, xs, ys, O_RING);
    const bRid = ridged2Batch(SEED, xs, ys, O_RING);
    for (let i = 0; i < xs.length; i++) {
      const x = xs[i] as number;
      const y = ys[i] as number;
      expect(sameBits(bFbm[i] as number, fbm2(SEED, x, y, O_RING))).toBe(true);
      expect(sameBits(bRid[i] as number, ridged2(SEED, x, y, O_RING))).toBe(true);
      if (i < 16) {
        expect(sameBits(fbm2Wasm(SEED, x, y, O_RING), fbm2(SEED, x, y, O_RING))).toBe(true);
        expect(sameBits(ridged2Wasm(SEED, x, y, O_RING), ridged2(SEED, x, y, O_RING))).toBe(true);
      }
    }
  });

  it('fills 65x65 tiles within budget in Chromium', async () => {
    const tiles = 16;
    const out = new Float64Array(65 * 65);
    const m = await measureBudget(
      () => {
        for (let t = 0; t < tiles; t++) {
          fbm2Tile(SEED, 4095.5, -32.25, 1 / 64, 1 / 64, 65, 65, O_RING, out);
        }
      },
      { warmups: 2, rounds: 5, pauseMs: 10 },
    );
    const perTileMs = m.normalisedMs / tiles;
    console.log(
      `chromium noise-wasm fbm2Tile 65x65: ${perTileMs.toFixed(3)} ms/tile normalised (best ${(m.ms / tiles).toFixed(3)} ms, factor ${m.runnerFactor.toFixed(2)})`,
    );
    // Real budget: 0.25 ms per 65x65 8-octave tile (10x CI threshold: 2.5 ms/tile, AGENTS.md rule 9).
    expect(perTileMs).toBeLessThan(2.5);
  });
});
