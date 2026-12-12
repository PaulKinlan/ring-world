// Reusable interactive WebGPU workbench controller for `TerminatorWeatherPass`
// (`?flags=terminator-weather`, #1106, #1623, #2008). Pure-Node importable (`0` top-level DOM
// globals), zero per-frame scratch allocations, and zero `innerHTML` usage.
import {
  absS,
  floorMod,
  frameMetric,
  gpuPassMetric,
  LOOK_PITCH_LIMIT_RAD,
  OBS_ENDPOINT,
  type ObsRecord,
  type Quality,
  type RenderPass,
  type RingSpec,
} from '@arcward/core';
import { timeForDayFraction } from '@arcward/light';
import { initObs, startHub } from '@arcward/obs';
import { createAtmospherePass } from '../atmosphere/pass.ts';
import type { PassEntry } from '../frame/passes.ts';
import { Renderer } from '../frame/renderer.ts';
import { FakeView } from '../frame/testing.ts';
import { skyDayLengthS, skyLightFill } from '../sky/light-compat.ts';
import { createSkyPass } from '../sky/pass.ts';
import { skyPresetById } from '../sky/presets.ts';
import { TerrainPass } from '../terrain/pass.ts';
import { syntheticHeightAt } from '../terrain/synthetic.ts';
import {
  createTerminatorVisualState,
  evaluateTerminatorVisualInto,
  packTerminatorVisualUniforms,
  seedToUnit,
  TERMINATOR_WEATHER_FLAG,
  TERMINATOR_WEATHER_UNIFORM_FLOATS,
  type TerminatorVisualPhase,
  type TerminatorVisualState,
  type TerminatorWeatherVisualOverride,
} from './config.ts';
import createTerminatorWeatherPass, { type TerminatorWeatherPass } from './pass.ts';

export type WeatherTerminatorPresetId =
  | 'dawn-mist'
  | 'dusk-gale'
  | 'noon-clear'
  | 'artificial-repaired'
  | 'vacuum-skip';

export type WeatherTerminatorOverrideMode = 'live' | 'dawn' | 'dusk' | 'none';
export type WeatherTerminatorOverrideStrength = 'balanced' | 'heavy' | 'gale';

export interface WeatherTerminatorCameraPose {
  ts0: number;
  s: number;
  u: number;
  h: number;
  yaw: number;
  pitch: number;
  fovRad: number;
}

export interface WeatherTerminatorPresetInfo {
  readonly id: WeatherTerminatorPresetId;
  readonly label: string;
  readonly summary: string;
  readonly ring: RingSpec;
  readonly dayFrac: number;
  readonly repairedMask: number;
  readonly overrideMode: WeatherTerminatorOverrideMode;
  readonly overrideStrength: WeatherTerminatorOverrideStrength;
  readonly camera: Readonly<WeatherTerminatorCameraPose>;
}

const STRENGTH_OVERRIDES: Readonly<
  Record<WeatherTerminatorOverrideStrength, Omit<TerminatorWeatherVisualOverride, 'phase'>>
> = {
  balanced: {
    mistDensity: 0.38,
    mistHeightM: 320,
    dewGlint: 0.55,
    gustLevel: 0.45,
    penumbra: 0.72,
  },
  heavy: {
    mistDensity: 0.78,
    mistHeightM: 380,
    dewGlint: 0.9,
    gustLevel: 0.25,
    penumbra: 0.9,
  },
  gale: {
    mistDensity: 0.22,
    mistHeightM: 280,
    dewGlint: 0.3,
    gustLevel: 0.95,
    penumbra: 0.65,
  },
};

function greatTerminatorRing(): RingSpec {
  return skyPresetById('great').spec;
}

function artificialTerminatorRing(): RingSpec {
  const base = skyPresetById('small').spec;
  return {
    ...base,
    name: 'terminator-artificial-small',
    light: {
      kind: 'artificial',
      artificial: {
        kind: 'axis-line',
        dayLengthS: 20_000,
        phase: 0,
        condition: 0,
      },
    },
  };
}

function vacuumTerminatorRing(): RingSpec {
  const base = greatTerminatorRing();
  return {
    ...base,
    name: 'terminator-vacuum-great',
    atmosphere: {
      ...base.atmosphere,
      density: 0,
    },
  };
}

