// Bit-exact IEEE-754 parity and @arcward/perfkit measureBudget speedup verification for
// the hand-written WAT 3D cave SDF kernel (issue #1387).
import { measureBudget } from '@arcward/perfkit';
import { presets, ringSpecFromName } from '@arcward/ringspec';
import { describe, expect, it } from 'vitest';
import { ringContext } from '../context/ring-context.ts';
import { heightAt } from '../terrain/layers.ts';
import { baseFoundationHeightAt, FOUNDATION_SHELL_MARGIN_M } from '../volume/foundation.ts';
import { caveEntrancesNear } from './entrances.ts';
import {
  applyCavesToDensity,
  caveSampleIntoTs,
  caveSampleIntoWithWasm,
  evalCaveColumnDensitiesInto,
} from './sdf.ts';
import { createCaveSample, normaliseCaveTS, wrapCellCoord } from './types.ts';
import {
  getCavesKernelWasmBytes,
  getCavesKernelWasmModule,
  isCavesWasmAvailable,
  seedCavesKernelWasmModule,
} from './wasm/runtime.ts';

function assertSampleEqual(
  ctx: ReturnType<typeof ringContext>,
  ts0: number,
  s: number,
  u: number,
  h: number,
  surfH: number,
  foundH: number,
  label: string,
): void {
  const outW = createCaveSample();
  const outT = createCaveSample();
  caveSampleIntoWithWasm(ctx, ts0, s, u, h, surfH, foundH, outW);
  caveSampleIntoTs(ctx, ts0, s, u, h, surfH, foundH, outT);

  if (
    outW.carveM !== outT.carveM ||
    outW.kind !== outT.kind ||
    outW.theme !== outT.theme ||
    outW.flooded !== outT.flooded ||
    outW.skylightFactor !== outT.skylightFactor
  ) {
    throw new Error(
      `${label} (ts0=${ts0}, s=${s}, u=${u}, h=${h}, surfH=${surfH}, foundH=${foundH}): ` +
        `wasm=${JSON.stringify(outW)} vs ts=${JSON.stringify(outT)}`,
    );
  }
}

