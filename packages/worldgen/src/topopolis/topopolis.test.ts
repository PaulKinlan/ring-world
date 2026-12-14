// Deterministic unit, 500-year longitudinal stability, amphibious physiology state-machine,
// counter-flow advection, fault/policy scenario, and Rule-9 budget tests for
// `packages/worldgen/src/topopolis/` (design 74).
import { measureBudget } from '@arcward/perfkit';
import { describe, expect, it } from 'vitest';
import {
  advanceTopopolisYears,
  applyTopopolisScenario,
  createTopopolisBiosphereState,
  setTopopolisControls,
  stepAmphibiousPhysiologyStep,
  stepTopopolisBiosphere,
  summarizeTopopolisBiosphere,
  TOPOPOLIS_AQUATIC_COOLING_FACTOR,
  TOPOPOLIS_CLADE_IDS,
  TOPOPOLIS_COHORT_SIZE_MAX,
  TOPOPOLIS_DEFAULT_SEGMENTS,
  TOPOPOLIS_MAX_SEGMENTS,
  TOPOPOLIS_MIN_SEGMENTS,
  TOPOPOLIS_SPRINT_STAMINA_MAX_S,
} from './public.ts';

describe('topopolis coupled biosphere, infrastructure & governor engine', () => {
  it('enforces segment bounds [4..16] and bit-exact deterministic replay', () => {
    expect(createTopopolisBiosphereState(101).segmentCount).toBe(TOPOPOLIS_DEFAULT_SEGMENTS);
    expect(createTopopolisBiosphereState(101, 2).segmentCount).toBe(TOPOPOLIS_MIN_SEGMENTS);
    expect(createTopopolisBiosphereState(101, 99).segmentCount).toBe(TOPOPOLIS_MAX_SEGMENTS);

    const a = createTopopolisBiosphereState(4242, 8);
    const b = createTopopolisBiosphereState(4242, 8);
    for (let i = 0; i < 40; i++) {
      stepTopopolisBiosphere(a, 6);
      stepTopopolisBiosphere(b, 6);
    }
    expect(a).toEqual(b);

    const sumA = summarizeTopopolisBiosphere(a);
    const sumB = summarizeTopopolisBiosphere(b);
    expect(sumA).toEqual(sumB);
    expect(sumA.totalThermoelectricMW).toBeGreaterThan(20);
    expect(sumA.totalRadiatorRejectionMW).toBeGreaterThan(20);
  });

  it('advects counter-flowing rivers in alternating directions (+1 on lanes 0/2, -1 on lanes 1/3)', () => {
    const state = createTopopolisBiosphereState(777, 8);
    const seg3 = state.segments[3];
    if (!seg3?.lanes[0] || !seg3.lanes[1]) {
      throw new Error('expected segment 3 lanes');
    }
    seg3.lanes[0].tracerConc = 1.0;
    seg3.lanes[1].tracerConc = 1.0;

    stepTopopolisBiosphere(state, 24);
    expect(state.segments[4]?.lanes[0]?.tracerConc ?? 0).toBeGreaterThan(
      state.segments[2]?.lanes[0]?.tracerConc ?? 1,
    );
    expect(state.segments[2]?.lanes[1]?.tracerConc ?? 0).toBeGreaterThan(
      state.segments[4]?.lanes[1]?.tracerConc ?? 1,
    );
  });

  it('drives amphibious riparian thermal overheat -> torpedo-swim (~8x cooling) -> float-recover -> bank-vault cycle', () => {
    const state = createTopopolisBiosphereState(5150, 4);
    const seg0 = state.segments[0];
    if (!seg0) throw new Error('expected segment 0');
    const co = seg0.amphibious;
    co.isAquatic = false;
    co.gait = 'quadruped-lope';
    co.thermalLoad = 0.25;
    co.staminaS = TOPOPOLIS_SPRINT_STAMINA_MAX_S;

    // Sprint on land until furred thermal load hits overheat threshold.
    const seen = new Set<string>();
    for (let i = 0; i < 20; i++) {
      stepAmphibiousPhysiologyStep(
        co,
        { sprinting: true, moving: true, ambientTempC: 24, waterTempC: 14, waterFlowMS: 1.8 },
        30,
      );
      seen.add(co.gait);
      if (co.isAquatic) break;
    }
    const readGait = (): string => co.gait;
    expect(seen.has('quadruped-lope')).toBe(true);
    expect(co.isAquatic).toBe(true);
    expect(readGait()).toBe('torpedo-swim');
    expect(co.aquaticCoolingRate / 0.00045).toBeGreaterThanOrEqual(
      TOPOPOLIS_AQUATIC_COOLING_FACTOR * 0.95,
    );

    // Cool in water through float-recover and exit via bank-vault.
    let sawFloat = false;
    let sawVault = false;
    for (let i = 0; i < 30; i++) {
      stepAmphibiousPhysiologyStep(
        co,
        { sprinting: false, moving: false, ambientTempC: 20, waterTempC: 14, waterFlowMS: 1.8 },
        30,
      );
      const g = readGait();
      if (g === 'float-recover') sawFloat = true;
      if (g === 'bank-vault') {
        sawVault = true;
        break;
      }
    }
    expect(sawFloat).toBe(true);
    expect(sawVault).toBe(true);
  });

  it('responds distinctly to all 7 live fault/policy scenarios & manual controls', () => {
    const runScenario = (scenario: Parameters<typeof applyTopopolisScenario>[1], steps = 60) => {
      const s = createTopopolisBiosphereState(9001, 8);
      applyTopopolisScenario(s, scenario);
      for (let i = 0; i < steps; i++) stepTopopolisBiosphere(s, 24);
      return summarizeTopopolisBiosphere(s);
    };

    const nom = runScenario('nominal');
    const imp = runScenario('impeller-outage');
    const lamp = runScenario('lamp-failure');
    const rad = runScenario('radiator-fouling');
    const relax = runScenario('policy-relaxation', 240);
    const nomLong = runScenario('nominal', 240);
    const reloc = runScenario('relocation-surge');
    const metal = runScenario('metallurgy-leak', 240);

    expect(imp.meanFlowSpeedMS).toBeLessThan(nom.meanFlowSpeedMS * 0.55);
    expect(imp.meanDissolvedOxygen).toBeLessThan(nom.meanDissolvedOxygen);
    expect(lamp.meanTempC).toBeLessThan(nom.meanTempC - 2);
    expect(rad.meanTempC).toBeGreaterThan(nom.meanTempC + 4);
    expect(relax.meanToolUseAptitude).toBeGreaterThan(nomLong.meanToolUseAptitude);
    expect(metal.preSteamTechIndex).toBeGreaterThan(nomLong.preSteamTechIndex);
    expect(reloc.relocationEvents).toBeGreaterThan(nom.relocationEvents);

    const custom = createTopopolisBiosphereState(9001, 8);
    setTopopolisControls(custom, { impellerPowerScale: 1.4, governorStrictness: 0.9 });
    expect(custom.controls.impellerPowerScale).toBe(1.4);
    expect(custom.controls.governorStrictness).toBe(0.9);
  });

  it('remains finite, bounded (cohort size <= 4), and closed-loop stable over 500 years', () => {
    const state = createTopopolisBiosphereState(2026, 8);
    advanceTopopolisYears(state, 500, 24);
    const summary = summarizeTopopolisBiosphere(state);

    expect(summary.simYears).toBeCloseTo(500, 2);
    expect(Number.isFinite(summary.meanTempC)).toBe(true);
    expect(Number.isFinite(summary.meanDissolvedOxygen)).toBe(true);
    expect(summary.meanDissolvedOxygen).toBeGreaterThan(0.1);
    expect(summary.meanDissolvedOxygen).toBeLessThanOrEqual(1);
    expect(summary.meanCohortSize).toBeGreaterThan(1);
    expect(summary.meanCohortSize).toBeLessThanOrEqual(TOPOPOLIS_COHORT_SIZE_MAX);
    expect(summary.totalCatamarans).toBeGreaterThan(5);
    expect(summary.totalPaddleBarges).toBeGreaterThan(2);

    for (const seg of state.segments) {
      expect(seg.amphibious.meanCohortSize).toBeLessThanOrEqual(TOPOPOLIS_COHORT_SIZE_MAX);
      for (const clade of TOPOPOLIS_CLADE_IDS) {
        const v = seg.clades[clade];
        expect(Number.isFinite(v)).toBe(true);
        expect(v).toBeGreaterThan(0.01);
        expect(v).toBeLessThan(2.0);
      }
    }
  });

  it('meets < 0.5 ms per macro step CPU budget via @arcward/perfkit measureBudget', async () => {
    const state = createTopopolisBiosphereState(12345, 16);
    const budget = await measureBudget(
      () => {
        for (let i = 0; i < 100; i++) {
          stepTopopolisBiosphere(state, 6);
        }
      },
      { rounds: 5, warmups: 2 },
    );
    const perStepNormalisedMs = budget.normalisedMs / 100;
    console.info(
      `[topopolis-biosphere] stepTopopolisBiosphere(16 segs)=${perStepNormalisedMs.toFixed(4)} ms/step (raw=${(budget.ms / 100).toFixed(4)} ms, factor=${budget.runnerFactor.toFixed(2)}, budget 0.5 ms)`,
    );
    expect(perStepNormalisedMs).toBeLessThan(0.5);
  });
});
