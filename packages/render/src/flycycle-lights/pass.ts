// Auto-discovered Niven Ringworld Feline Sky-Rider Navigation Strobes & Canopy Halo Trail pass
// (`?flags=flycycle-lights`, order 417 = PASS_ORDER.clouds + 107).
// Coalesces directly into any depth-attached `ctx.sharedColorPass` using HiFi-TAA-safe
// `applySharedColorViewport(...)`, `depthWriteEnabled: false`, reversed-Z `depthCompare: 'greater-equal'`,
// conditional `shader-f16` with pure-`f32` fallback, zero per-frame allocations, and strict 0-draw
// fast-skips on vacuum, wrecked, inactive, or deeply underground frames.
import {
  absS,
  FRAME_UNIFORMS_WGSL,
  type FrameContext,
  floorMod,
  type RenderPass,
  type RenderPassFactory,
  type RingSpec,
} from '@arcward/core';
import { createLightSample, lightAtInto } from '@arcward/light';
import { applySharedColorViewport, type HifiFrameContext } from '../frame/hifi-hooks.ts';
import { SCENE_COLOR_FORMAT, SCENE_DEPTH_FORMAT } from '../frame/targets.ts';
import { CYLINDER_MATH_WGSL } from '../wgsl/cylinder.ts';
import { composeWgsl } from '../wgsl/index.ts';
import flycycleLightsBodyWgsl from './flycycle-lights.wgsl?raw';
import {
  FLYCYCLE_LIGHTS_FLAG,
  FLYCYCLE_LIGHTS_INSTANCE_BYTES,
  FLYCYCLE_LIGHTS_INSTANCE_FLOATS,
  FLYCYCLE_LIGHTS_MAX_ALPHA,
  FLYCYCLE_LIGHTS_MAX_COUNT,
  FLYCYCLE_LIGHTS_PASS_ORDER,
  FLYCYCLE_LIGHTS_UNIFORM_BYTES,
  FLYCYCLE_LIGHTS_UNIFORM_FLOATS,
  FLYCYCLE_LIGHTS_VERTS_PER_INSTANCE,
  type FlycycleLightsPassStats,
  type FlycycleLightsSkipReason,
  flycycleLightsSkipReason,
  type PackFlycycleLightsOptions,
  packFlycycleLightsInto,
} from './placement.ts';

/** Feature flag gating feline sky-rider navigation strobes & canopy halo trails (`?flags=flycycle-lights`). */
export const flag = FLYCYCLE_LIGHTS_FLAG;
export { FLYCYCLE_LIGHTS_PASS_ORDER };

const GPU_STAGE_VERTEX = 0x1;
const GPU_STAGE_FRAGMENT = 0x2;
const GPU_USAGE_COPY_DST = 0x08;
const GPU_USAGE_UNIFORM = 0x40;
const GPU_USAGE_STORAGE = 0x80;

const FL_F32_ALIASES = 'alias fl_f16 = f32;\nalias fl_vec4 = vec4<f32>;';
const FL_F16_ALIASES = 'enable f16;\nalias fl_f16 = f16;\nalias fl_vec4 = vec4<f16>;';

/** Composes WGSL for `FlycycleLightsPass` (`shader-f16` packed varyings or pure `f32` fallback). */
export function buildFlycycleLightsShaderWgsl(useF16 = false): string {
  return composeWgsl(
    useF16 ? FL_F16_ALIASES : FL_F32_ALIASES,
    FRAME_UNIFORMS_WGSL,
    CYLINDER_MATH_WGSL,
    flycycleLightsBodyWgsl,
  );
}

/** Full composed WGSL source (`f32` fallback exported for unit/static checks). */
export const FLYCYCLE_LIGHTS_SHADER_WGSL = buildFlycycleLightsShaderWgsl(false);

function safeDestroy(resource: { destroy(): void } | null | undefined): void {
  try {
    resource?.destroy();
  } catch {
    // Ignore device-lost / double-destroy errors during teardown.
  }
}

function clamp(v: number, lo: number, hi: number): number {
  return Math.min(hi, Math.max(lo, v));
}

function smoothstep(edge0: number, edge1: number, x: number): number {
  if (edge1 <= edge0) return x >= edge1 ? 1 : 0;
  const t = clamp((x - edge0) / (edge1 - edge0), 0, 1);
  return t * t * (3 - 2 * t);
}

export interface FlycycleLightsPassOptions {
  readonly active?: boolean;
  readonly reducedMotion?: boolean;
  readonly packOptions?: PackFlycycleLightsOptions;
}

export interface FlycycleLightsDebugOverride {
  readonly sunElevRad?: number | null;
  readonly sunVisible?: number | null;
  readonly skyLight?: number | null;
}

export class FlycycleLightsPass implements RenderPass {
  readonly name = 'flycycle-lights';
  readonly order = FLYCYCLE_LIGHTS_PASS_ORDER;

