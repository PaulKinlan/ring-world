// Reusable interactive WebGPU workbench controller, scene presets, camera framing, and
// headless state harness for `SignalCairnsPass` (`?flags=signal-cairns`, #1696 / #1968).
import {
  floorMod,
  type Quality,
  type RenderPass,
  type RingPos,
  type RingSpec,
  TILE_BASE_M,
  type ViewState,
} from '@arcward/core';
import { debugRing } from '../debug/ring.ts';
import { Renderer } from '../frame/renderer.ts';
import { FakeView } from '../frame/testing.ts';
import createSignalCairnsPass, {
  type SignalCairnsPass,
  type SignalCairnsSkipReason,
} from './pass.ts';
import {
  createSignalCairnPackScratch,
  type PackedSignalCairnsResult,
  packSignalCairnsInto,
  SIGNAL_BEACON_MAX_DISTANCE_M,
  SIGNAL_CAIRN_MAX_DISTANCE_M,
  SIGNAL_CAIRNS_FLAG,
  SIGNAL_CAIRNS_UNIFORM_FLOATS,
  type SignalCairnRenderInput,
} from './types.ts';

export const SIGNAL_CAIRNS_WORKBENCH_PRESETS = [
  'trail-cluster',
  'horizon-beacons',
  'seam-crossing',
  'dormant-empty',
] as const;
export type SignalCairnsWorkbenchPreset = (typeof SIGNAL_CAIRNS_WORKBENCH_PRESETS)[number];

export interface SignalCairnsPresetScene {
  readonly preset: SignalCairnsWorkbenchPreset;
  readonly description: string;
  readonly anchor: RingPos;
  readonly defaultOrbitDistM: number;
  readonly defaultYawRad: number;
  readonly defaultPitchRad: number;
  readonly defaultActive: boolean;
  readonly items: readonly SignalCairnRenderInput[];
}

export interface SignalCairnsWorkbenchQuery {
  readonly preset?: SignalCairnsWorkbenchPreset;
  readonly quality?: Quality;
  readonly active?: boolean;
  readonly reducedMotion?: boolean;
  readonly playing?: boolean;
  readonly chargeScale?: number;
  readonly scaleMultiplier?: number;
  readonly fovDeg?: number;
}

export interface SignalCairnsWorkbenchOptions {
  readonly ring?: RingSpec;
  readonly preset?: SignalCairnsWorkbenchPreset;
  readonly quality?: Quality;
  readonly active?: boolean;
  readonly reducedMotion?: boolean;
  readonly playing?: boolean;
  readonly chargeScale?: number;
  readonly scaleMultiplier?: number;
  readonly fovDeg?: number;
  readonly pass?: SignalCairnsPass | null;
}

export interface SignalCairnsWorkbenchDomOptions {
  readonly canvas?: EventTarget | null;
  readonly doc?: Document | null;
  readonly statsEl?: { textContent: string | null } | null;
}

export interface SignalCairnsWorkbenchSnapshot {
  readonly preset: SignalCairnsWorkbenchPreset;
  readonly quality: Quality;
  readonly active: boolean;
  readonly reducedMotion: boolean;
  readonly playing: boolean;
  readonly timeS: number;
  readonly chargeScale: number;
  readonly scaleMultiplier: number;
  readonly orbitYawRad: number;
  readonly orbitPitchRad: number;
  readonly orbitDistM: number;
  readonly fovRad: number;
  readonly itemCount: number;
  readonly previewVisibleCount: number;
  readonly lastSkipReason: SignalCairnsSkipReason | 'detached';
  readonly lastInstanceCount: number;
  readonly cameraPos: Readonly<RingPos>;
}

const DEG_TO_RAD = Math.PI / 180;
const MIN_ORBIT_PITCH_RAD = -1.35;
const MAX_ORBIT_PITCH_RAD = 1.35;
const MIN_ORBIT_DIST_M = 4;
const MAX_ORBIT_DIST_M = 250;

