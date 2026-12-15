// Ring keys and the canonical form of a spec.

import { ringClass } from '@arcward/content';
import {
  absS,
  floorMod,
  fromAbsS,
  type RingKey,
  type RingPos,
  type RingSpec,
  TILE_BASE_M,
  type WorldAddress,
} from '@arcward/core';
import { fingerprint64 } from '@arcward/rng';

const hex16 = (s: bigint) => BigInt.asUintN(64, s).toString(16).padStart(16, '0');
const utf8 = new TextEncoder();
const utf8Scratch = new Uint8Array(4096);
const sharedSeenStack: object[] = [];
let sharedSeenInUse = false;

function fingerprintUtf8(s: string): string {
  if (s.length * 3 <= utf8Scratch.length) {
    const { written } = utf8.encodeInto(s, utf8Scratch);
    return fingerprint64(utf8Scratch.subarray(0, written));
  }
  return fingerprint64(utf8.encode(s));
}

interface SeenTracker {
  readonly stack: object[];
  set: Set<object> | null;
}

function enterObject(v: object, seen: SeenTracker): void {
  if (seen.set !== null) {
    if (seen.set.has(v)) throw new RangeError('canonicalSpec: cyclic reference in spec');
    seen.set.add(v);
    seen.stack.push(v);
    return;
  }
  const stack = seen.stack;
  if (stack.includes(v)) throw new RangeError('canonicalSpec: cyclic reference in spec');
  stack.push(v);
  if (stack.length > 16) seen.set = new Set(stack);
}

function leaveObject(v: object, seen: SeenTracker): void {
  seen.stack.pop();
  if (seen.set !== null) seen.set.delete(v);
}

function sortKeysInPlace(keys: string[]): string[] {
  const len = keys.length;
  if (len <= 24) {
    for (let i = 1; i < len; i++) {
      const x = keys[i] as string;
      let j = i - 1;
      if ((keys[j] as string) <= x) continue;
      while (j >= 0 && (keys[j] as string) > x) {
        keys[j + 1] = keys[j] as string;
        j--;
      }
      keys[j + 1] = x;
    }
    return keys;
  }
  for (let i = 1; i < len; i++) {
    if ((keys[i - 1] as string) > (keys[i] as string)) return keys.sort();
  }
  return keys;
}

/**
 * Produces a plain-object copy with sorted own enumerable keys and 16-hex-digit bigints so
 * `JSON.stringify` can take its fast flat-string path (avoiding `Object.create(null)` dictionary
 * mode and per-call `WeakSet` allocation). Own `__proto__` keys use `Object.defineProperty` so
 * prototypes are never mutated (#6588).
 */
function canonicalValue(v: unknown, seen: SeenTracker, omitName: boolean): unknown {
  if (typeof v === 'bigint') return hex16(v);
  if (typeof v !== 'object' || v === null) return v;
  enterObject(v, seen);
  try {
    if (Array.isArray(v)) {
      const len = v.length;
      const out = new Array<unknown>(len);
      for (let i = 0; i < len; i++) {
        if (i in v) out[i] = canonicalValue(v[i], seen, false);
      }
      return out;
    }
    const keys = sortKeysInPlace(Object.keys(v));
    const rec = v as Record<string, unknown>;
    const out: Record<string, unknown> = {};
    for (let i = 0, len = keys.length; i < len; i++) {
      const k = keys[i] as string;
      if (omitName && k === 'name') continue;
      const val = canonicalValue(rec[k], seen, false);
      if (k === '__proto__') {
        Object.defineProperty(out, k, {
          value: val,
          enumerable: true,
          configurable: true,
          writable: true,
        });
      } else {
        out[k] = val;
      }
    }
    return out;
  } finally {
    leaveObject(v, seen);
  }
}

function canonicalString(spec: RingSpec, omitName: boolean): string {
  const reuse = !sharedSeenInUse;
  const stack = reuse ? sharedSeenStack : [];
  if (reuse) sharedSeenInUse = true;
  const seen: SeenTracker = { stack, set: null };
  try {
    return JSON.stringify(canonicalValue(spec, seen, omitName));
  } finally {
    stack.length = 0;
    if (reuse) sharedSeenInUse = false;
  }
}

/**
 * The spec as one canonical string: keys sorted at every level, the seed as 16 hex digits,
 * numbers in ECMAScript's shortest round-trip form (the same in every engine).
 */
