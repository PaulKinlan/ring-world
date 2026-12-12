// Volumetric froxel GPU buffer/ping-pong resource manager for `AtmosphereHifiPass`
// (Prototype #3B / Technique 7, #5376). Pure math/WGSL structs live in `froxel-math.ts`.
import type { FrameContext, RingSpec } from '@arcward/core';
import {
  BASE_FROXEL_LAYOUT_ENTRIES,
  computeFroxelTemporalStep,
  createFroxelFallbackTextures,
  createFroxelTexturePair,
  DEFAULT_CLOUD_EDGE_FADE,
  DEFAULT_CLOUD_SHAFT_STRENGTH,
  DEFAULT_TEMPORAL_BLEND,
  DEFAULT_VALLEY_MIST_DENSITY,
  DEFAULT_VALLEY_MIST_SCALE_HEIGHT_M,
  DEFAULT_VOLUMETRIC_FROXEL_H,
  DEFAULT_VOLUMETRIC_FROXEL_W,
  FROXEL_VOLUMETRIC_UNIFORM_BYTES,
  FROXEL_VOLUMETRIC_UNIFORM_FLOATS,
  type FroxelCamPose,
  type FroxelCloudShadowContext,
  type FroxelCloudShadowInput,
  type FroxelVolumetricOptions,
  packFroxelVolumetricUniforms,
  setIdentityMat4,
  VOL_FROXEL_LAYOUT_ENTRIES,
} from './froxel-math.ts';
import { clamp } from './model.ts';
import type { HifiAtmosTierSettings } from './tiers.ts';

export * from './froxel-math.ts';

const GPU_BUF_COPY_DST = typeof GPUBufferUsage !== 'undefined' ? GPUBufferUsage.COPY_DST : 0x08;
const GPU_BUF_UNIFORM = typeof GPUBufferUsage !== 'undefined' ? GPUBufferUsage.UNIFORM : 0x40;

export interface FroxelTextureRetirer {
  retire(tex: GPUTexture | null): void;
}

function safeDestroy(resource: { destroy(): void } | null | undefined): void {
  if (!resource) return;
  try {
    resource.destroy();
  } catch {
    // Ignore secondary GPU teardown errors (e.g., lost device).
  }
}

/**
 * Manages the froxel 3D compute bind-group layout, optional volumetric ping-pong history,
 * cloud-shadow binding & fallback textures with zero per-frame steady-state allocations.
 */
export class FroxelVolumeManager {
  readonly #retire: FroxelTextureRetirer;

  #volumetricsEnabled = false;
  #wOverride: number | null = null;
  #hOverride: number | null = null;
  #temporalBlend = DEFAULT_TEMPORAL_BLEND;
  #cloudShaftStrength = DEFAULT_CLOUD_SHAFT_STRENGTH;
  #valleyMistDensity = DEFAULT_VALLEY_MIST_DENSITY;
  #valleyMistScaleH = DEFAULT_VALLEY_MIST_SCALE_HEIGHT_M;

  #texA: GPUTexture | null = null;
  #viewA: GPUTextureView | null = null;
  #texB: GPUTexture | null = null;
  #viewB: GPUTextureView | null = null;
  #allocW = 0;
  #allocH = 0;
  #allocSlices = 0;
  #allocPingPong = false;
  #writeIdx: 0 | 1 = 0;
  #outputView: GPUTextureView | null = null;

  #volUniformBuf: GPUBuffer | null = null;
  #fallbackCloudTex: GPUTexture | null = null;
  #fallbackCloudView: GPUTextureView | null = null;
  #fallbackHistTex: GPUTexture | null = null;
  #fallbackHistView: GPUTextureView | null = null;

  #baseLayout: GPUBindGroupLayout | null = null;
  #volLayout: GPUBindGroupLayout | null = null;
  #volPipeLayout: GPUPipelineLayout | null = null;
  #volFroxelPipe: GPUComputePipeline | null = null;
  #froxMod: GPUShaderModule | null = null;
  #baseBg: GPUBindGroup | null = null;
  #bgSlots: [GPUBindGroup | null, GPUBindGroup | null] = [null, null];
  #sharedBgKey = '';
  #boundFrameBuf: GPUBuffer | null = null;
  #boundCloudView: GPUTextureView | null = null;
  #boundTransView: GPUTextureView | null = null;
  #boundMsView: GPUTextureView | null = null;
  #boundParamsBuf: GPUBuffer | null = null;
  #boundSampler: GPUSampler | null = null;

