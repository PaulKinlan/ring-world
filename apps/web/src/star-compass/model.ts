// Deterministic Spinward / Anti-Spinward / Rimward / Solar & Arch Heading Rose (`?flags=star-compass`, #2330).
// Uses `@arcward/core` + `@arcward/detmath` + `@arcward/light`: 0 banned Math.*/Date/performance.now/**, 0 #8544 IP.
import { type RingPos, type RingSpec, TILE_BASE_M } from '@arcward/core';
import { clamp, datan2, dcos, dhypot, dsin, dsqrt, floorMod } from '@arcward/detmath';
import { createLightSample, dayFractionAt, lightAtInto } from '@arcward/light';

export const STAR_COMPASS_FLAG = 'star-compass';

export type RingCardinal8 =
  | 'SPN'
  | 'SPN-S'
  | 'STBD'
  | 'ANTI-S'
  | 'ANTI'
  | 'ANTI-P'
  | 'PORT'
  | 'SPN-P';
export type ArchAlignmentLabel =
  | 'Spinward Arch'
  | 'Anti-Spinward Arch'
  | 'Overhead Arch'
  | 'Rim Horizon';
export type SolarVisibilityLabel =
  | 'Zenith Star'
  | 'Daylight'
  | 'Shadow-Plate Eclipse'
  | 'Penumbra'
  | 'Archlit'
  | 'Nightfall';

export interface StarCompassSnapshot {
  readonly ringName: string;
  readonly headingDeg: number;
  readonly pitchDeg: number;
  readonly cardinal: RingCardinal8;
  readonly cardinalTitle: string;
  readonly spinRelDeg: number;
  readonly antiRelDeg: number;
  readonly starboardRelDeg: number;
  readonly portRelDeg: number;
  readonly solarBearingDeg: number;
  readonly solarRelDeg: number;
  readonly solarElevDeg: number;
  readonly solarStatus: SolarVisibilityLabel;
  readonly sunVisible: number;
  readonly skyLight: number;
  readonly dayFraction: number;
  readonly archAlignment: ArchAlignmentLabel;
  readonly archTiltDeg: number;
  readonly archCenterRelDeg: number;
  readonly uNorm: number;
  readonly rimClearanceM: number;
  readonly uM: number;
  readonly hM: number;
  readonly sFraction: number;
  readonly spinSpeedKms: number;
}

const DEG_PER_RAD = 180 / Math.PI;
const RAD_PER_DEG = Math.PI / 180;
const EARTH_GRAVITY_MPS2 = 9.80665;
const DEFAULT_CIRC_M = 1_000_000;
const DEFAULT_RADIUS_M = 159_155;
const DEFAULT_WIDTH_M = 10_000;

const CARDINALS_8: readonly RingCardinal8[] = [
  'SPN',
  'SPN-S',
  'STBD',
  'ANTI-S',
  'ANTI',
  'ANTI-P',
  'PORT',
  'SPN-P',
];

const CARDINAL_TITLES: Record<RingCardinal8, string> = {
  SPN: 'Spinward (+s)',
  'SPN-S': 'Spinward · Starboard (+s/+u)',
  STBD: 'Starboard Rim (+u)',
  'ANTI-S': 'Anti-Spinward · Starboard (-s/+u)',
  ANTI: 'Anti-Spinward (-s)',
  'ANTI-P': 'Anti-Spinward · Port (-s/-u)',
  PORT: 'Port Rim (-u)',
  'SPN-P': 'Spinward · Port (+s/-u)',
};

const lightScratch = createLightSample();

function cleanZero(n: number): number {
  return n === 0 ? 0 : n;
}

function finiteOr(v: unknown, fallback: number): number {
  return typeof v === 'number' && Number.isFinite(v) ? cleanZero(v) : fallback;
}

function positiveOr(v: unknown, fallback: number): number {
  return typeof v === 'number' && Number.isFinite(v) && v > 0 ? v : fallback;
}

export function signedAngleDeg(deg: number): number {
  if (!Number.isFinite(deg)) return 0;
  let d = floorMod(deg + 180, 360) - 180;
  if (d <= -180) d += 360;
  return cleanZero(d);
}

/**
 * Reduces `(ts0, s)` cleanly modulo `circumferenceM` without multiplying `ts0 * TILE_BASE_M`
 * directly, keeping Float64 `ts0 = 1e308` finite and seam-continuous across `s = 0`.
 */
