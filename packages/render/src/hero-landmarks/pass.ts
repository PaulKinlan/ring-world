// Auto-discovered instanced 3D hero landmark & dusk waypoint beacon pass
// (`?flags=hero-landmarks`, order 234). Participates in M1.5 `PrepassPass` (discard-free Phase (a)
// solid prepass before terrain + Phase (c) outer 3.5..4.5 km fade dither after terrain Hi-Z), then
// coalesces directly into `ctx.sharedColorPass` with discard-free `depthCompare: 'equal'` (zero
// standalone TBDR render pass splits, #5716). Keeps true physical monument scale across the full
// 4.5 km range and allocates zero heap objects per frame in `preparePrepass()` / `prepass()` / `encode()`.
import type {
  FrameContext,
  RenderPassFactory,
  RingPos,
  RingSpec,
  WaterHouseSite,
} from '@arcward/core';
import { obs } from '@arcward/obs';
import {
  applySharedColorViewport,
  type FrameHookPass,
  type HifiFrameContext,
} from '../frame/hifi-hooks.ts';
import { syntheticHeightAt } from '../terrain/synthetic.ts';
import {
  buildHeroLandmarksShaderWgsl,
  destroyHeroLandmarksGpu,
  HERO_LANDMARKS_HDR_CAP,
  HERO_LANDMARKS_SHADER_F16_WGSL,
  HERO_LANDMARKS_SHADER_WGSL,
  type HeroLandmarksGpuResources,
  initHeroLandmarksGpu,
} from './pipelines.ts';
import {
  createHeroLandmarkPackScratch,
  type GroundHeightSampler,
  HERO_LANDMARK_ARCHETYPE_COUNT,
  HERO_LANDMARK_DEFAULT_DRAW_DIST_M,
  HERO_LANDMARK_INSTANCE_FLOATS,
  HERO_LANDMARK_MAX_VISIBLE,
  HERO_LANDMARKS_FLAG,
  HERO_LANDMARKS_PASS_ORDER,
  type HeroLandmarkDrawBucket,
  type HeroLandmarksPassStats,
  packHeroLandmarksInto,
} from './placement.ts';
import type { WaterHouse } from './water-house.ts';

/** Feature flag gating sculpted 3D hero landmarks & dusk beacons (`?flags=hero-landmarks`). */
export const flag = HERO_LANDMARKS_FLAG;

export {
  buildHeroLandmarksShaderWgsl,
  HERO_LANDMARKS_HDR_CAP,
  HERO_LANDMARKS_SHADER_F16_WGSL,
  HERO_LANDMARKS_SHADER_WGSL,
};

export interface HeroLandmarksPassOptions {
  /** Initial enabled state (default `true`). */
  readonly enabled?: boolean;
  /** Freezes twilight beacon shimmer for WCAG `prefers-reduced-motion` (default `false`). */
  readonly reducedMotion?: boolean;
  /** Initial draw distance in metres, clamped to `[200, 8000]`. */
  readonly drawDistanceM?: number;
}

export class HeroLandmarksPass implements FrameHookPass {
  readonly name = 'hero-landmarks';
  readonly order = HERO_LANDMARKS_PASS_ORDER;
  /** Outer 3.5..4.5 km fade band uses IGN dither in Phase (c); close/mid solid landmarks run discard-free in Phase (a). */
  readonly prepassHasDiscard = true;

  readonly stats: HeroLandmarksPassStats = {
    lastVisibleCount: 0,
    lastDrawCalls: 0,
    lastCoalesced: false,
    lastBindGroupRebuilds: 0,
    lastPrepassDrawCalls: 0,
  };

  #initToken = 0;
  #destroyed = false;
  #ring: RingSpec | null = null;
  #gpu: HeroLandmarksGpuResources | null = null;
  #bindGroup: GPUBindGroup | null = null;
  #boundFrameUniforms: GPUBuffer | null = null;

