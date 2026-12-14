// M5 Survival Death & Dropped Pack mechanics (#5965, Design 75 §6).
import type { RingPos } from '@arcward/core';
import { obs } from '@arcward/obs';
import type { World } from '../core/types.ts';
import { DEFAULT_FOV_RAD, teleport } from '../core/world.ts';
import {
  getInventoryItemDef,
  getInventoryPack,
  grantPackItem,
  type InventoryItemKind,
  type InventoryPack,
  inventoryEnabled,
  recomputePackWeight,
} from '../inventory/public.ts';
import { EYE_HEIGHT_M } from '../player/capsule.ts';
import { getPlayerState } from '../player/system.ts';
import {
  computeAlertLevel,
  computeNeedCueLevel,
  DEFAULT_SURVIVAL_TUNING,
  getSurvivalArrivalPos,
  getSurvivalState,
  type SurvivalState,
  snapSurvivalPosToLandStripInto,
  survivalEnabled,
} from '../survival/public.ts';
import { listCamps, setArrivalPoint, wakePointOf } from '../survival-camps/public.ts';
import {
  BANNED_DEATH_KEYS,
  copyRingPos,
  DEFAULT_WORN_GEAR_IDS,
  formatDeathAddress,
  getExistingDeathRuntime,
  getOrCreateDeathRuntime,
  isFiniteRingPos,
  lookupCatalogItem,
  normaliseDeathRingPos,
  safeDeathNowS,
  syncCachedViewMarker,
  syncDeathRuntimeRing,
} from './runtime.ts';
import {
  type BlackoutOptions,
  type BlackoutResult,
  DEFAULT_DEATH_OWNER,
  type DeathCatalogItemInput,
  type DeathCatalogLike,
  type DeathCause,
  type DropPackOnDeathOptions,
  type DroppedPack,
  type DroppedPackItem,
  type DroppedPackMarker,
  type PickUpDroppedPackOptions,
  SURVIVAL_DEATH_EVENT,
  type WakeFromBlackoutOptions,
} from './types.ts';

const VALID_CAUSES: ReadonlySet<string> = new Set([
  'thirst',
  'hunger',
  'cold',
  'air',
  'fall',
  'hazard',
]);
const scratchRawWakePos: RingPos = { ts0: 0, s: 0, u: 0, h: 0 };
const scratchSnappedWakePos: RingPos = { ts0: 0, s: 0, u: 0, h: 0 };

/** Sets the local or shared-world player ID recorded as owner of any dropped pack. */
export function setDeathOwner(world: World, playerId: string): void {
  if (!world || typeof world !== 'object') return;
  if (typeof playerId !== 'string' || BANNED_DEATH_KEYS.has(playerId)) return;
  const trimmed = playerId.trim();
  const rt = getOrCreateDeathRuntime(world);
  syncDeathRuntimeRing(rt, world);
  rt.ownerId = trimmed.length > 0 ? trimmed : DEFAULT_DEATH_OWNER;
}

/** Registers the ring's fallback arrival wake point used when no camp wake point exists. */
export function setDeathArrivalPoint(world: World, pos: Readonly<RingPos>): boolean {
  if (!world || typeof world !== 'object' || !isFiniteRingPos(pos)) return false;
  const rt = getOrCreateDeathRuntime(world);
  syncDeathRuntimeRing(rt, world);
  rt.arrivalPos = normaliseDeathRingPos(world.ring, pos);
  setArrivalPoint(world, rt.arrivalPos);
  return true;
}

/** Registers the active `@arcward/content` survival items catalog for `worn` checks & pickups. */
export function setDeathItemCatalog(world: World, catalog: DeathCatalogLike | undefined): void {
  if (!world || typeof world !== 'object') return;
  const rt = getOrCreateDeathRuntime(world);
  syncDeathRuntimeRing(rt, world);
  rt.catalog = catalog;
}

