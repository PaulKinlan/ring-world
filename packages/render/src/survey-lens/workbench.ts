// Reusable interactive WebGPU workbench controller & preset gallery for `SurveyLensPass`
// (`?flags=gear`, #1617). Safely importable in Node Vitest without DOM or GPU side effects.
import {
  absS,
  emptyViewState,
  floorMod,
  LOOK_PITCH_LIMIT_RAD,
  type Quality,
  type RingSpec,
  type TileKey,
  type ViewState,
  wrapTs,
} from '@arcward/core';
import { timeForDayFraction } from '@arcward/light';
import { ringKey as computeRingKey } from '@arcward/ringspec';
import { createAtmospherePass } from '../atmosphere/pass.ts';
import type { PassEntry } from '../frame/passes.ts';
import { Renderer } from '../frame/renderer.ts';
import { FakeView } from '../frame/testing.ts';
import { createSkyPass } from '../sky/pass.ts';
import { skyPresetById } from '../sky/presets.ts';
import { TerrainPass } from '../terrain/pass.ts';
import { generateSyntheticTile, syntheticHeightAt } from '../terrain/synthetic.ts';
import createSurveyLensPass, { type SurveyLensPass } from './pass.ts';
import {
  getSurveyLensProfile,
  MAX_SURVEY_RUIN_MARKERS,
  packSurveyLensUniformsInto,
  SURVEY_LENS_FLAG,
  SURVEY_LENS_UNIFORM_FLOATS,
  type SurveyLensMode,
  type SurveyLensPassStats,
  type SurveyLensState,
  type SurveyRuinMarker,
} from './types.ts';

export type SurveyLensWorkbenchPresetId =
  | 'standard-survey'
  | 'long-range-recon'
  | 'script-decoder'
  | 'thermal-scanner'
  | 'seam-wrap-test'
  | 'visor-off';

export interface SurveyLensWorkbenchPreset {
  readonly id: SurveyLensWorkbenchPresetId;
  readonly label: string;
  readonly description: string;
  readonly timeFrac: number;
  readonly state: SurveyLensState;
}

export function buildSurveyLensMarkersForPreset(
  presetId: SurveyLensWorkbenchPresetId,
  ring: RingSpec,
): readonly SurveyRuinMarker[] {
  switch (presetId) {
    case 'standard-survey':
      return [
        { camRelPosM: [85, -14, 4], radiusM: 28, strength: 0.9 },
        { camRelPosM: [240, 42, 16], radiusM: 48, strength: 0.75 },
      ];
    case 'long-range-recon':
      return [
        { camRelPosM: [180, -30, 8], radiusM: 55, strength: 0.95 },
        { camRelPosM: [620, 120, 42], radiusM: 120, strength: 0.85 },
        { camRelPosM: [1350, -210, 95], radiusM: 220, strength: 0.7 },
      ];
    case 'script-decoder':
      return [
        { camRelPosM: [48, -6, 2], radiusM: 18, strength: 1.0 },
        { camRelPosM: [110, 18, 6], radiusM: 24, strength: 0.92 },
        { camRelPosM: [215, -24, 12], radiusM: 32, strength: 0.86 },
        { camRelPosM: [340, 34, 18], radiusM: 44, strength: 0.78 },
      ];
    case 'thermal-scanner':
      return [
        { camRelPosM: [95, 22, -4], radiusM: 36, strength: 1.0 },
        { camRelPosM: [310, -65, -8], radiusM: 84, strength: 0.85 },
        { camRelPosM: [680, 110, 14], radiusM: 140, strength: 0.72 },
      ];
    case 'seam-wrap-test': {
      const endTs0 = Math.max(0, Math.round(ring.circumferenceM / 64) - 1);
      return [
        { ringPos: { ts0: 0, s: 18, u: -10, h: 12 }, radiusM: 32, strength: 1.0 },
        { ringPos: { ts0: endTs0, s: 46, u: 16, h: 14 }, radiusM: 36, strength: 0.9 },
      ];
    }
    case 'visor-off':
      return [];
  }
}

