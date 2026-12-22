// Auto-discovered Dawn/Dusk Low-Lying Valley & River-Basin Ground Mist pass (`?flags=valley-mist`).
// Runs at order 302 (strictly after AtmospherePass 300 and before WaterfallsPass 305 / CloudsPass 310),
// coalescing directly into `ctx.sharedColorPass` with premultiplied alpha blending, zero extra
// render passes or textures, and zero per-frame heap allocations.

import {
  FRAME_UNIFORMS_WGSL,
  type FrameContext,
  type RenderPass,
  type RenderPassFactory,
  type RingSpec,
} from '@arcward/core';
import { createLightSample } from '@arcward/light';
import { computeAtmosWarmth } from '../atmosphere/lut.ts';
import { featureLevelOf } from '../device/device.ts';
import {
  applySharedColorViewport,
  type HifiFrameContext,
  resolveSharedColorPipeline,
} from '../frame/hifi-hooks.ts';
import {
  adaptSceneDepthWgsl,
  sceneDepthLayoutEntry,
  sceneDepthView,
} from '../frame/scene-depth.ts';
import { SCENE_COLOR_FORMAT, SCENE_DEPTH_FORMAT } from '../frame/targets.ts';
import { CYLINDER_LIGHT_SOURCES_FLAG } from '../sky/cylinder-sources.ts';
import { frameLightAtInto } from '../sky/light-compat.ts';
import { composeWgsl, DEPTH_RECONSTRUCT_WGSL } from '../wgsl/index.ts';
import {
  computeValleyMistStrength,
  packValleyMistUniforms,
  shouldSkipValleyMist,
  wrapValleyMistAbsS,
} from './model.ts';
import {
  VALLEY_MIST_FLAG,
  VALLEY_MIST_HDR_CAP,
  VALLEY_MIST_PASS_ORDER,
  VALLEY_MIST_UNIFORM_BYTES,
  VALLEY_MIST_UNIFORM_FLOATS,
  type ValleyMistDebugOverride,
  type ValleyMistOptions,
} from './types.ts';
import valleyMistBodyWgsl from './valley-mist.wgsl?raw';

// Standard WebGPU bitflags so Node unit tests run without DOM/WebGPU globals.
const GPU_STAGE_VERTEX = 0x1;
const GPU_STAGE_FRAGMENT = 0x2;
const GPU_USAGE_COPY_DST = 0x08;
const GPU_USAGE_UNIFORM = 0x40;

const VM_F32_ALIASES = [
  'alias vmf16 = f32;',
  'alias vmvec2 = vec2<f32>;',
  'alias vmvec3 = vec3<f32>;',
].join('\n');
const VM_F16_ALIASES = [
  'enable f16;',
  'alias vmf16 = f16;',
  'alias vmvec2 = vec2<f16>;',
  'alias vmvec3 = vec3<f16>;',
].join('\n');

function safeDestroy(resource: { destroy(): void } | null | undefined): void {
  try {
    resource?.destroy();
  } catch {
    // Ignore device-lost / double-destroy errors during teardown.
  }
}

function createPipeline(
  device: GPUDevice,
  desc: GPURenderPipelineDescriptor,
): Promise<GPURenderPipeline> | GPURenderPipeline {
  if (typeof device.createRenderPipelineAsync === 'function') {
    const p = device.createRenderPipelineAsync(desc);
    if (typeof device.createRenderPipeline === 'function') {
      return p.catch(() => device.createRenderPipeline(desc));
    }
    return p;
  }
  return device.createRenderPipeline(desc);
}

const DEFAULT_STAR_RGB: readonly [number, number, number] = [1, 0.96, 0.9];
const DEFAULT_TINT_RGB: readonly [number, number, number] = [0.45, 0.65, 0.95];

/** Feature flag gating this pass (`?flags=valley-mist`). */
export const flag = VALLEY_MIST_FLAG;

/** Composes WGSL for `ValleyMistPass` (`shader-f16` color math or `f32` fallback). */
export function buildValleyMistShaderWgsl(useF16 = false): string {
  return composeWgsl(
    useF16 ? VM_F16_ALIASES : VM_F32_ALIASES,
    FRAME_UNIFORMS_WGSL,
    DEPTH_RECONSTRUCT_WGSL,
    valleyMistBodyWgsl,
  );
}

