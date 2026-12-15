// Pure orbital & O'Neill cylinder cross-section math + zero-`innerHTML` SVG diagram renderer
// for `?flags=ring-minimap` (#3377, v2 #3872, v3 Wave 700).
import { absS, floorMod, fromAbsS, type RingPos, type RingSpec } from '@arcward/core';
import { listWorldGeneratorMeta } from '@arcward/worldgen';
import {
  buildSvgMarkerSpec,
  MINIMAP_PIN_PALETTE,
  MINIMAP_ZONE_PALETTE,
} from '../a11y-settings/colorblind-palette.ts';
import { hasOpenModalDialog, isEditableKeyTarget } from '../keyboard-guards.ts';
import { tAt } from '../world.ts';
import type { MinimapTacticalPin, MinimapTacticalPinKind } from './pins.ts';

export const RING_MINIMAP_FLAG = 'ring-minimap';
export const RING_MINIMAP_HOTKEY = 'Alt+Shift+5';
export const RING_MINIMAP_EVENT = 'arcward:ring-minimap';

export type MinimapZoomScale = 'local' | 'regional' | 'full';

export interface MinimapZoomDef {
  readonly id: MinimapZoomScale;
  readonly label: string;
  readonly viewSpan: number;
}

/** Three interactive scale zoom presets (`Local | Regional | Full Ring`) for Ring Mini-Map v3. */
export const MINIMAP_ZOOM_SCALES: readonly MinimapZoomDef[] = [
  { id: 'local', label: 'Local', viewSpan: 52 },
  { id: 'regional', label: 'Regional', viewSpan: 92 },
  { id: 'full', label: 'Full Ring', viewSpan: 160 },
];

export type MinimapHabitatClass = 'Open Ring' | "O'Neill Option A" | "O'Neill Option B";
export type MinimapStripKind = 'open' | 'land' | 'window';

const SVG_NS = 'http://www.w3.org/2000/svg';
const TWO_PI = Math.PI * 2;
const VIEWBOX_SIZE = 160;
const CENTER = 80;
const RING_RADIUS = 56;
const ORBITAL_SEGMENTS = 24;
const HEADING_CONE_RADIUS = 18;
const HEADING_CONE_HALF_SPREAD_RAD = 0.42;

export type MinimapMode = 'orbital' | 'cylinder';
export type TerminatorZone = 'day' | 'terminator' | 'night';

export interface ArcSegment {
  readonly index: number;
  readonly startRad: number;
  readonly endRad: number;
  readonly pathD: string;
}

export interface OrbitalTerminatorSegment extends ArcSegment {
  readonly zone: TerminatorZone;
  readonly dayFraction: number;
}

export interface CylinderStripSegment extends ArcSegment {
  readonly kind: 'land' | 'window';
  readonly stripNumber: number;
}

export interface MinimapSnapshot {
  readonly mode: MinimapMode;
  readonly isCylinder: boolean;
  readonly habitatClass: MinimapHabitatClass;
  readonly bandPairs: number;
  readonly totalBands: number;
  readonly generatorId: string;
  readonly generatorLabel: string;
  readonly azimuthFraction: number;
  readonly azimuthDeg: number;
  /** Live camera heading yaw in radians (`0` = spinward `+s`, `+π/2` = `+u`). */
  readonly headingYawRad: number;
  /** Compass heading degrees normalized to `[0, 360)` relative to spinward `+s`. */
  readonly headingDeg: number;
  /** Whether a valid finite heading yaw was supplied for the live directional cone. */
  readonly hasHeading: boolean;
  /** SVG closed wedge `<path d="...">` centered on `(dotX, dotY)` oriented along live heading. */
  readonly headingConePathD: string;
  /** Normalized radial position inside the diagram (`1` = rim/ground, `0` = central `0g` axis). */
  readonly radialFraction: number;
  /** Player dot coordinates in SVG `0..160` space. */
  readonly dotX: number;
  readonly dotY: number;
  /** Cross-width / axial position normalized to `[0, 1]` (`0` = `-W/2`, `0.5` = `0`, `1` = `+W/2`). */
  readonly acrossNorm: number;
  readonly acrossLabel: string;
  readonly distToBoundaryM: number;
  readonly altitudeM: number;
  readonly altitudeLabel: string;
  readonly effectiveGravityG: number;
  readonly stripKind: MinimapStripKind;
  readonly stripStatusLabel: string;
  readonly stripLabel: string;
  /** Active Option B strip index (`0..totalBands-1`), or `-1` on Open Ring / Option A cylinder. */
  readonly activeStripIndex: number;
  /** True when the explorer is currently inside an O'Neill Option B 60° Glass Window strip. */
  readonly onWindowStrip: boolean;
  /** Distance (m) to the nearest Option B Land/Window strip seam (`null` on non-Option-B). */
  readonly nearestSeamDistanceM: number | null;
  readonly nearestSeamLabel: string | null;
  /** Forward spinward distance (m) to the next Glass Window strip (`0` if inside one, `null` if non-Option-B). */
  readonly nextWindowDistanceM: number | null;
  readonly nextWindowLabel: string | null;
  readonly lightingZone: TerminatorZone;
  readonly orbitalSegments: readonly OrbitalTerminatorSegment[];
  readonly cylinderStrips: readonly CylinderStripSegment[];
}

function clamp(v: number, lo: number, hi: number): number {
  if (!Number.isFinite(v)) return lo;
  return Math.max(lo, Math.min(hi, v));
}

/**
 * Exact Option B band-pair count matching `packages/worldgen/src/generators/oneill-banded-v1.ts`
 * (`#3109`): returns `0` for open rings and explicit Option A cylinders (`bands < 2`), `bands / 2`
 * (or odd `bands`) for explicit `bands >= 2`, or `3` when `bands` is omitted/non-finite on
 * case-insensitive `generator: 'oneill-banded-v1'`.
 */
