// Action handlers for `SurvivalWorldAdapter` (split to keep modules clean and < 600 LOC, #5967).
import { floorMod, type RingPos, type RingSpec } from '@arcward/core';
import { sectorOf } from '@arcward/ringspec';
import {
  computeAlertLevel,
  computeNeedCueLevel,
  consumePackItem,
  craftPackRecipe,
  DEFAULT_SURVIVAL_TUNING,
  drink,
  dropPackOnDeath,
  dropPackSlot,
  eat,
  evaluateSurvivalGatherYield,
  getDroppedPack,
  getInventoryItemDef,
  getInventoryPack,
  getSurvivalState,
  grantPackItem,
  listCamps,
  makeCamp,
  pickUpDroppedPack,
  repairTransitStation,
  type SurvivalState,
  setInventorySheltered,
  stepSurvivalLadder,
  storeItemInCamp,
  takeItemFromCamp,
  type World,
  wakeFromBlackout,
  wakePointOf,
} from '@arcward/sim';
import { type EdibleHit, edibleNear } from '@arcward/worldgen';
import { SURVIVAL_CONTENT_CATALOG } from './content-catalog.ts';
import type { BuildingEnclosureDetail } from './events.ts';
import {
  checkOnOptionBWindow,
  DROPPED_PACK_PICKUP_RANGE_M,
  droppedPackDistanceM,
  toSurvivalEyePos,
  toSurvivalFootPos,
  wrapAbsS,
} from './helpers.ts';
import type { SurvivalActionOutcome, SurvivalAppLike, SurvivalPlayMode } from './types.ts';

export interface SurvivalActionContext {
  readonly world: World;
  readonly playerId: string;
  readonly spec: RingSpec | undefined;
  readonly activeMode: SurvivalPlayMode;
  readonly elapsedPlayS: number;
  readonly arrivalPos: RingPos;
  readonly waterSafety: 'safe' | 'filter' | 'foul' | 'salt' | null;
  readonly buildingState: BuildingEnclosureDetail | null;
  readonly edibleHits: EdibleHit[];
  readonly repairedStations: Set<string>;
  nextGatherIndex(): number;
  onCampMade(pos: Readonly<RingPos>): void;
  onWoken(dest: Readonly<RingPos>): string;
  syncAndSave(): void;
}

export function syncSurvivalCues(surv: SurvivalState): void {
  surv.cue.hydration = computeNeedCueLevel(surv.hydration);
  surv.cue.nutrition = computeNeedCueLevel(surv.nutrition);
  surv.cue.warmth = computeNeedCueLevel(surv.warmth);
  surv.cue.air = computeNeedCueLevel(surv.air);
  surv.alert = computeAlertLevel(surv, DEFAULT_SURVIVAL_TUNING);
}

function requireSurvivalMode(
  ctx: SurvivalActionContext,
  kind: string,
): SurvivalActionOutcome | null {
  if (ctx.activeMode !== 'survival') {
    return { ok: false, kind, message: 'Switch to Survival mode first.' };
  }
  return null;
}

export function makeCampAction(
  ctx: SurvivalActionContext,
  opts?: { builtHearth?: boolean },
): SurvivalActionOutcome {
  const blocked = requireSurvivalMode(ctx, 'make-camp');
  if (blocked) return blocked;
  const viewPos = ctx.world.view.pos;
  if (ctx.spec && checkOnOptionBWindow(ctx.spec, viewPos)) {
    return {
      ok: false,
      kind: 'make-camp',
      message: 'Glass window strips cannot support a camp — move onto land.',
    };
  }
  const campPos = toSurvivalFootPos(viewPos);
  const campId = makeCamp(ctx.world, campPos, {
    catalog: SURVIVAL_CONTENT_CATALOG,
    setAsWakePoint: true,
    builtHearth: opts?.builtHearth ?? ctx.buildingState?.hasBeacon,
    enclosure: ctx.buildingState ?? undefined,
    survivalElapsedS: ctx.elapsedPlayS,
  });
  if (!campId) {
    return {
      ok: false,
      kind: 'make-camp',
      message: 'Need a fire kit and a lean-to (or a hearth shelter) to make camp.',
    };
  }
  const surv = getSurvivalState(ctx.world);
  surv.sheltered = true;
  surv.hazards.sheltered = true;
  setInventorySheltered(ctx.world, true);
  ctx.onCampMade(campPos);
  stepSurvivalLadder(ctx.world);
  ctx.syncAndSave();
  return {
    ok: true,
    kind: 'make-camp',
    campId,
    message: `Camp established (${campId}). Set as wake point.`,
  };
}

