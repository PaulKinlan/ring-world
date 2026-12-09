// Auto-discovered star-centered whole-ring reveal pass (`?flags=system-space`, order 335, #1394).
// Zero per-frame allocations inside `encode()`, dual-pipeline coalescing into `sharedColorPass`
// regardless of `hasDepth`, and zero-draw fast-skip when surface exploring.
import type { FrameContext, RenderPass, RenderPassFactory, RingSpec } from '@arcward/core';
import type { HifiFrameContext } from '../frame/hifi-hooks.ts';
import { SCENE_COLOR_FORMAT, SCENE_DEPTH_FORMAT } from '../frame/targets.ts';
import { buildSystemSpaceUniformsInto } from './scene.ts';
import systemSpaceBodyWgsl from './system-space.wgsl?raw';
import {
  SYSTEM_SPACE_FLAG,
  SYSTEM_SPACE_PASS_ORDER,
  SYSTEM_SPACE_UNIFORM_BYTES,
  SYSTEM_SPACE_UNIFORM_FLOATS,
  type SystemSpacePassStats,
  type SystemSpaceSnapshot,
} from './types.ts';

/** Feature flag gating whole-ring system-space reveal (`?flags=system-space`). */
export const flag = SYSTEM_SPACE_FLAG;

export const SYSTEM_SPACE_SHADER_WGSL = systemSpaceBodyWgsl;

const ALPHA_BLEND: GPUBlendState = {
  color: { srcFactor: 'src-alpha', dstFactor: 'one-minus-src-alpha', operation: 'add' },
  alpha: { srcFactor: 'one', dstFactor: 'one-minus-src-alpha', operation: 'add' },
};

export class SystemSpacePass implements RenderPass {
  readonly name = 'system-space';
  readonly order = SYSTEM_SPACE_PASS_ORDER;

  readonly stats: SystemSpacePassStats = {
    lastActive: false,
    lastDrawCalls: 0,
    lastCoalesced: false,
    lastBindGroupRebuilds: 0,
  };

  #initToken = 0;
  #destroyed = false;
  #device: GPUDevice | null = null;
  #ring: RingSpec | null = null;
  #pipelineColorOnly: GPURenderPipeline | null = null;
  #pipelineWithDepth: GPURenderPipeline | null = null;
  #uniformBuffer: GPUBuffer | null = null;
  #bindGroup: GPUBindGroup | null = null;

  #snapshot: SystemSpaceSnapshot | null = null;
  #reducedMotion = false;
  readonly #uniformData = new Float32Array(SYSTEM_SPACE_UNIFORM_FLOATS);

