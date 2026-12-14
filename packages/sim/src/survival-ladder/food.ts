// Native food and water for survival (task sim-survival-ladder, #5966; design 75 section 4).
// What a species gives and how risky it is come from the ring's tree of life (`edibilityOf`);
// water from `waterSafetyAt`. Risky food and doubtful water make the player ill, which costs
// some water, food and health but is floored so that it never kills by itself.
import { absS } from '@arcward/core';
import { obs } from '@arcward/obs';
import { type EdiblePart, edibilityOf, type WaterSafety, waterSafetyAt } from '@arcward/worldgen';
import type { World } from '../core/types.ts';
import { getSurvivalContentItem } from '../inventory/catalog.ts';
import { countPackItem } from '../inventory/pack.ts';
import { getInventoryPack } from '../inventory/system.ts';
import { computeAlertLevel } from '../survival/model.ts';
import {
  consumeNativeFood,
  drinkFreshwater,
  getSurvivalState,
  survivalEnabled,
} from '../survival/system.ts';
import { DEFAULT_SURVIVAL_TUNING } from '../survival/tuning.ts';
import { createCampBonusSample, evaluateCampBonusInto } from '../survival-camps/camps.ts';
import { activeWater, getWaterState, isSurfaceWater } from '../water/state.ts';
import { getLadderRuntime, type LadderRuntime, ladderNowS } from './runtime.ts';
import {
  LADDER_FILTER_CANTEEN_ID,
  SURVIVAL_ILL_EVENT,
  type SurvivalDrinkOptions,
  type SurvivalDrinkResult,
  type SurvivalEatOptions,
  type SurvivalEatResult,
  type SurvivalIllness,
} from './types.ts';

/** `Edibility.food` is in meals (`1` is one full meal); needs run `0..100`. */
const FULL_MEAL_NUTRITION = 100;
/** Water in a serving by edible part, used when content has no `foraged-<part>` item. */
const DEFAULT_PART_HYDRATION: Readonly<Record<EdiblePart, number>> = {
  fruit: 10,
  leaf: 6,
  root: 4,
  resin: 2,
  'animal-product': 4,
  none: 0,
};
/** One drink, the same as `drinkFreshwater`'s default. */
const DRINK_HYDRATION = 35;
/** How long illness lasts by severity, seconds of game time. */
const ILL_DURATION_S = [0, 180, 420] as const;
/** Illness never pushes a need below this, so it cannot start the empty-need health fall. */
const ILL_NEED_FLOOR = 10;
/** Illness never pushes health below this. */
const ILL_HEALTH_FLOOR = 25;
const ILL_HYDRATION_COST = [0, 8, 15] as const;
const ILL_NUTRITION_COST = [0, 0, 10] as const;
const ILL_HEALTH_COST = [0, 0, 20] as const;
const WATER_SAFETY = new Set<WaterSafety>(['safe', 'filter', 'salt', 'foul']);

const scratchCamp = createCampBonusSample();

function lowerTo(value: number, cost: number, floor: number): number {
  const v = Number.isFinite(value) ? value : 0;
  return v > floor ? Math.max(floor, v - cost) : v;
}

function currentSeverity(world: World, rt: LadderRuntime): 0 | 1 | 2 {
  return rt.illSeverity > 0 && ladderNowS(world) < rt.illUntilS ? rt.illSeverity : 0;
}

function makeIll(world: World, rt: LadderRuntime, severity: 1 | 2, cause: 'food' | 'water'): void {
  const now = ladderNowS(world);
  const sev = Math.max(currentSeverity(world, rt), severity) as 1 | 2;
  rt.illSeverity = sev;
  rt.illUntilS = Math.max(rt.illUntilS, now + ILL_DURATION_S[severity]);
  const st = getSurvivalState(world);
  st.hydration = lowerTo(st.hydration, ILL_HYDRATION_COST[severity], ILL_NEED_FLOOR);
  st.nutrition = lowerTo(st.nutrition, ILL_NUTRITION_COST[severity], ILL_NEED_FLOOR);
  st.health = lowerTo(st.health, ILL_HEALTH_COST[severity], ILL_HEALTH_FLOOR);
  st.hazards.dehydrated = st.hydration <= DEFAULT_SURVIVAL_TUNING.warningThreshold;
  st.hazards.hungry = st.nutrition <= DEFAULT_SURVIVAL_TUNING.warningThreshold;
  st.alert = computeAlertLevel(st, DEFAULT_SURVIVAL_TUNING);
  obs.event(SURVIVAL_ILL_EVENT, { cause, severity: sev });
}

/** Current illness: severity and seconds left. */
export function survivalIllness(world: World): SurvivalIllness {
  if (!world || typeof world !== 'object') return { ill: false, severity: 0, remainingS: 0 };
  const rt = getLadderRuntime(world);
  const severity = currentSeverity(world, rt);
  return {
    ill: severity > 0,
    severity,
    remainingS: severity > 0 ? Math.max(0, rt.illUntilS - ladderNowS(world)) : 0,
  };
}

function partHydration(part: EdiblePart): number {
  const fromContent = getSurvivalContentItem(`foraged-${part}`)?.hydration;
  return typeof fromContent === 'number' && Number.isFinite(fromContent) && fromContent >= 0
    ? fromContent
    : DEFAULT_PART_HYDRATION[part];
}

