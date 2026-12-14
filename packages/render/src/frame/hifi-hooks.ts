// Frame-loop hook interfaces connecting render-hifi-integration (#152) with M1.5 feature
// passes (prepass at 150, scene-copy at 270, resolve/TAA at 800, post at 850) without
// expanding @arcward/core's minimal FrameContext / RenderPass contracts.
import {
  type FrameContext,
  type FrameTargets,
  type OutputRange,
  PASS_ORDER,
  QUALITY_TIERS,
  type Quality,
  type QualityLevel,
  type QualityPreset,
  type QualityTierSettings,
  type RenderPass,
  type RenderTargetName,
  type RingSpec,
  renderTargetExtent,
  type ViewState,
} from '@arcward/core';
import { SCENE_DEPTH_FORMAT } from './targets.ts';
import type { PostToneMapHook, ToneMap } from './tonemap.ts';
import type { UniformInputs } from './uniforms.ts';

/** Flag gating the M1.5 shared prepass (150) and scene-copy (270) passes. */
export const HIFI_FLAG = 'render-hifi';

/** Single-frame camera jump (metres) that triggers `resetHistory()` instead of reprojection. */
export const TELEPORT_RESET_M = 100;

/**
 * Hooks supplied by a temporal resolve / dynamic-resolution pass (typically PASS_ORDER.resolve)
 * or attached directly via `Renderer.setFrameHooks(...)`. Every callback must allocate nothing.
 */
export interface FrameHooks {
  /** Writes this frame's sub-pixel jitter `(jx, jy)` in NDC into `out2` (`clip.xy += j * clip.w`). */
  jitter?(
    frameIndex: number,
    internalW: number,
    internalH: number,
    quality: QualityLevel,
    out2: Float32Array,
  ): void;
  /** Returns desired internal resolution fraction of the output per axis (clamped to tier bounds). */
  internalScale?(quality: QualityLevel, rafDeltaMs: number): number;
  /** Called with the summed GPU pass duration (ms) when a timed frame readback lands. */
  gpuSample?(ms: number): void;
  /** Optional 4-tier quality preset synchronization for dynamic resolution (#4603). */
  setQualityPreset?(preset: QualityPreset | null): void;
}

/** Optional extensions a RenderPass may expose to participate in M1.5 frame hooks. */
export interface FrameHookPass extends RenderPass {
  readonly frameHooks?: FrameHooks;
  /**
   * Optional early-frame hook run by `Renderer` before `writeFrameUniforms` so a pass (e.g.
   * `CloudsPass`) can publish matrices such as `cloudShadow` into `FrameUniforms` with zero lag.
   */
  prepareFrameUniforms?(
    ring: RingSpec,
    view: Readonly<ViewState>,
    timeS: number,
    quality: Quality,
    inputs: UniformInputs,
  ): void;
  /**
   * Optional pre-loop compute hook run by `Renderer` before the ordered pass loop (timed in the
   * pass's own `GpuTimer` segment) so passes ordered after opaque geometry can populate shadow
   * resources read during `terrain`..`water`.
   */
  prepareShadows?(ctx: FrameContext): void;
  /**
   * Optional pre-composite compute hook run by `Renderer` immediately before passes `>= PASS_ORDER.water`
   * (timed in the pass's own `GpuTimer` segment) so compute stages (e.g. `CloudsPass` march/reproject)
   * run before the `[PASS_ORDER.water .. PASS_ORDER.resolve)` shared color pass opens.
   */
  preparePreComposite?(ctx: FrameContext): void;
  /**
   * Optional compute prep (e.g. groundcover scatter, tree cull, impostor bakes) run immediately
   * before the opaque prepass render pass opens. `Renderer` calls it in this pass's own
   * `GpuTimer` segment (so its compute is charged to `gpu.<pass>`, not `gpu.prepass`, #4730);
   * `PrepassPass` only calls it itself when encoded standalone (workbenches, tests).
   */
  preparePrepass?(ctx: FrameContext): void;
  /**
   * Optional non-discard foreground opaque subset of a `prepassHasDiscard` pass (e.g. close-up
   * Band 0/1 opaque tree meshes) scheduled in Phase (a) before base terrain so hardware HSR /
   * Early-Z rejects covered terrain prepass fragments (#794).
   */
  prepassOpaque?(ctx: FrameContext, pass: GPURenderPassEncoder): void;
  /**
   * Optional flag populated by `preparePrepass` indicating whether this pass has prepass draws
   * queued for the current frame. When explicitly `false`, `PrepassPass` skips invoking
   * `prepass()` (and avoids opening an empty `prepass.waterSurface` render pass on dry frames).
   */
  readonly hasPrepassWork?: boolean;
  /**
   * Optional hint that this pass's `prepass()` uses `discard` (e.g. alpha-tested impostors or
   * dithered LOD fades). `PrepassPass` schedules non-discard opaque passes first so Hi-Z / HSR
   * rejects occluded discard fragments before they fetch textures.
   */
  readonly prepassHasDiscard?: boolean;
  /**
   * Optional hint that this pass draws distant background/horizon geometry behind base terrain
   * (e.g. `OverviewSkirtPass`). `PrepassPass` schedules it last in the opaque prepass so Early-Z
   * / Hi-Z rejects pixels already covered by foreground, terrain, and vegetation (#794).
   */
  readonly prepassBackground?: boolean;
  /** Resets temporal history buffers after a teleport or ring change. */
  resetHistory?(): void;
}

