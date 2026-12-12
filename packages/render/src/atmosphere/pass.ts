// Aerial perspective pass (order 300; docs/tasks/render-atmosphere.md, plan section 8).
// Discovered automatically by packages/render/src/frame/passes.ts (`src/*/pass.ts`).
//
// Precomputes Hillaire-style flat-slab transmittance and in-scatter LUTs (rebuilt only on
// ring or sun/atmosphere change) using the sky pass's shared `SKY_ATMOS_WGSL`, then applies
// hardware early-Z (`depthCompare: 'less'` at z = 0.0, `depthReadOnly: true`) so open-sky
// pixels (depth == 0.0) never enter the fragment shader, while terrain pixels receive exact
// near-slab + far-shell extinction and in-scatter via single-pass hardware HDR blending.
import {
  absS,
  FRAME_UNIFORMS_WGSL,
  type FrameContext,
  floorMod,
  PASS_ORDER,
  type RenderPass,
  type RenderPassFactory,
  type RingPos,
  type RingSpec,
  TILE_BASE_M,
} from '@arcward/core';
import { createLightSample, lightWgsl } from '@arcward/light';
import { applySharedColorViewport, type HifiFrameContext } from '../frame/hifi-hooks.ts';
import { SCENE_COLOR_FORMAT, SCENE_DEPTH_FORMAT } from '../frame/targets.ts';
import { ringFraction } from '../frame/view.ts';
import { SKY_ATMOS_WGSL, skyVerticalTau } from '../sky/atmosphere.ts';
import { CYLINDER_LIGHT_SOURCES_FLAG, hasCylinderLightSources } from '../sky/cylinder-sources.ts';
import { ringAirThicknessM } from '../sky/geometry.ts';
import { frameLightAtInto, frameLightUniforms } from '../sky/light-compat.ts';
import atmosphereBodyWgsl from './atmosphere.wgsl?raw';
import {
  ATMOS_LUT_HEIGHT,
  ATMOS_LUT_MAX_M,
  ATMOS_LUT_WGSL,
  ATMOS_LUT_WIDTH,
  frameAtmosSunCosFloor,
  frameAtmosWarmth,
} from './lut.ts';
import lutBodyWgsl from './lut.wgsl?raw';

/** Feature flag gating this pass until m1-integration turns it on by default. */
export const flag = 'render-atmosphere';

/** Superseded by `?flags=atmo-hifi`, which provides Hillaire froxel/sky-view aerial perspective (#736). */
export const supersededBy: readonly string[] = ['atmo-hifi'];

/** Full composed WGSL source for the LUT builder pass. */
export const ATMOS_LUT_SHADER_WGSL = `${SKY_ATMOS_WGSL}\n${ATMOS_LUT_WGSL}\n${lutBodyWgsl}`;

/** Builds the aerial perspective screen WGSL, enabling `shader-f16` color math when supported. */
export function buildAtmosShaderWgsl(useShaderF16 = false): string {
  const body = useShaderF16
    ? atmosphereBodyWgsl
        .replace('alias hf = f32;', 'alias hf = f16;')
        .replace('alias hvec3 = vec3<f32>;', 'alias hvec3 = vec3<f16>;')
        .replace('alias hvec4 = vec4<f32>;', 'alias hvec4 = vec4<f16>;')
    : atmosphereBodyWgsl;
  return `${useShaderF16 ? 'enable f16;\n' : ''}${FRAME_UNIFORMS_WGSL}\n${lightWgsl}\n${SKY_ATMOS_WGSL}\n${ATMOS_LUT_WGSL}\n${body}`;
}

/** Finite hue-preserving HDR in-scatter cap (matches `ATMOS_HDR_CAP` in `atmosphere.wgsl`). */
export const ATMOS_HDR_CAP = 32;

/** Full composed WGSL source for the aerial perspective screen pass (pure f32 fallback). */
export const ATMOS_SHADER_WGSL = buildAtmosShaderWgsl(false);

/** Full composed WGSL source for the aerial perspective screen pass (`shader-f16` color math). */
export const ATMOS_SHADER_F16_WGSL = buildAtmosShaderWgsl(true);

const GPU_STAGE_VERTEX = 0x1;
const GPU_STAGE_FRAGMENT = 0x2;
const GPU_BUF_COPY_DST = 0x8;
const GPU_BUF_UNIFORM = 0x40;
const GPU_TEX_BINDING = 0x4;
const GPU_TEX_RENDER_ATTACHMENT = 0x10;

const LUT_UNIFORM_FLOATS = 8; // 2 vec4s = 32 bytes
const LUT_UNIFORM_BYTES = LUT_UNIFORM_FLOATS * 4;

const BLEND_UNIFORM_BYTES = 16; // 1 vec4<f32> (x = warmth)

const ATMOS_UNIFORM_FLOATS = 48; // 8 vec4s + 4 vec4s fallbackLight = 192 bytes
const ATMOS_UNIFORM_BYTES = ATMOS_UNIFORM_FLOATS * 4;

const LUT_FORMAT: GPUTextureFormat = 'rgba16float';

// Slowest exponential in skyNearAtmosphere is exp(-0.75 * tau); at tau >= 20, exp(-15) <= 3.06e-7,
// matching the analytic horizon asymptote to zero rgba16float ULPs when clamped to ATMOS_LUT_MAX_M.
const ATMOS_LUT_SATURATION_TAU = 20;
const ATMOS_INSIDE_FAST_MAX_AIR_OVER_R = Math.fround(0.99);
const ATMOS_SKY_LIGHT_EPS_F32 = Math.fround(1e-5);
const ATMOS_VARIANT_SLOTS = 128;

const ATMOS_COLOR_TARGETS: GPUColorTargetState[] = [
  {
    format: SCENE_COLOR_FORMAT,
    // Single-pass HDR aerial perspective blend:
    //   dst.rgb = 1.0 * inScatter + transmittance * dst.rgb
    //   dst.a   = dst.a
    blend: {
      color: { srcFactor: 'one', dstFactor: 'src-alpha', operation: 'add' },
      alpha: { srcFactor: 'zero', dstFactor: 'one', operation: 'add' },
    },
  },
];

