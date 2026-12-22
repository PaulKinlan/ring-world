// Auto-discovered Wave M4-A compressed transit ride pass (`?flags=transit`, #1334).
// Renders peripheral tube/rim speed streaks, weightless arch halo, and WCAG-clamped shadow-square
// day/night band shimmer (`0` draw calls when idle). Coalesces cleanly into `sharedColorPass`.

import {
  FRAME_UNIFORMS_WGSL,
  type FrameContext,
  type RenderPass,
  type RenderPassFactory,
  type RingSpec,
} from '@arcward/core';
import { featureLevelOf } from '../device/device.ts';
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
import transitRideBodyWgsl from './transit-ride.wgsl?raw';
import {
  computeTransitRideUniformsInto,
  createTransitRidePackResult,
  TRANSIT_RIDE_FLAG,
  TRANSIT_RIDE_PASS_ORDER,
  TRANSIT_RIDE_UNIFORM_FLOATS,
  type TransitRideInput,
} from './types.ts';

/** Feature flag gating transit visuals (`?flags=transit`, OFF by default). */
export const flag = TRANSIT_RIDE_FLAG;

const TRANSIT_RIDE_F32_ALIASES = 'alias trf16 = f32;\nalias trvec3 = vec3<f32>;';
const TRANSIT_RIDE_F16_ALIASES = 'alias trf16 = f16;\nalias trvec3 = vec3<f16>;';

/** Builds the transit-ride WGSL source, opting into `enable f16;` only when `useF16` is true. */
export function buildTransitRideShaderWgsl(useF16 = false): string {
  const body = useF16
    ? transitRideBodyWgsl.replace(TRANSIT_RIDE_F32_ALIASES, TRANSIT_RIDE_F16_ALIASES)
    : transitRideBodyWgsl;
  return `${useF16 ? 'enable f16;\n' : ''}${FRAME_UNIFORMS_WGSL}\n${body}`;
}

/** Pure-f32 composed WGSL source for static inspection and WebGPU pipeline compilation. */
export const TRANSIT_RIDE_SHADER_WGSL = buildTransitRideShaderWgsl(false);

/** Full composed shader-f16 WGSL source for Apple Metal 3 / f16-capable GPUs. */
export const TRANSIT_RIDE_SHADER_F16_WGSL = buildTransitRideShaderWgsl(true);

/** Hue-preserving HDR radiance ceiling (matches WGSL `TR_HDR_CAP`). */
export const TRANSIT_RIDE_HDR_CAP = 0.42;

export { TRANSIT_RIDE_PASS_ORDER };

const PASS_UNIFORM_FLOATS = 36;
const PASS_UNIFORM_BYTES = PASS_UNIFORM_FLOATS * Float32Array.BYTES_PER_ELEMENT;
const SPEC_COUNT = 16;

// Numeric WebGPU bitflags so Node unit tests run without DOM/WebGPU globals.
const GPU_STAGE_VERTEX = 0x1;
const GPU_STAGE_FRAGMENT = 0x2;
const GPU_USAGE_COPY_DST = 0x08;
const GPU_USAGE_UNIFORM = 0x40;

function safeDestroy(resource: { destroy(): void } | null | undefined): void {
  try {
    resource?.destroy();
  } catch {
    // Ignore lost-device destroy errors during teardown.
  }
}

const TRANSIT_RIDE_COLOR_TARGETS: GPUColorTargetState[] = [
  {
    format: SCENE_COLOR_FORMAT,
    blend: {
      color: { srcFactor: 'one', dstFactor: 'one', operation: 'add' },
      alpha: { srcFactor: 'zero', dstFactor: 'one', operation: 'add' },
    },
  },
];

const SPEC_CONSTANTS: readonly Record<string, number>[] = Array.from(
  { length: SPEC_COUNT },
  (_, key) => ({
    TR_USE_SPEC: 1,
    TR_IS_RIM: (key & 1) !== 0 ? 1 : 0,
    TR_HAS_STREAKS: (key & 2) !== 0 ? 1 : 0,
    TR_HAS_RIM_HALO: (key & 4) !== 0 ? 1 : 0,
    TR_HAS_FLICKER: (key & 8) !== 0 ? 1 : 0,
  }),
);

