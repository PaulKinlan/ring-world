// Standalone interactive WebGPU workbench for M6 whole-ring `SystemSpacePass`
// (`packages/render/src/system-space/pass.ts`, #1405, ?flags=system-space, #1588).
// Zero edits to `packages/render/src/**`; inspects star-centered orbital altitude/azimuth,
// ring class/condition breaches, solar corona/star class, shadow-square phase, gate beacons,
// launch escape arc, reduced-motion, coalescing, and Apple Metal 3 hardware GPU timings.

import { ringClasses, starClasses } from '@arcward/content';
import {
  type Condition,
  frameMetric,
  gpuPassMetric,
  OBS_ENDPOINT,
  type ObsRecord,
  PASS_ORDER,
  type Quality,
  type RenderPass,
  type RingClass,
  type RingSpec,
  type StarClass,
} from '@arcward/core';
import { initObs, startHub } from '@arcward/obs';
import { presets as ringPresets, ringSpecFromName } from '@arcward/ringspec';
import { Renderer } from '../src/frame/renderer.ts';
import { FakeView } from '../src/frame/testing.ts';
import createSystemSpacePass, { type SystemSpacePass } from '../src/system-space/pass.ts';
import {
  SYSTEM_SPACE_FLAG,
  type SystemSpacePassStats,
  type SystemSpaceSnapshot,
} from '../src/system-space/types.ts';

export type SystemSpaceViewPreset =
  | 'whole-ring'
  | 'great-wrecked'
  | 'rim-ascent'
  | 'corona-close'
  | 'overhead';

export interface SystemSpaceWorkbenchParams {
  preset: SystemSpaceViewPreset;
  ringClass: RingClass;
  starClass: StarClass;
  condition: Condition;
  radiusR: number;
  altR: number;
  orbitDeg: number;
  coronaScale: number;
  shadowPhaseDeg: number;
  launchArcProgress: number;
  blendAlpha: number;
  oceanFraction: number;
  active: boolean;
  autoOrbit: boolean;
  coalesced: boolean;
  reducedMotion: boolean;
  quality: Quality;
  fovDeg: number;
}

export interface SystemSpaceHistogramSnapshot {
  count: number;
  p50: number;
  p95: number;
  p99: number;
  max: number;
}

export interface SystemSpaceWorkbenchStats {
  ready: boolean;
  fatal: string;
  adapter: string;
  frames: number;
  errors: string[];
  uncapturedErrors: number;
  passStats: SystemSpacePassStats;
  params: SystemSpaceWorkbenchParams;
  hists: Record<string, SystemSpaceHistogramSnapshot>;
}

export interface SystemSpaceWorkbenchControl {
  setScene(
    opts: Partial<SystemSpaceWorkbenchParams> & {
      hud?: boolean;
      width?: number;
      height?: number;
    },
  ): void;
  stepFrames(n: number): void;
  resetHistograms(): void;
  stats(): SystemSpaceWorkbenchStats;
}

const DEG_TO_RAD = Math.PI / 180;

const VIEW_PRESETS: Record<SystemSpaceViewPreset, Partial<SystemSpaceWorkbenchParams>> = {
  'whole-ring': {
    ringClass: 'orbital',
    starClass: 'G',
    condition: 'pristine',
    radiusR: 1.65,
    altR: 0.55,
    orbitDeg: 348,
    coronaScale: 1.0,
    launchArcProgress: 0.85,
    blendAlpha: 1.0,
    oceanFraction: 0.55,
  },
  'great-wrecked': {
    ringClass: 'great',
    starClass: 'K',
    condition: 'wrecked',
    radiusR: 1.55,
    altR: 0.62,
    orbitDeg: 28,
    coronaScale: 1.35,
    launchArcProgress: 0.92,
    blendAlpha: 1.0,
    oceanFraction: 0.62,
  },
  'rim-ascent': {
    ringClass: 'tuned',
    starClass: 'G',
    condition: 'weathered',
    radiusR: 1.06,
    altR: 0.08,
    orbitDeg: 14,
    coronaScale: 1.15,
    launchArcProgress: 0.48,
    blendAlpha: 0.92,
    oceanFraction: 0.5,
  },
  'corona-close': {
    ringClass: 'bishop',
    starClass: 'F',
    condition: 'failing',
    radiusR: 0.42,
    altR: 0.16,
    orbitDeg: 85,
    coronaScale: 2.4,
    launchArcProgress: 0.65,
    blendAlpha: 1.0,
    oceanFraction: 0.42,
  },
  overhead: {
    ringClass: 'small',
    starClass: 'M',
    condition: 'failing',
    radiusR: 0.25,
    altR: 1.25,
    orbitDeg: 0,
    coronaScale: 1.6,
    launchArcProgress: 0.78,
    blendAlpha: 1.0,
    oceanFraction: 0.65,
  },
};

