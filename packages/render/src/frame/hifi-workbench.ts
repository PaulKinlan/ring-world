// Workbench backing `packages/render/workbench/hifi.html` (#152): drives the M1 scene
// (terrain + sky) through `Renderer` with `PrepassPass` (order 150) and `SceneCopyPass` (270),
// rendering a fullscreen debug overlay hook so every shared M1.5 target can be inspected live
// and measured via `tools/bench/gpu-checks/render-hifi-integration.ts`.
import {
  frameMetric,
  type GenJob,
  type GenResult,
  QUALITY_LEVEL_OF,
  type Quality,
  type QualityLevel,
  RENDER_TARGET_NAMES,
  type RenderTargetName,
  type RingSpec,
  type TileData,
} from '@arcward/core';
import { obs } from '@arcward/obs';
import { JobPool, serveJobs } from '@arcward/transport';
import { debugRing } from '../debug/ring.ts';
import { PrepassPass } from '../prepass/pass.ts';
import { SceneCopyPass } from '../scene-copy/pass.ts';
import { SkyPass } from '../sky/pass.ts';
import { TerrainPass } from '../terrain/pass.ts';
import { generateSyntheticTile, syntheticHeightAt } from '../terrain/synthetic.ts';
import { composeWgsl, OCTAHEDRAL_WGSL } from '../wgsl/index.ts';
import { NEAR_M } from './camera.ts';
import { HIFI_FLAG } from './hifi-hooks.ts';
import type { TargetMemoryBreakdown } from './hifi-targets.ts';
import { formatBytesPerPixel } from './hifi-targets.ts';
import type { PassEntry } from './passes.ts';
import { Renderer } from './renderer.ts';
import { SCENE_COLOR_FORMAT, SCENE_DEPTH_FORMAT } from './targets.ts';
import { FakeView } from './testing.ts';

export type DebugViewMode =
  | 'lit'
  | 'depth'
  | 'normalRoughness'
  | 'roughness'
  | 'motion'
  | 'waterSurface'
  | 'sceneCopy'
  | 'ambient'
  | 'reflection'
  | 'history';

const MODE_ID: Record<DebugViewMode, number> = {
  lit: 0,
  depth: 1,
  normalRoughness: 2,
  roughness: 3,
  motion: 4,
  waterSurface: 5,
  sceneCopy: 6,
  ambient: 7,
  reflection: 8,
  history: 9,
};

const DEBUG_OVERLAY_WGSL = composeWgsl(
  OCTAHEDRAL_WGSL,
  /* wgsl */ `
struct DebugParams {
  mode: u32,
  available: u32,
  nearM: f32,
  _pad: f32,
};

@group(0) @binding(0) var<uniform> params: DebugParams;
@group(0) @binding(1) var colorTex: texture_2d<f32>;
@group(0) @binding(2) var depthTex: texture_depth_2d;
@group(0) @binding(3) var linearSamp: sampler;

@vertex
fn vs(@builtin(vertex_index) i: u32) -> @builtin(position) vec4<f32> {
  let x = f32((i << 1u) & 2u) * 2.0 - 1.0;
  let y = f32(i & 2u) * 2.0 - 1.0;
  return vec4<f32>(x, y, 0.0, 1.0);
}

fn acesSimple(x: vec3<f32>) -> vec3<f32> {
  let a = 2.51;
  let b = 0.03;
  let c = 2.43;
  let d = 0.59;
  let e = 0.14;
  let mapped = clamp((x * (a * x + b)) / (x * (c * x + d) + e), vec3<f32>(0.0), vec3<f32>(1.0));
  return pow(mapped, vec3<f32>(1.0 / 2.2));
}

@fragment
fn fs(@builtin(position) pos: vec4<f32>) -> @location(0) vec4<f32> {
  let dims = vec2<f32>(textureDimensions(colorTex));
  let dDims = vec2<i32>(textureDimensions(depthTex));
  let uv = clamp(pos.xy / max(vec2<f32>(1.0), dims), vec2<f32>(0.0), vec2<f32>(1.0));

  if (params.available == 0u) {
    let checker = ((i32(pos.x) >> 4) + (i32(pos.y) >> 4)) & 1;
    let c = select(vec3<f32>(0.10, 0.11, 0.14), vec3<f32>(0.18, 0.14, 0.20), checker == 1);
    return vec4<f32>(c, 1.0);
  }

  if (params.mode == 1u) {
    let px = clamp(vec2<i32>(pos.xy), vec2<i32>(0), max(vec2<i32>(0), dDims - vec2<i32>(1)));
    let d = textureLoad(depthTex, px, 0);
    if (d <= 0.0) {
      return vec4<f32>(0.02, 0.03, 0.06, 1.0);
    }
    let distM = params.nearM / d;
    let v = clamp(1.0 - log2(1.0 + distM * 0.008) / 14.0, 0.0, 1.0);
    return vec4<f32>(vec3<f32>(v), 1.0);
  }

  let s = textureSampleLevel(colorTex, linearSamp, uv, 0.0);
  if (params.mode == 2u) {
    if (s.a <= 0.0) {
      return vec4<f32>(0.06, 0.08, 0.12, 1.0);
    }
    let n = octDecode(s.rg);
    return vec4<f32>(n * 0.5 + 0.5, 1.0);
  }
  if (params.mode == 3u) {
    if (s.a <= 0.0) {
      return vec4<f32>(0.06, 0.08, 0.12, 1.0);
    }
    return vec4<f32>(vec3<f32>(s.b), 1.0);
  }
  if (params.mode == 4u) {
    if (abs(s.r) >= 1.5) {
      return vec4<f32>(0.06, 0.09, 0.14, 1.0);
    }
    let vis = clamp(vec2<f32>(0.5) + s.rg * 40.0, vec2<f32>(0.0), vec2<f32>(1.0));
    return vec4<f32>(vis.x, vis.y, 0.18, 1.0);
  }
  if (params.mode == 5u) {
    if (abs(s.a) < 1e-5) {
      return vec4<f32>(0.05, 0.07, 0.11, 1.0);
    }
    return vec4<f32>(acesSimple(abs(s.rgb)), 1.0);
  }
  if (params.mode == 7u) {
    return vec4<f32>(vec3<f32>(s.r), 1.0);
  }
  return vec4<f32>(acesSimple(max(s.rgb, vec3<f32>(0.0))), 1.0);
}
`,
);

