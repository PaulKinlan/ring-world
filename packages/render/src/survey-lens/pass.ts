// Auto-discovered M5-C screen-space Survey Lens visor pass (`?flags=gear`, order 785, #1616).
// Zero per-frame allocations in `encode()`, zero GPU work when inactive, depth-reconstruction
// safe under dynamic resolution (`textureDimensions(depthTex, 0)`), and prefers-reduced-motion safe.

import {
  FRAME_UNIFORMS_WGSL,
  type FrameContext,
  type RenderPass,
  type RenderPassFactory,
  type RingSpec,
} from '@arcward/core';
import {
  applySharedColorViewport,
  createSharedColorPipelines,
  type HifiFrameContext,
  resolveSharedColorPipeline,
  type SharedColorPipelinePair,
} from '../frame/hifi-hooks.ts';
import { SCENE_COLOR_FORMAT } from '../frame/targets.ts';
import { composeWgsl, DEPTH_RECONSTRUCT_WGSL } from '../wgsl/index.ts';
import lensBodyWgsl from './lens.wgsl?raw';
import {
  packSurveyLensUniformsInto,
  SURVEY_LENS_FLAG,
  SURVEY_LENS_PASS_ORDER,
  SURVEY_LENS_UNIFORM_BYTES,
  SURVEY_LENS_UNIFORM_FLOATS,
  type SurveyLensPassStats,
  type SurveyLensState,
} from './types.ts';

/** Feature flag gating `SurveyLensPass` (`?flags=gear`). */
export const flag = SURVEY_LENS_FLAG;

/** Full composed WGSL source for `SurveyLensPass`. */
export const SURVEY_LENS_SHADER_WGSL = composeWgsl(
  FRAME_UNIFORMS_WGSL,
  DEPTH_RECONSTRUCT_WGSL,
  lensBodyWgsl,
);

const ALPHA_BLEND: GPUBlendState = {
  color: { srcFactor: 'src-alpha', dstFactor: 'one-minus-src-alpha', operation: 'add' },
  alpha: { srcFactor: 'one', dstFactor: 'one-minus-src-alpha', operation: 'add' },
};
const COLOR_TARGETS: GPUColorTargetState[] = [{ format: SCENE_COLOR_FORMAT, blend: ALPHA_BLEND }];
const MAX_SPEC_MARKER_COUNT = 4;
const SPEC_SLOT_COUNT = (MAX_SPEC_MARKER_COUNT + 1) * 4;

export class SurveyLensPass implements RenderPass {
  readonly name = 'survey-lens';
  readonly order = SURVEY_LENS_PASS_ORDER;

  readonly stats: SurveyLensPassStats = {
    lastDrawn: false,
    lastCoalesced: false,
    lastMode: 'standard',
    lastRangeM: 0,
    lastMarkerCount: 0,
  };

  #initToken = 0;
  #destroyed = false;
  #device: GPUDevice | null = null;
  #module: GPUShaderModule | null = null;
  #pipelineLayout: GPUPipelineLayout | null = null;
  #pipeline: GPURenderPipeline | null = null;
  #readOnlyDepthPipeline: GPURenderPipeline | null = null;
  readonly #specPipes: Array<SharedColorPipelinePair | null> =
    new Array<SharedColorPipelinePair | null>(SPEC_SLOT_COUNT).fill(null);
  readonly #specPending: boolean[] = new Array<boolean>(SPEC_SLOT_COUNT).fill(false);
  #layout: GPUBindGroupLayout | null = null;
  #paramsBuffer: GPUBuffer | null = null;
  #bindGroup: GPUBindGroup | null = null;
  #boundFrameUniforms: GPUBuffer | null = null;
  #boundDepthView: GPUTextureView | null = null;
  #ring: RingSpec | null = null;

