// Interactive workbench for render-clouds (packages/render/workbench/clouds.html).
// Combines SkyPass (100), TerrainPass (200, synchronous coarse/medium preload), a lightweight
// preview pass multiplying sunlit ground by CloudShadowResources (`cloudShadowAtWgsl`, 210),
// optional near conifer silhouettes (~95-145 m) for crisp occlusion checks (220),
// AtmospherePass (300), and CloudsPass (310). Exposes `window.__wb` for render-clouds.ts.
import {
  FRAME_UNIFORMS_WGSL,
  type FrameContext,
  frameMetric,
  type GenBroadcast,
  type GenJob,
  type GenResult,
  gpuPassMetric,
  OBS_ENDPOINT,
  type ObsRecord,
  type OverviewData,
  PASS_ORDER,
  PROTOCOL_VERSION,
  type Quality,
  type RenderPass,
  type RingSpec,
  TILE_BASE_M,
} from '@arcward/core';
import { timeForDayFraction } from '@arcward/light';
import { initObs, startHub } from '@arcward/obs';
import { JobPool } from '@arcward/transport';
import { flag as atmosFlag, createAtmospherePass } from '../atmosphere/pass.ts';
import {
  AtmosphereHifiApplyPass,
  createAtmosphereHifiPass,
  HifiSkyPass,
  flag as hifiAtmosFlag,
} from '../atmosphere-hifi/index.ts';
import { Renderer } from '../frame/renderer.ts';
import { SCENE_COLOR_FORMAT, SCENE_DEPTH_FORMAT } from '../frame/targets.ts';
import { FakeView } from '../frame/testing.ts';
import { skyLightFill } from '../sky/light-compat.ts';
import { createSkyPass, flag as skyFlag } from '../sky/pass.ts';
import { SKY_PRESETS, type SkyPresetId, skyPresetById } from '../sky/presets.ts';
import { DEFAULT_TERRAIN_MATERIALS } from '../terrain/materials.ts';
import { TerrainPass, flag as terrainFlag } from '../terrain/pass.ts';
import { createSelectScratch, selectTilesInto } from '../terrain/select.ts';
import {
  generateSyntheticTile,
  syntheticHeightAt,
  syntheticMaterial,
} from '../terrain/synthetic.ts';
import { STAND_IN_LAYER } from './model.ts';
import { flag as cloudsFlag, createCloudsPass } from './pass.ts';
import { CloudShadowResources, cloudShadowAtWgsl } from './shadowmap.ts';
import { DEFAULT_WIND_MPS } from './wgsl-common.ts';

const DEG = Math.PI / 180;

export interface CloudsSceneOptions {
  preset?: SkyPresetId;
  quality?: Quality;
  timeFrac?: number;
  heightM?: number;
  yaw?: number;
  pitch?: number;
  fovDeg?: number;
  coverage?: number;
  density?: number;
  baseM?: number;
  topM?: number;
  windSpeed?: number;
  windTimeS?: number;
  enabled?: boolean;
  reproject?: boolean;
  detail?: boolean;
  shadowOverlay?: boolean;
  groundShadows?: boolean;
  nearTrees?: boolean;
  movingWeather?: boolean;
  hud?: boolean;
}

function buildMatchedOverview(ring: RingSpec, width = 512, height = 24): OverviewData {
  const albedo = new Uint8Array(width * height * 4);
  const heights = new Float32Array(width * height);
  const halfW = 0.5 * ring.widthM;
  const ringKey = `${ring.gen}:${ring.seed.toString(16)}`;
  const stepM = Math.max(1000, ring.circumferenceM / width);
  for (let y = 0; y < height; y++) {
    const uNorm = ((y + 0.5) / height) * 2 - 1;
    const uM = uNorm * halfW;
    for (let x = 0; x < width; x++) {
      const sNorm = (x + 0.5) / width;
      const absSM = sNorm * ring.circumferenceM;
      const ts0 = Math.floor(absSM / TILE_BASE_M);
      const localS = absSM - ts0 * TILE_BASE_M;
      const h = syntheticHeightAt(ring, ts0, localS, uM, stepM);
      const hS = syntheticHeightAt(ring, ts0, localS + 200, uM, stepM);
      const hU = syntheticHeightAt(ring, ts0, localS, uM + 200, stepM);
      const slope = Math.hypot(hS - h, hU - h) / 200;
      const matId = syntheticMaterial(h, slope);
      const mat = DEFAULT_TERRAIN_MATERIALS[matId] ?? DEFAULT_TERRAIN_MATERIALS[2];
      const rgb = mat?.baseColorRGB ?? [0.1, 0.28, 0.06];
      const idx = y * width + x;
      heights[idx] = h;
      albedo[idx * 4] = Math.round(Math.min(1, Math.max(0, rgb[0])) * 255);
      albedo[idx * 4 + 1] = Math.round(Math.min(1, Math.max(0, rgb[1])) * 255);
      albedo[idx * 4 + 2] = Math.round(Math.min(1, Math.max(0, rgb[2])) * 255);
      albedo[idx * 4 + 3] = matId === 0 ? 255 : 0;
    }
  }
  return { ringKey, width, height, rows: [0, height], albedo, heights };
}