export function wakeNowAction(
  ctx: SurvivalActionContext,
  app: SurvivalAppLike,
): SurvivalActionOutcome {
  const blocked = requireSurvivalMode(ctx, 'wake');
  if (blocked) return blocked;
  const surv = getSurvivalState(ctx.world);
  if (!surv.needsRespawn && surv.health <= 0) surv.needsRespawn = true;
  const pack = getInventoryPack(ctx.world);
  if (surv.needsRespawn && !getDroppedPack(ctx.world)) {
    dropPackOnDeath(ctx.world, {
      owner: ctx.playerId,
      catalog: SURVIVAL_CONTENT_CATALOG,
      pack,
    });
  }
  const wakePos = wakeFromBlackout(ctx.world, {
    resolveWakePoint: (w) => wakePointOf(w, ctx.arrivalPos),
  });
  const dest = wakePos ?? toSurvivalEyePos(wakePointOf(ctx.world, ctx.arrivalPos));
  const look: [number, number] = [ctx.world.view.yaw || 0, ctx.world.view.pitch || 0];
  if (app.sim?.send) {
    try {
      app.sim.send({ v: 1, type: 'teleport', pos: dest, look });
    } catch {
      // Sim worker channel may be stubbed in unit tests.
    }
  }
  const wakeLabel = ctx.onWoken(dest);
  ctx.syncAndSave();
  return {
    ok: true,
    kind: 'wake',
    message: `Woke at ${wakeLabel}. Look for your dropped pack on the compass or map.`,
  };
}

export function fetchDroppedPackAction(ctx: SurvivalActionContext): SurvivalActionOutcome {
  const blocked = requireSurvivalMode(ctx, 'fetch-pack');
  if (blocked) return blocked;
  const dropped = getDroppedPack(ctx.world);
  if (!dropped) {
    return { ok: false, kind: 'fetch-pack', message: 'No dropped pack available to pick up.' };
  }
  if (ctx.spec) {
    const dist = droppedPackDistanceM(ctx.spec, ctx.world.view.pos, dropped.pos);
    if (!Number.isFinite(dist) || dist > DROPPED_PACK_PICKUP_RANGE_M) {
      return {
        ok: false,
        kind: 'fetch-pack',
        message: `Move within ${DROPPED_PACK_PICKUP_RANGE_M} m of your dropped pack (${Number.isFinite(dist) ? Math.round(dist) : '?'} m away).`,
      };
    }
  }
  const ok = pickUpDroppedPack(ctx.world, ctx.playerId, { catalog: SURVIVAL_CONTENT_CATALOG });
  if (!ok) {
    return { ok: false, kind: 'fetch-pack', message: 'No dropped pack available to pick up.' };
  }
  stepSurvivalLadder(ctx.world);
  ctx.syncAndSave();
  return { ok: true, kind: 'fetch-pack', message: 'Recovered your dropped pack.' };
}

export function forageNearestAction(ctx: SurvivalActionContext): SurvivalActionOutcome {
  const blocked = requireSurvivalMode(ctx, 'forage');
  if (blocked) return blocked;
  if (!ctx.spec) return { ok: false, kind: 'forage', message: 'No active ring.' };
  if (checkOnOptionBWindow(ctx.spec, ctx.world.view.pos)) {
    return { ok: false, kind: 'forage', message: 'Nothing grows on the glass window strip.' };
  }
  const sAbs = wrapAbsS(ctx.world.view.pos, ctx.spec.circumferenceM);
  const hits = edibleNear(ctx.spec, sAbs, ctx.world.view.pos.u, 90, ctx.edibleHits);
  const first = hits > 0 ? ctx.edibleHits[0] : null;
  const part = first && first.part !== 'none' ? first.part : 'fruit';
  const itemId = `foraged-${part}`;
  const pack = getInventoryPack(ctx.world);
  const res = grantPackItem(pack, itemId, 1, true);
  if (res.granted <= 0) {
    return { ok: false, kind: 'forage', message: 'Pack is full — store items at a camp.' };
  }
  pack.harvestedCount += 1;
  stepSurvivalLadder(ctx.world);
  ctx.syncAndSave();
  return {
    ok: true,
    kind: 'forage',
    message: `Foraged ${itemId}${first ? ` from ${first.speciesId}` : ''}.`,
  };
}

