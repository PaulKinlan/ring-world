// Deterministic thermal updraft plume data packing, wrap-safe seeded ambient column placement,
// & coordinate math (`?flags=thermal-plumes`, Refs #331, #736). Zero GPU API dependencies.
import { absS, deltaPosS, PASS_ORDER, type RingPos, type RingSpec } from '@arcward/core';
import { isCappedCylinder, isOneillWindowStrip, windowBandPairCount } from '../sky/oneill.ts';

export const THERMAL_PLUMES_FLAG = 'thermal-plumes';
export const THERMAL_PLUMES_PASS_ORDER = PASS_ORDER.clouds + 28; // 338, < PASS_ORDER.resolve (800)
export const MAX_THERMAL_PLUMES = 12;
export const THERMAL_RIBBONS_PER_PLUME = 16;
export const THERMAL_PLUMES_WCAG_MAX_PULSE_HZ = 0.35;
export const THERMAL_PLUMES_MIN_SUN_VIS = 0.15;
/** Hue-preserving peak additive HDR cap applied in `tpClampHdr`. */
export const THERMAL_PLUMES_HDR_CAP = 1.65;
/** Safety margin (m) kept clear of O'Neill Option B structural window mullion seams. */
export const THERMAL_PLUMES_ONEILL_WINDOW_MARGIN_M = 24;
export const THERMAL_PLUMES_SEEDED_MAX_COUNT = 8;
export const THERMAL_PLUMES_SEEDED_CELL_M = 450;
export const THERMAL_PLUMES_SEEDED_MIN_DIST_M = 50;
export const THERMAL_PLUMES_SEEDED_MAX_DIST_M = 1_800;
export const THERMAL_PLUMES_UNIFORM_FLOATS = 16; // 64 bytes (info, camRight, camUp, optics)
export const THERMAL_PLUMES_UNIFORM_BYTES = THERMAL_PLUMES_UNIFORM_FLOATS * 4;
export const THERMAL_PLUMES_FLOATS_PER_ITEM = 8; // 32 bytes (2 x vec4f)
export const THERMAL_PLUMES_STORAGE_FLOATS = MAX_THERMAL_PLUMES * THERMAL_PLUMES_FLOATS_PER_ITEM;
export const THERMAL_PLUMES_STORAGE_BYTES = THERMAL_PLUMES_STORAGE_FLOATS * 4;

export type ThermalPlumeKind = 'spire' | 'cascade' | 'waterfall' | 'terminator';

export interface ThermalPlumeRenderInput {
  readonly pos: RingPos;
  readonly radiusM: number;
  readonly heightM: number;
  readonly peakLiftMps: number;
  readonly kind: ThermalPlumeKind;
  readonly phaseOffset?: number;
}

export interface MutableThermalPlumeSlot {
  pos: { ts0: number; s: number; u: number; h: number };
  radiusM: number;
  heightM: number;
  peakLiftMps: number;
  kind: ThermalPlumeKind;
  phaseOffset: number;
}

export type ThermalPlumeHabitatRing = Partial<
  Pick<RingSpec, 'ends' | 'bands' | 'circumferenceM' | 'generator'>
>;

export interface PackThermalPlumesOptions {
  readonly sunVisScale?: number;
  readonly nearFadeStartM?: number;
  readonly farFadeEndM?: number;
  readonly seededAmbient?: boolean;
  readonly maxCount?: number;
  readonly ring?: ThermalPlumeHabitatRing | null;
}

const KIND_ID_MAP: Readonly<Record<ThermalPlumeKind, number>> = {
  spire: 0,
  waterfall: 1,
  cascade: 2,
  terminator: 3,
};

const SEEDED_GRID_RADIUS = 4; // 9x9 cells of 450 m covers +-1,800 m cleanly.
const SEEDED_CELL_SPAWN_PROB = 0.42;

function floorMod(value: number, modulus: number): number {
  const r = value % modulus;
  return r < 0 ? r + modulus : r === 0 ? 0 : r;
}

function cleanFinite(value: number, fallback: number): number {
  if (!Number.isFinite(value)) return fallback;
  return value === 0 ? 0 : value;
}

function clamp(value: number, lo: number, hi: number): number {
  if (!Number.isFinite(value)) return lo;
  const clamped = Math.min(Math.max(value, lo), hi);
  return clamped === 0 ? 0 : clamped;
}

