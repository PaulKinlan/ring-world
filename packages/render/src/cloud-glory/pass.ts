// Aviation anti-solar cloud glory & concentric Mie diffraction corona render pass
// (`?flags=cloud-glory`, order 344). Auto-discovered by `packages/render/src/frame/passes.ts`.
// Strictly reversed-Z depth-gated (`depth > 1e-6`, never paints open sky), coalesces cleanly into
// both depthless and read-only-depth `ctx.sharedColorPass` via `createSharedColorPipelines`,
// allocates zero objects in `encode()`, and fast-skips low-altitude (`<= 120 m`), airless,
// night, below-horizon, behind-camera, and off-screen views with 0 GPU writes/draws.
import type { FrameContext, RenderPass, RenderPassFactory, RingSpec } from '@arcward/core';
import {
  applySharedColorViewport,
  type HifiFrameContext,
  resolveSharedColorPipeline,
} from '../frame/hifi-hooks.ts';
import { SCENE_COLOR_FORMAT, SCENE_DEPTH_FORMAT } from '../frame/targets.ts';
import { CYLINDER_LIGHT_SOURCES_FLAG } from '../sky/cylinder-sources.ts';
import cloudGloryWgsl from './cloud-glory.wgsl?raw';
import {
  CLOUD_GLORY_FLAG,
  CLOUD_GLORY_PASS_ORDER,
  CLOUD_GLORY_UNIFORM_BYTES,
  CLOUD_GLORY_UNIFORM_FLOATS,
  type CloudGloryDebugOverride,
  type CloudGlorySkipReason,
  createCloudGloryPackScratch,
  packCloudGloryUniformsInto,
} from './model.ts';

// Standard WebGPU bitflags so Node unit tests run without DOM/WebGPU globals.
const GPU_STAGE_VERTEX = 0x1;
const GPU_STAGE_FRAGMENT = 0x2;
const GPU_USAGE_COPY_DST = 0x08;
const GPU_USAGE_UNIFORM = 0x40;

/** 12-triangle tangent-plane dodecagon fan around the anti-solar cone (36 vertices, 0 vertex buffers). */
export const CLOUD_GLORY_VERTEX_COUNT = 36;

const F16_PRELUDE = 'enable f16;\nalias cg_f = f16;\nalias cg_v3 = vec3<f16>;\n';
const F32_PRELUDE = 'alias cg_f = f32;\nalias cg_v3 = vec3<f32>;\n';

/** Hardware Early-Z read-only depth stencil (`1e-6 < sceneDepth` <=> `sceneDepth > 1e-6` in reversed-Z). */
const EARLY_Z_READ_ONLY_DEPTH_STENCIL: GPUDepthStencilState = {
  format: SCENE_DEPTH_FORMAT,
  depthWriteEnabled: false,
  depthCompare: 'less',
};

function safeDestroy(resource: { destroy(): void } | null | undefined): void {
  try {
    resource?.destroy();
  } catch {
    // Ignore device-lost / double-destroy errors during teardown.
  }
}

/** Builds the `CloudGloryPass` WGSL source with conditional `shader-f16` or pure-`f32` fallback. */
export function buildCloudGloryShaderWgsl(useF16: boolean): string {
  return `${useF16 ? F16_PRELUDE : F32_PRELUDE}${cloudGloryWgsl}`;
}

export const flag = CLOUD_GLORY_FLAG;
export { CLOUD_GLORY_PASS_ORDER };
export const CLOUD_GLORY_SHADER_WGSL = buildCloudGloryShaderWgsl(false);
export const CLOUD_GLORY_SHADER_F16_WGSL = buildCloudGloryShaderWgsl(true);

export interface CloudGloryPassOptions {
  readonly reducedMotion?: boolean;
}

export class CloudGloryPass implements RenderPass {
  /** `?flags=cylinder-light-sources`: a closed cylinder's light comes from its own sources (`frameLightAtInto`), as the frame light does. */
  #cylinderSources = false;

  /** Called by the Renderer with the page flags each time the pass is mounted, before its first `encode`. */
  setRenderFlags(flags: ReadonlySet<string>): void {
    this.#cylinderSources = flags.has(CYLINDER_LIGHT_SOURCES_FLAG);
  }

