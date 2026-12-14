import { parseAddress } from '@arcward/address';
import {
  absS,
  floorMod,
  type Ground,
  type RingPos,
  type RingSpec,
  TILE_BASE_M,
} from '@arcward/core';
import { dayFractionAt, dayLengthS, timeForDayFraction } from '@arcward/light';
import { obs, stopObs } from '@arcward/obs';
import { measureBudget } from '@arcward/perfkit';
import { cylinderPresets, presets, ringSpecFromName } from '@arcward/ringspec';
import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  placeWorldBuildingPart,
  setBuildingEnabled,
  setBuildingGround,
} from '../building/public.ts';
import { createWorld, setRing } from '../core/public.ts';
import { countPackItem, getInventoryPack } from '../inventory/public.ts';
import { getSurvivalState, respawnAtShelter, SIM_SURVIVAL_FLAG } from '../survival/public.ts';
import {
  BUDGET_CAMP_LOOKUP_MS,
  CAMP_FIRE_KIT_ID,
  CAMP_LEAN_TO_ID,
  campDistanceM,
  campStore,
  createCampBonusSample,
  createCampStore,
  DAWN_DAY_FRACTION,
  evaluateCampBonusInto,
  exportCampSnapshot,
  getCamp,
  grantCampItem,
  importCampSnapshot,
  listCamps,
  makeCamp,
  recordBuildingEnclosure,
  SURVIVAL_CAMP_MADE_EVENT,
  setArrivalPoint,
  setSurvivalItemCatalog,
  setSurvivalStartTime,
  setWakePoint,
  stepSurvivalCamps,
  storeItemInCamp,
  takeItemFromCamp,
  timeToDawnS,
  wakePointOf,
} from './index.ts';

function makeRing(
  name = 'camp-test-ring',
  presetKey: 'small' | 'great' | 'orbital' | 'tuned' = 'small',
): RingSpec {
  const base = presets[presetKey];
  if (!base) throw new Error(`missing preset ${presetKey}`);
  return ringSpecFromName(name, base).spec;
}

function makePos(absMeters: number, u = 0, h = 1.7): RingPos {
  const ts0 = Math.floor(absMeters / TILE_BASE_M);
  const s = absMeters - ts0 * TILE_BASE_M;
  return { ts0, s, u, h };
}

const FLAT_GROUND: Ground = {
  heightAt: () => 0,
  sweepCapsule: (_from, to) => ({ hit: false, t: 1, pos: to, normal: [0, 0, 1] }),
};

