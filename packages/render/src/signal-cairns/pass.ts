// Stacked stone Trail Cairns & subtle warm Signal Beacons pass (`?flags=signal-cairns`).
// Coalesces into depthless `ctx.sharedColorPass` and reads reversed-Z `depthTex`.

import {
  FRAME_UNIFORMS_WGSL,
  type FrameContext,
  floorMod,
  type RenderPass,
  type RenderPassFactory,
  type RingPos,
  type RingSpec,
} from '@arcward/core';
import { createLightSample } from '@arcward/light';
import { featureLevelOf } from '../device/device.ts';
import { AuthoredVisibility } from '../frame/authored-visibility.ts';
import {
  applySharedColorViewport,
  createSharedColorPipelines,
  type HifiFrameContext,
  resolveSharedColorPipeline,
} from '../frame/hifi-hooks.ts';
import {
  adaptSceneDepthWgsl,
  sceneDepthLayoutEntry,
  sceneDepthView,
} from '../frame/scene-depth.ts';
import { SCENE_COLOR_FORMAT } from '../frame/targets.ts';
import { CYLINDER_LIGHT_SOURCES_FLAG } from '../sky/cylinder-sources.ts';
import { frameLightAtInto } from '../sky/light-compat.ts';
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
  wrapSignalCairnAbsS,
} from './types.ts';

/** Feature flag gating Signal Cairns & Beacons rendering (`?flags=signal-cairns`). */
export const flag = SIGNAL_CAIRNS_FLAG;

export { SIGNAL_CAIRNS_HDR_CAP, SIGNAL_CAIRNS_PASS_ORDER };

const SC_F32_ALIASES =
  'alias sc_f = f32;\nalias sc_v2 = vec2<f32>;\nalias sc_v3 = vec3<f32>;\nalias sc_v4 = vec4<f32>;';
const SC_F16_ALIASES =
  'enable f16;\nalias sc_f = f16;\nalias sc_v2 = vec2<f16>;\nalias sc_v3 = vec3<f16>;\nalias sc_v4 = vec4<f16>;';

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
const CAIRN_TIME_WRAP_S = 3600;

