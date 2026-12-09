import type { LightSample, RingSpec } from '../../packages/core/src/index.ts';
import {
  clamp,
  dcos,
  dsin,
  dsqrt,
  floorMod,
} from '../../packages/detmath/src/index.ts';
import {
  createLightSample,
  dayLengthS,
  duskDurationS,
  lightAtInto,
  timeForDayFraction,
} from '../../packages/light/src/index.ts';

export type PresetId = 'great' | 'small' | 'bishop';

export interface OrbitalPreset {
  readonly id: PresetId;
  readonly label: string;
  readonly starRadiusKm: number;
  readonly starInside: boolean;
  readonly railSpeedMps: number;
  readonly flycycleSpeedMps: number;
  readonly spec: RingSpec;
}

export interface SectorLightSample {
  readonly index: number;
  readonly phiStartRad: number;
  readonly phiEndRad: number;
  readonly sunVisible: number;
  readonly skyLight: number;
}

export interface RingLandmark {
  readonly id: string;
  readonly kind: 'station' | 'spill';
  readonly label: string;
  readonly angleDeg: number;
}

export interface TransitRouteSummary {
  readonly id: 'surface-rim' | 'flycycle-arc' | 'ballistic-chord';
  readonly label: string;
  readonly distanceKm: number;
  readonly speedMps: number;
  readonly transitSeconds: number;
  readonly apexDropKm: number;
  readonly peakEffectiveG: number;
  readonly minEffectiveG: number;
}

export interface EffectiveGSample {
  readonly progress: number;
  readonly surfaceG: number;
  readonly flycycleG: number;
  readonly chordG: number;
  readonly dropKm: number;
}

export interface OrbitalMapSnapshot {
  readonly preset: OrbitalPreset;
  readonly originDeg: number;
  readonly destDeg: number;
  readonly deltaDeg: number;
  readonly deltaRad: number;
  readonly dayPhase: number;
  readonly spinSpeedMps: number;
  readonly rotationPeriodS: number;
  readonly dayLengthSeconds: number;
  readonly duskDurationSeconds: number;
  readonly closestStarDistKm: number;
  readonly grazesCentralStar: boolean;
  readonly sectors: readonly SectorLightSample[];
  readonly routes: readonly [TransitRouteSummary, TransitRouteSummary, TransitRouteSummary];
  readonly gravityCurve: readonly EffectiveGSample[];
}

const SVG_NS = 'http://www.w3.org/2000/svg';
const PI = 3.141592653589793;
const TWO_PI = 6.283185307179586;
const DEG_TO_RAD = PI / 180;
const G0_MPS2 = 9.80665;
const FLYCYCLE_SPEED_MPS = 90;
const SECTOR_COUNT = 72;

export const ORBITAL_PRESETS: Record<PresetId, OrbitalPreset> = {
  great: {
    id: 'great',
    label: 'Great Ring (153M km)',
    starRadiusKm: 696_340,
    starInside: true,
    railSpeedMps: 450,
    flycycleSpeedMps: FLYCYCLE_SPEED_MPS,
    spec: {
      gen: 'orbital-map-1',
      name: 'Great Ring',
      seed: 101n,
      ringClass: 'great',
      radiusM: 1.53e11,
      widthM: 1.6e9,
      circumferenceM: 961_327_351_200,
      gravityG: 1,
      spinMps: 1_224_903,
      rotationS: 784_819,
      star: {
        starClass: 'yellow',
        luminositySun: 1,
        colorRGB: [1, 0.97, 0.9],
        angularRadiusRad: 0.00465,
      },
      light: {
        kind: 'squares',
        plates: {
          count: 20,
          plateRadiusM: 3.06e10,
          angularLength: 0.15707963267948966,
          periodS: 1_728_000,
          phase: 0,
        },
      },
      oceanFraction: 0.36,
      atmosphere: { density: 1, tintRGB: [0.13, 0.37, 1], haze: 0.24 },
      condition: 'pristine',
      rimWallHeightM: 1_600_000,
    },
  },
  small: {
    id: 'small',
    label: 'Small Ring (5,000 km)',
    starRadiusKm: 0,
    starInside: false,
    railSpeedMps: 450,
    flycycleSpeedMps: FLYCYCLE_SPEED_MPS,
    spec: {
      gen: 'orbital-map-1',
      name: 'Small Ring',
      seed: 202n,
      ringClass: 'small',
      radiusM: 5.0e6,
      widthM: 3.2e5,
      circumferenceM: 31_415_926.5,
      gravityG: 1,
      spinMps: 7_002,
      rotationS: 4_487,
      star: {
        starClass: 'yellow',
        luminositySun: 1,
        colorRGB: [0.98, 0.96, 0.91],
        angularRadiusRad: 0.00465,
      },
      light: {
        kind: 'orbital',
        orbit: {
          tiltRad: 0.35,
          dayLengthS: 43_200,
          phase: 0,
        },
      },
      oceanFraction: 0.42,
      atmosphere: { density: 0.95, tintRGB: [0.15, 0.52, 1], haze: 0.18 },
      condition: 'pristine',
      rimWallHeightM: 3.0e5,
    },
  },
  bishop: {
    id: 'bishop',
    label: 'Bishop Ring (1,000 km)',
    starRadiusKm: 0,
    starInside: false,
    railSpeedMps: 450,
    flycycleSpeedMps: FLYCYCLE_SPEED_MPS,
    spec: {
      gen: 'orbital-map-1',
      name: 'Bishop Ring',
      seed: 303n,
      ringClass: 'bishop',
      radiusM: 1.0e6,
      widthM: 5.0e5,
      circumferenceM: 6_283_185.3,
      gravityG: 1,
      spinMps: 3_132,
      rotationS: 2_006,
      star: {
        starClass: 'white',
        luminositySun: 1.15,
        colorRGB: [0.9, 0.94, 1],
        angularRadiusRad: 0.0038,
      },
      light: {
        kind: 'artificial',
        artificial: {
          kind: 'track-sun',
          dayLengthS: 28_800,
          phase: 0,
          condition: 1,
        },
      },
      oceanFraction: 0.3,
      atmosphere: { density: 0.85, tintRGB: [0.11, 0.29, 1], haze: 0.12 },
      condition: 'pristine',
      rimWallHeightM: 2.0e5,
    },
  },
};

