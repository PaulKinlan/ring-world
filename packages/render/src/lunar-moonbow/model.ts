// Pure CPU physics & uniform packing for `?flags=lunar-moonbow` (order 388).
// Zero GPU API dependencies; zero per-frame heap allocations.
import { floorMod, type RingSpec, TILE_BASE_M } from '@arcward/core';
import { createLightSample } from '@arcward/light';
import { NEAR_M } from '../frame/camera.ts';
import { clampSkyBasinHeightM } from '../sky/geometry.ts';
import { frameLightAtInto } from '../sky/light-compat.ts';
import { isCappedCylinder, windowBandPairCount } from '../sky/oneill.ts';
import {
  LUNAR_MOONBOW_MAX_HDR_CAP,
  LUNAR_MOONBOW_MAX_MIST_ALT_M,
  LUNAR_MOONBOW_MAX_SUN_ELEV_RAD,
  LUNAR_MOONBOW_MIN_AIR_DENSITY,
  LUNAR_MOONBOW_MIN_FOREGROUND_DIST_M,
  LUNAR_MOONBOW_MIN_HUMIDITY,
  LUNAR_MOONBOW_OUTER_ANGLE_RAD,
  LUNAR_MOONBOW_UNIFORM_FLOATS,
  type LunarMoonbowDebugOverride,
  type LunarMoonbowHabitatMode,
  type LunarMoonbowPackResult,
  type LunarMoonbowViewInput,
} from './types.ts';

const TWO_PI = 2 * Math.PI;
const PRIMARY_CENTER_DEG = 41.55;
const SECONDARY_CENTER_DEG = 51.45;
const OUTER_COS_MIN = Math.cos(LUNAR_MOONBOW_OUTER_ANGLE_RAD);
const INNER_COS_MAX = Math.cos((25.2 * Math.PI) / 180);

// Arid / dry world generators where clear night air lacks coastal or cascade mist
// unless an explicit humidity override is provided.
const DRY_CLEAR_GENERATORS = new Set<string>([
  'desert-dunes-v1',
  'salt-flats-v1',
  'mesa-buttes-v1',
  'volcanic-caldera-v1',
]);

// Especially humid coastal / cascade / alpine-fjord / cloud-forest / wetland generators.
const MIST_RICH_GENERATORS = new Set<string>([
  'alpine-fjord-v1',
  'braided-delta-v1',
  'coral-atoll-v1',
  'cloud-forest-v1',
  'karst-towers-v1',
  'basalt-columns-v1',
  'terraced-garden-v1',
  'glacial-icecap-v1',
  'oneill-banded-v1',
]);

export interface LunarMoonbowScratch {
  readonly light: ReturnType<typeof createLightSample>;
  readonly result: LunarMoonbowPackResult;
}

export function createLunarMoonbowScratch(): LunarMoonbowScratch {
  return {
    light: createLightSample(),
    result: {
      active: false,
      reason: 'uninitialized',
      habitatMode: 'open-ring',
      bandPairs: 0,
      strength: 0,
      humidity: 0,
      sunElevRad: 0,
      dotAntiLight: 0,
    },
  };
}

function clamp(v: number, lo: number, hi: number): number {
  if (!Number.isFinite(v)) return lo;
  if (v <= lo) return lo;
  if (v >= hi) return hi;
  return v === 0 ? 0 : v;
}

function smoothstep(edge0: number, edge1: number, x: number): number {
  if (edge1 <= edge0) return x >= edge1 ? 1 : 0;
  const t = clamp((x - edge0) / (edge1 - edge0), 0, 1);
  return t * t * (3 - 2 * t);
}

function isWreckedRing(ring: Readonly<RingSpec>): boolean {
  const rec = ring as Readonly<RingSpec> & {
    readonly condition?: unknown;
    readonly wrecked?: unknown;
  };
  return rec.condition === 'wrecked' || rec.wrecked === true;
}

function hashSeedPhase(seed: bigint | number | undefined): number {
  if (typeof seed === 'bigint') {
    const low = Number(seed & 0xffffn);
    return (low / 65536) * TWO_PI;
  }
  if (typeof seed === 'number' && Number.isFinite(seed)) {
    return floorMod(Math.abs(seed) * 0.61803398875, 1) * TWO_PI;
  }
  return 0;
}

