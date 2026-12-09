// Deterministic wrap-safe supersonic shock-diamond plume placement & zero-allocation
// GPU instance packer (`?flags=mach-diamonds`, order 395 = PASS_ORDER.clouds + 85).
//
// Features:
// - Models No Man's Sky supersonic starships & patrol flycycles with standing Prandtl-Meyer
//   shock-diamond afterburner plumes along orbital flight lanes around the ring.
// - Salted `mixHashU32` PRNG (`0` bit-shift truncation on hashes, `0` unseeded randomness).
// - Wrap-safe continuous flight along `circumferenceM` with warm-frame `0`-probe ground cache
//   and zero heap allocations on active frames (pre-allocated `MachDiamondsPackResult` slot).
// - Strict O'Neill Option B glass window-strip exclusion (`bands >= 2`, even `6` & odd `3`)
//   checked at nozzle tip, mid-plume, and exhaust tail, plus O'Neill cylinder ceiling guard.
// - Strict `0`-draw / `0`-writeBuffer skips (`inactive`, `zero-viewport`, `vacuum`,
//   `wrecked`, `above-ceiling`, `no-plumes`) & exact `0`-px `reducedMotion` freeze.
import {
  absS,
  floorMod,
  PASS_ORDER,
  type RingPos,
  type RingSpec,
  TILE_BASE_M,
} from '@arcward/core';
import { createLightSample, lightAtInto } from '@arcward/light';
import { isCappedCylinder, isOneillWindowStrip, windowBandPairCount } from '../sky/oneill.ts';
import { syntheticHeightRaw } from '../terrain/synthetic.ts';

/** Feature flag gating supersonic shock-diamond afterburner plumes (`?flags=mach-diamonds`). */
export const MACH_DIAMONDS_FLAG = 'mach-diamonds';

/**
 * Unused pass order: `PASS_ORDER.clouds + 85` (`395`), strictly after `cloud-lightning` (`384`)
 * and `shadow-tugs` (`385`), and well before `PASS_ORDER.resolve` (`800`).
 */
export const MACH_DIAMONDS_PASS_ORDER = PASS_ORDER.clouds + 85; // 395

/** Longitudinal spacing between supersonic flight slots per lane (metres). */
export const MACH_DIAMONDS_SLOT_S_M = 175;
/** Slot search half-window around camera (`-3..+3` = 7 slots per lane). */
export const MACH_DIAMONDS_SLOT_RADIUS = 3;
/** Maximum camera-relative range (metres) tuned inside O'Neill Option B strip half-width. */
export const MACH_DIAMONDS_MAX_RANGE_M = 520;
/** Corridor lane count (`4` supersonic lanes at staggered altitudes & opposing vectors). */
export const MACH_DIAMONDS_LANE_COUNT = 4;

/** Minimum atmospheric density (`rho > 0.005`) needed for standing Prandtl-Meyer shock diamonds. */
export const MACH_DIAMONDS_MIN_AIR_DENSITY = 0.005;
/** WCAG-calm premultiplied alpha / HDR ceiling. */
export const MACH_DIAMONDS_HDR_CAP = 0.68;
/** WCAG 2.3.1 flicker frequency ceiling (`<= 0.35 Hz`). */
export const MACH_DIAMONDS_WCAG_FLICKER_HZ = 0.26;
/** Frozen animation timestamp (seconds) when `reducedMotion` is enabled. */
export const MACH_DIAMONDS_REDUCED_MOTION_TIME_S = 16.0;

/** Maximum shock-diamond plumes drawn in 1 instanced draw (`draw(12, visible)`) on `high`. */
export const MACH_DIAMONDS_MAX_PLUMES = 24;
/** Reduced plume budget on `low` quality preset. */
export const MACH_DIAMONDS_LOW_MAX_PLUMES = 12;