/**
 * Extended `FrameTargets` populated by `Renderer` whenever the M1.5 targets are active.
 * Strictly extends `@arcward/core`'s `FrameTargets` so passes consuming only `views` and
 * `historyWrite` need no render-internal import.
 */
export interface HifiFrameTargets extends FrameTargets {
  readonly textures: Partial<Record<RenderTargetName, GPUTexture>>;
  /** Texture backing `historyWrite`, matching output resolution and `rgba16float`. */
  historyWriteTexture?: GPUTexture;
  /** Texture backing `ctx.colorView` (`rgba16float`, internal resolution, `COPY_SRC`). */
  sceneColorTexture?: GPUTexture;
  /** Texture backing `ctx.depthView` (`depth32float`, internal resolution, `COPY_SRC`). */
  sceneDepthTexture?: GPUTexture;
  /** Optional `depth32float` snapshot populated by `scene-copy` when `requestDepthCopy()` was called. */
  depthCopy?: GPUTextureView;
  depthCopyTexture?: GPUTexture;
  /** Opts into allocating and updating `depthCopy` inside `scene-copy` (order 270). */
  requestDepthCopy(): void;
}

/**
 * An already-open `GPURenderPassEncoder` targeting `ctx.colorView` (`storeOp: 'store'`), kept
 * open across consecutive compatible passes (`260..< sceneCopy` and `PASS_ORDER.water..< resolve`) so
 * lightweight overlay passes (`SkyDelightersPass`, `MicroLifePass`) can append draws without
 * opening an extra full-resolution TBDR `loadOp: 'load'` / `storeOp: 'store'` pass. Consumers must NOT call `end()`.
 */
export interface SharedColorPass {
  readonly encoder: GPURenderPassEncoder;
  /** True when the open pass has `ctx.depthView` attached (`depth32float`). */
  readonly hasDepth: boolean;
  /**
   * True when `hasDepth` is attached with `depthReadOnly: true` (e.g. `AtmospherePass` at order
   * 300), allowing depth-sampling overlay passes (`texture_depth_2d`) to coalesce via a
   * `depthWriteEnabled: false` pipeline without splitting the TBDR `rgba16float` pass (#2080).
   */
  readonly hasReadOnlyDepth?: boolean;
}

/** Shared read-only `depth32float` stencil state for passes coalescing into `hasReadOnlyDepth` hosts (#2080). */
export const READ_ONLY_DEPTH_STENCIL: GPUDepthStencilState = {
  format: SCENE_DEPTH_FORMAT,
  depthWriteEnabled: false,
  depthCompare: 'always',
};

export interface SharedColorPipelinePair {
  readonly depthless: GPURenderPipeline;
  readonly readOnlyDepth: GPURenderPipeline;
}

