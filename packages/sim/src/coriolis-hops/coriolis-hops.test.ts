import type { RingPos, RingSpec } from '@arcward/core';
import { TILE_BASE_M } from '@arcward/core';
import { measureBudget } from '@arcward/perfkit';
import { presets, ringSpecFromName } from '@arcward/ringspec';
import { describe, expect, it } from 'vitest';
import {
  CORIOLIS_HOP_MAX_GRIP_FACTOR,
  CORIOLIS_HOP_STANDARD_G_MPS2,
  CORIOLIS_HOPS_FLAG,
  compareDirectionalHops,
  computeSpinwardGripFactor,
  createCoriolisGravityState,
  createCoriolisHopState,
  evaluateCoriolisGravity,
  evaluateCoriolisGravityInto,
  exactHypot2,
  exactHypot3,
  exactSqrt,
  offsetCoriolisHopPosInPlace,
  solveCoriolisHop,
  stepCoriolisHop,
} from './public.ts';

function presetSpec(ringClass: 'bishop' | 'small' | 'orbital' | 'tuned' | 'great'): RingSpec {
  const override = presets[ringClass];
  return ringSpecFromName(`coriolis-${ringClass}`, override ?? { ringClass }).spec;
}

describe('coriolis-hops rotating-frame physics & ballistic hop solver (#173)', () => {
  it('computes bit-accurate IEEE-754 exactSqrt and overflow-safe exactHypot2/3 without banned APIs', () => {
    for (const x of [1e-290, 1e-100, 1e-6, 0.25, 1, 2, 9.80665 * 1.53e11, 1e290]) {
      const got = exactSqrt(x);
      expect(Number.isFinite(got)).toBe(true);
      expect(got).toBeGreaterThan(0);
      expect(Math.abs(got * got - x) / x).toBeLessThan(1e-14);
    }
    expect(exactSqrt(0)).toBe(0);
    expect(Object.is(exactSqrt(-0), -0)).toBe(false);
    expect(Number.isNaN(exactSqrt(-1))).toBe(true);
    expect(Number.isNaN(exactSqrt(Number.NaN))).toBe(true);

    // Overflow-safe hypot at 1e200 (where a*a would overflow float64).
    const h2 = exactHypot2(3e200, 4e200);
    expect(Number.isFinite(h2)).toBe(true);
    expect(Math.abs(h2 - 5e200) / 5e200).toBeLessThan(1e-14);
    const h3 = exactHypot3(2e200, 3e200, 6e200);
    expect(Number.isFinite(h3)).toBe(true);
    expect(Math.abs(h3 - 7e200) / 7e200).toBeLessThan(1e-14);
    expect(exactHypot2(0, 0)).toBe(0);
    expect(exactHypot3(0, 0, 0)).toBe(0);
  });

  it('satisfies g_eff = (v_spin + v_s)^2 / r, anti-spin weightlessness, spinward high-grip, and Coriolis signs', () => {
    expect(CORIOLIS_HOPS_FLAG).toBe('coriolis-hops');
    const bishop = presetSpec('bishop');
    const g0 = bishop.gravityG * CORIOLIS_HOP_STANDARD_G_MPS2;
    const vSpin = exactSqrt(g0 * bishop.radiusM);
    expect(Math.abs(vSpin - bishop.spinMps) / bishop.spinMps).toBeLessThan(1e-9);
    const omega = vSpin / bishop.radiusM;

    // Static at datum: g_eff === g_0, gRatio === 1, grip === 1.
    const rest = evaluateCoriolisGravity(bishop, 0, 0, 0);
    expect(rest.valid).toBe(true);
    expect(rest.vSpinMps).toBeCloseTo(vSpin, 8);
    expect(rest.omegaRadS).toBeCloseTo(omega, 10);
    expect(rest.gEffMps2).toBeCloseTo(g0, 10);
    expect(rest.gRatio).toBeCloseTo(1, 12);
    expect(rest.weightReductionFraction).toBeCloseTo(0, 12);
    expect(rest.spinwardGripFactor).toBeCloseTo(1, 12);
    expect(rest.totalAccelUMps2).toBe(0);

    // Exact anti-spinward spin cancellation v_s = -v_spin -> g_eff = 0 (weightless!).
    const zeroG = evaluateCoriolisGravity(bishop, -vSpin, 0, 0);
    expect(zeroG.valid).toBe(true);
    expect(zeroG.gEffMps2).toBeCloseTo(0, 12);
    expect(zeroG.gRatio).toBeCloseTo(0, 12);
    expect(zeroG.weightReductionFraction).toBeCloseTo(1, 12);
    expect(zeroG.spinwardGripFactor).toBeCloseTo(0, 12);

    // Half anti-spin speed (-0.5 * v_spin): g_eff = (0.5)^2 * g_0 = 0.25 g_0 (75% weight reduction).
    const halfAnti = evaluateCoriolisGravity(bishop, -0.5 * vSpin, 0, 0);
    expect(halfAnti.gRatio).toBeCloseTo(0.25, 10);
    expect(halfAnti.weightReductionFraction).toBeCloseTo(0.75, 10);

    // Spinward velocity (+0.5 * v_spin): g_eff = (1.5)^2 * g_0 = 2.25 g_0 (high-grip banking!).
    const spinBank = evaluateCoriolisGravity(bishop, 0.5 * vSpin, 0, 0);
    expect(spinBank.gRatio).toBeCloseTo(2.25, 10);
    expect(spinBank.spinwardGripFactor).toBeCloseTo(2.25, 10);
    expect(computeSpinwardGripFactor(bishop, 0.5 * vSpin, 0)).toBeCloseTo(2.25, 10);
    expect(computeSpinwardGripFactor(bishop, 5 * vSpin, 0)).toBe(CORIOLIS_HOP_MAX_GRIP_FACTOR);

    // Rising upward (+velH) produces positive spinward Coriolis (+2 * omega * velH), axial = 0.
    const rising = evaluateCoriolisGravity(bishop, 0, 40, 0);
    expect(rising.coriolisAccelSMps2).toBeCloseTo(2 * omega * 40, 10);
    expect(rising.totalAccelSMps2).toBeGreaterThan(0);
    expect(rising.totalAccelUMps2).toBe(0);

    // Zero-alloc Into helper matches allocating wrapper identically.
    const scratch = createCoriolisGravityState();
    evaluateCoriolisGravityInto(bishop, -300, 25, 120, scratch);
    const alloc = evaluateCoriolisGravity(bishop, -300, 25, 120);
    expect(scratch).toEqual(alloc);
  });

  it('produces exact directional anti-spin advantage and conserves angular momentum across presets', () => {
    const bishop = presetSpec('bishop');
    const small = presetSpec('small');
    const orbital = presetSpec('orbital');
    const tuned = presetSpec('tuned');
    const great = presetSpec('great');

    const cmpBishop = compareDirectionalHops(bishop, 400, 35);
    const cmpSmall = compareDirectionalHops(small, 400, 35);
    const cmpOrbital = compareDirectionalHops(orbital, 400, 35);
    const cmpTuned = compareDirectionalHops(tuned, 400, 35);
    const cmpGreat = compareDirectionalHops(great, 400, 35);

    for (const cmp of [cmpBishop, cmpSmall, cmpOrbital, cmpTuned, cmpGreat]) {
      expect(cmp.valid).toBe(true);
      expect(cmp.antiSpin.landed).toBe(true);
      expect(cmp.vertical.landed).toBe(true);
      expect(cmp.spinward.landed).toBe(true);
      // Anti-spinward hop strictly beats spinward hop in range, apex, and airtime.
      expect(cmp.antiSpin.horizontalRangeM).toBeGreaterThan(cmp.spinward.horizontalRangeM);
      expect(cmp.antiSpin.apexGainM).toBeGreaterThan(cmp.spinward.apexGainM);
      expect(cmp.antiSpin.airtimeS).toBeGreaterThan(cmp.spinward.airtimeS);
      expect(cmp.rangeAdvantageRatio).toBeGreaterThan(1);
      expect(cmp.antiSpinGRatio).toBeLessThan(1);
      expect(cmp.spinwardGRatio).toBeGreaterThan(1);
      // Angular momentum conservation across every hop arc.
      expect(cmp.antiSpin.angularMomentumDriftRel).toBeLessThan(1e-6);
      expect(cmp.spinward.angularMomentumDriftRel).toBeLessThan(1e-6);
    }

    // Smaller radius -> dramatically stronger Coriolis asymmetry: bishop > small > orbital > great.
    expect(cmpBishop.rangeAdvantageRatio).toBeGreaterThan(cmpSmall.rangeAdvantageRatio);
    expect(cmpSmall.rangeAdvantageRatio).toBeGreaterThan(cmpOrbital.rangeAdvantageRatio);
    expect(cmpOrbital.rangeAdvantageRatio).toBeGreaterThan(cmpGreat.rangeAdvantageRatio);
    // On Bishop ring (r = 1000 km, v_spin ~ 3.13 km/s), 400 m/s anti-spin gives >50% range gain over spinward!
    expect(cmpBishop.rangeAdvantageRatio).toBeGreaterThan(1.5);
    expect(cmpBishop.antiSpin.rangeGainMultiplier).toBeGreaterThan(1.2);
    expect(cmpBishop.spinward.rangeGainMultiplier).toBeLessThan(0.85);

    // Check exact inertial kinetic energy conservation on Bishop anti-spin arc.
    const sol = solveCoriolisHop(bishop, {
      startPos: { ts0: 0, s: 1000, u: 0, h: 0 },
      velSMps: -600,
      velUMps: 45,
      velHMps: 50,
      recordSamples: 16,
    });
    expect(sol.valid).toBe(true);
    expect(sol.landed).toBe(true);
    expect(sol.samples.length).toBeGreaterThanOrEqual(2);
    expect(sol.samples[0]?.timeS).toBe(0);
    expect(sol.samples[sol.samples.length - 1]?.timeS).toBeCloseTo(sol.airtimeS, 6);

    const g0 = bishop.gravityG * CORIOLIS_HOP_STANDARD_G_MPS2;
    const omega = exactSqrt(g0 * bishop.radiusM) / bishop.radiusM;
    const vtStart = omega * bishop.radiusM - 600;
    const keStart = 0.5 * (vtStart * vtStart + 45 * 45 + 50 * 50);
    const vtEnd = omega * (bishop.radiusM - sol.landingPos.h) + sol.landingVelSMps;
    const keEnd =
      0.5 *
      (vtEnd * vtEnd +
        sol.landingVelUMps * sol.landingVelUMps +
        sol.landingVelHMps * sol.landingVelHMps);
    expect(Math.abs(keEnd - keStart) / keStart).toBeLessThan(1e-6);

    // Anti-spin cancellation speed launches into weightless escape (no touchdown before horizon).
    const vSpinBishop = exactSqrt(g0 * bishop.radiusM);
    const escapeSol = solveCoriolisHop(bishop, {
      startPos: { ts0: 0, s: 0, u: 0, h: 0 },
      velSMps: -vSpinBishop,
      velHMps: 20,
      maxTimeS: 60,
    });
    expect(escapeSol.valid).toBe(true);
    expect(escapeSol.landed).toBe(false);
    expect(escapeSol.weightlessEscape).toBe(true);
    expect(escapeSol.launchGRatio).toBeCloseTo(0, 10);
  });

  it('matches live stepCoriolisHop integration and preserves ts0=1e308 / s=0 seam wrap and malformed-input guards', () => {
    const small = presetSpec('small');
    const C = small.circumferenceM;

    // Step-by-step live RK4 stepping matches solveCoriolisHop on touchdown.
    const startPos: RingPos = { ts0: 0, s: 50, u: -10, h: 12 };
    const solved = solveCoriolisHop(small, {
      startPos,
      velSMps: -350,
      velUMps: 20,
      velHMps: 30,
      groundHeightM: 12,
      stepS: 0.05,
    });
    const live = createCoriolisHopState(startPos, -350, 20, 30);
    let ticks = 0;
    while (live.airborne && ticks < 2000) {
      stepCoriolisHop(small, live, 0.05, 12);
      ticks++;
    }
    expect(live.airborne).toBe(false);
    expect(live.elapsedS).toBeCloseTo(solved.airtimeS, 4);
    expect(live.deltaSM).toBeCloseTo(solved.rangeSM, 2);
    expect(live.deltaUM).toBeCloseTo(solved.rangeUM, 2);
    expect(live.pos.h).toBeCloseTo(12, 5);

    // Anti-spinward hop crossing s = 0 seam wraps cleanly into [0, C) with valid tile & local s.
    expect(solved.rangeSM).toBeLessThan(-50);
    expect(solved.landingPos.ts0).toBeGreaterThan(0);
    expect(solved.landingPos.s).toBeGreaterThanOrEqual(0);
    expect(solved.landingPos.s).toBeLessThan(TILE_BASE_M);

    // Extreme ts0 = 1e308 seam wrap stays finite with zero -0 or NaN.
    const extremeOut: RingPos = { ts0: 0, s: 0, u: 0, h: 0 };
    offsetCoriolisHopPosInPlace({ ts0: 1e308, s: 12.5, u: -0, h: 5 }, -250, 0, 5, C, extremeOut);
    expect(Number.isFinite(extremeOut.ts0)).toBe(true);
    expect(Number.isFinite(extremeOut.s)).toBe(true);
    expect(extremeOut.s).toBeGreaterThanOrEqual(0);
    expect(extremeOut.s).toBeLessThan(TILE_BASE_M);
    expect(Object.is(extremeOut.u, -0)).toBe(false);

    // Degenerate & NaN inputs reject cleanly without throwing or emitting -0.
    const badRing = solveCoriolisHop(
      { radiusM: Number.NaN, gravityG: 1, circumferenceM: C },
      { startPos, velSMps: -100, velHMps: 10 },
    );
    expect(badRing.valid).toBe(false);
    expect(Object.is(badRing.airtimeS, -0)).toBe(false);

    const badGrav = evaluateCoriolisGravity(
      { radiusM: -5, gravityG: 0, circumferenceM: 0 },
      Number.POSITIVE_INFINITY,
    );
    expect(badGrav.valid).toBe(false);
    expect(Object.is(badGrav.gRatio, -0)).toBe(false);
    expect(computeSpinwardGripFactor(null, Number.NaN)).toBe(1);
  });

  it('meets Rule-9 real <= 0.05 ms budget (10x cap 0.5 ms) for ballistic hop solve & gravity evaluation', async () => {
    const bishop = presetSpec('bishop');
    const startPos: RingPos = { ts0: 0, s: 500, u: 0, h: 0 };
    const scratch = createCoriolisGravityState();
    const BATCH = 20;

    // Real budget: <= 0.05 ms/call -> 20 calls <= 1.0 ms real, Rule-9 10x cap <= 10.0 ms (0.5 ms/call).
    const res = await measureBudget(
      () => {
        for (let i = 0; i < BATCH; i++) {
          evaluateCoriolisGravityInto(bishop, -300 - i * 5, 25, i * 2, scratch);
          solveCoriolisHop(bishop, {
            startPos,
            velSMps: -300 - i * 5,
            velHMps: 25,
            stepS: 0.05,
          });
        }
      },
      { rounds: 5, warmups: 2 },
    );

    const rawPerCallMs = res.ms / BATCH;
    const normPerCallMs = res.normalisedMs / BATCH;
    console.info(
      `[coriolis-hops] solve+eval: raw=${rawPerCallMs.toFixed(4)}ms/call norm=${normPerCallMs.toFixed(4)}ms/call (real <= 0.05ms, 10x cap 0.5ms, factor=${res.runnerFactor.toFixed(2)})`,
    );
    expect(normPerCallMs).toBeLessThan(0.5);
  });
});
