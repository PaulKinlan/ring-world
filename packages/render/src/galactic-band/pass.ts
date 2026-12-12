// Auto-discovered Galactic Dust-Lane, Nebula Wisps & Deep-Space Starfield pass (`?flags=galactic-band`).
// Runs at order 263 (after SkyPass/HifiSkyPass 260 & ArchOpticsPass 262, before SkyDelightersPass 265),
// using hardware early-Z `depthCompare: 'equal'` on reversed-Z sky (0.0), coalescing directly into
// `ctx.sharedColorPass` with additive blending, conditional `shader-f16`, specialized pipeline constants,
// zero extra textures, and zero per-frame allocations.
import {
  FRAME_UNIFORMS_WGSL,
  type FrameContext,
  type RenderPass,
  type RenderPassFactory,
  type RingSpec,
} from '@arcward/core';
import { createLightSample } from '@arcward/light';
import { applySharedColorViewport, type HifiFrameContext } from '../frame/hifi-hooks.ts';
import { SCENE_COLOR_FORMAT, SCENE_DEPTH_FORMAT } from '../frame/targets.ts';
import { CYLINDER_LIGHT_SOURCES_FLAG } from '../sky/cylinder-sources.ts';
import { clampSkyBasinHeightM, writeSkyCameraUniforms } from '../sky/geometry.ts';
import { frameLightAtInto } from '../sky/light-compat.ts';
import { isCappedCylinder, windowBandPairCount } from '../sky/oneill.ts';
import { composeWgsl } from '../wgsl/index.ts';
import galacticBandBodyWgsl from './galactic-band.wgsl?raw';
import {
  computeGalacticBandVisibility,
  type GalacticBandUniformInput,
  galacticBandOrientationFromSeed,
  packGalacticBandUniforms,
  shouldSkipGalacticBand,
  wrapGalacticBandAbsS,
} from './model.ts';
import {
  GALACTIC_BAND_FLAG,
  GALACTIC_BAND_PASS_ORDER,
  GALACTIC_BAND_UNIFORM_BYTES,
  GALACTIC_BAND_UNIFORM_FLOATS,
  type GalacticBandDebugOverride,
  type GalacticBandOptions,
  type GalacticOrientation,
} from './types.ts';

/** Feature flag gating this pass (`?flags=galactic-band`). */
export const flag = GALACTIC_BAND_FLAG;

const SHADER_STAGE_VERTEX =
  typeof globalThis.GPUShaderStage === 'object' ? globalThis.GPUShaderStage.VERTEX : 0x1;
const SHADER_STAGE_FRAGMENT =
  typeof globalThis.GPUShaderStage === 'object' ? globalThis.GPUShaderStage.FRAGMENT : 0x2;
const BUFFER_USAGE_COPY_DST =
  typeof globalThis.GPUBufferUsage === 'object' ? globalThis.GPUBufferUsage.COPY_DST : 0x0008;
const BUFFER_USAGE_UNIFORM =
  typeof globalThis.GPUBufferUsage === 'object' ? globalThis.GPUBufferUsage.UNIFORM : 0x0040;

const GALACTIC_BAND_F16_PRELUDE = `enable f16;
alias gbh = f16;
alias gbh2 = vec2<f16>;
alias gbh3 = vec3<f16>;`;

const GALACTIC_BAND_F32_PRELUDE = `alias gbh = f32;
alias gbh2 = vec2<f32>;
alias gbh3 = vec3<f32>;`;

/** Builds the composed `GalacticBandPass` WGSL shader for `shader-f16` or pure-`f32` fallback. */
export function buildGalacticBandShaderWgsl(useF16: boolean): string {
  const prefix = useF16
    ? `${GALACTIC_BAND_F16_PRELUDE}\n${FRAME_UNIFORMS_WGSL}`
    : `${GALACTIC_BAND_F32_PRELUDE}\n${FRAME_UNIFORMS_WGSL}`;
  return composeWgsl(prefix, galacticBandBodyWgsl);
}

/** Pure-`f32` composed WGSL source for `GalacticBandPass`. */
export const GALACTIC_BAND_SHADER_WGSL = buildGalacticBandShaderWgsl(false);

