// Physical 42-degree primary & 51-degree secondary double rainbow with supernumerary
// interference fringes (`?flags=sky-rainbow`, order 351). Auto-discovered by
// `packages/render/src/frame/passes.ts`.
// Coalesces cleanly into depthless and read-only-depth `ctx.sharedColorPass` via
// `createSharedColorPipelines`/`resolveSharedColorPipeline` with dynres-safe viewport,
// enables `shader-f16` automatically with `f32` fallback, allocates zero objects in `encode()`,
// and fast-skips wrecked, airless, night, high-sun (> 0.74 rad), and away-from-antisolar
// views with 0 GPU writes/draws.
import type { FrameContext, RenderPass, RenderPassFactory, RingSpec } from '@arcward/core';
import {
  applySharedColorViewport,
  type HifiFrameContext,
  resolveSharedColorPipeline,
} from '../frame/hifi-hooks.ts';
import { SCENE_COLOR_FORMAT, SCENE_DEPTH_FORMAT } from '../frame/targets.ts';
import { CYLINDER_LIGHT_SOURCES_FLAG } from '../sky/cylinder-sources.ts';
import { composeWgsl } from '../wgsl/index.ts';
import {
  createSkyRainbowPackScratch,
  packSkyRainbowUniformsInto,
  SKY_RAINBOW_FLAG,
  SKY_RAINBOW_PASS_ORDER,
  SKY_RAINBOW_UNIFORM_BYTES,
  SKY_RAINBOW_UNIFORM_FLOATS,
  type SkyRainbowDebugOverride,
  type SkyRainbowSkipReason,
} from './model.ts';
import skyRainbowBodyWgsl from './sky-rainbow.wgsl?raw';

// Standard WebGPU bitflags so Node unit tests run without DOM/WebGPU globals.
const GPU_STAGE_VERTEX = 0x1;
const GPU_STAGE_FRAGMENT = 0x2;
const GPU_USAGE_COPY_DST = 0x08;
const GPU_USAGE_UNIFORM = 0x40;
/** 48-quad 3D anti-solar annular ring mesh (`48 * 6 = 288` verts, matching `fog-bow`). */
export const SKY_RAINBOW_RING_VERTS = 288;

const SR_F32_ALIASES = ['alias srf16 = f32;', 'alias srvec3 = vec3<f32>;'].join('\n');
const SR_F16_ALIASES = ['enable f16;', 'alias srf16 = f16;', 'alias srvec3 = vec3<f16>;'].join(
  '\n',
);

function safeDestroy(resource: { destroy(): void } | null | undefined): void {
  try {
    resource?.destroy();
  } catch {
    // Ignore device-lost / double-destroy errors during teardown.
  }
}

function createPipeline(
  device: GPUDevice,
  desc: GPURenderPipelineDescriptor,
): Promise<GPURenderPipeline> | GPURenderPipeline {
  return typeof device.createRenderPipelineAsync === 'function'
    ? device.createRenderPipelineAsync(desc)
    : device.createRenderPipeline(desc);
}

/** Composes `SkyRainbowPass` WGSL, enabling `shader-f16` when supported by the adapter. */
export function buildSkyRainbowShaderWgsl(useF16 = false): string {
  return composeWgsl(useF16 ? SR_F16_ALIASES : SR_F32_ALIASES, skyRainbowBodyWgsl);
}

export const flag = SKY_RAINBOW_FLAG;
export { SKY_RAINBOW_PASS_ORDER };
export const SKY_RAINBOW_SHADER_WGSL = buildSkyRainbowShaderWgsl(false);
export const SKY_RAINBOW_SHADER_F16_WGSL = buildSkyRainbowShaderWgsl(true);

export interface SkyRainbowPassOptions {
  readonly reducedMotion?: boolean;
}

export class SkyRainbowPass implements RenderPass {
  /** `?flags=cylinder-light-sources`: a closed cylinder's light comes from its own sources (`frameLightAtInto`), as the frame light does. */
  #cylinderSources = false;

  /** Called by the Renderer with the page flags each time the pass is mounted, before its first `encode`. */
  setRenderFlags(flags: ReadonlySet<string>): void {
    this.#cylinderSources = flags.has(CYLINDER_LIGHT_SOURCES_FLAG);
  }

  readonly name = 'sky-rainbow';
  readonly order = SKY_RAINBOW_PASS_ORDER;

  #initToken = 0;
  #device: GPUDevice | null = null;
  #pipeline: GPURenderPipeline | null = null;
  #readOnlyDepthPipeline: GPURenderPipeline | null = null;
  #layout: GPUBindGroupLayout | null = null;
  #uniformBuffer: GPUBuffer | null = null;
  #bindGroup: GPUBindGroup | null = null;
  #boundDepthView: GPUTextureView | null = null;
  #ring: RingSpec | null = null;
  #usedF16 = false;

