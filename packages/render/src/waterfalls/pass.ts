// High-fidelity waterfalls, rapids boost, and rim cascades pass (#325).
// Runs at order 305 (strictly after SkyPass 260, WaterPass 280, and AtmospherePass 300;
// before CloudsPass 310) behind `?flags=render-waterfalls`.
//
// Why order 305: `AtmospherePass` (300) shades only pixels with opaque `depthTex > 0`, whereas
// kilometres-tall rim cascades stand against the rim wall (SkyPass depth = 0) up to 200+ km
// away. Drawing waterfalls + mist after 300 in one shared `GPURenderPassEncoder` (`depthReadOnly:
// true`) applies hardware depth occlusion against foreground terrain while analytically evaluating
// `SKY_ATMOS_WGSL` aerial perspective per waterfall & mist pixel so near chutes and 200 km rim
// cascades join terrain, water, and sky seamlessly. Zero per-frame heap allocations in `encode()`.
import { type WaterLook, waterLookFor } from '@arcward/content';
import {
  FRAME_UNIFORMS_WGSL,
  type FrameContext,
  floorMod,
  QUALITY_LEVEL_OF,
  type RenderPass,
  type RenderPassFactory,
  type RingPos,
  type RingSpec,
  TILE_BASE_M,
} from '@arcward/core';
import { createLightSample } from '@arcward/light';
import { frameAtmosSunCosFloor, frameAtmosWarmth } from '../atmosphere/lut.ts';
import { NEAR_M } from '../frame/camera.ts';
import { applySharedColorViewport, type HifiFrameContext } from '../frame/hifi-hooks.ts';
import { SCENE_COLOR_FORMAT, SCENE_DEPTH_FORMAT } from '../frame/targets.ts';
import { SKY_ATMOS_WGSL, skyVerticalTau } from '../sky/atmosphere.ts';
import { CYLINDER_LIGHT_SOURCES_FLAG } from '../sky/cylinder-sources.ts';
import { AIR_THICKNESS_1G_M } from '../sky/geometry.ts';
import { frameLightAtInto, SKY_LIGHT_WGSL } from '../sky/light-compat.ts';
import { isCappedCylinder, isOneillWindowStrip, windowBandPairCount } from '../sky/oneill.ts';
import { CYLINDER_MATH_WGSL, composeWgsl } from '../wgsl/index.ts';
import { cullWaterfallsInto, MAX_HERO_MIST_VOLUMES, type VisibleWaterfall } from './cull.ts';
import {
  createRapidsBoostAt,
  type NetworkFeatureConvertOptions,
  networkFeaturesToWaterfalls,
  type RapidsTuning,
  WATERFALL_FEATURE_KIND,
  WATERFALL_RAPIDS_TUNING,
  type WaterfallFeature,
  type WaterPassRapidsTarget,
} from './features.ts';
import {
  buildUnitBoxMesh,
  fillMistBillboardsInto,
  fillMistVolumesInto,
  MAX_MIST_BILLBOARDS,
  MIST_BILLBOARD_INSTANCE_BYTES,
  MIST_BILLBOARD_INSTANCE_FLOATS,
  MIST_VOLUME_INSTANCE_BYTES,
  MIST_VOLUME_INSTANCE_FLOATS,
} from './mist.ts';
import {
  buildRibbonMesh,
  RIBBON_VERTEX_STRIDE_BYTES,
  ribbonLipOverlapM,
  ribbonPlungeSinkM,
} from './ribbon.ts';
import waterfallsBodyWgsl from './waterfalls.wgsl?raw';

/** Feature flag gating this pass behind `?flags=render-waterfalls`. */
export const flag = 'render-waterfalls';

/**
 * Local pass order: after AtmospherePass (300) and before CloudsPass (310) so both near falls
 * against terrain and 200+ km rim cascades against the rim wall share exact aerial perspective.
 */
export const WATERFALLS_PASS_ORDER = 305;

/** Finite hue-preserving HDR cap (matches `WATERFALLS_HDR_CAP` in `waterfalls.wgsl`). */
export const WATERFALLS_HDR_CAP = 16;

export const MAX_RIBBON_INSTANCES = 128;
const RIBBON_INSTANCE_FLOATS = 16; // 4 * vec4<f32> = 64 bytes
const RIBBON_INSTANCE_BYTES = RIBBON_INSTANCE_FLOATS * 4;
const WATERFALL_PARAMS_FLOATS = 52; // 13 * vec4<f32> = 208 bytes
const WATERFALL_PARAMS_BYTES = WATERFALL_PARAMS_FLOATS * 4;

const GPU_STAGE_VERTEX = 0x1;
const GPU_STAGE_FRAGMENT = 0x2;
const GPU_BUF_COPY_DST = 0x8;
const GPU_BUF_INDEX = 0x10;
const GPU_BUF_VERTEX = 0x20;
const GPU_BUF_UNIFORM = 0x40;
const GPU_BUF_STORAGE = 0x80;
const DEFAULT_BANDED_STRIP = { ends: 'caps', bands: 6 } as const;

export const WATERFALLS_SHADER_WGSL = composeWgsl(
  FRAME_UNIFORMS_WGSL,
  CYLINDER_MATH_WGSL,
  SKY_LIGHT_WGSL,
  SKY_ATMOS_WGSL,
  waterfallsBodyWgsl,
);

const WF_F16_ALIAS_F32 = 'alias wf16 = f32;\nalias wf16v2 = vec2<f32>;\nalias wf16v3 = vec3<f32>;';
const WF_F16_ALIAS_F16 = 'alias wf16 = f16;\nalias wf16v2 = vec2<f16>;\nalias wf16v3 = vec3<f16>;';

const RIBBON_FRESNEL_F32_SNIPPET =
  '  let ndotl = max(dot(pertN, L), 0.0);\n' +
  '  let ndotv = max(dot(pertN, V), 0.05);\n' +
  '  let oneMinusV = 1.0 - ndotv;\n' +
  '  let fresnel = 0.04 + 0.96 * oneMinusV * oneMinusV * oneMinusV * (1.0 - foamMask * 0.72);';

const RIBBON_FRESNEL_F16_SNIPPET =
  '  let ndotl16 = max(dot(vec3<f16>(pertN), vec3<f16>(L)), 0.0h);\n' +
  '  let ndotl = f32(ndotl16);\n' +
  '  let ndotv = max(dot(vec3<f16>(pertN), vec3<f16>(V)), 0.05h);\n' +
  '  let oneMinusV = 1.0h - ndotv;\n' +
  '  let fresnel = f32(0.04h + 0.96h * oneMinusV * oneMinusV * oneMinusV * (1.0h - f16(foamMask) * 0.72h));';

/**
 * Builds the waterfalls WGSL module source, enabling `shader-f16` on supported hardware while
 * preserving an identical `f32` fallback when `shader-f16` is unavailable (e.g. SwiftShader).
 */
export function buildWaterfallsShaderWgsl(useF16: boolean): string {
  if (!useF16) return WATERFALLS_SHADER_WGSL;
  return `enable f16;\n${WATERFALLS_SHADER_WGSL.replace(WF_F16_ALIAS_F32, WF_F16_ALIAS_F16).replace(
    RIBBON_FRESNEL_F32_SNIPPET,
    RIBBON_FRESNEL_F16_SNIPPET,
  )}`;
}

