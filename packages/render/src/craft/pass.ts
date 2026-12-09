// First-person craft framing, boost plumes, Mach shimmer, and skim trails render pass
// (`PASS_ORDER.clouds + 20 = 330`, gated behind `?flags=craft`, docs/tasks/render-craft.md, #331).
// Coalesces directly into `ctx.sharedColorPass` when open without a depth attachment and emits
// 0 draws / 0 GPU work when unmounted (`tier === 'none'`) or unboosted in `'suit'`.
import {
  CRAFT_FLAG,
  type CraftTelemetry,
  type CraftTier,
  FRAME_UNIFORMS_WGSL,
  type FrameContext,
  isCraftTier,
  type RenderPass,
  type RenderPassFactory,
  type RingSpec,
} from '@arcward/core';
import type { HifiFrameContext } from '../frame/hifi-hooks.ts';
import { SCENE_COLOR_FORMAT } from '../frame/targets.ts';
import { composeWgsl } from '../wgsl/index.ts';
import craftBodyWgsl from './craft.wgsl?raw';
import {
  CRAFT_PASS_ORDER,
  CRAFT_UNIFORM_BYTES,
  CRAFT_UNIFORM_FLOATS,
  type CraftVisualStepResult,
  computeCraftVisualUniformsInto,
  createCraftVisualState,
  MAX_TRAIL_INSTANCES,
  resetCraftVisualState,
  TRAIL_INSTANCE_BYTES,
  TRAIL_INSTANCE_FLOATS,
} from './particles.ts';

/** Feature flag gating this pass behind `?flags=craft`. */
export const flag = CRAFT_FLAG;

export { CRAFT_PASS_ORDER };

export const CRAFT_SHADER_WGSL = composeWgsl(FRAME_UNIFORMS_WGSL, craftBodyWgsl);

export interface CraftPassStats {
  readonly active: boolean;
  readonly tier: CraftTier;
  readonly drawnFrameVerts: number;
  readonly drawnTrails: number;
  readonly coalesced: boolean;
  readonly boostRamp: number;
  readonly machGlow: number;
  readonly skimIntensity: number;
  readonly groundWashIntensity: number;
  readonly slipstreamIntensity: number;
  readonly orbitalWakeIntensity: number;
}

export interface MutableCraftTelemetry {
  tier: CraftTier;
  mounted: boolean;
  speedMps: number;
  velS: number;
  velU: number;
  velH: number;
  altAglM: number;
  energy: number;
  boostActive: boolean;
  overWater: boolean;
  grounded: boolean;
  airDensity: number;
  effectiveG: number;
  rollRad: number;
  reducedMotion: boolean;
}

export function defaultCraftTelemetry(): MutableCraftTelemetry {
  return {
    tier: 'none',
    mounted: false,
    speedMps: 0,
    velS: 0,
    velU: 0,
    velH: 0,
    altAglM: 0,
    energy: 1,
    boostActive: false,
    overWater: false,
    grounded: true,
    airDensity: 1,
    effectiveG: 1,
    rollRad: 0,
    reducedMotion: false,
  };
}

export function copyCraftTelemetry(dst: MutableCraftTelemetry, src: CraftTelemetry): void {
  dst.tier = isCraftTier(src.tier) ? src.tier : 'none';
  dst.mounted = Boolean(src.mounted);
  dst.speedMps = src.speedMps;
  dst.velS = src.velS;
  dst.velU = src.velU;
  dst.velH = src.velH;
  dst.altAglM = src.altAglM;
  dst.energy = src.energy;
  dst.boostActive = Boolean(src.boostActive);
  dst.overWater = Boolean(src.overWater);
  dst.grounded = Boolean(src.grounded);
  dst.airDensity = src.airDensity;
  dst.effectiveG = src.effectiveG;
  dst.rollRad = src.rollRad;
  dst.reducedMotion = Boolean(src.reducedMotion);
}

export class CraftPass implements RenderPass {
  readonly name = 'craft';
  readonly order = CRAFT_PASS_ORDER;

  #device: GPUDevice | null = null;
  #ring: RingSpec | null = null;
  #layout: GPUBindGroupLayout | null = null;
  #framePipeline: GPURenderPipeline | null = null;
  #trailPipeline: GPURenderPipeline | null = null;
  #paramsBuffer: GPUBuffer | null = null;
  #trailBuffer: GPUBuffer | null = null;
  #bindGroup: GPUBindGroup | null = null;
  #boundFrameUniforms: GPUBuffer | null = null;
  #initGen = 0;

