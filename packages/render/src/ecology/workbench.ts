// Reusable interactive WebGPU workbench controller & preset gallery for `EcologyPass`
// (`?flags=ecology`, #1645). Safely importable in Node Vitest without DOM or GPU side effects.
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
import { createLightSample, lightAtInto, timeForDayFraction } from '@arcward/light';
import { ringKey as computeRingKey } from '@arcward/ringspec';
import { createAtmospherePass } from '../atmosphere/pass.ts';
import type { PassEntry } from '../frame/passes.ts';
import { Renderer } from '../frame/renderer.ts';
import { FakeView } from '../frame/testing.ts';
import { createSkyPass } from '../sky/pass.ts';
import { skyPresetById } from '../sky/presets.ts';
import { TerrainPass } from '../terrain/pass.ts';
import { generateSyntheticTile, syntheticHeightAt } from '../terrain/synthetic.ts';
import createEcologyPass, { type EcologyPass, type EcologySkipReason } from './pass.ts';
import {
  computeEcologyBlendInto,
  ECOLOGY_ALTITUDE_FADE_END_M,
  ECOLOGY_FLAG,
  type EcologyDebugOverride,
  type EcologyFieldState,
  type EcologyVisualBlend,
  ecologyInstanceCountForQuality,
} from './types.ts';

export type EcologyWorkbenchPresetId =
  | 'lush-bloom'
  | 'pollen-surge'
  | 'twilight-spores'
  | 'blight-stress'
  | 'alpine-dormant'
  | 'live-baseline';

export interface EcologyWorkbenchPreset {
  readonly id: EcologyWorkbenchPresetId;
  readonly label: string;
  readonly description: string;
  readonly timeFrac: number;
  readonly cameraHeightM: number;
  readonly fieldState: EcologyFieldState | null;
  readonly override: EcologyDebugOverride | null;
}

export const ECOLOGY_WORKBENCH_PRESETS: readonly EcologyWorkbenchPreset[] = [
  {
    id: 'lush-bloom',
    label: 'Lush Daytime Bloom',
    description: 'Vibrant biomass & healthy daytime golden pollen motes across canopy.',
    timeFrac: 0.36,
    cameraHeightM: 10,
    fieldState: {
      totalProducer: 0.9,
      totalConsumer: 0.72,
      damage: 0.04,
      growthScale: 1.0,
      wetnessScale: 1.15,
      seasonPhaseDeg: 75,
    },
    override: {
      biomass: 0.92,
      bloom: 0.95,
      faunaActivity: 0.78,
      stress: 0.04,
      moisture: 0.58,
      seasonPhaseDeg: 75,
    },
  },
  {
    id: 'pollen-surge',
    label: 'Golden-Hour Pollen Surge',
    description: 'Peak spring bloom & maximum pollinator seed drift in warm evening sun.',
    timeFrac: 0.71,
    cameraHeightM: 8,
    fieldState: {
      totalProducer: 0.96,
      totalConsumer: 0.88,
      damage: 0.02,
      growthScale: 1.35,
      wetnessScale: 0.95,
      seasonPhaseDeg: 90,
    },
    override: {
      biomass: 0.95,
      bloom: 1.0,
      faunaActivity: 0.92,
      stress: 0.02,
      moisture: 0.45,
      seasonPhaseDeg: 90,
    },
  },
  {
    id: 'twilight-spores',
    label: 'Twilight Damp Spore Mist',
    description: 'High-humidity nocturnal forest spores & twilight mist plumes.',
    timeFrac: 0.82,
    cameraHeightM: 6,
    fieldState: {
      totalProducer: 0.78,
      totalConsumer: 0.68,
      damage: 0.12,
      growthScale: 0.65,
      wetnessScale: 1.85,
      seasonPhaseDeg: 195,
    },
    override: {
      biomass: 0.78,
      bloom: 0.36,
      faunaActivity: 0.68,
      stress: 0.12,
      moisture: 0.94,
      seasonPhaseDeg: 195,
    },
  },
  {
    id: 'blight-stress',
    label: 'Stressed Blight Zone',
    description: 'High ecological stress mix damping bloom & warmth into ember haze.',
    timeFrac: 0.48,
    cameraHeightM: 12,
    fieldState: {
      totalProducer: 0.26,
      totalConsumer: 0.16,
      damage: 0.92,
      growthScale: 0.18,
      wetnessScale: 0.35,
      seasonPhaseDeg: 310,
    },
    override: {
      biomass: 0.26,
      bloom: 0.12,
      faunaActivity: 0.18,
      stress: 0.92,
      moisture: 0.18,
      seasonPhaseDeg: 310,
    },
  },
  {
    id: 'alpine-dormant',
    label: 'Alpine Fade-Out (165 m)',
    description: 'High-altitude dormant ceiling above 140 m surface vegetation fade.',
    timeFrac: 0.5,
    cameraHeightM: 165,
    fieldState: {
      totalProducer: 0.4,
      totalConsumer: 0.2,
      damage: 0.35,
      growthScale: 0.3,
      wetnessScale: 0.7,
      seasonPhaseDeg: 270,
    },
    override: {
      biomass: 0.4,
      bloom: 0.15,
      faunaActivity: 0.15,
      stress: 0.35,
      moisture: 0.35,
      seasonPhaseDeg: 270,
      altitudeM: 165,
    },
  },
  {
    id: 'live-baseline',
    label: 'Ring-Seeded Baseline',
    description: 'Clears overrides so EcologyPass uses ring seed & live field state directly.',
    timeFrac: 0.42,
    cameraHeightM: 10,
    fieldState: null,
    override: null,
  },
];

