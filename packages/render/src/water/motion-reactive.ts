// Water surface screen-space motion (`motion`, rg16float) and TAAU reactive mask
// (`reactiveView`, r8unorm) render pass encoder (#6280).
// Compiles pipelines lazily on first moving / reactive frame so idle/stationary frames and
// off-reactive default boot pay zero GPU pipeline or bandwidth cost.
import { RENDER_TARGETS } from '@arcward/core';
import { REACTIVE_MAX_BLEND, resolveLazyRenderPipeline } from '../frame/camera-motion.ts';
import { applySharedColorViewport } from '../frame/hifi-hooks.ts';
import { SCENE_DEPTH_FORMAT } from '../frame/targets.ts';
import { drawWaterLitMesh } from './shaders.ts';

export interface WaterMeshDrawState {
  bindGroup: GPUBindGroup;
  vertexBuffer: GPUBuffer;
  indexBuffer: GPUBuffer;
  prepassMidIndexBuffer: GPUBuffer | null;
  coarseIndexBuffer: GPUBuffer | null;
  farCoarseIndexBuffer: GPUBuffer | null;
  indexCount: number;
  prepassMidIndexCount: number;
  coarseIndexCount: number;
  farCoarseIndexCount: number;
  nearFineCount: number;
  midFineCount: number;
  nearLitOnlyCount: number;
  midLitOnlyCount: number;
  coarseCount: number;
  farCoarseCount: number;
}

const MOTION_TARGETS: GPUColorTargetState[] = [{ format: RENDER_TARGETS.motion.format }];
const REACTIVE_TARGETS: GPUColorTargetState[] = [{ format: 'r8unorm', blend: REACTIVE_MAX_BLEND }];
const MOTION_REACTIVE_TARGETS: GPUColorTargetState[] = [
  { format: RENDER_TARGETS.motion.format },
  { format: 'r8unorm', blend: REACTIVE_MAX_BLEND },
];

export class WaterMotionReactiveHelper {
  readonly drawState: WaterMeshDrawState = {
    bindGroup: undefined as unknown as GPUBindGroup,
    vertexBuffer: undefined as unknown as GPUBuffer,
    indexBuffer: undefined as unknown as GPUBuffer,
    prepassMidIndexBuffer: null,
    coarseIndexBuffer: null,
    farCoarseIndexBuffer: null,
    indexCount: 0,
    prepassMidIndexCount: 0,
    coarseIndexCount: 0,
    farCoarseIndexCount: 0,
    nearFineCount: 0,
    midFineCount: 0,
    nearLitOnlyCount: 0,
    midLitOnlyCount: 0,
    coarseCount: 0,
    farCoarseCount: 0,
  };
  readonly #pendingSet: Set<Promise<void>>;
  #gen = 0;
  #layout: GPUPipelineLayout | null = null;
  #module: GPUShaderModule | null = null;
  #vertexState: GPUVertexState | null = null;
  #primitive: GPUPrimitiveState | null = null;

  // Slots: mode (0=motion, 1=reactive, 2=both) + 3 * (hwDepth ? 1 : 0)
  readonly #pipes: Array<GPURenderPipeline | null> = new Array(6).fill(null);
  readonly #pending = new Uint8Array(6);

