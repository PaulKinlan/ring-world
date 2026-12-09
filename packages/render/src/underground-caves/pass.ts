// GPU-driven subterranean bioluminescent mineral/fungal cavern glow pass (`?flags=underground-caves`, #1111).
// Auto-discovered by `packages/render/src/frame/passes.ts` (`src/*/pass.ts`). Runs at order 322
// (after `clouds = 310` & `micro-life = 320`, before `resolve = 800` / `post = 850`) with additive
// HDR blend and explicit reversed-Z `texture_depth_2d` occlusion reads. Fast-path skips with zero
// draws when the camera is above ground (`depthBelowM < 1.2 m` and open sky).
import {
  absS,
  FRAME_UNIFORMS_WGSL,
  type FrameContext,
  PASS_ORDER,
  type RenderPass,
  type RenderPassFactory,
  type RingSpec,
  TILE_BASE_M,
} from '@arcward/core';
import type { HifiFrameContext } from '../frame/hifi-hooks.ts';
import { SCENE_COLOR_FORMAT } from '../frame/targets.ts';
import {
  CAVE_GLOW_BOX_XY_M,
  CAVE_GLOW_UNIFORM_BYTES,
  CAVE_GLOW_UNIFORM_FLOATS,
  type CaveWrap,
  caveGlowCountForQuality,
  caveSeedToU32,
  computeCaveGlowStateInto,
  computeCaveWrapInto,
  createCaveGlowState,
  packCaveGlowUniforms,
  UNDERGROUND_CAVES_FLAG,
} from './config.ts';
import undergroundCavesBodyWgsl from './underground-caves.wgsl?raw';

/** Feature flag gating this pass (`?flags=underground-caves`, OFF by default). */
export const flag = UNDERGROUND_CAVES_FLAG;

/** Runs after `clouds` (310) & `micro-life` (320), before `resolve` (800) / `post` (850). */
export const UNDERGROUND_CAVES_PASS_ORDER = PASS_ORDER.clouds + 12;

/** Full composed WGSL source for the subterranean bioluminescent glow pass. */
export const UNDERGROUND_CAVES_SHADER_WGSL = `${FRAME_UNIFORMS_WGSL}\n${undergroundCavesBodyWgsl}`;

export interface UndergroundCavesDebugOverride {
  /** Override depth below local terrain surface in metres (`>= 0`). */
  readonly depthBelowM?: number;
  /** Override acoustic/geometric enclosure in `[0, 1]`. */
  readonly enclosure?: number;
}

function safeDestroy(resource: { destroy(): void } | null | undefined): void {
  try {
    resource?.destroy();
  } catch {
    // Ignore device-lost / double-destroy errors during teardown.
  }
}

export class UndergroundCavesPass implements RenderPass {
  readonly name = 'underground-caves';
  readonly order = UNDERGROUND_CAVES_PASS_ORDER;

  #device: GPUDevice | null = null;
  #pipeline: GPURenderPipeline | null = null;
  #layout: GPUBindGroupLayout | null = null;
  #paramsBuffer: GPUBuffer | null = null;
  #bindGroup: GPUBindGroup | null = null;
  #boundFrameUniforms: GPUBuffer | null = null;
  #boundDepthView: GPUTextureView | null = null;
  #ring: RingSpec | null = null;
  #seedU32 = 1;
  #initToken = 0;
  #surfaceHeightM: number | null = null;
  #enclosure = 0;
  #override: UndergroundCavesDebugOverride | null = null;

