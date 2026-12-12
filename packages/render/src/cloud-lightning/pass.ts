// Distant Thunderhead Intra-Cloud Sheet Glow & Soft Anvil Illumination render pass
// (`?flags=cloud-lightning`, order 426 = PASS_ORDER.clouds + 116).
// Auto-discovered by `packages/render/src/frame/passes.ts`.
// Coalesces cleanly into depth-attached `ctx.sharedColorPass` with HiFi-TAA-safe
// `applySharedColorViewport`, WCAG-calm additive blending (`one`, `one`), `depthWriteEnabled: false`,
// reversed-Z `depthCompare: 'greater-equal'`, automatic `shader-f16` + `f32` fallback,
// zero per-frame allocations, `0`-scan warm-frame cache, O'Neill cylinder ceiling clamping
// (`<= 0.55 * R`) & Option B glass window-strip exclusion (`bands >= 2`, even & odd), and strict
// `0`-draw skips on vacuum, wrecked, inactive, zero-viewport, or clear-arid midday frames.
import {
  FRAME_UNIFORMS_WGSL,
  type FrameContext,
  type RenderPass,
  type RingSpec,
} from '@arcward/core';
import { applySharedColorViewport, type HifiFrameContext } from '../frame/hifi-hooks.ts';
import { SCENE_COLOR_FORMAT, SCENE_DEPTH_FORMAT } from '../frame/targets.ts';
import { CYLINDER_LIGHT_SOURCES_FLAG } from '../sky/cylinder-sources.ts';
import { CYLINDER_MATH_WGSL, composeWgsl } from '../wgsl/index.ts';
import cloudLightningBodyWgsl from './cloud-lightning.wgsl?raw';
import {
  CLOUD_LIGHTNING_FLAG,
  CLOUD_LIGHTNING_INSTANCE_BYTES,
  CLOUD_LIGHTNING_INSTANCE_FLOATS,
  CLOUD_LIGHTNING_PASS_ORDER,
  CLOUD_LIGHTNING_STORAGE_BYTES,
  CLOUD_LIGHTNING_STORAGE_FLOATS,
  CLOUD_LIGHTNING_UNIFORM_BYTES,
  CLOUD_LIGHTNING_UNIFORM_FLOATS,
  type CloudLightningDebugOverride,
  type CloudLightningPackResult,
  type CloudLightningSkipReason,
  createCloudLightningScratch,
  packCloudLightningInto,
} from './placement.ts';

// Standard WebGPU bitflags so Node unit tests run without DOM/WebGPU globals.
const GPU_STAGE_VERTEX = 0x1;
const GPU_STAGE_FRAGMENT = 0x2;
const GPU_USAGE_COPY_DST = 0x08;
const GPU_USAGE_UNIFORM = 0x40;
const GPU_USAGE_STORAGE = 0x80;

const CL_F32_ALIASES = 'alias clf16 = f32;\nalias clvec4 = vec4<f32>;';
const CL_F16_ALIASES = 'enable f16;\nalias clf16 = f16;\nalias clvec4 = vec4<f16>;';

function safeDestroy(resource: { destroy(): void } | null | undefined): void {
  try {
    resource?.destroy();
  } catch {
    // Ignore device-lost / double-destroy errors during teardown.
  }
}

/** Composes WGSL for `CloudLightningPass`, enabling `shader-f16` packed varyings when supported. */
export function buildCloudLightningShaderWgsl(useF16 = false): string {
  return composeWgsl(
    useF16 ? CL_F16_ALIASES : CL_F32_ALIASES,
    FRAME_UNIFORMS_WGSL,
    CYLINDER_MATH_WGSL,
    cloudLightningBodyWgsl,
  );
}

/** Auto-discovery flag for `packages/render/src/frame/passes.ts`. */
export const flag = CLOUD_LIGHTNING_FLAG;
export { CLOUD_LIGHTNING_PASS_ORDER };
export const CLOUD_LIGHTNING_SHADER_WGSL = buildCloudLightningShaderWgsl(false);
export const CLOUD_LIGHTNING_SHADER_F16_WGSL = buildCloudLightningShaderWgsl(true);

