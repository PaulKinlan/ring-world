// Prototype-safe snapshot export/import for M5 Survival Death (`#5965`).
import type { World } from '../core/types.ts';
import {
  BANNED_DEATH_KEYS,
  copyRingPos,
  getExistingDeathRuntime,
  getOrCreateDeathRuntime,
  isFiniteRingPos,
  normaliseDeathRingPos,
  syncCachedViewMarker,
  syncDeathRuntimeRing,
} from './runtime.ts';
import {
  DEFAULT_DEATH_OWNER,
  type DeathCause,
  DROPPED_PACK_SNAPSHOT_VERSION,
  type DroppedPack,
  type DroppedPackItem,
  type DroppedPackWorldSnapshot,
  MAX_DROPPED_PACK_ITEMS,
} from './types.ts';

const VALID_CAUSES: ReadonlySet<string> = new Set([
  'thirst',
  'hunger',
  'cold',
  'air',
  'fall',
  'hazard',
]);

export function exportDeathSnapshot(world: World): DroppedPackWorldSnapshot {
  const ringKey = world.ring?.name ?? '';
  const rt = getExistingDeathRuntime(world);
  if (!rt) {
    return {
      v: DROPPED_PACK_SNAPSHOT_VERSION,
      ringKey,
      nextDeathSeq: 1,
      ownerId: DEFAULT_DEATH_OWNER,
      pack: null,
      lastCause: null,
    };
  }
  syncDeathRuntimeRing(rt, world);
  return {
    v: DROPPED_PACK_SNAPSHOT_VERSION,
    ringKey,
    nextDeathSeq: rt.nextDeathSeq,
    ownerId: rt.ownerId,
    pack: rt.droppedPack
      ? {
          id: rt.droppedPack.id,
          owner: rt.droppedPack.owner,
          pos: copyRingPos(rt.droppedPack.pos),
          items: rt.droppedPack.items.map((item) => ({ itemId: item.itemId, count: item.count })),
          createdS: rt.droppedPack.createdS,
        }
      : null,
    lastCause: rt.lastCause,
  };
}

export function importDeathSnapshot(world: World, raw: unknown): boolean {
  if (!world || typeof world !== 'object') return false;
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return false;
  if (!Object.hasOwn(raw, 'v')) return false;
  const snap = raw as Partial<DroppedPackWorldSnapshot>;
  if (snap.v !== DROPPED_PACK_SNAPSHOT_VERSION) return false;
  if (
    Object.hasOwn(raw, '__proto__') ||
    Object.hasOwn(raw, 'constructor') ||
    Object.hasOwn(raw, 'prototype')
  ) {
    return false;
  }

  const rt = getOrCreateDeathRuntime(world);
  syncDeathRuntimeRing(rt, world);

  const rawOwner =
    Object.hasOwn(snap, 'ownerId') &&
    typeof snap.ownerId === 'string' &&
    !BANNED_DEATH_KEYS.has(snap.ownerId)
      ? snap.ownerId.trim()
      : DEFAULT_DEATH_OWNER;
  rt.ownerId = rawOwner.length > 0 ? rawOwner : DEFAULT_DEATH_OWNER;
  rt.nextDeathSeq =
    Object.hasOwn(snap, 'nextDeathSeq') &&
    typeof snap.nextDeathSeq === 'number' &&
    Number.isInteger(snap.nextDeathSeq) &&
    snap.nextDeathSeq >= 1
      ? snap.nextDeathSeq
      : 1;
  rt.lastCause =
    Object.hasOwn(snap, 'lastCause') &&
    typeof snap.lastCause === 'string' &&
    VALID_CAUSES.has(snap.lastCause)
      ? (snap.lastCause as DeathCause)
      : null;

  if (!Object.hasOwn(snap, 'pack') || snap.pack === null || snap.pack === undefined) {
    rt.droppedPack = null;
    return true;
  }
  const p = snap.pack as Partial<DroppedPack>;
  if (
    typeof p !== 'object' ||
    Array.isArray(p) ||
    !Object.hasOwn(p, 'id') ||
    typeof p.id !== 'string' ||
    BANNED_DEATH_KEYS.has(p.id) ||
    !Object.hasOwn(p, 'owner') ||
    typeof p.owner !== 'string' ||
    BANNED_DEATH_KEYS.has(p.owner) ||
    !Object.hasOwn(p, 'pos') ||
    !isFiniteRingPos(p.pos) ||
    !Object.hasOwn(p, 'items') ||
    !Array.isArray(p.items)
  ) {
    return false;
  }

  const items: DroppedPackItem[] = [];
  const limit = Math.min(p.items.length, MAX_DROPPED_PACK_ITEMS);
  for (let i = 0; i < limit; i++) {
    const entry = p.items[i] as Partial<DroppedPackItem> | undefined;
    if (
      !entry ||
      typeof entry !== 'object' ||
      Array.isArray(entry) ||
      !Object.hasOwn(entry, 'itemId') ||
      typeof entry.itemId !== 'string' ||
      BANNED_DEATH_KEYS.has(entry.itemId) ||
      !Object.hasOwn(entry, 'count') ||
      typeof entry.count !== 'number' ||
      !Number.isFinite(entry.count) ||
      entry.count <= 0
    ) {
      continue;
    }
    items.push({ itemId: entry.itemId, count: Math.trunc(entry.count) });
  }

  rt.droppedPack = {
    id: p.id,
    owner: p.owner,
    pos: normaliseDeathRingPos(world.ring, p.pos),
    items,
    createdS:
      typeof p.createdS === 'number' && Number.isFinite(p.createdS) && p.createdS >= 0
        ? p.createdS
        : 0,
  };
  syncCachedViewMarker(rt);
  return true;
}
