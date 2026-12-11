// Precompiled O(1) spatial fault table for fault-aware lighting evaluation (task `light-ring-repairs`, #4935).
// Uses a 1024-bucket bitmask + uniform-core LUT so 16 active faults stay well within
// the <= 10% overhead budget while remaining bit-identical when no faults are active.

import {
  isFaultRepaired,
  isRingFault,
  type LightFaultOptions,
  type RepairSet,
  type RingFault,
  type RingSpec,
} from '@arcward/core';
import { fract } from '@arcward/detmath';
import { ARTIFICIAL_SEGMENTS } from '../artificial/artificial.ts';
import { isPlainRecord } from '../sanitize.ts';

/** Number of equal circumferential buckets in the O(1) spatial lookup table (power of two). */
export const FAULT_BUCKET_COUNT = 1024;
const FAULT_BUCKET_MASK = FAULT_BUCKET_COUNT - 1;

/** Per-bucket classification stored in `CompiledRingFaults.bucketState`. */
export const BUCKET_CLEAN = 0;
export const BUCKET_PERM_DAY = 1;
export const BUCKET_PERM_NIGHT = 2;
export const BUCKET_MIXED = 3;
export const BUCKET_DEEP_DEAD = 4;
export const BUCKET_OVERFLOW = 5;
export const BUCKET_UNIFORM_AXIS = 6;

/** Per-fault mode stored in `CompiledRingFaults.modes`. */
export const FAULT_MODE_PERM_DAY = 1;
export const FAULT_MODE_PERM_NIGHT = 2;
export const FAULT_MODE_DEAD_SEGMENT = 3;

/** Per-bucket exact dead-coverage classification for `artificial` (`bucketDeadCore`). */
export const DEAD_CORE_NONE = 0;
export const DEAD_CORE_FULL = 1;
export const DEAD_CORE_BOUNDARY = 2;
export const DEAD_CORE_OVERFLOW = 3;

const INV_BUCKET = 1 / FAULT_BUCKET_COUNT;
const INV_ARTIFICIAL_SEG = 1 / ARTIFICIAL_SEGMENTS;
const MAX_FEATHER_NORM = 0.004;
const FEATHER_FRAC = 0.05;
const EPS = 1e-12;
const ALL_SEGMENTS_MASK = (1 << ARTIFICIAL_SEGMENTS) - 1;

export interface CompiledRingFaults {
  /** Fast O(1) internal brand tag avoiding `instanceof` / `Object.getPrototypeOf` on hot paths. */
  readonly _compiledFaultsBrand: true;
  readonly lightKind: 'squares' | 'orbital' | 'artificial' | 'unknown';
  /** Number of active (unrepaired, scheme-applicable) lighting faults. */
  readonly activeCount: number;
  /** 24-bit artificial-light segment mask covering active `light-segment` faults (for uniforms). */
  readonly artificialDeadMask: number;
  /** Per-bucket fast classification (`BUCKET_*`, length `FAULT_BUCKET_COUNT`). */
  readonly bucketState: Uint8Array;
  /** Per-bucket exact dead-core classification (`DEAD_CORE_*`, length `FAULT_BUCKET_COUNT`, artificial only). */
  readonly bucketDeadCore: Uint8Array;
  /** Per-bucket precomputed `axis-line` sun visibility factor (`0` or `1`) for `BUCKET_UNIFORM_AXIS`. */
  readonly bucketSunScale: Float64Array;
  /** Per-bucket precomputed `axis-line` sky factor for uniform spill buckets (`BUCKET_UNIFORM_AXIS`). */
  readonly bucketSkyScale: Float64Array;
  /** Per-bucket 32-bit mask of active fault indices `0..31` whose own span overlaps the bucket. */
  readonly bucketMask: Uint32Array;
  /** Active fault start fractions in `[0, 1)`. */
  readonly starts: Float64Array;
  /** Active fault lengths in `(0, 1]`. */
  readonly lengths: Float64Array;
  /** Active fault interior feather widths in `[0, 0.5 * length]`. */
  readonly feathers: Float64Array;
  /** Active fault modes (`FAULT_MODE_*`). */
  readonly modes: Uint8Array;
}

const EMPTY_U8_BUCKETS = new Uint8Array(FAULT_BUCKET_COUNT);
const EMPTY_U32_BUCKETS = new Uint32Array(FAULT_BUCKET_COUNT);
const EMPTY_F64_0 = new Float64Array(0);
const EMPTY_U8_0 = new Uint8Array(0);