const ATMOS_DEPTH_STENCIL: GPUDepthStencilState = {
  format: SCENE_DEPTH_FORMAT,
  depthWriteEnabled: false,
  depthCompare: 'less',
};

export type AtmosSlabMode = 0 | 1 | 2;
export type AtmosSkyMode = 0 | 1 | 2;
/** Specialized `ATMOS_LIGHT_KIND` override (`0 = squares`, `1 = orbital`, `2 = artificial`, `3 = dynamic`). */
export type AtmosLightKind = 0 | 1 | 2 | 3;

/** Maps a ring's lighting scheme to its `ATMOS_LIGHT_KIND` specialization index. */
export function atmosLightKindForRing(ring: Pick<RingSpec, 'light'>): AtmosLightKind {
  switch (ring.light.kind) {
    case 'squares':
      return 0;
    case 'orbital':
      return 1;
    case 'artificial':
      return 2;
  }
}

/** Returns true when `m = ATMOS_LUT_MAX_M` already saturates `skyNearAtmosphere` (`tau >= 20`). */
export function shouldClampAtmosLut(verticalTau: number): boolean {
  return Math.fround(verticalTau) * ATMOS_LUT_MAX_M >= ATMOS_LUT_SATURATION_TAU;
}

/** Encodes `(slabMode, skyMode, clampLut, lightKind)` specialization overrides into a compact cache index. */
export function atmosPipelineKey(
  slabMode: AtmosSlabMode,
  skyMode: AtmosSkyMode,
  clampLut: boolean,
  lightKind: AtmosLightKind = 3,
): number {
  return ((lightKind & 3) << 5) | (slabMode << 3) | (skyMode << 1) | (clampLut ? 1 : 0);
}

const DYNAMIC_ATMOS_KEY = atmosPipelineKey(0, 0, false, 3);

/** Every pipeline key `selectAtmosPipelineKey` can return (all precompiled asynchronously in `init`). */
export const PRECOMPILED_ATMOS_KEYS: readonly number[] = [
  atmosPipelineKey(1, 1, true, 3),
  atmosPipelineKey(1, 2, true, 3),
  atmosPipelineKey(1, 1, false, 3),
  atmosPipelineKey(1, 2, false, 3),
  atmosPipelineKey(2, 2, true, 0),
  atmosPipelineKey(2, 2, true, 1),
  atmosPipelineKey(2, 2, true, 2),
  atmosPipelineKey(2, 2, true, 3),
  DYNAMIC_ATMOS_KEY,
];

/** Encodes the exact pipeline specialization key for the float32 uniform words in `AtmosUniforms`. */
export function selectAtmosPipelineKey(
  insideNearSlabF32: number,
  airOverRF32: number,
  airMinusHF32: number,
  rcF32: number,
  verticalTauF32: number,
  skyLightF32: number,
  lightKind: AtmosLightKind = 3,
): number {
  if (insideNearSlabF32 <= 0.5) {
    // Above/outside the local slab: m1 is identically 0, so collapse near-slab override axes
    // and specialize the far-shell (m2) lighting branch on `ATMOS_LIGHT_KIND`.
    return atmosPipelineKey(2, 2, true, lightKind);
  }
  if (!(airOverRF32 < ATMOS_INSIDE_FAST_MAX_AIR_OVER_R && airMinusHF32 >= 0 && rcF32 > 0)) {
    return DYNAMIC_ATMOS_KEY;
  }
  const clampLut = shouldClampAtmosLut(verticalTauF32);
  const skyMode: AtmosSkyMode = skyLightF32 > ATMOS_SKY_LIGHT_EPS_F32 ? 1 : 2;
  return atmosPipelineKey(1, skyMode, clampLut, 3);
}

const SCATTER_BLEND_WGSL = /* wgsl */ `
@group(0) @binding(0) var<uniform> blendParams: vec4<f32>;
@group(0) @binding(1) var dayTex: texture_2d<f32>;
@group(0) @binding(2) var warmTex: texture_2d<f32>;

@vertex
fn vs(@builtin(vertex_index) vid: u32) -> @builtin(position) vec4<f32> {
  let x = f32(i32(vid & 1u) * 4 - 1);
  let y = f32(i32(vid >> 1u) * 4 - 1);
  return vec4<f32>(x, y, 0.0, 1.0);
}

@fragment
fn fs(@builtin(position) pos: vec4<f32>) -> @location(0) vec4<f32> {
  let dims = vec2<i32>(textureDimensions(dayTex, 0));
  if (dims.x <= 0 || dims.y <= 0) {
    return vec4<f32>(0.0);
  }
  let ij = clamp(vec2<i32>(pos.xy), vec2<i32>(0), dims - vec2<i32>(1));
  return textureLoad(dayTex, ij, 0) + blendParams.x * textureLoad(warmTex, ij, 0);
}
`;

export interface AtmospherePassStats {
  lutRebuilds: number;
  lastEncodeCpuMs: number;
  lastUploadedBytes: number;
  enabled: boolean;
}

/**
 * Overflow-safe along-ring arc coordinate wrapped into `[0, circ)` using `TILE_BASE_M` modular
 * arithmetic so extreme tile indices (`ts0 = 5 * 2 ** 1018`) stay exact without `absS` overflow.
 */
export function wrapAtmosAbsS(pos: Readonly<Pick<RingPos, 'ts0' | 's'>>, circ: number): number {
  if (
    !(circ > 0) ||
    !Number.isFinite(circ) ||
    !Number.isFinite(pos.ts0) ||
    !Number.isFinite(pos.s)
  ) {
    return 0;
  }
  const tilesPerCirc = circ / TILE_BASE_M;
  if (Number.isFinite(tilesPerCirc) && tilesPerCirc > 0 && Number.isInteger(tilesPerCirc)) {
    const wrappedTiles = floorMod(pos.ts0, tilesPerCirc);
    const wrapped = floorMod(wrappedTiles * TILE_BASE_M + pos.s, circ);
    return Number.isFinite(wrapped) ? (wrapped === 0 ? 0 : wrapped) : 0;
  }
  const direct = absS(pos as RingPos);
  if (Number.isFinite(direct)) {
    const wrapped = floorMod(direct, circ);
    return Number.isFinite(wrapped) ? (wrapped === 0 ? 0 : wrapped) : 0;
  }
  const reducedTiles = floorMod(pos.ts0, circ);
  const wrapped = floorMod(reducedTiles * TILE_BASE_M + pos.s, circ);
  return Number.isFinite(wrapped) ? (wrapped === 0 ? 0 : wrapped) : 0;
}