  #lensState: SurveyLensState | null = null;
  #reducedMotion = false;
  readonly #uniforms = new Float32Array(SURVEY_LENS_UNIFORM_FLOATS);
  readonly #colorAttachment: GPURenderPassColorAttachment = {
    view: undefined as unknown as GPUTextureView,
    loadOp: 'load',
    storeOp: 'store',
  };
  readonly #passDesc: GPURenderPassDescriptor = {
    label: 'survey-lens',
    colorAttachments: [this.#colorAttachment],
  };

  /** Updates active lens configuration (`null` or `{ active: false }` disables rendering at 0 cost). */
  setLensState(state: SurveyLensState | null): void {
    this.#lensState = state;
  }

  /** Freezes animated scan sweeps and pulses cleanly when `prefers-reduced-motion` is enabled. */
  setReducedMotion(reduced: boolean): void {
    this.#reducedMotion = reduced;
  }

  #releaseResources(): void {
    this.#colorAttachment.view = undefined as unknown as GPUTextureView;
    try {
      this.#paramsBuffer?.destroy();
    } catch {}
    this.#paramsBuffer = null;
    this.#module = null;
    this.#pipelineLayout = null;
    this.#pipeline = null;
    this.#readOnlyDepthPipeline = null;
    this.#specPipes.fill(null);
    this.#specPending.fill(false);
    this.#layout = null;
    this.#bindGroup = null;
    this.#boundFrameUniforms = null;
    this.#boundDepthView = null;
    this.#device = null;
  }

  async init(device: GPUDevice, ring: RingSpec): Promise<void> {
    const token = ++this.#initToken;
    this.#destroyed = false;
    this.#ring = ring;
    this.#releaseResources();

    let paramsBuffer: GPUBuffer | null = null;
    try {
      const mod = device.createShaderModule({
        label: 'survey-lens',
        code: SURVEY_LENS_SHADER_WGSL,
      });
      const layout = device.createBindGroupLayout({
        label: 'survey-lens',
        entries: [
          { binding: 0, visibility: GPUShaderStage.FRAGMENT, buffer: { type: 'uniform' } },
          { binding: 1, visibility: GPUShaderStage.FRAGMENT, buffer: { type: 'uniform' } },
          { binding: 2, visibility: GPUShaderStage.FRAGMENT, texture: { sampleType: 'depth' } },
        ],
      });
      const pipelineLayout = device.createPipelineLayout({
        label: 'survey-lens',
        bindGroupLayouts: [layout],
      });
      const pipes = await createSharedColorPipelines(
        device,
        {
          label: 'survey-lens',
          layout: pipelineLayout,
          vertex: { module: mod, entryPoint: 'vs' },
          fragment: {
            module: mod,
            entryPoint: 'fs',
            targets: COLOR_TARGETS,
          },
          primitive: { topology: 'triangle-list' },
        },
        () => this.#destroyed || token !== this.#initToken,
      );
      if (!pipes) return;

      paramsBuffer = device.createBuffer({
        label: 'survey-lens-uniforms',
        size: SURVEY_LENS_UNIFORM_BYTES,
        usage: GPUBufferUsage.UNIFORM | GPUBufferUsage.COPY_DST,
      });

      if (this.#destroyed || token !== this.#initToken) {
        paramsBuffer.destroy();
        return;
      }

      this.#device = device;
      this.#module = mod;
      this.#pipelineLayout = pipelineLayout;
      this.#layout = layout;
      this.#pipeline = pipes.depthless;
      this.#readOnlyDepthPipeline = pipes.readOnlyDepth;
      this.#paramsBuffer = paramsBuffer;
    } catch (err) {
      try {
        paramsBuffer?.destroy();
      } catch {}
      this.#releaseResources();
      throw err;
    }
  }

  setRing(ring: RingSpec): void {
    this.#ring = ring;
  }

  #resolveSpecPipelines(
    markerCount: number,
    frozenPulse: boolean,
    hasVignette: boolean,
  ): SharedColorPipelinePair | null {
    const clampedMarkers =
      markerCount <= 0
        ? 0
        : markerCount >= MAX_SPEC_MARKER_COUNT
          ? MAX_SPEC_MARKER_COUNT
          : markerCount | 0;
    const slot = (clampedMarkers * 2 + (frozenPulse ? 1 : 0)) * 2 + (hasVignette ? 1 : 0);
    const cached = this.#specPipes[slot];
    if (cached) return cached;

    const device = this.#device;
    const mod = this.#module;
    const layout = this.#pipelineLayout;
    if (this.#destroyed || !device || !mod || !layout || this.#specPending[slot]) {
      return null;
    }

    this.#specPending[slot] = true;
    const token = this.#initToken;
    const constants = {
      SL_USE_SPEC: 1,
      SL_MARKER_COUNT: clampedMarkers,
      SL_REDUCED_MOTION: frozenPulse ? 1 : 0,
      SL_HAS_VIGNETTE: hasVignette ? 1 : 0,
    };
    void createSharedColorPipelines(
      device,
      {
        label: `survey-lens-spec-${slot}`,
        layout,
        vertex: { module: mod, entryPoint: 'vs' },
        fragment: {
          module: mod,
          entryPoint: 'fs',
          targets: COLOR_TARGETS,
          constants,
        },
        primitive: { topology: 'triangle-list' },
      },
      () => this.#destroyed || token !== this.#initToken,
    ).then(
      (pair) => {
        if (this.#destroyed || token !== this.#initToken) return;
        this.#specPending[slot] = false;
        if (pair) {
          this.#specPipes[slot] = pair;
        }
      },
      () => {
        if (token === this.#initToken) {
          this.#specPending[slot] = false;
        }
      },
    );
    return null;
  }

  encode(ctx: FrameContext): void {
    this.stats.lastDrawn = false;
    this.stats.lastCoalesced = false;

    const device = this.#device;
    const pipeline = this.#pipeline;
    const layout = this.#layout;
    const paramsBuffer = this.#paramsBuffer;
    const ring = this.#ring;
    if (this.#destroyed || !device || !pipeline || !layout || !paramsBuffer || !ring) {
      return;
    }

    const packed = packSurveyLensUniformsInto(
      this.#lensState,
      ring,
      ctx.view,
      this.#reducedMotion,
      this.#uniforms,
    );
    this.stats.lastMode = packed.mode;
    this.stats.lastRangeM = packed.rangeM;
    this.stats.lastMarkerCount = packed.markerCount;
    if (!packed.active) return;

    device.queue.writeBuffer(
      paramsBuffer,
      0,
      this.#uniforms.buffer,
      this.#uniforms.byteOffset,
      SURVEY_LENS_UNIFORM_BYTES,
    );

    if (
      !this.#bindGroup ||
      this.#boundFrameUniforms !== ctx.frameUniforms ||
      this.#boundDepthView !== ctx.depthView
    ) {
      this.#bindGroup = device.createBindGroup({
        label: 'survey-lens',
        layout,
        entries: [
          { binding: 0, resource: { buffer: ctx.frameUniforms } },
          { binding: 1, resource: { buffer: paramsBuffer } },
          { binding: 2, resource: ctx.depthView },
        ],
      });
      this.#boundFrameUniforms = ctx.frameUniforms;
      this.#boundDepthView = ctx.depthView;
    }

    const specPipes = this.#resolveSpecPipelines(
      packed.markerCount,
      this.#uniforms[8] === 0,
      this.#uniforms[11] !== 0,
    );
    const activeDepthless = specPipes ? specPipes.depthless : pipeline;
    const activeReadOnly = specPipes ? specPipes.readOnlyDepth : this.#readOnlyDepthPipeline;

    const hifi = ctx as HifiFrameContext;
    const shared = hifi.sharedColorPass;
    const sharedPipe = resolveSharedColorPipeline(shared, activeDepthless, activeReadOnly);
    if (shared && sharedPipe) {
      applySharedColorViewport(
        shared.encoder,
        hifi.targets?.internalWidth,
        hifi.targets?.internalHeight,
        ctx.width,
        ctx.height,
      );
      shared.encoder.setPipeline(sharedPipe);
      shared.encoder.setBindGroup(0, this.#bindGroup);
      shared.encoder.draw(3);
      this.stats.lastDrawn = true;
      this.stats.lastCoalesced = true;
      return;
    }

    this.#colorAttachment.view = ctx.colorView;
    let rp: GPURenderPassEncoder | null = null;
    try {
      rp = ctx.encoder.beginRenderPass(this.#passDesc);
      rp.setPipeline(activeDepthless);
      rp.setBindGroup(0, this.#bindGroup);
      rp.draw(3);
      this.stats.lastDrawn = true;
    } finally {
      rp?.end();
      this.#colorAttachment.view = undefined as unknown as GPUTextureView;
    }
  }

  destroy(): void {
    this.#destroyed = true;
    this.#initToken++;
    this.#releaseResources();
  }
}

const createSurveyLensPass: RenderPassFactory = () => new SurveyLensPass();
export default createSurveyLensPass;
