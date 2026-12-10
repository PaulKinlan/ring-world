// World-anchored Ringworld volumetric crepuscular light shafts
// (`?flags=arch-sunbeams`, order 342, Refs #736).
// Auto-discovered by `packages/render/src/frame/passes.ts` (`src/*/pass.ts`). Coalesces directly
// into `ctx.sharedColorPass` when `!shared.hasDepth`, reads `depthTex` for reversed-Z occlusion,
// allocates zero objects in `encode()`, and emits zero GPU work when dormant, full-eclipse, vacuum, or empty.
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
  ARCH_SUNBEAMS_FLAG,
  ARCH_SUNBEAMS_FLOATS_PER_SHAFT,
  ARCH_SUNBEAMS_HDR_CAP,
  ARCH_SUNBEAMS_PASS_ORDER,
  ARCH_SUNBEAMS_STORAGE_BYTES,
  ARCH_SUNBEAMS_STORAGE_FLOATS,
  ARCH_SUNBEAMS_UNIFORM_BYTES,
  ARCH_SUNBEAMS_UNIFORM_FLOATS,
  packSunbeamShaftsInto,
  type SunbeamLightingInput,
  type SunbeamPackSkipReason,
  type SunbeamShaftRenderInput,
} from './sunbeams.ts';
import sunbeamsBodyWgsl from './sunbeams.wgsl?raw';

// Standard WebGPU bitflags so Node unit tests run without DOM/WebGPU globals.
const GPU_STAGE_VERTEX = 0x1;
const GPU_STAGE_FRAGMENT = 0x2;
const GPU_USAGE_COPY_DST = 0x08;
const GPU_USAGE_UNIFORM = 0x40;
const GPU_USAGE_STORAGE = 0x80;

const SB_F32_ALIASES = 'alias sbf16 = f32;\nalias sbvec3 = vec3<f32>;';
const SB_F16_ALIASES = 'enable f16;\nalias sbf16 = f16;\nalias sbvec3 = vec3<f16>;';

function safeDestroy(resource: { destroy(): void } | null | undefined): void {
  try {
    resource?.destroy();
  } catch {
    // Ignore device-lost / double-destroy errors during teardown.
  }
}

export const flag = ARCH_SUNBEAMS_FLAG;
export { ARCH_SUNBEAMS_HDR_CAP, ARCH_SUNBEAMS_PASS_ORDER };

/** Composes WGSL for `ArchSunbeamsPass` (`shader-f16` packed color/varyings or `f32` fallback). */
export function buildArchSunbeamsShaderWgsl(useF16 = false): string {
  return composeWgsl(
    useF16 ? SB_F16_ALIASES : SB_F32_ALIASES,
    FRAME_UNIFORMS_WGSL,
    CYLINDER_MATH_WGSL,
    sunbeamsBodyWgsl,
  );
}

export const ARCH_SUNBEAMS_SHADER_WGSL = buildArchSunbeamsShaderWgsl(false);
export const ARCH_SUNBEAMS_SHADER_F16_WGSL = buildArchSunbeamsShaderWgsl(true);

export type ArchSunbeamsSkipReason =
  | SunbeamPackSkipReason
  | 'uninitialized'
  | 'inactive'
  | 'zero-viewport';

