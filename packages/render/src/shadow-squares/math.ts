// Pure float64 CPU math & uniform packing for Niven's Ringworld Orbiting Shadow-Square
// Eclipse Curtain, Tether Filaments & Rim Twilight Glow (`?flags=shadow-squares`).
// Zero GPU API dependencies; zero per-frame heap allocations.
import { absS, floorMod, type LightSample, type RingPos, type RingSpec } from '@arcward/core';
import { ringFraction } from '../frame/view.ts';
import { clampSkyBasinHeightM } from '../sky/geometry.ts';
import { isCappedCylinder } from '../sky/oneill.ts';
import {
  type MutableShadowSquaresState,
  SHADOW_SQUARES_MAX_HDR,
  SHADOW_SQUARES_UNDERGROUND_DEPTH_M,
  SHADOW_SQUARES_UNDERGROUND_ENCLOSURE,
  SHADOW_SQUARES_UNDERGROUND_H_M,
  SHADOW_SQUARES_UNIFORM_FLOATS,
  type ShadowSquaresDebugOverride,
} from './types.ts';

const TWO_PI = Math.PI * 2;
const HALF_PI = Math.PI * 0.5;
const INV_TWO_PI = 1 / TWO_PI;

const DEFAULT_ORBITAL_PLATE_COUNT = 20;
const DEFAULT_ORBITAL_P_OVER_R = 0.3;
const DEFAULT_ORBITAL_NIGHT_FRAC = 0.44;
const DEFAULT_STAR_ALPHA_RAD = 0.00465;

function cleanFinite(value: number | undefined, fallback: number): number {
  if (typeof value !== 'number' || !Number.isFinite(value)) return fallback;
  return value === 0 ? 0 : value;
}

function clamp(value: number, lo: number, hi: number): number {
  if (!Number.isFinite(value)) return lo;
  const c = Math.min(Math.max(value, lo), hi);
  return c === 0 ? 0 : c;
}

function smoothstep(edge0: number, edge1: number, x: number): number {
  if (!Number.isFinite(edge0) || !Number.isFinite(edge1) || !Number.isFinite(x)) return 0;
  if (edge0 === edge1) return x < edge0 ? 0 : 1;
  const t = clamp((x - edge0) / (edge1 - edge0), 0, 1);
  return t * t * (3 - 2 * t);
}

function seedUnit(seed: bigint | undefined): number {
  const s = typeof seed === 'bigint' ? seed : 0n;
  const lo = Number(s & 0xffffffffn) | 0;
  const hi = Number((s >> 32n) & 0xffffffffn) | 0;
  let h = (lo ^ Math.imul(hi, 0x9e3779b1)) | 0;
  h = Math.imul(h ^ (h >>> 16), 0x85ebca6b) | 0;
  h = Math.imul(h ^ (h >>> 13), 0xc2b2ae35) | 0;
  return ((h ^ (h >>> 16)) >>> 0) / 4294967296;
}

/** Exact apparent edge angle (rad) of a shadow plate edge at relative azimuth `phi` on radius `pOverR`. */
export function shadowSquareEdgeAngleRad(phi: number, pOverR: number): number {
  if (!Number.isFinite(phi)) return 0;
  if (phi >= HALF_PI) return HALF_PI;
  if (phi <= -HALF_PI) return -HALF_PI;
  const safeRatio = clamp(pOverR, 0, 0.999);
  const c = Math.cos(phi);
  if (c <= safeRatio) return phi >= 0 ? HALF_PI : -HALF_PI;
  return Math.atan2(safeRatio * Math.sin(phi), 1 - safeRatio * c);
}

/** Allocates a reusable mutable shadow-squares state struct (call once in constructor/tests). */
export function createShadowSquaresState(): MutableShadowSquaresState {
  return {
    count: DEFAULT_ORBITAL_PLATE_COUNT,
    pOverR: DEFAULT_ORBITAL_P_OVER_R,
    halfLenRad: (TWO_PI * DEFAULT_ORBITAL_NIGHT_FRAC) / (2 * DEFAULT_ORBITAL_PLATE_COUNT),
    slotPhase0: 0,
    slotAngleRad: TWO_PI / DEFAULT_ORBITAL_PLATE_COUNT,
    zp: 0.02,
    camSNorm: 0,
    silhouetteOpacity: 0.92,
    rc: 1,
    cCyl: 0,
    halfWOverR: 0.01,
    u0OverR: 0,
    starAxisX: 0,
    starAxisY: 0,
    starAxisZ: 1,
    effAlphaRad: DEFAULT_STAR_ALPHA_RAD,
    starR: 1,
    starG: 0.94,
    starB: 0.86,
    cosCoronaCone: Math.cos(0.18),
    eclipseAmt: 0,
    penumbra: 0,
    totality: 0,
    diamondSide: 1,
    pixAngApprox: 1e-3,
    airFade: 0.5,
    animTimeRad: 0,
    reducedMotion: false,
    intensity: 1,
    wireGlintGain: 1,
    twilightGain: 1,
  };
}

