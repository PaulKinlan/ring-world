// M1.5 atmosphere prepare pass (order 20, behind ?flags=atmo-hifi):
//   - Precomputes Hillaire (2020) Transmittance & Multiple-Scattering LUTs on ring/dial changes
//   - Updates Sky-View LUT & 64-byte SkyLight irradiance buffer (AMBIENT) on sun/height shifts
//   - Ray-marches 3D Aerial-Perspective Froxel volume (16 slices laptop / 32 slices hero)
// Automatically discovered by `packages/render/src/frame/passes.ts` (`src/*/pass.ts`).
import {
  FRAME_UNIFORMS_WGSL,
  type FrameContext,
  PASS_ORDER,
  QUALITY_LEVEL_OF,
  type QualityLevel,
  type RenderPass,
  type RenderPassFactory,
  type RingSpec,
} from '@arcward/core';
import { createLightSample } from '@arcward/light';
import type { HifiFrameContext } from '../frame/hifi-hooks.ts';
import { CYLINDER_LIGHT_SOURCES_FLAG } from '../sky/cylinder-sources.ts';
import { SKY_LIGHT_WGSL } from '../sky/light-compat.ts';
import commonWgsl from './common.wgsl?raw';
import froxelBodyWgsl from './froxel.wgsl?raw';
import {
  buildHifiMsShaderWgsl,
  buildHifiSkyViewShaderWgsl,
  buildHifiTransShaderWgsl,
  HIFI_MULTI_SCATTER_SCALE_WGSL,
} from './lut-shaders.ts';
import { buildMultiScatterLutCpu, buildSkyViewLutCpu, buildTransmittanceLutCpu } from './luts.ts';
import { DeferredTextureRetirer } from './retire.ts';
import { HIFI_SKYLIGHT_WGSL, integrateSkyLightCpu } from './skylight.ts';
import skylightBodyWgsl from './skylight.wgsl?raw';
import {
  DEFAULT_HIFI_ART_DIALS,
  HIFI_ATMOS_QUALITY_SETTINGS,
  type HifiArtDials,
  type HifiAtmosphereResources,
  type HifiAtmosTierSettings,
  hifiAtmosSettingsForTier,
  type SkyLightSample,
} from './tiers.ts';
import {
  HIFI_ATMOS_UNIFORM_BYTES,
  HIFI_ATMOS_UNIFORM_FLOATS,
  packHifiAtmosUniforms,
} from './uniforms.ts';
import { hifiPrecisionHeaderWgsl } from './wgsl-precision.ts';

/** Feature flag gating this pass behind `?flags=atmo-hifi` so M1 output is unchanged by default. */
export const flag = 'atmo-hifi';

/** Builds the order-20 froxel compute shader with `f16` or `f32` precision aliases. */
export function buildHifiFroxelShaderWgsl(useF16 = false): string {
  return `${hifiPrecisionHeaderWgsl(useF16)}\n${FRAME_UNIFORMS_WGSL}\n${SKY_LIGHT_WGSL}\n${commonWgsl}\n${HIFI_MULTI_SCATTER_SCALE_WGSL}\n${froxelBodyWgsl}`;
}

/** Builds the order-20 skylight compute shader with `f16` or `f32` precision aliases. */
export function buildHifiSkyLightShaderWgsl(useF16 = false): string {
  return `${hifiPrecisionHeaderWgsl(useF16)}\n${FRAME_UNIFORMS_WGSL}\n${SKY_LIGHT_WGSL}\n${commonWgsl}\n${HIFI_SKYLIGHT_WGSL}\n${skylightBodyWgsl}`;
}

export const HIFI_FROXEL_SHADER_WGSL = buildHifiFroxelShaderWgsl(false);
export const HIFI_SKYLIGHT_SHADER_WGSL = buildHifiSkyLightShaderWgsl(false);

const LUT_FORMAT: GPUTextureFormat = 'rgba16float';
const SKYLIGHT_BUFFER_BYTES = 64; // 4 vec4<f32> = 64 bytes

// Numeric WebGPU bitflag fallbacks so headless Node environments without DOM GPU globals work cleanly.
const GPU_STAGE_COMPUTE = typeof GPUShaderStage !== 'undefined' ? GPUShaderStage.COMPUTE : 0x04;
const GPU_BUF_MAP_READ = typeof GPUBufferUsage !== 'undefined' ? GPUBufferUsage.MAP_READ : 0x01;
const GPU_BUF_COPY_SRC = typeof GPUBufferUsage !== 'undefined' ? GPUBufferUsage.COPY_SRC : 0x04;
const GPU_BUF_COPY_DST = typeof GPUBufferUsage !== 'undefined' ? GPUBufferUsage.COPY_DST : 0x08;
const GPU_BUF_UNIFORM = typeof GPUBufferUsage !== 'undefined' ? GPUBufferUsage.UNIFORM : 0x40;
const GPU_BUF_STORAGE = typeof GPUBufferUsage !== 'undefined' ? GPUBufferUsage.STORAGE : 0x80;
const GPU_TEX_BINDING =
  typeof GPUTextureUsage !== 'undefined' ? GPUTextureUsage.TEXTURE_BINDING : 0x04;
