// WAT/WASM parity, binary budget, pure-TS fallback, and Rule-9 measureBudget tests for
// `packages/sim/src/autopilot/` (Refs #736, #2219).
import { execFileSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { CIRC_QUANTUM_M, deltaPosS, normalisePos, type RingPos, TILE_BASE_M } from '@arcward/core';
import { measureBudget } from '@arcward/perfkit';
import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  createFlightAutopilotState,
  detAtan2,
  detHypot2,
  type FlightAutopilotInput,
  type FlightAutopilotSpec,
  type FlightAutopilotState,
  type FlightAutopilotWaypoint,
  stepFlightAutopilot,
  stepFlightAutopilotBatch,
} from './autopilot.ts';
import { AUTOPILOT_KERNEL_WASM_B64 } from './wasm/bytes.ts';
import {
  decodeAutopilotWasmB64,
  getAutopilotWasmRuntime,
  isAutopilotWasmActive,
  setForceAutopilotTsFallback,
} from './wasm/runtime.ts';

const here = dirname(fileURLToPath(import.meta.url));
const wasmDir = join(here, 'wasm');
const wasmPath = join(wasmDir, 'autopilot-kernel.wasm');
const watPath = join(wasmDir, 'autopilot-kernel.wat');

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

function expectBitExactState(
  a: FlightAutopilotState,
  b: FlightAutopilotState,
  label: string,
): void {
  expect(a.activeMode, `${label}.activeMode`).toBe(b.activeMode);
  expect(Object.is(a.commandedYawRateRadS, b.commandedYawRateRadS), `${label}.yawRate`).toBe(true);
  expect(Object.is(a.commandedBankRad, b.commandedBankRad), `${label}.bank`).toBe(true);
  expect(Object.is(a.commandedPitchRad, b.commandedPitchRad), `${label}.pitch`).toBe(true);
  expect(Object.is(a.commandedClimbMps, b.commandedClimbMps), `${label}.climb`).toBe(true);
  expect(Object.is(a.commandedThrottle01, b.commandedThrottle01), `${label}.throttle`).toBe(true);
  expect(Object.is(a.targetAltitudeM, b.targetAltitudeM), `${label}.targetAlt`).toBe(true);
  expect(Object.is(a.contourTargetAltM, b.contourTargetAltM), `${label}.contourAlt`).toBe(true);
  expect(a.contourFollowActive, `${label}.contourActive`).toBe(b.contourFollowActive);
  expect(Object.is(a.lookaheadMaxGroundM, b.lookaheadMaxGroundM), `${label}.lookahead`).toBe(true);
  expect(Object.is(a.distanceToTargetM, b.distanceToTargetM), `${label}.dist`).toBe(true);
  expect(a.waypointIndex, `${label}.wpIdx`).toBe(b.waypointIndex);
  expect(a.completedLaps, `${label}.laps`).toBe(b.completedLaps);
  expect(a.circuitCompleted, `${label}.circuitDone`).toBe(b.circuitCompleted);
  expect(a.cylinderCapGuardActive, `${label}.capGuard`).toBe(b.cylinderCapGuardActive);
  expect(a.cylinderCeilingGuardActive, `${label}.ceilGuard`).toBe(b.cylinderCeilingGuardActive);
  expect(a.landStripGuardActive, `${label}.landGuard`).toBe(b.landStripGuardActive);
  expect(a.cliffAvoidanceActive, `${label}.cliff`).toBe(b.cliffAvoidanceActive);
  expect(a.arrivedAtWaypoint, `${label}.arrived`).toBe(b.arrivedAtWaypoint);
  expect(a.steps, `${label}.steps`).toBe(b.steps);
}

const openSpec: FlightAutopilotSpec = {
  circumferenceM: 262_144,
  radiusM: 1_000_000,
  widthM: 64_000,
  ends: 'rim',
};

const bandedEvenSpec: FlightAutopilotSpec = {
  circumferenceM: 20_480,
  radiusM: 3_200,
  widthM: 32_000,
  ends: 'caps',
  bands: 6,
};

const bandedOddSpec: FlightAutopilotSpec = {
  ...bandedEvenSpec,
  bands: 3,
};

