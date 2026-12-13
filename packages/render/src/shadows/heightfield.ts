// The height-field terrain shadow on the GPU: long soft shadows from hills and ridges,
// out to the horizon, for every pass that calls `shadowAt(...)`.
//
// A stack of square maps centred near the camera (heightfield-math.ts explains the
// layout). For one level at a time: copy the resident terrain tiles into a height map,
// march it towards the star in compute a few rows a frame, then swap the finished map in.
// A level is redone when the camera has walked off its centre, when the star has moved,
// and now and then to pick up terrain that has streamed in since.
import {
  absS,
  deltaS,
  type FrameContext,
  QUALITY_LEVEL_OF,
  type QualityLevel,
  type RingSpec,
} from '@arcward/core';
import blitWgsl from './heightfield-blit.wgsl?raw';
import marchWgsl from './heightfield-march.wgsl?raw';
import {
  HF_MAX_BLITS,
  HF_NO_DATA,
  HF_ROWS_PER_FRAME_BY_LEVEL,
  HF_TEXELS,
  type HfBlit,
  type HfLayerOf,
  hfHalfM,
  hfNeedsRecentre,
  hfPlanBlits,
  hfSnapCentre,
  hfTexelM,
} from './heightfield-math.ts';
import { HF_SHADOW_FORMAT, MAX_HF_LEVELS, SHADOW_UNIFORM_OFFSETS } from './layout.ts';
import type { ShadowPart } from './part.ts';
import type { ShadowResources } from './resources.ts';
import { emptyStar, type Star, starAt } from './star.ts';

/**
 * Where the terrain heights come from. The terrain pass's tile cache fits (its
 * `heightView`, `generation` and `pool.get`); until it hands that out (issue #309), a
 * workbench or test passes its own.
 */
export interface ShadowTerrainSource {
  /** r32float '2d-array' view: one terrain tile per layer, 67 x 67 samples, sample (1, 1) on the tile corner. */
  readonly heightView: GPUTextureView;
  /** Changes when `heightView` is a different texture. */
  readonly generation: number;
  /** The layer holding a tile, or -1 when it is not resident. `ts` is wrapped round the ring. */
  readonly layerOf: HfLayerOf;
}

/** Levels per tier: the laptop tier reaches 8 km, the hero tier 33 km. */
export const HF_LEVELS: Readonly<Record<QualityLevel, number>> = { laptop: 6, hero: 8 };

/** The star must move this far (radians) before a level is marched again: 0.2 degrees. */
export const HF_STAR_STEP_RAD = 0.0035;
/** A level is redone at least this often (frames), to pick up newly streamed terrain. */
export const HF_REFRESH_FRAMES = 600;
/** After finding no terrain for a level, wait this many frames before trying it again. */
const RETRY_FRAMES = 30;

const BLIT_FLOATS = 8;
const PARAM_FLOATS = 8 + MAX_HF_LEVELS * 4;
const MAX_H_FLOATS = 16;

const STAGE_FRAGMENT = 0x2;
const STAGE_COMPUTE = 0x4;
const BUF_VERTEX_COPY_DST = 0x0020 | 0x0008;
const BUF_UNIFORM_COPY_DST = 0x0040 | 0x0008;
const BUF_STORAGE_COPY_DST = 0x0080 | 0x0008;
const BUF_STORAGE_COPY_SRC = 0x0080 | 0x0004;
const TEX_BINDING_COPY_DST_SRC = 0x04 | 0x02 | 0x01;
const TEX_BINDING_COPY_DST = 0x04 | 0x02;
const TEX_RENDER_BINDING_SRC = 0x10 | 0x04 | 0x01;
const TEX_STORAGE_COPY_SRC = 0x08 | 0x01;

/**
 * Builds the HeightfieldPart compute march WGSL, enabling `shader-f16` for `[0, 1]`
 * visibility accumulation when supported while keeping all heights, ray coordinates,
 * and umbra/penumbra height ceilings strictly `f32`.
 */
export function buildHeightfieldMarchWgsl(useShaderF16 = false): string {
  const body = useShaderF16 ? marchWgsl.replace('alias hf = f32;', 'alias hf = f16;') : marchWgsl;
  return `${useShaderF16 ? 'enable f16;\n' : ''}${body}`;
}

/** Standard `f32` height-field shadow march WGSL. */
export const HEIGHTFIELD_MARCH_WGSL = buildHeightfieldMarchWgsl(false);

/** `shader-f16` visibility-accumulation height-field shadow march WGSL. */
export const HEIGHTFIELD_MARCH_F16_WGSL = buildHeightfieldMarchWgsl(true);

