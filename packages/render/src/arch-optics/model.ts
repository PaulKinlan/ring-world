// Pure CPU math, uniform packing, and test mirrors for `ArchOpticsPass` (`?flags=arch-optics`).
// Enhances the overhead Ringworld Arch with sub-solar ocean specular glint bands, twilight
// terminator / shadow-square edge warmth, and planetary-scale weather & cloud swirl bands.
// Zero DOM dependencies, zero allocations in hot paths.
import { LIGHT_BLOCK_FLOATS, type RingSpec, type Seed } from '@arcward/core';
import { lightUniforms } from '@arcward/light';
import { isCappedCylinder } from '../sky/oneill.ts';

/** Feature flag gating this pass (`?flags=arch-optics`). */
export const ARCH_OPTICS_FLAG = 'arch-optics';

/** Runs right after `SkyPass`/`HifiSkyPass` (260) and before `SkyDelightersPass` (265). */
export const ARCH_OPTICS_PASS_ORDER = 262;

/** Hue-preserving HDR radiance ceiling for arch glint, terminator warmth, and cloud bands. */
export const ARCH_OPTICS_HDR_CAP = 2.4;

/** Number of `vec4<f32>` slots in `ArchOpticsUniforms` (5 header + 4 light = 9 * 16 = 144 bytes). */
export const ARCH_OPTICS_UNIFORM_VEC4S = 9;
export const ARCH_OPTICS_UNIFORM_FLOATS = ARCH_OPTICS_UNIFORM_VEC4S * 4;
export const ARCH_OPTICS_UNIFORM_BYTES = ARCH_OPTICS_UNIFORM_FLOATS * 4;

const TWO_PI = Math.PI * 2;

export interface ArchOpticsDebugOverride {
  /** Override sub-solar ocean glint gain (default 1). */
  readonly glintGain?: number;
  /** Override twilight terminator warmth gain (default 1). */
  readonly terminatorGain?: number;
  /** Override planetary cloud swirl band gain (default 1). */
  readonly cloudGain?: number;
  /** Override effective ocean fraction in `[0, 1]`. */
  readonly oceanFraction?: number;
  /** Override effective atmosphere density in `[0, 2]`. */
  readonly atmoDensity?: number;
}

function clamp(x: number, lo: number, hi: number): number {
  if (!Number.isFinite(x)) return lo;
  return Math.min(hi, Math.max(lo, x));
}

function smoothstep(edge0: number, edge1: number, x: number): number {
  if (!Number.isFinite(x) || edge1 <= edge0) return 0;
  const t = clamp((x - edge0) / (edge1 - edge0), 0, 1);
  return t * t * (3 - 2 * t);
}

/** Deterministically maps a ring `Seed` into a stable phase angle in `[0, 2*pi)`. */
export function archSeedPhaseRad(seed: Seed | number | undefined): number {
  let u32 = 0;
  if (typeof seed === 'bigint') {
    u32 = Number((seed ^ (seed >> 32n)) & 0xffffffffn) >>> 0;
  } else if (typeof seed === 'number' && Number.isFinite(seed)) {
    u32 = seed >>> 0;
  }
  let h = u32 | 0;
  h = Math.imul(h ^ (h >>> 16), 0x85ebca6b);
  h = Math.imul(h ^ (h >>> 13), 0xc2b2ae35);
  return (((h ^ (h >>> 16)) >>> 0) / 4294967296) * TWO_PI;
}

/**
 * Returns `true` when `ArchOpticsPass` must fast-skip with zero GPU draws:
 * - Closed O'Neill cylinders (`ends === 'caps'`) have no open Ringworld overhead arch.
 * - Invalid ring dimensions or zero contributing channels (`ocean <= 0.005 || glintGain <= 0.001`
 *   AND (`atmo <= 0.05 || (terminatorGain <= 0.001 && cloudGain <= 0.001)`)).
 */
