// Auto-discovered deep-twilight electric-blue mesospheric noctilucent wave clouds pass
// (`?flags=noctilucent-clouds`, unused order 366 = PASS_ORDER.clouds + 56).
// Coalesces directly into depthless & `hasReadOnlyDepth` `ctx.sharedColorPass` via
// `createSharedColorPipelines`/`resolveSharedColorPipeline` with HiFi-TAA-safe
// `applySharedColorViewport(shared.encoder, targets?.internalWidth, targets?.internalHeight, ctx.width, ctx.height)`,
// `depthWriteEnabled: false`, `shader-f16` + `f32` fallback, zero per-frame allocations, and strict 0-draw skips.

import type {
  FrameContext,
  RenderPass,
  RenderPassFactory,
  RingSpec,
  ViewState,
} from '@arcward/core';
import { createLightSample } from '@arcward/light';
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
import { composeWgsl } from '../wgsl/index.ts';
import {
  NOCTILUCENT_CLOUDS_FLAG,
  NOCTILUCENT_CLOUDS_PASS_ORDER,
  NOCTILUCENT_UNIFORM_BYTES,
  NOCTILUCENT_UNIFORM_FLOATS,
  NOCTILUCENT_VERTEX_COUNT,
  type NoctilucentPackResult,
  type NoctilucentPassStats,
  type NoctilucentSkipReason,
  packNoctilucentCloudsInto,
  wrapNoctilucentCloudsAbsS,
} from './model.ts';
import noctilucentBodyWgsl from './noctilucent-clouds.wgsl?raw';

/** Feature flag gating deep-twilight mesospheric noctilucent wave clouds (`?flags=noctilucent-clouds`). */
export const flag = NOCTILUCENT_CLOUDS_FLAG;
export { NOCTILUCENT_CLOUDS_PASS_ORDER };

const GPU_STAGE_VERTEX = 0x1;
const GPU_STAGE_FRAGMENT = 0x2;
const GPU_USAGE_COPY_DST = 0x08;
const GPU_USAGE_UNIFORM = 0x40;

const NC_F32_ALIASES = 'alias ncf16 = f32;\nalias ncvec3 = vec3<f32>;';
const NC_F16_ALIASES = 'enable f16;\nalias ncf16 = f16;\nalias ncvec3 = vec3<f16>;';

/** Composes WGSL for `NoctilucentCloudsPass` (`shader-f16` or `f32` fallback). */
export function buildNoctilucentCloudsShaderWgsl(useF16 = false): string {
  return composeWgsl(useF16 ? NC_F16_ALIASES : NC_F32_ALIASES, noctilucentBodyWgsl);
}

/** Full composed WGSL source (`f32` fallback exported for unit/static checks). */
export const NOCTILUCENT_CLOUDS_SHADER_WGSL = buildNoctilucentCloudsShaderWgsl(false);

/** Full composed `shader-f16` WGSL source exported for unit/static checks. */
export const NOCTILUCENT_CLOUDS_SHADER_F16_WGSL = buildNoctilucentCloudsShaderWgsl(true);

function safeDestroy(resource: { destroy(): void } | null | undefined): void {
  try {
    resource?.destroy();
  } catch {
    // Ignore device-lost / double-destroy errors during teardown.
  }
}

export interface NoctilucentCloudsPassOptions {
  readonly active?: boolean;
  readonly reducedMotion?: boolean;
}

export interface NoctilucentCloudsDebugOverride {
  readonly sunDir?: readonly [number, number, number] | null;
}

export class NoctilucentCloudsPass implements RenderPass {
  /** `?flags=cylinder-light-sources`: a closed cylinder's light comes from its own sources (`frameLightAtInto`), as the frame light does. */
  #cylinderSources = false;

  /** Called by the Renderer with the page flags each time the pass is mounted, before its first `encode`. */
  setRenderFlags(flags: ReadonlySet<string>): void {
    this.#cylinderSources = flags.has(CYLINDER_LIGHT_SOURCES_FLAG);
  }

  readonly name = 'noctilucent-clouds';
  readonly order = NOCTILUCENT_CLOUDS_PASS_ORDER;

