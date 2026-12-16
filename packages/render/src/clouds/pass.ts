// Volumetric clouds render pass (PASS_ORDER.clouds = 310; docs/tasks/render-clouds.md).
//
// Pipeline executed per frame (all compute/render passes wrapped automatically by Renderer's
// GpuTimer into `gpu.clouds`):
//   1. Rolling 256x256 2D weather map update around the texel-snapped camera (dirty-tracked).
//   2. Top-down cloud transmittance shadow map (16 slant samples matching `shadowOpticalDepth`),
//      published into `CloudShadowResources.for(device)` for `shadowAt` and haze shafts.
//   3. Quarter-resolution (`QUALITY_TIERS[level].cloudScale = 0.25`) ray march through the
//      curved cylindrical ring cloud shell with spatio-temporal interleaved gradient noise
//      offset, Wrenninge 3-octave multiple scattering, two-lobe Henyey-Greenstein phase,
//      powder term, sky/ground ambient fill, and near-air aerial perspective from
//      `render-atmosphere-hifi` transmittance/SkyLight/froxel tables when attached.
//   4. Quarter-resolution ping-pong temporal reprojection + sparse 32x32 tile classification.
//   5. Full-resolution bilateral depth-aware upsample and premultiplied HDR composite into
//      `ctx.colorView` (`src = one`, `dst = src-alpha`).
import {
  type FrameContext,
  PASS_ORDER,
  type Quality,
  type RenderPassFactory,
  type RingSpec,
  type ViewState,
} from '@arcward/core';
import type { HifiAtmosphereResources } from '../atmosphere-hifi/tiers.ts';
import {
  applySharedColorViewport,
  type FrameHookPass,
  type HifiFrameContext,
  resolveSharedColorPipeline,
  type SharedColorPass,
} from '../frame/hifi-hooks.ts';
import type { UniformInputs } from '../frame/uniforms.ts';
import { CYLINDER_LIGHT_SOURCES_FLAG } from '../sky/cylinder-sources.ts';
import type { CloudLayer } from './model.ts';
import type { CloudNoise } from './noise.ts';
import {
  recordCloudCompositeDraw,
  resolveCloudCompOverlayPipe,
  runCloudComputeStep,
} from './pass-draws.ts';
import { initCloudGpuResources } from './pass-pipelines.ts';
import { destroyCloudGpuResources } from './pass-resources.ts';
import { CLOUD_COMPOSITE_F16_WGSL, CLOUD_COMPOSITE_WGSL } from './pass-shader-composite.ts';
import { CLOUD_MARCH_F16_WGSL, CLOUD_MARCH_WGSL } from './pass-shader-march.ts';
import {
  buildCloudReprojectWgsl,
  CLOUD_REPROJECT_F16_WGSL,
  CLOUD_REPROJECT_SUBGROUP_F16_WGSL,
  CLOUD_REPROJECT_SUBGROUP_WGSL,
  CLOUD_REPROJECT_WGSL,
} from './pass-shader-reproject.ts';
import {
  CLOUD_HDR_CAP,
  type CloudsPassOptions,
  type CloudsPassStats,
  createCloudRuntimeState,
  type HifiAtmosphereSource,
} from './pass-shared.ts';
import { prepareCloudFrameUniforms, runCloudPrepareShadowStep } from './pass-uniforms.ts';
import type { CloudShadowMap } from './shadowmap.ts';

/** Feature flag enabling volumetric clouds via `?flags=render-clouds`. */
export const flag = 'render-clouds';

export type { CloudsPassOptions, CloudsPassStats, HifiAtmosphereSource };
export {
  buildCloudReprojectWgsl,
  CLOUD_COMPOSITE_F16_WGSL,
  CLOUD_COMPOSITE_WGSL,
  CLOUD_HDR_CAP,
  CLOUD_MARCH_F16_WGSL,
  CLOUD_MARCH_WGSL,
  CLOUD_REPROJECT_F16_WGSL,
  CLOUD_REPROJECT_SUBGROUP_F16_WGSL,
  CLOUD_REPROJECT_SUBGROUP_WGSL,
  CLOUD_REPROJECT_WGSL,
};

/**
 * Volumetric cloud pass running at `PASS_ORDER.clouds` (310).
 * Steady-state `encode(ctx)` performs zero heap allocations once quarter-res targets match.
 */
export class CloudsPass implements FrameHookPass {
  readonly name = 'clouds';
  readonly order = PASS_ORDER.clouds;
  readonly layer: CloudLayer;
  readonly stats: CloudsPassStats;
  readonly #state: ReturnType<typeof createCloudRuntimeState>;

  constructor(opts: CloudsPassOptions = {}) {
    this.#state = createCloudRuntimeState(opts);
    this.layer = this.#state.layer;
    this.stats = this.#state.stats;
  }

  /** Called by the Renderer with the page flags each time the pass is mounted, before its first `encode`. */
  setRenderFlags(flags: ReadonlySet<string>): void {
    this.#state.cylinderSources = flags.has(CYLINDER_LIGHT_SOURCES_FLAG);
  }

