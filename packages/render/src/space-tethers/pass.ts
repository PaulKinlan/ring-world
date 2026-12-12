// Auto-discovered Orbital Space-Elevator Tethers & Climbing Cargo Light-Pods pass
// (`?flags=space-tethers`, order 352). Renders towering luminous carbon-nanotube elevator ribbons
// rising from dry highland anchor stations straight up toward the sky arch (and on O'Neill
// cylinders, linking dry land strips cleanly to the zero-G central axis hub while strictly
// excluding Option B glass window strips), with ascending/descending climber light-pods.
//
// Invariants:
// - Conditional `shader-f16` with pure-`f32` fallback, `CYLINDER_MATH_WGSL`, reversed-Z depth
//   occlusion (`depthWriteEnabled: false`, `depthCompare: 'greater-equal'`), additive HDR blend.
// - Coalesces into `ctx.sharedColorPass` (5-arg `applySharedColorViewport`), zero per-frame
//   allocations in `encode()`, `#initToken`/`#destroyed` hardened lifecycle, 0-draw fast-skips
//   on disabled/wrecked/underground/empty, exact 0-byte `prefers-reduced-motion` freeze.
import {
  absS,
  FRAME_UNIFORMS_WGSL,
  type FrameContext,
  floorMod,
  type RenderPass,
  type RenderPassFactory,
  type RingSpec,
} from '@arcward/core';
import { createLightSample } from '@arcward/light';
import { applySharedColorViewport, type HifiFrameContext } from '../frame/hifi-hooks.ts';
import { SCENE_COLOR_FORMAT, SCENE_DEPTH_FORMAT } from '../frame/targets.ts';
import { CYLINDER_LIGHT_SOURCES_FLAG } from '../sky/cylinder-sources.ts';
import { frameLightAtInto } from '../sky/light-compat.ts';
import { syntheticHeightRaw } from '../terrain/synthetic.ts';
import { CYLINDER_MATH_WGSL, composeWgsl } from '../wgsl/index.ts';
import { buildSpaceTetherMeshData, SPACE_TETHER_VERTEX_STRIDE } from './mesh.ts';
import {
  createSpaceTethersPackScratch,
  MAX_SPACE_TETHERS,
  packSpaceTethersInto,
  packSpaceTetherUniforms,
  SPACE_TETHER_DEFAULT_DRAW_DIST_M,
  SPACE_TETHER_INSTANCE_BYTES,
  SPACE_TETHER_UNIFORM_BYTES,
  SPACE_TETHER_UNIFORM_FLOATS,
  SPACE_TETHERS_FLAG,
  SPACE_TETHERS_PASS_ORDER,
  type SpaceTetherGroundSampler,
  type SpaceTethersDebugOverride,
  type SpaceTethersOptions,
  type SpaceTethersPassStats,
  type SpaceTethersSkipReason,
  spaceTethersSkipReason,
} from './placement.ts';
import spaceTethersBodyWgsl from './space-tethers.wgsl?raw';

/** Feature flag gating this pass (`?flags=space-tethers`). */
export const flag = SPACE_TETHERS_FLAG;

/** Builds the complete WGSL shader module, optionally enabling hardware `shader-f16`. */
export function buildSpaceTethersShaderWgsl(useF16 = false): string {
  const body = useF16
    ? spaceTethersBodyWgsl
        .replace('alias stf16 = f32;', 'alias stf16 = f16;')
        .replace('alias stvec2 = vec2<f32>;', 'alias stvec2 = vec2<f16>;')
        .replace('alias stvec3 = vec3<f32>;', 'alias stvec3 = vec3<f16>;')
    : spaceTethersBodyWgsl;
  const full = composeWgsl(FRAME_UNIFORMS_WGSL, CYLINDER_MATH_WGSL, body);
  return useF16 ? `enable f16;\n${full}` : full;
}

/** Full composed `f32` WGSL source for `SpaceTethersPass`. */
export const SPACE_TETHERS_SHADER_WGSL = buildSpaceTethersShaderWgsl(false);

/** Full composed `shader-f16` WGSL source for hardware `shader-f16` devices. */
export const SPACE_TETHERS_SHADER_F16_WGSL = buildSpaceTethersShaderWgsl(true);

// Safe numeric WebGPU bitflags so Node unit tests run cleanly without DOM/WebGPU globals.
const GPU_STAGE_VERTEX = 0x1;
const GPU_STAGE_FRAGMENT = 0x2;
const GPU_USAGE_COPY_DST = 0x08;
const GPU_USAGE_INDEX = 0x10;
const GPU_USAGE_VERTEX = 0x20;
const GPU_USAGE_UNIFORM = 0x40;
const GPU_USAGE_STORAGE = 0x80;

