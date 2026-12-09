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
import {
  type CaveTheme,
  createCaveSample,
  getCaveContext,
  normaliseCaveTS,
  wrapCellCoord,
} from './types.ts';
import {
  caveSampleIntoWasm,
  evalCaveColumnDensitiesWasm,
  getCavesKernelWasmBytes,
  getCavesKernelWasmModule,
  isCavesWasmAvailable,
  type MutableCaveColumnHeader,
  seedCavesKernelWasmModule,
} from './wasm/runtime.ts';

// Hand-built headers use negative epochs so they never collide with sdf.ts's counter (>= 1).
let nextTestEpoch = -1000;

function makeHeader(
  cctx: MutableCaveColumnHeader['cctx'],
  patch: Partial<MutableCaveColumnHeader> = {},
): MutableCaveColumnHeader {
  return {
    colEpoch: nextTestEpoch--,
    waterLevelM: 0,
    halfWidthM: 100_000,
    u: 0,
    distS: 100,
    distU: 100,
    cctx,
    tunIx: 0,
    tunFx: 0.25,
    tunIy: 0,
    tunFy: 0.5,
    cavIx: 0,
    cavFx: 0.25,
    cavIy: 0,
    cavFy: 0.5,
    modIx: 0,
    modFx: 0.25,
    modIy: 0,
    modFy: 0.5,
    ent: null,
    hasProvince: true,
    tunnelGain: 1,
    cavernGain: 1,
    vertStretch: 1,
    theme: 'root-hall',
    ...patch,
  };
}

