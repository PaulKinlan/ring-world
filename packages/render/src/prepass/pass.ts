// Shared geometry prepass (PASS_ORDER.prepass = 150, gated behind `?flags=render-hifi`).
// Opens one shared `'opaque'` render pass writing reversed-Z depth, `normalRoughness`, and
// unjittered screen-space `motion` (cleared to MOTION_CLEAR_VALUE = (2, 2) so temporal resolve
// distinguishes untouched sky pixels from stationary geometry with motion (0, 0)), then — only
// when at least one active pass declares `prepassKind === 'waterSurface'` (or once after the last
// one disappears to clear stale flags) — opens a second read-only depth pass for `waterDepth`
// (`r32float`, colour 0) and `waterSurface` (`rgba8unorm`, colour 1).
// Reuses every descriptor across frames so `encode()` allocates nothing.
import {
  type FrameContext,
  PASS_ORDER,
  RENDER_TARGETS,
  type RenderPass,
  type RenderPassFactory,
  type RingSpec,
  renderTargetExtent,
} from '@arcward/core';
import {
  applySharedColorViewport,
  type FrameHookPass,
  HIFI_FLAG,
  type HifiFrameContext,
  prepassCanEncode,
} from '../frame/hifi-hooks.ts';

export const flag = HIFI_FLAG;

/** Minimum internal width (px) at which `prepass.waterSurface` renders at half resolution, matching SSR quarter-trace (#4722). */
export const WATER_PREPASS_HALF_RES_MIN_WIDTH = 640;

const HALF_WATER_TEX_USAGE =
  typeof GPUTextureUsage !== 'undefined'
    ? GPUTextureUsage.RENDER_ATTACHMENT |
      GPUTextureUsage.TEXTURE_BINDING |
      GPUTextureUsage.COPY_SRC |
      GPUTextureUsage.COPY_DST
    : 0x10 | 0x04 | 0x01 | 0x02;

function safeDestroyTexture(tex: GPUTexture | null): void {
  if (!tex) return;
  try {
    tex.destroy();
  } catch {
    // Ignore lost-device errors during cleanup.
  }
}

/**
 * Sentinel written into both channels of the `motion` (`rg16float`) target for pixels with no
 * prepass geometry (sky). Matches `render-taa`'s contract (`|x| >= 1.5` reprojects from depth).
 */
export const MOTION_CLEAR_VALUE = 2;

export class PrepassPass implements RenderPass {
  readonly name = 'prepass';
  readonly order = PASS_ORDER.prepass;