  #enabled = true;
  #reducedMotion = false;
  #drawDistanceM = HERO_LANDMARK_DEFAULT_DRAW_DIST_M;
  #groundSampler: GroundHeightSampler = syntheticHeightAt;
  #waterHouse: WaterHouse | null = null;
  #siteGeneration = 0;
  #preparedHouse = false;

  // Per-frame prepared batch shared across preparePrepass -> prepassOpaque -> prepass -> encode.
  #preparedVisible = 0;
  #preparedSolidCount = 0;
  #preparedFadeCount = 0;
  #preparedEncoder: GPUCommandEncoder | null = null;
  #preparedRing: RingSpec | null = null;
  #preparedSeq = -1;
  #preparedByPrepass = false;
  #prepassOpaqueDoneEncoder: GPUCommandEncoder | null = null;
  #prepassOpaqueDoneSeq = -1;
  #prepassOpaqueDonePass: GPURenderPassEncoder | null = null;

  // Pre-allocated CPU scratch (zero per-frame heap allocations in prepare/prepass/encode).
  readonly #scratch = createHeroLandmarkPackScratch(HERO_LANDMARK_MAX_VISIBLE);
  readonly #paramsData = new Float32Array(4);
  readonly #camPos: RingPos = { ts0: 0, s: 0, u: 0, h: 0 };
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
  readonly #depthReadOnlyAttachment: GPURenderPassDepthStencilAttachment = {
    view: undefined as unknown as GPUTextureView,
    depthReadOnly: true,
  };
  readonly #passDesc: GPURenderPassDescriptor;
  readonly #passDescEqual: GPURenderPassDescriptor;

  constructor(options: HeroLandmarksPassOptions = {}) {
    if (options.enabled !== undefined) this.#enabled = Boolean(options.enabled);
    if (options.reducedMotion !== undefined) this.#reducedMotion = Boolean(options.reducedMotion);
    if (options.drawDistanceM !== undefined && Number.isFinite(options.drawDistanceM)) {
      this.#drawDistanceM = Math.max(200, Math.min(8_000, options.drawDistanceM));
    }
    this.#passDesc = {
      label: 'hero-landmarks',
      colorAttachments: [this.#colorAttachment],
      depthStencilAttachment: this.#depthAttachment,
    };
    this.#passDescEqual = {
      label: 'hero-landmarks.equal',
      colorAttachments: [this.#colorAttachment],
      depthStencilAttachment: this.#depthReadOnlyAttachment,
    };
  }

  /** True when the active pipeline was compiled with hardware `shader-f16`. */
  get usingF16(): boolean {
    return this.#gpu?.usingF16 ?? false;
  }

  /** True when twilight beacon shimmer is frozen for WCAG `prefers-reduced-motion`. */
  get reducedMotion(): boolean {
    return this.#reducedMotion;
  }

  /** True when `preparePrepass` found at least one visible landmark to draw in `PrepassPass`. */
  get hasPrepassWork(): boolean {
    return this.#enabled && !this.#destroyed && this.#gpu !== null && this.#preparedVisible > 0;
  }

  /** Enables or disables rendering cleanly (0-draw fast-skip when disabled). */
  setEnabled(enabled: boolean): void {
    this.#enabled = Boolean(enabled);
    this.#invalidatePrepared();
  }

  /** Returns whether landmark rendering is currently enabled. */
  isEnabled(): boolean {
    return this.#enabled;
  }

  /** Freezes twilight beacon shimmer when `prefers-reduced-motion` is active. */
  setReducedMotion(reduced: boolean): void {
    this.#reducedMotion = Boolean(reduced);
    this.#invalidatePrepared();
  }

  /** Configures visibility range in metres (clamped to `[200, 8000]`). */
  setDrawDistanceM(distM: number): void {
    if (Number.isFinite(distM)) {
      this.#drawDistanceM = Math.max(200, Math.min(8_000, distM));
      this.#invalidatePrepared();
    }
  }

  /** Supplies an optional ground-elevation sampler (defaults to `syntheticHeightAt`). */
  setGroundSampler(sampler: GroundHeightSampler | null): void {
    this.#groundSampler = sampler ?? syntheticHeightAt;
    this.#invalidatePrepared();
  }

  /** The worker bridge owns flag, save-key, fault and solo-session validation. */
  setWaterHouseSite(site: WaterHouseSite | null): void {
    const generation = ++this.#siteGeneration;
    this.#waterHouse?.destroy();
    this.#waterHouse = null;
    this.#invalidatePrepared();
    if (!site || this.#destroyed) return;
    void import('./water-house.ts')
      .then(({ WaterHouse }) => {
        if (generation === this.#siteGeneration) this.#waterHouse = new WaterHouse(site);
      })
      .catch((error) => obs.error(error, { kind: 'render.waterHouseSite' }));
  }

  setRing(ring: RingSpec): void {
    if (ring !== this.#ring) this.setWaterHouseSite(null);
    this.#ring = ring;
    this.#invalidatePrepared();
  }

  #invalidatePrepared(): void {
    this.#preparedHouse = false;
    this.#preparedVisible = 0;
    this.#preparedSolidCount = 0;
    this.#preparedFadeCount = 0;
    this.#preparedEncoder = null;
    this.#preparedRing = null;
    this.#preparedSeq = -1;
    this.#preparedByPrepass = false;
    this.#prepassOpaqueDoneEncoder = null;
    this.#prepassOpaqueDoneSeq = -1;
    this.#prepassOpaqueDonePass = null;
  }

  async init(device: GPUDevice, ring: RingSpec): Promise<void> {
    this.destroy();
    const token = ++this.#initToken;
    this.#destroyed = false;
    this.#ring = ring;

    const gpu = await initHeroLandmarksGpu(
      device,
      () => this.#destroyed || token !== this.#initToken,
    );
    if (!gpu) return;

    this.#gpu = gpu;
    this.#bindGroup = null;
    this.#boundFrameUniforms = null;
    this.#paramsData.fill(Number.NaN);
    this.#invalidatePrepared();
  }

  #prepare(ctx: FrameContext, fromPrepass: boolean): number {
    const gpu = this.#gpu;
    const ring = ctx.ring ?? this.#ring;
    if (!this.#enabled || this.#destroyed || !gpu || !ring) {
      this.#preparedVisible = 0;
      return 0;
    }

    if (
      !Number.isFinite(ctx.width) ||
      !Number.isFinite(ctx.height) ||
      ctx.width < 1 ||
      ctx.height < 1
    ) {
      this.#preparedVisible = 0;
      return 0;
    }

    const hifiCtx = ctx as HifiFrameContext;
    const seq = hifiCtx.frameSeq;
    const sameFrame =
      this.#preparedRing === ring &&
      this.#preparedEncoder === ctx.encoder &&
      (seq !== undefined ? this.#preparedSeq === seq : this.#preparedByPrepass);
    if (sameFrame) {
      if (!fromPrepass && seq === undefined) this.#preparedByPrepass = false;
      return this.#preparedVisible;
    }

    this.#camPos.ts0 = ctx.view.ts0;
    this.#camPos.s = ctx.view.s;
    this.#camPos.u = ctx.view.u;
    this.#camPos.h = ctx.view.h;

    const procedural = packHeroLandmarksInto(
      ring,
      this.#camPos,
      ctx.view.yaw,
      ctx.view.fovRad,
      this.#drawDistanceM,
      this.#scratch,
      this.#groundSampler,
    );

    let solidCount = 0;
    let fadeCount = 0;
    for (let a = 0; a < HERO_LANDMARK_ARCHETYPE_COUNT; a++) {
      solidCount += this.#scratch.solidBuckets[a]?.instanceCount ?? 0;
      fadeCount += this.#scratch.fadeBuckets[a]?.instanceCount ?? 0;
    }

    this.#preparedHouse =
      this.#waterHouse !== null &&
      ring === this.#ring &&
      this.#groundSampler !== syntheticHeightAt &&
      this.#waterHouse.prepare(ctx, ring, gpu, this.#groundSampler, this.#drawDistanceM);
    if (this.#preparedHouse) {
      if (this.#waterHouse?.fading) fadeCount++;
      else solidCount++;
    }
    const visible = procedural + Number(this.#preparedHouse);
    this.#preparedVisible = visible;
    this.#preparedSolidCount = solidCount;
    this.#preparedFadeCount = fadeCount;
    this.#preparedEncoder = ctx.encoder;
    this.#preparedRing = ring;
    this.#preparedSeq = seq ?? -1;
    this.#preparedByPrepass = fromPrepass;
    this.#prepassOpaqueDoneEncoder = null;
    this.#prepassOpaqueDoneSeq = -1;
    this.#prepassOpaqueDonePass = null;

    if (visible <= 0) return 0;

    const timeS = Number.isFinite(ctx.timeS) ? ctx.timeS : 0;
    // Wrap time gently while keeping f32 exact cache comparison (zero redundant queue writes).
    const animTime = Math.fround(this.#reducedMotion ? 0 : timeS % 1024);
    const motionScale = this.#reducedMotion ? 0 : 1;
    const drawDist = Math.fround(this.#drawDistanceM);
    if (
      this.#paramsData[0] !== animTime ||
      this.#paramsData[1] !== motionScale ||
      this.#paramsData[2] !== drawDist ||
      this.#paramsData[3] !== 0
    ) {
      this.#paramsData[0] = animTime;
      this.#paramsData[1] = motionScale;
      this.#paramsData[2] = drawDist;
      this.#paramsData[3] = 0;
      gpu.device.queue.writeBuffer(gpu.paramsBuffer, 0, this.#paramsData);
    }

    const floatCount = procedural * HERO_LANDMARK_INSTANCE_FLOATS;
    if (floatCount)
      gpu.device.queue.writeBuffer(gpu.instanceBuffer, 0, this.#scratch.instances, 0, floatCount);

    if (!this.#bindGroup || this.#boundFrameUniforms !== ctx.frameUniforms) {
      this.#bindGroup = gpu.device.createBindGroup({
        label: 'hero-landmarks',
        layout: gpu.layout,
        entries: [
          { binding: 0, resource: { buffer: ctx.frameUniforms } },
          { binding: 1, resource: { buffer: gpu.paramsBuffer } },
          { binding: 2, resource: { buffer: gpu.instanceBuffer } },
        ],
      });
      this.#boundFrameUniforms = ctx.frameUniforms;
      this.stats.lastBindGroupRebuilds++;
    }

    return visible;
  }

  #drawBuckets(pass: GPURenderPassEncoder, buckets: readonly HeroLandmarkDrawBucket[]): number {
    const ranges = this.#gpu?.meshRanges;
    if (!ranges) return 0;
    let draws = 0;
    for (let a = 0; a < HERO_LANDMARK_ARCHETYPE_COUNT; a++) {
      const bucket = buckets[a];
      if (!bucket || bucket.instanceCount <= 0) continue;
      const range = ranges[a];
      if (!range || range.indexCount <= 0) continue;
      pass.drawIndexed(
        range.indexCount,
        bucket.instanceCount,
        range.firstIndex,
        0,
        bucket.firstInstance,
      );
      draws++;
    }
    const house = this.#waterHouse;
    if (
      this.#preparedHouse &&
      house &&
      (buckets === this.#scratch.buckets ||
        buckets === (house.fading ? this.#scratch.fadeBuckets : this.#scratch.solidBuckets))
    ) {
      draws += house.draw(pass);
      // A standalone solid phase can be followed immediately by procedural fade draws.
      if (buckets === this.#scratch.solidBuckets && this.#preparedFadeCount && this.#gpu) {
        pass.setBindGroup(0, this.#bindGroup);
        pass.setVertexBuffer(0, this.#gpu.vertexBuffer);
        pass.setIndexBuffer(this.#gpu.indexBuffer, 'uint32');
      }
    }
    return draws;
  }

  /** Packs & uploads visible landmark instances once ahead of `PrepassPass` (zero allocations). */
  preparePrepass(ctx: FrameContext): void {
    this.stats.lastPrepassDrawCalls = 0;
    this.#prepare(ctx, true);
  }

  /**
   * Phase (a) discard-free opaque prepass (runs before base terrain in `PrepassPass` so hardware
   * HSR / Early-Z rejects covered terrain prepass fragments).
   */
  prepassOpaque(ctx: FrameContext, pass: GPURenderPassEncoder): void {
    if (!pass) return;
    const visible = this.#prepare(ctx, true);
    const gpu = this.#gpu;
    if (visible <= 0 || this.#preparedSolidCount <= 0 || !gpu || !this.#bindGroup) return;

    const hifiCtx = ctx as HifiFrameContext;
    applySharedColorViewport(
      pass,
      hifiCtx.targets?.internalWidth,
      hifiCtx.targets?.internalHeight,
      ctx.width,
      ctx.height,
    );
    pass.setPipeline(gpu.prepassSolid);
    pass.setBindGroup(0, this.#bindGroup);
    pass.setVertexBuffer(0, gpu.vertexBuffer);
    pass.setIndexBuffer(gpu.indexBuffer, 'uint32');
    this.stats.lastPrepassDrawCalls += this.#drawBuckets(pass, this.#scratch.solidBuckets);
    this.#prepassOpaqueDoneEncoder = ctx.encoder;
    this.#prepassOpaqueDoneSeq = hifiCtx.frameSeq ?? -1;
    this.#prepassOpaqueDonePass = pass;
  }

  /**
   * Phase (c) prepass entry (draws outer 3.5..4.5 km IGN-dithered fade landmarks after terrain
   * Hi-Z; also emits solid landmarks if invoked standalone without a prior `prepassOpaque()` call).
   */
  prepass(ctx: FrameContext, pass: GPURenderPassEncoder): void {
    if (!pass) return;
    const visible = this.#prepare(ctx, true);
    const gpu = this.#gpu;
    if (visible <= 0 || !gpu || !this.#bindGroup) return;

    const hifiCtx = ctx as HifiFrameContext;
    const seq = hifiCtx.frameSeq;
    const opaqueAlreadyRan =
      this.#prepassOpaqueDonePass === pass ||
      (seq !== undefined &&
        this.#prepassOpaqueDoneSeq === seq &&
        this.#prepassOpaqueDoneEncoder === ctx.encoder);
    const needSolid = !opaqueAlreadyRan && this.#preparedSolidCount > 0;
    const needFade = this.#preparedFadeCount > 0;
    if (!needSolid && !needFade) return;

    applySharedColorViewport(
      pass,
      hifiCtx.targets?.internalWidth,
      hifiCtx.targets?.internalHeight,
      ctx.width,
      ctx.height,
    );
    pass.setBindGroup(0, this.#bindGroup);
    pass.setVertexBuffer(0, gpu.vertexBuffer);
    pass.setIndexBuffer(gpu.indexBuffer, 'uint32');
    let draws = 0;
    if (needSolid) {
      pass.setPipeline(gpu.prepassSolid);
      draws += this.#drawBuckets(pass, this.#scratch.solidBuckets);
    }
    if (needFade) {
      pass.setPipeline(gpu.prepassFade);
      draws += this.#drawBuckets(pass, this.#scratch.fadeBuckets);
    }
    this.stats.lastPrepassDrawCalls += draws;
  }

  encode(ctx: FrameContext): void {
    this.stats.lastVisibleCount = 0;
    this.stats.lastDrawCalls = 0;
    this.stats.lastCoalesced = false;

    const visible = this.#prepare(ctx, false);
    const gpu = this.#gpu;
    if (visible <= 0 || !gpu || !this.#bindGroup) return;

    const hifiCtx = ctx as HifiFrameContext;
    const useEqual = hifiCtx.prepassRan === true;
    const shared = hifiCtx.sharedColorPass;
    // After M1.5 prepass (`useEqual`), `litEqual` (`depthWriteEnabled: false, depthCompare: 'equal'`,
    // zero discard) coalesces cleanly into ANY depth-attached `sharedColorPass` (including
    // `hasReadOnlyDepth: true`), eliminating the standalone 1440p TBDR pass split (#5716).
    const coalesced = Boolean(
      shared?.encoder && shared.hasDepth && (useEqual || !shared.hasReadOnlyDepth),
    );
    const targets = hifiCtx.targets;
    gpu.shadows.flush();
    let pass: GPURenderPassEncoder | null = null;
    let draws = 0;
    try {
      if (coalesced && shared) {
        pass = shared.encoder;
      } else {
        this.#colorAttachment.view = ctx.colorView;
        let desc: GPURenderPassDescriptor;
        if (useEqual) {
          this.#depthReadOnlyAttachment.view = ctx.depthView;
          desc = this.#passDescEqual;
        } else {
          this.#depthAttachment.view = ctx.depthView;
          desc = this.#passDesc;
        }
        pass = ctx.encoder.beginRenderPass(desc);
      }
      applySharedColorViewport(
        pass,
        targets?.internalWidth,
        targets?.internalHeight,
        ctx.width,
        ctx.height,
      );

      pass.setBindGroup(0, this.#bindGroup);
      pass.setBindGroup(1, gpu.shadows.bindGroup);
      pass.setBindGroup(2, gpu.ambient.bindGroup);
      pass.setVertexBuffer(0, gpu.vertexBuffer);
      pass.setIndexBuffer(gpu.indexBuffer, 'uint32');

      if (useEqual) {
        pass.setPipeline(gpu.litEqual);
        draws = this.#drawBuckets(pass, this.#scratch.buckets);
      } else {
        if (this.#preparedSolidCount > 0) {
          pass.setPipeline(gpu.litSolid);
          draws += this.#drawBuckets(pass, this.#scratch.solidBuckets);
        }
        if (this.#preparedFadeCount > 0) {
          pass.setPipeline(gpu.litFade);
          draws += this.#drawBuckets(pass, this.#scratch.fadeBuckets);
        }
      }
    } finally {
      if (!coalesced) {
        try {
          pass?.end();
        } finally {
          const none = undefined as unknown as GPUTextureView;
          this.#colorAttachment.view = none;
          this.#depthAttachment.view = none;
          this.#depthReadOnlyAttachment.view = none;
        }
      }
    }

    this.stats.lastVisibleCount = visible;
    this.stats.lastDrawCalls = draws;
    this.stats.lastCoalesced = coalesced;
  }

  destroy(): void {
    this.#initToken++;
    this.#destroyed = true;
    this.setWaterHouseSite(null);
    destroyHeroLandmarksGpu(this.#gpu);
    this.#gpu = null;
    this.#bindGroup = null;
    this.#boundFrameUniforms = null;
    this.#invalidatePrepared();
    const none = undefined as unknown as GPUTextureView;
    this.#colorAttachment.view = none;
    this.#depthAttachment.view = none;
    this.#depthReadOnlyAttachment.view = none;
  }
}

/** Named factory for `HeroLandmarksPass` supporting optional WCAG reduced-motion & draw-distance config. */
export function createHeroLandmarksPass(options?: HeroLandmarksPassOptions): HeroLandmarksPass {
  return new HeroLandmarksPass(options);
}

const factory: RenderPassFactory = () => createHeroLandmarksPass();
export default factory;
