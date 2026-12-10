// Stacked stone Trail Cairns & subtle warm Signal Beacons pass (`?flags=signal-cairns`).
// Auto-discovered by `packages/render/src/frame/passes.ts` (`src/*/pass.ts`). Coalesces cleanly
// into depthless `ctx.sharedColorPass`, fast-skips at 0 GPU work when empty/dormant, and reads
// reversed-Z `depthTex` in both vertex and fragment shaders with zero per-frame allocations.
import {
  absS,
  FRAME_UNIFORMS_WGSL,
  type FrameContext,
  type RenderPass,
  type RenderPassFactory,
  type RingPos,
  type RingSpec,
} from '@arcward/core';
import { createLightSample, lightAtInto } from '@arcward/light';
import {
  applySharedColorViewport,
  createSharedColorPipelines,
  type HifiFrameContext,
  resolveSharedColorPipeline,
} from '../frame/hifi-hooks.ts';
import { SCENE_COLOR_FORMAT } from '../frame/targets.ts';
import { composeWgsl } from '../wgsl/index.ts';
import cairnsBodyWgsl from './cairns.wgsl?raw';
import {
  createSignalCairnPackScratch,
  type PackedSignalCairnsResult,
  packSignalCairnsInto,
  SIGNAL_CAIRNS_FLAG,
  SIGNAL_CAIRNS_HDR_CAP,
  SIGNAL_CAIRNS_PASS_ORDER,
  SIGNAL_CAIRNS_UNIFORM_BYTES,
  SIGNAL_CAIRNS_UNIFORM_FLOATS,
  type SignalCairnRenderInput,
} from './types.ts';

/** Feature flag gating Signal Cairns & Beacons rendering (`?flags=signal-cairns`). */
export const flag = SIGNAL_CAIRNS_FLAG;

export { SIGNAL_CAIRNS_HDR_CAP, SIGNAL_CAIRNS_PASS_ORDER };

const SC_F32_ALIASES = 'alias sc_f = f32;\nalias sc_v3 = vec3<f32>;';
const SC_F16_ALIASES = 'enable f16;\nalias sc_f = f16;\nalias sc_v3 = vec3<f16>;';

/** Composes `SignalCairnsPass` WGSL with optional hardware `shader-f16` fragment ALU. */
export function buildSignalCairnsShaderWgsl(useF16 = false): string {
  return composeWgsl(useF16 ? SC_F16_ALIASES : SC_F32_ALIASES, FRAME_UNIFORMS_WGSL, cairnsBodyWgsl);
}

/** Composed `f32` WGSL source exported for inspection & shader verification. */
export const SIGNAL_CAIRNS_SHADER_WGSL = buildSignalCairnsShaderWgsl(false);

/** Composed `shader-f16` WGSL source exported for hardware inspection & testing. */
export const SIGNAL_CAIRNS_SHADER_F16_WGSL = buildSignalCairnsShaderWgsl(true);

export type SignalCairnsSkipReason =
  | 'ok'
  | 'uninitialized'
  | 'inactive'
  | 'empty'
  | 'none-in-range'
  | 'zero-viewport';

const DEFAULT_STAR_RGB: readonly [number, number, number] = [1, 1, 1];
const DEFAULT_SPEC_KEY = 1; // kindMode=0 (mixed), reducedMotion=false, hasCharge=true
const SPEC_SLOT_COUNT = 12;

const COLOR_BLEND_STATE: GPUBlendState = {
  color: { srcFactor: 'one', dstFactor: 'one-minus-src-alpha', operation: 'add' },
  alpha: { srcFactor: 'one', dstFactor: 'one-minus-src-alpha', operation: 'add' },
};

const PRIMITIVE_STATE: GPUPrimitiveState = {
  topology: 'triangle-strip',
  cullMode: 'none',
};

interface SpecPipelinePair {
  depthless: GPURenderPipeline;
  readOnlyDepth: GPURenderPipeline;
}

function safeDestroy(resource: { destroy(): void } | null | undefined): void {
  try {
    resource?.destroy();
  } catch {
    // Ignore device-lost / double-destroy errors during teardown.
  }
}

export class SignalCairnsPass implements RenderPass {
  readonly name = 'signal-cairns';
  readonly order = SIGNAL_CAIRNS_PASS_ORDER;