export function resolveCylinderBandPairs(
  spec: Pick<RingSpec, 'ends' | 'bands' | 'generator'> | null | undefined,
): number {
  if (spec?.ends !== 'caps') return 0;
  const raw = spec.bands;
  if (typeof raw === 'number' && Number.isFinite(raw)) {
    const rounded = Math.round(raw);
    if (rounded < 2) return 0;
    if (rounded % 2 === 0) return Math.min(12, rounded / 2);
    return Math.min(12, rounded);
  }
  const gen = typeof spec.generator === 'string' ? spec.generator.trim().toLowerCase() : '';
  if (gen === 'oneill-banded-v1') return 3;
  return 0;
}

/** Classifies a `[0, 1)` local day fraction into sunlit day, twilight terminator, or shadow night. */
export function classifyDayZone(dayFraction: number): TerminatorZone {
  const f = floorMod(Number.isFinite(dayFraction) ? dayFraction : 0.5, 1);
  if ((f >= 0.21 && f <= 0.28) || (f >= 0.72 && f <= 0.79)) return 'terminator';
  if (f > 0.28 && f < 0.72) return 'day';
  return 'night';
}

/** Formats an SVG circular arc path segment from `startRad` to `endRad` (0 rad at 12 o'clock, CW). */
export function buildArcPathD(
  cx: number,
  cy: number,
  radius: number,
  startRad: number,
  endRad: number,
): string {
  const a0 = startRad - Math.PI / 2;
  const a1 = endRad - Math.PI / 2;
  const x0 = cx + radius * Math.cos(a0);
  const y0 = cy + radius * Math.sin(a0);
  const x1 = cx + radius * Math.cos(a1);
  const y1 = cy + radius * Math.sin(a1);
  const largeArc = endRad - startRad > Math.PI ? 1 : 0;
  return `M ${x0.toFixed(2)} ${y0.toFixed(2)} A ${radius.toFixed(2)} ${radius.toFixed(2)} 0 ${largeArc} 1 ${x1.toFixed(2)} ${y1.toFixed(2)}`;
}

/** Formats a closed radial sector wedge SVG path from `(cx, cy)` across `[startRad, endRad]` (0 rad at 12 o'clock, CW). */
export function buildSectorWedgePathD(
  cx: number,
  cy: number,
  radius: number,
  startRad: number,
  endRad: number,
): string {
  const a0 = startRad - Math.PI / 2;
  const a1 = endRad - Math.PI / 2;
  const x0 = cx + radius * Math.cos(a0);
  const y0 = cy + radius * Math.sin(a0);
  const x1 = cx + radius * Math.cos(a1);
  const y1 = cy + radius * Math.sin(a1);
  const largeArc = endRad - startRad > Math.PI ? 1 : 0;
  return `M ${cx.toFixed(2)} ${cy.toFixed(2)} L ${x0.toFixed(2)} ${y0.toFixed(2)} A ${radius.toFixed(2)} ${radius.toFixed(2)} 0 ${largeArc} 1 ${x1.toFixed(2)} ${y1.toFixed(2)} Z`;
}

/**
 * Formats a closed SVG directional heading cone wedge centered at `(cx, cy)` oriented along
 * `screenRad` (SVG screen radians: `0` = `+x` right, `+π/2` = `+y` down).
 */
export function buildHeadingConePathD(
  cx: number,
  cy: number,
  screenRad: number,
  radius = HEADING_CONE_RADIUS,
  halfSpreadRad = HEADING_CONE_HALF_SPREAD_RAD,
): string {
  const safeCx = Number.isFinite(cx) ? cx : CENTER;
  const safeCy = Number.isFinite(cy) ? cy : CENTER;
  const safeRad = Number.isFinite(screenRad) ? screenRad : 0;
  const safeRadius = Number.isFinite(radius) && radius > 0 ? radius : HEADING_CONE_RADIUS;
  const safeSpread =
    Number.isFinite(halfSpreadRad) && halfSpreadRad > 0 && halfSpreadRad < Math.PI / 2
      ? halfSpreadRad
      : HEADING_CONE_HALF_SPREAD_RAD;
  const a0 = safeRad - safeSpread;
  const a1 = safeRad + safeSpread;
  const x0 = safeCx + safeRadius * Math.cos(a0);
  const y0 = safeCy + safeRadius * Math.sin(a0);
  const x1 = safeCx + safeRadius * Math.cos(a1);
  const y1 = safeCy + safeRadius * Math.sin(a1);
  return `M ${safeCx.toFixed(2)} ${safeCy.toFixed(2)} L ${x0.toFixed(2)} ${y0.toFixed(2)} A ${safeRadius.toFixed(2)} ${safeRadius.toFixed(2)} 0 0 1 ${x1.toFixed(2)} ${y1.toFixed(2)} Z`;
}

/** Computes 24 orbital daylight/terminator/night segments around an Open Ringworld. */
export function computeOrbitalTerminatorSegments(
  spec: RingSpec,
  timeS: number,
): OrbitalTerminatorSegment[] {
  const circ =
    Number.isFinite(spec.circumferenceM) && spec.circumferenceM > 0 ? spec.circumferenceM : 1;
  const safeTimeS = Number.isFinite(timeS) ? timeS : 0;
  const step = TWO_PI / ORBITAL_SEGMENTS;
  const out: OrbitalTerminatorSegment[] = [];
  for (let i = 0; i < ORBITAL_SEGMENTS; i += 1) {
    const midFrac = (i + 0.5) / ORBITAL_SEGMENTS;
    const samplePos = fromAbsS(midFrac * circ, circ, 0, 0);
    let dayFraction = 0.5;
    try {
      const raw = tAt(spec, samplePos, safeTimeS);
      if (Number.isFinite(raw)) dayFraction = floorMod(raw, 1);
    } catch {
      dayFraction = 0.5;
    }
    const startRad = i * step;
    const endRad = (i + 1) * step;
    out.push({
      index: i,
      startRad,
      endRad,
      pathD: buildArcPathD(CENTER, CENTER, RING_RADIUS, startRad, endRad),
      zone: classifyDayZone(dayFraction),
      dayFraction,
    });
  }
  return out;
}

/**
 * Computes exact alternating Land & Window arcs for an Option B O'Neill Cylinder (`bands = 2 * pairs`),
 * following the exact `#3109` convention (`floor(f * totalBands) % 2 === 0` => Land, `=== 1` => Window).
 */