function defaultGroundCamera(
  ring: RingSpec,
  s: number,
  u: number,
  hOffsetM: number,
  yaw: number,
  pitch: number,
): WeatherTerminatorCameraPose {
  const groundH = syntheticHeightAt(ring, 0, s, u, 1);
  return {
    ts0: 0,
    s,
    u,
    h: (Number.isFinite(groundH) ? groundH : 0) + hOffsetM,
    yaw,
    pitch,
    fovRad: 1.1,
  };
}

function createPresets(): Readonly<Record<WeatherTerminatorPresetId, WeatherTerminatorPresetInfo>> {
  const great = greatTerminatorRing();
  const artificial = artificialTerminatorRing();
  const vacuum = vacuumTerminatorRing();
  const repairedSegS = artificial.circumferenceM * (0.5 / 24);
  return {
    'dawn-mist': {
      id: 'dawn-mist',
      label: 'Dawn mist & dew',
      summary: 'Shadow-square leading penumbra with golden mist and dew glint.',
      ring: great,
      dayFrac: 0.25,
      repairedMask: 0,
      overrideMode: 'live',
      overrideStrength: 'balanced',
      camera: defaultGroundCamera(great, 40, -10, 14, 0.35, -0.06),
    },
    'dusk-gale': {
      id: 'dusk-gale',
      label: 'Dusk gust haze',
      summary: 'Shadow-square trailing penumbra with slate-violet cooling haze & crosswinds.',
      ring: great,
      dayFrac: 0.75,
      repairedMask: 0,
      overrideMode: 'live',
      overrideStrength: 'gale',
      camera: defaultGroundCamera(great, 40, 10, 18, -0.35, -0.08),
    },
    'noon-clear': {
      id: 'noon-clear',
      label: 'Noon fast-skip',
      summary: 'Midday clearing outside any terminator edge (`lastDrawn=false`).',
      ring: great,
      dayFrac: 0.5,
      repairedMask: 0,
      overrideMode: 'live',
      overrideStrength: 'balanced',
      camera: defaultGroundCamera(great, 40, -10, 14, 0.25, -0.05),
    },
    'artificial-repaired': {
      id: 'artificial-repaired',
      label: 'Repaired artificial arc',
      summary: 'Axis-line artificial ring with segment 0 repaired (`repairedMask=1`).',
      ring: artificial,
      dayFrac: 0.25,
      repairedMask: 1,
      overrideMode: 'live',
      overrideStrength: 'balanced',
      camera: defaultGroundCamera(artificial, repairedSegS, 0, 12, 0.2, -0.06),
    },
    'vacuum-skip': {
      id: 'vacuum-skip',
      label: 'Vacuum zero-air skip',
      summary: 'Airless ring (`density=0`) exercising exact fast-path skip.',
      ring: vacuum,
      dayFrac: 0.25,
      repairedMask: 0,
      overrideMode: 'live',
      overrideStrength: 'balanced',
      camera: defaultGroundCamera(vacuum, 40, 0, 14, 0.2, -0.06),
    },
  };
}

export const WEATHER_TERMINATOR_WORKBENCH_PRESETS: readonly WeatherTerminatorPresetInfo[] =
  Object.values(createPresets());

/** Returns a fresh immutable copy of the requested preset (`'dawn-mist'` fallback). */
export function buildWeatherTerminatorPreset(
  id: WeatherTerminatorPresetId = 'dawn-mist',
): WeatherTerminatorPresetInfo {
  const presets = createPresets();
  const chosen = presets[id] ?? presets['dawn-mist'];
  return {
    ...chosen,
    camera: { ...chosen.camera },
  };
}

export interface WeatherTerminatorQueryOptions {
  preset?: WeatherTerminatorPresetId;
  quality?: Quality;
  playing?: boolean;
  dayFrac?: number;
  repairedMask?: number;
  overrideMode?: WeatherTerminatorOverrideMode;
  overrideStrength?: WeatherTerminatorOverrideStrength;
  fovRad?: number;
}

const VALID_PRESETS = new Set<string>(WEATHER_TERMINATOR_WORKBENCH_PRESETS.map((p) => p.id));
const VALID_OVERRIDES = new Set<string>(['live', 'dawn', 'dusk', 'none']);
const VALID_STRENGTHS = new Set<string>(['balanced', 'heavy', 'gale']);

