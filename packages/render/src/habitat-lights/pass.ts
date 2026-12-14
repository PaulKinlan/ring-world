// Auto-discovered nocturnal settlement clusters, coastal harbor lights & ridgeway lanterns
// (`?flags=habitat-lights`, order 292). Coalesces directly into `ctx.sharedColorPass` with
// additive HDR blending and reversed-Z `depthCompare: 'greater-equal'` (`depthWriteEnabled: false`,
// compatible with both writable and read-only depth attachments), fast-skips with 0 draws in
// bright daylight (`sunVis > 0.35`) or on airless/barren worlds, and allocates zero heap objects
// per frame in `encode()`.
import {
  absS,
  FRAME_UNIFORMS_WGSL,
  type FrameContext,
  type RenderPass,
  type RenderPassFactory,
  type RingPos,
  type RingSpec,
  TILE_BASE_M,
} from '@arcward/core';
import { createLightSample } from '@arcward/light';
import { applySharedColorViewport, type HifiFrameContext } from '../frame/hifi-hooks.ts';
import { SCENE_COLOR_FORMAT, SCENE_DEPTH_FORMAT } from '../frame/targets.ts';
import { CYLINDER_LIGHT_SOURCES_FLAG } from '../sky/cylinder-sources.ts';
import { frameLightAtInto } from '../sky/light-compat.ts';
import { syntheticHeightAt } from '../terrain/synthetic.ts';
import { CYLINDER_MATH_WGSL, composeWgsl } from '../wgsl/index.ts';
import habitatLightsBodyWgsl from './habitat-lights.wgsl?raw';
import {
  computeNightLightGain,
  createHabitatLightsPackScratch,
  HABITAT_LIGHT_DEFAULT_DRAW_DIST_M,
  HABITAT_LIGHT_INSTANCE_BYTES,
  HABITAT_LIGHT_INSTANCE_FLOATS,
  HABITAT_LIGHT_MAX_VISIBLE,
  HABITAT_LIGHTS_FLAG,
  HABITAT_LIGHTS_PASS_ORDER,
  type HabitatLightGroundSampler,
  type HabitatLightsPassStats,
  habitatLightsSkipReason,
  packHabitatLightsInto,
} from './placement.ts';

/** Feature flag gating nocturnal settlement & harbor lights (`?flags=habitat-lights`). */
export const flag = HABITAT_LIGHTS_FLAG;

const HL_F32_ALIASES = [
  'alias hlf16 = f32;',
  'alias hlvec2 = vec2<f32>;',
  'alias hlvec3 = vec3<f32>;',
  'alias hlvec4 = vec4<f32>;',
].join('\n');

const HL_F16_ALIASES = [
  'enable f16;',
  'alias hlf16 = f16;',
  'alias hlvec2 = vec2<f16>;',
  'alias hlvec3 = vec3<f16>;',
  'alias hlvec4 = vec4<f16>;',
].join('\n');

/**
 * Composes WGSL for `HabitatLightsPass`, enabling `shader-f16` packed varyings when supported
 * by the adapter (`f32` fallback for SwiftShader / non-f16).
 */
export function buildHabitatLightsShaderWgsl(useF16 = false): string {
  return composeWgsl(
    useF16 ? HL_F16_ALIASES : HL_F32_ALIASES,
    FRAME_UNIFORMS_WGSL,
    CYLINDER_MATH_WGSL,
    habitatLightsBodyWgsl,
  );
}

/** Full composed WGSL shader source (`f32` fallback exported for unit/browser inspection). */
export const HABITAT_LIGHTS_SHADER_WGSL = buildHabitatLightsShaderWgsl(false);

/** Full composed `shader-f16` WGSL shader source for hardware `shader-f16` devices. */
export const HABITAT_LIGHTS_SHADER_F16_WGSL = buildHabitatLightsShaderWgsl(true);

/** Hue-preserving HDR ceiling enforced in `habitat-lights.wgsl` (`clampHabitatLightHdr`). */
export const HABITAT_LIGHTS_HDR_CAP = 2.4;