export function computeCylinderStripSegments(bandPairs: number): CylinderStripSegment[] {
  if (bandPairs <= 0) return [];
  const total = bandPairs * 2;
  const step = TWO_PI / total;
  const out: CylinderStripSegment[] = [];
  for (let i = 0; i < total; i += 1) {
    const isLand = i % 2 === 0;
    const startRad = i * step;
    const endRad = (i + 1) * step;
    out.push({
      index: i,
      startRad,
      endRad,
      pathD: buildArcPathD(CENTER, CENTER, RING_RADIUS, startRad, endRad),
      kind: isLand ? 'land' : 'window',
      stripNumber: Math.floor(i / 2) + 1,
    });
  }
  return out;
}

function formatDistanceLabel(meters: number): string {
  const safe = Math.max(0, Number.isFinite(meters) ? meters : 0);
  if (safe >= 1000) return `${(safe / 1000).toFixed(1)} km`;
  return `${Math.round(safe)} m`;
}

/** Formats signed altitude cleanly as metres (`< 1000 m`) or kilometres (`>= 1000 m`). */
export function formatAltitudeLabel(altitudeM: number): string {
  const safe = Number.isFinite(altitudeM) ? altitudeM : 0;
  const abs = Math.abs(safe);
  const sign = safe < -0.5 ? '-' : '';
  if (abs >= 1000) return `${sign}${(abs / 1000).toFixed(2)} km`;
  return `${sign}${Math.round(abs)} m`;
}

/** Formats the compact footer altitude/gravity caption (`m` / `km`, plus O'Neill `g(h)` on closed cylinders). */
export function formatAltitudeGravityCaption(
  altitudeM: number,
  isCylinder: boolean,
  effectiveGravityG: number,
): string {
  const alt = formatAltitudeLabel(altitudeM);
  if (isCylinder) {
    const g = Number.isFinite(effectiveGravityG) ? Math.max(0, effectiveGravityG) : 0;
    return `${alt} · ${g.toFixed(2)}g`;
  }
  return `${alt} AGL`;
}

/** Resolves a human-friendly generator label across all live `@arcward/worldgen` generators. */
export function resolveGeneratorDisplayName(generatorId: string): string {
  const clean =
    typeof generatorId === 'string' && generatorId.trim().length > 0
      ? generatorId.trim()
      : 'ring-v1';
  const lowerClean = clean.toLowerCase();
  try {
    for (const g of listWorldGeneratorMeta()) {
      if (
        (g.id === clean || g.id.toLowerCase() === lowerClean) &&
        typeof g.label === 'string' &&
        g.label.trim().length > 0
      ) {
        return g.label.trim();
      }
    }
  } catch {
    // Fallback cleanly if generator registry is unavailable.
  }
  return clean
    .replace(/-v\d+$/i, '')
    .split(/[-_]+/)
    .filter((p) => p.length > 0)
    .map((p) => `${p.slice(0, 1).toUpperCase()}${p.slice(1)}`)
    .join(' ');
}

/** Computes nearest spinward/antispinward distance (m) to an Option B Land/Window strip seam. */
export function computeNearestStripSeamDistanceM(
  azimuthFraction: number,
  circumferenceM: number,
  bandPairs: number,
): number | null {
  if (bandPairs <= 0 || !Number.isFinite(circumferenceM) || circumferenceM <= 0) return null;
  const totalBands = bandPairs * 2;
  const scaled = floorMod(Number.isFinite(azimuthFraction) ? azimuthFraction : 0, 1) * totalBands;
  const fracInBand = scaled - Math.floor(scaled);
  const nearestFrac = Math.min(fracInBand, 1 - fracInBand) / totalBands;
  return Math.max(0, nearestFrac * circumferenceM);
}

/** Computes the SVG `viewBox` for `Local | Regional | Full Ring` scale zoom around `(dotX, dotY)`. */
export function computeMinimapViewBox(
  snap: Pick<MinimapSnapshot, 'dotX' | 'dotY'>,
  zoom: MinimapZoomScale,
): string {
  const def = MINIMAP_ZOOM_SCALES.find((z) => z.id === zoom);
  if (!def || def.id === 'full') return `0 0 ${VIEWBOX_SIZE} ${VIEWBOX_SIZE}`;
  const span = def.viewSpan;
  const half = span * 0.5;
  const cx = Number.isFinite(snap.dotX) ? snap.dotX : CENTER;
  const cy = Number.isFinite(snap.dotY) ? snap.dotY : CENTER;
  const minX = clamp(cx - half, -12, VIEWBOX_SIZE - span + 12);
  const minY = clamp(cy - half, -12, VIEWBOX_SIZE - span + 12);
  return `${minX.toFixed(2)} ${minY.toFixed(2)} ${span.toFixed(2)} ${span.toFixed(2)}`;
}

