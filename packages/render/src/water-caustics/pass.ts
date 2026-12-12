// Shallow-Lagoon Sunlit Caustic Lattice Shimmer render pass (`?flags=water-caustics`, order 283).
// Auto-discovered by `packages/render/src/frame/passes.ts`.
// Uses hardware reversed-Z depth testing (`depthCompare: 'greater-equal'`, `depthWriteEnabled:
// false`, never sampling writable depth), coalesces into depth-attached `ctx.sharedColorPass`
// with HiFi-TAA-safe `applySharedColorViewport`, enables `shader-f16` automatically with `f32`
// fallback, allocates zero heap objects in `encode()`, excludes O'Neill Option B window strips
// (`bands >= 2`), and fast-skips dry land, deep ocean, airless, wrecked, night, or high-altitude
// frames with 0 GPU work.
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
import { CYLINDER_MATH_WGSL, composeWgsl } from '../wgsl/index.ts';
import {
  createWaterCausticsScratch,
  packWaterCausticsInto,
  WATER_CAUSTICS_FLAG,
  WATER_CAUSTICS_INSTANCE_BYTES,
  WATER_CAUSTICS_INSTANCE_FLOATS,
  WATER_CAUSTICS_PASS_ORDER,
  WATER_CAUSTICS_STORAGE_BYTES,
  WATER_CAUSTICS_STORAGE_FLOATS,
  WATER_CAUSTICS_UNIFORM_BYTES,
  WATER_CAUSTICS_UNIFORM_FLOATS,
  type WaterCausticsDebugOverride,
  type WaterCausticsHeightSampler,
  type WaterCausticsSkipReason,
} from './placement.ts';
import waterCausticsBodyWgsl from './water-caustics.wgsl?raw';

// Standard WebGPU bitflags so Node unit tests run without DOM/WebGPU globals.
const GPU_STAGE_VERTEX = 0x1;
const GPU_STAGE_FRAGMENT = 0x2;
const GPU_USAGE_COPY_DST = 0x08;
const GPU_USAGE_UNIFORM = 0x40;
const GPU_USAGE_STORAGE = 0x80;

const WC_F32_ALIASES = [
  'alias wcf16 = f32;',
  'alias wcvec2 = vec2<f32>;',
  'alias wcvec3 = vec3<f32>;',
  'alias wcvec4 = vec4<f32>;',
].join('\n');

const WC_F16_ALIASES = [
  'enable f16;',
  'alias wcf16 = f16;',
  'alias wcvec2 = vec2<f16>;',
  'alias wcvec3 = vec3<f16>;',
  'alias wcvec4 = vec4<f16>;',
].join('\n');

function safeDestroy(resource: { destroy(): void } | null | undefined): void {
  try {
    resource?.destroy();
  } catch {
    // Ignore device-lost / double-destroy errors during teardown.
  }
}

/** Composes WGSL for `WaterCausticsPass`, enabling `shader-f16` packed varyings when supported. */
export function buildWaterCausticsShaderWgsl(useF16 = false): string {
  return composeWgsl(
    useF16 ? WC_F16_ALIASES : WC_F32_ALIASES,
    FRAME_UNIFORMS_WGSL,
    CYLINDER_MATH_WGSL,
    waterCausticsBodyWgsl,
  );
}

export const flag = WATER_CAUSTICS_FLAG;
export { WATER_CAUSTICS_PASS_ORDER };
export const WATER_CAUSTICS_SHADER_WGSL = buildWaterCausticsShaderWgsl(false);
export const WATER_CAUSTICS_SHADER_F16_WGSL = buildWaterCausticsShaderWgsl(true);

export interface WaterCausticsPassOptions {
  readonly reducedMotion?: boolean;
  readonly heightSampler?: WaterCausticsHeightSampler;
}

export class WaterCausticsPass implements RenderPass {
  /** `?flags=cylinder-light-sources`: a closed cylinder's light comes from its own sources (`frameLightAtInto`), as the frame light does. */
  #cylinderSources = false;

  /** Called by the Renderer with the page flags each time the pass is mounted, before its first `encode`. */
  setRenderFlags(flags: ReadonlySet<string>): void {
    this.#cylinderSources = flags.has(CYLINDER_LIGHT_SOURCES_FLAG);
  }

  readonly name = 'water-caustics';
  readonly order = WATER_CAUSTICS_PASS_ORDER;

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
  #usedF16 = false;
  #heightSampler: WaterCausticsHeightSampler;
  #override: WaterCausticsDebugOverride | null = null;

