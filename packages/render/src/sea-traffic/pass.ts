// Auto-discovered coastal sailing craft & Kelvin foam wakes pass (`?flags=sea-traffic`,
// order 286). Coalesces directly into `ctx.sharedColorPass` when depth is writable (zero extra
// passes), fast-skips with 0 draws on dry (`oceanFraction <= 0.02`), airless, or wrecked worlds,
// runs in 1 single instanced draw call (`shader-f16` + `f32`), and allocates zero heap objects
// per frame in `encode()`.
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
import { syntheticHeightRaw } from '../terrain/synthetic.ts';
import { CYLINDER_MATH_WGSL, composeWgsl } from '../wgsl/index.ts';
import { buildSeaVesselMesh } from './mesh.ts';
import {
  createSeaTrafficPackScratch,
  packSeaTrafficInto,
  SEA_TRAFFIC_DEFAULT_DRAW_DIST_M,
  SEA_TRAFFIC_FLAG,
  SEA_TRAFFIC_HDR_CAP,
  SEA_TRAFFIC_MAX_VESSELS,
  SEA_TRAFFIC_PASS_ORDER,
  SEA_VESSEL_INSTANCE_BYTES,
  SEA_VESSEL_INSTANCE_FLOATS,
  SEA_VESSEL_VERTEX_BYTES,
  type SeaTrafficGroundSampler,
  type SeaTrafficPassStats,
  seaTrafficSkipReason,
} from './placement.ts';
import seaTrafficBodyWgsl from './sea-traffic.wgsl?raw';

/** Feature flag gating coastal sailing craft & Kelvin foam wakes (`?flags=sea-traffic`). */
export const flag = SEA_TRAFFIC_FLAG;
export { SEA_TRAFFIC_HDR_CAP, SEA_TRAFFIC_PASS_ORDER };

export function deviceHasShaderF16(device: GPUDevice | null | undefined): boolean {
  const features = device?.features;
  return Boolean(features && typeof features.has === 'function' && features.has('shader-f16'));
}

const ST_F32_ALIASES = [
  'alias stf16 = f32;',
  'alias stvec2 = vec2<f32>;',
  'alias stvec3 = vec3<f32>;',
  'alias stvec4 = vec4<f32>;',
].join('\n');

const ST_F16_ALIASES = [
  'enable f16;',
  'alias stf16 = f16;',
  'alias stvec2 = vec2<f16>;',
  'alias stvec3 = vec3<f16>;',
  'alias stvec4 = vec4<f16>;',
].join('\n');

/**
 * Composes WGSL for `SeaTrafficPass`, enabling `shader-f16` packed varyings when supported by
 * the adapter (`f32` fallback for SwiftShader / non-f16).
 */
export function buildSeaTrafficShaderWgsl(useF16 = false): string {
  return composeWgsl(
    useF16 ? ST_F16_ALIASES : ST_F32_ALIASES,
    FRAME_UNIFORMS_WGSL,
    CYLINDER_MATH_WGSL,
    seaTrafficBodyWgsl,
  );
}

/** Full composed WGSL shader sources (`f32` fallback and `shader-f16` variant exported for unit/browser inspection). */
export const SEA_TRAFFIC_SHADER_WGSL = buildSeaTrafficShaderWgsl(false);
export const SEA_TRAFFIC_SHADER_F16_WGSL = buildSeaTrafficShaderWgsl(true);

const ST_PARAMS_BYTES = 16;
// Numeric WebGPU bitflag constants so Node mock-device tests need zero global stubs.
const SHADER_STAGE_VERTEX = 0x1;
const SHADER_STAGE_FRAGMENT = 0x2;
const BUFFER_USAGE_COPY_DST = 0x0008;
const BUFFER_USAGE_INDEX = 0x0010;
const BUFFER_USAGE_VERTEX = 0x0020;
const BUFFER_USAGE_UNIFORM = 0x0040;
const BUFFER_USAGE_STORAGE = 0x0080;

export interface SeaTrafficPassOptions {
  enabled?: boolean;
  reducedMotion?: boolean;
  drawDistanceM?: number;
  groundSampler?: SeaTrafficGroundSampler | null;
}

export class SeaTrafficPass implements RenderPass {
  readonly name = 'sea-traffic';
  readonly order = SEA_TRAFFIC_PASS_ORDER;
  lastUsedF16 = false;

