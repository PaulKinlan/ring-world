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
  readonly #uniformU32 = new Uint32Array(
    this.#uniforms.buffer,
    this.#uniforms.byteOffset,
    ARCH_SUNBEAMS_UNIFORM_FLOATS,
  );
  readonly #lastUniformU32 = new Uint32Array(ARCH_SUNBEAMS_UNIFORM_FLOATS);
  readonly #storage = new Float32Array(ARCH_SUNBEAMS_STORAGE_FLOATS);
  readonly #storageU32 = new Uint32Array(
    this.#storage.buffer,
    this.#storage.byteOffset,
    ARCH_SUNBEAMS_STORAGE_FLOATS,
  );
  readonly #lastStorageU32 = new Uint32Array(ARCH_SUNBEAMS_STORAGE_FLOATS);
  #hasUploadedUniforms = false;
  #lastUploadedInstances = -1;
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
  /** Bytes uploaded via `writeBuffer` on the last frame (`0` on skip or steady-state dedup). */
  lastUploadedBytes = 0;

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

    let uniformBuffer: GPUBuffer | null = null;
    let storageBuffer: GPUBuffer | null = null;
    try {
      const wantsF16 = device.features?.has('shader-f16') === true;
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
      const compilePipe = async (desc: GPURenderPipelineDescriptor): Promise<GPURenderPipeline> => {
        if (typeof device.createRenderPipelineAsync === 'function') {
          try {
            return await device.createRenderPipelineAsync(desc);
          } catch (asyncErr) {
            if (this.#initToken !== token) throw asyncErr;
            if (typeof device.createRenderPipeline === 'function') {
              return device.createRenderPipeline(desc);
            }
            throw asyncErr;
          }
        }
        return device.createRenderPipeline(desc);
      };
      const buildPipelines = async (
        enableF16: boolean,
      ): Promise<{ depthless: GPURenderPipeline; readOnlyDepth: GPURenderPipeline } | null> => {
        const module = device.createShaderModule({
          label: enableF16 ? 'arch-sunbeams-f16' : 'arch-sunbeams-f32',
          code: buildArchSunbeamsShaderWgsl(enableF16),
        });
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
        const depthless = await compilePipe(depthlessDesc);
        if (this.#initToken !== token) return null;
        const readOnlyDepth = await compilePipe(readOnlyDepthDesc);
        if (this.#initToken !== token) return null;
        return { depthless, readOnlyDepth };
      };

      let useF16 = wantsF16;
      let built: { depthless: GPURenderPipeline; readOnlyDepth: GPURenderPipeline } | null;
      try {
        built = await buildPipelines(useF16);
      } catch (err) {
        if (!useF16 || this.#initToken !== token) throw err;
        useF16 = false;
        built = await buildPipelines(false);
      }
      if (!built || this.#initToken !== token) return;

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
      if (this.#initToken !== token) {
        safeDestroy(uniformBuffer);
        safeDestroy(storageBuffer);
        return;
      }

      this.#device = device;
      this.#layout = layout;
      this.#uniformBuffer = uniformBuffer;
      this.#storageBuffer = storageBuffer;
      this.#pipeline = built.depthless;
      this.#readOnlyDepthPipeline = built.readOnlyDepth;
      this.#hasUploadedUniforms = false;
      this.#lastUploadedInstances = -1;
      this.lastUploadedBytes = 0;
      this.#usingF16 = useF16;
      this.lastUsedF16 = useF16;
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
    this.#ring = ring;
  }

  encode(ctx: FrameContext): void {
    this.lastInstanceCount = 0;
    this.lastCoalesced = false;
    this.lastActive = false;
    this.lastUploadedBytes = 0;

    const device = this.#device;
    const pipeline = this.#pipeline;
    const uniformBuffer = this.#uniformBuffer;
    const storageBuffer = this.#storageBuffer;
    const layout = this.#layout;
    const ring = this.#ring ?? ctx?.ring;
    const hifiCtx = ctx as HifiFrameContext;
    const shared = hifiCtx?.sharedColorPass;
    const sharedPipe = pipeline
      ? resolveSharedColorPipeline(shared, pipeline, this.#readOnlyDepthPipeline)
      : null;
    const canCoalesce = Boolean(shared?.encoder && sharedPipe);
    const hasStandalone = Boolean(
      ctx?.colorView && typeof ctx?.encoder?.beginRenderPass === 'function',
    );
    if (
      !device ||
      !pipeline ||
      !uniformBuffer ||
      !storageBuffer ||
      !layout ||
      !ring ||
      !ctx?.view ||
      !ctx.frameUniforms ||
      !ctx.depthView ||
      (!canCoalesce && !hasStandalone)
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

    let uploaded = 0;
    let uniformDirty = !this.#hasUploadedUniforms;
    if (!uniformDirty) {
      for (let i = 0; i < ARCH_SUNBEAMS_UNIFORM_FLOATS; i++) {
        if (this.#uniformU32[i] !== this.#lastUniformU32[i]) {
          uniformDirty = true;
          break;
        }
      }
    }
    if (uniformDirty) {
      device.queue.writeBuffer(uniformBuffer, 0, this.#uniforms);
      this.#lastUniformU32.set(this.#uniformU32);
      this.#hasUploadedUniforms = true;
      uploaded += ARCH_SUNBEAMS_UNIFORM_BYTES;
    }

    const activeFloats = packed.instances * ARCH_SUNBEAMS_FLOATS_PER_SHAFT;
    let storageDirty = this.#lastUploadedInstances !== packed.instances;
    if (!storageDirty) {
      for (let i = 0; i < activeFloats; i++) {
        if (this.#storageU32[i] !== this.#lastStorageU32[i]) {
          storageDirty = true;
          break;
        }
      }
    }
    if (storageDirty) {
      const storageBytes = activeFloats * 4;
      device.queue.writeBuffer(
        storageBuffer,
        0,
        this.#storage.buffer,
        this.#storage.byteOffset,
        storageBytes,
      );
      for (let i = 0; i < activeFloats; i++) {
        this.#lastStorageU32[i] = this.#storageU32[i] ?? 0;
      }
      this.#lastUploadedInstances = packed.instances;
      uploaded += storageBytes;
    }
    this.lastUploadedBytes = uploaded;

    if (
      !this.#bindGroup ||
      this.#boundFrameUniforms !== ctx.frameUniforms ||
      this.#boundDepthView !== ctx.depthView
    ) {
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

    if (canCoalesce && shared && sharedPipe) {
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
    this.#hasUploadedUniforms = false;
    this.#lastUploadedInstances = -1;
    this.lastUploadedBytes = 0;
    safeDestroy(uniformBuffer);
    safeDestroy(storageBuffer);
  }
}

const createArchSunbeamsPass: RenderPassFactory = () => new ArchSunbeamsPass();
export default createArchSunbeamsPass;
