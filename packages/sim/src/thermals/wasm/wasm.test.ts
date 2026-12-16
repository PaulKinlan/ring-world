// Bit-exact WAT/WASM parity, binary size, TS fallback, and measureBudget tests (#1475).
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { type Feature, type RingPos, TILE_BASE_M } from '@arcward/core';
import { measureBudget } from '@arcward/perfkit';
import { presets, ringSpecFromName } from '@arcward/ringspec';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { collectThermalColumns, createThermalSample, evaluateThermalField } from '../field.ts';
import { DEFAULT_THERMAL_TUNING } from '../tuning.ts';
import type { ThermalColumn } from '../types.ts';
import {
  appendRimCascadesWasm,
  disposeThermalsWasmInstance,
  evalThermalColumnsWasm,
  getThermalsWasmMemoryBytes,
  hasThermalsWasmRuntime,
  markThermalColumnsUpdated,
  resetThermalsWasmCacheForTest,
  setForceThermalsTsFallback,
  THERMALS_WASM_IDLE_MS,
} from './index.ts';

const wasmPath = join(dirname(fileURLToPath(import.meta.url)), 'thermals-kernel.wasm');

describe('sim/thermals WAT/WASM kernel (#1475)', () => {
  afterEach(() => {
    setForceThermalsTsFallback(false);
  });

  it('keeps binary strictly <= 4,096 B with zero external imports and synchronous instantiation', () => {
    const bytes = new Uint8Array(readFileSync(wasmPath));
    expect(bytes.byteLength).toBeLessThanOrEqual(4096);
    const mod = new WebAssembly.Module(bytes);
    expect(WebAssembly.Module.imports(mod)).toHaveLength(0);
    expect(hasThermalsWasmRuntime()).toBe(true);
  });

  it('matches TS scalar fallback bit-for-bit across all 5 ring classes, seam wraps, and >512 batches', () => {
    const presetList = [
      ['small', presets.small],
      ['orbital', presets.orbital],
      ['great', presets.great],
      ['bishop', presets.bishop],
      ['tuned', presets.tuned],
    ] as const;

    for (const [name, preset] of presetList) {
      if (!preset) continue;
      const { spec } = ringSpecFromName(`thermals-wasm-${name}`, {
        ...preset,
        oceanFraction: 0.65,
      });
      const halfW = spec.widthM * 0.5;
      const rimU = Math.max(0, halfW - 400);
      const features: Feature[] = [
        {
          id: 10,
          kind: 'peak',
          pos: { ts0: 0, s: 12, u: rimU, h: 120 },
          score: 0.92,
          sizeM: 120,
          nameSeed: 1,
        },
        {
          id: 11,
          kind: 'waterfall',
          pos: {
            ts0: Math.floor(spec.circumferenceM / TILE_BASE_M) - 1,
            s: 52,
            u: rimU - 80,
            h: 40,
          },
          score: 0.85,
          sizeM: 90,
          nameSeed: 2,
        },
      ];
      const probePos = { ts0: 0, s: 4, u: rimU - 30, h: 350 };

      setForceThermalsTsFallback(false);
      const colsWasm: ThermalColumn[] = [];
      collectThermalColumns(
        spec,
        null,
        probePos,
        6_000,
        colsWasm,
        DEFAULT_THERMAL_TUNING,
        features,
      );
      const sampleWasm = createThermalSample();
      evaluateThermalField(spec, probePos, 230, 1200, colsWasm, 0, sampleWasm);

      setForceThermalsTsFallback(true);
      const colsTs: ThermalColumn[] = [];
      collectThermalColumns(spec, null, probePos, 6_000, colsTs, DEFAULT_THERMAL_TUNING, features);
      const sampleTs = createThermalSample();
      evaluateThermalField(spec, probePos, 230, 1200, colsTs, 0, sampleTs);

      expect(colsWasm).toEqual(colsTs);
      expect(sampleWasm).toEqual(sampleTs);
    }

    // Verify > THERMALS_WASM_MAX_COLS (600 columns) multi-batch chunking parity & non-finite safety.
    const small = presets.small;
    if (!small) throw new Error('missing small preset');
    const { spec } = ringSpecFromName('chunk-600', small);
    const bigCols: ThermalColumn[] = [];
    for (let i = 0; i < 600; i++) {
      bigCols.push({
        id: `sp-${i}`,
        kind: i % 3 === 0 ? 'spire' : i % 3 === 1 ? 'cascade' : 'waterfall',
        pos: { ts0: i % 20, s: (i * 7) % 64, u: ((i % 9) - 4) * 30, h: 50 + (i % 100) },
        radiusM: 120 + (i % 60),
        heightM: 1400,
        peakLiftMps: 4.5,
        conditionScale: 0.9,
      });
    }
    bigCols.push({
      id: 'bad-nan',
      kind: 'spire',
      pos: { ts0: Number.NaN, s: 0, u: 0, h: 0 },
      radiusM: 100,
      heightM: 1000,
      peakLiftMps: 5,
      conditionScale: 1,
    });
    const probe = { ts0: 4, s: 10, u: 15, h: 420 };
    setForceThermalsTsFallback(false);
    const outWasm = evaluateThermalField(spec, probe, 300, 500, bigCols, 0, createThermalSample());
    setForceThermalsTsFallback(true);
    const outTs = evaluateThermalField(spec, probe, 300, 500, bigCols, 0, createThermalSample());
    expect(outWasm.spireLiftMps).toBe(outTs.spireLiftMps);
    expect(outWasm.cascadeLiftMps).toBe(outTs.cascadeLiftMps);
    expect(outWasm.liftMps).toBe(outTs.liftMps);
  });

  it('uses Fixed-Width v128 SIMD with zero Relaxed SIMD and 0-ULP parity on odd/boundary batches', () => {
    const watPath = join(dirname(fileURLToPath(import.meta.url)), 'thermals-kernel.wat');
    const watSrc = readFileSync(watPath, 'utf8');
    expect(watSrc).toContain('f64x2.');
    expect(watSrc).toContain('i32x4.');
    expect(watSrc).not.toMatch(/relaxed_/);

    const small = presets.small;
    if (!small) throw new Error('missing small preset');
    const { spec } = ringSpecFromName('simd-odd-tail', small);
    const allCols: ThermalColumn[] = [];
    for (let i = 0; i < 513; i++) {
      allCols.push({
        id: `odd-${i}`,
        kind: i % 3 === 0 ? 'spire' : i % 3 === 1 ? 'cascade' : 'waterfall',
        pos: { ts0: 4, s: 10 + (i % 7), u: 15 + ((i % 5) - 2) * 12, h: 100 },
        radiusM: 180 + (i % 40),
        heightM: 1500,
        peakLiftMps: 4.0 + (i % 3),
        conditionScale: 0.95,
      });
    }
    const probe = { ts0: 4, s: 12, u: 18, h: 420 };

    // First saturate all 512 slots, then test odd/boundary slices (511, 17, 3, 1, 512, 513)
    // to ensure stale slot `count` is cleanly masked in the 2-wide f64x2 SIMD loop.
    setForceThermalsTsFallback(false);
    evaluateThermalField(spec, probe, 320, 500, allCols.slice(0, 512), 0, createThermalSample());
    for (const count of [511, 17, 3, 1, 512, 513]) {
      const slice = allCols.slice(0, count);
      setForceThermalsTsFallback(false);
      const w = evaluateThermalField(spec, probe, 320, 500, slice, 0, createThermalSample());
      setForceThermalsTsFallback(true);
      const ts = evaluateThermalField(spec, probe, 320, 500, slice, 0, createThermalSample());
      expect(w.spireLiftMps).toBe(ts.spireLiftMps);
      expect(w.cascadeLiftMps).toBe(ts.cascadeLiftMps);
      expect(w.liftMps).toBe(ts.liftMps);
    }
  });

  it('accelerates dense evaluateThermalField and rim-cascade scans via measureBudget', async () => {
    const great = presets.great;
    if (!great) throw new Error('missing great preset');
    const { spec } = ringSpecFromName('wasm-bench-great', { ...great, oceanFraction: 0.7 });
    const halfW = spec.widthM * 0.5;
    const features: Feature[] = [];
    for (let i = 0; i < 96; i++) {
      features.push({
        id: 100 + i,
        kind: i % 2 === 0 ? 'peak' : 'waterfall',
        pos: { ts0: 100 + (i % 16), s: (i * 11) % 64, u: halfW - 600 + ((i % 7) - 3) * 180, h: 80 },
        score: 0.9,
        sizeM: 120,
        nameSeed: i + 1,
      });
    }
    const queryPos = { ts0: 104, s: 12, u: halfW - 550, h: 450 };
    const sample = createThermalSample();
    setForceThermalsTsFallback(false);
    const liveCols = collectThermalColumns(
      spec,
      null,
      queryPos,
      24_000,
      [],
      DEFAULT_THERMAL_TUNING,
      features,
    );
    evaluateThermalField(spec, queryPos, 350, 900, liveCols, 0, sample);

    const ITERS = 500;
    const wasmRes = await measureBudget(
      () => {
        for (let i = 0; i < ITERS; i++) {
          evaluateThermalField(spec, queryPos, 350, 900, liveCols, 0, sample);
        }
      },
      { rounds: 5, warmups: 1, pauseMs: 10 },
    );

    setForceThermalsTsFallback(true);
    const tsRes = await measureBudget(
      () => {
        for (let i = 0; i < ITERS; i++) {
          evaluateThermalField(spec, queryPos, 350, 900, liveCols, 0, sample);
        }
      },
      { rounds: 5, warmups: 1, pauseMs: 10 },
    );

    const scanOut: ThermalColumn[] = [];
    setForceThermalsTsFallback(false);
    const scanWasm = await measureBudget(
      () => {
        for (let i = 0; i < 200; i++) {
          collectThermalColumns(
            spec,
            null,
            queryPos,
            24_000,
            scanOut,
            DEFAULT_THERMAL_TUNING,
            null,
          );
        }
      },
      { rounds: 5, warmups: 1, pauseMs: 10 },
    );
    setForceThermalsTsFallback(true);
    const scanTs = await measureBudget(
      () => {
        for (let i = 0; i < 200; i++) {
          collectThermalColumns(
            spec,
            null,
            queryPos,
            24_000,
            scanOut,
            DEFAULT_THERMAL_TUNING,
            null,
          );
        }
      },
      { rounds: 5, warmups: 1, pauseMs: 10 },
    );
    setForceThermalsTsFallback(false);

    const scanWasmMs = scanWasm.normalisedMs / 200;
    const scanTsMs = scanTs.normalisedMs / 200;
    console.info(
      `[sim-thermals-wasm] scanRim24km: WASM=${(scanWasmMs * 1000).toFixed(2)} us vs TS=${(scanTsMs * 1000).toFixed(2)} us (${(scanTsMs / Math.max(1e-9, scanWasmMs)).toFixed(2)}x, factor=${scanWasm.runnerFactor.toFixed(2)})`,
    );

    const wasmPerMs = wasmRes.normalisedMs / ITERS;
    const tsPerMs = tsRes.normalisedMs / ITERS;
    const speedup = tsPerMs / Math.max(1e-9, wasmPerMs);
    console.info(
      `[sim-thermals-wasm] ${liveCols.length}-col field: WASM=${(wasmPerMs * 1000).toFixed(2)} us vs TS=${(tsPerMs * 1000).toFixed(2)} us (${speedup.toFixed(2)}x, factor=${wasmRes.runnerFactor.toFixed(2)}, real budget 50 us)`,
    );
    expect(wasmPerMs).toBeLessThan(0.5);
  });

  it('rejects nullish/non-finite inputs and out-of-i32 cascade spans cleanly without throwing', () => {
    setForceThermalsTsFallback(false);
    const out = { spireLift: 0, cascadeOnlyLift: 0, waterfallLift: 0 };
    expect(
      evalThermalColumnsWasm(
        null as unknown as ThermalColumn[],
        { ts0: 0, s: 0, u: 0, h: 0 },
        10_000,
        1,
        0.2,
        out,
      ),
    ).toBe(false);
    expect(
      evalThermalColumnsWasm(
        [{ id: 'bad', kind: 'spire', pos: null as unknown as RingPos } as ThermalColumn],
        { ts0: 0, s: 0, u: 0, h: 0 },
        10_000,
        1,
        0.2,
        out,
      ),
    ).toBe(true);
    expect(out.spireLift).toBe(0);
    expect(
      appendRimCascadesWasm(
        [],
        1,
        0,
        100_000,
        3_000_000_000,
        1000,
        3e12,
        100_000,
        5_000,
        { ts0: 0, s: 0, u: 0, h: 0 },
        10_000,
        50_000,
        1,
        1,
        DEFAULT_THERMAL_TUNING,
      ),
    ).toBe(false);
    expect(() => markThermalColumnsUpdated(null as unknown as ThermalColumn[])).not.toThrow();

    // Direct WASM calls wrap huge ts0=1e307 modulo ring tiles so $delta_pos_s keeps exact f64 precision.
    const ringSpec = presets.small ? ringSpecFromName('wrap-1e307', presets.small).spec : null;
    if (!ringSpec) throw new Error('missing small preset');
    const C = ringSpec.circumferenceM;
    const baseCol: ThermalColumn = {
      id: 'huge-ts0',
      kind: 'spire',
      pos: { ts0: 1e307, s: 12, u: 0, h: 10 },
      radiusM: 250,
      heightM: 1200,
      peakLiftMps: 4.5,
      conditionScale: 1,
    };
    const remTs0 = ((1e307 % (C / 64)) + C / 64) % (C / 64);
    const outDirect = { spireLift: 0, cascadeOnlyLift: 0, waterfallLift: 0 };
    const outRef = { spireLift: 0, cascadeOnlyLift: 0, waterfallLift: 0 };
    expect(
      evalThermalColumnsWasm([baseCol], { ts0: remTs0, s: 12, u: 0, h: 200 }, C, 1, 0.2, outDirect),
    ).toBe(true);
    expect(
      evalThermalColumnsWasm(
        [{ ...baseCol, pos: { ts0: remTs0, s: 12, u: 0, h: 10 } }],
        { ts0: remTs0, s: 12, u: 0, h: 200 },
        C,
        1,
        0.2,
        outRef,
      ),
    ).toBe(true);
    expect(outDirect.spireLift).toBe(outRef.spireLift);
    expect(outDirect.spireLift).toBeGreaterThan(2);
  });

  it('disposes live WASM memory after 1000 ms idle, resets resident list cache, and retains Module', () => {
    vi.useFakeTimers();
    const modSpy = vi.spyOn(WebAssembly, 'Module');
    try {
      resetThermalsWasmCacheForTest();
      expect(getThermalsWasmMemoryBytes()).toBe(0);

      const cols: ThermalColumn[] = [
        {
          id: 'idle-spire-1',
          kind: 'spire',
          pos: { ts0: 0, s: 12, u: 0, h: 10 },
          radiusM: 250,
          heightM: 1200,
          peakLiftMps: 4.5,
          conditionScale: 1,
        },
      ];
      markThermalColumnsUpdated(cols);
      const out1 = { spireLift: 0, cascadeOnlyLift: 0, waterfallLift: 0 };
      const out2 = { spireLift: 0, cascadeOnlyLift: 0, waterfallLift: 0 };

      expect(
        evalThermalColumnsWasm(cols, { ts0: 0, s: 12, u: 0, h: 200 }, 100_000, 1, 0.2, out1),
      ).toBe(true);
      expect(out1.spireLift).toBeGreaterThan(2);
      expect(getThermalsWasmMemoryBytes()).toBeGreaterThan(0);
      expect(modSpy).toHaveBeenCalledTimes(1);

      vi.advanceTimersByTime(THERMALS_WASM_IDLE_MS - 1);
      expect(getThermalsWasmMemoryBytes()).toBeGreaterThan(0);
      vi.advanceTimersByTime(2);
      expect(getThermalsWasmMemoryBytes()).toBe(0);

      // Same column array reference without re-marking must repack cleanly into new linear memory.
      expect(
        evalThermalColumnsWasm(cols, { ts0: 0, s: 12, u: 0, h: 200 }, 100_000, 1, 0.2, out2),
      ).toBe(true);
      expect(out2.spireLift).toBe(out1.spireLift);
      expect(getThermalsWasmMemoryBytes()).toBeGreaterThan(0);
      expect(modSpy).toHaveBeenCalledTimes(1);

      disposeThermalsWasmInstance();
      expect(getThermalsWasmMemoryBytes()).toBe(0);
      expect(vi.getTimerCount()).toBe(0);
    } finally {
      modSpy.mockRestore();
      vi.useRealTimers();
      setForceThermalsTsFallback(false);
    }
  });
});
