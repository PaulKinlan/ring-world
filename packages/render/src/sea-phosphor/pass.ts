// Auto-discovered nocturnal bioluminescent shoreline & shallow-reef phosphorescence pass
// (`?flags=sea-phosphor`, order 309 = PASS_ORDER.atmosphere + 9).
// Coalesces directly into depth-attached `ctx.sharedColorPass` with HiFi-TAA-safe
// `applySharedColorViewport`, reversed-Z `depthCompare: 'greater-equal'` (`depthWriteEnabled: false`,
// never sampling writable depth), `shader-f16` + `f32`, strict `0`-draw fast-skips in bright daylight
// (`sunElev >= 0.08 rad`), airless, wrecked, high-altitude (`> 1400 m`), inland/open-deep-ocean, or
// O'Neill Option B glass window strips, zero per-frame heap allocations, and exact `0`-px
// `prefers-reduced-motion` freeze.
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
import { applySharedColorViewport, type HifiFrameContext } from '../frame/hifi-hooks.ts';
import { SCENE_COLOR_FORMAT, SCENE_DEPTH_FORMAT } from '../frame/targets.ts';
import { CYLINDER_MATH_WGSL } from '../wgsl/cylinder.ts';
import { composeWgsl } from '../wgsl/index.ts';
import {
  computePhosphorNightGain,
  createSeaPhosphorScratch,
  defaultSeaPhosphorHeightSampler,
  packSeaPhosphorInto,
  SEA_PHOSPHOR_CAPS,
  SEA_PHOSPHOR_FLAG,
  SEA_PHOSPHOR_FROZEN_TIME_S,
  SEA_PHOSPHOR_INSTANCE_BYTES,
  SEA_PHOSPHOR_INSTANCE_FLOATS,
  SEA_PHOSPHOR_MAX_INSTANCES,
  SEA_PHOSPHOR_PASS_ORDER,
  type SeaPhosphorHeightSampler,
  type SeaPhosphorPassStats,
  seaPhosphorSkipReason,
} from './placement.ts';
import seaPhosphorBodyWgsl from './sea-phosphor.wgsl?raw';

/** Feature flag gating nocturnal bioluminescent shoreline & shallow-reef phosphorescence. */
export const flag = SEA_PHOSPHOR_FLAG;

const SP_F32_ALIASES = [
  'alias spf16 = f32;',
  'alias spvec2 = vec2<f32>;',
  'alias spvec3 = vec3<f32>;',
  'alias spvec4 = vec4<f32>;',
].join('\n');

const SP_F16_ALIASES = [
  'enable f16;',
  'alias spf16 = f16;',
  'alias spvec2 = vec2<f16>;',
  'alias spvec3 = vec3<f16>;',
  'alias spvec4 = vec4<f16>;',
].join('\n');

/**
 * Composes WGSL for `SeaPhosphorPass`, enabling `shader-f16` packed varyings when supported by
 * the adapter (`f32` fallback for SwiftShader / non-f16).
 */
export function buildSeaPhosphorShaderWgsl(useF16 = false): string {
  return composeWgsl(
    useF16 ? SP_F16_ALIASES : SP_F32_ALIASES,
    FRAME_UNIFORMS_WGSL,
    CYLINDER_MATH_WGSL,
    seaPhosphorBodyWgsl,
  );
}

/** Full composed WGSL shader source (`f32` fallback exported for unit/browser inspection). */
export const SEA_PHOSPHOR_SHADER_WGSL = buildSeaPhosphorShaderWgsl(false);

const SP_PARAMS_FLOATS = 8;
const SP_PARAMS_BYTES = SP_PARAMS_FLOATS * 4;
/** WCAG-calm HDR per-channel ceiling (`<= 0.42`). */
export const SEA_PHOSPHOR_HDR_CAP = 0.42;

// Numeric WebGPU bitflag constants so Node mock-device tests need no WebGPU globals.
const SHADER_STAGE_VERTEX = 0x1;
const SHADER_STAGE_FRAGMENT = 0x2;
const BUFFER_USAGE_COPY_DST = 0x0008;
const BUFFER_USAGE_UNIFORM = 0x0040;
const BUFFER_USAGE_STORAGE = 0x0080;

function safeDestroy(resource: { destroy(): void } | null | undefined): void {
  if (!resource) return;
  try {
    resource.destroy();
  } catch {
    // Ignore device-lost / double-destroy errors during teardown.
  }
}

export interface SeaPhosphorDebugOverride {
  readonly sunVisible?: number;
  readonly sunDirZ?: number;
  readonly archlight?: number;
}

