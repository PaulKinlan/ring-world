// 6-level threshold-free, energy-conserving dual-filter compute bloom pyramid with level-0 Karis
// firefly suppression (docs/tasks/render-post.md). All downsample and upsample dispatches can be
// encoded inside one shared `GPUComputePassEncoder` via `prepare()` + `encodeIntoPass()`.
import { type HdrRgbStorageFormat, selectHdrRgbStorageFormat } from '../device/capabilities.ts';
import { deviceSupportsSubgroup32 } from '../device/subgroups.ts';
import { dispatchBloomGatePass, dispatchBloomPyramidPasses } from './bloom-encode.ts';
import {
  bloomUpsampleWeight,
  computeBloomMips,
  computePyramidSizes,
  karisDownsampleCpu,
  simulateUniformBloomEnergy,
} from './bloom-math.ts';
import {
  BLOOM_F16_SUBGROUP_WGSL,
  BLOOM_F16_WGSL,
  BLOOM_FALLBACK_FORMAT,
  BLOOM_GATE_WGSL,
  BLOOM_LEVELS,
  BLOOM_PARAMS_FLOATS,
  BLOOM_SUBGROUP_WGSL,
  BLOOM_WGSL,
  type BloomMipSize,
  type BloomRuntimeState,
  buildBloomWgsl,
  DEFAULT_BLOOM_RADIUS,
  DEFAULT_FIREFLY_STRENGTH,
  GATE_BASE_BYTES,
  GATE_INDIRECT_BYTES,
  GPU_BUF_COPY_DST,
  GPU_BUF_INDIRECT,
  GPU_BUF_STORAGE,
  GPU_BUF_UNIFORM,
  GPU_STAGE_COMPUTE,
  QUARTER_BLOOM_MIN_DIM,
  type RgbTuple,
  resolvedBloomOutputView,
  safeDestroy,
} from './bloom-shaders.ts';
import {
  destroyBloomSlotList,
  ensureBloomTargets,
  flushRetiredBloomSlots,
  prepareBloomTargets,
  prepareQuarterSeedTargets,
  releaseBloomSlots,
} from './bloom-targets.ts';
import {
  type BloomPipelines,
  buildBloomPipelinesAsync,
  buildBloomPipelinesSync,
} from './pipeline-init.ts';

export {
  BLOOM_F16_SUBGROUP_WGSL,
  BLOOM_F16_WGSL,
  BLOOM_LEVELS,
  BLOOM_SUBGROUP_WGSL,
  BLOOM_WGSL,
  type BloomMipSize,
  bloomUpsampleWeight,
  buildBloomWgsl,
  computeBloomMips,
  computePyramidSizes,
  DEFAULT_BLOOM_RADIUS,
  DEFAULT_FIREFLY_STRENGTH,
  karisDownsampleCpu,
  QUARTER_BLOOM_MIN_DIM,
  type RgbTuple,
  simulateUniformBloomEnergy,
};

/** Manages the 6-level compute HDR bloom textures and cached bind groups. */
export class BloomPyramid {
  readonly #state: BloomRuntimeState;
  readonly #passDesc: GPUComputePassDescriptor = { label: 'post.bloom' };

