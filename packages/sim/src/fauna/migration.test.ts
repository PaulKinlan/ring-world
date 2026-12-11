import { floorMod, type Ground, type RingPos, TILE_BASE_M, tilesAround } from '@arcward/core';
import { createLightSample, lightAtInto } from '@arcward/light';
import { measureBudget } from '@arcward/perfkit';
import { ringSpecFromName } from '@arcward/ringspec';
import { ensureGeneratorForSpec } from '@arcward/worldgen';
import { describe, expect, it } from 'vitest';
import { stepWorld } from '../core/sim.ts';
import { discoverSystems } from '../core/systems.ts';
import { input } from '../core/test-fixtures.ts';
import { createWorld, setRing } from '../core/world.ts';
import {
  getEcologyGrid,
  queueEcologyDamage,
  queueEcologyDelta,
  stepEcologySim,
} from '../ecology/state.ts';
import { ECOLOGY_SIM_FLAG } from '../ecology/types.ts';
import { TERMINATOR_WEATHER_FLAG } from '../weather-terminator/types.ts';
import {
  getFaunaState,
  queryNearbyFauna,
  setFaunaGroundProvider,
  setFaunaWeatherProvider,
  stepFauna,
} from './state.ts';
import { SIM_FAUNA_FLAG } from './types.ts';

function makeFlatLandGround(heightM = 20): Ground {
  return {
    heightAt: () => heightM,
    sweepCapsule: (_from, to) => ({ fraction: 1, pos: to }),
  };
}

function isOptionBGlassBand(circumferenceM: number, bands: number, absS: number): boolean {
  const pairs = bands % 2 === 0 ? bands / 2 : bands;
  const sNorm = floorMod(absS / circumferenceM, 1);
  return floorMod(sNorm * pairs, 1) >= 0.5;
}

