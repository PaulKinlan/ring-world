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
import { createLightSample, lightAtInto } from '@arcward/light';
import {
  applySharedColorViewport,
  createSharedColorPipelines,
  type HifiFrameContext,
  resolveSharedColorPipeline,
  type SharedColorPipelinePair,
} from '../frame/hifi-hooks.ts';
import { SCENE_COLOR_FORMAT } from '../frame/targets.ts';
import {
  type CameraWrap,
  computeCameraWrapInto,
  computeMicroLifeBlendInto,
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
const DEFAULT_SPEC_KEY = 7;
const SPEC_KEY_COUNT = 8;
const SPEC_CONSTANTS: readonly Record<string, number>[] = Array.from(
  { length: SPEC_KEY_COUNT },
  (_, key) => ({
    ML_HAS_POLLEN: (key & 1) !== 0 ? 1 : 0,
    ML_HAS_FIREFLY: (key & 2) !== 0 ? 1 : 0,
    ML_HAS_DEBRIS: (key & 4) !== 0 ? 1 : 0,
  }),
);
const MICRO_LIFE_PRIMITIVE: GPUPrimitiveState = { topology: 'triangle-strip', cullMode: 'none' };
const MICRO_LIFE_BLEND_TARGETS: GPUColorTargetState[] = [
  {
    format: SCENE_COLOR_FORMAT,
    blend: {
      color: { srcFactor: 'one', dstFactor: 'one', operation: 'add' },
      alpha: { srcFactor: 'zero', dstFactor: 'one', operation: 'add' },
    },
  },
];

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

/** Full composed WGSL source for the micro-life instanced billboard pass. */
export const MICRO_LIFE_SHADER_WGSL = `${FRAME_UNIFORMS_WGSL}\n${microLifeBodyWgsl}`;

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

export class MicroLifePass implements RenderPass {
  readonly name = 'micro-life';
  readonly order = MICRO_LIFE_PASS_ORDER;

  #device: GPUDevice | null = null;
  #pipeline: GPURenderPipeline | null = null;
  #readOnlyDepthPipeline: GPURenderPipeline | null = null;
  #module: GPUShaderModule | null = null;
  #pipelineLayout: GPUPipelineLayout | null = null;
  #layout: GPUBindGroupLayout | null = null;
  #paramsBuffer: GPUBuffer | null = null;
  #bindGroup: GPUBindGroup | null = null;
  #boundFrameUniforms: GPUBuffer | null = null;
  #boundDepthView: GPUTextureView | null = null;
  #ring: RingSpec | null = null;
  #seedU32 = 1;
  #initToken = 0;
  #override: MicroLifeDebugOverride | null = null;
  readonly #specPipes: Array<SharedColorPipelinePair | null> =
    new Array<SharedColorPipelinePair | null>(SPEC_KEY_COUNT).fill(null);
  readonly #specPending = new Uint8Array(SPEC_KEY_COUNT);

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

  constructor() {
    this.#passDesc = {
      label: 'micro-life',
      colorAttachments: [this.#colorAttachment],
    };
  }

  /** Sets optional test/workbench overrides (`null` clears). */
  setDebugOverride(override: MicroLifeDebugOverride | null): void {
    this.#override = override ?? null;
  }

  async init(device: GPUDevice, ring: RingSpec): Promise<void> {
    this.destroy();
    const token = ++this.#initToken;
    this.#ring = ring;
    this.#seedU32 = seedToU32(ring?.seed ?? 1);

    const module = device.createShaderModule({
      label: 'micro-life',
      code: MICRO_LIFE_SHADER_WGSL,
    });
    const layout = device.createBindGroupLayout({
      label: 'micro-life',
      entries: [
        { binding: 0, visibility: GPUShaderStage.VERTEX, buffer: { type: 'uniform' } },
        { binding: 1, visibility: GPUShaderStage.VERTEX, buffer: { type: 'uniform' } },
        {
          binding: 2,
          visibility: GPUShaderStage.VERTEX | GPUShaderStage.FRAGMENT,
          texture: { sampleType: 'depth' },
        },
      ],
    });
    const pipelineLayout = device.createPipelineLayout({ bindGroupLayouts: [layout] });
    const pipelineDesc: GPURenderPipelineDescriptor = {
      label: 'micro-life',
      layout: pipelineLayout,
      vertex: { module, entryPoint: 'vs', constants: SPEC_CONSTANTS[DEFAULT_SPEC_KEY] },
      fragment: {
        module,
        entryPoint: 'fs',
        targets: MICRO_LIFE_BLEND_TARGETS,
      },
      primitive: MICRO_LIFE_PRIMITIVE,
    };
    const pipes = await createSharedColorPipelines(
      device,
      pipelineDesc,
      () => this.#initToken !== token,
    );
    if (!pipes) {
      return;
    }
    const paramsBuffer = device.createBuffer({
      label: 'micro-life-uniforms',
      size: MICRO_LIFE_UNIFORM_BYTES,
      usage: GPUBufferUsage.UNIFORM | GPUBufferUsage.COPY_DST,
    });
    this.#device = device;
    this.#module = module;
    this.#pipelineLayout = pipelineLayout;
    this.#layout = layout;
    this.#paramsBuffer = paramsBuffer;
    this.#pipeline = pipes.depthless;
    this.#readOnlyDepthPipeline = pipes.readOnlyDepth;
    this.#specPipes[DEFAULT_SPEC_KEY] = pipes;
  }

  #resolveSpecializedPipelines(device: GPUDevice, specKey: number): SharedColorPipelinePair | null {
    const cached = this.#specPipes[specKey];
    if (cached) return cached;
    if (
      specKey !== DEFAULT_SPEC_KEY &&
      this.#specPending[specKey] === 0 &&
      typeof device.createRenderPipelineAsync === 'function'
    ) {
      const module = this.#module;
      const pipelineLayout = this.#pipelineLayout;
      if (module && pipelineLayout) {
        const token = this.#initToken;
        this.#specPending[specKey] = 1;
        void createSharedColorPipelines(
          device,
          {
            label: 'micro-life',
            layout: pipelineLayout,
            vertex: { module, entryPoint: 'vs', constants: SPEC_CONSTANTS[specKey] },
            fragment: { module, entryPoint: 'fs', targets: MICRO_LIFE_BLEND_TARGETS },
            primitive: MICRO_LIFE_PRIMITIVE,
          },
          () => this.#initToken !== token,
        ).then(
          (pair) => {
            if (this.#initToken !== token || !pair) return;
            this.#specPipes[specKey] = pair;
            this.#specPending[specKey] = 0;
          },
          () => {
            // Keep pending marked to avoid repeated recompilation retries on driver error.
          },
        );
      }
    }
    return this.#specPipes[DEFAULT_SPEC_KEY] ?? null;
  }

  setRing(ring: RingSpec): void {
    this.#ring = ring;
    this.#seedU32 = seedToU32(ring?.seed ?? 1);
  }

  encode(ctx: FrameContext): void {
    this.lastInstanceCount = 0;
    this.lastCoalesced = false;
    const device = this.#device;
    const pipeline = this.#pipeline;
    const paramsBuffer = this.#paramsBuffer;
    const ring = this.#ring;
    if (!device || !pipeline || !paramsBuffer || !ring) return;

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
    lightAtInto(ring, camAbsS, camUClamped, safeTimeS, sample);

    const camH = Number.isFinite(ctx.view.h) ? ctx.view.h : 0;
    const ov = this.#override;
    const skyLight = ov?.skyLight !== undefined ? ov.skyLight : sample.skyLight;
    const sunVisible = ov?.sunVisible !== undefined ? ov.sunVisible : sample.sunVisible;
    const gustStrength = ov?.gustStrength !== undefined ? ov.gustStrength : 0.35;
    const altitudeM = ov?.altitudeM !== undefined ? ov.altitudeM : camH;

    computeMicroLifeBlendInto(ring, skyLight, sunVisible, gustStrength, this.#blend, altitudeM);
    const specKey =
      (this.#blend.pollenGain > 0.002 ? 1 : 0) |
      (this.#blend.fireflyGain > 0.002 ? 2 : 0) |
      (this.#blend.debrisGain > 0.002 ? 4 : 0);
    if (specKey === 0) {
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
          { binding: 2, resource: ctx.depthView },
        ],
      });
      this.#boundFrameUniforms = ctx.frameUniforms;
      this.#boundDepthView = ctx.depthView;
    }

    const specPair = this.#resolveSpecializedPipelines(device, specKey);
    const activeDepthless = specPair ? specPair.depthless : pipeline;
    const activeReadOnlyDepth = specPair ? specPair.readOnlyDepth : this.#readOnlyDepthPipeline;
    const instances = particleCountForQuality(ctx.quality);
    const shared = (ctx as HifiFrameContext).sharedColorPass;
    const sharedPipe = resolveSharedColorPipeline(shared, activeDepthless, activeReadOnlyDepth);
    if (shared && sharedPipe) {
      const targets = (ctx as HifiFrameContext).targets;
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
      return;
    }

    let rp: GPURenderPassEncoder | null = null;
    try {
      this.#colorAttachment.view = ctx.colorView;
      rp = ctx.encoder.beginRenderPass(this.#passDesc);
      rp.setPipeline(activeDepthless);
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
  }

  destroy(): void {
    const paramsBuffer = this.#paramsBuffer;
    this.#initToken++;
    this.#paramsBuffer = null;
    this.#pipeline = null;
    this.#readOnlyDepthPipeline = null;
    this.#module = null;
    this.#pipelineLayout = null;
    this.#layout = null;
    this.#bindGroup = null;
    this.#boundFrameUniforms = null;
    this.#boundDepthView = null;
    this.#specPipes.fill(null);
    this.#specPending.fill(0);
    this.#colorAttachment.view = undefined as unknown as GPUTextureView;
    this.#device = null;
    safeDestroy(paramsBuffer);
  }
}

const createMicroLifePass: RenderPassFactory = () => new MicroLifePass();
export default createMicroLifePass;