export class SeaPhosphorPass implements RenderPass {
  readonly name = 'sea-phosphor';
  readonly order = SEA_PHOSPHOR_PASS_ORDER;

  readonly stats: SeaPhosphorPassStats = {
    lastVisibleCount: 0,
    lastDrawCalls: 0,
    lastCoalesced: false,
    lastCacheHit: false,
    lastNightGain: 0,
    lastSkippedReason: 'no-shoreline',
    lastBindGroupRebuilds: 0,
  };

  #initToken = 0;
  #destroyed = false;
  #device: GPUDevice | null = null;
  #ring: RingSpec | null = null;
  #pipeline: GPURenderPipeline | null = null;
  #layout: GPUBindGroupLayout | null = null;
  #instanceBuffer: GPUBuffer | null = null;
  #paramsBuffer: GPUBuffer | null = null;
  #bindGroup: GPUBindGroup | null = null;
  #boundFrameUniforms: GPUBuffer | null = null;

  #enabled = true;
  #reducedMotion = false;
  #heightSampler: SeaPhosphorHeightSampler = defaultSeaPhosphorHeightSampler;
  #debugOverride: SeaPhosphorDebugOverride | null = null;

  readonly #scratch = createSeaPhosphorScratch();
  readonly #paramsData = new Float32Array(SP_PARAMS_FLOATS);
  readonly #lightSample = createLightSample();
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

  constructor() {
    this.#passDesc = {
      label: 'sea-phosphor-pass',
      colorAttachments: [this.#colorAttachment],
      depthStencilAttachment: this.#depthAttachment,
    };
  }

  setEnabled(enabled: boolean): void {
    this.#enabled = Boolean(enabled);
  }

  setReducedMotion(reduced: boolean): void {
    this.#reducedMotion = Boolean(reduced);
  }

  setHeightSampler(sampler: SeaPhosphorHeightSampler | null): void {
    this.#heightSampler = sampler ?? defaultSeaPhosphorHeightSampler;
    this.#scratch.cacheValid = false;
  }

  setDebugOverride(override: SeaPhosphorDebugOverride | null): void {
    this.#debugOverride = override;
  }

