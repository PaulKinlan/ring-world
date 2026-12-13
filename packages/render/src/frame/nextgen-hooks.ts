// Opt-in next-gen GPU plumbing for Renderer (#5376, #5374):
// - `hizOcclusion`: builds a multi-mip reversed-Z conservative `min` Hi-Z pyramid after PrepassPass
//   and delivers `ctx.hizPyramid` + `setHiZPyramid()` to occlusion-aware passes.
// - `reactiveMask`: owns an internal-res `r8unorm` reactive mask cleared to 0 each frame, exposed as
//   `ctx.reactiveView` and bound into `ResolvePass.setReactiveMaskView()`.
// - `rcasSharpness`: forwards `[0, 1]` Karis-normalized 5-tap RCAS strength to `PostPass`.
// When omitted / disabled (default), allocates zero GPU textures/pipelines and adds zero CPU/GPU passes.
import type { Quality, RenderPass, RingSpec, ViewState } from '@arcward/core';
import { PASS_ORDER } from '@arcward/core';
import { createHiZPyramid, type HiZPyramid } from '../hiz/pyramid.ts';
import { clampRcasSharpness } from '../post/rcas.ts';
import { createReactiveMaskTarget } from '../resolve/reactive.ts';
import type { ColorPassCoalescer } from './coalesce.ts';
import type { HifiFrameContext } from './hifi-hooks.ts';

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

interface ReactiveMaskTargetPass {
  setReactiveMaskView(view: GPUTextureView | null): void;
}

interface RcasPostTargetPass {
  setRcasSharpness(sharpness: number): void;
}

export interface NextGenFrameContext extends HifiFrameContext {
  /** Reversed-Z conservative `min` Hi-Z pyramid snapshot, populated after `PrepassPass` when `hizOcclusion` is on. */
  hizPyramid?: HiZPyramidSnapshot;
  /** Internal-resolution `r8unorm` reactive mask view cleared to `0`, when `reactiveMask` is on. */
  reactiveView?: GPUTextureView;
}

export interface NextGenRendererOptions {
  /** Enable lazy reversed-Z Hi-Z pyramid generation right after `PrepassPass` (default `false`). */
  readonly hizOcclusion?: boolean;
  /** Enable internal-resolution `r8unorm` TAAU reactive mask allocation + per-frame clear (default `false`). */
  readonly reactiveMask?: boolean;
  /** Fused 5-tap RCAS contrast-adaptive sharpening `[0, 1]` forwarded to `PostPass` (default `0`). */
  readonly rcasSharpness?: number;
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
  };
}

/** Coordinates opt-in Hi-Z pyramid, reactive-mask target, and RCAS state with zero steady-state allocations. */
export class NextGenFramePlumbing {
  #hizEnabled: boolean;
  #reactiveEnabled: boolean;
  #rcasSharpness: number;
  #rcasConfigured: boolean;

  #hiz: HiZPyramid | null = null;
  #reactiveTarget: ReturnType<typeof createReactiveMaskTarget> | null = null;
  #hizBoundToPass = false;
  #reactiveBoundToPass = false;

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

  /** Syncs current opt-in state onto mounted passes whenever passes load or settings change. */
  applyToPasses(passes: readonly RenderPass[]): void {
    for (let i = 0; i < passes.length; i++) {
      const p = passes[i];
      if (!p) continue;
      if (this.#rcasConfigured && isRcasTargetPass(p)) {
        p.setRcasSharpness(this.#rcasSharpness);
      }
      if (!this.#reactiveEnabled && this.#reactiveBoundToPass && isReactiveTargetPass(p)) {
        p.setReactiveMaskView(null);
      }
      if (!this.#hizEnabled && this.#hizBoundToPass && isHiZTargetPass(p)) {
        p.setHiZPyramid(null);
      }
    }
    if (!this.#reactiveEnabled) this.#reactiveBoundToPass = false;
    if (!this.#hizEnabled) this.#hizBoundToPass = false;
  }

  /** Allocates/clears the `r8unorm` reactive target at internal extent before passes encode. */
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
    snap.usePrevViewProj = false;

    ctx.hizPyramid = snap;
    for (let i = 0; i < passes.length; i++) {
      const target = passes[i];
      if (isHiZTargetPass(target)) {
        target.setHiZPyramid(snap);
        this.#hizBoundToPass = true;
      }
    }
  }

  /** Clears per-frame transient context pointers cleanly in `Renderer.frame()`'s `finally` block. */
  finishFrame(ctx: NextGenFrameContext): void {
    ctx.hizPyramid = undefined;
    ctx.reactiveView = undefined;
  }

  /** Destroys GPU targets safely on `Renderer.destroy()` or GPU device loss. */
  teardown(): void {
    this.#destroyHiZ();
    this.#destroyReactive();
    this.#hizBoundToPass = false;
    this.#reactiveBoundToPass = false;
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