export function shouldSkipArchOptics(
  ring: RingSpec | null | undefined,
  override?: ArchOpticsDebugOverride | null,
): boolean {
  if (!ring || typeof ring !== 'object') return true;
  if (isCappedCylinder(ring)) return true;
  if (
    !(ring.radiusM > 0) ||
    !Number.isFinite(ring.radiusM) ||
    !(ring.widthM > 0) ||
    !Number.isFinite(ring.widthM) ||
    !(ring.circumferenceM > 0) ||
    !Number.isFinite(ring.circumferenceM)
  ) {
    return true;
  }
  const ocean =
    override?.oceanFraction !== undefined && Number.isFinite(override.oceanFraction)
      ? clamp(override.oceanFraction, 0, 1)
      : clamp(ring.oceanFraction, 0, 1);
  const atmo =
    override?.atmoDensity !== undefined && Number.isFinite(override.atmoDensity)
      ? clamp(override.atmoDensity, 0, 2)
      : clamp(ring.atmosphere?.density ?? 0, 0, 2);
  const glintGain =
    override?.glintGain !== undefined && Number.isFinite(override.glintGain)
      ? clamp(override.glintGain, 0, 4)
      : 1;
  const termGain =
    override?.terminatorGain !== undefined && Number.isFinite(override.terminatorGain)
      ? clamp(override.terminatorGain, 0, 4)
      : 1;
  const cloudGain =
    override?.cloudGain !== undefined && Number.isFinite(override.cloudGain)
      ? clamp(override.cloudGain, 0, 4)
      : 1;
  // Matches `arch-optics.wgsl` thresholds: glint needs `ocean > 0.005 && glintGain > 0.001`,
  // while terminator & planetary clouds gate on `atmoFactor = smoothstep(0.05, 0.65, atmo) > 0`.
  const hasGlint = glintGain > 0.001 && ocean > 0.005;
  const hasAtmoEffects = atmo > 0.05 && (termGain > 0.001 || cloudGain > 0.001);
  return !hasGlint && !hasAtmoEffects;
}

/**
 * Mirrors `termBand` in `arch-optics.wgsl`: combines the geometric disc penumbra (`sunVisible`)
 * with the wider atmospheric twilight scattering belt (`skyLight`) so shadow-square and orbital
 * terminator edges glow warmly while staying strictly `0` in deep night and full noon.
 */
export function archTerminatorWarmth(sunVisible: number, skyLight = sunVisible): number {
  const vis = clamp(sunVisible, 0, 1);
  const sky = clamp(skyLight, 0, 1);
  const termSun = smoothstep(0.015, 0.22, vis) * (1 - smoothstep(0.32, 0.88, vis));
  const termSky = smoothstep(0.035, 0.24, sky) * (1 - smoothstep(0.38, 0.94, sky));
  return Math.max(termSun, termSky * 0.85);
}

/**
 * Mirrors the algebraic dual-lobe sub-solar ocean specular glint calculation in `arch-optics.wgsl`.
 */
export function archOceanGlint(
  ndh: number,
  ndv: number,
  waterMask: number,
  sunVisible: number,
  sunLocalZ: number,
): number {
  const wm = clamp(waterMask, 0, 1);
  const sv = clamp(sunVisible, 0, 1);
  const sz = clamp(sunLocalZ, 0, 1);
  if (wm <= 0.001 || sv <= 0.001 || sz <= 0.001) return 0;
  const h = clamp(ndh, 0, 1);
  const v = clamp(ndv, 0, 1);
  const omv = 1 - v;
  const omv2 = omv * omv;
  const fresnel = 0.02 + 0.98 * (omv2 * omv2 * omv);
  const h2 = h * h;
  const h4 = h2 * h2;
  const h8 = h4 * h4;
  const h16 = h8 * h8;
  const h64 = h16 * h16 * h16 * h16;
  return wm * sv * sz * (0.08 + 0.92 * fresnel) * (h64 * h8 * 1.45 + h8 * h2 * 0.22);
}

