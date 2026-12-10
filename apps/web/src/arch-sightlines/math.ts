// Pure float64 ring-arch projection, gaze intersection, and shadow-square eclipse math
// for `?flags=arch-sightlines` (issue #297). Matches `packages/render/src/sky/geometry.ts`,
// `packages/render/src/frame/camera.ts`, and `packages/light/src/squares.ts` without
// allocating inside per-frame paths.
import {
  floorMod,
  type LightSample,
  type RingPos,
  type RingSpec,
  TILE_BASE_M,
} from '@arcward/core';
import { fract } from '@arcward/detmath';
import { dayFractionAt, lightAtInto } from '@arcward/light';

const TWO_PI = 2 * Math.PI;
const HALF_PI = 0.5 * Math.PI;
const DEG = Math.PI / 180;
const RAD_TO_DEG = 180 / Math.PI;

/** Matches `MIN_ALPHA_RAD` in `packages/light/src/constants.ts`. */
const MIN_ALPHA_RAD = 1e-4;

/** Exact IAU 2012 astronomical unit (metres), matching `docs/design/01-physics-and-scale.md`. */
export const AU_M = 149_597_870_700;

/** Minimum angular separation along the ring before gaze ray reads as overhead arch rather than horizon. */
export const MIN_ARCH_GAZE_PHI_RAD = 0.04;

/** Feature flag query token enabling the overhead arch sightlines overlay. */
export const ARCH_SIGHTLINES_FLAG = 'arch-sightlines';

/** Signed angular offsets (degrees relative to viewer along +s spinward) marked on the arch. */
export const ARCH_LANDMARK_SPECS: readonly ArchLandmarkSpec[] = [
  { angleDeg: -135, angleRad: -135 * DEG, major: false },
  { angleDeg: -90, angleRad: -90 * DEG, major: true },
  { angleDeg: -45, angleRad: -45 * DEG, major: false },
  { angleDeg: 45, angleRad: 45 * DEG, major: false },
  { angleDeg: 90, angleRad: 90 * DEG, major: true },
  { angleDeg: 135, angleRad: 135 * DEG, major: false },
  { angleDeg: 180, angleRad: Math.PI, major: true },
];

export interface ArchLandmarkSpec {
  readonly angleDeg: number;
  readonly angleRad: number;
  readonly major: boolean;
}

export interface ArchLocalVec {
  dx: number;
  dy: number;
  dz: number;
  distanceM: number;
}

export interface ProjectedPoint {
  x: number;
  y: number;
  ndcX: number;
  ndcY: number;
  visible: boolean;
}

export interface ArchGazeHit {
  hit: boolean;
  phiRad: number;
  sNorm: number;
  uM: number;
  uNorm: number;
  distanceM: number;
  /** 1-based physical shadow square index covering the hit sector, or 0 when not eclipsed / non-squares ring. */
  plateIndex: number;
}

export type EclipsePhase = 'Sunlit' | 'Dusk' | 'Eclipse' | 'Dawn';

export interface ShadowEclipseStatus {
  phase: EclipsePhase;
  inEclipse: boolean;
  alwaysEclipsed: boolean;
  /** Seconds until dusk first contact (when sunlit) or until dawn clears the star disc (when eclipsed). */
  secondsToTransition: number;
  /** Plate-ring angular speed relative to the habitable ring, degrees per hour. */
  omegaDegPerHour: number;
  /** 1-based physical index of the oncoming (or currently eclipsing) shadow square. */
  plateIndex: number;
  /** Signed angular offset along the ring (rad, (-pi, pi]) to that plate's active boundary edge. */
  activeEdgePhiRad: number;
}

export interface ArchShadowEdge {
  /** Signed angular offset along the ring (rad, (-pi, pi]) of the shadow leading/trailing edge. */
  phiRad: number;
  /** Normalised position round the ring in [0, 1). */
  sNorm: number;
  /** 1-based physical shadow square index. */
  plateIndex: number;
  /** True for the edge that will cross the viewer's own overhead zenith next. */
  oncoming: boolean;
  /** True for a leading (+s, dusk) edge; false for a trailing (-s, dawn) edge. */
  isLeading: boolean;
}

export function createArchLocalVec(): ArchLocalVec {
  return { dx: 0, dy: 0, dz: 0, distanceM: 0 };
}

