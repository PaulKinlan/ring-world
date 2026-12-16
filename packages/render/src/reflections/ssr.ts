// Hierarchical-depth screen-space reflection engine, reversed-Z max Hi-Z pyramid, temporal
// 3x3-clamped reprojection resolve, and pure CPU geometry helpers (docs/tasks/render-reflections.md).
import type { Quality } from '@arcward/core';
import type { HdrRgbStorageFormat } from '../device/capabilities.ts';
import { encodeSsrClassify, encodeSsrPasses, encodeSsrWetComposite } from './ssr-encode.ts';
import {
  computeHiZMips,
  DEFAULT_EDGE_MARGIN,
  DEFAULT_MAX_ROUGHNESS,
  DEFAULT_MAX_TRACE_DIST_M,
  DEFAULT_TEMPORAL_ALPHA,
  type FlatMirrorTraceResult,
  HIZ_MAX_MIPS,
  type HiZMipSize,
  intersectWaterCylinderCamRel,
  intersectWaterPlaneCamRel,
  type ProjectedPoint,
  projectCamRel,
  REFLECTION_FORMAT,
  reflectDirection,
  roughnessFade,
  type SsrPrepareOptions,
  type SsrTierConfig,
  screenEdgeFade,
  ssrConfigForQuality,
  traceFlatMirrorScreenPoint,
} from './ssr-math.ts';
import { clearSsrWetFlag, prepareSsrFrame, readbackSsrWetFlag } from './ssr-prepare.ts';
import {
  createSsrEngineState,
  destroySsrState,
  drainRetiredSsrTargets,
  type SsrEngineState,
} from './ssr-targets.ts';
import {
  buildSsrClassifyWgsl,
  buildSsrResolveWgsl,
  buildSsrWgsl,
  HIZ_WGSL,
  OPAQUE_COMPOSITE_WGSL,
  SSR_CLASSIFY_SUBGROUP_WGSL,
  SSR_CLASSIFY_WGSL,
  SSR_RESOLVE_F16_WGSL,
  SSR_RESOLVE_WGSL,
  SSR_WGSL,
} from './ssr-wgsl.ts';

export {
  buildSsrClassifyWgsl,
  buildSsrResolveWgsl,
  buildSsrWgsl,
  computeHiZMips,
  DEFAULT_EDGE_MARGIN,
  DEFAULT_MAX_ROUGHNESS,
  DEFAULT_MAX_TRACE_DIST_M,
  DEFAULT_TEMPORAL_ALPHA,
  type FlatMirrorTraceResult,
  HIZ_MAX_MIPS,
  HIZ_WGSL,
  type HiZMipSize,
  intersectWaterCylinderCamRel,
  intersectWaterPlaneCamRel,
  OPAQUE_COMPOSITE_WGSL,
  type ProjectedPoint,
  projectCamRel,
  reflectDirection,
  roughnessFade,
  SSR_CLASSIFY_SUBGROUP_WGSL,
  SSR_CLASSIFY_WGSL,
  SSR_RESOLVE_F16_WGSL,
  SSR_RESOLVE_WGSL,
  SSR_WGSL,
  type SsrPrepareOptions,
  type SsrTierConfig,
  screenEdgeFade,
  ssrConfigForQuality,
  traceFlatMirrorScreenPoint,
};

/** Owns the Hi-Z pyramid, raw & temporally ping-ponged reflection targets, and compute pipelines. */
export class SsrEngine {
  readonly #s: SsrEngineState;

  constructor(device: GPUDevice) {
    this.#s = createSsrEngineState(device);
  }

