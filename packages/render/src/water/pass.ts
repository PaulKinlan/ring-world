// High-fidelity water render pass at PASS_ORDER.water = 280 (`?flags=render-water`,
// docs/tasks/render-water.md, docs/design/35-water.md).
// - `prepass(ctx, pass)` (`prepassKind = 'waterSurface'`) writes full-precision reversed-Z
//   clip depth (`in.pos.z`) into `waterDepth` (`r32float`, colour 0) and octahedral local
//   normal, base roughness, and water-kind flags into `waterSurface` (`rgba8unorm`, colour 1)
//   using a read-only reversed-Z depth test (`'greater'`). (#349)
// - `encode(ctx)` renders only resident wet tiles reusing `buildTerrainGridMesh(TILE_QUADS)`
//   (dry tiles produce zero GPU uploads or draws).
// - Hero tier: 5 Gerstner waves, two-phase flow-mapped ripples, `sceneCopy` refraction with
//   Beer-Lambert absorption, animated foam, `reflectionAt(...)` (SSR + sky-and-arch probe),
//   GGX star glint, emissive glow, and smooth far-distance fade back to terrain's water material.
// - Laptop tier: 2 Gerstner waves, single-phase flow ripples, tinted depth fade (no `sceneCopy`
//   refraction distortion tap), `sampleReflectionProbe(...)` (probe only), foam, glint, emissive.
// - Encodes a fullscreen underwater Beer-Lambert tint + fog overlay whenever the camera sits
//   below the local water surface. Zero per-frame heap allocations in steady state.
import { type WaterLook, waterLookFor } from '@arcward/content';
import {
  FRAME_UNIFORMS_WGSL,
  type FrameContext,
  floorMod,
  PASS_ORDER,
  type PrepassKind,
  QUALITY_LEVEL_OF,
  type Quality,
  RENDER_TARGETS,
  type RenderPass,
  type RenderPassFactory,
  type RingSpec,
  TILE_BASE_M,
  TILE_QUADS,
  type TileData,
  type TileKey,
  tileEdgeM,
} from '@arcward/core';
import { NEAR_M } from '../frame/camera.ts';
import type { HifiFrameContext } from '../frame/hifi-hooks.ts';
import { SCENE_COLOR_FORMAT, SCENE_DEPTH_FORMAT } from '../frame/targets.ts';
import { deltaAlong } from '../frame/view.ts';
import { REFLECTION_AT_WGSL } from '../reflections/pass.ts';
import { buildTerrainGridMesh, GRID_VERTEX_STRIDE_BYTES } from '../terrain/mesh.ts';
import { composeWgsl, DEPTH_RECONSTRUCT_WGSL, OCTAHEDRAL_WGSL } from '../wgsl/index.ts';
import { DEFAULT_FLOW_CYCLE_S, DEFAULT_FLOW_STRENGTH_M, packWaterLook } from './math.ts';
import { createFallbackSkyArchProbe } from './synthetic.ts';
import {
  GpuWaterTileCache,
  type PackWaterTileOptions,
  packWaterTileData,
  type ResidentWaterTile,
  waterCacheCapacity,
} from './tiles.ts';
import waterBodyWgsl from './water.wgsl?raw';

/** Tunable whitewater rapids & waterfall plunge-pool foam controls (#325). */
export interface RapidsTuning {
  readonly slopeThreshold: number;
  readonly speedThresholdMs: number;
  readonly foamGain: number;
  readonly foamBrightness: number;
}

export const DEFAULT_RAPIDS_TUNING: Readonly<RapidsTuning> = {
  slopeThreshold: 0.05,
  speedThresholdMs: 1.1,
  foamGain: 1.0,
  foamBrightness: 1.0,
};

/** Feature flag gating this pass behind `?flags=render-water`. */
export const flag = 'render-water';

/** Maximum instanced wet tiles rendered per frame. */
export const MAX_WATER_DRAW_TILES = 256;
const INSTANCE_FLOATS = 8; // 2 * vec4<f32> = 32 bytes
const INSTANCE_BYTES = INSTANCE_FLOATS * 4;
const WATER_PARAMS_FLOATS = 28; // 7 * vec4<f32> = 112 bytes
const WATER_PARAMS_BYTES = WATER_PARAMS_FLOATS * 4;
const UNDERWATER_PARAMS_BYTES = 48; // 3 * vec4<f32>

export const WATER_SHADER_WGSL = composeWgsl(
  FRAME_UNIFORMS_WGSL,
  OCTAHEDRAL_WGSL,
  REFLECTION_AT_WGSL,
  waterBodyWgsl,
);

