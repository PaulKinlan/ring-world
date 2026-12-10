import { execFileSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { measureBudget } from '@arcward/perfkit';
import { Pcg32 } from '@arcward/rng';
import { afterEach, describe, expect, it } from 'vitest';
import { type Octaves, warp2 } from '../fractal.ts';
import {
  getNoiseWarpWasmBytes,
  getNoiseWasmModules,
  setNoiseWasmFallbackForTest,
  warp2Batch,
  warp2Tile,
  warp2Wasm,
} from './runtime.ts';

const wasmDir = join(dirname(fileURLToPath(import.meta.url)), '..', '..', 'wasm');
const srcDir = dirname(fileURLToPath(import.meta.url));

function resolveWat2Wasm(): string | null {
  for (const bin of [
    '/opt/homebrew/bin/wat2wasm',
    '/usr/local/bin/wat2wasm',
    '/usr/bin/wat2wasm',
    'wat2wasm',
  ]) {
    try {
      execFileSync(bin, ['--version'], { stdio: 'ignore' });
      return bin;
    } catch {
      // Probe next location.
    }
  }
  return null;
}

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

describe('noise-warp zero-import WAT/WASM domain-warp kernel (#1093 / #736)', () => {
  afterEach(() => {
    setNoiseWasmFallbackForTest(false);
  });

  it('keeps noise-warp.wasm <= 4,096 B, 0 imports, static fixed memory, atob-free decode, and build --check clean', () => {
    const bytes = getNoiseWarpWasmBytes();
    expect(bytes.byteLength).toBeGreaterThan(256);
    expect(bytes.byteLength).toBeLessThanOrEqual(4096);
    expect(WebAssembly.validate(bytes)).toBe(true);

    const mod = new WebAssembly.Module(bytes);
    expect(WebAssembly.Module.imports(mod)).toEqual([]);

    const rtSrc = readFileSync(join(srcDir, 'runtime.ts'), 'utf8');
    expect(rtSrc).not.toMatch(/\b(atob|Buffer)\b/);
    expect(rtSrc).toContain('B64_LUT');

    const watSrc = readFileSync(join(wasmDir, 'noise-warp.wat'), 'utf8');
    expect(watSrc).not.toContain('memory.grow');

    const inst = new WebAssembly.Instance(mod);
    const mem = inst.exports.mem as WebAssembly.Memory;
    expect(mem.buffer.byteLength).toBe(5 * 65_536);
    expect(() => mem.grow(1)).toThrow();

    if (resolveWat2Wasm() !== null) {
      execFileSync(process.execPath, [join(wasmDir, 'build.ts'), '--check'], { stdio: 'pipe' });
    }
  });

  it('matches TS warp2 bit-for-bit across scalar points, seams, extreme coords, NaN/Inf, batch, and tiles', () => {
    const rng = new Pcg32(99n);
    const seeds = [0, 1, -1, 0x2468_ace0, 0x7fff_ffff, -0x8000_0000];
    const coords: [number, number][] = [
      [0, 0],
      [-0, -0],
      [13, 5],
      [13 - 2 ** -30, 5 - 2 ** -30],
      [4096 - 1e-12, -1234.5],
      [2 ** 31 - 0.25, -(2 ** 31) + 0.25],
      [2 ** 52 + 0.5, -(2 ** 52) - 0.5],
      [Number.NaN, 1.5],
      [1.5, Number.POSITIVE_INFINITY],
    ];
    for (let i = 0; i < 64; i++) {
      coords.push([rng.range(-5000, 5000), rng.range(-5000, 5000)]);
    }

    const wOut = new Float64Array(3);
    const tOut = new Float64Array(3);
    for (const seed of seeds) {
      for (const o of [O_TORUS, O_RING, O_NOWRAP]) {
        for (const [x, y] of coords) {
          for (const strength of [0, 1.25]) {
            warp2Wasm(seed, x, y, o, strength, wOut);
            warp2(seed, x, y, o, strength, tOut);
            for (let k = 0; k < 3; k++) {
              expect(
                sameBits(wOut[k] as number, tOut[k] as number),
                `seed=${seed} x=${x} y=${y} s=${strength} k=${k}`,
              ).toBe(true);
            }
          }
        }
      }
    }

    // Batch > 8,192 chunk + outWx/outWy + forward-aliased buffer
    const n = 9000;
    const xs = new Float64Array(n);
    const ys = new Float64Array(n);
    for (let i = 0; i < n; i++) {
      xs[i] = rng.range(-3000, 3000);
      ys[i] = rng.range(-3000, 3000);
    }
    const bVal = new Float64Array(n);
    const bWx = new Float64Array(n);
    const bWy = new Float64Array(n);
    warp2Batch(0x2468_ace0, xs, ys, O_RING, 1.5, bVal, bWx, bWy);
    for (let i = 0; i < n; i++) {
      warp2(0x2468_ace0, xs[i] as number, ys[i] as number, O_RING, 1.5, tOut);
      expect(sameBits(bVal[i] as number, tOut[0] as number), `batch val ${i}`).toBe(true);
      expect(sameBits(bWx[i] as number, tOut[1] as number), `batch wx ${i}`).toBe(true);
      expect(sameBits(bWy[i] as number, tOut[2] as number), `batch wy ${i}`).toBe(true);
    }

    // Tile: 65x65 single call, wide > 256, tall > 8192 chunk, and 0-size
    const w65 = 65;
    const tileOut = new Float64Array(w65 * w65);
    const tileWx = new Float64Array(w65 * w65);
    const tileWy = new Float64Array(w65 * w65);
    warp2Tile(
      0x2468_ace0,
      4095.5,
      -32.25,
      1 / 64,
      1 / 64,
      w65,
      w65,
      O_RING,
      0.75,
      tileOut,
      tileWx,
      tileWy,
    );
    let idx = 0;
    for (let iy = 0; iy < w65; iy++) {
      const y = -32.25 + iy / 64;
      for (let ix = 0; ix < w65; ix++) {
        warp2(0x2468_ace0, 4095.5 + ix / 64, y, O_RING, 0.75, tOut);
        expect(sameBits(tileOut[idx] as number, tOut[0] as number), `tile65 ${ix},${iy}`).toBe(
          true,
        );
        expect(sameBits(tileWx[idx] as number, tOut[1] as number), `tile65 wx ${ix},${iy}`).toBe(
          true,
        );
        expect(sameBits(tileWy[idx] as number, tOut[2] as number), `tile65 wy ${ix},${iy}`).toBe(
          true,
        );
        idx++;
      }
    }

    const wide = warp2Tile(7, 0.25, -1.5, 0.05, 0.25, 300, 30, O_TORUS, 0.9);
    for (let iy = 0; iy < 30; iy += 7) {
      for (let ix = 0; ix < 300; ix += 29) {
        warp2(7, 0.25 + ix * 0.05, -1.5 + iy * 0.25, O_TORUS, 0.9, tOut);
        expect(sameBits(wide[iy * 300 + ix] as number, tOut[0] as number), `wide ${ix},${iy}`).toBe(
          true,
        );
      }
    }
    const tall = warp2Tile(7, -2.5, 1.25, 0.125, 0.125, 65, 130, O_RING, 0.8);
    for (let iy = 0; iy < 130; iy += 19) {
      for (let ix = 0; ix < 65; ix += 16) {
        warp2(7, -2.5 + ix * 0.125, 1.25 + iy * 0.125, O_RING, 0.8, tOut);
        expect(sameBits(tall[iy * 65 + ix] as number, tOut[0] as number), `tall ${ix},${iy}`).toBe(
          true,
        );
      }
    }
    expect(warp2Tile(1, 0, 0, 1, 1, 0, 5, O_RING, 1).length).toBe(0);
  });

  it('falls back cleanly to TS when fallback is forced or period >= 2^64 and validates args', () => {
    const hugePeriod: Octaves = {
      octaves: 2,
      lacunarity: 2,
      gain: 0.5,
      firstPeriodX: 1e20,
      firstPeriodY: 0,
    };
    const wOut = new Float64Array(3);
    const tOut = new Float64Array(3);
    warp2Wasm(11, 1e17, 1.25, hugePeriod, 0.5, wOut);
    warp2(11, 1e17, 1.25, hugePeriod, 0.5, tOut);
    expect(Array.from(wOut)).toEqual(Array.from(tOut));

    setNoiseWasmFallbackForTest(true);
    try {
      expect(getNoiseWasmModules()).toBeNull();
      const fbTile = warp2Tile(0x2468_ace0, 4095.5, -32.25, 0.25, 0.25, 5, 5, O_RING, 1);
      const fbBatch = warp2Batch(
        0x2468_ace0,
        new Float64Array([1.2, -3.4]),
        new Float64Array([0.5, 2.5]),
        O_RING,
        1,
      );
      setNoiseWasmFallbackForTest(false);
      const wasmTile = warp2Tile(0x2468_ace0, 4095.5, -32.25, 0.25, 0.25, 5, 5, O_RING, 1);
      const wasmBatch = warp2Batch(
        0x2468_ace0,
        new Float64Array([1.2, -3.4]),
        new Float64Array([0.5, 2.5]),
        O_RING,
        1,
      );
      for (let i = 0; i < fbTile.length; i++) {
        expect(sameBits(fbTile[i] as number, wasmTile[i] as number)).toBe(true);
      }
      for (let i = 0; i < fbBatch.length; i++) {
        expect(sameBits(fbBatch[i] as number, wasmBatch[i] as number)).toBe(true);
      }
    } finally {
      setNoiseWasmFallbackForTest(false);
    }
    expect(() => warp2Wasm(1, 0, 0, O_RING, Number.NaN, wOut)).toThrow(RangeError);
    expect(() => warp2Batch(1, new Float64Array(2), new Float64Array(3), O_RING, 1)).toThrow(
      RangeError,
    );
    expect(() => warp2Tile(1, 0, 0, 1, 1, -1, 4, O_RING, 1)).toThrow(RangeError);
  });

  it('meets Rule-9 budgets for warp2Tile (65x65) and warp2Batch (4096) via measureBudget', async () => {
    const seed = 0x2468_ace0;
    const w = 65;
    const h = 65;
    const tiles = 8;
    const outTile = new Float64Array(w * h);
    const tmp = new Float64Array(3);

    const tsTile = await measureBudget(
      () => {
        for (let t = 0; t < tiles; t++) {
          let idx = 0;
          for (let iy = 0; iy < h; iy++) {
            const y = -32.25 + iy * (1 / 64);
            for (let ix = 0; ix < w; ix++) {
              warp2(seed, 4095.5 + ix * (1 / 64), y, O_RING, 1, tmp);
              outTile[idx++] = tmp[0] as number;
            }
          }
        }
      },
      { warmups: 2, rounds: 5, pauseMs: 10 },
    );

    const wasmTile = await measureBudget(
      () => {
        for (let t = 0; t < tiles; t++) {
          warp2Tile(seed, 4095.5, -32.25, 1 / 64, 1 / 64, w, h, O_RING, 1, outTile);
        }
      },
      { warmups: 2, rounds: 5, pauseMs: 10 },
    );

    const batchN = 4096;
    const reps = 8;
    const xs = Float64Array.from({ length: batchN }, (_, i) => (i & 1023) * 0.173);
    const ys = Float64Array.from({ length: batchN }, (_, i) => (i >> 10) * 0.311);
    const outBatch = new Float64Array(batchN);

    const tsBatch = await measureBudget(
      () => {
        for (let r = 0; r < reps; r++) {
          for (let i = 0; i < batchN; i++) {
            warp2(seed, xs[i] as number, ys[i] as number, O_RING, 1, tmp);
            outBatch[i] = tmp[0] as number;
          }
        }
      },
      { warmups: 2, rounds: 5, pauseMs: 10 },
    );

    const wasmBatch = await measureBudget(
      () => {
        for (let r = 0; r < reps; r++) {
          warp2Batch(seed, xs, ys, O_RING, 1, outBatch);
        }
      },
      { warmups: 2, rounds: 5, pauseMs: 10 },
    );

    const scalarN = 16_384;
    const tsScalar = await measureBudget(
      () => {
        for (let i = 0; i < scalarN; i++) {
          warp2(seed, (i & 1023) * 0.173, (i >> 10) * 0.311, O_RING, 1, tmp);
        }
      },
      { warmups: 2, rounds: 5, pauseMs: 10 },
    );

    const wasmScalar = await measureBudget(
      () => {
        for (let i = 0; i < scalarN; i++) {
          warp2Wasm(seed, (i & 1023) * 0.173, (i >> 10) * 0.311, O_RING, 1, tmp);
        }
      },
      { warmups: 2, rounds: 5, pauseMs: 10 },
    );

    const tileWasmMs = wasmTile.normalisedMs / tiles;
    const tileTsMs = tsTile.normalisedMs / tiles;
    const batchWasmMs = wasmBatch.normalisedMs / reps;
    const batchTsMs = tsBatch.normalisedMs / reps;
    const scalarWasmNs = (wasmScalar.normalisedMs * 1e6) / scalarN;
    const scalarTsNs = (tsScalar.normalisedMs * 1e6) / scalarN;

    console.info(
      `[noise warp wasm] tile65=${tileWasmMs.toFixed(4)} ms vs ts=${tileTsMs.toFixed(4)} ms (${(tileTsMs / Math.max(1e-9, tileWasmMs)).toFixed(2)}x); batch4k=${batchWasmMs.toFixed(4)} ms vs ts=${batchTsMs.toFixed(4)} ms (${(batchTsMs / Math.max(1e-9, batchWasmMs)).toFixed(2)}x); scalar=${scalarWasmNs.toFixed(1)} ns vs ts=${scalarTsNs.toFixed(1)} ns (${(scalarTsNs / Math.max(1e-9, scalarWasmNs)).toFixed(2)}x)`,
    );

    // Real budgets: warp2Tile(65x65) <= 1.0 ms (10x CI cap 10 ms), warp2Batch(4096) <= 1.0 ms (10x CI cap 10 ms).
    expect(tileWasmMs).toBeLessThan(10.0);
    expect(batchWasmMs).toBeLessThan(10.0);
  });
});
