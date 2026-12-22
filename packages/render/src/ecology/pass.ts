// World-anchored M3 ecological vitality, pollen, and damp mist pass (`?flags=ecology`).
// Auto-discovered by `packages/render/src/frame/passes.ts` (`src/*/pass.ts`). Coalesces directly
// into `ctx.sharedColorPass` when `!shared.hasDepth` (order 325, before `resolve = 800`), reads
// `depthTex` in both VS & FS for reversed-Z occlusion, allocates zero objects in `encode()`, and
// short-circuits cleanly when dormant, in vacuum, or above canopy altitude.

import {
  absS,
  FRAME_UNIFORMS_WGSL,
  type FrameContext,
  type RenderPass,
  type RenderPassFactory,
  type RingSpec,
  TILE_BASE_M,
} from '@arcward/core';
import { createLightSample } from '@arcward/light';
import { featureLevelOf } from '../device/device.ts';
import {
  applySharedColorViewport,
  createSharedColorPipelines,
  type HifiFrameContext,
  resolveSharedColorPipeline,
} from '../frame/hifi-hooks.ts';
import {
  adaptSceneDepthWgsl,
  sceneDepthLayoutEntry,
  sceneDepthView,
} from '../frame/scene-depth.ts';
import { SCENE_COLOR_FORMAT } from '../frame/targets.ts';
import { CYLINDER_LIGHT_SOURCES_FLAG } from '../sky/cylinder-sources.ts';
import { frameLightAtInto } from '../sky/light-compat.ts';
import { composeWgsl } from '../wgsl/index.ts';
import ecologyBodyWgsl from './ecology.wgsl?raw';
import {
  computeEcologyBlendInto,
  computeEcologyCameraWrapInto,
  ECOLOGY_ALTITUDE_FADE_END_M,
  ECOLOGY_BOX_XY_M,
  ECOLOGY_FLAG,
  ECOLOGY_PASS_ORDER,
  ECOLOGY_UNIFORM_BYTES,
  ECOLOGY_UNIFORM_FLOATS,
  type EcologyCameraWrap,
  type EcologyDebugOverride,
  type EcologyFieldState,
  type EcologyVisualBlend,
  ecologyInstanceCountForQuality,
  isEcologyOnOneillWindow,
  packEcologyUniformsInto,
  seedToEcologyU32,
} from './types.ts';

const DEFAULT_STAR_RGB: readonly [number, number, number] = [1, 1, 1];
const GPU_STAGE_VERTEX = 0x1;
const GPU_STAGE_FRAGMENT = 0x2;
const GPU_BUF_COPY_DST = 0x8;
const GPU_BUF_UNIFORM = 0x40;

function deviceHasShaderF16(device: GPUDevice | null | undefined): boolean {
  try {
    return Boolean(device?.features?.has?.('shader-f16'));
  } catch {
    return false;
  }
}

function safeDestroy(resource: { destroy(): void } | null | undefined): void {
  try {
    resource?.destroy();
  } catch {
    // Ignore device-lost / double-destroy errors during teardown.
  }
}

/** Feature flag gating this pass (`?flags=ecology`). */
export const flag = ECOLOGY_FLAG;

export { ECOLOGY_PASS_ORDER };

/** Builds the composed WGSL source for `EcologyPass` with optional hardware `shader-f16`. */
export function buildEcologyShaderWgsl(useF16: boolean): string {
  const header = useF16
    ? 'enable f16;\nalias ecof16 = f16;\nalias ecovec2 = vec2<f16>;\nalias ecovec3 = vec3<f16>;\nalias ecovec4 = vec4<f16>;'
    : 'alias ecof16 = f32;\nalias ecovec2 = vec2<f32>;\nalias ecovec3 = vec3<f32>;\nalias ecovec4 = vec4<f32>;';
  return composeWgsl(header, FRAME_UNIFORMS_WGSL, ecologyBodyWgsl);
}

/** Full composed WGSL shader source (`f32` fallback). */
export const ECOLOGY_SHADER_WGSL = buildEcologyShaderWgsl(false);

/** Full composed WGSL shader source (`shader-f16` fragment color & HDR cap). */
export const ECOLOGY_SHADER_F16_WGSL = buildEcologyShaderWgsl(true);

export type EcologySkipReason =
  | 'ok'
  | 'uninitialized'
  | 'inactive'
  | 'vacuum'
  | 'oneill-window'
  | 'altitude'
  | 'low-gain'
  | 'zero-viewport';