function safeDestroy(resource: { destroy(): void } | null | undefined): void {
  try {
    resource?.destroy();
  } catch {
    // Ignore device-lost / double-destroy errors during teardown.
  }
}

function finiteOr(v: number, fallback = 0): number {
  return Number.isFinite(v) ? v : fallback;
}

function finiteNonNeg(v: number, fallback = 0): number {
  return Number.isFinite(v) && v >= 0 ? v : fallback;
}

export class AtmospherePass implements RenderPass {
  readonly name = 'atmosphere';
  readonly order = PASS_ORDER.atmosphere;

  #device: GPUDevice | null = null;
  #initToken = 0;
  #lutPipeline: GPURenderPipeline | null = null;
  #lutBindGroup: GPUBindGroup | null = null;
  #lutParamsBuffer: GPUBuffer | null = null;
  #transmittanceTex: GPUTexture | null = null;
  #dayScatterTex: GPUTexture | null = null;
  #warmDeltaTex: GPUTexture | null = null;
  #blendedScatterTex: GPUTexture | null = null;
  #dayScatterView: GPUTextureView | null = null;
  #blendedScatterView: GPUTextureView | null = null;

  #blendPipeline: GPURenderPipeline | null = null;
  #blendBindGroup: GPUBindGroup | null = null;
  #blendParamsBuffer: GPUBuffer | null = null;