/** `shader-f16` composed WGSL source for `GalacticBandPass`. */
export const GALACTIC_BAND_SHADER_F16_WGSL = buildGalacticBandShaderWgsl(true);

export { GALACTIC_BAND_PASS_ORDER };

const SKY_DEPTH_STENCIL: GPUDepthStencilState = {
  format: SCENE_DEPTH_FORMAT,
  depthWriteEnabled: false,
  depthCompare: 'equal',
};

const SPEC_KEY_CAPPED = 1;
const SPEC_KEY_AIR = 2;

function specKeyFor(isCapped: boolean, hasAir: boolean): number {
  return (isCapped ? SPEC_KEY_CAPPED : 0) | (hasAir ? SPEC_KEY_AIR : 0);
}

export class GalacticBandPass implements RenderPass {
  /** `?flags=cylinder-light-sources`: a closed cylinder's light comes from its own sources (`frameLightAtInto`), as the frame light does. */
  #cylinderSources = false;

  /** Called by the Renderer with the page flags each time the pass is mounted, before its first `encode`. */
  setRenderFlags(flags: ReadonlySet<string>): void {
    this.#cylinderSources = flags.has(CYLINDER_LIGHT_SOURCES_FLAG);
  }

  readonly name = 'galactic-band';
  readonly order = GALACTIC_BAND_PASS_ORDER;

  #initToken = 0;
  #device: GPUDevice | null = null;
  #shaderModule: GPUShaderModule | null = null;
  #pipelineLayout: GPUPipelineLayout | null = null;
  readonly #pipelines: Array<GPURenderPipeline | null> = [null, null, null, null];
  #usedF16 = false;
  #layout: GPUBindGroupLayout | null = null;
  #paramsBuffer: GPUBuffer | null = null;
  #bindGroup: GPUBindGroup | null = null;
  #boundFrameUniforms: GPUBuffer | null = null;
  #ring: RingSpec | null = null;
  #orientation: GalacticOrientation = galacticBandOrientationFromSeed(0n);
  #reducedMotion = false;
  #explicitTimeS: number | null = null;
  #debugOverride: GalacticBandDebugOverride | null = null;

