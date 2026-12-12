// Auto-discovered O'Neill Cylinder 45° External Solar Mirror Specular Sky-Glint & Window-Mullion Light Bands pass
// (`?flags=oneill-mirror-glint`, unused order 371 = PASS_ORDER.clouds + 61).
// Coalesces cleanly into depthless & `hasReadOnlyDepth` `ctx.sharedColorPass` via
// `createSharedColorPipelines`/`resolveSharedColorPipeline`, with dynres-safe `internalWidth`/`internalHeight`,
// automatic `shader-f16` + `f32` fallback, strictly open-sky reversed-Z depth gating, strict 0-draw fast-skips
// on open rings/Option A solid cylinders/wrecked/night/zero-viewport/disabled, zero per-frame allocations,
// and exact 0-byte `reducedMotion` freeze.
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
import { CYLINDER_LIGHT_SOURCES_FLAG } from '../sky/cylinder-sources.ts';
import { isCappedCylinder } from '../sky/oneill.ts';
import { composeWgsl } from '../wgsl/index.ts';
import { createOneillMirrorGlintScratch, packOneillMirrorGlintInto } from './model.ts';
import oneillMirrorGlintBodyWgsl from './oneill-mirror-glint.wgsl?raw';
import {
  ONEILL_MIRROR_GLINT_FLAG,
  ONEILL_MIRROR_GLINT_PASS_ORDER,
  ONEILL_MIRROR_GLINT_UNIFORM_BYTES,
  ONEILL_MIRROR_GLINT_UNIFORM_FLOATS,
  type OneillMirrorGlintDebugOverride,
  type OneillMirrorGlintOptions,
  type OneillMirrorGlintSkipReason,
} from './types.ts';

// Numeric WebGPU bitflags so Node unit tests run cleanly without DOM/WebGPU globals.
const SHADER_STAGE_VERTEX = 0x1;
const SHADER_STAGE_FRAGMENT = 0x2;
const BUFFER_USAGE_COPY_DST = 0x8;
const BUFFER_USAGE_UNIFORM = 0x40;

/** Feature flag gating this pass (`?flags=oneill-mirror-glint`). */
export const flag = ONEILL_MIRROR_GLINT_FLAG;
export { ONEILL_MIRROR_GLINT_PASS_ORDER };

const F32_ALIAS_WGSL = 'alias mg_f = f32;\nalias mg_vec3 = vec3<f32>;';
const F16_ALIAS_WGSL = 'enable f16;\nalias mg_f = f16;\nalias mg_vec3 = vec3<f16>;';

/** Full composed `f32` WGSL source for `OneillMirrorGlintPass`. */
export const ONEILL_MIRROR_GLINT_SHADER_WGSL = composeWgsl(
  F32_ALIAS_WGSL,
  FRAME_UNIFORMS_WGSL,
  oneillMirrorGlintBodyWgsl,
);

/** Full composed `shader-f16` WGSL source for `OneillMirrorGlintPass`. */
export const ONEILL_MIRROR_GLINT_SHADER_F16_WGSL = composeWgsl(
  F16_ALIAS_WGSL,
  FRAME_UNIFORMS_WGSL,
  oneillMirrorGlintBodyWgsl,
);

function safeDestroy(resource: { destroy(): void } | null | undefined): void {
  if (!resource) return;
  try {
    resource.destroy();
  } catch {
    // Ignore lost-device cleanup errors during teardown.
  }
}

export class OneillMirrorGlintPass implements RenderPass {
  /** `?flags=cylinder-light-sources`: a closed cylinder's light comes from its own sources (`frameLightAtInto`), as the frame light does. */
  #cylinderSources = false;

  /** Called by the Renderer with the page flags each time the pass is mounted, before its first `encode`. */
  setRenderFlags(flags: ReadonlySet<string>): void {
    this.#cylinderSources = flags.has(CYLINDER_LIGHT_SOURCES_FLAG);
  }

  readonly name = 'oneill-mirror-glint';
  readonly order = ONEILL_MIRROR_GLINT_PASS_ORDER;

