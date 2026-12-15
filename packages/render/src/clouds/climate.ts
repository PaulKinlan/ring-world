// Deterministic, bounded sky-valley cloud climate mapping (#6495).
// Translates existing terrain relief, ring geometry, ocean moisture, and periodic `@arcward/light`
// occlusion into bounded CloudLayer + modulation controls for `CloudsPass` with zero default
// visual change unless explicitly opted in.
import {
  floorMod,
  type OverviewData,
  type Quality,
  type RingSpec,
  TILE_BASE_M,
} from '@arcward/core';
import {
  createLightSample,
  frameLightAtInto,
  hasCylinderLightSources,
  timeForDayFraction,
} from '@arcward/light';
import { DEFAULT_TERRAIN_MATERIALS } from '../terrain/materials.ts';
import { syntheticHeightAt, syntheticMaterial } from '../terrain/synthetic.ts';
import { GREAT_RING_PENUMBRA_T, GREAT_RING_UMBRA_T } from './climate-presets.ts';
import {
  type CloudLayer,
  clamp01,
  clampCloudCoverage,
  fitCloudLayerToRadius,
  STAND_IN_LAYER,
  smoothstep,
} from './model.ts';
import { wrapPeriod } from './wgsl-common.ts';

export type CloudClimateMode =
  | 'off'
  | 'auto'
  | 'wet-valley'
  | 'dry-ridge'
  | 'plate-crossing'
  | 'source-cylinder';

type CloudClimateRegime = Exclude<CloudClimateMode, 'off' | 'auto'> | 'balanced';

type CloudsCameraPreset = 'default' | 'valley' | 'ridge' | 'crossing' | 'umbra';

export interface CloudClimateInput {
  readonly ring: RingSpec;
  readonly absSM: number;
  readonly uM: number;
  readonly timeS: number;
  readonly groundHeightM?: number;
  readonly ridgeProminence01?: number;
  readonly valleyBasin01?: number;
  readonly mode?: CloudClimateMode;
  readonly baseLayer?: Readonly<CloudLayer>;
  readonly quality?: Quality;
}

interface CloudClimateState {
  regime: CloudClimateRegime;
  readonly layer: CloudLayer;
  typeModStrength: number;
  skyShadeSync: number;
  sunVisible: number;
  warmth: number;
  isCylinderSource: boolean;
  ridgeBreak01: number;
  wispStretch01: number;
  plateBand01: number;
}

interface TerrainReliefSample {
  readonly groundHeightM: number;
  readonly ridgeProminence01: number;
  readonly valleyBasin01: number;
}

interface CloudsWorkbenchQuery {
  readonly climate: CloudClimateMode;
  readonly cameraPreset: CloudsCameraPreset;
  readonly sM: number;
  readonly uM: number;
  readonly movingWeather: boolean;
}

const VALID_CLIMATE_MODES: ReadonlySet<string> = new Set<CloudClimateMode>([
  'off',
  'auto',
  'wet-valley',
  'dry-ridge',
  'plate-crossing',
  'source-cylinder',
]);

const VALID_CAMERA_PRESETS: ReadonlySet<string> = new Set<CloudsCameraPreset>([
  'default',
  'valley',
  'ridge',
  'crossing',
  'umbra',
]);

const lightScratch = createLightSample();

/** Height sample spacing requested from relief callers: removes sub-9 km terrain octaves. */
const RELIEF_SAMPLE_STEP_M = 3_000;

function finiteOr(v: number | undefined, fallback: number): number {
  return v !== undefined && Number.isFinite(v) ? v : fallback;
}

export function scratchCloudClimateState(): CloudClimateState {
  return {
    regime: 'balanced',
    layer: { ...STAND_IN_LAYER },
    typeModStrength: 1,
    skyShadeSync: 0,
    sunVisible: 1,
    warmth: 0,
    isCylinderSource: false,
    ridgeBreak01: 0,
    wispStretch01: 0,
    plateBand01: 0,
  };
}

/**
 * Computes continuous, seam-safe regional terrain relief around `(absSM, uM)` using caller-supplied
 * tile heights. Metrics come from two 8-probe rings (2.5 km and 6 km) and exclude the local
 * sample, and ask the caller for heights low-passed at `RELIEF_SAMPLE_STEP_M` (synthetic terrain
 * drops octaves shorter than ~3x the step), so the deck responds to regional valleys and ridges
 * rather than bobbing with every hillock under the camera during flight (Metal 3 capture, #6495).
 */
