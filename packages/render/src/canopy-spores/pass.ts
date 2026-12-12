// Auto-discovered Sunlit Woodland Golden Pollen & Dusk Forest Spores pass (`?flags=canopy-spores`,
// order 399 = PASS_ORDER.clouds + 89). Uses hardware reversed-Z depth testing
// (`depthCompare: 'greater-equal'`, `depthWriteEnabled: false`, never sampling writable depth),
// coalesces into depth-attached `ctx.sharedColorPass` with HiFi-TAA-safe `applySharedColorViewport`,
// enables `shader-f16` automatically with `f32` fallback, allocates zero heap objects in `encode()`,
// enforces strict generator/deep-night/vacuum/wrecked/high-altitude/O'Neill-Option-B skips, and
// freezes 0-byte under `reducedMotion`.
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
import { syntheticHeightAt } from '../terrain/synthetic.ts';
import { CYLINDER_MATH_WGSL, composeWgsl } from '../wgsl/index.ts';
import canopySporesBodyWgsl from './canopy-spores.wgsl?raw';
import {
  CANOPY_SPORES_FLAG,
  CANOPY_SPORES_INSTANCE_BYTES,
  CANOPY_SPORES_INSTANCE_FLOATS,
  CANOPY_SPORES_PASS_ORDER,
  CANOPY_SPORES_STORAGE_BYTES,
  CANOPY_SPORES_STORAGE_FLOATS,
  CANOPY_SPORES_UNIFORM_BYTES,
  CANOPY_SPORES_UNIFORM_FLOATS,
  type CanopySporesBiomeMode,
  type CanopySporesDebugOverride,
  type CanopySporesHeightSampler,
  type CanopySporesSkipReason,
  createCanopySporesScratch,
  packCanopySporesInto,
} from './placement.ts';

// Numeric WebGPU bitflags so Node unit tests run cleanly without WebGPU globals.
const SHADER_STAGE_VERTEX = 0x1;
const SHADER_STAGE_FRAGMENT = 0x2;
const BUFFER_USAGE_COPY_DST = 0x8;
const BUFFER_USAGE_UNIFORM = 0x40;
const BUFFER_USAGE_STORAGE = 0x80;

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

/** Feature flag gating this pass (`?flags=canopy-spores`). */
export const flag = CANOPY_SPORES_FLAG;
export { CANOPY_SPORES_PASS_ORDER };

/** Builds `CanopySporesPass` WGSL source with optional `shader-f16` precision aliases. */
export function buildCanopySporesShaderWgsl(useF16 = false): string {
  return composeWgsl(
    useF16 ? CS_F16_ALIASES : CS_F32_ALIASES,
    FRAME_UNIFORMS_WGSL,
    CYLINDER_MATH_WGSL,
    canopySporesBodyWgsl,
  );
}

/** Composed `f32` WGSL source for `CanopySporesPass`. */
export const CANOPY_SPORES_SHADER_WGSL = buildCanopySporesShaderWgsl(false);

/** Composed `shader-f16` WGSL source for `CanopySporesPass`. */
export const CANOPY_SPORES_SHADER_F16_WGSL = buildCanopySporesShaderWgsl(true);

function safeDestroy(resource: { destroy(): void } | null | undefined): void {
  if (!resource) return;
  try {
    resource.destroy();
  } catch {
    // Ignore device-lost / double-destroy teardown errors.
  }
}

export interface CanopySporesPassOptions {
  readonly reducedMotion?: boolean;
  readonly active?: boolean;
  readonly heightSampler?: CanopySporesHeightSampler;
}

export class CanopySporesPass implements RenderPass {
  /** `?flags=cylinder-light-sources`: a closed cylinder's light comes from its own sources (`frameLightAtInto`), as the frame light does. */
  #cylinderSources = false;

  /** Called by the Renderer with the page flags each time the pass is mounted, before its first `encode`. */
  setRenderFlags(flags: ReadonlySet<string>): void {
    this.#cylinderSources = flags.has(CYLINDER_LIGHT_SOURCES_FLAG);
  }

  readonly name = 'canopy-spores';
  readonly order = CANOPY_SPORES_PASS_ORDER;

  #initToken = 0;
  #destroyed = false;
  #device: GPUDevice | null = null;
  #pipeline: GPURenderPipeline | null = null;
  #layout: GPUBindGroupLayout | null = null;
  #uniformBuffer: GPUBuffer | null = null;
  #storageBuffer: GPUBuffer | null = null;
  #bindGroup: GPUBindGroup | null = null;
  #boundFrameUniforms: GPUBuffer | null = null;
  #ring: RingSpec | null = null;
  #usingF16 = false;
  #active: boolean;
  #reducedMotion: boolean;
  #heightSampler: CanopySporesHeightSampler;
  #override: CanopySporesDebugOverride | null = null;

