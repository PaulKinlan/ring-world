// Auto-discovered Sunset & Sunrise Atmospheric Dispersion Emerald Green Flash pass
// (`?flags=green-flash`, unused order 379 = PASS_ORDER.clouds + 69).
// Coalesces cleanly into depthless & `hasReadOnlyDepth` `ctx.sharedColorPass` via
// `createSharedColorPipelines`/`resolveSharedColorPipeline`, with dynres-safe `internalWidth`/`internalHeight`,
// automatic `shader-f16` + `f32` fallback, fast horizon & azimuth early-out before depth load,
// reversed-Z open-sky depth gate, strict 0-draw fast-skips, zero per-frame allocations, and exact 0-byte `reducedMotion`.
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
import { composeWgsl } from '../wgsl/index.ts';
import greenFlashBodyWgsl from './green-flash.wgsl?raw';
import { createGreenFlashScratch, packGreenFlashInto } from './model.ts';
import {
  GREEN_FLASH_FLAG,
  GREEN_FLASH_PASS_ORDER,
  GREEN_FLASH_UNIFORM_BYTES,
  GREEN_FLASH_UNIFORM_FLOATS,
  type GreenFlashDebugOverride,
  type GreenFlashOptions,
  type GreenFlashSkipReason,
} from './types.ts';

// Numeric WebGPU bitflags so Node unit tests run cleanly without DOM/WebGPU globals.
const SHADER_STAGE_VERTEX = 0x1;
const SHADER_STAGE_FRAGMENT = 0x2;
const BUFFER_USAGE_COPY_DST = 0x8;
const BUFFER_USAGE_UNIFORM = 0x40;

/** Feature flag gating this pass (`?flags=green-flash`). */
export const flag = GREEN_FLASH_FLAG;
export { GREEN_FLASH_PASS_ORDER };

const F32_ALIAS_WGSL = 'alias gf_f = f32;\nalias gf_vec3 = vec3<f32>;';
const F16_ALIAS_WGSL = 'enable f16;\nalias gf_f = f16;\nalias gf_vec3 = vec3<f16>;';

/** Full composed `f32` WGSL source for `GreenFlashPass`. */
export const GREEN_FLASH_SHADER_WGSL = composeWgsl(
  F32_ALIAS_WGSL,
  FRAME_UNIFORMS_WGSL,
  greenFlashBodyWgsl,
);

/** Full composed `shader-f16` WGSL source for `GreenFlashPass`. */
export const GREEN_FLASH_SHADER_F16_WGSL = composeWgsl(
  F16_ALIAS_WGSL,
  FRAME_UNIFORMS_WGSL,
  greenFlashBodyWgsl,
);

function safeDestroy(resource: { destroy(): void } | null | undefined): void {
  if (!resource) return;
  try {
    resource.destroy();
  } catch {
    // Ignore lost-device cleanup errors during teardown.
  }
}

export class GreenFlashPass implements RenderPass {
  /** `?flags=cylinder-light-sources`: a closed cylinder's light comes from its own sources (`frameLightAtInto`), as the frame light does. */
  #cylinderSources = false;

  /** Called by the Renderer with the page flags each time the pass is mounted, before its first `encode`. */
  setRenderFlags(flags: ReadonlySet<string>): void {
    this.#cylinderSources = flags.has(CYLINDER_LIGHT_SOURCES_FLAG);
  }

  readonly name = 'green-flash';
  readonly order = GREEN_FLASH_PASS_ORDER;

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
  #override: GreenFlashDebugOverride | null = null;
  #destroyed = false;
  #usingF16 = false;

  readonly #uniforms = new Float32Array(GREEN_FLASH_UNIFORM_FLOATS);
  readonly #uniformU32: Uint32Array;
  readonly #lastUniformU32 = new Uint32Array(GREEN_FLASH_UNIFORM_FLOATS);
  #hasUploadedUniforms = false;
  readonly #scratch = createGreenFlashScratch();