function pickRenderExtent(raw: number | undefined, fallback: number): number {
  if (raw !== undefined && Number.isFinite(raw) && raw >= 1) return Math.floor(raw);
  return Number.isFinite(fallback) && fallback >= 1 ? Math.floor(fallback) : 0;
}

export interface TransitRidePassOptions {
  readonly reducedMotion?: boolean;
}

export class TransitRidePass implements RenderPass {
  readonly name = 'transit-ride';
  readonly order = TRANSIT_RIDE_PASS_ORDER;

  #device: GPUDevice | null = null;
  #module: GPUShaderModule | null = null;
  #pipelineLayout: GPUPipelineLayout | null = null;
  #pipeline: GPURenderPipeline | null = null;
  #readOnlyDepthPipeline: GPURenderPipeline | null = null;
  #layout: GPUBindGroupLayout | null = null;
  #paramsBuffer: GPUBuffer | null = null;
  #bindGroup: GPUBindGroup | null = null;
  #boundFrameUniforms: GPUBuffer | null = null;
  #boundDepthView: GPUTextureView | null = null;
  #ring: RingSpec | null = null;
  #initGen = 0;

  readonly #specDepthless: Array<GPURenderPipeline | null> = new Array(SPEC_COUNT).fill(null);
  readonly #specReadOnlyDepth: Array<GPURenderPipeline | null> = new Array(SPEC_COUNT).fill(null);
  readonly #specPending = new Uint8Array(SPEC_COUNT);
  #pendingSpecCount = 0;
  readonly #specWaiters = new Set<() => void>();

  #telemetry: TransitRideInput | null = null;
  #reducedMotion: boolean;