/** Parses `?preset=&quality=&play=&t=&mask=&override=&strength=&fov=` query arguments cleanly. */
export function parseWeatherTerminatorWorkbenchQuery(
  search: string,
): WeatherTerminatorQueryOptions {
  const q = new URLSearchParams(search.startsWith('?') ? search.slice(1) : search);
  const out: WeatherTerminatorQueryOptions = {};
  const preset = q.get('preset');
  if (preset && VALID_PRESETS.has(preset)) {
    out.preset = preset as WeatherTerminatorPresetId;
  }
  const quality = q.get('quality');
  if (quality === 'high' || quality === 'low') out.quality = quality;
  if (q.has('play')) out.playing = q.get('play') !== '0';
  const t = Number(q.get('t'));
  if (q.has('t') && Number.isFinite(t)) out.dayFrac = floorMod(t, 1);
  const mask = Number(q.get('mask'));
  if (q.has('mask') && Number.isFinite(mask)) out.repairedMask = mask >>> 0;
  const ov = q.get('override');
  if (ov && VALID_OVERRIDES.has(ov)) {
    out.overrideMode = ov as WeatherTerminatorOverrideMode;
  }
  const str = q.get('strength');
  if (str && VALID_STRENGTHS.has(str)) {
    out.overrideStrength = str as WeatherTerminatorOverrideStrength;
  }
  const fov = Number(q.get('fov'));
  if (q.has('fov') && Number.isFinite(fov)) {
    out.fovRad = Math.min(2.0, Math.max(0.25, fov));
  }
  return out;
}

export interface WeatherTerminatorPreview {
  readonly phase: TerminatorVisualPhase;
  readonly visual: Readonly<TerminatorVisualState>;
  readonly uniforms: Float32Array;
  readonly wouldDraw: boolean;
}

export interface WeatherTerminatorDomBindings {
  readonly pointerTarget?: EventTarget;
  readonly keyboardTarget?: EventTarget;
  readonly presetSelect?: HTMLSelectElement | null;
  readonly overrideSelect?: HTMLSelectElement | null;
  readonly strengthSelect?: HTMLSelectElement | null;
  readonly maskSelect?: HTMLSelectElement | null;
  readonly dayFracInput?: HTMLInputElement | null;
  readonly qualityButton?: HTMLButtonElement | null;
  readonly playButton?: HTMLButtonElement | null;
  readonly statsEl?: HTMLElement | null;
}

export interface WeatherTerminatorControllerOptions extends WeatherTerminatorQueryOptions {
  readonly pass?: TerminatorWeatherPass | null;
  readonly renderer?: Renderer | null;
  readonly view?: FakeView | null;
}

function isEditableTarget(target: EventTarget | null): boolean {
  if (!target || typeof target !== 'object') return false;
  const el = target as { tagName?: string; isContentEditable?: boolean };
  if (el.isContentEditable) return true;
  const tag = typeof el.tagName === 'string' ? el.tagName.toUpperCase() : '';
  return tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT';
}

function resolveOverrideObject(
  mode: WeatherTerminatorOverrideMode,
  strength: WeatherTerminatorOverrideStrength,
): TerminatorWeatherVisualOverride | null {
  if (mode === 'live') return null;
  if (mode === 'none') {
    return {
      phase: 'none',
      mistDensity: 0,
      dewGlint: 0,
      gustLevel: 0,
      penumbra: 0,
    };
  }
  const cfg = STRENGTH_OVERRIDES[strength] ?? STRENGTH_OVERRIDES.balanced;
  return { phase: mode, ...cfg };
}

/**
 * Interactive standalone workbench controller for `TerminatorWeatherPass`.
 * Manages preset selection, repaired-segment masks, day fraction scrubbing, camera orbit/zoom,
 * WebGPU recovery hooks (`onPasses`), CPU preview packing, and DOM event teardown.
 */
export class WeatherTerminatorWorkbenchController {
  #presetId: WeatherTerminatorPresetId;
  #ring: RingSpec;
  #quality: Quality;
  #playing: boolean;
  #playbackSpeed = 1;
  #dayFrac: number;
  #timeS: number;
  #repairedMask: number;
  #overrideMode: WeatherTerminatorOverrideMode;
  #overrideStrength: WeatherTerminatorOverrideStrength;
  #customOverride: TerminatorWeatherVisualOverride | null = null;
  #camera: WeatherTerminatorCameraPose;