export function sampleTerrainReliefForClimate(
  ring: RingSpec,
  absSM: number,
  uM: number,
  heightAtTile: (ts0: number, localS: number, uM: number, sampleStepM: number) => number,
): TerrainReliefSample {
  const circ =
    Number.isFinite(ring.circumferenceM) && ring.circumferenceM > 0
      ? ring.circumferenceM
      : TILE_BASE_M;
  const evalAt = (sVal: number, uVal: number, stepM = RELIEF_SAMPLE_STEP_M): number => {
    const wrappedS = wrapPeriod(sVal, circ);
    const ts0 = Math.floor(wrappedS / TILE_BASE_M);
    const localS = wrappedS - ts0 * TILE_BASE_M;
    const h = heightAtTile(ts0, localS, uVal, stepM);
    return Number.isFinite(h) ? h : 0;
  };
  const s0 = finiteOr(absSM, 0);
  const u0 = finiteOr(uM, 0);
  const ringMean = (radiusM: number): number => {
    let sum = 0;
    for (let k = 0; k < 8; k++) {
      const a = (k * Math.PI) / 4 + Math.PI / 8;
      sum += evalAt(s0 + Math.cos(a) * radiusM, u0 + Math.sin(a) * radiusM);
    }
    return sum / 8;
  };
  // Local ground (fine detail) only feeds the clearance floor, never the regime weights.
  const hC = evalAt(s0, u0, 64);
  const hInner = ringMean(2_500);
  const hOuter = ringMean(6_000);
  const regionalH = 0.5 * (hInner + hOuter);
  const convexity = hInner - hOuter;
  const elevTerm = smoothstep(75, 420, regionalH);
  const crestTerm = smoothstep(-5, 55, convexity);
  const ridgeProminence01 = clamp01(elevTerm * 0.65 + crestTerm * 0.35);
  const lowElev = 1 - smoothstep(-20, 140, regionalH);
  const concavity = smoothstep(-45, 5, -convexity);
  const valleyBasin01 = clamp01(lowElev * 0.72 + concavity * 0.28);
  return {
    groundHeightM: hC,
    ridgeProminence01,
    valleyBasin01,
  };
}

/**
 * Derives deterministic, seam-continuous cloud climate state into `out` with zero heap allocations.
 * Preserves stand-in defaults bit-for-bit when `mode === 'off'`, keeps clear skies (`coverage <= 0`)
 * at `0`, and zeroes density for vacuum rings.
 */
