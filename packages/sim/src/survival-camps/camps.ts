// M5 Survival Camps runtime: makeCamp, setWakePoint, wakePointOf, campStore, enclosure warmth,
// and O(N) typed-array spatial lookup under 0.02 ms / 50 camps (#5962).
import { absS, deltaPosS, floorMod, type RingPos, type RingSpec } from '@arcward/core';
import { obs } from '@arcward/obs';
import {
  createShelterEnclosureSample,
  evaluateShelterEnclosureInto,
  getBuildingInstanceBuffer,
} from '../building/public.ts';
import type { World } from '../core/types.ts';
import { getInventoryPack, type InventoryPack } from '../inventory/public.ts';
import {
  getSurvivalState,
  isSurvivalPosOnOptionBWindow,
  setSurvivalShelterPos,
  survivalEnabled,
} from '../survival/public.ts';
import {
  BANNED_CAMP_KEYS,
  type CampRuntime,
  clampCampFinite,
  copyCampPos,
  formatCampAddress,
  getExistingCampRuntime,
  getOrCreateCampRuntime,
  isFiniteCampPos,
  normaliseCampRingPos,
  safeNowS,
  syncCampState,
  syncPackedCampSlot,
} from './runtime.ts';
import {
  consumeCampKitMaterials,
  createCampStore,
  transferFromCampStore,
  transferToCampStore,
} from './store.ts';
import {
  CAMP_FIRE_KIT_ID,
  CAMP_LEAN_TO_ID,
  type CampBonusSample,
  type CampBuildSource,
  type CampCatalogLike,
  type CampEnclosureInput,
  type CampId,
  type CampRecord,
  type CampStoreOptions,
  type CampTransferResult,
  DEFAULT_CAMP_RADIUS_M,
  DEFAULT_CAMP_RECOVERY_MULT,
  DEFAULT_CAMP_STORE_SLOTS,
  DEFAULT_CAMP_STORE_WEIGHT_KG,
  DEFAULT_CAMP_WARMTH_C,
  MAX_SURVIVAL_CAMPS,
  type MakeCampOptions,
  SURVIVAL_CAMP_MADE_EVENT,
} from './types.ts';

const scratchEnclosure = createShelterEnclosureSample();
const scratchCampBonus = createCampBonusSample();

function resolveCampMinutesSinceStart(
  rt: CampRuntime,
  world: World,
  explicitElapsedS?: number,
): number {
  let elapsedS: number;
  if (
    typeof explicitElapsedS === 'number' &&
    Number.isFinite(explicitElapsedS) &&
    explicitElapsedS >= 0
  ) {
    elapsedS = explicitElapsedS;
  } else {
    const startS = rt.survivalStartS ?? safeNowS(world);
    const clockElapsed = Math.max(0, safeNowS(world) - startS);
    elapsedS = Math.max(rt.accumulatedActiveS, clockElapsed);
  }
  return Math.round((elapsedS / 60) * 100) / 100;
}

function extractEnclosureStrength(
  world: World,
  ring: RingSpec,
  pos: Readonly<RingPos>,
  explicit: CampEnclosureInput | null | undefined,
  recorded: CampEnclosureInput | null,
): { enclosureFactor: number; hearthWarmth: number; hasBuiltHearth: boolean } {
  const parts = getBuildingInstanceBuffer(world);
  evaluateShelterEnclosureInto(parts, ring, pos, undefined, scratchEnclosure);
  const src = explicit ?? recorded;
  const extFactor = src ? clampCampFinite(src.enclosureFactor ?? src.enclosure, 0, 1, 0) : 0;
  const extHearth = src ? clampCampFinite(src.hearthWarmth, 0, 1, 0) : 0;
  const extBeacon = Boolean(src?.hasBeacon || (src?.beaconCount ?? 0) > 0);
  const enclosureFactor = Math.max(scratchEnclosure.enclosureFactor, extFactor);
  const hearthWarmth = Math.max(scratchEnclosure.hearthWarmth, extHearth);
  const hasBuiltHearth =
    scratchEnclosure.beaconCount > 0 ||
    scratchEnclosure.hearthWarmth >= 0.25 ||
    extBeacon ||
    extHearth >= 0.25;
  return { enclosureFactor, hearthWarmth, hasBuiltHearth };
}

/** Allocates a zero-allocation bonus sample struct for hot-path camp queries. */
export function createCampBonusSample(): CampBonusSample {
  return {
    inside: false,
    campId: null,
    distanceM: Infinity,
    warmthC: 0,
    recoveryMultiplier: 1,
    enclosureWarmth: 0,
    sheltered: false,
  };
}

/**
 * Registers or overrides a loaded `@arcward/content` survival item catalog (`loadSurvivalItems()`)
 * on `world` so camp stores inherit content weights and stack caps directly.
 */
