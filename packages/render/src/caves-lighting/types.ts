// Pure CPU packing, coordinate wrapping, and light evaluation for `render-caves-lighting`
// (?flags=caves-lighting, docs/tasks/render-caves-lighting.md, docs/design/16-caves-and-underground.md).
import { PASS_ORDER } from '@arcward/core';

/** Feature flag gating cave interior skylight shafts, bounce, and torch/suit-lamp lighting. */
export const CAVES_LIGHTING_FLAG = 'caves-lighting';

/** Runs right after `underground-caves` (322), before `craft` (330) and `resolve` (800). */
export const CAVES_LIGHTING_PASS_ORDER = PASS_ORDER.clouds + 14;

/** Maximum skylight/starwell shafts evaluated per frame in the GPU shader. */
export const MAX_CAVE_SHAFTS = 8;

/** Maximum dynamic torch / suit-lamp point lights evaluated per frame. */
export const MAX_CAVE_POINT_LIGHTS = 4;

/** Maximum subtle ember flicker frequency (Hz) strictly within WCAG 2.2 SC 2.3.1 limits. */
export const MAX_CAVE_PULSE_HZ = 0.35;

/** Fixed uniform buffer size in 32-bit floats (`108 * 4 = 432 bytes`, 16-byte aligned). */
export const CAVES_LIGHTING_UNIFORM_FLOATS = 108;
export const CAVES_LIGHTING_UNIFORM_BYTES = CAVES_LIGHTING_UNIFORM_FLOATS * 4;

export type CaveShaftKind = 'sinkhole' | 'mouth' | 'starwell';

/** Structural entrance/shaft descriptor compatible with `worldgen-caves` (`CaveEntrance`). */
export interface CaveShaftInput {
  readonly kind: CaveShaftKind;
  readonly absS: number;
  readonly u: number;
  readonly surfaceH: number;
  readonly floorH: number;
  readonly radiusM: number;
  /** Optional relative skylight intensity multiplier (default `1`). */
  readonly intensity?: number;
}

/** Dynamic cave point light (torch, flare, beacon, or placed crystal lamp) in world coordinates. */
export interface CavePointLightInput {
  readonly absS: number;
  readonly u: number;
  readonly h: number;
  readonly radiusM: number;
  readonly colorRgb: readonly [number, number, number];
  readonly intensity: number;
  /** Optional WCAG-clamped ember pulse phase offset (radians). */
  readonly phaseRad?: number;
}

/** Suit-mounted / camera headlamp parameters attached to the viewer's head position. */
export interface SuitHeadlampState {
  readonly enabled: boolean;
  readonly radiusM: number;
  readonly intensity: number;
  readonly colorRgb: readonly [number, number, number];
  /** Optional forward spotlight bias in `[0, 1]` (`0` = omnidirectional lantern, `0.65` = headlamp). */
  readonly focus?: number;
}

export interface CaveLightingPackParams {
  readonly camAbsS: number;
  readonly camU: number;
  readonly camH: number;
  readonly camFwdX: number;
  readonly camFwdY: number;
  readonly camFwdZ: number;
  readonly circumferenceM: number;
  readonly ringRadiusM: number;
  readonly timeS: number;
  readonly depthBelowM: number;
  readonly enclosure: number;
  readonly skyLight: number;
  readonly sunVisible: number;
  readonly sunRgb: readonly [number, number, number];
  readonly shafts: readonly CaveShaftInput[];
  readonly pointLights: readonly CavePointLightInput[];
  readonly headlamp: SuitHeadlampState;
}

export interface CaveLightingPackResult {
  shouldDraw: boolean;
  activeShaftCount: number;
  activePointCount: number;
  effectiveDepthBelowM: number;
  effectiveEnclosure: number;
}

export function createCaveLightingPackResult(): CaveLightingPackResult {
  return {
    shouldDraw: false,
    activeShaftCount: 0,
    activePointCount: 0,
    effectiveDepthBelowM: 0,
    effectiveEnclosure: 0,
  };
}

/** Shortest signed cylindrical arc from `fromAbsS` to `toAbsS` on a ring of `circumferenceM`. */
export function deltaAbsS(fromAbsS: number, toAbsS: number, circumferenceM: number): number {
  const raw = toAbsS - fromAbsS;
  if (!Number.isFinite(raw)) return 0;
  if (!(Number.isFinite(circumferenceM) && circumferenceM > 0)) return raw;
  const half = circumferenceM * 0.5;
  return ((((raw + half) % circumferenceM) + circumferenceM) % circumferenceM) - half;
}

function clamp01(v: number): number {
  if (!Number.isFinite(v)) return 0;
  return Math.max(0, Math.min(1, v));
}

