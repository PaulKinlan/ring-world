// Pure physical & projection math for ?flags=scale-guide (#167).
// Every formula derives directly from docs/design/01-physics-and-scale.md and IAU/SI constants.
import type { RingSpec } from '@arcward/core';

/** Mean Earth radius (m), IUGG / docs/design/01-physics-and-scale.md. */
export const EARTH_RADIUS_M = 6_371_000;
/** Mean Earth diameter (m). */
export const EARTH_DIAMETER_M = 2 * EARTH_RADIUS_M;
/** Earth surface area 4 * pi * R_earth^2 (m^2). */
export const EARTH_SURFACE_AREA_M2 = 4 * Math.PI * EARTH_RADIUS_M * EARTH_RADIUS_M;
/** IAU 2012 exact astronomical unit (m). */
export const AU_M = 149_597_870_700;
/** Full Moon reference apparent angular diameter (0.5 deg in radians). */
export const MOON_ANGULAR_DIAMETER_RAD = (0.5 * Math.PI) / 180;
/** Default camera vertical field of view matching packages/render/src/frame/camera.ts. */
export const DEFAULT_FOV_Y_RAD = (60 * Math.PI) / 180;

const RAD_TO_DEG = 180 / Math.PI;
const DEG_TO_RAD = Math.PI / 180;

/** Canonical along-arch elevations (deg) marked by the Scale Comparator. */
export const SCALE_GUIDE_ELEVATIONS_DEG: readonly number[] = [15, 30, 45, 60, 90];

export interface ScaleGuideTick {
  readonly id: string;
  /** Direction along the ring: +1 = spinward (+s), -1 = antispinward (-s), 0 = zenith (180 deg). */
  readonly side: -1 | 0 | 1;
  /** Apparent elevation above the local horizon (degrees, 15..90). */
  readonly elevationDeg: number;
  /** Central angle phi along the ring from the camera (radians, phi = 2 * elevation). */
  readonly phiRad: number;
  /** Straight-line chord distance 2 * R * sin(phi / 2) in metres. */
  readonly distanceM: number;
  /** Exact apparent angular width 2 * atan((W / 2) / distanceM) in radians. */
  readonly apparentWidthRad: number;
  /** Ratio of apparent arch width to the 0.5 deg full Moon. */
  readonly moonRatio: number;
  /** Apparent angular diameter of Earth placed at `distanceM`: 2 * atan(R_earth / distanceM). */
  readonly earthAngularRad: number;
  /** Compact architectural callout text for this tick. */
  readonly label: string;
}

export interface RingScaleSummary {
  /** Habitable surface area (`C * W * habitableLandFraction`) in Earth surface areas. */
  readonly habitableEarths: number;
  /** Ring circumference in Earth diameters. */
  readonly circumferenceEarths: number;
  /** Ring width in Earth diameters. */
  readonly widthEarths: number;
  /** Distance to the opposite zenith arch (2 * R) in metres. */
  readonly zenithDistanceM: number;
  /** Apparent angular width of the zenith arch in radians. */
  readonly zenithApparentWidthRad: number;
  /** Zenith arch width divided by 0.5 deg full Moon. */
  readonly zenithMoonRatio: number;
  /** Apparent angular diameter of Earth placed at the zenith arch distance (rad). */
  readonly zenithEarthAngularRad: number;
  /** O'Neill Option B land/window pair count (`3` for `3L+3W`), or `0` on Open Rings & Option A. */
  readonly optionBBandPairs: number;
  /** Fraction of hull circumference carrying habitable land (`0.5` on Option B, `1` otherwise). */
  readonly habitableLandFraction: number;
  /** One-line D1 summary headline. */
  readonly headline: string;
}