/**
 * Overflow-safe wrapped circumferential camera coordinate `s` on `[0, circumferenceM)`.
 * Avoids `ts0 * TILE_BASE_M` float overflow even at extreme `ts0 = 1e305`.
 */
export function wrapLunarMoonbowAbsS(
  pos: { readonly ts0: number; readonly s: number },
  circumferenceM: number,
): number {
  if (!Number.isFinite(circumferenceM) || circumferenceM <= 0) return 0;
  const ts0 = Number.isFinite(pos.ts0) ? pos.ts0 : 0;
  const s = Number.isFinite(pos.s) ? pos.s : 0;
  const tsMod = floorMod(ts0, circumferenceM);
  const tileMod = floorMod(TILE_BASE_M, circumferenceM);
  const base = floorMod(tsMod * tileMod, circumferenceM);
  const sMod = floorMod(s, circumferenceM);
  const wrapped = floorMod(base + sMod, circumferenceM);
  return wrapped === 0 ? 0 : wrapped;
}

/**
 * Resolves the normalized generator ID string from a RingSpec, if declared.
 */
export function resolveRingGeneratorId(ring: Readonly<RingSpec>): string {
  const rec = ring as unknown as {
    readonly generator?: unknown;
    readonly terrain?: { readonly generator?: unknown };
  };
  if (typeof rec.generator === 'string' && rec.generator.trim().length > 0) {
    return rec.generator.trim().toLowerCase();
  }
  if (typeof rec.terrain?.generator === 'string' && rec.terrain.generator.trim().length > 0) {
    return rec.terrain.generator.trim().toLowerCase();
  }
  return 'ring-v1';
}

/**
 * Normalizes O'Neill Option B land/window strip pair count across explicit `bands`
 * (even `6 -> 3`, odd `3 -> 3`, capped `<= 12`) and defaulted `'oneill-banded-v1'` (`-> 3`).
 */
export function lunarMoonbowOneillBandPairCount(ring: Readonly<RingSpec>): number {
  if (!isCappedCylinder(ring)) return 0;
  const base = windowBandPairCount(ring);
  if (Number.isFinite(base) && base > 0) {
    return Math.min(12, Math.floor(base));
  }
  const bands = ring.bands;
  if (typeof bands === 'number' && Number.isFinite(bands) && bands >= 2) {
    const pairs = bands >= 4 && bands % 2 === 0 ? bands / 2 : bands;
    return Math.min(12, Math.max(1, Math.floor(pairs)));
  }
  if (bands === undefined && resolveRingGeneratorId(ring) === 'oneill-banded-v1') {
    return 3;
  }
  return 0;
}

/**
 * Classifies habitat compatibility:
 * - Open rings (`ends !== 'caps'`) -> `'open-ring'` (`bandPairs = 0`)
 * - Closed O'Neill Option B cylinders (`ends === 'caps'` with `bandPairs >= 1`,
 *   normalizing even `6`, odd `3`, and defaulted `'oneill-banded-v1'`) -> `'oneill-option-b'`
 * - Closed O'Neill Option A opaque cylinders (`ends === 'caps'`, `bandPairs === 0`) -> `null`
 *   (strict `0`-draw `'option-a'` skip because opaque caps/hull admit no external archlight).
 */
export function resolveMoonbowHabitat(
  ring: Readonly<RingSpec>,
): { readonly mode: LunarMoonbowHabitatMode; readonly bandPairs: number } | null {
  if (!isCappedCylinder(ring)) {
    return { mode: 'open-ring', bandPairs: 0 };
  }
  const bandPairs = lunarMoonbowOneillBandPairCount(ring);
  if (bandPairs <= 0) {
    return null;
  }
  return { mode: 'oneill-option-b', bandPairs };
}

/**
 * Estimates nocturnal mist / cascade / coastal humidity in `[0, 1]` with zero allocations.
 * Arid generators (`desert-dunes-v1`, `salt-flats-v1`, `mesa-buttes-v1`, `volcanic-caldera-v1`)
 * and dry high-altitude air (`h > 2400 m`) return `< 0.12` so clear nights skip with 0 GPU work.
 */
