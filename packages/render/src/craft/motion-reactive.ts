// Craft cockpit zero-motion (`motion`, rg16float) and dynamic FX reactive mask
// (`reactiveView`, r8unorm) render pass encoder (#6280).
// Compiles pipelines lazily so unmounted, stationary, and off-reactive default frames pay
// zero extra GPU pipeline or bandwidth cost while keeping sharedColorPass coalesced.
import { type CraftTier, RENDER_TARGETS } from '@arcward/core';
import { REACTIVE_MAX_BLEND, resolveLazyRenderPipeline } from '../frame/camera-motion.ts';
import { applySharedColorViewport } from '../frame/hifi-hooks.ts';
import { SCENE_COLOR_FORMAT } from '../frame/targets.ts';

const GPU_STAGE_VERTEX = typeof GPUShaderStage !== 'undefined' ? GPUShaderStage.VERTEX : 0x1;
const GPU_STAGE_FRAGMENT = typeof GPUShaderStage !== 'undefined' ? GPUShaderStage.FRAGMENT : 0x2;

export const CRAFT_TARGETS: GPUColorTargetState[] = [
  {
    format: SCENE_COLOR_FORMAT,
    blend: {
      color: { srcFactor: 'src-alpha', dstFactor: 'one-minus-src-alpha', operation: 'add' },
      alpha: { srcFactor: 'one', dstFactor: 'one-minus-src-alpha', operation: 'add' },
    },
  },
];

export function craftTierMaskBit(tier: CraftTier): number {
  switch (tier) {
    case 'suit':
      return 1;
    case 'flycycle':
      return 2;
    case 'ship':
      return 4;
    default:
      return 0;
  }
}

export function createCraftBindGroupLayout(device: GPUDevice): GPUBindGroupLayout {
  return device.createBindGroupLayout({
    label: 'craft',
    entries: [
      {
        binding: 0,
        visibility: GPU_STAGE_VERTEX | GPU_STAGE_FRAGMENT,
        buffer: { type: 'uniform' },
      },
      {
        binding: 1,
        visibility: GPU_STAGE_VERTEX | GPU_STAGE_FRAGMENT,
        buffer: { type: 'uniform' },
      },
      { binding: 2, visibility: GPU_STAGE_VERTEX, buffer: { type: 'read-only-storage' } },
    ],
  });
}

const MOTION_TARGETS: GPUColorTargetState[] = [{ format: RENDER_TARGETS.motion.format }];
const REACTIVE_TARGETS: GPUColorTargetState[] = [{ format: 'r8unorm', blend: REACTIVE_MAX_BLEND }];

export function buildCraftFramePipelineDesc(
  layout: GPUPipelineLayout,
  shader: GPUShaderModule,
  constants?: Record<string, number>,
): GPURenderPipelineDescriptor {
  return {
    label: 'craft.frame',
    layout,
    vertex: {
      module: shader,
      entryPoint: 'vsFrame',
      ...(constants
        ? {
            constants: {
              C_USE_SPEC: 1,
              C_TIER: constants.C_TIER ?? 0,
              C_HAS_ROLL: constants.C_HAS_ROLL ?? 1,
              C_HAS_WASH: constants.C_HAS_WASH ?? 1,
            },
          }
        : {}),
    },
    fragment: {
      module: shader,
      entryPoint: 'fsFrame',
      ...(constants ? { constants } : {}),
      targets: CRAFT_TARGETS,
    },
    primitive: { topology: 'triangle-list', cullMode: 'none' },
  };
}

export function buildCraftTrailPipelineDesc(
  layout: GPUPipelineLayout,
  shader: GPUShaderModule,
  constants?: { tierId: number; rm: number; trailKind: number },
): GPURenderPipelineDescriptor {
  return {
    label: 'craft.trails',
    layout,
    vertex: {
      module: shader,
      entryPoint: 'vsTrail',
      ...(constants
        ? {
            constants: {
              C_USE_SPEC: 1,
              C_TIER: constants.tierId,
              C_TRAIL_KIND: constants.trailKind,
            },
          }
        : {}),
    },
    fragment: {
      module: shader,
      entryPoint: 'fsTrail',
      ...(constants
        ? {
            constants: {
              C_USE_SPEC: 1,
              C_REDUCED_MOTION: constants.rm,
              C_TRAIL_KIND: constants.trailKind,
            },
          }
        : {}),
      targets: CRAFT_TARGETS,
    },
    primitive: { topology: 'triangle-list', cullMode: 'none' },
  };
}

export class CraftMotionReactiveHelper {
  readonly #pendingSet: Set<Promise<void>>;
  #gen = 0;
  #pipelineLayout: GPUPipelineLayout | null = null;
  #shaderModule: GPUShaderModule | null = null;

  // 0: frameMotion, 1: frameReactive, 2: trailReactive
  readonly #pipes: Array<GPURenderPipeline | null> = [null, null, null];
  readonly #pending = new Uint8Array(3);