describe('sim/autopilot WAT/WASM guidance kernel', () => {
  afterEach(() => {
    vi.resetModules();
    setForceAutopilotTsFallback(false);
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

    expect(isAutopilotWasmActive()).toBe(true);
    const rt = getAutopilotWasmRuntime();
    expect(rt).not.toBeNull();
    expect(rt?.byteLength).toBe(bytes.byteLength);
    expect(rt?.exports.mem.buffer.byteLength).toBe(65_536);

    if (resolveWat2Wasm() !== null) {
      execFileSync(process.execPath, [join(wasmDir, 'build.ts'), '--check'], { stdio: 'pipe' });
    }

    // Pure-JS B64 decoder works with atob absent and matches committed .wasm byte-for-byte.
    const savedAtob = globalThis.atob;
    const savedWasm = globalThis.WebAssembly;
    try {
      (globalThis as { atob?: unknown }).atob = undefined;
      const decoded = decodeAutopilotWasmB64(AUTOPILOT_KERNEL_WASM_B64);
      expect(Buffer.compare(bytes, decoded)).toBe(0);

      // Cold import with WebAssembly === undefined falls back transparently to pure TS.
      vi.resetModules();
      (globalThis as { WebAssembly?: unknown }).WebAssembly = undefined;
      const noWasmRt = await import('./wasm/runtime.ts');
      const noWasmAp = await import('./autopilot.ts');
      expect(noWasmRt.isAutopilotWasmActive()).toBe(false);
      expect(noWasmRt.getAutopilotWasmRuntime()).toBeNull();
      const sFallback = noWasmAp.createFlightAutopilotState('cruise');
      noWasmAp.stepFlightAutopilot(
        sFallback,
        {
          spec: openSpec,
          pos: { ts0: 0, s: 10, u: 0, h: 120 },
          yawRad: 0.2,
          speedMps: 65,
          mode: 'cruise',
        },
        1 / 60,
      );
      expect(sFallback.steps).toBe(1);

      // Cold import with throwing WebAssembly.Module falls back transparently to pure TS.
      vi.resetModules();
      (globalThis as { WebAssembly?: unknown }).WebAssembly = {
        Module: () => {
          throw new Error('CSP blocks wasm');
        },
        Instance: savedWasm.Instance,
      };
      const throwRt = await import('./wasm/runtime.ts');
      expect(throwRt.isAutopilotWasmActive()).toBe(false);
      expect(throwRt.getAutopilotWasmRuntime()).toBeNull();
    } finally {
      (globalThis as { atob?: unknown }).atob = savedAtob;
      (globalThis as { WebAssembly?: unknown }).WebAssembly = savedWasm;
    }

    // Bounds safety on invalid offsets and batch counts.
    rt?.exports.stepSlot(-448);
    rt?.exports.stepSlot(65_536);
    rt?.exports.stepBatch(0);
    rt?.exports.stepBatch(-12);
  });

  it('matches @arcward/core deltaPosS bit-for-bit and Math.atan2/Math.hypot within < 1e-14', () => {
    const rt = getAutopilotWasmRuntime();
    expect(rt).not.toBeNull();
    const smallC = 16 * CIRC_QUANTUM_M;
    const greatC = 3_662_109 * CIRC_QUANTUM_M;
    for (const [C, aTs0, aS, bTs0, bS] of [
      [smallC, 0, 10, smallC / TILE_BASE_M - 1, 50],
      [smallC, smallC / TILE_BASE_M - 1, 50, 0, 10],
      [smallC, 100, 12.25, 100, 12.25],
      [greatC, 120_000, 12.5, 120_008, 41.25],
      [greatC, 0, 0, Math.floor(greatC / TILE_BASE_M) - 2, 16],
    ] as const) {
      const wasmVal = rt?.exports.deltaPosS(aTs0, aS, bTs0, bS, C) ?? Number.NaN;
      const coreVal = deltaPosS(
        { ts0: aTs0, s: aS, u: 0, h: 0 },
        { ts0: bTs0, s: bS, u: 0, h: 0 },
        C,
      );
      expect(Object.is(wasmVal, coreVal)).toBe(true);
    }

    for (const [y, x] of [
      [0, 0],
      [0, 1],
      [0, -1],
      [1, 0],
      [-1, 0],
      [0.12345, 0.98765],
      [-45.2, 9.80665],
      [320.5, -180.25],
      [-1200, -0.05],
      [1e-9, 1e6],
      [1e6, -1e-9],
    ] as const) {
      expect(Math.abs(detAtan2(y, x) - Math.atan2(y, x))).toBeLessThan(1e-14);
      const refHypot = Math.hypot(x, y);
      const err = Math.abs(detHypot2(x, y) - refHypot);
      expect(err).toBeLessThanOrEqual(Math.max(1e-14, refHypot * 1e-14));
    }
  });

  it('achieves 0-ULP bit-exact WASM vs pure-TS parity across cruise, intercept/orbit, circuit, O’Neill corridors, mid-stream toggle & NaN edges', () => {
    // 1. Steep cliff avoidance cruise trajectory (150 ticks).
    const cliffHeight = (ts0: number, s: number, _u: number): number => {
      const sAbs = ts0 * TILE_BASE_M + s;
      if (sAbs < 180) return -320; // deep ocean trench guard test before cliff
      if (sAbs < 340) return 20 + ((sAbs - 180) / 160) * 320;
      return 340;
    };
    const wCliff = createFlightAutopilotState('cruise');
    const tCliff = createFlightAutopilotState('cruise');
    let posW: RingPos = { ts0: 0, s: 20, u: 0, h: 55 };
    let posT: RingPos = { ...posW };
    for (let i = 0; i < 150; i++) {
      const inpW: FlightAutopilotInput = {
        spec: openSpec,
        pos: posW,
        yawRad: 0,
        speedMps: 45,
        mode: 'cruise',
        altitudePreset: 'low-skim',
        desiredHeadingRad: 0,
        sampleHeightM: cliffHeight,
      };
      const inpT: FlightAutopilotInput = { ...inpW, pos: posT };
      setForceAutopilotTsFallback(false);
      stepFlightAutopilot(wCliff, inpW, 1 / 30);
      setForceAutopilotTsFallback(true);
      stepFlightAutopilot(tCliff, inpT, 1 / 30);
      expectBitExactState(wCliff, tCliff, `cliff[${i}]`);
      posW = normalisePos(
        {
          ts0: posW.ts0,
          s: posW.s + 45 / 30,
          u: posW.u,
          h: posW.h + wCliff.commandedClimbMps / 30,
        },
        openSpec.circumferenceM,
      );
      posT = normalisePos(
        {
          ts0: posT.ts0,
          s: posT.s + 45 / 30,
          u: posT.u,
          h: posT.h + tCliff.commandedClimbMps / 30,
        },
        openSpec.circumferenceM,
      );
    }
    expect(wCliff.cliffAvoidanceActive || wCliff.lookaheadMaxGroundM >= 340).toBe(true);

    // 2. Seam-wrapping intercept -> orbit (both CCW +1 and CW -1) with mid-stream fallback toggle.
    for (const dir of [1, -1] as const) {
      const startS = openSpec.circumferenceM - 400;
      let pW: RingPos = {
        ts0: Math.floor(startS / TILE_BASE_M),
        s: startS % TILE_BASE_M,
        u: -120,
        h: 260,
      };
      let pT: RingPos = { ...pW };
      const targetPos: RingPos = {
        ts0: Math.floor(400 / TILE_BASE_M),
        s: 400 % TILE_BASE_M,
        u: 120,
        h: 280,
      };
      let yawW = 0.2;
      let yawT = 0.2;
      const wOrb = createFlightAutopilotState('intercept');
      const tOrb = createFlightAutopilotState('intercept');
      for (let i = 0; i < 320; i++) {
        // Exercise mid-stream toggle on the WASM path at ticks 120..140.
        setForceAutopilotTsFallback(i >= 120 && i < 140);
        stepFlightAutopilot(
          wOrb,
          {
            spec: openSpec,
            pos: pW,
            yawRad: yawW,
            speedMps: 60,
            mode: 'intercept',
            target: { pos: targetPos, orbitRadiusM: 250, orbitDirection: dir },
            sampleHeightM: () => 20,
          },
          0.05,
        );
        setForceAutopilotTsFallback(true);
        stepFlightAutopilot(
          tOrb,
          {
            spec: openSpec,
            pos: pT,
            yawRad: yawT,
            speedMps: 60,
            mode: 'intercept',
            target: { pos: targetPos, orbitRadiusM: 250, orbitDirection: dir },
            sampleHeightM: () => 20,
          },
          0.05,
        );
        expectBitExactState(wOrb, tOrb, `orbit(${dir})[${i}]`);
        yawW += wOrb.commandedYawRateRadS * 0.05;
        yawT += tOrb.commandedYawRateRadS * 0.05;
        pW = normalisePos(
          {
            ts0: pW.ts0,
            s: pW.s + Math.cos(yawW) * 3,
            u: pW.u + Math.sin(yawW) * 3,
            h: pW.h + wOrb.commandedClimbMps * 0.05,
          },
          openSpec.circumferenceM,
        );
        pT = normalisePos(
          {
            ts0: pT.ts0,
            s: pT.s + Math.cos(yawT) * 3,
            u: pT.u + Math.sin(yawT) * 3,
            h: pT.h + tOrb.commandedClimbMps * 0.05,
          },
          openSpec.circumferenceM,
        );
      }
      expect(wOrb.activeMode).toBe('orbit');
      expect(wOrb.arrivedAtWaypoint).toBe(true);
    }

    // 3. Multi-waypoint circuit (loop: true multi-lap + loop: false final orbit + per-leg overrides).
    const circuitWps: readonly FlightAutopilotWaypoint[] = [
      {
        pos: { ts0: 2, s: 0, u: 0, h: 200 },
        arrivalRadiusM: 120,
        targetAglM: 120,
        targetSpeedMps: 75,
      },
      {
        pos: { ts0: 6, s: 16, u: 240, h: 260 },
        arrivalRadiusM: 120,
        targetAglM: 180,
        targetSpeedMps: 90,
      },
      { pos: { ts0: 4094, s: 32, u: -180, h: 0 }, arrivalRadiusM: 140 },
    ];
    for (const loop of [true, false]) {
      const wCir = createFlightAutopilotState('circuit');
      const tCir = createFlightAutopilotState('circuit');
      let pW: RingPos = { ts0: 0, s: 0, u: 0, h: 180 };
      let pT: RingPos = { ...pW };
      let yawW = 0;
      let yawT = 0;
      for (let i = 0; i < 240; i++) {
        setForceAutopilotTsFallback(false);
        stepFlightAutopilot(
          wCir,
          {
            spec: openSpec,
            pos: pW,
            yawRad: yawW,
            speedMps: 80,
            mode: 'circuit',
            waypoints: circuitWps,
            loop,
            contourFollow: loop,
            sampleHeightM: () => 25,
          },
          0.05,
        );
        setForceAutopilotTsFallback(true);
        stepFlightAutopilot(
          tCir,
          {
            spec: openSpec,
            pos: pT,
            yawRad: yawT,
            speedMps: 80,
            mode: 'circuit',
            waypoints: circuitWps,
            loop,
            contourFollow: loop,
            sampleHeightM: () => 25,
          },
          0.05,
        );
        expectBitExactState(wCir, tCir, `circuit(loop=${loop})[${i}]`);
        yawW += wCir.commandedYawRateRadS * 0.05;
        yawT += tCir.commandedYawRateRadS * 0.05;
        pW = normalisePos(
          {
            ts0: pW.ts0,
            s: pW.s + Math.cos(yawW) * 4,
            u: pW.u + Math.sin(yawW) * 4,
            h: pW.h + wCir.commandedClimbMps * 0.05,
          },
          openSpec.circumferenceM,
        );
        pT = normalisePos(
          {
            ts0: pT.ts0,
            s: pT.s + Math.cos(yawT) * 4,
            u: pT.u + Math.sin(yawT) * 4,
            h: pT.h + tCir.commandedClimbMps * 0.05,
          },
          openSpec.circumferenceM,
        );
      }
    }

    // 4. O'Neill cylinder guards (even bands: 6 & odd bands: 3, ceiling, cap turn-back, land strip, reducedMotion, NaN sanitization).
    const winS = bandedEvenSpec.circumferenceM * 0.2;
    const edgeCases: readonly { name: string; input: FlightAutopilotInput; dt: number }[] = [
      {
        name: 'oneill-even-guards',
        dt: 0.1,
        input: {
          spec: bandedEvenSpec,
          pos: {
            ts0: Math.floor(winS / TILE_BASE_M),
            s: winS % TILE_BASE_M,
            u: bandedEvenSpec.widthM * 0.4,
            h: 2_600,
          },
          yawRad: Math.PI / 2,
          speedMps: 75,
          mode: 'cruise',
          targetAglM: 3_100,
          stayOnLandStrip: true,
          reducedMotion: true,
          sampleHeightM: () => 15,
        },
      },
      {
        name: 'oneill-odd-guards',
        dt: 0.1,
        input: {
          spec: bandedOddSpec,
          pos: {
            ts0: Math.floor(winS / TILE_BASE_M),
            s: winS % TILE_BASE_M,
            u: -bandedOddSpec.widthM * 0.39,
            h: 400,
          },
          yawRad: -Math.PI / 2,
          speedMps: 65,
          mode: 'cruise',
          stayOnLandStrip: true,
          reducedMotion: false,
          sampleHeightM: null,
        },
      },
      {
        name: 'nan-sanitization',
        dt: Number.NaN,
        input: {
          spec: {
            circumferenceM: Number.NaN,
            radiusM: -10,
            widthM: Number.POSITIVE_INFINITY,
            ends: 'rim',
          },
          pos: { ts0: 0, s: 10, u: Number.NaN, h: Number.NaN },
          yawRad: Number.NaN,
          speedMps: Number.NaN,
          mode: 'cruise',
          targetAglM: Number.NaN,
          targetSpeedMps: Number.NaN,
          desiredHeadingRad: Number.NaN,
        },
      },
    ];
    for (const tc of edgeCases) {
      const wSt = createFlightAutopilotState('cruise');
      const tSt = createFlightAutopilotState('cruise');
      setForceAutopilotTsFallback(false);
      stepFlightAutopilot(wSt, tc.input, tc.dt);
      setForceAutopilotTsFallback(true);
      stepFlightAutopilot(tSt, tc.input, tc.dt);
      expectBitExactState(wSt, tSt, tc.name);
    }

    // 5. Batched 200-craft stepping crossing the 144-slot page chunk boundary matches scalar TS bit-for-bit.
    const count = 200;
    const batchWasmStates: FlightAutopilotState[] = [];
    const batchTsStates: FlightAutopilotState[] = [];
    const batchInputs: FlightAutopilotInput[] = [];
    for (let i = 0; i < count; i++) {
      const mode = i % 3 === 0 ? 'cruise' : i % 3 === 1 ? 'intercept' : 'circuit';
      batchWasmStates.push(createFlightAutopilotState(mode));
      batchTsStates.push(createFlightAutopilotState(mode));
      batchInputs.push({
        spec: i % 2 === 0 ? openSpec : bandedEvenSpec,
        pos: { ts0: (i * 17) % 300, s: (i * 7.5) % 64, u: (i - 100) * 110, h: 120 + (i % 9) * 30 },
        yawRad: (i * 0.37) % (2 * Math.PI),
        speedMps: 40 + (i % 12) * 8,
        mode,
        stayOnLandStrip: i % 2 === 1,
        reducedMotion: i % 4 === 0,
        target:
          mode === 'intercept'
            ? { pos: { ts0: ((i + 5) * 17) % 300, s: 12, u: 0, h: 240 }, orbitRadiusM: 260 }
            : null,
        waypoints: mode === 'circuit' ? circuitWps : null,
      });
    }
    setForceAutopilotTsFallback(false);
    stepFlightAutopilotBatch(batchWasmStates, batchInputs, 1 / 60);
    setForceAutopilotTsFallback(true);
    stepFlightAutopilotBatch(batchTsStates, batchInputs, 1 / 60);
    for (let i = 0; i < count; i++) {
      expectBitExactState(
        batchWasmStates[i] as FlightAutopilotState,
        batchTsStates[i] as FlightAutopilotState,
        `batch[${i}]`,
      );
    }
  });

  it('meets Rule-9 10x wall-clock budget for 128-craft batched autopilot guidance (WASM vs TS)', async () => {
    const count = 128;
    const states: FlightAutopilotState[] = [];
    const inputs: FlightAutopilotInput[] = [];
    for (let i = 0; i < count; i++) {
      states.push(createFlightAutopilotState('intercept'));
      inputs.push({
        spec: bandedEvenSpec,
        pos: { ts0: i % 300, s: (i * 3.1) % 64, u: (i - 64) * 180, h: 220 },
        yawRad: i * 0.13,
        speedMps: 68,
        mode: 'intercept',
        stayOnLandStrip: true,
        target: { pos: { ts0: (i + 10) % 300, s: 20, u: 120, h: 260 }, orbitRadiusM: 280 },
      });
    }

    // Real budget: <= 0.25 ms per 128-craft guidance tick; Rule-9 test ceiling = 10x = 2.5 ms.
    const reps = 20;
    setForceAutopilotTsFallback(false);
    const wasmRes = await measureBudget(
      () => {
        for (let r = 0; r < reps; r++) {
          stepFlightAutopilotBatch(states, inputs, 1 / 60);
        }
      },
      { rounds: 5, warmups: 1 },
    );

    setForceAutopilotTsFallback(true);
    const tsRes = await measureBudget(
      () => {
        for (let r = 0; r < reps; r++) {
          stepFlightAutopilotBatch(states, inputs, 1 / 60);
        }
      },
      { rounds: 5, warmups: 1 },
    );
    setForceAutopilotTsFallback(false);

    const wasmUs = (wasmRes.normalisedMs * 1_000) / reps;
    const tsUs = (tsRes.normalisedMs * 1_000) / reps;
    console.log(
      `[sim/autopilot wasm] 128-craft batch wasm=${wasmUs.toFixed(2)} us vs ts=${tsUs.toFixed(2)} us (factor=${wasmRes.runnerFactor.toFixed(2)})`,
    );
    expect(wasmUs / 1_000).toBeLessThan(2.5);
  });
});