export function estimateNocturnalHumidity(
  ring: Readonly<RingSpec>,
  sNorm: number,
  uNorm: number,
  altitudeM: number,
  overrideHumidity?: number,
): number {
  if (overrideHumidity !== undefined && Number.isFinite(overrideHumidity)) {
    return clamp(overrideHumidity, 0, 1);
  }
  const genId = resolveRingGeneratorId(ring);
  if (DRY_CLEAR_GENERATORS.has(genId)) {
    return 0.04;
  }
  if (!Number.isFinite(altitudeM) || altitudeM > LUNAR_MOONBOW_MAX_MIST_ALT_M) {
    return 0.03;
  }

  const airDensity = clamp(ring.atmosphere?.density ?? 0, 0, 2);
  const densityFactor = smoothstep(LUNAR_MOONBOW_MIN_AIR_DENSITY, 0.45, airDensity);
  const altFade = 1 - smoothstep(1150, LUNAR_MOONBOW_MAX_MIST_ALT_M, Math.max(0, altitudeM));

  // Smooth wrap-safe regional mist wave around the ring (strictly continuous across s = 0 / C).
  const phase = hashSeedPhase(ring.seed);
  const macroMist =
    0.5 + 0.25 * Math.sin(sNorm * TWO_PI * 2 + phase) + 0.25 * Math.cos(uNorm * 2.4 - phase * 0.5);

  const base = MIST_RICH_GENERATORS.has(genId) ? 0.72 : 0.56;
  return clamp((base + 0.24 * macroMist) * densityFactor * altFade, 0, 1);
}

/**
 * Computes silvery-pearlescent archlight tint RGB from the host star / ambient light colour.
 * Preserves scotopic silver-ivory dominance with subtle star-temperature hue whisper.
 */
export function resolveArchlightTint(
  ring: Readonly<RingSpec>,
  overrideTint: readonly [number, number, number] | undefined,
  outRgb: [number, number, number],
): void {
  if (
    overrideTint &&
    Number.isFinite(overrideTint[0]) &&
    Number.isFinite(overrideTint[1]) &&
    Number.isFinite(overrideTint[2])
  ) {
    outRgb[0] = clamp(overrideTint[0], 0.1, 1.5);
    outRgb[1] = clamp(overrideTint[1], 0.1, 1.5);
    outRgb[2] = clamp(overrideTint[2], 0.1, 1.5);
    return;
  }
  // Cool silvery-pearl archlight tint softly nudged by host star kelvin when available.
  const kelvinRaw = (ring.star as { readonly temperatureK?: unknown } | undefined)?.temperatureK;
  const kelvin = typeof kelvinRaw === 'number' && Number.isFinite(kelvinRaw) ? kelvinRaw : 5778;
  const warmth = clamp((5800 - kelvin) / 3200, -0.35, 0.35);
  outRgb[0] = clamp(0.88 + warmth * 0.12, 0.72, 1.0);
  outRgb[1] = clamp(0.92 + warmth * 0.03, 0.8, 1.0);
  outRgb[2] = clamp(1.0 - warmth * 0.1, 0.82, 1.05);
}

/**
 * Packs all CPU-side archlight moonbow physics, O'Neill Option B cylinder geometry,
 * and frustum fast-skip tests into `outUniforms` with zero heap allocations.
 */
