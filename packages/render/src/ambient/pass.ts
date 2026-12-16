// Ambient occlusion render pass (`#158 render-ambient`, order 160, flag `render-ambient`).
//
// Tier split (docs/tasks/render-ambient.md, docs/design/34-rendering-pipeline.md):
// - `laptop` (`quality === 'low'`): zero screen-space work; callers sample baked terrain horizon
//   occlusion directly (`HorizonOcclusionBaker` / `bakeHorizonOcclusionCpu`, `ambientAt` with
//   `gtaoStrength = 0`).
// - `hero` (`quality === 'high'`): half-resolution Jimenez (2016) GTAO + depth-aware 3x3 Gaussian
//   bilateral denoise + motion-reprojected temporal variance clamp in ONE GPUComputePassEncoder
//   (packed WebGPU-core-portable `r32uint` via `pack2x16float(ao, linZ)`), followed by a single
//   3-vertex fullscreen blit into the `r8unorm` half-res `ambient` target matching PR #334.
//
// Steady-state `encode(ctx)` performs zero GPU or JS object allocations.
import {
  type FrameContext,
  QUALITY_LEVEL_OF,
  QUALITY_TIERS,
  type QualityLevel,
  RENDER_TARGETS,
  type RenderPass,
  type RenderPassFactory,
  type RingSpec,
  renderTargetExtent,
} from '@arcward/core';
import { ringKey } from '@arcward/ringspec';
import { applySharedColorViewport } from '../frame/hifi-hooks.ts';
import { DEFAULT_GTAO_CONFIG, type GtaoConfig } from './gtao.ts';
import { GTAO_UNIFORM_BYTES } from './gtao-shader.ts';
import {
  createAmbientPipelineHandles,
  destroyAmbientPipelineResources,
  initAmbientPipelineResources,
} from './pass-pipelines.ts';
import {
  AMBIENT_HERO_GPU_BUDGET_MS,
  AMBIENT_TARGET_FORMAT,
  type AmbientExternalInputs,
  type AmbientPassOptions,
  type AmbientPassStats,
  type AmbientUniformScratch,
  firstValidDim,
  flag,
  GPU_TEX_COPY_DST,
  GPU_TEX_STORAGE,
  PASS_ORDER_AMBIENT,
  writeAmbientUniforms,
} from './pass-shared.ts';
import {
  createAmbientTargetState,
  ensureAmbientBindGroups,
  ensureAmbientTargets,
  flushAllRetiredAmbient,
  flushRetiredAmbient,
  invalidateAmbientBindGroups,
  releaseAmbientTargets,
} from './pass-targets.ts';

export { renderTargetExtent } from '@arcward/core';
export {
  applyAmbientOcclusion,
  combineAmbientOcclusion,
  DEFAULT_GTAO_CONFIG,
  type GtaoConfig,
  gtaoDistanceFalloff,
  gtaoIntegrateSlice,
  temporalVarianceClamp,
} from './gtao.ts';
export {
  AMBIENT_AT_WGSL,
  AMBIENT_BLIT_WGSL,
  AMBIENT_PACK_R8_WGSL,
  buildGtaoShaderWgsl,
  GTAO_SHADER_F16_WGSL,
  GTAO_SHADER_WGSL,
} from './gtao-shader.ts';
export {
  bakeHorizonOcclusionCpu,
  HORIZON_ANGLE_OFFSET_RAD,
  HORIZON_ANGLE_STEP_RAD,
  HORIZON_DEFAULT_GAIN,
  HORIZON_DIRECTIONS,
  HORIZON_OCCLUSION_WGSL,
  HORIZON_STEPS,
  type HorizonBakeOptions,
  HorizonOcclusionBaker,
  sampleHorizonOcclusionAt,
} from './horizon.ts';
export { AMBIENT_BIND_GROUP, AmbientResources, ambientSampleWgsl } from './resources.ts';
export {
  AMBIENT_HERO_GPU_BUDGET_MS,
  AMBIENT_TARGET_FORMAT,
  type AmbientExternalInputs,
  type AmbientPassOptions,
  type AmbientPassStats,
  flag,
  PASS_ORDER_AMBIENT,
};

