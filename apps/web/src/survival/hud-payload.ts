// Persistence snapshot export/import, step kernel & HUD payload builders (`< 400` LOC, #5967).
import type { RingPos, RingSpec } from '@arcward/core';
import { createLightSample, lightAtInto } from '@arcward/light';
import { sectorOf } from '@arcward/ringspec';
import {
  type CampBonusSample,
  type CampRecord,
  countPackItem,
  DEFAULT_SURVIVAL_TUNING,
  dropPackOnDeath,
  evaluateCampBonusInto,
  exportCampSnapshot,
  exportDeathSnapshot,
  exportInventorySnapshot,
  getDroppedPack,
  getInventoryPack,
  getSurvivalState,
  type InventoryHudDetail,
  type InventoryPack,
  type InventoryRecipeStatus,
  importCampSnapshot,
  importDeathSnapshot,
  importInventorySnapshot,
  ladderProgress,
  listCamps,
  pickUpDroppedPack,
  type SurvivalHudDetail,
  type SurvivalState,
  type SurvivalStepInputs,
  setArrivalPoint,
  setDeathArrivalPoint,
  setInventoryEnabled,
  setInventorySheltered,
  setSurvivalEnabled,
  setSurvivalStartTime,
  stepSurvivalCamps,
  stepSurvivalLadder,
  stepSurvivalState,
  syncRecipeStatusList,
  timeToDawnS,
  type World,
} from '@arcward/sim';
import { type EdibleHit, edibleNear, type SurvivalProfile, waterSafetyAt } from '@arcward/worldgen';
import { SURVIVAL_CONTENT_CATALOG } from './content-catalog.ts';
import type {
  BuildingEnclosureDetail,
  CraftEnvelopeDetail,
  EcologySeasonDetail,
} from './events.ts';
import {
  airDensityApprox,
  buildStopSuggestion,
  buildSurveyDangerReadout,
  checkOnOptionBWindow,
  DROPPED_PACK_PICKUP_RANGE_M,
  droppedPackDistanceM,
  evaluateScreenCues,
  isFinitePos,
  safeDeltaS,
  toSurvivalFootPos,
  wrapAbsS,
} from './helpers.ts';
import type { SurvivalCuesPayload } from './render-bridge.ts';
import { type SurvivalStorageLike, saveSurvivalSave } from './save-store.ts';
import type { SurvivalSurfaceSampler } from './surface-sampler.ts';
import type {
  SurvivalDeathSummary,
  SurvivalPlayMode,
  SurvivalSaveSnapshot,
  SurvivalSurveyDangerReadout,
} from './types.ts';

export interface SurvivalAdapterSnapshot {
  readonly spec: RingSpec | undefined;
  readonly ringKey: string;
  readonly scopeKey: string;
  readonly activeMode: SurvivalPlayMode;
  readonly pendingMode: SurvivalPlayMode | null;
  readonly shared: boolean;
  readonly survival: SurvivalState;
  readonly pack: InventoryPack;
  readonly recipes: readonly InventoryRecipeStatus[];
  readonly profile: SurvivalProfile | null;
  readonly camps: readonly CampRecord[];
  readonly activeCampLabel: string;
  readonly ladder: ReturnType<typeof ladderProgress>;
  readonly deathSummary: SurvivalDeathSummary;
  readonly stopSuggestion: ReturnType<typeof buildStopSuggestion>;
  readonly currentDanger: SurvivalSurveyDangerReadout | null;
  readonly nearbySpecies: EdibleHit | null;
  readonly waterSafety: 'safe' | 'filter' | 'foul' | 'salt' | null;
  readonly onOptionBWindow: boolean;
  readonly exertionNorm: number;
}

const lightScratch = createLightSample();

export function restoreWorldFromSave(
  world: World,
  saved: SurvivalSaveSnapshot,
  fallbackPos: RingPos,
  timeS: number,
  repairedStations: Set<string>,
): {
  arrivalPos: RingPos;
  activeMode: SurvivalPlayMode;
  pendingMode: SurvivalPlayMode | null;
  elapsedPlayS: number;
} {
  const arrivalPos = saved.arrivalPos ? { ...saved.arrivalPos } : { ...fallbackPos };
  setArrivalPoint(world, arrivalPos);
  setDeathArrivalPoint(world, arrivalPos);
  setSurvivalStartTime(world, Math.max(0, (timeS || 0) - saved.elapsedPlayS));
  importCampSnapshot(world, saved.camps, SURVIVAL_CONTENT_CATALOG);
  importDeathSnapshot(world, saved.death);
  importInventorySnapshot(getInventoryPack(world), saved.pack);
  const surv = getSurvivalState(world);
  surv.hydration = saved.survival.hydration;
  surv.nutrition = saved.survival.nutrition;
  surv.warmth = saved.survival.warmth;
  surv.air = saved.survival.air;
  surv.health = saved.survival.health;
  surv.wetness = saved.survival.wetness;
  surv.respawnCount = saved.survival.respawnCount;
  surv.needsRespawn = saved.survival.needsRespawn;
  for (const sId of saved.ladder.repairedStations) repairedStations.add(sId);
  setSurvivalEnabled(world, saved.activeMode === 'survival');
  setInventoryEnabled(world, saved.activeMode === 'survival');
  return {
    arrivalPos,
    activeMode: saved.activeMode,
    pendingMode: saved.pendingMode,
    elapsedPlayS: saved.elapsedPlayS,
  };
}