function clampFinite(value: number | undefined, lo: number, hi: number, fallback: number): number {
  if (typeof value !== 'number' || !Number.isFinite(value)) return fallback;
  return Math.max(lo, Math.min(hi, value));
}

function wrapRingPos(
  ring: Readonly<RingSpec>,
  ts0: number,
  s: number,
  u: number,
  h: number,
): RingPos {
  const tiles = Math.max(1, Math.floor(ring.circumferenceM / TILE_BASE_M));
  const extraTiles = Math.floor(s / TILE_BASE_M);
  const wrappedTs = floorMod(Math.trunc(ts0) + extraTiles, tiles);
  const wrappedS = floorMod(s, TILE_BASE_M);
  return { ts0: wrappedTs, s: wrappedS, u, h };
}

/** Parses workbench query options without touching `globalThis.location`. */
export function parseSignalCairnsWorkbenchQuery(search: string): SignalCairnsWorkbenchQuery {
  const clean = search.startsWith('?') ? search.slice(1) : search;
  const qs = new URLSearchParams(clean);
  const presetRaw = qs.get('preset');
  const preset = (SIGNAL_CAIRNS_WORKBENCH_PRESETS as readonly string[]).includes(presetRaw ?? '')
    ? (presetRaw as SignalCairnsWorkbenchPreset)
    : undefined;
  const qRaw = qs.get('quality');
  const quality: Quality | undefined =
    qRaw === 'high' ? 'high' : qRaw === 'low' ? 'low' : undefined;
  const boolParam = (key: string): boolean | undefined => {
    const val = qs.get(key);
    if (val === '1' || val === 'true') return true;
    if (val === '0' || val === 'false') return false;
    return undefined;
  };
  const numParam = (key: string): number | undefined => {
    const raw = qs.get(key);
    if (raw === null || raw.trim() === '') return undefined;
    const n = Number(raw);
    return Number.isFinite(n) ? n : undefined;
  };
  return {
    preset,
    quality,
    active: boolParam('active'),
    reducedMotion: boolParam('reduced'),
    playing: boolParam('play'),
    chargeScale: numParam('charge'),
    scaleMultiplier: numParam('scale'),
    fovDeg: numParam('fov'),
  };
}