/**
 * Returns `true` when `ShadowSquaresPass` must fast-skip with strict `0` draw calls:
 * - pass disabled (`enabled === false`)
 * - closed O'Neill cylinders (`ring.ends === 'caps'`)
 * - artificial-lit enclosed rings (`ring.light.kind === 'artificial'`)
 * - underground cameras (`underground === true`, cave `enclosure >= 0.85`, deep below surface, or `h < -25 m`)
 * - invalid ring geometry or zero effective intensity.
 */
export function shouldSkipShadowSquares(
  ring: Readonly<RingSpec> | null | undefined,
  enabled: boolean,
  camH: number,
  underground: boolean,
  surfaceHeightM: number | null,
  enclosure: number,
  intensity: number,
  override?: ShadowSquaresDebugOverride | null,
): boolean {
  if (!enabled || !ring) return true;
  if (!Number.isFinite(ring.radiusM) || ring.radiusM <= 0) return true;
  if (!Number.isFinite(ring.circumferenceM) || ring.circumferenceM <= 0) return true;
  if (isCappedCylinder(ring)) return true;
  if (ring.light?.kind === 'artificial') return true;

  if (override?.underground === true) return true;
  if (override?.underground !== false) {
    if (underground) return true;
    const safeEnc = cleanFinite(enclosure, 0);
    if (safeEnc >= SHADOW_SQUARES_UNDERGROUND_ENCLOSURE) return true;
    const safeH = cleanFinite(camH, 0);
    if (safeH < SHADOW_SQUARES_UNDERGROUND_H_M) return true;
    if (
      surfaceHeightM !== null &&
      Number.isFinite(surfaceHeightM) &&
      surfaceHeightM - safeH >= SHADOW_SQUARES_UNDERGROUND_DEPTH_M
    ) {
      return true;
    }
  }

  const effIntensity = clamp(
    override?.intensity !== undefined ? override.intensity : intensity,
    0,
    2,
  );
  if (effIntensity <= 1e-4) return true;
  return false;
}

/**
 * Computes all dimensionless float64 shadow-square cylinder, eclipse corona, diamond-ring,
 * and horizon twilight parameters into `out` without allocating.
 */
