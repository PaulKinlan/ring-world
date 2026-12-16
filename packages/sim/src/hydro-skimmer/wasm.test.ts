import { execFileSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import type { RingPos, RingSpec } from '@arcward/core';
import { measureBudget } from '@arcward/perfkit';
import { presets, ringSpecFromName } from '@arcward/ringspec';
import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  isHydroSkimmerWasmAvailable,
  isHydroSkimmerWasmEnabled,
  type RiverSkimRunInput,
  type RiverSkimRunResult,
  setHydroSkimmerWasmEnabled,
  solveRiverSkimRun,
} from './public.ts';
import { resolveWat2Wasm } from './wasm/build.ts';
import {
  decodeBase64Pure,
  getHydroSkimmerWasmBytes,
  SIM_HYDRO_SKIMMER_KERNEL_WASM_B64,
  SIM_HYDRO_SKIMMER_KERNEL_WASM_BYTES,
} from './wasm/bytes.ts';
import {
  disposeHydroSkimmerWasmInstance,
  getActiveHydroSkimmerWasmInstance,
  getHydroSkimmerWasmMemoryBytesForTest,
  HYDRO_SKIMMER_WASM_MAX_BYTES,
  HYDRO_SKIMMER_WASM_PAGE_BYTES,
  hasHydroSkimmerWasmCompiledModuleForTest,
  resetHydroSkimmerWasmRuntimeForTests,
} from './wasm/runtime.ts';

const here = dirname(fileURLToPath(import.meta.url));
const wasmDir = join(here, 'wasm');

function presetSpec(ringClass: 'bishop' | 'small' | 'orbital' | 'tuned' | 'great'): RingSpec {
  const override = presets[ringClass];
  return ringSpecFromName(`hydro-skimmer-wasm-${ringClass}`, override ?? { ringClass }).spec;
}

function assertClose(actual: number, expected: number, label: string, tol = 1e-12): void {
  expect(Number.isFinite(actual), `${label}: actual not finite`).toBe(true);
  expect(Number.isFinite(expected), `${label}: expected not finite`).toBe(true);
  expect(Object.is(actual, -0), `${label}: actual is -0`).toBe(false);
  const scale = Math.max(1, Math.abs(expected));
  const err = Math.abs(actual - expected);
  expect(err, `${label}: actual=${actual} expected=${expected} err=${err}`).toBeLessThanOrEqual(
    tol * scale,
  );
}

