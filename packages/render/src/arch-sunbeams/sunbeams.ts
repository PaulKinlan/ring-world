// Deterministic volumetric crepuscular light-shaft & god-ray GPU data packing
// (`?flags=arch-sunbeams`, order 342, Refs #736). Zero GPU API dependencies.
import { floorMod, PASS_ORDER, type RingPos, type RingSpec, TILE_BASE_M } from '@arcward/core';
import { isCappedCylinder } from '../sky/oneill.ts';
import { cylinderCamRelPos } from '../wgsl/cylinder.ts';

export const ARCH_SUNBEAMS_FLAG = 'arch-sunbeams';
export const ARCH_SUNBEAMS_PASS_ORDER = PASS_ORDER.clouds + 32; // 342, < PASS_ORDER.resolve (800)
export const MAX_SUNBEAM_SHAFTS = 16;
export const ARCH_SUNBEAMS_WCAG_MAX_DRIFT_HZ = 0.25;
/** Hue-preserving HDR radiance ceiling for volumetric crepuscular sunbeam shafts. */
export const ARCH_SUNBEAMS_HDR_CAP = 1.85;
export const ARCH_SUNBEAMS_UNIFORM_FLOATS = 12; // 48 bytes (info, sunDir, tint)
export const ARCH_SUNBEAMS_UNIFORM_BYTES = ARCH_SUNBEAMS_UNIFORM_FLOATS * 4;
export const ARCH_SUNBEAMS_FLOATS_PER_SHAFT = 8; // 32 bytes (2 x vec4f)
export const ARCH_SUNBEAMS_STORAGE_FLOATS = MAX_SUNBEAM_SHAFTS * ARCH_SUNBEAMS_FLOATS_PER_SHAFT;
export const ARCH_SUNBEAMS_STORAGE_BYTES = ARCH_SUNBEAMS_STORAGE_FLOATS * 4;

export type SunbeamPaletteId = 'amber-gold' | 'zenith-crisp';

export interface SunbeamShaftRenderInput {
  readonly pos: RingPos;
  readonly radiusM: number;
  readonly lengthM: number;
  readonly intensity: number;
  readonly palette: SunbeamPaletteId;
  readonly phaseOffset?: number;
}

export interface SunbeamLightingInput {
  readonly skyLight: number;
  readonly sunVisible: boolean;
  readonly sunDirLocal: readonly [number, number, number];
  readonly penumbraFactor: number;
}

const PALETTE_ID_MAP: Readonly<Record<SunbeamPaletteId, number>> = {
  'amber-gold': 0,
  'zenith-crisp': 1,
};

function cleanFinite(value: number, fallback: number): number {
  if (!Number.isFinite(value)) return fallback;
  return value === 0 ? 0 : value;
}

function clamp(value: number, lo: number, hi: number): number {
  if (!Number.isFinite(value)) return lo;
  const clamped = Math.min(Math.max(value, lo), hi);
  return clamped === 0 ? 0 : clamped;
}

/**
 * Overflow-safe wrapped circumferential coordinate `s` on `[0, circumferenceM)`.
 * Avoids `ts0 * TILE_BASE_M` float overflow even at extreme `ts0 = 1e305`.
 */