/** Builds a canonical shareable Arcward position deep-link URL preserving active flags & habitat spec. */
export function buildMinimapShareUrl(input: {
  readonly ringKey?: string;
  readonly pathname?: string;
  readonly search?: string;
  readonly origin?: string;
  readonly spec: RingSpec;
  readonly pos: RingPos;
  readonly yawRad?: number;
}): string {
  const rawPath =
    typeof input.pathname === 'string' && input.pathname.trim().length > 0
      ? input.pathname.trim()
      : input.ringKey
        ? `/r/${input.ringKey
            .trim()
            .toLowerCase()
            .replace(/[^a-z0-9_-]+/g, '-')}`
        : '/';
  const rawSearch =
    typeof input.search === 'string'
      ? input.search.startsWith('?')
        ? input.search.slice(1)
        : input.search
      : '';
  const params = new URLSearchParams(rawSearch);

  const existingFlags = (params.get('flags') ?? '')
    .split(',')
    .map((f) => f.trim())
    .filter((f) => f.length > 0);
  if (!existingFlags.includes(RING_MINIMAP_FLAG)) {
    existingFlags.push(RING_MINIMAP_FLAG);
  }
  params.set('flags', existingFlags.join(','));

  const gen =
    typeof input.spec.generator === 'string' && input.spec.generator.trim().length > 0
      ? input.spec.generator.trim()
      : 'ring-v1';
  if (gen !== 'ring-v1') {
    params.set('gen', gen);
  } else {
    params.delete('gen');
  }

  if (input.spec.ends === 'caps') {
    params.set('ends', 'caps');
    const pairs = resolveCylinderBandPairs(input.spec);
    if (pairs > 0) {
      params.set('bands', String(pairs * 2));
    } else {
      params.delete('bands');
    }
  } else {
    params.delete('ends');
    params.delete('bands');
  }

  const sAbs = absS(input.pos);
  const safeS = Number.isFinite(sAbs) ? Math.round(sAbs * 100) / 100 : 0;
  const safeU = Number.isFinite(input.pos.u) ? Math.round(input.pos.u * 100) / 100 : 0;
  const safeH = Number.isFinite(input.pos.h) ? Math.round(input.pos.h * 100) / 100 : 0;
  params.set('s', String(safeS));
  params.set('u', String(safeU));
  params.set('h', String(safeH));
  if (typeof input.yawRad === 'number' && Number.isFinite(input.yawRad)) {
    params.set('yaw', String(Math.round(input.yawRad * 1000) / 1000));
  }

  const pairsOut: string[] = [];
  for (const [k, v] of params.entries()) {
    if (k === 'flags') {
      pairsOut.push(`flags=${existingFlags.map((t) => encodeURIComponent(t)).join(',')}`);
    } else {
      pairsOut.push(`${encodeURIComponent(k)}=${encodeURIComponent(v)}`);
    }
  }
  const rel = `${rawPath}?${pairsOut.join('&')}`;
  if (
    typeof input.origin === 'string' &&
    input.origin.trim().length > 0 &&
    input.origin.trim() !== 'null'
  ) {
    return `${input.origin.trim().replace(/\/+$/, '')}${rel}`;
  }
  return rel;
}

/** Computes forward spinward distance (m) to the next Option B Glass Window strip (`0` if already inside one). */
export function computeNextWindowDistanceM(
  azimuthFraction: number,
  circumferenceM: number,
  bandPairs: number,
): number | null {
  if (bandPairs <= 0 || !Number.isFinite(circumferenceM) || circumferenceM <= 0) return null;
  const totalBands = bandPairs * 2;
  const scaled = floorMod(Number.isFinite(azimuthFraction) ? azimuthFraction : 0, 1) * totalBands;
  const bandIdx = Math.floor(scaled) % totalBands;
  if (bandIdx % 2 === 1) return 0;
  const fracToEdge = (bandIdx + 1 - scaled) / totalBands;
  return Math.max(0, fracToEdge * circumferenceM);
}

