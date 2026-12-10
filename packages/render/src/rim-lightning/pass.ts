// World-anchored rimwall calm sheet-lightning & atmospheric storm-glow pass
// (`?flags=rim-lightning`, order 343, Refs #2331).
// Auto-discovered by `packages/render/src/frame/passes.ts` (`src/*/pass.ts`). Coalesces directly
// into `ctx.sharedColorPass`, reads `depthTex` for reversed-Z occlusion, allocates zero objects
// in `encode()`, and emits zero GPU work when dormant, vacuum, wrecked, clear-day, or empty.
import {
  FRAME_UNIFORMS_WGSL,
  type FrameContext,
  type RenderPass,
  type RenderPassFactory,
  type RingSpec,
} from '@arcward/core';
import { applySharedColorViewport, type HifiFrameContext } from '../frame/hifi-hooks.ts';
import { SCENE_COLOR_FORMAT, SCENE_DEPTH_FORMAT } from '../frame/targets.ts';
import { CYLINDER_MATH_WGSL } from '../wgsl/cylinder.ts';
import { composeWgsl } from '../wgsl/index.ts';
import {
  createRimLightningScratch,
  packLightningCellsInto,
  RIM_LIGHTNING_FLAG,
  RIM_LIGHTNING_MAX_HDR,
  RIM_LIGHTNING_PASS_ORDER,
  RIM_LIGHTNING_STORAGE_BYTES,
  RIM_LIGHTNING_STORAGE_FLOATS,
  RIM_LIGHTNING_UNIFORM_BYTES,
  RIM_LIGHTNING_UNIFORM_FLOATS,
  RIM_LIGHTNING_WCAG_MAX_HZ,
  type RimLightningActivityInput,
  type RimLightningCellInput,
  type RimLightningPackSkipReason,
} from './placement.ts';
import shaderBodyWgsl from './shader.wgsl?raw';

const GPU_STAGE_VERTEX = 0x1;
const GPU_STAGE_FRAGMENT = 0x2;
const GPU_USAGE_COPY_DST = 0x08;
const GPU_USAGE_UNIFORM = 0x40;
const GPU_USAGE_STORAGE = 0x80;

const RL_F32_ALIASES = 'alias rlf16 = f32;\nalias rlvec3 = vec3<f32>;\nalias rlvec4 = vec4<f32>;';
const RL_F16_ALIASES =
  'enable f16;\nalias rlf16 = f16;\nalias rlvec3 = vec3<f16>;\nalias rlvec4 = vec4<f16>;';

function safeDestroy(resource: { destroy(): void } | null | undefined): void {
  try {
    resource?.destroy();
  } catch {
    // Ignore device-lost / double-destroy errors during teardown.
  }
}

export const flag = RIM_LIGHTNING_FLAG;
export { RIM_LIGHTNING_PASS_ORDER };

/** Composes WGSL for `RimLightningPass` (`shader-f16` packed varyings or `f32` fallback). */
export function buildRimLightningShaderWgsl(useF16 = false): string {
  return composeWgsl(
    useF16 ? RL_F16_ALIASES : RL_F32_ALIASES,
    FRAME_UNIFORMS_WGSL,
    CYLINDER_MATH_WGSL,
    shaderBodyWgsl,
  );
}

export const RIM_LIGHTNING_SHADER_WGSL = buildRimLightningShaderWgsl(false);
export const RIM_LIGHTNING_SHADER_F16_WGSL = buildRimLightningShaderWgsl(true);
export const RIM_LIGHTNING_HDR_CAP = RIM_LIGHTNING_MAX_HDR;

export interface RimLightningPassOptions {
  /** Initial active state (default `true`). */
  readonly active?: boolean;
  /** Freezes calm atmospheric swell at 0 Hz for WCAG `prefers-reduced-motion` (default `false`). */
  readonly reducedMotion?: boolean;
}

export type RimLightningSkipReason =
  | RimLightningPackSkipReason
  | 'uninitialized'
  | 'inactive'
  | 'zero-viewport';

export class RimLightningPass implements RenderPass {
  readonly name = 'rim-lightning';
  readonly order = RIM_LIGHTNING_PASS_ORDER;

  #initToken = 0;
  #destroyed = false;
  #device: GPUDevice | null = null;
  #depthlessPipeline: GPURenderPipeline | null = null;
  #earlyZPipeline: GPURenderPipeline | null = null;
  #layout: GPUBindGroupLayout | null = null;
  #uniformBuffer: GPUBuffer | null = null;
  #storageBuffer: GPUBuffer | null = null;
  #bindGroup: GPUBindGroup | null = null;
  #boundFrameUniforms: GPUBuffer | null = null;
  #boundDepthView: GPUTextureView | null = null;
  #ring: RingSpec | null = null;