  constructor(device: GPUDevice, levels: number = BLOOM_LEVELS, deferPipelines = false) {
    const clampedLevels = Number.isFinite(levels)
      ? Math.min(Math.max(1, Math.floor(levels)), BLOOM_LEVELS)
      : BLOOM_LEVELS;
    let gateBaseBuf: GPUBuffer | null = null;
    let indirectBuf: GPUBuffer | null = null;
    try {
      const sampler = device.createSampler({
        label: 'post.bloom.linear',
        magFilter: 'linear',
        minFilter: 'linear',
        addressModeU: 'clamp-to-edge',
        addressModeV: 'clamp-to-edge',
      });
      const usingF16 =
        typeof device.features?.has === 'function' && device.features.has('shader-f16');
      const storageFormat = selectHdrRgbStorageFormat(device);
      gateBaseBuf = device.createBuffer({
        label: 'post.bloom.gate.base',
        size: GATE_BASE_BYTES,
        usage: GPU_BUF_UNIFORM | GPU_BUF_COPY_DST,
      });
      indirectBuf = device.createBuffer({
        label: 'post.bloom.gate.indirect',
        size: GATE_INDIRECT_BYTES,
        usage: GPU_BUF_STORAGE | GPU_BUF_INDIRECT,
      });
      const gateLayout = device.createBindGroupLayout({
        label: 'post.bloom.gate',
        entries: [
          { binding: 0, visibility: GPU_STAGE_COMPUTE, buffer: { type: 'uniform' } },
          { binding: 1, visibility: GPU_STAGE_COMPUTE, buffer: { type: 'uniform' } },
          { binding: 2, visibility: GPU_STAGE_COMPUTE, buffer: { type: 'storage' } },
        ],
      });
      this.#state = {
        device,
        levels: clampedLevels,
        sampler,
        gateLayout,
        gateBaseBuf,
        indirectBuf,
        gateBaseScratch: new Uint32Array(BLOOM_LEVELS * 4),
        scratch: new Float32Array(BLOOM_PARAMS_FLOATS),
        downFirstSpec: [null, null, null, null],
        downFirstSpecPending: [false, false, false, false],
        downFusedSpec: [null, null],
        downFusedSpecPending: [false, false],
        pendingSpecialized: new Set(),
        seedGateBaseScratch: new Uint32Array(BLOOM_LEVELS * 4),
        storageFormat,
        pipelines: null,
        usingF16,
        usingSubgroupFused: false,
        slots: [],
        retireSlotsPrev: [],
        retireSlotsNow: [],
        sourceWidth: 0,
        sourceHeight: 0,
        quarterMode: false,
        fusedQuarter: false,
        requestedMaxQuarter: 0,
        level0DownBindGroups: new WeakMap(),
        level0DownBindGroup: null,
        seedDownUniform: null,
        seedDownBindGroups: new WeakMap(),
        seedDownBindGroup: null,
        seedDownActive: false,
        seedDownWgX: 0,
        seedDownWgY: 0,
        seedDownSrcW: 0,
        seedDownSrcH: 0,
        seedDownDstW: 0,
        seedDownDstH: 0,
        seedGateBaseBuf: null,
        seedGateBindGroups: new WeakMap(),
        gateBindGroups: new WeakMap(),
        activeGateBindGroup: null,
        lastFirefly: -1,
        lastRadius: -1,
        destroyed: false,
      };
      if (!deferPipelines) this.#applyPipelines(buildBloomPipelinesSync(this.#pipelineInputs()));
    } catch (err) {
      safeDestroy(gateBaseBuf);
      safeDestroy(indirectBuf);
      throw err;
    }
  }

  #pipelineInputs() {
    const s = this.#state;
    const hasF16 = s.usingF16;
    return {
      device: s.device,
      gateLayout: s.gateLayout,
      gateWgsl: BLOOM_GATE_WGSL,
      preferredFormat: s.storageFormat,
      fallbackFormat: BLOOM_FALLBACK_FORMAT,
      wantsSubgroups: deviceSupportsSubgroup32(s.device),
      selectCode: (storageFormat: HdrRgbStorageFormat, useSubgroups: boolean) =>
        storageFormat === BLOOM_FALLBACK_FORMAT
          ? useSubgroups
            ? hasF16
              ? BLOOM_F16_SUBGROUP_WGSL
              : BLOOM_SUBGROUP_WGSL
            : hasF16
              ? BLOOM_F16_WGSL
              : BLOOM_WGSL
          : buildBloomWgsl(hasF16, useSubgroups, storageFormat),
    };
  }

  #applyPipelines(built: BloomPipelines): void {
    const s = this.#state;
    s.storageFormat = built.storageFormat;
    s.usingSubgroupFused = built.usingSubgroups;
    s.pipelines = built;
  }

  /** Compiles bloom pyramid + gate compute pipelines asynchronously (when `deferPipelines: true`). */
  async initPipelines(): Promise<void> {
    if (this.#state.destroyed || this.#state.pipelines) return;
    const built = await buildBloomPipelinesAsync(this.#pipelineInputs());
    if (!this.#state.destroyed) this.#applyPipelines(built);
  }

  get outputView(): GPUTextureView | null {
    return resolvedBloomOutputView(this.#state);
  }

  get mipSizes(): readonly BloomMipSize[] {
    return this.#state.slots;
  }

  /** True when `csDownFused` uses zero-barrier SIMD32+ subgroup quad reduction (#4798). */
  get usingSubgroupFused(): boolean {
    return this.#state.usingSubgroupFused;
  }

  /** Storage/sampled texture format used by pyramid mip targets (`rg11b10ufloat` on tier-1 GPUs). */
  get storageFormat(): HdrRgbStorageFormat {
    return this.#state.storageFormat;
  }

  /** Reallocates the pyramid only when the source HDR resolution or mip cap changes. */
  ensure(width: number, height: number, maxQuarterLevels?: number): boolean {
    return ensureBloomTargets(this.#state, width, height, maxQuarterLevels);
  }

  /** Ensures targets, step uniforms and source binding are ready before `encodeIntoPass()`. */
  prepare(
    sourceView: GPUTextureView,
    width: number,
    height: number,
    fireflyStrength: number = DEFAULT_FIREFLY_STRENGTH,
    radius: number = DEFAULT_BLOOM_RADIUS,
    gateFrameUniforms: GPUBuffer | null = null,
    maxQuarterLevels?: number,
  ): GPUTextureView {
    return prepareBloomTargets(
      this.#state,
      sourceView,
      width,
      height,
      fireflyStrength,
      radius,
      gateFrameUniforms,
      maxQuarterLevels,
    );
  }

  /**
   * Prepares a single lightweight 1/4 -> 1/8 `csDown` pass from a pre-reduced quarter-res Karis
   * bloom seed emitted by `ResolvePass` (`csResolveSeed`), reusing `down1` and skipping the
   * full-resolution resolved history readback (#4722).
   */
  prepareFromQuarterSeed(
    seedView: GPUTextureView,
    sourceWidth: number,
    sourceHeight: number,
    seedWidth: number,
    seedHeight: number,
    gateFrameUniforms: GPUBuffer | null = null,
    maxQuarterLevels?: number,
  ): GPUTextureView {
    return prepareQuarterSeedTargets(
      this.#state,
      seedView,
      sourceWidth,
      sourceHeight,
      seedWidth,
      seedHeight,
      gateFrameUniforms,
      maxQuarterLevels,
    );
  }

  /** True when the bloom pyramid compiled with hardware `shader-f16` (false after `destroy()`). */
  get usingF16(): boolean {
    return this.#state.usingF16;
  }

  /** Number of in-flight async specialized bloom compute pipeline compilations. */
  get pendingSpecializedPipelineCount(): number {
    return this.#state.pendingSpecialized.size;
  }

  /** Resolves once all currently in-flight specialized bloom pipeline compilations settle. */
  async waitForPendingPipelines(): Promise<void> {
    while (this.#state.pendingSpecialized.size > 0) {
      await Promise.allSettled(Array.from(this.#state.pendingSpecialized));
    }
  }

  /**
   * Dispatches only the 1-thread `csGateBloom` indirect-argument writer (when GPU gating is active).
   * Callers sharing a compute pass with independent stages (e.g. `ExposureStage` histogram, #5297)
   * can schedule `encodeGateIntoPass` alongside `encodeHistogramIntoPass` so one unified barrier
   * satisfies both `indirectBuf` and `histogram` before `encodeDispatchesIntoPass`.
   */
  encodeGateIntoPass(pass: GPUComputePassEncoder): void {
    dispatchBloomGatePass(pass, this.#state);
  }

  /** Dispatches the bloom downsample/upsample pyramid after `encodeGateIntoPass` (if gated). */
  encodeDispatchesIntoPass(pass: GPUComputePassEncoder): void {
    dispatchBloomPyramidPasses(pass, this.#state);
  }

  /** Dispatches gate + all downsample and upsample levels inside an open `GPUComputePassEncoder`. */
  encodeIntoPass(pass: GPUComputePassEncoder): void {
    this.encodeGateIntoPass(pass);
    this.encodeDispatchesIntoPass(pass);
  }

  /** Standalone entry point opening one compute pass and returning the combined bloom view. */
  encode(
    encoder: GPUCommandEncoder,
    sourceView: GPUTextureView,
    width: number,
    height: number,
    fireflyStrength: number = DEFAULT_FIREFLY_STRENGTH,
    radius: number = DEFAULT_BLOOM_RADIUS,
  ): GPUTextureView {
    const outView = this.prepare(sourceView, width, height, fireflyStrength, radius);
    const pass = encoder.beginComputePass(this.#passDesc);
    try {
      this.encodeIntoPass(pass);
    } finally {
      pass.end();
    }
    return outView;
  }

  /** Defers mip texture and uniform buffer destruction while bloom is idle (#1265). */
  releaseTargets(): void {
    flushRetiredBloomSlots(this.#state);
    if (this.#state.slots.length === 0) return;
    releaseBloomSlots(this.#state, true);
  }

  destroy(): void {
    const s = this.#state;
    if (s.destroyed) return;
    s.destroyed = true;
    releaseBloomSlots(s, false);
    destroyBloomSlotList(s.retireSlotsPrev);
    destroyBloomSlotList(s.retireSlotsNow);
    safeDestroy(s.gateBaseBuf);
    safeDestroy(s.indirectBuf);
    safeDestroy(s.seedDownUniform);
    safeDestroy(s.seedGateBaseBuf);
    s.seedDownUniform = null;
    s.seedGateBaseBuf = null;
    s.seedGateBindGroups = new WeakMap();
    s.seedDownSrcW = 0;
    s.seedDownSrcH = 0;
    s.seedDownWgX = 0;
    s.seedDownWgY = 0;
    s.seedGateBaseScratch.fill(0);
    s.downFirstSpec.fill(null);
    s.downFirstSpecPending.fill(false);
    s.downFusedSpec.fill(null);
    s.downFusedSpecPending.fill(false);
    s.pendingSpecialized.clear();
    s.usingF16 = false;
    s.gateBindGroups = new WeakMap();
    s.activeGateBindGroup = null;
  }
}