/** Full composed `f32` WGSL source for `ValleyMistPass`. */
export const VALLEY_MIST_SHADER_WGSL = buildValleyMistShaderWgsl(false);

/** Full composed `shader-f16` WGSL source for `ValleyMistPass`. */
export const VALLEY_MIST_SHADER_F16_WGSL = buildValleyMistShaderWgsl(true);

export { VALLEY_MIST_HDR_CAP, VALLEY_MIST_PASS_ORDER };

export class ValleyMistPass implements RenderPass {
  /** `?flags=cylinder-light-sources`: a closed cylinder's light comes from its own sources (`frameLightAtInto`), as the frame light does. */
  #cylinderSources = false;

  /** Called by the Renderer with the page flags each time the pass is mounted, before its first `encode`. */
  setRenderFlags(flags: ReadonlySet<string>): void {
    this.#cylinderSources = flags.has(CYLINDER_LIGHT_SOURCES_FLAG);
  }

  readonly name = 'valley-mist';
  readonly order = VALLEY_MIST_PASS_ORDER;

  #initToken = 0;
  #device: GPUDevice | null = null;
  #pipeline: GPURenderPipeline | null = null;
  #readOnlyDepthPipeline: GPURenderPipeline | null = null;
  #layout: GPUBindGroupLayout | null = null;
  #paramsBuffer: GPUBuffer | null = null;
  #bindGroup: GPUBindGroup | null = null;
  #boundFrameUniforms: GPUBuffer | null = null;
  #boundDepthView: GPUTextureView | null = null;
  #ring: RingSpec | null = null;
  #reducedMotion = false;
  #explicitTimeS: number | null = null;
  #debugOverride: ValleyMistDebugOverride | null = null;
  #usedF16 = false;