function mixSeed32(seed: bigint): number {
  const mask = 0xffffffffn;
  const lo = Number(seed & mask) | 0;
  const hi = Number((seed >> 32n) & mask) | 0;
  let h = (lo ^ Math.imul(hi, 0x9e3779b1)) | 0;
  h = Math.imul(h ^ (h >>> 16), 0x85ebca6b) | 0;
  h = Math.imul(h ^ (h >>> 13), 0xc2b2ae35) | 0;
  return (h ^ (h >>> 16)) >>> 0;
}

function cellHashU32(seed32: number, cellS: number, cellU: number, salt: number): number {
  let h = (seed32 ^ Math.imul(cellS | 0, 0x27d4eb2d) ^ Math.imul(cellU | 0, 0x165667b1)) | 0;
  h = (h ^ Math.imul(salt | 0, 0x9e3779b9)) | 0;
  h = Math.imul(h ^ (h >>> 15), 0x85ebca6b) | 0;
  h = Math.imul(h ^ (h >>> 13), 0xc2b2ae35) | 0;
  return (h ^ (h >>> 16)) >>> 0;
}

function hashToUnit(u32: number): number {
  return (u32 >>> 0) / 4294967296;
}

function writeNormalizedBasisVec(
  x: number,
  y: number,
  z: number,
  fx: number,
  fy: number,
  fz: number,
  out: Float32Array,
  offset: number,
  wValue: number,
): void {
  const len = Math.hypot(x, y, z);
  const valid = Number.isFinite(len) && len > 1e-6;
  const inv = valid ? 1 / len : 0;
  out[offset] = cleanFinite(valid ? x * inv : fx, fx);
  out[offset + 1] = cleanFinite(valid ? y * inv : fy, fy);
  out[offset + 2] = cleanFinite(valid ? z * inv : fz, fz);
  out[offset + 3] = cleanFinite(wValue, 0);
}

/**
 * Returns the number of alternating `(land + window)` strip pairs for an O'Neill Option B cylinder
 * (`0` on open rings and Option A continuous-land cylinders). Normalizes even `bands: 6`, odd
 * `bands: 3`, and omitted `bands` on `oneill-banded-v1` -> `3` pairs (`3L+3W`).
 */
export function thermalPlumesOneillBandPairCount(
  ring: ThermalPlumeHabitatRing | null | undefined,
): number {
  if (!ring || !isCappedCylinder(ring)) return 0;
  const pairs = windowBandPairCount(ring);
  if (pairs > 0) return pairs;
  if ('generator' in ring && ring.generator === 'oneill-banded-v1') {
    return 3;
  }
  return 0;
}

/**
 * Zero-allocation check: returns `true` when `absSM` (or its `+-marginM` footprint) lies on an
 * O'Neill Option B structural glass window strip where sunlit land thermals cannot anchor.
 */
export function isThermalPlumeSOnOneillWindow(
  ring: ThermalPlumeHabitatRing | null | undefined,
  absSM: number,
  marginM = THERMAL_PLUMES_ONEILL_WINDOW_MARGIN_M,
): boolean {
  if (!ring || !Number.isFinite(absSM)) return false;
  const pairs = thermalPlumesOneillBandPairCount(ring);
  if (pairs <= 0) return false;
  const circ = ring.circumferenceM;
  if (!(typeof circ === 'number' && Number.isFinite(circ) && circ > 0)) return false;
  const stripRing =
    windowBandPairCount(ring) > 0 ? ring : ({ ends: 'caps', bands: pairs * 2 } as const);
  const invC = 1 / circ;
  const sCenter = floorMod(absSM * invC, 1);
  if (isOneillWindowStrip(stripRing, sCenter)) return true;
  if (Number.isFinite(marginM) && marginM > 0) {
    const dNorm = marginM * invC;
    if (isOneillWindowStrip(stripRing, floorMod(sCenter - dNorm, 1))) return true;
    if (isOneillWindowStrip(stripRing, floorMod(sCenter + dNorm, 1))) return true;
  }
  return false;
}

/** Multi-tile `absS(pos)` Option B structural glass-strip check for thermal plume coordinates. */
export function isThermalPlumeOnOneillWindow(
  ring: ThermalPlumeHabitatRing | null | undefined,
  pos: Readonly<RingPos> | null | undefined,
  marginM = THERMAL_PLUMES_ONEILL_WINDOW_MARGIN_M,
): boolean {
  if (!ring || !pos || !Number.isFinite(pos.ts0) || !Number.isFinite(pos.s)) return false;
  return isThermalPlumeSOnOneillWindow(ring, absS(pos), marginM);
}

export function plumeKindToId(kind: unknown): number {
  if (typeof kind === 'string' && Object.hasOwn(KIND_ID_MAP, kind)) {
    return KIND_ID_MAP[kind as ThermalPlumeKind];
  }
  return 0;
}

