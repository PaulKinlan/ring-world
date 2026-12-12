// World-anchored diegetic sunlit helical thermal updraft mist/pollen streamlines & lift wisps
// (`?flags=thermal-plumes`, order 338, Refs #331, #736).
// Auto-discovered by `packages/render/src/frame/passes.ts` (`src/*/pass.ts`). Coalesces directly
// into `ctx.sharedColorPass` (both depthless and read-only-depth), reads `depthTex` for reversed-Z
// occlusion, allocates zero objects in `encode()`, and emits zero GPU work when dormant, in vacuum,
// at night (`sunVis <= 0.15`), or empty.
import {
  absS,
  FRAME_UNIFORMS_WGSL,
  type FrameContext,
  type RenderPass,
  type RenderPassFactory,
  type RingSpec,
} from '@arcward/core';
import { createLightSample } from '@arcward/light';
import {
  applySharedColorViewport,
  type HifiFrameContext,
  resolveSharedColorPipeline,
} from '../frame/hifi-hooks.ts';
import { SCENE_COLOR_FORMAT, SCENE_DEPTH_FORMAT } from '../frame/targets.ts';
import { CYLINDER_LIGHT_SOURCES_FLAG } from '../sky/cylinder-sources.ts';
import { frameLightAtInto } from '../sky/light-compat.ts';
import { composeWgsl } from '../wgsl/index.ts';
import {
  createSeededThermalPool,
  generateSeededThermalPlumesInto,
  MAX_THERMAL_PLUMES,
  packThermalPlumesInto,
  THERMAL_PLUMES_FLAG,
  THERMAL_PLUMES_MIN_SUN_VIS,
  THERMAL_PLUMES_PASS_ORDER,
  THERMAL_PLUMES_SEEDED_MAX_DIST_M,
  THERMAL_PLUMES_STORAGE_BYTES,
  THERMAL_PLUMES_STORAGE_FLOATS,
  THERMAL_PLUMES_UNIFORM_BYTES,
  THERMAL_PLUMES_UNIFORM_FLOATS,
  type ThermalPlumeRenderInput,
} from './plumes.ts';
import plumesBodyWgsl from './plumes.wgsl?raw';

// Standard WebGPU bitflags so Node unit tests run without DOM/WebGPU globals.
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

function clamp01(value: number): number {
  if (!Number.isFinite(value)) return 0;
  if (value <= 0) return 0;
  if (value >= 1) return 1;
  return value;
}

function deviceHasShaderF16(device: GPUDevice | null | undefined): boolean {
  try {
    return Boolean(device?.features?.has?.('shader-f16'));
  } catch {
    return false;
  }
}

export const flag = THERMAL_PLUMES_FLAG;
export { THERMAL_PLUMES_PASS_ORDER };

/** Builds the composed WGSL source for `ThermalPlumesPass` with optional hardware `shader-f16`. */
export function buildThermalPlumesShaderWgsl(useF16: boolean): string {
  const header = useF16
    ? 'enable f16;\nalias tpf16 = f16;\nalias tpvec3 = vec3<f16>;'
    : 'alias tpf16 = f32;\nalias tpvec3 = vec3<f32>;';
  return composeWgsl(header, FRAME_UNIFORMS_WGSL, plumesBodyWgsl);
}

/** Composed WGSL source for `ThermalPlumesPass` (`f32` fallback). */
export const THERMAL_PLUMES_SHADER_WGSL = buildThermalPlumesShaderWgsl(false);

/** Composed WGSL source for `ThermalPlumesPass` (`shader-f16` fragment color & HDR cap). */
export const THERMAL_PLUMES_SHADER_F16_WGSL = buildThermalPlumesShaderWgsl(true);

export type ThermalPlumesSkipReason =
  | 'ok'
  | 'uninitialized'
  | 'inactive'
  | 'empty'
  | 'vacuum'
  | 'night'
  | 'zero-viewport';

export interface ThermalPlumesDebugOverride {
  readonly sunVisible?: number | null;
  readonly seededFallback?: boolean;
}