// Safe numeric WebGPU bitflags so Node unit tests run cleanly without DOM/WebGPU globals.
const GPU_STAGE_VERTEX = 0x1;
const GPU_USAGE_COPY_DST = 0x08;
const GPU_USAGE_UNIFORM = 0x40;
const GPU_USAGE_STORAGE = 0x80;

const HL_PARAMS_BYTES = 16;

export interface HabitatLightsPassOptions {
  /** Initial enabled state (default `true`). */
  readonly enabled?: boolean;
  /** Freezes calm atmospheric twinkle for WCAG `prefers-reduced-motion` (default `false`). */
  readonly reducedMotion?: boolean;
  /** Initial draw distance in metres, clamped to `[400, 12000]`. */
  readonly drawDistanceM?: number;
}

export interface HabitatLightsDebugOverride {
  readonly sunVisible?: number;
}

export class HabitatLightsPass implements RenderPass {
  /** `?flags=cylinder-light-sources`: a closed cylinder's light comes from its own sources (`frameLightAtInto`), as the frame light does. */
  #cylinderSources = false;

  /** Called by the Renderer with the page flags each time the pass is mounted, before its first `encode`. */
  setRenderFlags(flags: ReadonlySet<string>): void {
    this.#cylinderSources = flags.has(CYLINDER_LIGHT_SOURCES_FLAG);
  }

  readonly name = 'habitat-lights';
  readonly order = HABITAT_LIGHTS_PASS_ORDER;

  readonly stats: HabitatLightsPassStats = {
    lastVisibleCount: 0,
    lastDrawCalls: 0,
    lastCoalesced: false,
    lastSkippedReason: 'empty',
    lastBindGroupRebuilds: 0,
  };

  #initToken = 0;
  #destroyed = false;
  #device: GPUDevice | null = null;
  #ring: RingSpec | null = null;
  #pipeline: GPURenderPipeline | null = null;
  #layout: GPUBindGroupLayout | null = null;
  #instanceBuffer: GPUBuffer | null = null;
  #paramsBuffer: GPUBuffer | null = null;
  #bindGroup: GPUBindGroup | null = null;
  #boundFrameUniforms: GPUBuffer | null = null;

  #enabled = true;
  #reducedMotion = false;
  #usingF16 = false;
  #drawDistanceM = HABITAT_LIGHT_DEFAULT_DRAW_DIST_M;
  #groundSampler: HabitatLightGroundSampler = syntheticHeightAt;
  #debugOverride: HabitatLightsDebugOverride | null = null;

  // Pre-allocated CPU scratch (zero per-frame heap allocations in encode()).
  readonly #scratch = createHabitatLightsPackScratch(HABITAT_LIGHT_MAX_VISIBLE);
  readonly #paramsData = new Float32Array(4);
  readonly #camPos: RingPos = { ts0: 0, s: 0, u: 0, h: 0 };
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

  constructor(options: HabitatLightsPassOptions = {}) {
    if (options.enabled !== undefined) this.#enabled = Boolean(options.enabled);
    if (options.reducedMotion !== undefined) this.#reducedMotion = Boolean(options.reducedMotion);
    if (options.drawDistanceM !== undefined && Number.isFinite(options.drawDistanceM)) {
      this.#drawDistanceM = Math.max(400, Math.min(12_000, options.drawDistanceM));
    }
    this.#passDesc = {
      label: 'habitat-lights',
      colorAttachments: [this.#colorAttachment],
      depthStencilAttachment: this.#depthAttachment,
    };
  }

  /** True when the active pipeline was compiled with hardware `shader-f16`. */
  get usingF16(): boolean {
    return this.#usingF16;
  }

  /** True when nocturnal lights rendering is enabled. */
  get enabled(): boolean {
    return this.#enabled;
  }

  /** True when atmospheric twinkle is frozen for WCAG `prefers-reduced-motion`. */
  get reducedMotion(): boolean {
    return this.#reducedMotion;
  }

  /** Enables or disables nocturnal lights (0-draw fast-skip when disabled). */
  setEnabled(enabled: boolean): void {
    this.#enabled = Boolean(enabled);
  }