/** Builds deterministic cairn/beacon gallery scenarios with optional charge & scale overrides. */
export function buildSignalCairnsPreset(
  preset: SignalCairnsWorkbenchPreset,
  ring: Readonly<RingSpec>,
  opts: { readonly chargeScale?: number; readonly scaleMultiplier?: number } = {},
): SignalCairnsPresetScene {
  const chargeScale = clampFinite(opts.chargeScale, 0, 1, 1);
  const scaleMul = clampFinite(opts.scaleMultiplier, 0.5, 2.5, 1);
  const clampScale = (base: number) => Math.max(0.5, Math.min(2.5, base * scaleMul));
  const clampCharge = (base: number) => Math.max(0, Math.min(1, base * chargeScale));

  if (preset === 'dormant-empty') {
    return {
      preset,
      description: 'Dormant empty benchmark state (zero-draw fast skip)',
      anchor: { ts0: 2, s: 16, u: 0, h: 1.8 },
      defaultOrbitDistM: 18,
      defaultYawRad: 0,
      defaultPitchRad: -0.08,
      defaultActive: false,
      items: [],
    };
  }

  if (preset === 'horizon-beacons') {
    const items: SignalCairnRenderInput[] = [
      {
        id: 'local-anchor-cairn',
        kind: 'cairn',
        pos: wrapRingPos(ring, 2, 24, -3, 1.5),
        charge: clampCharge(0.85),
        scale: clampScale(1.05),
        patina: 0.25,
      },
      {
        id: 'local-relay-beacon',
        kind: 'beacon',
        pos: wrapRingPos(ring, 4, 20, 6, 4),
        charge: clampCharge(0.95),
        scale: clampScale(1.1),
        patina: 0.4,
      },
      {
        id: 'ridge-beacon-8km',
        kind: 'beacon',
        pos: wrapRingPos(ring, 127, 12, -280, 140),
        charge: clampCharge(1),
        scale: clampScale(1.6),
        patina: 0.55,
      },
      {
        id: 'distant-beacon-80km',
        kind: 'beacon',
        pos: wrapRingPos(ring, 1252, 8, 900, 680),
        charge: clampCharge(1),
        scale: clampScale(2.1),
        patina: 0.72,
      },
      {
        id: 'arch-beacon-220km',
        kind: 'beacon',
        pos: wrapRingPos(ring, 3439, 32, -1600, 2200),
        charge: clampCharge(0.92),
        scale: clampScale(2.4),
        patina: 0.88,
      },
    ];
    return {
      preset,
      description: `Regional signal beacons spanning 140 m to 220 km (max=${SIGNAL_BEACON_MAX_DISTANCE_M} m)`,
      anchor: { ts0: 2, s: 12, u: 0, h: 3.2 },
      defaultOrbitDistM: 24,
      defaultYawRad: 0.04,
      defaultPitchRad: -0.02,
      defaultActive: true,
      items,
    };
  }

  if (preset === 'seam-crossing') {
    const tiles = Math.max(1, Math.floor(ring.circumferenceM / TILE_BASE_M));
    const lastTile = tiles - 1;
    const items: SignalCairnRenderInput[] = [
      {
        id: 'seam-west-cairn',
        kind: 'cairn',
        pos: { ts0: lastTile, s: 52, u: -4, h: 1.5 },
        charge: clampCharge(0.75),
        scale: clampScale(1.0),
        patina: 0.15,
      },
      {
        id: 'seam-edge-beacon',
        kind: 'beacon',
        pos: { ts0: 0, s: 2, u: 3.5, h: 2.2 },
        charge: clampCharge(1.0),
        scale: clampScale(1.25),
        patina: 0.35,
      },
      {
        id: 'seam-east-cairn',
        kind: 'cairn',
        pos: { ts0: 0, s: 18, u: -1.5, h: 1.6 },
        charge: clampCharge(0.65),
        scale: clampScale(0.92),
        patina: 0.58,
      },
      {
        id: 'seam-far-beacon',
        kind: 'beacon',
        pos: { ts0: floorMod(lastTile - 180, tiles), s: 16, u: -90, h: 28 },
        charge: clampCharge(0.9),
        scale: clampScale(1.75),
        patina: 0.82,
      },
    ];
    return {
      preset,
      description: 'Toroidal s=0 seam straddle (ts0=N-1 -> ts0=0)',
      anchor: { ts0: lastTile, s: 58, u: 0, h: 2.0 },
      defaultOrbitDistM: 18,
      defaultYawRad: 0.12,
      defaultPitchRad: -0.06,
      defaultActive: true,
      items,
    };
  }

  // Default: 'trail-cluster'
  const items: SignalCairnRenderInput[] = [];
  for (let i = 0; i < 8; i++) {
    const isBeacon = i === 3 || i === 7;
    const distAlong = 10 + i * 16;
    const offsetU = Math.sin(i * 0.72) * 5.5;
    const height = 1.5 + i * 0.25;
    items.push({
      id: `trail-${i}`,
      kind: isBeacon ? 'beacon' : 'cairn',
      pos: wrapRingPos(ring, 1, distAlong, offsetU, height),
      charge: clampCharge(isBeacon ? 0.96 : 0.45 + (i % 4) * 0.14),
      scale: clampScale(isBeacon ? 1.2 : 0.85 + (i % 3) * 0.2),
      patina: (i * 0.12) % 1,
    });
  }
  return {
    preset: 'trail-cluster',
    description: `Curving trail cairn & beacon cluster (local max=${SIGNAL_CAIRN_MAX_DISTANCE_M} m)`,
    anchor: { ts0: 1, s: 20, u: 0, h: 2.4 },
    defaultOrbitDistM: 22,
    defaultYawRad: 0.08,
    defaultPitchRad: -0.09,
    defaultActive: true,
    items,
  };
}

