// Auto-discovered 22-degree solar ice halo, twin prismatic parhelia (sun dogs) & upper tangent arc
// render pass (`?flags=halo-sundogs`, unused order 360 = PASS_ORDER.clouds + 50).
// Coalesces directly into depthless & `hasReadOnlyDepth` `ctx.sharedColorPass` via
// `createSharedColorPipelines`/`resolveSharedColorPipeline` with HiFi-TAA-safe
// `applySharedColorViewport(shared.encoder, targets?.internalWidth, targets?.internalHeight, ctx.width, ctx.height)`,
// `depthWriteEnabled: false`, `shader-f16` + `f32` fallback, zero per-frame allocations, and strict 0-draw skips.
import {
  absS,
  type FrameContext,
  type RenderPass,
  type RenderPassFactory,
  type RingSpec,
} from '@arcward/core';
import { createLightSample, lightAtInto } from '@arcward/light';
import {
  applySharedColorViewport,
  type HifiFrameContext,
  resolveSharedColorPipeline,
} from '../frame/hifi-hooks.ts';
import { SCENE_COLOR_FORMAT, SCENE_DEPTH_FORMAT } from '../frame/targets.ts';
import { composeWgsl } from '../wgsl/index.ts';
import haloSundogsBodyWgsl from './halo-sundogs.wgsl?raw';
import {
  HALO_SUNDOGS_FLAG,
  HALO_SUNDOGS_PASS_ORDER,
  HALO_SUNDOGS_UNIFORM_BYTES,
  HALO_SUNDOGS_UNIFORM_FLOATS,
  HALO_SUNDOGS_VERTEX_COUNT,
  type HaloSundogsPassStats,
  type HaloSundogsSkipReason,
  packHaloSundogsInto,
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
  readonly #stats: HaloSundogsPassStats = {
    drawCalls: 0,
    lastCoalesced: false,
    lastSkipReason: 'uninitialized',
    lastStrength: 0,
    usedF16: false,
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
    const token = ++this.#initToken;
    this.#ring = ring;
    this.#destroyResources();
    this.#device = device;

    let uniformBuffer: GPUBuffer | null = null;
    try {
      const useF16 = device.features?.has('shader-f16') === true;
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
            visibility: GPU_STAGE_VERTEX | GPU_STAGE_FRAGMENT,
            texture: { sampleType: 'depth' },
          },
        ],
      });
      const pipelineLayout = device.createPipelineLayout({
        label: 'halo-sundogs.layout',
        bindGroupLayouts: [layout],
      });
      const module = device.createShaderModule({
        label: 'halo-sundogs.shader',
        code: buildHaloSundogsShaderWgsl(useF16),
      });
      const fragmentState: GPUFragmentState = {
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
      };
      const desc: GPURenderPipelineDescriptor = {
        label: 'halo-sundogs.pipeline',
        layout: pipelineLayout,
        vertex: { module, entryPoint: 'vs' },
        fragment: fragmentState,
        primitive: { topology: 'triangle-list', cullMode: 'none' },
      };

      const depthless =
        typeof device.createRenderPipelineAsync === 'function'
          ? await device.createRenderPipelineAsync(desc)
          : device.createRenderPipeline(desc);
      if (token !== this.#initToken) return;

      const roDesc: GPURenderPipelineDescriptor = {
        ...desc,
        label: 'halo-sundogs.pipeline (ro-depth)',
        depthStencil: {
          format: SCENE_DEPTH_FORMAT,
          depthWriteEnabled: false,
          depthCompare: 'greater-equal',
        },
        fragment: {
          ...fragmentState,
          constants: { HS_HW_DEPTH: 1 },
        },
      };
      const readOnlyDepth =
        typeof device.createRenderPipelineAsync === 'function'
          ? await device.createRenderPipelineAsync(roDesc)
          : device.createRenderPipeline(roDesc);
      if (token !== this.#initToken) return;

      uniformBuffer = device.createBuffer({
        label: 'halo-sundogs.uniforms',
        size: HALO_SUNDOGS_UNIFORM_BYTES,
        usage: GPU_USAGE_UNIFORM | GPU_USAGE_COPY_DST,
      });

      if (token !== this.#initToken) {
        safeDestroy(uniformBuffer);
        return;
      }

      this.#layout = layout;
      this.#depthlessPipeline = depthless;
      this.#readOnlyDepthPipeline = readOnlyDepth;
      this.#uniformBuffer = uniformBuffer;
      this.#usedF16 = useF16;
      this.#stats.usedF16 = useF16;
      this.#stats.lastSkipReason = 'ok';
    } catch (err) {
      safeDestroy(uniformBuffer);
      throw err;
    }
  }

  setRing(ring: RingSpec): void {
    this.#ring = ring;
  }

  encode(baseCtx: FrameContext): void {
    const ctx = baseCtx as HifiFrameContext;
    const device = this.#device;
    const depthless = this.#depthlessPipeline;
    const uniformBuf = this.#uniformBuffer;
    if (
      !device ||
      !depthless ||
      !uniformBuf ||
      !this.#layout ||
      !ctx?.view ||
      !ctx.colorView ||
      !ctx.depthView ||
      !ctx.encoder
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
      const safeViewTime = Number.isFinite(ctx.view.timeS) ? ctx.view.timeS : 0;
      lightAtInto(ring, absS(ctx.view), ctx.view.u, safeViewTime, this.#lightSample);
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
    const packed = packHaloSundogsInto(
      {
        ring,
        view: ctx.view,
        width: rawW,
        height: rawH,
        sunDir: this.#sunDirScratch,
        sunVisible: sunVis,
        overcast,
        timeS: ctx.timeS,
        active: this.#active,
        reducedMotion: this.#reducedMotion,
      },
      this.#uniforms,
    );
    if (packed.skipReason !== 'ok') {
      this.#recordSkip(packed.skipReason);
      return;
    }

    device.queue.writeBuffer(uniformBuf, 0, this.#uniforms);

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

    const shared = ctx.sharedColorPass;
    const sharedPipe = resolveSharedColorPipeline(shared, depthless, this.#readOnlyDepthPipeline);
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
      shared.encoder.draw(HALO_SUNDOGS_VERTEX_COUNT, 1, 0, 0);
      this.#stats.drawCalls = 1;
      this.#stats.lastCoalesced = true;
      this.#stats.lastSkipReason = 'ok';
      this.#stats.lastStrength = packed.strength;
      this.#stats.usedF16 = this.#usedF16;
      return;
    }

    if (typeof ctx.encoder.beginRenderPass !== 'function') {
      this.#recordSkip('uninitialized');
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
  }

  #recordSkip(reason: HaloSundogsSkipReason): void {
    this.#stats.drawCalls = 0;
    this.#stats.lastCoalesced = false;
    this.#stats.lastSkipReason = reason;
    this.#stats.lastStrength = 0;
  }

  #destroyResources(): void {
    safeDestroy(this.#uniformBuffer);
    this.#uniformBuffer = null;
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
