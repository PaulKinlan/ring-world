// GPU-driven subterranean bioluminescent mineral/fungal cavern glow pass (`?flags=underground-caves`, #1111).
// Auto-discovered by `packages/render/src/frame/passes.ts` (`src/*/pass.ts`). Runs at order 322
// (after `clouds = 310` & `micro-life = 320`, before `resolve = 800` / `post = 850`) with additive
// HDR blend and explicit reversed-Z `texture_depth_2d` occlusion reads. Fast-path skips with zero
// draws when the camera is above ground (`depthBelowM < 1.2 m` and open sky).

import {
  absS,
  FRAME_UNIFORMS_WGSL,
  type FrameContext,
  floorMod,
  PASS_ORDER,
  type RenderPass,
  type RenderPassFactory,
  type RingSpec,
  TILE_BASE_M,
} from '@arcward/core';
import { featureLevelOf } from '../device/device.ts';
import { applySharedColorViewport, type HifiFrameContext } from '../frame/hifi-hooks.ts';
import {
  adaptSceneDepthWgsl,
  sceneDepthLayoutEntry,
  sceneDepthView,
} from '../frame/scene-depth.ts';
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

const UC_F32_ALIASES = [
  'alias uc_f = f32;',
  'alias uc_v2 = vec2<f32>;',
  'alias uc_v3 = vec3<f32>;',
  'alias uc_v4 = vec4<f32>;',
].join('\n');
const UC_F16_ALIASES = [
  'enable f16;',
  'alias uc_f = f16;',
  'alias uc_v2 = vec2<f16>;',
  'alias uc_v3 = vec3<f16>;',
  'alias uc_v4 = vec4<f16>;',
].join('\n');

// Numeric WebGPU spec bitflags so headless Node unit tests never require DOM globals.
const GPU_STAGE_VERTEX = 0x1;
const GPU_STAGE_FRAGMENT = 0x2;
const GPU_USAGE_COPY_DST = 0x08;
const GPU_USAGE_UNIFORM = 0x40;
const CAVE_TIME_WRAP_S = 3600;

/** Builds `UndergroundCavesPass` WGSL source with optional `shader-f16` color-ALU precision. */
export function buildUndergroundCavesShaderWgsl(useF16 = false): string {
  return `${useF16 ? UC_F16_ALIASES : UC_F32_ALIASES}\n${FRAME_UNIFORMS_WGSL}\n${undergroundCavesBodyWgsl}`;
}

/** Full composed `f32` WGSL source for the subterranean bioluminescent glow pass. */
export const UNDERGROUND_CAVES_SHADER_WGSL = buildUndergroundCavesShaderWgsl(false);

/** Full composed `shader-f16` WGSL source for hardware f16 diagnostics. */
export const UNDERGROUND_CAVES_SHADER_F16_WGSL = buildUndergroundCavesShaderWgsl(true);