export function eatNearestAction(ctx: SurvivalActionContext): SurvivalActionOutcome {
  const blocked = requireSurvivalMode(ctx, 'eat');
  if (blocked) return blocked;
  const pack = getInventoryPack(ctx.world);
  const foodIds = [
    'trail-ration',
    'foraged-fruit',
    'foraged-root',
    'foraged-leaf',
    'foraged-animal-product',
    'foraged-resin',
  ];
  for (let i = 0; i < pack.slots.length; i++) {
    const slot = pack.slots[i];
    if (!slot || slot.count <= 0) continue;
    if (foodIds.includes(slot.itemId)) {
      const res = consumePackItem(pack, i, true);
      if (res.consumed) {
        const surv = getSurvivalState(ctx.world);
        surv.nutrition = Math.min(100, surv.nutrition + Math.max(15, res.nutritionGain));
        surv.hydration = Math.min(100, surv.hydration + res.hydrationGain);
        surv.hazards.hungry = surv.nutrition <= DEFAULT_SURVIVAL_TUNING.warningThreshold;
        syncSurvivalCues(surv);
        ctx.syncAndSave();
        return { ok: true, kind: 'eat', message: `Ate ${slot.label}.` };
      }
    }
  }
  if (ctx.spec) {
    const sAbs = wrapAbsS(ctx.world.view.pos, ctx.spec.circumferenceM);
    const hits = edibleNear(ctx.spec, sAbs, ctx.world.view.pos.u, 60, ctx.edibleHits);
    const species = hits > 0 ? ctx.edibleHits[0] : null;
    if (species) {
      const out = eat(ctx.world, species.speciesId);
      if (out.ok) {
        ctx.syncAndSave();
        return {
          ok: true,
          kind: 'eat',
          message: out.ill
            ? `Ate ${species.speciesId} — unsettled stomach!`
            : `Ate fresh ${species.speciesId} (+${Math.round(out.nutritionGain)} food).`,
        };
      }
    }
  }
  return { ok: false, kind: 'eat', message: 'No food in pack or edible flora nearby.' };
}

export function drinkHereAction(ctx: SurvivalActionContext): SurvivalActionOutcome {
  const blocked = requireSurvivalMode(ctx, 'drink');
  if (blocked) return blocked;
  const pack = getInventoryPack(ctx.world);
  const flaskIdx = pack.slots.findIndex(
    (s) => s.itemId === 'filter-canteen' || s.itemId === 'flask' || s.itemId === 'freshwater-flask',
  );
  if (flaskIdx >= 0) {
    const res = consumePackItem(pack, flaskIdx, true);
    if (res.consumed) {
      const surv = getSurvivalState(ctx.world);
      surv.hydration = Math.min(100, surv.hydration + Math.max(30, res.hydrationGain));
      surv.hazards.dehydrated = surv.hydration <= DEFAULT_SURVIVAL_TUNING.warningThreshold;
      syncSurvivalCues(surv);
      ctx.syncAndSave();
      return { ok: true, kind: 'drink', message: 'Drank from flask.' };
    }
  }
  const localDrink = drink(ctx.world, { safety: ctx.waterSafety ?? 'safe' });
  if (localDrink.ok) {
    ctx.syncAndSave();
    return {
      ok: true,
      kind: 'drink',
      message: localDrink.ill ? 'Drank doubtful water — upset stomach.' : 'Drank clean freshwater.',
    };
  }
  return { ok: false, kind: 'drink', message: 'Cannot drink here (salty or no water).' };
}

