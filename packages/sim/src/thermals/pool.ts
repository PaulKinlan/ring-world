// Reusable SoA typed buffers and pooled ThermalColumn slots to eliminate per-refresh GC churn (#6090).
import type { RingPos } from '@arcward/core';
import { isFiniteRingPos } from '../player/capsule.ts';
import type { ThermalColumn, ThermalColumnKind } from './types.ts';

export function smoothstep(edge0: number, edge1: number, x: number): number {
  if (!(edge1 > edge0) || !Number.isFinite(x)) return 0;
  const raw = (x - edge0) / (edge1 - edge0);
  const t = raw <= 0 ? 0 : Math.min(raw, 1);
  return t * t * (3 - 2 * t);
}

export const THERMAL_KIND_SPIRE = 0;
export const THERMAL_KIND_CASCADE = 1;
export const THERMAL_KIND_WATERFALL = 2;

export const THERMAL_ID_TAG_SPIRE_PEAK = 1;
export const THERMAL_ID_TAG_SPIRE_RIDGE = 2;
export const THERMAL_ID_TAG_WATERFALL = 3;
export const THERMAL_ID_TAG_CASCADE_POS = 4;
export const THERMAL_ID_TAG_CASCADE_NEG = 5;

const KIND_NAMES: readonly ThermalColumnKind[] = ['spire', 'cascade', 'waterfall'];
const INITIAL_POOL_CAP = 64;

interface SlotKey {
  tag: number;
  idVal: number;
}

/**
 * Pooled Structure-of-Arrays (SoA) backing buffer paired with pre-allocated mutable
 * `ThermalColumn` slot wrappers so column refreshes reuse memory without heap churn.
 */
interface ThermalColumnPool {
  slots: ThermalColumn[];
  slotKeys: SlotKey[];
  count: number;
  capacity: number;
  kindCode: Uint8Array;
  ts0: Float64Array;
  s: Float64Array;
  u: Float64Array;
  h: Float64Array;
  radiusM: Float64Array;
  heightM: Float64Array;
  peakLiftMps: Float64Array;
  conditionScale: Float64Array;
}

const POOLS_BY_ARRAY = new WeakMap<readonly ThermalColumn[], ThermalColumnPool>();
const TRUSTED_POOL_ARRAYS = new WeakSet<readonly ThermalColumn[]>();

function createThermalColumnPool(initialCap = INITIAL_POOL_CAP): ThermalColumnPool {
  const cap = Math.max(INITIAL_POOL_CAP, initialCap);
  const slots: ThermalColumn[] = new Array<ThermalColumn>(cap);
  const slotKeys: SlotKey[] = new Array<SlotKey>(cap);
  for (let i = 0; i < cap; i++) {
    slots[i] = {
      id: '',
      kind: 'spire',
      pos: { ts0: 0, s: 0, u: 0, h: 0 },
      radiusM: 0,
      heightM: 0,
      peakLiftMps: 0,
      conditionScale: 0,
    };
    slotKeys[i] = { tag: 0, idVal: 0 };
  }
  return {
    slots,
    slotKeys,
    count: 0,
    capacity: cap,
    kindCode: new Uint8Array(cap),
    ts0: new Float64Array(cap),
    s: new Float64Array(cap),
    u: new Float64Array(cap),
    h: new Float64Array(cap),
    radiusM: new Float64Array(cap),
    heightM: new Float64Array(cap),
    peakLiftMps: new Float64Array(cap),
    conditionScale: new Float64Array(cap),
  };
}

