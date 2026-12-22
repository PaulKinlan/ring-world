// GPU-driven local micro-life, dusk fireflies, sunlit pollen, and wind debris (`?flags=micro-life`, #192 PR 2).
// Auto-discovered by `packages/render/src/frame/passes.ts` (`src/*/pass.ts`). Runs at order 320
// (right after `PASS_ORDER.clouds = 310`, strictly before `PASS_ORDER.resolve = 800` / `post = 850`)
// with additive HDR blend and explicit `texture_depth_2d` reversed-Z occlusion reads (no
// `depthStencilAttachment`, avoiding full-screen depth tile loads/transitions on TBDR GPUs, #736).

import {
  absS,
  FRAME_UNIFORMS_WGSL,
  type FrameContext,
  PASS_ORDER,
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
import type { MicroEcologyPassControl } from '../frame/micro-ecology-director.ts';
import {
  adaptSceneDepthWgsl,
  sceneDepthLayoutEntry,
  sceneDepthView,
} from '../frame/scene-depth.ts';
import { SCENE_COLOR_FORMAT } from '../frame/targets.ts';
import { CYLINDER_LIGHT_SOURCES_FLAG } from '../sky/cylinder-sources.ts';
import { frameLightAtInto } from '../sky/light-compat.ts';
import { composeWgsl } from '../wgsl/index.ts';
import {
  type CameraWrap,
  computeCameraWrapInto,
  computeMicroLifeBlendInto,
  isMicroLifeOnOneillWindow,
  MICRO_LIFE_BOX_XY_M,
  MICRO_LIFE_UNIFORM_BYTES,
  MICRO_LIFE_UNIFORM_FLOATS,
  type MicroLifeBlend,
  packMicroLifeUniforms,
  particleCountForQuality,
  seedToU32,
} from './config.ts';
import microLifeBodyWgsl from './micro-life.wgsl?raw';

const DEFAULT_STAR_RGB: readonly [number, number, number] = [1, 1, 1];
const GPU_STAGE_VERTEX = 0x1;
const GPU_STAGE_FRAGMENT = 0x2;
const GPU_BUF_COPY_DST = 0x8;
const GPU_BUF_UNIFORM = 0x40;
const MICRO_LIFE_SERENITY_SKIP_GAIN = 0.005;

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

/** Feature flag gating this pass (`?flags=micro-life`). */
export const flag = 'micro-life';

/** Runs after `clouds` (310) and before `resolve` (800) / `post` (850) so HDR bloom catches fireflies. */
export const MICRO_LIFE_PASS_ORDER = PASS_ORDER.clouds + 10;

/** Builds the composed WGSL source for `MicroLifePass` with optional hardware `shader-f16`. */
export function buildMicroLifeShaderWgsl(useF16: boolean): string {
  const header = useF16
    ? 'enable f16;\nalias mlf16 = f16;\nalias mlvec2 = vec2<f16>;\nalias mlvec3 = vec3<f16>;\nalias mlvec4 = vec4<f16>;'
    : 'alias mlf16 = f32;\nalias mlvec2 = vec2<f32>;\nalias mlvec3 = vec3<f32>;\nalias mlvec4 = vec4<f32>;';
  return composeWgsl(header, FRAME_UNIFORMS_WGSL, microLifeBodyWgsl);
}

/** Full composed WGSL source for the micro-life instanced billboard pass (`f32` fallback). */
export const MICRO_LIFE_SHADER_WGSL = buildMicroLifeShaderWgsl(false);

/** Full composed WGSL source for the micro-life instanced billboard pass (`shader-f16` color shading). */
export const MICRO_LIFE_SHADER_F16_WGSL = buildMicroLifeShaderWgsl(true);

export interface MicroLifeOptions {
  /** Freezes particle drift and firefly pulse to exact 0-byte frames. */
  readonly reducedMotion?: boolean;
}

export interface MicroLifeDebugOverride {
  /** Override `skyLight` in `[0, 1]` for deterministic daylight/night tests. */
  readonly skyLight?: number;
  /** Override `sunVisible` in `[0, 1]`. */
  readonly sunVisible?: number;
  /** Override gust strength in `[0, 1]`. */
  readonly gustStrength?: number;
  /** Override camera altitude (metres) for altitude-fade tests. */
  readonly altitudeM?: number;
}

export class MicroLifePass implements RenderPass, MicroEcologyPassControl {
  /** `?flags=cylinder-light-sources`: a closed cylinder's light comes from its own sources (`frameLightAtInto`), as the frame light does. */
  #cylinderSources = false;

  /** Called by the Renderer with the page flags each time the pass is mounted, before its first `encode`. */
  setRenderFlags(flags: ReadonlySet<string>): void {
    this.#cylinderSources = flags.has(CYLINDER_LIGHT_SOURCES_FLAG);
  }

  readonly name = 'micro-life';
  readonly order = MICRO_LIFE_PASS_ORDER;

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
  #initToken = 0;
  #override: MicroLifeDebugOverride | null = null;
  #reducedMotion = false;
  #usingF16 = false;
  #serenityGain = 1;
  #densityScale = 1;
  #fireflySuppressed = false;

  // Pre-allocated CPU scratch (zero per-frame heap allocations).
  readonly #uniforms = new Float32Array(MICRO_LIFE_UNIFORM_FLOATS);
  readonly #lightSample = createLightSample();
  readonly #wrap: CameraWrap = { sFrac: 0, uFrac: 0, hFrac: 0 };
  readonly #blend: MicroLifeBlend = { pollenGain: 0, fireflyGain: 0, debrisGain: 0, coolTint: 0 };
  readonly #colorAttachment: GPURenderPassColorAttachment = {
    view: undefined as unknown as GPUTextureView,
    loadOp: 'load',
    storeOp: 'store',
  };
  readonly #passDesc: GPURenderPassDescriptor;

  /** Last frame's instanced billboard count (`0` when fast-path skipped on vacuum rings). */
  lastInstanceCount = 0;

  /** True when the last frame's draw coalesced into `ctx.sharedColorPass` instead of opening a pass. */
  lastCoalesced = false;

  /** True when the last drawn frame ran on the hardware `shader-f16` pipeline. */
  lastUsedF16 = false;

  constructor(opts: MicroLifeOptions = {}) {
    this.#reducedMotion = Boolean(opts.reducedMotion);
    this.#passDesc = {
      label: 'micro-life',
      colorAttachments: [this.#colorAttachment],
    };
  }

  /** True when the active pipeline was compiled with hardware `shader-f16`. */
  get usingF16(): boolean {
    return this.#usingF16;
  }

  /** True when drift and firefly pulsation are frozen to exact 0-byte frames. */
  get reducedMotion(): boolean {
    return this.#reducedMotion;
  }

  /** Enables or disables WCAG reduced-motion freeze. */
  setReducedMotion(enabled: boolean): void {
    this.#reducedMotion = Boolean(enabled);
  }

  /** Sets optional test/workbench overrides (`null` clears). */
  setDebugOverride(override: MicroLifeDebugOverride | null): void {
    this.#override = override ?? null;
  }

  /** Wires `MicroEcologySerenityDirector` fade gain and density scalar (`0`-draw skip at `<= 0.005`). */
  setSerenityGain(gain: number, densityScale = 1): void {
    this.#serenityGain = Number.isFinite(gain) ? Math.max(0, Math.min(1, gain)) : 0;
    this.#densityScale = Number.isFinite(densityScale) ? Math.max(0, Math.min(1, densityScale)) : 0;
  }

  /** Suppresses `micro-life` fireflies while `meadow-fireflies` is active under the director. */
  setFireflySuppressed(suppressed: boolean): void {
    this.#fireflySuppressed = Boolean(suppressed);
  }

  async init(device: GPUDevice, ring: RingSpec): Promise<void> {
    this.destroy();
    const token = ++this.#initToken;
    this.#ring = ring;
    this.#seedU32 = seedToU32(ring?.seed ?? 1);

    const layout = device.createBindGroupLayout({
      label: 'micro-life',
      entries: [
        { binding: 0, visibility: GPU_STAGE_VERTEX, buffer: { type: 'uniform' } },
        { binding: 1, visibility: GPU_STAGE_VERTEX, buffer: { type: 'uniform' } },
        sceneDepthLayoutEntry(device, 2, GPU_STAGE_VERTEX | GPU_STAGE_FRAGMENT),
      ],
    });
    const pipelineLayout = device.createPipelineLayout({ bindGroupLayouts: [layout] });

    const compileSharedPipelines = async (tryF16: boolean) => {
      const module = device.createShaderModule({
        label: tryF16 ? 'micro-life-f16' : 'micro-life',
        code: adaptSceneDepthWgsl(
          tryF16 ? MICRO_LIFE_SHADER_F16_WGSL : MICRO_LIFE_SHADER_WGSL,
          featureLevelOf(device),
          ['depthTex'],
        ),
      });
      const pipelineDesc: GPURenderPipelineDescriptor = {
        label: tryF16 ? 'micro-life-f16' : 'micro-life',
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
    if (!pipes || this.#initToken !== token) {
      return;
    }

    let paramsBuffer: GPUBuffer | null = null;
    try {
      paramsBuffer = device.createBuffer({
        label: 'micro-life-uniforms',
        size: MICRO_LIFE_UNIFORM_BYTES,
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
  }

  setRing(ring: RingSpec): void {
    this.#ring = ring;
    this.#seedU32 = seedToU32(ring?.seed ?? 1);
  }

  encode(ctx: FrameContext): void {
    this.lastInstanceCount = 0;
    this.lastCoalesced = false;
    this.lastUsedF16 = false;
    const device = this.#device;
    const pipeline = this.#pipeline;
    const paramsBuffer = this.#paramsBuffer;
    const ring = this.#ring;
    if (!device || !pipeline || !paramsBuffer || !ring) return;
    const serenityGain = this.#serenityGain;
    const densityScale = this.#densityScale;
    if (serenityGain <= MICRO_LIFE_SERENITY_SKIP_GAIN || densityScale <= 0) {
      return;
    }

    if (isMicroLifeOnOneillWindow(ring, ctx.view)) {
      return;
    }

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
      // lcm(TILE_BASE_M = 64, MICRO_LIFE_BOX_XY_M = 28) = 448 = 7 * 64.
      wrapAbsS = (ts0 % 7) * TILE_BASE_M + (s % MICRO_LIFE_BOX_XY_M);
    }
    const safeTimeS = Number.isFinite(ctx.timeS) ? ctx.timeS : 0;
    const sample = this.#lightSample;
    frameLightAtInto(ring, camAbsS, camUClamped, safeTimeS, sample, this.#cylinderSources);

    const camH = Number.isFinite(ctx.view.h) ? ctx.view.h : 0;
    const ov = this.#override;
    const skyLight = ov?.skyLight !== undefined ? ov.skyLight : sample.skyLight;
    const sunVisible = ov?.sunVisible !== undefined ? ov.sunVisible : sample.sunVisible;
    const gustStrength = ov?.gustStrength !== undefined ? ov.gustStrength : 0.35;
    const altitudeM = ov?.altitudeM !== undefined ? ov.altitudeM : camH;

    computeMicroLifeBlendInto(ring, skyLight, sunVisible, gustStrength, this.#blend, altitudeM);
    this.#blend.pollenGain *= serenityGain;
    this.#blend.fireflyGain = this.#fireflySuppressed ? 0 : this.#blend.fireflyGain * serenityGain;
    this.#blend.debrisGain *= serenityGain;
    if (
      this.#blend.pollenGain <= 0.002 &&
      this.#blend.fireflyGain <= 0.002 &&
      this.#blend.debrisGain <= 0.002
    ) {
      return;
    }

    computeCameraWrapInto(wrapAbsS, rawU, camH, this.#wrap);
    packMicroLifeUniforms(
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
    device.queue.writeBuffer(paramsBuffer, 0, this.#uniforms);

    if (
      !this.#bindGroup ||
      this.#boundFrameUniforms !== ctx.frameUniforms ||
      this.#boundDepthView !== ctx.depthView
    ) {
      const layout = this.#layout;
      if (!layout) return;
      this.#bindGroup = device.createBindGroup({
        label: 'micro-life',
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

    const baseInstances = particleCountForQuality(ctx.quality);
    const instances = Math.max(
      1,
      Math.min(baseInstances, Math.round(baseInstances * densityScale)),
    );
    const targets = (ctx as HifiFrameContext).targets;
    const shared = (ctx as HifiFrameContext).sharedColorPass;
    const sharedPipe = resolveSharedColorPipeline(shared, pipeline, this.#readOnlyDepthPipeline);
    if (shared && sharedPipe) {
      applySharedColorViewport(
        shared.encoder,
        targets?.internalWidth,
        targets?.internalHeight,
        ctx.width,
        ctx.height,
      );
      shared.encoder.setPipeline(sharedPipe);
      shared.encoder.setBindGroup(0, this.#bindGroup);
      shared.encoder.draw(4, instances);
      this.lastInstanceCount = instances;
      this.lastCoalesced = true;
      this.lastUsedF16 = this.#usingF16;
      return;
    }

    let rp: GPURenderPassEncoder | null = null;
    try {
      this.#colorAttachment.view = ctx.colorView;
      rp = ctx.encoder.beginRenderPass(this.#passDesc);
      applySharedColorViewport(
        rp,
        targets?.internalWidth,
        targets?.internalHeight,
        ctx.width,
        ctx.height,
      );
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
    this.lastUsedF16 = this.#usingF16;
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
    this.lastInstanceCount = 0;
    this.lastCoalesced = false;
    this.lastUsedF16 = false;
    this.#device = null;
    safeDestroy(paramsBuffer);
  }
}

export function createMicroLifePass(opts: MicroLifeOptions = {}): MicroLifePass {
  return new MicroLifePass(opts);
}

const createMicroLifePassFactory: RenderPassFactory = () => createMicroLifePass();
export default createMicroLifePassFactory;
