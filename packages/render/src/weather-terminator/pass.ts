// Auto-discovered Ringworld Shadow-Square Terminator Microclimate render pass
// (`?flags=terminator-weather`, docs/tasks/terminator-microclimate.md, #1106).
//
// Runs at `PASS_ORDER.clouds + 15` (`325`, strictly after `micro-life` `320`, before
// `resolve` `800` / `post` `850`). Uses explicit `texture_depth_2d` reversed-Z reads and
// coalesces into depthless `ctx.sharedColorPass` on TBDR GPUs. Fast-path skips (`0` draw
// calls, `0.000 ms` GPU) whenever outside the terminator penumbra or in vacuum.
import {
  absS,
  FRAME_UNIFORMS_WGSL,
  type FrameContext,
  PASS_ORDER,
  type RenderPass,
  type RenderPassFactory,
  type RingSpec,
} from '@arcward/core';
import type { HifiFrameContext } from '../frame/hifi-hooks.ts';
import { SCENE_COLOR_FORMAT } from '../frame/targets.ts';
import { composeWgsl, DEPTH_RECONSTRUCT_WGSL } from '../wgsl/index.ts';
import {
  createTerminatorVisualState,
  evaluateTerminatorVisualInto,
  packTerminatorVisualUniforms,
  seedToUnit,
  TERMINATOR_WEATHER_FLAG,
  TERMINATOR_WEATHER_UNIFORM_BYTES,
  TERMINATOR_WEATHER_UNIFORM_FLOATS,
  type TerminatorWeatherVisualOverride,
} from './config.ts';
import terminatorWeatherBodyWgsl from './weather-terminator.wgsl?raw';

/** Feature flag gating this pass (`?flags=terminator-weather`). */
export const flag = TERMINATOR_WEATHER_FLAG;

/** Runs after `clouds` (310) / `micro-life` (320) and strictly before `resolve` (800). */
export const TERMINATOR_WEATHER_PASS_ORDER = PASS_ORDER.clouds + 15;

/** Full composed WGSL source for the terminator microclimate pass. */
export const TERMINATOR_WEATHER_SHADER_WGSL = composeWgsl(
  FRAME_UNIFORMS_WGSL,
  DEPTH_RECONSTRUCT_WGSL,
  terminatorWeatherBodyWgsl,
);

const DEFAULT_SPEC_KEY = 7;
const SPEC_KEY_COUNT = 8;
const SPEC_CONSTANTS: readonly Record<string, number>[] = Array.from(
  { length: SPEC_KEY_COUNT },
  (_, key) => ({
    TW_HAS_MIST: (key & 1) !== 0 ? 1 : 0,
    TW_HAS_DEW: (key & 2) !== 0 ? 1 : 0,
    TW_HAS_DUSK_WISP: (key & 4) !== 0 ? 1 : 0,
  }),
);
const TW_PRIMITIVE: GPUPrimitiveState = { topology: 'triangle-list', cullMode: 'none' };
const TW_BLEND_TARGETS: GPUColorTargetState[] = [
  {
    format: SCENE_COLOR_FORMAT,
    blend: {
      color: {
        srcFactor: 'one',
        dstFactor: 'one-minus-src-alpha',
        operation: 'add',
      },
      alpha: { srcFactor: 'zero', dstFactor: 'one', operation: 'add' },
    },
  },
];

export class TerminatorWeatherPass implements RenderPass {
  readonly name = 'weather-terminator';
  readonly order = TERMINATOR_WEATHER_PASS_ORDER;