function finitePos(v: number, fallback = 0): number {
  return Number.isFinite(v) && v > 0 ? v : fallback;
}

function finiteNonNeg(v: number | undefined, fallback: number): number {
  return typeof v === 'number' && Number.isFinite(v) && v >= 0 ? v : fallback;
}

/**
 * Computes subterranean backface/sky occlusion alpha in `[0, 0.985]` from cave `enclosure` in `[0, 1]`
 * and `depthBelowM` (metres below the terrain surface). Strictly `0` above ground (`enclosure <= 0.05`
 * or `depthBelowM <= 0.5 m`), ramping smoothly to `0.985` inside deep subterranean caverns
 * (`enclosure >= 0.90`, `depthBelowM >= 6 m`) so backface-culled daylight sky cannot bleed underground (#3346).
 */
export function computeSubterraneanSkyVeil(enclosure: number, depthBelowM: number): number {
  const e = clamp01(enclosure);
  const d = Number.isFinite(depthBelowM) && depthBelowM > 0 ? depthBelowM : 0;
  if (e <= 0.05 || d <= 0.5) return 0;
  const te = Math.min(1, (e - 0.05) / (0.9 - 0.05));
  const td = Math.min(1, (d - 0.5) / 5.5);
  const se = te * te * (3 - 2 * te);
  const sd = td * td * (3 - 2 * td);
  return se * sd * 0.985;
}

/**
 * Packs camera-relative cave shafts, bounce, sky radiance, and torch/suit-lamp point lights into
 * `out` (`Float32Array(CAVES_LIGHTING_UNIFORM_FLOATS)`) without allocating on the frame loop.
 */
