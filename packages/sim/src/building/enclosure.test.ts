// Unit & performance tests for M5 Modular Shelter Thermal Enclosure, Option B Glass-Strip
// Foundation Guard, Variable-G Stability, and Deterministic Weathering/Repair (#4710).
import type { Ground, RingPos } from '@arcward/core';
import { measureBudget } from '@arcward/perfkit';
import { ringSpecFromName } from '@arcward/ringspec';
import { describe, expect, it } from 'vitest';
import { createWorld, setRing } from '../core/world.ts';
import {
  advanceBuildingWeathering,
  BUILDING_FLAG,
  BUILDING_SNAPSHOT_VERSION,
  BUILDING_STEP_H_M,
  BUILDING_WEATHER_WEAR_PER_HOUR,
  type BuildingWeatherExposure,
  system as buildingSystem,
  createShelterEnclosureSample,
  evaluateBuildingSiteSafety,
  evaluateShelterEnclosureInto,
  getBuildingInstanceBuffer,
  getBuildingLog,
  importWorldBuildingSnapshot,
  isBuildingSiteOnOptionBWindow,
  placeWorldBuildingPart,
  repairBuildingWeathering,
  resolveBuildingOptionBBandPairs,
  setBuildingGround,
  snapBuildingGridPos,
  wrapBuildingAbsS,
  wrapBuildingDeltaS,
} from './index.ts';

const FLAT_GROUND: Ground = {
  heightAt: () => 0,
  sweepCapsule: (_from, to) => ({ hit: false, t: 1, pos: to, normal: [0, 0, 1] }),
};