  // Pre-allocated CPU scratch, upload-dedup mirrors & pass descriptors (zero per-frame allocations).
  readonly #scratch = createCanopySporesScratch();
  readonly #uniformU32: Uint32Array;
  readonly #instanceU32: Uint32Array;
  readonly #lastUniformU32 = new Uint32Array(CANOPY_SPORES_UNIFORM_FLOATS);
  readonly #lastInstanceU32 = new Uint32Array(CANOPY_SPORES_STORAGE_FLOATS);
  #hasUploadedUniforms = false;
  #lastUploadedInstanceCount = -1;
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

  /** Last frame's encoded draw call count (`0` when fast-skipped). */
  lastDrawCalls = 0;
  /** Last frame's visible pollen/spore mote count. */
  lastSporeCount = 0;
  /** Last frame's skip/active reason. */
  lastSkipReason: CanopySporesSkipReason = 'uninitialized';
  /** Last resolved generator biome mode. */
  lastBiomeMode: CanopySporesBiomeMode = 'barren-skip';
  /** Last dusk color blend `[0 = golden pollen, 1 = emerald-amber twilight spores]`. */
  lastDuskBlend = 0;
  /** True when the last active draw coalesced into `ctx.sharedColorPass`. */
  lastCoalesced = false;
  /** True when the last active frame reused the warm 0-probe cell & AGL cache. */
  lastCacheHit = false;
  /** Number of terrain height probes executed on the last frame (`0` on warm cache hit). */
  lastProbes = 0;
  /** Bytes uploaded via `queue.writeBuffer` on the last frame (`0` when steady-state deduplicated). */
  lastUploadedBytes = 0;