// Same-size debug sampler overlay using normalized canvas UV passed in uniforms so half-res
// targets (ambient, laptop reflection) fill the full viewport smoothly.
const DEBUG_OVERLAY_SCALED_WGSL = DEBUG_OVERLAY_WGSL.replace(
  '  let dims = vec2<f32>(textureDimensions(colorTex));\n  let dDims = vec2<i32>(textureDimensions(depthTex));\n  let uv = clamp(pos.xy / max(vec2<f32>(1.0), dims), vec2<f32>(0.0), vec2<f32>(1.0));',
  '  let dDims = vec2<i32>(textureDimensions(depthTex));\n  let invOut = vec2<f32>(1.0) / max(vec2<f32>(1.0), vec2<f32>(dDims));\n  let uv = clamp(pos.xy * invOut, vec2<f32>(0.0), vec2<f32>(1.0));',
);

function makeSyntheticPool(ring: RingSpec) {
  const ports: MessagePort[] = [];
  const stops: (() => void)[] = [];
  for (let i = 0; i < 2; i++) {
    const ch = new MessageChannel();
    ports.push(ch.port1);
    stops.push(
      serveJobs<GenJob, GenResult>(ch.port2, (job) => {
        if (job.kind !== 'genTile') throw new Error(`unexpected job ${job.kind}`);
        const data: TileData = generateSyntheticTile(ring, job.ringKey, job.key);
        return {
          result: { kind: 'tile', data },
          transfer: [data.heights.buffer, data.material.buffer],
        };
      }),
    );
  }
  const pool = new JobPool<GenJob, GenResult>(ports, { maxInFlightPerWorker: 4 });
  return {
    pool,
    close() {
      pool.close();
      for (const s of stops) s();
    },
  };
}

class OverlayRenderer {
  readonly #pipeline: GPURenderPipeline;
  readonly #layout: GPUBindGroupLayout;
  readonly #paramsBuf: GPUBuffer;
  readonly #paramsU32 = new Uint32Array(4);
  readonly #paramsF32 = new Float32Array(this.#paramsU32.buffer);
  readonly #sampler: GPUSampler;
  readonly #dummyColor: GPUTexture;
  readonly #dummyColorView: GPUTextureView;
  #cachedColor: GPUTextureView | null = null;
  #cachedDepth: GPUTextureView | null = null;
  #bindGroup: GPUBindGroup | null = null;

