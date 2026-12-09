// Auto-discovered dynamic-soaring pelagic albatross pass
// (`?flags=ocean-albatross`, order 393 = PASS_ORDER.clouds + 83).
// Coalesces directly into depth-attached `ctx.sharedColorPass` with HiFi-TAA-safe
// `applySharedColorViewport`, reversed-Z `depthCompare: 'greater-equal'` (`depthWriteEnabled: false`,
// never sampling writable depth), `shader-f16` + `f32`, strict `0`-draw / `0`-`writeBuffer`
// fast-skips on inactive, night (`sunElevRad < 0.08`), arid-biome (`desert-dunes-v1`,
// `salt-flats-v1`, `mesa-buttes-v1`, `volcanic-caldera-v1`, or `luminositySun < 0.25`),
// airless (`<= 0.02`), wrecked, high-altitude (`AGL > 320 m`), no-ocean, or zero-viewport,
// strict O'Neill Option B glass window-strip exclusion (`±glideSpanM`), zero per-frame heap
// allocations, and exact `0`-px `prefers-reduced-motion` freeze.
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
import oceanAlbatrossBodyWgsl from './ocean-albatross.wgsl?raw';
import {
  createOceanAlbatrossScratch,
  defaultOceanAlbatrossHeightSampler,
  OCEAN_ALBATROSS_CAPS,
  OCEAN_ALBATROSS_FLAG,
  OCEAN_ALBATROSS_FROZEN_TIME_S,
  OCEAN_ALBATROSS_INSTANCE_BYTES,
  OCEAN_ALBATROSS_MAX_INSTANCES,
  OCEAN_ALBATROSS_PASS_ORDER,
  type OceanAlbatrossHeightSampler,
  type OceanAlbatrossPassStats,
  oceanAlbatrossStaticSkipReason,
  packOceanAlbatrossInto,
} from './placement.ts';

/** Feature flag gating dynamic-soaring pelagic albatross. */
export const flag = OCEAN_ALBATROSS_FLAG;

const OA_F32_ALIASES = [
  'alias oaf16 = f32;',
  'alias oavec2 = vec2<f32>;',
  'alias oavec3 = vec3<f32>;',
  'alias oavec4 = vec4<f32>;',
].join('\n');

const OA_F16_ALIASES = [
  'enable f16;',
  'alias oaf16 = f16;',
  'alias oavec2 = vec2<f16>;',
  'alias oavec3 = vec3<f16>;',
  'alias oavec4 = vec4<f16>;',
].join('\n');

/**
 * Composes WGSL for `OceanAlbatrossPass`, enabling `shader-f16` packed varyings when supported
 * by the adapter (`f32` fallback for SwiftShader / non-f16).
 */
export function buildOceanAlbatrossShaderWgsl(useF16 = false): string {
  return composeWgsl(
    useF16 ? OA_F16_ALIASES : OA_F32_ALIASES,
    FRAME_UNIFORMS_WGSL,
    CYLINDER_MATH_WGSL,
    oceanAlbatrossBodyWgsl,
  );
}

/** Full composed WGSL shader source (`f32` fallback exported for unit/browser inspection). */
export const OCEAN_ALBATROSS_SHADER_WGSL = buildOceanAlbatrossShaderWgsl(false);

const OA_PARAMS_FLOATS = 12;
const OA_PARAMS_BYTES = OA_PARAMS_FLOATS * 4;
/** WCAG-calm HDR per-channel ceiling (`<= 0.48`). */
export const OCEAN_ALBATROSS_HDR_CAP = 0.48;
/** Minimum sun visibility / elevation (`0.08 rad`) for daytime pelagic dynamic-soaring. */
export const OCEAN_ALBATROSS_MIN_SUN_VISIBLE = 0.06;
export const OCEAN_ALBATROSS_MIN_SUN_ELEV_RAD = 0.08;

// Numeric WebGPU bitflag constants so Node mock-device tests need no WebGPU globals.
const SHADER_STAGE_VERTEX = 0x1;
const SHADER_STAGE_FRAGMENT = 0x2;
const BUFFER_USAGE_COPY_DST = 0x0008;
const BUFFER_USAGE_UNIFORM = 0x0040;
const BUFFER_USAGE_STORAGE = 0x0080;

export interface OceanAlbatrossDebugOverride {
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

export class OceanAlbatrossPass implements RenderPass {
  readonly name = 'ocean-albatross';
  readonly order = OCEAN_ALBATROSS_PASS_ORDER;