/** Curated labels across all 26 live registered world generators. */
export const SCALE_GUIDE_GENERATOR_LABELS: Readonly<Record<string, string>> = Object.freeze({
  'ring-v1': 'Ring Continents',
  'archipelago-v1': 'Archipelago',
  'canyon-rift-v1': 'Canyon Rift',
  'alpine-fjord-v1': 'Alpine Fjord',
  'terraced-garden-v1': 'Terraced Garden',
  'volcanic-caldera-v1': 'Volcanic Caldera',
  'coral-atoll-v1': 'Coral Atoll',
  'desert-dunes-v1': 'Desert Dunes',
  'glacial-icecap-v1': 'Glacial Icecap',
  'karst-towers-v1': 'Karst Towers',
  'braided-delta-v1': 'Braided Delta',
  'mesa-buttes-v1': 'Mesa Buttes',
  'basalt-columns-v1': 'Basalt Columns',
  'salt-flats-v1': 'Salar Salt Flats',
  'cloud-forest-v1': 'Tepui Cloud Forest',
  'fist-of-god-v1': 'Fist of God',
  'oneill-habitat-v1': "O'Neill Habitat",
  'topopolis-v1': 'Topopolis',
  'oneill-banded-v1': "O'Neill Banded 3+3",
  'badlands-hoodoos-v1': 'Badlands Hoodoos',
  'bioluminescent-fjords-v1': 'Bioluminescent Fjords',
  'glacial-lagoons-v1': 'Glacial Lagoons',
  'limestone-cenotes-v1': 'Limestone Cenotes',
  'mangrove-deltas-v1': 'Mangrove Deltas',
  'obsidian-steppes-v1': 'Obsidian Steppes',
  'redwood-calderas-v1': 'Redwood Calderas',
  'sea-stacks-v1': 'Sea Stacks',
});

/** Maximum sanitized character length for dynamic Scale Guide generator labels. */
export const MAX_SCALE_GUIDE_LABEL_CHARS = 64;

/** Strips C0/DEL/C1 control characters, collapses whitespace, and caps length for safe display. */
export function sanitizeScaleGuideLabel(
  raw: unknown,
  maxLen: number = MAX_SCALE_GUIDE_LABEL_CHARS,
): string {
  if (typeof raw !== 'string') return '';
  let out = '';
  for (let i = 0; i < raw.length; i++) {
    const code = raw.charCodeAt(i);
    if ((code >= 0 && code <= 0x1f) || (code >= 0x7f && code <= 0x9f)) {
      out += ' ';
    } else {
      out += raw[i];
    }
  }
  const clean = out.replace(/\s+/g, ' ').trim();
  return clean.length > maxLen ? clean.slice(0, maxLen).trimEnd() : clean;
}

/** Prototype-safe check for whether `raw` matches a curated Scale Guide generator label. */
export function hasCuratedScaleGuideGenerator(raw: string | undefined): boolean {
  const clean = typeof raw === 'string' ? raw.trim().toLowerCase() : '';
  return clean.length > 0 && Object.hasOwn(SCALE_GUIDE_GENERATOR_LABELS, clean);
}

/** Formats any live (26/26) or future (27+) world generator ID cleanly without prototype leaks. */
export function formatScaleGuideGeneratorLabel(raw: string | undefined): string {
  const clean = typeof raw === 'string' ? sanitizeScaleGuideLabel(raw, 128).toLowerCase() : '';
  if (!clean) return 'Ring Continents';
  if (Object.hasOwn(SCALE_GUIDE_GENERATOR_LABELS, clean)) {
    return SCALE_GUIDE_GENERATOR_LABELS[clean] as string;
  }
  const formatted = clean
    .replace(/-v\d+$/, '')
    .split(/[-_\s]+/)
    .filter(Boolean)
    .map((part) => `${part.slice(0, 1).toUpperCase()}${part.slice(1)}`)
    .join(' ');
  return sanitizeScaleGuideLabel(formatted) || 'Ring Continents';
}

/**
 * Resolves O'Neill Option B land/window pair count (`3` for `bands: 6`, odd `bands: 3`, or
 * defaulted/non-finite `bands` on `ends === 'caps'` + case-insensitive `oneill-banded-v1`),
 * returning `0` on open rings and explicit Option A (`bands <= 1`).
 */
export function resolveScaleGuideOptionBPairs(
  spec: Pick<RingSpec, 'ends' | 'bands' | 'generator'> | null | undefined,
): number {
  if (spec?.ends !== 'caps') return 0;
  const raw = spec.bands;
  if (typeof raw === 'number' && Number.isFinite(raw)) {
    if (raw < 2) return 0;
    const n = Math.floor(raw);
    return n % 2 === 0 ? Math.min(12, Math.floor(n / 2)) : Math.min(12, n);
  }
  const gen = typeof spec.generator === 'string' ? spec.generator.trim().toLowerCase() : '';
  return gen === 'oneill-banded-v1' ? 3 : 0;
}

export interface ProjectedPoint {
  x: number;
  y: number;
  visible: boolean;
}