  #initToken = 0;
  #device: GPUDevice | null = null;
  #pipeline: GPURenderPipeline | null = null;
  #readOnlyDepthPipeline: GPURenderPipeline | null = null;
  #layout: GPUBindGroupLayout | null = null;
  #paramsBuffer: GPUBuffer | null = null;
  #bindGroup: GPUBindGroup | null = null;
  #boundFrameUniforms: GPUBuffer | null = null;
  #boundDepthView: GPUTextureView | null = null;
  #ring: RingSpec | null = null;
  #reducedMotion: boolean;
  #override: OneillMirrorGlintDebugOverride | null = null;
  #destroyed = false;
  #usingF16 = false;
  #compiling = false;

  readonly #uniforms = new Float32Array(ONEILL_MIRROR_GLINT_UNIFORM_FLOATS);
  readonly #lastUploadedUniforms = new Float32Array(ONEILL_MIRROR_GLINT_UNIFORM_FLOATS);
  #hasUploadedUniforms = false;
  readonly #scratch = createOneillMirrorGlintScratch();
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
  /** Last frame's skip/active reason. */
  lastSkipReason: OneillMirrorGlintSkipReason = 'uninitialized';
  /** True when the last active draw coalesced into `ctx.sharedColorPass`. */
  lastCoalesced = false;
  /** True when the active pipeline uses `shader-f16`. */
  lastUsedF16 = false;
  /** Uniform bytes uploaded to the GPU on the last `encode()` (`0` on steady-state dedup). */
  lastUploadedBytes = 0;

  constructor(opts: OneillMirrorGlintOptions = {}) {
    this.#reducedMotion = Boolean(opts.reducedMotion);
    this.#passDesc = {
      label: 'oneill-mirror-glint',
      colorAttachments: [this.#colorAttachment],
      depthStencilAttachment: this.#depthAttachment,
    };
  }

  get usingF16(): boolean {
    return this.#usingF16;
  }

  setReducedMotion(reduced: boolean): void {
    this.#reducedMotion = Boolean(reduced);
  }

  get reducedMotion(): boolean {
    return this.#reducedMotion;
  }

  setDebugOverride(override: OneillMirrorGlintDebugOverride | null): void {
    this.#override = override;
  }

  async init(device: GPUDevice, ring: RingSpec): Promise<void> {
    this.destroy();
    const token = ++this.#initToken;
    this.#destroyed = false;
    if (!ring || typeof ring !== 'object') return;
    this.#device = device;
    this.#ring = ring;
    // Open rings never render O'Neill external mirror glint — skip eager boot-time GPU pipeline compile (#5009).
    if (!isCappedCylinder(ring)) return;
    await this.#compileGpuResources(device, token);
  }

