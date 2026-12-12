// Sky pass (order 240, after terrain 200 and before atmosphere 300; writes no depth,
// early-Z depthCompare: 'equal' against clear 0.0 with depthReadOnly: true; #276).
// Discovered automatically by packages/render/src/frame/passes.ts (`src/*/pass.ts`).
import {
  absS,
  FRAME_UNIFORMS_WGSL,
  type FrameContext,
  floorMod,
  type OverviewData,
  PASS_ORDER,
  type RenderPass,
  type RenderPassFactory,
  type RingSpec,
} from '@arcward/core';
import { createLightSample, lightAtInto } from '@arcward/light';
import { obs } from '@arcward/obs';
import { applySharedColorViewport, type HifiFrameContext } from '../frame/hifi-hooks.ts';
import { SCENE_COLOR_FORMAT, SCENE_DEPTH_FORMAT } from '../frame/targets.ts';
import { SKY_ARTIFICIAL_WGSL } from './artificial/index.ts';
import { SKY_ATMOS_WGSL, skyVerticalTau } from './atmosphere.ts';
import {
  CYLINDER_LIGHT_SOURCES_FLAG,
  CYLINDER_SOURCE_UNIFORM_FLOATS,
  CYLINDER_SOURCES_SKY_WGSL,
  type CylinderSourcesMode,
  createCylinderSkyLight,
  cylinderSkyLightAt,
  cylinderSourcesModeFor,
  packCylinderSourceUniforms,
  reportCylinderSourcesOverCap,
} from './cylinder-sources.ts';
import {
  clampSkyBasinHeightM,
  SKY_FRUSTUM_PLATES_BIT,
  SKY_FRUSTUM_WALL_BIT,
  SKY_PASS_ORDER,
  skyFrustumVisibilityMask,
  writeSkyCameraUniforms,
} from './geometry.ts';
import { packSkyLightBlock, SKY_LIGHT_WGSL } from './light-compat.ts';
import { isCappedCylinder, SKY_ENDCAP_WGSL } from './oneill.ts';
import {
  buildAlbedoMipLevels,
  generateStandInOverview,
  type OverviewAlbedoMipLevel,
  type OverviewTexelPatch,
  overviewMipCount,
  prepareOverviewBand,
  writeOverviewTexelPatches,
} from './overview.ts';
import skyBodyWgsl from './sky.wgsl?raw';

/** Feature flag gating this pass until m1-integration turns it on by default. */
export const flag = 'render-sky';

/** Superseded by `?flags=atmo-hifi`, which swaps in `HifiSkyPass` backed by `SkyViewLUT` (#736). */
export const supersededBy: readonly string[] = ['atmo-hifi'];

export { SKY_PASS_ORDER };

/** Hue-preserving HDR radiance cap enforced on sky disc, corona, glare, and horizon output. */
export const SKY_HDR_CAP = 42.0;

// Numeric WebGPU bitflag fallbacks so headless Node environments without DOM GPU globals work cleanly.
const GPU_STAGE_VERTEX = typeof GPUShaderStage !== 'undefined' ? GPUShaderStage.VERTEX : 0x01;
const GPU_STAGE_FRAGMENT = typeof GPUShaderStage !== 'undefined' ? GPUShaderStage.FRAGMENT : 0x02;
const GPU_BUF_COPY_DST = typeof GPUBufferUsage !== 'undefined' ? GPUBufferUsage.COPY_DST : 0x08;
const GPU_BUF_UNIFORM = typeof GPUBufferUsage !== 'undefined' ? GPUBufferUsage.UNIFORM : 0x40;
const GPU_TEX_COPY_DST = typeof GPUTextureUsage !== 'undefined' ? GPUTextureUsage.COPY_DST : 0x02;
const GPU_TEX_BINDING =
  typeof GPUTextureUsage !== 'undefined' ? GPUTextureUsage.TEXTURE_BINDING : 0x04;

/** Builds the complete sky WGSL module, optionally enabling hardware `shader-f16` (`enable f16;`). */
export function buildSkyShaderWgsl(useF16 = false): string {
  const body = useF16 ? skyBodyWgsl.replace('alias hf = f32;', 'alias hf = f16;') : skyBodyWgsl;
  const full = `${FRAME_UNIFORMS_WGSL}\n${SKY_LIGHT_WGSL}\n${SKY_ATMOS_WGSL}\n${SKY_ARTIFICIAL_WGSL}\n${SKY_ENDCAP_WGSL}\n${CYLINDER_SOURCES_SKY_WGSL}\n${body}`;
  return useF16 ? `enable f16;\n${full}` : full;
}

/** Full composed `f32` WGSL source for the sky pass. */
export const SKY_SHADER_WGSL = buildSkyShaderWgsl(false);

/** Full composed `shader-f16` WGSL source for the sky pass. */
export const SKY_SHADER_F16_WGSL = buildSkyShaderWgsl(true);

// 11 vec4s + 4 vec4s fallbackLight + 4 vec4s atmosPre + 3 vec4s cylinder sources = 352 bytes.
const SKY_UNIFORM_FLOATS = 76 + CYLINDER_SOURCE_UNIFORM_FLOATS;
/** Float offset of the packed cylinder sources (`cylWin`, `cylLamp`, `cylClock`). */
const SKY_CYL_SOURCES_OFFSET = 76;
const SKY_UNIFORM_BYTES = SKY_UNIFORM_FLOATS * 4;
const TWO_PI = Math.PI * 2;

const CONDITION_SCORE: Record<RingSpec['condition'], number> = {
  pristine: 1,
  weathered: 0.85,
  failing: 0.5,
  wrecked: 0.2,
};

function finiteOr(v: number | undefined, fallback: number): number {
  return typeof v === 'number' && Number.isFinite(v) ? v : fallback;
}

function finiteNonNeg(v: number | undefined, fallback = 0): number {
  return typeof v === 'number' && Number.isFinite(v) && v >= 0 ? v : fallback;
}

function clamp(x: number, lo: number, hi: number): number {
  if (!Number.isFinite(x)) return lo;
  return Math.min(hi, Math.max(lo, x));
}

function smoothstep(edge0: number, edge1: number, x: number): number {
  if (!Number.isFinite(edge0) || !Number.isFinite(edge1) || !Number.isFinite(x)) return 0;
  if (edge0 === edge1) return x < edge0 ? 0 : 1;
  const t = clamp((x - edge0) / (edge1 - edge0), 0, 1);
  return t * t * (3 - 2 * t);
}