export function setSurvivalItemCatalog(world: World, catalog: CampCatalogLike | undefined): void {
  getOrCreateCampRuntime(world).catalog = catalog;
}

/** Records the ring's landing/arrival position used by `wakePointOf` before any camp is made. */
export function setArrivalPoint(world: World, pos: Readonly<RingPos> | null): void {
  const rt = getOrCreateCampRuntime(world);
  syncCampState(rt, world);
  rt.arrivalPos = isFiniteCampPos(pos) ? copyCampPos(pos) : null;
}

/** Feeds `SURVIVAL_BUILDING_ENCLOSURE_EVENT` warmth & hearth state into camp thermal calculations. */
export function recordBuildingEnclosure(world: World, detail: CampEnclosureInput | null): void {
  const rt = getOrCreateCampRuntime(world);
  syncCampState(rt, world);
  rt.lastEnclosure = detail ? { ...detail } : null;
}

/** Sets survival mode start clock reference (s) for `minutesSinceStart` telemetry. */
export function setSurvivalStartTime(world: World, startS: number): void {
  const rt = getOrCreateCampRuntime(world);
  syncCampState(rt, world);
  if (Number.isFinite(startS)) {
    rt.survivalStartS = startS;
  }
}

/**
 * Establishes a camp at `pos` consuming a `fire-kit` and `lean-to` from inventory (or using a built
 * shelter hearth), emitting `survival.camp_made`, and initializing a pack-shaped camp store.
 */
export function makeCamp(
  world: World,
  pos: Readonly<RingPos>,
  opts?: MakeCampOptions,
): CampId | null {
  if (!world || typeof world !== 'object' || !survivalEnabled(world)) return null;
  const rt = getOrCreateCampRuntime(world);
  syncCampState(rt, world);
  const ring = world.ring;
  if (
    !ring ||
    !Number.isFinite(ring.circumferenceM) ||
    ring.circumferenceM <= 0 ||
    !isFiniteCampPos(pos)
  ) {
    return null;
  }
  if (rt.camps.length >= MAX_SURVIVAL_CAMPS) return null;

  const normPos = normaliseCampRingPos(ring, pos);
  if (isSurvivalPosOnOptionBWindow(ring, normPos)) return null;

  const enc = extractEnclosureStrength(world, ring, normPos, opts?.enclosure, rt.lastEnclosure);
  const builtHearthAvailable = opts?.builtHearth === true || enc.hasBuiltHearth;

  let source: CampBuildSource;
  if (builtHearthAvailable && opts?.builtHearth !== false) {
    const pack = opts?.pack ?? getInventoryPack(world);
    if (!opts?.builtHearth && consumeCampKitMaterials(pack, CAMP_FIRE_KIT_ID, CAMP_LEAN_TO_ID)) {
      source = 'kit';
    } else {
      source = 'hearth';
    }
  } else {
    const pack = opts?.pack ?? getInventoryPack(world);
    if (!consumeCampKitMaterials(pack, CAMP_FIRE_KIT_ID, CAMP_LEAN_TO_ID)) {
      return null;
    }
    source = 'kit';
  }

  const radiusM = clampCampFinite(opts?.radiusM, 2, 64, DEFAULT_CAMP_RADIUS_M);
  const baseWarmth = clampCampFinite(opts?.warmthC, 0, 40, DEFAULT_CAMP_WARMTH_C);
  const enclosureBoostC = enc.enclosureFactor * 6 + enc.hearthWarmth * 12;
  const warmthC =
    Math.round(clampCampFinite(baseWarmth + enclosureBoostC, 0, 50, baseWarmth) * 100) / 100;
  const recoveryMultiplier = clampCampFinite(
    opts?.recoveryMultiplier,
    1,
    4,
    DEFAULT_CAMP_RECOVERY_MULT,
  );
  const storeSlots = clampCampFinite(opts?.storeMaxSlots, 1, 64, DEFAULT_CAMP_STORE_SLOTS);
  const storeWeightKg = clampCampFinite(
    opts?.storeMaxWeightKg,
    1,
    1000,
    DEFAULT_CAMP_STORE_WEIGHT_KG,
  );
  const store = createCampStore(Math.trunc(storeSlots), storeWeightKg);

  const id: CampId = `camp-${rt.nextCampSeq++}`;
  const createdAtS = safeNowS(world);
  const minutesSinceStart = resolveCampMinutesSinceStart(rt, world, opts?.survivalElapsedS);
  const address = formatCampAddress(world, ring, normPos);

  const camp: CampRecord = {
    id,
    pos: normPos,
    radiusM,
    warmthC,
    recoveryMultiplier,
    source,
    enclosureFactor: enc.enclosureFactor,
    hearthWarmth: enc.hearthWarmth,
    store,
    createdAtS,
    minutesSinceStart,
    address,
  };

  const idx = rt.camps.length;
  rt.camps.push(camp);
  rt.byId.set(id, idx);
  syncPackedCampSlot(rt, idx, camp);

  if (rt.activeWakeCampId === null || opts?.setAsWakePoint === true) {
    rt.activeWakeCampId = id;
    setSurvivalShelterPos(world, normPos, radiusM);
  }

  obs.event(SURVIVAL_CAMP_MADE_EVENT, {
    campId: id,
    source,
    address,
    minutesSinceStart,
  });

  return id;
}

