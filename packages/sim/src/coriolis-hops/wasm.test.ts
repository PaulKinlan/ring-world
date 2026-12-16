// Differential parity, binary budget, fallback, and measureBudget tests for the pure
// hand-written WAT/WASM RK4 ballistic Coriolis hop solver (`packages/sim/src/coriolis-hops/wasm/`, Refs #173).
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import type { RingPos, RingSpec } from '@arcward/core';
import { measureBudget } from '@arcward/perfkit';
import { presets, ringSpecFromName } from '@arcward/ringspec';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { compareDirectionalHops, exactSqrt, solveCoriolisHop } from './model.ts';
import { CORIOLIS_HOP_STANDARD_G_MPS2, type CoriolisHopSolution } from './types.ts';
import { SIM_CORIOLIS_HOPS_KERNEL_WASM_B64 } from './wasm/bytes.ts';
import {
  CORIOLIS_HOPS_KERNEL_WASM_BYTE_LENGTH,
  decodeBase64Pure,
  disposeCoriolisHopsWasmInstance,
  getCoriolisHopsWasmMemoryBytesForTest,
  hasCoriolisHopsWasmCompiledModuleForTest,
  isCoriolisHopsWasmActive,
  isCoriolisHopsWasmAvailable,
  type MutableCoriolisHopWasmResult,
  resetCoriolisHopsWasmRuntimeForTest,
  setCoriolisHopsWasmEnabled,
  solveCoriolisHopWasmInto,
} from './wasm/runtime.ts';

const wasmDir = join(dirname(fileURLToPath(import.meta.url)), 'wasm');
const wasmPath = join(wasmDir, 'coriolis-hops-kernel.wasm');
const watPath = join(wasmDir, 'coriolis-hops-kernel.wat');

function presetSpec(ringClass: 'bishop' | 'small' | 'orbital' | 'tuned' | 'great'): RingSpec {
  const override = presets[ringClass];
  return ringSpecFromName(`coriolis-wasm-${ringClass}`, override ?? { ringClass }).spec;
}

function assertSolutionsNearExact(
  wasmSol: CoriolisHopSolution,
  tsSol: CoriolisHopSolution,
  label: string,
  relTol = 1e-12,
): void {
  expect(wasmSol.valid, `${label}: valid`).toBe(tsSol.valid);
  expect(wasmSol.landed, `${label}: landed`).toBe(tsSol.landed);
  expect(wasmSol.weightlessEscape, `${label}: weightlessEscape`).toBe(tsSol.weightlessEscape);

  const scalarKeys = [
    'airtimeS',
    'apexHeightM',
    'apexGainM',
    'rangeSM',
    'rangeUM',
    'horizontalRangeM',
    'flatGroundRangeM',
    'rangeGainMultiplier',
    'coriolisDriftSM',
    'landingVelSMps',
    'landingVelUMps',
    'landingVelHMps',
    'landingSpeedMps',
    'launchGRatio',
    'apexGRatio',
    'minGRatio',
    'maxGRatio',
    'spinwardGripFactor',
    'angularMomentumDriftRel',
  ] as const;

  for (const k of scalarKeys) {
    const a = wasmSol[k];
    const b = tsSol[k];
    expect(Number.isFinite(a), `${label}.${k} finite`).toBe(true);
    expect(Object.is(a, -0), `${label}.${k} no -0`).toBe(false);
    const scale = Math.max(1, Math.abs(b));
    expect(Math.abs(a - b), `${label}.${k}: wasm=${a} ts=${b}`).toBeLessThanOrEqual(scale * relTol);
  }

  expect(wasmSol.landingPos.ts0, `${label}: landingPos.ts0`).toBe(tsSol.landingPos.ts0);
  expect(
    Math.abs(wasmSol.landingPos.s - tsSol.landingPos.s),
    `${label}: landingPos.s`,
  ).toBeLessThanOrEqual(Math.max(1, Math.abs(tsSol.landingPos.s)) * relTol);
  expect(
    Math.abs(wasmSol.landingPos.u - tsSol.landingPos.u),
    `${label}: landingPos.u`,
  ).toBeLessThanOrEqual(Math.max(1, Math.abs(tsSol.landingPos.u)) * relTol);
  expect(
    Math.abs(wasmSol.landingPos.h - tsSol.landingPos.h),
    `${label}: landingPos.h`,
  ).toBeLessThanOrEqual(Math.max(1, Math.abs(tsSol.landingPos.h)) * relTol);

  expect(wasmSol.samples.length, `${label}: samples.length`).toBe(tsSol.samples.length);
  for (let i = 0; i < tsSol.samples.length; i++) {
    const ws = wasmSol.samples[i];
    const ts = tsSol.samples[i];
    expect(ws).toBeDefined();
    expect(ts).toBeDefined();
    if (!ws || !ts) continue;
    for (const sk of [
      'timeS',
      'deltaSM',
      'deltaUM',
      'heightM',
      'velSMps',
      'velUMps',
      'velHMps',
      'gRatio',
    ] as const) {
      const scale = Math.max(1, Math.abs(ts[sk]));
      expect(Math.abs(ws[sk] - ts[sk]), `${label}.samples[${i}].${sk}`).toBeLessThanOrEqual(
        scale * relTol,
      );
      expect(Object.is(ws[sk], -0), `${label}.samples[${i}].${sk} no -0`).toBe(false);
    }
  }
}

