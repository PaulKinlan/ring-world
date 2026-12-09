// Reusable interactive WebGPU workbench controller, timbre/cadence presets, camera framing,
// and headless state harness for `EchoStonesPass` (`?flags=echo-stones`, Refs #193 / #1720 / #1968).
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
import { createEchoStonesPass, type EchoStonesPass, type EchoStonesPassStats } from './pass.ts';
import {
  createEchoStonePackScratch,
  ECHO_CADENCES,
  ECHO_STONE_DRAW_DISTANCE_M,
  ECHO_STONES_FLAG,
  ECHO_TIMBRES,
  type EchoCadence,
  type EchoStoneRenderItem,
  type EchoTimbre,
  MAX_VISIBLE_ECHO_STONES,
  packVisibleEchoStonesInto,
} from './types.ts';

export const ECHO_STONES_WORKBENCH_PRESETS = [
  'timbre-quartet',
  'cadence-showcase',
  'seam-sanctuary',
  'weathering-gallery',
] as const;
export type EchoStonesWorkbenchPreset = (typeof ECHO_STONES_WORKBENCH_PRESETS)[number];
export type EchoTimbreFilter = EchoTimbre | 'all';

export interface EchoStonesPresetScene {
  readonly preset: EchoStonesWorkbenchPreset;
  readonly description: string;
  readonly anchor: RingPos;
  readonly defaultOrbitDistM: number;
  readonly defaultYawRad: number;
  readonly defaultPitchRad: number;
  readonly items: readonly EchoStoneRenderItem[];
}

export interface EchoStonesWorkbenchQuery {
  readonly preset?: EchoStonesWorkbenchPreset;
  readonly quality?: Quality;
  readonly timbreFilter?: EchoTimbreFilter;
  readonly cadenceOverride?: EchoCadence;
  readonly activation?: number;
  readonly patinaOverride?: number;
  readonly drawDistanceM?: number;
  readonly reducedMotion?: boolean;
  readonly playing?: boolean;
  readonly fovDeg?: number;
}

export interface EchoStonesWorkbenchOptions {
  readonly ring?: RingSpec;
  readonly preset?: EchoStonesWorkbenchPreset;
  readonly quality?: Quality;
  readonly timbreFilter?: EchoTimbreFilter;
  readonly cadenceOverride?: EchoCadence | null;
  readonly activation?: number | null;
  readonly patinaOverride?: number | null;
  readonly drawDistanceM?: number;
  readonly reducedMotion?: boolean;
  readonly playing?: boolean;
  readonly fovDeg?: number;
  readonly pass?: EchoStonesPass | null;
}

export interface EchoStonesWorkbenchDomOptions {
  readonly canvas?: EventTarget | null;
  readonly doc?: Document | null;
  readonly statsEl?: { textContent: string | null } | null;
}

export interface EchoStonesWorkbenchSnapshot {
  readonly preset: EchoStonesWorkbenchPreset;
  readonly quality: Quality;
  readonly timbreFilter: EchoTimbreFilter;
  readonly cadenceOverride: EchoCadence | null;
  readonly activation: number | null;
  readonly patinaOverride: number | null;
  readonly drawDistanceM: number;
  readonly reducedMotion: boolean;
  readonly playing: boolean;
  readonly timeS: number;
  readonly orbitYawRad: number;
  readonly orbitPitchRad: number;
  readonly orbitDistM: number;
  readonly fovRad: number;
  readonly sourceItemCount: number;
  readonly activeItemCount: number;
  readonly previewVisibleCount: number;
  readonly passStats: EchoStonesPassStats | null;
  readonly cameraPos: Readonly<RingPos>;
}