function ensurePoolCapacity(pool: ThermalColumnPool, needed: number): void {
  if (needed <= pool.capacity) return;
  let nextCap = pool.capacity > 0 ? pool.capacity : INITIAL_POOL_CAP;
  while (nextCap < needed) nextCap *= 2;

  const prevCount = pool.count;
  const kindCode = new Uint8Array(nextCap);
  const ts0 = new Float64Array(nextCap);
  const s = new Float64Array(nextCap);
  const u = new Float64Array(nextCap);
  const h = new Float64Array(nextCap);
  const radiusM = new Float64Array(nextCap);
  const heightM = new Float64Array(nextCap);
  const peakLiftMps = new Float64Array(nextCap);
  const conditionScale = new Float64Array(nextCap);

  if (prevCount > 0) {
    kindCode.set(pool.kindCode.subarray(0, prevCount));
    ts0.set(pool.ts0.subarray(0, prevCount));
    s.set(pool.s.subarray(0, prevCount));
    u.set(pool.u.subarray(0, prevCount));
    h.set(pool.h.subarray(0, prevCount));
    radiusM.set(pool.radiusM.subarray(0, prevCount));
    heightM.set(pool.heightM.subarray(0, prevCount));
    peakLiftMps.set(pool.peakLiftMps.subarray(0, prevCount));
    conditionScale.set(pool.conditionScale.subarray(0, prevCount));
  }

  for (let i = pool.slots.length; i < nextCap; i++) {
    pool.slots.push({
      id: '',
      kind: 'spire',
      pos: { ts0: 0, s: 0, u: 0, h: 0 },
      radiusM: 0,
      heightM: 0,
      peakLiftMps: 0,
      conditionScale: 0,
    });
    pool.slotKeys.push({ tag: 0, idVal: 0 });
  }

  pool.kindCode = kindCode;
  pool.ts0 = ts0;
  pool.s = s;
  pool.u = u;
  pool.h = h;
  pool.radiusM = radiusM;
  pool.heightM = heightM;
  pool.peakLiftMps = peakLiftMps;
  pool.conditionScale = conditionScale;
  pool.capacity = nextCap;
}

function formatColumnId(tag: number, idVal: number): string {
  switch (tag) {
    case THERMAL_ID_TAG_SPIRE_PEAK:
      return `spire:peak:${idVal}`;
    case THERMAL_ID_TAG_SPIRE_RIDGE:
      return `spire:ridge:${idVal}`;
    case THERMAL_ID_TAG_WATERFALL:
      return `waterfall:${idVal}`;
    case THERMAL_ID_TAG_CASCADE_POS:
      return `cascade:p:${idVal}`;
    case THERMAL_ID_TAG_CASCADE_NEG:
      return `cascade:n:${idVal}`;
    default:
      return `col:${idVal}`;
  }
}

/** Marks an internal runtime-owned column array whose SoA buffer is guaranteed unmutated externally. */
export function markTrustedThermalColumnArray(target: ThermalColumn[]): void {
  TRUSTED_POOL_ARRAYS.add(target);
  acquireThermalColumnPool(target);
}

/** Returns the existing pool bound to `target`, creating and binding one on first use. */
export function acquireThermalColumnPool(target: ThermalColumn[]): ThermalColumnPool {
  let pool = POOLS_BY_ARRAY.get(target);
  if (!pool) {
    pool = createThermalColumnPool(Math.max(INITIAL_POOL_CAP, target.length));
    POOLS_BY_ARRAY.set(target, pool);
  }
  return pool;
}

/** Resets `target` and its bound pool for a fresh column collection pass. */
export function beginThermalColumnPool(target: ThermalColumn[]): ThermalColumnPool {
  const pool = acquireThermalColumnPool(target);
  pool.count = 0;
  target.length = 0;
  return pool;
}

/**
 * Returns the bound SoA pool if `columns` is an internal runtime-owned array whose length
 * matches the pool count (preventing stale SoA reads if a caller mutated a public array).
 */
export function getTrustedThermalColumnPool(
  columns: readonly ThermalColumn[],
): ThermalColumnPool | null {
  if (!TRUSTED_POOL_ARRAYS.has(columns)) return null;
  const pool = POOLS_BY_ARRAY.get(columns);
  if (!pool || pool.count !== columns.length) return null;
  return pool;
}