  readonly stats: SeaTrafficPassStats = {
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
  #vertexBuffer: GPUBuffer | null = null;
  #indexBuffer: GPUBuffer | null = null;
  #indexCount = 0;
  #instanceBuffer: GPUBuffer | null = null;
  #paramsBuffer: GPUBuffer | null = null;
  #bindGroup: GPUBindGroup | null = null;
  #boundFrameUniforms: GPUBuffer | null = null;

  #enabled = true;
  #reducedMotion = false;
  #drawDistanceM = SEA_TRAFFIC_DEFAULT_DRAW_DIST_M;
  #groundSampler: SeaTrafficGroundSampler = syntheticHeightRaw;

  // Pre-allocated CPU scratch (zero per-frame heap allocations in encode()).
  readonly #scratch = createSeaTrafficPackScratch(SEA_TRAFFIC_MAX_VESSELS);
  readonly #paramsData = new Float32Array(4);
  readonly #camPos: RingPos = { ts0: 0, s: 0, u: 0, h: 0 };
  readonly #colorAttachment: GPURenderPassColorAttachment = {
    view: undefined as unknown as GPUTextureView,
    loadOp: 'load',
    storeOp: 'store',
  };
  readonly #depthAttachment: GPURenderPassDepthStencilAttachment = {
    view: undefined as unknown as GPUTextureView,
    depthLoadOp: 'load',
    depthStoreOp: 'store',
  };
  readonly #passDesc: GPURenderPassDescriptor;

  constructor(opts?: SeaTrafficPassOptions) {
    if (opts?.enabled !== undefined) this.#enabled = Boolean(opts.enabled);
    if (opts?.reducedMotion !== undefined) this.#reducedMotion = Boolean(opts.reducedMotion);
    if (opts?.drawDistanceM !== undefined) this.setDrawDistanceM(opts.drawDistanceM);
    if (opts?.groundSampler !== undefined) this.setGroundSampler(opts.groundSampler);
    this.#passDesc = {
      label: 'sea-traffic',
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

  /** Enables or disables sea traffic rendering (0-draw fast-skip when disabled). */
  setEnabled(enabled: boolean): void {
    this.#enabled = Boolean(enabled);
  }

  /** Freezes cruising, swell heave & wake ripples cleanly (`prefers-reduced-motion`). */
  setReducedMotion(reduced: boolean): void {
    this.#reducedMotion = Boolean(reduced);
  }

  /** Configures visibility range in metres (clamped to `[300, 8000]`). */
  setDrawDistanceM(distM: number): void {
    if (Number.isFinite(distM)) {
      this.#drawDistanceM = Math.max(300, Math.min(8_000, distM));
    }
  }

  /** Supplies an optional seabed-elevation sampler (defaults to `syntheticHeightRaw`). */
  setGroundSampler(sampler: SeaTrafficGroundSampler | null): void {
    this.#groundSampler = sampler ?? syntheticHeightRaw;
  }

  setRing(ring: RingSpec): void {
    this.#ring = ring;
  }

  async init(device: GPUDevice, ring: RingSpec): Promise<void> {
    this.destroy();
    const token = ++this.#initToken;
    this.#destroyed = false;
    this.#ring = ring;

    let vertexBuffer: GPUBuffer | null = null;
    let indexBuffer: GPUBuffer | null = null;
    let instanceBuffer: GPUBuffer | null = null;
    let paramsBuffer: GPUBuffer | null = null;

    try {
      const mesh = buildSeaVesselMesh();
      const hasF16 = deviceHasShaderF16(device);
      const module = device.createShaderModule({
        label: 'sea-traffic',
        code: hasF16 ? SEA_TRAFFIC_SHADER_F16_WGSL : SEA_TRAFFIC_SHADER_WGSL,
      });

      const layout = device.createBindGroupLayout({
        label: 'sea-traffic',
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
        label: 'sea-traffic',
        bindGroupLayouts: [layout],
      });

      const pipelineDesc: GPURenderPipelineDescriptor = {
        label: 'sea-traffic',
        layout: pipelineLayout,
        vertex: {
          module,
          entryPoint: 'vsSeaVessel',
          buffers: [
            {
              arrayStride: SEA_VESSEL_VERTEX_BYTES,
              attributes: [
                { shaderLocation: 0, offset: 0, format: 'float32x4' },
                { shaderLocation: 1, offset: 16, format: 'float32x4' },
              ],
            },
          ],
        },
        fragment: {
          module,
          entryPoint: 'fsSeaVessel',
          targets: [{ format: SCENE_COLOR_FORMAT }],
        },
        depthStencil: {
          format: SCENE_DEPTH_FORMAT,
          depthWriteEnabled: true,
          depthCompare: 'greater',
        },
        primitive: {
          topology: 'triangle-list',
          cullMode: 'back',
          frontFace: 'cw',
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

      vertexBuffer = device.createBuffer({
        label: 'sea-traffic-vertices',
        size: mesh.vertices.byteLength,
        usage: BUFFER_USAGE_VERTEX | BUFFER_USAGE_COPY_DST,
      });
      device.queue.writeBuffer(vertexBuffer, 0, mesh.vertices as Float32Array<ArrayBuffer>);

      indexBuffer = device.createBuffer({
        label: 'sea-traffic-indices',
        size: mesh.indices.byteLength,
        usage: BUFFER_USAGE_INDEX | BUFFER_USAGE_COPY_DST,
      });
      device.queue.writeBuffer(indexBuffer, 0, mesh.indices as Uint32Array<ArrayBuffer>);

      instanceBuffer = device.createBuffer({
        label: 'sea-traffic-instances',
        size: SEA_TRAFFIC_MAX_VESSELS * SEA_VESSEL_INSTANCE_BYTES,
        usage: BUFFER_USAGE_STORAGE | BUFFER_USAGE_COPY_DST,
      });

      paramsBuffer = device.createBuffer({
        label: 'sea-traffic-params',
        size: ST_PARAMS_BYTES,
        usage: BUFFER_USAGE_UNIFORM | BUFFER_USAGE_COPY_DST,
      });

      if (this.#destroyed || token !== this.#initToken) {
        vertexBuffer.destroy();
        indexBuffer.destroy();
        instanceBuffer.destroy();
        paramsBuffer.destroy();
        return;
      }

      this.#device = device;
      this.#pipeline = pipeline;
      this.#layout = layout;
      this.#vertexBuffer = vertexBuffer;
      this.#indexBuffer = indexBuffer;
      this.#indexCount = mesh.indices.length;
      this.#instanceBuffer = instanceBuffer;
      this.#paramsBuffer = paramsBuffer;
      this.#usingF16 = hasF16;
      this.#bindGroup = null;
      this.#boundFrameUniforms = null;
      this.#paramsData.fill(Number.NaN);
    } catch (err) {
      try {
        vertexBuffer?.destroy();
      } catch {}
      try {
        indexBuffer?.destroy();
      } catch {}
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
    this.lastUsedF16 = false;

    if (!this.#enabled) {
      this.stats.lastSkippedReason = 'disabled';
      return;
    }

    const hifiCtx = ctx as HifiFrameContext;
    const shared = hifiCtx?.sharedColorPass;
    const coalesced = Boolean(
      shared?.encoder &&
        shared?.hasDepth &&
        shared.hasReadOnlyDepth !== true &&
        hifiCtx.prepassRan !== true,
    );
    const ring = this.#ring ?? ctx?.ring ?? null;

    if (
      this.#destroyed ||
      !this.#device ||
      !this.#pipeline ||
      !this.#layout ||
      !this.#vertexBuffer ||
      !this.#indexBuffer ||
      this.#indexCount <= 0 ||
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

    const skip = seaTrafficSkipReason(ring);
    if (skip !== 'none') {
      this.stats.lastSkippedReason = skip;
      return;
    }

    this.#camPos.ts0 = ctx.view.ts0;
    this.#camPos.s = ctx.view.s;
    this.#camPos.u = ctx.view.u;
    this.#camPos.h = ctx.view.h;

    const safeTimeS = Number.isFinite(ctx.timeS) ? ctx.timeS : 0;
    const cruiseTimeS = this.#reducedMotion ? 0 : safeTimeS;
    const visible = packSeaTrafficInto(
      ring,
      this.#camPos,
      ctx.view.yaw,
      ctx.view.fovRad,
      this.#drawDistanceM,
      cruiseTimeS,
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
    const hdrCap = Math.fround(SEA_TRAFFIC_HDR_CAP);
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
    }

    this.#device.queue.writeBuffer(
      this.#instanceBuffer,
      0,
      this.#scratch.instances,
      0,
      visible * SEA_VESSEL_INSTANCE_FLOATS,
    );

    if (!this.#bindGroup || this.#boundFrameUniforms !== ctx.frameUniforms) {
      this.#bindGroup = this.#device.createBindGroup({
        label: 'sea-traffic',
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
      const targets = hifiCtx.targets;
      if (coalesced && shared) {
        pass = shared.encoder;
      } else {
        this.#colorAttachment.view = ctx.colorView;
        this.#depthAttachment.view = ctx.depthView;
        pass = ctx.encoder.beginRenderPass(this.#passDesc);
      }
      applySharedColorViewport(
        pass,
        targets?.internalWidth,
        targets?.internalHeight,
        ctx.width,
        ctx.height,
      );

      pass.setPipeline(this.#pipeline);
      pass.setBindGroup(0, this.#bindGroup);
      pass.setVertexBuffer(0, this.#vertexBuffer);
      pass.setIndexBuffer(this.#indexBuffer, 'uint32');
      pass.drawIndexed(this.#indexCount, visible, 0, 0, 0);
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
    this.#device = null;
    this.#pipeline = null;
    this.#layout = null;
    this.#bindGroup = null;
    this.#boundFrameUniforms = null;
    this.#indexCount = 0;

    try {
      this.#vertexBuffer?.destroy();
    } catch {}
    this.#vertexBuffer = null;
    try {
      this.#indexBuffer?.destroy();
    } catch {}
    this.#indexBuffer = null;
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

export function createSeaTrafficPass(opts?: SeaTrafficPassOptions): SeaTrafficPass {
  return new SeaTrafficPass(opts);
}

const _factoryCheck: RenderPassFactory = createSeaTrafficPass;
void _factoryCheck;
export default createSeaTrafficPass;
