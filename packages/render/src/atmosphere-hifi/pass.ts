// M1.5 atmosphere prepare pass (order 20, behind ?flags=atmo-hifi):
//   - Precomputes Hillaire (2020) Transmittance & Multiple-Scattering LUTs on ring/dial changes
//   - Updates Sky-View LUT & 64-byte SkyLight irradiance buffer (AMBIENT) on sun/height shifts
//   - Ray-marches 3D Aerial-Perspective Froxel volume (16 slices laptop / 32 slices hero)
// Automatically discovered by `packages/render/src/frame/passes.ts` (`src/*/pass.ts`).
import {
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
import {
  type FroxelCloudShadowInput,
  FroxelVolumeManager,
  type FroxelVolumetricOptions,
} from './froxel-temporal.ts';
import {
  dispatchAtmosphereHifiCompute,
  isValidHifiFrameInputs,
  uploadDirtyHifiUniforms,
} from './pass-encode.ts';
import { initAtmosphereHifiResources, scheduleSkyLightReadback } from './pass-init.ts';
import {
  type AtmosphereHifiPrepareStats,
  buildHifiFroxelShaderWgsl,
  buildHifiSkyLightShaderWgsl,
  computeDiagnosticSkyLightSample,
  HIFI_FROXEL_SHADER_WGSL,
  HIFI_SKYLIGHT_SHADER_WGSL,
  SKYLIGHT_BUFFER_BYTES,
  safeDestroy,
} from './pass-shared.ts';
import { DeferredTextureRetirer } from './retire.ts';
import {
  DEFAULT_HIFI_ART_DIALS,
  HIFI_ATMOS_QUALITY_SETTINGS,
  type HifiArtDials,
  type HifiAtmosphereResources,
  hifiAtmosSettingsForTier,
  type SkyLightSample,
} from './tiers.ts';
import { HIFI_ATMOS_UNIFORM_FLOATS, packHifiAtmosUniforms } from './uniforms.ts';

export {
  type AtmosphereHifiPrepareStats,
  buildHifiFroxelShaderWgsl,
  buildHifiSkyLightShaderWgsl,
  HIFI_FROXEL_SHADER_WGSL,
  HIFI_SKYLIGHT_SHADER_WGSL,
};

/** Feature flag gating this pass behind `?flags=atmo-hifi` so M1 output is unchanged by default. */
export const flag = 'atmo-hifi';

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
  readonly #retireTex = new DeferredTextureRetirer();
  readonly #froxel: FroxelVolumeManager;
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
  #lightKind: 0 | 1 | 2 | 3 = 0;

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

  constructor(opts?: { reducedMotion?: boolean; volumetrics?: boolean | FroxelVolumetricOptions }) {
    this.#reducedMotion = Boolean(opts?.reducedMotion);
    this.#froxel = new FroxelVolumeManager(this.#retireTex, opts?.volumetrics);
  }

  get volumetricsEnabled(): boolean {
    return this.#froxel.volumetricsEnabled;
  }

  setVolumetricsEnabled(enabled: boolean, opts?: FroxelVolumetricOptions): void {
    this.#froxel.setVolumetricsEnabled(enabled, opts);
  }

  setCloudShadow(cloud: FroxelCloudShadowInput | null): void {
    this.#froxel.setCloudShadow(cloud);
  }

  resetFroxelHistory(): void {
    this.#froxel.resetHistory();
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
    const dims = this.#froxel.activeDims(HIFI_ATMOS_QUALITY_SETTINGS[this.#activeTier]);
    return {
      lutRebuilds: this.#lutRebuilds,
      skyViewRebuilds: this.#skyViewRebuilds,
      froxelUpdates: this.#froxelUpdates,
      froxelHistoryResets: this.#froxel.historyResets,
      froxelW: dims.w,
      froxelH: dims.h,
      volumetricsEnabled: this.#froxel.volumetricsEnabled,
      tier: this.#activeTier,
      lastEncodeCpuMs: this.#lastEncodeCpuMs,
      enabled: this.#enabled,
      skyLight: this.#skyLightSample,
    };
  }

  get resources(): HifiAtmosphereResources | null {
    const froxelView = this.#froxel.outputView;
    if (
      !this.#transView ||
      !this.#msView ||
      !this.#skyViewView ||
      !froxelView ||
      !this.#sampler ||
      !this.#skyLightBuffer ||
      !this.#paramsBuffer
    ) {
      return null;
    }
    const cfg = HIFI_ATMOS_QUALITY_SETTINGS[this.#activeTier];
    const dims = this.#froxel.activeDims(cfg);
    return {
      transmittanceView: this.#transView,
      multiScatterView: this.#msView,
      skyView: this.#skyViewView,
      froxelView,
      lutSampler: this.#sampler,
      skyLightBuffer: this.#skyLightBuffer,
      paramsBuffer: this.#paramsBuffer,
      tier: this.#activeTier,
      froxelW: dims.w,
      froxelH: dims.h,
      froxelSlices: cfg.froxelSlices,
      froxelMaxDistM: cfg.froxelMaxDistM,
      archBrightness: this.#dials.archBrightness,
      isVacuum: this.#isVacuum,
      lightKind: this.#lightKind,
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
    return computeDiagnosticSkyLightSample(
      this.#dials,
      this.#tierOverride,
      this.#cylinderSources,
      ctx,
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

    try {
      const init = await initAtmosphereHifiResources(
        device,
        this.#activeTier,
        this.#froxel,
        () => this.#initToken === token,
      );
      if (!init || this.#initToken !== token) return;

      this.#usingF16 = init.usingF16;
      this.#paramsBuffer = init.paramsBuffer;
      this.#skyLightBuffer = init.skyLightBuffer;
      this.#skyLightStaging = init.skyLightStaging;
      this.#sampler = init.sampler;
      this.#transTex = init.transTex;
      this.#transView = init.transView;
      this.#msTex = init.msTex;
      this.#msView = init.msView;
      this.#skyViewTex = init.skyViewTex;
      this.#skyViewView = init.skyViewView;
      this.#transPipe = init.transPipe;
      this.#transBG = init.transBG;
      this.#msPipe = init.msPipe;
      this.#msBG = init.msBG;
      this.#skyViewPipe = init.skyViewPipe;
      this.#skyViewBG = init.skyViewBG;
      this.#skyLightPipe = init.skyLightPipe;
      this.#skyLightLayout = init.skyLightLayout;
      this.#froxelPipe = init.froxelPipe;
      this.#froxel.bindVolumetricPipeline(init.froxMod, init.volFroxelPipe);
    } catch (err) {
      if (this.#initToken === token) this.destroy();
      throw err;
    }
  }

  setRing(_ring: RingSpec): void {
    this.#lutDirty = true;
    this.#skyViewDirty = true;
    this.#skyLightDirty = true;
    this.#froxel.resetHistory();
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
      !transView ||
      !msView ||
      !skyViewView
    ) {
      return;
    }

    const ring = ctx.ring;
    const rawTimeS = ctx.timeS ?? ctx.view.timeS;
    if (!isValidHifiFrameInputs(ring, rawTimeS, ctx.view)) {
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

    if (!this.#skyLightBG || this.#boundFrameUniforms !== ctx.frameUniforms) {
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
      this.#boundFrameUniforms = ctx.frameUniforms;
    }

    const froxDispatch = this.#froxel.prepareBindGroupAndUniforms({
      device,
      frameUniforms: ctx.frameUniforms,
      paramsBuffer,
      sampler,
      transView,
      msView,
      ctx,
      ring,
      cfg,
    });
    if (!froxDispatch) return;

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
    const rawKind = Math.round(this.#lightBlock[0] ?? 0);
    this.#lightKind = (rawKind >= 0 && rawKind <= 3 ? rawKind : 0) as 0 | 1 | 2 | 3;

    const uploaded = uploadDirtyHifiUniforms(
      device,
      paramsBuffer,
      this.#uniformData,
      this.#lastUploadedUniforms,
      this.#hasUploadedUniforms,
    );
    this.#lastUploadedBytes = uploaded.uploadedBytes;
    this.#hasUploadedUniforms = uploaded.hasUploadedUniforms;

    const p = packed.params;
    this.#isVacuum = p.isVacuum || p.airThicknessM <= 0;

    const dispatched = dispatchAtmosphereHifiCompute({
      encoder: ctx.encoder,
      computePassDesc: this.#computePassDesc,
      cfg,
      packed,
      params: p,
      effCamH: this.#uniformData[27] ?? ctx.view.h,
      viewU: ctx.view.u,
      timeS,
      lutDirty: this.#lutDirty,
      skyViewDirty: this.#skyViewDirty,
      skyLightDirty: this.#skyLightDirty,
      lastStaticKey: this.#lastStaticKey,
      lastSkyViewKey: this.#lastSkyViewKey,
      lastSkyLightKey: this.#lastSkyLightKey,
      transPipe,
      transBG,
      msPipe,
      msBG,
      svPipe,
      svBG,
      slPipe,
      slBG: this.#skyLightBG,
      froxPipe,
      froxDispatch,
      canCopySkyLight: Boolean(this.#skyLightStaging && !this.#readbackPending),
    });
    this.#lutDirty = dispatched.lutDirty;
    this.#skyViewDirty = dispatched.skyViewDirty;
    this.#skyLightDirty = dispatched.skyLightDirty;
    this.#lutRebuilds += dispatched.lutRebuildsDelta;
    this.#skyViewRebuilds += dispatched.skyViewRebuildsDelta;
    this.#froxelUpdates++;

    const staging = this.#skyLightStaging;
    if (dispatched.copySkyLight && staging && !this.#readbackPending) {
      ctx.encoder.copyBufferToBuffer(skyLightBuffer, 0, staging, 0, SKYLIGHT_BUFFER_BYTES);
      this.#readbackPending = true;
      scheduleSkyLightReadback(
        device,
        staging,
        () => this.#device === device && this.#skyLightStaging === staging,
        (sample) => {
          this.#skyLightSample = sample;
        },
        () => {
          if (this.#skyLightStaging === staging) this.#readbackPending = false;
        },
      );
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
    this.#paramsBuffer = null;
    this.#skyLightBuffer = null;
    this.#skyLightStaging = null;
    this.#readbackPending = false;
    this.#transTex = null;
    this.#msTex = null;
    this.#skyViewTex = null;
    this.#transView = null;
    this.#msView = null;
    this.#skyViewView = null;
    this.#isVacuum = false;
    this.#lightKind = 0;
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
    this.#boundFrameUniforms = null;
    this.#usingF16 = false;
    this.#lastUploadedBytes = 0;
    this.#hasUploadedUniforms = false;
    this.#device = null;
    this.#froxel.destroy();
    this.#retireTex.drain();
    safeDestroy(paramsBuffer);
    safeDestroy(skyLightBuffer);
    safeDestroy(skyLightStaging);
    safeDestroy(transTex);
    safeDestroy(msTex);
    safeDestroy(skyViewTex);
  }
}

export function createAtmosphereHifiPass(opts?: {
  reducedMotion?: boolean;
  volumetrics?: boolean | FroxelVolumetricOptions;
}): AtmosphereHifiPass {
  return new AtmosphereHifiPass(opts);
}

const factory: RenderPassFactory = () => createAtmosphereHifiPass();
export default factory;