export const RING_LANDMARKS: readonly RingLandmark[] = [
  { id: 'first-point', kind: 'station', label: 'First-Point Hub', angleDeg: 18 },
  { id: 'spill-alpha', kind: 'spill', label: 'Fist-of-God Spill Massif', angleDeg: 64 },
  { id: 'shadow-spire', kind: 'station', label: 'Shadow Spire Relay', angleDeg: 112 },
  { id: 'spill-beta', kind: 'spill', label: 'Kzinreach Spill Crest', angleDeg: 162 },
  { id: 'arch-meridian', kind: 'station', label: 'Arch Meridian Depot', angleDeg: 210 },
  { id: 'spill-gamma', kind: 'spill', label: 'Great Rift Uplands', angleDeg: 256 },
  { id: 'antispin-port', kind: 'station', label: 'Antispin Slipway', angleDeg: 304 },
  { id: 'spill-delta', kind: 'spill', label: 'Rimward Caldera', angleDeg: 342 },
];

export const CHORD_PRESETS: readonly {
  readonly id: string;
  readonly label: string;
  readonly deltaDeg: number;
}[] = [
  { id: 'sector', label: 'Sector Hop (18°)', deltaDeg: 18 },
  { id: 'quadrant', label: 'Quadrant Chord (90°)', deltaDeg: 90 },
  { id: 'grazing', label: 'Star-Grazing (174°)', deltaDeg: 174 },
];

function absVal(x: number): number {
  return x < 0 ? -x : x;
}

function minVal(a: number, b: number): number {
  return a < b ? a : b;
}

function maxVal(a: number, b: number): number {
  return a > b ? a : b;
}

function roundInt(x: number): number {
  return x >= 0 ? (x + 0.5) | 0 : (x - 0.5) | 0;
}

function formatFixed(value: number, digits: number): string {
  return Number.isFinite(value) ? value.toFixed(digits) : '0';
}

function formatDuration(seconds: number): string {
  if (!Number.isFinite(seconds) || seconds <= 0) return '0 s';
  if (seconds < 120) return `${formatFixed(seconds, 1)} s`;
  if (seconds < 7200) return `${formatFixed(seconds / 60, 1)} min`;
  if (seconds < 172_800) return `${formatFixed(seconds / 3600, 1)} h`;
  const days = seconds / 86_400;
  if (days < 365) return `${formatFixed(days, 1)} d`;
  return `${formatFixed(days / 365.25, 2)} yr`;
}

function formatKm(km: number): string {
  if (km >= 1_000_000) return `${formatFixed(km / 1_000_000, 2)}M km`;
  if (km >= 10_000) return `${roundInt(km / 1000)}k km`;
  return `${formatFixed(km, 1)} km`;
}

export function shortestAngularDeltaDeg(originDeg: number, destDeg: number): number {
  const diff = floorMod(destDeg - originDeg, 360);
  return diff > 180 ? 360 - diff : diff;
}

export function computeSpinPhysics(spec: RingSpec): {
  readonly spinSpeedMps: number;
  readonly rotationPeriodS: number;
} {
  const gMps2 = spec.gravityG * G0_MPS2;
  const spinSpeedMps = dsqrt(maxVal(0, gMps2 * spec.radiusM));
  const rotationPeriodS = spinSpeedMps > 0 ? (TWO_PI * spec.radiusM) / spinSpeedMps : 0;
  return { spinSpeedMps, rotationPeriodS };
}

export function effectiveSpinGravityG(
  radiusM: number,
  spinSpeedMps: number,
  surfaceVelocityMps: number,
): number {
  if (!(radiusM > 0)) return 0;
  const totalSpeed = spinSpeedMps + surfaceVelocityMps;
  return (totalSpeed * totalSpeed) / (radiusM * G0_MPS2);
}

