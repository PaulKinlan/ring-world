// High-Altitude Aviator's Subsun Specular Ice-Plate Mirror Reflection render pass
// (`?flags=subsun-glint`, order 377 = PASS_ORDER.clouds + 67).
// Auto-discovered by `packages/render/src/frame/passes.ts`.
// Coalesces cleanly into depthless and `hasReadOnlyDepth` `ctx.sharedColorPass` via
// `createSharedColorPipelines`/`resolveSharedColorPipeline` with HiFi-TAA dynres-safe
// `applySharedColorViewport`, enables `shader-f16` automatically with `f32` fallback,
// allocates zero objects in `encode()`, draws a tight projected quad (`draw(6)`) around
// the mirrored subsun `(sunDir.x, sunDir.y, -sunDir.z)`, and fast-skips `disabled`,
// `zero-viewport`, `cylinder`, `wrecked`, `vacuum`, `low-altitude` (`< 350 m`), `night`,
// `high-sun`, and `away-from-subsun` frames with 0 GPU writes/draws.
import type { FrameContext, RenderPass, RenderPassFactory, RingSpec } from '@arcward/core';
import {
  applySharedColorViewport,
  type HifiFrameContext,
  resolveSharedColorPipeline,
} from '../frame/hifi-hooks.ts';
import { SCENE_COLOR_FORMAT, SCENE_DEPTH_FORMAT } from '../frame/targets.ts';
import { composeWgsl } from '../wgsl/index.ts';
import {
  createSubsunGlintPackScratch,
  packSubsunGlintUniformsInto,
  SUBSUN_GLINT_FLAG,
  SUBSUN_GLINT_PASS_ORDER,
  SUBSUN_GLINT_UNIFORM_BYTES,
  SUBSUN_GLINT_UNIFORM_FLOATS,
  type SubsunGlintDebugOverride,
  type SubsunGlintPackResult,
  type SubsunGlintSkipReason,
} from './model.ts';
import subsunGlintBodyWgsl from './subsun-glint.wgsl?raw';

// Standard WebGPU bitflags so Node unit tests run without DOM/WebGPU globals.
const GPU_STAGE_VERTEX = 0x1;
const GPU_STAGE_FRAGMENT = 0x2;
const GPU_USAGE_COPY_DST = 0x08;
const GPU_USAGE_UNIFORM = 0x40;

const SG_F32_ALIASES = 'alias sgf16 = f32;\nalias sgvec3 = vec3<f32>;';
const SG_F16_ALIASES = 'enable f16;\nalias sgf16 = f16;\nalias sgvec3 = vec3<f16>;';

function safeDestroy(resource: { destroy(): void } | null | undefined): void {
  try {
    resource?.destroy();
  } catch {
    // Ignore device-lost / double-destroy errors during teardown.
  }
}

/** Composes `SubsunGlintPass` WGSL, enabling `shader-f16` when supported by the adapter. */
export function buildSubsunGlintShaderWgsl(useF16 = false): string {
  return composeWgsl(useF16 ? SG_F16_ALIASES : SG_F32_ALIASES, subsunGlintBodyWgsl);
}

/** Auto-discovery flag for `packages/render/src/frame/passes.ts`. */
export const flag = SUBSUN_GLINT_FLAG;
export { SUBSUN_GLINT_PASS_ORDER };
export const SUBSUN_GLINT_SHADER_WGSL = buildSubsunGlintShaderWgsl(false);
/** 16-gon projected cone-cap mesh (`16 * 3 = 48` vertices) enclosing the 16.6 deg subsun cone. */
export const SUBSUN_GLINT_VERTEX_COUNT = 48;

export interface SubsunGlintPassOptions {
  readonly active?: boolean;
  readonly reducedMotion?: boolean;
}

export class SubsunGlintPass implements RenderPass {
  readonly name = 'subsun-glint';
  readonly order = SUBSUN_GLINT_PASS_ORDER;

  #initToken = 0;
  #device: GPUDevice | null = null;
  #pipeline: GPURenderPipeline | null = null;
  #readOnlyDepthPipeline: GPURenderPipeline | null = null;
  #layout: GPUBindGroupLayout | null = null;
  #uniformBuffer: GPUBuffer | null = null;
  #bindGroup: GPUBindGroup | null = null;
  #boundDepthView: GPUTextureView | null = null;
  #ring: RingSpec | null = null;
  #usedF16 = false;

  #active: boolean;
  #reducedMotion: boolean;
  #override: SubsunGlintDebugOverride | null = null;