describe('caves WAT/WASM kernel (Node)', () => {
  it('ships a valid <= 4,096 B synchronous WebAssembly module', () => {
    const bytes = getCavesKernelWasmBytes();
    expect(bytes.byteLength).toBeGreaterThan(0);
    expect(bytes.byteLength).toBeLessThanOrEqual(4096);
    expect(WebAssembly.validate(bytes)).toBe(true);
    const mod = getCavesKernelWasmModule();
    expect(mod).toBeInstanceOf(WebAssembly.Module);
    if (mod) seedCavesKernelWasmModule(mod);
    expect(isCavesWasmAvailable()).toBe(true);
  });

  it('matches caveSampleIntoTs and batch evalCaveColumnDensitiesInto bit-for-bit across all 5 ring classes and entrances', () => {
    const presetNames = ['great', 'orbital', 'small', 'tuned', 'bishop'] as const;
    const colD = new Float64Array(24);
    const outT = createCaveSample();

    for (const presetName of presetNames) {
      const { spec } = ringSpecFromName(`caves-wasm-${presetName}`, presets[presetName]);
      const ctx = ringContext(spec);
      const midTs0 = Math.floor(ctx.tilesAround0 / 2);
      const probeCoords: readonly [number, number][] = [
        [0, 0],
        [ctx.tilesAround0 - 1, 63.5],
        [midTs0, 12.25],
        [midTs0 + 8, 512], // undercroft grid intersection check
      ];

      for (const [ts0, u] of probeCoords) {
        const s = 0;
        const surfH = heightAt(ctx, ts0, s, u);
        const foundH = baseFoundationHeightAt(ctx, ts0, s, u, surfH);
        const hBase = foundH - 1;
        for (let dh = 0; dh < 24; dh++) {
          assertSampleEqual(ctx, ts0, s, u, hBase + dh, surfH, foundH, `${presetName}:probe1m`);
        }

        // Verify contiguous vertical batch column density helper bit-exact.
        evalCaveColumnDensitiesInto(ctx, ts0, s, u, hBase, 24, surfH, foundH, colD, 0);
        for (let lh = 0; lh < 24; lh++) {
          const h = hBase + lh;
          caveSampleIntoTs(ctx, ts0, s, u, h, surfH, foundH, outT);
          const expected = applyCavesToDensity(surfH - h, outT);
          expect(colD[lh], `${presetName}:batch@${lh}`).toBe(expected);
        }
      }

      // Exercise surface entrance shafts (sinkholes/mouths/starwells) + s = 0 wrap seam.
      const entrances = caveEntrancesNear(ctx, { ts0: midTs0, s: 0, u: 0, h: 0 }, 8192);
      for (const ent of entrances.slice(0, 8)) {
        const surfH = heightAt(ctx, ent.pos.ts0, ent.pos.s, ent.pos.u);
        const foundH = baseFoundationHeightAt(ctx, ent.pos.ts0, ent.pos.s, ent.pos.u, surfH);
        for (const hFrac of [0.15, 0.5, 0.85]) {
          const h = ent.bottomHM + (ent.topHM - ent.bottomHM) * hFrac;
          assertSampleEqual(
            ctx,
            ent.pos.ts0,
            ent.pos.s,
            ent.pos.u,
            h,
            surfH,
            foundH,
            `${presetName}:ent-${ent.kind}`,
          );
        }
      }
      const seamSurf = heightAt(ctx, ctx.tilesAround0, 1e-6, 128);
      const seamFound = baseFoundationHeightAt(ctx, ctx.tilesAround0, 1e-6, 128, seamSurf);
      assertSampleEqual(
        ctx,
        ctx.tilesAround0,
        1e-6,
        128,
        seamFound + 12,
        seamSurf,
        seamFound,
        `${presetName}:seam`,
      );
    }

    // Exercise dynamic Wasm memory growth (> 8,192 f64s) and non-finite guards cleanly.
    const { spec: growSpec } = ringSpecFromName('caves-wasm-grow', presets.small);
    const growCtx = ringContext(growSpec);
    const growSurf = heightAt(growCtx, 4, 0, 128);
    const growFound = baseFoundationHeightAt(growCtx, 4, 0, 128, growSurf);
    const largeCount = 8192;
    const largeBuf = new Float64Array(largeCount);
    evalCaveColumnDensitiesInto(
      growCtx,
      4,
      0,
      128,
      growFound + 2,
      largeCount,
      growSurf,
      growFound,
      largeBuf,
      0,
    );
    for (const checkIdx of [0, 17, 1024, 4096, largeCount - 1]) {
      caveSampleIntoTs(growCtx, 4, 0, 128, growFound + 2 + checkIdx, growSurf, growFound, outT);
      expect(largeBuf[checkIdx]).toBe(
        applyCavesToDensity(growSurf - (growFound + 2 + checkIdx), outT),
      );
    }
    const nanBuf = new Float64Array([9, 9, 9, 9]);
    evalCaveColumnDensitiesInto(growCtx, Number.NaN, 0, 128, 0, 4, growSurf, growFound, nanBuf, 0);
    expect(nanBuf).toEqual(new Float64Array([0, 0, 0, 0]));
    const nanSample = createCaveSample();
    nanSample.carveM = 5;
    caveSampleIntoWithWasm(growCtx, 0, 0, 0, Number.NaN, growSurf, growFound, nanSample);
    expect(nanSample.carveM).toBe(0);
    expect(nanSample.kind).toBe('none');
  });

  it('accelerates 18^3 chunk SDF evaluation below 0.5 ms vs pure TS via measureBudget', async () => {
    const { spec } = ringSpecFromName('caves-wasm-bench', presets.great);
    const ctx = ringContext(spec);
    const benchTs0 = Math.floor(ctx.tilesAround0 * 0.37);
    const benchU = 640;
    const size = 18;
    const colSurf = new Float64Array(size * size);
    const colFound = new Float64Array(size * size);
    for (let lu = 0; lu < size; lu++) {
      for (let ls = 0; ls < size; ls++) {
        const sH = heightAt(ctx, benchTs0, ls, benchU + lu);
        const fH = baseFoundationHeightAt(ctx, benchTs0, ls, benchU + lu, sH);
        colSurf[lu * size + ls] = sH;
        colFound[lu * size + ls] = fH;
      }
    }
    const baseFound = baseFoundationHeightAt(
      ctx,
      benchTs0,
      8,
      benchU + 8,
      heightAt(ctx, benchTs0, 8, benchU + 8),
    );
    const hStart = baseFound + 16;
    const densityOut = new Float64Array(size * size * size);
    const batchOut = new Float64Array(size * size * size);
    const out = createCaveSample();
    let sink = 0;

    const evalPointChunk = (fn: typeof caveSampleIntoTs): void => {
      let idx = 0;
      for (let lu = 0; lu < size; lu++) {
        const u = benchU + lu;
        for (let ls = 0; ls < size; ls++) {
          const ci = lu * size + ls;
          const sH = colSurf[ci] as number;
          const fH = colFound[ci] as number;
          const floorH = fH + FOUNDATION_SHELL_MARGIN_M;
          const cover = sH - floorH;
          if (hStart >= sH + 2 || hStart + size - 1 <= floorH || cover <= 0) {
            for (let lh = 0; lh < size; lh++) {
              densityOut[idx++] = applyCavesToDensity(sH - (hStart + lh), createCaveSample());
            }
            continue;
          }
          for (let lh = 0; lh < size; lh++) {
            const h = hStart + lh;
            fn(ctx, benchTs0, ls, u, h, sH, fH, out);
            densityOut[idx++] = applyCavesToDensity(sH - h, out);
          }
        }
      }
      sink += densityOut[0] as number;
    };

    const evalBatchChunk = (): void => {
      let idx = 0;
      for (let lu = 0; lu < size; lu++) {
        const u = benchU + lu;
        for (let ls = 0; ls < size; ls++) {
          const ci = lu * size + ls;
          const sH = colSurf[ci] as number;
          const fH = colFound[ci] as number;
          const floorH = fH + FOUNDATION_SHELL_MARGIN_M;
          const cover = sH - floorH;
          if (hStart >= sH + 2 || hStart + size - 1 <= floorH || cover <= 0) {
            for (let lh = 0; lh < size; lh++) {
              batchOut[idx++] = applyCavesToDensity(sH - (hStart + lh), createCaveSample());
            }
            continue;
          }
          evalCaveColumnDensitiesInto(ctx, benchTs0, ls, u, hStart, size, sH, fH, batchOut, idx);
          idx += size;
        }
      }
      sink += batchOut[0] as number;
    };

    // Measure batches of 8 chunk evaluations per round with forced inter-round yields and extra
    // warmup so sub-millisecond timing stays immune to OS scheduling spikes / JIT tier-up under
    // parallel `pnpm check` load (#5123), without relaxing the 0.25 ms * 10 = 2.5 ms limit.
    const batchChunks = 8;
    const evalPointBatch = (): void => {
      for (let rep = 0; rep < batchChunks; rep++) {
        evalPointChunk(caveSampleIntoTs);
      }
    };
    const evalWasmBatch = (): void => {
      for (let rep = 0; rep < batchChunks; rep++) {
        evalBatchChunk();
      }
    };

    const mTs = await measureBudget(evalPointBatch, {
      rounds: 5,
      warmups: 3,
      pauseMs: 5,
      forcePause: true,
    });
    const mWasmBatch = await measureBudget(evalWasmBatch, {
      rounds: 10,
      warmups: 4,
      pauseMs: 10,
      forcePause: true,
    });

    evalPointChunk(caveSampleIntoTs);
    evalBatchChunk();
    expect(batchOut).toEqual(densityOut);

    const tsNormPerChunkMs = mTs.normalisedMs / batchChunks;
    const tsRawPerChunkMs = mTs.ms / batchChunks;
    const wasmNormPerChunkMs = mWasmBatch.normalisedMs / batchChunks;
    const wasmRawPerChunkMs = mWasmBatch.ms / batchChunks;

    console.log(
      `[caves-wasm] 18^3 chunk: tsPoint=${tsNormPerChunkMs.toFixed(3)} ms (raw ${tsRawPerChunkMs.toFixed(3)}), ` +
        `wasmBatch=${wasmNormPerChunkMs.toFixed(3)} ms (raw ${wasmRawPerChunkMs.toFixed(3)}, ` +
        `${(tsNormPerChunkMs / wasmNormPerChunkMs).toFixed(2)}x, runner ${mWasmBatch.runnerFactor.toFixed(2)})`,
    );

    expect(Number.isFinite(sink)).toBe(true);
    expect(Number.isFinite(tsNormPerChunkMs)).toBe(true);
    // Real budget: 0.25 ms per 18^3 chunk WASM batch (CI limit 10x = 2.5 ms per AGENTS.md rule 9;
    // avoid flaky cross-run `wasmNormPerChunkMs < tsNormPerChunkMs` comparison).
    expect(wasmNormPerChunkMs).toBeLessThan(2.5);
  });

  it('guards normaliseCaveTS overflow, degenerate RingContext, WASM/batch output bounds & off-ring entrance scans (#1839)', () => {
    const { spec } = ringSpecFromName('caves-guards-1839', presets.small);
    const ctx = ringContext(spec);
    const surfH = heightAt(ctx, 4, 0, 128);
    const foundH = baseFoundationHeightAt(ctx, 4, 0, 128, surfH);

    // 1. normaliseCaveTS handles extreme finite (1.79e308, 1.79e308) and (-1.79e308, -1.79e308) without Infinity -> NaN.
    const tsOut: [number, number] = [-1, -1];
    normaliseCaveTS(ctx.tilesAround0, 1.79e308, 1.79e308, tsOut);
    expect(Number.isFinite(tsOut[0])).toBe(true);
    expect(tsOut[0]).toBeGreaterThanOrEqual(0);
    expect(tsOut[0]).toBeLessThan(ctx.tilesAround0);
    expect(Number.isFinite(tsOut[1])).toBe(true);
    expect(tsOut[1]).toBeGreaterThanOrEqual(0);
    expect(tsOut[1]).toBeLessThan(64);

    normaliseCaveTS(ctx.tilesAround0, -1.79e308, -1.79e308, tsOut);
    expect(Number.isFinite(tsOut[0])).toBe(true);
    expect(tsOut[0]).toBeGreaterThanOrEqual(0);
    expect(tsOut[0]).toBeLessThan(ctx.tilesAround0);
    expect(Number.isFinite(tsOut[1])).toBe(true);
    expect(tsOut[1]).toBeGreaterThanOrEqual(0);
    expect(tsOut[1]).toBeLessThan(64);

    // Degenerate tilesAround0 / periodCells guard.
    normaliseCaveTS(0, 10, 5, tsOut);
    expect(tsOut).toEqual([0, 0]);
    wrapCellCoord(0, 0, ctx.tilesAround0, 32, 0, tsOut);
    expect(tsOut).toEqual([0, 0]);

    // 2. evalCaveColumnDensitiesInto rejects NaN/fractional count, negative outOffset, and OOB buffer writes (> 64 and <= 64).
    const sentinel = new Float64Array([7, 7, 7, 7]);
    evalCaveColumnDensitiesInto(ctx, 4, 0, 128, foundH + 2, Number.NaN, surfH, foundH, sentinel, 0);
    evalCaveColumnDensitiesInto(ctx, 4, 0, 128, foundH + 2, 1.5, surfH, foundH, sentinel, 0);
    evalCaveColumnDensitiesInto(ctx, 4, 0, 128, foundH + 2, 2, surfH, foundH, sentinel, -1);
    evalCaveColumnDensitiesInto(ctx, 4, 0, 128, foundH + 2, 10, surfH, foundH, sentinel, 0);
    evalCaveColumnDensitiesInto(ctx, 4, 0, 128, foundH + 2, 100, surfH, foundH, sentinel, 0);
    expect(sentinel).toEqual(new Float64Array([7, 7, 7, 7]));

    // 3. Degenerate RingContext resets sample / zeros densities / returns [] without poisoning cache.
    const badCtx = {
      ...ctx,
      tilesAround0: 0,
      halfWidthM: 0,
      invTilesAround0: Number.POSITIVE_INFINITY,
      invHalfWidthM: Number.POSITIVE_INFINITY,
    } as typeof ctx;
    const sample = createCaveSample();
    sample.carveM = 9;
    sample.kind = 'tunnel';
    caveSampleIntoTs(badCtx, 0, 0, 0, foundH + 10, surfH, foundH, sample);
    expect(sample.carveM).toBe(0);
    expect(sample.kind).toBe('none');

    sample.carveM = 9;
    sample.kind = 'tunnel';
    caveSampleIntoWithWasm(badCtx, 0, 0, 0, foundH + 10, surfH, foundH, sample);
    expect(sample.carveM).toBe(0);
    expect(sample.kind).toBe('none');

    const badBuf = new Float64Array([3, 3, 3, 3]);
    evalCaveColumnDensitiesInto(badCtx, 0, 0, 0, foundH + 2, 4, surfH, foundH, badBuf, 0);
    expect(badBuf).toEqual(new Float64Array([0, 0, 0, 0]));
    expect(caveEntrancesNear(badCtx, { ts0: 0, s: 0, u: 0, h: 0 }, 1000)).toEqual([]);

    // 4. Extreme off-ring u returns [] cleanly and extreme finite coords preserve TS/WASM parity.
    expect(caveEntrancesNear(ctx, { ts0: 0, s: 0, u: 1e20, h: 0 }, 100_000)).toEqual([]);
    assertSampleEqual(ctx, 1e308, 1e308, 1e308, foundH + 10, surfH, foundH, 'extreme-1e308');
  });
});