function safeDestroy(resource: { destroy(): void } | null | undefined): void {
  if (!resource) return;
  try {
    resource.destroy();
  } catch {
    // Ignore secondary GPU teardown errors (e.g., lost device).
  }
}

function skyArtSegValueCpu(
  idx: number,
  deadMask: number,
  dimMask: number,
  dimGain: number,
): number {
  if (idx < 0 || idx >= 32) return 1;
  if (((deadMask >>> idx) & 1) !== 0) return 0;
  if (((dimMask >>> idx) & 1) !== 0) return dimGain;
  return 1;
}

function skyArtSegHealthCpu(
  sNorm: number,
  segCountF: number,
  deadMaskF: number,
  dimMaskF: number,
  dimGain: number,
): number {
  const segCount = Math.max(Math.round(segCountF), 1);
  const deadMask = Math.round(Math.max(deadMaskF, 0)) >>> 0;
  const dimMask = Math.round(Math.max(dimMaskF, 0)) >>> 0;
  const sWrap = sNorm - Math.floor(sNorm);
  const scaled = sWrap * segCount;
  const idx = Math.floor(scaled) % segCount;
  const local = scaled - Math.floor(scaled);
  const cur = skyArtSegValueCpu(idx, deadMask, dimMask, dimGain);
  if (local < 0.1) {
    const prevIdx = (idx + segCount - 1) % segCount;
    const prev = skyArtSegValueCpu(prevIdx, deadMask, dimMask, dimGain);
    return prev + (cur - prev) * smoothstep(0, 1, 0.5 + 0.5 * (local / 0.1));
  }
  if (local > 0.9) {
    const nextIdx = (idx + 1) % segCount;
    const next = skyArtSegValueCpu(nextIdx, deadMask, dimMask, dimGain);
    return next + (cur - next) * smoothstep(0, 1, 0.5 + 0.5 * ((1 - local) / 0.1));
  }
  return cur;
}

/** Specialized WGSL `SKY_LIGHT_KIND` index (`0 = squares`, `1 = orbital`, `2 = artificial`). */
export type SkyLightKindIndex = 0 | 1 | 2;

const ALL_SKY_LIGHT_KINDS: readonly SkyLightKindIndex[] = [0, 1, 2];

/** Maps a ring's lighting scheme to its specialized `SkyPass` pipeline variant (#182). */
export function skyLightKindForRing(ring: RingSpec): SkyLightKindIndex {
  switch (ring.light.kind) {
    case 'squares':
      return 0;
    case 'orbital':
      return 1;
    case 'artificial':
      return 2;
  }
}

export interface SkyPassOptions {
  /** Freeze dynamic sky time (plate motion, orbital sun drift, starfield spin, flicker) for `prefers-reduced-motion` (default false). */
  reducedMotion?: boolean;
}

export class SkyPass implements RenderPass {
  readonly name = 'sky';
  readonly order = SKY_PASS_ORDER;

  #reducedMotion: boolean;
  #cylinderSourcesEnabled = false;
  readonly #cylLight = createCylinderSkyLight();
  #usingF16 = false;
  #lastUploadedBytes = 0;
  readonly #lastUploadedUniforms = new Float32Array(SKY_UNIFORM_FLOATS);
  #hasUploadedUniforms = false;
  #lastUploadedCylMode: CylinderSourcesMode = 0;
  readonly #pendingPrewarm = new Set<Promise<void>>();
  #device: GPUDevice | null = null;
  #shaderModule: GPUShaderModule | null = null;
  #pipelineLayout: GPUPipelineLayout | null = null;
  #pipelines: (GPURenderPipeline | null)[] = [null, null, null];
  readonly #specPipes = new Map<number, GPURenderPipeline>();
  #initHasWall = true;
  #initHasAtmos = true;
  #initHasPlates = true;
  #initIsCapped = false;
  #compileGen = 0;
  #initStartMs = 0;
  #pipelineReadyMs = 0;
  #firstFrameEmitted = false;
  #hasRealOverview = false;
  #layout: GPUBindGroupLayout | null = null;
  #paramsBuffer: GPUBuffer | null = null;
  #sampler: GPUSampler | null = null;
  #albedoTex: GPUTexture | null = null;
  #heightsTex: GPUTexture | null = null;
  #albedoView: GPUTextureView | null = null;
  #heightsView: GPUTextureView | null = null;
  #bindGroup: GPUBindGroup | null = null;
  #boundFrameUniforms: GPUBuffer | null = null;
  #overviewWidth = 0;
  #overviewHeight = 0;
  #overviewMaxMip = 0;
  #sourceOverviewWidth = 0;
  #albedoShadow: Uint8Array | null = null;
  #albedoMips: readonly OverviewAlbedoMipLevel[] = [];