/** Classifies the cause of death deterministically from `SurvivalState` (or explicit override). */
export function inferDeathCause(state: Readonly<SurvivalState>, override?: DeathCause): DeathCause {
  if (override && VALID_CAUSES.has(override)) return override;
  if (state.hazards.fallImpact && state.lastFallDamage > 0) return 'fall';
  if (state.air <= 0) return 'air';
  if (state.hydration <= 0) return 'thirst';
  if (state.nutrition <= 0) return 'hunger';
  if (state.warmth <= 0) return 'cold';
  if (state.hazards.hypoxia) return 'air';
  if (state.hazards.dehydrated) return 'thirst';
  if (state.hazards.hungry) return 'hunger';
  if (state.hazards.chilled) return 'cold';
  return 'hazard';
}

function isItemWorn(
  itemId: string,
  catalog: DeathCatalogLike | undefined,
  extraWorn?: ReadonlySet<string> | readonly string[],
): boolean {
  if (DEFAULT_WORN_GEAR_IDS.has(itemId)) return true;
  if (extraWorn instanceof Set && extraWorn.has(itemId)) return true;
  if (Array.isArray(extraWorn) && extraWorn.includes(itemId)) return true;
  const entry = lookupCatalogItem(catalog, itemId);
  return entry?.worn === true;
}

function partitionPackAndDrop(
  pack: InventoryPack,
  catalog: DeathCatalogLike | undefined,
  extraWorn?: ReadonlySet<string> | readonly string[],
): { items: DroppedPackItem[]; keptWornCount: number; droppedCount: number } {
  const keptSlots = [];
  const droppedTotals = new Map<string, number>();
  let keptWornCount = 0;
  let droppedCount = 0;

  for (let i = 0; i < pack.slots.length; i++) {
    const slot = pack.slots[i];
    if (!slot || slot.count <= 0) continue;
    if (isItemWorn(slot.itemId, catalog, extraWorn)) {
      keptSlots.push(slot);
      keptWornCount += slot.count;
    } else {
      droppedTotals.set(slot.itemId, (droppedTotals.get(slot.itemId) ?? 0) + slot.count);
      droppedCount += slot.count;
    }
  }

  pack.slots.length = 0;
  for (let i = 0; i < keptSlots.length; i++) {
    const slot = keptSlots[i];
    if (slot) pack.slots.push(slot);
  }
  recomputePackWeight(pack);

  const items: DroppedPackItem[] = [];
  for (const [itemId, count] of droppedTotals) {
    items.push({ itemId, count });
  }
  return { items, keptWornCount, droppedCount };
}

/**
 * Drops all carried (non-worn) items into a single `DroppedPack` at the player's fall site,
 * replaces any previous uncollected pack, and emits `obs.event('survival.death', { cause, address })`.
 */
export function dropPackOnDeath(world: World, opts?: DropPackOnDeathOptions): DroppedPack | null {
  if (!world || typeof world !== 'object' || !survivalEnabled(world)) return null;
  const rt = getOrCreateDeathRuntime(world);
  syncDeathRuntimeRing(rt, world);

  const surv = getSurvivalState(world);
  const cause = inferDeathCause(surv, opts?.cause);
  const rawPos = isFiniteRingPos(world.view.pos)
    ? world.view.pos
    : { ts0: 0, s: 0, u: 0, h: EYE_HEIGHT_M };
  const dropPos = normaliseDeathRingPos(world.ring, rawPos);
  const address =
    typeof opts?.address === 'string' && opts.address.length > 0
      ? opts.address
      : formatDeathAddress(world, world.ring, dropPos);

  const catalog = opts?.catalog ?? rt.catalog;
  const pack = opts?.pack ?? (inventoryEnabled(world) ? getInventoryPack(world) : null);
  const partitioned = pack
    ? partitionPackAndDrop(pack, catalog, opts?.wornItemIds)
    : { items: [], keptWornCount: 0, droppedCount: 0 };

  const ownerCandidate =
    typeof opts?.owner === 'string' && opts.owner.trim().length > 0
      ? opts.owner.trim()
      : rt.ownerId;
  const owner = BANNED_DEATH_KEYS.has(ownerCandidate) ? DEFAULT_DEATH_OWNER : ownerCandidate;

  const dropped: DroppedPack = {
    id: `pack-${rt.nextDeathSeq++}`,
    owner,
    pos: dropPos,
    items: partitioned.items,
    createdS: safeDeathNowS(world, opts?.nowS),
  };

  rt.droppedPack = dropped;
  rt.lastCause = cause;
  rt.handledCurrentBlackout = true;
  syncCachedViewMarker(rt);

  obs.event(SURVIVAL_DEATH_EVENT, { cause, address });
  return dropped;
}

