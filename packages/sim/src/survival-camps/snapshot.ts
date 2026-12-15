// Deterministic world snapshot export/import for survival camps (`48-keep-your-world`, #5962).
import { ringKeyForSpec } from '../atlas/ring-key.ts';
import type { World } from '../core/types.ts';
import { setSurvivalShelterPos } from '../survival/public.ts';
import {
  BANNED_CAMP_KEYS,
  clampCampFinite,
  copyCampPos,
  formatCampAddress,
  getOrCreateCampRuntime,
  isFiniteCampPos,
  normaliseCampRingPos,
  syncCampState,
  syncPackedCampSlot,
} from './runtime.ts';
import { createCampStore, exportCampStoreSnapshot, importCampStoreSnapshot } from './store.ts';
import {
  CAMP_SNAPSHOT_VERSION,
  type CampBuildSource,
  type CampCatalogLike,
  type CampRecord,
  type CampSerializedEntry,
  type CampWorldSnapshot,
  DEFAULT_CAMP_RADIUS_M,
  DEFAULT_CAMP_RECOVERY_MULT,
  DEFAULT_CAMP_STORE_SLOTS,
  DEFAULT_CAMP_STORE_WEIGHT_KG,
  DEFAULT_CAMP_WARMTH_C,
  MAX_SURVIVAL_CAMPS,
} from './types.ts';

/** Exports deterministic save-safe snapshot of all camps, active wake point, arrival datum, and stores. */
export function exportCampSnapshot(world: World): CampWorldSnapshot {
  const rt = getOrCreateCampRuntime(world);
  syncCampState(rt, world);
  const camps: CampSerializedEntry[] = [];
  for (let i = 0; i < rt.camps.length; i++) {
    const c = rt.camps[i];
    if (!c) continue;
    camps.push({
      id: c.id,
      pos: copyCampPos(c.pos),
      radiusM: c.radiusM,
      warmthC: c.warmthC,
      recoveryMultiplier: c.recoveryMultiplier,
      source: c.source,
      enclosureFactor: c.enclosureFactor,
      hearthWarmth: c.hearthWarmth,
      createdAtS: c.createdAtS,
      minutesSinceStart: c.minutesSinceStart,
      address: c.address,
      store: exportCampStoreSnapshot(c.store),
    });
  }
  return {
    v: CAMP_SNAPSHOT_VERSION,
    ringKey: world.ring ? ringKeyForSpec(world.ring) : 'unknown',
    nextCampSeq: rt.nextCampSeq,
    activeWakeCampId: rt.activeWakeCampId,
    arrivalPos: rt.arrivalPos ? copyCampPos(rt.arrivalPos) : null,
    survivalStartS: rt.survivalStartS,
    camps,
  };
}

