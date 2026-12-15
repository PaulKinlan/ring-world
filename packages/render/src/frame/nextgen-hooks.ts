// Opt-in next-gen GPU plumbing for Renderer (#5376, #5374):
// - `hizOcclusion` (`?flags=hiz-cull`): builds a multi-mip reversed-Z conservative `min` Hi-Z
//   pyramid after PrepassPass and feeds `ctx.hizPyramid` + `setHiZPyramid()` to `TreePass` & `GroundCoverPass`.
// - `reactiveMask` (`?flags=taau-reactive`): owns an internal-res `r8unorm` reactive mask cleared
//   to 0 each frame, exposed as `ctx.reactiveView` and bound into `ResolvePass.setReactiveMaskView()`.
// - `rcasSharpness` (`?flags=taau-reactive` -> 0.55): forwards `[0, 1]` RCAS strength to `PostPass`.
// - `froxelVolumetrics` (`?flags=froxel-volumetrics`): activates `AtmoHifiPass` volumetric froxel
//   temporal ping-pong & cloud-shadow coupling (`CloudsPass.shadowMap` -> `ctx.cloudShadowView`).
// When omitted / disabled (default), allocates zero GPU textures/pipelines and adds zero CPU/GPU passes.
import type { Quality, RenderPass, RingSpec, ViewState } from '@arcward/core';
import { PASS_ORDER } from '@arcward/core';
import { createHiZPyramid, type HiZPyramid } from '../hiz/pyramid.ts';
import { clampRcasSharpness } from '../post/rcas.ts';
import { createReactiveMaskTarget } from '../resolve/reactive.ts';
import type { MotionReactivePass } from './camera-motion.ts';
import type { ColorPassCoalescer } from './coalesce.ts';
import type { HifiFrameContext } from './hifi-hooks.ts';

export const NEXTGEN_HIZ_CULL_FLAG = 'hiz-cull';
export const NEXTGEN_TAAU_REACTIVE_FLAG = 'taau-reactive';
export const NEXTGEN_FROXEL_VOLUMETRICS_FLAG = 'froxel-volumetrics';
export const NEXTGEN_DEFAULT_RCAS_SHARPNESS = 0.55;

export interface HiZPyramidSnapshot {
  readonly texture: GPUTexture | null;
  readonly textureView: GPUTextureView;
  readonly mipCount: number;
  readonly mip0Width: number;
  readonly mip0Height: number;
  readonly srcWidth: number;
  readonly srcHeight: number;
  readonly usePrevViewProj: boolean;
}

interface HiZPyramidTargetPass {
  setHiZPyramid(source: HiZPyramidSnapshot | null): void;
}

interface GroundCoverHiZTargetPass {
  setHiZPyramid(
    view: GPUTextureView | null,
    mip0Width?: number,
    mip0Height?: number,
    mipCount?: number,
    usePrevViewProj?: boolean,
  ): void;
}

interface HiZCullToggleTarget {
  setHiZCullEnabled(enabled: boolean): void;
}

interface ReactiveMaskTargetPass {
  setReactiveMaskView(view: GPUTextureView | null): void;
}

interface RcasPostTargetPass {
  setRcasSharpness(sharpness: number): void;
}

interface FroxelVolumetricsTargetPass {
  setVolumetricsEnabled(enabled: boolean): void;
}

interface CloudShadowSourcePass {
  readonly shadowMap: {
    readonly view: GPUTextureView | null;
    readonly matrix: Float32Array;
  } | null;
}

export interface NextGenFrameContext extends HifiFrameContext {
  /** Reversed-Z conservative `min` Hi-Z pyramid snapshot, populated after `PrepassPass` when `hizOcclusion` is on. */
  hizPyramid?: HiZPyramidSnapshot;
  /** Internal-resolution `r8unorm` reactive mask view cleared to `0`, when `reactiveMask` is on. */
  reactiveView?: GPUTextureView;
  /** Optional cloud shadow transmittance texture view coupled into `AtmoHifiPass` froxels. */
  cloudShadowView?: GPUTextureView;
  /** Optional 4x4 column-major cloud shadow projection matrix matching `cloudShadowView`. */
  cloudShadowMatrix?: Float32Array;
  /** Optional runtime enable override for froxel cloud-shadow sampling. */
  cloudShadowEnabled?: boolean;
}