/** Pre-allocates a reusable pool for zero-allocation per-frame seeded ambient thermal generation. */
export function createSeededThermalPool(
  capacity = THERMAL_PLUMES_SEEDED_MAX_COUNT,
): MutableThermalPlumeSlot[] {
  const safeCap = Math.max(1, Math.min(Math.floor(capacity), MAX_THERMAL_PLUMES));
  const pool: MutableThermalPlumeSlot[] = [];
  for (let i = 0; i < safeCap; i++) {
    pool.push({
      pos: { ts0: 0, s: 0, u: 0, h: 0 },
      radiusM: 28,
      heightM: 220,
      peakLiftMps: 4,
      kind: 'spire',
      phaseOffset: 0,
    });
  }
  return pool;
}

const seededDistScratch = new Float64Array(MAX_THERMAL_PLUMES);

/**
 * Deterministically populates `outPool` with up to `outPool.length` wrap-safe sunlit ambient
 * thermal updraft columns within `[50 m, 1,800 m]` of `viewPos`, seeded strictly by `ring.seed`.
 * Zero per-frame heap allocations; returns the number of active slots written.
 */
export function generateSeededThermalPlumesInto(
  ring: Readonly<RingSpec> | null | undefined,
  viewPos: Readonly<RingPos> | null | undefined,
  outPool: MutableThermalPlumeSlot[],
): number {
  if (!ring || !viewPos || !Array.isArray(outPool) || outPool.length === 0) return 0;
  const airDensity = Number.isFinite(ring.atmosphere?.density) ? ring.atmosphere.density : 0;
  if (airDensity <= 0.005) return 0;
  const C = ring.circumferenceM;
  if (!Number.isFinite(C) || C <= THERMAL_PLUMES_SEEDED_MIN_DIST_M * 2) return 0;
  if (
    !Number.isFinite(viewPos.ts0) ||
    !Number.isFinite(viewPos.s) ||
    !Number.isFinite(viewPos.u) ||
    !Number.isFinite(viewPos.h)
  ) {
    return 0;
  }

  const wrappedCamS = floorMod(absS(viewPos), C);
  if (!Number.isFinite(wrappedCamS)) return 0;

  const cap = Math.min(outPool.length, THERMAL_PLUMES_SEEDED_MAX_COUNT, MAX_THERMAL_PLUMES);
  const cellCountS = Math.max(1, Math.round(C / THERMAL_PLUMES_SEEDED_CELL_M));
  const cellSizeS = C / cellCountS;
  const cellSizeU = THERMAL_PLUMES_SEEDED_CELL_M;
  const centerCellS = Math.floor(wrappedCamS / cellSizeS);
  const centerCellU = Math.floor(viewPos.u / cellSizeU);
  const halfWidth = Number.isFinite(ring.widthM) ? Math.max(0, ring.widthM * 0.5 - 120) : 25_000;
  const maxHeightCap =
    ring.ends === 'caps' && Number.isFinite(ring.radiusM) && ring.radiusM > 0
      ? Math.max(80, Math.min(380, ring.radiusM * 0.35))
      : 380;

  const seed32 = mixSeed32(typeof ring.seed === 'bigint' ? ring.seed : 0n);
  const minDist2 = THERMAL_PLUMES_SEEDED_MIN_DIST_M * THERMAL_PLUMES_SEEDED_MIN_DIST_M;
  const maxDist2 = THERMAL_PLUMES_SEEDED_MAX_DIST_M * THERMAL_PLUMES_SEEDED_MAX_DIST_M;
  const hasOptionB = thermalPlumesOneillBandPairCount(ring) > 0;

  let count = 0;

  for (let dcs = -SEEDED_GRID_RADIUS; dcs <= SEEDED_GRID_RADIUS; dcs++) {
    const wrappedCellS = floorMod(centerCellS + dcs, cellCountS);
    for (let dcu = -SEEDED_GRID_RADIUS; dcu <= SEEDED_GRID_RADIUS; dcu++) {
      const cellU = centerCellU + dcu;
      const prob = hashToUnit(cellHashU32(seed32, wrappedCellS, cellU, 1));
      if (prob >= SEEDED_CELL_SPAWN_PROB) continue;

      const jS = 0.14 + 0.72 * hashToUnit(cellHashU32(seed32, wrappedCellS, cellU, 2));
      const jU = 0.14 + 0.72 * hashToUnit(cellHashU32(seed32, wrappedCellS, cellU, 3));
      const colS = floorMod((wrappedCellS + jS) * cellSizeS, C);
      const colU = (cellU + jU) * cellSizeU;
      if (halfWidth > 0 && Math.abs(colU) > halfWidth) continue;
      if (hasOptionB && isThermalPlumeSOnOneillWindow(ring, colS)) continue;

      let ds = colS - wrappedCamS;
      const halfC = C * 0.5;
      if (ds > halfC) ds -= C;
      else if (ds < -halfC) ds += C;
      const du = colU - viewPos.u;
      const dist2 = ds * ds + du * du;
      if (!Number.isFinite(dist2) || dist2 < minDist2 || dist2 > maxDist2) continue;

      // Insertion-sort into fixed-size nearest buffer (zero allocation).
      let insertAt = count;
      if (count < cap) {
        count++;
      } else if (dist2 >= (seededDistScratch[cap - 1] ?? Number.POSITIVE_INFINITY)) {
        continue;
      } else {
        insertAt = cap - 1;
      }

      while (insertAt > 0 && dist2 < (seededDistScratch[insertAt - 1] ?? 0)) {
        seededDistScratch[insertAt] = seededDistScratch[insertAt - 1] ?? 0;
        const dst = outPool[insertAt];
        const src = outPool[insertAt - 1];
        if (dst && src) {
          dst.pos.ts0 = src.pos.ts0;
          dst.pos.s = src.pos.s;
          dst.pos.u = src.pos.u;
          dst.pos.h = src.pos.h;
          dst.radiusM = src.radiusM;
          dst.heightM = src.heightM;
          dst.peakLiftMps = src.peakLiftMps;
          dst.kind = src.kind;
          dst.phaseOffset = src.phaseOffset;
        }
        insertAt--;
      }

      const slot = outPool[insertAt];
      if (!slot) continue;
      const shapeU = hashToUnit(cellHashU32(seed32, wrappedCellS, cellU, 4));
      const heightU = hashToUnit(cellHashU32(seed32, wrappedCellS, cellU, 5));
      const liftU = hashToUnit(cellHashU32(seed32, wrappedCellS, cellU, 6));
      const phaseU = hashToUnit(cellHashU32(seed32, wrappedCellS, cellU, 7));

      const rimRatio = halfWidth > 1 ? Math.abs(colU) / halfWidth : 0;
      const kind: ThermalPlumeKind =
        rimRatio > 0.72 ? 'cascade' : shapeU > 0.78 ? 'waterfall' : 'spire';

      seededDistScratch[insertAt] = dist2;
      slot.pos.ts0 = 0;
      slot.pos.s = colS;
      slot.pos.u = colU;
      slot.pos.h = Math.round(shapeU * 45);
      slot.radiusM = 18 + shapeU * 24;
      slot.heightM = Math.min(165 + heightU * 205, maxHeightCap);
      slot.peakLiftMps = 2.8 + liftU * 2.8;
      slot.kind = kind;
      slot.phaseOffset = phaseU;
    }
  }

  return count;
}

