// Interactive workbench backing `packages/render/workbench/waterfalls.html` (#325).
// Renders SkyPass (260) + TerrainPass (200) + SceneCopyPass (270) + WaterPass (280) +
// AtmospherePass (300) + WaterfallsPass (305) across the three required synthetic presets:
// `cascade-10m`, `cataract-300m`, and `rim-cascade-5km` (both at the base and from 200 km away),
// with laptop (`billboards`) vs hero (`volume`) toggle and live `WaterPass` rapids boost wiring.
import { waterLookFor } from '@arcward/content';
import {
  floorMod,
  frameMetric,
  gpuPassMetric,
  OBS_ENDPOINT,
  type ObsRecord,
  type OverviewData,
  type Quality,
  type QualityLevel,
  type RingSpec,
  TILE_BASE_M,
  VIEW_MODE,
} from '@arcward/core';
import { timeForDayFraction } from '@arcward/light';
import { initObs, startHub } from '@arcward/obs';
import { ringKey as computeRingKey } from '@arcward/ringspec';
import { createAtmospherePass } from '../atmosphere/pass.ts';
import type { PassEntry } from '../frame/passes.ts';
import { Renderer } from '../frame/renderer.ts';
import { FakeView } from '../frame/testing.ts';
import { SceneCopyPass } from '../scene-copy/pass.ts';
import { skyLightFill } from '../sky/light-compat.ts';
import { createSkyPass } from '../sky/pass.ts';
import { skyPresetById } from '../sky/presets.ts';
import { TerrainPass } from '../terrain/pass.ts';
import { WaterPass } from '../water/pass.ts';
import type { WaterfallFeature, WaterfallPresetId } from './features.ts';
import { WaterfallsPass, type WaterfallsPassStats } from './pass.ts';
import { createSyntheticWaterfallScene, type SyntheticWaterfallScene } from './synthetic.ts';

export type WaterfallCameraMode = 'base' | 'mid-2km' | 'rim-200km' | 'rim-close';

export interface WaterfallsSceneOptions {
  preset?: WaterfallPresetId;
  viewMode?: WaterfallCameraMode;
  tier?: QualityLevel;
  timeFrac?: number;
  yaw?: number;
  pitch?: number;
  fovDeg?: number;
  dry?: boolean;
  playing?: boolean;
  hud?: boolean;
}

const DEG = Math.PI / 180;

const qs = new URLSearchParams(location.search);
const presetArg = qs.get('preset');
let preset: WaterfallPresetId =
  presetArg === 'cascade-10m' || presetArg === 'cataract-300m' || presetArg === 'rim-cascade-5km'
    ? presetArg
    : 'cataract-300m';
let viewMode: WaterfallCameraMode =
  preset === 'rim-cascade-5km' ? 'rim-200km' : (qs.get('view') as WaterfallCameraMode) || 'base';
let tier: QualityLevel = qs.get('tier') === 'hero' ? 'hero' : 'laptop';
let timeFrac = Number(qs.get('t') ?? (preset === 'rim-cascade-5km' ? '0.42' : '0.46'));
let dryMode = qs.get('dry') === '1';
let playing = qs.get('play') !== '0';
const showHud = qs.get('hud') !== '0';
const explicitW = Number(qs.get('w') ?? '0');
const explicitH = Number(qs.get('h') ?? '0');

const canvas = document.querySelector('canvas') as HTMLCanvasElement;
const statsEl = document.getElementById('stats') as HTMLPreElement;
const hudEl = document.getElementById('hud') as HTMLDivElement;
const presetSel = document.getElementById('sel-preset') as HTMLSelectElement | null;
const viewSel = document.getElementById('sel-view') as HTMLSelectElement | null;
const timeSel = document.getElementById('sel-time') as HTMLSelectElement | null;
const tierBtn = document.getElementById('btn-tier') as HTMLButtonElement | null;
const dryBtn = document.getElementById('btn-dry') as HTMLButtonElement | null;
const playBtn = document.getElementById('btn-play') as HTMLButtonElement | null;

