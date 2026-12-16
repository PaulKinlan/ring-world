// Automatic exposure from a 64-bin log2 luminance histogram in compute (docs/tasks/render-post.md).
// Targets the weighted geometric mean between the 50th and 90th percentiles, excludes pixels inside
// the star disc and extreme star-disc emitters, and adapts asymmetrically in log2 stops (~1 s up
// when the scene brightens, ~3 s down when the scene darkens) to match eye adaptation without pump.
import { deviceSupportsSubgroup32 } from '../device/subgroups.ts';
import {
  adaptExposure,
  binCenterLog2,
  buildLuminanceHistogram,
  clamp,
  clampPositiveExposure,
  computeHistogramTarget,
  DEFAULT_EXPOSURE_CONFIG,
  DEFAULT_MIN_EXPOSURE_LOG2,
  EXPOSURE_PARAMS_BYTES,
  EXPOSURE_PARAMS_FLOATS,
  EXPOSURE_STATE_BYTES,
  type ExposureConfig,
  type ExposureEvalConfig,
  type ExposureRange,
  exposureRangeForRing,
  finiteOr,
  HISTOGRAM_BINS,
  HISTOGRAM_BUFFER_BYTES,
  HISTOGRAM_WORKGROUP_X,
  HISTOGRAM_WORKGROUP_Y,
  type HistogramSample,
  type HistogramTargetResult,
  histogramStrideForQuality,
  isInsideStarDisc,
  luminanceRec709,
  luminanceToBin,
  MIN_ARTIFICIAL_EXPOSURE_SHIFT_LOG2,
  resolveExposureBounds,
} from './exposure-math.ts';
import {
  buildExposureReduceWgsl,
  EXPOSURE_HISTOGRAM_WGSL,
  EXPOSURE_REDUCE_SUBGROUP_WGSL,
  EXPOSURE_REDUCE_WGSL,
} from './exposure-wgsl.ts';
import {
  buildExposurePipelinesAsync,
  buildExposurePipelinesSync,
  createExposureLayouts,
  type ExposurePipelines,
} from './pipeline-init.ts';

export {
  adaptExposure,
  binCenterLog2,
  buildExposureReduceWgsl,
  buildLuminanceHistogram,
  computeHistogramTarget,
  DEFAULT_EXPOSURE_CONFIG,
  DEFAULT_MIN_EXPOSURE_LOG2,
  EXPOSURE_HISTOGRAM_WGSL,
  EXPOSURE_PARAMS_BYTES,
  EXPOSURE_PARAMS_FLOATS,
  EXPOSURE_REDUCE_SUBGROUP_WGSL,
  EXPOSURE_REDUCE_WGSL,
  EXPOSURE_STATE_BYTES,
  type ExposureConfig,
  type ExposureEvalConfig,
  type ExposureRange,
  exposureRangeForRing,
  HISTOGRAM_BINS,
  HISTOGRAM_BUFFER_BYTES,
  HISTOGRAM_WORKGROUP_X,
  HISTOGRAM_WORKGROUP_Y,
  type HistogramSample,
  type HistogramTargetResult,
  histogramStrideForQuality,
  isInsideStarDisc,
  luminanceRec709,
  luminanceToBin,
  MIN_ARTIFICIAL_EXPOSURE_SHIFT_LOG2,
};

const GPU_BUF_COPY_SRC = typeof GPUBufferUsage !== 'undefined' ? GPUBufferUsage.COPY_SRC : 0x0004;
const GPU_BUF_COPY_DST = typeof GPUBufferUsage !== 'undefined' ? GPUBufferUsage.COPY_DST : 0x0008;
const GPU_BUF_UNIFORM = typeof GPUBufferUsage !== 'undefined' ? GPUBufferUsage.UNIFORM : 0x0040;
const GPU_BUF_STORAGE = typeof GPUBufferUsage !== 'undefined' ? GPUBufferUsage.STORAGE : 0x0080;

function safeDestroy(resource: { destroy(): void } | null | undefined): void {
  if (!resource) return;
  try {
    resource.destroy();
  } catch {
    // Ignore lost-device destroy errors during teardown.
  }
}

export interface ExposureEncodeOptions {
  readonly frameUniforms: GPUBuffer;
  readonly sceneView: GPUTextureView;
  readonly width: number;
  readonly height: number;
  readonly stride: number;
  readonly dtS: number;
  readonly starAngularRadiusRad: number;
  readonly range: ExposureRange;
  readonly config?: ExposureConfig;
}