export class ThermalPlumesPass implements RenderPass {
  /** `?flags=cylinder-light-sources`: a closed cylinder's light comes from its own sources (`frameLightAtInto`), as the frame light does. */
  #cylinderSources = false;

  /** Called by the Renderer with the page flags each time the pass is mounted, before its first `encode`. */
  setRenderFlags(flags: ReadonlySet<string>): void {
    this.#cylinderSources = flags.has(CYLINDER_LIGHT_SOURCES_FLAG);
  }

  readonly name = 'thermal-plumes';
  readonly order = THERMAL_PLUMES_PASS_ORDER;

  #initToken = 0;
  #device: GPUDevice | null = null;
  #pipeline: GPURenderPipeline | null = null;
  #readOnlyDepthPipeline: GPURenderPipeline | null = null;
  #layout: GPUBindGroupLayout | null = null;
  #uniformBuffer: GPUBuffer | null = null;
  #storageBuffer: GPUBuffer | null = null;
  #bindGroup: GPUBindGroup | null = null;
  #boundFrameUniforms: GPUBuffer | null = null;
  #boundDepthView: GPUTextureView | null = null;
  #ring: RingSpec | null = null;

  #active = true;
  #reducedMotion = false;
  #seededFallback = true;
  #sunVisibleOverride: number | null = null;
  #plumes: readonly ThermalPlumeRenderInput[] = [];
  #usingF16 = false;