if (!showHud) {
  hudEl.hidden = true;
  statsEl.hidden = true;
}

const ring: RingSpec = skyPresetById('tuned').spec;
initObs({ thread: 'main', dev: true });
const latestHists = new Map<string, ObsRecord & { k: 'hist' }>();
const obsErrors: string[] = [];
const hub = startHub({
  endpoint: OBS_ENDPOINT,
  ctx: {
    build: 'workbench',
    gen: ring.gen,
    address: `preset:${preset}`,
    quality: tier === 'hero' ? 'high' : 'low',
    gpu: '?',
    session: crypto.randomUUID(),
  },
  ports: [],
  flushMs: 250,
  telemetry: false,
  observePage: true,
});
hub.addSink({
  name: 'waterfalls-workbench',
  write(records) {
    for (const r of records) {
      if (r.k === 'hist') latestHists.set(r.n, r);
      else if (r.k === 'error') obsErrors.push(r.msg);
    }
  },
});

const view = new FakeView();
const skyPass = createSkyPass();
const terrainPass = new TerrainPass({
  initialQuality: tier === 'hero' ? 'high' : 'low',
  detail: true,
});
terrainPass.setSuppressFlatWaterBeforeM(3600);
const sceneCopyPass = new SceneCopyPass();
const waterPass = new WaterPass({
  initialQuality: tier === 'hero' ? 'high' : 'low',
});
const atmosPass = createAtmospherePass();
const waterfallsPass = new WaterfallsPass({ look: waterLookFor('clear-teal') });
waterfallsPass.connectWaterPass(waterPass);

const passes: PassEntry[] = [
  { id: 'sky', module: { default: () => skyPass } },
  { id: 'terrain', module: { default: () => terrainPass } },
  { id: 'scene-copy', module: { default: () => sceneCopyPass } },
  { id: 'water', module: { default: () => waterPass } },
  { id: 'atmosphere', module: { default: () => atmosPass } },
  { id: 'waterfalls', module: { default: () => waterfallsPass } },
];

const renderer = new Renderer({
  canvas,
  flags: new Set([
    'render-sky',
    'render-terrain',
    'render-hifi',
    'render-water',
    'render-atmosphere',
    'render-waterfalls',
  ]),
  quality: tier === 'hero' ? 'high' : 'low',
  readable: true,
  passes,
  view,
  input: null,
  onFatal: (reason) => {
    fatal = reason;
  },
});
renderer.uniforms.lightFill = skyLightFill;

let fatal = '';
let ready = false;
let scene: SyntheticWaterfallScene | null = null;
let loadedKey = '';
let animTimeS = 0;
let manualCamera = false;
let camS = 0;
let camU = 0;
let camH = 10;
let camYaw = 0;
let camPitch = 0;
let camFovDeg = 64;
const keys = new Set<string>();

function buildOverview(r: RingSpec, width = 512, height = 32): OverviewData {
  const albedo = new Uint8Array(width * height * 4);
  const heights = new Float32Array(width * height);
  const key = computeRingKey(r);
  for (let y = 0; y < height; y++) {
    const uAbs = Math.abs(((y + 0.5) / height) * 2 - 1);
    const rim = uAbs > 0.78 ? 2600 * ((uAbs - 0.78) / 0.22) ** 2 : 0;
    for (let x = 0; x < width; x++) {
      const i = y * width + x;
      heights[i] = rim;
      albedo[i * 4] = rim > 700 ? 115 : 58;
      albedo[i * 4 + 1] = rim > 700 ? 108 : 102;
      albedo[i * 4 + 2] = rim > 700 ? 102 : 48;
      albedo[i * 4 + 3] = 0;
    }
  }
  return { ringKey: key, rows: [0, height], width, height, albedo, heights };
}

