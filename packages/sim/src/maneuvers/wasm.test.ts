// WAT/WASM parity, binary budget, pure-TS fallback, and Rule-9 measureBudget tests for
// `packages/sim/src/maneuvers/` (Refs #736, #2219).
import { execFileSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { measureBudget } from '@arcward/perfkit';
import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  createCraftManeuverState,
  createManeuverStepOutput,
  detAsinUnit,
  detCos2Pi,
  detExpNeg,
  detSin2Pi,
  detSinQ1,
  recordBoostGatePass,
  stepCraftManeuversBatch,
  stepCraftManeuversInto,
} from './overdrive.ts';
import type {
  CraftManeuverInput,
  CraftManeuverState,
  CraftManeuverStepOutput,
  ManeuverCraftTier,
} from './types.ts';
import { MANEUVERS_KERNEL_WASM_B64 } from './wasm/bytes.ts';
import {
  decodeManeuversWasmB64,
  disposeManeuversWasmInstance,
  getManeuversWasmMemoryBytes,
  getManeuversWasmRuntime,
  isManeuversWasmActive,
  MANEUVERS_WASM_IDLE_MS,
  resetManeuversWasmCacheForTest,
  setForceManeuversTsFallback,
} from './wasm/runtime.ts';

const here = dirname(fileURLToPath(import.meta.url));
const wasmDir = join(here, 'wasm');
const wasmPath = join(wasmDir, 'maneuvers-kernel.wasm');
const watPath = join(wasmDir, 'maneuvers-kernel.wat');

function resolveWat2Wasm(): string | null {
  for (const candidate of ['wat2wasm', '/opt/homebrew/bin/wat2wasm']) {
    try {
      execFileSync(candidate, ['--version'], { stdio: 'ignore' });
      return candidate;
    } catch {
      // Check next binary location.
    }
  }
  return null;
}

function expectBitExactRecord(
  a: Record<string, unknown>,
  b: Record<string, unknown>,
  label: string,
): void {
  for (const key of Object.keys(a)) {
    const va = a[key];
    const vb = b[key];
    if (typeof va === 'number' && typeof vb === 'number') {
      expect(Object.is(va, vb), `${label}.${key} (${va} vs ${vb})`).toBe(true);
    } else {
      expect(va, `${label}.${key}`).toBe(vb);
    }
  }
}

function expectBitExactManeuvers(
  aSt: CraftManeuverState,
  bSt: CraftManeuverState,
  aOut: CraftManeuverStepOutput,
  bOut: CraftManeuverStepOutput,
  label: string,
): void {
  expect(aSt.tier, `${label}.tier`).toBe(bSt.tier);
  expect(Object.is(aSt.totalTimeS, bSt.totalTimeS), `${label}.totalTimeS`).toBe(true);
  expectBitExactRecord(
    aSt.overdrive as unknown as Record<string, unknown>,
    bSt.overdrive as unknown as Record<string, unknown>,
    `${label}.overdrive`,
  );
  expectBitExactRecord(
    aSt.aerobatic as unknown as Record<string, unknown>,
    bSt.aerobatic as unknown as Record<string, unknown>,
    `${label}.aerobatic`,
  );
  expectBitExactRecord(
    aSt.combo as unknown as Record<string, unknown>,
    bSt.combo as unknown as Record<string, unknown>,
    `${label}.combo`,
  );
  expectBitExactRecord(
    aSt.sonic as unknown as Record<string, unknown>,
    bSt.sonic as unknown as Record<string, unknown>,
    `${label}.sonic`,
  );
  expectBitExactRecord(
    aOut as unknown as Record<string, unknown>,
    bOut as unknown as Record<string, unknown>,
    `${label}.out`,
  );
}