/** GPU compute implementation of the 64-bin histogram and temporal adaptation pass. */
export class ExposureStage {
  readonly histogramBuffer: GPUBuffer;
  /** Copy of the most recently reduced 64 bins (persisted after `histogramBuffer` is zeroed). */
  readonly histogramSnapshotBuffer: GPUBuffer;
  readonly stateBuffer: GPUBuffer;
  readonly #device: GPUDevice;
  readonly #paramsBuffer: GPUBuffer;
  readonly #paramsData = new Float32Array(EXPOSURE_PARAMS_FLOATS);
  readonly #histLayout: GPUBindGroupLayout;
  readonly #histPipeLayout: GPUPipelineLayout;
  readonly #reducePipeLayout: GPUPipelineLayout;
  #histPipeline!: GPUComputePipeline;
  #reducePipeline!: GPUComputePipeline;
  #pipelinesReady = false;
  readonly #reduceBindGroup: GPUBindGroup;
  #usingSubgroupReduce = false;
  readonly #histPassDesc: GPUComputePassDescriptor = { label: 'post.exposure' };
  #histBindGroups = new WeakMap<GPUTextureView, { frame: GPUBuffer; group: GPUBindGroup }>();
  #histBindGroup: GPUBindGroup | null = null;
  #wgX = 1;
  #wgY = 1;
  #needsReset = true;
  #destroyed = false;