/** Prebuilt `shader-f16` waterfalls WGSL source. */
export const WATERFALLS_SHADER_F16_WGSL = buildWaterfallsShaderWgsl(true);

/**
 * Returns the O'Neill Option B (`ends === 'caps'`, `3L+3W`) window-band pair count (`> 0` on
 * banded cylinders including even `bands: 6`, odd `bands: 3`, and defaulted `oneill-banded-v1`
 * with omitted `bands`; `0` on open Ringworlds and Option A continuous-land cylinders).
 */
export function waterfallsOneillBandPairCount(
  ring:
    | Partial<Pick<RingSpec, 'ends' | 'bands' | 'generator'>>
    | { readonly ends?: unknown; readonly bands?: unknown; readonly generator?: unknown }
    | null
    | undefined,
): number {
  if (!ring || !isCappedCylinder(ring)) return 0;
  const pairs = windowBandPairCount(ring);
  if (pairs > 0) return pairs;
  if ('generator' in ring && ring.generator === 'oneill-banded-v1') {
    return 3;
  }
  return 0;
}

/**
 * Returns `true` when `pos` lies over an O'Neill Option B structural Glass Window Strip where
 * terrain waterfalls and cascades cannot anchor. Uses multi-tile `absS(pos)` + `floorMod`.
 */
export function isWaterfallOnOneillWindow(
  ring:
    | Partial<Pick<RingSpec, 'ends' | 'bands' | 'circumferenceM' | 'generator'>>
    | {
        readonly ends?: unknown;
        readonly bands?: unknown;
        readonly circumferenceM?: number;
        readonly generator?: unknown;
      }
    | null
    | undefined,
  pos: Readonly<Pick<RingPos, 'ts0' | 's'>> | null | undefined,
): boolean {
  if (!ring || !pos) return false;
  const pairs = waterfallsOneillBandPairCount(ring);
  if (pairs <= 0) return false;
  const circ = ring.circumferenceM;
  if (!(typeof circ === 'number' && Number.isFinite(circ) && circ > 0)) return false;
  if (!Number.isFinite(pos.ts0) || !Number.isFinite(pos.s)) return false;
  const sNorm = floorMod((pos.ts0 * TILE_BASE_M + pos.s) / circ, 1);
  const stripRing = windowBandPairCount(ring) > 0 ? ring : DEFAULT_BANDED_STRIP;
  return isOneillWindowStrip(stripRing, sNorm);
}

interface WaterfallsPipelineTriplet {
  readonly ribbon: GPURenderPipeline;
  readonly volume: GPURenderPipeline;
  readonly billboard: GPURenderPipeline;
}

export interface WaterfallsPassStats {
  readonly registeredFeatures: number;
  readonly drawnRibbons: number;
  readonly drawnBillboards: number;
  readonly drawnVolumes: number;
  readonly excludedOptionB: number;
  readonly lastEncodeCpuMs: number;
}

export interface WaterfallsPassOptions {
  readonly look?: WaterLook;
  readonly initialFeatures?: readonly WaterfallFeature[];
  readonly rapidsTuning?: RapidsTuning;
  readonly reducedMotion?: boolean;
}

const PREMULTIPLIED_HDR_BLEND: GPUBlendState = {
  color: { srcFactor: 'one', dstFactor: 'one-minus-src-alpha', operation: 'add' },
  alpha: { srcFactor: 'one', dstFactor: 'one-minus-src-alpha', operation: 'add' },
};

const WATERFALL_VERTEX_LAYOUT: GPUVertexBufferLayout = {
  arrayStride: RIBBON_VERTEX_STRIDE_BYTES,
  attributes: [{ shaderLocation: 0, offset: 0, format: 'float32x4' }],
};

const WATERFALL_TARGET_STATE: GPUColorTargetState = {
  format: SCENE_COLOR_FORMAT,
  blend: PREMULTIPLIED_HDR_BLEND,
};

const WATERFALL_RO_DEPTH_STATE: GPUDepthStencilState = {
  format: SCENE_DEPTH_FORMAT,
  depthWriteEnabled: false,
  depthCompare: 'greater',
};

function finiteOr(v: number | undefined, fallback: number): number {
  return typeof v === 'number' && Number.isFinite(v) ? v : fallback;
}

/**
 * Builds an 8-vertex circumscribed regular octagon around the unit circle (`r <= 1`) so soft
 * circular mist billboards shed the 4 wasted `r > 1` quad corners (~17.2% fewer rasterized
 * pixels before `vsBillboard` further shrinks by `rMax`).
 */
export function buildBillboardOctagonMesh(): {
  readonly vertices: Float32Array;
  readonly indices: Uint16Array;
  readonly indexCount: number;
} {
  const sides = 8;
  const radius = 1 / Math.cos(Math.PI / sides);
  const vertices = new Float32Array(sides * 4);
  for (let i = 0; i < sides; i++) {
    const theta = (i + 0.5) * ((Math.PI * 2) / sides);
    const x = radius * Math.cos(theta);
    const y = radius * Math.sin(theta);
    const o = i * 4;
    vertices[o] = x;
    vertices[o + 1] = y;
    vertices[o + 2] = 0.5 + 0.5 * x;
    vertices[o + 3] = 0.5 + 0.5 * y;
  }
  const indices = new Uint16Array((sides - 2) * 3);
  for (let t = 0; t < sides - 2; t++) {
    const o = t * 3;
    indices[o] = 0;
    indices[o + 1] = t + 1;
    indices[o + 2] = t + 2;
  }
  return { vertices, indices, indexCount: indices.length };
}

export class WaterfallsPass implements RenderPass {
  /** `?flags=cylinder-light-sources`: a closed cylinder's light comes from its own sources (`frameLightAtInto`), as the frame light does. */
  #cylinderSources = false;

  /** Called by the Renderer with the page flags each time the pass is mounted, before its first `encode`. */
  setRenderFlags(flags: ReadonlySet<string>): void {
    this.#cylinderSources = flags.has(CYLINDER_LIGHT_SOURCES_FLAG);
  }

  readonly name = 'waterfalls';
  readonly order = WATERFALLS_PASS_ORDER;

  #device: GPUDevice | null = null;
  #ring: RingSpec | null = null;
  #initToken = 0;
  #look: WaterLook;
  #rapidsTuning: RapidsTuning;
  #globalFeatures: WaterfallFeature[];
  readonly #provinceFeatures = new Map<number, WaterfallFeature[]>();
  #mergedFeatures: WaterfallFeature[] = [];
  #featuresDirty = true;
  #rapidsBoostFn: (s: number, u: number) => number = () => 0;
  #explicitTimeS: number | null = null;
  #reducedMotion = false;
  #useShaderF16 = false;

  #layout: GPUBindGroupLayout | null = null;
  #pipeLayout: GPUPipelineLayout | null = null;
  #shaderModule: GPUShaderModule | null = null;
  #ribbonPipeline: GPURenderPipeline | null = null;
  #volumePipeline: GPURenderPipeline | null = null;
  #billboardPipeline: GPURenderPipeline | null = null;
  #baseTriplet: WaterfallsPipelineTriplet | null = null;
  readonly #specPipes: (WaterfallsPipelineTriplet | null)[] = [null, null, null, null];
  readonly #specPending: boolean[] = [false, false, false, false];
  readonly #specPromises: (Promise<void> | null)[] = [null, null, null, null];
  readonly #roDepthPipes: (WaterfallsPipelineTriplet | null)[] = [null, null, null, null];
  readonly #roDepthPending: boolean[] = [false, false, false, false];
  readonly #roDepthPromises: (Promise<void> | null)[] = [null, null, null, null];
  #lastHasAtmos = true;

