// Constants, uniform packing, seasonal blend math, and reduced-motion guards for `EcologyPass`
// (`?flags=ecology`, docs/tasks/render-ecology.md). Allocates zero objects in the per-frame path.
import {
  absS,
  floorMod,
  PASS_ORDER,
  QUALITY_LEVEL_OF,
  type Quality,
  type RingPos,
  type RingSpec,
  TILE_BASE_M,
} from '@arcward/core';
import { isCappedCylinder, isOneillWindowStrip, windowBandPairCount } from '../sky/oneill.ts';

/** Feature flag gating the M3 ecological vitality & pollen/spore pass (`?flags=ecology`). */
export const ECOLOGY_FLAG = 'ecology';

/** Runs after `clouds` (310) / `micro-life` (320) and strictly before `resolve` (800). */
export const ECOLOGY_PASS_ORDER = PASS_ORDER.clouds + 15;

export const ECOLOGY_LAPTOP_COUNT = 72;
export const ECOLOGY_HERO_COUNT = 128;

/** Local world-torus wrapping box (metres) around the camera. */
export const ECOLOGY_BOX_XY_M = 28;
export const ECOLOGY_BOX_Z_M = 12;

/** Altitude (metres above datum) above which surface pollen/spore motes fade to zero. */
export const ECOLOGY_ALTITUDE_FADE_START_M = 100;
export const ECOLOGY_ALTITUDE_FADE_END_M = 140;

/** Strict WCAG 2.2 SC 2.3.1 animation ceiling (<= 0.25 Hz << 3 Hz). */
export const ECOLOGY_WCAG_MAX_PULSE_HZ = 0.25;

/** Hue-preserving peak additive HDR cap applied in `ecoClampHdr`. */
export const ECOLOGY_HDR_CAP = 2.2;

export const ECOLOGY_UNIFORM_VEC4S = 8;
export const ECOLOGY_UNIFORM_FLOATS = ECOLOGY_UNIFORM_VEC4S * 4;
export const ECOLOGY_UNIFORM_BYTES = ECOLOGY_UNIFORM_FLOATS * 4;

const DEG_TO_RAD = Math.PI / 180;

/**
 * Optional ecological telemetry snapshot pushed by simulation/HUD bridges.
 * All fields are dimensionless normalized `[0, 1]` ratios unless noted.
 */
export interface EcologyFieldState {
  readonly totalProducer?: number;
  readonly totalConsumer?: number;
  readonly damage?: number;
  readonly growthScale?: number;
  readonly wetnessScale?: number;
  readonly seasonPhaseDeg?: number;
}

export interface EcologyDebugOverride {
  readonly biomass?: number;
  readonly bloom?: number;
  readonly faunaActivity?: number;
  readonly stress?: number;
  readonly moisture?: number;
  readonly seasonPhaseDeg?: number;
  readonly altitudeM?: number;
}

export interface EcologyVisualBlend {
  sporeGain: number;
  bloomGain: number;
  mistGain: number;
  stressMix: number;
  seasonSin: number;
  seasonCos: number;
  pulseHz: number;
  driftScale: number;
}

export interface EcologyCameraWrap {
  sFrac: number;
  uFrac: number;
  hFrac: number;
}

function clamp01(v: number): number {
  if (!Number.isFinite(v)) return 0;
  return Math.max(0, Math.min(1, v));
}

function smoothstep01(t: number): number {
  const c = clamp01(t);
  return c * c * (3 - 2 * c);
}

/** Deterministic uint32 hash of a ring seed (accepts bigint, number, or fallback). */
export function seedToEcologyU32(seed: bigint | number): number {
  let x = typeof seed === 'bigint' ? Number(seed & 0xffffffffn) : Math.floor(seed) >>> 0;
  x ^= x >>> 16;
  x = Math.imul(x, 0x45d9f3b) >>> 0;
  x ^= x >>> 16;
  return x >>> 0;
}

/** Returns particle count budgeted for `quality` tier (`72` laptop / `128` hero). */
export function ecologyInstanceCountForQuality(quality: Quality): number {
  return Object.hasOwn(QUALITY_LEVEL_OF, quality) && QUALITY_LEVEL_OF[quality] === 'hero'
    ? ECOLOGY_HERO_COUNT
    : ECOLOGY_LAPTOP_COUNT;
}

/**
 * Computes seasonal pollen, fauna seed-drift, and twilight humidity gains into `out`
 * with zero heap allocations. Zeroes all gains on vacuum rings (`density <= 0.005`),
 * degenerate dimensions, or camera altitudes above `ECOLOGY_ALTITUDE_FADE_END_M`.
 */
