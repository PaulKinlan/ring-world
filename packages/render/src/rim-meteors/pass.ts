// Auto-discovered upper-atmosphere grazing rim meteors & ionized twilight bolides pass
// (`?flags=rim-meteors`, order 268). Coalesces directly into `ctx.sharedColorPass` with
// additive HDR blending and reversed-Z `depthCompare: 'greater-equal'` (`depthWriteEnabled: false`,
// compatible with both writable and read-only depth attachments), fast-skips with 0 draws on
// closed O'Neill cylinders (`ends === 'caps'`), airless/wrecked worlds, and bright midday
// (`sunElev > 0.08 rad`), runs in 1 single instanced draw call (`shader-f16` + `f32`), and
// allocates zero heap objects per frame in `encode()`.
import {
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
import { composeWgsl } from '../wgsl/index.ts';
import {
  computeMeteorSkyGain,
  createRimMeteorsPackScratch,
  packRimMeteorsInto,
  RIM_METEOR_FROZEN_TIME_S,
  RIM_METEOR_INSTANCE_BYTES,
  RIM_METEOR_INSTANCE_FLOATS,
  RIM_METEOR_MAX_ACTIVE,
  RIM_METEORS_FLAG,
  RIM_METEORS_PASS_ORDER,
  type RimMeteorsPassStats,
  rimMeteorsSkipReason,
  wrapRimMeteorsAbsS,
} from './placement.ts';
import rimMeteorsBodyWgsl from './rim-meteors.wgsl?raw';

/** Feature flag gating upper-atmosphere grazing rim meteors & bolides (`?flags=rim-meteors`). */
export const flag = RIM_METEORS_FLAG;

const SHADER_STAGE_VERTEX =
  typeof globalThis.GPUShaderStage === 'object' ? globalThis.GPUShaderStage.VERTEX : 0x1;
const SHADER_STAGE_FRAGMENT =
  typeof globalThis.GPUShaderStage === 'object' ? globalThis.GPUShaderStage.FRAGMENT : 0x2;
const BUFFER_USAGE_COPY_DST =
  typeof globalThis.GPUBufferUsage === 'object' ? globalThis.GPUBufferUsage.COPY_DST : 0x0008;
const BUFFER_USAGE_UNIFORM =
  typeof globalThis.GPUBufferUsage === 'object' ? globalThis.GPUBufferUsage.UNIFORM : 0x0040;
const BUFFER_USAGE_STORAGE =
  typeof globalThis.GPUBufferUsage === 'object' ? globalThis.GPUBufferUsage.STORAGE : 0x0080;

const RM_F32_ALIASES = [
  'alias rmf16 = f32;',
  'alias rmvec2 = vec2<f32>;',
  'alias rmvec3 = vec3<f32>;',
  'alias rmvec4 = vec4<f32>;',
].join('\n');

const RM_F16_ALIASES = [
  'enable f16;',
  'alias rmf16 = f16;',
  'alias rmvec2 = vec2<f16>;',
  'alias rmvec3 = vec3<f16>;',
  'alias rmvec4 = vec4<f16>;',
].join('\n');

/**
 * Composes WGSL for `RimMeteorsPass`, enabling `shader-f16` packed varyings when supported by
 * the adapter (`f32` fallback for SwiftShader / non-f16).
 */
export function buildRimMeteorsShaderWgsl(useF16 = false): string {
  return composeWgsl(
    useF16 ? RM_F16_ALIASES : RM_F32_ALIASES,
    FRAME_UNIFORMS_WGSL,
    rimMeteorsBodyWgsl,
  );
}

/** Full composed WGSL shader source (`f32` fallback exported for unit/browser inspection). */
export const RIM_METEORS_SHADER_WGSL = buildRimMeteorsShaderWgsl(false);

/** Full composed WGSL shader source (`shader-f16` variant exported for unit/browser inspection). */
export const RIM_METEORS_SHADER_F16_WGSL = buildRimMeteorsShaderWgsl(true);

const RM_PARAMS_BYTES = 16;

export interface RimMeteorsDebugOverride {
  readonly sunVisible?: number;
  readonly sunDirZ?: number;
}

export class RimMeteorsPass implements RenderPass {
  /** `?flags=cylinder-light-sources`: a closed cylinder's light comes from its own sources (`frameLightAtInto`), as the frame light does. */
  #cylinderSources = false;

  /** Called by the Renderer with the page flags each time the pass is mounted, before its first `encode`. */
  setRenderFlags(flags: ReadonlySet<string>): void {
    this.#cylinderSources = flags.has(CYLINDER_LIGHT_SOURCES_FLAG);
  }

  readonly name = 'rim-meteors';
  readonly order = RIM_METEORS_PASS_ORDER;

  readonly stats: RimMeteorsPassStats = {
    lastVisibleCount: 0,
    lastDrawCalls: 0,
    lastCoalesced: false,
    lastSkippedReason: 'empty',
    lastBindGroupRebuilds: 0,
    lastUploadedBytes: 0,
    lastUsedF16: false,
  };

  #initToken = 0;
  #destroyed = false;
  #device: GPUDevice | null = null;
  #ring: RingSpec | null = null;
  #pipeline: GPURenderPipeline | null = null;
  #usedF16 = false;
  #layout: GPUBindGroupLayout | null = null;
  #instanceBuffer: GPUBuffer | null = null;
  #paramsBuffer: GPUBuffer | null = null;
  #bindGroup: GPUBindGroup | null = null;
  #boundFrameUniforms: GPUBuffer | null = null;

  #enabled = true;
  #reducedMotion = false;
  #debugOverride: RimMeteorsDebugOverride | null = null;

  // Pre-allocated CPU scratch (zero per-frame heap allocations in encode()).
  readonly #scratch = createRimMeteorsPackScratch(RIM_METEOR_MAX_ACTIVE);
  readonly #instancesU32 = new Uint32Array(this.#scratch.instances.buffer);
  readonly #uploadedInstancesU32 = new Uint32Array(
    RIM_METEOR_MAX_ACTIVE * RIM_METEOR_INSTANCE_FLOATS,
  );
  #uploadedInstanceCount = -1;
  readonly #paramsData = new Float32Array(4);
  readonly #paramsU32 = new Uint32Array(this.#paramsData.buffer);
  readonly #uploadedParamsU32 = new Uint32Array(4);
  #hasUploadedParams = false;
  readonly #lightSample = createLightSample();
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

  constructor() {
    this.#passDesc = {
      label: 'rim-meteors',
      colorAttachments: [this.#colorAttachment],
      depthStencilAttachment: this.#depthAttachment,
    };
  }

  /** True when the active pipeline was compiled with WebGPU `shader-f16`. */
  get usedF16(): boolean {
    return this.#usedF16;
  }

  /** Enables or disables rim meteors (0-draw fast-skip when disabled). */
  setEnabled(enabled: boolean): void {
    this.#enabled = Boolean(enabled);
  }

  /** Freezes meteor motion & plasma shimmer cleanly (`prefers-reduced-motion`). */
  setReducedMotion(reduced: boolean): void {
    this.#reducedMotion = Boolean(reduced);
  }

  /** Optional deterministic lighting override for tests and workbenches (`null` clears). */
  setDebugOverride(override: RimMeteorsDebugOverride | null): void {
    this.#debugOverride = override;
  }

  setRing(ring: RingSpec): void {
    this.#ring = ring;
  }

  async init(device: GPUDevice, ring: RingSpec): Promise<void> {
    this.destroy();
    const token = ++this.#initToken;
    this.#destroyed = false;
    this.#ring = ring;

    let instanceBuffer: GPUBuffer | null = null;
    let paramsBuffer: GPUBuffer | null = null;

    try {
      const layout = device.createBindGroupLayout({
        label: 'rim-meteors',
        entries: [
          {
            binding: 0,
            visibility: SHADER_STAGE_VERTEX,
            buffer: { type: 'uniform' },
          },
          {
            binding: 1,
            visibility: SHADER_STAGE_VERTEX | SHADER_STAGE_FRAGMENT,
            buffer: { type: 'uniform' },
          },
          {
            binding: 2,
            visibility: SHADER_STAGE_VERTEX,
            buffer: { type: 'read-only-storage' },
          },
        ],
      });

      const pipelineLayout = device.createPipelineLayout({
        label: 'rim-meteors',
        bindGroupLayouts: [layout],
      });

      const compileVariant = async (f16: boolean): Promise<GPURenderPipeline | null> => {
        const module = device.createShaderModule({
          label: f16 ? 'rim-meteors-f16' : 'rim-meteors-f32',
          code: f16 ? RIM_METEORS_SHADER_F16_WGSL : RIM_METEORS_SHADER_WGSL,
        });
        const pipelineDesc: GPURenderPipelineDescriptor = {
          label: f16 ? 'rim-meteors-f16' : 'rim-meteors-f32',
          layout: pipelineLayout,
          vertex: {
            module,
            entryPoint: 'vsRimMeteor',
          },
          fragment: {
            module,
            entryPoint: 'fsRimMeteor',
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
                    srcFactor: 'zero',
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
          primitive: {
            topology: 'triangle-list',
            cullMode: 'none',
          },
        };
        const p =
          typeof device.createRenderPipelineAsync === 'function'
            ? await device
                .createRenderPipelineAsync(pipelineDesc)
                .catch(() => device.createRenderPipeline(pipelineDesc))
            : device.createRenderPipeline(pipelineDesc);
        if (this.#destroyed || token !== this.#initToken) {
          return null;
        }
        return p;
      };

      const wantsF16 =
        typeof device.features?.has === 'function' && device.features.has('shader-f16');
      let usedF16 = wantsF16;
      let pipeline: GPURenderPipeline | null = null;
      if (wantsF16) {
        try {
          pipeline = await compileVariant(true);
        } catch {
          usedF16 = false;
        }
      }
      if (!pipeline && !this.#destroyed && token === this.#initToken) {
        usedF16 = false;
        pipeline = await compileVariant(false);
      }

      if (!pipeline || this.#destroyed || token !== this.#initToken) {
        return;
      }

      instanceBuffer = device.createBuffer({
        label: 'rim-meteors-instances',
        size: RIM_METEOR_MAX_ACTIVE * RIM_METEOR_INSTANCE_BYTES,
        usage: BUFFER_USAGE_STORAGE | BUFFER_USAGE_COPY_DST,
      });

      paramsBuffer = device.createBuffer({
        label: 'rim-meteors-params',
        size: RM_PARAMS_BYTES,
        usage: BUFFER_USAGE_UNIFORM | BUFFER_USAGE_COPY_DST,
      });

      if (this.#destroyed || token !== this.#initToken) {
        instanceBuffer.destroy();
        paramsBuffer.destroy();
        return;
      }

      this.#device = device;
      this.#pipeline = pipeline;
      this.#usedF16 = usedF16;
      this.stats.lastUsedF16 = usedF16;
      this.#layout = layout;
      this.#instanceBuffer = instanceBuffer;
      this.#paramsBuffer = paramsBuffer;
      this.#bindGroup = null;
      this.#boundFrameUniforms = null;
      this.#hasUploadedParams = false;
      this.#uploadedInstanceCount = -1;
    } catch (err) {
      try {
        instanceBuffer?.destroy();
      } catch {}
      try {
        paramsBuffer?.destroy();
      } catch {}
      throw err;
    }
  }

  #syncParamsBuffer(device: GPUDevice, paramsBuffer: GPUBuffer): number {
    let changed = !this.#hasUploadedParams;
    if (!changed) {
      for (let i = 0; i < 4; i++) {
        if (this.#paramsU32[i] !== this.#uploadedParamsU32[i]) {
          changed = true;
          break;
        }
      }
    }
    if (!changed) return 0;
    device.queue.writeBuffer(paramsBuffer, 0, this.#paramsData);
    this.#uploadedParamsU32.set(this.#paramsU32);
    this.#hasUploadedParams = true;
    return RM_PARAMS_BYTES;
  }

  #syncInstancesBuffer(device: GPUDevice, instanceBuffer: GPUBuffer, visible: number): number {
    const floatCount = visible * RIM_METEOR_INSTANCE_FLOATS;
    let changed = visible !== this.#uploadedInstanceCount;
    if (!changed) {
      for (let i = 0; i < floatCount; i++) {
        if (this.#instancesU32[i] !== this.#uploadedInstancesU32[i]) {
          changed = true;
          break;
        }
      }
    }
    if (!changed) return 0;
    device.queue.writeBuffer(instanceBuffer, 0, this.#scratch.instances, 0, floatCount);
    for (let i = 0; i < floatCount; i++) {
      this.#uploadedInstancesU32[i] = this.#instancesU32[i] ?? 0;
    }
    this.#uploadedInstanceCount = visible;
    return visible * RIM_METEOR_INSTANCE_BYTES;
  }

  encode(ctx: FrameContext): void {
    this.stats.lastVisibleCount = 0;
    this.stats.lastDrawCalls = 0;
    this.stats.lastCoalesced = false;
    this.stats.lastUploadedBytes = 0;
    this.stats.lastUsedF16 = this.#usedF16;

    if (!this.#enabled) {
      this.stats.lastSkippedReason = 'disabled';
      return;
    }

    if (
      this.#destroyed ||
      !this.#device ||
      !this.#pipeline ||
      !this.#layout ||
      !this.#instanceBuffer ||
      !this.#paramsBuffer ||
      !this.#ring ||
      !ctx.frameUniforms
    ) {
      this.stats.lastSkippedReason = 'empty';
      return;
    }

    if (
      !Number.isFinite(ctx.width) ||
      !Number.isFinite(ctx.height) ||
      ctx.width < 1 ||
      ctx.height < 1
    ) {
      this.stats.lastSkippedReason = 'empty';
      return;
    }

    const hifiCtx = ctx as HifiFrameContext;
    const shared = hifiCtx.sharedColorPass;
    const coalesced = Boolean(shared?.encoder && (shared.hasDepth || shared.hasReadOnlyDepth));
    if (!coalesced && (!ctx.encoder || !ctx.colorView || !ctx.depthView)) {
      this.stats.lastSkippedReason = 'empty';
      return;
    }

    const ring = this.#ring;
    const halfW = Number.isFinite(ring.widthM) && ring.widthM > 0 ? 0.5 * ring.widthM : 0;
    const rawU = Number.isFinite(ctx.view.u) ? ctx.view.u : 0;
    const camUClamped = Math.min(halfW, Math.max(-halfW, rawU));
    const camAbsS = wrapRimMeteorsAbsS(ctx.view, ring.circumferenceM);
    const safeTimeS = Number.isFinite(ctx.timeS) ? ctx.timeS : 0;

    let sunVis: number;
    let sunDirZ: number;
    if (
      this.#debugOverride?.sunVisible !== undefined &&
      this.#debugOverride?.sunDirZ !== undefined
    ) {
      sunVis = this.#debugOverride.sunVisible;
      sunDirZ = this.#debugOverride.sunDirZ;
    } else {
      frameLightAtInto(
        ring,
        camAbsS,
        camUClamped,
        safeTimeS,
        this.#lightSample,
        this.#cylinderSources,
      );
      sunVis = this.#debugOverride?.sunVisible ?? this.#lightSample.sunVisible;
      sunDirZ = this.#debugOverride?.sunDirZ ?? this.#lightSample.sunDirLocal[2];
    }

    const skip = rimMeteorsSkipReason(ring, sunVis, sunDirZ);
    if (skip !== 'none') {
      this.stats.lastSkippedReason = skip;
      return;
    }

    const skyGain = computeMeteorSkyGain(sunVis, sunDirZ);
    if (skyGain <= 0.01) {
      this.stats.lastSkippedReason = 'daylight';
      return;
    }

    const simTimeS = this.#reducedMotion ? RIM_METEOR_FROZEN_TIME_S : safeTimeS;
    const visible = packRimMeteorsInto(ring, simTimeS, skyGain, this.#scratch);
    if (visible <= 0) {
      this.stats.lastSkippedReason = 'empty';
      return;
    }

    const wrappedAnim = this.#reducedMotion ? 0 : floorMod(safeTimeS, 1024);
    this.#paramsData[0] = wrappedAnim === 0 ? 0 : wrappedAnim;
    this.#paramsData[1] = this.#reducedMotion ? 0 : 1;
    this.#paramsData[2] = skyGain;
    this.#paramsData[3] = 0;

    let uploadedBytes = 0;
    uploadedBytes += this.#syncParamsBuffer(this.#device, this.#paramsBuffer);
    uploadedBytes += this.#syncInstancesBuffer(this.#device, this.#instanceBuffer, visible);
    this.stats.lastUploadedBytes = uploadedBytes;

    if (!this.#bindGroup || this.#boundFrameUniforms !== ctx.frameUniforms) {
      this.#bindGroup = this.#device.createBindGroup({
        label: 'rim-meteors',
        layout: this.#layout,
        entries: [
          { binding: 0, resource: { buffer: ctx.frameUniforms } },
          { binding: 1, resource: { buffer: this.#paramsBuffer } },
          { binding: 2, resource: { buffer: this.#instanceBuffer } },
        ],
      });
      this.#boundFrameUniforms = ctx.frameUniforms;
      this.stats.lastBindGroupRebuilds++;
    }

    let pass: GPURenderPassEncoder | null = null;
    try {
      if (coalesced && shared) {
        pass = shared.encoder;
      } else {
        this.#colorAttachment.view = ctx.colorView;
        this.#depthAttachment.view = ctx.depthView;
        pass = ctx.encoder.beginRenderPass(this.#passDesc);
      }

      applySharedColorViewport(
        pass,
        hifiCtx.targets?.internalWidth,
        hifiCtx.targets?.internalHeight,
        ctx.width,
        ctx.height,
      );
      pass.setPipeline(this.#pipeline);
      pass.setBindGroup(0, this.#bindGroup);
      pass.draw(6, visible, 0, 0);
    } finally {
      if (!coalesced) {
        try {
          pass?.end();
        } finally {
          this.#colorAttachment.view = undefined as unknown as GPUTextureView;
          this.#depthAttachment.view = undefined as unknown as GPUTextureView;
        }
      }
    }

    this.stats.lastVisibleCount = visible;
    this.stats.lastDrawCalls = 1;
    this.stats.lastCoalesced = coalesced;
    this.stats.lastSkippedReason = 'none';
  }

  destroy(): void {
    this.#initToken++;
    this.#destroyed = true;
    this.#device = null;
    this.#pipeline = null;
    this.#usedF16 = false;
    this.#layout = null;
    this.#bindGroup = null;
    this.#boundFrameUniforms = null;
    this.#hasUploadedParams = false;
    this.#uploadedInstanceCount = -1;
    this.stats.lastVisibleCount = 0;
    this.stats.lastDrawCalls = 0;
    this.stats.lastCoalesced = false;
    this.stats.lastUploadedBytes = 0;
    this.stats.lastUsedF16 = false;

    try {
      this.#instanceBuffer?.destroy();
    } catch {}
    this.#instanceBuffer = null;
    try {
      this.#paramsBuffer?.destroy();
    } catch {}
    this.#paramsBuffer = null;

    this.#colorAttachment.view = undefined as unknown as GPUTextureView;
    this.#depthAttachment.view = undefined as unknown as GPUTextureView;
  }
}

const factory: RenderPassFactory = () => new RimMeteorsPass();
export default factory;
