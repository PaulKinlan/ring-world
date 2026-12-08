// Interactive workbench + window.__wb driver for M1.5 Hillaire atmosphere (`?flags=atmo-hifi`)
// side-by-side / A-B against M1 single-scatter, across laptop & hero tiers and reference views.
import {
  absS,
  type FrameContext,
  type GenBroadcast,
  type GenJob,
  type GenResult,
  OBS_ENDPOINT,
  type ObsRecord,
  type OverviewData,
  PROTOCOL_VERSION,
  type Quality,
  type QualityLevel,
  type RenderPass,
  type RingSpec,
} from '@arcward/core';
import { createLightSample, lightAtInto, timeForDayFraction } from '@arcward/light';
import { initObs, startHub } from '@arcward/obs';
import { JobPool } from '@arcward/transport';
import { createAtmospherePass } from '../atmosphere/pass.ts';
import { Renderer } from '../frame/renderer.ts';
import { FakeView } from '../frame/testing.ts';
import { skyLightFill } from '../sky/light-compat.ts';
import { createSkyPass } from '../sky/pass.ts';
import { SKY_PRESETS, type SkyPresetId, skyPresetById } from '../sky/presets.ts';
import { DEFAULT_TERRAIN_MATERIALS } from '../terrain/materials.ts';
import { TerrainPass, flag as terrainFlag } from '../terrain/pass.ts';
import { createSelectScratch, selectTilesInto } from '../terrain/select.ts';
import {
  generateSyntheticTile,
  syntheticHeightAt,
  syntheticMaterial,
} from '../terrain/synthetic.ts';
import { AtmosphereHifiApplyPass } from './apply-pass.ts';
import { HifiSkyPass } from './hifi-sky-pass.ts';
import { createAtmosphereHifiPass, flag as hifiFlag } from './pass.ts';
import { HIFI_ATMOS_QUALITY_SETTINGS } from './tiers.ts';

const DEG = Math.PI / 180;
const MIN_ALT_M = 2;
const MAX_ALT_M = 50_000;

export type HifiWorkbenchMode = 'hifi' | 'm1';

export interface HifiSceneOptions {
  readonly mode?: HifiWorkbenchMode;
  readonly tier?: QualityLevel;
  readonly preset?: SkyPresetId;
  readonly timeFrac?: number;
  readonly heightM?: number;
  readonly yaw?: number;
  readonly pitch?: number;
  readonly fovDeg?: number;
  readonly faceSun?: boolean;
  readonly hazeScale?: number;
  readonly archBrightness?: number;
  readonly playing?: boolean;
  readonly sweeping?: boolean;
  readonly hud?: boolean;
}

export interface HifiRefViewSpec {
  readonly id: string;
  readonly label: string;
  readonly opts: HifiSceneOptions;
}

export const HIFI_REFERENCE_VIEWS: readonly HifiRefViewSpec[] = [
  {
    id: 'first-light',
    label: 'First Light',
    opts: {
      preset: 'orbital',
      timeFrac: 0.252,
      heightM: 250,
      faceSun: true,
      pitch: 0.04,
      fovDeg: 68,
    },
  },
  {
    id: 'into-the-star',
    label: 'Into the Star',
    opts: {
      preset: 'orbital',
      timeFrac: 0.258,
      heightM: 600,
      faceSun: true,
      pitch: 0.05,
      fovDeg: 64,
    },
  },
  {
    id: 'high-day',
    label: 'High Day',
    opts: { preset: 'orbital', timeFrac: 0.5, heightM: 900, yaw: 0.35, pitch: -0.02, fovDeg: 68 },
  },
  {
    id: 'long-dusk',
    label: 'Long Dusk',
    opts: {
      preset: 'orbital',
      timeFrac: 0.747,
      heightM: 1200,
      faceSun: true,
      pitch: 0.02,
      fovDeg: 68,
    },
  },
  {
    id: 'arch',
    label: 'The Arch',
    opts: { preset: 'orbital', timeFrac: 0.42, heightM: 120, yaw: 0.06, pitch: 0.52, fovDeg: 74 },
  },
  {
    id: 'small-ring',
    label: 'Small Ring',
    opts: { preset: 'small', timeFrac: 0.35, heightM: 80, yaw: 0.08, pitch: 0.52, fovDeg: 74 },
  },
];