function hasBitChanges(src: Uint32Array, cached: Uint32Array, len: number): boolean {
  for (let i = 0; i < len; i++) {
    if (src[i] !== cached[i]) return true;
  }
  return false;
}

function copyBits(src: Uint32Array, dst: Uint32Array, len: number): void {
  for (let i = 0; i < len; i++) {
    dst[i] = src[i] ?? 0;
  }
}

export interface CloudLightningPassOptions {
  readonly active?: boolean;
  readonly reducedMotion?: boolean;
}

export class CloudLightningPass implements RenderPass {
  /** `?flags=cylinder-light-sources`: a closed cylinder's light comes from its own sources (`frameLightAtInto`), as the frame light does. */
  #cylinderSources = false;

  /** Called by the Renderer with the page flags each time the pass is mounted, before its first `encode`. */
  setRenderFlags(flags: ReadonlySet<string>): void {
    this.#cylinderSources = flags.has(CYLINDER_LIGHT_SOURCES_FLAG);
  }

  readonly name = 'cloud-lightning';
  readonly order = CLOUD_LIGHTNING_PASS_ORDER;

  #initToken = 0;
  #device: GPUDevice | null = null;
  #pipeline: GPURenderPipeline | null = null;
  #layout: GPUBindGroupLayout | null = null;
  #uniformBuffer: GPUBuffer | null = null;
  #storageBuffer: GPUBuffer | null = null;
  #bindGroup: GPUBindGroup | null = null;
  #boundFrameUniforms: GPUBuffer | null = null;
  #ring: RingSpec | null = null;

  #active: boolean;
  #reducedMotion: boolean;
  #usedF16 = false;
  #override: CloudLightningDebugOverride | null = null;