  #pipelinesReady = false;
  readonly #pipelines: (GPURenderPipeline | null)[] = new Array<GPURenderPipeline | null>(
    ATMOS_VARIANT_SLOTS,
  ).fill(null);
  #layout: GPUBindGroupLayout | null = null;
  #paramsBuffer: GPUBuffer | null = null;
  #sampler: GPUSampler | null = null;
  #bindGroup: GPUBindGroup | null = null;
  #boundFrameUniforms: GPUBuffer | null = null;
  #boundDepthView: GPUTextureView | null = null;
  #boundScatterView: GPUTextureView | null = null;

  #lutDirty = true;
  #blendedDirty = true;
  #blendedWarmth = Number.NaN;
  #lutRebuilds = 0;
  #lastEncodeCpuMs = 0;
  #lastUploadedBytes = 0;
  #enabled = true;
  #useShaderF16 = false;

  // Cached LUT key: verticalTau + tintRGB(3) + starColor(3) = 7 floats.
  readonly #lastLutKey = new Float64Array(7);
  readonly #lutUniformData = new Float32Array(LUT_UNIFORM_FLOATS);
  readonly #blendUniformData = new Float32Array(4);
  readonly #uniformData = new Float32Array(ATMOS_UNIFORM_FLOATS);
  readonly #uniformWords = new Uint32Array(
    this.#uniformData.buffer,
    this.#uniformData.byteOffset,
    this.#uniformData.length,
  );
  readonly #uploadedUniformWords = new Uint32Array(ATMOS_UNIFORM_FLOATS);
  #uploadedUniformValid = false;
  readonly #fallbackLight = new Float32Array(16);
  readonly #localLight = createLightSample();
  /** `?flags=cylinder-light-sources`: a closed cylinder's air is lit by its own sources, as the frame light is. */
  #cylinderSources = false;

  // Reusable render pass descriptors (zero per-frame heap allocation).
  readonly #blendAttachment: GPURenderPassColorAttachment = {
    view: undefined as unknown as GPUTextureView,
    loadOp: 'clear',
    storeOp: 'store',
    clearValue: { r: 0, g: 0, b: 0, a: 0 },
  };
  readonly #blendPassDesc: GPURenderPassDescriptor = {
    label: 'atmosphere scatter blend',
    colorAttachments: [this.#blendAttachment],
  };
  readonly #lutAttachments: [
    GPURenderPassColorAttachment,
    GPURenderPassColorAttachment,
    GPURenderPassColorAttachment,
  ] = [
    {
      view: undefined as unknown as GPUTextureView,
      loadOp: 'clear',
      storeOp: 'store',
      clearValue: { r: 1, g: 1, b: 1, a: 1 },
    },
    {
      view: undefined as unknown as GPUTextureView,
      loadOp: 'clear',
      storeOp: 'store',
      clearValue: { r: 0, g: 0, b: 0, a: 0 },
    },
    {
      view: undefined as unknown as GPUTextureView,
      loadOp: 'clear',
      storeOp: 'store',
      clearValue: { r: 0, g: 0, b: 0, a: 1 },
    },
  ];
  readonly #lutPassDesc: GPURenderPassDescriptor = {
    label: 'atmosphere lut',
    colorAttachments: this.#lutAttachments,
  };

  readonly #color: GPURenderPassColorAttachment = {
    view: undefined as unknown as GPUTextureView,
    loadOp: 'load',
    storeOp: 'store',
  };
  readonly #depth: GPURenderPassDepthStencilAttachment = {
    view: undefined as unknown as GPUTextureView,
    depthReadOnly: true,
  };
  readonly #passDesc: GPURenderPassDescriptor = {
    label: 'atmosphere',
    colorAttachments: [this.#color],
    depthStencilAttachment: this.#depth,
  };

  /** True when the active device enabled `shader-f16` aerial-perspective color math. */
  get usingF16(): boolean {
    return this.#useShaderF16;
  }

  get stats(): AtmospherePassStats {
    return {
      lutRebuilds: this.#lutRebuilds,
      lastEncodeCpuMs: this.#lastEncodeCpuMs,
      lastUploadedBytes: this.#lastUploadedBytes,
      enabled: this.#enabled,
    };
  }

  /** Enables or bypasses aerial perspective (used by the workbench seam comparison toggle). */
  setEnabled(enabled: boolean): void {
    this.#enabled = enabled;
  }

  /** Forces the precomputed LUTs to rebuild on the next encoded frame. */
  invalidateLuts(): void {
    this.#lutDirty = true;
  }

  /** Called by the Renderer with the page flags each time the pass is mounted, before its first `encode`. */
  setRenderFlags(flags: ReadonlySet<string>): void {
    this.#cylinderSources = flags.has(CYLINDER_LIGHT_SOURCES_FLAG);
  }

  async init(device: GPUDevice, ring: RingSpec): Promise<void> {
    this.destroy();
    const token = ++this.#initToken;
    this.#lutDirty = true;
    this.#blendedDirty = true;
    this.#blendedWarmth = Number.NaN;
    this.#lastLutKey.fill(Number.NaN);

    let transmittanceTex: GPUTexture | null = null;
    let dayScatterTex: GPUTexture | null = null;
    let warmDeltaTex: GPUTexture | null = null;
    let blendedScatterTex: GPUTexture | null = null;
    let lutParamsBuffer: GPUBuffer | null = null;
    let blendParamsBuffer: GPUBuffer | null = null;
    let paramsBuffer: GPUBuffer | null = null;

    try {
      const stageVertex =
        typeof GPUShaderStage !== 'undefined' ? GPUShaderStage.VERTEX : GPU_STAGE_VERTEX;
      const stageFragment =
        typeof GPUShaderStage !== 'undefined' ? GPUShaderStage.FRAGMENT : GPU_STAGE_FRAGMENT;
      const bufUniformDst =
        typeof GPUBufferUsage !== 'undefined'
          ? GPUBufferUsage.UNIFORM | GPUBufferUsage.COPY_DST
          : GPU_BUF_UNIFORM | GPU_BUF_COPY_DST;
      const texLutUsage =
        typeof GPUTextureUsage !== 'undefined'
          ? GPUTextureUsage.RENDER_ATTACHMENT | GPUTextureUsage.TEXTURE_BINDING
          : GPU_TEX_RENDER_ATTACHMENT | GPU_TEX_BINDING;

      // 1. Create bind-group layouts & shader modules and compile ALL 8 render pipelines
      //    concurrently BEFORE allocating any GPU textures/buffers so stale or cancelled
      //    initializations never leak VRAM or pay 3 serial pipeline-compile stalls.
      const lutLayout = device.createBindGroupLayout({
        label: 'atmosphere lut',
        entries: [{ binding: 0, visibility: stageFragment, buffer: { type: 'uniform' } }],
      });
      const blendLayout = device.createBindGroupLayout({
        label: 'atmosphere scatter blend',
        entries: [
          { binding: 0, visibility: stageFragment, buffer: { type: 'uniform' } },
          { binding: 1, visibility: stageFragment, texture: { sampleType: 'float' } },
          { binding: 2, visibility: stageFragment, texture: { sampleType: 'float' } },
        ],
      });
      const layout = device.createBindGroupLayout({
        label: 'atmosphere',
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
          { binding: 3, visibility: stageFragment, texture: { sampleType: 'float' } },
          { binding: 4, visibility: stageFragment, sampler: { type: 'filtering' } },
        ],
      });

      const lutModule = device.createShaderModule({
        label: 'atmosphere lut',
        code: ATMOS_LUT_SHADER_WGSL,
      });
      const blendModule = device.createShaderModule({
        label: 'atmosphere scatter blend',
        code: SCATTER_BLEND_WGSL,
      });
      const wantsF16 = Boolean(device.features?.has('shader-f16'));

      const lutPipelineLayout = device.createPipelineLayout({ bindGroupLayouts: [lutLayout] });
      const blendPipelineLayout = device.createPipelineLayout({ bindGroupLayouts: [blendLayout] });
      const pipelineLayout = device.createPipelineLayout({ bindGroupLayouts: [layout] });

      const compilePipeline = (desc: GPURenderPipelineDescriptor): Promise<GPURenderPipeline> =>
        typeof device.createRenderPipelineAsync === 'function'
          ? device.createRenderPipelineAsync(desc)
          : Promise.resolve(device.createRenderPipeline(desc));

      const compileAll = async (f16: boolean) => {
        const screenModule = device.createShaderModule({
          label: f16 ? 'atmosphere.f16' : 'atmosphere',
          code: f16 ? ATMOS_SHADER_F16_WGSL : ATMOS_SHADER_WGSL,
        });
        return Promise.all([
          compilePipeline({
            label: 'atmosphere lut',
            layout: lutPipelineLayout,
            vertex: { module: lutModule, entryPoint: 'vs' },
            fragment: {
              module: lutModule,
              entryPoint: 'fs',
              targets: [{ format: LUT_FORMAT }, { format: LUT_FORMAT }, { format: LUT_FORMAT }],
            },
            primitive: { topology: 'triangle-list' },
          }),
          compilePipeline({
            label: 'atmosphere scatter blend',
            layout: blendPipelineLayout,
            vertex: { module: blendModule, entryPoint: 'vs' },
            fragment: {
              module: blendModule,
              entryPoint: 'fs',
              targets: [{ format: LUT_FORMAT }],
            },
            primitive: { topology: 'triangle-list' },
          }),
          ...PRECOMPILED_ATMOS_KEYS.map((key) =>
            compilePipeline(this.#pipelineDescriptor(screenModule, pipelineLayout, key)),
          ),
        ]);
      };

      let useShaderF16 = wantsF16;
      let allPipelines: GPURenderPipeline[];
      try {
        allPipelines = await compileAll(wantsF16);
      } catch (err) {
        if (!wantsF16 || this.#initToken !== token) {
          throw err;
        }
        useShaderF16 = false;
        allPipelines = await compileAll(false);
      }
      const [lutPipeline, blendPipeline, ...compiled] = allPipelines;
      if (this.#initToken !== token || !lutPipeline || !blendPipeline) return;

      // 2. Allocate LUT textures (256x64 rgba16float x 4 = 512 KB VRAM), uniform buffers,
      //    sampler, and static bind groups only after #initToken is confirmed live.
      const lutUsage = texLutUsage;
      const lutSize = { width: ATMOS_LUT_WIDTH, height: ATMOS_LUT_HEIGHT };
      transmittanceTex = device.createTexture({
        label: 'atmosphere transmittance lut',
        size: lutSize,
        format: LUT_FORMAT,
        usage: lutUsage,
      });
      dayScatterTex = device.createTexture({
        label: 'atmosphere day-scatter lut',
        size: lutSize,
        format: LUT_FORMAT,
        usage: lutUsage,
      });
      warmDeltaTex = device.createTexture({
        label: 'atmosphere warm-delta lut',
        size: lutSize,
        format: LUT_FORMAT,
        usage: lutUsage,
      });
      blendedScatterTex = device.createTexture({
        label: 'atmosphere blended-scatter lut',
        size: lutSize,
        format: LUT_FORMAT,
        usage: lutUsage,
      });
      const transmittanceView = transmittanceTex.createView();
      const dayScatterView = dayScatterTex.createView();
      const warmDeltaView = warmDeltaTex.createView();
      const blendedScatterView = blendedScatterTex.createView();

      lutParamsBuffer = device.createBuffer({
        label: 'atmosphere lut uniforms',
        size: LUT_UNIFORM_BYTES,
        usage: bufUniformDst,
      });
      const lutBindGroup = device.createBindGroup({
        label: 'atmosphere lut',
        layout: lutLayout,
        entries: [{ binding: 0, resource: { buffer: lutParamsBuffer } }],
      });

      blendParamsBuffer = device.createBuffer({
        label: 'atmosphere scatter blend uniforms',
        size: BLEND_UNIFORM_BYTES,
        usage: bufUniformDst,
      });
      const blendBindGroup = device.createBindGroup({
        label: 'atmosphere scatter blend',
        layout: blendLayout,
        entries: [
          { binding: 0, resource: { buffer: blendParamsBuffer } },
          { binding: 1, resource: dayScatterView },
          { binding: 2, resource: warmDeltaView },
        ],
      });

      paramsBuffer = device.createBuffer({
        label: 'atmosphere uniforms',
        size: ATMOS_UNIFORM_BYTES,
        usage: bufUniformDst,
      });
      const sampler = device.createSampler({
        label: 'atmosphere lut sampler',
        addressModeU: 'clamp-to-edge',
        addressModeV: 'clamp-to-edge',
        magFilter: 'linear',
        minFilter: 'linear',
      });

      // Commit all resources atomically.
      this.#device = device;
      this.#useShaderF16 = useShaderF16;
      this.#transmittanceTex = transmittanceTex;
      this.#dayScatterTex = dayScatterTex;
      this.#warmDeltaTex = warmDeltaTex;
      this.#blendedScatterTex = blendedScatterTex;
      this.#dayScatterView = dayScatterView;
      this.#blendedScatterView = blendedScatterView;
      this.#lutAttachments[0].view = transmittanceView;
      this.#lutAttachments[1].view = dayScatterView;
      this.#lutAttachments[2].view = warmDeltaView;
      this.#blendAttachment.view = blendedScatterView;
      this.#lutParamsBuffer = lutParamsBuffer;
      this.#lutBindGroup = lutBindGroup;
      this.#lutPipeline = lutPipeline;
      this.#blendParamsBuffer = blendParamsBuffer;
      this.#blendBindGroup = blendBindGroup;
      this.#blendPipeline = blendPipeline;
      this.#layout = layout;
      this.#paramsBuffer = paramsBuffer;
      this.#sampler = sampler;
      this.#pipelines.fill(null);
      for (let i = 0; i < PRECOMPILED_ATMOS_KEYS.length; i++) {
        const key = PRECOMPILED_ATMOS_KEYS[i];
        const pipeline = compiled[i];
        if (key !== undefined && pipeline) this.#pipelines[key] = pipeline;
      }
      this.#pipelinesReady = true;
      this.#uploadedUniformValid = false;
      this.#lastUploadedBytes = 0;
      // Ownership transferred to `this`; null local handles so catch doesn't double-destroy.
      transmittanceTex = null;
      dayScatterTex = null;
      warmDeltaTex = null;
      blendedScatterTex = null;
      lutParamsBuffer = null;
      blendParamsBuffer = null;
      paramsBuffer = null;

      // Pre-build LUTs immediately when the initial ring has a valid non-vacuum atmosphere.
      const initTau = finiteNonNeg(skyVerticalTau(ring));
      const initAirM = finiteNonNeg(ringAirThicknessM(ring));
      if (
        Number.isFinite(ring.radiusM) &&
        ring.radiusM > 0 &&
        Number.isFinite(ring.widthM) &&
        ring.widthM > 0 &&
        Number.isFinite(ring.circumferenceM) &&
        ring.circumferenceM > 0 &&
        Math.fround(initTau) > 0 &&
        Math.fround(initAirM) > 0
      ) {
        const encoder = device.createCommandEncoder({ label: 'atmosphere init lut' });
        this.#rebuildLutsIfNeeded(device, encoder, ring);
        device.queue.submit([encoder.finish()]);
      }
    } catch (err) {
      try {
        lutParamsBuffer?.destroy();
      } catch {}
      try {
        blendParamsBuffer?.destroy();
      } catch {}
      try {
        paramsBuffer?.destroy();
      } catch {}
      try {
        transmittanceTex?.destroy();
      } catch {}
      try {
        dayScatterTex?.destroy();
      } catch {}
      try {
        warmDeltaTex?.destroy();
      } catch {}
      try {
        blendedScatterTex?.destroy();
      } catch {}
      if (this.#initToken === token) this.destroy();
      throw err;
    }
  }

  #pipelineDescriptor(
    module: GPUShaderModule,
    layout: GPUPipelineLayout,
    key: number,
  ): GPURenderPipelineDescriptor {
    const lightKind = (key >> 5) & 3;
    const slabMode = (key >> 3) & 3;
    const skyMode = (key >> 1) & 3;
    const clampLut = (key & 1) !== 0 ? 1 : 0;
    return {
      label: `atmosphere s${slabMode} k${skyMode} c${clampLut} l${lightKind}`,
      layout,
      vertex: { module, entryPoint: 'vs' },
      fragment: {
        module,
        entryPoint: 'fs',
        constants: {
          ATMOS_SLAB_MODE: slabMode,
          ATMOS_SKY_MODE: skyMode,
          ATMOS_CLAMP_LUT: clampLut,
          ATMOS_LIGHT_KIND: lightKind,
        },
        targets: ATMOS_COLOR_TARGETS,
      },
      depthStencil: ATMOS_DEPTH_STENCIL,
      primitive: { topology: 'triangle-list' },
    };
  }

  setRing(_ring: RingSpec): void {
    this.#lutDirty = true;
  }

  #rebuildLutsIfNeeded(device: GPUDevice, encoder: GPUCommandEncoder, ring: RingSpec): boolean {
    const lutPipeline = this.#lutPipeline;
    const lutBindGroup = this.#lutBindGroup;
    const lutParamsBuffer = this.#lutParamsBuffer;
    if (!lutPipeline || !lutBindGroup || !lutParamsBuffer) return false;

    const verticalTau = finiteNonNeg(skyVerticalTau(ring));
    const tint = ring.atmosphere.tintRGB;
    const star = ring.star.colorRGB;
    const t0 = finiteNonNeg(tint[0]);
    const t1 = finiteNonNeg(tint[1]);
    const t2 = finiteNonNeg(tint[2]);
    const s0 = finiteNonNeg(star[0], 1);
    const s1 = finiteNonNeg(star[1], 1);
    const s2 = finiteNonNeg(star[2], 1);
    const k = this.#lastLutKey;
    const changed =
      this.#lutDirty ||
      k[0] !== verticalTau ||
      k[1] !== t0 ||
      k[2] !== t1 ||
      k[3] !== t2 ||
      k[4] !== s0 ||
      k[5] !== s1 ||
      k[6] !== s2;
    if (!changed) return false;

    const ld = this.#lutUniformData;
    ld[0] = verticalTau;
    ld[1] = t0;
    ld[2] = t1;
    ld[3] = t2;
    ld[4] = s0;
    ld[5] = s1;
    ld[6] = s2;
    ld[7] = 0;
    device.queue.writeBuffer(lutParamsBuffer, 0, ld.buffer, ld.byteOffset, LUT_UNIFORM_BYTES);
    this.#lastUploadedBytes += LUT_UNIFORM_BYTES;

    let pass: GPURenderPassEncoder | null = null;
    try {
      pass = encoder.beginRenderPass(this.#lutPassDesc);
      pass.setPipeline(lutPipeline);
      pass.setBindGroup(0, lutBindGroup);
      pass.draw(3);
    } finally {
      pass?.end();
    }
    k[0] = verticalTau;
    k[1] = t0;
    k[2] = t1;
    k[3] = t2;
    k[4] = s0;
    k[5] = s1;
    k[6] = s2;
    this.#lutDirty = false;
    this.#lutRebuilds++;
    this.#blendedDirty = true;
    this.#blendedWarmth = Number.NaN;
    return true;
  }

  encode(ctx: FrameContext): void {
    const t0 = performance.now();
    this.#lastUploadedBytes = 0;
    try {
      if (!this.#enabled) return;

      const device = this.#device;
      const layout = this.#layout;
      const paramsBuffer = this.#paramsBuffer;
      const sampler = this.#sampler;
      const dView = this.#dayScatterView;
      const bView = this.#blendedScatterView;
      const blendPipeline = this.#blendPipeline;
      const blendBindGroup = this.#blendBindGroup;
      const blendParamsBuffer = this.#blendParamsBuffer;
      if (
        !device ||
        !this.#pipelinesReady ||
        !layout ||
        !paramsBuffer ||
        !sampler ||
        !dView ||
        !bView ||
        !blendPipeline ||
        !blendBindGroup ||
        !blendParamsBuffer ||
        !ctx?.ring ||
        !ctx.view ||
        !ctx.frameUniforms ||
        !ctx.depthView
      ) {
        return;
      }

      const hifiCtx = ctx as HifiFrameContext;
      const rawW =
        hifiCtx.targets &&
        Number.isFinite(hifiCtx.targets.internalWidth) &&
        hifiCtx.targets.internalWidth >= 1
          ? hifiCtx.targets.internalWidth
          : ctx.width;
      const rawH =
        hifiCtx.targets &&
        Number.isFinite(hifiCtx.targets.internalHeight) &&
        hifiCtx.targets.internalHeight >= 1
          ? hifiCtx.targets.internalHeight
          : ctx.height;
      if (!Number.isFinite(rawW) || !Number.isFinite(rawH) || rawW < 1 || rawH < 1) {
        return;
      }

      const hasEncoder = Boolean(ctx.encoder && typeof ctx.encoder.beginRenderPass === 'function');
      const sharedCand = hifiCtx.sharedColorPass;
      const canCoalesceInitial = Boolean(
        sharedCand?.encoder && sharedCand.hasDepth && sharedCand.hasReadOnlyDepth,
      );
      const canStandalone = Boolean(ctx.colorView && hasEncoder);
      if (!canCoalesceInitial && !canStandalone) {
        return;
      }

      const ring = ctx.ring;
      const R = ring.radiusM;
      const widthM = ring.widthM;
      const circumferenceM = ring.circumferenceM;
      const verticalTau = finiteNonNeg(skyVerticalTau(ring));
      const airThicknessM = finiteNonNeg(ringAirThicknessM(ring));
      if (
        !Number.isFinite(R) ||
        R <= 0 ||
        !Number.isFinite(widthM) ||
        widthM <= 0 ||
        !Number.isFinite(circumferenceM) ||
        circumferenceM <= 0 ||
        Math.fround(verticalTau) <= 0 ||
        Math.fround(airThicknessM) <= 0
      ) {
        return;
      }

      // Rebuild precomputed Hillaire LUTs only when ring atmosphere or star colour changes
      // (after confirming the ring has a valid non-vacuum atmosphere). Track whether any sub-pass
      // ran on `ctx.encoder` since `ColorPassCoalescer` flushes an open `sharedColorPass` on any
      // intervening `beginRenderPass`.
      let ranSubPass = hasEncoder ? this.#rebuildLutsIfNeeded(device, ctx.encoder, ring) : false;

      // Float64 camera & slab ratios on CPU (precision rule 5, zero heap allocations).
      const halfW = 0.5 * widthM;
      const viewTs0 = finiteOr(ctx.view.ts0);
      const viewS = finiteOr(ctx.view.s);
      const viewU = finiteOr(ctx.view.u);
      const viewH = finiteOr(ctx.view.h);
      const timeS = finiteOr(ctx.timeS);
      const rawCamSNorm = ringFraction(viewTs0, viewS, circumferenceM);
      const camSNorm = Number.isFinite(rawCamSNorm) ? rawCamSNorm : 0;
      const eh = viewH / R;
      const rc = 1 - eh;
      const airOverR = airThicknessM / R;
      const cAir = (airOverR - eh) * (2 - airOverR - eh);
      const u0Norm = viewU / halfW;
      const u0OverR = viewU / R;
      const insideNearSlab = eh > -0.1 && eh < airOverR && Math.abs(u0Norm) <= 1 ? 1 : 0;

      // Hoist camera-local illumination, warmth, and solar phase direction onto CPU once per frame.
      const camUClamped = Math.min(halfW, Math.max(-halfW, viewU));
      const safeAbsS = wrapAtmosAbsS(ctx.view, circumferenceM);
      const localLight = this.#localLight;
      frameLightAtInto(ring, safeAbsS, camUClamped, timeS, localLight, this.#cylinderSources);
      const fromSources = this.#cylinderSources && hasCylinderLightSources(ring);
      const rawWarmth = frameAtmosWarmth(
        ring,
        safeAbsS,
        timeS,
        localLight.sunVisible,
        localLight.sunDirLocal[2],
        this.#cylinderSources,
      );
      const warmth = Number.isFinite(rawWarmth) ? Math.min(1, Math.max(0, rawWarmth)) : 0;

      let scatterView = dView;
      if (warmth > 1e-4) {
        if (hasEncoder && (this.#blendedDirty || Math.abs(warmth - this.#blendedWarmth) > 5e-4)) {
          this.#blendUniformData[0] = warmth;
          device.queue.writeBuffer(
            blendParamsBuffer,
            0,
            this.#blendUniformData.buffer,
            this.#blendUniformData.byteOffset,
            BLEND_UNIFORM_BYTES,
          );
          this.#lastUploadedBytes += BLEND_UNIFORM_BYTES;
          let blendPass: GPURenderPassEncoder | null = null;
          try {
            ranSubPass = true;
            blendPass = ctx.encoder.beginRenderPass(this.#blendPassDesc);
            blendPass.setPipeline(blendPipeline);
            blendPass.setBindGroup(0, blendBindGroup);
            blendPass.draw(3);
          } finally {
            blendPass?.end();
          }
          this.#blendedWarmth = warmth;
          this.#blendedDirty = false;
        }
        if (!this.#blendedDirty) {
          scatterView = bView;
        }
      }

      const shared = !ranSubPass && canCoalesceInitial ? sharedCand : undefined;
      if (!shared && !canStandalone) {
        return;
      }

      if (
        !this.#bindGroup ||
        this.#boundFrameUniforms !== ctx.frameUniforms ||
        this.#boundDepthView !== ctx.depthView ||
        this.#boundScatterView !== scatterView
      ) {
        this.#bindGroup = device.createBindGroup({
          label: 'atmosphere',
          layout,
          entries: [
            { binding: 0, resource: { buffer: ctx.frameUniforms } },
            { binding: 1, resource: { buffer: paramsBuffer } },
            { binding: 2, resource: ctx.depthView },
            { binding: 3, resource: scatterView },
            { binding: 4, resource: sampler },
          ],
        });
        this.#boundFrameUniforms = ctx.frameUniforms;
        this.#boundDepthView = ctx.depthView;
        this.#boundScatterView = scatterView;
      }

      let sunDx = 0;
      let sunDy = 0;
      let sunDz = 1;
      let sunCosFloor = -1;
      if (fromSources) {
        // The sources' light, from the axis side of the floor (frameAtmosSunCosFloor).
        sunDx = localLight.sunDirLocal[0];
        sunDy = localLight.sunDirLocal[1];
        sunDz = localLight.sunDirLocal[2];
        sunCosFloor = frameAtmosSunCosFloor(ring, this.#cylinderSources);
      } else if (ring.light.kind === 'squares') {
        const sy = -u0OverR;
        const sz = rc;
        const len = Math.max(Math.hypot(sy, sz), 1e-5);
        if (Number.isFinite(len)) {
          sunDy = sy / len;
          sunDz = sz / len;
        }
      } else if (ring.light.kind === 'orbital') {
        const sd = localLight.sunDirLocal;
        const sx = finiteOr(sd[0]);
        const sy = finiteOr(sd[1]);
        const sz = finiteOr(sd[2], 1);
        const len = Math.max(Math.hypot(sx, sy, sz), 1e-5);
        if (Number.isFinite(len)) {
          sunDx = sx / len;
          sunDy = sy / len;
          sunDz = sz / len;
        }
      } else {
        sunCosFloor = 0;
      }

      const tint = ring.atmosphere.tintRGB;
      const tintR = finiteNonNeg(tint[0]);
      const tintG = finiteNonNeg(tint[1]);
      const tintB = finiteNonNeg(tint[2]);
      const star = ring.star.colorRGB;
      const d = this.#uniformData;
      d[0] = camSNorm;
      d[1] = eh;
      d[2] = rc;
      d[3] = cAir;
      d[4] = u0Norm;
      d[5] = 1 / airThicknessM;
      d[6] = airOverR;
      d[7] = verticalTau;
      d[8] = airThicknessM;
      d[9] = airThicknessM - viewH;
      d[10] = 2 - airOverR - eh;
      d[11] = 1 / halfW;
      d[12] = halfW - viewU;
      d[13] = halfW + viewU;
      d[14] = R;
      d[15] = 1 / R;
      d[16] = tintR;
      d[17] = tintG;
      d[18] = tintB;
      d[19] = insideNearSlab;
      d[20] = finiteNonNeg(star[0], 1);
      d[21] = finiteNonNeg(star[1], 1);
      d[22] = finiteNonNeg(star[2], 1);
      d[23] = sunCosFloor;
      d[24] = finiteNonNeg(localLight.skyLight);
      d[25] = warmth;
      d[26] = sunDx;
      d[27] = sunDy;
      d[28] = sunDz;
      d[29] = tintR * 0.008;
      d[30] = tintG * 0.011;
      d[31] = tintB * 0.016;

      if ((d[7] ?? 0) <= 0 || (d[8] ?? 0) <= 0) {
        return;
      }
      const variantKey = selectAtmosPipelineKey(
        d[19] ?? 0,
        d[6] ?? 0,
        d[9] ?? 0,
        d[2] ?? 0,
        d[7] ?? 0,
        d[24] ?? 0,
        atmosLightKindForRing(ring),
      );
      const pipeline = this.#pipelines[variantKey] ?? this.#pipelines[DYNAMIC_ATMOS_KEY];
      if (!pipeline) {
        return;
      }

      frameLightUniforms(ring, timeS, this.#fallbackLight, this.#cylinderSources);
      for (let i = 0; i < 16; i++) {
        const v = this.#fallbackLight[i] ?? 0;
        d[32 + i] = Number.isFinite(v) ? v : 0;
      }

      let uniformDirty = !this.#uploadedUniformValid;
      if (!uniformDirty) {
        for (let i = 0; i < ATMOS_UNIFORM_FLOATS; i++) {
          if (this.#uniformWords[i] !== this.#uploadedUniformWords[i]) {
            uniformDirty = true;
            break;
          }
        }
      }
      if (uniformDirty) {
        device.queue.writeBuffer(paramsBuffer, 0, d.buffer, d.byteOffset, ATMOS_UNIFORM_BYTES);
        this.#uploadedUniformWords.set(this.#uniformWords);
        this.#uploadedUniformValid = true;
        this.#lastUploadedBytes += ATMOS_UNIFORM_BYTES;
      }

      if (shared?.encoder && shared.hasDepth && shared.hasReadOnlyDepth) {
        applySharedColorViewport(
          shared.encoder,
          hifiCtx.targets?.internalWidth,
          hifiCtx.targets?.internalHeight,
          ctx.width,
          ctx.height,
        );
        shared.encoder.setPipeline(pipeline);
        shared.encoder.setBindGroup(0, this.#bindGroup);
        shared.encoder.draw(3);
      } else {
        let pass: GPURenderPassEncoder | null = null;
        try {
          this.#color.view = ctx.colorView;
          this.#depth.view = ctx.depthView;
          pass = ctx.encoder.beginRenderPass(this.#passDesc);
          applySharedColorViewport(
            pass,
            hifiCtx.targets?.internalWidth,
            hifiCtx.targets?.internalHeight,
            ctx.width,
            ctx.height,
          );
          pass.setPipeline(pipeline);
          pass.setBindGroup(0, this.#bindGroup);
          pass.draw(3);
        } finally {
          try {
            pass?.end();
          } finally {
            this.#color.view = undefined as unknown as GPUTextureView;
            this.#depth.view = undefined as unknown as GPUTextureView;
          }
        }
      }
    } finally {
      this.#lastEncodeCpuMs = performance.now() - t0;
    }
  }

  destroy(): void {
    this.#initToken++;
    safeDestroy(this.#lutParamsBuffer);
    safeDestroy(this.#blendParamsBuffer);
    safeDestroy(this.#paramsBuffer);
    safeDestroy(this.#transmittanceTex);
    safeDestroy(this.#dayScatterTex);
    safeDestroy(this.#warmDeltaTex);
    safeDestroy(this.#blendedScatterTex);
    this.#lutParamsBuffer = null;
    this.#blendParamsBuffer = null;
    this.#paramsBuffer = null;
    this.#transmittanceTex = null;
    this.#dayScatterTex = null;
    this.#warmDeltaTex = null;
    this.#blendedScatterTex = null;
    this.#dayScatterView = null;
    this.#blendedScatterView = null;
    this.#lutAttachments[0].view = undefined as unknown as GPUTextureView;
    this.#lutAttachments[1].view = undefined as unknown as GPUTextureView;
    this.#lutAttachments[2].view = undefined as unknown as GPUTextureView;
    this.#blendAttachment.view = undefined as unknown as GPUTextureView;
    this.#color.view = undefined as unknown as GPUTextureView;
    this.#depth.view = undefined as unknown as GPUTextureView;
    this.#lutPipeline = null;
    this.#lutBindGroup = null;
    this.#blendPipeline = null;
    this.#blendBindGroup = null;
    this.#pipelinesReady = false;
    this.#pipelines.fill(null);
    this.#layout = null;
    this.#sampler = null;
    this.#bindGroup = null;
    this.#boundFrameUniforms = null;
    this.#boundDepthView = null;
    this.#boundScatterView = null;
    this.#blendedDirty = true;
    this.#blendedWarmth = Number.NaN;
    this.#uploadedUniformValid = false;
    this.#lastUploadedBytes = 0;
    this.#device = null;
    this.#useShaderF16 = false;
  }
}

export function createAtmospherePass(): AtmospherePass {
  return new AtmospherePass();
}

const factory: RenderPassFactory = () => createAtmospherePass();
export default factory;
