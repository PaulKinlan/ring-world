// High-fidelity waterfalls, rapids boost, and rim cascades pass (#325).
// Runs at order 305 (strictly after SkyPass 260, WaterPass 280, and AtmospherePass 300;
// before CloudsPass 310) behind `?flags=render-waterfalls`.
//
// Why order 305: `AtmospherePass` (300) shades only pixels with opaque `depthTex > 0`, whereas
// kilometres-tall rim cascades stand against the rim wall (SkyPass depth = 0) up to 200+ km
// away. Drawing waterfalls + mist after 300 in one shared `GPURenderPassEncoder` (`depthReadOnly:
// true`) applies hardware depth occlusion against foreground terrain while analytically evaluating
// `SKY_ATMOS_WGSL` aerial perspective per waterfall & mist pixel so near chutes and 200 km rim
// cascades join terrain, water, and sky seamlessly. Zero per-frame heap allocations in `encode()`.
import { type WaterLook, waterLookFor } from '@arcward/content';
import {
  type FrameContext,
  floorMod,
  QUALITY_LEVEL_OF,
  type RenderPass,
  type RenderPassFactory,
  type RingSpec,
  TILE_BASE_M,
} from '@arcward/core';
import { applySharedColorViewport, type HifiFrameContext } from '../frame/hifi-hooks.ts';
import { CYLINDER_LIGHT_SOURCES_FLAG } from '../sky/cylinder-sources.ts';
import { cullWaterfallsInto, MAX_HERO_MIST_VOLUMES, type VisibleWaterfall } from './cull.ts';
import {
  createRapidsBoostAt,
  type NetworkFeatureConvertOptions,
  networkFeaturesToWaterfalls,
  type RapidsTuning,
  WATERFALL_RAPIDS_TUNING,
  type WaterfallFeature,
  type WaterPassRapidsTarget,
} from './features.ts';
import {
  fillMistBillboardsInto,
  fillMistVolumesInto,
  MAX_MIST_BILLBOARDS,
  MIST_BILLBOARD_INSTANCE_BYTES,
  MIST_VOLUME_INSTANCE_BYTES,
} from './mist.ts';
import {
  anyDrawnWaterfallSunLit,
  createWaterfallsFrameScratch,
  packVisibleWaterfallRibbons,
  writeWaterfallUniformParams,
} from './pass-frame.ts';
import {
  createWaterfallsGpuState,
  destroyWaterfallsGpuResources,
  drawWaterfallsIntoPass,
  ensureWaterfallsBindGroup,
  initWaterfallsGpuResources,
  warmWaterfallsTriplet,
} from './pass-pipelines.ts';
import {
  buildBillboardOctagonMesh,
  buildWaterfallsShaderWgsl,
  flag,
  isWaterfallOnOneillWindow,
  MAX_RIBBON_INSTANCES,
  RIBBON_INSTANCE_BYTES,
  WATERFALLS_HDR_CAP,
  WATERFALLS_PASS_ORDER,
  WATERFALLS_SHADER_F16_WGSL,
  WATERFALLS_SHADER_WGSL,
  type WaterfallsPassOptions,
  type WaterfallsPassStats,
  type WaterfallsPipelineTriplet,
  waterfallsOneillBandPairCount,
} from './pass-shared.ts';

export {
  buildBillboardOctagonMesh,
  buildWaterfallsShaderWgsl,
  flag,
  isWaterfallOnOneillWindow,
  MAX_RIBBON_INSTANCES,
  WATERFALLS_HDR_CAP,
  WATERFALLS_PASS_ORDER,
  WATERFALLS_SHADER_F16_WGSL,
  WATERFALLS_SHADER_WGSL,
  type WaterfallsPassOptions,
  type WaterfallsPassStats,
  waterfallsOneillBandPairCount,
};

export class WaterfallsPass implements RenderPass {
  /** `?flags=cylinder-light-sources`: a closed cylinder's light comes from its own sources (`frameLightAtInto`), as the frame light does. */
  #cylinderSources = false;

  /** Called by the Renderer with the page flags each time the pass is mounted, before its first `encode`. */
  setRenderFlags(flags: ReadonlySet<string>): void {
    this.#cylinderSources = flags.has(CYLINDER_LIGHT_SOURCES_FLAG);
  }

  readonly name = 'waterfalls';
  readonly order = WATERFALLS_PASS_ORDER;

