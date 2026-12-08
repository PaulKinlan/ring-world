// Standalone workbench backing `packages/render/workbench/water.html` (#323).
// Renders carved synthetic TerrainPass bed + SkyPass + inline HDR scene copy + WaterPass
// across `river-bend`, `mirror-lake`, `stormy-sea`, and `glow-marsh` presets with all shipped
// `@arcward/content` water looks selectable live.
import { waterLooks } from '@arcward/content';
import {
  frameMetric,
  PASS_ORDER,
  type Quality,
  type QualityLevel,
  type RenderPass,
} from '@arcward/core';
import { obs } from '@arcward/obs';
import { ringKey as computeRingKey } from '@arcward/ringspec';
import { debugRing } from '../debug/ring.ts';
import type { PassEntry } from '../frame/passes.ts';
import { Renderer } from '../frame/renderer.ts';
import { SCENE_COLOR_FORMAT } from '../frame/targets.ts';
import { FakeView } from '../frame/testing.ts';
import { SkyPass } from '../sky/pass.ts';
import { TerrainPass } from '../terrain/pass.ts';
import { type WaterFrameContext, WaterPass } from './pass.ts';
import {
  createFallbackSkyArchProbe,
  generateSyntheticWaterTile,
  type SyntheticWaterScenario,
} from './synthetic.ts';

interface ScenarioPreset {
  readonly lookKey: string;
  readonly windGain: number;
  readonly night: boolean;
  readonly cam: { s: number; u: number; h: number; yaw: number; pitch: number };
}

const PRESETS: Record<SyntheticWaterScenario, ScenarioPreset> = {
  'river-bend': {
    lookKey: 'clear-teal',
    windGain: 0.7,
    night: false,
    cam: { s: 10, u: -18, h: 21.5, yaw: 0.42, pitch: -0.32 },
  },
  'mirror-lake': {
    lookKey: 'mirror-still',
    windGain: 0.0,
    night: false,
    cam: { s: -4, u: -4, h: 12.2, yaw: 0.04, pitch: -0.14 },
  },
  'stormy-sea': {
    lookKey: 'default',
    windGain: 1.55,
    night: false,
    cam: { s: 24, u: -34, h: 38.5, yaw: 0.78, pitch: -0.22 },
  },
  'glow-marsh': {
    lookKey: 'glow-green',
    windGain: 0.4,
    night: true,
    cam: { s: 18, u: 0, h: 9.2, yaw: 0.2, pitch: -0.28 },
  },
};

const qs = new URLSearchParams(location.search);
const rawScene = qs.get('scene');
let scenario: SyntheticWaterScenario =
  rawScene && rawScene in PRESETS ? (rawScene as SyntheticWaterScenario) : 'river-bend';
let tier: QualityLevel = qs.get('tier') === 'hero' ? 'hero' : 'laptop';
let lookKey = qs.get('look') ?? PRESETS[scenario].lookKey;
let windGain = Number(qs.get('wind') ?? PRESETS[scenario].windGain);
let underwater = qs.get('underwater') === '1';
let walking = qs.get('walk') === '1';
const explicitW = Number(qs.get('w') ?? '0');
const explicitH = Number(qs.get('h') ?? '0');
const showHud = qs.get('hud') !== '0';

const canvas = document.getElementById('canvas') as HTMLCanvasElement;
const hud = document.getElementById('hud') as HTMLDivElement;
const readout = document.getElementById('readout') as HTMLPreElement;
const lookSelect = document.getElementById('look-select') as HTMLSelectElement;
const windRange = document.getElementById('wind-range') as HTMLInputElement;
const uwBtn = document.getElementById('btn-underwater') as HTMLButtonElement;
const walkBtn = document.getElementById('btn-walk') as HTMLButtonElement;
if (!showHud) hud.classList.add('hidden');

for (const l of waterLooks()) {
  const opt = document.createElement('option');
  opt.value = l.key;
  opt.textContent = `${l.key} (${l.name})`;
  lookSelect.appendChild(opt);
}