  async #compileGpuResources(device: GPUDevice, token: number): Promise<void> {
    if (this.#compiling || this.#pipeline || this.#initToken !== token || this.#destroyed) return;
    this.#compiling = true;
    let paramsBuffer: GPUBuffer | null = null;
    try {
      const hasF16 =
        typeof device.features?.has === 'function' && device.features.has('shader-f16');
      const code = hasF16 ? ONEILL_MIRROR_GLINT_SHADER_F16_WGSL : ONEILL_MIRROR_GLINT_SHADER_WGSL;
      const module = device.createShaderModule({
        label: hasF16 ? 'oneill-mirror-glint.f16' : 'oneill-mirror-glint',
        code,
      });
      const layout = device.createBindGroupLayout({
        label: 'oneill-mirror-glint',
        entries: [
          {
            binding: 0,
            visibility: SHADER_STAGE_VERTEX | SHADER_STAGE_FRAGMENT,
            buffer: { type: 'uniform' },
          },
          {
            binding: 1,
            visibility: SHADER_STAGE_VERTEX | SHADER_STAGE_FRAGMENT,
            buffer: { type: 'uniform' },
          },
          {
            binding: 2,
            visibility: SHADER_STAGE_VERTEX | SHADER_STAGE_FRAGMENT,
            texture: { sampleType: 'depth' },
          },
        ],
      });
      const pipelineLayout = device.createPipelineLayout({ bindGroupLayouts: [layout] });
      const blendTargets: GPUColorTargetState[] = [
        {
          format: SCENE_COLOR_FORMAT,
          blend: {
            color: { srcFactor: 'one', dstFactor: 'one', operation: 'add' },
            alpha: { srcFactor: 'zero', dstFactor: 'one', operation: 'add' },
          },
        },
      ];
      const depthlessDesc: GPURenderPipelineDescriptor = {
        label: 'oneill-mirror-glint',
        layout: pipelineLayout,
        vertex: { module, entryPoint: 'vs', constants: { MG_HW_DEPTH: 0 } },
        fragment: {
          module,
          entryPoint: 'fs',
          constants: { MG_HW_DEPTH: 0 },
          targets: blendTargets,
        },
        primitive: { topology: 'triangle-list', cullMode: 'none' },
      };
      const roDepthDesc: GPURenderPipelineDescriptor = {
        label: 'oneill-mirror-glint (ro-depth)',
        layout: pipelineLayout,
        vertex: { module, entryPoint: 'vs', constants: { MG_HW_DEPTH: 1 } },
        fragment: {
          module,
          entryPoint: 'fs',
          constants: { MG_HW_DEPTH: 1 },
          targets: blendTargets,
        },
        primitive: { topology: 'triangle-list', cullMode: 'none' },
        depthStencil: {
          format: SCENE_DEPTH_FORMAT,
          depthWriteEnabled: false,
          depthCompare: 'greater-equal',
        },
      };
      const createPipe = (desc: GPURenderPipelineDescriptor) =>
        typeof device.createRenderPipelineAsync === 'function'
          ? device.createRenderPipelineAsync(desc)
          : device.createRenderPipeline(desc);
      const [depthlessPipeline, roDepthPipeline] = await Promise.all([
        createPipe(depthlessDesc),
        createPipe(roDepthDesc),
      ]);
      if (this.#pipeline || this.#initToken !== token || this.#destroyed) {
        return;
      }

      paramsBuffer = device.createBuffer({
        label: 'oneill-mirror-glint-uniforms',
        size: ONEILL_MIRROR_GLINT_UNIFORM_BYTES,
        usage: BUFFER_USAGE_UNIFORM | BUFFER_USAGE_COPY_DST,
      });

      this.#device = device;
      this.#layout = layout;
      this.#pipeline = depthlessPipeline;
      this.#readOnlyDepthPipeline = roDepthPipeline;
      this.#paramsBuffer = paramsBuffer;
      this.#usingF16 = hasF16;
      this.lastUsedF16 = hasF16;
      this.#hasUploadedUniforms = false;
    } catch (err) {
      safeDestroy(paramsBuffer);
      if (this.#initToken === token && !this.#pipeline) {
        this.destroy();
      }
      throw err;
    } finally {
      this.#compiling = false;
    }
  }