  readonly #seededPool = createSeededThermalPool();
  readonly #lightSample = createLightSample();
  readonly #packOpts = {
    sunVisScale: 1,
    nearFadeStartM: 10,
    farFadeEndM: 6200,
    seededAmbient: false,
    maxCount: MAX_THERMAL_PLUMES,
    ring: null as RingSpec | null,
  };
  readonly #uniforms = new Float32Array(THERMAL_PLUMES_UNIFORM_FLOATS);
  readonly #storage = new Float32Array(THERMAL_PLUMES_STORAGE_FLOATS);
  readonly #colorAttachment: GPURenderPassColorAttachment = {
    view: undefined as unknown as GPUTextureView,
    loadOp: 'load',
    storeOp: 'store',
  };
  readonly #passDesc: GPURenderPassDescriptor;

  lastInstanceCount = 0;
  lastCoalesced = false;
  lastActive = false;
  lastSeededMode = false;
  lastSunVisible = 0;
  lastUsedF16 = false;
  lastSkipReason: ThermalPlumesSkipReason = 'uninitialized';

  constructor() {
    this.#passDesc = {
      label: 'thermal-plumes',
      colorAttachments: [this.#colorAttachment],
    };
  }

  /** True when the active pipeline was compiled with hardware `shader-f16`. */
  get usingF16(): boolean {
    return this.#usingF16;
  }

  get active(): boolean {
    return this.#active;
  }

  get reducedMotion(): boolean {
    return this.#reducedMotion;
  }

  get seededFallback(): boolean {
    return this.#seededFallback;
  }

  setActive(active: boolean): void {
    this.#active = Boolean(active);
  }

  setReducedMotion(reduced: boolean): void {
    this.#reducedMotion = Boolean(reduced);
  }

  setSeededFallback(enabled: boolean): void {
    this.#seededFallback = Boolean(enabled);
  }

  setSunVisible(sunVisible: number | null): void {
    this.#sunVisibleOverride =
      sunVisible !== null && Number.isFinite(sunVisible) ? clamp01(sunVisible) : null;
  }

  setDebugOverride(override: ThermalPlumesDebugOverride | null): void {
    if (!override) {
      this.#sunVisibleOverride = null;
      this.#seededFallback = true;
      return;
    }
    if (override.sunVisible !== undefined) {
      this.setSunVisible(override.sunVisible);
    }
    if (override.seededFallback !== undefined) {
      this.#seededFallback = Boolean(override.seededFallback);
    }
  }

  setPlumes(plumes: readonly ThermalPlumeRenderInput[]): void {
    this.#plumes = Array.isArray(plumes) ? plumes : [];
  }

  async init(device: GPUDevice, ring: RingSpec): Promise<void> {
    this.destroy();
    const token = ++this.#initToken;
    this.#ring = ring;

    const useF16 = deviceHasShaderF16(device);
    const module = device.createShaderModule({
      label: useF16 ? 'thermal-plumes-f16' : 'thermal-plumes',
      code: useF16 ? THERMAL_PLUMES_SHADER_F16_WGSL : THERMAL_PLUMES_SHADER_WGSL,
    });
    const layout = device.createBindGroupLayout({
      label: 'thermal-plumes',
      entries: [
        { binding: 0, visibility: GPU_STAGE_VERTEX, buffer: { type: 'uniform' } },
        { binding: 1, visibility: GPU_STAGE_VERTEX, buffer: { type: 'uniform' } },
        { binding: 2, visibility: GPU_STAGE_VERTEX, buffer: { type: 'read-only-storage' } },
        {
          binding: 3,
          visibility: GPU_STAGE_VERTEX | GPU_STAGE_FRAGMENT,
          texture: { sampleType: 'depth' },
        },
      ],
    });
    const fragTargets: GPUColorTargetState[] = [
      {
        format: SCENE_COLOR_FORMAT,
        blend: {
          color: { srcFactor: 'one', dstFactor: 'one', operation: 'add' },
          alpha: { srcFactor: 'zero', dstFactor: 'one', operation: 'add' },
        },
      },
    ];
    const pipelineLayout = device.createPipelineLayout({ bindGroupLayouts: [layout] });
    const createPipe = (desc: GPURenderPipelineDescriptor) =>
      typeof device.createRenderPipelineAsync === 'function'
        ? device.createRenderPipelineAsync(desc)
        : Promise.resolve(device.createRenderPipeline(desc));

    const depthless = await createPipe({
      label: 'thermal-plumes',
      layout: pipelineLayout,
      vertex: { module, entryPoint: 'vs' },
      fragment: {
        module,
        entryPoint: 'fs',
        constants: { TP_HW_DEPTH: 0 },
        targets: fragTargets,
      },
      primitive: { topology: 'triangle-strip', cullMode: 'none' },
    });
    if (this.#initToken !== token) return;

    const readOnlyDepth = await createPipe({
      label: 'thermal-plumes (ro-depth)',
      layout: pipelineLayout,
      vertex: { module, entryPoint: 'vs' },
      fragment: {
        module,
        entryPoint: 'fs',
        constants: { TP_HW_DEPTH: 1 },
        targets: fragTargets,
      },
      primitive: { topology: 'triangle-strip', cullMode: 'none' },
      depthStencil: {
        format: SCENE_DEPTH_FORMAT,
        depthWriteEnabled: false,
        depthCompare: 'greater-equal',
      },
    });
    if (this.#initToken !== token) return;

    let uniformBuffer: GPUBuffer | null = null;
    let storageBuffer: GPUBuffer | null = null;
    try {
      uniformBuffer = device.createBuffer({
        label: 'thermal-plumes-uniforms',
        size: THERMAL_PLUMES_UNIFORM_BYTES,
        usage: GPU_USAGE_UNIFORM | GPU_USAGE_COPY_DST,
      });
      storageBuffer = device.createBuffer({
        label: 'thermal-plumes-storage',
        size: THERMAL_PLUMES_STORAGE_BYTES,
        usage: GPU_USAGE_STORAGE | GPU_USAGE_COPY_DST,
      });
    } catch (err) {
      safeDestroy(uniformBuffer);
      safeDestroy(storageBuffer);
      this.destroy();
      throw err;
    }

    this.#device = device;
    this.#layout = layout;
    this.#uniformBuffer = uniformBuffer;
    this.#storageBuffer = storageBuffer;
    this.#pipeline = depthless;
    this.#readOnlyDepthPipeline = readOnlyDepth;
    this.#usingF16 = useF16;
  }

  setRing(ring: RingSpec): void {
    this.#ring = ring;
  }

  encode(ctx: FrameContext): void {
    this.lastInstanceCount = 0;
    this.lastCoalesced = false;
    this.lastActive = false;
    this.lastSeededMode = false;
    this.lastSunVisible = 0;
    this.lastUsedF16 = false;

    const device = this.#device;
    const pipeline = this.#pipeline;
    const uniformBuffer = this.#uniformBuffer;
    const storageBuffer = this.#storageBuffer;
    const ring = this.#ring;
    const hifi = ctx as HifiFrameContext;
    const shared = hifi.sharedColorPass;
    const sharedPipe =
      pipeline && resolveSharedColorPipeline(shared, pipeline, this.#readOnlyDepthPipeline);
    if (
      !device ||
      !pipeline ||
      !uniformBuffer ||
      !storageBuffer ||
      !ring ||
      !ctx?.view ||
      !ctx.frameUniforms ||
      !ctx.depthView ||
      (!sharedPipe && (!ctx.colorView || !ctx.encoder))
    ) {
      this.lastSkipReason = 'uninitialized';
      return;
    }

    if (!this.#active) {
      this.lastSkipReason = 'inactive';
      return;
    }

    const targets = (ctx as HifiFrameContext).targets;
    const targetW = targets?.internalWidth;
    const targetH = targets?.internalHeight;
    const rawW =
      targetW !== undefined && Number.isFinite(targetW) && targetW >= 1 ? targetW : ctx.width;
    const rawH =
      targetH !== undefined && Number.isFinite(targetH) && targetH >= 1 ? targetH : ctx.height;
    const w = Number.isFinite(rawW) && rawW >= 1 ? Math.floor(rawW) : 0;
    const h = Number.isFinite(rawH) && rawH >= 1 ? Math.floor(rawH) : 0;
    if (w <= 0 || h <= 0) {
      this.lastSkipReason = 'zero-viewport';
      return;
    }

    const airDensity = Number.isFinite(ring.atmosphere?.density) ? ring.atmosphere.density : 0;
    if (airDensity <= 0.005) {
      this.lastSkipReason = 'vacuum';
      return;
    }

    const usingSeeded = this.#plumes.length === 0 && this.#seededFallback;
    const safeTime = Number.isFinite(ctx.timeS) ? ctx.timeS : 0;

    let sunVis = 1;
    if (this.#sunVisibleOverride !== null) {
      sunVis = this.#sunVisibleOverride;
    } else if (usingSeeded) {
      frameLightAtInto(
        ring,
        absS(ctx.view),
        ctx.view.u,
        safeTime,
        this.#lightSample,
        this.#cylinderSources,
      );
      sunVis = clamp01(this.#lightSample.sunVisible);
    }
    this.lastSunVisible = sunVis;

    if (sunVis <= THERMAL_PLUMES_MIN_SUN_VIS) {
      this.lastSkipReason = 'night';
      return;
    }

    let sourcePlumes: readonly ThermalPlumeRenderInput[] = this.#plumes;
    let sourceCount = this.#plumes.length;
    if (usingSeeded) {
      sourceCount = generateSeededThermalPlumesInto(ring, ctx.view, this.#seededPool);
      sourcePlumes = this.#seededPool;
      if (sourceCount <= 0) {
        this.lastSkipReason = 'empty';
        return;
      }
    } else if (sourceCount <= 0) {
      this.lastSkipReason = 'empty';
      return;
    }

    this.#packOpts.sunVisScale = sunVis;
    this.#packOpts.nearFadeStartM = usingSeeded ? 14 : 10;
    this.#packOpts.farFadeEndM = usingSeeded ? THERMAL_PLUMES_SEEDED_MAX_DIST_M : 6200;
    this.#packOpts.seededAmbient = usingSeeded;
    this.#packOpts.maxCount = usingSeeded ? sourceCount : MAX_THERMAL_PLUMES;
    this.#packOpts.ring = ring;

    const instances = packThermalPlumesInto(
      this.#uniforms,
      this.#storage,
      sourcePlumes,
      ctx.view,
      ring.circumferenceM,
      airDensity,
      safeTime,
      ctx.view.yaw,
      ctx.view.pitch,
      this.#reducedMotion,
      this.#packOpts,
    );
    if (instances <= 0) {
      this.lastSkipReason = 'empty';
      return;
    }

    device.queue.writeBuffer(uniformBuffer, 0, this.#uniforms);
    device.queue.writeBuffer(storageBuffer, 0, this.#storage);

    if (
      !this.#bindGroup ||
      this.#boundFrameUniforms !== ctx.frameUniforms ||
      this.#boundDepthView !== ctx.depthView
    ) {
      const layout = this.#layout;
      if (!layout) return;
      this.#bindGroup = device.createBindGroup({
        label: 'thermal-plumes',
        layout,
        entries: [
          { binding: 0, resource: { buffer: ctx.frameUniforms } },
          { binding: 1, resource: { buffer: uniformBuffer } },
          { binding: 2, resource: { buffer: storageBuffer } },
          { binding: 3, resource: ctx.depthView },
        ],
      });
      this.#boundFrameUniforms = ctx.frameUniforms;
      this.#boundDepthView = ctx.depthView;
    }

    if (shared && sharedPipe) {
      applySharedColorViewport(shared.encoder, targetW, targetH, ctx.width, ctx.height);
      shared.encoder.setPipeline(sharedPipe);
      shared.encoder.setBindGroup(0, this.#bindGroup);
      shared.encoder.draw(4, instances);
      this.lastInstanceCount = instances;
      this.lastCoalesced = true;
      this.lastActive = true;
      this.lastSeededMode = usingSeeded;
      this.lastUsedF16 = this.#usingF16;
      this.lastSkipReason = 'ok';
      return;
    }

    if (!ctx.colorView || !ctx.encoder) {
      this.lastSkipReason = 'uninitialized';
      return;
    }

    let rp: GPURenderPassEncoder | null = null;
    try {
      this.#colorAttachment.view = ctx.colorView;
      rp = ctx.encoder.beginRenderPass(this.#passDesc);
      applySharedColorViewport(rp, targetW, targetH, ctx.width, ctx.height);
      rp.setPipeline(pipeline);
      rp.setBindGroup(0, this.#bindGroup);
      rp.draw(4, instances);
    } finally {
      try {
        rp?.end();
      } finally {
        this.#colorAttachment.view = undefined as unknown as GPUTextureView;
      }
    }
    this.lastInstanceCount = instances;
    this.lastActive = true;
    this.lastSeededMode = usingSeeded;
    this.lastUsedF16 = this.#usingF16;
    this.lastSkipReason = 'ok';
  }

  destroy(): void {
    const uniformBuffer = this.#uniformBuffer;
    const storageBuffer = this.#storageBuffer;
    this.#initToken++;
    this.#uniformBuffer = null;
    this.#storageBuffer = null;
    this.#pipeline = null;
    this.#readOnlyDepthPipeline = null;
    this.#layout = null;
    this.#bindGroup = null;
    this.#boundFrameUniforms = null;
    this.#boundDepthView = null;
    this.#colorAttachment.view = undefined as unknown as GPUTextureView;
    this.#usingF16 = false;
    this.#packOpts.ring = null;
    this.#device = null;
    this.lastInstanceCount = 0;
    this.lastCoalesced = false;
    this.lastActive = false;
    this.lastSeededMode = false;
    this.lastSunVisible = 0;
    this.lastUsedF16 = false;
    this.lastSkipReason = 'uninitialized';
    safeDestroy(uniformBuffer);
    safeDestroy(storageBuffer);
  }
}

const createThermalPlumesPass: RenderPassFactory = () => new ThermalPlumesPass();
export default createThermalPlumesPass;
