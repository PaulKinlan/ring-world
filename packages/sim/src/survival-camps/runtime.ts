// Shared per-World WeakMap state and spatial helpers for survival camps (#5962).
import { encodeSector, formatAddress, normaliseRingName } from '@arcward/address';
import { absS, floorMod, type RingPos, type RingSpec, TILE_BASE_M } from '@arcward/core';
import { sectorOf } from '@arcward/ringspec';
import { ringNowS } from '../clock/public.ts';
import type { World } from '../core/types.ts';
import { setSurvivalShelterPos, survivalEnabled } from '../survival/public.ts';
import {
  type CampCatalogLike,
  type CampEnclosureInput,
  type CampId,
  type CampRecord,
  MAX_SURVIVAL_CAMPS,
} from './types.ts';

export interface CampRuntime {
  lastRing: RingSpec | null;
  activeWakeCampId: CampId | null;
  arrivalPos: RingPos | null;
  survivalStartS: number | null;
  accumulatedActiveS: number;
  wasSurvivalActive: boolean;
  nextCampSeq: number;
  catalog: CampCatalogLike | undefined;
  lastEnclosure: CampEnclosureInput | null;
  readonly camps: CampRecord[];
  readonly byId: Map<CampId, number>;
  readonly posAbsS: Float64Array;
  readonly posU: Float64Array;
  readonly posH: Float64Array;
  readonly radiusSq: Float64Array;
  readonly warmthC: Float64Array;
  readonly recoveryMult: Float64Array;
  readonly hearthWarmth: Float64Array;
}

export const BANNED_CAMP_KEYS = new Set(['__proto__', 'constructor', 'prototype']);
const runtimes = new WeakMap<World, CampRuntime>();

export function safeNowS(world: World): number {
  const t = ringNowS(world.clock);
  return Number.isFinite(t) ? t : 0;
}

function createRuntime(world: World): CampRuntime {
  const active = world.flags.has('survival');
  const nowS = safeNowS(world);
  return {
    lastRing: world.ring,
    activeWakeCampId: null,
    arrivalPos: null,
    survivalStartS: active ? nowS : null,
    accumulatedActiveS: 0,
    wasSurvivalActive: active,
    nextCampSeq: 1,
    catalog: undefined,
    lastEnclosure: null,
    camps: [],
    byId: new Map(),
    posAbsS: new Float64Array(MAX_SURVIVAL_CAMPS),
    posU: new Float64Array(MAX_SURVIVAL_CAMPS),
    posH: new Float64Array(MAX_SURVIVAL_CAMPS),
    radiusSq: new Float64Array(MAX_SURVIVAL_CAMPS),
    warmthC: new Float64Array(MAX_SURVIVAL_CAMPS),
    recoveryMult: new Float64Array(MAX_SURVIVAL_CAMPS),
    hearthWarmth: new Float64Array(MAX_SURVIVAL_CAMPS),
  };
}

export function getOrCreateCampRuntime(world: World): CampRuntime {
  let rt = runtimes.get(world);
  if (!rt) {
    rt = createRuntime(world);
    runtimes.set(world, rt);
  }
  return rt;
}

export function getExistingCampRuntime(world: World): CampRuntime | undefined {
  return runtimes.get(world);
}

export function copyCampPos(pos: Readonly<RingPos>): RingPos {
  return { ts0: pos.ts0, s: pos.s, u: pos.u, h: pos.h };
}

export function isFiniteCampPos(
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

export function normaliseCampRingPos(ring: RingSpec, pos: Readonly<RingPos>): RingPos {
  const C =
    Number.isFinite(ring.circumferenceM) && ring.circumferenceM > 0 ? ring.circumferenceM : 0;
  const halfW = Number.isFinite(ring.widthM) && ring.widthM > 0 ? ring.widthM * 0.5 : Infinity;
  const wrappedAbs = C > 0 ? floorMod(absS(pos), C) : absS(pos);
  const ts0 = Math.floor(wrappedAbs / TILE_BASE_M);
  const s = wrappedAbs - ts0 * TILE_BASE_M;
  const u = Number.isFinite(halfW) ? Math.max(-halfW, Math.min(halfW, pos.u)) : pos.u;
  return { ts0, s, u, h: pos.h };
}

export function clampCampFinite(
  v: number | undefined,
  lo: number,
  hi: number,
  fallback: number,
): number {
  if (typeof v !== 'number' || !Number.isFinite(v)) return fallback;
  return Math.max(lo, Math.min(hi, v));
}

function clearRuntimeForRingSwitch(rt: CampRuntime, world: World): void {
  rt.camps.length = 0;
  rt.byId.clear();
  rt.activeWakeCampId = null;
  rt.arrivalPos = null;
  rt.lastEnclosure = null;
  rt.accumulatedActiveS = 0;
  const active = survivalEnabled(world);
  rt.wasSurvivalActive = active;
  rt.survivalStartS = active ? safeNowS(world) : null;
  setSurvivalShelterPos(world, null);
}

export function syncCampState(rt: CampRuntime, world: World): void {
  if (rt.lastRing !== world.ring) {
    rt.lastRing = world.ring;
    clearRuntimeForRingSwitch(rt, world);
  }
  const active = survivalEnabled(world);
  if (active && !rt.wasSurvivalActive) {
    rt.survivalStartS = safeNowS(world);
    rt.accumulatedActiveS = 0;
  }
  rt.wasSurvivalActive = active;
}

export function syncPackedCampSlot(rt: CampRuntime, idx: number, camp: CampRecord): void {
  rt.posAbsS[idx] = absS(camp.pos);
  rt.posU[idx] = camp.pos.u;
  rt.posH[idx] = camp.pos.h;
  rt.radiusSq[idx] = camp.radiusM * camp.radiusM;
  rt.warmthC[idx] = camp.warmthC;
  rt.recoveryMult[idx] = camp.recoveryMultiplier;
  rt.hearthWarmth[idx] = camp.hearthWarmth;
}

export function formatCampAddress(world: World, ring: RingSpec, pos: Readonly<RingPos>): string {
  const safeName = normaliseRingName(typeof ring.name === 'string' ? ring.name : '') || 'camp-ring';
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