export function gatherMaterialAction(ctx: SurvivalActionContext): SurvivalActionOutcome {
  const blocked = requireSurvivalMode(ctx, 'gather');
  if (blocked) return blocked;
  if (!ctx.spec) return { ok: false, kind: 'gather', message: 'No active ring.' };
  if (checkOnOptionBWindow(ctx.spec, ctx.world.view.pos)) {
    return { ok: false, kind: 'gather', message: 'Cannot gather on glass window strip.' };
  }
  const cycle = ['wood', 'fibre', 'clay', 'rock', 'sand', 'soil'] as const;
  const itemId = cycle[floorMod(ctx.nextGatherIndex(), cycle.length)] ?? 'rock';
  const yieldRes = evaluateSurvivalGatherYield(ctx.spec, ctx.world.view.pos, 'mineral-vein');
  const pack = getInventoryPack(ctx.world);
  const amount = yieldRes.allowed ? Math.max(1, Math.min(2, yieldRes.stone || 1)) : 0;
  const res = amount > 0 ? grantPackItem(pack, itemId, amount, true) : { granted: 0 };
  if (res.granted <= 0) {
    return { ok: false, kind: 'gather', message: 'Pack is full.' };
  }
  pack.harvestedCount += 1;
  stepSurvivalLadder(ctx.world);
  ctx.syncAndSave();
  const def = getInventoryItemDef(itemId);
  return { ok: true, kind: 'gather', message: `Gathered ${res.granted}× ${def?.label ?? itemId}.` };
}

export function salvageRuinAction(ctx: SurvivalActionContext): SurvivalActionOutcome {
  const blocked = requireSurvivalMode(ctx, 'salvage');
  if (blocked) return blocked;
  if (!ctx.spec) return { ok: false, kind: 'salvage', message: 'No active ring.' };
  const pack = getInventoryPack(ctx.world);
  const res = grantPackItem(pack, 'salvage', 2, true);
  if (res.granted <= 0) {
    return { ok: false, kind: 'salvage', message: 'Pack is full.' };
  }
  pack.salvagedCount += res.granted;
  stepSurvivalLadder(ctx.world);
  ctx.syncAndSave();
  return { ok: true, kind: 'salvage', message: `Recovered ${res.granted}× Salvage from ruin.` };
}

export function repairStationAction(
  ctx: SurvivalActionContext,
  explicitId?: string,
): SurvivalActionOutcome {
  const blocked = requireSurvivalMode(ctx, 'repair-station');
  if (blocked) return blocked;
  const stationId =
    explicitId && explicitId.trim().length > 0
      ? explicitId.trim()
      : ctx.spec
        ? `station-${sectorOf(ctx.spec, ctx.world.view.pos, (s, u) => `${s}:${u}`).sector}`
        : 'station-local';
  const out = repairTransitStation(ctx.world, stationId);
  if (out.ok) {
    ctx.repairedStations.add(stationId);
    ctx.syncAndSave();
    return {
      ok: true,
      kind: 'repair-station',
      message: `Repaired transit station ${stationId}.`,
    };
  }
  return {
    ok: false,
    kind: 'repair-station',
    message:
      out.reason === 'needs-kit'
        ? 'Need a Station repair kit (salvage + builder parts).'
        : out.reason === 'already-repaired'
          ? `Transit station ${stationId} is already repaired.`
          : 'Cannot repair transit station right now.',
  };
}

export function craftRecipeAction(
  ctx: SurvivalActionContext,
  recipeId: string,
): SurvivalActionOutcome {
  const blocked = requireSurvivalMode(ctx, 'craft');
  if (blocked) return blocked;
  const surv = getSurvivalState(ctx.world);
  const pack = getInventoryPack(ctx.world);
  const res = craftPackRecipe(pack, recipeId, surv.sheltered, true);
  if (res.crafted) {
    stepSurvivalLadder(ctx.world);
    ctx.syncAndSave();
    return { ok: true, kind: 'craft', message: `Crafted ${res.outputItemId ?? recipeId}.` };
  }
  return {
    ok: false,
    kind: 'craft',
    message:
      res.reason === 'requires-shelter'
        ? 'Stand inside a camp to craft camp/workstation items.'
        : 'Missing materials or pack space.',
  };
}

export function consumeSlotAction(ctx: SurvivalActionContext, slotIndex: number): boolean {
  if (ctx.activeMode !== 'survival') return false;
  const pack = getInventoryPack(ctx.world);
  const res = consumePackItem(pack, slotIndex, true);
  if (!res.consumed) return false;
  const surv = getSurvivalState(ctx.world);
  surv.hydration = Math.min(100, surv.hydration + res.hydrationGain);
  surv.nutrition = Math.min(100, surv.nutrition + res.nutritionGain);
  surv.warmth = Math.min(100, surv.warmth + res.warmthGain);
  syncSurvivalCues(surv);
  ctx.syncAndSave();
  return true;
}

