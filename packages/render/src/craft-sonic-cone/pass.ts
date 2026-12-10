// Auto-discovered procedural 3D Mach vapor condensation cone & afterburner shock-diamond pass
// (`?flags=craft-sonic-cone`, order 347, Refs #736).
// Coalesces directly into `ctx.sharedColorPass` whenever `shared?.hasDepth` is attached
// (`depthWriteEnabled: false`, reversed-Z `depthCompare: 'greater-equal'`, standalone
// `depthReadOnly: true`), enables conditional `shader-f16` with pure-`f32` fallback,
// fast-skips with 0 draws on low-speed/ineligible/vacuum/dormant frames, and allocates
// zero heap objects in `encode()`.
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
import { buildSonicConeMesh, SONIC_CONE_VERTEX_BYTES } from './mesh.ts';
import {
  CRAFT_SONIC_CONE_FLAG,
  CRAFT_SONIC_CONE_PASS_ORDER,
  packSonicConeUniformsInto,
  SONIC_CONE_UNIFORM_BYTES,
  SONIC_CONE_UNIFORM_FLOATS,
  type SonicConeCraftState,
  type SonicConeSkipReason,
} from './model.ts';
import sonicConeBodyWgsl from './sonic-cone.wgsl?raw';

// Standard WebGPU bitflags so Node unit tests run without DOM/WebGPU globals.
const GPU_STAGE_VERTEX = 0x1;
const GPU_STAGE_FRAGMENT = 0x2;
const GPU_USAGE_COPY_DST = 0x08;
const GPU_USAGE_INDEX = 0x10;
const GPU_USAGE_VERTEX = 0x20;
const GPU_USAGE_UNIFORM = 0x40;

const SC_F32_ALIASES = [
  'alias scf16 = f32;',
  'alias scvec2 = vec2<f32>;',
  'alias scvec3 = vec3<f32>;',
  'alias scvec4 = vec4<f32>;',
].join('\n');

const SC_F16_ALIASES = [
  'enable f16;',
  'alias scf16 = f16;',
  'alias scvec2 = vec2<f16>;',
  'alias scvec3 = vec3<f16>;',
  'alias scvec4 = vec4<f16>;',
].join('\n');

/** Feature flag gating `CraftSonicConePass` (`?flags=craft-sonic-cone`). */
export const flag = CRAFT_SONIC_CONE_FLAG;
export { CRAFT_SONIC_CONE_PASS_ORDER };

/**
 * Composes WGSL for `CraftSonicConePass`, enabling `shader-f16` registers & varyings when
 * supported by the adapter (`f32` fallback for SwiftShader / non-f16 devices).
 */
export function buildSonicConeShaderWgsl(useF16 = false): string {
  return composeWgsl(
    useF16 ? SC_F16_ALIASES : SC_F32_ALIASES,
    FRAME_UNIFORMS_WGSL,
    CYLINDER_MATH_WGSL,
    sonicConeBodyWgsl,
  );
}

/** Composed `f32` fallback WGSL source exported for inspection & testing. */
export const CRAFT_SONIC_CONE_SHADER_WGSL = buildSonicConeShaderWgsl(false);
/** Composed `shader-f16` WGSL source exported for inspection & testing. */
export const CRAFT_SONIC_CONE_SHADER_F16_WGSL = buildSonicConeShaderWgsl(true);

function safeDestroy(resource: { destroy(): void } | null | undefined): void {
  try {
    resource?.destroy();
  } catch {
    // Ignore device-lost / double-destroy errors during teardown.
  }
}

