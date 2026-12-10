// Auto-discovered daytime lowland meadow & cloud-forest fluttering butterfly swarms pass
// (`?flags=meadow-butterflies`, order 383 = PASS_ORDER.clouds + 73).
// Coalesces directly into depth-attached `ctx.sharedColorPass` with HiFi-TAA-safe
// `applySharedColorViewport`, reversed-Z `depthCompare: 'greater-equal'` (`depthWriteEnabled: false`,
// never sampling writable depth), `shader-f16` + `f32`, strict `0`-draw / `0`-`writeBuffer`
// fast-skips on inactive, night (`sunElevRad < 0.08`), barren-biome (`glacial-icecap-v1`,
// `desert-dunes-v1`, `salt-flats-v1`, `mesa-buttes-v1`, `volcanic-caldera-v1`, or
// `luminositySun < 0.25`), airless (`<= 0.02`), wrecked, high-altitude (`AGL > 45 m`),
// no-meadow, or zero-viewport, strict O'Neill Option B glass window-strip exclusion,
// zero per-frame heap allocations, and exact `0`-px `prefers-reduced-motion` freeze.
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
import meadowButterfliesBodyWgsl from './meadow-butterflies.wgsl?raw';
import {
  createMeadowButterfliesScratch,
  defaultMeadowButterfliesHeightSampler,
  MEADOW_BUTTERFLIES_CAPS,
  MEADOW_BUTTERFLIES_FLAG,
  MEADOW_BUTTERFLIES_FROZEN_TIME_S,
  MEADOW_BUTTERFLIES_INSTANCE_BYTES,
  MEADOW_BUTTERFLIES_MAX_INSTANCES,
  MEADOW_BUTTERFLIES_PASS_ORDER,
  type MeadowButterfliesHeightSampler,
  type MeadowButterfliesPassStats,
  meadowButterfliesStaticSkipReason,
  packMeadowButterfliesInto,
} from './placement.ts';

/** Feature flag gating daytime lowland meadow & cloud-forest fluttering butterfly swarms. */
export const flag = MEADOW_BUTTERFLIES_FLAG;

const MB_F32_ALIASES = [
  'alias mbf16 = f32;',
  'alias mbvec2 = vec2<f32>;',
  'alias mbvec3 = vec3<f32>;',
  'alias mbvec4 = vec4<f32>;',
].join('\n');

const MB_F16_ALIASES = [
  'enable f16;',
  'alias mbf16 = f16;',
  'alias mbvec2 = vec2<f16>;',
  'alias mbvec3 = vec3<f16>;',
  'alias mbvec4 = vec4<f16>;',
].join('\n');

/**
 * Composes WGSL for `MeadowButterfliesPass`, enabling `shader-f16` packed varyings when supported
 * by the adapter (`f32` fallback for SwiftShader / non-f16).
 */
export function buildMeadowButterfliesShaderWgsl(useF16 = false): string {
  return composeWgsl(
    useF16 ? MB_F16_ALIASES : MB_F32_ALIASES,
    FRAME_UNIFORMS_WGSL,
    CYLINDER_MATH_WGSL,
    meadowButterfliesBodyWgsl,
  );
}

/** Full composed WGSL shader source (`f32` fallback exported for unit/browser inspection). */
export const MEADOW_BUTTERFLIES_SHADER_WGSL = buildMeadowButterfliesShaderWgsl(false);

const MB_PARAMS_FLOATS = 12;
const MB_PARAMS_BYTES = MB_PARAMS_FLOATS * 4;
/** WCAG-calm HDR per-channel ceiling (`<= 0.55`). */
export const MEADOW_BUTTERFLIES_HDR_CAP = 0.55;
/** Minimum sun visibility / elevation (`sin(0.08 rad) ~= 0.0799`) for daytime butterflies. */
export const MEADOW_BUTTERFLIES_MIN_SUN_VISIBLE = 0.06;
export const MEADOW_BUTTERFLIES_MIN_SUN_ELEV_RAD = 0.08;