export function dropSlotAction(
  ctx: SurvivalActionContext,
  slotIndex: number,
  quantity = 1,
): boolean {
  if (ctx.activeMode !== 'survival') return false;
  const ok = dropPackSlot(getInventoryPack(ctx.world), slotIndex, quantity) !== null;
  if (ok) ctx.syncAndSave();
  return ok;
}

export function clearOverflowAction(ctx: SurvivalActionContext): void {
  if (ctx.activeMode !== 'survival') return;
  const pack = getInventoryPack(ctx.world);
  let steps = 0;
  while (pack.weightKg > pack.maxWeightKg && pack.slots.length > 0 && steps++ < 4096) {
    if (!dropPackSlot(pack, pack.slots.length - 1, 1)) break;
  }
  ctx.syncAndSave();
}

export function restAtCampAction(ctx: SurvivalActionContext): SurvivalActionOutcome {
  const blocked = requireSurvivalMode(ctx, 'rest-warm');
  if (blocked) return blocked;
  const surv = getSurvivalState(ctx.world);
  if (surv.sheltered) {
    const bonus = ctx.buildingState?.sheltered
      ? Math.round((ctx.buildingState.hearthWarmth ?? 0) * 15)
      : 0;
    surv.warmth = Math.min(100, surv.warmth + 35 + bonus);
    surv.health = Math.min(100, surv.health + 12);
    surv.hazards.chilled = surv.warmth <= DEFAULT_SURVIVAL_TUNING.warningThreshold;
    syncSurvivalCues(surv);
    ctx.syncAndSave();
    return { ok: true, kind: 'rest-warm', message: 'Warmed beside camp shelter.' };
  }
  const pack = getInventoryPack(ctx.world);
  const torchIdx = pack.slots.findIndex((s) => s.itemId === 'torch' || s.itemId === 'camp-torch');
  if (torchIdx >= 0 && consumePackItem(pack, torchIdx, true).consumed) {
    surv.warmth = Math.min(100, surv.warmth + 28);
    surv.hazards.chilled = surv.warmth <= DEFAULT_SURVIVAL_TUNING.warningThreshold;
    syncSurvivalCues(surv);
    ctx.syncAndSave();
    return { ok: true, kind: 'rest-warm', message: 'Lit torch for field warmth.' };
  }
  return { ok: false, kind: 'rest-warm', message: 'Find shelter or light a torch to warm up.' };
}

export function storeSlotAction(
  ctx: SurvivalActionContext,
  slotIndex: number,
  count = 1,
): SurvivalActionOutcome {
  const blocked = requireSurvivalMode(ctx, 'camp-store');
  if (blocked) return blocked;
  const camps = listCamps(ctx.world);
  const activeCamp = camps[camps.length - 1];
  if (!activeCamp) return { ok: false, kind: 'camp-store', message: 'No camp established.' };
  const slot = getInventoryPack(ctx.world).slots[slotIndex];
  if (!slot) return { ok: false, kind: 'camp-store', message: 'Empty slot.' };
  const res = storeItemInCamp(ctx.world, activeCamp.id, slot.itemId, count, {
    catalog: SURVIVAL_CONTENT_CATALOG,
  });
  if (res.ok) ctx.syncAndSave();
  return {
    ok: res.ok,
    kind: 'camp-store',
    message: res.ok
      ? `Stored ${res.count}× ${slot.label} at ${activeCamp.id}.`
      : 'Camp store full.',
  };
}

export function takeCampItemAction(
  ctx: SurvivalActionContext,
  itemId: string,
  count = 1,
): SurvivalActionOutcome {
  const blocked = requireSurvivalMode(ctx, 'camp-take');
  if (blocked) return blocked;
  const camps = listCamps(ctx.world);
  const activeCamp = camps[camps.length - 1];
  if (!activeCamp) return { ok: false, kind: 'camp-take', message: 'No camp established.' };
  const res = takeItemFromCamp(ctx.world, activeCamp.id, itemId, count, {
    catalog: SURVIVAL_CONTENT_CATALOG,
  });
  if (res.ok) ctx.syncAndSave();
  return {
    ok: res.ok,
    kind: 'camp-take',
    message: res.ok
      ? `Took ${res.count}× ${itemId} from ${activeCamp.id}.`
      : 'Item not in camp store.',
  };
}
