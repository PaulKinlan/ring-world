// Auto-discovered M6 Builders' Inter-Ring Jump Gate & Wormhole Portal render pass
// (`?flags=builders-gate`, unused order 337 = PASS_ORDER.clouds + 27,
// docs/design/29-leaving-the-ring.md, Refs #1394, Refs #2219).
// Coalesces cleanly into depthless & `hasReadOnlyDepth` `ctx.sharedColorPass` via
// `createSharedColorPipelines`/`resolveSharedColorPipeline`, pairs standalone `beginRenderPass`
// with 5-arg `applySharedColorViewport`, uses automatic `shader-f16` + `f32` fallback,
// fast angular-cone & O'Neill Option B barrel early-outs strictly before `textureLoad(depthTex)`,
// CPU frustum culling (exact 0 draws when looking away), zero per-frame allocations,
// zero raw `performance.now()` in `encode()`, and exact 0-byte `reducedMotion` freeze.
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
  READ_ONLY_DEPTH_STENCIL,
  resolveSharedColorPipeline,
} from '../frame/hifi-hooks.ts';
import { SCENE_COLOR_FORMAT } from '../frame/targets.ts';
import { CYLINDER_LIGHT_SOURCES_FLAG } from '../sky/cylinder-sources.ts';
import { composeWgsl } from '../wgsl/index.ts';
import buildersGateBodyWgsl from './builders-gate.wgsl?raw';
import {
  createBuildersGatePackResult,
  createBuildersGateScratch,
  packBuildersGateInto,
} from './model.ts';
import {
  BUILDERS_GATE_FLAG,
  BUILDERS_GATE_MAX_HDR,
  BUILDERS_GATE_PASS_ORDER,
  BUILDERS_GATE_UNIFORM_BYTES,
  BUILDERS_GATE_UNIFORM_FLOATS,
  type BuildersGateHabitatMode,
  type BuildersGateOptions,
  type BuildersGateSkipReason,
  type BuildersGateState,
} from './types.ts';

// Numeric WebGPU bitflags so Node unit tests run cleanly without DOM/WebGPU globals.
const SHADER_STAGE_VERTEX = 0x1;
const SHADER_STAGE_FRAGMENT = 0x2;
const BUFFER_USAGE_COPY_DST = 0x8;
const BUFFER_USAGE_UNIFORM = 0x40;

/** Feature flag gating this pass (`?flags=builders-gate`). */
export const flag = BUILDERS_GATE_FLAG;
export { BUILDERS_GATE_MAX_HDR, BUILDERS_GATE_PASS_ORDER, type BuildersGateOptions };

const F32_ALIAS_WGSL = 'alias bg_f = f32;\nalias bg_vec3 = vec3<f32>;';
const F16_ALIAS_WGSL = 'enable f16;\nalias bg_f = f16;\nalias bg_vec3 = vec3<f16>;';

/** Full composed `f32` WGSL source for `BuildersGatePass`. */
export const BUILDERS_GATE_SHADER_WGSL = composeWgsl(
  F32_ALIAS_WGSL,
  FRAME_UNIFORMS_WGSL,
  buildersGateBodyWgsl,
);

/** Full composed `shader-f16` WGSL source for `BuildersGatePass`. */
export const BUILDERS_GATE_SHADER_F16_WGSL = composeWgsl(
  F16_ALIAS_WGSL,
  FRAME_UNIFORMS_WGSL,
  buildersGateBodyWgsl,
);

function createPipeline(
  device: GPUDevice,
  desc: GPURenderPipelineDescriptor,
): Promise<GPURenderPipeline> {
  if (typeof device.createRenderPipelineAsync === 'function') {
    return device.createRenderPipelineAsync(desc);
  }
  return Promise.resolve(device.createRenderPipeline(desc));
}

function safeDestroy(resource: { destroy(): void } | null | undefined): void {
  if (!resource) return;
  try {
    resource.destroy();
  } catch {
    // Ignore lost-device cleanup errors during teardown.
  }
}

export class BuildersGatePass implements RenderPass {
  /** `?flags=cylinder-light-sources`: a closed cylinder's light comes from its own sources (`frameLightAtInto`), as the frame light does. */
  #cylinderSources = false;