describe('sim-building M5 Thermal Enclosure, Option B Guard, Gravity Stability & Weathering (#4710)', () => {
  it("guards O'Neill Option B glass strips for both even bands=6 and odd bands=3, and scales high-G load", () => {
    const base = ringSpecFromName('island-three', { ringClass: 'bishop' }).spec;
    const oneillEven = {
      ...base,
      ends: 'caps' as const,
      bands: 6,
      circumferenceM: 20_480,
      radiusM: 3_259,
      widthM: 32_000,
      gravityG: 1.0,
      generator: 'oneill-banded-v1' as const,
    };
    const oneillOdd = { ...oneillEven, bands: 3 };
    const oneillOptionA = { ...oneillEven, bands: 1, generator: 'oneill-habitat-v1' as const };
    const highG = { ...base, gravityG: 2.1 };
    const lowG = { ...base, gravityG: 0.35 };

    expect(resolveBuildingOptionBBandPairs(base)).toBe(0);
    expect(resolveBuildingOptionBBandPairs(oneillOptionA)).toBe(0);
    expect(resolveBuildingOptionBBandPairs(oneillEven)).toBe(3);
    expect(resolveBuildingOptionBBandPairs(oneillOdd)).toBe(3);

    const glassAbsS = oneillEven.circumferenceM * (0.72 / 3);
    const glassPos: RingPos = {
      ts0: Math.floor(glassAbsS / 64),
      s: glassAbsS % 64,
      u: 100,
      h: 10,
    };
    const landAbsS = oneillEven.circumferenceM * (0.25 / 3);
    const landPos: RingPos = {
      ts0: Math.floor(landAbsS / 64),
      s: landAbsS % 64,
      u: 100,
      h: 10,
    };

    for (const cyl of [oneillEven, oneillOdd]) {
      expect(isBuildingSiteOnOptionBWindow(cyl, glassPos)).toBe(true);
      expect(isBuildingSiteOnOptionBWindow(cyl, landPos)).toBe(false);
      const badSite = evaluateBuildingSiteSafety(cyl, glassPos);
      expect(badSite.allowed).toBe(false);
      expect(badSite.reason).toBe('option-b-window');
      const okSite = evaluateBuildingSiteSafety(cyl, landPos);
      expect(okSite.allowed).toBe(true);
      expect(okSite.reason).toBe('ok');
    }

    const highGSite = evaluateBuildingSiteSafety(highG, landPos);
    expect(highGSite.allowed).toBe(true);
    expect(highGSite.reinforcementRequired).toBe(true);
    expect(highGSite.maxUnsupportedSpanM).toBeLessThan(3.2);

    const lowGSite = evaluateBuildingSiteSafety(lowG, landPos);
    expect(lowGSite.reinforcementRequired).toBe(false);
    expect(lowGSite.maxUnsupportedSpanM).toBeGreaterThan(10);
  });

  it('evaluates zero-alloc shelter enclosure, windbreak, hearth warmth, high-G struts, weathering & repair', async () => {
    const ring = {
      ...ringSpecFromName('amber-hollow', { ringClass: 'bishop' }).spec,
      gravityG: 1.8,
    };
    const world = createWorld([BUILDING_FLAG]);
    const origin: RingPos = { ts0: 10, s: 10, u: 0, h: 0 };
    setRing(world, ring, origin, [0, 0]);
    setBuildingGround(world, FLAT_GROUND);

    // Open field -> unsheltered
    const sample = createShelterEnclosureSample();
    evaluateShelterEnclosureInto(
      getBuildingInstanceBuffer(world),
      ring,
      origin,
      { windIntensity: 0.8 },
      sample,
    );
    expect(sample.sheltered).toBe(false);
    expect(sample.enclosureFactor).toBe(0);
    expect(sample.hearthWarmth).toBe(0);

    // Build a 4-wall + 2-roof + shelter-beacon cabin around origin
    const place = (
      kind: Parameters<typeof placeWorldBuildingPart>[1]['kind'],
      ds: number,
      du: number,
      dh: number,
    ) =>
      placeWorldBuildingPart(world, {
        kind,
        pos: { ts0: origin.ts0, s: origin.s + ds, u: origin.u + du, h: origin.h + dh },
      });

    expect(place('stone-wall', 2, 0, 0).placed).toBe(true);
    expect(place('stone-wall', -2, 0, 0).placed).toBe(true);
    expect(place('timber-beam', 0, 2, 0).placed).toBe(true);
    expect(place('timber-beam', 0, -2, 0).placed).toBe(true);
    expect(place('roof-slate', 0, 0, BUILDING_STEP_H_M).placed).toBe(true);
    expect(place('roof-slate', 2, 0, BUILDING_STEP_H_M).placed).toBe(true);
    expect(place('shelter-beacon', 0, 0, 0).placed).toBe(true);

    const buf = getBuildingInstanceBuffer(world);
    evaluateShelterEnclosureInto(buf, ring, origin, { windIntensity: 0.8 }, sample);
    expect(sample.sheltered).toBe(true);
    expect(sample.wallQuadrants).toBe(4);
    expect(sample.roofCount).toBe(2);
    expect(sample.beaconCount).toBe(1);
    expect(sample.enclosureFactor).toBeGreaterThanOrEqual(0.95);
    expect(sample.windChillAttenuation).toBeGreaterThanOrEqual(0.95);
    expect(sample.hearthWarmth).toBeGreaterThan(0.9);
    const unreinforcedStability = sample.stabilityFactor;

    // Adding 2 alloy struts boosts high-G stability cleanly
    expect(place('alloy-strut', 2, 2, 0).placed).toBe(true);
    expect(place('alloy-strut', -2, -2, 0).placed).toBe(true);
    evaluateShelterEnclosureInto(buf, ring, origin, { windIntensity: 0.8 }, sample);
    expect(sample.alloyStrutCount).toBe(2);
    expect(sample.stabilityFactor).toBeGreaterThan(unreinforcedStability);

    // Storm weathering accumulates patina cleanly & degrades thermal/structural scores
    expect(BUILDING_WEATHER_WEAR_PER_HOUR.storm).toBeGreaterThan(
      BUILDING_WEATHER_WEAR_PER_HOUR.calm,
    );
    const worn = advanceBuildingWeathering(world, 'storm', 28);
    expect(worn.updatedCount).toBeGreaterThan(0);
    expect(worn.meanPatina).toBeGreaterThan(0.35);
    expect(worn.maxPatina).toBeLessThanOrEqual(1);

    evaluateShelterEnclosureInto(buf, ring, origin, { windIntensity: 0.8 }, sample);
    expect(sample.meanPatina).toBeGreaterThan(0.35);
    const wornStability = sample.stabilityFactor;

    // Storm wear MUST persist across 600-tick patina sync AND subsequent part placement (#4742)
    world.tick += 650;
    buildingSystem.tick(world, 1 / 60);
    expect(place('timber-beam', 4, 2, 0).placed).toBe(true);
    evaluateShelterEnclosureInto(buf, ring, origin, { windIntensity: 0.8 }, sample);
    expect(sample.meanPatina).toBeGreaterThan(0.35);

    // Salvage repair resets patina -> 0 and persists across subsequent 600-tick sync
    const repaired = repairBuildingWeathering(world, origin, 16, 1.0);
    expect(repaired.repairedCount).toBeGreaterThan(0);
    expect(repaired.meanPatinaAfter).toBe(0);

    world.tick += 650;
    buildingSystem.tick(world, 1 / 60);
    evaluateShelterEnclosureInto(buf, ring, origin, { windIntensity: 0.8 }, sample);
    expect(sample.meanPatina).toBeLessThan(0.01);
    expect(sample.stabilityFactor).toBeGreaterThan(wornStability);

    // Rule-9 zero-alloc hot-path budget (< 0.05 ms real / < 0.50 ms 10x CI cap)
    const n = 2_000;
    const budget = await measureBudget(
      () => {
        for (let i = 0; i < n; i++) {
          evaluateShelterEnclosureInto(buf, ring, origin, undefined, sample);
        }
      },
      { rounds: 5, warmups: 1, pauseMs: 5 },
    );
    const perCallMs = budget.normalisedMs / n;
    console.log(
      `[sim-building-enclosure] evaluateShelterEnclosureInto=${(perCallMs * 1000).toFixed(3)}us/call (factor=${budget.runnerFactor.toFixed(2)}, budget=50us)`,
    );
    expect(perCallMs).toBeLessThan(0.5);
  });

  it('enforces Option B glass-bay exclusion in place & importSnapshot, defaulted bands, overflow-safe ts0, prototype-safe weathering & throwing ground guards', () => {
    const base = ringSpecFromName('island-three', { ringClass: 'bishop' }).spec;
    const optionB = {
      ...base,
      ends: 'caps' as const,
      bands: 6,
      circumferenceM: 20_480,
      radiusM: 3_259,
      widthM: 32_000,
      generator: 'oneill-banded-v1' as const,
    };
    const optionBDefaulted = { ...optionB, bands: undefined };
    const optionBNaN = { ...optionB, bands: Number.NaN };
    expect(resolveBuildingOptionBBandPairs(optionBDefaulted)).toBe(3);
    expect(resolveBuildingOptionBBandPairs(optionBNaN)).toBe(3);

    const C = optionB.circumferenceM;
    const periodM = C / 3;
    const landAbsS = periodM * 0.25;
    const glassAbsS = periodM * 0.75;
    const landPos: RingPos = { ts0: Math.floor(landAbsS / 64), s: landAbsS % 64, u: 0, h: 0 };
    const glassPos: RingPos = { ts0: Math.floor(glassAbsS / 64), s: glassAbsS % 64, u: 0, h: 0 };

    // 1. placeWorldBuildingPart rejects Option B glass bay before calling ground.heightAt, and succeeds on solid land.
    let heightCalls = 0;
    const spyGround: Ground = {
      heightAt: () => {
        heightCalls++;
        return 0;
      },
      sweepCapsule: (_from, to) => ({ hit: false, t: 1, pos: to, normal: [0, 0, 1] }),
    };
    const world = createWorld([BUILDING_FLAG]);
    setRing(world, optionB, glassPos, [0, 0]);
    setBuildingGround(world, spyGround);
    const onGlass = placeWorldBuildingPart(world, { kind: 'stone-wall', pos: glassPos });
    expect(onGlass.placed).toBe(false);
    expect(onGlass.reason).toBe('out-of-bounds');
    expect(heightCalls).toBe(0);

    world.view.pos = { ...landPos };
    const onLand = placeWorldBuildingPart(world, { kind: 'stone-wall', pos: landPos });
    expect(onLand.placed).toBe(true);
    expect(heightCalls).toBeGreaterThan(0);

    // 2. importWorldBuildingSnapshot strips Option B glass-bay parts while keeping solid land-strip parts.
    const ok = importWorldBuildingSnapshot(world, {
      v: BUILDING_SNAPSHOT_VERSION,
      nextId: 10,
      parts: [
        {
          id: 1,
          kind: 'stone-wall',
          pos: landPos,
          yawRad: 0,
          scaleX: 1,
          scaleY: 1,
          scaleZ: 1,
          patina: 0,
          seed: 1,
          createdTick: 0,
        },
        {
          id: 2,
          kind: 'roof-slate',
          pos: glassPos,
          yawRad: 0,
          scaleX: 1,
          scaleY: 1,
          scaleZ: 1,
          patina: 0,
          seed: 2,
          createdTick: 0,
        },
      ],
    });
    expect(ok).toBe(true);
    expect(getBuildingLog(world).parts.map((p) => p.id)).toEqual([1]);

    // 3. Prototype-key exposure & non-finite probe/repair inputs never produce NaN.
    const protoWear = advanceBuildingWeathering(
      world,
      'toString' as unknown as BuildingWeatherExposure,
      10,
    );
    expect(protoWear).toEqual({ updatedCount: 0, meanPatina: 0, maxPatina: 0 });
    expect(Number.isFinite(getBuildingLog(world).parts[0]?.patina)).toBe(true);

    const sample = createShelterEnclosureSample();
    const buf = getBuildingInstanceBuffer(world);
    evaluateShelterEnclosureInto(
      buf,
      optionB,
      { ts0: Number.NaN, s: 0, u: 0, h: 0 },
      { windIntensity: Number.NaN },
      sample,
    );
    expect(sample.sheltered).toBe(false);
    expect(Number.isFinite(sample.enclosureFactor)).toBe(true);
    const badRepair = repairBuildingWeathering(world, { ts0: Number.NaN, s: 0, u: 0, h: 0 });
    expect(badRepair.repairedCount).toBe(0);

    // 4. Throwing Ground provider never crashes placeWorldBuildingPart.
    const boomGround: Ground = {
      heightAt: () => {
        throw new Error('ground boom');
      },
      sweepCapsule: (_from, to) => ({ hit: false, t: 1, pos: to, normal: [0, 0, 1] }),
    };
    setBuildingGround(world, boomGround);
    const landOffset: RingPos = { ts0: landPos.ts0, s: landPos.s + 4, u: 0, h: 0 };
    const boomRes = placeWorldBuildingPart(world, { kind: 'timber-beam', pos: landOffset });
    expect(boomRes.placed).toBe(true);

    // 5. Overflow-safe wrap on huge safe-integer ts0 preserves exact Option B land/glass classification.
    const tilesPerRing = Math.round(C / 64);
    const hugeLand: RingPos = {
      ts0: landPos.ts0 + tilesPerRing * 1_000_000,
      s: landPos.s,
      u: 0,
      h: 0,
    };
    const hugeGlass: RingPos = {
      ts0: glassPos.ts0 + tilesPerRing * 1_000_000,
      s: glassPos.s,
      u: 0,
      h: 0,
    };
    expect(Math.abs(wrapBuildingAbsS(hugeLand, C) - landAbsS)).toBeLessThan(1e-6);
    expect(
      Math.abs(wrapBuildingDeltaS(landPos.ts0, landPos.s, hugeLand.ts0, hugeLand.s, C)),
    ).toBeLessThan(1e-6);
    expect(isBuildingSiteOnOptionBWindow(optionB, hugeLand)).toBe(false);
    expect(isBuildingSiteOnOptionBWindow(optionB, hugeGlass)).toBe(true);
    const snappedHuge = snapBuildingGridPos(hugeLand, C);
    expect(isBuildingSiteOnOptionBWindow(optionB, snappedHuge)).toBe(false);
  });
});