export function safeModCircumferenceM(
  pos: RingPos | null | undefined,
  circumferenceM: number,
): number {
  const circ = positiveOr(circumferenceM, DEFAULT_CIRC_M);
  if (!pos || typeof pos !== 'object') return 0;
  const ts0 = finiteOr(pos.ts0, 0);
  const s = finiteOr(pos.s, 0);
  const circTiles = circ / TILE_BASE_M;
  const modTiles = circTiles > 0 && Number.isFinite(circTiles) ? floorMod(ts0, circTiles) : 0;
  return cleanZero(floorMod(modTiles * TILE_BASE_M + s, circ));
}

export function formatCompassBearing(deg: number): string {
  const clean = cleanZero(floorMod(finiteOr(deg, 0), 360));
  const rounded = Math.round(clean) % 360;
  return `${String(rounded).padStart(3, '0')}°`;
}

export function formatCompassSignedDeg(deg: number): string {
  const clean = Math.round(signedAngleDeg(finiteOr(deg, 0)));
  if (clean === 0) return '0°';
  return clean > 0 ? `+${clean}°` : `${clean}°`;
}

export function formatCompassDistanceM(meters: number): string {
  const m = finiteOr(meters, 0);
  const abs = Math.abs(m);
  const sign = m < 0 ? '-' : '';
  if (abs >= 1_000_000) return `${sign}${(abs / 1_000_000).toFixed(2)} Mm`;
  if (abs >= 10_000) return `${sign}${(abs / 1_000).toFixed(1)} km`;
  if (abs >= 1_000) return `${sign}${(abs / 1_000).toFixed(2)} km`;
  return `${sign}${Math.round(abs)} m`;
}

/**
 * Projects a relative bearing (deg clockwise from 12-o'clock top) onto an SVG circle.
 * Uses `@arcward/detmath` (`dsin`/`dcos`) exclusively.
 */
export function compassPolarPoint(
  cx: number,
  cy: number,
  radius: number,
  relDeg: number,
): { readonly x: number; readonly y: number } {
  const rad = finiteOr(relDeg, 0) * RAD_PER_DEG;
  return {
    x: cleanZero(cx + radius * dsin(rad)),
    y: cleanZero(cy - radius * dcos(rad)),
  };
}

function resolveSolarStatus(
  spec: RingSpec,
  sunVisible: number,
  skyLight: number,
  solarElevDeg: number,
): SolarVisibilityLabel {
  const kind = spec.light?.kind ?? 'orbital';
  if (kind === 'squares') {
    if (sunVisible >= 0.85) return solarElevDeg >= 75 ? 'Zenith Star' : 'Daylight';
    if (sunVisible > 0.04) return 'Penumbra';
    return skyLight >= 0.08 ? 'Shadow-Plate Eclipse' : 'Nightfall';
  }
  if (sunVisible >= 0.5) return solarElevDeg >= 75 ? 'Zenith Star' : 'Daylight';
  if (skyLight >= 0.08) return 'Archlit';
  return 'Nightfall';
}

function resolveArchAlignment(
  headingDeg: number,
  pitchDeg: number,
): { readonly label: ArchAlignmentLabel; readonly archCenterRelDeg: number } {
  const spinRel = signedAngleDeg(0 - headingDeg);
  const antiRel = signedAngleDeg(180 - headingDeg);
  const nearerArchRel = Math.abs(spinRel) <= Math.abs(antiRel) ? spinRel : antiRel;
  if (pitchDeg >= 52) {
    return { label: 'Overhead Arch', archCenterRelDeg: nearerArchRel };
  }
  if (Math.abs(spinRel) <= 45) {
    return { label: 'Spinward Arch', archCenterRelDeg: spinRel };
  }
  if (Math.abs(antiRel) <= 45) {
    return { label: 'Anti-Spinward Arch', archCenterRelDeg: antiRel };
  }
  return { label: 'Rim Horizon', archCenterRelDeg: nearerArchRel };
}

/**
 * Evaluates a deterministic Star Compass snapshot for `(spec, pos, look, timeS)`.
 * Camera convention (`packages/render/src/frame/camera.ts`):
 * - `yaw = 0` looks along `+s` (Spinward), turning right toward `+u` (Starboard Rim = `90°`).
 * - `pitch > 0` looks upward toward the ring axis (`+z` Overhead Arch).
 */
