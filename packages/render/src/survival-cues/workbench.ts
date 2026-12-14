// Headless-safe interactive WebGPU workbench controller & mount harness for `SurvivalCuesPass`
// (`?flags=survival`, order 860, #5964): four active cue levels (`0.25, 0.5, 0.75, 1.0`) plus
// zero-draw idle baseline, reduced-motion toggle, off switch, and Laptop vs Hero quality preset.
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
import createSurvivalCuesPass, { type SurvivalCuesPass } from './pass.ts';
import {
  clampCueUnit,
  SURVIVAL_CUES_FLAG,
  SURVIVAL_CUES_PASS_NAME,
  SURVIVAL_CUES_WORKBENCH_LEVELS,
  type SurvivalCuesInput,
  type SurvivalCuesPassStats,
  type SurvivalCuesState,
} from './types.ts';

export type SurvivalCuesCueKind = 'cold' | 'thirst' | 'air' | 'combined';

export interface SurvivalCuesWorkbenchQuery {
  readonly cue: SurvivalCuesCueKind;
  readonly level: number;
  readonly state: SurvivalCuesInput;
  readonly quality: Quality;
}

export interface SurvivalCuesWorkbenchOptions {
  readonly ring?: RingSpec;
  readonly quality?: Quality;
  readonly initialCue?: SurvivalCuesCueKind;
  readonly initialLevel?: number;
  readonly initialState?: SurvivalCuesInput;
}

export interface SurvivalCuesWorkbenchSnapshot {
  readonly cue: SurvivalCuesCueKind;
  readonly level: number;
  readonly quality: Quality;
  readonly state: SurvivalCuesState;
  readonly stats: SurvivalCuesPassStats;
}

const TWO_PI = Math.PI * 2;

function parseCueKind(raw: string | null): SurvivalCuesCueKind {
  if (raw === 'thirst' || raw === 'air' || raw === 'combined') return raw;
  return 'cold';
}

function parseOptionalUnit(raw: string | null): number | undefined {
  if (raw === null || raw.trim() === '') return undefined;
  const n = Number(raw);
  return Number.isFinite(n) ? clampCueUnit(n) : undefined;
}

/** Builds explicit `{ cold, thirst, air }` intensities for a cue mode at one of the workbench levels. */
export function buildCueValuesForLevel(
  cue: SurvivalCuesCueKind,
  level: number,
): { readonly cold: number; readonly thirst: number; readonly air: number } {
  const safeLevel = clampCueUnit(level);
  switch (cue) {
    case 'cold':
      return { cold: safeLevel, thirst: 0, air: 0 };
    case 'thirst':
      return { cold: 0, thirst: safeLevel, air: 0 };
    case 'air':
      return { cold: 0, thirst: 0, air: safeLevel };
    case 'combined':
      return {
        cold: safeLevel,
        thirst: clampCueUnit(safeLevel * 0.7),
        air: clampCueUnit(safeLevel * 0.85),
      };
  }
}

/** Parses URL parameters for deterministic workbench state and automated GPU captures. */
export function parseSurvivalCuesWorkbenchQuery(search: string): SurvivalCuesWorkbenchQuery {
  const params = new URLSearchParams(search);
  const cue = parseCueKind(params.get('cue'));
  const levelParam = parseOptionalUnit(params.get('level'));
  const hasExplicitAny = params.has('cold') || params.has('thirst') || params.has('air');
  const level = levelParam ?? (hasExplicitAny ? 0.75 : 0.75);
  const baseValues = buildCueValuesForLevel(cue, level);
  const cold = parseOptionalUnit(params.get('cold')) ?? baseValues.cold;
  const thirst = parseOptionalUnit(params.get('thirst')) ?? baseValues.thirst;
  const air = parseOptionalUnit(params.get('air')) ?? baseValues.air;
  const reducedMotion = params.get('reduced') === '1' || params.get('reduced') === 'true';
  const enabled = !(params.get('off') === '1' || params.get('off') === 'true');
  const quality: Quality = params.get('quality') === 'high' ? 'high' : 'low';
  return {
    cue,
    level,
    quality,
    state: { cold, thirst, air, reducedMotion, enabled },
  };
}