  readonly #colorAttachment: GPURenderPassColorAttachment = {
    view: undefined as unknown as GPUTextureView,
    loadOp: 'load',
    storeOp: 'store',
  };
  readonly #passDesc: GPURenderPassDescriptor = {
    label: 'system-space',
    colorAttachments: [this.#colorAttachment],
  };

  setSystemState(snapshot: SystemSpaceSnapshot | null): void {
    this.#snapshot = snapshot ?? null;
  }

  setReducedMotion(reduced: boolean): void {
    this.#reducedMotion = Boolean(reduced);
  }

  async init(device: GPUDevice, ring: RingSpec): Promise<void> {
    this.destroy();
    const token = ++this.#initToken;
    this.#destroyed = false;
    this.#ring = ring;

    let uniformBuffer: GPUBuffer | null = null;
    try {
      const mod = device.createShaderModule({
        label: 'system-space',
        code: systemSpaceBodyWgsl,
      });

      const layout = device.createBindGroupLayout({
        label: 'system-space',
        entries: [
          {
            binding: 0,
            visibility: GPUShaderStage.VERTEX | GPUShaderStage.FRAGMENT,
            buffer: { type: 'uniform' },
          },
        ],
      });
      const pipelineLayout = device.createPipelineLayout({
        label: 'system-space',
        bindGroupLayouts: [layout],
      });

      const colorDesc: GPURenderPipelineDescriptor = {
        label: 'system-space-color',
        layout: pipelineLayout,
        vertex: { module: mod, entryPoint: 'vs' },
        fragment: {
          module: mod,
          entryPoint: 'fs',
          targets: [{ format: SCENE_COLOR_FORMAT, blend: ALPHA_BLEND }],
        },
        primitive: { topology: 'triangle-list' },
      };
      const depthDesc: GPURenderPipelineDescriptor = {
        label: 'system-space-depth',
        layout: pipelineLayout,
        vertex: { module: mod, entryPoint: 'vs' },
        fragment: {
          module: mod,
          entryPoint: 'fs',
          targets: [{ format: SCENE_COLOR_FORMAT, blend: ALPHA_BLEND }],
        },
        depthStencil: {
          format: SCENE_DEPTH_FORMAT,
          depthWriteEnabled: false,
          depthCompare: 'always',
        },
        primitive: { topology: 'triangle-list' },
      };

      const [pipelineColorOnly, pipelineWithDepth] =
        typeof device.createRenderPipelineAsync === 'function'
          ? await Promise.all([
              device.createRenderPipelineAsync(colorDesc),
              device.createRenderPipelineAsync(depthDesc),
            ])
          : [device.createRenderPipeline(colorDesc), device.createRenderPipeline(depthDesc)];

      if (this.#initToken !== token || this.#destroyed) {
        return;
      }

      uniformBuffer = device.createBuffer({
        label: 'system-space-uniforms',
        size: SYSTEM_SPACE_UNIFORM_BYTES,
        usage: GPUBufferUsage.UNIFORM | GPUBufferUsage.COPY_DST,
      });

      const bindGroup = device.createBindGroup({
        label: 'system-space',
        layout,
        entries: [{ binding: 0, resource: { buffer: uniformBuffer } }],
      });

      this.#device = device;
      this.#pipelineColorOnly = pipelineColorOnly;
      this.#pipelineWithDepth = pipelineWithDepth;
      this.#uniformBuffer = uniformBuffer;
      this.#bindGroup = bindGroup;
      this.stats.lastBindGroupRebuilds++;
    } catch (err) {
      try {
        uniformBuffer?.destroy();
      } catch {}
      throw err;
    }
  }

  setRing(ring: RingSpec): void {
    this.#ring = ring;
  }

  encode(ctx: FrameContext): void {
    this.stats.lastActive = false;
    this.stats.lastDrawCalls = 0;
    this.stats.lastCoalesced = false;

    if (
      this.#destroyed ||
      !this.#device ||
      !this.#pipelineColorOnly ||
      !this.#pipelineWithDepth ||
      !this.#uniformBuffer ||
      !this.#bindGroup ||
      !this.#ring
    ) {
      return;
    }

    if (
      !Number.isFinite(ctx.width) ||
      !Number.isFinite(ctx.height) ||
      ctx.width < 1 ||
      ctx.height < 1
    ) {
      return;
    }

    const active = buildSystemSpaceUniformsInto(
      this.#ring,
      ctx.view,
      ctx.width,
      ctx.height,
      this.#snapshot,
      this.#reducedMotion,
      this.#uniformData,
    );
    if (!active) return;

    this.#device.queue.writeBuffer(
      this.#uniformBuffer,
      0,
      this.#uniformData.buffer,
      this.#uniformData.byteOffset,
      SYSTEM_SPACE_UNIFORM_BYTES,
    );

    const hifi = ctx as HifiFrameContext;
    const shared = hifi.sharedColorPass;
    let pass: GPURenderPassEncoder | null = null;
    try {
      let pipeline: GPURenderPipeline;
      if (shared) {
        pass = shared.encoder;
        pipeline = shared.hasDepth ? this.#pipelineWithDepth : this.#pipelineColorOnly;
        this.stats.lastCoalesced = true;
      } else {
        this.#colorAttachment.view = ctx.colorView;
        pass = ctx.encoder.beginRenderPass(this.#passDesc);
        pipeline = this.#pipelineColorOnly;
      }

      pass.setPipeline(pipeline);
      pass.setBindGroup(0, this.#bindGroup);
      if (shared) {
        const targetW = hifi.targets?.internalWidth;
        const targetH = hifi.targets?.internalHeight;
        const rawW =
          targetW !== undefined && Number.isFinite(targetW) && targetW >= 1 ? targetW : ctx.width;
        const rawH =
          targetH !== undefined && Number.isFinite(targetH) && targetH >= 1 ? targetH : ctx.height;
        const vpW = Number.isFinite(rawW) && rawW >= 1 ? Math.floor(rawW) : 0;
        const vpH = Number.isFinite(rawH) && rawH >= 1 ? Math.floor(rawH) : 0;
        if (vpW > 0 && vpH > 0) {
          if (typeof pass.setViewport === 'function') {
            pass.setViewport(0, 0, vpW, vpH, 0, 1);
          }
          if (typeof pass.setScissorRect === 'function') {
            pass.setScissorRect(0, 0, vpW, vpH);
          }
        }
      }
      pass.draw(3);
    } finally {
      if (!shared) {
        try {
          pass?.end();
        } finally {
          this.#colorAttachment.view = undefined as unknown as GPUTextureView;
        }
      }
    }

    this.stats.lastActive = true;
    this.stats.lastDrawCalls = 1;
  }

  destroy(): void {
    this.#initToken++;
    this.#destroyed = true;
    this.#colorAttachment.view = undefined as unknown as GPUTextureView;
    try {
      this.#uniformBuffer?.destroy();
    } catch {}
    this.#uniformBuffer = null;
    this.#bindGroup = null;
    this.#pipelineColorOnly = null;
    this.#pipelineWithDepth = null;
    this.#device = null;
  }
}

const createSystemSpacePass: RenderPassFactory = () => new SystemSpacePass();

export default createSystemSpacePass;