const GPU_TEX_STORAGE =
  typeof GPUTextureUsage !== 'undefined' ? GPUTextureUsage.STORAGE_BINDING : 0x08;
const GPU_MAP_READ = typeof GPUMapMode !== 'undefined' ? GPUMapMode.READ : 0x01;

export interface AtmosphereHifiPrepareStats {
  lutRebuilds: number;
  skyViewRebuilds: number;
  froxelUpdates: number;
  tier: QualityLevel;
  lastEncodeCpuMs: number;
  enabled: boolean;
  skyLight: SkyLightSample;
}

function safeDestroy(resource: { destroy(): void } | null | undefined): void {
  if (!resource) return;
  try {
    resource.destroy();
  } catch {
    // Ignore secondary GPU teardown errors (e.g., lost device).
  }
}

export class AtmosphereHifiPass implements RenderPass {
  readonly name = 'atmosphere-hifi';
  readonly order = PASS_ORDER.prepare;

  /** `?flags=cylinder-light-sources`: a closed cylinder's air is lit by its own sources, as the frame light is (`packHifiAtmosUniforms`). */
  #cylinderSources = false;

  #device: GPUDevice | null = null;
  #initToken = 0;
  #dials: HifiArtDials = { ...DEFAULT_HIFI_ART_DIALS };
  #tierOverride: QualityLevel | null = null;
  #enabled = true;
  #usingF16 = false;
  #reducedMotion = false;
  #lastUploadedBytes = 0;
  readonly #lastUploadedUniforms = new Float32Array(HIFI_ATMOS_UNIFORM_FLOATS);
  #hasUploadedUniforms = false;

  #paramsBuffer: GPUBuffer | null = null;
  #skyLightBuffer: GPUBuffer | null = null;
  #skyLightStaging: GPUBuffer | null = null;
  #readbackPending = false;
  #sampler: GPUSampler | null = null;

  #transTex: GPUTexture | null = null;
  #transView: GPUTextureView | null = null;
  #msTex: GPUTexture | null = null;
  #msView: GPUTextureView | null = null;
  #skyViewTex: GPUTexture | null = null;
  #skyViewView: GPUTextureView | null = null;
  #froxelTex: GPUTexture | null = null;
  #froxelView: GPUTextureView | null = null;
  #froxelSlicesAllocated = 0;
  readonly #retireTex = new DeferredTextureRetirer();
  readonly #computePassDesc: GPUComputePassDescriptor = { label: 'atmo-hifi compute' };

  #transPipe: GPUComputePipeline | null = null;
  #transBG: GPUBindGroup | null = null;
  #msPipe: GPUComputePipeline | null = null;
  #msBG: GPUBindGroup | null = null;
  #skyViewPipe: GPUComputePipeline | null = null;
  #skyViewBG: GPUBindGroup | null = null;
  #skyLightPipe: GPUComputePipeline | null = null;
  #skyLightLayout: GPUBindGroupLayout | null = null;
  #skyLightBG: GPUBindGroup | null = null;
  #froxelPipe: GPUComputePipeline | null = null;
  #froxelLayout: GPUBindGroupLayout | null = null;
  #froxelBG: GPUBindGroup | null = null;
  #boundFrameUniforms: GPUBuffer | null = null;

  #lutDirty = true;
  #skyViewDirty = true;
  #skyLightDirty = true;
  #lutRebuilds = 0;
  #skyViewRebuilds = 0;
  #froxelUpdates = 0;
  #lastEncodeCpuMs = 0;
  #activeTier: QualityLevel = 'hero';
  #isVacuum = false;

  // Keys to avoid redundant static LUT, Sky-View, and SkyLight dispatches on steady frames.
  readonly #lastStaticKey = new Float64Array(11);
  readonly #lastSkyViewKey = new Float64Array(5);
  readonly #lastSkyLightKey = new Float64Array(8);
  readonly #uniformData = new Float32Array(HIFI_ATMOS_UNIFORM_FLOATS);
  readonly #lightBlock = new Float32Array(16);
  readonly #localLight = createLightSample();