function clamp(v: number, lo: number, hi: number): number {
  return Number.isFinite(v) ? Math.max(lo, Math.min(hi, v)) : lo;
}

function normalize3(
  x: number,
  y: number,
  z: number,
  fx: number,
  fy: number,
  fz: number,
): [number, number, number] {
  const len = Math.hypot(x, y, z);
  if (len <= 1e-12 || !Number.isFinite(len)) return [fx, fy, fz];
  const inv = 1 / len;
  return [x * inv, y * inv, z * inv];
}

function cross3(
  ax: number,
  ay: number,
  az: number,
  bx: number,
  by: number,
  bz: number,
): [number, number, number] {
  return [ay * bz - az * by, az * bx - ax * bz, ax * by - ay * bx];
}

/**
 * Computes orthonormal star-centered `(posR, forward, right, up)` basis for spherical/cylindrical
 * workbench coordinates + interactive drag yaw/pitch offsets.
 */
export function buildOrbitCameraBasis(
  radiusR: number,
  altR: number,
  orbitDeg: number,
  dragYawRad: number,
  dragPitchRad: number,
): {
  posR: readonly [number, number, number];
  forward: readonly [number, number, number];
  right: readonly [number, number, number];
  up: readonly [number, number, number];
} {
  const az = orbitDeg * DEG_TO_RAD;
  const cx = Math.cos(az) * radiusR;
  const cy = Math.sin(az) * radiusR;
  const cz = altR;

  const baseFwd = normalize3(-cx, -cy, -cz, -1, 0, 0);
  const nearPole = Math.abs(baseFwd[2]) > 0.985;
  const worldUp: readonly [number, number, number] = nearPole ? [0, 1, 0] : [0, 0, 1];
  const rRaw = cross3(baseFwd[0], baseFwd[1], baseFwd[2], worldUp[0], worldUp[1], worldUp[2]);
  const baseRight = normalize3(rRaw[0], rRaw[1], rRaw[2], 0, 1, 0);
  const uRaw = cross3(baseRight[0], baseRight[1], baseRight[2], baseFwd[0], baseFwd[1], baseFwd[2]);
  const baseUp = normalize3(uRaw[0], uRaw[1], uRaw[2], 0, 0, 1);

  if (Math.abs(dragYawRad) <= 1e-6 && Math.abs(dragPitchRad) <= 1e-6) {
    return { posR: [cx, cy, cz], forward: baseFwd, right: baseRight, up: baseUp };
  }

  const cyaw = Math.cos(dragYawRad);
  const syaw = Math.sin(dragYawRad);
  const cp = Math.cos(dragPitchRad);
  const sp = Math.sin(dragPitchRad);

  const yawFwd = normalize3(
    baseFwd[0] * cyaw + baseRight[0] * syaw,
    baseFwd[1] * cyaw + baseRight[1] * syaw,
    baseFwd[2] * cyaw + baseRight[2] * syaw,
    baseFwd[0],
    baseFwd[1],
    baseFwd[2],
  );
  const forward = normalize3(
    yawFwd[0] * cp + baseUp[0] * sp,
    yawFwd[1] * cp + baseUp[1] * sp,
    yawFwd[2] * cp + baseUp[2] * sp,
    yawFwd[0],
    yawFwd[1],
    yawFwd[2],
  );
  const rightRaw = cross3(forward[0], forward[1], forward[2], baseUp[0], baseUp[1], baseUp[2]);
  const right = normalize3(
    rightRaw[0],
    rightRaw[1],
    rightRaw[2],
    baseRight[0],
    baseRight[1],
    baseRight[2],
  );
  const upRaw = cross3(right[0], right[1], right[2], forward[0], forward[1], forward[2]);
  const up = normalize3(upRaw[0], upRaw[1], upRaw[2], baseUp[0], baseUp[1], baseUp[2]);
  return { posR: [cx, cy, cz], forward, right, up };
}