export function computeEcologyBlendInto(
  ring: RingSpec,
  skyLight: number,
  sunVisible: number,
  altitudeM: number,
  field: EcologyFieldState | null,
  reducedMotion: boolean,
  override: EcologyDebugOverride | null,
  out: EcologyVisualBlend,
): EcologyVisualBlend {
  const safeAlt = Number.isFinite(altitudeM) ? Math.max(0, altitudeM) : 0;
  const rawAirDensity = ring?.atmosphere?.density;
  const airDensity = Number.isFinite(rawAirDensity) ? (rawAirDensity as number) : 0;

  if (airDensity <= 0.005 || safeAlt >= ECOLOGY_ALTITUDE_FADE_END_M) {
    out.sporeGain = 0;
    out.bloomGain = 0;
    out.mistGain = 0;
    out.stressMix = 0;
    out.seasonSin = 0;
    out.seasonCos = 1;
    out.pulseHz = 0;
    out.driftScale = reducedMotion ? 0.15 : 1;
    return out;
  }

  const airScale = clamp01((airDensity - 0.005) / 0.35);
  const altFade =
    safeAlt <= ECOLOGY_ALTITUDE_FADE_START_M
      ? 1
      : 1 -
        smoothstep01(
          (safeAlt - ECOLOGY_ALTITUDE_FADE_START_M) /
            (ECOLOGY_ALTITUDE_FADE_END_M - ECOLOGY_ALTITUDE_FADE_START_M),
        );

  const safeSky = clamp01(skyLight);
  const safeSun = clamp01(sunVisible);

  // Derive deterministic ring-wide baseline when no external sim snapshot has arrived yet.
  const seedHash = (seedToEcologyU32(ring?.seed ?? 1) & 0xff) / 255;
  const fallbackPhaseDeg = seedHash * 360;
  const rawPhaseDeg = override?.seasonPhaseDeg ?? field?.seasonPhaseDeg ?? fallbackPhaseDeg;
  const phaseRad = (Number.isFinite(rawPhaseDeg) ? rawPhaseDeg : 0) * DEG_TO_RAD;
  const sCos = Math.cos(phaseRad);
  const sSin = Math.sin(phaseRad);

  const baseBiomass = clamp01(
    override?.biomass ??
      (field?.totalProducer !== undefined ? field.totalProducer : 0.62 + 0.22 * seedHash),
  );
  const baseFauna = clamp01(
    override?.faunaActivity ??
      (field?.totalConsumer !== undefined ? field.totalConsumer : 0.45 + 0.25 * (1 - seedHash)),
  );
  const stress = clamp01(override?.stress ?? field?.damage ?? 0.08);
  const moisture = clamp01(
    override?.moisture ?? (field?.wetnessScale !== undefined ? field.wetnessScale * 0.5 : 0.5),
  );
  const growth = clamp01(
    override?.bloom ??
      (field?.growthScale !== undefined
        ? field.growthScale * 0.65
        : 0.55 + 0.35 * Math.max(0, sSin)),
  );

  // Healthy daytime & golden-hour warmth drives floating bloom pollen; twilight/moisture drives spores.
  const dayWarmth = clamp01(0.18 + 0.62 * safeSky + 0.3 * safeSun);
  const nightShade = 1 - smoothstep01((safeSky - 0.08) / 0.45);
  const stressDamping = 1 - 0.55 * stress;
  const envScale = airScale * altFade;

  out.bloomGain = envScale * baseBiomass * growth * dayWarmth * stressDamping;
  out.sporeGain = envScale * (0.35 * baseBiomass + 0.65 * baseFauna) * (0.45 + 0.55 * safeSky);
  out.mistGain =
    envScale * (0.3 + 0.7 * moisture) * (0.25 * safeSky + 0.85 * nightShade) * stressDamping;
  out.stressMix = stress;
  out.seasonSin = sSin;
  out.seasonCos = sCos;
  out.pulseHz = reducedMotion ? 0 : ECOLOGY_WCAG_MAX_PULSE_HZ;
  out.driftScale = reducedMotion ? 0.15 : 1;
  return out;
}

function wrapUnit(value: number, period: number): number {
  if (!Number.isFinite(value)) return 0;
  let frac = (value / period) % 1;
  if (frac < 0) frac += 1;
  return frac >= 1 || frac === 0 ? 0 : frac;
}

