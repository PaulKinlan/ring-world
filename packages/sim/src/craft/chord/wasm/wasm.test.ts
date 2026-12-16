import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { deltaPosS, fromAbsS, type RingSpec } from '@arcward/core';
import { measureBudget } from '@arcward/perfkit';
import { presets, ringSpecFromName } from '@arcward/ringspec';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { craftAirThicknessM } from '../../physics.ts';
import type { CraftControls } from '../../types.ts';
import { createChordArcSamples, createChordHopPlan, planChordHop } from '../solver.ts';
import { createChordDriveState, engageChordDrive, stepChordDrive } from '../step.ts';
import { CHORD_ARC_SAMPLES } from '../types.ts';
import {
  disposeChordWasmInstance,
  getChordWasmKernel,
  getChordWasmMemoryBytesForTest,
  hasChordWasmCompiledModuleForTest,
  isChordWasmActive,
  resetChordWasmForTests,
  setChordWasmDisabledForTest,
} from './index.ts';

function makePresetSpec(id: string): RingSpec {
  const overrides = presets[id];
  if (!overrides) throw new Error(`Missing ring preset: ${id}`);
  return ringSpecFromName(`chord-wasm-${id}`, { ...overrides, gravityG: 1 }).spec;
}

function idleControls(): CraftControls {
  return {
    forward: 0,
    strafe: 0,
    ascend: false,
    descend: false,
    boost: false,
    boostPressed: false,
    yaw: 0,
    pitch: 0,
  };
}