function resolveWakePosition(world: World, opts?: WakeFromBlackoutOptions): RingPos {
  const fromResolver = opts?.resolveWakePoint?.(world);
  if (isFiniteRingPos(fromResolver)) return copyRingPos(fromResolver);
  if (isFiniteRingPos(opts?.wakePoint)) return copyRingPos(opts.wakePoint);
  const surv = getSurvivalState(world);
  const rt = getExistingDeathRuntime(world);
  const arrivalFallback =
    (rt && isFiniteRingPos(rt.arrivalPos) ? rt.arrivalPos : null) ??
    getSurvivalArrivalPos(world) ??
    undefined;
  if (listCamps(world).length > 0) {
    return wakePointOf(world, arrivalFallback);
  }
  if (isFiniteRingPos(surv.shelterPos)) return copyRingPos(surv.shelterPos);
  return wakePointOf(world, arrivalFallback);
}

/**
 * Wakes the player at their active camp (or arrival point if no camp exists) with needs
 * restored to ~2/3 and hazards cleared. Never respawns in place at the fall site.
 */
export function wakeFromBlackout(world: World, opts?: WakeFromBlackoutOptions): RingPos | null {
  if (!world || typeof world !== 'object' || !survivalEnabled(world)) return null;
  const rt = getOrCreateDeathRuntime(world);
  syncDeathRuntimeRing(rt, world);

  const rawWake = resolveWakePosition(world, opts);
  scratchRawWakePos.ts0 = rawWake.ts0;
  scratchRawWakePos.s = rawWake.s;
  scratchRawWakePos.u = rawWake.u;
  scratchRawWakePos.h = rawWake.h + EYE_HEIGHT_M;
  snapSurvivalPosToLandStripInto(world.ring, scratchRawWakePos, scratchSnappedWakePos);

  const yaw = Number.isFinite(world.view.yaw) ? world.view.yaw : 0;
  const pitch = Number.isFinite(world.view.pitch) ? world.view.pitch : 0;
  teleport(world, scratchSnappedWakePos, [yaw, pitch]);
  world.view.fovRad = DEFAULT_FOV_RAD;

  const player = getPlayerState(world) as {
    velS: number;
    velU: number;
    velH: number;
    grounded: boolean;
  } | null;
  if (player) {
    player.velS = 0;
    player.velU = 0;
    player.velH = 0;
    player.grounded = true;
  }

  const surv = getSurvivalState(world);
  surv.health = DEFAULT_SURVIVAL_TUNING.respawnHealth;
  surv.hydration = DEFAULT_SURVIVAL_TUNING.respawnHydration;
  surv.nutrition = DEFAULT_SURVIVAL_TUNING.respawnNutrition;
  surv.warmth = DEFAULT_SURVIVAL_TUNING.respawnWarmth;
  surv.air = 100;
  surv.wetness = 0;
  surv.needsRespawn = false;
  surv.lastFallDamage = 0;
  surv.lastFallSpeedMps = 0;
  surv.hazards.dehydrated = false;
  surv.hazards.hungry = false;
  surv.hazards.chilled = false;
  surv.hazards.hypoxia = false;
  surv.hazards.overheated = false;
  surv.hazards.incapacitated = false;
  surv.hazards.fallImpact = false;
  if (surv.cue && typeof surv.cue === 'object') {
    surv.cue.hydration = computeNeedCueLevel(surv.hydration);
    surv.cue.nutrition = computeNeedCueLevel(surv.nutrition);
    surv.cue.warmth = computeNeedCueLevel(surv.warmth);
    surv.cue.air = computeNeedCueLevel(surv.air);
  }
  surv.alert = computeAlertLevel(surv, DEFAULT_SURVIVAL_TUNING);
  surv.respawnCount++;

  rt.handledCurrentBlackout = false;
  return copyRingPos(scratchSnappedWakePos);
}

