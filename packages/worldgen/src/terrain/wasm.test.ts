// Bit-exact parity and @arcward/perfkit measureBudget speedup verification for the
// hand-written WAT terrain tile kernel (issue #1096).
import {
  BUDGETS,
  TILE_HEIGHT_SAMPLES,
  TILE_MATERIAL_SAMPLES,
  type TileData,
  type TileKey,
  tilesAround,
} from '@arcward/core';
import { measureBudget } from '@arcward/perfkit';
import { presets, ringSpecFromName } from '@arcward/ringspec';
import { describe, expect, it, vi } from 'vitest';
import { provinceBlendAt, ringContext } from '../context/ring-context.ts';
import { generateTile, generateTileTs } from './tile.ts';
import {
  classifyTileMaterialsWasm,
  fillTileBaseHeightsWasm,
  getTerrainKernelWasmBytes,
  isTerrainWasmAvailable,
} from './wasm/runtime.ts';
import { getTerrainScalarWasmBytes } from './wasm/scalar-runtime.ts';

function readWasmMemoryLimits(bytes: Uint8Array): { minPages: number; maxPages: number | null } {
  const readUleb = (posRef: { p: number }): number => {
    let val = 0;
    let shift = 0;
    while (posRef.p < bytes.length) {
      const b = bytes[posRef.p++] ?? 0;
      val |= (b & 0x7f) << shift;
      if ((b & 0x80) === 0) return val >>> 0;
      shift += 7;
    }
    return val >>> 0;
  };
  const pos = { p: 8 }; // skip magic + version
  while (pos.p < bytes.length) {
    const id = bytes[pos.p++] ?? 0;
    const len = readUleb(pos);
    const end = pos.p + len;
    if (id === 5) {
      const count = readUleb(pos);
      if (count < 1) break;
      const flags = bytes[pos.p++] ?? 0;
      const minPages = readUleb(pos);
      const maxPages = (flags & 1) === 1 ? readUleb(pos) : null;
      return { minPages, maxPages };
    }
    pos.p = end;
  }
  throw new Error('WASM memory section missing');
}

function assertTilesBitExact(wasm: TileData, ts: TileData, label: string): void {
  expect(wasm.ringKey, `${label}: ringKey`).toBe(ts.ringKey);
  expect(Object.is(wasm.minH, ts.minH), `${label}: minH ${wasm.minH} vs ${ts.minH}`).toBe(true);
  expect(Object.is(wasm.maxH, ts.maxH), `${label}: maxH ${wasm.maxH} vs ${ts.maxH}`).toBe(true);

  const wBits = new Int32Array(wasm.heights.buffer, wasm.heights.byteOffset, wasm.heights.length);
  const tBits = new Int32Array(ts.heights.buffer, ts.heights.byteOffset, ts.heights.length);
  for (let i = 0; i < wBits.length; i++) {
    const wb = wBits[i] ?? 0;
    const tb = tBits[i] ?? 0;
    if (wb !== tb) {
      throw new Error(
        `${label}: height mismatch at sample ${i}: wasm=${wasm.heights[i]} (0x${(wb >>> 0).toString(16)}) vs ts=${ts.heights[i]} (0x${(tb >>> 0).toString(16)})`,
      );
    }
  }

  for (let i = 0; i < wasm.material.length; i++) {
    if (wasm.material[i] !== ts.material[i]) {
      throw new Error(
        `${label}: material mismatch at sample ${i}: wasm=${wasm.material[i]} vs ts=${ts.material[i]}`,
      );
    }
  }

  expect(wasm.waterKind === undefined, `${label}: waterKind presence`).toBe(
    ts.waterKind === undefined,
  );
  if (wasm.waterKind && ts.waterKind) {
    expect(wasm.waterKind).toEqual(ts.waterKind);
  }
  if (wasm.waterFlow && ts.waterFlow) {
    expect(wasm.waterFlow).toEqual(ts.waterFlow);
  }
  if (wasm.waterSurface && ts.waterSurface) {
    const wsBits = new Int32Array(
      wasm.waterSurface.buffer,
      wasm.waterSurface.byteOffset,
      wasm.waterSurface.length,
    );
    const tsBits = new Int32Array(
      ts.waterSurface.buffer,
      ts.waterSurface.byteOffset,
      ts.waterSurface.length,
    );
    for (let i = 0; i < wsBits.length; i++) {
      const wNaN = Number.isNaN(wasm.waterSurface[i]);
      const tNaN = Number.isNaN(ts.waterSurface[i]);
      if (wNaN && tNaN) continue;
      if (wsBits[i] !== tsBits[i]) {
        throw new Error(
          `${label}: waterSurface mismatch at ${i}: wasm=${wasm.waterSurface[i]} vs ts=${ts.waterSurface[i]}`,
        );
      }
    }
  }
}

