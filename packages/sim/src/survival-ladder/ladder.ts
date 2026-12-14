// The six-step survival ladder (task sim-survival-ladder, #5966; design 75 section 8). The rung is
// read from world state (camps, the pack, stations repaired with a kit), latched so it never falls,
// and each new rung emits `survival.ladder_step`. Rungs are climbed in order: something found early
// (a suit before a camp) counts the moment the rungs below it are met. Dormant without survival.
import { obs } from '@arcward/obs';
import type { World } from '../core/types.ts';
import { getInventoryItemDef, getSurvivalContentItem } from '../inventory/catalog.ts';
import {
  countPackItem,
  grantPackItem,
  type InventoryPack,
  removePackItem,
} from '../inventory/pack.ts';
import { getInventoryPack } from '../inventory/system.ts';
import { survivalEnabled } from '../survival/system.ts';
import { listCamps } from '../survival-camps/camps.ts';
import { advanceTransitRelay } from '../transit/relay.ts';
import {
  getLadderRuntime,
  type LadderRuntime,
  minutesInSurvival,
  repairedStations,
} from './runtime.ts';
import {
  ARRIVAL_KIT,
  LADDER_STATION_KIT_ID,
  LEGACY_STATION_KIT_ID,
  SURVIVAL_LADDER,
  SURVIVAL_LADDER_STEP_EVENT,
  type SurvivalLadderProgress,
  type SurvivalLadderStep,
  type SurvivalLadderStepStatus,
  type SurvivalStationRepairResult,
} from './types.ts';

const TOP: SurvivalLadderStep = 6;

function packHoldsAny(pack: InventoryPack, ids: readonly string[]): boolean {
  for (let i = 0; i < ids.length; i++) {
    if (countPackItem(pack, ids[i] as string) > 0) return true;
  }
  return false;
}

/** Any worn gear content marks `airSealed`, or the ladder's suit ids when content is not loaded. */
function packHoldsAirSealed(pack: InventoryPack, ids: readonly string[]): boolean {
  for (let i = 0; i < pack.slots.length; i++) {
    const slot = pack.slots[i];
    if (slot && slot.count > 0 && getSurvivalContentItem(slot.itemId)?.airSealed === true) {
      return true;
    }
  }
  return packHoldsAny(pack, ids);
}

function rungMet(world: World, step: number, pack: InventoryPack, rt: LadderRuntime): boolean {
  const def = SURVIVAL_LADDER[step - 1];
  if (!def) return false;
  switch (step) {
    case 1:
      return true;
    case 2:
      return listCamps(world).length > 0;
    case 4:
      return pack.salvagedCount > 0 || packHoldsAny(pack, def.items);
    case 5:
      return rt.everRepaired;
    case 6:
      return packHoldsAirSealed(pack, def.items);
    default:
      return packHoldsAny(pack, def.items);
  }
}

/** Climbs as many rungs as are met; returns true when at least one was reached. */
function climb(world: World, rt: LadderRuntime): boolean {
  if (rt.reached >= TOP) return false;
  const pack = getInventoryPack(world);
  let changed = false;
  while (rt.reached < TOP && rungMet(world, rt.reached + 1, pack, rt)) {
    rt.reached++;
    const minutes = minutesInSurvival(world, rt);
    rt.reachedAtMin[rt.reached] = minutes;
    changed = true;
    obs.event(SURVIVAL_LADDER_STEP_EVENT, {
      step: rt.reached,
      id: SURVIVAL_LADDER[rt.reached - 1]?.id ?? '',
      minutesInSurvival: minutes,
    });
  }
  return changed;
}

function asStep(n: number): SurvivalLadderStep {
  return Math.max(1, Math.min(TOP, Math.trunc(n) || 1)) as SurvivalLadderStep;
}

/**
 * Advances the ladder for this tick. Cheap (checks only the next rung, unless several are met at
 * once) and a no-op without survival. Returns true when a new rung was reached.
 */
