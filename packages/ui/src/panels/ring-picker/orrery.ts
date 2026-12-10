// Pure geometry & SVG projection helpers for the Pocket Orrery widget inside `ring-picker` (#177).
import type { UiRing } from '../../types.ts';

const TWO_PI = Math.PI * 2;
const DEG_TO_RAD = Math.PI / 180;
const RAD_TO_DEG = 180 / Math.PI;

export const ORRERY_SIZE = 104;
export const ORRERY_CENTER = ORRERY_SIZE / 2;
export const ORRERY_RING_R = 40;
export const ORRERY_PHASE_R = 21;

export interface OrreryGeometry {
  /** Whether the camera look ray hits the opposite ring cylinder arch (vs open sky overhead/rim). */
  readonly hitsArch: boolean;
  /** Observer marker coordinates in SVG space (always at the inner-rim bottom `(cx, cy + ringR)`). */
  readonly observerX: number;
  readonly observerY: number;
  /** Sightline endpoint in SVG space (`hitsArch ? archHit : skyEndpoint`). */
  readonly rayEndX: number;
  readonly rayEndY: number;
  /** Straight-line distance along the sightline to the arch (metres), or `null` when missing arch. */
  readonly chordDistanceM: number | null;
  /** Central angular offset round the ring from the observer (`-180..180` deg), or `null`. */
  readonly archPhiDeg: number | null;
  /** Apparent angular width of the ring band at `chordDistanceM` (or antipode when `null`), deg. */
  readonly archApparentWidthDeg: number;
  /** Moving phase/shadow marker coordinates along the inner orbital ring (`r = ORRERY_PHASE_R`). */
  readonly phaseX: number;
  readonly phaseY: number;
  /** Local sunlit weight in `[0, 1]` (`1` at noon `dayFraction = 0.5`, `0` at midnight). */
  readonly daylight: number;
  /** Compact human-readable caption below the SVG schematic. */
  readonly summary: string;
}

/** Formats apparent angular width compactly without lying on tiny Niven rings. */
export function formatArchAngularWidth(deg: number): string {
  if (!Number.isFinite(deg) || deg <= 0) return '0°';
  if (deg >= 1) return `${deg.toFixed(1)}°`;
  const arcmin = deg * 60;
  if (arcmin >= 59.95) return '1.0°';
  if (arcmin >= 1) return `${arcmin.toFixed(1)}'`;
  const arcsec = arcmin * 60;
  if (arcsec >= 59.95) return "1.0'";
  return `${arcsec.toFixed(1)}"`;
}

function own(obj: unknown, key: string): unknown {
  if (!obj || typeof obj !== 'object' || Array.isArray(obj)) return undefined;
  return Object.hasOwn(obj, key) ? (obj as Record<string, unknown>)[key] : undefined;
}

function wrapUnit(value: number): number {
  if (!Number.isFinite(value)) return 0;
  if (value >= 0 && value < 1) return value === 0 ? 0 : value;
  const wrapped = ((value % 1) + 1) % 1;
  return wrapped >= 1 || wrapped === 0 ? 0 : wrapped;
}