// Numeric WebGPU bitflag constants so Node mock-device tests need no WebGPU globals.
const SHADER_STAGE_VERTEX = 0x1;
const SHADER_STAGE_FRAGMENT = 0x2;
const BUFFER_USAGE_COPY_DST = 0x0008;
const BUFFER_USAGE_UNIFORM = 0x0040;
const BUFFER_USAGE_STORAGE = 0x0080;

export interface MeadowButterfliesDebugOverride {
  readonly sunVisible?: number;
  readonly sunDirLocal?: readonly [number, number, number];
}

function clamp01(v: number): number {
  return Math.min(1, Math.max(0, v));
}

function smoothstep(edge0: number, edge1: number, x: number): number {
  const t = clamp01((x - edge0) / (edge1 - edge0));
  return t * t * (3 - 2 * t);
}

export class MeadowButterfliesPass implements RenderPass {
  readonly name = 'meadow-butterflies';
  readonly order = MEADOW_BUTTERFLIES_PASS_ORDER;

  readonly stats: MeadowButterfliesPassStats = {
    lastVisibleCount: 0,
    lastDrawCalls: 0,
    lastCoalesced: false,
    lastCacheHit: false,
    lastSkippedReason: 'no-meadow',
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
  #heightSampler: MeadowButterfliesHeightSampler = defaultMeadowButterfliesHeightSampler;

  readonly #colorAttachment: GPURenderPassColorAttachment = {
    view: undefined as unknown as GPUTextureView,
    loadOp: 'load',
    storeOp: 'store',
  };

