// Auto-discovered high-altitude soaring thermal bird flocks pass (`?flags=sky-flocks`,
// order 238). Coalesces directly into `ctx.sharedColorPass` when depth is writable (zero extra
// passes), fast-skips with 0 draws at night (`sunVis <= 0.15`), on airless worlds, or wrecked
// rings, runs in 1 single instanced draw call (`shader-f16` + `f32`), and allocates zero heap
// objects per frame in `encode()`.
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
import {
  buildMicroEcologyF16Aliases,
  DEFAULT_BIOLUM_RGB,
  DEFAULT_NICHE_PALETTE,
  microEcologyDeviceHasF16,
  RING_NICHE_UNIFORM_FLOATS,
  writeRingNicheUniforms,
} from '../micro-ecology/pass-helpers.ts';
import {
  createSerenityPassState,
  deriveRingMicroEcologyProfile,
  type RingMicroEcologyProfile,
  updateSerenityPassState,
} from '../micro-ecology/ring-native-profile.ts';
import { CYLINDER_LIGHT_SOURCES_FLAG } from '../sky/cylinder-sources.ts';
import { frameLightAtInto } from '../sky/light-compat.ts';
import { syntheticHeightAt } from '../terrain/synthetic.ts';
import { CYLINDER_MATH_WGSL, composeWgsl } from '../wgsl/index.ts';
import { buildSkyBirdMesh } from './mesh.ts';
import {
  createSkyFlocksPackScratch,
  packSkyFlocksInto,
  SKY_BIRD_INSTANCE_BYTES,
  SKY_BIRD_INSTANCE_FLOATS,
  SKY_BIRD_VERTEX_BYTES,
  SKY_FLOCK_DEFAULT_DRAW_DIST_M,
  SKY_FLOCK_MAX_BIRDS,
  SKY_FLOCKS_FLAG,
  SKY_FLOCKS_HDR_CAP,
  SKY_FLOCKS_PASS_ORDER,
  type SkyFlockGroundSampler,
  type SkyFlocksPassStats,
  skyFlocksSkipReason,
} from './placement.ts';
import skyFlocksBodyWgsl from './sky-flocks.wgsl?raw';

/** Feature flag gating high-altitude soaring thermal bird flocks (`?flags=sky-flocks`). */
export const flag = SKY_FLOCKS_FLAG;
export { SKY_FLOCKS_HDR_CAP, SKY_FLOCKS_PASS_ORDER };

export const deviceHasShaderF16 = microEcologyDeviceHasF16;

export function buildSkyFlocksShaderWgsl(useF16 = false): string {
  return composeWgsl(
    buildMicroEcologyF16Aliases('sf', useF16),
    FRAME_UNIFORMS_WGSL,
    CYLINDER_MATH_WGSL,
    skyFlocksBodyWgsl,
  );
}
export const SKY_FLOCKS_SHADER_WGSL = buildSkyFlocksShaderWgsl(false);
export const SKY_FLOCKS_SHADER_F16_WGSL = buildSkyFlocksShaderWgsl(true);

const SF_PARAMS_FLOATS = 4 + RING_NICHE_UNIFORM_FLOATS;
const SF_PARAMS_BYTES = SF_PARAMS_FLOATS * 4;
const SHADER_STAGE_VERTEX = 0x1;
const BUFFER_USAGE_COPY_DST = 0x0008;
const BUFFER_USAGE_INDEX = 0x0010;
const BUFFER_USAGE_VERTEX = 0x0020;
const BUFFER_USAGE_UNIFORM = 0x0040;
const BUFFER_USAGE_STORAGE = 0x0080;

export interface SkyFlocksDebugOverride {
  readonly sunVisible?: number;
}

export interface SkyFlocksPassOptions {
  enabled?: boolean;
  reducedMotion?: boolean;
  drawDistanceM?: number;
  groundSampler?: SkyFlockGroundSampler | null;
}

export class SkyFlocksPass implements RenderPass {
  /** `?flags=cylinder-light-sources`: a closed cylinder's light comes from its own sources (`frameLightAtInto`), as the frame light does. */
  #cylinderSources = false;