  #initToken = 0;
  #device: GPUDevice | null = null;
  #depthlessPipeline: GPURenderPipeline | null = null;
  #readOnlyDepthPipeline: GPURenderPipeline | null = null;
  #layout: GPUBindGroupLayout | null = null;
  #uniformBuffer: GPUBuffer | null = null;
  #bindGroup: GPUBindGroup | null = null;
  #boundDepthView: GPUTextureView | null = null;
  #ring: RingSpec | null = null;

  #active: boolean;
  #reducedMotion: boolean;
  #sunDirOverride: readonly [number, number, number] | null = null;
  #usedF16 = false;

  readonly #lightSample = createLightSample();
  readonly #sunDirScratch: [number, number, number] = [0.985, 0, -0.175];
  readonly #packInput: {
    ring: RingSpec | null;
    view: Readonly<ViewState>;
    width: number;
    height: number;
    sunDir: readonly [number, number, number];
    timeS: number;
    active: boolean;
    reducedMotion: boolean;
  } = {
    ring: null,
    view: undefined as unknown as Readonly<ViewState>,
    width: 0,
    height: 0,
    sunDir: [0.985, 0, -0.175],
    timeS: 0,
    active: true,
    reducedMotion: false,
  };
  readonly #packResult: NoctilucentPackResult = { skipReason: 'uninitialized', strength: 0 };
  readonly #uniforms = new Float32Array(NOCTILUCENT_UNIFORM_FLOATS);
  readonly #uniformU32 = new Uint32Array(
    this.#uniforms.buffer,
    this.#uniforms.byteOffset,
    NOCTILUCENT_UNIFORM_FLOATS,
  );
  readonly #lastUniformU32 = new Uint32Array(NOCTILUCENT_UNIFORM_FLOATS);
  #hasUploadedUniforms = false;
  readonly #stats: NoctilucentPassStats = {
    drawCalls: 0,
    lastCoalesced: false,
    lastSkipReason: 'uninitialized',
    lastStrength: 0,
    usedF16: false,
    lastUploadedBytes: 0,
  };

  readonly #colorAttachment: GPURenderPassColorAttachment = {
    view: undefined as unknown as GPUTextureView,
    loadOp: 'load',
    storeOp: 'store',
  };
  readonly #passDesc: GPURenderPassDescriptor;

  constructor(opts: NoctilucentCloudsPassOptions = {}) {
    this.#active = opts.active ?? true;
    this.#reducedMotion = opts.reducedMotion ?? false;
    this.#passDesc = {
      label: 'noctilucent-clouds',
      colorAttachments: [this.#colorAttachment],
    };
  }

  get stats(): Readonly<NoctilucentPassStats> {
    return this.#stats;
  }

  get active(): boolean {
    return this.#active;
  }

  setActive(active: boolean): void {
    this.#active = !!active;
  }

  get reducedMotion(): boolean {
    return this.#reducedMotion;
  }

  setReducedMotion(reduced: boolean): void {
    this.#reducedMotion = !!reduced;
  }

  setDebugOverride(override: NoctilucentCloudsDebugOverride): void {
    if ('sunDir' in override) {
      const sd = override.sunDir;
      if (sd && sd.length === 3 && sd.every((n) => Number.isFinite(n))) {
        const len = Math.hypot(sd[0], sd[1], sd[2]);
        this.#sunDirOverride = len > 1e-5 ? [sd[0] / len, sd[1] / len, sd[2] / len] : null;
      } else {
        this.#sunDirOverride = null;
      }
    }
  }

  async init(device: GPUDevice, ring: RingSpec): Promise<void> {
    ++this.#initToken;
    this.#ring = ring;
    this.#destroyResources();
    this.#device = device;
  }

  /** Lazily pre-compiles GPU pipelines asynchronously (no-op if already compiled or destroyed). */
  warmupGpu(): Promise<void> {
    if (!this.#device || this.#depthlessPipeline !== null) {
      return Promise.resolve();
    }
    return this.#compileGpuResources(this.#device, this.#initToken);
  }

  async #compileGpuResources(device: GPUDevice, token: number): Promise<void> {
    const isStale = () => token !== this.#initToken || this.#depthlessPipeline !== null;
    let uniformBuffer: GPUBuffer | null = null;
    try {
      const wantsF16 = device.features?.has('shader-f16') === true;
      const layout = device.createBindGroupLayout({
        label: 'noctilucent-clouds.bgl',
        entries: [
          {
            binding: 0,
            visibility: GPU_STAGE_VERTEX | GPU_STAGE_FRAGMENT,
            buffer: { type: 'uniform' },
          },
          sceneDepthLayoutEntry(device, 1, GPU_STAGE_VERTEX | GPU_STAGE_FRAGMENT),
        ],
      });
      const pipelineLayout = device.createPipelineLayout({
        label: 'noctilucent-clouds.layout',
        bindGroupLayouts: [layout],
      });
      const targets: GPUColorTargetState[] = [
        {
          format: SCENE_COLOR_FORMAT,
          blend: {
            color: {
              operation: 'add',
              srcFactor: 'one',
              dstFactor: 'one',
            },
            alpha: {
              operation: 'add',
              srcFactor: 'zero',
              dstFactor: 'one',
            },
          },
        },
      ];

      const compilePipe = async (desc: GPURenderPipelineDescriptor): Promise<GPURenderPipeline> => {
        if (typeof device.createRenderPipelineAsync === 'function') {
          try {
            return await device.createRenderPipelineAsync(desc);
          } catch (asyncErr) {
            if (isStale()) throw asyncErr;
            if (typeof device.createRenderPipeline === 'function') {
              return device.createRenderPipeline(desc);
            }
            throw asyncErr;
          }
        }
        return device.createRenderPipeline(desc);
      };

      const buildPipelines = async (
        enableF16: boolean,
      ): Promise<{
        depthlessPipe: GPURenderPipeline;
        readOnlyDepthPipe: GPURenderPipeline;
      } | null> => {
        const module = device.createShaderModule({
          label: enableF16 ? 'noctilucent-clouds.shader.f16' : 'noctilucent-clouds.shader',
          code: adaptSceneDepthWgsl(
            buildNoctilucentCloudsShaderWgsl(enableF16),
            featureLevelOf(device),
            ['depthTex'],
          ),
        });
        const depthlessDesc: GPURenderPipelineDescriptor = {
          label: 'noctilucent-clouds.pipeline',
          layout: pipelineLayout,
          vertex: { module, entryPoint: 'vs', constants: { NC_HW_DEPTH: 0 } },
          fragment: {
            module,
            entryPoint: 'fs',
            constants: { NC_HW_DEPTH: 0 },
            targets,
          },
          primitive: { topology: 'triangle-list', cullMode: 'none' },
        };
        const roDepthDesc: GPURenderPipelineDescriptor = {
          label: 'noctilucent-clouds.pipeline (ro-depth)',
          layout: pipelineLayout,
          vertex: { module, entryPoint: 'vs', constants: { NC_HW_DEPTH: 1 } },
          fragment: {
            module,
            entryPoint: 'fs',
            constants: { NC_HW_DEPTH: 1 },
            targets,
          },
          primitive: { topology: 'triangle-list', cullMode: 'none' },
          depthStencil: {
            format: SCENE_DEPTH_FORMAT,
            depthWriteEnabled: false,
            depthCompare: 'greater-equal',
          },
        };
        const [depthlessPipe, readOnlyDepthPipe] = await Promise.all([
          compilePipe(depthlessDesc),
          compilePipe(roDepthDesc),
        ]);
        if (isStale()) return null;
        return { depthlessPipe, readOnlyDepthPipe };
      };

      let useF16 = wantsF16;
      let built: {
        depthlessPipe: GPURenderPipeline;
        readOnlyDepthPipe: GPURenderPipeline;
      } | null;
      try {
        built = await buildPipelines(useF16);
      } catch (err) {
        if (!useF16 || isStale()) throw err;
        useF16 = false;
        built = await buildPipelines(false);
      }
      if (!built || isStale()) return;

      uniformBuffer = device.createBuffer({
        label: 'noctilucent-clouds.uniforms',
        size: NOCTILUCENT_UNIFORM_BYTES,
        usage: GPU_USAGE_UNIFORM | GPU_USAGE_COPY_DST,
      });

      if (isStale()) {
        safeDestroy(uniformBuffer);
        return;
      }

      this.#layout = layout;
      this.#depthlessPipeline = built.depthlessPipe;
      this.#readOnlyDepthPipeline = built.readOnlyDepthPipe;
      this.#uniformBuffer = uniformBuffer;
      this.#hasUploadedUniforms = false;
      this.#usedF16 = useF16;
      this.#stats.usedF16 = useF16;
      this.#stats.lastSkipReason = 'ok';
      this.#stats.lastUploadedBytes = 0;
    } catch (err) {
      safeDestroy(uniformBuffer);
      throw err;
    }
  }

  #compileGpuResourcesSync(device: GPUDevice): boolean {
    if (this.#depthlessPipeline && this.#uniformBuffer && this.#layout) return true;
    if (typeof device.createRenderPipeline !== 'function') {
      void this.#compileGpuResources(device, this.#initToken).catch(() => {});
      return false;
    }
    let uniformBuffer: GPUBuffer | null = null;
    try {
      const wantsF16 = device.features?.has('shader-f16') === true;
      const layout = device.createBindGroupLayout({
        label: 'noctilucent-clouds.bgl',
        entries: [
          {
            binding: 0,
            visibility: GPU_STAGE_VERTEX | GPU_STAGE_FRAGMENT,
            buffer: { type: 'uniform' },
          },
          sceneDepthLayoutEntry(device, 1, GPU_STAGE_VERTEX | GPU_STAGE_FRAGMENT),
        ],
      });
      const pipelineLayout = device.createPipelineLayout({
        label: 'noctilucent-clouds.layout',
        bindGroupLayouts: [layout],
      });
      const targets: GPUColorTargetState[] = [
        {
          format: SCENE_COLOR_FORMAT,
          blend: {
            color: { operation: 'add', srcFactor: 'one', dstFactor: 'one' },
            alpha: { operation: 'add', srcFactor: 'zero', dstFactor: 'one' },
          },
        },
      ];
      const buildSync = (enableF16: boolean) => {
        const module = device.createShaderModule({
          label: enableF16 ? 'noctilucent-clouds.shader.f16' : 'noctilucent-clouds.shader',
          code: adaptSceneDepthWgsl(
            buildNoctilucentCloudsShaderWgsl(enableF16),
            featureLevelOf(device),
            ['depthTex'],
          ),
        });
        return {
          depthlessPipe: device.createRenderPipeline({
            label: 'noctilucent-clouds.pipeline',
            layout: pipelineLayout,
            vertex: { module, entryPoint: 'vs', constants: { NC_HW_DEPTH: 0 } },
            fragment: { module, entryPoint: 'fs', constants: { NC_HW_DEPTH: 0 }, targets },
            primitive: { topology: 'triangle-list', cullMode: 'none' },
          }),
          readOnlyDepthPipe: device.createRenderPipeline({
            label: 'noctilucent-clouds.pipeline (ro-depth)',
            layout: pipelineLayout,
            vertex: { module, entryPoint: 'vs', constants: { NC_HW_DEPTH: 1 } },
            fragment: { module, entryPoint: 'fs', constants: { NC_HW_DEPTH: 1 }, targets },
            primitive: { topology: 'triangle-list', cullMode: 'none' },
            depthStencil: {
              format: SCENE_DEPTH_FORMAT,
              depthWriteEnabled: false,
              depthCompare: 'greater-equal',
            },
          }),
        };
      };
      let useF16 = wantsF16;
      let built: { depthlessPipe: GPURenderPipeline; readOnlyDepthPipe: GPURenderPipeline };
      try {
        built = buildSync(useF16);
      } catch {
        if (!useF16) return false;
        useF16 = false;
        built = buildSync(false);
      }
      uniformBuffer = device.createBuffer({
        label: 'noctilucent-clouds.uniforms',
        size: NOCTILUCENT_UNIFORM_BYTES,
        usage: GPU_USAGE_UNIFORM | GPU_USAGE_COPY_DST,
      });
      this.#layout = layout;
      this.#depthlessPipeline = built.depthlessPipe;
      this.#readOnlyDepthPipeline = built.readOnlyDepthPipe;
      this.#uniformBuffer = uniformBuffer;
      this.#hasUploadedUniforms = false;
      this.#usedF16 = useF16;
      this.#stats.usedF16 = useF16;
      this.#stats.lastSkipReason = 'ok';
      this.#stats.lastUploadedBytes = 0;
      return true;
    } catch {
      safeDestroy(uniformBuffer);
      return false;
    }
  }

  setRing(ring: RingSpec): void {
    this.#ring = ring;
  }

  encode(baseCtx: FrameContext): void {
    const ctx = baseCtx as HifiFrameContext;
    const device = this.#device;
    const shared = ctx?.sharedColorPass;
    const canCoalesce = Boolean(shared?.encoder && (!shared.hasDepth || shared.hasReadOnlyDepth));
    if (
      !device ||
      !ctx?.view ||
      !ctx.depthView ||
      (!canCoalesce &&
        (!ctx.colorView || !ctx.encoder || typeof ctx.encoder.beginRenderPass !== 'function'))
    ) {
      this.#recordSkip('uninitialized');
      return;
    }

    const targets = ctx.targets;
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
    if (!(rawW > 0) || !(rawH > 0)) {
      this.#recordSkip('zero-viewport');
      return;
    }

    const ring = ctx.ring ?? this.#ring;
    if (!ring) {
      this.#recordSkip('inactive');
      return;
    }

    if (this.#sunDirOverride !== null) {
      this.#sunDirScratch[0] = this.#sunDirOverride[0];
      this.#sunDirScratch[1] = this.#sunDirOverride[1];
      this.#sunDirScratch[2] = this.#sunDirOverride[2];
    } else {
      const safeViewTime = Number.isFinite(ctx.view.timeS) ? ctx.view.timeS : 0;
      const lightTimeS = this.#reducedMotion ? 0 : safeViewTime;
      const camS = wrapNoctilucentCloudsAbsS(ctx.view, ring.circumferenceM);
      const camU = Number.isFinite(ctx.view.u) ? ctx.view.u : 0;
      frameLightAtInto(ring, camS, camU, lightTimeS, this.#lightSample, this.#cylinderSources);
      this.#sunDirScratch[0] = this.#lightSample.sunDirLocal[0] ?? 1;
      this.#sunDirScratch[1] = this.#lightSample.sunDirLocal[1] ?? 0;
      this.#sunDirScratch[2] = this.#lightSample.sunDirLocal[2] ?? -0.17;
    }

    this.#packInput.ring = ring;
    this.#packInput.view = ctx.view;
    this.#packInput.width = rawW;
    this.#packInput.height = rawH;
    this.#packInput.sunDir = this.#sunDirScratch;
    this.#packInput.timeS = ctx.timeS;
    this.#packInput.active = this.#active;
    this.#packInput.reducedMotion = this.#reducedMotion;
    const packed = packNoctilucentCloudsInto(this.#packInput, this.#uniforms, this.#packResult);
    this.#packInput.ring = null;
    this.#packInput.view = undefined as unknown as Readonly<ViewState>;
    if (packed.skipReason !== 'ok') {
      this.#recordSkip(packed.skipReason);
      return;
    }

    if (!this.#depthlessPipeline && !this.#compileGpuResourcesSync(device)) {
      this.#recordSkip('uninitialized');
      return;
    }
    const depthless = this.#depthlessPipeline;
    const uniformBuf = this.#uniformBuffer;
    const layout = this.#layout;
    if (!depthless || !uniformBuf || !layout) {
      this.#recordSkip('uninitialized');
      return;
    }
    const sharedPipe = resolveSharedColorPipeline(shared, depthless, this.#readOnlyDepthPipeline);
    if (
      !sharedPipe &&
      (!ctx.colorView || !ctx.encoder || typeof ctx.encoder.beginRenderPass !== 'function')
    ) {
      this.#recordSkip('uninitialized');
      return;
    }

    let uploadedBytes = 0;
    let uniformsDirty = !this.#hasUploadedUniforms;
    if (!uniformsDirty) {
      for (let i = 0; i < NOCTILUCENT_UNIFORM_FLOATS; i++) {
        if (this.#uniformU32[i] !== this.#lastUniformU32[i]) {
          uniformsDirty = true;
          break;
        }
      }
    }
    if (uniformsDirty) {
      device.queue.writeBuffer(
        uniformBuf,
        0,
        this.#uniforms.buffer,
        this.#uniforms.byteOffset,
        NOCTILUCENT_UNIFORM_BYTES,
      );
      this.#lastUniformU32.set(this.#uniformU32);
      this.#hasUploadedUniforms = true;
      uploadedBytes = NOCTILUCENT_UNIFORM_BYTES;
    }

    if (!this.#bindGroup || this.#boundDepthView !== ctx.depthView) {
      this.#bindGroup = device.createBindGroup({
        label: 'noctilucent-clouds.bg',
        layout,
        entries: [
          { binding: 0, resource: { buffer: uniformBuf } },
          { binding: 1, resource: sceneDepthView(device, ctx.depthView) },
        ],
      });
      this.#boundDepthView = ctx.depthView;
    }

    if (shared && sharedPipe) {
      applySharedColorViewport(
        shared.encoder,
        ctx.targets?.internalWidth,
        ctx.targets?.internalHeight,
        ctx.width,
        ctx.height,
      );
      shared.encoder.setPipeline(sharedPipe);
      shared.encoder.setBindGroup(0, this.#bindGroup);
      shared.encoder.draw(NOCTILUCENT_VERTEX_COUNT, 1, 0, 0);
      this.#stats.drawCalls = 1;
      this.#stats.lastCoalesced = true;
      this.#stats.lastSkipReason = 'ok';
      this.#stats.lastStrength = packed.strength;
      this.#stats.usedF16 = this.#usedF16;
      this.#stats.lastUploadedBytes = uploadedBytes;
      return;
    }

    let pass: GPURenderPassEncoder | null = null;
    try {
      this.#colorAttachment.view = ctx.colorView;
      pass = ctx.encoder.beginRenderPass(this.#passDesc);
      applySharedColorViewport(
        pass,
        ctx.targets?.internalWidth,
        ctx.targets?.internalHeight,
        ctx.width,
        ctx.height,
      );
      pass.setPipeline(depthless);
      pass.setBindGroup(0, this.#bindGroup);
      pass.draw(NOCTILUCENT_VERTEX_COUNT, 1, 0, 0);
    } finally {
      try {
        pass?.end();
      } finally {
        this.#colorAttachment.view = undefined as unknown as GPUTextureView;
      }
    }

    this.#stats.drawCalls = 1;
    this.#stats.lastCoalesced = false;
    this.#stats.lastSkipReason = 'ok';
    this.#stats.lastStrength = packed.strength;
    this.#stats.usedF16 = this.#usedF16;
    this.#stats.lastUploadedBytes = uploadedBytes;
  }

  destroy(): void {
    this.#initToken++;
    this.#destroyResources();
    this.#device = null;
    this.#ring = null;
    this.#usedF16 = false;
    this.#stats.drawCalls = 0;
    this.#stats.lastCoalesced = false;
    this.#stats.lastSkipReason = 'uninitialized';
    this.#stats.lastStrength = 0;
    this.#stats.usedF16 = false;
    this.#stats.lastUploadedBytes = 0;
  }

  #recordSkip(reason: NoctilucentSkipReason): void {
    this.#stats.drawCalls = 0;
    this.#stats.lastCoalesced = false;
    this.#stats.lastSkipReason = reason;
    this.#stats.lastStrength = 0;
    this.#stats.lastUploadedBytes = 0;
  }

  #destroyResources(): void {
    safeDestroy(this.#uniformBuffer);
    this.#uniformBuffer = null;
    this.#bindGroup = null;
    this.#boundDepthView = null;
    this.#depthlessPipeline = null;
    this.#readOnlyDepthPipeline = null;
    this.#layout = null;
    this.#hasUploadedUniforms = false;
  }
}

export function createNoctilucentCloudsPass(
  opts: NoctilucentCloudsPassOptions = {},
): NoctilucentCloudsPass {
  return new NoctilucentCloudsPass(opts);
}

const factory: RenderPassFactory = () => createNoctilucentCloudsPass();
export default factory;
