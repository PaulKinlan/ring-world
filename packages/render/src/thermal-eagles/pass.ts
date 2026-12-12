// Auto-discovered thermal-circling broad-winged raptors pass
// (`?flags=thermal-eagles`, order 389 = PASS_ORDER.clouds + 79).
// Coalesces directly into depth-attached `ctx.sharedColorPass` with HiFi-TAA-safe
// `applySharedColorViewport`, reversed-Z `depthCompare: 'greater-equal'` (`depthWriteEnabled: false`,
// never sampling writable depth), `shader-f16` + `f32`, strict `0`-draw / `0`-`writeBuffer`
// fast-skips on inactive, night (`sunElevRad < 0.08`), barren-biome (`glacial-icecap-v1`,
// `salt-flats-v1`, or `luminositySun < 0.25`), airless (`<= 0.02`), wrecked, no-thermals,
// or zero-viewport, strict O'Neill Option B glass window-strip exclusion (`±orbitRadiusM`),
// zero per-frame heap allocations, and exact `0`-px `prefers-reduced-motion` freeze.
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
import { createLightSample } from '@arcward/light';
import { applySharedColorViewport, type HifiFrameContext } from '../frame/hifi-hooks.ts';
import { SCENE_COLOR_FORMAT, SCENE_DEPTH_FORMAT } from '../frame/targets.ts';
import { CYLINDER_LIGHT_SOURCES_FLAG } from '../sky/cylinder-sources.ts';
import { frameLightAtInto } from '../sky/light-compat.ts';
import { CYLINDER_MATH_WGSL } from '../wgsl/cylinder.ts';
import { composeWgsl } from '../wgsl/index.ts';
import {
  createThermalEaglesScratch,
  defaultThermalEaglesHeightSampler,
  packThermalEaglesInto,
  THERMAL_EAGLES_CAPS,
  THERMAL_EAGLES_FLAG,
  THERMAL_EAGLES_FROZEN_TIME_S,
  THERMAL_EAGLES_HDR_CAP,
  THERMAL_EAGLES_INSTANCE_BYTES,
  THERMAL_EAGLES_INSTANCE_FLOATS,
  THERMAL_EAGLES_MAX_INSTANCES,
  THERMAL_EAGLES_PASS_ORDER,
  type ThermalEaglesHeightSampler,
  type ThermalEaglesPassStats,
  thermalEaglesStaticSkipReason,
} from './placement.ts';
import thermalEaglesBodyWgsl from './thermal-eagles.wgsl?raw';

/** Feature flag gating thermal-circling broad-winged raptors. */
export const flag = THERMAL_EAGLES_FLAG;

const TE_F32_ALIASES = [
  'alias tef16 = f32;',
  'alias tevec2 = vec2<f32>;',
  'alias tevec3 = vec3<f32>;',
  'alias tevec4 = vec4<f32>;',
].join('\n');

const TE_F16_ALIASES = [
  'enable f16;',
  'alias tef16 = f16;',
  'alias tevec2 = vec2<f16>;',
  'alias tevec3 = vec3<f16>;',
  'alias tevec4 = vec4<f16>;',
].join('\n');

/**
 * Composes WGSL for `ThermalEaglesPass`, enabling `shader-f16` packed varyings when supported
 * by the adapter (`f32` fallback for SwiftShader / non-f16).
 */
export function buildThermalEaglesShaderWgsl(useF16 = false): string {
  return composeWgsl(
    useF16 ? TE_F16_ALIASES : TE_F32_ALIASES,
    FRAME_UNIFORMS_WGSL,
    CYLINDER_MATH_WGSL,
    thermalEaglesBodyWgsl,
  );
}

/** Full composed WGSL shader source (`f32` fallback exported for unit/browser inspection). */
export const THERMAL_EAGLES_SHADER_WGSL = buildThermalEaglesShaderWgsl(false);

/** Prebuilt `shader-f16` WGSL shader source exported for unit/browser inspection. */
export const THERMAL_EAGLES_SHADER_F16_WGSL = buildThermalEaglesShaderWgsl(true);

/** Returns true when `device` advertises `shader-f16` support without throwing on mocks. */
export function deviceHasShaderF16(device: GPUDevice | null | undefined): boolean {
  try {
    return Boolean(device?.features?.has('shader-f16'));
  } catch {
    return false;
  }
}

const TE_PARAMS_FLOATS = 12;
const TE_PARAMS_BYTES = TE_PARAMS_FLOATS * 4;
const TE_TIME_WRAP_S = 8192;
/** Minimum sun visibility / elevation (`0.08 rad`) for sunlit thermal updraft columns. */
export const THERMAL_EAGLES_MIN_SUN_VISIBLE = 0.06;
export const THERMAL_EAGLES_MIN_SUN_ELEV_RAD = 0.08;