export function deriveCloudClimateInto(input: CloudClimateInput, out: CloudClimateState): void {
  const { ring } = input;
  const baseLayer = input.baseLayer ?? STAND_IN_LAYER;
  const mode: CloudClimateMode = input.mode ?? 'off';
  const radiusM = Number.isFinite(ring.radiusM) && ring.radiusM > 0 ? ring.radiusM : 1e6;
  const circ =
    Number.isFinite(ring.circumferenceM) && ring.circumferenceM > 0
      ? ring.circumferenceM
      : Math.PI * 2 * radiusM;
  const wrappedSM = wrapPeriod(finiteOr(input.absSM, 0), circ);
  const safeUM = finiteOr(input.uM, 0);
  const safeTimeS = finiteOr(input.timeS, 0);
  const isCylinder = hasCylinderLightSources(ring) || ring.ends === 'caps';
  out.isCylinderSource = isCylinder;

  frameLightAtInto(ring, wrappedSM, safeUM, safeTimeS, lightScratch, isCylinder);
  const sunVisible = clamp01(lightScratch.sunVisible);
  const sunZ = Number.isFinite(lightScratch.sunDirLocal[2]) ? lightScratch.sunDirLocal[2] : 0;
  const warmth = clamp01(sunVisible * (1 - smoothstep(0.02, 0.24, Math.max(0, sunZ))));
  out.sunVisible = sunVisible;
  out.warmth = warmth;

  const atmoDensity = finiteOr(ring.atmosphere?.density, 1);
  const atmoHaze = finiteOr(ring.atmosphere?.haze, 0.2);
  if (atmoDensity <= 0 || atmoHaze <= 0) {
    fitCloudLayerToRadius(baseLayer.baseM, baseLayer.topM, radiusM, out.layer);
    out.layer.coverage = 0;
    out.layer.density = 0;
    out.regime = isCylinder ? 'source-cylinder' : 'balanced';
    out.typeModStrength = 1;
    out.skyShadeSync = 1 - sunVisible;
    out.ridgeBreak01 = 0;
    out.wispStretch01 = 0;
    out.plateBand01 = 0;
    return;
  }

  if (mode === 'off') {
    fitCloudLayerToRadius(baseLayer.baseM, baseLayer.topM, radiusM, out.layer);
    out.layer.coverage = clampCloudCoverage(baseLayer.coverage);
    out.layer.density = Math.min(Math.max(finiteOr(baseLayer.density, 0), 0), 1.5);
    out.regime = 'balanced';
    out.typeModStrength = 1;
    out.skyShadeSync = 1 - sunVisible;
    out.ridgeBreak01 = 0;
    out.wispStretch01 = 0;
    out.plateBand01 = 0;
    return;
  }

  const baseCov = clamp01(baseLayer.coverage);
  const baseDens = Number.isFinite(baseLayer.density) ? Math.max(0, baseLayer.density) : 0;
  const baseSpan = Math.max(300, baseLayer.topM - baseLayer.baseM);
  const groundH = Math.max(-500, finiteOr(input.groundHeightM, 40));
  const oceanFrac = clamp01(finiteOr(ring.oceanFraction, 0.4));

  // Seam-periodic gentle terrain fallback when callers omit explicit local relief metrics.
  const theta = (wrappedSM / circ) * Math.PI * 2;
  const seamPhase = 0.5 + 0.5 * Math.sin(theta * 2 + safeUM / Math.max(10_000, ring.widthM * 0.25));
  const inferredRidge = clamp01(smoothstep(80, 480, groundH) * 0.75 + seamPhase * 0.25);
  const inferredValley = clamp01((1 - smoothstep(10, 180, groundH)) * (0.55 + 0.45 * oceanFrac));

  let valleyW = clamp01(finiteOr(input.valleyBasin01, inferredValley));
  let ridgeW = clamp01(finiteOr(input.ridgeProminence01, inferredRidge));
  let plateW =
    ring.light.kind === 'squares'
      ? clamp01(4 * sunVisible * (1 - sunVisible) + 0.35 * (1 - sunVisible))
      : 0;

  if (mode === 'wet-valley') {
    valleyW = Math.max(valleyW, 0.85);
    ridgeW = Math.min(ridgeW, 0.25);
  } else if (mode === 'dry-ridge') {
    ridgeW = Math.max(ridgeW, 0.88);
    valleyW = Math.min(valleyW, 0.15);
  } else if (mode === 'plate-crossing') {
    plateW = Math.max(plateW, 0.78);
  }

  const valleyWeight = valleyW * (1 - 0.55 * ridgeW) * (0.7 + 0.3 * oceanFrac);
  const ridgeWeight = ridgeW * (1 - 0.45 * valleyW);

  // Wet valleys sit lower with ridge breaks; dry ridges lift to thinner high wispy decks.
  let nextBaseM = baseLayer.baseM - 540 * valleyWeight + 820 * ridgeWeight;
  nextBaseM = Math.max(nextBaseM, Math.max(420, groundH + 180));
  let nextSpanM = baseSpan * (1 - 0.2 * ridgeWeight + 0.08 * valleyWeight);
  nextSpanM = Math.max(450, nextSpanM);

  // Preserve clear skies (baseCov === 0 stays strictly 0) and Low-tier optical density balance.
  const lowTierSoften = input.quality === 'low' ? 0.94 : 1;
  let nextCov =
    baseCov <= 0 ? 0 : clamp01(baseCov + 0.06 * valleyWeight - 0.11 * ridgeWeight + 0.04 * plateW);
  let nextDens =
    baseDens <= 0
      ? 0
      : baseDens * lowTierSoften * (1 + 0.08 * valleyWeight - 0.32 * ridgeWeight + 0.06 * plateW);

  if (isCylinder || mode === 'source-cylinder') {
    nextCov = baseCov <= 0 ? 0 : Math.min(nextCov, 0.46);
    nextDens = Math.min(nextDens, 0.92);
  }

  const nextTopM = Math.max(nextBaseM + 450, nextBaseM + nextSpanM);
  fitCloudLayerToRadius(nextBaseM, nextTopM, radiusM, out.layer);
  out.layer.coverage = clampCloudCoverage(nextCov);
  out.layer.density = Math.min(Math.max(nextDens, 0), 1.5);
  out.typeModStrength = clamp01(0.88 + 0.12 * valleyWeight - 0.54 * ridgeWeight);
  out.skyShadeSync = clamp01((1 - sunVisible) * (0.85 + 0.15 * plateW));
  out.ridgeBreak01 = clamp01(valleyWeight * (0.35 + 0.65 * ridgeW));
  out.wispStretch01 = clamp01(ridgeWeight);
  out.plateBand01 = clamp01(plateW);

  if (isCylinder || mode === 'source-cylinder') {
    out.regime = 'source-cylinder';
  } else if (plateW >= 0.55 && (mode === 'plate-crossing' || ring.light.kind === 'squares')) {
    out.regime = 'plate-crossing';
  } else if (ridgeWeight >= valleyWeight && ridgeWeight >= 0.4) {
    out.regime = 'dry-ridge';
  } else if (valleyWeight >= 0.4) {
    out.regime = 'wet-valley';
  } else {
    out.regime = 'balanced';
  }
}

