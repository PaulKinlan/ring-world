// Auto-discovered O'Neill Cylinder Long-Axis End-Cap Atmospheric Depth Veil & Axial-Hub Sunlight Halo pass
// (`?flags=endcap-veil`, unused order 375 = PASS_ORDER.clouds + 65).
// Coalesces cleanly into depthless & `hasReadOnlyDepth` `ctx.sharedColorPass` via
// `createSharedColorPipelines`/`resolveSharedColorPipeline`, with dynres-safe `internalWidth`/`internalHeight`,
// automatic `shader-f16` + `f32` fallback, analytic barrel early-out before depth load, reversed-Z open-sky
// depth gate, strict 0-draw fast-skips, zero per-frame allocations, and exact 0-byte `reducedMotion`.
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
import endcapVeilBodyWgsl from './endcap-veil.wgsl?raw';
import { createEndcapVeilScratch, packEndcapVeilInto } from './model.ts';
import {
  ENDCAP_VEIL_FLAG,
  ENDCAP_VEIL_PASS_ORDER,
  ENDCAP_VEIL_UNIFORM_BYTES,
  ENDCAP_VEIL_UNIFORM_FLOATS,
  type EndcapVeilDebugOverride,
  type EndcapVeilMode,
  type EndcapVeilOptions,
  type EndcapVeilSkipReason,
} from './types.ts';

// Numeric WebGPU bitflags so Node unit tests run cleanly without DOM/WebGPU globals.
const SHADER_STAGE_VERTEX = 0x1;
const SHADER_STAGE_FRAGMENT = 0x2;
const BUFFER_USAGE_COPY_DST = 0x8;
const BUFFER_USAGE_UNIFORM = 0x40;

/** Feature flag gating this pass (`?flags=endcap-veil`). */
export const flag = ENDCAP_VEIL_FLAG;
export { ENDCAP_VEIL_PASS_ORDER };

const F32_ALIAS_WGSL = 'alias ev_f = f32;\nalias ev_vec3 = vec3<f32>;';
const F16_ALIAS_WGSL = 'enable f16;\nalias ev_f = f16;\nalias ev_vec3 = vec3<f16>;';

/** Full composed `f32` WGSL source for `EndcapVeilPass`. */
export const ENDCAP_VEIL_SHADER_WGSL = composeWgsl(
  F32_ALIAS_WGSL,
  FRAME_UNIFORMS_WGSL,
  endcapVeilBodyWgsl,
);

/** Full composed `shader-f16` WGSL source for `EndcapVeilPass`. */
export const ENDCAP_VEIL_SHADER_F16_WGSL = composeWgsl(
  F16_ALIAS_WGSL,
  FRAME_UNIFORMS_WGSL,
  endcapVeilBodyWgsl,
);

function safeDestroy(resource: { destroy(): void } | null | undefined): void {
  if (!resource) return;
  try {
    resource.destroy();
  } catch {
    // Ignore lost-device cleanup errors during teardown.
  }
}

export class EndcapVeilPass implements RenderPass {
  /** `?flags=cylinder-light-sources`: a closed cylinder's light comes from its own sources (`frameLightAtInto`), as the frame light does. */
  #cylinderSources = false;

  /** Called by the Renderer with the page flags each time the pass is mounted, before its first `encode`. */
  setRenderFlags(flags: ReadonlySet<string>): void {
    this.#cylinderSources = flags.has(CYLINDER_LIGHT_SOURCES_FLAG);
  }

  readonly name = 'endcap-veil';
  readonly order = ENDCAP_VEIL_PASS_ORDER;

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
  #override: EndcapVeilDebugOverride | null = null;
  #destroyed = false;
  #usingF16 = false;
  #compiling = false;

  readonly #uniforms = new Float32Array(ENDCAP_VEIL_UNIFORM_FLOATS);
  readonly #lastUploadedUniforms = new Float32Array(ENDCAP_VEIL_UNIFORM_FLOATS);
  #hasUploadedUniforms = false;
  readonly #scratch = createEndcapVeilScratch();