export interface NextGenRendererOptions {
  /** Enable lazy reversed-Z Hi-Z pyramid generation right after `PrepassPass` (default `false`). */
  readonly hizOcclusion?: boolean;
  /** Enable internal-resolution `r8unorm` TAAU reactive mask allocation + per-frame clear (default `false`). */
  readonly reactiveMask?: boolean;
  /** Fused 5-tap RCAS contrast-adaptive sharpening `[0, 1]` forwarded to `PostPass` (default `0`). */
  readonly rcasSharpness?: number;
  /** Enable `AtmoHifiPass` volumetric froxel temporal ping-pong & cloud-shadow shafts (default `false`). */
  readonly froxelVolumetrics?: boolean;
}

/** Maps runtime render flag tokens to opt-in `NextGenRendererOptions` (all off by default). */
export function nextGenOptionsFromFlags(flags: ReadonlySet<string>): NextGenRendererOptions {
  const taauReactive = flags.has(NEXTGEN_TAAU_REACTIVE_FLAG);
  return {
    hizOcclusion: flags.has(NEXTGEN_HIZ_CULL_FLAG),
    reactiveMask: taauReactive,
    ...(taauReactive ? { rcasSharpness: NEXTGEN_DEFAULT_RCAS_SHARPNESS } : {}),
    froxelVolumetrics: flags.has(NEXTGEN_FROXEL_VOLUMETRICS_FLAG),
  };
}

interface MutableHiZPyramidSnapshot {
  texture: GPUTexture | null;
  textureView: GPUTextureView;
  mipCount: number;
  mip0Width: number;
  mip0Height: number;
  srcWidth: number;
  srcHeight: number;
  usePrevViewProj: boolean;
}

function isHiZTargetPass(p: RenderPass | undefined): p is RenderPass & HiZPyramidTargetPass {
  return Boolean(p && typeof (p as Partial<HiZPyramidTargetPass>).setHiZPyramid === 'function');
}

function isReactiveTargetPass(p: RenderPass | undefined): p is RenderPass & ReactiveMaskTargetPass {
  return Boolean(
    p && typeof (p as Partial<ReactiveMaskTargetPass>).setReactiveMaskView === 'function',
  );
}

function isRcasTargetPass(p: RenderPass | undefined): p is RenderPass & RcasPostTargetPass {
  return Boolean(p && typeof (p as Partial<RcasPostTargetPass>).setRcasSharpness === 'function');
}

function isFroxelVolumetricsTarget(
  p: RenderPass | undefined,
): p is RenderPass & FroxelVolumetricsTargetPass {
  return Boolean(
    p && typeof (p as Partial<FroxelVolumetricsTargetPass>).setVolumetricsEnabled === 'function',
  );
}

function applyHiZToTarget(target: RenderPass, snap: HiZPyramidSnapshot | null): void {
  const toggle = target as Partial<HiZCullToggleTarget>;
  if (typeof toggle.setHiZCullEnabled === 'function') {
    toggle.setHiZCullEnabled(snap !== null);
  }
  if (target.name === 'groundcover') {
    const gc = target as unknown as GroundCoverHiZTargetPass;
    if (snap) {
      gc.setHiZPyramid(
        snap.textureView,
        snap.mip0Width,
        snap.mip0Height,
        snap.mipCount,
        snap.usePrevViewProj,
      );
    } else {
      gc.setHiZPyramid(null, 0, 0, 0, false);
    }
    return;
  }
  (target as unknown as HiZPyramidTargetPass).setHiZPyramid(snap);
}

/** Allocates `Renderer`'s reusable per-frame context object once during construction. */
export function createInitialFrameContext(
  view: ViewState,
  quality: Quality,
  passes: RenderPass[],
  artDials: readonly [number, number, number, number],
  dtS: number,
): NextGenFrameContext {
  return {
    device: undefined as unknown as GPUDevice,
    encoder: undefined as unknown as GPUCommandEncoder,
    colorView: undefined as unknown as GPUTextureView,
    depthView: undefined as unknown as GPUTextureView,
    frameUniforms: undefined as unknown as GPUBuffer,
    view,
    origin: { absS: 0, u: 0, h: 0 },
    ring: undefined as unknown as RingSpec,
    timeS: 0,
    quality,
    width: 1,
    height: 1,
    targets: undefined,
    passes,
    prepassRan: false,
    prepassPreparedSeq: -1,
    resolvedHistory: false,
    dtS,
    outputView: undefined,
    outputTexture: undefined,
    outputFormat: undefined,
    postToneMapHooks: undefined,
    postToneMapHooksRan: false,
    artDials,
    hizPyramid: undefined,
    reactiveView: undefined,
    cloudShadowView: undefined,
    cloudShadowMatrix: undefined,
    cloudShadowEnabled: undefined,
  };
}