function assertRunParity(
  wasmRes: RiverSkimRunResult,
  tsRes: RiverSkimRunResult,
  tag: string,
): void {
  expect(wasmRes.valid, `${tag}.valid`).toBe(tsRes.valid);
  expect(wasmRes.rideMode, `${tag}.rideMode`).toBe(tsRes.rideMode);
  expect(wasmRes.finalRegime, `${tag}.finalRegime`).toBe(tsRes.finalRegime);
  expect(wasmRes.reachedFoilBorne, `${tag}.reachedFoilBorne`).toBe(tsRes.reachedFoilBorne);
  expect(wasmRes.cavitated, `${tag}.cavitated`).toBe(tsRes.cavitated);
  expect(wasmRes.gliderHandoffAchieved, `${tag}.gliderHandoffAchieved`).toBe(
    tsRes.gliderHandoffAchieved,
  );
  assertClose(wasmRes.durationS, tsRes.durationS, `${tag}.durationS`);
  assertClose(wasmRes.distanceM, tsRes.distanceM, `${tag}.distanceM`);
  assertClose(wasmRes.finalSpeedMps, tsRes.finalSpeedMps, `${tag}.finalSpeedMps`);
  assertClose(wasmRes.peakSpeedMps, tsRes.peakSpeedMps, `${tag}.peakSpeedMps`);
  assertClose(wasmRes.foilTakeoffTimeS, tsRes.foilTakeoffTimeS, `${tag}.foilTakeoffTimeS`);
  assertClose(wasmRes.foilTimeFraction, tsRes.foilTimeFraction, `${tag}.foilTimeFraction`);
  assertClose(
    wasmRes.peakGliderClimbRateMps,
    tsRes.peakGliderClimbRateMps,
    `${tag}.peakGliderClimbRateMps`,
  );
  assertClose(
    wasmRes.peakCoriolisAccelMps2,
    tsRes.peakCoriolisAccelMps2,
    `${tag}.peakCoriolisAccelMps2`,
  );
  assertClose(
    wasmRes.minFoilDragDropRatio,
    tsRes.minFoilDragDropRatio,
    `${tag}.minFoilDragDropRatio`,
  );
  assertClose(
    wasmRes.totalPropulsionWorkJ,
    tsRes.totalPropulsionWorkJ,
    `${tag}.totalPropulsionWorkJ`,
  );
  assertClose(wasmRes.totalWakeEnergyJ, tsRes.totalWakeEnergyJ, `${tag}.totalWakeEnergyJ`);
  assertClose(wasmRes.energyPerKmJ, tsRes.energyPerKmJ, `${tag}.energyPerKmJ`);

  expect(wasmRes.endPos.ts0, `${tag}.endPos.ts0`).toBe(tsRes.endPos.ts0);
  assertClose(wasmRes.endPos.s, tsRes.endPos.s, `${tag}.endPos.s`);
  assertClose(wasmRes.endPos.u, tsRes.endPos.u, `${tag}.endPos.u`);
  assertClose(wasmRes.endPos.h, tsRes.endPos.h, `${tag}.endPos.h`);

  expect(wasmRes.samples.length, `${tag}.samples.length`).toBe(tsRes.samples.length);
  for (let i = 0; i < tsRes.samples.length; i++) {
    const ws = wasmRes.samples[i];
    const ts = tsRes.samples[i];
    expect(ws).toBeDefined();
    expect(ts).toBeDefined();
    if (!ws || !ts) continue;
    expect(ws.regime, `${tag}.samples[${i}].regime`).toBe(ts.regime);
    expect(ws.gliderHandoffReady, `${tag}.samples[${i}].gliderHandoffReady`).toBe(
      ts.gliderHandoffReady,
    );
    assertClose(ws.timeS, ts.timeS, `${tag}.samples[${i}].timeS`);
    assertClose(ws.distanceM, ts.distanceM, `${tag}.samples[${i}].distanceM`);
    assertClose(ws.groundSpeedMps, ts.groundSpeedMps, `${tag}.samples[${i}].groundSpeedMps`);
    assertClose(
      ws.waterRelativeSpeedMps,
      ts.waterRelativeSpeedMps,
      `${tag}.samples[${i}].waterRelativeSpeedMps`,
    );
    assertClose(ws.foilFraction, ts.foilFraction, `${tag}.samples[${i}].foilFraction`);
    assertClose(ws.totalDragForceN, ts.totalDragForceN, `${tag}.samples[${i}].totalDragForceN`);
    assertClose(ws.wakePowerW, ts.wakePowerW, `${tag}.samples[${i}].wakePowerW`);
  }
}