  readonly name = 'cloud-glory';
  readonly order = CLOUD_GLORY_PASS_ORDER;

  #initToken = 0;
  #device: GPUDevice | null = null;
  #pipeline: GPURenderPipeline | null = null;
  #readOnlyDepthPipeline: GPURenderPipeline | null = null;
  #layout: GPUBindGroupLayout | null = null;
  #uniformBuffer: GPUBuffer | null = null;
  #bindGroup: GPUBindGroup | null = null;
  #boundDepthView: GPUTextureView | null = null;
  #ring: RingSpec | null = null;
  #usesF16 = false;

  #active = true;
  #reducedMotion: boolean;
  #override: CloudGloryDebugOverride | null = null;

  // Pre-allocated CPU scratch (zero per-frame heap allocations).
  readonly #packScratch = createCloudGloryPackScratch();
  readonly #packResult = {
    skip: true,
    reason: 'uninitialized' as CloudGlorySkipReason,
    strength: 0,
    dotFwd: 0,
    antiNdcX: 0,
    antiNdcY: 0,
  };
  readonly #uniforms = new Float32Array(CLOUD_GLORY_UNIFORM_FLOATS);
  readonly #uniformU32 = new Uint32Array(this.#uniforms.buffer);
  readonly #uploadedUniformU32 = new Uint32Array(CLOUD_GLORY_UNIFORM_FLOATS);
  #hasUploadedUniforms = false;
  readonly #color: GPURenderPassColorAttachment = {
    view: undefined as unknown as GPUTextureView,
    loadOp: 'load',
    storeOp: 'store',
  };
  readonly #passDesc: GPURenderPassDescriptor;

  lastDrawCalls = 0;
  lastCoalesced = false;
  lastStrength = 0;
  lastUploadedBytes = 0;
  lastSkipReason: CloudGlorySkipReason = 'uninitialized';

  constructor(opts: CloudGloryPassOptions = {}) {
    this.#reducedMotion = Boolean(opts.reducedMotion);
    this.#passDesc = {
      label: 'cloud-glory',
      colorAttachments: [this.#color],
    };
  }

  get active(): boolean {
    return this.#active;
  }

  get reducedMotion(): boolean {
    return this.#reducedMotion;
  }

  get usesF16(): boolean {
    return this.#usesF16;
  }

  setActive(active: boolean): void {
    this.#active = Boolean(active);
  }

  setReducedMotion(reduced: boolean): void {
    this.#reducedMotion = Boolean(reduced);
  }

  setDebugOverride(override: CloudGloryDebugOverride | null): void {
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
      label: 'cloud-glory',
      entries: [
        {
          binding: 0,
          visibility: GPU_STAGE_VERTEX | GPU_STAGE_FRAGMENT,
          buffer: { type: 'uniform' },
        },
        {
          binding: 1,
          visibility: GPU_STAGE_FRAGMENT,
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

    const createPipe = (desc: GPURenderPipelineDescriptor) =>
      typeof device.createRenderPipelineAsync === 'function'
        ? device.createRenderPipelineAsync(desc).catch(() => device.createRenderPipeline(desc))
        : Promise.resolve(device.createRenderPipeline(desc));

    const compileVariant = async (
      f16: boolean,
    ): Promise<{ depthless: GPURenderPipeline; readOnlyDepth: GPURenderPipeline } | null> => {
      const module = device.createShaderModule({
        label: f16 ? 'cloud-glory-f16' : 'cloud-glory-f32',
        code: f16 ? CLOUD_GLORY_SHADER_F16_WGSL : CLOUD_GLORY_SHADER_WGSL,
      });
      const depthlessDesc: GPURenderPipelineDescriptor = {
        label: f16 ? 'cloud-glory-f16' : 'cloud-glory-f32',
        layout: pipelineLayout,
        vertex: { module, entryPoint: 'vs' },
        fragment: { module, entryPoint: 'fs', targets },
        primitive: { topology: 'triangle-list', cullMode: 'none' },
      };
      const roDepthDesc: GPURenderPipelineDescriptor = {
        label: f16 ? 'cloud-glory-f16 (ro-depth early-z)' : 'cloud-glory-f32 (ro-depth early-z)',
        layout: pipelineLayout,
        vertex: { module, entryPoint: 'vs' },
        fragment: {
          module,
          entryPoint: 'fs',
          constants: { CG_EARLY_Z: 1 },
          targets,
        },
        primitive: { topology: 'triangle-list', cullMode: 'none' },
        depthStencil: EARLY_Z_READ_ONLY_DEPTH_STENCIL,
      };
      const [depthless, readOnlyDepth] = await Promise.all([
        createPipe(depthlessDesc),
        createPipe(roDepthDesc),
      ]);
      if (isStale()) return null;
      return { depthless, readOnlyDepth };
    };

    const wantsF16 = device.features?.has?.('shader-f16') === true;
    let useF16 = wantsF16;
    let pipes: { depthless: GPURenderPipeline; readOnlyDepth: GPURenderPipeline } | null = null;
    if (wantsF16) {
      try {
        pipes = await compileVariant(true);
      } catch {
        useF16 = false;
      }
    }
    if (!pipes && !isStale()) {
      useF16 = false;
      pipes = await compileVariant(false);
    }
    if (!pipes || isStale()) return;

    let uniformBuffer: GPUBuffer | null = null;
    try {
      uniformBuffer = device.createBuffer({
        label: 'cloud-glory-uniforms',
        size: CLOUD_GLORY_UNIFORM_BYTES,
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
    this.#pipeline = pipes.depthless;
    this.#readOnlyDepthPipeline = pipes.readOnlyDepth;
    this.#usesF16 = useF16;
    this.#hasUploadedUniforms = false;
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
        label: 'cloud-glory',
        entries: [
          {
            binding: 0,
            visibility: GPU_STAGE_VERTEX | GPU_STAGE_FRAGMENT,
            buffer: { type: 'uniform' },
          },
          {
            binding: 1,
            visibility: GPU_STAGE_FRAGMENT,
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
      const buildSync = (f16: boolean) => {
        const module = device.createShaderModule({
          label: f16 ? 'cloud-glory-f16' : 'cloud-glory-f32',
          code: f16 ? CLOUD_GLORY_SHADER_F16_WGSL : CLOUD_GLORY_SHADER_WGSL,
        });
        return {
          depthless: device.createRenderPipeline({
            label: f16 ? 'cloud-glory-f16' : 'cloud-glory-f32',
            layout: pipelineLayout,
            vertex: { module, entryPoint: 'vs' },
            fragment: { module, entryPoint: 'fs', targets },
            primitive: { topology: 'triangle-list', cullMode: 'none' },
          }),
          readOnlyDepth: device.createRenderPipeline({
            label: f16
              ? 'cloud-glory-f16 (ro-depth early-z)'
              : 'cloud-glory-f32 (ro-depth early-z)',
            layout: pipelineLayout,
            vertex: { module, entryPoint: 'vs' },
            fragment: { module, entryPoint: 'fs', constants: { CG_EARLY_Z: 1 }, targets },
            primitive: { topology: 'triangle-list', cullMode: 'none' },
            depthStencil: EARLY_Z_READ_ONLY_DEPTH_STENCIL,
          }),
        };
      };
      let useF16 = device.features?.has?.('shader-f16') === true;
      let pipes: { depthless: GPURenderPipeline; readOnlyDepth: GPURenderPipeline };
      try {
        pipes = buildSync(useF16);
      } catch {
        if (!useF16) return false;
        useF16 = false;
        pipes = buildSync(false);
      }
      uniformBuffer = device.createBuffer({
        label: 'cloud-glory-uniforms',
        size: CLOUD_GLORY_UNIFORM_BYTES,
        usage: GPU_USAGE_UNIFORM | GPU_USAGE_COPY_DST,
      });
      this.#layout = layout;
      this.#uniformBuffer = uniformBuffer;
      this.#pipeline = pipes.depthless;
      this.#readOnlyDepthPipeline = pipes.readOnlyDepth;
      this.#usesF16 = useF16;
      this.#hasUploadedUniforms = false;
      return true;
    } catch {
      safeDestroy(uniformBuffer);
      return false;
    }
  }

  setRing(ring: RingSpec): void {
    this.#ring = ring;
  }

  #syncUniformBuffer(device: GPUDevice, uniformBuffer: GPUBuffer): number {
    let changed = !this.#hasUploadedUniforms;
    if (!changed) {
      for (let i = 0; i < CLOUD_GLORY_UNIFORM_FLOATS; i++) {
        if (this.#uniformU32[i] !== this.#uploadedUniformU32[i]) {
          changed = true;
          break;
        }
      }
    }
    if (!changed) return 0;
    device.queue.writeBuffer(uniformBuffer, 0, this.#uniforms);
    this.#uploadedUniformU32.set(this.#uniformU32);
    this.#hasUploadedUniforms = true;
    return CLOUD_GLORY_UNIFORM_BYTES;
  }

  encode(ctx: FrameContext): void {
    this.lastDrawCalls = 0;
    this.lastCoalesced = false;
    this.lastStrength = 0;
    this.lastUploadedBytes = 0;

    const device = this.#device;
    const ring = this.#ring;
    const hifiCtx = ctx as HifiFrameContext;
    const shared = hifiCtx?.sharedColorPass;
    const canCoalesce = Boolean(shared?.encoder && (!shared.hasDepth || shared.hasReadOnlyDepth));
    if (
      !device ||
      !ring ||
      !ctx?.view ||
      !ctx.depthView ||
      (!canCoalesce && (!ctx.colorView || typeof ctx.encoder?.beginRenderPass !== 'function'))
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

    const packed = packCloudGloryUniformsInto(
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
    const sharedPipe = shared
      ? resolveSharedColorPipeline(shared, pipeline, this.#readOnlyDepthPipeline)
      : null;
    const useShared = Boolean(shared?.encoder && sharedPipe);
    if (!useShared && (!ctx.colorView || typeof ctx.encoder?.beginRenderPass !== 'function')) {
      this.lastSkipReason = 'uninitialized';
      return;
    }

    this.lastUploadedBytes = this.#syncUniformBuffer(device, uniformBuffer);

    if (!this.#bindGroup || this.#boundDepthView !== ctx.depthView) {
      this.#bindGroup = device.createBindGroup({
        label: 'cloud-glory',
        layout,
        entries: [
          { binding: 0, resource: { buffer: uniformBuffer } },
          { binding: 1, resource: ctx.depthView },
        ],
      });
      this.#boundDepthView = ctx.depthView;
    }

    if (useShared && shared && sharedPipe) {
      applySharedColorViewport(shared.encoder, w, h, ctx.width, ctx.height);
      shared.encoder.setPipeline(sharedPipe);
      shared.encoder.setBindGroup(0, this.#bindGroup);
      shared.encoder.draw(CLOUD_GLORY_VERTEX_COUNT);
      this.lastDrawCalls = 1;
      this.lastCoalesced = true;
      this.lastStrength = packed.strength;
      this.lastSkipReason = 'ok';
      return;
    }

    let rp: GPURenderPassEncoder | null = null;
    try {
      this.#color.view = ctx.colorView;
      rp = ctx.encoder.beginRenderPass(this.#passDesc);
      applySharedColorViewport(rp, w, h, ctx.width, ctx.height);
      rp.setPipeline(pipeline);
      rp.setBindGroup(0, this.#bindGroup);
      rp.draw(CLOUD_GLORY_VERTEX_COUNT);
    } finally {
      try {
        rp?.end();
      } finally {
        this.#color.view = undefined as unknown as GPUTextureView;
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
    this.#hasUploadedUniforms = false;
    this.#color.view = undefined as unknown as GPUTextureView;
    this.#device = null;
    this.#usesF16 = false;
    this.lastDrawCalls = 0;
    this.lastCoalesced = false;
    this.lastStrength = 0;
    this.lastUploadedBytes = 0;
    this.lastSkipReason = 'uninitialized';
    safeDestroy(uniformBuffer);
  }
}

const createCloudGloryPass: RenderPassFactory = () => new CloudGloryPass();
export default createCloudGloryPass;
