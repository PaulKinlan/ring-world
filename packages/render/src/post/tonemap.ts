// Filmic ACES tone map, star-class white balance, named grade presets, lift/gamma/gain, vignette
// and grain (docs/tasks/render-post.md). Defaults match demos/proof-of-look/src/wgsl-passes.js
// (`POST`, lines 991–1018).
import type { OutputRange } from '@arcward/core';
import { applySharedColorViewport } from '../frame/hifi-hooks.ts';
import { safeDestroyResource as safeDestroy } from './rcas.ts';
import {
  acesFitted,
  applyGradePreset,
  computeStarWhiteBalance,
  demoPostReference,
  evaluateTonemapCpu,
  type PackTonemapInputs,
  packTonemapParams,
} from './tonemap-cpu.ts';
import {
  buildTonemapWgsl,
  DEFAULT_POST_DIALS,
  DEMO_BLOOM_MIX,
  DEMO_GRAIN_STRENGTH,
  DEMO_HIGHLIGHT_TINT,
  DEMO_PRE_EXPOSURE_SCALE,
  DEMO_SATURATION,
  DEMO_SHADOW_TINT,
  DEMO_VIGNETTE,
  GRADE_PRESETS,
  type GradePreset,
  type GradePresetId,
  POST_TONEMAP_F16_WGSL,
  POST_TONEMAP_WGSL,
  type PostArtDials,
  REFERENCE_STAR_RGB,
  TONEMAP_PARAMS_BYTES,
  TONEMAP_PARAMS_FLOATS,
} from './tonemap-presets.ts';

export {
  acesFitted,
  applyGradePreset,
  buildTonemapWgsl,
  computeStarWhiteBalance,
  DEFAULT_POST_DIALS,
  DEMO_BLOOM_MIX,
  DEMO_GRAIN_STRENGTH,
  DEMO_HIGHLIGHT_TINT,
  DEMO_PRE_EXPOSURE_SCALE,
  DEMO_SATURATION,
  DEMO_SHADOW_TINT,
  DEMO_VIGNETTE,
  demoPostReference,
  evaluateTonemapCpu,
  GRADE_PRESETS,
  type GradePreset,
  type GradePresetId,
  type PackTonemapInputs,
  POST_TONEMAP_F16_WGSL,
  POST_TONEMAP_WGSL,
  type PostArtDials,
  packTonemapParams,
  REFERENCE_STAR_RGB,
  TONEMAP_PARAMS_BYTES,
  TONEMAP_PARAMS_FLOATS,
};

const GPU_STAGE_VERTEX = typeof GPUShaderStage !== 'undefined' ? GPUShaderStage.VERTEX : 0x1;
const GPU_STAGE_FRAGMENT = typeof GPUShaderStage !== 'undefined' ? GPUShaderStage.FRAGMENT : 0x2;
const GPU_BUF_COPY_DST = typeof GPUBufferUsage !== 'undefined' ? GPUBufferUsage.COPY_DST : 0x0008;
const GPU_BUF_UNIFORM = typeof GPUBufferUsage !== 'undefined' ? GPUBufferUsage.UNIFORM : 0x0040;

export interface TonemapEncodeOptions {
  readonly frameUniforms: GPUBuffer;
  readonly sceneView: GPUTextureView;
  readonly bloomView: GPUTextureView;
  readonly exposureStateBuffer: GPUBuffer;
  readonly outputView: GPUTextureView;
  readonly outputFormat: GPUTextureFormat;
  /**
   * What the output shows (42-hdr-sky). `extended` selects the pipeline with the highlight
   * gain and the extended canvas encoding; anything else is the standard pipeline, which
   * is unchanged. Left out: `standard`.
   */
  readonly outputRange?: OutputRange;
  /** For tests: run the gain (TM_HDR) on a standard output, to prove H = 1 changes no byte. */
  readonly forceHdrGain?: boolean;
  readonly params: Float32Array;
  /** Optional output target pixel width for explicit viewport/scissor enforcement. */
  readonly outputWidth?: number;
  /** Optional output target pixel height for explicit viewport/scissor enforcement. */
  readonly outputHeight?: number;
}

const SPEC_SLOT_COUNT = 128;

interface TonemapFormatCache {
  readonly base: GPURenderPipeline;
  readonly spec: Array<GPURenderPipeline | null>;
  readonly pending: Uint8Array;
}