/** Computes the complete deterministic minimap snapshot for the live `RingSpec`, `pos`, `timeS`, and optional `yawRad`. */
export function computeMinimapSnapshot(
  spec: RingSpec,
  pos: RingPos,
  timeS: number,
  yawRad?: number,
  flags?: readonly string[],
): MinimapSnapshot {
  const isCylinder = spec.ends === 'caps';
  const mode: MinimapMode = isCylinder ? 'cylinder' : 'orbital';
  const circ =
    Number.isFinite(spec.circumferenceM) && spec.circumferenceM > 0 ? spec.circumferenceM : 1;
  const radiusM = Number.isFinite(spec.radiusM) && spec.radiusM > 0 ? spec.radiusM : circ / TWO_PI;
  const halfWidthM = Number.isFinite(spec.widthM) && spec.widthM > 0 ? spec.widthM * 0.5 : 1;
  const generatorId =
    typeof spec.generator === 'string' && spec.generator.trim().length > 0
      ? spec.generator.trim()
      : 'ring-v1';

  const safeTs0 = Number.isFinite(pos?.ts0) ? pos.ts0 : 0;
  const safeS = Number.isFinite(pos?.s) ? pos.s : 0;
  const altitudeM = Number.isFinite(pos?.h) ? pos.h : 0;
  const uM = Number.isFinite(pos?.u) ? pos.u : 0;
  const safeTimeS = Number.isFinite(timeS) ? timeS : 0;
  const safePos: RingPos = { ts0: safeTs0, s: safeS, u: uM, h: altitudeM };

  const rawAbs = absS(safePos);
  const sAbs = Number.isFinite(rawAbs) ? rawAbs : 0;
  const rawMod = floorMod(sAbs, circ);
  const azimuthFraction = Number.isFinite(rawMod)
    ? rawMod >= circ || rawMod < 0
      ? 0
      : rawMod / circ
    : 0;
  const azimuthDeg = azimuthFraction * 360;
  const altitudeLabel = formatAltitudeLabel(altitudeM);

  // Radial position inside diagram: Open Ring sits on perimeter (1.0); O'Neill moves inward toward 0g center as h -> R.
  const radialFraction = isCylinder ? clamp(1 - altitudeM / radiusM, 0, 1) : 1;
  const dotRadius = RING_RADIUS * radialFraction;
  const theta = azimuthFraction * TWO_PI - Math.PI / 2;
  const dotX = CENTER + dotRadius * Math.cos(theta);
  const dotY = CENTER + dotRadius * Math.sin(theta);

  // Heading cone wedge: `yaw = 0` looks along spinward tangent (`+s`, screen angle `azimuthFraction * 2π`).
  const hasHeading = typeof yawRad === 'number' && Number.isFinite(yawRad);
  const headingYawRad = hasHeading ? yawRad : 0;
  const headingDeg = (floorMod(headingYawRad, TWO_PI) / TWO_PI) * 360;
  const headingScreenRad = azimuthFraction * TWO_PI + headingYawRad;
  const headingConePathD = buildHeadingConePathD(dotX, dotY, headingScreenRad);

  const acrossNorm = clamp((uM / halfWidthM + 1) * 0.5, 0, 1);
  const distToBoundaryM = Math.max(0, halfWidthM - Math.abs(uM));

  const g0 = Number.isFinite(spec.gravityG) && spec.gravityG > 0 ? spec.gravityG : 1;
  const effectiveGravityG = isCylinder ? g0 * radialFraction : g0;

  const bandPairs = resolveCylinderBandPairs(spec);
  const totalBands = bandPairs * 2;
  const habitatClass: MinimapHabitatClass = isCylinder
    ? bandPairs > 0
      ? "O'Neill Option B"
      : "O'Neill Option A"
    : 'Open Ring';
  const generatorLabel = resolveGeneratorDisplayName(generatorId);

  let stripKind: MinimapStripKind = isCylinder ? 'land' : 'open';
  let stripStatusLabel = isCylinder ? 'Continuous Land' : 'Open Ring';
  let stripLabel = 'Continuous Land';
  let activeStripIndex = -1;
  let onWindowStrip = false;
  let nearestSeamDistanceM: number | null = null;
  let nearestSeamLabel: string | null = null;
  let nextWindowDistanceM: number | null = null;
  let nextWindowLabel: string | null = null;
  if (isCylinder && bandPairs > 0) {
    const bandIdx = Math.floor(azimuthFraction * totalBands) % totalBands;
    activeStripIndex = bandIdx;
    const isLand = bandIdx % 2 === 0;
    onWindowStrip = !isLand;
    stripKind = isLand ? 'land' : 'window';
    stripStatusLabel = isLand ? 'Land Strip' : 'Window Strip';
    const num = Math.floor(bandIdx / 2) + 1;
    stripLabel = isLand ? `Land ${num}/${bandPairs}` : `Window ${num}/${bandPairs}`;
    nearestSeamDistanceM = computeNearestStripSeamDistanceM(azimuthFraction, circ, bandPairs);
    nearestSeamLabel = `Seam ${formatDistanceLabel(nearestSeamDistanceM ?? 0)}`;
    nextWindowDistanceM = computeNextWindowDistanceM(azimuthFraction, circ, bandPairs);
    nextWindowLabel = onWindowStrip
      ? 'On Glass Window'
      : `Next Window ${formatDistanceLabel(nextWindowDistanceM ?? 0)}`;
  } else if (!isCylinder) {
    stripLabel = `Az ${azimuthDeg.toFixed(1)}°`;
  }
  let lightingZone: TerminatorZone = 'day';
  try {
    lightingZone = classifyDayZone(tAt(spec, safePos, safeTimeS, flags));
  } catch {
    lightingZone = 'day';
  }

  const acrossLabel = isCylinder
    ? `End-Cap ${formatDistanceLabel(distToBoundaryM)}`
    : `Rim ${formatDistanceLabel(distToBoundaryM)}`;

  return {
    mode,
    isCylinder,
    habitatClass,
    bandPairs,
    totalBands,
    generatorId,
    generatorLabel,
    azimuthFraction,
    azimuthDeg,
    headingYawRad,
    headingDeg,
    hasHeading,
    headingConePathD,
    radialFraction,
    dotX,
    dotY,
    acrossNorm,
    acrossLabel,
    distToBoundaryM,
    altitudeM,
    altitudeLabel,
    effectiveGravityG,
    stripKind,
    stripStatusLabel,
    stripLabel,
    activeStripIndex,
    onWindowStrip,
    nearestSeamDistanceM,
    nearestSeamLabel,
    nextWindowDistanceM,
    nextWindowLabel,
    lightingZone,
    orbitalSegments: isCylinder ? [] : computeOrbitalTerminatorSegments(spec, safeTimeS),
    cylinderStrips: isCylinder ? computeCylinderStripSegments(bandPairs) : [],
  };
}

function createSvgNode(
  doc: Document,
  tag: string,
  attrs: Record<string, string | number>,
): Element {
  const el =
    typeof doc.createElementNS === 'function'
      ? doc.createElementNS(SVG_NS, tag)
      : doc.createElement(tag);
  for (const [k, v] of Object.entries(attrs)) {
    el.setAttribute(k, String(v));
  }
  return el;
}

export interface MinimapDiagramDom {
  readonly svg: Element;
  readonly update: (
    snap: MinimapSnapshot,
    zoom?: MinimapZoomScale,
    pins?: readonly MinimapTacticalPin[],
  ) => void;
}

function pinToken(kind: MinimapTacticalPinKind) {
  if (kind === 'shelter') return MINIMAP_PIN_PALETTE.shelter;
  if (kind === 'beacon') return MINIMAP_PIN_PALETTE.beacon;
  if (kind === 'fauna') return MINIMAP_PIN_PALETTE.fauna;
  return MINIMAP_PIN_PALETTE.transit;
}

function zoneToken(zone: TerminatorZone) {
  if (zone === 'day') return MINIMAP_ZONE_PALETTE.day;
  if (zone === 'terminator') return MINIMAP_ZONE_PALETTE.terminator;
  return MINIMAP_ZONE_PALETTE.night;
}

/**
 * Creates a pure zero-`innerHTML` SVG diagram that dynamically switches between Open Ringworld
 * orbital mode and O'Neill Cylinder cross-section mode (Option A continuous / Option B 3+3 bands).
 */