/**
 * Compiles the depthless primary pipeline and its `depthReadOnly: true` companion sequentially so
 * mid-init cancellation (`shouldAbort()`) aborts cleanly before issuing the second compilation (#2080).
 */
export async function createSharedColorPipelines(
  device: GPUDevice,
  desc: GPURenderPipelineDescriptor,
  shouldAbort: () => boolean,
): Promise<SharedColorPipelinePair | null> {
  const depthless =
    typeof device.createRenderPipelineAsync === 'function'
      ? await device.createRenderPipelineAsync(desc)
      : device.createRenderPipeline(desc);
  if (shouldAbort()) return null;

  const roDesc: GPURenderPipelineDescriptor = {
    ...desc,
    label: desc.label ? `${desc.label} (ro-depth)` : 'ro-depth',
    depthStencil: READ_ONLY_DEPTH_STENCIL,
  };
  const readOnlyDepth =
    typeof device.createRenderPipelineAsync === 'function'
      ? await device.createRenderPipelineAsync(roDesc)
      : device.createRenderPipeline(roDesc);
  if (shouldAbort()) return null;

  return { depthless, readOnlyDepth };
}

/**
 * Resolves the compatible pipeline when coalescing into `ctx.sharedColorPass`, returning `null`
 * if `sharedColorPass` is absent or attaches writable depth (`hasDepth && !hasReadOnlyDepth`).
 */
export function resolveSharedColorPipeline(
  shared: SharedColorPass | undefined,
  depthless: GPURenderPipeline,
  readOnlyDepth: GPURenderPipeline | null,
): GPURenderPipeline | null {
  if (!shared?.encoder) return null;
  if (!shared.hasDepth) return depthless;
  return shared.hasReadOnlyDepth && readOnlyDepth ? readOnlyDepth : null;
}

/** Sets viewport and scissor on a coalesced `sharedColorPass` encoder, falling back to output dims on invalid `internal*`. */
export function applySharedColorViewport(
  encoder: GPURenderPassEncoder,
  rawWidth: number | undefined,
  rawHeight: number | undefined,
  fallbackWidth = 0,
  fallbackHeight = 0,
): void {
  const pick = (v: number | undefined, fb: number): number => {
    if (v !== undefined && Number.isFinite(v) && v >= 1) return Math.floor(v);
    return Number.isFinite(fb) && fb >= 1 ? Math.floor(fb) : 0;
  };
  const w = pick(rawWidth, fallbackWidth);
  const h = pick(rawHeight, fallbackHeight);
  if (w <= 0 || h <= 0) return;
  if (typeof encoder.setViewport === 'function') {
    encoder.setViewport(0, 0, w, h, 0, 1);
  }
  if (typeof encoder.setScissorRect === 'function') {
    encoder.setScissorRect(0, 0, w, h);
  }
}