  readonly #scratch = createWaterCausticsScratch();
  readonly #uniformWords = new Uint32Array(
    this.#scratch.uniforms.buffer,
    this.#scratch.uniforms.byteOffset,
    WATER_CAUSTICS_UNIFORM_FLOATS,
  );
  readonly #uploadedUniformWords = new Uint32Array(WATER_CAUSTICS_UNIFORM_FLOATS);
  #hasUploadedUniforms = false;
  readonly #instanceWords = new Uint32Array(
    this.#scratch.instances.buffer,
    this.#scratch.instances.byteOffset,
    WATER_CAUSTICS_STORAGE_FLOATS,
  );
  readonly #uploadedInstanceWords = new Uint32Array(WATER_CAUSTICS_STORAGE_FLOATS);
  #uploadedPatchCount = -1;
  readonly #packResult = {
    skip: true,
    reason: 'uninitialized' as WaterCausticsSkipReason,
    patchCount: 0,
    strength: 0,
    cacheHit: false,
    probes: 0,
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
  lastPatchCount = 0;
  lastCoalesced = false;
  lastCacheHit = false;
  lastProbes = 0;
  lastStrength = 0;
  lastUploadedBytes = 0;
  lastSkipReason: WaterCausticsSkipReason = 'uninitialized';

  constructor(opts: WaterCausticsPassOptions = {}) {
    this.#reducedMotion = Boolean(opts.reducedMotion);
    this.#heightSampler = opts.heightSampler ?? syntheticHeightRaw;
    this.#passDesc = {
      label: 'water-caustics',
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

  get usingF16(): boolean {
    return this.#usedF16;
  }

  setActive(active: boolean): void {
    this.#active = Boolean(active);
  }

  setReducedMotion(reduced: boolean): void {
    this.#reducedMotion = Boolean(reduced);
  }

  setHeightSampler(sampler: WaterCausticsHeightSampler | null | undefined): void {
    this.#heightSampler = sampler ?? syntheticHeightRaw;
    this.#scratch.hasCache = false;
  }

  setDebugOverride(override: WaterCausticsDebugOverride | null): void {
    this.#override =
      override && typeof override === 'object' && !Array.isArray(override) ? override : null;
  }

  async init(device: GPUDevice, ring: RingSpec): Promise<void> {
    this.destroy();
    const token = ++this.#initToken;
    this.#ring = ring;
    this.#scratch.hasCache = false;

    const wantsF16 = Boolean(device.features?.has?.('shader-f16'));

    const layout = device.createBindGroupLayout({
      label: 'water-caustics',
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
    const pipelineLayout = device.createPipelineLayout({ bindGroupLayouts: [layout] });

    const compilePipeline = async (useF16: boolean): Promise<GPURenderPipeline> => {
      const module = device.createShaderModule({
        label: useF16 ? 'water-caustics-f16' : 'water-caustics-f32',
        code: useF16 ? WATER_CAUSTICS_SHADER_F16_WGSL : WATER_CAUSTICS_SHADER_WGSL,
      });
      const desc: GPURenderPipelineDescriptor = {
        label: useF16 ? 'water-caustics-f16' : 'water-caustics',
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
        depthStencil: {
          format: SCENE_DEPTH_FORMAT,
          depthWriteEnabled: false,
          depthCompare: 'greater-equal',
        },
        primitive: { topology: 'triangle-list', cullMode: 'none' },
      };
      return typeof device.createRenderPipelineAsync === 'function'
        ? await device.createRenderPipelineAsync(desc)
        : device.createRenderPipeline(desc);
    };

    let useF16 = wantsF16;
    let pipeline: GPURenderPipeline;
    if (wantsF16) {
      try {
        pipeline = await compilePipeline(true);
      } catch (err) {
        if (this.#initToken !== token) return;
        useF16 = false;
        pipeline = await compilePipeline(false);
        void err;
      }
    } else {
      pipeline = await compilePipeline(false);
    }

    if (this.#initToken !== token) return;

    let uniformBuffer: GPUBuffer | null = null;
    let storageBuffer: GPUBuffer | null = null;
    try {
      uniformBuffer = device.createBuffer({
        label: 'water-caustics-uniforms',
        size: WATER_CAUSTICS_UNIFORM_BYTES,
        usage: GPU_USAGE_UNIFORM | GPU_USAGE_COPY_DST,
      });
      storageBuffer = device.createBuffer({
        label: 'water-caustics-instances',
        size: WATER_CAUSTICS_STORAGE_BYTES,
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
    this.#usedF16 = useF16;
    this.#hasUploadedUniforms = false;
    this.#uploadedPatchCount = -1;
    this.lastUploadedBytes = 0;
  }

  setRing(ring: RingSpec): void {
    if (!ring || typeof ring !== 'object' || Array.isArray(ring)) return;
    this.#ring = ring;
    this.#scratch.hasCache = false;
  }

  encode(ctx: FrameContext): void {
    this.lastDrawCalls = 0;
    this.lastPatchCount = 0;
    this.lastCoalesced = false;
    this.lastCacheHit = false;
    this.lastProbes = 0;
    this.lastStrength = 0;
    this.lastUploadedBytes = 0;

    const device = this.#device;
    const pipeline = this.#pipeline;
    const uniformBuffer = this.#uniformBuffer;
    const storageBuffer = this.#storageBuffer;
    const ring = this.#ring;
    if (
      !device ||
      !pipeline ||
      !this.#layout ||
      !uniformBuffer ||
      !storageBuffer ||
      !ring ||
      !ctx?.view ||
      !ctx.frameUniforms
    ) {
      this.lastSkipReason = 'uninitialized';
      return;
    }

    const shared = (ctx as HifiFrameContext).sharedColorPass;
    const canCoalesce = Boolean(shared?.encoder && (shared.hasDepth || shared.hasReadOnlyDepth));
    if (
      !canCoalesce &&
      (!ctx.colorView ||
        !ctx.depthView ||
        !ctx.encoder ||
        typeof ctx.encoder.beginRenderPass !== 'function')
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

    const packed = packWaterCausticsInto(
      this.#scratch,
      ring,
      ctx.view,
      ctx.timeS,
      this.#reducedMotion,
      this.#heightSampler,
      this.#override,
      this.#packResult,
      this.#cylinderSources,
    );
    this.lastCacheHit = packed.cacheHit;
    this.lastProbes = packed.probes;

    if (packed.skip || packed.patchCount <= 0) {
      this.lastSkipReason = packed.reason;
      return;
    }

    let uniformChanged = !this.#hasUploadedUniforms;
    if (!uniformChanged) {
      for (let i = 0; i < WATER_CAUSTICS_UNIFORM_FLOATS; i++) {
        if (this.#uniformWords[i] !== this.#uploadedUniformWords[i]) {
          uniformChanged = true;
          break;
        }
      }
    }
    if (uniformChanged) {
      this.#uploadedUniformWords.set(this.#uniformWords);
      this.#hasUploadedUniforms = true;
      device.queue.writeBuffer(uniformBuffer, 0, this.#scratch.uniforms);
      this.lastUploadedBytes += WATER_CAUSTICS_UNIFORM_BYTES;
    }

    const instWordCount = packed.patchCount * WATER_CAUSTICS_INSTANCE_FLOATS;
    let instChanged = this.#uploadedPatchCount !== packed.patchCount;
    if (!instChanged) {
      for (let i = 0; i < instWordCount; i++) {
        if (this.#instanceWords[i] !== this.#uploadedInstanceWords[i]) {
          instChanged = true;
          break;
        }
      }
    }
    if (instChanged) {
      for (let i = 0; i < instWordCount; i++) {
        this.#uploadedInstanceWords[i] = this.#instanceWords[i] as number;
      }
      this.#uploadedPatchCount = packed.patchCount;
      const instBytes = packed.patchCount * WATER_CAUSTICS_INSTANCE_BYTES;
      device.queue.writeBuffer(storageBuffer, 0, this.#scratch.instances.buffer, 0, instBytes);
      this.lastUploadedBytes += instBytes;
    }

    if (!this.#bindGroup || this.#boundFrameUniforms !== ctx.frameUniforms) {
      this.#bindGroup = device.createBindGroup({
        label: 'water-caustics',
        layout: this.#layout,
        entries: [
          { binding: 0, resource: { buffer: ctx.frameUniforms } },
          { binding: 1, resource: { buffer: uniformBuffer } },
          { binding: 2, resource: { buffer: storageBuffer } },
        ],
      });
      this.#boundFrameUniforms = ctx.frameUniforms;
    }

    if (canCoalesce && shared) {
      applySharedColorViewport(
        shared.encoder,
        targets?.internalWidth,
        targets?.internalHeight,
        ctx.width,
        ctx.height,
      );
      shared.encoder.setPipeline(pipeline);
      shared.encoder.setBindGroup(0, this.#bindGroup);
      shared.encoder.draw(6, packed.patchCount);
      this.lastDrawCalls = 1;
      this.lastPatchCount = packed.patchCount;
      this.lastCoalesced = true;
      this.lastStrength = packed.strength;
      this.lastSkipReason = 'ok';
      return;
    }

    let rp: GPURenderPassEncoder | null = null;
    try {
      this.#color.view = ctx.colorView;
      this.#depth.view = ctx.depthView;
      rp = ctx.encoder.beginRenderPass(this.#passDesc);
      applySharedColorViewport(
        rp,
        targets?.internalWidth,
        targets?.internalHeight,
        ctx.width,
        ctx.height,
      );
      rp.setPipeline(pipeline);
      rp.setBindGroup(0, this.#bindGroup);
      rp.draw(6, packed.patchCount);
    } finally {
      try {
        rp?.end();
      } finally {
        this.#color.view = undefined as unknown as GPUTextureView;
        this.#depth.view = undefined as unknown as GPUTextureView;
      }
    }

    this.lastDrawCalls = 1;
    this.lastPatchCount = packed.patchCount;
    this.lastStrength = packed.strength;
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
    this.#usedF16 = false;
    this.#hasUploadedUniforms = false;
    this.#uploadedPatchCount = -1;
    this.#scratch.hasCache = false;
    this.lastDrawCalls = 0;
    this.lastPatchCount = 0;
    this.lastCoalesced = false;
    this.lastCacheHit = false;
    this.lastProbes = 0;
    this.lastStrength = 0;
    this.lastUploadedBytes = 0;
    this.lastSkipReason = 'uninitialized';
    safeDestroy(uniformBuffer);
    safeDestroy(storageBuffer);
  }
}

const createWaterCausticsPass: RenderPassFactory = () => new WaterCausticsPass();
export default createWaterCausticsPass;
