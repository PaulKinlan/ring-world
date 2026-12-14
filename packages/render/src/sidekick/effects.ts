// Instanced GPU effects renderer for SK4 sidekick drones (thruster wash, terraforming
// dig sparks & dust, survey scan pulse, and Design 37 AI Agent Holo-Badge).
import { FRAME_UNIFORMS_WGSL, type FrameContext } from '@arcward/core';
import {
  applySharedColorViewport,
  type HifiFrameContext,
  resolveSharedColorPipeline,
} from '../frame/hifi-hooks.ts';
import { SCENE_COLOR_FORMAT, SCENE_DEPTH_FORMAT } from '../frame/targets.ts';
import { CYLINDER_MATH_WGSL } from '../wgsl/cylinder.ts';
import effectsBodyWgsl from './effects.wgsl?raw';
import {
  SIDEKICK_EFFECT_INSTANCE_FLOATS,
  SIDEKICK_EFFECT_STORAGE_BYTES,
  SIDEKICK_EFFECT_STORAGE_FLOATS,
  SIDEKICK_EFFECT_UNIFORM_BYTES,
  SIDEKICK_EFFECT_UNIFORM_FLOATS,
} from './types.ts';

const GPU_STAGE_VERTEX = typeof GPUShaderStage !== 'undefined' ? GPUShaderStage.VERTEX : 0x1;
const GPU_STAGE_FRAGMENT = typeof GPUShaderStage !== 'undefined' ? GPUShaderStage.FRAGMENT : 0x2;
const GPU_USAGE_COPY_DST = typeof GPUBufferUsage !== 'undefined' ? GPUBufferUsage.COPY_DST : 0x08;
const GPU_USAGE_UNIFORM = typeof GPUBufferUsage !== 'undefined' ? GPUBufferUsage.UNIFORM : 0x40;
const GPU_USAGE_STORAGE = typeof GPUBufferUsage !== 'undefined' ? GPUBufferUsage.STORAGE : 0x80;

const SIDEKICK_F32_ALIASES = [
  'alias skf16 = f32;',
  'alias skvec2 = vec2<f32>;',
  'alias skvec3 = vec3<f32>;',
  'alias skvec4 = vec4<f32>;',
].join('\n');

const SIDEKICK_F16_ALIASES = [
  'enable f16;',
  'alias skf16 = f16;',
  'alias skvec2 = vec2<f16>;',
  'alias skvec3 = vec3<f16>;',
  'alias skvec4 = vec4<f16>;',
].join('\n');

/** Builds composed `SidekickEffectsRenderer` WGSL with optional hardware `shader-f16`. */
export function buildSidekickEffectsShaderWgsl(useF16 = false): string {
  return `${useF16 ? SIDEKICK_F16_ALIASES : SIDEKICK_F32_ALIASES}\n${FRAME_UNIFORMS_WGSL}\n${CYLINDER_MATH_WGSL}\n${effectsBodyWgsl}`;
}

export const SIDEKICK_EFFECTS_SHADER_WGSL = buildSidekickEffectsShaderWgsl(false);
export const SIDEKICK_EFFECTS_SHADER_F16_WGSL = buildSidekickEffectsShaderWgsl(true);

function safeDestroy(resource: { destroy(): void } | null | undefined): void {
  try {
    resource?.destroy();
  } catch {
    // Ignore device-lost / double-destroy errors during teardown.
  }
}

function compilePipeline(
  device: GPUDevice,
  desc: GPURenderPipelineDescriptor,
): Promise<GPURenderPipeline> {
  return typeof device.createRenderPipelineAsync === 'function'
    ? device.createRenderPipelineAsync(desc)
    : Promise.resolve(device.createRenderPipeline(desc));
}

export class SidekickEffectsRenderer {
  #initToken = 0;
  #device: GPUDevice | null = null;
  #layout: GPUBindGroupLayout | null = null;
  #pipeline: GPURenderPipeline | null = null;
  #readOnlyDepthPipeline: GPURenderPipeline | null = null;
  #uniformBuffer: GPUBuffer | null = null;
  #storageBuffer: GPUBuffer | null = null;
  #bindGroup: GPUBindGroup | null = null;
  #boundFrameUniforms: GPUBuffer | null = null;
  #boundDepthView: GPUTextureView | null = null;
  #usingF16 = false;

  readonly uniforms = new Float32Array(SIDEKICK_EFFECT_UNIFORM_FLOATS);
  readonly storage = new Float32Array(SIDEKICK_EFFECT_STORAGE_FLOATS);
  readonly #lastUniforms = new Float32Array(SIDEKICK_EFFECT_UNIFORM_FLOATS);
  readonly #lastStorage = new Float32Array(SIDEKICK_EFFECT_STORAGE_FLOATS);
  #uniformsUploaded = false;
  #lastStorageFloats = -1;