// Numeric WebGPU spec bitflags so headless / Node callers without WebGPU globals run cleanly.
const GPU_STAGE_VERTEX = 0x1;
const GPU_STAGE_FRAGMENT = 0x2;
const GPU_USAGE_COPY_DST = 0x8;
const GPU_USAGE_UNIFORM = 0x40;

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
  /** `?flags=cylinder-light-sources`: a closed cylinder's light comes from its own sources (`frameLightAtInto`), as the frame light does. */
  #cylinderSources = false;

  /** Called by the Renderer with the page flags each time the pass is mounted, before its first `encode`. */
  setRenderFlags(flags: ReadonlySet<string>): void {
    this.#cylinderSources = flags.has(CYLINDER_LIGHT_SOURCES_FLAG);
  }

  readonly name = 'signal-cairns';
  readonly authoredVisibility = new AuthoredVisibility();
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
  readonly #uniformWords = new Uint32Array(
    this.#uniforms.buffer,
    this.#uniforms.byteOffset,
    this.#uniforms.length,
  );
  readonly #uploadedUniformWords = new Uint32Array(SIGNAL_CAIRNS_UNIFORM_FLOATS);
  #uploadedWordCount = -1;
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
  lastUploadedBytes = 0;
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

    const wantsF16 =
      typeof device.features?.has === 'function' && device.features.has('shader-f16') === true;
    const layout = device.createBindGroupLayout({
      label: 'signal-cairns',
      entries: [
        { binding: 0, visibility: GPU_STAGE_VERTEX, buffer: { type: 'uniform' } },
        {
          binding: 1,
          visibility: GPU_STAGE_VERTEX | GPU_STAGE_FRAGMENT,
          buffer: { type: 'uniform' },
        },
        sceneDepthLayoutEntry(device, 2, GPU_STAGE_VERTEX | GPU_STAGE_FRAGMENT),
      ],
    });
    const pipeLayout = device.createPipelineLayout({ bindGroupLayouts: [layout] });

    const compilePair = async (useF16: boolean) => {
      const nextModule = device.createShaderModule({
        label: useF16 ? 'signal-cairns-f16' : 'signal-cairns',
        code: adaptSceneDepthWgsl(
          useF16 ? SIGNAL_CAIRNS_SHADER_F16_WGSL : SIGNAL_CAIRNS_SHADER_WGSL,
          featureLevelOf(device),
          ['depthTex'],
        ),
      });
      const pipelineDesc: GPURenderPipelineDescriptor = {
        label: 'signal-cairns',
        layout: pipeLayout,
        vertex: { module: nextModule, entryPoint: 'vs' },
        fragment: {
          module: nextModule,
          entryPoint: 'fs',
          targets: [{ format: SCENE_COLOR_FORMAT, blend: COLOR_BLEND_STATE }],
        },
        primitive: PRIMITIVE_STATE,
      };
      const nextPipes = await createSharedColorPipelines(
        device,
        pipelineDesc,
        () => this.#initToken !== token,
      );
      return { module: nextModule, pipes: nextPipes };
    };

    let usingF16 = wantsF16;
    let compiled: Awaited<ReturnType<typeof compilePair>>;
    try {
      compiled = await compilePair(wantsF16);
    } catch (err) {
      if (!wantsF16 || this.#initToken !== token) {
        throw err;
      }
      usingF16 = false;
      compiled = await compilePair(false);
    }
    const { module, pipes } = compiled;
    if (!pipes || this.#initToken !== token) return;

    let paramsBuffer: GPUBuffer | null = null;
    try {
      paramsBuffer = device.createBuffer({
        label: 'signal-cairns-uniforms',
        size: SIGNAL_CAIRNS_UNIFORM_BYTES,
        usage: GPU_USAGE_UNIFORM | GPU_USAGE_COPY_DST,
      });
    } catch (err) {
      safeDestroy(paramsBuffer);
      this.destroy();
      throw err;
    }

    if (this.#initToken !== token) {
      safeDestroy(paramsBuffer);
      return;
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
    this.#usingF16 = usingF16;
    this.#uploadedWordCount = -1;
    this.lastUploadedBytes = 0;
  }

  setRing(ring: RingSpec): void {
    this.#ring = ring;
  }

  encode(ctx: FrameContext): void {
    this.lastInstanceCount = 0;
    this.lastCoalesced = false;
    this.lastActive = false;
    this.lastUploadedBytes = 0;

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

    const rawAbsS = wrapSignalCairnAbsS(ctx.view, ring.circumferenceM);
    const camAbsS = Number.isFinite(rawAbsS) ? rawAbsS : 0;
    const halfW = Number.isFinite(ring.widthM) && ring.widthM > 0 ? 0.5 * ring.widthM : 0;
    const rawU = Number.isFinite(ctx.view.u) ? ctx.view.u : 0;
    const camUClamped = Math.min(halfW, Math.max(-halfW, rawU));
    const rawTimeS = Number.isFinite(ctx.timeS) ? ctx.timeS : 0;
    const wrappedAnimTime = floorMod(rawTimeS, CAIRN_TIME_WRAP_S);
    const animTimeS = this.#reducedMotion ? 0 : wrappedAnimTime === 0 ? 0 : wrappedAnimTime;

    this.#camPos.ts0 = Number.isFinite(ctx.view.ts0) ? ctx.view.ts0 : 0;
    this.#camPos.s = Number.isFinite(ctx.view.s) ? ctx.view.s : 0;
    this.#camPos.u = rawU;
    this.#camPos.h = Number.isFinite(ctx.view.h) ? ctx.view.h : 0;

    const light = frameLightAtInto(
      ring,
      camAbsS,
      camUClamped,
      rawTimeS,
      this.#lightSample,
      this.#cylinderSources,
    );
    const packed = packSignalCairnsInto(
      this.#uniforms,
      this.#scratch,
      ring,
      this.#camPos,
      ctx.view.yaw,
      ctx.view.pitch,
      animTimeS,
      light.sunDirLocal,
      ring.star?.colorRGB ?? DEFAULT_STAR_RGB,
      light.skyLight,
      this.#reducedMotion,
      this.authoredVisibility.visible(this.#cairns),
      this.#packResult,
    );

    if (packed.instanceCount === 0) {
      this.lastSkipReason = 'none-in-range';
      return;
    }

    const u = this.#uniforms;
    let hasCairn = false;
    let hasBeacon = false;
    let hasLap = false;
    let hasCharge = false;
    for (let i = 0; i < packed.instanceCount; i++) {
      const base = 16 + i * 8;
      const k = u[base + 3] ?? 0;
      if (k > 1.5) {
        hasLap = true;
      } else if (k > 0.5) {
        hasBeacon = true;
      } else {
        hasCairn = true;
      }
      if ((u[base + 4] ?? 0) > 0) {
        hasCharge = true;
      }
      if ((hasLap || (hasCairn && hasBeacon)) && hasCharge) break;
    }
    const kindMode = hasLap ? 0 : hasCairn ? (hasBeacon ? 0 : 1) : 2;
    const reducedMotion = this.#reducedMotion;
    const specKey = kindMode * 4 + (reducedMotion ? 2 : 0) + (hasCharge ? 1 : 0);
    const activePair = this.#resolveOrWarmPair(
      specKey,
      kindMode,
      reducedMotion,
      hasCharge,
      basePair,
    );

    const uploadWords = (4 + packed.instanceCount * 2) * 4;
    let uniformDirty = this.#uploadedWordCount !== uploadWords;
    if (!uniformDirty) {
      for (let i = 0; i < uploadWords; i++) {
        if (this.#uniformWords[i] !== this.#uploadedUniformWords[i]) {
          uniformDirty = true;
          break;
        }
      }
    }
    if (uniformDirty) {
      device.queue.writeBuffer(paramsBuffer, 0, this.#uniforms, 0, uploadWords);
      for (let i = 0; i < uploadWords; i++) {
        this.#uploadedUniformWords[i] = this.#uniformWords[i] as number;
      }
      this.#uploadedWordCount = uploadWords;
      this.lastUploadedBytes = uploadWords * 4;
    }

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
          { binding: 2, resource: sceneDepthView(device, ctx.depthView) },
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
      applySharedColorViewport(shared.encoder, targetW, targetH, ctx.width, ctx.height);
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
      applySharedColorViewport(rp, targetW, targetH, ctx.width, ctx.height);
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
    this.#uploadedWordCount = -1;
    this.#layout = null;
    this.#bindGroup = null;
    this.#boundFrameUniforms = null;
    this.#boundDepthView = null;
    this.#colorAttachment.view = undefined as unknown as GPUTextureView;
    this.#device = null;
    this.lastInstanceCount = 0;
    this.lastCoalesced = false;
    this.lastActive = false;
    this.lastUploadedBytes = 0;
    this.lastSkipReason = 'uninitialized';
    safeDestroy(paramsBuffer);
  }
}

const createSignalCairnsPass: RenderPassFactory = () => new SignalCairnsPass();
export default createSignalCairnsPass;
