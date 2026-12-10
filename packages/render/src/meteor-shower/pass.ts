// Upper-atmosphere meteoroid entry streaks & ionized plasma trails in dusk/umbra sky
// (`?flags=meteor-shower`, order 350, Refs #736).
// Auto-discovered by `packages/render/src/frame/passes.ts` (`src/*/pass.ts`). Coalesces into
// `ctx.sharedColorPass`, reads `depthTex` for reversed-Z occlusion, allocates zero objects in
// `encode()`, and emits zero GPU work in bright noon, vacuum, dormant, or empty frames.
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
  READ_ONLY_DEPTH_STENCIL,
  resolveSharedColorPipeline,
} from '../frame/hifi-hooks.ts';
import { SCENE_COLOR_FORMAT } from '../frame/targets.ts';
import { CYLINDER_MATH_WGSL } from '../wgsl/cylinder.ts';
import { composeWgsl } from '../wgsl/index.ts';
import {
  METEOR_NODE_FLOATS,
  METEOR_SHOWER_FLAG,
  METEOR_SHOWER_HDR_CAP,
  METEOR_SHOWER_PASS_ORDER,
  METEOR_STORAGE_BYTES,
  METEOR_STORAGE_FLOATS,
  METEOR_UNIFORM_BYTES,
  METEOR_UNIFORM_FLOATS,
  METEOR_VERTICES_PER_INSTANCE,
  type MeteorSkipReason,
  type MeteorStreakInput,
  packMeteorShowerInto,
} from './meteors.ts';
import meteorsBodyWgsl from './meteors.wgsl?raw';

// Standard WebGPU bitflags so Node unit tests run without DOM/WebGPU globals.
const GPU_STAGE_VERTEX = 0x1;
const GPU_STAGE_FRAGMENT = 0x2;
const GPU_USAGE_COPY_DST = 0x08;
const GPU_USAGE_UNIFORM = 0x40;
const GPU_USAGE_STORAGE = 0x80;

const MS_F32_ALIASES = 'alias msf16 = f32;\nalias msvec3 = vec3<f32>;';
const MS_F16_ALIASES = 'enable f16;\nalias msf16 = f16;\nalias msvec3 = vec3<f16>;';

function createPipeline(
  device: GPUDevice,
  desc: GPURenderPipelineDescriptor,
): Promise<GPURenderPipeline> {
  if (typeof device.createRenderPipelineAsync === 'function') {
    return device.createRenderPipelineAsync(desc);
  }
  return Promise.resolve(device.createRenderPipeline(desc));
}

function safeDestroy(resource: { destroy(): void } | null | undefined): void {
  try {
    resource?.destroy();
  } catch {
    // Ignore device-lost / double-destroy errors during teardown.
  }
}

export const flag = METEOR_SHOWER_FLAG;
export { METEOR_SHOWER_HDR_CAP, METEOR_SHOWER_PASS_ORDER };

/** Composes WGSL for `MeteorShowerPass` (`shader-f16` packed color/varyings or `f32` fallback). */
export function buildMeteorShowerShaderWgsl(useF16 = false): string {
  return composeWgsl(
    useF16 ? MS_F16_ALIASES : MS_F32_ALIASES,
    FRAME_UNIFORMS_WGSL,
    CYLINDER_MATH_WGSL,
    meteorsBodyWgsl,
  );
}

export const METEOR_SHOWER_SHADER_WGSL = buildMeteorShowerShaderWgsl(false);
export const METEOR_SHOWER_SHADER_F16_WGSL = buildMeteorShowerShaderWgsl(true);

export type MeteorShowerPassSkipReason =
  | MeteorSkipReason
  | 'uninitialized'
  | 'inactive'
  | 'zero-viewport';

export class MeteorShowerPass implements RenderPass {
  readonly name = 'meteor-shower';
  readonly order = METEOR_SHOWER_PASS_ORDER;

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
  #daylight = 0;
  #nodes: readonly MeteorStreakInput[] = [];
  #usingF16 = false;