  #active = true;
  #reducedMotion: boolean;
  #override: SkyRainbowDebugOverride | null = null;

  // Pre-allocated CPU scratch (zero per-frame heap allocations).
  readonly #packScratch = createSkyRainbowPackScratch();
  readonly #packResult = {
    skip: true,
    reason: 'uninitialized' as SkyRainbowSkipReason,
    strength: 0,
    sunElevRad: 0,
    dotAntiSun: 0,
  };
  readonly #uniforms = new Float32Array(SKY_RAINBOW_UNIFORM_FLOATS);
  readonly #uniformsU32 = new Uint32Array(
    this.#uniforms.buffer,
    this.#uniforms.byteOffset,
    SKY_RAINBOW_UNIFORM_FLOATS,
  );
  readonly #lastUploadedUniforms = new Uint32Array(SKY_RAINBOW_UNIFORM_FLOATS);
  #hasUploadedUniforms = false;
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
  readonly #roPassDesc: GPURenderPassDescriptor;

  lastDrawCalls = 0;
  lastCoalesced = false;
  lastStrength = 0;
  lastSunElevRad = 0;
  lastSkipReason: SkyRainbowSkipReason = 'uninitialized';
  lastUploadedBytes = 0;

  constructor(opts: SkyRainbowPassOptions = {}) {
    this.#reducedMotion = Boolean(opts.reducedMotion);
    this.#passDesc = {
      label: 'sky-rainbow',
      colorAttachments: [this.#color],
    };
    this.#roPassDesc = {
      label: 'sky-rainbow',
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

  setDebugOverride(override: SkyRainbowDebugOverride | null): void {
    this.#override = override;
  }

  async init(device: GPUDevice, ring: RingSpec): Promise<void> {
    this.destroy();
    ++this.#initToken;
    this.#device = device;
    this.#ring = ring;
  }

  /** Lazily pre-compiles GPU pipelines asynchronously (no-op if already compiled or destroyed). */
  warmupGpu(): Promise<void> {
    if (!this.#device || this.#pipeline !== null) {
      return Promise.resolve();
    }
    return this.#compileGpuResources(this.#device, this.#initToken);
  }

  async #compileGpuResources(device: GPUDevice, token: number): Promise<void> {
    const isStale = () => this.#initToken !== token || this.#pipeline !== null;
    const layout = device.createBindGroupLayout({
      label: 'sky-rainbow',
      entries: [
        {
          binding: 0,
          visibility: GPU_STAGE_VERTEX | GPU_STAGE_FRAGMENT,
          buffer: { type: 'uniform' },
        },
        {
          binding: 1,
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
    const primitive: GPUPrimitiveState = { topology: 'triangle-list', cullMode: 'none' };

    const compilePair = async (
      useF16: boolean,
    ): Promise<{ depthless: GPURenderPipeline; readOnlyDepth: GPURenderPipeline } | null> => {
      const module = device.createShaderModule({
        label: useF16 ? 'sky-rainbow-f16' : 'sky-rainbow-f32',
        code: buildSkyRainbowShaderWgsl(useF16),
      });
      const [depthless, readOnlyDepth] = await Promise.all([
        createPipeline(device, {
          label: 'sky-rainbow',
          layout: pipelineLayout,
          vertex: { module, entryPoint: 'vs' },
          fragment: { module, entryPoint: 'fs', targets },
          primitive,
        }),
        createPipeline(device, {
          label: 'sky-rainbow (ro-depth)',
          layout: pipelineLayout,
          vertex: { module, entryPoint: 'vs', constants: { SR_HW_DEPTH: 1 } },
          fragment: { module, entryPoint: 'fs', targets },
          primitive,
          depthStencil: {
            format: SCENE_DEPTH_FORMAT,
            depthWriteEnabled: false,
            depthCompare: 'greater-equal',
          },
        }),
      ]);
      if (isStale()) return null;
      return { depthless, readOnlyDepth };
    };

    const wantsF16 = Boolean(device.features?.has?.('shader-f16'));
    let usedF16 = wantsF16;
    let pair: { depthless: GPURenderPipeline; readOnlyDepth: GPURenderPipeline } | null;
    try {
      pair = await compilePair(wantsF16);
    } catch (err) {
      if (!wantsF16) throw err;
      if (isStale()) return;
      usedF16 = false;
      pair = await compilePair(false);
    }
    if (!pair || isStale()) return;
    const { depthless, readOnlyDepth } = pair;

    let uniformBuffer: GPUBuffer | null = null;
    try {
      uniformBuffer = device.createBuffer({
        label: 'sky-rainbow-uniforms',
        size: SKY_RAINBOW_UNIFORM_BYTES,
        usage: GPU_USAGE_UNIFORM | GPU_USAGE_COPY_DST,
      });
    } catch (err) {
      safeDestroy(uniformBuffer);
      if (this.#initToken === token && !this.#pipeline) {
        this.destroy();
      }
      throw err;
    }

    if (isStale()) {
      safeDestroy(uniformBuffer);
      return;
    }

    this.#layout = layout;
    this.#uniformBuffer = uniformBuffer;
    this.#pipeline = depthless;
    this.#readOnlyDepthPipeline = readOnlyDepth;
    this.#usedF16 = usedF16;
    this.#hasUploadedUniforms = false;
    this.lastUploadedBytes = 0;
  }

  #compileGpuResourcesSync(device: GPUDevice): boolean {
    if (this.#pipeline && this.#layout && this.#uniformBuffer) return true;
    if (typeof device.createRenderPipeline !== 'function') {
      void this.#compileGpuResources(device, this.#initToken).catch(() => {});
      return false;
    }
    let uniformBuffer: GPUBuffer | null = null;
    try {
      const layout = device.createBindGroupLayout({
        label: 'sky-rainbow',
        entries: [
          {
            binding: 0,
            visibility: GPU_STAGE_VERTEX | GPU_STAGE_FRAGMENT,
            buffer: { type: 'uniform' },
          },
          {
            binding: 1,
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
      const primitive: GPUPrimitiveState = { topology: 'triangle-list', cullMode: 'none' };
      const buildSync = (useF16: boolean) => {
        const module = device.createShaderModule({
          label: useF16 ? 'sky-rainbow-f16' : 'sky-rainbow-f32',
          code: buildSkyRainbowShaderWgsl(useF16),
        });
        return {
          depthless: device.createRenderPipeline({
            label: 'sky-rainbow',
            layout: pipelineLayout,
            vertex: { module, entryPoint: 'vs' },
            fragment: { module, entryPoint: 'fs', targets },
            primitive,
          }),
          readOnlyDepth: device.createRenderPipeline({
            label: 'sky-rainbow (ro-depth)',
            layout: pipelineLayout,
            vertex: { module, entryPoint: 'vs', constants: { SR_HW_DEPTH: 1 } },
            fragment: { module, entryPoint: 'fs', targets },
            primitive,
            depthStencil: {
              format: SCENE_DEPTH_FORMAT,
              depthWriteEnabled: false,
              depthCompare: 'greater-equal',
            },
          }),
        };
      };
      let usedF16 = Boolean(device.features?.has?.('shader-f16'));
      let pair: { depthless: GPURenderPipeline; readOnlyDepth: GPURenderPipeline };
      try {
        pair = buildSync(usedF16);
      } catch {
        if (!usedF16) return false;
        usedF16 = false;
        pair = buildSync(false);
      }
      uniformBuffer = device.createBuffer({
        label: 'sky-rainbow-uniforms',
        size: SKY_RAINBOW_UNIFORM_BYTES,
        usage: GPU_USAGE_UNIFORM | GPU_USAGE_COPY_DST,
      });
      this.#layout = layout;
      this.#uniformBuffer = uniformBuffer;
      this.#pipeline = pair.depthless;
      this.#readOnlyDepthPipeline = pair.readOnlyDepth;
      this.#usedF16 = usedF16;
      this.#hasUploadedUniforms = false;
      this.lastUploadedBytes = 0;
      return true;
    } catch {
      safeDestroy(uniformBuffer);
      return false;
    }
  }

  setRing(ring: RingSpec): void {
    this.#ring = ring;
  }

  encode(ctx: FrameContext): void {
    this.lastDrawCalls = 0;
    this.lastCoalesced = false;
    this.lastStrength = 0;
    this.lastSunElevRad = 0;
    this.lastUploadedBytes = 0;

    const device = this.#device;
    const ring = this.#ring;
    const shared = (ctx as HifiFrameContext | undefined)?.sharedColorPass;
    const canCoalesce = Boolean(shared?.encoder && (!shared.hasDepth || shared.hasReadOnlyDepth));
    if (
      !device ||
      !ring ||
      !ctx?.view ||
      !ctx.depthView ||
      (!canCoalesce &&
        (!ctx.colorView || !ctx.encoder || typeof ctx.encoder.beginRenderPass !== 'function'))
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

    const packed = packSkyRainbowUniformsInto(
      this.#uniforms,
      ring,
      ctx.view,
      w,
      h,
      ctx.timeS,
      this.#reducedMotion,
      this.#packScratch,
      this.#override,
      this.#packResult,
      this.#cylinderSources,
    );
    this.lastSunElevRad = packed.sunElevRad;
    if (packed.skip) {
      this.lastSkipReason = packed.reason;
      return;
    }

    if (!this.#pipeline && !this.#compileGpuResourcesSync(device)) {
      this.lastSkipReason = 'uninitialized';
      return;
    }
    const pipeline = this.#pipeline;
    const layout = this.#layout;
    const uniformBuffer = this.#uniformBuffer;
    if (!pipeline || !layout || !uniformBuffer) {
      this.lastSkipReason = 'uninitialized';
      return;
    }
    const sharedPipe = resolveSharedColorPipeline(shared, pipeline, this.#readOnlyDepthPipeline);
    const hasShared = Boolean(shared?.encoder && sharedPipe);
    if (
      !hasShared &&
      (!ctx.colorView || !ctx.encoder || typeof ctx.encoder.beginRenderPass !== 'function')
    ) {
      this.lastSkipReason = 'uninitialized';
      return;
    }

    let uniformsDirty = !this.#hasUploadedUniforms;
    if (!uniformsDirty) {
      for (let i = 0; i < SKY_RAINBOW_UNIFORM_FLOATS; i++) {
        if (this.#uniformsU32[i] !== this.#lastUploadedUniforms[i]) {
          uniformsDirty = true;
          break;
        }
      }
    }
    if (uniformsDirty) {
      device.queue.writeBuffer(uniformBuffer, 0, this.#uniforms);
      for (let i = 0; i < SKY_RAINBOW_UNIFORM_FLOATS; i++) {
        this.#lastUploadedUniforms[i] = this.#uniformsU32[i] ?? 0;
      }
      this.#hasUploadedUniforms = true;
      this.lastUploadedBytes = SKY_RAINBOW_UNIFORM_BYTES;
    }

    if (!this.#bindGroup || this.#boundDepthView !== ctx.depthView) {
      this.#bindGroup = device.createBindGroup({
        label: 'sky-rainbow',
        layout,
        entries: [
          { binding: 0, resource: { buffer: uniformBuffer } },
          { binding: 1, resource: ctx.depthView },
        ],
      });
      this.#boundDepthView = ctx.depthView;
    }

    if (hasShared && shared && sharedPipe) {
      applySharedColorViewport(shared.encoder, targetW, targetH, ctx.width, ctx.height);
      shared.encoder.setPipeline(sharedPipe);
      shared.encoder.setBindGroup(0, this.#bindGroup);
      shared.encoder.draw(SKY_RAINBOW_RING_VERTS);
      this.lastDrawCalls = 1;
      this.lastCoalesced = true;
      this.lastStrength = packed.strength;
      this.lastSkipReason = 'ok';
      return;
    }

    const roDepthPipe = this.#readOnlyDepthPipeline;
    let rp: GPURenderPassEncoder | null = null;
    try {
      this.#color.view = ctx.colorView;
      if (roDepthPipe) {
        this.#depth.view = ctx.depthView;
      }
      rp = ctx.encoder.beginRenderPass(roDepthPipe ? this.#roPassDesc : this.#passDesc);
      applySharedColorViewport(rp, targetW, targetH, ctx.width, ctx.height);
      rp.setPipeline(roDepthPipe ?? pipeline);
      rp.setBindGroup(0, this.#bindGroup);
      rp.draw(SKY_RAINBOW_RING_VERTS);
    } finally {
      try {
        rp?.end();
      } finally {
        this.#color.view = undefined as unknown as GPUTextureView;
        this.#depth.view = undefined as unknown as GPUTextureView;
      }
    }

    this.lastDrawCalls = 1;
    this.lastStrength = packed.strength;
    this.lastSkipReason = 'ok';
  }

  destroy(): void {
    const uniformBuffer = this.#uniformBuffer;
    this.#initToken++;
    this.#uniformBuffer = null;
    this.#pipeline = null;
    this.#readOnlyDepthPipeline = null;
    this.#layout = null;
    this.#bindGroup = null;
    this.#boundDepthView = null;
    this.#color.view = undefined as unknown as GPUTextureView;
    this.#depth.view = undefined as unknown as GPUTextureView;
    this.#device = null;
    this.#usedF16 = false;
    this.#hasUploadedUniforms = false;
    this.lastDrawCalls = 0;
    this.lastCoalesced = false;
    this.lastStrength = 0;
    this.lastSunElevRad = 0;
    this.lastSkipReason = 'uninitialized';
    this.lastUploadedBytes = 0;
    safeDestroy(uniformBuffer);
  }
}

const createSkyRainbowPass: RenderPassFactory = () => new SkyRainbowPass();
export default createSkyRainbowPass;
