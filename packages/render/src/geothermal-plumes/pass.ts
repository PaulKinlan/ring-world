// Auto-discovered volcanic fumarole steam plumes & geothermal hot-spring vents pass
// (`?flags=geothermal-plumes`, order 304). Coalesces directly into `ctx.sharedColorPass` with
// soft alpha blending and reversed-Z `depthCompare: 'greater-equal'` (`depthWriteEnabled: false`,
// compatible with both writable and read-only depth attachments), fast-skips with 0 draws on
// airless or wrecked worlds, runs in 1 single instanced draw call (`shader-f16` + `f32`), and
// allocates zero heap objects per frame in `encode()`.
import {
  FRAME_UNIFORMS_WGSL,
  type FrameContext,
  type RenderPass,
  type RenderPassFactory,
  type RingPos,
  type RingSpec,
} from '@arcward/core';
import { applySharedColorViewport, type HifiFrameContext } from '../frame/hifi-hooks.ts';
import { SCENE_COLOR_FORMAT, SCENE_DEPTH_FORMAT } from '../frame/targets.ts';
import { syntheticHeightAt } from '../terrain/synthetic.ts';
import { CYLINDER_MATH_WGSL, composeWgsl } from '../wgsl/index.ts';
import geothermalBodyWgsl from './geothermal-plumes.wgsl?raw';
import {
  createGeothermalPackScratch,
  GEOTHERMAL_DEFAULT_DRAW_DIST_M,
  GEOTHERMAL_MAX_PUFFS,
  GEOTHERMAL_PLUMES_FLAG,
  GEOTHERMAL_PLUMES_HDR_CAP,
  GEOTHERMAL_PLUMES_PASS_ORDER,
  GEOTHERMAL_PUFF_BYTES,
  GEOTHERMAL_PUFF_FLOATS,
  type GeothermalGroundSampler,
  type GeothermalPlumesPassStats,
  geothermalPlumesSkipReason,
  packGeothermalPlumesInto,
} from './placement.ts';

/** Feature flag gating volcanic fumarole & geothermal steam plumes (`?flags=geothermal-plumes`). */
export const flag = GEOTHERMAL_PLUMES_FLAG;
export { GEOTHERMAL_PLUMES_HDR_CAP, GEOTHERMAL_PLUMES_PASS_ORDER };

export function deviceHasShaderF16(device: GPUDevice | null | undefined): boolean {
  const features = device?.features;
  return Boolean(features && typeof features.has === 'function' && features.has('shader-f16'));
}

const GP_F32_ALIASES = [
  'alias gpf16 = f32;',
  'alias gpvec2 = vec2<f32>;',
  'alias gpvec3 = vec3<f32>;',
  'alias gpvec4 = vec4<f32>;',
].join('\n');

const GP_F16_ALIASES = [
  'enable f16;',
  'alias gpf16 = f16;',
  'alias gpvec2 = vec2<f16>;',
  'alias gpvec3 = vec3<f16>;',
  'alias gpvec4 = vec4<f16>;',
].join('\n');

/**
 * Composes WGSL for `GeothermalPlumesPass`, enabling `shader-f16` packed varyings when
 * supported by the adapter (`f32` fallback for SwiftShader / non-f16).
 */
export function buildGeothermalPlumesShaderWgsl(useF16 = false): string {
  return composeWgsl(
    useF16 ? GP_F16_ALIASES : GP_F32_ALIASES,
    FRAME_UNIFORMS_WGSL,
    CYLINDER_MATH_WGSL,
    geothermalBodyWgsl,
  );
}

/** Full composed WGSL shader sources (`f32` fallback and `shader-f16` variant exported for unit/browser inspection). */
export const GEOTHERMAL_PLUMES_SHADER_WGSL = buildGeothermalPlumesShaderWgsl(false);
export const GEOTHERMAL_PLUMES_SHADER_F16_WGSL = buildGeothermalPlumesShaderWgsl(true);

