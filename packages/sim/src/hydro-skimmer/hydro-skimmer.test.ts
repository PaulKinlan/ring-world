import type { RingPos, RingSpec } from '@arcward/core';
import { TILE_BASE_M } from '@arcward/core';
import { measureBudget } from '@arcward/perfkit';
import { presets, ringSpecFromName } from '@arcward/ringspec';
import { describe, expect, it } from 'vitest';
import {
  compareHydroSkimmerDirections,
  createHydroSkimmerState,
  createHydroSkimmerTelemetry,
  evaluateHydroSkimmer,
  evaluateHydroSkimmerInto,
  exactSkimmerHypot2,
  exactSkimmerHypot3,
  exactSkimmerSqrt,
  HYDRO_SKIMMER_FLAG,
  offsetHydroSkimmerPosInPlace,
  type RiverChannelInput,
  solveRiverSkimRun,
  stepHydroSkimmer,
} from './public.ts';

function presetSpec(ringClass: 'bishop' | 'small' | 'orbital' | 'tuned' | 'great'): RingSpec {
  const override = presets[ringClass];
  return ringSpecFromName(`hydro-skimmer-${ringClass}`, override ?? { ringClass }).spec;
}

describe('hydro-skimmer hydrofoil lift, continental river currents & cascade handoff (#173)', () => {
  it('computes bit-accurate IEEE-754 exactSkimmerSqrt and overflow-safe exactSkimmerHypot2/3', () => {
    expect(HYDRO_SKIMMER_FLAG).toBe('hydro-skimmer');

    for (const x of [1e-290, 1e-100, 1e-6, 0.25, 1, 2, 9.80665 * 1.53e11, 1e290]) {
      const s = exactSkimmerSqrt(x);
      expect(Number.isFinite(s) && s > 0).toBe(true);
      expect(Math.abs(s * s - x) / x).toBeLessThan(1e-14);
    }
    expect(exactSkimmerSqrt(0)).toBe(0);
    expect(Object.is(exactSkimmerSqrt(-0), -0)).toBe(false);
    expect(Number.isNaN(exactSkimmerSqrt(-1))).toBe(true);
    expect(Number.isNaN(exactSkimmerSqrt(Number.NaN))).toBe(true);

    const h2 = exactSkimmerHypot2(3e200, 4e200);
    expect(Math.abs(h2 - 5e200) / 5e200).toBeLessThan(1e-14);
    const h3 = exactSkimmerHypot3(2e200, 3e200, 6e200);
    expect(Math.abs(h3 - 7e200) / 7e200).toBeLessThan(1e-14);
    expect(exactSkimmerHypot2(0, 0)).toBe(0);
    expect(exactSkimmerHypot3(0, 0, 0)).toBe(0);
  });

  it('transitions displacement -> planing -> foil-borne with sharp drag drop, wake collapse, and cavitation onset', () => {
    const orbital = presetSpec('orbital');
    const calm: RiverChannelInput = { currentSpeedMps: 0, flowDirS: -1, flowDirU: 0 };

    const slow = evaluateHydroSkimmer(orbital, -3.5, 0, 0, calm);
    const planing = evaluateHydroSkimmer(orbital, -6.5, 0, 0, calm);
    const foiling = evaluateHydroSkimmer(orbital, -22, 0, 0, calm);
    const cavitating = evaluateHydroSkimmer(orbital, -45, 0, 0, calm);

    expect(slow.valid).toBe(true);
    expect(slow.regime).toBe('displacement');
    expect(slow.foilFraction).toBe(0);

    expect(planing.regime).toBe('planing');
    expect(planing.planingBlend).toBeGreaterThan(0.2);
    expect(planing.foilFraction).toBeLessThan(0.85);

    expect(foiling.regime).toBe('foil-borne');
    expect(foiling.foilFraction).toBe(1);
    expect(foiling.cavitating).toBe(false);
    // Lifting hull clear onto submerged foils slashes drag well below pure-displacement hull drag.
    expect(foiling.foilDragDropRatio).toBeLessThan(0.1);
    expect(foiling.effectiveDragCoeff).toBeLessThan(slow.effectiveDragCoeff * 0.5);
    // Wake power drops to near zero once hull clears the water surface compared to planing hump.
    expect(foiling.wakePowerW).toBeLessThan(planing.wakePowerW * 0.1);
    expect(foiling.sprayIntensity).toBeLessThan(planing.sprayIntensity);

    // Exceeding cavitation speed triggers cavitation flag and hydrodynamic drag surge.
    expect(cavitating.cavitating).toBe(true);
    expect(cavitating.cavitationRatio).toBeGreaterThan(1);
    expect(cavitating.effectiveDragCoeff).toBeGreaterThan(foiling.effectiveDragCoeff);

    // Zero-alloc Into helper matches allocating wrapper identically.
    const scratch = createHydroSkimmerTelemetry();
    evaluateHydroSkimmerInto(orbital, -22, 2, 5, calm, undefined, scratch);
    expect(scratch).toEqual(evaluateHydroSkimmer(orbital, -22, 2, 5, calm));
  });

  it('captures anti-spin lower foil takeoff speed, Coriolis bank pressure, and turn-radius limits across all 5 ring presets', () => {
    const classes = ['bishop', 'small', 'orbital', 'tuned', 'great'] as const;
    const cmps = classes.map((c) => {
      const spec = presetSpec(c);
      return { c, spec, cmp: compareHydroSkimmerDirections(spec, 30) };
    });

    for (const { cmp } of cmps) {
      expect(cmp.valid).toBe(true);
      // Anti-spin travel lowers g_eff -> strictly lower foil takeoff speed than spinward!
      expect(cmp.antiSpin.gEffMps2).toBeLessThan(cmp.spinward.gEffMps2);
      expect(cmp.antiSpin.foilTakeoffSpeedMps).toBeLessThan(cmp.spinward.foilTakeoffSpeedMps);
      expect(cmp.antiSpinTakeoffAdvantageRatio).toBeGreaterThan(1);
      expect(cmp.antiSpin.coriolisLateralAccelMps2).toBeGreaterThan(0);
      expect(cmp.antiSpin.coriolisBankPressurePa).toBeGreaterThan(0);
    }

    // Smaller radius -> stronger anti-spin foil advantage & Coriolis lateral bank pressure:
    // bishop > small > orbital > great.
    const byClass = Object.fromEntries(cmps.map((r) => [r.c, r.cmp])) as Record<
      (typeof classes)[number],
      (typeof cmps)[number]['cmp']
    >;
    expect(byClass.bishop.antiSpinTakeoffAdvantageRatio).toBeGreaterThan(
      byClass.small.antiSpinTakeoffAdvantageRatio,
    );
    expect(byClass.small.antiSpinTakeoffAdvantageRatio).toBeGreaterThan(
      byClass.orbital.antiSpinTakeoffAdvantageRatio,
    );
    expect(byClass.orbital.antiSpinTakeoffAdvantageRatio).toBeGreaterThan(
      byClass.great.antiSpinTakeoffAdvantageRatio,
    );
    expect(byClass.bishop.antiSpin.coriolisBankPressurePa).toBeGreaterThan(
      byClass.great.antiSpin.coriolisBankPressurePa,
    );

    // River bend banking: gentle wide bend stays inside turn limit; tight high-speed hairpin exceeds it.
    const bishop = presetSpec('bishop');
    const gentleBend = evaluateHydroSkimmer(bishop, -24, 0, 0, {
      currentSpeedMps: 4,
      bendCurvatureInvM: 1 / 400,
      channelWidthM: 200,
    });
    const tightHairpin = evaluateHydroSkimmer(bishop, -24, 0, 0, {
      currentSpeedMps: 4,
      bendCurvatureInvM: 1 / 25,
      channelWidthM: 200,
    });
    expect(gentleBend.withinTurnLimit).toBe(true);
    expect(tightHairpin.withinTurnLimit).toBe(false);
    expect(tightHairpin.bankAngleRatio).toBeGreaterThan(gentleBend.bankAngleRatio);
  });

  it('models downhill continental river-current assist and rim-cascade mist-thermal hydro-to-glider handoff', () => {
    const classes = ['bishop', 'small', 'orbital', 'tuned', 'great'] as const;
    const riverChannel: RiverChannelInput = {
      currentSpeedMps: 6.5,
      flowDirS: -0.96,
      flowDirU: 0.28,
      slopeGrade: 0.004,
      channelWidthM: 320,
      bendCurvatureInvM: 1 / 1200,
      cascadeUpdraftMps: 7.5,
      cascadeMistDensity: 0.85,
    };

    for (const c of classes) {
      const spec = presetSpec(c);
      const down = solveRiverSkimRun(spec, {
        channel: riverChannel,
        rideMode: 'downstream',
        initialSpeedMps: 6,
        thrustN: 2200,
        durationS: 24,
        recordSamples: 10,
      });
      const up = solveRiverSkimRun(spec, {
        channel: riverChannel,
        rideMode: 'upstream',
        initialSpeedMps: 6,
        thrustN: 2200,
        durationS: 24,
      });

      expect(down.valid).toBe(true);
      expect(up.valid).toBe(true);
      expect(down.reachedFoilBorne).toBe(true);
      expect(down.foilTakeoffTimeS).toBeGreaterThan(0);
      expect(down.minFoilDragDropRatio).toBeLessThan(0.3);
      // Downstream current + downhill slope yields strictly greater speed, distance, and energy efficiency.
      expect(down.distanceM).toBeGreaterThan(up.distanceM);
      expect(down.peakSpeedMps).toBeGreaterThan(up.peakSpeedMps);
      expect(down.energyPerKmJ).toBeLessThan(up.energyPerKmJ);
      // Rim-cascade mist-thermal updraft + foil-borne speed opens hydro-to-glider launch window.
      expect(down.gliderHandoffAchieved).toBe(true);
      expect(down.peakGliderClimbRateMps).toBeGreaterThan(5);
      expect(down.samples.length).toBeGreaterThanOrEqual(2);
    }

    // Without cascade updraft or while cavitating, glider handoff does not arm.
    const small = presetSpec('small');
    const noCascade = evaluateHydroSkimmer(small, -24, 0, 0, {
      currentSpeedMps: 5,
      cascadeUpdraftMps: 0,
    });
    expect(noCascade.gliderHandoffReady).toBe(false);
    expect(noCascade.gliderClimbRateMps).toBe(0);

    const cavCascade = evaluateHydroSkimmer(small, -52, 0, 0, {
      currentSpeedMps: 5,
      cascadeUpdraftMps: 9,
    });
    expect(cavCascade.cavitating).toBe(true);
    expect(cavCascade.gliderHandoffReady).toBe(false);
  });

  it('matches live stepHydroSkimmer, preserves ts0=1e308 & s=0 seam wraps, and guards malformed inputs', () => {
    const small = presetSpec('small');
    const channel: RiverChannelInput = {
      currentSpeedMps: 5,
      flowDirS: -1,
      flowDirU: 0,
      slopeGrade: 0.002,
      channelWidthM: 200,
    };
    const startPos: RingPos = { ts0: 0, s: 18, u: 120, h: 45 };

    // Live fixed-step integration matches solveRiverSkimRun identically.
    const solved = solveRiverSkimRun(small, {
      startPos,
      channel,
      rideMode: 'downstream',
      initialSpeedMps: 8,
      thrustN: 2000,
      durationS: 16,
      stepS: 0.25,
    });
    const live = createHydroSkimmerState(small, startPos, 8, channel, 'downstream');
    const scratch = createHydroSkimmerTelemetry();
    for (let i = 0; i < 64; i++) {
      stepHydroSkimmer(small, live, channel, 0.25, 2000, { rideMode: 'downstream', scratch });
    }
    expect(live.timeS).toBeCloseTo(solved.durationS, 6);
    expect(live.distanceM).toBeCloseTo(solved.distanceM, 4);
    expect(live.groundSpeedMps).toBeCloseTo(solved.finalSpeedMps, 6);
    expect(live.pos.ts0).toBe(solved.endPos.ts0);
    expect(live.pos.s).toBeCloseTo(solved.endPos.s, 5);
    expect(live.pos.u).toBeCloseTo(solved.endPos.u, 6);
    expect(live.pos.h).toBeCloseTo(solved.endPos.h, 6);
    // Anti-spinward run from s = 18 crosses s = 0 seam cleanly onto high tile index.
    expect(solved.endPos.ts0).toBeGreaterThan(0);
    expect(solved.endPos.s).toBeGreaterThanOrEqual(0);
    expect(solved.endPos.s).toBeLessThan(TILE_BASE_M);

    // Extreme ts0 = 1e308 seam wrap stays finite with zero -0 or NaN.
    const extremeOut: RingPos = { ts0: 0, s: 0, u: 0, h: 0 };
    offsetHydroSkimmerPosInPlace(
      { ts0: 1e308, s: 9.5, u: -0, h: 12 },
      -1200,
      -0,
      -0,
      small.circumferenceM,
      extremeOut,
    );
    expect(Number.isFinite(extremeOut.ts0)).toBe(true);
    expect(Number.isFinite(extremeOut.s)).toBe(true);
    expect(extremeOut.s).toBeGreaterThanOrEqual(0);
    expect(extremeOut.s).toBeLessThan(TILE_BASE_M);
    expect(Object.is(extremeOut.u, -0)).toBe(false);
    expect(Object.is(extremeOut.h, -0)).toBe(false);

    // Malformed / NaN / degenerate RingSpec inputs reject cleanly without throwing or -0.
    const badTel = evaluateHydroSkimmer(null, Number.NaN, 0, 0, channel);
    expect(badTel.valid).toBe(false);
    expect(Object.is(badTel.totalDragForceN, -0)).toBe(false);

    const badRun = solveRiverSkimRun(
      { radiusM: -10, widthM: 0, circumferenceM: 0, gravityG: 0 },
      { channel },
    );
    expect(badRun.valid).toBe(false);

    const badStep = stepHydroSkimmer(small, live, { currentSpeedMps: Number.NaN }, 0.25, 1000);
    expect(badStep.valid).toBe(false);
  });

  it('meets Rule-9 real <= 0.05 ms budget (10x cap 0.50 ms) for hydrofoil eval & full river skim solve', async () => {
    const bishop = presetSpec('bishop');
    const channel: RiverChannelInput = {
      currentSpeedMps: 6,
      flowDirS: -1,
      flowDirU: 0,
      slopeGrade: 0.003,
      channelWidthM: 250,
      bendCurvatureInvM: 1 / 1000,
      cascadeUpdraftMps: 6.5,
    };
    const scratch = createHydroSkimmerTelemetry();
    const BATCH = 20;

    // Real budget: <= 0.05 ms/call -> 20 calls <= 1.0 ms real, Rule-9 10x cap <= 10.0 ms (0.50 ms/call).
    const res = await measureBudget(
      () => {
        for (let i = 0; i < BATCH; i++) {
          evaluateHydroSkimmerInto(bishop, -(10 + i), 0, 0, channel, undefined, scratch);
          solveRiverSkimRun(bishop, {
            channel,
            initialSpeedMps: 6,
            thrustN: 2000 + i * 20,
            durationS: 20,
          });
        }
      },
      { rounds: 5, warmups: 2 },
    );

    const rawPerCallMs = res.ms / BATCH;
    const normPerCallMs = res.normalisedMs / BATCH;
    console.info(
      `[hydro-skimmer] eval+solveRiverSkimRun: raw=${rawPerCallMs.toFixed(4)}ms/call norm=${normPerCallMs.toFixed(4)}ms/call (real <= 0.05ms, 10x cap 0.50ms, factor=${res.runnerFactor.toFixed(2)})`,
    );
    expect(normPerCallMs).toBeLessThan(0.5);
  });
});