export interface SurvivalCuesWorkbenchController {
  snapshot(): SurvivalCuesWorkbenchSnapshot;
  applyCueLevel(cue: SurvivalCuesCueKind, level: number): SurvivalCuesWorkbenchSnapshot;
  setState(patch: SurvivalCuesInput): SurvivalCuesWorkbenchSnapshot;
  setQuality(nextQuality: Quality): SurvivalCuesWorkbenchSnapshot;
  orbitCamera(deltaYawRad: number, deltaPitchRad?: number): void;
  stepView(dtS: number, outView?: ViewState): ViewState;
  formatStats(gpuPassMs?: number | null): string;
}

export function createSurvivalCuesWorkbenchController(
  pass: SurvivalCuesPass,
  opts: SurvivalCuesWorkbenchOptions = {},
): SurvivalCuesWorkbenchController {
  const ring = opts.ring ?? skyPresetById('tuned').spec;
  let cue: SurvivalCuesCueKind = opts.initialCue ?? 'cold';
  let level = opts.initialLevel !== undefined ? clampCueUnit(opts.initialLevel) : 0.75;
  let quality: Quality = opts.quality === 'high' ? 'high' : 'low';
  const initialBase = buildCueValuesForLevel(cue, level);
  pass.setQuality(quality);
  pass.set({
    ...initialBase,
    ...opts.initialState,
  });

  const groundH = syntheticHeightAt(ring, 0, 24, 0, 1);
  let yaw = 0.14;
  let pitch = -0.05;
  let simTimeS = 0;
  const viewScratch = emptyViewState();

  const snapshot = (): SurvivalCuesWorkbenchSnapshot => ({
    cue,
    level,
    quality,
    state: pass.getState(),
    stats: { ...pass.stats },
  });

  return {
    snapshot,
    applyCueLevel(nextCue: SurvivalCuesCueKind, nextLevel: number): SurvivalCuesWorkbenchSnapshot {
      cue = nextCue;
      level = clampCueUnit(nextLevel);
      pass.set(buildCueValuesForLevel(cue, level));
      return snapshot();
    },
    setState(patch: SurvivalCuesInput): SurvivalCuesWorkbenchSnapshot {
      pass.set(patch);
      return snapshot();
    },
    setQuality(nextQuality: Quality): SurvivalCuesWorkbenchSnapshot {
      quality = nextQuality === 'high' ? 'high' : 'low';
      pass.setQuality(quality);
      return snapshot();
    },
    orbitCamera(deltaYawRad: number, deltaPitchRad = 0): void {
      const dy = Number.isFinite(deltaYawRad) ? deltaYawRad : 0;
      const dp = Number.isFinite(deltaPitchRad) ? deltaPitchRad : 0;
      yaw = floorMod(yaw + dy, TWO_PI);
      pitch = Math.max(-LOOK_PITCH_LIMIT_RAD, Math.min(LOOK_PITCH_LIMIT_RAD, pitch + dp));
    },
    stepView(dtS: number, outView: ViewState = viewScratch): ViewState {
      const safeDt = Number.isFinite(dtS) && dtS >= 0 ? dtS : 0;
      simTimeS += safeDt;
      outView.ts0 = 0;
      outView.s = 24;
      outView.u = 0;
      outView.h = groundH + 14;
      outView.yaw = yaw;
      outView.pitch = pitch;
      outView.fovRad = 1.05;
      const rawAbsS = absS(outView);
      outView.timeS =
        timeForDayFraction(ring, Number.isFinite(rawAbsS) ? rawAbsS : 0, 0.42) + simTimeS;
      return outView;
    },
    formatStats(gpuPassMs?: number | null): string {
      const st = pass.getState();
      const gpuStr =
        typeof gpuPassMs === 'number' && Number.isFinite(gpuPassMs)
          ? `${gpuPassMs.toFixed(3)} ms`
          : 'n/a';
      return (
        `${SURVIVAL_CUES_PASS_NAME} · ${quality} · ${cue}@${level.toFixed(2)}\n` +
        `cold=${st.cold.toFixed(2)} · thirst=${st.thirst.toFixed(2)} · air=${st.air.toFixed(2)}\n` +
        `enabled=${String(st.enabled)} · reducedMotion=${String(st.reducedMotion)}\n` +
        `drawn=${String(pass.stats.lastDrawn)} (${pass.stats.lastSkipReason}) · draws=${pass.stats.lastDrawCalls} · fmt=${pass.stats.lastTargetFormat} · gpu.p50=${gpuStr}`
      );
    },
  };
}