  readonly #telemetry: MutableCraftTelemetry = defaultCraftTelemetry();
  readonly #state = createCraftVisualState();
  readonly #uniforms = new Float32Array(CRAFT_UNIFORM_FLOATS);
  readonly #instances = new Float32Array(MAX_TRAIL_INSTANCES * TRAIL_INSTANCE_FLOATS);
  readonly #stepResult: CraftVisualStepResult = {
    shouldDraw: false,
    trailCount: 0,
    frameVertCount: 0,
  };
  readonly #colorAttachment: GPURenderPassColorAttachment = {
    view: undefined as unknown as GPUTextureView,
    loadOp: 'load',
    storeOp: 'store',
  };
  readonly #passDesc: GPURenderPassDescriptor = {
    label: 'craft',
    colorAttachments: [this.#colorAttachment],
  };

  #lastTimeS = Number.NaN;
  #lastDrawnFrameVerts = 0;
  #lastDrawnTrails = 0;
  #lastCoalesced = false;

  get stats(): CraftPassStats {
    return {
      active: this.#lastDrawnFrameVerts > 0 || this.#lastDrawnTrails > 0,
      tier: this.#state.tier,
      drawnFrameVerts: this.#lastDrawnFrameVerts,
      drawnTrails: this.#lastDrawnTrails,
      coalesced: this.#lastCoalesced,
      boostRamp: this.#state.boostRamp,
      machGlow: this.#state.machGlow,
      skimIntensity: this.#state.skimIntensity,
      groundWashIntensity: this.#state.groundWashIntensity,
      slipstreamIntensity: this.#state.slipstreamIntensity,
      orbitalWakeIntensity: this.#state.orbitalWakeIntensity,
    };
  }

  /** Updates the latest craft telemetry snapshot in place with zero heap allocation. */
  setCraftState(next: CraftTelemetry): void {
    copyCraftTelemetry(this.#telemetry, next);
  }

  /** Resets smoothed visual state (useful on ring switches or deterministic bench scenes). */
  resetVisualState(): void {
    resetCraftVisualState(this.#state);
    this.#lastTimeS = Number.NaN;
    this.#lastDrawnFrameVerts = 0;
    this.#lastDrawnTrails = 0;
    this.#lastCoalesced = false;
  }

  setRing(ring: RingSpec): void {
    if (this.#ring !== ring) {
      this.#ring = ring;
      this.resetVisualState();
    }
  }

  async init(device: GPUDevice, ring: RingSpec): Promise<void> {
    this.destroy();
    const gen = ++this.#initGen;
    this.#ring = ring;

    const layout = device.createBindGroupLayout({
      label: 'craft',
      entries: [
        {
          binding: 0,
          visibility: GPUShaderStage.VERTEX | GPUShaderStage.FRAGMENT,
          buffer: { type: 'uniform' },
        },
        {
          binding: 1,
          visibility: GPUShaderStage.VERTEX | GPUShaderStage.FRAGMENT,
          buffer: { type: 'uniform' },
        },
        {
          binding: 2,
          visibility: GPUShaderStage.VERTEX,
          buffer: { type: 'read-only-storage' },
        },
      ],
    });
    const pipelineLayout = device.createPipelineLayout({ bindGroupLayouts: [layout] });
    const shader = device.createShaderModule({ label: 'craft', code: CRAFT_SHADER_WGSL });

    const blend: GPUBlendState = {
      color: { srcFactor: 'src-alpha', dstFactor: 'one-minus-src-alpha', operation: 'add' },
      alpha: { srcFactor: 'one', dstFactor: 'one-minus-src-alpha', operation: 'add' },
    };

    const frameDesc: GPURenderPipelineDescriptor = {
      label: 'craft.frame',
      layout: pipelineLayout,
      vertex: { module: shader, entryPoint: 'vsFrame' },
      fragment: {
        module: shader,
        entryPoint: 'fsFrame',
        targets: [{ format: SCENE_COLOR_FORMAT, blend }],
      },
      primitive: { topology: 'triangle-list', cullMode: 'none' },
    };
    const trailDesc: GPURenderPipelineDescriptor = {
      label: 'craft.trails',
      layout: pipelineLayout,
      vertex: { module: shader, entryPoint: 'vsTrail' },
      fragment: {
        module: shader,
        entryPoint: 'fsTrail',
        targets: [{ format: SCENE_COLOR_FORMAT, blend }],
      },
      primitive: { topology: 'triangle-list', cullMode: 'none' },
    };

    const [framePipeline, trailPipeline] =
      typeof device.createRenderPipelineAsync === 'function'
        ? await Promise.all([
            device.createRenderPipelineAsync(frameDesc),
            device.createRenderPipelineAsync(trailDesc),
          ])
        : [device.createRenderPipeline(frameDesc), device.createRenderPipeline(trailDesc)];

    if (gen !== this.#initGen) return;

    this.#device = device;
    this.#layout = layout;
    this.#framePipeline = framePipeline;
    this.#trailPipeline = trailPipeline;

    try {
      this.#paramsBuffer = device.createBuffer({
        label: 'craft.params',
        size: CRAFT_UNIFORM_BYTES,
        usage: GPUBufferUsage.UNIFORM | GPUBufferUsage.COPY_DST,
      });
      this.#trailBuffer = device.createBuffer({
        label: 'craft.trails',
        size: MAX_TRAIL_INSTANCES * TRAIL_INSTANCE_BYTES,
        usage: GPUBufferUsage.STORAGE | GPUBufferUsage.COPY_DST,
      });
    } catch (err) {
      this.destroy();
      throw err;
    }
  }

  encode(ctx: FrameContext): void {
    const device = this.#device;
    const framePipeline = this.#framePipeline;
    const trailPipeline = this.#trailPipeline;
    const paramsBuffer = this.#paramsBuffer;
    const trailBuffer = this.#trailBuffer;
    if (!device || !framePipeline || !trailPipeline || !paramsBuffer || !trailBuffer) {
      this.#lastDrawnFrameVerts = 0;
      this.#lastDrawnTrails = 0;
      this.#lastCoalesced = false;
      return;
    }

    const timeS = Number.isFinite(ctx.timeS) ? ctx.timeS : 0;
    const rawDt = Number.isFinite(this.#lastTimeS) ? timeS - this.#lastTimeS : 1 / 60;
    const dtS = rawDt >= 0 && rawDt <= 0.25 ? rawDt : 1 / 60;
    this.#lastTimeS = timeS;

    const aspect =
      Number.isFinite(ctx.width) && Number.isFinite(ctx.height) && ctx.height > 0
        ? ctx.width / ctx.height
        : 16 / 9;

    const res = computeCraftVisualUniformsInto(
      this.#state,
      this.#telemetry,
      dtS,
      aspect,
      ctx.quality,
      this.#uniforms,
      this.#instances,
      this.#stepResult,
    );

    if (!res.shouldDraw) {
      this.#lastDrawnFrameVerts = 0;
      this.#lastDrawnTrails = 0;
      this.#lastCoalesced = false;
      return;
    }

    device.queue.writeBuffer(paramsBuffer, 0, this.#uniforms);
    if (res.trailCount > 0) {
      device.queue.writeBuffer(
        trailBuffer,
        0,
        this.#instances.buffer,
        this.#instances.byteOffset,
        res.trailCount * TRAIL_INSTANCE_BYTES,
      );
    }

    if (!this.#bindGroup || this.#boundFrameUniforms !== ctx.frameUniforms) {
      const layout = this.#layout;
      if (!layout) return;
      this.#bindGroup = device.createBindGroup({
        label: 'craft',
        layout,
        entries: [
          { binding: 0, resource: { buffer: ctx.frameUniforms } },
          { binding: 1, resource: { buffer: paramsBuffer } },
          { binding: 2, resource: { buffer: trailBuffer } },
        ],
      });
      this.#boundFrameUniforms = ctx.frameUniforms;
    }

    const shared = (ctx as HifiFrameContext).sharedColorPass;
    if (shared && !shared.hasDepth) {
      const targets = (ctx as HifiFrameContext).targets;
      const rawW =
        targets && Number.isFinite(targets.internalWidth) && targets.internalWidth >= 1
          ? targets.internalWidth
          : ctx.width;
      const rawH =
        targets && Number.isFinite(targets.internalHeight) && targets.internalHeight >= 1
          ? targets.internalHeight
          : ctx.height;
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
      this.#recordDraws(shared.encoder, framePipeline, trailPipeline, res);
      this.#lastDrawnFrameVerts = res.frameVertCount;
      this.#lastDrawnTrails = res.trailCount;
      this.#lastCoalesced = true;
      return;
    }

    let rp: GPURenderPassEncoder | null = null;
    try {
      this.#colorAttachment.view = ctx.colorView;
      rp = ctx.encoder.beginRenderPass(this.#passDesc);
      this.#recordDraws(rp, framePipeline, trailPipeline, res);
    } finally {
      rp?.end();
      this.#colorAttachment.view = undefined as unknown as GPUTextureView;
    }
    this.#lastDrawnFrameVerts = res.frameVertCount;
    this.#lastDrawnTrails = res.trailCount;
    this.#lastCoalesced = false;
  }

  #recordDraws(
    pass: GPURenderPassEncoder,
    framePipeline: GPURenderPipeline,
    trailPipeline: GPURenderPipeline,
    res: CraftVisualStepResult,
  ): void {
    if (!this.#bindGroup) return;
    if (res.trailCount > 0) {
      pass.setPipeline(trailPipeline);
      pass.setBindGroup(0, this.#bindGroup);
      pass.draw(6, res.trailCount);
    }
    if (res.frameVertCount > 0) {
      pass.setPipeline(framePipeline);
      pass.setBindGroup(0, this.#bindGroup);
      pass.draw(res.frameVertCount);
    }
  }

  destroy(): void {
    this.#initGen++;
    this.#paramsBuffer?.destroy();
    this.#trailBuffer?.destroy();
    this.#paramsBuffer = null;
    this.#trailBuffer = null;
    this.#framePipeline = null;
    this.#trailPipeline = null;
    this.#layout = null;
    this.#bindGroup = null;
    this.#boundFrameUniforms = null;
    this.#colorAttachment.view = undefined as unknown as GPUTextureView;
    this.#device = null;
    this.#lastDrawnFrameVerts = 0;
    this.#lastDrawnTrails = 0;
    this.#lastCoalesced = false;
  }
}

export const createCraftPass: RenderPassFactory = () => new CraftPass();
export default createCraftPass;
