// Procedural Shoreline Breaking Surf & Sunlit Sea-Spray Mist render pass
// (`?flags=coastal-surf`, order 284). Auto-discovered by `packages/render/src/frame/passes.ts`.
// Uses hardware reversed-Z depth testing (`depthCompare: 'greater-equal'`, `depthWriteEnabled:
// false`, never sampling writable depth), coalesces cleanly into `ctx.sharedColorPass` when
// `shared?.hasDepth` is true, supports `shader-f16` + `f32`, allocates zero heap objects in
// `encode()`, excludes O'Neill Option B window strips (`bands >= 2`), and fast-skips dry inland,
// deep ocean, airless, wrecked, or high-altitude frames with 0 GPU work.
import {
  FRAME_UNIFORMS_WGSL,
  type FrameContext,
  type RenderPass,
  type RenderPassFactory,
  type RingSpec,
} from '@arcward/core';
import { applySharedColorViewport, type HifiFrameContext } from '../frame/hifi-hooks.ts';
import { SCENE_COLOR_FORMAT, SCENE_DEPTH_FORMAT } from '../frame/targets.ts';
import { CYLINDER_LIGHT_SOURCES_FLAG } from '../sky/cylinder-sources.ts';
import { syntheticHeightRaw } from '../terrain/synthetic.ts';
import { CYLINDER_MATH_WGSL } from '../wgsl/cylinder.ts';
import coastalSurfBodyWgsl from './coastal-surf.wgsl?raw';
import {
  COASTAL_SURF_FLAG,
  COASTAL_SURF_HDR_CAP,
  COASTAL_SURF_INSTANCE_BYTES,
  COASTAL_SURF_PASS_ORDER,
  COASTAL_SURF_STORAGE_BYTES,
  COASTAL_SURF_UNIFORM_BYTES,
  type CoastalHeightSampler,
  type CoastalSurfDebugOverride,
  type CoastalSurfSkipReason,
  createCoastalSurfScratch,
  packCoastalSurfInto,
} from './placement.ts';

// Standard WebGPU bitflags so Node unit tests run without DOM/WebGPU globals.
const GPU_STAGE_VERTEX = 0x1;
const GPU_STAGE_FRAGMENT = 0x2;
const GPU_USAGE_COPY_DST = 0x08;
const GPU_USAGE_UNIFORM = 0x40;
const GPU_USAGE_STORAGE = 0x80;

const CS_F32_ALIASES = [
  'alias csf16 = f32;',
  'alias csvec2 = vec2<f32>;',
  'alias csvec3 = vec3<f32>;',
  'alias csvec4 = vec4<f32>;',
].join('\n');

const CS_F16_ALIASES = [
  'enable f16;',
  'alias csf16 = f16;',
  'alias csvec2 = vec2<f16>;',
  'alias csvec3 = vec3<f16>;',
  'alias csvec4 = vec4<f16>;',
].join('\n');

function safeDestroy(resource: { destroy(): void } | null | undefined): void {
  try {
    resource?.destroy();
  } catch {
    // Ignore device-lost / double-destroy errors during teardown.
  }
}

export const flag = COASTAL_SURF_FLAG;
export { COASTAL_SURF_HDR_CAP, COASTAL_SURF_PASS_ORDER };

export function deviceHasShaderF16(device: GPUDevice | null | undefined): boolean {
  const features = device?.features;
  return Boolean(features && typeof features.has === 'function' && features.has('shader-f16'));
}

/** Composes WGSL for `CoastalSurfPass`, enabling `shader-f16` packed varyings when supported. */
export function composeCoastalSurfWgsl(useF16: boolean): string {
  const aliases = useF16 ? CS_F16_ALIASES : CS_F32_ALIASES;
  return `${aliases}\n${FRAME_UNIFORMS_WGSL}\n${CYLINDER_MATH_WGSL}\n${coastalSurfBodyWgsl}`;
}

export const COASTAL_SURF_SHADER_WGSL = composeCoastalSurfWgsl(false);
export const COASTAL_SURF_SHADER_F16_WGSL = composeCoastalSurfWgsl(true);