export function createMinimapDiagram(doc: Document): MinimapDiagramDom {
  const svg = createSvgNode(doc, 'svg', {
    class: 'aw-rm-svg',
    viewBox: `0 0 ${VIEWBOX_SIZE} ${VIEWBOX_SIZE}`,
    role: 'img',
    'aria-label': 'Orbital and habitat cross-section map',
  });

  const backdrop = createSvgNode(doc, 'circle', {
    cx: CENTER,
    cy: CENTER,
    r: RING_RADIUS,
    fill: 'rgba(8, 14, 22, 0.72)',
    stroke: 'rgba(180, 224, 255, 0.22)',
    'stroke-width': 1.5,
  });
  svg.appendChild(backdrop);

  const stripShadingGroup = createSvgNode(doc, 'g', {
    'data-layer': 'strip-shading',
    hidden: '',
    display: 'none',
  });
  svg.appendChild(stripShadingGroup);

  const ringsGroup = createSvgNode(doc, 'g', { 'data-layer': 'arcs' });
  svg.appendChild(ringsGroup);

  const activeStripArc = createSvgNode(doc, 'path', {
    d: '',
    fill: 'none',
    stroke: '#a8ffd4',
    'stroke-width': 9.5,
    'stroke-opacity': '0.35',
    'stroke-linecap': 'butt',
    'data-marker': 'active-strip',
    hidden: '',
    display: 'none',
  });
  svg.appendChild(activeStripArc);

  const stripTicksGroup = createSvgNode(doc, 'g', {
    'data-layer': 'strip-ticks',
    hidden: '',
    display: 'none',
  });
  svg.appendChild(stripTicksGroup);

  const guideGroup = createSvgNode(doc, 'g', { 'data-layer': 'guides' });
  const halfGRing = createSvgNode(doc, 'circle', {
    cx: CENTER,
    cy: CENTER,
    r: (RING_RADIUS * 0.5).toFixed(1),
    fill: 'none',
    stroke: 'rgba(159, 208, 255, 0.3)',
    'stroke-width': 1,
    'stroke-dasharray': '3 3',
    'data-guide': 'half-g-ring',
  });
  const axisDot = createSvgNode(doc, 'circle', {
    cx: CENTER,
    cy: CENTER,
    r: 3.5,
    fill: '#f5c96b',
    'data-guide': 'center-mark',
  });
  guideGroup.appendChild(halfGRing);
  guideGroup.appendChild(axisDot);
  svg.appendChild(guideGroup);

  const radialTether = createSvgNode(doc, 'line', {
    x1: CENTER,
    y1: CENTER - RING_RADIUS,
    x2: CENTER,
    y2: CENTER - RING_RADIUS,
    stroke: 'rgba(123, 224, 195, 0.65)',
    'stroke-width': 1.5,
    'stroke-dasharray': '2 2',
    'data-marker': 'radial-tether',
  });
  svg.appendChild(radialTether);

  const headingCone = createSvgNode(doc, 'path', {
    d: buildHeadingConePathD(CENTER, CENTER - RING_RADIUS, 0),
    fill: 'rgba(123, 224, 195, 0.34)',
    stroke: '#b8ffe9',
    'stroke-width': 1.1,
    'stroke-linejoin': 'round',
    'data-marker': 'heading-cone',
    hidden: '',
    display: 'none',
  });
  svg.appendChild(headingCone);

  const tacticalPinsGroup = createSvgNode(doc, 'g', {
    'data-layer': 'tactical-pins',
    hidden: '',
    display: 'none',
  });
  svg.appendChild(tacticalPinsGroup);

  const playerHalo = createSvgNode(doc, 'circle', {
    cx: CENTER,
    cy: CENTER - RING_RADIUS,
    r: 7,
    fill: 'rgba(123, 224, 195, 0.25)',
    'data-marker': 'player-halo',
  });
  const playerDot = createSvgNode(doc, 'circle', {
    cx: CENTER,
    cy: CENTER - RING_RADIUS,
    r: 4,
    fill: '#7be0c3',
    stroke: '#071620',
    'stroke-width': 1.5,
    'data-marker': 'player-dot',
  });
  svg.appendChild(playerHalo);
  svg.appendChild(playerDot);

  let renderedKey = '';
  let renderedPinsKey = '';

  const clearChildren = (el: Element): void => {
    while (el.firstChild) {
      el.removeChild(el.firstChild);
    }
  };

  const setSvgVisible = (el: Element, visible: boolean): void => {
    if (visible) {
      el.removeAttribute('hidden');
      el.removeAttribute('display');
    } else {
      el.setAttribute('hidden', '');
      el.setAttribute('display', 'none');
    }
  };

  const update = (
    snap: MinimapSnapshot,
    zoom: MinimapZoomScale = 'full',
    pins: readonly MinimapTacticalPin[] = [],
  ): void => {
    svg.setAttribute('viewBox', computeMinimapViewBox(snap, zoom));
    svg.setAttribute('data-zoom', zoom);
    const key = snap.isCylinder
      ? `cyl:${snap.bandPairs}`
      : `orb:${snap.orbitalSegments.map((s) => s.zone[0]).join('')}`;

    if (key !== renderedKey) {
      renderedKey = key;
      clearChildren(stripShadingGroup);
      clearChildren(ringsGroup);
      clearChildren(stripTicksGroup);

      if (snap.isCylinder) {
        if (snap.bandPairs === 0) {
          ringsGroup.appendChild(
            createSvgNode(doc, 'circle', {
              cx: CENTER,
              cy: CENTER,
              r: RING_RADIUS,
              fill: 'none',
              stroke: '#3fd490',
              'stroke-width': 6.5,
              'data-strip': 'continuous-land',
            }),
          );
          setSvgVisible(stripShadingGroup, false);
          setSvgVisible(stripTicksGroup, false);
        } else {
          for (const seg of snap.cylinderStrips) {
            stripShadingGroup.appendChild(
              createSvgNode(doc, 'path', {
                d: buildSectorWedgePathD(CENTER, CENTER, RING_RADIUS - 3, seg.startRad, seg.endRad),
                fill: seg.kind === 'land' ? 'rgba(63, 212, 144, 0.14)' : 'rgba(92, 225, 255, 0.09)',
                stroke: seg.kind === 'window' ? 'rgba(186, 244, 255, 0.24)' : 'none',
                'stroke-width': seg.kind === 'window' ? 0.75 : 0,
                'stroke-dasharray': seg.kind === 'window' ? '2 3' : 'none',
                'data-strip-sector': seg.kind,
                'data-strip-index': seg.index,
              }),
            );
            ringsGroup.appendChild(
              createSvgNode(doc, 'path', {
                d: seg.pathD,
                fill: 'none',
                stroke: seg.kind === 'land' ? '#3fd490' : '#5ce1ff',
                'stroke-width': seg.kind === 'land' ? 7.5 : 5,
                'stroke-opacity': seg.kind === 'land' ? '0.96' : '0.88',
                'stroke-linecap': 'butt',
                'data-strip': seg.kind,
                'data-strip-index': seg.index,
              }),
            );
            if (seg.kind === 'window') {
              ringsGroup.appendChild(
                createSvgNode(doc, 'path', {
                  d: seg.pathD,
                  fill: 'none',
                  stroke: '#dffaff',
                  'stroke-width': 1.5,
                  'stroke-dasharray': '4 3',
                  'stroke-linecap': 'butt',
                  'data-strip-glass': 'window',
                  'data-strip-index': seg.index,
                }),
              );
            }
            const seamAngle = seg.startRad - Math.PI / 2;
            const innerR = RING_RADIUS - 5.5;
            const outerR = RING_RADIUS + 5.5;
            stripTicksGroup.appendChild(
              createSvgNode(doc, 'line', {
                x1: (CENTER + innerR * Math.cos(seamAngle)).toFixed(2),
                y1: (CENTER + innerR * Math.sin(seamAngle)).toFixed(2),
                x2: (CENTER + outerR * Math.cos(seamAngle)).toFixed(2),
                y2: (CENTER + outerR * Math.sin(seamAngle)).toFixed(2),
                stroke: '#d8f1ff',
                'stroke-width': 1.4,
                'stroke-opacity': '0.78',
                'data-strip-tick': seg.index,
              }),
            );
          }
          setSvgVisible(stripShadingGroup, true);
          setSvgVisible(stripTicksGroup, true);
        }
        setSvgVisible(halfGRing, true);
        axisDot.setAttribute('fill', '#9fd0ff');
        axisDot.setAttribute('r', '3');
      } else {
        for (const seg of snap.orbitalSegments) {
          const zt = zoneToken(seg.zone);
          ringsGroup.appendChild(
            createSvgNode(doc, 'path', {
              d: seg.pathD,
              fill: 'none',
              stroke: zt.hex,
              'stroke-width': zt.strokeWidth,
              'stroke-dasharray': zt.dashArray,
              'stroke-linecap': 'butt',
              'data-zone': seg.zone,
              'data-zone-pattern': zt.pattern,
            }),
          );
        }
        setSvgVisible(stripShadingGroup, false);
        setSvgVisible(stripTicksGroup, false);
        setSvgVisible(halfGRing, false);
        axisDot.setAttribute('fill', '#f5c96b');
        axisDot.setAttribute('r', '4.5');
      }
    }

    const activeSeg =
      snap.isCylinder && snap.bandPairs > 0 && snap.activeStripIndex >= 0
        ? (snap.cylinderStrips[snap.activeStripIndex] ?? null)
        : null;
    if (activeSeg) {
      activeStripArc.setAttribute('d', activeSeg.pathD);
      activeStripArc.setAttribute('stroke', activeSeg.kind === 'land' ? '#a8ffd4' : '#bdf4ff');
      activeStripArc.setAttribute('data-active-kind', activeSeg.kind);
      setSvgVisible(activeStripArc, true);
    } else {
      activeStripArc.setAttribute('d', '');
      activeStripArc.removeAttribute('data-active-kind');
      setSvgVisible(activeStripArc, false);
    }

    const safeAzimuthFraction = Number.isFinite(snap.azimuthFraction) ? snap.azimuthFraction : 0;
    const safeDotX = Number.isFinite(snap.dotX) ? snap.dotX : CENTER;
    const safeDotY = Number.isFinite(snap.dotY) ? snap.dotY : CENTER - RING_RADIUS;
    const safeGravityG = Number.isFinite(snap.effectiveGravityG) ? snap.effectiveGravityG : 1;

    const theta = safeAzimuthFraction * TWO_PI - Math.PI / 2;
    const rimX = CENTER + RING_RADIUS * Math.cos(theta);
    const rimY = CENTER + RING_RADIUS * Math.sin(theta);

    if (snap.isCylinder) {
      setSvgVisible(radialTether, true);
      radialTether.setAttribute('x1', rimX.toFixed(2));
      radialTether.setAttribute('y1', rimY.toFixed(2));
      radialTether.setAttribute('x2', safeDotX.toFixed(2));
      radialTether.setAttribute('y2', safeDotY.toFixed(2));
    } else {
      setSvgVisible(radialTether, false);
    }

    const safeHeadingDeg = Number.isFinite(snap.headingDeg) ? snap.headingDeg : 0;
    if (snap.hasHeading) {
      headingCone.setAttribute('d', snap.headingConePathD);
      headingCone.setAttribute('data-heading-deg', safeHeadingDeg.toFixed(0));
      setSvgVisible(headingCone, true);
    } else {
      headingCone.setAttribute('d', '');
      headingCone.removeAttribute('data-heading-deg');
      setSvgVisible(headingCone, false);
    }

    const nextPinsKey = pins
      .map((p) => `${p.id}@${p.svgX.toFixed(1)},${p.svgY.toFixed(1)}:${p.label}`)
      .join('|');
    if (nextPinsKey !== renderedPinsKey) {
      renderedPinsKey = nextPinsKey;
      clearChildren(tacticalPinsGroup);
      if (pins.length === 0) {
        setSvgVisible(tacticalPinsGroup, false);
      } else {
        for (const pin of pins) {
          const tok = pinToken(pin.kind);
          const geom = buildSvgMarkerSpec(tok.shape, pin.svgX, pin.svgY, tok.radius);
          const marker = createSvgNode(doc, geom.tag, {
            ...geom.attrs,
            fill: tok.hex,
            stroke: '#071620',
            'stroke-width': 1.2,
            'data-tactical-pin': pin.kind,
            'data-pin-shape': tok.shape,
            'data-pin-id': pin.id,
          });
          const titleNode = createSvgNode(doc, 'title', {});
          titleNode.textContent = `${tok.glyph} ${pin.label}`;
          marker.appendChild(titleNode);
          tacticalPinsGroup.appendChild(marker);
        }
        setSvgVisible(tacticalPinsGroup, true);
      }
    }

    playerHalo.setAttribute('cx', safeDotX.toFixed(2));
    playerHalo.setAttribute('cy', safeDotY.toFixed(2));
    playerDot.setAttribute('cx', safeDotX.toFixed(2));
    playerDot.setAttribute('cy', safeDotY.toFixed(2));

    const headingDesc = snap.hasHeading ? `, heading ${Math.round(safeHeadingDeg)}°` : '';
    svg.setAttribute(
      'aria-label',
      snap.isCylinder
        ? `O'Neill cylinder cross-section (${snap.generatorId}): ${snap.stripLabel}, ${snap.altitudeLabel}, ${safeGravityG.toFixed(2)} g, ${snap.acrossLabel}${headingDesc}`
        : `Ringworld orbital map (${snap.generatorId}): ${snap.stripLabel}, ${snap.lightingZone}, ${snap.altitudeLabel}, ${snap.acrossLabel}${headingDesc}`,
    );
  };

  return { svg, update };
}

