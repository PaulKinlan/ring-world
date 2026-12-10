// Distant Thunderhead Intra-Cloud Sheet Glow & Soft Anvil Illumination render pass
// (`?flags=cloud-lightning`, order 426 = PASS_ORDER.clouds + 116).
// Auto-discovered by `packages/render/src/frame/passes.ts`.
// Coalesces cleanly into depth-attached `ctx.sharedColorPass` with HiFi-TAA-safe
// `applySharedColorViewport`, WCAG-calm additive blending (`one`, `one`), `depthWriteEnabled: false`,
// reversed-Z `depthCompare: 'greater-equal'`, automatic `shader-f16` + `f32` fallback,
// zero per-frame allocations, `0`-scan warm-frame cache, O'Neill cylinder ceiling clamping
// (`<= 0.55 * R`) & Option B glass window-strip exclusion (`bands >= 2`, even & odd), and strict
// `0`-draw skips on vacuum, wrecked, inactive, zero-viewport, or clear-arid midday frames.
import {
  FRAME_UNIFORMS_WGSL,
  type FrameContext,
  type RenderPass,
  type RenderPassFactory,
  type RingSpec,
} from '@arcward/core';
import { applySharedColorViewport, type HifiFrameContext } from '../frame/hifi-hooks.ts';
import { SCENE_COLOR_FORMAT, SCENE_DEPTH_FORMAT } from '../frame/targets.ts';
import { CYLINDER_MATH_WGSL, composeWgsl } from '../wgsl/index.ts';
import cloudLightningBodyWgsl from './cloud-lightning.wgsl?raw';
import {
  CLOUD_LIGHTNING_FLAG,
  CLOUD_LIGHTNING_INSTANCE_BYTES,
  CLOUD_LIGHTNING_PASS_ORDER,
  CLOUD_LIGHTNING_STORAGE_BYTES,
  CLOUD_LIGHTNING_UNIFORM_BYTES,
  type CloudLightningDebugOverride,
  type CloudLightningPackResult,
  type CloudLightningSkipReason,
  createCloudLightningScratch,
  packCloudLightningInto,
} from './placement.ts';

// Standard WebGPU bitflags so Node unit tests run without DOM/WebGPU globals.
const GPU_STAGE_VERTEX = 0x1;
const GPU_STAGE_FRAGMENT = 0x2;
const GPU_USAGE_COPY_DST = 0x08;
const GPU_USAGE_UNIFORM = 0x40;
const GPU_USAGE_STORAGE = 0x80;

const CL_F32_ALIASES = 'alias clf16 = f32;\nalias clvec4 = vec4<f32>;';
const CL_F16_ALIASES = 'enable f16;\nalias clf16 = f16;\nalias clvec4 = vec4<f16>;';

function safeDestroy(resource: { destroy(): void } | null | undefined): void {
  try {
    resource?.destroy();
  } catch {
    // Ignore device-lost / double-destroy errors during teardown.
  }
}

/** Composes WGSL for `CloudLightningPass`, enabling `shader-f16` packed varyings when supported. */
export function buildCloudLightningShaderWgsl(useF16 = false): string {
  return composeWgsl(
    useF16 ? CL_F16_ALIASES : CL_F32_ALIASES,
    FRAME_UNIFORMS_WGSL,
    CYLINDER_MATH_WGSL,
    cloudLightningBodyWgsl,
  );
}

/** Auto-discovery flag for `packages/render/src/frame/passes.ts`. */
export const flag = CLOUD_LIGHTNING_FLAG;
export { CLOUD_LIGHTNING_PASS_ORDER };
export const CLOUD_LIGHTNING_SHADER_WGSL = buildCloudLightningShaderWgsl(false);

export interface CloudLightningPassOptions {
  readonly active?: boolean;
  readonly reducedMotion?: boolean;
}

export class CloudLightningPass implements RenderPass {
  readonly name = 'cloud-lightning';
  readonly order = CLOUD_LIGHTNING_PASS_ORDER;