describe('sim/fauna M3 living-ring ecology, seed, and terminator migration depth', () => {
  it('produces deterministic seed-specific migration biases and identical replay trajectories', () => {
    const baseSpec = ringSpecFromName('amber-arc').spec;
    const specA = { ...baseSpec, seed: 0x11001n };
    const specB = { ...baseSpec, seed: 0x7a991n };
    const startPos: RingPos = { ts0: 32, s: 12, u: 0, h: 22 };

    const runWorld = (spec: typeof specA) => {
      const world = createWorld([SIM_FAUNA_FLAG]);
      setFaunaGroundProvider(world, makeFlatLandGround(20));
      setRing(world, spec, startPos, [0, 0]);
      world.clock.timeS = 18_000;
      for (let i = 0; i < 60; i++) {
        world.clock.timeS += 1 / 30;
        world.tick++;
        stepFauna(world, 1 / 30);
      }
      return world;
    };

    const wA1 = runWorld(specA);
    const wA2 = runWorld(specA);
    const wB = runWorld(specB);

    const sA1 = getFaunaState(wA1);
    const sA2 = getFaunaState(wA2);
    const sB = getFaunaState(wB);
    expect(sA1).not.toBeNull();
    expect(sA2).not.toBeNull();
    expect(sB).not.toBeNull();
    if (!sA1 || !sA2 || !sB) return;

    expect(Number.isFinite(sA1.migrationBiasRad)).toBe(true);
    expect(Math.abs(sA1.migrationBiasRad)).toBeLessThanOrEqual(0.55);
    expect(sA1.migrationBiasRad).toBe(sA2.migrationBiasRad);
    expect(Math.abs(sA1.migrationBiasRad - sB.migrationBiasRad)).toBeGreaterThan(1e-3);

    expect(sA1.creatureCount).toBeGreaterThan(0);
    expect(sA1.creatureCount).toBe(sA2.creatureCount);
    for (let i = 0; i < sA1.creatureCount; i++) {
      expect(sA1.creatures.ts0[i]).toBe(sA2.creatures.ts0[i]);
      expect(sA1.creatures.s[i]).toBe(sA2.creatures.s[i]);
      expect(sA1.creatures.u[i]).toBe(sA2.creatures.u[i]);
    }
  });

  it('tracks shadow-square day/night elevation and terminator penumbra phase cleanly', () => {
    const spec = ringSpecFromName('amber-arc').spec;
    const pos: RingPos = { ts0: 24, s: 16, u: 0, h: 22 };
    const absS = pos.ts0 * TILE_BASE_M + pos.s;
    const sample = createLightSample();
    const cycleS =
      spec.light.kind === 'squares' && spec.light.plates
        ? spec.light.plates.periodS
        : spec.light.kind === 'orbital' && spec.light.orbit
          ? spec.light.orbit.dayLengthS
          : 86_400;

    let dayTimeS = 0;
    let nightTimeS = 0;
    let foundDay = false;
    let foundNight = false;
    for (let step = 0; step < 96; step++) {
      const t = (step / 96) * cycleS;
      lightAtInto(spec, absS, pos.u, t, sample);
      const rawDot = sample.sunDirLocal[2];
      const vis = sample.sunVisible;
      const effDot =
        rawDot < 0 ? rawDot : vis >= 0.05 ? rawDot * vis : rawDot * vis - (1 - vis / 0.05);
      if (!foundDay && effDot > 0.35) {
        dayTimeS = t;
        foundDay = true;
      }
      if (!foundNight && effDot < -0.15) {
        nightTimeS = t;
        foundNight = true;
      }
      if (foundDay && foundNight) break;
    }
    expect(foundDay).toBe(true);
    expect(foundNight).toBe(true);

    const wDay = createWorld([SIM_FAUNA_FLAG]);
    setFaunaGroundProvider(wDay, makeFlatLandGround(20));
    setRing(wDay, spec, pos, [0, 0]);
    wDay.clock.timeS = dayTimeS;
    stepFauna(wDay, 1 / 30);

    const wNight = createWorld([SIM_FAUNA_FLAG]);
    setFaunaGroundProvider(wNight, makeFlatLandGround(20));
    setRing(wNight, spec, pos, [0, 0]);
    wNight.clock.timeS = nightTimeS;
    stepFauna(wNight, 1 / 30);

    const wTerm = createWorld([SIM_FAUNA_FLAG]);
    setFaunaGroundProvider(wTerm, makeFlatLandGround(20));
    setFaunaWeatherProvider(wTerm, (_w, _p, out) => {
      out.terminatorPhase = 'dawn';
      out.penumbra = 0.9;
      out.mistDensity = 0.4;
      out.windS = 5.5;
      out.windU = 1.5;
    });
    setRing(wTerm, spec, pos, [0, 0]);
    wTerm.clock.timeS = (dayTimeS + nightTimeS) * 0.5;
    stepFauna(wTerm, 1 / 30);

    const sDay = getFaunaState(wDay);
    const sNight = getFaunaState(wNight);
    const sTerm = getFaunaState(wTerm);
    expect(sDay?.sunDotUp ?? 0).toBeGreaterThan(0.2);
    expect(sNight?.sunDotUp ?? 0).toBeLessThan(0);
    expect(sTerm?.weatherLinked).toBe(true);
    expect(sTerm?.terminatorPhase).toBe('dawn');

    const sDayBefore = queryNearbyFauna(wDay, 32);
    const sNightBefore = queryNearbyFauna(wNight, 32);
    const sTermBefore = queryNearbyFauna(wTerm, 32);

    for (let i = 0; i < 45; i++) {
      wDay.clock.timeS += 1 / 30;
      wDay.tick++;
      stepFauna(wDay, 1 / 30);

      wNight.clock.timeS += 1 / 30;
      wNight.tick++;
      stepFauna(wNight, 1 / 30);

      wTerm.clock.timeS += 1 / 30;
      wTerm.tick++;
      stepFauna(wTerm, 1 / 30);
    }

    const postTerm = getFaunaState(wTerm);
    expect(postTerm?.creatureCount ?? 0).toBeGreaterThan(0);
    if (postTerm) {
      for (let i = 0; i < postTerm.creatureCount; i++) {
        expect(Number.isFinite(postTerm.creatures.s[i] as number)).toBe(true);
        expect(Number.isFinite(postTerm.creatures.u[i] as number)).toBe(true);
      }
    }
    expect(sDayBefore.length).toBeGreaterThan(0);
    expect(sNightBefore.length).toBeGreaterThan(0);
    expect(sTermBefore.length).toBeGreaterThan(0);

    // Verify diurnal vs nocturnal creatures shift behavioral state / speed between bright day and night.
    const postDay = getFaunaState(wDay);
    const postNight = getFaunaState(wNight);
    expect(postDay?.creatureCount ?? 0).toBeGreaterThan(0);
    expect(postNight?.creatureCount ?? 0).toBeGreaterThan(0);
    if (postDay?.catalog && postNight?.catalog) {
      let daySpeedSum = 0;
      let daySpeedCount = 0;
      let nightSpeedSum = 0;
      let nightSpeedCount = 0;
      for (let i = 0; i < postDay.creatureCount; i++) {
        const sp = postDay.catalog.species[postDay.creatures.speciesId[i] as number];
        if (sp?.activityCycle === 'diurnal') {
          daySpeedSum += Math.hypot(
            postDay.creatures.velS[i] as number,
            postDay.creatures.velU[i] as number,
          );
          daySpeedCount++;
        }
      }
      for (let i = 0; i < postNight.creatureCount; i++) {
        const sp = postNight.catalog.species[postNight.creatures.speciesId[i] as number];
        if (sp?.activityCycle === 'diurnal') {
          nightSpeedSum += Math.hypot(
            postNight.creatures.velS[i] as number,
            postNight.creatures.velU[i] as number,
          );
          nightSpeedCount++;
        }
      }
      if (daySpeedCount > 0 && nightSpeedCount > 0) {
        expect(daySpeedSum / daySpeedCount).toBeGreaterThanOrEqual(nightSpeedSum / nightSpeedCount);
      }
    }
  });

  it('auto-links ?flags=terminator-weather + ?flags=ecology and steers gliders with wind while ground herds shelter from storms', () => {
    const spec = ringSpecFromName('amber-arc').spec;
    const startPos: RingPos = { ts0: 28, s: 12, u: 0, h: 22 };

    // 1. Live pipeline auto-link check across systems.
    const linkedWorld = createWorld([SIM_FAUNA_FLAG, ECOLOGY_SIM_FLAG, TERMINATOR_WEATHER_FLAG]);
    const systems = discoverSystems();
    const consumed = { x: 0, y: 0 };
    setRing(linkedWorld, spec, startPos, [0, 0]);
    linkedWorld.clock.timeS = 10_000;
    for (let i = 0; i < 12; i++) {
      stepWorld(linkedWorld, systems, input(), consumed);
    }
    const linkedSnap = getFaunaState(linkedWorld);
    expect(linkedSnap).not.toBeNull();
    expect(linkedSnap?.ecologyLinked).toBe(true);
    expect(linkedSnap?.weatherLinked).toBe(true);

    // 2. Explicit wind/storm response check: gliders veer +u with gust, ground herds brace -u away from severe storm.
    const wCalm = createWorld([SIM_FAUNA_FLAG]);
    const wWindy = createWorld([SIM_FAUNA_FLAG]);
    setFaunaGroundProvider(wCalm, makeFlatLandGround(20));
    setFaunaGroundProvider(wWindy, makeFlatLandGround(20));
    setFaunaWeatherProvider(wCalm, (_w, _p, out) => {
      out.windS = 0;
      out.windU = 0;
      out.stormIntensity = 0;
      out.terminatorPhase = 'none';
      out.penumbra = 0;
    });
    setFaunaWeatherProvider(wWindy, (_w, _p, out) => {
      out.windS = 0;
      out.windU = 15;
      out.stormIntensity = 0.9;
      out.terminatorPhase = 'dusk';
      out.penumbra = 0.75;
      out.mistDensity = 0.45;
    });
    setRing(wCalm, spec, startPos, [0, 0]);
    setRing(wWindy, spec, startPos, [0, 0]);
    wCalm.clock.timeS = 36_000;
    wWindy.clock.timeS = 36_000;

    for (let i = 0; i < 90; i++) {
      wCalm.clock.timeS += 1 / 30;
      wCalm.tick++;
      stepFauna(wCalm, 1 / 30);

      wWindy.clock.timeS += 1 / 30;
      wWindy.tick++;
      stepFauna(wWindy, 1 / 30);
    }

    const nearbyCalm = queryNearbyFauna(wCalm, 32);
    const nearbyWindy = queryNearbyFauna(wWindy, 32);
    expect(nearbyCalm.length).toBeGreaterThan(0);
    expect(nearbyWindy.length).toBe(nearbyCalm.length);

    let gliderSinCalm = 0;
    let gliderSinWindy = 0;
    let gliderCount = 0;
    let groundSinCalm = 0;
    let groundSinWindy = 0;
    let groundCount = 0;

    for (let i = 0; i < nearbyCalm.length; i++) {
      const a = nearbyCalm[i];
      const b = nearbyWindy.find((h) => h.herdIndex === a?.herdIndex);
      if (!a || !b) continue;
      if (a.bodyPlan === 'glider') {
        gliderSinCalm += Math.sin(a.headingRad);
        gliderSinWindy += Math.sin(b.headingRad);
        gliderCount++;
      } else if (a.bodyPlan === 'grazer' || a.bodyPlan === 'burrower') {
        groundSinCalm += Math.sin(a.headingRad);
        groundSinWindy += Math.sin(b.headingRad);
        groundCount++;
      }
    }

    if (gliderCount > 0) {
      expect(gliderSinWindy / gliderCount).toBeGreaterThan(gliderSinCalm / gliderCount);
    }
    if (groundCount > 0) {
      expect(groundSinWindy / groundCount).toBeLessThan(groundSinCalm / groundCount);
    }
    expect(gliderCount + groundCount).toBeGreaterThan(0);
  });

  it('steers calm herds along live ?flags=ecology biomass gradients and away from damaged cells', () => {
    const spec = ringSpecFromName('amber-arc').spec;
    const startPos: RingPos = { ts0: 16, s: 16, u: 0, h: 20 };

    const makeWorld = () => {
      const w = createWorld([SIM_FAUNA_FLAG, ECOLOGY_SIM_FLAG]);
      setFaunaGroundProvider(w, makeFlatLandGround(20));
      setRing(w, spec, startPos, [0, 0]);
      w.clock.timeS = 36_000;
      stepEcologySim(w);
      stepFauna(w, 1 / 30);
      return w;
    };

    const wEast = makeWorld();
    const wWest = makeWorld();
    const gridE = getEcologyGrid(wEast);
    const gridW = getEcologyGrid(wWest);
    expect(gridE).not.toBeNull();
    expect(gridW).not.toBeNull();
    if (!gridE || !gridW) return;

    const { cols, rows, speciesCount } = gridE.layout;
    const sNorm = floorMod((startPos.ts0 * TILE_BASE_M + startPos.s) / spec.circumferenceM, 1);
    const col0 = Math.max(0, Math.min(cols - 1, Math.floor(sNorm * cols)));
    const midRow = Math.floor(rows / 2);
    const eastCol = floorMod(col0 + 1, cols);
    const westCol = floorMod(col0 - 1, cols);

    for (let slot = 0; slot < Math.min(speciesCount, 4); slot++) {
      queueEcologyDelta(wEast, eastCol, midRow, slot, 25_000);
      queueEcologyDelta(wWest, westCol, midRow, slot, 25_000);
    }
    queueEcologyDamage(wEast, westCol, midRow, 55_000);
    queueEcologyDamage(wWest, eastCol, midRow, 55_000);

    for (let i = 0; i < 90; i++) {
      wEast.clock.timeS += 1 / 30;
      wEast.tick++;
      stepEcologySim(wEast);
      stepFauna(wEast, 1 / 30);

      wWest.clock.timeS += 1 / 30;
      wWest.tick++;
      stepEcologySim(wWest);
      stepFauna(wWest, 1 / 30);
    }

    const nearE = queryNearbyFauna(wEast, 32);
    const nearW = queryNearbyFauna(wWest, 32);
    expect(nearE.length).toBeGreaterThan(0);
    expect(nearW.length).toBeGreaterThan(0);

    let sumCosE = 0;
    let sumCosW = 0;
    let count = 0;
    for (const a of nearE) {
      if (a.startled || a.beckoned) continue;
      const b = nearW.find((h) => h.herdIndex === a.herdIndex);
      if (!b || b.startled || b.beckoned) continue;
      sumCosE += Math.cos(a.headingRad);
      sumCosW += Math.cos(b.headingRad);
      count++;
    }
    expect(count).toBeGreaterThan(0);
    expect(sumCosE / count).toBeGreaterThan(sumCosW / count);
  });

  it("keeps surface and water fauna off O'Neill Option B glass strips under strong cross-glass wind and meets the tick budget", async () => {
    const baseSpec = ringSpecFromName('amber-arc').spec;
    const optBSpec = { ...baseSpec, ends: 'caps' as const, bands: 4 };
    await ensureGeneratorForSpec(optBSpec);
    const totalTs0 = tilesAround(0, optBSpec.circumferenceM);
    // Start strictly inside the center of the first land strip (sNorm = 0.125, well inside [0.015, 0.485)).
    const pos: RingPos = { ts0: Math.floor(totalTs0 * 0.125), s: 16, u: 0, h: 20 };

    const world = createWorld([SIM_FAUNA_FLAG]);
    setFaunaGroundProvider(world, makeFlatLandGround(20));
    setFaunaWeatherProvider(world, (_w, _p, out) => {
      out.windS = 18;
      out.windU = 0;
      out.stormIntensity = 0.8;
      out.terminatorPhase = 'dusk';
      out.penumbra = 0.85;
    });
    setRing(world, optBSpec, pos, [0, 0]);
    world.clock.timeS = 36_000;

    for (let i = 0; i < 120; i++) {
      world.clock.timeS += 1 / 30;
      world.tick++;
      stepFauna(world, 1 / 30);
    }

    const snap = getFaunaState(world);
    expect(snap).not.toBeNull();
    if (!snap?.catalog) return;

    let checkedNonGliders = 0;
    for (let i = 0; i < snap.creatureCount; i++) {
      const sp = snap.catalog.species[snap.creatures.speciesId[i] as number];
      if (!sp || sp.bodyPlan === 'glider') continue;
      const ts0 = floorMod(snap.creatures.ts0[i] as number, totalTs0);
      const absS = ts0 * TILE_BASE_M + (snap.creatures.s[i] as number);
      expect(isOptionBGlassBand(optBSpec.circumferenceM, 4, absS)).toBe(false);
      checkedNonGliders++;
    }
    expect(checkedNonGliders).toBeGreaterThan(0);

    const measured = await measureBudget(
      () => {
        world.clock.timeS += 1 / 60;
        world.tick++;
        stepFauna(world, 1 / 60);
      },
      { warmups: 1, rounds: 5, pauseMs: 5 },
    );
    console.log(
      `[sim-fauna-migration] creatures=${snap.creatureCount} tick=${measured.ms.toFixed(4)} ms (norm ${measured.normalisedMs.toFixed(4)} ms, factor ${measured.runnerFactor.toFixed(2)}, real budget 0.40 ms)`,
    );
    // Real budget: 0.40 ms/tick (10x CI cap = 4.0 ms).
    expect(measured.normalisedMs).toBeLessThan(4.0);
  });
});