// Numeric WebGPU bitflag constants so Node mock-device tests need no WebGPU globals.
const SHADER_STAGE_VERTEX = 0x1;
const SHADER_STAGE_FRAGMENT = 0x2;
const BUFFER_USAGE_COPY_DST = 0x0008;
const BUFFER_USAGE_UNIFORM = 0x0040;
const BUFFER_USAGE_STORAGE = 0x0080;

export interface ThermalEaglesDebugOverride {
  readonly sunVisible?: number;
  readonly sunDirLocal?: readonly [number, number, number];
}

export interface ThermalEaglesPassOptions {
  readonly enabled?: boolean;
  readonly reducedMotion?: boolean;
  readonly heightSampler?: ThermalEaglesHeightSampler | null;
  readonly debugOverride?: ThermalEaglesDebugOverride | null;
}

function clamp01(v: number): number {
  return Math.min(1, Math.max(0, v));
}

function smoothstep(edge0: number, edge1: number, x: number): number {
  const t = clamp01((x - edge0) / (edge1 - edge0));
  return t * t * (3 - 2 * t);
}

export class ThermalEaglesPass implements RenderPass {
  /** `?flags=cylinder-light-sources`: a closed cylinder's light comes from its own sources (`frameLightAtInto`), as the frame light does. */
  #cylinderSources = false;

  /** Called by the Renderer with the page flags each time the pass is mounted, before its first `encode`. */
  setRenderFlags(flags: ReadonlySet<string>): void {
    this.#cylinderSources = flags.has(CYLINDER_LIGHT_SOURCES_FLAG);
  }

  readonly name = 'thermal-eagles';
  readonly order = THERMAL_EAGLES_PASS_ORDER;

  readonly stats: ThermalEaglesPassStats = {
    lastVisibleCount: 0,
    lastDrawCalls: 0,
    lastCoalesced: false,
    lastCacheHit: false,
    lastSkippedReason: 'no-thermals',
    lastBindGroupRebuilds: 0,
    lastUsedF16: false,
    lastUploadedBytes: 0,
  };

  #initToken = 0;
  #destroyed = false;
  #usingF16 = false;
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
  #heightSampler: ThermalEaglesHeightSampler = defaultThermalEaglesHeightSampler;
  #debugOverride: ThermalEaglesDebugOverride | null = null;