  #active = true;
  #reducedMotion = false;
  #cells: readonly RimLightningCellInput[] = [];
  #activity: RimLightningActivityInput = {
    skyLight: 0.3,
    stormIntensity: 0.75,
    eclipseBoost: 0,
    pulseHz: RIM_LIGHTNING_WCAG_MAX_HZ,
  };

  readonly #packScratch = createRimLightningScratch();
  readonly #uniforms = new Float32Array(RIM_LIGHTNING_UNIFORM_FLOATS);
  readonly #storage = new Float32Array(RIM_LIGHTNING_STORAGE_FLOATS);
  readonly #colorAttachment: GPURenderPassColorAttachment = {
    view: undefined as unknown as GPUTextureView,
    loadOp: 'load',
    storeOp: 'store',
  };
  readonly #depthAttachment: GPURenderPassDepthStencilAttachment = {
    view: undefined as unknown as GPUTextureView,
    depthReadOnly: true,
  };
  readonly #passDesc: GPURenderPassDescriptor;

  lastInstanceCount = 0;
  lastCoalesced = false;
  lastActive = false;
  lastUsedF16 = false;
  lastSkipReason: RimLightningSkipReason = 'uninitialized';

  constructor(options: RimLightningPassOptions = {}) {
    if (options.active !== undefined) this.#active = Boolean(options.active);
    if (options.reducedMotion !== undefined) this.#reducedMotion = Boolean(options.reducedMotion);
    this.#passDesc = {
      label: 'rim-lightning',
      colorAttachments: [this.#colorAttachment],
      depthStencilAttachment: this.#depthAttachment,
    };
  }

  get usingF16(): boolean {
    return this.lastUsedF16;
  }

  get active(): boolean {
    return this.#active;
  }

  get reducedMotion(): boolean {
    return this.#reducedMotion;
  }

  setActive(active: boolean): void {
    this.#active = Boolean(active);
  }

  setReducedMotion(reduced: boolean): void {
    this.#reducedMotion = Boolean(reduced);
  }

  setCells(cells: readonly RimLightningCellInput[]): void {
    this.#cells = Array.isArray(cells) ? cells : [];
  }

  setActivity(activity: Readonly<RimLightningActivityInput> | null | undefined): void {
    if (!activity || typeof activity !== 'object') return;
    this.#activity = {
      skyLight: Number.isFinite(activity.skyLight) ? activity.skyLight : this.#activity.skyLight,
      stormIntensity: Number.isFinite(activity.stormIntensity)
        ? activity.stormIntensity
        : this.#activity.stormIntensity,
      eclipseBoost: Number.isFinite(activity.eclipseBoost)
        ? activity.eclipseBoost
        : this.#activity.eclipseBoost,
      pulseHz:
        activity.pulseHz !== undefined && Number.isFinite(activity.pulseHz)
          ? Math.min(Math.max(activity.pulseHz, 0), RIM_LIGHTNING_WCAG_MAX_HZ)
          : this.#activity.pulseHz,
    };
  }

  async init(device: GPUDevice, ring: RingSpec): Promise<void> {
    this.destroy();
    this.#destroyed = false;
    const token = ++this.#initToken;
    this.#ring = ring;

    const useF16 = device.features?.has('shader-f16') === true;
    const module = device.createShaderModule({
      label: 'rim-lightning',
      code: useF16 ? RIM_LIGHTNING_SHADER_F16_WGSL : RIM_LIGHTNING_SHADER_WGSL,
    });
    const layout = device.createBindGroupLayout({
      label: 'rim-lightning',
      entries: [
        { binding: 0, visibility: GPU_STAGE_VERTEX, buffer: { type: 'uniform' } },
        {
          binding: 1,
          visibility: GPU_STAGE_VERTEX | GPU_STAGE_FRAGMENT,
          buffer: { type: 'uniform' },
        },
        { binding: 2, visibility: GPU_STAGE_VERTEX, buffer: { type: 'read-only-storage' } },
        {
          binding: 3,
          visibility: GPU_STAGE_VERTEX | GPU_STAGE_FRAGMENT,
          texture: { sampleType: 'depth' },
        },
      ],
    });
    const pipelineLayout = device.createPipelineLayout({ bindGroupLayouts: [layout] });
    const makePipeline = (earlyZ: boolean): Promise<GPURenderPipeline> => {
      const desc: GPURenderPipelineDescriptor = {
        label: earlyZ ? 'rim-lightning (early-z)' : 'rim-lightning (depthless)',
        layout: pipelineLayout,
        vertex: { module, entryPoint: 'vs' },
        fragment: {
          module,
          entryPoint: 'fs',
          constants: { RL_USE_HW_EARLY_Z: earlyZ ? 1 : 0 },
          targets: [
            {
              format: SCENE_COLOR_FORMAT,
              blend: {
                color: { srcFactor: 'one', dstFactor: 'one', operation: 'add' },
                alpha: { srcFactor: 'zero', dstFactor: 'one', operation: 'add' },
              },
            },
          ],
        },
        primitive: { topology: 'triangle-strip', cullMode: 'none' },
        ...(earlyZ
          ? {
              depthStencil: {
                format: SCENE_DEPTH_FORMAT,
                depthWriteEnabled: false,
                depthCompare: 'greater-equal',
              },
            }
          : {}),
      };
      return typeof device.createRenderPipelineAsync === 'function'
        ? device.createRenderPipelineAsync(desc)
        : Promise.resolve(device.createRenderPipeline(desc));
    };

    const [depthlessPipeline, earlyZPipeline] = await Promise.all([
      makePipeline(false),
      makePipeline(true),
    ]);
    if (this.#destroyed || this.#initToken !== token) return;

    let uniformBuffer: GPUBuffer | null = null;
    let storageBuffer: GPUBuffer | null = null;
    try {
      uniformBuffer = device.createBuffer({
        label: 'rim-lightning-uniforms',
        size: RIM_LIGHTNING_UNIFORM_BYTES,
        usage: GPU_USAGE_UNIFORM | GPU_USAGE_COPY_DST,
      });
      storageBuffer = device.createBuffer({
        label: 'rim-lightning-storage',
        size: RIM_LIGHTNING_STORAGE_BYTES,
        usage: GPU_USAGE_STORAGE | GPU_USAGE_COPY_DST,
      });
      if (this.#destroyed || this.#initToken !== token) {
        safeDestroy(uniformBuffer);
        safeDestroy(storageBuffer);
        return;
      }
    } catch (err) {
      safeDestroy(uniformBuffer);
      safeDestroy(storageBuffer);
      this.destroy();
      throw err;
    }

    this.#device = device;
    this.#layout = layout;
    this.#uniformBuffer = uniformBuffer;
    this.#storageBuffer = storageBuffer;
    this.#depthlessPipeline = depthlessPipeline;
    this.#earlyZPipeline = earlyZPipeline;
    this.lastUsedF16 = useF16;
  }

  setRing(ring: RingSpec): void {
    this.#ring = ring;
  }

  encode(ctx: FrameContext): void {
    this.lastInstanceCount = 0;
    this.lastCoalesced = false;
    this.lastActive = false;

    const device = this.#device;
    const depthlessPipeline = this.#depthlessPipeline;
    const earlyZPipeline = this.#earlyZPipeline;
    const uniformBuffer = this.#uniformBuffer;
    const storageBuffer = this.#storageBuffer;
    const ring = this.#ring;
    if (
      this.#destroyed ||
      !device ||
      !depthlessPipeline ||
      !earlyZPipeline ||
      !uniformBuffer ||
      !storageBuffer ||
      !ring ||
      !ctx?.view ||
      !ctx.frameUniforms ||
      !ctx.depthView
    ) {
      this.lastSkipReason = 'uninitialized';
      return;
    }

    if (!this.#active) {
      this.lastSkipReason = 'inactive';
      return;
    }

    const shared = (ctx as HifiFrameContext).sharedColorPass;
    const sharedPipe = !shared?.encoder
      ? null
      : !shared.hasDepth
        ? depthlessPipeline
        : shared.hasReadOnlyDepth
          ? earlyZPipeline
          : null;
    const isCoalesced = Boolean(shared && sharedPipe);
    if (
      !isCoalesced &&
      (!ctx.colorView || !ctx.encoder || typeof ctx.encoder.beginRenderPass !== 'function')
    ) {
      this.lastSkipReason = 'uninitialized';
      return;
    }

    const targets = (ctx as HifiFrameContext).targets;
    const targetW = targets?.internalWidth;
    const targetH = targets?.internalHeight;
    const rawW =
      targetW !== undefined && Number.isFinite(targetW) && targetW >= 1 ? targetW : ctx.width;
    const rawH =
      targetH !== undefined && Number.isFinite(targetH) && targetH >= 1 ? targetH : ctx.height;
    const w = Number.isFinite(rawW) && rawW >= 1 ? Math.floor(rawW) : 0;
    const h = Number.isFinite(rawH) && rawH >= 1 ? Math.floor(rawH) : 0;
    if (w <= 0 || h <= 0) {
      this.lastSkipReason = 'zero-viewport';
      return;
    }

    const packed = packLightningCellsInto(
      this.#uniforms,
      this.#storage,
      this.#cells,
      ring,
      ctx.view,
      this.#activity,
      ctx.timeS,
      this.#reducedMotion,
      this.#packScratch.result,
    );
    if (packed.instances <= 0) {
      this.lastSkipReason = packed.reason;
      return;
    }

    device.queue.writeBuffer(uniformBuffer, 0, this.#uniforms);
    device.queue.writeBuffer(storageBuffer, 0, this.#storage);

    if (
      !this.#bindGroup ||
      this.#boundFrameUniforms !== ctx.frameUniforms ||
      this.#boundDepthView !== ctx.depthView
    ) {
      const layout = this.#layout;
      if (!layout) return;
      this.#bindGroup = device.createBindGroup({
        label: 'rim-lightning',
        layout,
        entries: [
          { binding: 0, resource: { buffer: ctx.frameUniforms } },
          { binding: 1, resource: { buffer: uniformBuffer } },
          { binding: 2, resource: { buffer: storageBuffer } },
          { binding: 3, resource: ctx.depthView },
        ],
      });
      this.#boundFrameUniforms = ctx.frameUniforms;
      this.#boundDepthView = ctx.depthView;
    }

    if (shared && sharedPipe) {
      applySharedColorViewport(
        shared.encoder,
        targets?.internalWidth,
        targets?.internalHeight,
        ctx.width,
        ctx.height,
      );
      shared.encoder.setPipeline(sharedPipe);
      shared.encoder.setBindGroup(0, this.#bindGroup);
      shared.encoder.draw(4, packed.instances);
      this.lastInstanceCount = packed.instances;
      this.lastCoalesced = true;
      this.lastActive = true;
      this.lastSkipReason = 'ok';
      return;
    }

    let rp: GPURenderPassEncoder | null = null;
    try {
      this.#colorAttachment.view = ctx.colorView;
      this.#depthAttachment.view = ctx.depthView;
      rp = ctx.encoder.beginRenderPass(this.#passDesc);
      applySharedColorViewport(
        rp,
        targets?.internalWidth,
        targets?.internalHeight,
        ctx.width,
        ctx.height,
      );
      rp.setPipeline(earlyZPipeline);
      rp.setBindGroup(0, this.#bindGroup);
      rp.draw(4, packed.instances);
    } finally {
      try {
        rp?.end();
      } finally {
        this.#colorAttachment.view = undefined as unknown as GPUTextureView;
        this.#depthAttachment.view = undefined as unknown as GPUTextureView;
      }
    }
    this.lastInstanceCount = packed.instances;
    this.lastActive = true;
    this.lastSkipReason = 'ok';
  }

  destroy(): void {
    const uniformBuffer = this.#uniformBuffer;
    const storageBuffer = this.#storageBuffer;
    this.#destroyed = true;
    this.#initToken++;
    this.#uniformBuffer = null;
    this.#storageBuffer = null;
    this.#depthlessPipeline = null;
    this.#earlyZPipeline = null;
    this.#layout = null;
    this.#bindGroup = null;
    this.#boundFrameUniforms = null;
    this.#boundDepthView = null;
    this.#colorAttachment.view = undefined as unknown as GPUTextureView;
    this.#depthAttachment.view = undefined as unknown as GPUTextureView;
    this.#device = null;
    this.lastInstanceCount = 0;
    this.lastCoalesced = false;
    this.lastActive = false;
    this.lastUsedF16 = false;
    this.lastSkipReason = 'uninitialized';
    safeDestroy(uniformBuffer);
    safeDestroy(storageBuffer);
  }
}

/** Named factory for `RimLightningPass` supporting optional WCAG reduced-motion config. */
export function createRimLightningPass(options?: RimLightningPassOptions): RimLightningPass {
  return new RimLightningPass(options);
}

const factory: RenderPassFactory = () => createRimLightningPass();
export default factory;
