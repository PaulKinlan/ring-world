// Electric-blue twilight noctilucent mesospheric clouds render pass
// (`?flags=noctilucent`, order 266). Auto-discovered by `packages/render/src/frame/passes.ts`.
// Uses hardware early-Z (`depthCompare: 'equal'` on 0.0 reversed-Z sky, `depthReadOnly: true`)
// and coalesces directly into `ctx.sharedColorPass` with zero extra passes, textures, or
// per-frame heap allocations. Fast-skips bright daylight, deep night, airless worlds, and
// enclosed Option A O'Neill cylinders with 0 GPU writes/draws.
import type { FrameContext, RenderPass, RenderPassFactory, RingSpec } from '@arcward/core';
import { applySharedColorViewport, type HifiFrameContext } from '../frame/hifi-hooks.ts';
import { SCENE_COLOR_FORMAT, SCENE_DEPTH_FORMAT } from '../frame/targets.ts';
import {
  createNoctilucentPackScratch,
  NOCTILUCENT_FLAG,
  NOCTILUCENT_PASS_ORDER,
  NOCTILUCENT_UNIFORM_BYTES,
  NOCTILUCENT_UNIFORM_FLOATS,
  type NoctilucentDebugOverride,
  type NoctilucentSkipReason,
  packNoctilucentUniformsInto,
} from './model.ts';
import noctilucentWgsl from './noctilucent.wgsl?raw';

// Standard WebGPU bitflags so Node unit tests run without DOM/WebGPU globals.
const GPU_STAGE_VERTEX = 0x1;
const GPU_STAGE_FRAGMENT = 0x2;
const GPU_USAGE_COPY_DST = 0x08;
const GPU_USAGE_UNIFORM = 0x40;

function safeDestroy(resource: { destroy(): void } | null | undefined): void {
  try {
    resource?.destroy();
  } catch {
    // Ignore device-lost / double-destroy errors during teardown.
  }
}

export const flag = NOCTILUCENT_FLAG;
export { NOCTILUCENT_PASS_ORDER };
export const NOCTILUCENT_VERTEX_COUNT = 6;

/** Builds the noctilucent WGSL module, optionally enabling hardware `shader-f16` (`enable f16;`). */
export function buildNoctilucentShaderWgsl(useF16 = false): string {
  if (!useF16) return noctilucentWgsl;
  const specialized = noctilucentWgsl
    .replaceAll('alias nhf = f32;', 'alias nhf = f16;')
    .replaceAll('alias nhvec2 = vec2<f32>;', 'alias nhvec2 = vec2<f16>;')
    .replaceAll('alias nhvec3 = vec3<f32>;', 'alias nhvec3 = vec3<f16>;');
  return `enable f16;\n${specialized}`;
}

export const NOCTILUCENT_SHADER_WGSL = buildNoctilucentShaderWgsl(false);

export interface NoctilucentPassOptions {
  readonly reducedMotion?: boolean;
}

export class NoctilucentPass implements RenderPass {
  readonly name = 'noctilucent';
  readonly order = NOCTILUCENT_PASS_ORDER;

  #initToken = 0;
  #destroyed = false;
  #device: GPUDevice | null = null;
  #twilightPipeline: GPURenderPipeline | null = null;
  #eclipsePipeline: GPURenderPipeline | null = null;
  #usesF16 = false;
  #uniformBuffer: GPUBuffer | null = null;
  #bindGroup: GPUBindGroup | null = null;
  #ring: RingSpec | null = null;

  #active = true;
  #reducedMotion: boolean;
  #override: NoctilucentDebugOverride | null = null;