  readonly #normalAttachment: GPURenderPassColorAttachment = {
    view: undefined as unknown as GPUTextureView,
    // Octahedral +Z = (0.5, 0.5), roughness = 1, material flags = 0 (empty / sky).
    clearValue: { r: 0.5, g: 0.5, b: 1, a: 0 },
    loadOp: 'clear',
    storeOp: 'store',
  };
  readonly #motionAttachment: GPURenderPassColorAttachment = {
    view: undefined as unknown as GPUTextureView,
    clearValue: { r: MOTION_CLEAR_VALUE, g: MOTION_CLEAR_VALUE, b: 0, a: 0 },
    loadOp: 'clear',
    storeOp: 'store',
  };
  readonly #opaqueDepth: GPURenderPassDepthStencilAttachment = {
    view: undefined as unknown as GPUTextureView,
    depthClearValue: 0,
    depthLoadOp: 'clear',
    depthStoreOp: 'store',
  };
  readonly #opaqueDesc: GPURenderPassDescriptor = {
    label: 'prepass.opaque',
    colorAttachments: [this.#normalAttachment, this.#motionAttachment],
    depthStencilAttachment: this.#opaqueDepth,
  };

  readonly #waterDepthAttachment: GPURenderPassColorAttachment = {
    view: undefined as unknown as GPUTextureView,
    clearValue: { r: 0, g: 0, b: 0, a: 0 },
    loadOp: 'clear',
    storeOp: 'store',
  };
  readonly #waterSurfaceAttachment: GPURenderPassColorAttachment = {
    view: undefined as unknown as GPUTextureView,
    clearValue: { r: 0, g: 0, b: 0, a: 0 },
    loadOp: 'clear',
    storeOp: 'store',
  };
  readonly #waterDepthStencil: GPURenderPassDepthStencilAttachment = {
    view: undefined as unknown as GPUTextureView,
    depthReadOnly: true,
  };
  readonly #waterDesc: GPURenderPassDescriptor = {
    label: 'prepass.waterSurface',
    colorAttachments: [this.#waterDepthAttachment, this.#waterSurfaceAttachment],
    depthStencilAttachment: this.#waterDepthStencil,
  };
  // Clear-only descriptor for the wet->dry transition frame: omits depthStencilAttachment so TBDR
  // never binds or loads opaque depth32float when waterDrawers === 0.
  readonly #waterClearDesc: GPURenderPassDescriptor = {
    label: 'prepass.waterSurface',
    colorAttachments: [this.#waterDepthAttachment, this.#waterSurfaceAttachment],
  };

  readonly #basePasses: FrameHookPass[] = [];
  readonly #discardPasses: FrameHookPass[] = [];
  readonly #backgroundPasses: FrameHookPass[] = [];
  readonly #waterPasses: FrameHookPass[] = [];

  #device: GPUDevice | null = null;
  #halfWaterDepthTex: GPUTexture | null = null;
  #halfWaterDepthView: GPUTextureView | null = null;
  #halfWaterSurfaceTex: GPUTexture | null = null;
  #halfWaterSurfaceView: GPUTextureView | null = null;
  #halfWaterW = 0;
  #halfWaterH = 0;

  #waterSurfaceDirty = false;
  #waterSurfaceHalfDirty = false;
  #lastOpaqueDrawers = 0;
  #lastWaterDrawers = 0;
  #destroyed = false;

  get stats(): { opaqueDrawers: number; waterDrawers: number } {
    return {
      opaqueDrawers: this.#lastOpaqueDrawers,
      waterDrawers: this.#lastWaterDrawers,
    };
  }

  /** True once initialized on a real `GPUDevice` supporting half-res `waterSurface` target allocation (#4722). */
  get supportsHalfWaterPrepass(): boolean {
    return !this.#destroyed && typeof this.#device?.createTexture === 'function';
  }

  #destroyHalfWaterTargets(): void {
    safeDestroyTexture(this.#halfWaterDepthTex);
    safeDestroyTexture(this.#halfWaterSurfaceTex);
    this.#halfWaterDepthTex = null;
    this.#halfWaterDepthView = null;
    this.#halfWaterSurfaceTex = null;
    this.#halfWaterSurfaceView = null;
    this.#halfWaterW = 0;
    this.#halfWaterH = 0;
    this.#waterSurfaceHalfDirty = false;
  }

  #ensureHalfWaterTargets(device: GPUDevice, width: number, height: number): boolean {
    if (
      this.#halfWaterDepthView &&
      this.#halfWaterSurfaceView &&
      this.#halfWaterW === width &&
      this.#halfWaterH === height
    ) {
      return true;
    }
    let nextDepth: GPUTexture | null = null;
    let nextSurface: GPUTexture | null = null;
    try {
      nextDepth = device.createTexture({
        label: 'prepass.halfWaterDepth',
        size: { width, height },
        format: RENDER_TARGETS.waterDepth.format,
        usage: HALF_WATER_TEX_USAGE,
      });
      nextSurface = device.createTexture({
        label: 'prepass.halfWaterSurface',
        size: { width, height },
        format: RENDER_TARGETS.waterSurface.format,
        usage: HALF_WATER_TEX_USAGE,
      });
      const nextDepthView = nextDepth.createView({ label: 'prepass.halfWaterDepth' });
      const nextSurfaceView = nextSurface.createView({ label: 'prepass.halfWaterSurface' });
      this.#destroyHalfWaterTargets();
      this.#halfWaterDepthTex = nextDepth;
      this.#halfWaterDepthView = nextDepthView;
      this.#halfWaterSurfaceTex = nextSurface;
      this.#halfWaterSurfaceView = nextSurfaceView;
      this.#halfWaterW = width;
      this.#halfWaterH = height;
      return true;
    } catch {
      safeDestroyTexture(nextDepth);
      safeDestroyTexture(nextSurface);
      return false;
    }
  }

  #runWaterSurfacePass(
    ctx: HifiFrameContext,
    desc: GPURenderPassDescriptor,
    depthView: GPUTextureView,
    surfaceView: GPUTextureView,
    stencilView: GPUTextureView | undefined,
    width: number,
    height: number,
    drawCount: number,
    onBegin?: () => void,
  ): boolean {
    let waterPass: GPURenderPassEncoder | null = null;
    let committed = false;
    try {
      this.#waterDepthAttachment.view = depthView;
      this.#waterSurfaceAttachment.view = surfaceView;
      this.#waterDepthStencil.view = stencilView as GPUTextureView;
      waterPass = ctx.encoder.beginRenderPass(desc);
      applySharedColorViewport(waterPass, width, height);
      onBegin?.();
      for (let i = drawCount - 1; i >= 0; i--) {
        this.#waterPasses[i]?.prepass?.(ctx, waterPass);
      }
      committed = true;
    } finally {
      try {
        waterPass?.end();
      } finally {
        const none = undefined as unknown as GPUTextureView;
        this.#waterDepthAttachment.view = none;
        this.#waterSurfaceAttachment.view = none;
        this.#waterDepthStencil.view = none;
      }
    }
    return committed;
  }

  async init(device: GPUDevice, _ring: RingSpec): Promise<void> {
    if (this.#device !== null && this.#device !== device) {
      this.#destroyHalfWaterTargets();
    }
    this.#device = device;
    this.#destroyed = false;
    this.#waterSurfaceDirty = false;
  }

  setRing(_ring: RingSpec): void {}

  encode(baseCtx: FrameContext): void {
    this.#lastOpaqueDrawers = 0;
    this.#lastWaterDrawers = 0;
    const ctx = baseCtx as HifiFrameContext;
    if (ctx) {
      ctx.waterPrepassHalfRes = false;
      ctx.waterDepthView = undefined;
      ctx.waterSurfaceView = undefined;
      ctx.waterSurfaceWidth = undefined;
      ctx.waterSurfaceHeight = undefined;
    }
    if (this.#destroyed) return;
    if (!prepassCanEncode(ctx)) return;
    // prepassCanEncode() guarantees targets.views with normalRoughness/motion, depthView and encoder.
    const views = ctx.targets?.views as NonNullable<
      NonNullable<HifiFrameContext['targets']>['views']
    >;
    const normalView = views.normalRoughness as GPUTextureView;
    const motionView = views.motion as GPUTextureView;

    const passes = ctx.passes;
    const count = passes ? passes.length : 0;

    // 0. Allow compute-driven passes (e.g. groundcover scatter/cull) to prepare indirect args
    // before the shared opaque GPURenderPassEncoder locks ctx.encoder. `Renderer` normally runs
    // these hooks itself in each owning pass's GpuTimer segment and stamps
    // `prepassPreparedSeq`; only standalone callers (workbenches, tests) reach this loop (#4730).
    const preparedByRenderer =
      ctx.frameSeq !== undefined && ctx.prepassPreparedSeq === ctx.frameSeq;
    if (!preparedByRenderer) {
      for (let i = 0; i < count; i++) {
        const p = passes?.[i] as FrameHookPass | undefined;
        if (p && p !== this && p.preparePrepass) {
          p.preparePrepass(ctx);
        }
      }
    }

    const basePasses = this.#basePasses;
    const discardPasses = this.#discardPasses;
    const backgroundPasses = this.#backgroundPasses;
    const waterPasses = this.#waterPasses;
    basePasses.length = 0;
    discardPasses.length = 0;
    backgroundPasses.length = 0;
    waterPasses.length = 0;

    // 1. Shared opaque prepass: depth (reversed Z, write 'greater'), normalRoughness, motion.
    //    Schedule in four TBDR-friendly phases so hardware HSR / Early-Z maximizes rejection:
    //    (a) non-discard foreground (e.g. groundcover, digging; order > terrain) fills near depth,
    //    (b) non-discard base geometry (e.g. terrain; order <= terrain) fills horizon depth,
    //    (c) alpha-tested / discard passes (e.g. trees fade + impostors) run against terrain Hi-Z,
    //    (d) distant background passes (`prepassBackground`, e.g. horizon-skirt) run last so
    //        Early-Z skips every pixel already covered by terrain and foreground (#794).
    //    Classify every participant in one descending scan into pre-allocated scratch queues so
    //    phases (b)-(d) and waterSurface never rescan `ctx.passes` or re-read `hasPrepassWork`.
    let opaqueDrawers = 0;
    let opaquePass: GPURenderPassEncoder | null = null;
    try {
      try {
        this.#normalAttachment.view = normalView;
        this.#motionAttachment.view = motionView;
        this.#opaqueDepth.view = ctx.depthView;
        opaquePass = ctx.encoder.beginRenderPass(this.#opaqueDesc);
        // Phase (a): non-discard foreground passes (descending order: closest first).
        // Discard-using foreground passes that expose `prepassOpaque` (e.g. TreePass Band 0/1
        // opaque meshes) emit their discard-free subset here before terrain so HSR skips covered
        // terrain prepass fragments, then run fade/impostors in Phase (c) (#794).
        for (let i = count - 1; i >= 0; i--) {
          const p = passes?.[i] as FrameHookPass | undefined;
          if (!p || p === this || !p.prepass) continue;
          if (p.hasPrepassWork === false) continue;
          if ((p.prepassKind ?? 'opaque') === 'waterSurface') {
            waterPasses.push(p);
            continue;
          }
          if (p.prepassBackground) {
            backgroundPasses.push(p);
            continue;
          }
          if (p.prepassHasDiscard) {
            discardPasses.push(p);
            if (p.prepassOpaque && p.order > PASS_ORDER.terrain) {
              p.prepassOpaque(ctx, opaquePass);
            }
            continue;
          }
          if (p.order > PASS_ORDER.terrain) {
            p.prepass(ctx, opaquePass);
            opaqueDrawers++;
          } else {
            basePasses.push(p);
          }
        }
        // Phase (b): non-discard base passes (e.g. terrain) in ascending pass order.
        for (let i = basePasses.length - 1; i >= 0; i--) {
          basePasses[i]?.prepass?.(ctx, opaquePass);
          opaqueDrawers++;
        }
        // Phase (c): discard-using opaque passes (e.g. trees dithered fades + impostors) in ascending order.
        for (let i = discardPasses.length - 1; i >= 0; i--) {
          discardPasses[i]?.prepass?.(ctx, opaquePass);
          opaqueDrawers++;
        }
        // Phase (d): distant background passes behind terrain (e.g. horizon-skirt) in ascending order.
        for (let i = backgroundPasses.length - 1; i >= 0; i--) {
          backgroundPasses[i]?.prepass?.(ctx, opaquePass);
          opaqueDrawers++;
        }
      } finally {
        basePasses.length = 0;
        discardPasses.length = 0;
        backgroundPasses.length = 0;
        try {
          opaquePass?.end();
        } finally {
          const none = undefined as unknown as GPUTextureView;
          this.#normalAttachment.view = none;
          this.#motionAttachment.view = none;
          this.#opaqueDepth.view = none;
        }
      }
      ctx.prepassRan = true;
      this.#lastOpaqueDrawers = opaqueDrawers;

      // 2. Shared waterSurface prepass: at >= WATER_PREPASS_HALF_RES_MIN_WIDTH when all water
      //    drawers support soft-depth half-res, renders into half-res `waterDepth` (`r32float`)
      //    + `waterSurface` (`rgba8unorm`) without loading full-res `depth32float` (#4722).
      //    Otherwise binds read-only full-res depth against `targets.views.waterDepth/Surface`.
      //    Skipped completely when no pass has wet draws this frame (and cleared once on dry transition).
      const waterDrawers = waterPasses.length;
      const waterDepthView = views.waterDepth;
      const waterSurfaceView = views.waterSurface;
      let allHalfReady = waterDrawers > 0;
      for (let i = 0; i < waterDrawers; i++) {
        if (waterPasses[i]?.prepassHalfResReady !== true) {
          allHalfReady = false;
          break;
        }
      }
      const iw = ctx.targets?.internalWidth ?? ctx.width ?? 0;
      const ih = ctx.targets?.internalHeight ?? ctx.height ?? 0;
      const halfEligible =
        this.supportsHalfWaterPrepass &&
        Number.isFinite(iw) &&
        iw >= WATER_PREPASS_HALF_RES_MIN_WIDTH &&
        Number.isFinite(ih) &&
        ih >= 2 &&
        ctx.depthView !== undefined;
      if (!halfEligible && this.#halfWaterDepthTex !== null) {
        this.#destroyHalfWaterTargets();
      }
      const halfW = halfEligible ? renderTargetExtent(iw, 0.5) : 0;
      const halfH = halfEligible ? renderTargetExtent(ih, 0.5) : 0;
      const useHalfWater =
        halfEligible &&
        allHalfReady &&
        this.#ensureHalfWaterTargets(this.#device as GPUDevice, halfW, halfH);

      if (useHalfWater && this.#halfWaterDepthView && this.#halfWaterSurfaceView) {
        ctx.waterPrepassHalfRes = true;
        ctx.waterDepthView = this.#halfWaterDepthView;
        ctx.waterSurfaceView = this.#halfWaterSurfaceView;
        ctx.waterSurfaceWidth = halfW;
        ctx.waterSurfaceHeight = halfH;
        // Uses depthless clear-to-0 pass desc; fsPrepassHalf rejects occluded pixels against
        // full-res depth via textureLoad so TBDR avoids loading 14.7 MB depth32float (#4722).
        this.#runWaterSurfacePass(
          ctx,
          this.#waterClearDesc,
          this.#halfWaterDepthView,
          this.#halfWaterSurfaceView,
          undefined,
          halfW,
          halfH,
          waterDrawers,
          () => {
            this.#waterSurfaceHalfDirty = true;
          },
        );
      } else if (
        waterDrawers === 0 &&
        this.#waterSurfaceHalfDirty &&
        this.#halfWaterDepthView &&
        this.#halfWaterSurfaceView
      ) {
        if (
          this.#runWaterSurfacePass(
            ctx,
            this.#waterClearDesc,
            this.#halfWaterDepthView,
            this.#halfWaterSurfaceView,
            undefined,
            this.#halfWaterW,
            this.#halfWaterH,
            0,
          )
        ) {
          this.#waterSurfaceHalfDirty = false;
        }
      }

      if (
        !useHalfWater &&
        waterDepthView &&
        waterSurfaceView &&
        (waterDrawers > 0 || this.#waterSurfaceDirty)
      ) {
        const committed = this.#runWaterSurfacePass(
          ctx,
          waterDrawers > 0 ? this.#waterDesc : this.#waterClearDesc,
          waterDepthView,
          waterSurfaceView,
          waterDrawers > 0 ? ctx.depthView : undefined,
          iw,
          ih,
          waterDrawers,
          waterDrawers > 0
            ? () => {
                // Once the water pass begins with active drawers, waterSurface may receive partial
                // writes even if a drawer throws mid-pass, so mark dirty immediately so a subsequent
                // dry frame still runs a clear pass.
                this.#waterSurfaceDirty = true;
              }
            : undefined,
        );
        if (committed && waterDrawers === 0) {
          this.#waterSurfaceDirty = false;
        }
      }

      this.#lastOpaqueDrawers = opaqueDrawers;
      this.#lastWaterDrawers = waterDrawers;
    } finally {
      waterPasses.length = 0;
    }
  }

  destroy(): void {
    this.#destroyed = true;
    this.#destroyHalfWaterTargets();
    this.#device = null;
    this.#waterSurfaceDirty = false;
    this.#lastOpaqueDrawers = 0;
    this.#lastWaterDrawers = 0;
    this.#basePasses.length = 0;
    this.#discardPasses.length = 0;
    this.#backgroundPasses.length = 0;
    this.#waterPasses.length = 0;
    const none = undefined as unknown as GPUTextureView;
    this.#normalAttachment.view = none;
    this.#motionAttachment.view = none;
    this.#opaqueDepth.view = none;
    this.#waterDepthAttachment.view = none;
    this.#waterSurfaceAttachment.view = none;
    this.#waterDepthStencil.view = none;
  }
}

const factory: RenderPassFactory = () => new PrepassPass();
export default factory;