  readonly #uniforms = new Float32Array(VALLEY_MIST_UNIFORM_FLOATS);
  readonly #uniformWords = new Uint32Array(
    this.#uniforms.buffer,
    this.#uniforms.byteOffset,
    VALLEY_MIST_UNIFORM_FLOATS,
  );
  readonly #lastUploadedUniformWords = new Uint32Array(VALLEY_MIST_UNIFORM_FLOATS);
  #hasUploadedUniforms = false;
  readonly #scratchLight = createLightSample();
  readonly #sunDirScratch: [number, number, number] = [0, 0, 1];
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
  readonly #roPassDesc: GPURenderPassDescriptor;

  /** True when the last frame issued a fullscreen valley mist draw. */
  lastDrawn = false;
  /** True when the last frame coalesced into `ctx.sharedColorPass`. */
  lastCoalesced = false;
  /** True when the active pipeline was compiled with hardware `shader-f16`. */
  lastUsedF16 = false;
  /** Uniform bytes written to GPU on the last frame (`0` when bit-exact unchanged). */
  lastUploadedBytes = 0;

  constructor(opts: ValleyMistOptions = {}) {
    this.#reducedMotion = Boolean(opts.reducedMotion);
    this.#passDesc = {
      label: 'valley-mist',
      colorAttachments: [this.#colorAttachment],
    };
    this.#roPassDesc = {
      label: 'valley-mist',
      colorAttachments: [this.#colorAttachment],
      depthStencilAttachment: this.#depthAttachment,
    };
  }

  get usedF16(): boolean {
    return this.#usedF16;
  }

  setReducedMotion(enabled: boolean): void {
    this.#reducedMotion = Boolean(enabled);
  }

  get reducedMotion(): boolean {
    return this.#reducedMotion;
  }

  get usingF16(): boolean {
    return this.#usedF16;
  }

  setAnimationTime(timeS: number | null): void {
    if (timeS !== null && !Number.isFinite(timeS)) return;
    this.#explicitTimeS = timeS;
  }

  setDebugOverride(override: ValleyMistDebugOverride | null): void {
    this.#debugOverride = override;
  }

  async init(device: GPUDevice, ring: RingSpec): Promise<void> {
    this.destroy();
    ++this.#initToken;
    this.#device = device;
    this.#ring = ring && typeof ring === 'object' ? ring : null;
  }

  /** Lazily pre-compiles GPU pipelines asynchronously (no-op if already compiled or destroyed). */
  warmupGpu(): Promise<void> {
    if (!this.#device || this.#pipeline !== null) {
      return Promise.resolve();
    }
    return this.#compileGpuResources(this.#device, this.#initToken);
  }

  async #compileGpuResources(device: GPUDevice, token: number): Promise<void> {
    const isStale = () => token !== this.#initToken || this.#pipeline !== null;
    const layout = device.createBindGroupLayout({
      label: 'valley-mist',
      entries: [
        {
          binding: 0,
          visibility: GPU_STAGE_VERTEX | GPU_STAGE_FRAGMENT,
          buffer: { type: 'uniform' },
        },
        {
          binding: 1,
          visibility: GPU_STAGE_VERTEX | GPU_STAGE_FRAGMENT,
          buffer: { type: 'uniform' },
        },
        sceneDepthLayoutEntry(device, 2, GPU_STAGE_VERTEX | GPU_STAGE_FRAGMENT),
      ],
    });
    const pipelineLayout = device.createPipelineLayout({ bindGroupLayouts: [layout] });
    const targets: GPUColorTargetState[] = [
      {
        format: SCENE_COLOR_FORMAT,
        blend: {
          color: {
            srcFactor: 'one',
            dstFactor: 'one-minus-src-alpha',
            operation: 'add',
          },
          alpha: { srcFactor: 'zero', dstFactor: 'one', operation: 'add' },
        },
      },
    ];
    const primitive: GPUPrimitiveState = { topology: 'triangle-list', cullMode: 'none' };

    let useF16 = device.features?.has?.('shader-f16') === true;
    let depthless: GPURenderPipeline | null = null;
    let readOnlyDepth: GPURenderPipeline | null = null;
    try {
      for (let attempt = 0; attempt < 2; attempt++) {
        try {
          const module = device.createShaderModule({
            label: useF16 ? 'valley-mist-f16' : 'valley-mist-f32',
            code: adaptSceneDepthWgsl(buildValleyMistShaderWgsl(useF16), featureLevelOf(device), [
              'depthTex',
            ]),
          });
          [depthless, readOnlyDepth] = await Promise.all([
            createPipeline(device, {
              label: 'valley-mist',
              layout: pipelineLayout,
              vertex: { module, entryPoint: 'vs' },
              fragment: { module, entryPoint: 'fs', targets },
              primitive,
            }),
            createPipeline(device, {
              label: 'valley-mist (ro-depth)',
              layout: pipelineLayout,
              vertex: { module, entryPoint: 'vs', constants: { VM_HW_DEPTH: 1 } },
              fragment: { module, entryPoint: 'fs', targets },
              primitive,
              depthStencil: {
                format: SCENE_DEPTH_FORMAT,
                depthWriteEnabled: false,
                depthCompare: 'less',
              },
            }),
          ]);
          if (isStale()) {
            return;
          }
          break;
        } catch (err) {
          if (isStale()) return;
          if (useF16 && attempt === 0) {
            useF16 = false;
            depthless = null;
            readOnlyDepth = null;
            continue;
          }
          throw err;
        }
      }
    } catch (err) {
      if (token === this.#initToken && !this.#pipeline) {
        this.destroy();
      }
      throw err;
    }
    if (!depthless || !readOnlyDepth || isStale()) {
      return;
    }

    let paramsBuffer: GPUBuffer | null = null;
    try {
      paramsBuffer = device.createBuffer({
        label: 'valley-mist-uniforms',
        size: VALLEY_MIST_UNIFORM_BYTES,
        usage: GPU_USAGE_UNIFORM | GPU_USAGE_COPY_DST,
      });
    } catch (err) {
      safeDestroy(paramsBuffer);
      if (token === this.#initToken && !this.#pipeline) {
        this.destroy();
      }
      throw err;
    }
    if (isStale()) {
      safeDestroy(paramsBuffer);
      return;
    }

    this.#layout = layout;
    this.#paramsBuffer = paramsBuffer;
    this.#pipeline = depthless;
    this.#readOnlyDepthPipeline = readOnlyDepth;
    this.#usedF16 = useF16;
    this.#hasUploadedUniforms = false;
    this.lastUsedF16 = useF16;
  }

  #compileGpuResourcesSync(device: GPUDevice): boolean {
    if (this.#pipeline && this.#layout && this.#paramsBuffer) return true;
    if (typeof device.createRenderPipeline !== 'function') {
      void this.#compileGpuResources(device, this.#initToken).catch(() => {});
      return false;
    }
    let paramsBuffer: GPUBuffer | null = null;
    try {
      const layout = device.createBindGroupLayout({
        label: 'valley-mist',
        entries: [
          {
            binding: 0,
            visibility: GPU_STAGE_VERTEX | GPU_STAGE_FRAGMENT,
            buffer: { type: 'uniform' },
          },
          {
            binding: 1,
            visibility: GPU_STAGE_VERTEX | GPU_STAGE_FRAGMENT,
            buffer: { type: 'uniform' },
          },
          sceneDepthLayoutEntry(device, 2, GPU_STAGE_VERTEX | GPU_STAGE_FRAGMENT),
        ],
      });
      const pipelineLayout = device.createPipelineLayout({ bindGroupLayouts: [layout] });
      const targets: GPUColorTargetState[] = [
        {
          format: SCENE_COLOR_FORMAT,
          blend: {
            color: {
              srcFactor: 'one',
              dstFactor: 'one-minus-src-alpha',
              operation: 'add',
            },
            alpha: { srcFactor: 'zero', dstFactor: 'one', operation: 'add' },
          },
        },
      ];
      const primitive: GPUPrimitiveState = { topology: 'triangle-list', cullMode: 'none' };
      const buildSync = (f16: boolean) => {
        const module = device.createShaderModule({
          label: f16 ? 'valley-mist-f16' : 'valley-mist-f32',
          code: adaptSceneDepthWgsl(buildValleyMistShaderWgsl(f16), featureLevelOf(device), [
            'depthTex',
          ]),
        });
        return {
          depthless: device.createRenderPipeline({
            label: 'valley-mist',
            layout: pipelineLayout,
            vertex: { module, entryPoint: 'vs' },
            fragment: { module, entryPoint: 'fs', targets },
            primitive,
          }),
          readOnlyDepth: device.createRenderPipeline({
            label: 'valley-mist (ro-depth)',
            layout: pipelineLayout,
            vertex: { module, entryPoint: 'vs', constants: { VM_HW_DEPTH: 1 } },
            fragment: { module, entryPoint: 'fs', targets },
            primitive,
            depthStencil: {
              format: SCENE_DEPTH_FORMAT,
              depthWriteEnabled: false,
              depthCompare: 'less',
            },
          }),
        };
      };
      let useF16 = device.features?.has?.('shader-f16') === true;
      let built: { depthless: GPURenderPipeline; readOnlyDepth: GPURenderPipeline };
      try {
        built = buildSync(useF16);
      } catch {
        if (!useF16) return false;
        useF16 = false;
        built = buildSync(false);
      }
      paramsBuffer = device.createBuffer({
        label: 'valley-mist-uniforms',
        size: VALLEY_MIST_UNIFORM_BYTES,
        usage: GPU_USAGE_UNIFORM | GPU_USAGE_COPY_DST,
      });
      this.#layout = layout;
      this.#paramsBuffer = paramsBuffer;
      this.#pipeline = built.depthless;
      this.#readOnlyDepthPipeline = built.readOnlyDepth;
      this.#usedF16 = useF16;
      this.#hasUploadedUniforms = false;
      this.lastUsedF16 = useF16;
      return true;
    } catch {
      safeDestroy(paramsBuffer);
      return false;
    }
  }

  setRing(ring: RingSpec): void {
    this.#ring = ring && typeof ring === 'object' ? ring : null;
  }

  encode(ctx: FrameContext): void {
    this.lastDrawn = false;
    this.lastCoalesced = false;
    this.lastUploadedBytes = 0;
    const device = this.#device;
    const ring = this.#ring ?? ctx?.ring;
    const hifiCtx = ctx as HifiFrameContext | undefined;
    const shared = hifiCtx?.sharedColorPass;
    const canCoalesce = Boolean(shared?.encoder && (!shared.hasDepth || shared.hasReadOnlyDepth));
    const hasStandalone = Boolean(
      ctx?.colorView && ctx.encoder && typeof ctx.encoder.beginRenderPass === 'function',
    );
    if (
      !device ||
      !ring ||
      !ctx?.view ||
      !ctx.depthView ||
      !ctx.frameUniforms ||
      (!canCoalesce && !hasStandalone)
    ) {
      return;
    }

    const targets = hifiCtx?.targets;
    const rawW =
      targets?.internalWidth !== undefined &&
      Number.isFinite(targets.internalWidth) &&
      targets.internalWidth >= 1
        ? targets.internalWidth
        : ctx.width;
    const rawH =
      targets?.internalHeight !== undefined &&
      Number.isFinite(targets.internalHeight) &&
      targets.internalHeight >= 1
        ? targets.internalHeight
        : ctx.height;
    if (!Number.isFinite(rawW) || !Number.isFinite(rawH) || rawW < 1 || rawH < 1) {
      return;
    }

    const camH = Number.isFinite(ctx.view.h) ? ctx.view.h : Number.NaN;
    const camAbsS = wrapValleyMistAbsS(ctx.view, ring.circumferenceM);
    const camU = Number.isFinite(ctx.view.u) ? ctx.view.u : 0;
    const rawLightTime = this.#reducedMotion ? (ctx.view.timeS ?? 0) : ctx.timeS;
    const lightTimeS = Number.isFinite(rawLightTime) ? rawLightTime : 0;
    frameLightAtInto(ring, camAbsS, camU, lightTimeS, this.#scratchLight, this.#cylinderSources);

    const override = this.#debugOverride;
    const sunVis = Number.isFinite(this.#scratchLight.sunVisible)
      ? this.#scratchLight.sunVisible
      : 0;
    const skyLight = Number.isFinite(this.#scratchLight.skyLight) ? this.#scratchLight.skyLight : 0;
    const rawSunZ = Number.isFinite(this.#scratchLight.sunDirLocal[2])
      ? this.#scratchLight.sunDirLocal[2]
      : 1;
    const sunDirZ =
      override?.sunDirZ !== undefined && Number.isFinite(override.sunDirZ)
        ? override.sunDirZ
        : rawSunZ;

    if (shouldSkipValleyMist(ring, sunDirZ, camH, override, ctx.view)) {
      return;
    }

    const atmoDensity =
      typeof ring.atmosphere?.density === 'number' && Number.isFinite(ring.atmosphere.density)
        ? ring.atmosphere.density
        : 0;
    const mistStrength =
      override?.mistStrength !== undefined && Number.isFinite(override.mistStrength)
        ? override.mistStrength
        : computeValleyMistStrength(sunDirZ, sunVis, skyLight, atmoDensity);
    if (mistStrength <= 1e-4) {
      return;
    }

    if (!this.#pipeline && !this.#compileGpuResourcesSync(device)) {
      return;
    }
    const pipeline = this.#pipeline;
    const layout = this.#layout;
    const paramsBuffer = this.#paramsBuffer;
    if (!pipeline || !layout || !paramsBuffer) {
      return;
    }
    const sharedPipe = resolveSharedColorPipeline(shared, pipeline, this.#readOnlyDepthPipeline);
    const hasShared = Boolean(shared?.encoder && sharedPipe);
    if (!hasShared && !hasStandalone) {
      return;
    }

    this.#sunDirScratch[0] = this.#scratchLight.sunDirLocal[0];
    this.#sunDirScratch[1] = this.#scratchLight.sunDirLocal[1];
    this.#sunDirScratch[2] = sunDirZ;

    const warmth = computeAtmosWarmth(ring.light?.kind ?? 'sun', sunVis, sunDirZ);
    const rawAnimTimeS =
      override?.timeS ??
      this.#explicitTimeS ??
      (ctx as FrameContext & { waterTimeS?: number }).waterTimeS ??
      ctx.timeS;
    const animTimeS = Number.isFinite(rawAnimTimeS) ? rawAnimTimeS : 0;
    const rawWindS = (ctx as FrameContext & { windS?: number }).windS;
    const rawWindU = (ctx as FrameContext & { windU?: number }).windU;

    packValleyMistUniforms(this.#uniforms, {
      camAbsS,
      camU,
      camH,
      animTimeS,
      mistStrength,
      sunDir: this.#sunDirScratch,
      sunVis,
      starRGB: ring.star?.colorRGB ?? DEFAULT_STAR_RGB,
      warmth: Number.isFinite(warmth) ? warmth : 0,
      tintRGB: ring.atmosphere?.tintRGB ?? DEFAULT_TINT_RGB,
      skyLight,
      windS: rawWindS !== undefined && Number.isFinite(rawWindS) ? rawWindS : 2.2,
      windU: rawWindU !== undefined && Number.isFinite(rawWindU) ? rawWindU : 0.6,
      radiusM: ring.radiusM,
      reducedMotion: this.#reducedMotion,
    });

    let uniformsChanged = !this.#hasUploadedUniforms;
    if (!uniformsChanged) {
      for (let i = 0; i < VALLEY_MIST_UNIFORM_FLOATS; i++) {
        if (this.#uniformWords[i] !== this.#lastUploadedUniformWords[i]) {
          uniformsChanged = true;
          break;
        }
      }
    }
    if (uniformsChanged) {
      device.queue.writeBuffer(paramsBuffer, 0, this.#uniforms);
      this.#lastUploadedUniformWords.set(this.#uniformWords);
      this.#hasUploadedUniforms = true;
      this.lastUploadedBytes = VALLEY_MIST_UNIFORM_BYTES;
    }

    if (
      !this.#bindGroup ||
      this.#boundFrameUniforms !== ctx.frameUniforms ||
      this.#boundDepthView !== ctx.depthView
    ) {
      this.#bindGroup = device.createBindGroup({
        label: 'valley-mist',
        layout,
        entries: [
          { binding: 0, resource: { buffer: ctx.frameUniforms } },
          { binding: 1, resource: { buffer: paramsBuffer } },
          { binding: 2, resource: sceneDepthView(device, ctx.depthView) },
        ],
      });
      this.#boundFrameUniforms = ctx.frameUniforms;
      this.#boundDepthView = ctx.depthView;
    }

    if (hasShared && shared && sharedPipe) {
      applySharedColorViewport(
        shared.encoder,
        targets?.internalWidth,
        targets?.internalHeight,
        ctx.width,
        ctx.height,
      );
      shared.encoder.setPipeline(sharedPipe);
      shared.encoder.setBindGroup(0, this.#bindGroup);
      shared.encoder.draw(3, 1);
      this.lastDrawn = true;
      this.lastCoalesced = true;
      return;
    }

    const roDepthPipe = this.#readOnlyDepthPipeline;
    let rp: GPURenderPassEncoder | null = null;
    try {
      this.#colorAttachment.view = ctx.colorView;
      if (roDepthPipe) {
        this.#depthAttachment.view = ctx.depthView;
      }
      rp = ctx.encoder.beginRenderPass(roDepthPipe ? this.#roPassDesc : this.#passDesc);
      applySharedColorViewport(
        rp,
        targets?.internalWidth,
        targets?.internalHeight,
        ctx.width,
        ctx.height,
      );
      rp.setPipeline(roDepthPipe ?? pipeline);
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
    const paramsBuffer = this.#paramsBuffer;
    ++this.#initToken;
    this.#paramsBuffer = null;
    this.#pipeline = null;
    this.#readOnlyDepthPipeline = null;
    this.#layout = null;
    this.#bindGroup = null;
    this.#boundFrameUniforms = null;
    this.#boundDepthView = null;
    this.#colorAttachment.view = undefined as unknown as GPUTextureView;
    this.#depthAttachment.view = undefined as unknown as GPUTextureView;
    this.#device = null;
    this.#usedF16 = false;
    this.#hasUploadedUniforms = false;
    this.lastDrawn = false;
    this.lastCoalesced = false;
    this.lastUsedF16 = false;
    this.lastUploadedBytes = 0;
    safeDestroy(paramsBuffer);
  }
}

export function createValleyMistPass(opts: ValleyMistOptions = {}): ValleyMistPass {
  return new ValleyMistPass(opts);
}

const factory: RenderPassFactory = () => createValleyMistPass();
export default factory;