export function evaluateStarCompass(
  spec: RingSpec,
  pos: RingPos | null | undefined,
  look: readonly [number, number] | null | undefined,
  timeS: number,
): StarCompassSnapshot {
  const ringName = typeof spec?.name === 'string' && spec.name ? spec.name : 'arcward-ring';
  const radiusM = positiveOr(spec?.radiusM, DEFAULT_RADIUS_M);
  const circM = positiveOr(spec?.circumferenceM, 2 * Math.PI * radiusM);
  const widthM = positiveOr(spec?.widthM, DEFAULT_WIDTH_M);
  const gravityG = positiveOr(spec?.gravityG, 0.99);
  const halfWidthM = widthM * 0.5;

  const safeAbsS = safeModCircumferenceM(pos, circM);
  const sFraction = cleanZero(clamp(safeAbsS / circM, 0, 1));
  const uM = finiteOr(pos?.u, 0);
  const hM = finiteOr(pos?.h, 0);
  const safeTimeS = finiteOr(timeS, 0);

  const yawRad = finiteOr(look?.[0], 0);
  const pitchRad = clamp(finiteOr(look?.[1], 0), -Math.PI * 0.5, Math.PI * 0.5);
  const headingDeg = cleanZero(floorMod(yawRad * DEG_PER_RAD, 360));
  const pitchDeg = cleanZero(pitchRad * DEG_PER_RAD);

  const octantIdx = Math.round(headingDeg / 45) % 8;
  const cardinal = CARDINALS_8[octantIdx] ?? 'SPN';
  const cardinalTitle = CARDINAL_TITLES[cardinal];

  const spinRelDeg = signedAngleDeg(0 - headingDeg);
  const antiRelDeg = signedAngleDeg(180 - headingDeg);
  const starboardRelDeg = signedAngleDeg(90 - headingDeg);
  const portRelDeg = signedAngleDeg(270 - headingDeg);

  lightAtInto(spec, safeAbsS, uM, safeTimeS, lightScratch);
  const dayFraction = cleanZero(dayFractionAt(spec, safeAbsS, safeTimeS));
  const sx = finiteOr(lightScratch.sunDirLocal[0], 0);
  const sy = finiteOr(lightScratch.sunDirLocal[1], 0);
  const sz = finiteOr(lightScratch.sunDirLocal[2], 1);
  const solarHoriz = dhypot(sx, sy);
  const solarBearingDeg =
    solarHoriz > 1e-4 ? cleanZero(floorMod(datan2(sy, sx) * DEG_PER_RAD, 360)) : headingDeg;
  const solarRelDeg = signedAngleDeg(solarBearingDeg - headingDeg);
  const solarElevDeg = cleanZero(datan2(sz, solarHoriz) * DEG_PER_RAD);
  const sunVisible = cleanZero(clamp(finiteOr(lightScratch.sunVisible, 0), 0, 1));
  const skyLight = cleanZero(clamp(finiteOr(lightScratch.skyLight, 0), 0, 1));
  const solarStatus = resolveSolarStatus(spec, sunVisible, skyLight, solarElevDeg);

  const arch = resolveArchAlignment(headingDeg, pitchDeg);
  const archAxisDeltaZ = Math.max(1, 2 * radiusM - hM);
  const archTiltDeg = cleanZero(datan2(-uM, archAxisDeltaZ) * DEG_PER_RAD);
  const uNorm = cleanZero(clamp(uM / halfWidthM, -1, 1));
  const rimClearanceM = cleanZero(Math.max(0, halfWidthM - Math.abs(uM)));
  const spinSpeedKms = cleanZero(
    dsqrt(Math.max(0, gravityG * EARTH_GRAVITY_MPS2 * radiusM)) / 1_000,
  );

  return {
    ringName,
    headingDeg,
    pitchDeg,
    cardinal,
    cardinalTitle,
    spinRelDeg,
    antiRelDeg,
    starboardRelDeg,
    portRelDeg,
    solarBearingDeg,
    solarRelDeg,
    solarElevDeg,
    solarStatus,
    sunVisible,
    skyLight,
    dayFraction,
    archAlignment: arch.label,
    archTiltDeg,
    archCenterRelDeg: arch.archCenterRelDeg,
    uNorm,
    rimClearanceM,
    uM,
    hM,
    sFraction,
    spinSpeedKms,
  };
}