  #compileGpuResourcesSync(device: GPUDevice): boolean {
    if (typeof device.createRenderPipeline !== 'function' || this.#destroyed) return false;
    let paramsBuffer: GPUBuffer | null = null;
    try {
      const hasF16 =
        typeof device.features?.has === 'function' && device.features.has('shader-f16');
      const code = hasF16 ? ONEILL_MIRROR_GLINT_SHADER_F16_WGSL : ONEILL_MIRROR_GLINT_SHADER_WGSL;
      const module = device.createShaderModule({
        label: hasF16 ? 'oneill-mirror-glint.f16' : 'oneill-mirror-glint',
        code,
      });
      const layout = device.createBindGroupLayout({
        label: 'oneill-mirror-glint',
        entries: [
          {
            binding: 0,
            visibility: SHADER_STAGE_VERTEX | SHADER_STAGE_FRAGMENT,
            buffer: { type: 'uniform' },
          },
          {
            binding: 1,
            visibility: SHADER_STAGE_VERTEX | SHADER_STAGE_FRAGMENT,
            buffer: { type: 'uniform' },
          },
          {
            binding: 2,
            visibility: SHADER_STAGE_VERTEX | SHADER_STAGE_FRAGMENT,
            texture: { sampleType: 'depth' },
          },
        ],
      });
      const pipelineLayout = device.createPipelineLayout({ bindGroupLayouts: [layout] });
      const blendTargets: GPUColorTargetState[] = [
        {
          format: SCENE_COLOR_FORMAT,
          blend: {
            color: { srcFactor: 'one', dstFactor: 'one', operation: 'add' },
            alpha: { srcFactor: 'zero', dstFactor: 'one', operation: 'add' },
          },
        },
      ];
      const depthlessPipeline = device.createRenderPipeline({
        label: 'oneill-mirror-glint',
        layout: pipelineLayout,
        vertex: { module, entryPoint: 'vs', constants: { MG_HW_DEPTH: 0 } },
        fragment: {
          module,
          entryPoint: 'fs',
          constants: { MG_HW_DEPTH: 0 },
          targets: blendTargets,
        },
        primitive: { topology: 'triangle-list', cullMode: 'none' },
      });
      const roDepthPipeline = device.createRenderPipeline({
        label: 'oneill-mirror-glint (ro-depth)',
        layout: pipelineLayout,
        vertex: { module, entryPoint: 'vs', constants: { MG_HW_DEPTH: 1 } },
        fragment: {
          module,
          entryPoint: 'fs',
          constants: { MG_HW_DEPTH: 1 },
          targets: blendTargets,
        },
        primitive: { topology: 'triangle-list', cullMode: 'none' },
        depthStencil: {
          format: SCENE_DEPTH_FORMAT,
          depthWriteEnabled: false,
          depthCompare: 'greater-equal',
        },
      });
      paramsBuffer = device.createBuffer({
        label: 'oneill-mirror-glint-uniforms',
        size: ONEILL_MIRROR_GLINT_UNIFORM_BYTES,
        usage: BUFFER_USAGE_UNIFORM | BUFFER_USAGE_COPY_DST,
      });
      this.#layout = layout;
      this.#pipeline = depthlessPipeline;
      this.#readOnlyDepthPipeline = roDepthPipeline;
      this.#paramsBuffer = paramsBuffer;
      this.#usingF16 = hasF16;
      this.lastUsedF16 = hasF16;
      this.#hasUploadedUniforms = false;
      return true;
    } catch {
      safeDestroy(paramsBuffer);
      return false;
    }
  }

