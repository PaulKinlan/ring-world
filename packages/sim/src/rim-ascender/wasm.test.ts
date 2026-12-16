import { execFileSync } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import type { RingSpec } from '@arcward/core';
import { measureBudget } from '@arcward/perfkit';
import { presets, ringSpecFromName } from '@arcward/ringspec';
import { describe, expect, it, vi } from 'vitest';
import {
  isRimAscenderWasmAvailable,
  isRimAscenderWasmEnabled,
  type RimClimbProfileInput,
  type RimClimbProfileResult,
  type RimReentryInput,
  type RimReentryResult,
  setRimAscenderWasmEnabled,
  solveRimClimbProfile,
  solveRimReentryProfile,
} from './public.ts';
import { resolveWat2Wasm } from './wasm/build.ts';
import { SIM_RIM_ASCENDER_KERNEL_WASM_B64 } from './wasm/bytes.ts';
import {
  decodeBase64Pure,
  disposeRimAscenderWasmInstance,
  getRimAscenderWasmMemoryBytes,
  RIM_ASCENDER_KERNEL_WASM_BYTE_LENGTH,
  RIM_ASCENDER_WASM_IDLE_MS,
  resetRimAscenderWasmRuntimeForTest,
} from './wasm/runtime.ts';

const wasmDir = join(dirname(fileURLToPath(import.meta.url)), 'wasm');

function presetSpec(ringClass: 'bishop' | 'small' | 'orbital' | 'tuned' | 'great'): RingSpec {
  const override = presets[ringClass];
  return ringSpecFromName(`rim-ascender-wasm-${ringClass}`, override ?? { ringClass }).spec;
}

function relOrAbsDiff(a: number, b: number): number {
  if (Object.is(a, b)) return 0;
  if (!Number.isFinite(a) || !Number.isFinite(b)) return Number.POSITIVE_INFINITY;
  const scale = Math.max(1, Math.abs(a), Math.abs(b));
  return Math.abs(a - b) / scale;
}

function assertNoNegZero(val: number): void {
  expect(Object.is(val, -0)).toBe(false);
}

function assertClimbParity(wasmRes: RimClimbProfileResult, tsRes: RimClimbProfileResult): number {
  expect(wasmRes.valid).toBe(tsRes.valid);
  expect(wasmRes.rimSide).toBe(tsRes.rimSide);
  expect(wasmRes.reachesVacuum).toBe(tsRes.reachesVacuum);
  expect(wasmRes.withinComfortLimit).toBe(tsRes.withinComfortLimit);
  expect(wasmRes.samples.length).toBe(tsRes.samples.length);

  const pairs: readonly (readonly [number, number])[] = [
    [wasmRes.rimWallUM, tsRes.rimWallUM],
    [wasmRes.startAltitudeM, tsRes.startAltitudeM],
    [wasmRes.targetAltitudeM, tsRes.targetAltitudeM],
    [wasmRes.verticalGainM, tsRes.verticalGainM],
    [wasmRes.trackLengthM, tsRes.trackLengthM],
    [wasmRes.totalTimeS, tsRes.totalTimeS],
    [wasmRes.peakSpeedMps, tsRes.peakSpeedMps],
    [wasmRes.peakGLoad, tsRes.peakGLoad],
    [wasmRes.peakCoriolisAccelMps2, tsRes.peakCoriolisAccelMps2],
    [wasmRes.peakMechanicalPowerW, tsRes.peakMechanicalPowerW],
    [wasmRes.peakElectricalPowerW, tsRes.peakElectricalPowerW],
    [wasmRes.peakDynamicPressurePa, tsRes.peakDynamicPressurePa],
    [wasmRes.totalGravityWorkJ, tsRes.totalGravityWorkJ],
    [wasmRes.totalDragEnergyJ, tsRes.totalDragEnergyJ],
    [wasmRes.totalElectricalEnergyJ, tsRes.totalElectricalEnergyJ],
    [wasmRes.cabinPressurizationAltitudeM, tsRes.cabinPressurizationAltitudeM],
    [wasmRes.cabinPressurizationTimeS, tsRes.cabinPressurizationTimeS],
    [wasmRes.vacuumEntryAltitudeM, tsRes.vacuumEntryAltitudeM],
    [wasmRes.vacuumEntryTimeS, tsRes.vacuumEntryTimeS],
    [wasmRes.potentialEnergyRelErr, tsRes.potentialEnergyRelErr],
  ];

  let maxErr = 0;
  for (const [a, b] of pairs) {
    assertNoNegZero(a);
    const err = relOrAbsDiff(a, b);
    if (err > maxErr) maxErr = err;
    expect(err).toBeLessThan(1e-12);
  }

  for (let i = 0; i < wasmRes.samples.length; i++) {
    const ws = wasmRes.samples[i];
    const ts = tsRes.samples[i];
    expect(ws && ts).toBeTruthy();
    if (!ws || !ts) continue;
    expect(ws.requiresPressurization).toBe(ts.requiresPressurization);
    expect(ws.inVacuum).toBe(ts.inVacuum);
    for (const [a, b] of [
      [ws.timeS, ts.timeS],
      [ws.altitudeM, ts.altitudeM],
      [ws.speedMps, ts.speedMps],
      [ws.feltGLoad, ts.feltGLoad],
      [ws.electricalPowerW, ts.electricalPowerW],
      [ws.earthRelativeDensity, ts.earthRelativeDensity],
    ] as const) {
      assertNoNegZero(a);
      const err = relOrAbsDiff(a, b);
      if (err > maxErr) maxErr = err;
      expect(err).toBeLessThan(1e-12);
    }
  }
  return maxErr;
}