  #initToken = 0;
  #device: GPUDevice | null = null;
  #pipeline: GPURenderPipeline | null = null;
  #layout: GPUBindGroupLayout | null = null;
  #uniformBuffer: GPUBuffer | null = null;
  #storageBuffer: GPUBuffer | null = null;
  #bindGroup: GPUBindGroup | null = null;
  #boundFrameUniforms: GPUBuffer | null = null;
  #ring: RingSpec | null = null;

  #active: boolean;
  #reducedMotion: boolean;
  #usedF16 = false;
  #override: CloudLightningDebugOverride | null = null;

  readonly #scratch = createCloudLightningScratch();
  readonly #packResult: CloudLightningPackResult = {
    skip: true,
    reason: 'uninitialized',
    cellCount: 0,
    cacheHit: false,
    cellsScanned: 0,
    stormActivity: 0,
    visibilityGain: 0,
    ceilingAltM: 0,
  };
  readonly #color: GPURenderPassColorAttachment = {
    view: undefined as unknown as GPUTextureView,
    loadOp: 'load',
    storeOp: 'store',
  };
  readonly #depth: GPURenderPassDepthStencilAttachment = {
    view: undefined as unknown as GPUTextureView,
    depthReadOnly: true,
  };
  readonly #passDesc: GPURenderPassDescriptor;

  lastDrawCalls = 0;
  lastCellCount = 0;
  lastCoalesced = false;
  lastCacheHit = false;
  lastCellsScanned = 0;
  lastStormActivity = 0;
  lastVisibilityGain = 0;
  lastCeilingAltM = 0;
  lastSkipReason: CloudLightningSkipReason = 'uninitialized';

  constructor(opts: CloudLightningPassOptions = {}) {
    this.#active = opts.active ?? true;
    this.#reducedMotion = Boolean(opts.reducedMotion);
    this.#passDesc = {
      label: 'cloud-lightning',
      colorAttachments: [this.#color],
      depthStencilAttachment: this.#depth,
    };
  }

  get active(): boolean {
    return this.#active;
  }

  get reducedMotion(): boolean {
    return this.#reducedMotion;
  }

  get usedF16(): boolean {
    return this.#usedF16;
  }

  setActive(active: boolean): void {
    this.#active = Boolean(active);
  }

  setReducedMotion(reduced: boolean): void {
    this.#reducedMotion = Boolean(reduced);
  }

  setDebugOverride(override: CloudLightningDebugOverride | null): void {
    this.#override = override;
  }

  setRing(ring: RingSpec): void {
    this.#ring = ring;
    this.#scratch.hasCache = false;
  }

  async init(device: GPUDevice, ring: RingSpec): Promise<void> {
    this.destroy();
    const token = ++this.#initToken;
    this.#ring = ring;
    this.#scratch.hasCache = false;

    const useF16 = Boolean(device.features?.has?.('shader-f16'));
    const module = device.createShaderModule({
      label: useF16 ? 'cloud-lightning-f16' : 'cloud-lightning-f32',
      code: buildCloudLightningShaderWgsl(useF16),
    });

    const layout = device.createBindGroupLayout({
      label: 'cloud-lightning',
      entries: [
        {
          binding: 0,
          visibility: GPU_STAGE_VERTEX,
          buffer: { type: 'uniform' },
        },
        {
          binding: 1,
          visibility: GPU_STAGE_VERTEX | GPU_STAGE_FRAGMENT,
          buffer: { type: 'uniform' },
        },
        {
          binding: 2,
          visibility: GPU_STAGE_VERTEX,
          buffer: { type: 'read-only-storage' },
        },
      ],
    });

    const pipelineDesc: GPURenderPipelineDescriptor = {
      label: 'cloud-lightning',
      layout: device.createPipelineLayout({ bindGroupLayouts: [layout] }),
      vertex: { module, entryPoint: 'vs' },
      fragment: {
        module,
        entryPoint: 'fs',
        targets: [
          {
            format: SCENE_COLOR_FORMAT,
            blend: {
              color: {
                srcFactor: 'one',
                dstFactor: 'one',
                operation: 'add',
              },
              alpha: {
                srcFactor: 'one',
                dstFactor: 'one',
                operation: 'add',
              },
            },
          },
        ],
      },
      depthStencil: {
        format: SCENE_DEPTH_FORMAT,
        depthWriteEnabled: false,
        depthCompare: 'greater-equal',
      },
      primitive: { topology: 'triangle-list', cullMode: 'none' },
    };
    const pipeline =
      typeof device.createRenderPipelineAsync === 'function'
        ? await device.createRenderPipelineAsync(pipelineDesc)
        : device.createRenderPipeline(pipelineDesc);

    if (this.#initToken !== token) return;

    let uniformBuffer: GPUBuffer | null = null;
    let storageBuffer: GPUBuffer | null = null;
    try {
      uniformBuffer = device.createBuffer({
        label: 'cloud-lightning-uniforms',
        size: CLOUD_LIGHTNING_UNIFORM_BYTES,
        usage: GPU_USAGE_UNIFORM | GPU_USAGE_COPY_DST,
      });
      storageBuffer = device.createBuffer({
        label: 'cloud-lightning-cells',
        size: CLOUD_LIGHTNING_STORAGE_BYTES,
        usage: GPU_USAGE_STORAGE | GPU_USAGE_COPY_DST,
      });
    } catch (err) {
      safeDestroy(uniformBuffer);
      safeDestroy(storageBuffer);
      throw err;
    }

    if (this.#initToken !== token) {
      safeDestroy(uniformBuffer);
      safeDestroy(storageBuffer);
      return;
    }

    this.#device = device;
    this.#layout = layout;
    this.#pipeline = pipeline;
    this.#uniformBuffer = uniformBuffer;
    this.#storageBuffer = storageBuffer;
    this.#bindGroup = null;
    this.#boundFrameUniforms = null;
    this.#usedF16 = useF16;
    this.lastSkipReason = 'ok';
  }

  #ensureBindGroup(frameUniforms: GPUBuffer): GPUBindGroup | null {
    if (!this.#device || !this.#layout || !this.#uniformBuffer || !this.#storageBuffer) {
      return null;
    }
    if (this.#bindGroup && this.#boundFrameUniforms === frameUniforms) {
      return this.#bindGroup;
    }
    this.#bindGroup = this.#device.createBindGroup({
      label: 'cloud-lightning',
      layout: this.#layout,
      entries: [
        { binding: 0, resource: { buffer: frameUniforms } },
        { binding: 1, resource: { buffer: this.#uniformBuffer } },
        { binding: 2, resource: { buffer: this.#storageBuffer } },
      ],
    });
    this.#boundFrameUniforms = frameUniforms;
    return this.#bindGroup;
  }

  encode(ctx: FrameContext): void {
    this.lastDrawCalls = 0;
    this.lastCellCount = 0;
    this.lastCoalesced = false;
    this.lastCacheHit = false;
    this.lastCellsScanned = 0;
    this.lastStormActivity = 0;
    this.lastVisibilityGain = 0;
    this.lastCeilingAltM = 0;

    const hifi = ctx as HifiFrameContext;
    const shared = hifi.sharedColorPass;
    const useShared = Boolean(shared?.encoder && (shared.hasDepth || shared.hasReadOnlyDepth));
    const colorView = ctx.colorView;
    const depthView = ctx.depthView;
    if (
      !this.#device ||
      !this.#pipeline ||
      !this.#uniformBuffer ||
      !this.#storageBuffer ||
      !this.#ring ||
      !ctx?.view ||
      !ctx.frameUniforms ||
      !ctx.encoder ||
      (!useShared &&
        (!colorView || !depthView || typeof ctx.encoder.beginRenderPass !== 'function'))
    ) {
      this.lastSkipReason = 'uninitialized';
      return;
    }

    const targets = hifi.targets;
    const targetW = targets?.internalWidth;
    const targetH = targets?.internalHeight;
    const rawW =
      targetW !== undefined && Number.isFinite(targetW) && targetW >= 1 ? targetW : ctx.width;
    const rawH =
      targetH !== undefined && Number.isFinite(targetH) && targetH >= 1 ? targetH : ctx.height;
    const drawW = Number.isFinite(rawW) && rawW >= 1 ? Math.floor(rawW) : 0;
    const drawH = Number.isFinite(rawH) && rawH >= 1 ? Math.floor(rawH) : 0;

    const pack = packCloudLightningInto(
      this.#scratch,
      this.#ring,
      ctx.view,
      ctx.timeS,
      drawW,
      drawH,
      this.#active,
      this.#reducedMotion,
      ctx.quality,
      this.#override,
      this.#packResult,
    );

    this.lastCacheHit = pack.cacheHit;
    this.lastCellsScanned = pack.cellsScanned;
    this.lastStormActivity = pack.stormActivity;
    this.lastVisibilityGain = pack.visibilityGain;
    this.lastCeilingAltM = pack.ceilingAltM;
    this.lastSkipReason = pack.reason;

    if (pack.skip || pack.cellCount <= 0) {
      return;
    }

    const bindGroup = this.#ensureBindGroup(ctx.frameUniforms);
    if (!bindGroup) {
      this.lastSkipReason = 'uninitialized';
      return;
    }

    // Upload uniform block and active thunderhead instances (strictly zero heap allocations).
    this.#device.queue.writeBuffer(
      this.#uniformBuffer,
      0,
      this.#scratch.uniforms.buffer,
      this.#scratch.uniforms.byteOffset,
      CLOUD_LIGHTNING_UNIFORM_BYTES,
    );
    this.#device.queue.writeBuffer(
      this.#storageBuffer,
      0,
      this.#scratch.instances.buffer,
      this.#scratch.instances.byteOffset,
      pack.cellCount * CLOUD_LIGHTNING_INSTANCE_BYTES,
    );

    if (shared && useShared) {
      applySharedColorViewport(
        shared.encoder,
        targets?.internalWidth,
        targets?.internalHeight,
        ctx.width,
        ctx.height,
      );
      shared.encoder.setPipeline(this.#pipeline);
      shared.encoder.setBindGroup(0, bindGroup);
      shared.encoder.draw(6, pack.cellCount, 0, 0);
      this.lastCoalesced = true;
    } else if (colorView && depthView) {
      let pass: GPURenderPassEncoder | null = null;
      try {
        this.#color.view = colorView;
        this.#depth.view = depthView;
        pass = ctx.encoder.beginRenderPass(this.#passDesc);
        applySharedColorViewport(
          pass,
          targets?.internalWidth,
          targets?.internalHeight,
          ctx.width,
          ctx.height,
        );
        pass.setPipeline(this.#pipeline);
        pass.setBindGroup(0, bindGroup);
        pass.draw(6, pack.cellCount, 0, 0);
      } finally {
        try {
          pass?.end();
        } finally {
          this.#color.view = undefined as unknown as GPUTextureView;
          this.#depth.view = undefined as unknown as GPUTextureView;
        }
      }
      this.lastCoalesced = false;
    }

    this.lastDrawCalls = 1;
    this.lastCellCount = pack.cellCount;
  }

  destroy(): void {
    this.#initToken++;
    safeDestroy(this.#uniformBuffer);
    safeDestroy(this.#storageBuffer);
    this.#uniformBuffer = null;
    this.#storageBuffer = null;
    this.#bindGroup = null;
    this.#boundFrameUniforms = null;
    this.#pipeline = null;
    this.#layout = null;
    this.#device = null;
    this.#ring = null;
    this.#usedF16 = false;
    this.#scratch.hasCache = false;
    this.lastDrawCalls = 0;
    this.lastCellCount = 0;
    this.lastCoalesced = false;
    this.lastCacheHit = false;
    this.lastCellsScanned = 0;
    this.lastSkipReason = 'uninitialized';
  }
}

const createCloudLightningPass: RenderPassFactory = () => new CloudLightningPass();
export default createCloudLightningPass;
