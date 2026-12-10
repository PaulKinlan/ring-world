// Geometric triangulation and illumination model for ?flags=arch-lens (#2330).
// Pure TypeScript using @arcward/core, @arcward/detmath, and @arcward/light.
// Zero banned Math.* transcendentals, Date, setTimeout, or raw performance.now.

import {
  absS,
  deltaPosS,
  normalisePos,
  type RingPos,
  type RingSpec,
  TILE_BASE_M,
} from '@arcward/core';
import { clamp, datan2, dcos, dhypot, dsin, dsqrt, floorMod } from '@arcward/detmath';
import { createLightSample, dayFractionAt, lightAtInto } from '@arcward/light';

const PI = Math.PI;
const TWO_PI = PI * 2;
const RAD_TO_DEG = 180 / PI;
const SPEED_OF_LIGHT_MPS = 299_792_458;
const DEFAULT_FOV_RAD = 1.2;

export type ArchLensTargetId =
  | 'auto'
  | 'antipode'
  | 'spin-shoulder'
  | 'anti-shoulder'
  | 'spin-ridge'
  | 'stbd-rim'
  | 'port-rim';

export const ARCH_LENS_TARGETS: readonly { id: ArchLensTargetId; label: string }[] = [
  { id: 'auto', label: 'Reticle' },
  { id: 'antipode', label: 'Antipode' },
  { id: 'spin-shoulder', label: 'Spin 90°' },
  { id: 'anti-shoulder', label: 'Anti 90°' },
  { id: 'spin-ridge', label: 'Ridge 30°' },
  { id: 'stbd-rim', label: 'Stbd Rim' },
  { id: 'port-rim', label: 'Port Rim' },
];

export interface ArchLensTargetReading {
  readonly id: ArchLensTargetId;
  readonly label: string;
  readonly kindLabel: string;
  readonly chordDistM: number;
  readonly arcDistM: number;
  readonly elevationDeg: number;
  readonly bearingDeg: number;
  readonly apparentWidthDeg: number;
  readonly lightTravelMs: number;
  readonly localDayFraction: number;
  readonly solarPhaseLabel: string;
  readonly sunVisible: number;
  readonly reticleX: number;
  readonly reticleY: number;
  readonly inFov: boolean;
}

export interface ArchLensSnapshot {
  readonly valid: boolean;
  readonly selectedTargetId: ArchLensTargetId;
  readonly activeTarget: ArchLensTargetReading;
  readonly reticleAim: ArchLensTargetReading;
  readonly landmarks: readonly ArchLensTargetReading[];
  readonly observerHeadingDeg: number;
  readonly observerPitchDeg: number;
  readonly observerAltitudeM: number;
  readonly ringRadiusM: number;
  readonly ringWidthM: number;
  readonly scaleErrorNote: string;
}

export interface ArchLensPrefs {
  readonly selectedTargetId: ArchLensTargetId;
}

export const ARCH_LENS_PREFS_KEY = 'arcward.arch-lens.v1';

export function cleanZero(n: number): number {
  if (!Number.isFinite(n) || n === 0) return 0;
  return n;
}

export function isValidArchLensSpec(spec: RingSpec | null | undefined): spec is RingSpec {
  if (!spec || typeof spec !== 'object') return false;
  return (
    Number.isFinite(spec.circumferenceM) &&
    spec.circumferenceM >= TILE_BASE_M &&
    Number.isFinite(spec.radiusM) &&
    spec.radiusM > 0 &&
    Number.isFinite(spec.widthM) &&
    spec.widthM > 0
  );
}

/**
 * Reduces arbitrarily large `ts0` (including `1e308`) modulo ring tile count before
 * calling `normalisePos`, eliminating precision loss and `-0` artifacts.
 */
export function sanitizeArchPos(
  pos: Partial<RingPos> | null | undefined,
  circumferenceM: number,
): RingPos {
  if (!Number.isFinite(circumferenceM) || circumferenceM < TILE_BASE_M) {
    return { ts0: 0, s: 0, u: 0, h: 0 };
  }
  const tiles = circumferenceM / TILE_BASE_M;
  const rawTs0 = pos && typeof pos.ts0 === 'number' && Number.isFinite(pos.ts0) ? pos.ts0 : 0;
  const rawS = pos && typeof pos.s === 'number' && Number.isFinite(pos.s) ? pos.s : 0;
  const rawU = pos && typeof pos.u === 'number' && Number.isFinite(pos.u) ? pos.u : 0;
  const rawH = pos && typeof pos.h === 'number' && Number.isFinite(pos.h) ? pos.h : 0;
  const ts0Int = Math.floor(rawTs0);
  const wrappedTs0 = floorMod(ts0Int, tiles);
  const fracTileM = (rawTs0 - ts0Int) * TILE_BASE_M;
  const norm = normalisePos(
    { ts0: wrappedTs0, s: rawS + fracTileM, u: rawU, h: rawH },
    circumferenceM,
  );
  return {
    ts0: cleanZero(norm.ts0),
    s: cleanZero(norm.s),
    u: cleanZero(norm.u),
    h: cleanZero(norm.h),
  };
}