  #explicitCloudView: GPUTextureView | null = null;
  readonly #explicitCloudMatrix = new Float32Array(16);
  #explicitCloudHasMat = false;
  #explicitCloudEnabled = false;
  #explicitCloudEdgeFade = DEFAULT_CLOUD_EDGE_FADE;
  #explicitCloudShaftStrength: number | null = null;

  readonly #volData = new Float32Array(FROXEL_VOLUMETRIC_UNIFORM_FLOATS);
  readonly #lastUploadedVol = new Float32Array(FROXEL_VOLUMETRIC_UNIFORM_FLOATS);
  #hasUploadedVol = false;
  #historyResetPending = true;
  #historyResets = 0;
  #frameCounter = 0;
  #prevPose: FroxelCamPose | null = null;
  #prevMaxDistM = 0;
  #prevDims: readonly [number, number, number] = [0, 0, 0];

  constructor(retire: FroxelTextureRetirer, opts?: boolean | FroxelVolumetricOptions) {
    this.#retire = retire;
    setIdentityMat4(this.#explicitCloudMatrix, 0);
    setIdentityMat4(this.#volData, 0);
    if (opts) {
      if (typeof opts === 'boolean') {
        this.#volumetricsEnabled = opts;
      } else {
        this.setVolumetricsEnabled(opts.enabled ?? true, opts);
      }
    }
  }

  get volumetricsEnabled(): boolean {
    return this.#volumetricsEnabled;
  }
  get outputView(): GPUTextureView | null {
    return this.#outputView;
  }
  get allocatedW(): number {
    return this.#allocW;
  }
  get allocatedH(): number {
    return this.#allocH;
  }
  get allocatedSlices(): number {
    return this.#allocSlices;
  }
  get historyResets(): number {
    return this.#historyResets;
  }
  get cloudShadowBound(): boolean {
    return this.#explicitCloudView !== null && this.#explicitCloudEnabled;
  }

  activeDims(cfg: HifiAtmosTierSettings): { w: number; h: number; slices: number } {
    if (!this.#volumetricsEnabled) {
      return { w: cfg.froxelW, h: cfg.froxelH, slices: cfg.froxelSlices };
    }
    return {
      w: this.#wOverride ?? DEFAULT_VOLUMETRIC_FROXEL_W,
      h: this.#hOverride ?? DEFAULT_VOLUMETRIC_FROXEL_H,
      slices: cfg.froxelSlices,
    };
  }

  setVolumetricsEnabled(enabled: boolean, opts?: FroxelVolumetricOptions): void {
    const next = Boolean(enabled);
    if (next !== this.#volumetricsEnabled) {
      this.#volumetricsEnabled = next;
      this.#historyResetPending = true;
      this.#prevPose = null;
    }
    if (!opts) return;
    if (opts.froxelW !== undefined && Number.isFinite(opts.froxelW) && opts.froxelW >= 8) {
      this.#wOverride = Math.floor(opts.froxelW);
    }
    if (opts.froxelH !== undefined && Number.isFinite(opts.froxelH) && opts.froxelH >= 8) {
      this.#hOverride = Math.floor(opts.froxelH);
    }
    if (opts.temporalBlend !== undefined && Number.isFinite(opts.temporalBlend)) {
      this.#temporalBlend = clamp(opts.temporalBlend, 0, 0.95);
    }
    if (opts.cloudShaftStrength !== undefined && Number.isFinite(opts.cloudShaftStrength)) {
      this.#cloudShaftStrength = clamp(opts.cloudShaftStrength, 0, 1);
    }
    if (opts.valleyMistDensity !== undefined && Number.isFinite(opts.valleyMistDensity)) {
      this.#valleyMistDensity = Math.max(0, opts.valleyMistDensity);
    }
    if (opts.valleyMistScaleHeightM !== undefined && Number.isFinite(opts.valleyMistScaleHeightM)) {
      this.#valleyMistScaleH = Math.max(25, opts.valleyMistScaleHeightM);
    }
  }

  setCloudShadow(cloud: FroxelCloudShadowInput | null): void {
    if (!cloud?.view) {
      this.#explicitCloudView = null;
      this.#explicitCloudEnabled = false;
      this.#explicitCloudHasMat = false;
      setIdentityMat4(this.#explicitCloudMatrix, 0);
      this.#explicitCloudEdgeFade = DEFAULT_CLOUD_EDGE_FADE;
      this.#explicitCloudShaftStrength = null;
      return;
    }
    this.#explicitCloudView = cloud.view;
    this.#explicitCloudEnabled = cloud.enabled ?? true;
    this.#explicitCloudHasMat = Boolean(cloud.matrix && cloud.matrix.length >= 16);
    if (cloud.matrix && cloud.matrix.length >= 16) {
      this.#explicitCloudMatrix.set(cloud.matrix.subarray(0, 16), 0);
    } else {
      setIdentityMat4(this.#explicitCloudMatrix, 0);
    }
    this.#explicitCloudEdgeFade =
      cloud.edgeFade !== undefined && Number.isFinite(cloud.edgeFade)
        ? clamp(cloud.edgeFade, 1e-4, 0.5)
        : DEFAULT_CLOUD_EDGE_FADE;
    this.#explicitCloudShaftStrength =
      cloud.shaftStrength !== undefined && Number.isFinite(cloud.shaftStrength)
        ? clamp(cloud.shaftStrength, 0, 1)
        : null;
  }

  resetHistory(): void {
    this.#historyResetPending = true;
    this.#prevPose = null;
  }

  initResources(device: GPUDevice, cfg: HifiAtmosTierSettings): GPUBindGroupLayout {
    this.#baseLayout = device.createBindGroupLayout({
      label: 'atmo-hifi froxel',
      entries: BASE_FROXEL_LAYOUT_ENTRIES,
    });
    if (this.#volumetricsEnabled || this.#explicitCloudView) {
      this.#ensureVolumetricResources(device);
    }
    this.ensureTextures(device, cfg);
    return this.#baseLayout;
  }

  async initVolumetricPipeline(
    device: GPUDevice,
    froxMod: GPUShaderModule,
    compileCompute: (desc: GPUComputePipelineDescriptor) => Promise<GPUComputePipeline>,
  ): Promise<GPUComputePipeline | null> {
    if (!this.#volumetricsEnabled && !this.#explicitCloudView) return null;
    this.#ensureVolumetricResources(device);
    if (!this.#volPipeLayout) return null;
    return await compileCompute({
      label: 'atmo-hifi froxel vol',
      layout: this.#volPipeLayout,
      compute: { module: froxMod, entryPoint: 'buildFroxelVolumetric' },
    });
  }

  bindVolumetricPipeline(froxMod: GPUShaderModule, volPipe: GPUComputePipeline | null): void {
    this.#froxMod = froxMod;
    this.#volFroxelPipe = volPipe;
  }

  #ensureVolumetricPipeline(device: GPUDevice): GPUComputePipeline | null {
    if (this.#volFroxelPipe) return this.#volFroxelPipe;
    if (!this.#froxMod || !this.#volPipeLayout) return null;
    this.#volFroxelPipe = device.createComputePipeline({
      label: 'atmo-hifi froxel vol',
      layout: this.#volPipeLayout,
      compute: { module: this.#froxMod, entryPoint: 'buildFroxelVolumetric' },
    });
    return this.#volFroxelPipe;
  }

  #ensureVolumetricResources(device: GPUDevice): void {
    if (!this.#volLayout) {
      this.#volLayout = device.createBindGroupLayout({
        label: 'atmo-hifi froxel volumetric',
        entries: VOL_FROXEL_LAYOUT_ENTRIES,
      });
      this.#volPipeLayout = device.createPipelineLayout({ bindGroupLayouts: [this.#volLayout] });
    }
    if (!this.#volUniformBuf) {
      this.#volUniformBuf = device.createBuffer({
        label: 'atmo-hifi froxel volumetric uniforms',
        size: FROXEL_VOLUMETRIC_UNIFORM_BYTES,
        usage: GPU_BUF_UNIFORM | GPU_BUF_COPY_DST,
      });
    }
    if (!this.#fallbackCloudTex || !this.#fallbackHistTex) {
      const fb = createFroxelFallbackTextures(device);
      this.#fallbackCloudTex = fb.cloudTex;
      this.#fallbackCloudView = fb.cloudView;
      this.#fallbackHistTex = fb.histTex;
      this.#fallbackHistView = fb.histView;
    }
  }

  #syncSharedBindings(
    frameUniforms: GPUBuffer,
    paramsBuffer: GPUBuffer,
    sampler: GPUSampler,
    transView: GPUTextureView,
    msView: GPUTextureView,
    cloudView: GPUTextureView | null,
    key: string,
  ): void {
    if (
      this.#boundFrameBuf === frameUniforms &&
      this.#boundCloudView === cloudView &&
      this.#boundTransView === transView &&
      this.#boundMsView === msView &&
      this.#boundParamsBuf === paramsBuffer &&
      this.#boundSampler === sampler &&
      this.#sharedBgKey === key
    ) {
      return;
    }
    this.#baseBg = null;
    this.#bgSlots[0] = null;
    this.#bgSlots[1] = null;
    this.#boundFrameBuf = frameUniforms;
    this.#boundCloudView = cloudView;
    this.#boundTransView = transView;
    this.#boundMsView = msView;
    this.#boundParamsBuf = paramsBuffer;
    this.#boundSampler = sampler;
    this.#sharedBgKey = key;
  }

  ensureTextures(device: GPUDevice, cfg: HifiAtmosTierSettings): boolean {
    const dims = this.activeDims(cfg);
    const needPingPong = this.#volumetricsEnabled;
    if (
      this.#texA &&
      (!needPingPong || this.#texB) &&
      this.#allocW === dims.w &&
      this.#allocH === dims.h &&
      this.#allocSlices === dims.slices &&
      this.#allocPingPong === needPingPong
    ) {
      return false;
    }

    const pair = createFroxelTexturePair(device, dims.w, dims.h, dims.slices, needPingPong);

    this.#retire.retire(this.#texA);
    this.#retire.retire(this.#texB);
    this.#texA = pair.texA;
    this.#viewA = pair.viewA;
    this.#texB = pair.texB;
    this.#viewB = pair.viewB;
    this.#allocW = dims.w;
    this.#allocH = dims.h;
    this.#allocSlices = dims.slices;
    this.#allocPingPong = needPingPong;
    this.#writeIdx = 0;
    this.#outputView = pair.viewA;
    this.#baseBg = null;
    this.#bgSlots[0] = null;
    this.#bgSlots[1] = null;
    this.#historyResetPending = true;
    this.#prevPose = null;
    return true;
  }

  prepareBindGroupAndUniforms(params: {
    device: GPUDevice;
    frameUniforms: GPUBuffer;
    paramsBuffer: GPUBuffer;
    sampler: GPUSampler;
    transView: GPUTextureView;
    msView: GPUTextureView;
    ctx: FrameContext;
    ring: RingSpec;
    cfg: HifiAtmosTierSettings;
  }): {
    bindGroup: GPUBindGroup;
    workgroupsX: number;
    workgroupsY: number;
    pipelineOverride: GPUComputePipeline | null;
  } | null {
    const baseLayout = this.#baseLayout;
    if (!baseLayout) return null;

    this.ensureTextures(params.device, params.cfg);
    if (!this.#viewA) return null;

    const ctxExtra = params.ctx as FrameContext & FroxelCloudShadowContext;
    const ctxCloudView = ctxExtra.cloudShadowView ?? null;
    const hasCtxCloud = ctxCloudView !== null;
    const cloudEnabled = hasCtxCloud
      ? (ctxExtra.cloudShadowEnabled ?? true)
      : this.#explicitCloudView !== null && this.#explicitCloudEnabled;

    const dims = this.activeDims(params.cfg);
    const workgroupsX = Math.ceil(dims.w / 4);
    const workgroupsY = Math.ceil(dims.h / 4);

    if (!this.#volumetricsEnabled && !cloudEnabled) {
      this.#prevPose = null;
      this.#historyResetPending = true;
      this.#syncSharedBindings(
        params.frameUniforms,
        params.paramsBuffer,
        params.sampler,
        params.transView,
        params.msView,
        null,
        `${dims.w}x${dims.h}x${dims.slices}:base`,
      );
      if (!this.#baseBg) {
        this.#baseBg = params.device.createBindGroup({
          label: 'atmo-hifi froxel',
          layout: baseLayout,
          entries: [
            { binding: 0, resource: { buffer: params.frameUniforms } },
            { binding: 1, resource: { buffer: params.paramsBuffer } },
            { binding: 2, resource: params.sampler },
            { binding: 3, resource: params.transView },
            { binding: 4, resource: params.msView },
            { binding: 5, resource: this.#viewA },
          ],
        });
      }
      this.#outputView = this.#viewA;
      this.#prevMaxDistM = params.cfg.froxelMaxDistM;
      this.#prevDims = [dims.w, dims.h, dims.slices];
      return { bindGroup: this.#baseBg, workgroupsX, workgroupsY, pipelineOverride: null };
    }

    this.#ensureVolumetricResources(params.device);
    const volLayout = this.#volLayout;
    const volBuf = this.#volUniformBuf;
    const fbCloud = this.#fallbackCloudView;
    const fbHist = this.#fallbackHistView;
    const volPipe = this.#ensureVolumetricPipeline(params.device);
    if (!volLayout || !volBuf || !fbCloud || !fbHist || !volPipe) return null;

    const cloudView = ctxCloudView ?? this.#explicitCloudView ?? fbCloud;
    const pingPong = this.#volumetricsEnabled && this.#viewB !== null;
    const slot: 0 | 1 = pingPong ? this.#writeIdx : 0;
    const writeView = slot === 0 ? this.#viewA : (this.#viewB ?? this.#viewA);
    const histView = pingPong ? (slot === 0 ? (this.#viewB ?? fbHist) : this.#viewA) : fbHist;

    const frameIndex = Number.isFinite(ctxExtra.frameIndex)
      ? Number(ctxExtra.frameIndex)
      : this.#frameCounter;
    this.#frameCounter++;

    const curPose: FroxelCamPose = {
      ts0: params.ctx.view.ts0,
      s: params.ctx.view.s,
      u: params.ctx.view.u,
      h: params.ctx.view.h,
      yaw: params.ctx.view.yaw,
      pitch: params.ctx.view.pitch,
    };

    const step = computeFroxelTemporalStep({
      temporalEnabled: pingPong,
      baseBlend: this.#temporalBlend,
      frameIndex,
      prevPose: this.#prevPose,
      curPose,
      ringCircumferenceM: params.ring.circumferenceM,
      forceReset: this.#historyResetPending,
    });
    if (step.historyReset === 1 && this.#volumetricsEnabled) {
      this.#historyResets++;
    }
    this.#historyResetPending = false;
    this.#prevPose = curPose;

    const hasCustomMatrix = hasCtxCloud
      ? Boolean(ctxExtra.cloudShadowMatrix)
      : this.#explicitCloudHasMat;
    const cloudMode: 0 | 1 | 2 = !cloudEnabled ? 0 : hasCustomMatrix ? 1 : 2;
    const cloudMatrix =
      cloudMode === 1
        ? hasCtxCloud && ctxExtra.cloudShadowMatrix
          ? ctxExtra.cloudShadowMatrix
          : this.#explicitCloudMatrix
        : null;
    const volDirty = packFroxelVolumetricUniforms(
      this.#volData,
      this.#lastUploadedVol,
      this.#hasUploadedVol,
      {
        cloudMode,
        cloudMatrix,
        cloudEdgeFade: hasCtxCloud
          ? (ctxExtra.cloudShadowEdgeFade ?? DEFAULT_CLOUD_EDGE_FADE)
          : this.#explicitCloudEdgeFade,
        cloudShaftStrength:
          hasCtxCloud && ctxExtra.cloudShadowShaftStrength !== undefined
            ? clamp(ctxExtra.cloudShadowShaftStrength, 0, 1)
            : (this.#explicitCloudShaftStrength ?? this.#cloudShaftStrength),
        valleyMistDensity: this.#volumetricsEnabled ? this.#valleyMistDensity : 0,
        valleyMistScaleH: this.#valleyMistScaleH,
        step,
        prevMaxDistM: this.#prevMaxDistM > 0 ? this.#prevMaxDistM : params.cfg.froxelMaxDistM,
        prevDims: [
          this.#prevDims[0] > 0 ? this.#prevDims[0] : dims.w,
          this.#prevDims[1] > 0 ? this.#prevDims[1] : dims.h,
          this.#prevDims[2] > 0 ? this.#prevDims[2] : dims.slices,
        ],
        frameIndex: pingPong ? frameIndex : 0,
      },
    );
    if (volDirty) {
      this.#lastUploadedVol.set(this.#volData);
      this.#hasUploadedVol = true;
      params.device.queue.writeBuffer(
        volBuf,
        0,
        this.#volData.buffer,
        this.#volData.byteOffset,
        FROXEL_VOLUMETRIC_UNIFORM_BYTES,
      );
    }

    this.#syncSharedBindings(
      params.frameUniforms,
      params.paramsBuffer,
      params.sampler,
      params.transView,
      params.msView,
      cloudView,
      `${dims.w}x${dims.h}x${dims.slices}:${pingPong ? 1 : 0}:vol`,
    );

    if (!this.#bgSlots[slot]) {
      this.#bgSlots[slot] = params.device.createBindGroup({
        label: pingPong ? `atmo-hifi froxel ${slot}` : 'atmo-hifi froxel',
        layout: volLayout,
        entries: [
          { binding: 0, resource: { buffer: params.frameUniforms } },
          { binding: 1, resource: { buffer: params.paramsBuffer } },
          { binding: 2, resource: params.sampler },
          { binding: 3, resource: params.transView },
          { binding: 4, resource: params.msView },
          { binding: 5, resource: writeView },
          { binding: 6, resource: { buffer: volBuf } },
          { binding: 7, resource: cloudView },
          { binding: 8, resource: histView },
        ],
      });
    }

    const bg = this.#bgSlots[slot];
    if (!bg) return null;

    this.#outputView = writeView;
    this.#prevMaxDistM = params.cfg.froxelMaxDistM;
    this.#prevDims = [dims.w, dims.h, dims.slices];
    if (pingPong) {
      this.#writeIdx = slot === 0 ? 1 : 0;
    }

    return { bindGroup: bg, workgroupsX, workgroupsY, pipelineOverride: volPipe };
  }

  destroy(): void {
    const { texA, texB, volBuf, fbCloud, fbHist } = {
      texA: this.#texA,
      texB: this.#texB,
      volBuf: this.#volUniformBuf,
      fbCloud: this.#fallbackCloudTex,
      fbHist: this.#fallbackHistTex,
    };
    this.#texA = this.#texB = null;
    this.#viewA = this.#viewB = this.#outputView = null;
    this.#volUniformBuf = null;
    this.#fallbackCloudTex = this.#fallbackHistTex = null;
    this.#fallbackCloudView = this.#fallbackHistView = null;
    this.#baseLayout = this.#volLayout = null;
    this.#volPipeLayout = null;
    this.#volFroxelPipe = null;
    this.#froxMod = null;
    this.#baseBg = null;
    this.#bgSlots[0] = this.#bgSlots[1] = null;
    this.#boundFrameBuf = this.#boundParamsBuf = null;
    this.#boundCloudView = this.#boundTransView = this.#boundMsView = null;
    this.#boundSampler = null;
    this.#sharedBgKey = '';
    this.#allocW = this.#allocH = this.#allocSlices = this.#writeIdx = 0;
    this.#allocPingPong = this.#hasUploadedVol = false;
    this.#historyResetPending = true;
    this.#prevPose = null;
    safeDestroy(texA);
    safeDestroy(texB);
    safeDestroy(volBuf);
    safeDestroy(fbCloud);
    safeDestroy(fbHist);
  }
}