export function computeShadowSquaresStateInto(
  out: MutableShadowSquaresState,
  ring: Readonly<RingSpec>,
  viewPos: Readonly<RingPos>,
  light: Readonly<LightSample>,
  timeS: number,
  fovRad: number,
  widthPx: number,
  heightPx: number,
  reducedMotion: boolean,
  intensity: number,
  wireGlintGain: number,
  twilightGain: number,
  override?: ShadowSquaresDebugOverride | null,
): MutableShadowSquaresState {
  const R = Number.isFinite(ring.radiusM) && ring.radiusM > 0 ? ring.radiusM : 1;
  const halfW = Number.isFinite(ring.widthM) && ring.widthM > 0 ? 0.5 * ring.widthM : 1;
  const C =
    Number.isFinite(ring.circumferenceM) && ring.circumferenceM > 0
      ? ring.circumferenceM
      : TWO_PI * R;

  const safeTs0 = cleanFinite(viewPos.ts0, 0);
  const safeS = cleanFinite(viewPos.s, 0);
  const safeU = cleanFinite(viewPos.u, 0);
  const safeRawH = cleanFinite(viewPos.h, 0);
  const safeH = clampSkyBasinHeightM(ring, safeU, safeRawH);

  const camSNorm = cleanFinite(ringFraction(safeTs0, safeS, C), 0);
  const eh = safeH / R;
  const rc = cleanFinite(1 - eh, 1);
  const cCyl = cleanFinite(eh * (2 - eh), 0);
  const halfWOverR = clamp(halfW / R, 1e-5, 4);
  const u0OverR = cleanFinite(safeU / R, 0);

  const rawTime = override?.timeS !== undefined ? override.timeS : timeS;
  const safeTimeS = reducedMotion ? 0 : cleanFinite(rawTime, 0);

  const rawAlpha = cleanFinite(ring.star?.angularRadiusRad, DEFAULT_STAR_ALPHA_RAD);
  const starAlpha = clamp(rawAlpha > 0 ? rawAlpha : DEFAULT_STAR_ALPHA_RAD, 1e-4, 0.25);

  // Normalized star tint (strictly finite positive fallback).
  const rawCol = ring.star?.colorRGB;
  const cR = cleanFinite(rawCol?.[0], 0);
  const cG = cleanFinite(rawCol?.[1], 0);
  const cB = cleanFinite(rawCol?.[2], 0);
  const colMag = Math.hypot(cR, cG, cB);
  const validCol = Number.isFinite(colMag) && colMag > 1e-3 && colMag < 1e12;
  const starR = validCol ? clamp(cR, 0, 4) : 1.0;
  const starG = validCol ? clamp(cG, 0, 4) : 0.94;
  const starB = validCol ? clamp(cB, 0, 4) : 0.86;

  let count = DEFAULT_ORBITAL_PLATE_COUNT;
  let pOverR = DEFAULT_ORBITAL_P_OVER_R;
  let slotAngleRad = TWO_PI / count;
  let halfLenRad = (TWO_PI * DEFAULT_ORBITAL_NIGHT_FRAC) / (2 * count);
  let slotPhase0 = 0;

  let starAxisX = 0;
  let starAxisY = 0;
  let starAxisZ = 1;
  let effAlphaRad = starAlpha;
  let eclipseAmt = 0;
  let diamondSide = 1;

  if (ring.light?.kind === 'squares' && ring.light.plates) {
    const plates = ring.light.plates;
    count = Math.round(clamp(cleanFinite(plates.count, DEFAULT_ORBITAL_PLATE_COUNT), 2, 64));
    slotAngleRad = TWO_PI / count;
    const rawPOverR = cleanFinite(plates.plateRadiusM, R * DEFAULT_ORBITAL_P_OVER_R) / R;
    pOverR = clamp(rawPOverR, 0.08, 0.72);
    const rawHalfLen = 0.5 * cleanFinite(plates.angularLength, slotAngleRad * 0.48);
    halfLenRad = clamp(rawHalfLen, 0.005, slotAngleRad * 0.48);

    const periodS = cleanFinite(plates.periodS, 0);
    const dayS = periodS > 0 ? periodS / count : 0;
    const basePhase = cleanFinite(plates.phase, 0);
    if (override?.platePhase !== undefined && Number.isFinite(override.platePhase)) {
      slotPhase0 = floorMod(override.platePhase, 1);
    } else if (dayS > 0) {
      slotPhase0 = floorMod((count * basePhase) / TWO_PI + safeTimeS / dayS, 1);
    } else {
      slotPhase0 = floorMod((count * basePhase) / TWO_PI, 1);
    }

    // Central star direction from camera toward cylinder axis (matches sky/pass.ts).
    const sy = -u0OverR;
    const sz = rc;
    const starDist = Math.hypot(sy, sz);
    const invD = 1 / Math.max(starDist, 1e-5);
    starAxisX = 0;
    starAxisY = sy * invD;
    starAxisZ = sz * invD;
    effAlphaRad = clamp(starAlpha / Math.max(starDist, 0.05), 1e-4, 0.35);

    const localFrac = floorMod(slotPhase0 - count * camSNorm, 1);
    const signedSlot = localFrac >= 0.5 ? localFrac - 1 : localFrac;
    diamondSide = signedSlot >= 0 ? -1 : 1;

    if (override?.platePhase !== undefined && Number.isFinite(override.platePhase)) {
      const delta = signedSlot * slotAngleRad;
      const betaMinus = shadowSquareEdgeAngleRad(delta - halfLenRad, pOverR);
      const betaPlus = shadowSquareEdgeAngleRad(delta + halfLenRad, pOverR);
      const covered =
        smoothstep(-effAlphaRad, effAlphaRad, betaPlus) -
        smoothstep(-effAlphaRad, effAlphaRad, betaMinus);
      eclipseAmt = clamp(covered, 0, 1);
    } else {
      const sunVis = clamp(cleanFinite(light.sunVisible, 1), 0, 1);
      eclipseAmt = clamp(1 - sunVis, 0, 1);
    }
  } else {
    // Open orbital Ringworld: synthesize a canonical Niven 20-square inner shadow-square ring.
    const dayS =
      ring.light?.kind === 'orbital' && ring.light.orbit
        ? clamp(cleanFinite(ring.light.orbit.dayLengthS, 86_400), 60, 1e9)
        : 86_400;
    const baseFrac = seedUnit(ring.seed);
    if (override?.platePhase !== undefined && Number.isFinite(override.platePhase)) {
      slotPhase0 = floorMod(override.platePhase, 1);
    } else {
      slotPhase0 = floorMod(baseFrac + safeTimeS / dayS, 1);
    }

    const dx = cleanFinite(light.sunDirLocal?.[0], 0);
    const dy = cleanFinite(light.sunDirLocal?.[1], 0);
    const dz = cleanFinite(light.sunDirLocal?.[2], 1);
    const mag = Math.hypot(dx, dy, dz);
    if (Number.isFinite(mag) && mag > 1e-5) {
      starAxisX = dx / mag;
      starAxisY = dy / mag;
      starAxisZ = dz / mag;
    }

    // Evaluate analytic shadow-square coverage along the sun ray when above the horizon.
    const zpPreview = Math.max(
      halfWOverR * pOverR + 1.6 * starAlpha * Math.max(0, 1 - pOverR),
      0.008,
    );
    const a = starAxisX * starAxisX + starAxisZ * starAxisZ;
    const b = rc * starAxisZ;
    const disc = b * b - a * (rc * rc - pOverR * pOverR);
    if (starAxisZ > 0.02 && a > 1e-10 && disc > 0) {
      const tNear = (b - Math.sqrt(disc)) / a;
      if (tNear > 0) {
        const ppY = u0OverR + tNear * starAxisY;
        const ppx = tNear * starAxisX;
        const ppz = tNear * starAxisZ - rc;
        const th = Math.atan2(ppx, -ppz);
        const sPlate = floorMod(camSNorm + th * INV_TWO_PI, 1);
        const signedSlot = floorMod(slotPhase0 - count * sPlate + 0.5, 1) - 0.5;
        const deltaAng = Math.abs(signedSlot) * slotAngleRad;
        const angMargin = Math.max(effAlphaRad * (tNear / pOverR), 1e-4);
        const covAng = 1 - smoothstep(halfLenRad - angMargin, halfLenRad + angMargin, deltaAng);
        const uMargin = Math.max(effAlphaRad * tNear, 1e-4);
        const covU = 1 - smoothstep(zpPreview - uMargin, zpPreview + uMargin, Math.abs(ppY));
        eclipseAmt = clamp(covAng * covU, 0, 1);
        diamondSide = signedSlot >= 0 ? -1 : 1;
      }
    }
  }

  if (override?.eclipseAmount !== undefined && Number.isFinite(override.eclipseAmount)) {
    eclipseAmt = clamp(override.eclipseAmount, 0, 1);
  }

  const zp = Math.max(halfWOverR * pOverR + 1.6 * starAlpha * Math.max(0, 1 - pOverR), 0.0075);
  const penumbra = clamp(4 * eclipseAmt * (1 - eclipseAmt), 0, 1);
  const totality = smoothstep(0.55, 0.98, eclipseAmt);

  // Corona cone covers ~12x effAlpha (min 0.14 rad, max 0.55 rad) so outer streamers never clip.
  const coronaConeRad = clamp(effAlphaRad * 12, 0.14, 0.55);
  const cosCoronaCone = Math.cos(coronaConeRad);

  const safeW = Math.max(1, cleanFinite(widthPx, 1280));
  const safeHeight = Math.max(1, cleanFinite(heightPx, 720));
  const safeFov = clamp(cleanFinite(fovRad, Math.PI / 3), 0.2, 2.6);
  const pixAngApprox = clamp(safeFov / Math.max(safeHeight, safeW * 0.5), 1e-5, 0.05);

  const density = clamp(cleanFinite(ring.atmosphere?.density, 1), 0, 4);
  const airFade = clamp(density / (0.25 + density), 0, 1);
  const silhouetteOpacity = clamp(0.95 - 0.08 * airFade, 0.78, 0.96);

  // Slow calm travelling glint phase (<= 0.18 Hz; frozen at 0 under reducedMotion).
  const animTimeRad = reducedMotion ? 0 : floorMod(safeTimeS * 0.65, TWO_PI);

  out.count = count;
  out.pOverR = pOverR;
  out.halfLenRad = halfLenRad;
  out.slotPhase0 = cleanFinite(slotPhase0, 0);
  out.slotAngleRad = slotAngleRad;
  out.zp = zp;
  out.camSNorm = camSNorm;
  out.silhouetteOpacity = silhouetteOpacity;
  out.rc = rc;
  out.cCyl = cCyl;
  out.halfWOverR = halfWOverR;
  out.u0OverR = u0OverR;
  out.starAxisX = starAxisX;
  out.starAxisY = starAxisY;
  out.starAxisZ = starAxisZ;
  out.effAlphaRad = effAlphaRad;
  out.starR = starR;
  out.starG = starG;
  out.starB = starB;
  out.cosCoronaCone = cosCoronaCone;
  out.eclipseAmt = eclipseAmt;
  out.penumbra = penumbra;
  out.totality = totality;
  out.diamondSide = diamondSide;
  out.pixAngApprox = pixAngApprox;
  out.airFade = airFade;
  out.animTimeRad = animTimeRad;
  out.reducedMotion = reducedMotion;
  out.intensity = clamp(override?.intensity !== undefined ? override.intensity : intensity, 0, 2);
  out.wireGlintGain = clamp(
    override?.wireGlintGain !== undefined ? override.wireGlintGain : wireGlintGain,
    0,
    2,
  );
  out.twilightGain = clamp(
    override?.twilightGain !== undefined ? override.twilightGain : twilightGain,
    0,
    2,
  );
  return out;
}