export function isArchLensTargetId(v: unknown): v is ArchLensTargetId {
  return ARCH_LENS_TARGETS.some((t) => t.id === v);
}

export function loadArchLensPrefs(storage?: Pick<Storage, 'getItem'> | null): ArchLensPrefs {
  const s = storage === undefined ? safeLocalStorage() : storage;
  if (!s) return { selectedTargetId: 'auto' };
  try {
    const raw = s.getItem(ARCH_LENS_PREFS_KEY);
    if (!raw) return { selectedTargetId: 'auto' };
    const parsed: unknown = JSON.parse(raw);
    if (
      parsed &&
      typeof parsed === 'object' &&
      !Array.isArray(parsed) &&
      Object.hasOwn(parsed, 'selectedTargetId')
    ) {
      const candidate = (parsed as { selectedTargetId?: unknown }).selectedTargetId;
      if (isArchLensTargetId(candidate)) {
        return { selectedTargetId: candidate };
      }
    }
  } catch {
    // Ignore storage read / JSON parse errors.
  }
  return { selectedTargetId: 'auto' };
}

export function saveArchLensPrefs(
  prefs: ArchLensPrefs,
  storage?: Pick<Storage, 'setItem'> | null,
): void {
  const s = storage === undefined ? safeLocalStorage() : storage;
  if (!s) return;
  try {
    s.setItem(ARCH_LENS_PREFS_KEY, JSON.stringify({ selectedTargetId: prefs.selectedTargetId }));
  } catch {
    // Ignore private-mode / quota errors.
  }
}

function safeLocalStorage(): Storage | null {
  try {
    return typeof globalThis.localStorage !== 'undefined' ? globalThis.localStorage : null;
  } catch {
    return null;
  }
}

function formatSolarPhase(dayFrac: number, sunVis: number): string {
  if (sunVis <= 0.05) {
    return dayFrac >= 0.15 && dayFrac <= 0.85 ? 'Eclipse Umbra' : 'Ring Night';
  }
  if (dayFrac < 0.2 || dayFrac >= 0.85) return 'Nightfall';
  if (dayFrac < 0.35) return 'Dawn Arc';
  if (dayFrac < 0.65) return 'Solar Noon';
  return 'Dusk Arc';
}

export function formatDistanceCompact(meters: number): string {
  if (!Number.isFinite(meters) || meters <= 0) return '0 m';
  if (meters >= 1_000_000) return `${(meters / 1_000_000).toFixed(2)} Mm`;
  if (meters >= 1_000) return `${(meters / 1_000).toFixed(2)} km`;
  return `${meters.toFixed(0)} m`;
}

export function formatSignedArcCompact(meters: number): string {
  const clean = cleanZero(meters);
  const abs = clean < 0 ? -clean : clean;
  const sign = clean > 0 ? '+' : clean < 0 ? '-' : '';
  return `${sign}${formatDistanceCompact(abs)}`;
}

export function formatLightTime(ms: number): string {
  if (!Number.isFinite(ms) || ms <= 0) return '0.00 ms';
  if (ms >= 1_000) return `${(ms / 1_000).toFixed(3)} s`;
  if (ms >= 10) return `${ms.toFixed(1)} ms`;
  return `${ms.toFixed(2)} ms`;
}

function makeEmptyReading(id: ArchLensTargetId, label: string): ArchLensTargetReading {
  return {
    id,
    label,
    kindLabel: 'No Ring Spec',
    chordDistM: 0,
    arcDistM: 0,
    elevationDeg: 0,
    bearingDeg: 0,
    apparentWidthDeg: 0,
    lightTravelMs: 0,
    localDayFraction: 0,
    solarPhaseLabel: 'Unknown',
    sunVisible: 0,
    reticleX: 0,
    reticleY: 0,
    inFov: false,
  };
}

interface FrameBasis {
  readonly yaw: number;
  readonly pitch: number;
  readonly fx: number;
  readonly fy: number;
  readonly fz: number;
  readonly rx: number;
  readonly ry: number;
  readonly ux: number;
  readonly uy: number;
  readonly uz: number;
  readonly halfFov: number;
}