/** GPU render stage applying bloom mix, exposure, ACES tone map, grade, vignette and grain. */
export class PostToneMapStage {
  readonly #device: GPUDevice;
  #module: GPUShaderModule;
  readonly #layout: GPUBindGroupLayout;
  readonly #pipelineLayout: GPUPipelineLayout;
  readonly #sampler: GPUSampler;
  readonly #paramsBuffer: GPUBuffer;
  /** Keyed by output format plus the HDR variant, so a range switch builds only its own pipeline. */
  readonly #pipelines = new Map<string, TonemapFormatCache>();
  readonly #attachment: GPURenderPassColorAttachment;
  readonly #passDesc: GPURenderPassDescriptor;
  #bindGroups = new WeakMap<
    GPUTextureView,
    { frame: GPUBuffer; bloom: GPUTextureView; exposure: GPUBuffer; group: GPUBindGroup }
  >();
  #generation = 0;
  #destroyed = false;
  #usingF16 = false;
  readonly #lastUploadedParams = new Float32Array(TONEMAP_PARAMS_FLOATS);
  #paramsUploaded = false;
  #lastUploadedBytes = 0;
  readonly #pendingSpecialized = new Set<Promise<void>>();

  constructor(device: GPUDevice) {
    this.#device = device;
    let paramsBuffer: GPUBuffer | null = null;
    try {
      this.#sampler = device.createSampler({
        label: 'post.tonemap.linear',
        magFilter: 'linear',
        minFilter: 'linear',
        addressModeU: 'clamp-to-edge',
        addressModeV: 'clamp-to-edge',
      });
      paramsBuffer = device.createBuffer({
        label: 'post.tonemap.params',
        size: TONEMAP_PARAMS_BYTES,
        usage: GPU_BUF_UNIFORM | GPU_BUF_COPY_DST,
      });
      this.#paramsBuffer = paramsBuffer;
      const vf = GPU_STAGE_VERTEX | GPU_STAGE_FRAGMENT;
      this.#layout = device.createBindGroupLayout({
        label: 'post.tonemap',
        entries: [
          { binding: 0, visibility: vf, buffer: { type: 'uniform' } },
          { binding: 1, visibility: vf, buffer: { type: 'uniform' } },
          { binding: 2, visibility: vf, texture: { sampleType: 'float' } },
          { binding: 3, visibility: vf, texture: { sampleType: 'float' } },
          { binding: 4, visibility: GPU_STAGE_FRAGMENT, sampler: { type: 'filtering' } },
          { binding: 5, visibility: vf, buffer: { type: 'read-only-storage' } },
        ],
      });
      this.#pipelineLayout = device.createPipelineLayout({
        label: 'post.tonemap',
        bindGroupLayouts: [this.#layout],
      });
      const hasF16 =
        typeof device.features?.has === 'function' && device.features.has('shader-f16');
      this.#usingF16 = hasF16;
      try {
        this.#module = this.#createModule(hasF16);
      } catch (err) {
        if (!hasF16) throw err;
        this.#usingF16 = false;
        this.#module = this.#createModule(false);
      }
      this.#attachment = {
        view: undefined as unknown as GPUTextureView,
        loadOp: 'clear',
        clearValue: { r: 0, g: 0, b: 0, a: 1 },
        storeOp: 'store',
      };
      this.#passDesc = { label: 'post.tonemap', colorAttachments: [this.#attachment] };
    } catch (err) {
      safeDestroy(paramsBuffer);
      throw err;
    }
  }

  /** True when the tone-map stage compiled with hardware `shader-f16` (false after `destroy()`). */
  get usingF16(): boolean {
    return this.#usingF16;
  }

  /** Uniform bytes uploaded to the GPU on the most recent `encode()` call (`0` when deduplicated). */
  get lastUploadedBytes(): number {
    return this.#lastUploadedBytes;
  }

  /** Number of in-flight async specialized tone-map render pipeline compilations. */
  get pendingSpecializedPipelineCount(): number {
    return this.#pendingSpecialized.size;
  }

  /** Resolves once all currently in-flight specialized tone-map pipeline compilations settle. */
  async waitForPendingPipelines(): Promise<void> {
    while (this.#pendingSpecialized.size > 0) {
      await Promise.allSettled(Array.from(this.#pendingSpecialized));
    }
  }

  #createModule(useF16: boolean): GPUShaderModule {
    return this.#device.createShaderModule({
      label: 'post.tonemap',
      code: useF16 ? POST_TONEMAP_F16_WGSL : POST_TONEMAP_WGSL,
    });
  }

  #fallbackToF32(): boolean {
    if (!this.#usingF16 || this.#destroyed) return false;
    this.#usingF16 = false;
    this.#generation++;
    this.#pipelines.clear();
    this.#module = this.#createModule(false);
    return true;
  }

  #pipelineDesc(
    label: string,
    format: GPUTextureFormat,
    constants: Record<string, number>,
  ): GPURenderPipelineDescriptor {
    return {
      label,
      layout: this.#pipelineLayout,
      vertex: { module: this.#module, entryPoint: 'vsFull' },
      fragment: { module: this.#module, entryPoint: 'fsTonemap', targets: [{ format }], constants },
      primitive: { topology: 'triangle-list' },
    };
  }

  #pipelineFor(
    format: GPUTextureFormat,
    params: Float32Array,
    extended = false,
    forceHdrGain = false,
  ): GPURenderPipeline {
    const gammaEncode = !format.endsWith('-srgb');
    const hdr = extended || forceHdrGain;
    const key = extended ? `${format}|extended` : forceHdrGain ? `${format}|gain` : format;
    let cache = this.#pipelines.get(key);
    if (!cache) {
      const baseConsts = {
        GAMMA_ENCODE: gammaEncode ? 1 : 0,
        TM_HDR: hdr ? 1 : 0,
        TM_EXTENDED: extended ? 1 : 0,
      };
      let base: GPURenderPipeline;
      try {
        base = this.#device.createRenderPipeline(
          this.#pipelineDesc(`post.tonemap.${key}`, format, baseConsts),
        );
      } catch (err) {
        if (!this.#fallbackToF32()) throw err;
        base = this.#device.createRenderPipeline(
          this.#pipelineDesc(`post.tonemap.${key}`, format, baseConsts),
        );
      }
      cache = {
        base,
        spec: new Array<GPURenderPipeline | null>(SPEC_SLOT_COUNT).fill(null),
        pending: new Uint8Array(SPEC_SLOT_COUNT),
      };
      this.#pipelines.set(key, cache);
    }

    const hasBloom = (params[0] ?? 0) > 0;
    const hasGrain = (params[19] ?? 0) > 0;
    const g0 = Math.max(params[20] ?? 1, 0.05);
    const g1 = Math.max(params[21] ?? 1, 0.05);
    const g2 = Math.max(params[22] ?? 1, 0.05);
    const hasGamma = Math.abs(g0 - 1) > 1e-4 || Math.abs(g1 - 1) > 1e-4 || Math.abs(g2 - 1) > 1e-4;
    const hasLiftGain =
      Math.abs(Math.max(params[24] ?? 1, 0) - 1) > 1e-5 ||
      Math.abs(Math.max(params[25] ?? 1, 0) - 1) > 1e-5 ||
      Math.abs(Math.max(params[26] ?? 1, 0) - 1) > 1e-5 ||
      Math.abs(params[16] ?? 0) > 1e-5 ||
      Math.abs(params[17] ?? 0) > 1e-5 ||
      Math.abs(params[18] ?? 0) > 1e-5;
    const hasVignette = (params[7] ?? 0) > 0;
    const checkArtDial = (params[27] ?? 0) > 0.5;
    // The format cache key already determines gammaEncode; use bit 0 for sharpening.
    const hasRcas = (params[30] ?? 0) > 0;
    const slot =
      (hasRcas ? 1 : 0) |
      (hasBloom ? 2 : 0) |
      (hasGrain ? 4 : 0) |
      (hasGamma ? 8 : 0) |
      (hasLiftGain ? 16 : 0) |
      (hasVignette ? 32 : 0) |
      (checkArtDial ? 64 : 0);

    const specialized = cache.spec[slot];
    if (specialized) return specialized;

    const createAsync = this.#device.createRenderPipelineAsync;
    if (typeof createAsync === 'function' && cache.pending[slot] === 0) {
      cache.pending[slot] = 1;
      const gen = this.#generation;
      const formatCache = cache;
      const p = createAsync
        .call(
          this.#device,
          this.#pipelineDesc(`post.tonemap.${key}.spec-${slot}`, format, {
            GAMMA_ENCODE: gammaEncode ? 1 : 0,
            TM_USE_SPEC: 1,
            TM_HAS_BLOOM: hasBloom ? 1 : 0,
            TM_HAS_GRAIN: hasGrain ? 1 : 0,
            TM_HAS_GAMMA: hasGamma ? 1 : 0,
            TM_HAS_LIFT_GAIN: hasLiftGain ? 1 : 0,
            TM_HAS_VIGNETTE: hasVignette ? 1 : 0,
            TM_CHECK_ART_DIAL: checkArtDial ? 1 : 0,
            TM_HAS_RCAS: hasRcas ? 1 : 0,
            TM_HDR: hdr ? 1 : 0,
            TM_EXTENDED: extended ? 1 : 0,
          }),
        )
        .then(
          (pipe) => {
            formatCache.pending[slot] = 0;
            if (
              !this.#destroyed &&
              gen === this.#generation &&
              this.#pipelines.get(key) === formatCache
            ) {
              formatCache.spec[slot] = pipe;
            }
          },
          () => {
            formatCache.pending[slot] = 0;
            if (!this.#destroyed && gen === this.#generation) {
              this.#fallbackToF32();
            }
          },
        )
        .finally(() => {
          this.#pendingSpecialized.delete(p);
        });
      this.#pendingSpecialized.add(p);
    }
    return cache.base;
  }

  encode(encoder: GPUCommandEncoder, opts: TonemapEncodeOptions): void {
    if (this.#destroyed) return;
    let paramsDirty = !this.#paramsUploaded;
    if (!paramsDirty) {
      for (let i = 0; i < TONEMAP_PARAMS_FLOATS; i++) {
        if (opts.params[i] !== this.#lastUploadedParams[i]) {
          paramsDirty = true;
          break;
        }
      }
    }
    if (paramsDirty) {
      this.#device.queue.writeBuffer(
        this.#paramsBuffer,
        0,
        opts.params.buffer,
        opts.params.byteOffset,
        TONEMAP_PARAMS_BYTES,
      );
      this.#lastUploadedParams.set(opts.params.subarray(0, TONEMAP_PARAMS_FLOATS));
      this.#paramsUploaded = true;
      this.#lastUploadedBytes = TONEMAP_PARAMS_BYTES;
    } else {
      this.#lastUploadedBytes = 0;
    }
    let cached = this.#bindGroups.get(opts.sceneView);
    if (
      !cached ||
      cached.frame !== opts.frameUniforms ||
      cached.bloom !== opts.bloomView ||
      cached.exposure !== opts.exposureStateBuffer
    ) {
      cached = {
        frame: opts.frameUniforms,
        bloom: opts.bloomView,
        exposure: opts.exposureStateBuffer,
        group: this.#device.createBindGroup({
          label: 'post.tonemap',
          layout: this.#layout,
          entries: [
            { binding: 0, resource: { buffer: opts.frameUniforms } },
            { binding: 1, resource: { buffer: this.#paramsBuffer } },
            { binding: 2, resource: opts.sceneView },
            { binding: 3, resource: opts.bloomView },
            { binding: 4, resource: this.#sampler },
            { binding: 5, resource: { buffer: opts.exposureStateBuffer } },
          ],
        }),
      };
      this.#bindGroups.set(opts.sceneView, cached);
    }

    const pipe = this.#pipelineFor(
      opts.outputFormat,
      opts.params,
      opts.outputRange === 'extended',
      opts.forceHdrGain === true,
    );
    let pass: GPURenderPassEncoder | null = null;
    try {
      this.#attachment.view = opts.outputView;
      pass = encoder.beginRenderPass(this.#passDesc);
      if (opts.outputWidth !== undefined && opts.outputHeight !== undefined) {
        applySharedColorViewport(
          pass,
          opts.outputWidth,
          opts.outputHeight,
          opts.outputWidth,
          opts.outputHeight,
        );
      }
      pass.setPipeline(pipe);
      pass.setBindGroup(0, cached.group);
      pass.draw(3);
    } finally {
      try {
        pass?.end();
      } finally {
        this.#attachment.view = undefined as unknown as GPUTextureView;
      }
    }
  }

  destroy(): void {
    if (this.#destroyed) return;
    this.#destroyed = true;
    this.#generation++;
    safeDestroy(this.#paramsBuffer);
    this.#pipelines.clear();
    this.#pendingSpecialized.clear();
    this.#usingF16 = false;
    this.#paramsUploaded = false;
    this.#lastUploadedBytes = 0;
    this.#bindGroups = new WeakMap();
    this.#attachment.view = undefined as unknown as GPUTextureView;
  }
}