/** Extended runtime view of `FrameContext` delivered inside `@arcward/render`. */
export interface HifiFrameContext extends FrameContext {
  targets?: HifiFrameTargets;
  /** Open coalesced `ctx.colorView` render pass exposed by `Renderer`, if any. */
  sharedColorPass?: SharedColorPass;
  /** Active sorted passes for this frame (shared array reference; do not mutate). */
  passes?: readonly RenderPass[];
  /** True after `prepass` (order 150) has populated depth this frame; lit passes switch to `'equal'`. */
  prepassRan?: boolean;
  /** Monotonic per-attempt frame counter (increments even if a frame is aborted mid-encode). */
  frameSeq?: number;
  /**
   * Set to `frameSeq` once `Renderer` has run every `preparePrepass` hook for this frame in its
   * owning pass's timer segment, so `PrepassPass` does not run them again (#4730).
   */
  prepassPreparedSeq?: number;
  /** True when a resolve pass at `PASS_ORDER.resolve` (800) ran and wrote `targets.historyWrite`. */
  resolvedHistory?: boolean;
  /** Frame interval (seconds) derived from `frame(nowMs)` timestamps. */
  dtS?: number;
  /** Output target view supplied to `PASS_ORDER.post` (850) and post-tonemap overlay passes (< `debug`). */
  outputView?: GPUTextureView;
  /** Output texture supplied to `PASS_ORDER.post` (850) and post-tonemap overlay passes (< `debug`). */
  outputTexture?: GPUTexture;
  /** Format of `outputTexture` / `outputView`. */
  outputFormat?: GPUTextureFormat;
  /** Non-aliasing scene texture view exposed to post-tonemap glass overlays (HDR radiance). */
  sceneBackdropView?: GPUTextureView;
  /** Texture backing `sceneBackdropView`. */
  sceneBackdropTexture?: GPUTexture;
  /** True when `sceneBackdropView` contains linear HDR scene radiance. */
  sceneBackdropIsHdr?: boolean;
  /** What the output shows this frame (42-hdr-sky). Left out: `standard`. */
  outputRange?: OutputRange;
  /** Registered post-tone-map hooks (e.g. accessibility flash limiter). */
  postToneMapHooks?: readonly PostToneMapHook[];
  /** Set to `true` by the order-850 pass if it already encoded `postToneMapHooks`. */
  postToneMapHooksRan?: boolean;
  /** True when a pass earlier in the current frame emitted a full-frame flash (#5000). */
  flashActive?: boolean;
  /** `frameSeq` on which `flashActive` was last set true (#5000). */
  flashFrameSeq?: number;
  /** Source instance that set `flashActive` on the current frame (#5000). */
  flashSource?: unknown;
  /**
   * Current frame's art-dial multipliers `[hazeScale, archBrightness, bloom, grain]`
   * (reused array reference matching `FrameUniforms.artDials`; do not mutate).
   */
  artDials?: readonly [number, number, number, number];
  /** Active 4-tier quality preset (`low | medium | high | ultra`, #4603). */
  preset?: QualityPreset;
  /** Resolved per-tier settings matching `preset` (or legacy `QUALITY_TIERS[level]`). */
  tierSettings?: Readonly<QualityTierSettings>;
}

/**
 * True when `PrepassPass.encode()` will open its opaque render pass this frame: the M1.5
 * `normalRoughness` and `motion` views, scene depth, and a usable encoder are all present.
 * `Renderer` uses the same test before hoisting `preparePrepass` hooks into each owning pass's
 * timer segment (#4730).
 */
export function prepassCanEncode(ctx: HifiFrameContext): boolean {
  const views = ctx.targets?.views;
  return Boolean(
    views?.normalRoughness &&
      views.motion &&
      ctx.depthView &&
      ctx.encoder &&
      typeof ctx.encoder.beginRenderPass === 'function',
  );
}

const HIFI_PASS_ORDERS = new Set<number>([
  PASS_ORDER.prepass,
  PASS_ORDER.ambient,
  PASS_ORDER.sceneCopy,
  PASS_ORDER.reflections,
  PASS_ORDER.water,
  PASS_ORDER.clouds,
  PASS_ORDER.resolve,
  PASS_ORDER.post,
]);

/** Returns true when shared M1.5 render targets should be allocated for the active session. */
export function needsHifiTargets(
  flags: ReadonlySet<string>,
  passes: readonly RenderPass[],
): boolean {
  if (flags.has(HIFI_FLAG)) return true;
  for (let i = 0; i < passes.length; i++) {
    const p = passes[i];
    if (p && HIFI_PASS_ORDERS.has(p.order)) return true;
  }
  return false;
}

/** Finds the first pass that exposes `frameHooks`, or `null`. */
export function findFrameHooks(passes: readonly RenderPass[]): FrameHooks | null {
  for (let i = 0; i < passes.length; i++) {
    const hooks = (passes[i] as FrameHookPass | undefined)?.frameHooks;
    if (hooks) return hooks;
  }
  return null;
}

/** Minimal `PASS_ORDER.post` (`PostPass`) flash-limit target interface (#5000). */
export interface FlashLimitTarget extends RenderPass {
  setFlashActive(active: boolean): void;
}

/**
 * Records per-frame full-frame flash state on `ctx` without overwriting sibling flash sources on
 * the same `frameSeq`, and forwards the combined frame state to `PASS_ORDER.post` (`PostPass`).
 */