/**
 * Reusable interactive workbench controller for `SignalCairnsPass`.
 * Works headless in Node tests and attaches cleanly to DOM/WebGPU renderers in browsers.
 */
export class SignalCairnsWorkbenchController {
  readonly #ring: RingSpec;
  readonly #scratch = createSignalCairnPackScratch();
  readonly #packUniforms = new Float32Array(SIGNAL_CAIRNS_UNIFORM_FLOATS);
  readonly #packResult: PackedSignalCairnsResult = { instanceCount: 0 };

  #pass: SignalCairnsPass | null = null;
  #preset: SignalCairnsWorkbenchPreset;
  #quality: Quality;
  #active: boolean;
  #reducedMotion: boolean;
  #playing: boolean;
  #chargeScale: number;
  #scaleMultiplier: number;
  #orbitYawRad = 0;
  #orbitPitchRad = -0.08;
  #orbitDistM = 20;
  #fovRad: number;
  #timeS = 0;
  #scene: SignalCairnsPresetScene;
  #cleanups: Array<() => void> = [];
  #statsEl: { textContent: string | null } | null = null;
  #destroyed = false;

  constructor(options: SignalCairnsWorkbenchOptions = {}) {
    this.#ring = options.ring ?? debugRing();
    this.#preset = options.preset ?? 'trail-cluster';
    this.#quality = options.quality ?? 'low';
    this.#reducedMotion = options.reducedMotion ?? false;
    this.#playing = options.playing ?? true;
    this.#chargeScale = clampFinite(options.chargeScale, 0, 1, 1);
    this.#scaleMultiplier = clampFinite(options.scaleMultiplier, 0.5, 2.5, 1);
    this.#fovRad = clampFinite(options.fovDeg, 30, 105, 62) * DEG_TO_RAD;

    this.#scene = buildSignalCairnsPreset(this.#preset, this.#ring, {
      chargeScale: this.#chargeScale,
      scaleMultiplier: this.#scaleMultiplier,
    });
    this.#active = options.active ?? this.#scene.defaultActive;
    this.#orbitYawRad = this.#scene.defaultYawRad;
    this.#orbitPitchRad = this.#scene.defaultPitchRad;
    this.#orbitDistM = this.#scene.defaultOrbitDistM;

    if (options.pass) {
      this.attachPass(options.pass);
    }
  }

  get ring(): RingSpec {
    return this.#ring;
  }

  get scene(): SignalCairnsPresetScene {
    return this.#scene;
  }

  /** Attaches (or swaps on WebGPU device recovery) the target `SignalCairnsPass`. */
  attachPass(pass: SignalCairnsPass | null): void {
    this.#pass = pass;
    this.#syncPass();
  }

  setPreset(preset: SignalCairnsWorkbenchPreset): void {
    if (this.#destroyed) return;
    this.#preset = preset;
    this.#rebuildScene(true);
  }

  setActive(active: boolean): void {
    if (this.#destroyed) return;
    this.#active = Boolean(active);
    this.#syncPass();
  }

  setReducedMotion(reduced: boolean): void {
    if (this.#destroyed) return;
    this.#reducedMotion = Boolean(reduced);
    this.#syncPass();
  }

  setPlaying(playing: boolean): void {
    if (this.#destroyed) return;
    this.#playing = Boolean(playing);
  }

  setQuality(quality: Quality): void {
    if (this.#destroyed) return;
    this.#quality = quality;
  }

  setChargeScale(scale: number): void {
    if (this.#destroyed || !Number.isFinite(scale)) return;
    this.#chargeScale = clampFinite(scale, 0, 1, this.#chargeScale);
    this.#rebuildScene(false);
  }

  setScaleMultiplier(scale: number): void {
    if (this.#destroyed || !Number.isFinite(scale)) return;
    this.#scaleMultiplier = clampFinite(scale, 0.5, 2.5, this.#scaleMultiplier);
    this.#rebuildScene(false);
  }

  orbitBy(deltaYawRad: number, deltaPitchRad: number): void {
    if (this.#destroyed) return;
    if (Number.isFinite(deltaYawRad)) {
      this.#orbitYawRad =
        floorMod(this.#orbitYawRad + deltaYawRad + Math.PI, Math.PI * 2) - Math.PI;
    }
    if (Number.isFinite(deltaPitchRad)) {
      this.#orbitPitchRad = clampFinite(
        this.#orbitPitchRad + deltaPitchRad,
        MIN_ORBIT_PITCH_RAD,
        MAX_ORBIT_PITCH_RAD,
        this.#orbitPitchRad,
      );
    }
  }

  zoomBy(deltaDistM: number): void {
    if (this.#destroyed || !Number.isFinite(deltaDistM)) return;
    this.#orbitDistM = clampFinite(
      this.#orbitDistM + deltaDistM,
      MIN_ORBIT_DIST_M,
      MAX_ORBIT_DIST_M,
      this.#orbitDistM,
    );
  }

  resetCamera(): void {
    if (this.#destroyed) return;
    this.#orbitYawRad = this.#scene.defaultYawRad;
    this.#orbitPitchRad = this.#scene.defaultPitchRad;
    this.#orbitDistM = this.#scene.defaultOrbitDistM;
  }

  step(dtS = 1 / 60): void {
    if (this.#destroyed || !this.#playing) return;
    const dt = clampFinite(dtS, 0, 0.25, 0);
    this.#timeS += dt;
  }

  /** Computes the camera-relative `ViewState` slice suitable for `FakeView.set(...)`. */
  cameraView(): Pick<ViewState, 'ts0' | 's' | 'u' | 'h' | 'yaw' | 'pitch' | 'fovRad' | 'timeS'> {
    const a = this.#scene.anchor;
    const cosP = Math.cos(this.#orbitPitchRad);
    const backS = -Math.cos(this.#orbitYawRad) * cosP * this.#orbitDistM;
    const backU = -Math.sin(this.#orbitYawRad) * cosP * this.#orbitDistM;
    const camPos = wrapRingPos(
      this.#ring,
      a.ts0,
      a.s + backS,
      a.u + backU,
      Math.max(0.5, a.h - Math.sin(this.#orbitPitchRad) * this.#orbitDistM * 0.45),
    );
    return {
      ...camPos,
      yaw: this.#orbitYawRad,
      pitch: this.#orbitPitchRad,
      fovRad: this.#fovRad,
      timeS: this.#timeS,
    };
  }

  /** Evaluates zero-allocation CPU packing preview against current camera & pass state. */
  packPreview(): number {
    if (!this.#active || this.#scene.items.length === 0) return 0;
    const view = this.cameraView();
    const res = packSignalCairnsInto(
      this.#packUniforms,
      this.#scratch,
      this.#ring,
      view,
      view.yaw,
      view.pitch,
      view.timeS,
      [0.35, 0.72, 0.6],
      this.#ring.star.colorRGB,
      0.7,
      this.#reducedMotion,
      this.#scene.items,
      this.#packResult,
    );
    return res.instanceCount;
  }

  snapshot(): SignalCairnsWorkbenchSnapshot {
    const cam = this.cameraView();
    return {
      preset: this.#preset,
      quality: this.#quality,
      active: this.#active,
      reducedMotion: this.#reducedMotion,
      playing: this.#playing,
      timeS: this.#timeS,
      chargeScale: this.#chargeScale,
      scaleMultiplier: this.#scaleMultiplier,
      orbitYawRad: this.#orbitYawRad,
      orbitPitchRad: this.#orbitPitchRad,
      orbitDistM: this.#orbitDistM,
      fovRad: this.#fovRad,
      itemCount: this.#scene.items.length,
      previewVisibleCount: this.packPreview(),
      lastSkipReason: this.#pass ? this.#pass.lastSkipReason : 'detached',
      lastInstanceCount: this.#pass ? this.#pass.lastInstanceCount : 0,
      cameraPos: { ts0: cam.ts0, s: cam.s, u: cam.u, h: cam.h },
    };
  }

  /** Binds interactive pointer orbit, wheel zoom, and keyboard preset controls cleanly. */
  bindDomControls(opts: SignalCairnsWorkbenchDomOptions): void {
    this.#clearDomListeners();
    this.#statsEl = opts.statsEl ?? null;
    const canvas = opts.canvas;
    const doc = opts.doc;

    if (canvas) {
      let dragging = false;
      let lastX = 0;
      let lastY = 0;
      const onDown = (ev: Event) => {
        const pe = ev as PointerEvent;
        dragging = true;
        lastX = pe.clientX ?? 0;
        lastY = pe.clientY ?? 0;
      };
      const onMove = (ev: Event) => {
        if (!dragging) return;
        const pe = ev as PointerEvent;
        const dx = (pe.clientX ?? 0) - lastX;
        const dy = (pe.clientY ?? 0) - lastY;
        lastX = pe.clientX ?? 0;
        lastY = pe.clientY ?? 0;
        this.orbitBy(dx * 0.006, -dy * 0.005);
      };
      const onUp = () => {
        dragging = false;
      };
      const onWheel = (ev: Event) => {
        const we = ev as WheelEvent;
        if (typeof we.preventDefault === 'function') we.preventDefault();
        this.zoomBy((we.deltaY ?? 0) * 0.025);
      };
      canvas.addEventListener('pointerdown', onDown);
      canvas.addEventListener('pointermove', onMove);
      canvas.addEventListener('pointerup', onUp);
      canvas.addEventListener('pointercancel', onUp);
      canvas.addEventListener('wheel', onWheel, { passive: false });
      this.#cleanups.push(() => {
        canvas.removeEventListener('pointerdown', onDown);
        canvas.removeEventListener('pointermove', onMove);
        canvas.removeEventListener('pointerup', onUp);
        canvas.removeEventListener('pointercancel', onUp);
        canvas.removeEventListener('wheel', onWheel);
      });
    }

    if (doc) {
      const onKey = (ev: Event) => {
        const ke = ev as KeyboardEvent;
        if (ke.defaultPrevented) return;
        const target = ke.target as { tagName?: string; isContentEditable?: boolean } | null;
        const tag = target?.tagName?.toUpperCase();
        if (
          target?.isContentEditable ||
          tag === 'INPUT' ||
          tag === 'TEXTAREA' ||
          tag === 'SELECT'
        ) {
          return;
        }
        const idx = Number(ke.key) - 1;
        if (idx >= 0 && idx < SIGNAL_CAIRNS_WORKBENCH_PRESETS.length) {
          this.setPreset(SIGNAL_CAIRNS_WORKBENCH_PRESETS[idx] as SignalCairnsWorkbenchPreset);
        } else if (ke.code === 'Space') {
          if (typeof ke.preventDefault === 'function') ke.preventDefault();
          this.setPlaying(!this.#playing);
        } else if (ke.key === 'r' || ke.key === 'R') {
          this.resetCamera();
        }
      };
      doc.addEventListener('keydown', onKey);
      this.#cleanups.push(() => doc.removeEventListener('keydown', onKey));
    }
    this.updateStatsText();
  }

  updateStatsText(): void {
    if (!this.#statsEl) return;
    const s = this.snapshot();
    this.#statsEl.textContent = [
      `signal-cairns · ${s.preset} · ${s.quality}`,
      `active=${s.active} items=${s.itemCount} visible=${s.previewVisibleCount} drawn=${s.lastInstanceCount} skip=${s.lastSkipReason}`,
      `orbit=(${s.orbitYawRad.toFixed(2)}, ${s.orbitPitchRad.toFixed(2)}, ${s.orbitDistM.toFixed(1)}m)`,
    ].join('\n');
  }

  destroy(): void {
    this.#destroyed = true;
    this.#clearDomListeners();
    this.#statsEl = null;
    this.#pass = null;
  }

  #rebuildScene(resetOrbit: boolean): void {
    this.#scene = buildSignalCairnsPreset(this.#preset, this.#ring, {
      chargeScale: this.#chargeScale,
      scaleMultiplier: this.#scaleMultiplier,
    });
    this.#active = this.#preset === 'dormant-empty' ? false : this.#active;
    if (resetOrbit) {
      this.#active = this.#scene.defaultActive;
      this.resetCamera();
    }
    this.#syncPass();
  }

  #syncPass(): void {
    if (!this.#pass) return;
    this.#pass.setActive(this.#active);
    this.#pass.setReducedMotion(this.#reducedMotion);
    this.#pass.setCairns(this.#scene.items);
  }

  #clearDomListeners(): void {
    for (let i = 0; i < this.#cleanups.length; i++) {
      this.#cleanups[i]?.();
    }
    this.#cleanups.length = 0;
  }
}

export function createSignalCairnsWorkbenchController(
  options: SignalCairnsWorkbenchOptions = {},
): SignalCairnsWorkbenchController {
  return new SignalCairnsWorkbenchController(options);
}

export interface MountedSignalCairnsWorkbench {
  readonly controller: SignalCairnsWorkbenchController;
  readonly renderer: Renderer;
  stepFrames(count: number): void;
  destroy(): void;
}

/**
 * Mounts an isolated WebGPU `Renderer` + `SignalCairnsWorkbenchController` loop onto a canvas.
 * Handles WebGPU device recovery transparently via `onPasses`.
 */
export async function mountSignalCairnsWorkbench(opts: {
  readonly canvas: HTMLCanvasElement;
  readonly search?: string;
  readonly statsEl?: { textContent: string | null } | null;
  readonly gpu?: GPU;
}): Promise<MountedSignalCairnsWorkbench> {
  const parsed = parseSignalCairnsWorkbenchQuery(
    opts.search ?? (typeof location !== 'undefined' ? location.search : ''),
  );
  const ring = debugRing();
  const view = new FakeView();
  const controller = new SignalCairnsWorkbenchController({
    ring,
    preset: parsed.preset,
    quality: parsed.quality,
    active: parsed.active,
    reducedMotion: parsed.reducedMotion,
    playing: parsed.playing,
    chargeScale: parsed.chargeScale,
    scaleMultiplier: parsed.scaleMultiplier,
    fovDeg: parsed.fovDeg,
  });

  const renderer = new Renderer({
    canvas: opts.canvas,
    view,
    gpu: opts.gpu,
    quality: controller.snapshot().quality,
    flags: new Set([SIGNAL_CAIRNS_FLAG]),
    readable: true,
    passes: [{ id: 'signal-cairns', module: { default: createSignalCairnsPass } }],
    onPasses: (passes: readonly RenderPass[]) => {
      const pass = passes.find((p): p is SignalCairnsPass => p.name === 'signal-cairns') ?? null;
      controller.attachPass(pass);
    },
  });

  controller.bindDomControls({
    canvas: opts.canvas,
    doc: typeof document !== 'undefined' ? document : null,
    statsEl: opts.statsEl,
  });
  renderer.setRing(ring);
  view.set(controller.cameraView(), true);
  await renderer.start();

  let rafId = 0;
  let stopped = false;
  const tick = () => {
    if (stopped) return;
    controller.step(1 / 60);
    view.set(controller.cameraView(), true);
    renderer.frame();
    controller.updateStatsText();
    if (typeof requestAnimationFrame === 'function') {
      rafId = requestAnimationFrame(tick);
    }
  };
  if (typeof requestAnimationFrame === 'function') {
    rafId = requestAnimationFrame(tick);
  }

  return {
    controller,
    renderer,
    stepFrames(count: number) {
      const n = Math.max(0, Math.min(240, Math.floor(count)));
      for (let i = 0; i < n; i++) {
        controller.step(1 / 60);
        view.set(controller.cameraView(), true);
        renderer.frame();
      }
      controller.updateStatsText();
    },
    destroy() {
      stopped = true;
      if (rafId && typeof cancelAnimationFrame === 'function') {
        cancelAnimationFrame(rafId);
      }
      controller.destroy();
      renderer.destroy();
    },
  };
}