  #ring: RingSpec | null = null;
  #look: WaterLook;
  #rapidsTuning: RapidsTuning;
  #globalFeatures: WaterfallFeature[];
  readonly #provinceFeatures = new Map<number, WaterfallFeature[]>();
  #mergedFeatures: WaterfallFeature[] = [];
  #featuresDirty = true;
  #rapidsBoostFn: (s: number, u: number) => number = () => 0;
  #explicitTimeS: number | null = null;
  #reducedMotion = false;

  readonly #gpu = createWaterfallsGpuState();
  readonly #scratch = createWaterfallsFrameScratch();

  readonly #colorAttachment: GPURenderPassColorAttachment = {
    view: undefined as unknown as GPUTextureView,
    loadOp: 'load',
    storeOp: 'store',
  };
  readonly #depthAttachment: GPURenderPassDepthStencilAttachment = {
    view: undefined as unknown as GPUTextureView,
    depthReadOnly: true,
  };
  readonly #passDesc: GPURenderPassDescriptor = {
    label: 'waterfalls',
    colorAttachments: [this.#colorAttachment],
  };
  readonly #roDepthPassDesc: GPURenderPassDescriptor = {
    label: 'waterfalls',
    colorAttachments: [this.#colorAttachment],
    depthStencilAttachment: this.#depthAttachment,
  };

  #drawnRibbons = 0;
  #drawnBillboards = 0;
  #drawnVolumes = 0;
  #excludedOptionB = 0;
  #lastEncodeCpuMs = 0;

  constructor(opts: WaterfallsPassOptions = {}) {
    this.#look = opts.look ?? waterLookFor('default');
    this.#rapidsTuning = opts.rapidsTuning ?? WATERFALL_RAPIDS_TUNING;
    this.#globalFeatures = opts.initialFeatures ? [...opts.initialFeatures] : [];
    this.#reducedMotion = Boolean(opts.reducedMotion);
  }

  /** True when the active device enabled `shader-f16` waterfalls math. */
  get usingF16(): boolean {
    return this.#gpu.useShaderF16;
  }

  /** Number of asynchronous specialized pipeline triplets currently compiling. */
  get pendingSpecializedPipelineCount(): number {
    let n = 0;
    for (let i = 0; i < 4; i++) {
      if (this.#gpu.specPending[i]) n++;
      if (this.#gpu.roDepthPending[i]) n++;
    }
    return n;
  }

  /** Resolves once all currently queued specialized pipeline triplets have settled. */
  async waitForPendingPipelines(): Promise<void> {
    const active: Promise<void>[] = [];
    for (let i = 0; i < 4; i++) {
      const sp = this.#gpu.specPromises[i];
      if (sp) active.push(sp);
      const rp = this.#gpu.roDepthPromises[i];
      if (rp) active.push(rp);
    }
    if (active.length > 0) await Promise.all(active);
  }

  get stats(): WaterfallsPassStats {
    this.#syncFeatureList();
    return {
      registeredFeatures: this.#mergedFeatures.length,
      drawnRibbons: this.#drawnRibbons,
      drawnBillboards: this.#drawnBillboards,
      drawnVolumes: this.#drawnVolumes,
      excludedOptionB: this.#excludedOptionB,
      lastEncodeCpuMs: this.#lastEncodeCpuMs,
    };
  }

  /** Spatial boost callback `[0, 1]` for steep rapids reaches and waterfall plunge pools (#323). */
  get rapidsBoostAt(): (s: number, u: number) => number {
    this.#syncFeatureList();
    return this.#rapidsBoostFn;
  }

  get rapidsTuning(): RapidsTuning {
    return this.#rapidsTuning;
  }

  setLook(look: WaterLook): void {
    this.#look = look;
  }

  setAnimationTime(timeS: number | null): void {
    if (timeS !== null && !Number.isFinite(timeS)) return;
    this.#explicitTimeS = timeS;
  }

  /** Freezes cascade ribbon scroll, billowing spray drift, and volume jitter under reduced motion. */
  setReducedMotion(enabled: boolean): void {
    this.#reducedMotion = Boolean(enabled);
  }

  get reducedMotion(): boolean {
    return this.#reducedMotion;
  }

  /** Replaces standalone/preset waterfall features without disturbing province-network entries. */
  setFeatures(features: readonly WaterfallFeature[]): void {
    this.#globalFeatures = [...features];
    this.#featuresDirty = true;
  }

  /** Registers converted `worldgen-water-network` features for one province. */
  upsertProvinceFeatures(opts: NetworkFeatureConvertOptions): number {
    const converted = networkFeaturesToWaterfalls(opts);
    this.#provinceFeatures.set(opts.provinceId, converted);
    this.#featuresDirty = true;
    return converted.length;
  }

  removeProvinceFeatures(provinceId: number): boolean {
    const removed = this.#provinceFeatures.delete(provinceId);
    if (removed) this.#featuresDirty = true;
    return removed;
  }

  clearFeatures(): void {
    this.#globalFeatures = [];
    this.#provinceFeatures.clear();
    this.#featuresDirty = true;
    this.#clearDrawCounts();
    this.#excludedOptionB = 0;
  }

  /** Pushes active rapids tuning into `WaterPass` through its optional rapids hook (#323 `#748`). */
  connectWaterPass(waterPass: WaterPassRapidsTarget | null): void {
    waterPass?.setRapidsTuning?.(this.#rapidsTuning);
  }

  async init(device: GPUDevice, ring: RingSpec): Promise<void> {
    this.destroy();
    this.#ring = ring;
    this.#featuresDirty = true;
    await initWaterfallsGpuResources(this.#gpu, device, () => this.destroy());
  }

  setRing(ring: RingSpec): void {
    this.#ring = ring;
    this.#featuresDirty = true;
  }

  encode(ctx: FrameContext): void {
    const gpu = this.#gpu;
    const device = gpu.device;
    const ribbonPipe = gpu.ribbonPipeline;
    const volumePipe = gpu.volumePipeline;
    const billboardPipe = gpu.billboardPipeline;
    if (!device || !ribbonPipe || !volumePipe || !billboardPipe) {
      return;
    }

    this.#syncFeatureList();
    if (this.#mergedFeatures.length === 0) {
      this.#clearDrawCounts();
      this.#excludedOptionB = 0;
      return;
    }

    const ring = ctx.ring;
    const C = ring.circumferenceM;
    if (
      !Number.isFinite(C) ||
      !(C > 0) ||
      !Number.isFinite(ring.radiusM) ||
      !(ring.radiusM > 0) ||
      !Number.isFinite(ring.widthM) ||
      !(ring.widthM > 0) ||
      !Number.isFinite(ctx.view.ts0) ||
      !Number.isFinite(ctx.view.s) ||
      !Number.isFinite(ctx.view.u) ||
      !Number.isFinite(ctx.view.h) ||
      !Number.isFinite(ctx.view.yaw) ||
      !Number.isFinite(ctx.view.pitch)
    ) {
      this.#clearDrawCounts();
      this.#excludedOptionB = 0;
      return;
    }
    const R = Math.max(1000, ring.radiusM);
    const level = QUALITY_LEVEL_OF[ctx.quality];
    const isHero = level === 'hero';
    const rawTimeS =
      this.#explicitTimeS ??
      (ctx as FrameContext & { waterTimeS?: number }).waterTimeS ??
      ctx.timeS;
    const timeS = Number.isFinite(rawTimeS) ? rawTimeS : 0;
    const animTimeS = this.#reducedMotion ? 0 : timeS;

    const camAbsS = floorMod(ctx.view.ts0 * TILE_BASE_M + ctx.view.s, C);
    const camTs0 = Math.floor(camAbsS / TILE_BASE_M);
    const camS = camAbsS - camTs0 * TILE_BASE_M;
    const widthPx = Number.isFinite(ctx.width) ? Math.max(1, ctx.width) : 1;
    const heightPx = Number.isFinite(ctx.height) ? Math.max(1, ctx.height) : 1;
    const fovRad =
      Number.isFinite(ctx.view.fovRad) && ctx.view.fovRad > 0 && ctx.view.fovRad < Math.PI
        ? ctx.view.fovRad
        : 1.2;
    const scratch = this.#scratch;
    const camState = scratch.camState;
    camState.camTs0 = camTs0;
    camState.camS = camS;
    camState.camU = ctx.view.u;
    camState.camH = ctx.view.h;
    camState.yaw = ctx.view.yaw;
    camState.pitch = ctx.view.pitch;
    camState.fovRad = fovRad;
    camState.aspect = widthPx / heightPx;
    camState.heightPx = heightPx;

    let ribbonCount = cullWaterfallsInto(
      this.#mergedFeatures,
      camState,
      C,
      R,
      isHero,
      MAX_RIBBON_INSTANCES,
      scratch.visPool,
      scratch.visible,
    );
    let excludedOptionB = 0;
    if (ribbonCount > 0 && waterfallsOneillBandPairCount(ring) > 0) {
      let write = 0;
      for (let i = 0; i < ribbonCount; i++) {
        const v = scratch.visible[i] as VisibleWaterfall;
        if (isWaterfallOnOneillWindow(ring, v.feature)) {
          excludedOptionB++;
          continue;
        }
        if (write !== i) scratch.visible[write] = v;
        write++;
      }
      scratch.visible.length = write;
      ribbonCount = write;
    }
    this.#excludedOptionB = excludedOptionB;
    if (ribbonCount === 0) {
      this.#clearDrawCounts();
      return;
    }

    const ribbonInstBuf = gpu.ribbonInstBuffer;
    const billboardInstBuf = gpu.billboardInstBuffer;
    const volumeInstBuf = gpu.volumeInstBuffer;
    const paramsBuf = gpu.paramsBuffer;
    if (!ribbonInstBuf || !billboardInstBuf || !volumeInstBuf || !paramsBuf) {
      this.#clearDrawCounts();
      return;
    }

    if (!ctx.frameUniforms || !ctx.depthView) {
      this.#clearDrawCounts();
      return;
    }

    ensureWaterfallsBindGroup(gpu, device, ctx.frameUniforms, ctx.depthView);
    if (!gpu.bindGroup) {
      this.#clearDrawCounts();
      return;
    }

    packVisibleWaterfallRibbons(scratch, ribbonCount, C, ring.widthM, this.#rapidsTuning.foamGain);

    const rawWindS = (ctx as FrameContext & { windS?: number }).windS;
    const rawWindU = (ctx as FrameContext & { windU?: number }).windU;
    const windS = rawWindS !== undefined && Number.isFinite(rawWindS) ? rawWindS : 2.4;
    const windU = rawWindU !== undefined && Number.isFinite(rawWindU) ? rawWindU : 0.6;
    const volumeCount = isHero
      ? fillMistVolumesInto(
          scratch.visible,
          ctx.view.h,
          R,
          MAX_HERO_MIST_VOLUMES,
          scratch.volumeData,
        )
      : 0;
    const billboardCount = fillMistBillboardsInto(
      scratch.visible,
      ctx.view.h,
      R,
      animTimeS,
      windS,
      windU,
      MAX_MIST_BILLBOARDS,
      scratch.billboardData,
    );

    device.queue.writeBuffer(
      ribbonInstBuf,
      0,
      scratch.ribbonData.buffer,
      scratch.ribbonData.byteOffset,
      ribbonCount * RIBBON_INSTANCE_BYTES,
    );
    if (volumeCount > 0) {
      device.queue.writeBuffer(
        volumeInstBuf,
        0,
        scratch.volumeData.buffer,
        scratch.volumeData.byteOffset,
        volumeCount * MIST_VOLUME_INSTANCE_BYTES,
      );
    }
    if (billboardCount > 0) {
      device.queue.writeBuffer(
        billboardInstBuf,
        0,
        scratch.billboardData.buffer,
        scratch.billboardData.byteOffset,
        billboardCount * MIST_BILLBOARD_INSTANCE_BYTES,
      );
    }

    gpu.lastHasAtmos = writeWaterfallUniformParams(
      scratch,
      device,
      paramsBuf,
      ctx,
      camAbsS,
      animTimeS,
      this.#look,
      this.#rapidsTuning,
      this.#reducedMotion,
      this.#cylinderSources,
    );

    const sunLit = anyDrawnWaterfallSunLit(scratch, ctx, ribbonCount, timeS, this.#cylinderSources);
    const specKey = (gpu.lastHasAtmos ? 2 : 0) | (sunLit ? 1 : 0);
    const shared = (ctx as HifiFrameContext).sharedColorPass;
    const isDepthlessShared = Boolean(shared && !shared.hasDepth);
    const isRoDepthShared = Boolean(shared?.hasDepth && shared.hasReadOnlyDepth === true);

    let roTriplet: WaterfallsPipelineTriplet | null = null;
    if (!isDepthlessShared) {
      roTriplet = gpu.roDepthPipes[specKey] ?? null;
      if (!roTriplet && !gpu.roDepthPending[specKey]) {
        warmWaterfallsTriplet(gpu, specKey, gpu.lastHasAtmos, sunLit, true);
      }
    }

    let activeTriplet: WaterfallsPipelineTriplet | null = null;
    if (isDepthlessShared) {
      activeTriplet = gpu.specPipes[specKey] ?? null;
      if (!activeTriplet) {
        if (!gpu.specPending[specKey]) {
          warmWaterfallsTriplet(gpu, specKey, gpu.lastHasAtmos, sunLit, false);
        }
        activeTriplet = gpu.baseTriplet;
      }
    } else if (!roTriplet) {
      activeTriplet = gpu.specPipes[specKey] ?? gpu.baseTriplet;
    }

    // Coalesce into an open depthless or read-only-depth TBDR pass (Water -> Atmo -> Waterfalls -> Clouds, #1147).
    if (isDepthlessShared && shared) {
      applySharedColorViewport(
        shared.encoder,
        ctx.targets?.internalWidth,
        ctx.targets?.internalHeight,
        widthPx,
        heightPx,
      );
      drawWaterfallsIntoPass(
        gpu,
        shared.encoder,
        activeTriplet ? activeTriplet.ribbon : ribbonPipe,
        activeTriplet ? activeTriplet.volume : volumePipe,
        activeTriplet ? activeTriplet.billboard : billboardPipe,
        ribbonCount,
        volumeCount,
        billboardCount,
      );
    } else if (isRoDepthShared && shared && roTriplet) {
      applySharedColorViewport(
        shared.encoder,
        ctx.targets?.internalWidth,
        ctx.targets?.internalHeight,
        widthPx,
        heightPx,
      );
      drawWaterfallsIntoPass(
        gpu,
        shared.encoder,
        roTriplet.ribbon,
        roTriplet.volume,
        roTriplet.billboard,
        ribbonCount,
        volumeCount,
        billboardCount,
      );
    } else {
      if (!ctx.colorView || !ctx.encoder || typeof ctx.encoder.beginRenderPass !== 'function') {
        this.#clearDrawCounts();
        return;
      }
      const useRoDepthStandalone = roTriplet !== null;
      let pass: GPURenderPassEncoder | null = null;
      try {
        this.#colorAttachment.view = ctx.colorView;
        if (useRoDepthStandalone) {
          this.#depthAttachment.view = ctx.depthView;
        }
        pass = ctx.encoder.beginRenderPass(
          useRoDepthStandalone ? this.#roDepthPassDesc : this.#passDesc,
        );
        applySharedColorViewport(
          pass,
          ctx.targets?.internalWidth,
          ctx.targets?.internalHeight,
          widthPx,
          heightPx,
        );
        const drawTriplet = useRoDepthStandalone ? roTriplet : activeTriplet;
        drawWaterfallsIntoPass(
          gpu,
          pass,
          drawTriplet ? drawTriplet.ribbon : ribbonPipe,
          drawTriplet ? drawTriplet.volume : volumePipe,
          drawTriplet ? drawTriplet.billboard : billboardPipe,
          ribbonCount,
          volumeCount,
          billboardCount,
        );
      } finally {
        try {
          pass?.end();
        } finally {
          this.#colorAttachment.view = undefined as unknown as GPUTextureView;
          this.#depthAttachment.view = undefined as unknown as GPUTextureView;
        }
      }
    }

    this.#drawnRibbons = ribbonCount;
    this.#drawnVolumes = volumeCount;
    this.#drawnBillboards = billboardCount;
  }

  destroy(): void {
    destroyWaterfallsGpuResources(this.#gpu, this.#colorAttachment, this.#depthAttachment);
    this.#clearDrawCounts();
    this.#excludedOptionB = 0;
    this.#ring = null;
  }

  #clearDrawCounts(): void {
    this.#drawnRibbons = 0;
    this.#drawnBillboards = 0;
    this.#drawnVolumes = 0;
  }

  #syncFeatureList(): void {
    if (!this.#featuresDirty) return;
    this.#featuresDirty = false;
    const merged: WaterfallFeature[] = [...this.#globalFeatures];
    for (const list of this.#provinceFeatures.values()) {
      for (let i = 0; i < list.length; i++) merged.push(list[i] as WaterfallFeature);
    }
    this.#mergedFeatures = merged;
    const circ = this.#ring?.circumferenceM ?? 1e9;
    this.#rapidsBoostFn = createRapidsBoostAt(merged, circ);
  }
}

export function createWaterfallsPass(opts: WaterfallsPassOptions = {}): WaterfallsPass {
  return new WaterfallsPass(opts);
}

const factory: RenderPassFactory = () => createWaterfallsPass();
export default factory;