export function notifyPostFlashActive(
  ctx: HifiFrameContext,
  active: boolean,
  source?: unknown,
): FlashLimitTarget | null {
  let next: boolean;
  if (active) {
    ctx.flashActive = true;
    ctx.flashSource = source;
    if (typeof ctx.frameSeq === 'number') ctx.flashFrameSeq = ctx.frameSeq;
    next = true;
  } else {
    const sameFrameOtherSource =
      ctx.flashActive === true &&
      ctx.flashSource !== source &&
      (typeof ctx.frameSeq !== 'number' || ctx.flashFrameSeq === ctx.frameSeq);
    if (!sameFrameOtherSource) {
      ctx.flashActive = false;
      ctx.flashSource = undefined;
      next = false;
    } else {
      next = true;
    }
  }
  const passes = ctx.passes;
  if (!passes) return null;
  for (let i = 0; i < passes.length; i++) {
    const p = passes[i] as Partial<FlashLimitTarget> | undefined;
    if (p && p.order === PASS_ORDER.post && typeof p.setFlashActive === 'function') {
      p.setFlashActive(next);
      return p as FlashLimitTarget;
    }
  }
  return null;
}

/** Sorts render passes in ascending design-34 `order` (in-place, stable in ES2019+). */
export function sortPassesInOrder<T extends { readonly order: number }>(passes: T[]): T[] {
  return passes.sort((a, b) => a.order - b.order);
}

/** Clamps a requested dynamic-resolution scale to the tier's bounds (or 1 if invalid). */
export function clampInternalScale(
  quality: QualityLevel,
  rawScale: number,
  tierSettings?: Readonly<QualityTierSettings>,
): number {
  const tier = tierSettings ?? QUALITY_TIERS[quality];
  if (!Number.isFinite(rawScale)) return 1;
  return Math.min(tier.internalScaleMax, Math.max(tier.internalScaleMin, rawScale));
}

/**
 * Lowest internal scale the pixel budget may push a tier to, per axis: a quarter of the
 * output's pixels. Below this the temporal upscale has too little to work from.
 */
export const INTERNAL_SCALE_FLOOR = 0.5;

/**
 * Minimum target internal pixel budget (~640x480) before DynamicResolution stops shrinking
 * already DPR-reduced mobile backing canvases so `boot.dpr * internalScale` never compounds
 * into extreme sub-half-CSS blur (#6297). Applies when `ow * oh >= MOBILE_FLOOR_MIN_OUT_PX`
 * so synthetic micro-canvases (e.g. `64x32` in unit tests) retain exact fractional scaling.
 */
export const MOBILE_INTERNAL_FLOOR_PX = 640 * 480;
const MOBILE_FLOOR_MIN_OUT_PX = 36_000;

/** `?flags=no-internal-pixel-cap` turns the pixel budget off (comparisons, screenshots). */
export const NO_INTERNAL_PIXEL_CAP_FLAG = 'no-internal-pixel-cap';

/**
 * The most pixels a tier draws internally: its designed 16:9 output at its highest internal
 * scale (hero 2560x1440 = 3.69 MP, laptop 1440x810 = 1.17 MP). The tier's GPU budgets in 34
 * are for at most this much (issue #4572, decision 2026-12-10-internal-pixel-budget).
 */
export function internalPixelBudget(
  quality: QualityLevel,
  tierSettings?: Readonly<QualityTierSettings>,
): number {
  const tier = tierSettings ?? QUALITY_TIERS[quality];
  const h = tier.outputHeightPx * tier.internalScaleMax;
  return Math.round((h * 16) / 9) * h;
}

/**
 * What a big screen multiplies the internal scale by, per axis, so that the tier's highest
 * scale lands on its pixel budget: 1 at the designed output or smaller, below 1 on Retina,
 * 4K and 5K outputs. The output itself stays native; the temporal resolve upscales further.
 */
export function pixelBudgetFactor(
  quality: QualityLevel,
  outputWidth: number,
  outputHeight: number,
  tierSettings?: Readonly<QualityTierSettings>,
): number {
  const tier = tierSettings ?? QUALITY_TIERS[quality];
  const max = tier.internalScaleMax;
  const atMax = outputWidth * max * (outputHeight * max);
  if (!Number.isFinite(atMax) || atMax <= 0) return 1;
  return Math.min(1, Math.sqrt(internalPixelBudget(quality, tier) / atMax));
}