export class ArchSunbeamsPass implements RenderPass {
  readonly name = 'arch-sunbeams';
  readonly order = ARCH_SUNBEAMS_PASS_ORDER;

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
  #usingF16 = false;
  #shafts: readonly SunbeamShaftRenderInput[] = [];
  #lighting: SunbeamLightingInput = {
    skyLight: 0.65,
    sunVisible: true,
    sunDirLocal: [0.22, 0.08, 0.96],
    penumbraFactor: 0.6,
  };

  readonly #uniforms = new Float32Array(ARCH_SUNBEAMS_UNIFORM_FLOATS);
  readonly #storage = new Float32Array(ARCH_SUNBEAMS_STORAGE_FLOATS);
  readonly #colorAttachment: GPURenderPassColorAttachment = {
    view: undefined as unknown as GPUTextureView,
    loadOp: 'load',
    storeOp: 'store',
  };
  readonly #passDesc: GPURenderPassDescriptor;

  lastInstanceCount = 0;
  lastCoalesced = false;
  lastActive = false;
  lastUsedF16 = false;
  lastSkipReason: ArchSunbeamsSkipReason = 'uninitialized';

  constructor() {
    this.#passDesc = {
      label: 'arch-sunbeams',
      colorAttachments: [this.#colorAttachment],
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

  setShafts(shafts: readonly SunbeamShaftRenderInput[]): void {
    this.#shafts = Array.isArray(shafts) ? shafts : [];
  }

  setLighting(lighting: Readonly<SunbeamLightingInput> | null | undefined): void {
    if (!lighting || typeof lighting !== 'object') return;
    const rawDir = lighting.sunDirLocal;
    const dir: readonly [number, number, number] =
      Array.isArray(rawDir) &&
      rawDir.length >= 3 &&
      Number.isFinite(rawDir[0]) &&
      Number.isFinite(rawDir[1]) &&
      Number.isFinite(rawDir[2])
        ? [rawDir[0], rawDir[1], rawDir[2]]
        : this.#lighting.sunDirLocal;
    this.#lighting = {
      skyLight: Number.isFinite(lighting.skyLight) ? lighting.skyLight : this.#lighting.skyLight,
      sunVisible:
        typeof lighting.sunVisible === 'boolean' ? lighting.sunVisible : this.#lighting.sunVisible,
      sunDirLocal: dir,
      penumbraFactor: Number.isFinite(lighting.penumbraFactor)
        ? lighting.penumbraFactor
        : this.#lighting.penumbraFactor,
    };
  }

  async init(device: GPUDevice, ring: RingSpec): Promise<void> {
    this.destroy();
    const token = ++this.#initToken;
    this.#ring = ring;

    const useF16 = device.features?.has('shader-f16') === true;
    const module = device.createShaderModule({
      label: useF16 ? 'arch-sunbeams-f16' : 'arch-sunbeams-f32',
      code: buildArchSunbeamsShaderWgsl(useF16),
    });
    const layout = device.createBindGroupLayout({
      label: 'arch-sunbeams',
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
    const colorTargets: GPUColorTargetState[] = [
      {
        format: SCENE_COLOR_FORMAT,
        blend: {
          color: { srcFactor: 'one', dstFactor: 'one', operation: 'add' },
          alpha: { srcFactor: 'zero', dstFactor: 'one', operation: 'add' },
        },
      },
    ];
    const pipelineLayout = device.createPipelineLayout({ bindGroupLayouts: [layout] });
    const depthlessDesc: GPURenderPipelineDescriptor = {
      label: 'arch-sunbeams',
      layout: pipelineLayout,
      vertex: { module, entryPoint: 'vs' },
      fragment: {
        module,
        entryPoint: 'fs',
        constants: { SB_HW_DEPTH: 0 },
        targets: colorTargets,
      },
      primitive: { topology: 'triangle-strip', cullMode: 'none' },
    };
    const readOnlyDepthDesc: GPURenderPipelineDescriptor = {
      label: 'arch-sunbeams (ro-depth-hwz)',
      layout: pipelineLayout,
      vertex: { module, entryPoint: 'vs' },
      fragment: {
        module,
        entryPoint: 'fs',
        constants: { SB_HW_DEPTH: 1 },
        targets: colorTargets,
      },
      primitive: { topology: 'triangle-strip', cullMode: 'none' },
      depthStencil: {
        format: SCENE_DEPTH_FORMAT,
        depthWriteEnabled: false,
        depthCompare: 'greater-equal',
      },
    };

    const compilePipe = (desc: GPURenderPipelineDescriptor): Promise<GPURenderPipeline> =>
      typeof device.createRenderPipelineAsync === 'function'
        ? device.createRenderPipelineAsync(desc)
        : Promise.resolve(device.createRenderPipeline(desc));

    const depthlessPipe = await compilePipe(depthlessDesc);
    if (this.#initToken !== token) return;
    const readOnlyDepthPipe = await compilePipe(readOnlyDepthDesc);
    if (this.#initToken !== token) return;

    let uniformBuffer: GPUBuffer | null = null;
    let storageBuffer: GPUBuffer | null = null;
    try {
      uniformBuffer = device.createBuffer({
        label: 'arch-sunbeams-uniforms',
        size: ARCH_SUNBEAMS_UNIFORM_BYTES,
        usage: GPU_USAGE_UNIFORM | GPU_USAGE_COPY_DST,
      });
      storageBuffer = device.createBuffer({
        label: 'arch-sunbeams-storage',
        size: ARCH_SUNBEAMS_STORAGE_BYTES,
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
    this.#pipeline = depthlessPipe;
    this.#readOnlyDepthPipeline = readOnlyDepthPipe;
    this.#usingF16 = useF16;
    this.lastUsedF16 = useF16;
  }

  setRing(ring: RingSpec): void {
    this.#ring = ring;
  }

  encode(ctx: FrameContext): void {
    this.lastInstanceCount = 0;
    this.lastCoalesced = false;
    this.lastActive = false;

    const device = this.#device;
    const pipeline = this.#pipeline;
    const uniformBuffer = this.#uniformBuffer;
    const storageBuffer = this.#storageBuffer;
    const ring = this.#ring ?? ctx?.ring;
    if (
      !device ||
      !pipeline ||
      !uniformBuffer ||
      !storageBuffer ||
      !ring ||
      !ctx?.view ||
      !ctx.frameUniforms ||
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

    const packed = packSunbeamShaftsInto(
      this.#uniforms,
      this.#storage,
      this.#shafts,
      ring,
      ctx.view,
      this.#lighting,
      ctx.timeS,
      this.#reducedMotion,
    );
    if (packed.instances <= 0) {
      this.lastSkipReason = packed.reason;
      return;
    }

    const shared = (ctx as HifiFrameContext).sharedColorPass;
    const sharedPipe = resolveSharedColorPipeline(shared, pipeline, this.#readOnlyDepthPipeline);
    if (
      !(shared && sharedPipe) &&
      (!ctx.colorView || typeof ctx.encoder.beginRenderPass !== 'function')
    ) {
      this.lastSkipReason = 'uninitialized';
      return;
    }

    device.queue.writeBuffer(uniformBuffer, 0, this.#uniforms);
    device.queue.writeBuffer(
      storageBuffer,
      0,
      this.#storage.buffer,
      this.#storage.byteOffset,
      packed.instances * ARCH_SUNBEAMS_FLOATS_PER_SHAFT * 4,
    );

    if (
      !this.#bindGroup ||
      this.#boundFrameUniforms !== ctx.frameUniforms ||
      this.#boundDepthView !== ctx.depthView
    ) {
      const layout = this.#layout;
      if (!layout) return;
      this.#bindGroup = device.createBindGroup({
        label: 'arch-sunbeams',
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
      this.lastCoalesced = true;
      this.lastActive = true;
      this.lastSkipReason = 'ok';
      return;
    }

    let rp: GPURenderPassEncoder | null = null;
    try {
      this.#colorAttachment.view = ctx.colorView;
      rp = ctx.encoder.beginRenderPass(this.#passDesc);
      applySharedColorViewport(rp, targetW, targetH, ctx.width, ctx.height);
      rp.setPipeline(pipeline);
      rp.setBindGroup(0, this.#bindGroup);
      rp.draw(4, packed.instances);
    } finally {
      try {
        rp?.end();
      } finally {
        this.#colorAttachment.view = undefined as unknown as GPUTextureView;
      }
    }
    this.lastInstanceCount = packed.instances;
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
    this.#device = null;
    this.#usingF16 = false;
    this.lastInstanceCount = 0;
    this.lastCoalesced = false;
    this.lastActive = false;
    this.lastUsedF16 = false;
    this.lastSkipReason = 'uninitialized';
    safeDestroy(uniformBuffer);
    safeDestroy(storageBuffer);
  }
}

const createArchSunbeamsPass: RenderPassFactory = () => new ArchSunbeamsPass();
export default createArchSunbeamsPass;