/** Combined blackout flow: drops carried items (keeping worn gear) and wakes at camp/arrival. */
export function handleSurvivalBlackout(world: World, opts?: BlackoutOptions): BlackoutResult {
  if (!world || typeof world !== 'object' || !survivalEnabled(world)) {
    return {
      died: false,
      cause: null,
      droppedPack: null,
      wakePos: null,
      keptWornCount: 0,
      droppedItemCount: 0,
      address: '',
    };
  }
  const rt = getOrCreateDeathRuntime(world);
  syncDeathRuntimeRing(rt, world);
  const surv = getSurvivalState(world);
  if (!surv.needsRespawn && surv.health > 0) {
    return {
      died: false,
      cause: null,
      droppedPack: null,
      wakePos: null,
      keptWornCount: 0,
      droppedItemCount: 0,
      address: '',
    };
  }

  const catalog = opts?.catalog ?? rt.catalog;
  const pack = opts?.pack ?? (inventoryEnabled(world) ? getInventoryPack(world) : null);
  const keptBefore = pack
    ? pack.slots.reduce(
        (n, s) => (s && isItemWorn(s.itemId, catalog, opts?.wornItemIds) ? n + s.count : n),
        0,
      )
    : 0;

  const dropped =
    rt.handledCurrentBlackout && rt.droppedPack != null
      ? rt.droppedPack
      : dropPackOnDeath(world, opts);
  const droppedItemCount = dropped ? dropped.items.reduce((n, item) => n + item.count, 0) : 0;
  const cause = rt.lastCause;
  const address = dropped ? formatDeathAddress(world, world.ring, dropped.pos) : '';
  const wakePos = wakeFromBlackout(world, opts);

  return {
    died: true,
    cause,
    droppedPack: dropped,
    wakePos,
    keptWornCount: keptBefore,
    droppedItemCount,
    address,
  };
}

function normalizeCatalogKind(rawKind: string | undefined): InventoryItemKind {
  if (rawKind === 'material' || rawKind === 'terrain') return 'terrain';
  if (rawKind === 'flora' || rawKind === 'food') return 'flora';
  if (rawKind === 'salvage' || rawKind === 'part') return 'salvage';
  if (rawKind === 'ration' || rawKind === 'water') return 'ration';
  return 'gear';
}

function grantCatalogFallbackItem(
  pack: InventoryPack,
  def: DeathCatalogItemInput,
  count: number,
): number {
  const unitWeightKg =
    typeof def.unitWeightKg === 'number' &&
    Number.isFinite(def.unitWeightKg) &&
    def.unitWeightKg >= 0
      ? def.unitWeightKg
      : typeof def.weightKg === 'number' && Number.isFinite(def.weightKg) && def.weightKg >= 0
        ? def.weightKg
        : 0.5;
  const maxStack =
    typeof def.maxStack === 'number' && Number.isFinite(def.maxStack) && def.maxStack >= 1
      ? Math.trunc(def.maxStack)
      : 16;
  const label = typeof def.label === 'string' && def.label.length > 0 ? def.label : def.id;
  const kind = normalizeCatalogKind(def.kind);

  recomputePackWeight(pack);
  let remaining = Math.trunc(count);
  let granted = 0;

  for (let i = 0; i < pack.slots.length && remaining > 0; i++) {
    const slot = pack.slots[i];
    if (!slot || slot.itemId !== def.id || slot.count >= slot.maxStack) continue;
    const roomWeight =
      unitWeightKg > 0
        ? Math.floor((pack.maxWeightKg - pack.weightKg + 1e-6) / unitWeightKg)
        : remaining;
    const add = Math.min(remaining, slot.maxStack - slot.count, Math.max(0, roomWeight));
    if (add <= 0) break;
    slot.count += add;
    recomputePackWeight(pack);
    remaining -= add;
    granted += add;
  }

  while (remaining > 0 && pack.slots.length < pack.maxSlots) {
    const roomWeight =
      unitWeightKg > 0
        ? Math.floor((pack.maxWeightKg - pack.weightKg + 1e-6) / unitWeightKg)
        : remaining;
    const add = Math.min(remaining, maxStack, Math.max(0, roomWeight));
    if (add <= 0) break;
    pack.slots.push({
      itemId: def.id,
      label,
      kind,
      count: add,
      maxStack,
      unitWeightKg,
      totalWeightKg: Math.round(add * unitWeightKg * 1000) / 1000,
    });
    recomputePackWeight(pack);
    remaining -= add;
    granted += add;
  }

  return granted;
}