  readonly #scratch = createCloudLightningScratch();
  readonly #uniformBits: Uint32Array;
  readonly #uploadedUniforms = new Uint32Array(CLOUD_LIGHTNING_UNIFORM_FLOATS);
  readonly #instanceBits: Uint32Array;
  readonly #uploadedInstances = new Uint32Array(CLOUD_LIGHTNING_STORAGE_FLOATS);
  #hasUploadedUniforms = false;
  #hasUploadedInstances = false;
  #lastUploadedInstanceFloats = 0;
  readonly #packResult: CloudLightningPackResult = {
    skip: true,
    reason: 'uninitialized',
    cellCount: 0,
    cacheHit: false,
    cellsScanned: 0,
    stormActivity: 0,
    visibilityGain: 0,
    ceilingAltM: 0,
  };
  readonly #color: GPURenderPassColorAttachment = {
    view: undefined as unknown as GPUTextureView,
    loadOp: 'load',
    storeOp: 'store',
  };
  readonly #depth: GPURenderPassDepthStencilAttachment = {
    view: undefined as unknown as GPUTextureView,
    depthReadOnly: true,
  };
  readonly #passDesc: GPURenderPassDescriptor;

  lastDrawCalls = 0;
  lastCellCount = 0;
  lastCoalesced = false;
  lastCacheHit = false;
  lastCellsScanned = 0;
  lastStormActivity = 0;
  lastVisibilityGain = 0;
  lastCeilingAltM = 0;
  lastUploadedBytes = 0;
  lastSkipReason: CloudLightningSkipReason = 'uninitialized';

  constructor(opts: CloudLightningPassOptions = {}) {
    this.#active = opts.active ?? true;
    this.#reducedMotion = Boolean(opts.reducedMotion);
    this.#uniformBits = new Uint32Array(
      this.#scratch.uniforms.buffer,
      this.#scratch.uniforms.byteOffset,
      CLOUD_LIGHTNING_UNIFORM_FLOATS,
    );
    this.#instanceBits = new Uint32Array(
      this.#scratch.instances.buffer,
      this.#scratch.instances.byteOffset,
      CLOUD_LIGHTNING_STORAGE_FLOATS,
    );
    this.#passDesc = {
      label: 'cloud-lightning',
      colorAttachments: [this.#color],
      depthStencilAttachment: this.#depth,
    };
  }

  get active(): boolean {
    return this.#active;
  }

  get reducedMotion(): boolean {
    return this.#reducedMotion;
  }

  get usedF16(): boolean {
    return this.#usedF16;
  }

  setActive(active: boolean): void {
    this.#active = Boolean(active);
  }

  setReducedMotion(reduced: boolean): void {
    this.#reducedMotion = Boolean(reduced);
  }

  setDebugOverride(override: CloudLightningDebugOverride | null): void {
    this.#override = override;
  }

  setRing(ring: RingSpec): void {
    this.#ring = ring;
    this.#scratch.hasCache = false;
  }

  async init(device: GPUDevice, ring: RingSpec): Promise<void> {
    this.destroy();
    const token = ++this.#initToken;
    this.#ring = ring;
    this.#scratch.hasCache = false;

    const layout = device.createBindGroupLayout({
      label: 'cloud-lightning',
      entries: [
        {
          binding: 0,
          visibility: GPU_STAGE_VERTEX,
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

    const pipelineLayout = device.createPipelineLayout({ bindGroupLayouts: [layout] });
    const compilePipeline = async (f16: boolean): Promise<GPURenderPipeline> => {
      const module = device.createShaderModule({
        label: f16 ? 'cloud-lightning-f16' : 'cloud-lightning-f32',
        code: f16 ? CLOUD_LIGHTNING_SHADER_F16_WGSL : CLOUD_LIGHTNING_SHADER_WGSL,
      });
      const pipelineDesc: GPURenderPipelineDescriptor = {
        label: 'cloud-lightning',
        layout: pipelineLayout,
        vertex: { module, entryPoint: 'vs' },
        fragment: {
          module,
          entryPoint: 'fs',
          targets: [
            {
              format: SCENE_COLOR_FORMAT,
              blend: {
                color: {
                  srcFactor: 'one',
                  dstFactor: 'one',
                  operation: 'add',
                },
                alpha: {
                  srcFactor: 'one',
                  dstFactor: 'one',
                  operation: 'add',
                },
              },
            },
          ],
        },
        depthStencil: {
          format: SCENE_DEPTH_FORMAT,
          depthWriteEnabled: false,
          depthCompare: 'greater-equal',
        },
        primitive: { topology: 'triangle-list', cullMode: 'none' },
      };
      if (typeof device.createRenderPipelineAsync === 'function') {
        try {
          return await device.createRenderPipelineAsync(pipelineDesc);
        } catch (err) {
          if (typeof device.createRenderPipeline === 'function') {
            return device.createRenderPipeline(pipelineDesc);
          }
          throw err;
        }
      }
      return device.createRenderPipeline(pipelineDesc);
    };

    let useF16 = Boolean(device.features?.has?.('shader-f16'));
    let pipeline: GPURenderPipeline;
    try {
      pipeline = await compilePipeline(useF16);
    } catch (err) {
      if (!useF16) throw err;
      if (this.#initToken !== token) return;
      useF16 = false;
      pipeline = await compilePipeline(false);
    }

    if (this.#initToken !== token) return;

    let uniformBuffer: GPUBuffer | null = null;
    let storageBuffer: GPUBuffer | null = null;
    try {
      uniformBuffer = device.createBuffer({
        label: 'cloud-lightning-uniforms',
        size: CLOUD_LIGHTNING_UNIFORM_BYTES,
        usage: GPU_USAGE_UNIFORM | GPU_USAGE_COPY_DST,
      });
      storageBuffer = device.createBuffer({
        label: 'cloud-lightning-cells',
        size: CLOUD_LIGHTNING_STORAGE_BYTES,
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
    this.#pipeline = pipeline;
    this.#uniformBuffer = uniformBuffer;
    this.#storageBuffer = storageBuffer;
    this.#bindGroup = null;
    this.#boundFrameUniforms = null;
    this.#usedF16 = useF16;
    this.#hasUploadedUniforms = false;
    this.#hasUploadedInstances = false;
    this.#lastUploadedInstanceFloats = 0;
    this.lastUploadedBytes = 0;
    this.lastSkipReason = 'ok';
  }

  #ensureBindGroup(frameUniforms: GPUBuffer): GPUBindGroup | null {
    if (!this.#device || !this.#layout || !this.#uniformBuffer || !this.#storageBuffer) {
      return null;
    }
    if (this.#bindGroup && this.#boundFrameUniforms === frameUniforms) {
      return this.#bindGroup;
    }
    this.#bindGroup = this.#device.createBindGroup({
      label: 'cloud-lightning',
      layout: this.#layout,
      entries: [
        { binding: 0, resource: { buffer: frameUniforms } },
        { binding: 1, resource: { buffer: this.#uniformBuffer } },
        { binding: 2, resource: { buffer: this.#storageBuffer } },
      ],
    });
    this.#boundFrameUniforms = frameUniforms;
    return this.#bindGroup;
  }

  encode(ctx: FrameContext): void {
    this.lastDrawCalls = 0;
    this.lastCellCount = 0;
    this.lastCoalesced = false;
    this.lastCacheHit = false;
    this.lastCellsScanned = 0;
    this.lastStormActivity = 0;
    this.lastVisibilityGain = 0;
    this.lastCeilingAltM = 0;
    this.lastUploadedBytes = 0;

    const hifi = ctx as HifiFrameContext;
    const shared = hifi.sharedColorPass;
    const useShared = Boolean(shared?.encoder && (shared.hasDepth || shared.hasReadOnlyDepth));
    const colorView = ctx.colorView;
    const depthView = ctx.depthView;
    if (
      !this.#device ||
      !this.#pipeline ||
      !this.#uniformBuffer ||
      !this.#storageBuffer ||
      !this.#ring ||
      !ctx?.view ||
      !ctx.frameUniforms ||
      (!useShared &&
        (!ctx.encoder ||
          !colorView ||
          !depthView ||
          typeof ctx.encoder.beginRenderPass !== 'function'))
    ) {
      this.lastSkipReason = 'uninitialized';
      return;
    }

    const targets = hifi.targets;
    const targetW = targets?.internalWidth;
    const targetH = targets?.internalHeight;
    const rawW =
      targetW !== undefined && Number.isFinite(targetW) && targetW >= 1 ? targetW : ctx.width;
    const rawH =
      targetH !== undefined && Number.isFinite(targetH) && targetH >= 1 ? targetH : ctx.height;
    const drawW = Number.isFinite(rawW) && rawW >= 1 ? Math.floor(rawW) : 0;
    const drawH = Number.isFinite(rawH) && rawH >= 1 ? Math.floor(rawH) : 0;

    const pack = packCloudLightningInto(
      this.#scratch,
      this.#ring,
      ctx.view,
      ctx.timeS,
      drawW,
      drawH,
      this.#active,
      this.#reducedMotion,
      ctx.quality,
      this.#override,
      this.#packResult,
      this.#cylinderSources,
    );

    this.lastCacheHit = pack.cacheHit;
    this.lastCellsScanned = pack.cellsScanned;
    this.lastStormActivity = pack.stormActivity;
    this.lastVisibilityGain = pack.visibilityGain;
    this.lastCeilingAltM = pack.ceilingAltM;
    this.lastSkipReason = pack.reason;

    if (pack.skip || pack.cellCount <= 0) {
      return;
    }

    const bindGroup = this.#ensureBindGroup(ctx.frameUniforms);
    if (!bindGroup) {
      this.lastSkipReason = 'uninitialized';
      return;
    }

    // Upload uniform block and active thunderhead instances only when bytes change (0-byte steady state).
    let uploadedBytes = 0;
    if (
      !this.#hasUploadedUniforms ||
      hasBitChanges(this.#uniformBits, this.#uploadedUniforms, CLOUD_LIGHTNING_UNIFORM_FLOATS)
    ) {
      this.#device.queue.writeBuffer(
        this.#uniformBuffer,
        0,
        this.#scratch.uniforms.buffer,
        this.#scratch.uniforms.byteOffset,
        CLOUD_LIGHTNING_UNIFORM_BYTES,
      );
      copyBits(this.#uniformBits, this.#uploadedUniforms, CLOUD_LIGHTNING_UNIFORM_FLOATS);
      this.#hasUploadedUniforms = true;
      uploadedBytes += CLOUD_LIGHTNING_UNIFORM_BYTES;
    }

    const instFloats = pack.cellCount * CLOUD_LIGHTNING_INSTANCE_FLOATS;
    if (
      !this.#hasUploadedInstances ||
      this.#lastUploadedInstanceFloats !== instFloats ||
      hasBitChanges(this.#instanceBits, this.#uploadedInstances, instFloats)
    ) {
      const instBytes = pack.cellCount * CLOUD_LIGHTNING_INSTANCE_BYTES;
      this.#device.queue.writeBuffer(
        this.#storageBuffer,
        0,
        this.#scratch.instances.buffer,
        this.#scratch.instances.byteOffset,
        instBytes,
      );
      copyBits(this.#instanceBits, this.#uploadedInstances, instFloats);
      this.#hasUploadedInstances = true;
      this.#lastUploadedInstanceFloats = instFloats;
      uploadedBytes += instBytes;
    }
    this.lastUploadedBytes = uploadedBytes;

    if (shared && useShared) {
      applySharedColorViewport(
        shared.encoder,
        targets?.internalWidth,
        targets?.internalHeight,
        ctx.width,
        ctx.height,
      );
      shared.encoder.setPipeline(this.#pipeline);
      shared.encoder.setBindGroup(0, bindGroup);
      shared.encoder.draw(6, pack.cellCount, 0, 0);
      this.lastCoalesced = true;
    } else if (colorView && depthView) {
      let pass: GPURenderPassEncoder | null = null;
      try {
        this.#color.view = colorView;
        this.#depth.view = depthView;
        pass = ctx.encoder.beginRenderPass(this.#passDesc);
        applySharedColorViewport(
          pass,
          targets?.internalWidth,
          targets?.internalHeight,
          ctx.width,
          ctx.height,
        );
        pass.setPipeline(this.#pipeline);
        pass.setBindGroup(0, bindGroup);
        pass.draw(6, pack.cellCount, 0, 0);
      } finally {
        try {
          pass?.end();
        } finally {
          this.#color.view = undefined as unknown as GPUTextureView;
          this.#depth.view = undefined as unknown as GPUTextureView;
        }
      }
      this.lastCoalesced = false;
    }

    this.lastDrawCalls = 1;
    this.lastCellCount = pack.cellCount;
  }

  destroy(): void {
    this.#initToken++;
    safeDestroy(this.#uniformBuffer);
    safeDestroy(this.#storageBuffer);
    this.#uniformBuffer = null;
    this.#storageBuffer = null;
    this.#bindGroup = null;
    this.#boundFrameUniforms = null;
    this.#pipeline = null;
    this.#layout = null;
    this.#device = null;
    this.#ring = null;
    this.#usedF16 = false;
    this.#hasUploadedUniforms = false;
    this.#hasUploadedInstances = false;
    this.#lastUploadedInstanceFloats = 0;
    this.#scratch.hasCache = false;
    this.lastDrawCalls = 0;
    this.lastCellCount = 0;
    this.lastCoalesced = false;
    this.lastCacheHit = false;
    this.lastCellsScanned = 0;
    this.lastUploadedBytes = 0;
    this.lastSkipReason = 'uninitialized';
  }
}

const createCloudLightningPass = (opts?: CloudLightningPassOptions): CloudLightningPass =>
  new CloudLightningPass(opts);
export default createCloudLightningPass;
