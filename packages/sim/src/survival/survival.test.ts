import { emptyInputState, INPUT_BUTTONS, TILE_BASE_M } from '@arcward/core';
import { lightAt } from '@arcward/light';
import { measureBudget } from '@arcward/perfkit';
import { presets, ringSpecFromName } from '@arcward/ringspec';
import { describe, expect, it } from 'vitest';
import { stepWorld } from '../core/sim.ts';
import { createWorld, setMode, setRing, teleport } from '../core/world.ts';
import { setCraftTier } from '../craft/state.ts';
import { system as playerSystem, setPlayerGround } from '../player/system.ts';
import { setWorldWater } from '../water/state.ts';
import { system as waterSystem } from '../water/system.ts';
import {
  BUDGET_SURVIVAL_TICK_MS,
  computeAlertLevel,
  consumeNativeFood,
  createSurvivalState,
  DEFAULT_SURVIVAL_TUNING,
  drinkFreshwater,
  getSurvivalState,
  respawnAtShelter,
  restAtShelter,
  SIM_SURVIVAL_FLAG,
  setSurvivalEnabled,
  setSurvivalEnvironment,
  setSurvivalShelterPos,
  stepSurvivalState,
  survivalEnabled,
  system as survivalSystem,
} from './index.ts';

function makeRing() {
  const small = presets.small;
  if (!small) throw new Error('Missing small ring preset');
  return ringSpecFromName('survival-ring', { ...small, gravityG: 1 }).spec;
}