const GP_PARAMS_BYTES = 16;
// Numeric WebGPU bitflags so Node tests require no global WebGPU enums.
const GPU_STAGE_VERTEX = 0x1;
const GPU_STAGE_FRAGMENT = 0x2;
const GPU_USAGE_COPY_DST = 0x08;
const GPU_USAGE_UNIFORM = 0x40;
const GPU_USAGE_STORAGE = 0x80;

function safeDestroy(resource: { destroy(): void } | null | undefined): void {
  try {
    resource?.destroy();
  } catch {
    // Ignore device-lost / double-destroy errors during teardown.
  }
}

export interface GeothermalPlumesPassOptions {
  enabled?: boolean;
  reducedMotion?: boolean;
  drawDistanceM?: number;
  groundSampler?: GeothermalGroundSampler | null;
}

export class GeothermalPlumesPass implements RenderPass {
  readonly name = 'geothermal-plumes';
  readonly order = GEOTHERMAL_PLUMES_PASS_ORDER;
  lastUsedF16 = false;

  readonly stats: GeothermalPlumesPassStats = {
    lastVisibleCount: 0,
    lastDrawCalls: 0,
    lastCoalesced: false,
    lastSkippedReason: 'empty',
    lastBindGroupRebuilds: 0,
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
  #drawDistanceM = GEOTHERMAL_DEFAULT_DRAW_DIST_M;
  #groundSampler: GeothermalGroundSampler = syntheticHeightAt;

  // Pre-allocated CPU scratch (zero per-frame heap allocations in encode()).
  readonly #scratch = createGeothermalPackScratch(GEOTHERMAL_MAX_PUFFS);
  readonly #instancesU32 = new Uint32Array(
    this.#scratch.instances.buffer,
    this.#scratch.instances.byteOffset,
    GEOTHERMAL_MAX_PUFFS * GEOTHERMAL_PUFF_FLOATS,
  );
  readonly #lastInstancesU32 = new Uint32Array(GEOTHERMAL_MAX_PUFFS * GEOTHERMAL_PUFF_FLOATS);
  #lastUploadedInstanceCount = -1;
  readonly #paramsData = new Float32Array(4);
  readonly #camPos: RingPos = { ts0: 0, s: 0, u: 0, h: 0 };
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

  /** Bytes uploaded via `queue.writeBuffer` on the latest `encode()` (`0` when skipped or steady). */
  lastUploadedBytes = 0;

  constructor(opts?: GeothermalPlumesPassOptions) {
    if (opts?.enabled !== undefined) this.#enabled = Boolean(opts.enabled);
    if (opts?.reducedMotion !== undefined) this.#reducedMotion = Boolean(opts.reducedMotion);
    if (opts?.drawDistanceM !== undefined) this.setDrawDistanceM(opts.drawDistanceM);
    if (opts?.groundSampler !== undefined) this.setGroundSampler(opts.groundSampler);
    this.#passDesc = {
      label: 'geothermal-plumes',
      colorAttachments: [this.#colorAttachment],
      depthStencilAttachment: this.#depthAttachment,
    };
  }

  get enabled(): boolean {
    return this.#enabled;
  }

  get reducedMotion(): boolean {
    return this.#reducedMotion;
  }

  get drawDistanceM(): number {
    return this.#drawDistanceM;
  }

  get usingF16(): boolean {
    return this.#usingF16;
  }

  /** Enables or disables geothermal plumes (0-draw fast-skip when disabled). */
  setEnabled(enabled: boolean): void {
    this.#enabled = Boolean(enabled);
  }

  /** Freezes rising billows & swirling vapor cleanly (`prefers-reduced-motion`). */
  setReducedMotion(reduced: boolean): void {
    this.#reducedMotion = Boolean(reduced);
  }

  /** Configures visibility range in metres (clamped to `[300, 8000]`). */
  setDrawDistanceM(distM: number): void {
    if (Number.isFinite(distM)) {
      this.#drawDistanceM = Math.max(300, Math.min(8_000, distM));
    }
  }