describe('sim/craft/chord WAT/WASM kernel (#1532)', () => {
  afterEach(() => {
    setChordWasmDisabledForTest(false);
  });

  it('compiles synchronously under <= 4,096 B with zero host imports and clean fallback toggle', () => {
    const wasmDir = dirname(fileURLToPath(import.meta.url));
    const wasmBytes = new Uint8Array(readFileSync(join(wasmDir, 'chord-kernel.wasm')));
    expect(wasmBytes.byteLength).toBeGreaterThan(0);
    expect(wasmBytes.byteLength).toBeLessThanOrEqual(4096);
    expect(WebAssembly.validate(wasmBytes)).toBe(true);

    const mod = new WebAssembly.Module(wasmBytes);
    expect(WebAssembly.Module.imports(mod)).toEqual([]);

    expect(isChordWasmActive()).toBe(true);
    const kernel = getChordWasmKernel();
    expect(kernel).not.toBeNull();
    expect(kernel?.byteLength).toBe(wasmBytes.byteLength);

    setChordWasmDisabledForTest(true);
    expect(isChordWasmActive()).toBe(false);
    expect(getChordWasmKernel()).toBeNull();
  });

  it('matches pure-TS planChordHop across all 5 ring classes, seams, zero-g hops, and nudges', () => {
    const classes = ['bishop', 'small', 'tuned', 'orbital', 'great'] as const;
    const distances = [-1_200_000, -180_000, 50_000, 500_000, 2_000_000];

    for (const id of classes) {
      const ring = makePresetSpec(id);
      const C = ring.circumferenceM;
      const airTopM = craftAirThicknessM(ring);

      for (const distM of distances) {
        const startAbs = distM > 0 ? C - 125_000 : 125_000;
        const targetAbs = startAbs + distM;
        const start = fromAbsS(startAbs, C, -1_500, airTopM + 2_000);
        const target = fromAbsS(targetAbs, C, 12_000, 420);

        setChordWasmDisabledForTest(false);
        const wPlan = planChordHop(ring, start, target);

        setChordWasmDisabledForTest(true);
        const tPlan = planChordHop(ring, start, target);

        expect(wPlan.valid).toBe(tPlan.valid);
        expect(wPlan.rejectReason).toBe(tPlan.rejectReason);
        if (!wPlan.valid || !tPlan.valid) continue;

        expect(Math.abs(wPlan.flightTimeS - tPlan.flightTimeS)).toBeLessThan(1e-12);
        expect(Math.abs(wPlan.apexAltM - tPlan.apexAltM)).toBeLessThan(1e-6);
        expect(Math.abs(wPlan.launchVelS - tPlan.launchVelS)).toBeLessThan(1e-9);
        expect(Math.abs(wPlan.launchVelU - tPlan.launchVelU)).toBeLessThan(1e-9);
        expect(Math.abs(wPlan.launchVelH - tPlan.launchVelH)).toBeLessThan(1e-9);
        expect(Math.abs(wPlan.peakMachApprox - tPlan.peakMachApprox)).toBeLessThan(1e-11);
        expect(Math.abs(wPlan.minEffectiveG - tPlan.minEffectiveG)).toBeLessThan(1e-13);

        for (let i = 0; i < CHORD_ARC_SAMPLES; i++) {
          const ws = wPlan.samples[i];
          const ts = tPlan.samples[i];
          if (!ws || !ts) throw new Error(`Missing arc sample ${i}`);
          expect(Math.abs(deltaPosS(ws.pos, ts.pos, C))).toBeLessThan(1e-2);
          expect(Math.abs(ws.pos.u - ts.pos.u)).toBeLessThan(1e-9);
          expect(Math.abs(ws.pos.h - ts.pos.h)).toBeLessThan(1e-7);
          expect(Math.abs(ws.velS - ts.velS)).toBeLessThan(1e-9);
          expect(Math.abs(ws.velU - ts.velU)).toBeLessThan(1e-9);
          expect(Math.abs(ws.velH - ts.velH)).toBeLessThan(1e-9);
          expect(Math.abs(ws.effectiveG - ts.effectiveG)).toBeLessThan(1e-13);
        }
      }
    }

    // Axis-dead-zone nudge parity (bishop diametric 180 deg chord triggers candidateT nudge).
    const bishop = makePresetSpec('bishop');
    const airB = craftAirThicknessM(bishop);
    const oppStart = fromAbsS(0, bishop.circumferenceM, 0, airB);
    const oppTarget = fromAbsS(bishop.circumferenceM * 0.5, bishop.circumferenceM, 0, 0);
    setChordWasmDisabledForTest(false);
    const wNudge = planChordHop(bishop, oppStart, oppTarget);
    setChordWasmDisabledForTest(true);
    const tNudge = planChordHop(bishop, oppStart, oppTarget);
    expect(wNudge.valid).toBe(tNudge.valid);
    expect(Math.abs(wNudge.flightTimeS - tNudge.flightTimeS)).toBeLessThan(1e-12);
    expect(Math.abs(wNudge.apexAltM - tNudge.apexAltM)).toBeLessThan(1e-6);

    // Axis-clearance rejection & NaN-safe invalid input parity.
    const shallowTarget = fromAbsS(bishop.circumferenceM * 0.5, bishop.circumferenceM, 0, 0);
    setChordWasmDisabledForTest(false);
    const wRej = planChordHop(bishop, oppStart, shallowTarget, { flightTimeS: 0.5 });
    setChordWasmDisabledForTest(true);
    const tRej = planChordHop(bishop, oppStart, shallowTarget, { flightTimeS: 0.5 });
    expect(wRej.valid).toBe(false);
    expect(wRej.rejectReason).toBe(tRej.rejectReason);
    expect(Math.abs(wRej.apexAltM - tRej.apexAltM)).toBeLessThan(1e-6);

    setChordWasmDisabledForTest(false);
    const wNaN = planChordHop(bishop, { ts0: Number.NaN, s: 0, u: 0, h: 0 }, oppTarget);
    expect(wNaN.valid).toBe(false);
    expect(wNaN.rejectReason).toBe('invalid-pos');
  });

  it('matches pure-TS stepBallisticCoast across multi-substep coast integration (dt = 0.25 s)', () => {
    const ctrl = idleControls();
    for (const id of ['bishop', 'great'] as const) {
      const ring = makePresetSpec(id);
      const C = ring.circumferenceM;
      const airTopM = craftAirThicknessM(ring);
      const start = fromAbsS(C - 400_000, C, -5_000, airTopM + 1_500);
      const target = fromAbsS(400_000, C, 25_000, 300);

      setChordWasmDisabledForTest(false);
      const planW = planChordHop(ring, start, target);
      const stateW = createChordDriveState(start, C, 300);
      engageChordDrive(ring, stateW, planW, 300);

      setChordWasmDisabledForTest(true);
      const planT = planChordHop(ring, start, target);
      const stateT = createChordDriveState(start, C, 300);
      engageChordDrive(ring, stateT, planT, 300);

      for (let tick = 0; tick < 80; tick++) {
        setChordWasmDisabledForTest(false);
        stepChordDrive(ring, stateW, ctrl, 0.25, stateW);
        setChordWasmDisabledForTest(true);
        stepChordDrive(ring, stateT, ctrl, 0.25, stateT);

        expect(stateW.phase).toBe(stateT.phase);
        expect(Math.abs(deltaPosS(stateW.pos, stateT.pos, C))).toBeLessThan(1e-4);
        expect(Math.abs(stateW.pos.u - stateT.pos.u)).toBeLessThan(1e-9);
        expect(Math.abs(stateW.pos.h - stateT.pos.h)).toBeLessThan(1e-8);
        expect(Math.abs(stateW.velS - stateT.velS)).toBeLessThan(1e-9);
        expect(Math.abs(stateW.velH - stateT.velH)).toBeLessThan(1e-9);
      }
    }
  });

  it('benchmarks zero-alloc planChordHop & multi-substep stepBallisticCoast within Rule-9 10x caps', async () => {
    const ring = makePresetSpec('great');
    const C = ring.circumferenceM;
    const airTopM = craftAirThicknessM(ring);
    const start = fromAbsS(C - 250_000, C, -1_000, airTopM + 2_000);
    const target = fromAbsS(250_000, C, 40_000, 500);
    const samples = createChordArcSamples(CHORD_ARC_SAMPLES);
    const out = createChordHopPlan(samples);

    const nPlan = 500;
    setChordWasmDisabledForTest(false);
    const mPlanW = await measureBudget(
      () => {
        for (let k = 0; k < nPlan; k++) {
          planChordHop(ring, start, target, { out, samplesOut: samples });
        }
      },
      { warmups: 2, rounds: 10 },
    );

    setChordWasmDisabledForTest(true);
    const mPlanT = await measureBudget(
      () => {
        for (let k = 0; k < nPlan; k++) {
          planChordHop(ring, start, target, { out, samplesOut: samples });
        }
      },
      { warmups: 2, rounds: 10 },
    );

    setChordWasmDisabledForTest(false);
    const planW = planChordHop(ring, start, target);
    const bishop = makePresetSpec('bishop');
    const bishopAir = craftAirThicknessM(bishop);
    const bStart = fromAbsS(0, bishop.circumferenceM, 0, bishopAir + 1_000);
    const bTarget = fromAbsS(bishop.circumferenceM * 0.25, bishop.circumferenceM, 5_000, 100);
    const bPlan = planChordHop(bishop, bStart, bTarget);
    const stateW = createChordDriveState(bStart, bishop.circumferenceM, 100);
    const stateT = createChordDriveState(bStart, bishop.circumferenceM, 100);
    const ctrl = idleControls();

    const nCoast = 500;
    engageChordDrive(bishop, stateW, bPlan, 100);
    stateW.phase = 'ballistic-coast';
    stateW.coastStopS = bPlan.flightTimeS * 0.9;
    const mCoastW = await measureBudget(
      () => {
        for (let k = 0; k < nCoast; k++) {
          stateW.phase = 'ballistic-coast';
          stateW.coastElapsedS = 0;
          stateW.pos.ts0 = bStart.ts0;
          stateW.pos.s = bStart.s;
          stateW.pos.u = bStart.u;
          stateW.pos.h = bPlan.launchPos.h;
          stateW.velS = bPlan.launchVelS;
          stateW.velU = bPlan.launchVelU;
          stateW.velH = bPlan.launchVelH;
          stepChordDrive(bishop, stateW, ctrl, 0.25, stateW);
        }
      },
      { warmups: 2, rounds: 10 },
    );

    setChordWasmDisabledForTest(true);
    engageChordDrive(bishop, stateT, bPlan, 100);
    stateT.phase = 'ballistic-coast';
    stateT.coastStopS = bPlan.flightTimeS * 0.9;
    const mCoastT = await measureBudget(
      () => {
        for (let k = 0; k < nCoast; k++) {
          stateT.phase = 'ballistic-coast';
          stateT.coastElapsedS = 0;
          stateT.pos.ts0 = bStart.ts0;
          stateT.pos.s = bStart.s;
          stateT.pos.u = bStart.u;
          stateT.pos.h = bPlan.launchPos.h;
          stateT.velS = bPlan.launchVelS;
          stateT.velU = bPlan.launchVelU;
          stateT.velH = bPlan.launchVelH;
          stepChordDrive(bishop, stateT, ctrl, 0.25, stateT);
        }
      },
      { warmups: 2, rounds: 10 },
    );
    setChordWasmDisabledForTest(false);

    const usPlanW = (mPlanW.normalisedMs * 1000) / nPlan;
    const usPlanT = (mPlanT.normalisedMs * 1000) / nPlan;
    const usCoastW = (mCoastW.normalisedMs * 1000) / nCoast;
    const usCoastT = (mCoastT.normalisedMs * 1000) / nCoast;

    console.log(
      `[sim/craft-chord-wasm] planChordHop: WASM=${usPlanW.toFixed(2)} us vs TS=${usPlanT.toFixed(2)} us (${(usPlanT / usPlanW).toFixed(2)}x) | stepCoast(0.25s): WASM=${usCoastW.toFixed(2)} us vs TS=${usCoastT.toFixed(2)} us (${(usCoastT / usCoastW).toFixed(2)}x) | sampleOut=${planW.valid}`,
    );

    // Real planChordHop WASM budget: < 5.0 us/call; 10x CI cap 50.0 us (AGENTS.md Rule 9)
    expect(usPlanW).toBeLessThan(50);
    // Real stepCoast(0.25s) WASM budget: < 5.0 us/call; 10x CI cap 50.0 us (AGENTS.md Rule 9)
    expect(usCoastW).toBeLessThan(50);
  });

  it('uses fixed-width v128 SIMD with zero relaxed/memory.grow and releases 64 KiB after 1,000 ms idle', () => {
    const dir = dirname(fileURLToPath(import.meta.url));
    const wat = readFileSync(join(dir, 'chord-kernel.wat'), 'utf8');
    const idx = readFileSync(join(dir, 'index.ts'), 'utf8');
    expect((wat.match(/\b(?:v128|f64x2)\./g) ?? []).length).toBeGreaterThan(20);
    expect(wat).not.toMatch(/relaxed_/);
    expect(wat).not.toMatch(/memory\.grow/);
    expect(idx).not.toMatch(/Date\.now\s*\(/);

    const bishop = makePresetSpec('bishop');
    const airTopM = craftAirThicknessM(bishop);
    const fromPos = fromAbsS(1200, bishop.circumferenceM, -100, airTopM + 2_000);
    const toPos = fromAbsS(90_000, bishop.circumferenceM, 300, 420);
    try {
      vi.useFakeTimers();
      resetChordWasmForTests();
      expect(getChordWasmMemoryBytesForTest()).toBe(0);

      const p0 = planChordHop(bishop, fromPos, toPos);
      expect(getChordWasmMemoryBytesForTest()).toBe(65_536);
      expect(hasChordWasmCompiledModuleForTest()).toBe(true);

      vi.advanceTimersByTime(999);
      expect(getChordWasmMemoryBytesForTest()).toBe(65_536);
      vi.advanceTimersByTime(1);
      expect(getChordWasmMemoryBytesForTest()).toBe(0);
      expect(hasChordWasmCompiledModuleForTest()).toBe(true);

      const p1 = planChordHop(bishop, fromPos, toPos);
      expect(p1.flightTimeS).toBeCloseTo(p0.flightTimeS, 12);
      expect(p1.launchVelS).toBeCloseTo(p0.launchVelS, 12);
      expect(getChordWasmMemoryBytesForTest()).toBe(65_536);

      disposeChordWasmInstance();
      expect(getChordWasmMemoryBytesForTest()).toBe(0);
    } finally {
      vi.useRealTimers();
      resetChordWasmForTests();
    }
  });
});