export interface SurvivalCuesWorkbenchMountOptions extends SurvivalCuesWorkbenchOptions {
  readonly canvas: HTMLCanvasElement;
  readonly statsEl?: HTMLElement | null;
  readonly controls?: {
    readonly cueSel?: HTMLSelectElement | null;
    readonly levelBtns?: readonly HTMLButtonElement[];
    readonly coldInput?: HTMLInputElement | null;
    readonly thirstInput?: HTMLInputElement | null;
    readonly airInput?: HTMLInputElement | null;
    readonly enabledBtn?: HTMLButtonElement | null;
    readonly reducedBtn?: HTMLButtonElement | null;
    readonly qualityBtn?: HTMLButtonElement | null;
  };
  readonly autoPlay?: boolean;
}

export interface SurvivalCuesWorkbenchMountHandle {
  readonly controller: SurvivalCuesWorkbenchController;
  readonly renderer: Renderer;
  readonly pass: SurvivalCuesPass;
  readonly ready: boolean;
  readonly fatal: string;
  stepFrames(count: number, dtS?: number): void;
  destroy(): void;
}

export async function mountSurvivalCuesWorkbench(
  opts: SurvivalCuesWorkbenchMountOptions,
): Promise<SurvivalCuesWorkbenchMountHandle> {
  const ring = opts.ring ?? skyPresetById('tuned').spec;
  const rk = computeRingKey(ring);
  const pass = createSurvivalCuesPass();
  const terrainPass = new TerrainPass();
  const view = new FakeView();
  const controller = createSurvivalCuesWorkbenchController(pass, { ...opts, ring });

  const passes: PassEntry[] = [
    { id: 'sky', module: { default: createSkyPass } },
    { id: 'terrain', module: { default: () => terrainPass } },
    { id: 'atmosphere', module: { default: createAtmospherePass } },
    { id: SURVIVAL_CUES_PASS_NAME, module: { default: () => pass, flag: SURVIVAL_CUES_FLAG } },
  ];

  let fatal = '';
  let ready = false;
  const renderer = new Renderer({
    canvas: opts.canvas,
    view,
    flags: new Set([SURVIVAL_CUES_FLAG]),
    passes,
    quality: opts.quality ?? 'low',
    readable: true,
    onFatal: (reason) => {
      fatal = reason;
    },
  });
  renderer.setRing(ring);

  try {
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

  const syncDom = (): void => {
    const snap = controller.snapshot();
    const controls = opts.controls;
    if (controls?.cueSel) controls.cueSel.value = snap.cue;
    if (controls?.coldInput) controls.coldInput.value = String(snap.state.cold);
    if (controls?.thirstInput) controls.thirstInput.value = String(snap.state.thirst);
    if (controls?.airInput) controls.airInput.value = String(snap.state.air);
    if (controls?.enabledBtn) {
      controls.enabledBtn.textContent = `Cues: ${snap.state.enabled ? 'on' : 'off'}`;
      controls.enabledBtn.setAttribute('aria-pressed', snap.state.enabled ? 'true' : 'false');
    }
    if (controls?.reducedBtn) {
      controls.reducedBtn.textContent = `Reduced motion: ${snap.state.reducedMotion ? 'on' : 'off'}`;
      controls.reducedBtn.setAttribute('aria-pressed', snap.state.reducedMotion ? 'true' : 'false');
    }
    if (controls?.qualityBtn) {
      controls.qualityBtn.textContent = `Quality: ${snap.quality}`;
      controls.qualityBtn.setAttribute('aria-pressed', snap.quality === 'high' ? 'true' : 'false');
    }
    for (const btn of controls?.levelBtns ?? []) {
      const btnLevel = Number(btn.dataset.level ?? '');
      const active = Number.isFinite(btnLevel) && Math.abs(btnLevel - snap.level) < 0.01;
      btn.setAttribute('aria-pressed', active ? 'true' : 'false');
    }
    if (opts.statsEl) {
      const gpuPass = renderer.stats.hist?.[SURVIVAL_CUES_PASS_NAME]?.p50 ?? null;
      opts.statsEl.textContent = controller.formatStats(gpuPass);
    }
  };

  const stepFrames = (count: number, dtS = 1 / 60): void => {
    for (let i = 0; i < count; i++) {
      controller.stepView(dtS, viewScratch);
      view.set(viewScratch, true);
      renderer.frame();
    }
    syncDom();
  };

  const removers: Array<() => void> = [];
  const listen = <K extends keyof HTMLElementEventMap>(
    el: HTMLElement | null | undefined,
    type: K,
    handler: (ev: HTMLElementEventMap[K]) => void,
  ): void => {
    if (!el) return;
    el.addEventListener(type, handler as EventListener);
    removers.push(() => el.removeEventListener(type, handler as EventListener));
  };

  const controls = opts.controls;
  listen(controls?.cueSel, 'change', () => {
    const nextCue = parseCueKind(controls?.cueSel?.value ?? null);
    controller.applyCueLevel(nextCue, controller.snapshot().level);
    syncDom();
  });
  for (const btn of controls?.levelBtns ?? []) {
    listen(btn, 'click', () => {
      const nextLevel = Number(btn.dataset.level ?? 0);
      controller.applyCueLevel(controller.snapshot().cue, nextLevel);
      syncDom();
    });
  }
  listen(controls?.coldInput, 'input', () => {
    controller.setState({ cold: Number(controls?.coldInput?.value ?? 0) });
    syncDom();
  });
  listen(controls?.thirstInput, 'input', () => {
    controller.setState({ thirst: Number(controls?.thirstInput?.value ?? 0) });
    syncDom();
  });
  listen(controls?.airInput, 'input', () => {
    controller.setState({ air: Number(controls?.airInput?.value ?? 0) });
    syncDom();
  });
  listen(controls?.enabledBtn, 'click', () => {
    controller.setState({ enabled: !controller.snapshot().state.enabled });
    syncDom();
  });
  listen(controls?.reducedBtn, 'click', () => {
    controller.setState({ reducedMotion: !controller.snapshot().state.reducedMotion });
    syncDom();
  });
  listen(controls?.qualityBtn, 'click', () => {
    const nextQ: Quality = controller.snapshot().quality === 'high' ? 'low' : 'high';
    controller.setQuality(nextQ);
    renderer.setQuality(nextQ);
    syncDom();
  });

  listen(opts.canvas, 'pointerdown', (e: PointerEvent) => {
    dragging = true;
    lastX = e.clientX;
    lastY = e.clientY;
    try {
      opts.canvas.setPointerCapture?.(e.pointerId);
    } catch {}
  });
  listen(opts.canvas, 'pointermove', (e: PointerEvent) => {
    if (!dragging) return;
    controller.orbitCamera(-(e.clientX - lastX) * 0.0045, -(e.clientY - lastY) * 0.0045);
    lastX = e.clientX;
    lastY = e.clientY;
  });
  listen(opts.canvas, 'pointerup', () => {
    dragging = false;
  });

  syncDom();
  if (ready && opts.autoPlay !== false && typeof requestAnimationFrame === 'function') {
    const tick = (): void => {
      if (disposed) return;
      stepFrames(1, 1 / 60);
      rafId = requestAnimationFrame(tick);
    };
    rafId = requestAnimationFrame(tick);
  }

  return {
    controller,
    renderer,
    pass,
    ready,
    fatal,
    stepFrames,
    destroy(): void {
      disposed = true;
      if (rafId !== null && typeof cancelAnimationFrame === 'function') {
        cancelAnimationFrame(rafId);
      }
      for (const remove of removers) remove();
      renderer.destroy();
      pass.destroy();
    },
  };
}

export { SURVIVAL_CUES_WORKBENCH_LEVELS };