/**
 * Writes internal `(width, height)` clamped to `[1, maxDim]` into `out2` without allocating.
 * With hooks, the scale is the tier-clamped dynamic resolution scale times the pixel budget
 * factor (never under `INTERNAL_SCALE_FLOOR` unless the tier's own scale already is), so
 * dynamic resolution keeps its range below the budget. `capPixels: false` leaves the budget out.
 */
export function resolveInternalSize(
  outputWidth: number,
  outputHeight: number,
  quality: QualityLevel,
  hooks: FrameHooks | null,
  rafDeltaMs: number,
  maxDim: number,
  out2: Int32Array,
  capPixels = true,
  tierSettings?: Readonly<QualityTierSettings>,
): void {
  const safeMax = Number.isFinite(maxDim) && maxDim >= 1 ? Math.floor(maxDim) : 8192;
  const rawW = Number.isFinite(outputWidth) && outputWidth >= 1 ? Math.floor(outputWidth) : 1;
  const rawH = Number.isFinite(outputHeight) && outputHeight >= 1 ? Math.floor(outputHeight) : 1;
  const ow = Math.max(1, Math.min(safeMax, rawW));
  const oh = Math.max(1, Math.min(safeMax, rawH));
  if (!hooks?.internalScale) {
    out2[0] = ow;
    out2[1] = oh;
    return;
  }
  let scale = clampInternalScale(quality, hooks.internalScale(quality, rafDeltaMs), tierSettings);
  if (capPixels) {
    const budgeted = scale * pixelBudgetFactor(quality, ow, oh, tierSettings);
    scale = Math.min(scale, Math.max(INTERNAL_SCALE_FLOOR, budgeted));
    const outPx = ow * oh;
    if (quality === 'laptop' && outPx >= MOBILE_FLOOR_MIN_OUT_PX) {
      const floorScale = Math.min(1, Math.sqrt(MOBILE_INTERNAL_FLOOR_PX / outPx));
      if (floorScale > scale) scale = floorScale;
    }
  }
  out2[0] = Math.max(1, Math.min(safeMax, renderTargetExtent(ow, scale)));
  out2[1] = Math.max(1, Math.min(safeMax, renderTargetExtent(oh, scale)));
}

/** Exposes output target + non-aliasing HDR backdrop to post-tonemap overlay passes (`order` 850..<900). */
export function populatePostOverlayContext(
  ctx: HifiFrameContext,
  outputView: GPUTextureView,
  outputTexture: GPUTexture,
  outputFormat: GPUTextureFormat = ctx.outputFormat ?? outputTexture.format,
): void {
  ctx.outputView = outputView;
  ctx.outputTexture = outputTexture;
  ctx.outputFormat = outputFormat;
  const targets = ctx.targets;
  const useResolved = Boolean(ctx.resolvedHistory && targets?.historyWrite);
  ctx.sceneBackdropView = useResolved
    ? targets?.historyWrite
    : (targets?.views?.sceneCopy ?? ctx.colorView);
  ctx.sceneBackdropTexture = useResolved
    ? targets?.historyWriteTexture
    : (targets?.textures?.sceneCopy ?? targets?.sceneColorTexture);
  ctx.sceneBackdropIsHdr = true;
}

/** Clears per-frame output target and backdrop fields once post-tonemap passes complete. */
export function clearPostOverlayContext(ctx: HifiFrameContext): void {
  ctx.outputView = undefined;
  ctx.outputTexture = undefined;
  ctx.sceneBackdropView = undefined;
  ctx.sceneBackdropTexture = undefined;
  ctx.sceneBackdropIsHdr = undefined;
}

