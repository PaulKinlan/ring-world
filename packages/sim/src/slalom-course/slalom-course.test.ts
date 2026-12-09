import { absS, deltaPosS, floorMod, fromAbsS, type RingPos, TILE_BASE_M } from '@arcward/core';
import { measureBudget } from '@arcward/perfkit';
import { describe, expect, it } from 'vitest';
import { generateSlalomCourse, isAbsSInOneillWindow } from './course.ts';
import {
  createSlalomSessionState,
  createSlalomStepOutput,
  resetSlalomSessionState,
  stepSlalomSessionInto,
} from './session.ts';
import {
  SLALOM_CYLINDER_CAP_MARGIN_FRAC,
  SLALOM_CYLINDER_CEILING_FRAC,
  type SlalomSpec,
} from './types.ts';

function assertCleanNumbers(obj: Record<string, unknown>): void {
  for (const [k, v] of Object.entries(obj)) {
    if (typeof v === 'number') {
      expect(Number.isFinite(v), `${k} finite`).toBe(true);
      expect(Object.is(v, -0), `${k} no -0`).toBe(false);
    }
  }
}

function makeOpenSpec(overrides: Partial<SlalomSpec> = {}): SlalomSpec {
  return {
    circumferenceM: 262_144,
    radiusM: 41_721,
    widthM: 24_000,
    seed: 0x51a107n,
    atmosphere: { density: 1.0, tintRGB: [0.4, 0.6, 0.9], haze: 0.2 },
    ...overrides,
  };
}

function canyonHeightSampler(_ts0: number, s: number, u: number): number {
  const sTot = _ts0 * TILE_BASE_M + s;
  // Canyon trough centered near u = 28 * sin(sTot * 0.008) with 120 m canyon rims.
  const centerline = 28 * Math.sin(sTot * 0.008);
  const wallDist = Math.abs(u - centerline);
  return Math.min(140, wallDist * wallDist * 0.04);
}

