import { rotatingFrameAcceleration } from '@arcward/core';
import { measureBudget } from '@arcward/perfkit';
import { cylinderPresets, presets, ringSpecFromName } from '@arcward/ringspec';
import { describe, expect, it } from 'vitest';
import {
  axialMicrogravityState,
  CYLINDER_G0_MPS2,
  coriolisAcceleration,
  coriolisAccelerationInto,
  cylinderAngularVelocityRadS,
  cylinderRimSpeedMps,
  effectiveGravityAt,
  isClosedCylinderPhysics,
} from './physics.ts';

describe("O'Neill cylinder interior physics (#2219, design 01 & 36)", () => {
  it('uses the same frame on open rings: end caps do not cause rotation', () => {
    for (const preset of [presets.small, presets.bishop, presets.orbital, presets.great]) {
      const { spec } = ringSpecFromName('amber-hollow', preset);
      expect(isClosedCylinderPhysics(spec)).toBe(false);
      const R = spec.radiusM;
      const omega = spec.spinMps / R;
      expect(cylinderAngularVelocityRadS(spec)).toBe(omega);
      for (const h of [-25, 0, R / 2, 0.9 * R, R]) {
        const core = rotatingFrameAcceleration(R, omega, h, 40, 15);
        const accel = coriolisAcceleration(spec, { vs: 40, vu: 20, vh: 15, altitudeM: h });
        const micro = axialMicrogravityState(spec, h);
        expect(micro.active).toBe(true);
        expect(micro.angularVelocityRadS).toBe(omega);
        expect(micro.coriolisDeflectionHint.couplingRadS).toBe(2 * omega);
        expect(accel.as).toBeCloseTo(core.aS, 10);
        expect(accel.au).toBe(0);
        expect(accel.ah - micro.effectiveGravityMps2).toBeCloseTo(core.aH, 10);
        expect(effectiveGravityAt(spec, h, 40)).toBeCloseTo(-core.aH, 10);
      }
      expect(axialMicrogravityState(spec, R * 0.9).zone).toBe('micro-g');
    }
  });

  it('matches exact analytical centrifugal gravity & spinward weight shift on Island Three and Rama', () => {
    // 1. Classic Island Three (R ~= 3,259.49 m, 1 g)
    const island = ringSpecFromName('island-three', cylinderPresets.islandThree).spec;
    expect(isClosedCylinderPhysics(island)).toBe(true);
    const gIsland = island.gravityG * CYLINDER_G0_MPS2;
    const vRimIsland = Math.sqrt(gIsland * island.radiusM);
    expect(cylinderRimSpeedMps(island)).toBeCloseTo(vRimIsland, 6);
    expect(cylinderAngularVelocityRadS(island)).toBeCloseTo(vRimIsland / island.radiusM, 8);

    // At rest the frame's centrifugal term omega^2 (R - h) falls linearly to the axis:
    // h = 0 -> g_0, h = R/2 -> 0.5 g_0, h = 0.9 R -> 0.1 g_0. On the axis the radius is floored at
    // the 1 m clearance the core frame uses (so 1 / r stays bounded): g_0 / R, not exactly 0.
    expect(effectiveGravityAt(island, 0)).toBeCloseTo(gIsland, 10);
    // Below datum the orbit radius increases, so centrifugal acceleration increases too.
    expect(effectiveGravityAt(island, -25)).toBeCloseTo(gIsland * (1 + 25 / island.radiusM), 10);
    expect(effectiveGravityAt(island, island.radiusM * 0.5)).toBeCloseTo(gIsland * 0.5, 10);
    expect(effectiveGravityAt(island, island.radiusM * 0.9)).toBeCloseTo(gIsland * 0.1, 10);
    const axisG = gIsland / island.radiusM;
    expect(effectiveGravityAt(island, island.radiusM)).toBeCloseTo(axisG, 10);
    expect(effectiveGravityAt(island, island.radiusM * 1.25)).toBeCloseTo(axisG, 10);

    // Exact spinward / anti-spinward weight shift at the floor: (omega R + v_s)^2 / R
    // = g_0 (1 + v_s / v_rim)^2 there.
    const spinward20 = effectiveGravityAt(island, 0, 20);
    const antiSpinward20 = effectiveGravityAt(island, 0, -20);
    expect(spinward20).toBeCloseTo(gIsland * (1 + 20 / vRimIsland) ** 2, 10);
    expect(antiSpinward20).toBeCloseTo(gIsland * (1 - 20 / vRimIsland) ** 2, 10);

    // Higher up the same speed shifts the weight more, because the local spin speed is only
    // omega (R - h): halfway to the axis it is (omega R / 2 + v_s)^2 / (R / 2), which exceeds the
    // old rim-speed formula g_0 (R - h)/R (1 + v_s / v_rim)^2.
    const half = island.radiusM / 2;
    const omegaIsland = cylinderAngularVelocityRadS(island);
    const exactHalf = (omegaIsland * half + 20) ** 2 / half;
    expect(effectiveGravityAt(island, half, 20)).toBeCloseTo(exactHalf, 9);
    expect(effectiveGravityAt(island, half, 20)).toBeGreaterThan(
      gIsland * 0.5 * (1 + 20 / vRimIsland) ** 2,
    );
    expect(spinward20).toBeGreaterThan(gIsland);
    expect(antiSpinward20).toBeLessThan(gIsland);
    // Exact cancellation at v_s = -v_rim -> weightless!
    expect(effectiveGravityAt(island, 0, -vRimIsland)).toBeCloseTo(0, 12);

    // 2. Rama preset (R ~= 7,822.78 m, 0.7 g)
    const rama = ringSpecFromName('rama', cylinderPresets.rama).spec;
    const gRama = rama.gravityG * CYLINDER_G0_MPS2;
    expect(gRama).toBeCloseTo(0.7 * CYLINDER_G0_MPS2, 8);
    expect(effectiveGravityAt(rama, 0)).toBeCloseTo(gRama, 10);
    expect(effectiveGravityAt(rama, rama.radiusM * 0.5)).toBeCloseTo(gRama * 0.5, 10);
    expect(effectiveGravityAt(rama, rama.radiusM)).toBeCloseTo(gRama / rama.radiusM, 10);

    // Analytical sanity check with exact synthetic R = 3,260 m & R = 8,000 m specs
    const exact3260 = { ends: 'caps' as const, radiusM: 3_260, gravityG: 1 };
    const exact8000 = { ends: 'caps' as const, radiusM: 8_000, gravityG: 0.7 };
    expect(cylinderRimSpeedMps(exact3260)).toBeCloseTo(Math.sqrt(CYLINDER_G0_MPS2 * 3_260), 10);
    expect(cylinderAngularVelocityRadS(exact3260)).toBeCloseTo(
      Math.sqrt(CYLINDER_G0_MPS2 / 3_260),
      10,
    );
    expect(effectiveGravityAt(exact8000, 4_000, 0)).toBeCloseTo(0.35 * CYLINDER_G0_MPS2, 10);
  });

  it('computes the exact rotating-frame acceleration, with no scale, and agrees with the core frame', () => {
    const island = ringSpecFromName('island-coriolis', cylinderPresets.islandThree).spec;
    const omega = cylinderAngularVelocityRadS(island);
    const R = island.radiusM;
    expect(omega).toBeGreaterThan(0.05); // ~0.05485 rad/s

    // 1. Rising straight up (vh = +10 m/s) drifts spinward (+s): as = +2 * omega * 10
    const rise = coriolisAcceleration(island, { vs: 0, vu: 0, vh: 10 });
    expect(rise.as).toBeCloseTo(2 * omega * 10, 10);
    expect(rise.au).toBe(0);
    expect(rise.ah).toBe(0);

    // 2. Falling (vh = -10 m/s) drifts anti-spinward (-s)
    const fall = coriolisAcceleration(island, { vs: 0, vu: 0, vh: -10 });
    expect(fall.as).toBeCloseTo(-2 * omega * 10, 10);
    expect(fall.ah).toBe(0);

    // 3. Moving spinward (vs = +25 m/s) feels heavier: ah = -(2 omega vs + vs^2 / r)
    const spinward = coriolisAcceleration(island, { vs: 25, vu: 0, vh: 0 });
    expect(spinward.as).toBe(0);
    expect(spinward.ah).toBeCloseTo(-(2 * omega * 25 + (25 * 25) / R), 10);

    // 4. Anti-spinward (vs = -25 m/s) feels lighter by the Coriolis term, heavier by v^2 / r
    const anti = coriolisAcceleration(island, { vs: -25, vu: 0, vh: 0 });
    expect(anti.ah).toBeCloseTo(2 * omega * 25 - (25 * 25) / R, 10);

    // 5. Pure axial motion (vu = 50 m/s) has zero rotating-frame force
    expect(coriolisAcceleration(island, { vs: 0, vu: 50, vh: 0 })).toEqual({ as: 0, au: 0, ah: 0 });

    // 6. Curvature terms depend on the radius: at half height the same velocity gets twice the
    // v_s v_h / r drift, and the result is unscaled (no comfort factor exists).
    const mixed = coriolisAcceleration(island, { altitudeM: R / 2, vs: 20, vu: 5, vh: 10 });
    expect(mixed.as).toBeCloseTo(2 * omega * 10 + (20 * 10) / (R / 2), 10);
    expect(mixed.ah).toBeCloseTo(-(2 * omega * 20 + (20 * 20) / (R / 2)), 10);

    // 7. Together with the at-rest centrifugal term this is the core's rotating frame, term for term.
    for (const h of [0, R * 0.25, R * 0.8]) {
      const vel = { altitudeM: h, vs: 12, vu: 0, vh: -7 };
      const cor = coriolisAcceleration(island, vel);
      const core = rotatingFrameAcceleration(R, omega, h, vel.vs, vel.vh);
      expect(cor.as).toBeCloseTo(core.aS, 9);
      expect(-effectiveGravityAt(island, h, 0) + cor.ah).toBeCloseTo(core.aH, 9);
    }
  });

  it('tracks axial microgravity zones, local spin speed, and HUD hints smoothly from floor to axis', () => {
    const island = ringSpecFromName('island-microg', cylinderPresets.islandThree).spec;
    const R = island.radiusM;
    const vRim = cylinderRimSpeedMps(island);

    const floor = axialMicrogravityState(island, 0);
    expect(floor.active).toBe(true);
    expect(floor.radialFraction).toBe(1);
    expect(floor.zeroGFactor).toBe(0);
    expect(floor.zone).toBe('surface');
    expect(floor.effectiveGravityG).toBeCloseTo(1, 8);
    expect(floor.localSpinSpeedMps).toBeCloseTo(vRim, 6);
    expect(floor.coriolisDeflectionHint.riseDriftSign).toBe(1);
    expect(floor.coriolisDeflectionHint.intensity).toBe('strong');
    expect(floor.coriolisDeflectionHint.weightShiftAt10Mps).toBeCloseTo(
      (1 + 10 / vRim) ** 2 - 1,
      8,
    );

    const mid = axialMicrogravityState(island, R * 0.5);
    expect(mid.zeroGFactor).toBeCloseTo(0.5, 8);
    expect(mid.zone).toBe('low-g');
    expect(mid.effectiveGravityG).toBeCloseTo(0.5, 8);
    expect(mid.localSpinSpeedMps).toBeCloseTo(vRim * 0.5, 6);

    const high = axialMicrogravityState(island, R * 0.85);
    expect(high.zeroGFactor).toBeCloseTo(0.85, 8);
    expect(high.zone).toBe('micro-g');

    const axis = axialMicrogravityState(island, R);
    expect(axis.zeroGFactor).toBe(1);
    expect(axis.radialFraction).toBe(0);
    expect(axis.zone).toBe('zero-g');
    // The frame floors the radius at one metre to avoid a singularity.
    expect(axis.effectiveGravityMps2).toBeCloseTo(effectiveGravityAt(island, R), 12);
    expect(axis.localSpinSpeedMps).toBeCloseTo(vRim / R, 12);
    expect(mid.coriolisDeflectionHint.weightShiftAt10Mps).toBeCloseTo((1 + 20 / vRim) ** 2 - 1, 10);
    const stopped = { ...island, spinMps: 0, gravityG: 0 };
    expect(axialMicrogravityState(stopped, 0).zone).toBe('zero-g');
    // Stopping removes centrifugal and Coriolis terms, not the curvature of a moving path.
    expect(effectiveGravityAt(stopped, 0, 10)).toBeCloseTo(100 / R, 12);
    expect(coriolisAcceleration(stopped, { vs: 10, vh: 2, vu: 0 }).as).toBeCloseTo(20 / R, 12);

    // Guard non-finite inputs cleanly (never produces NaN).
    const safe = axialMicrogravityState(island, Number.NaN);
    expect(Number.isFinite(safe.zeroGFactor)).toBe(true);
    expect(safe.zeroGFactor).toBe(0);
    const safeCor = coriolisAcceleration(island, {
      vs: Number.NaN,
      vu: Number.POSITIVE_INFINITY,
      vh: Number.NaN,
    });
    expect(safeCor).toEqual({ as: 0, au: 0, ah: 0 });
  });

  it('runs well inside hot-tick CPU budget via measureBudget (< 1 us/eval real, < 10 us CI 10x)', async () => {
    const island = ringSpecFromName('island-bench', cylinderPresets.islandThree).spec;
    const ITERS = 10_000;
    const vel = { vs: 18, vu: 4, vh: 6 };
    let sink = 0;
    const m = await measureBudget(
      () => {
        for (let i = 0; i < ITERS; i++) {
          const h = (i & 1023) * 3;
          sink += effectiveGravityAt(island, h, vel.vs);
          const c = coriolisAcceleration(island, vel);
          sink += c.as + c.ah;
          sink += axialMicrogravityState(island, h).zeroGFactor;
        }
      },
      { rounds: 5, warmups: 1 },
    );
    const usPerEval = (m.normalisedMs * 1000) / ITERS;
    console.log(
      `cylinder-physics combined eval: ${usPerEval.toFixed(4)} us/eval (norm ${m.normalisedMs.toFixed(3)} ms / 10k, runner ${m.runnerFactor.toFixed(2)}, sink=${sink.toFixed(0)})`,
    );
    expect(Number.isFinite(sink)).toBe(true);
    expect(usPerEval).toBeLessThan(10); // real budget < 1 us/eval
  });

  it('guards nullish/array specs, nullish vel/out/options, and float64 overflow on extreme radius/gravity/velocity/tiny spinMps', () => {
    expect(isClosedCylinderPhysics(null)).toBe(false);
    expect(
      isClosedCylinderPhysics([] as unknown as Parameters<typeof isClosedCylinderPhysics>[0]),
    ).toBe(false);

    const island = ringSpecFromName('island-overflow', cylinderPresets.islandThree).spec;

    // Nullish vel / options / out never throw.
    expect(
      coriolisAcceleration(island, null as unknown as { vs: number; vu: number; vh: number }),
    ).toEqual({
      as: 0,
      au: 0,
      ah: 0,
    });
    const scratch = { as: 99, au: 99, ah: 99 };
    coriolisAccelerationInto(island, { vs: 20, vu: 5, vh: 10 }, scratch);
    expect(scratch).toEqual(coriolisAcceleration(island, { vs: 20, vu: 5, vh: 10 }));
    expect(() =>
      coriolisAccelerationInto(island, { vs: 10, vu: 0, vh: 5 }, null as unknown as typeof scratch),
    ).not.toThrow();

    // Extreme radiusM = 1e308 and gravityG = 1e308 must stay finite (never Infinity/NaN).
    const hugeCyl = { ends: 'caps' as const, radiusM: 1e308, gravityG: 1e308 };
    expect(Number.isFinite(cylinderRimSpeedMps(hugeCyl))).toBe(true);
    expect(cylinderRimSpeedMps(hugeCyl)).toBeGreaterThan(0);
    expect(Number.isFinite(cylinderAngularVelocityRadS(hugeCyl))).toBe(true);
    expect(Number.isFinite(effectiveGravityAt(hugeCyl, 0, 1e200))).toBe(true);

    // Huge spinward/vertical speed must not overflow effectiveGravityAt or coriolisAcceleration to Infinity.
    expect(Number.isFinite(effectiveGravityAt(island, 0, 1e200))).toBe(true);
    const extremeCor = coriolisAcceleration(island, { vs: 1e308, vu: 0, vh: 1e308 });
    expect(Number.isFinite(extremeCor.as)).toBe(true);
    expect(Number.isFinite(extremeCor.ah)).toBe(true);

    // Tiny spinMps = 1e-200 must not overflow weightShiftAt10Mps to Infinity.
    const tinySpin = { ends: 'caps' as const, radiusM: 3260, gravityG: 1, spinMps: 1e-200 };
    const micro = axialMicrogravityState(tinySpin, 0);
    expect(Number.isFinite(micro.coriolisDeflectionHint.weightShiftAt10Mps)).toBe(true);
    expect(Number.isFinite(micro.angularVelocityRadS)).toBe(true);
  });
});
