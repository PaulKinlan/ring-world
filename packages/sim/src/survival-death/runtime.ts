// Per-World WeakMap state and helpers for M5 Survival Death (`#5965`).
import { encodeSector, formatAddress, normaliseRingName } from '@arcward/address';
import { absS, floorMod, type RingPos, type RingSpec, TILE_BASE_M } from '@arcward/core';
import { sectorOf } from '@arcward/ringspec';
import { ringNowS } from '../clock/public.ts';
import type { World } from '../core/types.ts';
import type {
  DeathCatalogItemInput,
  DeathCatalogLike,
  DeathCause,
  DroppedPack,
  DroppedPackMarker,
} from './types.ts';
import { DEFAULT_DEATH_OWNER } from './types.ts';

/** Built-in worn gear IDs matching `packages/content/src/survival-items` and legacy `inventory/catalog.ts`. */
export const DEFAULT_WORN_GEAR_IDS: ReadonlySet<string> = new Set([
  'warm-cloak',
  'insulated-wrap',
  'filter-canteen',
  'suit-helmet',
  'suit-seal',
  'survey-lens',
]);

export const BANNED_DEATH_KEYS = new Set(['__proto__', 'constructor', 'prototype']);

export interface DeathRuntime {
  lastRing: RingSpec | null;
  ownerId: string;
  arrivalPos: RingPos | null;
  catalog: DeathCatalogLike | undefined;
  nextDeathSeq: number;
  droppedPack: DroppedPack | null;
  lastCause: DeathCause | null;
  handledCurrentBlackout: boolean;
  /** Mutable cached view marker returned allocation-free when `droppedPack` exists. */
  readonly viewMarkerPos: RingPos;
  readonly viewMarker: DroppedPackMarker;
}

const runtimes = new WeakMap<World, DeathRuntime>();

function createRuntime(world: World): DeathRuntime {
  const viewMarkerPos: RingPos = { ts0: 0, s: 0, u: 0, h: 0 };
  return {
    lastRing: world.ring,
    ownerId: DEFAULT_DEATH_OWNER,
    arrivalPos: null,
    catalog: undefined,
    nextDeathSeq: 1,
    droppedPack: null,
    lastCause: null,
    handledCurrentBlackout: false,
    viewMarkerPos,
    viewMarker: { pos: viewMarkerPos },
  };
}

export function getExistingDeathRuntime(world: World): DeathRuntime | undefined {
  return runtimes.get(world);
}

export function getOrCreateDeathRuntime(world: World): DeathRuntime {
  let rt = runtimes.get(world);
  if (!rt) {
    rt = createRuntime(world);
    runtimes.set(world, rt);
  }
  return rt;
}

export function syncDeathRuntimeRing(rt: DeathRuntime, world: World): void {
  if (rt.lastRing !== world.ring) {
    rt.lastRing = world.ring;
    rt.arrivalPos = null;
    rt.droppedPack = null;
    rt.lastCause = null;
    rt.handledCurrentBlackout = false;
  }
}

export function syncCachedViewMarker(rt: DeathRuntime): void {
  const pack = rt.droppedPack;
  if (!pack) return;
  rt.viewMarkerPos.ts0 = pack.pos.ts0;
  rt.viewMarkerPos.s = pack.pos.s;
  rt.viewMarkerPos.u = pack.pos.u;
  rt.viewMarkerPos.h = pack.pos.h;
}

export function copyRingPos(pos: Readonly<RingPos>): RingPos {
  return { ts0: pos.ts0, s: pos.s, u: pos.u, h: pos.h };
}

export function isFiniteRingPos(
  pos: Readonly<RingPos> | null | undefined,
): pos is Readonly<RingPos> {
  return (
    pos != null &&
    typeof pos === 'object' &&
    Number.isFinite(pos.ts0) &&
    Number.isFinite(pos.s) &&
    Number.isFinite(pos.u) &&
    Number.isFinite(pos.h)
  );
}

export function normaliseDeathRingPos(ring: RingSpec | null, pos: Readonly<RingPos>): RingPos {
  if (!ring) return copyRingPos(pos);
  const C =
    Number.isFinite(ring.circumferenceM) && ring.circumferenceM > 0 ? ring.circumferenceM : 0;
  const halfW = Number.isFinite(ring.widthM) && ring.widthM > 0 ? ring.widthM * 0.5 : Infinity;
  const wrappedAbs = C > 0 ? floorMod(absS(pos), C) : absS(pos);
  const ts0 = Math.floor(wrappedAbs / TILE_BASE_M);
  const s = wrappedAbs - ts0 * TILE_BASE_M;
  const u = Number.isFinite(halfW) ? Math.max(-halfW, Math.min(halfW, pos.u)) : pos.u;
  return { ts0, s, u, h: pos.h };
}

export function safeDeathNowS(world: World, explicitNowS?: number): number {
  if (typeof explicitNowS === 'number' && Number.isFinite(explicitNowS) && explicitNowS >= 0) {
    return explicitNowS;
  }
  const t = ringNowS(world.clock);
  return Number.isFinite(t) && t >= 0 ? t : 0;
}

export function formatDeathAddress(
  world: World,
  ring: RingSpec | null,
  pos: Readonly<RingPos>,
): string {
  const safeName =
    normaliseRingName(ring && typeof ring.name === 'string' ? ring.name : '') || 'survival-ring';
  if (!ring) {
    return formatAddress({
      ring: safeName,
      overrides: {},
      flags: world.flags.size > 0 ? [...world.flags] : [],
    });
  }
  const sector = sectorOf(ring, pos, encodeSector);
  return formatAddress({
    ring: safeName,
    sector: sector.sector,
    x: sector.x,
    y: sector.y,
    overrides: {},
    flags: world.flags.size > 0 ? [...world.flags] : [],
  });
}

export function lookupCatalogItem(
  catalog: DeathCatalogLike | undefined,
  itemId: string,
): DeathCatalogItemInput | undefined {
  if (!catalog || typeof itemId !== 'string' || BANNED_DEATH_KEYS.has(itemId)) return undefined;
  if (Array.isArray(catalog)) {
    return catalog.find((entry) => entry && entry.id === itemId);
  }
  if (catalog instanceof Map) {
    return catalog.get(itemId);
  }
  if (typeof catalog === 'object') {
    const rec = catalog as { items?: readonly DeathCatalogItemInput[] } & Record<
      string,
      DeathCatalogItemInput | undefined
    >;
    if (Array.isArray(rec.items)) {
      return rec.items.find((entry) => entry && entry.id === itemId);
    }
    if (Object.hasOwn(rec, itemId)) {
      return rec[itemId];
    }
  }
  return undefined;
}