  readonly #uniforms = new Float32Array(GALACTIC_BAND_UNIFORM_FLOATS);
  readonly #uniformU32 = new Uint32Array(this.#uniforms.buffer);
  readonly #uploadedUniformU32 = new Uint32Array(GALACTIC_BAND_UNIFORM_FLOATS);
  #hasUploadedUniforms = false;
  readonly #skyCamScratch = new Float32Array(16);
  readonly #uniformInputScratch: {
    -readonly [K in keyof GalacticBandUniformInput]: GalacticBandUniformInput[K];
  };
  readonly #scratchLight = createLightSample();
  readonly #colorAttachment: GPURenderPassColorAttachment = {
    view: undefined as unknown as GPUTextureView,
    loadOp: 'load',
    storeOp: 'store',
  };
  readonly #depthAttachment: GPURenderPassDepthStencilAttachment = {
    view: undefined as unknown as GPUTextureView,
    depthReadOnly: true,
  };
  readonly #passDesc: GPURenderPassDescriptor;

  /** True when the last frame issued a fullscreen galactic band draw. */
  lastDrawn = false;
  /** True when the last frame coalesced into `ctx.sharedColorPass`. */
  lastCoalesced = false;
  /** Uniform bytes uploaded via `queue.writeBuffer` during the last `encode()` (`0` on steady-state dedup). */
  lastUploadedBytes = 0;
  /** Last CPU encode duration in milliseconds (deprecated; zero overhead without clock calls). */
  lastEncodeCpuMs = 0;

  constructor(opts: GalacticBandOptions = {}) {
    this.#reducedMotion = Boolean(opts.reducedMotion);
    this.#uniformInputScratch = {
      orientation: this.#orientation,
      visibility: 0,
      inertialAngleRad: 0,
      animTimeS: 0,
      reducedMotion: this.#reducedMotion,
      rc: 1,
      u0Norm: 0,
      halfWOverR: 0.01,
      rOverHalfW: 100,
      cCyl: 0,
      isCapped: false,
      bandPairs: 0,
      camSNorm: 0,
      widthPx: 1280,
      heightPx: 720,
      fovRad: 1.1,
      atmosDensity: 0,
    };
    this.#passDesc = {
      label: 'galactic-band',
      colorAttachments: [this.#colorAttachment],
      depthStencilAttachment: this.#depthAttachment,
    };
  }

  /** True when the active pipeline was compiled with WebGPU `shader-f16`. */
  get usedF16(): boolean {
    return this.#usedF16;
  }

  setReducedMotion(enabled: boolean): void {
    this.#reducedMotion = Boolean(enabled);
  }

  get reducedMotion(): boolean {
    return this.#reducedMotion;
  }

  setAnimationTime(timeS: number | null): void {
    if (timeS !== null && !Number.isFinite(timeS)) return;
    this.#explicitTimeS = timeS;
  }

  setDebugOverride(override: GalacticBandDebugOverride | null): void {
    this.#debugOverride = override;
  }

  #buildPipelineDescriptor(
    module: GPUShaderModule,
    pipelineLayout: GPUPipelineLayout,
    specKey: number,
  ): GPURenderPipelineDescriptor {
    return {
      label: `galactic-band-${specKey}`,
      layout: pipelineLayout,
      vertex: { module, entryPoint: 'vs' },
      fragment: {
        module,
        entryPoint: 'fs',
        constants: {
          GB_IS_CAPPED: (specKey & SPEC_KEY_CAPPED) !== 0 ? 1 : 0,
          GB_HAS_AIR: (specKey & SPEC_KEY_AIR) !== 0 ? 1 : 0,
        },
        targets: [
          {
            format: SCENE_COLOR_FORMAT,
            blend: {
              color: { srcFactor: 'one', dstFactor: 'one', operation: 'add' },
              alpha: { srcFactor: 'zero', dstFactor: 'one', operation: 'add' },
            },
          },
        ],
      },
      primitive: { topology: 'triangle-list', cullMode: 'none' },
      depthStencil: SKY_DEPTH_STENCIL,
    };
  }

  async init(device: GPUDevice, ring: RingSpec): Promise<void> {
    this.destroy();
    ++this.#initToken;
    this.#device = device;
    this.#ring = ring;
    this.#orientation = galacticBandOrientationFromSeed(ring.seed);
  }

  /** Lazily pre-compiles GPU pipelines asynchronously (no-op if already compiled or destroyed). */
  warmupGpu(): Promise<void> {
    if (!this.#device || !this.#ring || this.#paramsBuffer !== null) {
      return Promise.resolve();
    }
    return this.#compileGpuResources(this.#device, this.#ring, this.#initToken);
  }

  async #compileGpuResources(device: GPUDevice, ring: RingSpec, token: number): Promise<void> {
    const isStale = () => token !== this.#initToken || this.#paramsBuffer !== null;
    const layout = device.createBindGroupLayout({
      label: 'galactic-band',
      entries: [
        {
          binding: 0,
          visibility: SHADER_STAGE_VERTEX | SHADER_STAGE_FRAGMENT,
          buffer: { type: 'uniform' },
        },
        {
          binding: 1,
          visibility: SHADER_STAGE_FRAGMENT,
          buffer: { type: 'uniform' },
        },
      ],
    });
    const pipelineLayout = device.createPipelineLayout({ bindGroupLayouts: [layout] });
    const initialSpecKey = specKeyFor(
      isCappedCylinder(ring),
      Number.isFinite(ring.atmosphere?.density) && ring.atmosphere.density > 0,
    );

    const compileVariant = async (
      f16: boolean,
    ): Promise<{ module: GPUShaderModule; pipeline: GPURenderPipeline } | null> => {
      const module = device.createShaderModule({
        label: f16 ? 'galactic-band-f16' : 'galactic-band-f32',
        code: f16 ? GALACTIC_BAND_SHADER_F16_WGSL : GALACTIC_BAND_SHADER_WGSL,
      });
      const desc = this.#buildPipelineDescriptor(module, pipelineLayout, initialSpecKey);
      const pipeline =
        typeof device.createRenderPipelineAsync === 'function'
          ? await device
              .createRenderPipelineAsync(desc)
              .catch(() => device.createRenderPipeline(desc))
          : device.createRenderPipeline(desc);
      if (isStale()) {
        return null;
      }
      return { module, pipeline };
    };

    const wantsF16 =
      typeof device.features?.has === 'function' && device.features.has('shader-f16');
    let usedF16 = wantsF16;
    let compiled: { module: GPUShaderModule; pipeline: GPURenderPipeline } | null = null;
    if (wantsF16) {
      try {
        compiled = await compileVariant(true);
      } catch {
        usedF16 = false;
      }
    }
    if (!compiled && !isStale()) {
      usedF16 = false;
      compiled = await compileVariant(false);
    }
    if (!compiled || isStale()) {
      return;
    }

    const paramsBuffer = device.createBuffer({
      label: 'galactic-band-uniforms',
      size: GALACTIC_BAND_UNIFORM_BYTES,
      usage: BUFFER_USAGE_UNIFORM | BUFFER_USAGE_COPY_DST,
    });
    if (isStale()) {
      paramsBuffer.destroy();
      return;
    }

    this.#usedF16 = usedF16;
    this.#shaderModule = compiled.module;
    this.#layout = layout;
    this.#pipelineLayout = pipelineLayout;
    this.#paramsBuffer = paramsBuffer;
    this.#hasUploadedUniforms = false;
    this.#pipelines[initialSpecKey] = compiled.pipeline;
  }

  #compileGpuResourcesSync(device: GPUDevice, specKey: number): boolean {
    if (this.#paramsBuffer && this.#shaderModule && this.#layout && this.#pipelineLayout) {
      return true;
    }
    if (typeof device.createRenderPipeline !== 'function') {
      if (this.#ring) {
        void this.#compileGpuResources(device, this.#ring, this.#initToken).catch(() => {});
      }
      return false;
    }
    let paramsBuffer: GPUBuffer | null = null;
    try {
      const layout = device.createBindGroupLayout({
        label: 'galactic-band',
        entries: [
          {
            binding: 0,
            visibility: SHADER_STAGE_VERTEX | SHADER_STAGE_FRAGMENT,
            buffer: { type: 'uniform' },
          },
          {
            binding: 1,
            visibility: SHADER_STAGE_FRAGMENT,
            buffer: { type: 'uniform' },
          },
        ],
      });
      const pipelineLayout = device.createPipelineLayout({ bindGroupLayouts: [layout] });
      const wantsF16 =
        typeof device.features?.has === 'function' && device.features.has('shader-f16');
      let usedF16 = wantsF16;
      const buildSync = (f16: boolean) => {
        const module = device.createShaderModule({
          label: f16 ? 'galactic-band-f16' : 'galactic-band-f32',
          code: f16 ? GALACTIC_BAND_SHADER_F16_WGSL : GALACTIC_BAND_SHADER_WGSL,
        });
        const pipeline = device.createRenderPipeline(
          this.#buildPipelineDescriptor(module, pipelineLayout, specKey),
        );
        return { module, pipeline };
      };
      let compiled: { module: GPUShaderModule; pipeline: GPURenderPipeline };
      try {
        compiled = buildSync(usedF16);
      } catch {
        if (!usedF16) return false;
        usedF16 = false;
        compiled = buildSync(false);
      }
      paramsBuffer = device.createBuffer({
        label: 'galactic-band-uniforms',
        size: GALACTIC_BAND_UNIFORM_BYTES,
        usage: BUFFER_USAGE_UNIFORM | BUFFER_USAGE_COPY_DST,
      });
      this.#usedF16 = usedF16;
      this.#shaderModule = compiled.module;
      this.#layout = layout;
      this.#pipelineLayout = pipelineLayout;
      this.#paramsBuffer = paramsBuffer;
      this.#hasUploadedUniforms = false;
      this.#pipelines[specKey] = compiled.pipeline;
      return true;
    } catch {
      paramsBuffer?.destroy();
      return false;
    }
  }

  setRing(ring: RingSpec): void {
    this.#ring = ring;
    this.#orientation = galacticBandOrientationFromSeed(ring.seed);
  }

  #resolvePipeline(specKey: number): GPURenderPipeline | null {
    const cached = this.#pipelines[specKey] ?? null;
    if (cached) return cached;
    const device = this.#device;
    const module = this.#shaderModule;
    const pipelineLayout = this.#pipelineLayout;
    if (!device || !module || !pipelineLayout) return null;
    const compiled = device.createRenderPipeline(
      this.#buildPipelineDescriptor(module, pipelineLayout, specKey),
    );
    this.#pipelines[specKey] = compiled;
    return compiled;
  }

  #syncUniformBuffer(device: GPUDevice, paramsBuffer: GPUBuffer): number {
    let changed = !this.#hasUploadedUniforms;
    if (!changed) {
      for (let i = 0; i < GALACTIC_BAND_UNIFORM_FLOATS; i++) {
        if (this.#uniformU32[i] !== this.#uploadedUniformU32[i]) {
          changed = true;
          break;
        }
      }
    }
    if (!changed) {
      return 0;
    }
    device.queue.writeBuffer(paramsBuffer, 0, this.#uniforms);
    this.#uploadedUniformU32.set(this.#uniformU32);
    this.#hasUploadedUniforms = true;
    return GALACTIC_BAND_UNIFORM_BYTES;
  }

  encode(ctx: FrameContext): void {
    this.lastDrawn = false;
    this.lastCoalesced = false;
    this.lastUploadedBytes = 0;
    const device = this.#device;
    const ring = this.#ring ?? ctx.ring;
    if (!device || !ring || !ctx.frameUniforms) {
      return;
    }

    const shared = (ctx as HifiFrameContext).sharedColorPass;
    const useShared = Boolean(shared?.encoder && (shared.hasDepth || shared.hasReadOnlyDepth));
    if (!useShared && (!ctx.encoder || !ctx.colorView || !ctx.depthView)) {
      return;
    }

    const camAbsS = wrapGalacticBandAbsS(ctx.view, ring.circumferenceM);
    const camU = Number.isFinite(ctx.view.u) ? ctx.view.u : 0;
    const camH = Number.isFinite(ctx.view.h) ? ctx.view.h : 0;
    const lightTimeS = Number.isFinite(ctx.timeS) ? ctx.timeS : 0;
    frameLightAtInto(ring, camAbsS, camU, lightTimeS, this.#scratchLight, this.#cylinderSources);

    const sunVis = Number.isFinite(this.#scratchLight.sunVisible)
      ? this.#scratchLight.sunVisible
      : 1;
    const skyLight = Number.isFinite(this.#scratchLight.skyLight) ? this.#scratchLight.skyLight : 1;
    const override = this.#debugOverride;

    if (shouldSkipGalacticBand(ring, sunVis, override)) {
      return;
    }

    const visibility =
      override?.visibility !== undefined && Number.isFinite(override.visibility)
        ? override.visibility
        : computeGalacticBandVisibility(ring, sunVis, skyLight);
    if (visibility <= 1e-4) {
      return;
    }

    const isCapped = isCappedCylinder(ring);
    const atmosDensity = Number.isFinite(ring.atmosphere?.density) ? ring.atmosphere.density : 0;
    const specKey = specKeyFor(isCapped, atmosDensity > 0);
    if (!this.#paramsBuffer && !this.#compileGpuResourcesSync(device, specKey)) {
      return;
    }
    const paramsBuffer = this.#paramsBuffer;
    if (!paramsBuffer) {
      return;
    }
    if ((!this.#bindGroup || this.#boundFrameUniforms !== ctx.frameUniforms) && !this.#layout) {
      return;
    }

    const safeCamH = clampSkyBasinHeightM(ring, camU, camH);
    writeSkyCameraUniforms(ring, 0, camAbsS, camU, safeCamH, lightTimeS, 0, this.#skyCamScratch, 0);
    const rawAnimTimeS =
      override?.timeS ??
      this.#explicitTimeS ??
      (ctx as FrameContext & { waterTimeS?: number }).waterTimeS ??
      ctx.timeS;
    const animTimeS = Number.isFinite(rawAnimTimeS) ? rawAnimTimeS : 0;

    const uIn = this.#uniformInputScratch;
    uIn.orientation = this.#orientation;
    uIn.visibility = visibility;
    uIn.inertialAngleRad = this.#skyCamScratch[15] ?? 0;
    uIn.animTimeS = animTimeS;
    uIn.reducedMotion = this.#reducedMotion;
    uIn.rc = this.#skyCamScratch[2] ?? 1;
    uIn.u0Norm = this.#skyCamScratch[6] ?? 0;
    uIn.halfWOverR = this.#skyCamScratch[4] ?? 0.01;
    uIn.rOverHalfW = this.#skyCamScratch[5] ?? 100;
    uIn.cCyl = this.#skyCamScratch[3] ?? 0;
    uIn.isCapped = isCapped;
    uIn.bandPairs = windowBandPairCount(ring);
    uIn.camSNorm = this.#skyCamScratch[0] ?? 0;
    uIn.widthPx = ctx.targets?.internalWidth ?? ctx.width;
    uIn.heightPx = ctx.targets?.internalHeight ?? ctx.height;
    uIn.fovRad = ctx.view.fovRad;
    uIn.atmosDensity = atmosDensity;

    const pipeline = this.#resolvePipeline(specKey);
    if (!pipeline) {
      return;
    }

    if (!this.#bindGroup || this.#boundFrameUniforms !== ctx.frameUniforms) {
      const layout = this.#layout;
      if (!layout) {
        return;
      }
      this.#bindGroup = device.createBindGroup({
        label: 'galactic-band',
        layout,
        entries: [
          { binding: 0, resource: { buffer: ctx.frameUniforms } },
          { binding: 1, resource: { buffer: paramsBuffer } },
        ],
      });
      this.#boundFrameUniforms = ctx.frameUniforms;
    }

    packGalacticBandUniforms(this.#uniforms, uIn);
    this.lastUploadedBytes = this.#syncUniformBuffer(device, paramsBuffer);

    if (useShared && shared) {
      applySharedColorViewport(
        shared.encoder,
        ctx.targets?.internalWidth,
        ctx.targets?.internalHeight,
        ctx.width,
        ctx.height,
      );
      shared.encoder.setPipeline(pipeline);
      shared.encoder.setBindGroup(0, this.#bindGroup);
      shared.encoder.draw(3, 1);
      this.lastDrawn = true;
      this.lastCoalesced = true;
      return;
    }

    let rp: GPURenderPassEncoder | null = null;
    try {
      this.#colorAttachment.view = ctx.colorView;
      this.#depthAttachment.view = ctx.depthView;
      rp = ctx.encoder.beginRenderPass(this.#passDesc);
      applySharedColorViewport(
        rp,
        ctx.targets?.internalWidth,
        ctx.targets?.internalHeight,
        ctx.width,
        ctx.height,
      );
      rp.setPipeline(pipeline);
      rp.setBindGroup(0, this.#bindGroup);
      rp.draw(3, 1);
      this.lastDrawn = true;
    } finally {
      try {
        rp?.end();
      } finally {
        this.#colorAttachment.view = undefined as unknown as GPUTextureView;
        this.#depthAttachment.view = undefined as unknown as GPUTextureView;
      }
    }
  }

  destroy(): void {
    ++this.#initToken;
    this.#paramsBuffer?.destroy();
    this.#paramsBuffer = null;
    this.#pipelines.fill(null);
    this.#usedF16 = false;
    this.#shaderModule = null;
    this.#pipelineLayout = null;
    this.#layout = null;
    this.#bindGroup = null;
    this.#boundFrameUniforms = null;
    this.#hasUploadedUniforms = false;
    this.lastDrawn = false;
    this.lastCoalesced = false;
    this.lastUploadedBytes = 0;
    this.#colorAttachment.view = undefined as unknown as GPUTextureView;
    this.#depthAttachment.view = undefined as unknown as GPUTextureView;
    this.#device = null;
  }
}

export function createGalacticBandPass(opts: GalacticBandOptions = {}): GalacticBandPass {
  return new GalacticBandPass(opts);
}

const factory: RenderPassFactory = () => createGalacticBandPass();
export default factory;