class SystemSpaceBackdropPass implements RenderPass {
  readonly name = 'workbench-backdrop';
  readonly order = PASS_ORDER.water;
  coalesceTarget = true;

  #colorAttachment: GPURenderPassColorAttachment = {
    view: undefined as unknown as GPUTextureView,
    clearValue: { r: 0.004, g: 0.006, b: 0.012, a: 1 },
    loadOp: 'clear',
    storeOp: 'store',
  };
  #colorOnlyDesc: GPURenderPassDescriptor = {
    label: 'sys-wb.backdrop-color',
    colorAttachments: [this.#colorAttachment],
  };
  #depthAttachment: GPURenderPassDepthStencilAttachment = {
    view: undefined as unknown as GPUTextureView,
    depthClearValue: 0,
    depthLoadOp: 'clear',
    depthStoreOp: 'discard',
  };
  #withDepthDesc: GPURenderPassDescriptor = {
    label: 'sys-wb.backdrop-depth',
    colorAttachments: [this.#colorAttachment],
    depthStencilAttachment: this.#depthAttachment,
  };

  async init(): Promise<void> {}
  setRing(): void {}

  encode(ctx: Parameters<RenderPass['encode']>[0]): void {
    this.#colorAttachment.view = ctx.colorView;
    const desc = this.coalesceTarget ? this.#colorOnlyDesc : this.#withDepthDesc;
    if (!this.coalesceTarget) this.#depthAttachment.view = ctx.depthView;
    const rp = ctx.encoder.beginRenderPass(desc);
    try {
      // Clear establishes clean HDR backdrop target; ColorPassCoalescer shares it when depthless.
    } finally {
      rp.end();
      this.#colorAttachment.view = undefined as unknown as GPUTextureView;
      this.#depthAttachment.view = undefined as unknown as GPUTextureView;
    }
  }

  destroy(): void {
    this.#colorAttachment.view = undefined as unknown as GPUTextureView;
    this.#depthAttachment.view = undefined as unknown as GPUTextureView;
  }
}

function el<T extends HTMLElement>(id: string): T | null {
  return document.getElementById(id) as T | null;
}

function buildEffectiveRingSpec(params: SystemSpaceWorkbenchParams): RingSpec {
  const preset = ringPresets[params.ringClass];
  const { spec } = ringSpecFromName(`wb-sys-${params.ringClass}-${params.starClass}`, {
    ringClass: params.ringClass,
    starClass: params.starClass,
    ...(preset?.light ? { light: preset.light } : {}),
  });
  const baseLuminosity = spec.star.luminositySun;
  const baseAngRadius = spec.star.angularRadiusRad;
  return {
    ...spec,
    condition: params.condition,
    oceanFraction: clamp(params.oceanFraction, 0.05, 0.9),
    star: {
      ...spec.star,
      luminositySun: clamp(baseLuminosity * params.coronaScale, 0.1, 8.0),
      angularRadiusRad: clamp(baseAngRadius * (0.65 + 0.35 * params.coronaScale), 0.002, 0.25),
    },
  };
}