export interface CoastalSurfPassOptions {
  readonly reducedMotion?: boolean;
  readonly heightSampler?: CoastalHeightSampler;
}

export class CoastalSurfPass implements RenderPass {
  /** `?flags=cylinder-light-sources`: a closed cylinder's light comes from its own sources (`frameLightAtInto`), as the frame light does. */
  #cylinderSources = false;

  /** Called by the Renderer with the page flags each time the pass is mounted, before its first `encode`. */
  setRenderFlags(flags: ReadonlySet<string>): void {
    this.#cylinderSources = flags.has(CYLINDER_LIGHT_SOURCES_FLAG);
  }

  readonly name = 'coastal-surf';
  readonly order = COASTAL_SURF_PASS_ORDER;

  #initToken = 0;
  #device: GPUDevice | null = null;
  #pipeline: GPURenderPipeline | null = null;
  #layout: GPUBindGroupLayout | null = null;
  #uniformBuffer: GPUBuffer | null = null;
  #storageBuffer: GPUBuffer | null = null;
  #bindGroup: GPUBindGroup | null = null;
  #boundFrameUniforms: GPUBuffer | null = null;
  #ring: RingSpec | null = null;

  #active = true;
  #reducedMotion: boolean;
  #useF16 = false;
  #heightSampler: CoastalHeightSampler;
  #override: CoastalSurfDebugOverride | null = null;