/** Straight-line distance to the arch at central angle `phiRad` (01-physics-and-scale.md). */
export function archDistanceM(radiusM: number, phiRad: number): number {
  if (!Number.isFinite(radiusM) || !Number.isFinite(phiRad) || radiusM <= 0) return 0;
  const sinHalf = Math.sin(0.5 * Math.abs(phiRad));
  const scaled = radiusM * sinHalf;
  if (!Number.isFinite(scaled)) return 0;
  const d = 2 * scaled;
  if (!Number.isFinite(d) || d <= 0) return 0;
  return d === 0 ? 0 : d;
}

/** Exact apparent angular width (rad) of a band of width `widthM` at chord distance `distanceM`. */
export function apparentBandWidthRad(widthM: number, distanceM: number): number {
  if (
    !Number.isFinite(distanceM) ||
    !Number.isFinite(widthM) ||
    !(distanceM > 0) ||
    !(widthM > 0)
  ) {
    return 0;
  }
  return 2 * Math.atan((0.5 * widthM) / distanceM);
}

/** Exact apparent angular diameter (rad) of Earth placed at `distanceM`. */
export function earthAngularDiameterRad(distanceM: number): number {
  if (!Number.isFinite(distanceM) || !(distanceM > 0)) return 0;
  return 2 * Math.atan(EARTH_RADIUS_M / distanceM);
}

/** Formats physical distance cleanly across km, M km, and AU. */
export function formatMetricDistance(metres: number): string {
  if (!Number.isFinite(metres) || metres < 0) return '0 km';
  const safeMetres = metres === 0 ? 0 : metres;
  if (safeMetres >= 0.5 * AU_M) {
    const au = safeMetres / AU_M;
    return `${au >= 10 ? au.toFixed(1) : au.toFixed(2)} AU`;
  }
  const km = safeMetres / 1000;
  if (km >= 1_000_000) {
    const mkm = km / 1_000_000;
    return `${mkm >= 100 ? Math.round(mkm).toLocaleString('en-US') : mkm.toFixed(1)}M km`;
  }
  if (km >= 1000) return `${Math.round(km).toLocaleString('en-US')} km`;
  return `${km >= 10 ? Math.round(km) : km.toFixed(1)} km`;
}

/** Formats an angle in degrees, switching to arcminutes below 0.25 deg for readability. */
export function formatAngleDeg(rad: number): string {
  if (!Number.isFinite(rad) || rad <= 0) return '0°';
  const deg = rad * RAD_TO_DEG;
  if (deg >= 10) return `${deg.toFixed(1)}°`;
  if (deg >= 0.25) return `${deg.toFixed(2)}°`;
  const arcmin = deg * 60;
  if (arcmin >= 1) return `${arcmin.toFixed(1)}′`;
  const arcsec = arcmin * 60;
  return `${arcsec.toFixed(1)}″`;
}

/** Formats a scale ratio cleanly (e.g. `0.6×`, `3.6×`, `3.0M`, `12,000`). */
export function formatScaleCount(n: number): string {
  if (!Number.isFinite(n) || n <= 0) return '0';
  if (n >= 1_000_000) return `${(n / 1_000_000).toFixed(1)}M`;
  if (n >= 10_000) return Math.round(n).toLocaleString('en-US');
  if (n >= 100) return Math.round(n).toLocaleString('en-US');
  if (n >= 10) return n.toFixed(1);
  if (n >= 0.1) return n.toFixed(2).replace(/\.?0+$/, '');
  return n.toFixed(3).replace(/\.?0+$/, '');
}