export function listEcologyWorkbenchPresets(): readonly EcologyWorkbenchPreset[] {
  return ECOLOGY_WORKBENCH_PRESETS;
}

export function ecologyWorkbenchPresetById(id: EcologyWorkbenchPresetId): EcologyWorkbenchPreset {
  return (
    ECOLOGY_WORKBENCH_PRESETS.find((p) => p.id === id) ??
    (ECOLOGY_WORKBENCH_PRESETS[0] as EcologyWorkbenchPreset)
  );
}

/**
 * Resolves the effective altitude override (metres) for a mounted ecology workbench whose camera
 * stands over synthetic hills (typically 200–330 m above datum, above `ECOLOGY_ALTITUDE_FADE_END_M`).
 * Preserves any explicit preset altitude (such as `alpine-dormant`'s 165 m fade test) and defaults
 * presets without one to a meadow height below `ECOLOGY_ALTITUDE_FADE_END_M` (#5104).
 */
export function resolveMountedEcologyAltitudeM(
  preset: EcologyWorkbenchPreset,
  existingAltitudeM?: number,
): number {
  if (typeof existingAltitudeM === 'number' && Number.isFinite(existingAltitudeM)) {
    return Math.max(0, existingAltitudeM);
  }
  const presetAlt = preset.override?.altitudeM;
  if (typeof presetAlt === 'number' && Number.isFinite(presetAlt)) {
    return Math.max(0, presetAlt);
  }
  const meadowCap = Math.max(0, ECOLOGY_ALTITUDE_FADE_END_M - 20);
  const raw = Number.isFinite(preset.cameraHeightM) ? preset.cameraHeightM : 10;
  return Math.max(0, Math.min(raw, meadowCap));
}

export type EcologyPassTarget = Pick<
  EcologyPass,
  | 'setActive'
  | 'setEcologyState'
  | 'setReducedMotion'
  | 'setDebugOverride'
  | 'lastInstanceCount'
  | 'lastCoalesced'
  | 'lastActive'
  | 'lastSkipReason'
>;

export interface EcologyCameraPose {
  ts0: number;
  s: number;
  u: number;
  h: number;
  yaw: number;
  pitch: number;
  fovRad: number;
}

export interface EcologyWorkbenchSnapshot {
  readonly preset: EcologyWorkbenchPresetId;
  readonly active: boolean;
  readonly reducedMotion: boolean;
  readonly quality: Quality;
  readonly timeFrac: number;
  readonly simTimeS: number;
  readonly instanceBudget: number;
  readonly fieldState: EcologyFieldState | null;
  readonly override: EcologyDebugOverride | null;
  readonly camera: Readonly<EcologyCameraPose>;
  readonly blend: Readonly<EcologyVisualBlend>;
  readonly stats: {
    readonly lastInstanceCount: number;
    readonly lastCoalesced: boolean;
    readonly lastActive: boolean;
    readonly lastSkipReason: EcologySkipReason;
  };
}