/** Keeps post-tonemap output & backdrop views active only for `PASS_ORDER.post < order < PASS_ORDER.debug`. */
export function syncPostOverlayContextForPass(
  ctx: HifiFrameContext,
  order: number,
  postEncoded: boolean,
  hooks: readonly PostToneMapHook[],
  encoder: GPUCommandEncoder,
): void {
  const view = ctx.outputView;
  const tex = ctx.outputTexture;
  if (postEncoded && order > PASS_ORDER.post && order < PASS_ORDER.debug && tex && view) {
    populatePostOverlayContext(ctx, view, tex);
  } else if (order >= PASS_ORDER.debug) {
    if (postEncoded && tex && view) flushPostToneMapHooks(hooks, ctx, encoder, view, tex);
    clearPostOverlayContext(ctx);
  }
}

/** True when at least one post-tonemap overlay pass (`850 < order < 900`) is active in the frame. */
export function hasPostOverlayPass(passes: readonly RenderPass[]): boolean {
  for (let i = 0; i < passes.length; i++) {
    const o = (passes[i] as RenderPass).order;
    if (o > PASS_ORDER.post && o < PASS_ORDER.debug) return true;
  }
  return false;
}

/** Runs `Renderer`'s post-tonemap hooks once on the final pre-debug output target. */
export function flushPostToneMapHooks(
  hooks: readonly PostToneMapHook[],
  ctx: HifiFrameContext,
  encoder: GPUCommandEncoder,
  view: GPUTextureView,
  texture: GPUTexture,
): void {
  if (ctx.postToneMapHooksRan) return;
  for (let i = 0; i < hooks.length; i++) (hooks[i] as PostToneMapHook)(encoder, view, texture);
  ctx.postToneMapHooksRan = true;
}

/** Populates `ctx` for an explicit `PASS_ORDER.post` pass, deferring hooks when `850..<900` overlays exist. */
export function beginPostPassContext(
  ctx: HifiFrameContext,
  texture: GPUTexture,
  hasPostOverlay: boolean,
  hooks: readonly PostToneMapHook[],
): void {
  populatePostOverlayContext(ctx, texture.createView(), texture);
  ctx.postToneMapHooks = hasPostOverlay ? undefined : hooks;
  ctx.postToneMapHooksRan = false;
}

/** Finalizes an explicit `PASS_ORDER.post` pass and flushes hooks if no `850..<900` overlays wait. */
export function endPostPassContext(
  ctx: HifiFrameContext,
  hasPostOverlay: boolean,
  hooks: readonly PostToneMapHook[],
  encoder: GPUCommandEncoder,
): void {
  if (!hasPostOverlay && ctx.outputView && ctx.outputTexture) {
    flushPostToneMapHooks(hooks, ctx, encoder, ctx.outputView, ctx.outputTexture);
  }
  ctx.postToneMapHooks = undefined;
}

/** Encodes M1 fallback `ToneMap`, populates overlay targets on `ctx`, and optionally flushes hooks. */
export function encodeFallbackToneMap(
  toneMap: ToneMap,
  encoder: GPUCommandEncoder,
  ctx: HifiFrameContext,
  texture: GPUTexture,
  canEncode: boolean,
  hooks: readonly PostToneMapHook[],
  runHooks: boolean,
): void {
  const view = texture.createView();
  const toneSrc =
    ctx.resolvedHistory && ctx.targets?.historyWrite ? ctx.targets.historyWrite : ctx.colorView;
  // The fallback pipeline is built for the standard format. If the post pass was dropped mid-frame
  // on an extended canvas, skip this frame; the next frame boundary restores standard format.
  if (canEncode) toneMap.encode(encoder, toneSrc, view);
  populatePostOverlayContext(ctx, view, texture);
  if (runHooks) flushPostToneMapHooks(hooks, ctx, encoder, view, texture);
}

/** Flushes deferred post-tonemap hooks and clears transient overlay targets after the pass loop. */
export function finishPostOverlayFrame(
  hooks: readonly PostToneMapHook[],
  ctx: HifiFrameContext,
  encoder: GPUCommandEncoder,
  postEncoded: boolean,
): void {
  if (postEncoded && ctx.outputView && ctx.outputTexture) {
    flushPostToneMapHooks(hooks, ctx, encoder, ctx.outputView, ctx.outputTexture);
  }
  clearPostOverlayContext(ctx);
}