  setRing(ring: RingSpec): void {
    this.#ring = ring && typeof ring === 'object' ? ring : null;
    if (
      this.#ring &&
      this.#device &&
      !this.#destroyed &&
      !this.#pipeline &&
      !this.#compiling &&
      isCappedCylinder(this.#ring)
    ) {
      void this.#compileGpuResources(this.#device, this.#initToken).catch(() => {});
    }
  }

  encode(ctx: FrameContext): void {
    this.lastDrawCalls = 0;
    this.lastCoalesced = false;
    this.lastUploadedBytes = 0;

    const device = this.#device;
    const ring = ctx?.ring ?? this.#ring;
    if (this.#destroyed || !device || !ring || !ctx?.view || !ctx.depthView || !ctx.frameUniforms) {
      this.lastSkipReason = 'uninitialized';
      return;
    }

    if (!isCappedCylinder(ring)) {
      this.lastSkipReason = 'open-ring';
      return;
    }

    if (!this.#pipeline || !this.#layout || !this.#paramsBuffer) {
      if (!this.#compileGpuResourcesSync(device)) {
        if (!this.#compiling) {
          void this.#compileGpuResources(device, this.#initToken).catch(() => {});
        }
        this.lastSkipReason = 'uninitialized';
        return;
      }
    }

    const pipeline = this.#pipeline;
    const layout = this.#layout;
    const paramsBuffer = this.#paramsBuffer;
    if (!pipeline || !layout || !paramsBuffer) {
      this.lastSkipReason = 'uninitialized';
      return;
    }

    const hifiCtx = ctx as HifiFrameContext;
    const shared = hifiCtx.sharedColorPass;
    const sharedPipe = resolveSharedColorPipeline(shared, pipeline, this.#readOnlyDepthPipeline);
    if (
      !sharedPipe &&
      (!ctx.colorView || !ctx.encoder || typeof ctx.encoder.beginRenderPass !== 'function')
    ) {
      this.lastSkipReason = 'uninitialized';
      return;
    }

    const targetW = hifiCtx.targets?.internalWidth;
    const targetH = hifiCtx.targets?.internalHeight;
    const rawW =
      targetW !== undefined && Number.isFinite(targetW) && targetW >= 1 ? targetW : ctx.width;
    const rawH =
      targetH !== undefined && Number.isFinite(targetH) && targetH >= 1 ? targetH : ctx.height;
    const w = Number.isFinite(rawW) && rawW >= 1 ? Math.floor(rawW) : 0;
    const h = Number.isFinite(rawH) && rawH >= 1 ? Math.floor(rawH) : 0;

    const timeS = ctx.timeS ?? ctx.view.timeS;
    const packed = packOneillMirrorGlintInto(
      ring,
      ctx.view,
      timeS,
      w,
      h,
      this.#reducedMotion,
      this.#override,
      this.#scratch,
      this.#uniforms,
      this.#cylinderSources,
    );
    if (!packed.active) {
      this.lastSkipReason = packed.reason;
      return;
    }

    this.lastSkipReason = 'active';

    let uniformsChanged = !this.#hasUploadedUniforms;
    if (!uniformsChanged) {
      for (let i = 0; i < ONEILL_MIRROR_GLINT_UNIFORM_FLOATS; i++) {
        if (this.#uniforms[i] !== this.#lastUploadedUniforms[i]) {
          uniformsChanged = true;
          break;
        }
      }
    }
    if (uniformsChanged) {
      device.queue.writeBuffer(
        paramsBuffer,
        0,
        this.#uniforms.buffer,
        this.#uniforms.byteOffset,
        ONEILL_MIRROR_GLINT_UNIFORM_BYTES,
      );
      this.#lastUploadedUniforms.set(this.#uniforms);
      this.#hasUploadedUniforms = true;
      this.lastUploadedBytes = ONEILL_MIRROR_GLINT_UNIFORM_BYTES;
    }

    if (
      !this.#bindGroup ||
      this.#boundFrameUniforms !== ctx.frameUniforms ||
      this.#boundDepthView !== ctx.depthView
    ) {
      this.#bindGroup = device.createBindGroup({
        label: 'oneill-mirror-glint',
        layout,
        entries: [
          { binding: 0, resource: { buffer: ctx.frameUniforms } },
          { binding: 1, resource: { buffer: paramsBuffer } },
          { binding: 2, resource: ctx.depthView },
        ],
      });
      this.#boundFrameUniforms = ctx.frameUniforms;
      this.#boundDepthView = ctx.depthView;
    }

    if (shared && sharedPipe) {
      applySharedColorViewport(shared.encoder, targetW, targetH, ctx.width, ctx.height);
      shared.encoder.setPipeline(sharedPipe);
      shared.encoder.setBindGroup(0, this.#bindGroup);
      shared.encoder.draw(3, 1);
      this.lastDrawCalls = 1;
      this.lastCoalesced = true;
      return;
    }

    const standalonePipeline = this.#readOnlyDepthPipeline ?? pipeline;
    let rp: GPURenderPassEncoder | null = null;
    try {
      this.#colorAttachment.view = ctx.colorView;
      this.#depthAttachment.view = ctx.depthView;
      rp = ctx.encoder.beginRenderPass(this.#passDesc);
      applySharedColorViewport(rp, targetW, targetH, ctx.width, ctx.height);
      rp.setPipeline(standalonePipeline);
      rp.setBindGroup(0, this.#bindGroup);
      rp.draw(3, 1);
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
    this.#compiling = false;
    safeDestroy(this.#paramsBuffer);
    this.#paramsBuffer = null;
    this.#pipeline = null;
    this.#readOnlyDepthPipeline = null;
    this.#layout = null;
    this.#bindGroup = null;
    this.#boundFrameUniforms = null;
    this.#boundDepthView = null;
    this.#colorAttachment.view = undefined as unknown as GPUTextureView;
    this.#depthAttachment.view = undefined as unknown as GPUTextureView;
    this.#device = null;
    this.#usingF16 = false;
    this.lastUsedF16 = false;
    this.lastUploadedBytes = 0;
    this.#hasUploadedUniforms = false;
  }
}

export function createOneillMirrorGlintPass(
  opts: OneillMirrorGlintOptions = {},
): OneillMirrorGlintPass {
  return new OneillMirrorGlintPass(opts);
}

const factory: RenderPassFactory = () => createOneillMirrorGlintPass();
export default factory;