function assertReentryParity(wasmRes: RimReentryResult, tsRes: RimReentryResult): number {
  expect(wasmRes.valid).toBe(tsRes.valid);
  expect(wasmRes.completed).toBe(tsRes.completed);
  expect(wasmRes.rimSide).toBe(tsRes.rimSide);
  expect(wasmRes.direction).toBe(tsRes.direction);
  expect(wasmRes.withinComfortLimit).toBe(tsRes.withinComfortLimit);
  expect(wasmRes.samples.length).toBe(tsRes.samples.length);

  const pairs: readonly (readonly [number, number])[] = [
    [wasmRes.startAltitudeM, tsRes.startAltitudeM],
    [wasmRes.targetAltitudeM, tsRes.targetAltitudeM],
    [wasmRes.entrySpeedMps, tsRes.entrySpeedMps],
    [wasmRes.finalSpeedMps, tsRes.finalSpeedMps],
    [wasmRes.maxComfortG, tsRes.maxComfortG],
    [wasmRes.durationS, tsRes.durationS],
    [wasmRes.arcDistanceM, tsRes.arcDistanceM],
    [wasmRes.peakGLoad, tsRes.peakGLoad],
    [wasmRes.peakDynamicPressurePa, tsRes.peakDynamicPressurePa],
    [wasmRes.peakHeatFluxProxyWm2, tsRes.peakHeatFluxProxyWm2],
    [wasmRes.regenEnergyRecoveredJ, tsRes.regenEnergyRecoveredJ],
    [wasmRes.aeroDissipatedEnergyJ, tsRes.aeroDissipatedEnergyJ],
    [wasmRes.landedPos.ts0, tsRes.landedPos.ts0],
    [wasmRes.landedPos.s, tsRes.landedPos.s],
    [wasmRes.landedPos.u, tsRes.landedPos.u],
    [wasmRes.landedPos.h, tsRes.landedPos.h],
  ];

  let maxErr = 0;
  for (const [a, b] of pairs) {
    assertNoNegZero(a);
    const err = relOrAbsDiff(a, b);
    if (err > maxErr) maxErr = err;
    expect(err).toBeLessThan(1e-12);
  }

  for (let i = 0; i < wasmRes.samples.length; i++) {
    const ws = wasmRes.samples[i];
    const ts = tsRes.samples[i];
    expect(ws && ts).toBeTruthy();
    if (!ws || !ts) continue;
    for (const [a, b] of [
      [ws.timeS, ts.timeS],
      [ws.altitudeM, ts.altitudeM],
      [ws.speedMps, ts.speedMps],
      [ws.descentSpeedMps, ts.descentSpeedMps],
      [ws.feltGLoad, ts.feltGLoad],
      [ws.aeroDecelMps2, ts.aeroDecelMps2],
      [ws.retroDecelMps2, ts.retroDecelMps2],
      [ws.dynamicPressurePa, ts.dynamicPressurePa],
      [ws.heatFluxProxyWm2, ts.heatFluxProxyWm2],
    ] as const) {
      assertNoNegZero(a);
      const err = relOrAbsDiff(a, b);
      if (err > maxErr) maxErr = err;
      expect(err).toBeLessThan(1e-12);
    }
  }
  return maxErr;
}

