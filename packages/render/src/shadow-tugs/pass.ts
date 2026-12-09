// Niven Ringworld Shadow-Square Station-Keeping Attitude-Thruster Tugs & Solar-Sail Arrays
// (`?flags=shadow-tugs`, order 385 = PASS_ORDER.clouds + 75).
// Auto-discovered by `packages/render/src/frame/passes.ts`.
// Coalesces cleanly into `ctx.sharedColorPass` with 5-arg `applySharedColorViewport`,
// reversed-Z `depthCompare: 'greater-equal'`, `depthWriteEnabled: false`, premultiplied alpha,
// conditional `shader-f16` + `f32` fallback, zero per-frame allocs, zero `performance.now()`,
// O'Neill ceiling (`<= 0.72 * R`) & Option B window exclusion, and exact `reducedMotion` freeze.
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
import {
  createShadowTugsScratch,
  packShadowTugsInto,
  SHADOW_TUGS_FLAG,
  SHADOW_TUGS_INSTANCE_BYTES,
  SHADOW_TUGS_PASS_ORDER,
  SHADOW_TUGS_STORAGE_BYTES,
  SHADOW_TUGS_UNIFORM_BYTES,
  type ShadowTugsPackResult,
  type ShadowTugsSkipReason,
} from './placement.ts';
import shadowTugsBodyWgsl from './shadow-tugs.wgsl?raw';

const GPU_STAGE_VERTEX = 0x1;
const GPU_STAGE_FRAGMENT = 0x2;
const GPU_USAGE_COPY_DST = 0x08;
const GPU_USAGE_UNIFORM = 0x40;
const GPU_USAGE_STORAGE = 0x80;

const ST_F32_ALIASES = 'alias stf16 = f32;\nalias stvec4 = vec4<f32>;';
const ST_F16_ALIASES = 'enable f16;\nalias stf16 = f16;\nalias stvec4 = vec4<f16>;';

function safeDestroy(resource: { destroy(): void } | null | undefined): void {
  try {
    resource?.destroy();
  } catch {
    // Ignore device-lost / double-destroy teardown errors.
  }
}

/** Composes WGSL for `ShadowTugsPass`, enabling `shader-f16` packed varyings when supported. */
export function buildShadowTugsShaderWgsl(useF16 = false): string {
  return composeWgsl(
    useF16 ? ST_F16_ALIASES : ST_F32_ALIASES,
    FRAME_UNIFORMS_WGSL,
    CYLINDER_MATH_WGSL,
    shadowTugsBodyWgsl,
  );
}

export const flag = SHADOW_TUGS_FLAG;
export { SHADOW_TUGS_PASS_ORDER };
export const SHADOW_TUGS_SHADER_WGSL = buildShadowTugsShaderWgsl(false);

export interface ShadowTugsPassOptions {
  readonly active?: boolean;
  readonly reducedMotion?: boolean;
}

export class ShadowTugsPass implements RenderPass {
  readonly name = 'shadow-tugs';
  readonly order = SHADOW_TUGS_PASS_ORDER;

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

  readonly #scratch = createShadowTugsScratch();
  readonly #packResult: ShadowTugsPackResult = {
    skip: true,
    reason: 'uninitialized',
    tugCount: 0,
    cacheHit: false,
    scannedCells: 0,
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
  lastTugCount = 0;
  lastCoalesced = false;
  lastCacheHit = false;
  lastScannedCells = 0;
  lastCeilingAltM = 0;
  lastSkipReason: ShadowTugsSkipReason = 'uninitialized';