export function computeOrbitalSnapshot(
  preset: OrbitalPreset,
  originDeg = 18,
  destDeg = 112,
  dayPhase = 0.75,
): OrbitalMapSnapshot {
  const safeOrigin = floorMod(Number.isFinite(originDeg) ? originDeg : 0, 360);
  const safeDest = floorMod(Number.isFinite(destDeg) ? destDeg : 0, 360);
  const safePhase = floorMod(Number.isFinite(dayPhase) ? dayPhase : 0, 1);

  const deltaDeg = shortestAngularDeltaDeg(safeOrigin, safeDest);
  const deltaRad = deltaDeg * DEG_TO_RAD;
  const spec = preset.spec;
  const { spinSpeedMps, rotationPeriodS } = computeSpinPhysics(spec);

  // Rule 7 exact formulas: arc = r * dPhi, chord = 2 * r * sin(dPhi / 2), apex drop = r * (1 - cos(dPhi / 2)).
  const surfaceArcM = spec.radiusM * deltaRad;
  const halfDelta = 0.5 * deltaRad;
  const chordM = 2 * spec.radiusM * dsin(halfDelta);
  const apexDropM = spec.radiusM * (1 - dcos(halfDelta));
  const closestStarDistKm = (spec.radiusM * dcos(halfDelta)) / 1000;
  const grazesCentralStar =
    preset.starInside && deltaDeg > 0 && closestStarDistKm <= preset.starRadiusKm;

  const surfaceArcKm = surfaceArcM / 1000;
  const chordKm = chordM / 1000;
  const apexDropKm = apexDropM / 1000;

  // Evaluate 360° Ringworld sector lighting directly through @arcward/light.
  const sectors: SectorLightSample[] = [];
  const sample: LightSample = createLightSample();
  const timeS = timeForDayFraction(spec, 0, safePhase);
  for (let i = 0; i < SECTOR_COUNT; i++) {
    const phi0 = (i / SECTOR_COUNT) * TWO_PI;
    const phi1 = ((i + 1) / SECTOR_COUNT) * TWO_PI;
    const midFrac = (i + 0.5) / SECTOR_COUNT;
    const absS = midFrac * spec.circumferenceM;
    lightAtInto(spec, absS, 0, timeS, sample);
    sectors.push({
      index: i,
      phiStartRad: phi0,
      phiEndRad: phi1,
      sunVisible: sample.sunVisible,
      skyLight: sample.skyLight,
    });
  }

  // Prograde surface Rim-Rail & Flycycle feel higher spin centrifuge, whereas ballistic chord rides 0 g coast.
  const railSpeed = preset.railSpeedMps;
  const flySpeed = preset.flycycleSpeedMps;
  const chordSpeed = spinSpeedMps;

  const surfaceG = effectiveSpinGravityG(spec.radiusM, spinSpeedMps, railSpeed);
  const flyG = effectiveSpinGravityG(spec.radiusM, spinSpeedMps, flySpeed);

  const surfaceRoute: TransitRouteSummary = {
    id: 'surface-rim',
    label: 'Surface Rim Route (r * dPhi)',
    distanceKm: surfaceArcKm,
    speedMps: railSpeed,
    transitSeconds: surfaceArcKm > 0 ? surfaceArcM / railSpeed : 0,
    apexDropKm: 0,
    peakEffectiveG: surfaceG,
    minEffectiveG: surfaceG,
  };

  const flycycleRoute: TransitRouteSummary = {
    id: 'flycycle-arc',
    label: 'Flycycle High-Speed Arc (90 m/s)',
    distanceKm: surfaceArcKm,
    speedMps: flySpeed,
    transitSeconds: surfaceArcKm > 0 ? surfaceArcM / flySpeed : 0,
    apexDropKm: 0,
    peakEffectiveG: flyG,
    minEffectiveG: flyG,
  };

  const ballisticRoute: TransitRouteSummary = {
    id: 'ballistic-chord',
    label: 'Vacuum Ballistic Chord (2*r*sin)',
    distanceKm: chordKm,
    speedMps: chordSpeed,
    transitSeconds: chordM > 0 && chordSpeed > 0 ? chordM / chordSpeed : 0,
    apexDropKm,
    peakEffectiveG: chordM > 0 ? 1.85 : 1.0,
    minEffectiveG: chordM > 0 ? 0.0 : 1.0,
  };

  // Sample effective-g profile over normalized progress p in [0, 1].
  const curveSamples = 25;
  const gravityCurve: EffectiveGSample[] = [];
  for (let i = 0; i < curveSamples; i++) {
    const p = i / (curveSamples - 1);
    const localPhi = p * deltaRad - halfDelta;
    // Chord sagitta height above floor at progress p.
    const rCos = dcos(halfDelta);
    const radialFraction = dcos(localPhi) > 0 ? rCos / dcos(localPhi) : 1;
    const dropKm = clamp((spec.radiusM / 1000) * (1 - radialFraction), 0, apexDropKm);
    // Boost pulse at launch/capture ends (p < 0.08 or p > 0.92), microgravity 0 g coast across interior.
    const edgeDist = minVal(p, 1 - p);
    const burnEnvelope = edgeDist < 0.12 ? 1 - edgeDist / 0.12 : 0;
    const chordG = deltaDeg > 0 ? 1.85 * burnEnvelope * burnEnvelope : 1.0;

    gravityCurve.push({
      progress: p,
      surfaceG,
      flycycleG: flyG,
      chordG,
      dropKm,
    });
  }

  return {
    preset,
    originDeg: safeOrigin,
    destDeg: safeDest,
    deltaDeg,
    deltaRad,
    dayPhase: safePhase,
    spinSpeedMps,
    rotationPeriodS,
    dayLengthSeconds: dayLengthS(spec),
    duskDurationSeconds: duskDurationS(spec),
    closestStarDistKm,
    grazesCentralStar,
    sectors,
    routes: [surfaceRoute, flycycleRoute, ballisticRoute],
    gravityCurve,
  };
}

