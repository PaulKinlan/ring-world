// Auto-discovered volumetric ion-drive starship & flycycle afterburner exhaust plume pass
// (`?flags=craft-afterburner`, order 359 = PASS_ORDER.clouds + 49).
// Single center nozzle (`flycycle`) or twin wing-mounted drives (`ship`) via 1 instanced draw,
// coalesces directly into depth-attached `ctx.sharedColorPass` (`depthWriteEnabled: false`,
// reversed-Z `depthCompare: 'greater-equal'`, standalone `depthReadOnly: true`), conditional
// `shader-f16` with pure-`f32` fallback, strict 0-draw fast-skip on unmounted/suit/idle/disabled
// frames, `#initToken`/`#destroyed` hardening, and zero per-frame heap allocations in `encode()`.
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
import afterburnerBodyWgsl from './afterburner.wgsl?raw';
import { AFTERBURNER_VERTEX_BYTES, buildAfterburnerMesh } from './mesh.ts';
import {
  AFTERBURNER_UNIFORM_BYTES,
  AFTERBURNER_UNIFORM_FLOATS,
  type AfterburnerCraftState,
  type AfterburnerSkipReason,
  CRAFT_AFTERBURNER_FLAG,
  CRAFT_AFTERBURNER_PASS_ORDER,
  packAfterburnerUniformsInto,
} from './model.ts';

// Numeric WebGPU bitflags keep Node unit tests completely decoupled from DOM/WebGPU globals.
const GPU_STAGE_VERTEX = 0x1;
const GPU_STAGE_FRAGMENT = 0x2;
const GPU_USAGE_COPY_DST = 0x08;
const GPU_USAGE_INDEX = 0x10;
const GPU_USAGE_VERTEX = 0x20;
const GPU_USAGE_UNIFORM = 0x40;

const AB_F32_ALIASES = [
  'alias abf16 = f32;',
  'alias abv2 = vec2<f32>;',
  'alias abv3 = vec3<f32>;',
  'alias abv4 = vec4<f32>;',
].join('\n');

const AB_F16_ALIASES = [
  'enable f16;',
  'alias abf16 = f16;',
  'alias abv2 = vec2<f16>;',
  'alias abv3 = vec3<f16>;',
  'alias abv4 = vec4<f16>;',
].join('\n');

/** Feature flag gating `CraftAfterburnerPass` (`?flags=craft-afterburner`). */
export const flag = CRAFT_AFTERBURNER_FLAG;
export { CRAFT_AFTERBURNER_PASS_ORDER };

/**
 * Composes WGSL for `CraftAfterburnerPass`, enabling `shader-f16` HDR color math when supported
 * while keeping all phase/trig/geometry computations in `f32` (`f32` fallback for non-f16 GPUs).
 */
export function buildAfterburnerShaderWgsl(useF16 = false): string {
  return composeWgsl(
    useF16 ? AB_F16_ALIASES : AB_F32_ALIASES,
    FRAME_UNIFORMS_WGSL,
    CYLINDER_MATH_WGSL,
    afterburnerBodyWgsl,
  );
}

/** Composed pure-`f32` fallback WGSL shader exported for unit inspection. */
export const CRAFT_AFTERBURNER_SHADER_WGSL = buildAfterburnerShaderWgsl(false);

function safeDestroy(resource: { destroy(): void } | null | undefined): void {
  try {
    resource?.destroy();
  } catch {
    // Ignore device-lost / double-destroy errors during teardown.
  }
}

export class CraftAfterburnerPass implements RenderPass {
  readonly name = 'craft-afterburner';
  readonly order = CRAFT_AFTERBURNER_PASS_ORDER;

  #initToken = 0;
  #destroyed = false;
  #device: GPUDevice | null = null;
  #ring: RingSpec | null = null;
  #pipeline: GPURenderPipeline | null = null;
  #layout: GPUBindGroupLayout | null = null;
  #vertexBuffer: GPUBuffer | null = null;
  #indexBuffer: GPUBuffer | null = null;
  #uniformBuffer: GPUBuffer | null = null;
  #bindGroup: GPUBindGroup | null = null;
  #boundFrameUniforms: GPUBuffer | null = null;
  #indexCount = 0;
  #usingF16 = false;