const EDITABLE_ARIA_ROLES = new Set(['textbox', 'searchbox', 'combobox']);

interface RoleTargetLike {
  readonly nodeType?: unknown;
  readonly parentElement?: unknown;
  readonly role?: unknown;
  readonly getAttribute?: (name: string) => string | null;
}

function hasEditableAriaRole(target: unknown): boolean {
  if (!target || typeof target !== 'object') return false;
  try {
    const raw = target as RoleTargetLike;
    const el =
      raw.nodeType === 3 && raw.parentElement && typeof raw.parentElement === 'object'
        ? (raw.parentElement as RoleTargetLike)
        : raw;
    const attrRole = typeof el.getAttribute === 'function' ? el.getAttribute('role') : undefined;
    const rawRole =
      typeof attrRole === 'string' && attrRole.trim().length > 0
        ? attrRole
        : typeof el.role === 'string'
          ? el.role
          : '';
    if (!rawRole) return false;
    for (const token of rawRole.trim().toLowerCase().split(/\s+/)) {
      if (EDITABLE_ARIA_ROLES.has(token)) return true;
    }
  } catch {
    return false;
  }
  return false;
}

function isEditableRingMinimapTarget(target: unknown): boolean {
  if (!target || typeof target !== 'object') return false;
  try {
    if (isEditableKeyTarget(target as EventTarget)) return true;
  } catch {
    // Ignore hostile or partial target stubs.
  }
  return hasEditableAriaRole(target);
}