// Workbench-only screen-space multiply applying `CloudShadowResources` onto opaque terrain
// before AtmospherePass (300) so drifting cumulus shadows are visible on land ahead of #152/#156.
class GroundShadowPreviewPass implements RenderPass {
  readonly name = 'wb-cloud-ground-shadow';
  readonly order = PASS_ORDER.terrain + 10;
  enabled = true;
  #pipe: GPURenderPipeline | null = null;
  #g0Layout: GPUBindGroupLayout | null = null;
  #g0: GPUBindGroup | null = null;
  #boundDepth: GPUTextureView | null = null;
  #boundFrame: GPUBuffer | null = null;

  async init(device: GPUDevice): Promise<void> {
    const code = /* wgsl */ `
${FRAME_UNIFORMS_WGSL}
${cloudShadowAtWgsl(1)}

@group(0) @binding(0) var<uniform> frame: FrameUniforms;
@group(0) @binding(1) var depthTex: texture_depth_2d;

struct VOut {
  @builtin(position) pos: vec4<f32>,
  @location(0) ray: vec3<f32>,
};

@vertex
fn vs(@builtin(vertex_index) vid: u32) -> VOut {
  let x = f32(i32(vid & 1u) * 4 - 1);
  let y = f32(i32(vid >> 1u) * 4 - 1);
  let clip1 = frame.invViewProj * vec4<f32>(x, y, 1.0, 1.0);
  return VOut(vec4<f32>(x, y, 0.0, 1.0), clip1.xyz / clip1.w);
}

@fragment
fn fs(in: VOut) -> @location(0) vec4<f32> {
  let d = textureLoad(depthTex, vec2<i32>(in.pos.xy), 0);
  if (d <= 0.0) {
    discard;
  }
  let camRel = in.ray / d;
  let sunVis = smoothstep(0.0, 0.12, frame.sunDir.z) * frame.sunDir.w;
  let tr = cloudShadowAt(camRel);
  let factor = mix(1.0, mix(0.28, 1.0, tr), sunVis);
  return vec4<f32>(factor, factor, factor, 1.0);
}
`;
    this.#g0Layout = device.createBindGroupLayout({
      entries: [
        {
          binding: 0,
          visibility: GPUShaderStage.VERTEX | GPUShaderStage.FRAGMENT,
          buffer: { type: 'uniform' },
        },
        { binding: 1, visibility: GPUShaderStage.FRAGMENT, texture: { sampleType: 'depth' } },
      ],
    });
    const mod = device.createShaderModule({ label: 'wb ground shadow preview', code });
    this.#pipe = device.createRenderPipeline({
      layout: device.createPipelineLayout({
        bindGroupLayouts: [this.#g0Layout, CloudShadowResources.for(device).layout],
      }),
      vertex: { module: mod, entryPoint: 'vs' },
      fragment: {
        module: mod,
        entryPoint: 'fs',
        targets: [
          {
            format: SCENE_COLOR_FORMAT,
            blend: {
              color: { srcFactor: 'zero', dstFactor: 'src', operation: 'add' },
              alpha: { srcFactor: 'zero', dstFactor: 'one', operation: 'add' },
            },
          },
        ],
      },
      primitive: { topology: 'triangle-list' },
    });
  }

  setRing(): void {}

  encode(ctx: FrameContext): void {
    if (!this.enabled || !this.#pipe || !this.#g0Layout) return;
    if (!this.#g0 || this.#boundDepth !== ctx.depthView || this.#boundFrame !== ctx.frameUniforms) {
      this.#g0 = ctx.device.createBindGroup({
        layout: this.#g0Layout,
        entries: [
          { binding: 0, resource: { buffer: ctx.frameUniforms } },
          { binding: 1, resource: ctx.depthView },
        ],
      });
      this.#boundDepth = ctx.depthView;
      this.#boundFrame = ctx.frameUniforms;
    }
    const rp = ctx.encoder.beginRenderPass({
      label: 'wb ground shadow preview',
      colorAttachments: [{ view: ctx.colorView, loadOp: 'load', storeOp: 'store' }],
    });
    rp.setPipeline(this.#pipe);
    rp.setBindGroup(0, this.#g0);
    rp.setBindGroup(1, CloudShadowResources.for(ctx.device).bindGroup);
    rp.draw(3);
    rp.end();
  }

  destroy(): void {
    this.#pipe = null;
    this.#g0 = null;
  }
}

