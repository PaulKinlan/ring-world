// Auto-discovered No Man's Sky / Ringworld Pulse-Drive Space-Lane Corridors & Convoy
// Hyperlanes pass (`?flags=pulse-hyperlanes`, order 421 = PASS_ORDER.clouds + 111).
// Coalesces into depth-attached `ctx.sharedColorPass` and standalone fallback via 5-arg
// `applySharedColorViewport`, uses conditional `shader-f16` with pure-`f32` fallback,
// evaluates all trig/spline math in `f32` VS with bounded varyings, allocates 0 heap
// objects and calls 0 `performance.now()` in `encode()`.
import {
  FRAME_UNIFORMS_WGSL,
  type FrameContext,
  type RenderPass,
  type RenderPassFactory,
  type RingPos,
  type RingSpec,
} from '@arcward/core';
import { applySharedColorViewport, type HifiFrameContext } from '../frame/hifi-hooks.ts';
import { SCENE_COLOR_FORMAT, SCENE_DEPTH_FORMAT } from '../frame/targets.ts';
import { CYLINDER_MATH_WGSL } from '../wgsl/cylinder.ts';
import {
  createPulseHyperlanesPackScratch,
  PULSE_HYPERLANES_FLAG,
  PULSE_HYPERLANES_INSTANCE_BYTES,
  PULSE_HYPERLANES_MAX_LANES,
  PULSE_HYPERLANES_PASS_ORDER,
  PULSE_HYPERLANES_VERTS_PER_LANE,
  type PulseHyperlaneGroundSampler,
  type PulseHyperlanesPackResult,
  type PulseHyperlanesSkipReason,
  packPulseHyperlanesInto,
  pulseHyperlanesSkipReason,
  sampleCameraGroundH,
  wrapHyperlaneTimeS,
} from './placement.ts';
import shaderBody from './pulse-hyperlanes.wgsl?raw';

export const flag = PULSE_HYPERLANES_FLAG;
export { PULSE_HYPERLANES_PASS_ORDER };

const UNIFORM_FLOATS = 4;
const UNIFORM_BYTES = UNIFORM_FLOATS * 4;
const INSTANCE_BUF_BYTES = PULSE_HYPERLANES_MAX_LANES * PULSE_HYPERLANES_INSTANCE_BYTES;

/** Builds conditional `shader-f16` or pure-`f32` WGSL source for `PulseHyperlanesPass`. */
export function buildPulseHyperlanesShaderWgsl(useF16: boolean): string {
  const header = useF16
    ? 'enable f16;\nalias ph_f = f16;\nalias ph_v4 = vec4<f16>;\nalias ph_v3 = vec3<f16>;'
    : 'alias ph_f = f32;\nalias ph_v4 = vec4<f32>;\nalias ph_v3 = vec3<f32>;';
  return `${header}\n${FRAME_UNIFORMS_WGSL}\n${CYLINDER_MATH_WGSL}\n${shaderBody}`;
}

export interface PulseHyperlanesPassStats {
  visibleCount: number;
  convoyCount: number;
  drawCalls: number;
  lastCoalesced: boolean;
  lastSkipReason: PulseHyperlanesSkipReason;
  shaderF16: boolean;
  cacheHits: number;
  bindGroupRebuilds: number;
}

export class PulseHyperlanesPass implements RenderPass {
  readonly name = 'pulse-hyperlanes';
  readonly order = PULSE_HYPERLANES_PASS_ORDER;

  #initToken = 0;
  #device: GPUDevice | null = null;
  #ring: RingSpec | null = null;
  #pipeline: GPURenderPipeline | null = null;
  #uniformBuffer: GPUBuffer | null = null;
  #instanceBuffer: GPUBuffer | null = null;
  #bindGroup: GPUBindGroup | null = null;
  #lastFrameUniforms: GPUBuffer | null = null;

  #destroyed = false;
  #enabled = true;
  #reducedMotion = false;
  #shaderF16 = false;
  #drawDistanceM = 9_500;
  #groundSampler: PulseHyperlaneGroundSampler | undefined = undefined;

  readonly #uniformData = new Float32Array(UNIFORM_FLOATS);
  readonly #packScratch = createPulseHyperlanesPackScratch(PULSE_HYPERLANES_MAX_LANES);
  readonly #packResult: PulseHyperlanesPackResult = { laneCount: 0, convoyCount: 0 };
  readonly #camPos: RingPos = { ts0: 0, s: 0, u: 0, h: 0 };

