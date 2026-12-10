// 3D Ringworld Chord-Drive Ballistic Arc Pass (`?flags=chord-arc`, order 348, Lens 2 #4a).
// Auto-discovered by `packages/render/src/frame/passes.ts` (`src/*/pass.ts`). Coalesces directly
// into `ctx.sharedColorPass`, reads `depthTex` for reversed-Z occlusion, allocates zero objects in
// `encode()`, and emits zero GPU work when dormant or when fewer than 2 trajectory points are set.
import {
  FRAME_UNIFORMS_WGSL,
  type FrameContext,
  type RenderPass,
  type RenderPassFactory,
  type RingSpec,
} from '@arcward/core';
import {
  applySharedColorViewport,
  type HifiFrameContext,
  resolveSharedColorPipeline,
} from '../frame/hifi-hooks.ts';
import { SCENE_COLOR_FORMAT, SCENE_DEPTH_FORMAT } from '../frame/targets.ts';
import { CYLINDER_MATH_WGSL } from '../wgsl/cylinder.ts';
import { composeWgsl } from '../wgsl/index.ts';
import {
  CHORD_ARC_FLAG,
  CHORD_ARC_INSTANCE_FLOATS,
  CHORD_ARC_PASS_ORDER,
  CHORD_ARC_STORAGE_BYTES,
  CHORD_ARC_STORAGE_FLOATS,
  CHORD_ARC_UNIFORM_BYTES,
  CHORD_ARC_UNIFORM_FLOATS,
  type ChordArcSkipReason,
  type ChordArcStateInput,
  type MutableChordArcPackResult,
  packChordArcInto,
} from './arc.ts';
import chordArcBodyWgsl from './chord-arc.wgsl?raw';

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

export const flag = CHORD_ARC_FLAG;
export { CHORD_ARC_PASS_ORDER };

const CA_F32_ALIASES =
  'alias ca_f = f32;\nalias ca_vec2 = vec2<f32>;\nalias ca_vec3 = vec3<f32>;\nalias ca_vec4 = vec4<f32>;';
const CA_F16_ALIASES =
  'enable f16;\nalias ca_f = f16;\nalias ca_vec2 = vec2<f16>;\nalias ca_vec3 = vec3<f16>;\nalias ca_vec4 = vec4<f16>;';

/** Composes `ChordArcPass` WGSL, enabling `shader-f16` when supported by the adapter. */
export function buildChordArcShaderWgsl(useF16 = false): string {
  return composeWgsl(
    useF16 ? CA_F16_ALIASES : CA_F32_ALIASES,
    FRAME_UNIFORMS_WGSL,
    CYLINDER_MATH_WGSL,
    chordArcBodyWgsl,
  );
}

export const CHORD_ARC_SHADER_WGSL = buildChordArcShaderWgsl(false);
export const CHORD_ARC_SHADER_F16_WGSL = buildChordArcShaderWgsl(true);

export type ChordArcPassSkipReason =
  | ChordArcSkipReason
  | 'uninitialized'
  | 'inactive'
  | 'zero-viewport';

export class ChordArcPass implements RenderPass {
  readonly name = 'chord-arc';
  readonly order = CHORD_ARC_PASS_ORDER;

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
  #arc: ChordArcStateInput | null = null;
  #usingF16 = false;

  readonly #uniforms = new Float32Array(CHORD_ARC_UNIFORM_FLOATS);
  readonly #lastUploadedUniforms = new Float32Array(CHORD_ARC_UNIFORM_FLOATS);
  #hasUploadedUniforms = false;
  readonly #storage = new Float32Array(CHORD_ARC_STORAGE_FLOATS);
  readonly #lastUploadedStorage = new Float32Array(CHORD_ARC_STORAGE_FLOATS);
  #lastUploadedInstances = -1;
  readonly #packResult: MutableChordArcPackResult = {
    instances: 0,
    segments: 0,
    hasApex: false,
    hasTarget: false,
    apexAboveAir: false,
    reason: 'empty',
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

