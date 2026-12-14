// M1.5 SkyPass (`hifi-sky-pass.ts`, order `SKY_PASS_ORDER`):
// Draws analytic ring arch (with arch's own thin air & `archBrightness` dial), rim walls,
// star & starfield, composited with the Hillaire multi-scattering `SkyViewLUT` built by
// `AtmosphereHifiPass` (order 20), guaranteeing zero terrain/sky horizon seam.
import {
  absS,
  FRAME_UNIFORMS_WGSL,
  type FrameContext,
  floorMod,
  type OverviewData,
  type RenderPass,
  type RingSpec,
} from '@arcward/core';
import { createLightSample, lightAtInto } from '@arcward/light';
import { applySharedColorViewport, type HifiFrameContext } from '../frame/hifi-hooks.ts';
import { SCENE_COLOR_FORMAT, SCENE_DEPTH_FORMAT } from '../frame/targets.ts';
import { SKY_ARTIFICIAL_WGSL } from '../sky/artificial/index.ts';
import { SKY_ATMOS_WGSL, skyVerticalTau } from '../sky/atmosphere.ts';
import {
  CYLINDER_LIGHT_SOURCES_FLAG,
  CYLINDER_PRECOMPUTED_FLOATS,
  CYLINDER_SOURCE_UNIFORM_FLOATS,
  CYLINDER_SOURCES_SKY_WGSL,
  type CylinderSourcesMode,
  createCylinderSkyLight,
  cylinderSkyLightAt,
  cylinderSourcesModeFor,
  packCylinderSourcePrecomputed,
  packCylinderSourceUniforms,
  reportCylinderSourcesOverCap,
} from '../sky/cylinder-sources.ts';
import {
  clampSkyBasinHeightM,
  makeSkyCameraSetup,
  ringAirThicknessM,
  SKY_PASS_ORDER,
  writeSkyCameraUniforms,
} from '../sky/geometry.ts';
import { packSkyLightBlock, SKY_LIGHT_WGSL } from '../sky/light-compat.ts';
import { SKY_ENDCAP_WGSL, windowBandPairCount } from '../sky/oneill.ts';
import {
  buildAlbedoMipLevels,
  generateStandInOverview,
  type OverviewAlbedoMipLevel,
  type OverviewTexelPatch,
  overviewMipCount,
  prepareOverviewBand,
  writeOverviewTexelPatches,
} from '../sky/overview.ts';
import commonWgsl from './common.wgsl?raw';
import hifiSkyBodyWgsl from './hifi-sky.wgsl?raw';
import { type HifiAtmosphereSource, HifiPrepareResolver } from './prepare-lookup.ts';
import { DeferredTextureRetirer } from './retire.ts';
import { hifiPrecisionHeaderWgsl } from './wgsl-precision.ts';

/** Builds the order-500 hi-fi sky shader with `f16` or `f32` precision aliases. */
export function buildHifiSkyShaderWgsl(useF16 = false): string {
  return `${hifiPrecisionHeaderWgsl(useF16)}\n${FRAME_UNIFORMS_WGSL}\n${SKY_LIGHT_WGSL}\n${SKY_ATMOS_WGSL}\n${SKY_ARTIFICIAL_WGSL}\n${SKY_ENDCAP_WGSL}\n${CYLINDER_SOURCES_SKY_WGSL}\n${commonWgsl}\n${hifiSkyBodyWgsl}`;
}

export const HIFI_SKY_SHADER_WGSL = buildHifiSkyShaderWgsl(false);

// The same order as the M1 sky pass this one stands in for: after every opaque pass, so
// early-Z skips the pixels they cover, and not equal to any of their orders (#338).
const HIFI_SKY_PASS_ORDER = SKY_PASS_ORDER;
// 12 vec4s + 4 vec4s fallback (256 bytes) + 3 vec4s cylinder sources + 2 vec4s precomputed = 336 bytes.
const HIFI_SKY_CYL_SOURCES_OFFSET = 64;
const HIFI_SKY_UNIFORM_FLOATS =
  HIFI_SKY_CYL_SOURCES_OFFSET + CYLINDER_SOURCE_UNIFORM_FLOATS + CYLINDER_PRECOMPUTED_FLOATS;
const HIFI_SKY_UNIFORM_BYTES = HIFI_SKY_UNIFORM_FLOATS * 4;
/** Pipeline variants: 36 scheme-lit (see `#slot`) times 3 cylinder-source modes. */
const HIFI_SKY_PIPELINE_SLOTS = 36 * 3;