  #hasCache = false;
  #cachedSeed: bigint | number | undefined = undefined;
  #cachedCircM = Number.NaN;
  #cachedWidthM = Number.NaN;
  #cachedRadiusM = Number.NaN;
  #cachedEnds: string | undefined = undefined;
  #cachedBands: number | undefined = undefined;
  #cachedCondition: string | undefined = undefined;
  #cachedTs0 = Number.NaN;
  #cachedS = Number.NaN;
  #cachedU = Number.NaN;
  #cachedH = Number.NaN;
  #cachedYaw = Number.NaN;
  #cachedFov = Number.NaN;
  #cachedDrawDistM = Number.NaN;
  #cachedVisible = 0;
  #cachedConvoys = 0;

  readonly #colorAttachment: GPURenderPassColorAttachment = {
    view: undefined as unknown as GPUTextureView,
    loadOp: 'load',
    storeOp: 'store',
  };
  readonly #depthAttachment: GPURenderPassDepthStencilAttachment = {
    view: undefined as unknown as GPUTextureView,
    depthLoadOp: 'load',
    depthStoreOp: 'store',
  };
  readonly #passDesc: GPURenderPassDescriptor = {
    label: 'pulse-hyperlanes-pass',
    colorAttachments: [this.#colorAttachment],
    depthStencilAttachment: this.#depthAttachment,
  };

  readonly #stats: PulseHyperlanesPassStats = {
    visibleCount: 0,
    convoyCount: 0,
    drawCalls: 0,
    lastCoalesced: false,
    lastSkipReason: 'inactive',
    shaderF16: false,
    cacheHits: 0,
    bindGroupRebuilds: 0,
  };

  get stats(): PulseHyperlanesPassStats {
    return this.#stats;
  }

  get shaderF16(): boolean {
    return this.#shaderF16;
  }

  setRing(ring: RingSpec): void {
    this.#ring = ring;
  }

  setEnabled(enabled: boolean): void {
    this.#enabled = Boolean(enabled);
  }

  setReducedMotion(reduced: boolean): void {
    this.#reducedMotion = Boolean(reduced);
  }

  setDrawDistance(drawDistanceM: number): void {
    if (Number.isFinite(drawDistanceM) && drawDistanceM > 0) {
      this.#drawDistanceM = drawDistanceM;
      this.#hasCache = false;
    }
  }

  setGroundSampler(sampler: PulseHyperlaneGroundSampler | null): void {
    this.#groundSampler = sampler ?? undefined;
    this.#hasCache = false;
  }

  async init(device: GPUDevice, ring?: RingSpec): Promise<void> {
    if (this.#destroyed) return;
    const token = ++this.#initToken;
    this.#device = device;
    if (ring) this.#ring = ring;

    const useF16 = typeof device.features?.has === 'function' && device.features.has('shader-f16');
    this.#shaderF16 = useF16;
    this.#stats.shaderF16 = useF16;

    const module = device.createShaderModule({
      label: 'pulse-hyperlanes-shader',
      code: buildPulseHyperlanesShaderWgsl(useF16),
    });

    const bgl = device.createBindGroupLayout({
      label: 'pulse-hyperlanes-bgl',
      entries: [
        { binding: 0, visibility: GPUShaderStage.VERTEX, buffer: { type: 'uniform' } },
        { binding: 1, visibility: GPUShaderStage.VERTEX, buffer: { type: 'uniform' } },
        { binding: 2, visibility: GPUShaderStage.VERTEX, buffer: { type: 'read-only-storage' } },
      ],
    });

    const pipelineDesc: GPURenderPipelineDescriptor = {
      label: 'pulse-hyperlanes-pipeline',
      layout: device.createPipelineLayout({
        label: 'pulse-hyperlanes-layout',
        bindGroupLayouts: [bgl],
      }),
      vertex: { module, entryPoint: 'vsPulseHyperlanes' },
      fragment: {
        module,
        entryPoint: 'fsPulseHyperlanes',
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
      depthStencil: {
        format: SCENE_DEPTH_FORMAT,
        depthWriteEnabled: false,
        depthCompare: 'greater-equal',
      },
      primitive: { topology: 'triangle-list', cullMode: 'none' },
    };

    const pipeline =
      typeof device.createRenderPipelineAsync === 'function'
        ? await device.createRenderPipelineAsync(pipelineDesc)
        : device.createRenderPipeline(pipelineDesc);

    if (this.#destroyed || token !== this.#initToken) {
      return;
    }

    const uBuf = device.createBuffer({
      label: 'pulse-hyperlanes-uniforms',
      size: UNIFORM_BYTES,
      usage: GPUBufferUsage.UNIFORM | GPUBufferUsage.COPY_DST,
    });
    const iBuf = device.createBuffer({
      label: 'pulse-hyperlanes-instances',
      size: INSTANCE_BUF_BYTES,
      usage: GPUBufferUsage.STORAGE | GPUBufferUsage.COPY_DST,
    });

    if (this.#destroyed || token !== this.#initToken) {
      uBuf.destroy();
      iBuf.destroy();
      return;
    }

    this.#pipeline = pipeline;
    this.#uniformBuffer = uBuf;
    this.#instanceBuffer = iBuf;
    this.#bindGroup = null;
    this.#lastFrameUniforms = null;
  }

  encode(ctx: FrameContext): void {
    if (this.#destroyed) {
      this.#recordSkip('inactive');
      return;
    }

    const hifi = ctx as HifiFrameContext;
    const targets = hifi.targets;
    const renderW = targets?.internalWidth ?? ctx.width;
    const renderH = targets?.internalHeight ?? ctx.height;
    const ring = (this.#ring ?? ctx.ring) as RingSpec | null | undefined;
    const view = ctx.view;
    const camH = view && Number.isFinite(view.h) ? view.h : Number.NaN;

    let camGroundH = Number.NaN;
    if (
      ring &&
      view &&
      Number.isFinite(view.ts0) &&
      Number.isFinite(view.s) &&
      Number.isFinite(view.u)
    ) {
      camGroundH = sampleCameraGroundH(ring, view.ts0, view.s, view.u, this.#groundSampler);
    }

    const gate = pulseHyperlanesSkipReason(
      ring,
      this.#enabled && !this.#destroyed,
      camH,
      camGroundH,
      renderW,
      renderH,
    );
    if (gate !== 'ok' || !ring || !view) {
      this.#recordSkip(gate);
      return;
    }

    const device = this.#device;
    const pipeline = this.#pipeline;
    const uBuf = this.#uniformBuffer;
    const iBuf = this.#instanceBuffer;
    if (!device || !pipeline || !uBuf || !iBuf || !ctx.frameUniforms) {
      this.#recordSkip('inactive');
      return;
    }

    const yaw = Number.isFinite(view.yaw) ? view.yaw : 0;
    const fov = Number.isFinite(view.fovRad) ? view.fovRad : 1.2;

    let visible = 0;
    let convoys = 0;
    const cacheHit =
      this.#hasCache &&
      this.#cachedSeed === ring.seed &&
      this.#cachedCircM === ring.circumferenceM &&
      this.#cachedWidthM === ring.widthM &&
      this.#cachedRadiusM === ring.radiusM &&
      this.#cachedEnds === ring.ends &&
      this.#cachedBands === ring.bands &&
      this.#cachedCondition === ring.condition &&
      this.#cachedTs0 === view.ts0 &&
      this.#cachedS === view.s &&
      this.#cachedU === view.u &&
      this.#cachedH === view.h &&
      this.#cachedYaw === yaw &&
      this.#cachedFov === fov &&
      this.#cachedDrawDistM === this.#drawDistanceM;

    if (cacheHit) {
      visible = this.#cachedVisible;
      convoys = this.#cachedConvoys;
      this.#stats.cacheHits++;
    } else {
      this.#camPos.ts0 = view.ts0;
      this.#camPos.s = view.s;
      this.#camPos.u = view.u;
      this.#camPos.h = view.h;

      visible = packPulseHyperlanesInto(
        ring,
        this.#camPos,
        yaw,
        fov,
        this.#drawDistanceM,
        this.#packScratch,
        this.#packResult,
      );
      convoys = this.#packResult.convoyCount;
      this.#cachedSeed = ring.seed;
      this.#cachedCircM = ring.circumferenceM;
      this.#cachedWidthM = ring.widthM;
      this.#cachedRadiusM = ring.radiusM;
      this.#cachedEnds = ring.ends;
      this.#cachedBands = ring.bands;
      this.#cachedCondition = ring.condition;
      this.#cachedTs0 = view.ts0;
      this.#cachedS = view.s;
      this.#cachedU = view.u;
      this.#cachedH = view.h;
      this.#cachedYaw = yaw;
      this.#cachedFov = fov;
      this.#cachedDrawDistM = this.#drawDistanceM;
      this.#cachedVisible = visible;
      this.#cachedConvoys = convoys;
      this.#hasCache = true;

      if (visible > 0) {
        device.queue.writeBuffer(
          iBuf,
          0,
          this.#packScratch.instances.buffer,
          this.#packScratch.instances.byteOffset,
          visible * PULSE_HYPERLANES_INSTANCE_BYTES,
        );
      }
    }

    if (visible <= 0) {
      this.#recordSkip('empty');
      return;
    }

    const wrappedTime = this.#reducedMotion ? 0 : wrapHyperlaneTimeS(ctx.timeS ?? 0);
    const motionScale = this.#reducedMotion ? 0 : 1;

    this.#uniformData[0] = wrappedTime;
    this.#uniformData[1] = motionScale;
    this.#uniformData[2] = 1.35;
    this.#uniformData[3] = 0.72;
    device.queue.writeBuffer(
      uBuf,
      0,
      this.#uniformData.buffer,
      this.#uniformData.byteOffset,
      UNIFORM_BYTES,
    );

    if (this.#bindGroup === null || this.#lastFrameUniforms !== ctx.frameUniforms) {
      this.#bindGroup = device.createBindGroup({
        label: 'pulse-hyperlanes-bg',
        layout: pipeline.getBindGroupLayout(0),
        entries: [
          { binding: 0, resource: { buffer: ctx.frameUniforms } },
          { binding: 1, resource: { buffer: uBuf } },
          { binding: 2, resource: { buffer: iBuf } },
        ],
      });
      this.#lastFrameUniforms = ctx.frameUniforms;
      this.#stats.bindGroupRebuilds++;
    }

    const shared = hifi.sharedColorPass;
    const coalesced = Boolean(shared?.encoder && shared.hasDepth);

    let rp: GPURenderPassEncoder | null = null;
    try {
      if (coalesced && shared) {
        rp = shared.encoder;
        applySharedColorViewport(
          rp,
          targets?.internalWidth,
          targets?.internalHeight,
          ctx.width,
          ctx.height,
        );
      } else {
        this.#colorAttachment.view = ctx.colorView;
        this.#depthAttachment.view = ctx.depthView;
        rp = ctx.encoder.beginRenderPass(this.#passDesc);
        applySharedColorViewport(
          rp,
          targets?.internalWidth,
          targets?.internalHeight,
          ctx.width,
          ctx.height,
        );
      }

      rp.setPipeline(pipeline);
      rp.setBindGroup(0, this.#bindGroup);
      rp.draw(PULSE_HYPERLANES_VERTS_PER_LANE, visible, 0, 0);
    } finally {
      if (!coalesced) {
        try {
          rp?.end();
        } finally {
          this.#colorAttachment.view = undefined as unknown as GPUTextureView;
          this.#depthAttachment.view = undefined as unknown as GPUTextureView;
        }
      }
    }

    this.#stats.visibleCount = visible;
    this.#stats.convoyCount = convoys;
    this.#stats.drawCalls = 1;
    this.#stats.lastCoalesced = coalesced;
    this.#stats.lastSkipReason = 'ok';
  }

  #recordSkip(reason: PulseHyperlanesSkipReason): void {
    this.#stats.visibleCount = 0;
    this.#stats.convoyCount = 0;
    this.#stats.drawCalls = 0;
    this.#stats.lastCoalesced = false;
    this.#stats.lastSkipReason = reason;
  }

  destroy(): void {
    this.#initToken++;
    this.#destroyed = true;
    this.#pipeline = null;
    this.#bindGroup = null;
    this.#lastFrameUniforms = null;
    this.#hasCache = false;
    this.#uniformBuffer?.destroy();
    this.#uniformBuffer = null;
    this.#instanceBuffer?.destroy();
    this.#instanceBuffer = null;
    this.#device = null;
    this.#ring = null;
  }
}

export function createPulseHyperlanesPass(): RenderPass {
  return new PulseHyperlanesPass();
}

const factory: RenderPassFactory = () => new PulseHyperlanesPass();
export default factory;