export function createProjectedPoint(): ProjectedPoint {
  return { x: 0, y: 0, ndcX: 0, ndcY: 0, visible: false };
}

export function createArchGazeHit(): ArchGazeHit {
  return { hit: false, phiRad: 0, sNorm: 0, uM: 0, uNorm: 0, distanceM: 0, plateIndex: 0 };
}

export function createShadowEclipseStatus(): ShadowEclipseStatus {
  return {
    phase: 'Sunlit',
    inEclipse: false,
    alwaysEclipsed: false,
    secondsToTransition: 0,
    omegaDegPerHour: 0,
    plateIndex: 0,
    activeEdgePhiRad: 0,
  };
}

export function createArchShadowEdge(): ArchShadowEdge {
  return { phiRad: 0, sNorm: 0, plateIndex: 0, oncoming: false, isLeading: true };
}

function isPlainRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function ownFiniteNumber(rec: Record<string, unknown>, key: string): number | null {
  if (!Object.hasOwn(rec, key)) return null;
  const v = rec[key];
  return typeof v === 'number' && Number.isFinite(v) ? v : null;
}

/** Float64 normalised coordinate along the ring circumference in [0, 1), continuous across s = 0. */
export function ringFractionOfPos(pos: RingPos, circumferenceM: number): number {
  if (!isPlainRecord(pos) || !Number.isFinite(circumferenceM) || circumferenceM <= 0) {
    return 0;
  }
  const ts0 = ownFiniteNumber(pos, 'ts0');
  const s = ownFiniteNumber(pos, 's');
  if (ts0 === null || s === null) {
    return 0;
  }
  const absProd = ts0 * TILE_BASE_M;
  if (Number.isFinite(absProd) && Math.abs(ts0) <= 1e14 && Math.abs(s) <= 1e14) {
    const frac = floorMod(absProd + s, circumferenceM) / circumferenceM;
    return frac === 0 ? 0 : frac;
  }
  const tileRem = floorMod(TILE_BASE_M, circumferenceM);
  const ts0Mod = floorMod(ts0, circumferenceM);
  const prod = ts0Mod * tileRem;
  const wrappedS = floorMod(s, circumferenceM);
  const total = Number.isFinite(prod)
    ? floorMod(floorMod(prod, circumferenceM) + wrappedS, circumferenceM)
    : wrappedS;
  if (!Number.isFinite(total)) return 0;
  const frac = total / circumferenceM;
  return frac === 0 ? 0 : frac;
}

/** Wraps an angle in radians into (-pi, pi]. */
export function wrapSignedAngle(rad: number): number {
  if (!Number.isFinite(rad)) return 0;
  const wrapped = floorMod(rad + Math.PI, TWO_PI) - Math.PI;
  return wrapped <= -Math.PI ? Math.PI : wrapped;
}

/**
 * Exact dimensionless vector (units of ring radius R) from camera `(phi = 0, u0M, h0M)` to a
 * point on the inner habitable cylinder at signed spinward offset `phiRad` and across offset
 * `uTargetM`. Local frame matches `camera.ts`: `+x = +s`, `+y = +u`, `+z = +h`.
 */
export function archLocalVector(
  phiRad: number,
  uTargetM: number,
  u0M: number,
  h0M: number,
  radiusM: number,
  out: ArchLocalVec,
): ArchLocalVec {
  if (!out || typeof out !== 'object') {
    return { dx: 0, dy: 0, dz: 0, distanceM: 0 };
  }
  if (
    !Number.isFinite(phiRad) ||
    !Number.isFinite(uTargetM) ||
    !Number.isFinite(u0M) ||
    !Number.isFinite(h0M) ||
    !Number.isFinite(radiusM) ||
    radiusM <= 0
  ) {
    out.dx = 0;
    out.dy = 0;
    out.dz = 0;
    out.distanceM = 0;
    return out;
  }
  const half = 0.5 * phiRad;
  const sinHalf = Math.sin(half);
  const dx = Math.sin(phiRad);
  const dy = (uTargetM - u0M) / radiusM;
  const dz = 2 * sinHalf * sinHalf - h0M / radiusM;
  out.dx = dx;
  out.dy = dy;
  out.dz = dz;
  out.distanceM = radiusM * Math.hypot(dx, dy, dz);
  return out;
}