export interface UndergroundCavesPassOptions {
  readonly reducedMotion?: boolean;
}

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
  #usingF16 = false;
  #reducedMotion: boolean;
  #surfaceHeightM: number | null = null;
  #enclosure = 0;
  #override: UndergroundCavesDebugOverride | null = null;

  // Pre-allocated CPU scratch (zero per-frame heap allocations).
  readonly #uniforms = new Float32Array(CAVE_GLOW_UNIFORM_FLOATS);
  readonly #uniformWords = new Uint32Array(
    this.#uniforms.buffer,
    this.#uniforms.byteOffset,
    CAVE_GLOW_UNIFORM_FLOATS,
  );
  readonly #uploadedUniformWords = new Uint32Array(CAVE_GLOW_UNIFORM_FLOATS);
  #hasUploadedUniforms = false;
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

  /** Bytes uploaded to the GPU uniform buffer on the last frame (`0` on steady-state dedup). */
  lastUploadedBytes = 0;

  constructor(opts: UndergroundCavesPassOptions = {}) {
    this.#reducedMotion = Boolean(opts.reducedMotion);
    this.#passDesc = {
      label: 'underground-caves',
      colorAttachments: [this.#colorAttachment],
    };
  }

  get usingF16(): boolean {
    return this.#usingF16;
  }

  get reducedMotion(): boolean {
    return this.#reducedMotion;
  }

  setReducedMotion(reduced: boolean): void {
    this.#reducedMotion = Boolean(reduced);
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
    this.#override =
      override && typeof override === 'object' && !Array.isArray(override) ? override : null;
  }

  async init(device: GPUDevice, ring: RingSpec): Promise<void> {
    this.destroy();
    const token = ++this.#initToken;
    this.#ring = ring;
    this.#seedU32 = caveSeedToU32(ring?.seed ?? 1);

    const hasF16 = typeof device.features?.has === 'function' && device.features.has('shader-f16');
    const layout = device.createBindGroupLayout({
      label: 'underground-caves',
      entries: [
        { binding: 0, visibility: GPU_STAGE_VERTEX, buffer: { type: 'uniform' } },
        { binding: 1, visibility: GPU_STAGE_VERTEX, buffer: { type: 'uniform' } },
        sceneDepthLayoutEntry(device, 2, GPU_STAGE_VERTEX | GPU_STAGE_FRAGMENT),
      ],
    });
    const paramsBuffer = device.createBuffer({
      label: 'underground-caves-uniforms',
      size: CAVE_GLOW_UNIFORM_BYTES,
      usage: GPU_USAGE_UNIFORM | GPU_USAGE_COPY_DST,
    });

    let usingF16 = hasF16;
    let pipeline: GPURenderPipeline;
    try {
      const pipelineLayout = device.createPipelineLayout({ bindGroupLayouts: [layout] });
      const compilePipeline = async (useF16: boolean): Promise<GPURenderPipeline> => {
        const module = device.createShaderModule({
          label: useF16 ? 'underground-caves.f16' : 'underground-caves',
          code: adaptSceneDepthWgsl(
            useF16 ? UNDERGROUND_CAVES_SHADER_F16_WGSL : UNDERGROUND_CAVES_SHADER_WGSL,
            featureLevelOf(device),
            ['depthTex'],
          ),
        });
        const pipelineDesc: GPURenderPipelineDescriptor = {
          label: useF16 ? 'underground-caves.f16' : 'underground-caves',
          layout: pipelineLayout,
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
        return typeof device.createRenderPipelineAsync === 'function'
          ? await device.createRenderPipelineAsync(pipelineDesc)
          : device.createRenderPipeline(pipelineDesc);
      };

      if (hasF16) {
        try {
          pipeline = await compilePipeline(true);
        } catch (err) {
          if (this.#initToken !== token) {
            safeDestroy(paramsBuffer);
            return;
          }
          usingF16 = false;
          pipeline = await compilePipeline(false);
          void err;
        }
      } else {
        pipeline = await compilePipeline(false);
      }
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
    this.#usingF16 = usingF16;
    this.#hasUploadedUniforms = false;
    this.lastUploadedBytes = 0;
  }

  setRing(ring: RingSpec): void {
    if (!ring || typeof ring !== 'object' || Array.isArray(ring)) return;
    this.#ring = ring;
    this.#seedU32 = caveSeedToU32(ring.seed ?? 1);
  }

  encode(ctx: FrameContext): void {
    this.lastInstanceCount = 0;
    this.lastCoalesced = false;
    this.lastUploadedBytes = 0;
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
    } else if (
      !ctx.encoder ||
      !ctx.colorView ||
      typeof ctx.encoder.beginRenderPass !== 'function'
    ) {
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
      camAbsS = floorMod(ts0, 3) * TILE_BASE_M + floorMod(s, CAVE_GLOW_BOX_XY_M);
    }
    const rawU = Number.isFinite(ctx.view.u) ? ctx.view.u : 0;
    const rawTimeS = Number.isFinite(ctx.timeS) ? ctx.timeS : 0;
    const wrappedTimeS = floorMod(rawTimeS, CAVE_TIME_WRAP_S);
    const safeTimeS = this.#reducedMotion ? 0 : wrappedTimeS === 0 ? 0 : wrappedTimeS;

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
    let uniformsChanged = !this.#hasUploadedUniforms;
    if (!uniformsChanged) {
      for (let i = 0; i < CAVE_GLOW_UNIFORM_FLOATS; i++) {
        if (this.#uniformWords[i] !== this.#uploadedUniformWords[i]) {
          uniformsChanged = true;
          break;
        }
      }
    }
    if (uniformsChanged) {
      this.#uploadedUniformWords.set(this.#uniformWords);
      this.#hasUploadedUniforms = true;
      device.queue.writeBuffer(paramsBuffer, 0, this.#uniforms);
      this.lastUploadedBytes = CAVE_GLOW_UNIFORM_BYTES;
    }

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
          { binding: 2, resource: sceneDepthView(device, ctx.depthView) },
        ],
      });
      this.#boundFrameUniforms = ctx.frameUniforms;
      this.#boundDepthView = ctx.depthView;
    }

    const instances = caveGlowCountForQuality(ctx.quality);
    if (useShared && shared) {
      applySharedColorViewport(shared.encoder, targetW, targetH, ctx.width, ctx.height);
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
      applySharedColorViewport(rp, targetW, targetH, ctx.width, ctx.height);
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
    this.#usingF16 = false;
    this.#hasUploadedUniforms = false;
    this.lastInstanceCount = 0;
    this.lastCoalesced = false;
    this.lastUploadedBytes = 0;
    safeDestroy(paramsBuffer);
  }
}

const createUndergroundCavesPass: RenderPassFactory = () => new UndergroundCavesPass();
export default createUndergroundCavesPass;
