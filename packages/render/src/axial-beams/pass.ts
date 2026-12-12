// Auto-discovered O'Neill Cylinder Window-Strip Mirror Sunbeams & Axial Light Curtains (`?flags=axial-beams`).
// Runs at order 345 (`PASS_ORDER.clouds + 35`), coalescing cleanly into `ctx.sharedColorPass`
// (both depthless and read-only-depth) via `createSharedColorPipelines`/`resolveSharedColorPipeline`,
// with automatic `shader-f16` + `f32` fallback, strict 0-draw fast-skip on open rings/vacuum/night,
// zero per-frame allocations, and exact 0-byte `reducedMotion` freeze.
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
import { CYLINDER_LIGHT_SOURCES_FLAG } from '../sky/cylinder-sources.ts';
import { isCappedCylinder } from '../sky/oneill.ts';
import { composeWgsl } from '../wgsl/index.ts';
import axialBeamsBodyWgsl from './axial-beams.wgsl?raw';
import { createAxialBeamsScratch, packAxialBeamsInto } from './model.ts';
import {
  AXIAL_BEAMS_FLAG,
  AXIAL_BEAMS_PASS_ORDER,
  AXIAL_BEAMS_UNIFORM_BYTES,
  AXIAL_BEAMS_UNIFORM_FLOATS,
  type AxialBeamsDebugOverride,
  type AxialBeamsMode,
  type AxialBeamsOptions,
  type AxialBeamsSkipReason,
} from './types.ts';

// Numeric WebGPU bitflags so Node unit tests run cleanly without DOM/WebGPU globals.
const SHADER_STAGE_VERTEX = 0x1;
const SHADER_STAGE_FRAGMENT = 0x2;
const BUFFER_USAGE_COPY_DST = 0x8;
const BUFFER_USAGE_UNIFORM = 0x40;

/** Feature flag gating this pass (`?flags=axial-beams`). */
export const flag = AXIAL_BEAMS_FLAG;
export { AXIAL_BEAMS_PASS_ORDER };

const F32_ALIAS_WGSL = 'alias ab_f = f32;\nalias ab_vec3 = vec3<f32>;';
const F16_ALIAS_WGSL = 'enable f16;\nalias ab_f = f16;\nalias ab_vec3 = vec3<f16>;';

/** Full composed `f32` WGSL source for `AxialBeamsPass`. */
export const AXIAL_BEAMS_SHADER_WGSL = composeWgsl(
  F32_ALIAS_WGSL,
  FRAME_UNIFORMS_WGSL,
  axialBeamsBodyWgsl,
);

/** Full composed `shader-f16` WGSL source for `AxialBeamsPass`. */
export const AXIAL_BEAMS_SHADER_F16_WGSL = composeWgsl(
  F16_ALIAS_WGSL,
  FRAME_UNIFORMS_WGSL,
  axialBeamsBodyWgsl,
);

function safeDestroy(resource: { destroy(): void } | null | undefined): void {
  if (!resource) return;
  try {
    resource.destroy();
  } catch {
    // Ignore lost-device cleanup errors during teardown.
  }
}

export class AxialBeamsPass implements RenderPass {
  /** `?flags=cylinder-light-sources`: a closed cylinder's light comes from its own sources (`frameLightAtInto`), as the frame light does. */
  #cylinderSources = false;

  /** Called by the Renderer with the page flags each time the pass is mounted, before its first `encode`. */
  setRenderFlags(flags: ReadonlySet<string>): void {
    this.#cylinderSources = flags.has(CYLINDER_LIGHT_SOURCES_FLAG);
  }

  readonly name = 'axial-beams';
  readonly order = AXIAL_BEAMS_PASS_ORDER;

  #initToken = 0;
  #device: GPUDevice | null = null;
  #pipelineOptB: GPURenderPipeline | null = null;
  #readOnlyDepthOptB: GPURenderPipeline | null = null;
  #pipelineOptA: GPURenderPipeline | null = null;
  #readOnlyDepthOptA: GPURenderPipeline | null = null;
  #layout: GPUBindGroupLayout | null = null;
  #paramsBuffer: GPUBuffer | null = null;
  #bindGroup: GPUBindGroup | null = null;
  #boundFrameUniforms: GPUBuffer | null = null;
  #boundDepthView: GPUTextureView | null = null;
  #ring: RingSpec | null = null;
  #reducedMotion: boolean;
  #override: AxialBeamsDebugOverride | null = null;
  #frameCounter = 0;
  #destroyed = false;
  #usingF16 = false;
  #compiling = false;

