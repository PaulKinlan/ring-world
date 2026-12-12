// Auto-discovered M6 Orbital Relay Constellation, High-Orbit Traffic Lanes & Solar-Mirror Glints
// render pass (`?flags=orbital-relays`, unused order 333 = PASS_ORDER.clouds + 23,
// docs/design/29-leaving-the-ring.md, Refs #1394, Refs #2219).
// Coalesces into `ctx.sharedColorPass` via `createSharedColorPipelines`/`resolveSharedColorPipeline`,
// pairs standalone `beginRenderPass` with `applySharedColorViewport(rp, w, h)` inside nested
// `try / finally`, uses `shader-f16` + `f32` fallback, fast elevation/lane/Option B early-outs
// strictly before `depthTex` load, zero per-frame allocations, zero raw `performance.now()` in `encode()`,
// and exact 0-byte `reducedMotion` freeze.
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
  createOrbitalRelaysPackResult,
  createOrbitalRelaysScratch,
  packOrbitalRelaysInto,
} from './model.ts';
import orbitalRelaysBodyWgsl from './orbital-relays.wgsl?raw';
import {
  ORBITAL_RELAYS_FLAG,
  ORBITAL_RELAYS_PASS_ORDER,
  ORBITAL_RELAYS_UNIFORM_BYTES,
  ORBITAL_RELAYS_UNIFORM_FLOATS,
  type OrbitalRelaysHabitatMode,
  type OrbitalRelaysOptions,
  type OrbitalRelaysOverride,
  type OrbitalRelaysSkipReason,
} from './types.ts';

// Numeric WebGPU bitflags so Node unit tests run cleanly without DOM/WebGPU globals.
const SHADER_STAGE_VERTEX = 0x1;
const SHADER_STAGE_FRAGMENT = 0x2;
const BUFFER_USAGE_COPY_DST = 0x8;
const BUFFER_USAGE_UNIFORM = 0x40;

/** Feature flag gating this pass (`?flags=orbital-relays`). */
export const flag = ORBITAL_RELAYS_FLAG;
export { ORBITAL_RELAYS_PASS_ORDER };

const F32_ALIAS_WGSL = 'alias or_f = f32;\nalias or_vec3 = vec3<f32>;';
const F16_ALIAS_WGSL = 'enable f16;\nalias or_f = f16;\nalias or_vec3 = vec3<f16>;';

/** Full composed `f32` WGSL source for `OrbitalRelaysPass`. */
export const ORBITAL_RELAYS_SHADER_WGSL = composeWgsl(
  F32_ALIAS_WGSL,
  FRAME_UNIFORMS_WGSL,
  orbitalRelaysBodyWgsl,
);

/** Full composed `shader-f16` WGSL source for `OrbitalRelaysPass`. */
export const ORBITAL_RELAYS_SHADER_F16_WGSL = composeWgsl(
  F16_ALIAS_WGSL,
  FRAME_UNIFORMS_WGSL,
  orbitalRelaysBodyWgsl,
);

function safeDestroy(resource: { destroy(): void } | null | undefined): void {
  if (!resource) return;
  try {
    resource.destroy();
  } catch {
    // Ignore lost-device cleanup errors during teardown.
  }
}

async function compilePipeline(
  device: GPUDevice,
  desc: GPURenderPipelineDescriptor,
): Promise<GPURenderPipeline> {
  if (typeof device.createRenderPipelineAsync === 'function') {
    return device.createRenderPipelineAsync(desc);
  }
  return device.createRenderPipeline(desc);
}

export class OrbitalRelaysPass implements RenderPass {
  /** `?flags=cylinder-light-sources`: a closed cylinder's light comes from its own sources (`frameLightAtInto`), as the frame light does. */
  #cylinderSources = false;

  /** Called by the Renderer with the page flags each time the pass is mounted, before its first `encode`. */
  setRenderFlags(flags: ReadonlySet<string>): void {
    this.#cylinderSources = flags.has(CYLINDER_LIGHT_SOURCES_FLAG);
  }

  readonly name = 'orbital-relays';
  readonly order = ORBITAL_RELAYS_PASS_ORDER;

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
  #override: OrbitalRelaysOverride | null;
  #destroyed = false;
  #usingF16 = false;

  readonly #uniforms = new Float32Array(ORBITAL_RELAYS_UNIFORM_FLOATS);
  readonly #lastUploadedUniforms = new Float32Array(ORBITAL_RELAYS_UNIFORM_FLOATS);
  #hasUploadedUniforms = false;
  readonly #scratch = createOrbitalRelaysScratch();
  readonly #packResult = createOrbitalRelaysPackResult();