  #device: GPUDevice | null = null;
  #initToken = 0;
  #pipeline: GPURenderPipeline | null = null;
  #module: GPUShaderModule | null = null;
  #pipelineLayout: GPUPipelineLayout | null = null;
  #layout: GPUBindGroupLayout | null = null;
  #paramsBuffer: GPUBuffer | null = null;
  #bindGroup: GPUBindGroup | null = null;
  #boundFrameUniforms: GPUBuffer | null = null;
  #boundDepthView: GPUTextureView | null = null;
  #ring: RingSpec | null = null;
  #seedUnit = 0.375;
  #repairedMask = 0;
  #override: TerminatorWeatherVisualOverride | null = null;
  readonly #specPipes: Array<GPURenderPipeline | null> = new Array<GPURenderPipeline | null>(
    SPEC_KEY_COUNT,
  ).fill(null);
  readonly #specPending = new Uint8Array(SPEC_KEY_COUNT);

  // Pre-allocated scratch buffers (zero per-frame heap allocations).
  readonly #uniforms = new Float32Array(TERMINATOR_WEATHER_UNIFORM_FLOATS);
  readonly #visual = createTerminatorVisualState();
  readonly #colorAttachment: GPURenderPassColorAttachment = {
    view: undefined as unknown as GPUTextureView,
    loadOp: 'load',
    storeOp: 'store',
  };
  readonly #passDesc: GPURenderPassDescriptor;

  /** True when the last frame issued a fullscreen draw (`false` on noon/midnight/vacuum skip). */
  lastDrawn = false;

  /** True when the last frame coalesced into `ctx.sharedColorPass` instead of opening a pass. */
  lastCoalesced = false;

  constructor() {
    this.#passDesc = {
      label: 'weather-terminator',
      colorAttachments: [this.#colorAttachment],
    };
  }

  /** Sets optional test/workbench visual overrides (`null` clears). */
  setDebugOverride(override: TerminatorWeatherVisualOverride | null): void {
    this.#override = override;
  }

  /** Updates the repaired artificial lighting segment bitmask (`0` default). */
  setRepairedMask(mask: number): void {
    this.#repairedMask = Number.isFinite(mask) ? mask >>> 0 : 0;
  }

  async init(device: GPUDevice, ring: RingSpec): Promise<void> {
    this.destroy();
    const token = ++this.#initToken;
    this.#ring = ring;
    this.#seedUnit = seedToUnit(ring.seed);

    let paramsBuffer: GPUBuffer | null = null;
    try {
      const module = device.createShaderModule({
        label: 'weather-terminator',
        code: TERMINATOR_WEATHER_SHADER_WGSL,
      });
      const layout = device.createBindGroupLayout({
        label: 'weather-terminator',
        entries: [
          { binding: 0, visibility: GPUShaderStage.FRAGMENT, buffer: { type: 'uniform' } },
          { binding: 1, visibility: GPUShaderStage.FRAGMENT, buffer: { type: 'uniform' } },
          { binding: 2, visibility: GPUShaderStage.FRAGMENT, texture: { sampleType: 'depth' } },
        ],
      });
      const pipelineLayout = device.createPipelineLayout({ bindGroupLayouts: [layout] });
      const desc: GPURenderPipelineDescriptor = {
        label: 'weather-terminator',
        layout: pipelineLayout,
        vertex: { module, entryPoint: 'vs' },
        fragment: {
          module,
          entryPoint: 'fs',
          constants: SPEC_CONSTANTS[DEFAULT_SPEC_KEY],
          targets: TW_BLEND_TARGETS,
        },
        primitive: TW_PRIMITIVE,
      };
      const pipeline =
        typeof device.createRenderPipelineAsync === 'function'
          ? await device.createRenderPipelineAsync(desc)
          : device.createRenderPipeline(desc);

      if (this.#initToken !== token) return;

      paramsBuffer = device.createBuffer({
        label: 'weather-terminator-uniforms',
        size: TERMINATOR_WEATHER_UNIFORM_BYTES,
        usage: GPUBufferUsage.UNIFORM | GPUBufferUsage.COPY_DST,
      });

      if (this.#initToken !== token) {
        paramsBuffer.destroy();
        return;
      }

      this.#device = device;
      this.#module = module;
      this.#pipelineLayout = pipelineLayout;
      this.#layout = layout;
      this.#paramsBuffer = paramsBuffer;
      this.#pipeline = pipeline;
      this.#specPipes[DEFAULT_SPEC_KEY] = pipeline;
    } catch (err) {
      try {
        paramsBuffer?.destroy();
      } catch {}
      throw err;
    }
  }

  #resolveSpecializedPipeline(device: GPUDevice, specKey: number): GPURenderPipeline | null {
    const cached = this.#specPipes[specKey];
    if (cached) return cached;
    if (
      specKey !== DEFAULT_SPEC_KEY &&
      this.#specPending[specKey] === 0 &&
      typeof device.createRenderPipelineAsync === 'function'
    ) {
      const module = this.#module;
      const pipelineLayout = this.#pipelineLayout;
      if (module && pipelineLayout) {
        const token = this.#initToken;
        this.#specPending[specKey] = 1;
        void device
          .createRenderPipelineAsync({
            label: 'weather-terminator',
            layout: pipelineLayout,
            vertex: { module, entryPoint: 'vs' },
            fragment: {
              module,
              entryPoint: 'fs',
              constants: SPEC_CONSTANTS[specKey],
              targets: TW_BLEND_TARGETS,
            },
            primitive: TW_PRIMITIVE,
          })
          .then(
            (pipe) => {
              if (this.#initToken !== token) return;
              this.#specPipes[specKey] = pipe;
              this.#specPending[specKey] = 0;
            },
            () => {
              // Keep pending marked to prevent infinite retry loops on driver failure.
            },
          );
      }
    }
    return this.#pipeline;
  }

  setRing(ring: RingSpec): void {
    this.#ring = ring;
    this.#seedUnit = seedToUnit(ring.seed);
  }

  encode(ctx: FrameContext): void {
    this.lastDrawn = false;
    this.lastCoalesced = false;
    const device = this.#device;
    const pipeline = this.#pipeline;
    const paramsBuffer = this.#paramsBuffer;
    const ring = this.#ring;
    if (!device || !pipeline || !paramsBuffer || !ring) return;

    const halfW = Number.isFinite(ring.widthM) && ring.widthM > 0 ? 0.5 * ring.widthM : 0;
    const rawU = Number.isFinite(ctx.view.u) ? ctx.view.u : 0;
    const clampedU = Math.min(halfW, Math.max(-halfW, rawU));
    const rawAbsS = absS(ctx.view);
    const camAbsS = Number.isFinite(rawAbsS) ? rawAbsS : 0;
    const camH = Number.isFinite(ctx.view.h) ? ctx.view.h : 0;
    const safeTimeS = Number.isFinite(ctx.timeS) ? ctx.timeS : 0;

    evaluateTerminatorVisualInto(
      ring,
      camAbsS,
      clampedU,
      camH,
      safeTimeS,
      this.#repairedMask,
      this.#visual,
      this.#override,
    );

    const hifiCtx = ctx as HifiFrameContext;
    const rawHazeScale = hifiCtx.artDials?.[0];
    const hazeScale =
      rawHazeScale !== undefined && Number.isFinite(rawHazeScale) ? Math.max(0, rawHazeScale) : 1;
    const hasMist = this.#visual.mistDensity > 1e-4 && hazeScale > 1e-5;
    const hasDew = this.#visual.dewGlint > 0.01;
    if (this.#visual.phase === 'none' || (!hasMist && !hasDew)) {
      return;
    }

    packTerminatorVisualUniforms(this.#uniforms, this.#visual, camH, safeTimeS, this.#seedUnit);
    device.queue.writeBuffer(paramsBuffer, 0, this.#uniforms);

    if (
      !this.#bindGroup ||
      this.#boundFrameUniforms !== ctx.frameUniforms ||
      this.#boundDepthView !== ctx.depthView
    ) {
      const layout = this.#layout;
      if (!layout) return;
      this.#bindGroup = device.createBindGroup({
        label: 'weather-terminator',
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

    const specKey =
      (hasMist ? 1 : 0) |
      (hasDew ? 2 : 0) |
      (hasMist && this.#visual.phaseSign < 0 && this.#visual.gustLevel > 1e-4 ? 4 : 0);
    const activePipeline = this.#resolveSpecializedPipeline(device, specKey) ?? pipeline;

    const shared = hifiCtx.sharedColorPass;
    if (shared && !shared.hasDepth) {
      const tW = hifiCtx.targets?.internalWidth;
      const tH = hifiCtx.targets?.internalHeight;
      const rawW = tW !== undefined && Number.isFinite(tW) && tW >= 1 ? tW : ctx.width;
      const rawH = tH !== undefined && Number.isFinite(tH) && tH >= 1 ? tH : ctx.height;
      const w = Number.isFinite(rawW) && rawW >= 1 ? Math.floor(rawW) : 0;
      const h = Number.isFinite(rawH) && rawH >= 1 ? Math.floor(rawH) : 0;
      if (w > 0 && h > 0) {
        if (typeof shared.encoder.setViewport === 'function') {
          shared.encoder.setViewport(0, 0, w, h, 0, 1);
        }
        if (typeof shared.encoder.setScissorRect === 'function') {
          shared.encoder.setScissorRect(0, 0, w, h);
        }
      }
      shared.encoder.setPipeline(activePipeline);
      shared.encoder.setBindGroup(0, this.#bindGroup);
      shared.encoder.draw(3, 1);
      this.lastDrawn = true;
      this.lastCoalesced = true;
      return;
    }

    let rp: GPURenderPassEncoder | undefined;
    try {
      this.#colorAttachment.view = ctx.colorView;
      rp = ctx.encoder.beginRenderPass(this.#passDesc);
      rp.setPipeline(activePipeline);
      rp.setBindGroup(0, this.#bindGroup);
      rp.draw(3, 1);
    } finally {
      rp?.end();
      this.#colorAttachment.view = undefined as unknown as GPUTextureView;
    }
    this.lastDrawn = true;
  }

  destroy(): void {
    this.#initToken++;
    try {
      this.#paramsBuffer?.destroy();
    } catch {}
    this.#paramsBuffer = null;
    this.#pipeline = null;
    this.#module = null;
    this.#pipelineLayout = null;
    this.#layout = null;
    this.#bindGroup = null;
    this.#boundFrameUniforms = null;
    this.#boundDepthView = null;
    this.#specPipes.fill(null);
    this.#specPending.fill(0);
    this.#colorAttachment.view = undefined as unknown as GPUTextureView;
    this.#device = null;
  }
}

const createTerminatorWeatherPass: RenderPassFactory = () => new TerminatorWeatherPass();
export default createTerminatorWeatherPass;
