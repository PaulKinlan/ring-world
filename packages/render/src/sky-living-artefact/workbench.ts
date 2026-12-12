// Reusable interactive WebGPU workbench controller for `SkyLivingArtefactPass`
// (`?flags=sky-living-artefact-signals`, #180, #1642, #2008). Pure-Node importable (`0`
// top-level DOM globals), zero per-frame scratch allocations, and zero `innerHTML` usage.
import {
  type Condition,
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
import { initObs, startHub } from '@arcward/obs';
import { debugRing } from '../debug/ring.ts';
import type { PassEntry } from '../frame/passes.ts';
import { Renderer } from '../frame/renderer.ts';
import { FakeView } from '../frame/testing.ts';
import { skyLightFill } from '../sky/light-compat.ts';
import { createSkyPass } from '../sky/pass.ts';
import {
  createCameraFrustumBasis,
  fillCameraFrustumBasis,
  projectConeNdcBounds,
} from '../sky-delighters/bounds.ts';
import createSkyLivingArtefactPass, {
  flag as SKY_LIVING_ARTEFACT_FLAG,
  type SkyLivingArtefactPass,
} from './pass.ts';
import {
  createSignalPools,
  evaluateSignalsInto,
  MAX_ENVELOPE_HZ,
  MAX_SIGNAL_QUADS,
  type SignalPools,
} from './schedule.ts';

export type SkyLivingArtefactPresetId =
  | 'wrecked-squares'
  | 'failing-vents'
  | 'fault-discharge'
  | 'weathered-quiet'
  | 'pristine-skip';

export type SkyLivingArtefactFocusKind = 'auto' | 'thruster' | 'vent' | 'beacon' | 'fault';

export interface SkyLivingArtefactCameraPose {
  ts0: number;
  s: number;
  u: number;
  h: number;
  yaw: number;
  pitch: number;
  fovRad: number;
}

export interface SkyLivingArtefactPresetInfo {
  readonly id: SkyLivingArtefactPresetId;
  readonly label: string;
  readonly summary: string;
  readonly ring: RingSpec;
  readonly conditionOverride: Condition | null;
  readonly focusKind: SkyLivingArtefactFocusKind;
  readonly sampleTimeS: number;
  readonly camera: Readonly<SkyLivingArtefactCameraPose>;
}

function makeArtefactRing(condition: Condition, lightKind: 'squares' | 'artificial'): RingSpec {
  const base = debugRing();
  if (lightKind === 'artificial') {
    return {
      ...base,
      name: `artefact-artificial-${condition}`,
      seed: 8018377477595250805n,
      condition,
      light: {
        kind: 'artificial',
        artificial: {
          kind: 'track-sun',
          dayLengthS: 3_600,
          phase: 0,
          condition: condition === 'wrecked' ? 0.2 : condition === 'failing' ? 0.5 : 1,
        },
      },
    };
  }
  return {
    ...base,
    name: `artefact-squares-${condition}`,
    seed: 5659365706050884342n,
    condition,
    light: {
      kind: 'squares',
      plates: {
        count: 20,
        plateRadiusM: base.radiusM * 0.24,
        angularLength: Math.PI / 20,
        periodS: 86_400,
        phase: 0,
      },
    },
  };
}

function aimPoseAtSignal(
  ring: RingSpec,
  basePose: Omit<SkyLivingArtefactCameraPose, 'yaw' | 'pitch'>,
  timeS: number,
  focusKind: SkyLivingArtefactFocusKind,
  conditionOverride: Condition | undefined,
): SkyLivingArtefactCameraPose {
  const pools = createSignalPools();
  evaluateSignalsInto(
    ring,
    basePose.ts0,
    basePose.s,
    basePose.u,
    basePose.h,
    timeS,
    pools,
    false,
    conditionOverride,
  );
  const pick = pickSignalDirection(pools, focusKind);
  if (!pick) {
    return { ...basePose, yaw: 0, pitch: 0.45 };
  }
  return {
    ...basePose,
    yaw: Math.atan2(pick.dirY, pick.dirX),
    pitch: Math.asin(Math.min(0.95, Math.max(-0.95, pick.dirZ))),
  };
}

function pickSignalDirection(
  pools: SignalPools,
  focusKind: SkyLivingArtefactFocusKind,
): { readonly dirX: number; readonly dirY: number; readonly dirZ: number } | undefined {
  if (focusKind === 'thruster') return pools.thrusters[0];
  if (focusKind === 'vent') return pools.vents[0];
  if (focusKind === 'beacon') return pools.beacons[0];
  if (focusKind === 'fault') return pools.faults[0];
  return pools.beacons[0] ?? pools.vents[0] ?? pools.thrusters[0] ?? pools.faults[0];
}

function createArtefactPresets(): Readonly<
  Record<SkyLivingArtefactPresetId, SkyLivingArtefactPresetInfo>
> {
  const wreckedSq = makeArtefactRing('wrecked', 'squares');
  const failingSq = makeArtefactRing('failing', 'squares');
  const wreckedArt = makeArtefactRing('wrecked', 'artificial');
  const weatheredSq = makeArtefactRing('weathered', 'squares');
  const pristineSq = makeArtefactRing('pristine', 'squares');
  const baseOrigin = { ts0: 0, s: 0, u: 0, h: 20, fovRad: 1.15 };
  return {
    'wrecked-squares': {
      id: 'wrecked-squares',
      label: 'Wrecked ring signals',
      summary: 'All 4 signal families active (thrusters, rim vents, arch beacons & faults).',
      ring: wreckedSq,
      conditionOverride: null,
      focusKind: 'auto',
      sampleTimeS: 3.5,
      camera: aimPoseAtSignal(wreckedSq, baseOrigin, 3.5, 'auto', undefined),
    },
    'failing-vents': {
      id: 'failing-vents',
      label: 'Failing rim vents',
      summary: 'Rim-wall atmospheric venting plumes and failing station-keeping thrusters.',
      ring: failingSq,
      conditionOverride: null,
      focusKind: 'vent',
      sampleTimeS: 3.5,
      camera: aimPoseAtSignal(failingSq, baseOrigin, 3.5, 'vent', undefined),
    },
    'fault-discharge': {
      id: 'fault-discharge',
      label: 'Artificial fault arcs',
      summary: 'Damaged track-sun artificial ring emitting amber/blue-white fault wisps.',
      ring: wreckedArt,
      conditionOverride: null,
      focusKind: 'fault',
      sampleTimeS: 3.5,
      camera: aimPoseAtSignal(wreckedArt, baseOrigin, 3.5, 'fault', undefined),
    },
    'weathered-quiet': {
      id: 'weathered-quiet',
      label: 'Weathered sparse pulse',
      summary: 'Gentle weathered maintenance beacons & thrusters (`vents=0`, `gain=0.45`).',
      ring: weatheredSq,
      conditionOverride: null,
      focusKind: 'thruster',
      sampleTimeS: 3.5,
      camera: aimPoseAtSignal(weatheredSq, baseOrigin, 3.5, 'thruster', undefined),
    },
    'pristine-skip': {
      id: 'pristine-skip',
      label: 'Pristine 0-draw skip',
      summary: 'Intact ring verifying exact early-exit skip (`lastDrawCalls=0`).',
      ring: pristineSq,
      conditionOverride: null,
      focusKind: 'auto',
      sampleTimeS: 3.5,
      camera: { ...baseOrigin, yaw: 0, pitch: 0.45 },
    },
  };
}

export const SKY_LIVING_ARTEFACT_WORKBENCH_PRESETS: readonly SkyLivingArtefactPresetInfo[] =
  Object.values(createArtefactPresets());

/** Returns a fresh immutable preset descriptor (`'wrecked-squares'` default). */
export function buildSkyLivingArtefactPreset(
  id: SkyLivingArtefactPresetId = 'wrecked-squares',
): SkyLivingArtefactPresetInfo {
  const presets = createArtefactPresets();
  const chosen = presets[id] ?? presets['wrecked-squares'];
  return {
    ...chosen,
    camera: { ...chosen.camera },
  };
}

export interface SkyLivingArtefactQueryOptions {
  preset?: SkyLivingArtefactPresetId;
  conditionOverride?: Condition | null;
  focusKind?: SkyLivingArtefactFocusKind;
  quality?: Quality;
  playing?: boolean;
  timeS?: number;
  fovRad?: number;
}

const VALID_ARTEFACT_PRESETS = new Set<string>(
  SKY_LIVING_ARTEFACT_WORKBENCH_PRESETS.map((p) => p.id),
);
const VALID_CONDITIONS = new Set<string>(['pristine', 'weathered', 'failing', 'wrecked']);
const VALID_FOCUS = new Set<string>(['auto', 'thruster', 'vent', 'beacon', 'fault']);

/** Parses `?preset=&condition=&focus=&quality=&play=&t=&fov=` query arguments cleanly. */
export function parseSkyLivingArtefactWorkbenchQuery(
  search: string,
): SkyLivingArtefactQueryOptions {
  const q = new URLSearchParams(search.startsWith('?') ? search.slice(1) : search);
  const out: SkyLivingArtefactQueryOptions = {};
  const preset = q.get('preset');
  if (preset && VALID_ARTEFACT_PRESETS.has(preset)) {
    out.preset = preset as SkyLivingArtefactPresetId;
  }
  const cond = q.get('condition');
  if (cond === 'none') out.conditionOverride = null;
  else if (cond && VALID_CONDITIONS.has(cond)) out.conditionOverride = cond as Condition;
  const focus = q.get('focus');
  if (focus && VALID_FOCUS.has(focus)) out.focusKind = focus as SkyLivingArtefactFocusKind;
  const quality = q.get('quality');
  if (quality === 'high' || quality === 'low') out.quality = quality;
  if (q.has('play')) out.playing = q.get('play') !== '0';
  const t = Number(q.get('t'));
  if (q.has('t') && Number.isFinite(t)) out.timeS = Math.max(0, t);
  const fov = Number(q.get('fov'));
  if (q.has('fov') && Number.isFinite(fov)) {
    out.fovRad = Math.min(2.0, Math.max(0.25, fov));
  }
  return out;
}

export interface SkyLivingArtefactPreview {
  readonly effectiveCondition: Condition;
  readonly activeTotal: number;
  readonly visibleCount: number;
  readonly counts: {
    readonly thrusters: number;
    readonly vents: number;
    readonly beacons: number;
    readonly faults: number;
  };
  readonly maxEnvelopeHz: number;
  readonly wouldDraw: boolean;
}

export interface SkyLivingArtefactDomBindings {
  readonly pointerTarget?: EventTarget;
  readonly keyboardTarget?: EventTarget;
  readonly presetSelect?: HTMLSelectElement | null;
  readonly conditionSelect?: HTMLSelectElement | null;
  readonly focusSelect?: HTMLSelectElement | null;
  readonly aimButton?: HTMLButtonElement | null;
  readonly qualityButton?: HTMLButtonElement | null;
  readonly playButton?: HTMLButtonElement | null;
  readonly statsEl?: HTMLElement | null;
}

export interface SkyLivingArtefactControllerOptions extends SkyLivingArtefactQueryOptions {
  readonly pass?: SkyLivingArtefactPass | null;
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

/**
 * Interactive standalone workbench controller for `SkyLivingArtefactPass`.
 * Manages ring condition overrides, signal target aiming (`thruster`/`vent`/`beacon`/`fault`),
 * orbit/zoom camera state, WebGPU recovery (`onPasses`), CPU preview evaluation, and teardown.
 */
export class SkyLivingArtefactWorkbenchController {
  #presetId: SkyLivingArtefactPresetId;
  #ring: RingSpec;
  #conditionOverride: Condition | null;
  #focusKind: SkyLivingArtefactFocusKind;
  #quality: Quality;
  #playing: boolean;
  #playbackSpeed = 1;
  #timeS: number;
  #camera: SkyLivingArtefactCameraPose;

  #pass: SkyLivingArtefactPass | null = null;
  #renderer: Renderer | null = null;
  #view: FakeView | null = null;
  #destroyed = false;
  #cleanupDom: (() => void) | null = null;

  readonly #pools = createSignalPools();
  readonly #frustum = createCameraFrustumBasis();
  readonly #ndcScratch = new Float32Array(12);

  constructor(opts: SkyLivingArtefactControllerOptions = {}) {
    const initial = buildSkyLivingArtefactPreset(opts.preset ?? 'wrecked-squares');
    this.#presetId = initial.id;
    this.#ring = initial.ring;
    this.#conditionOverride =
      opts.conditionOverride !== undefined ? opts.conditionOverride : initial.conditionOverride;
    this.#focusKind = opts.focusKind ?? initial.focusKind;
    this.#quality = opts.quality ?? 'high';
    this.#playing = opts.playing ?? true;
    this.#timeS = opts.timeS ?? initial.sampleTimeS;
    this.#camera = {
      ...initial.camera,
      fovRad: opts.fovRad ?? initial.camera.fovRad,
    };
    this.#pass = opts.pass ?? null;
    this.#renderer = opts.renderer ?? null;
    this.#view = opts.view ?? null;
    this.#syncTargets();
  }

  #syncTargets(): void {
    if (this.#pass) {
      this.#pass.setDebugOverride(
        this.#conditionOverride ? { condition: this.#conditionOverride } : null,
      );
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

  get presetId(): SkyLivingArtefactPresetId {
    return this.#presetId;
  }

  get ring(): RingSpec {
    return this.#ring;
  }

  get conditionOverride(): Condition | null {
    return this.#conditionOverride;
  }

  get focusKind(): SkyLivingArtefactFocusKind {
    return this.#focusKind;
  }

  get quality(): Quality {
    return this.#quality;
  }

  get playing(): boolean {
    return this.#playing;
  }

  get timeS(): number {
    return this.#timeS;
  }

  get camera(): Readonly<SkyLivingArtefactCameraPose> {
    return { ...this.#camera };
  }

  bindPass(pass: SkyLivingArtefactPass | null): void {
    if (this.#destroyed) return;
    this.#pass = pass;
    this.#syncTargets();
  }

  /** Hook for `Renderer` WebGPU recovery replay (`onPasses`). */
  onPasses = (passes: readonly RenderPass[]): void => {
    if (this.#destroyed) return;
    const found = passes.find((p) => p.name === 'sky-living-artefact');
    if (found) {
      this.bindPass(found as SkyLivingArtefactPass);
    }
  };

  attachRenderer(renderer: Renderer | null, view: FakeView | null = this.#view): void {
    if (this.#destroyed) return;
    this.#renderer = renderer;
    this.#view = view;
    this.#syncTargets();
  }

  applyPreset(id: SkyLivingArtefactPresetId): void {
    if (this.#destroyed) return;
    const next = buildSkyLivingArtefactPreset(id);
    this.#presetId = next.id;
    this.#ring = next.ring;
    this.#conditionOverride = next.conditionOverride;
    this.#focusKind = next.focusKind;
    this.#timeS = next.sampleTimeS;
    this.#camera = { ...next.camera };
    this.#renderer?.setRing(this.#ring);
    this.#syncTargets();
  }

  setConditionOverride(condition: Condition | null): void {
    if (this.#destroyed) return;
    this.#conditionOverride = condition;
    this.#syncTargets();
  }

  setFocusKind(focus: SkyLivingArtefactFocusKind): void {
    if (this.#destroyed) return;
    this.#focusKind = focus;
  }

  /** Aims the camera yaw/pitch directly at the first active scheduled signal matching `kind`. */
  aimAtSignal(kind: SkyLivingArtefactFocusKind = this.#focusKind): boolean {
    if (this.#destroyed) return false;
    this.#focusKind = kind;
    evaluateSignalsInto(
      this.#ring,
      this.#camera.ts0,
      this.#camera.s,
      this.#camera.u,
      this.#camera.h,
      this.#timeS,
      this.#pools,
      false,
      this.#conditionOverride ?? undefined,
    );
    const sig = pickSignalDirection(this.#pools, kind);
    if (
      !sig ||
      !Number.isFinite(sig.dirX) ||
      !Number.isFinite(sig.dirY) ||
      !Number.isFinite(sig.dirZ)
    ) {
      return false;
    }
    this.#camera.yaw = Math.atan2(sig.dirY, sig.dirX);
    this.#camera.pitch = Math.min(
      LOOK_PITCH_LIMIT_RAD,
      Math.max(-LOOK_PITCH_LIMIT_RAD, Math.asin(Math.min(0.95, Math.max(-0.95, sig.dirZ)))),
    );
    this.#syncTargets();
    return true;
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
    this.#playbackSpeed = Math.min(200, speed);
  }

  setTimeS(timeS: number): void {
    if (this.#destroyed || !Number.isFinite(timeS)) return;
    this.#timeS = Math.max(0, timeS);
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

  setCamera(pose: Partial<SkyLivingArtefactCameraPose>): void {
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

  /** Advances signal simulation clock when playing (`dtS` guarded against NaN/spikes). */
  step(dtS: number): void {
    if (this.#destroyed) return;
    if (this.#playing && Number.isFinite(dtS) && dtS > 0) {
      this.#timeS += Math.min(0.25, dtS) * this.#playbackSpeed;
    }
    this.#syncTargets();
  }

  /** Evaluates active signal pools and frustum projection counts without allocating per frame. */
  packPreview(fbWidth = 1280, fbHeight = 720): SkyLivingArtefactPreview {
    const effectiveCondition = this.#conditionOverride ?? this.#ring.condition;
    const activeTotal = evaluateSignalsInto(
      this.#ring,
      this.#camera.ts0,
      this.#camera.s,
      this.#camera.u,
      this.#camera.h,
      this.#timeS,
      this.#pools,
      false,
      this.#conditionOverride ?? undefined,
    );

    let visibleCount = 0;
    const validView =
      activeTotal > 0 &&
      fillCameraFrustumBasis(
        this.#camera.yaw,
        this.#camera.pitch,
        this.#camera.fovRad,
        fbWidth,
        fbHeight,
        this.#frustum,
      );

    if (validView) {
      const checkSlot = (
        active: boolean,
        dirX: number,
        dirY: number,
        dirZ: number,
        coneRad: number,
      ): void => {
        if (!active || visibleCount >= MAX_SIGNAL_QUADS) return;
        if (projectConeNdcBounds(this.#frustum, dirX, dirY, dirZ, coneRad, this.#ndcScratch, 0)) {
          visibleCount++;
        }
      };
      for (let i = 0; i < this.#pools.thrusterCount; i++) {
        const s = this.#pools.thrusters[i];
        if (s && Math.max(s.r, s.g, s.b) > 0.001) {
          checkSlot(
            s.active,
            s.dirX,
            s.dirY,
            s.dirZ,
            Math.min(s.angularRadiusRad * 3.2 + 0.015, 0.45) + 0.01,
          );
        }
      }
      for (let i = 0; i < this.#pools.ventCount; i++) {
        const v = this.#pools.vents[i];
        if (v && Math.max(v.r, v.g, v.b) > 0.001) {
          checkSlot(
            v.active,
            v.dirX,
            v.dirY,
            v.dirZ,
            Math.min(v.angularRadiusRad * 3.0 + 0.025, 0.55) + 0.015,
          );
        }
      }
      for (let i = 0; i < this.#pools.beaconCount; i++) {
        const b = this.#pools.beacons[i];
        if (b && Math.max(b.r, b.g, b.b) > 0.001) {
          checkSlot(
            b.active,
            b.dirX,
            b.dirY,
            b.dirZ,
            Math.min(b.angularRadiusRad * 2.8 + 0.012, 0.25) + 0.01,
          );
        }
      }
      for (let i = 0; i < this.#pools.faultCount; i++) {
        const f = this.#pools.faults[i];
        if (f && Math.max(f.r, f.g, f.b) > 0.001) {
          checkSlot(
            f.active,
            f.dirX,
            f.dirY,
            f.dirZ,
            Math.min(f.angularRadiusRad * 3.1 + 0.02, 0.35) + 0.01,
          );
        }
      }
    }

    return {
      effectiveCondition,
      activeTotal,
      visibleCount,
      counts: {
        thrusters: this.#pools.thrusterCount,
        vents: this.#pools.ventCount,
        beacons: this.#pools.beaconCount,
        faults: this.#pools.faultCount,
      },
      maxEnvelopeHz: MAX_ENVELOPE_HZ,
      wouldDraw: visibleCount > 0,
    };
  }

  /** Formats single-line HUD diagnostics without touching DOM innerHTML. */
  formatStatsText(gpuMsText = ''): string {
    const p = this.packPreview();
    const drawInfo = this.#pass
      ? `draws=${String(this.#pass.lastDrawCalls)}`
      : `visible=${String(p.visibleCount)}`;
    const gpuPart = gpuMsText ? ` | ${gpuMsText}` : '';
    return `preset=${this.#presetId} cond=${p.effectiveCondition} T:${p.counts.thrusters} V:${p.counts.vents} B:${p.counts.beacons} F:${p.counts.faults} ${drawInfo} hz<=${p.maxEnvelopeHz}${gpuPart}`;
  }

  /** Attaches optional DOM controls & listeners cleanly, returning a teardown function. */
  bindDomControls(bindings: SkyLivingArtefactDomBindings): () => void {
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
      if (bindings.conditionSelect) {
        bindings.conditionSelect.value = this.#conditionOverride ?? 'none';
      }
      if (bindings.focusSelect) bindings.focusSelect.value = this.#focusKind;
      if (bindings.qualityButton) bindings.qualityButton.textContent = `Quality: ${this.#quality}`;
      if (bindings.playButton) {
        bindings.playButton.textContent = this.#playing ? 'Animating' : 'Paused';
      }
      if (bindings.statsEl) bindings.statsEl.textContent = this.formatStatsText();
    };

    syncDom();

    on(bindings.presetSelect, 'change', () => {
      if (!bindings.presetSelect) return;
      this.applyPreset(bindings.presetSelect.value as SkyLivingArtefactPresetId);
      syncDom();
    });
    on(bindings.conditionSelect, 'change', () => {
      if (!bindings.conditionSelect) return;
      const val = bindings.conditionSelect.value;
      this.setConditionOverride(val === 'none' ? null : (val as Condition));
      syncDom();
    });
    on(bindings.focusSelect, 'change', () => {
      if (!bindings.focusSelect) return;
      this.aimAtSignal(bindings.focusSelect.value as SkyLivingArtefactFocusKind);
      syncDom();
    });
    on(bindings.aimButton, 'click', () => {
      this.aimAtSignal(this.#focusKind);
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
      } else if (ev.key === 'a' || ev.key === 'A') {
        this.aimAtSignal(this.#focusKind);
        syncDom();
      } else {
        const idx = Number(ev.key) - 1;
        const p = Number.isInteger(idx) ? SKY_LIVING_ARTEFACT_WORKBENCH_PRESETS[idx] : undefined;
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

export interface MountSkyLivingArtefactWorkbenchOptions extends SkyLivingArtefactQueryOptions {
  readonly canvas: HTMLCanvasElement;
  readonly bindings?: SkyLivingArtefactDomBindings;
}

export interface MountedSkyLivingArtefactWorkbench {
  readonly controller: SkyLivingArtefactWorkbenchController;
  readonly renderer: Renderer;
  readonly view: FakeView;
  readonly ready: Promise<void>;
  destroy(): void;
}

/**
 * Mounts an interactive `SkyLivingArtefactPass` WebGPU workbench onto `canvas`, wiring
 * `SkyPass` + `Renderer`, obs telemetry, WebGPU recovery replay, and clean rAF teardown.
 */
export function mountSkyLivingArtefactWorkbench(
  opts: MountSkyLivingArtefactWorkbenchOptions,
): MountedSkyLivingArtefactWorkbench {
  const controller = new SkyLivingArtefactWorkbenchController(opts);
  const view = new FakeView();
  const skyPass = createSkyPass();
  const artefactPass = createSkyLivingArtefactPass() as SkyLivingArtefactPass;

  const passes: PassEntry[] = [
    { id: 'sky', module: { default: () => skyPass } },
    {
      id: 'sky-living-artefact',
      module: { default: () => artefactPass, flag: SKY_LIVING_ARTEFACT_FLAG },
    },
  ];
  const flags = new Set<string>(['render-sky', SKY_LIVING_ARTEFACT_FLAG]);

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
    name: 'sky-living-artefact-wb',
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
  controller.bindPass(artefactPass);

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
        const gpuH = latestHists.get(gpuPassMetric('sky-living-artefact'));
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