  readonly stats: OceanAlbatrossPassStats = {
    lastVisibleCount: 0,
    lastDrawCalls: 0,
    lastCoalesced: false,
    lastCacheHit: false,
    lastSkippedReason: 'no-ocean',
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
  #heightSampler: OceanAlbatrossHeightSampler = defaultOceanAlbatrossHeightSampler;
  #debugOverride: OceanAlbatrossDebugOverride | null = null;

  readonly #scratch = createOceanAlbatrossScratch();
  readonly #paramsData = new Float32Array(OA_PARAMS_FLOATS);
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
  readonly #passDesc: GPURenderPassDescriptor = {
    label: 'ocean-albatross-standalone',
    colorAttachments: [this.#colorAttachment],
    depthStencilAttachment: this.#depthAttachment,
  };

  setEnabled(enabled: boolean): void {
    this.#enabled = Boolean(enabled);
  }

  setReducedMotion(reduced: boolean): void {
    this.#reducedMotion = Boolean(reduced);
  }

  setHeightSampler(sampler: OceanAlbatrossHeightSampler | null): void {
    this.#heightSampler = sampler ?? defaultOceanAlbatrossHeightSampler;
    this.#scratch.cacheValid = false;
    this.#scratch.cacheCamGroundValid = false;
  }

  setDebugOverride(override: OceanAlbatrossDebugOverride | null): void {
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
      label: 'ocean-albatross-wgsl',
      code: buildOceanAlbatrossShaderWgsl(useF16),
    });

    const layout = device.createBindGroupLayout({
      label: 'ocean-albatross-bgl',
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
      label: 'ocean-albatross-pl',
      bindGroupLayouts: [layout],
    });

    const pipeline = await device.createRenderPipelineAsync({
      label: 'ocean-albatross-pipeline',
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
      label: 'ocean-albatross-instances',
      size: OCEAN_ALBATROSS_MAX_INSTANCES * OCEAN_ALBATROSS_INSTANCE_BYTES,
      usage: BUFFER_USAGE_STORAGE | BUFFER_USAGE_COPY_DST,
    });
    const paramsBuffer = device.createBuffer({
      label: 'ocean-albatross-params',
      size: OA_PARAMS_BYTES,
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
      !this.#paramsBuffer ||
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
      this.stats.lastSkippedReason = 'zero-viewport';
      return;
    }

    const ring = this.#ring ?? ctx.ring;
    const staticSkip = oceanAlbatrossStaticSkipReason(ring, this.#enabled);
    if (staticSkip !== 'none') {
      this.stats.lastSkippedReason = staticSkip;
      return;
    }

    const camAbsS = absS(ctx.view);
    const camU = ctx.view.u;
    const camH = ctx.view.h;
    const safeTimeS = Number.isFinite(ctx.timeS) ? ctx.timeS : 0;

    // Resolve local sunlight before ocean probes so night frames skip with 0 probes/draws.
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
      sunVisible <= OCEAN_ALBATROSS_MIN_SUN_VISIBLE ||
      sunElevRad < OCEAN_ALBATROSS_MIN_SUN_ELEV_RAD
    ) {
      this.stats.lastSkippedReason = 'night';
      return;
    }

    const quality: 'low' | 'high' = ctx.quality === 'low' ? 'low' : 'high';
    const packed = packOceanAlbatrossInto(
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

    const simTimeS = this.#reducedMotion ? OCEAN_ALBATROSS_FROZEN_TIME_S : safeTimeS;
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
    p[2] = OCEAN_ALBATROSS_HDR_CAP;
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
    this.#device.queue.writeBuffer(this.#paramsBuffer, 0, p.buffer, p.byteOffset, OA_PARAMS_BYTES);
    const uploadBytes = packed.visibleCount * OCEAN_ALBATROSS_INSTANCE_BYTES;
    this.#device.queue.writeBuffer(
      this.#instanceBuffer,
      0,
      this.#scratch.packed.buffer,
      this.#scratch.packed.byteOffset,
      uploadBytes,
    );

    if (!this.#bindGroup || this.#boundFrameUniforms !== ctx.frameUniforms) {
      this.#bindGroup = this.#device.createBindGroup({
        label: 'ocean-albatross-bg',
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

    if (shared?.encoder && shared.hasDepth) {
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
    this.#instanceBuffer?.destroy();
    this.#paramsBuffer?.destroy();
    this.#instanceBuffer = null;
    this.#paramsBuffer = null;
    this.#bindGroup = null;
    this.#boundFrameUniforms = null;
    this.#colorAttachment.view = undefined as unknown as GPUTextureView;
    this.#depthAttachment.view = undefined as unknown as GPUTextureView;
    this.#pipeline = null;
    this.#layout = null;
    this.#ring = null;
    this.#device = null;
  }
}

const createOceanAlbatrossPass: RenderPassFactory = () => new OceanAlbatrossPass();

export default createOceanAlbatrossPass;
export { OCEAN_ALBATROSS_CAPS, TILE_BASE_M };
