// Procedural airborne boost gates pass (`?flags=craft-boost-gates`, docs/tasks/feat-craft-boost-gates.md).
// Auto-discovered by `packages/render/src/frame/passes.ts` (`src/*/pass.ts`). Coalesces cleanly
// into `ctx.sharedColorPass` when present, fast-skips at 0 GPU work when empty/dormant,
// and guards async `#initToken` races and `try/finally` pass encoder cleanup.
import {
  absS,
  FRAME_UNIFORMS_WGSL,
  type FrameContext,
  type RenderPass,
  type RenderPassFactory,
  type RingPos,
  type RingSpec,
} from '@arcward/core';
import { createLightSample } from '@arcward/light';
import {
  applySharedColorViewport,
  createSharedColorPipelines,
  type HifiFrameContext,
  resolveSharedColorPipeline,
} from '../frame/hifi-hooks.ts';
import { SCENE_COLOR_FORMAT } from '../frame/targets.ts';
import { CYLINDER_LIGHT_SOURCES_FLAG } from '../sky/cylinder-sources.ts';
import { frameLightAtInto } from '../sky/light-compat.ts';
import {
  BOOST_GATES_HEADER_VEC4S,
  BOOST_GATES_ITEM_VEC4S,
  BOOST_GATES_UNIFORM_BYTES,
  BOOST_GATES_UNIFORM_FLOATS,
  type BoostGatePackScratch,
  type BoostGateRenderInput,
  CRAFT_BOOST_GATES_FLAG,
  CRAFT_BOOST_GATES_PASS_ORDER,
  createBoostGatePackScratch,
  type PackedBoostGatesResult,
  packBoostGatesInto,
} from './courses.ts';
import gatesBodyWgsl from './gates.wgsl?raw';

/** Feature flag gating boost-gate rendering (`?flags=craft-boost-gates`). */
export const flag = CRAFT_BOOST_GATES_FLAG;

export { CRAFT_BOOST_GATES_PASS_ORDER };

// Numeric WebGPU bitflag fallbacks so Node/SSR unit tests run without DOM/WebGPU globals.
const SHADER_STAGE_VERTEX = 0x1;
const SHADER_STAGE_FRAGMENT = 0x2;
const BUFFER_USAGE_COPY_DST = 0x8;
const BUFFER_USAGE_UNIFORM = 0x40;

/** Composed WGSL source builder with optional `shader-f16` fragment aliases and pure-`f32` fallback. */
export function buildCraftBoostGatesWgsl(useF16 = false): string {
  const header = useF16
    ? 'enable f16;\nalias gf16 = f16;\nalias gvec3 = vec3<f16>;'
    : 'alias gf16 = f32;\nalias gvec3 = vec3<f32>;';
  return `${header}\n${FRAME_UNIFORMS_WGSL}\n${gatesBodyWgsl}`;
}

/** Composed `f32` WGSL source exported for inspection & shader compilation verification. */
export const CRAFT_BOOST_GATES_SHADER_WGSL = buildCraftBoostGatesWgsl(false);

/** Composed `shader-f16` WGSL source exported for inspection & shader compilation verification. */
export const CRAFT_BOOST_GATES_SHADER_F16_WGSL = buildCraftBoostGatesWgsl(true);

export type CraftBoostGatesSkipReason =
  | 'ok'
  | 'uninitialized'
  | 'inactive'
  | 'empty'
  | 'none-in-range'
  | 'zero-viewport';

export class CraftBoostGatesPass implements RenderPass {
  /** `?flags=cylinder-light-sources`: a closed cylinder's light comes from its own sources (`frameLightAtInto`), as the frame light does. */
  #cylinderSources = false;

  /** Called by the Renderer with the page flags each time the pass is mounted, before its first `encode`. */
  setRenderFlags(flags: ReadonlySet<string>): void {
    this.#cylinderSources = flags.has(CYLINDER_LIGHT_SOURCES_FLAG);
  }

  readonly name = 'craft-boost-gates';
  readonly order = CRAFT_BOOST_GATES_PASS_ORDER;

