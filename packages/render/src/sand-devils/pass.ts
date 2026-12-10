// Auto-discovered sunbaked desert dust devils & windblown sand-crest veils render pass
// (`?flags=sand-devils`, order 306 = PASS_ORDER.atmosphere + 6).
// Coalesces directly into depth-attached `ctx.sharedColorPass` with HiFi-TAA-safe
// `applySharedColorViewport(pass, hifiCtx.targets?.internalWidth, hifiCtx.targets?.internalHeight, ctx.width, ctx.height)`,
// reversed-Z `depthCompare: 'greater-equal'` (`depthWriteEnabled: false`, never sampling writable depth),
// `shader-f16` + `f32`, strict `0`-draw fast-skips on inactive / airless / wrecked / night (`daylight < 0.30`) /
// non-basin / O'Neill Option B window strips, zero per-frame heap allocations, and exact `0`-px
// `prefers-reduced-motion` freeze.
import {
  absS,
  FRAME_UNIFORMS_WGSL,
  type FrameContext,
  floorMod,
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
  computeSandDaylight,
  createSandDevilsScratch,
  defaultSandHeightSampler,
  packSandDevilsInto,
  SAND_DEVILS_FLAG,
  SAND_DEVILS_FROZEN_TIME_S,
  SAND_DEVILS_INSTANCE_BYTES,
  SAND_DEVILS_INSTANCE_FLOATS,
  SAND_DEVILS_MAX_INSTANCES,
  SAND_DEVILS_PASS_ORDER,
  type SandDevilsPassStats,
  type SandHeightSampler,
  sandDevilsSkipReason,
} from './placement.ts';
import sandDevilsBodyWgsl from './sand-devils.wgsl?raw';

/** Feature flag gating sunbaked desert dust devils & windblown sand-crest veils. */
export const flag = SAND_DEVILS_FLAG;

const SD_F32_ALIASES = [
  'alias sdf16 = f32;',
  'alias sdvec2 = vec2<f32>;',
  'alias sdvec3 = vec3<f32>;',
  'alias sdvec4 = vec4<f32>;',
].join('\n');

const SD_F16_ALIASES = [
  'enable f16;',
  'alias sdf16 = f16;',
  'alias sdvec2 = vec2<f16>;',
  'alias sdvec3 = vec3<f16>;',
  'alias sdvec4 = vec4<f16>;',
].join('\n');

/**
 * Composes WGSL for `SandDevilsPass`, enabling `shader-f16` packed varyings when supported by
 * the adapter (`f32` fallback for SwiftShader / non-f16).
 */
export function buildSandDevilsShaderWgsl(useF16 = false): string {
  return composeWgsl(
    useF16 ? SD_F16_ALIASES : SD_F32_ALIASES,
    FRAME_UNIFORMS_WGSL,
    CYLINDER_MATH_WGSL,
    sandDevilsBodyWgsl,
  );
}

/** Full composed WGSL shader source (`f32` fallback exported for unit/browser inspection). */
export const SAND_DEVILS_SHADER_WGSL = buildSandDevilsShaderWgsl(false);

const SD_PARAMS_FLOATS = 12;
const SD_PARAMS_BYTES = SD_PARAMS_FLOATS * 4;
// Numeric WebGPU bitflag constants so Node mock-device tests need no WebGPU globals.
const SHADER_STAGE_VERTEX = 0x1;
const SHADER_STAGE_FRAGMENT = 0x2;
const BUFFER_USAGE_COPY_DST = 0x0008;
const BUFFER_USAGE_UNIFORM = 0x0040;
const BUFFER_USAGE_STORAGE = 0x0080;

export interface SandDevilsDebugOverride {
  readonly sunVisible?: number;
  readonly sunDirLocal?: readonly [number, number, number];
}

export class SandDevilsPass implements RenderPass {
  readonly name = 'sand-devils';
  readonly order = SAND_DEVILS_PASS_ORDER;

  readonly stats: SandDevilsPassStats = {
    lastVisibleCount: 0,
    lastDrawCalls: 0,
    lastCoalesced: false,
    lastCacheHit: false,
    lastDaylight: 0,
    lastSkippedReason: 'no-basins',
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
  #heightSampler: SandHeightSampler = defaultSandHeightSampler;
  #debugOverride: SandDevilsDebugOverride | null = null;

  // Pre-allocated CPU scratch (zero per-frame heap allocations in encode()).
  readonly #scratch = createSandDevilsScratch(SAND_DEVILS_MAX_INSTANCES);
  readonly #paramsData = new Float32Array(SD_PARAMS_FLOATS);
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
      label: 'sand-devils',
      colorAttachments: [this.#colorAttachment],
      depthStencilAttachment: this.#depthAttachment,
    };
  }