describe('survival-camps (#5962)', () => {
  afterEach(() => {
    vi.restoreAllMocks();
    stopObs();
  });

  it('stays strictly dormant when ?flags=survival is off and falls back to arrival point', () => {
    const spec = makeRing();
    const arrival = makePos(420, 12, 2);
    const w = createWorld([]);
    setRing(w, spec, arrival, [0, 0]);
    setArrivalPoint(w, arrival);

    const pack = getInventoryPack(w);
    grantCampItem(pack, CAMP_FIRE_KIT_ID, 1);
    grantCampItem(pack, CAMP_LEAN_TO_ID, 1);

    expect(makeCamp(w, arrival)).toBeNull();
    expect(setWakePoint(w, 'camp-1')).toBe(false);
    expect(wakePointOf(w)).toEqual(arrival);
    expect(campStore(w, 'camp-1')).toBeNull();
    expect(listCamps(w)).toEqual([]);
    expect(stepSurvivalCamps(w, 1)).toBe(false);

    const bonus = createCampBonusSample();
    evaluateCampBonusInto(w, arrival, bonus);
    expect(bonus.inside).toBe(false);
    expect(bonus.warmthC).toBe(0);
    expect(bonus.recoveryMultiplier).toBe(1);
    // Does not consume materials while dormant
    expect(countPackItem(pack, CAMP_FIRE_KIT_ID)).toBe(1);
    expect(countPackItem(pack, CAMP_LEAN_TO_ID)).toBe(1);
  });

  it('requires fire-kit + lean-to atomically or built hearth, emits survival.camp_made obs with address & elapsed minutes, and leaves older camps as stores', () => {
    const events: { name: string; data?: Record<string, unknown> }[] = [];
    vi.spyOn(obs, 'event').mockImplementation((name, data) => {
      events.push({ name, data: data as Record<string, unknown> | undefined });
    });

    const spec = makeRing('amber-camp');
    const arrival = makePos(100, 0, 0);
    const w = createWorld([SIM_SURVIVAL_FLAG]);
    setRing(w, spec, { ...arrival, h: 1.7 }, [0, 0]);
    setArrivalPoint(w, arrival);
    setSurvivalStartTime(w, 0);

    expect(wakePointOf(w)).toEqual(arrival);

    const pack = getInventoryPack(w);
    // Partial materials only -> refuses atomically without draining fire-kit
    grantCampItem(pack, CAMP_FIRE_KIT_ID, 1);
    expect(makeCamp(w, makePos(200, 0, 0))).toBeNull();
    expect(countPackItem(pack, CAMP_FIRE_KIT_ID)).toBe(1);

    // Grant lean-to and build first camp at 15 min elapsed
    grantCampItem(pack, CAMP_LEAN_TO_ID, 1);
    grantCampItem(pack, 'trail-ration', 4);
    w.clock.timeS = 900;
    const pos1 = makePos(250, 15, 0);
    const camp1 = makeCamp(w, pos1);
    expect(camp1).toBe('camp-1');
    expect(countPackItem(pack, CAMP_FIRE_KIT_ID)).toBe(0);
    expect(countPackItem(pack, CAMP_LEAN_TO_ID)).toBe(0);

    // First camp auto-becomes active wake point
    expect(wakePointOf(w)).toEqual(pos1);
    expect(getSurvivalState(w).shelterPos).toEqual(pos1);

    // Move rations into camp 1 store
    expect(storeItemInCamp(w, 'camp-1', 'trail-ration', 3)).toEqual({
      ok: true,
      reason: 'ok',
      count: 3,
    });
    expect(countPackItem(pack, 'trail-ration')).toBe(1);

    const store1 = campStore(w, 'camp-1');
    if (!store1) throw new Error('expected camp-1 store');
    expect(store1.maxSlots).toBeGreaterThanOrEqual(16);
    expect(countPackItem(store1, 'trail-ration')).toBe(3);
    expect(store1.weightKg).toBeGreaterThan(0);

    // Build second camp using recorded building enclosure hearth at 32.5 min elapsed
    recordBuildingEnclosure(w, {
      active: true,
      sheltered: true,
      enclosure: 0.9,
      hearthWarmth: 0.85,
      hasBeacon: true,
    });
    w.clock.timeS = 1950;
    const pos2 = makePos(1400, -18, 0);
    const camp2 = makeCamp(w, pos2);
    expect(camp2).toBe('camp-2');
    expect(getCamp(w, 'camp-2')?.source).toBe('hearth');
    const c1Record = getCamp(w, 'camp-1');
    expect(getCamp(w, 'camp-2')?.warmthC).toBeGreaterThan(c1Record ? c1Record.warmthC : 999);

    // Active wake point stays camp-1 until switched via setWakePoint
    expect(wakePointOf(w)).toEqual(pos1);
    expect(setWakePoint(w, 'camp-2')).toBe(true);
    expect(wakePointOf(w)).toEqual(pos2);
    expect(getSurvivalState(w).shelterPos).toEqual(pos2);

    // Respawning moves player to camp-2, while camp-1 still keeps its store intact!
    expect(respawnAtShelter(w)).toBe(true);
    expect(campDistanceM(spec, w.view.pos, pos2)).toBeLessThan(10);
    expect(countPackItem(store1, 'trail-ration')).toBe(3);

    const campEvents = events.filter((e) => e.name === SURVIVAL_CAMP_MADE_EVENT);
    expect(campEvents).toHaveLength(2);
    const e1 = campEvents[0]?.data as {
      campId: string;
      source: string;
      address: string;
      minutesSinceStart: number;
    };
    const e2 = campEvents[1]?.data as typeof e1;
    expect(e1.campId).toBe('camp-1');
    expect(e1.source).toBe('kit');
    expect(e1.minutesSinceStart).toBe(15);
    expect(e1.address).toContain('/r/amber-camp/');
    const parsedAddr = parseAddress(e1.address);
    expect('error' in parsedAddr).toBe(false);
    if (!('error' in parsedAddr)) {
      expect(parsedAddr.ring).toBe('amber-camp');
    }
    expect(e2.campId).toBe('camp-2');
    expect(e2.source).toBe('hearth');
    expect(e2.minutesSinceStart).toBe(32.5);
  });

  it('detects real placed building enclosure hearth parts and rejects O’Neill Option B glass bays', () => {
    const spec = makeRing('build-camp-ring');
    const w = createWorld([SIM_SURVIVAL_FLAG, 'building']);
    const hearthSite = makePos(320, 0, 0);
    setRing(w, spec, { ...hearthSite, h: 1.7 }, [0, 0]);
    setBuildingEnabled(w, true);
    setBuildingGround(w, FLAT_GROUND);

    const pBeacon = placeWorldBuildingPart(w, {
      kind: 'shelter-beacon',
      pos: makePos(320, 0, 0),
    });
    expect(pBeacon.placed).toBe(true);

    const campFromBuilding = makeCamp(w, hearthSite, { survivalElapsedS: 600 });
    expect(campFromBuilding).toBe('camp-1');
    expect(getCamp(w, 'camp-1')?.source).toBe('hearth');

    // O'Neill Option B cylinder glass window strip rejects camp placement
    const baseCyl = cylinderPresets.bandedCylinder;
    const cylSpec: RingSpec = {
      ...ringSpecFromName('oneill-glass', baseCyl).spec,
      ends: 'caps',
      bands: 6,
      generator: 'oneill-banded-v1',
    };
    const wc = createWorld([SIM_SURVIVAL_FLAG]);
    // 3 land+window pairs => fractional band index 0.72/3 sits cleanly inside Option B window strip
    const windowAbsS = cylSpec.circumferenceM * (0.72 / 3);
    const glassPos = makePos(windowAbsS, 0, 0);
    setRing(wc, cylSpec, { ...glassPos, h: 1.7 }, [0, 0]);
    const glassPack = getInventoryPack(wc);
    grantCampItem(glassPack, CAMP_FIRE_KIT_ID, 1);
    grantCampItem(glassPack, CAMP_LEAN_TO_ID, 1);
    expect(makeCamp(wc, glassPos)).toBeNull();
    expect(countPackItem(glassPack, CAMP_FIRE_KIT_ID)).toBe(1);
  });

  it('supports campStore weight/slot bounds, custom @arcward/content catalog items, and snapshot round-trip', () => {
    const spec = makeRing('snap-ring');
    const arrival = makePos(80, 0, 0);
    const w1 = createWorld([SIM_SURVIVAL_FLAG]);
    setRing(w1, spec, arrival, [0, 0]);
    setArrivalPoint(w1, arrival);

    // Custom catalog matching `@arcward/content`'s `loadSurvivalItems()` return shape
    const customCatalog = {
      items: [
        { id: 'fire-kit', kind: 'gear', weightKg: 0.6, maxStack: 2, warmthBoost: 30 },
        { id: 'lean-to', kind: 'part', weightKg: 2.5, maxStack: 2, warmthBoost: 20 },
        { id: 'sun-spice', kind: 'food', weightKg: 1.25, maxStack: 4, nutrition: 35 },
      ],
    };
    setSurvivalItemCatalog(w1, customCatalog);

    const pack1 = getInventoryPack(w1);
    grantCampItem(pack1, CAMP_FIRE_KIT_ID, 2, customCatalog);
    grantCampItem(pack1, CAMP_LEAN_TO_ID, 2, customCatalog);
    grantCampItem(pack1, 'sun-spice', 3, customCatalog);

    const c1 = makeCamp(w1, makePos(200, 10, 0), { storeMaxWeightKg: 5 });
    const c2 = makeCamp(w1, makePos(900, -10, 0), { setAsWakePoint: true });
    expect(c1).toBe('camp-1');
    expect(c2).toBe('camp-2');
    if (!c1) throw new Error('expected c1');

    // Enforce camp store weight cap (maxWeightKg = 5): 3 * 1.25 = 3.75 kg fits, extra 2 * 1.25 doesn't
    expect(storeItemInCamp(w1, c1, 'sun-spice', 3)).toEqual({ ok: true, reason: 'ok', count: 3 });
    expect(storeItemInCamp(w1, c1, 'fire-kit', 1, { fromPack: false })).toEqual({
      ok: true,
      reason: 'ok',
      count: 1,
    });
    expect(storeItemInCamp(w1, c1, 'lean-to', 1, { fromPack: false })).toEqual({
      ok: false,
      reason: 'store-weight-limit',
      count: 0,
    });
    expect(takeItemFromCamp(w1, c1, 'sun-spice', 1)).toEqual({ ok: true, reason: 'ok', count: 1 });
    expect(countPackItem(pack1, 'sun-spice')).toBe(1);
    const store1W1 = campStore(w1, c1);
    if (!store1W1) throw new Error('expected store1');
    expect(countPackItem(store1W1, 'sun-spice')).toBe(2);

    // Save & reload onto fresh World
    const rawSnap = JSON.parse(JSON.stringify(exportCampSnapshot(w1))) as unknown;

    const w2 = createWorld([SIM_SURVIVAL_FLAG]);
    setRing(w2, spec, arrival, [0, 0]);
    setSurvivalItemCatalog(w2, customCatalog);
    expect(importCampSnapshot(w2, rawSnap)).toBe(true);

    expect(listCamps(w2)).toHaveLength(2);
    expect(wakePointOf(w2)).toEqual(makePos(900, -10, 0));
    expect(getSurvivalState(w2).shelterPos).toEqual(makePos(900, -10, 0));
    const reloadedStore1 = campStore(w2, 'camp-1');
    if (!reloadedStore1) throw new Error('expected reloaded store');
    expect(countPackItem(reloadedStore1, 'sun-spice')).toBe(2);
    expect(countPackItem(reloadedStore1, 'fire-kit')).toBe(1);
    expect(reloadedStore1.weightKg).toBeCloseTo(3.1, 3);

    // Next camp gets monotonic ID camp-3 (no collision)
    const pack2 = getInventoryPack(w2);
    grantCampItem(pack2, CAMP_FIRE_KIT_ID, 1, customCatalog);
    grantCampItem(pack2, CAMP_LEAN_TO_ID, 1, customCatalog);
    expect(makeCamp(w2, makePos(1500, 0, 0))).toBe('camp-3');

    // Corrupt / wrong ring / prototype-polluting snapshots rejected cleanly
    expect(importCampSnapshot(w2, null)).toBe(false);
    expect(importCampSnapshot(w2, { v: 99, camps: [] })).toBe(false);
    expect(importCampSnapshot(w2, { v: 1, ringKey: 'wrong-ring-key', camps: [] })).toBe(false);
    const evilSnap = JSON.parse(
      '{"v":1,"camps":[{"id":"__proto__","pos":{"ts0":0,"s":0,"u":0,"h":0}}]}',
    );
    expect(importCampSnapshot(w2, evilSnap)).toBe(true);
    expect(listCamps(w2)).toHaveLength(0);

    // Pure createCampStore check
    const standalone = createCampStore(4, 10);
    expect(standalone.maxSlots).toBe(4);
    expect(standalone.maxWeightKg).toBe(10);
  });

  it('applies warmth & recovery bonus inside camp radius and clears per-ring state on ring switch', () => {
    const specA = makeRing('ring-a');
    const specB = makeRing('ring-b');
    const campPos = makePos(specA.circumferenceM - 4, 0, 0); // right near seam!
    const w = createWorld([SIM_SURVIVAL_FLAG]);
    setRing(w, specA, makePos(2, 0, 1.7), [0, 0]); // wrapped distance = 6 m < 14 m radius!

    const pack = getInventoryPack(w);
    grantCampItem(pack, CAMP_FIRE_KIT_ID, 1);
    grantCampItem(pack, CAMP_LEAN_TO_ID, 1);
    expect(makeCamp(w, campPos, { radiusM: 14, warmthC: 16 })).toBe('camp-1');

    const bonus = createCampBonusSample();
    evaluateCampBonusInto(w, makePos(2, 0, 0), bonus);
    expect(bonus.inside).toBe(true);
    expect(bonus.campId).toBe('camp-1');
    expect(bonus.sheltered).toBe(true);
    expect(bonus.distanceM).toBeCloseTo(6, 5);
    expect(bonus.warmthC).toBeGreaterThanOrEqual(16);

    const st = getSurvivalState(w);
    st.warmth = 20;
    st.health = 70;
    st.hazards.chilled = true;
    expect(stepSurvivalCamps(w, 2)).toBe(true);
    expect(st.warmth).toBeGreaterThan(20);
    expect(st.health).toBeGreaterThan(70);
    expect(st.sheltered).toBe(true);

    // Move outside radius -> no camp bonus
    w.view.pos = makePos(40, 0, 1.7);
    evaluateCampBonusInto(w, w.view.pos, bonus);
    expect(bonus.inside).toBe(false);
    expect(stepSurvivalCamps(w, 1)).toBe(false);

    // Ring switch resets per-ring camps and wakes back to arrival fallback
    setRing(w, specB, makePos(0, 0, 1.7), [0, 0]);
    expect(listCamps(w)).toEqual([]);
    expect(wakePointOf(w, makePos(5, 0, 0))).toEqual(makePos(5, 0, 0));
  });

  it('computes accurate timeToDawnS across light schemes, times of day, and zero-day edge cases', () => {
    for (const presetKey of ['small', 'great', 'orbital', 'tuned'] as const) {
      const spec = makeRing(`dawn-${presetKey}`, presetKey);
      const dayS = dayLengthS(spec);
      const pos = makePos(spec.circumferenceM * 0.37, 0, 0);
      const pS = absS(pos);

      const tMidnight = timeForDayFraction(spec, pS, 0);
      const tPreDawn = timeForDayFraction(spec, pS, 0.2);
      const tDawn = timeForDayFraction(spec, pS, DAWN_DAY_FRACTION);
      const tNoon = timeForDayFraction(spec, pS, 0.5);
      const tDusk = timeForDayFraction(spec, pS, 0.75);

      expect(timeToDawnS(spec, tDawn, pos)).toBeCloseTo(0, 4);
      expect(timeToDawnS(spec, tMidnight, pos)).toBeCloseTo(0.25 * dayS, 2);
      expect(timeToDawnS(spec, tPreDawn, pos)).toBeCloseTo(0.05 * dayS, 2);
      expect(timeToDawnS(spec, tNoon, pos)).toBeCloseTo(0.75 * dayS, 2);
      expect(timeToDawnS(spec, tDusk, pos)).toBeCloseTo(0.5 * dayS, 2);

      // Advancing nowS by timeToDawnS reaches dayFraction 0.25
      for (const tNow of [tMidnight, tPreDawn, tNoon, tDusk, -1234.5]) {
        const dt = timeToDawnS(spec, tNow, pos);
        expect(dt).toBeGreaterThanOrEqual(0);
        expect(dt).toBeLessThan(dayS);
        const reached = floorMod(dayFractionAt(spec, pS, tNow + dt), 1);
        const distFromDawn = Math.min(
          Math.abs(reached - DAWN_DAY_FRACTION),
          1 - Math.abs(reached - DAWN_DAY_FRACTION),
        );
        expect(distFromDawn).toBeLessThan(1e-6);
      }
    }

    // Degenerate zero-day spec returns finite 0
    const zeroDaySpec: RingSpec = {
      ...makeRing('zero-day'),
      light: {
        kind: 'artificial',
        artificial: { kind: 'axis-line', dayLengthS: 0, phase: 0, condition: 1 },
      },
    };
    expect(timeToDawnS(zeroDaySpec, 100, makePos(0, 0, 0))).toBe(0);
  });

  it('meets < 0.02 ms per-tick camp lookup budget with 50 camps via measureBudget', async () => {
    const spec = makeRing('perf-ring', 'great');
    const w = createWorld([SIM_SURVIVAL_FLAG]);
    setRing(w, spec, makePos(0, 0, 1.7), [0, 0]);

    for (let i = 0; i < 50; i++) {
      makeCamp(w, makePos(i * 1_000_000, (i % 5) * 10, 0), { builtHearth: true });
    }
    expect(listCamps(w)).toHaveLength(50);

    const probePos = makePos(25_000_000 + 3, 0, 0);
    const out = createCampBonusSample();
    const BATCH = 100;
    const measurement = await measureBudget(
      () => {
        for (let i = 0; i < BATCH; i++) {
          evaluateCampBonusInto(w, probePos, out);
        }
      },
      { rounds: 5, pauseMs: 4 },
    );

    const perLookupMs = measurement.ms / BATCH;
    const normPerLookupMs = measurement.normalisedMs / BATCH;
    expect(out.inside).toBe(true);
    expect(out.campId).toBe('camp-26');
    expect(perLookupMs).toBeLessThan(BUDGET_CAMP_LOOKUP_MS);
    expect(normPerLookupMs).toBeLessThan(BUDGET_CAMP_LOOKUP_MS * 10);
    console.info(
      `[sim-survival-camps] 50-camp lookup raw=${(perLookupMs * 1000).toFixed(3)}us norm=${(normPerLookupMs * 1000).toFixed(3)}us (factor=${measurement.runnerFactor.toFixed(2)}, budget=${BUDGET_CAMP_LOOKUP_MS * 1000}us)`,
    );
  });
});