function altSliderToMetres(t: number): number {
  const c = Math.max(0, Math.min(1, t));
  return MIN_ALT_M * (MAX_ALT_M / MIN_ALT_M) ** c;
}

function metresToAltSlider(m: number): number {
  const c = Math.max(MIN_ALT_M, Math.min(MAX_ALT_M, m));
  return Math.log(c / MIN_ALT_M) / Math.log(MAX_ALT_M / MIN_ALT_M);
}

function formatDistance(m: number): string {
  return m >= 1000 ? `${(m / 1000).toFixed(1)} km` : `${Math.round(m)} m`;
}

/** Synthesizes terrain-matched OverviewData so distant arch albedo matches local synthetic relief. */
function buildMatchedOverview(ring: RingSpec, width = 1024, height = 32): OverviewData {
  const ringKey = `${ring.gen}:${ring.seed.toString(16)}`;
  const albedo = new Uint8Array(width * height * 4);
  const heights = new Float32Array(width * height);
  const halfW = 0.5 * ring.widthM;
  for (let row = 0; row < height; row++) {
    const u = (((row + 0.5) / height) * 2 - 1) * halfW;
    for (let col = 0; col < width; col++) {
      const s = ((col + 0.5) / width) * ring.circumferenceM;
      const idx = row * width + col;
      const h = syntheticHeightAt(ring, 0, s, u, 0);
      heights[idx] = h;
      const matId = syntheticMaterial(h, 0.08);
      const colRgb = DEFAULT_TERRAIN_MATERIALS[matId]?.baseColorRGB ?? [0.3, 0.4, 0.25];
      const enc = (v: number) => Math.round(Math.min(1, Math.max(0, v)) * 255);
      albedo[idx * 4] = enc(colRgb[0] ?? 0.3);
      albedo[idx * 4 + 1] = enc(colRgb[1] ?? 0.4);
      albedo[idx * 4 + 2] = enc(colRgb[2] ?? 0.25);
      albedo[idx * 4 + 3] = matId === 0 ? 255 : 0;
    }
  }
  return { ringKey, width, height, rows: [0, height], albedo, heights };
}

/** Gated pass wrapper allowing zero-allocation single-frame mode toggling (M1 <-> M1.5). */
function wrapModePass(pass: RenderPass, isActive: () => boolean): RenderPass {
  return {
    name: pass.name,
    order: pass.order,
    init: (device, ring) => pass.init(device, ring),
    setRing: (ring) => pass.setRing(ring),
    destroy: () => pass.destroy?.(),
    encode(ctx: FrameContext): void {
      if (isActive()) pass.encode(ctx);
    },
  };
}

