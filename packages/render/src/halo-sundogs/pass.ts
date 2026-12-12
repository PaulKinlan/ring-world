// Auto-discovered 22-degree solar ice halo, twin prismatic parhelia (sun dogs) & upper tangent arc
// render pass (`?flags=halo-sundogs`, unused order 360 = PASS_ORDER.clouds + 50).
// Coalesces directly into depthless & `hasReadOnlyDepth` `ctx.sharedColorPass` via
// `createSharedColorPipelines`/`resolveSharedColorPipeline` with HiFi-TAA-safe
// `applySharedColorViewport(shared.encoder, targets?.internalWidth, targets?.internalHeight, ctx.width, ctx.height)`,
// `depthWriteEnabled: false`, `shader-f16` + `f32` fallback, zero per-frame allocations, and strict 0-draw skips.
import {
  emptyViewState,
  type FrameContext,
  type RenderPass,
  type RenderPassFactory,
  type RingSpec,
} from '@arcward/core';
import { createLightSample } from '@arcward/light';
import {
  applySharedColorViewport,
  createSharedColorPipelines,
  type HifiFrameContext,
  READ_ONLY_DEPTH_STENCIL,
  resolveSharedColorPipeline,
} from '../frame/hifi-hooks.ts';
import { SCENE_COLOR_FORMAT } from '../frame/targets.ts';
import { CYLINDER_LIGHT_SOURCES_FLAG } from '../sky/cylinder-sources.ts';
import { frameLightAtInto } from '../sky/light-compat.ts';
import { composeWgsl } from '../wgsl/index.ts';
import haloSundogsBodyWgsl from './halo-sundogs.wgsl?raw';
import {
  HALO_SUNDOGS_FLAG,
  HALO_SUNDOGS_PASS_ORDER,
  HALO_SUNDOGS_UNIFORM_BYTES,
  HALO_SUNDOGS_UNIFORM_FLOATS,
  HALO_SUNDOGS_VERTEX_COUNT,
  type HaloSundogsPackInput,
  type HaloSundogsPackResult,
  type HaloSundogsPassStats,
  type HaloSundogsSkipReason,
  packHaloSundogsInto,
  wrapHaloSundogsAbsS,
} from './model.ts';

/** Feature flag gating 22-degree solar ice halo & twin parhelia sun dogs (`?flags=halo-sundogs`). */
export const flag = HALO_SUNDOGS_FLAG;
export { HALO_SUNDOGS_PASS_ORDER };

const GPU_STAGE_VERTEX = 0x1;
const GPU_STAGE_FRAGMENT = 0x2;
const GPU_USAGE_COPY_DST = 0x08;
const GPU_USAGE_UNIFORM = 0x40;

const HS_F32_ALIASES = 'alias hsf16 = f32;\nalias hsvec3 = vec3<f32>;';
const HS_F16_ALIASES = 'enable f16;\nalias hsf16 = f16;\nalias hsvec3 = vec3<f16>;';

/** Composes WGSL for `HaloSundogsPass` (`shader-f16` or `f32` fallback). */
export function buildHaloSundogsShaderWgsl(useF16 = false): string {
  return composeWgsl(useF16 ? HS_F16_ALIASES : HS_F32_ALIASES, haloSundogsBodyWgsl);
}

/** Full composed WGSL source (`f32` fallback exported for unit/static checks). */
export const HALO_SUNDOGS_SHADER_WGSL = buildHaloSundogsShaderWgsl(false);

/** Full composed WGSL source (`shader-f16` variant exported for unit/static checks). */
export const HALO_SUNDOGS_SHADER_F16_WGSL = buildHaloSundogsShaderWgsl(true);

function safeDestroy(resource: { destroy(): void } | null | undefined): void {
  try {
    resource?.destroy();
  } catch {
    // Ignore device-lost / double-destroy errors during teardown.
  }
}

function clamp(v: number, lo: number, hi: number): number {
  return Math.min(hi, Math.max(lo, v));
}

export interface HaloSundogsPassOptions {
  readonly active?: boolean;
  readonly reducedMotion?: boolean;
  readonly overcast?: number;
}

export interface HaloSundogsDebugOverride {
  readonly sunDir?: readonly [number, number, number] | null;
  readonly sunVisible?: number | null;
  readonly overcast?: number | null;
}

export class HaloSundogsPass implements RenderPass {
  /** `?flags=cylinder-light-sources`: a closed cylinder's light comes from its own sources (`frameLightAtInto`), as the frame light does. */
  #cylinderSources = false;

  /** Called by the Renderer with the page flags each time the pass is mounted, before its first `encode`. */
  setRenderFlags(flags: ReadonlySet<string>): void {
    this.#cylinderSources = flags.has(CYLINDER_LIGHT_SOURCES_FLAG);
  }