  /** Called by the Renderer with the page flags each time the pass is mounted, before its first `encode`. */
  setRenderFlags(flags: ReadonlySet<string>): void {
    this.#cylinderSources = flags.has(CYLINDER_LIGHT_SOURCES_FLAG);
  }

  readonly name = 'builders-gate';
  readonly order = BUILDERS_GATE_PASS_ORDER;

  #initToken = 0;
  #device: GPUDevice | null = null;
  #pipeline: GPURenderPipeline | null = null;
  #readOnlyDepthPipeline: GPURenderPipeline | null = null;
  #readOnlyHwDepthPipeline: GPURenderPipeline | null = null;
  #layout: GPUBindGroupLayout | null = null;
  #paramsBuffer: GPUBuffer | null = null;
  #bindGroup: GPUBindGroup | null = null;
  #boundFrameUniforms: GPUBuffer | null = null;
  #boundDepthView: GPUTextureView | null = null;
  #ring: RingSpec | null = null;
  #reducedMotion: boolean;
  #state: BuildersGateState | null;
  #destroyed = false;
  #usingF16 = false;

  readonly #uniforms = new Float32Array(BUILDERS_GATE_UNIFORM_FLOATS);
  readonly #lastUploadedUniforms = new Float32Array(BUILDERS_GATE_UNIFORM_FLOATS);
  #hasUploadedUniforms = false;
  readonly #scratch = createBuildersGateScratch();
  readonly #packResult = createBuildersGatePackResult();