export function saveWorldSnapshot(opts: {
  world: World;
  scopeKey: string;
  ringKey: string;
  shared: boolean;
  playerId: string;
  activeMode: SurvivalPlayMode;
  pendingMode: SurvivalPlayMode | null;
  nowMs: number;
  elapsedPlayS: number;
  arrivalPos: RingPos;
  repairedStations: Set<string>;
  storage: SurvivalStorageLike | null;
}): void {
  if (!opts.ringKey || !opts.scopeKey || !opts.storage) return;
  const surv = getSurvivalState(opts.world);
  const lp = ladderProgress(opts.world);
  const snapshot: SurvivalSaveSnapshot = {
    v: 1,
    scopeKey: opts.scopeKey,
    ringKey: opts.ringKey,
    shared: opts.shared,
    ownerId: opts.playerId,
    activeMode: opts.activeMode,
    pendingMode: opts.pendingMode,
    savedAtMs: opts.nowMs,
    elapsedPlayS: opts.elapsedPlayS,
    arrivalPos: opts.arrivalPos,
    playerPos: opts.world.view.pos,
    survival: {
      hydration: surv.hydration,
      nutrition: surv.nutrition,
      warmth: surv.warmth,
      air: surv.air,
      health: surv.health,
      wetness: surv.wetness,
      respawnCount: surv.respawnCount,
      needsRespawn: surv.needsRespawn,
    },
    pack: exportInventorySnapshot(getInventoryPack(opts.world)),
    camps: exportCampSnapshot(opts.world),
    death: exportDeathSnapshot(opts.world),
    ladder: {
      reached: lp.step,
      arrivalGranted: true,
      everRepaired: lp.repairedStations > 0,
      repairedStations: [...opts.repairedStations],
      minutesByStep: lp.steps.map((s) => s.reachedAtMinutes),
    },
  };
  saveSurvivalSave(opts.scopeKey, snapshot, opts.storage);
}

