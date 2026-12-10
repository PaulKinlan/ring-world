// Curved wingtip slipstream ribbons & Mach boost shock rings
// (`?flags=craft-slipstream`, order 346, Refs #736).
// Auto-discovered by `packages/render/src/frame/passes.ts` (`src/*/pass.ts`). Coalesces directly
// into `ctx.sharedColorPass` when `!shared.hasDepth`, reads `depthTex` for reversed-Z occlusion,
// allocates zero objects in `encode()`, and emits zero GPU work when dormant, empty, or stationary.
import {
  FRAME_UNIFORMS_WGSL,
  type FrameContext,
  type RenderPass,
  type RenderPassFactory,
  type RingSpec,
} from '@arcward/core';
import {
  applySharedColorViewport,
  type HifiFrameContext,
  resolveSharedColorPipeline,
} from '../frame/hifi-hooks.ts';
import { SCENE_COLOR_FORMAT, SCENE_DEPTH_FORMAT } from '../frame/targets.ts';
import { CYLINDER_MATH_WGSL } from '../wgsl/cylinder.ts';
import {
  CRAFT_SLIPSTREAM_FLAG,
  CRAFT_SLIPSTREAM_FLOATS_PER_NODE,
  CRAFT_SLIPSTREAM_PASS_ORDER,
  CRAFT_SLIPSTREAM_STORAGE_BYTES,
  CRAFT_SLIPSTREAM_STORAGE_FLOATS,
  CRAFT_SLIPSTREAM_UNIFORM_BYTES,
  CRAFT_SLIPSTREAM_UNIFORM_FLOATS,
  type CraftSlipstreamSkipReason,
  type MutableCraftSlipstreamPackResult,
  packCraftSlipstreamInto,
  type SlipstreamCraftInput,
  type SlipstreamNodeRenderInput,
} from './slipstream.ts';
import slipstreamBodyWgsl from './slipstream.wgsl?raw';

// Standard WebGPU bitflags so Node unit tests run without DOM/WebGPU globals.
const GPU_STAGE_VERTEX = 0x1;
const GPU_STAGE_FRAGMENT = 0x2;
const GPU_USAGE_COPY_DST = 0x08;
const GPU_USAGE_UNIFORM = 0x40;
const GPU_USAGE_STORAGE = 0x80;

function safeDestroy(resource: { destroy(): void } | null | undefined): void {
  try {
    resource?.destroy();
  } catch {
    // Ignore device-lost / double-destroy errors during teardown.
  }
}

export const flag = CRAFT_SLIPSTREAM_FLAG;
export { CRAFT_SLIPSTREAM_PASS_ORDER };

const CS_F32_ALIASES =
  'alias cs_f = f32;\nalias cs_vec2 = vec2<f32>;\nalias cs_vec3 = vec3<f32>;\nalias cs_vec4 = vec4<f32>;';
const CS_F16_ALIASES =
  'enable f16;\nalias cs_f = f16;\nalias cs_vec2 = vec2<f16>;\nalias cs_vec3 = vec3<f16>;\nalias cs_vec4 = vec4<f16>;';

/** Composes `shader-f16` or `f32` WGSL source for `CraftSlipstreamPass`. */
export function buildCraftSlipstreamShaderWgsl(useF16 = false): string {
  return `${useF16 ? CS_F16_ALIASES : CS_F32_ALIASES}\n${FRAME_UNIFORMS_WGSL}\n${CYLINDER_MATH_WGSL}\n${slipstreamBodyWgsl}`;
}

export const CRAFT_SLIPSTREAM_SHADER_WGSL = buildCraftSlipstreamShaderWgsl(false);
export const CRAFT_SLIPSTREAM_SHADER_F16_WGSL = buildCraftSlipstreamShaderWgsl(true);

export type CraftSlipstreamPassSkipReason =
  | CraftSlipstreamSkipReason
  | 'uninitialized'
  | 'inactive'
  | 'zero-viewport';

function compileSlipstreamPipeline(
  device: GPUDevice,
  desc: GPURenderPipelineDescriptor,
): Promise<GPURenderPipeline> {
  return typeof device.createRenderPipelineAsync === 'function'
    ? device.createRenderPipelineAsync(desc)
    : Promise.resolve(device.createRenderPipeline(desc));
}

export class CraftSlipstreamPass implements RenderPass {
  readonly name = 'craft-slipstream';
  readonly order = CRAFT_SLIPSTREAM_PASS_ORDER;