/** Uniform block: `4 x vec4<f32> = 64 bytes`. */
export const MACH_DIAMONDS_UNIFORM_FLOATS = 16;
export const MACH_DIAMONDS_UNIFORM_BYTES = MACH_DIAMONDS_UNIFORM_FLOATS * 4;
/** Per-plume storage instance: `3 x vec4<f32> = 48 bytes`. */
export const MACH_DIAMONDS_INSTANCE_FLOATS = 12;
export const MACH_DIAMONDS_INSTANCE_BYTES = MACH_DIAMONDS_INSTANCE_FLOATS * 4;
export const MACH_DIAMONDS_STORAGE_FLOATS =
  MACH_DIAMONDS_MAX_PLUMES * MACH_DIAMONDS_INSTANCE_FLOATS;
export const MACH_DIAMONDS_STORAGE_BYTES = MACH_DIAMONDS_STORAGE_FLOATS * 4;

export type MachDiamondsTerrainSampler = (
  ring: RingSpec,
  ts0: number,
  sOffsetM: number,
  uM: number,
) => number;

export type MachDiamondsSkipReason =
  | 'ok'
  | 'uninitialized'
  | 'inactive'
  | 'zero-viewport'
  | 'wrecked'
  | 'vacuum'
  | 'above-ceiling'
  | 'no-plumes';

export interface MachDiamondsViewInput extends RingPos {
  readonly yaw: number;
  readonly pitch: number;
  readonly fovRad: number;
}

export interface MachDiamondsDebugOverride {
  readonly skyLight?: number | null;
  readonly densityScale?: number | null;
}

export interface MachDiamondsPackResult {
  skip: boolean;
  reason: MachDiamondsSkipReason;
  plumeCount: number;
  cacheHit: boolean;
  probes: number;
  camGroundH: number;
}

export interface MachDiamondsScratch {
  readonly uniforms: Float32Array;
  readonly instances: Float32Array;
  readonly dist2: Float64Array;
  readonly light: ReturnType<typeof createLightSample>;
  readonly result: MachDiamondsPackResult;
  hasCache: boolean;
  cachedCamGroundH: number;
  cachedRing: RingSpec | null;
  cachedRingSeed: bigint;
  cachedRingCirc: number;
  cachedSampler: MachDiamondsTerrainSampler | null;
  cachedCellS: number;
  cachedCellU: number;
}

interface LaneProfile {
  readonly baseU: number;
  readonly velS: number;
  readonly altAboveGroundM: number;
  readonly weaveU: number;
}

const LANE_PROFILES: readonly LaneProfile[] = [
  { baseU: -68, velS: 540, altAboveGroundM: 52, weaveU: 0.16 },
  { baseU: 74, velS: -480, altAboveGroundM: 84, weaveU: -0.18 },
  { baseU: 10, velS: 650, altAboveGroundM: 112, weaveU: 0.12 },
  { baseU: -14, velS: -430, altAboveGroundM: 34, weaveU: -0.14 },
];

function clamp(v: number, lo: number, hi: number): number {
  if (!Number.isFinite(v)) return lo;
  return v < lo ? lo : Math.min(v, hi);
}

function clamp01(v: number): number {
  return clamp(v, 0, 1);
}

function smoothstep(e0: number, e1: number, x: number): number {
  if (!Number.isFinite(e0) || !Number.isFinite(e1) || !Number.isFinite(x)) return 0;
  const span = e1 - e0;
  if (!(span > 0)) return x >= e1 ? 1 : 0;
  const t = clamp01((x - e0) / span);
  return t * t * (3 - 2 * t);
}

function hashU32(a: number, b: number, c: number): number {
  let h =
    (Math.imul(a | 0, 0x9e3779b1) ^ Math.imul(b | 0, 0x85ebca77) ^ Math.imul(c | 0, 0xc2b2ae3d)) >>>
    0;
  h ^= h >>> 16;
  h = Math.imul(h, 0x7feb352d) >>> 0;
  h ^= h >>> 15;
  h = Math.imul(h, 0x846ca68b) >>> 0;
  h ^= h >>> 16;
  return h >>> 0;
}

function mixHashU32(h: number, salt: number): number {
  let x = Math.imul((h ^ salt) >>> 0, 0x7feb352d) >>> 0;
  x ^= x >>> 15;
  x = Math.imul(x, 0x846ca68b) >>> 0;
  x ^= x >>> 16;
  return x >>> 0;
}