// Numeric WebGPU bitflag fallbacks so headless Node environments without DOM GPU globals work cleanly.
const GPU_STAGE_VERTEX = typeof GPUShaderStage !== 'undefined' ? GPUShaderStage.VERTEX : 0x01;
const GPU_STAGE_FRAGMENT = typeof GPUShaderStage !== 'undefined' ? GPUShaderStage.FRAGMENT : 0x02;
const GPU_BUF_COPY_DST = typeof GPUBufferUsage !== 'undefined' ? GPUBufferUsage.COPY_DST : 0x08;
const GPU_BUF_UNIFORM = typeof GPUBufferUsage !== 'undefined' ? GPUBufferUsage.UNIFORM : 0x40;
const GPU_TEX_COPY_DST = typeof GPUTextureUsage !== 'undefined' ? GPUTextureUsage.COPY_DST : 0x02;
const GPU_TEX_BINDING =
  typeof GPUTextureUsage !== 'undefined' ? GPUTextureUsage.TEXTURE_BINDING : 0x04;

const CONDITION_SCORE: Record<RingSpec['condition'], number> = {
  pristine: 1,
  weathered: 0.85,
  failing: 0.5,
  wrecked: 0.2,
};

function safeDestroy(resource: { destroy(): void } | null | undefined): void {
  if (!resource) return;
  try {
    resource.destroy();
  } catch {
    // Ignore secondary GPU teardown errors (e.g., lost device).
  }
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

/**
 * Conservative `[0, 1]` atmospheric cover factor packed into `sky.hifi.w` (float32-rounded so CPU
 * pipeline selection and WGSL smooth fades agree bit-for-bit). Drops smoothly to `0` in thin
 * atmospheres, under dim stars, toward upper scale heights (well below `airM`), and approaching
 * rim wall edges so stars never pop or disappear prematurely when scattering is too weak.
 */
export function computeHifiSkyStarCover(
  insideAir: boolean,
  skyLightF32: number,
  density: number,
  verticalTau: number,
  starLuminositySun: number,
  heightM: number,
  airThicknessM: number,
  absU0NormF32: number,
): number {
  if (!insideAir || airThicknessM <= 0) return 0;
  const densityCover = smoothstep(0.45, 0.85, density);
  const tauCover = smoothstep(0.06, 0.12, verticalTau);
  const lumCover = smoothstep(0.35, 0.75, starLuminositySun);
  const scaleHeightM = Math.max(1000, airThicknessM * 0.28);
  const altCover = smoothstep(0.35, 0.7, Math.exp(-Math.max(0, heightM) / scaleHeightM));
  const rimCover = 1 - smoothstep(0.96, 1.0, absU0NormF32);
  return Math.fround(
    clamp(skyLightF32, 0, 1) * densityCover * tauCover * lumCover * altCover * rimCover,
  );
}

const STAR_MODE_0_COVER_F32 = Math.fround(0.85);
const STAR_MODE_1_COVER_F32 = Math.fround(0.22);

/**
 * Picks the `HSKY_STAR_MODE` specialization strictly at points where the matching WGSL fade in
 * `hskyStarfieldVisible` has already reached `0` (`nightFade2 = 0` at `0.22`, `dayFade1 = 0` at `0.85`).
 */
export function selectHifiSkyStarMode(starCoverF32: number): 0 | 1 | 2 {
  return starCoverF32 >= STAR_MODE_0_COVER_F32 ? 0 : starCoverF32 >= STAR_MODE_1_COVER_F32 ? 1 : 2;
}

export class HifiSkyPass implements RenderPass {
  readonly name = 'hifi-sky';
  readonly order = HIFI_SKY_PASS_ORDER;

  readonly #prepare: HifiPrepareResolver;
  #device: GPUDevice | null = null;
  #initToken = 0;
  #shaderModule: GPUShaderModule | null = null;
  #pipelineLayout: GPUPipelineLayout | null = null;
  // Specialized single-draw pipelines indexed by
  // `(((lightKind * 3 + starMode) * 2 + (insideAir ? 1 : 0)) * 2 + (isCapped ? 1 : 0)) * 3 + cylMode`.
  // `lightKind` in {0: squares, 1: orbital, 2: artificial}; `starMode` in {0: day/off, 1: twilight
  // bright layer, 2: night/exosphere/vacuum full two-layer starfield + galactic dust band}.
  readonly #pipelines: (GPURenderPipeline | null)[] = new Array<GPURenderPipeline | null>(
    HIFI_SKY_PIPELINE_SLOTS,
  ).fill(null);
  readonly #cylSpecPipelines = new Map<string, GPURenderPipeline>();
  #layout: GPUBindGroupLayout | null = null;
  #paramsBuffer: GPUBuffer | null = null;
  #overviewSampler: GPUSampler | null = null;
  #albedoTex: GPUTexture | null = null;
  #heightsTex: GPUTexture | null = null;
  #albedoView: GPUTextureView | null = null;
  #heightsView: GPUTextureView | null = null;
  readonly #retireTex = new DeferredTextureRetirer();
  #overviewW = 1024;
  #overviewH = 32;
  #overviewMaxMip = 0;
  #sourceOverviewW = 0;
  #albedoShadow: Uint8Array | null = null;
  #albedoMips: readonly OverviewAlbedoMipLevel[] = [];
  #bindGroup: GPUBindGroup | null = null;
  #boundFrameUniforms: GPUBuffer | null = null;
  #boundSkyView: GPUTextureView | null = null;
  #boundLutSampler: GPUSampler | null = null;
  #usingF16 = false;
  #reducedMotion = false;
  #cylinderSourcesEnabled = false;
  readonly #cylLight = createCylinderSkyLight();
  #lastUploadedCylMode: CylinderSourcesMode = 0;
  #lastUploadedBytes = 0;
  readonly #lastUploadedUniforms = new Float32Array(HIFI_SKY_UNIFORM_FLOATS);
  #hasUploadedUniforms = false;

  readonly #uniformData = new Float32Array(HIFI_SKY_UNIFORM_FLOATS);
  readonly #lightBlock = new Float32Array(16);
  readonly #localLight = createLightSample();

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
    label: 'hifi-sky',
    colorAttachments: [this.#colorAttachment],
    depthStencilAttachment: this.#depthAttachment,
  };

  constructor(prepare?: HifiAtmosphereSource, opts?: { reducedMotion?: boolean }) {
    this.#prepare = new HifiPrepareResolver(prepare);
    this.#reducedMotion = Boolean(opts?.reducedMotion);
  }

  /** True when the active hi-fi sky pipeline compiled with hardware `shader-f16`. */
  get usingF16(): boolean {
    return this.#usingF16;
  }

  /** Alias of `usingF16` matching the shared render-pass f16 diagnostic contract. */
  get lastUsedF16(): boolean {
    return this.#usingF16;
  }

  /** True when `prefers-reduced-motion` freezes hi-fi sky time-driven drift. */
  get reducedMotion(): boolean {
    return this.#reducedMotion;
  }

  /** Enables or disables `prefers-reduced-motion` hi-fi sky time freeze cleanly. */
  setReducedMotion(reduced: boolean): void {
    this.#reducedMotion = Boolean(reduced);
  }

  /** Bytes uploaded to the hi-fi sky uniform buffer on the most recent `encode()` (`0` when deduplicated). */
  get lastUploadedBytes(): number {
    return this.#lastUploadedBytes;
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

  async init(device: GPUDevice, ring: RingSpec): Promise<void> {
    this.destroy();
    const token = ++this.#initToken;
    const layout = device.createBindGroupLayout({
      label: 'hifi-sky',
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
        { binding: 5, visibility: GPU_STAGE_FRAGMENT, texture: { sampleType: 'float' } },
        { binding: 6, visibility: GPU_STAGE_FRAGMENT, sampler: { type: 'filtering' } },
      ],
    });

    let useF16 = Boolean(device.features?.has('shader-f16'));
    const pipelineLayout = device.createPipelineLayout({ bindGroupLayouts: [layout] });
    const initKind: 0 | 1 | 2 =
      ring.light.kind === 'squares' ? 0 : ring.light.kind === 'orbital' ? 1 : 2;
    const initCapped = ring.ends === 'caps';
    const compile = (desc: GPURenderPipelineDescriptor): Promise<GPURenderPipeline> =>
      typeof device.createRenderPipelineAsync === 'function'
        ? device.createRenderPipelineAsync(desc)
        : Promise.resolve(device.createRenderPipeline(desc));
    const compileVariant = async (f16: boolean) => {
      const mod = device.createShaderModule({
        label: 'hifi-sky',
        code: buildHifiSkyShaderWgsl(f16),
      });
      const [gen, s0, s1, s2] = await Promise.all([
        compile(this.#pipelineDesc(mod, pipelineLayout, initKind, 2, false, initCapped)),
        compile(this.#pipelineDesc(mod, pipelineLayout, initKind, 0, true, initCapped)),
        compile(this.#pipelineDesc(mod, pipelineLayout, initKind, 1, true, initCapped)),
        compile(this.#pipelineDesc(mod, pipelineLayout, initKind, 2, true, initCapped)),
      ]);
      return { mod, gen, s0, s1, s2 };
    };
    let compiled: Awaited<ReturnType<typeof compileVariant>>;
    try {
      compiled = await compileVariant(useF16);
    } catch (err) {
      if (!useF16 || this.#initToken !== token) throw err;
      useF16 = false;
      compiled = await compileVariant(false);
    }
    if (this.#initToken !== token) return;

    try {
      this.#device = device;
      this.#layout = layout;
      this.#shaderModule = compiled.mod;
      this.#pipelineLayout = pipelineLayout;
      this.#usingF16 = useF16;
      this.#lastUploadedBytes = 0;
      this.#hasUploadedUniforms = false;
      this.#paramsBuffer = device.createBuffer({
        label: 'hifi-sky uniforms',
        size: HIFI_SKY_UNIFORM_BYTES,
        usage: GPU_BUF_UNIFORM | GPU_BUF_COPY_DST,
      });
      this.#overviewSampler = device.createSampler({
        label: 'hifi-sky overview sampler',
        addressModeU: 'repeat',
        addressModeV: 'clamp-to-edge',
        magFilter: 'linear',
        minFilter: 'linear',
        mipmapFilter: 'linear',
      });
      this.#pipelines[this.#slot(initKind, 2, false, initCapped)] = compiled.gen;
      this.#pipelines[this.#slot(initKind, 0, true, initCapped)] = compiled.s0;
      this.#pipelines[this.#slot(initKind, 1, true, initCapped)] = compiled.s1;
      this.#pipelines[this.#slot(initKind, 2, true, initCapped)] = compiled.s2;

      this.#uploadOverviewData(generateStandInOverview(ring));
    } catch (err) {
      this.destroy();
      throw err;
    }
  }

  #slot(
    lightKind: 0 | 1 | 2,
    starMode: 0 | 1 | 2,
    insideAir: boolean,
    isCapped: boolean,
    cylMode: CylinderSourcesMode = 0,
  ): number {
    return (
      (((lightKind * 3 + starMode) * 2 + (insideAir ? 1 : 0)) * 2 + (isCapped ? 1 : 0)) * 3 +
      cylMode
    );
  }

  #pipelineDesc(
    module: GPUShaderModule,
    layout: GPUPipelineLayout,
    lightKind: 0 | 1 | 2,
    starMode: 0 | 1 | 2,
    insideAir: boolean,
    isCapped: boolean,
    cylMode: CylinderSourcesMode = 0,
    hasBands = false,
    fullCylAir = false,
  ): GPURenderPipelineDescriptor {
    return {
      label: `hifi-sky k${lightKind}-s${starMode}-${insideAir ? 'air' : 'gen'}-${isCapped ? 'cap' : 'rim'}${cylMode !== 0 ? `-cyl${cylMode}` : ''}${hasBands ? '-bands' : ''}${fullCylAir ? '-fullair' : ''}`,
      layout,
      vertex: { module, entryPoint: 'vs' },
      fragment: {
        module,
        entryPoint: 'fs',
        targets: [{ format: SCENE_COLOR_FORMAT }],
        constants: {
          HSKY_LIGHT_KIND: lightKind,
          HSKY_STAR_MODE: starMode,
          HSKY_INSIDE_AIR: insideAir ? 1 : 0,
          HSKY_IS_CAPPED: isCapped ? 1 : 0,
          ...(cylMode !== 0 ? { HSKY_CYL_SOURCES: cylMode } : {}),
          ...(hasBands ? { HSKY_HAS_BANDS: 1 } : {}),
          ...(fullCylAir ? { HSKY_FULL_CYL_AIR: 1 } : {}),
        },
      },
      depthStencil: {
        format: SCENE_DEPTH_FORMAT,
        depthWriteEnabled: false,
        depthCompare: 'equal',
      },
      primitive: { topology: 'triangle-list' },
    };
  }

  #getPipeline(
    device: GPUDevice,
    lightKind: 0 | 1 | 2,
    starMode: 0 | 1 | 2,
    insideAir: boolean,
    isCapped: boolean,
    cylMode: CylinderSourcesMode,
    hasBands = false,
    fullCylAir = false,
  ): GPURenderPipeline | null {
    const slot = this.#slot(lightKind, starMode, insideAir, isCapped, cylMode);
    if (!hasBands && !fullCylAir) {
      const cached = this.#pipelines[slot];
      if (cached) return cached;
      if (!this.#shaderModule || !this.#pipelineLayout) return null;
      const created = device.createRenderPipeline(
        this.#pipelineDesc(
          this.#shaderModule,
          this.#pipelineLayout,
          lightKind,
          starMode,
          insideAir,
          isCapped,
          cylMode,
          false,
          false,
        ),
      );
      this.#pipelines[slot] = created;
      return created;
    }
    const specKey = `${slot}:${hasBands ? 1 : 0}:${fullCylAir ? 1 : 0}`;
    const cachedSpec = this.#cylSpecPipelines.get(specKey);
    if (cachedSpec) return cachedSpec;
    if (!this.#shaderModule || !this.#pipelineLayout) return null;
    const created = device.createRenderPipeline(
      this.#pipelineDesc(
        this.#shaderModule,
        this.#pipelineLayout,
        lightKind,
        starMode,
        insideAir,
        isCapped,
        cylMode,
        hasBands,
        fullCylAir,
      ),
    );
    this.#cylSpecPipelines.set(specKey, created);
    return created;
  }

  uploadOverview(data: OverviewData): void {
    this.#uploadOverviewData(data);
  }

  /**
   * Patches individual RGB overview texels (preserving alpha) via `1x1` `writeTexture` calls
   * and updates only their ancestor mip texels without rebuilding the full mip chain (#5202).
   * Returns `false` when not ready or horizontally downsampled so callers fall back to `uploadOverview`.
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
      this.#overviewW <= 0 ||
      this.#overviewH <= 0 ||
      this.#sourceOverviewW !== this.#overviewW
    ) {
      return false;
    }
    if (patches.length === 0) return true;
    const expectedMips = overviewMipCount(this.#overviewW, this.#overviewH) - 1;
    if (this.#albedoMips.length !== expectedMips) {
      this.#albedoMips = buildAlbedoMipLevels(shadow, this.#overviewW, this.#overviewH);
    }
    writeOverviewTexelPatches(
      device.queue,
      albedoTex,
      shadow,
      this.#albedoMips,
      this.#overviewW,
      this.#overviewH,
      patches,
    );
    return true;
  }

  #uploadOverviewData(data: OverviewData): void {
    const device = this.#device;
    if (!device) return;
    const band = prepareOverviewBand(data, device.limits.maxTextureDimension2D);
    if (band.rowCount <= 0) return;

    const { width, height } = band;
    const mipCount = overviewMipCount(width, height);
    if (
      !this.#albedoTex ||
      !this.#heightsTex ||
      this.#overviewW !== width ||
      this.#overviewH !== height
    ) {
      let nextAlbedo: GPUTexture | null = null;
      let nextHeights: GPUTexture | null = null;
      let nextAlbedoView: GPUTextureView;
      let nextHeightsView: GPUTextureView;
      let nextShadow: Uint8Array;
      try {
        nextAlbedo = device.createTexture({
          label: 'hifi-sky overview albedo',
          size: { width, height },
          mipLevelCount: mipCount,
          format: 'rgba8unorm',
          usage: GPU_TEX_BINDING | GPU_TEX_COPY_DST,
        });
        nextHeights = device.createTexture({
          label: 'hifi-sky overview heights',
          size: { width, height },
          format: 'r16float',
          usage: GPU_TEX_BINDING | GPU_TEX_COPY_DST,
        });
        nextAlbedoView = nextAlbedo.createView();
        nextHeightsView = nextHeights.createView();
        nextShadow = new Uint8Array(width * height * 4);
      } catch (err) {
        safeDestroy(nextAlbedo);
        safeDestroy(nextHeights);
        throw err;
      }
      this.#retireTex.retire(this.#albedoTex);
      this.#retireTex.retire(this.#heightsTex);
      this.#albedoTex = nextAlbedo;
      this.#heightsTex = nextHeights;
      this.#albedoView = nextAlbedoView;
      this.#heightsView = nextHeightsView;
      this.#overviewW = width;
      this.#overviewH = height;
      this.#overviewMaxMip = Math.max(0, mipCount - 1);
      this.#albedoShadow = nextShadow;
      this.#bindGroup = null;
      this.#boundFrameUniforms = null;
      this.#boundSkyView = null;
      this.#boundLutSampler = null;
    }

    const albedoTex = this.#albedoTex;
    const heightsTex = this.#heightsTex;
    const shadow = this.#albedoShadow;
    if (!albedoTex || !heightsTex || !shadow) return;

    device.queue.writeTexture(
      { texture: albedoTex, mipLevel: 0, origin: { x: 0, y: band.rowStart } },
      band.albedo as Uint8Array<ArrayBuffer>,
      { bytesPerRow: width * 4, rowsPerImage: band.rowCount },
      { width, height: band.rowCount },
    );
    shadow.set(band.albedo, band.rowStart * width * 4);

    const mips = buildAlbedoMipLevels(shadow, width, height);
    this.#albedoMips = mips;
    this.#sourceOverviewW = Number.isFinite(data.width) ? Math.floor(data.width) : width;
    for (let level = 0; level < mips.length; level++) {
      const m = mips[level];
      if (!m) continue;
      device.queue.writeTexture(
        { texture: albedoTex, mipLevel: level + 1 },
        m.data as Uint8Array<ArrayBuffer>,
        { bytesPerRow: m.width * 4, rowsPerImage: m.height },
        { width: m.width, height: m.height },
      );
    }
    device.queue.writeTexture(
      { texture: heightsTex, origin: { x: 0, y: band.rowStart } },
      band.heightsF16 as Uint16Array<ArrayBuffer>,
      { bytesPerRow: width * 2, rowsPerImage: band.rowCount },
      { width, height: band.rowCount },
    );
  }

  setRing(ring: RingSpec): void {
    if (!this.#device) return;
    this.#uploadOverviewData(generateStandInOverview(ring));
  }

  encode(ctx: FrameContext): void {
    this.#retireTex.flushFrame();
    const device = this.#device;
    const layout = this.#layout;
    const paramsBuffer = this.#paramsBuffer;
    const overviewSampler = this.#overviewSampler;
    const albedoView = this.#albedoView;
    const heightsView = this.#heightsView;
    const res = this.#prepare.resources(ctx);
    if (
      !device ||
      !this.#shaderModule ||
      !this.#pipelineLayout ||
      !layout ||
      !paramsBuffer ||
      !overviewSampler ||
      !albedoView ||
      !heightsView ||
      !res
    ) {
      return;
    }

    if (
      !this.#bindGroup ||
      this.#boundFrameUniforms !== ctx.frameUniforms ||
      this.#boundSkyView !== res.skyView ||
      this.#boundLutSampler !== res.lutSampler
    ) {
      this.#bindGroup = device.createBindGroup({
        label: 'hifi-sky',
        layout,
        entries: [
          { binding: 0, resource: { buffer: ctx.frameUniforms } },
          { binding: 1, resource: { buffer: paramsBuffer } },
          { binding: 2, resource: albedoView },
          { binding: 3, resource: heightsView },
          { binding: 4, resource: overviewSampler },
          { binding: 5, resource: res.skyView },
          { binding: 6, resource: res.lutSampler },
        ],
      });
      this.#boundFrameUniforms = ctx.frameUniforms;
      this.#boundSkyView = res.skyView;
      this.#boundLutSampler = res.lutSampler;
    }

    const ring = ctx.ring;
    const rawTimeS = ctx.timeS ?? ctx.view.timeS;
    if (
      !ring ||
      !Number.isFinite(ctx.view.ts0) ||
      !Number.isFinite(ctx.view.s) ||
      !Number.isFinite(ctx.view.u) ||
      !Number.isFinite(ctx.view.h) ||
      !Number.isFinite(rawTimeS) ||
      !Number.isFinite(ring.radiusM) ||
      !(ring.radiusM > 0) ||
      !Number.isFinite(ring.circumferenceM) ||
      !(ring.circumferenceM > 0) ||
      !Number.isFinite(ring.widthM) ||
      !(ring.widthM > 0)
    ) {
      this.#lastUploadedBytes = 0;
      return;
    }
    const timeS = this.#reducedMotion ? 0 : rawTimeS;
    // Clamp below-datum habitable-basin cameras (valleys, ocean floors, wading) just above datum
    // so analytic cylinder intersection stays inside the ring and SkyViewLUT remains active (#793).
    const skyH = clampSkyBasinHeightM(ring, ctx.view.u, ctx.view.h);
    const setup = makeSkyCameraSetup(ring, ctx.view.ts0, ctx.view.s, ctx.view.u, skyH, timeS);
    const vTau = skyVerticalTau(ring);
    const airM = ringAirThicknessM(ring);
    const isVac = airM <= 0 || ring.atmosphere.density <= 0 || ring.atmosphere.haze <= 0;
    const camUClamped = clamp(ctx.view.u, -0.5 * ring.widthM, 0.5 * ring.widthM);
    lightAtInto(ring, absS(ctx.view), camUClamped, timeS, this.#localLight);

    const sd = this.#localLight.sunDirLocal;
    const starAlpha = Math.max(ring.star.angularRadiusRad, 1e-4);
    const lKind: 0 | 1 | 2 =
      ring.light.kind === 'squares' ? 0 : ring.light.kind === 'orbital' ? 1 : 2;
    let warmth = 0;
    if (lKind === 0) {
      const sv = clamp(this.#localLight.sunVisible, 0, 1);
      warmth = 4 * sv * (1 - sv) * 0.75;
    } else if (lKind === 1) {
      warmth = (1 - smoothstep(0, 0.3, sd[2])) * smoothstep(-0.18, 0.04, sd[2]);
    }

    const d = this.#uniformData;
    writeSkyCameraUniforms(ring, ctx.view.ts0, ctx.view.s, ctx.view.u, skyH, timeS, vTau, d, 0);
    const inertialAngleRad = d[15] ?? 0;
    if (!Number.isFinite(inertialAngleRad)) return;
    d[16] = this.#overviewW;
    d[17] = this.#overviewH;
    d[18] = this.#overviewMaxMip;
    d[19] = Object.hasOwn(CONDITION_SCORE, ring.condition) ? CONDITION_SCORE[ring.condition] : 0.5;
    d[20] = Math.cos(inertialAngleRad);
    d[21] = Math.sin(inertialAngleRad);
    d[22] = 1 / Math.max(1, this.#overviewW);
    d[23] = 1 / Math.max(1, this.#overviewH);

    // Closed cylinders under ?flags=cylinder-light-sources: the light the camera's surroundings get
    // comes from the sources; the star's position, disc and glare stay on the ring's scheme.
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
    d[24] = cylLight ? cylLight.sunDirLocal[0] : sd[0];
    d[25] = cylLight ? cylLight.sunDirLocal[1] : sd[1];
    d[26] = cylLight ? cylLight.sunDirLocal[2] : sd[2];
    d[27] = cylLight ? cylLight.sunVisible : clamp(this.#localLight.sunVisible, 0, 1);
    d[28] = cylLight ? cylLight.skyLight : Math.max(0, this.#localLight.skyLight);
    d[29] = cylLight ? cylLight.warmth : warmth;
    d[30] = lKind;
    d[31] = starAlpha;

    const starRgb = ring.star.colorRGB;
    const starLum = Math.max(0.05, finiteNonNeg(ring.star.luminositySun, 1));
    const sr = finiteNonNeg(starRgb[0], 1) * starLum;
    const sg = finiteNonNeg(starRgb[1], 0.92) * starLum;
    const sb = finiteNonNeg(starRgb[2], 0.85) * starLum;
    let sx = 0;
    let sy = 0;
    let sz = 1;
    let starDist = 1;
    let coneEdge = 0.14;
    let sAuxX = starAlpha;
    let sAuxY = 0;
    let sAuxZ = 0;
    let sAuxW = 0;
    if (lKind === 0) {
      sy = -setup.u0OverR;
      sz = setup.rc;
      const inv = 1 / Math.max(Math.hypot(sy, sz), 1e-5);
      sy *= inv;
      sz *= inv;
      const distRatio = Math.hypot(setup.rc, setup.u0OverR);
      starDist = distRatio;
      sAuxX = starAlpha / Math.max(distRatio, 0.15);
      sAuxY = 1 - clamp(this.#localLight.sunVisible, 0, 1);
      coneEdge = sAuxX * 18;
    } else if (lKind === 1) {
      const inv = 1 / Math.max(Math.hypot(sd[0], sd[1], sd[2]), 1e-5);
      sx = sd[0] * inv;
      sy = sd[1] * inv;
      sz = sd[2] * inv;
      const sunUp = smoothstep(-0.08, 0.06, sz);
      sAuxY = sunUp;
      sAuxZ = clamp(this.#localLight.sunVisible, 0, 1) * sunUp;
      sAuxW = 1 - smoothstep(0, 0.3, sz);
      coneEdge = Math.max(starAlpha * 16, 0.14);
    } else {
      coneEdge = 0.08;
      const art = ring.light.kind === 'artificial' ? ring.light.artificial : null;
      // `ArtificialLight.phase` is in radians: the day fraction of `@arcward/light` (`safeDayFrac`),
      // which the M1 sky reads from the light block, so both passes draw the source on one clock.
      const phase = art
        ? floorMod(timeS / Math.max(1, art.dayLengthS) + art.phase / (2 * Math.PI), 1)
        : 0.5;
      const dDist = Math.abs(phase - 0.5);
      sAuxX = clamp(art?.condition ?? 1, 0, 1);
      sAuxW = smoothstep(0.14, 0.32, dDist);
      sAuxZ = (1 - sAuxW) * (0.2 + 0.8 * sAuxX);
      sx = 0;
      sy = -setup.u0OverR;
      sz = setup.rc;
    }

    d[32] = sx;
    d[33] = sy;
    d[34] = sz;
    d[35] = starDist;
    d[36] = sr;
    d[37] = sg;
    d[38] = sb;
    d[39] = coneEdge;

    d[40] = sAuxX;
    d[41] = sAuxY;
    d[42] = sAuxZ;
    d[43] = sAuxW;

    const ehF32 = d[1] ?? 0;
    const cCylF32 = d[3] ?? 0;
    const u0NormF32 = d[6] ?? 0;
    const airOverRF32 = d[9] ?? 0;
    const vTauF32 = d[11] ?? 0;
    const skyLightF32 = d[28] ?? 0;
    const insideAir =
      !isVac &&
      cCylF32 > 0 &&
      ehF32 >= 0 &&
      ehF32 < airOverRF32 &&
      Math.abs(u0NormF32) <= 1 &&
      vTauF32 > 0;
    const starCover = computeHifiSkyStarCover(
      insideAir,
      skyLightF32,
      ring.atmosphere.density,
      vTau,
      ring.star.luminositySun,
      skyH,
      airM,
      Math.abs(u0NormF32),
    );
    d[44] = res.archBrightness;
    d[45] = airM;
    d[46] = isVac ? 1 : 0;
    d[47] = starCover;

    packSkyLightBlock(ring, timeS, this.#lightBlock);
    for (let i = 0; i < 16; i++) d[48 + i] = this.#lightBlock[i] ?? 0;
    const bandPairs = windowBandPairCount(ring);
    if (cylSources !== undefined && cylLight !== undefined) {
      const dropped = packCylinderSourceUniforms(
        cylSources,
        ring.radiusM,
        timeS,
        d,
        HIFI_SKY_CYL_SOURCES_OFFSET,
      );
      packCylinderSourcePrecomputed(
        cylSources,
        ring.radiusM,
        bandPairs,
        timeS,
        cylLight,
        d,
        HIFI_SKY_CYL_SOURCES_OFFSET + CYLINDER_SOURCE_UNIFORM_FLOATS,
      );
      reportCylinderSourcesOverCap(ring, dropped, this.name);
    }

    const rawStarMode = selectHifiSkyStarMode(starCover);
    const starMode: 0 | 1 | 2 = bandPairs > 0 ? 2 : rawStarMode;
    const isCapped = (d[8] ?? 0) < -0.5;
    const hasBands = isCapped && bandPairs > 0;
    const fullCylAir = insideAir && isCapped && airOverRF32 >= 0.99999;
    const pipeline = this.#getPipeline(
      device,
      lKind,
      starMode,
      insideAir,
      isCapped,
      cylMode,
      hasBands,
      fullCylAir,
    );
    if (!pipeline) {
      this.#lastUploadedBytes = 0;
      return;
    }

    // Scheme-lit pipelines never read the cylinder rows, so they upload exactly the 256 bytes they
    // always did; a change of mode re-uploads.
    const uploadFloats = cylMode !== 0 ? HIFI_SKY_UNIFORM_FLOATS : HIFI_SKY_CYL_SOURCES_OFFSET;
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

    const hifiCtx = ctx as HifiFrameContext;
    const shared = hifiCtx.sharedColorPass;
    if (shared?.hasDepth) {
      applySharedColorViewport(
        shared.encoder,
        hifiCtx.targets?.internalWidth,
        hifiCtx.targets?.internalHeight,
        ctx.width,
        ctx.height,
      );
      shared.encoder.setPipeline(pipeline);
      shared.encoder.setBindGroup(0, this.#bindGroup);
      shared.encoder.draw(3);
      return;
    }

    let pass: GPURenderPassEncoder | null = null;
    try {
      this.#colorAttachment.view = ctx.colorView;
      this.#depthAttachment.view = ctx.depthView;
      pass = ctx.encoder.beginRenderPass(this.#passDesc);
      applySharedColorViewport(
        pass,
        hifiCtx.targets?.internalWidth,
        hifiCtx.targets?.internalHeight,
        ctx.width,
        ctx.height,
      );
      pass.setPipeline(pipeline);
      pass.setBindGroup(0, this.#bindGroup);
      pass.draw(3);
    } finally {
      try {
        pass?.end();
      } finally {
        this.#colorAttachment.view = undefined as unknown as GPUTextureView;
        this.#depthAttachment.view = undefined as unknown as GPUTextureView;
      }
    }
  }

  destroy(): void {
    this.#initToken++;
    const paramsBuffer = this.#paramsBuffer;
    const albedoTex = this.#albedoTex;
    const heightsTex = this.#heightsTex;
    this.#prepare.reset();
    this.#pipelines.fill(null);
    this.#cylSpecPipelines.clear();
    this.#shaderModule = null;
    this.#pipelineLayout = null;
    this.#paramsBuffer = null;
    this.#albedoTex = null;
    this.#heightsTex = null;
    this.#albedoView = null;
    this.#heightsView = null;
    this.#albedoShadow = null;
    this.#albedoMips = [];
    this.#overviewW = 1024;
    this.#overviewH = 32;
    this.#overviewMaxMip = 0;
    this.#sourceOverviewW = 0;
    this.#overviewSampler = null;
    this.#layout = null;
    this.#bindGroup = null;
    this.#boundFrameUniforms = null;
    this.#boundSkyView = null;
    this.#boundLutSampler = null;
    this.#usingF16 = false;
    this.#lastUploadedBytes = 0;
    this.#hasUploadedUniforms = false;
    this.#colorAttachment.view = undefined as unknown as GPUTextureView;
    this.#depthAttachment.view = undefined as unknown as GPUTextureView;
    this.#device = null;
    this.#retireTex.drain();
    safeDestroy(paramsBuffer);
    safeDestroy(albedoTex);
    safeDestroy(heightsTex);
  }
}