export class AmbientPass implements RenderPass {
  readonly name = 'ambient';
  readonly order = PASS_ORDER_AMBIENT;
  readonly stats: AmbientPassStats = {
    tier: 'laptop',
    enabled: false,
    internalWidth: 0,
    internalHeight: 0,
    halfWidth: 0,
    halfHeight: 0,
    historyValid: false,
    frameIndex: 0,
    lastEncodeCpuMs: 0,
    vramBytes: 0,
  };

  readonly #config: GtaoConfig = { ...DEFAULT_GTAO_CONFIG };
  readonly #uniforms: AmbientUniformScratch;
  readonly #computePassDesc: GPUComputePassDescriptor = { label: 'ambient gtao+denoise' };
  readonly #copySrc: GPUTexelCopyBufferInfo = {
    buffer: undefined as unknown as GPUBuffer,
    offset: 0,
    bytesPerRow: 256,
  };
  readonly #copyDst: GPUTexelCopyTextureInfo = {
    texture: undefined as unknown as GPUTexture,
  };
  readonly #copySize: GPUExtent3DDict = { width: 1, height: 1 };
  readonly #blitAttachment: GPURenderPassColorAttachment = {
    view: undefined as unknown as GPUTextureView,
    clearValue: { r: 1, g: 0, b: 0, a: 1 },
    loadOp: 'clear',
    storeOp: 'store',
  };
  readonly #blitPassDesc: GPURenderPassDescriptor = {
    label: 'ambient r8unorm blit',
    colorAttachments: [this.#blitAttachment],
  };

  readonly #pipes = createAmbientPipelineHandles();
  readonly #targets = createAmbientTargetState();
  #lastUsedDirectR8 = false;
  #external: AmbientExternalInputs | null = null;
  #historyIndex: 0 | 1 = 0;
  #historyValid = false;
  #frameIndex = 0;
  #skipR8Blit = false;
  #reducedMotion = false;

  constructor(opts: AmbientPassOptions = {}) {
    this.#reducedMotion = Boolean(opts.reducedMotion);
    const uniformF32 = new Float32Array(GTAO_UNIFORM_BYTES / 4);
    this.#uniforms = {
      uniformF32,
      uniformU32: new Uint32Array(uniformF32.buffer),
      lastUploadedUniformU32: new Uint32Array(GTAO_UNIFORM_BYTES / 4),
      hasUploadedUniforms: false,
      lastUploadedBytes: 0,
    };
  }

  /** True when active GTAO bilateral compute pipelines compiled with hardware `shader-f16`. */
  get usingF16(): boolean {
    return this.#pipes.usingF16;
  }

  /** Telemetry mirror of `usingF16` (`false` before `init`, after `destroy`, or on `f16 -> f32` fallback). */
  get lastUsedF16(): boolean {
    return this.#pipes.usingF16;
  }

  /** True when the device compiled the `texture-formats-tier1` fused direct `r8unorm` denoise pipeline (#4798). */
  get supportsDirectR8Storage(): boolean {
    return this.#pipes.denoiseDirectPipeline !== null;
  }

  /** True when the most recent `encode()` wrote `r8unorm` directly from `csTemporalBilateral` (zero staging/copy/blit). */
  get lastUsedDirectR8Storage(): boolean {
    return this.#lastUsedDirectR8;
  }

  /** Byte count uploaded by the most recent GTAO uniform upload (`0` when disabled or bit-identical). */
  get lastUploadedBytes(): number {
    return this.#uniforms.lastUploadedBytes;
  }

  /** True when `prefers-reduced-motion` freezes temporal R2 sampling rotation cleanly. */
  get reducedMotion(): boolean {
    return this.#reducedMotion;
  }

  /** Enables or disables `prefers-reduced-motion` temporal rotation freeze (resets history on toggle). */
  setReducedMotion(reduced: boolean): void {
    const next = Boolean(reduced);
    if (this.#reducedMotion !== next) {
      this.#reducedMotion = next;
      this.resetHistory();
    }
  }

  /** Number of asynchronous GPU pipeline compilations currently in flight for this pass. */
  get pendingSpecializedPipelineCount(): number {
    return this.#pipes.pendingPipelines;
  }

  /** Resolves once any in-flight asynchronous pipeline compilation settles. */
  async waitForPendingPipelines(): Promise<void> {
    const p = this.#pipes.initPromise;
    if (p) {
      await p.catch(() => undefined);
    }
  }

  async init(device: GPUDevice, ring: RingSpec): Promise<void> {
    this.destroy();
    const run = initAmbientPipelineResources(this.#pipes, device, ring, () => {
      this.#uniforms.hasUploadedUniforms = false;
      this.#uniforms.lastUploadedBytes = 0;
      this.resetHistory();
    });
    this.#pipes.initPromise = run;
    try {
      await run;
    } finally {
      if (this.#pipes.initPromise === run) {
        this.#pipes.initPromise = null;
      }
    }
  }

  setRing(ring: RingSpec): void {
    const next = ringKey(ring);
    if (next !== this.#pipes.ringKey) {
      this.#pipes.ringKey = next;
      this.resetHistory();
    }
  }

  /** Overrides selected GTAO runtime parameters without reallocating GPU pipelines. */
  setConfig(partial: Partial<GtaoConfig>): void {
    if (!partial || typeof partial !== 'object') return;
    for (const [k, v] of Object.entries(partial)) {
      if (v !== undefined && Object.hasOwn(DEFAULT_GTAO_CONFIG, k)) {
        (this.#config as unknown as Record<string, unknown>)[k] = v;
      }
    }
  }

  get config(): Readonly<GtaoConfig> {
    return this.#config;
  }

  /** Wires standalone G-buffer views before `#152 render-hifi-integration` supplies `ctx.targets`. */
  setExternalInputs(inputs: AmbientExternalInputs | null): void {
    this.#external = inputs;
    invalidateAmbientBindGroups(this.#targets);
    this.resetHistory();
  }

  /** Diagnostic toggle allowing GPU checks to isolate compute cost from the `r8unorm` blit pass. */
  setSkipR8Blit(skip: boolean): void {
    this.#skipR8Blit = skip;
  }

  /** Discards temporal history on camera cuts, teleports, resize, or quality transitions. */
  resetHistory(): void {
    this.#historyValid = false;
    this.#frameIndex = 0;
    this.stats.historyValid = false;
    this.stats.frameIndex = 0;
  }

  /** Latest half-resolution packed `(ao, linZ)` `r32uint` texture view for `ambientAt(...)`. */
  get packedView(): GPUTextureView | null {
    if (!this.#targets.historyViews || !this.stats.enabled) return null;
    const latest = 1 - this.#historyIndex;
    return this.#targets.historyViews[latest] ?? null;
  }

  /** Fallback half-resolution `r8unorm` view written when neither `ctx.targets` nor external inputs pass one. */
  get ambientView(): GPUTextureView | null {
    return this.#targets.fallbackAmbientView;
  }

  encode(ctx: FrameContext): void {
    const t0 = performance.now();
    const pipes = this.#pipes;
    const targets = this.#targets;
    flushRetiredAmbient(targets);
    const tier: QualityLevel = Object.hasOwn(QUALITY_LEVEL_OF, ctx.quality)
      ? QUALITY_LEVEL_OF[ctx.quality]
      : 'laptop';
    this.stats.tier = tier;
    const scale = RENDER_TARGETS.ambient.scale[tier];
    if (
      !QUALITY_TIERS[tier].gtao ||
      scale <= 0 ||
      !pipes.device ||
      !pipes.gtaoPipeline ||
      !pipes.denoisePipeline ||
      !pipes.blitPipeline ||
      !pipes.uniformBuffer
    ) {
      if (this.stats.enabled) this.resetHistory();
      this.stats.enabled = false;
      this.#lastUsedDirectR8 = false;
      this.#uniforms.lastUploadedBytes = 0;
      pipes.resources?.clear();
      // Defer-retire half-res GTAO targets on laptop downgrade so any pre-order pass in this
      // frame's command encoder referencing AmbientResources stays valid through queue.submit (#1240).
      if (
        targets.rawTex ||
        targets.historyTex ||
        targets.fallbackAmbientTex ||
        targets.r8StageBuf
      ) {
        releaseAmbientTargets(
          targets,
          pipes,
          this.stats,
          this.#blitAttachment,
          this.#copySrc,
          this.#copyDst,
          true,
        );
        invalidateAmbientBindGroups(targets);
      }
      this.stats.lastEncodeCpuMs = performance.now() - t0;
      return;
    }

    const ext = this.#external;
    const targetViews = ctx.targets?.views;
    const depthView = ext?.depthView ?? ctx.depthView;
    const normalRoughView = ext?.normalRoughnessView ?? targetViews?.normalRoughness;
    const motionView = ext?.motionView ?? targetViews?.motion;
    if (!depthView || !normalRoughView || !motionView) {
      if (this.stats.enabled) this.resetHistory();
      this.stats.enabled = false;
      this.#lastUsedDirectR8 = false;
      this.#uniforms.lastUploadedBytes = 0;
      pipes.resources?.clear();
      this.stats.lastEncodeCpuMs = performance.now() - t0;
      return;
    }

    const internalW = firstValidDim(ext?.internalWidth, ctx.targets?.internalWidth, ctx.width);
    const internalH = firstValidDim(ext?.internalHeight, ctx.targets?.internalHeight, ctx.height);
    const halfW = renderTargetExtent(internalW, scale);
    const halfH = renderTargetExtent(internalH, scale);
    const externalAmbient = ext?.ambientView ?? targetViews?.ambient;
    const targetTextures = (
      ctx.targets as { readonly textures?: { readonly ambient?: GPUTexture } } | undefined
    )?.textures;
    const externalAmbientTex = ext?.ambientTexture ?? targetTextures?.ambient ?? null;
    const needFallbackAmbient = !this.#skipR8Blit && externalAmbient === undefined;
    const externalAmbientDirectFits =
      externalAmbientTex !== null &&
      externalAmbient !== undefined &&
      ((externalAmbientTex.usage ?? 0) & GPU_TEX_STORAGE) !== 0 &&
      externalAmbientTex.width >= halfW &&
      externalAmbientTex.height >= halfH;
    const canDirectR8 =
      !this.#skipR8Blit &&
      pipes.denoiseDirectPipeline !== null &&
      pipes.denoiseDirectBgl !== null &&
      (externalAmbientTex !== null ? externalAmbientDirectFits : needFallbackAmbient);
    const externalAmbientFits =
      externalAmbientTex !== null &&
      ((externalAmbientTex.usage ?? 0) & GPU_TEX_COPY_DST) !== 0 &&
      externalAmbientTex.width >= halfW &&
      externalAmbientTex.height >= halfH;
    const canCopyPack =
      !this.#skipR8Blit &&
      !canDirectR8 &&
      typeof ctx.encoder.copyBufferToTexture === 'function' &&
      pipes.packPipeline !== null &&
      pipes.packBgl !== null &&
      pipes.packParamsBuf !== null &&
      (externalAmbientTex !== null ? externalAmbientFits : needFallbackAmbient);

    ensureAmbientTargets(
      targets,
      pipes,
      this.stats,
      this.#blitAttachment,
      this.#copySrc,
      this.#copyDst,
      pipes.device,
      internalW,
      internalH,
      halfW,
      halfH,
      needFallbackAmbient,
      canCopyPack,
      () => this.resetHistory(),
    );
    const directAmbientView = canDirectR8 ? (externalAmbient ?? targets.fallbackAmbientView) : null;
    ensureAmbientBindGroups(
      targets,
      pipes,
      pipes.device,
      ctx.frameUniforms,
      depthView,
      normalRoughView,
      motionView,
      directAmbientView,
    );

    const gtaoBgs = targets.gtaoBindGroups;
    const denoiseBgs = targets.denoiseBindGroups;
    const blitBgs = targets.blitBindGroups;
    if (!gtaoBgs || !denoiseBgs || !blitBgs) {
      this.stats.enabled = false;
      this.#lastUsedDirectR8 = false;
      pipes.resources?.clear();
      this.stats.lastEncodeCpuMs = performance.now() - t0;
      return;
    }

    const curr = this.#historyIndex;
    writeAmbientUniforms(
      this.#uniforms,
      pipes.device,
      pipes.uniformBuffer,
      this.#config,
      ctx,
      internalW,
      internalH,
      halfW,
      halfH,
      this.#frameIndex,
      this.#historyValid,
      this.#reducedMotion,
    );

    const directBgs = targets.denoiseDirectBindGroups;
    const useDirectR8 =
      canDirectR8 &&
      pipes.denoiseDirectPipeline !== null &&
      directBgs !== null &&
      directAmbientView !== null;
    const ambientTexOut = externalAmbientTex ?? targets.fallbackAmbientTex;
    const packBgs = targets.packBindGroups;
    const useComputePack =
      !useDirectR8 &&
      canCopyPack &&
      ambientTexOut !== null &&
      targets.r8StageBuf !== null &&
      packBgs !== null;

    const groupsX = (halfW + 7) >> 3;
    const groupsY = (halfH + 7) >> 3;
    const gtaoGroupsY = (halfH + 31) >> 5;
    const cpass = ctx.encoder.beginComputePass(this.#computePassDesc);
    try {
      cpass.setPipeline(pipes.gtaoPipeline);
      cpass.setBindGroup(0, gtaoBgs[curr]);
      cpass.dispatchWorkgroups(groupsX, gtaoGroupsY);
      if (useDirectR8 && pipes.denoiseDirectPipeline) {
        cpass.setPipeline(pipes.denoiseDirectPipeline);
        cpass.setBindGroup(0, directBgs[curr]);
        cpass.dispatchWorkgroups((halfW + 15) >> 4, groupsY);
      } else {
        cpass.setPipeline(pipes.denoisePipeline);
        cpass.setBindGroup(0, denoiseBgs[curr]);
        cpass.dispatchWorkgroups((halfW + 15) >> 4, groupsY);
        if (useComputePack && pipes.packPipeline) {
          cpass.setPipeline(pipes.packPipeline);
          cpass.setBindGroup(0, packBgs[curr]);
          cpass.dispatchWorkgroups((((halfW + 3) >> 2) + 15) >> 4, (halfH + 3) >> 2);
        }
      }
    } finally {
      cpass.end();
    }
    this.#lastUsedDirectR8 = useDirectR8;

    if (useDirectR8) {
      // r8unorm output already written directly inside csTemporalBilateral (#4798).
    } else if (useComputePack && targets.r8StageBuf && ambientTexOut) {
      this.#copySrc.buffer = targets.r8StageBuf;
      this.#copySrc.bytesPerRow = targets.r8StageBytesPerRow;
      this.#copyDst.texture = ambientTexOut;
      this.#copySize.width = halfW;
      this.#copySize.height = halfH;
      try {
        ctx.encoder.copyBufferToTexture(this.#copySrc, this.#copyDst, this.#copySize);
      } finally {
        this.#copySrc.buffer = undefined as unknown as GPUBuffer;
        this.#copyDst.texture = undefined as unknown as GPUTexture;
      }
    } else {
      const ambientOut = externalAmbient ?? targets.fallbackAmbientView;
      if (!this.#skipR8Blit && ambientOut) {
        this.#blitAttachment.view = ambientOut;
        let rpass: GPURenderPassEncoder | null = null;
        try {
          rpass = ctx.encoder.beginRenderPass(this.#blitPassDesc);
          applySharedColorViewport(
            rpass,
            halfW,
            halfH,
            externalAmbientTex?.width ?? halfW,
            externalAmbientTex?.height ?? halfH,
          );
          rpass.setPipeline(pipes.blitPipeline);
          rpass.setBindGroup(0, blitBgs[curr]);
          rpass.draw(3);
        } finally {
          try {
            rpass?.end();
          } finally {
            this.#blitAttachment.view = undefined as unknown as GPUTextureView;
          }
        }
      }
    }

    this.#historyIndex = curr === 0 ? 1 : 0;
    this.#historyValid = true;
    this.#frameIndex = (this.#frameIndex + 1) >>> 0;
    pipes.resources?.setPacked(targets.historyViews?.[curr] ?? null, 1);
    this.stats.enabled = true;
    this.stats.internalWidth = internalW;
    this.stats.internalHeight = internalH;
    this.stats.halfWidth = halfW;
    this.stats.halfHeight = halfH;
    this.stats.historyValid = true;
    this.stats.frameIndex = this.#frameIndex;
    this.stats.lastEncodeCpuMs = performance.now() - t0;
  }

  destroy(): void {
    this.#uniforms.hasUploadedUniforms = false;
    this.#uniforms.lastUploadedBytes = 0;
    releaseAmbientTargets(
      this.#targets,
      this.#pipes,
      this.stats,
      this.#blitAttachment,
      this.#copySrc,
      this.#copyDst,
      false,
    );
    flushAllRetiredAmbient(this.#targets);
    invalidateAmbientBindGroups(this.#targets);
    destroyAmbientPipelineResources(this.#pipes);
    this.#lastUsedDirectR8 = false;
    this.stats.enabled = false;
    this.resetHistory();
  }
}

const createAmbientPass: RenderPassFactory = () => new AmbientPass();
export default createAmbientPass;
