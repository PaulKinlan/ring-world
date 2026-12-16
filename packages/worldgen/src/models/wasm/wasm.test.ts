// Bit-exact IEEE-754 parity and @arcward/perfkit measureBudget speedup verification for
// the hand-written WAT model-sites layout & candidate kernel (issue #736).
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { type Condition, type ModelSite, type TileKey, tilesAround } from '@arcward/core';
import { measureBudget } from '@arcward/perfkit';
import { presets, ringSpecFromName } from '@arcward/ringspec';
import { Pcg32, seedFromName } from '@arcward/rng';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { ringContext } from '../../context/ring-context.ts';
import {
  clusterChanceAt,
  clusterChanceBatch,
  MODEL_SITE_CELL_M,
  MODEL_SITE_MAX_LEVEL,
  modelSitesFor,
  settlementBeltAt,
} from '../sites.ts';
import { SITES_KERNEL_WASM_B64 } from './bytes.ts';
import {
  disposeSitesWasmInstance,
  getSitesWasmBytes,
  getSitesWasmModule,
  hasSitesWasmSupport,
  setForceSitesTsFallback,
} from './runtime.ts';

const wasmDir = dirname(fileURLToPath(import.meta.url));
const CONDITIONS: readonly Condition[] = ['pristine', 'weathered', 'failing', 'wrecked'];

function expectSitesBitIdentical(a: readonly ModelSite[], b: readonly ModelSite[]): void {
  expect(a.length).toBe(b.length);
  for (let i = 0; i < a.length; i++) {
    const sa = a[i] as ModelSite;
    const sb = b[i] as ModelSite;
    expect(sa.modelKind).toBe(sb.modelKind);
    expect(sa.seed).toBe(sb.seed);
    expect(Object.is(sa.pos.ts0, sb.pos.ts0)).toBe(true);
    expect(Object.is(sa.pos.s, sb.pos.s)).toBe(true);
    expect(Object.is(sa.pos.u, sb.pos.u)).toBe(true);
    expect(Object.is(sa.pos.h, sb.pos.h)).toBe(true);
    expect(Object.is(sa.yawRad, sb.yawRad)).toBe(true);
    expect(Object.is(sa.scale, sb.scale)).toBe(true);
  }
}