function buildFrameBasis(yawRad: number, pitchRad: number, fovRad: number): FrameBasis {
  const yaw = Number.isFinite(yawRad) ? floorMod(yawRad, TWO_PI) : 0;
  const pitch = Number.isFinite(pitchRad) ? clamp(pitchRad, -PI * 0.495, PI * 0.495) : 0;
  const fov = Number.isFinite(fovRad) && fovRad > 0.1 && fovRad < PI ? fovRad : DEFAULT_FOV_RAD;
  const cy = dcos(yaw);
  const sy = dsin(yaw);
  const cp = dcos(pitch);
  const sp = dsin(pitch);
  return {
    yaw,
    pitch,
    fx: cp * cy,
    fy: cp * sy,
    fz: sp,
    rx: -sy,
    ry: cy,
    ux: -sp * cy,
    uy: -sp * sy,
    uz: cp,
    halfFov: fov * 0.5,
  };
}

function projectToReticle(
  lx: number,
  ly: number,
  lz: number,
  basis: FrameBasis,
): { readonly reticleX: number; readonly reticleY: number; readonly inFov: boolean } {
  const fwd = lx * basis.fx + ly * basis.fy + lz * basis.fz;
  const rightProj = lx * basis.rx + ly * basis.ry;
  const upProj = lx * basis.ux + ly * basis.uy + lz * basis.uz;
  const offAxis = dhypot(rightProj, upProj);
  const angle = datan2(offAxis, fwd);
  const inFov = fwd > 0 && angle <= basis.halfFov;
  if (offAxis <= 1e-9) {
    return { reticleX: 0, reticleY: fwd >= 0 ? 0 : -0.94, inFov };
  }
  const scale = clamp(angle / basis.halfFov, 0, 0.94) / offAxis;
  return {
    reticleX: cleanZero(rightProj * scale),
    // SVG +Y points downward, so negate camera +up.
    reticleY: cleanZero(-upProj * scale),
    inFov,
  };
}

function sampleIlluminationAtArc(
  spec: RingSpec,
  obsPos: RingPos,
  arcDistM: number,
  targetU: number,
  timeS: number,
  outSample: ReturnType<typeof createLightSample>,
): { readonly arcDistM: number; readonly dayFraction: number; readonly sunVisible: number } {
  const C = spec.circumferenceM;
  const clampedU = clamp(targetU, -spec.widthM * 0.5, spec.widthM * 0.5);
  const targetPos = sanitizeArchPos(
    { ts0: obsPos.ts0, s: obsPos.s + arcDistM, u: clampedU, h: 0 },
    C,
  );
  const signedArc = cleanZero(deltaPosS(obsPos, targetPos, C));
  const targetAbsS = absS(targetPos);
  const safeTime = Number.isFinite(timeS) ? timeS : 0;
  lightAtInto(spec, targetAbsS, clampedU, safeTime, outSample);
  const rawDay = dayFractionAt(spec, targetAbsS, safeTime);
  const localDayFraction = cleanZero(Number.isFinite(rawDay) ? floorMod(rawDay, 1) : 0);
  const sunVisible = clamp(Number.isFinite(outSample.sunVisible) ? outSample.sunVisible : 0, 0, 1);
  return { arcDistM: signedArc, dayFraction: localDayFraction, sunVisible };
}

function buildLandmarkReading(
  id: ArchLensTargetId,
  label: string,
  kindLabel: string,
  phiRad: number,
  targetU: number,
  targetH: number,
  spec: RingSpec,
  obsPos: RingPos,
  timeS: number,
  basis: FrameBasis,
  lightSample: ReturnType<typeof createLightSample>,
): ArchLensTargetReading {
  const R = spec.radiusM;
  const W = spec.widthM;
  const rimH =
    Number.isFinite(spec.rimWallHeightM) && spec.rimWallHeightM > 0 ? spec.rimWallHeightM : 1_600;
  const rObs = clamp(R - obsPos.h, 1, 4 * R);
  const rTgt = clamp(R - targetH, 1, 4 * R);
  const lx = rTgt * dsin(phiRad);
  const ly = targetU - obsPos.u;
  const lz = rObs - rTgt * dcos(phiRad);
  const chordDistM = cleanZero(dsqrt(lx * lx + ly * ly + lz * lz));
  const horiz = dhypot(lx, ly);
  const elevationDeg = cleanZero(datan2(lz, horiz) * RAD_TO_DEG);
  const bearingDeg = cleanZero(floorMod(datan2(ly, lx) * RAD_TO_DEG, 360));
  const horizXZ = dhypot(lx, lz);
  const spanRad =
    id === 'stbd-rim' || id === 'port-rim'
      ? datan2(rimH, Math.max(chordDistM, 1))
      : 2 * datan2(W * 0.5, Math.max(horizXZ, 1));
  const apparentWidthDeg = cleanZero(spanRad * RAD_TO_DEG);
  const lightTravelMs = cleanZero((chordDistM / SPEED_OF_LIGHT_MPS) * 1_000);
  const rawArc = phiRad * R;
  const illum = sampleIlluminationAtArc(spec, obsPos, rawArc, targetU, timeS, lightSample);
  const proj = projectToReticle(lx, ly, lz, basis);
  return {
    id,
    label,
    kindLabel,
    chordDistM,
    arcDistM: illum.arcDistM,
    elevationDeg,
    bearingDeg,
    apparentWidthDeg,
    lightTravelMs,
    localDayFraction: illum.dayFraction,
    solarPhaseLabel: formatSolarPhase(illum.dayFraction, illum.sunVisible),
    sunVisible: illum.sunVisible,
    reticleX: proj.reticleX,
    reticleY: proj.reticleY,
    inFov: proj.inFov,
  };
}