export function canonicalSpec(spec: RingSpec): string {
  if (!spec || typeof spec !== 'object' || Array.isArray(spec)) {
    throw new RangeError('canonicalSpec: spec must be an object');
  }
  return canonicalString(spec, false);
}

/** fingerprint64 of the canonical spec, name included: what the golden tests store. */
export function specFingerprint(spec: RingSpec): string {
  return fingerprintUtf8(canonicalSpec(spec));
}

function ownProp<T extends object, K extends keyof T>(obj: T, key: K): T[K] | undefined {
  return Object.hasOwn(obj, key) ? obj[key] : undefined;
}

function hasControlChar(s: string): boolean {
  for (let i = 0; i < s.length; i++) {
    const c = s.charCodeAt(i);
    if (c <= 0x1f || (c >= 0x7f && c <= 0x9f)) return true;
  }
  return false;
}

/**
 * `${gen}:${seed as 16 hex digits}:${hash}`. The hash covers everything the overrides can
 * change. A spec does not record which of its values were overrides, so the hash is taken
 * over the whole built spec except its display name: two specs share a key exactly when
 * they describe the same ring.
 */
export function ringKey(spec: RingSpec): RingKey {
  if (!spec || typeof spec !== 'object' || Array.isArray(spec)) {
    throw new RangeError('ringKey: spec must be an object');
  }
  const ownSeed = ownProp(spec, 'seed');
  if (typeof ownSeed !== 'bigint') {
    throw new RangeError(`ringKey: spec.seed must be a bigint, got ${typeof ownSeed}`);
  }
  const ownGen = ownProp(spec, 'gen');
  if (
    ownGen !== undefined &&
    (typeof ownGen !== 'string' ||
      ownGen.trim() === '' ||
      ownGen.includes(':') ||
      hasControlChar(ownGen))
  ) {
    throw new RangeError(
      'ringKey: spec.gen must be a non-empty string without ":" or control characters',
    );
  }
  const h = fingerprintUtf8(canonicalString(spec, true));
  return `${ownGen}:${hex16(ownSeed)}:${h}`;
}

/** Edge of a named sector (07), from the spec's ring class. Throws for a class with no content file. */
export function sectorSizeM(spec: RingSpec): number {
  if (!spec || typeof spec !== 'object' || Array.isArray(spec)) {
    throw new RangeError('sectorSizeM: spec must be an object');
  }
  const ownRingClass = ownProp(spec, 'ringClass');
  if (typeof ownRingClass !== 'string' || ownRingClass.length === 0) {
    throw new RangeError('sectorSizeM: spec.ringClass must be a non-empty string');
  }
  return ringClass(ownRingClass).sectorSizeM;
}

/** Sector index along the ring: `[0, 2^32)`. Matches `@arcward/address` `SECTOR_I_LIMIT`. */
export const SECTOR_I_LIMIT = 4_294_967_296;
/** Sector index across the ring: `[-2^15, 2^15)`. Matches `@arcward/address` `SECTOR_J_LIMIT`. */
export const SECTOR_J_LIMIT = 32_768;

export interface Place {
  pos: RingPos;
  /** `[yaw, pitch]` radians, as in core messages. */
  look: [number, number];
  /** Metres above the ground, if the address gave one. */
  altM?: number;
}

export interface SectorGridCounts {
  along: number;
  maxAbsJ: number;
}

export interface SectorCoords {
  i: number;
  j: number;
  x: number;
  y: number;
}

export interface SectorLocation extends SectorCoords {
  sector: string;
}

export type SectorDecoder = (sectorWord: string) => readonly [number, number] | null;
export type SectorEncoder = (i: number, j: number) => string;

const DEG_TO_RAD = Math.PI / 180;

function isPlainRecord(v: unknown): v is Record<string, unknown> {
  return Boolean(v) && typeof v === 'object' && !Array.isArray(v);
}

function normalizeZero(v: number): number {
  return v === 0 ? 0 : v;
}

function safePositive(v: number | undefined, fallback: number): number {
  return typeof v === 'number' && Number.isFinite(v) && v > 0 ? v : fallback;
}

function safeSectorSize(spec: RingSpec | null | undefined): number {
  if (!isPlainRecord(spec)) return 1;
  const raw = sectorSizeM(spec);
  return Number.isFinite(raw) && raw > 0 ? raw : 1;
}

function alongCentre(i: number, size: number, circumference: number): number {
  const start = i * size;
  return (start + Math.min(start + size, circumference)) / 2;
}

