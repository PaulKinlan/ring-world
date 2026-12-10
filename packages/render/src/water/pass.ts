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
  TILE_LEVELS,
  TILE_QUADS,
  type TileData,
  type TileKey,
  tileEdgeM,
} from '@arcward/core';
import { NEAR_M } from '../frame/camera.ts';
import {
  applySharedColorViewport,
  createSharedColorPipelines,
  type FrameHookPass,
  type HifiFrameContext,
  resolveSharedColorPipeline,
} from '../frame/hifi-hooks.ts';
import { SCENE_COLOR_FORMAT, SCENE_DEPTH_FORMAT } from '../frame/targets.ts';
import { deltaAlong, ringFraction } from '../frame/view.ts';
import { REFLECTION_AT_WGSL } from '../reflections/pass.ts';
import { isOneillWindowStrip, windowBandPairCount } from '../sky/oneill.ts';
import {
  buildTerrainCoarseIndices,
  buildTerrainGridMesh,
  GRID_VERTEX_STRIDE_BYTES,
} from '../terrain/mesh.ts';
import { composeWgsl, OCTAHEDRAL_WGSL } from '../wgsl/index.ts';
import {
  DEFAULT_FLOW_CYCLE_S,
  DEFAULT_FLOW_STRENGTH_M,
  isWaterSpanStrictlyInOneillWindow,
  packWaterLook,
} from './math.ts';
import { createFallbackSkyArchProbe } from './synthetic.ts';
import {
  createWaterRippleTexture,
  GpuWaterTileCache,
  type PackWaterTileOptions,
  packWaterTileData,
  type ResidentWaterTile,
  WATER_SAMPLE_COUNT,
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
/** Distant / coarse-level wet tiles switch to a stride-4 16x16 grid (16x fewer triangles).
 *  Keep mixed shoreline tiles on the exact 64x64 mesh out to level 4 / 3500 m so coastal
 *  inlets and fjords never drop to 32-128 m blocky cutouts (#1049). */
const COARSE_WATER_MIN_LEVEL = 2;
const COARSE_WATER_DIST_M = 96;
const COARSE_WATER_SHORELINE_MIN_LEVEL = 5;
const COARSE_WATER_SHORELINE_DIST_M = 3500;
const COARSE_WATER_GRID_STEP = 4;
/** Beyond 260 m Gerstner displacement in water.wgsl is 0; prepass uses stride-2 (32x32, 4x fewer
 *  triangles) for distant mixed shoreline tiles while water.lit retains exact 64x64 (#794). */
const PREPASS_MID_WATER_DIST_M = 260;
const PREPASS_MID_WATER_GRID_STEP = 2;
/** Beyond this horizontal distance SSR bends smoothly to the sky-and-arch probe (`reflectionAt`);
 *  capping `prepass.waterSurface` avoids opening full-res targets when only distant water is in view (#1633). */
export const PREPASS_WATER_MAX_DIST_M = 1_800;
const INSTANCE_FLOATS = 8; // 2 * vec4<f32> = 32 bytes
const INSTANCE_BYTES = INSTANCE_FLOATS * 4;
const WATER_PARAMS_FLOATS = 32; // 8 * vec4<f32> = 128 bytes
const WATER_PARAMS_BYTES = WATER_PARAMS_FLOATS * 4;
const UNDERWATER_PARAMS_BYTES = 48; // 3 * vec4<f32>
const WATER_LIT_VARIANTS = 256; // 8 boolean override bits (hero, emissive, sceneCopy, refl, canFly, hasMicro, hasOneill, hasFarFade)
const WATER_PREPASS_VARIANTS = 32; // 5 boolean override bits (canFly, hasMicro, hasOneill, hasFarFade, noDiscard)
/** Minimum internal width (px) enabling half-res soft-depth `prepass.waterSurface` (#4722). */
const PREPASS_HALF_RES_MIN_WIDTH = 640;
/** Camera clearance <= 38 m guarantees `camAboveWater <= 40 m` (`flyFactor === 0.0` bit-exact). */
const WATER_GROUND_FLY_THRESHOLD_M = 38;
/** Minimum 3D distance above which `distM >= 110 m` on every drawn pixel (`W_HAS_MICRO = false`). */
const WATER_MICRO_DETAIL_CLEAR_DIST_M = 120;

/** Hue-preserving HDR radiance cap enforced on water surface highlights and glints. */
export const WATER_HDR_CAP = 6.0;

const DEFAULT_BANDED_STRIP = { ends: 'caps', bands: 6 } as const;

const GPU_STAGE_VERTEX = typeof GPUShaderStage !== 'undefined' ? GPUShaderStage.VERTEX : 0x1;
const GPU_STAGE_FRAGMENT = typeof GPUShaderStage !== 'undefined' ? GPUShaderStage.FRAGMENT : 0x2;
const GPU_BUF_COPY_DST = typeof GPUBufferUsage !== 'undefined' ? GPUBufferUsage.COPY_DST : 0x0008;
const GPU_BUF_INDEX = typeof GPUBufferUsage !== 'undefined' ? GPUBufferUsage.INDEX : 0x0010;
const GPU_BUF_VERTEX = typeof GPUBufferUsage !== 'undefined' ? GPUBufferUsage.VERTEX : 0x0020;
const GPU_BUF_UNIFORM = typeof GPUBufferUsage !== 'undefined' ? GPUBufferUsage.UNIFORM : 0x0040;
const GPU_BUF_STORAGE = typeof GPUBufferUsage !== 'undefined' ? GPUBufferUsage.STORAGE : 0x0080;
const GPU_TEX_COPY_DST = typeof GPUTextureUsage !== 'undefined' ? GPUTextureUsage.COPY_DST : 0x02;
const GPU_TEX_BINDING =
  typeof GPUTextureUsage !== 'undefined' ? GPUTextureUsage.TEXTURE_BINDING : 0x04;

/**
 * Returns the O'Neill Option B glass/land band pair count for `ring`, normalizing defaulted
 * `oneill-banded-v1` closed cylinders (omitted/non-finite `bands`) to `3` pairs (`3L + 3W`),
 * while keeping open rings and Option A (`bands <= 1`) at `0`.
 */
export function waterOneillBandPairCount(ring: RingSpec | null | undefined): number {
  if (!ring || typeof ring !== 'object') return 0;
  const explicit = windowBandPairCount(ring);
  if (explicit > 0) return explicit;
  if (
    ring.ends === 'caps' &&
    ring.generator === 'oneill-banded-v1' &&
    (ring.bands === undefined || !Number.isFinite(ring.bands))
  ) {
    return 3;
  }
  return 0;
}

export const WATER_SHADER_WGSL = composeWgsl(
  FRAME_UNIFORMS_WGSL,
  OCTAHEDRAL_WGSL,
  REFLECTION_AT_WGSL,
  waterBodyWgsl,
);

export const WATER_SHADER_F16_WGSL = `enable f16;\n${WATER_SHADER_WGSL.replace(
  'alias wf16 = f32;\nalias wvec2 = vec2<f32>;\nalias wvec3 = vec3<f32>;\nalias wvec4 = vec4<f32>;',
  'alias wf16 = f16;\nalias wvec2 = vec2<f16>;\nalias wvec3 = vec3<f16>;\nalias wvec4 = vec4<f16>;',
)}`;

const UNDERWATER_FOG_WGSL = /* wgsl */ `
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
  if (dims.x <= 0 || dims.y <= 0) {
    return vec4<f32>(0.0);
  }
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
`;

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

function hasHalfResPrepassHost(passes: readonly RenderPass[] | undefined): boolean {
  if (!passes) return false;
  for (let i = 0; i < passes.length; i++) {
    const p = passes[i] as FrameHookPass | undefined;
    if (p && p.order === PASS_ORDER.prepass && p.supportsHalfWaterPrepass === true) {
      return true;
    }
  }
  return false;
}

interface TerrainSlotBounds {
  readonly minH: number;
}

interface TerrainTileSourceProvider {
  lookupSlot(key: TileKey): Readonly<TerrainSlotBounds> | null;
}

interface TerrainPassProvider extends RenderPass {
  readonly terrainTileSource?: TerrainTileSourceProvider | null;
  getTerrainTileSource?(): TerrainTileSourceProvider | null;
}

function findTerrainTileSource(
  passes: readonly RenderPass[] | undefined,
): TerrainTileSourceProvider | null {
  if (!passes) return null;
  for (let i = 0; i < passes.length; i++) {
    const p = passes[i] as TerrainPassProvider | undefined;
    if (p && p.name === 'terrain') {
      return p.terrainTileSource ?? p.getTerrainTileSource?.() ?? null;
    }
  }
  return null;
}

const OCCLUSION_RAY_FRACTIONS = [0.15, 0.22, 0.3, 0.4, 0.52, 0.65, 0.8] as const;

interface WaterBindGroupSlot {
  group: GPUBindGroup | null;
  uniforms: GPUBuffer | null;
  bed: GPUTextureView | null;
  meta: GPUTextureView | null;
  sceneCopy: GPUTextureView | null;
  reflection: GPUTextureView | null;
  probe: GPUTextureView | null;
}

function safeDestroy(resource: { destroy(): void } | null): void {
  if (!resource) return;
  try {
    resource.destroy();
  } catch {
    // Ignore lost-device destroy errors so remaining handles still clear.
  }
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
  /** Freeze wave phases, capillary ripples, and flow advection for `prefers-reduced-motion` (default false). */
  reducedMotion?: boolean;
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
  #reducedMotion: boolean;
  #usingF16 = false;
  #lastUsedF16 = false;
  readonly #lastUploadedParams = new Float32Array(WATER_PARAMS_FLOATS);
  #paramsUploaded = false;
  #lastUploadedBytes = 0;
  readonly #pendingSpecialized = new Set<Promise<void>>();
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
  #prepassMidIndexBuffer: GPUBuffer | null = null;
  #coarseIndexBuffer: GPUBuffer | null = null;
  #indexCount = 0;
  #prepassMidIndexCount = 0;
  #coarseIndexCount = 0;
  #instanceBuffer: GPUBuffer | null = null;
  #paramsBuffer: GPUBuffer | null = null;
  #underwaterBuffer: GPUBuffer | null = null;
  #sampler: GPUSampler | null = null;
  #dummyBlack: GPUTexture | null = null;
  #dummyBlackView: GPUTextureView | null = null;
  #fallbackProbe: GPUTexture | null = null;
  #fallbackProbeView: GPUTextureView | null = null;
  #rippleTex: GPUTexture | null = null;
  #rippleView: GPUTextureView | null = null;
  #rippleSampler: GPUSampler | null = null;
  #explicitProbeView: GPUTextureView | null = null;
  #explicitUnderwaterDepthM: number | null = null;
  #explicitTimeS: number | null = null;
  #layout: GPUBindGroupLayout | null = null;
  #depthLayout: GPUBindGroupLayout | null = null;
  #pipeline: GPURenderPipeline | null = null;
  #readOnlyDepthPipeline: GPURenderPipeline | null = null;
  readonly #litPipelines: (GPURenderPipeline | null)[] = new Array<GPURenderPipeline | null>(
    WATER_LIT_VARIANTS,
  ).fill(null);
  readonly #litReadOnlyDepthPipelines: (GPURenderPipeline | null)[] =
    new Array<GPURenderPipeline | null>(WATER_LIT_VARIANTS).fill(null);
  readonly #litPending = new Uint8Array(WATER_LIT_VARIANTS);
  readonly #litReadOnlyDepthPending = new Uint8Array(WATER_LIT_VARIANTS);
  #litDescTemplate: GPURenderPipelineDescriptor | null = null;
  #litReadOnlyDepthDescTemplate: GPURenderPipelineDescriptor | null = null;
  #litVertexBase: GPUVertexState | null = null;
  #litFragmentBase: GPUFragmentState | null = null;
  #prepassPipeline: GPURenderPipeline | null = null;
  readonly #prepassPipelines: (GPURenderPipeline | null)[] = new Array<GPURenderPipeline | null>(
    WATER_PREPASS_VARIANTS,
  ).fill(null);
  readonly #prepassPending = new Uint8Array(WATER_PREPASS_VARIANTS);
  #prepassDescTemplate: GPURenderPipelineDescriptor | null = null;
  #prepassFragmentBase: GPUFragmentState | null = null;
  #prepassHalfPipeline: GPURenderPipeline | null = null;
  readonly #prepassHalfPipelines: (GPURenderPipeline | null)[] =
    new Array<GPURenderPipeline | null>(WATER_PREPASS_VARIANTS).fill(null);
  readonly #prepassHalfPending = new Uint8Array(WATER_PREPASS_VARIANTS);
  #prepassHalfDescTemplate: GPURenderPipelineDescriptor | null = null;
  #prepassHalfFragmentBase: GPUFragmentState | null = null;
  #underwaterLayout: GPUBindGroupLayout | null = null;
  #underwaterPipeline: GPURenderPipeline | null = null;
  #underwaterReadOnlyDepthPipeline: GPURenderPipeline | null = null;

  #bindGroup: GPUBindGroup | null = null;
  // Two-slot bind-group cache eliminates per-frame createBindGroup churn when
  // ReflectionsPass ping-pongs its temporal SSR history view every frame.
  readonly #bgSlots: readonly [WaterBindGroupSlot, WaterBindGroupSlot] = [
    emptyBindGroupSlot(),
    emptyBindGroupSlot(),
  ];
  #bgNextSlot: 0 | 1 = 0;
  #depthBindGroup: GPUBindGroup | null = null;
  #boundLitDepth: GPUTextureView | null = null;
  #uwBindGroup: GPUBindGroup | null = null;
  #boundUwDepth: GPUTextureView | null = null;

  readonly #instanceData = new Float32Array(MAX_WATER_DRAW_TILES * INSTANCE_FLOATS);
  readonly #nearDiscData = new Float32Array(MAX_WATER_DRAW_TILES * INSTANCE_FLOATS);
  readonly #midInstanceData = new Float32Array(MAX_WATER_DRAW_TILES * INSTANCE_FLOATS);
  readonly #midDiscData = new Float32Array(MAX_WATER_DRAW_TILES * INSTANCE_FLOATS);
  readonly #midLitOnlyData = new Float32Array(MAX_WATER_DRAW_TILES * INSTANCE_FLOATS);
  readonly #coarsePrepassData = new Float32Array(MAX_WATER_DRAW_TILES * INSTANCE_FLOATS);
  readonly #coarsePreDiscData = new Float32Array(MAX_WATER_DRAW_TILES * INSTANCE_FLOATS);
  readonly #coarseInstanceData = new Float32Array(MAX_WATER_DRAW_TILES * INSTANCE_FLOATS);
  readonly #paramsData = new Float32Array(WATER_PARAMS_FLOATS);
  readonly #uwData = new Float32Array(12);
  readonly #colorAttachment: GPURenderPassColorAttachment = {
    view: undefined as unknown as GPUTextureView,
    loadOp: 'load',
    storeOp: 'store',
  };
  readonly #depthReadOnlyAttachment: GPURenderPassDepthStencilAttachment = {
    view: undefined as unknown as GPUTextureView,
    depthReadOnly: true,
  };
  readonly #passDesc: GPURenderPassDescriptor = {
    label: 'water',
    colorAttachments: [this.#colorAttachment],
  };
  readonly #passDescHwDepth: GPURenderPassDescriptor = {
    label: 'water',
    colorAttachments: [this.#colorAttachment],
    depthStencilAttachment: this.#depthReadOnlyAttachment,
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
  #preparedNearFineCount = 0;
  #preparedNearNoDiscCount = 0;
  #preparedMidFineCount = 0;
  #preparedMidNoDiscCount = 0;
  #preparedMidLitOnlyCount = 0;
  #preparedCoarsePrepassCount = 0;
  #preparedCoarsePreNoDiscCount = 0;
  #preparedCoarseCount = 0;
  #preparedCanFly = true;
  #preparedHasMicro = true;
  #preparedHasOneill = true;
  #preparedHasFarFade = true;
  #prepassEnabled = false;
  #lastDrawn = 0;
  #lastUnderwaterDepthM = 0;
  #initGen = 0;
  readonly #probeTerrainKey: { level: number; ts: number; tu: number } = { level: 0, ts: 0, tu: 0 };

  constructor(opts: WaterPassOptions = {}) {
    this.#look = opts.look ?? waterLookFor('default');
    this.#quality = opts.initialQuality ?? 'low';
    this.#windWaveGain =
      opts.windWaveGain !== undefined && Number.isFinite(opts.windWaveGain)
        ? Math.max(0, opts.windWaveGain)
        : 1;
    this.#reducedMotion = Boolean(opts.reducedMotion);
    this.#farFadeStartM =
      opts.farFadeStartM !== undefined && Number.isFinite(opts.farFadeStartM)
        ? Math.max(10, opts.farFadeStartM)
        : 4800;
    this.#farFadeEndM =
      opts.farFadeEndM !== undefined && Number.isFinite(opts.farFadeEndM)
        ? Math.max(this.#farFadeStartM + 10, opts.farFadeEndM)
        : Math.max(this.#farFadeStartM + 10, 5520);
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

  /** True when active water pipelines compiled with hardware `shader-f16`. */
  get usingF16(): boolean {
    return this.#usingF16;
  }

  /** Mirror of `usingF16` for uniform render-pass diagnostics (reset in `destroy()`). */
  get lastUsedF16(): boolean {
    return this.#lastUsedF16;
  }

  /** Water uniform bytes uploaded on the most recent prepare (`0` when deduplicated). */
  get lastUploadedBytes(): number {
    return this.#lastUploadedBytes;
  }

  /** True when `prefers-reduced-motion` freezes water wave phases and flow advection. */
  get reducedMotion(): boolean {
    return this.#reducedMotion;
  }

  /** Enables or disables `prefers-reduced-motion` wave freeze without overwriting `windWaveGain` or explicit time. */
  setReducedMotion(reduced: boolean): void {
    this.#reducedMotion = Boolean(reduced);
  }

  /** Number of in-flight async specialized pipeline compilations currently pending. */
  get pendingSpecializedPipelineCount(): number {
    return this.#pendingSpecialized.size;
  }

  /** Resolves once all currently in-flight specialized async pipeline compilations have settled. */
  async waitForPendingPipelines(): Promise<void> {
    while (this.#pendingSpecialized.size > 0) {
      await Promise.allSettled(Array.from(this.#pendingSpecialized));
    }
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
      this.#cache.markDry(tile.key);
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
    this.#preparedFrameSeq = -1;
    this.#preparedDrawCount = 0;
    this.#resetPrepassCounts();
    this.#prepassEnabled = false;
    this.#lastDrawn = 0;
  }

  #resetPrepassCounts(): void {
    this.#preparedNearFineCount = 0;
    this.#preparedNearNoDiscCount = 0;
    this.#preparedMidFineCount = 0;
    this.#preparedMidNoDiscCount = 0;
    this.#preparedMidLitOnlyCount = 0;
    this.#preparedCoarsePrepassCount = 0;
    this.#preparedCoarsePreNoDiscCount = 0;
    this.#preparedCoarseCount = 0;
  }

  async init(device: GPUDevice, ring: RingSpec): Promise<void> {
    this.destroy();
    const gen = ++this.#initGen;

    const layout = device.createBindGroupLayout({
      label: 'water',
      entries: [
        {
          binding: 0,
          visibility: GPU_STAGE_VERTEX | GPU_STAGE_FRAGMENT,
          buffer: { type: 'uniform' },
        },
        {
          binding: 1,
          visibility: GPU_STAGE_VERTEX | GPU_STAGE_FRAGMENT,
          buffer: { type: 'uniform' },
        },
        {
          binding: 2,
          visibility: GPU_STAGE_VERTEX,
          buffer: { type: 'read-only-storage' },
        },
        {
          binding: 3,
          visibility: GPU_STAGE_VERTEX,
          texture: { sampleType: 'unfilterable-float', viewDimension: '2d-array' },
        },
        {
          binding: 4,
          visibility: GPU_STAGE_VERTEX | GPU_STAGE_FRAGMENT,
          texture: { sampleType: 'float', viewDimension: '2d-array' },
        },
        {
          binding: 5,
          visibility: GPU_STAGE_VERTEX | GPU_STAGE_FRAGMENT,
          texture: { sampleType: 'float' },
        },
        {
          binding: 6,
          visibility: GPU_STAGE_VERTEX | GPU_STAGE_FRAGMENT,
          texture: { sampleType: 'float' },
        },
        { binding: 7, visibility: GPU_STAGE_FRAGMENT, texture: { sampleType: 'float' } },
        { binding: 8, visibility: GPU_STAGE_FRAGMENT, sampler: { type: 'filtering' } },
        { binding: 9, visibility: GPU_STAGE_FRAGMENT, texture: { sampleType: 'float' } },
        { binding: 10, visibility: GPU_STAGE_FRAGMENT, sampler: { type: 'filtering' } },
      ],
    });
    const depthLayout = device.createBindGroupLayout({
      label: 'water.depth',
      entries: [
        {
          binding: 0,
          visibility: GPU_STAGE_VERTEX | GPU_STAGE_FRAGMENT,
          texture: { sampleType: 'depth' },
        },
      ],
    });
    const underwaterLayout = device.createBindGroupLayout({
      label: 'water.underwater',
      entries: [
        { binding: 0, visibility: GPU_STAGE_FRAGMENT, buffer: { type: 'uniform' } },
        { binding: 1, visibility: GPU_STAGE_FRAGMENT, texture: { sampleType: 'depth' } },
      ],
    });

    const hasF16 = typeof device.features?.has === 'function' && device.features.has('shader-f16');
    const waterCode = hasF16 ? WATER_SHADER_F16_WGSL : WATER_SHADER_WGSL;
    const waterMod = device.createShaderModule({ label: 'water', code: waterCode });
    const uwMod = device.createShaderModule({
      label: 'water.underwater',
      code: UNDERWATER_FOG_WGSL,
    });
    const prepassPipelineLayout = device.createPipelineLayout({ bindGroupLayouts: [layout] });
    const litPipelineLayout = device.createPipelineLayout({
      bindGroupLayouts: [layout, depthLayout],
    });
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

    const initIsHero = QUALITY_LEVEL_OF[this.#quality] === 'hero';
    const initHasEmissive = this.#hasEmissiveLook();
    const initKey =
      (initIsHero ? 128 : 0) |
      (initHasEmissive ? 64 : 0) |
      (initIsHero ? 32 : 0) |
      (initIsHero ? 16 : 0) |
      8 |
      4 |
      2 |
      1;

    const litFragmentBase: GPUFragmentState = {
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
    };
    const litDescTemplate: GPURenderPipelineDescriptor = {
      label: 'water.lit',
      layout: litPipelineLayout,
      vertex: vertexState,
      fragment: litFragmentBase,
      primitive,
    };
    const litReadOnlyDepthDescTemplate: GPURenderPipelineDescriptor = {
      ...litDescTemplate,
      label: 'water.lit.readOnlyDepth',
      depthStencil: {
        format: SCENE_DEPTH_FORMAT,
        depthWriteEnabled: false,
        depthCompare: 'greater',
      },
    };
    const initLitConstants = {
      W_IS_HERO: initIsHero ? 1 : 0,
      W_HAS_EMISSIVE: initHasEmissive ? 1 : 0,
      W_HAS_SCENE_COPY: initIsHero ? 1 : 0,
      W_HAS_REFL: initIsHero ? 1 : 0,
      W_CAN_FLY: 1,
      W_HAS_MICRO: 1,
      W_HAS_ONEILL_LIT: 1,
      W_HAS_FAR_LIT: 1,
    };
    const litDesc: GPURenderPipelineDescriptor = {
      ...litDescTemplate,
      vertex: { ...vertexState, constants: { W_IS_HERO: initIsHero ? 1 : 0 } },
      fragment: {
        ...litFragmentBase,
        constants: { ...initLitConstants, W_HW_DEPTH: 0 },
      },
    };
    const litReadOnlyDepthDesc: GPURenderPipelineDescriptor = {
      ...litReadOnlyDepthDescTemplate,
      vertex: { ...vertexState, constants: { W_IS_HERO: initIsHero ? 1 : 0 } },
      fragment: {
        ...litFragmentBase,
        constants: { ...initLitConstants, W_HW_DEPTH: 1 },
      },
    };
    const prepassFragmentBase: GPUFragmentState = {
      module: waterMod,
      entryPoint: 'fsPrepass',
      targets: [
        { format: RENDER_TARGETS.waterDepth.format },
        { format: RENDER_TARGETS.waterSurface.format },
      ],
    };
    const prepassDescTemplate: GPURenderPipelineDescriptor = {
      label: 'water.prepass',
      layout: prepassPipelineLayout,
      vertex: { ...vertexState, entryPoint: 'vsPrepass', constants: { W_IS_HERO: 1 } },
      fragment: prepassFragmentBase,
      primitive: {
        topology: 'triangle-list',
        cullMode: 'back',
        frontFace: 'cw',
      },
      depthStencil: {
        format: SCENE_DEPTH_FORMAT,
        depthWriteEnabled: false,
        depthCompare: 'greater',
      },
    };
    const prepassHalfFragmentBase: GPUFragmentState = {
      ...prepassFragmentBase,
      entryPoint: 'fsPrepassHalf',
    };
    const prepassHalfDescTemplate: GPURenderPipelineDescriptor = {
      label: 'water.prepassHalf',
      layout: litPipelineLayout,
      vertex: prepassDescTemplate.vertex,
      fragment: prepassHalfFragmentBase,
      primitive: prepassDescTemplate.primitive,
    };
    const prepassDesc: GPURenderPipelineDescriptor = {
      ...prepassDescTemplate,
      fragment: {
        ...prepassFragmentBase,
        constants: {
          W_CAN_FLY: 1,
          W_HAS_MICRO: 1,
          W_HAS_ONEILL_PREPASS: 1,
          W_HAS_FAR_PREPASS: 1,
          W_PREPASS_DISCARD: 1,
        },
      },
    };
    const uwDesc: GPURenderPipelineDescriptor = {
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
    };

    const [pipeline, readOnlyDepthPipeline, prepassPipeline, uwPipes] =
      typeof device.createRenderPipelineAsync === 'function'
        ? await Promise.all([
            device.createRenderPipelineAsync(litDesc),
            device.createRenderPipelineAsync(litReadOnlyDepthDesc),
            device.createRenderPipelineAsync(prepassDesc),
            createSharedColorPipelines(device, uwDesc, () => gen !== this.#initGen),
          ])
        : [
            device.createRenderPipeline(litDesc),
            device.createRenderPipeline(litReadOnlyDepthDesc),
            device.createRenderPipeline(prepassDesc),
            await createSharedColorPipelines(device, uwDesc, () => gen !== this.#initGen),
          ];
    if (!uwPipes || gen !== this.#initGen) return;
    const underwaterPipeline = uwPipes.depthless;
    const underwaterReadOnlyDepthPipeline = uwPipes.readOnlyDepth;

    try {
      this.#device = device;
      this.#ring = ring;
      this.#layout = layout;
      this.#depthLayout = depthLayout;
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

      // Reuse terrain's shared 65x65 indexed grid mesh so tile spacing and borders stay identical,
      // plus a stride-4 16x16 coarse index buffer for distant/coarse wet tiles (#747).
      const mesh = buildTerrainGridMesh(TILE_QUADS);
      this.#indexCount = mesh.indexCount;
      this.#vertexBuffer = device.createBuffer({
        label: 'water.gridVertices',
        size: mesh.vertices.byteLength,
        usage: GPU_BUF_VERTEX | GPU_BUF_COPY_DST,
      });
      device.queue.writeBuffer(this.#vertexBuffer, 0, mesh.vertices);
      const idxBytes = Math.ceil(mesh.indices.byteLength / 4) * 4;
      this.#indexBuffer = device.createBuffer({
        label: 'water.gridIndices',
        size: idxBytes,
        usage: GPU_BUF_INDEX | GPU_BUF_COPY_DST,
      });
      device.queue.writeBuffer(this.#indexBuffer, 0, mesh.indices);

      const midIndices = buildTerrainCoarseIndices(TILE_QUADS, PREPASS_MID_WATER_GRID_STEP);
      this.#prepassMidIndexCount = midIndices.length;
      const midBytes = Math.ceil(midIndices.byteLength / 4) * 4;
      this.#prepassMidIndexBuffer = device.createBuffer({
        label: 'water.gridIndicesPrepassMid',
        size: midBytes,
        usage: GPU_BUF_INDEX | GPU_BUF_COPY_DST,
      });
      device.queue.writeBuffer(this.#prepassMidIndexBuffer, 0, midIndices);

      const coarseIndices = buildTerrainCoarseIndices(TILE_QUADS, COARSE_WATER_GRID_STEP);
      this.#coarseIndexCount = coarseIndices.length;
      const coarseBytes = Math.ceil(coarseIndices.byteLength / 4) * 4;
      this.#coarseIndexBuffer = device.createBuffer({
        label: 'water.gridIndicesCoarse',
        size: coarseBytes,
        usage: GPU_BUF_INDEX | GPU_BUF_COPY_DST,
      });
      device.queue.writeBuffer(this.#coarseIndexBuffer, 0, coarseIndices);

      this.#instanceBuffer = device.createBuffer({
        label: 'water.instances',
        size: MAX_WATER_DRAW_TILES * INSTANCE_BYTES,
        usage: GPU_BUF_STORAGE | GPU_BUF_COPY_DST,
      });
      this.#paramsBuffer = device.createBuffer({
        label: 'water.params',
        size: WATER_PARAMS_BYTES,
        usage: GPU_BUF_UNIFORM | GPU_BUF_COPY_DST,
      });
      this.#underwaterBuffer = device.createBuffer({
        label: 'water.underwaterParams',
        size: UNDERWATER_PARAMS_BYTES,
        usage: GPU_BUF_UNIFORM | GPU_BUF_COPY_DST,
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
        usage: GPU_TEX_BINDING | GPU_TEX_COPY_DST,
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
      const ripples = createWaterRippleTexture(device);
      this.#rippleTex = ripples.texture;
      this.#rippleView = ripples.view;
      this.#rippleSampler = ripples.sampler;
      this.#litPipelines.fill(null);
      this.#litReadOnlyDepthPipelines.fill(null);
      this.#litPending.fill(0);
      this.#litReadOnlyDepthPending.fill(0);
      this.#litPipelines[initKey] = pipeline;
      this.#litReadOnlyDepthPipelines[initKey] = readOnlyDepthPipeline;
      this.#litDescTemplate = litDescTemplate;
      this.#litReadOnlyDepthDescTemplate = litReadOnlyDepthDescTemplate;
      this.#litVertexBase = vertexState;
      this.#litFragmentBase = litFragmentBase;
      this.#pipeline = pipeline;
      this.#readOnlyDepthPipeline = readOnlyDepthPipeline;
      this.#prepassPipelines.fill(null);
      this.#prepassPending.fill(0);
      this.#prepassPipelines[30] = prepassPipeline;
      this.#prepassDescTemplate = prepassDescTemplate;
      this.#prepassFragmentBase = prepassFragmentBase;
      this.#prepassPipeline = prepassPipeline;
      this.#prepassHalfPipelines.fill(null);
      this.#prepassHalfPending.fill(0);
      this.#prepassHalfDescTemplate = prepassHalfDescTemplate;
      this.#prepassHalfFragmentBase = prepassHalfFragmentBase;
      this.#prepassHalfPipeline = null;
      this.#underwaterPipeline = underwaterPipeline;
      this.#underwaterReadOnlyDepthPipeline = underwaterReadOnlyDepthPipeline;
      this.#usingF16 = hasF16;
      this.#lastUsedF16 = hasF16;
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

  #drawBatches(
    pass: GPURenderPassEncoder,
    pipeline: GPURenderPipeline,
    depthBindGroup: GPUBindGroup | null,
  ): void {
    if (!this.#bindGroup || !this.#vertexBuffer || !this.#indexBuffer) return;
    pass.setPipeline(pipeline);
    pass.setBindGroup(0, this.#bindGroup);
    if (depthBindGroup) {
      pass.setBindGroup(1, depthBindGroup);
    }
    pass.setVertexBuffer(0, this.#vertexBuffer);
    const fineCount =
      this.#preparedNearFineCount + this.#preparedMidFineCount + this.#preparedMidLitOnlyCount;
    const coarseCount = this.#preparedCoarseCount;
    if (fineCount > 0) {
      pass.setIndexBuffer(this.#indexBuffer, 'uint16');
      pass.drawIndexed(this.#indexCount, fineCount, 0, 0, 0);
    }
    if (coarseCount > 0 && this.#coarseIndexBuffer) {
      pass.setIndexBuffer(this.#coarseIndexBuffer, 'uint16');
      pass.drawIndexed(this.#coarseIndexCount, coarseCount, 0, 0, fineCount);
    }
  }

  #drawPrepassGroup(
    pass: GPURenderPassEncoder,
    nearCount: number,
    nearFirst: number,
    midCount: number,
    midFirst: number,
    coarseCount: number,
    coarseFirst: number,
  ): void {
    if (!this.#indexBuffer) return;
    if (this.#prepassMidIndexBuffer) {
      if (nearCount > 0) {
        pass.setIndexBuffer(this.#indexBuffer, 'uint16');
        pass.drawIndexed(this.#indexCount, nearCount, 0, 0, nearFirst);
      }
      if (midCount > 0) {
        pass.setIndexBuffer(this.#prepassMidIndexBuffer, 'uint16');
        pass.drawIndexed(this.#prepassMidIndexCount, midCount, 0, 0, midFirst);
      }
    } else {
      if (nearCount > 0) {
        pass.setIndexBuffer(this.#indexBuffer, 'uint16');
        pass.drawIndexed(this.#indexCount, nearCount, 0, 0, nearFirst);
      }
      if (midCount > 0) {
        pass.setIndexBuffer(this.#indexBuffer, 'uint16');
        pass.drawIndexed(this.#indexCount, midCount, 0, 0, midFirst);
      }
    }
    if (coarseCount > 0 && this.#coarseIndexBuffer) {
      pass.setIndexBuffer(this.#coarseIndexBuffer, 'uint16');
      pass.drawIndexed(this.#coarseIndexCount, coarseCount, 0, 0, coarseFirst);
    }
  }

  #drawPrepassBatches(
    pass: GPURenderPassEncoder,
    noDiscPipeline: GPURenderPipeline | null,
    discPipeline: GPURenderPipeline | null,
    depthBindGroup: GPUBindGroup | null = null,
  ): void {
    if (!this.#bindGroup || !this.#vertexBuffer || !this.#indexBuffer) return;
    const nearFineCount = this.#preparedNearFineCount;
    const midFineCount = this.#preparedMidFineCount;
    const fineCount = nearFineCount + midFineCount + this.#preparedMidLitOnlyCount;
    const coarsePrepassCount = this.#preparedCoarsePrepassCount;

    const nearNoDisc = this.#preparedNearNoDiscCount;
    const midNoDisc = this.#preparedMidNoDiscCount;
    const coarseNoDisc = this.#preparedCoarsePreNoDiscCount;
    const nearDisc = nearFineCount - nearNoDisc;
    const midDisc = midFineCount - midNoDisc;
    const coarseDisc = coarsePrepassCount - coarseNoDisc;

    const hasNoDisc = noDiscPipeline !== null && nearNoDisc + midNoDisc + coarseNoDisc > 0;
    const hasDisc = discPipeline !== null && nearDisc + midDisc + coarseDisc > 0;
    if (!hasNoDisc && !hasDisc) return;

    let lastPipe: GPURenderPipeline | null = null;
    if (hasNoDisc && noDiscPipeline) {
      pass.setPipeline(noDiscPipeline);
      pass.setBindGroup(0, this.#bindGroup);
      if (depthBindGroup) {
        pass.setBindGroup(1, depthBindGroup);
      }
      pass.setVertexBuffer(0, this.#vertexBuffer);
      lastPipe = noDiscPipeline;
      this.#drawPrepassGroup(
        pass,
        nearNoDisc,
        0,
        midNoDisc,
        nearFineCount,
        coarseNoDisc,
        fineCount,
      );
    }
    if (hasDisc && discPipeline) {
      if (discPipeline !== lastPipe) {
        pass.setPipeline(discPipeline);
        if (lastPipe === null) {
          pass.setBindGroup(0, this.#bindGroup);
          if (depthBindGroup) {
            pass.setBindGroup(1, depthBindGroup);
          }
          pass.setVertexBuffer(0, this.#vertexBuffer);
        }
      }
      this.#drawPrepassGroup(
        pass,
        nearDisc,
        nearNoDisc,
        midDisc,
        nearFineCount + midNoDisc,
        coarseDisc,
        fineCount + coarseNoDisc,
      );
    }
  }

  get hasPrepassWork(): boolean {
    return this.#prepassEnabled;
  }

  /** True once the soft-depth half-res prepass pipeline is compiled and ready (#4722). */
  get prepassHalfResReady(): boolean {
    return this.#prepassHalfPipeline !== null;
  }

  preparePrepass(baseCtx: FrameContext): void {
    const ctx = baseCtx as WaterFrameContext;
    const device = this.#device;
    if (!device || !this.#prepassPipeline || !this.#vertexBuffer || !this.#indexBuffer) {
      this.#preparedFrameSeq = -1;
      this.#preparedDrawCount = 0;
      this.#resetPrepassCounts();
      this.#prepassEnabled = false;
      return;
    }
    const drawCount = this.#prepareFrame(device, ctx);
    this.#preparedFrameSeq = ctx.frameSeq !== undefined ? ctx.frameSeq : -2;
    this.#preparedDrawCount = drawCount;
    // waterDepth/waterSurface are only consumed by hero-tier SSR (ReflectionsPass); skip opening
    // the full-res prepass.waterSurface pass on laptop tier or when reflections are disabled (#794).
    const needsWaterSurfacePrepass =
      QUALITY_LEVEL_OF[ctx.quality] === 'hero' &&
      (ctx.passes === undefined || findReflectionsPass(ctx.passes) !== null);
    const prepassDrawCount =
      this.#preparedNearFineCount + this.#preparedMidFineCount + this.#preparedCoarsePrepassCount;
    this.#prepassEnabled = drawCount > 0 && prepassDrawCount > 0 && needsWaterSurfacePrepass;
    if (this.#prepassEnabled && !this.#prepassHalfPipeline) {
      const iw = ctx.targets?.internalWidth ?? ctx.width ?? 0;
      if (
        hasHalfResPrepassHost(ctx.passes) &&
        ctx.depthView !== undefined &&
        Number.isFinite(iw) &&
        iw >= PREPASS_HALF_RES_MIN_WIDTH
      ) {
        const compiled = this.#resolvePrepassVariant(
          device,
          this.#prepassHalfPipelines,
          this.#prepassHalfPending,
          this.#prepassHalfDescTemplate,
          this.#prepassHalfFragmentBase,
          null,
          true,
          true,
          true,
          true,
          false,
        );
        if (compiled) {
          this.#prepassHalfPipeline = compiled;
        }
      }
    }
  }

  prepass(baseCtx: FrameContext, pass: GPURenderPassEncoder): void {
    const ctx = baseCtx as WaterFrameContext;
    const device = this.#device;
    const prepassPipeline = this.#prepassPipeline;
    if (!device || !prepassPipeline || !this.#vertexBuffer || !this.#indexBuffer) return;
    const seq = ctx.frameSeq;
    const reused =
      (seq !== undefined && this.#preparedFrameSeq === seq) ||
      (seq === undefined && this.#preparedFrameSeq === -2);
    const drawCount = reused ? this.#preparedDrawCount : this.#prepareFrame(device, ctx);
    if (!reused) {
      this.#preparedFrameSeq = seq !== undefined ? seq : -2;
      this.#preparedDrawCount = drawCount;
    }
    if (drawCount === 0 || !this.#bindGroup) return;
    const useSoftDepth = ctx.waterPrepassHalfRes === true && ctx.depthView !== undefined;
    let depthBg: GPUBindGroup | null = null;
    if (useSoftDepth) {
      this.#ensureDepthBindGroup(device, ctx.depthView);
      depthBg = this.#depthBindGroup;
      if (!depthBg) return;
    }
    const noDiscCount =
      this.#preparedNearNoDiscCount +
      this.#preparedMidNoDiscCount +
      this.#preparedCoarsePreNoDiscCount;
    const totalPrepass =
      this.#preparedNearFineCount + this.#preparedMidFineCount + this.#preparedCoarsePrepassCount;
    const discCount = totalPrepass - noDiscCount;
    const resolvePipe = (noDisc: boolean) =>
      useSoftDepth
        ? this.#resolveHalfPrepassPipeline(
            device,
            this.#preparedCanFly,
            this.#preparedHasMicro,
            this.#preparedHasOneill,
            this.#preparedHasFarFade,
            noDisc,
          )
        : (this.#resolvePrepassPipeline(
            device,
            this.#preparedCanFly,
            this.#preparedHasMicro,
            this.#preparedHasOneill,
            this.#preparedHasFarFade,
            noDisc,
          ) ?? prepassPipeline);
    const noDiscPipe = noDiscCount > 0 ? resolvePipe(true) : null;
    const discPipe = discCount > 0 ? resolvePipe(false) : null;
    this.#drawPrepassBatches(pass, noDiscPipe, discPipe, depthBg);
  }

  encode(baseCtx: FrameContext): void {
    const ctx = baseCtx as WaterFrameContext;
    const device = this.#device;
    const pipeline = this.#pipeline;
    if (!device || !pipeline || !this.#vertexBuffer || !this.#indexBuffer || !ctx.frameUniforms) {
      return;
    }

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
    const sharedObj = ctx.sharedColorPass;
    this.#lastDrawn = drawCount;
    if (drawCount > 0 && this.#bindGroup) {
      this.#ensureDepthBindGroup(device, ctx.depthView);
      if (this.#depthBindGroup) {
        const p = this.#paramsData;
        const em0 = p[12] ?? 0;
        const em1 = p[13] ?? 0;
        const em2 = p[14] ?? 0;
        const isHero = (p[18] ?? 0) > 0.5;
        const hasEmissive = em0 * em0 + em1 * em1 + em2 * em2 > 1e-8;
        const hasSceneCopy = (p[19] ?? 0) > 0.5;
        const hasRefl = (p[23] ?? 0) > 0.5;
        const useHwDepth =
          sharedObj !== undefined
            ? Boolean(sharedObj.hasDepth && sharedObj.hasReadOnlyDepth)
            : Boolean(ctx.depthView && this.#readOnlyDepthPipeline);
        const litDepthless = !useHwDepth
          ? (this.#resolveLitPipeline(
              device,
              isHero,
              hasEmissive,
              hasSceneCopy,
              hasRefl,
              this.#preparedCanFly,
              this.#preparedHasMicro,
              this.#preparedHasOneill,
              this.#preparedHasFarFade,
              false,
            ) ?? pipeline)
          : pipeline;
        const litReadOnlyDepth = useHwDepth
          ? (this.#resolveLitPipeline(
              device,
              isHero,
              hasEmissive,
              hasSceneCopy,
              hasRefl,
              this.#preparedCanFly,
              this.#preparedHasMicro,
              this.#preparedHasOneill,
              this.#preparedHasFarFade,
              true,
            ) ?? this.#readOnlyDepthPipeline)
          : this.#readOnlyDepthPipeline;
        const sharedLitPipe = resolveSharedColorPipeline(sharedObj, litDepthless, litReadOnlyDepth);
        if (sharedObj && sharedLitPipe) {
          applySharedColorViewport(
            sharedObj.encoder,
            ctx.targets?.internalWidth,
            ctx.targets?.internalHeight,
            ctx.width,
            ctx.height,
          );
          this.#drawBatches(sharedObj.encoder, sharedLitPipe, this.#depthBindGroup);
        } else if (ctx.colorView && ctx.encoder) {
          const standaloneHwDepth = Boolean(ctx.depthView && litReadOnlyDepth);
          let pass: GPURenderPassEncoder | null = null;
          try {
            this.#colorAttachment.view = ctx.colorView;
            if (standaloneHwDepth) {
              this.#depthReadOnlyAttachment.view = ctx.depthView;
              pass = ctx.encoder.beginRenderPass(this.#passDescHwDepth);
            } else {
              pass = ctx.encoder.beginRenderPass(this.#passDesc);
            }
            applySharedColorViewport(
              pass,
              ctx.targets?.internalWidth,
              ctx.targets?.internalHeight,
              ctx.width,
              ctx.height,
            );
            this.#drawBatches(
              pass,
              standaloneHwDepth && litReadOnlyDepth ? litReadOnlyDepth : litDepthless,
              this.#depthBindGroup,
            );
          } finally {
            try {
              pass?.end();
            } finally {
              const none = undefined as unknown as GPUTextureView;
              this.#colorAttachment.view = none;
              this.#depthReadOnlyAttachment.view = none;
            }
          }
        }
      }
    }

    // Underwater fog + tint overlay when camera is submerged below resident water surface.
    // On O'Neill Option B banded cylinders (explicit or defaulted `oneill-banded-v1`), transparent
    // window strips have no water body.
    const uwOneillPairs = waterOneillBandPairCount(ctx.ring);
    const uwOneillRing = windowBandPairCount(ctx.ring) > 0 ? ctx.ring : DEFAULT_BANDED_STRIP;
    const camInOneillWindow =
      uwOneillPairs > 0 &&
      Number.isFinite(ctx.ring.circumferenceM) &&
      ctx.ring.circumferenceM > 0 &&
      isOneillWindowStrip(
        uwOneillRing,
        ringFraction(ctx.view.ts0, ctx.view.s, ctx.ring.circumferenceM),
      );
    const rawSubDepth =
      this.#explicitUnderwaterDepthM !== null
        ? this.#explicitUnderwaterDepthM
        : camInOneillWindow
          ? 0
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
        const sharedUwPipe = resolveSharedColorPipeline(
          sharedObj,
          this.#underwaterPipeline,
          this.#underwaterReadOnlyDepthPipeline,
        );
        if (sharedObj && sharedUwPipe) {
          applySharedColorViewport(
            sharedObj.encoder,
            ctx.targets?.internalWidth,
            ctx.targets?.internalHeight,
            ctx.width,
            ctx.height,
          );
          sharedObj.encoder.setPipeline(sharedUwPipe);
          sharedObj.encoder.setBindGroup(0, this.#uwBindGroup);
          sharedObj.encoder.draw(3);
        } else if (ctx.colorView && ctx.encoder) {
          let uwPass: GPURenderPassEncoder | null = null;
          try {
            this.#uwColorAttachment.view = ctx.colorView;
            uwPass = ctx.encoder.beginRenderPass(this.#uwPassDesc);
            applySharedColorViewport(
              uwPass,
              ctx.targets?.internalWidth,
              ctx.targets?.internalHeight,
              ctx.width,
              ctx.height,
            );
            uwPass.setPipeline(this.#underwaterPipeline);
            uwPass.setBindGroup(0, this.#uwBindGroup);
            uwPass.draw(3);
          } finally {
            try {
              uwPass?.end();
            } finally {
              this.#uwColorAttachment.view = undefined as unknown as GPUTextureView;
            }
          }
        }
      }
    }
  }

  #hasEmissiveLook(): boolean {
    const e = this.#look.emissiveRGB;
    const r = Number.isFinite(e[0]) ? Math.max(0, e[0]) : 0;
    const g = Number.isFinite(e[1]) ? Math.max(0, e[1]) : 0;
    const b = Number.isFinite(e[2]) ? Math.max(0, e[2]) : 0;
    return r * r + g * g + b * b > 1e-8;
  }

  #resolvePipelineVariant(
    device: GPUDevice,
    cache: (GPURenderPipeline | null)[],
    pending: Uint8Array,
    key: number,
    fallbackKey: number,
    baseFallback: GPURenderPipeline | null,
    makeDesc: () => GPURenderPipelineDescriptor | null,
  ): GPURenderPipeline | null {
    const cached = cache[key];
    if (cached) return cached;
    const fallback = cache[fallbackKey] ?? baseFallback;
    if (pending[key]) return fallback;
    const desc = makeDesc();
    if (!desc) return fallback;
    if (typeof device.createRenderPipelineAsync === 'function') {
      pending[key] = 1;
      const gen = this.#initGen;
      const p = device
        .createRenderPipelineAsync(desc)
        .then(
          (compiled) => {
            pending[key] = 0;
            if (this.#initGen === gen && this.#device === device) {
              cache[key] = compiled;
            }
          },
          () => {
            pending[key] = 0;
          },
        )
        .finally(() => {
          this.#pendingSpecialized.delete(p);
        });
      this.#pendingSpecialized.add(p);
      return fallback;
    }
    if (typeof device.createRenderPipeline !== 'function') return fallback;
    try {
      const compiled = device.createRenderPipeline(desc);
      cache[key] = compiled;
      return compiled;
    } catch {
      return fallback;
    }
  }

  #resolveLitPipeline(
    device: GPUDevice,
    isHero: boolean,
    hasEmissive: boolean,
    hasSceneCopy: boolean,
    hasRefl: boolean,
    canFly: boolean,
    hasMicro: boolean,
    hasOneill: boolean,
    hasFarFade: boolean,
    hwDepth: boolean,
  ): GPURenderPipeline | null {
    const key =
      (isHero ? 128 : 0) |
      (hasEmissive ? 64 : 0) |
      (hasSceneCopy ? 32 : 0) |
      (hasRefl ? 16 : 0) |
      (canFly ? 8 : 0) |
      (hasMicro ? 4 : 0) |
      (hasOneill ? 2 : 0) |
      (hasFarFade ? 1 : 0);
    return this.#resolvePipelineVariant(
      device,
      hwDepth ? this.#litReadOnlyDepthPipelines : this.#litPipelines,
      hwDepth ? this.#litReadOnlyDepthPending : this.#litPending,
      key,
      key | 15,
      hwDepth ? this.#readOnlyDepthPipeline : this.#pipeline,
      () => {
        const tpl = hwDepth ? this.#litReadOnlyDepthDescTemplate : this.#litDescTemplate;
        const vBase = this.#litVertexBase;
        const fBase = this.#litFragmentBase;
        if (!tpl || !vBase || !fBase) return null;
        return {
          ...tpl,
          vertex: { ...vBase, constants: { W_IS_HERO: isHero ? 1 : 0 } },
          fragment: {
            ...fBase,
            constants: {
              W_IS_HERO: isHero ? 1 : 0,
              W_HAS_EMISSIVE: hasEmissive ? 1 : 0,
              W_HAS_SCENE_COPY: hasSceneCopy ? 1 : 0,
              W_HAS_REFL: hasRefl ? 1 : 0,
              W_CAN_FLY: canFly ? 1 : 0,
              W_HAS_MICRO: hasMicro ? 1 : 0,
              W_HW_DEPTH: hwDepth ? 1 : 0,
              W_HAS_ONEILL_LIT: hasOneill ? 1 : 0,
              W_HAS_FAR_LIT: hasFarFade ? 1 : 0,
            },
          },
        };
      },
    );
  }

  #resolvePrepassVariant(
    device: GPUDevice,
    cache: (GPURenderPipeline | null)[],
    pending: Uint8Array,
    tpl: GPURenderPipelineDescriptor | null,
    fBase: GPUFragmentState | null,
    baseFallback: GPURenderPipeline | null,
    canFly: boolean,
    hasMicro: boolean,
    hasOneill: boolean,
    hasFarFade: boolean,
    noDiscard: boolean,
  ): GPURenderPipeline | null {
    const key =
      (canFly ? 16 : 0) |
      (hasMicro ? 8 : 0) |
      (hasOneill ? 4 : 0) |
      (hasFarFade ? 2 : 0) |
      (noDiscard ? 1 : 0);
    return this.#resolvePipelineVariant(device, cache, pending, key, 30, baseFallback, () => {
      if (!tpl || !fBase) return null;
      return {
        ...tpl,
        fragment: {
          ...fBase,
          constants: {
            W_CAN_FLY: canFly ? 1 : 0,
            W_HAS_MICRO: hasMicro ? 1 : 0,
            W_HAS_ONEILL_PREPASS: hasOneill ? 1 : 0,
            W_HAS_FAR_PREPASS: hasFarFade ? 1 : 0,
            W_PREPASS_DISCARD: noDiscard ? 0 : 1,
          },
        },
      };
    });
  }

  #resolvePrepassPipeline(
    device: GPUDevice,
    canFly: boolean,
    hasMicro: boolean,
    hasOneill: boolean,
    hasFarFade: boolean,
    noDiscard: boolean,
  ): GPURenderPipeline | null {
    return this.#resolvePrepassVariant(
      device,
      this.#prepassPipelines,
      this.#prepassPending,
      this.#prepassDescTemplate,
      this.#prepassFragmentBase,
      this.#prepassPipeline,
      canFly,
      hasMicro,
      hasOneill,
      hasFarFade,
      noDiscard,
    );
  }

  #resolveHalfPrepassPipeline(
    device: GPUDevice,
    canFly: boolean,
    hasMicro: boolean,
    hasOneill: boolean,
    hasFarFade: boolean,
    noDiscard: boolean,
  ): GPURenderPipeline | null {
    return this.#resolvePrepassVariant(
      device,
      this.#prepassHalfPipelines,
      this.#prepassHalfPending,
      this.#prepassHalfDescTemplate,
      this.#prepassHalfFragmentBase,
      this.#prepassHalfPipeline,
      canFly,
      hasMicro,
      hasOneill,
      hasFarFade,
      noDiscard,
    );
  }

  #refreshBindings(
    device: GPUDevice,
    ctx: WaterFrameContext,
    cache: GpuWaterTileCache,
    syncHasSceneCopy: boolean,
  ): boolean {
    const reflPass = findReflectionsPass(ctx.passes);
    const realSceneCopy = ctx.sceneCopyView ?? ctx.targets?.views?.sceneCopy;
    const realReflection =
      ctx.reflectionView ?? reflPass?.reflectionView ?? ctx.targets?.views?.reflection;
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
      const nextHasReflection = realReflection ? 1 : 0;
      if (this.#paramsData[19] !== nextHasSceneCopy || this.#paramsData[23] !== nextHasReflection) {
        this.#paramsData[19] = nextHasSceneCopy;
        this.#paramsData[23] = nextHasReflection;
        device.queue.writeBuffer(this.#paramsBuffer, 0, this.#paramsData);
        this.#lastUploadedParams.set(this.#paramsData);
        this.#paramsUploaded = true;
        this.#lastUploadedBytes = WATER_PARAMS_BYTES;
      }
    }
    return true;
  }

  #prepareFrame(device: GPUDevice, ctx: WaterFrameContext): number {
    const cache = this.#cache;
    const instanceBuf = this.#instanceBuffer;
    const paramsBuf = this.#paramsBuffer;
    if (!cache || !instanceBuf || !paramsBuf) return 0;

    cache.flushRetired();
    if (this.#quality !== ctx.quality) {
      this.#quality = ctx.quality;
      if (this.#capacityOverride === undefined) {
        const maxLayers = device.limits?.maxTextureArrayLayers ?? 256;
        const desiredCap = waterCacheCapacity(ctx.quality, maxLayers);
        if (desiredCap > cache.capacity) {
          cache.resize(desiredCap);
        }
      }
    }
    const resident = cache.resident;
    if (resident.length === 0) {
      this.#resetPrepassCounts();
      return 0;
    }

    const C = ctx.ring.circumferenceM;
    if (
      !Number.isFinite(C) ||
      !(C > 0) ||
      !Number.isFinite(ctx.origin.absS) ||
      !Number.isFinite(ctx.origin.u)
    ) {
      this.#resetPrepassCounts();
      return 0;
    }

    const origX = floorMod(ctx.origin.absS, C);
    const origTs0 = Math.floor(origX / TILE_BASE_M);
    const origS = origX - origTs0 * TILE_BASE_M;
    const origU = ctx.origin.u;

    const view = ctx.view;
    const hasView =
      view !== undefined &&
      Number.isFinite(view.ts0) &&
      Number.isFinite(view.s) &&
      Number.isFinite(view.u) &&
      Number.isFinite(view.yaw) &&
      Number.isFinite(view.pitch) &&
      Number.isFinite(view.fovRad);
    const camTs0 = hasView ? view.ts0 : origTs0;
    const camS = hasView ? view.s : origS;
    const camU = hasView ? view.u : origU;
    const hasCamH = hasView && Number.isFinite(view.h);
    const camH = hasCamH ? view.h : 0;
    const R =
      Number.isFinite(ctx.ring.radiusM) && ctx.ring.radiusM > 1000 ? ctx.ring.radiusM : 1000;

    // 3D frustum wedge planes matching terrain/select.ts (+ wave/curvature safety pad).
    let wedgeActive = false;
    let cy = 1;
    let sy = 0;
    let lAx = 0;
    let lAy = 0;
    let rAx = 0;
    let rAy = 0;
    let nearLimit = 0;
    let botFwd = 1;
    let botZ = 1;
    let topFwd = 1;
    let topZ = -1;
    if (hasView) {
      cy = Math.cos(view.yaw);
      sy = Math.sin(view.yaw);
      const cp = Math.cos(view.pitch);
      const sp = Math.sin(view.pitch);
      const aspect =
        Number.isFinite(ctx.width) && Number.isFinite(ctx.height) && ctx.height > 0
          ? Math.max(0.1, ctx.width / ctx.height)
          : 16 / 9;
      const clampedFov = Math.min(Math.PI - 0.1, Math.max(0.1, view.fovRad));
      const f = 1 / Math.tan(clampedFov * 0.5);
      const denom = cp - Math.abs(sp) / f;
      if (denom > 1e-4) {
        wedgeActive = true;
        const rx = -sy;
        const ry = cy;
        // Match terrain/select.ts wedge (+0.02 angular slop + 4 m wave pad <= 300 m) instead of
        // widening distant water bounds by +0.15 * dist beyond the terrain frustum.
        // Plane equation `hFwd +/- df * hRight >= 0` allows `|hRight| / hFwd <= 1 / df`.
        const df = 1 / (aspect / (denom * f) + 0.02);
        lAx = cy + df * rx;
        lAy = sy + df * ry;
        rAx = cy - df * rx;
        rAy = sy - df * ry;
        nearLimit = denom * NEAR_M - 8;
        botFwd = cp - f * sp;
        botZ = sp + f * cp;
        topFwd = cp + f * sp;
        topZ = sp - f * cp;
      }
    }

    // Add origin-to-camera safety margin when ctx.view is absent; exact camera bounds when present.
    const farMax = this.#farFadeEndM + (hasView ? 8 : 1064);
    const farMaxSq = farMax * farMax;
    const coarseDistSq = COARSE_WATER_DIST_M * COARSE_WATER_DIST_M;
    const coarseShoreDistSq = COARSE_WATER_SHORELINE_DIST_M * COARSE_WATER_SHORELINE_DIST_M;
    const prepassMidDistSq = PREPASS_MID_WATER_DIST_M * PREPASS_MID_WATER_DIST_M;
    const prepassMaxDistSq = PREPASS_WATER_MAX_DIST_M * PREPASS_WATER_MAX_DIST_M;
    const terrainSource =
      hasView && hasCamH && R >= 10_000 ? findTerrainTileSource(ctx.passes) : null;
    const camAbsS = camTs0 * TILE_BASE_M + camS;
    const oneillBandPairs = waterOneillBandPairCount(ctx.ring);
    const hasCoarseMesh = this.#coarseIndexBuffer !== null && this.#coarseIndexCount > 0;
    const out = this.#instanceData;
    const nearDiscOut = this.#nearDiscData;
    const midOut = this.#midInstanceData;
    const midDiscOut = this.#midDiscData;
    const midLitOut = this.#midLitOnlyData;
    const coarsePreOut = this.#coarsePrepassData;
    const coarsePreDiscOut = this.#coarsePreDiscData;
    const coarseOut = this.#coarseInstanceData;
    const farStartSq = this.#farFadeStartM > 0 ? this.#farFadeStartM * this.#farFadeStartM : 0;
    let needFarFadePrepass = this.#farFadeStartM <= 0;
    let nearNoDiscCount = 0;
    let nearDiscCount = 0;
    let midNoDiscCount = 0;
    let midDiscCount = 0;
    let midLitOnlyCount = 0;
    let coarsePreNoDiscCount = 0;
    let coarsePreDiscCount = 0;
    let coarseLitOnlyCount = 0;
    let minDrawnDist3DSq = Number.POSITIVE_INFINITY;
    let minDrawnSurfaceM = Number.POSITIVE_INFINITY;
    this.#preparedCanFly = true;
    this.#preparedHasMicro = true;
    this.#preparedHasOneill = oneillBandPairs > 0;

    for (
      let i = 0;
      i < resident.length &&
      nearNoDiscCount +
        nearDiscCount +
        midNoDiscCount +
        midDiscCount +
        midLitOnlyCount +
        coarsePreNoDiscCount +
        coarsePreDiscCount +
        coarseLitOnlyCount <
        MAX_WATER_DRAW_TILES;
      i++
    ) {
      const slot = resident[i] as ResidentWaterTile;
      // Skip coarse parents superseded by all four finer (wet or confirmed dry) child quadrants
      // to eliminate multi-LOD alpha-blended water overdraw on both prepass and lit passes.
      if (slot.coveredByChildren) continue;
      const k = slot.key;
      if (k.level > 0 && cache.hasAllChildren(k, C)) continue;
      const edgeM = tileEdgeM(k.level);
      const scale0 = 1 << k.level;
      const tileTs0 = k.ts * scale0;
      const centerTs0 = k.level === 0 ? tileTs0 : tileTs0 + (scale0 >> 1);
      const centerS = k.level === 0 ? TILE_BASE_M * 0.5 : 0;

      const camDsCenter = hasView
        ? deltaAlong(camTs0, camS, centerTs0, centerS, C)
        : deltaAlong(origTs0, origS, centerTs0, centerS, C);
      const halfEdge = edgeM * 0.5;
      const camDs0Tile = camDsCenter - halfEdge;
      const camDu0Tile = k.tu * edgeM - camU;
      const camDs0 = camDs0Tile + slot.wetS0Frac * edgeM;
      const camDs1 = camDs0Tile + slot.wetS1Frac * edgeM;
      const camDu0 = camDu0Tile + slot.wetU0Frac * edgeM;
      const camDu1 = camDu0Tile + slot.wetU1Frac * edgeM;
      const nearS = camDs0 > 0 ? camDs0 : Math.min(camDs1, 0);
      const nearU = camDu0 > 0 ? camDu0 : Math.min(camDu1, 0);
      const nearDistSq = nearS * nearS + nearU * nearU;
      if (nearDistSq > farMaxSq) continue;
      if (
        oneillBandPairs > 0 &&
        isWaterSpanStrictlyInOneillWindow(camAbsS, camDs0, camDs1, C, oneillBandPairs)
      ) {
        continue;
      }

      if (wedgeActive && Math.max(Math.abs(camDs0), Math.abs(camDs1)) < 0.45 * Math.PI * R) {
        const spanTheta = Math.abs(camDs1 - camDs0) / R;
        const wavePad = nearDistSq <= 300 * 300 ? 4 : 0;
        const sagitta =
          (spanTheta > 0.02 ? R * (1 - Math.cos(0.5 * Math.min(spanTheta, Math.PI))) : 0) + wavePad;
        const maxFwd =
          (cy >= 0 ? camDs1 : camDs0) * cy + (sy >= 0 ? camDu1 : camDu0) * sy + sagitta;
        const minFwd =
          (cy >= 0 ? camDs0 : camDs1) * cy + (sy >= 0 ? camDu0 : camDu1) * sy - sagitta;
        if (hasCamH) {
          const absDsMin =
            camDs0 <= 0 && camDs1 >= 0 ? 0 : Math.min(Math.abs(camDs0), Math.abs(camDs1));
          const absDsMax = Math.max(Math.abs(camDs0), Math.abs(camDs1));
          let minCurv: number;
          let maxCurv: number;
          if (absDsMax >= Math.PI * R) {
            minCurv = Math.min(0, 2 * (R - slot.maxSurfaceM));
            maxCurv = Math.max(0, 2 * (R - slot.minSurfaceM));
          } else {
            const sHalfMin = Math.sin((0.5 * absDsMin) / R);
            const sHalfMax = Math.sin((0.5 * absDsMax) / R);
            const cA = (R - slot.maxSurfaceM) * (2 * sHalfMin * sHalfMin);
            const cB = (R - slot.minSurfaceM) * (2 * sHalfMax * sHalfMax);
            minCurv = Math.min(cA, cB);
            maxCurv = Math.max(cA, cB);
          }
          const dhMin = slot.minSurfaceM - 3 - sagitta - camH + minCurv;
          const dhMax = slot.maxSurfaceM + 3 + sagitta - camH + maxCurv;
          const maxBot =
            (botFwd >= 0 ? maxFwd : minFwd) * botFwd + (botZ >= 0 ? dhMax : dhMin) * botZ;
          if (maxBot < 0) continue;
          const maxTop =
            (topFwd >= 0 ? maxFwd : minFwd) * topFwd + (topZ >= 0 ? dhMax : dhMin) * topZ;
          if (maxTop < 0) continue;
        }
        const safeR = 24;
        if (nearDistSq > safeR * safeR) {
          if (maxFwd < nearLimit) continue;
          const maxL =
            (lAx >= 0 ? camDs1 : camDs0) * lAx + (lAy >= 0 ? camDu1 : camDu0) * lAy + sagitta;
          if (maxL < 0) continue;
          const maxR =
            (rAx >= 0 ? camDs1 : camDs0) * rAx + (rAy >= 0 ? camDu1 : camDu0) * rAy + sagitta;
          if (maxR < 0) continue;
        }
      }
      if (
        terrainSource &&
        nearDistSq > 16 * 16 &&
        this.#isOccludedByTerrain(
          terrainSource,
          C,
          R,
          camAbsS,
          camU,
          camH,
          camDs0,
          camDs1,
          camDu0,
          camDu1,
          slot.maxSurfaceM,
          wedgeActive,
          lAx,
          lAy,
          rAx,
          rAy,
        )
      ) {
        continue;
      }

      cache.touchSlot(slot);

      const dsCenter = hasView ? deltaAlong(origTs0, origS, centerTs0, centerS, C) : camDsCenter;
      // Keep mixed shoreline tiles <= 3500 m at level <= 4 on the exact 64x64 mesh so coastlines
      // stay smooth; fully-wet open water and very distant coarse shoreline tiles use stride-4 (#736, #1049).
      const useCoarse =
        hasCoarseMesh &&
        ((slot.wetCount >= WATER_SAMPLE_COUNT &&
          (k.level >= COARSE_WATER_MIN_LEVEL || nearDistSq >= coarseDistSq)) ||
          ((k.level >= COARSE_WATER_SHORELINE_MIN_LEVEL || nearDistSq >= coarseShoreDistSq) &&
            (slot.flatSurface || slot.wetCount >= WATER_SAMPLE_COUNT * 0.25)));
      const usePrepassMid = !useCoarse && nearDistSq >= prepassMidDistSq;
      const minDh =
        hasView && hasCamH && Number.isFinite(slot.minSurfaceM) && Number.isFinite(slot.maxSurfaceM)
          ? camH > slot.maxSurfaceM
            ? camH - slot.maxSurfaceM
            : camH < slot.minSurfaceM
              ? slot.minSurfaceM - camH
              : 0
          : 0;
      const nearDist3DSq = nearDistSq + minDh * minDh;
      if (nearDist3DSq < minDrawnDist3DSq) {
        minDrawnDist3DSq = nearDist3DSq;
      }
      if (Number.isFinite(slot.minSurfaceM) && slot.minSurfaceM < minDrawnSurfaceM) {
        minDrawnSurfaceM = slot.minSurfaceM;
      }
      const inPrepassRange = nearDist3DSq <= prepassMaxDistSq;
      let noDiscardTile = false;
      if (inPrepassRange) {
        const farCornerS = Math.max(Math.abs(camDs0), Math.abs(camDs1));
        const farCornerU = Math.max(Math.abs(camDu0), Math.abs(camDu1));
        const withinFarStart =
          farStartSq > 0 && farCornerS * farCornerS + farCornerU * farCornerU <= farStartSq;
        if (!withinFarStart) {
          needFarFadePrepass = true;
        }
        noDiscardTile = oneillBandPairs === 0 && withinFarStart && slot.allPositiveDepth;
      }
      let dst: Float32Array;
      let idx: number;
      if (useCoarse) {
        if (inPrepassRange) {
          if (noDiscardTile) {
            dst = coarsePreOut;
            idx = coarsePreNoDiscCount++;
          } else {
            dst = coarsePreDiscOut;
            idx = coarsePreDiscCount++;
          }
        } else {
          dst = coarseOut;
          idx = coarseLitOnlyCount++;
        }
      } else if (!inPrepassRange) {
        dst = midLitOut;
        idx = midLitOnlyCount++;
      } else if (usePrepassMid) {
        if (noDiscardTile) {
          dst = midOut;
          idx = midNoDiscCount++;
        } else {
          dst = midDiscOut;
          idx = midDiscCount++;
        }
      } else if (noDiscardTile) {
        dst = out;
        idx = nearNoDiscCount++;
      } else {
        dst = nearDiscOut;
        idx = nearDiscCount++;
      }
      const o = idx * INSTANCE_FLOATS;
      dst[o] = dsCenter - halfEdge;
      dst[o + 1] = k.tu * edgeM - origU;
      dst[o + 2] = edgeM;
      dst[o + 3] = slot.layer;
      dst[o + 4] = floorMod(tileTs0, 64) * TILE_BASE_M;
      dst[o + 5] = floorMod(k.tu * scale0, 64) * TILE_BASE_M;
      dst[o + 6] = slot.dominantKind;
      dst[o + 7] = edgeM / (useCoarse ? TILE_QUADS / COARSE_WATER_GRID_STEP : TILE_QUADS);
    }

    const nearFineCount = nearNoDiscCount + nearDiscCount;
    const midFineCount = midNoDiscCount + midDiscCount;
    const fineCount = nearFineCount + midFineCount + midLitOnlyCount;
    const coarsePrepassCount = coarsePreNoDiscCount + coarsePreDiscCount;
    const coarseCount = coarsePrepassCount + coarseLitOnlyCount;
    const drawCount = fineCount + coarseCount;
    this.#preparedNearFineCount = nearFineCount;
    this.#preparedNearNoDiscCount = nearNoDiscCount;
    this.#preparedMidFineCount = midFineCount;
    this.#preparedMidNoDiscCount = midNoDiscCount;
    this.#preparedMidLitOnlyCount = midLitOnlyCount;
    this.#preparedCoarsePrepassCount = coarsePrepassCount;
    this.#preparedCoarsePreNoDiscCount = coarsePreNoDiscCount;
    this.#preparedCoarseCount = coarseCount;
    this.#preparedHasFarFade = needFarFadePrepass;
    if (drawCount === 0) return 0;
    this.#preparedCanFly = !(
      hasView &&
      hasCamH &&
      Number.isFinite(minDrawnSurfaceM) &&
      camH - minDrawnSurfaceM <= WATER_GROUND_FLY_THRESHOLD_M
    );
    this.#preparedHasMicro = !(
      hasView &&
      hasCamH &&
      minDrawnDist3DSq >= WATER_MICRO_DETAIL_CLEAR_DIST_M * WATER_MICRO_DETAIL_CLEAR_DIST_M
    );

    if (!this.#refreshBindings(device, ctx, cache, false)) {
      this.#resetPrepassCounts();
      return 0;
    }
    const reflPass = findReflectionsPass(ctx.passes);
    const realSceneCopy = ctx.sceneCopyView ?? ctx.targets?.views?.sceneCopy;
    const realReflection =
      ctx.reflectionView ?? reflPass?.reflectionView ?? ctx.targets?.views?.reflection;

    const level = QUALITY_LEVEL_OF[ctx.quality];
    const rawTimeS = this.#explicitTimeS ?? ctx.waterTimeS ?? ctx.timeS;
    const safeTimeS = this.#reducedMotion ? 0 : Number.isFinite(rawTimeS) ? rawTimeS : 0;
    const p = this.#paramsData;
    packWaterLook(this.#look, p, 0);
    p[11] = this.#reducedMotion ? 0 : this.#windWaveGain;
    p[15] = safeTimeS;
    p[16] = this.#farFadeStartM;
    p[17] = this.#farFadeEndM;
    p[18] = level === 'hero' ? 1 : 0;
    p[19] = realSceneCopy ? 1 : 0;
    p[20] = this.#flowCycleS;
    p[21] = this.#flowStrengthM;
    p[22] = NEAR_M;
    p[23] = realReflection ? 1 : 0;
    p[24] = this.#rapidsSlopeThreshold;
    p[25] = this.#rapidsSpeedThresholdMs;
    p[26] = this.#rapidsFoamGain;
    p[27] = this.#rapidsFoamBrightness;
    p[28] = oneillBandPairs;
    p[29] = oneillBandPairs > 0 ? oneillBandPairs / C : 0;
    p[30] = oneillBandPairs > 0 ? floorMod(ringFraction(camTs0, camS, C) * oneillBandPairs, 1) : 0;
    p[31] = 0;
    let paramsDirty = !this.#paramsUploaded;
    if (!paramsDirty) {
      for (let i = 0; i < WATER_PARAMS_FLOATS; i++) {
        if (p[i] !== this.#lastUploadedParams[i]) {
          paramsDirty = true;
          break;
        }
      }
    }
    if (paramsDirty) {
      device.queue.writeBuffer(paramsBuf, 0, p);
      this.#lastUploadedParams.set(p);
      this.#paramsUploaded = true;
      this.#lastUploadedBytes = WATER_PARAMS_BYTES;
    } else {
      this.#lastUploadedBytes = 0;
    }

    if (nearDiscCount > 0) {
      out.set(
        nearDiscOut.subarray(0, nearDiscCount * INSTANCE_FLOATS),
        nearNoDiscCount * INSTANCE_FLOATS,
      );
    }
    if (midNoDiscCount > 0) {
      out.set(
        midOut.subarray(0, midNoDiscCount * INSTANCE_FLOATS),
        nearFineCount * INSTANCE_FLOATS,
      );
    }
    if (midDiscCount > 0) {
      out.set(
        midDiscOut.subarray(0, midDiscCount * INSTANCE_FLOATS),
        (nearFineCount + midNoDiscCount) * INSTANCE_FLOATS,
      );
    }
    if (midLitOnlyCount > 0) {
      out.set(
        midLitOut.subarray(0, midLitOnlyCount * INSTANCE_FLOATS),
        (nearFineCount + midFineCount) * INSTANCE_FLOATS,
      );
    }
    if (coarsePreNoDiscCount > 0) {
      out.set(
        coarsePreOut.subarray(0, coarsePreNoDiscCount * INSTANCE_FLOATS),
        fineCount * INSTANCE_FLOATS,
      );
    }
    if (coarsePreDiscCount > 0) {
      out.set(
        coarsePreDiscOut.subarray(0, coarsePreDiscCount * INSTANCE_FLOATS),
        (fineCount + coarsePreNoDiscCount) * INSTANCE_FLOATS,
      );
    }
    if (coarseLitOnlyCount > 0) {
      out.set(
        coarseOut.subarray(0, coarseLitOnlyCount * INSTANCE_FLOATS),
        (fineCount + coarsePrepassCount) * INSTANCE_FLOATS,
      );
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

  #isCellOutsideWedge(
    ts: number,
    tu: number,
    edge: number,
    C: number,
    camAbsS: number,
    camU: number,
    lAx: number,
    lAy: number,
    rAx: number,
    rAy: number,
  ): boolean {
    const centerS = floorMod(ts * edge + edge * 0.5, C);
    const dsCenter = floorMod(centerS - camAbsS + 0.5 * C, C) - 0.5 * C;
    const cd0 = dsCenter - 0.5 * edge;
    const cd1 = cd0 + edge;
    const cu0 = tu * edge - camU;
    const cu1 = cu0 + edge;
    const cMaxL = (lAx >= 0 ? cd1 : cd0) * lAx + (lAy >= 0 ? cu1 : cu0) * lAy + 4;
    if (cMaxL < 0) return true;
    const cMaxR = (rAx >= 0 ? cd1 : cd0) * rAx + (rAy >= 0 ? cu1 : cu0) * rAy + 4;
    return cMaxR < 0;
  }

  #isOccludedByTerrain(
    terrainSource: TerrainTileSourceProvider,
    C: number,
    R: number,
    camAbsS: number,
    camU: number,
    camH: number,
    camDs0: number,
    camDs1: number,
    camDu0: number,
    camDu1: number,
    maxSurfaceM: number,
    wedgeActive: boolean,
    lAx: number,
    lAy: number,
    rAx: number,
    rAy: number,
  ): boolean {
    const spanS = camDs1 - camDs0;
    const spanU = camDu1 - camDu0;
    const spanMax = Math.max(spanS, spanU);
    if (!(spanMax > 0) || spanMax >= 0.25 * C) return false;
    const maxAbsDs = Math.max(Math.abs(camDs0), Math.abs(camDs1));
    const maxWaterH = maxSurfaceM + 3;
    const probe = this.#probeTerrainKey;

    for (let fIdx = 0; fIdx < OCCLUSION_RAY_FRACTIONS.length; fIdx++) {
      const t = OCCLUSION_RAY_FRACTIONS[fIdx] as number;
      const coneSpan = Math.max(TILE_BASE_M, t * spanMax);
      let level = 0;
      let tileEdge = TILE_BASE_M;
      while (level < TILE_LEVELS - 1 && tileEdge < coneSpan) {
        level++;
        tileEdge <<= 1;
      }
      const sStart = floorMod(camAbsS + t * camDs0, C);
      const sSpan = t * spanS;
      if (sStart + sSpan >= C) continue;
      const uStart = camU + t * camDu0;
      const uEnd = camU + t * camDu1;
      const tsMin = Math.floor(sStart / tileEdge);
      const tsMax = Math.floor((sStart + sSpan) / tileEdge);
      const tuMin = Math.floor(uStart / tileEdge);
      const tuMax = Math.floor(uEnd / tileEdge);
      const curvPad = (t * (1 - t) * maxAbsDs * maxAbsDs) / (2 * R) + 3;
      const rayMaxH = camH + t * (maxWaterH - camH) + curvPad;

      let allBlocked = true;
      let inWedgeChecked = 0;
      const tilesAround0 = Math.max(1, Math.round(C / tileEdge));
      for (let ts = tsMin; ts <= tsMax && allBlocked; ts++) {
        for (let tu = tuMin; tu <= tuMax; tu++) {
          const baseTs = floorMod(ts, tilesAround0);
          let l = level;
          let curTs = baseTs;
          let curTu = tu;
          probe.level = l;
          probe.ts = curTs;
          probe.tu = curTu;
          let tSlot = terrainSource.lookupSlot(probe);
          while (!tSlot && l < TILE_LEVELS - 1) {
            l++;
            curTs = floorMod(
              Math.floor(curTs / 2),
              Math.max(1, Math.round(C / (TILE_BASE_M << l))),
            );
            curTu = Math.floor(curTu / 2);
            probe.level = l;
            probe.ts = curTs;
            probe.tu = curTu;
            tSlot = terrainSource.lookupSlot(probe);
          }
          if (tSlot && Number.isFinite(tSlot.minH) && tSlot.minH > rayMaxH) {
            inWedgeChecked++;
            continue;
          }
          // When TerrainPass refined to finer children (level - 1) at close range, check the
          // 2x2 child slots before giving up on occlusion.
          if (!tSlot && level > 0) {
            const childEdge = tileEdge >> 1;
            const childAround = Math.max(1, Math.round(C / childEdge));
            let childrenOk = true;
            let childrenChecked = 0;
            for (let ds = 0; ds < 2 && childrenOk; ds++) {
              for (let du = 0; du < 2; du++) {
                const cs = floorMod(baseTs * 2 + ds, childAround);
                const cu = tu * 2 + du;
                probe.level = level - 1;
                probe.ts = cs;
                probe.tu = cu;
                const cSlot = terrainSource.lookupSlot(probe);
                if (cSlot && Number.isFinite(cSlot.minH) && cSlot.minH > rayMaxH) {
                  childrenChecked++;
                  continue;
                }
                if (
                  !cSlot &&
                  wedgeActive &&
                  this.#isCellOutsideWedge(cs, cu, childEdge, C, camAbsS, camU, lAx, lAy, rAx, rAy)
                ) {
                  continue;
                }
                childrenOk = false;
                break;
              }
            }
            if (childrenOk && childrenChecked > 0) {
              inWedgeChecked++;
              continue;
            }
          }
          // Any ray to a visible point of a convex water box stays inside the frustum wedge,
          // so missing terrain cells strictly outside the wedge cannot pass unoccluded rays.
          if (
            !tSlot &&
            wedgeActive &&
            this.#isCellOutsideWedge(baseTs, tu, tileEdge, C, camAbsS, camU, lAx, lAy, rAx, rAy)
          ) {
            continue;
          }
          allBlocked = false;
          break;
        }
      }
      if (allBlocked && inWedgeChecked > 0) return true;
    }
    return false;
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
    if (
      !this.#layout ||
      !this.#paramsBuffer ||
      !this.#instanceBuffer ||
      !this.#sampler ||
      !this.#rippleView ||
      !this.#rippleSampler
    ) {
      return;
    }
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
        { binding: 9, resource: this.#rippleView },
        { binding: 10, resource: this.#rippleSampler },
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

  #ensureDepthBindGroup(device: GPUDevice, depthView: GPUTextureView): void {
    if (this.#depthBindGroup && this.#boundLitDepth === depthView) return;
    if (!this.#depthLayout) return;
    this.#depthBindGroup = device.createBindGroup({
      label: 'water.depth',
      layout: this.#depthLayout,
      entries: [{ binding: 0, resource: depthView }],
    });
    this.#boundLitDepth = depthView;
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
    safeDestroy(this.#cache);
    this.#cache = null;
    safeDestroy(this.#vertexBuffer);
    this.#vertexBuffer = null;
    safeDestroy(this.#indexBuffer);
    this.#indexBuffer = null;
    safeDestroy(this.#prepassMidIndexBuffer);
    this.#prepassMidIndexBuffer = null;
    safeDestroy(this.#coarseIndexBuffer);
    this.#coarseIndexBuffer = null;
    this.#indexCount = 0;
    this.#prepassMidIndexCount = 0;
    this.#coarseIndexCount = 0;
    this.#resetPrepassCounts();
    this.#prepassEnabled = false;
    safeDestroy(this.#instanceBuffer);
    this.#instanceBuffer = null;
    safeDestroy(this.#paramsBuffer);
    this.#paramsBuffer = null;
    safeDestroy(this.#underwaterBuffer);
    this.#underwaterBuffer = null;
    this.#sampler = null;
    this.#layout = null;
    this.#depthLayout = null;
    this.#underwaterLayout = null;
    safeDestroy(this.#dummyBlack);
    this.#dummyBlack = null;
    this.#dummyBlackView = null;
    safeDestroy(this.#fallbackProbe);
    this.#fallbackProbe = null;
    this.#fallbackProbeView = null;
    safeDestroy(this.#rippleTex);
    this.#rippleTex = null;
    this.#rippleView = null;
    this.#rippleSampler = null;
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
    this.#depthBindGroup = null;
    this.#boundLitDepth = null;
    this.#uwBindGroup = null;
    this.#boundUwDepth = null;
    this.#colorAttachment.view = undefined as unknown as GPUTextureView;
    this.#depthReadOnlyAttachment.view = undefined as unknown as GPUTextureView;
    this.#uwColorAttachment.view = undefined as unknown as GPUTextureView;
    this.#preparedFrameSeq = -1;
    this.#preparedDrawCount = 0;
    this.#lastDrawn = 0;
    this.#lastUnderwaterDepthM = 0;
    this.#pipeline = null;
    this.#readOnlyDepthPipeline = null;
    this.#litPipelines.fill(null);
    this.#litReadOnlyDepthPipelines.fill(null);
    this.#litPending.fill(0);
    this.#litReadOnlyDepthPending.fill(0);
    this.#litDescTemplate = null;
    this.#litReadOnlyDepthDescTemplate = null;
    this.#litVertexBase = null;
    this.#litFragmentBase = null;
    this.#prepassPipeline = null;
    this.#prepassPipelines.fill(null);
    this.#prepassPending.fill(0);
    this.#prepassDescTemplate = null;
    this.#prepassFragmentBase = null;
    this.#prepassHalfPipeline = null;
    this.#prepassHalfPipelines.fill(null);
    this.#prepassHalfPending.fill(0);
    this.#prepassHalfDescTemplate = null;
    this.#prepassHalfFragmentBase = null;
    this.#preparedCanFly = true;
    this.#preparedHasMicro = true;
    this.#underwaterPipeline = null;
    this.#underwaterReadOnlyDepthPipeline = null;
    this.#usingF16 = false;
    this.#lastUsedF16 = false;
    this.#paramsUploaded = false;
    this.#lastUploadedBytes = 0;
    this.#pendingSpecialized.clear();
    this.#ring = null;
    this.#device = null;
  }
}

export function createWaterPass(opts?: WaterPassOptions): WaterPass {
  return new WaterPass(opts);
}

const factory: RenderPassFactory = () => new WaterPass();
export default factory;