  readonly #packScratch = createSubsunGlintPackScratch();
  readonly #packResult: SubsunGlintPackResult = {
    skip: true,
    reason: 'uninitialized',
    strength: 0,
    sunElevRad: 0,
    dotSubSun: -1,
  };
  readonly #uniforms = new Float32Array(SUBSUN_GLINT_UNIFORM_FLOATS);
  readonly #color: GPURenderPassColorAttachment = {
    view: undefined as unknown as GPUTextureView,
    loadOp: 'load',
    storeOp: 'store',
  };
  readonly #passDesc: GPURenderPassDescriptor;

  lastDrawCalls = 0;
  lastCoalesced = false;
  lastStrength = 0;
  lastSunElevRad = 0;
  lastSkipReason: SubsunGlintSkipReason = 'uninitialized';

  constructor(opts: SubsunGlintPassOptions = {}) {
    this.#active = opts.active ?? true;
    this.#reducedMotion = Boolean(opts.reducedMotion);
    this.#passDesc = {
      label: 'subsun-glint',
      colorAttachments: [this.#color],
    };
  }

  get active(): boolean {
    return this.#active;
  }

  get reducedMotion(): boolean {
    return this.#reducedMotion;
  }

  get usedF16(): boolean {
    return this.#usedF16;
  }

  setActive(active: boolean): void {
    this.#active = Boolean(active);
  }

  setReducedMotion(reduced: boolean): void {
    this.#reducedMotion = Boolean(reduced);
  }

  setDebugOverride(override: SubsunGlintDebugOverride | null): void {
    this.#override = override;
  }

  async init(device: GPUDevice, ring: RingSpec): Promise<void> {
    this.destroy();
    const token = ++this.#initToken;
    this.#ring = ring;

    const useF16 = Boolean(device.features?.has?.('shader-f16'));
    const module = device.createShaderModule({
      label: useF16 ? 'subsun-glint-f16' : 'subsun-glint-f32',
      code: buildSubsunGlintShaderWgsl(useF16),
    });

    const layout = device.createBindGroupLayout({
      label: 'subsun-glint',
      entries: [
        {
          binding: 0,
          visibility: GPU_STAGE_VERTEX | GPU_STAGE_FRAGMENT,
          buffer: { type: 'uniform' },
        },
        {
          binding: 1,
          visibility: GPU_STAGE_VERTEX | GPU_STAGE_FRAGMENT,
          texture: { sampleType: 'depth' },
        },
      ],
    });

    const pipelineLayout = device.createPipelineLayout({ bindGroupLayouts: [layout] });
    const targets: GPUColorTargetState[] = [
      {
        format: SCENE_COLOR_FORMAT,
        blend: {
          color: { srcFactor: 'one', dstFactor: 'one', operation: 'add' },
          alpha: { srcFactor: 'zero', dstFactor: 'one', operation: 'add' },
        },
      },
    ];
    const depthlessDesc: GPURenderPipelineDescriptor = {
      label: 'subsun-glint',
      layout: pipelineLayout,
      vertex: { module, entryPoint: 'vs', constants: { SG_HW_DEPTH: 0 } },
      fragment: {
        module,
        entryPoint: 'fs',
        constants: { SG_HW_DEPTH: 0 },
        targets,
      },
      primitive: { topology: 'triangle-list', cullMode: 'none' },
    };
    const roDepthDesc: GPURenderPipelineDescriptor = {
      label: 'subsun-glint (ro-depth)',
      layout: pipelineLayout,
      vertex: { module, entryPoint: 'vs', constants: { SG_HW_DEPTH: 1 } },
      fragment: {
        module,
        entryPoint: 'fs',
        constants: { SG_HW_DEPTH: 1 },
        targets,
      },
      primitive: { topology: 'triangle-list', cullMode: 'none' },
      depthStencil: {
        format: SCENE_DEPTH_FORMAT,
        depthWriteEnabled: false,
        depthCompare: 'greater',
      },
    };

    const depthlessPipe =
      typeof device.createRenderPipelineAsync === 'function'
        ? await device.createRenderPipelineAsync(depthlessDesc)
        : device.createRenderPipeline(depthlessDesc);
    if (this.#initToken !== token) return;
    const readOnlyDepthPipe =
      typeof device.createRenderPipelineAsync === 'function'
        ? await device.createRenderPipelineAsync(roDepthDesc)
        : device.createRenderPipeline(roDepthDesc);
    if (this.#initToken !== token) return;

    let uniformBuffer: GPUBuffer | null = null;
    try {
      uniformBuffer = device.createBuffer({
        label: 'subsun-glint-uniforms',
        size: SUBSUN_GLINT_UNIFORM_BYTES,
        usage: GPU_USAGE_UNIFORM | GPU_USAGE_COPY_DST,
      });
    } catch (err) {
      safeDestroy(uniformBuffer);
      this.destroy();
      throw err;
    }

    if (this.#initToken !== token) {
      safeDestroy(uniformBuffer);
      return;
    }

    this.#device = device;
    this.#layout = layout;
    this.#uniformBuffer = uniformBuffer;
    this.#pipeline = depthlessPipe;
    this.#readOnlyDepthPipeline = readOnlyDepthPipe;
    this.#usedF16 = useF16;
    this.lastSkipReason = 'ok';
  }

  setRing(ring: RingSpec): void {
    this.#ring = ring;
  }

  encode(ctx: FrameContext): void {
    this.lastDrawCalls = 0;
    this.lastCoalesced = false;
    this.lastStrength = 0;
    this.lastSunElevRad = 0;

    const device = this.#device;
    const pipeline = this.#pipeline;
    const uniformBuffer = this.#uniformBuffer;
    const ring = (ctx as { ring?: RingSpec }).ring ?? this.#ring;
    if (
      !device ||
      !pipeline ||
      !uniformBuffer ||
      !ring ||
      !ctx?.view ||
      !ctx.colorView ||
      !ctx.depthView ||
      !ctx.encoder
    ) {
      this.lastSkipReason = 'uninitialized';
      return;
    }

    const hifi = ctx as HifiFrameContext;
    const targets = hifi.targets;
    const targetW = targets?.internalWidth;
    const targetH = targets?.internalHeight;
    const rawW =
      targetW !== undefined && Number.isFinite(targetW) && targetW >= 1 ? targetW : ctx.width;
    const rawH =
      targetH !== undefined && Number.isFinite(targetH) && targetH >= 1 ? targetH : ctx.height;
    const w = Number.isFinite(rawW) && rawW >= 1 ? Math.floor(rawW) : 0;
    const h = Number.isFinite(rawH) && rawH >= 1 ? Math.floor(rawH) : 0;

    const packed = packSubsunGlintUniformsInto(
      this.#uniforms,
      ring,
      ctx.view,
      w,
      h,
      ctx.timeS,
      this.#active,
      this.#reducedMotion,
      this.#packScratch,
      this.#override,
      this.#packResult,
    );
    this.lastSunElevRad = packed.sunElevRad;
    if (packed.skip) {
      this.lastSkipReason = packed.reason;
      return;
    }

    device.queue.writeBuffer(uniformBuffer, 0, this.#uniforms);

    if (!this.#bindGroup || this.#boundDepthView !== ctx.depthView) {
      const layout = this.#layout;
      if (!layout) return;
      this.#bindGroup = device.createBindGroup({
        label: 'subsun-glint',
        layout,
        entries: [
          { binding: 0, resource: { buffer: uniformBuffer } },
          { binding: 1, resource: ctx.depthView },
        ],
      });
      this.#boundDepthView = ctx.depthView;
    }

    const shared = hifi.sharedColorPass;
    const sharedPipe = resolveSharedColorPipeline(shared, pipeline, this.#readOnlyDepthPipeline);
    if (shared && sharedPipe) {
      applySharedColorViewport(shared.encoder, targetW, targetH, ctx.width, ctx.height);
      shared.encoder.setPipeline(sharedPipe);
      shared.encoder.setBindGroup(0, this.#bindGroup);
      shared.encoder.draw(SUBSUN_GLINT_VERTEX_COUNT);
      this.lastDrawCalls = 1;
      this.lastCoalesced = true;
      this.lastStrength = packed.strength;
      this.lastSkipReason = 'ok';
      return;
    }

    if (typeof ctx.encoder.beginRenderPass !== 'function') {
      this.lastSkipReason = 'uninitialized';
      return;
    }

    let rp: GPURenderPassEncoder | null = null;
    try {
      this.#color.view = ctx.colorView;
      rp = ctx.encoder.beginRenderPass(this.#passDesc);
      applySharedColorViewport(rp, targetW, targetH, ctx.width, ctx.height);
      rp.setPipeline(pipeline);
      rp.setBindGroup(0, this.#bindGroup);
      rp.draw(SUBSUN_GLINT_VERTEX_COUNT);
    } finally {
      try {
        rp?.end();
      } finally {
        this.#color.view = undefined as unknown as GPUTextureView;
      }
    }

    this.lastDrawCalls = 1;
    this.lastStrength = packed.strength;
    this.lastSkipReason = 'ok';
  }

  destroy(): void {
    const uniformBuffer = this.#uniformBuffer;
    this.#initToken++;
    this.#uniformBuffer = null;
    this.#pipeline = null;
    this.#readOnlyDepthPipeline = null;
    this.#layout = null;
    this.#bindGroup = null;
    this.#boundDepthView = null;
    this.#color.view = undefined as unknown as GPUTextureView;
    this.#device = null;
    this.#ring = null;
    this.#usedF16 = false;
    this.lastDrawCalls = 0;
    this.lastCoalesced = false;
    this.lastStrength = 0;
    this.lastSunElevRad = 0;
    this.lastSkipReason = 'uninitialized';
    safeDestroy(uniformBuffer);
  }
}

const createSubsunGlintPass: RenderPassFactory = () => new SubsunGlintPass();
export default createSubsunGlintPass;