  constructor(device: GPUDevice, format: GPUTextureFormat) {
    const stageFragment = typeof GPUShaderStage !== 'undefined' ? GPUShaderStage.FRAGMENT : 0x2;
    const bufUniform = typeof GPUBufferUsage !== 'undefined' ? GPUBufferUsage.UNIFORM : 0x0040;
    const bufCopyDst = typeof GPUBufferUsage !== 'undefined' ? GPUBufferUsage.COPY_DST : 0x0008;
    const texBinding =
      typeof GPUTextureUsage !== 'undefined' ? GPUTextureUsage.TEXTURE_BINDING : 0x04;
    const texCopyDst = typeof GPUTextureUsage !== 'undefined' ? GPUTextureUsage.COPY_DST : 0x02;
    this.#layout = device.createBindGroupLayout({
      label: 'hifi-debug',
      entries: [
        { binding: 0, visibility: stageFragment, buffer: { type: 'uniform' } },
        { binding: 1, visibility: stageFragment, texture: { sampleType: 'float' } },
        { binding: 2, visibility: stageFragment, texture: { sampleType: 'depth' } },
        { binding: 3, visibility: stageFragment, sampler: { type: 'filtering' } },
      ],
    });
    const module = device.createShaderModule({
      label: 'hifi-debug',
      code: DEBUG_OVERLAY_SCALED_WGSL,
    });
    this.#pipeline = device.createRenderPipeline({
      label: 'hifi-debug',
      layout: device.createPipelineLayout({ bindGroupLayouts: [this.#layout] }),
      vertex: { module, entryPoint: 'vs' },
      fragment: { module, entryPoint: 'fs', targets: [{ format }] },
      primitive: { topology: 'triangle-list' },
    });
    this.#paramsBuf = device.createBuffer({
      label: 'hifi-debug params',
      size: 16,
      usage: bufUniform | bufCopyDst,
    });
    this.#sampler = device.createSampler({ magFilter: 'linear', minFilter: 'linear' });
    this.#dummyColor = device.createTexture({
      label: 'hifi-debug dummy',
      size: { width: 1, height: 1 },
      format: 'rgba8unorm',
      usage: texBinding | texCopyDst,
    });
    device.queue.writeTexture(
      { texture: this.#dummyColor },
      new Uint8Array([255, 255, 255, 255]),
      { bytesPerRow: 4 },
      { width: 1, height: 1 },
    );
    this.#dummyColorView = this.#dummyColor.createView();
  }

  encode(
    device: GPUDevice,
    encoder: GPUCommandEncoder,
    outView: GPUTextureView,
    mode: DebugViewMode,
    colorView: GPUTextureView | undefined,
    depthView: GPUTextureView | null,
    available: boolean,
  ): void {
    if (mode === 'lit' || !depthView) return;
    const boundColor = colorView ?? this.#dummyColorView;
    if (boundColor !== this.#cachedColor || depthView !== this.#cachedDepth || !this.#bindGroup) {
      this.#bindGroup = device.createBindGroup({
        layout: this.#layout,
        entries: [
          { binding: 0, resource: { buffer: this.#paramsBuf } },
          { binding: 1, resource: boundColor },
          { binding: 2, resource: depthView },
          { binding: 3, resource: this.#sampler },
        ],
      });
      this.#cachedColor = boundColor;
      this.#cachedDepth = depthView;
    }
    this.#paramsU32[0] = MODE_ID[mode];
    this.#paramsU32[1] = available ? 1 : 0;
    this.#paramsF32[2] = NEAR_M;
    this.#paramsU32[3] = 0;
    device.queue.writeBuffer(this.#paramsBuf, 0, this.#paramsU32);
    const pass = encoder.beginRenderPass({
      label: 'hifi-debug',
      colorAttachments: [{ view: outView, loadOp: 'clear', storeOp: 'store' }],
    });
    pass.setPipeline(this.#pipeline);
    pass.setBindGroup(0, this.#bindGroup);
    pass.draw(3);
    pass.end();
  }

  destroy(): void {
    this.#paramsBuf.destroy();
    this.#dummyColor.destroy();
  }
}

const params = new URLSearchParams(location.search);
let tier: QualityLevel = params.get('tier') === 'hero' ? 'hero' : 'laptop';
const rawView = params.get('view');
let viewMode: DebugViewMode = rawView && rawView in MODE_ID ? (rawView as DebugViewMode) : 'lit';
let prepassEnabled = params.get('prepass') !== '0';
let panEnabled = params.get('pan') === '1';
const explicitW = Number(params.get('w') ?? '0');
const explicitH = Number(params.get('h') ?? '0');
const showHud = params.get('hud') !== '0';

const hudEl = document.getElementById('hud') as HTMLDivElement;
const statusEl = document.getElementById('status') as HTMLDivElement;
const readoutEl = document.getElementById('readout') as HTMLPreElement;
const prepassBtn = document.getElementById('toggle-prepass') as HTMLButtonElement;
const panBtn = document.getElementById('toggle-pan') as HTMLButtonElement;
const canvas = document.getElementById('canvas') as HTMLCanvasElement;
if (!showHud) hudEl.classList.add('hidden');

const RENDER_FRAME_METRIC = frameMetric('render');
const ring = debugRing();
const synthetic = makeSyntheticPool(ring);
const fakeView = new FakeView();
const groundH = Math.max(0, syntheticHeightAt(ring, 0, 120, 45));
const baseCam = { ts0: 0, s: 120, u: 45, h: groundH + 120, yaw: 0.42, pitch: -0.28, fovRad: 1.2 };
fakeView.set(baseCam, true);

let renderer: Renderer | null = null;
let terrainPass: TerrainPass | null = null;
let prepassPass: PrepassPass | null = null;
let overlay: OverlayRenderer | null = null;
let adapterLabel = 'unknown';
let timestamps = false;
let panPhase = 0;

function qualityFor(t: QualityLevel): Quality {
  return t === 'hero' ? 'high' : 'low';
}

function targetSize(): { width: number; height: number } {
  if (explicitW > 0 && explicitH > 0) return { width: explicitW, height: explicitH };
  const dpr = Math.min(2, window.devicePixelRatio || 1);
  return {
    width: Math.max(1, Math.round(window.innerWidth * dpr)),
    height: Math.max(1, Math.round(window.innerHeight * dpr)),
  };
}

function updateButtons(): void {
  for (const btn of document.querySelectorAll<HTMLButtonElement>('[data-tier]')) {
    btn.classList.toggle('active', btn.dataset.tier === tier);
  }
  for (const btn of document.querySelectorAll<HTMLButtonElement>('[data-view]')) {
    btn.classList.toggle('active', btn.dataset.view === viewMode);
  }
  prepassBtn.textContent = `prepass: ${prepassEnabled ? 'ON' : 'OFF'}`;
  prepassBtn.classList.toggle('active', prepassEnabled);
  panBtn.textContent = `pan: ${panEnabled ? 'ON' : 'OFF'}`;
  panBtn.classList.toggle('active', panEnabled);
}

function formatMiB(bytes: number): string {
  return `${(bytes / (1024 * 1024)).toFixed(2)} MiB`;
}

function collectMemory(): {
  tier: QualityLevel;
  internal: [number, number];
  output: [number, number];
  renderTargets: TargetMemoryBreakdown;
  sceneBytes: number;
  grandTotalBytes: number;
} {
  const r = renderer;
  const st = r?.stats;
  const iw = st?.internalWidth ?? 0;
  const ih = st?.internalHeight ?? 0;
  const ow = st?.outputWidth ?? 0;
  const oh = st?.outputHeight ?? 0;
  const renderTargets = r
    ? r.hifiTargets.memoryBreakdown()
    : {
        byTarget: Object.fromEntries(RENDER_TARGET_NAMES.map((n) => [n, 0])) as Record<
          RenderTargetName,
          number
        >,
        totalBytes: 0,
        depthCopyBytes: 0,
      };
  const sceneBytes =
    iw * ih * (formatBytesPerPixel(SCENE_COLOR_FORMAT) + formatBytesPerPixel(SCENE_DEPTH_FORMAT));
  return {
    tier,
    internal: [iw, ih],
    output: [ow, oh],
    renderTargets,
    sceneBytes,
    grandTotalBytes: renderTargets.totalBytes + renderTargets.depthCopyBytes + sceneBytes,
  };
}

function pickDebugTarget(r: Renderer): { view: GPUTextureView | undefined; available: boolean } {
  const views = r.hifiTargets.frame.views;
  switch (viewMode) {
    case 'lit':
      return { view: undefined, available: true };
    case 'depth':
      return { view: undefined, available: r.sceneTargets.depthView !== null };
    case 'normalRoughness':
    case 'roughness':
      return { view: views.normalRoughness, available: views.normalRoughness !== undefined };
    case 'motion':
      return { view: views.motion, available: views.motion !== undefined };
    case 'waterSurface':
      return { view: views.waterSurface, available: views.waterSurface !== undefined };
    case 'sceneCopy':
      return { view: views.sceneCopy, available: views.sceneCopy !== undefined };
    case 'ambient':
      return { view: views.ambient, available: views.ambient !== undefined };
    case 'reflection':
      return { view: views.reflection, available: views.reflection !== undefined };
    case 'history':
      return { view: views.history, available: views.history !== undefined };
  }
}

async function rebuildRenderer(): Promise<void> {
  overlay?.destroy();
  overlay = null;
  renderer?.destroy();
  renderer = null;
  for (const name of ['prepass', 'terrain', 'sky', 'scene-copy', 'tonemap']) {
    obs.hist(`gpu.${name}`).reset();
  }
  obs.hist(RENDER_FRAME_METRIC).reset();

  const { width, height } = targetSize();
  canvas.width = width;
  canvas.height = height;

  const q = qualityFor(tier);
  const tp = new TerrainPass({ initialQuality: q, pool: synthetic.pool });
  const sp = new SkyPass();
  const pp = new PrepassPass();
  const sc = new SceneCopyPass();
  terrainPass = tp;
  prepassPass = pp;

  const passes: PassEntry[] = [
    { id: 'terrain', module: { default: () => tp } },
    { id: 'sky', module: { default: () => sp } },
    { id: 'scene-copy', module: { default: () => sc } },
  ];
  if (prepassEnabled) {
    passes.unshift({ id: 'prepass', module: { default: () => pp } });
  }

  const r = new Renderer({
    canvas,
    readable: true,
    flags: new Set([HIFI_FLAG]),
    quality: q,
    passes,
    view: fakeView,
    input: null,
    onDevice: (gpu) => {
      adapterLabel = `${gpu.info.vendor} ${gpu.info.architecture}`.trim() || 'webgpu';
      timestamps = gpu.timestamps;
    },
  });
  await r.start();
  r.resize(width, height, 1);
  if (r.device) {
    overlay = new OverlayRenderer(r.device, r.format);
    r.addPostToneMapHook((encoder, outView) => {
      if (!overlay || !r.device) return;
      const picked = pickDebugTarget(r);
      overlay.encode(
        r.device,
        encoder,
        outView,
        viewMode,
        picked.view,
        r.sceneTargets.depthView,
        picked.available,
      );
    });
  }
  r.setRing(ring);
  const deadline = performance.now() + 20_000;
  while (r.stats.passes.length < passes.length && performance.now() < deadline) {
    await new Promise((res) => setTimeout(res, 10));
  }
  renderer = r;
  updateButtons();
  statusEl.textContent = `Running on ${adapterLabel} (timestamps: ${timestamps ? 'on' : 'off'})`;
}

function stepFrame(nowMs: number): void {
  const r = renderer;
  if (!r) return;
  if (panEnabled) {
    panPhase += 0.018;
    fakeView.set({
      s: baseCam.s + panPhase * 8,
      yaw: baseCam.yaw + Math.sin(panPhase) * 0.14,
    });
  }
  r.frame(nowMs);
  if (showHud && r.stats.frames % 10 === 0) {
    const mem = collectMemory();
    const lines = [
      `tier=${QUALITY_LEVEL_OF[qualityFor(tier)]} view=${viewMode} prepass=${prepassEnabled ? 'on' : 'off'}`,
      `res=${mem.internal[0]}x${mem.internal[1]} -> ${mem.output[0]}x${mem.output[1]}`,
      `passes=${r.stats.passes.join(' -> ')}`,
      `tiles=${terrainPass?.stats.drawnTiles ?? 0} prepassDrawers=${prepassPass?.stats.opaqueDrawers ?? 0}`,
      `gpu.prepass=${obs.hist('gpu.prepass').percentile(0.5).toFixed(3)} ms (n=${obs.hist('gpu.prepass').count})`,
      `gpu.terrain=${obs.hist('gpu.terrain').percentile(0.5).toFixed(3)} ms (n=${obs.hist('gpu.terrain').count})`,
      `gpu.scene-copy=${obs.hist('gpu.scene-copy').percentile(0.5).toFixed(3)} ms`,
      `cpu=${r.stats.lastCpuMs.toFixed(3)} ms`,
      `hifi targets=${formatMiB(mem.renderTargets.totalBytes)} (scene=${formatMiB(mem.sceneBytes)})`,
    ];
    for (const name of RENDER_TARGET_NAMES) {
      const ext = r.hifiTargets.extentOf(name);
      const b = mem.renderTargets.byTarget[name];
      lines.push(`  ${name}: ${ext.width}x${ext.height} (${formatMiB(b)})`);
    }
    readoutEl.textContent = lines.join('\n');
  }
}

document.getElementById('tier-row')?.addEventListener('click', (e) => {
  const btn = (e.target as HTMLElement).closest<HTMLButtonElement>('button');
  if (!btn) return;
  if (btn.dataset.tier === 'laptop' || btn.dataset.tier === 'hero') {
    tier = btn.dataset.tier;
    renderer?.setQuality(qualityFor(tier));
    updateButtons();
  } else if (btn.id === 'toggle-prepass') {
    prepassEnabled = !prepassEnabled;
    void rebuildRenderer();
  } else if (btn.id === 'toggle-pan') {
    panEnabled = !panEnabled;
    if (!panEnabled) fakeView.set(baseCam, true);
    updateButtons();
  }
});

document.getElementById('view-row')?.addEventListener('click', (e) => {
  const btn = (e.target as HTMLElement).closest<HTMLButtonElement>('[data-view]');
  const v = btn?.dataset.view;
  if (v && v in MODE_ID) {
    viewMode = v as DebugViewMode;
    updateButtons();
  }
});

window.addEventListener('resize', () => {
  if (explicitW > 0 && explicitH > 0) return;
  const { width, height } = targetSize();
  renderer?.resize(width, height, 1);
});

let ready = false;
function readMetricSummary(name: string) {
  return obs.hist(name).summary();
}

const api = {
  get ready() {
    return ready;
  },
  get adapter() {
    return adapterLabel;
  },
  get timestamps() {
    return timestamps;
  },
  async settleTerrain(maxMs = 15_000) {
    const end = performance.now() + maxMs;
    while (performance.now() < end) {
      const st = terrainPass?.stats;
      if (st && st.drawnTiles > 0 && st.stream.inFlight === 0 && st.stream.readyQueue === 0) {
        return st;
      }
      await new Promise((res) => requestAnimationFrame(() => res(undefined)));
    }
    return terrainPass?.stats ?? null;
  },
  async waitFrames(count: number) {
    for (let i = 0; i < count; i++) {
      await new Promise((res) => requestAnimationFrame(() => res(undefined)));
    }
  },
  resetMetrics() {
    for (const name of [
      'gpu.prepass',
      'gpu.terrain',
      'gpu.sky',
      'gpu.scene-copy',
      'gpu.tonemap',
      RENDER_FRAME_METRIC,
    ]) {
      obs.hist(name).reset();
    }
  },
  setView(mode: DebugViewMode) {
    viewMode = mode;
    updateButtons();
  },
  async setConfig(opts: {
    tier?: QualityLevel;
    prepass?: boolean;
    pan?: boolean;
    width?: number;
    height?: number;
  }) {
    if (opts.tier) tier = opts.tier;
    if (opts.pan !== undefined) panEnabled = opts.pan;
    if (!panEnabled) fakeView.set(baseCam, true);
    const needRebuild = opts.prepass !== undefined && opts.prepass !== prepassEnabled;
    if (opts.prepass !== undefined) prepassEnabled = opts.prepass;
    if (needRebuild) {
      await rebuildRenderer();
    } else if (renderer) {
      renderer.setQuality(qualityFor(tier));
      if (opts.width && opts.height) {
        canvas.width = opts.width;
        canvas.height = opts.height;
        renderer.resize(opts.width, opts.height, 1);
      }
      updateButtons();
    }
  },
  memory: collectMemory,
  metrics() {
    return {
      prepass: readMetricSummary('gpu.prepass'),
      terrain: readMetricSummary('gpu.terrain'),
      sky: readMetricSummary('gpu.sky'),
      sceneCopy: readMetricSummary('gpu.scene-copy'),
      tonemap: readMetricSummary('gpu.tonemap'),
      cpuFrame: readMetricSummary(RENDER_FRAME_METRIC),
      tiles: terrainPass?.stats.drawnTiles ?? 0,
      prepassDrawers: prepassPass?.stats.opaqueDrawers ?? 0,
      frames: renderer?.stats.frames ?? 0,
    };
  },
};
(globalThis as Record<string, unknown>).__wb = api;

function loop(nowMs: number): void {
  stepFrame(nowMs);
  requestAnimationFrame(loop);
}

rebuildRenderer()
  .then(() => {
    ready = true;
    requestAnimationFrame(loop);
  })
  .catch((err: unknown) => {
    statusEl.textContent = `Error: ${err instanceof Error ? err.message : String(err)}`;
    statusEl.style.color = '#f85149';
  });