/** Writes one thermal column into the pooled slot + SoA buffers and appends to `target`. */
export function pushPooledThermalColumn(
  pool: ThermalColumnPool,
  target: ThermalColumn[],
  kindCode: number,
  idTag: number,
  idVal: number,
  ts0: number,
  s: number,
  u: number,
  h: number,
  radiusM: number,
  heightM: number,
  peakLiftMps: number,
  conditionScale: number,
): void {
  const idx = pool.count;
  ensurePoolCapacity(pool, idx + 1);

  const slot = pool.slots[idx];
  const key = pool.slotKeys[idx];
  if (!slot || !key) return;
  if (key.tag !== idTag || key.idVal !== idVal) {
    key.tag = idTag;
    key.idVal = idVal;
    slot.id = formatColumnId(idTag, idVal);
  }
  slot.kind = KIND_NAMES[kindCode] ?? 'spire';
  slot.pos.ts0 = ts0;
  slot.pos.s = s;
  slot.pos.u = u;
  slot.pos.h = h;
  slot.radiusM = radiusM;
  slot.heightM = heightM;
  slot.peakLiftMps = peakLiftMps;
  slot.conditionScale = conditionScale;

  pool.kindCode[idx] = kindCode;
  pool.ts0[idx] = ts0;
  pool.s[idx] = s;
  pool.u[idx] = u;
  pool.h[idx] = h;
  pool.radiusM[idx] = radiusM;
  pool.heightM[idx] = heightM;
  pool.peakLiftMps[idx] = peakLiftMps;
  pool.conditionScale[idx] = conditionScale;
  pool.count = idx + 1;

  target.push(slot);
}

/** Rolls back `target` and its bound pool count after an aborted append (e.g. WASM exception). */
export function rollbackThermalColumnPool(target: ThermalColumn[], count: number): void {
  target.length = count;
  const pool = POOLS_BY_ARRAY.get(target);
  if (pool) {
    pool.count = Math.min(pool.count, count);
  }
}

/** Filters `target` and swaps pooled SoA slots in lockstep so zero slots are lost or duplicated. */
export function filterPooledThermalColumns<T>(
  pool: ThermalColumnPool,
  target: ThermalColumn[],
  ctx: T,
  keep: (col: ThermalColumn, ctx: T) => boolean,
): void {
  let write = 0;
  const len = Math.min(pool.count, target.length);
  for (let i = 0; i < len; i++) {
    const col = target[i];
    if (!col || !keep(col, ctx)) continue;
    if (write !== i) {
      const tmpSlot = pool.slots[write];
      if (tmpSlot) {
        pool.slots[write] = col;
        pool.slots[i] = tmpSlot;
      }
      const tmpKey = pool.slotKeys[write];
      const srcKey = pool.slotKeys[i];
      if (tmpKey && srcKey) {
        pool.slotKeys[write] = srcKey;
        pool.slotKeys[i] = tmpKey;
      }

      pool.kindCode[write] = pool.kindCode[i] ?? 0;
      pool.ts0[write] = pool.ts0[i] ?? 0;
      pool.s[write] = pool.s[i] ?? 0;
      pool.u[write] = pool.u[i] ?? 0;
      pool.h[write] = pool.h[i] ?? 0;
      pool.radiusM[write] = pool.radiusM[i] ?? 0;
      pool.heightM[write] = pool.heightM[i] ?? 0;
      pool.peakLiftMps[write] = pool.peakLiftMps[i] ?? 0;
      pool.conditionScale[write] = pool.conditionScale[i] ?? 0;
    }
    target[write++] = col;
  }
  target.length = write;
  pool.count = write;
}

const scratchEvalColPos: RingPos = { ts0: 0, s: 0, u: 0, h: 0 };