function emptyCompiled(kind: CompiledRingFaults['lightKind']): CompiledRingFaults {
  return {
    _compiledFaultsBrand: true,
    lightKind: kind,
    activeCount: 0,
    artificialDeadMask: 0,
    bucketState: EMPTY_U8_BUCKETS,
    bucketDeadCore: EMPTY_U8_BUCKETS,
    bucketSunScale: EMPTY_F64_0,
    bucketSkyScale: EMPTY_F64_0,
    bucketMask: EMPTY_U32_BUCKETS,
    starts: EMPTY_F64_0,
    lengths: EMPTY_F64_0,
    feathers: EMPTY_F64_0,
    modes: EMPTY_U8_0,
  };
}

const EMPTY_SQUARES = emptyCompiled('squares');
const EMPTY_ORBITAL = emptyCompiled('orbital');
const EMPTY_ARTIFICIAL = emptyCompiled('artificial');
const EMPTY_UNKNOWN = emptyCompiled('unknown');

function getEmptyCompiled(kind: CompiledRingFaults['lightKind']): CompiledRingFaults {
  switch (kind) {
    case 'squares':
      return EMPTY_SQUARES;
    case 'orbital':
      return EMPTY_ORBITAL;
    case 'artificial':
      return EMPTY_ARTIFICIAL;
    default:
      return EMPTY_UNKNOWN;
  }
}

export function resolveSpecLightKind(spec: RingSpec): CompiledRingFaults['lightKind'] {
  if (!isPlainRecord(spec) || !isPlainRecord(spec.light)) return 'unknown';
  const k = spec.light.kind;
  return k === 'squares' || k === 'orbital' || k === 'artificial' ? k : 'unknown';
}

function hasAxialLightSource(spec: RingSpec): boolean {
  if (!isPlainRecord(spec) || !Array.isArray(spec.lightSources)) return false;
  for (let i = 0; i < spec.lightSources.length; i++) {
    if (spec.lightSources[i]?.kind === 'axial-line') return true;
  }
  return false;
}

type CacheLightMode = 'squares' | 'orbital' | 'orbital-axial' | 'artificial' | 'unknown';

function resolveCacheLightMode(spec: RingSpec): CacheLightMode {
  const kind = resolveSpecLightKind(spec);
  if (kind === 'orbital' && hasAxialLightSource(spec)) return 'orbital-axial';
  return kind;
}

function wrapUnit(x: number): number {
  if (!Number.isFinite(x)) return 0;
  const w = fract(x);
  return w >= 1 || w < 0 ? 0 : w;
}

/** Adds `[start, start + len]` (wrapping mod 1) to bucket bitmask (or marks overflow if idx >= 32). */
function markSpanOverlap(
  start: number,
  len: number,
  idx: number,
  bucketMask: Uint32Array,
  bucketState: Uint8Array,
): void {
  const isOverflow = idx >= 32;
  const bit = isOverflow ? 0 : (1 << idx) >>> 0;
  if (len >= 1 - EPS) {
    for (let b = 0; b < FAULT_BUCKET_COUNT; b++) {
      if (isOverflow) {
        bucketState[b] = BUCKET_OVERFLOW;
      } else {
        bucketMask[b] = ((bucketMask[b] ?? 0) | bit) >>> 0;
      }
    }
    return;
  }
  const s = wrapUnit(start);
  const end = s + len;
  for (let b = 0; b < FAULT_BUCKET_COUNT; b++) {
    const bLo = b * INV_BUCKET;
    const bHi = (b + 1) * INV_BUCKET;
    const hits = end <= 1 ? end > bLo - EPS && s < bHi + EPS : s < bHi + EPS || end - 1 > bLo - EPS;
    if (!hits) continue;
    if (isOverflow) {
      bucketState[b] = BUCKET_OVERFLOW;
    } else {
      bucketMask[b] = ((bucketMask[b] ?? 0) | bit) >>> 0;
    }
  }
}

/** True when the entire closed bucket `[bLo, bHi]` lies inside wrapped interval `[start, start + len]`. */
function bucketInsideWrapped(bLo: number, bHi: number, start: number, len: number): boolean {
  if (len <= 0) return false;
  if (len >= 1 - EPS) return true;
  const s = wrapUnit(start);
  const end = s + len;
  if (end <= 1) {
    return s <= bLo + EPS && end >= bHi - EPS;
  }
  const wrapEnd = end - 1;
  return s <= bLo + EPS || wrapEnd >= bHi - EPS;
}