function svgEl<K extends keyof SVGElementTagNameMap>(
  doc: Document,
  tag: K,
  attrs: Record<string, string | number>,
  text?: string,
): SVGElementTagNameMap[K] {
  const node = doc.createElementNS(SVG_NS, tag);
  for (const [k, v] of Object.entries(attrs)) {
    node.setAttribute(k, String(v));
  }
  if (text !== undefined) {
    node.textContent = text;
  }
  return node;
}

function htmlEl<K extends keyof HTMLElementTagNameMap>(
  doc: Document,
  tag: K,
  className?: string,
  text?: string,
): HTMLElementTagNameMap[K] {
  const node = doc.createElement(tag);
  if (className) node.className = className;
  if (text !== undefined) node.textContent = text;
  return node;
}

function arcSectorPath(
  cx: number,
  cy: number,
  rInner: number,
  rOuter: number,
  a0: number,
  a1: number,
): string {
  const x0i = cx + rInner * dcos(a0);
  const y0i = cy + rInner * dsin(a0);
  const x1i = cx + rInner * dcos(a1);
  const y1i = cy + rInner * dsin(a1);
  const x1o = cx + rOuter * dcos(a1);
  const y1o = cy + rOuter * dsin(a1);
  const x0o = cx + rOuter * dcos(a0);
  const y0o = cy + rOuter * dsin(a0);
  const largeArc = absVal(a1 - a0) > PI ? 1 : 0;
  return `M ${x0i} ${y0i} L ${x0o} ${y0o} A ${rOuter} ${rOuter} 0 ${largeArc} 1 ${x1o} ${y1o} L ${x1i} ${y1i} A ${rInner} ${rInner} 0 ${largeArc} 0 ${x0i} ${y0i} Z`;
}