/** Allocates and computes one deterministic CloudClimateState snapshot. */
export function deriveCloudClimate(input: CloudClimateInput): CloudClimateState {
  const out = scratchCloudClimateState();
  deriveCloudClimateInto(input, out);
  return out;
}

/** Applies derived climate parameters to `CloudsPass` (or mock test sink). */
export function applyCloudClimateToPass(
  target: { readonly layer: CloudLayer; typeModStrength: number },
  climate: CloudClimateState,
): void {
  target.layer.baseM = climate.layer.baseM;
  target.layer.topM = climate.layer.topM;
  target.layer.coverage = climate.layer.coverage;
  target.layer.density = climate.layer.density;
  target.typeModStrength = climate.typeModStrength;
}

/** Parses opt-in workbench URL query params (`?climate=`, `?cam=`, `?s=`, `?u=`, `?play=0`). */
export function parseCloudsWorkbenchQuery(q: URLSearchParams): CloudsWorkbenchQuery {
  const rawClimate = q.get('climate') ?? 'off';
  const climate = VALID_CLIMATE_MODES.has(rawClimate) ? (rawClimate as CloudClimateMode) : 'off';
  const rawCam = q.get('cam') ?? 'default';
  const cameraPreset = VALID_CAMERA_PRESETS.has(rawCam)
    ? (rawCam as CloudsCameraPreset)
    : 'default';
  const rawS = Number(q.get('s') ?? 0);
  const rawU = Number(q.get('u') ?? 0);
  const movingWeather = q.get('still') !== '1' && q.get('play') !== '0';
  return {
    climate,
    cameraPreset,
    sM: Number.isFinite(rawS) ? rawS : 0,
    uM: Number.isFinite(rawU) ? rawU : 0,
    movingWeather,
  };
}

/** Camera defaults for repeatable clouds climate workbench presets (unless overridden by URL params). */
export function resolveCloudsCameraOverrides(preset: CloudsCameraPreset): {
  yaw: number;
  pitch: number;
  altM: number;
  timeFrac: number;
} {
  if (preset === 'valley') {
    return { yaw: 0.16, pitch: 0.14, altM: 95, timeFrac: 0.24 };
  }
  if (preset === 'ridge') {
    return { yaw: -0.22, pitch: 0.21, altM: 460, timeFrac: 0.48 };
  }
  if (preset === 'crossing') {
    // Half-lit shadow-plate edge on the `great` preset (dusk-like light on other rings).
    return { yaw: 0.08, pitch: 0.24, altM: 210, timeFrac: GREAT_RING_PENUMBRA_T };
  }
  if (preset === 'umbra') {
    return { yaw: 0.08, pitch: 0.24, altM: 210, timeFrac: GREAT_RING_UMBRA_T };
  }
  return { yaw: 0.209, pitch: 0.192, altM: 160, timeFrac: 0.5 };
}

export function formatWrappedPositionLabel(absSM: number, circumferenceM: number): string {
  const wrapped = floorMod(finiteOr(absSM, 0), Math.max(1, circumferenceM));
  return `${Math.round(wrapped)} m`;
}

