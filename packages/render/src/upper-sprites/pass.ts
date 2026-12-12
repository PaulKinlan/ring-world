// Auto-discovered Nocturnal Mesospheric Red Sprites & Blue Jets render pass
// (`?flags=upper-sprites`, unused order 398 = PASS_ORDER.clouds + 88).
// Coalesces cleanly into depthless (`US_HW_DEPTH = 0`) & `hasReadOnlyDepth` (`US_HW_DEPTH = 1`,
// `depthCompare: 'greater-equal'`) `ctx.sharedColorPass` via `resolveSharedColorPipeline`,
// with dynres-safe 5-arg `applySharedColorViewport`, automatic `shader-f16` + `f32` fallback,
// tight vertical elevation quad + Option B early-outs, WCAG 2.3.1 calm slow bloom (<= 0.22 Hz),
// strict 0-draw skips, zero per-frame allocations, and exact 0-byte `reducedMotion` freeze.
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
import { createUpperSpritesScratch, packUpperSpritesInto } from './model.ts';
import {
  UPPER_SPRITES_FLAG,
  UPPER_SPRITES_PASS_ORDER,
  UPPER_SPRITES_UNIFORM_BYTES,
  UPPER_SPRITES_UNIFORM_FLOATS,
  type UpperSpritesDebugOverride,
  type UpperSpritesHabitatMode,
  type UpperSpritesOptions,
  type UpperSpritesSkipReason,
} from './types.ts';
import upperSpritesBodyWgsl from './upper-sprites.wgsl?raw';

// Numeric WebGPU bitflags so Node unit tests run cleanly without DOM/WebGPU globals.
const SHADER_STAGE_VERTEX = 0x1;
const SHADER_STAGE_FRAGMENT = 0x2;
const BUFFER_USAGE_COPY_DST = 0x8;
const BUFFER_USAGE_UNIFORM = 0x40;

/** Feature flag gating this pass (`?flags=upper-sprites`). */
export const flag = UPPER_SPRITES_FLAG;
export { UPPER_SPRITES_PASS_ORDER };

const F32_ALIAS_WGSL = 'alias us_f = f32;\nalias us_vec3 = vec3<f32>;';
const F16_ALIAS_WGSL = 'enable f16;\nalias us_f = f16;\nalias us_vec3 = vec3<f16>;';

/** Builds `UpperSpritesPass` WGSL source with optional `shader-f16` precision aliases. */
export function buildUpperSpritesShaderWgsl(useF16 = false): string {
  return composeWgsl(
    useF16 ? F16_ALIAS_WGSL : F32_ALIAS_WGSL,
    FRAME_UNIFORMS_WGSL,
    upperSpritesBodyWgsl,
  );
}

/** Full composed `f32` WGSL source for `UpperSpritesPass`. */
export const UPPER_SPRITES_SHADER_WGSL = buildUpperSpritesShaderWgsl(false);

/** Full composed `shader-f16` WGSL source for `UpperSpritesPass`. */
export const UPPER_SPRITES_SHADER_F16_WGSL = buildUpperSpritesShaderWgsl(true);

function safeDestroy(resource: { destroy(): void } | null | undefined): void {
  if (!resource) return;
  try {
    resource.destroy();
  } catch {
    // Ignore lost-device cleanup errors during teardown.
  }
}

export class UpperSpritesPass implements RenderPass {
  /** `?flags=cylinder-light-sources`: a closed cylinder's light comes from its own sources (`frameLightAtInto`), as the frame light does. */
  #cylinderSources = false;

  /** Called by the Renderer with the page flags each time the pass is mounted, before its first `encode`. */
  setRenderFlags(flags: ReadonlySet<string>): void {
    this.#cylinderSources = flags.has(CYLINDER_LIGHT_SOURCES_FLAG);
  }

  readonly name = 'upper-sprites';
  readonly order = UPPER_SPRITES_PASS_ORDER;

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
  #override: UpperSpritesDebugOverride | null = null;
  #destroyed = false;
  #usingF16 = false;

