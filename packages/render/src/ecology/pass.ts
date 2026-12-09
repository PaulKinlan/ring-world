// World-anchored M3 ecological vitality, pollen, and damp mist pass (`?flags=ecology`).
// Auto-discovered by `packages/render/src/frame/passes.ts` (`src/*/pass.ts`). Coalesces directly
// into `ctx.sharedColorPass` when `!shared.hasDepth` (order 325, before `resolve = 800`), reads
// `depthTex` in both VS & FS for reversed-Z occlusion, allocates zero objects in `encode()`, and
// short-circuits cleanly when dormant, in vacuum, or above canopy altitude.
import {
  absS,
  FRAME_UNIFORMS_WGSL,
  type FrameContext,
  type RenderPass,
  type RenderPassFactory,
  type RingSpec,
  TILE_BASE_M,
} from '@arcward/core';
import { createLightSample, lightAtInto } from '@arcward/light';
import {
  applySharedColorViewport,
  createSharedColorPipelines,
  type HifiFrameContext,
  READ_ONLY_DEPTH_STENCIL,
  resolveSharedColorPipeline,
} from '../frame/hifi-hooks.ts';
import { SCENE_COLOR_FORMAT } from '../frame/targets.ts';
import ecologyBodyWgsl from './ecology.wgsl?raw';
import {
  computeEcologyBlendInto,
  computeEcologyCameraWrapInto,
  ECOLOGY_ALTITUDE_FADE_END_M,
  ECOLOGY_BOX_XY_M,
  ECOLOGY_FLAG,
  ECOLOGY_PASS_ORDER,
  ECOLOGY_UNIFORM_BYTES,
  ECOLOGY_UNIFORM_FLOATS,
  type EcologyCameraWrap,
  type EcologyDebugOverride,
  type EcologyFieldState,
  type EcologyVisualBlend,
  ecologyInstanceCountForQuality,
  packEcologyUniformsInto,
  seedToEcologyU32,
} from './types.ts';

const DEFAULT_STAR_RGB: readonly [number, number, number] = [1, 1, 1];
const ECOLOGY_FULL_KIND_MASK = 7;

const ECOLOGY_COLOR_TARGETS: GPUColorTargetState[] = [
  {
    format: SCENE_COLOR_FORMAT,
    blend: {
      color: { srcFactor: 'one', dstFactor: 'one', operation: 'add' },
      alpha: { srcFactor: 'zero', dstFactor: 'one', operation: 'add' },
    },
  },
];

const ECOLOGY_PRIMITIVE: GPUPrimitiveState = {
  topology: 'triangle-strip',
  cullMode: 'none',
};

function safeDestroy(resource: { destroy(): void } | null | undefined): void {
  try {
    resource?.destroy();
  } catch {
    // Ignore device-lost / double-destroy errors during teardown.
  }
}

/** Feature flag gating this pass (`?flags=ecology`). */
export const flag = ECOLOGY_FLAG;

export { ECOLOGY_PASS_ORDER };

/** Full composed WGSL shader source (exported for unit & shader compilation verification). */
export const ECOLOGY_SHADER_WGSL = `${FRAME_UNIFORMS_WGSL}\n${ecologyBodyWgsl}`;

export type EcologySkipReason =
  | 'ok'
  | 'uninitialized'
  | 'inactive'
  | 'vacuum'
  | 'altitude'
  | 'low-gain'
  | 'zero-viewport';

export class EcologyPass implements RenderPass {
  readonly name = 'ecology';
  readonly order = ECOLOGY_PASS_ORDER;