function hashUnit(h: number): number {
  return (h & 0x00ffffff) * (1 / 16_777_216);
}

function ringSeedLow32(ring: RingSpec): number {
  const s = ring.seed;
  if (typeof s === 'bigint') return Number(s & 0xffffffffn) >>> 0;
  if (typeof s === 'number' && Number.isFinite(s)) return Math.trunc(s) >>> 0;
  return 0x4d414348;
}

function ringSeedBigInt(ring: RingSpec): bigint {
  const s = ring.seed;
  if (typeof s === 'bigint') return s;
  if (typeof s === 'number' && Number.isFinite(s)) return BigInt(Math.trunc(s));
  return 0n;
}

function wrapDeltaS(targetS: number, originS: number, circM: number): number {
  let d = floorMod(targetS - originS, circM);
  if (d > circM * 0.5) d -= circM;
  return d;
}

function probeAt(
  sampler: MachDiamondsTerrainSampler,
  ring: RingSpec,
  worldS: number,
  worldU: number,
): number {
  const circM = ring.circumferenceM;
  const wrappedS = circM > 0 ? floorMod(worldS, circM) : worldS;
  const ts0 = Math.floor(wrappedS / TILE_BASE_M);
  const sOff = wrappedS - ts0 * TILE_BASE_M;
  const h = sampler(ring, ts0, sOff, worldU);
  return Number.isFinite(h) ? h : 0;
}

/** Checks whether any part of a plume spans an O'Neill Option B glass window strip (`bands >= 2`). */
export function isMachDiamondInOneillWindow(
  ring: RingSpec,
  nozzleWorldS: number,
  tailWorldS: number,
): boolean {
  const pairs = windowBandPairCount(ring);
  if (pairs <= 0 || ring.circumferenceM <= 0) return false;
  const circM = ring.circumferenceM;
  const marginNorm = 0.015 / (2 * pairs);
  const sNozzleNorm = floorMod(nozzleWorldS / circM, 1);
  const sTailNorm = floorMod(tailWorldS / circM, 1);
  const midDelta = wrapDeltaS(tailWorldS, nozzleWorldS, circM) * 0.5;
  const sMidNorm = floorMod((nozzleWorldS + midDelta) / circM, 1);
  return (
    isOneillWindowStrip(ring, sNozzleNorm) ||
    isOneillWindowStrip(ring, sNozzleNorm - marginNorm) ||
    isOneillWindowStrip(ring, sNozzleNorm + marginNorm) ||
    isOneillWindowStrip(ring, sMidNorm) ||
    isOneillWindowStrip(ring, sTailNorm) ||
    isOneillWindowStrip(ring, sTailNorm - marginNorm) ||
    isOneillWindowStrip(ring, sTailNorm + marginNorm)
  );
}

/** Allocates zero-allocation scratch buffers for `MachDiamondsPass`. */
export function createMachDiamondsScratch(): MachDiamondsScratch {
  return {
    uniforms: new Float32Array(MACH_DIAMONDS_UNIFORM_FLOATS),
    instances: new Float32Array(MACH_DIAMONDS_STORAGE_FLOATS),
    dist2: new Float64Array(MACH_DIAMONDS_MAX_PLUMES),
    light: createLightSample(),
    result: {
      skip: true,
      reason: 'uninitialized',
      plumeCount: 0,
      cacheHit: false,
      probes: 0,
      camGroundH: 0,
    },
    hasCache: false,
    cachedCamGroundH: 0,
    cachedRing: null,
    cachedRingSeed: 0n,
    cachedRingCirc: 0,
    cachedSampler: null,
    cachedCellS: 0,
    cachedCellU: 0,
  };
}