export function stepSurvivalTick(opts: {
  world: World;
  spec: RingSpec;
  profile: SurvivalProfile | null;
  pos: Readonly<RingPos>;
  prevPos: Readonly<RingPos> | null;
  timeS: number;
  dtS: number;
  playerId: string;
  waterLevelM: number;
  hasExplicitWaterLevel?: boolean;
  insideCamp: boolean;
  craftPressurized: boolean;
  precipCooling: number;
  windMps: number;
  buildingState: BuildingEnclosureDetail | null;
  ecologyState: EcologySeasonDetail | null;
  craftEnvelope: CraftEnvelopeDetail | null;
  getGroundHeightM?: (spec: RingSpec, pos: RingPos) => number;
  sampleSurface?: SurvivalSurfaceSampler;
  stepInputs: SurvivalStepInputs;
}): { sunVisible: number; exertionNorm: number; blackedOutNow: boolean } {
  const { world, spec, pos, timeS, dtS } = opts;
  try {
    lightAtInto(spec, wrapAbsS(pos, spec.circumferenceM), pos.u, timeS, lightScratch);
  } catch {
    lightScratch.sunVisible = 1;
  }
  const sunVisible = Number.isFinite(lightScratch.sunVisible) ? lightScratch.sunVisible : 1;
  const bSheltered = opts.buildingState?.sheltered === true;
  const pack = getInventoryPack(world);
  const effectivePress = opts.craftPressurized || opts.craftEnvelope?.shielded === true;

  const footH = toSurvivalFootPos(pos).h;
  const sampled = opts.sampleSurface ? opts.sampleSurface(spec, pos) : null;
  let groundH = sampled ? sampled.groundH : footH;
  if (opts.getGroundHeightM) {
    try {
      const g = opts.getGroundHeightM(spec, pos);
      if (Number.isFinite(g)) groundH = g;
    } catch {
      groundH = sampled ? sampled.groundH : footH;
    }
  }
  const effectiveWaterDatumM = opts.hasExplicitWaterLevel
    ? opts.waterLevelM
    : (sampled?.waterLevelM ?? opts.waterLevelM);
  let inWater = false;
  let inFreshwater = false;
  if (opts.hasExplicitWaterLevel) {
    inWater = footH <= effectiveWaterDatumM + 0.15;
    inFreshwater = inWater && groundH > effectiveWaterDatumM - 4;
  } else if (sampled && sampled.waterKind !== 'none' && Number.isFinite(sampled.waterSurfaceM)) {
    inWater = footH <= sampled.waterSurfaceM + 0.15;
    inFreshwater = inWater && sampled.waterKind !== 'sea';
  }
  let speedMps = 0;
  if (opts.prevPos && dtS > 0.001) {
    const distM = Math.hypot(
      safeDeltaS(opts.prevPos, pos, spec.circumferenceM),
      pos.u - opts.prevPos.u,
    );
    if (Number.isFinite(distM)) speedMps = distM / dtS;
  }
  const exertionNorm = Math.min(1, Math.max(0, (speedMps - 2) / 14 + (inWater ? 0.35 : 0)));

  Object.assign(opts.stepInputs, {
    altitudeM: footH,
    exerting: speedMps > 5.5 || inWater,
    inWater,
    inFreshwater,
    sheltered: opts.insideCamp || bSheltered,
    pressurized: effectivePress,
    airDensity: airDensityApprox(spec, footH),
    sunVisible,
    biomeHeatC:
      (countPackItem(pack, 'warm-cloak') > 0 ? 12 : 0) +
      (bSheltered ? Math.round((opts.buildingState?.hearthWarmth ?? 0) * 12) : 0) +
      (opts.ecologyState?.tempDeltaC ?? 0),
    precipCooling: effectivePress
      ? 0
      : Math.min(1, opts.precipCooling * (opts.ecologyState?.wetnessScale ?? 1)),
    windMps: effectivePress
      ? 0
      : Math.max(opts.windMps, Math.max(0, footH * 0.01)) *
        (bSheltered ? 1 - 0.75 * (opts.buildingState?.enclosure ?? 0.5) : 1),
  });

  const surv = getSurvivalState(world);
  const wasDown = surv.needsRespawn;
  stepSurvivalState(surv, opts.stepInputs, dtS, DEFAULT_SURVIVAL_TUNING, opts.profile ?? undefined);
  stepSurvivalCamps(world, dtS);
  setInventorySheltered(world, surv.sheltered);
  stepSurvivalLadder(world);

  let blackedOutNow = false;
  if (!wasDown && surv.needsRespawn) {
    dropPackOnDeath(world, { owner: opts.playerId, catalog: SURVIVAL_CONTENT_CATALOG, pack });
    blackedOutNow = true;
  } else if (!surv.needsRespawn) {
    const dropped = getDroppedPack(world);
    if (dropped && dropped.owner === opts.playerId) {
      const dist = droppedPackDistanceM(spec, pos, dropped.pos);
      if (Number.isFinite(dist) && dist <= DROPPED_PACK_PICKUP_RANGE_M) {
        pickUpDroppedPack(world, opts.playerId, { catalog: SURVIVAL_CONTENT_CATALOG });
        stepSurvivalLadder(world);
      }
    }
  }
  return { sunVisible, exertionNorm, blackedOutNow };
}