/** Coordinates opt-in Hi-Z pyramid, reactive-mask target, RCAS, and froxel volumetric state with zero steady-state allocations. */
export class NextGenFramePlumbing {
  #hizEnabled: boolean;
  #reactiveEnabled: boolean;
  #rcasSharpness: number;
  #rcasConfigured: boolean;
  #froxelEnabled: boolean;
  #froxelConfigured: boolean;

  #hiz: HiZPyramid | null = null;
  #reactiveTarget: ReturnType<typeof createReactiveMaskTarget> | null = null;
  #hizBoundToPass = false;
  #reactiveBoundToPass = false;
  #postColorMotionRan = false;

  readonly #hizSnapshot: MutableHiZPyramidSnapshot = {
    texture: null,
    textureView: undefined as unknown as GPUTextureView,
    mipCount: 0,
    mip0Width: 0,
    mip0Height: 0,
    srcWidth: 0,
    srcHeight: 0,
    usePrevViewProj: false,
  };
  readonly #reactiveColorAttachment: GPURenderPassColorAttachment = {
    view: undefined as unknown as GPUTextureView,
    clearValue: { r: 0, g: 0, b: 0, a: 0 },
    loadOp: 'clear',
    storeOp: 'store',
  };
  readonly #reactiveClearDesc: GPURenderPassDescriptor = {
    label: 'nextgen.reactive-clear',
    colorAttachments: [this.#reactiveColorAttachment],
  };

  constructor(opts: NextGenRendererOptions = {}) {
    this.#hizEnabled = Boolean(opts.hizOcclusion);
    this.#reactiveEnabled = Boolean(opts.reactiveMask);
    this.#rcasConfigured = opts.rcasSharpness !== undefined;
    this.#rcasSharpness = clampRcasSharpness(opts.rcasSharpness);
    this.#froxelConfigured = opts.froxelVolumetrics !== undefined;
    this.#froxelEnabled = Boolean(opts.froxelVolumetrics);
  }

  get hizOcclusion(): boolean {
    return this.#hizEnabled;
  }

  get reactiveMask(): boolean {
    return this.#reactiveEnabled;
  }

  get rcasSharpness(): number {
    return this.#rcasSharpness;
  }

  get froxelVolumetrics(): boolean {
    return this.#froxelEnabled;
  }

  /** Active `HiZPyramid` instance when `hizOcclusion` has run at least one prepass frame. */
  get hizPyramid(): HiZPyramid | null {
    return this.#hiz;
  }

  /** Active `r8unorm` reactive mask view when `reactiveMask` is enabled and allocated. */
  get reactiveView(): GPUTextureView | null {
    return this.#reactiveTarget?.view ?? null;
  }

  setHizOcclusion(enabled: boolean, passes?: readonly RenderPass[]): void {
    const next = Boolean(enabled);
    if (this.#hizEnabled === next) return;
    this.#hizEnabled = next;
    if (!next) {
      this.#destroyHiZ();
      if (passes) this.applyToPasses(passes);
    }
  }

  setReactiveMask(enabled: boolean, passes?: readonly RenderPass[]): void {
    const next = Boolean(enabled);
    if (this.#reactiveEnabled === next) return;
    this.#reactiveEnabled = next;
    if (!next) {
      this.#destroyReactive();
      if (passes) this.applyToPasses(passes);
    }
  }

  setRcasSharpness(sharpness: number, passes?: readonly RenderPass[]): void {
    this.#rcasConfigured = true;
    this.#rcasSharpness = clampRcasSharpness(sharpness);
    if (passes) this.applyToPasses(passes);
  }

  setFroxelVolumetrics(enabled: boolean, passes?: readonly RenderPass[]): void {
    const next = Boolean(enabled);
    if (this.#froxelConfigured && this.#froxelEnabled === next) return;
    this.#froxelConfigured = true;
    this.#froxelEnabled = next;
    if (passes) this.applyToPasses(passes);
  }

  /** Syncs current opt-in state onto mounted passes whenever passes load or settings change. */
  applyToPasses(passes: readonly RenderPass[]): void {
    for (let i = 0; i < passes.length; i++) {
      const p = passes[i];
      if (!p) continue;
      if (this.#rcasConfigured && isRcasTargetPass(p)) {
        p.setRcasSharpness(this.#rcasSharpness);
      }
      if (this.#froxelConfigured && isFroxelVolumetricsTarget(p)) {
        p.setVolumetricsEnabled(this.#froxelEnabled);
      }
      if (!this.#reactiveEnabled && this.#reactiveBoundToPass && isReactiveTargetPass(p)) {
        p.setReactiveMaskView(null);
      }
      if (!this.#hizEnabled && this.#hizBoundToPass && isHiZTargetPass(p)) {
        applyHiZToTarget(p, null);
      }
    }
    if (!this.#reactiveEnabled) this.#reactiveBoundToPass = false;
    if (!this.#hizEnabled) this.#hizBoundToPass = false;
  }

  /** Allocates/clears the `r8unorm` reactive target at internal extent before passes encode. */
  /**
   * Unbinds previous-frame Hi-Z ahead of `preparePrepass()` on temporal-reset frames so passes
   * never test current-frame projection (reset `prevViewProj`) against last frame's depth pyramid.
   */
  resetHiZ(passes: readonly RenderPass[]): void {
    if (!this.#hizBoundToPass) return;
    for (let i = 0; i < passes.length; i++) {
      const target = passes[i];
      if (isHiZTargetPass(target)) {
        applyHiZToTarget(target, null);
      }
    }
    this.#hizBoundToPass = false;
  }

  prepareFrame(
    device: GPUDevice,
    encoder: GPUCommandEncoder,
    ctx: NextGenFrameContext,
    internalWidth: number,
    internalHeight: number,
    passes: readonly RenderPass[],
  ): void {
    ctx.hizPyramid = undefined;
    ctx.reactiveView = undefined;
    ctx.cloudShadowView = undefined;
    ctx.cloudShadowMatrix = undefined;
    ctx.cloudShadowEnabled = undefined;
    this.#postColorMotionRan = false;
    if (!this.#reactiveEnabled) return;

    if (!this.#reactiveTarget) {
      this.#reactiveTarget = createReactiveMaskTarget(device, 'nextgen.reactive-mask');
    }
    this.#reactiveTarget.ensureSize(internalWidth, internalHeight);
    const view = this.#reactiveTarget.view;
    if (!view) return;

    this.#reactiveColorAttachment.view = view;
    try {
      encoder.beginRenderPass(this.#reactiveClearDesc).end();
    } finally {
      this.#reactiveColorAttachment.view = undefined as unknown as GPUTextureView;
    }

    ctx.reactiveView = view;
    for (let i = 0; i < passes.length; i++) {
      const p = passes[i];
      if (isReactiveTargetPass(p)) {
        p.setReactiveMaskView(view);
        this.#reactiveBoundToPass = true;
      }
    }
  }

  /** Forwards live cloud-shadow transmittance view/matrix from `CloudsPass` into `ctx` for froxels. */
  afterPrepareShadows(ctx: NextGenFrameContext, passes: readonly RenderPass[]): void {
    if (!this.#froxelEnabled) return;
    for (let i = 0; i < passes.length; i++) {
      const p = passes[i];
      if (p?.name !== 'clouds') continue;
      const sm = (p as Partial<CloudShadowSourcePass>).shadowMap;
      if (sm?.view) {
        ctx.cloudShadowView = sm.view;
        ctx.cloudShadowMatrix = sm.matrix;
        ctx.cloudShadowEnabled = true;
      }
      return;
    }
  }

  /** Encodes conservative `min` Hi-Z mips right after `PrepassPass` and feeds downstream passes. */
  afterPass(
    device: GPUDevice,
    encoder: GPUCommandEncoder,
    pass: RenderPass,
    ctx: NextGenFrameContext,
    coalescer: ColorPassCoalescer,
    passes: readonly RenderPass[],
  ): void {
    if (!this.#hizEnabled || pass.order !== PASS_ORDER.prepass || !ctx.depthView) return;

    coalescer.flush();
    coalescer.setEligible(false);
    ctx.sharedColorPass = undefined;

    if (!this.#hiz) {
      this.#hiz = createHiZPyramid(device, { label: 'nextgen.hiz-min' });
    }
    const w = Math.max(1, Math.floor(ctx.width));
    const h = Math.max(1, Math.floor(ctx.height));
    this.#hiz.encode(encoder, ctx.depthView, w, h);

    const view = this.#hiz.textureView;
    if (!view) return;
    const snap = this.#hizSnapshot;
    snap.texture = this.#hiz.texture;
    snap.textureView = view;
    snap.mipCount = this.#hiz.mipCount;
    snap.mip0Width = this.#hiz.mip0Width;
    snap.mip0Height = this.#hiz.mip0Height;
    snap.srcWidth = this.#hiz.srcWidth;
    snap.srcHeight = this.#hiz.srcHeight;
    // TreePass & GroundCoverPass consume Hi-Z in preparePrepass() ahead of PrepassPass,
    // so downstream passes read the previous frame's pyramid and project with prevViewProj.
    snap.usePrevViewProj = true;

    ctx.hizPyramid = snap;
    for (let i = 0; i < passes.length; i++) {
      const target = passes[i];
      if (isHiZTargetPass(target)) {
        applyHiZToTarget(target, snap);
        this.#hizBoundToPass = true;
      }
    }
  }

  /**
   * Flushes the open shared colour pass, then (once the frame reaches `PASS_ORDER.resolve`, the
   * only consumer of post-colour `motion` / `reactiveView`) runs deferred motion/reactive writes (#6280).
   */
  flushColor(
    coalescer: ColorPassCoalescer,
    ctx: NextGenFrameContext,
    passes: readonly RenderPass[],
    order: number,
  ): void {
    coalescer.flush();
    if (order >= PASS_ORDER.resolve) this.encodePostColorMotion(ctx, passes);
  }

  /** Encodes deferred post-color `motion` / `reactiveView` updates once `sharedColorPass` has flushed (#6280). */
  encodePostColorMotion(ctx: NextGenFrameContext, passes: readonly RenderPass[]): void {
    if (this.#postColorMotionRan) return;
    this.#postColorMotionRan = true;
    if (!ctx.targets?.views?.motion && !ctx.reactiveView) return;
    for (let i = 0; i < passes.length; i++) {
      const p = passes[i] as (RenderPass & Partial<MotionReactivePass>) | undefined;
      if (p && typeof p.encodeMotionReactive === 'function') {
        p.encodeMotionReactive(ctx);
      }
    }
  }

  /** Clears per-frame transient context pointers cleanly in `Renderer.frame()`'s `finally` block. */
  finishFrame(ctx: NextGenFrameContext): void {
    ctx.hizPyramid = undefined;
    ctx.reactiveView = undefined;
    ctx.cloudShadowView = undefined;
    ctx.cloudShadowMatrix = undefined;
    ctx.cloudShadowEnabled = undefined;
  }

  /** Destroys GPU targets safely on `Renderer.destroy()` or GPU device loss. */
  teardown(): void {
    this.#destroyHiZ();
    this.#destroyReactive();
    this.#hizBoundToPass = false;
    this.#reactiveBoundToPass = false;
    this.#postColorMotionRan = false;
  }

  #destroyHiZ(): void {
    const hiz = this.#hiz;
    this.#hiz = null;
    this.#hizSnapshot.texture = null;
    this.#hizSnapshot.textureView = undefined as unknown as GPUTextureView;
    this.#hizSnapshot.mipCount = 0;
    this.#hizSnapshot.mip0Width = 0;
    this.#hizSnapshot.mip0Height = 0;
    this.#hizSnapshot.srcWidth = 0;
    this.#hizSnapshot.srcHeight = 0;
    if (!hiz) return;
    try {
      hiz.destroy();
    } catch {
      // Ignore lost-device destroy errors during teardown.
    }
  }

  #destroyReactive(): void {
    const target = this.#reactiveTarget;
    this.#reactiveTarget = null;
    if (!target) return;
    try {
      target.destroy();
    } catch {
      // Ignore lost-device destroy errors during teardown.
    }
  }
}