  constructor(opts: CanopySporesPassOptions = {}) {
    this.#reducedMotion = Boolean(opts.reducedMotion);
    this.#active = opts.active !== false;
    this.#heightSampler = opts.heightSampler ?? syntheticHeightAt;
    this.#uniformU32 = new Uint32Array(
      this.#scratch.uniforms.buffer,
      this.#scratch.uniforms.byteOffset,
      CANOPY_SPORES_UNIFORM_FLOATS,
    );
    this.#instanceU32 = new Uint32Array(
      this.#scratch.instances.buffer,
      this.#scratch.instances.byteOffset,
      CANOPY_SPORES_STORAGE_FLOATS,
    );
    this.#passDesc = {
      label: 'canopy-spores',
      colorAttachments: [this.#colorAttachment],
      depthStencilAttachment: this.#depthAttachment,
    };
  }

  get active(): boolean {
    return this.#active;
  }

  setActive(active: boolean): void {
    this.#active = Boolean(active);
  }

  get reducedMotion(): boolean {
    return this.#reducedMotion;
  }

  setReducedMotion(reduced: boolean): void {
    this.#reducedMotion = Boolean(reduced);
  }

  get usingF16(): boolean {
    return this.#usingF16;
  }

  setHeightSampler(sampler: CanopySporesHeightSampler | null): void {
    this.#heightSampler = sampler ?? syntheticHeightAt;
  }

  setDebugOverride(override: CanopySporesDebugOverride | null): void {
    this.#override = override;
  }

  setRing(ring: RingSpec): void {
    this.#ring = ring && typeof ring === 'object' ? ring : null;
  }

  async init(device: GPUDevice, ring: RingSpec): Promise<void> {
    this.destroy();
    const token = ++this.#initToken;
    this.#destroyed = false;
    if (!ring || typeof ring !== 'object') return;
    this.#ring = ring;

    let uniformBuffer: GPUBuffer | null = null;
    let storageBuffer: GPUBuffer | null = null;
    try {
      const wantsF16 =
        typeof device.features?.has === 'function' && device.features.has('shader-f16');
      const layout = device.createBindGroupLayout({
        label: 'canopy-spores',
        entries: [
          {
            binding: 0,
            visibility: SHADER_STAGE_VERTEX,
            buffer: { type: 'uniform' },
          },
          {
            binding: 1,
            visibility: SHADER_STAGE_VERTEX | SHADER_STAGE_FRAGMENT,
            buffer: { type: 'uniform' },
          },
          {
            binding: 2,
            visibility: SHADER_STAGE_VERTEX,
            buffer: { type: 'read-only-storage' },
          },
        ],
      });
      const pipelineLayout = device.createPipelineLayout({ bindGroupLayouts: [layout] });

      const compilePipeline = async (useF16: boolean): Promise<GPURenderPipeline> => {
        const module = device.createShaderModule({
          label: useF16 ? 'canopy-spores.f16' : 'canopy-spores',
          code: useF16 ? CANOPY_SPORES_SHADER_F16_WGSL : CANOPY_SPORES_SHADER_WGSL,
        });
        const desc: GPURenderPipelineDescriptor = {
          label: 'canopy-spores',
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
          primitive: { topology: 'triangle-list', cullMode: 'none' },
          depthStencil: {
            format: SCENE_DEPTH_FORMAT,
            depthWriteEnabled: false,
            depthCompare: 'greater-equal',
          },
        };
        if (typeof device.createRenderPipelineAsync === 'function') {
          try {
            return await device.createRenderPipelineAsync(desc);
          } catch (asyncErr) {
            if (typeof device.createRenderPipeline === 'function') {
              return device.createRenderPipeline(desc);
            }
            throw asyncErr;
          }
        }
        return device.createRenderPipeline(desc);
      };

      let usingF16 = wantsF16;
      let pipeline: GPURenderPipeline;
      try {
        pipeline = await compilePipeline(wantsF16);
      } catch (err) {
        if (!wantsF16) throw err;
        usingF16 = false;
        pipeline = await compilePipeline(false);
      }
      if (this.#initToken !== token || this.#destroyed) {
        return;
      }

      uniformBuffer = device.createBuffer({
        label: 'canopy-spores-uniforms',
        size: CANOPY_SPORES_UNIFORM_BYTES,
        usage: BUFFER_USAGE_UNIFORM | BUFFER_USAGE_COPY_DST,
      });
      storageBuffer = device.createBuffer({
        label: 'canopy-spores-instances',
        size: CANOPY_SPORES_STORAGE_BYTES,
        usage: BUFFER_USAGE_STORAGE | BUFFER_USAGE_COPY_DST,
      });
      if (this.#initToken !== token || this.#destroyed) {
        safeDestroy(uniformBuffer);
        safeDestroy(storageBuffer);
        return;
      }

      this.#device = device;
      this.#layout = layout;
      this.#pipeline = pipeline;
      this.#uniformBuffer = uniformBuffer;
      this.#storageBuffer = storageBuffer;
      this.#usingF16 = usingF16;
      this.#hasUploadedUniforms = false;
      this.#lastUploadedInstanceCount = -1;
    } catch (err) {
      safeDestroy(uniformBuffer);
      safeDestroy(storageBuffer);
      if (this.#initToken === token) {
        this.destroy();
      }
      throw err;
    }
  }

  encode(ctx: FrameContext): void {
    this.lastDrawCalls = 0;
    this.lastSporeCount = 0;
    this.lastDuskBlend = 0;
    this.lastCoalesced = false;
    this.lastCacheHit = false;
    this.lastProbes = 0;
    this.lastUploadedBytes = 0;

    const device = this.#device;
    const pipeline = this.#pipeline;
    const layout = this.#layout;
    const uniformBuffer = this.#uniformBuffer;
    const storageBuffer = this.#storageBuffer;
    const ring = ctx?.ring ?? this.#ring;
    const hifiCtx = ctx as HifiFrameContext | undefined;
    const shared = hifiCtx?.sharedColorPass;
    const canCoalesce = Boolean(shared?.encoder && (shared.hasDepth || shared.hasReadOnlyDepth));
    const hasStandalone = Boolean(
      ctx?.colorView &&
        ctx.depthView &&
        ctx.encoder &&
        typeof ctx.encoder.beginRenderPass === 'function',
    );
    if (
      this.#destroyed ||
      !device ||
      !pipeline ||
      !layout ||
      !uniformBuffer ||
      !storageBuffer ||
      !ring ||
      !ctx?.view ||
      !ctx.frameUniforms ||
      (!canCoalesce && !hasStandalone)
    ) {
      this.lastSkipReason = 'uninitialized';
      return;
    }

    const targetW = hifiCtx?.targets?.internalWidth;
    const targetH = hifiCtx?.targets?.internalHeight;
    const rawW =
      targetW !== undefined && Number.isFinite(targetW) && targetW >= 1 ? targetW : ctx.width;
    const rawH =
      targetH !== undefined && Number.isFinite(targetH) && targetH >= 1 ? targetH : ctx.height;
    const w = Number.isFinite(rawW) && rawW >= 1 ? Math.floor(rawW) : 0;
    const h = Number.isFinite(rawH) && rawH >= 1 ? Math.floor(rawH) : 0;

    const timeS = ctx.timeS ?? ctx.view.timeS;
    const qualityHigh = ctx.quality !== 'low';
    const packed = packCanopySporesInto(
      ring,
      ctx.view,
      timeS,
      w,
      h,
      this.#active,
      this.#reducedMotion,
      qualityHigh,
      this.#heightSampler,
      this.#override,
      this.#scratch,
      this.#cylinderSources,
    );
    this.lastBiomeMode = packed.biomeMode;
    this.lastDuskBlend = packed.duskBlend;
    this.lastCacheHit = packed.cacheHit;
    this.lastProbes = packed.probes;

    if (!packed.active || packed.sporeCount <= 0) {
      this.lastSkipReason = packed.reason;
      return;
    }

    this.lastSkipReason = 'active';
    this.lastSporeCount = packed.sporeCount;

    let uniformsChanged = !this.#hasUploadedUniforms;
    if (!uniformsChanged) {
      for (let i = 0; i < CANOPY_SPORES_UNIFORM_FLOATS; i++) {
        if (this.#uniformU32[i] !== this.#lastUniformU32[i]) {
          uniformsChanged = true;
          break;
        }
      }
    }
    if (uniformsChanged) {
      device.queue.writeBuffer(
        uniformBuffer,
        0,
        this.#scratch.uniforms.buffer,
        this.#scratch.uniforms.byteOffset,
        CANOPY_SPORES_UNIFORM_BYTES,
      );
      this.#lastUniformU32.set(this.#uniformU32);
      this.#hasUploadedUniforms = true;
      this.lastUploadedBytes += CANOPY_SPORES_UNIFORM_BYTES;
    }

    const instFloatCount = packed.sporeCount * CANOPY_SPORES_INSTANCE_FLOATS;
    let instancesChanged = this.#lastUploadedInstanceCount !== packed.sporeCount;
    if (!instancesChanged) {
      for (let i = 0; i < instFloatCount; i++) {
        if (this.#instanceU32[i] !== this.#lastInstanceU32[i]) {
          instancesChanged = true;
          break;
        }
      }
    }
    if (instancesChanged) {
      const instBytes = packed.sporeCount * CANOPY_SPORES_INSTANCE_BYTES;
      device.queue.writeBuffer(
        storageBuffer,
        0,
        this.#scratch.instances.buffer,
        this.#scratch.instances.byteOffset,
        instBytes,
      );
      for (let i = 0; i < instFloatCount; i++) {
        this.#lastInstanceU32[i] = this.#instanceU32[i] as number;
      }
      this.#lastUploadedInstanceCount = packed.sporeCount;
      this.lastUploadedBytes += instBytes;
    }

    if (!this.#bindGroup || this.#boundFrameUniforms !== ctx.frameUniforms) {
      this.#bindGroup = device.createBindGroup({
        label: 'canopy-spores',
        layout,
        entries: [
          { binding: 0, resource: { buffer: ctx.frameUniforms } },
          { binding: 1, resource: { buffer: uniformBuffer } },
          { binding: 2, resource: { buffer: storageBuffer } },
        ],
      });
      this.#boundFrameUniforms = ctx.frameUniforms;
    }

    if (canCoalesce && shared) {
      applySharedColorViewport(shared.encoder, targetW, targetH, ctx.width, ctx.height);
      shared.encoder.setPipeline(pipeline);
      shared.encoder.setBindGroup(0, this.#bindGroup);
      shared.encoder.draw(6, packed.sporeCount);
      this.lastDrawCalls = 1;
      this.lastCoalesced = true;
      return;
    }

    let rp: GPURenderPassEncoder | null = null;
    try {
      this.#colorAttachment.view = ctx.colorView;
      this.#depthAttachment.view = ctx.depthView;
      rp = ctx.encoder.beginRenderPass(this.#passDesc);
      applySharedColorViewport(rp, targetW, targetH, ctx.width, ctx.height);
      rp.setPipeline(pipeline);
      rp.setBindGroup(0, this.#bindGroup);
      rp.draw(6, packed.sporeCount);
      this.lastDrawCalls = 1;
    } finally {
      try {
        rp?.end();
      } finally {
        this.#colorAttachment.view = undefined as unknown as GPUTextureView;
        this.#depthAttachment.view = undefined as unknown as GPUTextureView;
      }
    }
  }

  destroy(): void {
    this.#initToken++;
    this.#destroyed = true;
    safeDestroy(this.#uniformBuffer);
    safeDestroy(this.#storageBuffer);
    this.#uniformBuffer = null;
    this.#storageBuffer = null;
    this.#pipeline = null;
    this.#layout = null;
    this.#bindGroup = null;
    this.#boundFrameUniforms = null;
    this.#hasUploadedUniforms = false;
    this.#lastUploadedInstanceCount = -1;
    this.#colorAttachment.view = undefined as unknown as GPUTextureView;
    this.#depthAttachment.view = undefined as unknown as GPUTextureView;
    this.#device = null;
    this.#usingF16 = false;
    this.lastUploadedBytes = 0;
  }
}

export function createCanopySporesPass(opts: CanopySporesPassOptions = {}): CanopySporesPass {
  return new CanopySporesPass(opts);
}

const factory: RenderPassFactory = () => createCanopySporesPass();
export default factory;
