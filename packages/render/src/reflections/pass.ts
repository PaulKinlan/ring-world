// Screen-space reflections + octahedral sky-and-arch probe pass at PASS_ORDER.reflections = 275
// (after sceneCopy at 270 and before water at 280; docs/tasks/render-reflections.md).
// All compute stages (dirty-checked probe bake + roughness pre-filter, reversed-Z Hi-Z init/down,
// water SSR, 3x3-clamped temporal resolve, and optional hero wet-opaque SSR) share a single
// `GPUComputePassEncoder` to stay lean on tile-based GPUs (Apple Metal 3).
import {
  absS,
  type FrameTargets,
  PASS_ORDER,
  type Quality,
  RENDER_TARGETS,
  type RenderPass,
  type RenderPassFactory,
  type RingSpec,
} from '@arcward/core';
import { createLightSample, lightAtInto } from '@arcward/light';
import { computeAtmosWarmth } from '../atmosphere/lut.ts';
import type { HifiAtmosphereResources } from '../atmosphere-hifi/index.ts';
import type { FrameHookPass, HifiFrameContext } from '../frame/hifi-hooks.ts';
import { DEFAULT_ARCH_BRIGHTNESS, type ProbeLightState, ReflectionProbe } from './probe.ts';
import reflectionSampleWgsl from './reflection-sample.wgsl?raw';
import {
  DEFAULT_MAX_TRACE_DIST_M,
  DEFAULT_TEMPORAL_ALPHA,
  SsrEngine,
  type SsrPrepareOptions,
  ssrConfigForQuality,
} from './ssr.ts';

interface AtmospherePassLike extends RenderPass {
  readonly resources?: HifiAtmosphereResources | null;
  readonly stats?: { readonly skyViewRebuilds?: number };
}

interface PrepassPassLike extends RenderPass {
  readonly stats?: { readonly waterDrawers?: number };
}

const REFLECTION_FORMAT = RENDER_TARGETS.reflection.format;

/** Extended `FrameTargets` accepted by `ReflectionsPass.encode(ctx)`. */
export interface ReflectionFrameTargets extends FrameTargets {
  readonly textures?: Readonly<{ reflection?: GPUTexture }>;
  /** Optional `COPY_DST` destination handle if supplied directly. */
  reflectionTexture?: GPUTexture;
}

/** Extended `HifiFrameContext` accepted by `ReflectionsPass.encode(ctx)`. */
export interface ReflectionFrameContext extends Omit<HifiFrameContext, 'targets'> {
  targets?: ReflectionFrameTargets;
  /** Camera-relative water level in metres (`waterLevelM - camH`), computed in float64 (#349). */
  waterHeightCamRelM?: number;
  sunDir?: readonly [number, number, number];
  skyLight?: number;
  warmth?: number;
  sunVisible?: number;
  archBrightness?: number;
  /** Optional explicit Hillaire `SkyViewLUT` resources from `render-atmosphere-hifi` (#154). */
  atmosphere?: HifiAtmosphereResources | null;
  atmosphereSkyViewRevision?: number;
  resetHistory?: boolean;
}

/** Feature flag gating this pass until M1.5 enables it in the default pipeline. */
export const flag = 'render-reflections';

/** WGSL include providing `reflectionAt(uv, reflectDir, roughness)` for the water pass at 280. */
export const REFLECTION_AT_WGSL = reflectionSampleWgsl;

export interface ReflectionsTuning {
  waterRoughness: number;
  maxTraceDistM: number;
  probeOnly: boolean;
  temporalAlpha: number;
  enableWetOpaque: boolean;
}

export interface StandaloneReflectionsOptions {
  readonly encoder: GPUCommandEncoder;
  readonly frameUniforms: GPUBuffer;
  readonly sceneCopyView: GPUTextureView;
  readonly depthView: GPUTextureView;
  readonly waterSurfaceView: GPUTextureView;
  readonly waterDepthView?: GPUTextureView | null;
  readonly normalRoughnessView?: GPUTextureView | null;
  readonly motionView?: GPUTextureView | null;
  readonly colorViewForWetAdd?: GPUTextureView | null;
  readonly colorFormat?: GPUTextureFormat;
  readonly copyToReflectionTexture?: GPUTexture | null;
  readonly sceneWidth: number;
  readonly sceneHeight: number;
  readonly waterWidth?: number;
  readonly waterHeight?: number;
  readonly quality: Quality;
  readonly camUM: number;
  readonly camHM: number;
  readonly waterHeightCamRelM: number;
  readonly sunDir: readonly [number, number, number];
  readonly skyLight: number;
  readonly warmth: number;
  readonly sunVisible?: number;
  readonly archBrightness?: number;
  /** False when the prepass confirmed zero water tiles this frame (enables dry-frame fast path). */
  readonly hasWaterSurface?: boolean;
  readonly skyView?: GPUTextureView | null;
  readonly skyViewSampler?: GPUSampler | null;
  readonly skyViewRevision?: number;
  readonly frameIndex: number;
  readonly resetHistory?: boolean;
}