  // Cached GPU-readback SkyLight irradiance (updated asynchronously via 64 B staging buffer).
  #skyLightSample: SkyLightSample = {
    up: [0, 0, 0],
    side: [0, 0, 0],
    down: [0, 0, 0],
    sunAtCam: [0, 0, 0],
  };

  constructor(opts?: { reducedMotion?: boolean }) {
    this.#reducedMotion = Boolean(opts?.reducedMotion);
  }

  /** True when the active prepare compute pipelines compiled with hardware `shader-f16`. */
  get usingF16(): boolean {
    return this.#usingF16;
  }

  /** Alias of `usingF16` matching the shared render-pass f16 diagnostic contract. */
  get lastUsedF16(): boolean {
    return this.#usingF16;
  }

  get reducedMotion(): boolean {
    return this.#reducedMotion;
  }

  setReducedMotion(reduced: boolean): void {
    this.#reducedMotion = Boolean(reduced);
  }

  get lastUploadedBytes(): number {
    return this.#lastUploadedBytes;
  }

  get stats(): AtmosphereHifiPrepareStats {
    return {
      lutRebuilds: this.#lutRebuilds,
      skyViewRebuilds: this.#skyViewRebuilds,
      froxelUpdates: this.#froxelUpdates,
      tier: this.#activeTier,
      lastEncodeCpuMs: this.#lastEncodeCpuMs,
      enabled: this.#enabled,
      skyLight: this.#skyLightSample,
    };
  }

  get resources(): HifiAtmosphereResources | null {
    if (
      !this.#transView ||
      !this.#msView ||
      !this.#skyViewView ||
      !this.#froxelView ||
      !this.#sampler ||
      !this.#skyLightBuffer ||
      !this.#paramsBuffer
    ) {
      return null;
    }
    const cfg = HIFI_ATMOS_QUALITY_SETTINGS[this.#activeTier];
    return {
      transmittanceView: this.#transView,
      multiScatterView: this.#msView,
      skyView: this.#skyViewView,
      froxelView: this.#froxelView,
      lutSampler: this.#sampler,
      skyLightBuffer: this.#skyLightBuffer,
      paramsBuffer: this.#paramsBuffer,
      tier: this.#activeTier,
      froxelSlices: cfg.froxelSlices,
      froxelMaxDistM: cfg.froxelMaxDistM,
      archBrightness: this.#dials.archBrightness,
      isVacuum: this.#isVacuum,
      skyLight: this.#skyLightSample,
    };
  }

  setEnabled(enabled: boolean): void {
    this.#enabled = enabled;
  }

  setDials(dials: Partial<HifiArtDials>): void {
    const nextHaze =
      dials.hazeScale !== undefined && Number.isFinite(dials.hazeScale)
        ? Math.max(0, dials.hazeScale)
        : this.#dials.hazeScale;
    const nextArch =
      dials.archBrightness !== undefined && Number.isFinite(dials.archBrightness)
        ? Math.max(0, dials.archBrightness)
        : this.#dials.archBrightness;
    if (nextHaze !== this.#dials.hazeScale || nextArch !== this.#dials.archBrightness) {
      this.#lutDirty = true;
      this.#skyViewDirty = true;
      this.#skyLightDirty = true;
      this.#dials = { hazeScale: nextHaze, archBrightness: nextArch };
    }
  }

  setTierOverride(tier: QualityLevel | null): void {
    this.#tierOverride = tier;
  }

  invalidate(): void {
    this.#lutDirty = true;
    this.#skyViewDirty = true;
    this.#skyLightDirty = true;
  }

  /** Opt-in synchronous CPU SkyLight diagnostic mirror (never called on the render hot path). */
  computeDiagnosticSkyLightCpu(ctx: {
    ring: RingSpec;
    view: Pick<FrameContext['view'], 'ts0' | 's' | 'u' | 'h'>;
    timeS: number;
    quality: FrameContext['quality'];
  }): SkyLightSample {
    const tier = this.#tierOverride ?? QUALITY_LEVEL_OF[ctx.quality];
    const cfg = HIFI_ATMOS_QUALITY_SETTINGS[tier];
    const tmpOut = new Float32Array(HIFI_ATMOS_UNIFORM_FLOATS);
    const tmpBlock = new Float32Array(16);
    const tmpLight = createLightSample();
    const packed = packHifiAtmosUniforms(
      ctx.ring,
      this.#dials,
      cfg,
      ctx.view.ts0,
      ctx.view.s,
      ctx.view.u,
      ctx.view.h,
      ctx.timeS,
      tmpLight,
      tmpBlock,
      tmpOut,
      this.#cylinderSources,
    );
    const skyVis = packed.skyVis;
    const trans = buildTransmittanceLutCpu(packed.params, 64, 16, 24);
    const ms = buildMultiScatterLutCpu(packed.params, trans, 16, 12);
    const sv = buildSkyViewLutCpu(
      packed.params,
      trans,
      ms,
      ctx.view.h,
      packed.sunDir,
      skyVis,
      64,
      32,
      16,
    );
    return integrateSkyLightCpu(
      ctx.ring,
      packed.params,
      trans,
      sv,
      packed.camSNorm,
      ctx.view.u,
      ctx.view.h,
      ctx.timeS,
      packed.sunDir,
      packed.sunVisible,
      this.#cylinderSources,
    );
  }

  /** Called by the Renderer with the page flags each time the pass is mounted, before its first `encode`. */
  setRenderFlags(flags: ReadonlySet<string>): void {
    this.#cylinderSources = flags.has(CYLINDER_LIGHT_SOURCES_FLAG);
  }

  async init(device: GPUDevice, _ring: RingSpec): Promise<void> {
    this.destroy();
    const token = ++this.#initToken;
    this.#device = device;
    this.#lutDirty = true;
    this.#skyViewDirty = true;
    this.#skyLightDirty = true;
    this.#readbackPending = false;
    this.#lastStaticKey.fill(Number.NaN);
    this.#lastSkyViewKey.fill(Number.NaN);
    this.#lastSkyLightKey.fill(Number.NaN);
    this.#lastUploadedBytes = 0;
    this.#hasUploadedUniforms = false;

    const texUsage = GPU_TEX_BINDING | GPU_TEX_STORAGE;
    const cfg = HIFI_ATMOS_QUALITY_SETTINGS[this.#activeTier];
    const compileCompute = (desc: GPUComputePipelineDescriptor): Promise<GPUComputePipeline> =>
      typeof device.createComputePipelineAsync === 'function'
        ? device.createComputePipelineAsync(desc)
        : Promise.resolve(device.createComputePipeline(desc));

    try {
      this.#paramsBuffer = device.createBuffer({
        label: 'atmo-hifi uniforms',
        size: HIFI_ATMOS_UNIFORM_BYTES,
        usage: GPU_BUF_UNIFORM | GPU_BUF_COPY_DST,
      });
      this.#skyLightBuffer = device.createBuffer({
        label: 'atmo-hifi skylight',
        size: SKYLIGHT_BUFFER_BYTES,
        usage: GPU_BUF_STORAGE | GPU_BUF_UNIFORM | GPU_BUF_COPY_SRC,
      });
      this.#skyLightStaging = device.createBuffer({
        label: 'atmo-hifi skylight readback',
        size: SKYLIGHT_BUFFER_BYTES,
        usage: GPU_BUF_MAP_READ | GPU_BUF_COPY_DST,
      });
      this.#sampler = device.createSampler({
        label: 'atmo-hifi lut sampler',
        addressModeU: 'clamp-to-edge',
        addressModeV: 'clamp-to-edge',
        addressModeW: 'clamp-to-edge',
        magFilter: 'linear',
        minFilter: 'linear',
      });

      this.#transTex = device.createTexture({
        label: 'atmo-hifi transmittance lut',
        size: { width: cfg.transmittanceW, height: cfg.transmittanceH },
        format: LUT_FORMAT,
        usage: texUsage,
      });
      this.#transView = this.#transTex.createView();

      this.#msTex = device.createTexture({
        label: 'atmo-hifi multi-scatter lut',
        size: { width: cfg.msSize, height: cfg.msSize },
        format: LUT_FORMAT,
        usage: texUsage,
      });
      this.#msView = this.#msTex.createView();

      this.#skyViewTex = device.createTexture({
        label: 'atmo-hifi sky-view lut',
        size: { width: cfg.skyViewW, height: cfg.skyViewH },
        format: LUT_FORMAT,
        usage: texUsage,
      });
      this.#skyViewView = this.#skyViewTex.createView();

      this.#ensureFroxelTexture(device, cfg);

      // 1..5. Bind-group layouts for Transmittance, Multi-Scatter, Sky-View, SkyLight, and Froxel
      const transLayout = device.createBindGroupLayout({
        label: 'atmo-hifi trans',
        entries: [
          { binding: 0, visibility: GPU_STAGE_COMPUTE, buffer: { type: 'uniform' } },
          {
            binding: 1,
            visibility: GPU_STAGE_COMPUTE,
            storageTexture: { access: 'write-only', format: LUT_FORMAT },
          },
        ],
      });
      const msLayout = device.createBindGroupLayout({
        label: 'atmo-hifi ms',
        entries: [
          { binding: 0, visibility: GPU_STAGE_COMPUTE, buffer: { type: 'uniform' } },
          { binding: 1, visibility: GPU_STAGE_COMPUTE, sampler: { type: 'filtering' } },
          { binding: 2, visibility: GPU_STAGE_COMPUTE, texture: { sampleType: 'float' } },
          {
            binding: 3,
            visibility: GPU_STAGE_COMPUTE,
            storageTexture: { access: 'write-only', format: LUT_FORMAT },
          },
        ],
      });
      const svLayout = device.createBindGroupLayout({
        label: 'atmo-hifi skyview',
        entries: [
          { binding: 0, visibility: GPU_STAGE_COMPUTE, buffer: { type: 'uniform' } },
          { binding: 1, visibility: GPU_STAGE_COMPUTE, sampler: { type: 'filtering' } },
          { binding: 2, visibility: GPU_STAGE_COMPUTE, texture: { sampleType: 'float' } },
          { binding: 3, visibility: GPU_STAGE_COMPUTE, texture: { sampleType: 'float' } },
          {
            binding: 4,
            visibility: GPU_STAGE_COMPUTE,
            storageTexture: { access: 'write-only', format: LUT_FORMAT },
          },
        ],
      });
      this.#skyLightLayout = device.createBindGroupLayout({
        label: 'atmo-hifi skylight',
        entries: [
          { binding: 0, visibility: GPU_STAGE_COMPUTE, buffer: { type: 'uniform' } },
          { binding: 1, visibility: GPU_STAGE_COMPUTE, buffer: { type: 'uniform' } },
          { binding: 2, visibility: GPU_STAGE_COMPUTE, sampler: { type: 'filtering' } },
          { binding: 3, visibility: GPU_STAGE_COMPUTE, texture: { sampleType: 'float' } },
          { binding: 4, visibility: GPU_STAGE_COMPUTE, texture: { sampleType: 'float' } },
          { binding: 5, visibility: GPU_STAGE_COMPUTE, buffer: { type: 'storage' } },
        ],
      });
      this.#froxelLayout = device.createBindGroupLayout({
        label: 'atmo-hifi froxel',
        entries: [
          { binding: 0, visibility: GPU_STAGE_COMPUTE, buffer: { type: 'uniform' } },
          { binding: 1, visibility: GPU_STAGE_COMPUTE, buffer: { type: 'uniform' } },
          { binding: 2, visibility: GPU_STAGE_COMPUTE, sampler: { type: 'filtering' } },
          { binding: 3, visibility: GPU_STAGE_COMPUTE, texture: { sampleType: 'float' } },
          { binding: 4, visibility: GPU_STAGE_COMPUTE, texture: { sampleType: 'float' } },
          {
            binding: 5,
            visibility: GPU_STAGE_COMPUTE,
            storageTexture: { access: 'write-only', format: LUT_FORMAT, viewDimension: '3d' },
          },
        ],
      });

      const transPipeLayout = device.createPipelineLayout({ bindGroupLayouts: [transLayout] });
      const msPipeLayout = device.createPipelineLayout({ bindGroupLayouts: [msLayout] });
      const svPipeLayout = device.createPipelineLayout({ bindGroupLayouts: [svLayout] });
      const slPipeLayout = device.createPipelineLayout({
        bindGroupLayouts: [this.#skyLightLayout],
      });
      const froxPipeLayout = device.createPipelineLayout({
        bindGroupLayouts: [this.#froxelLayout],
      });

      let useF16 = Boolean(device.features?.has('shader-f16'));
      const compileVariant = async (f16: boolean) => {
        const transMod = device.createShaderModule({
          label: 'atmo-hifi trans',
          code: buildHifiTransShaderWgsl(f16),
        });
        const transPipe = await compileCompute({
          label: 'atmo-hifi trans',
          layout: transPipeLayout,
          compute: { module: transMod, entryPoint: 'buildTransmittance' },
        });
        if (this.#initToken !== token) return null;

        const msMod = device.createShaderModule({
          label: 'atmo-hifi ms',
          code: buildHifiMsShaderWgsl(f16),
        });
        const msPipe = await compileCompute({
          label: 'atmo-hifi ms',
          layout: msPipeLayout,
          compute: { module: msMod, entryPoint: 'buildMultiScatter' },
        });
        if (this.#initToken !== token) return null;

        const svMod = device.createShaderModule({
          label: 'atmo-hifi skyview',
          code: buildHifiSkyViewShaderWgsl(f16),
        });
        const skyViewPipe = await compileCompute({
          label: 'atmo-hifi skyview',
          layout: svPipeLayout,
          compute: { module: svMod, entryPoint: 'buildSkyView' },
        });
        if (this.#initToken !== token) return null;

        const slMod = device.createShaderModule({
          label: 'atmo-hifi skylight',
          code: buildHifiSkyLightShaderWgsl(f16),
        });
        const skyLightPipe = await compileCompute({
          label: 'atmo-hifi skylight',
          layout: slPipeLayout,
          compute: { module: slMod, entryPoint: 'integrateSkyLight' },
        });
        if (this.#initToken !== token) return null;

        const froxMod = device.createShaderModule({
          label: 'atmo-hifi froxel',
          code: buildHifiFroxelShaderWgsl(f16),
        });
        const froxelPipe = await compileCompute({
          label: 'atmo-hifi froxel',
          layout: froxPipeLayout,
          compute: { module: froxMod, entryPoint: 'buildFroxel' },
        });
        if (this.#initToken !== token) return null;

        return { transPipe, msPipe, skyViewPipe, skyLightPipe, froxelPipe };
      };

      let compiled: Awaited<ReturnType<typeof compileVariant>>;
      try {
        compiled = await compileVariant(useF16);
      } catch (err) {
        if (!useF16 || this.#initToken !== token) throw err;
        useF16 = false;
        compiled = await compileVariant(false);
      }
      if (!compiled || this.#initToken !== token) return;

      this.#usingF16 = useF16;
      this.#transPipe = compiled.transPipe;
      this.#transBG = device.createBindGroup({
        label: 'atmo-hifi trans',
        layout: transLayout,
        entries: [
          { binding: 0, resource: { buffer: this.#paramsBuffer } },
          { binding: 1, resource: this.#transView },
        ],
      });
      this.#msPipe = compiled.msPipe;
      this.#msBG = device.createBindGroup({
        label: 'atmo-hifi ms',
        layout: msLayout,
        entries: [
          { binding: 0, resource: { buffer: this.#paramsBuffer } },
          { binding: 1, resource: this.#sampler },
          { binding: 2, resource: this.#transView },
          { binding: 3, resource: this.#msView },
        ],
      });
      this.#skyViewPipe = compiled.skyViewPipe;
      this.#skyViewBG = device.createBindGroup({
        label: 'atmo-hifi skyview',
        layout: svLayout,
        entries: [
          { binding: 0, resource: { buffer: this.#paramsBuffer } },
          { binding: 1, resource: this.#sampler },
          { binding: 2, resource: this.#transView },
          { binding: 3, resource: this.#msView },
          { binding: 4, resource: this.#skyViewView },
        ],
      });
      this.#skyLightPipe = compiled.skyLightPipe;
      this.#froxelPipe = compiled.froxelPipe;
    } catch (err) {
      if (this.#initToken === token) this.destroy();
      throw err;
    }
  }

  #ensureFroxelTexture(device: GPUDevice, cfg: HifiAtmosTierSettings): boolean {
    if (this.#froxelTex && this.#froxelSlicesAllocated === cfg.froxelSlices) return false;
    let nextTex: GPUTexture | null = null;
    let nextView: GPUTextureView;
    try {
      nextTex = device.createTexture({
        label: 'atmo-hifi froxel 3d',
        dimension: '3d',
        size: { width: cfg.froxelW, height: cfg.froxelH, depthOrArrayLayers: cfg.froxelSlices },
        format: LUT_FORMAT,
        usage: GPU_TEX_BINDING | GPU_TEX_STORAGE,
      });
      nextView = nextTex.createView({ dimension: '3d' });
    } catch (err) {
      safeDestroy(nextTex);
      throw err;
    }
    this.#retireTex.retire(this.#froxelTex);
    this.#froxelTex = nextTex;
    this.#froxelView = nextView;
    this.#froxelSlicesAllocated = cfg.froxelSlices;
    this.#froxelBG = null;
    return true;
  }

  setRing(_ring: RingSpec): void {
    this.#lutDirty = true;
    this.#skyViewDirty = true;
    this.#skyLightDirty = true;
  }

  encode(ctx: FrameContext): void {
    const t0 = performance.now();
    this.#retireTex.flushFrame();
    if (!this.#enabled) {
      this.#lastEncodeCpuMs = performance.now() - t0;
      return;
    }

    const device = this.#device;
    const paramsBuffer = this.#paramsBuffer;
    const skyLightBuffer = this.#skyLightBuffer;
    const sampler = this.#sampler;
    const transPipe = this.#transPipe;
    const transBG = this.#transBG;
    const msPipe = this.#msPipe;
    const msBG = this.#msBG;
    const svPipe = this.#skyViewPipe;
    const svBG = this.#skyViewBG;
    const slPipe = this.#skyLightPipe;
    const slLayout = this.#skyLightLayout;
    const froxPipe = this.#froxelPipe;
    const froxLayout = this.#froxelLayout;
    const transView = this.#transView;
    const msView = this.#msView;
    const skyViewView = this.#skyViewView;
    if (
      !device ||
      !paramsBuffer ||
      !skyLightBuffer ||
      !sampler ||
      !transPipe ||
      !transBG ||
      !msPipe ||
      !msBG ||
      !svPipe ||
      !svBG ||
      !slPipe ||
      !slLayout ||
      !froxPipe ||
      !froxLayout ||
      !transView ||
      !msView ||
      !skyViewView
    ) {
      return;
    }

    const ring = ctx.ring;
    const rawTimeS = ctx.timeS ?? ctx.view.timeS;
    if (
      !ring ||
      !Number.isFinite(ring.radiusM) ||
      !(ring.radiusM > 0) ||
      !Number.isFinite(ring.widthM) ||
      !(ring.widthM > 0) ||
      !Number.isFinite(ring.circumferenceM) ||
      !(ring.circumferenceM > 0) ||
      !Number.isFinite(rawTimeS) ||
      !Number.isFinite(ctx.view.ts0) ||
      !Number.isFinite(ctx.view.s) ||
      !Number.isFinite(ctx.view.u) ||
      !Number.isFinite(ctx.view.h)
    ) {
      this.#lastUploadedBytes = 0;
      this.#lastEncodeCpuMs = performance.now() - t0;
      return;
    }
    const timeS = this.#reducedMotion ? 0 : rawTimeS;

    const tier = this.#tierOverride ?? QUALITY_LEVEL_OF[ctx.quality];
    this.#activeTier = tier;
    const cfg = this.#tierOverride
      ? HIFI_ATMOS_QUALITY_SETTINGS[tier]
      : hifiAtmosSettingsForTier(tier, (ctx as HifiFrameContext).tierSettings);
    this.#ensureFroxelTexture(device, cfg);
    const froxelView = this.#froxelView;
    if (!froxelView) return;

    if (!this.#skyLightBG || !this.#froxelBG || this.#boundFrameUniforms !== ctx.frameUniforms) {
      this.#skyLightBG = device.createBindGroup({
        label: 'atmo-hifi skylight',
        layout: slLayout,
        entries: [
          { binding: 0, resource: { buffer: ctx.frameUniforms } },
          { binding: 1, resource: { buffer: paramsBuffer } },
          { binding: 2, resource: sampler },
          { binding: 3, resource: transView },
          { binding: 4, resource: skyViewView },
          { binding: 5, resource: { buffer: skyLightBuffer } },
        ],
      });
      this.#froxelBG = device.createBindGroup({
        label: 'atmo-hifi froxel',
        layout: froxLayout,
        entries: [
          { binding: 0, resource: { buffer: ctx.frameUniforms } },
          { binding: 1, resource: { buffer: paramsBuffer } },
          { binding: 2, resource: sampler },
          { binding: 3, resource: transView },
          { binding: 4, resource: msView },
          { binding: 5, resource: froxelView },
        ],
      });
      this.#boundFrameUniforms = ctx.frameUniforms;
    }

    const packed = packHifiAtmosUniforms(
      ctx.ring,
      this.#dials,
      cfg,
      ctx.view.ts0,
      ctx.view.s,
      ctx.view.u,
      ctx.view.h,
      timeS,
      this.#localLight,
      this.#lightBlock,
      this.#uniformData,
      this.#cylinderSources,
    );
    const u = this.#uniformData;
    const prevU = this.#lastUploadedUniforms;
    let uniformsDirty = !this.#hasUploadedUniforms;
    if (!uniformsDirty) {
      for (let i = 0; i < HIFI_ATMOS_UNIFORM_FLOATS; i++) {
        if (u[i] !== prevU[i]) {
          uniformsDirty = true;
          break;
        }
      }
    }
    if (uniformsDirty) {
      prevU.set(u);
      this.#hasUploadedUniforms = true;
      device.queue.writeBuffer(paramsBuffer, 0, u.buffer, u.byteOffset, HIFI_ATMOS_UNIFORM_BYTES);
      this.#lastUploadedBytes = HIFI_ATMOS_UNIFORM_BYTES;
    } else {
      this.#lastUploadedBytes = 0;
    }

    const p = packed.params;
    this.#isVacuum = p.isVacuum || p.airThicknessM <= 0;
    const sk = this.#lastStaticKey;
    const staticChanged =
      this.#lutDirty ||
      sk[0] !== p.airThicknessM ||
      sk[1] !== p.density ||
      sk[2] !== p.haze ||
      sk[3] !== p.hazeScale ||
      sk[4] !== p.tintRGB[0] ||
      sk[5] !== p.tintRGB[1] ||
      sk[6] !== p.tintRGB[2] ||
      sk[7] !== p.starRadiance[0] ||
      sk[8] !== p.starRadiance[1] ||
      sk[9] !== p.starRadiance[2] ||
      sk[10] !== cfg.transmittanceSteps;

    let copySkyLight = false;
    const cp = ctx.encoder.beginComputePass(this.#computePassDesc);
    try {
      if (staticChanged) {
        cp.setPipeline(transPipe);
        cp.setBindGroup(0, transBG);
        cp.dispatchWorkgroups(Math.ceil(cfg.transmittanceW / 8), Math.ceil(cfg.transmittanceH / 8));

        cp.setPipeline(msPipe);
        cp.setBindGroup(0, msBG);
        cp.dispatchWorkgroups(cfg.msSize, cfg.msSize);

        sk[0] = p.airThicknessM;
        sk[1] = p.density;
        sk[2] = p.haze;
        sk[3] = p.hazeScale;
        sk[4] = p.tintRGB[0];
        sk[5] = p.tintRGB[1];
        sk[6] = p.tintRGB[2];
        sk[7] = p.starRadiance[0];
        sk[8] = p.starRadiance[1];
        sk[9] = p.starRadiance[2];
        sk[10] = cfg.transmittanceSteps;
        this.#lutDirty = false;
        this.#skyViewDirty = true;
        this.#skyLightDirty = true;
        this.#lutRebuilds++;
      }

      const svk = this.#lastSkyViewKey;
      // Compare against the clamped height written to HifiAtmosUniforms.cam0.w so sub-datum moves
      // inside habitable basins don't trigger redundant SkyView LUT rebuilds (#1242).
      const effCamH = this.#uniformData[27] ?? ctx.view.h;
      const svFinite =
        Number.isFinite(packed.sunDir[0]) &&
        Number.isFinite(packed.sunDir[1]) &&
        Number.isFinite(packed.sunDir[2]) &&
        Number.isFinite(packed.sunVisible) &&
        Number.isFinite(effCamH);
      const skyViewChanged =
        svFinite &&
        (this.#skyViewDirty ||
          !Number.isFinite(svk[0]) ||
          !Number.isFinite(svk[4]) ||
          Math.abs((svk[0] ?? 0) - packed.sunDir[0]) > 5e-4 ||
          Math.abs((svk[1] ?? 0) - packed.sunDir[1]) > 5e-4 ||
          Math.abs((svk[2] ?? 0) - packed.sunDir[2]) > 5e-4 ||
          Math.abs((svk[3] ?? 0) - packed.sunVisible) > 5e-4 ||
          Math.abs((svk[4] ?? 0) - effCamH) > 25);

      if (skyViewChanged) {
        cp.setPipeline(svPipe);
        cp.setBindGroup(0, svBG);
        cp.dispatchWorkgroups(Math.ceil(cfg.skyViewW / 8), Math.ceil(cfg.skyViewH / 8));

        svk[0] = packed.sunDir[0];
        svk[1] = packed.sunDir[1];
        svk[2] = packed.sunDir[2];
        svk[3] = packed.sunVisible;
        svk[4] = effCamH;
        this.#skyViewDirty = false;
        this.#skyLightDirty = true;
        this.#skyViewRebuilds++;
      }

      const slk = this.#lastSkyLightKey;
      const slFinite =
        svFinite &&
        Number.isFinite(p.archBrightness) &&
        Number.isFinite(packed.camSNorm) &&
        Number.isFinite(ctx.view.u) &&
        Number.isFinite(timeS);
      const skyLightChanged =
        slFinite &&
        (this.#skyLightDirty ||
          !Number.isFinite(slk[0]) ||
          !Number.isFinite(slk[7]) ||
          Math.abs((slk[0] ?? 0) - packed.sunDir[0]) > 5e-4 ||
          Math.abs((slk[1] ?? 0) - packed.sunDir[1]) > 5e-4 ||
          Math.abs((slk[2] ?? 0) - packed.sunDir[2]) > 5e-4 ||
          Math.abs((slk[3] ?? 0) - packed.sunVisible) > 5e-4 ||
          Math.abs((slk[4] ?? 0) - p.archBrightness) > 5e-4 ||
          Math.abs((slk[5] ?? 0) - packed.camSNorm) > 2e-3 ||
          Math.abs((slk[6] ?? 0) - ctx.view.u) > 200 ||
          Math.abs((slk[7] ?? 0) - timeS) > 1.0);

      if (skyLightChanged) {
        cp.setPipeline(slPipe);
        cp.setBindGroup(0, this.#skyLightBG);
        cp.dispatchWorkgroups(1);

        slk[0] = packed.sunDir[0];
        slk[1] = packed.sunDir[1];
        slk[2] = packed.sunDir[2];
        slk[3] = packed.sunVisible;
        slk[4] = p.archBrightness;
        slk[5] = packed.camSNorm;
        slk[6] = ctx.view.u;
        slk[7] = timeS;
        this.#skyLightDirty = false;
        copySkyLight = Boolean(this.#skyLightStaging && !this.#readbackPending);
      }

      cp.setPipeline(froxPipe);
      cp.setBindGroup(0, this.#froxelBG);
      cp.dispatchWorkgroups(Math.ceil(cfg.froxelW / 4), Math.ceil(cfg.froxelH / 4));
    } finally {
      cp.end();
    }
    this.#froxelUpdates++;

    const staging = this.#skyLightStaging;
    if (copySkyLight && staging && !this.#readbackPending) {
      ctx.encoder.copyBufferToBuffer(skyLightBuffer, 0, staging, 0, SKYLIGHT_BUFFER_BYTES);
      this.#readbackPending = true;
      queueMicrotask(() => {
        void device.queue
          .onSubmittedWorkDone()
          .then(() => {
            if (this.#device !== device || this.#skyLightStaging !== staging) return;
            return staging.mapAsync(GPU_MAP_READ);
          })
          .then(() => {
            if (this.#device !== device || this.#skyLightStaging !== staging) return;
            try {
              const f32 = new Float32Array(staging.getMappedRange());
              this.#skyLightSample = {
                up: [f32[0] ?? 0, f32[1] ?? 0, f32[2] ?? 0],
                side: [f32[4] ?? 0, f32[5] ?? 0, f32[6] ?? 0],
                down: [f32[8] ?? 0, f32[9] ?? 0, f32[10] ?? 0],
                sunAtCam: [f32[12] ?? 0, f32[13] ?? 0, f32[14] ?? 0],
              };
            } finally {
              try {
                staging.unmap();
              } catch {
                // Buffer may already be destroyed or unmapped on device loss.
              }
            }
          })
          .catch(() => {})
          .finally(() => {
            if (this.#skyLightStaging === staging) this.#readbackPending = false;
          });
      });
    }

    this.#lastEncodeCpuMs = performance.now() - t0;
  }

  destroy(): void {
    this.#initToken++;
    const paramsBuffer = this.#paramsBuffer;
    const skyLightBuffer = this.#skyLightBuffer;
    const skyLightStaging = this.#skyLightStaging;
    const transTex = this.#transTex;
    const msTex = this.#msTex;
    const skyViewTex = this.#skyViewTex;
    const froxelTex = this.#froxelTex;
    this.#paramsBuffer = null;
    this.#skyLightBuffer = null;
    this.#skyLightStaging = null;
    this.#readbackPending = false;
    this.#transTex = null;
    this.#msTex = null;
    this.#skyViewTex = null;
    this.#froxelTex = null;
    this.#transView = null;
    this.#msView = null;
    this.#skyViewView = null;
    this.#froxelView = null;
    this.#froxelSlicesAllocated = 0;
    this.#isVacuum = false;
    this.#sampler = null;
    this.#transPipe = null;
    this.#transBG = null;
    this.#msPipe = null;
    this.#msBG = null;
    this.#skyViewPipe = null;
    this.#skyViewBG = null;
    this.#skyLightPipe = null;
    this.#skyLightLayout = null;
    this.#skyLightBG = null;
    this.#froxelPipe = null;
    this.#froxelLayout = null;
    this.#froxelBG = null;
    this.#boundFrameUniforms = null;
    this.#usingF16 = false;
    this.#lastUploadedBytes = 0;
    this.#hasUploadedUniforms = false;
    this.#device = null;
    this.#retireTex.drain();
    safeDestroy(paramsBuffer);
    safeDestroy(skyLightBuffer);
    safeDestroy(skyLightStaging);
    safeDestroy(transTex);
    safeDestroy(msTex);
    safeDestroy(skyViewTex);
    safeDestroy(froxelTex);
  }
}

export function createAtmosphereHifiPass(opts?: { reducedMotion?: boolean }): AtmosphereHifiPass {
  return new AtmosphereHifiPass(opts);
}

const factory: RenderPassFactory = () => createAtmosphereHifiPass();
export default factory;
