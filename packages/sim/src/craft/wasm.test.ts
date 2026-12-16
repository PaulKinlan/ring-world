// Bit-tight parity, edge-case guards, workerd fallback, and @arcward/perfkit measureBudget checks
// for the hand-written WAT/WASM craft RK2 flight physics & boost/drag kernel
// (`packages/sim/src/craft/`, issue #1941, keeping `chord/**` untouched).
import { execFileSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { type RingSpec, TILE_BASE_M } from '@arcward/core';
import { measureBudget } from '@arcward/perfkit';
import { cylinderPresets, presets, ringSpecFromName } from '@arcward/ringspec';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { ringOmegaRadS } from './physics.ts';
import {
  createCraftState,
  resetCraftAux,
  stepCraft,
  stepCraftTrajectory,
  stepCraftTrajectoryTs,
  stepCraftTs,
} from './step.ts';
import { DEFAULT_CRAFT_TUNING, MAX_COMFORT_ROLL_RAD, MIN_AXIS_CLEARANCE_M } from './tuning.ts';
import type { CraftControls, CraftState } from './types.ts';
import {
  disposeCraftWasmInstance,
  getCraftWasmBytes,
  getCraftWasmMemoryBytesForTest,
  hasCraftWasmCompiledModuleForTest,
  isCraftWasmAvailable,
  resetCraftWasmForTests,
  runCraftStepWasm,
  setCraftWasmFallbackForTests,
} from './wasm.ts';

const craftDir = dirname(fileURLToPath(import.meta.url));
const buildScriptPath = join(craftDir, 'wasm', 'build.ts');
const committedWasmPath = join(craftDir, 'wasm', 'craft-kernel.wasm');
const DT = 1 / 60;

function resolveWat2Wasm(): string | null {
  for (const candidate of ['wat2wasm', '/opt/homebrew/bin/wat2wasm']) {
    try {
      execFileSync(candidate, ['--version'], { stdio: 'ignore' });
      return candidate;
    } catch {
      // Try next candidate.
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

function assertCraftClose(
  actual: CraftState,
  expected: CraftState,
  label: string,
  tol = 1e-10,
): void {
  expect(actual.tier, `${label}: tier`).toBe(expected.tier);
  expect(actual.mounted, `${label}: mounted`).toBe(expected.mounted);
  expect(actual.boostActive, `${label}: boostActive`).toBe(expected.boostActive);
  expect(actual.grounded, `${label}: grounded`).toBe(expected.grounded);
  expect(actual.overWater, `${label}: overWater`).toBe(expected.overWater);
  expect(actual.discontinuity, `${label}: discontinuity`).toBe(expected.discontinuity);
  expect(actual.pos.ts0, `${label}: ts0`).toBe(expected.pos.ts0);
  expect(Math.abs(actual.pos.s - expected.pos.s), `${label}: pos.s`).toBeLessThan(1e-8);
  expect(Math.abs(actual.pos.u - expected.pos.u), `${label}: pos.u`).toBeLessThan(tol);
  expect(Math.abs(actual.pos.h - expected.pos.h), `${label}: pos.h`).toBeLessThan(
    Math.max(tol, Math.abs(expected.pos.h) * 1e-11),
  );
  expect(Math.abs(actual.velS - expected.velS), `${label}: velS`).toBeLessThan(
    Math.max(tol, Math.abs(expected.velS) * 1e-11),
  );
  expect(Math.abs(actual.velU - expected.velU), `${label}: velU`).toBeLessThan(tol);
  expect(Math.abs(actual.velH - expected.velH), `${label}: velH`).toBeLessThan(
    Math.max(tol, Math.abs(expected.velH) * 1e-11),
  );
  expect(Math.abs(actual.rollRad - expected.rollRad), `${label}: rollRad`).toBeLessThan(tol);
  expect(Math.abs(actual.energy - expected.energy), `${label}: energy`).toBeLessThan(tol);
  expect(Math.abs(actual.airDensity - expected.airDensity), `${label}: airDensity`).toBeLessThan(
    1e-12,
  );
  expect(Math.abs(actual.effectiveG - expected.effectiveG), `${label}: effectiveG`).toBeLessThan(
    1e-10,
  );
  expect(Math.abs(actual.altAglM - expected.altAglM), `${label}: altAglM`).toBeLessThan(
    Math.max(tol, Math.abs(expected.altAglM) * 1e-11),
  );
}

describe('sim/craft WAT/WASM kernel (Node)', () => {
  afterEach(() => {
    setCraftWasmFallbackForTests(false);
  });

  it('ships a <= 4,096 B zero-import synchronous WebAssembly module matching craft-kernel.wasm', () => {
    const bytes = getCraftWasmBytes();
    expect(bytes.byteLength).toBeGreaterThan(0);
    expect(bytes.byteLength).toBeLessThanOrEqual(4096);
    expect([bytes[0], bytes[1], bytes[2], bytes[3]]).toEqual([0x00, 0x61, 0x73, 0x6d]);
    expect(WebAssembly.validate(bytes)).toBe(true);

    const mod = new WebAssembly.Module(bytes);
    expect(WebAssembly.Module.imports(mod)).toEqual([]);
    const exportsList = WebAssembly.Module.exports(mod).map((e) => e.name);
    expect(exportsList).toEqual(expect.arrayContaining(['mem', 'stepCraftTicks']));

    const committed = new Uint8Array(readFileSync(committedWasmPath));
    expect(Buffer.compare(bytes, committed)).toBe(0);

    if (resolveWat2Wasm() !== null) {
      execFileSync(process.execPath, [buildScriptPath, '--check'], { stdio: 'pipe' });
    }

    expect(isCraftWasmAvailable()).toBe(true);
  });

  it('matches stepCraftTs across atmospheric boost, pulse-drive transition, VTOL, vacuum ballistics, and flycycle hover/hop/roll', () => {
    const small = ringSpecFromName('craft-wasm-small', presets.small).spec;
    const orbital = ringSpecFromName('craft-wasm-orbital', presets.orbital).spec;
    const great = ringSpecFromName('craft-wasm-great', presets.great).spec;
    const bishopVac: RingSpec = {
      ...ringSpecFromName('craft-wasm-bvac', presets.bishop).spec,
      atmosphere: { ...small.atmosphere, density: 0 },
    };

    // 1. Ship atmospheric sea-level boost + cubic Hermite taper boundary across altitudes
    for (const h0 of [100, 12_000, 27_500, 29_500, 35_000]) {
      const a = createCraftState({ ts0: 5, s: 12, u: 10, h: h0 }, small.circumferenceM, 'ship');
      const b = createCraftState({ ts0: 5, s: 12, u: 10, h: h0 }, small.circumferenceM, 'ship');
      const ctrl = controls({ forward: 1, strafe: 0.4, boost: true, yaw: 0.3, pitch: 0.2 });
      stepCraft(a, small, null, null, ctrl, DT);
      stepCraftTs(b, small, null, null, ctrl, DT);
      assertCraftClose(a, b, `ship-atmo-h${h0}`);
    }

    // 2. Multi-tick 600-tick bishop vacuum ballistic trajectory & great-ring ts0 seam wrap
    {
      const a = createCraftState(
        { ts0: great.circumferenceM / TILE_BASE_M - 1, s: 61, u: 5, h: 45_000 },
        great.circumferenceM,
        'ship',
      );
      const b = createCraftState(
        { ts0: great.circumferenceM / TILE_BASE_M - 1, s: 61, u: 5, h: 45_000 },
        great.circumferenceM,
        'ship',
      );
      a.velS = 8_000;
      b.velS = 8_000;
      a.velU = 120;
      b.velU = 120;
      const ctrl = controls({ forward: 1, boost: true, pitch: 0.15, yaw: 0.1 });
      stepCraftTrajectory(a, great, ctrl, DT, 180);
      stepCraftTrajectoryTs(b, great, ctrl, DT, 180);
      assertCraftClose(a, b, 'great-180tick-pulse', 1e-8);

      const va = createCraftState(
        { ts0: 10, s: 12, u: 0, h: 50_000 },
        bishopVac.circumferenceM,
        'ship',
      );
      const vb = createCraftState(
        { ts0: 10, s: 12, u: 0, h: 50_000 },
        bishopVac.circumferenceM,
        'ship',
      );
      const omega = ringOmegaRadS(bishopVac);
      va.velS = -0.5 * omega * bishopVac.radiusM;
      vb.velS = va.velS;
      va.velH = 200;
      vb.velH = 200;
      stepCraftTrajectory(va, bishopVac, controls(), DT, 600);
      stepCraftTrajectoryTs(vb, bishopVac, controls(), DT, 600);
      assertCraftClose(va, vb, 'bishop-vac-600tick', 1e-6);
    }

    // 3. Flycycle hover cushion + trim + ridge-hop + boost + comfort roll parity (including orbital multi-substep)
    {
      const fa = createCraftState(
        { ts0: 2, s: 15, u: -4, h: 3.1 },
        orbital.circumferenceM,
        'flycycle',
      );
      const fb = createCraftState(
        { ts0: 2, s: 15, u: -4, h: 3.1 },
        orbital.circumferenceM,
        'flycycle',
      );
      const ctrlHop = controls({ forward: 1, strafe: 0.5, ascend: true, boost: true, yaw: 0.25 });
      stepCraft(fa, orbital, null, null, ctrlHop, DT);
      stepCraftTs(fb, orbital, null, null, ctrlHop, DT);
      assertCraftClose(fa, fb, 'flycycle-hop-1');

      const ctrlCruise = controls({ forward: 1, strafe: -0.3, yaw: 0.45, reducedMotion: true });
      stepCraftTrajectory(fa, orbital, ctrlCruise, DT, 90);
      stepCraftTrajectoryTs(fb, orbital, ctrlCruise, DT, 90);
      assertCraftClose(fa, fb, 'flycycle-90tick-cruise', 1e-8);
    }
  });

  it('guards NaN/Inf/extreme inputs, rim/axis clamps, degenerate RingSpec, and workerd fallback', () => {
    const small = ringSpecFromName('craft-wasm-guards', presets.small).spec;
    const badRing: RingSpec = {
      ...small,
      radiusM: Number.NaN,
      circumferenceM: 0,
      widthM: 40,
      gravityG: -3,
      spinMps: Number.NaN,
      atmosphere: { ...small.atmosphere, density: Number.NaN },
    };

    const ga = createCraftState({ ts0: 0, s: 0, u: 25, h: 100 }, 64, 'ship');
    const gb = createCraftState({ ts0: 0, s: 0, u: 25, h: 100 }, 64, 'ship');
    ga.pos.s = Number.NaN;
    gb.pos.s = Number.NaN;
    ga.velS = 1e200;
    gb.velS = 1e200;
    ga.energy = Number.NaN;
    gb.energy = Number.NaN;
    ga.rollRad = Number.POSITIVE_INFINITY;
    gb.rollRad = Number.POSITIVE_INFINITY;
    stepCraft(ga, badRing, null, null, controls({ forward: 1, ascend: true }), DT);
    stepCraftTs(gb, badRing, null, null, controls({ forward: 1, ascend: true }), DT);
    assertCraftClose(ga, gb, 'degenerate-ring-nan-clamp');
    expect(ga.pos.h).toBeLessThanOrEqual(MIN_AXIS_CLEARANCE_M);
    expect(ga.pos.u).toBe(0);

    // Confirm transparent TS fallback when WebAssembly is disallowed (workerd / CSP).
    const baseSpec = small;
    const wSt = createCraftState({ ts0: 0, s: 10, u: 0, h: 400 }, baseSpec.circumferenceM, 'ship');
    const tSt = createCraftState({ ts0: 0, s: 10, u: 0, h: 400 }, baseSpec.circumferenceM, 'ship');
    resetCraftAux(wSt, DEFAULT_CRAFT_TUNING.flycycle.hoverTargetM);
    resetCraftAux(tSt, DEFAULT_CRAFT_TUNING.flycycle.hoverTargetM);

    setCraftWasmFallbackForTests(true);
    expect(isCraftWasmAvailable()).toBe(false);
    stepCraftTrajectory(wSt, baseSpec, controls({ forward: 1, boost: true }), DT, 60);
    stepCraftTrajectoryTs(tSt, baseSpec, controls({ forward: 1, boost: true }), DT, 60);
    assertCraftClose(wSt, tSt, 'workerd-fallback');
    expect(Math.abs(wSt.rollRad)).toBeLessThanOrEqual(MAX_COMFORT_ROLL_RAD);
  });

  it('meets Rule-9 constant budgets under measureBudget and logs WASM vs TS comparison', async () => {
    const great = ringSpecFromName('craft-wasm-bench-great', presets.great).spec;
    const small = ringSpecFromName('craft-wasm-bench-small', presets.small).spec;
    const ctrlShip = controls({ forward: 1, boost: true, pitch: 0.1, yaw: 0.2 });
    const ctrlFly = controls({ forward: 1, strafe: 0.3, yaw: 0.25 });

    // Multi-substep orbital/great ship (steps = 16 at high velocity) + 600-tick trajectory batch.
    const shipW = createCraftState(
      { ts0: 10, s: 12, u: 0, h: 12_000 },
      great.circumferenceM,
      'ship',
    );
    const shipT = createCraftState(
      { ts0: 10, s: 12, u: 0, h: 12_000 },
      great.circumferenceM,
      'ship',
    );
    shipW.velS = 80_000;
    shipT.velS = 80_000;

    const flyW = createCraftState(
      { ts0: 10, s: 12, u: 0, h: 1.8 },
      small.circumferenceM,
      'flycycle',
    );
    const flyT = createCraftState(
      { ts0: 10, s: 12, u: 0, h: 1.8 },
      small.circumferenceM,
      'flycycle',
    );

    // Warm JIT and WASM caches.
    stepCraftTrajectory(shipW, great, ctrlShip, DT, 10);
    stepCraftTrajectoryTs(shipT, great, ctrlShip, DT, 10);
    stepCraftTrajectory(flyW, small, ctrlFly, DT, 10);
    stepCraftTrajectoryTs(flyT, small, ctrlFly, DT, 10);

    // Real budgets: 16-substep stepCraft < 0.015 ms (CI limit 0.15 ms); 600-tick batch < 0.5 ms (CI limit 5.0 ms).
    const TICKS_SUB = 400;
    const singleWasm = await measureBudget(
      () => {
        for (let i = 0; i < TICKS_SUB; i++) {
          shipW.velS = 80_000;
          stepCraft(shipW, great, null, null, ctrlShip, DT);
        }
      },
      { rounds: 6, warmups: 2, pauseMs: 0 },
    );
    const singleTs = await measureBudget(
      () => {
        for (let i = 0; i < TICKS_SUB; i++) {
          shipT.velS = 80_000;
          stepCraftTs(shipT, great, null, null, ctrlShip, DT);
        }
      },
      { rounds: 6, warmups: 2, pauseMs: 0 },
    );

    const trajWasm = await measureBudget(
      () => {
        shipW.energy = 1;
        shipW.velS = 200;
        stepCraftTrajectory(shipW, small, ctrlShip, DT, 600);
      },
      { rounds: 8, warmups: 2, pauseMs: 0 },
    );
    const trajTs = await measureBudget(
      () => {
        shipT.energy = 1;
        shipT.velS = 200;
        stepCraftTrajectoryTs(shipT, small, ctrlShip, DT, 600);
      },
      { rounds: 8, warmups: 2, pauseMs: 0 },
    );

    const flyTrajWasm = await measureBudget(
      () => {
        flyW.energy = 1;
        flyW.velS = 0;
        stepCraftTrajectory(flyW, small, ctrlFly, DT, 600);
      },
      { rounds: 8, warmups: 2, pauseMs: 0 },
    );
    const flyTrajTs = await measureBudget(
      () => {
        flyT.energy = 1;
        flyT.velS = 0;
        stepCraftTrajectoryTs(flyT, small, ctrlFly, DT, 600);
      },
      { rounds: 8, warmups: 2, pauseMs: 0 },
    );

    const singleWasmUs = (singleWasm.normalisedMs * 1000) / TICKS_SUB;
    const singleTsUs = (singleTs.normalisedMs * 1000) / TICKS_SUB;
    console.info(
      `[sim/craft-wasm] 16-substep ship: WASM=${singleWasmUs.toFixed(3)}us norm vs TS=${singleTsUs.toFixed(3)}us (${(singleTs.ms / singleWasm.ms).toFixed(2)}x raw) | ` +
        `600-tick ship: WASM=${trajWasm.normalisedMs.toFixed(3)}ms norm vs TS=${trajTs.normalisedMs.toFixed(3)}ms (${(trajTs.ms / trajWasm.ms).toFixed(2)}x raw) | ` +
        `600-tick flycycle: WASM=${flyTrajWasm.normalisedMs.toFixed(3)}ms norm vs TS=${flyTrajTs.normalisedMs.toFixed(3)}ms (${(flyTrajTs.ms / flyTrajWasm.ms).toFixed(2)}x raw)`,
    );

    expect(singleWasmUs / 1000).toBeLessThan(0.15);
    expect(trajWasm.normalisedMs).toBeLessThan(5.0);
    expect(flyTrajWasm.normalisedMs).toBeLessThan(5.0);
  });

  it('rejects nullish inputs, non-i32 ticks, non-finite dtS, and subnormal circumferenceM cleanly', () => {
    const small = ringSpecFromName('craft-wasm-guards', presets.small).spec;
    const ship = createCraftState({ ts0: 0, s: 0, u: 0, h: 100 }, small.circumferenceM, 'ship');
    const aux = {
      hoverTrimM: 2.5,
      prevYaw: 0,
      hasPrevYaw: false,
      prevAscend: false,
      hopCooldownS: 0,
    };
    const ctrl = controls();
    expect(runCraftStepWasm(null as unknown as CraftState, aux, small, ctrl, DT, 1)).toBe(false);
    expect(runCraftStepWasm(ship, null as unknown as typeof aux, small, ctrl, DT, 1)).toBe(false);
    expect(runCraftStepWasm(ship, aux, small, ctrl, Number.NaN, 1)).toBe(false);
    expect(runCraftStepWasm(ship, aux, small, ctrl, DT, Number.NaN)).toBe(false);
    expect(runCraftStepWasm(ship, aux, small, ctrl, DT, 0)).toBe(false);
    expect(runCraftStepWasm(ship, aux, small, ctrl, DT, 2 ** 32 + 1)).toBe(false);
    expect(
      runCraftStepWasm(ship, aux, { ...small, circumferenceM: Number.MIN_VALUE }, ctrl, DT, 1),
    ).toBe(false);
  });

  it("threads craftAxisClearanceM(ring) on closed O'Neill cylinders across batch WASM and TS (#5287)", () => {
    const cyl = ringSpecFromName('craft-wasm-oneill-cyl', cylinderPresets.closedCylinder).spec;
    expect(cyl.radiusM).toBeLessThan(4_000);
    const C = cyl.circumferenceM;

    const wasmShip = createCraftState({ ts0: 1, s: 12, u: 0, h: 2_600 }, C, 'ship');
    const tsShip = createCraftState({ ts0: 1, s: 12, u: 0, h: 2_600 }, C, 'ship');
    wasmShip.velS = 240;
    tsShip.velS = 240;

    const climbCtrl = controls({ forward: 1, ascend: true, boost: true, pitch: 0.7 });
    stepCraftTrajectory(wasmShip, cyl, climbCtrl, DT, 24);
    stepCraftTrajectoryTs(tsShip, cyl, climbCtrl, DT, 24);

    // Must climb cleanly above R - 1,000 (~2,259.5 m) up to the O'Neill 0.85 * R..R - 97.8 m zone.
    expect(wasmShip.pos.h).toBeGreaterThan(cyl.radiusM - MIN_AXIS_CLEARANCE_M + 200);
    assertCraftClose(wasmShip, tsShip, 'oneill-cyl-batch-climb', 1e-8);
  });

  it('uses fixed-width v128 SIMD with zero relaxed/memory.grow and releases 64 KiB after 1,000 ms idle', () => {
    const wat = readFileSync(join(craftDir, 'wasm', 'craft-kernel.wat'), 'utf8');
    const wrapper = readFileSync(join(craftDir, 'wasm.ts'), 'utf8');
    expect((wat.match(/\b(?:v128|f64x2)\./g) ?? []).length).toBeGreaterThan(20);
    expect(wat).not.toMatch(/relaxed_/);
    expect(wat).not.toMatch(/memory\.grow/);
    expect(wrapper).not.toMatch(/Date\.now\s*\(/);

    const small = ringSpecFromName('craft-idle', presets.small).spec;
    try {
      vi.useFakeTimers();
      resetCraftWasmForTests();
      expect(getCraftWasmMemoryBytesForTest()).toBe(0);

      const s0 = createCraftState({ ts0: 2, s: 10, u: 0, h: 120 }, small.circumferenceM, 'ship');
      const ctrl = {
        forward: 1,
        strafe: 0,
        ascend: false,
        descend: false,
        boost: false,
        boostPressed: false,
        yaw: 0,
        pitch: 0,
      };
      stepCraftTrajectory(s0, small, ctrl, DT, 10);
      expect(getCraftWasmMemoryBytesForTest()).toBe(65_536);
      expect(hasCraftWasmCompiledModuleForTest()).toBe(true);

      vi.advanceTimersByTime(999);
      expect(getCraftWasmMemoryBytesForTest()).toBe(65_536);
      vi.advanceTimersByTime(1);
      expect(getCraftWasmMemoryBytesForTest()).toBe(0);
      expect(hasCraftWasmCompiledModuleForTest()).toBe(true);

      const s1 = createCraftState({ ts0: 2, s: 10, u: 0, h: 120 }, small.circumferenceM, 'ship');
      stepCraftTrajectory(s1, small, ctrl, DT, 10);
      assertCraftClose(s1, s0, 'craft-reinit-after-idle', 1e-12);
      expect(getCraftWasmMemoryBytesForTest()).toBe(65_536);

      disposeCraftWasmInstance();
      expect(getCraftWasmMemoryBytesForTest()).toBe(0);
    } finally {
      vi.useRealTimers();
      resetCraftWasmForTests();
    }
  });
});