function isRingMinimapEditableEvent(e: KeyboardEvent, doc: Document): boolean {
  try {
    if (typeof e.composedPath === 'function') {
      const path = e.composedPath();
      if (Array.isArray(path)) {
        for (const node of path) {
          if (isEditableRingMinimapTarget(node)) return true;
        }
      }
    }
  } catch {
    // Ignore composedPath() failures on minimal/synthetic event stubs.
  }
  try {
    if (isEditableRingMinimapTarget(e.target)) return true;
  } catch {
    // Ignore target getter failures on minimal stubs.
  }
  try {
    if (isEditableRingMinimapTarget(doc.activeElement)) return true;
  } catch {
    // Ignore activeElement getter failures on minimal stubs.
  }
  return false;
}

/** True when Clean View (`html.aw-clean`, `body.aw-clean`, or `.aw-ui.aw-clean`) is currently active in `doc`. */
export function isRingMinimapCleanViewActive(doc: Document | null | undefined): boolean {
  if (!doc) return false;
  try {
    if (doc.documentElement?.classList?.contains?.('aw-clean')) return true;
    if (doc.body?.classList?.contains?.('aw-clean')) return true;
  } catch {
    // Ignore classList failures on minimal stubs.
  }
  if (typeof doc.querySelector === 'function') {
    try {
      if (doc.querySelector('.aw-ui.aw-clean') != null) return true;
    } catch {
      // Ignore querySelector failures on minimal stubs.
    }
  }
  return false;
}

/** True when any native `<dialog open>` or visible `[aria-modal="true"]` dialog is open in `doc`. */
export function hasRingMinimapOpenModal(doc: Document | null | undefined): boolean {
  if (!doc) return false;
  try {
    if (hasOpenModalDialog(doc)) return true;
  } catch {
    // Ignore modal dialog checks on minimal stubs.
  }
  if (typeof doc.querySelector === 'function') {
    try {
      if (doc.querySelector('[aria-modal="true"]:not([hidden])') != null) return true;
    } catch {
      // Ignore querySelector failures on minimal stubs.
    }
  }
  return false;
}

/**
 * True when a capture-phase `Escape` event is eligible to collapse the open minimap.
 * Yields to already-prevented events, repeats, modified `Escape`, IME composition, editable/ARIA
 * text targets (including Shadow DOM `composedPath()` and text-node parents), open modal dialogs
 * (`dialog[open]` / `[aria-modal="true"]:not([hidden])`), and Clean View (`html.aw-clean` /
 * `.aw-ui.aw-clean`).
 */
export function shouldHandleRingMinimapEscape(
  e: KeyboardEvent | null | undefined,
  doc: Document | null | undefined,
): boolean {
  if (!e || !doc) return false;
  if (e.code !== 'Escape') return false;
  if (e.defaultPrevented || e.repeat || e.isComposing || e.keyCode === 229) return false;
  if (e.altKey || e.shiftKey || e.ctrlKey || e.metaKey) return false;
  if (isRingMinimapEditableEvent(e, doc)) return false;
  if (hasRingMinimapOpenModal(doc)) return false;
  if (isRingMinimapCleanViewActive(doc)) return false;
  return true;
}

/**
 * Guards collision-free `Alt+Shift+5` (`Digit5`, avoiding bare `Digit1..Digit6` class switches and
 * `Shift+5`) against IME, repeat, wrong modifiers, editable/Shadow DOM/ARIA targets, open modal
 * dialogs, and Clean View (`html.aw-clean` / `.aw-ui.aw-clean`).
 */
export function shouldIgnoreRingMinimapHotkey(e: KeyboardEvent, doc: Document): boolean {
  if (!e || !doc) return true;
  if (e.defaultPrevented || e.repeat || e.isComposing || e.keyCode === 229) return true;
  if (!e.altKey || !e.shiftKey || e.ctrlKey || e.metaKey) return true;
  if (e.code !== 'Digit5') return true;
  if (isRingMinimapEditableEvent(e, doc)) return true;
  if (hasRingMinimapOpenModal(doc)) return true;
  if (isRingMinimapCleanViewActive(doc)) return true;
  return false;
}