/** Computes the 24-bit artificial-light segment bitmask overlapped by a `light-segment` fault. */
function segmentBitsForFault(fault: RingFault): number {
  const { startNorm, lengthNorm, segmentIndex } = fault.span;
  if (
    segmentIndex !== undefined &&
    Number.isSafeInteger(segmentIndex) &&
    segmentIndex >= 0 &&
    segmentIndex < ARTIFICIAL_SEGMENTS &&
    Math.abs(lengthNorm - INV_ARTIFICIAL_SEG) <= 1e-4
  ) {
    return (1 << segmentIndex) >>> 0;
  }
  if (lengthNorm >= 1 - EPS) return ALL_SEGMENTS_MASK;
  let mask = 0;
  const s = wrapUnit(startNorm);
  const end = s + lengthNorm;
  for (let i = 0; i < ARTIFICIAL_SEGMENTS; i++) {
    const segLo = i * INV_ARTIFICIAL_SEG;
    const segHi = (i + 1) * INV_ARTIFICIAL_SEG;
    const hits =
      end <= 1
        ? end > segLo + 1e-9 && s < segHi - 1e-9
        : s < segHi - 1e-9 || end - 1 > segLo + 1e-9;
    if (hits) mask |= 1 << i;
  }
  return (mask & ALL_SEGMENTS_MASK) >>> 0;
}

/**
 * Compiles a ring's fault list and repair set into an immutable, zero-allocation lookup table
 * ready for hot per-frame / batch lighting evaluation (`lightAtWithFaultsInto`).
 */