export { SPACE_TETHERS_PASS_ORDER };

const DEPTH_STENCIL_READONLY: GPUDepthStencilState = {
  format: SCENE_DEPTH_FORMAT,
  depthWriteEnabled: false,
  depthCompare: 'greater-equal',
};

const ADDITIVE_BLEND: GPUBlendState = {
  color: { srcFactor: 'one', dstFactor: 'one', operation: 'add' },
  alpha: { srcFactor: 'zero', dstFactor: 'one', operation: 'add' },
};

const VERTEX_BUFFER_LAYOUT: GPUVertexBufferLayout = {
  arrayStride: SPACE_TETHER_VERTEX_STRIDE,
  stepMode: 'vertex',
  attributes: [{ shaderLocation: 0, offset: 0, format: 'float32x4' }],
};

function clampRange(value: number | undefined, lo: number, hi: number, fallback: number): number {
  if (typeof value !== 'number' || !Number.isFinite(value)) return fallback;
  return Math.min(hi, Math.max(lo, value));
}

function safeDestroy(resource: { destroy(): void } | null | undefined): void {
  if (!resource) return;
  try {
    resource.destroy();
  } catch {
    // Ignore secondary GPU teardown errors (e.g., lost device).
  }
}

export class SpaceTethersPass implements RenderPass {
  /** `?flags=cylinder-light-sources`: a closed cylinder's light comes from its own sources (`frameLightAtInto`), as the frame light does. */
  #cylinderSources = false;

  /** Called by the Renderer with the page flags each time the pass is mounted, before its first `encode`. */
  setRenderFlags(flags: ReadonlySet<string>): void {
    this.#cylinderSources = flags.has(CYLINDER_LIGHT_SOURCES_FLAG);
  }

  readonly name = 'space-tethers';
  readonly order = SPACE_TETHERS_PASS_ORDER;

  #initToken = 0;
  #destroyed = false;
  #device: GPUDevice | null = null;
  #pipeline: GPURenderPipeline | null = null;
  #layout: GPUBindGroupLayout | null = null;
  #paramsBuffer: GPUBuffer | null = null;
  #instanceBuffer: GPUBuffer | null = null;
  #vertexBuffer: GPUBuffer | null = null;
  #indexBuffer: GPUBuffer | null = null;
  #indexCount = 0;
  #bindGroup: GPUBindGroup | null = null;
  #boundFrameUniforms: GPUBuffer | null = null;
  #ring: RingSpec | null = null;
  #useF16 = false;

  #enabled = true;
  #reducedMotion = false;
  #underground = false;
  #surfaceHeightM: number | null = null;
  #enclosure = 0;
  #drawDistM = SPACE_TETHER_DEFAULT_DRAW_DIST_M;
  #intensity = 1;
  #explicitTimeS: number | null = null;
  #debugOverride: SpaceTethersDebugOverride | null = null;
  #groundSampler: SpaceTetherGroundSampler = syntheticHeightRaw;

  readonly #uniforms = new Float32Array(SPACE_TETHER_UNIFORM_FLOATS);
  readonly #scratch = createSpaceTethersPackScratch(MAX_SPACE_TETHERS);
  readonly #scratchLight = createLightSample();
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

  lastVisibleCount = 0;
  lastDrawCalls = 0;
  lastCoalesced = false;
  lastSkippedReason: SpaceTethersSkipReason = 'empty';

  constructor(opts: SpaceTethersOptions = {}) {
    this.#enabled = opts.enabled !== false;
    this.#reducedMotion = Boolean(opts.reducedMotion);
    this.#drawDistM = clampRange(opts.drawDistM, 800, 48_000, SPACE_TETHER_DEFAULT_DRAW_DIST_M);
    this.#intensity = clampRange(opts.intensity, 0, 2, 1);
    if (opts.groundSampler) {
      this.#groundSampler = opts.groundSampler;
    }
    this.#passDesc = {
      label: 'space-tethers',
      colorAttachments: [this.#colorAttachment],
      depthStencilAttachment: this.#depthAttachment,
    };
  }

  get enabled(): boolean {
    return this.#enabled;
  }

  setEnabled(enabled: boolean): void {
    this.#enabled = Boolean(enabled);
  }

  get reducedMotion(): boolean {
    return this.#reducedMotion;
  }

  setReducedMotion(enabled: boolean): void {
    this.#reducedMotion = Boolean(enabled);
  }