/**
 * Projects a local-frame direction vector `(dx, dy, dz)` into CSS viewport coordinates using the
 * left-handed basis of `packages/render/src/frame/camera.ts` (`yaw = 0` looks `+s`, positive yaw
 * turns right toward `+u`, positive pitch looks upward toward the ring axis).
 */
export function projectDirection(
  dx: number,
  dy: number,
  dz: number,
  yaw: number,
  pitch: number,
  fovY: number,
  width: number,
  height: number,
  out: ProjectedPoint,
  ndcMargin = 0.08,
): ProjectedPoint {
  if (!out || typeof out !== 'object') {
    return { x: 0, y: 0, ndcX: 0, ndcY: 0, visible: false };
  }
  if (
    !Number.isFinite(dx) ||
    !Number.isFinite(dy) ||
    !Number.isFinite(dz) ||
    !Number.isFinite(yaw) ||
    !Number.isFinite(pitch) ||
    !Number.isFinite(width) ||
    !Number.isFinite(height) ||
    width <= 0 ||
    height <= 0
  ) {
    out.visible = false;
    return out;
  }
  const cy = Math.cos(yaw);
  const sy = Math.sin(yaw);
  const cp = Math.cos(pitch);
  const sp = Math.sin(pitch);

  const fx = cp * cy;
  const fy = cp * sy;
  const fz = sp;
  const rx = -sy;
  const ry = cy;
  const ux = -sp * cy;
  const uy = -sp * sy;
  const uz = cp;

  const fwd = dx * fx + dy * fy + dz * fz;
  if (!Number.isFinite(fwd) || fwd <= 1e-6) {
    out.visible = false;
    return out;
  }
  const right = dx * rx + dy * ry;
  const up = dx * ux + dy * uy + dz * uz;
  const safeFov = Number.isFinite(fovY) ? Math.max(0.1, Math.min(2.9, fovY)) : 1.0;
  const f = 1 / Math.tan(0.5 * safeFov);
  const aspect = Math.max(0.25, width / height);
  const ndcX = (right * (f / aspect)) / fwd;
  const ndcY = (up * f) / fwd;
  const limit = 1 + (Number.isFinite(ndcMargin) ? ndcMargin : 0.08);

  out.ndcX = ndcX;
  out.ndcY = ndcY;
  out.x = (ndcX * 0.5 + 0.5) * width;
  out.y = (0.5 - ndcY * 0.5) * height;
  out.visible =
    Number.isFinite(out.x) &&
    Number.isFinite(out.y) &&
    ndcX >= -limit &&
    ndcX <= limit &&
    ndcY >= -limit &&
    ndcY <= limit;
  return out;
}

/**
 * Returns the star-disc first-contact half-angle `phiEdge` (radians on the shadow-plate ring),
 * matching `squaresDuskDurationS` in `packages/light/src/squares.ts`.
 */
function shadowStarContactOffsetRad(spec: RingSpec, plateRadiusM: number): number {
  const rawAlpha = spec.star?.angularRadiusRad;
  const alpha = Number.isFinite(rawAlpha) ? Math.max(rawAlpha, MIN_ALPHA_RAD) : MIN_ALPHA_RAD;
  if (!Number.isFinite(spec.radiusM) || spec.radiusM <= 0 || !Number.isFinite(plateRadiusM)) {
    return HALF_PI - alpha;
  }
  const pOverR = plateRadiusM / spec.radiusM;
  if (!(pOverR > 0)) return HALF_PI - alpha;
  const ratio = Math.sin(alpha) / pOverR;
  return ratio < 1 ? Math.atan2(ratio, Math.sqrt(1 - ratio * ratio)) - alpha : HALF_PI - alpha;
}

/**
 * Physical 1-based shadow square index (`1..count`) whose slot centre is closest to `sNorm`
 * at `timeS`. Remains stable on the same plate as the shadow ring orbits forward in `+s`.
 */
export function nearestShadowPlateIndex(spec: RingSpec, sNorm: number, timeS: number): number {
  if (spec?.light?.kind !== 'squares') return 0;
  if (!Number.isFinite(sNorm) || !Number.isFinite(timeS)) return 0;
  const { count, phase, periodS } = spec.light.plates;
  if (
    !Number.isFinite(count) ||
    count <= 0 ||
    !Number.isFinite(periodS) ||
    periodS <= 0 ||
    !Number.isFinite(phase)
  ) {
    return 0;
  }
  const ringFrac0 = fract(phase / TWO_PI + fract(timeS / periodS));
  const raw = (sNorm - ringFrac0) * count;
  return floorMod(Math.round(raw), count) + 1;
}