export class CraftSonicConePass implements RenderPass {
  readonly name = 'craft-sonic-cone';
  readonly order = CRAFT_SONIC_CONE_PASS_ORDER;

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
  #craft: SonicConeCraftState = {
    tier: 'none',
    pos: { ts0: 0, s: 0, u: 0, h: 0 },
    velS: 0,
    velU: 0,
    velH: 0,
    boostIntensity: 0,
  };

  // Pre-allocated CPU scratch (zero per-frame heap allocations in encode()).
  readonly #uniforms = new Float32Array(SONIC_CONE_UNIFORM_FLOATS);
  readonly #uniformBits = new Uint32Array(this.#uniforms.buffer);
  readonly #uploadedUniformBits = new Uint32Array(SONIC_CONE_UNIFORM_FLOATS);
  #hasUploadedUniforms = false;
  readonly #packResult = {
    active: false,
    reason: 'uninitialized' as SonicConeSkipReason,
    sinAlpha: 0.82,
    vaporIntensity: 0,
    diamondIntensity: 0,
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
  lastCoalesced = false;
  lastSkipReason: SonicConeSkipReason = 'uninitialized';
  lastSinAlpha = 0.82;
  lastUniformUploads = 0;
  lastUploadedBytes = 0;
  lastUsedF16 = false;

  constructor() {
    this.#passDesc = {
      label: 'craft-sonic-cone',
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

  setCraftState(craft: Readonly<SonicConeCraftState> | null | undefined): void {
    if (!craft || typeof craft !== 'object' || !craft.pos) {
      this.#craft = {
        tier: 'none',
        pos: { ts0: 0, s: 0, u: 0, h: 0 },
        velS: 0,
        velU: 0,
        velH: 0,
        boostIntensity: 0,
      };
      return;
    }
    this.#craft = {
      tier:
        craft.tier === 'suit' || craft.tier === 'flycycle' || craft.tier === 'ship'
          ? craft.tier
          : 'none',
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
      let useF16 = typeof device.features?.has === 'function' && device.features.has('shader-f16');

      const layout = device.createBindGroupLayout({
        label: 'craft-sonic-cone',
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
        label: 'craft-sonic-cone',
        bindGroupLayouts: [layout],
      });

      const createPipeline = async (f16: boolean): Promise<GPURenderPipeline> => {
        const module = device.createShaderModule({
          label: f16 ? 'craft-sonic-cone-f16' : 'craft-sonic-cone',
          code: f16 ? CRAFT_SONIC_CONE_SHADER_F16_WGSL : CRAFT_SONIC_CONE_SHADER_WGSL,
        });
        const pipelineDesc: GPURenderPipelineDescriptor = {
          label: f16 ? 'craft-sonic-cone-f16' : 'craft-sonic-cone',
          layout: pipelineLayout,
          vertex: {
            module,
            entryPoint: 'vsSonicCone',
            buffers: [
              {
                arrayStride: SONIC_CONE_VERTEX_BYTES,
                attributes: [
                  { shaderLocation: 0, offset: 0, format: 'float32x4' },
                  { shaderLocation: 1, offset: 16, format: 'float32x4' },
                ],
              },
            ],
          },
          fragment: {
            module,
            entryPoint: 'fsSonicCone',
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
        return typeof device.createRenderPipelineAsync === 'function'
          ? await device.createRenderPipelineAsync(pipelineDesc)
          : device.createRenderPipeline(pipelineDesc);
      };

      let pipeline: GPURenderPipeline;
      try {
        pipeline = await createPipeline(useF16);
      } catch (err) {
        if (!useF16 || this.#destroyed || token !== this.#initToken) {
          throw err;
        }
        useF16 = false;
        pipeline = await createPipeline(false);
      }

      if (this.#destroyed || token !== this.#initToken) {
        return;
      }

      const mesh = buildSonicConeMesh();
      // Ensure 4-byte aligned buffer size for uint16 index data.
      const indexByteSize = (mesh.indices.byteLength + 3) & ~3;

      vertexBuffer = device.createBuffer({
        label: 'craft-sonic-cone-vertices',
        size: mesh.vertices.byteLength,
        usage: GPU_USAGE_VERTEX | GPU_USAGE_COPY_DST,
      });
      indexBuffer = device.createBuffer({
        label: 'craft-sonic-cone-indices',
        size: indexByteSize,
        usage: GPU_USAGE_INDEX | GPU_USAGE_COPY_DST,
      });
      uniformBuffer = device.createBuffer({
        label: 'craft-sonic-cone-uniforms',
        size: SONIC_CONE_UNIFORM_BYTES,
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
      this.#usingF16 = useF16;
      this.lastUsedF16 = useF16;
      this.#hasUploadedUniforms = false;
      this.lastUploadedBytes = 0;
    } catch (err) {
      safeDestroy(vertexBuffer);
      safeDestroy(indexBuffer);
      safeDestroy(uniformBuffer);
      throw err;
    }
  }

  encode(ctx: FrameContext): void {
    this.lastDrawCalls = 0;
    this.lastCoalesced = false;
    this.lastUploadedBytes = 0;

    const device = this.#device;
    const pipeline = this.#pipeline;
    const layout = this.#layout;
    const vertexBuffer = this.#vertexBuffer;
    const indexBuffer = this.#indexBuffer;
    const uniformBuffer = this.#uniformBuffer;
    const ring = this.#ring;
    if (
      this.#destroyed ||
      !device ||
      !pipeline ||
      !layout ||
      !vertexBuffer ||
      !indexBuffer ||
      !uniformBuffer ||
      !ring ||
      !ctx?.view ||
      !ctx.frameUniforms
    ) {
      this.lastSkipReason = 'uninitialized';
      return;
    }

    if (!this.#active) {
      this.lastSkipReason = 'inactive';
      return;
    }

    const hifiCtx = ctx as HifiFrameContext;
    const shared = hifiCtx.sharedColorPass;
    // depthWriteEnabled: false allows safe coalescing into any sharedColorPass with depth attached
    // (both writable depth and depthReadOnly: true).
    const coalesced = Boolean(shared?.encoder && (shared.hasDepth || shared.hasReadOnlyDepth));
    if (
      !coalesced &&
      (!ctx.colorView ||
        !ctx.depthView ||
        !ctx.encoder ||
        typeof ctx.encoder.beginRenderPass !== 'function')
    ) {
      this.lastSkipReason = 'uninitialized';
      return;
    }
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

    const packed = packSonicConeUniformsInto(
      this.#uniforms,
      this.#craft,
      ring,
      ctx.view,
      ctx.timeS,
      this.#reducedMotion,
      this.#packResult,
    );
    if (!packed.active) {
      this.lastSkipReason = packed.reason;
      return;
    }

    let changed = !this.#hasUploadedUniforms;
    if (!changed) {
      for (let i = 0; i < SONIC_CONE_UNIFORM_FLOATS; i++) {
        if (this.#uniformBits[i] !== this.#uploadedUniformBits[i]) {
          changed = true;
          break;
        }
      }
    }
    if (changed) {
      this.#uploadedUniformBits.set(this.#uniformBits);
      this.#hasUploadedUniforms = true;
      device.queue.writeBuffer(
        uniformBuffer,
        0,
        this.#uniforms.buffer,
        this.#uniforms.byteOffset,
        SONIC_CONE_UNIFORM_BYTES,
      );
      this.lastUniformUploads++;
      this.lastUploadedBytes = SONIC_CONE_UNIFORM_BYTES;
    }

    if (!this.#bindGroup || this.#boundFrameUniforms !== ctx.frameUniforms) {
      this.#bindGroup = device.createBindGroup({
        label: 'craft-sonic-cone',
        layout,
        entries: [
          { binding: 0, resource: { buffer: ctx.frameUniforms } },
          { binding: 1, resource: { buffer: uniformBuffer } },
        ],
      });
      this.#boundFrameUniforms = ctx.frameUniforms;
    }

    let rp: GPURenderPassEncoder | null = null;
    try {
      if (coalesced && shared) {
        rp = shared.encoder;
      } else {
        this.#colorAttachment.view = ctx.colorView;
        this.#depthAttachment.view = ctx.depthView;
        rp = ctx.encoder.beginRenderPass(this.#passDesc);
      }

      applySharedColorViewport(
        rp,
        targets?.internalWidth,
        targets?.internalHeight,
        ctx.width,
        ctx.height,
      );
      rp.setPipeline(pipeline);
      rp.setBindGroup(0, this.#bindGroup);
      rp.setVertexBuffer(0, vertexBuffer);
      rp.setIndexBuffer(indexBuffer, 'uint16');
      rp.drawIndexed(this.#indexCount, 1, 0, 0, 0);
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
    this.lastCoalesced = coalesced;
    this.lastSinAlpha = packed.sinAlpha;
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
    this.lastUsedF16 = false;
    this.#colorAttachment.view = undefined as unknown as GPUTextureView;
    this.#depthAttachment.view = undefined as unknown as GPUTextureView;
    this.#hasUploadedUniforms = false;
    this.lastDrawCalls = 0;
    this.lastCoalesced = false;
    this.lastUploadedBytes = 0;
    this.lastSkipReason = 'uninitialized';
    safeDestroy(vertexBuffer);
    safeDestroy(indexBuffer);
    safeDestroy(uniformBuffer);
  }
}

export const createCraftSonicConePass: RenderPassFactory = () => new CraftSonicConePass();
export default createCraftSonicConePass;