  readonly #motionAtt: GPURenderPassColorAttachment = {
    view: undefined as unknown as GPUTextureView,
    loadOp: 'load',
    storeOp: 'store',
  };
  readonly #reactiveAtt: GPURenderPassColorAttachment = {
    view: undefined as unknown as GPUTextureView,
    loadOp: 'load',
    storeOp: 'store',
  };
  readonly #depthAtt: GPURenderPassDepthStencilAttachment = {
    view: undefined as unknown as GPUTextureView,
    depthReadOnly: true,
  };
  readonly #motionDesc: GPURenderPassDescriptor = {
    label: 'water.motion',
    colorAttachments: [this.#motionAtt],
  };
  readonly #motionDescDepth: GPURenderPassDescriptor = {
    label: 'water.motion.depth',
    colorAttachments: [this.#motionAtt],
    depthStencilAttachment: this.#depthAtt,
  };
  readonly #reactiveDesc: GPURenderPassDescriptor = {
    label: 'water.reactive',
    colorAttachments: [this.#reactiveAtt],
  };
  readonly #reactiveDescDepth: GPURenderPassDescriptor = {
    label: 'water.reactive.depth',
    colorAttachments: [this.#reactiveAtt],
    depthStencilAttachment: this.#depthAtt,
  };
  readonly #bothDesc: GPURenderPassDescriptor = {
    label: 'water.motionReactive',
    colorAttachments: [this.#motionAtt, this.#reactiveAtt],
  };
  readonly #bothDescDepth: GPURenderPassDescriptor = {
    label: 'water.motionReactive.depth',
    colorAttachments: [this.#motionAtt, this.#reactiveAtt],
    depthStencilAttachment: this.#depthAtt,
  };

  constructor(pendingSet: Set<Promise<void>>) {
    this.#pendingSet = pendingSet;
  }

  bindResources(
    layout: GPUPipelineLayout,
    module: GPUShaderModule,
    vertexState: GPUVertexState,
    primitive: GPUPrimitiveState,
  ): void {
    this.#gen++;
    this.#layout = layout;
    this.#module = module;
    this.#vertexState = vertexState;
    this.#primitive = primitive;
    this.#pipes.fill(null);
    this.#pending.fill(0);
  }

  encode(
    device: GPUDevice,
    encoder: GPUCommandEncoder,
    mesh: WaterMeshDrawState,
    motionView: GPUTextureView | undefined,
    reactiveView: GPUTextureView | undefined,
    depthView: GPUTextureView | undefined,
    internalW: number | undefined,
    internalH: number | undefined,
    ctxW: number,
    ctxH: number,
  ): void {
    if (!motionView && !reactiveView) return;
    if (typeof encoder.beginRenderPass !== 'function') return;
    const mode = motionView && reactiveView ? 2 : motionView ? 0 : 1;
    const hwDepth = Boolean(depthView);
    const slot = mode + (hwDepth ? 3 : 0);
    const token = this.#gen;
    const pipe = resolveLazyRenderPipeline(
      device,
      this.#pipes,
      this.#pending,
      slot,
      this.#pendingSet,
      () => this.#gen === token && this.#layout !== null,
      () => this.#buildDescriptor(mode, hwDepth),
    );
    if (!pipe) return;

    const desc =
      mode === 2
        ? hwDepth
          ? this.#bothDescDepth
          : this.#bothDesc
        : mode === 0
          ? hwDepth
            ? this.#motionDescDepth
            : this.#motionDesc
          : hwDepth
            ? this.#reactiveDescDepth
            : this.#reactiveDesc;

    let rp: GPURenderPassEncoder | null = null;
    try {
      if (motionView) this.#motionAtt.view = motionView;
      if (reactiveView) this.#reactiveAtt.view = reactiveView;
      if (hwDepth && depthView) this.#depthAtt.view = depthView;
      rp = encoder.beginRenderPass(desc);
      applySharedColorViewport(rp, internalW, internalH, ctxW, ctxH);
      rp.setPipeline(pipe);
      rp.setBindGroup(0, mesh.bindGroup);
      rp.setVertexBuffer(0, mesh.vertexBuffer);
      drawWaterLitMesh(
        rp,
        mesh.indexBuffer,
        mesh.prepassMidIndexBuffer,
        mesh.coarseIndexBuffer,
        mesh.indexCount,
        mesh.prepassMidIndexCount,
        mesh.coarseIndexCount,
        mesh.nearFineCount,
        mesh.midFineCount,
        mesh.nearLitOnlyCount,
        mesh.midLitOnlyCount,
        mesh.coarseCount,
        mesh.farCoarseIndexBuffer,
        mesh.farCoarseIndexCount,
        mesh.farCoarseCount,
      );
    } finally {
      try {
        rp?.end();
      } finally {
        const none = undefined as unknown as GPUTextureView;
        this.#motionAtt.view = none;
        this.#reactiveAtt.view = none;
        this.#depthAtt.view = none;
      }
    }
  }

  #buildDescriptor(mode: number, hwDepth: boolean): GPURenderPipelineDescriptor | null {
    const layout = this.#layout;
    const module = this.#module;
    const vertexState = this.#vertexState;
    const primitive = this.#primitive;
    if (!layout || !module || !vertexState || !primitive) return null;
    const entryPoint = mode === 2 ? 'fsMotionReactive' : mode === 0 ? 'fsMotion' : 'fsReactive';
    const targets =
      mode === 2 ? MOTION_REACTIVE_TARGETS : mode === 0 ? MOTION_TARGETS : REACTIVE_TARGETS;
    return {
      label: `water.${entryPoint}`,
      layout,
      vertex: {
        ...vertexState,
        entryPoint: 'vsMotion',
      },
      fragment: {
        module,
        entryPoint,
        targets,
      },
      primitive,
      ...(hwDepth
        ? {
            depthStencil: {
              format: SCENE_DEPTH_FORMAT,
              depthWriteEnabled: false,
              depthCompare: 'greater',
            },
          }
        : {}),
    };
  }

  destroy(): void {
    this.#gen++;
    this.#layout = null;
    this.#module = null;
    this.#vertexState = null;
    this.#primitive = null;
    this.#pipes.fill(null);
    this.#pending.fill(0);
    const none = undefined as unknown as GPUTextureView;
    this.#motionAtt.view = none;
    this.#reactiveAtt.view = none;
    this.#depthAtt.view = none;
  }
}