const FRAME_METRIC = frameMetric('render');
const ring = debugRing();
const rk = computeRingKey(ring);
const fakeView = new FakeView();
const terrain = new TerrainPass({ initialQuality: tier === 'hero' ? 'high' : 'low' });
const sky = new SkyPass();
const water = new WaterPass({ initialQuality: tier === 'hero' ? 'high' : 'low' });

let dayProbe: { texture: GPUTexture; view: GPUTextureView } | null = null;
let nightProbe: { texture: GPUTexture; view: GPUTextureView } | null = null;
let sceneCopyTex: GPUTexture | null = null;
let sceneCopyView: GPUTextureView | null = null;
let copyW = 0;
let copyH = 0;
let colorTexRef: GPUTexture | null = null;

// Bridges SceneTargets.color into `water`'s `sceneCopyView` before #152 lands.
const copyBridge: RenderPass = {
  name: 'water-scene-copy',
  order: PASS_ORDER.sceneCopy,
  init: async () => {},
  setRing: () => {},
  encode: (baseCtx) => {
    const ctx = baseCtx as WaterFrameContext;
    if (!colorTexRef) return;
    if (!sceneCopyTex || copyW !== ctx.width || copyH !== ctx.height) {
      sceneCopyTex?.destroy();
      sceneCopyTex = ctx.device.createTexture({
        label: 'water.wbSceneCopy',
        size: { width: ctx.width, height: ctx.height },
        format: SCENE_COLOR_FORMAT,
        usage: GPUTextureUsage.TEXTURE_BINDING | GPUTextureUsage.COPY_DST,
      });
      sceneCopyView = sceneCopyTex.createView();
      copyW = ctx.width;
      copyH = ctx.height;
    }
    ctx.encoder.copyTextureToTexture(
      { texture: colorTexRef },
      { texture: sceneCopyTex },
      { width: ctx.width, height: ctx.height },
    );
    ctx.sceneCopyView = sceneCopyView ?? undefined;
  },
  destroy: () => {
    sceneCopyTex?.destroy();
    sceneCopyTex = null;
    sceneCopyView = null;
  },
};

function qualityOf(t: QualityLevel): Quality {
  return t === 'hero' ? 'high' : 'low';
}

function getSize() {
  if (explicitW > 0 && explicitH > 0) return { width: explicitW, height: explicitH };
  const dpr = Math.min(2, window.devicePixelRatio || 1);
  return {
    width: Math.max(1, Math.round(window.innerWidth * dpr)),
    height: Math.max(1, Math.round(window.innerHeight * dpr)),
  };
}

function syncUi() {
  for (const b of document.querySelectorAll<HTMLButtonElement>('[data-scene]')) {
    b.classList.toggle('active', b.dataset.scene === scenario);
  }
  for (const b of document.querySelectorAll<HTMLButtonElement>('[data-tier]')) {
    b.classList.toggle('active', b.dataset.tier === tier);
  }
  lookSelect.value = lookKey;
  windRange.value = String(windGain);
  uwBtn.textContent = `underwater: ${underwater ? 'ON' : 'OFF'}`;
  uwBtn.classList.toggle('active', underwater);
  walkBtn.textContent = `walk: ${walking ? 'ON' : 'OFF'}`;
  walkBtn.classList.toggle('active', walking);
}

let simTimeS = 0;
let adapterLabel = 'unknown';
let timestamps = false;
let ready = false;
let renderer: Renderer | null = null;