  readonly #uniforms = new Float32Array(PASS_UNIFORM_FLOATS);
  readonly #lastUploadedUniforms = new Float32Array(PASS_UNIFORM_FLOATS);
  #hasUploadedUniforms = false;
  readonly #uniformsView = this.#uniforms.subarray(0, TRANSIT_RIDE_UNIFORM_FLOATS);
  readonly #packResult = createTransitRidePackResult();
  readonly #colorAttachment: GPURenderPassColorAttachment = {
    view: undefined as unknown as GPUTextureView,
    loadOp: 'load',
    storeOp: 'store',
  };
  readonly #passDesc: GPURenderPassDescriptor;

  /** True when the last frame issued GPU draws; false when idle/dormant. */
  lastActive = false;
  lastCoalesced = false;
  lastSpeedNorm = 0;
  lastClampedFlickerHz = 0;
  /** True when the active pipeline compiled with `shader-f16`. */
  usingF16 = false;
  lastUsedF16 = false;
  lastUploadedBytes = 0;

  constructor(options?: TransitRidePassOptions) {
    this.#reducedMotion = Boolean(options?.reducedMotion);
    this.#passDesc = {
      label: 'transit-ride',
      colorAttachments: [this.#colorAttachment],
    };
  }

  get reducedMotion(): boolean {
    return this.#reducedMotion;
  }

  get pendingSpecializedPipelineCount(): number {
    return this.#pendingSpecCount;
  }

  waitForPendingPipelines(): Promise<void> {
    if (this.#pendingSpecCount === 0) return Promise.resolve();
    return new Promise((resolve) => {
      this.#specWaiters.add(resolve);
    });
  }

  #notifySpecWaiters(): void {
    if (this.#pendingSpecCount > 0) return;
    for (const resolve of this.#specWaiters) resolve();
    this.#specWaiters.clear();
  }

  /** Pushes latest `sim-transit` compressed ride telemetry (`null` returns pass to idle skip). */
  setRideTelemetry(telemetry: TransitRideInput | null): void {
    this.#telemetry = telemetry;
  }

  /** Updates accessibility reduced-motion dampening (`<= 1.5 Hz`, attenuated streaks). */
  setReducedMotion(reduced: boolean): void {
    this.#reducedMotion = Boolean(reduced);
  }

  async init(device: GPUDevice, ring: RingSpec): Promise<void> {
    this.destroy();
    const gen = ++this.#initGen;
    this.#ring = ring;

    const hasF16 = typeof device.features?.has === 'function' && device.features.has('shader-f16');
    const module = device.createShaderModule({
      label: hasF16 ? 'transit-ride.f16' : 'transit-ride',
      code: adaptSceneDepthWgsl(
        hasF16 ? TRANSIT_RIDE_SHADER_F16_WGSL : TRANSIT_RIDE_SHADER_WGSL,
        featureLevelOf(device),
        ['depthTex'],
      ),
    });
    const layout = device.createBindGroupLayout({
      label: 'transit-ride',
      entries: [
        { binding: 0, visibility: GPU_STAGE_FRAGMENT, buffer: { type: 'uniform' } },
        {
          binding: 1,
          visibility: GPU_STAGE_VERTEX | GPU_STAGE_FRAGMENT,
          buffer: { type: 'uniform' },
        },
        sceneDepthLayoutEntry(device, 2, GPU_STAGE_FRAGMENT),
      ],
    });
    const pipelineLayout = device.createPipelineLayout({ bindGroupLayouts: [layout] });

    const pipelineDesc: GPURenderPipelineDescriptor = {
      label: 'transit-ride',
      layout: pipelineLayout,
      vertex: { module, entryPoint: 'vs' },
      fragment: {
        module,
        entryPoint: 'fs',
        targets: TRANSIT_RIDE_COLOR_TARGETS,
      },
      primitive: { topology: 'triangle-list', cullMode: 'none' },
    };
    const pipes = await createSharedColorPipelines(
      device,
      pipelineDesc,
      () => gen !== this.#initGen,
    );
    if (!pipes || gen !== this.#initGen) return;

    let paramsBuffer: GPUBuffer | null = null;
    try {
      paramsBuffer = device.createBuffer({
        label: 'transit-ride-uniforms',
        size: PASS_UNIFORM_BYTES,
        usage: GPU_USAGE_UNIFORM | GPU_USAGE_COPY_DST,
      });
    } catch (err) {
      safeDestroy(paramsBuffer);
      this.destroy();
      throw err;
    }

    this.#device = device;
    this.#module = module;
    this.#pipelineLayout = pipelineLayout;
    this.#layout = layout;
    this.#paramsBuffer = paramsBuffer;
    this.#pipeline = pipes.depthless;
    this.#readOnlyDepthPipeline = pipes.readOnlyDepth;
    this.usingF16 = hasF16;
    this.lastUsedF16 = hasF16;
    this.#hasUploadedUniforms = false;
    this.lastUploadedBytes = 0;
  }

  #warmSpecialized(device: GPUDevice, key: number, gen: number): void {
    const module = this.#module;
    const pipelineLayout = this.#pipelineLayout;
    if (!module || !pipelineLayout || typeof device.createRenderPipelineAsync !== 'function') {
      return;
    }
    this.#specPending[key] = 1;
    this.#pendingSpecCount++;
    const desc: GPURenderPipelineDescriptor = {
      label: 'transit-ride',
      layout: pipelineLayout,
      vertex: { module, entryPoint: 'vs' },
      fragment: {
        module,
        entryPoint: 'fs',
        constants: SPEC_CONSTANTS[key],
        targets: TRANSIT_RIDE_COLOR_TARGETS,
      },
      primitive: { topology: 'triangle-list', cullMode: 'none' },
    };
    createSharedColorPipelines(device, desc, () => gen !== this.#initGen)
      .then((pipes) => {
        if (!pipes || gen !== this.#initGen) return;
        this.#specDepthless[key] = pipes.depthless;
        this.#specReadOnlyDepth[key] = pipes.readOnlyDepth;
      })
      .catch(() => {})
      .finally(() => {
        if (gen !== this.#initGen) return;
        this.#pendingSpecCount = Math.max(0, this.#pendingSpecCount - 1);
        this.#notifySpecWaiters();
      });
  }

  setRing(ring: RingSpec): void {
    this.#ring = ring;
  }

  encode(ctx: FrameContext): void {
    this.lastActive = false;
    this.lastCoalesced = false;
    this.lastSpeedNorm = 0;
    this.lastClampedFlickerHz = 0;
    this.lastUploadedBytes = 0;

    const device = this.#device;
    const pipeline = this.#pipeline;
    const paramsBuffer = this.#paramsBuffer;
    const ring = ctx.ring ?? this.#ring;
    if (!device || !pipeline || !paramsBuffer || !ring || !ctx.frameUniforms || !ctx.depthView) {
      return;
    }

    const hifiCtx = ctx as HifiFrameContext;
    const targets = hifiCtx.targets;
    const rw = pickRenderExtent(targets?.internalWidth, ctx.width);
    const rh = pickRenderExtent(targets?.internalHeight, ctx.height);
    if (rw <= 0 || rh <= 0) return;

    const shared = hifiCtx.sharedColorPass;
    const canCoalesce = Boolean(
      shared?.encoder && resolveSharedColorPipeline(shared, pipeline, this.#readOnlyDepthPipeline),
    );
    if (
      !canCoalesce &&
      (!ctx.colorView || !ctx.encoder || typeof ctx.encoder.beginRenderPass !== 'function')
    ) {
      return;
    }

    const packed = computeTransitRideUniformsInto(
      this.#uniformsView,
      this.#telemetry,
      ctx.timeS,
      this.#reducedMotion,
      this.#packResult,
    );
    if (!packed.shouldDraw) return;

    const u = this.#uniforms;
    const speedNorm = u[0] ?? 0;
    const isRim = (u[1] ?? 0) > 0.5;
    const sunVis = u[8] ?? 0;
    const isReducedMotion = (u[9] ?? 0) > 0.5;
    const streakScale = isReducedMotion ? 0.35 : 1.0;
    const trR = u[12] ?? 0;
    const trG = u[13] ?? 0;
    const trB = u[14] ?? 0;
    const flickerAlpha = u[6] ?? 0;
    const bandFactor = flickerAlpha * (0.5 + 0.5 * Math.cos(u[5] ?? 0));
    u[20] = (0.18 + (0.92 - 0.18) * sunVis) * bandFactor;
    u[21] = (0.28 + (0.86 - 0.28) * sunVis) * bandFactor;
    u[22] = (0.52 + (0.72 - 0.52) * sunVis) * bandFactor;
    // bandCol.w: overhead under-floor skylight dome illumination gain
    u[23] = !isRim ? speedNorm * (isReducedMotion ? 0.14 : 0.3) : 0;
    const invW = 1 / rw;
    const invH = 1 / rh;
    u[24] = invW;
    u[25] = invH;
    u[26] = rw * invH;
    // screenScale.w: closed O'Neill cylinder flag
    u[27] = ring.ends === 'caps' ? 1 : 0;
    const rimTubeGain = (u[15] ?? 0) * speedNorm * 0.35;
    u[28] = trR * rimTubeGain;
    u[29] = trG * rimTubeGain;
    u[30] = trB * rimTubeGain;
    // rimTubeRgb.w: structural bulkhead rib / floor maglev rail / rim track pylon gain
    u[31] = speedNorm * (isReducedMotion ? 0.12 : 0.28);
    const streakGain = speedNorm * streakScale;
    u[32] = trR * streakGain;
    u[33] = trG * streakGain;
    u[34] = trB * streakGain;
    // streakTubeRgb.w: frozen 0-motion animation clock under reducedMotion
    u[35] = isReducedMotion ? 0 : (u[7] ?? 0);

    let uniformChanged = !this.#hasUploadedUniforms;
    if (!uniformChanged) {
      for (let i = 0; i < PASS_UNIFORM_FLOATS; i++) {
        if (u[i] !== this.#lastUploadedUniforms[i]) {
          uniformChanged = true;
          break;
        }
      }
    }
    if (!isReducedMotion || uniformChanged) {
      device.queue.writeBuffer(paramsBuffer, 0, u);
      for (let i = 0; i < PASS_UNIFORM_FLOATS; i++) {
        this.#lastUploadedUniforms[i] = u[i] as number;
      }
      this.#hasUploadedUniforms = true;
      this.lastUploadedBytes = PASS_UNIFORM_BYTES;
    }

    if (
      !this.#bindGroup ||
      this.#boundFrameUniforms !== ctx.frameUniforms ||
      this.#boundDepthView !== ctx.depthView
    ) {
      const layout = this.#layout;
      if (!layout) return;
      this.#bindGroup = device.createBindGroup({
        label: 'transit-ride',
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

    const specKey =
      (isRim ? 1 : 0) |
      (speedNorm > 0.01 && streakScale > 0.01 ? 2 : 0) |
      (isRim && (u[19] ?? 0) > 0.002 ? 4 : 0) |
      (flickerAlpha > 0.002 ? 8 : 0);
    let depthless = this.#specDepthless[specKey] ?? null;
    let readOnlyDepth: GPURenderPipeline | null = this.#specReadOnlyDepth[specKey] ?? null;
    if (!depthless) {
      if (!this.#specPending[specKey]) {
        this.#warmSpecialized(device, specKey, this.#initGen);
      }
      depthless = pipeline;
      readOnlyDepth = this.#readOnlyDepthPipeline;
    }

    const sharedPipe = resolveSharedColorPipeline(shared, depthless, readOnlyDepth);
    if (shared?.encoder && sharedPipe) {
      applySharedColorViewport(
        shared.encoder,
        targets?.internalWidth,
        targets?.internalHeight,
        ctx.width,
        ctx.height,
      );
      shared.encoder.setPipeline(sharedPipe);
      shared.encoder.setBindGroup(0, this.#bindGroup);
      shared.encoder.draw(3);
      this.lastActive = true;
      this.lastCoalesced = true;
      this.lastSpeedNorm = packed.speedNorm;
      this.lastClampedFlickerHz = packed.clampedFlickerHz;
      return;
    }

    if (!ctx.colorView || !ctx.encoder) return;
    let rp: GPURenderPassEncoder | null = null;
    try {
      this.#colorAttachment.view = ctx.colorView;
      rp = ctx.encoder.beginRenderPass(this.#passDesc);
      applySharedColorViewport(
        rp,
        targets?.internalWidth,
        targets?.internalHeight,
        ctx.width,
        ctx.height,
      );
      rp.setPipeline(depthless);
      rp.setBindGroup(0, this.#bindGroup);
      rp.draw(3);
    } finally {
      try {
        rp?.end();
      } finally {
        this.#colorAttachment.view = undefined as unknown as GPUTextureView;
      }
    }
    this.lastActive = true;
    this.lastSpeedNorm = packed.speedNorm;
    this.lastClampedFlickerHz = packed.clampedFlickerHz;
  }

  destroy(): void {
    this.#initGen++;
    safeDestroy(this.#paramsBuffer);
    this.#paramsBuffer = null;
    this.#module = null;
    this.#pipelineLayout = null;
    this.#pipeline = null;
    this.#readOnlyDepthPipeline = null;
    this.#specDepthless.fill(null);
    this.#specReadOnlyDepth.fill(null);
    this.#specPending.fill(0);
    this.#layout = null;
    this.#bindGroup = null;
    this.#boundFrameUniforms = null;
    this.#boundDepthView = null;
    this.#colorAttachment.view = undefined as unknown as GPUTextureView;
    this.#device = null;
    this.lastActive = false;
    this.lastCoalesced = false;
    this.lastSpeedNorm = 0;
    this.lastClampedFlickerHz = 0;
    this.usingF16 = false;
    this.lastUsedF16 = false;
    this.#hasUploadedUniforms = false;
    this.lastUploadedBytes = 0;
    this.#pendingSpecCount = 0;
    this.#notifySpecWaiters();
  }
}

export function createTransitRidePass(options?: TransitRidePassOptions): TransitRidePass {
  return new TransitRidePass(options);
}

const transitRidePassFactory: RenderPassFactory = () => createTransitRidePass();
export default transitRidePassFactory;