describe('sites-kernel WAT/WASM module', () => {
  afterEach(() => {
    setForceSitesTsFallback(false);
  });

  it('is valid, <= 4,096 B, zero-import, and byte-identical to sites-kernel.wasm', () => {
    const runtimeBytes = getSitesWasmBytes();
    const diskBytes = new Uint8Array(readFileSync(join(wasmDir, 'sites-kernel.wasm')));
    expect(runtimeBytes.byteLength).toBeGreaterThan(0);
    expect(runtimeBytes.byteLength).toBeLessThanOrEqual(4096);
    expect(Buffer.compare(runtimeBytes, diskBytes)).toBe(0);

    const decoded = Buffer.from(SITES_KERNEL_WASM_B64, 'base64');
    expect(Buffer.compare(runtimeBytes, decoded)).toBe(0);

    expect(WebAssembly.validate(runtimeBytes)).toBe(true);
    const mod = getSitesWasmModule();
    expect(mod).not.toBeNull();
    if (mod) {
      expect(WebAssembly.Module.imports(mod)).toEqual([]);
      expect(hasSitesWasmSupport()).toBe(true);
    }
  });

  it('matches pure-TS settlementBeltAt, clusterChanceAt, and clusterChanceBatch bit-for-bit', () => {
    const batchN = 512;
    const csList = new Int32Array(batchN);
    const cuList = new Int32Array(batchN);
    const wasmBatch = new Float64Array(batchN);
    const tsBatch = new Float64Array(batchN);
    const rng = new Pcg32(seedFromName('sites-chance-parity'));

    for (const preset of Object.keys(presets)) {
      const baseSpec = ringSpecFromName(`sites-parity-${preset}`, presets[preset]).spec;
      for (const condition of CONDITIONS) {
        const ctx = ringContext({ ...baseSpec, condition });
        const cells = tilesAround(5, ctx.spec.circumferenceM);
        const maxCu = Math.ceil(ctx.halfWidthM / MODEL_SITE_CELL_M) + 1;

        for (let i = 0; i < 40; i++) {
          const sAbs =
            i === 0
              ? 0
              : i === 1
                ? ctx.spec.circumferenceM
                : i === 2
                  ? -MODEL_SITE_CELL_M
                  : i === 3
                    ? Number.NaN
                    : i === 4
                      ? 1e308
                      : rng.nextFloat() * ctx.spec.circumferenceM * 1.5 -
                        ctx.spec.circumferenceM * 0.25;
          setForceSitesTsFallback(false);
          const wb = settlementBeltAt(ctx, sAbs);
          setForceSitesTsFallback(true);
          const tb = settlementBeltAt(ctx, sAbs);
          expect(Object.is(wb, tb)).toBe(true);
        }

        if (condition === 'wrecked' || preset === 'great') {
          for (let i = 0; i < batchN; i++) {
            csList[i] = Math.floor(rng.nextFloat() * cells * 1.4 - cells * 0.2);
            cuList[i] = Math.floor(rng.nextFloat() * maxCu * 2.2 - maxCu * 1.1);
          }
          csList[0] = -1;
          csList[1] = cells;
          cuList[0] = 0;

          setForceSitesTsFallback(false);
          clusterChanceBatch(ctx, csList, cuList, batchN, wasmBatch);
          setForceSitesTsFallback(true);
          clusterChanceBatch(ctx, csList, cuList, batchN, tsBatch);

          for (let i = 0; i < batchN; i++) {
            expect(Object.is(wasmBatch[i], tsBatch[i])).toBe(true);
            if (i < 48) {
              setForceSitesTsFallback(false);
              const wSingle = clusterChanceAt(ctx, csList[i] as number, cuList[i] as number);
              expect(Object.is(wSingle, tsBatch[i])).toBe(true);
            }
          }
        }
      }
    }

    // Extreme / non-finite / negative zero / degenerate RingContext guards
    const smallCtx = ringContext({
      ...ringSpecFromName('sites-edge', presets.small).spec,
      condition: 'wrecked',
    });
    for (const [cs, cu] of [
      [-0, -0],
      [Number.NaN, 0],
      [0, Number.POSITIVE_INFINITY],
      [1e308, 0],
      [-1, 0],
    ] as const) {
      setForceSitesTsFallback(false);
      const wc = clusterChanceAt(smallCtx, cs, cu);
      setForceSitesTsFallback(true);
      const tc = clusterChanceAt(smallCtx, cs, cu);
      expect(Object.is(wc, tc)).toBe(true);
    }
  });

  it('matches pure-TS modelSitesFor bit-for-bit across presets, conditions, wrap seams, and levels 0..7', () => {
    for (const preset of ['small', 'bishop', 'orbital', 'great'] as const) {
      const baseSpec = ringSpecFromName(`sites-tile-${preset}`, presets[preset]).spec;
      for (const condition of CONDITIONS) {
        const ctx = ringContext({ ...baseSpec, condition });
        for (let level = 0; level <= MODEL_SITE_MAX_LEVEL; level++) {
          const n = tilesAround(level, ctx.spec.circumferenceM);
          const keys: TileKey[] = [
            { level, ts: 0, tu: 0 },
            { level, ts: n - 1, tu: -1 },
            { level, ts: -1, tu: 0 },
            { level, ts: n + 3, tu: 1 },
            { level, ts: Math.floor(n * 0.37), tu: 0 },
            { level, ts: Math.floor(n * 0.71), tu: -2 },
          ];
          for (const key of keys) {
            setForceSitesTsFallback(false);
            const wasmRes = modelSitesFor(ctx, key);
            setForceSitesTsFallback(true);
            const tsRes = modelSitesFor(ctx, key);
            expect(wasmRes.key).toEqual(tsRes.key);
            expectSitesBitIdentical(wasmRes.sites, tsRes.sites);
          }
        }
      }
    }
  });

  it('accelerates clusterChanceBatch and tile scanning via measureBudget', async () => {
    const ctx = ringContext({
      ...ringSpecFromName('sites-bench', presets.great).spec,
      condition: 'wrecked',
    });
    const batchN = 1024;
    const cells = tilesAround(5, ctx.spec.circumferenceM);
    const rng = new Pcg32(seedFromName('sites-bench-rng'));
    const csList = new Int32Array(batchN);
    const cuList = new Int32Array(batchN);
    const out = new Float64Array(batchN);
    for (let i = 0; i < batchN; i++) {
      csList[i] = Math.floor(rng.nextFloat() * cells);
      cuList[i] = Math.floor(rng.nextFloat() * 8) - 4;
    }

    let sink = 0;
    const mBatchTs = await measureBudget(
      () => {
        setForceSitesTsFallback(true);
        clusterChanceBatch(ctx, csList, cuList, batchN, out);
        sink += out[0] as number;
      },
      { rounds: 6, warmups: 2, pauseMs: 10 },
    );
    const mBatchWasm = await measureBudget(
      () => {
        setForceSitesTsFallback(false);
        clusterChanceBatch(ctx, csList, cuList, batchN, out);
        sink += out[0] as number;
      },
      { rounds: 8, warmups: 2, pauseMs: 10 },
    );
    setForceSitesTsFallback(false);

    const tileKeys: TileKey[] = [];
    const l7Around = tilesAround(7, ctx.spec.circumferenceM);
    for (let i = 0; i < 64; i++) {
      tileKeys.push({ level: 7, ts: (i * 137) % l7Around, tu: (i % 4) - 2 });
    }
    const mTilesTs = await measureBudget(
      () => {
        setForceSitesTsFallback(true);
        for (let i = 0; i < tileKeys.length; i++) {
          sink += modelSitesFor(ctx, tileKeys[i] as TileKey).sites.length;
        }
      },
      { rounds: 5, warmups: 2, pauseMs: 10 },
    );
    const mTilesWasm = await measureBudget(
      () => {
        setForceSitesTsFallback(false);
        for (let i = 0; i < tileKeys.length; i++) {
          sink += modelSitesFor(ctx, tileKeys[i] as TileKey).sites.length;
        }
      },
      { rounds: 6, warmups: 2, pauseMs: 10 },
    );
    setForceSitesTsFallback(false);

    const mScalarTs = await measureBudget(
      () => {
        setForceSitesTsFallback(true);
        for (let i = 0; i < 512; i++) {
          sink += clusterChanceAt(ctx, csList[i] as number, cuList[i] as number);
        }
      },
      { rounds: 5, warmups: 2, pauseMs: 10 },
    );
    const mScalarWasm = await measureBudget(
      () => {
        setForceSitesTsFallback(false);
        for (let i = 0; i < 512; i++) {
          sink += clusterChanceAt(ctx, csList[i] as number, cuList[i] as number);
        }
      },
      { rounds: 6, warmups: 2, pauseMs: 10 },
    );
    setForceSitesTsFallback(false);

    const batchSpeedup = mBatchTs.ms / Math.max(1e-6, mBatchWasm.ms);
    const scalarSpeedup = mScalarTs.ms / Math.max(1e-6, mScalarWasm.ms);
    const tilesSpeedup = mTilesTs.ms / Math.max(1e-6, mTilesWasm.ms);

    console.log(
      `[sites-wasm] clusterChanceBatch(1024): TS=${mBatchTs.ms.toFixed(4)}ms -> WASM=${mBatchWasm.ms.toFixed(4)}ms (${batchSpeedup.toFixed(2)}x, factor=${mBatchWasm.runnerFactor.toFixed(2)})`,
    );
    console.log(
      `[sites-wasm] clusterChanceAt(512 scalar): TS=${mScalarTs.ms.toFixed(4)}ms -> WASM=${mScalarWasm.ms.toFixed(4)}ms (${scalarSpeedup.toFixed(2)}x, factor=${mScalarWasm.runnerFactor.toFixed(2)})`,
    );
    console.log(
      `[sites-wasm] modelSitesFor(64x L7): TS=${mTilesTs.ms.toFixed(4)}ms -> WASM=${mTilesWasm.ms.toFixed(4)}ms (${tilesSpeedup.toFixed(2)}x, factor=${mTilesWasm.runnerFactor.toFixed(2)})`,
    );

    // Real budget: clusterChanceBatch(1024) <= 0.5 ms; Rule 9 10x CI cap = 5.0 ms.
    expect(mBatchWasm.normalisedMs).toBeLessThan(5.0);
    // Real budget: 64 L7 modelSitesFor calls <= 10.0 ms; Rule 9 10x CI cap = 100.0 ms.
    expect(mTilesWasm.normalisedMs).toBeLessThan(100.0);
    expect(Number.isFinite(sink)).toBe(true);
  });

  it('uses fixed-width SIMD (v128 > 0, relaxed == 0) and releases/re-instantiates idle instance', () => {
    const wat = readFileSync(join(wasmDir, 'sites-kernel.wat'), 'utf8');
    const v128Ops = wat.match(/\b(?:v128|i32x4|i64x2|f32x4|f64x2)\.[a-z0-9_]+/g) ?? [];
    const relaxedOps = wat.match(/\b[a-z0-9_]+\.relaxed_[a-z0-9_]+/g) ?? [];
    expect(v128Ops.length).toBeGreaterThan(0);
    expect(relaxedOps.length).toBe(0);

    const ctx = ringContext({
      ...ringSpecFromName('sites-idle', presets.small).spec,
      condition: 'wrecked',
    });
    vi.useFakeTimers();
    try {
      disposeSitesWasmInstance();
      const mod = getSitesWasmModule();
      expect(mod).not.toBeNull();
      const OrigInstance = WebAssembly.Instance;
      let instCount = 0;
      const spy = vi.spyOn(WebAssembly, 'Instance').mockImplementation(function MockInstance(
        m: WebAssembly.Module,
        imports?: WebAssembly.Imports,
      ) {
        if (m === mod) instCount++;
        return new OrigInstance(m, imports);
      } as unknown as typeof WebAssembly.Instance);
      try {
        const a = modelSitesFor(ctx, { level: 5, ts: 0, tu: 0 });
        expect(instCount).toBe(1);
        vi.advanceTimersByTime(500);
        const b = modelSitesFor(ctx, { level: 5, ts: 0, tu: 0 });
        expect(instCount).toBe(1);
        expectSitesBitIdentical(b.sites, a.sites);
        vi.advanceTimersByTime(1000);
        const c = modelSitesFor(ctx, { level: 5, ts: 0, tu: 0 });
        expect(instCount).toBe(2);
        expectSitesBitIdentical(c.sites, a.sites);
      } finally {
        spy.mockRestore();
      }
    } finally {
      vi.useRealTimers();
      disposeSitesWasmInstance();
    }
  });
});
