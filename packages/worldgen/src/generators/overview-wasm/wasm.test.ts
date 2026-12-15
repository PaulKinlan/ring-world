// Differential 0-ULP bit-exact parity, pure-TS fallback, and @arcward/perfkit measureBudget
// speedup tests for `cylinder-overview-kernel.wasm` (`oneill-habitat-v1`, `oneill-banded-v1`,
// and `topopolis-v1`, issue #5281).
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { BUDGETS } from '@arcward/core';
import { measureBudget } from '@arcward/perfkit';
import { cylinderPresets, ringSpecFromName } from '@arcward/ringspec';
import { afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import { type RingContext, ringContext } from '../../context/ring-context.ts';
import { generateOverview } from '../../overview/overview.ts';
import { oneillBandedV1Generator } from '../oneill-banded-v1.ts';
import { oneillHabitatV1Generator } from '../oneill-habitat-v1.ts';
import { registerAllWorldGenerators } from '../registry.ts';
import { topopolisV1Generator } from '../topopolis-v1.ts';
import type { WorldGenerator } from '../types.ts';
import { decodeOneillWasmBase64 } from '../wasm/runtime.ts';
import { CYLINDER_OVERVIEW_KERNEL_WASM_B64 } from './bytes.ts';
import {
  disposeCylinderOverviewWasmInstance,
  getCylinderOverviewWasmBytes,
  getCylinderOverviewWasmMemoryBytesForTest,
  getCylinderOverviewWasmModule,
  resetCylinderOverviewWasmForTest,
  setCylinderOverviewWasmDisabledForTest,
} from './runtime.ts';

const wasmDir = dirname(fileURLToPath(import.meta.url));

function expectOverviewBitExact(
  gen: WorldGenerator,
  ctx: RingContext,
  width: number,
  height: number,
  rows?: readonly [number, number],
): void {
  setCylinderOverviewWasmDisabledForTest(false);
  const wasmOv = gen.generateOverview(ctx, width, height, rows);
  setCylinderOverviewWasmDisabledForTest(true);
  const tsOv = gen.generateOverview(ctx, width, height, rows);
  setCylinderOverviewWasmDisabledForTest(false);

  expect(wasmOv.ringKey).toBe(tsOv.ringKey);
  expect(wasmOv.width).toBe(tsOv.width);
  expect(wasmOv.height).toBe(tsOv.height);
  expect(wasmOv.rows).toEqual(tsOv.rows);
  expect(wasmOv.heights.length).toBe(tsOv.heights.length);
  expect(wasmOv.albedo.length).toBe(tsOv.albedo.length);

  const wBits = new Uint32Array(
    wasmOv.heights.buffer,
    wasmOv.heights.byteOffset,
    wasmOv.heights.length,
  );
  const tBits = new Uint32Array(tsOv.heights.buffer, tsOv.heights.byteOffset, tsOv.heights.length);
  for (let i = 0; i < wBits.length; i++) {
    expect(wBits[i]).toBe(tBits[i]);
  }
  for (let i = 0; i < wasmOv.albedo.length; i++) {
    expect(wasmOv.albedo[i]).toBe(tsOv.albedo[i]);
  }
}

describe('cylinder-overview-kernel WAT/WASM module (#5281)', () => {
  beforeAll(() => {
    registerAllWorldGenerators();
  });

  afterEach(() => {
    vi.unstubAllGlobals();
    setCylinderOverviewWasmDisabledForTest(false);
    resetCylinderOverviewWasmForTest();
  });

  it('is valid, <= 4,096 B, zero-import, atob-free decoded, and matches cylinder-overview-kernel.wasm', () => {
    const runtimeBytes = getCylinderOverviewWasmBytes();
    const diskBytes = new Uint8Array(readFileSync(join(wasmDir, 'cylinder-overview-kernel.wasm')));
    expect(runtimeBytes.byteLength).toBeGreaterThan(0);
    expect(runtimeBytes.byteLength).toBeLessThanOrEqual(4096);
    expect(Buffer.compare(runtimeBytes, diskBytes)).toBe(0);

    const decodedLut = decodeOneillWasmBase64(CYLINDER_OVERVIEW_KERNEL_WASM_B64);
    const decodedBuf = Buffer.from(CYLINDER_OVERVIEW_KERNEL_WASM_B64, 'base64');
    expect(Buffer.compare(decodedLut, decodedBuf)).toBe(0);
    expect(Buffer.compare(runtimeBytes, decodedBuf)).toBe(0);

    expect(WebAssembly.validate(runtimeBytes)).toBe(true);
    const mod = getCylinderOverviewWasmModule();
    expect(mod).not.toBeNull();
    if (mod) {
      expect(WebAssembly.Module.imports(mod)).toEqual([]);
    }

    // Verify tightened 3-page (192 KiB, -50% vs 6 pages) linear memory and idle disposal.
    const { spec } = ringSpecFromName('cyl-ov-mem', cylinderPresets.islandThree);
    const ctx = ringContext(spec);
    const first = oneillHabitatV1Generator.generateOverview(ctx, 128, 16);
    expect(getCylinderOverviewWasmMemoryBytesForTest()).toBe(3 * 65536);
    disposeCylinderOverviewWasmInstance();
    expect(getCylinderOverviewWasmMemoryBytesForTest()).toBe(0);
    expect(getCylinderOverviewWasmModule()).toBe(mod);
    const afterDispose = oneillHabitatV1Generator.generateOverview(ctx, 128, 16);
    expect(afterDispose.heights).toEqual(first.heights);
    expect(afterDispose.albedo).toEqual(first.albedo);
  });

  it('falls back transparently to pure TS when WebAssembly is unavailable or lacunarity !== 2', () => {
    const { spec } = ringSpecFromName('cyl-ov-fallback', cylinderPresets.islandThreeBanded);
    const ctx = ringContext(spec);
    const baseline = oneillBandedV1Generator.generateOverview(ctx, 128, 16);

    resetCylinderOverviewWasmForTest();
    vi.stubGlobal('WebAssembly', undefined);
    expect(getCylinderOverviewWasmModule()).toBeNull();
    const fallback = oneillBandedV1Generator.generateOverview(ctx, 128, 16);
    expect(fallback.heights).toEqual(baseline.heights);
    expect(fallback.albedo).toEqual(baseline.albedo);

    vi.unstubAllGlobals();
    resetCylinderOverviewWasmForTest();

    // Custom non-lacunarity-2 octaves fall back cleanly to pure TS.
    const oddLacCtx: RingContext = {
      ...ctx,
      localOctaves: { ...ctx.localOctaves, lacunarity: 2.1 as unknown as 2 },
    };
    const oddOv = oneillHabitatV1Generator.generateOverview(oddLacCtx, 64, 16);
    setCylinderOverviewWasmDisabledForTest(true);
    const oddTs = oneillHabitatV1Generator.generateOverview(oddLacCtx, 64, 16);
    expect(oddOv.heights).toEqual(oddTs.heights);
    expect(oddOv.albedo).toEqual(oddTs.albedo);
  });

  it('matches pure-TS bit-for-bit across oneill-habitat-v1, oneill-banded-v1, and topopolis-v1', () => {
    const habitatCtx = ringContext(ringSpecFromName('ov-hab-1', cylinderPresets.islandThree).spec);
    const ramaCtx = ringContext(ringSpecFromName('ov-hab-rama', cylinderPresets.rama).spec);
    const wetHabitatCtx = ringContext({
      ...ringSpecFromName('ov-hab-wet', cylinderPresets.islandThree).spec,
      oceanFraction: 0.9,
    });
    const dryHabitatCtx = ringContext({
      ...ringSpecFromName('ov-hab-dry', cylinderPresets.islandThree).spec,
      oceanFraction: 0,
    });
    const bandedCtx = ringContext(
      ringSpecFromName('ov-band-6', cylinderPresets.islandThreeBanded).spec,
    );
    const oddBandedCtx = ringContext({
      ...ringSpecFromName('ov-band-3', cylinderPresets.islandThreeBanded).spec,
      bands: 3,
    });
    const topopolisCtx = ringContext(
      ringSpecFromName('ov-topo', cylinderPresets.heavensRiver).spec,
    );

    for (const [gen, ctx] of [
      [oneillHabitatV1Generator, habitatCtx],
      [oneillBandedV1Generator, bandedCtx],
      [topopolisV1Generator, topopolisCtx],
    ] as const) {
      // PoT & non-PoT dimensions, multi-chunk width (> 512), and full/band/empty row slices.
      expectOverviewBitExact(gen, ctx, 640, 24);
      expectOverviewBitExact(gen, ctx, 333, 41, [7, 29]);
      expectOverviewBitExact(gen, ctx, 128, 16, [8, 8]);
      expectOverviewBitExact(gen, ctx, 128, 16, [12, 40]);

      // Dispatch through top-level generateOverview matches generator directly.
      setCylinderOverviewWasmDisabledForTest(false);
      const topOv = generateOverview(ctx, 256, 16, [4, 12]);
      setCylinderOverviewWasmDisabledForTest(true);
      const topTs = generateOverview(ctx, 256, 16, [4, 12]);
      setCylinderOverviewWasmDisabledForTest(false);
      expect(topOv.heights).toEqual(topTs.heights);
      expect(topOv.albedo).toEqual(topTs.albedo);
    }

    // Parameter variants (Rama radius/terrain, wet/dry oceanFraction, odd band counts).
    for (const [gen, ctx] of [
      [oneillHabitatV1Generator, ramaCtx],
      [oneillHabitatV1Generator, wetHabitatCtx],
      [oneillHabitatV1Generator, dryHabitatCtx],
      [oneillBandedV1Generator, oddBandedCtx],
    ] as const) {
      expectOverviewBitExact(gen, ctx, 256, 24);
    }

    // Returned buffers are copied cleanly and do not alias shared WASM memory across calls.
    const a = oneillHabitatV1Generator.generateOverview(habitatCtx, 128, 16);
    const b = topopolisV1Generator.generateOverview(topopolisCtx, 128, 16);
    const aSnap = new Float32Array(a.heights);
    expect(a.heights).toEqual(aSnap);
    expect(a.heights).not.toEqual(b.heights);
  });

  it('meets Rule-9 normalisedMs cap on full 4096x64 cylinder overviews and logs speedup vs pure TS', async () => {
    const cases = [
      [
        'oneill-habitat-v1',
        oneillHabitatV1Generator,
        ringContext(ringSpecFromName('perf-hab', cylinderPresets.islandThree).spec),
      ],
      [
        'oneill-banded-v1',
        oneillBandedV1Generator,
        ringContext(ringSpecFromName('perf-band', cylinderPresets.islandThreeBanded).spec),
      ],
      [
        'topopolis-v1',
        topopolisV1Generator,
        ringContext(ringSpecFromName('perf-topo', cylinderPresets.heavensRiver).spec),
      ],
    ] as const;

    for (const [label, gen, ctx] of cases) {
      // Time an 8-row strip for the pure-TS baseline and scale x8 so the full-suite check stays fast.
      setCylinderOverviewWasmDisabledForTest(true);
      const tsBandRes = await measureBudget(
        () => {
          gen.generateOverview(ctx, 4096, 64, [0, 8]);
        },
        { rounds: 3, warmups: 1, pauseMs: 0 },
      );

      setCylinderOverviewWasmDisabledForTest(false);
      const wasmRes = await measureBudget(
        () => {
          gen.generateOverview(ctx, 4096, 64);
        },
        { rounds: 5, warmups: 1, pauseMs: 0 },
      );

      const tsFullMs = tsBandRes.ms * 8;
      const speedup = tsFullMs / Math.max(1e-6, wasmRes.ms);
      console.log(
        `[cylinder-overview-wasm] ${label} (4096x64): ts~=${tsFullMs.toFixed(2)} ms -> wasm=${wasmRes.ms.toFixed(2)} ms (norm=${wasmRes.normalisedMs.toFixed(2)} ms, factor=${wasmRes.runnerFactor.toFixed(2)}, ${speedup.toFixed(1)}x)`,
      );
      expect(Number.isFinite(tsBandRes.normalisedMs) && tsBandRes.normalisedMs > 0).toBe(true);
      // Real budget: cylinder overview target 30 ms -> Rule-9 10x CI cap = 300 ms (BUDGETS.overviewMs).
      expect(wasmRes.normalisedMs).toBeLessThan(BUDGETS.overviewMs);
    }
  });
});