function applyScenario(resetLook = true): void {
  const preset = PRESETS[scenario];
  if (resetLook) {
    lookKey = preset.lookKey;
    windGain = preset.windGain;
  }
  const look = waterLooks().find((l) => l.key === lookKey);
  if (look) water.setLook(look);
  water.setWindWaveGain(windGain);
  water.setUnderwaterDepth(underwater ? 2.4 : null);
  water.setReflectionProbe(preset.night ? (nightProbe?.view ?? null) : (dayProbe?.view ?? null));
  if (renderer) {
    renderer.uniforms.lightFill = (r, view, sunDir, sunColor, light, time) => {
      if (preset.night) {
        sunDir[0] = 0.25;
        sunDir[1] = 0.2;
        sunDir[2] = 0.94;
        sunDir[3] = 0.04;
      } else {
        sunDir[0] = 0.76;
        sunDir[1] = 0.42;
        sunDir[2] = 0.49;
        sunDir[3] = 0.78;
      }
      sunColor[0] = r.star.colorRGB[0];
      sunColor[1] = r.star.colorRGB[1];
      sunColor[2] = r.star.colorRGB[2];
      sunColor[3] = r.star.angularRadiusRad;
      light.fill(0);
      time[0] = view.timeS;
      time[1] = preset.night ? 0.02 : 0.42;
    };
  }
  let cam = preset.cam;
  if (underwater) {
    cam =
      scenario === 'river-bend'
        ? { s: 28, u: Math.sin(28 * 0.022) * 20, h: 11.7, yaw: 0.34, pitch: 0.02 }
        : { ...preset.cam, h: preset.cam.h - 12.5, pitch: 0.0 };
  }
  fakeView.set({ ts0: 0, ...cam, fovRad: 1.15 }, true);
  water.clearTiles();
  for (let ts = -1; ts <= 3; ts++) {
    for (let tu = -2; tu <= 2; tu++) {
      const tile = generateSyntheticWaterTile(ring, rk, { level: 0, ts, tu }, scenario);
      terrain.preloadTile(tile);
      water.upsertTile(tile);
    }
  }
  syncUi();
}

const initSize = getSize();
canvas.width = initSize.width;
canvas.height = initSize.height;

const passes: PassEntry[] = [
  { id: 'terrain', module: { default: () => terrain } },
  { id: 'sky', module: { default: () => sky } },
  { id: 'water-scene-copy', module: { default: () => copyBridge } },
  { id: 'water', module: { default: () => water } },
];

const r = new Renderer({
  canvas,
  readable: true,
  flags: new Set(),
  quality: qualityOf(tier),
  passes,
  view: fakeView,
  input: null,
  onDevice: (gpu) => {
    adapterLabel = `${gpu.info.vendor} ${gpu.info.architecture}`.trim() || 'webgpu';
    timestamps = gpu.timestamps;
    dayProbe = createFallbackSkyArchProbe(gpu.device, false);
    nightProbe = createFallbackSkyArchProbe(gpu.device, true);
    const origCreate = gpu.device.createTexture.bind(gpu.device);
    gpu.device.createTexture = ((desc: GPUTextureDescriptor) => {
      if (desc.label === 'scene colour') {
        const tex = origCreate({
          ...desc,
          usage: desc.usage | GPUTextureUsage.COPY_SRC,
        });
        colorTexRef = tex;
        return tex;
      }
      return origCreate(desc);
    }) as typeof gpu.device.createTexture;
  },
});
renderer = r;

function tick(nowMs: number): void {
  simTimeS += 1 / 60;
  water.setAnimationTime(simTimeS);
  if (walking) {
    const base = PRESETS[scenario].cam;
    const s = base.s + ((simTimeS * 4.5) % 90);
    fakeView.set({ s, u: base.u + Math.sin(s * 0.022) * 8 });
  }
  r.frame(nowMs);
  if (showHud && r.stats.frames % 12 === 0) {
    const wg = obs.hist('gpu.water');
    const fc = obs.hist(FRAME_METRIC);
    readout.textContent = [
      `${adapterLabel} (ts=${timestamps ? 'on' : 'off'})`,
      `scene=${scenario} tier=${tier} look=${lookKey} wind=${windGain.toFixed(2)}`,
      `res=${canvas.width}x${canvas.height} wetTiles=${water.stats.drawnTiles}`,
      `gpu.water=${wg.percentile(0.5).toFixed(3)} / ${wg.percentile(0.95).toFixed(3)} ms (n=${wg.count})`,
      `cpu=${fc.percentile(0.5).toFixed(3)} / ${fc.percentile(0.95).toFixed(3)} ms`,
    ].join('\n');
  }
  requestAnimationFrame(tick);
}