  readonly #scratch = createCoastalSurfScratch();
  readonly #uniformsU32 = new Uint32Array(
    this.#scratch.uniforms.buffer,
    this.#scratch.uniforms.byteOffset,
    COASTAL_SURF_UNIFORM_BYTES >> 2,
  );
  readonly #lastUniformsU32 = new Uint32Array(COASTAL_SURF_UNIFORM_BYTES >> 2);
  #hasUploadedUniforms = false;
  readonly #instancesU32 = new Uint32Array(
    this.#scratch.instances.buffer,
    this.#scratch.instances.byteOffset,
    COASTAL_SURF_STORAGE_BYTES >> 2,
  );
  readonly #lastInstancesU32 = new Uint32Array(COASTAL_SURF_STORAGE_BYTES >> 2);
  #lastUploadedInstanceCount = -1;
  readonly #packResult = {
    skip: true,
    reason: 'uninitialized' as CoastalSurfSkipReason,
    instanceCount: 0,
    anchorCount: 0,
    cacheHit: false,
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
  lastInstanceCount = 0;
  lastAnchorCount = 0;
  lastCoalesced = false;
  lastCacheHit = false;
  lastUsedF16 = false;
  lastUploadedBytes = 0;
  lastSkipReason: CoastalSurfSkipReason = 'uninitialized';

  constructor(opts: CoastalSurfPassOptions = {}) {
    this.#reducedMotion = Boolean(opts.reducedMotion);
    this.#heightSampler = opts.heightSampler ?? syntheticHeightRaw;
    this.#passDesc = {
      label: 'coastal-surf',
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

  get useF16(): boolean {
    return this.#useF16;
  }

  get usingF16(): boolean {
    return this.#useF16;
  }

  setActive(active: boolean): void {
    this.#active = Boolean(active);
  }

  setReducedMotion(reduced: boolean): void {
    this.#reducedMotion = Boolean(reduced);
  }

  setHeightSampler(sampler: CoastalHeightSampler | null | undefined): void {
    this.#heightSampler = sampler ?? syntheticHeightRaw;
    this.#scratch.cacheValid = false;
  }

  setDebugOverride(override: CoastalSurfDebugOverride | null): void {
    this.#override = override;
  }

  async init(device: GPUDevice, ring: RingSpec): Promise<void> {
    this.destroy();
    const token = ++this.#initToken;
    this.#ring = ring;
    const useF16 = deviceHasShaderF16(device);

    const module = device.createShaderModule({
      label: useF16 ? 'coastal-surf-f16' : 'coastal-surf',
      code: composeCoastalSurfWgsl(useF16),
    });
    const layout = device.createBindGroupLayout({
      label: 'coastal-surf',
      entries: [
        { binding: 0, visibility: GPU_STAGE_VERTEX, buffer: { type: 'uniform' } },
        {
          binding: 1,
          visibility: GPU_STAGE_VERTEX | GPU_STAGE_FRAGMENT,
          buffer: { type: 'uniform' },
        },
        { binding: 2, visibility: GPU_STAGE_VERTEX, buffer: { type: 'read-only-storage' } },
      ],
    });
    const pipeline = await device.createRenderPipelineAsync({
      label: 'coastal-surf',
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
                srcFactor: 'src-alpha',
                dstFactor: 'one-minus-src-alpha',
                operation: 'add',
              },
              alpha: { srcFactor: 'zero', dstFactor: 'one', operation: 'add' },
            },
          },
        ],
      },
      primitive: { topology: 'triangle-strip', cullMode: 'none' },
      depthStencil: {
        format: SCENE_DEPTH_FORMAT,
        depthWriteEnabled: false,
        depthCompare: 'greater-equal',
      },
    });
    if (this.#initToken !== token) return;

    let uniformBuffer: GPUBuffer | null = null;
    let storageBuffer: GPUBuffer | null = null;
    try {
      uniformBuffer = device.createBuffer({
        label: 'coastal-surf-uniforms',
        size: COASTAL_SURF_UNIFORM_BYTES,
        usage: GPU_USAGE_UNIFORM | GPU_USAGE_COPY_DST,
      });
      storageBuffer = device.createBuffer({
        label: 'coastal-surf-storage',
        size: COASTAL_SURF_STORAGE_BYTES,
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
    this.#pipeline = pipeline;
    this.#uniformBuffer = uniformBuffer;
    this.#storageBuffer = storageBuffer;
    this.#useF16 = useF16;
    this.#hasUploadedUniforms = false;
    this.#lastUploadedInstanceCount = -1;
    this.lastUploadedBytes = 0;
  }

  setRing(ring: RingSpec): void {
    this.#ring = ring;
    this.#scratch.cacheValid = false;
  }

  encode(ctx: FrameContext): void {
    this.lastDrawCalls = 0;
    this.lastInstanceCount = 0;
    this.lastAnchorCount = 0;
    this.lastCoalesced = false;
    this.lastCacheHit = false;
    this.lastUsedF16 = false;
    this.lastUploadedBytes = 0;

    const device = this.#device;
    const pipeline = this.#pipeline;
    const layout = this.#layout;
    const uniformBuffer = this.#uniformBuffer;
    const storageBuffer = this.#storageBuffer;
    const ring = ctx?.ring ?? this.#ring;
    if (
      !device ||
      !pipeline ||
      !layout ||
      !uniformBuffer ||
      !storageBuffer ||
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

    const packed = packCoastalSurfInto(
      ring,
      ctx.view,
      ctx.timeS,
      this.#reducedMotion,
      this.#heightSampler,
      this.#override,
      this.#scratch,
      this.#packResult,
      this.#cylinderSources,
    );
    this.lastAnchorCount = packed.anchorCount;
    this.lastCacheHit = packed.cacheHit;
    if (packed.skip || packed.instanceCount <= 0) {
      this.lastSkipReason = packed.reason;
      return;
    }

    const shared = (ctx as HifiFrameContext).sharedColorPass;
    const canCoalesce = Boolean(shared?.encoder && shared.hasDepth);
    if (!canCoalesce && typeof ctx.encoder.beginRenderPass !== 'function') {
      this.lastSkipReason = 'uninitialized';
      return;
    }

    let uploadedBytes = 0;
    let uniformsDirty = !this.#hasUploadedUniforms;
    if (!uniformsDirty) {
      for (let i = 0; i < this.#uniformsU32.length; i++) {
        if (this.#uniformsU32[i] !== this.#lastUniformsU32[i]) {
          uniformsDirty = true;
          break;
        }
      }
    }
    if (uniformsDirty) {
      device.queue.writeBuffer(uniformBuffer, 0, this.#scratch.uniforms);
      this.#lastUniformsU32.set(this.#uniformsU32);
      this.#hasUploadedUniforms = true;
      uploadedBytes += COASTAL_SURF_UNIFORM_BYTES;
    }

    const instBytes = packed.instanceCount * COASTAL_SURF_INSTANCE_BYTES;
    const instWords = instBytes >> 2;
    let instancesDirty = this.#lastUploadedInstanceCount !== packed.instanceCount;
    if (!instancesDirty) {
      for (let i = 0; i < instWords; i++) {
        if (this.#instancesU32[i] !== this.#lastInstancesU32[i]) {
          instancesDirty = true;
          break;
        }
      }
    }
    if (instancesDirty) {
      device.queue.writeBuffer(
        storageBuffer,
        0,
        this.#scratch.instances.buffer,
        this.#scratch.instances.byteOffset,
        instBytes,
      );
      for (let i = 0; i < instWords; i++) {
        this.#lastInstancesU32[i] = this.#instancesU32[i] ?? 0;
      }
      this.#lastUploadedInstanceCount = packed.instanceCount;
      uploadedBytes += instBytes;
    }
    this.lastUploadedBytes = uploadedBytes;

    if (!this.#bindGroup || this.#boundFrameUniforms !== ctx.frameUniforms) {
      this.#bindGroup = device.createBindGroup({
        label: 'coastal-surf',
        layout,
        entries: [
          { binding: 0, resource: { buffer: ctx.frameUniforms } },
          { binding: 1, resource: { buffer: uniformBuffer } },
          { binding: 2, resource: { buffer: storageBuffer } },
        ],
      });
      this.#boundFrameUniforms = ctx.frameUniforms;
    }

    if (canCoalesce && shared?.encoder) {
      applySharedColorViewport(shared.encoder, targetW, targetH, ctx.width, ctx.height);
      shared.encoder.setPipeline(pipeline);
      shared.encoder.setBindGroup(0, this.#bindGroup);
      shared.encoder.draw(4, packed.instanceCount);
      this.lastDrawCalls = 1;
      this.lastInstanceCount = packed.instanceCount;
      this.lastCoalesced = true;
      this.lastUsedF16 = this.#useF16;
      this.lastSkipReason = 'ok';
      return;
    }

    let rp: GPURenderPassEncoder | null = null;
    try {
      this.#color.view = ctx.colorView;
      this.#depth.view = ctx.depthView;
      rp = ctx.encoder.beginRenderPass(this.#passDesc);
      applySharedColorViewport(rp, targetW, targetH, ctx.width, ctx.height);
      rp.setPipeline(pipeline);
      rp.setBindGroup(0, this.#bindGroup);
      rp.draw(4, packed.instanceCount);
    } finally {
      try {
        rp?.end();
      } finally {
        this.#color.view = undefined as unknown as GPUTextureView;
        this.#depth.view = undefined as unknown as GPUTextureView;
      }
    }

    this.lastDrawCalls = 1;
    this.lastInstanceCount = packed.instanceCount;
    this.lastUsedF16 = this.#useF16;
    this.lastSkipReason = 'ok';
  }

  destroy(): void {
    const uniformBuffer = this.#uniformBuffer;
    const storageBuffer = this.#storageBuffer;
    this.#initToken++;
    this.#uniformBuffer = null;
    this.#storageBuffer = null;
    this.#pipeline = null;
    this.#layout = null;
    this.#bindGroup = null;
    this.#boundFrameUniforms = null;
    this.#color.view = undefined as unknown as GPUTextureView;
    this.#depth.view = undefined as unknown as GPUTextureView;
    this.#device = null;
    this.#useF16 = false;
    this.#scratch.cacheValid = false;
    this.#hasUploadedUniforms = false;
    this.#lastUploadedInstanceCount = -1;
    this.lastDrawCalls = 0;
    this.lastInstanceCount = 0;
    this.lastAnchorCount = 0;
    this.lastCoalesced = false;
    this.lastCacheHit = false;
    this.lastUsedF16 = false;
    this.lastUploadedBytes = 0;
    this.lastSkipReason = 'uninitialized';
    safeDestroy(uniformBuffer);
    safeDestroy(storageBuffer);
  }
}

export function createCoastalSurfPass(opts?: CoastalSurfPassOptions): CoastalSurfPass {
  return new CoastalSurfPass(opts);
}

const _factoryCheck: RenderPassFactory = createCoastalSurfPass;
void _factoryCheck;
export default createCoastalSurfPass;
