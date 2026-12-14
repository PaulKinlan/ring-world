import { readdirSync, readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { type RingPos, type RingSpec, TILE_BASE_M, type Water } from '@arcward/core';
import { obs, stopObs } from '@arcward/obs';
import { measureBudget } from '@arcward/perfkit';
import { presets, ringSpecFromName } from '@arcward/ringspec';
import { type Edibility, ringEdibility, waterSafetyAt } from '@arcward/worldgen';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { ringNowS } from '../clock/public.ts';
import { createWorld, setRing, type World } from '../core/public.ts';
import {
  countPackItem,
  craftPackRecipe,
  getInventoryItemDef,
  getInventoryPack,
  getInventoryRecipeDef,
  grantPackItem,
  INVENTORY_RECIPES,
  resolveDugMaterialItemId,
  salvageBuildersRuins,
} from '../inventory/public.ts';
import { getSurvivalState, SIM_SURVIVAL_FLAG } from '../survival/public.ts';
import { makeCamp, setSurvivalStartTime } from '../survival-camps/public.ts';
import { getTransitRelayState } from '../transit/public.ts';
import { setWorldWater } from '../water/state.ts';
import {
  BUDGET_LADDER_TICK_MS,
  drink,
  eat,
  grantArrivalKit,
  ladderProgress,
  ladderStepOf,
  registerSurvivalContentCatalog,
  repairTransitStation,
  resetSurvivalContentCatalog,
  SURVIVAL_ILL_EVENT,
  SURVIVAL_LADDER,
  SURVIVAL_LADDER_STEP_EVENT,
  type SurvivalContentCatalogLike,
  type SurvivalContentItemLike,
  type SurvivalContentRecipeLike,
  stepSurvivalLadder,
  survivalIllness,
  transitStationUsable,
} from './public.ts';

// The real survival content (`packages/content/src/survival-items`), read as data. `@arcward/sim`
// may not import `@arcward/content` (layer rule), so the host passes `loadSurvivalItems()` at boot;
// reading the same JSON here keeps the adapter honest against the files that ship.
const CONTENT_DIR = join(
  dirname(fileURLToPath(import.meta.url)),
  '../../../content/src/survival-items',
);

function readJsonDir<T>(sub: string): T[] {
  const dir = join(CONTENT_DIR, sub);
  return readdirSync(dir)
    .filter((f) => f.endsWith('.json'))
    .sort()
    .map((f) => JSON.parse(readFileSync(join(dir, f), 'utf8')) as T);
}

const CONTENT: SurvivalContentCatalogLike = {
  items: readJsonDir<SurvivalContentItemLike>('items'),
  recipes: readJsonDir<SurvivalContentRecipeLike>('recipes'),
};

function makeRing(name = 'ladder-test-ring'): RingSpec {
  const base = presets.small;
  if (!base) throw new Error('missing small preset');
  return ringSpecFromName(name, base).spec;
}

function makePos(absMeters: number, u = 0, h = 1.7): RingPos {
  const ts0 = Math.floor(absMeters / TILE_BASE_M);
  return { ts0, s: absMeters - ts0 * TILE_BASE_M, u, h };
}

function survivalWorld(spec = makeRing(), pos = makePos(1000)): World {
  const w = createWorld([SIM_SURVIVAL_FLAG]);
  setRing(w, spec, pos, [0, 0]);
  return w;
}

function grant(w: World, itemId: string, count = 1): void {
  const res = grantPackItem(getInventoryPack(w), itemId, count, true);
  expect(res.granted, `grant ${itemId}`).toBe(count);
}

function captureEvents(): { name: string; data: Record<string, unknown> }[] {
  const events: { name: string; data: Record<string, unknown> }[] = [];
  vi.spyOn(obs, 'event').mockImplementation((name, data) => {
    events.push({ name, data: (data ?? {}) as Record<string, unknown> });
  });
  return events;
}

const SPECIES_RING_NAMES = ['ladder-food-a', 'ladder-food-b', 'ladder-food-c', 'ladder-food-d'];

/** Finds a ring and species whose edibility matches `pred` (rings differ in their tree of life). */
function findSpecies(pred: (e: Edibility) => boolean): {
  spec: RingSpec;
  id: string;
  e: Edibility;
} {
  for (const name of SPECIES_RING_NAMES) {
    const spec = makeRing(name);
    for (const [id, e] of ringEdibility(spec).bySpecies) {
      if (e.part !== 'none' && e.food > 0 && pred(e)) return { spec, id, e };
    }
  }
  throw new Error('no species matched');
}

const dryWater: Water = {
  waterAt: () => ({ kind: 'none', surfaceM: Number.NaN, depthM: 0, flowS: 0, flowU: 0 }),
};
const lakeWater: Water = {
  waterAt: () => ({ kind: 'lake', surfaceM: 1, depthM: 2, flowS: 0, flowU: 0 }),
};

describe('survival-ladder (#5966)', () => {
  afterEach(() => {
    resetSurvivalContentCatalog();
    vi.restoreAllMocks();
    stopObs();
  });

  it('stays dormant without ?flags=survival', () => {
    const events = captureEvents();
    const w = createWorld([]);
    setRing(w, makeRing(), makePos(500), [0, 0]);
    expect(stepSurvivalLadder(w)).toBe(false);
    expect(ladderStepOf(w)).toBe(1);
    expect(ladderProgress(w).active).toBe(false);
    expect(grantArrivalKit(w)).toBe(0);
    expect(eat(w, 'anything').reason).toBe('inactive');
    expect(drink(w, { safety: 'safe' }).reason).toBe('inactive');
    expect(repairTransitStation(w, 'st-1').reason).toBe('inactive');
    expect(transitStationUsable(w, 'st-1')).toBe(true);
    expect(events.filter((e) => e.name === SURVIVAL_LADDER_STEP_EVENT)).toHaveLength(0);
  });

  describe('catalog adapter over content data', () => {
    it('adapts every shipped content item and recipe onto the pack', () => {
      expect(CONTENT.items.length).toBeGreaterThanOrEqual(20);
      const reg = registerSurvivalContentCatalog(CONTENT);
      expect(reg.items).toBe(CONTENT.items.length);
      expect(reg.recipes).toBe(CONTENT.recipes?.length);
      expect(INVENTORY_RECIPES.map((r) => r.id).sort()).toEqual(
        (CONTENT.recipes ?? []).map((r) => r.id).sort(),
      );
      const kinds = Object.fromEntries(
        [
          'foraged-fruit',
          'wood',
          'fibre',
          'rock',
          'salvage',
          'builder-part',
          'flask',
          'fire-kit',
        ].map((id) => [id, getInventoryItemDef(id)?.kind]),
      );
      expect(kinds).toEqual({
        'foraged-fruit': 'flora',
        wood: 'flora',
        fibre: 'flora',
        rock: 'terrain',
        salvage: 'salvage',
        'builder-part': 'salvage',
        flask: 'ration',
        'fire-kit': 'gear',
      });
      const fruit = getInventoryItemDef('foraged-fruit');
      expect(fruit).toMatchObject({ label: 'Foraged Fruit', unitWeightKg: 0.3, maxStack: 12 });
      expect(fruit?.edibleNutrition).toBe(24);
      expect(getInventoryRecipeDef('fire-kit')?.station).toBe('hand');
      expect(getInventoryRecipeDef('filter-canteen')?.station).toBe('shelter');
      expect(getInventoryRecipeDef('station-repair-kit')?.station).toBe('shelter');
      expect(resolveDugMaterialItemId('stone')).toBe('rock');
      expect(resolveDugMaterialItemId('granite')).toBe('rock');
      // Built-ins the content does not name stay, so old saves still load.
      expect(getInventoryItemDef('native-fruit')).toBeDefined();
      expect(getInventoryRecipeDef('hand-rope-coil')).toBeUndefined();
    });

    it('rejects malformed content and resets to the built-ins', () => {
      const before = INVENTORY_RECIPES.map((r) => r.id);
      expect(registerSurvivalContentCatalog({ items: [] })).toEqual({ items: 0, recipes: 0 });
      expect(registerSurvivalContentCatalog(null as unknown as SurvivalContentCatalogLike)).toEqual(
        { items: 0, recipes: 0 },
      );
      expect(INVENTORY_RECIPES.map((r) => r.id)).toEqual(before);
      const reg = registerSurvivalContentCatalog({
        items: [
          { id: 'good', kind: 'material', weightKg: 1, maxStack: 4 },
          { id: '__proto__', kind: 'material', weightKg: 1, maxStack: 4 },
          { id: 'heavy', kind: 'material', weightKg: 5000, maxStack: 4 },
          { id: 'nostack', kind: 'material', weightKg: 1, maxStack: 0 },
        ],
        recipes: [
          { id: 'ok', needs: [{ item: 'good', count: 2 }], at: 'hands', makes: 'good', count: 1 },
          {
            id: 'ghost',
            needs: [{ item: 'missing', count: 1 }],
            at: 'hands',
            makes: 'good',
            count: 1,
          },
          {
            id: 'where',
            needs: [{ item: 'good', count: 1 }],
            at: 'orbit',
            makes: 'good',
            count: 1,
          },
        ],
      });
      expect(reg).toEqual({ items: 1, recipes: 1 });
      resetSurvivalContentCatalog();
      expect(INVENTORY_RECIPES.map((r) => r.id)).toEqual(before);
      expect(getInventoryItemDef('good')).toBeUndefined();
      expect(resolveDugMaterialItemId('stone')).toBe('stone');
    });

    it('crafts from content recipes at the right station', () => {
      registerSurvivalContentCatalog(CONTENT);
      const w = survivalWorld();
      const pack = getInventoryPack(w);
      grant(w, 'wood', 2);
      grant(w, 'fibre', 2);
      grant(w, 'rock', 1);
      expect(craftPackRecipe(pack, 'fire-kit', false)).toMatchObject({ crafted: true });
      expect(countPackItem(pack, 'fire-kit')).toBe(1);
      expect(countPackItem(pack, 'wood')).toBe(0);

      grant(w, 'flask', 1);
      grant(w, 'sand', 2);
      grant(w, 'clay', 1);
      grant(w, 'fibre', 2);
      expect(craftPackRecipe(pack, 'filter-canteen', false).reason).toBe('requires-shelter');
      expect(craftPackRecipe(pack, 'filter-canteen', true)).toMatchObject({ crafted: true });
      expect(countPackItem(pack, 'filter-canteen')).toBe(1);
      expect(countPackItem(pack, 'flask')).toBe(0);
    });
  });

  it('climbs the six rungs in order, latched, with one event per rung', () => {
    registerSurvivalContentCatalog(CONTENT);
    const events = captureEvents();
    const w = survivalWorld();
    const pack = getInventoryPack(w);
    setSurvivalStartTime(w, ringNowS(w.clock) - 600);

    expect(ladderStepOf(w)).toBe(1);
    expect(grantArrivalKit(w)).toBe(3);
    expect(grantArrivalKit(w)).toBe(0);
    expect(countPackItem(pack, 'flask')).toBe(1);
    expect(countPackItem(pack, 'trail-ration')).toBe(2);

    // A suit found early does not skip rungs.
    grant(w, 'suit-helmet');
    expect(stepSurvivalLadder(w)).toBe(false);
    expect(ladderStepOf(w)).toBe(1);

    expect(makeCamp(w, makePos(1000), { builtHearth: true })).not.toBeNull();
    expect(stepSurvivalLadder(w)).toBe(true);
    expect(ladderStepOf(w)).toBe(2);

    grant(w, 'survey-lens');
    expect(ladderStepOf(w)).toBe(3);

    expect(salvageBuildersRuins(w, 'salvage', 1).granted).toBe(1);
    expect(ladderStepOf(w)).toBe(4);

    // S4: a station needs a kit before first use in survival.
    expect(transitStationUsable(w, 'hub-7')).toBe(false);
    expect(repairTransitStation(w, 'hub-7').reason).toBe('needs-kit');
    expect(ladderStepOf(w)).toBe(4);
    grant(w, 'station-repair-kit');
    expect(repairTransitStation(w, 'hub-7')).toEqual({
      ok: true,
      reason: 'ok',
      kitItemId: 'station-repair-kit',
    });
    expect(countPackItem(pack, 'station-repair-kit')).toBe(0);
    expect(transitStationUsable(w, 'hub-7')).toBe(true);
    expect(getTransitRelayState(w, 'hub-7').stage).toBe('online');
    expect(repairTransitStation(w, 'hub-7').reason).toBe('already-repaired');

    // The suit held since rung 1 counts as soon as rung 5 is met.
    expect(ladderStepOf(w)).toBe(6);

    const steps = events.filter((e) => e.name === SURVIVAL_LADDER_STEP_EVENT);
    expect(steps.map((e) => e.data.step)).toEqual([1, 2, 3, 4, 5, 6]);
    expect(steps.map((e) => e.data.id)).toEqual(SURVIVAL_LADDER.map((d) => d.id));
    for (const e of steps) {
      expect(e.data.minutesInSurvival).toBeGreaterThanOrEqual(10);
      expect(e.data.minutesInSurvival).toBeLessThan(11);
    }

    // Latched: losing the gear never lowers the rung, and no event repeats.
    pack.slots.length = 0;
    expect(stepSurvivalLadder(w)).toBe(false);
    expect(ladderStepOf(w)).toBe(6);
    const progress = ladderProgress(w);
    expect(progress.step).toBe(6);
    expect(progress.next).toBeNull();
    expect(progress.steps.every((s) => s.done && s.reachedAtMinutes !== null)).toBe(true);
    expect(progress.repairedStations).toBe(1);
    expect(events.filter((e) => e.name === SURVIVAL_LADDER_STEP_EVENT)).toHaveLength(6);
  });

  it('uses each rung item id from content at that ladder step', () => {
    const byId = new Map(CONTENT.items.map((i) => [i.id, i]));
    for (const def of SURVIVAL_LADDER) {
      for (const id of def.items) {
        const item = byId.get(id);
        if (!item) continue; // legacy built-in ids kept for old packs
        expect(item.ladderStep, id).toBe(def.step);
      }
    }
  });

  describe('native food', () => {
    it('safe food feeds fully and does not make you ill', () => {
      const { spec, id, e } = findSpecies((x) => x.risk === 0 && !x.needsCooking);
      const w = survivalWorld(spec);
      const st = getSurvivalState(w);
      st.nutrition = 20;
      const res = eat(w, id);
      expect(res).toMatchObject({ ok: true, reason: 'ok', risk: 0, ill: false, part: e.part });
      expect(res.nutritionGain).toBeCloseTo(e.food * 100, 5);
      expect(st.nutrition).toBeCloseTo(Math.min(100, 20 + e.food * 100), 5);
      expect(survivalIllness(w).ill).toBe(false);
    });

    it('risky food makes you ill but never kills', () => {
      const events = captureEvents();
      const { spec, id } = findSpecies((x) => x.risk === 2);
      const w = survivalWorld(spec);
      const st = getSurvivalState(w);
      st.health = 30;
      st.hydration = 12;
      st.nutrition = 11;
      const res = eat(w, id, { cooked: true });
      expect(res).toMatchObject({ ok: true, risk: 2, ill: true, nutritionGain: 0 });
      expect(st.health).toBeGreaterThanOrEqual(25);
      expect(st.hydration).toBeGreaterThanOrEqual(10);
      expect(st.nutrition).toBeGreaterThanOrEqual(10);
      expect(st.needsRespawn).toBe(false);
      expect(survivalIllness(w)).toMatchObject({ ill: true, severity: 2 });
      expect(events.some((e) => e.name === SURVIVAL_ILL_EVENT && e.data.cause === 'food')).toBe(
        true,
      );

      // Eating poison again at rock bottom still cannot kill.
      st.health = 3;
      eat(w, id, { cooked: true });
      expect(st.health).toBe(3);
      expect(st.needsRespawn).toBe(false);
    });

    it('an upset stomach feeds half, and raw food that needs cooking is one step riskier', () => {
      const mild = findSpecies((x) => x.risk === 1 && !x.needsCooking);
      const w1 = survivalWorld(mild.spec);
      const r1 = eat(w1, mild.id);
      expect(r1).toMatchObject({ ok: true, risk: 1, ill: true });
      expect(r1.nutritionGain).toBeCloseTo(mild.e.food * 50, 5);

      const cook = findSpecies((x) => x.risk === 0 && x.needsCooking);
      const w2 = survivalWorld(cook.spec);
      expect(eat(w2, cook.id, { cooked: false })).toMatchObject({ risk: 1, ill: true });
      const w3 = survivalWorld(cook.spec);
      expect(eat(w3, cook.id, { cooked: true })).toMatchObject({ risk: 0, ill: false });
    });

    it('cooks at a camp fire by default', () => {
      const cook = findSpecies((x) => x.risk === 0 && x.needsCooking);
      const w = survivalWorld(cook.spec, makePos(2000));
      expect(eat(w, cook.id).cooked).toBe(false);
      makeCamp(w, makePos(2000), { builtHearth: true });
      expect(eat(w, cook.id)).toMatchObject({ cooked: true, risk: 0 });
    });

    it('refuses things that are not food', () => {
      const w = survivalWorld();
      expect(eat(w, 'no-such-species').reason).toBe('not-food');
      expect(eat(w, '').reason).toBe('not-food');
    });
  });

  describe('water', () => {
    it('safe water quenches; salt water is refused', () => {
      const w = survivalWorld();
      const st = getSurvivalState(w);
      st.hydration = 20;
      expect(drink(w, { safety: 'safe' })).toMatchObject({ ok: true, ill: false, filtered: false });
      expect(st.hydration).toBe(55);
      expect(drink(w, { safety: 'salt' })).toMatchObject({ ok: false, reason: 'salt' });
      expect(st.hydration).toBe(55);
      expect(survivalIllness(w).ill).toBe(false);
    });

    it('doubtful water needs the filter canteen; foul water is never fully safe', () => {
      registerSurvivalContentCatalog(CONTENT);
      const w = survivalWorld();
      expect(drink(w, { safety: 'filter' })).toMatchObject({
        ok: true,
        ill: true,
        filtered: false,
      });
      expect(survivalIllness(w).severity).toBe(1);

      const w2 = survivalWorld();
      grant(w2, 'filter-canteen');
      expect(drink(w2, { safety: 'filter' })).toMatchObject({
        ok: true,
        ill: false,
        filtered: true,
      });
      expect(drink(w2, { safety: 'foul' })).toMatchObject({ ok: true, ill: true, filtered: true });
      expect(survivalIllness(w2).severity).toBe(1);

      const w3 = survivalWorld();
      getSurvivalState(w3).health = 26;
      expect(drink(w3, { safety: 'foul' })).toMatchObject({ ok: true, ill: true });
      expect(survivalIllness(w3).severity).toBe(2);
      expect(getSurvivalState(w3).health).toBe(25);
      expect(getSurvivalState(w3).needsRespawn).toBe(false);
    });

    it('reads the water class at the player, and refuses dry ground', () => {
      const w = survivalWorld();
      setWorldWater(w, dryWater);
      expect(drink(w)).toMatchObject({ ok: false, reason: 'no-water', safety: null });

      setWorldWater(w, lakeWater);
      const pos = w.view.pos;
      const expected = waterSafetyAt(w.ring as RingSpec, pos.ts0 * TILE_BASE_M + pos.s, pos.u);
      const res = drink(w);
      expect(res.safety).toBe(expected);
      expect(res.ok).toBe(expected !== 'salt');
    });
  });

  it(`steps the ladder in under ${BUDGET_LADDER_TICK_MS} ms per tick`, async () => {
    registerSurvivalContentCatalog(CONTENT);
    const w = survivalWorld();
    makeCamp(w, makePos(1000), { builtHearth: true });
    grant(w, 'survey-lens');
    for (const id of ['wood', 'fibre', 'clay', 'sand', 'soil', 'trail-ration', 'flask', 'torch']) {
      grant(w, id);
    }
    expect(ladderStepOf(w)).toBe(3); // worst steady case: rung 4 is checked every tick
    const BATCH = 1000;
    const m = await measureBudget(
      () => {
        for (let i = 0; i < BATCH; i++) stepSurvivalLadder(w);
      },
      { rounds: 5, pauseMs: 4 },
    );
    const perTickMs = m.ms / BATCH;
    const normPerTickMs = m.normalisedMs / BATCH;
    expect(perTickMs).toBeLessThan(BUDGET_LADDER_TICK_MS);
    expect(normPerTickMs).toBeLessThan(BUDGET_LADDER_TICK_MS * 10);
    console.info(
      `[sim-survival-ladder] step raw=${(perTickMs * 1000).toFixed(3)}us norm=${(normPerTickMs * 1000).toFixed(3)}us (factor=${m.runnerFactor.toFixed(2)}, budget=${BUDGET_LADDER_TICK_MS * 1000}us)`,
    );
  });
});