  /** Enables or disables desert dust devils & sand veils (`0`-draw fast-skip when disabled). */
  setEnabled(enabled: boolean): void {
    this.#enabled = Boolean(enabled);
  }

  /** Freezes helical rotation & sand drift cleanly (`prefers-reduced-motion`). */
  setReducedMotion(reduced: boolean): void {
    this.#reducedMotion = Boolean(reduced);
  }

  /** Overrides terrain height sampling (pluggable worldgen or deterministic tests). */
  setHeightSampler(sampler: SandHeightSampler | null): void {
    this.#heightSampler = sampler ?? defaultSandHeightSampler;
  }

  /** Optional deterministic lighting override for tests and workbenches (`null` clears). */
  setDebugOverride(override: SandDevilsDebugOverride | null): void {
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
        label: 'sand-devils',
        code: hasF16 ? buildSandDevilsShaderWgsl(true) : SAND_DEVILS_SHADER_WGSL,
      });

      const layout = device.createBindGroupLayout({
        label: 'sand-devils',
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
        label: 'sand-devils',
        bindGroupLayouts: [layout],
      });

      const pipelineDesc: GPURenderPipelineDescriptor = {
        label: 'sand-devils',
        layout: pipelineLayout,
        vertex: {
          module,
          entryPoint: 'vsSandDevil',
        },
        fragment: {
          module,
          entryPoint: 'fsSandDevil',
          targets: [
            {
              format: SCENE_COLOR_FORMAT,
              blend: {
                color: {
                  srcFactor: 'one',
                  dstFactor: 'one-minus-src-alpha',
                  operation: 'add',
                },
                alpha: {
                  srcFactor: 'one',
                  dstFactor: 'one-minus-src-alpha',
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
          ? await device
              .createRenderPipelineAsync(pipelineDesc)
              .catch(() => device.createRenderPipeline(pipelineDesc))
          : device.createRenderPipeline(pipelineDesc);

      if (this.#destroyed || token !== this.#initToken) {
        return;
      }

      instanceBuffer = device.createBuffer({
        label: 'sand-devils-instances',
        size: SAND_DEVILS_MAX_INSTANCES * SAND_DEVILS_INSTANCE_BYTES,
        usage: BUFFER_USAGE_STORAGE | BUFFER_USAGE_COPY_DST,
      });

      paramsBuffer = device.createBuffer({
        label: 'sand-devils-params',
        size: SD_PARAMS_BYTES,
        usage: BUFFER_USAGE_UNIFORM | BUFFER_USAGE_COPY_DST,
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
    this.stats.lastCacheHit = false;

    if (!this.#enabled) {
      this.stats.lastSkippedReason = 'inactive';
      return;
    }

    const hifiCtx = ctx as HifiFrameContext;
    const shared = hifiCtx.sharedColorPass;
    const coalesced = Boolean(shared?.encoder && (shared.hasDepth || shared.hasReadOnlyDepth));

    if (
      this.#destroyed ||
      !this.#device ||
      !this.#pipeline ||
      !this.#layout ||
      !this.#instanceBuffer ||
      !this.#paramsBuffer ||
      !this.#ring ||
      !ctx?.view ||
      !ctx.frameUniforms ||
      (!coalesced &&
        (!ctx.colorView ||
          !ctx.depthView ||
          !ctx.encoder ||
          typeof ctx.encoder.beginRenderPass !== 'function'))
    ) {
      this.stats.lastSkippedReason = 'no-basins';
      return;
    }

    if (
      !Number.isFinite(ctx.width) ||
      !Number.isFinite(ctx.height) ||
      ctx.width < 1 ||
      ctx.height < 1
    ) {
      this.stats.lastSkippedReason = 'no-basins';
      return;
    }

    const ring = this.#ring;
    const halfW = Number.isFinite(ring.widthM) && ring.widthM > 0 ? 0.5 * ring.widthM : 0;
    const rawU = Number.isFinite(ctx.view.u) ? ctx.view.u : 0;
    const camU = halfW > 0 ? Math.min(halfW, Math.max(-halfW, rawU)) : rawU;
    const rawAbsS = absS(ctx.view);
    const camAbsS = Number.isFinite(rawAbsS)
      ? rawAbsS
      : (Number.isFinite(ctx.view.ts0) ? ctx.view.ts0 : 0) * TILE_BASE_M +
        (Number.isFinite(ctx.view.s) ? ctx.view.s : 0);
    const safeTimeS = Number.isFinite(ctx.timeS) ? ctx.timeS : 0;

    let sunVis: number;
    let sunX: number;
    let sunY: number;
    let sunZ: number;
    if (
      this.#debugOverride?.sunVisible !== undefined &&
      this.#debugOverride?.sunDirLocal !== undefined
    ) {
      sunVis = this.#debugOverride.sunVisible;
      sunX = this.#debugOverride.sunDirLocal[0];
      sunY = this.#debugOverride.sunDirLocal[1];
      sunZ = this.#debugOverride.sunDirLocal[2];
    } else {
      lightAtInto(ring, camAbsS, camU, safeTimeS, this.#lightSample);
      sunVis = this.#debugOverride?.sunVisible ?? this.#lightSample.sunVisible;
      sunX = this.#debugOverride?.sunDirLocal?.[0] ?? this.#lightSample.sunDirLocal[0];
      sunY = this.#debugOverride?.sunDirLocal?.[1] ?? this.#lightSample.sunDirLocal[1];
      sunZ = this.#debugOverride?.sunDirLocal?.[2] ?? this.#lightSample.sunDirLocal[2];
    }

    const daylight = computeSandDaylight(sunVis, sunZ);
    this.stats.lastDaylight = daylight;

    const skip = sandDevilsSkipReason(ring, daylight, this.#enabled);
    if (skip !== 'none') {
      this.stats.lastSkippedReason = skip;
      return;
    }

    const visible = packSandDevilsInto(ring, camAbsS, camU, this.#heightSampler, this.#scratch);
    this.stats.lastCacheHit = this.#scratch.lastCacheHit;
    if (visible <= 0) {
      this.stats.lastSkippedReason = 'no-basins';
      return;
    }

    const starRgb = ring.star?.colorRGB;
    const sunR = Number.isFinite(starRgb?.[0]) ? (starRgb?.[0] ?? 1.0) : 1.0;
    const sunG = Number.isFinite(starRgb?.[1]) ? (starRgb?.[1] ?? 0.94) : 0.94;
    const sunB = Number.isFinite(starRgb?.[2]) ? (starRgb?.[2] ?? 0.84) : 0.84;

    const sunLen = Math.hypot(sunX, sunY, sunZ) || 1;
    const p0 = Math.fround(
      this.#reducedMotion ? SAND_DEVILS_FROZEN_TIME_S : floorMod(safeTimeS, 4096),
    );
    const p1 = this.#reducedMotion ? 0 : 1;
    const p2 = Math.fround(daylight);
    const p3 = 0;
    const p4 = Math.fround(sunX / sunLen);
    const p5 = Math.fround(sunY / sunLen);
    const p6 = Math.fround(sunZ / sunLen);
    const p7 = 0;
    const p8 = Math.fround(Math.min(1.2, Math.max(0.4, sunR)));
    const p9 = Math.fround(Math.min(1.2, Math.max(0.4, sunG)));
    const p10 = Math.fround(Math.min(1.2, Math.max(0.4, sunB)));
    const p11 = 0;

    if (
      this.#paramsData[0] !== p0 ||
      this.#paramsData[1] !== p1 ||
      this.#paramsData[2] !== p2 ||
      this.#paramsData[3] !== p3 ||
      this.#paramsData[4] !== p4 ||
      this.#paramsData[5] !== p5 ||
      this.#paramsData[6] !== p6 ||
      this.#paramsData[7] !== p7 ||
      this.#paramsData[8] !== p8 ||
      this.#paramsData[9] !== p9 ||
      this.#paramsData[10] !== p10 ||
      this.#paramsData[11] !== p11
    ) {
      this.#paramsData[0] = p0;
      this.#paramsData[1] = p1;
      this.#paramsData[2] = p2;
      this.#paramsData[3] = p3;
      this.#paramsData[4] = p4;
      this.#paramsData[5] = p5;
      this.#paramsData[6] = p6;
      this.#paramsData[7] = p7;
      this.#paramsData[8] = p8;
      this.#paramsData[9] = p9;
      this.#paramsData[10] = p10;
      this.#paramsData[11] = p11;
      this.#device.queue.writeBuffer(this.#paramsBuffer, 0, this.#paramsData);
    }

    this.#device.queue.writeBuffer(
      this.#instanceBuffer,
      0,
      this.#scratch.instances,
      0,
      visible * SAND_DEVILS_INSTANCE_FLOATS,
    );

    if (!this.#bindGroup || this.#boundFrameUniforms !== ctx.frameUniforms) {
      this.#bindGroup = this.#device.createBindGroup({
        label: 'sand-devils',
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

    let pass: GPURenderPassEncoder | null = null;
    try {
      if (coalesced && shared) {
        pass = shared.encoder;
        applySharedColorViewport(
          pass,
          hifiCtx.targets?.internalWidth,
          hifiCtx.targets?.internalHeight,
          ctx.width,
          ctx.height,
        );
      } else {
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

const factory: RenderPassFactory = () => new SandDevilsPass();
export default factory;