const DEG_TO_RAD = Math.PI / 180;
const MIN_DRAW_DISTANCE_M = 40;
const MAX_DRAW_DISTANCE_M = 400;
const MIN_ORBIT_PITCH_RAD = -1.35;
const MAX_ORBIT_PITCH_RAD = 1.35;
const MIN_ORBIT_DIST_M = 4;
const MAX_ORBIT_DIST_M = 180;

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
  return {
    ts0: floorMod(Math.trunc(ts0) + extraTiles, tiles),
    s: floorMod(s, TILE_BASE_M),
    u,
    h,
  };
}

/** Parses Echo-Stones workbench query options without touching `globalThis.location`. */
export function parseEchoStonesWorkbenchQuery(search: string): EchoStonesWorkbenchQuery {
  const clean = search.startsWith('?') ? search.slice(1) : search;
  const qs = new URLSearchParams(clean);
  const presetRaw = qs.get('preset');
  const preset = (ECHO_STONES_WORKBENCH_PRESETS as readonly string[]).includes(presetRaw ?? '')
    ? (presetRaw as EchoStonesWorkbenchPreset)
    : undefined;
  const qRaw = qs.get('quality');
  const quality: Quality | undefined =
    qRaw === 'high' ? 'high' : qRaw === 'low' ? 'low' : undefined;
  const timbreRaw = qs.get('timbre');
  const timbreFilter: EchoTimbreFilter | undefined =
    timbreRaw === 'all' || (ECHO_TIMBRES as readonly string[]).includes(timbreRaw ?? '')
      ? (timbreRaw as EchoTimbreFilter)
      : undefined;
  const cadenceRaw = qs.get('cadence');
  const cadenceOverride = (ECHO_CADENCES as readonly string[]).includes(cadenceRaw ?? '')
    ? (cadenceRaw as EchoCadence)
    : undefined;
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
    timbreFilter,
    cadenceOverride,
    activation: numParam('activation'),
    patinaOverride: numParam('patina'),
    drawDistanceM: numParam('dist'),
    reducedMotion: boolParam('reduced'),
    playing: boolParam('play'),
    fovDeg: numParam('fov'),
  };
}