function evalColumnContribution(
  colPos: Readonly<RingPos>,
  radiusM: number,
  heightM: number,
  peakLiftMps: number,
  conditionScale: number,
  isSpire: boolean,
  safePos: Readonly<RingPos>,
  circumferenceM: number,
  rhoFactor: number,
  spireAssist: number,
  deltaS: (from: Readonly<RingPos>, to: Readonly<RingPos>, circumferenceM: number) => number,
): number {
  if (
    !isFiniteRingPos(colPos) ||
    !Number.isFinite(radiusM) ||
    !(radiusM > 0) ||
    !Number.isFinite(heightM) ||
    !(heightM > 0) ||
    !Number.isFinite(peakLiftMps) ||
    !(peakLiftMps > 0) ||
    !Number.isFinite(conditionScale) ||
    !(conditionScale > 0)
  ) {
    return 0;
  }

  const zAbove = safePos.h - colPos.h;
  if (zAbove < -40 || zAbove >= heightM) return 0;

  const ds = deltaS(colPos, safePos, circumferenceM);
  const du = safePos.u - colPos.u;
  if (!Number.isFinite(ds) || !Number.isFinite(du)) return 0;
  const distSq = ds * ds + du * du;
  const maxR2 = 4 * radiusM * radiusM;
  let normDistSq: number;
  if (Number.isFinite(distSq) && Number.isFinite(maxR2) && maxR2 > 0) {
    if (!(distSq < maxR2)) return 0;
    normDistSq = distSq / maxR2;
  } else {
    const maxR = 2 * radiusM;
    if (!Number.isFinite(maxR) || !(maxR > 0)) return 0;
    const ax = Math.abs(ds);
    const ay = Math.abs(du);
    const m = Math.max(ax, ay);
    if (m === 0) {
      normDistSq = 0;
    } else {
      const rx = ds / m;
      const ry = du / m;
      const scaled = (m / maxR) * Math.sqrt(rx * rx + ry * ry);
      if (!(scaled < 1)) return 0;
      normDistSq = scaled * scaled;
    }
  }

  const uR = 1 - normDistSq;
  const radial = uR * uR * uR;
  const bottomRamp = smoothstep(-40, 20, zAbove);
  const topTaper = 1 - smoothstep(heightM * 0.75, heightM, zAbove);
  const vert = bottomRamp * topTaper;
  if (!(vert > 0)) return 0;

  const densityScale = isSpire ? Math.max(spireAssist * conditionScale, rhoFactor) : rhoFactor;
  const contrib = peakLiftMps * conditionScale * radial * vert * densityScale;
  return Number.isFinite(contrib) ? contrib : 0;
}

/**
 * Pure TypeScript fallback column evaluation supporting both trusted pooled SoA buffers
 * (zero object dereferencing) and arbitrary external `ThermalColumn[]` arrays.
 */
export function evaluateThermalColumnsFallback(
  cols: readonly ThermalColumn[],
  safePos: Readonly<RingPos>,
  circumferenceM: number,
  rhoFactor: number,
  spireAssist: number,
  deltaS: (from: Readonly<RingPos>, to: Readonly<RingPos>, circumferenceM: number) => number,
  outLifts: { spireLift: number; cascadeOnlyLift: number; waterfallLift: number },
): void {
  let spireLift = 0;
  let cascadeOnlyLift = 0;
  let waterfallLift = 0;

  const trustedPool = getTrustedThermalColumnPool(cols);
  if (trustedPool) {
    const count = trustedPool.count;
    for (let i = 0; i < count; i++) {
      const kindCode = trustedPool.kindCode[i] ?? THERMAL_KIND_SPIRE;
      scratchEvalColPos.ts0 = trustedPool.ts0[i] ?? 0;
      scratchEvalColPos.s = trustedPool.s[i] ?? 0;
      scratchEvalColPos.u = trustedPool.u[i] ?? 0;
      scratchEvalColPos.h = trustedPool.h[i] ?? 0;
      const contrib = evalColumnContribution(
        scratchEvalColPos,
        trustedPool.radiusM[i] ?? 0,
        trustedPool.heightM[i] ?? 0,
        trustedPool.peakLiftMps[i] ?? 0,
        trustedPool.conditionScale[i] ?? 0,
        kindCode === THERMAL_KIND_SPIRE,
        safePos,
        circumferenceM,
        rhoFactor,
        spireAssist,
        deltaS,
      );
      if (contrib === 0) continue;
      if (kindCode === THERMAL_KIND_SPIRE) {
        spireLift += contrib;
      } else if (kindCode === THERMAL_KIND_CASCADE) {
        cascadeOnlyLift += contrib;
      } else {
        waterfallLift += contrib;
      }
    }
  } else {
    for (let i = 0; i < cols.length; i++) {
      const col = cols[i];
      if (!col) continue;
      const contrib = evalColumnContribution(
        col.pos,
        col.radiusM,
        col.heightM,
        col.peakLiftMps,
        col.conditionScale,
        col.kind === 'spire',
        safePos,
        circumferenceM,
        rhoFactor,
        spireAssist,
        deltaS,
      );
      if (contrib === 0) continue;
      if (col.kind === 'spire') {
        spireLift += contrib;
      } else if (col.kind === 'cascade') {
        cascadeOnlyLift += contrib;
      } else {
        waterfallLift += contrib;
      }
    }
  }

  outLifts.spireLift = spireLift;
  outLifts.cascadeOnlyLift = cascadeOnlyLift;
  outLifts.waterfallLift = waterfallLift;
}
