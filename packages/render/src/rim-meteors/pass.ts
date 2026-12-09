// Auto-discovered upper-atmosphere grazing rim meteors & ionized twilight bolides pass
// (`?flags=rim-meteors`, order 268). Coalesces directly into `ctx.sharedColorPass` with
// additive HDR blending and reversed-Z `depthCompare: 'greater-equal'` (`depthWriteEnabled: false`,
// compatible with both writable and read-only depth attachments), fast-skips with 0 draws on
// closed O'Neill cylinders (`ends === 'caps'`), airless/wrecked worlds, and bright midday
// (`sunElev > 0.08 rad`), runs in 1 single instanced draw call (`shader-f16` + `f32`), and
// allocates zero heap objects per frame in `encode()`.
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
import type { HifiFrameContext } from '../frame/hifi-hooks.ts';
import { SCENE_COLOR_FORMAT, SCENE_DEPTH_FORMAT } from '../frame/targets.ts';
import { composeWgsl } from '../wgsl/index.ts';
import {
  computeMeteorSkyGain,
  createRimMeteorsPackScratch,
  packRimMeteorsInto,
  RIM_METEOR_FROZEN_TIME_S,
  RIM_METEOR_INSTANCE_BYTES,
  RIM_METEOR_INSTANCE_FLOATS,
  RIM_METEOR_MAX_ACTIVE,
  RIM_METEORS_FLAG,
  RIM_METEORS_PASS_ORDER,
  type RimMeteorsPassStats,
  rimMeteorsSkipReason,
} from './placement.ts';
import rimMeteorsBodyWgsl from './rim-meteors.wgsl?raw';

/** Feature flag gating upper-atmosphere grazing rim meteors & bolides (`?flags=rim-meteors`). */
export const flag = RIM_METEORS_FLAG;

const RM_F32_ALIASES = [
  'alias rmf16 = f32;',
  'alias rmvec2 = vec2<f32>;',
  'alias rmvec3 = vec3<f32>;',
  'alias rmvec4 = vec4<f32>;',
].join('\n');

const RM_F16_ALIASES = [
  'enable f16;',
  'alias rmf16 = f16;',
  'alias rmvec2 = vec2<f16>;',
  'alias rmvec3 = vec3<f16>;',
  'alias rmvec4 = vec4<f16>;',
].join('\n');

/**
 * Composes WGSL for `RimMeteorsPass`, enabling `shader-f16` packed varyings when supported by
 * the adapter (`f32` fallback for SwiftShader / non-f16).
 */
export function buildRimMeteorsShaderWgsl(useF16 = false): string {
  return composeWgsl(
    useF16 ? RM_F16_ALIASES : RM_F32_ALIASES,
    FRAME_UNIFORMS_WGSL,
    rimMeteorsBodyWgsl,
  );
}

/** Full composed WGSL shader source (`f32` fallback exported for unit/browser inspection). */
export const RIM_METEORS_SHADER_WGSL = buildRimMeteorsShaderWgsl(false);

const RM_PARAMS_BYTES = 16;

export interface RimMeteorsDebugOverride {
  readonly sunVisible?: number;
  readonly sunDirZ?: number;
}

export class RimMeteorsPass implements RenderPass {
  readonly name = 'rim-meteors';
  readonly order = RIM_METEORS_PASS_ORDER;

  readonly stats: RimMeteorsPassStats = {
    lastVisibleCount: 0,
    lastDrawCalls: 0,
    lastCoalesced: false,
    lastSkippedReason: 'empty',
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
  #debugOverride: RimMeteorsDebugOverride | null = null;

  // Pre-allocated CPU scratch (zero per-frame heap allocations in encode()).
  readonly #scratch = createRimMeteorsPackScratch(RIM_METEOR_MAX_ACTIVE);
  readonly #paramsData = new Float32Array(4);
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
      label: 'rim-meteors',
      colorAttachments: [this.#colorAttachment],
      depthStencilAttachment: this.#depthAttachment,
    };
  }

  /** Enables or disables rim meteors (0-draw fast-skip when disabled). */
  setEnabled(enabled: boolean): void {
    this.#enabled = Boolean(enabled);
  }

  /** Freezes meteor motion & plasma shimmer cleanly (`prefers-reduced-motion`). */
  setReducedMotion(reduced: boolean): void {
    this.#reducedMotion = Boolean(reduced);
  }

  /** Optional deterministic lighting override for tests and workbenches (`null` clears). */
  setDebugOverride(override: RimMeteorsDebugOverride | null): void {
    this.#debugOverride = override;
  }

  setRing(ring: RingSpec): void {
    this.#ring = ring;
  }