  readonly #uniforms = new Float32Array(AXIAL_BEAMS_UNIFORM_FLOATS);
  readonly #lastUploadedUniforms = new Float32Array(AXIAL_BEAMS_UNIFORM_FLOATS);
  #hasUploadedUniforms = false;
  readonly #scratch = createAxialBeamsScratch();
  readonly #colorAttachment: GPURenderPassColorAttachment = {
    view: undefined as unknown as GPUTextureView,
    loadOp: 'load',
    storeOp: 'store',
  };
  readonly #passDesc: GPURenderPassDescriptor;

  /** Last frame's encoded draw call count (`0` when fast-skipped). */
  lastDrawCalls = 0;
  /** Last frame's skip/active reason for tests & diagnostics. */
  lastSkipReason: AxialBeamsSkipReason = 'uninitialized';
  /** Active cylinder mode rendered on the last frame (`'option-a' | 'option-b' | null`). */
  lastMode: AxialBeamsMode | null = null;
  /** True when the last active draw coalesced into `ctx.sharedColorPass`. */
  lastCoalesced = false;
  /** Bytes uploaded via `queue.writeBuffer` on the last frame (`0` on steady-state `reducedMotion`). */
  lastUploadedBytes = 0;
  /** True when the active pipeline was compiled with `shader-f16`. */
  lastUsedF16 = false;

  constructor(opts: AxialBeamsOptions = {}) {
    this.#reducedMotion = Boolean(opts.reducedMotion);
    this.#passDesc = {
      label: 'axial-beams',
      colorAttachments: [this.#colorAttachment],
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

  setDebugOverride(override: AxialBeamsDebugOverride | null): void {
    this.#override = override;
  }

  async init(device: GPUDevice, ring: RingSpec): Promise<void> {
    this.destroy();
    const token = ++this.#initToken;
    this.#destroyed = false;
    if (!ring || typeof ring !== 'object') return;
    this.#device = device;
    this.#ring = ring;
    // Open rings never render O'Neill cylinder axial window beams — skip eager 4-pipeline boot compile (#5009).
    if (!isCappedCylinder(ring)) return;
    await this.#compileGpuResources(device, token);
  }

  async #compileGpuResources(device: GPUDevice, token: number): Promise<void> {
    if (this.#compiling || this.#pipelineOptB || this.#initToken !== token || this.#destroyed) {
      return;
    }
    this.#compiling = true;
    let paramsBuffer: GPUBuffer | null = null;
    try {
      const hasF16 =
        typeof device.features?.has === 'function' && device.features.has('shader-f16');
      const layout = device.createBindGroupLayout({
        label: 'axial-beams',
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
            visibility: SHADER_STAGE_FRAGMENT,
            texture: { sampleType: 'depth' },
          },
        ],
      });
      const pipelineLayout = device.createPipelineLayout({ bindGroupLayouts: [layout] });
      const colorTarget: GPUColorTargetState = {
        format: SCENE_COLOR_FORMAT,
        blend: {
          color: { srcFactor: 'one', dstFactor: 'one', operation: 'add' },
          alpha: { srcFactor: 'zero', dstFactor: 'one', operation: 'add' },
        },
      };
      const abortCheck = () =>
        this.#pipelineOptB !== null || this.#initToken !== token || this.#destroyed;
      const createPipe = (desc: GPURenderPipelineDescriptor) =>
        typeof device.createRenderPipelineAsync === 'function'
          ? device.createRenderPipelineAsync(desc)
          : device.createRenderPipeline(desc);

      const compileAllPipelines = async (useF16: boolean) => {
        const module = device.createShaderModule({
          label: useF16 ? 'axial-beams.f16' : 'axial-beams',
          code: useF16 ? AXIAL_BEAMS_SHADER_F16_WGSL : AXIAL_BEAMS_SHADER_WGSL,
        });
        const baseDescOptB: GPURenderPipelineDescriptor = {
          label: 'axial-beams-optB',
          layout: pipelineLayout,
          vertex: { module, entryPoint: 'vs' },
          fragment: {
            module,
            entryPoint: 'fs',
            constants: { AB_OPTION_B: 1 },
            targets: [colorTarget],
          },
          primitive: { topology: 'triangle-list', cullMode: 'none' },
        };
        const roDescOptB: GPURenderPipelineDescriptor = {
          ...baseDescOptB,
          label: 'axial-beams-optB (ro-depth)',
          depthStencil: READ_ONLY_DEPTH_STENCIL,
        };
        const baseDescOptA: GPURenderPipelineDescriptor = {
          ...baseDescOptB,
          label: 'axial-beams-optA',
          fragment: {
            module,
            entryPoint: 'fs',
            constants: { AB_OPTION_B: 0 },
            targets: [colorTarget],
          },
        };
        const roDescOptA: GPURenderPipelineDescriptor = {
          ...baseDescOptA,
          label: 'axial-beams-optA (ro-depth)',
          depthStencil: READ_ONLY_DEPTH_STENCIL,
        };
        const [optBDepthless, optBRo, optADepthless, optARo] = await Promise.all([
          createPipe(baseDescOptB),
          createPipe(roDescOptB),
          createPipe(baseDescOptA),
          createPipe(roDescOptA),
        ]);
        if (abortCheck()) {
          return null;
        }
        return {
          pipesOptB: { depthless: optBDepthless, readOnlyDepth: optBRo },
          pipesOptA: { depthless: optADepthless, readOnlyDepth: optARo },
        };
      };

      let usedF16 = hasF16;
      let compiled: Awaited<ReturnType<typeof compileAllPipelines>>;
      if (hasF16) {
        try {
          compiled = await compileAllPipelines(true);
        } catch {
          if (abortCheck()) {
            return;
          }
          usedF16 = false;
          compiled = await compileAllPipelines(false);
        }
      } else {
        compiled = await compileAllPipelines(false);
      }

      if (!compiled || abortCheck()) {
        return;
      }

      paramsBuffer = device.createBuffer({
        label: 'axial-beams-uniforms',
        size: AXIAL_BEAMS_UNIFORM_BYTES,
        usage: BUFFER_USAGE_UNIFORM | BUFFER_USAGE_COPY_DST,
      });
      if (abortCheck()) {
        safeDestroy(paramsBuffer);
        return;
      }

      this.#device = device;
      this.#layout = layout;
      this.#pipelineOptB = compiled.pipesOptB.depthless;
      this.#readOnlyDepthOptB = compiled.pipesOptB.readOnlyDepth;
      this.#pipelineOptA = compiled.pipesOptA.depthless;
      this.#readOnlyDepthOptA = compiled.pipesOptA.readOnlyDepth;
      this.#paramsBuffer = paramsBuffer;
      this.#usingF16 = usedF16;
      this.lastUsedF16 = usedF16;
    } catch (err) {
      safeDestroy(paramsBuffer);
      if (this.#initToken === token && !this.#pipelineOptB) {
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
      const layout = device.createBindGroupLayout({
        label: 'axial-beams',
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
            visibility: SHADER_STAGE_FRAGMENT,
            texture: { sampleType: 'depth' },
          },
        ],
      });
      const pipelineLayout = device.createPipelineLayout({ bindGroupLayouts: [layout] });
      const colorTarget: GPUColorTargetState = {
        format: SCENE_COLOR_FORMAT,
        blend: {
          color: { srcFactor: 'one', dstFactor: 'one', operation: 'add' },
          alpha: { srcFactor: 'zero', dstFactor: 'one', operation: 'add' },
        },
      };
      const buildSync = (useF16: boolean) => {
        const module = device.createShaderModule({
          label: useF16 ? 'axial-beams.f16' : 'axial-beams',
          code: useF16 ? AXIAL_BEAMS_SHADER_F16_WGSL : AXIAL_BEAMS_SHADER_WGSL,
        });
        const baseDescOptB: GPURenderPipelineDescriptor = {
          label: 'axial-beams-optB',
          layout: pipelineLayout,
          vertex: { module, entryPoint: 'vs' },
          fragment: {
            module,
            entryPoint: 'fs',
            constants: { AB_OPTION_B: 1 },
            targets: [colorTarget],
          },
          primitive: { topology: 'triangle-list', cullMode: 'none' },
        };
        const baseDescOptA: GPURenderPipelineDescriptor = {
          ...baseDescOptB,
          label: 'axial-beams-optA',
          fragment: {
            module,
            entryPoint: 'fs',
            constants: { AB_OPTION_B: 0 },
            targets: [colorTarget],
          },
        };
        return {
          optBDepthless: device.createRenderPipeline(baseDescOptB),
          optBRo: device.createRenderPipeline({
            ...baseDescOptB,
            label: 'axial-beams-optB (ro-depth)',
            depthStencil: READ_ONLY_DEPTH_STENCIL,
          }),
          optADepthless: device.createRenderPipeline(baseDescOptA),
          optARo: device.createRenderPipeline({
            ...baseDescOptA,
            label: 'axial-beams-optA (ro-depth)',
            depthStencil: READ_ONLY_DEPTH_STENCIL,
          }),
        };
      };
      let usedF16 = hasF16;
      let built: ReturnType<typeof buildSync>;
      if (hasF16) {
        try {
          built = buildSync(true);
        } catch {
          usedF16 = false;
          built = buildSync(false);
        }
      } else {
        built = buildSync(false);
      }
      paramsBuffer = device.createBuffer({
        label: 'axial-beams-uniforms',
        size: AXIAL_BEAMS_UNIFORM_BYTES,
        usage: BUFFER_USAGE_UNIFORM | BUFFER_USAGE_COPY_DST,
      });
      this.#layout = layout;
      this.#pipelineOptB = built.optBDepthless;
      this.#readOnlyDepthOptB = built.optBRo;
      this.#pipelineOptA = built.optADepthless;
      this.#readOnlyDepthOptA = built.optARo;
      this.#paramsBuffer = paramsBuffer;
      this.#usingF16 = usedF16;
      this.lastUsedF16 = usedF16;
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
      !this.#pipelineOptB &&
      !this.#compiling &&
      isCappedCylinder(this.#ring)
    ) {
      void this.#compileGpuResources(this.#device, this.#initToken).catch(() => {});
    }
  }

  encode(ctx: FrameContext): void {
    this.lastDrawCalls = 0;
    this.lastCoalesced = false;
    this.lastMode = null;
    this.lastUploadedBytes = 0;

    const device = this.#device;
    const ring = ctx?.ring ?? this.#ring;
    if (this.#destroyed || !device || !ring || !ctx?.view || !ctx.frameUniforms || !ctx.depthView) {
      this.lastSkipReason = 'uninitialized';
      return;
    }

    if (!isCappedCylinder(ring)) {
      this.lastSkipReason = 'open-ring';
      return;
    }

    if (!this.#pipelineOptB || !this.#pipelineOptA || !this.#layout || !this.#paramsBuffer) {
      if (!this.#compileGpuResourcesSync(device)) {
        if (!this.#compiling) {
          void this.#compileGpuResources(device, this.#initToken).catch(() => {});
        }
        this.lastSkipReason = 'uninitialized';
        return;
      }
    }

    const pipelineOptB = this.#pipelineOptB;
    const pipelineOptA = this.#pipelineOptA;
    const layout = this.#layout;
    const paramsBuffer = this.#paramsBuffer;
    if (!pipelineOptB || !pipelineOptA || !layout || !paramsBuffer) {
      this.lastSkipReason = 'uninitialized';
      return;
    }

    const hifiCtx = ctx as HifiFrameContext;
    const shared = hifiCtx.sharedColorPass;
    const hasCoalescedDepthless = Boolean(shared?.encoder && !shared.hasDepth);
    const hasCoalescedRo = Boolean(
      shared?.encoder &&
        shared.hasDepth &&
        shared.hasReadOnlyDepth &&
        this.#readOnlyDepthOptB &&
        this.#readOnlyDepthOptA,
    );
    if (
      !hasCoalescedDepthless &&
      !hasCoalescedRo &&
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
    const ctxFrameIdx = (ctx as { frameIndex?: number }).frameIndex;
    const frameIndex =
      typeof ctxFrameIdx === 'number' && Number.isFinite(ctxFrameIdx)
        ? ctxFrameIdx
        : this.#reducedMotion
          ? 0
          : this.#frameCounter++;

    const packed = packAxialBeamsInto(
      ring,
      ctx.view,
      timeS,
      w,
      h,
      frameIndex,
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
    this.lastMode = packed.mode;
    const isOptB = packed.mode === 'option-b';
    const pipeline = isOptB ? pipelineOptB : pipelineOptA;
    const roPipeline = isOptB ? this.#readOnlyDepthOptB : this.#readOnlyDepthOptA;

    let dirty = !this.#hasUploadedUniforms;
    if (!dirty) {
      for (let i = 0; i < AXIAL_BEAMS_UNIFORM_FLOATS; i++) {
        if (this.#uniforms[i] !== this.#lastUploadedUniforms[i]) {
          dirty = true;
          break;
        }
      }
    }
    if (dirty) {
      device.queue.writeBuffer(
        paramsBuffer,
        0,
        this.#uniforms.buffer,
        this.#uniforms.byteOffset,
        AXIAL_BEAMS_UNIFORM_BYTES,
      );
      this.#lastUploadedUniforms.set(this.#uniforms);
      this.#hasUploadedUniforms = true;
      this.lastUploadedBytes = AXIAL_BEAMS_UNIFORM_BYTES;
    }

    if (
      !this.#bindGroup ||
      this.#boundFrameUniforms !== ctx.frameUniforms ||
      this.#boundDepthView !== ctx.depthView
    ) {
      this.#bindGroup = device.createBindGroup({
        label: 'axial-beams',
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

    const sharedPipe = resolveSharedColorPipeline(shared, pipeline, roPipeline);
    if (shared && sharedPipe) {
      applySharedColorViewport(shared.encoder, targetW, targetH, ctx.width, ctx.height);
      shared.encoder.setPipeline(sharedPipe);
      shared.encoder.setBindGroup(0, this.#bindGroup);
      shared.encoder.draw(3, 1);
      this.lastDrawCalls = 1;
      this.lastCoalesced = true;
      return;
    }

    try {
      this.#colorAttachment.view = ctx.colorView;
      let rp: GPURenderPassEncoder | null = null;
      try {
        rp = ctx.encoder.beginRenderPass(this.#passDesc);
        applySharedColorViewport(rp, targetW, targetH, ctx.width, ctx.height);
        rp.setPipeline(pipeline);
        rp.setBindGroup(0, this.#bindGroup);
        rp.draw(3, 1);
        this.lastDrawCalls = 1;
      } finally {
        rp?.end();
      }
    } finally {
      this.#colorAttachment.view = undefined as unknown as GPUTextureView;
    }
  }

  destroy(): void {
    this.#initToken++;
    this.#destroyed = true;
    this.#compiling = false;
    safeDestroy(this.#paramsBuffer);
    this.#paramsBuffer = null;
    this.#pipelineOptB = null;
    this.#readOnlyDepthOptB = null;
    this.#pipelineOptA = null;
    this.#readOnlyDepthOptA = null;
    this.#layout = null;
    this.#bindGroup = null;
    this.#boundFrameUniforms = null;
    this.#boundDepthView = null;
    this.#colorAttachment.view = undefined as unknown as GPUTextureView;
    this.#device = null;
    this.#usingF16 = false;
    this.#hasUploadedUniforms = false;
    this.lastUploadedBytes = 0;
    this.lastUsedF16 = false;
  }
}

export function createAxialBeamsPass(opts: AxialBeamsOptions = {}): AxialBeamsPass {
  return new AxialBeamsPass(opts);
}

const factory: RenderPassFactory = () => createAxialBeamsPass();
export default factory;
