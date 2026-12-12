// Auto-discovered sunbaked desert dust devils & windblown sand-crest veils render pass
// (`?flags=sand-devils`, order 306 = PASS_ORDER.atmosphere + 6).
// Coalesces directly into depth-attached `ctx.sharedColorPass` with HiFi-TAA-safe
// `applySharedColorViewport(pass, hifiCtx.targets?.internalWidth, hifiCtx.targets?.internalHeight, ctx.width, ctx.height)`,
// reversed-Z `depthCompare: 'greater-equal'` (`depthWriteEnabled: false`, never sampling writable depth),
// `shader-f16` + `f32`, strict `0`-draw fast-skips on inactive / airless / wrecked / night (`daylight < 0.30`) /
// non-basin / O'Neill Option B window strips, zero per-frame heap allocations, and exact `0`-px
// `prefers-reduced-motion` freeze.
import {
  FRAME_UNIFORMS_WGSL,
  type FrameContext,
  floorMod,
  type RenderPass,
  type RenderPassFactory,
  type RingSpec,
} from '@arcward/core';
import { createLightSample } from '@arcward/light';
import { applySharedColorViewport, type HifiFrameContext } from '../frame/hifi-hooks.ts';
import { SCENE_COLOR_FORMAT, SCENE_DEPTH_FORMAT } from '../frame/targets.ts';
import { CYLINDER_LIGHT_SOURCES_FLAG } from '../sky/cylinder-sources.ts';
import { frameLightAtInto } from '../sky/light-compat.ts';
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
  wrapSandDevilsAbsS,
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
/** Full composed `shader-f16` WGSL shader source exported for unit/browser inspection. */
export const SAND_DEVILS_SHADER_F16_WGSL = buildSandDevilsShaderWgsl(true);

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
  /** `?flags=cylinder-light-sources`: a closed cylinder's light comes from its own sources (`frameLightAtInto`), as the frame light does. */
  #cylinderSources = false;

  /** Called by the Renderer with the page flags each time the pass is mounted, before its first `encode`. */
  setRenderFlags(flags: ReadonlySet<string>): void {
    this.#cylinderSources = flags.has(CYLINDER_LIGHT_SOURCES_FLAG);
  }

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
    lastUploadedBytes: 0,
    usedF16: false,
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
  #usedF16 = false;

  #enabled = true;
  #reducedMotion = false;
  #heightSampler: SandHeightSampler = defaultSandHeightSampler;
  #debugOverride: SandDevilsDebugOverride | null = null;

  // Pre-allocated CPU scratch (zero per-frame heap allocations in encode()).
  readonly #scratch = createSandDevilsScratch(SAND_DEVILS_MAX_INSTANCES);
  readonly #paramsData = new Float32Array(SD_PARAMS_FLOATS);
  readonly #paramsWords = new Uint32Array(this.#paramsData.buffer);
  readonly #lastUploadedParamsWords = new Uint32Array(SD_PARAMS_FLOATS);
  #hasUploadedParams = false;
  readonly #instanceWords = new Uint32Array(this.#scratch.instances.buffer);
  readonly #lastUploadedInstanceWords = new Uint32Array(
    SAND_DEVILS_MAX_INSTANCES * SAND_DEVILS_INSTANCE_FLOATS,
  );
  #lastUploadedInstanceCount = -1;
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
    if (!ring || typeof ring !== 'object') return;
    this.#ring = ring;
  }

  async init(device: GPUDevice, ring: RingSpec): Promise<void> {
    this.destroy();
    const token = ++this.#initToken;
    this.#destroyed = false;
    this.#ring = ring;
    this.#hasUploadedParams = false;
    this.#lastUploadedInstanceCount = -1;

    let instanceBuffer: GPUBuffer | null = null;
    let paramsBuffer: GPUBuffer | null = null;

    try {
      const wantsF16 =
        typeof device.features?.has === 'function' && device.features.has('shader-f16');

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

      const compilePipeline = async (f16: boolean): Promise<GPURenderPipeline> => {
        const module = device.createShaderModule({
          label: f16 ? 'sand-devils.f16' : 'sand-devils',
          code: f16 ? SAND_DEVILS_SHADER_F16_WGSL : SAND_DEVILS_SHADER_WGSL,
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
        if (typeof device.createRenderPipelineAsync === 'function') {
          try {
            return await device.createRenderPipelineAsync(pipelineDesc);
          } catch (asyncErr) {
            if (typeof device.createRenderPipeline === 'function') {
              return device.createRenderPipeline(pipelineDesc);
            }
            throw asyncErr;
          }
        }
        return device.createRenderPipeline(pipelineDesc);
      };

      let usedF16 = wantsF16;
      let pipeline: GPURenderPipeline;
      try {
        pipeline = await compilePipeline(wantsF16);
      } catch (err) {
        if (!wantsF16 || this.#destroyed || token !== this.#initToken) throw err;
        usedF16 = false;
        pipeline = await compilePipeline(false);
      }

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
      this.#usedF16 = usedF16;
      this.stats.usedF16 = usedF16;
      this.stats.lastUploadedBytes = 0;
    } catch (err) {
      try {
        instanceBuffer?.destroy();
      } catch {}
      try {
        paramsBuffer?.destroy();
      } catch {}
      if (token === this.#initToken) {
        this.destroy();
      }
      throw err;
    }
  }

  encode(ctx: FrameContext): void {
    this.stats.lastVisibleCount = 0;
    this.stats.lastDrawCalls = 0;
    this.stats.lastCoalesced = false;
    this.stats.lastCacheHit = false;
    this.stats.lastUploadedBytes = 0;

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

    const targetW = hifiCtx.targets?.internalWidth;
    const targetH = hifiCtx.targets?.internalHeight;
    const rawW =
      targetW !== undefined && Number.isFinite(targetW) && targetW >= 1 ? targetW : ctx.width;
    const rawH =
      targetH !== undefined && Number.isFinite(targetH) && targetH >= 1 ? targetH : ctx.height;
    if (!Number.isFinite(rawW) || !Number.isFinite(rawH) || rawW < 1 || rawH < 1) {
      this.stats.lastSkippedReason = 'no-basins';
      return;
    }

    const ring = ctx.ring ?? this.#ring;
    const camH = Number.isFinite(ctx.view.h) ? ctx.view.h : 0;
    const staticSkip = sandDevilsSkipReason(ring, 1, this.#enabled, camH);
    if (staticSkip !== 'none') {
      this.stats.lastSkippedReason = staticSkip;
      return;
    }

    const halfW = Number.isFinite(ring.widthM) && ring.widthM > 0 ? 0.5 * ring.widthM : 0;
    const rawU = Number.isFinite(ctx.view.u) ? ctx.view.u : 0;
    const camU = halfW > 0 ? Math.min(halfW, Math.max(-halfW, rawU)) : rawU;
    const camAbsS = wrapSandDevilsAbsS(ctx.view, ring.circumferenceM);
    const safeTimeS = Number.isFinite(ctx.timeS) ? ctx.timeS : 0;
    const lightTimeS = this.#reducedMotion
      ? SAND_DEVILS_FROZEN_TIME_S
      : Number.isFinite(ctx.view.timeS)
        ? ctx.view.timeS
        : safeTimeS;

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
      frameLightAtInto(ring, camAbsS, camU, lightTimeS, this.#lightSample, this.#cylinderSources);
      sunVis = this.#debugOverride?.sunVisible ?? this.#lightSample.sunVisible;
      sunX = this.#debugOverride?.sunDirLocal?.[0] ?? this.#lightSample.sunDirLocal[0];
      sunY = this.#debugOverride?.sunDirLocal?.[1] ?? this.#lightSample.sunDirLocal[1];
      sunZ = this.#debugOverride?.sunDirLocal?.[2] ?? this.#lightSample.sunDirLocal[2];
    }

    const daylight = computeSandDaylight(sunVis, sunZ);
    this.stats.lastDaylight = daylight;

    const skip = sandDevilsSkipReason(ring, daylight, this.#enabled, camH);
    if (skip !== 'none') {
      this.stats.lastSkippedReason = skip;
      return;
    }

    const visible = packSandDevilsInto(
      ring,
      camAbsS,
      camU,
      this.#heightSampler,
      this.#scratch,
      camH,
    );
    this.stats.lastCacheHit = this.#scratch.lastCacheHit;
    if (visible <= 0) {
      this.stats.lastSkippedReason = 'no-basins';
      return;
    }

    const starRgb = ring.star?.colorRGB;
    const sunR = Number.isFinite(starRgb?.[0]) ? (starRgb?.[0] ?? 1.0) : 1.0;
    const sunG = Number.isFinite(starRgb?.[1]) ? (starRgb?.[1] ?? 0.94) : 0.94;
    const sunB = Number.isFinite(starRgb?.[2]) ? (starRgb?.[2] ?? 0.84) : 0.84;

    const safeSunX = Number.isFinite(sunX) ? sunX : 0.6;
    const safeSunY = Number.isFinite(sunY) ? sunY : 0.2;
    const safeSunZ = Number.isFinite(sunZ) ? sunZ : 0.77;
    const rawSunLen = Math.hypot(safeSunX, safeSunY, safeSunZ);
    const invSunLen = rawSunLen > 1e-5 ? 1 / rawSunLen : 1;
    const wrappedT = this.#reducedMotion ? SAND_DEVILS_FROZEN_TIME_S : floorMod(safeTimeS, 4096);
    const p = this.#paramsData;
    p[0] = wrappedT === 0 ? 0 : wrappedT;
    p[1] = this.#reducedMotion ? 0 : 1;
    p[2] = daylight;
    p[3] = 0;
    p[4] = rawSunLen > 1e-5 ? safeSunX * invSunLen : 0.6;
    p[5] = rawSunLen > 1e-5 ? safeSunY * invSunLen : 0.2;
    p[6] = rawSunLen > 1e-5 ? safeSunZ * invSunLen : 0.77;
    p[7] = 0;
    p[8] = Math.min(1.2, Math.max(0.4, sunR));
    p[9] = Math.min(1.2, Math.max(0.4, sunG));
    p[10] = Math.min(1.2, Math.max(0.4, sunB));
    p[11] = 0;

    let uploadedBytes = 0;
    let paramsChanged = !this.#hasUploadedParams;
    if (!paramsChanged) {
      for (let i = 0; i < SD_PARAMS_FLOATS; i++) {
        if (this.#paramsWords[i] !== this.#lastUploadedParamsWords[i]) {
          paramsChanged = true;
          break;
        }
      }
    }
    if (paramsChanged) {
      this.#device.queue.writeBuffer(this.#paramsBuffer, 0, p);
      this.#lastUploadedParamsWords.set(this.#paramsWords);
      this.#hasUploadedParams = true;
      uploadedBytes += SD_PARAMS_BYTES;
    }

    const activeWords = visible * SAND_DEVILS_INSTANCE_FLOATS;
    let instancesChanged = this.#lastUploadedInstanceCount !== visible;
    if (!instancesChanged) {
      for (let i = 0; i < activeWords; i++) {
        if (this.#instanceWords[i] !== this.#lastUploadedInstanceWords[i]) {
          instancesChanged = true;
          break;
        }
      }
    }
    if (instancesChanged) {
      this.#device.queue.writeBuffer(
        this.#instanceBuffer,
        0,
        this.#scratch.instances,
        0,
        activeWords,
      );
      for (let i = 0; i < activeWords; i++) {
        this.#lastUploadedInstanceWords[i] = this.#instanceWords[i] ?? 0;
      }
      this.#lastUploadedInstanceCount = visible;
      uploadedBytes += visible * SAND_DEVILS_INSTANCE_BYTES;
    }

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
    this.stats.lastUploadedBytes = uploadedBytes;
    this.stats.usedF16 = this.#usedF16;
  }

  destroy(): void {
    this.#initToken++;
    this.#destroyed = true;
    this.#device = null;
    this.#pipeline = null;
    this.#layout = null;
    this.#bindGroup = null;
    this.#boundFrameUniforms = null;
    this.#usedF16 = false;
    this.#hasUploadedParams = false;
    this.#lastUploadedInstanceCount = -1;
    this.stats.lastUploadedBytes = 0;
    this.stats.usedF16 = false;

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