  #ribbonVbo: GPUBuffer | null = null;
  #ribbonIbo: GPUBuffer | null = null;
  #ribbonIndexCount = 0;

  #quadVbo: GPUBuffer | null = null;
  #quadIbo: GPUBuffer | null = null;
  #quadIndexCount = 0;

  #boxVbo: GPUBuffer | null = null;
  #boxIbo: GPUBuffer | null = null;
  #boxIndexCount = 0;

  #paramsBuffer: GPUBuffer | null = null;
  #ribbonInstBuffer: GPUBuffer | null = null;
  #billboardInstBuffer: GPUBuffer | null = null;
  #volumeInstBuffer: GPUBuffer | null = null;

  #bindGroup: GPUBindGroup | null = null;
  #boundUniforms: GPUBuffer | null = null;
  #boundDepthView: GPUTextureView | null = null;

  readonly #paramsData = new Float32Array(WATERFALL_PARAMS_FLOATS);
  readonly #ribbonData = new Float32Array(MAX_RIBBON_INSTANCES * RIBBON_INSTANCE_FLOATS);
  readonly #billboardData = new Float32Array(MAX_MIST_BILLBOARDS * MIST_BILLBOARD_INSTANCE_FLOATS);
  readonly #volumeData = new Float32Array(MAX_HERO_MIST_VOLUMES * MIST_VOLUME_INSTANCE_FLOATS);
  readonly #visPool: VisibleWaterfall[] = [];
  readonly #visible: VisibleWaterfall[] = [];
  readonly #scratchLight = createLightSample();
  readonly #scratchFeatLight = createLightSample();
  readonly #camState = {
    camTs0: 0,
    camS: 0,
    camU: 0,
    camH: 0,
    yaw: 0,
    pitch: 0,
    fovRad: 1.2,
    aspect: 16 / 9,
    heightPx: 1,
  };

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
    label: 'waterfalls',
    colorAttachments: [this.#colorAttachment],
  };
  readonly #roDepthPassDesc: GPURenderPassDescriptor = {
    label: 'waterfalls',
    colorAttachments: [this.#colorAttachment],
    depthStencilAttachment: this.#depthAttachment,
  };

  #drawnRibbons = 0;
  #drawnBillboards = 0;
  #drawnVolumes = 0;
  #excludedOptionB = 0;
  #lastEncodeCpuMs = 0;

  constructor(opts: WaterfallsPassOptions = {}) {
    this.#look = opts.look ?? waterLookFor('default');
    this.#rapidsTuning = opts.rapidsTuning ?? WATERFALL_RAPIDS_TUNING;
    this.#globalFeatures = opts.initialFeatures ? [...opts.initialFeatures] : [];
    this.#reducedMotion = Boolean(opts.reducedMotion);
  }

  /** True when the active device enabled `shader-f16` waterfalls math. */
  get usingF16(): boolean {
    return this.#useShaderF16;
  }

  /** Number of asynchronous specialized pipeline triplets currently compiling. */
  get pendingSpecializedPipelineCount(): number {
    let n = 0;
    for (let i = 0; i < 4; i++) {
      if (this.#specPending[i]) n++;
      if (this.#roDepthPending[i]) n++;
    }
    return n;
  }

  /** Resolves once all currently queued specialized pipeline triplets have settled. */
  async waitForPendingPipelines(): Promise<void> {
    const active: Promise<void>[] = [];
    for (let i = 0; i < 4; i++) {
      const sp = this.#specPromises[i];
      if (sp) active.push(sp);
      const rp = this.#roDepthPromises[i];
      if (rp) active.push(rp);
    }
    if (active.length > 0) await Promise.all(active);
  }

  get stats(): WaterfallsPassStats {
    this.#syncFeatureList();
    return {
      registeredFeatures: this.#mergedFeatures.length,
      drawnRibbons: this.#drawnRibbons,
      drawnBillboards: this.#drawnBillboards,
      drawnVolumes: this.#drawnVolumes,
      excludedOptionB: this.#excludedOptionB,
      lastEncodeCpuMs: this.#lastEncodeCpuMs,
    };
  }

  /** Spatial boost callback `[0, 1]` for steep rapids reaches and waterfall plunge pools (#323). */
  get rapidsBoostAt(): (s: number, u: number) => number {
    this.#syncFeatureList();
    return this.#rapidsBoostFn;
  }

  get rapidsTuning(): RapidsTuning {
    return this.#rapidsTuning;
  }

  setLook(look: WaterLook): void {
    this.#look = look;
  }

  setAnimationTime(timeS: number | null): void {
    if (timeS !== null && !Number.isFinite(timeS)) return;
    this.#explicitTimeS = timeS;
  }

  /** Freezes cascade ribbon scroll, billowing spray drift, and volume jitter under reduced motion. */
  setReducedMotion(enabled: boolean): void {
    this.#reducedMotion = Boolean(enabled);
  }

  get reducedMotion(): boolean {
    return this.#reducedMotion;
  }

  /** Replaces standalone/preset waterfall features without disturbing province-network entries. */
  setFeatures(features: readonly WaterfallFeature[]): void {
    this.#globalFeatures = [...features];
    this.#featuresDirty = true;
  }

  /** Registers converted `worldgen-water-network` features for one province. */
  upsertProvinceFeatures(opts: NetworkFeatureConvertOptions): number {
    const converted = networkFeaturesToWaterfalls(opts);
    this.#provinceFeatures.set(opts.provinceId, converted);
    this.#featuresDirty = true;
    return converted.length;
  }

  removeProvinceFeatures(provinceId: number): boolean {
    const removed = this.#provinceFeatures.delete(provinceId);
    if (removed) this.#featuresDirty = true;
    return removed;
  }

  clearFeatures(): void {
    this.#globalFeatures = [];
    this.#provinceFeatures.clear();
    this.#featuresDirty = true;
    this.#drawnRibbons = 0;
    this.#drawnBillboards = 0;
    this.#drawnVolumes = 0;
    this.#excludedOptionB = 0;
  }

  /** Pushes active rapids tuning into `WaterPass` through its optional rapids hook (#323 `#748`). */
  connectWaterPass(waterPass: WaterPassRapidsTarget | null): void {
    waterPass?.setRapidsTuning?.(this.#rapidsTuning);
  }

  async init(device: GPUDevice, ring: RingSpec): Promise<void> {
    this.destroy();
    const token = ++this.#initToken;
    this.#device = device;
    this.#ring = ring;
    this.#featuresDirty = true;

    try {
      const stageVertex =
        typeof GPUShaderStage !== 'undefined' ? GPUShaderStage.VERTEX : GPU_STAGE_VERTEX;
      const stageFragment =
        typeof GPUShaderStage !== 'undefined' ? GPUShaderStage.FRAGMENT : GPU_STAGE_FRAGMENT;
      const bufCopyDst =
        typeof GPUBufferUsage !== 'undefined' ? GPUBufferUsage.COPY_DST : GPU_BUF_COPY_DST;
      const bufVertex =
        (typeof GPUBufferUsage !== 'undefined' ? GPUBufferUsage.VERTEX : GPU_BUF_VERTEX) |
        bufCopyDst;
      const bufIndex =
        (typeof GPUBufferUsage !== 'undefined' ? GPUBufferUsage.INDEX : GPU_BUF_INDEX) | bufCopyDst;
      const bufUniform =
        (typeof GPUBufferUsage !== 'undefined' ? GPUBufferUsage.UNIFORM : GPU_BUF_UNIFORM) |
        bufCopyDst;
      const bufStorage =
        (typeof GPUBufferUsage !== 'undefined' ? GPUBufferUsage.STORAGE : GPU_BUF_STORAGE) |
        bufCopyDst;

      const layout = device.createBindGroupLayout({
        label: 'waterfalls',
        entries: [
          {
            binding: 0,
            visibility: stageVertex | stageFragment,
            buffer: { type: 'uniform' },
          },
          {
            binding: 1,
            visibility: stageVertex | stageFragment,
            buffer: { type: 'uniform' },
          },
          {
            binding: 2,
            visibility: stageFragment,
            texture: { sampleType: 'depth' },
          },
          {
            binding: 3,
            visibility: stageVertex,
            buffer: { type: 'read-only-storage' },
          },
          {
            binding: 4,
            visibility: stageVertex,
            buffer: { type: 'read-only-storage' },
          },
          {
            binding: 5,
            visibility: stageVertex,
            buffer: { type: 'read-only-storage' },
          },
        ],
      });

      const useF16 =
        typeof device.features?.has === 'function' && device.features.has('shader-f16');
      const pipeLayout = device.createPipelineLayout({ bindGroupLayouts: [layout] });
      const module = device.createShaderModule({
        label: 'waterfalls',
        code: useF16 ? WATERFALLS_SHADER_F16_WGSL : WATERFALLS_SHADER_WGSL,
      });

      const [ribbonPipeline, volumePipeline, billboardPipeline] = await Promise.all([
        device.createRenderPipelineAsync({
          label: 'waterfalls.ribbon',
          layout: pipeLayout,
          vertex: { module, entryPoint: 'vsRibbon', buffers: [WATERFALL_VERTEX_LAYOUT] },
          fragment: { module, entryPoint: 'fsRibbon', targets: [WATERFALL_TARGET_STATE] },
          primitive: { topology: 'triangle-list', frontFace: 'cw', cullMode: 'none' },
        }),
        device.createRenderPipelineAsync({
          label: 'waterfalls.volume',
          layout: pipeLayout,
          vertex: { module, entryPoint: 'vsVolume', buffers: [WATERFALL_VERTEX_LAYOUT] },
          fragment: { module, entryPoint: 'fsVolume', targets: [WATERFALL_TARGET_STATE] },
          primitive: { topology: 'triangle-list', frontFace: 'cw', cullMode: 'front' },
        }),
        device.createRenderPipelineAsync({
          label: 'waterfalls.billboard',
          layout: pipeLayout,
          vertex: { module, entryPoint: 'vsBillboard', buffers: [WATERFALL_VERTEX_LAYOUT] },
          fragment: { module, entryPoint: 'fsBillboard', targets: [WATERFALL_TARGET_STATE] },
          primitive: { topology: 'triangle-list', frontFace: 'cw', cullMode: 'none' },
        }),
      ]);
      if (this.#initToken !== token) return;

      const ribbonMesh = buildRibbonMesh();
      this.#ribbonIndexCount = ribbonMesh.indexCount;
      this.#ribbonVbo = device.createBuffer({
        label: 'waterfalls.ribbonVbo',
        size: ribbonMesh.vertices.byteLength,
        usage: bufVertex,
      });
      device.queue.writeBuffer(this.#ribbonVbo, 0, ribbonMesh.vertices);
      this.#ribbonIbo = device.createBuffer({
        label: 'waterfalls.ribbonIbo',
        size: Math.ceil(ribbonMesh.indices.byteLength / 4) * 4,
        usage: bufIndex,
      });
      device.queue.writeBuffer(this.#ribbonIbo, 0, ribbonMesh.indices);

      const quadMesh = buildBillboardOctagonMesh();
      this.#quadIndexCount = quadMesh.indexCount;
      this.#quadVbo = device.createBuffer({
        label: 'waterfalls.quadVbo',
        size: quadMesh.vertices.byteLength,
        usage: bufVertex,
      });
      device.queue.writeBuffer(this.#quadVbo, 0, quadMesh.vertices);
      this.#quadIbo = device.createBuffer({
        label: 'waterfalls.quadIbo',
        size: Math.ceil(quadMesh.indices.byteLength / 4) * 4,
        usage: bufIndex,
      });
      device.queue.writeBuffer(this.#quadIbo, 0, quadMesh.indices);

      const boxMesh = buildUnitBoxMesh();
      this.#boxIndexCount = boxMesh.indexCount;
      this.#boxVbo = device.createBuffer({
        label: 'waterfalls.boxVbo',
        size: boxMesh.vertices.byteLength,
        usage: bufVertex,
      });
      device.queue.writeBuffer(this.#boxVbo, 0, boxMesh.vertices);
      this.#boxIbo = device.createBuffer({
        label: 'waterfalls.boxIbo',
        size: Math.ceil(boxMesh.indices.byteLength / 4) * 4,
        usage: bufIndex,
      });
      device.queue.writeBuffer(this.#boxIbo, 0, boxMesh.indices);

      this.#paramsBuffer = device.createBuffer({
        label: 'waterfalls.params',
        size: WATERFALL_PARAMS_BYTES,
        usage: bufUniform,
      });
      this.#ribbonInstBuffer = device.createBuffer({
        label: 'waterfalls.ribbonInstances',
        size: MAX_RIBBON_INSTANCES * RIBBON_INSTANCE_BYTES,
        usage: bufStorage,
      });
      this.#billboardInstBuffer = device.createBuffer({
        label: 'waterfalls.billboardInstances',
        size: MAX_MIST_BILLBOARDS * MIST_BILLBOARD_INSTANCE_BYTES,
        usage: bufStorage,
      });
      this.#volumeInstBuffer = device.createBuffer({
        label: 'waterfalls.volumeInstances',
        size: MAX_HERO_MIST_VOLUMES * MIST_VOLUME_INSTANCE_BYTES,
        usage: bufStorage,
      });

      this.#useShaderF16 = useF16;
      this.#layout = layout;
      this.#pipeLayout = pipeLayout;
      this.#shaderModule = module;
      this.#ribbonPipeline = ribbonPipeline;
      this.#volumePipeline = volumePipeline;
      this.#billboardPipeline = billboardPipeline;
      const baseTriplet: WaterfallsPipelineTriplet = {
        ribbon: ribbonPipeline,
        volume: volumePipeline,
        billboard: billboardPipeline,
      };
      this.#baseTriplet = baseTriplet;
      this.#specPipes[3] = baseTriplet;
    } catch (err) {
      if (this.#initToken === token) this.destroy();
      throw err;
    }
  }

  setRing(ring: RingSpec): void {
    this.#ring = ring;
    this.#featuresDirty = true;
  }

  encode(ctx: FrameContext): void {
    const device = this.#device;
    const ribbonPipe = this.#ribbonPipeline;
    const volumePipe = this.#volumePipeline;
    const billboardPipe = this.#billboardPipeline;
    if (!device || !ribbonPipe || !volumePipe || !billboardPipe) {
      return;
    }

    this.#syncFeatureList();
    if (this.#mergedFeatures.length === 0) {
      this.#drawnRibbons = 0;
      this.#drawnBillboards = 0;
      this.#drawnVolumes = 0;
      this.#excludedOptionB = 0;
      return;
    }

    const ring = ctx.ring;
    const C = ring.circumferenceM;
    if (
      !Number.isFinite(C) ||
      !(C > 0) ||
      !Number.isFinite(ring.radiusM) ||
      !(ring.radiusM > 0) ||
      !Number.isFinite(ring.widthM) ||
      !(ring.widthM > 0) ||
      !Number.isFinite(ctx.view.ts0) ||
      !Number.isFinite(ctx.view.s) ||
      !Number.isFinite(ctx.view.u) ||
      !Number.isFinite(ctx.view.h) ||
      !Number.isFinite(ctx.view.yaw) ||
      !Number.isFinite(ctx.view.pitch)
    ) {
      this.#drawnRibbons = 0;
      this.#drawnBillboards = 0;
      this.#drawnVolumes = 0;
      this.#excludedOptionB = 0;
      return;
    }
    const R = Math.max(1000, ring.radiusM);
    const level = QUALITY_LEVEL_OF[ctx.quality];
    const isHero = level === 'hero';
    const rawTimeS =
      this.#explicitTimeS ??
      (ctx as FrameContext & { waterTimeS?: number }).waterTimeS ??
      ctx.timeS;
    const timeS = Number.isFinite(rawTimeS) ? rawTimeS : 0;
    const animTimeS = this.#reducedMotion ? 0 : timeS;

    const camAbsS = floorMod(ctx.view.ts0 * TILE_BASE_M + ctx.view.s, C);
    const camTs0 = Math.floor(camAbsS / TILE_BASE_M);
    const camS = camAbsS - camTs0 * TILE_BASE_M;
    const widthPx = Number.isFinite(ctx.width) ? Math.max(1, ctx.width) : 1;
    const heightPx = Number.isFinite(ctx.height) ? Math.max(1, ctx.height) : 1;
    const fovRad =
      Number.isFinite(ctx.view.fovRad) && ctx.view.fovRad > 0 && ctx.view.fovRad < Math.PI
        ? ctx.view.fovRad
        : 1.2;
    const camState = this.#camState;
    camState.camTs0 = camTs0;
    camState.camS = camS;
    camState.camU = ctx.view.u;
    camState.camH = ctx.view.h;
    camState.yaw = ctx.view.yaw;
    camState.pitch = ctx.view.pitch;
    camState.fovRad = fovRad;
    camState.aspect = widthPx / heightPx;
    camState.heightPx = heightPx;

    let ribbonCount = cullWaterfallsInto(
      this.#mergedFeatures,
      camState,
      C,
      R,
      isHero,
      MAX_RIBBON_INSTANCES,
      this.#visPool,
      this.#visible,
    );
    let excludedOptionB = 0;
    if (ribbonCount > 0 && waterfallsOneillBandPairCount(ring) > 0) {
      let write = 0;
      for (let i = 0; i < ribbonCount; i++) {
        const v = this.#visible[i] as VisibleWaterfall;
        if (isWaterfallOnOneillWindow(ring, v.feature)) {
          excludedOptionB++;
          continue;
        }
        if (write !== i) this.#visible[write] = v;
        write++;
      }
      this.#visible.length = write;
      ribbonCount = write;
    }
    this.#excludedOptionB = excludedOptionB;
    if (ribbonCount === 0) {
      this.#drawnRibbons = 0;
      this.#drawnBillboards = 0;
      this.#drawnVolumes = 0;
      return;
    }

    const ribbonInstBuf = this.#ribbonInstBuffer;
    const billboardInstBuf = this.#billboardInstBuffer;
    const volumeInstBuf = this.#volumeInstBuffer;
    const paramsBuf = this.#paramsBuffer;
    if (!ribbonInstBuf || !billboardInstBuf || !volumeInstBuf || !paramsBuf) {
      this.#drawnRibbons = 0;
      this.#drawnBillboards = 0;
      this.#drawnVolumes = 0;
      return;
    }

    if (!ctx.frameUniforms || !ctx.depthView) {
      this.#drawnRibbons = 0;
      this.#drawnBillboards = 0;
      this.#drawnVolumes = 0;
      return;
    }

    this.#ensureBindGroup(device, ctx.frameUniforms, ctx.depthView);
    if (!this.#bindGroup) {
      this.#drawnRibbons = 0;
      this.#drawnBillboards = 0;
      this.#drawnVolumes = 0;
      return;
    }

    // Pack visible ribbon instances.
    const rData = this.#ribbonData;
    const halfW = 0.5 * ring.widthM;
    const foamGain = finiteOr(this.#rapidsTuning.foamGain, 1.45);
    for (let i = 0; i < ribbonCount; i++) {
      const v = this.#visible[i] as VisibleWaterfall;
      const f = v.feature;
      const o = i * RIBBON_INSTANCE_FLOATS;
      const absLipS = f.ts0 * TILE_BASE_M + f.s;
      const sNorm = floorMod(absLipS / C, 1);
      const uNormRing = Math.max(-1, Math.min(1, f.u / Math.max(1, halfW)));
      const kindId =
        f.kind === 'rimCascade'
          ? WATERFALL_FEATURE_KIND.rimCascade
          : f.kind === 'dryCascade'
            ? WATERFALL_FEATURE_KIND.dryCascade
            : WATERFALL_FEATURE_KIND.waterfall;

      rData[o] = v.lipMinusCamS;
      rData[o + 1] = v.lipMinusCamU;
      rData[o + 2] = f.lipH;
      rData[o + 3] = f.dropM;
      rData[o + 4] = f.widthM;
      rData[o + 5] = f.chuteRunM;
      rData[o + 6] = f.flowDirS;
      rData[o + 7] = f.flowDirU;
      rData[o + 8] = f.dischargeM3s;
      rData[o + 9] = v.opacityScale;
      rData[o + 10] = kindId;
      rData[o + 11] = sNorm;
      rData[o + 12] = uNormRing;
      rData[o + 13] = ribbonLipOverlapM(f.widthM, f.chuteRunM);
      rData[o + 14] = ribbonPlungeSinkM(f.dropM);
      rData[o + 15] = foamGain;
    }

    const rawWindS = (ctx as FrameContext & { windS?: number }).windS;
    const rawWindU = (ctx as FrameContext & { windU?: number }).windU;
    const windS = rawWindS !== undefined && Number.isFinite(rawWindS) ? rawWindS : 2.4;
    const windU = rawWindU !== undefined && Number.isFinite(rawWindU) ? rawWindU : 0.6;
    const volumeCount = isHero
      ? fillMistVolumesInto(this.#visible, ctx.view.h, R, MAX_HERO_MIST_VOLUMES, this.#volumeData)
      : 0;
    const billboardCount = fillMistBillboardsInto(
      this.#visible,
      ctx.view.h,
      R,
      animTimeS,
      windS,
      windU,
      MAX_MIST_BILLBOARDS,
      this.#billboardData,
    );

    device.queue.writeBuffer(
      ribbonInstBuf,
      0,
      rData.buffer,
      rData.byteOffset,
      ribbonCount * RIBBON_INSTANCE_BYTES,
    );
    if (volumeCount > 0) {
      device.queue.writeBuffer(
        volumeInstBuf,
        0,
        this.#volumeData.buffer,
        this.#volumeData.byteOffset,
        volumeCount * MIST_VOLUME_INSTANCE_BYTES,
      );
    }
    if (billboardCount > 0) {
      device.queue.writeBuffer(
        billboardInstBuf,
        0,
        this.#billboardData.buffer,
        this.#billboardData.byteOffset,
        billboardCount * MIST_BILLBOARD_INSTANCE_BYTES,
      );
    }

    this.#writeUniformParams(device, paramsBuf, ctx, camAbsS, animTimeS);

    const sunLit = this.#anyDrawnFeatureSunLit(ctx, ribbonCount, timeS);
    const specKey = (this.#lastHasAtmos ? 2 : 0) | (sunLit ? 1 : 0);
    const shared = (ctx as HifiFrameContext).sharedColorPass;
    const isDepthlessShared = Boolean(shared && !shared.hasDepth);
    const isRoDepthShared = Boolean(shared?.hasDepth && shared.hasReadOnlyDepth === true);

    let roTriplet: WaterfallsPipelineTriplet | null = null;
    if (!isDepthlessShared) {
      roTriplet = this.#roDepthPipes[specKey] ?? null;
      if (!roTriplet && !this.#roDepthPending[specKey]) {
        this.#warmRoDepthTriplet(specKey, this.#lastHasAtmos, sunLit);
      }
    }

    let activeTriplet: WaterfallsPipelineTriplet | null = null;
    if (isDepthlessShared) {
      activeTriplet = this.#specPipes[specKey] ?? null;
      if (!activeTriplet) {
        if (!this.#specPending[specKey]) {
          this.#warmSpecTriplet(specKey, this.#lastHasAtmos, sunLit);
        }
        activeTriplet = this.#baseTriplet;
      }
    } else if (!roTriplet) {
      activeTriplet = this.#specPipes[specKey] ?? this.#baseTriplet;
    }

    // Coalesce into an open depthless or read-only-depth TBDR pass (Water -> Atmo -> Waterfalls -> Clouds, #1147).
    if (isDepthlessShared && shared) {
      applySharedColorViewport(
        shared.encoder,
        ctx.targets?.internalWidth,
        ctx.targets?.internalHeight,
        widthPx,
        heightPx,
      );
      this.#drawIntoPass(
        shared.encoder,
        activeTriplet ? activeTriplet.ribbon : ribbonPipe,
        activeTriplet ? activeTriplet.volume : volumePipe,
        activeTriplet ? activeTriplet.billboard : billboardPipe,
        ribbonCount,
        volumeCount,
        billboardCount,
      );
    } else if (isRoDepthShared && shared && roTriplet) {
      applySharedColorViewport(
        shared.encoder,
        ctx.targets?.internalWidth,
        ctx.targets?.internalHeight,
        widthPx,
        heightPx,
      );
      this.#drawIntoPass(
        shared.encoder,
        roTriplet.ribbon,
        roTriplet.volume,
        roTriplet.billboard,
        ribbonCount,
        volumeCount,
        billboardCount,
      );
    } else {
      if (!ctx.colorView || !ctx.encoder || typeof ctx.encoder.beginRenderPass !== 'function') {
        this.#drawnRibbons = 0;
        this.#drawnBillboards = 0;
        this.#drawnVolumes = 0;
        return;
      }
      const useRoDepthStandalone = roTriplet !== null;
      let pass: GPURenderPassEncoder | null = null;
      try {
        this.#colorAttachment.view = ctx.colorView;
        if (useRoDepthStandalone) {
          this.#depthAttachment.view = ctx.depthView;
        }
        pass = ctx.encoder.beginRenderPass(
          useRoDepthStandalone ? this.#roDepthPassDesc : this.#passDesc,
        );
        applySharedColorViewport(
          pass,
          ctx.targets?.internalWidth,
          ctx.targets?.internalHeight,
          widthPx,
          heightPx,
        );
        const drawTriplet = useRoDepthStandalone ? roTriplet : activeTriplet;
        this.#drawIntoPass(
          pass,
          drawTriplet ? drawTriplet.ribbon : ribbonPipe,
          drawTriplet ? drawTriplet.volume : volumePipe,
          drawTriplet ? drawTriplet.billboard : billboardPipe,
          ribbonCount,
          volumeCount,
          billboardCount,
        );
      } finally {
        try {
          pass?.end();
        } finally {
          this.#colorAttachment.view = undefined as unknown as GPUTextureView;
          this.#depthAttachment.view = undefined as unknown as GPUTextureView;
        }
      }
    }

    this.#drawnRibbons = ribbonCount;
    this.#drawnVolumes = volumeCount;
    this.#drawnBillboards = billboardCount;
  }

  #anyDrawnFeatureSunLit(ctx: FrameContext, ribbonCount: number, timeS: number): boolean {
    if (finiteOr(this.#scratchLight.sunVisible, 0) > 1e-4) return true;
    const ring = ctx.ring;
    const C = ring.circumferenceM;
    const lightTimeS = Number.isFinite(ctx.timeS) ? ctx.timeS : timeS;
    for (let i = 0; i < ribbonCount; i++) {
      const f = (this.#visible[i] as VisibleWaterfall).feature;
      const absLipS = floorMod(f.ts0 * TILE_BASE_M + f.s, C);
      frameLightAtInto(
        ring,
        absLipS,
        f.u,
        lightTimeS,
        this.#scratchFeatLight,
        this.#cylinderSources,
      );
      if (finiteOr(this.#scratchFeatLight.sunVisible, 0) > 1e-4) return true;
    }
    return false;
  }

  #warmSpecTriplet(specKey: number, hasAtmos: boolean, sunLit: boolean): void {
    const device = this.#device;
    const pipeLayout = this.#pipeLayout;
    const module = this.#shaderModule;
    if (!device || !pipeLayout || !module) return;
    this.#specPending[specKey] = true;
    const token = this.#initToken;
    const vertConsts = { WF_HAS_ATMOS: hasAtmos ? 1 : 0 };
    const fragConsts = { WF_HAS_DEPTH: 1, WF_SUN_LIT: sunLit ? 1 : 0 };
    const p = Promise.all([
      device.createRenderPipelineAsync({
        label: 'waterfalls.ribbon',
        layout: pipeLayout,
        vertex: {
          module,
          entryPoint: 'vsRibbon',
          buffers: [WATERFALL_VERTEX_LAYOUT],
          constants: vertConsts,
        },
        fragment: {
          module,
          entryPoint: 'fsRibbon',
          targets: [WATERFALL_TARGET_STATE],
          constants: fragConsts,
        },
        primitive: { topology: 'triangle-list', frontFace: 'cw', cullMode: 'none' },
      }),
      device.createRenderPipelineAsync({
        label: 'waterfalls.volume',
        layout: pipeLayout,
        vertex: {
          module,
          entryPoint: 'vsVolume',
          buffers: [WATERFALL_VERTEX_LAYOUT],
          constants: vertConsts,
        },
        fragment: {
          module,
          entryPoint: 'fsVolume',
          targets: [WATERFALL_TARGET_STATE],
          constants: fragConsts,
        },
        primitive: { topology: 'triangle-list', frontFace: 'cw', cullMode: 'front' },
      }),
      device.createRenderPipelineAsync({
        label: 'waterfalls.billboard',
        layout: pipeLayout,
        vertex: {
          module,
          entryPoint: 'vsBillboard',
          buffers: [WATERFALL_VERTEX_LAYOUT],
          constants: vertConsts,
        },
        fragment: {
          module,
          entryPoint: 'fsBillboard',
          targets: [WATERFALL_TARGET_STATE],
          constants: fragConsts,
        },
        primitive: { topology: 'triangle-list', frontFace: 'cw', cullMode: 'none' },
      }),
    ]).then(
      ([ribbon, volume, billboard]) => {
        if (this.#initToken !== token) return;
        this.#specPipes[specKey] = { ribbon, volume, billboard };
        this.#specPending[specKey] = false;
        this.#specPromises[specKey] = null;
      },
      () => {
        if (this.#initToken === token) {
          this.#specPending[specKey] = false;
          this.#specPromises[specKey] = null;
        }
      },
    );
    this.#specPromises[specKey] = p;
  }

  #warmRoDepthTriplet(specKey: number, hasAtmos: boolean, sunLit: boolean): void {
    const device = this.#device;
    const pipeLayout = this.#pipeLayout;
    const module = this.#shaderModule;
    if (!device || !pipeLayout || !module) return;
    this.#roDepthPending[specKey] = true;
    const token = this.#initToken;
    const vertConsts = { WF_HAS_ATMOS: hasAtmos ? 1 : 0 };
    const fragConsts = { WF_HAS_DEPTH: 1, WF_SUN_LIT: sunLit ? 1 : 0, WF_HW_DEPTH: 1 };
    // `fsVolume` reads depth only for soft volumetric fade and does not declare `WF_HW_DEPTH`.
    const fragVolumeConsts = { WF_HAS_DEPTH: 1, WF_SUN_LIT: sunLit ? 1 : 0 };
    const p = Promise.all([
      device.createRenderPipelineAsync({
        label: 'waterfalls.ribbon.ro-depth',
        layout: pipeLayout,
        vertex: {
          module,
          entryPoint: 'vsRibbon',
          buffers: [WATERFALL_VERTEX_LAYOUT],
          constants: vertConsts,
        },
        fragment: {
          module,
          entryPoint: 'fsRibbon',
          targets: [WATERFALL_TARGET_STATE],
          constants: fragConsts,
        },
        primitive: { topology: 'triangle-list', frontFace: 'cw', cullMode: 'none' },
        depthStencil: WATERFALL_RO_DEPTH_STATE,
      }),
      device.createRenderPipelineAsync({
        label: 'waterfalls.volume.ro-depth',
        layout: pipeLayout,
        vertex: {
          module,
          entryPoint: 'vsVolume',
          buffers: [WATERFALL_VERTEX_LAYOUT],
          constants: vertConsts,
        },
        fragment: {
          module,
          entryPoint: 'fsVolume',
          targets: [WATERFALL_TARGET_STATE],
          constants: fragVolumeConsts,
        },
        primitive: { topology: 'triangle-list', frontFace: 'cw', cullMode: 'front' },
        depthStencil: WATERFALL_RO_DEPTH_STATE,
      }),
      device.createRenderPipelineAsync({
        label: 'waterfalls.billboard.ro-depth',
        layout: pipeLayout,
        vertex: {
          module,
          entryPoint: 'vsBillboard',
          buffers: [WATERFALL_VERTEX_LAYOUT],
          constants: vertConsts,
        },
        fragment: {
          module,
          entryPoint: 'fsBillboard',
          targets: [WATERFALL_TARGET_STATE],
          constants: fragConsts,
        },
        primitive: { topology: 'triangle-list', frontFace: 'cw', cullMode: 'none' },
        depthStencil: WATERFALL_RO_DEPTH_STATE,
      }),
    ]).then(
      ([ribbon, volume, billboard]) => {
        if (this.#initToken !== token) return;
        this.#roDepthPipes[specKey] = { ribbon, volume, billboard };
        this.#roDepthPending[specKey] = false;
        this.#roDepthPromises[specKey] = null;
      },
      () => {
        if (this.#initToken === token) {
          this.#roDepthPending[specKey] = false;
          this.#roDepthPromises[specKey] = null;
        }
      },
    );
    this.#roDepthPromises[specKey] = p;
  }

  #drawIntoPass(
    pass: GPURenderPassEncoder,
    ribbonPipe: GPURenderPipeline,
    volumePipe: GPURenderPipeline,
    billboardPipe: GPURenderPipeline,
    ribbonCount: number,
    volumeCount: number,
    billboardCount: number,
  ): void {
    if (!this.#bindGroup) return;
    pass.setBindGroup(0, this.#bindGroup);

    if (this.#ribbonVbo && this.#ribbonIbo) {
      pass.setPipeline(ribbonPipe);
      pass.setVertexBuffer(0, this.#ribbonVbo);
      pass.setIndexBuffer(this.#ribbonIbo, 'uint16');
      pass.drawIndexed(this.#ribbonIndexCount, ribbonCount, 0, 0, 0);
    }

    if (volumeCount > 0 && this.#boxVbo && this.#boxIbo) {
      pass.setPipeline(volumePipe);
      pass.setVertexBuffer(0, this.#boxVbo);
      pass.setIndexBuffer(this.#boxIbo, 'uint16');
      pass.drawIndexed(this.#boxIndexCount, volumeCount, 0, 0, 0);
    }

    if (billboardCount > 0 && this.#quadVbo && this.#quadIbo) {
      pass.setPipeline(billboardPipe);
      pass.setVertexBuffer(0, this.#quadVbo);
      pass.setIndexBuffer(this.#quadIbo, 'uint16');
      pass.drawIndexed(this.#quadIndexCount, billboardCount, 0, 0, 0);
    }
  }

  #syncFeatureList(): void {
    if (!this.#featuresDirty) return;
    this.#featuresDirty = false;
    const merged: WaterfallFeature[] = [...this.#globalFeatures];
    for (const list of this.#provinceFeatures.values()) {
      for (let i = 0; i < list.length; i++) merged.push(list[i] as WaterfallFeature);
    }
    this.#mergedFeatures = merged;
    const circ = this.#ring?.circumferenceM ?? 1e9;
    this.#rapidsBoostFn = createRapidsBoostAt(merged, circ);
  }

  #writeUniformParams(
    device: GPUDevice,
    paramsBuf: GPUBuffer,
    ctx: FrameContext,
    camAbsS: number,
    timeS: number,
  ): void {
    const ring = ctx.ring;
    const R = Math.max(1000, ring.radiusM);
    const halfW = Math.max(1, 0.5 * ring.widthM);
    const camSNorm = floorMod(camAbsS / ring.circumferenceM, 1);
    const u0OverR = ctx.view.u / R;
    const u0Norm = Math.max(-1, Math.min(1, ctx.view.u / halfW));
    const eh = ctx.view.h / R;
    const rc = 1 - eh;

    const atmosDensity = finiteOr(ring.atmosphere.density, 0);
    const gravityG = finiteOr(ring.gravityG, 1);
    const airThicknessM = atmosDensity > 0 ? AIR_THICKNESS_1G_M / Math.max(0.25, gravityG) : 0;
    const airOverR = airThicknessM / R;
    const cAir = (airOverR - eh) * (2 - airOverR - eh);
    const insideNearSlab =
      airOverR > 0 && ctx.view.h >= 0 && ctx.view.h < airThicknessM && Math.abs(u0Norm) <= 1
        ? 1
        : 0;
    const rawVerticalTau = skyVerticalTau(ring);
    const verticalTau = finiteOr(rawVerticalTau, 0);
    this.#lastHasAtmos = verticalTau > 0 && airThicknessM > 0;

    const lightTimeS = Number.isFinite(ctx.timeS) ? ctx.timeS : timeS;
    frameLightAtInto(
      ring,
      camAbsS,
      ctx.view.u,
      lightTimeS,
      this.#scratchLight,
      this.#cylinderSources,
    );
    const sunVis = finiteOr(this.#scratchLight.sunVisible, 0);
    const sunZ = finiteOr(this.#scratchLight.sunDirLocal[2], 0);
    const skyLight = Math.max(0, finiteOr(this.#scratchLight.skyLight, 0));
    const warmth = finiteOr(
      frameAtmosWarmth(ring, camAbsS, lightTimeS, sunVis, sunZ, this.#cylinderSources),
      0,
    );
    const sunCosFloor = frameAtmosSunCosFloor(ring, this.#cylinderSources);

    const cy = Math.cos(ctx.view.yaw);
    const sy = Math.sin(ctx.view.yaw);
    const cp = Math.cos(ctx.view.pitch);
    const sp = Math.sin(ctx.view.pitch);
    const tint = ring.atmosphere.tintRGB;
    const tintR = finiteOr(tint[0], 0);
    const tintG = finiteOr(tint[1], 0);
    const tintB = finiteOr(tint[2], 0);
    const star = ring.star.colorRGB;
    const starR = finiteOr(star[0], 1);
    const starG = finiteOr(star[1], 1);
    const starB = finiteOr(star[2], 1);
    const d = this.#paramsData;

    d[0] = camSNorm;
    d[1] = eh;
    d[2] = rc;
    d[3] = cAir;
    d[4] = u0Norm;
    d[5] = airOverR;
    d[6] = verticalTau;
    d[7] = airThicknessM;
    d[8] = airThicknessM - ctx.view.h;
    d[9] = 2 - airOverR - eh;
    d[10] = 1 / halfW;
    d[11] = R;
    d[12] = halfW - ctx.view.u;
    d[13] = halfW + ctx.view.u;
    d[14] = NEAR_M;
    d[15] = timeS;
    d[16] = skyLight;
    d[17] = warmth;
    d[18] = insideNearSlab;
    d[19] = sunCosFloor;
    d[20] = tintR * 0.008;
    d[21] = tintG * 0.011;
    d[22] = tintB * 0.016;
    d[23] = 1 / R;
    d[24] = tintR;
    d[25] = tintG;
    d[26] = tintB;
    d[27] = 1; // hasDepthTex
    d[28] = starR;
    d[29] = starG;
    d[30] = starB;
    d[31] = 1.15; // mistScatterGain
    d[32] = finiteOr(this.#look.scatterRGB[0], 0);
    d[33] = finiteOr(this.#look.scatterRGB[1], 0);
    d[34] = finiteOr(this.#look.scatterRGB[2], 0);
    d[35] = finiteOr(this.#look.roughness, 0.15);
    d[36] = finiteOr(this.#look.foamRGB[0], 1);
    d[37] = finiteOr(this.#look.foamRGB[1], 1);
    d[38] = finiteOr(this.#look.foamRGB[2], 1);
    d[39] = finiteOr(this.#rapidsTuning.foamBrightness, 1);
    // Camera right = (-sin yaw, cos yaw, 0) & up = (-sin pitch * cos yaw, -sin pitch * sin yaw, cos pitch)
    d[40] = -sy;
    d[41] = cy;
    d[42] = 0;
    d[43] = u0OverR;
    d[44] = -sp * cy;
    d[45] = -sp * sy;
    d[46] = cp;
    d[47] = 1.15; // rimColumnBoost
    // Camera forward = (cos pitch * cos yaw, cos pitch * sin yaw, sin pitch); w = reducedMotion flag
    d[48] = cp * cy;
    d[49] = cp * sy;
    d[50] = sp;
    d[51] = this.#reducedMotion ? 1 : 0;

    device.queue.writeBuffer(paramsBuf, 0, d.buffer, d.byteOffset, WATERFALL_PARAMS_BYTES);
  }

  #ensureBindGroup(device: GPUDevice, frameUniforms: GPUBuffer, depthView: GPUTextureView): void {
    if (
      this.#bindGroup &&
      this.#boundUniforms === frameUniforms &&
      this.#boundDepthView === depthView
    ) {
      return;
    }
    const layout = this.#layout;
    const params = this.#paramsBuffer;
    const rBuf = this.#ribbonInstBuffer;
    const bBuf = this.#billboardInstBuffer;
    const vBuf = this.#volumeInstBuffer;
    if (!layout || !params || !rBuf || !bBuf || !vBuf) return;

    this.#bindGroup = device.createBindGroup({
      label: 'waterfalls',
      layout,
      entries: [
        { binding: 0, resource: { buffer: frameUniforms } },
        { binding: 1, resource: { buffer: params } },
        { binding: 2, resource: depthView },
        { binding: 3, resource: { buffer: rBuf } },
        { binding: 4, resource: { buffer: bBuf } },
        { binding: 5, resource: { buffer: vBuf } },
      ],
    });
    this.#boundUniforms = frameUniforms;
    this.#boundDepthView = depthView;
  }

  destroy(): void {
    this.#initToken++;
    this.#ribbonVbo?.destroy();
    this.#ribbonIbo?.destroy();
    this.#quadVbo?.destroy();
    this.#quadIbo?.destroy();
    this.#boxVbo?.destroy();
    this.#boxIbo?.destroy();
    this.#paramsBuffer?.destroy();
    this.#ribbonInstBuffer?.destroy();
    this.#billboardInstBuffer?.destroy();
    this.#volumeInstBuffer?.destroy();
    this.#ribbonVbo = null;
    this.#ribbonIbo = null;
    this.#ribbonIndexCount = 0;
    this.#quadVbo = null;
    this.#quadIbo = null;
    this.#quadIndexCount = 0;
    this.#boxVbo = null;
    this.#boxIbo = null;
    this.#boxIndexCount = 0;
    this.#paramsBuffer = null;
    this.#ribbonInstBuffer = null;
    this.#billboardInstBuffer = null;
    this.#volumeInstBuffer = null;
    this.#layout = null;
    this.#pipeLayout = null;
    this.#shaderModule = null;
    this.#ribbonPipeline = null;
    this.#volumePipeline = null;
    this.#billboardPipeline = null;
    this.#baseTriplet = null;
    for (let i = 0; i < 4; i++) {
      this.#specPipes[i] = null;
      this.#specPending[i] = false;
      this.#specPromises[i] = null;
      this.#roDepthPipes[i] = null;
      this.#roDepthPending[i] = false;
      this.#roDepthPromises[i] = null;
    }
    this.#lastHasAtmos = true;
    this.#useShaderF16 = false;
    this.#bindGroup = null;
    this.#boundUniforms = null;
    this.#boundDepthView = null;
    this.#colorAttachment.view = undefined as unknown as GPUTextureView;
    this.#depthAttachment.view = undefined as unknown as GPUTextureView;
    this.#drawnRibbons = 0;
    this.#drawnBillboards = 0;
    this.#drawnVolumes = 0;
    this.#excludedOptionB = 0;
    this.#ring = null;
    this.#device = null;
  }
}

export function createWaterfallsPass(opts: WaterfallsPassOptions = {}): WaterfallsPass {
  return new WaterfallsPass(opts);
}

const factory: RenderPassFactory = () => createWaterfallsPass();
export default factory;
