// World-anchored Starwell skylight & bioluminescent vent optical beams
// (`?flags=starwell-beams`, order 356, Refs #736).
// Auto-discovered by `packages/render/src/frame/passes.ts` (`src/*/pass.ts`). Coalesces directly
// into `ctx.sharedColorPass` when `!shared.hasDepth`, tests `depthTex` for reversed-Z occlusion,
// allocates zero objects in `encode()`, and emits zero GPU work when dormant, empty, or vacuum.
import {
  FRAME_UNIFORMS_WGSL,
  type FrameContext,
  type RenderPass,
  type RenderPassFactory,
  type RingSpec,
} from '@arcward/core';
import {
  applySharedColorViewport,
  createSharedColorPipelines,
  type HifiFrameContext,
  resolveSharedColorPipeline,
} from '../frame/hifi-hooks.ts';
import { SCENE_COLOR_FORMAT } from '../frame/targets.ts';
import { CYLINDER_MATH_WGSL } from '../wgsl/cylinder.ts';
import {
  packStarwellBeamsInto,
  STARWELL_BEAMS_FLAG,
  STARWELL_BEAMS_PASS_ORDER,
  STARWELL_BEAMS_STORAGE_BYTES,
  STARWELL_BEAMS_STORAGE_FLOATS,
  STARWELL_BEAMS_UNIFORM_BYTES,
  STARWELL_BEAMS_UNIFORM_FLOATS,
  type StarwellBeamRenderInput,
} from './beams.ts';
import beamsBodyWgsl from './beams.wgsl?raw';

const GPU_STAGE_VERTEX = 0x1;
const GPU_STAGE_FRAGMENT = 0x2;
const GPU_USAGE_COPY_DST = 0x08;
const GPU_USAGE_UNIFORM = 0x40;
const GPU_USAGE_STORAGE = 0x80;
const CAM_RIGHT_FALLBACK: readonly [number, number, number] = [1, 0, 0];
const CAM_UP_FALLBACK: readonly [number, number, number] = [0, 0, 1];

function safeDestroy(resource: { destroy(): void } | null | undefined): void {
  try {
    resource?.destroy();
  } catch {
    // Ignore device-lost / double-destroy errors during teardown.
  }
}

export const flag = STARWELL_BEAMS_FLAG;
export { STARWELL_BEAMS_PASS_ORDER };

const SW_F32_ALIASES = 'alias swf16 = f32;\nalias swvec3 = vec3<f32>;';
const SW_F16_ALIASES = 'alias swf16 = f16;\nalias swvec3 = vec3<f16>;';

/** Composes WGSL for `StarwellBeamsPass` (`shader-f16` fragment ALU or `f32` fallback). */
export function buildStarwellBeamsShaderWgsl(useF16 = false): string {
  const body = useF16 ? beamsBodyWgsl.replace(SW_F32_ALIASES, SW_F16_ALIASES) : beamsBodyWgsl;
  return `${useF16 ? 'enable f16;\n' : ''}${FRAME_UNIFORMS_WGSL}\n${CYLINDER_MATH_WGSL}\n${body}`;
}

export const STARWELL_BEAMS_SHADER_WGSL = buildStarwellBeamsShaderWgsl(false);
export const STARWELL_BEAMS_SHADER_F16_WGSL = buildStarwellBeamsShaderWgsl(true);
export const STARWELL_BEAMS_HDR_CAP = 1.45;

export type StarwellBeamsSkipReason =
  | 'ok'
  | 'uninitialized'
  | 'inactive'
  | 'empty'
  | 'vacuum'
  | 'zero-viewport';

export class StarwellBeamsPass implements RenderPass {
  readonly name = 'starwell-beams';
  readonly order = STARWELL_BEAMS_PASS_ORDER;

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
  #skyLight = 0.85;
  #beams: readonly StarwellBeamRenderInput[] = [];