export function renderOrbitalMapSvg(
  doc: Document,
  snapshot: OrbitalMapSnapshot,
): SVGSVGElement {
  const size = 560;
  const cx = size / 2;
  const cy = size / 2;
  const rRingOuter = 236;
  const rRingInner = 204;
  const rRingMid = 220;
  const rShadowRing = 88;
  const rStar = snapshot.preset.starInside ? 26 : 14;

  const svg = svgEl(doc, 'svg', {
    viewBox: `0 0 ${size} ${size}`,
    class: 'orbital-svg',
    role: 'img',
    'aria-label': `Top-down 360 degree orbital diagram of ${snapshot.preset.label}`,
  });

  svg.appendChild(
    svgEl(doc, 'title', {}, `${snapshot.preset.label} 360 degree orbital map & chord trajectory`),
  );

  // Outer degree ticks.
  for (let deg = 0; deg < 360; deg += 45) {
    const rad = deg * DEG_TO_RAD - PI * 0.5;
    const tx = cx + (rRingOuter + 18) * dcos(rad);
    const ty = cy + (rRingOuter + 18) * dsin(rad) + 4;
    svg.appendChild(
      svgEl(
        doc,
        'text',
        {
          x: tx,
          y: ty,
          fill: '#94a8c4',
          'font-size': 11,
          'text-anchor': 'middle',
        },
        `${deg}°`,
      ),
    );
  }

  // Day/dusk/umbra illuminated ring sectors computed via @arcward/light.
  for (const sector of snapshot.sectors) {
    const a0 = sector.phiStartRad - PI * 0.5;
    const a1 = sector.phiEndRad - PI * 0.5;
    const lit = clamp(sector.sunVisible, 0, 1);
    const fill =
      lit > 0.72
        ? 'rgba(56, 189, 248, 0.58)'
        : lit > 0.15
          ? 'rgba(245, 158, 11, 0.45)'
          : 'rgba(15, 23, 42, 0.92)';
    svg.appendChild(
      svgEl(doc, 'path', {
        d: arcSectorPath(cx, cy, rRingInner, rRingOuter, a0, a1),
        fill,
        stroke: '#1e293b',
        'stroke-width': 0.8,
      }),
    );
  }

  // Shadow-Square ring (or orbital/artificial reference ring).
  svg.appendChild(
    svgEl(doc, 'circle', {
      cx,
      cy,
      r: rShadowRing,
      fill: 'none',
      stroke: '#334155',
      'stroke-width': 1,
      'stroke-dasharray': '3 4',
    }),
  );

  if (snapshot.preset.spec.light.kind === 'squares') {
    const plates = snapshot.preset.spec.light.plates;
    const count = plates.count;
    const halfLen = 0.5 * plates.angularLength;
    const phaseOffset = snapshot.dayPhase * (TWO_PI / count);
    for (let i = 0; i < count; i++) {
      const centerAngle = (i / count) * TWO_PI + phaseOffset - PI * 0.5;
      svg.appendChild(
        svgEl(doc, 'path', {
          d: arcSectorPath(
            cx,
            cy,
            rShadowRing - 5,
            rShadowRing + 5,
            centerAngle - halfLen,
            centerAngle + halfLen,
          ),
          fill: '#cbd5e1',
          opacity: 0.88,
        }),
      );
    }
  }

  // Central Star / Orbital Emitter.
  svg.appendChild(
    svgEl(doc, 'circle', {
      cx,
      cy,
      r: rStar,
      fill: snapshot.preset.starInside ? '#fbbf24' : '#38bdf8',
      stroke: '#fef3c7',
      'stroke-width': 2,
    }),
  );

  // Surface Rim Arc highlight between origin and destination (shortest arc).
  const origRad = snapshot.originDeg * DEG_TO_RAD - PI * 0.5;
  const destRad = snapshot.destDeg * DEG_TO_RAD - PI * 0.5;
  const ox = cx + rRingMid * dcos(origRad);
  const oy = cy + rRingMid * dsin(origRad);
  const dx = cx + rRingMid * dcos(destRad);
  const dy = cy + rRingMid * dsin(destRad);

  if (snapshot.deltaDeg > 0.5) {
    // Determine sweep flag for shortest arc from origin -> dest.
    const cwDelta = floorMod(snapshot.destDeg - snapshot.originDeg, 360);
    const sweep = cwDelta <= 180 ? 1 : 0;
    const rimArcPath = `M ${ox} ${oy} A ${rRingMid} ${rRingMid} 0 0 ${sweep} ${dx} ${dy}`;
    svg.appendChild(
      svgEl(doc, 'path', {
        d: rimArcPath,
        fill: 'none',
        stroke: '#60a5fa',
        'stroke-width': 4,
        'stroke-linecap': 'round',
      }),
    );

    // Vacuum Ballistic Chord straight line through interior ring space.
    svg.appendChild(
      svgEl(doc, 'line', {
        x1: ox,
        y1: oy,
        x2: dx,
        y2: dy,
        stroke: snapshot.grazesCentralStar ? '#fb7185' : '#f59e0b',
        'stroke-width': 3,
        'stroke-dasharray': '7 4',
      }),
    );
  }

  // Landmarks: Builder Transit stations & Spill Mountains.
  for (const lm of RING_LANDMARKS) {
    const a = lm.angleDeg * DEG_TO_RAD - PI * 0.5;
    const lx = cx + rRingMid * dcos(a);
    const ly = cy + rRingMid * dsin(a);
    if (lm.kind === 'spill') {
      svg.appendChild(
        svgEl(doc, 'polygon', {
          points: `${lx},${ly - 5} ${lx + 5},${ly + 4} ${lx - 5},${ly + 4}`,
          fill: '#34d399',
          stroke: '#05080f',
          'stroke-width': 1,
        }),
      );
    } else {
      svg.appendChild(
        svgEl(doc, 'rect', {
          x: lx - 4,
          y: ly - 4,
          width: 8,
          height: 8,
          rx: 2,
          fill: '#e2e8f0',
          stroke: '#05080f',
          'stroke-width': 1,
        }),
      );
    }
  }

  // Origin & Destination markers.
  svg.appendChild(
    svgEl(doc, 'circle', {
      cx: ox,
      cy: oy,
      r: 8,
      fill: '#34d399',
      stroke: '#05080f',
      'stroke-width': 2,
    }),
  );
  svg.appendChild(
    svgEl(doc, 'circle', {
      cx: dx,
      cy: dy,
      r: 8,
      fill: '#f59e0b',
      stroke: '#05080f',
      'stroke-width': 2,
    }),
  );

  return svg;
}