  #initToken = 0;
  #device: GPUDevice | null = null;
  #pipeline: GPURenderPipeline | null = null;
  #readOnlyDepthPipeline: GPURenderPipeline | null = null;
  #layout: GPUBindGroupLayout | null = null;
  #uniformBuffer: GPUBuffer | null = null;
  #storageBuffer: GPUBuffer | null = null;
  #bindGroup: GPUBindGroup | null = null;
  #boundFrameUniforms: GPUBuffer | null = null;
  #boundDepthView: GPUTextureView | null = null;
  #ring: RingSpec | null = null;

  #active = true;
  #reducedMotion = false;
  #usingF16 = false;
  #nodes: readonly SlipstreamNodeRenderInput[] = [];
  #craft: SlipstreamCraftInput = {
    tier: 'none',
    speedMps: 0,
    boostActive: false,
  };

  readonly #uniforms = new Float32Array(CRAFT_SLIPSTREAM_UNIFORM_FLOATS);
  readonly #uniformsU32 = new Uint32Array(
    this.#uniforms.buffer,
    this.#uniforms.byteOffset,
    CRAFT_SLIPSTREAM_UNIFORM_FLOATS,
  );
  readonly #lastUploadedUniforms = new Uint32Array(CRAFT_SLIPSTREAM_UNIFORM_FLOATS);
  #hasUploadedUniforms = false;
  readonly #storage = new Float32Array(CRAFT_SLIPSTREAM_STORAGE_FLOATS);
  readonly #storageU32 = new Uint32Array(
    this.#storage.buffer,
    this.#storage.byteOffset,
    CRAFT_SLIPSTREAM_STORAGE_FLOATS,
  );
  readonly #lastUploadedStorage = new Uint32Array(CRAFT_SLIPSTREAM_STORAGE_FLOATS);
  #lastUploadedStorageFloats = -1;
  readonly #packResult: MutableCraftSlipstreamPackResult = { instances: 0, reason: 'empty' };
  readonly #colorAttachment: GPURenderPassColorAttachment = {
    view: undefined as unknown as GPUTextureView,
    loadOp: 'load',
    storeOp: 'store',
  };
  readonly #passDesc: GPURenderPassDescriptor;

  lastInstanceCount = 0;
  lastCoalesced = false;
  lastActive = false;
  lastSkipReason: CraftSlipstreamPassSkipReason = 'uninitialized';
  lastUsedF16 = false;
  lastUploadedBytes = 0;

  constructor() {
    this.#passDesc = {
      label: 'craft-slipstream',
      colorAttachments: [this.#colorAttachment],
    };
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

  setNodes(nodes: readonly SlipstreamNodeRenderInput[]): void {
    this.#nodes = Array.isArray(nodes) ? nodes : [];
  }

  setCraftState(craft: Readonly<SlipstreamCraftInput> | null | undefined): void {
    if (!craft || typeof craft !== 'object') return;
    this.#craft = {
      tier:
        craft.tier === 'suit' || craft.tier === 'flycycle' || craft.tier === 'ship'
          ? craft.tier
          : 'none',
      speedMps: Number.isFinite(craft.speedMps) ? craft.speedMps : 0,
      boostActive: Boolean(craft.boostActive),
    };
  }

  async init(device: GPUDevice, ring: RingSpec): Promise<void> {
    this.destroy();
    const token = ++this.#initToken;
    this.#ring = ring;

    const layout = device.createBindGroupLayout({
      label: 'craft-slipstream',
      entries: [
        { binding: 0, visibility: GPU_STAGE_VERTEX, buffer: { type: 'uniform' } },
        { binding: 1, visibility: GPU_STAGE_VERTEX, buffer: { type: 'uniform' } },
        { binding: 2, visibility: GPU_STAGE_VERTEX, buffer: { type: 'read-only-storage' } },
        {
          binding: 3,
          visibility: GPU_STAGE_VERTEX | GPU_STAGE_FRAGMENT,
          texture: { sampleType: 'depth' },
        },
      ],
    });
    const pipelineLayout = device.createPipelineLayout({ bindGroupLayouts: [layout] });
    const targets: GPUColorTargetState[] = [
      {
        format: SCENE_COLOR_FORMAT,
        blend: {
          color: { srcFactor: 'one', dstFactor: 'one', operation: 'add' },
          alpha: { srcFactor: 'zero', dstFactor: 'one', operation: 'add' },
        },
      },
    ];

    const compileVariant = async (
      useF16: boolean,
    ): Promise<{ depthless: GPURenderPipeline; readOnlyDepth: GPURenderPipeline } | null> => {
      const module = device.createShaderModule({
        label: useF16 ? 'craft-slipstream-f16' : 'craft-slipstream-f32',
        code: useF16 ? CRAFT_SLIPSTREAM_SHADER_F16_WGSL : CRAFT_SLIPSTREAM_SHADER_WGSL,
      });
      const depthlessDesc: GPURenderPipelineDescriptor = {
        label: 'craft-slipstream',
        layout: pipelineLayout,
        vertex: { module, entryPoint: 'vs' },
        fragment: {
          module,
          entryPoint: 'fs',
          constants: { CS_HW_DEPTH: 0 },
          targets,
        },
        primitive: { topology: 'triangle-strip', cullMode: 'none' },
      };
      const depthless = await compileSlipstreamPipeline(device, depthlessDesc);
      if (this.#initToken !== token) return null;

      const roDesc: GPURenderPipelineDescriptor = {
        ...depthlessDesc,
        label: 'craft-slipstream (ro-depth, hw-z)',
        fragment: {
          module,
          entryPoint: 'fs',
          constants: { CS_HW_DEPTH: 1 },
          targets,
        },
        depthStencil: {
          format: SCENE_DEPTH_FORMAT,
          depthWriteEnabled: false,
          depthCompare: 'greater-equal',
        },
      };
      const readOnlyDepth = await compileSlipstreamPipeline(device, roDesc);
      if (this.#initToken !== token) return null;
      return { depthless, readOnlyDepth };
    };

    const wantF16 = device.features?.has('shader-f16') === true;
    let usedF16 = wantF16;
    let compiled: { depthless: GPURenderPipeline; readOnlyDepth: GPURenderPipeline } | null = null;
    if (wantF16) {
      try {
        compiled = await compileVariant(true);
      } catch {
        if (this.#initToken !== token) return;
        usedF16 = false;
        compiled = await compileVariant(false);
      }
    } else {
      compiled = await compileVariant(false);
    }
    if (!compiled || this.#initToken !== token) return;

    let uniformBuffer: GPUBuffer | null = null;
    let storageBuffer: GPUBuffer | null = null;
    try {
      uniformBuffer = device.createBuffer({
        label: 'craft-slipstream-uniforms',
        size: CRAFT_SLIPSTREAM_UNIFORM_BYTES,
        usage: GPU_USAGE_UNIFORM | GPU_USAGE_COPY_DST,
      });
      storageBuffer = device.createBuffer({
        label: 'craft-slipstream-storage',
        size: CRAFT_SLIPSTREAM_STORAGE_BYTES,
        usage: GPU_USAGE_STORAGE | GPU_USAGE_COPY_DST,
      });
    } catch (err) {
      safeDestroy(uniformBuffer);
      safeDestroy(storageBuffer);
      this.destroy();
      throw err;
    }
    if (this.#initToken !== token) {
      safeDestroy(uniformBuffer);
      safeDestroy(storageBuffer);
      return;
    }

    this.#device = device;
    this.#layout = layout;
    this.#uniformBuffer = uniformBuffer;
    this.#storageBuffer = storageBuffer;
    this.#pipeline = compiled.depthless;
    this.#readOnlyDepthPipeline = compiled.readOnlyDepth;
    this.#usingF16 = usedF16;
    this.lastUsedF16 = usedF16;
    this.lastUploadedBytes = 0;
    this.#hasUploadedUniforms = false;
    this.#lastUploadedStorageFloats = -1;
  }

  setRing(ring: RingSpec): void {
    this.#ring = ring;
  }

  encode(ctx: FrameContext): void {
    this.lastInstanceCount = 0;
    this.lastCoalesced = false;
    this.lastActive = false;
    this.lastUploadedBytes = 0;
    this.lastUsedF16 = this.#usingF16;

    const device = this.#device;
    const layout = this.#layout;
    const pipeline = this.#pipeline;
    const uniformBuffer = this.#uniformBuffer;
    const storageBuffer = this.#storageBuffer;
    const ring = this.#ring;
    const hifi = ctx as HifiFrameContext;
    const shared = hifi?.sharedColorPass;
    const sharedPipe =
      pipeline && resolveSharedColorPipeline(shared, pipeline, this.#readOnlyDepthPipeline);
    if (
      !device ||
      !layout ||
      !pipeline ||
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

    const targets = hifi.targets;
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

    const packed = packCraftSlipstreamInto(
      this.#uniforms,
      this.#storage,
      this.#nodes,
      ring,
      ctx.view,
      this.#craft,
      ctx.timeS,
      this.#reducedMotion,
      this.#packResult,
    );
    if (packed.instances <= 0) {
      this.lastSkipReason = packed.reason;
      return;
    }

    if (
      !(shared && sharedPipe) &&
      (!ctx.colorView || !ctx.encoder || typeof ctx.encoder.beginRenderPass !== 'function')
    ) {
      this.lastSkipReason = 'uninitialized';
      return;
    }

    let uploadedBytes = 0;
    let uniformsDirty = !this.#hasUploadedUniforms;
    if (!uniformsDirty) {
      for (let i = 0; i < CRAFT_SLIPSTREAM_UNIFORM_FLOATS; i++) {
        if (this.#uniformsU32[i] !== this.#lastUploadedUniforms[i]) {
          uniformsDirty = true;
          break;
        }
      }
    }
    if (uniformsDirty) {
      device.queue.writeBuffer(uniformBuffer, 0, this.#uniforms);
      this.#lastUploadedUniforms.set(this.#uniformsU32);
      this.#hasUploadedUniforms = true;
      uploadedBytes += CRAFT_SLIPSTREAM_UNIFORM_BYTES;
    }

    const activeNodes = Math.max(0, Math.round(this.#uniforms[0] ?? 0));
    const storageFloats = activeNodes * CRAFT_SLIPSTREAM_FLOATS_PER_NODE;
    let storageDirty = storageFloats !== this.#lastUploadedStorageFloats;
    if (!storageDirty) {
      for (let i = 0; i < storageFloats; i++) {
        if (this.#storageU32[i] !== this.#lastUploadedStorage[i]) {
          storageDirty = true;
          break;
        }
      }
    }
    if (storageDirty && storageFloats > 0) {
      const storageBytes = storageFloats * 4;
      device.queue.writeBuffer(
        storageBuffer,
        0,
        this.#storage.buffer,
        this.#storage.byteOffset,
        storageBytes,
      );
      this.#lastUploadedStorage.set(this.#storageU32.subarray(0, storageFloats), 0);
      this.#lastUploadedStorageFloats = storageFloats;
      uploadedBytes += storageBytes;
    }
    this.lastUploadedBytes = uploadedBytes;

    if (
      !this.#bindGroup ||
      this.#boundFrameUniforms !== ctx.frameUniforms ||
      this.#boundDepthView !== ctx.depthView
    ) {
      this.#bindGroup = device.createBindGroup({
        label: 'craft-slipstream',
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
      applySharedColorViewport(shared.encoder, targetW, targetH, ctx.width, ctx.height);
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
      this.#colorAttachment.view = ctx.colorView as GPUTextureView;
      rp = ctx.encoder.beginRenderPass(this.#passDesc);
      applySharedColorViewport(rp, targetW, targetH, ctx.width, ctx.height);
      rp.setPipeline(pipeline);
      rp.setBindGroup(0, this.#bindGroup);
      rp.draw(4, packed.instances);
    } finally {
      try {
        rp?.end();
      } finally {
        this.#colorAttachment.view = undefined as unknown as GPUTextureView;
      }
    }
    this.lastInstanceCount = packed.instances;
    this.lastActive = true;
    this.lastSkipReason = 'ok';
  }

  destroy(): void {
    const uniformBuffer = this.#uniformBuffer;
    const storageBuffer = this.#storageBuffer;
    this.#initToken++;
    this.#uniformBuffer = null;
    this.#storageBuffer = null;
    this.#pipeline = null;
    this.#readOnlyDepthPipeline = null;
    this.#layout = null;
    this.#bindGroup = null;
    this.#boundFrameUniforms = null;
    this.#boundDepthView = null;
    this.#colorAttachment.view = undefined as unknown as GPUTextureView;
    this.#device = null;
    this.#usingF16 = false;
    this.#hasUploadedUniforms = false;
    this.#lastUploadedStorageFloats = -1;
    this.lastInstanceCount = 0;
    this.lastCoalesced = false;
    this.lastActive = false;
    this.lastSkipReason = 'uninitialized';
    this.lastUsedF16 = false;
    this.lastUploadedBytes = 0;
    safeDestroy(uniformBuffer);
    safeDestroy(storageBuffer);
  }
}

const createCraftSlipstreamPass: RenderPassFactory = () => new CraftSlipstreamPass();
export default createCraftSlipstreamPass;