export function readAdapterSnapshot(opts: {
  world: World;
  spec: RingSpec | undefined;
  ringKey: string;
  scopeKey: string;
  activeMode: SurvivalPlayMode;
  pendingMode: SurvivalPlayMode | null;
  shared: boolean;
  profile: SurvivalProfile | null;
  wakeLabel: string;
  sunVisible: number;
  exertionNorm: number;
  recipeStatuses: InventoryRecipeStatus[];
  campBonus: CampBonusSample;
  edibleHits: EdibleHit[];
}): SurvivalAdapterSnapshot {
  const { world, spec } = opts;
  const pos = world.view.pos;
  const surv = getSurvivalState(world);
  const pack = getInventoryPack(world);
  syncRecipeStatusList(pack, surv.sheltered, opts.recipeStatuses);
  evaluateCampBonusInto(world, pos, opts.campBonus);
  const camps = listCamps(world);
  const timeS = Number.isFinite(world.clock.timeS) ? world.clock.timeS : 0;
  const activeCamp = opts.campBonus.campId
    ? (camps.find((c) => c.id === opts.campBonus.campId) ?? null)
    : null;

  let nearestSpecies: EdibleHit | null = null;
  let waterSafety: 'safe' | 'filter' | 'foul' | 'salt' | null = null;
  let danger: SurvivalSurveyDangerReadout | null = null;
  if (spec && isFinitePos(pos)) {
    const sAbs = wrapAbsS(pos, spec.circumferenceM);
    try {
      if (edibleNear(spec, sAbs, pos.u, 80, opts.edibleHits) > 0)
        nearestSpecies = opts.edibleHits[0] ?? null;
    } catch {
      nearestSpecies = null;
    }
    try {
      waterSafety = waterSafetyAt(spec, sAbs, pos.u);
    } catch {
      waterSafety = null;
    }
    const lensText =
      countPackItem(pack, 'survey-lens') > 0
        ? `${nearestSpecies ? `${nearestSpecies.speciesId} (${nearestSpecies.part})` : 'no flora nearby'} · water: ${waterSafety ?? 'dry'}`
        : null;
    let sec = 'local';
    try {
      sec = sectorOf(spec, pos, (s, u) => `${s}:${u}`).sector;
    } catch {
      sec = 'local';
    }
    danger = buildSurveyDangerReadout(spec, pos, sec, lensText);
  }

  const droppedPack = getDroppedPack(world);
  const deathSnap = exportDeathSnapshot(world);
  return {
    spec,
    ringKey: opts.ringKey,
    scopeKey: opts.scopeKey,
    activeMode: opts.activeMode,
    pendingMode: opts.pendingMode,
    shared: opts.shared,
    survival: surv,
    pack,
    recipes: opts.recipeStatuses,
    profile: opts.profile,
    camps,
    activeCampLabel: opts.wakeLabel,
    ladder: ladderProgress(world),
    deathSummary: {
      diedCount: surv.respawnCount,
      lastCause: deathSnap.lastCause,
      lastWakeLabel: opts.wakeLabel,
      droppedPack,
    },
    stopSuggestion: buildStopSuggestion({
      isNight: opts.sunVisible < 0.25,
      insideCamp: opts.campBonus.inside,
      campLabel: activeCamp ? `Camp (${activeCamp.id})` : null,
      timeToDawnS: spec ? timeToDawnS(spec, timeS, pos) : 0,
    }),
    currentDanger: danger,
    nearbySpecies: nearestSpecies,
    waterSafety,
    onOptionBWindow: spec ? checkOnOptionBWindow(spec, pos) : false,
    exertionNorm: opts.exertionNorm,
  };
}

export function formatSurvivalHudDetail(
  world: World,
  visible: boolean,
  screenCuesEnabled: boolean,
  reducedMotion: boolean,
  wakeLabel: string,
): SurvivalHudDetail & {
  cues: SurvivalCuesPayload;
  packSummary: string;
  wakeLabel: string;
} {
  const surv = getSurvivalState(world);
  const pack = getInventoryPack(world);
  const cues = evaluateScreenCues(surv, screenCuesEnabled, reducedMotion);
  const topFood = pack.slots.find(
    (s) => s.itemId.includes('ration') || s.itemId.startsWith('foraged-'),
  );
  const topFlask = pack.slots.find(
    (s) => s.itemId.includes('flask') || s.itemId.includes('canteen'),
  );
  const packParts: string[] = [];
  if (topFlask) packParts.push(`${topFlask.count} flask`);
  if (topFood) packParts.push(`${topFood.count} food`);
  const packSummary =
    packParts.length > 0
      ? `Pack: ${packParts.join(', ')} (${pack.weightKg.toFixed(1)}/${pack.maxWeightKg} kg)`
      : `Pack: ${pack.slots.length}/${pack.maxSlots} slots`;
  return {
    active: surv.active,
    visible,
    hydration: surv.hydration,
    nutrition: surv.nutrition,
    warmth: surv.warmth,
    air: surv.air,
    health: surv.health,
    ambientTempC: surv.ambientTempC,
    airDensity: surv.airDensity,
    wetness: surv.wetness,
    sheltered: surv.sheltered,
    pressurized: surv.pressurized,
    alert: surv.alert,
    cue: { ...surv.cue },
    hazards: { ...surv.hazards },
    needsRespawn: surv.needsRespawn,
    lastFallSpeedMps: surv.lastFallSpeedMps,
    lastFallDamage: surv.lastFallDamage,
    respawnCount: surv.respawnCount,
    cues,
    packSummary,
    wakeLabel,
  };
}

export function formatInventoryHudDetail(
  world: World,
  visible: boolean,
  recipeStatuses: InventoryRecipeStatus[],
): InventoryHudDetail {
  const surv = getSurvivalState(world);
  const pack = getInventoryPack(world);
  syncRecipeStatusList(pack, surv.sheltered, recipeStatuses);
  return {
    active: surv.active,
    visible,
    maxSlots: pack.maxSlots,
    usedSlots: pack.slots.length,
    weightKg: pack.weightKg,
    maxWeightKg: pack.maxWeightKg,
    overloaded: pack.weightKg > pack.maxWeightKg,
    sheltered: surv.sheltered,
    slots: pack.slots,
    recipes: recipeStatuses,
    harvestedCount: pack.harvestedCount,
    craftedCount: pack.craftedCount,
    salvagedCount: pack.salvagedCount,
    dropOnDeathPolicy: 'drop-shelter',
  };
}