export function wrapArchSunbeamsAbsS(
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
 * Overflow-safe shortest signed circumferential delta on `[-circumferenceM / 2, circumferenceM / 2)`.
 */
export function safeArchSunbeamsDeltaS(
  from: { readonly ts0: number; readonly s: number },
  to: { readonly ts0: number; readonly s: number },
  circumferenceM: number,
): number {
  if (!Number.isFinite(circumferenceM) || circumferenceM <= 0) return 0;
  const fromS = wrapArchSunbeamsAbsS(from, circumferenceM);
  const toS = wrapArchSunbeamsAbsS(to, circumferenceM);
  const half = circumferenceM * 0.5;
  const d = floorMod(toS - fromS + half, circumferenceM) - half;
  return d === 0 ? 0 : d;
}

export function sunbeamPaletteToId(palette: unknown): number {
  if (typeof palette === 'string' && Object.hasOwn(PALETTE_ID_MAP, palette)) {
    return PALETTE_ID_MAP[palette as SunbeamPaletteId];
  }
  return 0;
}

export type SunbeamPackSkipReason =
  | 'ok'
  | 'empty'
  | 'cylinder-shielded'
  | 'vacuum'
  | 'full-eclipse'
  | 'invalid';

export interface SunbeamPackResult {
  readonly instances: number;
  readonly reason: SunbeamPackSkipReason;
}

/**
 * Wraps and packs up to `MAX_SUNBEAM_SHAFTS` volumetric crepuscular shafts using `deltaPosS`
 * and `cylinderCamRelPos` without allocating any per-frame heap objects.
 */
export function packSunbeamShaftsInto(
  uniformOut: Float32Array,
  storageOut: Float32Array,
  shafts: readonly SunbeamShaftRenderInput[],
  ring: Readonly<RingSpec>,
  viewPos: Readonly<RingPos>,
  lighting: Readonly<SunbeamLightingInput>,
  timeS: number,
  reducedMotion: boolean,
): SunbeamPackResult {
  if (
    !uniformOut ||
    uniformOut.length < ARCH_SUNBEAMS_UNIFORM_FLOATS ||
    !storageOut ||
    storageOut.length < ARCH_SUNBEAMS_STORAGE_FLOATS
  ) {
    return { instances: 0, reason: 'invalid' };
  }

  if (isCappedCylinder(ring)) {
    return { instances: 0, reason: 'cylinder-shielded' };
  }

  const airDensity = Number.isFinite(ring?.atmosphere?.density)
    ? Math.max(0, ring.atmosphere.density)
    : 0;
  if (airDensity <= 0.005) {
    return { instances: 0, reason: 'vacuum' };
  }

  const skyLight = clamp(lighting?.skyLight ?? 0.6, 0, 1);
  const sunVisible = Boolean(lighting?.sunVisible);
  const penumbraFactor = clamp(lighting?.penumbraFactor ?? 0.5, 0, 1.5);
  if (!sunVisible && skyLight <= 0.03) {
    return { instances: 0, reason: 'full-eclipse' };
  }

  if (!Array.isArray(shafts) || shafts.length === 0) {
    return { instances: 0, reason: 'empty' };
  }

  const circM =
    Number.isFinite(ring.circumferenceM) && ring.circumferenceM > 0 ? ring.circumferenceM : 0;
  const radiusM = Number.isFinite(ring.radiusM) && ring.radiusM > 1000 ? ring.radiusM : 0;
  if (
    circM <= 0 ||
    radiusM <= 0 ||
    !viewPos ||
    !Number.isFinite(viewPos.ts0) ||
    !Number.isFinite(viewPos.s) ||
    !Number.isFinite(viewPos.u) ||
    !Number.isFinite(viewPos.h)
  ) {
    return { instances: 0, reason: 'invalid' };
  }

  const camH = cleanFinite(viewPos.h, 0);
  const maxViewDistM = 8500;

  let count = 0;
  for (let i = 0; i < shafts.length && count < MAX_SUNBEAM_SHAFTS; i++) {
    const item = shafts[i];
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

    const ds = safeArchSunbeamsDeltaS(viewPos, p, circM);
    const du = p.u - viewPos.u;
    if (!Number.isFinite(ds) || !Number.isFinite(du)) continue;

    const beamRadiusM = clamp(item.radiusM, 6, 480);
    const lengthM = clamp(item.lengthM, 40, 6000);
    const intensity = clamp(item.intensity, 0, 1.5);
    if (intensity <= 0.02) continue;

    const h = cleanFinite(p.h, 0);
    const rel = cylinderCamRelPos(ds, du, h, camH, radiusM);
    const dist = Math.hypot(rel[0], rel[1], rel[2]);
    if (!Number.isFinite(dist) || dist > maxViewDistM) continue;

    const paletteId = sunbeamPaletteToId(item.palette);
    const phaseOffset = clamp(item.phaseOffset ?? (i * 0.6180339887) % 1, 0, 1);

    const base = count * ARCH_SUNBEAMS_FLOATS_PER_SHAFT;
    storageOut[base] = cleanFinite(ds, 0);
    storageOut[base + 1] = cleanFinite(du, 0);
    storageOut[base + 2] = h;
    storageOut[base + 3] = beamRadiusM;
    storageOut[base + 4] = lengthM;
    storageOut[base + 5] = intensity;
    storageOut[base + 6] = paletteId;
    storageOut[base + 7] = phaseOffset;
    count++;
  }

  if (count === 0) {
    return { instances: 0, reason: 'empty' };
  }

  const rawDir = lighting?.sunDirLocal;
  let sx = cleanFinite(rawDir?.[0] ?? 0.2, 0.2);
  let sy = cleanFinite(rawDir?.[1] ?? 0.08, 0.08);
  let sz = cleanFinite(rawDir?.[2] ?? 0.96, 0.96);
  if (sz < 0.12) sz = 0.12;
  const sLen = Math.hypot(sx, sy, sz);
  if (Number.isFinite(sLen) && sLen > 1e-4) {
    sx /= sLen;
    sy /= sLen;
    sz /= sLen;
  } else {
    sx = 0.2;
    sy = 0.08;
    sz = 0.976;
  }

  const rawTime = reducedMotion ? 0 : floorMod(cleanFinite(timeS, 0), 3600);
  const safeTime = rawTime === 0 ? 0 : rawTime;
  const starRgb = ring.star?.colorRGB;
  const starR = Number.isFinite(starRgb?.[0]) ? clamp(starRgb?.[0] ?? 1, 0.2, 2) : 1;
  const starG = Number.isFinite(starRgb?.[1]) ? clamp(starRgb?.[1] ?? 1, 0.2, 2) : 1;
  const starB = Number.isFinite(starRgb?.[2]) ? clamp(starRgb?.[2] ?? 1, 0.2, 2) : 1;

  // vec4[0]: info (count, timeS, reducedMotion, driftHz <= 0.25 Hz)
  uniformOut[0] = count;
  uniformOut[1] = safeTime;
  uniformOut[2] = reducedMotion ? 1 : 0;
  uniformOut[3] = reducedMotion ? 0 : ARCH_SUNBEAMS_WCAG_MAX_DRIFT_HZ;

  // vec4[1]: sunDir (normalized xyz pointing toward star, w: penumbraFactor)
  uniformOut[4] = cleanFinite(sx, 0.2);
  uniformOut[5] = cleanFinite(sy, 0.08);
  uniformOut[6] = cleanFinite(sz, 0.976);
  uniformOut[7] = penumbraFactor;

  // vec4[2]: tint (starR, starG, starB, density * daylightScale)
  uniformOut[8] = starR;
  uniformOut[9] = starG;
  uniformOut[10] = starB;
  uniformOut[11] = cleanFinite(Math.min(airDensity, 1.5) * (0.25 + 0.75 * skyLight), 0.5);

  return { instances: count, reason: 'ok' };
}