function applyScenario(resetCam: boolean): void {
  const key = `${preset}:${dryMode ? 1 : 0}`;
  if (key !== loadedKey || !scene) {
    loadedKey = key;
    scene = createSyntheticWaterfallScene(preset, ring);
    const featList: WaterfallFeature[] = scene.features.map((f) =>
      dryMode && f.kind === 'rimCascade' ? { ...f, kind: 'dryCascade', dischargeM3s: 0 } : f,
    );
    waterfallsPass.setFeatures(featList);
    waterfallsPass.connectWaterPass(waterPass);
    const look = waterLookFor(preset === 'cascade-10m' ? 'clear-teal' : 'default');
    waterfallsPass.setLook(look);
    waterPass.setLook(look);
    waterPass.clearTiles();
    const waterTileLevel = preset === 'cascade-10m' ? 0 : 2;
    for (const tile of scene.buildTiles()) {
      terrainPass.preloadTile(tile);
      // WaterPass renders every resident tile without quadtree LOD selection; upload a single level.
      if (tile.key.level === waterTileLevel) {
        waterPass.upsertTile(tile, { rapidsBoostAt: waterfallsPass.rapidsBoostAt });
      }
    }
  }

  if (resetCam && scene) {
    manualCamera = false;
    const f0 = scene.features[0] as WaterfallFeature;
    const lipS = floorMod(f0.ts0 * TILE_BASE_M + f0.s, ring.circumferenceM);
    if (viewMode === 'rim-200km' || preset === 'rim-cascade-5km') {
      if (viewMode === 'rim-close') {
        camS = floorMod(lipS - 3200, ring.circumferenceM);
        camU = f0.u - 12_500;
        camH = 3900;
        camYaw = Math.atan2(f0.u - camU, 3200);
        camPitch = 0.08;
        camFovDeg = 58;
      } else {
        // 200.0 km away across the ring facing the +u rim wall cascade directly.
        camS = floorMod(lipS - 28_000, ring.circumferenceM);
        camU = f0.u - 198_030;
        camH = 1100;
        camYaw = Math.atan2(f0.u - camU, 28_000);
        camPitch = 0.015;
        camFovDeg = 54;
      }
    } else if (viewMode === 'mid-2km' && preset === 'cataract-300m') {
      camS = floorMod(lipS + 2200, ring.circumferenceM);
      camU = f0.u - 420;
      camH = 120;
      camYaw = Math.atan2(420, -2180);
      camPitch = 0.06;
      camFovDeg = 58;
    } else {
      camS = scene.defaultCamera.s;
      camU = scene.defaultCamera.u;
      camH = scene.defaultCamera.h;
      camYaw = scene.defaultCamera.yaw;
      camPitch = scene.defaultCamera.pitch;
      camFovDeg = scene.defaultCamera.fovDeg;
    }
  }
}

function updateQualityAndUi(): void {
  const q: Quality = tier === 'hero' ? 'high' : 'low';
  renderer.setQuality(q);
  if (tierBtn) tierBtn.textContent = `Tier: ${tier}`;
  if (dryBtn) dryBtn.textContent = `Cascade: ${dryMode ? 'dry' : 'flowing'}`;
  if (playBtn) playBtn.textContent = playing ? 'Animating' : 'Paused';
  if (presetSel) presetSel.value = preset;
  if (viewSel) viewSel.value = viewMode;
  if (timeSel) timeSel.value = String(timeFrac);
}

function pushViewSnapshot(jump = false): void {
  const absS = floorMod(camS, ring.circumferenceM);
  const ts0 = Math.floor(absS / TILE_BASE_M);
  const s = absS - ts0 * TILE_BASE_M;
  const f0 = scene?.features[0];
  const sunSampleS = f0 ? floorMod(f0.ts0 * TILE_BASE_M + f0.s, ring.circumferenceM) : absS;
  const gameTimeS = timeForDayFraction(ring, sunSampleS, timeFrac);
  view.set(
    {
      ts0,
      s,
      u: camU,
      h: camH,
      yaw: camYaw,
      pitch: camPitch,
      fovRad: camFovDeg * DEG,
      timeS: gameTimeS,
      mode: VIEW_MODE.fly,
    },
    jump,
  );
}