  // Pre-allocated CPU scratch (zero per-frame heap allocations).
  readonly #uniforms = new Float32Array(CAVE_GLOW_UNIFORM_FLOATS);
  readonly #wrap: CaveWrap = { sFrac: 0, uFrac: 0, hFrac: 0 };
  readonly #state = createCaveGlowState();
  readonly #colorAttachment: GPURenderPassColorAttachment = {
    view: undefined as unknown as GPUTextureView,
    loadOp: 'load',
    storeOp: 'store',
  };
  readonly #passDesc: GPURenderPassDescriptor;

  /** Last frame's drawn instance count (`0` when fast-path skipped above ground). */
  lastInstanceCount = 0;

  /** True when the last frame's draw coalesced into `ctx.sharedColorPass`. */
  lastCoalesced = false;

  constructor() {
    this.#passDesc = {
      label: 'underground-caves',
      colorAttachments: [this.#colorAttachment],
    };
  }

  /**
   * Injects local terrain surface elevation (metres) and geometric cave enclosure `[0, 1]` from
   * worldgen/sim. Pass `null` for `surfaceHeightM` to fall back to `h = 0` datum.
   */
  setCaveContext(surfaceHeightM: number | null, enclosure = 0): void {
    this.#surfaceHeightM =
      surfaceHeightM !== null && Number.isFinite(surfaceHeightM) ? surfaceHeightM : null;
    this.#enclosure = Number.isFinite(enclosure) ? Math.max(0, Math.min(1, enclosure)) : 0;
  }

  /** Sets optional test/workbench overrides (`null` clears). */
  setDebugOverride(override: UndergroundCavesDebugOverride | null): void {
    this.#override = override ?? null;
  }

  async init(device: GPUDevice, ring: RingSpec): Promise<void> {
    this.destroy();
    const token = ++this.#initToken;
    this.#ring = ring;
    this.#seedU32 = caveSeedToU32(ring?.seed ?? 1);

    const module = device.createShaderModule({
      label: 'underground-caves',
      code: UNDERGROUND_CAVES_SHADER_WGSL,
    });
    const layout = device.createBindGroupLayout({
      label: 'underground-caves',
      entries: [
        { binding: 0, visibility: GPUShaderStage.VERTEX, buffer: { type: 'uniform' } },
        { binding: 1, visibility: GPUShaderStage.VERTEX, buffer: { type: 'uniform' } },
        {
          binding: 2,
          visibility: GPUShaderStage.VERTEX | GPUShaderStage.FRAGMENT,
          texture: { sampleType: 'depth' },
        },
      ],
    });
    const paramsBuffer = device.createBuffer({
      label: 'underground-caves-uniforms',
      size: CAVE_GLOW_UNIFORM_BYTES,
      usage: GPUBufferUsage.UNIFORM | GPUBufferUsage.COPY_DST,
    });
    let pipeline: GPURenderPipeline;
    try {
      const pipelineDesc: GPURenderPipelineDescriptor = {
        label: 'underground-caves',
        layout: device.createPipelineLayout({ bindGroupLayouts: [layout] }),
        vertex: { module, entryPoint: 'vs' },
        fragment: {
          module,
          entryPoint: 'fs',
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
        primitive: { topology: 'triangle-strip', cullMode: 'none' },
      };
      pipeline =
        typeof device.createRenderPipelineAsync === 'function'
          ? await device.createRenderPipelineAsync(pipelineDesc)
          : device.createRenderPipeline(pipelineDesc);
    } catch (err) {
      safeDestroy(paramsBuffer);
      throw err;
    }
    if (this.#initToken !== token) {
      safeDestroy(paramsBuffer);
      return;
    }
    this.#device = device;
    this.#layout = layout;
    this.#paramsBuffer = paramsBuffer;
    this.#pipeline = pipeline;
  }

  setRing(ring: RingSpec): void {
    if (!ring || typeof ring !== 'object' || Array.isArray(ring)) return;
    this.#ring = ring;
    this.#seedU32 = caveSeedToU32(ring.seed ?? 1);
  }

  encode(ctx: FrameContext): void {
    this.lastInstanceCount = 0;
    this.lastCoalesced = false;
    const device = this.#device;
    const pipeline = this.#pipeline;
    const paramsBuffer = this.#paramsBuffer;
    const ring = this.#ring;
    if (!device || !pipeline || !paramsBuffer || !ring || !ctx?.view) return;
    if (!ctx.frameUniforms || !ctx.depthView) return;

    const targets = (ctx as HifiFrameContext).targets;
    const targetW = targets?.internalWidth;
    const targetH = targets?.internalHeight;
    const rawW =
      targetW !== undefined && Number.isFinite(targetW) && targetW >= 1 ? targetW : ctx.width;
    const rawH =
      targetH !== undefined && Number.isFinite(targetH) && targetH >= 1 ? targetH : ctx.height;
    const w = Number.isFinite(rawW) && rawW >= 1 ? Math.floor(rawW) : 0;
    const h = Number.isFinite(rawH) && rawH >= 1 ? Math.floor(rawH) : 0;
    if (w <= 0 || h <= 0) return;

    const shared = (ctx as HifiFrameContext).sharedColorPass;
    const useShared = Boolean(shared && !shared.hasDepth);
    if (useShared) {
      if (!shared?.encoder) return;
    } else if (!ctx.encoder || !ctx.colorView) {
      return;
    }

    const camH = Number.isFinite(ctx.view.h) ? ctx.view.h : 0;
    const ov = this.#override;
    const depthBelowM =
      typeof ov?.depthBelowM === 'number' && Number.isFinite(ov.depthBelowM)
        ? ov.depthBelowM
        : this.#surfaceHeightM !== null
          ? Math.max(0, this.#surfaceHeightM - camH)
          : Math.max(0, -camH);
    const enclosure =
      typeof ov?.enclosure === 'number' && Number.isFinite(ov.enclosure)
        ? ov.enclosure
        : this.#enclosure;

    computeCaveGlowStateInto(ring, depthBelowM, enclosure, this.#state);
    if (
      this.#state.fungalGain <= 0.002 &&
      this.#state.mineralGain <= 0.002 &&
      this.#state.emberGain <= 0.002
    ) {
      return;
    }

    const rawAbsS = absS(ctx.view);
    let camAbsS = 0;
    if (Number.isFinite(rawAbsS)) {
      camAbsS = rawAbsS;
    } else {
      const ts0 = Number.isFinite(ctx.view.ts0) ? ctx.view.ts0 : 0;
      const s = Number.isFinite(ctx.view.s) ? ctx.view.s : 0;
      // lcm(TILE_BASE_M = 64, CAVE_GLOW_BOX_XY_M = 24) = 192 = 3 * 64.
      camAbsS = (ts0 % 3) * TILE_BASE_M + (s % CAVE_GLOW_BOX_XY_M);
    }
    const rawU = Number.isFinite(ctx.view.u) ? ctx.view.u : 0;
    const safeTimeS = Number.isFinite(ctx.timeS) ? ctx.timeS : 0;

    computeCaveWrapInto(camAbsS, rawU, camH, this.#wrap);
    packCaveGlowUniforms(
      this.#uniforms,
      this.#wrap,
      ctx.view.yaw,
      ctx.view.pitch,
      safeTimeS,
      this.#seedU32,
      this.#state,
    );
    device.queue.writeBuffer(paramsBuffer, 0, this.#uniforms);

    if (
      !this.#bindGroup ||
      this.#boundFrameUniforms !== ctx.frameUniforms ||
      this.#boundDepthView !== ctx.depthView
    ) {
      const layout = this.#layout;
      if (!layout) return;
      this.#bindGroup = device.createBindGroup({
        label: 'underground-caves',
        layout,
        entries: [
          { binding: 0, resource: { buffer: ctx.frameUniforms } },
          { binding: 1, resource: { buffer: paramsBuffer } },
          { binding: 2, resource: ctx.depthView },
        ],
      });
      this.#boundFrameUniforms = ctx.frameUniforms;
      this.#boundDepthView = ctx.depthView;
    }

    const instances = caveGlowCountForQuality(ctx.quality);
    if (useShared && shared) {
      if (typeof shared.encoder.setViewport === 'function') {
        shared.encoder.setViewport(0, 0, w, h, 0, 1);
      }
      if (typeof shared.encoder.setScissorRect === 'function') {
        shared.encoder.setScissorRect(0, 0, w, h);
      }
      shared.encoder.setPipeline(pipeline);
      shared.encoder.setBindGroup(0, this.#bindGroup);
      shared.encoder.draw(4, instances);
      this.lastInstanceCount = instances;
      this.lastCoalesced = true;
      return;
    }

    let rp: GPURenderPassEncoder | null = null;
    try {
      this.#colorAttachment.view = ctx.colorView;
      rp = ctx.encoder.beginRenderPass(this.#passDesc);
      rp.setPipeline(pipeline);
      rp.setBindGroup(0, this.#bindGroup);
      rp.draw(4, instances);
    } finally {
      try {
        rp?.end();
      } finally {
        this.#colorAttachment.view = undefined as unknown as GPUTextureView;
      }
    }
    this.lastInstanceCount = instances;
  }

  destroy(): void {
    const paramsBuffer = this.#paramsBuffer;
    this.#initToken++;
    this.#paramsBuffer = null;
    this.#pipeline = null;
    this.#layout = null;
    this.#bindGroup = null;
    this.#boundFrameUniforms = null;
    this.#boundDepthView = null;
    this.#colorAttachment.view = undefined as unknown as GPUTextureView;
    this.#device = null;
    this.lastInstanceCount = 0;
    this.lastCoalesced = false;
    safeDestroy(paramsBuffer);
  }
}

const createUndergroundCavesPass: RenderPassFactory = () => new UndergroundCavesPass();
export default createUndergroundCavesPass;