function writePlumeSlot(
  inst: Float32Array,
  slot: number,
  ds: number,
  du: number,
  baseH: number,
  plumeLenM: number,
  dirS: number,
  dirU: number,
  dirH: number,
  nozzleRadiusM: number,
  diamondNodes: number,
  craftHue: number,
  phase01: number,
  distFade: number,
): void {
  const off = slot * MACH_DIAMONDS_INSTANCE_FLOATS;
  // anchorAndLen: (ds0, du0, baseH, plumeLenM)
  inst[off] = ds;
  inst[off + 1] = du;
  inst[off + 2] = baseH;
  inst[off + 3] = plumeLenM;
  // dirAndShape: (dirS, dirU, dirH, nozzleRadiusM)
  inst[off + 4] = dirS;
  inst[off + 5] = dirU;
  inst[off + 6] = dirH;
  inst[off + 7] = nozzleRadiusM;
  // phaseAndFade: (diamondNodes / 8.0 for high-precision f16 transport, craftHue, phase01, distFade)
  inst[off + 8] = diamondNodes * 0.125;
  inst[off + 9] = craftHue;
  inst[off + 10] = phase01;
  inst[off + 11] = distFade;
}

/**
 * Updates cached camera ground datum (`0` probes on warm frames), checks fast-skips,
 * Option B exclusion & cylinder ceiling guard, and packs supersonic shock-diamond plumes
 * directly into `scratch` with zero heap allocations.
 */