  // Pre-allocated CPU scratch (zero per-frame heap allocations).
  readonly #packScratch = createNoctilucentPackScratch();
  readonly #uniforms = new Float32Array(NOCTILUCENT_UNIFORM_FLOATS);
  readonly #color: GPURenderPassColorAttachment = {
    view: undefined as unknown as GPUTextureView,
    loadOp: 'load',
    storeOp: 'store',
  };
  readonly #depth: GPURenderPassDepthStencilAttachment = {
    view: undefined as unknown as GPUTextureView,
    depthReadOnly: true,
  };
  readonly #passDesc: GPURenderPassDescriptor;

  lastDrawCalls = 0;
  lastCoalesced = false;
  lastIntensity = 0;
  lastSkipReason: NoctilucentSkipReason = 'uninitialized';

  constructor(opts: NoctilucentPassOptions = {}) {
    this.#reducedMotion = Boolean(opts.reducedMotion);
    this.#passDesc = {
      label: 'noctilucent',
      colorAttachments: [this.#color],
      depthStencilAttachment: this.#depth,
    };
  }

  get active(): boolean {
    return this.#active;
  }

  get reducedMotion(): boolean {
    return this.#reducedMotion;
  }

  get usesF16(): boolean {
    return this.#usesF16;
  }

  setActive(active: boolean): void {
    this.#active = Boolean(active);
  }

  setReducedMotion(reduced: boolean): void {
    this.#reducedMotion = Boolean(reduced);
  }

  setDebugOverride(override: NoctilucentDebugOverride | null): void {
    this.#override = override;
  }

  async init(device: GPUDevice, ring: RingSpec): Promise<void> {
    this.destroy();
    this.#destroyed = false;
    const token = ++this.#initToken;
    this.#ring = ring;

    const usesF16 = Boolean(device.features?.has?.('shader-f16'));
    const module = device.createShaderModule({
      label: 'noctilucent',
      code: buildNoctilucentShaderWgsl(usesF16),
    });
    const layout = device.createBindGroupLayout({
      label: 'noctilucent',
      entries: [
        {
          binding: 0,
          visibility: GPU_STAGE_VERTEX | GPU_STAGE_FRAGMENT,
          buffer: { type: 'uniform' },
        },
      ],
    });
    const pipelineLayout = device.createPipelineLayout({ bindGroupLayouts: [layout] });
    const makePipeline = (eclipseMode: boolean): Promise<GPURenderPipeline> => {
      const desc: GPURenderPipelineDescriptor = {
        label: eclipseMode ? 'noctilucent (eclipse)' : 'noctilucent',
        layout: pipelineLayout,
        vertex: { module, entryPoint: 'vs' },
        fragment: {
          module,
          entryPoint: 'fs',
          constants: { NLC_ECLIPSE_MODE: eclipseMode ? 1 : 0 },
          targets: [
            {
              format: SCENE_COLOR_FORMAT,
              blend: {
                color: { srcFactor: 'one', dstFactor: 'one', operation: 'add' },
                alpha: { srcFactor: 'zero', dstFactor: 'one', operation: 'add' },
              },
            },
          ],
        },
        primitive: { topology: 'triangle-list', cullMode: 'none' },
        depthStencil: {
          format: SCENE_DEPTH_FORMAT,
          depthWriteEnabled: false,
          depthCompare: 'equal',
        },
      };
      return typeof device.createRenderPipelineAsync === 'function'
        ? device.createRenderPipelineAsync(desc)
        : Promise.resolve(device.createRenderPipeline(desc));
    };

    const [twilightPipeline, eclipsePipeline] = await Promise.all([
      makePipeline(false),
      makePipeline(true),
    ]);
    if (this.#destroyed || this.#initToken !== token) return;

    let uniformBuffer: GPUBuffer | null = null;
    try {
      uniformBuffer = device.createBuffer({
        label: 'noctilucent-uniforms',
        size: NOCTILUCENT_UNIFORM_BYTES,
        usage: GPU_USAGE_UNIFORM | GPU_USAGE_COPY_DST,
      });
      const bindGroup = device.createBindGroup({
        label: 'noctilucent',
        layout,
        entries: [{ binding: 0, resource: { buffer: uniformBuffer } }],
      });
      if (this.#destroyed || this.#initToken !== token) {
        safeDestroy(uniformBuffer);
        return;
      }
      this.#device = device;
      this.#twilightPipeline = twilightPipeline;
      this.#eclipsePipeline = eclipsePipeline;
      this.#usesF16 = usesF16;
      this.#uniformBuffer = uniformBuffer;
      this.#bindGroup = bindGroup;
    } catch (err) {
      safeDestroy(uniformBuffer);
      this.destroy();
      throw err;
    }
  }

  setRing(ring: RingSpec): void {
    this.#ring = ring;
  }

  encode(ctx: FrameContext): void {
    this.lastDrawCalls = 0;
    this.lastCoalesced = false;
    this.lastIntensity = 0;

    const device = this.#device;
    const twilightPipeline = this.#twilightPipeline;
    const eclipsePipeline = this.#eclipsePipeline;
    const uniformBuffer = this.#uniformBuffer;
    const bindGroup = this.#bindGroup;
    const ring = this.#ring;
    if (
      this.#destroyed ||
      !device ||
      !twilightPipeline ||
      !eclipsePipeline ||
      !uniformBuffer ||
      !bindGroup ||
      !ring ||
      !ctx?.view ||
      !ctx.colorView ||
      !ctx.depthView ||
      !ctx.encoder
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

    const packed = packNoctilucentUniformsInto(
      this.#uniforms,
      ring,
      ctx.view,
      w,
      h,
      ctx.timeS,
      this.#reducedMotion,
      this.#packScratch,
      this.#override,
    );
    if (packed.skip) {
      this.lastSkipReason = packed.reason;
      return;
    }

    const pipeline = packed.eclipseMode ? eclipsePipeline : twilightPipeline;
    device.queue.writeBuffer(uniformBuffer, 0, this.#uniforms);

    const shared = (ctx as HifiFrameContext).sharedColorPass;
    if (shared?.hasDepth) {
      applySharedColorViewport(shared.encoder, w, h);
      shared.encoder.setPipeline(pipeline);
      shared.encoder.setBindGroup(0, bindGroup);
      shared.encoder.draw(NOCTILUCENT_VERTEX_COUNT);
      this.lastDrawCalls = 1;
      this.lastCoalesced = true;
      this.lastIntensity = packed.intensity;
      this.lastSkipReason = 'ok';
      return;
    }

    let rp: GPURenderPassEncoder | null = null;
    try {
      this.#color.view = ctx.colorView;
      this.#depth.view = ctx.depthView;
      rp = ctx.encoder.beginRenderPass(this.#passDesc);
      applySharedColorViewport(rp, w, h);
      rp.setPipeline(pipeline);
      rp.setBindGroup(0, bindGroup);
      rp.draw(NOCTILUCENT_VERTEX_COUNT);
    } finally {
      try {
        rp?.end();
      } finally {
        this.#color.view = undefined as unknown as GPUTextureView;
        this.#depth.view = undefined as unknown as GPUTextureView;
      }
    }

    this.lastDrawCalls = 1;
    this.lastIntensity = packed.intensity;
    this.lastSkipReason = 'ok';
  }

  destroy(): void {
    const uniformBuffer = this.#uniformBuffer;
    this.#destroyed = true;
    this.#initToken++;
    this.#uniformBuffer = null;
    this.#twilightPipeline = null;
    this.#eclipsePipeline = null;
    this.#usesF16 = false;
    this.#bindGroup = null;
    this.#color.view = undefined as unknown as GPUTextureView;
    this.#depth.view = undefined as unknown as GPUTextureView;
    this.#device = null;
    this.lastDrawCalls = 0;
    this.lastCoalesced = false;
    this.lastIntensity = 0;
    this.lastSkipReason = 'uninitialized';
    safeDestroy(uniformBuffer);
  }
}

const createNoctilucentPass: RenderPassFactory = () => new NoctilucentPass();
export default createNoctilucentPass;