function safeNonNegChannel(v: unknown, fallback: number): number {
  return typeof v === 'number' && Number.isFinite(v) ? Math.max(0, v) : fallback;
}

/** Computes torus-wrapped fractional camera coordinates inside the particle cell box. */
export function computeEcologyCameraWrapInto(
  absS: number,
  u: number,
  h: number,
  out: EcologyCameraWrap,
): EcologyCameraWrap {
  out.sFrac = wrapUnit(absS, ECOLOGY_BOX_XY_M);
  out.uFrac = wrapUnit(u, ECOLOGY_BOX_XY_M);
  out.hFrac = wrapUnit(h, ECOLOGY_BOX_Z_M);
  return out;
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
  out[offset] = valid ? x * inv : fx;
  out[offset + 1] = valid ? y * inv : fy;
  out[offset + 2] = valid ? z * inv : fz;
  out[offset + 3] = Number.isFinite(wValue) ? wValue : 0;
}

/**
 * Wraps `RingPos` onto `[0, circumferenceM)` without float64 `ts0 * TILE_BASE_M` overflow
 * (e.g. `ts0 = 5 * 2 ** 1018`).
 */
export function wrapEcologyAbsS(
  pos: Readonly<RingPos> | null | undefined,
  circumferenceM: number,
): number {
  if (
    !pos ||
    !Number.isFinite(circumferenceM) ||
    !(circumferenceM > 0) ||
    !Number.isFinite(pos.ts0) ||
    !Number.isFinite(pos.s)
  ) {
    return Number.NaN;
  }
  const raw = absS(pos);
  if (Number.isFinite(raw)) {
    const wrapped = floorMod(raw, circumferenceM);
    return wrapped === 0 ? 0 : wrapped;
  }
  const tilesPerCirc = circumferenceM / TILE_BASE_M;
  let tsPart: number;
  if (Number.isFinite(tilesPerCirc) && tilesPerCirc > 0) {
    tsPart = floorMod(pos.ts0, tilesPerCirc) * TILE_BASE_M;
  } else {
    tsPart = floorMod(pos.ts0, circumferenceM) * floorMod(TILE_BASE_M, circumferenceM);
  }
  const wrapped = floorMod(tsPart + floorMod(pos.s, circumferenceM), circumferenceM);
  return wrapped === 0 ? 0 : wrapped;
}

/**
 * Returns the number of alternating `(land + window)` strip pairs for an O'Neill Option B cylinder
 * (`0` on open rings and Option A continuous-land cylinders). Normalizes even `bands: 6`, odd
 * `bands: 3`, and omitted `bands` on trimmed/lowercase `oneill-banded-v1` -> `3` pairs (`3L+3W`).
 */
export function ecologyOneillBandPairCount(
  ring:
    | Partial<Pick<RingSpec, 'ends' | 'bands' | 'generator'>>
    | { readonly ends?: unknown; readonly bands?: unknown; readonly generator?: unknown }
    | null
    | undefined,
): number {
  if (!ring || !isCappedCylinder(ring)) return 0;
  const pairs = windowBandPairCount(ring);
  if (pairs > 0) return pairs;
  const rawGen = 'generator' in ring ? ring.generator : undefined;
  if (typeof rawGen === 'string' && rawGen.trim().toLowerCase() === 'oneill-banded-v1') {
    const rawBands = 'bands' in ring ? ring.bands : undefined;
    if (typeof rawBands !== 'number' || !Number.isFinite(rawBands)) {
      return 3;
    }
  }
  return 0;
}

/**
 * Returns `true` when `pos` lies over an O'Neill Option B (`ends === 'caps'`, `3L+3W`) structural
 * Glass Window Strip where biological canopy pollen, seed drift, and damp spores do not accumulate.
 * Always `false` on open Ringworlds and Option A continuous-land cylinders.
 */
export function isEcologyOnOneillWindow(
  ring:
    | Partial<Pick<RingSpec, 'ends' | 'bands' | 'circumferenceM' | 'generator'>>
    | {
        readonly ends?: unknown;
        readonly bands?: unknown;
        readonly circumferenceM?: number;
        readonly generator?: unknown;
      }
    | null
    | undefined,
  pos: Readonly<RingPos> | null | undefined,
): boolean {
  if (!ring || !pos) return false;
  const pairs = ecologyOneillBandPairCount(ring);
  if (pairs <= 0) return false;
  const circ = ring.circumferenceM;
  if (!(typeof circ === 'number' && Number.isFinite(circ) && circ > 0)) return false;
  const sAbs = wrapEcologyAbsS(pos, circ);
  if (!Number.isFinite(sAbs)) return false;
  const sNorm = floorMod(sAbs / circ, 1);
  const stripRing =
    windowBandPairCount(ring) > 0 ? ring : ({ ends: 'caps', bands: pairs * 2 } as const);
  return isOneillWindowStrip(stripRing, sNorm);
}