  #initToken = 0;
  #device: GPUDevice | null = null;
  #shaderModule: GPUShaderModule | null = null;
  #pipeline: GPURenderPipeline | null = null;
  #readOnlyDepthPipeline: GPURenderPipeline | null = null;
  #layout: GPUBindGroupLayout | null = null;
  #pipelineLayout: GPUPipelineLayout | null = null;
  #paramsBuffer: GPUBuffer | null = null;
  #bindGroup: GPUBindGroup | null = null;
  #boundFrameUniforms: GPUBuffer | null = null;
  #boundDepthView: GPUTextureView | null = null;
  #ring: RingSpec | null = null;
  #seedU32 = 1;
  #destroyed = false;

  // 16-slot specialization cache keyed by `(kindMask[1..7] | (reducedMotion ? 8 : 0))`.
  readonly #specDepthless = new Array<GPURenderPipeline | null>(16).fill(null);
  readonly #specRoDepth = new Array<GPURenderPipeline | null>(16).fill(null);
  readonly #specPendingDepthless = new Array<boolean>(16).fill(false);
  readonly #specPendingRoDepth = new Array<boolean>(16).fill(false);

  #active = true;
  #reducedMotion = false;
  #fieldState: EcologyFieldState | null = null;
  #override: EcologyDebugOverride | null = null;