  lastInstanceCount = 0;
  lastSegmentCount = 0;
  lastCoalesced = false;
  lastActive = false;
  lastSkipReason: ChordArcPassSkipReason = 'uninitialized';
  lastUploadedBytes = 0;
  lastUsedF16 = false;

  constructor() {
    this.#passDesc = {
      label: 'chord-arc',
      colorAttachments: [this.#colorAttachment],
      depthStencilAttachment: this.#depthAttachment,
    };
  }

  get active(): boolean {
    return this.#active;
  }

  get reducedMotion(): boolean {
    return this.#reducedMotion;
  }

  get usingF16(): boolean {
    return this.#usingF16;
  }

  setActive(active: boolean): void {
    this.#active = Boolean(active);
  }

  setReducedMotion(reduced: boolean): void {
    this.#reducedMotion = Boolean(reduced);
  }

  setArc(arc: ChordArcStateInput | null | undefined): void {
    this.#arc = arc && typeof arc === 'object' ? arc : null;
  }

  clearArc(): void {
    this.#arc = null;
  }

  async init(device: GPUDevice, ring: RingSpec): Promise<void> {
    this.destroy();
    const token = ++this.#initToken;
    this.#ring = ring && typeof ring === 'object' ? ring : null;

    let uniformBuffer: GPUBuffer | null = null;
    let storageBuffer: GPUBuffer | null = null;
    try {
      const hasF16 = Boolean(device.features?.has?.('shader-f16'));
      const layout = device.createBindGroupLayout({
        label: 'chord-arc',
        entries: [
          { binding: 0, visibility: GPU_STAGE_VERTEX, buffer: { type: 'uniform' } },
          {
            binding: 1,
            visibility: GPU_STAGE_VERTEX | GPU_STAGE_FRAGMENT,
            buffer: { type: 'uniform' },
          },
          { binding: 2, visibility: GPU_STAGE_VERTEX, buffer: { type: 'read-only-storage' } },
          {
            binding: 3,
            visibility: GPU_STAGE_VERTEX | GPU_STAGE_FRAGMENT,
            texture: { sampleType: 'depth' },
          },
        ],
      });

      const pipelineLayout = device.createPipelineLayout({ bindGroupLayouts: [layout] });
      const additiveTargets: GPUColorTargetState[] = [
        {
          format: SCENE_COLOR_FORMAT,
          blend: {
            color: { srcFactor: 'one', dstFactor: 'one', operation: 'add' },
            alpha: { srcFactor: 'zero', dstFactor: 'one', operation: 'add' },
          },
        },
      ];
      const createPipe = (desc: GPURenderPipelineDescriptor) =>
        typeof device.createRenderPipelineAsync === 'function'
          ? device.createRenderPipelineAsync(desc)
          : Promise.resolve(device.createRenderPipeline(desc));

      const compilePipelines = async (
        useF16: boolean,
      ): Promise<{ depthless: GPURenderPipeline; readOnlyDepth: GPURenderPipeline } | null> => {
        const module = device.createShaderModule({
          label: useF16 ? 'chord-arc-f16' : 'chord-arc',
          code: useF16 ? CHORD_ARC_SHADER_F16_WGSL : CHORD_ARC_SHADER_WGSL,
        });
        const depthlessDesc: GPURenderPipelineDescriptor = {
          label: 'chord-arc',
          layout: pipelineLayout,
          vertex: { module, entryPoint: 'vs', constants: { CA_HW_DEPTH: 0 } },
          fragment: {
            module,
            entryPoint: 'fs',
            constants: { CA_HW_DEPTH: 0 },
            targets: additiveTargets,
          },
          primitive: { topology: 'triangle-strip', cullMode: 'none' },
        };
        const readOnlyDepthDesc: GPURenderPipelineDescriptor = {
          label: 'chord-arc (ro-depth)',
          layout: pipelineLayout,
          vertex: { module, entryPoint: 'vs', constants: { CA_HW_DEPTH: 1 } },
          fragment: {
            module,
            entryPoint: 'fs',
            constants: { CA_HW_DEPTH: 1 },
            targets: additiveTargets,
          },
          primitive: { topology: 'triangle-strip', cullMode: 'none' },
          depthStencil: {
            format: SCENE_DEPTH_FORMAT,
            depthWriteEnabled: false,
            depthCompare: 'greater-equal',
          },
        };
        const depthless = await createPipe(depthlessDesc);
        if (this.#initToken !== token) return null;
        const readOnlyDepth = await createPipe(readOnlyDepthDesc);
        if (this.#initToken !== token) return null;
        return { depthless, readOnlyDepth };
      };

      let usedF16 = hasF16;
      let compiled: { depthless: GPURenderPipeline; readOnlyDepth: GPURenderPipeline } | null;
      if (hasF16) {
        try {
          compiled = await compilePipelines(true);
        } catch {
          if (this.#initToken !== token) return;
          usedF16 = false;
          compiled = await compilePipelines(false);
        }
      } else {
        compiled = await compilePipelines(false);
      }

      if (!compiled || this.#initToken !== token) return;

      uniformBuffer = device.createBuffer({
        label: 'chord-arc-uniforms',
        size: CHORD_ARC_UNIFORM_BYTES,
        usage: GPU_USAGE_UNIFORM | GPU_USAGE_COPY_DST,
      });
      storageBuffer = device.createBuffer({
        label: 'chord-arc-storage',
        size: CHORD_ARC_STORAGE_BYTES,
        usage: GPU_USAGE_STORAGE | GPU_USAGE_COPY_DST,
      });
      if (this.#initToken !== token) {
        safeDestroy(uniformBuffer);
        safeDestroy(storageBuffer);
        return;
      }

      this.#device = device;
      this.#layout = layout;
      this.#uniformBuffer = uniformBuffer;
      this.#storageBuffer = storageBuffer;
      this.#pipeline = compiled.depthless;
      this.#readOnlyDepthPipeline = compiled.readOnlyDepth;
      this.#usingF16 = usedF16;
      this.lastUsedF16 = usedF16;
    } catch (err) {
      safeDestroy(uniformBuffer);
      safeDestroy(storageBuffer);
      if (this.#initToken === token) {
        this.destroy();
      }
      throw err;
    }
  }

  setRing(ring: RingSpec): void {
    this.#ring = ring && typeof ring === 'object' ? ring : null;
  }

  encode(ctx: FrameContext): void {
    this.lastInstanceCount = 0;
    this.lastSegmentCount = 0;
    this.lastCoalesced = false;
    this.lastActive = false;
    this.lastUploadedBytes = 0;

    const device = this.#device;
    const pipeline = this.#pipeline;
    const layout = this.#layout;
    const uniformBuffer = this.#uniformBuffer;
    const storageBuffer = this.#storageBuffer;
    const ring = ctx?.ring ?? this.#ring;
    const hifiCtx = ctx as HifiFrameContext;
    const shared = hifiCtx?.sharedColorPass;
    const sharedPipe =
      pipeline && resolveSharedColorPipeline(shared, pipeline, this.#readOnlyDepthPipeline);
    if (
      !device ||
      !pipeline ||
      !layout ||
      !uniformBuffer ||
      !storageBuffer ||
      !ring ||
      !ctx?.view ||
      !ctx.frameUniforms ||
      !ctx.depthView ||
      (!sharedPipe &&
        (!ctx.colorView || !ctx.encoder || typeof ctx.encoder.beginRenderPass !== 'function'))
    ) {
      this.lastSkipReason = 'uninitialized';
      return;
    }

    if (!this.#active) {
      this.lastSkipReason = 'inactive';
      return;
    }

    const targets = hifiCtx.targets;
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

    const packed = packChordArcInto(
      this.#uniforms,
      this.#storage,
      this.#arc,
      ring,
      ctx.view,
      ctx.timeS,
      this.#reducedMotion,
      this.#packResult,
    );
    if (packed.instances <= 0) {
      this.lastSkipReason = packed.reason;
      return;
    }

    let uploadedBytes = 0;
    let uniformsDirty = !this.#hasUploadedUniforms;
    if (!uniformsDirty) {
      for (let i = 0; i < CHORD_ARC_UNIFORM_FLOATS; i++) {
        if (this.#uniforms[i] !== this.#lastUploadedUniforms[i]) {
          uniformsDirty = true;
          break;
        }
      }
    }
    if (uniformsDirty) {
      device.queue.writeBuffer(uniformBuffer, 0, this.#uniforms);
      this.#lastUploadedUniforms.set(this.#uniforms);
      this.#hasUploadedUniforms = true;
      uploadedBytes += CHORD_ARC_UNIFORM_BYTES;
    }

    const storageFloats = packed.instances * CHORD_ARC_INSTANCE_FLOATS;
    const storageBytes = storageFloats * 4;
    let storageDirty = packed.instances !== this.#lastUploadedInstances;
    if (!storageDirty) {
      for (let i = 0; i < storageFloats; i++) {
        if (this.#storage[i] !== this.#lastUploadedStorage[i]) {
          storageDirty = true;
          break;
        }
      }
    }
    if (storageDirty) {
      device.queue.writeBuffer(
        storageBuffer,
        0,
        this.#storage.buffer,
        this.#storage.byteOffset,
        storageBytes,
      );
      this.#lastUploadedStorage.set(this.#storage.subarray(0, storageFloats), 0);
      this.#lastUploadedInstances = packed.instances;
      uploadedBytes += storageBytes;
    }
    this.lastUploadedBytes = uploadedBytes;

    if (
      !this.#bindGroup ||
      this.#boundFrameUniforms !== ctx.frameUniforms ||
      this.#boundDepthView !== ctx.depthView
    ) {
      this.#bindGroup = device.createBindGroup({
        label: 'chord-arc',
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
      shared.encoder.draw(4, packed.instances);
      this.lastInstanceCount = packed.instances;
      this.lastSegmentCount = packed.segments;
      this.lastCoalesced = true;
      this.lastActive = true;
      this.lastSkipReason = 'ok';
      return;
    }

    const standalonePipe = this.#readOnlyDepthPipeline ?? pipeline;
    let rp: GPURenderPassEncoder | null = null;
    try {
      this.#colorAttachment.view = ctx.colorView;
      this.#depthAttachment.view = ctx.depthView;
      rp = ctx.encoder.beginRenderPass(this.#passDesc);
      applySharedColorViewport(rp, targetW, targetH, ctx.width, ctx.height);
      rp.setPipeline(standalonePipe);
      rp.setBindGroup(0, this.#bindGroup);
      rp.draw(4, packed.instances);
    } finally {
      try {
        rp?.end();
      } finally {
        this.#colorAttachment.view = undefined as unknown as GPUTextureView;
        this.#depthAttachment.view = undefined as unknown as GPUTextureView;
      }
    }
    this.lastInstanceCount = packed.instances;
    this.lastSegmentCount = packed.segments;
    this.lastActive = true;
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
    this.#depthAttachment.view = undefined as unknown as GPUTextureView;
    this.#device = null;
    this.#usingF16 = false;
    this.#hasUploadedUniforms = false;
    this.#lastUploadedInstances = -1;
    this.lastInstanceCount = 0;
    this.lastSegmentCount = 0;
    this.lastCoalesced = false;
    this.lastActive = false;
    this.lastSkipReason = 'uninitialized';
    this.lastUploadedBytes = 0;
    this.lastUsedF16 = false;
    safeDestroy(uniformBuffer);
    safeDestroy(storageBuffer);
  }
}

const createChordArcPass: RenderPassFactory = () => new ChordArcPass();
export default createChordArcPass;