export class EcologyPass implements RenderPass {
  /** `?flags=cylinder-light-sources`: a closed cylinder's light comes from its own sources (`frameLightAtInto`), as the frame light does. */
  #cylinderSources = false;

  /** Called by the Renderer with the page flags each time the pass is mounted, before its first `encode`. */
  setRenderFlags(flags: ReadonlySet<string>): void {
    this.#cylinderSources = flags.has(CYLINDER_LIGHT_SOURCES_FLAG);
  }

  readonly name = 'ecology';
  readonly order = ECOLOGY_PASS_ORDER;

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
  #seedU32 = 1;

  #active = true;
  #reducedMotion = false;
  #fieldState: EcologyFieldState | null = null;
  #override: EcologyDebugOverride | null = null;
  #usingF16 = false;

  // Pre-allocated CPU scratch (zero per-frame heap allocations).
  readonly #uniforms = new Float32Array(ECOLOGY_UNIFORM_FLOATS);
  readonly #uniformsU32 = new Uint32Array(this.#uniforms.buffer);
  readonly #uploadedUniformsU32 = new Uint32Array(ECOLOGY_UNIFORM_FLOATS);
  #hasUploadedUniforms = false;
  readonly #lightSample = createLightSample();
  readonly #wrap: EcologyCameraWrap = { sFrac: 0, uFrac: 0, hFrac: 0 };
  readonly #blend: EcologyVisualBlend = {
    sporeGain: 0,
    bloomGain: 0,
    mistGain: 0,
    stressMix: 0,
    seasonSin: 0,
    seasonCos: 1,
    pulseHz: 0,
    driftScale: 1,
  };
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
  lastUploadedBytes = 0;
  lastSkipReason: EcologySkipReason = 'uninitialized';

  constructor() {
    this.#passDesc = {
      label: 'ecology',
      colorAttachments: [this.#colorAttachment],
    };
  }

  /** True when the active pipeline was compiled with hardware `shader-f16`. */
  get usingF16(): boolean {
    return this.#usingF16;
  }

  get active(): boolean {
    return this.#active;
  }

  get reducedMotion(): boolean {
    return this.#reducedMotion;
  }

  /** Enables or mutes ecological overlay rendering cleanly with zero GPU work when off. */
  setActive(active: boolean): void {
    this.#active = Boolean(active);
  }

  /** Updates simulation-driven vitality/stress/moisture metrics (`null` restores ring baseline). */
  setEcologyState(state: EcologyFieldState | null): void {
    this.#fieldState = state ?? null;
  }

  /** Reduces motion drift and eliminates pulse modulation for `prefers-reduced-motion`. */
  setReducedMotion(reduced: boolean): void {
    this.#reducedMotion = Boolean(reduced);
  }

  /** Optional deterministic override for unit/browser/workbench verification (`null` clears). */
  setDebugOverride(override: EcologyDebugOverride | null): void {
    this.#override = override ?? null;
  }

  async init(device: GPUDevice, ring: RingSpec): Promise<void> {
    this.destroy();
    const token = ++this.#initToken;
    this.#ring = ring;
    this.#seedU32 = seedToEcologyU32(ring?.seed ?? 1);

    const layout = device.createBindGroupLayout({
      label: 'ecology',
      entries: [
        { binding: 0, visibility: GPU_STAGE_VERTEX, buffer: { type: 'uniform' } },
        { binding: 1, visibility: GPU_STAGE_VERTEX, buffer: { type: 'uniform' } },
        sceneDepthLayoutEntry(device, 2, GPU_STAGE_VERTEX | GPU_STAGE_FRAGMENT),
      ],
    });
    const pipelineLayout = device.createPipelineLayout({ bindGroupLayouts: [layout] });

    const compileSharedPipelines = async (tryF16: boolean) => {
      const module = device.createShaderModule({
        label: tryF16 ? 'ecology-f16' : 'ecology',
        code: adaptSceneDepthWgsl(
          tryF16 ? ECOLOGY_SHADER_F16_WGSL : ECOLOGY_SHADER_WGSL,
          featureLevelOf(device),
          ['depthTex'],
        ),
      });
      const pipelineDesc: GPURenderPipelineDescriptor = {
        label: tryF16 ? 'ecology-f16' : 'ecology',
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
      return await createSharedColorPipelines(
        device,
        pipelineDesc,
        () => this.#initToken !== token,
      );
    };

    let useF16 = deviceHasShaderF16(device);
    let pipes: Awaited<ReturnType<typeof createSharedColorPipelines>>;
    try {
      pipes = await compileSharedPipelines(useF16);
    } catch (err) {
      if (!useF16 || this.#initToken !== token) throw err;
      useF16 = false;
      pipes = await compileSharedPipelines(false);
    }
    if (!pipes) return;

    let paramsBuffer: GPUBuffer | null = null;
    try {
      paramsBuffer = device.createBuffer({
        label: 'ecology-uniforms',
        size: ECOLOGY_UNIFORM_BYTES,
        usage: GPU_BUF_UNIFORM | GPU_BUF_COPY_DST,
      });
    } catch (err) {
      safeDestroy(paramsBuffer);
      this.destroy();
      throw err;
    }

    this.#device = device;
    this.#layout = layout;
    this.#paramsBuffer = paramsBuffer;
    this.#pipeline = pipes.depthless;
    this.#readOnlyDepthPipeline = pipes.readOnlyDepth;
    this.#usingF16 = useF16;
    this.#hasUploadedUniforms = false;
    this.lastUploadedBytes = 0;
  }

  setRing(ring: RingSpec): void {
    this.#ring = ring;
    this.#seedU32 = seedToEcologyU32(ring?.seed ?? 1);
  }

  encode(ctx: FrameContext): void {
    this.lastInstanceCount = 0;
    this.lastCoalesced = false;
    this.lastActive = false;
    this.lastUsedF16 = false;
    this.lastUploadedBytes = 0;

    const device = this.#device;
    const pipeline = this.#pipeline;
    const layout = this.#layout;
    const paramsBuffer = this.#paramsBuffer;
    const ring = this.#ring;
    if (
      !ctx ||
      !device ||
      !pipeline ||
      !layout ||
      !paramsBuffer ||
      !ring ||
      !ctx.frameUniforms ||
      !ctx.depthView ||
      !ctx.view
    ) {
      this.lastSkipReason = 'uninitialized';
      return;
    }

    if (!this.#active) {
      this.lastSkipReason = 'inactive';
      return;
    }

    const targets = (ctx as HifiFrameContext).targets;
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

    const airDensity = Number.isFinite(ring.atmosphere?.density) ? ring.atmosphere.density : 0;
    if (airDensity <= 0.005) {
      this.lastSkipReason = 'vacuum';
      return;
    }

    if (isEcologyOnOneillWindow(ring, ctx.view)) {
      this.lastSkipReason = 'oneill-window';
      return;
    }

    const ov = this.#override;
    const altitudeM =
      ov?.altitudeM !== undefined ? ov.altitudeM : Number.isFinite(ctx.view.h) ? ctx.view.h : 0;

    const halfW = Number.isFinite(ring.widthM) && ring.widthM > 0 ? 0.5 * ring.widthM : 0;
    const rawU = Number.isFinite(ctx.view.u) ? ctx.view.u : 0;
    const camUClamped = Math.min(halfW, Math.max(-halfW, rawU));
    const rawAbsS = absS(ctx.view);
    let camAbsS = 0;
    let wrapAbsS = 0;
    if (Number.isFinite(rawAbsS)) {
      camAbsS = rawAbsS;
      wrapAbsS = rawAbsS;
    } else {
      const ts0 = Number.isFinite(ctx.view.ts0) ? ctx.view.ts0 : 0;
      const s = Number.isFinite(ctx.view.s) ? ctx.view.s : 0;
      // lcm(TILE_BASE_M = 64, ECOLOGY_BOX_XY_M = 28) = 448 = 7 * 64.
      wrapAbsS = (ts0 % 7) * TILE_BASE_M + (s % ECOLOGY_BOX_XY_M);
    }
    const safeTimeS = Number.isFinite(ctx.timeS) ? ctx.timeS : 0;
    const lightTimeS = this.#reducedMotion ? 0 : safeTimeS;

    const sample = this.#lightSample;
    frameLightAtInto(ring, camAbsS, camUClamped, lightTimeS, sample, this.#cylinderSources);

    computeEcologyBlendInto(
      ring,
      sample.skyLight,
      sample.sunVisible,
      altitudeM,
      this.#fieldState,
      this.#reducedMotion,
      ov,
      this.#blend,
    );

    if (
      this.#blend.bloomGain <= 0.002 &&
      this.#blend.sporeGain <= 0.002 &&
      this.#blend.mistGain <= 0.002
    ) {
      this.lastSkipReason = altitudeM >= ECOLOGY_ALTITUDE_FADE_END_M ? 'altitude' : 'low-gain';
      return;
    }

    const shared = (ctx as HifiFrameContext).sharedColorPass;
    const sharedPipe = resolveSharedColorPipeline(shared, pipeline, this.#readOnlyDepthPipeline);
    const canCoalesce = Boolean(sharedPipe);
    const canStandalone = Boolean(
      ctx.encoder && ctx.colorView && typeof ctx.encoder.beginRenderPass === 'function',
    );
    if (!canCoalesce && !canStandalone) {
      this.lastSkipReason = 'uninitialized';
      return;
    }

    computeEcologyCameraWrapInto(wrapAbsS, rawU, altitudeM, this.#wrap);
    packEcologyUniformsInto(
      this.#uniforms,
      this.#wrap,
      ctx.view.yaw,
      ctx.view.pitch,
      safeTimeS,
      this.#seedU32,
      this.#blend,
      ring.star?.colorRGB ?? DEFAULT_STAR_RGB,
      sample.sunDirLocal,
      this.#reducedMotion,
    );
    let uniformsDirty = !this.#hasUploadedUniforms;
    if (!uniformsDirty) {
      for (let i = 0; i < ECOLOGY_UNIFORM_FLOATS; i++) {
        if (this.#uniformsU32[i] !== this.#uploadedUniformsU32[i]) {
          uniformsDirty = true;
          break;
        }
      }
    }
    if (uniformsDirty) {
      device.queue.writeBuffer(paramsBuffer, 0, this.#uniforms);
      this.#uploadedUniformsU32.set(this.#uniformsU32);
      this.#hasUploadedUniforms = true;
      this.lastUploadedBytes = this.#uniforms.byteLength;
    }

    if (
      !this.#bindGroup ||
      this.#boundFrameUniforms !== ctx.frameUniforms ||
      this.#boundDepthView !== ctx.depthView
    ) {
      this.#bindGroup = device.createBindGroup({
        label: 'ecology',
        layout,
        entries: [
          { binding: 0, resource: { buffer: ctx.frameUniforms } },
          { binding: 1, resource: { buffer: paramsBuffer } },
          { binding: 2, resource: sceneDepthView(device, ctx.depthView) },
        ],
      });
      this.#boundFrameUniforms = ctx.frameUniforms;
      this.#boundDepthView = ctx.depthView;
    }

    const instances = ecologyInstanceCountForQuality(ctx.quality);
    if (canCoalesce && shared && sharedPipe) {
      applySharedColorViewport(shared.encoder, targetW, targetH, ctx.width, ctx.height);
      shared.encoder.setPipeline(sharedPipe);
      shared.encoder.setBindGroup(0, this.#bindGroup);
      shared.encoder.draw(4, instances);
      this.lastInstanceCount = instances;
      this.lastCoalesced = true;
      this.lastActive = true;
      this.lastUsedF16 = this.#usingF16;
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
      rp.draw(4, instances);
    } finally {
      try {
        rp?.end();
      } finally {
        this.#colorAttachment.view = undefined as unknown as GPUTextureView;
      }
    }
    this.lastInstanceCount = instances;
    this.lastActive = true;
    this.lastUsedF16 = this.#usingF16;
    this.lastSkipReason = 'ok';
  }

  destroy(): void {
    const paramsBuffer = this.#paramsBuffer;
    this.#initToken++;
    this.#paramsBuffer = null;
    this.#pipeline = null;
    this.#readOnlyDepthPipeline = null;
    this.#layout = null;
    this.#bindGroup = null;
    this.#boundFrameUniforms = null;
    this.#boundDepthView = null;
    this.#colorAttachment.view = undefined as unknown as GPUTextureView;
    this.#usingF16 = false;
    this.#device = null;
    this.lastInstanceCount = 0;
    this.lastCoalesced = false;
    this.lastActive = false;
    this.lastUsedF16 = false;
    this.lastUploadedBytes = 0;
    this.#hasUploadedUniforms = false;
    this.#uploadedUniformsU32.fill(0);
    this.lastSkipReason = 'uninitialized';
    safeDestroy(paramsBuffer);
  }
}

const createEcologyPass: RenderPassFactory = () => new EcologyPass();
export default createEcologyPass;
