// Amortized 4-level toroidal terrain material clipmap lifecycle manager (#5376, #5374, Prototype #1 T6).
// Allocates two `rgba8unorm` `texture_2d_array` atlases (`[size, size, 4]` for High 1024 / Low 512)
// and updates only dirty 64x64 toroidal blocks (`0` GPU work when camera is stationary).
import { ClipmapBaker, type ClipmapBakeWorldConfig } from './baker.ts';
import {
  CLIPMAP_BLOCK_TEXELS,
  CLIPMAP_FADE_END,
  CLIPMAP_FADE_START,
  CLIPMAP_LEVEL_COUNT,
  type ClipmapLevelInfo,
  type ClipmapPlannerState,
  type ClipmapTier,
  createClipmapPlannerState,
  DEFAULT_MAX_BLOCKS_PER_FRAME,
  planClipmapUpdate,
  resetClipmapPlannerState,
} from './layout.ts';
import sampleWgsl from './sample.wgsl?raw';

const GPU_BUF_UNIFORM = typeof GPUBufferUsage !== 'undefined' ? GPUBufferUsage.UNIFORM : 0x0040;
const GPU_BUF_COPY_DST = typeof GPUBufferUsage !== 'undefined' ? GPUBufferUsage.COPY_DST : 0x0008;
const GPU_TEX_BINDING =
  typeof GPUTextureUsage !== 'undefined' ? GPUTextureUsage.TEXTURE_BINDING : 0x04;
const GPU_TEX_STORAGE =
  typeof GPUTextureUsage !== 'undefined' ? GPUTextureUsage.STORAGE_BINDING : 0x08;
const GPU_TEX_COPY_SRC = typeof GPUTextureUsage !== 'undefined' ? GPUTextureUsage.COPY_SRC : 0x01;

/** Size in bytes of `ClipmapSampleInfo` uniform buffer (`4 * vec4 + vec4 = 80 B`). */
export const CLIPMAP_SAMPLE_INFO_BYTES = 20 * 4;
export const TERRAIN_CLIPMAP_SAMPLE_WGSL = sampleWgsl;

export interface TerrainMaterialClipmapOptions {
  readonly tier?: ClipmapTier;
  readonly maxBlocksPerFrame?: number;
  readonly circumferenceM?: number;
  readonly waterLevelM?: number;
  readonly seed?: number;
}

export interface ClipmapUpdateSummary {
  readonly dirtyBlocks: number;
  readonly pendingBlocks: number;
  readonly bakedTexels: number;
  readonly stationary: boolean;
  readonly levels: readonly ClipmapLevelInfo[];
}

export interface ClipmapStats {
  readonly tier: ClipmapTier;
  readonly size: number;
  readonly maxBlocksPerFrame: number;
  readonly totalUpdates: number;
  readonly totalBlocksBaked: number;
  readonly lastFrameBlocksBaked: number;
  readonly stationarySkips: number;
  readonly pendingBlocks: number;
  readonly gpuBytes: number;
}

/** Packs `ClipmapSampleInfo` uniforms matching `sample.wgsl` (`4 x level vec4 + control vec4`). */
export function packClipmapSampleInfo(
  outF32: Float32Array,
  levels: readonly ClipmapLevelInfo[],
  fadeStart = CLIPMAP_FADE_START,
  fadeEnd = CLIPMAP_FADE_END,
): void {
  const count = Math.min(CLIPMAP_LEVEL_COUNT, levels.length);
  for (let l = 0; l < CLIPMAP_LEVEL_COUNT; l++) {
    const info = levels[l];
    const base = l * 4;
    if (info) {
      outF32[base] = info.centerS;
      outF32[base + 1] = info.centerU;
      outF32[base + 2] = info.invSpanM;
      outF32[base + 3] = info.halfExtentM;
    } else {
      outF32[base] = 0;
      outF32[base + 1] = 0;
      outF32[base + 2] = 1;
      outF32[base + 3] = 1;
    }
  }
  outF32[16] = fadeStart;
  outF32[17] = fadeEnd;
  outF32[18] = Math.max(1, count);
  outF32[19] = 0;
}