function resizeCanvas(): void {
  const w = explicitW > 0 ? explicitW : Math.max(1, Math.round(window.innerWidth));
  const h = explicitH > 0 ? explicitH : Math.max(1, Math.round(window.innerHeight));
  const dpr = explicitW > 0 ? 1 : Math.min(window.devicePixelRatio || 1, 2);
  if (canvas.width !== Math.round(w * dpr) || canvas.height !== Math.round(h * dpr)) {
    renderer.resize(w, h, dpr);
  }
}

window.addEventListener('resize', resizeCanvas);
window.addEventListener('keydown', (e) => {
  keys.add(e.code);
});
window.addEventListener('keyup', (e) => {
  keys.delete(e.code);
});
let dragging = false;
canvas.addEventListener('pointerdown', (e) => {
  dragging = true;
  canvas.setPointerCapture(e.pointerId);
});
canvas.addEventListener('pointermove', (e) => {
  if (!dragging) return;
  manualCamera = true;
  camYaw += e.movementX * 0.003;
  camPitch = Math.max(-1.45, Math.min(1.45, camPitch - e.movementY * 0.003));
});
canvas.addEventListener('pointerup', () => {
  dragging = false;
});

presetSel?.addEventListener('change', () => {
  preset = presetSel.value as WaterfallPresetId;
  viewMode = preset === 'rim-cascade-5km' ? 'rim-200km' : 'base';
  applyScenario(true);
  updateQualityAndUi();
  pushViewSnapshot(true);
});
viewSel?.addEventListener('change', () => {
  viewMode = viewSel.value as WaterfallCameraMode;
  applyScenario(true);
  updateQualityAndUi();
  pushViewSnapshot(true);
});
timeSel?.addEventListener('change', () => {
  timeFrac = Number(timeSel.value);
  updateQualityAndUi();
  pushViewSnapshot(true);
});
tierBtn?.addEventListener('click', () => {
  tier = tier === 'laptop' ? 'hero' : 'laptop';
  updateQualityAndUi();
});
dryBtn?.addEventListener('click', () => {
  dryMode = !dryMode;
  applyScenario(false);
  updateQualityAndUi();
});
playBtn?.addEventListener('click', () => {
  playing = !playing;
  updateQualityAndUi();
});

const api = {
  stats(): {
    ready: boolean;
    fatal: string;
    fps: number;
    frames: number;
    passes: string[];
    adapter: string;
    errors: string[];
    waterfalls: WaterfallsPassStats;
    hists: Record<string, { count: number; p50: number; p95: number; p99: number; max: number }>;
  } {
    const hists: Record<
      string,
      { count: number; p50: number; p95: number; p99: number; max: number }
    > = {};
    for (const [k, v] of latestHists.entries()) {
      hists[k] = { count: v.count, p50: v.p50, p95: v.p95, p99: v.p99, max: v.max };
    }
    const interval = hists[frameMetric('render')];
    return {
      ready,
      fatal,
      fps: interval && interval.p50 > 0 ? 1000 / interval.p50 : renderer.stats.frames > 0 ? 60 : 0,
      frames: renderer.stats.frames,
      passes: renderer.stats.passes,
      adapter: gpuDesc,
      errors: [...obsErrors],
      waterfalls: waterfallsPass.stats,
      hists,
    };
  },
  setScene(opts: WaterfallsSceneOptions): void {
    if (opts.preset !== undefined) preset = opts.preset;
    if (opts.viewMode !== undefined) viewMode = opts.viewMode;
    if (opts.tier !== undefined) tier = opts.tier;
    if (opts.timeFrac !== undefined) timeFrac = opts.timeFrac;
    if (opts.dry !== undefined) dryMode = opts.dry;
    if (opts.playing !== undefined) playing = opts.playing;
    if (opts.hud !== undefined) {
      hudEl.hidden = !opts.hud;
      statsEl.hidden = !opts.hud;
    }
    applyScenario(true);
    if (opts.yaw !== undefined) {
      manualCamera = true;
      camYaw = opts.yaw;
    }
    if (opts.pitch !== undefined) {
      manualCamera = true;
      camPitch = opts.pitch;
    }
    if (opts.fovDeg !== undefined) camFovDeg = opts.fovDeg;
    updateQualityAndUi();
    pushViewSnapshot(true);
  },
  clearErrors(): void {
    obsErrors.length = 0;
  },
};
(window as unknown as { __WATERFALLS_WB__: typeof api }).__WATERFALLS_WB__ = api;