/**
 * Intersects the camera's centre gaze ray `(yaw, pitch)` with the inner habitable cylinder
 * (matching `intersectRing` in `packages/render/src/sky/geometry.ts`). Returns `out.hit = false`
 * when looking past the rim walls, outside the ring hull without crossing the inner surface, or
 * below `minPhiRad` (local horizon terrain).
 */
export function intersectArchCenterRay(
  spec: RingSpec,
  pos: RingPos,
  yaw: number,
  pitch: number,
  timeS: number,
  out: ArchGazeHit,
  minPhiRad = MIN_ARCH_GAZE_PHI_RAD,
): ArchGazeHit {
  if (!out || typeof out !== 'object') {
    return createArchGazeHit();
  }
  out.hit = false;
  out.plateIndex = 0;
  if (
    !spec ||
    !pos ||
    !Number.isFinite(yaw) ||
    !Number.isFinite(pitch) ||
    !Number.isFinite(timeS) ||
    !Number.isFinite(pos.u) ||
    !Number.isFinite(pos.h) ||
    !Number.isFinite(minPhiRad)
  ) {
    return out;
  }
  const R = spec.radiusM;
  const halfW = 0.5 * spec.widthM;
  if (
    !Number.isFinite(R) ||
    R <= 0 ||
    !Number.isFinite(halfW) ||
    halfW <= 0 ||
    !Number.isFinite(spec.circumferenceM) ||
    spec.circumferenceM <= 0
  ) {
    return out;
  }

  const cy = Math.cos(yaw);
  const sy = Math.sin(yaw);
  const cp = Math.cos(pitch);
  const sp = Math.sin(pitch);
  const dx = cp * cy;
  const dy = cp * sy;
  const dz = sp;

  const eh = pos.h / R;
  const rc = 1 - eh;
  const cCyl = eh * (2 - eh);
  const a = dx * dx + dz * dz;
  if (a <= 1e-24) return out;
  const b = rc * dz;

  let t = -1;
  if (cCyl > 0) {
    const sq = Math.sqrt(Math.max(b * b + a * cCyl, 0));
    t = b >= 0 ? (b + sq) / a : cCyl / Math.max(sq - b, 1e-30);
  } else if (cCyl === 0 && b > 0) {
    t = (2 * b) / a;
  } else {
    return out;
  }
  if (!Number.isFinite(t) || t <= 0) return out;

  const uM = pos.u + t * dy * R;
  const uNorm = uM / halfW;
  if (Math.abs(uNorm) > 1) return out;

  const phiRad = wrapSignedAngle(Math.atan2(t * dx, rc - t * dz));
  if (Math.abs(phiRad) < minPhiRad) return out;

  const camSNorm = ringFractionOfPos(pos, spec.circumferenceM);
  const sNorm = floorMod(camSNorm + phiRad / TWO_PI, 1);

  out.hit = true;
  out.phiRad = phiRad;
  out.sNorm = sNorm;
  out.uM = uM;
  out.uNorm = uNorm;
  out.distanceM = t * R;
  if (spec.light?.kind === 'squares') {
    const plates = spec.light.plates;
    if (
      Number.isFinite(plates.count) &&
      plates.count > 0 &&
      Number.isFinite(plates.periodS) &&
      plates.periodS > 0 &&
      Number.isFinite(plates.angularLength)
    ) {
      const f = dayFractionAt(spec, sNorm * spec.circumferenceM, timeS);
      const slotAngle = TWO_PI / plates.count;
      const phiEdge = shadowStarContactOffsetRad(spec, plates.plateRadiusM);
      const contactFrac = Math.min(
        0.5,
        Math.max(0, (0.5 * plates.angularLength + phiEdge) / slotAngle),
      );
      if (f < contactFrac || f > 1 - contactFrac) {
        out.plateIndex = nearestShadowPlateIndex(spec, sNorm, timeS);
      }
    }
  }
  return out;
}

/**
 * Computes the current shadow-square eclipse phase, oncoming edge offset on the arch, angular
 * speed, and exact countdown (seconds) to the next eclipse transition at `(camSNorm, timeS)`.
 * Returns `null` when the ring does not use shadow squares (`spec.light.kind !== 'squares'`).
 */