/** Moves the active respawn wake point to `campId`, leaving earlier camps intact as item stores. */
export function setWakePoint(world: World, campId: CampId): boolean {
  if (!world || typeof world !== 'object' || !survivalEnabled(world)) return false;
  if (typeof campId !== 'string' || BANNED_CAMP_KEYS.has(campId)) return false;
  const rt = getOrCreateCampRuntime(world);
  syncCampState(rt, world);
  const idx = rt.byId.get(campId);
  if (idx === undefined) return false;
  const camp = rt.camps[idx];
  if (!camp) return false;
  rt.activeWakeCampId = campId;
  setSurvivalShelterPos(world, camp.pos, camp.radiusM);
  return true;
}

/** Returns the active wake camp position, or the arrival position when no camp exists. */
export function wakePointOf(world: World, fallbackArrivalPos?: Readonly<RingPos>): RingPos {
  const rt = getOrCreateCampRuntime(world);
  syncCampState(rt, world);
  if (rt.activeWakeCampId !== null) {
    const idx = rt.byId.get(rt.activeWakeCampId);
    const camp = idx !== undefined ? rt.camps[idx] : undefined;
    if (camp) return copyCampPos(camp.pos);
  }
  if (rt.arrivalPos) return copyCampPos(rt.arrivalPos);
  if (isFiniteCampPos(fallbackArrivalPos)) return copyCampPos(fallbackArrivalPos);
  return { ts0: 0, s: 0, u: 0, h: 0 };
}

/** Returns the pack-shaped storage cache bound to `campId`, or `null` if unknown. */
export function campStore(world: World, campId: CampId): InventoryPack | null {
  if (!world || typeof world !== 'object') return null;
  if (typeof campId !== 'string' || BANNED_CAMP_KEYS.has(campId)) return null;
  const rt = getOrCreateCampRuntime(world);
  syncCampState(rt, world);
  const idx = rt.byId.get(campId);
  if (idx === undefined) return null;
  return rt.camps[idx]?.store ?? null;
}

/** Deposits `count` of `itemId` from player pack (or directly when `fromPack: false`) into `campId`'s store. */
export function storeItemInCamp(
  world: World,
  campId: CampId,
  itemId: string,
  count = 1,
  opts?: CampStoreOptions,
): CampTransferResult {
  if (!world || typeof world !== 'object' || !survivalEnabled(world)) {
    return { ok: false, reason: 'inactive', count: 0 };
  }
  const rt = getOrCreateCampRuntime(world);
  syncCampState(rt, world);
  const store = campStore(world, campId);
  if (!store) return { ok: false, reason: 'missing-camp', count: 0 };
  const sourcePack = opts?.fromPack === false ? null : (opts?.pack ?? getInventoryPack(world));
  return transferToCampStore(store, itemId, count, sourcePack, opts?.catalog ?? rt.catalog);
}

/** Withdraws `count` of `itemId` from `campId`'s store into player pack (or discards/removes when `toPack: false`). */
export function takeItemFromCamp(
  world: World,
  campId: CampId,
  itemId: string,
  count = 1,
  opts?: CampStoreOptions,
): CampTransferResult {
  if (!world || typeof world !== 'object' || !survivalEnabled(world)) {
    return { ok: false, reason: 'inactive', count: 0 };
  }
  const rt = getOrCreateCampRuntime(world);
  syncCampState(rt, world);
  const store = campStore(world, campId);
  if (!store) return { ok: false, reason: 'missing-camp', count: 0 };
  const targetPack = opts?.toPack === false ? null : (opts?.pack ?? getInventoryPack(world));
  return transferFromCampStore(store, itemId, count, targetPack, opts?.catalog ?? rt.catalog);
}

/** Returns read-only view of established camps on the current ring. */
export function listCamps(world: World): readonly CampRecord[] {
  const rt = getOrCreateCampRuntime(world);
  syncCampState(rt, world);
  return rt.camps;
}