function computeReticleAimReading(
  spec: RingSpec,
  obsPos: RingPos,
  timeS: number,
  basis: FrameBasis,
  lightSample: ReturnType<typeof createLightSample>,
): ArchLensTargetReading {
  const R = spec.radiusM;
  const W = spec.widthM;
  const halfW = W * 0.5;
  const rimH =
    Number.isFinite(spec.rimWallHeightM) && spec.rimWallHeightM > 0 ? spec.rimWallHeightM : 1_600;
  const rObs = clamp(R - obsPos.h, 1, 4 * R);
  const { fx, fy, fz } = basis;

  const a = fx * fx + fz * fz;
  const b = -2 * rObs * fz;
  const c = rObs * rObs - R * R;
  const disc = b * b - 4 * a * c;

  let tCyl = -1;
  if (a > 1e-8 && disc >= 0) {
    const sq = dsqrt(disc);
    const t1 = (-b - sq) / (2 * a);
    const t2 = (-b + sq) / (2 * a);
    if (t1 > 0.5) tCyl = t1;
    else if (t2 > 0.5) tCyl = t2;
  }

  let bestT = tCyl;
  let hitRim: 'stbd' | 'port' | null = null;
  const absFy = fy < 0 ? -fy : fy;
  if (absFy > 1e-6) {
    const rimU = fy > 0 ? halfW : -halfW;
    const tRim = (rimU - obsPos.u) / fy;
    if (tRim > 0.5 && (bestT <= 0 || tRim < bestT)) {
      const rx = tRim * fx;
      const rz = tRim * fz - rObs;
      const rAtRim = dhypot(rx, rz);
      const wallDepth = R - rAtRim;
      if (wallDepth >= -50 && wallDepth <= rimH * 2) {
        bestT = tRim;
        hitRim = fy > 0 ? 'stbd' : 'port';
      }
    }
  }

  // Parallel rim-floor ray fallback (looking strictly along +/-u with fz == 0, fx == 0):
  // project to closest rim edge cleanly so output stays finite.
  if (bestT <= 0) {
    const fallbackT =
      absFy > 1e-6 ? Math.max(1, (halfW - obsPos.u * (fy >= 0 ? 1 : -1)) / absFy) : 2 * R;
    bestT = fallbackT;
    if (absFy > 1e-6) hitRim = fy >= 0 ? 'stbd' : 'port';
  }

  const hx = bestT * fx;
  const hy = bestT * fy;
  const hz = bestT * fz;
  const phiRad = datan2(hx, rObs - hz);
  const elevDeg = cleanZero(datan2(hz, dhypot(hx, hy)) * RAD_TO_DEG);
  const bearingDeg = cleanZero(floorMod(basis.yaw * RAD_TO_DEG, 360));
  const targetU = clamp(obsPos.u + hy, -halfW, halfW);
  const illum = sampleIlluminationAtArc(spec, obsPos, phiRad * R, targetU, timeS, lightSample);

  let kindLabel = 'Ring Horizon';
  if (hitRim === 'stbd') kindLabel = 'Starboard Rim Wall';
  else if (hitRim === 'port') kindLabel = 'Port Rim Wall';
  else if (elevDeg >= 72) kindLabel = 'Antipode Arc';
  else if (elevDeg >= 16) kindLabel = illum.arcDistM >= 0 ? 'Spinward Arch' : 'Anti-Spinward Arch';

  const horizXZ = dhypot(hx, hz);
  const spanRad = hitRim
    ? datan2(rimH, Math.max(bestT, 1))
    : 2 * datan2(W * 0.5, Math.max(horizXZ, 1));

  return {
    id: 'auto',
    label: 'Reticle',
    kindLabel,
    chordDistM: cleanZero(bestT),
    arcDistM: illum.arcDistM,
    elevationDeg: elevDeg,
    bearingDeg,
    apparentWidthDeg: cleanZero(spanRad * RAD_TO_DEG),
    lightTravelMs: cleanZero((bestT / SPEED_OF_LIGHT_MPS) * 1_000),
    localDayFraction: illum.dayFraction,
    solarPhaseLabel: formatSolarPhase(illum.dayFraction, illum.sunVisible),
    sunVisible: illum.sunVisible,
    reticleX: 0,
    reticleY: 0,
    inFov: true,
  };
}