  get enabled(): boolean {
    return this.#state.enabled;
  }
  set enabled(v: boolean) {
    this.#state.enabled = v;
  }

  get detailEnabled(): boolean {
    return this.#state.detailEnabled;
  }
  set detailEnabled(v: boolean) {
    this.#state.detailEnabled = v;
  }

  get reprojectEnabled(): boolean {
    return this.#state.reprojectEnabled;
  }
  set reprojectEnabled(v: boolean) {
    this.#state.reprojectEnabled = v;
  }

  get jitterEnabled(): boolean {
    return this.#state.jitterEnabled;
  }
  set jitterEnabled(v: boolean) {
    this.#state.jitterEnabled = v;
  }

  get shadowOverlay(): boolean {
    return this.#state.shadowOverlay;
  }
  set shadowOverlay(v: boolean) {
    this.#state.shadowOverlay = v;
  }

  get windMps(): [number, number] {
    return this.#state.windMps;
  }
  set windMps(v: [number, number]) {
    this.#state.windMps = v;
  }

  get windTimeOverrideS(): number | null {
    return this.#state.windTimeOverrideS;
  }
  set windTimeOverrideS(v: number | null) {
    this.#state.windTimeOverrideS = v;
  }

  get sunDirOverride(): [number, number, number] | null {
    return this.#state.sunDirOverride;
  }
  set sunDirOverride(v: [number, number, number] | null) {
    this.#state.sunDirOverride = v;
  }

  get typeModStrength(): number {
    return this.#state.typeModStrength;
  }
  set typeModStrength(v: number) {
    this.#state.typeModStrength = v;
  }

  get noise(): CloudNoise | null {
    return this.#state.noise;
  }

  get shadowMap(): CloudShadowMap | null {
    return this.#state.shadow;
  }

  get usingF16(): boolean {
    return this.#state.usingF16;
  }

  get lastUsedF16(): boolean {
    return this.#state.usingF16;
  }

  get usingF16Reproj(): boolean {
    return this.#state.usingF16Reproj;
  }

  get usingSubgroupReproj(): boolean {
    return this.#state.usingSubgroupReproj;
  }

  get lastUploadedBytes(): number {
    return this.#state.lastUploadedBytes;
  }

  get reducedMotion(): boolean {
    return this.#state.reducedMotion;
  }