// Single-workgroup exact maximum-height & hole-presence reduction over `newHeights` (256x256 -> levelMaxH[8..9]).
// Runs once per level job inside the blit encoder so `heightfield-march.wgsl` can use the exact
// local `newHeights` max height whenever a ray stays within `newHeights` and there are no holes.
const MAX_REDUCE_WGSL = /* wgsl */ `
@group(0) @binding(0) var srcHeights: texture_2d<f32>;
@group(0) @binding(1) var<storage, read_write> outMaxH: array<f32, 4>;

var<workgroup> wgMax: array<f32, 256>;
var<workgroup> wgHoles: array<u32, 256>;

@compute @workgroup_size(256)
fn reduceMax(@builtin(local_invocation_id) lid: vec3<u32>) {
  let x = i32(lid.x);
  var m = -1e30;
  var hasHole = 0u;
  for (var y = 0; y < 256; y++) {
    let h = textureLoad(srcHeights, vec2<i32>(x, y), 0).r;
    if (h > -5e29) {
      m = max(m, h);
    } else {
      hasHole = 1u;
    }
  }
  wgMax[lid.x] = m;
  wgHoles[lid.x] = hasHole;
  workgroupBarrier();
  for (var stride = 128u; stride > 0u; stride = stride >> 1u) {
    if (lid.x < stride) {
      wgMax[lid.x] = max(wgMax[lid.x], wgMax[lid.x + stride]);
      wgHoles[lid.x] = wgHoles[lid.x] | wgHoles[lid.x + stride];
    }
    workgroupBarrier();
  }
  if (lid.x == 0u) {
    outMaxH[0] = wgMax[0];
    outMaxH[1] = select(1.0, 0.0, wgHoles[0] != 0u);
  }
}
`;

function writeSlotIfChanged(u: Float32Array, idx: number, next: number): boolean {
  const f = Math.fround(next);
  if (u[idx] === f) return false;
  u[idx] = f;
  return true;
}

interface Level {
  /** Absolute position of the centre along s and across u, metres. */
  centreS: number;
  centreU: number;
  valid: boolean;
  /** The star's direction when this level was last marched. */
  sunX: number;
  sunY: number;
  sunZ: number;
  /** Frame of the last finished update, or -1. */
  updatedFrame: number;
  /** Do not start an update before this frame. */
  retryFrame: number;
}

export interface HeightfieldStats {
  /** Level updates finished since the start. */
  updates: number;
  /** The level being updated, or -1. */
  activeLevel: number;
  /** How many levels hold data. */
  validLevels: number;
}

