import type { LightSample, RingSpec } from '../../packages/core/src/index.ts';
import { clamp, dcos, dexp, dsin, dsqrt, lerp, smoothstep } from '../../packages/detmath/src/index.ts';
import {
  createLightSample,
  dayLengthS,
  duskDurationS,
  lightAtInto,
  timeForDayFraction,
} from '../../packages/light/src/index.ts';

export type PresetId = 'great' | 'small' | 'bishop';

export type BiomeId =
  | 'arch-sea'
  | 'terminator-cloud-forest'
  | 'thermal-steppe'
  | 'rain-shadow-scrub'
  | 'spill-alpine'
  | 'rimwall-ice';

export interface RingAtlasPreset {
  readonly id: PresetId;
  readonly label: string;
  readonly lightingSummary: string;
  readonly spec: RingSpec;
  readonly maxSpillPeakKm: number;
  readonly seaLevelPressureHpa: number;
  readonly gliderSinkThresholdMps: number;
}

export interface TransectSample {
  readonly uNorm: number;
  readonly offsetKm: number;
  readonly elevationKm: number;
  readonly sunVisible: number;
  readonly skyLight: number;
  readonly zenithCos: number;
  readonly coolingRate: number;
  readonly insolationWm2: number;
  readonly moistureNorm: number;
  readonly precipitationMmHr: number;
  readonly tempC: number;
  readonly windMps: number;
  readonly updraftMps: number;
  readonly soaringCorridor: boolean;
  readonly biomeId: BiomeId;
  readonly biomeLabel: string;
  readonly biomeColor: string;
}

export interface AtlasSnapshot {
  readonly preset: RingAtlasPreset;
  readonly dayPhase: number;
  readonly selectedUNorm: number;
  readonly dayLengthSeconds: number;
  readonly duskDurationSeconds: number;
  readonly samples: readonly TransectSample[];
  readonly selected: TransectSample;
  readonly peakWindMps: number;
  readonly peakUpdraftMps: number;
  readonly peakPrecipitationMmHr: number;
  readonly soaringSpanKm: number;
  readonly soaringCoverageFraction: number;
}

const SVG_NS = 'http://www.w3.org/2000/svg';
const SOLAR_CONSTANT_WM2 = 1361;
const PHASE_PROBE_STEP = 0.015;
const DEFAULT_DAY_PHASE = 0.75;
const DEFAULT_U_NORM = -0.34;
const DEFAULT_SAMPLE_COUNT = 65;

const BIOME_STYLES: Record<BiomeId, { readonly label: string; readonly color: string }> = {
  'arch-sea': { label: 'Equatorial Arch Sea', color: '#1d4ed8' },
  'terminator-cloud-forest': { label: 'Terminator Cloud Forest', color: '#059669' },
  'thermal-steppe': { label: 'Thermal & Prairie Steppe', color: '#65a30d' },
  'rain-shadow-scrub': { label: 'Spill Rain-Shadow Scrub', color: '#b45309' },
  'spill-alpine': { label: 'Spill-Mountain Alpine', color: '#64748b' },
  'rimwall-ice': { label: 'Rimwall Glaciated Cliff', color: '#7dd3fc' },
};