/**
 * Evaluates a complete deterministic Arch Lens triangulation snapshot for the observer pose.
 */
export function evaluateArchLens(
  spec: RingSpec | null | undefined,
  pos: Partial<RingPos> | null | undefined,
  look: readonly [number, number] | null | undefined,
  timeS: number,
  selectedTargetId: ArchLensTargetId = 'auto',
  fovRad = DEFAULT_FOV_RAD,
): ArchLensSnapshot {
  if (!isValidArchLensSpec(spec)) {
    const empty = makeEmptyReading('auto', 'Reticle');
    return {
      valid: false,
      selectedTargetId,
      activeTarget: empty,
      reticleAim: empty,
      landmarks: [],
      observerHeadingDeg: 0,
      observerPitchDeg: 0,
      observerAltitudeM: 0,
      ringRadiusM: 0,
      ringWidthM: 0,
      scaleErrorNote: 'Waiting for ring spec',
    };
  }

  const obsPos = sanitizeArchPos(pos, spec.circumferenceM);
  const yaw = look && Number.isFinite(look[0]) ? look[0] : 0;
  const pitch = look && Number.isFinite(look[1]) ? look[1] : 0;
  const basis = buildFrameBasis(yaw, pitch, fovRad);
  const lightSample = createLightSample();
  const halfW = spec.widthM * 0.5;
  const rimH =
    Number.isFinite(spec.rimWallHeightM) && spec.rimWallHeightM > 0 ? spec.rimWallHeightM : 1_600;

  const reticleAim = computeReticleAimReading(spec, obsPos, timeS, basis, lightSample);

  const landmarks: ArchLensTargetReading[] = [
    buildLandmarkReading(
      'antipode',
      'Antipode',
      'Antipode Arc',
      PI,
      obsPos.u,
      0,
      spec,
      obsPos,
      timeS,
      basis,
      lightSample,
    ),
    buildLandmarkReading(
      'spin-shoulder',
      'Spin 90°',
      'Spinward Arch Shoulder',
      PI * 0.5,
      0,
      0,
      spec,
      obsPos,
      timeS,
      basis,
      lightSample,
    ),
    buildLandmarkReading(
      'anti-shoulder',
      'Anti 90°',
      'Anti-Spin Arch Shoulder',
      -PI * 0.5,
      0,
      0,
      spec,
      obsPos,
      timeS,
      basis,
      lightSample,
    ),
    buildLandmarkReading(
      'spin-ridge',
      'Ridge 30°',
      'Spinward Horizon Ridge',
      PI / 6,
      0,
      0,
      spec,
      obsPos,
      timeS,
      basis,
      lightSample,
    ),
    buildLandmarkReading(
      'stbd-rim',
      'Stbd Rim',
      'Starboard Rim Wall',
      0,
      halfW,
      rimH,
      spec,
      obsPos,
      timeS,
      basis,
      lightSample,
    ),
    buildLandmarkReading(
      'port-rim',
      'Port Rim',
      'Port Rim Wall',
      0,
      -halfW,
      rimH,
      spec,
      obsPos,
      timeS,
      basis,
      lightSample,
    ),
  ];

  const selected =
    selectedTargetId === 'auto'
      ? reticleAim
      : (landmarks.find((l) => l.id === selectedTargetId) ?? reticleAim);

  return {
    valid: true,
    selectedTargetId,
    activeTarget: selected,
    reticleAim,
    landmarks,
    observerHeadingDeg: cleanZero(floorMod(basis.yaw * RAD_TO_DEG, 360)),
    observerPitchDeg: cleanZero(basis.pitch * RAD_TO_DEG),
    observerAltitudeM: cleanZero(obsPos.h),
    ringRadiusM: cleanZero(spec.radiusM),
    ringWidthM: cleanZero(spec.widthM),
    scaleErrorNote: '',
  };
}
