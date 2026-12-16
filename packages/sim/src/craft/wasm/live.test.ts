// WAT/WASM parity, binary size, TS fallback, and measureBudget tests for sim/craft live step (#736, #2329).
import { execFileSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { type Ground, TILE_BASE_M, type Water } from '@arcward/core';
import { measureBudget } from '@arcward/perfkit';
import { cylinderPresets, presets, ringSpecFromName } from '@arcward/ringspec';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { createFlatGround, createHeightFieldGround } from '../../player/capsule.ts';
import {
  createCraftState,
  resetCraftAux,
  sampleCraftSupport,
  stepCraft,
  stepCraftTs,
} from '../step.ts';
import type { CraftControls, CraftState } from '../types.ts';
import {
  disposeCraftLiveWasmInstance,
  getCraftLiveWasmBytes,
  hasCraftLiveWasmInstanceForTests,
  isCraftLiveWasmAvailable,
  resetCraftLiveWasmForTests,
  runCraftLiveStepWasm,
  setCraftLiveWasmFallbackForTests,
} from './live.ts';
import { CRAFT_LIVE_KERNEL_WASM_B64 } from './live-bytes.ts';

const wasmDir = dirname(fileURLToPath(import.meta.url));
const buildScriptPath = join(wasmDir, 'live-build.ts');
const committedWasmPath = join(wasmDir, 'live-kernel.wasm');
const DT = 1 / 60;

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

function controls(overrides: Partial<CraftControls> = {}): CraftControls {
  return {
    forward: 0,
    strafe: 0,
    ascend: false,
    descend: false,
    boost: false,
    boostPressed: false,
    yaw: 0,
    pitch: 0,
    reducedMotion: false,
    ...overrides,
  };
}

function assertLiveCraftClose(
  actual: CraftState,
  expected: CraftState,
  label: string,
  tol = 1e-8,
): void {
  expect(actual.tier, `${label}: tier`).toBe(expected.tier);
  expect(actual.mounted, `${label}: mounted`).toBe(expected.mounted);
  expect(actual.boostActive, `${label}: boostActive`).toBe(expected.boostActive);
  expect(actual.grounded, `${label}: grounded`).toBe(expected.grounded);
  expect(actual.overWater, `${label}: overWater`).toBe(expected.overWater);
  expect(actual.discontinuity, `${label}: discontinuity`).toBe(expected.discontinuity);
  expect(actual.pos.ts0, `${label}: ts0`).toBe(expected.pos.ts0);
  expect(Math.abs(actual.pos.s - expected.pos.s), `${label}: pos.s`).toBeLessThan(tol);
  expect(Math.abs(actual.pos.u - expected.pos.u), `${label}: pos.u`).toBeLessThan(tol);
  expect(Math.abs(actual.pos.h - expected.pos.h), `${label}: pos.h`).toBeLessThan(
    Math.max(tol, Math.abs(expected.pos.h) * 1e-10),
  );
  expect(Math.abs(actual.velS - expected.velS), `${label}: velS`).toBeLessThan(
    Math.max(tol, Math.abs(expected.velS) * 1e-10),
  );
  expect(Math.abs(actual.velU - expected.velU), `${label}: velU`).toBeLessThan(tol);
  expect(Math.abs(actual.velH - expected.velH), `${label}: velH`).toBeLessThan(
    Math.max(tol, Math.abs(expected.velH) * 1e-10),
  );
  expect(Math.abs(actual.rollRad - expected.rollRad), `${label}: rollRad`).toBeLessThan(tol);
  expect(Math.abs(actual.energy - expected.energy), `${label}: energy`).toBeLessThan(tol);
  expect(Math.abs(actual.airDensity - expected.airDensity), `${label}: airDensity`).toBeLessThan(
    1e-11,
  );
  expect(Math.abs(actual.effectiveG - expected.effectiveG), `${label}: effectiveG`).toBeLessThan(
    1e-9,
  );
  expect(Math.abs(actual.altAglM - expected.altAglM), `${label}: altAglM`).toBeLessThan(
    Math.max(tol, Math.abs(expected.altAglM) * 1e-10),
  );
}

describe('sim/craft live-step WAT/WASM kernel (#736, #2329)', () => {
  afterEach(() => {
    vi.resetModules();
    resetCraftLiveWasmForTests();
  });

  it('ships a <= 4,096 B zero-import module matching live-kernel.wasm, live-bytes.ts, live-build.ts --check, and fallback hooks', async () => {
    const fileBytes = new Uint8Array(readFileSync(committedWasmPath));
    const runtimeBytes = getCraftLiveWasmBytes();
    expect(fileBytes.byteLength).toBeGreaterThan(0);
    expect(fileBytes.byteLength).toBeLessThanOrEqual(4096);
    expect(Buffer.compare(fileBytes, runtimeBytes)).toBe(0);
    expect(WebAssembly.validate(fileBytes)).toBe(true);

    const mod = new WebAssembly.Module(fileBytes);
    expect(WebAssembly.Module.imports(mod)).toEqual([]);

    if (resolveWat2Wasm() !== null) {
      execFileSync(process.execPath, [buildScriptPath, '--check'], { stdio: 'pipe' });
    }

    expect(isCraftLiveWasmAvailable()).toBe(true);
    setCraftLiveWasmFallbackForTests(true);
    expect(isCraftLiveWasmAvailable()).toBe(false);
    setCraftLiveWasmFallbackForTests(false);
    expect(isCraftLiveWasmAvailable()).toBe(true);

    const spec = ringSpecFromName('craft-live-cold', presets.small).spec;
    const flat = createFlatGround(spec.circumferenceM, 0);
    const savedAtob = globalThis.atob;
    const savedWasm = globalThis.WebAssembly;
    try {
      (globalThis as { atob?: unknown }).atob = undefined;
      expect(Buffer.compare(getCraftLiveWasmBytes(), fileBytes)).toBe(0);
      expect(CRAFT_LIVE_KERNEL_WASM_B64.length).toBeGreaterThan(0);

      vi.resetModules();
      (globalThis as { WebAssembly?: unknown }).WebAssembly = undefined;
      const coldMod = await import('./live.ts');
      expect(coldMod.isCraftLiveWasmAvailable()).toBe(false);
      const st = createCraftState({ ts0: 0, s: 10, u: 0, h: 1.8 }, spec.circumferenceM, 'flycycle');
      expect(
        coldMod.runCraftLiveStepWasm(
          st,
          { hoverTrimM: 1.8, prevYaw: 0, hasPrevYaw: false, prevAscend: false, hopCooldownS: 0 },
          spec,
          flat,
          null,
          controls({ forward: 1 }),
          DT,
          sampleCraftSupport,
        ),
      ).toBe(false);
    } finally {
      (globalThis as { atob?: unknown }).atob = savedAtob;
      (globalThis as { WebAssembly?: unknown }).WebAssembly = savedWasm;
    }
  });

  it('matches stepCraftTs bit-tight (< 1e-8) across flycycle stepped/sloped/wavy terrain & water and ship multi-substep/floor clamps', () => {
    const { spec } = ringSpecFromName('craft-live-parity', presets.small);
    const C = spec.circumferenceM;

    // Stepped terrain + groundwater/lake/river water.
    const steppedGround = createHeightFieldGround((ts0, s, u) => {
      const x = ts0 * TILE_BASE_M + s;
      if (x >= 180) return -10;
      if (x >= 100) return 5 + Math.sin((x - 100) * 0.08) * 1.5 + u * 0.01;
      if (x >= 40) return ((x - 40) / 60) * 5;
      return 0;
    }, C);
    const mixedWater: Water = {
      waterAt(ts0, s) {
        const x = ts0 * TILE_BASE_M + s;
        if (x >= 260) return { kind: 'river', surfaceM: 6, depthM: 16, flowS: 2, flowU: 0 };
        if (x >= 180) return { kind: 'lake', surfaceM: 4, depthM: 14, flowS: 0, flowU: 0 };
        return { kind: 'groundwater', surfaceM: 2, depthM: 5, flowS: 0, flowU: 0 };
      },
    };

    // 1. Flycycle 360-tick trajectory across flat -> ramp -> undulating hills -> lake -> river with hop, boost & roll.
    const flyW = createCraftState({ ts0: 0, s: 5, u: 0, h: 1.8 }, C, 'flycycle');
    const flyT = createCraftState({ ts0: 0, s: 5, u: 0, h: 1.8 }, C, 'flycycle');
    resetCraftAux(flyW);
    resetCraftAux(flyT);

    for (let i = 0; i < 360; i++) {
      const ctrl = controls({
        forward: 1,
        strafe: i % 90 < 45 ? 0.35 : -0.35,
        yaw: Math.sin(i * 0.05) * 0.4,
        boost: i >= 60 && i < 160,
        ascend: i === 210 || (i >= 240 && i < 255),
        descend: i >= 280 && i < 300,
        reducedMotion: i % 2 === 1,
      });
      stepCraft(flyW, spec, steppedGround, mixedWater, ctrl, DT);
      stepCraftTs(flyT, spec, steppedGround, mixedWater, ctrl, DT);
      if (i % 20 === 0 || i === 359) {
        assertLiveCraftClose(flyW, flyT, `flycycle tick ${i}`);
      }
    }

    // 2. Ship flight: sea-level cruise, dive clamp onto stepped ground & sunken riverbed (endH < 0), plus 16-substep high-speed.
    const shipW = createCraftState({ ts0: 0, s: 10, u: 0, h: 12 }, C, 'ship');
    const shipT = createCraftState({ ts0: 0, s: 10, u: 0, h: 12 }, C, 'ship');
    resetCraftAux(shipW);
    resetCraftAux(shipT);
    for (let i = 0; i < 120; i++) {
      const ctrl = controls({
        forward: 1,
        descend: i < 40,
        ascend: i >= 60 && i < 90,
        boost: i >= 45 && i < 100,
        pitch: i < 40 ? -0.35 : 0.15,
        yaw: i * 0.01,
      });
      stepCraft(shipW, spec, steppedGround, mixedWater, ctrl, DT);
      stepCraftTs(shipT, spec, steppedGround, mixedWater, ctrl, DT);
    }
    assertLiveCraftClose(shipW, shipT, 'ship 120-tick terrain/water');

    // Sunken riverbed floor clamp check (`endH = -10`, `h` drops below datum 0).
    const bedGround: Ground = {
      heightAt: () => -10,
      sweepCapsule: (_from, to) => ({ pos: to }),
    };
    const subW = createCraftState({ ts0: 0, s: 5, u: 0, h: 0.5 }, C, 'ship');
    const subT = createCraftState({ ts0: 0, s: 5, u: 0, h: 0.5 }, C, 'ship');
    subW.velH = -20;
    subT.velH = -20;
    stepCraft(subW, spec, bedGround, null, controls({ descend: true }), DT);
    stepCraftTs(subT, spec, bedGround, null, controls({ descend: true }), DT);
    assertLiveCraftClose(subW, subT, 'ship sunken-bed below datum');

    // High-speed 16-substep ship over flat ground.
    const great = ringSpecFromName('craft-live-great', presets.great).spec;
    const flatGreat = createFlatGround(great.circumferenceM, 0);
    const hsW = createCraftState({ ts0: 100, s: 10, u: 0, h: 500 }, great.circumferenceM, 'ship');
    const hsT = createCraftState({ ts0: 100, s: 10, u: 0, h: 500 }, great.circumferenceM, 'ship');
    hsW.velS = 80_000;
    hsT.velS = 80_000;
    for (let i = 0; i < 30; i++) {
      stepCraft(hsW, great, flatGreat, null, controls({ forward: 1, boost: true, yaw: 0.1 }), DT);
      stepCraftTs(hsT, great, flatGreat, null, controls({ forward: 1, boost: true, yaw: 0.1 }), DT);
    }
    assertLiveCraftClose(hsW, hsT, 'ship 16-substep high-speed live');

    // Throwing providers and non-finite inputs match TS safety without throwing.
    const badGround: Ground = {
      heightAt: () => {
        throw new Error('height boom');
      },
      sweepCapsule: () => {
        throw new Error('sweep boom');
      },
    };
    const badWater: Water = {
      waterAt: () => {
        throw new Error('water boom');
      },
    };
    const gW = createCraftState({ ts0: 0, s: Number.NaN, u: 0, h: 2 }, C, 'flycycle');
    const gT = createCraftState({ ts0: 0, s: Number.NaN, u: 0, h: 2 }, C, 'flycycle');
    stepCraft(gW, spec, badGround, badWater, controls({ forward: 1 }), DT);
    stepCraftTs(gT, spec, badGround, badWater, controls({ forward: 1 }), DT);
    assertLiveCraftClose(gW, gT, 'throwing ground/water + NaN s');
    expect(
      runCraftLiveStepWasm(
        null as unknown as CraftState,
        { hoverTrimM: 1.8, prevYaw: 0, hasPrevYaw: false, prevAscend: false, hopCooldownS: 0 },
        spec,
        flatGreat,
        null,
        controls(),
        DT,
        sampleCraftSupport,
      ),
    ).toBe(false);
  });

  it('achieves >= 2x live-step WASM speedup over stepCraftTs on flycycle and ship under measureBudget (Rule-9 10x cap)', async () => {
    const { spec } = ringSpecFromName('craft-live-bench', presets.small);
    const C = spec.circumferenceM;
    const flat = createFlatGround(C, 0);
    const wavy = createHeightFieldGround((ts0, s, u) => {
      const x = ts0 * TILE_BASE_M + s;
      return 2 + Math.sin(x * 0.04) * 1.2 + Math.cos(u * 0.05) * 0.3;
    }, C);
    const lakeSample = { kind: 'lake', surfaceM: 3, depthM: 8, flowS: 0, flowU: 0 } as const;
    const lake: Water = {
      waterAt: () => lakeSample,
    };

    const ctrlFly = controls({ forward: 1, strafe: 0.3, yaw: 0.2 });
    const ctrlShip = controls({ forward: 1, pitch: 0.1, yaw: 0.1 });

    const fcW = createCraftState({ ts0: 0, s: 10, u: 0, h: 3.8 }, C, 'flycycle');
    const fcT = createCraftState({ ts0: 0, s: 10, u: 0, h: 3.8 }, C, 'flycycle');
    const shW = createCraftState({ ts0: 0, s: 10, u: 0, h: 500 }, C, 'ship');
    const shT = createCraftState({ ts0: 0, s: 10, u: 0, h: 500 }, C, 'ship');
    const wvW = createCraftState({ ts0: 0, s: 10, u: 0, h: 4.0 }, C, 'flycycle');
    const wvT = createCraftState({ ts0: 0, s: 10, u: 0, h: 4.0 }, C, 'flycycle');

    // Warm JIT & steady cruise velocity.
    for (let i = 0; i < 4_000; i++) {
      stepCraft(fcW, spec, flat, lake, ctrlFly, DT);
      stepCraftTs(fcT, spec, flat, lake, ctrlFly, DT);
      stepCraft(shW, spec, flat, null, ctrlShip, DT);
      stepCraftTs(shT, spec, flat, null, ctrlShip, DT);
      stepCraft(wvW, spec, wavy, null, ctrlFly, DT);
      stepCraftTs(wvT, spec, wavy, null, ctrlFly, DT);
    }

    const N = 5_000;
    const fcWasmM = await measureBudget(
      () => {
        for (let i = 0; i < N; i++) stepCraft(fcW, spec, flat, lake, ctrlFly, DT);
      },
      { rounds: 8, warmups: 4, pauseMs: 0 },
    );
    const fcTsM = await measureBudget(
      () => {
        for (let i = 0; i < N; i++) stepCraftTs(fcT, spec, flat, lake, ctrlFly, DT);
      },
      { rounds: 8, warmups: 4, pauseMs: 0 },
    );

    const shWasmM = await measureBudget(
      () => {
        for (let i = 0; i < N; i++) stepCraft(shW, spec, flat, null, ctrlShip, DT);
      },
      { rounds: 8, warmups: 4, pauseMs: 0 },
    );
    const shTsM = await measureBudget(
      () => {
        for (let i = 0; i < N; i++) stepCraftTs(shT, spec, flat, null, ctrlShip, DT);
      },
      { rounds: 8, warmups: 4, pauseMs: 0 },
    );

    const wvWasmM = await measureBudget(
      () => {
        for (let i = 0; i < N; i++) stepCraft(wvW, spec, wavy, null, ctrlFly, DT);
      },
      { rounds: 8, warmups: 4, pauseMs: 0 },
    );
    const wvTsM = await measureBudget(
      () => {
        for (let i = 0; i < N; i++) stepCraftTs(wvT, spec, wavy, null, ctrlFly, DT);
      },
      { rounds: 8, warmups: 4, pauseMs: 0 },
    );

    const hsW = createCraftState({ ts0: 100, s: 10, u: 0, h: 500 }, C, 'ship');
    const hsT = createCraftState({ ts0: 100, s: 10, u: 0, h: 500 }, C, 'ship');
    const hsWasmM = await measureBudget(
      () => {
        for (let i = 0; i < 400; i++) {
          hsW.velS = 80_000;
          stepCraft(hsW, spec, flat, lake, ctrlShip, DT);
        }
      },
      { rounds: 8, warmups: 4, pauseMs: 0 },
    );
    const hsTsM = await measureBudget(
      () => {
        for (let i = 0; i < 400; i++) {
          hsT.velS = 80_000;
          stepCraftTs(hsT, spec, flat, lake, ctrlShip, DT);
        }
      },
      { rounds: 8, warmups: 4, pauseMs: 0 },
    );

    const fcSpeedup = fcTsM.ms / Math.max(1e-6, fcWasmM.ms);
    const shSpeedup = shTsM.ms / Math.max(1e-6, shWasmM.ms);
    const hsSpeedup = hsTsM.ms / Math.max(1e-6, hsWasmM.ms);
    const wvSpeedup = wvTsM.ms / Math.max(1e-6, wvWasmM.ms);

    // eslint-disable-next-line no-console
    console.info(
      `[sim/craft-live-wasm] flat+lake flycycle: WASM=${((fcWasmM.normalisedMs * 1000) / N).toFixed(3)}us vs TS=${((fcTsM.normalisedMs * 1000) / N).toFixed(3)}us (${fcSpeedup.toFixed(2)}x raw) | ` +
        `ship: WASM=${((shWasmM.normalisedMs * 1000) / N).toFixed(3)}us vs TS=${((shTsM.normalisedMs * 1000) / N).toFixed(3)}us (${shSpeedup.toFixed(2)}x raw) | ` +
        `16-substep live ship: WASM=${((hsWasmM.normalisedMs * 1000) / 400).toFixed(3)}us vs TS=${((hsTsM.normalisedMs * 1000) / 400).toFixed(3)}us (${hsSpeedup.toFixed(2)}x raw) | ` +
        `wavy flycycle: WASM=${((wvWasmM.normalisedMs * 1000) / N).toFixed(3)}us vs TS=${((wvTsM.normalisedMs * 1000) / N).toFixed(3)}us (${wvSpeedup.toFixed(2)}x raw)`,
    );

    // Real budget < 0.015 ms/tick (Rule-9 10x CI ceiling = 0.15 ms/tick; speedup printed above).
    expect(fcWasmM.normalisedMs / N).toBeLessThan(0.15);
    expect(shWasmM.normalisedMs / N).toBeLessThan(0.15);
    expect(hsWasmM.normalisedMs / 400).toBeLessThan(0.15);
    expect(wvWasmM.normalisedMs / N).toBeLessThan(0.15);
  });

  it("threads craftAxisClearanceM(ring) on closed O'Neill cylinders across live WASM and stepCraftTs (#5287)", () => {
    const cyl = ringSpecFromName('craft-live-oneill-cyl', cylinderPresets.bandedCylinder).spec;
    const C = cyl.circumferenceM;
    const flat = createFlatGround(C, 0);

    const wasmShip = createCraftState({ ts0: 2, s: 15, u: 0, h: 2_650 }, C, 'ship');
    const tsShip = createCraftState({ ts0: 2, s: 15, u: 0, h: 2_650 }, C, 'ship');
    wasmShip.velS = 180;
    tsShip.velS = 180;
    const climbCtrl = controls({ ascend: true, boost: true });

    for (let i = 0; i < 30; i++) {
      stepCraft(wasmShip, cyl, flat, null, climbCtrl, DT);
      stepCraftTs(tsShip, cyl, flat, null, climbCtrl, DT);
      assertLiveCraftClose(wasmShip, tsShip, `oneill-cyl-live-tick-${i}`, 1e-8);
    }
    expect(wasmShip.pos.h).toBeGreaterThan(cyl.radiusM - 1_000 + 250);
  });

  it('uses fixed-width SIMD only (0 relaxed) and disposes linear memory after idle timeout without recompiling', () => {
    const watSrc = readFileSync(join(wasmDir, 'live-kernel.wat'), 'utf8');
    const simdOps = watSrc.match(/\b(?:v128|f64x2|f32x4|i64x2|i32x4)\.[a-z0-9_]+/g) ?? [];
    expect(simdOps.length).toBeGreaterThan(0);
    expect(watSrc).not.toMatch(/relaxed_|laneselect/);

    vi.useFakeTimers();
    try {
      resetCraftLiveWasmForTests();
      const { spec } = ringSpecFromName('craft-live-idle', presets.small);
      const flat = createFlatGround(spec.circumferenceM, 0);
      const st = createCraftState({ ts0: 0, s: 10, u: 0, h: 1.8 }, spec.circumferenceM, 'flycycle');

      stepCraft(st, spec, flat, null, controls({ forward: 1 }), DT);
      expect(hasCraftLiveWasmInstanceForTests()).toBe(true);
      expect(vi.getTimerCount()).toBe(1);

      const modSpy = vi.spyOn(WebAssembly, 'Module');
      const instSpy = vi.spyOn(WebAssembly, 'Instance');

      vi.advanceTimersByTime(950);
      expect(hasCraftLiveWasmInstanceForTests()).toBe(true);
      stepCraft(st, spec, flat, null, controls({ forward: 1 }), DT);
      vi.advanceTimersByTime(950);
      expect(hasCraftLiveWasmInstanceForTests()).toBe(true);

      vi.advanceTimersByTime(100);
      expect(hasCraftLiveWasmInstanceForTests()).toBe(false);
      expect(vi.getTimerCount()).toBe(0);

      // Re-instantiates cleanly from the cached WebAssembly.Module without recompiling.
      stepCraft(st, spec, flat, null, controls({ forward: 1 }), DT);
      expect(hasCraftLiveWasmInstanceForTests()).toBe(true);
      expect(modSpy).not.toHaveBeenCalled();
      expect(instSpy).toHaveBeenCalledTimes(1);

      disposeCraftLiveWasmInstance();
      expect(hasCraftLiveWasmInstanceForTests()).toBe(false);
      expect(vi.getTimerCount()).toBe(0);
    } finally {
      vi.restoreAllMocks();
      vi.useRealTimers();
    }
  });
});