  readonly #colorAttachment: GPURenderPassColorAttachment = {
    view: undefined as unknown as GPUTextureView,
    loadOp: 'load',
    storeOp: 'store',
  };

  readonly #passDesc: GPURenderPassDescriptor = {
    label: 'builders-gate',
    colorAttachments: [this.#colorAttachment],
  };

  lastDrawCalls = 0;
  lastCoalesced = false;
  lastUsedF16 = false;
  lastUploadedBytes = 0;
  lastSkipReason: BuildersGateSkipReason = 'uninitialized';
  lastHabitatMode: BuildersGateHabitatMode | null = null;
  lastBandPairs = 0;
  lastCharge = 0;
  lastJumpProgress = 0;

  constructor(opts: BuildersGateOptions = {}) {
    this.#reducedMotion = opts.reducedMotion === true;
    this.#state = opts.initialState ?? null;
  }

  get usingF16(): boolean {
    return this.#usingF16;
  }

  get reducedMotion(): boolean {
    return this.#reducedMotion;
  }

  setReducedMotion(reduced: boolean): void {
    this.#reducedMotion = reduced === true;
  }

  setGateState(state: BuildersGateState | null): void {
    this.#state = state;
  }

  async init(device: GPUDevice, ring?: RingSpec): Promise<void> {
    const token = ++this.#initToken;
    this.#destroyed = false;
    if (ring) this.#ring = ring;
    this.#device = null;
    this.#pipeline = null;
    this.#readOnlyDepthPipeline = null;
    this.#readOnlyHwDepthPipeline = null;
    this.#layout = null;
    this.#bindGroup = null;
    this.#boundFrameUniforms = null;
    this.#boundDepthView = null;
    safeDestroy(this.#paramsBuffer);
    this.#paramsBuffer = null;

    let paramsBuffer: GPUBuffer | null = null;
    try {
      const hasF16 = device.features?.has('shader-f16') === true;
      const module = device.createShaderModule({
        label: hasF16 ? 'builders-gate-f16' : 'builders-gate-f32',
        code: hasF16 ? BUILDERS_GATE_SHADER_F16_WGSL : BUILDERS_GATE_SHADER_WGSL,
      });
      const layout = device.createBindGroupLayout({
        label: 'builders-gate',
        entries: [
          {
            binding: 0,
            visibility: SHADER_STAGE_VERTEX | SHADER_STAGE_FRAGMENT,
            buffer: { type: 'uniform' },
          },
          {
            binding: 1,
            visibility: SHADER_STAGE_VERTEX | SHADER_STAGE_FRAGMENT,
            buffer: { type: 'uniform' },
          },
          {
            binding: 2,
            visibility: SHADER_STAGE_FRAGMENT,
            texture: { sampleType: 'depth', viewDimension: '2d' },
          },
        ],
      });
      const pipelineLayout = device.createPipelineLayout({
        label: 'builders-gate',
        bindGroupLayouts: [layout],
      });
      const baseDesc: GPURenderPipelineDescriptor = {
        label: 'builders-gate',
        layout: pipelineLayout,
        vertex: { module, entryPoint: 'vs_main' },
        fragment: {
          module,
          entryPoint: 'fs_main',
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
      };
      const pipelines = await createSharedColorPipelines(
        device,
        baseDesc,
        () => this.#destroyed || token !== this.#initToken,
      );

      if (!pipelines || this.#destroyed || token !== this.#initToken) {
        return;
      }

      const readOnlyHwDepth = await createPipeline(device, {
        ...baseDesc,
        label: 'builders-gate (ro-depth hw-z)',
        fragment: baseDesc.fragment
          ? { ...baseDesc.fragment, constants: { BG_HW_DEPTH: 1 } }
          : undefined,
        depthStencil: { ...READ_ONLY_DEPTH_STENCIL, depthCompare: 'greater-equal' },
      });

      if (this.#destroyed || token !== this.#initToken) {
        return;
      }

      paramsBuffer = device.createBuffer({
        label: 'builders-gate-params',
        size: BUILDERS_GATE_UNIFORM_BYTES,
        usage: BUFFER_USAGE_UNIFORM | BUFFER_USAGE_COPY_DST,
      });

      this.#device = device;
      this.#layout = layout;
      this.#pipeline = pipelines.depthless;
      this.#readOnlyDepthPipeline = pipelines.readOnlyDepth;
      this.#readOnlyHwDepthPipeline = readOnlyHwDepth;
      this.#paramsBuffer = paramsBuffer;
      this.#usingF16 = hasF16;
      this.lastUsedF16 = hasF16;
      this.#hasUploadedUniforms = false;
      paramsBuffer = null;
    } finally {
      safeDestroy(paramsBuffer);
    }
  }

  setRing(ring: RingSpec): void {
    this.#ring = ring;
  }

  encode(ctx: FrameContext): void {
    this.lastDrawCalls = 0;
    this.lastCoalesced = false;
    this.lastUploadedBytes = 0;

    const device = this.#device;
    const layout = this.#layout;
    const paramsBuffer = this.#paramsBuffer;
    const pipeline = this.#pipeline;
    if (!device || !layout || !paramsBuffer || !pipeline || !ctx?.view) {
      this.lastSkipReason = 'uninitialized';
      return;
    }

    const ring = ctx.ring ?? this.#ring;
    if (!ring) {
      this.lastSkipReason = 'uninitialized';
      return;
    }

    const hifi = ctx as HifiFrameContext;
    const targetW = hifi.targets?.internalWidth;
    const targetH = hifi.targets?.internalHeight;
    const rawW =
      targetW !== undefined && Number.isFinite(targetW) && targetW >= 1 ? targetW : ctx.width;
    const rawH =
      targetH !== undefined && Number.isFinite(targetH) && targetH >= 1 ? targetH : ctx.height;
    const w = Number.isFinite(rawW) && rawW >= 1 ? Math.floor(rawW) : 0;
    const h = Number.isFinite(rawH) && rawH >= 1 ? Math.floor(rawH) : 0;
    const lightTimeS = Number.isFinite(ctx.view.timeS) ? ctx.view.timeS : ctx.timeS;

    const pack = packBuildersGateInto(
      ring,
      ctx.view,
      lightTimeS,
      w,
      h,
      this.#reducedMotion,
      this.#state,
      this.#scratch,
      this.#uniforms,
      this.#cylinderSources,
      this.#packResult,
    );

    this.lastSkipReason = pack.reason;
    this.lastHabitatMode = pack.mode;
    this.lastBandPairs = pack.bandPairs;
    this.lastCharge = pack.charge;
    this.lastJumpProgress = pack.jumpProgress;

    if (!pack.active) {
      return;
    }

    const depthView = ctx.depthView;
    const shared = hifi.sharedColorPass;
    const roPipe =
      (this.#uniforms[23] ?? 1) < 0.65 && this.#readOnlyHwDepthPipeline
        ? this.#readOnlyHwDepthPipeline
        : this.#readOnlyDepthPipeline;
    const sharedPipe = resolveSharedColorPipeline(shared, pipeline, roPipe);
    if (
      !depthView ||
      !ctx.frameUniforms ||
      !ctx.colorView ||
      !ctx.encoder ||
      (!(shared && sharedPipe) && typeof ctx.encoder.beginRenderPass !== 'function')
    ) {
      this.lastSkipReason = 'uninitialized';
      return;
    }

    let uniformChanged = !this.#hasUploadedUniforms;
    if (!uniformChanged) {
      for (let i = 0; i < BUILDERS_GATE_UNIFORM_FLOATS; i++) {
        if (this.#uniforms[i] !== this.#lastUploadedUniforms[i]) {
          uniformChanged = true;
          break;
        }
      }
    }
    if (uniformChanged) {
      device.queue.writeBuffer(
        paramsBuffer,
        0,
        this.#uniforms.buffer,
        this.#uniforms.byteOffset,
        BUILDERS_GATE_UNIFORM_BYTES,
      );
      for (let i = 0; i < BUILDERS_GATE_UNIFORM_FLOATS; i++) {
        this.#lastUploadedUniforms[i] = this.#uniforms[i] as number;
      }
      this.#hasUploadedUniforms = true;
      this.lastUploadedBytes = BUILDERS_GATE_UNIFORM_BYTES;
    }

    if (
      !this.#bindGroup ||
      this.#boundFrameUniforms !== ctx.frameUniforms ||
      this.#boundDepthView !== depthView
    ) {
      this.#bindGroup = device.createBindGroup({
        label: 'builders-gate',
        layout,
        entries: [
          { binding: 0, resource: { buffer: ctx.frameUniforms } },
          { binding: 1, resource: { buffer: paramsBuffer } },
          { binding: 2, resource: depthView },
        ],
      });
      this.#boundFrameUniforms = ctx.frameUniforms;
      this.#boundDepthView = depthView;
    }

    if (shared && sharedPipe) {
      applySharedColorViewport(shared.encoder, targetW, targetH, ctx.width, ctx.height);
      shared.encoder.setPipeline(sharedPipe);
      shared.encoder.setBindGroup(0, this.#bindGroup);
      shared.encoder.draw(6, 1, 0, 0);
      this.lastCoalesced = true;
      this.lastDrawCalls = 1;
      return;
    }

    let rp: GPURenderPassEncoder | null = null;
    try {
      this.#colorAttachment.view = ctx.colorView;
      rp = ctx.encoder.beginRenderPass(this.#passDesc);
      applySharedColorViewport(rp, targetW, targetH, ctx.width, ctx.height);
      rp.setPipeline(pipeline);
      rp.setBindGroup(0, this.#bindGroup);
      rp.draw(6, 1, 0, 0);
      this.lastDrawCalls = 1;
    } finally {
      try {
        rp?.end();
      } finally {
        this.#colorAttachment.view = undefined as unknown as GPUTextureView;
      }
    }
  }

  destroy(): void {
    this.#destroyed = true;
    ++this.#initToken;
    safeDestroy(this.#paramsBuffer);
    this.#paramsBuffer = null;
    this.#pipeline = null;
    this.#readOnlyDepthPipeline = null;
    this.#readOnlyHwDepthPipeline = null;
    this.#layout = null;
    this.#bindGroup = null;
    this.#boundFrameUniforms = null;
    this.#boundDepthView = null;
    this.#colorAttachment.view = undefined as unknown as GPUTextureView;
    this.#device = null;
    this.#usingF16 = false;
    this.#hasUploadedUniforms = false;
    this.lastDrawCalls = 0;
    this.lastCoalesced = false;
    this.lastUsedF16 = false;
    this.lastUploadedBytes = 0;
    this.lastSkipReason = 'uninitialized';
  }
}

export function createBuildersGatePass(opts?: BuildersGateOptions): BuildersGatePass {
  return new BuildersGatePass(opts);
}

const buildersGatePassFactory: RenderPassFactory = () => createBuildersGatePass();
export default buildersGatePassFactory;