/** Builds deterministic Echo-Stones workbench scenes across timbres, cadences, seams, and patina. */
export function buildEchoStonesPreset(
  preset: EchoStonesWorkbenchPreset,
  ring: Readonly<RingSpec>,
): EchoStonesPresetScene {
  if (preset === 'cadence-showcase') {
    const items: EchoStoneRenderItem[] = ECHO_CADENCES.map((cadence, i) => {
      const angle = ((i - (ECHO_CADENCES.length - 1) * 0.5) / ECHO_CADENCES.length) * 1.65;
      const dist = 12;
      return {
        pos: wrapRingPos(ring, 1, 24 + Math.cos(angle) * dist, Math.sin(angle) * dist, 1.5),
        normal: [0, 1, 0],
        timbre: ECHO_TIMBRES[i % ECHO_TIMBRES.length] as EchoTimbre,
        cadence,
        patina: 0.22 + i * 0.08,
        activation: 0.25 + ((i * 0.16) % 0.75),
        scale: 0.95 + (i % 3) * 0.15,
        seed: (i + 1) * 0.17,
      };
    });
    return {
      preset,
      description: 'All 6 harmonic cadences fanned in an acoustic semicircle',
      anchor: { ts0: 1, s: 24, u: 0, h: 2.3 },
      defaultOrbitDistM: 18,
      defaultYawRad: 0,
      defaultPitchRad: -0.1,
      items,
    };
  }

  if (preset === 'seam-sanctuary') {
    const tiles = Math.max(1, Math.floor(ring.circumferenceM / TILE_BASE_M));
    const lastTile = tiles - 1;
    const items: EchoStoneRenderItem[] = [
      {
        pos: { ts0: lastTile, s: 56, u: -4.2, h: 1.5 },
        normal: [-0.14, 0.98, 0.1],
        timbre: 'crystal',
        cadence: 'beacon',
        patina: 0.2,
        activation: 0.85,
        scale: 1.1,
        seed: 0.13,
      },
      {
        pos: { ts0: lastTile, s: 61.5, u: 3.8, h: 1.5 },
        normal: [0.12, 0.99, -0.08],
        timbre: 'brass',
        cadence: 'welcome',
        patina: 0.35,
        activation: 0.72,
        scale: 1.05,
        seed: 0.37,
      },
      {
        pos: { ts0: 0, s: 2.5, u: -2.6, h: 1.5 },
        normal: [0.05, 0.99, 0.1],
        timbre: 'basalt',
        cadence: 'wonder',
        patina: 0.65,
        activation: 0.95,
        scale: 1.25,
        seed: 0.61,
      },
      {
        pos: { ts0: 0, s: 8.0, u: 4.5, h: 1.5 },
        normal: [-0.08, 0.99, -0.06],
        timbre: 'reed',
        cadence: 'mystery',
        patina: 0.45,
        activation: 0.6,
        scale: 1.0,
        seed: 0.89,
      },
    ];
    return {
      preset,
      description: 'Ring s=0 seam sanctuary testing deltaPosS wrap + tilted stone normals',
      anchor: { ts0: 0, s: 0, u: 0, h: 2.2 },
      defaultOrbitDistM: 17,
      defaultYawRad: 0.15,
      defaultPitchRad: -0.08,
      items,
    };
  }

  if (preset === 'weathering-gallery') {
    const items: EchoStoneRenderItem[] = [];
    for (let i = 0; i < 6; i++) {
      const frac = i / 5;
      items.push({
        pos: wrapRingPos(ring, 2, 20 + (i % 2) * 3.5, (i - 2.5) * 4.2, 1.5),
        normal: [(i - 2.5) * 0.04, 0.99, 0.03],
        timbre: ECHO_TIMBRES[i % ECHO_TIMBRES.length] as EchoTimbre,
        cadence: 'wonder',
        patina: frac,
        activation: 0.7,
        scale: 1.0 + frac * 0.35,
        seed: frac * 0.91,
      });
    }
    return {
      preset,
      description: 'Patina progression row from freshly carved (0.0) to weathered lichen (1.0)',
      anchor: { ts0: 2, s: 18, u: 0, h: 2.4 },
      defaultOrbitDistM: 20,
      defaultYawRad: 0.02,
      defaultPitchRad: -0.1,
      items,
    };
  }

  // Default: 'timbre-quartet'
  const items: EchoStoneRenderItem[] = ECHO_TIMBRES.map((timbre, i) => ({
    pos: wrapRingPos(ring, 0, 26 + (i % 2) * 3.5, (i - 1.5) * 4.8, 1.5),
    normal: [0, 1, 0],
    timbre,
    cadence: ECHO_CADENCES[i] as EchoCadence,
    patina: 0.18 + i * 0.18,
    activation: i === 1 ? 0.95 : 0.45 + i * 0.12,
    scale: 1.05 + (i % 2) * 0.15,
    seed: (i + 1) * 0.21,
  }));
  return {
    preset: 'timbre-quartet',
    description: 'Four Echo-Stone resonator timbres (crystal, brass, basalt, reed)',
    anchor: { ts0: 0, s: 25, u: 0, h: 2.2 },
    defaultOrbitDistM: 16,
    defaultYawRad: 0,
    defaultPitchRad: -0.11,
    items,
  };
}

/**
 * Reusable interactive workbench controller for `EchoStonesPass`.
 * Works headless in Node tests and attaches cleanly to DOM/WebGPU renderers in browsers.
 */
export class EchoStonesWorkbenchController {
  readonly #ring: RingSpec;
  readonly #scratch = createEchoStonePackScratch(MAX_VISIBLE_ECHO_STONES);