export function renderGravityCurveSvg(
  doc: Document,
  snapshot: OrbitalMapSnapshot,
): SVGSVGElement {
  const width = 440;
  const height = 270;
  const padL = 44;
  const padR = 16;
  const padT = 26;
  const padB = 38;
  const plotW = width - padL - padR;
  const plotH = height - padT - padB;
  const maxG = 2.0;

  const svg = svgEl(doc, 'svg', {
    viewBox: `0 0 ${width} ${height}`,
    class: 'gravity-svg',
    role: 'img',
    'aria-label': 'Effective gravity profile across Surface Rim, Flycycle, and Vacuum Ballistic Chord transit',
  });

  svg.appendChild(
    svgEl(doc, 'title', {}, 'Effective gravity (g) across transit progress'),
  );

  const mapX = (p: number): number => padL + clamp(p, 0, 1) * plotW;
  const mapY = (g: number): number => padT + plotH - clamp(g / maxG, 0, 1) * plotH;

  for (const gTick of [0, 0.5, 1.0, 1.5, 2.0]) {
    const y = mapY(gTick);
    svg.appendChild(
      svgEl(doc, 'line', {
        x1: padL,
        y1: y,
        x2: width - padR,
        y2: y,
        stroke: '#1e293b',
        'stroke-width': 1,
        'stroke-dasharray': gTick === 1 ? '' : '3 3',
      }),
    );
    svg.appendChild(
      svgEl(
        doc,
        'text',
        {
          x: padL - 6,
          y: y + 4,
          fill: '#94a8c4',
          'font-size': 10,
          'text-anchor': 'end',
        },
        `${formatFixed(gTick, 1)}g`,
      ),
    );
  }

  let surfPath = '';
  let flyPath = '';
  let chordPath = '';
  for (let i = 0; i < snapshot.gravityCurve.length; i++) {
    const pt = snapshot.gravityCurve[i];
    const x = mapX(pt.progress);
    const cmd = i === 0 ? 'M' : ' L';
    surfPath += `${cmd} ${x} ${mapY(pt.surfaceG)}`;
    flyPath += `${cmd} ${x} ${mapY(pt.flycycleG)}`;
    chordPath += `${cmd} ${x} ${mapY(pt.chordG)}`;
  }

  svg.appendChild(
    svgEl(doc, 'path', {
      d: surfPath,
      fill: 'none',
      stroke: '#60a5fa',
      'stroke-width': 2.2,
    }),
  );
  svg.appendChild(
    svgEl(doc, 'path', {
      d: flyPath,
      fill: 'none',
      stroke: '#34d399',
      'stroke-width': 2,
      'stroke-dasharray': '5 3',
    }),
  );
  svg.appendChild(
    svgEl(doc, 'path', {
      d: chordPath,
      fill: 'none',
      stroke: '#f59e0b',
      'stroke-width': 2.4,
    }),
  );

  svg.appendChild(
    svgEl(
      doc,
      'text',
      { x: padL, y: height - 10, fill: '#94a8c4', 'font-size': 10, 'text-anchor': 'start' },
      '0% Launch',
    ),
  );
  svg.appendChild(
    svgEl(
      doc,
      'text',
      {
        x: padL + plotW * 0.5,
        y: height - 10,
        fill: '#94a8c4',
        'font-size': 10,
        'text-anchor': 'middle',
      },
      '50% Chord Apex (0g Coast)',
    ),
  );
  svg.appendChild(
    svgEl(
      doc,
      'text',
      {
        x: width - padR,
        y: height - 10,
        fill: '#94a8c4',
        'font-size': 10,
        'text-anchor': 'end',
      },
      '100% Capture',
    ),
  );

  return svg;
}

export interface OrbitalMapController {
  readonly getSnapshot: () => OrbitalMapSnapshot;
  readonly setPreset: (id: PresetId) => void;
  readonly setOriginDeg: (deg: number) => void;
  readonly setDestDeg: (deg: number) => void;
  readonly setDayPhase: (phase: number) => void;
  readonly dispose: () => void;
}