  constructor(opts: ShadowTugsPassOptions = {}) {
    this.#active = opts.active ?? true;
    this.#reducedMotion = Boolean(opts.reducedMotion);
    this.#passDesc = {
      label: 'shadow-tugs',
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

  setRing(ring: RingSpec): void {
    this.#ring = ring;
    this.#scratch.cacheValid = false;
  }

  async init(device: GPUDevice, ring: RingSpec): Promise<void> {
    this.destroy();
    const token = ++this.#initToken;
    this.#ring = ring;
    this.#scratch.cacheValid = false;

    const useF16 = Boolean(device.features?.has?.('shader-f16'));
    const module = device.createShaderModule({
      label: useF16 ? 'shadow-tugs-f16' : 'shadow-tugs-f32',
      code: buildShadowTugsShaderWgsl(useF16),
    });

    const layout = device.createBindGroupLayout({
      label: 'shadow-tugs',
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
      label: 'shadow-tugs',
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
                dstFactor: 'one-minus-src-alpha',
                operation: 'add',
              },
              alpha: {
                srcFactor: 'one',
                dstFactor: 'one-minus-src-alpha',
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
        label: 'shadow-tugs-uniforms',
        size: SHADOW_TUGS_UNIFORM_BYTES,
        usage: GPU_USAGE_UNIFORM | GPU_USAGE_COPY_DST,
      });
      storageBuffer = device.createBuffer({
        label: 'shadow-tugs-instances',
        size: SHADOW_TUGS_STORAGE_BYTES,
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

  #ensureBindGroup(frameUniforms: GPUBuffer | null | undefined): GPUBindGroup | null {
    if (
      !frameUniforms ||
      !this.#device ||
      !this.#layout ||
      !this.#uniformBuffer ||
      !this.#storageBuffer
    ) {
      return null;
    }
    if (this.#bindGroup && this.#boundFrameUniforms === frameUniforms) {
      return this.#bindGroup;
    }
    this.#bindGroup = this.#device.createBindGroup({
      label: 'shadow-tugs',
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
    this.lastTugCount = 0;
    this.lastCoalesced = false;
    this.lastCacheHit = false;
    this.lastScannedCells = 0;
    this.lastCeilingAltM = 0;

    if (
      !this.#device ||
      !this.#pipeline ||
      !this.#uniformBuffer ||
      !this.#storageBuffer ||
      !this.#ring ||
      !ctx.frameUniforms
    ) {
      this.lastSkipReason = 'uninitialized';
      return;
    }

    const hifi = ctx as HifiFrameContext;
    const targets = hifi.targets;
    const targetW = targets?.internalWidth;
    const targetH = targets?.internalHeight;
    const rawW =
      targetW !== undefined && Number.isFinite(targetW) && targetW >= 1 ? targetW : ctx.width;
    const rawH =
      targetH !== undefined && Number.isFinite(targetH) && targetH >= 1 ? targetH : ctx.height;
    const drawW = Number.isFinite(rawW) && rawW >= 1 ? Math.floor(rawW) : 0;
    const drawH = Number.isFinite(rawH) && rawH >= 1 ? Math.floor(rawH) : 0;

    const pack = packShadowTugsInto(
      this.#scratch,
      this.#ring,
      ctx.view,
      ctx.timeS,
      drawW,
      drawH,
      this.#active,
      this.#reducedMotion,
      ctx.quality,
      this.#packResult,
    );

    this.lastCacheHit = pack.cacheHit;
    this.lastScannedCells = pack.scannedCells;
    this.lastCeilingAltM = pack.ceilingAltM;
    this.lastSkipReason = pack.reason;

    if (pack.skip || pack.tugCount <= 0) {
      return;
    }

    const bindGroup = this.#ensureBindGroup(ctx.frameUniforms);
    if (!bindGroup) {
      this.lastSkipReason = 'uninitialized';
      return;
    }

    this.#device.queue.writeBuffer(
      this.#uniformBuffer,
      0,
      this.#scratch.uniforms.buffer,
      this.#scratch.uniforms.byteOffset,
      SHADOW_TUGS_UNIFORM_BYTES,
    );
    this.#device.queue.writeBuffer(
      this.#storageBuffer,
      0,
      this.#scratch.instances.buffer,
      this.#scratch.instances.byteOffset,
      pack.tugCount * SHADOW_TUGS_INSTANCE_BYTES,
    );

    const shared = hifi.sharedColorPass;
    if (shared && (shared.hasDepth || shared.hasReadOnlyDepth)) {
      applySharedColorViewport(
        shared.encoder,
        targets?.internalWidth,
        targets?.internalHeight,
        ctx.width,
        ctx.height,
      );
      shared.encoder.setPipeline(this.#pipeline);
      shared.encoder.setBindGroup(0, bindGroup);
      shared.encoder.draw(18, pack.tugCount, 0, 0);
      this.lastCoalesced = true;
    } else {
      let pass: GPURenderPassEncoder | null = null;
      try {
        this.#color.view = ctx.colorView;
        this.#depth.view = ctx.depthView;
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
        pass.draw(18, pack.tugCount, 0, 0);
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
    this.lastTugCount = pack.tugCount;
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
  }
}

export const createShadowTugsPass: RenderPassFactory = () => new ShadowTugsPass();

export default createShadowTugsPass;