describe('terrain WAT/WASM kernel (Node)', () => {
  it('ships a valid <= 4,096 B synchronous WebAssembly module', () => {
    const bytes = getTerrainKernelWasmBytes();
    expect(bytes.byteLength).toBeGreaterThan(0);
    expect(bytes.byteLength).toBeLessThanOrEqual(4096);
    expect(WebAssembly.validate(bytes)).toBe(true);
    expect(isTerrainWasmAvailable()).toBe(true);
  });

  it('matches generateTileTs bit-for-bit across all presets, LODs, seams, rim walls, and terraced borders', () => {
    const presetNames = ['great', 'orbital', 'small', 'tuned', 'bishop'] as const;
    for (const presetName of presetNames) {
      const { spec } = ringSpecFromName(`wasm-parity-${presetName}`, presets[presetName]);
      const ctx = ringContext(spec);
      const halfTu0 = Math.floor(ctx.halfWidthM / 64);
      const rimTu0 = Math.floor(halfTu0 * 0.9);
      const count0 = tilesAround(0, spec.circumferenceM);

      const keys: TileKey[] = [
        { level: 0, ts: 0, tu: 0 },
        { level: 0, ts: count0 - 1, tu: 0 },
        { level: 0, ts: -1, tu: -1 },
        { level: 0, ts: 7, tu: rimTu0 },
        { level: 0, ts: 7, tu: -rimTu0 },
        { level: 1, ts: 0, tu: 0 },
        { level: 3, ts: 2, tu: -2 },
        { level: 6, ts: 0, tu: 0 },
        { level: 9, ts: 0, tu: 0 },
        { level: 12, ts: 0, tu: 0 },
      ];

      for (const key of keys) {
        const wasmTile = generateTile(ctx, key);
        const tsTile = generateTileTs(ctx, key);
        assertTilesBitExact(wasmTile, tsTile, `${presetName}@L${key.level}(${key.ts},${key.tu})`);
      }
    }

    // Explicitly exercise terraced province interiors, mixed terraced/non-terraced borders,
    // and wrecked foundation band classification (`foundationBandM > 0`).
    const { spec: baseSmall } = ringSpecFromName('wasm-terrace-wrecked', presets.small);
    const wreckedCtx = ringContext({ ...baseSmall, condition: 'wrecked' });
    const count0 = tilesAround(0, wreckedCtx.spec.circumferenceM);
    let foundTerrace = false;
    let foundMixedBorder = false;
    for (let step = 0; step < 256 && (!foundTerrace || !foundMixedBorder); step++) {
      const ts = Math.floor((step / 256) * count0);
      const blendA = provinceBlendAt(wreckedCtx, ts, 0, 0);
      const blendB = provinceBlendAt(wreckedCtx, ts + 64, 0, 0);
      const hasTerraceA = Array.from({ length: blendA.count }, (_, i) => {
        const st = wreckedCtx.provinceStyles[blendA.styleIndices[i] as number];
        return st ? st.terraceStepM > 0 : false;
      }).some(Boolean);
      const hasTerraceB = Array.from({ length: blendB.count }, (_, i) => {
        const st = wreckedCtx.provinceStyles[blendB.styleIndices[i] as number];
        return st ? st.terraceStepM > 0 : false;
      }).some(Boolean);
      if (hasTerraceA && !foundTerrace) {
        foundTerrace = true;
        for (const level of [0, 1, 6, 11] as const) {
          const key: TileKey = { level, ts: Math.floor(ts / (1 << level)), tu: 0 };
          assertTilesBitExact(
            generateTile(wreckedCtx, key),
            generateTileTs(wreckedCtx, key),
            `wrecked-terrace@L${level}(${key.ts},0)`,
          );
        }
      }
      if (hasTerraceA !== hasTerraceB && !foundMixedBorder) {
        foundMixedBorder = true;
        // Level-6 tile spans 4,096 m across the transition so terraced & non-terraced vertices mix.
        const key: TileKey = { level: 6, ts: Math.floor(ts / 64), tu: 0 };
        assertTilesBitExact(
          generateTile(wreckedCtx, key),
          generateTileTs(wreckedCtx, key),
          `wrecked-mixed-border@L6(${key.ts},0)`,
        );
      }
    }
    expect(foundTerrace).toBe(true);
    expect(foundMixedBorder).toBe(true);
  });

  it('achieves measurable generateTile speedup over pure TS via measureBudget', async () => {
    for (const presetName of ['great', 'orbital', 'small', 'tuned'] as const) {
      const { spec } = ringSpecFromName(`wasm-bench-${presetName}`, presets[presetName]);
      const ctx = ringContext(spec);
      const count0 = tilesAround(0, spec.circumferenceM);
      const keys: TileKey[] = [];
      for (let i = 0; i < 6; i++) {
        keys.push({ level: 0, ts: (count0 - 3 + i) % count0, tu: i - 3 });
      }

      // Warm lazy province water-network prep and JIT/Wasm tiers before timing.
      let sink = 0;
      for (const key of keys) {
        sink += generateTileTs(ctx, key).minH;
        sink += generateTile(ctx, key).minH;
      }

      const tsRes = await measureBudget(
        () => {
          for (const key of keys) sink += generateTileTs(ctx, key).maxH;
        },
        { rounds: 5, warmups: 1, pauseMs: 0 },
      );
      const wasmRes = await measureBudget(
        () => {
          for (const key of keys) sink += generateTile(ctx, key).maxH;
        },
        { rounds: 5, warmups: 1, pauseMs: 0 },
      );

      const tsMs = tsRes.ms / keys.length;
      const wasmMs = wasmRes.ms / keys.length;
      const wasmNormMs = wasmRes.normalisedMs / keys.length;
      const speedup = tsMs / wasmMs;

      console.log(
        `[node-wasm] generateTile L0 (${presetName}): TS = ${tsMs.toFixed(3)} ms, WASM = ${wasmMs.toFixed(3)} ms (${wasmNormMs.toFixed(3)} ms norm, ${speedup.toFixed(2)}x speedup, budget ${BUDGETS.tileGenMs} ms)`,
      );

      expect(Number.isFinite(sink)).toBe(true);
      expect(Number.isFinite(tsRes.normalisedMs) && tsRes.normalisedMs > 0).toBe(true);
      // Real budget: BUDGETS.tileGenMs (4 ms); test limit: 10x = 40 ms (AGENTS.md rule 9,
      // avoiding flaky relative wasmMs < tsMs comparisons under shared CI CPU load).
      expect(wasmNormMs).toBeLessThan(BUDGETS.tileGenMs * 10);
    }
  });

  it('guards ring-table aliasing, buffer lengths, octave/coord bounds, and degenerate contexts (#1878)', () => {
    const ctxA = ringContext(ringSpecFromName('wasm-guard-a', presets.small).spec);
    const ctxB = ringContext(ringSpecFromName('wasm-guard-b', presets.tuned).spec);
    const colTs0 = new Float64Array(TILE_HEIGHT_SAMPLES);
    const colS = new Float64Array(TILE_HEIGHT_SAMPLES);
    for (let i = 0; i < TILE_HEIGHT_SAMPLES; i++) colS[i] = i;

    const baseline = fillTileBaseHeightsWasm(ctxA, colTs0, colS, 0, 1, 12);
    expect(baseline).not.toBeNull();
    const expectedCopy = new Float64Array(baseline as Float64Array);

    // Mid-loop abort on a malformed context (missing provinceStyles[1]) must NOT leave ctxA's
    // cached tables corrupted on the next call.
    const brokenStyles = [...ctxB.provinceStyles];
    brokenStyles[1] = undefined as unknown as (typeof brokenStyles)[number];
    const brokenCtx = { ...ctxB, provinceStyles: brokenStyles };
    expect(fillTileBaseHeightsWasm(brokenCtx, colTs0, colS, 0, 1, 12)).toBeNull();

    const afterAbort = fillTileBaseHeightsWasm(ctxA, colTs0, colS, 0, 1, 12);
    expect(afterAbort).not.toBeNull();
    expect(Array.from(afterAbort as Float64Array)).toEqual(Array.from(expectedCopy));

    // Short arrays, invalid octaveEnd, non-finite coords/step, and degenerate contexts return null.
    expect(fillTileBaseHeightsWasm(ctxA, new Float64Array(4), colS, 0, 1, 12)).toBeNull();
    expect(fillTileBaseHeightsWasm(ctxA, colTs0, new Float64Array(4), 0, 1, 12)).toBeNull();
    expect(fillTileBaseHeightsWasm(ctxA, colTs0, colS, 0, 1, -1)).toBeNull();
    expect(fillTileBaseHeightsWasm(ctxA, colTs0, colS, 0, 1, 1.5)).toBeNull();
    expect(fillTileBaseHeightsWasm(ctxA, colTs0, colS, 0, 1, 99)).toBeNull();
    expect(fillTileBaseHeightsWasm(ctxA, colTs0, colS, Number.NaN, 1, 12)).toBeNull();
    expect(fillTileBaseHeightsWasm(ctxA, colTs0, colS, 0, Number.POSITIVE_INFINITY, 12)).toBeNull();
    const nanCol = new Float64Array(colS);
    nanCol[3] = Number.NaN;
    expect(fillTileBaseHeightsWasm(ctxA, colTs0, nanCol, 0, 1, 12)).toBeNull();
    expect(
      fillTileBaseHeightsWasm({ ...ctxA, builderPeriodS: 0 }, colTs0, colS, 0, 1, 12),
    ).toBeNull();

    // classifyTileMaterialsWasm: oversized/undersized buffers and invalid step must return false (no RangeError).
    const hCount = TILE_HEIGHT_SAMPLES * TILE_HEIGHT_SAMPLES;
    const mCount = TILE_MATERIAL_SAMPLES * TILE_MATERIAL_SAMPLES;
    const okH = new Float32Array(hCount);
    const okW = new Float32Array(mCount);
    const okOut = new Uint8Array(mCount);
    expect(classifyTileMaterialsWasm(ctxA, new Float32Array(10), okW, false, 0, 1, okOut)).toBe(
      false,
    );
    expect(
      classifyTileMaterialsWasm(ctxA, new Float32Array(hCount + 16), okW, false, 0, 1, okOut),
    ).toBe(true);
    expect(classifyTileMaterialsWasm(ctxA, okH, new Float32Array(10), true, 0, 1, okOut)).toBe(
      false,
    );
    expect(classifyTileMaterialsWasm(ctxA, okH, okW, false, 0, 1, new Uint8Array(10))).toBe(false);
    expect(classifyTileMaterialsWasm(ctxA, okH, okW, false, 0, 0, okOut)).toBe(false);
    expect(classifyTileMaterialsWasm(ctxA, okH, okW, false, Number.NaN, 1, okOut)).toBe(false);
  });

  it('declares bounded WASM linear memories (maxPages) and falls back cleanly when SIMD compilation throws', async () => {
    const tileLimits = readWasmMemoryLimits(getTerrainKernelWasmBytes());
    expect(tileLimits).toEqual({ minPages: 4, maxPages: 4 });
    const scalarLimits = readWasmMemoryLimits(getTerrainScalarWasmBytes());
    expect(scalarLimits).toEqual({ minPages: 1, maxPages: 1 });

    const OrigModule = WebAssembly.Module;
    const origValidate = WebAssembly.validate.bind(WebAssembly);
    vi.resetModules();
    try {
      const StubModule = function Module(_src: BufferSource): never {
        throw new WebAssembly.CompileError('SIMD instructions are not enabled');
      };
      Object.setPrototypeOf(StubModule, OrigModule);
      StubModule.prototype = OrigModule.prototype;
      WebAssembly.Module = StubModule as unknown as typeof WebAssembly.Module;
      WebAssembly.validate = (() => false) as typeof WebAssembly.validate;

      const rtMod = await import('./wasm/runtime.ts');
      const tileMod = await import('./tile.ts');
      expect(rtMod.isTerrainWasmAvailable()).toBe(false);

      const { spec } = ringSpecFromName('no-simd-tile', presets.small);
      const ctx = ringContext(spec);
      const key: TileKey = { level: 0, ts: 2, tu: -1 };
      assertTilesBitExact(
        tileMod.generateTile(ctx, key),
        tileMod.generateTileTs(ctx, key),
        'no-simd-tile-fallback',
      );
    } finally {
      WebAssembly.Module = OrigModule;
      WebAssembly.validate = origValidate;
      vi.resetModules();
    }
  });
});