  readonly #uniforms = new Float32Array(UPPER_SPRITES_UNIFORM_FLOATS);
  readonly #uniformU32 = new Uint32Array(
    this.#uniforms.buffer,
    this.#uniforms.byteOffset,
    UPPER_SPRITES_UNIFORM_FLOATS,
  );
  readonly #lastUniformU32 = new Uint32Array(UPPER_SPRITES_UNIFORM_FLOATS);
  #hasUploadedUniforms = false;
  readonly #scratch = createUpperSpritesScratch();

  readonly #colorAttachment: GPURenderPassColorAttachment = {
    view: undefined as unknown as GPUTextureView,
    loadOp: 'load',
    storeOp: 'store',
  };

  readonly #passDesc: GPURenderPassDescriptor = {
    label: 'upper-sprites',
    colorAttachments: [this.#colorAttachment],
  };

  lastDrawCalls = 0;
  lastCoalesced = false;
  lastSkipReason: UpperSpritesSkipReason = 'uninitialized';
  lastHabitatMode: UpperSpritesHabitatMode | null = null;
  lastBandPairs = 0;
  lastSunElevRad = 0;
  /** Uniform bytes uploaded via `writeBuffer` on the last frame (`0` on skip or steady-state dedup). */
  lastUploadedBytes = 0;

  constructor(opts: UpperSpritesOptions = {}) {
    this.#reducedMotion = opts.reducedMotion === true;
  }

  get usingF16(): boolean {
    return this.#usingF16;
  }

  setReducedMotion(reduced: boolean): void {
    this.#reducedMotion = reduced === true;
  }

  setDebugOverride(override: UpperSpritesDebugOverride | null): void {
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
        label: 'upper-sprites',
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
      const fragTargets: GPUColorTargetState[] = [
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

      const buildPipelines = async (
        enableF16: boolean,
      ): Promise<{ depthless: GPURenderPipeline; readOnlyDepth: GPURenderPipeline } | null> => {
        const module = device.createShaderModule({
          label: enableF16 ? 'upper-sprites-f16' : 'upper-sprites-f32',
          code: enableF16 ? UPPER_SPRITES_SHADER_F16_WGSL : UPPER_SPRITES_SHADER_WGSL,
        });
        const [depthless, readOnlyDepth] = await Promise.all([
          createPipe({
            label: 'upper-sprites',
            layout: pipelineLayout,
            vertex: { module, entryPoint: 'vs_main', constants: { US_HW_DEPTH: 0 } },
            fragment: { module, entryPoint: 'fs_main', targets: fragTargets },
            primitive: { topology: 'triangle-list', cullMode: 'none' },
          }),
          createPipe({
            label: 'upper-sprites (ro-depth)',
            layout: pipelineLayout,
            vertex: { module, entryPoint: 'vs_main', constants: { US_HW_DEPTH: 1 } },
            fragment: { module, entryPoint: 'fs_main', targets: fragTargets },
            primitive: { topology: 'triangle-list', cullMode: 'none' },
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

      let hasF16 = wantsF16;
      let built: { depthless: GPURenderPipeline; readOnlyDepth: GPURenderPipeline } | null;
      try {
        built = await buildPipelines(hasF16);
      } catch (err) {
        if (!hasF16 || isStale()) throw err;
        hasF16 = false;
        built = await buildPipelines(false);
      }
      if (!built || isStale()) {
        return;
      }

      paramsBuffer = device.createBuffer({
        label: 'upper-sprites-uniforms',
        size: UPPER_SPRITES_UNIFORM_BYTES,
        usage: BUFFER_USAGE_UNIFORM | BUFFER_USAGE_COPY_DST,
      });
      if (isStale()) {
        safeDestroy(paramsBuffer);
        return;
      }

      this.#layout = layout;
      this.#pipeline = built.depthless;
      this.#readOnlyDepthPipeline = built.readOnlyDepth;
      this.#paramsBuffer = paramsBuffer;
      this.#hasUploadedUniforms = false;
      this.#usingF16 = hasF16;
      this.lastUploadedBytes = 0;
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
        label: 'upper-sprites',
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
      const fragTargets: GPUColorTargetState[] = [
        {
          format: SCENE_COLOR_FORMAT,
          blend: {
            color: { srcFactor: 'one', dstFactor: 'one', operation: 'add' },
            alpha: { srcFactor: 'zero', dstFactor: 'one', operation: 'add' },
          },
        },
      ];
      const buildSync = (enableF16: boolean) => {
        const module = device.createShaderModule({
          label: enableF16 ? 'upper-sprites-f16' : 'upper-sprites-f32',
          code: enableF16 ? UPPER_SPRITES_SHADER_F16_WGSL : UPPER_SPRITES_SHADER_WGSL,
        });
        return {
          depthless: device.createRenderPipeline({
            label: 'upper-sprites',
            layout: pipelineLayout,
            vertex: { module, entryPoint: 'vs_main', constants: { US_HW_DEPTH: 0 } },
            fragment: { module, entryPoint: 'fs_main', targets: fragTargets },
            primitive: { topology: 'triangle-list', cullMode: 'none' },
          }),
          readOnlyDepth: device.createRenderPipeline({
            label: 'upper-sprites (ro-depth)',
            layout: pipelineLayout,
            vertex: { module, entryPoint: 'vs_main', constants: { US_HW_DEPTH: 1 } },
            fragment: { module, entryPoint: 'fs_main', targets: fragTargets },
            primitive: { topology: 'triangle-list', cullMode: 'none' },
            depthStencil: {
              format: SCENE_DEPTH_FORMAT,
              depthWriteEnabled: false,
              depthCompare: 'greater-equal',
            },
          }),
        };
      };
      let hasF16 = wantsF16;
      let built: { depthless: GPURenderPipeline; readOnlyDepth: GPURenderPipeline };
      try {
        built = buildSync(hasF16);
      } catch {
        if (!hasF16) return false;
        hasF16 = false;
        built = buildSync(false);
      }
      paramsBuffer = device.createBuffer({
        label: 'upper-sprites-uniforms',
        size: UPPER_SPRITES_UNIFORM_BYTES,
        usage: BUFFER_USAGE_UNIFORM | BUFFER_USAGE_COPY_DST,
      });
      this.#layout = layout;
      this.#pipeline = built.depthless;
      this.#readOnlyDepthPipeline = built.readOnlyDepth;
      this.#paramsBuffer = paramsBuffer;
      this.#hasUploadedUniforms = false;
      this.#usingF16 = hasF16;
      this.lastUploadedBytes = 0;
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
      !ctx.depthView ||
      !ctx.frameUniforms ||
      (!canCoalesce && (!ctx.colorView || typeof ctx.encoder?.beginRenderPass !== 'function'))
    ) {
      this.lastSkipReason = 'uninitialized';
      this.lastHabitatMode = null;
      this.lastBandPairs = 0;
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

    const lightTimeS = ctx.timeS ?? ctx.view.timeS;
    const packed = packUpperSpritesInto(
      ring,
      ctx.view,
      lightTimeS,
      w,
      h,
      this.#reducedMotion,
      this.#override,
      this.#scratch,
      this.#uniforms,
      this.#cylinderSources,
      this.#scratch.result,
    );
    this.lastHabitatMode = packed.mode;
    this.lastBandPairs = packed.bandPairs;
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
    const paramsBuffer = this.#paramsBuffer;
    if (!pipeline || !paramsBuffer || !this.#layout) {
      this.lastSkipReason = 'uninitialized';
      return;
    }
    const sharedPipe = resolveSharedColorPipeline(shared, pipeline, this.#readOnlyDepthPipeline);
    const isCoalesced = Boolean(shared?.encoder && sharedPipe);
    if (!isCoalesced && (!ctx.colorView || typeof ctx.encoder?.beginRenderPass !== 'function')) {
      this.lastSkipReason = 'uninitialized';
      return;
    }

    this.lastSkipReason = 'active';

    let uniformsDirty = !this.#hasUploadedUniforms;
    if (!uniformsDirty) {
      for (let i = 0; i < UPPER_SPRITES_UNIFORM_FLOATS; i++) {
        if (this.#uniformU32[i] !== this.#lastUniformU32[i]) {
          uniformsDirty = true;
          break;
        }
      }
    }
    if (uniformsDirty) {
      device.queue.writeBuffer(
        paramsBuffer,
        0,
        this.#uniforms.buffer,
        this.#uniforms.byteOffset,
        UPPER_SPRITES_UNIFORM_BYTES,
      );
      this.#lastUniformU32.set(this.#uniformU32);
      this.#hasUploadedUniforms = true;
      this.lastUploadedBytes = UPPER_SPRITES_UNIFORM_BYTES;
    }

    if (
      !this.#bindGroup ||
      this.#boundFrameUniforms !== ctx.frameUniforms ||
      this.#boundDepthView !== ctx.depthView
    ) {
      this.#bindGroup = device.createBindGroup({
        label: 'upper-sprites',
        layout: this.#layout,
        entries: [
          { binding: 0, resource: { buffer: ctx.frameUniforms } },
          { binding: 1, resource: { buffer: paramsBuffer } },
          { binding: 2, resource: ctx.depthView },
        ],
      });
      this.#boundFrameUniforms = ctx.frameUniforms;
      this.#boundDepthView = ctx.depthView;
    }

    if (isCoalesced && shared && sharedPipe) {
      applySharedColorViewport(shared.encoder, targetW, targetH, ctx.width, ctx.height);
      shared.encoder.setPipeline(sharedPipe);
      shared.encoder.setBindGroup(0, this.#bindGroup);
      shared.encoder.draw(6, 1);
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
      rp.draw(6, 1);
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
  }
}

export function createUpperSpritesPass(opts: UpperSpritesOptions = {}): UpperSpritesPass {
  return new UpperSpritesPass(opts);
}

const factory: RenderPassFactory = () => createUpperSpritesPass();
export default factory;