  readonly #uniforms = new Float32Array(METEOR_UNIFORM_FLOATS);
  readonly #uniformU32 = new Uint32Array(
    this.#uniforms.buffer,
    this.#uniforms.byteOffset,
    METEOR_UNIFORM_FLOATS,
  );
  readonly #lastUniformU32 = new Uint32Array(METEOR_UNIFORM_FLOATS);
  readonly #storage = new Float32Array(METEOR_STORAGE_FLOATS);
  readonly #storageU32 = new Uint32Array(
    this.#storage.buffer,
    this.#storage.byteOffset,
    METEOR_STORAGE_FLOATS,
  );
  readonly #lastStorageU32 = new Uint32Array(METEOR_STORAGE_FLOATS);
  #hasUploadedUniforms = false;
  #lastUploadedInstances = -1;
  readonly #colorAttachment: GPURenderPassColorAttachment = {
    view: undefined as unknown as GPUTextureView,
    loadOp: 'load',
    storeOp: 'store',
  };
  readonly #passDesc: GPURenderPassDescriptor;

  lastInstanceCount = 0;
  lastCoalesced = false;
  lastActive = false;
  lastUsedF16 = false;
  lastSkipReason: MeteorShowerPassSkipReason = 'uninitialized';
  /** Bytes uploaded via `writeBuffer` on the last frame (`0` on skip or steady-state dedup). */
  lastUploadedBytes = 0;

  constructor() {
    this.#passDesc = {
      label: 'meteor-shower',
      colorAttachments: [this.#colorAttachment],
    };
  }

  get active(): boolean {
    return this.#active;
  }

  get reducedMotion(): boolean {
    return this.#reducedMotion;
  }

  get usingF16(): boolean {
    return this.#usingF16;
  }

  setActive(active: boolean): void {
    this.#active = Boolean(active);
  }

  setReducedMotion(reduced: boolean): void {
    this.#reducedMotion = Boolean(reduced);
  }

  setDaylight(daylight: number): void {
    this.#daylight = Number.isFinite(daylight) ? Math.min(Math.max(daylight, 0), 1) : 0;
  }

  setNodes(nodes: readonly MeteorStreakInput[]): void {
    this.#nodes = Array.isArray(nodes) ? nodes : [];
  }

  async init(device: GPUDevice, ring: RingSpec): Promise<void> {
    this.destroy();
    const token = ++this.#initToken;
    this.#ring = ring;

    let uniformBuffer: GPUBuffer | null = null;
    let storageBuffer: GPUBuffer | null = null;
    try {
      const wantsF16 = device.features?.has('shader-f16') === true;
      const layout = device.createBindGroupLayout({
        label: 'meteor-shower',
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
      const compilePipe = async (desc: GPURenderPipelineDescriptor): Promise<GPURenderPipeline> => {
        if (typeof device.createRenderPipelineAsync === 'function') {
          try {
            return await createPipeline(device, desc);
          } catch (asyncErr) {
            if (this.#initToken !== token) throw asyncErr;
            if (typeof device.createRenderPipeline === 'function') {
              return device.createRenderPipeline(desc);
            }
            throw asyncErr;
          }
        }
        return device.createRenderPipeline(desc);
      };
      const buildPipelines = async (
        enableF16: boolean,
      ): Promise<{ depthless: GPURenderPipeline; readOnlyDepth: GPURenderPipeline } | null> => {
        const module = device.createShaderModule({
          label: enableF16 ? 'meteor-shower-f16' : 'meteor-shower-f32',
          code: buildMeteorShowerShaderWgsl(enableF16),
        });
        const pipelineDesc: GPURenderPipelineDescriptor = {
          label: 'meteor-shower',
          layout: pipelineLayout,
          vertex: { module, entryPoint: 'vs' },
          fragment: {
            module,
            entryPoint: 'fs',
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
        };

        const depthless = await compilePipe(pipelineDesc);
        if (this.#initToken !== token) return null;
        const roConstants = { MS_HW_DEPTH: 1 };
        const readOnlyDepth = await compilePipe({
          ...pipelineDesc,
          label: 'meteor-shower (ro-depth)',
          vertex: { ...pipelineDesc.vertex, constants: roConstants },
          fragment: pipelineDesc.fragment
            ? { ...pipelineDesc.fragment, constants: roConstants }
            : undefined,
          depthStencil: { ...READ_ONLY_DEPTH_STENCIL, depthCompare: 'greater-equal' },
        });
        if (this.#initToken !== token) return null;
        return { depthless, readOnlyDepth };
      };

      let useF16 = wantsF16;
      let built: { depthless: GPURenderPipeline; readOnlyDepth: GPURenderPipeline } | null;
      try {
        built = await buildPipelines(useF16);
      } catch (err) {
        if (!useF16 || this.#initToken !== token) throw err;
        useF16 = false;
        built = await buildPipelines(false);
      }
      if (!built || this.#initToken !== token) return;

      uniformBuffer = device.createBuffer({
        label: 'meteor-shower-uniforms',
        size: METEOR_UNIFORM_BYTES,
        usage: GPU_USAGE_UNIFORM | GPU_USAGE_COPY_DST,
      });
      storageBuffer = device.createBuffer({
        label: 'meteor-shower-storage',
        size: METEOR_STORAGE_BYTES,
        usage: GPU_USAGE_STORAGE | GPU_USAGE_COPY_DST,
      });
      if (this.#initToken !== token) {
        safeDestroy(uniformBuffer);
        safeDestroy(storageBuffer);
        return;
      }

      this.#device = device;
      this.#layout = layout;
      this.#uniformBuffer = uniformBuffer;
      this.#storageBuffer = storageBuffer;
      this.#pipeline = built.depthless;
      this.#readOnlyDepthPipeline = built.readOnlyDepth;
      this.#hasUploadedUniforms = false;
      this.#lastUploadedInstances = -1;
      this.lastUploadedBytes = 0;
      this.#usingF16 = useF16;
      this.lastUsedF16 = useF16;
    } catch (err) {
      safeDestroy(uniformBuffer);
      safeDestroy(storageBuffer);
      if (this.#initToken === token) {
        this.destroy();
      }
      throw err;
    }
  }

  setRing(ring: RingSpec): void {
    this.#ring = ring;
  }

  encode(ctx: FrameContext): void {
    this.lastInstanceCount = 0;
    this.lastCoalesced = false;
    this.lastActive = false;
    this.lastUploadedBytes = 0;

    const device = this.#device;
    const pipeline = this.#pipeline;
    const uniformBuffer = this.#uniformBuffer;
    const storageBuffer = this.#storageBuffer;
    const layout = this.#layout;
    const ring = ctx?.ring ?? this.#ring;
    const hifiCtx = ctx as HifiFrameContext;
    const shared = hifiCtx?.sharedColorPass;
    const sharedPipe = pipeline
      ? resolveSharedColorPipeline(shared, pipeline, this.#readOnlyDepthPipeline)
      : null;
    const canCoalesce = Boolean(shared?.encoder && sharedPipe);
    const hasStandalone = Boolean(
      ctx?.colorView && typeof ctx?.encoder?.beginRenderPass === 'function',
    );
    if (
      !device ||
      !pipeline ||
      !uniformBuffer ||
      !storageBuffer ||
      !layout ||
      !ring ||
      !ctx?.view ||
      !ctx.frameUniforms ||
      !ctx.depthView ||
      (!canCoalesce && !hasStandalone)
    ) {
      this.lastSkipReason = 'uninitialized';
      return;
    }

    if (!this.#active) {
      this.lastSkipReason = 'inactive';
      return;
    }

    const targets = hifiCtx.targets;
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

    const packed = packMeteorShowerInto(
      this.#uniforms,
      this.#storage,
      this.#nodes,
      ring,
      ctx.view,
      this.#daylight,
      ctx.timeS,
      this.#reducedMotion,
    );
    if (packed.instances <= 0) {
      this.lastSkipReason = packed.reason;
      return;
    }

    let uploaded = 0;
    let uniformDirty = !this.#hasUploadedUniforms;
    if (!uniformDirty) {
      for (let i = 0; i < METEOR_UNIFORM_FLOATS; i++) {
        if (this.#uniformU32[i] !== this.#lastUniformU32[i]) {
          uniformDirty = true;
          break;
        }
      }
    }
    if (uniformDirty) {
      device.queue.writeBuffer(uniformBuffer, 0, this.#uniforms);
      this.#lastUniformU32.set(this.#uniformU32);
      this.#hasUploadedUniforms = true;
      uploaded += METEOR_UNIFORM_BYTES;
    }

    const activeFloats = packed.instances * METEOR_NODE_FLOATS;
    let storageDirty = this.#lastUploadedInstances !== packed.instances;
    if (!storageDirty) {
      for (let i = 0; i < activeFloats; i++) {
        if (this.#storageU32[i] !== this.#lastStorageU32[i]) {
          storageDirty = true;
          break;
        }
      }
    }
    if (storageDirty) {
      device.queue.writeBuffer(storageBuffer, 0, this.#storage, 0, activeFloats);
      for (let i = 0; i < activeFloats; i++) {
        this.#lastStorageU32[i] = this.#storageU32[i] ?? 0;
      }
      this.#lastUploadedInstances = packed.instances;
      uploaded += activeFloats * 4;
    }
    this.lastUploadedBytes = uploaded;

    if (
      !this.#bindGroup ||
      this.#boundFrameUniforms !== ctx.frameUniforms ||
      this.#boundDepthView !== ctx.depthView
    ) {
      this.#bindGroup = device.createBindGroup({
        label: 'meteor-shower',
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

    if (canCoalesce && shared && sharedPipe) {
      applySharedColorViewport(shared.encoder, targetW, targetH, ctx.width, ctx.height);
      shared.encoder.setPipeline(sharedPipe);
      shared.encoder.setBindGroup(0, this.#bindGroup);
      shared.encoder.draw(METEOR_VERTICES_PER_INSTANCE, packed.instances);
      this.lastInstanceCount = packed.instances;
      this.lastCoalesced = true;
      this.lastActive = true;
      this.lastSkipReason = 'ok';
      return;
    }

    let rp: GPURenderPassEncoder | null = null;
    try {
      this.#colorAttachment.view = ctx.colorView;
      rp = ctx.encoder.beginRenderPass(this.#passDesc);
      applySharedColorViewport(rp, targetW, targetH, ctx.width, ctx.height);
      rp.setPipeline(pipeline);
      rp.setBindGroup(0, this.#bindGroup);
      rp.draw(METEOR_VERTICES_PER_INSTANCE, packed.instances);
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
    this.lastInstanceCount = 0;
    this.lastCoalesced = false;
    this.lastActive = false;
    this.lastUsedF16 = false;
    this.lastSkipReason = 'uninitialized';
    this.#hasUploadedUniforms = false;
    this.#lastUploadedInstances = -1;
    this.lastUploadedBytes = 0;
    safeDestroy(uniformBuffer);
    safeDestroy(storageBuffer);
  }
}

const createMeteorShowerPass: RenderPassFactory = () => new MeteorShowerPass();
export default createMeteorShowerPass;