export function computeShadowEclipseStatus(
  spec: RingSpec,
  camSNorm: number,
  timeS: number,
  out: ShadowEclipseStatus,
): ShadowEclipseStatus | null {
  if (spec?.light?.kind !== 'squares') return null;
  if (!Number.isFinite(camSNorm) || !Number.isFinite(timeS)) return null;
  const plates = spec.light.plates;
  if (
    !Number.isFinite(plates.count) ||
    plates.count <= 0 ||
    !Number.isFinite(plates.periodS) ||
    plates.periodS <= 0 ||
    !Number.isFinite(plates.phase) ||
    !Number.isFinite(plates.angularLength) ||
    !Number.isFinite(plates.plateRadiusM)
  ) {
    return null;
  }

  const dayS = plates.periodS / plates.count;
  const slotAngle = TWO_PI / plates.count;
  const halfLen = 0.5 * plates.angularLength;
  const phiEdge = shadowStarContactOffsetRad(spec, plates.plateRadiusM);
  const contactHalf = halfLen + phiEdge;
  const umbraHalf = Math.max(0, halfLen - phiEdge);
  const contactFrac = Math.min(0.5, Math.max(0, contactHalf / slotAngle));
  const umbraFrac = Math.min(0.5, Math.max(0, umbraHalf / slotAngle));

  const slotPhase0 = fract((plates.count * plates.phase) / TWO_PI + timeS / dayS);
  const f = fract(slotPhase0 - plates.count * camSNorm);
  const omegaDegPerHour = (360 / plates.periodS) * 3600;
  const alwaysEclipsed = contactFrac >= 0.5;
  const inEclipse = alwaysEclipsed || f < contactFrac || f > 1 - contactFrac;

  let phase: EclipsePhase = 'Sunlit';
  if (alwaysEclipsed || f <= umbraFrac || f >= 1 - umbraFrac) {
    phase = 'Eclipse';
  } else if (f < contactFrac) {
    phase = 'Dawn';
  } else if (f > 1 - contactFrac) {
    phase = 'Dusk';
  }

  const secondsToTransition = alwaysEclipsed
    ? 0
    : inEclipse
      ? floorMod(contactFrac - f, 1) * dayS
      : floorMod(1 - contactFrac - f, 1) * dayS;

  // Shadow squares orbit in the +s spinward direction; an approaching edge lies at negative delta phi.
  const angularLag = (secondsToTransition / plates.periodS) * TWO_PI;
  const activeEdgePhiRad = wrapSignedAngle(-angularLag);
  const plateCenterSNorm = floorMod(
    camSNorm + (activeEdgePhiRad + (inEclipse ? halfLen : -halfLen)) / TWO_PI,
    1,
  );

  out.phase = phase;
  out.inEclipse = inEclipse;
  out.alwaysEclipsed = alwaysEclipsed;
  out.secondsToTransition = secondsToTransition;
  out.omegaDegPerHour = omegaDegPerHour;
  out.plateIndex = nearestShadowPlateIndex(spec, plateCenterSNorm, timeS);
  out.activeEdgePhiRad = activeEdgePhiRad;
  return out;
}

/**
 * Fills `out[0..count-1]` with up to `maxCount` oncoming shadow-square edge markers along the
 * ring (ordered from soonest to cross the player's zenith outward in `-s`, starting with the
 * active transition edge flagged `oncoming = true`). Returns the number of entries written.
 */