/** Packs 8 `vec4<f32>` uniform slots cleanly without heap allocation. */
export function packEcologyUniformsInto(
  out: Float32Array,
  wrap: Readonly<EcologyCameraWrap>,
  yaw: number,
  pitch: number,
  timeS: number,
  seedU32: number,
  blend: Readonly<EcologyVisualBlend>,
  starRgb: readonly [number, number, number],
  sunDirLocal: readonly [number, number, number],
  reducedMotion: boolean,
): Float32Array {
  const safeYaw = Number.isFinite(yaw) ? yaw : 0;
  const safePitch = Number.isFinite(pitch) ? pitch : 0;
  // Freeze uniform time to 0 under reducedMotion so frames are exact 0-byte identical across timeS.
  const safeTime = reducedMotion ? 0 : Number.isFinite(timeS) ? timeS : 0;

  const cy = Math.cos(safeYaw);
  const sy = Math.sin(safeYaw);
  const cp = Math.cos(safePitch);
  const sp = Math.sin(safePitch);

  // Camera local frame matching camera.ts: right x up = +fwd (+s at yaw=0).
  const fx = cp * cy;
  const fy = cp * sy;
  const fz = sp;
  const rx = sy;
  const ry = -cy;
  const rz = 0;
  const ux = fy * rz - fz * ry;
  const uy = fz * rx - fx * rz;
  const uz = fx * ry - fy * rx;

  // vec4[0]: camWrap (sFrac, uFrac, hFrac, timeS)
  out[0] = Number.isFinite(wrap?.sFrac) ? wrap.sFrac : 0;
  out[1] = Number.isFinite(wrap?.uFrac) ? wrap.uFrac : 0;
  out[2] = Number.isFinite(wrap?.hFrac) ? wrap.hFrac : 0;
  out[3] = safeTime;

  // vec4[1]: box (boxXY, boxZ, normalized seed, maxPulseHz)
  out[4] = ECOLOGY_BOX_XY_M;
  out[5] = ECOLOGY_BOX_Z_M;
  const safeSeedU32 = Number.isFinite(seedU32) ? seedU32 >>> 0 : 1;
  out[6] = (safeSeedU32 & 0xffff) / 65535;
  out[7] =
    Number.isFinite(blend?.pulseHz) && blend.pulseHz >= 0
      ? Math.min(blend.pulseHz, ECOLOGY_WCAG_MAX_PULSE_HZ)
      : 0;

  // vec4[2]: camRight + driftScale
  writeNormalizedBasisVec(
    rx,
    ry,
    rz,
    0,
    -1,
    0,
    out,
    8,
    Number.isFinite(blend?.driftScale) ? Math.max(0, blend.driftScale) : 1,
  );

  // vec4[3]: camUp + reducedMotion (0 or 1)
  writeNormalizedBasisVec(ux, uy, uz, 0, 0, 1, out, 12, reducedMotion ? 1 : 0);

  // vec4[4]: camFwd + seasonCos
  writeNormalizedBasisVec(
    fx,
    fy,
    fz,
    1,
    0,
    0,
    out,
    16,
    Number.isFinite(blend?.seasonCos) ? blend.seasonCos : 1,
  );

  // vec4[5]: gains (sporeGain, bloomGain, mistGain, stressMix)
  out[20] = clamp01(blend?.sporeGain);
  out[21] = clamp01(blend?.bloomGain);
  out[22] = clamp01(blend?.mistGain);
  out[23] = clamp01(blend?.stressMix);

  // vec4[6]: starTint RGB + seasonSin
  out[24] = safeNonNegChannel(starRgb?.[0], 1);
  out[25] = safeNonNegChannel(starRgb?.[1], 1);
  out[26] = safeNonNegChannel(starRgb?.[2], 1);
  out[27] = Number.isFinite(blend?.seasonSin) ? blend.seasonSin : 0;

  // vec4[7]: local unit sunDir
  writeNormalizedBasisVec(
    sunDirLocal?.[0] ?? 0,
    sunDirLocal?.[1] ?? 0,
    sunDirLocal?.[2] ?? 1,
    0,
    0,
    1,
    out,
    28,
    0,
  );

  return out;
}