  readonly #colorAttachment: GPURenderPassColorAttachment = {
    view: undefined as unknown as GPUTextureView,
    loadOp: 'load',
    storeOp: 'store',
  };
  readonly #depthAttachment: GPURenderPassDepthStencilAttachment = {
    view: undefined as unknown as GPUTextureView,
    depthReadOnly: true,
  };
  readonly #standaloneDesc: GPURenderPassDescriptor;
  readonly #depthlessDesc: GPURenderPassDescriptor;

  lastUploadedBytes = 0;
  lastDraws = 0;
  lastCoalesced = false;

  constructor() {
    this.#standaloneDesc = {
      label: 'sidekick.effects',
      colorAttachments: [this.#colorAttachment],
      depthStencilAttachment: this.#depthAttachment,
    };
    this.#depthlessDesc = {
      label: 'sidekick.effects.depthless',
      colorAttachments: [this.#colorAttachment],
    };
  }

  get usingF16(): boolean {
    return this.#usingF16;
  }

  async init(device: GPUDevice): Promise<void> {
    this.destroy();
    const token = ++this.#initToken;

    const layout = device.createBindGroupLayout({
      label: 'sidekick.effects',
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
    const pipelineLayout = device.createPipelineLayout({
      label: 'sidekick.effects',
      bindGroupLayouts: [layout],
    });

    const targets: GPUColorTargetState[] = [
      {
        format: SCENE_COLOR_FORMAT,
        blend: {
          color: { srcFactor: 'one', dstFactor: 'one-minus-src-alpha', operation: 'add' },
          alpha: { srcFactor: 'zero', dstFactor: 'one', operation: 'add' },
        },
      },
    ];

    const compilePair = async (
      tryF16: boolean,
    ): Promise<[GPURenderPipeline, GPURenderPipeline]> => {
      const module = device.createShaderModule({
        label: tryF16 ? 'sidekick.effects.f16' : 'sidekick.effects',
        code: tryF16 ? SIDEKICK_EFFECTS_SHADER_F16_WGSL : SIDEKICK_EFFECTS_SHADER_WGSL,
      });
      const baseDesc: GPURenderPipelineDescriptor = {
        label: tryF16 ? 'sidekick.effects.f16' : 'sidekick.effects',
        layout: pipelineLayout,
        vertex: { module, entryPoint: 'vs', constants: { SK_HW_DEPTH: 0 } },
        fragment: {
          module,
          entryPoint: 'fs',
          constants: { SK_HW_DEPTH: 0 },
          targets,
        },
        primitive: { topology: 'triangle-strip', cullMode: 'none' },
      };
      const roDesc: GPURenderPipelineDescriptor = {
        ...baseDesc,
        label: tryF16 ? 'sidekick.effects.f16.ro-depth' : 'sidekick.effects.ro-depth',
        vertex: { module, entryPoint: 'vs', constants: { SK_HW_DEPTH: 1 } },
        fragment: {
          module,
          entryPoint: 'fs',
          constants: { SK_HW_DEPTH: 1 },
          targets,
        },
        depthStencil: {
          format: SCENE_DEPTH_FORMAT,
          depthWriteEnabled: false,
          depthCompare: 'greater-equal',
        },
      };
      return await Promise.all([
        compilePipeline(device, baseDesc),
        compilePipeline(device, roDesc),
      ]);
    };

    let useF16 = typeof device.features?.has === 'function' && device.features.has('shader-f16');
    let depthless: GPURenderPipeline;
    let roDepth: GPURenderPipeline;
    try {
      [depthless, roDepth] = await compilePair(useF16);
    } catch (err) {
      if (!useF16 || this.#initToken !== token) throw err;
      useF16 = false;
      [depthless, roDepth] = await compilePair(false);
    }
    if (this.#initToken !== token) return;

    let uniformBuffer: GPUBuffer | null = null;
    let storageBuffer: GPUBuffer | null = null;
    try {
      uniformBuffer = device.createBuffer({
        label: 'sidekick.effects.uniforms',
        size: SIDEKICK_EFFECT_UNIFORM_BYTES,
        usage: GPU_USAGE_UNIFORM | GPU_USAGE_COPY_DST,
      });
      storageBuffer = device.createBuffer({
        label: 'sidekick.effects.storage',
        size: SIDEKICK_EFFECT_STORAGE_BYTES,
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
    this.#pipeline = depthless;
    this.#readOnlyDepthPipeline = roDepth;
    this.#uniformBuffer = uniformBuffer;
    this.#storageBuffer = storageBuffer;
    this.#usingF16 = useF16;
  }

  encode(ctx: FrameContext, instanceCount: number): void {
    this.lastUploadedBytes = 0;
    this.lastDraws = 0;
    this.lastCoalesced = false;
    if (instanceCount <= 0) return;

    const device = this.#device;
    const layout = this.#layout;
    const pipeline = this.#pipeline;
    const roPipeline = this.#readOnlyDepthPipeline;
    const uniformBuffer = this.#uniformBuffer;
    const storageBuffer = this.#storageBuffer;
    if (
      !device ||
      !layout ||
      !pipeline ||
      !uniformBuffer ||
      !storageBuffer ||
      !ctx.frameUniforms ||
      !ctx.depthView ||
      !ctx.encoder
    ) {
      return;
    }

    const hifi = ctx as HifiFrameContext;
    const targetW = hifi.targets?.internalWidth;
    const targetH = hifi.targets?.internalHeight;
    const rawW =
      targetW !== undefined && Number.isFinite(targetW) && targetW >= 1 ? targetW : ctx.width;
    const rawH =
      targetH !== undefined && Number.isFinite(targetH) && targetH >= 1 ? targetH : ctx.height;
    if (!(rawW >= 1 && rawH >= 1)) return;

    const shared = hifi.sharedColorPass;
    const sharedPipe = resolveSharedColorPipeline(shared, pipeline, roPipeline);
    if (!sharedPipe && (!ctx.colorView || typeof ctx.encoder.beginRenderPass !== 'function')) {
      return;
    }

    let uploaded = 0;
    let uniformsDirty = !this.#uniformsUploaded;
    if (!uniformsDirty) {
      for (let i = 0; i < SIDEKICK_EFFECT_UNIFORM_FLOATS; i++) {
        if (this.uniforms[i] !== this.#lastUniforms[i]) {
          uniformsDirty = true;
          break;
        }
      }
    }
    if (uniformsDirty) {
      device.queue.writeBuffer(uniformBuffer, 0, this.uniforms);
      this.#lastUniforms.set(this.uniforms);
      this.#uniformsUploaded = true;
      uploaded += SIDEKICK_EFFECT_UNIFORM_BYTES;
    }

    const floats = instanceCount * SIDEKICK_EFFECT_INSTANCE_FLOATS;
    let storageDirty = floats !== this.#lastStorageFloats;
    if (!storageDirty) {
      for (let i = 0; i < floats; i++) {
        if (this.storage[i] !== this.#lastStorage[i]) {
          storageDirty = true;
          break;
        }
      }
    }
    if (storageDirty) {
      const bytes = floats * 4;
      device.queue.writeBuffer(
        storageBuffer,
        0,
        this.storage.buffer,
        this.storage.byteOffset,
        bytes,
      );
      this.#lastStorage.set(this.storage.subarray(0, floats), 0);
      this.#lastStorageFloats = floats;
      uploaded += bytes;
    }
    this.lastUploadedBytes = uploaded;

    if (
      !this.#bindGroup ||
      this.#boundFrameUniforms !== ctx.frameUniforms ||
      this.#boundDepthView !== ctx.depthView
    ) {
      this.#bindGroup = device.createBindGroup({
        label: 'sidekick.effects',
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
      shared.encoder.draw(4, instanceCount);
      this.lastDraws = 1;
      this.lastCoalesced = true;
      return;
    }

    if (!ctx.colorView) return;
    let rp: GPURenderPassEncoder | null = null;
    try {
      this.#colorAttachment.view = ctx.colorView;
      const useRo = Boolean(roPipeline);
      if (useRo) this.#depthAttachment.view = ctx.depthView;
      rp = ctx.encoder.beginRenderPass(useRo ? this.#standaloneDesc : this.#depthlessDesc);
      applySharedColorViewport(rp, targetW, targetH, ctx.width, ctx.height);
      rp.setPipeline((useRo ? roPipeline : pipeline) as GPURenderPipeline);
      rp.setBindGroup(0, this.#bindGroup);
      rp.draw(4, instanceCount);
      this.lastDraws = 1;
    } finally {
      try {
        rp?.end();
      } finally {
        const none = undefined as unknown as GPUTextureView;
        this.#colorAttachment.view = none;
        this.#depthAttachment.view = none;
      }
    }
  }

  destroy(): void {
    this.#initToken++;
    safeDestroy(this.#uniformBuffer);
    safeDestroy(this.#storageBuffer);
    this.#uniformBuffer = null;
    this.#storageBuffer = null;
    this.#bindGroup = null;
    this.#boundFrameUniforms = null;
    this.#boundDepthView = null;
    this.#layout = null;
    this.#pipeline = null;
    this.#readOnlyDepthPipeline = null;
    this.#device = null;
    this.#usingF16 = false;
    this.#uniformsUploaded = false;
    this.#lastStorageFloats = -1;
    this.lastUploadedBytes = 0;
    this.lastDraws = 0;
    this.lastCoalesced = false;
    const none = undefined as unknown as GPUTextureView;
    this.#colorAttachment.view = none;
    this.#depthAttachment.view = none;
  }
}