export const SURVEY_LENS_WORKBENCH_PRESETS: readonly SurveyLensWorkbenchPreset[] = [
  {
    id: 'standard-survey',
    label: 'Standard Field Survey',
    description: '450 m teal elevation contours & hydro basins with nearby ruin pings.',
    timeFrac: 0.34,
    state: {
      active: true,
      mode: 'standard',
      intensity: 0.92,
      rangeM: 450,
      contourStepM: 12,
      contourWeight: 0.72,
      hydroWeight: 0.55,
      ruinWeight: 0.45,
      vignetteWeight: 0.35,
    },
  },
  {
    id: 'long-range-recon',
    label: 'Long-Range Recon (1.8 km)',
    description: 'Extended 1.8 km terrain sweep across valleys and ridge spines.',
    timeFrac: 0.46,
    state: {
      active: true,
      mode: 'long-range',
      intensity: 0.95,
      rangeM: 1800,
      contourStepM: 25,
      contourWeight: 0.9,
      hydroWeight: 0.78,
      ruinWeight: 0.62,
      vignetteWeight: 0.45,
    },
  },
  {
    id: 'script-decoder',
    label: 'Builders Script Decoder',
    description: 'Amber inscription & structural resonance focus highlighting 4 nearby ruins.',
    timeFrac: 0.72,
    state: {
      active: true,
      mode: 'script-decoder',
      intensity: 1.0,
      rangeM: 720,
      contourStepM: 8,
      contourWeight: 0.45,
      hydroWeight: 0.35,
      ruinWeight: 1.0,
      vignetteWeight: 0.58,
    },
  },
  {
    id: 'thermal-scanner',
    label: 'Thermal & Hydro Scanner',
    description: 'High-contrast thermal accent highlighting moisture veins and cave vents.',
    timeFrac: 0.84,
    state: {
      active: true,
      mode: 'thermal-scanner',
      intensity: 0.96,
      rangeM: 1100,
      contourStepM: 10,
      contourWeight: 0.65,
      hydroWeight: 0.95,
      ruinWeight: 0.88,
      vignetteWeight: 0.48,
    },
  },
  {
    id: 'seam-wrap-test',
    label: 'Ring s = 0 Seam Wrap',
    description: 'Tests float64 deltaPosS wrapping with markers straddling s = 0.',
    timeFrac: 0.4,
    state: {
      active: true,
      mode: 'long-range',
      intensity: 0.95,
      rangeM: 1200,
      contourStepM: 16,
      contourWeight: 0.8,
      hydroWeight: 0.65,
      ruinWeight: 1.0,
      vignetteWeight: 0.4,
    },
  },
  {
    id: 'visor-off',
    label: 'Visor Dormant (0 Draws)',
    description: 'Disables SurveyLensPass cleanly so frame overhead drops to zero.',
    timeFrac: 0.34,
    state: {
      active: false,
      mode: 'standard',
      intensity: 0,
    },
  },
];

export function listSurveyLensWorkbenchPresets(): readonly SurveyLensWorkbenchPreset[] {
  return SURVEY_LENS_WORKBENCH_PRESETS;
}

export function surveyLensWorkbenchPresetById(
  id: SurveyLensWorkbenchPresetId,
): SurveyLensWorkbenchPreset {
  return (
    SURVEY_LENS_WORKBENCH_PRESETS.find((p) => p.id === id) ??
    (SURVEY_LENS_WORKBENCH_PRESETS[0] as SurveyLensWorkbenchPreset)
  );
}

export type SurveyLensPassTarget = Pick<
  SurveyLensPass,
  'setLensState' | 'setReducedMotion' | 'stats'
>;

export interface SurveyLensCameraPose {
  ts0: number;
  s: number;
  u: number;
  h: number;
  yaw: number;
  pitch: number;
  fovRad: number;
}

export interface SurveyLensWeights {
  readonly contour?: number;
  readonly hydro?: number;
  readonly ruin?: number;
  readonly vignette?: number;
}