  setReducedMotion(reduced: boolean): void {
    const next = Boolean(reduced);
    if (next === this.#state.reducedMotion) return;
    this.#state.reducedMotion = next;
    this.#state.frozenWindTimeS = null;
    this.#state.frozenSunTimeS = null;
    this.resetHistory();
  }

  get pendingSpecializedPipelineCount(): number {
    return this.#state.pendingSpecPromises.size;
  }

  async waitForPendingPipelines(): Promise<void> {
    while (this.#state.pendingSpecPromises.size > 0) {
      await Promise.all([...this.#state.pendingSpecPromises]);
    }
  }

  setAtmosphereResources(resources: HifiAtmosphereResources | null): void {
    this.#state.atmoManual = true;
    this.#state.atmoSource = null;
    this.#state.atmoResources = resources;
  }

  setAtmosphereSource(source: HifiAtmosphereSource | null): void {
    this.#state.atmoManual = true;
    this.#state.atmoSource = source;
    this.#state.atmoResources = null;
  }

  #findAtmosphereResources(ctx: FrameContext): HifiAtmosphereResources | null {
    const s = this.#state;
    if (s.atmoManual) return s.atmoSource ? s.atmoSource.resources : s.atmoResources;
    const passes = (ctx as HifiFrameContext).passes;
    if (!passes) return null;
    for (let i = 0; i < passes.length; i++) {
      const p = passes[i];
      if (p && p.name === 'atmosphere-hifi' && 'resources' in p) {
        return (p as HifiAtmosphereSource).resources ?? null;
      }
    }
    return null;
  }

  resetHistory(): void {
    this.#state.resetNext = true;
    this.#state.hasPrevCam = false;
  }

  async init(device: GPUDevice, ring: RingSpec): Promise<void> {
    this.destroy();
    const gen = ++this.#state.initGen;
    await initCloudGpuResources(this.#state, device, ring, gen);
    if (gen === this.#state.initGen) this.resetHistory();
  }

  setRing(ring: RingSpec): void {
    const s = this.#state;
    s.ring = ring;
    s.noise?.invalidateWeather();
    s.preparedShadowSeq = -1;
    s.preparedShadowCpuMs = 0;
    s.preparedCompSeq = -1;
    s.preparedCompCpuMs = 0;
    s.preparedCompActive = false;
    this.resetHistory();
  }

  prepareFrameUniforms(
    ring: RingSpec,
    view: Readonly<ViewState>,
    timeS: number,
    quality: Quality,
    inputs: UniformInputs,
  ): void {
    prepareCloudFrameUniforms(this.#state, ring, view, timeS, quality, inputs);
  }

  prepareShadows(ctx: FrameContext): void {
    const s = this.#state;
    const device = s.device;
    const noise = s.noise;
    const shadow = s.shadow;
    if (!device || !noise || !shadow) return;
    const ring = ctx.ring ?? s.ring;
    if (!ring) return;
    const tStart = performance.now();
    runCloudPrepareShadowStep(s, ctx, device, noise, shadow, ring);
    s.preparedShadowCpuMs = performance.now() - tStart;
    s.preparedShadowSeq = (ctx as HifiFrameContext).frameSeq ?? -1;
  }

  preparePreComposite(ctx: FrameContext): void {
    const s = this.#state;
    if (
      !s.device ||
      !s.noise ||
      !s.shadow ||
      !s.marchPipes ||
      !s.reprojPipe ||
      !s.compPipe ||
      !s.uniformBuffer
    ) {
      return;
    }
    const ring = ctx.ring ?? s.ring;
    if (!ring) return;
    const tStart = performance.now();
    runCloudComputeStep(
      s,
      ctx,
      s.device,
      s.noise,
      s.shadow,
      s.marchPipes,
      s.reprojPipe,
      s.uniformBuffer,
      ring,
      this.#findAtmosphereResources(ctx),
    );
    s.preparedCompCpuMs = s.lastPriorShadowCpuMs + (performance.now() - tStart);
    s.preparedCompSeq = (ctx as HifiFrameContext).frameSeq ?? -1;
  }

  encode(ctx: FrameContext): void {
    const s = this.#state;
    const device = s.device;
    const noise = s.noise;
    const shadow = s.shadow;
    const marchPipes = s.marchPipes;
    const reprojPipe = s.reprojPipe;
    const compPipe = s.compPipe;
    const uBuf = s.uniformBuffer;
    if (!device || !noise || !shadow || !marchPipes || !reprojPipe || !compPipe || !uBuf) return;
    const tStart = performance.now();
    const ring = ctx.ring ?? s.ring;
    if (!ring) return;

    const frameSeq = (ctx as HifiFrameContext).frameSeq;
    const compPreRun = frameSeq !== undefined && s.preparedCompSeq === frameSeq;
    let priorCpuMs: number;
    let active: boolean;
    if (compPreRun) {
      priorCpuMs = s.preparedCompCpuMs;
      s.preparedCompSeq = -1;
      s.preparedCompCpuMs = 0;
      active = s.preparedCompActive;
    } else {
      active = runCloudComputeStep(
        s,
        ctx,
        device,
        noise,
        shadow,
        marchPipes,
        reprojPipe,
        uBuf,
        ring,
        this.#findAtmosphereResources(ctx),
      );
      priorCpuMs = s.lastPriorShadowCpuMs;
    }
    if (!active) {
      this.stats.lastEncodeCpuMs = priorCpuMs + (performance.now() - tStart);
      return;
    }

    const scissorH = s.preparedCompScissorH;
    const useSparse = s.preparedCompUseSparse;
    const writeIdx = s.preparedCompWriteIdx;

    if (scissorH > 0) {
      const shared = (ctx as HifiFrameContext).sharedColorPass;
      const baseCompPipe = this.shadowOverlay
        ? resolveCloudCompOverlayPipe(s, device, false, compPipe)
        : compPipe;
      const baseRoCompPipe = this.shadowOverlay
        ? resolveCloudCompOverlayPipe(s, device, true, s.compPipeReadOnly as GPURenderPipeline)
        : s.compPipeReadOnly;
      const sharedPipe = resolveSharedColorPipeline(shared, baseCompPipe, baseRoCompPipe);
      const useShared = sharedPipe !== null;
      if (!useShared) s.colorAttachment.view = ctx.colorView;
      let compPass: GPURenderPassEncoder | null = null;
      try {
        if (useShared) {
          compPass = (shared as SharedColorPass).encoder;
          applySharedColorViewport(
            compPass,
            ctx.targets?.internalWidth,
            ctx.targets?.internalHeight,
            ctx.width,
            ctx.height,
          );
        } else {
          compPass = ctx.encoder.beginRenderPass(s.compPassDesc);
          applySharedColorViewport(
            compPass,
            ctx.targets?.internalWidth,
            ctx.targets?.internalHeight,
            ctx.width,
            ctx.height,
          );
        }
        recordCloudCompositeDraw(
          s,
          compPass,
          sharedPipe ?? baseCompPipe,
          writeIdx,
          scissorH,
          useSparse,
        );
      } finally {
        if (useShared) {
          if (compPass && scissorH < s.fullH && typeof compPass.setScissorRect === 'function') {
            compPass.setScissorRect(0, 0, s.fullW, s.fullH);
          }
        } else {
          try {
            compPass?.end();
          } finally {
            s.colorAttachment.view = undefined as unknown as GPUTextureView;
          }
        }
      }
    }

    this.stats.lastEncodeCpuMs = priorCpuMs + (performance.now() - tStart);
  }

  destroy(): void {
    destroyCloudGpuResources(this.#state);
  }
}

/** Factory matching RenderPassFactory for explicit wiring in workbenches and tests. */
export function createCloudsPass(opts?: CloudsPassOptions): CloudsPass {
  return new CloudsPass(opts);
}

const factory: RenderPassFactory = () => new CloudsPass();
export default factory;