  readonly #att: GPURenderPassColorAttachment = {
    view: undefined as unknown as GPUTextureView,
    loadOp: 'load',
    storeOp: 'store',
  };
  readonly #motionDesc: GPURenderPassDescriptor = {
    label: 'craft.motion',
    colorAttachments: [this.#att],
  };
  readonly #reactiveDesc: GPURenderPassDescriptor = {
    label: 'craft.reactive',
    colorAttachments: [this.#att],
  };

  constructor(pendingSet: Set<Promise<void>>) {
    this.#pendingSet = pendingSet;
  }

  bindResources(pipelineLayout: GPUPipelineLayout, shaderModule: GPUShaderModule): void {
    this.#gen++;
    this.#pipelineLayout = pipelineLayout;
    this.#shaderModule = shaderModule;
    this.#pipes.fill(null);
    this.#pending.fill(0);
  }

  encode(
    device: GPUDevice,
    encoder: GPUCommandEncoder,
    bindGroup: GPUBindGroup,
    frameVertCount: number,
    trailCount: number,
    motionView: GPUTextureView | undefined,
    reactiveView: GPUTextureView | undefined,
    internalW: number | undefined,
    internalH: number | undefined,
    ctxW: number,
    ctxH: number,
  ): void {
    if (!motionView && !reactiveView) return;
    if (typeof encoder.beginRenderPass !== 'function') return;

    if (motionView && frameVertCount > 0) {
      this.#encodeSingleTarget(
        device,
        encoder,
        bindGroup,
        this.#motionDesc,
        motionView,
        0,
        frameVertCount,
        0,
        internalW,
        internalH,
        ctxW,
        ctxH,
      );
    }

    if (reactiveView && (frameVertCount > 0 || trailCount > 0)) {
      const framePipe = frameVertCount > 0 ? this.#resolveSlot(device, 1) : null;
      const trailPipe = trailCount > 0 ? this.#resolveSlot(device, 2) : null;
      if (!framePipe && !trailPipe) return;
      let rp: GPURenderPassEncoder | null = null;
      try {
        this.#att.view = reactiveView;
        rp = encoder.beginRenderPass(this.#reactiveDesc);
        applySharedColorViewport(rp, internalW, internalH, ctxW, ctxH);
        if (trailPipe && trailCount > 0) {
          rp.setPipeline(trailPipe);
          rp.setBindGroup(0, bindGroup);
          rp.draw(6, trailCount);
        }
        if (framePipe && frameVertCount > 0) {
          rp.setPipeline(framePipe);
          rp.setBindGroup(0, bindGroup);
          rp.draw(frameVertCount);
        }
      } finally {
        try {
          rp?.end();
        } finally {
          this.#att.view = undefined as unknown as GPUTextureView;
        }
      }
    }
  }

  #encodeSingleTarget(
    device: GPUDevice,
    encoder: GPUCommandEncoder,
    bindGroup: GPUBindGroup,
    desc: GPURenderPassDescriptor,
    targetView: GPUTextureView,
    slot: number,
    frameVertCount: number,
    _trailCount: number,
    internalW: number | undefined,
    internalH: number | undefined,
    ctxW: number,
    ctxH: number,
  ): void {
    const pipe = this.#resolveSlot(device, slot);
    if (!pipe) return;
    let rp: GPURenderPassEncoder | null = null;
    try {
      this.#att.view = targetView;
      rp = encoder.beginRenderPass(desc);
      applySharedColorViewport(rp, internalW, internalH, ctxW, ctxH);
      rp.setPipeline(pipe);
      rp.setBindGroup(0, bindGroup);
      rp.draw(frameVertCount);
    } finally {
      try {
        rp?.end();
      } finally {
        this.#att.view = undefined as unknown as GPUTextureView;
      }
    }
  }

  #resolveSlot(device: GPUDevice, slot: number): GPURenderPipeline | null {
    const token = this.#gen;
    return resolveLazyRenderPipeline(
      device,
      this.#pipes,
      this.#pending,
      slot,
      this.#pendingSet,
      () => this.#gen === token && this.#pipelineLayout !== null,
      () => this.#buildDescriptor(slot),
    );
  }

  #buildDescriptor(slot: number): GPURenderPipelineDescriptor | null {
    const layout = this.#pipelineLayout;
    const module = this.#shaderModule;
    if (!layout || !module) return null;
    if (slot === 0) {
      return {
        label: 'craft.frame.motion',
        layout,
        vertex: { module, entryPoint: 'vsFrame' },
        fragment: { module, entryPoint: 'fsFrameMotion', targets: MOTION_TARGETS },
        primitive: { topology: 'triangle-list', cullMode: 'none' },
      };
    }
    if (slot === 1) {
      return {
        label: 'craft.frame.reactive',
        layout,
        vertex: { module, entryPoint: 'vsFrame' },
        fragment: { module, entryPoint: 'fsFrameReactive', targets: REACTIVE_TARGETS },
        primitive: { topology: 'triangle-list', cullMode: 'none' },
      };
    }
    return {
      label: 'craft.trails.reactive',
      layout,
      vertex: { module, entryPoint: 'vsTrail' },
      fragment: { module, entryPoint: 'fsTrailReactive', targets: REACTIVE_TARGETS },
      primitive: { topology: 'triangle-list', cullMode: 'none' },
    };
  }

  destroy(): void {
    this.#gen++;
    this.#pipelineLayout = null;
    this.#shaderModule = null;
    this.#pipes.fill(null);
    this.#pending.fill(0);
    this.#att.view = undefined as unknown as GPUTextureView;
  }
}