export function mountRingworldOrbitalMap(
  root: HTMLElement,
  win?: Window,
): OrbitalMapController {
  const doc = root.ownerDocument;
  const hostWin = win ?? doc.defaultView ?? undefined;

  let currentPresetId: PresetId = 'great';
  let currentOriginDeg = 18;
  let currentDestDeg = 112;
  let currentPhase = 0.75;
  let snapshot = computeOrbitalSnapshot(
    ORBITAL_PRESETS[currentPresetId],
    currentOriginDeg,
    currentDestDeg,
    currentPhase,
  );
  let abortController: AbortController | null = null;

  const header = htmlEl(doc, 'header', 'panel');
  header.append(
    htmlEl(doc, 'h1', undefined, '360° Ringworld Orbital Map & Ballistic-Chord Transit Planner'),
    htmlEl(
      doc,
      'p',
      undefined,
      'Rotating Shadow-Square sector illumination (@arcward/light) paired with Surface Rim, Flycycle (90 m/s), and Vacuum Ballistic Chord transit mechanics (Rule 7 physics).',
    ),
  );

  const controlsPanel = htmlEl(doc, 'section', 'panel controls-grid');

  // Preset buttons.
  const presetGroup = htmlEl(doc, 'div', 'control-group');
  presetGroup.appendChild(htmlEl(doc, 'span', 'control-label', 'Ring Scale Preset'));
  const presetRow = htmlEl(doc, 'div', 'button-row');
  const presetButtons = new Map<PresetId, HTMLButtonElement>();
  for (const id of ['great', 'small', 'bishop'] as const) {
    const btn = htmlEl(doc, 'button', undefined, ORBITAL_PRESETS[id].label);
    btn.type = 'button';
    btn.dataset.preset = id;
    presetButtons.set(id, btn);
    presetRow.appendChild(btn);
  }
  presetGroup.appendChild(presetRow);

  // Origin & Destination angle sliders.
  const routeGroup = htmlEl(doc, 'div', 'control-group');
  routeGroup.appendChild(htmlEl(doc, 'span', 'control-label', 'Origin & Destination Ring Angles'));
  const originSlider = htmlEl(doc, 'input');
  originSlider.type = 'range';
  originSlider.min = '0';
  originSlider.max = '355';
  originSlider.step = '1';
  originSlider.setAttribute('aria-label', 'Origin ring angle degrees');

  const destSlider = htmlEl(doc, 'input');
  destSlider.type = 'range';
  destSlider.min = '0';
  destSlider.max = '355';
  destSlider.step = '1';
  destSlider.setAttribute('aria-label', 'Destination ring angle degrees');

  const angleReadout = htmlEl(doc, 'div', 'value-readout');
  const chordPresetRow = htmlEl(doc, 'div', 'button-row');
  const chordButtons = new Map<string, { readonly deltaDeg: number; readonly el: HTMLButtonElement }>();
  for (const cp of CHORD_PRESETS) {
    const btn = htmlEl(doc, 'button', undefined, cp.label);
    btn.type = 'button';
    btn.dataset.chordPreset = cp.id;
    chordButtons.set(cp.id, { deltaDeg: cp.deltaDeg, el: btn });
    chordPresetRow.appendChild(btn);
  }
  routeGroup.append(originSlider, destSlider, angleReadout, chordPresetRow);

  // Shadow-square rotation phase slider.
  const phaseGroup = htmlEl(doc, 'div', 'control-group');
  phaseGroup.appendChild(htmlEl(doc, 'span', 'control-label', 'Shadow-Square / Day Phase'));
  const phaseSlider = htmlEl(doc, 'input');
  phaseSlider.type = 'range';
  phaseSlider.min = '0';
  phaseSlider.max = '1';
  phaseSlider.step = '0.01';
  phaseSlider.setAttribute('aria-label', 'Orbital lighting day phase');
  const phaseReadout = htmlEl(doc, 'div', 'value-readout');
  phaseGroup.append(phaseSlider, phaseReadout);

  controlsPanel.append(presetGroup, routeGroup, phaseGroup);

  // Diagrams stage.
  const diagramsPanel = htmlEl(doc, 'section', 'panel diagrams-grid');

  const mapBox = htmlEl(doc, 'div', 'svg-box');
  const mapSvgHost = htmlEl(doc, 'div');
  const mapLegend = htmlEl(doc, 'div', 'legend-row');
  for (const [color, text] of [
    ['#38bdf8', 'Sunlit Ring'],
    ['#f59e0b', 'Terminator / Ballistic Chord'],
    ['#60a5fa', 'Surface Rim Arc'],
    ['#34d399', 'Spill Mtns / Origin'],
  ] as const) {
    const item = htmlEl(doc, 'span', 'legend-item');
    const swatch = htmlEl(doc, 'span', 'legend-swatch');
    swatch.style.backgroundColor = color;
    item.append(swatch, doc.createTextNode(text));
    mapLegend.appendChild(item);
  }
  mapBox.append(mapSvgHost, mapLegend);

  const gravBox = htmlEl(doc, 'div', 'svg-box');
  const gravSvgHost = htmlEl(doc, 'div');
  const gravCaption = htmlEl(
    doc,
    'div',
    'value-readout',
    'Solid blue: Surface Rim | Dashed green: Flycycle | Amber: Vacuum Chord 0g coast',
  );
  gravBox.append(gravSvgHost, gravCaption);

  diagramsPanel.append(mapBox, gravBox);

  // Route comparison cards.
  const routesGrid = htmlEl(doc, 'section', 'routes-grid');
  const makeCard = (titleText: string) => {
    const card = htmlEl(doc, 'div', 'route-card');
    const label = htmlEl(doc, 'span', 'label', titleText);
    const val = htmlEl(doc, 'span', 'val');
    const sub = htmlEl(doc, 'span', 'sub');
    card.append(label, val, sub);
    return { card, val, sub };
  };
  const cardSurface = makeCard('Surface Rim Route (r * dPhi)');
  const cardFly = makeCard('Flycycle High-Speed Arc (90 m/s)');
  const cardChord = makeCard('Vacuum Ballistic Chord (2*r*sin)');
  const cardRingSpin = makeCard('Ring Spin & Star Clearance');
  routesGrid.append(cardSurface.card, cardFly.card, cardChord.card, cardRingSpin.card);

  // Discrete polite status line.
  const statusLine = htmlEl(doc, 'p', 'status-line');
  statusLine.setAttribute('role', 'status');
  statusLine.setAttribute('aria-live', 'polite');

  root.replaceChildren(header, controlsPanel, diagramsPanel, routesGrid, statusLine);

  const render = (announce: boolean): void => {
    snapshot = computeOrbitalSnapshot(
      ORBITAL_PRESETS[currentPresetId],
      currentOriginDeg,
      currentDestDeg,
      currentPhase,
    );

    for (const [id, btn] of presetButtons) {
      btn.setAttribute('aria-pressed', id === currentPresetId ? 'true' : 'false');
    }
    for (const [, cp] of chordButtons) {
      cp.el.setAttribute(
        'aria-pressed',
        absVal(cp.deltaDeg - snapshot.deltaDeg) < 1 ? 'true' : 'false',
      );
    }

    originSlider.value = String(roundInt(snapshot.originDeg));
    destSlider.value = String(roundInt(snapshot.destDeg));
    angleReadout.textContent = `Origin ${roundInt(snapshot.originDeg)}° -> Dest ${roundInt(snapshot.destDeg)}° | Shortest delta ${formatFixed(snapshot.deltaDeg, 1)}°`;

    phaseSlider.value = formatFixed(snapshot.dayPhase, 2);
    phaseReadout.textContent = `Phase ${formatFixed(snapshot.dayPhase, 2)} | Day ${formatDuration(snapshot.dayLengthSeconds)} | Dusk ${formatDuration(snapshot.duskDurationSeconds)}`;

    mapSvgHost.replaceChildren(renderOrbitalMapSvg(doc, snapshot));
    gravSvgHost.replaceChildren(renderGravityCurveSvg(doc, snapshot));

    const [surface, flycycle, chord] = snapshot.routes;
    cardSurface.val.textContent = `${formatKm(surface.distanceKm)} (${formatDuration(surface.transitSeconds)})`;
    cardSurface.sub.textContent = `Rim-Rail ${roundInt(surface.speedMps)} m/s | Eff-g ${formatFixed(surface.peakEffectiveG, 4)} g`;

    cardFly.val.textContent = `${formatKm(flycycle.distanceKm)} (${formatDuration(flycycle.transitSeconds)})`;
    cardFly.sub.textContent = `Airspeed ${roundInt(flycycle.speedMps)} m/s | Eff-g ${formatFixed(flycycle.peakEffectiveG, 4)} g`;

    cardChord.val.textContent = `${formatKm(chord.distanceKm)} (${formatDuration(chord.transitSeconds)})`;
    cardChord.sub.textContent = `Apex drop ${formatKm(chord.apexDropKm)} | 0 g coast / ${formatFixed(chord.peakEffectiveG, 2)} g cap`;

    cardRingSpin.val.textContent = `v = ${formatFixed(snapshot.spinSpeedMps / 1000, 2)} km/s`;
    cardRingSpin.sub.textContent = snapshot.grazesCentralStar
      ? `STAR GRAZE ALERT: ${formatKm(snapshot.closestStarDistKm)} <= ${formatKm(snapshot.preset.starRadiusKm)}`
      : `T = ${formatDuration(snapshot.rotationPeriodS)} | Min center dist ${formatKm(snapshot.closestStarDistKm)}`;

    if (announce) {
      statusLine.textContent = `${snapshot.preset.label}, ${formatFixed(snapshot.deltaDeg, 1)}° separation: Rim arc ${formatKm(surface.distanceKm)}, Ballistic chord ${formatKm(chord.distanceKm)} (${formatDuration(chord.transitSeconds)}), apex drop ${formatKm(chord.apexDropKm)}.`;
    }
  };

  const bindListeners = (): void => {
    if (abortController) return;
    abortController = new AbortController();
    const signal = abortController.signal;

    for (const [id, btn] of presetButtons) {
      btn.addEventListener(
        'click',
        () => {
          currentPresetId = id;
          render(true);
        },
        { signal },
      );
    }

    for (const [, cp] of chordButtons) {
      cp.el.addEventListener(
        'click',
        () => {
          currentDestDeg = floorMod(currentOriginDeg + cp.deltaDeg, 360);
          render(true);
        },
        { signal },
      );
    }

    originSlider.addEventListener(
      'input',
      () => {
        const val = Number.parseFloat(originSlider.value);
        if (Number.isFinite(val)) {
          currentOriginDeg = floorMod(val, 360);
          render(true);
        }
      },
      { signal },
    );

    destSlider.addEventListener(
      'input',
      () => {
        const val = Number.parseFloat(destSlider.value);
        if (Number.isFinite(val)) {
          currentDestDeg = floorMod(val, 360);
          render(true);
        }
      },
      { signal },
    );

    phaseSlider.addEventListener(
      'input',
      () => {
        const val = Number.parseFloat(phaseSlider.value);
        if (Number.isFinite(val)) {
          currentPhase = floorMod(val, 1);
          render(true);
        }
      },
      { signal },
    );
  };

  const unbindListeners = (): void => {
    if (!abortController) return;
    abortController.abort();
    abortController = null;
  };

  const lifecycleAbort = new AbortController();
  if (hostWin) {
    hostWin.addEventListener(
      'pagehide',
      () => {
        unbindListeners();
      },
      { signal: lifecycleAbort.signal },
    );
    hostWin.addEventListener(
      'pageshow',
      () => {
        bindListeners();
      },
      { signal: lifecycleAbort.signal },
    );
  }

  bindListeners();
  render(true);

  return {
    getSnapshot: () => snapshot,
    setPreset: (id: PresetId) => {
      currentPresetId = id;
      render(true);
    },
    setOriginDeg: (deg: number) => {
      currentOriginDeg = floorMod(deg, 360);
      render(true);
    },
    setDestDeg: (deg: number) => {
      currentDestDeg = floorMod(deg, 360);
      render(true);
    },
    setDayPhase: (phase: number) => {
      currentPhase = floorMod(phase, 1);
      render(true);
    },
    dispose: () => {
      unbindListeners();
      lifecycleAbort.abort();
    },
  };
}

if (typeof document !== 'undefined' && typeof window !== 'undefined') {
  const root = document.getElementById('app');
  if (root) {
    mountRingworldOrbitalMap(root, window);
  }
}