export class HeightfieldPart implements ShadowPart {
  readonly name = 'heightfield';
  readonly stats: HeightfieldStats = { updates: 0, activeLevel: -1, validLevels: 0 };
  readonly #levels: Level[] = Array.from({ length: MAX_HF_LEVELS }, () => ({
    centreS: 0,
    centreU: 0,
    valid: false,
    sunX: 0,
    sunY: 0,
    sunZ: 1,
    updatedFrame: -1,
    retryFrame: 0,
  }));
  readonly #blits: HfBlit[] = Array.from({ length: HF_MAX_BLITS }, () => ({
    layer: 0,
    x0: 0,
    y0: 0,
    span: 0,
    srcPerDst: 0,
  }));
  readonly #blitData = new Float32Array(HF_MAX_BLITS * BLIT_FLOATS);
  readonly #params = new Float32Array(PARAM_FLOATS);
  readonly #star: Star = emptyStar();
  #device: GPUDevice | null = null;
  #ring: RingSpec | null = null;
  #source: ShadowTerrainSource | null = null;
  #sourceGeneration = -1;
  #frame = 0;
  // The update in progress.
  #job = -1;
  #jobRow = 0;
  #jobCentreS = 0;
  #jobCentreU = 0;
  #jobSunX = 0;
  #jobSunY = 0;
  #jobSunZ = 1;
  // GPU objects.
  #heights: GPUTexture | null = null;
  #shadows: GPUTexture | null = null;
  #farShadows: GPUTexture | null = null;
  #newHeights: GPUTexture | null = null;
  #newShadow: GPUTexture | null = null;
  #newFarShadow: GPUTexture | null = null;
  #shadowsView: GPUTextureView | null = null;
  #blitPipeline: GPURenderPipeline | null = null;
  #blitLayout: GPUBindGroupLayout | null = null;
  #blitBind: GPUBindGroup | null = null;
  #blitBuffer: GPUBuffer | null = null;
  #blitPass: GPURenderPassDescriptor | null = null;
  #marchPipeline: GPUComputePipeline | null = null;
  #marchBind: GPUBindGroup | null = null;
  #paramBuffer: GPUBuffer | null = null;
  readonly #marchPassDesc: GPUComputePassDescriptor = { label: 'hf march' };
  #maxPipeline: GPUComputePipeline | null = null;
  #maxBind: GPUBindGroup | null = null;
  #maxHBuffer: GPUBuffer | null = null;
  #newMaxHBuffer: GPUBuffer | null = null;
  #usingF16 = false;
  readonly #copySrc: GPUTexelCopyTextureInfo = { texture: undefined as unknown as GPUTexture };
  readonly #copyDst: GPUTexelCopyTextureInfo = {
    texture: undefined as unknown as GPUTexture,
    origin: { x: 0, y: 0, z: 0 },
  };
  readonly #copySize: GPUExtent3DDict = { width: HF_TEXELS, height: HF_TEXELS };
  readonly #starAt: (ctx: FrameContext, out: Star) => Star;

  /** `star` replaces where the star's direction comes from: a workbench slider, or a test. */
  constructor(star: (ctx: FrameContext, out: Star) => Star = starAt) {
    this.#starAt = star;
  }

  /** The finished shadow maps, one array layer per level. For tests and debug views. */
  get shadowTexture(): GPUTexture | null {
    return this.#shadows;
  }

  /** The finished height maps, one array layer per level. For tests and debug views. */
  get heightTexture(): GPUTexture | null {
    return this.#heights;
  }

  /** Current terrain height source, or null when unset. */
  get terrainSource(): ShadowTerrainSource | null {
    return this.#source;
  }

  /** True when the active march compute shader uses WebGPU `shader-f16` visibility math. */
  get usingF16(): boolean {
    return this.#usingF16;
  }

  /** Telemetry mirror of `usingF16` (`false` before `init`, after `destroy`, or on `f16 -> f32` fallback). */
  get lastUsedF16(): boolean {
    return this.#usingF16;
  }

  /** Hands in the terrain heights, or null to stop. Call again if the source object changes. */
  setTerrainSource(source: ShadowTerrainSource | null): void {
    this.#source = source;
    this.#sourceGeneration = -1;
    this.#blitBind = null;
    this.#job = -1;
    for (const l of this.#levels) l.valid = false;
  }

  init(device: GPUDevice, ring: RingSpec, _resources: ShadowResources): void {
    this.destroy();
    this.#device = device;
    this.#ring = ring;
    const useShaderF16 = Boolean(device.features?.has('shader-f16'));
    const stageFragment =
      typeof GPUShaderStage !== 'undefined' ? GPUShaderStage.FRAGMENT : STAGE_FRAGMENT;
    const stageCompute =
      typeof GPUShaderStage !== 'undefined' ? GPUShaderStage.COMPUTE : STAGE_COMPUTE;
    const texBindingCopyDstSrc =
      typeof GPUTextureUsage !== 'undefined'
        ? GPUTextureUsage.TEXTURE_BINDING | GPUTextureUsage.COPY_DST | GPUTextureUsage.COPY_SRC
        : TEX_BINDING_COPY_DST_SRC;
    const texBindingCopyDst =
      typeof GPUTextureUsage !== 'undefined'
        ? GPUTextureUsage.TEXTURE_BINDING | GPUTextureUsage.COPY_DST
        : TEX_BINDING_COPY_DST;
    const texRenderBindingSrc =
      typeof GPUTextureUsage !== 'undefined'
        ? GPUTextureUsage.RENDER_ATTACHMENT |
          GPUTextureUsage.TEXTURE_BINDING |
          GPUTextureUsage.COPY_SRC
        : TEX_RENDER_BINDING_SRC;
    const texStorageCopySrc =
      typeof GPUTextureUsage !== 'undefined'
        ? GPUTextureUsage.STORAGE_BINDING | GPUTextureUsage.COPY_SRC
        : TEX_STORAGE_COPY_SRC;
    const bufVertexCopyDst =
      typeof GPUBufferUsage !== 'undefined'
        ? GPUBufferUsage.VERTEX | GPUBufferUsage.COPY_DST
        : BUF_VERTEX_COPY_DST;
    const bufUniformCopyDst =
      typeof GPUBufferUsage !== 'undefined'
        ? GPUBufferUsage.UNIFORM | GPUBufferUsage.COPY_DST
        : BUF_UNIFORM_COPY_DST;
    const bufStorageCopyDst =
      typeof GPUBufferUsage !== 'undefined'
        ? GPUBufferUsage.STORAGE | GPUBufferUsage.COPY_DST
        : BUF_STORAGE_COPY_DST;
    const bufStorageCopySrc =
      typeof GPUBufferUsage !== 'undefined'
        ? GPUBufferUsage.STORAGE | GPUBufferUsage.COPY_SRC
        : BUF_STORAGE_COPY_SRC;
    try {
      const size = { width: HF_TEXELS, height: HF_TEXELS, depthOrArrayLayers: MAX_HF_LEVELS };
      this.#heights = device.createTexture({
        label: 'hf heights',
        size,
        format: 'r32float',
        // COPY_SRC so tests and debug views can read a level back.
        usage: texBindingCopyDstSrc,
      });
      this.#shadows = device.createTexture({
        label: 'hf shadows',
        size,
        format: HF_SHADOW_FORMAT,
        usage: texBindingCopyDstSrc,
      });
      this.#farShadows = device.createTexture({
        label: 'hf far shadows',
        size,
        format: HF_SHADOW_FORMAT,
        usage: texBindingCopyDst,
      });
      this.#newHeights = device.createTexture({
        label: 'hf heights (building)',
        size: { width: HF_TEXELS, height: HF_TEXELS },
        format: 'r32float',
        usage: texRenderBindingSrc,
      });
      this.#newShadow = device.createTexture({
        label: 'hf shadow (building)',
        size: { width: HF_TEXELS, height: HF_TEXELS },
        format: HF_SHADOW_FORMAT,
        usage: texStorageCopySrc,
      });
      this.#newFarShadow = device.createTexture({
        label: 'hf far shadow (building)',
        size: { width: HF_TEXELS, height: HF_TEXELS },
        format: HF_SHADOW_FORMAT,
        usage: texStorageCopySrc,
      });
      this.#shadowsView = this.#shadows.createView({ dimension: '2d-array' });

      const blitModule = device.createShaderModule({ label: 'hf blit', code: blitWgsl });
      this.#blitLayout = device.createBindGroupLayout({
        label: 'hf blit',
        entries: [
          {
            binding: 0,
            visibility: stageFragment,
            texture: { sampleType: 'unfilterable-float', viewDimension: '2d-array' },
          },
        ],
      });
      this.#blitPipeline = device.createRenderPipeline({
        label: 'hf blit',
        layout: device.createPipelineLayout({ bindGroupLayouts: [this.#blitLayout] }),
        vertex: {
          module: blitModule,
          entryPoint: 'vsBlit',
          buffers: [
            {
              arrayStride: BLIT_FLOATS * 4,
              stepMode: 'instance',
              attributes: [
                { shaderLocation: 0, offset: 0, format: 'float32x4' },
                { shaderLocation: 1, offset: 16, format: 'float32x4' },
              ],
            },
          ],
        },
        fragment: { module: blitModule, entryPoint: 'fsBlit', targets: [{ format: 'r32float' }] },
        primitive: { topology: 'triangle-strip' },
      });
      this.#blitBuffer = device.createBuffer({
        label: 'hf blits',
        size: this.#blitData.byteLength,
        usage: bufVertexCopyDst,
      });
      this.#blitPass = {
        label: 'hf blit',
        colorAttachments: [
          {
            view: this.#newHeights.createView(),
            clearValue: { r: HF_NO_DATA, g: 0, b: 0, a: 1 },
            loadOp: 'clear',
            storeOp: 'store',
          },
        ],
      };

      const marchLayout = device.createBindGroupLayout({
        label: 'hf march',
        entries: [
          { binding: 0, visibility: stageCompute, buffer: { type: 'uniform' } },
          {
            binding: 1,
            visibility: stageCompute,
            texture: { sampleType: 'unfilterable-float', viewDimension: '2d-array' },
          },
          {
            binding: 2,
            visibility: stageCompute,
            texture: { sampleType: 'unfilterable-float', viewDimension: '2d' },
          },
          {
            binding: 3,
            visibility: stageCompute,
            texture: { sampleType: 'float', viewDimension: '2d-array' },
          },
          { binding: 4, visibility: stageCompute, sampler: { type: 'filtering' } },
          {
            binding: 5,
            visibility: stageCompute,
            storageTexture: { access: 'write-only', format: HF_SHADOW_FORMAT, viewDimension: '2d' },
          },
          {
            binding: 6,
            visibility: stageCompute,
            texture: { sampleType: 'float', viewDimension: '2d-array' },
          },
          {
            binding: 7,
            visibility: stageCompute,
            storageTexture: { access: 'write-only', format: HF_SHADOW_FORMAT, viewDimension: '2d' },
          },
          {
            binding: 8,
            visibility: stageCompute,
            buffer: { type: 'read-only-storage' },
          },
        ],
      });
      const marchPipeLayout = device.createPipelineLayout({ bindGroupLayouts: [marchLayout] });
      let usingF16 = useShaderF16;
      if (useShaderF16) {
        try {
          const marchModule = device.createShaderModule({
            label: 'hf march',
            code: HEIGHTFIELD_MARCH_F16_WGSL,
          });
          this.#marchPipeline = device.createComputePipeline({
            label: 'hf march',
            layout: marchPipeLayout,
            compute: { module: marchModule, entryPoint: 'march' },
          });
        } catch {
          usingF16 = false;
          const marchModule = device.createShaderModule({
            label: 'hf march',
            code: HEIGHTFIELD_MARCH_WGSL,
          });
          this.#marchPipeline = device.createComputePipeline({
            label: 'hf march',
            layout: marchPipeLayout,
            compute: { module: marchModule, entryPoint: 'march' },
          });
        }
      } else {
        const marchModule = device.createShaderModule({
          label: 'hf march',
          code: HEIGHTFIELD_MARCH_WGSL,
        });
        this.#marchPipeline = device.createComputePipeline({
          label: 'hf march',
          layout: marchPipeLayout,
          compute: { module: marchModule, entryPoint: 'march' },
        });
      }
      this.#paramBuffer = device.createBuffer({
        label: 'hf march params',
        size: PARAM_FLOATS * 4,
        usage: bufUniformCopyDst,
      });
      this.#maxHBuffer = device.createBuffer({
        label: 'hf level max heights',
        size: MAX_H_FLOATS * 4,
        usage: bufStorageCopyDst,
      });
      this.#newMaxHBuffer = device.createBuffer({
        label: 'hf level max height (building)',
        size: 16,
        usage: bufStorageCopySrc,
      });
      const maxModule = device.createShaderModule({
        label: 'hf max reduce',
        code: MAX_REDUCE_WGSL,
      });
      const maxLayout = device.createBindGroupLayout({
        label: 'hf max reduce',
        entries: [
          {
            binding: 0,
            visibility: stageCompute,
            texture: { sampleType: 'unfilterable-float', viewDimension: '2d' },
          },
          {
            binding: 1,
            visibility: stageCompute,
            buffer: { type: 'storage' },
          },
        ],
      });
      this.#maxPipeline = device.createComputePipeline({
        label: 'hf max reduce',
        layout: device.createPipelineLayout({ bindGroupLayouts: [maxLayout] }),
        compute: { module: maxModule, entryPoint: 'reduceMax' },
      });
      const newHeightsView = this.#newHeights.createView();
      this.#maxBind = device.createBindGroup({
        label: 'hf max reduce',
        layout: maxLayout,
        entries: [
          { binding: 0, resource: newHeightsView },
          { binding: 1, resource: { buffer: this.#newMaxHBuffer } },
        ],
      });
      this.#marchBind = device.createBindGroup({
        label: 'hf march',
        layout: marchLayout,
        entries: [
          { binding: 0, resource: { buffer: this.#paramBuffer } },
          { binding: 1, resource: this.#heights.createView({ dimension: '2d-array' }) },
          { binding: 2, resource: newHeightsView },
          { binding: 3, resource: this.#shadowsView },
          {
            binding: 4,
            resource: device.createSampler({
              label: 'hf linear',
              magFilter: 'linear',
              minFilter: 'linear',
            }),
          },
          { binding: 5, resource: this.#newShadow.createView() },
          { binding: 6, resource: this.#farShadows.createView({ dimension: '2d-array' }) },
          { binding: 7, resource: this.#newFarShadow.createView() },
          { binding: 8, resource: { buffer: this.#maxHBuffer } },
        ],
      });
      this.#usingF16 = usingF16;
    } catch (err) {
      this.destroy();
      throw err;
    }
  }

  setRing(ring: RingSpec): void {
    this.#ring = ring;
    this.#job = -1;
    for (const l of this.#levels) l.valid = false;
  }

  encode(ctx: FrameContext, resources: ShadowResources): void {
    const device = this.#device;
    const ring = this.#ring;
    if (!device || !ring || !resources || resources.destroyed || !ctx?.encoder || !ctx.view) {
      return;
    }
    const circ = ring.circumferenceM;
    const radiusM = ring.radiusM;
    if (
      !Number.isFinite(circ) ||
      !(circ > 0) ||
      !Number.isFinite(radiusM) ||
      !(radiusM > 0) ||
      !Number.isFinite(ctx.view.ts0) ||
      !Number.isFinite(ctx.view.s) ||
      !Number.isFinite(ctx.view.u) ||
      !Number.isFinite(ctx.view.h)
    ) {
      return;
    }
    this.#frame++;
    const level = QUALITY_LEVEL_OF[ctx.quality];
    const count = HF_LEVELS[level];
    const camS = absS(ctx.view);
    const camU = ctx.view.u;
    const levels = this.#levels;
    const source = this.#source;

    let starAtZenith = false;
    if (source) {
      if (source.generation !== this.#sourceGeneration || !this.#blitBind) {
        // The terrain's texture was replaced: everything copied from it is stale.
        this.#sourceGeneration = source.generation;
        this.#blitBind = device.createBindGroup({
          label: 'hf blit',
          layout: this.#blitLayout as GPUBindGroupLayout,
          entries: [{ binding: 0, resource: source.heightView }],
        });
        this.#job = -1;
        for (const l of levels) l.updatedFrame = -1;
      }
      const star = this.#starAt(ctx, this.#star);
      const starValid =
        Number.isFinite(star.x) && Number.isFinite(star.y) && Number.isFinite(star.z);
      // At exact zenith (`hypot(sun.x, sun.y) < 1e-5`, e.g. every `great` ring with shadow
      // squares in daylight), `heightfield-march.wgsl` unconditionally outputs 1.0 (unshadowed).
      // Skip tile blits, mid-frame queue.submit(), compute marches, and per-pixel shadowHf lookups.
      starAtZenith = starValid && star.z > 0 && Math.hypot(star.x, star.y) < 1e-5;
      if (starAtZenith) {
        this.#job = -1;
      } else {
        // A level the camera has left altogether is no use: drop it until it is rebuilt.
        for (let i = 0; i < MAX_HF_LEVELS; i++) {
          const l = levels[i] as Level;
          if (!l.valid) continue;
          const dS = deltaS(l.centreS, camS, circ);
          const limit = hfHalfM(i) * 0.9;
          if (i >= count || Math.abs(dS) > limit || Math.abs(camU - l.centreU) > limit)
            l.valid = false;
        }
        if (this.#job >= count) this.#job = -1;
        if (this.#job < 0 && starValid) {
          this.#startJob(device, source, star, count, camS, camU, circ);
        }
        if (this.#job >= 0) {
          this.#stepJob(ctx, device, count, circ, HF_ROWS_PER_FRAME_BY_LEVEL[level]);
        }
      }
    }

    // The uniforms `shadowAt` reads: where each level sits relative to the camera now.
    const u = resources.uniformData;
    const O = SHADOW_UNIFORM_OFFSETS;
    let valid = 0;
    let dirty = false;
    for (let i = 0; i < MAX_HF_LEVELS; i++) {
      const l = levels[i] as Level;
      const at = O.hfLevel + i * 4;
      const on = l.valid && i < count;
      if (on) valid++;
      const s0 = on ? deltaS(camS, l.centreS, circ) : 0;
      const s1 = on ? l.centreU - camU : 0;
      const s2 = hfHalfM(i);
      const s3 = on ? 1 : 0;
      if (writeSlotIfChanged(u, at, s0)) dirty = true;
      if (writeSlotIfChanged(u, at + 1, s1)) dirty = true;
      if (writeSlotIfChanged(u, at + 2, s2)) dirty = true;
      if (writeSlotIfChanged(u, at + 3, s3)) dirty = true;
    }
    if (writeSlotIfChanged(u, O.hfInfo, source && !starAtZenith ? count : 0)) dirty = true;
    if (writeSlotIfChanged(u, O.hfInfo + 1, HF_TEXELS)) dirty = true;
    if (writeSlotIfChanged(u, O.hfInfo + 2, radiusM)) dirty = true;
    if (writeSlotIfChanged(u, O.hfInfo + 3, ctx.view.h)) dirty = true;
    if (dirty) resources.markDirty();
    resources.setHfShadow(source ? this.#shadowsView : null);
    this.stats.validLevels = valid;
    this.stats.activeLevel = this.#job;
  }

  destroy(): void {
    this.#heights?.destroy();
    this.#shadows?.destroy();
    this.#farShadows?.destroy();
    this.#newHeights?.destroy();
    this.#newShadow?.destroy();
    this.#newFarShadow?.destroy();
    this.#blitBuffer?.destroy();
    this.#paramBuffer?.destroy();
    this.#maxHBuffer?.destroy();
    this.#newMaxHBuffer?.destroy();
    this.#heights = this.#shadows = this.#farShadows = null;
    this.#newHeights = this.#newShadow = this.#newFarShadow = null;
    this.#shadowsView = null;
    this.#blitBuffer = this.#paramBuffer = this.#maxHBuffer = this.#newMaxHBuffer = null;
    this.#blitPipeline = this.#blitLayout = this.#blitPass = null;
    this.#marchPipeline = this.#maxPipeline = null;
    this.#blitBind = this.#marchBind = this.#maxBind = null;
    this.#sourceGeneration = this.#job = -1;
    this.#usingF16 = false;
    this.#device = null;
    this.#copySrc.texture = undefined as unknown as GPUTexture;
    this.#copyDst.texture = undefined as unknown as GPUTexture;
    for (const l of this.#levels) l.valid = false;
  }

  /** Picks the level most in need of an update and copies its terrain in. */
  #startJob(
    device: GPUDevice,
    source: ShadowTerrainSource,
    star: Star,
    count: number,
    camS: number,
    camU: number,
    circ: number,
  ): void {
    const levels = this.#levels;
    const frame = this.#frame;
    // First any level with no data or with the camera off its centre, coarsest first: a
    // finer level reads the far part of the one above. A level with no terrain resident
    // is passed over for a while, and the next one is tried.
    let pick = -1;
    let n = 0;
    let centreS = 0;
    let centreU = 0;
    for (let i = count - 1; i >= 0 && pick < 0; i--) {
      const l = levels[i] as Level;
      if (frame < l.retryFrame) continue;
      const off =
        l.valid &&
        hfNeedsRecentre(l.centreS + deltaS(l.centreS, camS, circ), camU, l.centreS, l.centreU, i);
      if (l.valid && !off) continue;
      centreS = hfSnapCentre(camS, i);
      centreU = hfSnapCentre(camU, i);
      n = hfPlanBlits(i, centreS, centreU, circ, source.layerOf, this.#blits);
      if (n === 0) l.retryFrame = frame + RETRY_FRAMES;
      else pick = i;
    }
    // Then the level whose shadow is oldest among those that are out of date: the star
    // has moved, a level above was redone since, or it is simply due.
    if (pick < 0 && star.z > 0) {
      let oldest = Number.POSITIVE_INFINITY;
      const cosStep = Math.cos(HF_STAR_STEP_RAD);
      for (let i = count - 1; i >= 0; i--) {
        const l = levels[i] as Level;
        if (!l.valid || frame < l.retryFrame) continue;
        const moved = l.sunX * star.x + l.sunY * star.y + l.sunZ * star.z < cosStep;
        const above = i + 1 < count ? (levels[i + 1] as Level).updatedFrame : -1;
        const due = frame - l.updatedFrame >= HF_REFRESH_FRAMES;
        if ((moved || above > l.updatedFrame || due) && l.updatedFrame < oldest) {
          oldest = l.updatedFrame;
          pick = i;
        }
      }
      if (pick >= 0) {
        const l = levels[pick] as Level;
        // Marched again where it is: the camera is still near enough to its centre.
        centreS = l.centreS;
        centreU = l.centreU;
        n = hfPlanBlits(pick, centreS, centreU, circ, source.layerOf, this.#blits);
        if (n === 0) {
          l.retryFrame = frame + RETRY_FRAMES;
          pick = -1;
        }
      }
    }
    if (pick < 0) return;
    const data = this.#blitData;
    for (let i = 0; i < n; i++) {
      const b = this.#blits[i] as HfBlit;
      const at = i * BLIT_FLOATS;
      data[at] = b.x0;
      data[at + 1] = b.y0;
      data[at + 2] = b.span;
      data[at + 3] = 0;
      data[at + 4] = b.layer;
      data[at + 5] = b.srcPerDst;
      data[at + 6] = 0;
      data[at + 7] = 0;
    }
    const buffer = this.#blitBuffer as GPUBuffer;
    device.queue.writeBuffer(buffer, 0, data.buffer, data.byteOffset, n * BLIT_FLOATS * 4);
    // Submit the terrain height blit immediately on its own command buffer at order 50:
    // TerrainPass runs streaming/evictions later in the same frame (order 150/200) using
    // queue.writeTexture, which executes before the main frame's queue.submit. Submitting
    // here snapshots the selected tile layers into #newHeights before any later writeTexture
    // can overwrite an evicted layer.
    const blitEncoder = device.createCommandEncoder({ label: 'hf blit' });
    const pass = blitEncoder.beginRenderPass(this.#blitPass as GPURenderPassDescriptor);
    try {
      pass.setPipeline(this.#blitPipeline as GPURenderPipeline);
      pass.setBindGroup(0, this.#blitBind);
      pass.setVertexBuffer(0, buffer);
      pass.draw(4, n);
    } finally {
      pass.end();
    }
    const maxPass = blitEncoder.beginComputePass({ label: 'hf max reduce' });
    try {
      maxPass.setPipeline(this.#maxPipeline as GPUComputePipeline);
      maxPass.setBindGroup(0, this.#maxBind);
      maxPass.dispatchWorkgroups(1);
    } finally {
      maxPass.end();
    }
    blitEncoder.copyBufferToBuffer(
      this.#newMaxHBuffer as GPUBuffer,
      0,
      this.#maxHBuffer as GPUBuffer,
      8 * 4,
      8,
    );
    device.queue.submit([blitEncoder.finish()]);

    this.#job = pick;
    this.#jobRow = 0;
    this.#jobCentreS = centreS;
    this.#jobCentreU = centreU;
    this.#jobSunX = star.x;
    this.#jobSunY = star.y;
    this.#jobSunZ = star.z;
  }

  /** Marches the next rows of the level being updated, and swaps it in when it is done. */
  #stepJob(
    ctx: FrameContext,
    device: GPUDevice,
    count: number,
    circ: number,
    rowsPerFrame: number,
  ): void {
    const job = this.#job;
    const levels = this.#levels;
    const rows = Math.min(rowsPerFrame, HF_TEXELS - this.#jobRow);
    const p = this.#params;
    p[0] = this.#jobSunX;
    p[1] = this.#jobSunY;
    p[2] = this.#jobSunZ;
    p[3] =
      Number.isFinite(this.#star.angularRadius) && this.#star.angularRadius >= 0
        ? this.#star.angularRadius
        : 0;
    p[4] = job;
    p[5] = this.#jobRow;
    p[6] = rows;
    p[7] = count;
    for (let i = 0; i < MAX_HF_LEVELS; i++) {
      const l = levels[i] as Level;
      const at = 8 + i * 4;
      const live = i !== job && i < count && l.valid;
      p[at] = live ? deltaS(this.#jobCentreS, l.centreS, circ) : 0;
      p[at + 1] = live ? l.centreU - this.#jobCentreU : 0;
      p[at + 2] = hfTexelM(i);
      p[at + 3] = live ? 1 : 0;
    }
    device.queue.writeBuffer(
      this.#paramBuffer as GPUBuffer,
      0,
      p.buffer,
      p.byteOffset,
      p.byteLength,
    );
    const pass = ctx.encoder.beginComputePass(this.#marchPassDesc);
    try {
      pass.setPipeline(this.#marchPipeline as GPUComputePipeline);
      pass.setBindGroup(0, this.#marchBind);
      pass.dispatchWorkgroups(HF_TEXELS / 16, rows / 8);
    } finally {
      pass.end();
    }
    this.#jobRow += rows;
    if (this.#jobRow < HF_TEXELS) return;

    // Done: the finished heights and shadow replace the live ones for this level.
    const src = this.#copySrc;
    const dst = this.#copyDst;
    try {
      (dst.origin as GPUOrigin3DDict).z = job;
      src.texture = this.#newHeights as GPUTexture;
      dst.texture = this.#heights as GPUTexture;
      ctx.encoder.copyTextureToTexture(src, dst, this.#copySize);
      src.texture = this.#newShadow as GPUTexture;
      dst.texture = this.#shadows as GPUTexture;
      ctx.encoder.copyTextureToTexture(src, dst, this.#copySize);
      src.texture = this.#newFarShadow as GPUTexture;
      dst.texture = this.#farShadows as GPUTexture;
      ctx.encoder.copyTextureToTexture(src, dst, this.#copySize);
    } finally {
      src.texture = undefined as unknown as GPUTexture;
      dst.texture = undefined as unknown as GPUTexture;
    }
    ctx.encoder.copyBufferToBuffer(
      this.#newMaxHBuffer as GPUBuffer,
      0,
      this.#maxHBuffer as GPUBuffer,
      job * 4,
      4,
    );
    const level = levels[job] as Level;
    level.centreS = this.#jobCentreS;
    level.centreU = this.#jobCentreU;
    level.valid = true;
    level.sunX = this.#jobSunX;
    level.sunY = this.#jobSunY;
    level.sunZ = this.#jobSunZ;
    level.updatedFrame = this.#frame;
    this.#job = -1;
    this.stats.updates++;
  }
}