  readonly #colorAttachment: GPURenderPassColorAttachment = {
    view: undefined as unknown as GPUTextureView,
    loadOp: 'load',
    storeOp: 'store',
  };

  readonly #passDesc: GPURenderPassDescriptor = {
    label: 'orbital-relays',
    colorAttachments: [this.#colorAttachment],
  };

  lastDrawCalls = 0;
  lastCoalesced = false;
  lastUsedF16 = false;
  lastUploadedBytes = 0;
  lastSkipReason: OrbitalRelaysSkipReason = 'uninitialized';
  lastHabitatMode: OrbitalRelaysHabitatMode | null = null;
  lastBandPairs = 0;
  lastSunlitFactor = 0;

  constructor(opts: OrbitalRelaysOptions = {}) {
    this.#reducedMotion = opts.reducedMotion === true;
    this.#override = opts.initialOverride ?? null;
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

  setOverride(override: OrbitalRelaysOverride | null): void {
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

    let paramsBuffer: GPUBuffer | null = null;
    try {
      const hasF16 = device.features?.has('shader-f16') === true;
      const module = device.createShaderModule({
        label: hasF16 ? 'orbital-relays-f16' : 'orbital-relays-f32',
        code: hasF16 ? ORBITAL_RELAYS_SHADER_F16_WGSL : ORBITAL_RELAYS_SHADER_WGSL,
      });
      const layout = device.createBindGroupLayout({
        label: 'orbital-relays',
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
        label: 'orbital-relays',
        bindGroupLayouts: [layout],
      });
      const fragmentState: GPUFragmentState = {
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
      };
      const baseDesc: GPURenderPipelineDescriptor = {
        label: 'orbital-relays',
        layout: pipelineLayout,
        vertex: { module, entryPoint: 'vs_main' },
        fragment: fragmentState,
        primitive: { topology: 'triangle-list', cullMode: 'none' },
      };
      const depthless = await compilePipeline(device, baseDesc);
      if (this.#destroyed || token !== this.#initToken) {
        return;
      }

      const roDesc: GPURenderPipelineDescriptor = {
        ...baseDesc,
        label: 'orbital-relays.ro-depth',
        fragment: {
          ...fragmentState,
          constants: { OR_EARLY_Z: 1 },
        },
        depthStencil: {
          format: SCENE_DEPTH_FORMAT,
          depthWriteEnabled: false,
          depthCompare: 'equal',
        },
      };
      const readOnlyDepth = await compilePipeline(device, roDesc);
      if (this.#destroyed || token !== this.#initToken) {
        return;
      }

      paramsBuffer = device.createBuffer({
        label: 'orbital-relays-params',
        size: ORBITAL_RELAYS_UNIFORM_BYTES,
        usage: BUFFER_USAGE_UNIFORM | BUFFER_USAGE_COPY_DST,
      });

      this.#device = device;
      this.#layout = layout;
      this.#pipeline = depthless;
      this.#readOnlyDepthPipeline = readOnlyDepth;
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
    if (!device || !layout || !paramsBuffer || !pipeline) {
      this.lastSkipReason = 'uninitialized';
      return;
    }

    const ring = ctx.ring ?? this.#ring;
    if (!ring) {
      this.lastSkipReason = 'uninitialized';
      return;
    }

    const hifi = ctx as HifiFrameContext;
    const w = hifi.targets?.internalWidth ?? ctx.width;
    const h = hifi.targets?.internalHeight ?? ctx.height;
    const lightTimeS = Number.isFinite(ctx.view.timeS) ? ctx.view.timeS : ctx.timeS;

    const pack = packOrbitalRelaysInto(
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
    this.lastSunlitFactor = pack.sunlitFactor;

    if (!pack.active) {
      return;
    }

    const depthView = ctx.depthView;
    const shared = hifi.sharedColorPass;
    const sharedPipe = resolveSharedColorPipeline(shared, pipeline, this.#readOnlyDepthPipeline);
    if (!depthView || !ctx.frameUniforms) {
      this.lastSkipReason = 'uninitialized';
      return;
    }
    if (!sharedPipe && (!ctx.colorView || !ctx.encoder)) {
      this.lastSkipReason = 'uninitialized';
      return;
    }

    let uniformsChanged = !this.#hasUploadedUniforms;
    if (!uniformsChanged) {
      for (let i = 0; i < ORBITAL_RELAYS_UNIFORM_FLOATS; i++) {
        if (this.#uniforms[i] !== this.#lastUploadedUniforms[i]) {
          uniformsChanged = true;
          break;
        }
      }
    }
    if (uniformsChanged) {
      device.queue.writeBuffer(
        paramsBuffer,
        0,
        this.#uniforms.buffer,
        this.#uniforms.byteOffset,
        ORBITAL_RELAYS_UNIFORM_BYTES,
      );
      this.#lastUploadedUniforms.set(this.#uniforms);
      this.#hasUploadedUniforms = true;
      this.lastUploadedBytes = ORBITAL_RELAYS_UNIFORM_BYTES;
    }

    if (
      !this.#bindGroup ||
      this.#boundFrameUniforms !== ctx.frameUniforms ||
      this.#boundDepthView !== depthView
    ) {
      this.#bindGroup = device.createBindGroup({
        label: 'orbital-relays',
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
      applySharedColorViewport(
        shared.encoder,
        hifi.targets?.internalWidth,
        hifi.targets?.internalHeight,
        ctx.width,
        ctx.height,
      );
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
      applySharedColorViewport(
        rp,
        hifi.targets?.internalWidth,
        hifi.targets?.internalHeight,
        ctx.width,
        ctx.height,
      );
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
    this.#layout = null;
    this.#bindGroup = null;
    this.#boundFrameUniforms = null;
    this.#boundDepthView = null;
    this.#colorAttachment.view = undefined as unknown as GPUTextureView;
    this.#device = null;
    this.#usingF16 = false;
    this.lastUsedF16 = false;
    this.lastUploadedBytes = 0;
    this.#hasUploadedUniforms = false;
  }
}

export const createOrbitalRelaysPass: RenderPassFactory = () => new OrbitalRelaysPass();

export default createOrbitalRelaysPass;