  get reflectionTexture(): GPUTexture | null {
    if (!this.#s.runResolve) return this.#s.rawTex;
    return this.#s.histTex?.[this.#s.histIndex] ?? null;
  }

  get reflectionView(): GPUTextureView | null {
    if (!this.#s.runResolve) return this.#s.rawView;
    return this.#s.histViews?.[this.#s.histIndex] ?? null;
  }

  get reflectionWidth(): number {
    return this.#s.reflW;
  }

  get reflectionHeight(): number {
    return this.#s.reflH;
  }

  get wetOpaqueView(): GPUTextureView | null {
    return this.#s.wetView;
  }

  /** Storage/sampled format of `reflections.wetOpaque` (`rg11b10ufloat` on tier-1 GPUs). */
  get wetOpaqueFormat(): HdrRgbStorageFormat {
    return this.#s.pipes.wetFormat;
  }

  get retiredTextureCount(): number {
    return this.#s.retiredTextures.length;
  }

  get wetDrySkipped(): boolean {
    return this.#s.wetDryStreak >= 2;
  }

  resetHistory(): void {
    this.#s.historyValid = false;
    this.#s.waterDirty = true;
    this.#s.wetDryStreak = 0;
    this.#s.wetGen++;
  }

  /**
   * True on steady-state dry hero frames (`hasWaterSurface === false`, water already cleared,
   * wet surface inactive on non-polling frames) where classify + compute + wetComposite can all
   * be skipped cleanly with zero visual change.
   */
  canSkipDryFrame(
    hasWaterSurface: boolean,
    sceneWidth: number,
    sceneHeight: number,
    quality: Quality,
    enableWetOpaque: boolean,
    normalRoughnessView: GPUTextureView | null,
    resetHistory: boolean,
    frameIndex: number,
  ): boolean {
    if (this.#s.destroyed || hasWaterSurface || this.#s.waterDirty || resetHistory) return false;
    const tier = ssrConfigForQuality(quality);
    const runWet = tier.ssrOpaque && enableWetOpaque && normalRoughnessView !== null;
    if (!runWet) return true;
    const sceneW = Number.isFinite(sceneWidth) && sceneWidth >= 1 ? Math.floor(sceneWidth) : 1;
    const sceneH = Number.isFinite(sceneHeight) && sceneHeight >= 1 ? Math.floor(sceneHeight) : 1;
    if (
      this.#s.sceneW !== sceneW ||
      this.#s.sceneH !== sceneH ||
      !this.#s.rawTex ||
      !this.#s.prevWetEnabled ||
      normalRoughnessView !== this.#s.boundNrView ||
      this.#s.wetDryStreak < 2
    ) {
      return false;
    }
    const safeFrameIdx = Number.isFinite(frameIndex) ? Math.floor(frameIndex) : 0;
    return (safeFrameIdx & 7) !== 0;
  }

  /** True when the active SSR compute shader compiled with hardware `shader-f16`. */
  get usingF16(): boolean {
    return this.#s.usingF16;
  }

  /** Telemetry mirror of `usingF16` (`false` after `destroy()` or on `f16 -> f32` fallback). */
  get lastUsedF16(): boolean {
    return this.#s.usingF16;
  }

  /** True when `csClassifyTiles` uses the zero-barrier SIMD32+ subgroup reduction pipeline (#4798). */
  get usingSubgroupClassify(): boolean {
    return this.#s.usingSubgroupClassify;
  }

  /** True when `csWetOpaqueSsr` uses SIMD32 subgroup-coalesced `wetFlag` atomics (`enable subgroups;`). */
  get usingSubgroupSsr(): boolean {
    return this.#s.usingSubgroupSsr;
  }

  /** Total uniform bytes uploaded by the most recent `prepare()` call (`0` when bit-identical). */
  get lastUploadedBytes(): number {
    return this.#s.lastUploadedBytes;
  }

  /** Destroys resize-retired targets from prior submitted encoders without running SSR. */
  drainRetired(): void {
    if (this.#s.destroyed) return;
    drainRetiredSsrTargets(this.#s);
  }

  prepare(opts: SsrPrepareOptions): void {
    prepareSsrFrame(this.#s, opts);
  }

  /** Resets indirect counters and `wetFlag` before Pass 1 classify runs. */
  clearWetFlag(encoder: GPUCommandEncoder): void {
    clearSsrWetFlag(this.#s, encoder);
  }

  /** Starts a non-blocking GPU->CPU readback of `wetFlag` after `encodeIntoPass`. */
  readbackWetFlag(encoder: GPUCommandEncoder): void {
    readbackSsrWetFlag(this.#s, encoder);
  }

  /** Classifies active 16x16 water & wet-opaque tiles into indirect dispatch lists (Pass 1). */
  encodeClassifyIntoPass(pass: GPUComputePassEncoder): void {
    encodeSsrClassify(this.#s, pass);
  }

  /** Encodes indirect Hi-Z, active-tile water SSR, resolve and hero wet-opaque SSR (Pass 2). */
  encodeIntoPass(pass: GPUComputePassEncoder): void {
    encodeSsrPasses(this.#s, pass);
  }

  /** Additively blends hero-tier wet opaque reflections onto `colorView` (no STORAGE_BINDING needed). */
  encodeWetComposite(
    encoder: GPUCommandEncoder,
    colorView: GPUTextureView,
    format: GPUTextureFormat = REFLECTION_FORMAT,
  ): void {
    encodeSsrWetComposite(this.#s, encoder, colorView, format);
  }

  destroy(): void {
    destroySsrState(this.#s);
  }
}