export function compileRingFaults(
  spec: RingSpec,
  faults?: readonly RingFault[],
  repairs?: RepairSet,
): CompiledRingFaults {
  const kind = resolveSpecLightKind(spec);
  const acceptsSegments =
    kind === 'artificial' || (kind === 'orbital' && hasAxialLightSource(spec));
  if ((kind !== 'squares' && !acceptsSegments) || !Array.isArray(faults) || faults.length === 0) {
    return getEmptyCompiled(kind);
  }

  const active: RingFault[] = [];
  let artificialDeadMask = 0;

  for (let i = 0; i < faults.length; i++) {
    const f = faults[i];
    if (!isRingFault(f)) continue;
    if (isFaultRepaired(repairs, f.id)) continue;
    if (kind === 'squares' && f.kind === 'shadow-plate') {
      active.push(f);
    } else if (acceptsSegments && f.kind === 'light-segment') {
      active.push(f);
      artificialDeadMask = (artificialDeadMask | segmentBitsForFault(f)) >>> 0;
    }
  }

  const count = active.length;
  if (count === 0) return getEmptyCompiled(kind);

  const starts = new Float64Array(count);
  const lengths = new Float64Array(count);
  const feathers = new Float64Array(count);
  const modes = new Uint8Array(count);
  const bucketState = new Uint8Array(FAULT_BUCKET_COUNT);
  const bucketDeadCore = new Uint8Array(FAULT_BUCKET_COUNT);
  const bucketSunScale = acceptsSegments ? new Float64Array(FAULT_BUCKET_COUNT) : EMPTY_F64_0;
  const bucketSkyScale = acceptsSegments ? new Float64Array(FAULT_BUCKET_COUNT) : EMPTY_F64_0;
  const bucketMask = new Uint32Array(FAULT_BUCKET_COUNT);

  for (let i = 0; i < count; i++) {
    const f = active[i] as RingFault;
    const start = wrapUnit(f.span.startNorm);
    const len = Math.min(1, Math.max(0, f.span.lengthNorm));
    const feather = len >= 1 - EPS ? 0 : Math.min(len * FEATHER_FRAC, MAX_FEATHER_NORM);
    starts[i] = start;
    lengths[i] = len;
    feathers[i] = feather;

    if (kind === 'squares') {
      modes[i] =
        f.span.plateState === 'permanent-night' ? FAULT_MODE_PERM_NIGHT : FAULT_MODE_PERM_DAY;
      markSpanOverlap(start, len, i, bucketMask, bucketState);
    } else {
      modes[i] = FAULT_MODE_DEAD_SEGMENT;
      // Record ONLY exact fault span overlap in `bucketMask` (no +/-1/24 spill bloat).
      markSpanOverlap(start, len, i, bucketMask, bucketDeadCore);
    }
  }

  // Classify each bucket into CLEAN, uniform core (PERM_DAY / PERM_NIGHT / DEEP_DEAD), MIXED, or OVERFLOW.
  if (kind === 'squares') {
    for (let b = 0; b < FAULT_BUCKET_COUNT; b++) {
      if (bucketState[b] === BUCKET_OVERFLOW) continue;
      const mask = bucketMask[b] ?? 0;
      if (mask === 0) {
        bucketState[b] = BUCKET_CLEAN;
        continue;
      }
      const bLo = b * INV_BUCKET;
      const bHi = (b + 1) * INV_BUCKET;
      let fullNight = false;
      let anyNight = false;
      let fullDay = false;
      let m = mask;
      while (m !== 0) {
        const lsb = m & -m;
        const idx = 31 - Math.clz32(lsb);
        m ^= lsb;
        const mode = modes[idx] ?? 0;
        const s = starts[idx] ?? 0;
        const l = lengths[idx] ?? 0;
        const fe = feathers[idx] ?? 0;
        const coreLen = l - 2 * fe;
        const insideCore = coreLen > 0 && bucketInsideWrapped(bLo, bHi, s + fe, coreLen);
        if (mode === FAULT_MODE_PERM_NIGHT) {
          anyNight = true;
          if (insideCore) fullNight = true;
        } else if (mode === FAULT_MODE_PERM_DAY) {
          if (insideCore) fullDay = true;
        }
      }
      if (fullNight) {
        bucketState[b] = BUCKET_PERM_NIGHT;
      } else if (fullDay && !anyNight) {
        bucketState[b] = BUCKET_PERM_DAY;
      } else {
        bucketState[b] = BUCKET_MIXED;
      }
    }
  } else {
    // Pass 1: exact per-bucket dead coverage (`DEAD_CORE_NONE / FULL / BOUNDARY / OVERFLOW`).
    for (let b = 0; b < FAULT_BUCKET_COUNT; b++) {
      if (bucketDeadCore[b] === BUCKET_OVERFLOW) {
        bucketDeadCore[b] = DEAD_CORE_OVERFLOW;
        continue;
      }
      const mask = bucketMask[b] ?? 0;
      if (mask === 0) {
        bucketDeadCore[b] = DEAD_CORE_NONE;
        continue;
      }
      const bLo = b * INV_BUCKET;
      const bHi = (b + 1) * INV_BUCKET;
      let fullDead = false;
      let m = mask;
      while (m !== 0) {
        const lsb = m & -m;
        const idx = 31 - Math.clz32(lsb);
        m ^= lsb;
        const s = starts[idx] ?? 0;
        const l = lengths[idx] ?? 0;
        const fe = feathers[idx] ?? 0;
        const coreLen = l - 2 * fe;
        if (coreLen > 0 && bucketInsideWrapped(bLo, bHi, s + fe, coreLen)) {
          fullDead = true;
          break;
        }
      }
      bucketDeadCore[b] = fullDead ? DEAD_CORE_FULL : DEAD_CORE_BOUNDARY;
    }

    // Pass 2: axis-line 3-point spill classification (`BUCKET_CLEAN / DEEP_DEAD / MIXED`).
    // Offset of +/- 1/24 spans at most 2 neighbor buckets around b +/- (256/24 = 10.667).
    const shiftLo = Math.floor(FAULT_BUCKET_COUNT * INV_ARTIFICIAL_SEG);
    const shiftHi = Math.ceil(FAULT_BUCKET_COUNT * INV_ARTIFICIAL_SEG);
    for (let b = 0; b < FAULT_BUCKET_COUNT; b++) {
      const cSelf = bucketDeadCore[b] ?? DEAD_CORE_NONE;
      const cL0 =
        bucketDeadCore[(b - shiftLo + FAULT_BUCKET_COUNT) & FAULT_BUCKET_MASK] ?? DEAD_CORE_NONE;
      const cL1 =
        bucketDeadCore[(b - shiftHi + FAULT_BUCKET_COUNT) & FAULT_BUCKET_MASK] ?? DEAD_CORE_NONE;
      const cR0 = bucketDeadCore[(b + shiftLo) & FAULT_BUCKET_MASK] ?? DEAD_CORE_NONE;
      const cR1 = bucketDeadCore[(b + shiftHi) & FAULT_BUCKET_MASK] ?? DEAD_CORE_NONE;
      if (
        cSelf === DEAD_CORE_NONE &&
        cL0 === DEAD_CORE_NONE &&
        cL1 === DEAD_CORE_NONE &&
        cR0 === DEAD_CORE_NONE &&
        cR1 === DEAD_CORE_NONE
      ) {
        bucketState[b] = BUCKET_CLEAN;
      } else if (
        cSelf === DEAD_CORE_FULL &&
        cL0 === DEAD_CORE_FULL &&
        cL1 === DEAD_CORE_FULL &&
        cR0 === DEAD_CORE_FULL &&
        cR1 === DEAD_CORE_FULL
      ) {
        bucketState[b] = BUCKET_DEEP_DEAD;
      } else if (
        (cSelf === DEAD_CORE_NONE || cSelf === DEAD_CORE_FULL) &&
        cL0 === cL1 &&
        (cL0 === DEAD_CORE_NONE || cL0 === DEAD_CORE_FULL) &&
        cR0 === cR1 &&
        (cR0 === DEAD_CORE_NONE || cR0 === DEAD_CORE_FULL)
      ) {
        const localLive = cSelf === DEAD_CORE_NONE ? 1 : 0;
        const leftLive = cL0 === DEAD_CORE_NONE ? 1 : 0;
        const rightLive = cR0 === DEAD_CORE_NONE ? 1 : 0;
        bucketSunScale[b] = localLive;
        bucketSkyScale[b] = 0.85 * localLive + 0.15 * 0.5 * (leftLive + rightLive);
        bucketState[b] = BUCKET_UNIFORM_AXIS;
      } else {
        bucketState[b] = BUCKET_MIXED;
      }
    }
  }

  return {
    _compiledFaultsBrand: true,
    lightKind: kind,
    activeCount: count,
    artificialDeadMask,
    bucketState,
    bucketDeadCore,
    bucketSunScale,
    bucketSkyScale,
    bucketMask,
    starts,
    lengths,
    feathers,
    modes,
  };
}