  async init(device: GPUDevice, ring: RingSpec): Promise<void> {
    this.destroy();
    const token = ++this.#initToken;
    this.#destroyed = false;
    this.#ring = ring;

    let instanceBuffer: GPUBuffer | null = null;
    let paramsBuffer: GPUBuffer | null = null;

    try {
      const hasF16 =
        typeof device.features?.has === 'function' && device.features.has('shader-f16');
      const module = device.createShaderModule({
        label: 'rim-meteors',
        code: hasF16 ? buildRimMeteorsShaderWgsl(true) : RIM_METEORS_SHADER_WGSL,
      });

      const layout = device.createBindGroupLayout({
        label: 'rim-meteors',
        entries: [
          {
            binding: 0,
            visibility: GPUShaderStage.VERTEX,
            buffer: { type: 'uniform' },
          },
          {
            binding: 1,
            visibility: GPUShaderStage.VERTEX | GPUShaderStage.FRAGMENT,
            buffer: { type: 'uniform' },
          },
          {
            binding: 2,
            visibility: GPUShaderStage.VERTEX,
            buffer: { type: 'read-only-storage' },
          },
        ],
      });

      const pipelineLayout = device.createPipelineLayout({
        label: 'rim-meteors',
        bindGroupLayouts: [layout],
      });

      const pipelineDesc: GPURenderPipelineDescriptor = {
        label: 'rim-meteors',
        layout: pipelineLayout,
        vertex: {
          module,
          entryPoint: 'vsRimMeteor',
        },
        fragment: {
          module,
          entryPoint: 'fsRimMeteor',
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
        depthStencil: {
          format: SCENE_DEPTH_FORMAT,
          depthWriteEnabled: false,
          depthCompare: 'greater-equal',
        },
        primitive: {
          topology: 'triangle-list',
          cullMode: 'none',
        },
      };

      const pipeline =
        typeof device.createRenderPipelineAsync === 'function'
          ? await device.createRenderPipelineAsync(pipelineDesc)
          : device.createRenderPipeline(pipelineDesc);

      if (this.#destroyed || token !== this.#initToken) {
        return;
      }

      instanceBuffer = device.createBuffer({
        label: 'rim-meteors-instances',
        size: RIM_METEOR_MAX_ACTIVE * RIM_METEOR_INSTANCE_BYTES,
        usage: GPUBufferUsage.STORAGE | GPUBufferUsage.COPY_DST,
      });

      paramsBuffer = device.createBuffer({
        label: 'rim-meteors-params',
        size: RM_PARAMS_BYTES,
        usage: GPUBufferUsage.UNIFORM | GPUBufferUsage.COPY_DST,
      });

      if (this.#destroyed || token !== this.#initToken) {
        instanceBuffer.destroy();
        paramsBuffer.destroy();
        return;
      }

      this.#device = device;
      this.#pipeline = pipeline;
      this.#layout = layout;
      this.#instanceBuffer = instanceBuffer;
      this.#paramsBuffer = paramsBuffer;
      this.#bindGroup = null;
      this.#boundFrameUniforms = null;
      this.#paramsData.fill(Number.NaN);
    } catch (err) {
      try {
        instanceBuffer?.destroy();
      } catch {}
      try {
        paramsBuffer?.destroy();
      } catch {}
      throw err;
    }
  }

  encode(ctx: FrameContext): void {
    this.stats.lastVisibleCount = 0;
    this.stats.lastDrawCalls = 0;
    this.stats.lastCoalesced = false;

    if (!this.#enabled) {
      this.stats.lastSkippedReason = 'disabled';
      return;
    }

    if (
      this.#destroyed ||
      !this.#device ||
      !this.#pipeline ||
      !this.#layout ||
      !this.#instanceBuffer ||
      !this.#paramsBuffer ||
      !this.#ring
    ) {
      this.stats.lastSkippedReason = 'empty';
      return;
    }

    if (
      !Number.isFinite(ctx.width) ||
      !Number.isFinite(ctx.height) ||
      ctx.width < 1 ||
      ctx.height < 1
    ) {
      this.stats.lastSkippedReason = 'empty';
      return;
    }

    const ring = this.#ring;
    const halfW = Number.isFinite(ring.widthM) && ring.widthM > 0 ? 0.5 * ring.widthM : 0;
    const rawU = Number.isFinite(ctx.view.u) ? ctx.view.u : 0;
    const camUClamped = Math.min(halfW, Math.max(-halfW, rawU));
    const rawAbsS = absS(ctx.view);
    const camAbsS = Number.isFinite(rawAbsS)
      ? rawAbsS
      : (Number.isFinite(ctx.view.ts0) ? ctx.view.ts0 : 0) * TILE_BASE_M +
        (Number.isFinite(ctx.view.s) ? ctx.view.s : 0);
    const safeTimeS = Number.isFinite(ctx.timeS) ? ctx.timeS : 0;

    let sunVis: number;
    let sunDirZ: number;
    if (
      this.#debugOverride?.sunVisible !== undefined &&
      this.#debugOverride?.sunDirZ !== undefined
    ) {
      sunVis = this.#debugOverride.sunVisible;
      sunDirZ = this.#debugOverride.sunDirZ;
    } else {
      lightAtInto(ring, camAbsS, camUClamped, safeTimeS, this.#lightSample);
      sunVis = this.#debugOverride?.sunVisible ?? this.#lightSample.sunVisible;
      sunDirZ = this.#debugOverride?.sunDirZ ?? this.#lightSample.sunDirLocal[2];
    }

    const skip = rimMeteorsSkipReason(ring, sunVis, sunDirZ);
    if (skip !== 'none') {
      this.stats.lastSkippedReason = skip;
      return;
    }

    const skyGain = computeMeteorSkyGain(sunVis, sunDirZ);
    if (skyGain <= 0.01) {
      this.stats.lastSkippedReason = 'daylight';
      return;
    }

    const simTimeS = this.#reducedMotion ? RIM_METEOR_FROZEN_TIME_S : safeTimeS;
    const visible = packRimMeteorsInto(ring, simTimeS, skyGain, this.#scratch);
    if (visible <= 0) {
      this.stats.lastSkippedReason = 'empty';
      return;
    }

    const animTime = Math.fround(this.#reducedMotion ? 0 : safeTimeS % 1024);
    const motionScale = this.#reducedMotion ? 0 : 1;
    const gainF32 = Math.fround(skyGain);
    if (
      this.#paramsData[0] !== animTime ||
      this.#paramsData[1] !== motionScale ||
      this.#paramsData[2] !== gainF32 ||
      this.#paramsData[3] !== 0
    ) {
      this.#paramsData[0] = animTime;
      this.#paramsData[1] = motionScale;
      this.#paramsData[2] = gainF32;
      this.#paramsData[3] = 0;
      this.#device.queue.writeBuffer(this.#paramsBuffer, 0, this.#paramsData);
    }

    this.#device.queue.writeBuffer(
      this.#instanceBuffer,
      0,
      this.#scratch.instances,
      0,
      visible * RIM_METEOR_INSTANCE_FLOATS,
    );

    if (!this.#bindGroup || this.#boundFrameUniforms !== ctx.frameUniforms) {
      this.#bindGroup = this.#device.createBindGroup({
        label: 'rim-meteors',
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

    const hifiCtx = ctx as HifiFrameContext;
    const shared = hifiCtx.sharedColorPass;
    const coalesced = Boolean(shared?.hasDepth);
    let pass: GPURenderPassEncoder | null = null;
    try {
      if (coalesced && shared) {
        pass = shared.encoder;
        const targets = hifiCtx.targets;
        const rawW =
          targets && Number.isFinite(targets.internalWidth) && targets.internalWidth >= 1
            ? targets.internalWidth
            : ctx.width;
        const rawH =
          targets && Number.isFinite(targets.internalHeight) && targets.internalHeight >= 1
            ? targets.internalHeight
            : ctx.height;
        const fbW = Number.isFinite(rawW) && rawW >= 1 ? Math.floor(rawW) : 0;
        const fbH = Number.isFinite(rawH) && rawH >= 1 ? Math.floor(rawH) : 0;
        if (fbW > 0 && fbH > 0) {
          if (typeof pass.setViewport === 'function') {
            pass.setViewport(0, 0, fbW, fbH, 0, 1);
          }
          if (typeof pass.setScissorRect === 'function') {
            pass.setScissorRect(0, 0, fbW, fbH);
          }
        }
      } else {
        this.#colorAttachment.view = ctx.colorView;
        this.#depthAttachment.view = ctx.depthView;
        pass = ctx.encoder.beginRenderPass(this.#passDesc);
      }

      pass.setPipeline(this.#pipeline);
      pass.setBindGroup(0, this.#bindGroup);
      pass.draw(6, visible, 0, 0);
    } finally {
      if (!coalesced) {
        try {
          pass?.end();
        } finally {
          this.#colorAttachment.view = undefined as unknown as GPUTextureView;
          this.#depthAttachment.view = undefined as unknown as GPUTextureView;
        }
      }
    }

    this.stats.lastVisibleCount = visible;
    this.stats.lastDrawCalls = 1;
    this.stats.lastCoalesced = coalesced;
    this.stats.lastSkippedReason = 'none';
  }

  destroy(): void {
    this.#initToken++;
    this.#destroyed = true;
    this.#device = null;
    this.#pipeline = null;
    this.#layout = null;
    this.#bindGroup = null;
    this.#boundFrameUniforms = null;

    try {
      this.#instanceBuffer?.destroy();
    } catch {}
    this.#instanceBuffer = null;
    try {
      this.#paramsBuffer?.destroy();
    } catch {}
    this.#paramsBuffer = null;

    this.#colorAttachment.view = undefined as unknown as GPUTextureView;
    this.#depthAttachment.view = undefined as unknown as GPUTextureView;
  }
}

const factory: RenderPassFactory = () => new RimMeteorsPass();
export default factory;