  #active = true;
  #reducedMotion = false;
  #craft: AfterburnerCraftState = {
    tier: 'none',
    mounted: false,
    pos: { ts0: 0, s: 0, u: 0, h: 0 },
    velS: 0,
    velU: 0,
    velH: 0,
    boostIntensity: 0,
    overdriveIntensity: 0,
  };

  // Pre-allocated CPU scratch (zero per-frame heap allocations in encode()).
  readonly #uniforms = new Float32Array(AFTERBURNER_UNIFORM_FLOATS);
  readonly #uploadedUniforms = new Float32Array(AFTERBURNER_UNIFORM_FLOATS).fill(Number.NaN);
  readonly #packResult = {
    active: false,
    reason: 'uninitialized' as AfterburnerSkipReason,
    instanceCount: 0,
    plumeLengthM: 0,
    boostFactor: 0,
    overdriveFactor: 0,
    plumeIntensity: 0,
  };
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

  lastDrawCalls = 0;
  lastInstanceCount = 0;
  lastCoalesced = false;
  lastSkipReason: AfterburnerSkipReason = 'uninitialized';
  lastUniformUploads = 0;
  lastPlumeLengthM = 0;

  constructor() {
    this.#passDesc = {
      label: 'craft-afterburner',
      colorAttachments: [this.#colorAttachment],
      depthStencilAttachment: this.#depthAttachment,
    };
  }

  get isInitialized(): boolean {
    return this.#pipeline !== null && this.#device !== null && !this.#destroyed;
  }

  get usingF16(): boolean {
    return this.#usingF16;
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

  setRing(ring: RingSpec): void {
    this.#ring = ring;
  }

  setCraftState(craft: Readonly<AfterburnerCraftState> | null | undefined): void {
    if (!craft || typeof craft !== 'object' || !craft.pos) {
      this.#craft = {
        tier: 'none',
        mounted: false,
        pos: { ts0: 0, s: 0, u: 0, h: 0 },
        velS: 0,
        velU: 0,
        velH: 0,
        boostIntensity: 0,
        overdriveIntensity: 0,
      };
      return;
    }
    this.#craft = {
      tier:
        craft.tier === 'suit' || craft.tier === 'flycycle' || craft.tier === 'ship'
          ? craft.tier
          : 'none',
      ...(craft.mounted !== undefined ? { mounted: Boolean(craft.mounted) } : {}),
      pos: {
        ts0: craft.pos.ts0,
        s: craft.pos.s,
        u: craft.pos.u,
        h: craft.pos.h,
      },
      velS: craft.velS,
      velU: craft.velU,
      velH: craft.velH,
      speedMps: craft.speedMps,
      rollRad: craft.rollRad,
      boostIntensity: craft.boostIntensity,
      overdriveIntensity: craft.overdriveIntensity,
      craftScaleM: craft.craftScaleM,
    };
  }

  async init(device: GPUDevice, ring: RingSpec): Promise<void> {
    this.destroy();
    const token = ++this.#initToken;
    this.#destroyed = false;
    this.#ring = ring;

    let vertexBuffer: GPUBuffer | null = null;
    let indexBuffer: GPUBuffer | null = null;
    let uniformBuffer: GPUBuffer | null = null;

    try {
      const hasF16 =
        typeof device.features?.has === 'function' && device.features.has('shader-f16');
      const module = device.createShaderModule({
        label: 'craft-afterburner',
        code: hasF16 ? buildAfterburnerShaderWgsl(true) : CRAFT_AFTERBURNER_SHADER_WGSL,
      });

      const layout = device.createBindGroupLayout({
        label: 'craft-afterburner',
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
        ],
      });

      const pipelineLayout = device.createPipelineLayout({
        label: 'craft-afterburner',
        bindGroupLayouts: [layout],
      });

      const pipelineDesc: GPURenderPipelineDescriptor = {
        label: 'craft-afterburner',
        layout: pipelineLayout,
        vertex: {
          module,
          entryPoint: 'vsAfterburner',
          buffers: [
            {
              arrayStride: AFTERBURNER_VERTEX_BYTES,
              attributes: [
                { shaderLocation: 0, offset: 0, format: 'float32x4' },
                { shaderLocation: 1, offset: 16, format: 'float32x4' },
              ],
            },
          ],
        },
        fragment: {
          module,
          entryPoint: 'fsAfterburner',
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
        depthStencil: {
          format: SCENE_DEPTH_FORMAT,
          depthWriteEnabled: false,
          depthCompare: 'greater-equal',
        },
        primitive: {
          topology: 'triangle-list',
          cullMode: 'none',
        },
      };

      const pipeline =
        typeof device.createRenderPipelineAsync === 'function'
          ? await device.createRenderPipelineAsync(pipelineDesc)
          : device.createRenderPipeline(pipelineDesc);

      if (this.#destroyed || token !== this.#initToken) {
        return;
      }

      const mesh = buildAfterburnerMesh();
      const indexByteSize = (mesh.indices.byteLength + 3) & ~3;

      vertexBuffer = device.createBuffer({
        label: 'craft-afterburner-vertices',
        size: mesh.vertices.byteLength,
        usage: GPU_USAGE_VERTEX | GPU_USAGE_COPY_DST,
      });
      indexBuffer = device.createBuffer({
        label: 'craft-afterburner-indices',
        size: indexByteSize,
        usage: GPU_USAGE_INDEX | GPU_USAGE_COPY_DST,
      });
      uniformBuffer = device.createBuffer({
        label: 'craft-afterburner-uniforms',
        size: AFTERBURNER_UNIFORM_BYTES,
        usage: GPU_USAGE_UNIFORM | GPU_USAGE_COPY_DST,
      });

      if (this.#destroyed || token !== this.#initToken) {
        safeDestroy(vertexBuffer);
        safeDestroy(indexBuffer);
        safeDestroy(uniformBuffer);
        return;
      }

      device.queue.writeBuffer(
        vertexBuffer,
        0,
        mesh.vertices.buffer,
        mesh.vertices.byteOffset,
        mesh.vertices.byteLength,
      );
      device.queue.writeBuffer(
        indexBuffer,
        0,
        mesh.indices.buffer,
        mesh.indices.byteOffset,
        mesh.indices.byteLength,
      );

      this.#device = device;
      this.#pipeline = pipeline;
      this.#layout = layout;
      this.#vertexBuffer = vertexBuffer;
      this.#indexBuffer = indexBuffer;
      this.#uniformBuffer = uniformBuffer;
      this.#bindGroup = null;
      this.#boundFrameUniforms = null;
      this.#indexCount = mesh.indexCount;
      this.#usingF16 = hasF16;
      this.#uploadedUniforms.fill(Number.NaN);
    } catch (err) {
      safeDestroy(vertexBuffer);
      safeDestroy(indexBuffer);
      safeDestroy(uniformBuffer);
      throw err;
    }
  }

  encode(ctx: FrameContext): void {
    this.lastDrawCalls = 0;
    this.lastInstanceCount = 0;
    this.lastCoalesced = false;

    const device = this.#device;
    const pipeline = this.#pipeline;
    const vertexBuffer = this.#vertexBuffer;
    const indexBuffer = this.#indexBuffer;
    const uniformBuffer = this.#uniformBuffer;
    const ring = this.#ring;
    if (
      this.#destroyed ||
      !device ||
      !pipeline ||
      !vertexBuffer ||
      !indexBuffer ||
      !uniformBuffer ||
      !ring ||
      !ctx?.view ||
      !ctx.frameUniforms ||
      !ctx.colorView ||
      !ctx.depthView ||
      !ctx.encoder
    ) {
      this.lastSkipReason = 'uninitialized';
      return;
    }

    if (!this.#active) {
      this.lastSkipReason = 'inactive';
      return;
    }

    const hifiCtx = ctx as HifiFrameContext;
    const targets = hifiCtx.targets;
    const rawW =
      targets?.internalWidth !== undefined &&
      Number.isFinite(targets.internalWidth) &&
      targets.internalWidth >= 1
        ? targets.internalWidth
        : ctx.width;
    const rawH =
      targets?.internalHeight !== undefined &&
      Number.isFinite(targets.internalHeight) &&
      targets.internalHeight >= 1
        ? targets.internalHeight
        : ctx.height;
    const w = Number.isFinite(rawW) && rawW >= 1 ? Math.floor(rawW) : 0;
    const h = Number.isFinite(rawH) && rawH >= 1 ? Math.floor(rawH) : 0;
    if (w <= 0 || h <= 0) {
      this.lastSkipReason = 'zero-viewport';
      return;
    }

    const packed = packAfterburnerUniformsInto(
      this.#uniforms,
      this.#craft,
      ring,
      ctx.view,
      ctx.timeS,
      this.#reducedMotion,
      this.#packResult,
    );
    if (!packed.active || packed.instanceCount <= 0) {
      this.lastSkipReason = packed.reason;
      return;
    }

    let changed = false;
    for (let i = 0; i < AFTERBURNER_UNIFORM_FLOATS; i++) {
      if (this.#uniforms[i] !== this.#uploadedUniforms[i]) {
        changed = true;
        break;
      }
    }
    if (changed) {
      for (let i = 0; i < AFTERBURNER_UNIFORM_FLOATS; i++) {
        this.#uploadedUniforms[i] = this.#uniforms[i] as number;
      }
      device.queue.writeBuffer(uniformBuffer, 0, this.#uniforms);
      this.lastUniformUploads++;
    }

    if (!this.#bindGroup || this.#boundFrameUniforms !== ctx.frameUniforms) {
      const layout = this.#layout;
      if (!layout) {
        this.lastSkipReason = 'uninitialized';
        return;
      }
      this.#bindGroup = device.createBindGroup({
        label: 'craft-afterburner',
        layout,
        entries: [
          { binding: 0, resource: { buffer: ctx.frameUniforms } },
          { binding: 1, resource: { buffer: uniformBuffer } },
        ],
      });
      this.#boundFrameUniforms = ctx.frameUniforms;
    }

    const shared = hifiCtx.sharedColorPass;
    const coalesced = Boolean(shared?.hasDepth);
    let rp: GPURenderPassEncoder | null = null;
    try {
      if (coalesced && shared) {
        rp = shared.encoder;
        applySharedColorViewport(
          rp,
          targets?.internalWidth,
          targets?.internalHeight,
          ctx.width,
          ctx.height,
        );
      } else {
        this.#colorAttachment.view = ctx.colorView;
        this.#depthAttachment.view = ctx.depthView;
        rp = ctx.encoder.beginRenderPass(this.#passDesc);
      }

      rp.setPipeline(pipeline);
      rp.setBindGroup(0, this.#bindGroup);
      rp.setVertexBuffer(0, vertexBuffer);
      rp.setIndexBuffer(indexBuffer, 'uint16');
      rp.drawIndexed(this.#indexCount, packed.instanceCount, 0, 0, 0);
    } finally {
      if (!coalesced) {
        try {
          rp?.end();
        } finally {
          this.#colorAttachment.view = undefined as unknown as GPUTextureView;
          this.#depthAttachment.view = undefined as unknown as GPUTextureView;
        }
      }
    }

    this.lastDrawCalls = 1;
    this.lastInstanceCount = packed.instanceCount;
    this.lastCoalesced = coalesced;
    this.lastPlumeLengthM = packed.plumeLengthM;
    this.lastSkipReason = 'ok';
  }

  destroy(): void {
    const vertexBuffer = this.#vertexBuffer;
    const indexBuffer = this.#indexBuffer;
    const uniformBuffer = this.#uniformBuffer;
    this.#initToken++;
    this.#destroyed = true;
    this.#device = null;
    this.#pipeline = null;
    this.#layout = null;
    this.#vertexBuffer = null;
    this.#indexBuffer = null;
    this.#uniformBuffer = null;
    this.#bindGroup = null;
    this.#boundFrameUniforms = null;
    this.#indexCount = 0;
    this.#usingF16 = false;
    this.#colorAttachment.view = undefined as unknown as GPUTextureView;
    this.#depthAttachment.view = undefined as unknown as GPUTextureView;
    this.#uploadedUniforms.fill(Number.NaN);
    this.lastDrawCalls = 0;
    this.lastInstanceCount = 0;
    this.lastCoalesced = false;
    this.lastPlumeLengthM = 0;
    this.lastSkipReason = 'uninitialized';
    safeDestroy(vertexBuffer);
    safeDestroy(indexBuffer);
    safeDestroy(uniformBuffer);
  }
}

export const createCraftAfterburnerPass: RenderPassFactory = () => new CraftAfterburnerPass();
export default createCraftAfterburnerPass;