  #pass: EchoStonesPass | null = null;
  #preset: EchoStonesWorkbenchPreset;
  #quality: Quality;
  #timbreFilter: EchoTimbreFilter;
  #cadenceOverride: EchoCadence | null;
  #activation: number | null;
  #patinaOverride: number | null;
  #drawDistanceM: number;
  #reducedMotion: boolean;
  #playing: boolean;
  #orbitYawRad = 0;
  #orbitPitchRad = -0.1;
  #orbitDistM = 16;
  #fovRad: number;
  #timeS = 0;
  #scene: EchoStonesPresetScene;
  #activeItems: readonly EchoStoneRenderItem[] = [];
  #cleanups: Array<() => void> = [];
  #statsEl: { textContent: string | null } | null = null;
  #destroyed = false;

  constructor(options: EchoStonesWorkbenchOptions = {}) {
    this.#ring = options.ring ?? debugRing();
    this.#preset = options.preset ?? 'timbre-quartet';
    this.#quality = options.quality ?? 'low';
    this.#timbreFilter = options.timbreFilter ?? 'all';
    this.#cadenceOverride = options.cadenceOverride ?? null;
    this.#activation =
      options.activation !== undefined && options.activation !== null
        ? clampFinite(options.activation, 0, 1, 0.8)
        : null;
    this.#patinaOverride =
      options.patinaOverride !== undefined && options.patinaOverride !== null
        ? clampFinite(options.patinaOverride, 0, 1, 0.5)
        : null;
    this.#drawDistanceM = clampFinite(
      options.drawDistanceM,
      MIN_DRAW_DISTANCE_M,
      MAX_DRAW_DISTANCE_M,
      ECHO_STONE_DRAW_DISTANCE_M,
    );
    this.#reducedMotion = options.reducedMotion ?? false;
    this.#playing = options.playing ?? true;
    this.#fovRad = clampFinite(options.fovDeg, 30, 105, 62) * DEG_TO_RAD;

    this.#scene = buildEchoStonesPreset(this.#preset, this.#ring);
    this.#orbitYawRad = this.#scene.defaultYawRad;
    this.#orbitPitchRad = this.#scene.defaultPitchRad;
    this.#orbitDistM = this.#scene.defaultOrbitDistM;
    this.#rebuildActiveItems();