  readonly #colorAttachment: GPURenderPassColorAttachment = {
    view: undefined as unknown as GPUTextureView,
    loadOp: 'load',
    storeOp: 'store',
  };

  readonly #passDesc: GPURenderPassDescriptor = {
    label: 'endcap-veil',
    colorAttachments: [this.#colorAttachment],
  };

  lastDrawCalls = 0;
  lastCoalesced = false;
  lastSkipReason: EndcapVeilSkipReason = 'uninitialized';
  lastMode: EndcapVeilMode | null = null;
  lastBandPairs = 0;
  lastUploadedBytes = 0;
  lastUsedF16 = false;

  constructor(opts: EndcapVeilOptions = {}) {
    this.#reducedMotion = opts.reducedMotion === true;
  }

  get usingF16(): boolean {
    return this.#usingF16;
  }

  setReducedMotion(reduced: boolean): void {
    this.#reducedMotion = reduced === true;
  }

  setDebugOverride(override: EndcapVeilDebugOverride | null): void {
    this.#override = override;
  }

  async init(device: GPUDevice, ring?: RingSpec): Promise<void> {
    const token = ++this.#initToken;
    this.#destroyed = false;
    this.#compiling = false;
    this.#device = device;
    this.#ring = ring && typeof ring === 'object' ? ring : null;
    this.#pipeline = null;
    this.#readOnlyDepthPipeline = null;
    this.#layout = null;
    this.#bindGroup = null;
    this.#boundFrameUniforms = null;
    this.#boundDepthView = null;
    this.#hasUploadedUniforms = false;
    this.#usingF16 = false;
    this.lastUploadedBytes = 0;
    this.lastUsedF16 = false;
    safeDestroy(this.#paramsBuffer);
    this.#paramsBuffer = null;

    // Open rings never render O'Neill cylinder end-caps — skip eager boot-time GPU pipeline compile (#5009).
    if (this.#ring && !isCappedCylinder(this.#ring)) {
      return;
    }

    await this.#compileGpuResources(device, token);
  }

  async #compileGpuResources(device: GPUDevice, token: number): Promise<void> {
    if (this.#compiling || this.#pipeline || this.#initToken !== token || this.#destroyed) return;
    this.#compiling = true;
    let paramsBuffer: GPUBuffer | null = null;
    try {
      const hasF16 = device.features?.has('shader-f16') === true;
      const layout = device.createBindGroupLayout({
        label: 'endcap-veil',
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
      const createPipeline = (desc: GPURenderPipelineDescriptor) =>
        typeof device.createRenderPipelineAsync === 'function'
          ? device.createRenderPipelineAsync(desc)
          : device.createRenderPipeline(desc);

      const compilePipelines = async (
        useF16: boolean,
      ): Promise<{ depthless: GPURenderPipeline; readOnlyDepth: GPURenderPipeline } | null> => {
        const module = device.createShaderModule({
          label: useF16 ? 'endcap-veil-f16' : 'endcap-veil-f32',
          code: useF16 ? ENDCAP_VEIL_SHADER_F16_WGSL : ENDCAP_VEIL_SHADER_WGSL,
        });
        const baseDesc: GPURenderPipelineDescriptor = {
          label: 'endcap-veil',
          layout: pipelineLayout,
          vertex: { module, entryPoint: 'vs_main' },
          fragment: {
            module,
            entryPoint: 'fs_main',
            constants: { EV_HW_DEPTH: 0 },
            targets: [colorTarget],
          },
          primitive: { topology: 'triangle-list', cullMode: 'none' },
        };
        const roDesc: GPURenderPipelineDescriptor = {
          ...baseDesc,
          label: 'endcap-veil (ro-depth)',
          fragment: {
            module,
            entryPoint: 'fs_main',
            constants: { EV_HW_DEPTH: 1 },
            targets: [colorTarget],
          },
          depthStencil: {
            format: SCENE_DEPTH_FORMAT,
            depthWriteEnabled: false,
            depthCompare: 'greater-equal',
          },
        };
        const [depthless, readOnlyDepth] = await Promise.all([
          createPipeline(baseDesc),
          createPipeline(roDesc),
        ]);
        if (this.#pipeline || this.#initToken !== token || this.#destroyed) {
          return null;
        }
        return { depthless, readOnlyDepth };
      };

      let usedF16 = hasF16;
      let compiled: { depthless: GPURenderPipeline; readOnlyDepth: GPURenderPipeline } | null;
      if (hasF16) {
        try {
          compiled = await compilePipelines(true);
        } catch {
          if (this.#pipeline || this.#initToken !== token || this.#destroyed) {
            return;
          }
          usedF16 = false;
          compiled = await compilePipelines(false);
        }
      } else {
        compiled = await compilePipelines(false);
      }

      if (!compiled || this.#pipeline || this.#initToken !== token || this.#destroyed) {
        return;
      }

      paramsBuffer = device.createBuffer({
        label: 'endcap-veil-uniforms',
        size: ENDCAP_VEIL_UNIFORM_BYTES,
        usage: BUFFER_USAGE_UNIFORM | BUFFER_USAGE_COPY_DST,
      });
      if (this.#pipeline || this.#initToken !== token || this.#destroyed) {
        safeDestroy(paramsBuffer);
        return;
      }

      this.#device = device;
      this.#layout = layout;
      this.#pipeline = compiled.depthless;
      this.#readOnlyDepthPipeline = compiled.readOnlyDepth;
      this.#paramsBuffer = paramsBuffer;
      this.#usingF16 = usedF16;
      this.lastUsedF16 = usedF16;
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
      const hasF16 = device.features?.has('shader-f16') === true;
      const layout = device.createBindGroupLayout({
        label: 'endcap-veil',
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
          label: useF16 ? 'endcap-veil-f16' : 'endcap-veil-f32',
          code: useF16 ? ENDCAP_VEIL_SHADER_F16_WGSL : ENDCAP_VEIL_SHADER_WGSL,
        });
        const depthless = device.createRenderPipeline({
          label: 'endcap-veil',
          layout: pipelineLayout,
          vertex: { module, entryPoint: 'vs_main' },
          fragment: {
            module,
            entryPoint: 'fs_main',
            constants: { EV_HW_DEPTH: 0 },
            targets: [colorTarget],
          },
          primitive: { topology: 'triangle-list', cullMode: 'none' },
        });
        const readOnlyDepth = device.createRenderPipeline({
          label: 'endcap-veil (ro-depth)',
          layout: pipelineLayout,
          vertex: { module, entryPoint: 'vs_main' },
          fragment: {
            module,
            entryPoint: 'fs_main',
            constants: { EV_HW_DEPTH: 1 },
            targets: [colorTarget],
          },
          primitive: { topology: 'triangle-list', cullMode: 'none' },
          depthStencil: {
            format: SCENE_DEPTH_FORMAT,
            depthWriteEnabled: false,
            depthCompare: 'greater-equal',
          },
        });
        return { depthless, readOnlyDepth };
      };
      let usedF16 = hasF16;
      let compiled: { depthless: GPURenderPipeline; readOnlyDepth: GPURenderPipeline };
      if (hasF16) {
        try {
          compiled = buildSync(true);
        } catch {
          usedF16 = false;
          compiled = buildSync(false);
        }
      } else {
        compiled = buildSync(false);
      }
      paramsBuffer = device.createBuffer({
        label: 'endcap-veil-uniforms',
        size: ENDCAP_VEIL_UNIFORM_BYTES,
        usage: BUFFER_USAGE_UNIFORM | BUFFER_USAGE_COPY_DST,
      });
      this.#layout = layout;
      this.#pipeline = compiled.depthless;
      this.#readOnlyDepthPipeline = compiled.readOnlyDepth;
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
    this.lastMode = null;
    this.lastBandPairs = 0;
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
    const packed = packEndcapVeilInto(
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
      this.#scratch.result,
    );
    if (!packed.active) {
      this.lastSkipReason = packed.reason;
      return;
    }

    this.lastSkipReason = 'active';
    this.lastMode = packed.mode;
    this.lastBandPairs = packed.bandPairs;

    let dirty = !this.#hasUploadedUniforms;
    if (!dirty) {
      for (let i = 0; i < ENDCAP_VEIL_UNIFORM_FLOATS; i++) {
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
        ENDCAP_VEIL_UNIFORM_BYTES,
      );
      this.#lastUploadedUniforms.set(this.#uniforms);
      this.#hasUploadedUniforms = true;
      this.lastUploadedBytes = ENDCAP_VEIL_UNIFORM_BYTES;
    }

    if (
      !this.#bindGroup ||
      this.#boundFrameUniforms !== ctx.frameUniforms ||
      this.#boundDepthView !== ctx.depthView
    ) {
      this.#bindGroup = device.createBindGroup({
        label: 'endcap-veil',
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

    let rp: GPURenderPassEncoder | null = null;
    try {
      this.#colorAttachment.view = ctx.colorView;
      rp = ctx.encoder.beginRenderPass(this.#passDesc);
      applySharedColorViewport(rp, targetW, targetH, ctx.width, ctx.height);
      rp.setPipeline(pipeline);
      rp.setBindGroup(0, this.#bindGroup);
      rp.draw(3, 1);
      this.lastDrawCalls = 1;
    } finally {
      try {
        rp?.end();
      } finally {
        this.#colorAttachment.view = undefined as unknown as GPUTextureView;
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
    this.#device = null;
    this.#usingF16 = false;
    this.#hasUploadedUniforms = false;
    this.lastUploadedBytes = 0;
    this.lastUsedF16 = false;
  }
}

export function createEndcapVeilPass(opts: EndcapVeilOptions = {}): EndcapVeilPass {
  return new EndcapVeilPass(opts);
}

const factory: RenderPassFactory = () => createEndcapVeilPass();
export default factory;
