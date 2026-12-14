// Types and constants for the six-step survival ladder, native food and water (task
// sim-survival-ladder, #5966; design 75 sections 4 and 8). Opt-in behind `?flags=survival`.
import type { EdiblePart, WaterSafety } from '@arcward/worldgen';

/** One rung of the ladder (design 75 section 8). */
export type SurvivalLadderStep = 1 | 2 | 3 | 4 | 5 | 6;

/** Gameplay telemetry event emitted once per rung reached, with the step and minutes in survival. */
export const SURVIVAL_LADDER_STEP_EVENT = 'survival.ladder_step';

/** Gameplay telemetry event emitted when risky food or doubtful water makes the player ill. */
export const SURVIVAL_ILL_EVENT = 'survival.ill';

/** Per-tick CPU ceiling for `stepSurvivalLadder` (task definition of done). */
export const BUDGET_LADDER_TICK_MS = 0.02;

/** The kit a transit station needs before first use in survival (S4, content `station-repair-kit`). */
export const LADDER_STATION_KIT_ID = 'station-repair-kit';
/** The built-in catalog's name for the same kit, accepted until content replaces it (#5967). */
export const LEGACY_STATION_KIT_ID = 'transit-relay-kit';
/** Makes doubtful water safe to drink (content `filter-canteen`). */
export const LADDER_FILTER_CANTEEN_ID = 'filter-canteen';

export interface SurvivalLadderStepDef {
  readonly step: SurvivalLadderStep;
  readonly id: string;
  readonly title: string;
  /** What reaching the rung means, in the words of design 75 section 8. */
  readonly gains: string;
  /** What it opens. */
  readonly opens: string;
  /** Item ids any one of which, held in the pack, meets the rung (empty for rungs met otherwise). */
  readonly items: readonly string[];
}

/** The ladder (design 75 section 8). Item ids are the content ids (`@arcward/content`). */
export const SURVIVAL_LADDER: readonly SurvivalLadderStepDef[] = Object.freeze([
  {
    step: 1,
    id: 'arrival',
    title: 'Arrival',
    gains: 'A flask, two rations, the survey tool',
    opens: 'The local province',
    items: [],
  },
  {
    step: 2,
    id: 'first-camp',
    title: 'First camp',
    gains: 'Fire and a lean-to; a camp is a wake point and a store',
    opens: 'Nights, longer trips',
    items: [],
  },
  {
    step: 3,
    id: 'reading-the-land',
    title: 'Reading the land',
    gains: 'Survey upgrade marking edible life and drinkable water; filter canteen',
    opens: 'Dry country, strange provinces',
    items: ['survey-lens', 'filter-canteen'],
  },
  {
    step: 4,
    id: 'builders-salvage',
    title: "Builders' salvage",
    gains: 'First ruin; working salvage; warm cloak; builder-style parts',
    opens: 'Cold strips, altitude',
    items: ['salvage', 'builder-part', 'warm-cloak', 'builder-alloy', 'conduit-cell'],
  },
  {
    step: 5,
    id: 'the-network',
    title: 'The network',
    gains: 'Repair a transit station with salvage',
    opens: 'Travel between places you have reached',
    items: [],
  },
  {
    step: 6,
    id: 'the-edges',
    title: 'The edges',
    gains: 'Suit gear for thin air and breaches',
    opens: 'Rim walls, wrecked sectors, later rim ports',
    items: ['suit-helmet', 'suit-seal'],
  },
]);

/** What arrival puts in the pack (design 75 section 8, step 1). The survey tool is not an item. */
export const ARRIVAL_KIT: readonly { readonly itemId: string; readonly count: number }[] =
  Object.freeze([
    { itemId: 'flask', count: 1 },
    { itemId: 'trail-ration', count: 2 },
  ]);

export interface SurvivalLadderStepStatus {
  readonly step: SurvivalLadderStep;
  readonly id: string;
  readonly title: string;
  readonly done: boolean;
  /** Minutes in survival when the rung was reached, or `null` while it is not. */
  readonly reachedAtMinutes: number | null;
}

export interface SurvivalLadderProgress {
  readonly active: boolean;
  readonly step: SurvivalLadderStep;
  readonly minutesInSurvival: number;
  readonly steps: readonly SurvivalLadderStepStatus[];
  /** The next rung to reach, or `null` at the top. */
  readonly next: SurvivalLadderStepDef | null;
  /** Transit stations repaired with a kit on the current ring. */
  readonly repairedStations: number;
}

export type SurvivalEatReason = 'ok' | 'inactive' | 'incapacitated' | 'no-ring' | 'not-food';

export interface SurvivalEatOptions {
  /** True when cooked at a fire. Defaults to standing inside a camp, which has a fire. */
  readonly cooked?: boolean;
}

export interface SurvivalEatResult {
  readonly ok: boolean;
  readonly reason: SurvivalEatReason;
  readonly speciesId: string;
  readonly part: EdiblePart;
  /** Risk as eaten: the species' risk, one higher when it needs cooking and was eaten raw. */
  readonly risk: 0 | 1 | 2;
  readonly cooked: boolean;
  readonly ill: boolean;
  readonly nutritionGain: number;
  readonly hydrationGain: number;
}

export type SurvivalDrinkReason = 'ok' | 'inactive' | 'incapacitated' | 'no-water' | 'salt';

export interface SurvivalDrinkOptions {
  /** The water's class when the caller already knows it; otherwise read at the player. */
  readonly safety?: WaterSafety;
}

export interface SurvivalDrinkResult {
  readonly ok: boolean;
  readonly reason: SurvivalDrinkReason;
  readonly safety: WaterSafety | null;
  /** True when the filter canteen cleaned the water. */
  readonly filtered: boolean;
  readonly ill: boolean;
  readonly hydrationGain: number;
}

export interface SurvivalIllness {
  readonly ill: boolean;
  /** `0` well, `1` upset stomach, `2` poisoned. Never fatal by itself. */
  readonly severity: 0 | 1 | 2;
  readonly remainingS: number;
}

export type SurvivalStationRepairReason =
  | 'ok'
  | 'inactive'
  | 'invalid-station'
  | 'already-repaired'
  | 'needs-kit';

export interface SurvivalStationRepairResult {
  readonly ok: boolean;
  readonly reason: SurvivalStationRepairReason;
  readonly kitItemId?: string;
}