const DEFAULT_SUN: readonly [number, number, number] = [0.7, 0.2, 0.685565];

export interface ReflectionsPassOptions {
  /** Freezes per-frame temporal IGN jitter (`prefers-reduced-motion`). */
  readonly reducedMotion?: boolean;
}

export class ReflectionsPass implements FrameHookPass {
  readonly name = 'reflections';
  readonly order = PASS_ORDER.reflections;

  #probe: ReflectionProbe | null = null;
  #ssr: SsrEngine | null = null;
  #ring: RingSpec | null = null;
  #explicitAtmo: HifiAtmosphereResources | null = null;
  #explicitAtmoRevision = 0;
  #frameCounter = 0;
  #reducedMotion = false;

  constructor(opts: ReflectionsPassOptions = {}) {
    this.#reducedMotion = Boolean(opts.reducedMotion);
  }
  readonly #classifyPassDesc: GPUComputePassDescriptor = { label: 'reflections.classify' };
  readonly #computePassDesc: GPUComputePassDescriptor = { label: 'reflections.compute' };
  readonly #tuning: ReflectionsTuning = {
    waterRoughness: 0.02,
    maxTraceDistM: DEFAULT_MAX_TRACE_DIST_M,
    probeOnly: false,
    temporalAlpha: DEFAULT_TEMPORAL_ALPHA,
    enableWetOpaque: true,
  };
  readonly #localLight = createLightSample();
  readonly #sunDirScratch: [number, number, number] = [
    DEFAULT_SUN[0],
    DEFAULT_SUN[1],
    DEFAULT_SUN[2],
  ];
  readonly #probeLight: {
    ring: RingSpec;
    sunDir: readonly [number, number, number];
    sunColor: readonly [number, number, number];
    skyLight: number;
    warmth: number;
    archBrightness: number;
    sunVisible: number;
  } = {
    ring: undefined as unknown as RingSpec,
    sunDir: DEFAULT_SUN,
    sunColor: [1, 1, 1],
    skyLight: 1,
    warmth: 0.25,
    archBrightness: DEFAULT_ARCH_BRIGHTNESS,
    sunVisible: 1,
  };
  readonly #ssrOpts: {
    frameUniforms: GPUBuffer;
    sceneCopyView: GPUTextureView;
    depthView: GPUTextureView;
    waterSurfaceView: GPUTextureView;
    waterDepthView: GPUTextureView | null;
    normalRoughnessView: GPUTextureView | null;
    motionView: GPUTextureView | null;
    probeView: GPUTextureView;
    probeSampler: GPUSampler;
    sceneWidth: number;
    sceneHeight: number;
    waterWidth: number;
    waterHeight: number;
    quality: Quality;
    waterHeightCamRelM: number;
    ringRadiusM: number;
    waterRoughness: number;
    maxTraceDistM: number;
    probeOnly: boolean;
    temporalAlpha: number;
    resetHistory: boolean;
    frameIndex: number;
    enableWetOpaque: boolean;
    hasWaterSurface: boolean;
  } = {
    frameUniforms: undefined as unknown as GPUBuffer,
    sceneCopyView: undefined as unknown as GPUTextureView,
    depthView: undefined as unknown as GPUTextureView,
    waterSurfaceView: undefined as unknown as GPUTextureView,
    waterDepthView: null,
    normalRoughnessView: null,
    motionView: null,
    probeView: undefined as unknown as GPUTextureView,
    probeSampler: undefined as unknown as GPUSampler,
    sceneWidth: 1,
    sceneHeight: 1,
    waterWidth: 1,
    waterHeight: 1,
    quality: 'high',
    waterHeightCamRelM: -2,
    ringRadiusM: 1e8,
    waterRoughness: 0.02,
    maxTraceDistM: DEFAULT_MAX_TRACE_DIST_M,
    probeOnly: false,
    temporalAlpha: DEFAULT_TEMPORAL_ALPHA,
    resetHistory: false,
    frameIndex: 0,
    enableWetOpaque: true,
    hasWaterSurface: true,
  };
  readonly #copySrc: GPUTexelCopyTextureInfo = { texture: undefined as unknown as GPUTexture };
  readonly #copyDst: GPUTexelCopyTextureInfo = { texture: undefined as unknown as GPUTexture };
  readonly #copySize: GPUExtent3DDict = { width: 1, height: 1 };
  readonly #standaloneOpts: {
    encoder: GPUCommandEncoder;
    frameUniforms: GPUBuffer;
    sceneCopyView: GPUTextureView;
    depthView: GPUTextureView;
    waterSurfaceView: GPUTextureView;
    waterDepthView: GPUTextureView | null;
    normalRoughnessView: GPUTextureView | null;
    motionView: GPUTextureView | null;
    colorViewForWetAdd: GPUTextureView | null;
    colorFormat: GPUTextureFormat;
    copyToReflectionTexture: GPUTexture | null;
    sceneWidth: number;
    sceneHeight: number;
    waterWidth: number;
    waterHeight: number;
    quality: Quality;
    camUM: number;
    camHM: number;
    waterHeightCamRelM: number;
    sunDir: readonly [number, number, number];
    skyLight: number;
    warmth: number;
    sunVisible: number;
    archBrightness: number;
    hasWaterSurface: boolean;
    skyView: GPUTextureView | null;
    skyViewSampler: GPUSampler | null;
    skyViewRevision: number;
    frameIndex: number;
    resetHistory: boolean;
  } = {
    encoder: undefined as unknown as GPUCommandEncoder,
    frameUniforms: undefined as unknown as GPUBuffer,
    sceneCopyView: undefined as unknown as GPUTextureView,
    depthView: undefined as unknown as GPUTextureView,
    waterSurfaceView: undefined as unknown as GPUTextureView,
    waterDepthView: null,
    normalRoughnessView: null,
    motionView: null,
    colorViewForWetAdd: null,
    colorFormat: REFLECTION_FORMAT,
    copyToReflectionTexture: null,
    sceneWidth: 1,
    sceneHeight: 1,
    waterWidth: 1,
    waterHeight: 1,
    quality: 'high',
    camUM: 0,
    camHM: 2,
    waterHeightCamRelM: -2,
    sunDir: DEFAULT_SUN,
    skyLight: 1,
    warmth: 0.25,
    sunVisible: 1,
    archBrightness: DEFAULT_ARCH_BRIGHTNESS,
    hasWaterSurface: true,
    skyView: null,
    skyViewSampler: null,
    skyViewRevision: 0,
    frameIndex: 0,
    resetHistory: false,
  };

  get probeView(): GPUTextureView | null {
    return this.#probe?.view ?? null;
  }

  get probeSampler(): GPUSampler | null {
    return this.#probe?.sampler ?? null;
  }

  get probeRebuildCount(): number {
    return this.#probe?.rebuildCount ?? 0;
  }

  get reflectionTexture(): GPUTexture | null {
    return this.#ssr?.reflectionTexture ?? null;
  }

  get reflectionView(): GPUTextureView | null {
    return this.#ssr?.reflectionView ?? null;
  }

  get wetOpaqueView(): GPUTextureView | null {
    return this.#ssr?.wetOpaqueView ?? null;
  }

  /** True when the active SSR compute shader compiled with hardware `shader-f16`. */
  get usingF16(): boolean {
    return this.#ssr?.usingF16 ?? false;
  }

  /** Telemetry mirror of `usingF16` (`false` before `init`, after `destroy`, or on `f16 -> f32` fallback). */
  get lastUsedF16(): boolean {
    return this.#ssr?.lastUsedF16 ?? false;
  }

  /** Total SSR uniform bytes uploaded on the most recent frame (`0` when unchanged or skipped). */
  get lastUploadedBytes(): number {
    return this.#ssr?.lastUploadedBytes ?? 0;
  }

  /** True when temporal IGN jitter is frozen (`prefers-reduced-motion`). */
  get reducedMotion(): boolean {
    return this.#reducedMotion;
  }

  /** Toggles `prefers-reduced-motion` temporal IGN jitter freeze (resets history on toggle). */
  setReducedMotion(enabled: boolean): void {
    const next = Boolean(enabled);
    if (this.#reducedMotion !== next) {
      this.#reducedMotion = next;
      this.#ssr?.resetHistory();
    }
  }

  async init(device: GPUDevice, ring: RingSpec): Promise<void> {
    this.destroy();
    const probe = new ReflectionProbe(device);
    let ssr: SsrEngine;
    try {
      ssr = new SsrEngine(device);
    } catch (err) {
      probe.destroy();
      throw err;
    }
    this.#probe = probe;
    this.#ssr = ssr;
    this.setRing(ring);
  }

  setRing(ring: RingSpec): void {
    this.#ring = ring;
    this.#probe?.markDirty();
    this.#ssr?.resetHistory();
  }

  setTuning(patch: Partial<ReflectionsTuning>): void {
    Object.assign(this.#tuning, patch);
  }

  /** Supplies Hillaire `SkyViewLUT` resources from `AtmosphereHifiPass` (#154), or `null` for analytic sky fallback. */
  setAtmosphereResources(resources: HifiAtmosphereResources | null, revision = 0): void {
    this.#explicitAtmo = resources;
    this.#explicitAtmoRevision = revision;
  }

  markProbeDirty(): void {
    this.#probe?.markDirty();
  }

  resetHistory(): void {
    this.#ssr?.resetHistory();
  }

  encode(ctx: ReflectionFrameContext): void {
    if (
      !this.#probe ||
      !this.#ssr ||
      !this.#ring ||
      !ctx?.encoder ||
      typeof ctx.encoder.beginComputePass !== 'function' ||
      !ctx.frameUniforms ||
      !ctx.depthView ||
      !ctx.origin
    ) {
      return;
    }
    const targets = ctx.targets;
    const sceneCopy = targets?.views.sceneCopy;
    const useHalfWater =
      ctx.waterPrepassHalfRes === true &&
      ctx.waterSurfaceView !== undefined &&
      ctx.waterSurfaceWidth !== undefined &&
      ctx.waterSurfaceHeight !== undefined;
    const waterSurface = useHalfWater ? ctx.waterSurfaceView : targets?.views.waterSurface;
    if (
      !sceneCopy ||
      !waterSurface ||
      !targets ||
      !Number.isFinite(targets.internalWidth) ||
      targets.internalWidth < 1 ||
      !Number.isFinite(targets.internalHeight) ||
      targets.internalHeight < 1
    ) {
      return;
    }
    const o = this.#standaloneOpts;
    o.encoder = ctx.encoder;
    o.frameUniforms = ctx.frameUniforms;
    o.sceneCopyView = sceneCopy;
    o.depthView = ctx.depthView;
    o.waterSurfaceView = waterSurface;
    o.waterDepthView = useHalfWater
      ? (ctx.waterDepthView ?? null)
      : (targets.views.waterDepth ?? null);
    o.waterWidth = useHalfWater ? (ctx.waterSurfaceWidth as number) : targets.internalWidth;
    o.waterHeight = useHalfWater ? (ctx.waterSurfaceHeight as number) : targets.internalHeight;
    o.normalRoughnessView = targets.views.normalRoughness ?? null;
    o.motionView = targets.views.motion ?? null;
    o.colorViewForWetAdd = ctx.colorView;
    o.colorFormat = REFLECTION_FORMAT;
    let hasWaterSurface = true;
    let atmoRes = ctx.atmosphere ?? this.#explicitAtmo;
    let atmoRev =
      ctx.atmosphere !== undefined
        ? (ctx.atmosphereSkyViewRevision ?? 0)
        : this.#explicitAtmoRevision;
    if (ctx.passes) {
      const checkPrepass = ctx.prepassRan === true;
      for (let i = 0; i < ctx.passes.length; i++) {
        const p = ctx.passes[i];
        if (!p) continue;
        if (!atmoRes) {
          const ap = p as AtmospherePassLike;
          if (ap.resources?.skyView && ap.resources.lutSampler) {
            atmoRes = ap.resources;
            atmoRev = ap.stats?.skyViewRebuilds ?? 0;
          }
        }
        if (checkPrepass && p.order === PASS_ORDER.prepass) {
          const pp = p as PrepassPassLike;
          if (typeof pp.stats?.waterDrawers === 'number') {
            hasWaterSurface = pp.stats.waterDrawers > 0;
          }
        }
      }
    }

    o.copyToReflectionTexture = hasWaterSurface
      ? (targets.textures?.reflection ?? targets.reflectionTexture ?? null)
      : null;
    o.hasWaterSurface = hasWaterSurface;
    o.sceneWidth = targets.internalWidth;
    o.sceneHeight = targets.internalHeight;
    o.quality = ctx.quality;
    const camUM = Number.isFinite(ctx.origin.u) ? ctx.origin.u : 0;
    const camHM = Number.isFinite(ctx.origin.h) ? ctx.origin.h : 0;
    o.camUM = camUM;
    o.camHM = camHM;
    o.waterHeightCamRelM =
      ctx.waterHeightCamRelM !== undefined && Number.isFinite(ctx.waterHeightCamRelM)
        ? ctx.waterHeightCamRelM
        : -camHM;

    // Derive live star direction, sky brightness, twilight warmth, and occultation from
    // @arcward/light whenever explicit test/workbench overrides are not supplied (#1258).
    const ring = this.#ring;
    const needLiveLight =
      ring !== null &&
      (ctx.sunDir === undefined ||
        ctx.skyLight === undefined ||
        ctx.warmth === undefined ||
        ctx.sunVisible === undefined);
    let liveSunDir: readonly [number, number, number] = DEFAULT_SUN;
    let liveSkyLight = 1.0;
    let liveWarmth = 0.25;
    let liveSunVisible = 1.0;
    if (needLiveLight) {
      const halfW = Number.isFinite(ring.widthM) && ring.widthM > 0 ? 0.5 * ring.widthM : 0;
      const camUClamped = halfW > 0 ? Math.min(halfW, Math.max(-halfW, camUM)) : 0;
      const posRef = ctx.view ?? ctx.origin;
      const rawAbsS = posRef ? absS(posRef) : Number.NaN;
      const safeAbsS = Number.isFinite(rawAbsS) ? rawAbsS : 0;
      const rawTimeS = ctx.timeS ?? ctx.view?.timeS;
      const safeTimeS = rawTimeS !== undefined && Number.isFinite(rawTimeS) ? rawTimeS : 0;
      lightAtInto(ring, safeAbsS, camUClamped, safeTimeS, this.#localLight);
      const sd = this.#localLight.sunDirLocal;
      const sx = Number.isFinite(sd[0]) ? sd[0] : 0;
      const sy = Number.isFinite(sd[1]) ? sd[1] : 0;
      const sz = Number.isFinite(sd[2]) ? sd[2] : 1;
      const sLen = Math.hypot(sx, sy, sz);
      if (Number.isFinite(sLen) && sLen > 1e-5) {
        this.#sunDirScratch[0] = sx / sLen;
        this.#sunDirScratch[1] = sy / sLen;
        this.#sunDirScratch[2] = sz / sLen;
        liveSunDir = this.#sunDirScratch;
      }
      liveSkyLight =
        Number.isFinite(this.#localLight.skyLight) && this.#localLight.skyLight >= 0
          ? this.#localLight.skyLight
          : 0;
      liveSunVisible = Number.isFinite(this.#localLight.sunVisible)
        ? Math.min(1, Math.max(0, this.#localLight.sunVisible))
        : 0;
      const rawWarmth = computeAtmosWarmth(ring.light.kind, liveSunVisible, liveSunDir[2]);
      liveWarmth = Number.isFinite(rawWarmth) ? Math.min(1, Math.max(0, rawWarmth)) : 0;
    }

    o.sunDir = ctx.sunDir ?? liveSunDir;
    o.skyLight =
      ctx.skyLight !== undefined && Number.isFinite(ctx.skyLight) ? ctx.skyLight : liveSkyLight;
    o.warmth = ctx.warmth !== undefined && Number.isFinite(ctx.warmth) ? ctx.warmth : liveWarmth;
    o.sunVisible =
      ctx.sunVisible !== undefined && Number.isFinite(ctx.sunVisible)
        ? ctx.sunVisible
        : liveSunVisible;
    o.archBrightness =
      ctx.archBrightness !== undefined && Number.isFinite(ctx.archBrightness)
        ? ctx.archBrightness
        : DEFAULT_ARCH_BRIGHTNESS;
    o.skyView = atmoRes?.skyView ?? null;
    o.skyViewSampler = atmoRes?.lutSampler ?? null;
    o.skyViewRevision = atmoRev;
    o.frameIndex = this.#reducedMotion ? 0 : this.#frameCounter;
    o.resetHistory = ctx.resetHistory ?? false;
    try {
      this.encodeReflections(o);
    } finally {
      this.#clearStandaloneOptRefs();
    }
  }

  /** Zero-allocation reflection pipeline entry point shared with the workbench and tests. */
  encodeReflections(opts: StandaloneReflectionsOptions): void {
    const probe = this.#probe;
    const ssr = this.#ssr;
    const ring = this.#ring;
    if (
      !probe ||
      !ssr ||
      !ring ||
      !opts?.encoder ||
      typeof opts.encoder.beginComputePass !== 'function'
    ) {
      return;
    }

    const wantWetOpaque =
      this.#tuning.enableWetOpaque &&
      opts.colorViewForWetAdd != null &&
      opts.normalRoughnessView != null &&
      ssrConfigForQuality(opts.quality).ssrOpaque;
    const noWaterDryExit = opts.hasWaterSurface === false && !wantWetOpaque;
    const skipWetDry =
      opts.hasWaterSurface === false &&
      !noWaterDryExit &&
      ssr.canSkipDryFrame(
        false,
        opts.sceneWidth,
        opts.sceneHeight,
        opts.quality,
        this.#tuning.enableWetOpaque && opts.colorViewForWetAdd != null,
        opts.normalRoughnessView ?? null,
        opts.resetHistory ?? false,
        opts.frameIndex,
      );
    if (
      !(noWaterDryExit || skipWetDry) &&
      (!opts.frameUniforms ||
        !opts.sceneCopyView ||
        !opts.depthView ||
        !opts.waterSurfaceView ||
        !Number.isFinite(opts.sceneWidth) ||
        opts.sceneWidth < 1 ||
        !Number.isFinite(opts.sceneHeight) ||
        opts.sceneHeight < 1)
    ) {
      return;
    }

    const pl = this.#probeLight;
    pl.ring = ring;
    pl.sunDir = opts.sunDir;
    pl.sunColor = ring.star.colorRGB;
    pl.skyLight = opts.skyLight;
    pl.warmth = opts.warmth;
    pl.sunVisible = opts.sunVisible ?? 1;
    pl.archBrightness = opts.archBrightness ?? DEFAULT_ARCH_BRIGHTNESS;
    probe.prepare(
      pl as ProbeLightState,
      opts.camUM,
      opts.camHM,
      opts.skyView ?? null,
      opts.skyViewSampler ?? null,
      opts.skyViewRevision ?? 0,
    );

    if (noWaterDryExit) {
      ssr.drainRetired();
      ssr.resetHistory();
      if (probe.pendingDispatch) {
        const pass = opts.encoder.beginComputePass(this.#classifyPassDesc);
        try {
          probe.encodeIntoPass(pass);
        } finally {
          pass.end();
        }
      }
      this.#frameCounter++;
      return;
    }
    if (skipWetDry) {
      ssr.drainRetired();
      if (probe.pendingDispatch) {
        const pass = opts.encoder.beginComputePass(this.#classifyPassDesc);
        try {
          probe.encodeIntoPass(pass);
        } finally {
          pass.end();
        }
      }
      this.#frameCounter++;
      return;
    }

    const so = this.#ssrOpts;
    so.frameUniforms = opts.frameUniforms;
    so.sceneCopyView = opts.sceneCopyView;
    so.depthView = opts.depthView;
    so.waterSurfaceView = opts.waterSurfaceView;
    so.waterDepthView = opts.waterDepthView ?? null;
    so.normalRoughnessView = opts.normalRoughnessView ?? null;
    so.motionView = opts.motionView ?? null;
    so.probeView = probe.view;
    so.probeSampler = probe.sampler;
    so.sceneWidth = opts.sceneWidth;
    so.sceneHeight = opts.sceneHeight;
    so.waterWidth = opts.waterWidth ?? opts.sceneWidth;
    so.waterHeight = opts.waterHeight ?? opts.sceneHeight;
    so.quality = opts.quality;
    so.waterHeightCamRelM = opts.waterHeightCamRelM;
    so.ringRadiusM = ring.radiusM;
    so.waterRoughness = this.#tuning.waterRoughness;
    so.maxTraceDistM = this.#tuning.maxTraceDistM;
    so.probeOnly = this.#tuning.probeOnly;
    so.temporalAlpha = this.#tuning.temporalAlpha;
    so.resetHistory = opts.resetHistory ?? false;
    so.frameIndex = opts.frameIndex;
    so.enableWetOpaque = this.#tuning.enableWetOpaque && opts.colorViewForWetAdd != null;
    so.hasWaterSurface = opts.hasWaterSurface !== false;
    try {
      ssr.prepare(so as SsrPrepareOptions);
    } finally {
      this.#clearSsrOptRefs();
    }
    ssr.clearWetFlag(opts.encoder);

    const classifyPass = opts.encoder.beginComputePass(this.#classifyPassDesc);
    try {
      probe.encodeIntoPass(classifyPass);
      ssr.encodeClassifyIntoPass(classifyPass);
    } finally {
      classifyPass.end();
    }

    const pass = opts.encoder.beginComputePass(this.#computePassDesc);
    try {
      ssr.encodeIntoPass(pass);
    } finally {
      pass.end();
    }

    const srcTex = ssr.reflectionTexture;
    const dstTex = opts.copyToReflectionTexture;
    if (srcTex && dstTex) {
      const copyW = Math.min(srcTex.width, dstTex.width);
      const copyH = Math.min(srcTex.height, dstTex.height);
      if (Number.isFinite(copyW) && Number.isFinite(copyH) && copyW >= 1 && copyH >= 1) {
        this.#copySrc.texture = srcTex;
        this.#copyDst.texture = dstTex;
        this.#copySize.width = Math.floor(copyW);
        this.#copySize.height = Math.floor(copyH);
        try {
          opts.encoder.copyTextureToTexture(this.#copySrc, this.#copyDst, this.#copySize);
        } finally {
          this.#copySrc.texture = undefined as unknown as GPUTexture;
          this.#copyDst.texture = undefined as unknown as GPUTexture;
        }
      }
    }

    ssr.readbackWetFlag(opts.encoder);
    if (opts.colorViewForWetAdd) {
      ssr.encodeWetComposite(opts.encoder, opts.colorViewForWetAdd, opts.colorFormat);
    }
    this.#frameCounter++;
  }

  #clearSsrOptRefs(): void {
    const so = this.#ssrOpts;
    so.frameUniforms = undefined as unknown as GPUBuffer;
    so.sceneCopyView = undefined as unknown as GPUTextureView;
    so.depthView = undefined as unknown as GPUTextureView;
    so.waterSurfaceView = undefined as unknown as GPUTextureView;
    so.waterDepthView = null;
    so.normalRoughnessView = null;
    so.motionView = null;
    so.probeView = undefined as unknown as GPUTextureView;
    so.probeSampler = undefined as unknown as GPUSampler;
  }

  #clearStandaloneOptRefs(): void {
    const o = this.#standaloneOpts;
    o.encoder = undefined as unknown as GPUCommandEncoder;
    o.frameUniforms = undefined as unknown as GPUBuffer;
    o.sceneCopyView = undefined as unknown as GPUTextureView;
    o.depthView = undefined as unknown as GPUTextureView;
    o.waterSurfaceView = undefined as unknown as GPUTextureView;
    o.waterDepthView = null;
    o.normalRoughnessView = null;
    o.motionView = null;
    o.colorViewForWetAdd = null;
    o.copyToReflectionTexture = null;
    o.skyView = null;
    o.skyViewSampler = null;
  }

  destroy(): void {
    this.#probe?.destroy();
    this.#ssr?.destroy();
    this.#probe = null;
    this.#ssr = null;
    this.#ring = null;
    this.#explicitAtmo = null;
    this.#explicitAtmoRevision = 0;
    this.#frameCounter = 0;
    this.#probeLight.ring = undefined as unknown as RingSpec;
    this.#probeLight.sunDir = DEFAULT_SUN;
    this.#probeLight.sunColor = [1, 1, 1];
    this.#copySrc.texture = undefined as unknown as GPUTexture;
    this.#copyDst.texture = undefined as unknown as GPUTexture;
    this.#clearSsrOptRefs();
    this.#clearStandaloneOptRefs();
  }
}

export function createReflectionsPass(opts?: ReflectionsPassOptions): ReflectionsPass {
  return new ReflectionsPass(opts);
}

const factory: RenderPassFactory = createReflectionsPass;
export default factory;