export interface SurveyLensWorkbenchSnapshot {
  readonly preset: SurveyLensWorkbenchPresetId;
  readonly quality: Quality;
  readonly reducedMotion: boolean;
  readonly timeFrac: number;
  readonly simTimeS: number;
  readonly state: SurveyLensState;
  readonly camera: Readonly<SurveyLensCameraPose>;
  readonly stats: Readonly<SurveyLensPassStats>;
}

export interface SurveyLensWorkbenchOptions {
  readonly ring?: RingSpec;
  readonly preset?: SurveyLensWorkbenchPresetId;
  readonly quality?: Quality;
  readonly reducedMotion?: boolean;
  readonly timeFrac?: number;
  readonly camera?: Partial<SurveyLensCameraPose>;
  readonly resetOnDispose?: boolean;
  readonly onChange?: (snap: SurveyLensWorkbenchSnapshot) => void;
}

export interface SurveyLensWorkbenchController {
  readonly ring: RingSpec;
  applyPreset(presetId: SurveyLensWorkbenchPresetId): SurveyLensWorkbenchSnapshot;
  setMode(mode: SurveyLensMode, syncDefaults?: boolean): SurveyLensWorkbenchSnapshot;
  setActive(active: boolean): SurveyLensWorkbenchSnapshot;
  setIntensity(intensity: number): SurveyLensWorkbenchSnapshot;
  setScanRangeM(rangeM: number): SurveyLensWorkbenchSnapshot;
  setContourStepM(stepM: number): SurveyLensWorkbenchSnapshot;
  setWeights(weights: SurveyLensWeights): SurveyLensWorkbenchSnapshot;
  setRuinMarkers(markers: readonly SurveyRuinMarker[]): SurveyLensWorkbenchSnapshot;
  addRuinMarker(marker: SurveyRuinMarker): SurveyLensWorkbenchSnapshot;
  clearRuinMarkers(): SurveyLensWorkbenchSnapshot;
  pulseScanSweep(timeS?: number): SurveyLensWorkbenchSnapshot;
  setReducedMotion(reduced: boolean): SurveyLensWorkbenchSnapshot;
  setQuality(quality: Quality): SurveyLensWorkbenchSnapshot;
  setTimeFrac(timeFrac: number): SurveyLensWorkbenchSnapshot;
  setCamera(patch: Partial<SurveyLensCameraPose>): SurveyLensCameraPose;
  orbitCamera(deltaYawRad: number, deltaPitchRad?: number): SurveyLensCameraPose;
  stepView(dtS: number, outView?: ViewState): ViewState;
  packPreviewUniforms(out32?: Float32Array): ReturnType<typeof packSurveyLensUniformsInto>;
  snapshot(): SurveyLensWorkbenchSnapshot;
  formatStats(): string;
  dispose(): void;
}

function clampFinite(v: number, fallback: number, lo: number, hi: number): number {
  if (!Number.isFinite(v)) return fallback;
  return Math.max(lo, Math.min(hi, v));
}

function sanitizeMarker(raw: SurveyRuinMarker): SurveyRuinMarker | null {
  const radiusM = clampFinite(raw.radiusM, 0, 4, 2_500);
  const strength = raw.strength !== undefined ? clampFinite(raw.strength, 1, 0, 1) : 1;
  if (radiusM <= 0 || strength <= 0) return null;
  if (raw.ringPos) {
    const p = raw.ringPos;
    if (
      !Number.isFinite(p.ts0) ||
      !Number.isFinite(p.s) ||
      !Number.isFinite(p.u) ||
      !Number.isFinite(p.h)
    ) {
      return null;
    }
    return {
      ringPos: { ts0: p.ts0, s: p.s, u: p.u, h: p.h },
      radiusM,
      strength,
    };
  }
  if (raw.camRelPosM) {
    const [x, y, z] = raw.camRelPosM;
    if (!Number.isFinite(x) || !Number.isFinite(y) || !Number.isFinite(z)) return null;
    return {
      camRelPosM: [x, y, z],
      radiusM,
      strength,
    };
  }
  return null;
}