  get useF16(): boolean {
    return this.#useF16;
  }

  /** Standard alias for `useF16` (true when compiled with hardware `shader-f16`). */
  get usingF16(): boolean {
    return this.#useF16;
  }

  setUnderground(underground: boolean): void {
    this.#underground = Boolean(underground);
  }

  setCaveContext(surfaceHeightM: number | null, enclosure = 0): void {
    this.#surfaceHeightM =
      surfaceHeightM !== null && Number.isFinite(surfaceHeightM) ? surfaceHeightM : null;
    this.#enclosure = clampRange(enclosure, 0, 1, 0);
  }

  setDrawDistance(drawDistM: number): void {
    this.#drawDistM = clampRange(drawDistM, 800, 48_000, SPACE_TETHER_DEFAULT_DRAW_DIST_M);
  }

  setIntensity(intensity: number): void {
    this.#intensity = clampRange(intensity, 0, 2, 1);
  }

  setAnimationTime(timeS: number | null): void {
    if (timeS !== null && !Number.isFinite(timeS)) return;
    this.#explicitTimeS = timeS;
  }

  setDebugOverride(override: SpaceTethersDebugOverride | null): void {
    this.#debugOverride = override;
  }

  /** Overrides terrain elevation sampler (`null` resets cleanly to `syntheticHeightRaw`). */
  setGroundSampler(sampler: SpaceTetherGroundSampler | null): void {
    this.#groundSampler = sampler ?? syntheticHeightRaw;
  }

  getStats(): SpaceTethersPassStats {
    return {
      enabled: this.#enabled,
      useF16: this.#useF16,
      lastVisibleCount: this.lastVisibleCount,
      lastDrawCalls: this.lastDrawCalls,
      lastCoalesced: this.lastCoalesced,
      lastSkippedReason: this.lastSkippedReason,
    };
  }

  async init(device: GPUDevice, ring: RingSpec): Promise<void> {
    this.destroy();
    this.#destroyed = false;
    const token = ++this.#initToken;
    this.#ring = ring;

    const useF16 = Boolean(device.features?.has('shader-f16'));
    let paramsBuffer: GPUBuffer | null = null;
    let instanceBuffer: GPUBuffer | null = null;
    let vertexBuffer: GPUBuffer | null = null;
    let indexBuffer: GPUBuffer | null = null;
    let layout: GPUBindGroupLayout;
    let pipeline: GPURenderPipeline;
    let indexCount = 0;

    try {
      const module = device.createShaderModule({
        label: useF16 ? 'space-tethers-f16' : 'space-tethers-f32',
        code: useF16 ? SPACE_TETHERS_SHADER_F16_WGSL : SPACE_TETHERS_SHADER_WGSL,
      });
      layout = device.createBindGroupLayout({
        label: 'space-tethers',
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
        ],
      });
      const desc: GPURenderPipelineDescriptor = {
        label: 'space-tethers',
        layout: device.createPipelineLayout({ bindGroupLayouts: [layout] }),
        vertex: {
          module,
          entryPoint: 'vsSpaceTether',
          buffers: [VERTEX_BUFFER_LAYOUT],
        },
        fragment: {
          module,
          entryPoint: 'fsSpaceTether',
          targets: [{ format: SCENE_COLOR_FORMAT, blend: ADDITIVE_BLEND }],
        },
        primitive: { topology: 'triangle-list', cullMode: 'none' },
        depthStencil: DEPTH_STENCIL_READONLY,
      };
      pipeline =
        typeof device.createRenderPipelineAsync === 'function'
          ? await device.createRenderPipelineAsync(desc)
          : device.createRenderPipeline(desc);

      if (token !== this.#initToken || this.#destroyed) {
        return;
      }

      const mesh = buildSpaceTetherMeshData();
      indexCount = mesh.indexCount;
      const indexBytes = Math.ceil(mesh.indices.byteLength / 4) * 4;

      paramsBuffer = device.createBuffer({
        label: 'space-tethers-uniforms',
        size: SPACE_TETHER_UNIFORM_BYTES,
        usage: GPU_USAGE_UNIFORM | GPU_USAGE_COPY_DST,
      });
      instanceBuffer = device.createBuffer({
        label: 'space-tethers-instances',
        size: MAX_SPACE_TETHERS * SPACE_TETHER_INSTANCE_BYTES,
        usage: GPU_USAGE_STORAGE | GPU_USAGE_COPY_DST,
      });
      vertexBuffer = device.createBuffer({
        label: 'space-tethers-vertices',
        size: mesh.vertices.byteLength,
        usage: GPU_USAGE_VERTEX | GPU_USAGE_COPY_DST,
      });
      indexBuffer = device.createBuffer({
        label: 'space-tethers-indices',
        size: indexBytes,
        usage: GPU_USAGE_INDEX | GPU_USAGE_COPY_DST,
      });

      device.queue.writeBuffer(
        vertexBuffer,
        0,
        mesh.vertices.buffer,
        mesh.vertices.byteOffset,
        mesh.vertices.byteLength,
      );
      device.queue.writeBuffer(
        indexBuffer,
        0,
        mesh.indices.buffer,
        mesh.indices.byteOffset,
        mesh.indices.byteLength,
      );
    } catch (err) {
      safeDestroy(paramsBuffer);
      safeDestroy(instanceBuffer);
      safeDestroy(vertexBuffer);
      safeDestroy(indexBuffer);
      throw err;
    }