  // Reusable per-frame typed arrays (zero per-frame heap allocation).
  readonly #uniformData = new Float32Array(SKY_UNIFORM_FLOATS);
  readonly #fallbackLight = new Float32Array(16);
  readonly #localLight = createLightSample();
  readonly #color: GPURenderPassColorAttachment = {
    view: undefined as unknown as GPUTextureView,
    loadOp: 'load',
    storeOp: 'store',
  };
  readonly #depth: GPURenderPassDepthStencilAttachment = {
    view: undefined as unknown as GPUTextureView,
    depthReadOnly: true,
  };
  readonly #passDesc: GPURenderPassDescriptor = {
    label: 'sky',
    colorAttachments: [this.#color],
    depthStencilAttachment: this.#depth,
  };
  readonly #retireTexPrev: GPUTexture[] = [];
  readonly #retireTexNow: GPUTexture[] = [];

  constructor(opts: SkyPassOptions = {}) {
    this.#reducedMotion = Boolean(opts.reducedMotion);
  }

  /** True when the active sky pipeline compiled with hardware `shader-f16`. */
  get usingF16(): boolean {
    return this.#usingF16;
  }

  /** Alias of `usingF16` matching the shared render-pass f16 diagnostic contract. */
  get lastUsedF16(): boolean {
    return this.#usingF16;
  }

  /** Bytes uploaded to the sky uniform buffer on the most recent `encode()` (`0` when deduplicated). */
  get lastUploadedBytes(): number {
    return this.#lastUploadedBytes;
  }

  /** True when `prefers-reduced-motion` freezes sky time-driven drift and shimmer. */
  get reducedMotion(): boolean {
    return this.#reducedMotion;
  }

  /** Enables or disables `prefers-reduced-motion` sky time freeze cleanly. */
  setReducedMotion(reduced: boolean): void {
    this.#reducedMotion = Boolean(reduced);
  }

  /**
   * Reads the worker's render flags (called by the Renderer after mounting): `cylinder-light-sources`
   * lights closed cylinders from `RingSpec.lightSources` instead of the ring's light scheme.
   */
  setRenderFlags(flags: ReadonlySet<string>): void {
    this.#cylinderSourcesEnabled = flags.has(CYLINDER_LIGHT_SOURCES_FLAG);
  }

  /** True when `?flags=cylinder-light-sources` is on for this pass. */
  get cylinderLightSources(): boolean {
    return this.#cylinderSourcesEnabled;
  }

  /** Number of in-flight async background sky pipeline prewarm compilations currently pending. */
  get pendingSpecializedPipelineCount(): number {
    return this.#pendingPrewarm.size;
  }

  /** Resolves once all currently in-flight background sky pipeline prewarm compilations have settled. */
  async waitForPendingPipelines(): Promise<void> {
    while (this.#pendingPrewarm.size > 0) {
      await Promise.allSettled(Array.from(this.#pendingPrewarm));
    }
  }

  #flushRetired(): void {
    for (let i = 0; i < this.#retireTexPrev.length; i++) {
      safeDestroy(this.#retireTexPrev[i]);
    }
    this.#retireTexPrev.length = 0;
    for (let i = 0; i < this.#retireTexNow.length; i++) {
      const tex = this.#retireTexNow[i];
      if (tex) this.#retireTexPrev.push(tex);
    }
    this.#retireTexNow.length = 0;
  }

  #drainRetired(): void {
    for (let i = 0; i < this.#retireTexPrev.length; i++) safeDestroy(this.#retireTexPrev[i]);
    this.#retireTexPrev.length = 0;
    for (let i = 0; i < this.#retireTexNow.length; i++) safeDestroy(this.#retireTexNow[i]);
    this.#retireTexNow.length = 0;
  }

  #pipelineDesc(
    kind: SkyLightKindIndex,
    camInside: boolean,
    hasWall: boolean,
    hasAtmos: boolean,
    hasPlates: boolean,
    isCapped: boolean,
    cylMode: CylinderSourcesMode = 0,
  ): GPURenderPipelineDescriptor {
    const module = this.#shaderModule as GPUShaderModule;
    const layout = this.#pipelineLayout as GPUPipelineLayout;
    return {
      label: `sky (lightKind=${kind},in=${camInside ? 1 : 0},w=${hasWall ? 1 : 0},a=${hasAtmos ? 1 : 0},p=${hasPlates ? 1 : 0}${isCapped ? ',c=1' : ''}${cylMode !== 0 ? `,cyl=${cylMode}` : ''})`,
      layout,
      vertex: { module, entryPoint: 'vs' },
      fragment: {
        module,
        entryPoint: 'fs',
        constants: {
          SKY_LIGHT_KIND: kind,
          SKY_CAM_INSIDE: camInside ? 1 : 0,
          SKY_HAS_WALL: hasWall ? 1 : 0,
          SKY_HAS_ATMOS: hasAtmos ? 1 : 0,
          SKY_HAS_PLATES: hasPlates ? 1 : 0,
          ...(isCapped ? { SKY_IS_CAPPED: 1 } : {}),
          ...(cylMode !== 0 ? { SKY_CYL_SOURCES: cylMode } : {}),
        },
        targets: [{ format: SCENE_COLOR_FORMAT }],
      },
      depthStencil: {
        format: SCENE_DEPTH_FORMAT,
        depthWriteEnabled: false,
        depthCompare: 'equal',
      },
      primitive: { topology: 'triangle-list' },
    };
  }

  #getSpecializedPipeline(
    device: GPUDevice,
    kind: SkyLightKindIndex,
    camInside: boolean,
    hasWall: boolean,
    hasAtmos: boolean,
    hasPlates: boolean,
    isCapped: boolean,
    cylMode: CylinderSourcesMode,
  ): GPURenderPipeline {
    const effPlates = kind === 0 ? hasPlates : false;
    // The per-kind fast path holds only scheme-lit pipelines; cylinder-source variants are keyed below.
    if (
      cylMode === 0 &&
      camInside &&
      hasWall === this.#initHasWall &&
      hasAtmos === this.#initHasAtmos &&
      isCapped === this.#initIsCapped &&
      (kind !== 0 || effPlates === this.#initHasPlates)
    ) {
      let pipeline = this.#pipelines[kind];
      if (!pipeline) {
        pipeline = device.createRenderPipeline(
          this.#pipelineDesc(kind, true, hasWall, hasAtmos, effPlates, isCapped),
        );
        this.#pipelines[kind] = pipeline;
      }
      return pipeline;
    }
    const key =
      (kind & 3) |
      ((camInside ? 1 : 0) << 2) |
      ((hasWall ? 1 : 0) << 3) |
      ((hasAtmos ? 1 : 0) << 4) |
      ((effPlates ? 1 : 0) << 5) |
      ((isCapped ? 1 : 0) << 6) |
      (cylMode << 7);
    let pipeline = this.#specPipes.get(key);
    if (!pipeline) {
      pipeline = device.createRenderPipeline(
        this.#pipelineDesc(kind, camInside, hasWall, hasAtmos, effPlates, isCapped, cylMode),
      );
      this.#specPipes.set(key, pipeline);
    }
    return pipeline;
  }

  async #prewarmSecondary(device: GPUDevice, kind: SkyLightKindIndex, gen: number): Promise<void> {
    try {
      const desc = this.#pipelineDesc(
        kind,
        true,
        this.#initHasWall,
        this.#initHasAtmos,
        kind === 0 ? this.#initHasPlates : false,
        this.#initIsCapped,
      );
      const pipeline =
        typeof device.createRenderPipelineAsync === 'function'
          ? await device.createRenderPipelineAsync(desc)
          : device.createRenderPipeline(desc);
      if (gen === this.#compileGen && this.#device === device && this.#pipelines[kind] === null) {
        this.#pipelines[kind] = pipeline;
      }
    } catch (err) {
      if (gen === this.#compileGen && this.#device === device) {
        obs.error(err, { kind: 'render.pass', phase: 'prewarm', pass: 'sky' });
      }
    }
  }

  async init(device: GPUDevice, ring: RingSpec): Promise<void> {
    this.destroy();
    const gen = ++this.#compileGen;
    this.#initStartMs = performance.now();
    this.#firstFrameEmitted = false;
    this.#hasRealOverview = false;
    this.#pipelines = [null, null, null];
    this.#specPipes.clear();
    this.#pendingPrewarm.clear();
    this.#usingF16 = false;
    this.#lastUploadedBytes = 0;
    this.#hasUploadedUniforms = false;
    this.#initHasWall = true;
    this.#initHasAtmos = true;
    this.#initHasPlates = true;
    this.#initIsCapped = false;
    this.#device = device;
    try {
      this.#layout = device.createBindGroupLayout({
        label: 'sky',
        entries: [
          {
            binding: 0,
            visibility: GPU_STAGE_VERTEX | GPU_STAGE_FRAGMENT,
            buffer: { type: 'uniform' },
          },
          { binding: 1, visibility: GPU_STAGE_FRAGMENT, buffer: { type: 'uniform' } },
          { binding: 2, visibility: GPU_STAGE_FRAGMENT, texture: { sampleType: 'float' } },
          { binding: 3, visibility: GPU_STAGE_FRAGMENT, texture: { sampleType: 'float' } },
          { binding: 4, visibility: GPU_STAGE_FRAGMENT, sampler: { type: 'filtering' } },
        ],
      });
      let useF16 = typeof device.features?.has === 'function' && device.features.has('shader-f16');
      this.#shaderModule = device.createShaderModule({
        label: useF16 ? 'sky (f16)' : 'sky',
        code: useF16 ? SKY_SHADER_F16_WGSL : SKY_SHADER_WGSL,
      });
      this.#pipelineLayout = device.createPipelineLayout({ bindGroupLayouts: [this.#layout] });
      this.#paramsBuffer = device.createBuffer({
        label: 'sky uniforms',
        size: SKY_UNIFORM_BYTES,
        usage: GPU_BUF_UNIFORM | GPU_BUF_COPY_DST,
      });
      this.#sampler = device.createSampler({
        label: 'sky overview sampler',
        addressModeU: 'repeat',
        addressModeV: 'clamp-to-edge',
        magFilter: 'linear',
        minFilter: 'linear',
        mipmapFilter: 'linear',
      });
      // Upload the procedural stand-in overview immediately so texture transfer overlaps
      // active-scheme async pipeline compilation (#182).
      this.#uploadOverviewData(generateStandInOverview(ring));

      // Runs after the opaque passes (SKY_PASS_ORDER > PASS_ORDER.groundcover) with equal depth at z = 0.0 and
      // writes no depth, so hardware early-Z skips 100% of foreground-terrain pixels.
      // Compile ONLY the active ring's lighting scheme on the boot critical path, then pre-warm
      // the remaining two schemes asynchronously in the background (#182).
      const primaryKind = skyLightKindForRing(ring);
      this.#initHasWall = finiteNonNeg(ring.rimWallHeightM, 0) > 0 || isCappedCylinder(ring);
      this.#initHasAtmos = skyVerticalTau(ring) > 0;
      this.#initHasPlates =
        ring.light.kind !== 'squares' ||
        (finiteNonNeg(ring.light.plates.count, 0) > 0 &&
          finiteNonNeg(ring.light.plates.plateRadiusM, 0) > 0);
      this.#initIsCapped = isCappedCylinder(ring);
      const compilePrimary = async (): Promise<GPURenderPipeline> => {
        const primaryDesc = this.#pipelineDesc(
          primaryKind,
          true,
          this.#initHasWall,
          this.#initHasAtmos,
          primaryKind === 0 ? this.#initHasPlates : false,
          this.#initIsCapped,
        );
        return typeof device.createRenderPipelineAsync === 'function'
          ? await device.createRenderPipelineAsync(primaryDesc)
          : device.createRenderPipeline(primaryDesc);
      };
      let primaryPipeline: GPURenderPipeline;
      try {
        primaryPipeline = await compilePrimary();
      } catch (err) {
        if (!useF16 || gen !== this.#compileGen || this.#device !== device) throw err;
        useF16 = false;
        this.#shaderModule = device.createShaderModule({
          label: 'sky',
          code: SKY_SHADER_WGSL,
        });
        primaryPipeline = await compilePrimary();
      }
      if (gen !== this.#compileGen || this.#device !== device) return;
      this.#pipelines[primaryKind] = primaryPipeline;
      this.#usingF16 = useF16;
      this.#pipelineReadyMs = performance.now();

      for (const kind of ALL_SKY_LIGHT_KINDS) {
        if (kind !== primaryKind) {
          const p = this.#prewarmSecondary(device, kind, gen).finally(() => {
            this.#pendingPrewarm.delete(p);
          });
          this.#pendingPrewarm.add(p);
        }
      }
    } catch (err) {
      if (gen === this.#compileGen) this.destroy();
      throw err;
    }
  }

  setRing(ring: RingSpec): void {
    if (!this.#device) return;
    this.#hasRealOverview = false;
    // Generate a ring-seeded procedural stand-in immediately; worldgen-overview replaces it
    // via uploadOverview() once overview jobs finish.
    this.#uploadOverviewData(generateStandInOverview(ring));
  }

  /**
   * Uploads a whole OverviewData map or a row band `[rows[0], rows[1])` to the sky pass's
   * albedo (`rgba8unorm`, mipmapped) and heights (`r16float`) textures.
   */
  uploadOverview(data: OverviewData): void {
    if (this.#uploadOverviewData(data)) {
      this.#hasRealOverview = true;
    }
  }

  /**
   * Patches individual RGB overview texels (preserving alpha) via `1x1` `writeTexture` calls
   * and updates only their ancestor mip texels without rebuilding the full mip chain (#5202).
   * Returns `false` when the pass is not ready or the overview was horizontally downsampled,
   * allowing the caller to fall back to `uploadOverview(band)`.
   */
  patchOverview(patches: readonly OverviewTexelPatch[]): boolean {
    const device = this.#device;
    const albedoTex = this.#albedoTex;
    const shadow = this.#albedoShadow;
    if (
      !device ||
      !albedoTex ||
      !shadow ||
      !Array.isArray(patches) ||
      this.#overviewWidth <= 0 ||
      this.#overviewHeight <= 0 ||
      this.#sourceOverviewWidth !== this.#overviewWidth
    ) {
      return false;
    }
    if (patches.length === 0) return true;
    const expectedMips = overviewMipCount(this.#overviewWidth, this.#overviewHeight) - 1;
    if (this.#albedoMips.length !== expectedMips) {
      this.#albedoMips = buildAlbedoMipLevels(shadow, this.#overviewWidth, this.#overviewHeight);
    }
    writeOverviewTexelPatches(
      device.queue,
      albedoTex,
      shadow,
      this.#albedoMips,
      this.#overviewWidth,
      this.#overviewHeight,
      patches,
    );
    return true;
  }

  #uploadOverviewData(data: OverviewData): boolean {
    const device = this.#device;
    if (!device) return false;
    const maxDim = device.limits.maxTextureDimension2D;
    const band = prepareOverviewBand(data, maxDim);
    if (band.rowCount <= 0) return false;

    const resized =
      !this.#albedoTex ||
      !this.#heightsTex ||
      this.#overviewWidth !== band.width ||
      this.#overviewHeight !== band.height;

    if (resized) {
      const mips = overviewMipCount(band.width, band.height);
      const nextAlbedoTex = device.createTexture({
        label: 'sky overview albedo',
        size: { width: band.width, height: band.height },
        mipLevelCount: mips,
        format: 'rgba8unorm',
        usage: GPU_TEX_BINDING | GPU_TEX_COPY_DST,
      });
      let nextHeightsTex: GPUTexture | undefined;
      let nextAlbedoView: GPUTextureView;
      let nextHeightsView: GPUTextureView;
      let nextShadow: Uint8Array;
      try {
        nextHeightsTex = device.createTexture({
          label: 'sky overview heights',
          size: { width: band.width, height: band.height },
          format: 'r16float',
          usage: GPU_TEX_BINDING | GPU_TEX_COPY_DST,
        });
        nextAlbedoView = nextAlbedoTex.createView();
        nextHeightsView = nextHeightsTex.createView();
        nextShadow = new Uint8Array(band.width * band.height * 4);
      } catch (err) {
        safeDestroy(nextHeightsTex);
        safeDestroy(nextAlbedoTex);
        throw err;
      }
      const prevAlbedo = this.#albedoTex;
      const prevHeights = this.#heightsTex;
      this.#albedoTex = nextAlbedoTex;
      this.#heightsTex = nextHeightsTex;
      this.#albedoView = nextAlbedoView;
      this.#heightsView = nextHeightsView;
      this.#overviewWidth = band.width;
      this.#overviewHeight = band.height;
      this.#overviewMaxMip = mips - 1;
      this.#albedoShadow = nextShadow;
      // Force bind group rebuild next encode and defer destruction across 2 frames so an in-flight
      // encoder referencing the previous overview textures remains valid.
      this.#bindGroup = null;
      this.#boundFrameUniforms = null;
      if (prevAlbedo) this.#retireTexNow.push(prevAlbedo);
      if (prevHeights) this.#retireTexNow.push(prevHeights);
    }

    const albedoTex = this.#albedoTex;
    const heightsTex = this.#heightsTex;
    const shadow = this.#albedoShadow;
    if (!albedoTex || !heightsTex || !shadow) return false;

    // Upload mip 0 for this row band and mirror into CPU shadow for mip regeneration.
    device.queue.writeTexture(
      { texture: albedoTex, mipLevel: 0, origin: { x: 0, y: band.rowStart } },
      band.albedo as Uint8Array<ArrayBuffer>,
      { bytesPerRow: band.width * 4, rowsPerImage: band.rowCount },
      { width: band.width, height: band.rowCount },
    );
    shadow.set(band.albedo, band.rowStart * band.width * 4);

    // Regenerate mip chain for shimmer-free hairline arch sampling.
    const mips = buildAlbedoMipLevels(shadow, band.width, band.height);
    this.#albedoMips = mips;
    this.#sourceOverviewWidth = Number.isFinite(data.width) ? Math.floor(data.width) : band.width;
    for (let i = 0; i < mips.length; i++) {
      const m = mips[i];
      if (!m) continue;
      device.queue.writeTexture(
        { texture: albedoTex, mipLevel: i + 1 },
        m.data as Uint8Array<ArrayBuffer>,
        { bytesPerRow: m.width * 4, rowsPerImage: m.height },
        { width: m.width, height: m.height },
      );
    }

    // Upload heights row band as filterable r16float.
    device.queue.writeTexture(
      { texture: heightsTex, origin: { x: 0, y: band.rowStart } },
      band.heightsF16 as Uint16Array<ArrayBuffer>,
      { bytesPerRow: band.width * 2, rowsPerImage: band.rowCount },
      { width: band.width, height: band.rowCount },
    );
    return true;
  }

  encode(ctx: FrameContext): void {
    const device = this.#device;
    const layout = this.#layout;
    const paramsBuffer = this.#paramsBuffer;
    const sampler = this.#sampler;
    const albedoView = this.#albedoView;
    const heightsView = this.#heightsView;
    if (
      !device ||
      !this.#shaderModule ||
      !this.#pipelineLayout ||
      !layout ||
      !paramsBuffer ||
      !sampler ||
      !albedoView ||
      !heightsView
    ) {
      return;
    }

    this.#flushRetired();
    const ring = ctx.ring;
    const rawTimeS = ctx.timeS ?? ctx.view.timeS;
    if (
      !ring ||
      !(ring.radiusM > 0) ||
      !Number.isFinite(ring.radiusM) ||
      !(ring.widthM > 0) ||
      !Number.isFinite(ring.widthM) ||
      !(ring.circumferenceM > 0) ||
      !Number.isFinite(ring.circumferenceM) ||
      !Number.isFinite(rawTimeS) ||
      !Number.isFinite(ctx.view.ts0) ||
      !Number.isFinite(ctx.view.s) ||
      !Number.isFinite(ctx.view.u) ||
      !Number.isFinite(ctx.view.h)
    ) {
      this.#lastUploadedBytes = 0;
      return;
    }
    const timeS = this.#reducedMotion ? 0 : rawTimeS;

    if (!this.#bindGroup || this.#boundFrameUniforms !== ctx.frameUniforms) {
      this.#bindGroup = device.createBindGroup({
        label: 'sky',
        layout,
        entries: [
          { binding: 0, resource: { buffer: ctx.frameUniforms } },
          { binding: 1, resource: { buffer: paramsBuffer } },
          { binding: 2, resource: albedoView },
          { binding: 3, resource: heightsView },
          { binding: 4, resource: sampler },
        ],
      });
      this.#boundFrameUniforms = ctx.frameUniforms;
    }

    // Precision rule 5: compute all dimensionless camera ratios in float64 on CPU (zero allocations).
    // Clamp below-datum basin cameras (valleys, ocean floors, wading) just above datum so the
    // analytic cylinder does not treat them as outside the ring's exterior hull (#793).
    const skyH = clampSkyBasinHeightM(ring, ctx.view.u, ctx.view.h);
    const verticalTau = skyVerticalTau(ring);
    const d = this.#uniformData;
    writeSkyCameraUniforms(
      ring,
      ctx.view.ts0,
      ctx.view.s,
      ctx.view.u,
      skyH,
      timeS,
      verticalTau,
      d,
      0,
    );
    d[16] = this.#overviewWidth;
    d[17] = this.#overviewHeight;
    d[18] = this.#overviewMaxMip;
    d[19] = Object.hasOwn(CONDITION_SCORE, ring.condition) ? CONDITION_SCORE[ring.condition] : 1;

    const inertialAngleRad = finiteOr(d[15], 0);
    d[20] = Math.cos(inertialAngleRad);
    d[21] = Math.sin(inertialAngleRad);
    d[22] = 1 / Math.max(this.#overviewWidth, 1);
    d[23] = 1 / Math.max(this.#overviewHeight, 1);

    const fb = this.#fallbackLight;
    packSkyLightBlock(ring, timeS, fb);

    // Hoist camera-local illumination, star vectors, warmth, and glare constants onto CPU once per frame.
    const halfW = 0.5 * ring.widthM;
    const camUClamped = clamp(ctx.view.u, -halfW, halfW);
    const localLight = this.#localLight;
    lightAtInto(ring, absS(ctx.view), camUClamped, timeS, localLight);

    // Closed cylinders under ?flags=cylinder-light-sources: surface and sky light from the sources.
    const cylMode = cylinderSourcesModeFor(this.#cylinderSourcesEnabled, ring, ctx.quality);
    const cylSources = cylMode !== 0 ? ring.lightSources : undefined;
    const cylLight =
      cylSources !== undefined
        ? cylinderSkyLightAt(
            cylSources,
            ring.radiusM,
            floorMod(absS(ctx.view) / ring.circumferenceM, 1),
            timeS,
            this.#cylLight,
          )
        : undefined;

    const lightKind = finiteOr(fb[0], 0);
    const rawAlpha = finiteNonNeg(fb[1], 0);
    const fallbackAlpha = finiteNonNeg(ring.star.angularRadiusRad, 0.00465);
    const starAlpha = Math.max(rawAlpha > 0 ? rawAlpha : fallbackAlpha, 1e-5);
    const rawCol = ring.star.colorRGB;
    const cR = finiteNonNeg(rawCol[0], 0);
    const cG = finiteNonNeg(rawCol[1], 0);
    const cB = finiteNonNeg(rawCol[2], 0);
    const colMag = Math.hypot(cR, cG, cB);
    const validStarCol = Number.isFinite(colMag) && colMag > 1e-3 && colMag < 1e12;
    const starR = validStarCol ? cR : 1.0;
    const starG = validStarCol ? cG : 0.92;
    const starB = validStarCol ? cB : 0.85;

    const camSNorm = finiteOr(d[0], 0);
    const rc = finiteOr(d[2], 1);
    const u0OverR = finiteOr(d[7], 0);
    const sunVis = clamp(finiteOr(localLight.sunVisible, 0), 0, 1);
    const skyLight = finiteNonNeg(localLight.skyLight, 0);
    const sunDirX = finiteOr(localLight.sunDirLocal[0], 0);
    const sunDirY = finiteOr(localLight.sunDirLocal[1], 0);
    const sunDirZ = finiteOr(localLight.sunDirLocal[2], 1);

    let starAxisX = 0;
    let starAxisY = 0;
    let starAxisZ = 1;
    let starDist = 1;
    let effAlpha = starAlpha;
    let coneEdge = 0.08;
    let warmth = 0;
    let auxY = 0;
    let auxZ = 0;
    let auxW = 0;

    if (lightKind < 0.5) {
      const sy = -u0OverR;
      const sz = rc;
      starDist = Math.hypot(sy, sz);
      const invD = 1 / Math.max(starDist, 1e-5);
      starAxisY = sy * invD;
      starAxisZ = sz * invD;
      effAlpha = clamp(starAlpha / Math.max(starDist, 0.05), 1e-5, 0.45);
      coneEdge = Math.max(effAlpha * 130, 0.08);
      const eclipseAmt = 1 - sunVis;
      const penumbra = 4 * sunVis * eclipseAmt;
      auxY = eclipseAmt;
      auxZ = penumbra;
      warmth = penumbra * 0.75;
    } else if (lightKind < 1.5) {
      const invD = 1 / Math.max(Math.hypot(sunDirX, sunDirY, sunDirZ), 1e-5);
      starAxisX = sunDirX * invD;
      starAxisY = sunDirY * invD;
      starAxisZ = sunDirZ * invD;
      const sunUp = smoothstep(-0.04, 0.06, starAxisZ);
      const lowWarm = 1 - smoothstep(0, 0.3, starAxisZ);
      warmth = lowWarm * smoothstep(-0.18, 0.04, starAxisZ);
      coneEdge = Math.max(starAlpha * 18, 0.08);
      auxY = sunUp;
      auxZ = Math.max(sunVis, 0.18 * sunUp);
      auxW = lowWarm;
    } else {
      const artKind = finiteOr(fb[4], 0);
      const dayPhase = finiteOr(fb[5], 0);
      const q = finiteNonNeg(fb[7], 0);
      const globalFlicker = finiteOr(fb[8], 1);
      const segCountF = Math.max(finiteOr(fb[9], 1), 1);
      const deadMaskF = finiteNonNeg(fb[10], 0);
      const dimMaskF = finiteNonNeg(fb[11], 0);
      const dimGain = finiteOr(fb[12], 1);
      if (artKind < 0.5) {
        const cycle = smoothstep(-0.35, 0.45, -Math.cos(TWO_PI * dayPhase));
        const masterBright = clamp(cycle * globalFlicker, 0, 1);
        const duskFrac = 4 * cycle * (1 - cycle);
        warmth = duskFrac * 0.55 * smoothstep(0, 0.05, masterBright);
        auxZ = masterBright;
        auxW = duskFrac;
      } else {
        const rawFrac = dayPhase - camSNorm;
        const localFrac = rawFrac - Math.floor(rawFrac);
        const delta = (localFrac - 0.5) * TWO_PI;
        const tx = q * Math.sin(delta);
        const ty = -u0OverR;
        const tz = rc - q * Math.cos(delta);
        starDist = Math.hypot(tx, ty, tz);
        const invD = 1 / Math.max(starDist, 1e-5);
        starAxisX = tx * invD;
        starAxisY = ty * invD;
        starAxisZ = tz * invD;
        const beam = smoothstep(-0.15, 0.65, Math.cos(delta));
        const sunSNorm = dayPhase + 0.5;
        const rawRailHealth = skyArtSegHealthCpu(sunSNorm, segCountF, deadMaskF, dimMaskF, dimGain);
        const railHealth = 0.08 + 0.92 * rawRailHealth;
        const sunPower = clamp(beam * railHealth * globalFlicker, 0, 1);
        const lowAngle = 1 - smoothstep(0.15, 0.75, Math.max(starAxisZ, 0));
        warmth = clamp(
          (lowAngle * 0.5 + (1 - rawRailHealth) * 0.45) * smoothstep(0, 0.25, sunPower),
          0,
          0.85,
        );
        effAlpha = clamp((starAlpha * 1.6) / Math.max(starDist, 0.08), 0.0045, 0.11);
        coneEdge = Math.max(effAlpha * 18, 0.08);
        auxZ = sunPower;
        auxW = rawRailHealth;
      }
    }

    // The star's position, disc and glare stay on the ring's scheme; the light it casts on the
    // camera's surroundings comes from the cylinder sources when they are on.
    const surfaceSkyLight = cylLight ? cylLight.skyLight : skyLight;
    const surfaceWarmth = cylLight ? cylLight.warmth : warmth;
    d[24] = cylLight ? cylLight.sunDirLocal[0] : sunDirX;
    d[25] = cylLight ? cylLight.sunDirLocal[1] : sunDirY;
    d[26] = cylLight ? cylLight.sunDirLocal[2] : sunDirZ;
    d[27] = cylLight ? cylLight.sunVisible : sunVis;
    d[28] = surfaceSkyLight;
    d[29] = clamp(surfaceWarmth, 0, 1);
    d[30] = this.#reducedMotion ? -1 : lightKind;
    d[31] = starAlpha;
    d[32] = finiteOr(starAxisX, 0);
    d[33] = finiteOr(starAxisY, 0);
    d[34] = finiteOr(starAxisZ, 1);
    d[35] = finiteOr(starDist, 1);
    d[36] = starR;
    d[37] = starG;
    d[38] = starB;
    d[39] = finiteOr(coneEdge, 0.08);
    d[40] = finiteOr(effAlpha, starAlpha);
    d[41] = finiteOr(auxY, 0);
    d[42] = finiteOr(auxZ, 0);
    d[43] = finiteOr(auxW, 0);

    for (let i = 0; i < 16; i++) d[44 + i] = finiteOr(fb[i], 0);

    // Precomputed per-frame atmosphere & glare constants matching SKY_ATMOS_WGSL (zero per-pixel work).
    const tintR = finiteNonNeg(ring.atmosphere.tintRGB[0], 0);
    const tintG = finiteNonNeg(ring.atmosphere.tintRGB[1], 0);
    const tintB = finiteNonNeg(ring.atmosphere.tintRGB[2], 0);
    const zenR = tintR * 0.78;
    const zenG = tintG * 0.86;
    const zenB = tintB * 0.94;
    const horR = 0.72 * 0.75 + tintR * 0.25;
    const horG = 0.82 * 0.75 + tintG * 0.25;
    const horB = 0.96 * 0.75 + tintB * 0.25;
    const airOverR = finiteNonNeg(d[9], 0);
    const effVerticalTau = finiteNonNeg(d[11], 0);
    const tauPerR = airOverR > 0 && effVerticalTau > 0 ? effVerticalTau / airOverR : 0;
    const clampedWarmth = clamp(surfaceWarmth, 0, 1);
    const skyLightScale = surfaceSkyLight * 1.45;
    const cosConeEdge = Math.cos(Math.min(Math.PI, coneEdge + 0.06));
    const coreAlpha = lightKind < 0.5 ? effAlpha : lightKind < 1.5 ? starAlpha : effAlpha;
    const coreCoeff = lightKind < 0.5 ? 24 : lightKind < 1.5 ? 28 : 24;
    const invStarCoreDenom = 1 / Math.max(coreAlpha * coreAlpha * coreCoeff, 1e-12);

    d[60] = zenR;
    d[61] = zenG;
    d[62] = zenB;
    d[63] = finiteNonNeg(tauPerR, 0);
    d[64] = horR - zenR;
    d[65] = horG - zenG;
    d[66] = horB - zenB;
    d[67] = clampedWarmth * 0.82;
    d[68] = starR * skyLightScale;
    d[69] = starG * skyLightScale;
    d[70] = starB * skyLightScale;
    d[71] = cosConeEdge;
    d[72] = tintR * 0.008;
    d[73] = tintG * 0.011;
    d[74] = tintB * 0.016;
    d[75] = finiteNonNeg(invStarCoreDenom, 1);
    if (cylSources !== undefined) {
      const dropped = packCylinderSourceUniforms(
        cylSources,
        ring.radiusM,
        timeS,
        d,
        SKY_CYL_SOURCES_OFFSET,
      );
      reportCylinderSourcesOverCap(ring, dropped, this.name);
    }

    // Scheme-lit pipelines never read the cylinder rows, so they upload exactly the 304 bytes they
    // always did; a change of mode re-uploads.
    const uploadFloats = cylMode !== 0 ? SKY_UNIFORM_FLOATS : SKY_CYL_SOURCES_OFFSET;
    const prevU = this.#lastUploadedUniforms;
    let uniformsDirty = !this.#hasUploadedUniforms || cylMode !== this.#lastUploadedCylMode;
    if (!uniformsDirty) {
      for (let i = 0; i < uploadFloats; i++) {
        if (d[i] !== prevU[i]) {
          uniformsDirty = true;
          break;
        }
      }
    }
    if (uniformsDirty) {
      prevU.set(d);
      this.#hasUploadedUniforms = true;
      this.#lastUploadedCylMode = cylMode;
      device.queue.writeBuffer(paramsBuffer, 0, d.buffer, d.byteOffset, uploadFloats * 4);
      this.#lastUploadedBytes = uploadFloats * 4;
    } else {
      this.#lastUploadedBytes = 0;
    }

    const kindIdx: SkyLightKindIndex = lightKind < 0.5 ? 0 : lightKind < 1.5 ? 1 : 2;
    const eh = finiteOr(d[1], 0);
    const cCyl = finiteOr(d[3], 0);
    const halfWOverR = finiteNonNeg(d[4], 0);
    const u0Norm = finiteOr(d[6], 0);
    const wallOverR = finiteOr(d[8], 0);
    const isCapped = wallOverR < -0.5;
    const baseHasWall = wallOverR > 0 || isCapped;
    const hasAtmos = finiteNonNeg(d[63], 0) > 0;
    const platePOverR = finiteNonNeg(d[49], 0);
    const baseHasPlates = kindIdx === 0 && finiteNonNeg(d[48], 0) > 0 && platePOverR > 0;
    const camInside =
      cCyl > 0 && Math.abs(u0Norm) <= 1 && (!hasAtmos || (eh >= 0 && eh < airOverR));

    const hifiCtx = ctx as HifiFrameContext;
    const targetW = hifiCtx.targets?.internalWidth;
    const targetH = hifiCtx.targets?.internalHeight;
    const effW =
      typeof targetW === 'number' && Number.isFinite(targetW) && targetW >= 1 ? targetW : ctx.width;
    const effH =
      typeof targetH === 'number' && Number.isFinite(targetH) && targetH >= 1
        ? targetH
        : ctx.height;

    let hasWall = baseHasWall;
    let hasPlates = baseHasPlates;
    if ((baseHasWall && !isCapped) || baseHasPlates) {
      const visMask = skyFrustumVisibilityMask(
        ctx.view.yaw,
        ctx.view.pitch,
        ctx.view.fovRad,
        effW,
        effH,
        camInside,
        isCapped,
        rc,
        cCyl,
        u0Norm,
        u0OverR,
        halfWOverR,
        wallOverR,
        platePOverR,
        starAlpha,
      );
      if (baseHasWall && !isCapped && (visMask & SKY_FRUSTUM_WALL_BIT) === 0) {
        hasWall = false;
      }
      if (baseHasPlates && (visMask & SKY_FRUSTUM_PLATES_BIT) === 0) {
        hasPlates = false;
      }
    }

    const pipeline = this.#getSpecializedPipeline(
      device,
      kindIdx,
      camInside,
      hasWall,
      hasAtmos,
      hasPlates,
      isCapped,
      cylMode,
    );
    // Coalesce into the open depth-attached TBDR pass (e.g. TerrainPass / opaque stack, #1219).
    const shared = hifiCtx.sharedColorPass;
    if (shared?.hasDepth) {
      applySharedColorViewport(shared.encoder, targetW, targetH, ctx.width, ctx.height);
      shared.encoder.setPipeline(pipeline);
      shared.encoder.setBindGroup(0, this.#bindGroup);
      shared.encoder.draw(3);
    } else {
      let pass: GPURenderPassEncoder | null = null;
      try {
        this.#color.view = ctx.colorView;
        this.#depth.view = ctx.depthView;
        pass = ctx.encoder.beginRenderPass(this.#passDesc);
        applySharedColorViewport(pass, targetW, targetH, ctx.width, ctx.height);
        pass.setPipeline(pipeline);
        pass.setBindGroup(0, this.#bindGroup);
        pass.draw(3);
      } finally {
        try {
          pass?.end();
        } finally {
          const none = undefined as unknown as GPUTextureView;
          this.#color.view = none;
          this.#depth.view = none;
        }
      }
    }

    if (!this.#firstFrameEmitted) {
      this.#firstFrameEmitted = true;
      const nowMs = performance.now();
      obs.event('boot.sky_first_frame_ms', {
        ms: Math.round(nowMs),
        initMs: Math.round(nowMs - this.#initStartMs),
        pipelineMs: Math.round(this.#pipelineReadyMs - this.#initStartMs),
        lightKind: kindIdx,
        overviewReady: this.#hasRealOverview,
      });
    }
  }

  destroy(): void {
    this.#compileGen++;
    const paramsBuffer = this.#paramsBuffer;
    const albedoTex = this.#albedoTex;
    const heightsTex = this.#heightsTex;
    this.#paramsBuffer = null;
    this.#albedoTex = null;
    this.#heightsTex = null;
    this.#albedoView = null;
    this.#heightsView = null;
    this.#color.view = undefined as unknown as GPUTextureView;
    this.#depth.view = undefined as unknown as GPUTextureView;
    this.#sampler = null;
    this.#shaderModule = null;
    this.#pipelineLayout = null;
    this.#pipelines = [null, null, null];
    this.#specPipes.clear();
    this.#pendingPrewarm.clear();
    this.#usingF16 = false;
    this.#lastUploadedBytes = 0;
    this.#hasUploadedUniforms = false;
    this.#initHasWall = true;
    this.#initHasAtmos = true;
    this.#initHasPlates = true;
    this.#initIsCapped = false;
    this.#firstFrameEmitted = false;
    this.#hasRealOverview = false;
    this.#overviewWidth = 0;
    this.#overviewHeight = 0;
    this.#overviewMaxMip = 0;
    this.#sourceOverviewWidth = 0;
    this.#layout = null;
    this.#bindGroup = null;
    this.#boundFrameUniforms = null;
    this.#albedoShadow = null;
    this.#albedoMips = [];
    this.#device = null;
    this.#drainRetired();
    safeDestroy(paramsBuffer);
    safeDestroy(albedoTex);
    safeDestroy(heightsTex);
  }
}

export function createSkyPass(opts?: SkyPassOptions): SkyPass {
  return new SkyPass(opts);
}

const factory: RenderPassFactory = () => createSkyPass();
export default factory;

// Re-export PASS_ORDER reference check invariant for callers inspecting default order.
export { PASS_ORDER };