// Lightweight near conifer silhouettes (at 95-145 m along +s) drawn with reversed-Z depth so
// depth-aware upsampling behind near foreground silhouettes can be judged visually.
class NearTreeSilhouettesPass implements RenderPass {
  readonly name = 'wb-near-trees';
  readonly order = PASS_ORDER.trees;
  enabled = false;
  #pipe: GPURenderPipeline | null = null;
  #vb: GPUBuffer | null = null;
  #vertCount = 0;
  #g0Layout: GPUBindGroupLayout | null = null;
  #g0: GPUBindGroup | null = null;
  #boundFrame: GPUBuffer | null = null;

  async init(device: GPUDevice): Promise<void> {
    const verts: number[] = [];
    const pushTri = (
      ax: number,
      ay: number,
      az: number,
      bx: number,
      by: number,
      bz: number,
      cx: number,
      cy: number,
      cz: number,
      r: number,
      g: number,
      b: number,
    ) => {
      verts.push(ax, ay, az, r, g, b, bx, by, bz, r, g, b, cx, cy, cz, r, g, b);
    };
    const trees = [
      { x: 92, y: -38, baseZ: -26, h: 66, rad: 10 },
      { x: 106, y: -24, baseZ: -26, h: 78, rad: 12 },
      { x: 118, y: -11, baseZ: -26, h: 60, rad: 9.5 },
      { x: 96, y: 31, baseZ: -26, h: 72, rad: 11 },
      { x: 112, y: 44, baseZ: -26, h: 82, rad: 13 },
    ];
    for (const tr of trees) {
      // Trunk
      const tw = tr.rad * 0.14;
      pushTri(
        tr.x,
        tr.y - tw,
        tr.baseZ,
        tr.x,
        tr.y + tw,
        tr.baseZ,
        tr.x,
        tr.y + tw,
        tr.baseZ + tr.h * 0.4,
        0.08,
        0.05,
        0.03,
      );
      pushTri(
        tr.x,
        tr.y - tw,
        tr.baseZ,
        tr.x,
        tr.y + tw,
        tr.baseZ + tr.h * 0.4,
        tr.x,
        tr.y - tw,
        tr.baseZ + tr.h * 0.4,
        0.08,
        0.05,
        0.03,
      );
      // 4 tiered evergreen bough cones facing camera
      for (let tier = 0; tier < 4; tier++) {
        const f0 = 0.22 + tier * 0.18;
        const f1 = Math.min(1, f0 + 0.34);
        const w = tr.rad * (1 - tier * 0.21);
        const z0 = tr.baseZ + tr.h * f0;
        const z1 = tr.baseZ + tr.h * f1;
        const shade = 0.045 + tier * 0.015;
        pushTri(
          tr.x,
          tr.y - w,
          z0,
          tr.x,
          tr.y + w,
          z0,
          tr.x,
          tr.y,
          z1,
          shade * 0.7,
          shade * 1.4,
          shade * 0.65,
        );
      }
    }
    const f32 = new Float32Array(verts);
    this.#vertCount = f32.length / 6;
    this.#vb = device.createBuffer({
      label: 'wb near trees vb',
      size: f32.byteLength,
      usage: GPUBufferUsage.VERTEX | GPUBufferUsage.COPY_DST,
    });
    device.queue.writeBuffer(this.#vb, 0, f32);

    const code = /* wgsl */ `
${FRAME_UNIFORMS_WGSL}
@group(0) @binding(0) var<uniform> frame: FrameUniforms;
struct VOut {
  @builtin(position) pos: vec4<f32>,
  @location(0) col: vec3<f32>,
};
@vertex
fn vs(@location(0) p: vec3<f32>, @location(1) c: vec3<f32>) -> VOut {
  return VOut(frame.viewProj * vec4<f32>(p, 1.0), c);
}
@fragment
fn fs(in: VOut) -> @location(0) vec4<f32> {
  let light = 0.25 + 0.9 * max(frame.sunDir.z, 0.0) * frame.sunDir.w;
  return vec4<f32>(in.col * frame.sunColor.rgb * light, 1.0);
}
`;
    this.#g0Layout = device.createBindGroupLayout({
      entries: [
        {
          binding: 0,
          visibility: GPUShaderStage.VERTEX | GPUShaderStage.FRAGMENT,
          buffer: { type: 'uniform' },
        },
      ],
    });
    const mod = device.createShaderModule({ label: 'wb near trees', code });
    this.#pipe = device.createRenderPipeline({
      layout: device.createPipelineLayout({ bindGroupLayouts: [this.#g0Layout] }),
      vertex: {
        module: mod,
        entryPoint: 'vs',
        buffers: [
          {
            arrayStride: 24,
            attributes: [
              { shaderLocation: 0, offset: 0, format: 'float32x3' },
              { shaderLocation: 1, offset: 12, format: 'float32x3' },
            ],
          },
        ],
      },
      fragment: { module: mod, entryPoint: 'fs', targets: [{ format: SCENE_COLOR_FORMAT }] },
      depthStencil: {
        format: SCENE_DEPTH_FORMAT,
        depthWriteEnabled: true,
        depthCompare: 'greater',
      },
      primitive: { topology: 'triangle-list', cullMode: 'none' },
    });
  }

  setRing(): void {}

  encode(ctx: FrameContext): void {
    if (!this.enabled || !this.#pipe || !this.#vb || !this.#g0Layout) return;
    if (!this.#g0 || this.#boundFrame !== ctx.frameUniforms) {
      this.#g0 = ctx.device.createBindGroup({
        layout: this.#g0Layout,
        entries: [{ binding: 0, resource: { buffer: ctx.frameUniforms } }],
      });
      this.#boundFrame = ctx.frameUniforms;
    }
    const rp = ctx.encoder.beginRenderPass({
      label: 'wb near trees',
      colorAttachments: [{ view: ctx.colorView, loadOp: 'load', storeOp: 'store' }],
      depthStencilAttachment: { view: ctx.depthView, depthLoadOp: 'load', depthStoreOp: 'store' },
    });
    rp.setPipeline(this.#pipe);
    rp.setBindGroup(0, this.#g0);
    rp.setVertexBuffer(0, this.#vb);
    rp.draw(this.#vertCount);
    rp.end();
  }

  destroy(): void {
    this.#vb?.destroy();
    this.#vb = null;
    this.#pipe = null;
  }
}

function byId<T extends HTMLElement>(id: string): T {
  const el = document.getElementById(id);
  if (!el) throw new Error(`missing #${id}`);
  return el as T;
}

export function startCloudsWorkbench(): void {
  const q = new URLSearchParams(window.location.search);
  const canvas = byId<HTMLCanvasElement>('clouds-canvas');
  const hudEl = byId<HTMLDivElement>('hud');
  const statsEl = byId<HTMLPreElement>('stats');
  const dockEl = byId<HTMLDivElement>('dock');
  const errEl = byId<HTMLDivElement>('err');
  const presetsEl = byId<HTMLDivElement>('presets');
  const toggleHudBtn = byId<HTMLButtonElement>('toggle-hud');
  const enabledInput = byId<HTMLInputElement>('ctl-enabled');
  const reprojInput = byId<HTMLInputElement>('ctl-reproject');
  const shadowOverlayInput = byId<HTMLInputElement>('ctl-shadow-overlay');
  const treesInput = byId<HTMLInputElement>('ctl-trees');
  const weatherBtn = byId<HTMLButtonElement>('btn-weather');
  const qualityBtn = byId<HTMLButtonElement>('btn-quality');
  const covInput = byId<HTMLInputElement>('ctl-coverage');
  const covVal = byId<HTMLSpanElement>('val-coverage');
  const densInput = byId<HTMLInputElement>('ctl-density');
  const densVal = byId<HTMLSpanElement>('val-density');
  const baseInput = byId<HTMLInputElement>('ctl-base');
  const baseVal = byId<HTMLSpanElement>('val-base');
  const topInput = byId<HTMLInputElement>('ctl-top');
  const topVal = byId<HTMLSpanElement>('val-top');
  const timeInput = byId<HTMLInputElement>('ctl-time');
  const timeVal = byId<HTMLSpanElement>('val-time');
  const windInput = byId<HTMLInputElement>('ctl-wind');
  const windVal = byId<HTMLSpanElement>('val-wind');

  const initialPreset = (q.get('preset') as SkyPresetId) || 'tuned';
  let quality: Quality = q.get('quality') === 'low' ? 'low' : 'high';
  const state = {
    presetId: skyPresetById(initialPreset).id,
    spec: structuredClone(skyPresetById(initialPreset).spec),
    timeFrac: Number(q.get('t') ?? 0.5),
    heightM: Number(q.get('alt') ?? 160),
    yaw: Number(q.get('yaw') ?? 0.209),
    pitch: Number(q.get('pitch') ?? 0.192),
    fovDeg: Number(q.get('fov') ?? 62),
    coverage: Number(q.get('coverage') ?? STAND_IN_LAYER.coverage),
    density: Number(q.get('density') ?? STAND_IN_LAYER.density),
    baseM: Number(q.get('base') ?? STAND_IN_LAYER.baseM),
    topM: Number(q.get('top') ?? STAND_IN_LAYER.topM),
    windSpeed: Number(q.get('wind') ?? 6),
    windTimeS: 120,
    enabled: q.get('enabled') !== '0',
    reproject: true,
    detail: true,
    shadowOverlay: false,
    groundShadows: true,
    nearTrees: q.get('trees') === '1',
    movingWeather: q.get('still') !== '1',
    hud: q.get('hud') !== '0',
    ready: false,
    fatal: '',
    adapter: '',
    fps: 0,
    frames: 0,
  };

  initObs({ thread: 'main', dev: true });
  const latest = new Map<string, Extract<ObsRecord, { k: 'hist' }>>();
  const errors: string[] = [];
  const hub = startHub({
    endpoint: OBS_ENDPOINT,
    ctx: {
      build: 'workbench',
      gen: state.spec.gen,
      address: `preset:${state.presetId}`,
      quality,
      gpu: '?',
      session: crypto.randomUUID(),
    },
    ports: [],
    flushMs: 5000,
    telemetry: q.get('telemetry') === '1',
    observePage: true,
  });
  hub.addSink({
    name: 'clouds-workbench',
    write(records) {
      for (const r of records) {
        if (r.k === 'hist') latest.set(r.n, r);
        else if (r.k === 'error') errors.push(r.msg);
        else if (r.k === 'event' && r.n === 'gpu' && r.d) {
          state.adapter =
            `${String(r.d.vendor ?? '')} ${String(r.d.architecture ?? '')} ${String(r.d.description ?? '')}`.trim();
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
        flags: [skyFlag, terrainFlag, atmosFlag, cloudsFlag],
        jobs: jobCh.port2,
        obs: obsCh.port2,
      },
      [jobCh.port2, obsCh.port2],
    );
    workers.push(w);
    jobPorts.push(jobCh.port1);
  }
  const pool = new JobPool<GenJob, GenResult>(jobPorts, { maxInFlightPerWorker: 2 });
  const broadcastRing = (spec: RingSpec) => {
    const msg: GenBroadcast = { v: PROTOCOL_VERSION, type: 'setRing', spec };
    pool.broadcast(msg);
  };
  broadcastRing(state.spec);

  const useHifiAtmos = q.get('atmo') !== 'm1';
  const view = new FakeView();
  const skyPass = useHifiAtmos ? null : createSkyPass();
  const hifiAtmosPass = useHifiAtmos ? createAtmosphereHifiPass() : null;
  const hifiSkyPass = hifiAtmosPass ? new HifiSkyPass(hifiAtmosPass) : null;
  const terrainPass = new TerrainPass({ pool, initialQuality: quality });
  const groundShadowPass = new GroundShadowPreviewPass();
  const nearTreesPass = new NearTreeSilhouettesPass();
  const atmosPass = useHifiAtmos ? null : createAtmospherePass();
  const hifiApplyPass = hifiAtmosPass ? new AtmosphereHifiApplyPass(hifiAtmosPass) : null;
  const cloudsPass = createCloudsPass();
  if (hifiAtmosPass) cloudsPass.setAtmosphereSource(hifiAtmosPass);
  const uploadOverview = (ov: OverviewData) => {
    skyPass?.uploadOverview(ov);
    hifiSkyPass?.uploadOverview(ov);
  };

  const passEntries = [
    ...(hifiAtmosPass
      ? [{ id: 'atmosphere-hifi', module: { default: () => hifiAtmosPass, flag: hifiAtmosFlag } }]
      : []),
    ...(hifiSkyPass
      ? [{ id: 'hifi-sky', module: { default: () => hifiSkyPass, flag: hifiAtmosFlag } }]
      : []),
    ...(skyPass ? [{ id: 'sky', module: { default: () => skyPass, flag: skyFlag } }] : []),
    { id: 'terrain', module: { default: () => terrainPass, flag: terrainFlag } },
    { id: 'wb-shadow', module: { default: () => groundShadowPass, flag: 'wb-shadow' } },
    { id: 'wb-trees', module: { default: () => nearTreesPass, flag: 'wb-trees' } },
    ...(hifiApplyPass
      ? [{ id: 'atmo-hifi-apply', module: { default: () => hifiApplyPass, flag: hifiAtmosFlag } }]
      : []),
    ...(atmosPass
      ? [{ id: 'atmosphere', module: { default: () => atmosPass, flag: atmosFlag } }]
      : []),
    { id: 'clouds', module: { default: () => cloudsPass, flag: cloudsFlag } },
  ];

  const renderer = new Renderer({
    canvas,
    flags: new Set([
      ...(useHifiAtmos ? [hifiAtmosFlag] : [skyFlag, atmosFlag]),
      terrainFlag,
      cloudsFlag,
      'wb-shadow',
      'wb-trees',
    ]),
    quality,
    view,
    readable: q.get('readable') === '1',
    passes: passEntries,
    onFatal(reason) {
      state.fatal = reason;
      errEl.textContent = reason;
      errEl.hidden = false;
    },
    onPasses() {
      const ov = buildMatchedOverview(state.spec);
      uploadOverview(ov);
      preloadVisibleTiles();
      state.ready = true;
    },
  });
  renderer.uniforms.lightFill = skyLightFill;
  renderer.setRing(state.spec);

  const scratch = createSelectScratch(512);
  const preloadVisibleTiles = () => {
    const w = Math.max(1, canvas.width || window.innerWidth);
    const h = Math.max(1, canvas.height || window.innerHeight);
    const groundH = syntheticHeightAt(state.spec, 0, 0, 0);
    const camH = Math.max(groundH + 12, state.heightM);
    selectTilesInto(
      {
        ring: state.spec,
        cam: { ts0: 0, s: 0, u: 0, h: camH },
        yaw: state.yaw,
        pitch: state.pitch,
        fovRad: state.fovDeg * DEG,
        aspect: w / h,
        viewportHeight: h,
        quality,
        refH: groundH,
        frustumCull: true,
      },
      scratch,
    );
    const ringKey = `${state.spec.gen}:${state.spec.seed.toString(16)}`;
    for (let i = 0; i < scratch.count; i++) {
      const key = scratch.tiles[i]?.key;
      if (key && key.level >= 4) {
        terrainPass.preloadTile(generateSyntheticTile(state.spec, ringKey, key));
      }
    }
  };

  const applyPassSettings = (reset = false) => {
    cloudsPass.enabled = state.enabled;
    cloudsPass.reprojectEnabled = state.reproject;
    cloudsPass.detailEnabled = state.detail;
    cloudsPass.shadowOverlay = state.shadowOverlay;
    cloudsPass.layer.coverage = state.coverage;
    cloudsPass.layer.density = state.density;
    cloudsPass.layer.baseM = state.baseM;
    cloudsPass.layer.topM = Math.max(state.baseM + 300, state.topM);
    cloudsPass.windMps[0] = DEFAULT_WIND_MPS[0] * state.windSpeed;
    cloudsPass.windMps[1] = DEFAULT_WIND_MPS[1] * state.windSpeed;
    cloudsPass.windTimeOverrideS = state.windTimeS;
    groundShadowPass.enabled = state.enabled && state.groundShadows;
    nearTreesPass.enabled = state.nearTrees;
    if (reset) cloudsPass.resetHistory();
  };

  const syncView = (jump = true) => {
    const groundH = syntheticHeightAt(state.spec, 0, 0, 0);
    const camH = Math.max(groundH + 12, state.heightM);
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
  const syncUi = () => {
    hudEl.hidden = !state.hud;
    statsEl.hidden = !state.hud;
    dockEl.hidden = !state.hud;
    toggleHudBtn.hidden = hideAllChrome && !state.hud;
    toggleHudBtn.textContent = state.hud ? 'Hide UI (H)' : 'Show UI (H)';
    enabledInput.checked = state.enabled;
    reprojInput.checked = state.reproject;
    shadowOverlayInput.checked = state.shadowOverlay;
    treesInput.checked = state.nearTrees;
    weatherBtn.textContent = state.movingWeather ? 'Pause wind' : 'Move wind';
    qualityBtn.textContent =
      quality === 'high' ? 'Tier: Hero (96 steps)' : 'Tier: Laptop (32 steps)';
    covInput.value = String(Math.round(state.coverage * 100));
    covVal.textContent = state.coverage.toFixed(2);
    densInput.value = String(Math.round(state.density * 100));
    densVal.textContent = state.density.toFixed(2);
    baseInput.value = String(Math.round(state.baseM));
    baseVal.textContent = `${Math.round(state.baseM)} m`;
    topInput.value = String(Math.round(state.topM));
    topVal.textContent = `${Math.round(state.topM)} m`;
    timeInput.value = String(Math.round(state.timeFrac * 1000));
    const hrs = Math.floor(state.timeFrac * 24) % 24;
    const mins = Math.floor((state.timeFrac * 24 - hrs) * 60);
    timeVal.textContent = `${String(hrs).padStart(2, '0')}:${String(mins).padStart(2, '0')}`;
    windInput.value = String(Math.round(state.windSpeed * 10));
    windVal.textContent = `${state.windSpeed.toFixed(1)}×`;
    hudEl.innerHTML =
      `<strong>${skyPresetById(state.presetId).label}</strong> · ` +
      `Clouds: <strong>${state.enabled ? 'ON' : 'OFF'}</strong> · ` +
      `cov ${state.coverage.toFixed(2)} · ` +
      `${Math.round(state.baseM)}–${Math.round(state.topM)} m`;
    for (const b of presetsEl.querySelectorAll<HTMLButtonElement>('button')) {
      b.dataset.active = b.dataset.id === state.presetId ? '1' : '0';
    }
  };

  for (const p of SKY_PRESETS) {
    const btn = document.createElement('button');
    btn.type = 'button';
    btn.dataset.id = p.id;
    btn.textContent = p.id;
    btn.addEventListener('click', () => {
      state.presetId = p.id;
      state.spec = structuredClone(p.spec);
      broadcastRing(state.spec);
      renderer.setRing(state.spec);
      uploadOverview(buildMatchedOverview(state.spec));
      syncView(true);
      preloadVisibleTiles();
      applyPassSettings(true);
      syncUi();
    });
    presetsEl.appendChild(btn);
  }

  enabledInput.addEventListener('change', () => {
    state.enabled = enabledInput.checked;
    applyPassSettings(true);
    syncUi();
  });
  reprojInput.addEventListener('change', () => {
    state.reproject = reprojInput.checked;
    applyPassSettings(true);
    syncUi();
  });
  shadowOverlayInput.addEventListener('change', () => {
    state.shadowOverlay = shadowOverlayInput.checked;
    applyPassSettings(false);
    syncUi();
  });
  treesInput.addEventListener('change', () => {
    state.nearTrees = treesInput.checked;
    applyPassSettings(true);
    syncUi();
  });
  weatherBtn.addEventListener('click', () => {
    state.movingWeather = !state.movingWeather;
    syncUi();
  });
  qualityBtn.addEventListener('click', () => {
    quality = quality === 'high' ? 'low' : 'high';
    renderer.setQuality(quality);
    cloudsPass.resetHistory();
    syncUi();
  });
  covInput.addEventListener('input', () => {
    state.coverage = Number(covInput.value) / 100;
    applyPassSettings(false);
    syncUi();
  });
  densInput.addEventListener('input', () => {
    state.density = Number(densInput.value) / 100;
    applyPassSettings(false);
    syncUi();
  });
  baseInput.addEventListener('input', () => {
    state.baseM = Number(baseInput.value);
    if (state.topM < state.baseM + 300) state.topM = state.baseM + 300;
    applyPassSettings(false);
    syncUi();
  });
  topInput.addEventListener('input', () => {
    state.topM = Math.max(state.baseM + 300, Number(topInput.value));
    applyPassSettings(false);
    syncUi();
  });
  timeInput.addEventListener('input', () => {
    state.timeFrac = Number(timeInput.value) / 1000;
    syncView(true);
    applyPassSettings(true);
    syncUi();
  });
  windInput.addEventListener('input', () => {
    state.windSpeed = Number(windInput.value) / 10;
    applyPassSettings(false);
    syncUi();
  });
  toggleHudBtn.addEventListener('click', () => {
    state.hud = !state.hud;
    syncUi();
  });
  window.addEventListener('keydown', (e) => {
    if (e.key === 'h' || e.key === 'H') {
      state.hud = !state.hud;
      syncUi();
    }
  });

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
    state.pitch = Math.max(-1.2, Math.min(1.4, state.pitch - dy * 0.004));
    syncView(true);
  });
  const endDrag = () => {
    dragging = false;
  };
  canvas.addEventListener('pointerup', endDrag);
  canvas.addEventListener('pointercancel', endDrag);

  let resizeW = window.innerWidth;
  let resizeH = window.innerHeight;
  let overrideSize = false;
  const doResize = () => {
    const w = overrideSize ? resizeW : window.innerWidth;
    const h = overrideSize ? resizeH : window.innerHeight;
    const dpr = overrideSize ? 1 : Math.min(window.devicePixelRatio || 1, 2);
    renderer.resize(w, h, dpr);
  };
  window.addEventListener('resize', () => {
    overrideSize = false;
    doResize();
  });

  const handle = {
    stats() {
      const hists: Record<
        string,
        { count: number; p50: number; p95: number; p99: number; max: number }
      > = {};
      for (const [k, r] of latest) {
        hists[k] = { count: r.count, p50: r.p50, p95: r.p95, p99: r.p99, max: r.max };
      }
      return {
        ready: state.ready,
        fatal: state.fatal,
        fps: state.fps,
        frames: state.frames,
        quality,
        width: canvas.width,
        height: canvas.height,
        adapter: state.adapter,
        errors: errors.slice(),
        hists,
        clouds: { ...cloudsPass.stats },
      };
    },
    setSize(w: number, h: number) {
      overrideSize = true;
      resizeW = w;
      resizeH = h;
      canvas.style.width = `${w}px`;
      canvas.style.height = `${h}px`;
      renderer.resize(w, h, 1);
      latest.clear();
    },
    clearHists() {
      latest.clear();
    },
    setScene(opts: CloudsSceneOptions) {
      let ringChanged = false;
      if (opts.preset && opts.preset !== state.presetId) {
        state.presetId = opts.preset;
        state.spec = structuredClone(skyPresetById(opts.preset).spec);
        ringChanged = true;
      }
      if (opts.quality && opts.quality !== quality) {
        quality = opts.quality;
        renderer.setQuality(quality);
        latest.clear();
      }
      if (opts.timeFrac !== undefined) state.timeFrac = opts.timeFrac;
      if (opts.heightM !== undefined) state.heightM = opts.heightM;
      if (opts.yaw !== undefined) state.yaw = opts.yaw;
      if (opts.pitch !== undefined) state.pitch = opts.pitch;
      if (opts.fovDeg !== undefined) state.fovDeg = opts.fovDeg;
      if (opts.coverage !== undefined) state.coverage = opts.coverage;
      if (opts.density !== undefined) state.density = opts.density;
      if (opts.baseM !== undefined) state.baseM = opts.baseM;
      if (opts.topM !== undefined) state.topM = opts.topM;
      if (opts.windSpeed !== undefined) state.windSpeed = opts.windSpeed;
      if (opts.windTimeS !== undefined) state.windTimeS = opts.windTimeS;
      if (opts.enabled !== undefined) state.enabled = opts.enabled;
      if (opts.reproject !== undefined) state.reproject = opts.reproject;
      if (opts.detail !== undefined) state.detail = opts.detail;
      if (opts.shadowOverlay !== undefined) state.shadowOverlay = opts.shadowOverlay;
      if (opts.groundShadows !== undefined) state.groundShadows = opts.groundShadows;
      if (opts.nearTrees !== undefined) state.nearTrees = opts.nearTrees;
      if (opts.movingWeather !== undefined) state.movingWeather = opts.movingWeather;
      if (opts.hud !== undefined) state.hud = opts.hud;
      if (ringChanged) {
        broadcastRing(state.spec);
        renderer.setRing(state.spec);
        uploadOverview(buildMatchedOverview(state.spec));
      }
      syncView(true);
      preloadVisibleTiles();
      applyPassSettings(true);
      syncUi();
    },
    stepFrames(count: number, dtS = 1 / 60) {
      for (let i = 0; i < count; i++) {
        if (state.movingWeather) {
          state.windTimeS += dtS;
          cloudsPass.windTimeOverrideS = state.windTimeS;
        }
        renderer.frame(performance.now());
        state.frames++;
      }
    },
  };
  (globalThis as unknown as { __wb: typeof handle }).__wb = handle;

  syncView(true);
  applyPassSettings(true);
  syncUi();

  let lastMs = performance.now();
  let fpsAcc = 0;
  let fpsFrames = 0;
  const loop = (now: number) => {
    const dtS = Math.min(0.1, Math.max(0, (now - lastMs) * 0.001));
    lastMs = now;
    if (state.ready) {
      if (state.movingWeather) {
        state.windTimeS += dtS;
        cloudsPass.windTimeOverrideS = state.windTimeS;
      }
      renderer.frame(now);
      state.frames++;
      fpsAcc += dtS;
      fpsFrames++;
      if (fpsAcc >= 0.5) {
        state.fps = fpsFrames / fpsAcc;
        fpsAcc = 0;
        fpsFrames = 0;
        const gClouds = latest.get(gpuPassMetric('clouds'));
        const rFrame = latest.get(frameMetric('render'));
        const cs = cloudsPass.stats;
        statsEl.textContent =
          `fps       ${state.fps.toFixed(1)}\n` +
          `res       ${canvas.width}×${canvas.height} (q ${cs.quarterWidth}×${cs.quarterHeight})\n` +
          `shadow    ${cs.shadowMapSize}×${cs.shadowMapSize}  weather #${cs.weatherUpdates}  atmo ${cs.usingHifiAtmosphere ? 'hifi' : 'm1'}\n` +
          `gpu.cloud ${gClouds ? `${gClouds.p50.toFixed(2)} / ${gClouds.p95.toFixed(2)} ms` : 'n/a'}\n` +
          `cpu.cloud ${cs.lastEncodeCpuMs.toFixed(3)} ms  frame ${rFrame ? `${rFrame.p50.toFixed(2)} ms` : 'n/a'}`;
      }
    }
    requestAnimationFrame(loop);
  };

  void renderer.start().then(() => {
    doResize();
    requestAnimationFrame(loop);
  });

  window.addEventListener('beforeunload', () => {
    renderer.destroy();
    for (const w of workers) w.terminate();
  });
}