/** Type guard distinguishing a precompiled `CompiledRingFaults` from raw `LightFaultOptions`. */
export function isCompiledRingFaults(value: unknown): value is CompiledRingFaults {
  return (
    typeof value === 'object' &&
    value !== null &&
    (value as { _compiledFaultsBrand?: unknown })._compiledFaultsBrand === true &&
    typeof (value as { activeCount?: unknown }).activeCount === 'number'
  );
}

interface CacheEntry {
  mode: CacheLightMode;
  repairs: RepairSet | undefined;
  repairsSize: number;
  compiled: CompiledRingFaults;
}

const faultsCache = new WeakMap<readonly RingFault[], CacheEntry>();

// 1-slot MRU cache avoids even a WeakMap lookup on consecutive calls in tight loops (< 1 ns).
let mruFaults: readonly RingFault[] | undefined;
let mruMode: CacheLightMode = 'unknown';
let mruRepairs: RepairSet | undefined;
let mruRepairsSize = -1;
let mruCompiled: CompiledRingFaults | null = null;

/**
 * Resolves `CompiledRingFaults` from either a precompiled handle or `LightFaultOptions`,
 * returning `null` immediately when no faults are supplied or active.
 */
export function resolveCompiledRingFaults(
  spec: RingSpec,
  state?: CompiledRingFaults | LightFaultOptions | null,
): CompiledRingFaults | null {
  if (!state) return null;
  if ((state as CompiledRingFaults)._compiledFaultsBrand === true) {
    return (state as CompiledRingFaults).activeCount > 0 ? (state as CompiledRingFaults) : null;
  }
  const opts = state as LightFaultOptions;
  const faults = opts.faults;
  if (!faults || faults.length === 0) return null;
  const mode = resolveCacheLightMode(spec);
  if (mode !== 'squares' && mode !== 'artificial' && mode !== 'orbital-axial') return null;
  const repairs = opts.repairs;
  const repairsSize = repairs ? repairs.size : 0;

  if (
    mruFaults === faults &&
    mruMode === mode &&
    mruRepairs === repairs &&
    mruRepairsSize === repairsSize &&
    mruCompiled !== null
  ) {
    return mruCompiled.activeCount > 0 ? mruCompiled : null;
  }

  const cached = faultsCache.get(faults);
  let compiled: CompiledRingFaults;
  if (
    cached &&
    cached.mode === mode &&
    cached.repairs === repairs &&
    cached.repairsSize === repairsSize
  ) {
    compiled = cached.compiled;
  } else {
    compiled = compileRingFaults(spec, faults, repairs);
    faultsCache.set(faults, { mode, repairs, repairsSize, compiled });
  }

  mruFaults = faults;
  mruMode = mode;
  mruRepairs = repairs;
  mruRepairsSize = repairsSize;
  mruCompiled = compiled;
  return compiled.activeCount > 0 ? compiled : null;
}