  readonly name = 'halo-sundogs';
  readonly order = HALO_SUNDOGS_PASS_ORDER;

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
  #overcast: number;
  #sunDirOverride: readonly [number, number, number] | null = null;
  #sunVisOverride: number | null = null;
  #overcastOverride: number | null = null;
  #usedF16 = false;

  readonly #lightSample = createLightSample();
  readonly #sunDirScratch: [number, number, number] = [1, 0, 0.3];
  readonly #uniforms = new Float32Array(HALO_SUNDOGS_UNIFORM_FLOATS);
  readonly #uniformU32 = new Uint32Array(
    this.#uniforms.buffer,
    this.#uniforms.byteOffset,
    HALO_SUNDOGS_UNIFORM_FLOATS,
  );
  readonly #uploadedUniforms = new Uint32Array(HALO_SUNDOGS_UNIFORM_FLOATS);
  #hasUploadedUniforms = false;
  readonly #packInput: HaloSundogsPackInput = {
    ring: null,
    view: emptyViewState(),
    width: 0,
    height: 0,
    sunDir: this.#sunDirScratch,
    sunVisible: 0,
    overcast: 0,
    timeS: 0,
    active: true,
    reducedMotion: false,
  };
  readonly #packResult: HaloSundogsPackResult = {
    skipReason: 'uninitialized',
    strength: 0,
  };
  readonly #stats: HaloSundogsPassStats = {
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

  constructor(opts: HaloSundogsPassOptions = {}) {
    this.#active = opts.active ?? true;
    this.#reducedMotion = opts.reducedMotion ?? false;
    this.#overcast = Number.isFinite(opts.overcast) ? clamp(opts.overcast ?? 0, 0, 1) : 0;
    this.#passDesc = {
      label: 'halo-sundogs',
      colorAttachments: [this.#colorAttachment],
    };
  }

  get stats(): Readonly<HaloSundogsPassStats> {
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

  setOvercast(overcast: number): void {
    if (Number.isFinite(overcast)) {
      this.#overcast = clamp(overcast, 0, 1);
    }
  }

  setDebugOverride(override: HaloSundogsDebugOverride): void {
    if ('sunDir' in override) {
      const sd = override.sunDir;
      if (sd && sd.length === 3 && sd.every((n) => Number.isFinite(n))) {
        const len = Math.hypot(sd[0], sd[1], sd[2]);
        this.#sunDirOverride = len > 1e-5 ? [sd[0] / len, sd[1] / len, sd[2] / len] : null;
      } else {
        this.#sunDirOverride = null;
      }
    }
    if ('sunVisible' in override) {
      const sv = override.sunVisible;
      this.#sunVisOverride =
        sv !== null && sv !== undefined && Number.isFinite(sv) ? clamp(sv, 0, 1) : null;
    }
    if ('overcast' in override) {
      const oc = override.overcast;
      this.#overcastOverride =
        oc !== null && oc !== undefined && Number.isFinite(oc) ? clamp(oc, 0, 1) : null;
    }
  }

  async init(device: GPUDevice, ring: RingSpec): Promise<void> {
    ++this.#initToken;
    this.#ring = ring;
    this.#destroyResources();
    this.#device = device;
    this.#stats.lastSkipReason = 'ok';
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
      const wantsF16 =
        typeof device.features?.has === 'function' && device.features.has('shader-f16') === true;
      const layout = device.createBindGroupLayout({
        label: 'halo-sundogs.bgl',
        entries: [
          {
            binding: 0,
            visibility: GPU_STAGE_VERTEX | GPU_STAGE_FRAGMENT,
            buffer: { type: 'uniform' },
          },
          {
            binding: 1,
            visibility: GPU_STAGE_FRAGMENT,
            texture: { sampleType: 'depth' },
          },
        ],
      });
      const pipelineLayout = device.createPipelineLayout({
        label: 'halo-sundogs.layout',
        bindGroupLayouts: [layout],
      });
      const buildPipes = async (useF16: boolean) => {
        const module = device.createShaderModule({
          label: useF16 ? 'halo-sundogs.shader.f16' : 'halo-sundogs.shader',
          code: useF16 ? HALO_SUNDOGS_SHADER_F16_WGSL : HALO_SUNDOGS_SHADER_WGSL,
        });
        const desc: GPURenderPipelineDescriptor = {
          label: 'halo-sundogs.pipeline',
          layout: pipelineLayout,
          vertex: { module, entryPoint: 'vs' },
          fragment: {
            module,
            entryPoint: 'fs',
            targets: [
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
            ],
          },
          primitive: { topology: 'triangle-list', cullMode: 'none' },
        };
        return createSharedColorPipelines(device, desc, isStale);
      };

      let usedF16 = wantsF16;
      let pipes: Awaited<ReturnType<typeof createSharedColorPipelines>>;
      if (wantsF16) {
        try {
          pipes = await buildPipes(true);
        } catch {
          if (isStale()) return;
          usedF16 = false;
          pipes = await buildPipes(false);
        }
      } else {
        pipes = await buildPipes(false);
      }
      if (!pipes || isStale()) return;

      uniformBuffer = device.createBuffer({
        label: 'halo-sundogs.uniforms',
        size: HALO_SUNDOGS_UNIFORM_BYTES,
        usage: GPU_USAGE_UNIFORM | GPU_USAGE_COPY_DST,
      });

      if (isStale()) {
        safeDestroy(uniformBuffer);
        return;
      }

      this.#layout = layout;
      this.#depthlessPipeline = pipes.depthless;
      this.#readOnlyDepthPipeline = pipes.readOnlyDepth;
      this.#uniformBuffer = uniformBuffer;
      this.#hasUploadedUniforms = false;
      this.#usedF16 = usedF16;
      this.#stats.usedF16 = usedF16;
      this.#stats.lastUploadedBytes = 0;
      this.#stats.lastSkipReason = 'ok';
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
      const layout = device.createBindGroupLayout({
        label: 'halo-sundogs.bgl',
        entries: [
          {
            binding: 0,
            visibility: GPU_STAGE_VERTEX | GPU_STAGE_FRAGMENT,
            buffer: { type: 'uniform' },
          },
          {
            binding: 1,
            visibility: GPU_STAGE_FRAGMENT,
            texture: { sampleType: 'depth' },
          },
        ],
      });
      const pipelineLayout = device.createPipelineLayout({
        label: 'halo-sundogs.layout',
        bindGroupLayouts: [layout],
      });
      const buildSync = (useF16: boolean) => {
        const module = device.createShaderModule({
          label: useF16 ? 'halo-sundogs.shader.f16' : 'halo-sundogs.shader',
          code: useF16 ? HALO_SUNDOGS_SHADER_F16_WGSL : HALO_SUNDOGS_SHADER_WGSL,
        });
        const desc: GPURenderPipelineDescriptor = {
          label: 'halo-sundogs.pipeline',
          layout: pipelineLayout,
          vertex: { module, entryPoint: 'vs' },
          fragment: {
            module,
            entryPoint: 'fs',
            targets: [
              {
                format: SCENE_COLOR_FORMAT,
                blend: {
                  color: { operation: 'add', srcFactor: 'one', dstFactor: 'one' },
                  alpha: { operation: 'add', srcFactor: 'zero', dstFactor: 'one' },
                },
              },
            ],
          },
          primitive: { topology: 'triangle-list', cullMode: 'none' },
        };
        return {
          depthless: device.createRenderPipeline(desc),
          readOnlyDepth: device.createRenderPipeline({
            ...desc,
            label: `${desc.label} (ro-depth)`,
            depthStencil: READ_ONLY_DEPTH_STENCIL,
          }),
        };
      };
      let usedF16 =
        typeof device.features?.has === 'function' && device.features.has('shader-f16') === true;
      let pipes: { depthless: GPURenderPipeline; readOnlyDepth: GPURenderPipeline };
      try {
        pipes = buildSync(usedF16);
      } catch {
        if (!usedF16) return false;
        usedF16 = false;
        pipes = buildSync(false);
      }
      uniformBuffer = device.createBuffer({
        label: 'halo-sundogs.uniforms',
        size: HALO_SUNDOGS_UNIFORM_BYTES,
        usage: GPU_USAGE_UNIFORM | GPU_USAGE_COPY_DST,
      });
      this.#layout = layout;
      this.#depthlessPipeline = pipes.depthless;
      this.#readOnlyDepthPipeline = pipes.readOnlyDepth;
      this.#uniformBuffer = uniformBuffer;
      this.#hasUploadedUniforms = false;
      this.#usedF16 = usedF16;
      this.#stats.usedF16 = usedF16;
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
    const canCoalesceBase = Boolean(
      shared?.encoder && (!shared.hasDepth || shared.hasReadOnlyDepth),
    );
    if (
      !device ||
      !ctx?.view ||
      !ctx.depthView ||
      (!canCoalesceBase &&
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

    let sunVis: number;
    if (this.#sunDirOverride !== null && this.#sunVisOverride !== null) {
      this.#sunDirScratch[0] = this.#sunDirOverride[0];
      this.#sunDirScratch[1] = this.#sunDirOverride[1];
      this.#sunDirScratch[2] = this.#sunDirOverride[2];
      sunVis = this.#sunVisOverride;
    } else {
      const safeViewTime =
        this.#reducedMotion || !Number.isFinite(ctx.view.timeS) ? 0 : ctx.view.timeS;
      const camAbsS = wrapHaloSundogsAbsS(ctx.view, ring.circumferenceM);
      frameLightAtInto(
        ring,
        camAbsS,
        ctx.view.u,
        safeViewTime,
        this.#lightSample,
        this.#cylinderSources,
      );
      if (this.#sunDirOverride !== null) {
        this.#sunDirScratch[0] = this.#sunDirOverride[0];
        this.#sunDirScratch[1] = this.#sunDirOverride[1];
        this.#sunDirScratch[2] = this.#sunDirOverride[2];
      } else {
        this.#sunDirScratch[0] = this.#lightSample.sunDirLocal[0] ?? 1;
        this.#sunDirScratch[1] = this.#lightSample.sunDirLocal[1] ?? 0;
        this.#sunDirScratch[2] = this.#lightSample.sunDirLocal[2] ?? 0.3;
      }
      sunVis =
        this.#sunVisOverride !== null
          ? this.#sunVisOverride
          : clamp(this.#lightSample.sunVisible, 0, 1);
    }

    const overcast = this.#overcastOverride !== null ? this.#overcastOverride : this.#overcast;
    this.#packInput.ring = ring;
    this.#packInput.view = ctx.view;
    this.#packInput.width = rawW;
    this.#packInput.height = rawH;
    this.#packInput.sunVisible = sunVis;
    this.#packInput.overcast = overcast;
    this.#packInput.timeS = ctx.timeS;
    this.#packInput.active = this.#active;
    this.#packInput.reducedMotion = this.#reducedMotion;
    const packed = packHaloSundogsInto(this.#packInput, this.#uniforms, this.#packResult);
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
    if (!depthless || !uniformBuf || !this.#layout) {
      this.#recordSkip('uninitialized');
      return;
    }
    const sharedPipe = resolveSharedColorPipeline(shared, depthless, this.#readOnlyDepthPipeline);
    const canCoalesce = Boolean(shared && sharedPipe);
    if (
      !canCoalesce &&
      (!ctx.colorView || !ctx.encoder || typeof ctx.encoder.beginRenderPass !== 'function')
    ) {
      this.#recordSkip('uninitialized');
      return;
    }

    let uniformsDirty = !this.#hasUploadedUniforms;
    if (!uniformsDirty) {
      for (let i = 0; i < HALO_SUNDOGS_UNIFORM_FLOATS; i++) {
        if (this.#uniformU32[i] !== this.#uploadedUniforms[i]) {
          uniformsDirty = true;
          break;
        }
      }
    }
    let uploadedBytes = 0;
    if (uniformsDirty) {
      device.queue.writeBuffer(uniformBuf, 0, this.#uniforms);
      this.#uploadedUniforms.set(this.#uniformU32);
      this.#hasUploadedUniforms = true;
      uploadedBytes = HALO_SUNDOGS_UNIFORM_BYTES;
    }

    if (!this.#bindGroup || this.#boundDepthView !== ctx.depthView) {
      this.#bindGroup = device.createBindGroup({
        label: 'halo-sundogs.bg',
        layout: this.#layout,
        entries: [
          { binding: 0, resource: { buffer: uniformBuf } },
          { binding: 1, resource: ctx.depthView },
        ],
      });
      this.#boundDepthView = ctx.depthView;
    }

    if (canCoalesce && shared && sharedPipe) {
      applySharedColorViewport(
        shared.encoder,
        ctx.targets?.internalWidth,
        ctx.targets?.internalHeight,
        ctx.width,
        ctx.height,
      );
      shared.encoder.setPipeline(sharedPipe);
      shared.encoder.setBindGroup(0, this.#bindGroup);
      shared.encoder.draw(HALO_SUNDOGS_VERTEX_COUNT, 1, 0, 0);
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
      pass.draw(HALO_SUNDOGS_VERTEX_COUNT, 1, 0, 0);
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

  #recordSkip(reason: HaloSundogsSkipReason): void {
    this.#stats.drawCalls = 0;
    this.#stats.lastCoalesced = false;
    this.#stats.lastSkipReason = reason;
    this.#stats.lastStrength = 0;
    this.#stats.lastUploadedBytes = 0;
  }

  #destroyResources(): void {
    safeDestroy(this.#uniformBuffer);
    this.#uniformBuffer = null;
    this.#hasUploadedUniforms = false;
    this.#bindGroup = null;
    this.#boundDepthView = null;
    this.#depthlessPipeline = null;
    this.#readOnlyDepthPipeline = null;
    this.#layout = null;
  }
}

export function createHaloSundogsPass(opts: HaloSundogsPassOptions = {}): HaloSundogsPass {
  return new HaloSundogsPass(opts);
}

const factory: RenderPassFactory = () => createHaloSundogsPass();
export default factory;