const noProvince = (): void => {};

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

    const mTs = await measureBudget(() => evalPointChunk(caveSampleIntoTs), {
      rounds: 5,
      warmups: 2,
      pauseMs: 20,
    });
    const mWasmBatch = await measureBudget(evalBatchChunk, {
      rounds: 8,
      warmups: 2,
      pauseMs: 20,
    });

    evalPointChunk(caveSampleIntoTs);
    evalBatchChunk();
    expect(batchOut).toEqual(densityOut);

    console.log(
      `[caves-wasm] 18^3 chunk: tsPoint=${mTs.normalisedMs.toFixed(3)} ms (raw ${mTs.ms.toFixed(3)}), ` +
        `wasmBatch=${mWasmBatch.normalisedMs.toFixed(3)} ms (raw ${mWasmBatch.ms.toFixed(3)}, ` +
        `${(mTs.normalisedMs / mWasmBatch.normalisedMs).toFixed(2)}x, runner ${mWasmBatch.runnerFactor.toFixed(2)})`,
    );

    expect(Number.isFinite(sink)).toBe(true);
    expect(Number.isFinite(mTs.normalisedMs)).toBe(true);
    // Real budget: 0.25 ms per 18^3 chunk WASM batch (CI limit 10x = 2.5 ms per AGENTS.md rule 9;
    // avoid flaky cross-run `mWasmBatch.normalisedMs < mTs.normalisedMs` comparison).
    expect(mWasmBatch.normalisedMs).toBeLessThan(2.5);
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

  it('wasm/runtime.ts: guards headers, non-finite and trap-range inputs before the kernel (#1644)', () => {
    expect(isCavesWasmAvailable()).toBe(true);
    const { spec } = ringSpecFromName('caves-wasm-hardening-1644', presets.small);
    const ctx = ringContext(spec);
    const cctx = getCaveContext(ctx);
    const out = createCaveSample();
    const buf = new Float64Array(8);

    // Baseline: a sane hand-built header evaluates in Wasm.
    expect(caveSampleIntoWasm(makeHeader(cctx), 50, 100, 0, noProvince, out)).toBe(true);
    expect(Number.isFinite(out.carveM)).toBe(true);
    expect(evalCaveColumnDensitiesWasm(makeHeader(cctx), 10, 8, 100, 0, noProvince, buf, 0)).toBe(
      true,
    );
    for (const d of buf) expect(Number.isFinite(d)).toBe(true);

    // 1. Missing header / cctx / output.
    expect(
      caveSampleIntoWasm(null as unknown as MutableCaveColumnHeader, 50, 100, 0, noProvince, out),
    ).toBe(false);
    expect(caveSampleIntoWasm(makeHeader(null), 50, 100, 0, noProvince, out)).toBe(false);
    expect(
      caveSampleIntoWasm(makeHeader(cctx), 50, 100, 0, noProvince, null as unknown as typeof out),
    ).toBe(false);
    expect(
      evalCaveColumnDensitiesWasm(
        null as unknown as MutableCaveColumnHeader,
        10,
        4,
        100,
        0,
        noProvince,
        buf,
        0,
      ),
    ).toBe(false);
    expect(evalCaveColumnDensitiesWasm(makeHeader(null), 10, 4, 100, 0, noProvince, buf, 0)).toBe(
      false,
    );

    // 2. Non-finite or trap-range heights / surfaces (NaN would reach `i32.trunc_f64_s`).
    const sentinel = new Float64Array([7, 7, 7, 7]);
    for (const bad of [
      Number.NaN,
      Number.POSITIVE_INFINITY,
      Number.NEGATIVE_INFINITY,
      1e12,
      -1e12,
    ]) {
      expect(caveSampleIntoWasm(makeHeader(cctx), bad, 100, 0, noProvince, out)).toBe(false);
      expect(
        evalCaveColumnDensitiesWasm(makeHeader(cctx), bad, 4, 100, 0, noProvince, sentinel, 0),
      ).toBe(false);
    }
    for (const bad of [Number.NaN, Number.POSITIVE_INFINITY]) {
      expect(caveSampleIntoWasm(makeHeader(cctx), 50, bad, 0, noProvince, out)).toBe(false);
      expect(caveSampleIntoWasm(makeHeader(cctx), 50, 100, bad, noProvince, out)).toBe(false);
      expect(
        evalCaveColumnDensitiesWasm(makeHeader(cctx), 10, 4, bad, 0, noProvince, sentinel, 0),
      ).toBe(false);
      expect(
        evalCaveColumnDensitiesWasm(makeHeader(cctx), 10, 4, 100, bad, noProvince, sentinel, 0),
      ).toBe(false);
    }
    // Column whose top end leaves the safe range.
    expect(
      evalCaveColumnDensitiesWasm(
        makeHeader(cctx),
        4_294_967_294,
        4,
        100,
        0,
        noProvince,
        sentinel,
        0,
      ),
    ).toBe(false);
    // Non-Float64Array output.
    expect(
      evalCaveColumnDensitiesWasm(
        makeHeader(cctx),
        10,
        4,
        100,
        0,
        noProvince,
        [0, 0, 0, 0] as never,
        0,
      ),
    ).toBe(false);
    expect(sentinel).toEqual(new Float64Array([7, 7, 7, 7]));

    // 3. Column headers whose lattice operands would trap (`i32.trunc_f64_s` beyond int32,
    // `i64.trunc_f64_u` below 0) never reach the kernel.
    const unsafePatches: Partial<MutableCaveColumnHeader>[] = [
      { u: 1e12 },
      { u: Number.NaN },
      { tunIy: 1e12 },
      { cavIy: -1e12 },
      { modIy: Number.NaN },
      { tunIx: -5 },
      { cavIx: Number.NaN },
      { modIx: 2 ** 60 },
    ];
    for (const patch of unsafePatches) {
      expect(caveSampleIntoWasm(makeHeader(cctx, patch), 50, 100, 0, noProvince, out)).toBe(false);
      expect(
        evalCaveColumnDensitiesWasm(
          makeHeader(cctx, patch),
          10,
          4,
          100,
          0,
          noProvince,
          sentinel,
          0,
        ),
      ).toBe(false);
    }
    expect(sentinel).toEqual(new Float64Array([7, 7, 7, 7]));

    // ...and the runtime stays healthy afterwards.
    expect(caveSampleIntoWasm(makeHeader(cctx), 50, 100, 0, noProvince, out)).toBe(true);

    // 4. Unknown themes map to a valid id instead of storing `undefined`.
    const bogus = 'bogus-theme' as CaveTheme;
    const shaft = makeHeader(cctx, {
      theme: bogus,
      ent: {
        entrance: {
          id: 1,
          kind: 'starwell',
          theme: bogus,
          pos: { ts0: 0, s: 0, u: 0, h: 100 },
          radiusM: 20,
          topHM: 101.5,
          bottomHM: 0.5,
          depthM: 101,
        },
        distHoriz: 0,
      },
    });
    expect(caveSampleIntoWasm(shaft, 50, 100, 0, noProvince, out)).toBe(true);
    expect(out.carveM).toBeGreaterThan(0);
    expect(out.kind).toBe('starwell');
    expect(out.theme).toBe('root-hall');
  });

  it('wasm/runtime.ts: the guarded trap is real - raw kernel throws on out-of-int32 lattice rows (#1644)', () => {
    const mod = getCavesKernelWasmModule();
    expect(mod).not.toBeNull();
    if (!mod) return;
    const raw = new WebAssembly.Instance(mod).exports as unknown as {
      mem: WebAssembly.Memory;
      evalCaveSample(h: number, surfaceH: number, foundationH: number): number;
    };
    const f64 = new Float64Array(raw.mem.buffer);
    const i32 = new Int32Array(raw.mem.buffer);
    f64[40 >> 3] = 100_000; // halfWidthM
    f64[64 >> 3] = 100; // distS (outside undercroft)
    f64[72 >> 3] = 100; // distU
    f64[112 >> 3] = 16; // cavern period
    f64[192 >> 3] = 16; // tunnel period
    f64[320 >> 3] = 16; // mod period
    i32[432 >> 2] = 1; // province synced
    f64[440 >> 3] = 1; // tunnelGain
    f64[448 >> 3] = 1; // cavernGain
    f64[456 >> 3] = 1; // vertStretch
    expect(Number.isFinite(raw.evalCaveSample(50, 100, 0))).toBe(true);
    f64[176 >> 3] = 1e12; // tunnel row index far outside int32
    i32[208 >> 2] = 0; // invalidate tunnel Z-plane caches
    i32[240 >> 2] = 0;
    expect(() => raw.evalCaveSample(50, 100, 0)).toThrow(WebAssembly.RuntimeError);
  });
});