/** Builds the coarse matched overview height + albedo strip for the clouds workbench (#6495). */
export function buildCloudsWorkbenchOverview(
  spec: RingSpec,
  width = 512,
  height = 24,
): OverviewData {
  const albedo = new Uint8Array(width * height * 4);
  const heights = new Float32Array(width * height);
  const halfW = 0.5 * spec.widthM;
  const ringKey = `${spec.gen}:${spec.seed.toString(16)}`;
  const stepM = Math.max(1000, spec.circumferenceM / width);
  for (let y = 0; y < height; y++) {
    const uM = (((y + 0.5) / height) * 2 - 1) * halfW;
    for (let x = 0; x < width; x++) {
      const absSM = ((x + 0.5) / width) * spec.circumferenceM;
      const ts0 = Math.floor(absSM / TILE_BASE_M);
      const localS = absSM - ts0 * TILE_BASE_M;
      const h = syntheticHeightAt(spec, ts0, localS, uM, stepM);
      const hS = syntheticHeightAt(spec, ts0, localS + 200, uM, stepM);
      const hU = syntheticHeightAt(spec, ts0, localS, uM + 200, stepM);
      const matId = syntheticMaterial(h, Math.hypot(hS - h, hU - h) / 200);
      const rgb = (DEFAULT_TERRAIN_MATERIALS[matId] ?? DEFAULT_TERRAIN_MATERIALS[2])
        ?.baseColorRGB ?? [0.1, 0.28, 0.06];
      const idx = y * width + x;
      heights[idx] = h;
      albedo[idx * 4] = Math.round(clamp01(rgb[0]) * 255);
      albedo[idx * 4 + 1] = Math.round(clamp01(rgb[1]) * 255);
      albedo[idx * 4 + 2] = Math.round(clamp01(rgb[2]) * 255);
      albedo[idx * 4 + 3] = matId === 0 ? 255 : 0;
    }
  }
  return { ringKey, width, height, rows: [0, height], albedo, heights };
}

/** Updates CloudsPass layer & climate state from workbench options cleanly (#6495). */
export function applyWorkbenchClimateSettings(
  target: { readonly layer: CloudLayer; typeModStrength: number },
  ring: RingSpec,
  absSM: number,
  uM: number,
  timeFrac: number,
  mode: CloudClimateMode,
  baseLayer: CloudLayer,
  quality: Quality,
  outState: CloudClimateState,
): void {
  if (mode === 'off') {
    target.layer.coverage = baseLayer.coverage;
    target.layer.density = baseLayer.density;
    target.layer.baseM = baseLayer.baseM;
    target.layer.topM = baseLayer.topM;
    target.typeModStrength = 1;
    outState.regime = 'balanced';
    return;
  }
  const timeS = timeForDayFraction(ring, 0, timeFrac);
  const relief = sampleTerrainReliefForClimate(ring, absSM, uM, (ts0, ls, u, stepM) =>
    syntheticHeightAt(ring, ts0, ls, u, stepM),
  );
  deriveCloudClimateInto({ ring, absSM, uM, timeS, ...relief, mode, baseLayer, quality }, outState);
  applyCloudClimateToPass(target, outState);
}

/** Builds foreground conifer silhouette vertices for the clouds workbench (#6495). */
export function buildCloudsNearTreeVertices(): Float32Array {
  const verts: number[] = [];
  const pushTri = (
    ax: number,
    ay: number,
    az: number,
    bx: number,
    by: number,
    bz: number,
    cx: number,
    cy: number,
    cz: number,
    r: number,
    g: number,
    b: number,
  ) => {
    verts.push(ax, ay, az, r, g, b, bx, by, bz, r, g, b, cx, cy, cz, r, g, b);
  };
  const trees = [
    { x: 92, y: -38, baseZ: -26, h: 66, rad: 10 },
    { x: 106, y: -24, baseZ: -26, h: 78, rad: 12 },
    { x: 118, y: -11, baseZ: -26, h: 60, rad: 9.5 },
    { x: 96, y: 31, baseZ: -26, h: 72, rad: 11 },
    { x: 112, y: 44, baseZ: -26, h: 82, rad: 13 },
  ];
  for (const tr of trees) {
    const tw = tr.rad * 0.14;
    const midZ = tr.baseZ + tr.h * 0.4;
    pushTri(
      tr.x,
      tr.y - tw,
      tr.baseZ,
      tr.x,
      tr.y + tw,
      tr.baseZ,
      tr.x,
      tr.y + tw,
      midZ,
      0.08,
      0.05,
      0.03,
    );
    pushTri(
      tr.x,
      tr.y - tw,
      tr.baseZ,
      tr.x,
      tr.y + tw,
      midZ,
      tr.x,
      tr.y - tw,
      midZ,
      0.08,
      0.05,
      0.03,
    );
    for (let tier = 0; tier < 4; tier++) {
      const f0 = 0.22 + tier * 0.18;
      const w = tr.rad * (1 - tier * 0.21);
      const z0 = tr.baseZ + tr.h * f0;
      const z1 = tr.baseZ + tr.h * Math.min(1, f0 + 0.34);
      const s = 0.045 + tier * 0.015;
      pushTri(tr.x, tr.y - w, z0, tr.x, tr.y + w, z0, tr.x, tr.y, z1, s * 0.7, s * 1.4, s * 0.65);
    }
  }
  return new Float32Array(verts);
}