export function packLunarMoonbowInto(
  ring: Readonly<RingSpec>,
  view: LunarMoonbowViewInput,
  timeS: number,
  viewportW: number,
  viewportH: number,
  activeFlag: boolean,
  reducedMotion: boolean,
  override: LunarMoonbowDebugOverride | null,
  scratch: LunarMoonbowScratch,
  outUniforms: Float32Array,
  cylinderSources: boolean,
): LunarMoonbowPackResult {
  const res = scratch.result;
  res.active = false;
  res.strength = 0;
  res.humidity = 0;
  res.sunElevRad = 0;
  res.dotAntiLight = 0;
  res.habitatMode = 'open-ring';
  res.bandPairs = 0;

  if (!activeFlag) {
    res.reason = 'disabled';
    return res;
  }
  if (outUniforms.length < LUNAR_MOONBOW_UNIFORM_FLOATS) {
    res.reason = 'uninitialized';
    return res;
  }
  if (
    !(viewportW >= 1 && viewportH >= 1 && Number.isFinite(viewportW) && Number.isFinite(viewportH))
  ) {
    res.reason = 'zero-viewport';
    return res;
  }
  if (
    !ring ||
    !(ring.radiusM > 0) ||
    !(ring.widthM > 0) ||
    !Number.isFinite(ring.radiusM) ||
    !Number.isFinite(ring.widthM) ||
    !Number.isFinite(view.ts0) ||
    !Number.isFinite(view.s) ||
    !Number.isFinite(view.u) ||
    !Number.isFinite(view.h) ||
    !Number.isFinite(view.yaw) ||
    !Number.isFinite(view.pitch) ||
    !Number.isFinite(view.fovRad) ||
    !(view.fovRad > 0.01 && view.fovRad < Math.PI - 0.01)
  ) {
    res.reason = 'invalid-view';
    return res;
  }
  if (isWreckedRing(ring)) {
    res.reason = 'wrecked';
    return res;
  }

  const airDensity = ring.atmosphere?.density ?? 0;
  if (!Number.isFinite(airDensity) || airDensity <= LUNAR_MOONBOW_MIN_AIR_DENSITY) {
    res.reason = 'vacuum';
    return res;
  }

  const capped = isCappedCylinder(ring);
  const bandPairs = capped ? lunarMoonbowOneillBandPairCount(ring) : 0;
  if (capped && bandPairs <= 0) {
    res.reason = 'option-a';
    return res;
  }
  res.habitatMode = capped ? 'oneill-option-b' : 'open-ring';
  res.bandPairs = bandPairs;

  const camS = wrapLunarMoonbowAbsS(view, ring.circumferenceM);

  // Evaluate local sun elevation & nocturnal archlight orientation.
  const safeTime = Number.isFinite(timeS) ? timeS : 0;
  const lightTimeS = reducedMotion ? 0 : safeTime;
  let sunX = 0;
  let sunY = 0;
  let sunZ = -0.35;
  let sunElevRad = -0.35;
  if (
    override?.sunDir &&
    Number.isFinite(override.sunDir[0]) &&
    Number.isFinite(override.sunDir[1]) &&
    Number.isFinite(override.sunDir[2])
  ) {
    const len = Math.hypot(override.sunDir[0], override.sunDir[1], override.sunDir[2]);
    if (len > 1e-6) {
      sunX = override.sunDir[0] / len;
      sunY = override.sunDir[1] / len;
      sunZ = override.sunDir[2] / len;
      sunElevRad = Math.asin(clamp(sunZ, -1, 1));
    }
  } else {
    frameLightAtInto(ring, camS, view.u, lightTimeS, scratch.light, cylinderSources);
    const dir = scratch.light.sunDirLocal;
    sunX = dir[0];
    sunY = dir[1];
    sunZ = dir[2];
    sunElevRad = Math.asin(clamp(sunZ, -1, 1));
  }
  if (override?.sunElevRad !== undefined && Number.isFinite(override.sunElevRad)) {
    sunElevRad = clamp(override.sunElevRad, -Math.PI * 0.5, Math.PI * 0.5);
  }
  res.sunElevRad = sunElevRad;

  // Strict daylight skip: moonbow only illuminates when the sun is below the horizon (<-0.02 rad).
  if (sunElevRad >= LUNAR_MOONBOW_MAX_SUN_ELEV_RAD) {
    res.reason = 'daylight';
    return res;
  }

  const camSNorm =
    Number.isFinite(ring.circumferenceM) && ring.circumferenceM > 0
      ? camS / ring.circumferenceM
      : 0;
  const halfW = 0.5 * ring.widthM;
  const u0Norm = clamp(view.u / halfW, -1.5, 1.5);
  const humidity = estimateNocturnalHumidity(ring, camSNorm, u0Norm, view.h, override?.humidity);
  res.humidity = humidity;

  if (humidity < LUNAR_MOONBOW_MIN_HUMIDITY) {
    res.reason = 'dry-clear';
    return res;
  }

  // Derive nocturnal archlight source direction (lightDir) and anti-light centre (-lightDir).
  // During local night on an open ring, the opposite sunlit arch stands brightly above the horizon
  // along the ring's spinward meridian opposite the shadowed sun azimuth, illuminating misty valleys
  // at ~18..34 deg elevation so the 42-deg moonbow rises majestically 8..24 deg above the horizon.
  let lx = 0;
  let ly = 0;
  let lz = 0;
  if (
    override?.archLightDir &&
    Number.isFinite(override.archLightDir[0]) &&
    Number.isFinite(override.archLightDir[1]) &&
    Number.isFinite(override.archLightDir[2])
  ) {
    const len = Math.hypot(
      override.archLightDir[0],
      override.archLightDir[1],
      override.archLightDir[2],
    );
    if (len > 1e-6) {
      lx = override.archLightDir[0] / len;
      ly = override.archLightDir[1] / len;
      lz = override.archLightDir[2] / len;
    }
  }
  if (lx === 0 && ly === 0 && lz === 0) {
    // Opposite horizontal bearing from the depressed sun, elevated along the bright sunlit arch limb.
    const hLen = Math.hypot(sunX, sunY);
    const hx = hLen > 1e-4 ? -sunX / hLen : 1;
    const hy = hLen > 1e-4 ? -sunY / hLen : 0;
    const archElevRad = clamp(0.32 + 0.24 * Math.min(1, -sunElevRad / 0.8), 0.26, 0.56);
    const ce = Math.cos(archElevRad);
    const se = Math.sin(archElevRad);
    lx = hx * ce;
    ly = hy * ce;
    lz = se;
  }
  const antiX = -lx;
  const antiY = -ly;
  const antiZ = -lz;

  // Exact left-handed Arcward camera basis matching packages/render/src/frame/camera.ts.
  const cy = Math.cos(view.yaw);
  const sy = Math.sin(view.yaw);
  const cp = Math.cos(view.pitch);
  const sp = Math.sin(view.pitch);
  const fx = cp * cy;
  const fy = cp * sy;
  const fz = sp;
  const rx = -sy;
  const ry = cy;
  const rz = 0;
  const ux = -sp * cy;
  const uy = -sp * sy;
  const uz = cp;

  const tanHalfY = Math.tan(view.fovRad * 0.5);
  const aspect = viewportW / viewportH;
  const tanHalfX = tanHalfY * aspect;
  const halfDiagFov = Math.atan(Math.hypot(tanHalfX, tanHalfY));

  // Frustum fast-skip: if no ray in the camera frustum can enter the 55.8-deg moonbow cone,
  // skip with 0 GPU writes & 0 draw calls.
  const dotAnti = fx * antiX + fy * antiY + fz * antiZ;
  res.dotAntiLight = dotAnti;
  const maxConeAngle = LUNAR_MOONBOW_OUTER_ANGLE_RAD + halfDiagFov + 0.04;
  if (maxConeAngle < Math.PI && dotAnti < Math.cos(maxConeAngle)) {
    res.reason = 'away';
    return res;
  }

  // Nocturnal visibility ramps smoothly as twilight deepens (-0.02 -> -0.14 rad).
  const nightRamp = smoothstep(-LUNAR_MOONBOW_MAX_SUN_ELEV_RAD, 0.14, -sunElevRad);
  const airRamp = smoothstep(LUNAR_MOONBOW_MIN_AIR_DENSITY, 0.5, airDensity);
  const humidRamp = smoothstep(LUNAR_MOONBOW_MIN_HUMIDITY, 0.72, humidity);
  // Option B cylinder interior archlight passes through 3x 60-deg glass window strips (~0.88 factor).
  const habitatGain = res.habitatMode === 'oneill-option-b' ? 0.88 : 1.0;

  const rawStrength =
    override?.strength !== undefined && Number.isFinite(override.strength)
      ? clamp(override.strength, 0, 1)
      : clamp(nightRamp * airRamp * humidRamp * habitatGain, 0, 1);

  if (rawStrength <= 1e-4) {
    res.reason = 'dry-clear';
    return res;
  }

  // Dimensionless cylinder geometry matching sky/geometry.ts for Option B barrel/end-cap masking.
  const clampedH = clampSkyBasinHeightM(ring, view.u, view.h);
  const eh = clampedH / ring.radiusM;
  const rc = 1 - eh;
  const cCyl = eh * (2 - eh);
  const halfWOverR = halfW / ring.radiusM;
  const rOverHalfW = halfWOverR > 1e-9 ? 1 / halfWOverR : 0;

  // Archlight tint (zero-allocation inline calculation).
  let tintR = 0.88;
  let tintG = 0.92;
  let tintB = 1.0;
  if (
    override?.archTint &&
    Number.isFinite(override.archTint[0]) &&
    Number.isFinite(override.archTint[1]) &&
    Number.isFinite(override.archTint[2])
  ) {
    tintR = clamp(override.archTint[0], 0.1, 1.5);
    tintG = clamp(override.archTint[1], 0.1, 1.5);
    tintB = clamp(override.archTint[2], 0.1, 1.5);
  } else {
    const kelvinRaw = (ring.star as { readonly temperatureK?: unknown } | undefined)?.temperatureK;
    const kelvin = typeof kelvinRaw === 'number' && Number.isFinite(kelvinRaw) ? kelvinRaw : 5778;
    const warmth = clamp((5800 - kelvin) / 3200, -0.35, 0.35);
    tintR = clamp(0.88 + warmth * 0.12, 0.72, 1.0);
    tintG = clamp(0.92 + warmth * 0.03, 0.8, 1.0);
    tintB = clamp(1.0 - warmth * 0.1, 0.82, 1.05);
  }

  // Exact 0-byte reducedMotion freeze: both animTimeS and motionScale are strictly 0.
  const animTimeS = reducedMotion ? 0 : floorMod(safeTime, 3600);
  const motionScale = reducedMotion ? 0 : 1;
  const seedPhase = hashSeedPhase(ring.seed);

  // vec4 0: camFwd + tanHalfY
  outUniforms[0] = fx;
  outUniforms[1] = fy;
  outUniforms[2] = fz;
  outUniforms[3] = tanHalfY;
  // vec4 1: camRight + tanHalfX
  outUniforms[4] = rx;
  outUniforms[5] = ry;
  outUniforms[6] = rz;
  outUniforms[7] = tanHalfX;
  // vec4 2: camUp + nearM
  outUniforms[8] = ux;
  outUniforms[9] = uy;
  outUniforms[10] = uz;
  outUniforms[11] = NEAR_M;
  // vec4 3: antiLight + strength
  outUniforms[12] = antiX;
  outUniforms[13] = antiY;
  outUniforms[14] = antiZ;
  outUniforms[15] = rawStrength;
  // vec4 4: archTint + maxHdr
  outUniforms[16] = tintR;
  outUniforms[17] = tintG;
  outUniforms[18] = tintB;
  outUniforms[19] = LUNAR_MOONBOW_MAX_HDR_CAP;
  // vec4 5: params0 (animTimeS, seedPhase, minDistM, humidity)
  outUniforms[20] = animTimeS;
  outUniforms[21] = seedPhase;
  outUniforms[22] = LUNAR_MOONBOW_MIN_FOREGROUND_DIST_M;
  outUniforms[23] = humidity;
  // vec4 6: cyl0 (rc, cCyl, u0Norm, halfWOverR)
  outUniforms[24] = rc;
  outUniforms[25] = cCyl;
  outUniforms[26] = u0Norm;
  outUniforms[27] = halfWOverR;
  // vec4 7: cyl1 (rOverHalfW, camSNorm, bandPairs, motionScale)
  outUniforms[28] = rOverHalfW;
  outUniforms[29] = camSNorm;
  outUniforms[30] = res.bandPairs;
  outUniforms[31] = motionScale;
  // vec4 8: archDeg (primaryDeg, secondaryDeg, outerCosMin, innerCosMax)
  outUniforms[32] = PRIMARY_CENTER_DEG;
  outUniforms[33] = SECONDARY_CENTER_DEG;
  outUniforms[34] = OUTER_COS_MIN;
  outUniforms[35] = INNER_COS_MAX;

  res.active = true;
  res.reason = 'active';
  res.strength = rawStrength;
  return res;
}