export interface EcologyWorkbenchOptions {
  readonly ring?: RingSpec;
  readonly preset?: EcologyWorkbenchPresetId;
  readonly quality?: Quality;
  readonly active?: boolean;
  readonly reducedMotion?: boolean;
  readonly timeFrac?: number;
  readonly camera?: Partial<EcologyCameraPose>;
  readonly resetOnDispose?: boolean;
  readonly onChange?: (snap: EcologyWorkbenchSnapshot) => void;
}

export interface EcologyWorkbenchController {
  readonly ring: RingSpec;
  applyPreset(presetId: EcologyWorkbenchPresetId): EcologyWorkbenchSnapshot;
  setActive(active: boolean): EcologyWorkbenchSnapshot;
  setReducedMotion(reduced: boolean): EcologyWorkbenchSnapshot;
  setQuality(quality: Quality): EcologyWorkbenchSnapshot;
  setTimeFrac(timeFrac: number): EcologyWorkbenchSnapshot;
  setFieldState(patch: Partial<EcologyFieldState> | null): EcologyWorkbenchSnapshot;
  setOverride(patch: Partial<EcologyDebugOverride> | null): EcologyWorkbenchSnapshot;
  setCamera(patch: Partial<EcologyCameraPose>): EcologyCameraPose;
  orbitCamera(deltaYawRad: number, deltaPitchRad?: number): EcologyCameraPose;
  evaluatePreviewBlend(out?: EcologyVisualBlend): EcologyVisualBlend;
  stepView(dtS: number, outView?: ViewState): ViewState;
  snapshot(): EcologyWorkbenchSnapshot;
  formatStats(): string;
  dispose(): void;
}

function clamp01(v: number): number {
  return Number.isFinite(v) ? Math.max(0, Math.min(1, v)) : 0;
}

function sanitizeOpt01(v: unknown): number | undefined {
  return typeof v === 'number' && Number.isFinite(v) ? clamp01(v) : undefined;
}

function sanitizeOptScale(v: unknown, hi = 4): number | undefined {
  return typeof v === 'number' && Number.isFinite(v) ? Math.max(0, Math.min(hi, v)) : undefined;
}

function sanitizeOptFinite(v: unknown): number | undefined {
  return typeof v === 'number' && Number.isFinite(v) ? v : undefined;
}

function sanitizeFieldState(
  base: EcologyFieldState | null,
  patch: Partial<EcologyFieldState>,
): EcologyFieldState {
  const next: Record<string, number | undefined> = { ...(base ?? {}) };
  if ('totalProducer' in patch) next.totalProducer = sanitizeOpt01(patch.totalProducer);
  if ('totalConsumer' in patch) next.totalConsumer = sanitizeOpt01(patch.totalConsumer);
  if ('damage' in patch) next.damage = sanitizeOpt01(patch.damage);
  if ('growthScale' in patch) next.growthScale = sanitizeOptScale(patch.growthScale);
  if ('wetnessScale' in patch) next.wetnessScale = sanitizeOptScale(patch.wetnessScale);
  if ('seasonPhaseDeg' in patch) next.seasonPhaseDeg = sanitizeOptFinite(patch.seasonPhaseDeg);
  return next as EcologyFieldState;
}

function sanitizeOverride(
  base: EcologyDebugOverride | null,
  patch: Partial<EcologyDebugOverride>,
): EcologyDebugOverride {
  const next: Record<string, number | undefined> = { ...(base ?? {}) };
  if ('biomass' in patch) next.biomass = sanitizeOpt01(patch.biomass);
  if ('bloom' in patch) next.bloom = sanitizeOpt01(patch.bloom);
  if ('faunaActivity' in patch) next.faunaActivity = sanitizeOpt01(patch.faunaActivity);
  if ('stress' in patch) next.stress = sanitizeOpt01(patch.stress);
  if ('moisture' in patch) next.moisture = sanitizeOpt01(patch.moisture);
  if ('seasonPhaseDeg' in patch) next.seasonPhaseDeg = sanitizeOptFinite(patch.seasonPhaseDeg);
  if ('altitudeM' in patch) {
    next.altitudeM =
      typeof patch.altitudeM === 'number' && Number.isFinite(patch.altitudeM)
        ? Math.max(0, patch.altitudeM)
        : undefined;
  }
  return next as EcologyDebugOverride;
}