  #initToken = 0;
  #destroyed = false;
  #usingF16 = false;
  #device: GPUDevice | null = null;
  #pipeline: GPURenderPipeline | null = null;
  #readOnlyDepthPipeline: GPURenderPipeline | null = null;
  #layout: GPUBindGroupLayout | null = null;
  #paramsBuffer: GPUBuffer | null = null;
  #bindGroup: GPUBindGroup | null = null;
  #boundFrameUniforms: GPUBuffer | null = null;
  #boundDepthView: GPUTextureView | null = null;
  #ring: RingSpec | null = null;

  #active = true;
  #reducedMotion = false;
  #gates: readonly BoostGateRenderInput[] = [];

  // Pre-allocated CPU scratch (zero per-frame heap allocations).
  readonly #uniforms = new Float32Array(BOOST_GATES_UNIFORM_FLOATS);
  readonly #lastUploadedUniforms = new Float32Array(BOOST_GATES_UNIFORM_FLOATS);
  #lastUploadedFloats = 0;
  readonly #scratch: BoostGatePackScratch = createBoostGatePackScratch();
  readonly #packResult: PackedBoostGatesResult = { instanceCount: 0 };
  readonly #lightSample = createLightSample();
  readonly #camPos: RingPos = { ts0: 0, s: 0, u: 0, h: 0 };
  readonly #colorAttachment: GPURenderPassColorAttachment = {
    view: undefined as unknown as GPUTextureView,
    loadOp: 'load',
    storeOp: 'store',
  };
  readonly #passDesc: GPURenderPassDescriptor;

  lastInstanceCount = 0;
  lastCoalesced = false;
  lastActive = false;
  lastUsedF16 = false;
  lastUploadedBytes = 0;
  lastSkipReason: CraftBoostGatesSkipReason = 'uninitialized';

  constructor() {
    this.#passDesc = {
      label: 'craft-boost-gates',
      colorAttachments: [this.#colorAttachment],
    };
  }

  get active(): boolean {
    return this.#active;
  }

  get usingF16(): boolean {
    return this.#usingF16;
  }

  get reducedMotion(): boolean {
    return this.#reducedMotion;
  }

  /** Enables or mutes boost-gate rendering with zero GPU work when disabled. */
  setActive(active: boolean): void {
    this.#active = Boolean(active);
  }

  /** Switches chevron pulse animation to static glow under `prefers-reduced-motion`. */
  setReducedMotion(reduced: boolean): void {
    this.#reducedMotion = Boolean(reduced);
  }

  /** Replaces the active valley course gate list (`[]` fast-skips at zero GPU cost). */
  setBoostGates(gates: readonly BoostGateRenderInput[]): void {
    this.#gates = Array.isArray(gates) ? gates : [];
  }

  async init(device: GPUDevice, ring: RingSpec): Promise<void> {
    this.destroy();
    if (!device || typeof device !== 'object') {
      throw new TypeError('CraftBoostGatesPass.init requires a GPUDevice');
    }
    const token = ++this.#initToken;
    this.#destroyed = false;
    this.#ring = ring;

    let paramsBuffer: GPUBuffer | null = null;
    const useF16 = device.features?.has?.('shader-f16') === true;
    try {
      const module = device.createShaderModule({
        label: useF16 ? 'craft-boost-gates-f16' : 'craft-boost-gates',
        code: useF16 ? CRAFT_BOOST_GATES_SHADER_F16_WGSL : CRAFT_BOOST_GATES_SHADER_WGSL,
      });
      const stageV =
        typeof GPUShaderStage !== 'undefined' ? GPUShaderStage.VERTEX : SHADER_STAGE_VERTEX;
      const stageF =
        typeof GPUShaderStage !== 'undefined' ? GPUShaderStage.FRAGMENT : SHADER_STAGE_FRAGMENT;
      const layout = device.createBindGroupLayout({
        label: 'craft-boost-gates',
        entries: [
          { binding: 0, visibility: stageV, buffer: { type: 'uniform' } },
          {
            binding: 1,
            visibility: stageV | stageF,
            buffer: { type: 'uniform' },
          },
          {
            binding: 2,
            visibility: stageF,
            texture: { sampleType: 'depth' },
          },
        ],
      });
      const pipelineDesc: GPURenderPipelineDescriptor = {
        label: 'craft-boost-gates',
        layout: device.createPipelineLayout({ bindGroupLayouts: [layout] }),
        vertex: { module, entryPoint: 'vs' },
        fragment: {
          module,
          entryPoint: 'fs',
          targets: [
            {
              format: SCENE_COLOR_FORMAT,
              blend: {
                color: { srcFactor: 'one', dstFactor: 'one-minus-src-alpha', operation: 'add' },
                alpha: { srcFactor: 'one', dstFactor: 'one-minus-src-alpha', operation: 'add' },
              },
            },
          ],
        },
        primitive: { topology: 'triangle-strip', cullMode: 'none' },
      };

      const pipes = await createSharedColorPipelines(
        device,
        pipelineDesc,
        () => this.#initToken !== token || this.#destroyed,
      );
      if (!pipes || this.#initToken !== token || this.#destroyed) return;

      const uniformUsage =
        typeof GPUBufferUsage !== 'undefined'
          ? GPUBufferUsage.UNIFORM | GPUBufferUsage.COPY_DST
          : BUFFER_USAGE_UNIFORM | BUFFER_USAGE_COPY_DST;
      paramsBuffer = device.createBuffer({
        label: 'craft-boost-gates-uniforms',
        size: BOOST_GATES_UNIFORM_BYTES,
        usage: uniformUsage,
      });

      this.#device = device;
      this.#layout = layout;
      this.#paramsBuffer = paramsBuffer;
      this.#pipeline = pipes.depthless;
      this.#readOnlyDepthPipeline = pipes.readOnlyDepth;
      this.#usingF16 = useF16;
      this.lastUsedF16 = useF16;
      this.#lastUploadedFloats = 0;
    } catch (err) {
      try {
        paramsBuffer?.destroy();
      } catch {
        // Ignore lost-device destroy errors during OOM/cancel cleanup.
      }
      this.destroy();
      throw err;
    }
  }

  setRing(ring: RingSpec): void {
    this.#ring = ring;
  }

  encode(ctx: FrameContext): void {
    this.lastInstanceCount = 0;
    this.lastCoalesced = false;
    this.lastActive = false;
    this.lastUploadedBytes = 0;

    if (!ctx || typeof ctx !== 'object') {
      this.lastSkipReason = 'uninitialized';
      return;
    }

    const device = this.#device;
    const pipeline = this.#pipeline;
    const layout = this.#layout;
    const paramsBuffer = this.#paramsBuffer;
    const ring = this.#ring;
    if (
      this.#destroyed ||
      !device ||
      !pipeline ||
      !layout ||
      !paramsBuffer ||
      !ring ||
      !ctx.encoder ||
      !ctx.view ||
      !ctx.frameUniforms ||
      !ctx.depthView
    ) {
      this.lastSkipReason = 'uninitialized';
      return;
    }

    const shared = (ctx as HifiFrameContext).sharedColorPass;
    const sharedPipe = resolveSharedColorPipeline(shared, pipeline, this.#readOnlyDepthPipeline);
    if (!sharedPipe && (!ctx.colorView || typeof ctx.encoder.beginRenderPass !== 'function')) {
      this.lastSkipReason = 'uninitialized';
      return;
    }

    if (!this.#active) {
      this.lastSkipReason = 'inactive';
      return;
    }

    if (this.#gates.length === 0) {
      this.lastSkipReason = 'empty';
      return;
    }

    const targets = (ctx as HifiFrameContext).targets;
    const rawW =
      targets && Number.isFinite(targets.internalWidth) ? targets.internalWidth : ctx.width;
    const rawH =
      targets && Number.isFinite(targets.internalHeight) ? targets.internalHeight : ctx.height;
    const w = Number.isFinite(rawW) && rawW >= 1 ? Math.floor(rawW) : 0;
    const h = Number.isFinite(rawH) && rawH >= 1 ? Math.floor(rawH) : 0;
    if (w <= 0 || h <= 0) {
      this.lastSkipReason = 'zero-viewport';
      return;
    }

    const rawAbsS = absS(ctx.view);
    const camAbsS = Number.isFinite(rawAbsS) ? rawAbsS : 0;
    const halfW = Number.isFinite(ring.widthM) && ring.widthM > 0 ? 0.5 * ring.widthM : 0;
    const rawU = Number.isFinite(ctx.view.u) ? ctx.view.u : 0;
    const camUClamped = Math.min(halfW, Math.max(-halfW, rawU));
    const safeTimeS = Number.isFinite(ctx.timeS) ? ctx.timeS : 0;

    this.#camPos.ts0 = Number.isFinite(ctx.view.ts0) ? ctx.view.ts0 : 0;
    this.#camPos.s = Number.isFinite(ctx.view.s) ? ctx.view.s : 0;
    this.#camPos.u = rawU;
    this.#camPos.h = Number.isFinite(ctx.view.h) ? ctx.view.h : 0;

    const lightTimeS = this.#reducedMotion ? 0 : safeTimeS;
    const light = frameLightAtInto(
      ring,
      camAbsS,
      camUClamped,
      lightTimeS,
      this.#lightSample,
      this.#cylinderSources,
    );
    const packed = packBoostGatesInto(
      this.#uniforms,
      this.#scratch,
      ring,
      this.#camPos,
      ctx.view.yaw,
      ctx.view.pitch,
      safeTimeS,
      light.sunDirLocal,
      light.skyLight,
      this.#reducedMotion,
      this.#gates,
      this.#packResult,
    );

    if (packed.instanceCount === 0) {
      this.lastSkipReason = 'none-in-range';
      return;
    }

    const uploadFloats =
      (BOOST_GATES_HEADER_VEC4S + packed.instanceCount * BOOST_GATES_ITEM_VEC4S) * 4;
    let uniformsChanged = uploadFloats !== this.#lastUploadedFloats;
    if (!uniformsChanged) {
      for (let i = 0; i < uploadFloats; i++) {
        if (this.#uniforms[i] !== this.#lastUploadedUniforms[i]) {
          uniformsChanged = true;
          break;
        }
      }
    }
    if (uniformsChanged) {
      device.queue.writeBuffer(paramsBuffer, 0, this.#uniforms, 0, uploadFloats);
      this.#lastUploadedUniforms.set(this.#uniforms.subarray(0, uploadFloats));
      this.#lastUploadedFloats = uploadFloats;
      this.lastUploadedBytes = uploadFloats * 4;
    }

    if (
      !this.#bindGroup ||
      this.#boundFrameUniforms !== ctx.frameUniforms ||
      this.#boundDepthView !== ctx.depthView
    ) {
      this.#bindGroup = device.createBindGroup({
        label: 'craft-boost-gates',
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
      applySharedColorViewport(shared.encoder, w, h, ctx.width, ctx.height);
      shared.encoder.setPipeline(sharedPipe);
      shared.encoder.setBindGroup(0, this.#bindGroup);
      shared.encoder.draw(4, packed.instanceCount);
      this.lastInstanceCount = packed.instanceCount;
      this.lastCoalesced = true;
      this.lastActive = true;
      this.lastSkipReason = 'ok';
      return;
    }

    if (!ctx.colorView) {
      this.lastSkipReason = 'uninitialized';
      return;
    }

    let rp: GPURenderPassEncoder | null = null;
    try {
      this.#colorAttachment.view = ctx.colorView;
      try {
        rp = ctx.encoder.beginRenderPass(this.#passDesc);
        applySharedColorViewport(rp, w, h, ctx.width, ctx.height);
        rp.setPipeline(pipeline);
        rp.setBindGroup(0, this.#bindGroup);
        rp.draw(4, packed.instanceCount);
      } finally {
        rp?.end();
      }
    } finally {
      this.#colorAttachment.view = undefined as unknown as GPUTextureView;
    }
    this.lastInstanceCount = packed.instanceCount;
    this.lastActive = true;
    this.lastSkipReason = 'ok';
  }

  destroy(): void {
    this.#initToken++;
    this.#destroyed = true;
    try {
      this.#paramsBuffer?.destroy();
    } catch {
      // Ignore lost-device destroy errors.
    }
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
    this.lastUsedF16 = false;
    this.lastUploadedBytes = 0;
    this.#lastUploadedFloats = 0;
    this.lastInstanceCount = 0;
    this.lastCoalesced = false;
    this.lastActive = false;
    this.lastSkipReason = 'uninitialized';
  }
}

const createCraftBoostGatesPass: RenderPassFactory = () => new CraftBoostGatesPass();
export default createCraftBoostGatesPass;