/** Looks up one camp record by ID on the current ring. */
export function getCamp(world: World, campId: CampId): CampRecord | null {
  if (typeof campId !== 'string' || BANNED_CAMP_KEYS.has(campId)) return null;
  const rt = getOrCreateCampRuntime(world);
  syncCampState(rt, world);
  const idx = rt.byId.get(campId);
  return idx !== undefined ? (rt.camps[idx] ?? null) : null;
}

/**
 * Zero-allocation O(N) spatial scan finding the strongest camp sanctuary around `pos`
 * (`< 0.02 ms` per tick across 50 camps).
 */
export function evaluateCampBonusInto(
  world: World,
  pos: Readonly<RingPos>,
  out: CampBonusSample,
): void {
  out.inside = false;
  out.campId = null;
  out.distanceM = Infinity;
  out.warmthC = 0;
  out.recoveryMultiplier = 1;
  out.enclosureWarmth = 0;
  out.sheltered = false;

  if (!world || typeof world !== 'object' || !survivalEnabled(world)) return;
  const rt = getExistingCampRuntime(world);
  if (!rt || rt.lastRing !== world.ring || rt.camps.length === 0) return;
  const ring = world.ring;
  if (!ring || !Number.isFinite(ring.circumferenceM) || ring.circumferenceM <= 0) return;
  if (!isFiniteCampPos(pos)) return;

  const C = ring.circumferenceM;
  const pAbsS = floorMod(absS(pos), C);
  const pU = pos.u;
  const pH = pos.h;
  const count = rt.camps.length;

  const halfC = C * 0.5;
  let bestIdx = -1;
  let bestDistSq = Infinity;

  for (let i = 0; i < count; i++) {
    const campAbsS = rt.posAbsS[i] ?? 0;
    const campU = rt.posU[i] ?? 0;
    const campH = rt.posH[i] ?? 0;
    const rSq = rt.radiusSq[i] ?? 0;
    let ds = pAbsS - campAbsS;
    if (ds > halfC) ds -= C;
    else if (ds < -halfC) ds += C;
    const du = pU - campU;
    const dh = pH - campH;
    const distSq = ds * ds + du * du + dh * dh;
    if (distSq <= rSq && distSq < bestDistSq) {
      bestDistSq = distSq;
      bestIdx = i;
    }
  }

  if (bestIdx >= 0) {
    const camp = rt.camps[bestIdx];
    if (!camp) return;
    out.inside = true;
    out.campId = camp.id;
    out.distanceM = Math.sqrt(bestDistSq);
    out.warmthC = rt.warmthC[bestIdx] ?? 0;
    out.recoveryMultiplier = rt.recoveryMult[bestIdx] ?? 1;
    out.enclosureWarmth = rt.hearthWarmth[bestIdx] ?? 0;
    out.sheltered = true;
  }
}

/**
 * Advances survival elapsed tracking and applies camp warmth + recovery inside any camp's radius.
 * Dormant zero-cost no-op when `?flags=survival` is off.
 */
export function stepSurvivalCamps(world: World, dtS: number): boolean {
  if (!world || typeof world !== 'object' || !survivalEnabled(world)) return false;
  const rt = getOrCreateCampRuntime(world);
  syncCampState(rt, world);
  const safeDt = Number.isFinite(dtS) && dtS > 0 ? Math.min(dtS, 60) : 0;
  if (safeDt > 0) {
    rt.accumulatedActiveS += safeDt;
  }
  if (rt.camps.length === 0 || !world.ring || safeDt <= 0) return false;

  evaluateCampBonusInto(world, world.view.pos, scratchCampBonus);
  if (!scratchCampBonus.inside) return false;

  const state = getSurvivalState(world);
  if (state.needsRespawn) return true;

  state.sheltered = true;
  state.hazards.sheltered = true;
  const warmthGain =
    (3 + scratchCampBonus.enclosureWarmth * 6) * scratchCampBonus.recoveryMultiplier * safeDt;
  const healthGain = 0.75 * scratchCampBonus.recoveryMultiplier * safeDt;
  state.warmth = Math.min(100, Math.max(0, state.warmth + warmthGain));
  state.health = Math.min(100, Math.max(0, state.health + healthGain));
  if (state.warmth > 25) {
    state.hazards.chilled = false;
  }
  return true;
}

/** Exposes ring distance helper cleanly for UI/camp range diagnostics without duplicating wrap math. */
export function campDistanceM(ring: RingSpec, a: Readonly<RingPos>, b: Readonly<RingPos>): number {
  if (!ring || !Number.isFinite(ring.circumferenceM) || ring.circumferenceM <= 0) return Infinity;
  if (!isFiniteCampPos(a) || !isFiniteCampPos(b)) return Infinity;
  const ds = deltaPosS(a, b, ring.circumferenceM);
  const du = a.u - b.u;
  const dh = a.h - b.h;
  return Math.sqrt(ds * ds + du * du + dh * dh);
}