/** Computes D1 whole-ring scale metrics grounded in `docs/design/01-physics-and-scale.md`. */
export function ringScaleSummary(spec: RingSpec): RingScaleSummary {
  const validSpec = spec && typeof spec === 'object' && !Array.isArray(spec) ? spec : null;
  const safeCircumferenceM =
    validSpec && Number.isFinite(validSpec.circumferenceM) && validSpec.circumferenceM > 0
      ? validSpec.circumferenceM
      : 0;
  const safeWidthM =
    validSpec && Number.isFinite(validSpec.widthM) && validSpec.widthM > 0 ? validSpec.widthM : 0;
  const safeRadiusM =
    validSpec && Number.isFinite(validSpec.radiusM) && validSpec.radiusM > 0
      ? validSpec.radiusM
      : 0;
  const optionBBandPairs = resolveScaleGuideOptionBPairs(validSpec);
  const habitableLandFraction = optionBBandPairs > 0 ? 0.5 : 1;
  const rawHabitable =
    (safeCircumferenceM / EARTH_SURFACE_AREA_M2) * safeWidthM * habitableLandFraction;
  const habitableEarths = Number.isFinite(rawHabitable) && rawHabitable > 0 ? rawHabitable : 0;
  const rawCircEarths = safeCircumferenceM / EARTH_DIAMETER_M;
  const circumferenceEarths = Number.isFinite(rawCircEarths) ? rawCircEarths : 0;
  const rawWidthEarths = safeWidthM / EARTH_DIAMETER_M;
  const widthEarths = Number.isFinite(rawWidthEarths) ? rawWidthEarths : 0;
  const rawZenithDistanceM = 2 * safeRadiusM;
  const zenithDistanceM = Number.isFinite(rawZenithDistanceM) ? rawZenithDistanceM : 0;
  const zenithApparentWidthRad = apparentBandWidthRad(safeWidthM, zenithDistanceM);
  const rawMoonRatio = zenithApparentWidthRad / MOON_ANGULAR_DIAMETER_RAD;
  const zenithMoonRatio = Number.isFinite(rawMoonRatio) ? rawMoonRatio : 0;
  const zenithEarthAngularRad = earthAngularDiameterRad(zenithDistanceM);

  const areaLabel =
    habitableEarths >= 100
      ? `${formatScaleCount(habitableEarths)} Earths area`
      : `${habitableEarths.toFixed(2)} Earths area`;
  const optionBPrefix =
    optionBBandPairs > 0 ? `O'Neill ${optionBBandPairs}L+${optionBBandPairs}W · ` : '';
  const headline =
    `${optionBPrefix}Zenith ${formatMetricDistance(zenithDistanceM)} · ` +
    `${formatAngleDeg(zenithApparentWidthRad)} (${formatScaleCount(zenithMoonRatio)}× Moon) · ` +
    areaLabel;

  return {
    habitableEarths,
    circumferenceEarths,
    widthEarths,
    zenithDistanceM,
    zenithApparentWidthRad,
    zenithMoonRatio,
    zenithEarthAngularRad,
    optionBBandPairs,
    habitableLandFraction,
    headline,
  };
}

/** Builds all along-arch scale ticks (+s spinward, -s antispinward, and 90 deg zenith). */
export function buildScaleGuideTicks(spec: RingSpec): readonly ScaleGuideTick[] {
  if (!spec || typeof spec !== 'object' || Array.isArray(spec)) return [];
  const out: ScaleGuideTick[] = [];
  for (const elDeg of SCALE_GUIDE_ELEVATIONS_DEG) {
    const phiRad = 2 * elDeg * DEG_TO_RAD;
    const distanceM = archDistanceM(spec.radiusM, phiRad);
    const apparentWidthRad = apparentBandWidthRad(spec.widthM, distanceM);
    const moonRatio = apparentWidthRad / MOON_ANGULAR_DIAMETER_RAD;
    const earthAngularRad = earthAngularDiameterRad(distanceM);
    const baseLabel =
      elDeg === 90
        ? `Zenith · ${formatMetricDistance(distanceM)} · ${formatAngleDeg(apparentWidthRad)}`
        : `${elDeg}° · ${formatMetricDistance(distanceM)} · ${formatAngleDeg(apparentWidthRad)}`;

    if (elDeg === 90) {
      out.push({
        id: 'zenith',
        side: 0,
        elevationDeg: 90,
        phiRad: Math.PI,
        distanceM,
        apparentWidthRad,
        moonRatio,
        earthAngularRad,
        label: baseLabel,
      });
    } else {
      for (const side of [1, -1] as const) {
        out.push({
          id: `${side > 0 ? 'p' : 'm'}${elDeg}`,
          side,
          elevationDeg: elDeg,
          phiRad,
          distanceM,
          apparentWidthRad,
          moonRatio,
          earthAngularRad,
          label: baseLabel,
        });
      }
    }
  }
  return out;
}

/**
 * Projects a camera-relative local-frame direction `(dx, dy, dz)` (+x = +s, +y = +u, +z = +h)
 * into viewport CSS pixels matching `packages/render/src/frame/camera.ts`.
 */