/**
 * Packs up to `MAX_THERMAL_PLUMES` thermal updraft columns in float64-wrapped camera-relative
 * coordinates without heap allocation, returning total ribbon instances (`0` when empty or vacuum).
 */
export function packThermalPlumesInto(
  uniformOut: Float32Array,
  storageOut: Float32Array,
  plumes: readonly ThermalPlumeRenderInput[],
  viewPos: Readonly<RingPos>,
  circumferenceM: number,
  airDensity: number,
  timeS: number,
  yaw: number,
  pitch: number,
  reducedMotion: boolean,
  opts?: PackThermalPlumesOptions,
): number {
  if (
    !uniformOut ||
    uniformOut.length < THERMAL_PLUMES_UNIFORM_FLOATS ||
    !storageOut ||
    storageOut.length < THERMAL_PLUMES_STORAGE_FLOATS
  ) {
    return 0;
  }

  const safeDensity = Number.isFinite(airDensity) ? Math.max(0, airDensity) : 0;
  if (safeDensity <= 0.005 || !Array.isArray(plumes) || plumes.length === 0) {
    return 0;
  }
  if (!Number.isFinite(circumferenceM) || circumferenceM <= 0) {
    return 0;
  }
  if (
    !viewPos ||
    !Number.isFinite(viewPos.ts0) ||
    !Number.isFinite(viewPos.s) ||
    !Number.isFinite(viewPos.u) ||
    !Number.isFinite(viewPos.h)
  ) {
    return 0;
  }

  const sunVisScale = clamp(opts?.sunVisScale ?? 1, 0, 1);
  if (sunVisScale <= THERMAL_PLUMES_MIN_SUN_VIS) {
    return 0;
  }

  const farFadeEndM = clamp(opts?.farFadeEndM ?? 6200, 200, 6500);
  const nearFadeStartM = clamp(opts?.nearFadeStartM ?? 10, 0, 200);
  const seededAmbient = opts?.seededAmbient === true;
  const maxAllowed = clamp(
    opts?.maxCount !== undefined ? Math.floor(opts.maxCount) : MAX_THERMAL_PLUMES,
    0,
    MAX_THERMAL_PLUMES,
  );
  const limit = Math.min(plumes.length, maxAllowed);
  const maxDistCull = Math.max(farFadeEndM + 300, 2100);
  const maxDistCull2 = maxDistCull * maxDistCull;
  const filterRing = opts?.ring ?? null;
  const hasOptionB = filterRing !== null && thermalPlumesOneillBandPairCount(filterRing) > 0;

  let count = 0;
  for (let i = 0; i < limit && count < MAX_THERMAL_PLUMES; i++) {
    const item = plumes[i];
    if (!item?.pos) continue;
    const p = item.pos;
    if (
      !Number.isFinite(p.ts0) ||
      !Number.isFinite(p.s) ||
      !Number.isFinite(p.u) ||
      !Number.isFinite(p.h)
    ) {
      continue;
    }
    if (hasOptionB && isThermalPlumeOnOneillWindow(filterRing, p)) {
      continue;
    }
    const radiusM = clamp(item.radiusM, 4, 600);
    const heightM = clamp(item.heightM, 12, 2400);
    const peakLift = clamp(item.peakLiftMps, 0, 20);
    if (peakLift <= 0.05) continue;

    const ds = deltaPosS(viewPos, p, circumferenceM);
    const du = p.u - viewPos.u;
    const dh = p.h - viewPos.h;
    if (!Number.isFinite(ds) || !Number.isFinite(du) || !Number.isFinite(dh)) continue;
    if (ds * ds + du * du > maxDistCull2) continue;

    const intensity = clamp(peakLift / 6.0, 0.15, 1.35);
    const kindId = plumeKindToId(item.kind);
    const phaseOffset = clamp(item.phaseOffset ?? (i * 0.6180339887) % 1, 0, 1);

    const base = count * THERMAL_PLUMES_FLOATS_PER_ITEM;
    storageOut[base] = cleanFinite(ds, 0);
    storageOut[base + 1] = cleanFinite(du, 0);
    storageOut[base + 2] = cleanFinite(dh, 0);
    storageOut[base + 3] = radiusM;
    storageOut[base + 4] = heightM;
    storageOut[base + 5] = intensity;
    storageOut[base + 6] = kindId;
    storageOut[base + 7] = phaseOffset;
    count++;
  }

  if (count === 0) return 0;

  const safeYaw = cleanFinite(yaw, 0);
  const safePitch = cleanFinite(pitch, 0);
  // Freeze timeS in uniform packing as well as WGSL so reducedMotion is exact 0-byte identical.
  const safeTime = reducedMotion ? 0 : cleanFinite(timeS, 0);

  const cy = Math.cos(safeYaw);
  const sy = Math.sin(safeYaw);
  const cp = Math.cos(safePitch);
  const sp = Math.sin(safePitch);

  const fx = cp * cy;
  const fy = cp * sy;
  const fz = sp;
  const rx = sy;
  const ry = -cy;
  const rz = 0;
  const ux = fy * rz - fz * ry;
  const uy = fz * rx - fx * rz;
  const uz = fx * ry - fy * rx;

  // vec4[0]: info (count, timeS, reducedMotion, maxPulseHz <= 0.35)
  uniformOut[0] = count;
  uniformOut[1] = safeTime;
  uniformOut[2] = reducedMotion ? 1 : 0;
  uniformOut[3] = reducedMotion ? 0 : THERMAL_PLUMES_WCAG_MAX_PULSE_HZ;

  // vec4[1]: camRight + airDensity
  writeNormalizedBasisVec(rx, ry, rz, 0, -1, 0, uniformOut, 4, Math.min(safeDensity, 2));

  // vec4[2]: camUp + ribbonsPerPlume
  writeNormalizedBasisVec(ux, uy, uz, 0, 0, 1, uniformOut, 8, THERMAL_RIBBONS_PER_PLUME);

  // vec4[3]: optics (sunVisScale, nearFadeStartM, farFadeEndM, seededAmbientFlag)
  uniformOut[12] = sunVisScale;
  uniformOut[13] = nearFadeStartM;
  uniformOut[14] = farFadeEndM;
  uniformOut[15] = seededAmbient ? 1 : 0;

  return count * THERMAL_RIBBONS_PER_PLUME;
}