export function packCaveLightingUniformsInto(
  out: Float32Array,
  params: CaveLightingPackParams,
  res: CaveLightingPackResult,
): CaveLightingPackResult {
  out.fill(0);

  const depthBelowM =
    Number.isFinite(params.depthBelowM) && params.depthBelowM > 0 ? params.depthBelowM : 0;
  const enclosure = clamp01(params.enclosure);
  const underground = depthBelowM >= 1.0 || enclosure > 0.01;
  const safeRingR =
    Number.isFinite(params.ringRadiusM) && params.ringRadiusM >= 1000 ? params.ringRadiusM : 1e8;
  const invTwoR = 0.5 / safeRingR;
  const circ = params.circumferenceM;

  let activeShafts = 0;
  if (underground) {
    const shafts = params.shafts;
    for (let i = 0; i < shafts.length && activeShafts < MAX_CAVE_SHAFTS; i++) {
      const sh = shafts[i];
      if (
        !sh ||
        !Number.isFinite(sh.radiusM) ||
        !(sh.radiusM > 0) ||
        !Number.isFinite(sh.absS) ||
        !Number.isFinite(sh.u)
      ) {
        continue;
      }
      if (!Number.isFinite(sh.surfaceH) || !Number.isFinite(sh.floorH)) continue;

      const ds = deltaAbsS(params.camAbsS, sh.absS, circ);
      const du = sh.u - params.camU;
      const distSqHoriz = ds * ds + du * du;
      const maxReachM = Math.max(120, sh.radiusM * 8);
      if (distSqHoriz > maxReachM * maxReachM) continue;

      const sagitta = ds * ds * invTwoR;
      const topRelH = sh.surfaceH - params.camH + sagitta;
      const bottomRelH = sh.floorH - params.camH + sagitta;
      const decayM = Math.max(12, sh.radiusM * 2.4);
      const isStarwell = sh.kind === 'starwell' ? 1 : 0;
      const gain = finitePos(sh.intensity ?? 1, 1);

      const oBase = 12 + activeShafts * 4;
      out[oBase] = ds;
      out[oBase + 1] = du;
      out[oBase + 2] = topRelH;
      out[oBase + 3] = sh.radiusM;

      const mBase = 44 + activeShafts * 4;
      out[mBase] = bottomRelH;
      out[mBase + 1] = decayM;
      out[mBase + 2] = isStarwell;
      out[mBase + 3] = gain;

      activeShafts++;
    }
  }

  let activePoints = 0;
  const headlamp = params.headlamp;
  if (
    headlamp.enabled &&
    Number.isFinite(headlamp.radiusM) &&
    headlamp.radiusM > 0 &&
    Number.isFinite(headlamp.intensity) &&
    headlamp.intensity > 0
  ) {
    // Anchor suit headlamp slightly forward along view ray so foreground walls avoid grazing bias.
    const offsetM = 0.35;
    const pBase = 76;
    const cBase = 92;
    const safeHeadlampR = Math.max(headlamp.radiusM, 1e-3);
    const invR2 = 1 / (safeHeadlampR * safeHeadlampR);
    out[pBase] = (Number.isFinite(params.camFwdX) ? params.camFwdX : 0) * offsetM;
    out[pBase + 1] = (Number.isFinite(params.camFwdY) ? params.camFwdY : 0) * offsetM;
    out[pBase + 2] = (Number.isFinite(params.camFwdZ) ? params.camFwdZ : 0) * offsetM;
    out[pBase + 3] = invR2;

    out[cBase] = finiteNonNeg(headlamp.colorRgb[0], 1) * headlamp.intensity;
    out[cBase + 1] = finiteNonNeg(headlamp.colorRgb[1], 0.94) * headlamp.intensity;
    out[cBase + 2] = finiteNonNeg(headlamp.colorRgb[2], 0.85) * headlamp.intensity;
    out[cBase + 3] = 0; // steady headlamp (zero pulse)
    activePoints = 1;
  }

  const pts = params.pointLights;
  for (let i = 0; i < pts.length && activePoints < MAX_CAVE_POINT_LIGHTS; i++) {
    const pt = pts[i];
    if (
      !pt ||
      !Number.isFinite(pt.radiusM) ||
      !(pt.radiusM > 0) ||
      !Number.isFinite(pt.intensity) ||
      !(pt.intensity > 0)
    ) {
      continue;
    }
    if (!Number.isFinite(pt.absS) || !Number.isFinite(pt.u) || !Number.isFinite(pt.h)) continue;

    const ds = deltaAbsS(params.camAbsS, pt.absS, circ);
    const du = pt.u - params.camU;
    const sagitta = ds * ds * invTwoR;
    const dh = pt.h - params.camH + sagitta;
    const maxCullM = pt.radiusM + 180;
    if (ds * ds + du * du + dh * dh > maxCullM * maxCullM) continue;

    const pBase = 76 + activePoints * 4;
    const cBase = 92 + activePoints * 4;
    const safePtR = Math.max(pt.radiusM, 1e-3);
    out[pBase] = ds;
    out[pBase + 1] = du;
    out[pBase + 2] = dh;
    out[pBase + 3] = 1 / (safePtR * safePtR);

    out[cBase] = finiteNonNeg(pt.colorRgb[0], 1) * pt.intensity;
    out[cBase + 1] = finiteNonNeg(pt.colorRgb[1], 0.65) * pt.intensity;
    out[cBase + 2] = finiteNonNeg(pt.colorRgb[2], 0.28) * pt.intensity;
    // Non-zero phase + subtle ember warmth flag; actual frequency clamped to MAX_CAVE_PULSE_HZ.
    out[cBase + 3] = Number.isFinite(pt.phaseRad) ? (pt.phaseRad as number) + 0.01 : 0.75 + i;
    activePoints++;
  }

  const skyGain = Math.max(
    0.05,
    clamp01(params.skyLight) * 0.8 + clamp01(params.sunVisible) * 0.45,
  );
  const mouthFade = underground ? clamp01(depthBelowM / 4) : 0;
  const bounceGain = underground
    ? (0.12 + 0.25 * (1 - clamp01(depthBelowM / 60))) * skyGain * mouthFade
    : 0;
  const skyVeil = computeSubterraneanSkyVeil(enclosure, depthBelowM);
  const shouldDraw =
    activePoints > 0 ||
    skyVeil > 0.001 ||
    (underground && (activeShafts > 0 || bounceGain > 0.002));

  // Header vec4s:
  // 0..3 meta: shaftCount, pointCount, enclosure, timeS
  out[0] = activeShafts;
  out[1] = activePoints;
  out[2] = enclosure;
  out[3] = Number.isFinite(params.timeS) ? params.timeS : 0;

  // 4..7 bounceAndLamp: skyGain, bounceGain, headlampFocus, clampedPulseHz
  out[4] = skyGain;
  out[5] = bounceGain;
  out[6] = clamp01(headlamp.focus ?? 0);
  out[7] = MAX_CAVE_PULSE_HZ;

  // 8..11 skyRgb: sun/sky linear tint * skyGain, w: depthBelowM
  out[8] = finitePos(params.sunRgb[0], 0.78) * skyGain;
  out[9] = finitePos(params.sunRgb[1], 0.88) * skyGain;
  out[10] = finitePos(params.sunRgb[2], 1.0) * skyGain;
  out[11] = depthBelowM;

  res.shouldDraw = shouldDraw;
  res.activeShaftCount = activeShafts;
  res.activePointCount = activePoints;
  res.effectiveDepthBelowM = depthBelowM;
  res.effectiveEnclosure = enclosure;
  return res;
}