  #pass: TerminatorWeatherPass | null = null;
  #renderer: Renderer | null = null;
  #view: FakeView | null = null;
  #destroyed = false;
  #cleanupDom: (() => void) | null = null;

  readonly #visualScratch = createTerminatorVisualState();
  readonly #uniformsScratch = new Float32Array(TERMINATOR_WEATHER_UNIFORM_FLOATS);

  constructor(opts: WeatherTerminatorControllerOptions = {}) {
    const initial = buildWeatherTerminatorPreset(opts.preset ?? 'dawn-mist');
    this.#presetId = initial.id;
    this.#ring = initial.ring;
    this.#quality = opts.quality ?? 'low';
    this.#playing = opts.playing ?? true;
    this.#dayFrac = opts.dayFrac ?? initial.dayFrac;
    this.#repairedMask = opts.repairedMask ?? initial.repairedMask;
    this.#overrideMode = opts.overrideMode ?? initial.overrideMode;
    this.#overrideStrength = opts.overrideStrength ?? initial.overrideStrength;
    this.#camera = {
      ...initial.camera,
      fovRad: opts.fovRad ?? initial.camera.fovRad,
    };
    this.#timeS = this.#computeTimeS(this.#dayFrac);
    this.#pass = opts.pass ?? null;
    this.#renderer = opts.renderer ?? null;
    this.#view = opts.view ?? null;
    this.#syncTargets();
  }

  #computeTimeS(frac: number): number {
    const s = absS(this.#camera);
    const t = timeForDayFraction(this.#ring, Number.isFinite(s) ? s : 0, floorMod(frac, 1));
    return Number.isFinite(t) ? t : 0;
  }

  #effectiveOverride(): TerminatorWeatherVisualOverride | null {
    return (
      this.#customOverride ?? resolveOverrideObject(this.#overrideMode, this.#overrideStrength)
    );
  }

  #syncTargets(): void {
    if (this.#pass) {
      this.#pass.setRepairedMask(this.#repairedMask);
      this.#pass.setDebugOverride(this.#effectiveOverride());
    }
    if (this.#view) {
      this.#view.set(
        {
          ts0: this.#camera.ts0,
          s: this.#camera.s,
          u: this.#camera.u,
          h: this.#camera.h,
          yaw: this.#camera.yaw,
          pitch: this.#camera.pitch,
          fovRad: this.#camera.fovRad,
          timeS: this.#timeS,
        },
        true,
      );
    }
  }

  get destroyed(): boolean {
    return this.#destroyed;
  }

  get presetId(): WeatherTerminatorPresetId {
    return this.#presetId;
  }

  get ring(): RingSpec {
    return this.#ring;
  }

  get quality(): Quality {
    return this.#quality;
  }

  get playing(): boolean {
    return this.#playing;
  }

  get dayFrac(): number {
    return this.#dayFrac;
  }

  get timeS(): number {
    return this.#timeS;
  }

  get repairedMask(): number {
    return this.#repairedMask;
  }

  get overrideMode(): WeatherTerminatorOverrideMode {
    return this.#overrideMode;
  }

  get overrideStrength(): WeatherTerminatorOverrideStrength {
    return this.#overrideStrength;
  }

  get camera(): Readonly<WeatherTerminatorCameraPose> {
    return { ...this.#camera };
  }

  /** Attaches a live `TerminatorWeatherPass`, restoring repairedMask & override immediately. */
  bindPass(pass: TerminatorWeatherPass | null): void {
    if (this.#destroyed) return;
    this.#pass = pass;
    this.#syncTargets();
  }

  /** Hook for `Renderer` WebGPU recovery replay (`onPasses`). */
  onPasses = (passes: readonly RenderPass[]): void => {
    if (this.#destroyed) return;
    const found = passes.find((p) => p.name === 'weather-terminator');
    if (found) {
      this.bindPass(found as TerminatorWeatherPass);
    }
  };

  attachRenderer(renderer: Renderer | null, view: FakeView | null = this.#view): void {
    if (this.#destroyed) return;
    this.#renderer = renderer;
    this.#view = view;
    this.#syncTargets();
  }

  applyPreset(id: WeatherTerminatorPresetId): void {
    if (this.#destroyed) return;
    const next = buildWeatherTerminatorPreset(id);
    this.#presetId = next.id;
    this.#ring = next.ring;
    this.#dayFrac = next.dayFrac;
    this.#repairedMask = next.repairedMask;
    this.#overrideMode = next.overrideMode;
    this.#overrideStrength = next.overrideStrength;
    this.#customOverride = null;
    this.#camera = { ...next.camera };
    this.#timeS = this.#computeTimeS(this.#dayFrac);
    this.#renderer?.setRing(this.#ring);
    this.#syncTargets();
  }

  setQuality(quality: Quality): void {
    if (this.#destroyed) return;
    this.#quality = quality;
    this.#renderer?.setQuality(quality);
  }

  setPlaying(playing: boolean): void {
    if (this.#destroyed) return;
    this.#playing = Boolean(playing);
  }

  setPlaybackSpeed(speed: number): void {
    if (this.#destroyed || !Number.isFinite(speed) || speed <= 0) return;
    this.#playbackSpeed = Math.min(500, speed);
  }

  setDayFrac(frac: number): void {
    if (this.#destroyed || !Number.isFinite(frac)) return;
    this.#dayFrac = floorMod(frac, 1);
    this.#timeS = this.#computeTimeS(this.#dayFrac);
    this.#syncTargets();
  }

  setRepairedMask(mask: number): void {
    if (this.#destroyed || !Number.isFinite(mask)) return;
    this.#repairedMask = mask >>> 0;
    this.#syncTargets();
  }

  setOverride(
    mode: WeatherTerminatorOverrideMode,
    strength: WeatherTerminatorOverrideStrength = this.#overrideStrength,
  ): void {
    if (this.#destroyed) return;
    this.#overrideMode = mode;
    this.#overrideStrength = strength;
    this.#customOverride = null;
    this.#syncTargets();
  }

  setDebugOverride(override: TerminatorWeatherVisualOverride | null): void {
    if (this.#destroyed) return;
    this.#customOverride = override;
    if (override?.phase === 'none') this.#overrideMode = 'none';
    else if (override?.phase === 'dawn') this.#overrideMode = 'dawn';
    else if (override?.phase === 'dusk') this.#overrideMode = 'dusk';
    else if (override === null) this.#overrideMode = 'live';
    this.#syncTargets();
  }

  orbit(deltaYawRad: number, deltaPitchRad: number): void {
    if (this.#destroyed) return;
    if (Number.isFinite(deltaYawRad)) {
      this.#camera.yaw = floorMod(this.#camera.yaw + deltaYawRad + Math.PI, Math.PI * 2) - Math.PI;
    }
    if (Number.isFinite(deltaPitchRad)) {
      this.#camera.pitch = Math.min(
        LOOK_PITCH_LIMIT_RAD,
        Math.max(-LOOK_PITCH_LIMIT_RAD, this.#camera.pitch + deltaPitchRad),
      );
    }
    this.#syncTargets();
  }

  zoom(deltaFovRad: number): void {
    if (this.#destroyed || !Number.isFinite(deltaFovRad)) return;
    this.#camera.fovRad = Math.min(2.0, Math.max(0.25, this.#camera.fovRad + deltaFovRad));
    this.#syncTargets();
  }

  setCamera(pose: Partial<WeatherTerminatorCameraPose>): void {
    if (this.#destroyed) return;
    if (pose.ts0 !== undefined && Number.isFinite(pose.ts0)) this.#camera.ts0 = pose.ts0;
    if (pose.s !== undefined && Number.isFinite(pose.s)) this.#camera.s = pose.s;
    if (pose.u !== undefined && Number.isFinite(pose.u)) this.#camera.u = pose.u;
    if (pose.h !== undefined && Number.isFinite(pose.h)) this.#camera.h = pose.h;
    if (pose.yaw !== undefined && Number.isFinite(pose.yaw)) this.#camera.yaw = pose.yaw;
    if (pose.pitch !== undefined && Number.isFinite(pose.pitch)) {
      this.#camera.pitch = Math.min(
        LOOK_PITCH_LIMIT_RAD,
        Math.max(-LOOK_PITCH_LIMIT_RAD, pose.pitch),
      );
    }
    if (pose.fovRad !== undefined && Number.isFinite(pose.fovRad)) {
      this.#camera.fovRad = Math.min(2.0, Math.max(0.25, pose.fovRad));
    }
    this.#syncTargets();
  }

  /** Advances simulation time when playing (`step` is safe with clamped dtS in Node & rAF). */
  step(dtS: number): void {
    if (this.#destroyed) return;
    if (this.#playing && Number.isFinite(dtS) && dtS > 0) {
      const clampedDt = Math.min(0.25, dtS);
      const dayS = skyDayLengthS(this.#ring);
      if (Number.isFinite(dayS) && dayS > 0) {
        const dFrac = (clampedDt * this.#playbackSpeed) / dayS;
        this.#dayFrac = floorMod(this.#dayFrac + dFrac, 1);
      }
      this.#timeS = this.#computeTimeS(this.#dayFrac);
    }
    this.#syncTargets();
  }

  /** Evaluates visual parameters & packs uniforms into pre-allocated scratch buffers. */
  packPreview(): WeatherTerminatorPreview {
    const camAbsS = absS(this.#camera);
    evaluateTerminatorVisualInto(
      this.#ring,
      Number.isFinite(camAbsS) ? camAbsS : 0,
      this.#camera.u,
      this.#camera.h,
      this.#timeS,
      false,
      this.#repairedMask,
      this.#visualScratch,
      this.#effectiveOverride(),
    );
    packTerminatorVisualUniforms(
      this.#uniformsScratch,
      this.#visualScratch,
      this.#camera.h,
      this.#timeS,
      seedToUnit(this.#ring.seed),
    );
    const wouldDraw =
      this.#visualScratch.phase !== 'none' &&
      (this.#visualScratch.mistDensity > 1e-4 ||
        this.#visualScratch.dewGlint > 1e-4 ||
        this.#visualScratch.gustLevel > 1e-4);
    return {
      phase: this.#visualScratch.phase,
      visual: this.#visualScratch,
      uniforms: this.#uniformsScratch,
      wouldDraw,
    };
  }

  /** Formats single-line HUD diagnostics without touching DOM innerHTML. */
  formatStatsText(gpuMsText = ''): string {
    const p = this.packPreview();
    const passInfo = this.#pass
      ? `drawn=${String(this.#pass.lastDrawn)} coal=${String(this.#pass.lastCoalesced)}`
      : `wouldDraw=${String(p.wouldDraw)}`;
    const gpuPart = gpuMsText ? ` | ${gpuMsText}` : '';
    return `preset=${this.#presetId} phase=${p.phase} mist=${p.visual.mistDensity.toFixed(2)} gust=${p.visual.gustLevel.toFixed(2)} mask=0x${this.#repairedMask.toString(16)} q=${this.#quality} ${passInfo}${gpuPart}`;
  }

  /** Attaches optional DOM controls & input listeners cleanly, returning a teardown function. */
  bindDomControls(bindings: WeatherTerminatorDomBindings): () => void {
    this.#cleanupDom?.();
    const removers: Array<() => void> = [];
    const on = (
      target: EventTarget | null | undefined,
      type: string,
      fn: EventListenerOrEventListenerObject,
      options?: AddEventListenerOptions,
    ): void => {
      if (!target) return;
      target.addEventListener(type, fn, options);
      removers.push(() => target.removeEventListener(type, fn, options));
    };

    const syncDom = (): void => {
      if (bindings.presetSelect) bindings.presetSelect.value = this.#presetId;
      if (bindings.overrideSelect) bindings.overrideSelect.value = this.#overrideMode;
      if (bindings.strengthSelect) bindings.strengthSelect.value = this.#overrideStrength;
      if (bindings.maskSelect) bindings.maskSelect.value = String(this.#repairedMask);
      if (bindings.dayFracInput) bindings.dayFracInput.value = this.#dayFrac.toFixed(3);
      if (bindings.qualityButton) bindings.qualityButton.textContent = `Quality: ${this.#quality}`;
      if (bindings.playButton) {
        bindings.playButton.textContent = this.#playing ? 'Animating' : 'Paused';
      }
      if (bindings.statsEl) bindings.statsEl.textContent = this.formatStatsText();
    };

    syncDom();

    on(bindings.presetSelect, 'change', () => {
      if (!bindings.presetSelect) return;
      this.applyPreset(bindings.presetSelect.value as WeatherTerminatorPresetId);
      syncDom();
    });
    on(bindings.overrideSelect, 'change', () => {
      if (!bindings.overrideSelect) return;
      this.setOverride(
        bindings.overrideSelect.value as WeatherTerminatorOverrideMode,
        this.#overrideStrength,
      );
      syncDom();
    });
    on(bindings.strengthSelect, 'change', () => {
      if (!bindings.strengthSelect) return;
      this.setOverride(
        this.#overrideMode,
        bindings.strengthSelect.value as WeatherTerminatorOverrideStrength,
      );
      syncDom();
    });
    on(bindings.maskSelect, 'change', () => {
      if (!bindings.maskSelect) return;
      this.setRepairedMask(Number(bindings.maskSelect.value) || 0);
      syncDom();
    });
    on(bindings.dayFracInput, 'input', () => {
      if (!bindings.dayFracInput) return;
      this.setDayFrac(Number(bindings.dayFracInput.value));
      syncDom();
    });
    on(bindings.qualityButton, 'click', () => {
      this.setQuality(this.#quality === 'low' ? 'high' : 'low');
      syncDom();
    });
    on(bindings.playButton, 'click', () => {
      this.setPlaying(!this.#playing);
      syncDom();
    });

    let dragging = false;
    let lastX = 0;
    let lastY = 0;
    on(bindings.pointerTarget, 'pointerdown', (rawEv) => {
      const ev = rawEv as PointerEvent;
      if (ev.button !== 0) return;
      dragging = true;
      lastX = ev.clientX;
      lastY = ev.clientY;
    });
    on(bindings.pointerTarget, 'pointermove', (rawEv) => {
      if (!dragging) return;
      const ev = rawEv as PointerEvent;
      const dx = ev.clientX - lastX;
      const dy = ev.clientY - lastY;
      lastX = ev.clientX;
      lastY = ev.clientY;
      this.orbit(dx * 0.004, -dy * 0.004);
      syncDom();
    });
    const endDrag = (): void => {
      dragging = false;
    };
    on(bindings.pointerTarget, 'pointerup', endDrag);
    on(bindings.pointerTarget, 'pointercancel', endDrag);
    on(
      bindings.pointerTarget,
      'wheel',
      (rawEv) => {
        const ev = rawEv as WheelEvent;
        if (typeof ev.preventDefault === 'function') ev.preventDefault();
        this.zoom((ev.deltaY || 0) * 0.001);
        syncDom();
      },
      { passive: false },
    );

    on(bindings.keyboardTarget, 'keydown', (rawEv) => {
      const ev = rawEv as KeyboardEvent;
      if (isEditableTarget(ev.target)) return;
      if (ev.key === ' ') {
        if (typeof ev.preventDefault === 'function') ev.preventDefault();
        this.setPlaying(!this.#playing);
        syncDom();
      } else if (ev.key === 'q' || ev.key === 'Q') {
        this.setQuality(this.#quality === 'low' ? 'high' : 'low');
        syncDom();
      } else if (ev.key === 'ArrowRight') {
        this.setDayFrac(this.#dayFrac + 0.01);
        syncDom();
      } else if (ev.key === 'ArrowLeft') {
        this.setDayFrac(this.#dayFrac - 0.01);
        syncDom();
      } else {
        const idx = Number(ev.key) - 1;
        const p = Number.isInteger(idx) ? WEATHER_TERMINATOR_WORKBENCH_PRESETS[idx] : undefined;
        if (p) {
          this.applyPreset(p.id);
          syncDom();
        }
      }
    });

    const cleanup = (): void => {
      while (removers.length > 0) removers.pop()?.();
      if (this.#cleanupDom === cleanup) this.#cleanupDom = null;
    };
    this.#cleanupDom = cleanup;
    return cleanup;
  }

  destroy(): void {
    if (this.#destroyed) return;
    this.#destroyed = true;
    this.#cleanupDom?.();
    this.#cleanupDom = null;
    this.#pass = null;
    this.#renderer = null;
    this.#view = null;
  }
}

export interface MountWeatherTerminatorWorkbenchOptions extends WeatherTerminatorQueryOptions {
  readonly canvas: HTMLCanvasElement;
  readonly bindings?: WeatherTerminatorDomBindings;
  readonly includeAtmosphere?: boolean;
  readonly includeTerrain?: boolean;
}

export interface MountedWeatherTerminatorWorkbench {
  readonly controller: WeatherTerminatorWorkbenchController;
  readonly renderer: Renderer;
  readonly view: FakeView;
  readonly ready: Promise<void>;
  destroy(): void;
}

/**
 * Mounts an interactive `TerminatorWeatherPass` WebGPU workbench onto `canvas`, wiring
 * `SkyPass` + optional `TerrainPass` + `AtmospherePass` + `Renderer`, obs hub telemetry,
 * and clean `requestAnimationFrame` lifecycle teardown.
 */
export function mountWeatherTerminatorWorkbench(
  opts: MountWeatherTerminatorWorkbenchOptions,
): MountedWeatherTerminatorWorkbench {
  const controller = new WeatherTerminatorWorkbenchController(opts);
  const view = new FakeView();
  const weatherPass = createTerminatorWeatherPass() as TerminatorWeatherPass;
  const skyPass = createSkyPass();

  const passes: PassEntry[] = [{ id: 'sky', module: { default: () => skyPass } }];
  const flags = new Set<string>(['render-sky', TERMINATOR_WEATHER_FLAG]);
  if (opts.includeTerrain !== false) {
    const terrainPass = new TerrainPass({ initialQuality: controller.quality, detail: true });
    passes.push({ id: 'terrain', module: { default: () => terrainPass } });
    flags.add('render-terrain');
  }
  if (opts.includeAtmosphere !== false) {
    const atmosPass = createAtmospherePass();
    passes.push({ id: 'atmosphere', module: { default: () => atmosPass } });
    flags.add('render-atmosphere');
  }
  passes.push({
    id: 'weather-terminator',
    module: { default: () => weatherPass, flag: TERMINATOR_WEATHER_FLAG },
  });

  initObs({ thread: 'main', dev: true });
  const latestHists = new Map<string, ObsRecord & { k: 'hist' }>();
  const hub = startHub({
    endpoint: OBS_ENDPOINT,
    ctx: {
      build: 'workbench',
      gen: controller.ring.gen,
      address: `wb:${controller.presetId}`,
      quality: controller.quality,
      gpu: '?',
      session: crypto.randomUUID(),
    },
    ports: [],
    flushMs: 500,
    telemetry: false,
    observePage: false,
  });
  hub.addSink({
    name: 'weather-terminator-wb',
    write(records) {
      for (const r of records) {
        if (r.k === 'hist') latestHists.set(r.n, r);
      }
    },
  });

  const renderer = new Renderer({
    canvas: opts.canvas,
    view,
    flags,
    passes,
    quality: controller.quality,
    readable: true,
    onPasses: controller.onPasses,
  });
  renderer.uniforms.lightFill = skyLightFill;
  renderer.setRing(controller.ring);
  controller.attachRenderer(renderer, view);
  controller.bindPass(weatherPass);

  let unbindDom: (() => void) | null = null;
  if (opts.bindings) {
    unbindDom = controller.bindDomControls(opts.bindings);
  }

  let destroyed = false;
  let rafId = 0;
  let lastTs = 0;
  const statsEl = opts.bindings?.statsEl;

  const ready = renderer.start().then(() => {
    if (destroyed) return;
    const tick = (nowMs: number): void => {
      if (destroyed) return;
      const dtS = lastTs > 0 ? (nowMs - lastTs) / 1000 : 1 / 60;
      lastTs = nowMs;
      controller.step(dtS);
      renderer.frame();
      if (statsEl) {
        const frameH = latestHists.get(frameMetric('render'));
        const gpuH = latestHists.get(gpuPassMetric('weather-terminator'));
        const metricStr = gpuH
          ? `gpu.p50=${gpuH.p50.toFixed(3)}ms`
          : frameH
            ? `frame.p50=${frameH.p50.toFixed(2)}ms`
            : '';
        statsEl.textContent = controller.formatStatsText(metricStr);
      }
      if (typeof requestAnimationFrame === 'function') {
        rafId = requestAnimationFrame(tick);
      }
    };
    if (typeof requestAnimationFrame === 'function') {
      rafId = requestAnimationFrame(tick);
    }
  });

  return {
    controller,
    renderer,
    view,
    ready,
    destroy(): void {
      if (destroyed) return;
      destroyed = true;
      if (rafId && typeof cancelAnimationFrame === 'function') {
        cancelAnimationFrame(rafId);
      }
      unbindDom?.();
      controller.destroy();
      renderer.destroy();
      hub.stop();
    },
  };
}
