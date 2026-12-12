// Auto-discovered M6 Rim-Port Spinward Launch Plumes & Orbital Ascent Contrails render pass
// (`?flags=rim-launch-plumes`, unused order 339 = PASS_ORDER.clouds + 29,
// docs/design/29-leaving-the-ring.md, Refs #1394, Refs #2219).
// Coalesces into `ctx.sharedColorPass` via `createSharedColorPipelines`/`resolveSharedColorPipeline`,
// pairs standalone `beginRenderPass` with `applySharedColorViewport(rp, w, h)`, uses `shader-f16`
// + `f32` fallback, fast elevation-band & Option B barrel early-outs strictly before `depthTex` load,
// zero per-frame allocations, zero raw `performance.now()` in `encode()`, and exact 0-byte `reducedMotion` freeze.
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
import { CYLINDER_LIGHT_SOURCES_FLAG } from '../sky/cylinder-sources.ts';
import { composeWgsl } from '../wgsl/index.ts';
import {
  createRimLaunchPackResult,
  createRimLaunchScratch,
  packRimLaunchPlumesInto,
} from './model.ts';
import rimLaunchBodyWgsl from './rim-launch-plumes.wgsl?raw';
import {
  RIM_LAUNCH_PLUMES_FLAG,
  RIM_LAUNCH_PLUMES_PASS_ORDER,
  RIM_LAUNCH_PLUMES_UNIFORM_BYTES,
  RIM_LAUNCH_PLUMES_UNIFORM_FLOATS,
  type RimLaunchHabitatMode,
  type RimLaunchOptions,
  type RimLaunchOverride,
  type RimLaunchSkipReason,
} from './types.ts';

// Numeric WebGPU bitflags so Node unit tests run cleanly without DOM/WebGPU globals.
const SHADER_STAGE_VERTEX = 0x1;
const SHADER_STAGE_FRAGMENT = 0x2;
const BUFFER_USAGE_COPY_DST = 0x8;
const BUFFER_USAGE_UNIFORM = 0x40;

/** Feature flag gating this pass (`?flags=rim-launch-plumes`). */
export const flag = RIM_LAUNCH_PLUMES_FLAG;
export { RIM_LAUNCH_PLUMES_PASS_ORDER };

const F32_ALIAS_WGSL = 'alias rl_f = f32;\nalias rl_vec3 = vec3<f32>;';
const F16_ALIAS_WGSL = 'enable f16;\nalias rl_f = f16;\nalias rl_vec3 = vec3<f16>;';

/** Builds composed `shader-f16` or `f32` WGSL source for `RimLaunchPlumesPass`. */
export function buildRimLaunchPlumesShaderWgsl(useF16 = false): string {
  return composeWgsl(
    useF16 ? F16_ALIAS_WGSL : F32_ALIAS_WGSL,
    FRAME_UNIFORMS_WGSL,
    rimLaunchBodyWgsl,
  );
}

/** Full composed `f32` WGSL source for `RimLaunchPlumesPass`. */
export const RIM_LAUNCH_PLUMES_SHADER_WGSL = buildRimLaunchPlumesShaderWgsl(false);

/** Full composed `shader-f16` WGSL source for `RimLaunchPlumesPass`. */
export const RIM_LAUNCH_PLUMES_SHADER_F16_WGSL = buildRimLaunchPlumesShaderWgsl(true);

function safeDestroy(resource: { destroy(): void } | null | undefined): void {
  if (!resource) return;
  try {
    resource.destroy();
  } catch {
    // Ignore lost-device cleanup errors during teardown.
  }
}

async function createRenderPipelineCompat(
  device: GPUDevice,
  desc: GPURenderPipelineDescriptor,
): Promise<GPURenderPipeline> {
  return typeof device.createRenderPipelineAsync === 'function'
    ? device.createRenderPipelineAsync(desc)
    : device.createRenderPipeline(desc);
}

export class RimLaunchPlumesPass implements RenderPass {
  /** `?flags=cylinder-light-sources`: a closed cylinder's light comes from its own sources (`frameLightAtInto`), as the frame light does. */
  #cylinderSources = false;