  // Pre-allocated CPU scratch (zero per-frame heap allocations).
  readonly #uniforms = new Float32Array(ECOLOGY_UNIFORM_FLOATS);
  readonly #lightSample = createLightSample();
  readonly #wrap: EcologyCameraWrap = { sFrac: 0, uFrac: 0, hFrac: 0 };
  readonly #blend: EcologyVisualBlend = {
    sporeGain: 0,
    bloomGain: 0,
    mistGain: 0,
    stressMix: 0,
    seasonSin: 0,
    seasonCos: 1,
    pulseHz: 0,
    driftScale: 1,
  };
  readonly #colorAttachment: GPURenderPassColorAttachment = {
    view: undefined as unknown as GPUTextureView,
    loadOp: 'load',
    storeOp: 'store',
  };
  readonly #passDesc: GPURenderPassDescriptor;

  lastInstanceCount = 0;
  lastCoalesced = false;
  lastActive = false;
  lastSkipReason: EcologySkipReason = 'uninitialized';

  constructor() {
    this.#passDesc = {
      label: 'ecology',
      colorAttachments: [this.#colorAttachment],
    };
  }

  get active(): boolean {
    return this.#active;
  }

  get reducedMotion(): boolean {
    return this.#reducedMotion;
  }

  /** Enables or mutes ecological overlay rendering cleanly with zero GPU work when off. */
  setActive(active: boolean): void {
    this.#active = Boolean(active);
  }

  /** Updates simulation-driven vitality/stress/moisture metrics (`null` restores ring baseline). */
  setEcologyState(state: EcologyFieldState | null): void {
    this.#fieldState = state ?? null;
  }

  /** Reduces motion drift and eliminates pulse modulation for `prefers-reduced-motion`. */
  setReducedMotion(reduced: boolean): void {
    this.#reducedMotion = Boolean(reduced);
  }

  /** Optional deterministic override for unit/browser/workbench verification (`null` clears). */
  setDebugOverride(override: EcologyDebugOverride | null): void {
    this.#override = override ?? null;
  }

  async init(device: GPUDevice, ring: RingSpec): Promise<void> {
    this.destroy();
    const token = ++this.#initToken;
    this.#destroyed = false;
    this.#ring = ring;
    this.#seedU32 = seedToEcologyU32(ring?.seed ?? 1);

    const module = device.createShaderModule({
      label: 'ecology',
      code: ECOLOGY_SHADER_WGSL,
    });
    const layout = device.createBindGroupLayout({
      label: 'ecology',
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
    const pipelineLayout = device.createPipelineLayout({ bindGroupLayouts: [layout] });
    const pipelineDesc = this.#buildPipelineDesc(
      module,
      pipelineLayout,
      ECOLOGY_FULL_KIND_MASK,
      false,
      false,
    );

    const pipes = await createSharedColorPipelines(
      device,
      pipelineDesc,
      () => this.#initToken !== token || this.#destroyed,
    );
    if (!pipes || this.#initToken !== token || this.#destroyed) return;

    let paramsBuffer: GPUBuffer | null = null;
    try {
      paramsBuffer = device.createBuffer({
        label: 'ecology-uniforms',
        size: ECOLOGY_UNIFORM_BYTES,
        usage: GPUBufferUsage.UNIFORM | GPUBufferUsage.COPY_DST,
      });
    } catch (err) {
      safeDestroy(paramsBuffer);
      if (this.#initToken === token) {
        this.destroy();
      }
      throw err;
    }

    this.#device = device;
    this.#shaderModule = module;
    this.#layout = layout;
    this.#pipelineLayout = pipelineLayout;
    this.#paramsBuffer = paramsBuffer;
    this.#pipeline = pipes.depthless;
    this.#readOnlyDepthPipeline = pipes.readOnlyDepth;
    this.#specDepthless[ECOLOGY_FULL_KIND_MASK] = pipes.depthless;
    this.#specRoDepth[ECOLOGY_FULL_KIND_MASK] = pipes.readOnlyDepth;
    this.#specPendingDepthless[ECOLOGY_FULL_KIND_MASK] = false;
    this.#specPendingRoDepth[ECOLOGY_FULL_KIND_MASK] = false;
  }

  #buildPipelineDesc(
    module: GPUShaderModule,
    pipelineLayout: GPUPipelineLayout,
    kindMask: number,
    reducedMotion: boolean,
    readOnlyDepth: boolean,
  ): GPURenderPipelineDescriptor {
    const isDefault = kindMask === ECOLOGY_FULL_KIND_MASK && !reducedMotion;
    const labelBase = isDefault ? 'ecology' : `ecology-spec-${kindMask}-${reducedMotion ? 1 : 0}`;
    return {
      label: readOnlyDepth ? `${labelBase} (ro-depth)` : labelBase,
      layout: pipelineLayout,
      vertex: isDefault
        ? { module, entryPoint: 'vs' }
        : {
            module,
            entryPoint: 'vs',
            constants: { ECO_KIND_MASK: kindMask, ECO_REDUCED_MOTION: reducedMotion ? 1 : 0 },
          },
      fragment: isDefault
        ? { module, entryPoint: 'fs', targets: ECOLOGY_COLOR_TARGETS }
        : {
            module,
            entryPoint: 'fs',
            constants: { ECO_KIND_MASK: kindMask },
            targets: ECOLOGY_COLOR_TARGETS,
          },
      primitive: ECOLOGY_PRIMITIVE,
      ...(readOnlyDepth ? { depthStencil: READ_ONLY_DEPTH_STENCIL } : {}),
    };
  }

  #resolveSpecializedPipeline(
    specKey: number,
    readOnlyDepth: boolean,
    fallback: GPURenderPipeline,
  ): GPURenderPipeline {
    const cache = readOnlyDepth ? this.#specRoDepth : this.#specDepthless;
    const hit = cache[specKey] ?? null;
    if (hit) return hit;

    const pending = readOnlyDepth ? this.#specPendingRoDepth : this.#specPendingDepthless;
    if (!pending[specKey] && !this.#destroyed) {
      const device = this.#device;
      const module = this.#shaderModule;
      const pipelineLayout = this.#pipelineLayout;
      if (device && module && pipelineLayout) {
        const token = this.#initToken;
        pending[specKey] = true;
        const kindMask = specKey & 7;
        const reducedMotion = (specKey & 8) !== 0;
        const desc = this.#buildPipelineDesc(
          module,
          pipelineLayout,
          kindMask,
          reducedMotion,
          readOnlyDepth,
        );
        let asyncHandled = false;
        if (typeof device.createRenderPipelineAsync === 'function') {
          let promise: Promise<GPURenderPipeline> | undefined;
          try {
            promise = device.createRenderPipelineAsync(desc);
          } catch {
            pending[specKey] = false;
            return fallback;
          }
          if (promise && typeof promise.then === 'function') {
            asyncHandled = true;
            void promise.then(
              (specialized) => {
                if (this.#destroyed || this.#initToken !== token) return;
                cache[specKey] = specialized;
                pending[specKey] = false;
              },
              () => {
                if (this.#destroyed || this.#initToken !== token) return;
                pending[specKey] = false;
              },
            );
          }
        }
        if (!asyncHandled) {
          try {
            const specialized = device.createRenderPipeline(desc);
            if (!this.#destroyed && this.#initToken === token) {
              cache[specKey] = specialized;
            }
          } catch {
            // Keep using default fallback pipeline if synchronous specialization fails.
          } finally {
            if (!this.#destroyed && this.#initToken === token) {
              pending[specKey] = false;
            }
          }
        }
      }
    }
    return cache[specKey] ?? fallback;
  }

  setRing(ring: RingSpec): void {
    this.#ring = ring;
    this.#seedU32 = seedToEcologyU32(ring?.seed ?? 1);
  }

  encode(ctx: FrameContext): void {
    this.lastInstanceCount = 0;
    this.lastCoalesced = false;
    this.lastActive = false;

    const device = this.#device;
    const pipeline = this.#pipeline;
    const paramsBuffer = this.#paramsBuffer;
    const ring = this.#ring;
    if (!device || !pipeline || !paramsBuffer || !ring) {
      this.lastSkipReason = 'uninitialized';
      return;
    }

    if (!this.#active) {
      this.lastSkipReason = 'inactive';
      return;
    }

    const targets = (ctx as HifiFrameContext).targets;
    const targetW = targets?.internalWidth;
    const targetH = targets?.internalHeight;
    const rawW =
      targetW !== undefined && Number.isFinite(targetW) && targetW >= 1 ? targetW : ctx.width;
    const rawH =
      targetH !== undefined && Number.isFinite(targetH) && targetH >= 1 ? targetH : ctx.height;
    const w = Number.isFinite(rawW) && rawW >= 1 ? Math.floor(rawW) : 0;
    const h = Number.isFinite(rawH) && rawH >= 1 ? Math.floor(rawH) : 0;
    if (w <= 0 || h <= 0) {
      this.lastSkipReason = 'zero-viewport';
      return;
    }

    const airDensity = Number.isFinite(ring.atmosphere?.density) ? ring.atmosphere.density : 0;
    if (airDensity <= 0.005) {
      this.lastSkipReason = 'vacuum';
      return;
    }

    const ov = this.#override;
    const altitudeM =
      ov?.altitudeM !== undefined ? ov.altitudeM : Number.isFinite(ctx.view.h) ? ctx.view.h : 0;
    if (altitudeM >= ECOLOGY_ALTITUDE_FADE_END_M) {
      this.lastSkipReason = 'altitude';
      return;
    }

    const halfW = Number.isFinite(ring.widthM) && ring.widthM > 0 ? 0.5 * ring.widthM : 0;
    const rawU = Number.isFinite(ctx.view.u) ? ctx.view.u : 0;
    const camUClamped = Math.min(halfW, Math.max(-halfW, rawU));
    const rawAbsS = absS(ctx.view);
    let camAbsS = 0;
    let wrapAbsS = 0;
    if (Number.isFinite(rawAbsS)) {
      camAbsS = rawAbsS;
      wrapAbsS = rawAbsS;
    } else {
      const ts0 = Number.isFinite(ctx.view.ts0) ? ctx.view.ts0 : 0;
      const s = Number.isFinite(ctx.view.s) ? ctx.view.s : 0;
      // lcm(TILE_BASE_M = 64, ECOLOGY_BOX_XY_M = 28) = 448 = 7 * 64.
      wrapAbsS = (ts0 % 7) * TILE_BASE_M + (s % ECOLOGY_BOX_XY_M);
    }
    const safeTimeS = Number.isFinite(ctx.timeS) ? ctx.timeS : 0;

    const sample = this.#lightSample;
    lightAtInto(ring, camAbsS, camUClamped, safeTimeS, sample);

    computeEcologyBlendInto(
      ring,
      sample.skyLight,
      sample.sunVisible,
      altitudeM,
      this.#fieldState,
      this.#reducedMotion,
      ov,
      this.#blend,
    );

    const kindMask =
      (this.#blend.bloomGain > 0.002 ? 1 : 0) |
      (this.#blend.sporeGain > 0.002 ? 2 : 0) |
      (this.#blend.mistGain > 0.002 ? 4 : 0);
    if (kindMask === 0) {
      this.lastSkipReason = altitudeM >= ECOLOGY_ALTITUDE_FADE_END_M ? 'altitude' : 'low-gain';
      return;
    }
    const specKey = kindMask | (this.#reducedMotion ? 8 : 0);

    computeEcologyCameraWrapInto(wrapAbsS, rawU, altitudeM, this.#wrap);
    packEcologyUniformsInto(
      this.#uniforms,
      this.#wrap,
      ctx.view.yaw,
      ctx.view.pitch,
      safeTimeS,
      this.#seedU32,
      this.#blend,
      ring.star?.colorRGB ?? DEFAULT_STAR_RGB,
      sample.sunDirLocal,
      this.#reducedMotion,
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
        label: 'ecology',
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

    const instances = ecologyInstanceCountForQuality(ctx.quality);
    const shared = (ctx as HifiFrameContext).sharedColorPass;
    const sharedPipe = resolveSharedColorPipeline(shared, pipeline, this.#readOnlyDepthPipeline);
    if (shared && sharedPipe) {
      const useRoDepth = Boolean(shared.hasDepth && shared.hasReadOnlyDepth);
      const activeSharedPipe = this.#resolveSpecializedPipeline(specKey, useRoDepth, sharedPipe);
      applySharedColorViewport(shared.encoder, w, h);
      shared.encoder.setPipeline(activeSharedPipe);
      shared.encoder.setBindGroup(0, this.#bindGroup);
      shared.encoder.draw(4, instances);
      this.lastInstanceCount = instances;
      this.lastCoalesced = true;
      this.lastActive = true;
      this.lastSkipReason = 'ok';
      return;
    }

    const activeStandalonePipe = this.#resolveSpecializedPipeline(specKey, false, pipeline);
    let rp: GPURenderPassEncoder | null = null;
    try {
      this.#colorAttachment.view = ctx.colorView;
      rp = ctx.encoder.beginRenderPass(this.#passDesc);
      rp.setPipeline(activeStandalonePipe);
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
    this.lastActive = true;
    this.lastSkipReason = 'ok';
  }

  destroy(): void {
    const paramsBuffer = this.#paramsBuffer;
    this.#initToken++;
    this.#destroyed = true;
    this.#paramsBuffer = null;
    this.#shaderModule = null;
    this.#pipeline = null;
    this.#readOnlyDepthPipeline = null;
    this.#layout = null;
    this.#pipelineLayout = null;
    this.#specDepthless.fill(null);
    this.#specRoDepth.fill(null);
    this.#specPendingDepthless.fill(false);
    this.#specPendingRoDepth.fill(false);
    this.#bindGroup = null;
    this.#boundFrameUniforms = null;
    this.#boundDepthView = null;
    this.#colorAttachment.view = undefined as unknown as GPUTextureView;
    this.#device = null;
    this.lastInstanceCount = 0;
    this.lastCoalesced = false;
    this.lastActive = false;
    this.lastSkipReason = 'uninitialized';
    safeDestroy(paramsBuffer);
  }
}

const createEcologyPass: RenderPassFactory = () => new EcologyPass();
export default createEcologyPass;