    if (token !== this.#initToken || this.#destroyed) {
      safeDestroy(paramsBuffer);
      safeDestroy(instanceBuffer);
      safeDestroy(vertexBuffer);
      safeDestroy(indexBuffer);
      return;
    }

    this.#device = device;
    this.#layout = layout;
    this.#pipeline = pipeline;
    this.#paramsBuffer = paramsBuffer;
    this.#instanceBuffer = instanceBuffer;
    this.#vertexBuffer = vertexBuffer;
    this.#indexBuffer = indexBuffer;
    this.#indexCount = indexCount;
    this.#useF16 = useF16;
  }

  setRing(ring: RingSpec): void {
    if (!ring || typeof ring !== 'object') return;
    this.#ring = ring;
  }

  encode(ctx: FrameContext): void {
    this.lastVisibleCount = 0;
    this.lastDrawCalls = 0;
    this.lastCoalesced = false;
    this.lastSkippedReason = 'empty';
    if (this.#destroyed) return;

    const device = this.#device;
    const pipeline = this.#pipeline;
    const paramsBuffer = this.#paramsBuffer;
    const instanceBuffer = this.#instanceBuffer;
    const vertexBuffer = this.#vertexBuffer;
    const indexBuffer = this.#indexBuffer;
    const ring = this.#ring ?? ctx?.ring;
    if (
      !device ||
      !pipeline ||
      !paramsBuffer ||
      !instanceBuffer ||
      !vertexBuffer ||
      !indexBuffer ||
      this.#indexCount <= 0 ||
      !ring ||
      !ctx?.view ||
      !ctx.frameUniforms
    ) {
      return;
    }

    const camH = Number.isFinite(ctx.view.h) ? ctx.view.h : 0;
    const override = this.#debugOverride;
    const skip = spaceTethersSkipReason(
      ring,
      this.#enabled,
      camH,
      this.#underground,
      this.#surfaceHeightM,
      this.#enclosure,
      this.#intensity,
      override,
    );
    if (skip !== 'none') {
      this.lastSkippedReason = skip;
      return;
    }

    const shared = (ctx as HifiFrameContext).sharedColorPass;
    const useShared = Boolean(shared?.hasDepth && shared.encoder);
    if (!useShared && (!ctx.encoder || !ctx.colorView || !ctx.depthView)) {
      return;
    }

    const count = packSpaceTethersInto(
      this.#scratch,
      ring,
      ctx.view,
      this.#drawDistM,
      this.#groundSampler,
    );
    if (count <= 0) {
      this.lastSkippedReason = 'empty';
      return;
    }

    const rawTimeS =
      override?.timeS !== undefined
        ? override.timeS
        : this.#explicitTimeS !== null
          ? this.#explicitTimeS
          : ctx.timeS;
    const safeTimeS = Number.isFinite(rawTimeS) ? rawTimeS : 0;
    const lightTimeS = this.#reducedMotion ? 0 : safeTimeS;

    let sunVis: number;
    if (override?.sunVisible !== undefined && Number.isFinite(override.sunVisible)) {
      sunVis = override.sunVisible;
    } else {
      const rawAbsS = absS(ctx.view);
      const camAbsS =
        Number.isFinite(rawAbsS) && Number.isFinite(ring.circumferenceM) && ring.circumferenceM > 0
          ? floorMod(rawAbsS, ring.circumferenceM)
          : 0;
      const halfW = Number.isFinite(ring.widthM) && ring.widthM > 0 ? 0.5 * ring.widthM : 1;
      const rawU = Number.isFinite(ctx.view.u) ? ctx.view.u : 0;
      const camUClamped = Math.min(halfW, Math.max(-halfW, rawU));
      frameLightAtInto(
        ring,
        camAbsS,
        camUClamped,
        lightTimeS,
        this.#scratchLight,
        this.#cylinderSources,
      );
      sunVis = Number.isFinite(this.#scratchLight.sunVisible) ? this.#scratchLight.sunVisible : 0.5;
    }

    const effIntensity =
      override?.intensity !== undefined && Number.isFinite(override.intensity)
        ? override.intensity
        : this.#intensity;
    const widthPx = ctx.targets?.internalWidth ?? ctx.width;
    const heightPx = ctx.targets?.internalHeight ?? ctx.height;

    packSpaceTetherUniforms(
      this.#uniforms,
      safeTimeS,
      this.#reducedMotion,
      sunVis,
      effIntensity,
      ctx.view.fovRad,
      widthPx,
      heightPx,
      ring.star?.colorRGB,
    );

    device.queue.writeBuffer(paramsBuffer, 0, this.#uniforms);
    device.queue.writeBuffer(
      instanceBuffer,
      0,
      this.#scratch.instances.buffer,
      this.#scratch.instances.byteOffset,
      count * SPACE_TETHER_INSTANCE_BYTES,
    );

    if (!this.#bindGroup || this.#boundFrameUniforms !== ctx.frameUniforms) {
      const layout = this.#layout;
      if (!layout) return;
      this.#bindGroup = device.createBindGroup({
        label: 'space-tethers',
        layout,
        entries: [
          { binding: 0, resource: { buffer: ctx.frameUniforms } },
          { binding: 1, resource: { buffer: paramsBuffer } },
          { binding: 2, resource: { buffer: instanceBuffer } },
        ],
      });
      this.#boundFrameUniforms = ctx.frameUniforms;
    }

    if (useShared && shared) {
      applySharedColorViewport(
        shared.encoder,
        ctx.targets?.internalWidth,
        ctx.targets?.internalHeight,
        ctx.width,
        ctx.height,
      );
      shared.encoder.setPipeline(pipeline);
      shared.encoder.setBindGroup(0, this.#bindGroup);
      shared.encoder.setVertexBuffer(0, vertexBuffer);
      shared.encoder.setIndexBuffer(indexBuffer, 'uint16');
      shared.encoder.drawIndexed(this.#indexCount, count);
      this.lastVisibleCount = count;
      this.lastDrawCalls = 1;
      this.lastCoalesced = true;
      this.lastSkippedReason = 'none';
      return;
    }

    try {
      this.#colorAttachment.view = ctx.colorView;
      this.#depthAttachment.view = ctx.depthView;
      let rp: GPURenderPassEncoder | null = null;
      try {
        rp = ctx.encoder.beginRenderPass(this.#passDesc);
        applySharedColorViewport(
          rp,
          ctx.targets?.internalWidth,
          ctx.targets?.internalHeight,
          ctx.width,
          ctx.height,
        );
        rp.setPipeline(pipeline);
        rp.setBindGroup(0, this.#bindGroup);
        rp.setVertexBuffer(0, vertexBuffer);
        rp.setIndexBuffer(indexBuffer, 'uint16');
        rp.drawIndexed(this.#indexCount, count);
        this.lastVisibleCount = count;
        this.lastDrawCalls = 1;
        this.lastSkippedReason = 'none';
      } finally {
        rp?.end();
      }
    } finally {
      this.#colorAttachment.view = undefined as unknown as GPUTextureView;
      this.#depthAttachment.view = undefined as unknown as GPUTextureView;
    }
  }

  destroy(): void {
    ++this.#initToken;
    this.#destroyed = true;
    safeDestroy(this.#paramsBuffer);
    safeDestroy(this.#instanceBuffer);
    safeDestroy(this.#vertexBuffer);
    safeDestroy(this.#indexBuffer);
    this.#paramsBuffer = null;
    this.#instanceBuffer = null;
    this.#vertexBuffer = null;
    this.#indexBuffer = null;
    this.#indexCount = 0;
    this.#pipeline = null;
    this.#layout = null;
    this.#bindGroup = null;
    this.#boundFrameUniforms = null;
    this.#colorAttachment.view = undefined as unknown as GPUTextureView;
    this.#depthAttachment.view = undefined as unknown as GPUTextureView;
    this.#device = null;
    this.#useF16 = false;
  }
}

export function createSpaceTethersPass(opts: SpaceTethersOptions = {}): SpaceTethersPass {
  return new SpaceTethersPass(opts);
}

const factory: RenderPassFactory = () => createSpaceTethersPass();
export default factory;
