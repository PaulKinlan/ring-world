// Zero-import <= 4,096 B, 0-ULP IEEE-754 parity, fallback resilience, and Rule-9 measureBudget
// benchmarks for `packages/worldgen/src/telescope/wasm/` (`#5268`).
import { execFileSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { type RingSpec, TILE_BASE_M } from '@arcward/core';
import { measureBudget } from '@arcward/perfkit';
import { cylinderPresets, presets, ringSpecFromName } from '@arcward/ringspec';
import { afterEach, beforeAll, describe, expect, it } from 'vitest';
import { type RingContext, ringContext } from '../../context/ring-context.ts';
import { ensureGeneratorForSpec } from '../../generators/lazy.ts';
import { setForceTerrainScalarTsFallback } from '../../terrain/wasm/scalar-runtime.ts';
import { clearTelescopeCache, telescopePatch } from '../patch.ts';
import type { TelescopePatch, TelescopePlace } from '../types.ts';
import { type TelescopeView, telescopeView } from '../view.ts';
import {
  getTelescopeBaseKernelWasmBytes,
  getTelescopeComposeKernelWasmBytes,
  isTelescopeWasmAvailable,
  setForceTelescopeWasmFallback,
} from './runtime.ts';

const wasmDir = dirname(fileURLToPath(import.meta.url));
const MAX_SYNC_WASM_BYTES = 4096;
const ALL_PRESETS = { ...presets, ...cylinderPresets } as Record<string, object>;
const ctxCache = new Map<string, RingContext>();

function ctxFor(preset: string, name = 'amber-hollow'): RingContext {
  const key = `${preset}/${name}`;
  let ctx = ctxCache.get(key);
  if (!ctx) {
    const spec =
      preset === 'amber-hollow'
        ? (ringSpecFromName('amber-hollow', {}).spec as RingSpec)
        : (ringSpecFromName(name, ALL_PRESETS[preset] as never).spec as RingSpec);
    ctx = ringContext(spec);
    ctxCache.set(key, ctx);
  }
  return ctx;
}

function posAt(ctx: RingContext, sFrac: number, uNorm: number): TelescopePlace {
  const x = sFrac * ctx.tilesAround0;
  const ts0 = Math.floor(x);
  return { ts0, s: (x - ts0) * TILE_BASE_M, u: uNorm * ctx.halfWidthM };
}

function assertPictureBitExact(
  label: string,
  actual: TelescopeView | TelescopePatch,
  expected: TelescopeView | TelescopePatch,
): void {
  expect(actual.size, `${label} size`).toBe(expected.size);
  expect(actual.carved, `${label} carved`).toBe(expected.carved);
  expect(Object.is(actual.minHeightM, expected.minHeightM), `${label} minHeightM`).toBe(true);
  expect(Object.is(actual.maxHeightM, expected.maxHeightM), `${label} maxHeightM`).toBe(true);

  const ha = new Uint32Array(
    actual.heights.buffer,
    actual.heights.byteOffset,
    actual.heights.length,
  );
  const hb = new Uint32Array(
    expected.heights.buffer,
    expected.heights.byteOffset,
    expected.heights.length,
  );
  for (let i = 0; i < ha.length; i++) {
    if (ha[i] !== hb[i]) {
      throw new Error(
        `${label} height bit mismatch at ${i}: wasm=${actual.heights[i]} (0x${ha[i]?.toString(16)}) vs ts=${expected.heights[i]} (0x${hb[i]?.toString(16)})`,
      );
    }
  }
  for (let i = 0; i < actual.cover.length; i++) {
    if (actual.cover[i] !== expected.cover[i]) {
      throw new Error(
        `${label} cover mismatch at ${i}: wasm=${actual.cover[i]} vs ts=${expected.cover[i]}`,
      );
    }
    if (actual.water[i] !== expected.water[i]) {
      throw new Error(
        `${label} water mismatch at ${i}: wasm=${actual.water[i]} vs ts=${expected.water[i]}`,
      );
    }
    if (actual.cloud[i] !== expected.cloud[i]) {
      throw new Error(
        `${label} cloud mismatch at ${i}: wasm=${actual.cloud[i]} vs ts=${expected.cloud[i]}`,
      );
    }
  }
  for (let i = 0; i < actual.albedo.length; i++) {
    if (actual.albedo[i] !== expected.albedo[i]) {
      throw new Error(
        `${label} albedo mismatch at ${i}: wasm=${actual.albedo[i]} vs ts=${expected.albedo[i]}`,
      );
    }
  }
}

beforeAll(async () => {
  for (const preset of ['oneillBanded', 'heavensRiver', 'islandThree', 'archipelago']) {
    if (ALL_PRESETS[preset]) {
      await ensureGeneratorForSpec(ctxFor(preset).spec);
    }
  }
});

afterEach(() => {
  setForceTelescopeWasmFallback(false);
  setForceTerrainScalarTsFallback(false);
  clearTelescopeCache();
});

describe('telescope WAT/WASM kernels (#5268)', () => {
  it('satisfies <= 4,096 B sync budget, zero WASM imports, and matches checked-in .wat sources', () => {
    expect(isTelescopeWasmAvailable()).toBe(true);
    const modules = [
      {
        file: 'telescope-base-kernel.wasm',
        wat: 'telescope-base-kernel.wat',
        bytes: getTelescopeBaseKernelWasmBytes(),
      },
      {
        file: 'telescope-compose-kernel.wasm',
        wat: 'telescope-compose-kernel.wat',
        bytes: getTelescopeComposeKernelWasmBytes(),
      },
    ];
    for (const m of modules) {
      expect(m.bytes.byteLength, `${m.file} sync cap`).toBeLessThanOrEqual(MAX_SYNC_WASM_BYTES);
      expect(WebAssembly.validate(m.bytes)).toBe(true);
      const compiled = new WebAssembly.Module(m.bytes);
      expect(WebAssembly.Module.imports(compiled), `${m.file} zero imports`).toEqual([]);
      const disk = new Uint8Array(readFileSync(join(wasmDir, m.file)));
      expect(Buffer.compare(Buffer.from(disk), Buffer.from(m.bytes))).toBe(0);
      const watSource = readFileSync(join(wasmDir, m.wat), 'utf8');
      expect(watSource, `${m.wat} uses Fixed-Width v128 f64x2 SIMD`).toContain('f64x2.');
      expect(watSource, `${m.wat} forbids Relaxed SIMD`).not.toContain('relaxed_');
    }
    const out = execFileSync(process.execPath, [join(wasmDir, 'build.ts'), '--check'], {
      encoding: 'utf8',
    });
    expect(out).toContain('OK:');
  });

  it('matches pure-TS telescopeView bit-for-bit (0 ULP) across presets, fine/far scales, seams & rim edges', () => {
    const cases: [string, TelescopePlace, number, number][] = [
      ['amber-hollow', { ts0: 9_000_000, s: 17.5, u: 1_234_567 }, 2_000_000, 100],
      ['amber-hollow', { ts0: 1_000_000, s: 0, u: 0 }, 900_000, 42_000],
      ['amber-hollow', { ts0: 9_000_000, s: 3, u: 40_000 }, 4_000, 1_500],
      ['tuned', { ts0: 500_000, s: 120, u: 0 }, 4_000, 0],
      ['tuned', { ts0: 0, s: 10, u: 0 }, 4_000, 0],
      ['bishop', { ts0: 50_000, s: 120, u: 0 }, 4_000, 0],
      ['small', { ts0: 50_000, s: 0, u: 0 }, 2_000, 300],
      ['small', { ts0: 0, s: 1, u: 0 }, 60, 0],
      ['small', { ts0: 100, s: 0, u: ctxFor('small').halfWidthM }, 4_000, 0],
      ['small', { ts0: 100, s: 0, u: ctxFor('small').halfWidthM }, ctxFor('small').halfWidthM, 0],
      ['bishop', posAt(ctxFor('bishop'), 0.25, -0.35), 250_000, 5_000],
      ['orbital', posAt(ctxFor('orbital'), 0.618, 0.15), 1_500_000, 9_000],
      ['tuned', posAt(ctxFor('tuned'), 0.42, 0.05), 500_000, 12_345],
      ['tuned', posAt(ctxFor('tuned'), 0.87, 0.82), 18_000, 777],
      ['great', posAt(ctxFor('great'), 0.31, -0.1), 40_000_000, 200],
      ['oneillBanded', posAt(ctxFor('oneillBanded'), 0.35, 0.12), 20_000, 400],
      ['heavensRiver', posAt(ctxFor('heavensRiver'), 0.2, 0.08), 20_000, 800],
      ['islandThree', posAt(ctxFor('islandThree'), 0.5, -0.25), 20_000, 100],
    ];

    for (const [preset, centre, widthM, timeS] of cases) {
      const ctx = ctxFor(preset);
      setForceTelescopeWasmFallback(false);
      const wasmView = telescopeView(ctx, centre, widthM, timeS);

      setForceTelescopeWasmFallback(true);
      setForceTerrainScalarTsFallback(true);
      const tsView = telescopeView(ctx, centre, widthM, timeS);
      setForceTerrainScalarTsFallback(false);

      assertPictureBitExact(
        `telescopeView(${preset}, width=${widthM}, u=${centre.u})`,
        wasmView,
        tsView,
      );
    }

    // Exercise mixed/all-terraced + ridged province styles directly (including Case B finishTerracedRest).
    const baseSmall = ctxFor('small');
    const terracedCtx: RingContext = {
      ...baseSmall,
      provinceStyles: baseSmall.provinceStyles.map((st, idx) => ({
        ...st,
        ridgeWeight: idx % 2 === 0 ? 0.85 : 0.25,
        terraceStepM: idx % 3 === 0 ? 0 : 40 + idx * 12,
      })),
    };
    setForceTelescopeWasmFallback(false);
    const terrWasm = telescopeView(terracedCtx, posAt(terracedCtx, 0.33, 0.45), 60_000, 500);
    setForceTelescopeWasmFallback(true);
    setForceTerrainScalarTsFallback(true);
    const terrTs = telescopeView(terracedCtx, posAt(terracedCtx, 0.33, 0.45), 60_000, 500);
    setForceTerrainScalarTsFallback(false);
    assertPictureBitExact('telescopeView(mixed-terraced-ridged)', terrWasm, terrTs);
  });

  it('matches pure-TS telescopePatch bit-for-bit (0 ULP) for carved tiles, coarse base, cloud hits, seams & custom', () => {
    const cases: [string, TelescopePlace, number, number][] = [
      ['small', posAt(ctxFor('small'), 0.37, 0.1), 2_000, 777],
      ['small', { ts0: 0, s: 1, u: 0 }, 60, 0],
      ['small', { ts0: 1000, s: 0, u: ctxFor('small').halfWidthM }, 2_000, 0],
      ['orbital', posAt(ctxFor('orbital'), 0.25, 0.05), 20_000, 40_000],
      ['tuned', posAt(ctxFor('tuned'), 0.618, 0.1), 500_000, 777],
      ['tuned', posAt(ctxFor('tuned'), 0.12, 0.85), 3_000_000, 123],
      ['great', posAt(ctxFor('great'), 0.5, -0.2), 40_000_000, 0],
      ['oneillBanded', posAt(ctxFor('oneillBanded'), 0.4, 0.1), 20_000, 12],
      ['archipelago', posAt(ctxFor('archipelago'), 0.4, -0.1), 40_000, 55],
    ];

    for (const [preset, centre, widthM, timeS] of cases) {
      const ctx = ctxFor(preset);
      clearTelescopeCache();
      setForceTelescopeWasmFallback(false);
      const wasmPatch = telescopePatch(ctx, centre, widthM, timeS);
      // Exercise fillCloudWasm cache-hit path too.
      const wasmCloudUpdate = telescopePatch(ctx, centre, widthM, timeS + 25_000);

      clearTelescopeCache();
      setForceTelescopeWasmFallback(true);
      setForceTerrainScalarTsFallback(true);
      const tsPatch = telescopePatch(ctx, centre, widthM, timeS);
      const tsCloudUpdate = telescopePatch(ctx, centre, widthM, timeS + 25_000);
      setForceTerrainScalarTsFallback(false);

      assertPictureBitExact(`telescopePatch(${preset}, w=${widthM})`, wasmPatch, tsPatch);
      assertPictureBitExact(
        `telescopePatch cloud-hit(${preset}, w=${widthM})`,
        wasmCloudUpdate,
        tsCloudUpdate,
      );
    }
  });

  it('accelerates telescopeView & telescopePatch cleanly inside Rule-9 measureBudget ceilings', async () => {
    const tunedCtx = ctxFor('tuned');
    const greatCtx = ctxFor('great');
    const smallCtx = ctxFor('small');

    // Compare WASM ON vs forced pure-TS (outer + scalar terrain WASM disabled).
    let nFar = 0;
    setForceTelescopeWasmFallback(true);
    setForceTerrainScalarTsFallback(true);
    const tsFar = await measureBudget(
      () => {
        nFar++;
        return telescopeView(
          tunedCtx,
          posAt(tunedCtx, (0.1 + nFar * 0.031) % 1, ((nFar % 5) - 2) * 0.1),
          500_000,
          nFar,
        ).size;
      },
      { rounds: 2, warmups: 1, pauseMs: 1 },
    );

    nFar = 0;
    setForceTelescopeWasmFallback(false);
    setForceTerrainScalarTsFallback(false);
    const wasmFar = await measureBudget(
      () => {
        nFar++;
        return telescopeView(
          tunedCtx,
          posAt(tunedCtx, (0.1 + nFar * 0.031) % 1, ((nFar % 5) - 2) * 0.1),
          500_000,
          nFar,
        ).size;
      },
      { rounds: 4, warmups: 1, pauseMs: 1 },
    );

    let nGreat = 0;
    const wasmGreat = await measureBudget(
      () => {
        nGreat++;
        return telescopeView(
          greatCtx,
          posAt(greatCtx, (0.2 + nGreat * 0.043) % 1, 0),
          40_000_000,
          nGreat,
        ).size;
      },
      { rounds: 4, warmups: 1, pauseMs: 1 },
    );

    let nClose = 0;
    setForceTelescopeWasmFallback(true);
    setForceTerrainScalarTsFallback(true);
    const tsClose = await measureBudget(
      () => {
        nClose++;
        return telescopeView(
          smallCtx,
          posAt(smallCtx, (0.15 + nClose * 0.037) % 1, ((nClose % 5) - 2) * 0.12),
          2_000,
          nClose,
        ).size;
      },
      { rounds: 2, warmups: 1, pauseMs: 1 },
    );

    nClose = 0;
    setForceTelescopeWasmFallback(false);
    setForceTerrainScalarTsFallback(false);
    const wasmClose = await measureBudget(
      () => {
        nClose++;
        return telescopeView(
          smallCtx,
          posAt(smallCtx, (0.15 + nClose * 0.037) % 1, ((nClose % 5) - 2) * 0.12),
          2_000,
          nClose,
        ).size;
      },
      { rounds: 4, warmups: 1, pauseMs: 1 },
    );

    let nPatch = 0;
    const wasmPatchTuned = await measureBudget(
      () => {
        nPatch++;
        clearTelescopeCache();
        return telescopePatch(
          tunedCtx,
          posAt(tunedCtx, (0.11 + nPatch * 0.047) % 1, ((nPatch % 5) - 2) * 0.1),
          500_000,
          nPatch,
        ).size;
      },
      { rounds: 4, warmups: 1, pauseMs: 1 },
    );

    console.log(
      `[telescope-wasm] tunedFarView: ts=${tsFar.ms.toFixed(2)}ms -> wasm=${wasmFar.ms.toFixed(2)}ms (norm=${wasmFar.normalisedMs.toFixed(2)}ms, ${(tsFar.ms / wasmFar.ms).toFixed(1)}x) | great40M=${wasmGreat.ms.toFixed(2)}ms | closeView: ts=${tsClose.ms.toFixed(2)}ms -> wasm=${wasmClose.ms.toFixed(2)}ms (${(tsClose.ms / wasmClose.ms).toFixed(1)}x) | patch500k=${wasmPatchTuned.ms.toFixed(2)}ms (norm=${wasmPatchTuned.normalisedMs.toFixed(2)}ms)`,
    );

    // Rule-9 generous 10x CI bounds on normalised time.
    expect(wasmFar.normalisedMs).toBeLessThan(100);
    expect(wasmClose.normalisedMs).toBeLessThan(100);
    expect(wasmPatchTuned.normalisedMs).toBeLessThan(60);
  });
});