export const RING_PRESETS: Record<PresetId, RingAtlasPreset> = {
  great: {
    id: 'great',
    label: 'Great Ring (Shadow Squares)',
    lightingSummary: 'Inner ring of 20 shadow squares casting crisp umbra terminators',
    maxSpillPeakKm: 42,
    seaLevelPressureHpa: 1018,
    gliderSinkThresholdMps: 2.2,
    spec: {
      gen: 'atlas-demo-1',
      name: 'Great Ring',
      seed: 101n,
      ringClass: 'great',
      radiusM: 1.53e11,
      widthM: 1.6e9,
      circumferenceM: 961_327_351_200,
      gravityG: 1,
      spinMps: 1_225_000,
      rotationS: 784_757,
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
      atmosphere: { density: 1.0, tintRGB: [0.13, 0.37, 1], haze: 0.24 },
      condition: 'pristine',
      rimWallHeightM: 1_600_000,
    },
  },
  small: {
    id: 'small',
    label: 'Small Ring (Orbital Tilt)',
    lightingSummary: 'Tilted orbital ring with rapid dusk sweep across curved horizon',
    maxSpillPeakKm: 18,
    seaLevelPressureHpa: 985,
    gliderSinkThresholdMps: 2.2,
    spec: {
      gen: 'atlas-demo-1',
      name: 'Small Ring',
      seed: 202n,
      ringClass: 'small',
      radiusM: 5.0e6,
      widthM: 3.2e5,
      circumferenceM: 31_415_926.5,
      gravityG: 1,
      spinMps: 7_004,
      rotationS: 4_485,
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
    label: 'Bishop Ring (Track-Sun)',
    lightingSummary: 'Track-sun artificial illuminator feeding steep wide-rim updrafts',
    maxSpillPeakKm: 12,
    seaLevelPressureHpa: 920,
    gliderSinkThresholdMps: 2.2,
    spec: {
      gen: 'atlas-demo-1',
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

export const PHASE_STOPS: readonly {
  readonly id: string;
  readonly label: string;
  readonly phase: number;
}[] = [
  { id: 'umbra', label: 'Deep Umbra (0.00)', phase: 0.0 },
  { id: 'dawn', label: 'Dawn Terminator (0.25)', phase: 0.25 },
  { id: 'noon', label: 'Solar Noon (0.50)', phase: 0.5 },
  { id: 'dusk', label: 'Dusk Terminator (0.75)', phase: 0.75 },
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

function wrapPhase(p: number): number {
  if (!Number.isFinite(p)) return 0;
  let v = p % 1;
  if (v < 0) v += 1;
  return v;
}

function gauss(x: number, center: number, sigma: number): number {
  const z = (x - center) / sigma;
  return dexp(-0.5 * z * z);
}

function formatFixed(value: number, digits: number): string {
  return Number.isFinite(value) ? value.toFixed(digits) : '0';
}

function formatDuration(seconds: number): string {
  if (!Number.isFinite(seconds) || seconds <= 0) return '0 s';
  if (seconds < 120) return `${formatFixed(seconds, 1)} s`;
  if (seconds < 7200) return `${formatFixed(seconds / 60, 1)} min`;
  return `${formatFixed(seconds / 3600, 2)} h`;
}

function elevationProfileKm(preset: RingAtlasPreset, uNorm: number): number {
  const absU = absVal(uNorm);
  const rimStart = 0.91;
  const rimHeightKm = preset.spec.rimWallHeightM / 1000;
  const rimBlend = smoothstep(rimStart, 0.995, absU);
  const rimLiftKm = rimHeightKm * rimBlend * rimBlend;

  // Twin Spill-Mountain ranges rise asymmetrically around |uNorm| ~ 0.60 and catch cross-ring moist flow.
  const spillNorth = preset.maxSpillPeakKm * gauss(uNorm, -0.62, 0.085);
  const spillSouth = preset.maxSpillPeakKm * 0.88 * gauss(uNorm, 0.6, 0.09);

  // Equatorial trough dips below 0 km to hold the Arch Sea basin.
  const archBasin = -2.4 * gauss(uNorm, 0.0, 0.14);
  const midPlain = 2.8 + 1.4 * dsin(uNorm * 7.2) + 0.9 * dcos(uNorm * 13.5);
  const innerFloor = maxVal(0, midPlain + archBasin + spillNorth + spillSouth);

  return rimBlend > 0.01 ? maxVal(innerFloor, rimLiftKm) : innerFloor;
}

export function classifyBiome(
  elevationKm: number,
  moistureNorm: number,
  tempC: number,
  uNorm: number,
  rimHeightKm: number,
): BiomeId {
  if (absVal(uNorm) >= 0.91 || elevationKm > maxVal(48, rimHeightKm * 0.12)) {
    return 'rimwall-ice';
  }
  if (absVal(uNorm) < 0.13 && elevationKm < 1.35) {
    return 'arch-sea';
  }
  if (elevationKm >= 9.5 || tempC < -4) {
    return 'spill-alpine';
  }
  if (moistureNorm >= 0.58) {
    return 'terminator-cloud-forest';
  }
  if (moistureNorm <= 0.34) {
    return 'rain-shadow-scrub';
  }
  return 'thermal-steppe';
}

export function computeTransectSample(
  preset: RingAtlasPreset,
  dayPhase: number,
  uNorm: number,
  nowSample?: LightSample,
  prevSample?: LightSample,
  nextSample?: LightSample,
): TransectSample {
  const clampedU = clamp(uNorm, -1, 1);
  const phase = wrapPhase(dayPhase);
  const spec = preset.spec;
  const uMeters = clampedU * 0.5 * spec.widthM;

  const sampleNow = nowSample ?? createLightSample();
  const samplePrev = prevSample ?? createLightSample();
  const sampleNext = nextSample ?? createLightSample();

  const tNow = timeForDayFraction(spec, 0, phase);
  const tPrev = timeForDayFraction(spec, 0, wrapPhase(phase - PHASE_PROBE_STEP));
  const tNext = timeForDayFraction(spec, 0, wrapPhase(phase + PHASE_PROBE_STEP));

  lightAtInto(spec, 0, uMeters, tNow, sampleNow);
  lightAtInto(spec, 0, uMeters, tPrev, samplePrev);
  lightAtInto(spec, 0, uMeters, tNext, sampleNext);

  const zenithCos = clamp(sampleNow.sunDirLocal[2], 0.05, 1);
  const elevationKm = elevationProfileKm(preset, clampedU);
  const offsetKm = uMeters / 1000;

  // Positive coolingRate means local insolation is actively dropping into dusk umbra.
  const dayHours = maxVal(1, dayLengthS(spec) / 3600);
  const sunDrop = samplePrev.sunVisible - sampleNext.sunVisible;
  const coolingRate = clamp((sunDrop / (2 * PHASE_PROBE_STEP * dayHours)) * 24, -4, 4);

  // Atmospheric transmission drops gently near dense Rimwall air columns.
  const airmass = 1 / maxVal(0.25, zenithCos);
  const transmittance = dexp(-0.14 * spec.atmosphere.density * (airmass - 1));
  const insolationWm2 =
    SOLAR_CONSTANT_WM2 *
    spec.star.luminositySun *
    sampleNow.sunVisible *
    zenithCos *
    transmittance;

  // Cross-ring breeze blows poleward from the warm Equatorial Arch Sea toward cool Spill Mountains.
  // Spill ridges intercept moisture on their equatorward windward flanks, drying the outer leeward side.
  const absU = absVal(clampedU);
  const seaVapor = spec.oceanFraction * (0.65 + 0.55 * gauss(absU, 0.16, 0.28));
  const windwardIntercept = 0.42 * (gauss(absU, 0.5, 0.1) + gauss(absU, 0.62, 0.08));
  const leeShadowLoss = 0.48 * smoothstep(0.62, 0.88, absU);
  const terminatorCondensation = 0.22 * clamp(absVal(coolingRate) / 2.2, 0, 1);
  const moistureNorm = clamp(
    0.26 + seaVapor + windwardIntercept + terminatorCondensation - leeShadowLoss,
    0.05,
    1,
  );

  // Temperature follows radiative heating + ocean thermal inertia - altitude lapse.
  const radiativeWarmth = 29 * dsqrt(clamp(insolationWm2 / SOLAR_CONSTANT_WM2, 0, 1.25));
  const twilightWarmth = 11 * sampleNow.skyLight;
  const oceanBuffer = 5 * spec.oceanFraction * gauss(absU, 0, 0.32);
  const lapseDrop = minVal(elevationKm, 65) * 2.1;
  const rimFrost = 14 * smoothstep(0.9, 0.99, absU);
  const tempC = clamp(-14 + radiativeWarmth + twilightWarmth + oceanBuffer - lapseDrop - rimFrost, -65, 44);

  // Orographic condensation + terminator cooling surges drive rainfall along Spill windward corridors.
  const orographicSlopeLift =
    clamp((elevationKm > 3 && absU < 0.72 ? elevationKm / preset.maxSpillPeakKm : 0) * 0.85, 0, 1);
  const frontBoost = 0.55 + 0.9 * clamp(absVal(coolingRate) / 2.0, 0, 1);
  const precipitationMmHr =
    clamp((moistureNorm - 0.34) * (0.45 + orographicSlopeLift) * frontBoost * 28, 0, 38);

  // Baroclinic pressure differential across dusk/dawn terminators + katabatic Rimwall drainage.
  const terminatorShear = 18 * clamp(absVal(coolingRate) / 1.6, 0, 1.5);
  const ridgeVenturi = 8 * (gauss(absU, 0.6, 0.09) + gauss(absU, 0.9, 0.06));
  const convectiveGust = 5 * sampleNow.sunVisible * (1 - absU * 0.4);
  const windMps = clamp(3.5 + terminatorShear + ridgeVenturi + convectiveGust, 2, 48);

  // Kzinti soaring thermals combine solar surface heating, ridge deflection, and terminator convergence.
  const solarBouyancy =
    3.6 * clamp(insolationWm2 / (SOLAR_CONSTANT_WM2 * 0.85), 0, 1.15) * smoothstep(0.1, 0.32, absU);
  const orographicLift = 2.4 * windMps * 0.065 * gauss(absU, 0.56, 0.14);
  const terminatorConvergence = 1.95 * clamp(absVal(coolingRate) / 1.8, 0, 1.2);
  const seaSuppression = 1.8 * gauss(absU, 0, 0.12);
  const rimWallChill = 2.6 * smoothstep(0.88, 0.98, absU);
  const updraftMps = clamp(
    solarBouyancy + orographicLift + terminatorConvergence - seaSuppression - rimWallChill,
    0,
    9.5,
  );

  const soaringCorridor = updraftMps >= preset.gliderSinkThresholdMps && absU < 0.9;
  const biomeId = classifyBiome(
    elevationKm,
    moistureNorm,
    tempC,
    clampedU,
    spec.rimWallHeightM / 1000,
  );
  const biomeMeta = BIOME_STYLES[biomeId];

  return {
    uNorm: clampedU,
    offsetKm,
    elevationKm,
    sunVisible: sampleNow.sunVisible,
    skyLight: sampleNow.skyLight,
    zenithCos,
    coolingRate,
    insolationWm2,
    moistureNorm,
    precipitationMmHr,
    tempC,
    windMps,
    updraftMps,
    soaringCorridor,
    biomeId,
    biomeLabel: biomeMeta.label,
    biomeColor: biomeMeta.color,
  };
}

export function sampleAtlasTransect(
  preset: RingAtlasPreset,
  dayPhase = DEFAULT_DAY_PHASE,
  selectedUNorm = DEFAULT_U_NORM,
  sampleCount = DEFAULT_SAMPLE_COUNT,
): AtlasSnapshot {
  const count = sampleCount >= 9 ? sampleCount : DEFAULT_SAMPLE_COUNT;
  const phase = wrapPhase(dayPhase);
  const clampedSelectedU = clamp(selectedUNorm, -1, 1);

  const nowSample = createLightSample();
  const prevSample = createLightSample();
  const nextSample = createLightSample();

  const samples: TransectSample[] = [];
  let peakWindMps = 0;
  let peakUpdraftMps = 0;
  let peakPrecipitationMmHr = 0;
  let corridorSamples = 0;

  for (let i = 0; i < count; i++) {
    const uNorm = lerp(-1, 1, i / (count - 1));
    const s = computeTransectSample(preset, phase, uNorm, nowSample, prevSample, nextSample);
    samples.push(s);
    if (s.windMps > peakWindMps) peakWindMps = s.windMps;
    if (s.updraftMps > peakUpdraftMps) peakUpdraftMps = s.updraftMps;
    if (s.precipitationMmHr > peakPrecipitationMmHr) {
      peakPrecipitationMmHr = s.precipitationMmHr;
    }
    if (s.soaringCorridor) corridorSamples += 1;
  }

  const selected = computeTransectSample(
    preset,
    phase,
    clampedSelectedU,
    nowSample,
    prevSample,
    nextSample,
  );
  const soaringCoverageFraction = corridorSamples / count;
  const soaringSpanKm = (preset.spec.widthM / 1000) * soaringCoverageFraction;

  return {
    preset,
    dayPhase: phase,
    selectedUNorm: clampedSelectedU,
    dayLengthSeconds: dayLengthS(preset.spec),
    duskDurationSeconds: duskDurationS(preset.spec),
    samples,
    selected,
    peakWindMps,
    peakUpdraftMps,
    peakPrecipitationMmHr,
    soaringSpanKm,
    soaringCoverageFraction,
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

export function renderAtlasCrossSectionSvg(
  doc: Document,
  snapshot: AtlasSnapshot,
): SVGSVGElement {
  const width = 960;
  const height = 400;
  const padLeft = 58;
  const padRight = 24;
  const padTop = 32;
  const padBottom = 52;
  const plotW = width - padLeft - padRight;
  const plotH = height - padTop - padBottom;
  const baseLineY = padTop + plotH;

  const svg = svgEl(doc, 'svg', {
    viewBox: `0 0 ${width} ${height}`,
    class: 'atlas-svg',
    role: 'img',
    'aria-label': `${snapshot.preset.label} cross-ring ecology, moisture, and thermal updraft transect`,
  });

  svg.appendChild(
    svgEl(
      doc,
      'title',
      {},
      `${snapshot.preset.label} terminator weather & ecology cross-section`,
    ),
  );

  const mapX = (uNorm: number): number => padLeft + ((uNorm + 1) * 0.5) * plotW;
  // Softly compress ultra-tall Rimwalls (~1600 km) alongside Spill Mountains (~42 km) so both stay legible.
  const rimTopKm = snapshot.preset.spec.rimWallHeightM / 1000;
  const mapElevY = (elevKm: number): number => {
    const compressed = dsqrt(maxVal(0, elevKm));
    const maxCompressed = maxVal(1, dsqrt(rimTopKm));
    return baseLineY - clamp(compressed / maxCompressed, 0, 1) * (plotH * 0.68);
  };
  const mapNormY = (val01: number): number => baseLineY - clamp(val01, 0, 1) * (plotH * 0.92);

  // Subtle horizontal reference grid.
  for (let i = 0; i <= 4; i++) {
    const frac = i / 4;
    const y = baseLineY - frac * (plotH * 0.92);
    svg.appendChild(
      svgEl(doc, 'line', {
        x1: padLeft,
        y1: y,
        x2: width - padRight,
        y2: y,
        stroke: '#1d2b42',
        'stroke-width': 1,
        'stroke-dasharray': i === 0 ? '' : '4 4',
      }),
    );
  }

  // Highlight Kzinti soaring corridors & thermal updraft vertical plumes.
  const samples = snapshot.samples;
  const barStepW = plotW / maxVal(1, samples.length - 1);
  for (let i = 0; i < samples.length; i++) {
    const s = samples[i];
    const x = mapX(s.uNorm);
    if (s.soaringCorridor) {
      svg.appendChild(
        svgEl(doc, 'rect', {
          x: x - barStepW * 0.5,
          y: padTop,
          width: barStepW,
          height: plotH,
          fill: 'rgba(245, 158, 11, 0.11)',
        }),
      );
    }
    const plumeHeight = clamp(s.updraftMps / 8.5, 0, 1) * (plotH * 0.55);
    if (plumeHeight > 2) {
      const groundY = mapElevY(s.elevationKm);
      svg.appendChild(
        svgEl(doc, 'line', {
          x1: x,
          y1: groundY,
          x2: x,
          y2: maxVal(padTop + 6, groundY - plumeHeight),
          stroke: s.soaringCorridor ? '#f59e0b' : '#64748b',
          'stroke-width': s.soaringCorridor ? 2.6 : 1.3,
          'stroke-opacity': s.soaringCorridor ? 0.82 : 0.4,
        }),
      );
    }
  }

  // Ecological zone ribbon just beneath the baseline.
  for (let i = 0; i < samples.length; i++) {
    const s = samples[i];
    const x = mapX(s.uNorm) - barStepW * 0.5;
    svg.appendChild(
      svgEl(doc, 'rect', {
        x,
        y: baseLineY + 4,
        width: barStepW + 0.5,
        height: 8,
        fill: s.biomeColor,
      }),
    );
  }

  // Terrain polygon (Rimwall -> Spill Mountains -> Arch Sea -> Spill Mountains -> Rimwall).
  let terrainPath = `M ${mapX(samples[0].uNorm)} ${baseLineY}`;
  for (let i = 0; i < samples.length; i++) {
    terrainPath += ` L ${mapX(samples[i].uNorm)} ${mapElevY(samples[i].elevationKm)}`;
  }
  terrainPath += ` L ${mapX(samples[samples.length - 1].uNorm)} ${baseLineY} Z`;
  svg.appendChild(
    svgEl(doc, 'path', {
      d: terrainPath,
      fill: 'rgba(52, 211, 153, 0.24)',
      stroke: '#34d399',
      'stroke-width': 2,
    }),
  );

  // Rain-shadow moisture curve.
  let moisturePath = '';
  let lightPath = '';
  for (let i = 0; i < samples.length; i++) {
    const s = samples[i];
    const x = mapX(s.uNorm);
    const yMoist = mapNormY(s.moistureNorm);
    const yLight = mapNormY(s.sunVisible * s.zenithCos);
    moisturePath += `${i === 0 ? 'M' : ' L'} ${x} ${yMoist}`;
    lightPath += `${i === 0 ? 'M' : ' L'} ${x} ${yLight}`;
  }
  svg.appendChild(
    svgEl(doc, 'path', {
      d: moisturePath,
      fill: 'none',
      stroke: '#60a5fa',
      'stroke-width': 2.2,
    }),
  );
  svg.appendChild(
    svgEl(doc, 'path', {
      d: lightPath,
      fill: 'none',
      stroke: '#38bdf8',
      'stroke-width': 2,
      'stroke-dasharray': '6 3',
    }),
  );

  // Interactive cursor at selected Rim-Latitude.
  const selX = mapX(snapshot.selected.uNorm);
  const selTerrainY = mapElevY(snapshot.selected.elevationKm);
  svg.appendChild(
    svgEl(doc, 'line', {
      x1: selX,
      y1: padTop,
      x2: selX,
      y2: baseLineY + 14,
      stroke: '#f8fafc',
      'stroke-width': 1.5,
      'stroke-dasharray': '3 3',
    }),
  );
  svg.appendChild(
    svgEl(doc, 'circle', {
      cx: selX,
      cy: selTerrainY,
      r: 5,
      fill: '#f59e0b',
      stroke: '#070b12',
      'stroke-width': 1.5,
    }),
  );

  // Axis captions.
  const halfWidthKm = roundInt(snapshot.preset.spec.widthM / 2000);
  const xLabels: readonly { readonly u: number; readonly text: string }[] = [
    { u: -1, text: `-${halfWidthKm} km (N Rimwall)` },
    { u: -0.62, text: 'N Spill Mtns' },
    { u: 0, text: '0 km (Arch Sea)' },
    { u: 0.6, text: 'S Spill Mtns' },
    { u: 1, text: `+${halfWidthKm} km (S Rimwall)` },
  ];
  for (const label of xLabels) {
    svg.appendChild(
      svgEl(
        doc,
        'text',
        {
          x: mapX(label.u),
          y: height - 14,
          fill: '#93a6c2',
          'font-size': 11,
          'text-anchor': label.u < -0.8 ? 'start' : label.u > 0.8 ? 'end' : 'middle',
        },
        label.text,
      ),
    );
  }

  svg.appendChild(
    svgEl(
      doc,
      'text',
      {
        x: padLeft - 8,
        y: padTop + 8,
        fill: '#93a6c2',
        'font-size': 11,
        'text-anchor': 'end',
      },
      '100%',
    ),
  );
  svg.appendChild(
    svgEl(
      doc,
      'text',
      {
        x: padLeft - 8,
        y: baseLineY,
        fill: '#93a6c2',
        'font-size': 11,
        'text-anchor': 'end',
      },
      '0%',
    ),
  );

  return svg;
}

export interface AtlasController {
  readonly getSnapshot: () => AtlasSnapshot;
  readonly setPreset: (id: PresetId) => void;
  readonly setDayPhase: (phase: number) => void;
  readonly setLatitude: (uNorm: number) => void;
  readonly dispose: () => void;
}

export function mountEcologyWeatherAtlas(
  root: HTMLElement,
  win?: Window,
): AtlasController {
  const doc = root.ownerDocument;
  const hostWin = win ?? doc.defaultView ?? undefined;

  let currentPresetId: PresetId = 'great';
  let currentPhase = DEFAULT_DAY_PHASE;
  let currentU = DEFAULT_U_NORM;
  let snapshot = sampleAtlasTransect(RING_PRESETS[currentPresetId], currentPhase, currentU);
  let abortController: AbortController | null = null;

  const header = htmlEl(doc, 'header', 'panel');
  const title = htmlEl(
    doc,
    'h1',
    undefined,
    'Ringworld Shadow-Square Terminator Weather & Biome Ecology Atlas',
  );
  const subtitle = htmlEl(
    doc,
    'p',
    undefined,
    'Cross-ring transect (-W/2 to +W/2) driven by @arcward/light and @arcward/detmath: eclipse cooling gradients, Spill-Mountain rain shadows, and Kzinti soaring thermal corridors.',
  );
  header.append(title, subtitle);

  const controlsPanel = htmlEl(doc, 'section', 'panel controls-grid');

  // Preset buttons.
  const presetGroup = htmlEl(doc, 'div', 'control-group');
  presetGroup.appendChild(htmlEl(doc, 'span', 'control-label', 'Ring Scale & Lighting'));
  const presetBtnRow = htmlEl(doc, 'div', 'button-row');
  const presetButtons = new Map<PresetId, HTMLButtonElement>();
  for (const id of ['great', 'small', 'bishop'] as const) {
    const btn = htmlEl(doc, 'button', undefined, RING_PRESETS[id].label);
    btn.type = 'button';
    btn.dataset.preset = id;
    btn.setAttribute('aria-pressed', id === currentPresetId ? 'true' : 'false');
    presetButtons.set(id, btn);
    presetBtnRow.appendChild(btn);
  }
  presetGroup.appendChild(presetBtnRow);

  // Day/Terminator phase controls.
  const phaseGroup = htmlEl(doc, 'div', 'control-group');
  phaseGroup.appendChild(htmlEl(doc, 'span', 'control-label', 'Shadow-Square / Day Phase'));
  const phaseSlider = htmlEl(doc, 'input');
  phaseSlider.type = 'range';
  phaseSlider.min = '0';
  phaseSlider.max = '1';
  phaseSlider.step = '0.01';
  phaseSlider.value = String(currentPhase);
  phaseSlider.setAttribute('aria-label', 'Shadow-Square day fraction phase');
  const phaseValue = htmlEl(doc, 'div', 'value-readout');
  const phaseQuickRow = htmlEl(doc, 'div', 'button-row');
  const phaseButtons = new Map<string, { readonly phase: number; readonly el: HTMLButtonElement }>();
  for (const stop of PHASE_STOPS) {
    const btn = htmlEl(doc, 'button', undefined, stop.label);
    btn.type = 'button';
    btn.dataset.phaseStop = stop.id;
    phaseButtons.set(stop.id, { phase: stop.phase, el: btn });
    phaseQuickRow.appendChild(btn);
  }
  phaseGroup.append(phaseSlider, phaseValue, phaseQuickRow);

  // Rim-latitude slider.
  const latGroup = htmlEl(doc, 'div', 'control-group');
  latGroup.appendChild(htmlEl(doc, 'span', 'control-label', 'Rim-Latitude Inspector (-W/2 .. +W/2)'));
  const latSlider = htmlEl(doc, 'input');
  latSlider.type = 'range';
  latSlider.min = '-1';
  latSlider.max = '1';
  latSlider.step = '0.02';
  latSlider.value = String(currentU);
  latSlider.setAttribute('aria-label', 'Normalized rim latitude cursor');
  const latValue = htmlEl(doc, 'div', 'value-readout');
  latGroup.append(latSlider, latValue);

  controlsPanel.append(presetGroup, phaseGroup, latGroup);

  // Atlas visualization stage.
  const stagePanel = htmlEl(doc, 'section', 'panel atlas-stage');
  const svgContainer = htmlEl(doc, 'div');
  const legendRow = htmlEl(doc, 'div', 'legend-row');
  const legendItems: readonly { readonly color: string; readonly label: string }[] = [
    { color: '#38bdf8', label: 'Solar Insolation (dashed)' },
    { color: '#60a5fa', label: 'Rain-Shadow Moisture' },
    { color: '#34d399', label: 'Spill & Rimwall Elevation' },
    { color: '#f59e0b', label: 'Kzinti Soaring Thermal Plumes' },
  ];
  for (const item of legendItems) {
    const span = htmlEl(doc, 'span', 'legend-item');
    const swatch = htmlEl(doc, 'span', 'legend-swatch');
    swatch.style.backgroundColor = item.color;
    span.append(swatch, doc.createTextNode(item.label));
    legendRow.appendChild(span);
  }
  stagePanel.append(svgContainer, legendRow);

  // Readout metric cards.
  const metricsGrid = htmlEl(doc, 'section', 'metrics-grid');
  const createCard = (labelText: string) => {
    const card = htmlEl(doc, 'div', 'metric-card');
    const label = htmlEl(doc, 'span', 'label', labelText);
    const val = htmlEl(doc, 'span', 'val');
    const sub = htmlEl(doc, 'span', 'sub');
    card.append(label, val, sub);
    return { card, val, sub };
  };
  const cardInsolation = createCard('Local Insolation & Cooling');
  const cardWeather = createCard('Terminator Wind & Precip');
  const cardThermal = createCard('Thermal Updraft & Gliders');
  const cardBiome = createCard('Selected Ecological Biome');
  const cardCycle = createCard('Day & Dusk Geometry');
  metricsGrid.append(
    cardInsolation.card,
    cardWeather.card,
    cardThermal.card,
    cardBiome.card,
    cardCycle.card,
  );

  // Accessible discrete status announcement.
  const statusLine = htmlEl(doc, 'p', 'status-line');
  statusLine.setAttribute('role', 'status');
  statusLine.setAttribute('aria-live', 'polite');

  root.replaceChildren(header, controlsPanel, stagePanel, metricsGrid, statusLine);

  const render = (announce: boolean): void => {
    snapshot = sampleAtlasTransect(RING_PRESETS[currentPresetId], currentPhase, currentU);

    for (const [id, btn] of presetButtons) {
      btn.setAttribute('aria-pressed', id === currentPresetId ? 'true' : 'false');
    }
    for (const [, entry] of phaseButtons) {
      const active = absVal(entry.phase - currentPhase) < 0.015;
      entry.el.setAttribute('aria-pressed', active ? 'true' : 'false');
    }

    phaseSlider.value = formatFixed(currentPhase, 2);
    phaseValue.textContent = `Day phase ${formatFixed(snapshot.dayPhase, 2)} | Sun visible ${formatFixed(snapshot.selected.sunVisible * 100, 1)}%`;

    latSlider.value = formatFixed(currentU, 2);
    latValue.textContent = `uNorm ${formatFixed(snapshot.selected.uNorm, 2)} (${roundInt(snapshot.selected.offsetKm)} km) | Elev ${formatFixed(snapshot.selected.elevationKm, 1)} km`;

    svgContainer.replaceChildren(renderAtlasCrossSectionSvg(doc, snapshot));

    const sel = snapshot.selected;
    cardInsolation.val.textContent = `${roundInt(sel.insolationWm2)} W/m^2`;
    cardInsolation.sub.textContent = `Cooling grad ${formatFixed(sel.coolingRate, 2)} | Sky ${formatFixed(sel.skyLight, 2)}`;

    cardWeather.val.textContent = `${formatFixed(sel.windMps, 1)} m/s`;
    cardWeather.sub.textContent = `Rain ${formatFixed(sel.precipitationMmHr, 1)} mm/h | Temp ${formatFixed(sel.tempC, 1)} C`;

    cardThermal.val.textContent = `${formatFixed(sel.updraftMps, 2)} m/s`;
    cardThermal.sub.textContent = `${sel.soaringCorridor ? 'Soaring corridor open' : 'Sub-threshold'} (${roundInt(snapshot.soaringCoverageFraction * 100)}% span)`;

    cardBiome.val.textContent = sel.biomeLabel;
    cardBiome.sub.textContent = `Moisture ${roundInt(sel.moistureNorm * 100)}% | Peak updraft ${formatFixed(snapshot.peakUpdraftMps, 2)} m/s`;

    cardCycle.val.textContent = `${formatDuration(snapshot.dayLengthSeconds)} day`;
    cardCycle.sub.textContent = `Dusk ${formatDuration(snapshot.duskDurationSeconds)} | Peak wind ${formatFixed(snapshot.peakWindMps, 1)} m/s`;

    if (announce) {
      statusLine.textContent = `${snapshot.preset.label} at phase ${formatFixed(snapshot.dayPhase, 2)} (${roundInt(sel.offsetKm)} km): ${sel.biomeLabel}, ${roundInt(sel.insolationWm2)} W/m^2, wind ${formatFixed(sel.windMps, 1)} m/s, thermal ${formatFixed(sel.updraftMps, 2)} m/s.`;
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

    for (const [, entry] of phaseButtons) {
      entry.el.addEventListener(
        'click',
        () => {
          currentPhase = entry.phase;
          render(true);
        },
        { signal },
      );
    }

    phaseSlider.addEventListener(
      'input',
      () => {
        const parsed = Number.parseFloat(phaseSlider.value);
        if (Number.isFinite(parsed)) {
          currentPhase = wrapPhase(parsed);
          render(true);
        }
      },
      { signal },
    );

    latSlider.addEventListener(
      'input',
      () => {
        const parsed = Number.parseFloat(latSlider.value);
        if (Number.isFinite(parsed)) {
          currentU = clamp(parsed, -1, 1);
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
    setDayPhase: (phase: number) => {
      currentPhase = wrapPhase(phase);
      render(true);
    },
    setLatitude: (uNorm: number) => {
      currentU = clamp(uNorm, -1, 1);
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
    mountEcologyWeatherAtlas(root, window);
  }
}