/**
 * Packs `ArchOpticsUniforms` (36 floats / 144 bytes) into `out` without allocating.
 * Expects `skyCam` to be the 16-float output of `writeSkyCameraUniforms(...)`.
 */
export function packArchOpticsUniforms(
  ring: RingSpec,
  skyCam: Float32Array,
  timeS: number,
  reducedMotion: boolean,
  override: ArchOpticsDebugOverride | null,
  out: Float32Array,
  lightView?: Float32Array,
): boolean {
  for (let i = 0; i < 7; i++) {
    if (!Number.isFinite(skyCam[i])) return false;
  }
  const ocean =
    override?.oceanFraction !== undefined && Number.isFinite(override.oceanFraction)
      ? clamp(override.oceanFraction, 0, 1)
      : clamp(ring.oceanFraction, 0, 1);
  const atmo =
    override?.atmoDensity !== undefined && Number.isFinite(override.atmoDensity)
      ? clamp(override.atmoDensity, 0, 2)
      : clamp(ring.atmosphere?.density ?? 0, 0, 2);
  const haze = clamp(ring.atmosphere?.haze ?? 0.3, 0, 2);
  const tint = ring.atmosphere?.tintRGB;
  const tr = tint && Number.isFinite(tint[0]) ? clamp(tint[0], 0, 2) : 0.5;
  const tg = tint && Number.isFinite(tint[1]) ? clamp(tint[1], 0, 2) : 0.7;
  const tb = tint && Number.isFinite(tint[2]) ? clamp(tint[2], 0, 2) : 1.0;

  const safeTime = Number.isFinite(timeS) ? timeS : 0;
  // Freeze planetary cloud/swell drift cleanly under reducedMotion (`0` px change across timeS).
  const driftS = reducedMotion ? 0 : safeTime % 86_400;

  const glintGain =
    override?.glintGain !== undefined && Number.isFinite(override.glintGain)
      ? clamp(override.glintGain, 0, 4)
      : 1;
  const termGain =
    override?.terminatorGain !== undefined && Number.isFinite(override.terminatorGain)
      ? clamp(override.terminatorGain, 0, 4)
      : 1;
  const cloudGain =
    override?.cloudGain !== undefined && Number.isFinite(override.cloudGain)
      ? clamp(override.cloudGain, 0, 4)
      : 1;

  // vec4 0: cam (camSNorm, eh, rc, cCyl)
  out[0] = skyCam[0] ?? 0;
  out[1] = skyCam[1] ?? 0;
  out[2] = skyCam[2] ?? 1;
  out[3] = skyCam[3] ?? 0;
  // vec4 1: band (halfWOverR, rOverHalfW, u0Norm, oceanFraction)
  out[4] = skyCam[4] ?? 0;
  out[5] = skyCam[5] ?? 0;
  out[6] = skyCam[6] ?? 0;
  out[7] = ocean;
  // vec4 2: atmo (atmoDensity, haze, seedPhaseRad, timeDriftS)
  out[8] = atmo;
  out[9] = haze;
  out[10] = archSeedPhaseRad(ring.seed);
  out[11] = driftS;
  // vec4 3: tint (atmoTintR, atmoTintG, atmoTintB, reducedMotionFlag)
  out[12] = tr;
  out[13] = tg;
  out[14] = tb;
  out[15] = reducedMotion ? 1 : 0;
  // vec4 4: gains (glintGain, terminatorGain, cloudGain, hdrCap)
  out[16] = glintGain;
  out[17] = termGain;
  out[18] = cloudGain;
  out[19] = ARCH_OPTICS_HDR_CAP;
  // vec4 5..8: live @arcward/light uniform block (self-contained even without Renderer light hook)
  lightUniforms(ring, safeTime, lightView ?? out.subarray(20, 20 + LIGHT_BLOCK_FLOATS));
  return true;
}