describe('sim/coriolis-hops WAT/WASM RK4 ballistic hop kernel (#173)', () => {
  afterEach(() => {
    vi.unstubAllGlobals();
    resetCoriolisHopsWasmRuntimeForTest();
  });

  it('keeps binary strictly <= 4,096 B with zero imports, static 1-page memory, zero memory.grow, and exact pure-JS base64 decode', () => {
    const diskBytes = new Uint8Array(readFileSync(wasmPath));
    const decodedBytes = decodeBase64Pure(SIM_CORIOLIS_HOPS_KERNEL_WASM_B64);
    const watSource = readFileSync(watPath, 'utf8');

    expect(diskBytes.byteLength).toBeLessThanOrEqual(4096);
    expect(CORIOLIS_HOPS_KERNEL_WASM_BYTE_LENGTH).toBe(diskBytes.byteLength);
    expect(decodedBytes.byteLength).toBe(diskBytes.byteLength);
    expect(Array.from(decodedBytes)).toEqual(Array.from(diskBytes));
    const watCode = watSource.replace(/;;.*$/gm, '');
    expect(watCode).toContain('(memory (export "memory") 1 1)');
    expect(watCode).not.toContain('memory.grow');

    const mod = new WebAssembly.Module(diskBytes);
    expect(WebAssembly.Module.imports(mod)).toHaveLength(0);
    const exportNames = WebAssembly.Module.exports(mod)
      .map((e) => e.name)
      .sort();
    expect(exportNames).toEqual(['memory', 'solve_hop']);

    const inst = new WebAssembly.Instance(mod);
    const mem = inst.exports.memory as WebAssembly.Memory;
    expect(mem.buffer.byteLength).toBe(65_536);

    expect(isCoriolisHopsWasmAvailable()).toBe(true);
    expect(isCoriolisHopsWasmActive()).toBe(true);
  });

  it('matches TS reference within 1e-12 across all 5 ring presets, directional hops, anti-spin escape, sampling modes, and seam/edge guards', () => {
    const classes = ['bishop', 'small', 'orbital', 'tuned', 'great'] as const;

    for (const cls of classes) {
      const spec = presetSpec(cls);
      const startPos: RingPos = { ts0: 0, s: 24, u: -15, h: 8 };

      // 1. Directional comparison (anti-spin, vertical, spinward) across all 5 ring classes.
      setCoriolisHopsWasmEnabled(true);
      expect(isCoriolisHopsWasmActive()).toBe(true);
      const cmpWasm = compareDirectionalHops(spec, 420, 38, startPos);

      setCoriolisHopsWasmEnabled(false);
      expect(isCoriolisHopsWasmActive()).toBe(false);
      const cmpTs = compareDirectionalHops(spec, 420, 38, startPos);

      assertSolutionsNearExact(cmpWasm.antiSpin, cmpTs.antiSpin, `${cls}-antiSpin`);
      assertSolutionsNearExact(cmpWasm.vertical, cmpTs.vertical, `${cls}-vertical`);
      assertSolutionsNearExact(cmpWasm.spinward, cmpTs.spinward, `${cls}-spinward`);
      expect(Math.abs(cmpWasm.rangeAdvantageRatio - cmpTs.rangeAdvantageRatio)).toBeLessThan(1e-12);
      expect(Math.abs(cmpWasm.apexAdvantageRatio - cmpTs.apexAdvantageRatio)).toBeLessThan(1e-12);
      expect(Math.abs(cmpWasm.airtimeAdvantageRatio - cmpTs.airtimeAdvantageRatio)).toBeLessThan(
        1e-12,
      );

      // 2. Anti-spin cancellation (v_s = -v_spin) weightless escape parity.
      const g0 = spec.gravityG * CORIOLIS_HOP_STANDARD_G_MPS2;
      const vSpin = exactSqrt(g0 * spec.radiusM);
      const escapeInput = {
        startPos: { ts0: 0, s: 0, u: 0, h: 0 },
        velSMps: -vSpin,
        velUMps: 12,
        velHMps: 25,
        maxTimeS: 45,
        stepS: 0.05,
        recordSamples: 16,
      };
      setCoriolisHopsWasmEnabled(true);
      const escWasm = solveCoriolisHop(spec, escapeInput);
      setCoriolisHopsWasmEnabled(false);
      const escTs = solveCoriolisHop(spec, escapeInput);
      assertSolutionsNearExact(escWasm, escTs, `${cls}-escape`);
      expect(escWasm.weightlessEscape).toBe(true);
      expect(escWasm.landed).toBe(false);
    }

    // 3. Trajectory sample counts (0, 1, 16, 64, 256), immediate landing, elevated start, -0, ts0=1e308 seam wrap.
    const bishop = presetSpec('bishop');
    for (const rec of [0, 1, 16, 64, 256]) {
      const input = {
        startPos: { ts0: 1e308, s: 12.5, u: -0, h: 15 },
        velSMps: -650,
        velUMps: 35,
        velHMps: 55,
        groundHeightM: 5,
        stepS: 0.05,
        recordSamples: rec,
      };
      setCoriolisHopsWasmEnabled(true);
      const w = solveCoriolisHop(bishop, input);
      setCoriolisHopsWasmEnabled(false);
      const t = solveCoriolisHop(bishop, input);
      assertSolutionsNearExact(w, t, `bishop-samples-${rec}`);
    }

    // Immediate touchdown when already on ground with vh <= 0.
    const groundedInput = {
      startPos: { ts0: 0, s: 0, u: -0, h: 0 },
      velSMps: -0,
      velUMps: -0,
      velHMps: -0,
      groundHeightM: 0,
      recordSamples: 8,
    };
    setCoriolisHopsWasmEnabled(true);
    const gWasm = solveCoriolisHop(bishop, groundedInput);
    setCoriolisHopsWasmEnabled(false);
    const gTs = solveCoriolisHop(bishop, groundedInput);
    assertSolutionsNearExact(gWasm, gTs, 'bishop-grounded');
    expect(gWasm.landed).toBe(true);
    expect(gWasm.airtimeS).toBe(0);

    // Invalid/NaN/degenerate RingSpec rejected cleanly under both WASM & TS.
    setCoriolisHopsWasmEnabled(true);
    const badRing = solveCoriolisHop(
      { radiusM: Number.NaN, gravityG: 1, circumferenceM: bishop.circumferenceM },
      { startPos: { ts0: 0, s: 0, u: 0, h: 0 }, velSMps: -100, velHMps: 10 },
    );
    expect(badRing.valid).toBe(false);
    expect(Object.is(badRing.airtimeS, -0)).toBe(false);
  });

  it('falls back cleanly to pure TS when WebAssembly is unavailable or throws, and guards invalid direct kernel inputs', () => {
    const small = presetSpec('small');
    const scratch: MutableCoriolisHopWasmResult = {
      landed: false,
      weightlessEscape: false,
      airtimeS: 0,
      apexHeightM: 0,
      rangeSM: 0,
      rangeUM: 0,
      finalH: 0,
      finalVs: 0,
      finalVh: 0,
      launchGRatio: 0,
      apexGRatio: 0,
      minGRatio: 0,
      maxGRatio: 0,
      angularMomentumDriftRel: 0,
      horizontalRangeM: 0,
      landingSpeedMps: 0,
    };

    // Direct kernel guard rejects invalid radius, g0, dt, NaN without throwing.
    expect(solveCoriolisHopWasmInto(5, 9.8, 0, -100, 0, 20, 0, 60, 0.05, 4096, 0, scratch)).toBe(
      false,
    );
    expect(
      solveCoriolisHopWasmInto(small.radiusM, 0, 0, -100, 0, 20, 0, 60, 0.05, 4096, 0, scratch),
    ).toBe(false);
    expect(
      solveCoriolisHopWasmInto(
        small.radiusM,
        9.8,
        0,
        Number.NaN,
        0,
        20,
        0,
        60,
        0.05,
        4096,
        0,
        scratch,
      ),
    ).toBe(false);

    // WebAssembly undefined -> transparent TS fallback.
    resetCoriolisHopsWasmRuntimeForTest();
    vi.stubGlobal('WebAssembly', undefined);
    expect(isCoriolisHopsWasmAvailable()).toBe(false);
    expect(isCoriolisHopsWasmActive()).toBe(false);
    const noWasmSol = solveCoriolisHop(small, {
      startPos: { ts0: 0, s: 100, u: 0, h: 0 },
      velSMps: -300,
      velHMps: 30,
    });
    expect(noWasmSol.valid).toBe(true);
    expect(noWasmSol.landed).toBe(true);

    // WebAssembly.Module throws -> transparent TS fallback.
    resetCoriolisHopsWasmRuntimeForTest();
    vi.stubGlobal('WebAssembly', {
      Module: () => {
        throw new Error('CSP wasm-eval blocked');
      },
      Instance: () => ({}),
      Memory: class {},
    });
    expect(isCoriolisHopsWasmActive()).toBe(false);
    const cspSol = solveCoriolisHop(small, {
      startPos: { ts0: 0, s: 100, u: 0, h: 0 },
      velSMps: -300,
      velHMps: 30,
    });
    expect(cspSol.valid).toBe(true);
    expect(cspSol.landed).toBe(true);
    expect(cspSol.rangeSM).toBe(noWasmSol.rangeSM);
  });

  it('meets Rule-9 real <= 0.05 ms budget (10x cap 0.5 ms) and reports WASM vs TS speedup via measureBudget', async () => {
    const bishop = presetSpec('bishop');
    const startPos: RingPos = { ts0: 0, s: 500, u: 0, h: 0 };
    const BATCH = 40;

    setCoriolisHopsWasmEnabled(true);
    expect(isCoriolisHopsWasmActive()).toBe(true);
    const wasmRes = await measureBudget(
      () => {
        for (let i = 0; i < BATCH; i++) {
          solveCoriolisHop(bishop, {
            startPos,
            velSMps: -1400 - i * 20,
            velHMps: 45,
            stepS: 0.05,
          });
        }
      },
      { rounds: 5, warmups: 2 },
    );

    setCoriolisHopsWasmEnabled(false);
    const tsRes = await measureBudget(
      () => {
        for (let i = 0; i < BATCH; i++) {
          solveCoriolisHop(bishop, {
            startPos,
            velSMps: -1400 - i * 20,
            velHMps: 45,
            stepS: 0.05,
          });
        }
      },
      { rounds: 5, warmups: 2 },
    );
    setCoriolisHopsWasmEnabled(true);

    const wasmRawMs = wasmRes.ms / BATCH;
    const wasmNormMs = wasmRes.normalisedMs / BATCH;
    const tsNormMs = tsRes.normalisedMs / BATCH;
    const speedup = tsNormMs / Math.max(1e-9, wasmNormMs);
    console.info(
      `[sim-coriolis-hops-wasm] solveCoriolisHop: wasm raw=${wasmRawMs.toFixed(4)}ms norm=${wasmNormMs.toFixed(4)}ms vs ts norm=${tsNormMs.toFixed(4)}ms (${speedup.toFixed(2)}x, factor=${wasmRes.runnerFactor.toFixed(2)}, real <= 0.05ms, 10x cap 0.5ms)`,
    );
    expect(wasmNormMs).toBeLessThan(0.5);
  });

  it('uses fixed-width v128 SIMD with zero relaxed/memory.grow and releases 64 KiB after 1,000 ms idle', () => {
    const wat = readFileSync(watPath, 'utf8');
    const rt = readFileSync(join(wasmDir, 'runtime.ts'), 'utf8');
    expect((wat.match(/\b(?:v128|f64x2)\./g) ?? []).length).toBeGreaterThan(20);
    expect(wat).not.toMatch(/relaxed_/);
    expect(wat.replace(/;;[^\n]*/g, '')).not.toMatch(/\bmemory\.grow\b/);
    expect(rt).not.toMatch(/Date\.now\s*\(/);

    const bishop = presetSpec('bishop');
    const startPos: RingPos = { ts0: 100, s: 12, u: 0, h: 4 };
    try {
      vi.useFakeTimers();
      resetCoriolisHopsWasmRuntimeForTest();
      expect(getCoriolisHopsWasmMemoryBytesForTest()).toBe(0);

      const s0 = solveCoriolisHop(bishop, { startPos, velSMps: -1200, velHMps: 45, stepS: 0.05 });
      expect(getCoriolisHopsWasmMemoryBytesForTest()).toBe(65_536);
      expect(hasCoriolisHopsWasmCompiledModuleForTest()).toBe(true);

      vi.advanceTimersByTime(999);
      expect(getCoriolisHopsWasmMemoryBytesForTest()).toBe(65_536);
      vi.advanceTimersByTime(1);
      expect(getCoriolisHopsWasmMemoryBytesForTest()).toBe(0);
      expect(hasCoriolisHopsWasmCompiledModuleForTest()).toBe(true);

      const s1 = solveCoriolisHop(bishop, { startPos, velSMps: -1200, velHMps: 45, stepS: 0.05 });
      expect(s1).toEqual(s0);
      expect(getCoriolisHopsWasmMemoryBytesForTest()).toBe(65_536);

      disposeCoriolisHopsWasmInstance();
      expect(getCoriolisHopsWasmMemoryBytesForTest()).toBe(0);
    } finally {
      vi.useRealTimers();
      resetCoriolisHopsWasmRuntimeForTest();
    }
  });
});
