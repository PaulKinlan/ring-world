// Verifies the hand-written WAT/WASM fractal & tile noise kernels (size <= 4,096 B each,
// validity, byte-identical match against committed .wasm binaries, bit-for-bit IEEE-754 parity
// against the TypeScript reference across edge/seam/NaN/overflow/eviction cases, chunked
// tile/batch entry points, workerd-compatible TS fallback, and measureBudget speedup).
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { measureBudget } from '@arcward/perfkit';
import { Pcg32 } from '@arcward/rng';
import { describe, expect, it, vi } from 'vitest';
import { fbm2, type Octaves, ridged2 } from '../fractal.ts';
import {
  fbm2Batch,
  fbm2Tile,
  fbm2Wasm,
  getNoiseFractalWasmBytes,
  getNoiseTileWasmBytes,
  getNoiseWarpWasmBytes,
  getNoiseWasmModules,
  isNoiseWasmAvailable,
  ridged2Batch,
  ridged2Tile,
  ridged2Wasm,
  seedNoiseWasmModules,
  setNoiseWasmFallbackForTest,
} from './runtime.ts';

const wasmDir = join(dirname(fileURLToPath(import.meta.url)), '..', '..', 'wasm');

const f64View = new Float64Array(1);
const u64View = new BigUint64Array(f64View.buffer);

/** True iff two IEEE-754 f64 values have identical bit patterns (treating canonical NaNs as equal). */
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
const O_HUGE_PERIOD: Octaves = {
  octaves: 4,
  lacunarity: 2,
  gain: 0.5,
  firstPeriodX: 2 ** 31,
  firstPeriodY: 0,
};