  readonly #colorAttachment: GPURenderPassColorAttachment = {
    view: undefined as unknown as GPUTextureView,
    loadOp: 'load',
    storeOp: 'store',
  };
  readonly #depthAttachment: GPURenderPassDepthStencilAttachment = {
    view: undefined as unknown as GPUTextureView,
    depthReadOnly: true,
  };

  readonly #passDesc: GPURenderPassDescriptor = {
    label: 'green-flash',
    colorAttachments: [this.#colorAttachment],
    depthStencilAttachment: this.#depthAttachment,
  };

  lastDrawCalls = 0;
  lastCoalesced = false;
  lastSkipReason: GreenFlashSkipReason = 'uninitialized';
  lastSunElevRad = 0;
  /** Bytes uploaded via `queue.writeBuffer` on the last frame (`0` when steady-state deduplicated). */
  lastUploadedBytes = 0;

  constructor(opts: GreenFlashOptions = {}) {
    this.#reducedMotion = opts.reducedMotion === true;
    this.#uniformU32 = new Uint32Array(
      this.#uniforms.buffer,
      this.#uniforms.byteOffset,
      GREEN_FLASH_UNIFORM_FLOATS,
    );
  }

  get usingF16(): boolean {
    return this.#usingF16;
  }

  setReducedMotion(reduced: boolean): void {
    this.#reducedMotion = reduced === true;
  }

  setDebugOverride(override: GreenFlashDebugOverride | null): void {
    this.#override = override;
  }

  async init(device: GPUDevice): Promise<void> {
    ++this.#initToken;
    this.#destroyed = false;
    this.#device = device;
    this.#pipeline = null;
    this.#readOnlyDepthPipeline = null;
    this.#layout = null;
    this.#bindGroup = null;
    this.#boundFrameUniforms = null;
    this.#boundDepthView = null;
    safeDestroy(this.#paramsBuffer);
    this.#paramsBuffer = null;
    this.#usingF16 = false;
    this.#hasUploadedUniforms = false;
  }

  /** Lazily pre-compiles GPU pipelines asynchronously (no-op if already compiled or destroyed). */
  warmupGpu(): Promise<void> {
    if (this.#destroyed || !this.#device || this.#pipeline !== null) {
      return Promise.resolve();
    }
    return this.#compileGpuResources(this.#device, this.#initToken);
  }

  async #compileGpuResources(device: GPUDevice, token: number): Promise<void> {
    const isStale = () => this.#initToken !== token || this.#destroyed || this.#pipeline !== null;
    let paramsBuffer: GPUBuffer | null = null;
    try {
      const wantsF16 = device.features?.has('shader-f16') === true;
      const layout = device.createBindGroupLayout({
        label: 'green-flash',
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
      const additiveTargets: GPUColorTargetState[] = [
        {
          format: SCENE_COLOR_FORMAT,
          blend: {
            color: { srcFactor: 'one', dstFactor: 'one', operation: 'add' },
            alpha: { srcFactor: 'zero', dstFactor: 'one', operation: 'add' },
          },
        },
      ];
      const createPipe = async (desc: GPURenderPipelineDescriptor): Promise<GPURenderPipeline> => {
        if (typeof device.createRenderPipelineAsync === 'function') {
          try {
            return await device.createRenderPipelineAsync(desc);
          } catch (asyncErr) {
            if (isStale()) throw asyncErr;
            if (typeof device.createRenderPipeline === 'function') {
              return device.createRenderPipeline(desc);
            }
            throw asyncErr;
          }
        }
        return device.createRenderPipeline(desc);
      };

      const compileVariant = async (
        useF16: boolean,
      ): Promise<readonly [GPURenderPipeline, GPURenderPipeline] | null> => {
        const module = device.createShaderModule({
          label: useF16 ? 'green-flash-f16' : 'green-flash-f32',
          code: useF16 ? GREEN_FLASH_SHADER_F16_WGSL : GREEN_FLASH_SHADER_WGSL,
        });
        const [depthlessPipe, roDepthPipe] = await Promise.all([
          createPipe({
            label: 'green-flash',
            layout: pipelineLayout,
            vertex: { module, entryPoint: 'vs_main', constants: { GF_HW_DEPTH: 0 } },
            fragment: {
              module,
              entryPoint: 'fs_main',
              constants: { GF_HW_DEPTH: 0 },
              targets: additiveTargets,
            },
            primitive: { topology: 'triangle-list', cullMode: 'none' },
          }),
          createPipe({
            label: 'green-flash (ro-depth)',
            layout: pipelineLayout,
            vertex: { module, entryPoint: 'vs_main', constants: { GF_HW_DEPTH: 1 } },
            fragment: {
              module,
              entryPoint: 'fs_main',
              constants: { GF_HW_DEPTH: 1 },
              targets: additiveTargets,
            },
            primitive: { topology: 'triangle-list', cullMode: 'none' },
            depthStencil: {
              format: SCENE_DEPTH_FORMAT,
              depthWriteEnabled: false,
              depthCompare: 'greater-equal',
            },
          }),
        ]);
        if (isStale()) {
          return null;
        }
        return [depthlessPipe, roDepthPipe] as const;
      };

      let usingF16 = wantsF16;
      let compiled: readonly [GPURenderPipeline, GPURenderPipeline] | null;
      try {
        compiled = await compileVariant(wantsF16);
      } catch (err) {
        if (!wantsF16 || isStale()) throw err;
        usingF16 = false;
        compiled = await compileVariant(false);
      }
      if (!compiled || isStale()) {
        return;
      }
      const [depthless, readOnlyDepth] = compiled;

      paramsBuffer = device.createBuffer({
        label: 'green-flash-uniforms',
        size: GREEN_FLASH_UNIFORM_BYTES,
        usage: BUFFER_USAGE_UNIFORM | BUFFER_USAGE_COPY_DST,
      });
      if (isStale()) {
        safeDestroy(paramsBuffer);
        return;
      }

      this.#layout = layout;
      this.#pipeline = depthless;
      this.#readOnlyDepthPipeline = readOnlyDepth;
      this.#paramsBuffer = paramsBuffer;
      this.#usingF16 = usingF16;
      this.#hasUploadedUniforms = false;
    } catch (err) {
      safeDestroy(paramsBuffer);
      if (this.#initToken === token && !this.#destroyed && !this.#pipeline) {
        this.destroy();
      }
      throw err;
    }
  }

  #compileGpuResourcesSync(device: GPUDevice): boolean {
    if (this.#pipeline && this.#layout && this.#paramsBuffer) return true;
    if (this.#destroyed) return false;
    if (typeof device.createRenderPipeline !== 'function') {
      void this.#compileGpuResources(device, this.#initToken).catch(() => {});
      return false;
    }
    let paramsBuffer: GPUBuffer | null = null;
    try {
      const wantsF16 = device.features?.has('shader-f16') === true;
      const layout = device.createBindGroupLayout({
        label: 'green-flash',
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
      const additiveTargets: GPUColorTargetState[] = [
        {
          format: SCENE_COLOR_FORMAT,
          blend: {
            color: { srcFactor: 'one', dstFactor: 'one', operation: 'add' },
            alpha: { srcFactor: 'zero', dstFactor: 'one', operation: 'add' },
          },
        },
      ];
      const buildSync = (useF16: boolean) => {
        const module = device.createShaderModule({
          label: useF16 ? 'green-flash-f16' : 'green-flash-f32',
          code: useF16 ? GREEN_FLASH_SHADER_F16_WGSL : GREEN_FLASH_SHADER_WGSL,
        });
        return [
          device.createRenderPipeline({
            label: 'green-flash',
            layout: pipelineLayout,
            vertex: { module, entryPoint: 'vs_main', constants: { GF_HW_DEPTH: 0 } },
            fragment: {
              module,
              entryPoint: 'fs_main',
              constants: { GF_HW_DEPTH: 0 },
              targets: additiveTargets,
            },
            primitive: { topology: 'triangle-list', cullMode: 'none' },
          }),
          device.createRenderPipeline({
            label: 'green-flash (ro-depth)',
            layout: pipelineLayout,
            vertex: { module, entryPoint: 'vs_main', constants: { GF_HW_DEPTH: 1 } },
            fragment: {
              module,
              entryPoint: 'fs_main',
              constants: { GF_HW_DEPTH: 1 },
              targets: additiveTargets,
            },
            primitive: { topology: 'triangle-list', cullMode: 'none' },
            depthStencil: {
              format: SCENE_DEPTH_FORMAT,
              depthWriteEnabled: false,
              depthCompare: 'greater-equal',
            },
          }),
        ] as const;
      };
      let usingF16 = wantsF16;
      let compiled: readonly [GPURenderPipeline, GPURenderPipeline];
      try {
        compiled = buildSync(wantsF16);
      } catch {
        if (!wantsF16) return false;
        usingF16 = false;
        compiled = buildSync(false);
      }
      paramsBuffer = device.createBuffer({
        label: 'green-flash-uniforms',
        size: GREEN_FLASH_UNIFORM_BYTES,
        usage: BUFFER_USAGE_UNIFORM | BUFFER_USAGE_COPY_DST,
      });
      this.#layout = layout;
      this.#pipeline = compiled[0];
      this.#readOnlyDepthPipeline = compiled[1];
      this.#paramsBuffer = paramsBuffer;
      this.#usingF16 = usingF16;
      this.#hasUploadedUniforms = false;
      return true;
    } catch {
      safeDestroy(paramsBuffer);
      return false;
    }
  }

  setRing(ring: RingSpec): void {
    this.#ring = ring && typeof ring === 'object' ? ring : null;
  }

  encode(ctx: FrameContext): void {
    this.lastDrawCalls = 0;
    this.lastCoalesced = false;
    this.lastUploadedBytes = 0;

    const device = this.#device;
    const ring = ctx?.ring ?? this.#ring;
    const hifiCtx = ctx as HifiFrameContext;
    const shared = hifiCtx?.sharedColorPass;
    const canCoalesce = Boolean(shared?.encoder && (!shared.hasDepth || shared.hasReadOnlyDepth));
    if (
      this.#destroyed ||
      !device ||
      !ring ||
      !ctx?.view ||
      !ctx.frameUniforms ||
      !ctx.depthView ||
      (!canCoalesce &&
        (!ctx.colorView || !ctx.encoder || typeof ctx.encoder.beginRenderPass !== 'function'))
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
    const packed = packGreenFlashInto(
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
    this.lastSunElevRad = packed.sunElevRad;
    if (!packed.active) {
      this.lastSkipReason = packed.reason;
      return;
    }

    if (!this.#pipeline && !this.#compileGpuResourcesSync(device)) {
      this.lastSkipReason = 'uninitialized';
      return;
    }
    const pipeline = this.#pipeline;
    const layout = this.#layout;
    const paramsBuffer = this.#paramsBuffer;
    if (!pipeline || !layout || !paramsBuffer) {
      this.lastSkipReason = 'uninitialized';
      return;
    }
    const sharedPipe = resolveSharedColorPipeline(shared, pipeline, this.#readOnlyDepthPipeline);
    if (
      !sharedPipe &&
      (!ctx.colorView || !ctx.encoder || typeof ctx.encoder.beginRenderPass !== 'function')
    ) {
      this.lastSkipReason = 'uninitialized';
      return;
    }

    this.lastSkipReason = 'active';

    let uniformsChanged = !this.#hasUploadedUniforms;
    if (!uniformsChanged) {
      for (let i = 0; i < GREEN_FLASH_UNIFORM_FLOATS; i++) {
        if (this.#uniformU32[i] !== this.#lastUniformU32[i]) {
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
        GREEN_FLASH_UNIFORM_BYTES,
      );
      this.#lastUniformU32.set(this.#uniformU32);
      this.#hasUploadedUniforms = true;
      this.lastUploadedBytes = GREEN_FLASH_UNIFORM_BYTES;
    }

    if (
      !this.#bindGroup ||
      this.#boundFrameUniforms !== ctx.frameUniforms ||
      this.#boundDepthView !== ctx.depthView
    ) {
      this.#bindGroup = device.createBindGroup({
        label: 'green-flash',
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

    const standalonePipe = this.#readOnlyDepthPipeline ?? pipeline;
    let rp: GPURenderPassEncoder | null = null;
    try {
      this.#colorAttachment.view = ctx.colorView;
      this.#depthAttachment.view = ctx.depthView;
      rp = ctx.encoder.beginRenderPass(this.#passDesc);
      applySharedColorViewport(rp, targetW, targetH, ctx.width, ctx.height);
      rp.setPipeline(standalonePipe);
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
    safeDestroy(this.#paramsBuffer);
    this.#paramsBuffer = null;
    this.#pipeline = null;
    this.#readOnlyDepthPipeline = null;
    this.#layout = null;
    this.#bindGroup = null;
    this.#boundFrameUniforms = null;
    this.#boundDepthView = null;
    this.#hasUploadedUniforms = false;
    this.#colorAttachment.view = undefined as unknown as GPUTextureView;
    this.#depthAttachment.view = undefined as unknown as GPUTextureView;
    this.#device = null;
    this.#usingF16 = false;
    this.lastUploadedBytes = 0;
  }
}

export function createGreenFlashPass(opts: GreenFlashOptions = {}): GreenFlashPass {
  return new GreenFlashPass(opts);
}

const factory: RenderPassFactory = () => createGreenFlashPass();
export default factory;