/** Packs `MutableShadowSquaresState` into the 32-float (128-byte) uniform buffer with strict NaN safety. */
export function packShadowSquaresUniforms(
  out: Float32Array,
  state: Readonly<MutableShadowSquaresState>,
): void {
  if (out.length < SHADOW_SQUARES_UNIFORM_FLOATS) return;
  // plate0: count, pOverR, halfLenRad, slotPhase0
  out[0] = cleanFinite(state.count, DEFAULT_ORBITAL_PLATE_COUNT);
  out[1] = cleanFinite(state.pOverR, DEFAULT_ORBITAL_P_OVER_R);
  out[2] = cleanFinite(state.halfLenRad, 0.06);
  out[3] = cleanFinite(state.slotPhase0, 0);

  // plate1: slotAngleRad, zp, camSNorm, silhouetteOpacity
  out[4] = cleanFinite(state.slotAngleRad, TWO_PI / DEFAULT_ORBITAL_PLATE_COUNT);
  out[5] = cleanFinite(state.zp, 0.02);
  out[6] = cleanFinite(state.camSNorm, 0);
  out[7] = cleanFinite(state.silhouetteOpacity, 0.92);

  // ring0: rc, cCyl, halfWOverR, u0OverR
  out[8] = cleanFinite(state.rc, 1);
  out[9] = cleanFinite(state.cCyl, 0);
  out[10] = cleanFinite(state.halfWOverR, 0.01);
  out[11] = cleanFinite(state.u0OverR, 0);

  // star0: starAxisDir.xyz, effAlphaRad
  out[12] = cleanFinite(state.starAxisX, 0);
  out[13] = cleanFinite(state.starAxisY, 0);
  out[14] = cleanFinite(state.starAxisZ, 1);
  out[15] = cleanFinite(state.effAlphaRad, DEFAULT_STAR_ALPHA_RAD);

  // star1: starRGB, cosCoronaCone
  out[16] = cleanFinite(state.starR, 1);
  out[17] = cleanFinite(state.starG, 0.94);
  out[18] = cleanFinite(state.starB, 0.86);
  out[19] = cleanFinite(state.cosCoronaCone, Math.cos(0.18));

  // eclipse0: eclipseAmt, penumbra, totality, diamondSide
  out[20] = cleanFinite(state.eclipseAmt, 0);
  out[21] = cleanFinite(state.penumbra, 0);
  out[22] = cleanFinite(state.totality, 0);
  out[23] = cleanFinite(state.diamondSide, 1);

  // view0: pixAngApprox, airFade, animTimeRad, reducedMotion
  out[24] = cleanFinite(state.pixAngApprox, 1e-3);
  out[25] = cleanFinite(state.airFade, 0.5);
  out[26] = cleanFinite(state.animTimeRad, 0);
  out[27] = state.reducedMotion ? 1 : 0;

  // style0: intensity, wireGlintGain, twilightGain, maxHdr
  out[28] = cleanFinite(state.intensity, 1);
  out[29] = cleanFinite(state.wireGlintGain, 1);
  out[30] = cleanFinite(state.twilightGain, 1);
  out[31] = SHADOW_SQUARES_MAX_HDR;
}