const UNDERWATER_FOG_WGSL = composeWgsl(
  DEPTH_RECONSTRUCT_WGSL,
  /* wgsl */ `
struct UnderwaterParams {
  // xyz: absorptionPerM, w: submersionDepthM
  absorptionAndDepth: vec4<f32>,
  // xyz: deep underwater scatter tint (linear), w: nearM
  tintAndNear: vec4<f32>,
  // xyz: emissiveRGB, w: sunVis (0..1)
  emissiveAndSun: vec4<f32>,
};

@group(0) @binding(0) var<uniform> uw: UnderwaterParams;
@group(0) @binding(1) var depthTex: texture_depth_2d;

@vertex
fn vs(@builtin(vertex_index) i: u32) -> @builtin(position) vec4<f32> {
  let x = f32((i << 1u) & 2u) * 2.0 - 1.0;
  let y = f32(i & 2u) * 2.0 - 1.0;
  return vec4<f32>(x, y, 0.0, 1.0);
}

@fragment
fn fs(@builtin(position) pos: vec4<f32>) -> @location(0) vec4<f32> {
  let dims = vec2<i32>(textureDimensions(depthTex));
  let px = clamp(vec2<i32>(pos.xy), vec2<i32>(0), max(vec2<i32>(0), dims - vec2<i32>(1)));
  let rawD = textureLoad(depthTex, px, 0);
  let distM = select(120.0, min(120.0, uw.tintAndNear.w / max(rawD, 1e-6)), rawD > 0.0);
  let meanAbs = max(0.08, (uw.absorptionAndDepth.x + uw.absorptionAndDepth.y + uw.absorptionAndDepth.z) * 0.42);
  let depthAtten = exp(-uw.absorptionAndDepth.w * 0.09);
  let fog = 1.0 - exp(-distM * meanAbs);
  let lightGain = (0.18 + 0.82 * uw.emissiveAndSun.w) * depthAtten;
  let col = uw.tintAndNear.xyz * lightGain + uw.emissiveAndSun.xyz * 0.85;
  let alpha = clamp(0.18 + fog * 0.80, 0.0, 0.96);
  return vec4<f32>(col, alpha);
}
`,
);

export interface WaterFrameContext extends HifiFrameContext {
  /** Optional explicit octahedral sky-and-arch probe (overrides `ReflectionsPass.probeView`). */
  reflectionProbeView?: GPUTextureView;
  /** Optional explicit scene copy view override when running outside full `Renderer` hi-fi loop. */
  sceneCopyView?: GPUTextureView;
  /** Optional explicit SSR reflection view override (overrides `ReflectionsPass.reflectionView`). */
  reflectionView?: GPUTextureView;
  /** Optional explicit animation time (seconds); defaults to `ctx.timeS`. */
  waterTimeS?: number;
}

interface ReflectionsProvider extends RenderPass {
  readonly reflectionView?: GPUTextureView | null;
  readonly probeView?: GPUTextureView | null;
}

function findReflectionsPass(
  passes: readonly RenderPass[] | undefined,
): ReflectionsProvider | null {
  if (!passes) return null;
  for (let i = 0; i < passes.length; i++) {
    const p = passes[i];
    if (p && p.name === 'reflections') return p as ReflectionsProvider;
  }
  return null;
}

interface WaterBindGroupSlot {
  group: GPUBindGroup | null;
  uniforms: GPUBuffer | null;
  bed: GPUTextureView | null;
  meta: GPUTextureView | null;
  sceneCopy: GPUTextureView | null;
  reflection: GPUTextureView | null;
  probe: GPUTextureView | null;
}

function emptyBindGroupSlot(): WaterBindGroupSlot {
  return {
    group: null,
    uniforms: null,
    bed: null,
    meta: null,
    sceneCopy: null,
    reflection: null,
    probe: null,
  };
}

export interface WaterPassOptions {
  /** Initial look preset (defaults to shipped `@arcward/content` `'default'`). */
  look?: WaterLook;
  initialQuality?: Quality;
  /** Multiplier on `look.waveScale` for weather / stormy-sea tuning (default 1). */
  windWaveGain?: number;
  /** Distance (m) where high-fidelity water begins fading back to terrain's water material. */
  farFadeStartM?: number;
  /** Distance (m) where high-fidelity water finishes fading out. */
  farFadeEndM?: number;
  /** Two-phase flow cycle period in seconds (default 6 s). */
  flowCycleS?: number;
  /** Two-phase flow UV excursion amplitude in metres (default 1.6 m). */
  flowStrengthM?: number;
  /** Maximum cached wet tiles (defaults to 96 laptop / 192 hero). */
  cacheCapacity?: number;
}

export interface WaterPassStats {
  residentTiles: number;
  drawnTiles: number;
  capacity: number;
  underwaterDepthM: number;
  lookKey: string;
}

export class WaterPass implements RenderPass {
  readonly name = 'water';
  readonly order = PASS_ORDER.water;
  readonly prepassKind: PrepassKind = 'waterSurface';

  #look: WaterLook;
  #quality: Quality;
  #windWaveGain: number;
  #farFadeStartM: number;
  #farFadeEndM: number;
  #flowCycleS: number;
  #flowStrengthM: number;
  #rapidsSlopeThreshold = DEFAULT_RAPIDS_TUNING.slopeThreshold;
  #rapidsSpeedThresholdMs = DEFAULT_RAPIDS_TUNING.speedThresholdMs;
  #rapidsFoamGain = DEFAULT_RAPIDS_TUNING.foamGain;
  #rapidsFoamBrightness = DEFAULT_RAPIDS_TUNING.foamBrightness;
  readonly #capacityOverride: number | undefined;