/** Computes exact 2D ring cross-section coordinates for the observer, star phase, and sightline. */
export function computeOrreryGeometry(
  ring: Pick<UiRing, 'radiusM' | 'widthM'>,
  dayFraction: number,
  look?: readonly [number, number],
  formatDist?: (m: number) => string,
): OrreryGeometry {
  const cx = ORRERY_CENTER;
  const cy = ORRERY_CENTER;
  const observerX = cx;
  const observerY = cy + ORRERY_RING_R;

  const safeLook = Array.isArray(look) ? look : undefined;
  const rawYaw = safeLook && Object.hasOwn(safeLook, 0) ? safeLook[0] : undefined;
  const rawPitch = safeLook && Object.hasOwn(safeLook, 1) ? safeLook[1] : undefined;
  const yawRad = (typeof rawYaw === 'number' && Number.isFinite(rawYaw) ? rawYaw : 0) * DEG_TO_RAD;
  const pitchRad =
    (typeof rawPitch === 'number' && Number.isFinite(rawPitch) ? rawPitch : 0) * DEG_TO_RAD;
  const cp = Math.cos(pitchRad);
  const dx = cp * Math.cos(yawRad);
  const dy = cp * Math.sin(yawRad);
  const dz = Math.sin(pitchRad);

  const rawRadius = own(ring, 'radiusM');
  const rawWidth = own(ring, 'widthM');
  const R =
    typeof rawRadius === 'number' && Number.isFinite(rawRadius) && rawRadius > 0 ? rawRadius : 1;
  const widthM =
    typeof rawWidth === 'number' && Number.isFinite(rawWidth) && rawWidth > 0 ? rawWidth : 0;
  const halfWOverR = (widthM * 0.5) / R;
  const a2 = dx * dx + dz * dz;

  let hitsArch = false;
  let rayEndX = cx;
  let rayEndY = observerY;
  let chordDistanceM: number | null = null;
  let archPhiDeg: number | null = null;

  if (dz > 1e-4 && a2 > 1e-8) {
    // Observer sits at normalized `(0, -1)` looking in `(dx, dz)` inside unit ring circle.
    const tArch = (2 * dz) / a2;
    const hitX = tArch * dx;
    const hitZ = -1 + tArch * dz;
    const lateralOverR = Math.abs(tArch * dy);
    const candidateDist = tArch * R;
    if (widthM > 0 && lateralOverR <= halfWOverR && Number.isFinite(candidateDist)) {
      hitsArch = true;
      chordDistanceM = candidateDist;
      const phi = Math.atan2(hitX, -hitZ);
      const phiDeg = phi * RAD_TO_DEG;
      archPhiDeg = phiDeg === 0 ? 0 : phiDeg;
      rayEndX = cx + hitX * ORRERY_RING_R;
      rayEndY = cy - hitZ * ORRERY_RING_R;
    } else {
      const tSky = Math.min(tArch, 1.35);
      rayEndX = cx + tSky * dx * ORRERY_RING_R;
      rayEndY = observerY - tSky * dz * ORRERY_RING_R;
    }
  } else {
    // Aiming level or downward into terrain: draw a short forward sightline tick along the rim.
    const tickDx = dx >= 0 ? Math.max(dx, 0.25) : Math.min(dx, -0.25);
    rayEndX = cx + tickDx * 14;
    rayEndY = observerY - dz * 14;
  }

  const halfWidthOverRef =
    widthM > 0
      ? chordDistanceM !== null && Number.isFinite(chordDistanceM) && chordDistanceM > 0
        ? (widthM * 0.5) / chordDistanceM
        : (widthM / R) * 0.25
      : 0;
  const archApparentWidthDeg =
    Number.isFinite(halfWidthOverRef) && halfWidthOverRef > 0
      ? 2 * Math.atan(halfWidthOverRef) * RAD_TO_DEG
      : 0;

  const f = wrapUnit(dayFraction);
  // Angle around circle starting from bottom (`noon = 0.5` points straight toward observer).
  const phaseRad = (f - 0.5) * TWO_PI;
  const phaseX = cx + Math.sin(phaseRad) * ORRERY_PHASE_R;
  const phaseY = cy + Math.cos(phaseRad) * ORRERY_PHASE_R;
  const rawDaylight = 0.5 - 0.5 * Math.cos(f * TWO_PI);
  const daylight = rawDaylight === 0 ? 0 : rawDaylight;

  const widthLabel = formatArchAngularWidth(archApparentWidthDeg);
  let summary: string;
  if (hitsArch && chordDistanceM !== null && archPhiDeg !== null) {
    const phiRounded = Math.round(archPhiDeg);
    const phiText = phiRounded === 0 ? '0°' : `${phiRounded > 0 ? '+' : ''}${phiRounded}°`;
    let distText = `${Math.round(chordDistanceM)} m`;
    if (typeof formatDist === 'function') {
      try {
        const formatted = formatDist(chordDistanceM);
        if (typeof formatted === 'string' && formatted.trim().length > 0) distText = formatted;
      } catch {
        // Fall back to default metre rounding if custom formatter throws.
      }
    }
    summary = `Arch ${phiText} · ${distText} · ${widthLabel} wide`;
  } else {
    summary = `Band ${widthLabel} wide at antipode`;
  }

  return {
    hitsArch,
    observerX,
    observerY,
    rayEndX,
    rayEndY,
    chordDistanceM,
    archPhiDeg,
    archApparentWidthDeg,
    phaseX,
    phaseY,
    daylight,
    summary,
  };
}