  /** Called by the Renderer with the page flags each time the pass is mounted, before its first `encode`. */
  setRenderFlags(flags: ReadonlySet<string>): void {
    this.#cylinderSources = flags.has(CYLINDER_LIGHT_SOURCES_FLAG);
  }

  readonly name = 'sky-flocks';
  readonly order = SKY_FLOCKS_PASS_ORDER;
  lastUsedF16 = false;

  readonly stats: SkyFlocksPassStats = {
    lastVisibleCount: 0,
    lastDrawCalls: 0,
    lastCoalesced: false,
    lastSkippedReason: 'empty',
    lastBindGroupRebuilds: 0,
  };

  #initToken = 0;
  #destroyed = false;
  #usingF16 = false;
  #device: GPUDevice | null = null;
  #ring: RingSpec | null = null;
  #profile: RingMicroEcologyProfile | null = null;
  readonly #serenity = createSerenityPassState(SKY_FLOCK_MAX_BIRDS);
  readonly #uploadedParams = new Float32Array(SF_PARAMS_FLOATS);
  #uploadedParamsValid = false;
  #pipeline: GPURenderPipeline | null = null;
  #opaquePipeline: GPURenderPipeline | null = null;
  #layout: GPUBindGroupLayout | null = null;
  #vertexBuffer: GPUBuffer | null = null;
  #indexBuffer: GPUBuffer | null = null;
  #indexCount = 0;
  #instanceBuffer: GPUBuffer | null = null;
  #paramsBuffer: GPUBuffer | null = null;
  #bindGroup: GPUBindGroup | null = null;
  #boundFrameUniforms: GPUBuffer | null = null;

  #enabled = true;
  #reducedMotion = false;
  #drawDistanceM = SKY_FLOCK_DEFAULT_DRAW_DIST_M;
  #groundSampler: SkyFlockGroundSampler = syntheticHeightAt;
  #debugOverride: SkyFlocksDebugOverride | null = null;