function sanitizeMarkers(markers: readonly SurveyRuinMarker[]): SurveyRuinMarker[] {
  const out: SurveyRuinMarker[] = [];
  for (let i = 0; i < markers.length && out.length < MAX_SURVEY_RUIN_MARKERS; i++) {
    const item = markers[i];
    if (!item) continue;
    const clean = sanitizeMarker(item);
    if (clean) out.push(clean);
  }
  return out;
}

const TWO_PI = Math.PI * 2;

export function createSurveyLensWorkbenchController(
  pass: SurveyLensPassTarget,
  opts: SurveyLensWorkbenchOptions = {},
): SurveyLensWorkbenchController {
  const ring = opts.ring ?? skyPresetById('tuned').spec;
  const initialPreset = surveyLensWorkbenchPresetById(opts.preset ?? 'standard-survey');

  let presetId: SurveyLensWorkbenchPresetId = initialPreset.id;
  let quality: Quality = opts.quality ?? 'low';
  let reducedMotion = opts.reducedMotion ?? false;
  let timeFrac =
    opts.timeFrac !== undefined ? clampFinite(opts.timeFrac, 0.34, 0, 1) : initialPreset.timeFrac;
  let simTimeS = 0;
  let markers: SurveyRuinMarker[] = sanitizeMarkers(
    buildSurveyLensMarkersForPreset(initialPreset.id, ring),
  );
  let state: SurveyLensState = { ...initialPreset.state, ruinMarkers: markers };

  const camera: SurveyLensCameraPose = {
    ts0: Number.isFinite(opts.camera?.ts0) ? (opts.camera?.ts0 as number) : 0,
    s: Number.isFinite(opts.camera?.s) ? (opts.camera?.s as number) : 28,
    u: Number.isFinite(opts.camera?.u) ? (opts.camera?.u as number) : 0,
    h: Number.isFinite(opts.camera?.h) ? (opts.camera?.h as number) : 14,
    yaw: Number.isFinite(opts.camera?.yaw) ? floorMod(opts.camera?.yaw as number, TWO_PI) : 0,
    pitch: Number.isFinite(opts.camera?.pitch)
      ? Math.max(
          -LOOK_PITCH_LIMIT_RAD,
          Math.min(LOOK_PITCH_LIMIT_RAD, opts.camera?.pitch as number),
        )
      : -0.08,
    fovRad:
      Number.isFinite(opts.camera?.fovRad) && (opts.camera?.fovRad as number) > 0.1
        ? (opts.camera?.fovRad as number)
        : 1.1,
  };

  const viewScratch = emptyViewState();
  const uniformScratch = new Float32Array(SURVEY_LENS_UNIFORM_FLOATS);

  const buildSnapshot = (): SurveyLensWorkbenchSnapshot => ({
    preset: presetId,
    quality,
    reducedMotion,
    timeFrac,
    simTimeS,
    state: { ...state, ruinMarkers: markers.slice() },
    camera: { ...camera },
    stats: { ...pass.stats },
  });

  const syncPass = (): SurveyLensWorkbenchSnapshot => {
    state = { ...state, ruinMarkers: markers.slice() };
    pass.setReducedMotion(reducedMotion);
    pass.setLensState(state);
    const snap = buildSnapshot();
    opts.onChange?.(snap);
    return snap;
  };

  syncPass();

  return {
    ring,
    applyPreset(nextId: SurveyLensWorkbenchPresetId): SurveyLensWorkbenchSnapshot {
      const p = surveyLensWorkbenchPresetById(nextId);
      presetId = p.id;
      timeFrac = p.timeFrac;
      markers = sanitizeMarkers(buildSurveyLensMarkersForPreset(p.id, ring));
      state = { ...p.state, ruinMarkers: markers };
      return syncPass();
    },
    setMode(mode: SurveyLensMode, syncDefaults = true): SurveyLensWorkbenchSnapshot {
      const profile = getSurveyLensProfile(mode);
      state = {
        ...state,
        active: true,
        mode,
        ...(syncDefaults
          ? {
              rangeM: profile.defaultRangeM,
              contourWeight: profile.contourWeight,
              hydroWeight: profile.hydroWeight,
              ruinWeight: profile.ruinWeight,
              intensity: Math.max(state.intensity ?? 0, 0.9),
            }
          : {}),
      };
      return syncPass();
    },
    setActive(active: boolean): SurveyLensWorkbenchSnapshot {
      state = {
        ...state,
        active: Boolean(active),
        intensity: active ? Math.max(state.intensity ?? 0.9, 0.1) : 0,
      };
      return syncPass();
    },
    setIntensity(intensity: number): SurveyLensWorkbenchSnapshot {
      const safe = clampFinite(intensity, state.intensity ?? 1, 0, 1);
      state = { ...state, intensity: safe };
      return syncPass();
    },
    setScanRangeM(rangeM: number): SurveyLensWorkbenchSnapshot {
      const safe = clampFinite(rangeM, state.rangeM ?? 450, 10, 50_000);
      state = { ...state, rangeM: safe };
      return syncPass();
    },
    setContourStepM(stepM: number): SurveyLensWorkbenchSnapshot {
      const safe = clampFinite(stepM, state.contourStepM ?? 12, 2, 200);
      state = { ...state, contourStepM: safe };
      return syncPass();
    },
    setWeights(weights: SurveyLensWeights): SurveyLensWorkbenchSnapshot {
      state = {
        ...state,
        ...(weights.contour !== undefined
          ? { contourWeight: clampFinite(weights.contour, state.contourWeight ?? 0.72, 0, 2) }
          : {}),
        ...(weights.hydro !== undefined
          ? { hydroWeight: clampFinite(weights.hydro, state.hydroWeight ?? 0.55, 0, 2) }
          : {}),
        ...(weights.ruin !== undefined
          ? { ruinWeight: clampFinite(weights.ruin, state.ruinWeight ?? 0.45, 0, 2) }
          : {}),
        ...(weights.vignette !== undefined
          ? { vignetteWeight: clampFinite(weights.vignette, state.vignetteWeight ?? 0.35, 0, 1) }
          : {}),
      };
      return syncPass();
    },
    setRuinMarkers(nextMarkers: readonly SurveyRuinMarker[]): SurveyLensWorkbenchSnapshot {
      markers = sanitizeMarkers(nextMarkers);
      return syncPass();
    },
    addRuinMarker(marker: SurveyRuinMarker): SurveyLensWorkbenchSnapshot {
      const clean = sanitizeMarker(marker);
      if (!clean) return buildSnapshot();
      markers = [...markers.slice(-(MAX_SURVEY_RUIN_MARKERS - 1)), clean];
      return syncPass();
    },
    clearRuinMarkers(): SurveyLensWorkbenchSnapshot {
      markers = [];
      return syncPass();
    },
    pulseScanSweep(timeS = simTimeS + 0.5): SurveyLensWorkbenchSnapshot {
      if (Number.isFinite(timeS) && timeS >= 0) {
        simTimeS = timeS;
      }
      if (!state.active) {
        state = { ...state, active: true, intensity: Math.max(state.intensity ?? 0.9, 0.9) };
      }
      return syncPass();
    },
    setReducedMotion(reduced: boolean): SurveyLensWorkbenchSnapshot {
      reducedMotion = Boolean(reduced);
      return syncPass();
    },
    setQuality(nextQuality: Quality): SurveyLensWorkbenchSnapshot {
      quality = nextQuality === 'high' ? 'high' : 'low';
      return syncPass();
    },
    setTimeFrac(nextTimeFrac: number): SurveyLensWorkbenchSnapshot {
      timeFrac = clampFinite(nextTimeFrac, timeFrac, 0, 1);
      return syncPass();
    },
    setCamera(patch: Partial<SurveyLensCameraPose>): SurveyLensCameraPose {
      if (typeof patch.ts0 === 'number' && Number.isFinite(patch.ts0)) camera.ts0 = patch.ts0;
      if (typeof patch.s === 'number' && Number.isFinite(patch.s)) camera.s = patch.s;
      if (typeof patch.u === 'number' && Number.isFinite(patch.u)) camera.u = patch.u;
      if (typeof patch.h === 'number' && Number.isFinite(patch.h)) camera.h = patch.h;
      if (typeof patch.yaw === 'number' && Number.isFinite(patch.yaw)) {
        camera.yaw = floorMod(patch.yaw, TWO_PI);
      }
      if (typeof patch.pitch === 'number' && Number.isFinite(patch.pitch)) {
        camera.pitch = Math.max(-LOOK_PITCH_LIMIT_RAD, Math.min(LOOK_PITCH_LIMIT_RAD, patch.pitch));
      }
      if (typeof patch.fovRad === 'number' && Number.isFinite(patch.fovRad) && patch.fovRad > 0.1) {
        camera.fovRad = patch.fovRad;
      }
      return { ...camera };
    },
    orbitCamera(deltaYawRad: number, deltaPitchRad = 0): SurveyLensCameraPose {
      const dy = Number.isFinite(deltaYawRad) ? deltaYawRad : 0;
      const dp = Number.isFinite(deltaPitchRad) ? deltaPitchRad : 0;
      camera.yaw = floorMod(camera.yaw + dy, TWO_PI);
      camera.pitch = Math.max(
        -LOOK_PITCH_LIMIT_RAD,
        Math.min(LOOK_PITCH_LIMIT_RAD, camera.pitch + dp),
      );
      return { ...camera };
    },
    stepView(dtS: number, outView: ViewState = viewScratch): ViewState {
      const safeDt = Number.isFinite(dtS) && dtS >= 0 ? dtS : 0;
      simTimeS += safeDt;
      outView.ts0 = camera.ts0;
      outView.s = camera.s;
      outView.u = camera.u;
      outView.h = camera.h;
      outView.yaw = camera.yaw;
      outView.pitch = camera.pitch;
      outView.fovRad = camera.fovRad;
      const rawAbsS = absS(outView);
      outView.timeS =
        timeForDayFraction(ring, Number.isFinite(rawAbsS) ? rawAbsS : 0, timeFrac) + simTimeS;
      return outView;
    },
    packPreviewUniforms(out32: Float32Array = uniformScratch) {
      viewScratch.ts0 = camera.ts0;
      viewScratch.s = camera.s;
      viewScratch.u = camera.u;
      viewScratch.h = camera.h;
      viewScratch.yaw = camera.yaw;
      viewScratch.pitch = camera.pitch;
      viewScratch.fovRad = camera.fovRad;
      viewScratch.timeS = simTimeS;
      return packSurveyLensUniformsInto(state, ring, viewScratch, reducedMotion, out32);
    },
    snapshot: buildSnapshot,
    formatStats(): string {
      const packed = this.packPreviewUniforms();
      return (
        `survey-lens · ${presetId} · mode=${packed.mode} · active=${String(packed.active)}` +
        ` · drawn=${String(pass.stats.lastDrawn)} · coalesced=${String(pass.stats.lastCoalesced)}` +
        ` · range=${Math.round(packed.rangeM)}m · markers=${packed.markerCount}`
      );
    },
    dispose(): void {
      if (opts.resetOnDispose !== false) {
        pass.setLensState(null);
      }
    },
  };
}