  #device: GPUDevice | null = null;
  #ring: RingSpec | null = null;
  #cache: GpuWaterTileCache | null = null;
  #vertexBuffer: GPUBuffer | null = null;
  #indexBuffer: GPUBuffer | null = null;
  #indexCount = 0;
  #instanceBuffer: GPUBuffer | null = null;
  #paramsBuffer: GPUBuffer | null = null;
  #underwaterBuffer: GPUBuffer | null = null;
  #sampler: GPUSampler | null = null;
  #dummyBlack: GPUTexture | null = null;
  #dummyBlackView: GPUTextureView | null = null;
  #fallbackProbe: GPUTexture | null = null;
  #fallbackProbeView: GPUTextureView | null = null;
  #explicitProbeView: GPUTextureView | null = null;
  #explicitUnderwaterDepthM: number | null = null;
  #explicitTimeS: number | null = null;
  #layout: GPUBindGroupLayout | null = null;
  #pipeline: GPURenderPipeline | null = null;
  #prepassPipeline: GPURenderPipeline | null = null;
  #underwaterLayout: GPUBindGroupLayout | null = null;
  #underwaterPipeline: GPURenderPipeline | null = null;

  #bindGroup: GPUBindGroup | null = null;
  // Two-slot bind-group cache eliminates per-frame createBindGroup churn when
  // ReflectionsPass ping-pongs its temporal SSR history view every frame.
  readonly #bgSlots: readonly [WaterBindGroupSlot, WaterBindGroupSlot] = [
    emptyBindGroupSlot(),
    emptyBindGroupSlot(),
  ];
  #bgNextSlot: 0 | 1 = 0;
  #uwBindGroup: GPUBindGroup | null = null;
  #boundUwDepth: GPUTextureView | null = null;

  readonly #instanceData = new Float32Array(MAX_WATER_DRAW_TILES * INSTANCE_FLOATS);
  readonly #paramsData = new Float32Array(WATER_PARAMS_FLOATS);
  readonly #uwData = new Float32Array(12);
  readonly #colorAttachment: GPURenderPassColorAttachment = {
    view: undefined as unknown as GPUTextureView,
    loadOp: 'load',
    storeOp: 'store',
  };
  readonly #depthAttachment: GPURenderPassDepthStencilAttachment = {
    view: undefined as unknown as GPUTextureView,
    depthReadOnly: true,
  };
  readonly #passDesc: GPURenderPassDescriptor = {
    label: 'water',
    colorAttachments: [this.#colorAttachment],
    depthStencilAttachment: this.#depthAttachment,
  };
  readonly #uwColorAttachment: GPURenderPassColorAttachment = {
    view: undefined as unknown as GPUTextureView,
    loadOp: 'load',
    storeOp: 'store',
  };
  readonly #uwPassDesc: GPURenderPassDescriptor = {
    label: 'water.underwater',
    colorAttachments: [this.#uwColorAttachment],
  };

  #preparedFrameSeq = -1;
  #preparedDrawCount = 0;
  #lastDrawn = 0;
  #lastUnderwaterDepthM = 0;
  #initGen = 0;

  constructor(opts: WaterPassOptions = {}) {
    this.#look = opts.look ?? waterLookFor('default');
    this.#quality = opts.initialQuality ?? 'low';
    this.#windWaveGain =
      opts.windWaveGain !== undefined && Number.isFinite(opts.windWaveGain)
        ? Math.max(0, opts.windWaveGain)
        : 1;
    this.#farFadeStartM =
      opts.farFadeStartM !== undefined && Number.isFinite(opts.farFadeStartM)
        ? Math.max(10, opts.farFadeStartM)
        : 3200;
    this.#farFadeEndM =
      opts.farFadeEndM !== undefined && Number.isFinite(opts.farFadeEndM)
        ? Math.max(this.#farFadeStartM + 10, opts.farFadeEndM)
        : Math.max(this.#farFadeStartM + 10, 4800);
    this.#flowCycleS =
      opts.flowCycleS !== undefined && Number.isFinite(opts.flowCycleS)
        ? Math.max(1e-3, opts.flowCycleS)
        : DEFAULT_FLOW_CYCLE_S;
    this.#flowStrengthM =
      opts.flowStrengthM !== undefined && Number.isFinite(opts.flowStrengthM)
        ? Math.max(0, opts.flowStrengthM)
        : DEFAULT_FLOW_STRENGTH_M;
    this.#capacityOverride =
      opts.cacheCapacity !== undefined && Number.isFinite(opts.cacheCapacity)
        ? Math.max(1, Math.floor(opts.cacheCapacity))
        : undefined;
  }

  get stats(): WaterPassStats {
    return {
      residentTiles: this.#cache?.size ?? 0,
      drawnTiles: this.#lastDrawn,
      capacity: this.#cache?.capacity ?? 0,
      underwaterDepthM: this.#lastUnderwaterDepthM,
      lookKey: this.#look.key,
    };
  }

  setLook(look: WaterLook): void {
    this.#look = look;
  }

  setWindWaveGain(gain: number): void {
    if (Number.isFinite(gain)) this.#windWaveGain = Math.max(0, gain);
  }

  setFarFade(startM: number, endM: number): void {
    if (Number.isFinite(startM)) this.#farFadeStartM = Math.max(10, startM);
    if (Number.isFinite(endM)) {
      this.#farFadeEndM = Math.max(this.#farFadeStartM + 10, endM);
    } else if (this.#farFadeEndM < this.#farFadeStartM + 10) {
      this.#farFadeEndM = this.#farFadeStartM + 10;
    }
  }

  /** Attaches a live octahedral sky-and-arch probe (or `null` to use the built-in fallback probe). */
  setReflectionProbe(view: GPUTextureView | null): void {
    this.#explicitProbeView = view;
  }

  /** Overrides automatic camera-submersion detection (useful for tests/workbench inspection). */
  setUnderwaterDepth(depthM: number | null): void {
    this.#explicitUnderwaterDepthM =
      depthM !== null && Number.isFinite(depthM) ? Math.max(0, depthM) : null;
  }

  /** Sets an explicit animation clock in seconds (or `null` to read `ctx.timeS`). */
  setAnimationTime(timeS: number | null): void {
    this.#explicitTimeS = timeS !== null && Number.isFinite(timeS) ? timeS : null;
  }

  /** Adjusts rapids & plunge-pool foam thresholds/intensity with zero per-frame allocation (#325). */
  setRapidsTuning(patch: Partial<RapidsTuning>): void {
    if (patch.slopeThreshold !== undefined && Number.isFinite(patch.slopeThreshold)) {
      this.#rapidsSlopeThreshold = Math.max(0, patch.slopeThreshold);
    }
    if (patch.speedThresholdMs !== undefined && Number.isFinite(patch.speedThresholdMs)) {
      this.#rapidsSpeedThresholdMs = Math.max(0, patch.speedThresholdMs);
    }
    if (patch.foamGain !== undefined && Number.isFinite(patch.foamGain)) {
      this.#rapidsFoamGain = Math.max(0, patch.foamGain);
    }
    if (patch.foamBrightness !== undefined && Number.isFinite(patch.foamBrightness)) {
      this.#rapidsFoamBrightness = Math.max(0, patch.foamBrightness);
    }
  }

  /** Uploads a terrain tile's water arrays if wet. Returns `false` when dry or before `init()`. */
  upsertTile(tile: TileData, opts?: PackWaterTileOptions): boolean {
    if (!this.#cache) return false;
    const packed = packWaterTileData(tile, opts);
    if (!packed) {
      this.#cache.remove(tile.key);
      return false;
    }
    this.#cache.upsert(packed);
    return true;
  }

  removeTile(key: TileKey): boolean {
    return this.#cache?.remove(key) ?? false;
  }

  clearTiles(): void {
    this.#cache?.clear();
    this.#preparedDrawCount = 0;
    this.#lastDrawn = 0;
  }

  async init(device: GPUDevice, ring: RingSpec): Promise<void> {
    this.destroy();
    const gen = ++this.#initGen;

    const layout = device.createBindGroupLayout({
      label: 'water',
      entries: [
        {
          binding: 0,
          visibility: GPUShaderStage.VERTEX | GPUShaderStage.FRAGMENT,
          buffer: { type: 'uniform' },
        },
        {
          binding: 1,
          visibility: GPUShaderStage.VERTEX | GPUShaderStage.FRAGMENT,
          buffer: { type: 'uniform' },
        },
        {
          binding: 2,
          visibility: GPUShaderStage.VERTEX,
          buffer: { type: 'read-only-storage' },
        },
        {
          binding: 3,
          visibility: GPUShaderStage.VERTEX,
          texture: { sampleType: 'unfilterable-float', viewDimension: '2d-array' },
        },
        {
          binding: 4,
          visibility: GPUShaderStage.VERTEX | GPUShaderStage.FRAGMENT,
          texture: { sampleType: 'float', viewDimension: '2d-array' },
        },
        { binding: 5, visibility: GPUShaderStage.FRAGMENT, texture: { sampleType: 'float' } },
        { binding: 6, visibility: GPUShaderStage.FRAGMENT, texture: { sampleType: 'float' } },
        { binding: 7, visibility: GPUShaderStage.FRAGMENT, texture: { sampleType: 'float' } },
        { binding: 8, visibility: GPUShaderStage.FRAGMENT, sampler: { type: 'filtering' } },
      ],
    });
    const underwaterLayout = device.createBindGroupLayout({
      label: 'water.underwater',
      entries: [
        { binding: 0, visibility: GPUShaderStage.FRAGMENT, buffer: { type: 'uniform' } },
        { binding: 1, visibility: GPUShaderStage.FRAGMENT, texture: { sampleType: 'depth' } },
      ],
    });

    const waterMod = device.createShaderModule({ label: 'water', code: WATER_SHADER_WGSL });
    const uwMod = device.createShaderModule({
      label: 'water.underwater',
      code: UNDERWATER_FOG_WGSL,
    });
    const pipelineLayout = device.createPipelineLayout({ bindGroupLayouts: [layout] });
    const vertexState: GPUVertexState = {
      module: waterMod,
      entryPoint: 'vs',
      buffers: [
        {
          arrayStride: GRID_VERTEX_STRIDE_BYTES,
          attributes: [{ shaderLocation: 0, offset: 0, format: 'float32x4' }],
        },
      ],
    };
    const primitive: GPUPrimitiveState = {
      topology: 'triangle-list',
      cullMode: 'none', // Visible from slightly underneath before submersion clips across the surface.
      frontFace: 'cw',
    };

    const [pipeline, prepassPipeline, underwaterPipeline] = await Promise.all([
      device.createRenderPipelineAsync({
        label: 'water.lit',
        layout: pipelineLayout,
        vertex: vertexState,
        fragment: {
          module: waterMod,
          entryPoint: 'fs',
          targets: [
            {
              format: SCENE_COLOR_FORMAT,
              blend: {
                color: {
                  srcFactor: 'src-alpha',
                  dstFactor: 'one-minus-src-alpha',
                  operation: 'add',
                },
                alpha: { srcFactor: 'one', dstFactor: 'one-minus-src-alpha', operation: 'add' },
              },
            },
          ],
        },
        primitive,
        depthStencil: {
          format: SCENE_DEPTH_FORMAT,
          depthWriteEnabled: false,
          depthCompare: 'greater',
        },
      }),
      device.createRenderPipelineAsync({
        label: 'water.prepass',
        layout: pipelineLayout,
        vertex: vertexState,
        fragment: {
          module: waterMod,
          entryPoint: 'fsPrepass',
          targets: [
            { format: RENDER_TARGETS.waterDepth.format },
            { format: RENDER_TARGETS.waterSurface.format },
          ],
        },
        primitive,
        depthStencil: {
          format: SCENE_DEPTH_FORMAT,
          depthWriteEnabled: false,
          depthCompare: 'greater',
        },
      }),
      device.createRenderPipelineAsync({
        label: 'water.underwater',
        layout: device.createPipelineLayout({ bindGroupLayouts: [underwaterLayout] }),
        vertex: { module: uwMod, entryPoint: 'vs' },
        fragment: {
          module: uwMod,
          entryPoint: 'fs',
          targets: [
            {
              format: SCENE_COLOR_FORMAT,
              blend: {
                color: {
                  srcFactor: 'src-alpha',
                  dstFactor: 'one-minus-src-alpha',
                  operation: 'add',
                },
                alpha: { srcFactor: 'one', dstFactor: 'one-minus-src-alpha', operation: 'add' },
              },
            },
          ],
        },
        primitive: { topology: 'triangle-list' },
      }),
    ]);
    if (gen !== this.#initGen) return;

    try {
      this.#device = device;
      this.#ring = ring;
      this.#layout = layout;
      this.#underwaterLayout = underwaterLayout;
      const maxLayers = device.limits?.maxTextureArrayLayers ?? 256;
      const cap =
        this.#capacityOverride !== undefined
          ? Math.max(
              1,
              Math.min(
                this.#capacityOverride,
                Number.isFinite(maxLayers)
                  ? Math.max(1, Math.floor(maxLayers))
                  : this.#capacityOverride,
              ),
            )
          : waterCacheCapacity(this.#quality, maxLayers);
      this.#cache = new GpuWaterTileCache(device, cap);

      // Reuse terrain's shared 65x65 indexed grid mesh so tile spacing and borders stay identical.
      const mesh = buildTerrainGridMesh(TILE_QUADS);
      this.#indexCount = mesh.indexCount;
      this.#vertexBuffer = device.createBuffer({
        label: 'water.gridVertices',
        size: mesh.vertices.byteLength,
        usage: GPUBufferUsage.VERTEX | GPUBufferUsage.COPY_DST,
      });
      device.queue.writeBuffer(this.#vertexBuffer, 0, mesh.vertices);
      const idxBytes = Math.ceil(mesh.indices.byteLength / 4) * 4;
      this.#indexBuffer = device.createBuffer({
        label: 'water.gridIndices',
        size: idxBytes,
        usage: GPUBufferUsage.INDEX | GPUBufferUsage.COPY_DST,
      });
      device.queue.writeBuffer(this.#indexBuffer, 0, mesh.indices);

      this.#instanceBuffer = device.createBuffer({
        label: 'water.instances',
        size: MAX_WATER_DRAW_TILES * INSTANCE_BYTES,
        usage: GPUBufferUsage.STORAGE | GPUBufferUsage.COPY_DST,
      });
      this.#paramsBuffer = device.createBuffer({
        label: 'water.params',
        size: WATER_PARAMS_BYTES,
        usage: GPUBufferUsage.UNIFORM | GPUBufferUsage.COPY_DST,
      });
      this.#underwaterBuffer = device.createBuffer({
        label: 'water.underwaterParams',
        size: UNDERWATER_PARAMS_BYTES,
        usage: GPUBufferUsage.UNIFORM | GPUBufferUsage.COPY_DST,
      });
      this.#sampler = device.createSampler({
        label: 'water.linear',
        addressModeU: 'clamp-to-edge',
        addressModeV: 'clamp-to-edge',
        magFilter: 'linear',
        minFilter: 'linear',
        mipmapFilter: 'linear',
      });
      this.#dummyBlack = device.createTexture({
        label: 'water.dummyBlack',
        size: { width: 1, height: 1 },
        format: 'rgba8unorm',
        usage: GPUTextureUsage.TEXTURE_BINDING | GPUTextureUsage.COPY_DST,
      });
      device.queue.writeTexture(
        { texture: this.#dummyBlack },
        new Uint8Array([0, 0, 0, 0]),
        { bytesPerRow: 4 },
        { width: 1, height: 1 },
      );
      this.#dummyBlackView = this.#dummyBlack.createView();
      const probe = createFallbackSkyArchProbe(device, false);
      this.#fallbackProbe = probe.texture;
      this.#fallbackProbeView = probe.view;
      this.#pipeline = pipeline;
      this.#prepassPipeline = prepassPipeline;
      this.#underwaterPipeline = underwaterPipeline;
    } catch (err) {
      this.destroy();
      throw err;
    }
  }

  setRing(ring: RingSpec): void {
    if (this.#ring !== ring) {
      this.#ring = ring;
      this.clearTiles();
    }
  }

  prepass(baseCtx: FrameContext, pass: GPURenderPassEncoder): void {
    const ctx = baseCtx as WaterFrameContext;
    const device = this.#device;
    const prepassPipeline = this.#prepassPipeline;
    if (!device || !prepassPipeline || !this.#vertexBuffer || !this.#indexBuffer) return;
    const drawCount = this.#prepareFrame(device, ctx);
    this.#preparedFrameSeq = ctx.frameSeq !== undefined ? ctx.frameSeq : -2;
    this.#preparedDrawCount = drawCount;
    if (drawCount === 0 || !this.#bindGroup) return;
    pass.setPipeline(prepassPipeline);
    pass.setBindGroup(0, this.#bindGroup);
    pass.setVertexBuffer(0, this.#vertexBuffer);
    pass.setIndexBuffer(this.#indexBuffer, 'uint16');
    pass.drawIndexed(this.#indexCount, drawCount, 0, 0, 0);
  }

  encode(baseCtx: FrameContext): void {
    const ctx = baseCtx as WaterFrameContext;
    const device = this.#device;
    const pipeline = this.#pipeline;
    if (!device || !pipeline || !this.#vertexBuffer || !this.#indexBuffer) return;

    const seq = ctx.frameSeq;
    const reused =
      (seq !== undefined && this.#preparedFrameSeq === seq) ||
      (seq === undefined && this.#preparedFrameSeq === -2);
    this.#preparedFrameSeq = -1;

    const drawCount = reused ? this.#preparedDrawCount : this.#prepareFrame(device, ctx);
    // Refresh live sceneCopy / ReflectionsPass views after prepass (order 150 -> 270/275 -> 280).
    if (reused && drawCount > 0 && this.#cache) {
      this.#refreshBindings(device, ctx, this.#cache, true);
    }
    this.#lastDrawn = drawCount;
    if (drawCount > 0 && this.#bindGroup) {
      this.#colorAttachment.view = ctx.colorView;
      this.#depthAttachment.view = ctx.depthView;
      const pass = ctx.encoder.beginRenderPass(this.#passDesc);
      pass.setPipeline(pipeline);
      pass.setBindGroup(0, this.#bindGroup);
      pass.setVertexBuffer(0, this.#vertexBuffer);
      pass.setIndexBuffer(this.#indexBuffer, 'uint16');
      pass.drawIndexed(this.#indexCount, drawCount, 0, 0, 0);
      pass.end();
    }

    // Underwater fog + tint overlay when camera is submerged below resident water surface.
    const rawSubDepth =
      this.#explicitUnderwaterDepthM !== null
        ? this.#explicitUnderwaterDepthM
        : (this.#cache?.sampleSubmersionDepth(
            ctx.view.ts0,
            ctx.view.s,
            ctx.view.u,
            ctx.view.h,
            ctx.ring.circumferenceM,
          ) ?? 0);
    const subDepth = Number.isFinite(rawSubDepth) ? Math.max(0, rawSubDepth) : 0;
    this.#lastUnderwaterDepthM = subDepth;
    if (subDepth > 0 && this.#underwaterPipeline && this.#underwaterBuffer) {
      this.#ensureUnderwaterBindGroup(device, ctx.depthView);
      if (this.#uwBindGroup) {
        const uw = this.#uwData;
        uw[0] = Number.isFinite(this.#look.absorptionPerM[0])
          ? Math.max(0, this.#look.absorptionPerM[0])
          : 0;
        uw[1] = Number.isFinite(this.#look.absorptionPerM[1])
          ? Math.max(0, this.#look.absorptionPerM[1])
          : 0;
        uw[2] = Number.isFinite(this.#look.absorptionPerM[2])
          ? Math.max(0, this.#look.absorptionPerM[2])
          : 0;
        uw[3] = subDepth;
        uw[4] = Number.isFinite(this.#look.scatterRGB[0])
          ? Math.max(0, this.#look.scatterRGB[0]) * 2.4
          : 0;
        uw[5] = Number.isFinite(this.#look.scatterRGB[1])
          ? Math.max(0, this.#look.scatterRGB[1]) * 2.4
          : 0;
        uw[6] = Number.isFinite(this.#look.scatterRGB[2])
          ? Math.max(0, this.#look.scatterRGB[2]) * 2.4
          : 0;
        uw[7] = NEAR_M;
        uw[8] = Number.isFinite(this.#look.emissiveRGB[0])
          ? Math.max(0, this.#look.emissiveRGB[0])
          : 0;
        uw[9] = Number.isFinite(this.#look.emissiveRGB[1])
          ? Math.max(0, this.#look.emissiveRGB[1])
          : 0;
        uw[10] = Number.isFinite(this.#look.emissiveRGB[2])
          ? Math.max(0, this.#look.emissiveRGB[2])
          : 0;
        uw[11] = 1.0;
        device.queue.writeBuffer(this.#underwaterBuffer, 0, uw);
        this.#uwColorAttachment.view = ctx.colorView;
        const uwPass = ctx.encoder.beginRenderPass(this.#uwPassDesc);
        uwPass.setPipeline(this.#underwaterPipeline);
        uwPass.setBindGroup(0, this.#uwBindGroup);
        uwPass.draw(3);
        uwPass.end();
      }
    }
  }

  #refreshBindings(
    device: GPUDevice,
    ctx: WaterFrameContext,
    cache: GpuWaterTileCache,
    syncHasSceneCopy: boolean,
  ): boolean {
    const reflPass = findReflectionsPass(ctx.passes);
    const realSceneCopy = ctx.sceneCopyView ?? ctx.targets?.views.sceneCopy;
    const realReflection =
      ctx.reflectionView ?? reflPass?.reflectionView ?? ctx.targets?.views.reflection;
    const probeView =
      ctx.reflectionProbeView ??
      this.#explicitProbeView ??
      reflPass?.probeView ??
      this.#fallbackProbeView;
    const sceneCopyView = realSceneCopy ?? this.#dummyBlackView;
    const reflView = realReflection ?? this.#dummyBlackView;
    if (!sceneCopyView || !reflView || !probeView) return false;

    this.#ensureBindGroup(device, ctx.frameUniforms, cache, sceneCopyView, reflView, probeView);

    if (syncHasSceneCopy && this.#paramsBuffer) {
      const nextHasSceneCopy = realSceneCopy ? 1 : 0;
      if (this.#paramsData[19] !== nextHasSceneCopy) {
        this.#paramsData[19] = nextHasSceneCopy;
        device.queue.writeBuffer(this.#paramsBuffer, 0, this.#paramsData);
      }
    }
    return true;
  }

  #prepareFrame(device: GPUDevice, ctx: WaterFrameContext): number {
    const cache = this.#cache;
    const instanceBuf = this.#instanceBuffer;
    const paramsBuf = this.#paramsBuffer;
    if (!cache || !instanceBuf || !paramsBuf) return 0;

    this.#quality = ctx.quality;
    const resident = cache.resident;
    const drawCount = Math.min(resident.length, MAX_WATER_DRAW_TILES);
    if (drawCount === 0) return 0;

    const C = ctx.ring.circumferenceM;
    if (
      !Number.isFinite(C) ||
      !(C > 0) ||
      !Number.isFinite(ctx.origin.absS) ||
      !Number.isFinite(ctx.origin.u)
    ) {
      return 0;
    }

    if (!this.#refreshBindings(device, ctx, cache, false)) return 0;
    const realSceneCopy = ctx.sceneCopyView ?? ctx.targets?.views.sceneCopy;

    const level = QUALITY_LEVEL_OF[ctx.quality];
    const rawTimeS = this.#explicitTimeS ?? ctx.waterTimeS ?? ctx.timeS;
    const safeTimeS = Number.isFinite(rawTimeS) ? rawTimeS : 0;
    const p = this.#paramsData;
    packWaterLook(this.#look, p, 0);
    p[11] = this.#windWaveGain;
    p[15] = safeTimeS;
    p[16] = this.#farFadeStartM;
    p[17] = this.#farFadeEndM;
    p[18] = level === 'hero' ? 1 : 0;
    p[19] = realSceneCopy ? 1 : 0;
    p[20] = this.#flowCycleS;
    p[21] = this.#flowStrengthM;
    p[22] = NEAR_M;
    p[23] = 0;
    p[24] = this.#rapidsSlopeThreshold;
    p[25] = this.#rapidsSpeedThresholdMs;
    p[26] = this.#rapidsFoamGain;
    p[27] = this.#rapidsFoamBrightness;
    device.queue.writeBuffer(paramsBuf, 0, p);

    const origX = floorMod(ctx.origin.absS, C);
    const origTs0 = Math.floor(origX / TILE_BASE_M);
    const origS = origX - origTs0 * TILE_BASE_M;
    const origU = ctx.origin.u;
    const out = this.#instanceData;
    for (let i = 0; i < drawCount; i++) {
      const slot = resident[i] as ResidentWaterTile;
      const k = slot.key;
      const edgeM = tileEdgeM(k.level);
      const scale0 = 1 << k.level;
      const tileTs0 = k.ts * scale0;
      const centerTs0 = k.level === 0 ? tileTs0 : tileTs0 + (scale0 >> 1);
      const centerS = k.level === 0 ? TILE_BASE_M * 0.5 : 0;
      const dsCenter = deltaAlong(origTs0, origS, centerTs0, centerS, C);
      const o = i * INSTANCE_FLOATS;
      out[o] = dsCenter - edgeM * 0.5;
      out[o + 1] = k.tu * edgeM - origU;
      out[o + 2] = edgeM;
      out[o + 3] = slot.layer;
      out[o + 4] = floorMod(tileTs0, 64) * TILE_BASE_M;
      out[o + 5] = floorMod(k.tu * scale0, 64) * TILE_BASE_M;
      out[o + 6] = slot.dominantKind;
      out[o + 7] = 0;
    }
    device.queue.writeBuffer(
      instanceBuf,
      0,
      out.buffer,
      out.byteOffset,
      drawCount * INSTANCE_BYTES,
    );
    return drawCount;
  }

  #ensureBindGroup(
    device: GPUDevice,
    uniforms: GPUBuffer,
    cache: GpuWaterTileCache,
    sceneCopy: GPUTextureView,
    reflection: GPUTextureView,
    probe: GPUTextureView,
  ): void {
    const bed = cache.surfaceBedView;
    const meta = cache.metaView;
    for (let i = 0; i < 2; i++) {
      const slot = this.#bgSlots[i];
      if (
        slot?.group &&
        slot.uniforms === uniforms &&
        slot.bed === bed &&
        slot.meta === meta &&
        slot.sceneCopy === sceneCopy &&
        slot.reflection === reflection &&
        slot.probe === probe
      ) {
        this.#bgNextSlot = i === 0 ? 1 : 0;
        this.#bindGroup = slot.group;
        return;
      }
    }
    if (!this.#layout || !this.#paramsBuffer || !this.#instanceBuffer || !this.#sampler) return;
    const group = device.createBindGroup({
      label: 'water',
      layout: this.#layout,
      entries: [
        { binding: 0, resource: { buffer: uniforms } },
        { binding: 1, resource: { buffer: this.#paramsBuffer } },
        { binding: 2, resource: { buffer: this.#instanceBuffer } },
        { binding: 3, resource: bed },
        { binding: 4, resource: meta },
        { binding: 5, resource: sceneCopy },
        { binding: 6, resource: reflection },
        { binding: 7, resource: probe },
        { binding: 8, resource: this.#sampler },
      ],
    });
    const dst = this.#bgSlots[this.#bgNextSlot];
    this.#bgNextSlot = this.#bgNextSlot === 0 ? 1 : 0;
    dst.group = group;
    dst.uniforms = uniforms;
    dst.bed = bed;
    dst.meta = meta;
    dst.sceneCopy = sceneCopy;
    dst.reflection = reflection;
    dst.probe = probe;
    this.#bindGroup = group;
  }

  #ensureUnderwaterBindGroup(device: GPUDevice, depthView: GPUTextureView): void {
    if (this.#uwBindGroup && this.#boundUwDepth === depthView) return;
    if (!this.#underwaterLayout || !this.#underwaterBuffer) return;
    this.#uwBindGroup = device.createBindGroup({
      label: 'water.underwater',
      layout: this.#underwaterLayout,
      entries: [
        { binding: 0, resource: { buffer: this.#underwaterBuffer } },
        { binding: 1, resource: depthView },
      ],
    });
    this.#boundUwDepth = depthView;
  }

  destroy(): void {
    this.#initGen++;
    this.#cache?.destroy();
    this.#cache = null;
    this.#vertexBuffer?.destroy();
    this.#vertexBuffer = null;
    this.#indexBuffer?.destroy();
    this.#indexBuffer = null;
    this.#indexCount = 0;
    this.#instanceBuffer?.destroy();
    this.#instanceBuffer = null;
    this.#paramsBuffer?.destroy();
    this.#paramsBuffer = null;
    this.#underwaterBuffer?.destroy();
    this.#underwaterBuffer = null;
    this.#sampler = null;
    this.#layout = null;
    this.#underwaterLayout = null;
    this.#dummyBlack?.destroy();
    this.#dummyBlack = null;
    this.#dummyBlackView = null;
    this.#fallbackProbe?.destroy();
    this.#fallbackProbe = null;
    this.#fallbackProbeView = null;
    this.#bindGroup = null;
    for (let i = 0; i < 2; i++) {
      const slot = this.#bgSlots[i];
      if (!slot) continue;
      slot.group = null;
      slot.uniforms = null;
      slot.bed = null;
      slot.meta = null;
      slot.sceneCopy = null;
      slot.reflection = null;
      slot.probe = null;
    }
    this.#bgNextSlot = 0;
    this.#uwBindGroup = null;
    this.#boundUwDepth = null;
    this.#preparedFrameSeq = -1;
    this.#preparedDrawCount = 0;
    this.#lastDrawn = 0;
    this.#lastUnderwaterDepthM = 0;
    this.#pipeline = null;
    this.#prepassPipeline = null;
    this.#underwaterPipeline = null;
    this.#ring = null;
    this.#device = null;
  }
}

export function createWaterPass(opts?: WaterPassOptions): WaterPass {
  return new WaterPass(opts);
}

const factory: RenderPassFactory = () => new WaterPass();
export default factory;