function acrossCentre(j: number, size: number, width: number): number {
  const lo = Math.max((j - 0.5) * size, -width / 2);
  const hi = Math.min((j + 0.5) * size, width / 2);
  return (lo + hi) / 2;
}

function maxAbsJFor(size: number, width: number): number {
  return Math.max(0, Math.ceil(width / (2 * size) + 0.5) - 1);
}

export function wrapRingAbsS(pos: RingPos | null | undefined, circumferenceM: number): number {
  if (!isPlainRecord(pos) || !Number.isFinite(circumferenceM) || circumferenceM <= 0) return 0;
  const raw = absS(pos);
  if (Number.isFinite(raw)) return normalizeZero(floorMod(raw, circumferenceM));
  const ts0 = typeof pos.ts0 === 'number' && Number.isFinite(pos.ts0) ? pos.ts0 : 0;
  const s = typeof pos.s === 'number' && Number.isFinite(pos.s) ? pos.s : 0;
  const tilesAround = circumferenceM / TILE_BASE_M;
  const wrappedTs0 =
    Number.isFinite(tilesAround) && tilesAround > 0 ? floorMod(ts0, tilesAround) : 0;
  const wrappedS = floorMod(s, circumferenceM);
  const combined = wrappedTs0 * TILE_BASE_M + wrappedS;
  return Number.isFinite(combined) ? normalizeZero(floorMod(combined, circumferenceM)) : 0;
}

/** Sectors along, and the largest `|j|` across, matching decision `2026-12-08-sector-grid-geometry`. */
export function sectorCounts(spec: RingSpec): SectorGridCounts {
  const size = safeSectorSize(spec);
  const circ = safePositive(isPlainRecord(spec) ? spec.circumferenceM : undefined, size);
  const width = safePositive(isPlainRecord(spec) ? spec.widthM : undefined, 0);
  const rawAlong = Math.ceil(circ / size);
  const along =
    Number.isFinite(rawAlong) && rawAlong >= 1
      ? Math.min(rawAlong, SECTOR_I_LIMIT)
      : SECTOR_I_LIMIT;
  const rawMaxJ = maxAbsJFor(size, width);
  const clampedMaxJ =
    Number.isFinite(rawMaxJ) && rawMaxJ >= 0
      ? Math.min(rawMaxJ, SECTOR_J_LIMIT - 1)
      : SECTOR_J_LIMIT - 1;
  return { along, maxAbsJ: clampedMaxJ };
}

/** True when sector `(i, j)` exists with non-empty bounds on `spec`. */
export function isValidSectorIndex(spec: RingSpec, i: number, j: number): boolean {
  if (
    !isPlainRecord(spec) ||
    typeof spec.circumferenceM !== 'number' ||
    !Number.isFinite(spec.circumferenceM) ||
    spec.circumferenceM <= 0 ||
    typeof spec.widthM !== 'number' ||
    !Number.isFinite(spec.widthM) ||
    spec.widthM <= 0
  ) {
    return false;
  }
  if (!Number.isSafeInteger(i) || !Number.isSafeInteger(j)) return false;
  const counts = sectorCounts(spec);
  if (i < 0 || i >= counts.along || Math.abs(j) > counts.maxAbsJ) return false;
  const size = safeSectorSize(spec);
  const sStart = i * size;
  const sEnd = Math.min((i + 1) * size, spec.circumferenceM);
  const halfW = spec.widthM * 0.5;
  const uStart = Math.max((j - 0.5) * size, -halfW);
  const uEnd = Math.min((j + 0.5) * size, halfW);
  return sEnd > sStart && uEnd > uStart;
}

/**
 * Where an address puts you (`#5924`). Without a sector: the start of the ring on the centre
 * line. With a sector but no position: the sector's centre. Returns `null` if the sector does
 * not exist on this ring or `spec` / `a` are invalid.
 */