  /** Supplies an optional ground-elevation sampler (defaults to `syntheticHeightAt`). */
  setGroundSampler(sampler: GeothermalGroundSampler | null): void {
    this.#groundSampler = sampler ?? syntheticHeightAt;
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
      const hasF16 = deviceHasShaderF16(device);
      const module = device.createShaderModule({
        label: 'geothermal-plumes',
        code: hasF16 ? GEOTHERMAL_PLUMES_SHADER_F16_WGSL : GEOTHERMAL_PLUMES_SHADER_WGSL,
      });

      const layout = device.createBindGroupLayout({
        label: 'geothermal-plumes',
        entries: [
          {
            binding: 0,
            visibility: GPU_STAGE_VERTEX,
            buffer: { type: 'uniform' },
          },
          {
            binding: 1,
            visibility: GPU_STAGE_VERTEX | GPU_STAGE_FRAGMENT,
            buffer: { type: 'uniform' },
          },
          {
            binding: 2,
            visibility: GPU_STAGE_VERTEX,
            buffer: { type: 'read-only-storage' },
          },
        ],
      });

      const pipelineLayout = device.createPipelineLayout({
        label: 'geothermal-plumes',
        bindGroupLayouts: [layout],
      });

      const pipelineDesc: GPURenderPipelineDescriptor = {
        label: 'geothermal-plumes',
        layout: pipelineLayout,
        vertex: {
          module,
          entryPoint: 'vsGeothermalPuff',
        },
        fragment: {
          module,
          entryPoint: 'fsGeothermalPuff',
          targets: [
            {
              format: SCENE_COLOR_FORMAT,
              blend: {
                color: {
                  srcFactor: 'src-alpha',
                  dstFactor: 'one-minus-src-alpha',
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
          ? await device
              .createRenderPipelineAsync(pipelineDesc)
              .catch(() => device.createRenderPipeline(pipelineDesc))
          : device.createRenderPipeline(pipelineDesc);

      if (this.#destroyed || token !== this.#initToken) {
        return;
      }

      instanceBuffer = device.createBuffer({
        label: 'geothermal-plumes-instances',
        size: GEOTHERMAL_MAX_PUFFS * GEOTHERMAL_PUFF_BYTES,
        usage: GPU_USAGE_STORAGE | GPU_USAGE_COPY_DST,
      });

      paramsBuffer = device.createBuffer({
        label: 'geothermal-plumes-params',
        size: GP_PARAMS_BYTES,
        usage: GPU_USAGE_UNIFORM | GPU_USAGE_COPY_DST,
      });

      if (this.#destroyed || token !== this.#initToken) {
        safeDestroy(instanceBuffer);
        safeDestroy(paramsBuffer);
        return;
      }

      this.#device = device;
      this.#pipeline = pipeline;
      this.#layout = layout;
      this.#instanceBuffer = instanceBuffer;
      this.#paramsBuffer = paramsBuffer;
      this.#usingF16 = hasF16;
      this.#bindGroup = null;
      this.#boundFrameUniforms = null;
      this.#paramsData.fill(Number.NaN);
      this.#lastUploadedInstanceCount = -1;
      this.lastUploadedBytes = 0;
    } catch (err) {
      safeDestroy(instanceBuffer);
      safeDestroy(paramsBuffer);
      throw err;
    }
  }

  encode(ctx: FrameContext): void {
    this.stats.lastVisibleCount = 0;
    this.stats.lastDrawCalls = 0;
    this.stats.lastCoalesced = false;
    this.lastUsedF16 = false;
    this.lastUploadedBytes = 0;

    if (!this.#enabled) {
      this.stats.lastSkippedReason = 'disabled';
      return;
    }

    const hifiCtx = ctx as HifiFrameContext;
    const shared = hifiCtx?.sharedColorPass;
    // depthWriteEnabled: false -> coalesces safely into ANY depth-attached sharedColorPass!
    const coalesced = Boolean(shared?.encoder && (shared.hasDepth || shared.hasReadOnlyDepth));
    const ring = this.#ring ?? ctx?.ring;
    if (
      this.#destroyed ||
      !this.#device ||
      !this.#pipeline ||
      !this.#layout ||
      !this.#instanceBuffer ||
      !this.#paramsBuffer ||
      !ring ||
      !ctx?.view ||
      !ctx.frameUniforms ||
      (!coalesced &&
        (!ctx.colorView ||
          !ctx.depthView ||
          !ctx.encoder ||
          typeof ctx.encoder.beginRenderPass !== 'function'))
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

    const skip = geothermalPlumesSkipReason(ring);
    if (skip !== 'none') {
      this.stats.lastSkippedReason = skip;
      return;
    }

    this.#camPos.ts0 = ctx.view.ts0;
    this.#camPos.s = ctx.view.s;
    this.#camPos.u = ctx.view.u;
    this.#camPos.h = ctx.view.h;

    const safeTimeS = Number.isFinite(ctx.timeS) ? ctx.timeS : 0;
    const plumeTimeS = this.#reducedMotion ? 0 : safeTimeS;
    const visible = packGeothermalPlumesInto(
      ring,
      this.#camPos,
      ctx.view.yaw,
      ctx.view.fovRad,
      this.#drawDistanceM,
      plumeTimeS,
      this.#scratch,
      this.#groundSampler,
    );
    if (visible <= 0) {
      this.stats.lastSkippedReason = 'empty';
      return;
    }

    const animTime = Math.fround(this.#reducedMotion ? 0 : safeTimeS % 1024);
    const motionScale = this.#reducedMotion ? 0 : 1;
    const drawDist = Math.fround(this.#drawDistanceM);
    const hdrCap = Math.fround(GEOTHERMAL_PLUMES_HDR_CAP);
    let uploadedBytes = 0;
    if (
      this.#paramsData[0] !== animTime ||
      this.#paramsData[1] !== motionScale ||
      this.#paramsData[2] !== drawDist ||
      this.#paramsData[3] !== hdrCap
    ) {
      this.#paramsData[0] = animTime;
      this.#paramsData[1] = motionScale;
      this.#paramsData[2] = drawDist;
      this.#paramsData[3] = hdrCap;
      this.#device.queue.writeBuffer(this.#paramsBuffer, 0, this.#paramsData);
      uploadedBytes += this.#paramsData.byteLength;
    }

    const instFloatCount = visible * GEOTHERMAL_PUFF_FLOATS;
    let instancesDirty = this.#lastUploadedInstanceCount !== visible;
    if (!instancesDirty) {
      for (let i = 0; i < instFloatCount; i++) {
        if (this.#instancesU32[i] !== this.#lastInstancesU32[i]) {
          instancesDirty = true;
          break;
        }
      }
    }
    if (instancesDirty) {
      this.#device.queue.writeBuffer(
        this.#instanceBuffer,
        0,
        this.#scratch.instances,
        0,
        instFloatCount,
      );
      for (let i = 0; i < instFloatCount; i++) {
        this.#lastInstancesU32[i] = this.#instancesU32[i] ?? 0;
      }
      this.#lastUploadedInstanceCount = visible;
      uploadedBytes += visible * GEOTHERMAL_PUFF_BYTES;
    }
    this.lastUploadedBytes = uploadedBytes;

    if (!this.#bindGroup || this.#boundFrameUniforms !== ctx.frameUniforms) {
      this.#bindGroup = this.#device.createBindGroup({
        label: 'geothermal-plumes',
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
      } else {
        this.#colorAttachment.view = ctx.colorView;
        this.#depthAttachment.view = ctx.depthView;
        pass = ctx.encoder.beginRenderPass(this.#passDesc);
      }
      applySharedColorViewport(
        pass,
        hifiCtx.targets?.internalWidth,
        hifiCtx.targets?.internalHeight,
        ctx.width,
        ctx.height,
      );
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
    this.lastUsedF16 = this.#usingF16;
  }

  destroy(): void {
    this.#initToken++;
    this.#destroyed = true;
    this.#usingF16 = false;
    this.lastUsedF16 = false;
    this.#lastUploadedInstanceCount = -1;
    this.lastUploadedBytes = 0;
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

export function createGeothermalPlumesPass(
  opts?: GeothermalPlumesPassOptions,
): GeothermalPlumesPass {
  return new GeothermalPlumesPass(opts);
}

const _factoryCheck: RenderPassFactory = createGeothermalPlumesPass;
void _factoryCheck;
export default createGeothermalPlumesPass;