  #uniformScratch = new Float32Array(STARWELL_BEAMS_UNIFORM_FLOATS);
  readonly #uniformWords = new Uint32Array(
    this.#uniformScratch.buffer,
    this.#uniformScratch.byteOffset,
    STARWELL_BEAMS_UNIFORM_FLOATS,
  );
  readonly #uploadedUniformWords = new Uint32Array(STARWELL_BEAMS_UNIFORM_FLOATS);
  #hasUploadedUniforms = false;
  #storageScratch = new Float32Array(STARWELL_BEAMS_STORAGE_FLOATS);
  readonly #storageWords = new Uint32Array(
    this.#storageScratch.buffer,
    this.#storageScratch.byteOffset,
    STARWELL_BEAMS_STORAGE_FLOATS,
  );
  readonly #uploadedStorageWords = new Uint32Array(STARWELL_BEAMS_STORAGE_FLOATS);
  #uploadedInstanceCount = -1;
  #colorAttachment: GPURenderPassColorAttachment = {
    view: undefined as unknown as GPUTextureView,
    loadOp: 'load',
    storeOp: 'store',
  };
  #passDesc: GPURenderPassDescriptor = {
    label: 'starwell-beams-pass',
    colorAttachments: [this.#colorAttachment],
  };

  lastSkipReason: StarwellBeamsSkipReason = 'uninitialized';
  lastInstanceCount = 0;
  lastCoalesced = false;
  lastUploadedBytes = 0;
  /** True when the active pipeline compiled with `shader-f16`. */
  usingF16 = false;

  get isInitialized(): boolean {
    return this.#pipeline !== null && this.#device !== null;
  }

  get isActive(): boolean {
    return this.#active;
  }

  get isReducedMotion(): boolean {
    return this.#reducedMotion;
  }

  setRing(ring: RingSpec): void {
    if (!ring || typeof ring !== 'object' || Array.isArray(ring)) return;
    this.#ring = ring;
  }

  setBeams(beams: readonly StarwellBeamRenderInput[]): void {
    this.#beams = Array.isArray(beams) ? beams : [];
  }

  setActive(active: boolean): void {
    this.#active = Boolean(active);
  }

  setReducedMotion(reduced: boolean): void {
    this.#reducedMotion = Boolean(reduced);
  }

  setSkyLight(skyLight: number): void {
    if (!Number.isFinite(skyLight)) return;
    this.#skyLight = Math.min(Math.max(skyLight, 0), 1.5);
  }

  async init(device: GPUDevice, ring: RingSpec): Promise<void> {
    const prevUniform = this.#uniformBuffer;
    const prevStorage = this.#storageBuffer;
    const token = ++this.#initToken;
    this.#pipeline = null;
    this.#readOnlyDepthPipeline = null;
    this.#layout = null;
    this.#bindGroup = null;
    this.#boundFrameUniforms = null;
    this.#boundDepthView = null;
    this.#uniformBuffer = null;
    this.#storageBuffer = null;
    this.#device = device;
    this.#ring = ring;
    safeDestroy(prevUniform);
    safeDestroy(prevStorage);

    const wantsF16 =
      typeof device.features?.has === 'function' && device.features.has('shader-f16');

    const layout = device.createBindGroupLayout({
      label: 'starwell-beams-bgl',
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
        {
          binding: 2,
          visibility: GPU_STAGE_VERTEX,
          buffer: { type: 'read-only-storage' },
        },
        {
          binding: 3,
          visibility: GPU_STAGE_VERTEX | GPU_STAGE_FRAGMENT,
          texture: { sampleType: 'depth' },
        },
      ],
    });

    const pipelineLayout = device.createPipelineLayout({
      label: 'starwell-beams-layout',
      bindGroupLayouts: [layout],
    });

    const compilePair = async (useF16: boolean) => {
      const module = device.createShaderModule({
        label: useF16 ? 'starwell-beams-shader.f16' : 'starwell-beams-shader',
        code: useF16 ? STARWELL_BEAMS_SHADER_F16_WGSL : STARWELL_BEAMS_SHADER_WGSL,
      });
      const pipelineDesc: GPURenderPipelineDescriptor = {
        label: 'starwell-beams-pipeline',
        layout: pipelineLayout,
        vertex: { module, entryPoint: 'vs' },
        fragment: {
          module,
          entryPoint: 'fs',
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
        primitive: { topology: 'triangle-strip', cullMode: 'none' },
      };
      return createSharedColorPipelines(device, pipelineDesc, () => this.#initToken !== token);
    };

    let useF16 = wantsF16;
    let pipelines: Awaited<ReturnType<typeof compilePair>>;
    if (wantsF16) {
      try {
        pipelines = await compilePair(true);
      } catch (err) {
        if (this.#initToken !== token) return;
        useF16 = false;
        pipelines = await compilePair(false);
        void err;
      }
    } else {
      pipelines = await compilePair(false);
    }
    if (!pipelines || this.#initToken !== token) return;

    let uniformBuffer: GPUBuffer | null = null;
    let storageBuffer: GPUBuffer | null = null;
    try {
      uniformBuffer = device.createBuffer({
        label: 'starwell-beams-uniforms',
        size: STARWELL_BEAMS_UNIFORM_BYTES,
        usage: GPU_USAGE_UNIFORM | GPU_USAGE_COPY_DST,
      });
      storageBuffer = device.createBuffer({
        label: 'starwell-beams-storage',
        size: STARWELL_BEAMS_STORAGE_BYTES,
        usage: GPU_USAGE_STORAGE | GPU_USAGE_COPY_DST,
      });
    } catch (err) {
      safeDestroy(uniformBuffer);
      safeDestroy(storageBuffer);
      throw err;
    }

    if (this.#initToken !== token) {
      safeDestroy(uniformBuffer);
      safeDestroy(storageBuffer);
      return;
    }

    this.#device = device;
    this.#layout = layout;
    this.#uniformBuffer = uniformBuffer;
    this.#storageBuffer = storageBuffer;
    this.#pipeline = pipelines.depthless;
    this.#readOnlyDepthPipeline = pipelines.readOnlyDepth;
    this.#hasUploadedUniforms = false;
    this.#uploadedInstanceCount = -1;
    this.lastUploadedBytes = 0;
    this.usingF16 = useF16;
  }

  #ensureBindGroup(
    device: GPUDevice,
    frameUniforms: GPUBuffer,
    depthView: GPUTextureView,
  ): GPUBindGroup | null {
    if (!this.#layout || !this.#uniformBuffer || !this.#storageBuffer) return null;
    if (
      this.#bindGroup &&
      this.#boundFrameUniforms === frameUniforms &&
      this.#boundDepthView === depthView
    ) {
      return this.#bindGroup;
    }
    this.#bindGroup = device.createBindGroup({
      label: 'starwell-beams-bg',
      layout: this.#layout,
      entries: [
        { binding: 0, resource: { buffer: frameUniforms } },
        { binding: 1, resource: { buffer: this.#uniformBuffer } },
        { binding: 2, resource: { buffer: this.#storageBuffer } },
        { binding: 3, resource: depthView },
      ],
    });
    this.#boundFrameUniforms = frameUniforms;
    this.#boundDepthView = depthView;
    return this.#bindGroup;
  }

  encode(ctx: FrameContext): void {
    this.lastCoalesced = false;
    this.lastInstanceCount = 0;
    this.lastUploadedBytes = 0;

    const device = this.#device;
    const uniformBuffer = this.#uniformBuffer;
    const storageBuffer = this.#storageBuffer;
    const ring = ctx?.ring ?? this.#ring;
    if (
      !device ||
      !this.#pipeline ||
      !uniformBuffer ||
      !storageBuffer ||
      !ring ||
      !ctx?.view ||
      !ctx.frameUniforms ||
      !ctx.depthView
    ) {
      this.lastSkipReason = 'uninitialized';
      return;
    }

    const hifiCtx = ctx as HifiFrameContext;
    const shared = hifiCtx.sharedColorPass;
    const sharedPipeline = resolveSharedColorPipeline(
      shared,
      this.#pipeline,
      this.#readOnlyDepthPipeline,
    );
    const canCoalesce = Boolean(shared?.encoder && sharedPipeline);
    if (
      !canCoalesce &&
      (!ctx.colorView || !ctx.encoder || typeof ctx.encoder.beginRenderPass !== 'function')
    ) {
      this.lastSkipReason = 'uninitialized';
      return;
    }

    if (!this.#active) {
      this.lastSkipReason = 'inactive';
      return;
    }

    if (
      !Number.isFinite(ctx.width) ||
      !Number.isFinite(ctx.height) ||
      ctx.width <= 0 ||
      ctx.height <= 0
    ) {
      this.lastSkipReason = 'zero-viewport';
      return;
    }

    if (this.#beams.length === 0) {
      this.lastSkipReason = 'empty';
      return;
    }

    const airDensity = Number.isFinite(ring.atmosphere?.density) ? ring.atmosphere.density : 0;
    if (airDensity <= 0.005) {
      this.lastSkipReason = 'vacuum';
      return;
    }

    const instanceCount = packStarwellBeamsInto(
      this.#uniformScratch,
      this.#storageScratch,
      this.#beams,
      ctx.view,
      ring.circumferenceM,
      ctx.timeS,
      this.#reducedMotion,
      CAM_RIGHT_FALLBACK,
      CAM_UP_FALLBACK,
      this.#skyLight,
      airDensity,
      ring,
    );

    if (instanceCount <= 0) {
      this.lastSkipReason = 'empty';
      return;
    }

    const bindGroup = this.#ensureBindGroup(device, ctx.frameUniforms, ctx.depthView);
    if (!bindGroup) {
      this.lastSkipReason = 'uninitialized';
      return;
    }

    let uniformChanged = !this.#hasUploadedUniforms;
    if (!uniformChanged) {
      for (let i = 0; i < STARWELL_BEAMS_UNIFORM_FLOATS; i++) {
        if (this.#uniformWords[i] !== this.#uploadedUniformWords[i]) {
          uniformChanged = true;
          break;
        }
      }
    }
    if (uniformChanged) {
      this.#uploadedUniformWords.set(this.#uniformWords);
      this.#hasUploadedUniforms = true;
      device.queue.writeBuffer(uniformBuffer, 0, this.#uniformScratch);
      this.lastUploadedBytes += STARWELL_BEAMS_UNIFORM_BYTES;
    }

    const storageWordCount = instanceCount * 8;
    let storageChanged = this.#uploadedInstanceCount !== instanceCount;
    if (!storageChanged) {
      for (let i = 0; i < storageWordCount; i++) {
        if (this.#storageWords[i] !== this.#uploadedStorageWords[i]) {
          storageChanged = true;
          break;
        }
      }
    }
    if (storageChanged) {
      for (let i = 0; i < storageWordCount; i++) {
        this.#uploadedStorageWords[i] = this.#storageWords[i] as number;
      }
      this.#uploadedInstanceCount = instanceCount;
      device.queue.writeBuffer(storageBuffer, 0, this.#storageScratch, 0, storageWordCount);
      this.lastUploadedBytes += storageWordCount * 4;
    }

    if (canCoalesce && shared && sharedPipeline) {
      const rp = shared.encoder;
      this.lastCoalesced = true;
      this.lastInstanceCount = instanceCount;
      this.lastSkipReason = 'ok';
      applySharedColorViewport(
        rp,
        hifiCtx.targets?.internalWidth,
        hifiCtx.targets?.internalHeight,
        ctx.width,
        ctx.height,
      );
      rp.setPipeline(sharedPipeline);
      rp.setBindGroup(0, bindGroup);
      rp.draw(4, instanceCount, 0, 0);
      return;
    }

    let rp: GPURenderPassEncoder | null = null;
    try {
      this.#colorAttachment.view = ctx.colorView;
      rp = ctx.encoder.beginRenderPass(this.#passDesc);
      applySharedColorViewport(
        rp,
        hifiCtx.targets?.internalWidth,
        hifiCtx.targets?.internalHeight,
        ctx.width,
        ctx.height,
      );
      rp.setPipeline(this.#pipeline);
      rp.setBindGroup(0, bindGroup);
      rp.draw(4, instanceCount, 0, 0);
    } finally {
      try {
        rp?.end();
      } finally {
        this.#colorAttachment.view = undefined as unknown as GPUTextureView;
      }
    }

    this.lastInstanceCount = instanceCount;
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
    this.#device = null;
    this.#ring = null;
    this.#beams = [];
    this.#colorAttachment.view = undefined as unknown as GPUTextureView;
    safeDestroy(uniformBuffer);
    safeDestroy(storageBuffer);
    this.#hasUploadedUniforms = false;
    this.#uploadedInstanceCount = -1;
    this.lastInstanceCount = 0;
    this.lastCoalesced = false;
    this.lastUploadedBytes = 0;
    this.lastSkipReason = 'uninitialized';
    this.usingF16 = false;
  }
}

export const createStarwellBeamsPass: RenderPassFactory = () => new StarwellBeamsPass();
export default createStarwellBeamsPass;