export function placeFromAddress(
  spec: RingSpec,
  a: WorldAddress,
  decodeSector?: SectorDecoder,
): Place | null {
  if (
    !isPlainRecord(spec) ||
    !isPlainRecord(a) ||
    typeof spec.circumferenceM !== 'number' ||
    !Number.isFinite(spec.circumferenceM) ||
    spec.circumferenceM <= 0
  ) {
    return null;
  }
  if (typeof spec.widthM !== 'number' || !Number.isFinite(spec.widthM) || spec.widthM < 0) {
    return null;
  }
  const size = safeSectorSize(spec);
  const W = spec.widthM;
  const C = spec.circumferenceM;
  let along = 0;
  let u = 0;
  if (a.sector !== undefined) {
    if (typeof a.sector !== 'string') return null;
    if (typeof decodeSector !== 'function') {
      throw new TypeError(
        'placeFromAddress: decodeSector callback is required when address.sector is set',
      );
    }
    const ij = decodeSector(a.sector);
    if (!ij) return null;
    const counts = sectorCounts(spec);
    const i = ij[0];
    const j = ij[1];
    if (!Number.isFinite(i) || !Number.isFinite(j) || i < 0 || i >= counts.along) return null;
    if (Math.abs(j) > counts.maxAbsJ) return null;
    const ax = typeof a.x === 'number' && Number.isFinite(a.x) ? a.x : 0;
    const ay = typeof a.y === 'number' && Number.isFinite(a.y) ? a.y : 0;
    const dxM = ax * 1000;
    const dyM = ay * 1000;
    const baseAlong = alongCentre(i, size, C);
    const rawAlong = baseAlong + dxM;
    along = Number.isFinite(rawAlong)
      ? rawAlong
      : floorMod(baseAlong, C) + (Number.isFinite(dxM) ? floorMod(dxM, C) : 0);
    const rimBound = Math.sign(ay) * (W / 2);
    const rawU = Number.isFinite(dyM) ? acrossCentre(j, size, W) + dyM : rimBound;
    u = Number.isFinite(rawU) ? rawU : rimBound;
  }
  const look = Array.isArray(a.look) && a.look.length >= 2 ? a.look : null;
  const yawDeg = look && typeof look[0] === 'number' && Number.isFinite(look[0]) ? look[0] : 0;
  const pitchDeg = look && typeof look[1] === 'number' && Number.isFinite(look[1]) ? look[1] : 0;
  const yawRad = normalizeZero(yawDeg * DEG_TO_RAD);
  const pitchRad = normalizeZero(pitchDeg * DEG_TO_RAD);
  const clampedU = normalizeZero(Math.min(Math.max(u, -W / 2), W / 2));
  const place: Place = {
    pos: fromAbsS(along, C, clampedU, 0),
    look: [Number.isFinite(yawRad) ? yawRad : 0, Number.isFinite(pitchRad) ? pitchRad : 0],
  };
  if (typeof a.alt === 'number' && Number.isFinite(a.alt)) place.altM = normalizeZero(a.alt);
  return place;
}

/** The sector index `(i, j)` and kilometre offsets `(x, y)` of a position on `spec`. */
export function sectorOffsetAt(spec: RingSpec, pos: RingPos): SectorCoords {
  const size = safeSectorSize(spec);
  const counts = sectorCounts(spec);
  const C = safePositive(isPlainRecord(spec) ? spec.circumferenceM : undefined, size);
  const W = safePositive(isPlainRecord(spec) ? spec.widthM : undefined, 0);
  const along = wrapRingAbsS(pos, C);
  const rawU =
    isPlainRecord(pos) && typeof pos.u === 'number' && Number.isFinite(pos.u) ? pos.u : 0;
  const u = Math.min(Math.max(rawU, -W / 2), W / 2);
  const rawI = Math.floor(along / size);
  const i = Number.isFinite(rawI) ? Math.max(0, Math.min(rawI, counts.along - 1)) : 0;
  const rawJ = Math.floor(u / size + 0.5);
  const j = Number.isFinite(rawJ) ? Math.min(Math.max(rawJ, -counts.maxAbsJ), counts.maxAbsJ) : 0;
  const rawX = (along - alongCentre(i, size, C)) / 1000;
  const rawY = (u - acrossCentre(j, size, W)) / 1000;
  const x = Number.isFinite(rawX) ? normalizeZero(rawX) : 0;
  const y = Number.isFinite(rawY) ? normalizeZero(rawY) : 0;
  return { i: normalizeZero(i), j: normalizeZero(j), x, y };
}

/** The named sector (with signed `j`) and kilometre offsets of a position. */
export function sectorOf(
  spec: RingSpec,
  pos: RingPos,
  encodeSector: SectorEncoder,
): SectorLocation {
  const offset = sectorOffsetAt(spec, pos);
  return { sector: encodeSector(offset.i, offset.j), ...offset };
}