/**
 * Pure CPU helper testing whether a local-frame unit ray `(dx, dy, dz)` intersects a near
 * shadow square or its connecting wire filament in front of the Ringworld arch.
 * Mirrors the analytic ray-cylinder math in `shadow-squares.wgsl` for unit testing.
 */
export function evaluateShadowSquareRayCpu(
  state: Readonly<MutableShadowSquaresState>,
  dx: number,
  dy: number,
  dz: number,
): { readonly nearPlateCov: number; readonly wireCov: number; readonly tNear: number } {
  const len = Math.hypot(dx, dy, dz);
  if (!Number.isFinite(len) || len <= 1e-8) {
    return { nearPlateCov: 0, wireCov: 0, tNear: Number.POSITIVE_INFINITY };
  }
  const rx = dx / len;
  const ry = dy / len;
  const rz = dz / len;

  const a = rx * rx + rz * rz;
  const b = state.rc * rz;
  if (a <= 1e-10 || (b <= 0 && state.rc > state.pOverR)) {
    return { nearPlateCov: 0, wireCov: 0, tNear: Number.POSITIVE_INFINITY };
  }

  // Ringworld arch occlusion distance along this ray.
  let tArch = Number.POSITIVE_INFINITY;
  const archDisc = b * b + a * state.cCyl;
  if (archDisc >= 0) {
    const tCand = (b + Math.sqrt(archDisc)) / a;
    if (tCand > 0 && Math.abs(state.u0OverR + tCand * ry) <= state.halfWOverR) {
      tArch = tCand;
    }
  }

  const cPlate = state.rc * state.rc - state.pOverR * state.pOverR;
  const disc = b * b - a * cPlate;
  if (disc <= 0) {
    return { nearPlateCov: 0, wireCov: 0, tNear: Number.POSITIVE_INFINITY };
  }
  const tNear = (b - Math.sqrt(disc)) / a;
  if (tNear <= 0 || tNear >= tArch) {
    return { nearPlateCov: 0, wireCov: 0, tNear: Number.POSITIVE_INFINITY };
  }

  const ppY = state.u0OverR + tNear * ry;
  const uAA = Math.max(state.pixAngApprox * tNear * 1.15, 1e-5);
  if (Math.abs(ppY) > state.zp + uAA) {
    return { nearPlateCov: 0, wireCov: 0, tNear };
  }

  const ppx = tNear * rx;
  const ppz = tNear * rz - state.rc;
  const th = Math.atan2(ppx, -ppz);
  const sPlate = floorMod(state.camSNorm + th * INV_TWO_PI, 1);
  const fSlot = floorMod(state.slotPhase0 - state.count * sPlate + 0.5, 1) - 0.5;
  const deltaAng = Math.abs(fSlot) * state.slotAngleRad;
  const angAA = Math.max(state.pixAngApprox * (tNear / Math.max(state.pOverR, 0.05)) * 1.15, 1e-4);
  const covAng = 1 - smoothstep(state.halfLenRad - angAA, state.halfLenRad + angAA, deltaAng);
  const covU = 1 - smoothstep(state.zp - uAA, state.zp + uAA, Math.abs(ppY));
  const nearPlateCov = covAng * covU;

  const wireW = Math.max(state.pixAngApprox * tNear * 0.9, state.zp * 0.022);
  const dCenter = Math.abs(ppY);
  const dOuter = Math.abs(Math.abs(ppY) - state.zp * 0.8);
  const wireCov =
    (1 - nearPlateCov) *
    Math.max(
      1 - smoothstep(wireW * 0.35, wireW * 1.6, dCenter),
      1 - smoothstep(wireW * 0.35, wireW * 1.6, dOuter),
    );

  return { nearPlateCov, wireCov, tNear };
}

/** Convenience wrapper computing camera `s` along ring safely in `[0, C)` for `lightAtInto`. */
export function safeCameraAbsS(ring: Readonly<RingSpec>, viewPos: Readonly<RingPos>): number {
  const raw = absS(viewPos);
  if (!Number.isFinite(raw) || !Number.isFinite(ring.circumferenceM) || ring.circumferenceM <= 0) {
    return 0;
  }
  return floorMod(raw, ring.circumferenceM);
}