  readonly #scratch = createThermalEaglesScratch();
  readonly #paramsData = new Float32Array(TE_PARAMS_FLOATS);
  readonly #uploadedParams = new Float32Array(TE_PARAMS_FLOATS);
  #uploadedParamsValid = false;
  readonly #uploadedInstances = new Float32Array(
    THERMAL_EAGLES_MAX_INSTANCES * THERMAL_EAGLES_INSTANCE_FLOATS,
  );
  #uploadedInstancesCount = -1;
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
    label: 'thermal-eagles-standalone',
    colorAttachments: [this.#colorAttachment],
    depthStencilAttachment: this.#depthAttachment,
  };

  constructor(opts?: ThermalEaglesPassOptions) {
    if (opts?.enabled !== undefined) this.#enabled = Boolean(opts.enabled);
    if (opts?.reducedMotion !== undefined) this.#reducedMotion = Boolean(opts.reducedMotion);
    if (opts?.heightSampler !== undefined) {
      this.#heightSampler = opts.heightSampler ?? defaultThermalEaglesHeightSampler;
    }
    if (opts?.debugOverride !== undefined) {
      this.#debugOverride = opts.debugOverride ?? null;
    }
  }

  setEnabled(enabled: boolean): void {
    this.#enabled = Boolean(enabled);
  }

  setReducedMotion(reduced: boolean): void {
    this.#reducedMotion = Boolean(reduced);
  }

  setHeightSampler(sampler: ThermalEaglesHeightSampler | null): void {
    this.#heightSampler = sampler ?? defaultThermalEaglesHeightSampler;
    this.#scratch.cacheValid = false;
  }

  setDebugOverride(override: ThermalEaglesDebugOverride | null): void {
    this.#debugOverride = override;
  }

  async init(device: GPUDevice, ring: RingSpec): Promise<void> {
    this.destroy();
    this.#destroyed = false;
    const token = ++this.#initToken;
    this.#device = device;
    this.#ring = ring;
    this.#scratch.cacheValid = false;
    this.#uploadedParamsValid = false;
    this.#uploadedInstancesCount = -1;

    const layout = device.createBindGroupLayout({
      label: 'thermal-eagles-bgl',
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
      label: 'thermal-eagles-pl',
      bindGroupLayouts: [layout],
    });

    const buildPipeline = async (useF16: boolean): Promise<GPURenderPipeline> => {
      const module = device.createShaderModule({
        label: useF16 ? 'thermal-eagles-wgsl-f16' : 'thermal-eagles-wgsl',
        code: useF16 ? THERMAL_EAGLES_SHADER_F16_WGSL : THERMAL_EAGLES_SHADER_WGSL,
      });
      const desc: GPURenderPipelineDescriptor = {
        label: 'thermal-eagles-pipeline',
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
      };
      if (typeof device.createRenderPipelineAsync === 'function') {
        return device.createRenderPipelineAsync(desc).catch((err) => {
          if (typeof device.createRenderPipeline === 'function') {
            return device.createRenderPipeline(desc);
          }
          throw err;
        });
      }
      return device.createRenderPipeline(desc);
    };

    let usingF16 = deviceHasShaderF16(device);
    let pipeline: GPURenderPipeline;
    if (usingF16) {
      try {
        pipeline = await buildPipeline(true);
      } catch {
        usingF16 = false;
        pipeline = await buildPipeline(false);
      }
    } else {
      pipeline = await buildPipeline(false);
    }

    if (this.#destroyed || token !== this.#initToken) {
      return;
    }

    const instanceBuffer = device.createBuffer({
      label: 'thermal-eagles-instances',
      size: THERMAL_EAGLES_MAX_INSTANCES * THERMAL_EAGLES_INSTANCE_BYTES,
      usage: BUFFER_USAGE_STORAGE | BUFFER_USAGE_COPY_DST,
    });
    const paramsBuffer = device.createBuffer({
      label: 'thermal-eagles-params',
      size: TE_PARAMS_BYTES,
      usage: BUFFER_USAGE_UNIFORM | BUFFER_USAGE_COPY_DST,
    });

    if (this.#destroyed || token !== this.#initToken) {
      try {
        instanceBuffer.destroy();
      } catch {
        // ignore mock teardown errors
      }
      try {
        paramsBuffer.destroy();
      } catch {
        // ignore mock teardown errors
      }
      return;
    }

    this.#layout = layout;
    this.#pipeline = pipeline;
    this.#instanceBuffer = instanceBuffer;
    this.#paramsBuffer = paramsBuffer;
    this.#bindGroup = null;
    this.#boundFrameUniforms = null;
    this.#usingF16 = usingF16;
    this.stats.lastUsedF16 = usingF16;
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
    this.stats.lastUploadedBytes = 0;
    this.stats.lastUsedF16 = this.#usingF16;

    const hifiCtx = ctx as HifiFrameContext | undefined;
    const shared = hifiCtx?.sharedColorPass;
    const canCoalesce = Boolean(shared?.encoder && (shared.hasDepth || shared.hasReadOnlyDepth));
    if (
      this.#destroyed ||
      !this.#device ||
      !this.#pipeline ||
      !this.#layout ||
      !this.#instanceBuffer ||
      !this.#paramsBuffer ||
      !ctx?.view ||
      !ctx.frameUniforms ||
      (!canCoalesce &&
        (!ctx.colorView ||
          !ctx.depthView ||
          !ctx.encoder ||
          typeof ctx.encoder.beginRenderPass !== 'function'))
    ) {
      this.stats.lastSkippedReason = 'inactive';
      return;
    }

    if (ctx.width <= 0 || ctx.height <= 0) {
      this.stats.lastSkippedReason = 'zero-viewport';
      return;
    }

    const ring = this.#ring ?? ctx.ring;
    if (!ring) {
      this.stats.lastSkippedReason = 'inactive';
      return;
    }
    const staticSkip = thermalEaglesStaticSkipReason(ring, this.#enabled);
    if (staticSkip !== 'none') {
      this.stats.lastSkippedReason = staticSkip;
      return;
    }

    const camAbsS = absS(ctx.view);
    const camU = ctx.view.u;
    const safeTimeS = Number.isFinite(ctx.timeS) ? ctx.timeS : 0;
    const lightTimeS = this.#reducedMotion ? THERMAL_EAGLES_FROZEN_TIME_S : safeTimeS;

    // Resolve sunlit thermal updraft gating before terrain probes so night frames skip with 0 work.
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
      frameLightAtInto(ring, camAbsS, camU, lightTimeS, this.#lightSample, this.#cylinderSources);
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
      sunVisible <= THERMAL_EAGLES_MIN_SUN_VISIBLE ||
      sunElevRad < THERMAL_EAGLES_MIN_SUN_ELEV_RAD
    ) {
      this.stats.lastSkippedReason = 'night';
      return;
    }

    const quality: 'low' | 'high' = ctx.quality === 'low' ? 'low' : 'high';
    const packed = packThermalEaglesInto(
      ring,
      camAbsS,
      camU,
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

    const simTimeS = this.#reducedMotion
      ? THERMAL_EAGLES_FROZEN_TIME_S
      : floorMod(safeTimeS, TE_TIME_WRAP_S);
    const daylight = smoothstep(0.08, 0.32, sunElevRad) * smoothstep(0.06, 0.28, sunVisible);
    const goldenFactor =
      (1 - smoothstep(0.1, 0.4, sunElevRad)) * smoothstep(0.08, 0.16, sunElevRad);

    const starRgb = ring.star?.colorRGB;
    const sr = Number.isFinite(starRgb?.[0]) ? Math.max(0, Math.min(64, starRgb?.[0] ?? 1.0)) : 1.0;
    const sg = Number.isFinite(starRgb?.[1])
      ? Math.max(0, Math.min(64, starRgb?.[1] ?? 0.96))
      : 0.96;
    const sb = Number.isFinite(starRgb?.[2]) ? Math.max(0, Math.min(64, starRgb?.[2] ?? 0.9)) : 0.9;

    const p = this.#paramsData;
    p[0] = simTimeS;
    p[1] = sunVisible;
    p[2] = THERMAL_EAGLES_HDR_CAP;
    p[3] = daylight;
    p[4] = sunDx;
    p[5] = sunDy;
    p[6] = sunDz;
    p[7] = goldenFactor;
    p[8] = sr;
    p[9] = sg;
    p[10] = sb;
    p[11] = 0;

    let uploadedBytes = 0;

    let paramsDirty = !this.#uploadedParamsValid;
    if (!paramsDirty) {
      for (let i = 0; i < TE_PARAMS_FLOATS; i++) {
        if (this.#uploadedParams[i] !== p[i]) {
          paramsDirty = true;
          break;
        }
      }
    }
    if (paramsDirty) {
      this.#device.queue.writeBuffer(
        this.#paramsBuffer,
        0,
        p.buffer,
        p.byteOffset,
        TE_PARAMS_BYTES,
      );
      this.#uploadedParams.set(p);
      this.#uploadedParamsValid = true;
      uploadedBytes += TE_PARAMS_BYTES;
    }

    const floatCount = packed.visibleCount * THERMAL_EAGLES_INSTANCE_FLOATS;
    let instancesDirty = this.#uploadedInstancesCount !== packed.visibleCount;
    if (!instancesDirty) {
      const src = this.#scratch.packed;
      const dst = this.#uploadedInstances;
      for (let i = 0; i < floatCount; i++) {
        if (dst[i] !== src[i]) {
          instancesDirty = true;
          break;
        }
      }
    }
    if (instancesDirty) {
      const uploadBytes = packed.visibleCount * THERMAL_EAGLES_INSTANCE_BYTES;
      this.#device.queue.writeBuffer(
        this.#instanceBuffer,
        0,
        this.#scratch.packed.buffer,
        this.#scratch.packed.byteOffset,
        uploadBytes,
      );
      this.#uploadedInstances.set(this.#scratch.packed.subarray(0, floatCount), 0);
      this.#uploadedInstancesCount = packed.visibleCount;
      uploadedBytes += uploadBytes;
    }
    this.stats.lastUploadedBytes = uploadedBytes;

    if (!this.#bindGroup || this.#boundFrameUniforms !== ctx.frameUniforms) {
      this.#bindGroup = this.#device.createBindGroup({
        label: 'thermal-eagles-bg',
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

    if (canCoalesce && shared?.encoder) {
      applySharedColorViewport(
        shared.encoder,
        hifiCtx?.targets?.internalWidth,
        hifiCtx?.targets?.internalHeight,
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
          hifiCtx?.targets?.internalWidth,
          hifiCtx?.targets?.internalHeight,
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
    try {
      this.#instanceBuffer?.destroy();
    } catch {
      // ignore teardown errors on mock devices
    }
    try {
      this.#paramsBuffer?.destroy();
    } catch {
      // ignore teardown errors on mock devices
    }
    this.#instanceBuffer = null;
    this.#paramsBuffer = null;
    this.#bindGroup = null;
    this.#boundFrameUniforms = null;
    this.#pipeline = null;
    this.#layout = null;
    this.#device = null;
    this.#ring = null;
    this.#usingF16 = false;
    this.#uploadedParamsValid = false;
    this.#uploadedInstancesCount = -1;
    this.#scratch.cacheValid = false;
    this.stats.lastUsedF16 = false;
    this.stats.lastUploadedBytes = 0;
  }
}

export const createThermalEaglesPass: RenderPassFactory = (opts?: ThermalEaglesPassOptions) =>
  new ThermalEaglesPass(opts);

export default createThermalEaglesPass;
export { THERMAL_EAGLES_CAPS, THERMAL_EAGLES_HDR_CAP, THERMAL_EAGLES_PASS_ORDER, TILE_BASE_M };