describe('rim-ascender WAT/WASM physics kernel (#173)', () => {
  it('enforces <= 4,096 B binary cap, zero imports, static 1-page memory, pure-JS decode, and wat2wasm parity', () => {
    const committedWasm = new Uint8Array(readFileSync(join(wasmDir, 'rim-ascender-kernel.wasm')));
    const watSource = readFileSync(join(wasmDir, 'rim-ascender-kernel.wat'), 'utf8');
    const runtimeSource = readFileSync(join(wasmDir, 'runtime.ts'), 'utf8');
    const bytesSource = readFileSync(join(wasmDir, 'bytes.ts'), 'utf8');

    expect(committedWasm.byteLength).toBeGreaterThan(100);
    expect(committedWasm.byteLength).toBeLessThanOrEqual(4096);
    expect(RIM_ASCENDER_KERNEL_WASM_BYTE_LENGTH).toBe(committedWasm.byteLength);
    expect(WebAssembly.validate(committedWasm)).toBe(true);

    // Pure-JS base64 decoder matches committed .wasm byte-for-byte with zero atob/Buffer in runtime/bytes.
    const decoded = decodeBase64Pure(SIM_RIM_ASCENDER_KERNEL_WASM_B64);
    expect(decoded.byteLength).toBe(committedWasm.byteLength);
    for (let i = 0; i < committedWasm.byteLength; i++) {
      expect(decoded[i]).toBe(committedWasm[i]);
    }
    expect(runtimeSource).not.toMatch(/\batob\s*\(/);
    expect(runtimeSource).not.toMatch(/\bBuffer\s*\./);
    expect(bytesSource).not.toMatch(/\batob\s*\(/);
    expect(bytesSource).not.toMatch(/\bBuffer\s*\./);

    // Static 1-page memory (65,536 B), zero memory.grow, zero imports, exact exports.
    const watCode = watSource.replace(/;;[^\n]*/g, '');
    expect(watCode).toContain('(memory (export "memory") 1 1)');
    expect(watCode).not.toContain('memory.grow');
    expect(watCode).not.toContain('(import ');

    const mod = new WebAssembly.Module(committedWasm);
    expect(WebAssembly.Module.imports(mod)).toEqual([]);
    const exportNames = WebAssembly.Module.exports(mod)
      .map((e) => e.name)
      .sort();
    expect(exportNames).toEqual(['memory', 'solve_climb_profile', 'solve_reentry_profile']);
    const inst = new WebAssembly.Instance(mod);
    const mem = inst.exports.memory as WebAssembly.Memory;
    expect(mem.buffer.byteLength).toBe(65_536);

    // Bit-exact wat2wasm parity when wabt is present on this machine.
    const wat2wasm = resolveWat2Wasm();
    if (wat2wasm) {
      const tmp = mkdtempSync(join(tmpdir(), 'rim-ascender-wat-test-'));
      try {
        const outPath = join(tmp, 'rebuilt.wasm');
        execFileSync(wat2wasm, [join(wasmDir, 'rim-ascender-kernel.wat'), '-o', outPath]);
        const rebuilt = new Uint8Array(readFileSync(outPath));
        expect(rebuilt.byteLength).toBe(committedWasm.byteLength);
        for (let i = 0; i < committedWasm.byteLength; i++) {
          expect(rebuilt[i]).toBe(committedWasm[i]);
        }
      } finally {
        rmSync(tmp, { recursive: true, force: true });
      }
    }
  });

  it('matches pure-TS fallback within < 1e-12 across all 5 ring presets, edge cases, sample counts, and Pass-2 reentry', () => {
    expect(isRimAscenderWasmAvailable()).toBe(true);
    expect(isRimAscenderWasmEnabled()).toBe(true);

    const classes = ['bishop', 'small', 'orbital', 'tuned', 'great'] as const;
    const specs = classes.map((c) => presetSpec(c));
    const bishopSpec = presetSpec('bishop');
    const orbitalSpec = presetSpec('orbital');
    const airless = { ...bishopSpec, atmosphere: { ...bishopSpec.atmosphere, density: 0 } };
    const dense = { ...orbitalSpec, atmosphere: { ...orbitalSpec.atmosphere, density: 2.5 } };
    const allSpecs = [...specs, airless, dense];

    const climbCases: readonly RimClimbProfileInput[] = [
      { rimSide: 'north', cruiseSpeedMps: 180, maxComfortG: 2.5, recordSamples: 0 },
      {
        rimSide: 'south',
        trackSinTheta: 0.45,
        cruiseSpeedMps: 240,
        maxComfortG: 3.0,
        recordSamples: 1,
      },
      {
        rimSide: 'north',
        startAltitudeM: 500,
        targetAltitudeM: 1200,
        cruiseSpeedMps: 300,
        recordSamples: 2,
      },
      { rimSide: 'south', startAltitudeM: 1000, targetAltitudeM: 1000, recordSamples: 16 },
      {
        rimSide: 'north',
        segments: 128,
        cruiseSpeedMps: 450,
        maxAccelMps2: 12,
        maxComfortG: 4.0,
        recordSamples: 16,
      },
      { rimSide: 'south', trackSinTheta: 0.7, cruiseSpeedMps: 150, recordSamples: 128 },
    ];

    let maxClimbErr = 0;
    try {
      for (const spec of allSpecs) {
        for (const input of climbCases) {
          setRimAscenderWasmEnabled(true);
          const wasmRes = solveRimClimbProfile(spec, input);
          setRimAscenderWasmEnabled(false);
          const tsRes = solveRimClimbProfile(spec, input);
          const err = assertClimbParity(wasmRes, tsRes);
          if (err > maxClimbErr) maxClimbErr = err;
        }
      }

      const reentryCases: readonly RimReentryInput[] = [
        {
          rimSide: 'north',
          direction: 'anti-spin',
          entrySpeedMps: 2000,
          maxComfortG: 3.0,
          recordSamples: 0,
        },
        {
          rimSide: 'south',
          direction: 'spinward',
          entrySpeedMps: 2500,
          maxComfortG: 3.0,
          recordSamples: 1,
        },
        {
          rimSide: 'north',
          direction: 'anti-spin',
          entrySpeedMps: 12_000,
          targetSpeedMps: 40,
          maxComfortG: 2.0,
          recordSamples: 16,
          startPos: { ts0: 0, s: 12.5, u: 0, h: 100_000 },
        },
        {
          // Extreme ts0 = 1e308 seam wrap + negative zero inputs.
          rimSide: 'south',
          direction: 'anti-spin',
          startAltitudeM: 60_000,
          targetAltitudeM: -0,
          entrySpeedMps: 1500,
          targetSpeedMps: -0,
          maxComfortG: 2.8,
          stepS: 2.0,
          recordSamples: 2,
          startPos: { ts0: 1e308, s: 12.5, u: -0, h: 60_000 },
        },
        {
          // Forces > 512 integration steps to exercise WASM Pass-2 exact in-place downsampling!
          rimSide: 'north',
          direction: 'anti-spin',
          entrySpeedMps: 8000,
          targetSpeedMps: 40,
          maxComfortG: 2.2,
          stepS: 0.4,
          recordSamples: 128,
        },
        {
          // Zero entry speed already at target altitude (1 step, rawCnt = 2).
          rimSide: 'north',
          direction: 'spinward',
          startAltitudeM: 0,
          targetAltitudeM: 0,
          entrySpeedMps: 0,
          targetSpeedMps: 40,
          recordSamples: 16,
        },
      ];

      let maxReentryErr = 0;
      for (const spec of allSpecs) {
        for (const input of reentryCases) {
          setRimAscenderWasmEnabled(true);
          const wasmRes = solveRimReentryProfile(spec, input);
          setRimAscenderWasmEnabled(false);
          const tsRes = solveRimReentryProfile(spec, input);
          const err = assertReentryParity(wasmRes, tsRes);
          if (err > maxReentryErr) maxReentryErr = err;
        }
      }

      // Guard invalid / NaN / malformed inputs identically on both paths.
      setRimAscenderWasmEnabled(true);
      const badClimbWasm = solveRimClimbProfile(null);
      const badReentryWasm = solveRimReentryProfile(specs[0], { entrySpeedMps: Number.NaN });
      setRimAscenderWasmEnabled(false);
      const badClimbTs = solveRimClimbProfile(null);
      const badReentryTs = solveRimReentryProfile(specs[0], { entrySpeedMps: Number.NaN });
      expect(badClimbWasm).toEqual(badClimbTs);
      expect(badReentryWasm).toEqual(badReentryTs);
      expect(badClimbWasm.valid).toBe(false);
      expect(badReentryWasm.valid).toBe(false);

      console.info(
        `[rim-ascender/wasm] parity verified across ${allSpecs.length} specs: maxClimbErr=${maxClimbErr.toExponential(3)} maxReentryErr=${maxReentryErr.toExponential(3)} (< 1e-12)`,
      );
    } finally {
      setRimAscenderWasmEnabled(true);
    }
  });

  it('falls back transparently to pure TS when WebAssembly is missing or throws during instantiation', () => {
    const orbital = presetSpec('orbital');
    const savedWebAssembly = globalThis.WebAssembly;
    setRimAscenderWasmEnabled(false);
    const tsClimb = solveRimClimbProfile(orbital, { cruiseSpeedMps: 200, recordSamples: 8 });
    const tsReentry = solveRimReentryProfile(orbital, { entrySpeedMps: 3000, recordSamples: 8 });

    try {
      // Case 1: WebAssembly missing (undefined)
      resetRimAscenderWasmRuntimeForTest();
      Object.defineProperty(globalThis, 'WebAssembly', {
        value: undefined,
        configurable: true,
        writable: true,
      });
      expect(isRimAscenderWasmAvailable()).toBe(false);
      expect(solveRimClimbProfile(orbital, { cruiseSpeedMps: 200, recordSamples: 8 })).toEqual(
        tsClimb,
      );
      expect(solveRimReentryProfile(orbital, { entrySpeedMps: 3000, recordSamples: 8 })).toEqual(
        tsReentry,
      );

      // Case 2: WebAssembly.Module constructor throws (e.g. CSP disallowing wasm-eval)
      resetRimAscenderWasmRuntimeForTest();
      Object.defineProperty(globalThis, 'WebAssembly', {
        value: {
          Module: function throwingModule() {
            throw new Error('CSP blocked WebAssembly.Module');
          },
          Instance: savedWebAssembly.Instance,
          Memory: savedWebAssembly.Memory,
        },
        configurable: true,
        writable: true,
      });
      expect(isRimAscenderWasmAvailable()).toBe(false);
      expect(solveRimClimbProfile(orbital, { cruiseSpeedMps: 200, recordSamples: 8 })).toEqual(
        tsClimb,
      );
      expect(solveRimReentryProfile(orbital, { entrySpeedMps: 3000, recordSamples: 8 })).toEqual(
        tsReentry,
      );
    } finally {
      Object.defineProperty(globalThis, 'WebAssembly', {
        value: savedWebAssembly,
        configurable: true,
        writable: true,
      });
      resetRimAscenderWasmRuntimeForTest();
    }
    expect(isRimAscenderWasmAvailable()).toBe(true);
  });

  it('measures WASM vs pure-TS wall-clock speedup under Rule-9 10x budget cap', async () => {
    const orbital = presetSpec('orbital');
    const great = presetSpec('great');
    const BATCH = 40;

    try {
      setRimAscenderWasmEnabled(true);
      const wasmBudget = await measureBudget(
        () => {
          for (let i = 0; i < BATCH; i++) {
            solveRimClimbProfile(orbital, {
              cruiseSpeedMps: 180 + i,
              segments: 64,
              maxComfortG: 3.0,
            });
            solveRimReentryProfile(great, {
              entrySpeedMps: 4000 + i * 50,
              maxComfortG: 2.5,
            });
          }
        },
        { rounds: 5, warmups: 2 },
      );

      setRimAscenderWasmEnabled(false);
      const tsBudget = await measureBudget(
        () => {
          for (let i = 0; i < BATCH; i++) {
            solveRimClimbProfile(orbital, {
              cruiseSpeedMps: 180 + i,
              segments: 64,
              maxComfortG: 3.0,
            });
            solveRimReentryProfile(great, {
              entrySpeedMps: 4000 + i * 50,
              maxComfortG: 2.5,
            });
          }
        },
        { rounds: 5, warmups: 2 },
      );

      const wasmPerCallMs = wasmBudget.ms / BATCH;
      const wasmNormMs = wasmBudget.normalisedMs / BATCH;
      const tsPerCallMs = tsBudget.ms / BATCH;
      const speedup = tsPerCallMs / Math.max(wasmPerCallMs, 1e-6);

      console.info(
        `[rim-ascender/wasm] climb+reentry: wasm=${wasmPerCallMs.toFixed(4)}ms/call (norm=${wasmNormMs.toFixed(4)}ms) vs ts=${tsPerCallMs.toFixed(4)}ms/call (${speedup.toFixed(2)}x speedup, factor=${wasmBudget.runnerFactor.toFixed(2)})`,
      );
      // Rule-9 10x CI cap (real budget <= 0.05 ms/call -> 10x cap 0.5 ms/call).
      expect(wasmNormMs).toBeLessThan(0.5);
    } finally {
      setRimAscenderWasmEnabled(true);
    }
  });

  it('uses fixed-width v128 SIMD with zero Relaxed SIMD and releases 64 KiB via 1,000 ms .unref() idle disposal (#6808)', () => {
    const watCode = readFileSync(join(wasmDir, 'rim-ascender-kernel.wat'), 'utf8').replace(
      /;;[^\n]*/g,
      '',
    );
    const simdOps = watCode.match(/\b(?:v128|f64x2|f32x4|i32x4)\.[a-z0-9_]+\b/g) ?? [];
    expect(simdOps.length).toBeGreaterThan(0);
    expect(watCode).not.toMatch(/\brelaxed\b/i);

    const wasmBytes = new Uint8Array(readFileSync(join(wasmDir, 'rim-ascender-kernel.wasm')));
    expect(wasmBytes.includes(0xfd)).toBe(true);

    const runtimeSrc = readFileSync(join(wasmDir, 'runtime.ts'), 'utf8');
    expect(runtimeSrc).not.toContain('Date.now');
    expect(runtimeSrc).toContain('disposeRimAscenderWasmInstance');

    const orbital = presetSpec('orbital');
    vi.useFakeTimers();
    const clearSpy = vi.spyOn(globalThis, 'clearTimeout');
    const modSpy = vi.spyOn(WebAssembly, 'Module');
    try {
      resetRimAscenderWasmRuntimeForTest();
      const first = solveRimClimbProfile(orbital, { cruiseSpeedMps: 200, recordSamples: 8 });
      expect(first.valid).toBe(true);
      expect(modSpy).toHaveBeenCalledTimes(1);
      expect(getRimAscenderWasmMemoryBytes()).toBe(65_536);

      vi.advanceTimersByTime(RIM_ASCENDER_WASM_IDLE_MS - 1);
      expect(getRimAscenderWasmMemoryBytes()).toBe(65_536);

      vi.advanceTimersByTime(1);
      expect(getRimAscenderWasmMemoryBytes()).toBe(0);

      // Re-instantiating reuses cached WebAssembly.Module without recompiling.
      const second = solveRimClimbProfile(orbital, { cruiseSpeedMps: 200, recordSamples: 8 });
      expect(second).toEqual(first);
      expect(modSpy).toHaveBeenCalledTimes(1);
      expect(getRimAscenderWasmMemoryBytes()).toBe(65_536);

      // Manual disposal clears its pending idle timer.
      const clearsBefore = clearSpy.mock.calls.length;
      disposeRimAscenderWasmInstance();
      expect(clearSpy.mock.calls.length).toBeGreaterThan(clearsBefore);
      expect(getRimAscenderWasmMemoryBytes()).toBe(0);
    } finally {
      modSpy.mockRestore();
      clearSpy.mockRestore();
      resetRimAscenderWasmRuntimeForTest();
      vi.useRealTimers();
    }
  });
});