export function packMachDiamondsInto(
  scratch: MachDiamondsScratch,
  ring: RingSpec | null,
  view: MachDiamondsViewInput,
  timeS: number,
  width: number,
  height: number,
  active: boolean,
  reducedMotion: boolean,
  quality: 'low' | 'high',
  sampler: MachDiamondsTerrainSampler | undefined,
  override: MachDiamondsDebugOverride | null,
): MachDiamondsPackResult {
  const out = scratch.result;
  out.skip = true;
  out.reason = 'uninitialized';
  out.plumeCount = 0;
  out.cacheHit = false;
  out.probes = 0;
  out.camGroundH = 0;

  if (!ring) return out;
  if (!active) {
    out.reason = 'inactive';
    return out;
  }
  if (!(width > 0 && height > 0)) {
    out.reason = 'zero-viewport';
    return out;
  }
  if (ring.condition === 'wrecked') {
    out.reason = 'wrecked';
    return out;
  }
  const density = ring.atmosphere?.density;
  if (!Number.isFinite(density) || density <= MACH_DIAMONDS_MIN_AIR_DENSITY) {
    out.reason = 'vacuum';
    return out;
  }

  const circM = ring.circumferenceM;
  if (
    !(Number.isFinite(circM) && circM > 100 && Number.isFinite(ring.widthM) && ring.widthM > 10)
  ) {
    out.reason = 'no-plumes';
    return out;
  }

  const camS = absS(view);
  const camU = Number.isFinite(view.u) ? view.u : 0;
  const camH = Number.isFinite(view.h) ? view.h : 0;
  const safeTime = Number.isFinite(timeS) ? timeS : 0;
  const animTimeS = reducedMotion ? MACH_DIAMONDS_REDUCED_MOTION_TIME_S : safeTime;

  const capped = isCappedCylinder(ring);
  const ceilingLimitM = capped ? Math.max(80, ring.radiusM * 0.72) : Number.POSITIVE_INFINITY;
  if (capped && camH >= ring.radiusM * 0.92) {
    out.reason = 'above-ceiling';
    return out;
  }

  const heightFn = sampler ?? syntheticHeightRaw;
  const ringSeed = ringSeedBigInt(ring);
  const seedLo = ringSeedLow32(ring);
  const camCellS = Math.floor(camS / 64);
  const camCellU = Math.floor(camU / 64);

  let probes = 0;
  let cacheHit = false;
  let camGroundH = scratch.cachedCamGroundH;
  if (
    scratch.hasCache &&
    scratch.cachedRing === ring &&
    scratch.cachedRingSeed === ringSeed &&
    scratch.cachedRingCirc === circM &&
    scratch.cachedSampler === heightFn &&
    scratch.cachedCellS === camCellS &&
    scratch.cachedCellU === camCellU
  ) {
    cacheHit = true;
  } else {
    camGroundH = Math.max(0, probeAt(heightFn, ring, camS, camU));
    probes = 1;
    scratch.cachedCamGroundH = camGroundH;
    scratch.cachedRing = ring;
    scratch.cachedRingSeed = ringSeed;
    scratch.cachedRingCirc = circM;
    scratch.cachedSampler = heightFn;
    scratch.cachedCellS = camCellS;
    scratch.cachedCellU = camCellU;
    scratch.hasCache = true;
  }
  out.camGroundH = camGroundH;

  // Compute sky ambient fade smoothly (mach diamond plasma shines brightly both day and night).
  let skyLight = 0.85;
  if (
    override?.skyLight !== undefined &&
    override.skyLight !== null &&
    Number.isFinite(override.skyLight)
  ) {
    skyLight = clamp01(override.skyLight);
  } else {
    lightAtInto(ring, camS, camU, animTimeS, scratch.light);
    skyLight = clamp01(0.35 + 0.65 * scratch.light.skyLight);
  }

  const maxPlumes = quality === 'low' ? MACH_DIAMONDS_LOW_MAX_PLUMES : MACH_DIAMONDS_MAX_PLUMES;
  const halfWidthLimit = ring.widthM * 0.48;
  const maxRange2 = MACH_DIAMONDS_MAX_RANGE_M * MACH_DIAMONDS_MAX_RANGE_M;
  const cellsAround = Math.max(4, Math.floor(circM / MACH_DIAMONDS_SLOT_S_M));
  const actualSlotSM = circM / cellsAround;
  const maxSpan = Math.min(MACH_DIAMONDS_SLOT_RADIUS * 2 + 1, cellsAround);
  const halfSpan = Math.floor(maxSpan * 0.5);

  let count = 0;
  const inst = scratch.instances;

  for (let laneIdx = 0; laneIdx < MACH_DIAMONDS_LANE_COUNT; laneIdx++) {
    const lane = LANE_PROFILES[laneIdx];
    if (!lane) continue;

    const beltShiftS = animTimeS * lane.velS;
    const camBeltS = camS - beltShiftS;
    const centerSlot = Math.floor(camBeltS / actualSlotSM);
    const laneSign = lane.velS >= 0 ? 1 : -1;

    for (let sIdx = 0; sIdx < maxSpan; sIdx++) {
      const slotUnwrapped = centerSlot - halfSpan + sIdx;
      const gS = floorMod(slotUnwrapped, cellsAround);

      const h0 = hashU32(gS, laneIdx, seedLo ^ 0x4d414348);
      // 72% lane occupancy keeps traffic lively without cluttering the sky.
      if (hashUnit(h0) > 0.72) continue;

      const h1 = hashU32(gS ^ 0x517cc1b7, laneIdx * 17 + 5, seedLo ^ 0x2c1b3c6d);

      const jitterS = (hashUnit(mixHashU32(h0, 107)) - 0.5) * actualSlotSM * 0.55;
      const uJitter = (hashUnit(mixHashU32(h1, 211)) - 0.5) * 96.0;
      const worldS = floorMod((gS + 0.5) * actualSlotSM + beltShiftS + jitterS, circM);
      const weaveWave = Math.sin((gS * 0.65 + animTimeS * 0.24) * 1.15) * 18.0;
      const worldU = lane.baseU + uJitter + weaveWave;

      if (Math.abs(worldU) > halfWidthLimit) continue;

      const ds = wrapDeltaS(worldS, camS, circM);
      const du = worldU - camU;
      const dist2 = ds * ds + du * du;
      if (dist2 > maxRange2 || dist2 < 225) continue;

      const plumeLenM = 28.0 + hashUnit(mixHashU32(h0, 311)) * 34.0; // 28..62 m supersonic exhaust
      const nozzleRadiusM = 2.8 + hashUnit(mixHashU32(h1, 419)) * 2.6; // 2.8..5.4 m beam radius
      const diamondNodes = 4.0 + Math.floor(hashUnit(mixHashU32(h0, 521)) * 4.0); // 4..7 cells
      const craftHue = hashUnit(mixHashU32(h1, 617));
      const phase01 = hashUnit(mixHashU32(h0, 733));
      const altJitterM = hashUnit(mixHashU32(h1, 829)) * 36.0;
      const pitchGlide = (hashUnit(mixHashU32(h0, 911)) - 0.5) * 0.12;

      const dirSRaw = laneSign * 1.0;
      const dirURaw = lane.weaveU + Math.cos(gS + animTimeS * 0.24) * 0.14;
      const dirHRaw = pitchGlide;
      const dirNorm = Math.hypot(dirSRaw, dirURaw, dirHRaw) || 1;
      const dirS = dirSRaw / dirNorm;
      const dirU = dirURaw / dirNorm;
      const dirH = dirHRaw / dirNorm;

      const tailWorldS = floorMod(worldS - dirS * plumeLenM, circM);
      // Strict O'Neill Option B glass window exclusion BEFORE acceptance.
      if (isMachDiamondInOneillWindow(ring, worldS, tailWorldS)) {
        continue;
      }

      const rawBaseH = camGroundH + lane.altAboveGroundM + altJitterM;
      const minClearH = camGroundH + 20.0;
      const baseH = clamp(rawBaseH, minClearH, ceilingLimitM);
      if (capped && baseH >= ceilingLimitM) {
        // Clamp below ceiling cleanly; if terrain already pushes above ceiling limit, skip plume.
        if (minClearH >= ceilingLimitM) continue;
      }

      const distM = Math.sqrt(dist2);
      const nearFade = smoothstep(16.0, 48.0, distM);
      const farFade =
        1.0 - smoothstep(MACH_DIAMONDS_MAX_RANGE_M * 0.65, MACH_DIAMONDS_MAX_RANGE_M, distM);
      const distFade = clamp01(nearFade * Math.max(farFade, 0.12));
      if (distFade <= 0.005) continue;

      let slot = count;
      if (count < maxPlumes) {
        count++;
      } else {
        let worstIdx = -1;
        let worstD2 = dist2;
        for (let i = 0; i < maxPlumes; i++) {
          const d2i = scratch.dist2[i] ?? 0;
          if (d2i > worstD2) {
            worstD2 = d2i;
            worstIdx = i;
          }
        }
        if (worstIdx < 0) continue;
        slot = worstIdx;
      }

      scratch.dist2[slot] = dist2;
      writePlumeSlot(
        inst,
        slot,
        ds,
        du,
        baseH,
        plumeLenM,
        dirS,
        dirU,
        dirH,
        nozzleRadiusM,
        diamondNodes,
        craftHue,
        phase01,
        distFade,
      );
    }
  }

  if (count <= 0) {
    out.skip = true;
    out.reason = 'no-plumes';
    out.plumeCount = 0;
    out.cacheHit = cacheHit;
    out.probes = probes;
    return out;
  }

  const densityScale =
    override?.densityScale !== undefined &&
    override.densityScale !== null &&
    Number.isFinite(override.densityScale)
      ? clamp(override.densityScale, 0.25, 1.8)
      : clamp(0.7 + 0.3 * clamp01(density), 0.7, 1.0);

  const u = scratch.uniforms;
  // params: (animTimeS, hdrCap, densityScale, skyLight)
  u[0] = animTimeS;
  u[1] = MACH_DIAMONDS_HDR_CAP;
  u[2] = densityScale;
  u[3] = skyLight;
  // coreColor: crisp luminous Prandtl-Meyer Mach disk core
  u[4] = 0.94;
  u[5] = 0.98;
  u[6] = 1.0;
  u[7] = 1.0;
  // outerCyan: supersonic cerulean ion plasma sheath
  u[8] = 0.16;
  u[9] = 0.66;
  u[10] = 1.0;
  u[11] = 0.0;
  // outerViolet: high-energy ion-violet exhaust envelope
  u[12] = 0.62;
  u[13] = 0.34;
  u[14] = 1.0;
  u[15] = 0.0;

  out.skip = false;
  out.reason = 'ok';
  out.plumeCount = count;
  out.cacheHit = cacheHit;
  out.probes = probes;
  return out;
}