export function collectShadowEdgesOnArch(
  spec: RingSpec,
  camSNorm: number,
  timeS: number,
  maxCount: number,
  out: readonly ArchShadowEdge[],
): number {
  if (
    spec?.light?.kind !== 'squares' ||
    !Number.isFinite(camSNorm) ||
    !Number.isFinite(timeS) ||
    !Number.isFinite(maxCount) ||
    maxCount <= 0 ||
    !Array.isArray(out) ||
    out.length === 0
  ) {
    return 0;
  }
  const plates = spec.light.plates;
  if (
    !Number.isFinite(plates.count) ||
    plates.count <= 0 ||
    !Number.isFinite(plates.periodS) ||
    plates.periodS <= 0 ||
    !Number.isFinite(plates.phase) ||
    !Number.isFinite(plates.angularLength) ||
    !Number.isFinite(plates.plateRadiusM)
  ) {
    return 0;
  }

  const limit = Math.min(maxCount, out.length, plates.count);
  const slotAngle = TWO_PI / plates.count;
  const halfLen = 0.5 * plates.angularLength;
  const ringFrac0 = fract(plates.phase / TWO_PI + fract(timeS / plates.periodS));
  const phiEdge = shadowStarContactOffsetRad(spec, plates.plateRadiusM);
  const contactFrac = Math.min(0.5, Math.max(0, (halfLen + phiEdge) / slotAngle));
  const dayS = plates.periodS / plates.count;
  const slotPhase0 = fract((plates.count * plates.phase) / TWO_PI + timeS / dayS);
  const f = fract(slotPhase0 - plates.count * camSNorm);
  const inEclipse = contactFrac >= 0.5 || f < contactFrac || f > 1 - contactFrac;

  // Active edge (`i = 0`) uses exact star-disc contact phase matching `computeShadowEclipseStatus`,
  // avoiding any wrap discontinuity during dawn/dusk partial eclipse.
  const firstLagFrac = inEclipse ? floorMod(contactFrac - f, 1) : floorMod(1 - contactFrac - f, 1);
  const firstDuskLagFrac = floorMod(1 - contactFrac - f, 1);

  let written = 0;
  for (let i = 0; i < limit; i++) {
    const slot = out[written];
    if (!slot) break;
    const isLeading = !(inEclipse && i === 0);
    const lagFrac = i === 0 ? firstLagFrac : firstDuskLagFrac + (inEclipse ? i - 1 : i);
    const phiRad = wrapSignedAngle(-lagFrac * slotAngle);
    const sNorm = floorMod(camSNorm + phiRad / TWO_PI, 1);
    const centerNorm = floorMod(sNorm + (isLeading ? -halfLen : halfLen) / TWO_PI, 1);
    const plateIndex =
      floorMod(Math.round((centerNorm - ringFrac0) * plates.count), plates.count) + 1;
    slot.phiRad = phiRad;
    slot.sNorm = sNorm;
    slot.plateIndex = plateIndex;
    slot.oncoming = i === 0;
    slot.isLeading = isLeading;
    written++;
  }
  return written;
}

/** Human-readable chord distance in m, km, or exact IAU AU fraction (`>= 0.05 AU`). */
export function formatChordDistance(distanceM: number): string {
  if (!Number.isFinite(distanceM) || distanceM < 0) return '';
  if (distanceM < 1_000) return `${Math.round(distanceM)} m`;
  if (distanceM >= 0.05 * AU_M) return `${(distanceM / AU_M).toFixed(2)} AU`;
  const km = distanceM / 1_000;
  if (km < 100) return `${km.toFixed(1)} km`;
  return `${Math.round(km).toLocaleString('en-US')} km`;
}

/** Human-readable countdown duration (`42s`, `14m 05s`, `3h 12m`, `2d 04h`). */
export function formatCountdown(seconds: number): string {
  if (!Number.isFinite(seconds) || seconds <= 0) return '0s';
  const total = Math.ceil(seconds);
  if (total < 60) return `${total}s`;
  const mins = Math.floor(total / 60);
  const remS = total % 60;
  if (mins < 60) return `${mins}m ${String(remS).padStart(2, '0')}s`;
  const hours = Math.floor(mins / 60);
  const remM = mins % 60;
  if (hours < 48) return `${hours}h ${String(remM).padStart(2, '0')}m`;
  const days = Math.floor(hours / 24);
  const remH = hours % 24;
  return `${days}d ${String(remH).padStart(2, '0')}h`;
}

/** Formats a signed arch offset angle relative to the viewer. */
export function formatArchAngle(phiRad: number): string {
  const deg = wrapSignedAngle(phiRad) * RAD_TO_DEG;
  if (Math.abs(Math.abs(deg) - 180) < 0.5) return 'Antipode 180°';
  const rounded = Math.round(deg);
  if (rounded === 0) return '0° spinward';
  return rounded > 0 ? `+${rounded}° spinward` : `${rounded}° antispin`;
}