/**
 * Fetches the world's single dropped pack for `playerId`, enforcing shared-world owner checks
 * and pack slot/weight limits. Keeps any uncollected remainder on the ground until fetched.
 */
export function pickUpDroppedPack(
  world: World,
  playerId: string,
  opts?: PickUpDroppedPackOptions,
): boolean {
  if (!world || typeof world !== 'object' || !survivalEnabled(world)) return false;
  if (typeof playerId !== 'string' || BANNED_DEATH_KEYS.has(playerId)) return false;
  const requester = playerId.trim();
  if (requester.length === 0) return false;

  const rt = getOrCreateDeathRuntime(world);
  syncDeathRuntimeRing(rt, world);
  const dropped = rt.droppedPack;
  if (!dropped) return false;
  if (dropped.owner !== requester) return false;

  if (dropped.items.length === 0) {
    rt.droppedPack = null;
    return true;
  }

  const pack = opts?.pack ?? getInventoryPack(world);
  const catalog = opts?.catalog ?? rt.catalog;
  const leftover: { itemId: string; count: number }[] = [];
  let anyGranted = false;

  for (let i = 0; i < dropped.items.length; i++) {
    const entry = dropped.items[i];
    if (!entry || entry.count <= 0) continue;
    let granted = 0;
    if (getInventoryItemDef(entry.itemId)) {
      granted = grantPackItem(pack, entry.itemId, entry.count, true).granted;
    } else {
      const catDef = lookupCatalogItem(catalog, entry.itemId);
      if (catDef) {
        granted = grantCatalogFallbackItem(pack, catDef, entry.count);
      }
    }
    if (granted > 0) anyGranted = true;
    const rem = entry.count - granted;
    if (rem > 0) {
      leftover.push({ itemId: entry.itemId, count: rem });
    }
  }

  if (!anyGranted) return false;

  if (leftover.length === 0) {
    rt.droppedPack = null;
  } else {
    rt.droppedPack = {
      id: dropped.id,
      owner: dropped.owner,
      pos: copyRingPos(dropped.pos),
      items: leftover,
      createdS: dropped.createdS,
    };
    syncCachedViewMarker(rt);
  }
  return true;
}

/** Returns the active dropped pack on this world, or `null` if none exists. */
export function getDroppedPack(world: World): DroppedPack | null {
  if (!world || typeof world !== 'object') return null;
  const rt = getExistingDeathRuntime(world);
  if (!rt) return null;
  syncDeathRuntimeRing(rt, world);
  return rt.droppedPack;
}

/** Allocation-free marker accessor matching `View` message `droppedPack?: { pos: RingPos }`. */
export function getDroppedPackViewMarker(world: World): DroppedPackMarker | null {
  if (!world || typeof world !== 'object') return null;
  const rt = getExistingDeathRuntime(world);
  if (!rt) return null;
  syncDeathRuntimeRing(rt, world);
  return rt.droppedPack ? rt.viewMarker : null;
}