describe('sim/survival (#1329)', () => {
  it('stays strictly dormant unless ?flags=survival or setSurvivalEnabled(true) is set', () => {
    const spec = makeRing();
    const exploreWorld = createWorld();
    setRing(exploreWorld, spec, { ts0: 10, s: 0, u: 0, h: 10 }, [0, 0]);
    expect(survivalEnabled(exploreWorld)).toBe(false);

    // Tick heavily in Explore mode: survival remains inactive and untouched.
    for (let i = 0; i < 600; i++) {
      survivalSystem.tick(exploreWorld, 1);
    }
    const inactive = getSurvivalState(exploreWorld);
    expect(inactive.active).toBe(false);
    expect(inactive.hydration).toBe(100);
    expect(inactive.nutrition).toBe(100);
    expect(inactive.health).toBe(100);

    // Explicit flag or programmatic toggle activates survival cleanly.
    const survivalWorld = createWorld([SIM_SURVIVAL_FLAG]);
    setRing(survivalWorld, spec, { ts0: 10, s: 0, u: 0, h: 10 }, [0, 0]);
    expect(survivalEnabled(survivalWorld)).toBe(true);
    survivalSystem.tick(survivalWorld, 60);
    expect(getSurvivalState(survivalWorld).active).toBe(true);
    expect(getSurvivalState(survivalWorld).hydration).toBeLessThan(100);

    setSurvivalEnabled(exploreWorld, true);
    survivalSystem.tick(exploreWorld, 10);
    expect(getSurvivalState(exploreWorld).active).toBe(true);
  });

  it('paces needs calmly (~1 meal + ~3.5 drinks per ring day) and supports drinking, eating, and shelter warmth', () => {
    const state = createSurvivalState(true);
    // Simulate 6 in-game hours (21,600 s) in temperate full sun with mild 60 s steps.
    for (let i = 0; i < 360; i++) {
      stepSurvivalState(
        state,
        {
          altitudeM: 10,
          exerting: false,
          inWater: false,
          inFreshwater: false,
          sheltered: false,
          pressurized: false,
          airDensity: 1,
          sunVisible: 1,
          biomeHeatC: 0,
          precipCooling: 0,
          windMps: 2,
          stalledPlate: false,
          breachProximity: 0,
          landingSpeedMps: 0,
          fallDampingFactor: 1,
          crouchDrink: false,
        },
        60,
        DEFAULT_SURVIVAL_TUNING,
      );
    }
    // After 6 h (25% of ring day), nutrition lost ~25% and hydration lost ~87.5% -> gentle expedition pace.
    expect(state.nutrition).toBeCloseTo(75, 0);
    expect(state.hydration).toBeCloseTo(12.5, 0);
    expect(state.health).toBe(100);
    expect(state.hazards.dehydrated).toBe(true);

    // Freshwater drink and native meal actions replenish stats cleanly on a live World.
    const spec = makeRing();
    const world = createWorld([SIM_SURVIVAL_FLAG]);
    setRing(world, spec, { ts0: 10, s: 0, u: 0, h: 5 }, [0, 0]);
    setWorldWater(world, {
      waterAt: () => ({
        kind: 'river',
        surfaceM: 4,
        depthM: 2,
        flowS: 0.4,
        flowU: 0,
      }),
    });
    const wState = getSurvivalState(world);
    wState.hydration = 20;
    wState.nutrition = 40;
    wState.warmth = 30;
    expect(drinkFreshwater(world, 30)).toBe(true);
    expect(consumeNativeFood(world, 35, 5)).toBe(true);
    expect(wState.hydration).toBe(55);
    expect(wState.nutrition).toBe(75);

    // Registering a shelter warms and recovers shelter bonus.
    setSurvivalShelterPos(world, { ts0: 10, s: 0, u: 0, h: 5 }, 20);
    expect(restAtShelter(world)).toBe(true);
    expect(wState.sheltered).toBe(true);
    expect(wState.warmth).toBeGreaterThan(30);
  });

  it('models shadow-square chill, elevation lapse, thin-air hypoxia, breach attenuation, and ship pressurization', () => {
    const spec = makeRing();
    const world = createWorld([SIM_SURVIVAL_FLAG]);
    setRing(world, spec, { ts0: 10, s: 0, u: 0, h: 12_000 }, [0, 0]);
    setSurvivalEnvironment(world, {
      sunVisible: 0,
      stalledPlate: true,
      biomeHeatC: -4,
      windMps: 10,
      precipCooling: 0.8,
      breachProximity: 0,
    });

    // Expose unpressurized player at 12 km night altitude -> both chilled and hypoxic.
    for (let i = 0; i < 15; i++) {
      survivalSystem.tick(world, 1);
    }
    const exposed = getSurvivalState(world);
    expect(exposed.ambientTempC).toBeLessThan(-40);
    expect(exposed.warmth).toBeLessThan(80);
    expect(exposed.airDensity).toBeLessThan(DEFAULT_SURVIVAL_TUNING.hypoxiaDensityThreshold);
    expect(exposed.air).toBeLessThan(60);
    expect(exposed.hazards.chilled).toBe(true);
    expect(exposed.hazards.hypoxia).toBe(true);

    // Boarding pressurized Personal Ship stops hypoxia immediately and recovers cabin air.
    setCraftTier(world, 'ship');
    const airBeforeCabin = exposed.air;
    survivalSystem.tick(world, 2);
    expect(exposed.pressurized).toBe(true);
    expect(exposed.air).toBeGreaterThan(airBeforeCabin);
    expect(exposed.hazards.hypoxia).toBe(false);
  });

  it('damps fall impacts by craft tier and supports non-destructive shelter respawn (S3a)', () => {
    const unarmoured = createSurvivalState(true);
    stepSurvivalState(
      unarmoured,
      {
        altitudeM: 0,
        exerting: false,
        inWater: false,
        inFreshwater: false,
        sheltered: false,
        pressurized: false,
        airDensity: 1,
        sunVisible: 1,
        biomeHeatC: 0,
        precipCooling: 0,
        windMps: 0,
        stalledPlate: false,
        breachProximity: 0,
        landingSpeedMps: 20,
        fallDampingFactor: 1,
        crouchDrink: false,
      },
      1 / 60,
      DEFAULT_SURVIVAL_TUNING,
    );
    expect(unarmoured.hazards.fallImpact).toBe(true);
    expect(unarmoured.lastFallDamage).toBeCloseTo(
      (20 - DEFAULT_SURVIVAL_TUNING.safeFallSpeedMps) * DEFAULT_SURVIVAL_TUNING.fallDamagePerMps,
      4,
    );
    expect(unarmoured.health).toBeLessThan(100);

    // Lethal drop triggers needsRespawn and respawnAtShelter restores cleanly to last shelter.
    const spec = makeRing();
    const world = createWorld([SIM_SURVIVAL_FLAG]);
    const shelterPos = { ts0: 5, s: 12, u: -4, h: 30 };
    setRing(world, spec, { ts0: 25, s: 0, u: 0, h: 30 }, [0, 0]);
    setSurvivalShelterPos(world, shelterPos, 18);
    const s = getSurvivalState(world);
    s.health = 0;
    s.needsRespawn = true;
    s.hazards.incapacitated = true;

    expect(respawnAtShelter(world)).toBe(true);
    expect(s.needsRespawn).toBe(false);
    expect(s.respawnCount).toBe(1);
    expect(s.health).toBe(DEFAULT_SURVIVAL_TUNING.respawnHealth);
    expect(world.view.pos.ts0).toBe(shelterPos.ts0);
    expect(world.view.pos.s).toBeCloseTo(shelterPos.s, 4);

    // Verify crouch inside freshwater drinks automatically on live World tick.
    const freshWorld = createWorld([SIM_SURVIVAL_FLAG]);
    setRing(freshWorld, spec, { ts0: 0, s: 1, u: 0, h: 1 }, [0, 0]);
    setWorldWater(freshWorld, {
      waterAt: () => ({
        kind: 'lake',
        surfaceM: 2,
        depthM: 1.5,
        flowS: 0,
        flowU: 0,
      }),
    });
    const fw = getSurvivalState(freshWorld);
    fw.hydration = 50;
    const drinkInput = emptyInputState();
    drinkInput.buttons = INPUT_BUTTONS.crouch;
    teleport(freshWorld, { ts0: 0, s: 1, u: 0, h: 2.5 }, [0, 0]);
    stepWorld(freshWorld, [waterSystem, survivalSystem], drinkInput, { x: 0, y: 0 }, 1);
    expect(fw.hydration).toBeGreaterThan(50);
  });

  it('guards non-finite inputs and meets the <= 0.2 ms/tick budget via measureBudget', async () => {
    const state = createSurvivalState(true);
    stepSurvivalState(
      state,
      {
        altitudeM: Number.NaN,
        exerting: false,
        inWater: false,
        inFreshwater: false,
        sheltered: false,
        pressurized: false,
        airDensity: Number.NaN,
        sunVisible: Number.NaN,
        biomeHeatC: Number.POSITIVE_INFINITY,
        precipCooling: Number.NaN,
        windMps: Number.NaN,
        stalledPlate: false,
        breachProximity: Number.NaN,
        landingSpeedMps: Number.NaN,
        fallDampingFactor: Number.NaN,
        crouchDrink: false,
      },
      Number.NaN,
      DEFAULT_SURVIVAL_TUNING,
    );
    expect(Number.isFinite(state.hydration)).toBe(true);
    expect(Number.isFinite(state.health)).toBe(true);
    expect(Number.isFinite(state.ambientTempC)).toBe(true);

    const spec = makeRing();
    const world = createWorld([SIM_SURVIVAL_FLAG]);
    setRing(world, spec, { ts0: 10, s: 0, u: 0, h: 20 }, [0, 0]);

    const ITERS = 2_000;
    // Real budget: < 0.20 ms/tick (CI 10x cap: 2.0 ms).
    const res = await measureBudget(
      () => {
        for (let i = 0; i < ITERS; i++) {
          survivalSystem.tick(world, 1 / 60);
        }
      },
      { rounds: 5, warmups: 1, pauseMs: 10 },
    );
    const perTickMs = res.normalisedMs / ITERS;
    // eslint-disable-next-line no-console
    console.log(
      `[sim-survival] tick normalised=${perTickMs.toFixed(5)} ms/call (raw=${(res.ms / ITERS).toFixed(5)} ms, factor=${res.runnerFactor.toFixed(2)}, budget=${BUDGET_SURVIVAL_TICK_MS} ms)`,
    );
    expect(perTickMs).toBeLessThan(BUDGET_SURVIVAL_TICK_MS * 10);
  });

  it('samples shadow-square light using absS metres, ignores fall damage across teleports/fly, and clears shelterPos on ring switch (#1514)', () => {
    const specA = makeRing();
    const small = presets.small;
    if (!small) throw new Error('Missing small ring preset');
    const specB = ringSpecFromName('survival-ring-b', { ...small, gravityG: 1 }).spec;

    // 1) Find one sunlit and one eclipsed absS position on the same ring at t = 0.
    let dayAbsS = -1;
    let nightAbsS = -1;
    for (let i = 0; i < 200; i++) {
      const sM = (i / 200) * specA.circumferenceM;
      const sample = lightAt(specA, sM, 0, 0);
      if (dayAbsS < 0 && sample.sunVisible > 0.9) dayAbsS = sM;
      if (nightAbsS < 0 && sample.sunVisible < 0.05) nightAbsS = sM;
      if (dayAbsS >= 0 && nightAbsS >= 0) break;
    }
    expect(dayAbsS).toBeGreaterThanOrEqual(0);
    expect(nightAbsS).toBeGreaterThanOrEqual(0);

    const wDay = createWorld([SIM_SURVIVAL_FLAG]);
    setRing(
      wDay,
      specA,
      { ts0: Math.floor(dayAbsS / TILE_BASE_M), s: dayAbsS % TILE_BASE_M, u: 0, h: 10 },
      [0, 0],
    );
    survivalSystem.tick(wDay, 1);

    const wNight = createWorld([SIM_SURVIVAL_FLAG]);
    setRing(
      wNight,
      specA,
      { ts0: Math.floor(nightAbsS / TILE_BASE_M), s: nightAbsS % TILE_BASE_M, u: 0, h: 10 },
      [0, 0],
    );
    survivalSystem.tick(wNight, 1);

    // Night band must be noticeably colder than sunlit band by shadowNightDropC (~12 C).
    expect(
      getSurvivalState(wDay).ambientTempC - getSurvivalState(wNight).ambientTempC,
    ).toBeGreaterThan(8);

    // 2) Teleporting from 500 m airborne to ground must NOT cause lethal fall damage.
    const wTele = createWorld([SIM_SURVIVAL_FLAG]);
    setPlayerGround(wTele, {
      heightAt: () => 0,
      sweepCapsule: (_from, to) =>
        to.h <= 0 ? { pos: { ...to, h: 0 }, hitNormal: [0, 0, 1] } : { pos: { ...to } },
    });
    setRing(wTele, specA, { ts0: 10, s: 0, u: 0, h: 500 }, [0, 0]);
    const idleInput = emptyInputState();
    // Free-fall for a few ticks so playerSystem genuinely marks player airborne with downward velH.
    for (let i = 0; i < 6; i++) {
      stepWorld(wTele, [playerSystem, survivalSystem], idleInput, { x: 0, y: 0 }, 1 / 60);
    }
    teleport(wTele, { ts0: 10, s: 0, u: 0, h: 1.75 }, [0, 0]);
    stepWorld(wTele, [playerSystem, survivalSystem], idleInput, { x: 0, y: 0 }, 1 / 60);
    expect(getSurvivalState(wTele).lastFallDamage).toBe(0);
    expect(getSurvivalState(wTele).health).toBe(100);

    // Fly mode descent must NOT cause fall damage either.
    setMode(wTele, 'fly');
    teleport(wTele, { ts0: 10, s: 0, u: 0, h: 300 }, [0, 0]);
    stepWorld(wTele, [playerSystem, survivalSystem], idleInput, { x: 0, y: 0 }, 1 / 60);
    wTele.view.pos.h = 1.75;
    stepWorld(wTele, [playerSystem, survivalSystem], idleInput, { x: 0, y: 0 }, 1 / 60);
    expect(getSurvivalState(wTele).lastFallDamage).toBe(0);
    expect(getSurvivalState(wTele).health).toBe(100);
    setMode(wTele, 'walk');

    // 3) Switching rings via setRing() clears stale shelterPos from specA so specB never inherits it.
    setSurvivalShelterPos(wTele, { ts0: 10, s: 0, u: 0, h: 10 }, 25);
    expect(getSurvivalState(wTele).shelterPos).not.toBeNull();
    setRing(wTele, specB, { ts0: 10, s: 0, u: 0, h: 10 }, [0, 0]);
    expect(getSurvivalState(wTele).shelterPos).toBeNull();
    expect(restAtShelter(wTele)).toBe(false);

    // 4) Below-datum freshwater river (h < 0) still supports crouch-drinking.
    const wBasin = createWorld([SIM_SURVIVAL_FLAG]);
    setRing(wBasin, specA, { ts0: 0, s: 1, u: 0, h: -8 }, [0, 0]);
    setWorldWater(wBasin, {
      waterAt: () => ({
        kind: 'river',
        surfaceM: -9,
        depthM: 1.5,
        flowS: 0.2,
        flowU: 0,
      }),
    });
    const basinState = getSurvivalState(wBasin);
    basinState.hydration = 40;
    const drinkInput = emptyInputState();
    drinkInput.buttons = INPUT_BUTTONS.crouch;
    stepWorld(wBasin, [waterSystem, survivalSystem], drinkInput, { x: 0, y: 0 }, 1);
    expect(basinState.hydration).toBeGreaterThan(40);
  });

  it('clears all hazards & alert on respawn, guards NaN wetness/vitals, resets fall pose when disabled, and guards drink/light inputs (#1732)', () => {
    // 1. NaN wetness in stepSurvivalState must recover cleanly instead of poisoning ambientTempC to -200 C.
    const st = createSurvivalState(true);
    st.wetness = Number.NaN;
    stepSurvivalState(
      st,
      {
        altitudeM: 0,
        exerting: false,
        inWater: false,
        inFreshwater: false,
        sheltered: false,
        pressurized: false,
        airDensity: 1,
        sunVisible: 1,
        biomeHeatC: 0,
        precipCooling: 0,
        windMps: 0,
        stalledPlate: false,
        breachProximity: 0,
        landingSpeedMps: 0,
        fallDampingFactor: 1,
        crouchDrink: false,
      },
      1,
    );
    expect(Number.isFinite(st.wetness)).toBe(true);
    expect(st.wetness).toBe(0);
    expect(st.ambientTempC).toBeGreaterThan(10);

    // NaN vital in computeAlertLevel must escalate to 'critical', never silently return 'nominal'.
    const nanAlert = createSurvivalState(true);
    nanAlert.hydration = Number.NaN;
    expect(computeAlertLevel(nanAlert)).toBe('critical');

    // 2. respawnAtShelter clears all hazard flags, recomputes alert, and sanitizes non-finite fallback pos/yaw/pitch.
    const spec = makeRing();
    const w = createWorld([SIM_SURVIVAL_FLAG]);
    setRing(w, spec, { ts0: 1, s: 2, u: 0, h: 10 }, [0, 0]);
    const s = getSurvivalState(w);
    s.health = 0;
    s.hydration = 5;
    s.nutrition = 5;
    s.warmth = 5;
    s.air = 5;
    s.needsRespawn = true;
    s.alert = 'critical';
    s.hazards.dehydrated = true;
    s.hazards.hungry = true;
    s.hazards.chilled = true;
    s.hazards.hypoxia = true;
    s.hazards.overheated = true;
    s.hazards.incapacitated = true;
    s.hazards.fallImpact = true;
    w.view.pos.s = Number.NaN;
    w.view.yaw = Number.NaN;
    w.view.pitch = Number.POSITIVE_INFINITY;

    expect(respawnAtShelter(w)).toBe(true);
    expect(s.hazards.dehydrated).toBe(false);
    expect(s.hazards.hungry).toBe(false);
    expect(s.hazards.chilled).toBe(false);
    expect(s.hazards.hypoxia).toBe(false);
    expect(s.hazards.overheated).toBe(false);
    expect(s.hazards.incapacitated).toBe(false);
    expect(s.hazards.fallImpact).toBe(false);
    expect(s.alert).toBe('nominal');
    expect(Number.isFinite(w.view.pos.s)).toBe(true);
    expect(Number.isFinite(w.view.yaw)).toBe(true);
    expect(Number.isFinite(w.view.pitch)).toBe(true);

    // 3. Disabling survival resets fall pose tracking so re-enabling after a height drop deals 0 fall damage.
    const wToggle = createWorld([SIM_SURVIVAL_FLAG]);
    setPlayerGround(wToggle, {
      heightAt: () => 0,
      sweepCapsule: (_from, to) =>
        to.h <= 0 ? { pos: { ...to, h: 0 }, hitNormal: [0, 0, 1] } : { pos: { ...to } },
    });
    setRing(wToggle, spec, { ts0: 10, s: 0, u: 0, h: 400 }, [0, 0]);
    const idleInput = emptyInputState();
    for (let i = 0; i < 6; i++) {
      stepWorld(wToggle, [playerSystem, survivalSystem], idleInput, { x: 0, y: 0 }, 1 / 60);
    }
    setSurvivalEnabled(wToggle, false);
    survivalSystem.tick(wToggle, 1 / 60);
    // Land while survival is disabled, then re-enable survival.
    wToggle.view.pos.h = 1.75;
    wToggle.view.prev.h = 1.75;
    setSurvivalEnabled(wToggle, true);
    stepWorld(wToggle, [playerSystem, survivalSystem], idleInput, { x: 0, y: 0 }, 1 / 60);
    expect(getSurvivalState(wToggle).lastFallDamage).toBe(0);
    expect(getSurvivalState(wToggle).health).toBe(100);

    // 4. drinkFreshwater skips non-finite view.pos waterAt queries, recovers NaN hydration, and recomputes alert;
    // degenerate circumferenceM <= 0 skips lightAtInto without NaN ambientTempC.
    let waterQueried = false;
    setWorldWater(w, {
      waterAt: () => {
        waterQueried = true;
        return { kind: 'river', surfaceM: 10, depthM: 1, flowS: 0, flowU: 0 };
      },
    });
    w.view.pos.s = Number.NaN;
    expect(drinkFreshwater(w, 30, false)).toBe(false);
    expect(waterQueried).toBe(false);
    s.hydration = Number.NaN;
    s.alert = 'critical';
    expect(drinkFreshwater(w, 60, true)).toBe(true);
    expect(s.hydration).toBe(60);
    expect(s.hazards.dehydrated).toBe(false);
    expect(s.alert).toBe('nominal');

    const badSpec = { ...spec, circumferenceM: 0 };
    const wBadRing = createWorld([SIM_SURVIVAL_FLAG]);
    setRing(wBadRing, badSpec, { ts0: 0, s: 0, u: 0, h: 10 }, [0, 0]);
    survivalSystem.tick(wBadRing, 1 / 60);
    expect(Number.isFinite(getSurvivalState(wBadRing).ambientTempC)).toBe(true);
  });

  it('recovers NaN health cleanly, protects shelterPos/env from prototype/caller mutation, skips 0-dt fall spikes, and wraps extreme ts0 cleanly', () => {
    const spec = makeRing();

    // 1. Corrupted NaN health escalates to incapacitated/respawn rather than staying NaN.
    const nanHealthState = createSurvivalState(true);
    nanHealthState.health = Number.NaN;
    nanHealthState.nutrition = Number.NaN;
    stepSurvivalState(
      nanHealthState,
      {
        altitudeM: 0,
        exerting: false,
        inWater: false,
        inFreshwater: false,
        sheltered: false,
        pressurized: false,
        airDensity: 1,
        sunVisible: 1,
        biomeHeatC: 0,
        precipCooling: 0,
        windMps: 0,
        stalledPlate: false,
        breachProximity: 0,
        landingSpeedMps: 0,
        fallDampingFactor: 1,
        crouchDrink: false,
      },
      1,
    );
    expect(nanHealthState.health).toBe(0);
    expect(nanHealthState.nutrition).toBe(0);
    expect(nanHealthState.needsRespawn).toBe(true);
    expect(nanHealthState.alert).toBe('critical');

    // Negative/NaN tuning fallDamagePerMps cannot heal or write NaN lastFallDamage.
    const okState = createSurvivalState(true);
    stepSurvivalState(
      okState,
      {
        altitudeM: 0,
        exerting: false,
        inWater: false,
        inFreshwater: false,
        sheltered: false,
        pressurized: false,
        airDensity: 1,
        sunVisible: 1,
        biomeHeatC: 0,
        precipCooling: 0,
        windMps: 0,
        stalledPlate: false,
        breachProximity: 0,
        landingSpeedMps: 30,
        fallDampingFactor: 1,
        crouchDrink: false,
      },
      1 / 60,
      { ...DEFAULT_SURVIVAL_TUNING, fallDamagePerMps: -5 },
    );
    expect(okState.health).toBe(100);
    expect(okState.lastFallDamage).toBe(0);

    // 2. Degenerate ring with shelter registered must NOT throw inside deltaPosS / isNearShelter.
    const w = createWorld([SIM_SURVIVAL_FLAG]);
    setRing(w, spec, { ts0: 2, s: 5, u: 0, h: 10 }, [0, 0]);
    setSurvivalShelterPos(w, { ts0: 2, s: 5, u: 0, h: 10 }, 18);
    // Mutating exposed state.shelterPos must NOT mutate the internal respawn shelter.
    const s = getSurvivalState(w);
    if (s.shelterPos) s.shelterPos.s = 9999;
    expect(respawnAtShelter(w)).toBe(true);
    expect(w.view.pos.s).toBeCloseTo(5, 6);

    w.ring = { ...spec, circumferenceM: 0, radiusM: -1 };
    expect(restAtShelter(w)).toBe(false);
    expect(() => survivalSystem.tick(w, 1 / 60)).not.toThrow();

    // 3. Prototype/poisoned keys in setSurvivalEnvironment are ignored safely, and extreme ts0 wraps without overflow.
    const wWrap = createWorld([SIM_SURVIVAL_FLAG]);
    const wrapRing = { ...spec };
    const tilesAround = wrapRing.circumferenceM / TILE_BASE_M;
    setRing(wWrap, wrapRing, { ts0: tilesAround * 1e18, s: 0, u: 0, h: 10 }, [0, 0]);
    const poisoned = JSON.parse('{"__proto__":{"polluted":true},"biomeHeatC":4}') as Record<
      string,
      number
    >;
    setSurvivalEnvironment(wWrap, poisoned);
    expect(() => survivalSystem.tick(wWrap, 1 / 60)).not.toThrow();
    expect(Number.isFinite(getSurvivalState(wWrap).ambientTempC)).toBe(true);

    // 4. Zero-dt tick preserves mid-air velocity and does not apply spurious fall damage.
    const wFall = createWorld([SIM_SURVIVAL_FLAG]);
    setPlayerGround(wFall, {
      heightAt: () => 0,
      sweepCapsule: (_from, to) =>
        to.h <= 0 ? { pos: { ...to, h: 0 }, hitNormal: [0, 0, 1] } : { pos: { ...to } },
    });
    setRing(wFall, spec, { ts0: 5, s: 0, u: 0, h: 80 }, [0, 0]);
    const idle = emptyInputState();
    for (let i = 0; i < 10; i++) {
      stepWorld(wFall, [playerSystem, survivalSystem], idle, { x: 0, y: 0 }, 1 / 60);
    }
    wFall.view.pos.h = 1.65;
    survivalSystem.tick(wFall, 0);
    expect(getSurvivalState(wFall).lastFallDamage).toBe(0);
    expect(getSurvivalState(wFall).health).toBe(100);
  });
});