export async function mountAtmosphereHifiWorkbench(): Promise<void> {
  const q = new URLSearchParams(location.search);
  const num = (k: string, d: number) => {
    const v = Number(q.get(k));
    return q.has(k) && Number.isFinite(v) ? v : d;
  };

  const canvas = document.getElementById('hifi-canvas') as HTMLCanvasElement;
  const hudEl = document.getElementById('hud') as HTMLElement;
  const statsEl = document.getElementById('stats') as HTMLElement;
  const dockEl = document.getElementById('dock') as HTMLElement;
  const errEl = document.getElementById('err') as HTMLElement;
  const modesEl = document.getElementById('modes') as HTMLElement;
  const tiersEl = document.getElementById('tiers') as HTMLElement;
  const presetsEl = document.getElementById('presets') as HTMLElement;
  const viewsEl = document.getElementById('views') as HTMLElement;
  const timeInput = document.getElementById('time') as HTMLInputElement;
  const timeVal = document.getElementById('time-val') as HTMLElement;
  const playBtn = document.getElementById('play') as HTMLButtonElement;
  const sweepBtn = document.getElementById('sweep') as HTMLButtonElement;
  const altInput = document.getElementById('alt') as HTMLInputElement;
  const altVal = document.getElementById('alt-val') as HTMLElement;
  const hazeScaleInput = document.getElementById('haze-scale') as HTMLInputElement;
  const hazeScaleVal = document.getElementById('haze-scale-val') as HTMLElement;
  const archBrightInput = document.getElementById('arch-bright') as HTMLInputElement;
  const archBrightVal = document.getElementById('arch-bright-val') as HTMLElement;
  const toggleBtn = document.getElementById('toggle-hud') as HTMLButtonElement;

  const initialPresetId = (q.get('preset') as SkyPresetId | null) ?? 'orbital';
  const startPreset = SKY_PRESETS.some((p) => p.id === initialPresetId)
    ? skyPresetById(initialPresetId)
    : skyPresetById('orbital');

  const startMode: HifiWorkbenchMode = q.get('mode') === 'm1' ? 'm1' : 'hifi';
  const startTier: QualityLevel = q.get('tier') === 'laptop' ? 'laptop' : 'hero';

  const state = {
    mode: startMode,
    tier: startTier,
    presetId: startPreset.id,
    spec: startPreset.spec,
    yaw: num('yaw', 0),
    pitch: num('pitch', 0.02),
    fovDeg: num('fov', 68),
    heightM: num('h', 450),
    timeFrac: num('t', 0.5),
    hazeScale: num('hazeScale', 1.0),
    archBrightness: num('archBrightness', 1.0),
    playing: q.get('still') !== '1' && q.get('play') === '1',
    sweeping: q.get('sweep') === '1',
    hud: q.get('hud') !== '0',
    panRate: 0,
    ready: false,
    fatal: '',
    adapter: '',
    fps: 0,
    viewportW: 1,
    viewportH: 1,
  };

  const toRendererQuality = (t: QualityLevel): Quality => (t === 'hero' ? 'high' : 'low');

  initObs({ thread: 'main', dev: true });
  const latest = new Map<string, ObsRecord & { k: 'hist' }>();
  const errors: string[] = [];
  const hub = startHub({
    endpoint: OBS_ENDPOINT,
    ctx: {
      build: 'workbench',
      gen: state.spec.gen,
      address: `preset:${state.presetId}`,
      quality: toRendererQuality(state.tier),
      gpu: '?',
      session: crypto.randomUUID(),
    },
    ports: [],
    flushMs: 1500,
    telemetry: q.get('telemetry') === '1',
    observePage: true,
  });
  hub.addSink({
    name: 'atmo-hifi-workbench',
    write(records) {
      for (const r of records) {
        if (r.k === 'hist') latest.set(r.n, r);
        else if (r.k === 'error') errors.push(r.msg);
        else if (r.k === 'event' && r.n === 'gpu' && r.d) {
          state.adapter = String(r.d.description || r.d.vendor || '');
          hub.setContext({ gpu: state.adapter || '?' });
        }
      }
    },
  });

  const workers: Worker[] = [];
  const jobPorts: MessagePort[] = [];
  for (let i = 0; i < 2; i++) {
    const w = new Worker(new URL('../terrain/synthetic.worker.ts', import.meta.url), {
      type: 'module',
    });
    const jobCh = new MessageChannel();
    const obsCh = new MessageChannel();
    hub.addPort(obsCh.port1);
    w.postMessage(
      {
        v: PROTOCOL_VERSION,
        type: 'init',
        index: i,
        flags: [hifiFlag, terrainFlag],
        jobs: jobCh.port2,
        obs: obsCh.port2,
      },
      [jobCh.port2, obsCh.port2],
    );
    workers.push(w);
    jobPorts.push(jobCh.port1);
  }
  const pool = new JobPool<GenJob, GenResult>(jobPorts, { maxInFlightPerWorker: 2 });
  const initialBroadcast: GenBroadcast = {
    v: PROTOCOL_VERSION,
    type: 'setRing',
    spec: state.spec,
  };
  pool.broadcast(initialBroadcast);

  const view = new FakeView();
  const preparePass = createAtmosphereHifiPass();
  preparePass.setTierOverride(state.tier);
  preparePass.setDials({
    hazeScale: state.hazeScale,
    archBrightness: state.archBrightness,
  });
  const hifiSkyPass = new HifiSkyPass(preparePass);
  const hifiApplyPass = new AtmosphereHifiApplyPass(preparePass);
  const m1SkyPass = createSkyPass();
  const terrainPass = new TerrainPass({ pool, initialQuality: toRendererQuality(state.tier) });
  const m1AtmosPass = createAtmospherePass();

  const isHifi = () => state.mode === 'hifi';
  const isM1 = () => state.mode === 'm1';

  const renderer = new Renderer({
    canvas,
    flags: new Set([hifiFlag, terrainFlag]),
    quality: toRendererQuality(state.tier),
    view,
    readable: q.get('readable') === '1',
    passes: [
      {
        id: 'atmosphere-hifi',
        module: { default: () => wrapModePass(preparePass, isHifi), flag: hifiFlag },
      },
      { id: 'terrain', module: { default: () => terrainPass, flag: terrainFlag } },
      {
        id: 'hifi-sky',
        module: { default: () => wrapModePass(hifiSkyPass, isHifi), flag: hifiFlag },
      },
      { id: 'sky', module: { default: () => wrapModePass(m1SkyPass, isM1) } },
      {
        id: 'atmo-hifi-apply',
        module: { default: () => wrapModePass(hifiApplyPass, isHifi), flag: hifiFlag },
      },
      { id: 'atmosphere', module: { default: () => wrapModePass(m1AtmosPass, isM1) } },
    ],
    onFatal(reason) {
      state.fatal = reason;
      errEl.textContent = reason;
      errEl.hidden = false;
    },
  });
  renderer.uniforms.lightFill = skyLightFill;
  renderer.setRing(state.spec);

  const localLightScratch = createLightSample();
  const computeFaceSunYaw = (spec: RingSpec, hMetres: number, timeFrac: number): number => {
    const t = timeForDayFraction(spec, 0, timeFrac);
    if (spec.light.kind === 'squares') {
      const sy = -(0 / spec.radiusM);
      const sz = 1 - hMetres / spec.radiusM;
      return Math.abs(sy) < 1e-6 && sz > 0 ? 0 : Math.atan2(sy, 1);
    }
    lightAtInto(spec, 0, 0, t, localLightScratch);
    const sd = localLightScratch.sunDirLocal;
    return Math.hypot(sd[0], sd[1]) > 1e-4 ? Math.atan2(sd[1], sd[0]) : state.yaw;
  };

  const applyCanvasScale = () => {
    const cssW = Math.max(1, canvas.clientWidth || window.innerWidth);
    const cssH = Math.max(1, canvas.clientHeight || window.innerHeight);
    const baseDpr = q.get('dpr') ? Number(q.get('dpr')) : Math.min(window.devicePixelRatio || 1, 2);
    const scale = state.mode === 'hifi' ? HIFI_ATMOS_QUALITY_SETTINGS[state.tier].internalScale : 1;
    const rw = Math.max(1, Math.round(cssW * baseDpr * scale));
    const rh = Math.max(1, Math.round(cssH * baseDpr * scale));
    state.viewportW = rw;
    state.viewportH = rh;
    if (canvas.width !== rw || canvas.height !== rh) {
      canvas.width = rw;
      canvas.height = rh;
      renderer.resize(rw, rh, 1);
    }
  };

  const scratch = createSelectScratch(512);
  const preloadVisibleTiles = () => {
    const w = Math.max(1, canvas.width || window.innerWidth);
    const h = Math.max(1, canvas.height || window.innerHeight);
    const groundH = syntheticHeightAt(state.spec, 0, 0, 0);
    const camH = Math.max(groundH + 2, state.heightM);
    selectTilesInto(
      {
        ring: state.spec,
        cam: { ts0: 0, s: 0, u: 0, h: camH },
        yaw: state.yaw,
        pitch: state.pitch,
        fovRad: state.fovDeg * DEG,
        aspect: w / h,
        viewportHeight: h,
        quality: toRendererQuality(state.tier),
        refH: groundH,
        frustumCull: true,
      },
      scratch,
    );
    const ringKey = `${state.spec.gen}:${state.spec.seed.toString(16)}`;
    for (let i = 0; i < scratch.count; i++) {
      const key = scratch.tiles[i]?.key;
      if (key && key.level >= 5) {
        terrainPass.preloadTile(generateSyntheticTile(state.spec, ringKey, key));
      }
    }
  };

  const syncView = (jump = true) => {
    const groundH = syntheticHeightAt(state.spec, 0, 0, 0);
    const camH = Math.max(groundH + 2, state.heightM);
    const timeS = timeForDayFraction(state.spec, 0, state.timeFrac);
    view.set(
      {
        ts0: 0,
        s: 0,
        u: 0,
        h: camH,
        yaw: state.yaw,
        pitch: state.pitch,
        fovRad: state.fovDeg * DEG,
        timeS,
      },
      jump,
    );
  };

  const hideAllChrome = q.get('hud') === '0';
  const syncHudVisibility = () => {
    hudEl.hidden = !state.hud;
    statsEl.hidden = !state.hud;
    dockEl.hidden = !state.hud;
    toggleBtn.hidden = hideAllChrome && !state.hud;
    toggleBtn.textContent = state.hud ? 'Hide UI (H)' : 'Show UI (H)';
  };

  const syncControls = () => {
    for (const b of modesEl.querySelectorAll<HTMLButtonElement>('button')) {
      b.dataset.active = b.dataset.mode === state.mode ? '1' : '0';
    }
    for (const b of tiersEl.querySelectorAll<HTMLButtonElement>('button')) {
      b.dataset.active = b.dataset.tier === state.tier ? '1' : '0';
    }
    for (const b of presetsEl.querySelectorAll<HTMLButtonElement>('button')) {
      b.dataset.active = b.dataset.id === state.presetId ? '1' : '0';
    }
    timeInput.value = String(Math.round(state.timeFrac * 1000));
    const hrs = Math.floor(state.timeFrac * 24) % 24;
    const mins = Math.floor((state.timeFrac * 24 - hrs) * 60);
    const phaseLabel =
      state.timeFrac > 0.3 && state.timeFrac < 0.7
        ? 'day'
        : state.timeFrac < 0.2 || state.timeFrac > 0.8
          ? 'night'
          : 'dusk / dawn';
    timeVal.textContent = `${String(hrs).padStart(2, '0')}:${String(mins).padStart(2, '0')} · ${phaseLabel}`;
    playBtn.textContent = state.playing ? 'Pause' : 'Play';
    sweepBtn.dataset.active = state.sweeping ? '1' : '0';
    altInput.value = String(Math.round(metresToAltSlider(state.heightM) * 1000));
    altVal.textContent = formatDistance(state.heightM);
    hazeScaleInput.value = String(Math.round(state.hazeScale * 100));
    hazeScaleVal.textContent = state.hazeScale.toFixed(2);
    archBrightInput.value = String(Math.round(state.archBrightness * 100));
    archBrightVal.textContent = state.archBrightness.toFixed(2);

    const tierLabel = state.mode === 'hifi' ? state.tier : 'm1';
    hudEl.innerHTML =
      `<strong>${state.mode === 'hifi' ? 'M1.5 Hillaire' : 'M1 Single-Scatter'}</strong> (${tierLabel}) · ` +
      `<strong>${skyPresetById(state.presetId).label}</strong> · ` +
      `hazeScale ${state.hazeScale.toFixed(2)} · arch ${state.archBrightness.toFixed(2)} · ` +
      `alt ${formatDistance(state.heightM)}`;
    syncHudVisibility();
  };

  const applyRing = (spec: RingSpec) => {
    state.spec = spec;
    const broadcast: GenBroadcast = { v: PROTOCOL_VERSION, type: 'setRing', spec };
    pool.broadcast(broadcast);
    renderer.setRing(spec);
    const ov = buildMatchedOverview(spec);
    hifiSkyPass.uploadOverview(ov);
    m1SkyPass.uploadOverview(ov);
    preloadVisibleTiles();
    syncView(true);
    syncControls();
  };

  const applyScene = (opts: HifiSceneOptions) => {
    let ringChanged = false;
    if (opts.mode && opts.mode !== state.mode) {
      state.mode = opts.mode;
    }
    if (opts.tier && opts.tier !== state.tier) {
      state.tier = opts.tier;
      preparePass.setTierOverride(opts.tier);
      renderer.setQuality(toRendererQuality(opts.tier));
    }
    if (opts.preset && SKY_PRESETS.some((p) => p.id === opts.preset)) {
      if (opts.preset !== state.presetId) {
        state.presetId = opts.preset;
        state.spec = skyPresetById(opts.preset).spec;
        ringChanged = true;
      }
    }
    if (typeof opts.timeFrac === 'number' && Number.isFinite(opts.timeFrac)) {
      state.timeFrac = ((opts.timeFrac % 1) + 1) % 1;
    }
    if (typeof opts.heightM === 'number' && Number.isFinite(opts.heightM)) {
      state.heightM = Math.max(MIN_ALT_M, Math.min(MAX_ALT_M, opts.heightM));
    }
    if (opts.faceSun) {
      state.yaw = computeFaceSunYaw(state.spec, state.heightM, state.timeFrac);
    } else if (typeof opts.yaw === 'number' && Number.isFinite(opts.yaw)) {
      state.yaw = opts.yaw;
    }
    if (typeof opts.pitch === 'number' && Number.isFinite(opts.pitch)) state.pitch = opts.pitch;
    if (typeof opts.fovDeg === 'number' && Number.isFinite(opts.fovDeg)) {
      state.fovDeg = Math.max(25, Math.min(115, opts.fovDeg));
    }
    if (typeof opts.hazeScale === 'number' && Number.isFinite(opts.hazeScale)) {
      state.hazeScale = Math.max(0, Math.min(3, opts.hazeScale));
    }
    if (typeof opts.archBrightness === 'number' && Number.isFinite(opts.archBrightness)) {
      state.archBrightness = Math.max(0, Math.min(3, opts.archBrightness));
    }
    preparePass.setDials({
      hazeScale: state.hazeScale,
      archBrightness: state.archBrightness,
    });
    if (typeof opts.playing === 'boolean') state.playing = opts.playing;
    if (typeof opts.sweeping === 'boolean') state.sweeping = opts.sweeping;
    if (typeof opts.hud === 'boolean') state.hud = opts.hud;

    applyCanvasScale();
    if (ringChanged) applyRing(state.spec);
    else {
      preloadVisibleTiles();
      syncView(true);
      syncControls();
    }
  };

  const wbHandle = {
    stats() {
      const hists: Record<
        string,
        { count: number; p50: number; p95: number; p99: number; max: number }
      > = {};
      for (const [k, h] of latest) {
        hists[k] = { count: h.count, p50: h.p50, p95: h.p95, p99: h.p99, max: h.max };
      }
      const absCamS = absS({ ts0: 0, s: 0, u: 0, h: state.heightM });
      const timeS = timeForDayFraction(state.spec, 0, state.timeFrac);
      lightAtInto(state.spec, absCamS, 0, timeS, localLightScratch);
      return {
        ready: state.ready,
        fatal: state.fatal,
        mode: state.mode,
        tier: state.tier,
        preset: state.presetId,
        viewport: { width: state.viewportW, height: state.viewportH },
        fps: state.fps,
        frames: renderer.stats.frames,
        passes: renderer.stats.passes,
        adapter: state.adapter,
        errors: [...errors],
        hists,
        hifi: preparePass.stats,
        terrain: terrainPass.stats,
        sunDir: [...localLightScratch.sunDirLocal],
      };
    },
    setScene(opts: HifiSceneOptions) {
      applyScene(opts);
      renderer.frame();
    },
    setRefView(id: string, extra?: HifiSceneOptions) {
      const ref = HIFI_REFERENCE_VIEWS.find((v) => v.id === id);
      if (!ref) throw new Error(`unknown ref view: ${id}`);
      applyScene({ ...ref.opts, ...extra });
      renderer.frame();
    },
    startPan(radPerSec: number) {
      state.panRate = radPerSec;
    },
    stopPan() {
      state.panRate = 0;
    },
    resetHists() {
      latest.clear();
    },
  };
  (globalThis as unknown as { __wb: typeof wbHandle }).__wb = wbHandle;

  // Bind UI buttons & inputs.
  for (const b of modesEl.querySelectorAll<HTMLButtonElement>('button')) {
    b.onclick = () => applyScene({ mode: b.dataset.mode === 'm1' ? 'm1' : 'hifi' });
  }
  for (const b of tiersEl.querySelectorAll<HTMLButtonElement>('button')) {
    b.onclick = () => applyScene({ tier: b.dataset.tier === 'laptop' ? 'laptop' : 'hero' });
  }
  for (const p of SKY_PRESETS.filter((x) => x.id !== 'bishop')) {
    const btn = document.createElement('button');
    btn.textContent = p.label;
    btn.dataset.id = p.id;
    btn.onclick = () => applyScene({ preset: p.id });
    presetsEl.append(btn);
  }
  for (const ref of HIFI_REFERENCE_VIEWS) {
    const btn = document.createElement('button');
    btn.textContent = ref.label;
    btn.onclick = () => applyScene(ref.opts);
    viewsEl.append(btn);
  }

  timeInput.oninput = () =>
    applyScene({ timeFrac: Number(timeInput.value) / 1000, playing: false, sweeping: false });
  playBtn.onclick = () => applyScene({ playing: !state.playing, sweeping: false });
  sweepBtn.onclick = () =>
    applyScene({
      sweeping: !state.sweeping,
      playing: false,
      timeFrac: state.sweeping ? state.timeFrac : 0.5,
    });
  altInput.oninput = () =>
    applyScene({ heightM: altSliderToMetres(Number(altInput.value) / 1000) });
  hazeScaleInput.oninput = () => applyScene({ hazeScale: Number(hazeScaleInput.value) / 100 });
  archBrightInput.oninput = () =>
    applyScene({ archBrightness: Number(archBrightInput.value) / 100 });
  toggleBtn.onclick = () => applyScene({ hud: !state.hud });

  let dragging = false;
  let lastX = 0;
  let lastY = 0;
  canvas.addEventListener('pointerdown', (e) => {
    dragging = true;
    lastX = e.clientX;
    lastY = e.clientY;
    canvas.setPointerCapture(e.pointerId);
  });
  canvas.addEventListener('pointermove', (e) => {
    if (!dragging) return;
    const dx = e.clientX - lastX;
    const dy = e.clientY - lastY;
    lastX = e.clientX;
    lastY = e.clientY;
    state.yaw += dx * 0.004;
    state.pitch = Math.max(-1.48, Math.min(1.48, state.pitch - dy * 0.004));
    syncView(true);
  });
  canvas.addEventListener('pointerup', () => {
    dragging = false;
  });
  canvas.addEventListener(
    'wheel',
    (e) => {
      e.preventDefault();
      state.fovDeg = Math.max(25, Math.min(115, state.fovDeg + e.deltaY * 0.04));
      syncView(true);
    },
    { passive: false },
  );

  window.addEventListener('keydown', (e) => {
    if (e.key === 'm' || e.key === 'M') {
      applyScene({ mode: state.mode === 'hifi' ? 'm1' : 'hifi' });
    } else if (e.key === 'q' || e.key === 'Q') {
      applyScene({ tier: state.tier === 'hero' ? 'laptop' : 'hero' });
    } else if (e.key === 'h' || e.key === 'H') {
      applyScene({ hud: !state.hud });
    }
  });

  window.addEventListener('resize', () => {
    applyCanvasScale();
    preloadVisibleTiles();
  });

  await renderer.start();
  applyCanvasScale();
  const initialOverview = buildMatchedOverview(state.spec);
  hifiSkyPass.uploadOverview(initialOverview);
  m1SkyPass.uploadOverview(initialOverview);
  preloadVisibleTiles();
  syncView(true);
  syncControls();

  state.ready = true;

  let lastMs = performance.now();
  let fpsCount = 0;
  let fpsTimer = lastMs;
  let lastPreloadS = 0;

  const tick = (nowMs: number) => {
    const dt = Math.min(0.1, Math.max(0, (nowMs - lastMs) / 1000));
    lastMs = nowMs;

    if (state.playing) {
      state.timeFrac = (state.timeFrac + dt * 0.025) % 1;
      syncView(false);
      syncControls();
    } else if (state.sweeping) {
      // Noon (0.50) -> Dusk (0.20) sweep for star-height horizon testing.
      const next = state.timeFrac - dt * 0.045;
      state.timeFrac = next < 0.2 ? 0.5 : next;
      syncView(false);
      syncControls();
    }
    if (state.panRate !== 0) {
      state.yaw += state.panRate * dt;
      syncView(false);
      if (nowMs - lastPreloadS > 250) {
        preloadVisibleTiles();
        lastPreloadS = nowMs;
      }
    }

    renderer.frame();

    fpsCount++;
    if (nowMs - fpsTimer >= 400) {
      state.fps = Math.round((fpsCount * 1000) / (nowMs - fpsTimer));
      fpsCount = 0;
      fpsTimer = nowMs;
      const prepH = latest.get('gpu.atmosphere-hifi');
      const hskyH = latest.get('gpu.hifi-sky');
      const applyH = latest.get('gpu.atmo-hifi-apply');
      const m1SkyH = latest.get('gpu.sky');
      const m1AtmH = latest.get('gpu.atmosphere');
      const terrH = latest.get('gpu.terrain');
      const fmtH = (h: { p50: number; p95: number } | undefined) =>
        h ? `${h.p50.toFixed(2)}/${h.p95.toFixed(2)}ms` : 'n/a';
      const st = preparePass.stats;
      const lines = [
        `adapter:  ${state.adapter || 'waiting'}`,
        `viewport: ${state.viewportW}x${state.viewportH} (${state.tier})`,
        `fps:      ${state.fps}  (frames ${renderer.stats.frames})`,
        ...(state.mode === 'hifi'
          ? [
              `prep:     ${fmtH(prepH)} (LUT ${st.lutRebuilds} SV ${st.skyViewRebuilds})`,
              `hifiSky:  ${fmtH(hskyH)}`,
              `apply:    ${fmtH(applyH)} (${preparePass.resources?.froxelSlices ?? 0} slices)`,
            ]
          : [`sky(m1):  ${fmtH(m1SkyH)}`, `atm(m1):  ${fmtH(m1AtmH)}`]),
        `terrain:  ${fmtH(terrH)} (res ${terrainPass.stats.residentTiles}/${terrainPass.stats.cacheCapacity})`,
        `skyLight: up=(${st.skyLight.up.map((v) => v.toFixed(2)).join(',')})`,
        `tiles:    drawn=${terrainPass.stats.drawnTiles} err=${errors.length}`,
      ];
      statsEl.textContent = lines.join('\n');
    }

    requestAnimationFrame(tick);
  };
  requestAnimationFrame(tick);
}

if (typeof document !== 'undefined' && document.getElementById('hifi-canvas')) {
  void mountAtmosphereHifiWorkbench();
}