describe('flycycle canyon slalom & thermal vortex course generator', () => {
  it('generates identical deterministic courses per seed and threads gates smoothly across the s = 0/C ring seam', () => {
    const spec = makeOpenSpec({ circumferenceM: 4_000, radiusM: 636, widthM: 8_000 });
    const startNearSeam = fromAbsS(3_650, spec.circumferenceM, 0, 42);

    const a = generateSlalomCourse(spec, startNearSeam, {
      gateCount: 16,
      gateSpacingM: 180,
      sampleHeightM: canyonHeightSampler,
    });
    const b = generateSlalomCourse(spec, startNearSeam, {
      gateCount: 16,
      gateSpacingM: 180,
      sampleHeightM: canyonHeightSampler,
    });
    expect(a.courseId).toBe(b.courseId);
    expect(a.gates).toEqual(b.gates);

    const diffSeed = generateSlalomCourse({ ...spec, seed: 0x99999n }, startNearSeam, {
      gateCount: 16,
      gateSpacingM: 180,
    });
    expect(diffSeed.courseId).not.toBe(a.courseId);

    // Verify gates wrap cleanly across C=4000 boundary with consecutive arc spacing ~<= 360 m.
    let crossedSeam = false;
    for (let i = 0; i < a.gates.length; i++) {
      const g = a.gates[i];
      expect(g).toBeDefined();
      if (!g) continue;
      expect(g.clearanceAglM).toBeGreaterThanOrEqual(16);
      if (i > 0) {
        const prev = a.gates[i - 1];
        if (!prev) continue;
        const ds = deltaPosS(prev.pos, g.pos, spec.circumferenceM);
        const du = g.pos.u - prev.pos.u;
        expect(Math.hypot(ds, du)).toBeGreaterThan(40);
        expect(Math.hypot(ds, du)).toBeLessThan(380);
        if (absS(g.pos) < absS(prev.pos)) crossedSeam = true;
      }
    }
    expect(crossedSeam).toBe(true);
  });

  it('strictly excludes O-Neill Option B glass window strips for both even (6) and odd (3) bands and enforces cap/ceiling guards', () => {
    for (const bands of [6, 3] as const) {
      const cyl = makeOpenSpec({
        ends: 'caps',
        bands,
        radiusM: 3_200,
        circumferenceM: 20_480,
        widthM: 16_000,
      });
      // Center start on a land strip; run long enough that naive linear travel would cross window boundary.
      const start = fromAbsS(cyl.circumferenceM * 0.08, cyl.circumferenceM, cyl.widthM * 0.42, 40);
      const course = generateSlalomCourse(cyl, start, {
        gateCount: 24,
        gateSpacingM: 260,
        sampleHeightM: canyonHeightSampler,
      });
      expect(course.bandPairs).toBe(3);
      expect(course.gates.length).toBe(24);

      for (const gate of course.gates) {
        const gateAbsS = floorMod(absS(gate.pos), cyl.circumferenceM);
        expect(isAbsSInOneillWindow(gateAbsS, cyl.circumferenceM, course.bandPairs, 0.02)).toBe(
          false,
        );
        expect(Math.abs(gate.pos.u)).toBeLessThanOrEqual(
          cyl.widthM * SLALOM_CYLINDER_CAP_MARGIN_FRAC + 1e-6,
        );
        expect(gate.pos.h).toBeLessThanOrEqual(cyl.radiusM * SLALOM_CYLINDER_CEILING_FRAC + 1e-6);
      }
    }
  });

  it('evaluates swept-segment capture, thermal vortex swirl/updraft, vacuum zeroing, reducedMotion damping, misses, and Rule-9 budget', async () => {
    const spec = makeOpenSpec({ circumferenceM: 4_000, radiusM: 636, widthM: 8_000 });
    const start = fromAbsS(3_650, spec.circumferenceM, 0, 42);
    const course = generateSlalomCourse(spec, start, {
      gateCount: 6,
      gateSpacingM: 160,
      sampleHeightM: canyonHeightSampler,
    });

    const state = createSlalomSessionState();
    const out = createSlalomStepOutput();

    // Swept passage straight through gate 0 & thermal vortex sampling near gate 1 (shear-ring).
    const g0 = course.gates[0];
    const g1 = course.gates[1];
    expect(g0).toBeDefined();
    expect(g1?.kind).toBe('shear-ring');
    if (!g0 || !g1) return;

    const beforeG0: RingPos = fromAbsS(absS(g0.pos) - 25, spec.circumferenceM, g0.pos.u, g0.pos.h);
    const afterG0: RingPos = fromAbsS(absS(g0.pos) + 25, spec.circumferenceM, g0.pos.u, g0.pos.h);
    stepSlalomSessionInto(
      course,
      state,
      {
        pos: afterG0,
        prevPos: beforeG0,
        yawRad: g0.tangentYawRad,
        speedMps: 110,
        airDensity: 1.0,
        dtS: 0.016,
      },
      out,
    );
    expect(out.gateClearedThisStep).toBe(true);
    expect(out.clearedGateIndex).toBe(0);
    expect(out.boostBonusMps).toBe(g0.boostImpulseMps);
    expect(state.comboCount).toBe(1);
    assertCleanNumbers(out as unknown as Record<string, unknown>);

    // Near shear-ring gate 1 inside outer vortex halo (~54 m) yet outside capture radius (33 m):
    // positive updraft & swirl crosswind; vacuum zeroes both; reducedMotion damps swirl.
    const nearG1: RingPos = fromAbsS(
      absS(g1.pos) - 42,
      spec.circumferenceM,
      g1.pos.u + 34,
      g1.pos.h,
    );
    stepSlalomSessionInto(
      course,
      state,
      { pos: nearG1, yawRad: g1.tangentYawRad, speedMps: 75, airDensity: 1.0, dtS: 0.016 },
      out,
    );
    expect(out.gateClearedThisStep).toBe(false);
    expect(out.inThermalVortex).toBe(true);
    expect(out.updraftMps).toBeGreaterThan(0.4);
    const fullCrossMag = Math.hypot(out.crosswindS, out.crosswindU);
    expect(fullCrossMag).toBeGreaterThan(0.2);

    stepSlalomSessionInto(
      course,
      state,
      {
        pos: nearG1,
        yawRad: g1.tangentYawRad,
        speedMps: 75,
        airDensity: 1.0,
        reducedMotion: true,
        dtS: 0.016,
      },
      out,
    );
    expect(Math.hypot(out.crosswindS, out.crosswindU)).toBeCloseTo(fullCrossMag * 0.55, 5);

    stepSlalomSessionInto(
      course,
      state,
      { pos: nearG1, yawRad: g1.tangentYawRad, speedMps: 75, airDensity: 0.005, dtS: 0.016 },
      out,
    );
    expect(out.updraftMps).toBe(0);
    expect(out.crosswindS).toBe(0);
    expect(out.crosswindU).toBe(0);

    // Overshooting far past gate 1 laterally triggers miss and resets combo cleanly.
    const fwdS = Math.cos(g1.tangentYawRad);
    const fwdU = Math.sin(g1.tangentYawRad);
    const missedPos = fromAbsS(
      absS(g1.pos) + fwdS * 170 - fwdU * 90,
      spec.circumferenceM,
      g1.pos.u + fwdU * 170 + fwdS * 90,
      g1.pos.h,
    );
    stepSlalomSessionInto(
      course,
      state,
      { pos: missedPos, yawRad: g1.tangentYawRad, speedMps: 80, airDensity: 1.0, dtS: 0.016 },
      out,
    );
    expect(out.gateMissedThisStep).toBe(true);
    expect(out.missedGateIndex).toBe(1);
    expect(state.comboCount).toBe(0);

    // Complete remaining gates -> courseCompletedThisStep = true.
    resetSlalomSessionState(state);
    for (let idx = 0; idx < course.gates.length; idx++) {
      const gk = course.gates[idx];
      if (!gk) continue;
      stepSlalomSessionInto(
        course,
        state,
        { pos: gk.pos, yawRad: gk.tangentYawRad, speedMps: 90, airDensity: 1.0, dtS: 0.016 },
        out,
      );
      expect(out.gateClearedThisStep).toBe(true);
    }
    expect(out.courseCompletedThisStep).toBe(true);
    expect(state.finished).toBe(true);
    expect(state.score).toBeGreaterThan(700);

    // Rule-9 CPU budget: target < 0.02 ms/step, CI 10x cap = 0.2 ms.
    resetSlalomSessionState(state);
    const probePos = fromAbsS(absS(g1.pos) - 12, spec.circumferenceM, g1.pos.u + 10, g1.pos.h);
    const stepInput = {
      pos: probePos,
      prevPos: probePos,
      yawRad: 0,
      speedMps: 85,
      airDensity: 1.0,
      dtS: 0.016,
    };
    const bench = await measureBudget(
      () => {
        stepSlalomSessionInto(course, state, stepInput, out);
      },
      { rounds: 20, warmups: 5, pauseMs: 1 },
    );
    console.info(
      `[slalom-course] stepSlalomSessionInto normalised=${(bench.normalisedMs * 1e6).toFixed(1)} ns/step (${bench.normalisedMs.toFixed(5)} ms/step, budget 0.02 ms, 10x guard 0.2 ms)`,
    );
    expect(bench.normalisedMs).toBeLessThan(0.2);
  });
});