  /** Freezes calm atmospheric twinkle when `prefers-reduced-motion` is active. */
  setReducedMotion(reduced: boolean): void {
    this.#reducedMotion = Boolean(reduced);
  }

  /** Configures visibility range in metres (clamped to `[400, 12000]`). */
  setDrawDistanceM(distM: number): void {
    if (Number.isFinite(distM)) {
      this.#drawDistanceM = Math.max(400, Math.min(12_000, distM));
    }
  }

  /** Supplies an optional ground-elevation sampler (defaults to `syntheticHeightAt`). */
  setGroundSampler(sampler: HabitatLightGroundSampler | null): void {
    this.#groundSampler = sampler ?? syntheticHeightAt;
  }

  /** Optional deterministic `sunVisible` override for tests and workbenches (`null` clears). */
  setDebugOverride(override: HabitatLightsDebugOverride | null): void {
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
      const hasF16 =
        typeof device.features?.has === 'function' && device.features.has('shader-f16');
      const module = device.createShaderModule({
        label: 'habitat-lights',
        code: hasF16 ? HABITAT_LIGHTS_SHADER_F16_WGSL : HABITAT_LIGHTS_SHADER_WGSL,
      });

      const layout = device.createBindGroupLayout({
        label: 'habitat-lights',
        entries: [
          {
            binding: 0,
            visibility: GPU_STAGE_VERTEX,
            buffer: { type: 'uniform' },
          },
          {
            binding: 1,
            visibility: GPU_STAGE_VERTEX,
            buffer: { type: 'uniform' },
          },
          {
            binding: 2,
            visibility: GPU_STAGE_VERTEX,
            buffer: { type: 'read-only-storage' },
          },
        ],
      });

      const pipelineLayout = device.createPipelineLayout({
        label: 'habitat-lights',
        bindGroupLayouts: [layout],
      });

      const pipelineDesc: GPURenderPipelineDescriptor = {
        label: 'habitat-lights',
        layout: pipelineLayout,
        vertex: {
          module,
          entryPoint: 'vsHabitatLight',
        },
        fragment: {
          module,
          entryPoint: 'fsHabitatLight',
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

      const pipeline =
        typeof device.createRenderPipelineAsync === 'function'
          ? await device.createRenderPipelineAsync(pipelineDesc)
          : device.createRenderPipeline(pipelineDesc);

      if (this.#destroyed || token !== this.#initToken) {
        return;
      }

      instanceBuffer = device.createBuffer({
        label: 'habitat-lights-instances',
        size: HABITAT_LIGHT_MAX_VISIBLE * HABITAT_LIGHT_INSTANCE_BYTES,
        usage: GPU_USAGE_STORAGE | GPU_USAGE_COPY_DST,
      });

      paramsBuffer = device.createBuffer({
        label: 'habitat-lights-params',
        size: HL_PARAMS_BYTES,
        usage: GPU_USAGE_UNIFORM | GPU_USAGE_COPY_DST,
      });

      if (this.#destroyed || token !== this.#initToken) {
        instanceBuffer.destroy();
        paramsBuffer.destroy();
        return;
      }

      this.#device = device;
      this.#pipeline = pipeline;
      this.#layout = layout;
      this.#instanceBuffer = instanceBuffer;
      this.#paramsBuffer = paramsBuffer;
      this.#bindGroup = null;
      this.#boundFrameUniforms = null;
      this.#usingF16 = hasF16;
      this.#paramsData.fill(Number.NaN);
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

  encode(ctx: FrameContext): void {
    this.stats.lastVisibleCount = 0;
    this.stats.lastDrawCalls = 0;
    this.stats.lastCoalesced = false;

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

    const ring = this.#ring;
    const halfW = Number.isFinite(ring.widthM) && ring.widthM > 0 ? 0.5 * ring.widthM : 0;
    const rawU = Number.isFinite(ctx.view.u) ? ctx.view.u : 0;
    const camUClamped = Math.min(halfW, Math.max(-halfW, rawU));
    const rawAbsS = absS(ctx.view);
    const camAbsS = Number.isFinite(rawAbsS)
      ? rawAbsS
      : (Number.isFinite(ctx.view.ts0) ? ctx.view.ts0 : 0) * TILE_BASE_M +
        (Number.isFinite(ctx.view.s) ? ctx.view.s : 0);
    const safeTimeS = Number.isFinite(ctx.timeS) ? ctx.timeS : 0;

    let sunVis: number;
    if (this.#debugOverride?.sunVisible !== undefined) {
      sunVis = this.#debugOverride.sunVisible;
    } else {
      frameLightAtInto(
        ring,
        camAbsS,
        camUClamped,
        safeTimeS,
        this.#lightSample,
        this.#cylinderSources,
      );
      const rawSunVis = this.#lightSample.sunVisible;
      const skyLight = this.#lightSample.skyLight;
      // On closed cylinders, scattered interior skyLight fills the enclosed volume even over
      // Option B window strips or strip seams where local beam sunVisible is 0, so bright
      // interior daylight still fast-skips nocturnal settlement lights cleanly.
      sunVis =
        ring.ends === 'caps' && Number.isFinite(skyLight)
          ? Math.max(rawSunVis, skyLight * 0.92)
          : rawSunVis;
    }

    const skip = habitatLightsSkipReason(ring, sunVis);
    if (skip !== 'none') {
      this.stats.lastSkippedReason = skip;
      return;
    }

    const nightGain = computeNightLightGain(sunVis);
    if (nightGain <= 0.002) {
      this.stats.lastSkippedReason = 'daylight';
      return;
    }

    this.#camPos.ts0 = ctx.view.ts0;
    this.#camPos.s = ctx.view.s;
    this.#camPos.u = ctx.view.u;
    this.#camPos.h = ctx.view.h;

    const visible = packHabitatLightsInto(
      ring,
      this.#camPos,
      ctx.view.yaw,
      ctx.view.fovRad,
      this.#drawDistanceM,
      this.#scratch,
      this.#groundSampler,
    );
    if (visible <= 0) {
      this.stats.lastSkippedReason = 'empty';
      return;
    }

    const animTime = Math.fround(this.#reducedMotion ? 0 : safeTimeS % 1024);
    const motionScale = this.#reducedMotion ? 0 : 1;
    const gainF32 = Math.fround(nightGain);
    if (
      this.#paramsData[0] !== animTime ||
      this.#paramsData[1] !== motionScale ||
      this.#paramsData[2] !== gainF32 ||
      this.#paramsData[3] !== 0
    ) {
      this.#paramsData[0] = animTime;
      this.#paramsData[1] = motionScale;
      this.#paramsData[2] = gainF32;
      this.#paramsData[3] = 0;
      this.#device.queue.writeBuffer(this.#paramsBuffer, 0, this.#paramsData);
    }

    this.#device.queue.writeBuffer(
      this.#instanceBuffer,
      0,
      this.#scratch.instances,
      0,
      visible * HABITAT_LIGHT_INSTANCE_FLOATS,
    );

    if (!this.#bindGroup || this.#boundFrameUniforms !== ctx.frameUniforms) {
      this.#bindGroup = this.#device.createBindGroup({
        label: 'habitat-lights',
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

    const hifiCtx = ctx as HifiFrameContext;
    const shared = hifiCtx.sharedColorPass;
    // Because depthWriteEnabled is false, this pipeline coalesces safely into ANY sharedColorPass
    // that has depth attached (both writable depth and depthReadOnly: true!).
    const coalesced = Boolean(shared?.hasDepth);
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
    this.#usingF16 = false;
    this.#device = null;
    this.#pipeline = null;
    this.#layout = null;
    this.#bindGroup = null;
    this.#boundFrameUniforms = null;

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

/** Named factory for `HabitatLightsPass` supporting optional WCAG reduced-motion & draw-distance config. */
export function createHabitatLightsPass(options?: HabitatLightsPassOptions): HabitatLightsPass {
  return new HabitatLightsPass(options);
}

const factory: RenderPassFactory = () => createHabitatLightsPass();
export default factory;