/** Formats angular speed of shadow squares in degrees per hour. */
export function formatAngularSpeed(omegaDegPerHour: number): string {
  if (!Number.isFinite(omegaDegPerHour) || omegaDegPerHour <= 0) return '';
  if (omegaDegPerHour >= 10) return `${omegaDegPerHour.toFixed(1)}°/h`;
  return `${omegaDegPerHour.toFixed(2)}°/h`;
}

/** Concise lighting label for a target sector at `sNorm` without allocating a `LightSample`. */
export function describeArchLight(
  spec: RingSpec,
  sNorm: number,
  timeS: number,
  scratchLight: LightSample,
): string {
  if (
    !spec ||
    !scratchLight ||
    typeof scratchLight !== 'object' ||
    !Number.isFinite(sNorm) ||
    !Number.isFinite(timeS) ||
    !Number.isFinite(spec.circumferenceM) ||
    spec.circumferenceM <= 0
  ) {
    return 'Night';
  }
  const absSM = floorMod(sNorm, 1) * spec.circumferenceM;
  lightAtInto(spec, absSM, 0, timeS, scratchLight);
  const f = dayFractionAt(spec, absSM, timeS);
  if (scratchLight.sunVisible > 0.9) {
    return Math.abs(f - 0.5) <= 0.08 ? 'Local Noon' : 'Sunlit';
  }
  if (scratchLight.sunVisible >= 0.05) {
    return f < 0.5 ? 'Dawn' : 'Dusk';
  }
  if (spec.light?.kind === 'squares') {
    const idx = nearestShadowPlateIndex(spec, sNorm, timeS);
    return idx > 0 ? `Shadow #${idx}` : 'Eclipse';
  }
  return 'Night';
}

/** True when the URL query string activates headless benchmark shot framing (`?benchShot=1`). */
export function isBenchShotSearch(search: string): boolean {
  if (typeof search !== 'string' || !search) return false;
  try {
    return new URLSearchParams(search).get('benchShot') === '1';
  } catch {
    return false;
  }
}

function isEditableLike(target: EventTarget | null | undefined): boolean {
  if (!target || typeof target !== 'object') return false;
  const node = target as {
    tagName?: string;
    type?: string;
    isContentEditable?: boolean;
    parentElement?: { tagName?: string; type?: string; isContentEditable?: boolean } | null;
  };
  const el = typeof node.tagName === 'string' ? node : (node.parentElement ?? null);
  if (!el) return false;
  if (el.isContentEditable) return true;
  const tag = el.tagName?.toUpperCase();
  if (tag === 'TEXTAREA' || tag === 'SELECT') return true;
  if (tag === 'INPUT') {
    const type = el.type?.toLowerCase();
    return (
      type !== 'button' &&
      type !== 'checkbox' &&
      type !== 'radio' &&
      type !== 'range' &&
      type !== 'submit' &&
      type !== 'reset' &&
      type !== 'file' &&
      type !== 'image' &&
      type !== 'color' &&
      type !== 'hidden'
    );
  }
  return false;
}

export interface ToggleGuardDoc {
  readonly activeElement?: EventTarget | null;
  readonly documentElement?: {
    readonly classList?: { contains?(token: string): boolean };
    readonly hasAttribute?: (name: string) => boolean;
  } | null;
  readonly body?: {
    readonly classList?: { contains?(token: string): boolean };
    readonly hasAttribute?: (name: string) => boolean;
  } | null;
  readonly querySelector?: (selector: string) => Element | null;
}

const ARCH_CLEAN_VIEW_SELECTOR =
  '.aw-ui.aw-clean, .aw-clean, [data-aw-clean], .aw-photo-mode, [data-aw-photo-mode], .aw-hud-hidden';

/** Returns true when any Clean View / Photo Mode / HUD-hidden marker is active on `doc`. */
export function isArchCleanViewActive(doc: ToggleGuardDoc | null | undefined): boolean {
  if (!doc) return false;
  if (
    doc.documentElement?.classList?.contains?.('aw-clean') ||
    doc.documentElement?.classList?.contains?.('aw-photo-mode') ||
    doc.documentElement?.classList?.contains?.('aw-hud-hidden') ||
    doc.documentElement?.hasAttribute?.('data-aw-clean') ||
    doc.documentElement?.hasAttribute?.('data-aw-photo-mode') ||
    doc.body?.classList?.contains?.('aw-clean') ||
    doc.body?.classList?.contains?.('aw-photo-mode') ||
    doc.body?.classList?.contains?.('aw-hud-hidden') ||
    doc.body?.hasAttribute?.('data-aw-clean') ||
    doc.body?.hasAttribute?.('data-aw-photo-mode')
  ) {
    return true;
  }
  if (typeof doc.querySelector === 'function') {
    try {
      if (doc.querySelector('.aw-ui.aw-clean') !== null) return true;
      if (doc.querySelector(ARCH_CLEAN_VIEW_SELECTOR) !== null) return true;
    } catch {
      // Ignore querySelector errors on stub documents.
    }
  }
  return false;
}