  readonly #depthAttachment: GPURenderPassDepthStencilAttachment = {
    view: undefined as unknown as GPUTextureView,
    depthReadOnly: true,
  };

  readonly #passDesc: GPURenderPassDescriptor = {
    label: 'meadow-butterflies-standalone',
    colorAttachments: [this.#colorAttachment],
    depthStencilAttachment: this.#depthAttachment,
  };
  #debugOverride: MeadowButterfliesDebugOverride | null = null;

  readonly #scratch = createMeadowButterfliesScratch();
  readonly #paramsData = new Float32Array(MB_PARAMS_FLOATS);
  readonly #lightSample = createLightSample();

  setEnabled(enabled: boolean): void {
    this.#enabled = Boolean(enabled);
  }

  setReducedMotion(reduced: boolean): void {
    this.#reducedMotion = Boolean(reduced);
  }

  setHeightSampler(sampler: MeadowButterfliesHeightSampler | null): void {
    this.#heightSampler = sampler ?? defaultMeadowButterfliesHeightSampler;
    this.#scratch.cacheValid = false;
    this.#scratch.cacheCamGroundValid = false;
  }

  setDebugOverride(override: MeadowButterfliesDebugOverride | null): void {
    this.#debugOverride = override;
  }

  async init(device: GPUDevice, ring: RingSpec): Promise<void> {
    this.#destroyed = false;
    const token = ++this.#initToken;
    this.#device = device;
    this.#ring = ring;
    this.#scratch.cacheValid = false;
    this.#scratch.cacheCamGroundValid = false;

    const useF16 = device.features?.has('shader-f16') ?? false;
    const module = device.createShaderModule({
      label: 'meadow-butterflies-wgsl',
      code: buildMeadowButterfliesShaderWgsl(useF16),
    });

    const layout = device.createBindGroupLayout({
      label: 'meadow-butterflies-bgl',
      entries: [
        {
          binding: 0,
          visibility: SHADER_STAGE_VERTEX | SHADER_STAGE_FRAGMENT,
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
      label: 'meadow-butterflies-pl',
      bindGroupLayouts: [layout],
    });

    const pipeline = await device.createRenderPipelineAsync({
      label: 'meadow-butterflies-pipeline',
      layout: pipelineLayout,
      vertex: {
        module,
        entryPoint: 'vsMain',
      },
      fragment: {
        module,
        entryPoint: 'fsMain',
        targets: [
          {
            format: SCENE_COLOR_FORMAT,
            blend: {
              // Premultiplied alpha composite onto scene color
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
      primitive: {
        topology: 'triangle-list',
        cullMode: 'none',
      },
      depthStencil: {
        format: SCENE_DEPTH_FORMAT,
        depthWriteEnabled: false,
        depthCompare: 'greater-equal',
      },
    });

    if (this.#destroyed || token !== this.#initToken) {
      return;
    }

    const instanceBuffer = device.createBuffer({
      label: 'meadow-butterflies-instances',
      size: MEADOW_BUTTERFLIES_MAX_INSTANCES * MEADOW_BUTTERFLIES_INSTANCE_BYTES,
      usage: BUFFER_USAGE_STORAGE | BUFFER_USAGE_COPY_DST,
    });
    const paramsBuffer = device.createBuffer({
      label: 'meadow-butterflies-params',
      size: MB_PARAMS_BYTES,
      usage: BUFFER_USAGE_UNIFORM | BUFFER_USAGE_COPY_DST,
    });

    this.#instanceBuffer?.destroy();
    this.#paramsBuffer?.destroy();
    this.#layout = layout;
    this.#pipeline = pipeline;
    this.#instanceBuffer = instanceBuffer;
    this.#paramsBuffer = paramsBuffer;
    this.#bindGroup = null;
    this.#boundFrameUniforms = null;
  }

  setRing(ring: RingSpec): void {
    this.#ring = ring;
    this.#scratch.cacheValid = false;
    this.#scratch.cacheCamGroundValid = false;
  }

  encode(ctx: FrameContext): void {
    this.stats.lastVisibleCount = 0;
    this.stats.lastDrawCalls = 0;
    this.stats.lastCoalesced = false;
    this.stats.lastCacheHit = false;

    if (
      this.#destroyed ||
      !this.#device ||
      !this.#pipeline ||
      !this.#layout ||
      !this.#instanceBuffer ||
      !this.#paramsBuffer
    ) {
      this.stats.lastSkippedReason = 'inactive';
      return;
    }

    if (ctx.width <= 0 || ctx.height <= 0) {
      this.stats.lastSkippedReason = 'zero-viewport';
      return;
    }

    const ring = this.#ring ?? ctx.ring;
    const staticSkip = meadowButterfliesStaticSkipReason(ring, this.#enabled);
    if (staticSkip !== 'none') {
      this.stats.lastSkippedReason = staticSkip;
      return;
    }

    const camAbsS = absS(ctx.view);
    const camU = ctx.view.u;
    const camH = ctx.view.h;
    const safeTimeS = Number.isFinite(ctx.timeS) ? ctx.timeS : 0;

    // Resolve local sunlight before terrain probes so night / pre-dawn frames skip with 0 probes/draws.
    let sunVisible = 1;
    let sunDx = 0.34;
    let sunDy = 0.22;
    let sunDz = 0.91;
    if (this.#debugOverride) {
      if (this.#debugOverride.sunVisible !== undefined) {
        sunVisible = clamp01(this.#debugOverride.sunVisible);
      }
      if (this.#debugOverride.sunDirLocal) {
        [sunDx, sunDy, sunDz] = this.#debugOverride.sunDirLocal;
      }
    } else {
      lightAtInto(ring, camAbsS, camU, safeTimeS, this.#lightSample);
      sunVisible = clamp01(this.#lightSample.sunVisible);
      sunDx = this.#lightSample.sunDirLocal[0];
      sunDy = this.#lightSample.sunDirLocal[1];
      sunDz = this.#lightSample.sunDirLocal[2];
    }

    const sLen = Math.hypot(sunDx, sunDy, sunDz);
    if (sLen > 1e-5) {
      sunDx /= sLen;
      sunDy /= sLen;
      sunDz /= sLen;
    }

    const sunElevRad = Math.asin(Math.max(-1, Math.min(1, sunDz)));
    if (
      sunVisible <= MEADOW_BUTTERFLIES_MIN_SUN_VISIBLE ||
      sunElevRad < MEADOW_BUTTERFLIES_MIN_SUN_ELEV_RAD
    ) {
      this.stats.lastSkippedReason = 'night';
      return;
    }

    const quality: 'low' | 'high' = ctx.quality === 'low' ? 'low' : 'high';
    const packed = packMeadowButterfliesInto(
      ring,
      camAbsS,
      camU,
      camH,
      quality,
      this.#enabled,
      this.#scratch,
      this.#heightSampler,
    );
    this.stats.lastCacheHit = packed.cacheHit;

    if (packed.visibleCount <= 0) {
      this.stats.lastSkippedReason = packed.skipReason;
      return;
    }

    const simTimeS = this.#reducedMotion ? MEADOW_BUTTERFLIES_FROZEN_TIME_S : safeTimeS;
    const daylight = smoothstep(0.08, 0.32, sunElevRad) * smoothstep(0.06, 0.28, sunVisible);
    const goldenFactor =
      (1 - smoothstep(0.1, 0.4, sunElevRad)) * smoothstep(0.08, 0.16, sunElevRad);

    const starRgb = ring.star?.colorRGB;
    const sr = Number.isFinite(starRgb?.[0]) ? (starRgb?.[0] ?? 1.0) : 1.0;
    const sg = Number.isFinite(starRgb?.[1]) ? (starRgb?.[1] ?? 0.96) : 0.96;
    const sb = Number.isFinite(starRgb?.[2]) ? (starRgb?.[2] ?? 0.9) : 0.9;

    const p = this.#paramsData;
    p[0] = simTimeS;
    p[1] = sunVisible;
    p[2] = MEADOW_BUTTERFLIES_HDR_CAP;
    p[3] = daylight;
    p[4] = sunDx;
    p[5] = sunDy;
    p[6] = sunDz;
    p[7] = goldenFactor;
    p[8] = sr;
    p[9] = sg;
    p[10] = sb;
    p[11] = 0;

    // Upload only packed visible instances + 48 B params uniform.
    this.#device.queue.writeBuffer(this.#paramsBuffer, 0, p.buffer, p.byteOffset, MB_PARAMS_BYTES);
    const uploadBytes = packed.visibleCount * MEADOW_BUTTERFLIES_INSTANCE_BYTES;
    this.#device.queue.writeBuffer(
      this.#instanceBuffer,
      0,
      this.#scratch.packed.buffer,
      this.#scratch.packed.byteOffset,
      uploadBytes,
    );

    if (!this.#bindGroup || this.#boundFrameUniforms !== ctx.frameUniforms) {
      this.#bindGroup = this.#device.createBindGroup({
        label: 'meadow-butterflies-bg',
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

    if (shared?.hasDepth) {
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
    } else {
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
    }

    this.stats.lastVisibleCount = packed.visibleCount;
    this.stats.lastDrawCalls = 1;
    this.stats.lastSkippedReason = 'none';
  }

  destroy(): void {
    this.#destroyed = true;
    this.#initToken++;
    this.#colorAttachment.view = undefined as unknown as GPUTextureView;
    this.#depthAttachment.view = undefined as unknown as GPUTextureView;
    this.#instanceBuffer?.destroy();
    this.#paramsBuffer?.destroy();
    this.#instanceBuffer = null;
    this.#paramsBuffer = null;
    this.#bindGroup = null;
    this.#boundFrameUniforms = null;
    this.#pipeline = null;
    this.#layout = null;
    this.#device = null;
  }
}

const createMeadowButterfliesPass: RenderPassFactory = () => new MeadowButterfliesPass();

export default createMeadowButterfliesPass;
export { MEADOW_BUTTERFLIES_CAPS, TILE_BASE_M };