  constructor(device: GPUDevice, deferPipelines = false) {
    this.#device = device;
    let paramsBuffer: GPUBuffer | null = null;
    let histogramBuffer: GPUBuffer | null = null;
    let histogramSnapshotBuffer: GPUBuffer | null = null;
    let stateBuffer: GPUBuffer | null = null;
    try {
      paramsBuffer = device.createBuffer({
        label: 'post.exposure.params',
        size: EXPOSURE_PARAMS_BYTES,
        usage: GPU_BUF_UNIFORM | GPU_BUF_COPY_DST,
      });
      histogramBuffer = device.createBuffer({
        label: 'post.exposure.histogram',
        size: HISTOGRAM_BUFFER_BYTES,
        usage: GPU_BUF_STORAGE | GPU_BUF_COPY_SRC | GPU_BUF_COPY_DST,
      });
      histogramSnapshotBuffer = device.createBuffer({
        label: 'post.exposure.histogram.snapshot',
        size: HISTOGRAM_BUFFER_BYTES,
        usage: GPU_BUF_STORAGE | GPU_BUF_COPY_SRC,
      });
      stateBuffer = device.createBuffer({
        label: 'post.exposure.state',
        size: EXPOSURE_STATE_BYTES,
        usage: GPU_BUF_STORAGE | GPU_BUF_COPY_SRC | GPU_BUF_COPY_DST,
      });
      this.#paramsBuffer = paramsBuffer;
      this.histogramBuffer = histogramBuffer;
      this.histogramSnapshotBuffer = histogramSnapshotBuffer;
      this.stateBuffer = stateBuffer;
      const initLog2 = Math.log2(DEFAULT_EXPOSURE_CONFIG.keyValue);
      device.queue.writeBuffer(
        this.stateBuffer,
        0,
        new Float32Array([
          DEFAULT_EXPOSURE_CONFIG.defaultExposure,
          DEFAULT_EXPOSURE_CONFIG.defaultExposure,
          DEFAULT_EXPOSURE_CONFIG.defaultExposure,
          initLog2,
        ]),
      );

      const { histLayout, reduceLayout, histPipeLayout, reducePipeLayout } =
        createExposureLayouts(device);
      this.#histLayout = histLayout;
      this.#histPipeLayout = histPipeLayout;
      this.#reducePipeLayout = reducePipeLayout;
      if (!deferPipelines) {
        this.#applyPipelines(
          buildExposurePipelinesSync(
            device,
            this.#histPipeLayout,
            this.#reducePipeLayout,
            EXPOSURE_HISTOGRAM_WGSL,
            EXPOSURE_REDUCE_WGSL,
            EXPOSURE_REDUCE_SUBGROUP_WGSL,
            deviceSupportsSubgroup32(device),
          ),
        );
      }
      this.#reduceBindGroup = device.createBindGroup({
        label: 'post.exposure.reduce',
        layout: reduceLayout,
        entries: [
          { binding: 0, resource: { buffer: this.#paramsBuffer } },
          { binding: 1, resource: { buffer: this.histogramBuffer } },
          { binding: 2, resource: { buffer: this.stateBuffer } },
          { binding: 3, resource: { buffer: this.histogramSnapshotBuffer } },
        ],
      });
    } catch (err) {
      safeDestroy(paramsBuffer);
      safeDestroy(histogramBuffer);
      safeDestroy(histogramSnapshotBuffer);
      safeDestroy(stateBuffer);
      throw err;
    }
  }

  #applyPipelines(pipes: ExposurePipelines): void {
    this.#histPipeline = pipes.histPipeline;
    this.#reducePipeline = pipes.reducePipeline;
    this.#usingSubgroupReduce = pipes.usingSubgroupReduce;
    this.#pipelinesReady = true;
  }

  /** Compiles histogram + reduction compute pipelines asynchronously (when `deferPipelines: true`). */
  async initPipelines(): Promise<void> {
    if (this.#destroyed || this.#pipelinesReady) return;
    const pipes = await buildExposurePipelinesAsync(
      this.#device,
      this.#histPipeLayout,
      this.#reducePipeLayout,
      EXPOSURE_HISTOGRAM_WGSL,
      EXPOSURE_REDUCE_WGSL,
      EXPOSURE_REDUCE_SUBGROUP_WGSL,
      deviceSupportsSubgroup32(this.#device),
    );
    if (!this.#destroyed) this.#applyPipelines(pipes);
  }

  /** True when `csReduce` uses the parallel SIMD32+ subgroup histogram reduction pipeline (#4798). */
  get usingSubgroupReduce(): boolean {
    return this.#usingSubgroupReduce;
  }

  /** Requests the next reduction step to snap straight to the metered target exposure. */
  reset(): void {
    this.#needsReset = true;
  }

  /** Uploads uniforms and refreshes cached bind groups prior to `encodeIntoPass()`. */
  prepare(opts: ExposureEncodeOptions): void {
    if (this.#destroyed) return;
    const cfg = opts.config ?? DEFAULT_EXPOSURE_CONFIG;
    const width = Number.isFinite(opts.width) ? Math.max(1, Math.floor(opts.width)) : 1;
    const height = Number.isFinite(opts.height) ? Math.max(1, Math.floor(opts.height)) : 1;
    const stride = Number.isFinite(opts.stride) ? Math.max(1, Math.floor(opts.stride)) : 1;
    const keyValue =
      Number.isFinite(cfg.keyValue) && cfg.keyValue > 0
        ? cfg.keyValue
        : DEFAULT_EXPOSURE_CONFIG.keyValue;
    const {
      minLog: minLog2Lum,
      maxLog: maxLog2Lum,
      minExp: minExposure,
      maxExp: maxExposure,
    } = resolveExposureBounds(
      opts.range?.minLog2Lum ?? -8,
      opts.range?.maxLog2Lum ?? 8,
      opts.range?.minExposure,
      opts.range?.maxExposure,
      keyValue,
    );
    const invRange = 1 / Math.max(maxLog2Lum - minLog2Lum, 1e-6);
    const lowPct = clamp(finiteOr(cfg.lowPercentile, DEFAULT_EXPOSURE_CONFIG.lowPercentile), 0, 1);
    const highPct = clamp(
      Math.max(finiteOr(cfg.highPercentile, DEFAULT_EXPOSURE_CONFIG.highPercentile), lowPct),
      0,
      1,
    );
    const adaptUpTauS = Math.max(0, finiteOr(cfg.adaptUpTauS, DEFAULT_EXPOSURE_CONFIG.adaptUpTauS));
    const adaptDownTauS = Math.max(
      0,
      finiteOr(cfg.adaptDownTauS, DEFAULT_EXPOSURE_CONFIG.adaptDownTauS),
    );
    const dtS = Number.isFinite(opts.dtS) ? Math.max(0, opts.dtS) : 0;
    const defaultExposure = clampPositiveExposure(
      cfg.defaultExposure,
      DEFAULT_EXPOSURE_CONFIG.defaultExposure,
    );
    const starAngularRadiusRad =
      Number.isFinite(opts.starAngularRadiusRad) && opts.starAngularRadiusRad > 0
        ? opts.starAngularRadiusRad
        : 0;
    const starExclusionScale = Number.isFinite(cfg.starExclusionScale)
      ? Math.max(cfg.starExclusionScale, 1)
      : DEFAULT_EXPOSURE_CONFIG.starExclusionScale;
    const cutoffAngle =
      starAngularRadiusRad > 0 ? Math.min(Math.PI, starAngularRadiusRad * starExclusionScale) : 0;
    const starExclusionCos = cutoffAngle > 0 ? Math.cos(cutoffAngle) : 2.0;
    const starRadianceCutoff = Math.min(2 ** (maxLog2Lum + 4), 1e30);

    const p = this.#paramsData;
    p[0] = minLog2Lum;
    p[1] = maxLog2Lum;
    p[2] = invRange;
    p[3] = keyValue;
    p[4] = lowPct;
    p[5] = highPct;
    p[6] = adaptUpTauS;
    p[7] = adaptDownTauS;
    p[8] = dtS;
    p[9] = minExposure;
    p[10] = maxExposure;
    p[11] = defaultExposure;
    p[12] = width;
    p[13] = height;
    p[14] = stride;
    p[15] = this.#needsReset ? 1 : 0;
    p[16] = starExclusionCos;
    p[17] = starRadianceCutoff;
    p[18] = 1 / width;
    p[19] = 1 / height;

    this.#device.queue.writeBuffer(
      this.#paramsBuffer,
      0,
      p.buffer,
      p.byteOffset,
      EXPOSURE_PARAMS_BYTES,
    );

    let cached = this.#histBindGroups.get(opts.sceneView);
    if (!cached || cached.frame !== opts.frameUniforms) {
      cached = {
        frame: opts.frameUniforms,
        group: this.#device.createBindGroup({
          label: 'post.exposure.histogram',
          layout: this.#histLayout,
          entries: [
            { binding: 0, resource: { buffer: opts.frameUniforms } },
            { binding: 1, resource: { buffer: this.#paramsBuffer } },
            { binding: 2, resource: opts.sceneView },
            { binding: 3, resource: { buffer: this.histogramBuffer } },
          ],
        }),
      };
      this.#histBindGroups.set(opts.sceneView, cached);
    }
    this.#histBindGroup = cached.group;
    this.#needsReset = false;

    const sampleW = Math.ceil(width / stride);
    const sampleH = Math.ceil(height / stride);
    this.#wgX = Math.ceil(sampleW / HISTOGRAM_WORKGROUP_X);
    this.#wgY = Math.ceil(sampleH / HISTOGRAM_WORKGROUP_Y);
  }

  /** Dispatches only histogram accumulation (`csHistogram`) inside an open `GPUComputePassEncoder`. */
  encodeHistogramIntoPass(pass: GPUComputePassEncoder): void {
    if (this.#destroyed || !this.#pipelinesReady || !this.#histBindGroup) return;
    pass.setPipeline(this.#histPipeline);
    pass.setBindGroup(0, this.#histBindGroup);
    pass.dispatchWorkgroups(this.#wgX, this.#wgY, 1);
  }

  /** Dispatches only 64-bin percentile reduction & adaptation (`csReduce`) inside an open compute pass. */
  encodeReduceIntoPass(pass: GPUComputePassEncoder): void {
    if (this.#destroyed || !this.#pipelinesReady || !this.#histBindGroup) return;
    pass.setPipeline(this.#reducePipeline);
    pass.setBindGroup(0, this.#reduceBindGroup);
    pass.dispatchWorkgroups(1, 1, 1);
  }

  /** Dispatches histogram accumulation + reduction inside an open `GPUComputePassEncoder`. */
  encodeIntoPass(pass: GPUComputePassEncoder): void {
    this.encodeHistogramIntoPass(pass);
    this.encodeReduceIntoPass(pass);
  }

  /** Encodes histogram build + reduction into one compute pass. Allocates nothing after warm-up. */
  encode(encoder: GPUCommandEncoder, opts: ExposureEncodeOptions): void {
    if (this.#destroyed) return;
    this.prepare(opts);
    const pass = encoder.beginComputePass(this.#histPassDesc);
    try {
      this.encodeIntoPass(pass);
    } finally {
      pass.end();
    }
  }

  destroy(): void {
    if (this.#destroyed) return;
    this.#destroyed = true;
    safeDestroy(this.#paramsBuffer);
    safeDestroy(this.histogramBuffer);
    safeDestroy(this.histogramSnapshotBuffer);
    safeDestroy(this.stateBuffer);
    this.#histBindGroups = new WeakMap();
    this.#histBindGroup = null;
  }
}