function atFire(world: World): boolean {
  if (!world.ring) return false;
  evaluateCampBonusInto(world, world.view.pos, scratchCamp);
  return scratchCamp.inside;
}

function eatFail(
  reason: SurvivalEatResult['reason'],
  speciesId: string,
  part: EdiblePart = 'none',
): SurvivalEatResult {
  return {
    ok: false,
    reason,
    speciesId,
    part,
    risk: 0,
    cooked: false,
    ill: false,
    nutritionGain: 0,
    hydrationGain: 0,
  };
}

/**
 * Eats one serving of a native species. Safe food feeds fully; risk 1 (upsets the stomach) feeds
 * half and makes the player ill; risk 2 (poisonous) feeds nothing and makes them ill for longer.
 * Food that needs cooking is one step riskier eaten raw; inside a camp it counts as cooked. Being
 * ill already halves what any food gives. Never kills by itself.
 */
export function eat(world: World, speciesId: string, opts?: SurvivalEatOptions): SurvivalEatResult {
  const id = typeof speciesId === 'string' ? speciesId : '';
  if (!world || typeof world !== 'object' || !survivalEnabled(world))
    return eatFail('inactive', id);
  if (getSurvivalState(world).needsRespawn) return eatFail('incapacitated', id);
  const ring = world.ring;
  if (!ring) return eatFail('no-ring', id);
  const e = id ? edibilityOf(ring, id) : null;
  if (!e || e.part === 'none' || !(e.food > 0)) return eatFail('not-food', id, e?.part);
  const cooked = typeof opts?.cooked === 'boolean' ? opts.cooked : atFire(world);
  const risk = (e.needsCooking && !cooked ? Math.min(2, e.risk + 1) : e.risk) as 0 | 1 | 2;
  const rt = getLadderRuntime(world);
  const keep = (risk === 0 ? 1 : risk === 1 ? 0.5 : 0) * (currentSeverity(world, rt) > 0 ? 0.5 : 1);
  const nutritionGain = Math.round(e.food * FULL_MEAL_NUTRITION * keep * 100) / 100;
  const hydrationGain = Math.round(partHydration(e.part) * keep * 100) / 100;
  consumeNativeFood(world, nutritionGain, hydrationGain);
  if (risk > 0) makeIll(world, rt, risk as 1 | 2, 'food');
  return {
    ok: true,
    reason: 'ok',
    speciesId: id,
    part: e.part,
    risk,
    cooked,
    ill: risk > 0,
    nutritionGain,
    hydrationGain,
  };
}

function waterPresentAtPlayer(world: World): boolean {
  if (isSurfaceWater(getWaterState(world).kind)) return true;
  const pos = world.view.pos;
  const src = activeWater(world);
  if (!src || !Number.isFinite(pos.ts0) || !Number.isFinite(pos.s) || !Number.isFinite(pos.u)) {
    return false;
  }
  try {
    const sample = src.waterAt(pos.ts0, pos.s, pos.u);
    return sample.kind !== 'none' && Number.isFinite(sample.depthM) && sample.depthM > 0;
  } catch {
    return false;
  }
}

function drinkResult(
  ok: boolean,
  reason: SurvivalDrinkResult['reason'],
  safety: WaterSafety | null,
  filtered = false,
  ill = false,
  hydrationGain = 0,
): SurvivalDrinkResult {
  return { ok, reason, safety, filtered, ill, hydrationGain };
}

/**
 * Drinks the water at the player (or of the class given). `safe` water quenches; `salt` is refused;
 * `filter` water is safe through a filter canteen and upsets the stomach without one; `foul` water
 * upsets the stomach even filtered and poisons without a filter. Never kills by itself.
 */
export function drink(world: World, opts?: SurvivalDrinkOptions): SurvivalDrinkResult {
  if (!world || typeof world !== 'object' || !survivalEnabled(world)) {
    return drinkResult(false, 'inactive', null);
  }
  if (getSurvivalState(world).needsRespawn) return drinkResult(false, 'incapacitated', null);
  let safety: WaterSafety | null =
    opts?.safety !== undefined && WATER_SAFETY.has(opts.safety) ? opts.safety : null;
  if (safety === null) {
    const ring = world.ring;
    if (!ring || !waterPresentAtPlayer(world)) return drinkResult(false, 'no-water', null);
    safety = waterSafetyAt(ring, absS(world.view.pos), world.view.pos.u);
  }
  if (safety === 'salt') return drinkResult(false, 'salt', safety);
  const filtered =
    safety !== 'safe' && countPackItem(getInventoryPack(world), LADDER_FILTER_CANTEEN_ID) > 0;
  const severity: 0 | 1 | 2 =
    safety === 'safe' ? 0 : safety === 'filter' ? (filtered ? 0 : 1) : filtered ? 1 : 2;
  drinkFreshwater(world, DRINK_HYDRATION, true);
  if (severity > 0) makeIll(world, getLadderRuntime(world), severity as 1 | 2, 'water');
  return drinkResult(true, 'ok', safety, filtered, severity > 0, DRINK_HYDRATION);
}