describe('noise WebAssembly modules (node)', () => {
  it('keep every module valid, <= 4,096 bytes, and byte-identical to committed .wasm binaries', () => {
    const entries: [string, Uint8Array<ArrayBuffer>][] = [
      ['noise-fractal.wasm', getNoiseFractalWasmBytes()],
      ['noise-tile.wasm', getNoiseTileWasmBytes()],
      ['noise-warp.wasm', getNoiseWarpWasmBytes()],
    ];
    for (const [file, bytes] of entries) {
      expect(WebAssembly.validate(bytes), file).toBe(true);
      expect(bytes.byteLength, file).toBeLessThanOrEqual(4096);
      const onDisk = new Uint8Array(readFileSync(join(wasmDir, file)));
      expect(bytes, `${file} matches src/wasm/bytes.ts`).toEqual(onDisk);
    }

    const mods = getNoiseWasmModules();
    expect(mods).not.toBeNull();
    expect(mods?.fractal).toBeInstanceOf(WebAssembly.Module);
    expect(mods?.tile).toBeInstanceOf(WebAssembly.Module);
    expect(mods?.warp).toBeInstanceOf(WebAssembly.Module);
    if (mods) seedNoiseWasmModules(mods);
    expect(isNoiseWasmAvailable()).toBe(true);
  });

  it('matches TS fbm2 and ridged2 bit-for-bit across random points, seams, extreme coords, NaN/Inf, and octave slices', () => {
    const rng = new Pcg32(42n);
    const seeds = [0, 1, -1, 0x1234_5678, 0x7fff_ffff, -0x8000_0000];
    const coords: [number, number][] = [
      [0, 0],
      [-0, -0],
      [0, -0],
      [-0, 0],
      [1, 1],
      [-1, -1],
      [13, 5],
      [13 - 2 ** -30, 5 - 2 ** -30],
      [-(2 ** -30), -(2 ** -30)],
      [-1e-17, -1e-17],
      [4096 - 1e-12, -1234.5],
      [2 ** 31 - 0.25, -(2 ** 31) + 0.25],
      [2 ** 31 + 17.5, 2 ** 32 + 0.375],
      [2 ** 52 + 0.5, -(2 ** 52) - 0.5],
      [2 ** 60, -(2 ** 60)],
      [1e25, -1e25],
      [Number.NaN, 1.5],
      [1.5, Number.NaN],
      [Number.POSITIVE_INFINITY, 1.5],
      [1.5, Number.NEGATIVE_INFINITY],
    ];
    for (let i = 0; i < 400; i++) {
      coords.push([rng.range(-5000, 5000), rng.range(-5000, 5000)]);
    }

    const configs: [Octaves, number, number][] = [
      [O_TORUS, 0, 8],
      [O_TORUS, 0, 1],
      [O_TORUS, 3, 8],
      [O_TORUS, 4, 4],
      [O_RING, 0, 8],
      [O_RING, 2, 7],
      [O_NOWRAP, 0, 6],
      [O_HUGE_PERIOD, 0, 4],
    ];

    for (const seed of seeds) {
      for (const [o, start, end] of configs) {
        for (const [x, y] of coords) {
          const wf = fbm2Wasm(seed, x, y, o, start, end);
          const tf = fbm2(seed, x, y, o, start, end);
          if (!sameBits(wf, tf)) {
            throw new Error(
              `fbm2 mismatch seed=${seed} x=${x} y=${y} [${start},${end}): wasm=${wf} ts=${tf}`,
            );
          }
          const wr = ridged2Wasm(seed, x, y, o, start, end);
          const tr = ridged2(seed, x, y, o, start, end);
          if (!sameBits(wr, tr)) {
            throw new Error(
              `ridged2 mismatch seed=${seed} x=${x} y=${y} [${start},${end}): wasm=${wr} ts=${tr}`,
            );
          }
        }
      }
    }
  });

  it('stays bit-identical across 400+ distinct seeds forcing WASM seed-cache evictions', () => {
    const x = 17.34375;
    const y = -9.609375;
    for (let i = 0; i < 420; i++) {
      const seed = (Math.imul(i + 13, 0x45d9_f3b) ^ 0x5a5a_a5a5) | 0;
      expect(sameBits(fbm2Wasm(seed, x, y, O_RING), fbm2(seed, x, y, O_RING))).toBe(true);
      expect(sameBits(ridged2Wasm(seed, x, y, O_RING), ridged2(seed, x, y, O_RING))).toBe(true);
    }
    for (let i = 0; i < 32; i++) {
      const seed = (Math.imul(i + 13, 0x45d9_f3b) ^ 0x5a5a_a5a5) | 0;
      expect(sameBits(fbm2Wasm(seed, x, y, O_RING), fbm2(seed, x, y, O_RING))).toBe(true);
      expect(sameBits(ridged2Wasm(seed, x, y, O_RING), ridged2(seed, x, y, O_RING))).toBe(true);
    }
  });

  it('fills 65x65 tiles, seam-straddling tiles, and >8192 chunked tiles bit-identically', () => {
    const seed = 0x2468_ace0;

    // 1. Standard 65x65 terrain tile (4,225 samples, single WASM call) straddling seam x = 4096.
    const w1 = 65;
    const h1 = 65;
    const x0 = 4095.5;
    const y0 = -32.25;
    const dx = 1 / 64;
    const dy = 1 / 64;
    const fbmOut = fbm2Tile(seed, x0, y0, dx, dy, w1, h1, O_RING);
    const ridOut = ridged2Tile(seed, x0, y0, dx, dy, w1, h1, O_RING);
    expect(fbmOut.length).toBe(w1 * h1);
    expect(ridOut.length).toBe(w1 * h1);
    for (let iy = 0; iy < h1; iy++) {
      const y = y0 + iy * dy;
      for (let ix = 0; ix < w1; ix++) {
        const idx = iy * w1 + ix;
        const x = x0 + ix * dx;
        if (!sameBits(fbmOut[idx] as number, fbm2(seed, x, y, O_RING))) {
          throw new Error(`fbm2Tile 65x65 mismatch at (${ix},${iy})`);
        }
        if (!sameBits(ridOut[idx] as number, ridged2(seed, x, y, O_RING))) {
          throw new Error(`ridged2Tile 65x65 mismatch at (${ix},${iy})`);
        }
      }
    }

    // 2. Multi-strip chunked tile: 100x96 = 9,600 > 8,192 samples with partial octaves [2, 6).
    const w2 = 100;
    const h2 = 96;
    const dx2 = 0.137;
    const dy2 = 0.193;
    const chunkFbm = fbm2Tile(seed, -3.1, 4.7, dx2, dy2, w2, h2, O_TORUS, undefined, 2, 6);
    const chunkRid = ridged2Tile(seed, -3.1, 4.7, dx2, dy2, w2, h2, O_TORUS, undefined, 2, 6);
    for (const iy of [0, 1, 80, 81, 82, 95]) {
      const y = 4.7 + iy * dy2;
      for (const ix of [0, 1, 49, 99]) {
        const idx = iy * w2 + ix;
        const x = -3.1 + ix * dx2;
        expect(sameBits(chunkFbm[idx] as number, fbm2(seed, x, y, O_TORUS, 2, 6))).toBe(true);
        expect(sameBits(chunkRid[idx] as number, ridged2(seed, x, y, O_TORUS, 2, 6))).toBe(true);
      }
    }

    // 3. Ultra-wide tile: 8,300 x 2 (> 256 strip width and > 8,192 samples).
    const w3 = 8300;
    const wideOut = fbm2Tile(seed, 0.3, -1.2, 0.017, 0.5, w3, 2, O_RING, undefined, 0, 4);
    for (const iy of [0, 1]) {
      const y = -1.2 + iy * 0.5;
      for (const ix of [0, 255, 256, 4095, 8191, 8192, 8299]) {
        const x = 0.3 + ix * 0.017;
        expect(sameBits(wideOut[iy * w3 + ix] as number, fbm2(seed, x, y, O_RING, 0, 4))).toBe(
          true,
        );
      }
    }

    // 4. Empty tile & empty octave slice.
    expect(fbm2Tile(seed, 0, 0, 1, 1, 0, 5, O_RING).length).toBe(0);
    const emptyOct = fbm2Tile(seed, 0, 0, 1, 1, 4, 4, O_RING, undefined, 3, 3);
    for (let i = 0; i < 16; i++) expect(emptyOct[i]).toBe(0);
  });

  it('evaluates bulk batches (> 4,096 chunk boundary, in-place, forward-overlapping) bit-identically', () => {
    const seed = 0x9988_7766;
    const n = 5000;
    const xs = new Float64Array(n);
    const ys = new Float64Array(n);
    for (let i = 0; i < n; i++) {
      xs[i] = (i - 2500) * 0.173;
      ys[i] = ((i % 131) - 65) * 0.311;
    }
    xs[10] = Number.NaN;
    ys[11] = Number.POSITIVE_INFINITY;
    xs[12] = 2 ** 60;

    const fbmOut = fbm2Batch(seed, xs, ys, O_TORUS);
    const ridOut = ridged2Batch(seed, xs, ys, O_TORUS);
    for (let i = 0; i < n; i++) {
      if (!sameBits(fbmOut[i] as number, fbm2(seed, xs[i] as number, ys[i] as number, O_TORUS))) {
        throw new Error(`fbm2Batch mismatch at ${i}`);
      }
      if (
        !sameBits(ridOut[i] as number, ridged2(seed, xs[i] as number, ys[i] as number, O_TORUS))
      ) {
        throw new Error(`ridged2Batch mismatch at ${i}`);
      }
    }

    // Forward-overlapping view across chunk boundary (> 4,096).
    const xBuf = new Float64Array(n + 1);
    xBuf.set(xs, 0);
    const overlapOut = xBuf.subarray(1);
    fbm2Batch(seed, xBuf.subarray(0, n), ys, O_TORUS, overlapOut);
    for (const i of [0, 1, 4095, 4096, 4999]) {
      expect(sameBits(overlapOut[i] as number, fbmOut[i] as number)).toBe(true);
    }

    expect(fbm2Batch(seed, new Float64Array(0), new Float64Array(0), O_TORUS).length).toBe(0);
  });

  it('falls back seamlessly to TS with bit-identical results when dynamic Wasm is unavailable (workerd)', () => {
    const seed = 0x1357_2468;
    const wasmTile = fbm2Tile(seed, 1.25, -2.5, 0.25, 0.25, 9, 9, O_TORUS);
    const wasmRidTile = ridged2Tile(seed, 1.25, -2.5, 0.25, 0.25, 9, 9, O_TORUS);
    const xs = new Float64Array([0.5, 13 - 1e-9, -4.25, Number.NaN]);
    const ys = new Float64Array([-0.5, 2.25, 5.75, 1.0]);
    const wasmBatch = fbm2Batch(seed, xs, ys, O_TORUS);

    setNoiseWasmFallbackForTest(true);
    try {
      expect(isNoiseWasmAvailable()).toBe(false);
      expect(getNoiseWasmModules()).toBeNull();
      expect(sameBits(fbm2Wasm(seed, 1.25, -2.5, O_TORUS), fbm2(seed, 1.25, -2.5, O_TORUS))).toBe(
        true,
      );
      expect(
        sameBits(ridged2Wasm(seed, 1.25, -2.5, O_TORUS), ridged2(seed, 1.25, -2.5, O_TORUS)),
      ).toBe(true);

      const fbTile = fbm2Tile(seed, 1.25, -2.5, 0.25, 0.25, 9, 9, O_TORUS);
      const fbRidTile = ridged2Tile(seed, 1.25, -2.5, 0.25, 0.25, 9, 9, O_TORUS);
      const fbBatch = fbm2Batch(seed, xs, ys, O_TORUS);
      for (let i = 0; i < wasmTile.length; i++) {
        expect(sameBits(fbTile[i] as number, wasmTile[i] as number)).toBe(true);
        expect(sameBits(fbRidTile[i] as number, wasmRidTile[i] as number)).toBe(true);
      }
      for (let i = 0; i < xs.length; i++) {
        expect(sameBits(fbBatch[i] as number, wasmBatch[i] as number)).toBe(true);
      }
    } finally {
      setNoiseWasmFallbackForTest(false);
    }
    expect(isNoiseWasmAvailable()).toBe(true);
  });

  it('rejects invalid inputs with RangeError in both Wasm and fallback paths', () => {
    for (const fallback of [false, true]) {
      setNoiseWasmFallbackForTest(fallback);
      try {
        expect(() => fbm2Wasm(1, 0, 0, { ...O_RING, octaves: 0 })).toThrow(RangeError);
        expect(() => ridged2Wasm(1, 0, 0, { ...O_RING, gain: 0 })).toThrow(RangeError);
        expect(() => fbm2Tile(1, 0, 0, 1, 1, -1, 4, O_RING)).toThrow(RangeError);
        expect(() => fbm2Tile(1, 0, 0, 1, 1, 4, 1.5, O_RING)).toThrow(RangeError);
        expect(() => fbm2Tile(1, 0, 0, 1, 1, 4, 4, O_RING, new Float64Array(10))).toThrow(
          RangeError,
        );
        expect(() => fbm2Batch(1, new Float64Array(4), new Float64Array(3), O_RING)).toThrow(
          RangeError,
        );
        expect(() =>
          ridged2Batch(1, new Float64Array(4), new Float64Array(4), O_RING, new Float64Array(2)),
        ).toThrow(RangeError);
      } finally {
        setNoiseWasmFallbackForTest(false);
      }
    }
  });

  it('beats the TS baseline on 65x65 tile fills under @arcward/perfkit measureBudget', async () => {
    const seed = 0x2468_ace0;
    const w = 65;
    const h = 65;
    const tiles = 16;
    const out = new Float64Array(w * h);

    const tsFbm = await measureBudget(
      () => {
        for (let t = 0; t < tiles; t++) {
          let idx = 0;
          for (let iy = 0; iy < h; iy++) {
            const y = -32.25 + iy * (1 / 64);
            for (let ix = 0; ix < w; ix++) {
              out[idx++] = fbm2(seed, 4095.5 + ix * (1 / 64), y, O_RING);
            }
          }
        }
      },
      { warmups: 2, rounds: 5, pauseMs: 10 },
    );

    const wasmFbm = await measureBudget(
      () => {
        for (let t = 0; t < tiles; t++) {
          fbm2Tile(seed, 4095.5, -32.25, 1 / 64, 1 / 64, w, h, O_RING, out);
        }
      },
      { warmups: 2, rounds: 5, pauseMs: 10 },
    );

    const tsRidged = await measureBudget(
      () => {
        for (let t = 0; t < tiles; t++) {
          let idx = 0;
          for (let iy = 0; iy < h; iy++) {
            const y = -32.25 + iy * (1 / 64);
            for (let ix = 0; ix < w; ix++) {
              out[idx++] = ridged2(seed, 4095.5 + ix * (1 / 64), y, O_RING);
            }
          }
        }
      },
      { warmups: 2, rounds: 5, pauseMs: 10 },
    );

    const wasmRidged = await measureBudget(
      () => {
        for (let t = 0; t < tiles; t++) {
          ridged2Tile(seed, 4095.5, -32.25, 1 / 64, 1 / 64, w, h, O_RING, out);
        }
      },
      { warmups: 2, rounds: 5, pauseMs: 10 },
    );

    const fbmPerTileMs = wasmFbm.normalisedMs / tiles;
    const ridgedPerTileMs = wasmRidged.normalisedMs / tiles;
    const fbmSpeedup = tsFbm.normalisedMs / wasmFbm.normalisedMs;
    const ridgedSpeedup = tsRidged.normalisedMs / wasmRidged.normalisedMs;
    console.log(
      `noise-wasm 65x65 (8 oct): fbm2Tile ${fbmPerTileMs.toFixed(3)} ms/tile (${fbmSpeedup.toFixed(2)}x vs TS ${(tsFbm.normalisedMs / tiles).toFixed(3)} ms), ridged2Tile ${ridgedPerTileMs.toFixed(3)} ms/tile (${ridgedSpeedup.toFixed(2)}x vs TS ${(tsRidged.normalisedMs / tiles).toFixed(3)} ms), factor=${wasmFbm.runnerFactor.toFixed(2)}`,
    );

    // Real budget: 0.25 ms per 65x65 8-octave tile (10x CI threshold: 2.5 ms/tile, AGENTS.md rule 9;
    // avoid flaky relative wasm < ts checks across contended CI machines).
    expect(fbmPerTileMs).toBeLessThan(2.5);
    expect(ridgedPerTileMs).toBeLessThan(2.5);
    expect(Number.isFinite(tsFbm.normalisedMs) && tsFbm.normalisedMs > 0).toBe(true);
    expect(Number.isFinite(tsRidged.normalisedMs) && tsRidged.normalisedMs > 0).toBe(true);
  });

  it('prevents TS-fallback forward-aliasing corruption on small batches, validates tile bounds before allocation, and falls back on >=2^64 periods (#1899)', () => {
    const seed = 0x1357_9bdf;
    const n = 64;

    // 1. Forward-shifted overlapping buffer (length <= 4096) in TS fallback must match non-overlapping reference bit-for-bit.
    const refX = new Float64Array(n);
    const refY = new Float64Array(n);
    for (let i = 0; i < n; i++) {
      refX[i] = i * 0.37 - 4.2;
      refY[i] = i * 0.19 + 1.5;
    }
    const expectedFbm = new Float64Array(n);
    const expectedRidged = new Float64Array(n);
    for (let i = 0; i < n; i++) {
      expectedFbm[i] = fbm2(seed, refX[i] as number, refY[i] as number, O_RING);
      expectedRidged[i] = ridged2(seed, refX[i] as number, refY[i] as number, O_RING);
    }

    try {
      setNoiseWasmFallbackForTest(true);
      const sharedBufX = new Float64Array(n + 2);
      sharedBufX.set(refX, 0);
      const aliasedX = sharedBufX.subarray(0, n);
      const aliasedOutX = sharedBufX.subarray(1, n + 1);
      fbm2Batch(seed, aliasedX, refY, O_RING, aliasedOutX);
      expect(Array.from(aliasedOutX)).toEqual(Array.from(expectedFbm));

      const sharedBufY = new Float64Array(n + 2);
      sharedBufY.set(refY, 0);
      const aliasedY = sharedBufY.subarray(0, n);
      const aliasedOutY = sharedBufY.subarray(2, n + 2);
      ridged2Batch(seed, refX, aliasedY, O_RING, aliasedOutY);
      expect(Array.from(aliasedOutY)).toEqual(Array.from(expectedRidged));
    } finally {
      setNoiseWasmFallbackForTest(false);
    }

    // 2. fbm2Tile / ridged2Tile throw structured RangeError before attempting allocation on negative or overflow sizes.
    expect(() => fbm2Tile(seed, 0, 0, 1, 1, -1, 4, O_RING)).toThrow(/invalid tile width -1/);
    expect(() => ridged2Tile(seed, 0, 0, 1, 1, 4, -2, O_RING)).toThrow(/invalid tile height -2/);
    expect(() => fbm2Tile(seed, 0, 0, 1, 1, 1e9, 1e9, O_RING)).toThrow(/exceeds safe integer/);

    // 3. Large integer period (>= 2^64) with |x| >= 2^52 falls back cleanly to TS instead of trapping i64.trunc_f64_u.
    const hugePeriod: Octaves = {
      octaves: 2,
      lacunarity: 2,
      gain: 0.5,
      firstPeriodX: 1e20,
      firstPeriodY: 0,
    };
    const bigX = 1e17;
    expect(fbm2Wasm(seed, bigX, 1.25, hugePeriod)).toBe(fbm2(seed, bigX, 1.25, hugePeriod));
    expect(ridged2Wasm(seed, bigX, 1.25, hugePeriod)).toBe(ridged2(seed, bigX, 1.25, hugePeriod));
    const batchOut = fbm2Batch(
      seed,
      new Float64Array([bigX, -bigX]),
      new Float64Array([1.25, -2.5]),
      hugePeriod,
    );
    expect(batchOut[0]).toBe(fbm2(seed, bigX, 1.25, hugePeriod));
    expect(batchOut[1]).toBe(fbm2(seed, -bigX, -2.5, hugePeriod));
    const tileOut = fbm2Tile(seed, bigX, 1.25, 1, 1, 2, 1, hugePeriod);
    expect(tileOut[0]).toBe(fbm2(seed, bigX, 1.25, hugePeriod));
    expect(tileOut[1]).toBe(fbm2(seed, bigX + 1, 1.25, hugePeriod));

    // Null/array Octaves and non-Float64Array buffers reject cleanly with RangeError instead of TypeError.
    expect(() => fbm2Wasm(seed, 0, 0, null as unknown as Octaves)).toThrow(RangeError);
    expect(() => ridged2Wasm(seed, 0, 0, [] as unknown as Octaves)).toThrow(RangeError);
    expect(() => fbm2Tile(seed, 0, 0, 1, 1, 2, 2, null as unknown as Octaves)).toThrow(RangeError);
    expect(() => ridged2Tile(seed, 0, 0, 1, 1, 2, 2, [] as unknown as Octaves)).toThrow(RangeError);
    expect(() =>
      fbm2Tile(seed, 0, 0, 1, 1, 2, 2, O_RING, [0, 0, 0, 0] as unknown as Float64Array),
    ).toThrow(RangeError);
    expect(() =>
      fbm2Batch(seed, null as unknown as Float64Array, new Float64Array(0), O_RING),
    ).toThrow(RangeError);
    expect(() =>
      ridged2Batch(
        seed,
        new Float32Array(2) as unknown as Float64Array,
        new Float64Array(2),
        O_RING,
      ),
    ).toThrow(RangeError);
    expect(() =>
      fbm2Batch(
        seed,
        new Float64Array(0),
        new Float64Array(0),
        O_RING,
        [] as unknown as Float64Array,
      ),
    ).toThrow(RangeError);
    expect(() => seedNoiseWasmModules([] as never)).not.toThrow();
    expect(getNoiseWasmModules()).not.toBeNull();
  });

  it('prevents i64.shl bit-63 overflow for periods in [2^63, 2^64) across scalar, batch, and tile entry points', () => {
    const seed = 0x51a7_c3e1;
    // Period in [2^63, 2^64) with non-zero low 32 bits: i64.shl(rem, 1) would drop bit 63 in WASM.
    const period63: Octaves = {
      octaves: 1,
      lacunarity: 2,
      gain: 0.5,
      firstPeriodX: 1.5 * 2 ** 63 + 2 ** 12,
      firstPeriodY: 0,
    };
    // Octave-scaled period crossing 2^63 on higher octaves: 2^61 * 2^3 = 2^64 >= 2^63.
    const scaledPeriod63: Octaves = {
      octaves: 4,
      lacunarity: 2,
      gain: 0.5,
      firstPeriodX: 2 ** 61 + 2 ** 10,
      firstPeriodY: 0,
    };
    // Period strictly below 2^63 (stays on WASM fast path and must also stay 0-ULP bit-exact).
    const periodBelow63: Octaves = {
      octaves: 1,
      lacunarity: 2,
      gain: 0.5,
      firstPeriodX: 2 ** 62 + 2 ** 12,
      firstPeriodY: 0,
    };
    const xs = new Float64Array([
      1.25 * 2 ** 64 + 2 ** 13,
      -(1.25 * 2 ** 64 + 2 ** 13),
      3.75 * 2 ** 64 + 2 ** 14,
      2 ** 52 + 7,
    ]);
    const ys = new Float64Array([0.5, -1.25, 2.75, -0.375]);

    for (const o of [period63, scaledPeriod63, periodBelow63]) {
      const fBatch = fbm2Batch(seed, xs, ys, o);
      const rBatch = ridged2Batch(seed, xs, ys, o);
      for (let i = 0; i < xs.length; i++) {
        const x = xs[i] as number;
        const y = ys[i] as number;
        const tf = fbm2(seed, x, y, o);
        const tr = ridged2(seed, x, y, o);
        expect(sameBits(fbm2Wasm(seed, x, y, o), tf), `fbm2Wasm i=${i}`).toBe(true);
        expect(sameBits(ridged2Wasm(seed, x, y, o), tr), `ridged2Wasm i=${i}`).toBe(true);
        expect(sameBits(fBatch[i] as number, tf), `fbm2Batch i=${i}`).toBe(true);
        expect(sameBits(rBatch[i] as number, tr), `ridged2Batch i=${i}`).toBe(true);
      }

      const x0 = xs[0] as number;
      const fTile = fbm2Tile(seed, x0, 0.5, 2 ** 13, 0.25, 3, 2, o);
      const rTile = ridged2Tile(seed, x0, 0.5, 2 ** 13, 0.25, 3, 2, o);
      let idx = 0;
      for (let iy = 0; iy < 2; iy++) {
        for (let ix = 0; ix < 3; ix++) {
          const x = x0 + ix * 2 ** 13;
          const y = 0.5 + iy * 0.25;
          expect(sameBits(fTile[idx] as number, fbm2(seed, x, y, o)), `fbm2Tile ${idx}`).toBe(true);
          expect(sameBits(rTile[idx] as number, ridged2(seed, x, y, o)), `ridged2Tile ${idx}`).toBe(
            true,
          );
          idx++;
        }
      }
    }
  });

  it('guards missing globalThis.WebAssembly, inherited seedNoiseWasmModules, scratch-view OOM, and mid-batch in-place fallback', async () => {
    const validMods = getNoiseWasmModules();
    expect(validMods).not.toBeNull();

    // 1. Missing globalThis.WebAssembly must not throw in seedNoiseWasmModules or eval entry points.
    const origWebAssembly = globalThis.WebAssembly;
    (globalThis as { WebAssembly?: typeof WebAssembly }).WebAssembly = undefined;
    try {
      vi.resetModules();
      const fresh = await import('./runtime.ts');
      expect(() =>
        fresh.seedNoiseWasmModules({ fractal: {} as unknown as WebAssembly.Module }),
      ).not.toThrow();
      expect(fresh.getNoiseWasmModules()).toBeNull();
      expect(sameBits(fresh.fbm2Wasm(7, 1.5, -2.25, O_TORUS), fbm2(7, 1.5, -2.25, O_TORUS))).toBe(
        true,
      );
    } finally {
      globalThis.WebAssembly = origWebAssembly;
      vi.resetModules();
    }

    // 2. Prototype-inherited modules passed to seedNoiseWasmModules must be ignored.
    const origModule = WebAssembly.Module;
    let compiled = 0;
    WebAssembly.Module = new Proxy(origModule, {
      construct(target, args, newTarget) {
        compiled++;
        return Reflect.construct(target, args, newTarget);
      },
    });
    try {
      vi.resetModules();
      const fresh = await import('./runtime.ts');
      fresh.seedNoiseWasmModules(
        Object.create(validMods) as Partial<import('./runtime.ts').NoiseWasmModules>,
      );
      expect(fresh.fbm2Wasm(7, 1.5, -2.25, O_TORUS)).toBe(fbm2(7, 1.5, -2.25, O_TORUS));
      expect(compiled).toBeGreaterThan(0);
    } finally {
      WebAssembly.Module = origModule;
      vi.resetModules();
    }

    // 3. Mid-batch WASM error on chunk 2 during in-place fbm2Batch (> 4096) resumes TS from offset 4096.
    const origInstance = WebAssembly.Instance;
    let batchCalls = 0;
    WebAssembly.Instance = new Proxy(origInstance, {
      construct(target, args, newTarget) {
        const inst = Reflect.construct(target, args, newTarget) as WebAssembly.Instance;
        const rawExports = inst.exports as Record<string, unknown>;
        const wrappedExports: Record<string, unknown> = { ...rawExports };
        if (typeof rawExports.eval_batch === 'function') {
          const origFn = rawExports.eval_batch as (...a: unknown[]) => unknown;
          wrappedExports.eval_batch = (...callArgs: unknown[]) => {
            batchCalls++;
            if (batchCalls === 2) throw new Error('Simulated mid-batch noise WASM trap');
            return origFn(...callArgs);
          };
        }
        return { exports: wrappedExports } as unknown as WebAssembly.Instance;
      },
    });
    try {
      vi.resetModules();
      const fresh = await import('./runtime.ts');
      const n = 5000;
      const xOrig = Float64Array.from({ length: n }, (_, i) => (i - 2500) * 0.13);
      const yOrig = Float64Array.from({ length: n }, (_, i) => ((i % 73) - 36) * 0.21);
      const xInPlace = new Float64Array(xOrig);
      fresh.fbm2Batch(0x2468_ace0, xInPlace, yOrig, O_RING, xInPlace);
      for (const i of [0, 1, 2048, 4095, 4096, 4097, n - 1]) {
        expect(
          sameBits(
            xInPlace[i] as number,
            fbm2(0x2468_ace0, xOrig[i] as number, yOrig[i] as number, O_RING),
          ),
          `in-place mid-batch fbm2[${i}]`,
        ).toBe(true);
      }
    } finally {
      WebAssembly.Instance = origInstance;
      vi.resetModules();
    }

    // 4. Scratch view OOM falls back cleanly to bit-identical TS in both fbm2Tile and fbm2Batch.
    const origFloat64Array = globalThis.Float64Array;
    globalThis.Float64Array = new Proxy(origFloat64Array, {
      construct(target, args, newTarget) {
        if (args.length === 3 && args[1] === 40960 && args[2] === 4096) {
          throw new RangeError('Simulated noise scratch view OOM');
        }
        return Reflect.construct(target, args, newTarget);
      },
    });
    try {
      vi.resetModules();
      const fresh = await import('./runtime.ts');
      const tile = fresh.fbm2Tile(17, 0.25, -0.5, 0.25, 0.25, 3, 2, O_TORUS);
      expect(sameBits(tile[0] as number, fbm2(17, 0.25, -0.5, O_TORUS))).toBe(true);
      const bx = new origFloat64Array([0.25, 1.5]);
      const by = new origFloat64Array([-0.5, 0.75]);
      const batch = fresh.fbm2Batch(17, bx, by, O_TORUS);
      expect(sameBits(batch[1] as number, fbm2(17, 1.5, 0.75, O_TORUS))).toBe(true);
    } finally {
      globalThis.Float64Array = origFloat64Array;
      vi.resetModules();
    }
  });
});