describe('sim/hydro-skimmer hand-written WAT/WASM physics kernel (#173)', () => {
  afterEach(() => {
    setHydroSkimmerWasmEnabled(true);
  });

  it('keeps binary <= 4,096 B, 0 imports, static 1-page memory, pure-JS base64, and bit-exact wat2wasm match', () => {
    const wasmFile = new Uint8Array(readFileSync(join(wasmDir, 'hydro-skimmer-kernel.wasm')));
    const decoded = getHydroSkimmerWasmBytes();
    const watSrc = readFileSync(join(wasmDir, 'hydro-skimmer-kernel.wat'), 'utf8');
    const bytesSrc = readFileSync(join(wasmDir, 'bytes.ts'), 'utf8');
    const runtimeSrc = readFileSync(join(wasmDir, 'runtime.ts'), 'utf8');

    expect(wasmFile.byteLength).toBeGreaterThan(0);
    expect(wasmFile.byteLength).toBeLessThanOrEqual(HYDRO_SKIMMER_WASM_MAX_BYTES);
    expect(SIM_HYDRO_SKIMMER_KERNEL_WASM_BYTES).toBe(wasmFile.byteLength);
    expect(decoded.byteLength).toBe(wasmFile.byteLength);
    for (let i = 0; i < wasmFile.byteLength; i++) {
      expect(decoded[i]).toBe(wasmFile[i]);
    }
    expect(decodeBase64Pure(SIM_HYDRO_SKIMMER_KERNEL_WASM_B64).byteLength).toBe(
      wasmFile.byteLength,
    );
    expect(decodeBase64Pure('').byteLength).toBe(0);
    expect(decodeBase64Pure('!invalid!').byteLength).toBe(0);

    // Zero runtime `atob` or `Buffer` calls in bytes.ts / runtime.ts (code lines only).
    const stripComments = (src: string): string =>
      src.replace(/\/\*[\s\S]*?\*\//g, '').replace(/\/\/.*$/gm, '');
    expect(stripComments(bytesSrc)).not.toMatch(/\b(atob|Buffer)\b/);
    expect(stripComments(runtimeSrc)).not.toMatch(/\b(atob|Buffer)\b/);

    // Static 1-page memory, zero `memory.grow`, zero imports (in non-comment WAT code).
    const watCode = watSrc.replace(/;;.*$/gm, '');
    expect(watCode).toContain('(memory (export "memory") 1 1)');
    expect(watCode).not.toContain('memory.grow');
    expect(watCode).not.toContain('(import ');

    expect(WebAssembly.validate(wasmFile)).toBe(true);
    const mod = new WebAssembly.Module(wasmFile);
    expect(WebAssembly.Module.imports(mod)).toHaveLength(0);
    const exportNames = WebAssembly.Module.exports(mod).map((e) => e.name);
    expect(exportNames).toContain('memory');
    expect(exportNames).toContain('solve_run');

    expect(isHydroSkimmerWasmAvailable()).toBe(true);
    expect(isHydroSkimmerWasmEnabled()).toBe(true);
    const inst = getActiveHydroSkimmerWasmInstance();
    expect(inst).not.toBeNull();
    expect(inst?.memory.buffer.byteLength).toBe(HYDRO_SKIMMER_WASM_PAGE_BYTES);

    // Bit-exact `build.ts --check` parity against `wat2wasm` when installed.
    if (resolveWat2Wasm()) {
      const out = execFileSync(
        process.execPath,
        ['--experimental-strip-types', join(wasmDir, 'build.ts'), '--check'],
        { encoding: 'utf8' },
      );
      expect(out).toContain('OK: hydro-skimmer-kernel.wasm');
    }
  });

  it('matches pure-TS solveRiverSkimRun within <= 1e-12 across all 5 rings, directions, regimes, cavitation, cascades, and sample counts', () => {
    const classes = ['bishop', 'small', 'orbital', 'tuned', 'great'] as const;
    const cases: { name: string; input: RiverSkimRunInput }[] = [
      {
        name: 'anti-spin-downstream-cascade-samples10',
        input: {
          startPos: { ts0: 0, s: 18, u: 120, h: 45 },
          channel: {
            currentSpeedMps: 6.5,
            flowDirS: -0.96,
            flowDirU: 0.28,
            slopeGrade: 0.004,
            channelWidthM: 320,
            bendCurvatureInvM: 1 / 1200,
            cascadeUpdraftMps: 7.5,
            cascadeMistDensity: 0.85,
          },
          rideMode: 'downstream',
          initialSpeedMps: 6,
          thrustN: 2200,
          durationS: 24,
          stepS: 0.2,
          recordSamples: 10,
        },
      },
      {
        name: 'spinward-upstream-no-cascade-samples0',
        input: {
          startPos: { ts0: 12, s: 140, u: -450, h: 12 },
          channel: {
            currentSpeedMps: 5.0,
            flowDirS: 1,
            flowDirU: 0,
            slopeGrade: 0.002,
            channelWidthM: 180,
            cascadeUpdraftMps: 0,
          },
          rideMode: 'upstream',
          initialSpeedMps: 7,
          thrustN: 2400,
          durationS: 30,
          stepS: 0.25,
          recordSamples: 0,
        },
      },
      {
        name: 'displacement-low-thrust-all-steps-recorded',
        input: {
          channel: { currentSpeedMps: 1.5, flowDirS: -1, flowDirU: 0, slopeGrade: 0 },
          rideMode: 'downstream',
          initialSpeedMps: 1.0,
          thrustN: 150,
          durationS: 10,
          stepS: 0.5,
          recordSamples: 64,
        },
      },
      {
        name: 'planing-regime-braking-deceleration',
        input: {
          channel: { currentSpeedMps: 3.0, flowDirS: -1, flowDirU: 0, slopeGrade: -0.008 },
          rideMode: 'downstream',
          initialSpeedMps: 18,
          thrustN: -400,
          durationS: 12,
          stepS: 0.1,
          recordSamples: 15,
        },
      },
      {
        name: 'cavitation-surge-extreme-speed',
        input: {
          channel: {
            currentSpeedMps: 4.0,
            flowDirS: -1,
            flowDirU: 0,
            slopeGrade: 0.015,
            cascadeUpdraftMps: 9.0,
          },
          craft: {
            cavitationIndex: 0.1,
            foilAreaM2: 0.09,
            massKg: 280,
          },
          rideMode: 'downstream',
          initialSpeedMps: 42,
          thrustN: 9500,
          durationS: 18,
          stepS: 0.15,
          recordSamples: 12,
        },
      },
      {
        name: 'max-2000-steps-max-128-samples-ts0-1e308',
        input: {
          startPos: { ts0: 1e308, s: 9.5, u: -0, h: -5 } as RingPos,
          channel: {
            currentSpeedMps: 7.0,
            flowDirS: -0.8,
            flowDirU: -0.6,
            slopeGrade: 0.003,
            cascadeUpdraftMps: 6.0,
          },
          rideMode: 'downstream',
          initialSpeedMps: 5,
          thrustN: 2100,
          durationS: 600,
          stepS: 0.02,
          recordSamples: 128,
        },
      },
    ];

    for (const c of classes) {
      const spec = presetSpec(c);
      for (const tc of cases) {
        setHydroSkimmerWasmEnabled(true);
        const wasmRes = solveRiverSkimRun(spec, tc.input);
        setHydroSkimmerWasmEnabled(false);
        const tsRes = solveRiverSkimRun(spec, tc.input);
        assertRunParity(wasmRes, tsRes, `${c}:${tc.name}`);
      }
    }
  });

  it('guards invalid direct WASM parameters and falls back cleanly when WebAssembly is missing or throws', () => {
    const inst = getActiveHydroSkimmerWasmInstance();
    expect(inst).not.toBeNull();
    if (inst) {
      // Invalid step count
      expect(inst.solveRun(0, 0)).toBe(-1);
      expect(inst.solveRun(-5, 0)).toBe(-1);
      // Invalid radius / NaN inputs
      inst.f64[0] = Number.NaN;
      inst.f64[1] = 9.8;
      inst.f64[5] = 0.25;
      inst.f64[13] = 320;
      inst.f64[14] = 0.08;
      inst.f64[15] = 1.05;
      inst.f64[17] = 0.14;
      expect(inst.solveRun(10, 0)).toBe(-1);
      inst.f64[0] = 0.5;
      expect(inst.solveRun(10, 0)).toBe(-1);
    }

    const bishop = presetSpec('bishop');
    const runInput: RiverSkimRunInput = {
      channel: { currentSpeedMps: 6, flowDirS: -1, flowDirU: 0, cascadeUpdraftMps: 7 },
      initialSpeedMps: 6,
      thrustN: 2200,
      durationS: 20,
      recordSamples: 8,
    };

    setHydroSkimmerWasmEnabled(true);
    const wasmBaseline = solveRiverSkimRun(bishop, runInput);

    // 1. Explicit disable falls back to pure-TS seamlessly.
    setHydroSkimmerWasmEnabled(false);
    expect(isHydroSkimmerWasmEnabled()).toBe(false);
    const tsDisabled = solveRiverSkimRun(bishop, runInput);
    assertRunParity(wasmBaseline, tsDisabled, 'explicit-disable');

    // 2. Missing global WebAssembly object falls back transparently.
    const origWasm = globalThis.WebAssembly;
    try {
      resetHydroSkimmerWasmRuntimeForTests();
      Object.defineProperty(globalThis, 'WebAssembly', {
        value: undefined,
        configurable: true,
        writable: true,
      });
      expect(isHydroSkimmerWasmAvailable()).toBe(false);
      const fallbackMissing = solveRiverSkimRun(bishop, runInput);
      assertRunParity(wasmBaseline, fallbackMissing, 'missing-wasm');

      // 3. Throwing WebAssembly.Module constructor falls back transparently.
      resetHydroSkimmerWasmRuntimeForTests();
      Object.defineProperty(globalThis, 'WebAssembly', {
        value: {
          Module: () => {
            throw new Error('CSP wasm-unsafe-eval blocked');
          },
          Instance: origWasm.Instance,
        },
        configurable: true,
        writable: true,
      });
      expect(isHydroSkimmerWasmAvailable()).toBe(false);
      const fallbackThrows = solveRiverSkimRun(bishop, runInput);
      assertRunParity(wasmBaseline, fallbackThrows, 'throwing-wasm');
    } finally {
      Object.defineProperty(globalThis, 'WebAssembly', {
        value: origWasm,
        configurable: true,
        writable: true,
      });
      resetHydroSkimmerWasmRuntimeForTests();
    }
    expect(isHydroSkimmerWasmAvailable()).toBe(true);
  });

  it('meets Rule-9 10x absolute CPU budget for 2,000-step WASM solveRiverSkimRun runs', async () => {
    const orbital = presetSpec('orbital');
    const runInput: RiverSkimRunInput = {
      channel: {
        currentSpeedMps: 6.5,
        flowDirS: -0.96,
        flowDirU: 0.28,
        slopeGrade: 0.004,
        cascadeUpdraftMps: 7.5,
      },
      rideMode: 'downstream',
      initialSpeedMps: 6,
      thrustN: 2200,
      durationS: 400,
      stepS: 0.2,
      recordSamples: 32,
    };

    setHydroSkimmerWasmEnabled(true);
    expect(isHydroSkimmerWasmAvailable()).toBe(true);

    // Real budget <= 0.20 ms per 2,000-step solve; Rule-9 10x CI cap <= 2.0 ms/solve.
    const BATCH = 20;
    const m = await measureBudget(
      () => {
        for (let i = 0; i < BATCH; i++) {
          solveRiverSkimRun(orbital, runInput);
        }
      },
      { rounds: 5, warmups: 2 },
    );
    const normPerSolveMs = m.normalisedMs / BATCH;
    console.info(
      `[hydro-skimmer-wasm] 2000-step solveRiverSkimRun: raw=${(m.ms / BATCH).toFixed(4)}ms norm=${normPerSolveMs.toFixed(4)}ms (10x cap <= 2.0ms, factor=${m.runnerFactor.toFixed(2)})`,
    );
    expect(normPerSolveMs).toBeLessThan(2.0);
  });

  it('uses fixed-width v128 SIMD with zero relaxed/memory.grow and releases 64 KiB after 1,000 ms idle', () => {
    const wat = readFileSync(join(wasmDir, 'hydro-skimmer-kernel.wat'), 'utf8');
    const rt = readFileSync(join(wasmDir, 'runtime.ts'), 'utf8');
    expect((wat.match(/\b(?:v128|f64x2|i8x16)\./g) ?? []).length).toBeGreaterThan(20);
    expect(wat).not.toMatch(/relaxed_/);
    expect(wat.replace(/;;[^\n]*/g, '')).not.toMatch(/\bmemory\.grow\b/);
    expect(rt).not.toMatch(/Date\.now\s*\(/);

    const orbital = presetSpec('orbital');
    const input: RiverSkimRunInput = {
      channel: {
        currentSpeedMps: 5,
        flowDirS: -1,
        flowDirU: 0,
        slopeGrade: 0.002,
        cascadeUpdraftMps: 6,
      },
      rideMode: 'downstream',
      initialSpeedMps: 6,
      thrustN: 2000,
      durationS: 40,
      stepS: 0.2,
      recordSamples: 8,
    };
    try {
      vi.useFakeTimers();
      resetHydroSkimmerWasmRuntimeForTests();
      expect(getHydroSkimmerWasmMemoryBytesForTest()).toBe(0);

      const r0 = solveRiverSkimRun(orbital, input);
      expect(getHydroSkimmerWasmMemoryBytesForTest()).toBe(HYDRO_SKIMMER_WASM_PAGE_BYTES);
      expect(hasHydroSkimmerWasmCompiledModuleForTest()).toBe(true);

      vi.advanceTimersByTime(999);
      expect(getHydroSkimmerWasmMemoryBytesForTest()).toBe(HYDRO_SKIMMER_WASM_PAGE_BYTES);
      vi.advanceTimersByTime(1);
      expect(getHydroSkimmerWasmMemoryBytesForTest()).toBe(0);
      expect(hasHydroSkimmerWasmCompiledModuleForTest()).toBe(true);

      const r1 = solveRiverSkimRun(orbital, input);
      expect(r1).toEqual(r0);
      expect(getHydroSkimmerWasmMemoryBytesForTest()).toBe(HYDRO_SKIMMER_WASM_PAGE_BYTES);

      disposeHydroSkimmerWasmInstance();
      expect(getHydroSkimmerWasmMemoryBytesForTest()).toBe(0);
    } finally {
      vi.useRealTimers();
      resetHydroSkimmerWasmRuntimeForTests();
    }
  });
});