export class TerrainMaterialClipmap {
  readonly #baker = new ClipmapBaker();
  readonly #infoF32 = new Float32Array(CLIPMAP_SAMPLE_INFO_BYTES / 4);
  readonly #lastInfoU32 = new Uint32Array(CLIPMAP_SAMPLE_INFO_BYTES / 4);
  readonly #planner: ClipmapPlannerState;

  #device: GPUDevice | null = null;
  #albedoTex: GPUTexture | null = null;
  #albedoView: GPUTextureView | null = null;
  #normalTex: GPUTexture | null = null;
  #normalView: GPUTextureView | null = null;
  #sampler: GPUSampler | null = null;
  #infoBuffer: GPUBuffer | null = null;
  #hasUploadedInfo = false;

  #maxBlocksPerFrame: number;
  #worldConfig: ClipmapBakeWorldConfig;
  #totalUpdates = 0;
  #totalBlocksBaked = 0;
  #lastFrameBlocksBaked = 0;
  #stationarySkips = 0;
  #destroyed = false;

  constructor(opts: TerrainMaterialClipmapOptions = {}) {
    const tier = opts.tier ?? 'high';
    const circum = opts.circumferenceM ?? 0;
    this.#planner = createClipmapPlannerState(tier, circum);
    this.#maxBlocksPerFrame = Math.max(
      1,
      Math.floor(opts.maxBlocksPerFrame ?? DEFAULT_MAX_BLOCKS_PER_FRAME),
    );
    this.#worldConfig = {
      waterLevelM: opts.waterLevelM ?? 0,
      circumferenceM: circum,
      seed: opts.seed ?? 0,
    };
  }

  get tier(): ClipmapTier {
    return this.#planner.tier;
  }

  get size(): number {
    return this.#planner.size;
  }

  get ready(): boolean {
    return (
      !this.#destroyed &&
      this.#baker.ready &&
      this.#albedoView !== null &&
      this.#normalView !== null &&
      this.#sampler !== null &&
      this.#infoBuffer !== null
    );
  }

  get albedoRoughnessTexture(): GPUTexture | null {
    return this.#albedoTex;
  }

  get normalFlagsTexture(): GPUTexture | null {
    return this.#normalTex;
  }

  get albedoRoughnessView(): GPUTextureView | null {
    return this.#albedoView;
  }

  get normalFlagsView(): GPUTextureView | null {
    return this.#normalView;
  }

  get sampler(): GPUSampler | null {
    return this.#sampler;
  }

  get infoUniformBuffer(): GPUBuffer | null {
    return this.#infoBuffer;
  }

  async init(device: GPUDevice): Promise<void> {
    this.#destroyed = false;
    this.#device = device;
    this.#allocateTargets(device, this.#planner.size);
    if (!this.#sampler) {
      this.#sampler = device.createSampler({
        label: 'terrain-clipmap.repeat-linear',
        addressModeU: 'repeat',
        addressModeV: 'repeat',
        magFilter: 'linear',
        minFilter: 'linear',
      });
    }
    if (!this.#infoBuffer) {
      this.#infoBuffer = device.createBuffer({
        label: 'terrain-clipmap.sample-info',
        size: CLIPMAP_SAMPLE_INFO_BYTES,
        usage: GPU_BUF_UNIFORM | GPU_BUF_COPY_DST,
      });
    }
    await this.#baker.init(device);
  }

  /**
   * Amortizes toroidal clipmap updates for the current camera `(cameraS, cameraU)`.
   * Stationary windows issue zero GPU dispatches and upload zero uniform bytes.
   */
  update(
    encoder: GPUCommandEncoder,
    cameraS: number,
    cameraU: number,
    maxBlocksOverride?: number,
  ): ClipmapUpdateSummary {
    const budget = maxBlocksOverride ?? this.#maxBlocksPerFrame;
    const plan = planClipmapUpdate(this.#planner, cameraS, cameraU, budget);
    this.#totalUpdates++;

    let bakedCount = 0;
    if (
      plan.dirtyBlocks.length > 0 &&
      this.ready &&
      this.#albedoView &&
      this.#normalView &&
      this.#device &&
      this.#infoBuffer
    ) {
      bakedCount = this.#baker.dispatch(
        encoder,
        this.#albedoView,
        this.#normalView,
        plan.dirtyBlocks,
        this.#worldConfig,
      );
      packClipmapSampleInfo(this.#infoF32, plan.levels);
      const nextU32 = new Uint32Array(
        this.#infoF32.buffer,
        this.#infoF32.byteOffset,
        this.#infoF32.length,
      );
      let changed = !this.#hasUploadedInfo;
      if (!changed) {
        for (let i = 0; i < nextU32.length; i++) {
          if (nextU32[i] !== this.#lastInfoU32[i]) {
            changed = true;
            break;
          }
        }
      }
      if (changed) {
        this.#lastInfoU32.set(nextU32);
        this.#hasUploadedInfo = true;
        this.#device.queue.writeBuffer(this.#infoBuffer, 0, this.#infoF32);
      }
    } else if (plan.stationary) {
      this.#stationarySkips++;
    }

    this.#lastFrameBlocksBaked = bakedCount;
    this.#totalBlocksBaked += bakedCount;
    return {
      dirtyBlocks: bakedCount,
      pendingBlocks: plan.pendingDirtyCount,
      bakedTexels: bakedCount * CLIPMAP_BLOCK_TEXELS * CLIPMAP_BLOCK_TEXELS,
      stationary: bakedCount === 0 && plan.stationary,
      levels: plan.levels,
    };
  }

  /** Switches clipmap resolution tier (`'high'` 1024 vs `'low'` 512) and invalidates slots. */
  resize(tier: ClipmapTier): void {
    const prevSize = this.#planner.size;
    resetClipmapPlannerState(this.#planner, tier);
    this.#hasUploadedInfo = false;
    if (this.#device && this.#planner.size !== prevSize) {
      this.#allocateTargets(this.#device, this.#planner.size);
    }
  }

  /** Marks all clipmap slots dirty without reallocating GPU storage. */
  reset(): void {
    resetClipmapPlannerState(this.#planner, this.#planner.tier);
    this.#hasUploadedInfo = false;
  }

  stats(): ClipmapStats {
    const s = this.#planner.size;
    // Two rgba8unorm (4 B/px) texture_2d_array layers across 4 levels
    const gpuBytes = s * s * CLIPMAP_LEVEL_COUNT * 4 * 2;
    return {
      tier: this.#planner.tier,
      size: s,
      maxBlocksPerFrame: this.#maxBlocksPerFrame,
      totalUpdates: this.#totalUpdates,
      totalBlocksBaked: this.#totalBlocksBaked,
      lastFrameBlocksBaked: this.#lastFrameBlocksBaked,
      stationarySkips: this.#stationarySkips,
      pendingBlocks: this.#planner.pendingDirtyCount,
      gpuBytes,
    };
  }

  destroy(): void {
    this.#destroyed = true;
    this.#baker.destroy();
    this.#albedoTex?.destroy();
    this.#albedoTex = null;
    this.#albedoView = null;
    this.#normalTex?.destroy();
    this.#normalTex = null;
    this.#normalView = null;
    this.#infoBuffer?.destroy();
    this.#infoBuffer = null;
    this.#sampler = null;
    this.#device = null;
    this.#hasUploadedInfo = false;
  }

  #allocateTargets(device: GPUDevice, size: number): void {
    this.#albedoTex?.destroy();
    this.#normalTex?.destroy();

    const usage = GPU_TEX_BINDING | GPU_TEX_STORAGE | GPU_TEX_COPY_SRC;
    this.#albedoTex = device.createTexture({
      label: `terrain-clipmap.albedo-${size}`,
      size: [size, size, CLIPMAP_LEVEL_COUNT],
      format: 'rgba8unorm',
      usage,
    });
    this.#normalTex = device.createTexture({
      label: `terrain-clipmap.normal-${size}`,
      size: [size, size, CLIPMAP_LEVEL_COUNT],
      format: 'rgba8unorm',
      usage,
    });
    const viewDesc: GPUTextureViewDescriptor = {
      dimension: '2d-array',
      arrayLayerCount: CLIPMAP_LEVEL_COUNT,
    };
    this.#albedoView = this.#albedoTex.createView(viewDesc);
    this.#normalView = this.#normalTex.createView(viewDesc);
  }
}