  /** Called by the Renderer with the page flags each time the pass is mounted, before its first `encode`. */
  setRenderFlags(flags: ReadonlySet<string>): void {
    this.#cylinderSources = flags.has(CYLINDER_LIGHT_SOURCES_FLAG);
  }

  readonly name = 'rim-launch-plumes';
  readonly order = RIM_LAUNCH_PLUMES_PASS_ORDER;

  #initToken = 0;
  #device: GPUDevice | null = null;
  #pipeline: GPURenderPipeline | null = null;
  #readOnlyDepthPipeline: GPURenderPipeline | null = null;
  #layout: GPUBindGroupLayout | null = null;
  #paramsBuffer: GPUBuffer | null = null;
  #bindGroup: GPUBindGroup | null = null;
  #boundFrameUniforms: GPUBuffer | null = null;
  #boundDepthView: GPUTextureView | null = null;
  #ring: RingSpec | null = null;
  #reducedMotion: boolean;
  #override: RimLaunchOverride | null;
  #destroyed = false;
  #usingF16 = false;

  readonly #uniforms = new Float32Array(RIM_LAUNCH_PLUMES_UNIFORM_FLOATS);
  readonly #uniformsU32 = new Uint32Array(
    this.#uniforms.buffer,
    this.#uniforms.byteOffset,
    RIM_LAUNCH_PLUMES_UNIFORM_FLOATS,
  );
  readonly #lastUploadedUniforms = new Uint32Array(RIM_LAUNCH_PLUMES_UNIFORM_FLOATS);
  #hasUploadedUniforms = false;
  readonly #scratch = createRimLaunchScratch();
  readonly #packResult = createRimLaunchPackResult();

  readonly #colorAttachment: GPURenderPassColorAttachment = {
    view: undefined as unknown as GPUTextureView,
    loadOp: 'load',
    storeOp: 'store',
  };
  readonly #depthAttachment: GPURenderPassDepthStencilAttachment = {
    view: undefined as unknown as GPUTextureView,
    depthReadOnly: true,
  };

  readonly #passDesc: GPURenderPassDescriptor = {
    label: 'rim-launch-plumes',
    colorAttachments: [this.#colorAttachment],
    depthStencilAttachment: this.#depthAttachment,
  };

  lastDrawCalls = 0;
  lastCoalesced = false;
  lastSkipReason: RimLaunchSkipReason = 'uninitialized';
  lastHabitatMode: RimLaunchHabitatMode | null = null;
  lastBandPairs = 0;
  lastAirFactor = 0;
  lastUploadedBytes = 0;
  lastUsedF16 = false;

  constructor(opts: RimLaunchOptions = {}) {
    this.#reducedMotion = opts.reducedMotion === true;
    this.#override = opts.initialOverride ?? null;
  }

  get usingF16(): boolean {
    return this.#usingF16;
  }

  setReducedMotion(reduced: boolean): void {
    this.#reducedMotion = reduced === true;
  }

  setOverride(override: RimLaunchOverride | null): void {
    this.#override = override;
  }

  async init(device: GPUDevice, ring?: RingSpec): Promise<void> {
    const token = ++this.#initToken;
    this.#destroyed = false;
    if (ring) this.#ring = ring;
    this.#device = null;
    this.#pipeline = null;
    this.#readOnlyDepthPipeline = null;
    this.#layout = null;
    this.#bindGroup = null;
    this.#boundFrameUniforms = null;
    this.#boundDepthView = null;
    safeDestroy(this.#paramsBuffer);
    this.#paramsBuffer = null;
    this.#usingF16 = false;
    this.lastUsedF16 = false;
    this.lastUploadedBytes = 0;
    this.#hasUploadedUniforms = false;

    let paramsBuffer: GPUBuffer | null = null;
    try {
      const layout = device.createBindGroupLayout({
        label: 'rim-launch-plumes',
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
            visibility: SHADER_STAGE_VERTEX | SHADER_STAGE_FRAGMENT,
            texture: { sampleType: 'depth', viewDimension: '2d' },
          },
        ],
      });
      const pipelineLayout = device.createPipelineLayout({
        label: 'rim-launch-plumes',
        bindGroupLayouts: [layout],
      });
      const targets: GPUColorTargetState[] = [
        {
          format: SCENE_COLOR_FORMAT,
          blend: {
            color: { srcFactor: 'one', dstFactor: 'one', operation: 'add' },
            alpha: { srcFactor: 'zero', dstFactor: 'one', operation: 'add' },
          },
        },
      ];
      const primitive: GPUPrimitiveState = { topology: 'triangle-list', cullMode: 'none' };

      const compilePipelines = async (
        useF16: boolean,
      ): Promise<{ depthless: GPURenderPipeline; readOnlyDepth: GPURenderPipeline } | null> => {
        const module = device.createShaderModule({
          label: useF16 ? 'rim-launch-plumes-f16' : 'rim-launch-plumes-f32',
          code: useF16 ? RIM_LAUNCH_PLUMES_SHADER_F16_WGSL : RIM_LAUNCH_PLUMES_SHADER_WGSL,
        });
        const depthless = await createRenderPipelineCompat(device, {
          label: 'rim-launch-plumes',
          layout: pipelineLayout,
          vertex: { module, entryPoint: 'vs_main', constants: { RL_HW_DEPTH: 0 } },
          fragment: { module, entryPoint: 'fs_main', constants: { RL_HW_DEPTH: 0 }, targets },
          primitive,
        });
        if (this.#destroyed || token !== this.#initToken) {
          return null;
        }
        const readOnlyDepth = await createRenderPipelineCompat(device, {
          label: 'rim-launch-plumes (ro-depth)',
          layout: pipelineLayout,
          vertex: { module, entryPoint: 'vs_main', constants: { RL_HW_DEPTH: 1 } },
          fragment: { module, entryPoint: 'fs_main', constants: { RL_HW_DEPTH: 1 }, targets },
          primitive,
          depthStencil: {
            format: SCENE_DEPTH_FORMAT,
            depthWriteEnabled: false,
            depthCompare: 'greater-equal',
          },
        });
        if (this.#destroyed || token !== this.#initToken) {
          return null;
        }
        return { depthless, readOnlyDepth };
      };

      const wantF16 = device.features?.has('shader-f16') === true;
      let usedF16 = wantF16;
      let compiled: { depthless: GPURenderPipeline; readOnlyDepth: GPURenderPipeline } | null =
        null;
      if (wantF16) {
        try {
          compiled = await compilePipelines(true);
        } catch {
          if (this.#destroyed || token !== this.#initToken) return;
          usedF16 = false;
          compiled = await compilePipelines(false);
        }
      } else {
        compiled = await compilePipelines(false);
      }
      if (!compiled || this.#destroyed || token !== this.#initToken) {
        return;
      }

      paramsBuffer = device.createBuffer({
        label: 'rim-launch-plumes-params',
        size: RIM_LAUNCH_PLUMES_UNIFORM_BYTES,
        usage: BUFFER_USAGE_UNIFORM | BUFFER_USAGE_COPY_DST,
      });
      if (this.#destroyed || token !== this.#initToken) {
        return;
      }

      this.#device = device;
      this.#layout = layout;
      this.#pipeline = compiled.depthless;
      this.#readOnlyDepthPipeline = compiled.readOnlyDepth;
      this.#paramsBuffer = paramsBuffer;
      this.#usingF16 = usedF16;
      this.lastUsedF16 = usedF16;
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
    this.lastUsedF16 = this.#usingF16;

    const device = this.#device;
    const layout = this.#layout;
    const paramsBuffer = this.#paramsBuffer;
    const pipeline = this.#pipeline;
    const ring = ctx?.ring ?? this.#ring;
    const depthView = ctx?.depthView;
    const hifi = ctx as HifiFrameContext;
    const shared = hifi?.sharedColorPass;
    const sharedPipe =
      pipeline && resolveSharedColorPipeline(shared, pipeline, this.#readOnlyDepthPipeline);
    if (
      this.#destroyed ||
      !device ||
      !layout ||
      !paramsBuffer ||
      !pipeline ||
      !ring ||
      !ctx?.view ||
      !depthView ||
      !ctx.frameUniforms ||
      (!sharedPipe &&
        (!ctx.colorView || !ctx.encoder || typeof ctx.encoder.beginRenderPass !== 'function'))
    ) {
      this.lastSkipReason = 'uninitialized';
      this.lastHabitatMode = null;
      this.lastBandPairs = 0;
      this.lastAirFactor = 0;
      return;
    }

    const targetW = hifi.targets?.internalWidth;
    const targetH = hifi.targets?.internalHeight;
    const rawW =
      targetW !== undefined && Number.isFinite(targetW) && targetW >= 1 ? targetW : ctx.width;
    const rawH =
      targetH !== undefined && Number.isFinite(targetH) && targetH >= 1 ? targetH : ctx.height;
    const w = Number.isFinite(rawW) && rawW >= 1 ? Math.floor(rawW) : 0;
    const h = Number.isFinite(rawH) && rawH >= 1 ? Math.floor(rawH) : 0;
    const lightTimeS = Number.isFinite(ctx.view.timeS) ? ctx.view.timeS : ctx.timeS;

    const pack = packRimLaunchPlumesInto(
      ring,
      ctx.view,
      lightTimeS,
      w,
      h,
      this.#reducedMotion,
      this.#override,
      this.#scratch,
      this.#uniforms,
      this.#cylinderSources,
      this.#packResult,
    );

    this.lastSkipReason = pack.reason;
    this.lastHabitatMode = pack.mode;
    this.lastBandPairs = pack.bandPairs;
    this.lastAirFactor = pack.airFactor;

    if (!pack.active) {
      return;
    }

    let uniformsDirty = !this.#hasUploadedUniforms;
    if (!uniformsDirty) {
      for (let i = 0; i < RIM_LAUNCH_PLUMES_UNIFORM_FLOATS; i++) {
        if (this.#uniformsU32[i] !== this.#lastUploadedUniforms[i]) {
          uniformsDirty = true;
          break;
        }
      }
    }
    if (uniformsDirty) {
      device.queue.writeBuffer(
        paramsBuffer,
        0,
        this.#uniforms.buffer,
        this.#uniforms.byteOffset,
        RIM_LAUNCH_PLUMES_UNIFORM_BYTES,
      );
      this.#lastUploadedUniforms.set(this.#uniformsU32);
      this.#hasUploadedUniforms = true;
      this.lastUploadedBytes = RIM_LAUNCH_PLUMES_UNIFORM_BYTES;
    }

    if (
      !this.#bindGroup ||
      this.#boundFrameUniforms !== ctx.frameUniforms ||
      this.#boundDepthView !== depthView
    ) {
      this.#bindGroup = device.createBindGroup({
        label: 'rim-launch-plumes',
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
      shared.encoder.draw(3, 1, 0, 0);
      this.lastCoalesced = true;
      this.lastDrawCalls = 1;
      return;
    }

    const standalonePipe = this.#readOnlyDepthPipeline ?? pipeline;
    let rp: GPURenderPassEncoder | null = null;
    try {
      this.#colorAttachment.view = ctx.colorView;
      this.#depthAttachment.view = depthView;
      rp = ctx.encoder.beginRenderPass(this.#passDesc);
      applySharedColorViewport(rp, targetW, targetH, ctx.width, ctx.height);
      rp.setPipeline(standalonePipe);
      rp.setBindGroup(0, this.#bindGroup);
      rp.draw(3, 1, 0, 0);
      this.lastDrawCalls = 1;
    } finally {
      try {
        rp?.end();
      } finally {
        this.#colorAttachment.view = undefined as unknown as GPUTextureView;
        this.#depthAttachment.view = undefined as unknown as GPUTextureView;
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
    this.#layout = null;
    this.#bindGroup = null;
    this.#boundFrameUniforms = null;
    this.#boundDepthView = null;
    this.#colorAttachment.view = undefined as unknown as GPUTextureView;
    this.#depthAttachment.view = undefined as unknown as GPUTextureView;
    this.#device = null;
    this.#usingF16 = false;
    this.lastUsedF16 = false;
    this.lastUploadedBytes = 0;
    this.#hasUploadedUniforms = false;
  }
}

export const createRimLaunchPlumesPass: RenderPassFactory = () => new RimLaunchPlumesPass();

export default createRimLaunchPlumesPass;