/** Restores validated camps, wake point, arrival datum, and pack-shaped camp stores after reload. */
export function importCampSnapshot(world: World, raw: unknown, catalog?: CampCatalogLike): boolean {
  if (!world || typeof world !== 'object') return false;
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return false;
  if (!Object.hasOwn(raw, 'v') || !Object.hasOwn(raw, 'camps')) return false;
  const snap = raw as Partial<CampWorldSnapshot>;
  if (snap.v !== CAMP_SNAPSHOT_VERSION || !Array.isArray(snap.camps)) return false;

  const rt = getOrCreateCampRuntime(world);
  syncCampState(rt, world);
  const currentRingKey = world.ring ? ringKeyForSpec(world.ring) : 'unknown';
  if (
    Object.hasOwn(snap, 'ringKey') &&
    typeof snap.ringKey === 'string' &&
    snap.ringKey !== 'unknown' &&
    currentRingKey !== 'unknown' &&
    snap.ringKey !== currentRingKey
  ) {
    return false;
  }

  rt.camps.length = 0;
  rt.byId.clear();
  rt.activeWakeCampId = null;

  const effCatalog = catalog ?? rt.catalog;
  let maxSeq = 0;
  const limit = Math.min(snap.camps.length, MAX_SURVIVAL_CAMPS);

  for (let i = 0; i < limit; i++) {
    const entry = snap.camps[i] as Partial<CampSerializedEntry> | undefined;
    if (!entry || typeof entry !== 'object' || Array.isArray(entry)) continue;
    if (
      !Object.hasOwn(entry, 'id') ||
      !Object.hasOwn(entry, 'pos') ||
      typeof entry.id !== 'string' ||
      entry.id.length === 0 ||
      entry.id.length > 64 ||
      BANNED_CAMP_KEYS.has(entry.id) ||
      rt.byId.has(entry.id) ||
      !isFiniteCampPos(entry.pos)
    ) {
      continue;
    }

    const pos = world.ring ? normaliseCampRingPos(world.ring, entry.pos) : copyCampPos(entry.pos);
    const radiusM = clampCampFinite(entry.radiusM, 2, 64, DEFAULT_CAMP_RADIUS_M);
    const warmthC = clampCampFinite(entry.warmthC, 0, 50, DEFAULT_CAMP_WARMTH_C);
    const recoveryMultiplier = clampCampFinite(
      entry.recoveryMultiplier,
      1,
      4,
      DEFAULT_CAMP_RECOVERY_MULT,
    );
    const source: CampBuildSource = entry.source === 'hearth' ? 'hearth' : 'kit';
    const enclosureFactor = clampCampFinite(entry.enclosureFactor, 0, 1, 0);
    const hearthWarmth = clampCampFinite(entry.hearthWarmth, 0, 1, 0);
    const createdAtS =
      typeof entry.createdAtS === 'number' && Number.isFinite(entry.createdAtS)
        ? entry.createdAtS
        : 0;
    const minutesSinceStart =
      typeof entry.minutesSinceStart === 'number' &&
      Number.isFinite(entry.minutesSinceStart) &&
      entry.minutesSinceStart >= 0
        ? entry.minutesSinceStart
        : 0;
    const address =
      typeof entry.address === 'string' && entry.address.length <= 256
        ? entry.address
        : world.ring
          ? formatCampAddress(world, world.ring, pos)
          : '/r/camp-ring';
    const store =
      importCampStoreSnapshot(entry.store, effCatalog) ??
      createCampStore(DEFAULT_CAMP_STORE_SLOTS, DEFAULT_CAMP_STORE_WEIGHT_KG);

    const record: CampRecord = {
      id: entry.id,
      pos,
      radiusM,
      warmthC,
      recoveryMultiplier,
      source,
      enclosureFactor,
      hearthWarmth,
      store,
      createdAtS,
      minutesSinceStart,
      address,
    };

    const idx = rt.camps.length;
    rt.camps.push(record);
    rt.byId.set(entry.id, idx);
    syncPackedCampSlot(rt, idx, record);

    const m = /^camp-(\d+)$/.exec(entry.id);
    if (m?.[1]) {
      const seq = Number.parseInt(m[1], 10);
      if (Number.isFinite(seq) && seq > maxSeq) maxSeq = seq;
    }
  }

  const snapNextSeq =
    Object.hasOwn(snap, 'nextCampSeq') &&
    typeof snap.nextCampSeq === 'number' &&
    Number.isFinite(snap.nextCampSeq)
      ? Math.max(1, Math.trunc(snap.nextCampSeq))
      : 1;
  rt.nextCampSeq = Math.max(snapNextSeq, maxSeq + 1);

  rt.arrivalPos =
    Object.hasOwn(snap, 'arrivalPos') && isFiniteCampPos(snap.arrivalPos)
      ? copyCampPos(snap.arrivalPos)
      : null;

  rt.survivalStartS =
    Object.hasOwn(snap, 'survivalStartS') &&
    typeof snap.survivalStartS === 'number' &&
    Number.isFinite(snap.survivalStartS)
      ? snap.survivalStartS
      : rt.survivalStartS;

  if (
    Object.hasOwn(snap, 'activeWakeCampId') &&
    typeof snap.activeWakeCampId === 'string' &&
    !BANNED_CAMP_KEYS.has(snap.activeWakeCampId)
  ) {
    const idx = rt.byId.get(snap.activeWakeCampId);
    const wakeCamp = idx !== undefined ? rt.camps[idx] : undefined;
    if (wakeCamp) {
      rt.activeWakeCampId = wakeCamp.id;
      setSurvivalShelterPos(world, wakeCamp.pos, wakeCamp.radiusM);
    }
  } else {
    setSurvivalShelterPos(world, rt.arrivalPos, DEFAULT_CAMP_RADIUS_M);
  }

  return true;
}
