import { execFileSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { measureBudget } from '@arcward/perfkit';
import { Pcg32 } from '@arcward/rng';
import { afterEach, describe, expect, it, vi } from 'vitest';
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
    const tsTiles = 1;
    const wasmTiles = 4;
    const outTile = new Float64Array(w * h);
    const tmp = new Float64Array(3);

    const tsTile = await measureBudget(
      () => {
        for (let t = 0; t < tsTiles; t++) {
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
      { warmups: 1, rounds: 3 },
    );

    const wasmTile = await measureBudget(
      () => {
        for (let t = 0; t < wasmTiles; t++) {
          warp2Tile(seed, 4095.5, -32.25, 1 / 64, 1 / 64, w, h, O_RING, 1, outTile);
        }
      },
      { warmups: 1, rounds: 3 },
    );

    const batchN = 4096;
    const tsReps = 1;
    const wasmReps = 4;
    const xs = Float64Array.from({ length: batchN }, (_, i) => (i & 1023) * 0.173);
    const ys = Float64Array.from({ length: batchN }, (_, i) => (i >> 10) * 0.311);
    const outBatch = new Float64Array(batchN);

    const tsBatch = await measureBudget(
      () => {
        for (let r = 0; r < tsReps; r++) {
          for (let i = 0; i < batchN; i++) {
            warp2(seed, xs[i] as number, ys[i] as number, O_RING, 1, tmp);
            outBatch[i] = tmp[0] as number;
          }
        }
      },
      { warmups: 1, rounds: 3 },
    );

    const wasmBatch = await measureBudget(
      () => {
        for (let r = 0; r < wasmReps; r++) {
          warp2Batch(seed, xs, ys, O_RING, 1, outBatch);
        }
      },
      { warmups: 1, rounds: 3 },
    );

    const scalarN = 2_048;
    const tsScalar = await measureBudget(
      () => {
        for (let i = 0; i < scalarN; i++) {
          warp2(seed, (i & 1023) * 0.173, (i >> 10) * 0.311, O_RING, 1, tmp);
        }
      },
      { warmups: 1, rounds: 3 },
    );

    const wasmScalar = await measureBudget(
      () => {
        for (let i = 0; i < scalarN; i++) {
          warp2Wasm(seed, (i & 1023) * 0.173, (i >> 10) * 0.311, O_RING, 1, tmp);
        }
      },
      { warmups: 1, rounds: 3 },
    );

    const tileWasmMs = wasmTile.normalisedMs / wasmTiles;
    const tileTsMs = tsTile.normalisedMs / tsTiles;
    const batchWasmMs = wasmBatch.normalisedMs / wasmReps;
    const batchTsMs = tsBatch.normalisedMs / tsReps;
    const scalarWasmNs = (wasmScalar.normalisedMs * 1e6) / scalarN;
    const scalarTsNs = (tsScalar.normalisedMs * 1e6) / scalarN;

    console.info(
      `[noise warp wasm] tile65=${tileWasmMs.toFixed(4)} ms vs ts=${tileTsMs.toFixed(4)} ms (${(tileTsMs / Math.max(1e-9, tileWasmMs)).toFixed(2)}x); batch4k=${batchWasmMs.toFixed(4)} ms vs ts=${batchTsMs.toFixed(4)} ms (${(batchTsMs / Math.max(1e-9, batchWasmMs)).toFixed(2)}x); scalar=${scalarWasmNs.toFixed(1)} ns vs ts=${scalarTsNs.toFixed(1)} ns (${(scalarTsNs / Math.max(1e-9, scalarWasmNs)).toFixed(2)}x)`,
    );

    // Real budgets: warp2Tile(65x65) <= 1.0 ms (10x CI cap 10 ms), warp2Batch(4096) <= 1.0 ms (10x CI cap 10 ms).
    expect(tileWasmMs).toBeLessThan(10.0);
    expect(batchWasmMs).toBeLessThan(10.0);
  }, 30_000);

  it('guards outWx/outWy forward-aliasing, [2^63, 2^64) periods, and non-safe-integer warp2Tile bounds', () => {
    const seed = 0x3579_bdf1;

    // 1. Forward-overlapping outWx / outWy views over xs / ys in BOTH WASM (>8,192 chunk) and TS fallback.
    const nWasm = 9000;
    const refX = new Float64Array(nWasm);
    const refY = new Float64Array(nWasm);
    for (let i = 0; i < nWasm; i++) {
      refX[i] = (i - 4500) * 0.137;
      refY[i] = ((i % 97) - 48) * 0.271;
    }
    const expVal = new Float64Array(nWasm);
    const expWx = new Float64Array(nWasm);
    const expWy = new Float64Array(nWasm);
    warp2Batch(seed, refX, refY, O_TORUS, 1.15, expVal, expWx, expWy);

    // WASM chunked: outWx forward-overlaps xs, outWy forward-overlaps ys across chunk boundary 8,192.
    const xShared = new Float64Array(nWasm + 4);
    const yShared = new Float64Array(nWasm + 4);
    xShared.set(refX, 0);
    yShared.set(refY, 0);
    const gotVal = new Float64Array(nWasm);
    const gotWx = xShared.subarray(2, nWasm + 2);
    const gotWy = yShared.subarray(3, nWasm + 3);
    warp2Batch(
      seed,
      xShared.subarray(0, nWasm),
      yShared.subarray(0, nWasm),
      O_TORUS,
      1.15,
      gotVal,
      gotWx,
      gotWy,
    );
    for (const i of [0, 1, 2, 8191, 8192, 8193, 8194, 8999]) {
      expect(sameBits(gotVal[i] as number, expVal[i] as number), `wasm alias val ${i}`).toBe(true);
      expect(sameBits(gotWx[i] as number, expWx[i] as number), `wasm alias wx ${i}`).toBe(true);
      expect(sameBits(gotWy[i] as number, expWy[i] as number), `wasm alias wy ${i}`).toBe(true);
    }

    // TS fallback (workerd): small batch where outWx aliases xs and outWy aliases ys at offset +1.
    const nSmall = 64;
    const smallX = refX.slice(0, nSmall);
    const smallY = refY.slice(0, nSmall);
    setNoiseWasmFallbackForTest(true);
    try {
      const fbXShared = new Float64Array(nSmall + 2);
      const fbYShared = new Float64Array(nSmall + 2);
      fbXShared.set(smallX, 0);
      fbYShared.set(smallY, 0);
      const fbVal = new Float64Array(nSmall);
      const fbWx = fbXShared.subarray(1, nSmall + 1);
      const fbWy = fbYShared.subarray(1, nSmall + 1);
      warp2Batch(
        seed,
        fbXShared.subarray(0, nSmall),
        fbYShared.subarray(0, nSmall),
        O_TORUS,
        1.15,
        fbVal,
        fbWx,
        fbWy,
      );
      for (let i = 0; i < nSmall; i++) {
        expect(sameBits(fbVal[i] as number, expVal[i] as number), `ts alias val ${i}`).toBe(true);
        expect(sameBits(fbWx[i] as number, expWx[i] as number), `ts alias wx ${i}`).toBe(true);
        expect(sameBits(fbWy[i] as number, expWy[i] as number), `ts alias wy ${i}`).toBe(true);
      }
    } finally {
      setNoiseWasmFallbackForTest(false);
    }

    // 2. [2^63, 2^64) period + |x| >= 2^52 falls back cleanly instead of overflowing i64.shl in WASM.
    const period63: Octaves = {
      octaves: 1,
      lacunarity: 2,
      gain: 0.5,
      firstPeriodX: 1.5 * 2 ** 63 + 2 ** 12,
      firstPeriodY: 0,
    };
    const bigX = 1.25 * 2 ** 64 + 2 ** 13;
    const wOut = new Float64Array(3);
    const tOut = new Float64Array(3);
    warp2Wasm(seed, bigX, 0.5, period63, 0.75, wOut);
    warp2(seed, bigX, 0.5, period63, 0.75, tOut);
    for (let k = 0; k < 3; k++) {
      expect(sameBits(wOut[k] as number, tOut[k] as number), `period63 scalar k=${k}`).toBe(true);
    }
    const pBatchWx = new Float64Array(2);
    const pBatchWy = new Float64Array(2);
    const pBatchVal = warp2Batch(
      seed,
      new Float64Array([bigX, -bigX]),
      new Float64Array([0.5, -1.25]),
      period63,
      0.75,
      undefined,
      pBatchWx,
      pBatchWy,
    );
    warp2(seed, -bigX, -1.25, period63, 0.75, tOut);
    expect(sameBits(pBatchVal[1] as number, tOut[0] as number)).toBe(true);
    expect(sameBits(pBatchWx[1] as number, tOut[1] as number)).toBe(true);
    expect(sameBits(pBatchWy[1] as number, tOut[2] as number)).toBe(true);

    const pTileWx = new Float64Array(2);
    const pTileWy = new Float64Array(2);
    const pTileVal = warp2Tile(
      seed,
      bigX,
      0.5,
      2 ** 13,
      0.25,
      2,
      1,
      period63,
      0.75,
      undefined,
      pTileWx,
      pTileWy,
    );
    warp2(seed, bigX + 2 ** 13, 0.5, period63, 0.75, tOut);
    expect(sameBits(pTileVal[1] as number, tOut[0] as number)).toBe(true);
    expect(sameBits(pTileWx[1] as number, tOut[1] as number)).toBe(true);
    expect(sameBits(pTileWy[1] as number, tOut[2] as number)).toBe(true);

    // 3. warp2Tile rejects non-safe-integer width/height even when width * height === 0.
    expect(() => warp2Tile(seed, 0, 0, 1, 1, 1e20, 0, O_RING, 1)).toThrow(RangeError);
    expect(() => warp2Tile(seed, 0, 0, 1, 1, 0, 1e20, O_RING, 1)).toThrow(RangeError);
  });

  it('resumes TS fallback from failing chunk on mid-batch in-place warp2Batch error and scratch-view OOM', async () => {
    const seed = 0x3579_bdf1;
    const n = 9000;
    const origInstance = WebAssembly.Instance;
    let warpCalls = 0;
    WebAssembly.Instance = new Proxy(origInstance, {
      construct(target, args, newTarget) {
        const inst = Reflect.construct(target, args, newTarget) as WebAssembly.Instance;
        const rawExports = inst.exports as Record<string, unknown>;
        const wrappedExports: Record<string, unknown> = { ...rawExports };
        if (typeof rawExports.eval_warp_batch === 'function') {
          const origFn = rawExports.eval_warp_batch as (...a: unknown[]) => unknown;
          wrappedExports.eval_warp_batch = (...callArgs: unknown[]) => {
            warpCalls++;
            if (warpCalls === 2) throw new Error('Simulated mid-batch warp WASM trap');
            return origFn(...callArgs);
          };
        }
        return { exports: wrappedExports } as unknown as WebAssembly.Instance;
      },
    });
    try {
      vi.resetModules();
      const fresh = await import('./runtime.ts');
      const xOrig = Float64Array.from({ length: n }, (_, i) => (i - 4500) * 0.13);
      const yOrig = Float64Array.from({ length: n }, (_, i) => ((i % 89) - 44) * 0.19);
      const xInPlace = new Float64Array(xOrig);
      fresh.warp2Batch(seed, xInPlace, yOrig, O_RING, 1.1, xInPlace);
      const ref = new Float64Array(3);
      for (const i of [0, 1, 4096, 8191, 8192, 8193, n - 1]) {
        warp2(seed, xOrig[i] as number, yOrig[i] as number, O_RING, 1.1, ref);
        expect(sameBits(xInPlace[i] as number, ref[0] as number), `warp in-place ${i}`).toBe(true);
      }
    } finally {
      WebAssembly.Instance = origInstance;
      vi.resetModules();
    }

    // Scratch-view OOM falls back cleanly to bit-identical TS for warp2Batch and warp2Tile.
    const origFloat64Array = globalThis.Float64Array;
    globalThis.Float64Array = new Proxy(origFloat64Array, {
      construct(target, args, newTarget) {
        if (args.length === 3 && args[1] === 5632 && args[2] === 3) {
          throw new RangeError('Simulated warp scratch view OOM');
        }
        return Reflect.construct(target, args, newTarget);
      },
    });
    try {
      vi.resetModules();
      const fresh = await import('./runtime.ts');
      const ref = new origFloat64Array(3);
      warp2(seed, 0.5, -1.25, O_TORUS, 0.75, ref);
      const tile = fresh.warp2Tile(seed, 0.5, -1.25, 0.25, 0.25, 2, 2, O_TORUS, 0.75);
      expect(sameBits(tile[0] as number, ref[0] as number)).toBe(true);
      const batch = fresh.warp2Batch(
        seed,
        new origFloat64Array([0.5]),
        new origFloat64Array([-1.25]),
        O_TORUS,
        0.75,
      );
      expect(sameBits(batch[0] as number, ref[0] as number)).toBe(true);
    } finally {
      globalThis.Float64Array = origFloat64Array;
      vi.resetModules();
    }
  });
});