  #initToken = 0;
  #device: GPUDevice | null = null;
  #pipeline: GPURenderPipeline | null = null;
  #layout: GPUBindGroupLayout | null = null;
  #uniformBuffer: GPUBuffer | null = null;
  #storageBuffer: GPUBuffer | null = null;
  #bindGroup: GPUBindGroup | null = null;
  #boundFrameUniforms: GPUBuffer | null = null;
  #ring: RingSpec | null = null;

  #active: boolean;
  #reducedMotion: boolean;
  #packOptions: PackFlycycleLightsOptions;
  #sunElevOverride: number | null = null;
  #sunVisOverride: number | null = null;
  #skyLightOverride: number | null = null;
  #usedF16 = false;

  readonly #lightSample = createLightSample();
  readonly #uniforms = new Float32Array(FLYCYCLE_LIGHTS_UNIFORM_FLOATS);
  readonly #storage = new Float32Array(FLYCYCLE_LIGHTS_MAX_COUNT * FLYCYCLE_LIGHTS_INSTANCE_FLOATS);
  readonly #stats: FlycycleLightsPassStats = {
    visibleCount: 0,
    drawCalls: 0,
    lastCoalesced: false,
    lastSkipReason: 'uninitialized',
    usedF16: false,
  };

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

  constructor(opts: FlycycleLightsPassOptions = {}) {
    this.#active = opts.active ?? true;
    this.#reducedMotion = opts.reducedMotion ?? false;
    this.#packOptions = opts.packOptions ?? {};
    this.#passDesc = {
      label: 'flycycle-lights',
      colorAttachments: [this.#colorAttachment],
      depthStencilAttachment: this.#depthAttachment,
    };
  }

  get stats(): Readonly<FlycycleLightsPassStats> {
    return this.#stats;
  }

  get active(): boolean {
    return this.#active;
  }

  setActive(active: boolean): void {
    this.#active = !!active;
  }

  get reducedMotion(): boolean {
    return this.#reducedMotion;
  }

  setReducedMotion(reduced: boolean): void {
    this.#reducedMotion = !!reduced;
  }

  setPackOptions(opts: PackFlycycleLightsOptions): void {
    this.#packOptions = opts;
  }

  setDebugOverride(override: FlycycleLightsDebugOverride): void {
    if ('sunElevRad' in override) {
      const se = override.sunElevRad;
      this.#sunElevOverride = se !== null && se !== undefined && Number.isFinite(se) ? se : null;
    }
    if ('sunVisible' in override) {
      const sv = override.sunVisible;
      this.#sunVisOverride =
        sv !== null && sv !== undefined && Number.isFinite(sv) ? clamp(sv, 0, 1) : null;
    }
    if ('skyLight' in override) {
      const sl = override.skyLight;
      this.#skyLightOverride =
        sl !== null && sl !== undefined && Number.isFinite(sl) ? clamp(sl, 0, 1) : null;
    }
  }

  async init(device: GPUDevice, ring: RingSpec): Promise<void> {
    const token = ++this.#initToken;
    this.#ring = ring;
    this.#destroyResources();
    this.#device = device;

    let uniformBuffer: GPUBuffer | null = null;
    let storageBuffer: GPUBuffer | null = null;
    try {
      const useF16 = device.features?.has('shader-f16') === true;
      const layout = device.createBindGroupLayout({
        label: 'flycycle-lights.bgl',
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
        label: 'flycycle-lights.layout',
        bindGroupLayouts: [layout],
      });
      const module = device.createShaderModule({
        label: 'flycycle-lights.shader',
        code: buildFlycycleLightsShaderWgsl(useF16),
      });
      const pipeline = await device.createRenderPipelineAsync({
        label: 'flycycle-lights.pipeline',
        layout: pipelineLayout,
        vertex: { module, entryPoint: 'vs' },
        fragment: {
          module,
          entryPoint: 'fs',
          targets: [
            {
              format: SCENE_COLOR_FORMAT,
              blend: {
                color: {
                  operation: 'add',
                  srcFactor: 'one',
                  dstFactor: 'one-minus-src-alpha',
                },
                alpha: {
                  operation: 'add',
                  srcFactor: 'zero',
                  dstFactor: 'one',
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
      });

      uniformBuffer = device.createBuffer({
        label: 'flycycle-lights.uniforms',
        size: FLYCYCLE_LIGHTS_UNIFORM_BYTES,
        usage: GPU_USAGE_UNIFORM | GPU_USAGE_COPY_DST,
      });
      storageBuffer = device.createBuffer({
        label: 'flycycle-lights.instances',
        size: FLYCYCLE_LIGHTS_MAX_COUNT * FLYCYCLE_LIGHTS_INSTANCE_BYTES,
        usage: GPU_USAGE_STORAGE | GPU_USAGE_COPY_DST,
      });

      if (token !== this.#initToken) {
        safeDestroy(uniformBuffer);
        safeDestroy(storageBuffer);
        return;
      }

      this.#layout = layout;
      this.#pipeline = pipeline;
      this.#uniformBuffer = uniformBuffer;
      this.#storageBuffer = storageBuffer;
      this.#usedF16 = useF16;
      this.#stats.usedF16 = useF16;
      this.#stats.lastSkipReason = 'ok';
    } catch (err) {
      safeDestroy(uniformBuffer);
      safeDestroy(storageBuffer);
      throw err;
    }
  }

  setRing(ring: RingSpec): void {
    this.#ring = ring;
  }

  encode(baseCtx: FrameContext): void {
    const ctx = baseCtx as HifiFrameContext;
    const device = this.#device;
    const pipeline = this.#pipeline;
    const uniformBuf = this.#uniformBuffer;
    const storageBuf = this.#storageBuffer;
    if (!device || !pipeline || !uniformBuf || !storageBuf || !this.#layout) {
      this.#recordSkip('uninitialized');
      return;
    }

    const targets = ctx.targets;
    const rawW =
      targets?.internalWidth !== undefined &&
      Number.isFinite(targets.internalWidth) &&
      targets.internalWidth >= 1
        ? targets.internalWidth
        : ctx.width;
    const rawH =
      targets?.internalHeight !== undefined &&
      Number.isFinite(targets.internalHeight) &&
      targets.internalHeight >= 1
        ? targets.internalHeight
        : ctx.height;
    if (!(rawW > 0) || !(rawH > 0)) {
      this.#recordSkip('zero-viewport');
      return;
    }

    const ring = ctx.ring ?? this.#ring;
    const skip = flycycleLightsSkipReason(ring, ctx.view, this.#active);
    if (skip !== 'ok' || !ring) {
      this.#recordSkip(skip);
      return;
    }

    const rawTimeS = Number.isFinite(ctx.timeS) ? ctx.timeS : 0;
    const animTimeS = this.#reducedMotion ? 0 : floorMod(rawTimeS, 4096);

    const visible = packFlycycleLightsInto(
      ring,
      ctx.view,
      animTimeS,
      this.#storage,
      this.#packOptions,
    );
    if (visible <= 0) {
      this.#recordSkip('no-lights');
      return;
    }

    let sunElevRad: number;
    let sunVis: number;
    let skyLight: number;
    if (
      this.#sunElevOverride !== null &&
      this.#sunVisOverride !== null &&
      this.#skyLightOverride !== null
    ) {
      sunElevRad = this.#sunElevOverride;
      sunVis = this.#sunVisOverride;
      skyLight = this.#skyLightOverride;
    } else {
      const safeViewTime = Number.isFinite(ctx.view.timeS) ? ctx.view.timeS : 0;
      lightAtInto(ring, absS(ctx.view), ctx.view.u, safeViewTime, this.#lightSample);
      const sz = clamp(this.#lightSample.sunDirLocal[2] ?? 0, -1, 1);
      sunElevRad = this.#sunElevOverride !== null ? this.#sunElevOverride : Math.asin(sz);
      sunVis =
        this.#sunVisOverride !== null
          ? this.#sunVisOverride
          : clamp(this.#lightSample.sunVisible, 0, 1);
      skyLight =
        this.#skyLightOverride !== null
          ? this.#skyLightOverride
          : clamp(this.#lightSample.skyLight, 0, 1);
    }

    const twilightRise = smoothstep(-0.16, 0.04, sunElevRad);
    const twilightFall = 1 - smoothstep(0.08, 0.36, sunElevRad);
    const twilightWeight = clamp(twilightRise * twilightFall, 0, 1);
    const sunGain = clamp(sunVis * smoothstep(-0.12, 0.08, sunElevRad), 0, 1);
    const brightness = clamp(0.45 + 0.55 * Math.max(skyLight, sunGain), 0.38, 1.0);
    const atmoDensity = clamp(ring.atmosphere?.density ?? 1, 0.05, 2.0);
    const densityGain = clamp(0.55 + 0.45 * Math.min(atmoDensity, 1.2), 0.45, 1.0);

    const starRgb = ring.star?.colorRGB;
    const starR = Number.isFinite(starRgb?.[0]) ? clamp(starRgb?.[0] ?? 1, 0.6, 1.4) : 1;
    const starG = Number.isFinite(starRgb?.[1]) ? clamp(starRgb?.[1] ?? 1, 0.6, 1.4) : 1;
    const starB = Number.isFinite(starRgb?.[2]) ? clamp(starRgb?.[2] ?? 1, 0.6, 1.4) : 1;
    const archDial = clamp(ctx.artDials?.[1] ?? 1, 0.4, 2.0);

    const u = this.#uniforms;
    // params: animTimeS, maxAlpha, twilightWeight, brightness
    u[0] = animTimeS;
    u[1] = FLYCYCLE_LIGHTS_MAX_ALPHA;
    u[2] = twilightWeight;
    u[3] = brightness;
    // amberColor: warm amber starboard strobe, w: sunGain
    u[4] = 1.12 * starR;
    u[5] = 0.74 * starG;
    u[6] = 0.28 * starB;
    u[7] = sunGain;
    // emeraldColor: bioluminescent emerald port strobe, w: archBrightnessDial
    u[8] = 0.28;
    u[9] = 1.08;
    u[10] = 0.72;
    u[11] = archDial;
    // haloTrailColor: luminous canopy bio-teal halo wake, w: densityGain
    u[12] = 0.42;
    u[13] = 0.96;
    u[14] = 0.92;
    u[15] = densityGain;
    // pad
    u[16] = 0;
    u[17] = 0;
    u[18] = 0;
    u[19] = 0;

    device.queue.writeBuffer(uniformBuf, 0, u);
    device.queue.writeBuffer(
      storageBuf,
      0,
      this.#storage.buffer,
      this.#storage.byteOffset,
      visible * FLYCYCLE_LIGHTS_INSTANCE_BYTES,
    );

    if (!this.#bindGroup || this.#boundFrameUniforms !== ctx.frameUniforms) {
      this.#bindGroup = device.createBindGroup({
        label: 'flycycle-lights.bg',
        layout: this.#layout,
        entries: [
          { binding: 0, resource: { buffer: ctx.frameUniforms } },
          { binding: 1, resource: { buffer: uniformBuf } },
          { binding: 2, resource: { buffer: storageBuf } },
        ],
      });
      this.#boundFrameUniforms = ctx.frameUniforms;
    }

    const shared = ctx.sharedColorPass;
    let coalesced = false;
    if (shared?.hasDepth) {
      applySharedColorViewport(
        shared.encoder,
        ctx.targets?.internalWidth,
        ctx.targets?.internalHeight,
        ctx.width,
        ctx.height,
      );
      shared.encoder.setPipeline(pipeline);
      shared.encoder.setBindGroup(0, this.#bindGroup);
      shared.encoder.draw(FLYCYCLE_LIGHTS_VERTS_PER_INSTANCE, visible, 0, 0);
      coalesced = true;
    } else {
      let pass: GPURenderPassEncoder | null = null;
      try {
        this.#colorAttachment.view = ctx.colorView;
        this.#depthAttachment.view = ctx.depthView;
        pass = ctx.encoder.beginRenderPass(this.#passDesc);
        applySharedColorViewport(
          pass,
          ctx.targets?.internalWidth,
          ctx.targets?.internalHeight,
          ctx.width,
          ctx.height,
        );
        pass.setPipeline(pipeline);
        pass.setBindGroup(0, this.#bindGroup);
        pass.draw(FLYCYCLE_LIGHTS_VERTS_PER_INSTANCE, visible, 0, 0);
      } finally {
        try {
          pass?.end();
        } finally {
          this.#colorAttachment.view = undefined as unknown as GPUTextureView;
          this.#depthAttachment.view = undefined as unknown as GPUTextureView;
        }
      }
    }

    this.#stats.visibleCount = visible;
    this.#stats.drawCalls = 1;
    this.#stats.lastCoalesced = coalesced;
    this.#stats.lastSkipReason = 'ok';
    this.#stats.usedF16 = this.#usedF16;
  }

  destroy(): void {
    this.#initToken++;
    this.#destroyResources();
    this.#device = null;
    this.#ring = null;
    this.#usedF16 = false;
    this.#stats.visibleCount = 0;
    this.#stats.drawCalls = 0;
    this.#stats.lastCoalesced = false;
    this.#stats.lastSkipReason = 'uninitialized';
    this.#stats.usedF16 = false;
  }

  #recordSkip(reason: FlycycleLightsSkipReason): void {
    this.#stats.visibleCount = 0;
    this.#stats.drawCalls = 0;
    this.#stats.lastCoalesced = false;
    this.#stats.lastSkipReason = reason;
  }

  #destroyResources(): void {
    safeDestroy(this.#uniformBuffer);
    safeDestroy(this.#storageBuffer);
    this.#uniformBuffer = null;
    this.#storageBuffer = null;
    this.#bindGroup = null;
    this.#boundFrameUniforms = null;
    this.#pipeline = null;
    this.#layout = null;
  }
}

export function createFlycycleLightsPass(opts: FlycycleLightsPassOptions = {}): FlycycleLightsPass {
  return new FlycycleLightsPass(opts);
}

const factory: RenderPassFactory = () => createFlycycleLightsPass();
export default factory;