    if (options.pass) {
      this.attachPass(options.pass);
    }
  }

  get ring(): RingSpec {
    return this.#ring;
  }

  get scene(): EchoStonesPresetScene {
    return this.#scene;
  }

  get activeItems(): readonly EchoStoneRenderItem[] {
    return this.#activeItems;
  }

  /** Attaches (or swaps on WebGPU device recovery) the target `EchoStonesPass`. */
  attachPass(pass: EchoStonesPass | null): void {
    this.#pass = pass;
    this.#syncPass();
  }

  setPreset(preset: EchoStonesWorkbenchPreset): void {
    if (this.#destroyed) return;
    this.#preset = preset;
    this.#scene = buildEchoStonesPreset(preset, this.#ring);
    this.resetCamera();
    this.#rebuildActiveItems();
    this.#syncPass();
  }

  setTimbreFilter(filter: EchoTimbreFilter): void {
    if (this.#destroyed) return;
    this.#timbreFilter = filter;
    this.#rebuildActiveItems();
    this.#syncPass();
  }

  setCadenceOverride(cadence: EchoCadence | null): void {
    if (this.#destroyed) return;
    this.#cadenceOverride = cadence;
    this.#rebuildActiveItems();
    this.#syncPass();
  }

  setActivation(activation: number | null): void {
    if (this.#destroyed) return;
    this.#activation =
      activation === null ? null : clampFinite(activation, 0, 1, this.#activation ?? 1);
    this.#rebuildActiveItems();
    this.#syncPass();
  }

  /** Pulses a specific visible stone to `activation = 1.0` while muting/leaving others cleanly. */
  pulseStone(index: number): void {
    if (this.#destroyed || this.#activeItems.length === 0) return;
    const target = Math.max(0, Math.min(this.#activeItems.length - 1, Math.floor(index)));
    this.#activeItems = this.#activeItems.map((item, i) =>
      i === target ? { ...item, activation: 1 } : item,
    );
    this.#syncPass();
  }

  setPatinaOverride(patina: number | null): void {
    if (this.#destroyed) return;
    this.#patinaOverride =
      patina === null ? null : clampFinite(patina, 0, 1, this.#patinaOverride ?? 0.5);
    this.#rebuildActiveItems();
    this.#syncPass();
  }

  setDrawDistance(distM: number): void {
    if (this.#destroyed || !Number.isFinite(distM)) return;
    this.#drawDistanceM = clampFinite(
      distM,
      MIN_DRAW_DISTANCE_M,
      MAX_DRAW_DISTANCE_M,
      this.#drawDistanceM,
    );
    this.#pass?.setDrawDistance(this.#drawDistanceM);
  }

  setReducedMotion(reduced: boolean): void {
    if (this.#destroyed) return;
    this.#reducedMotion = Boolean(reduced);
    this.#pass?.setReducedMotion(this.#reducedMotion);
  }

  setPlaying(playing: boolean): void {
    if (this.#destroyed) return;
    this.#playing = Boolean(playing);
  }

  setQuality(quality: Quality): void {
    if (this.#destroyed) return;
    this.#quality = quality;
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
    this.#timeS += clampFinite(dtS, 0, 0.25, 0);
  }

  cameraView(): Pick<ViewState, 'ts0' | 's' | 'u' | 'h' | 'yaw' | 'pitch' | 'fovRad' | 'timeS'> {
    const a = this.#scene.anchor;
    const cosP = Math.cos(this.#orbitPitchRad);
    const camPos = wrapRingPos(
      this.#ring,
      a.ts0,
      a.s - Math.cos(this.#orbitYawRad) * cosP * this.#orbitDistM,
      a.u - Math.sin(this.#orbitYawRad) * cosP * this.#orbitDistM,
      Math.max(0.5, a.h - Math.sin(this.#orbitPitchRad) * this.#orbitDistM * 0.4),
    );
    return {
      ...camPos,
      yaw: this.#orbitYawRad,
      pitch: this.#orbitPitchRad,
      fovRad: this.#fovRad,
      timeS: this.#timeS,
    };
  }

  /** Packs visible stones into pre-allocated scratch buffers matching `EchoStonesPass.encode`. */
  packPreview(): number {
    if (this.#activeItems.length === 0) return 0;
    const view = this.cameraView();
    return packVisibleEchoStonesInto(
      this.#activeItems,
      view,
      this.#ring.circumferenceM,
      this.#scratch.instanceData,
      this.#scratch.selIdx,
      this.#scratch.selDistSq,
      this.#drawDistanceM,
      MAX_VISIBLE_ECHO_STONES,
    );
  }

  snapshot(): EchoStonesWorkbenchSnapshot {
    const cam = this.cameraView();
    return {
      preset: this.#preset,
      quality: this.#quality,
      timbreFilter: this.#timbreFilter,
      cadenceOverride: this.#cadenceOverride,
      activation: this.#activation,
      patinaOverride: this.#patinaOverride,
      drawDistanceM: this.#drawDistanceM,
      reducedMotion: this.#reducedMotion,
      playing: this.#playing,
      timeS: this.#timeS,
      orbitYawRad: this.#orbitYawRad,
      orbitPitchRad: this.#orbitPitchRad,
      orbitDistM: this.#orbitDistM,
      fovRad: this.#fovRad,
      sourceItemCount: this.#scene.items.length,
      activeItemCount: this.#activeItems.length,
      previewVisibleCount: this.packPreview(),
      passStats: this.#pass ? { ...this.#pass.stats } : null,
      cameraPos: { ts0: cam.ts0, s: cam.s, u: cam.u, h: cam.h },
    };
  }

  /** Binds interactive pointer orbit, wheel zoom, and keyboard shortcuts cleanly. */
  bindDomControls(opts: EchoStonesWorkbenchDomOptions): void {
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
        if (idx >= 0 && idx < ECHO_STONES_WORKBENCH_PRESETS.length) {
          this.setPreset(ECHO_STONES_WORKBENCH_PRESETS[idx] as EchoStonesWorkbenchPreset);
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
      `echo-stones · ${s.preset} · ${s.quality} · timbre=${s.timbreFilter}`,
      `active=${s.activeItemCount} visible=${s.previewVisibleCount} draws=${s.passStats?.lastDrawCalls ?? 0} dist=${s.drawDistanceM}m`,
      `orbit=(${s.orbitYawRad.toFixed(2)}, ${s.orbitPitchRad.toFixed(2)}, ${s.orbitDistM.toFixed(1)}m)`,
    ].join('\n');
  }

  destroy(): void {
    this.#destroyed = true;
    this.#clearDomListeners();
    this.#statsEl = null;
    this.#pass = null;
  }

  #rebuildActiveItems(): void {
    const filtered =
      this.#timbreFilter === 'all'
        ? this.#scene.items
        : this.#scene.items.filter((item) => item.timbre === this.#timbreFilter);
    this.#activeItems = filtered.map((item) => ({
      ...item,
      cadence: this.#cadenceOverride ?? item.cadence,
      activation: this.#activation ?? item.activation,
      patina: this.#patinaOverride ?? item.patina,
    }));
  }

  #syncPass(): void {
    if (!this.#pass) return;
    this.#pass.setEchoStones(this.#activeItems);
    this.#pass.setReducedMotion(this.#reducedMotion);
    this.#pass.setDrawDistance(this.#drawDistanceM);
  }

  #clearDomListeners(): void {
    for (let i = 0; i < this.#cleanups.length; i++) {
      this.#cleanups[i]?.();
    }
    this.#cleanups.length = 0;
  }
}

export function createEchoStonesWorkbenchController(
  options: EchoStonesWorkbenchOptions = {},
): EchoStonesWorkbenchController {
  return new EchoStonesWorkbenchController(options);
}

export interface MountedEchoStonesWorkbench {
  readonly controller: EchoStonesWorkbenchController;
  readonly renderer: Renderer;
  stepFrames(count: number): void;
  destroy(): void;
}

/**
 * Mounts an isolated WebGPU `Renderer` + `EchoStonesWorkbenchController` loop onto a canvas.
 * Handles WebGPU device recovery transparently via `onPasses`.
 */
export async function mountEchoStonesWorkbench(opts: {
  readonly canvas: HTMLCanvasElement;
  readonly search?: string;
  readonly statsEl?: { textContent: string | null } | null;
  readonly gpu?: GPU;
}): Promise<MountedEchoStonesWorkbench> {
  const parsed = parseEchoStonesWorkbenchQuery(
    opts.search ?? (typeof location !== 'undefined' ? location.search : ''),
  );
  const ring = debugRing();
  const view = new FakeView();
  const controller = new EchoStonesWorkbenchController({
    ring,
    preset: parsed.preset,
    quality: parsed.quality,
    timbreFilter: parsed.timbreFilter,
    cadenceOverride: parsed.cadenceOverride,
    activation: parsed.activation,
    patinaOverride: parsed.patinaOverride,
    drawDistanceM: parsed.drawDistanceM,
    reducedMotion: parsed.reducedMotion,
    playing: parsed.playing,
    fovDeg: parsed.fovDeg,
  });

  const renderer = new Renderer({
    canvas: opts.canvas,
    view,
    gpu: opts.gpu,
    quality: controller.snapshot().quality,
    flags: new Set([ECHO_STONES_FLAG]),
    readable: true,
    passes: [{ id: 'echo-stones', module: { default: createEchoStonesPass } }],
    onPasses: (passes: readonly RenderPass[]) => {
      const pass = passes.find((p): p is EchoStonesPass => p.name === 'echo-stones') ?? null;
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