  #initToken = 0;
  #device: GPUDevice | null = null;
  #shaderModule: GPUShaderModule | null = null;
  #pipeLayout: GPUPipelineLayout | null = null;
  #basePair: SpecPipelinePair | null = null;
  #specPipes: Array<SpecPipelinePair | null> = new Array<SpecPipelinePair | null>(
    SPEC_SLOT_COUNT,
  ).fill(null);
  #specPending = new Uint8Array(SPEC_SLOT_COUNT);
  #pendingSpecCount = 0;
  #pendingWaiters: Array<() => void> = [];
  #supportsAsyncPipeline = false;
  #usingF16 = false;
  #layout: GPUBindGroupLayout | null = null;
  #paramsBuffer: GPUBuffer | null = null;
  #bindGroup: GPUBindGroup | null = null;
  #boundFrameUniforms: GPUBuffer | null = null;
  #boundDepthView: GPUTextureView | null = null;
  #ring: RingSpec | null = null;

  #active = true;
  #reducedMotion = false;
  #cairns: readonly SignalCairnRenderInput[] = [];

  // Pre-allocated CPU scratch (zero per-frame heap allocations).
  readonly #uniforms = new Float32Array(SIGNAL_CAIRNS_UNIFORM_FLOATS);
  readonly #scratch = createSignalCairnPackScratch();
  readonly #packResult: PackedSignalCairnsResult = { instanceCount: 0 };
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
  lastSkipReason: SignalCairnsSkipReason = 'uninitialized';

  constructor() {
    this.#passDesc = {
      label: 'signal-cairns',
      colorAttachments: [this.#colorAttachment],
    };
  }

  get active(): boolean {
    return this.#active;
  }

  get reducedMotion(): boolean {
    return this.#reducedMotion;
  }

  get usingF16(): boolean {
    return this.#usingF16;
  }

  get pendingSpecializedPipelineCount(): number {
    return this.#pendingSpecCount;
  }

  /** Resolves once all in-flight specialized pipelines finish (or on destroy/re-init). */
  waitForPendingPipelines(): Promise<void> {
    if (this.#pendingSpecCount <= 0) return Promise.resolve();
    return new Promise<void>((resolve) => {
      this.#pendingWaiters.push(resolve);
    });
  }

  /** Enables or mutes signal cairn rendering cleanly with zero GPU work when disabled. */
  setActive(active: boolean): void {
    this.#active = Boolean(active);
  }

  /** Disables beacon lantern shimmer under `prefers-reduced-motion`. */
  setReducedMotion(reduced: boolean): void {
    this.#reducedMotion = Boolean(reduced);
  }

  /** Replaces the active visible cairns/beacons list (`[]` fast-skips at zero cost). */
  setCairns(cairns: readonly SignalCairnRenderInput[]): void {
    this.#cairns = Array.isArray(cairns) ? cairns : [];
  }

  async init(device: GPUDevice, ring: RingSpec): Promise<void> {
    this.destroy();
    const token = ++this.#initToken;
    this.#ring = ring;

    const hasF16 = device.features?.has('shader-f16') === true;
    const module = device.createShaderModule({
      label: hasF16 ? 'signal-cairns-f16' : 'signal-cairns',
      code: buildSignalCairnsShaderWgsl(hasF16),
    });
    const layout = device.createBindGroupLayout({
      label: 'signal-cairns',
      entries: [
        { binding: 0, visibility: GPUShaderStage.VERTEX, buffer: { type: 'uniform' } },
        {
          binding: 1,
          visibility: GPUShaderStage.VERTEX | GPUShaderStage.FRAGMENT,
          buffer: { type: 'uniform' },
        },
        {
          binding: 2,
          visibility: GPUShaderStage.VERTEX | GPUShaderStage.FRAGMENT,
          texture: { sampleType: 'depth' },
        },
      ],
    });
    const pipeLayout = device.createPipelineLayout({ bindGroupLayouts: [layout] });
    const pipelineDesc: GPURenderPipelineDescriptor = {
      label: 'signal-cairns',
      layout: pipeLayout,
      vertex: { module, entryPoint: 'vs' },
      fragment: {
        module,
        entryPoint: 'fs',
        targets: [{ format: SCENE_COLOR_FORMAT, blend: COLOR_BLEND_STATE }],
      },
      primitive: PRIMITIVE_STATE,
    };

    const pipes = await createSharedColorPipelines(
      device,
      pipelineDesc,
      () => this.#initToken !== token,
    );
    if (!pipes) return;

    let paramsBuffer: GPUBuffer | null = null;
    try {
      paramsBuffer = device.createBuffer({
        label: 'signal-cairns-uniforms',
        size: SIGNAL_CAIRNS_UNIFORM_BYTES,
        usage: GPUBufferUsage.UNIFORM | GPUBufferUsage.COPY_DST,
      });
    } catch (err) {
      safeDestroy(paramsBuffer);
      this.destroy();
      throw err;
    }

    const basePair: SpecPipelinePair = {
      depthless: pipes.depthless,
      readOnlyDepth: pipes.readOnlyDepth,
    };
    this.#device = device;
    this.#shaderModule = module;
    this.#pipeLayout = pipeLayout;
    this.#layout = layout;
    this.#paramsBuffer = paramsBuffer;
    this.#basePair = basePair;
    this.#specPipes.fill(null);
    this.#specPending.fill(0);
    this.#specPipes[DEFAULT_SPEC_KEY] = basePair;
    this.#supportsAsyncPipeline = typeof device.createRenderPipelineAsync === 'function';
    this.#usingF16 = hasF16;
  }

  setRing(ring: RingSpec): void {
    this.#ring = ring;
  }

  encode(ctx: FrameContext): void {
    this.lastInstanceCount = 0;
    this.lastCoalesced = false;
    this.lastActive = false;

    const device = this.#device;
    const basePair = this.#basePair;
    const paramsBuffer = this.#paramsBuffer;
    const layout = this.#layout;
    const ring = ctx?.ring ?? this.#ring;
    const hifi = ctx as HifiFrameContext | undefined;
    const shared = hifi?.sharedColorPass;
    const canCoalesce = Boolean(
      shared?.encoder && (!shared.hasDepth || shared.hasReadOnlyDepth === true),
    );
    if (
      !device ||
      !basePair ||
      !paramsBuffer ||
      !layout ||
      !ring ||
      !ctx?.view ||
      !ctx.frameUniforms ||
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

    if (this.#cairns.length === 0) {
      this.lastSkipReason = 'empty';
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

    const light = lightAtInto(ring, camAbsS, camUClamped, safeTimeS, this.#lightSample);
    const packed = packSignalCairnsInto(
      this.#uniforms,
      this.#scratch,
      ring,
      this.#camPos,
      ctx.view.yaw,
      ctx.view.pitch,
      safeTimeS,
      light.sunDirLocal,
      ring.star?.colorRGB ?? DEFAULT_STAR_RGB,
      light.skyLight,
      this.#reducedMotion,
      this.#cairns,
      this.#packResult,
    );

    if (packed.instanceCount === 0) {
      this.lastSkipReason = 'none-in-range';
      return;
    }

    const u = this.#uniforms;
    let hasCairn = false;
    let hasBeacon = false;
    let hasCharge = false;
    for (let i = 0; i < packed.instanceCount; i++) {
      const base = 16 + i * 8;
      if ((u[base + 3] ?? 0) > 0.5) {
        hasBeacon = true;
      } else {
        hasCairn = true;
      }
      if ((u[base + 4] ?? 0) > 0) {
        hasCharge = true;
      }
      if (hasCairn && hasBeacon && hasCharge) break;
    }
    const kindMode = hasCairn ? (hasBeacon ? 0 : 1) : 2;
    const reducedMotion = this.#reducedMotion;
    const specKey = kindMode * 4 + (reducedMotion ? 2 : 0) + (hasCharge ? 1 : 0);
    const activePair = this.#resolveOrWarmPair(
      specKey,
      kindMode,
      reducedMotion,
      hasCharge,
      basePair,
    );

    const uploadBytes = (4 + packed.instanceCount * 2) * 16;
    device.queue.writeBuffer(paramsBuffer, 0, this.#uniforms, 0, uploadBytes / 4);

    if (
      !this.#bindGroup ||
      this.#boundFrameUniforms !== ctx.frameUniforms ||
      this.#boundDepthView !== ctx.depthView
    ) {
      this.#bindGroup = device.createBindGroup({
        label: 'signal-cairns',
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

    const sharedPipe = resolveSharedColorPipeline(
      shared,
      activePair.depthless,
      activePair.readOnlyDepth,
    );
    if (shared && sharedPipe) {
      applySharedColorViewport(shared.encoder, w, h);
      shared.encoder.setPipeline(sharedPipe);
      shared.encoder.setBindGroup(0, this.#bindGroup);
      shared.encoder.draw(4, packed.instanceCount);
      this.lastInstanceCount = packed.instanceCount;
      this.lastCoalesced = true;
      this.lastActive = true;
      this.lastSkipReason = 'ok';
      return;
    }

    let rp: GPURenderPassEncoder | null = null;
    try {
      this.#colorAttachment.view = ctx.colorView;
      rp = ctx.encoder.beginRenderPass(this.#passDesc);
      applySharedColorViewport(rp, w, h);
      rp.setPipeline(activePair.depthless);
      rp.setBindGroup(0, this.#bindGroup);
      rp.draw(4, packed.instanceCount);
    } finally {
      try {
        rp?.end();
      } finally {
        this.#colorAttachment.view = undefined as unknown as GPUTextureView;
      }
    }
    this.lastInstanceCount = packed.instanceCount;
    this.lastActive = true;
    this.lastSkipReason = 'ok';
  }

  #resolveOrWarmPair(
    specKey: number,
    kindMode: number,
    reducedMotion: boolean,
    hasCharge: boolean,
    fallback: SpecPipelinePair,
  ): SpecPipelinePair {
    const cached = this.#specPipes[specKey];
    if (cached) return cached;
    if (this.#supportsAsyncPipeline && this.#specPending[specKey] === 0) {
      this.#warmSpecPair(specKey, kindMode, reducedMotion, hasCharge);
    }
    return fallback;
  }

  #warmSpecPair(
    specKey: number,
    kindMode: number,
    reducedMotion: boolean,
    hasCharge: boolean,
  ): void {
    const device = this.#device;
    const module = this.#shaderModule;
    const layout = this.#pipeLayout;
    if (!device || !module || !layout) return;

    this.#specPending[specKey] = 1;
    this.#pendingSpecCount++;
    const token = this.#initToken;
    const desc: GPURenderPipelineDescriptor = {
      label: `signal-cairns-k${kindMode}-r${reducedMotion ? 1 : 0}-c${hasCharge ? 1 : 0}`,
      layout,
      vertex: {
        module,
        entryPoint: 'vs',
        constants: {
          CAIRN_KIND_MODE: kindMode,
          CAIRN_REDUCED_MOTION: reducedMotion ? 1 : 0,
          CAIRN_HAS_CHARGE: hasCharge ? 1 : 0,
        },
      },
      fragment: {
        module,
        entryPoint: 'fs',
        constants: {
          CAIRN_KIND_MODE: kindMode,
          CAIRN_HAS_CHARGE: hasCharge ? 1 : 0,
        },
        targets: [{ format: SCENE_COLOR_FORMAT, blend: COLOR_BLEND_STATE }],
      },
      primitive: PRIMITIVE_STATE,
    };

    createSharedColorPipelines(device, desc, () => this.#initToken !== token)
      .then((pipes) => {
        if (!pipes || this.#initToken !== token) return;
        this.#specPipes[specKey] = pipes;
      })
      .catch(() => {
        // Ignore background specialization failure; base pipeline remains active.
      })
      .finally(() => {
        if (this.#initToken !== token) return;
        this.#pendingSpecCount = Math.max(0, this.#pendingSpecCount - 1);
        if (this.#pendingSpecCount === 0) {
          this.#flushPendingWaiters();
        }
      });
  }

  #flushPendingWaiters(): void {
    const waiters = this.#pendingWaiters;
    if (waiters.length === 0) return;
    this.#pendingWaiters = [];
    for (let i = 0; i < waiters.length; i++) {
      waiters[i]?.();
    }
  }

  destroy(): void {
    const paramsBuffer = this.#paramsBuffer;
    this.#initToken++;
    this.#paramsBuffer = null;
    this.#shaderModule = null;
    this.#pipeLayout = null;
    this.#basePair = null;
    this.#specPipes.fill(null);
    this.#specPending.fill(0);
    this.#pendingSpecCount = 0;
    this.#flushPendingWaiters();
    this.#supportsAsyncPipeline = false;
    this.#usingF16 = false;
    this.#layout = null;
    this.#bindGroup = null;
    this.#boundFrameUniforms = null;
    this.#boundDepthView = null;
    this.#colorAttachment.view = undefined as unknown as GPUTextureView;
    this.#device = null;
    this.lastInstanceCount = 0;
    this.lastCoalesced = false;
    this.lastActive = false;
    this.lastSkipReason = 'uninitialized';
    safeDestroy(paramsBuffer);
  }
}

const createSignalCairnsPass: RenderPassFactory = () => new SignalCairnsPass();
export default createSignalCairnsPass;