describe('sim/maneuvers WAT/WASM overdrive & aerobatics kernel', () => {
  afterEach(() => {
    vi.resetModules();
    setForceManeuversTsFallback(false);
  });

  it('ships a <= 4,096 B zero-import static-1-page module matching bytes.ts and build.ts --check', async () => {
    const bytes = new Uint8Array(readFileSync(wasmPath));
    expect(bytes.byteLength).toBeGreaterThan(0);
    expect(bytes.byteLength).toBeLessThanOrEqual(4096);
    expect(WebAssembly.validate(bytes)).toBe(true);

    const watSource = readFileSync(watPath, 'utf8')
      .split('\n')
      .map((line) => line.replace(/;;.*$/, ''))
      .join('\n');
    expect(watSource).not.toContain('memory.grow');

    const mod = new WebAssembly.Module(bytes);
    expect(WebAssembly.Module.imports(mod)).toEqual([]);

    expect(isManeuversWasmActive()).toBe(true);
    const rt = getManeuversWasmRuntime();
    expect(rt).not.toBeNull();
    expect(rt?.byteLength).toBe(bytes.byteLength);
    expect(rt?.exports.mem.buffer.byteLength).toBe(65_536);

    if (resolveWat2Wasm() !== null) {
      execFileSync(process.execPath, [join(wasmDir, 'build.ts'), '--check'], { stdio: 'pipe' });
    }

    const savedAtob = globalThis.atob;
    const savedWasm = globalThis.WebAssembly;
    try {
      (globalThis as { atob?: unknown }).atob = undefined;
      const decoded = decodeManeuversWasmB64(MANEUVERS_KERNEL_WASM_B64);
      expect(Buffer.compare(bytes, decoded)).toBe(0);

      // Cold import with WebAssembly === undefined falls back transparently to pure TS.
      vi.resetModules();
      (globalThis as { WebAssembly?: unknown }).WebAssembly = undefined;
      const noWasmRt = await import('./wasm/runtime.ts');
      const noWasmOd = await import('./overdrive.ts');
      expect(noWasmRt.isManeuversWasmActive()).toBe(false);
      expect(noWasmRt.getManeuversWasmRuntime()).toBeNull();
      const st = noWasmOd.createCraftManeuverState('ship');
      const out = noWasmOd.createManeuverStepOutput();
      noWasmOd.stepCraftManeuversInto(
        st,
        { boostHeld: true, speedMps: 450, altitudeM: 500, altAglM: 120, airDensity: 0.9 },
        1 / 60,
        out,
      );
      expect(out.boostEffective).toBe(true);

      // Cold import with throwing WebAssembly.Module falls back transparently to pure TS.
      vi.resetModules();
      (globalThis as { WebAssembly?: unknown }).WebAssembly = {
        Module: () => {
          throw new Error('CSP blocks wasm');
        },
        Instance: savedWasm.Instance,
      };
      const throwRt = await import('./wasm/runtime.ts');
      expect(throwRt.isManeuversWasmActive()).toBe(false);
      expect(throwRt.getManeuversWasmRuntime()).toBeNull();
    } finally {
      (globalThis as { atob?: unknown }).atob = savedAtob;
      (globalThis as { WebAssembly?: unknown }).WebAssembly = savedWasm;
    }

    // Bounds safety on invalid offsets and batch counts.
    rt?.exports.stepSlot(0);
    rt?.exports.stepSlot(65_536);
    rt?.exports.stepBatch(0);
    rt?.exports.stepBatch(-8);
  });

  it('matches Math.exp, Math.sin, Math.cos, and Math.asin within < 1e-12 across full maneuver domains', () => {
    for (let i = 0; i <= 40; i++) {
      const x = -0.8 * i;
      expect(Math.abs(detExpNeg(x) - Math.exp(x))).toBeLessThan(1e-12);
    }
    for (let i = 0; i <= 100; i++) {
      const u = i / 100;
      expect(Math.abs(detSinQ1(u * Math.PI * 0.5) - Math.sin(u * Math.PI * 0.5))).toBeLessThan(
        1e-12,
      );
      expect(Math.abs(detSin2Pi(u) - Math.sin(u * Math.PI * 2))).toBeLessThan(1e-12);
      expect(Math.abs(detCos2Pi(u) - Math.cos(u * Math.PI * 2))).toBeLessThan(1e-12);
      expect(Math.abs(detAsinUnit(u) - Math.asin(u))).toBeLessThan(1e-12);
    }
  });

  it('achieves 0-ULP bit-exact WASM vs pure-TS parity across overdrive, overheat, aerobatics, slingshots, sonic cones, combos, mid-stream toggle & NaN edges', () => {
    for (const tier of ['flycycle', 'ship'] as readonly ManeuverCraftTier[]) {
      const wSt = createCraftManeuverState(tier);
      const tSt = createCraftManeuverState(tier);
      const wOut = createManeuverStepOutput();
      const tOut = createManeuverStepOutput();

      const script: readonly { dt: number; input: CraftManeuverInput; gate?: number }[] = [
        // 1. Boost pulse + supersonic Mach-1 crossing + reducedMotion false.
        {
          dt: 1 / 60,
          input: {
            boostHeld: true,
            speedMps: 360,
            altitudeM: 500,
            altAglM: 120,
            airDensity: 0.95,
            boostPulsePressed: true,
          },
        },
        // 2. Thermal slingshot ignition during active boost + updraft.
        {
          dt: 0.05,
          input: {
            boostHeld: true,
            speedMps: 520,
            altitudeM: 2_400,
            altAglM: 240,
            airDensity: 0.78,
            thermalUpdraftMps: 4.5,
          },
        },
        // 3. Barrel-roll left + canyon skim + boost gate pass.
        {
          dt: 0.1,
          gate: 7,
          input: {
            boostHeld: false,
            speedMps: 140,
            altitudeM: 40,
            altAglM: 18,
            airDensity: 1.0,
            barrelRollDir: -1,
          },
        },
        // 4. Advance through barrel-roll evade window & completion.
        ...Array.from({ length: 12 }, () => ({
          dt: 0.08,
          input: {
            boostHeld: false,
            speedMps: 140,
            altitudeM: 40,
            altAglM: 18,
            airDensity: 1.0,
            reducedMotion: true,
          },
        })),
        // 5. Split-S trigger (high AGL) + advance to completion & exit kick.
        {
          dt: 0.05,
          input: {
            boostHeld: false,
            speedMps: 280,
            altitudeM: 900,
            altAglM: 250,
            airDensity: 0.9,
            splitSPressed: true,
          },
        },
        ...Array.from({ length: 18 }, () => ({
          dt: 0.06,
          input: {
            boostHeld: false,
            speedMps: 310,
            altitudeM: 900,
            altAglM: 250,
            airDensity: 0.9,
          },
        })),
        // 6. Sustained hypersonic boost to overheat lockout.
        ...Array.from({ length: 45 }, () => ({
          dt: 0.12,
          input: {
            boostHeld: true,
            speedMps: 1_200,
            altitudeM: 12_000,
            altAglM: 8_000,
            airDensity: 0.25,
          },
        })),
        // 7. Vacuum cool-down & combo timer expiry.
        ...Array.from({ length: 25 }, () => ({
          dt: 0.3,
          input: {
            boostHeld: false,
            speedMps: 900,
            altitudeM: 35_000,
            altAglM: 35_000,
            airDensity: 0,
          },
        })),
        // 8. dt === 0 + NaN sanitization edge.
        {
          dt: 0,
          input: {
            boostHeld: true,
            speedMps: Number.NaN,
            altitudeM: -50,
            altAglM: Number.POSITIVE_INFINITY,
            airDensity: Number.NaN,
            thermalUpdraftMps: Number.NaN,
          },
        },
      ];

      for (let i = 0; i < script.length; i++) {
        const step = script[i];
        if (!step) continue;
        if (step.gate !== undefined) {
          recordBoostGatePass(wSt, step.gate, 0.88);
          recordBoostGatePass(tSt, step.gate, 0.88);
        }
        // Toggle mid-stream on WASM path during ticks 30..40 to confirm lossless handoff.
        setForceManeuversTsFallback(i >= 30 && i < 40);
        stepCraftManeuversInto(wSt, step.input, step.dt, wOut);
        setForceManeuversTsFallback(true);
        stepCraftManeuversInto(tSt, step.input, step.dt, tOut);
        expectBitExactManeuvers(wSt, tSt, wOut, tOut, `${tier}[${i}]`);
      }
      expect(wSt.combo.totalSlingshots).toBeGreaterThanOrEqual(1);
      expect(wSt.combo.totalBarrelEvades).toBeGreaterThanOrEqual(1);
      expect(wSt.combo.totalSplitSTurns).toBeGreaterThanOrEqual(1);
    }

    // Chunked 160-craft batch crossing the 126-slot page boundary matches scalar TS bit-for-bit.
    const count = 160;
    const wStates: CraftManeuverState[] = [];
    const tStates: CraftManeuverState[] = [];
    const wOuts: CraftManeuverStepOutput[] = [];
    const tOuts: CraftManeuverStepOutput[] = [];
    const inputs: CraftManeuverInput[] = [];
    for (let i = 0; i < count; i++) {
      const tier: ManeuverCraftTier = i % 2 === 0 ? 'ship' : 'flycycle';
      wStates.push(createCraftManeuverState(tier));
      tStates.push(createCraftManeuverState(tier));
      wOuts.push(createManeuverStepOutput());
      tOuts.push(createManeuverStepOutput());
      inputs.push({
        boostHeld: i % 3 !== 0,
        speedMps: 80 + (i % 15) * 75,
        altitudeM: (i % 12) * 1_200,
        altAglM: 12 + (i % 8) * 30,
        airDensity: i % 9 === 0 ? 0 : Math.min(1.2, 0.1 + (i % 10) * 0.11),
        thermalUpdraftMps: i % 7 === 0 ? 4.2 : 0,
        reducedMotion: i % 5 === 0,
        boostPulsePressed: i % 11 === 0,
        barrelRollDir: i % 13 === 0 ? 1 : i % 17 === 0 ? -1 : 0,
        splitSPressed: i % 19 === 0,
      });
    }
    setForceManeuversTsFallback(false);
    stepCraftManeuversBatch(wStates, inputs, 1 / 60, wOuts);
    setForceManeuversTsFallback(true);
    stepCraftManeuversBatch(tStates, inputs, 1 / 60, tOuts);
    for (let i = 0; i < count; i++) {
      expectBitExactManeuvers(
        wStates[i] as CraftManeuverState,
        tStates[i] as CraftManeuverState,
        wOuts[i] as CraftManeuverStepOutput,
        tOuts[i] as CraftManeuverStepOutput,
        `batch[${i}]`,
      );
    }
  });

  it('meets Rule-9 10x wall-clock budget for 126-craft batched maneuvers step (WASM vs TS)', async () => {
    const count = 126;
    const states: CraftManeuverState[] = [];
    const outs: CraftManeuverStepOutput[] = [];
    const inputs: CraftManeuverInput[] = [];
    for (let i = 0; i < count; i++) {
      states.push(createCraftManeuverState(i % 2 === 0 ? 'ship' : 'flycycle'));
      outs.push(createManeuverStepOutput());
      inputs.push({
        boostHeld: true,
        speedMps: 420 + (i % 10) * 60,
        altitudeM: 1_500 + (i % 8) * 1_000,
        altAglM: 22,
        airDensity: 0.85,
        thermalUpdraftMps: i % 4 === 0 ? 3.8 : 0,
      });
    }

    // Real budget: <= 0.25 ms per 126-craft maneuver tick; Rule-9 test ceiling = 10x = 2.5 ms.
    const reps = 20;
    setForceManeuversTsFallback(false);
    const wasmRes = await measureBudget(
      () => {
        for (let r = 0; r < reps; r++) {
          stepCraftManeuversBatch(states, inputs, 1 / 60, outs);
        }
      },
      { rounds: 5, warmups: 1 },
    );

    setForceManeuversTsFallback(true);
    const tsRes = await measureBudget(
      () => {
        for (let r = 0; r < reps; r++) {
          stepCraftManeuversBatch(states, inputs, 1 / 60, outs);
        }
      },
      { rounds: 5, warmups: 1 },
    );
    setForceManeuversTsFallback(false);

    const wasmUs = (wasmRes.normalisedMs * 1_000) / reps;
    const tsUs = (tsRes.normalisedMs * 1_000) / reps;
    console.log(
      `[sim/maneuvers wasm] 126-craft batch wasm=${wasmUs.toFixed(2)} us vs ts=${tsUs.toFixed(2)} us (factor=${wasmRes.runnerFactor.toFixed(2)})`,
    );
    expect(wasmUs / 1_000).toBeLessThan(2.5);
  });

  it('uses fixed-width v128 SIMD with zero Relaxed SIMD and releases 64 KiB via 1,000 ms .unref() idle disposal (#6808)', () => {
    const watCode = readFileSync(watPath, 'utf8')
      .split('\n')
      .map((line) => line.replace(/;;.*$/, ''))
      .join('\n');
    const simdOps = watCode.match(/\b(?:v128|f64x2|f32x4|i32x4)\.[a-z0-9_]+\b/g) ?? [];
    expect(simdOps.length).toBeGreaterThan(0);
    expect(watCode).not.toMatch(/\brelaxed\b/i);

    const bytes = new Uint8Array(readFileSync(wasmPath));
    expect(bytes.includes(0xfd)).toBe(true);

    const runtimeSrc = readFileSync(join(wasmDir, 'runtime.ts'), 'utf8');
    expect(runtimeSrc).not.toContain('Date.now');
    expect(runtimeSrc).toContain('disposeManeuversWasmInstance');

    vi.useFakeTimers();
    const clearSpy = vi.spyOn(globalThis, 'clearTimeout');
    const modSpy = vi.spyOn(WebAssembly, 'Module');
    try {
      resetManeuversWasmCacheForTest();
      const st = createCraftManeuverState('ship');
      const out = createManeuverStepOutput();
      const inp: CraftManeuverInput = {
        boostHeld: true,
        speedMps: 420,
        altitudeM: 1_200,
        altAglM: 120,
        airDensity: 0.9,
      };
      stepCraftManeuversInto(st, inp, 1 / 60, out);
      expect(modSpy).toHaveBeenCalledTimes(1);
      expect(getManeuversWasmMemoryBytes()).toBe(65_536);

      vi.advanceTimersByTime(MANEUVERS_WASM_IDLE_MS - 1);
      expect(getManeuversWasmMemoryBytes()).toBe(65_536);

      vi.advanceTimersByTime(1);
      expect(getManeuversWasmMemoryBytes()).toBe(0);

      // Re-instantiating reuses cached WebAssembly.Module without recompiling.
      stepCraftManeuversInto(st, inp, 1 / 60, out);
      expect(modSpy).toHaveBeenCalledTimes(1);
      expect(getManeuversWasmMemoryBytes()).toBe(65_536);

      // Manual disposal clears its pending idle timer so an old timer never kills a new instance.
      const clearsBefore = clearSpy.mock.calls.length;
      disposeManeuversWasmInstance();
      expect(clearSpy.mock.calls.length).toBeGreaterThan(clearsBefore);
      expect(getManeuversWasmMemoryBytes()).toBe(0);
    } finally {
      modSpy.mockRestore();
      clearSpy.mockRestore();
      resetManeuversWasmCacheForTest();
      vi.useRealTimers();
    }
  });
});