  async init(device: GPUDevice, ring: RingSpec): Promise<void> {
    this.#destroyed = false;
    const token = ++this.#initToken;
    this.#device = device;
    this.#ring = ring;
    this.#scratch.cacheValid = false;

    let paramsBuffer: GPUBuffer | null = null;
    let instanceBuffer: GPUBuffer | null = null;
    try {
      const useF16 =
        typeof device.features?.has === 'function' && device.features.has('shader-f16');
      const module = device.createShaderModule({
        label: 'sea-phosphor-wgsl',
        code: buildSeaPhosphorShaderWgsl(useF16),
      });

      const layout = device.createBindGroupLayout({
        label: 'sea-phosphor-bgl',
        entries: [
          {
            binding: 0,
            visibility: SHADER_STAGE_VERTEX,
            buffer: { type: 'uniform' },
          },
          {
            binding: 1,
            visibility: SHADER_STAGE_VERTEX | SHADER_STAGE_FRAGMENT,
            buffer: { type: 'uniform' },
          },
          {
            binding: 2,
            visibility: SHADER_STAGE_VERTEX,
            buffer: { type: 'read-only-storage' },
          },
        ],
      });

      const pipelineLayout = device.createPipelineLayout({
        label: 'sea-phosphor-pl',
        bindGroupLayouts: [layout],
      });

      const desc: GPURenderPipelineDescriptor = {
        label: 'sea-phosphor-pipeline',
        layout: pipelineLayout,
        vertex: { module, entryPoint: 'vsMain' },
        fragment: {
          module,
          entryPoint: 'fsMain',
          targets: [
            {
              format: SCENE_COLOR_FORMAT,
              blend: {
                color: {
                  srcFactor: 'one',
                  dstFactor: 'one',
                  operation: 'add',
                },
                alpha: {
                  srcFactor: 'zero',
                  dstFactor: 'one',
                  operation: 'add',
                },
              },
            },
          ],
        },
        primitive: { topology: 'triangle-list', cullMode: 'none' },
        depthStencil: {
          format: SCENE_DEPTH_FORMAT,
          depthWriteEnabled: false,
          depthCompare: 'greater-equal',
        },
      };

      const pipeline =
        typeof device.createRenderPipelineAsync === 'function'
          ? await device.createRenderPipelineAsync(desc)
          : device.createRenderPipeline(desc);

      if (this.#destroyed || token !== this.#initToken) {
        return;
      }

      paramsBuffer = device.createBuffer({
        label: 'sea-phosphor-params',
        size: SP_PARAMS_BYTES,
        usage: BUFFER_USAGE_UNIFORM | BUFFER_USAGE_COPY_DST,
      });

      instanceBuffer = device.createBuffer({
        label: 'sea-phosphor-instances',
        size: SEA_PHOSPHOR_MAX_INSTANCES * SEA_PHOSPHOR_INSTANCE_BYTES,
        usage: BUFFER_USAGE_STORAGE | BUFFER_USAGE_COPY_DST,
      });

      if (this.#destroyed || token !== this.#initToken) {
        safeDestroy(paramsBuffer);
        safeDestroy(instanceBuffer);
        return;
      }

      safeDestroy(this.#paramsBuffer);
      safeDestroy(this.#instanceBuffer);

      this.#layout = layout;
      this.#pipeline = pipeline;
      this.#paramsBuffer = paramsBuffer;
      this.#instanceBuffer = instanceBuffer;
      this.#bindGroup = null;
      this.#boundFrameUniforms = null;
    } catch (err) {
      safeDestroy(paramsBuffer);
      safeDestroy(instanceBuffer);
      throw err;
    }
  }

  setRing(ring: RingSpec): void {
    this.#ring = ring;
    this.#scratch.cacheValid = false;
  }

  encode(ctx: FrameContext): void {
    this.stats.lastVisibleCount = 0;
    this.stats.lastDrawCalls = 0;
    this.stats.lastCoalesced = false;
    this.stats.lastCacheHit = false;
    this.stats.lastNightGain = 0;

    if (
      this.#destroyed ||
      !this.#pipeline ||
      !this.#device ||
      !this.#layout ||
      !this.#paramsBuffer ||
      !this.#instanceBuffer ||
      !ctx?.view ||
      !ctx.colorView ||
      !ctx.depthView ||
      !ctx.frameUniforms ||
      !ctx.encoder
    ) {
      this.stats.lastSkippedReason = 'inactive';
      return;
    }

    if (ctx.width <= 0 || ctx.height <= 0) {
      this.stats.lastSkippedReason = 'inactive';
      return;
    }

    const ring = ctx.ring ?? this.#ring;
    if (!ring) {
      this.stats.lastSkippedReason = 'inactive';
      return;
    }

    const rawAbsS = absS(ctx.view);
    const camAbsS = Number.isFinite(rawAbsS)
      ? rawAbsS
      : (Number.isFinite(ctx.view.ts0) ? ctx.view.ts0 : 0) * TILE_BASE_M +
        (Number.isFinite(ctx.view.s) ? ctx.view.s : 0);
    const camU = Number.isFinite(ctx.view.u) ? ctx.view.u : 0;
    const camH = Number.isFinite(ctx.view.h) ? ctx.view.h : 0;
    const safeTimeS = Number.isFinite(ctx.timeS) ? ctx.timeS : 0;

    let sunVisible: number;
    let sunDirZ: number;
    let archlight: number;

    if (
      this.#debugOverride?.sunVisible !== undefined &&
      this.#debugOverride?.sunDirZ !== undefined
    ) {
      sunVisible = this.#debugOverride.sunVisible;
      sunDirZ = this.#debugOverride.sunDirZ;
      archlight = this.#debugOverride.archlight ?? (ring.ends === 'caps' ? 0.12 : 0.22);
    } else {
      lightAtInto(ring, camAbsS, camU, safeTimeS, this.#lightSample);
      sunVisible = this.#debugOverride?.sunVisible ?? this.#lightSample.sunVisible;
      sunDirZ = this.#debugOverride?.sunDirZ ?? this.#lightSample.sunDirLocal[2];
      archlight = this.#debugOverride?.archlight ?? (ring.ends === 'caps' ? 0.12 : 0.22);
    }

    const clampedZ = Math.min(1, Math.max(-1, sunDirZ));
    const sunElevRad = Math.asin(clampedZ);
    const skip = seaPhosphorSkipReason(ring, camH, sunElevRad, sunVisible, this.#enabled);
    if (skip !== 'none') {
      this.stats.lastSkippedReason = skip;
      return;
    }

    const nightGain = computePhosphorNightGain(sunElevRad, sunVisible);
    this.stats.lastNightGain = nightGain;

    const maxInstances = ctx.quality === 'low' ? SEA_PHOSPHOR_CAPS.low : SEA_PHOSPHOR_CAPS.high;

    const packed = packSeaPhosphorInto(
      ring,
      camAbsS,
      camU,
      camH,
      maxInstances,
      this.#heightSampler,
      this.#scratch,
    );
    this.stats.lastCacheHit = packed.cacheHit;

    if (packed.visibleCount <= 0) {
      this.stats.lastSkippedReason = 'no-shoreline';
      return;
    }

    this.stats.lastSkippedReason = 'none';
    this.stats.lastVisibleCount = packed.visibleCount;

    const hifiCtx = ctx as HifiFrameContext;
    const shared = hifiCtx.sharedColorPass;
    const canCoalesce = Boolean(shared?.encoder && (shared.hasDepth || shared.hasReadOnlyDepth));
    if (!canCoalesce && typeof ctx.encoder.beginRenderPass !== 'function') {
      this.stats.lastSkippedReason = 'inactive';
      return;
    }

    const simT = this.#reducedMotion ? SEA_PHOSPHOR_FROZEN_TIME_S : safeTimeS;
    const archBoost = Math.min(0.25, Math.max(0, archlight) * 0.25);

    this.#paramsData[0] = simT;
    this.#paramsData[1] = nightGain;
    this.#paramsData[2] = this.#reducedMotion ? 1.0 : 0.0;
    this.#paramsData[3] = SEA_PHOSPHOR_HDR_CAP;
    this.#paramsData[4] = archBoost;
    this.#paramsData[5] = 0;
    this.#paramsData[6] = 0;
    this.#paramsData[7] = 0;

    this.#device.queue.writeBuffer(
      this.#paramsBuffer,
      0,
      this.#paramsData.buffer,
      this.#paramsData.byteOffset,
      SP_PARAMS_BYTES,
    );

    const instanceFloats = packed.visibleCount * SEA_PHOSPHOR_INSTANCE_FLOATS;
    this.#device.queue.writeBuffer(
      this.#instanceBuffer,
      0,
      this.#scratch.packed.buffer,
      this.#scratch.packed.byteOffset,
      instanceFloats * 4,
    );

    if (!this.#bindGroup || this.#boundFrameUniforms !== ctx.frameUniforms) {
      this.#bindGroup = this.#device.createBindGroup({
        label: 'sea-phosphor-bg',
        layout: this.#layout,
        entries: [
          { binding: 0, resource: { buffer: ctx.frameUniforms } },
          { binding: 1, resource: { buffer: this.#paramsBuffer } },
          { binding: 2, resource: { buffer: this.#instanceBuffer } },
        ],
      });
      this.#boundFrameUniforms = ctx.frameUniforms;
      this.stats.lastBindGroupRebuilds++;
    }

    if (canCoalesce && shared) {
      applySharedColorViewport(
        shared.encoder,
        hifiCtx.targets?.internalWidth,
        hifiCtx.targets?.internalHeight,
        ctx.width,
        ctx.height,
      );
      shared.encoder.setPipeline(this.#pipeline);
      shared.encoder.setBindGroup(0, this.#bindGroup);
      shared.encoder.draw(6, packed.visibleCount, 0, 0);
      this.stats.lastCoalesced = true;
      this.stats.lastDrawCalls = 1;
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
      pass.setPipeline(this.#pipeline);
      pass.setBindGroup(0, this.#bindGroup);
      pass.draw(6, packed.visibleCount, 0, 0);
    } finally {
      try {
        pass?.end();
      } finally {
        this.#colorAttachment.view = undefined as unknown as GPUTextureView;
        this.#depthAttachment.view = undefined as unknown as GPUTextureView;
      }
    }
    this.stats.lastCoalesced = false;
    this.stats.lastDrawCalls = 1;
  }

  destroy(): void {
    this.#destroyed = true;
    this.#initToken++;
    safeDestroy(this.#paramsBuffer);
    safeDestroy(this.#instanceBuffer);
    this.#paramsBuffer = null;
    this.#instanceBuffer = null;
    this.#bindGroup = null;
    this.#boundFrameUniforms = null;
    this.#colorAttachment.view = undefined as unknown as GPUTextureView;
    this.#depthAttachment.view = undefined as unknown as GPUTextureView;
    this.#pipeline = null;
    this.#layout = null;
    this.#device = null;
    this.#ring = null;
    this.#scratch.cacheValid = false;
    this.stats.lastVisibleCount = 0;
    this.stats.lastDrawCalls = 0;
    this.stats.lastCoalesced = false;
    this.stats.lastCacheHit = false;
    this.stats.lastNightGain = 0;
  }
}

export const createSeaPhosphorPass: RenderPassFactory = () => new SeaPhosphorPass();

export default createSeaPhosphorPass;