/** Guards the `O` toggle shortcut against modifier chords, IME 229, key repeat, Clean View, and text-input focus. */
export function shouldIgnoreToggleEvent(
  ev:
    | {
        readonly code: string;
        readonly keyCode?: number;
        readonly defaultPrevented: boolean;
        readonly ctrlKey: boolean;
        readonly metaKey: boolean;
        readonly altKey: boolean;
        readonly shiftKey?: boolean;
        readonly repeat: boolean;
        readonly isComposing?: boolean;
        readonly target: EventTarget | null;
        readonly composedPath?: () => unknown[];
      }
    | null
    | undefined,
  doc?: ToggleGuardDoc | null,
): boolean {
  if (!ev || typeof ev !== 'object' || ev.code !== 'KeyO') return true;
  if (
    ev.defaultPrevented ||
    ev.ctrlKey ||
    ev.metaKey ||
    ev.altKey ||
    ev.shiftKey ||
    ev.repeat ||
    ev.isComposing ||
    ev.keyCode === 229
  ) {
    return true;
  }
  if (typeof ev.composedPath === 'function') {
    try {
      const path = ev.composedPath();
      if (Array.isArray(path)) {
        for (let i = 0; i < path.length; i++) {
          if (isEditableLike(path[i] as EventTarget | null | undefined)) return true;
        }
      }
    } catch {
      // Fall through to ev.target / activeElement checks.
    }
  }
  if (isEditableLike(ev.target) || isEditableLike(doc?.activeElement)) {
    return true;
  }
  if (doc) {
    if (isArchCleanViewActive(doc)) return true;
    if (typeof doc.querySelector === 'function') {
      try {
        if (doc.querySelector('dialog[open]') !== null) return true;
        if (doc.querySelector('[aria-modal="true"]:not([hidden])') !== null) return true;
      } catch {
        // Ignore querySelector errors on stub documents.
      }
    }
  }
  return false;
}

/**
 * Nudges a callout pill's vertical centre `y` downward (or upward near the viewport bottom) to
 * avoid colliding with previously placed pills stored in caller-owned typed arrays.
 */
export function resolveLabelOffsetY(
  y: number,
  x: number,
  halfW: number,
  placedX: Float32Array,
  placedY: Float32Array,
  placedHalfW: Float32Array,
  placedCount: number,
  minGapY: number,
  minY: number,
  maxY: number,
): number {
  const safeMinY = Number.isFinite(minY) ? minY : 0;
  const safeMaxY = Number.isFinite(maxY) ? maxY : safeMinY;
  const lo = Math.min(safeMinY, safeMaxY);
  const hi = Math.max(safeMinY, safeMaxY);
  const safeY = Number.isFinite(y) ? y : lo;
  let candidate = Math.min(Math.max(safeY, lo), hi);
  if (!Number.isFinite(x) || !Number.isFinite(halfW) || !Number.isFinite(minGapY) || minGapY <= 0) {
    return candidate;
  }
  const count = Math.max(
    0,
    Math.min(
      Number.isFinite(placedCount) ? Math.floor(placedCount) : 0,
      placedX.length,
      placedY.length,
      placedHalfW.length,
    ),
  );
  for (let pass = 0; pass < 6; pass++) {
    let shifted = false;
    for (let i = 0; i < count; i++) {
      const px = placedX[i] ?? 0;
      const py = placedY[i] ?? 0;
      const phw = placedHalfW[i] ?? 0;
      if (Math.abs(x - px) < halfW + phw + 6 && Math.abs(candidate - py) < minGapY) {
        const down = py + minGapY;
        const up = py - minGapY;
        candidate = down <= hi ? down : Math.max(lo, up);
        shifted = true;
      }
    }
    if (!shifted) break;
  }
  return candidate;
}