const TWO_PI = Math.PI * 2;

export function createEcologyWorkbenchController(
  pass: EcologyPassTarget,
  opts: EcologyWorkbenchOptions = {},
): EcologyWorkbenchController {
  const ring = opts.ring ?? skyPresetById('tuned').spec;
  const initialPreset = ecologyWorkbenchPresetById(opts.preset ?? 'lush-bloom');

  let presetId: EcologyWorkbenchPresetId = initialPreset.id;
  let active = opts.active ?? true;
  let reducedMotion = opts.reducedMotion ?? false;
  let quality: Quality = opts.quality ?? 'low';
  let timeFrac = opts.timeFrac !== undefined ? clamp01(opts.timeFrac) : initialPreset.timeFrac;
  let simTimeS = 0;
  let fieldState: EcologyFieldState | null = initialPreset.fieldState
    ? { ...initialPreset.fieldState }
    : null;
  let override: EcologyDebugOverride | null = initialPreset.override
    ? { ...initialPreset.override }
    : null;

  const camera: EcologyCameraPose = {
    ts0: Number.isFinite(opts.camera?.ts0) ? (opts.camera?.ts0 as number) : 0,
    s: Number.isFinite(opts.camera?.s) ? (opts.camera?.s as number) : 32,
    u: Number.isFinite(opts.camera?.u) ? (opts.camera?.u as number) : 0,
    h: Number.isFinite(opts.camera?.h) ? (opts.camera?.h as number) : initialPreset.cameraHeightM,
    yaw: Number.isFinite(opts.camera?.yaw) ? floorMod(opts.camera?.yaw as number, TWO_PI) : 0.25,
    pitch: Number.isFinite(opts.camera?.pitch)
      ? Math.max(
          -LOOK_PITCH_LIMIT_RAD,
          Math.min(LOOK_PITCH_LIMIT_RAD, opts.camera?.pitch as number),
        )
      : -0.05,
    fovRad:
      Number.isFinite(opts.camera?.fovRad) && (opts.camera?.fovRad as number) > 0.1
        ? (opts.camera?.fovRad as number)
        : 1.1,
  };

  const lightScratch = createLightSample();
  const blendScratch: EcologyVisualBlend = {
    sporeGain: 0,
    bloomGain: 0,
    mistGain: 0,
    stressMix: 0,
    seasonSin: 0,
    seasonCos: 1,
    pulseHz: 0,
    driftScale: 1,
  };
  const viewScratch = emptyViewState();

  const evaluatePreviewBlend = (out: EcologyVisualBlend = blendScratch): EcologyVisualBlend => {
    viewScratch.ts0 = camera.ts0;
    viewScratch.s = camera.s;
    viewScratch.u = camera.u;
    viewScratch.h = camera.h;
    const rawAbsS = absS(viewScratch);
    const camAbsS = Number.isFinite(rawAbsS) ? rawAbsS : 0;
    const tAbs = timeForDayFraction(ring, camAbsS, timeFrac) + simTimeS;
    const light = lightAtInto(ring, camAbsS, camera.u, tAbs, lightScratch);
    const altM = override?.altitudeM !== undefined ? override.altitudeM : camera.h;
    return computeEcologyBlendInto(
      ring,
      light.skyLight,
      light.sunVisible,
      altM,
      fieldState,
      reducedMotion,
      override,
      out,
    );
  };

  const buildSnapshot = (): EcologyWorkbenchSnapshot => {
    const b = evaluatePreviewBlend();
    return {
      preset: presetId,
      active,
      reducedMotion,
      quality,
      timeFrac,
      simTimeS,
      instanceBudget: ecologyInstanceCountForQuality(quality),
      fieldState: fieldState ? { ...fieldState } : null,
      override: override ? { ...override } : null,
      camera: { ...camera },
      blend: { ...b },
      stats: {
        lastInstanceCount: pass.lastInstanceCount,
        lastCoalesced: pass.lastCoalesced,
        lastActive: pass.lastActive,
        lastSkipReason: pass.lastSkipReason,
      },
    };
  };

  const syncPass = (): EcologyWorkbenchSnapshot => {
    pass.setActive(active);
    pass.setReducedMotion(reducedMotion);
    pass.setEcologyState(fieldState);
    pass.setDebugOverride(override);
    const snap = buildSnapshot();
    opts.onChange?.(snap);
    return snap;
  };

  syncPass();

  return {
    ring,
    applyPreset(nextId: EcologyWorkbenchPresetId): EcologyWorkbenchSnapshot {
      const p = ecologyWorkbenchPresetById(nextId);
      presetId = p.id;
      timeFrac = p.timeFrac;
      fieldState = p.fieldState ? { ...p.fieldState } : null;
      override = p.override ? { ...p.override } : null;
      if (opts.camera?.h === undefined) {
        camera.h = p.cameraHeightM;
      }
      return syncPass();
    },
    setActive(nextActive: boolean): EcologyWorkbenchSnapshot {
      active = Boolean(nextActive);
      return syncPass();
    },
    setReducedMotion(reduced: boolean): EcologyWorkbenchSnapshot {
      reducedMotion = Boolean(reduced);
      return syncPass();
    },
    setQuality(nextQuality: Quality): EcologyWorkbenchSnapshot {
      quality = nextQuality === 'high' ? 'high' : 'low';
      return syncPass();
    },
    setTimeFrac(nextTimeFrac: number): EcologyWorkbenchSnapshot {
      timeFrac = clamp01(nextTimeFrac);
      return syncPass();
    },
    setFieldState(patch: Partial<EcologyFieldState> | null): EcologyWorkbenchSnapshot {
      fieldState = patch === null ? null : sanitizeFieldState(fieldState, patch);
      return syncPass();
    },
    setOverride(patch: Partial<EcologyDebugOverride> | null): EcologyWorkbenchSnapshot {
      override = patch === null ? null : sanitizeOverride(override, patch);
      return syncPass();
    },
    setCamera(patch: Partial<EcologyCameraPose>): EcologyCameraPose {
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
    orbitCamera(deltaYawRad: number, deltaPitchRad = 0): EcologyCameraPose {
      const dy = Number.isFinite(deltaYawRad) ? deltaYawRad : 0;
      const dp = Number.isFinite(deltaPitchRad) ? deltaPitchRad : 0;
      camera.yaw = floorMod(camera.yaw + dy, TWO_PI);
      camera.pitch = Math.max(
        -LOOK_PITCH_LIMIT_RAD,
        Math.min(LOOK_PITCH_LIMIT_RAD, camera.pitch + dp),
      );
      return { ...camera };
    },
    evaluatePreviewBlend,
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
    snapshot: buildSnapshot,
    formatStats(): string {
      const b = evaluatePreviewBlend();
      return (
        `ecology · ${presetId} · ${quality} · active=${String(pass.lastActive)}` +
        ` (${pass.lastSkipReason}) · inst=${pass.lastInstanceCount}/${ecologyInstanceCountForQuality(quality)}` +
        ` · coalesced=${String(pass.lastCoalesced)} · bloom=${b.bloomGain.toFixed(2)}` +
        ` spore=${b.sporeGain.toFixed(2)} mist=${b.mistGain.toFixed(2)} stress=${b.stressMix.toFixed(2)}`
      );
    },
    dispose(): void {
      if (opts.resetOnDispose !== false) {
        pass.setActive(false);
        pass.setDebugOverride(null);
      }
    },
  };
}

export interface EcologyWorkbenchMountOptions extends EcologyWorkbenchOptions {
  readonly canvas: HTMLCanvasElement;
  readonly statsEl?: HTMLElement | null;
  readonly controls?: {
    readonly presetSel?: HTMLSelectElement | null;
    readonly timeSel?: HTMLSelectElement | null;
    readonly qualityBtn?: HTMLButtonElement | null;
    readonly activeBtn?: HTMLButtonElement | null;
    readonly reducedBtn?: HTMLButtonElement | null;
    readonly stressInput?: HTMLInputElement | null;
    readonly bloomInput?: HTMLInputElement | null;
    readonly altitudeInput?: HTMLInputElement | null;
  };
  readonly autoPlay?: boolean;
}

export interface EcologyWorkbenchMountHandle {
  readonly controller: EcologyWorkbenchController;
  readonly renderer: Renderer;
  readonly pass: EcologyPass;
  readonly terrainPass: TerrainPass;
  readonly ready: boolean;
  readonly fatal: string;
  stepFrames(count: number, dtS?: number): void;
  destroy(): void;
}

/**
 * Mounts a full interactive WebGPU preview (`SkyPass + TerrainPass + AtmospherePass + EcologyPass`)
 * onto `opts.canvas` with pointer-drag orbit and optional DOM control bindings.
 */
export async function mountEcologyWorkbench(
  opts: EcologyWorkbenchMountOptions,
): Promise<EcologyWorkbenchMountHandle> {
  const ring = opts.ring ?? skyPresetById('tuned').spec;
  const rk = computeRingKey(ring);
  const pass = createEcologyPass() as EcologyPass;
  const terrainPass = new TerrainPass();
  const view = new FakeView();
  const controller = createEcologyWorkbenchController(pass, { ...opts, ring });

  const passes: PassEntry[] = [
    { id: 'sky', module: { default: createSkyPass } },
    { id: 'terrain', module: { default: () => terrainPass } },
    { id: 'atmosphere', module: { default: createAtmospherePass } },
    { id: 'ecology', module: { default: () => pass, flag: ECOLOGY_FLAG } },
  ];

  let fatal = '';
  let ready = false;
  const renderer = new Renderer({
    canvas: opts.canvas,
    view,
    flags: new Set([ECOLOGY_FLAG]),
    passes,
    quality: opts.quality ?? 'low',
    readable: true,
    onFatal: (reason) => {
      fatal = reason;
    },
  });

  const syncMountedCameraAndAltitude = (): void => {
    const snap = controller.snapshot();
    const preset = ecologyWorkbenchPresetById(snap.preset);
    const groundH = syntheticHeightAt(ring, snap.camera.ts0, snap.camera.s, snap.camera.u, 1);
    if (opts.camera?.h === undefined) {
      controller.setCamera({ h: groundH + preset.cameraHeightM });
      if (snap.override?.altitudeM === undefined) {
        controller.setOverride({ altitudeM: resolveMountedEcologyAltitudeM(preset) });
      }
    }
    if (opts.controls?.altitudeInput) {
      const nextAlt = controller.snapshot().override?.altitudeM;
      if (nextAlt !== undefined) {
        opts.controls.altitudeInput.value = String(nextAlt);
      }
    }
  };

  renderer.setRing(ring);
  try {
    syncMountedCameraAndAltitude();
    await renderer.start();
    // Preload synthetic terrain after `renderer.start()` so `TerrainPass` has initialized its GPU cache (#5104).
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

  const mountedController: EcologyWorkbenchController = {
    ...controller,
    applyPreset(nextId: EcologyWorkbenchPresetId): EcologyWorkbenchSnapshot {
      controller.applyPreset(nextId);
      syncMountedCameraAndAltitude();
      return controller.snapshot();
    },
  };

  if (controls?.presetSel) {
    controls.presetSel.value = mountedController.snapshot().preset;
    bind(controls.presetSel, 'change', () => {
      mountedController.applyPreset(controls.presetSel?.value as EcologyWorkbenchPresetId);
      updateHudText();
    });
  }
  if (controls?.timeSel) {
    controls.timeSel.value = String(controller.snapshot().timeFrac);
    bind(controls.timeSel, 'change', () => {
      controller.setTimeFrac(Number(controls.timeSel?.value));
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
  if (controls?.activeBtn) {
    const aBtn = controls.activeBtn;
    aBtn.textContent = `Ecology: ${controller.snapshot().active ? 'on' : 'off'}`;
    bind(aBtn, 'click', () => {
      const next = !controller.snapshot().active;
      controller.setActive(next);
      aBtn.textContent = `Ecology: ${next ? 'on' : 'off'}`;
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
  if (controls?.stressInput) {
    const sIn = controls.stressInput;
    bind(sIn, 'input', () => {
      controller.setOverride({ stress: Number(sIn.value) });
      updateHudText();
    });
  }
  if (controls?.bloomInput) {
    const bIn = controls.bloomInput;
    bind(bIn, 'input', () => {
      controller.setOverride({ bloom: Number(bIn.value) });
      updateHudText();
    });
  }
  if (controls?.altitudeInput) {
    const altIn = controls.altitudeInput;
    bind(altIn, 'input', () => {
      controller.setOverride({ altitudeM: Number(altIn.value) });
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
    controller: mountedController,
    renderer,
    pass,
    terrainPass,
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