document.getElementById('scenario-row')?.addEventListener('click', (e) => {
  const s = (e.target as HTMLElement).closest<HTMLButtonElement>('[data-scene]')?.dataset.scene;
  if (s && s in PRESETS) {
    scenario = s as SyntheticWaterScenario;
    applyScenario(true);
  }
});
document.getElementById('tier-row')?.addEventListener('click', (e) => {
  const btn = (e.target as HTMLElement).closest<HTMLButtonElement>('button');
  if (!btn) return;
  if (btn.dataset.tier === 'laptop' || btn.dataset.tier === 'hero') {
    tier = btn.dataset.tier;
    r.setQuality(qualityOf(tier));
    syncUi();
  } else if (btn.id === 'btn-underwater') {
    underwater = !underwater;
    water.setUnderwaterDepth(underwater ? 2.4 : null);
    syncUi();
  } else if (btn.id === 'btn-walk') {
    walking = !walking;
    if (!walking) fakeView.set(PRESETS[scenario].cam, true);
    syncUi();
  }
});
lookSelect.addEventListener('change', () => {
  lookKey = lookSelect.value;
  const look = waterLooks().find((l) => l.key === lookKey);
  if (look) water.setLook(look);
});
windRange.addEventListener('input', () => {
  windGain = Number(windRange.value);
  water.setWindWaveGain(windGain);
});

const wbApi = {
  get ready() {
    return ready;
  },
  get adapter() {
    return adapterLabel;
  },
  get timestamps() {
    return timestamps;
  },
  configure(opts: {
    scene?: SyntheticWaterScenario;
    tier?: QualityLevel;
    look?: string;
    wind?: number;
    underwater?: boolean;
    walk?: boolean;
    width?: number;
    height?: number;
    timeS?: number;
  }) {
    if (opts.width && opts.height) {
      canvas.width = opts.width;
      canvas.height = opts.height;
      r.resize(opts.width, opts.height, 1);
    }
    if (opts.tier) {
      tier = opts.tier;
      r.setQuality(qualityOf(tier));
    }
    const sceneChanged = opts.scene !== undefined && opts.scene !== scenario;
    if (opts.scene) scenario = opts.scene;
    if (opts.look) lookKey = opts.look;
    if (opts.wind !== undefined) windGain = opts.wind;
    if (opts.underwater !== undefined) underwater = opts.underwater;
    if (opts.walk !== undefined) walking = opts.walk;
    if (opts.timeS !== undefined) simTimeS = opts.timeS;
    if (sceneChanged) {
      applyScenario(opts.look === undefined && opts.wind === undefined);
    } else {
      const look = waterLooks().find((l) => l.key === lookKey);
      if (look) water.setLook(look);
      water.setWindWaveGain(windGain);
      water.setUnderwaterDepth(underwater ? 2.4 : null);
      syncUi();
    }
  },
  resetMetrics() {
    obs.hist('gpu.water').reset();
    obs.hist('gpu.terrain').reset();
    obs.hist(FRAME_METRIC).reset();
  },
  async waitFrames(n: number) {
    for (let i = 0; i < n; i++) {
      await new Promise((res) => requestAnimationFrame(() => res(undefined)));
    }
  },
  metrics() {
    return {
      water: obs.hist('gpu.water').summary(),
      terrain: obs.hist('gpu.terrain').summary(),
      cpu: obs.hist(FRAME_METRIC).summary(),
      stats: water.stats,
    };
  },
};
(globalThis as Record<string, unknown>).__wb = wbApi;

r.start()
  .then(async () => {
    r.resize(initSize.width, initSize.height, 1);
    r.setRing(ring);
    const deadline = performance.now() + 20_000;
    while (r.stats.passes.length < passes.length && performance.now() < deadline) {
      await new Promise((res) => setTimeout(res, 10));
    }
    applyScenario(false);
    ready = true;
    requestAnimationFrame(tick);
  })
  .catch((err: unknown) => {
    readout.textContent = `Error: ${err instanceof Error ? err.message : String(err)}`;
  });