async function main(): Promise<void> {
  const canvas = document.querySelector<HTMLCanvasElement>('canvas');
  const statsEl = el<HTMLPreElement>('stats');
  const controlsEl = el<HTMLDivElement>('controls');
  if (!canvas || !statsEl) return;

  const qs = new URLSearchParams(location.search);
  const initialPresetRaw = qs.get('preset') as SystemSpaceViewPreset | null;
  const initialPreset: SystemSpaceViewPreset =
    initialPresetRaw && initialPresetRaw in VIEW_PRESETS ? initialPresetRaw : 'whole-ring';

  const params: SystemSpaceWorkbenchParams = {
    preset: initialPreset,
    ringClass: 'orbital',
    starClass: 'G',
    condition: 'pristine',
    radiusR: 1.65,
    altR: 0.55,
    orbitDeg: 348,
    coronaScale: 1.0,
    shadowPhaseDeg: 30,
    launchArcProgress: 0.85,
    blendAlpha: 1.0,
    oceanFraction: 0.55,
    active: qs.get('active') !== '0',
    autoOrbit: qs.get('autoOrbit') !== '0',
    coalesced: qs.get('coalesced') !== '0',
    reducedMotion: qs.get('reducedMotion') === '1',
    quality: qs.get('tier') === 'low' ? 'low' : 'high',
    fovDeg: clamp(Number(qs.get('fov') ?? '63'), 20, 125),
    ...VIEW_PRESETS[initialPreset],
  };

  const qClass = qs.get('ringClass') as RingClass | null;
  if (qClass && ringClasses.some((r) => r.id === qClass)) params.ringClass = qClass;
  const qStar = qs.get('starClass') as StarClass | null;
  if (qStar && starClasses.some((s) => s.id === qStar)) params.starClass = qStar;
  const qCond = qs.get('condition') as Condition | null;
  if (qCond === 'pristine' || qCond === 'weathered' || qCond === 'failing' || qCond === 'wrecked') {
    params.condition = qCond;
  }

  if (qs.get('hud') === '0') {
    statsEl.hidden = true;
    if (controlsEl) controlsEl.hidden = true;
  }

  const selPreset = el<HTMLSelectElement>('sel-preset');
  const selClass = el<HTMLSelectElement>('sel-class');
  const selStar = el<HTMLSelectElement>('sel-star');
  const selCond = el<HTMLSelectElement>('sel-cond');
  const rngRadius = el<HTMLInputElement>('rng-radius');
  const rngAlt = el<HTMLInputElement>('rng-alt');
  const rngOrbit = el<HTMLInputElement>('rng-orbit');
  const rngCorona = el<HTMLInputElement>('rng-corona');
  const rngShadow = el<HTMLInputElement>('rng-shadow');
  const rngArc = el<HTMLInputElement>('rng-arc');
  const rngAlpha = el<HTMLInputElement>('rng-alpha');
  const rngOcean = el<HTMLInputElement>('rng-ocean');
  const valRadius = el<HTMLSpanElement>('val-radius');
  const valAlt = el<HTMLSpanElement>('val-alt');
  const valOrbit = el<HTMLSpanElement>('val-orbit');
  const valCorona = el<HTMLSpanElement>('val-corona');
  const valShadow = el<HTMLSpanElement>('val-shadow');
  const valArc = el<HTMLSpanElement>('val-arc');
  const valAlpha = el<HTMLSpanElement>('val-alpha');
  const valOcean = el<HTMLSpanElement>('val-ocean');
  const chkActive = el<HTMLInputElement>('chk-active');
  const chkOrbit = el<HTMLInputElement>('chk-orbit');
  const chkCoalesce = el<HTMLInputElement>('chk-coalesce');
  const chkReduced = el<HTMLInputElement>('chk-reduced');
  const btnTier = el<HTMLButtonElement>('btn-tier');
  const btnReset = el<HTMLButtonElement>('btn-reset');

  if (selClass) {
    for (const rc of ringClasses) {
      const opt = document.createElement('option');
      opt.value = rc.id;
      opt.textContent = `${rc.id} (${rc.name})`;
      selClass.appendChild(opt);
    }
  }
  if (selStar) {
    for (const sc of starClasses) {
      const opt = document.createElement('option');
      opt.value = sc.id;
      opt.textContent = `${sc.id} · ${sc.name}`;
      selStar.appendChild(opt);
    }
  }

  let ring = buildEffectiveRingSpec(params);
  let dragYawRad = 0;
  let dragPitchRad = 0;
  let dragging = false;
  let lastPtrX = 0;
  let lastPtrY = 0;

  initObs({ thread: 'main', dev: true });
  const latestHists = new Map<string, ObsRecord & { k: 'hist' }>();
  const obsErrors: string[] = [];
  const hub = startHub({
    endpoint: OBS_ENDPOINT,
    ctx: {
      build: 'workbench',
      gen: ring.gen,
      address: `system-space:${params.ringClass}`,
      quality: params.quality,
      gpu: '?',
      session: crypto.randomUUID(),
    },
    ports: [],
    flushMs: 250,
    telemetry: false,
    observePage: true,
  });
  hub.addSink({
    name: 'system-space-workbench',
    write(records) {
      for (const rec of records) {
        if (rec.k === 'hist') latestHists.set(rec.n, rec);
        else if (rec.k === 'error') obsErrors.push(rec.msg);
      }
    },
  });

  const backdrop = new SystemSpaceBackdropPass();
  const spacePass = createSystemSpacePass() as SystemSpacePass;
  const view = new FakeView();
  let fatal = '';
  let ready = false;
  let adapterLabel = 'unknown';
  let uncapturedErrors = 0;
  let frameCount = 0;
  let simTimeS = 0;

  const renderer = new Renderer({
    canvas,
    view,
    flags: new Set([SYSTEM_SPACE_FLAG]),
    passes: [
      { id: 'backdrop', module: { default: () => backdrop } },
      { id: 'system-space', module: { default: () => spacePass, flag: SYSTEM_SPACE_FLAG } },
    ],
    quality: params.quality,
    readable: true,
    onDevice: (gpu) => {
      adapterLabel = `${gpu.info.vendor || 'gpu'} · ${gpu.info.architecture || gpu.info.device || 'webgpu'}`;
      gpu.device.addEventListener('uncapturederror', () => {
        uncapturedErrors += 1;
      });
    },
    onFatal: (reason) => {
      fatal = reason;
      statsEl.textContent = `WebGPU unavailable: ${reason}`;
    },
  });

  const syncControlReadouts = (): void => {
    if (selPreset) selPreset.value = params.preset;
    if (selClass) selClass.value = params.ringClass;
    if (selStar) selStar.value = params.starClass;
    if (selCond) selCond.value = params.condition;
    if (rngRadius) rngRadius.value = params.radiusR.toFixed(2);
    if (rngAlt) rngAlt.value = params.altR.toFixed(2);
    if (rngOrbit) rngOrbit.value = String(Math.round(((params.orbitDeg % 360) + 360) % 360));
    if (rngCorona) rngCorona.value = params.coronaScale.toFixed(2);
    if (rngShadow)
      rngShadow.value = String(Math.round(((params.shadowPhaseDeg % 360) + 360) % 360));
    if (rngArc) rngArc.value = params.launchArcProgress.toFixed(2);
    if (rngAlpha) rngAlpha.value = params.blendAlpha.toFixed(2);
    if (rngOcean) rngOcean.value = params.oceanFraction.toFixed(2);
    if (valRadius) valRadius.textContent = `${params.radiusR.toFixed(2)} R`;
    if (valAlt) valAlt.textContent = `${params.altR >= 0 ? '+' : ''}${params.altR.toFixed(2)} R`;
    if (valOrbit) valOrbit.textContent = `${Math.round(((params.orbitDeg % 360) + 360) % 360)}°`;
    if (valCorona) valCorona.textContent = `${params.coronaScale.toFixed(2)}×`;
    if (valShadow)
      valShadow.textContent = `${Math.round(((params.shadowPhaseDeg % 360) + 360) % 360)}°`;
    if (valArc) valArc.textContent = params.launchArcProgress.toFixed(2);
    if (valAlpha) valAlpha.textContent = params.blendAlpha.toFixed(2);
    if (valOcean) valOcean.textContent = `${Math.round(params.oceanFraction * 100)}%`;
    if (chkActive) chkActive.checked = params.active;
    if (chkOrbit) chkOrbit.checked = params.autoOrbit;
    if (chkCoalesce) chkCoalesce.checked = params.coalesced;
    if (chkReduced) chkReduced.checked = params.reducedMotion;
    if (btnTier) btnTier.textContent = `Tier: ${params.quality}`;
  };

  const applyRingAndPass = (): void => {
    ring = buildEffectiveRingSpec(params);
    renderer.setRing(ring);
    backdrop.coalesceTarget = params.coalesced;
    spacePass.setReducedMotion(params.reducedMotion);

    const basis = buildOrbitCameraBasis(
      params.radiusR,
      params.altR,
      params.orbitDeg,
      dragYawRad,
      dragPitchRad,
    );
    const rM = ring.radiusM;
    const snap: SystemSpaceSnapshot = {
      active: params.active,
      blendAlpha: params.blendAlpha,
      camStarPosM: [basis.posR[0] * rM, basis.posR[1] * rM, basis.posR[2] * rM],
      camForward: basis.forward,
      camRight: basis.right,
      camUp: basis.up,
      fovRad: params.fovDeg * DEG_TO_RAD,
      launchArcProgress: params.launchArcProgress,
      gateAnglesRad: [0.35, 1.95, 3.65, 5.15],
      shadowPhaseRad: params.shadowPhaseDeg * DEG_TO_RAD,
    };
    spacePass.setSystemState(snap);
    view.set(
      {
        ts0: 0,
        s: 100,
        u: 0,
        h: 500,
        yaw: 0,
        pitch: 0,
        fovRad: params.fovDeg * DEG_TO_RAD,
        timeS: simTimeS,
      },
      true,
    );
  };

  const syncCanvasSize = (w?: number, h?: number): void => {
    const pw = Math.max(1, Math.round(w ?? window.innerWidth));
    const ph = Math.max(1, Math.round(h ?? window.innerHeight));
    if (canvas.width !== pw || canvas.height !== ph) {
      canvas.width = pw;
      canvas.height = ph;
    }
    renderer.resize(pw, ph, 1);
    canvas.style.width = `${w ?? window.innerWidth}px`;
    canvas.style.height = `${h ?? window.innerHeight}px`;
  };

  syncCanvasSize();
  window.addEventListener('resize', () => {
    if (qs.get('bench') !== '1') syncCanvasSize();
  });

  syncControlReadouts();
  applyRingAndPass();

  try {
    await renderer.start();
    ready = true;
  } catch (err) {
    fatal = err instanceof Error ? err.message : String(err);
    obsErrors.push(fatal);
  }

  // Interactive pointer drag look + wheel radial zoom + keyboard reset.
  canvas.addEventListener('pointerdown', (e) => {
    dragging = true;
    lastPtrX = e.clientX;
    lastPtrY = e.clientY;
    canvas.setPointerCapture(e.pointerId);
  });
  canvas.addEventListener('pointermove', (e) => {
    if (!dragging) return;
    dragYawRad = clamp(dragYawRad + (e.clientX - lastPtrX) * 0.005, -2.6, 2.6);
    dragPitchRad = clamp(dragPitchRad - (e.clientY - lastPtrY) * 0.005, -1.25, 1.25);
    lastPtrX = e.clientX;
    lastPtrY = e.clientY;
    applyRingAndPass();
  });
  canvas.addEventListener('pointerup', () => {
    dragging = false;
  });
  canvas.addEventListener(
    'wheel',
    (e) => {
      e.preventDefault();
      params.radiusR = clamp(params.radiusR * (1 + e.deltaY * 0.001), 0.22, 2.8);
      syncControlReadouts();
      applyRingAndPass();
    },
    { passive: false },
  );

  const resetCurrentPreset = (): void => {
    const p = VIEW_PRESETS[params.preset];
    Object.assign(params, p);
    dragYawRad = 0;
    dragPitchRad = 0;
    syncControlReadouts();
    applyRingAndPass();
  };

  btnReset?.addEventListener('click', resetCurrentPreset);
  window.addEventListener('keydown', (e) => {
    if (e.code === 'KeyR' && !e.ctrlKey && !e.metaKey && !e.altKey) resetCurrentPreset();
  });

  selPreset?.addEventListener('change', () => {
    const next = selPreset.value as SystemSpaceViewPreset;
    if (next in VIEW_PRESETS) {
      params.preset = next;
      resetCurrentPreset();
    }
  });
  selClass?.addEventListener('change', () => {
    params.ringClass = selClass.value as RingClass;
    syncControlReadouts();
    applyRingAndPass();
  });
  selStar?.addEventListener('change', () => {
    params.starClass = selStar.value as StarClass;
    syncControlReadouts();
    applyRingAndPass();
  });
  selCond?.addEventListener('change', () => {
    params.condition = selCond.value as Condition;
    syncControlReadouts();
    applyRingAndPass();
  });

  const bindRange = (input: HTMLInputElement | null, onUpdate: (v: number) => void): void => {
    input?.addEventListener('input', () => {
      onUpdate(Number(input.value));
      syncControlReadouts();
      applyRingAndPass();
    });
  };
  bindRange(rngRadius, (v) => {
    params.radiusR = clamp(v, 0.22, 2.8);
  });
  bindRange(rngAlt, (v) => {
    params.altR = clamp(v, -1.3, 1.3);
  });
  bindRange(rngOrbit, (v) => {
    params.orbitDeg = ((v % 360) + 360) % 360;
  });
  bindRange(rngCorona, (v) => {
    params.coronaScale = clamp(v, 0.25, 4.0);
  });
  bindRange(rngShadow, (v) => {
    params.shadowPhaseDeg = ((v % 360) + 360) % 360;
  });
  bindRange(rngArc, (v) => {
    params.launchArcProgress = clamp(v, 0, 1);
  });
  bindRange(rngAlpha, (v) => {
    params.blendAlpha = clamp(v, 0, 1);
  });
  bindRange(rngOcean, (v) => {
    params.oceanFraction = clamp(v, 0.05, 0.9);
  });

  chkActive?.addEventListener('change', () => {
    params.active = chkActive.checked;
    applyRingAndPass();
  });
  chkOrbit?.addEventListener('change', () => {
    params.autoOrbit = chkOrbit.checked;
  });
  chkCoalesce?.addEventListener('change', () => {
    params.coalesced = chkCoalesce.checked;
    applyRingAndPass();
  });
  chkReduced?.addEventListener('change', () => {
    params.reducedMotion = chkReduced.checked;
    applyRingAndPass();
  });
  btnTier?.addEventListener('click', () => {
    params.quality = params.quality === 'low' ? 'high' : 'low';
    renderer.setQuality(params.quality);
    syncControlReadouts();
  });

  const readHist = (name: string): SystemSpaceHistogramSnapshot => {
    const h = latestHists.get(name);
    return h
      ? { count: h.count, p50: h.p50, p95: h.p95, p99: h.p99, max: h.max }
      : { count: 0, p50: 0, p95: 0, p99: 0, max: 0 };
  };

  const control: SystemSpaceWorkbenchControl = {
    setScene(opts) {
      if (opts.preset && opts.preset in VIEW_PRESETS) {
        params.preset = opts.preset;
        Object.assign(params, VIEW_PRESETS[opts.preset]);
      }
      if (opts.ringClass !== undefined) params.ringClass = opts.ringClass;
      if (opts.starClass !== undefined) params.starClass = opts.starClass;
      if (opts.condition !== undefined) params.condition = opts.condition;
      if (opts.radiusR !== undefined) params.radiusR = clamp(opts.radiusR, 0.22, 2.8);
      if (opts.altR !== undefined) params.altR = clamp(opts.altR, -1.3, 1.3);
      if (opts.orbitDeg !== undefined) params.orbitDeg = ((opts.orbitDeg % 360) + 360) % 360;
      if (opts.coronaScale !== undefined) params.coronaScale = clamp(opts.coronaScale, 0.25, 4.0);
      if (opts.shadowPhaseDeg !== undefined) {
        params.shadowPhaseDeg = ((opts.shadowPhaseDeg % 360) + 360) % 360;
      }
      if (opts.launchArcProgress !== undefined) {
        params.launchArcProgress = clamp(opts.launchArcProgress, 0, 1);
      }
      if (opts.blendAlpha !== undefined) params.blendAlpha = clamp(opts.blendAlpha, 0, 1);
      if (opts.oceanFraction !== undefined) {
        params.oceanFraction = clamp(opts.oceanFraction, 0.05, 0.9);
      }
      if (opts.active !== undefined) params.active = opts.active;
      if (opts.autoOrbit !== undefined) params.autoOrbit = opts.autoOrbit;
      if (opts.coalesced !== undefined) params.coalesced = opts.coalesced;
      if (opts.reducedMotion !== undefined) params.reducedMotion = opts.reducedMotion;
      if (opts.fovDeg !== undefined) params.fovDeg = clamp(opts.fovDeg, 20, 125);
      if (opts.quality !== undefined) {
        params.quality = opts.quality;
        renderer.setQuality(params.quality);
      }
      if (opts.width !== undefined && opts.height !== undefined) {
        syncCanvasSize(opts.width, opts.height);
      }
      if (opts.hud !== undefined) {
        statsEl.hidden = !opts.hud;
        if (controlsEl) controlsEl.hidden = !opts.hud;
      }
      dragYawRad = 0;
      dragPitchRad = 0;
      syncControlReadouts();
      applyRingAndPass();
    },
    stepFrames(n: number) {
      if (!ready) return;
      for (let i = 0; i < n; i++) {
        simTimeS += 1 / 60;
        applyRingAndPass();
        renderer.frame();
        frameCount += 1;
      }
    },
    resetHistograms() {
      latestHists.clear();
      frameCount = 0;
    },
    stats() {
      return {
        ready,
        fatal,
        adapter: adapterLabel,
        frames: frameCount,
        errors: obsErrors.slice(),
        uncapturedErrors,
        passStats: { ...spacePass.stats },
        params: { ...params },
        hists: {
          [gpuPassMetric('system-space')]: readHist(gpuPassMetric('system-space')),
          [gpuPassMetric('workbench-backdrop')]: readHist(gpuPassMetric('workbench-backdrop')),
          [frameMetric('render')]: readHist(frameMetric('render')),
        },
      };
    },
  };

  (globalThis as { __systemSpaceWorkbench?: SystemSpaceWorkbenchControl }).__systemSpaceWorkbench =
    control;

  let prevTimestamp: number | undefined;
  const loop = (now: number): void => {
    const dt = prevTimestamp === undefined ? 1 / 60 : clamp((now - prevTimestamp) * 0.001, 0, 0.1);
    prevTimestamp = now;
    if (ready) {
      if (params.autoOrbit && !dragging && !params.reducedMotion && params.active) {
        params.orbitDeg = (params.orbitDeg + dt * 9.0) % 360;
        params.shadowPhaseDeg = (params.shadowPhaseDeg + dt * 6.0) % 360;
        if (rngOrbit) rngOrbit.value = String(Math.round(params.orbitDeg));
        if (valOrbit) valOrbit.textContent = `${Math.round(params.orbitDeg)}°`;
        if (rngShadow) rngShadow.value = String(Math.round(params.shadowPhaseDeg));
        if (valShadow) valShadow.textContent = `${Math.round(params.shadowPhaseDeg)}°`;
      }
      simTimeS += dt;
      applyRingAndPass();
      renderer.frame(now);
      frameCount += 1;

      if (!statsEl.hidden && frameCount % 12 === 0) {
        const gSys = readHist(gpuPassMetric('system-space'));
        const gBg = readHist(gpuPassMetric('workbench-backdrop'));
        const gFrame = readHist(frameMetric('render'));
        const st = spacePass.stats;
        const rKm = Math.round(ring.radiusM / 1000).toLocaleString();
        const gpuLine = st.lastCoalesced
          ? `gpu.shared-pass p50=${gBg.p50.toFixed(3)} p95=${gBg.p95.toFixed(3)} ms`
          : `gpu.system-space p50=${gSys.p50.toFixed(3)} p95=${gSys.p95.toFixed(3)} ms`;
        statsEl.textContent = [
          `render-system-space · ${adapterLabel} · ${params.quality} (${canvas.width}x${canvas.height})`,
          `ring=${params.ringClass} R=${rKm} km star=${params.starClass} cond=${params.condition} | errors=${uncapturedErrors}`,
          `active=${st.lastActive} draws=${st.lastDrawCalls} coalesced=${st.lastCoalesced} corona=${params.coronaScale.toFixed(2)}x`,
          `${gpuLine} | render.frame p50=${gFrame.p50.toFixed(3)} ms`,
        ].join('\n');
      }
    }
    requestAnimationFrame(loop);
  };
  requestAnimationFrame(loop);
}

if (typeof document !== 'undefined' && document.getElementById('sel-preset') !== null) {
  void main();
}