let gpuDesc = 'unknown';

async function boot(): Promise<void> {
  const gpu = await renderer.start();
  resizeCanvas();
  gpuDesc = `${gpu.adapter.info.vendor || 'gpu'} · ${gpu.adapter.info.architecture || 'webgpu'}`;
  hub.setContext({ gpu: gpuDesc });
  renderer.setRing(ring);
  const tEnd = performance.now() + 10_000;
  while (renderer.stats.passes.length < 6 && performance.now() < tEnd) {
    await new Promise((r) => setTimeout(r, 10));
  }
  skyPass.uploadOverview(buildOverview(ring));
  applyScenario(true);
  updateQualityAndUi();
  pushViewSnapshot(true);
  ready = true;

  let prevMs = performance.now();
  const tick = (nowMs: number): void => {
    const dt = Math.min(0.1, Math.max(0, (nowMs - prevMs) * 0.001));
    prevMs = nowMs;
    if (playing) animTimeS += dt;

    if (keys.size > 0) {
      manualCamera = true;
      const moveSpeed = preset === 'rim-cascade-5km' ? 2400 : preset === 'cataract-300m' ? 85 : 14;
      const fx = Math.cos(camYaw);
      const fy = Math.sin(camYaw);
      const rx = -fy;
      const ry = fx;
      if (keys.has('KeyW')) {
        camS += fx * moveSpeed * dt;
        camU += fy * moveSpeed * dt;
      }
      if (keys.has('KeyS')) {
        camS -= fx * moveSpeed * dt;
        camU -= fy * moveSpeed * dt;
      }
      if (keys.has('KeyD')) {
        camS += rx * moveSpeed * dt;
        camU += ry * moveSpeed * dt;
      }
      if (keys.has('KeyA')) {
        camS -= rx * moveSpeed * dt;
        camU -= ry * moveSpeed * dt;
      }
      if (keys.has('Space') || keys.has('KeyE')) camH += moveSpeed * 0.6 * dt;
      if (keys.has('KeyQ') || keys.has('ShiftLeft'))
        camH = Math.max(1, camH - moveSpeed * 0.6 * dt);
    } else if (!manualCamera && playing) {
      const sway = Math.sin(animTimeS * 0.12) * 0.001;
      camPitch = (scene?.defaultCamera.pitch ?? 0.08) + sway;
    }

    waterfallsPass.setAnimationTime(animTimeS);
    pushViewSnapshot(false);
    renderer.frame(nowMs);

    if (showHud && renderer.stats.frames % 12 === 0) {
      const s = api.stats();
      const wfGpu = s.hists[gpuPassMetric('waterfalls')];
      statsEl.textContent =
        `preset=${preset} (${viewMode}) tier=${tier}\n` +
        `adapter=${gpuDesc} frames=${s.frames} fps=${s.fps.toFixed(1)}\n` +
        `ribbons=${s.waterfalls.drawnRibbons} vol=${s.waterfalls.drawnVolumes} bb=${s.waterfalls.drawnBillboards}\n` +
        `encode=${s.waterfalls.lastEncodeCpuMs.toFixed(3)}ms gpu=${wfGpu ? `${wfGpu.p50.toFixed(3)}/${wfGpu.p95.toFixed(3)}ms` : 'n/a'}`;
    }
    requestAnimationFrame(tick);
  };
  requestAnimationFrame(tick);
}

void boot().catch((e) => {
  fatal = e instanceof Error ? e.message : String(e);
  statsEl.textContent = `fatal: ${fatal}`;
});