export function projectLocalDir(
  dx: number,
  dy: number,
  dz: number,
  yawRad: number,
  pitchRad: number,
  fovYRad: number,
  widthPx: number,
  heightPx: number,
  out: ProjectedPoint,
): ProjectedPoint {
  if (!out || typeof out !== 'object') {
    return { x: 0, y: 0, visible: false };
  }
  if (
    !Number.isFinite(dx) ||
    !Number.isFinite(dy) ||
    !Number.isFinite(dz) ||
    !Number.isFinite(yawRad) ||
    !Number.isFinite(pitchRad) ||
    !Number.isFinite(fovYRad) ||
    !(fovYRad > 0 && fovYRad < Math.PI) ||
    !Number.isFinite(widthPx) ||
    !Number.isFinite(heightPx) ||
    !(widthPx > 0) ||
    !(heightPx > 0)
  ) {
    out.x = 0;
    out.y = 0;
    out.visible = false;
    return out;
  }
  const cy = Math.cos(yawRad);
  const sy = Math.sin(yawRad);
  const cp = Math.cos(pitchRad);
  const sp = Math.sin(pitchRad);

  const wClip = dx * (cp * cy) + dy * (cp * sy) + dz * sp;
  if (!Number.isFinite(wClip) || wClip <= 0.05) {
    out.x = 0;
    out.y = 0;
    out.visible = false;
    return out;
  }

  const tanHalf = Math.tan(0.5 * fovYRad);
  if (!Number.isFinite(tanHalf) || tanHalf <= 0) {
    out.x = 0;
    out.y = 0;
    out.visible = false;
    return out;
  }
  const f = 1 / tanHalf;
  const aspect = widthPx / heightPx;
  const rx = -sy;
  const ry = cy;
  const ux = -sp * cy;
  const uy = -sp * sy;
  const uz = cp;

  const ndcX = ((f / aspect) * (dx * rx + dy * ry)) / wClip;
  const ndcY = (f * (dx * ux + dy * uy + dz * uz)) / wClip;
  const x = (ndcX * 0.5 + 0.5) * widthPx;
  const y = (0.5 - ndcY * 0.5) * heightPx;
  if (!Number.isFinite(x) || !Number.isFinite(y)) {
    out.x = 0;
    out.y = 0;
    out.visible = false;
    return out;
  }

  out.x = x;
  out.y = y;
  out.visible = x >= -120 && x <= widthPx + 120 && y >= -80 && y <= heightPx + 80;
  return out;
}

/** Projects a central angular radius (radians) to screen pixels at screen centre. */
export function angularRadiusToPx(
  angularRadiusRad: number,
  fovYRad: number,
  heightPx: number,
): number {
  if (
    !Number.isFinite(angularRadiusRad) ||
    !Number.isFinite(fovYRad) ||
    !Number.isFinite(heightPx) ||
    !(angularRadiusRad > 0) ||
    !(heightPx > 0) ||
    !(fovYRad > 0 && fovYRad < Math.PI)
  ) {
    return 0;
  }
  const tanHalf = Math.tan(0.5 * fovYRad);
  if (!Number.isFinite(tanHalf) || tanHalf <= 0) return 0;
  const clamped = Math.min(angularRadiusRad, Math.PI * 0.48);
  const px = (Math.tan(clamped) / tanHalf) * (0.5 * heightPx);
  return Number.isFinite(px) && px > 0 ? px : 0;
}

/**
 * Computes the camera-relative vector `(dx, dy, dz)` to a point on the inner ring arch
 * at central angle `phiRad`, side (`+1` spinward, `-1` antispinward, `0` zenith), and
 * across-ring offset `uOffsetM` (relative to the camera's `u`, in metres).
 */
export function archPointVector(
  radiusM: number,
  phiRad: number,
  side: -1 | 0 | 1,
  uOffsetM: number,
): readonly [number, number, number] {
  const safeR = Number.isFinite(radiusM) && radiusM > 0 ? radiusM : 0;
  const safePhi = Number.isFinite(phiRad) ? phiRad : 0;
  const safeU = Number.isFinite(uOffsetM) ? (uOffsetM === 0 ? 0 : uOffsetM) : 0;
  const rawS = side === 0 ? 0 : side * safeR * Math.sin(safePhi);
  const rawH = safeR * (1 - Math.cos(safePhi));
  const s = Number.isFinite(rawS) ? (rawS === 0 ? 0 : rawS) : 0;
  const h = Number.isFinite(rawH) ? (rawH === 0 ? 0 : rawH) : 0;
  return [s, safeU, h];
}