export interface SurveyLensWorkbenchMountOptions extends SurveyLensWorkbenchOptions {
  readonly canvas: HTMLCanvasElement;
  readonly statsEl?: HTMLElement | null;
  readonly controls?: {
    readonly presetSel?: HTMLSelectElement | null;
    readonly modeSel?: HTMLSelectElement | null;
    readonly rangeInput?: HTMLInputElement | null;
    readonly contourStepInput?: HTMLInputElement | null;
    readonly activeBtn?: HTMLButtonElement | null;
    readonly reducedBtn?: HTMLButtonElement | null;
    readonly qualityBtn?: HTMLButtonElement | null;
  };
  readonly autoPlay?: boolean;
}

export interface SurveyLensWorkbenchMountHandle {
  readonly controller: SurveyLensWorkbenchController;
  readonly renderer: Renderer;
  readonly pass: SurveyLensPass;
  readonly ready: boolean;
  readonly fatal: string;
  stepFrames(count: number, dtS?: number): void;
  destroy(): void;
}

/**
 * Mounts a full interactive WebGPU preview (`SkyPass + TerrainPass + AtmospherePass + SurveyLensPass`)
 * onto `opts.canvas` with pointer-drag orbit and optional DOM control bindings.
 */
export async function mountSurveyLensWorkbench(
  opts: SurveyLensWorkbenchMountOptions,
): Promise<SurveyLensWorkbenchMountHandle> {
  const ring = opts.ring ?? skyPresetById('tuned').spec;
  const rk = computeRingKey(ring);
  const pass = createSurveyLensPass() as SurveyLensPass;
  const terrainPass = new TerrainPass();
  const view = new FakeView();
  const controller = createSurveyLensWorkbenchController(pass, { ...opts, ring });

  const passes: PassEntry[] = [
    { id: 'sky', module: { default: createSkyPass } },
    { id: 'terrain', module: { default: () => terrainPass } },
    { id: 'atmosphere', module: { default: createAtmospherePass } },
    { id: 'survey-lens', module: { default: () => pass, flag: SURVEY_LENS_FLAG } },
  ];

  let fatal = '';
  let ready = false;
  const renderer = new Renderer({
    canvas: opts.canvas,
    view,
    flags: new Set([SURVEY_LENS_FLAG]),
    passes,
    quality: opts.quality ?? 'low',
    readable: true,
    onFatal: (reason) => {
      fatal = reason;
    },
  });

  renderer.setRing(ring);
  try {
    const groundH = syntheticHeightAt(ring, 0, controller.snapshot().camera.s, 0, 1);
    if (opts.camera?.h === undefined) {
      controller.setCamera({ h: groundH + 14 });
    }
    await renderer.start();
    for (const level of [4, 3, 2, 1, 0]) {
      for (let ts = -1; ts <= 1; ts++) {
        const wTs = wrapTs(ts, level, ring.circumferenceM);
        for (let tu = -1; tu <= 1; tu++) {
          const key: TileKey = { level, ts: wTs, tu };
          terrainPass.preloadTile(generateSyntheticTile(ring, rk, key));
        }
      }
    }
    ready = true;
  } catch (err) {
    fatal = err instanceof Error ? err.message : String(err);
  }

  const viewScratch = emptyViewState();
  let disposed = false;
  let rafId: number | null = null;
  let dragging = false;
  let lastX = 0;
  let lastY = 0;

  const updateHudText = (): void => {
    if (opts.statsEl) {
      opts.statsEl.textContent = controller.formatStats();
    }
  };

  const stepFrames = (count: number, dtS = 1 / 60): void => {
    for (let i = 0; i < count; i++) {
      controller.stepView(dtS, viewScratch);
      view.set(viewScratch, true);
      renderer.frame();
    }
    updateHudText();
  };

  const onPointerDown = (e: PointerEvent): void => {
    dragging = true;
    lastX = e.clientX;
    lastY = e.clientY;
    try {
      opts.canvas.setPointerCapture?.(e.pointerId);
    } catch {}
  };
  const onPointerMove = (e: PointerEvent): void => {
    if (!dragging) return;
    const dx = e.clientX - lastX;
    const dy = e.clientY - lastY;
    lastX = e.clientX;
    lastY = e.clientY;
    controller.orbitCamera(-dx * 0.0045, -dy * 0.0045);
  };
  const onPointerUp = (e: PointerEvent): void => {
    dragging = false;
    try {
      opts.canvas.releasePointerCapture?.(e.pointerId);
    } catch {}
  };

  opts.canvas.addEventListener('pointerdown', onPointerDown);
  opts.canvas.addEventListener('pointermove', onPointerMove);
  opts.canvas.addEventListener('pointerup', onPointerUp);
  opts.canvas.addEventListener('pointercancel', onPointerUp);

  const controls = opts.controls;
  const cleanups: Array<() => void> = [];
  const bind = <T extends HTMLElement>(
    el: T | null | undefined,
    type: string,
    fn: () => void,
  ): void => {
    if (!el) return;
    el.addEventListener(type, fn);
    cleanups.push(() => el.removeEventListener(type, fn));
  };

  if (controls?.presetSel) {
    controls.presetSel.value = controller.snapshot().preset;
    bind(controls.presetSel, 'change', () => {
      controller.applyPreset(controls.presetSel?.value as SurveyLensWorkbenchPresetId);
      updateHudText();
    });
  }
  if (controls?.modeSel) {
    controls.modeSel.value = controller.snapshot().state.mode ?? 'standard';
    bind(controls.modeSel, 'change', () => {
      controller.setMode(controls.modeSel?.value as SurveyLensMode);
      updateHudText();
    });
  }
  if (controls?.rangeInput) {
    const rIn = controls.rangeInput;
    bind(rIn, 'input', () => {
      controller.setScanRangeM(Number(rIn.value));
      updateHudText();
    });
  }
  if (controls?.contourStepInput) {
    const cIn = controls.contourStepInput;
    bind(cIn, 'input', () => {
      controller.setContourStepM(Number(cIn.value));
      updateHudText();
    });
  }
  if (controls?.activeBtn) {
    const aBtn = controls.activeBtn;
    aBtn.textContent = `Visor: ${controller.snapshot().state.active ? 'on' : 'off'}`;
    bind(aBtn, 'click', () => {
      const next = !controller.snapshot().state.active;
      controller.setActive(next);
      aBtn.textContent = `Visor: ${next ? 'on' : 'off'}`;
      updateHudText();
    });
  }
  if (controls?.reducedBtn) {
    const rBtn = controls.reducedBtn;
    rBtn.textContent = `Reduced motion: ${controller.snapshot().reducedMotion ? 'on' : 'off'}`;
    bind(rBtn, 'click', () => {
      const next = !controller.snapshot().reducedMotion;
      controller.setReducedMotion(next);
      rBtn.textContent = `Reduced motion: ${next ? 'on' : 'off'}`;
      updateHudText();
    });
  }
  if (controls?.qualityBtn) {
    const qBtn = controls.qualityBtn;
    qBtn.textContent = `Quality: ${controller.snapshot().quality}`;
    bind(qBtn, 'click', () => {
      const next = controller.snapshot().quality === 'low' ? 'high' : 'low';
      controller.setQuality(next);
      renderer.setQuality(next);
      qBtn.textContent = `Quality: ${next}`;
      updateHudText();
    });
  }

  if (opts.autoPlay !== false && typeof requestAnimationFrame === 'function') {
    const tick = (): void => {
      if (disposed) return;
      if (ready) stepFrames(1, 1 / 60);
      rafId = requestAnimationFrame(tick);
    };
    rafId = requestAnimationFrame(tick);
  }

  return {
    controller,
    renderer,
    pass,
    get ready() {
      return ready;
    },
    get fatal() {
      return fatal;
    },
    stepFrames,
    destroy(): void {
      if (disposed) return;
      disposed = true;
      if (rafId !== null && typeof cancelAnimationFrame === 'function') {
        cancelAnimationFrame(rafId);
        rafId = null;
      }
      for (const off of cleanups) off();
      opts.canvas.removeEventListener('pointerdown', onPointerDown);
      opts.canvas.removeEventListener('pointermove', onPointerMove);
      opts.canvas.removeEventListener('pointerup', onPointerUp);
      opts.canvas.removeEventListener('pointercancel', onPointerUp);
      controller.dispose();
      renderer.destroy();
    },
  };
}