export function stepSurvivalLadder(world: World): boolean {
  if (!world || typeof world !== 'object' || !survivalEnabled(world)) return false;
  return climb(world, getLadderRuntime(world));
}

/** The rung the player stands on, `1..6`. Without survival it is the last rung reached (or 1). */
export function ladderStepOf(world: World): SurvivalLadderStep {
  if (!world || typeof world !== 'object') return 1;
  const rt = getLadderRuntime(world);
  if (survivalEnabled(world)) climb(world, rt);
  return asStep(rt.reached);
}

/** Every rung with whether it is done, when it was reached, and what comes next (UI rate). */
export function ladderProgress(world: World): SurvivalLadderProgress {
  const step = ladderStepOf(world);
  const rt = getLadderRuntime(world);
  const active = survivalEnabled(world);
  const steps: SurvivalLadderStepStatus[] = SURVIVAL_LADDER.map((def) => {
    const at = rt.reachedAtMin[def.step] as number;
    return {
      step: def.step,
      id: def.id,
      title: def.title,
      done: rt.reached >= def.step,
      reachedAtMinutes: Number.isFinite(at) ? at : null,
    };
  });
  return {
    active,
    step,
    minutesInSurvival: active ? minutesInSurvival(world, rt) : 0,
    steps,
    next: rt.reached >= TOP ? null : (SURVIVAL_LADDER[rt.reached] ?? null),
    repairedStations: repairedStations(world, rt).size,
  };
}

/**
 * Puts the arrival kit (a flask and two rations) in the pack, once per world. Uses the content
 * flask when content is registered, the built-in `freshwater-flask` otherwise. Returns the
 * number of items granted (`0` when already granted or survival is off).
 */
export function grantArrivalKit(world: World): number {
  if (!world || typeof world !== 'object' || !survivalEnabled(world)) return 0;
  const rt = getLadderRuntime(world);
  if (rt.arrivalGranted) return 0;
  rt.arrivalGranted = true;
  const pack = getInventoryPack(world);
  let granted = 0;
  for (const { itemId, count } of ARRIVAL_KIT) {
    const id = itemId === 'flask' && !getInventoryItemDef('flask') ? 'freshwater-flask' : itemId;
    granted += grantPackItem(pack, id, count, true).granted;
  }
  climb(world, rt);
  return granted;
}

/**
 * Brings a transit station online with a repair kit from the pack (S4: in survival every station
 * needs one before first use). Consumes one kit and records the repair for the ladder.
 */
export function repairTransitStation(world: World, stationId: string): SurvivalStationRepairResult {
  if (!world || typeof world !== 'object' || !survivalEnabled(world)) {
    return { ok: false, reason: 'inactive' };
  }
  if (typeof stationId !== 'string' || stationId.length === 0 || stationId.length > 128) {
    return { ok: false, reason: 'invalid-station' };
  }
  const rt = getLadderRuntime(world);
  const stations = repairedStations(world, rt);
  if (stations.has(stationId)) return { ok: false, reason: 'already-repaired' };
  const pack = getInventoryPack(world);
  const kit =
    countPackItem(pack, LADDER_STATION_KIT_ID) > 0
      ? LADDER_STATION_KIT_ID
      : countPackItem(pack, LEGACY_STATION_KIT_ID) > 0
        ? LEGACY_STATION_KIT_ID
        : null;
  if (!kit) return { ok: false, reason: 'needs-kit' };
  removePackItem(pack, kit, 1);
  advanceTransitRelay(world, stationId, 'online');
  stations.add(stationId);
  rt.everRepaired = true;
  climb(world, rt);
  return { ok: true, reason: 'ok', kitItemId: kit };
}

/** True when the station may be used: always outside survival, after a kit repair inside it. */
export function transitStationUsable(world: World, stationId: string): boolean {
  if (!world || typeof world !== 'object' || !survivalEnabled(world)) return true;
  return repairedStations(world, getLadderRuntime(world)).has(stationId);
}