  // Pre-allocated CPU scratch (zero per-frame heap allocations in encode()).
  readonly #scratch = createSkyFlocksPackScratch(SKY_FLOCK_MAX_BIRDS);
  readonly #paramsData = new Float32Array(SF_PARAMS_FLOATS);
  readonly #camPos: RingPos = { ts0: 0, s: 0, u: 0, h: 0 };
  readonly #lightSample = createLightSample();
  readonly #colorAttachment: GPURenderPassColorAttachment = {
    view: undefined as unknown as GPUTextureView,
    loadOp: 'load',
    storeOp: 'store',
  };
  readonly #depthAttachment: GPURenderPassDepthStencilAttachment = {
    view: undefined as unknown as GPUTextureView,
    depthLoadOp: 'load',
    depthStoreOp: 'store',
  };
  readonly #passDesc: GPURenderPassDescriptor;

  constructor(opts?: SkyFlocksPassOptions) {
    if (opts?.enabled !== undefined) this.#enabled = Boolean(opts.enabled);
    if (opts?.reducedMotion !== undefined) this.#reducedMotion = Boolean(opts.reducedMotion);
    if (opts?.drawDistanceM !== undefined) this.setDrawDistanceM(opts.drawDistanceM);
    if (opts?.groundSampler !== undefined) this.setGroundSampler(opts.groundSampler);
    this.#passDesc = {
      label: 'sky-flocks',
      colorAttachments: [this.#colorAttachment],
      depthStencilAttachment: this.#depthAttachment,
    };
  }

  get enabled(): boolean {
    return this.#enabled;
  }
  get reducedMotion(): boolean {
    return this.#reducedMotion;
  }
  get drawDistanceM(): number {
    return this.#drawDistanceM;
  }
  get usingF16(): boolean {
    return this.#usingF16;
  }

  setEnabled(enabled: boolean): void {
    this.#enabled = Boolean(enabled);
  }
  setReducedMotion(reduced: boolean): void {
    this.#reducedMotion = Boolean(reduced);
  }
  setDrawDistanceM(distM: number): void {
    if (Number.isFinite(distM)) this.#drawDistanceM = Math.max(250, Math.min(4_000, distM));
  }
  setGroundSampler(sampler: SkyFlockGroundSampler | null): void {
    this.#groundSampler = sampler ?? syntheticHeightAt;
  }
  setDebugOverride(override: SkyFlocksDebugOverride | null): void {
    this.#debugOverride = override;
  }

  setSerenityGain(gain: number, densityScale: number): void {
    updateSerenityPassState(this.#serenity, gain, densityScale, SKY_FLOCK_MAX_BIRDS);
  }

  setRing(ring: RingSpec): void {
    this.#ring = ring;
    this.#profile = deriveRingMicroEcologyProfile(ring);
  }

  async init(device: GPUDevice, ring: RingSpec): Promise<void> {
    this.destroy();
    const token = ++this.#initToken;
    this.#destroyed = false;
    this.#ring = ring;
    this.#profile = deriveRingMicroEcologyProfile(ring);
    this.#uploadedParamsValid = false;

    let vertexBuffer: GPUBuffer | null = null;
    let indexBuffer: GPUBuffer | null = null;
    let instanceBuffer: GPUBuffer | null = null;
    let paramsBuffer: GPUBuffer | null = null;

    try {
      const mesh = buildSkyBirdMesh();
      const hasF16 = deviceHasShaderF16(device);
      const module = device.createShaderModule({
        label: 'sky-flocks',
        code: hasF16 ? SKY_FLOCKS_SHADER_F16_WGSL : SKY_FLOCKS_SHADER_WGSL,
      });

      const layout = device.createBindGroupLayout({
        label: 'sky-flocks',
        entries: [
          {
            binding: 0,
            visibility: SHADER_STAGE_VERTEX,
            buffer: { type: 'uniform' },
          },
          {
            binding: 1,
            visibility: SHADER_STAGE_VERTEX,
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
        label: 'sky-flocks',
        bindGroupLayouts: [layout],
      });

      const makePipelineDesc = (enableDither: boolean): GPURenderPipelineDescriptor => ({
        label: enableDither ? 'sky-flocks' : 'sky-flocks-opaque',
        layout: pipelineLayout,
        vertex: {
          module,
          entryPoint: 'vsSkyBird',
          buffers: [
            {
              arrayStride: SKY_BIRD_VERTEX_BYTES,
              attributes: [
                { shaderLocation: 0, offset: 0, format: 'float32x4' },
                { shaderLocation: 1, offset: 16, format: 'float32x4' },
              ],
            },
          ],
        },
        fragment: {
          module,
          entryPoint: 'fsSkyBird',
          constants: { SF_ENABLE_DITHER: enableDither ? 1 : 0 },
          targets: [{ format: SCENE_COLOR_FORMAT }],
        },
        depthStencil: {
          format: SCENE_DEPTH_FORMAT,
          depthWriteEnabled: true,
          depthCompare: 'greater',
        },
        primitive: {
          topology: 'triangle-list',
          cullMode: 'back',
          frontFace: 'cw',
        },
      });

      const ditherDesc = makePipelineDesc(true);
      const opaqueDesc = makePipelineDesc(false);
      const [pipeline, opaquePipeline]: [GPURenderPipeline, GPURenderPipeline] =
        typeof device.createRenderPipelineAsync === 'function'
          ? await Promise.all([
              device.createRenderPipelineAsync(ditherDesc),
              device.createRenderPipelineAsync(opaqueDesc),
            ]).catch((): [GPURenderPipeline, GPURenderPipeline] => [
              device.createRenderPipeline(ditherDesc),
              device.createRenderPipeline(opaqueDesc),
            ])
          : [device.createRenderPipeline(ditherDesc), device.createRenderPipeline(opaqueDesc)];

      if (this.#destroyed || token !== this.#initToken) {
        return;
      }

      vertexBuffer = device.createBuffer({
        label: 'sky-flocks-vertices',
        size: mesh.vertices.byteLength,
        usage: BUFFER_USAGE_VERTEX | BUFFER_USAGE_COPY_DST,
      });
      device.queue.writeBuffer(vertexBuffer, 0, mesh.vertices as Float32Array<ArrayBuffer>);

      indexBuffer = device.createBuffer({
        label: 'sky-flocks-indices',
        size: mesh.indices.byteLength,
        usage: BUFFER_USAGE_INDEX | BUFFER_USAGE_COPY_DST,
      });
      device.queue.writeBuffer(indexBuffer, 0, mesh.indices as Uint32Array<ArrayBuffer>);

      instanceBuffer = device.createBuffer({
        label: 'sky-flocks-instances',
        size: SKY_FLOCK_MAX_BIRDS * SKY_BIRD_INSTANCE_BYTES,
        usage: BUFFER_USAGE_STORAGE | BUFFER_USAGE_COPY_DST,
      });

      paramsBuffer = device.createBuffer({
        label: 'sky-flocks-params',
        size: SF_PARAMS_BYTES,
        usage: BUFFER_USAGE_UNIFORM | BUFFER_USAGE_COPY_DST,
      });

      if (this.#destroyed || token !== this.#initToken) {
        vertexBuffer.destroy();
        indexBuffer.destroy();
        instanceBuffer.destroy();
        paramsBuffer.destroy();
        return;
      }

      this.#device = device;
      this.#pipeline = pipeline;
      this.#opaquePipeline = opaquePipeline;
      this.#layout = layout;
      this.#vertexBuffer = vertexBuffer;
      this.#indexBuffer = indexBuffer;
      this.#indexCount = mesh.indices.length;
      this.#instanceBuffer = instanceBuffer;
      this.#paramsBuffer = paramsBuffer;
      this.#usingF16 = hasF16;
      this.#bindGroup = null;
      this.#boundFrameUniforms = null;
      this.#paramsData.fill(Number.NaN);
    } catch (err) {
      try {
        vertexBuffer?.destroy();
      } catch {}
      try {
        indexBuffer?.destroy();
      } catch {}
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
    this.lastUsedF16 = false;

    if (!this.#enabled || !this.#serenity.active) {
      this.stats.lastSkippedReason = 'disabled';
      return;
    }

    const hifiCtx = ctx as HifiFrameContext;
    const shared = hifiCtx?.sharedColorPass;
    // Depth-writing pass (`depthWriteEnabled: true`) must NOT coalesce into a read-only depth pass.
    const coalesced = Boolean(
      shared?.encoder &&
        shared?.hasDepth &&
        shared.hasReadOnlyDepth !== true &&
        hifiCtx.prepassRan !== true,
    );
    const ring = this.#ring ?? ctx?.ring ?? null;

    if (
      this.#destroyed ||
      !this.#device ||
      !this.#pipeline ||
      !this.#opaquePipeline ||
      !this.#layout ||
      !this.#vertexBuffer ||
      !this.#indexBuffer ||
      this.#indexCount <= 0 ||
      !this.#instanceBuffer ||
      !this.#paramsBuffer ||
      !ring ||
      !ctx?.view ||
      !ctx.frameUniforms ||
      (!coalesced &&
        (!ctx.colorView ||
          !ctx.depthView ||
          !ctx.encoder ||
          typeof ctx.encoder.beginRenderPass !== 'function'))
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
      sunVis = this.#lightSample.sunVisible;
    }

    const skip = skyFlocksSkipReason(ring, sunVis);
    if (skip !== 'none') {
      this.stats.lastSkippedReason = skip;
      return;
    }

    this.#camPos.ts0 = ctx.view.ts0;
    this.#camPos.s = ctx.view.s;
    this.#camPos.u = ctx.view.u;
    this.#camPos.h = ctx.view.h;

    const orbitTimeS = this.#reducedMotion ? 0 : safeTimeS;
    const visible = Math.min(
      this.#serenity.effectiveMax,
      packSkyFlocksInto(
        ring,
        this.#camPos,
        ctx.view.yaw,
        ctx.view.fovRad,
        this.#drawDistanceM,
        orbitTimeS,
        this.#scratch,
        this.#groundSampler,
      ),
    );
    if (visible <= 0) {
      this.stats.lastSkippedReason = 'empty';
      return;
    }

    const prof = this.#profile ?? deriveRingMicroEcologyProfile(ring);
    const p = this.#paramsData;
    p[0] = Math.fround(this.#reducedMotion ? 0 : safeTimeS % 1024);
    p[1] = this.#reducedMotion ? 0 : 1;
    p[2] = Math.fround(this.#drawDistanceM);
    p[3] = Math.fround(SKY_FLOCKS_HDR_CAP);
    writeRingNicheUniforms(
      p,
      4,
      prof.palettes.skyFlock ?? DEFAULT_NICHE_PALETTE,
      prof.biolumRgb ?? DEFAULT_BIOLUM_RGB,
      prof.wingAspectMul,
      prof.flapRateMul,
      this.#serenity.alpha,
      prof.biolumGain,
    );
    let paramsDirty = !this.#uploadedParamsValid;
    for (let i = 0; !paramsDirty && i < SF_PARAMS_FLOATS; i++) {
      if (p[i] !== this.#uploadedParams[i]) paramsDirty = true;
    }
    if (paramsDirty) {
      this.#uploadedParams.set(p);
      this.#uploadedParamsValid = true;
      this.#device.queue.writeBuffer(this.#paramsBuffer, 0, p);
    }

    this.#device.queue.writeBuffer(
      this.#instanceBuffer,
      0,
      this.#scratch.instances,
      0,
      visible * SKY_BIRD_INSTANCE_FLOATS,
    );

    if (!this.#bindGroup || this.#boundFrameUniforms !== ctx.frameUniforms) {
      this.#bindGroup = this.#device.createBindGroup({
        label: 'sky-flocks',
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

    // Select zero-discard opaque pipeline (engaging hardware TBDR Early-Z) whenever no visible
    // bird enters the outer 1.6..2.0 km IGN screen-door dither band (`distFade < 0.995`).
    const instData = this.#scratch.instances;
    let needsDither = this.#serenity.alpha < 0.995;
    for (let i = 0; !needsDither && i < visible; i++) {
      if ((instData[i * SKY_BIRD_INSTANCE_FLOATS + 6] ?? 1) < 0.995) {
        needsDither = true;
        break;
      }
    }
    const activePipeline = needsDither ? this.#pipeline : this.#opaquePipeline;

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
      pass.setPipeline(activePipeline);
      pass.setBindGroup(0, this.#bindGroup);
      pass.setVertexBuffer(0, this.#vertexBuffer);
      pass.setIndexBuffer(this.#indexBuffer, 'uint32');
      pass.drawIndexed(this.#indexCount, visible, 0, 0, 0);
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
    this.lastUsedF16 = this.#usingF16;
  }

  destroy(): void {
    this.#initToken++;
    this.#destroyed = true;
    this.#usingF16 = false;
    this.lastUsedF16 = false;
    this.#device = null;
    this.#pipeline = null;
    this.#opaquePipeline = null;
    this.#layout = null;
    this.#bindGroup = null;
    this.#boundFrameUniforms = null;
    this.#indexCount = 0;

    try {
      this.#vertexBuffer?.destroy();
    } catch {}
    try {
      this.#indexBuffer?.destroy();
    } catch {}
    try {
      this.#instanceBuffer?.destroy();
    } catch {}
    try {
      this.#paramsBuffer?.destroy();
    } catch {}
    this.#vertexBuffer = null;
    this.#indexBuffer = null;
    this.#instanceBuffer = null;
    this.#paramsBuffer = null;

    this.#colorAttachment.view = undefined as unknown as GPUTextureView;
    this.#depthAttachment.view = undefined as unknown as GPUTextureView;
  }
}

export function createSkyFlocksPass(opts?: SkyFlocksPassOptions): SkyFlocksPass {
  return new SkyFlocksPass(opts);
}

const _factoryCheck: RenderPassFactory = createSkyFlocksPass;
void _factoryCheck;
export default createSkyFlocksPass;
