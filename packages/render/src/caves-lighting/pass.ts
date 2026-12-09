// Auto-discovered M3-D cave interior skylight shafts, bounce, and torch/suit-lamp lighting pass
// (`?flags=caves-lighting`, docs/tasks/render-caves-lighting.md, docs/design/16-caves-and-underground.md).
import {
  absS,
  FRAME_UNIFORMS_WGSL,
  type FrameContext,
  type RenderPass,
  type RenderPassFactory,
  type RingSpec,
} from '@arcward/core';
import { createLightSample, lightAtInto } from '@arcward/light';
import type { HifiFrameContext } from '../frame/hifi-hooks.ts';
import { SCENE_COLOR_FORMAT } from '../frame/targets.ts';
import cavesLightingBodyWgsl from './caves-lighting.wgsl?raw';
import {
  CAVES_LIGHTING_FLAG,
  CAVES_LIGHTING_PASS_ORDER,
  CAVES_LIGHTING_UNIFORM_BYTES,
  CAVES_LIGHTING_UNIFORM_FLOATS,
  type CavePointLightInput,
  type CaveShaftInput,
  createCaveLightingPackResult,
  packCaveLightingUniformsInto,
  type SuitHeadlampState,
} from './types.ts';

/** Feature flag gating this pass (`?flags=caves-lighting`, OFF by default). */
export const flag = CAVES_LIGHTING_FLAG;

/** Exported composed WGSL source for static shader checks and diagnostics. */
export const CAVES_LIGHTING_SHADER_WGSL = `${FRAME_UNIFORMS_WGSL}\n${cavesLightingBodyWgsl}`;

export { CAVES_LIGHTING_PASS_ORDER };

export class CavesLightingPass implements RenderPass {
  readonly name = 'caves-lighting';
  readonly order = CAVES_LIGHTING_PASS_ORDER;

  #device: GPUDevice | null = null;
  #pipeline: GPURenderPipeline | null = null;
  #layout: GPUBindGroupLayout | null = null;
  #paramsBuffer: GPUBuffer | null = null;
  #bindGroup: GPUBindGroup | null = null;
  #boundFrameUniforms: GPUBuffer | null = null;
  #boundDepthView: GPUTextureView | null = null;
  #ring: RingSpec | null = null;
  #initGen = 0;

  #surfaceHeightM: number | null = null;
  #enclosure = 0;
  #shafts: readonly CaveShaftInput[] = [];
  #pointLights: readonly CavePointLightInput[] = [];
  #headlamp: SuitHeadlampState = {
    enabled: false,
    radiusM: 28,
    intensity: 1.4,
    colorRgb: [1.0, 0.94, 0.85],
    focus: 0.4,
  };

  // Pre-allocated scratch (zero per-frame heap allocations).
  readonly #uniforms = new Float32Array(CAVES_LIGHTING_UNIFORM_FLOATS);
  readonly #packResult = createCaveLightingPackResult();
  readonly #lightSample = createLightSample();
  readonly #colorAttachment: GPURenderPassColorAttachment = {
    view: undefined as unknown as GPUTextureView,
    loadOp: 'load',
    storeOp: 'store',
  };
  readonly #passDesc: GPURenderPassDescriptor;

  /** True when the last encoded frame emitted draw calls; false when fast-path skipped. */
  lastActive = false;

  /** Number of active shafts + point lights submitted on the last drawn frame. */
  lastActiveShafts = 0;
  lastActivePointLights = 0;
  lastCoalesced = false;

  constructor() {
    this.#passDesc = {
      label: 'caves-lighting',
      colorAttachments: [this.#colorAttachment],
    };
  }

  /** Pushes current surface height (m) and cave enclosure `[0, 1]` (`null` falls back to `h = 0`). */
  setCaveContext(surfaceHeightM: number | null, enclosure = 0): void {
    this.#surfaceHeightM =
      surfaceHeightM !== null && Number.isFinite(surfaceHeightM) ? surfaceHeightM : null;
    this.#enclosure = Number.isFinite(enclosure) ? Math.max(0, Math.min(1, enclosure)) : 0;
  }

  /** Updates active sinkhole/mouth/starwell skylight shafts (`[]` clears). */
  setShafts(shafts: readonly CaveShaftInput[]): void {
    this.#shafts = shafts;
  }

  /** Updates placed cave torches, flares, or beacons (`[]` clears). */
  setPointLights(lights: readonly CavePointLightInput[]): void {
    this.#pointLights = lights;
  }

  /** Enables or configures the player's camera-attached suit headlamp. */
  setSuitHeadlamp(state: Partial<SuitHeadlampState> & { readonly enabled: boolean }): void {
    this.#headlamp = {
      enabled: state.enabled,
      radiusM: state.radiusM ?? this.#headlamp.radiusM,
      intensity: state.intensity ?? this.#headlamp.intensity,
      colorRgb: state.colorRgb ?? this.#headlamp.colorRgb,
      focus: state.focus ?? this.#headlamp.focus,
    };
  }

  async init(device: GPUDevice, ring: RingSpec): Promise<void> {
    this.destroy();
    const gen = ++this.#initGen;
    this.#ring = ring;

    const module = device.createShaderModule({
      label: 'caves-lighting',
      code: CAVES_LIGHTING_SHADER_WGSL,
    });
    const layout = device.createBindGroupLayout({
      label: 'caves-lighting',
      entries: [
        { binding: 0, visibility: GPUShaderStage.FRAGMENT, buffer: { type: 'uniform' } },
        { binding: 1, visibility: GPUShaderStage.FRAGMENT, buffer: { type: 'uniform' } },
        { binding: 2, visibility: GPUShaderStage.FRAGMENT, texture: { sampleType: 'depth' } },
      ],
    });
    const pipelineLayout = device.createPipelineLayout({ bindGroupLayouts: [layout] });

    const pipelineDesc: GPURenderPipelineDescriptor = {
      label: 'caves-lighting',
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
      primitive: { topology: 'triangle-list', cullMode: 'none' },
    };
    const pipeline =
      typeof device.createRenderPipelineAsync === 'function'
        ? await device.createRenderPipelineAsync(pipelineDesc)
        : device.createRenderPipeline(pipelineDesc);

    if (gen !== this.#initGen) return;

    let paramsBuffer: GPUBuffer | null = null;
    try {
      paramsBuffer = device.createBuffer({
        label: 'caves-lighting-uniforms',
        size: CAVES_LIGHTING_UNIFORM_BYTES,
        usage: GPUBufferUsage.UNIFORM | GPUBufferUsage.COPY_DST,
      });
    } catch (err) {
      try {
        paramsBuffer?.destroy();
      } catch {
        // Ignore lost-device cleanup error.
      }
      this.destroy();
      throw err;
    }

    this.#device = device;
    this.#layout = layout;
    this.#paramsBuffer = paramsBuffer;
    this.#pipeline = pipeline;
  }

  setRing(ring: RingSpec): void {
    this.#ring = ring;
  }

  encode(ctx: FrameContext): void {
    this.lastActive = false;
    this.lastActiveShafts = 0;
    this.lastActivePointLights = 0;
    this.lastCoalesced = false;

    const device = this.#device;
    const pipeline = this.#pipeline;
    const paramsBuffer = this.#paramsBuffer;
    const ring = this.#ring;
    if (
      !device ||
      !pipeline ||
      !paramsBuffer ||
      !ring ||
      !Number.isFinite(ring.circumferenceM) ||
      ring.circumferenceM <= 0 ||
      !Number.isFinite(ring.widthM) ||
      ring.widthM <= 0
    ) {
      return;
    }

    const rawAbsS = absS(ctx.view);
    const camAbsS = Number.isFinite(rawAbsS) ? rawAbsS : 0;
    const camU = Number.isFinite(ctx.view.u) ? ctx.view.u : 0;
    const camH = Number.isFinite(ctx.view.h) ? ctx.view.h : 0;
    const safeTimeS = Number.isFinite(ctx.timeS) ? ctx.timeS : 0;

    const depthBelowM =
      this.#surfaceHeightM !== null ? Math.max(0, this.#surfaceHeightM - camH) : Math.max(0, -camH);

    const light = lightAtInto(ring, camAbsS, camU, safeTimeS, this.#lightSample);
    const starTint = ring.star.colorRGB;
    const yaw = Number.isFinite(ctx.view.yaw) ? ctx.view.yaw : 0;
    const pitch = Number.isFinite(ctx.view.pitch) ? ctx.view.pitch : 0;
    const cp = Math.cos(pitch);

    const packed = packCaveLightingUniformsInto(
      this.#uniforms,
      {
        camAbsS,
        camU,
        camH,
        camFwdX: cp * Math.cos(yaw),
        camFwdY: cp * Math.sin(yaw),
        camFwdZ: Math.sin(pitch),
        circumferenceM: ring.circumferenceM,
        ringRadiusM: ring.radiusM,
        timeS: safeTimeS,
        depthBelowM,
        enclosure: this.#enclosure,
        skyLight: light.skyLight,
        sunVisible: light.sunVisible,
        sunRgb: starTint,
        shafts: this.#shafts,
        pointLights: this.#pointLights,
        headlamp: this.#headlamp,
      },
      this.#packResult,
    );

    if (!packed.shouldDraw) {
      return;
    }

    device.queue.writeBuffer(paramsBuffer, 0, this.#uniforms);

    if (
      !this.#bindGroup ||
      this.#boundFrameUniforms !== ctx.frameUniforms ||
      this.#boundDepthView !== ctx.depthView
    ) {
      const layout = this.#layout;
      if (!layout) return;
      this.#bindGroup = device.createBindGroup({
        label: 'caves-lighting',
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

    const shared = (ctx as HifiFrameContext).sharedColorPass;
    if (shared && !shared.hasDepth) {
      const targets = (ctx as HifiFrameContext).targets;
      const rawW =
        targets && Number.isFinite(targets.internalWidth) && targets.internalWidth >= 1
          ? targets.internalWidth
          : ctx.width;
      const rawH =
        targets && Number.isFinite(targets.internalHeight) && targets.internalHeight >= 1
          ? targets.internalHeight
          : ctx.height;
      const w = Number.isFinite(rawW) && rawW >= 1 ? Math.floor(rawW) : 0;
      const h = Number.isFinite(rawH) && rawH >= 1 ? Math.floor(rawH) : 0;
      if (w > 0 && h > 0) {
        if (typeof shared.encoder.setViewport === 'function') {
          shared.encoder.setViewport(0, 0, w, h, 0, 1);
        }
        if (typeof shared.encoder.setScissorRect === 'function') {
          shared.encoder.setScissorRect(0, 0, w, h);
        }
      }
      shared.encoder.setPipeline(pipeline);
      shared.encoder.setBindGroup(0, this.#bindGroup);
      shared.encoder.draw(3);
      this.lastActive = true;
      this.lastActiveShafts = packed.activeShaftCount;
      this.lastActivePointLights = packed.activePointCount;
      this.lastCoalesced = true;
      return;
    }

    let rp: GPURenderPassEncoder | null = null;
    try {
      this.#colorAttachment.view = ctx.colorView;
      rp = ctx.encoder.beginRenderPass(this.#passDesc);
      rp.setPipeline(pipeline);
      rp.setBindGroup(0, this.#bindGroup);
      rp.draw(3);
    } finally {
      try {
        rp?.end();
      } finally {
        this.#colorAttachment.view = undefined as unknown as GPUTextureView;
      }
    }
    this.lastActive = true;
    this.lastActiveShafts = packed.activeShaftCount;
    this.lastActivePointLights = packed.activePointCount;
  }

  destroy(): void {
    this.#initGen++;
    try {
      this.#paramsBuffer?.destroy();
    } catch {
      // Ignore lost-device destroy errors so remaining handles still clear.
    }
    this.#paramsBuffer = null;
    this.#pipeline = null;
    this.#layout = null;
    this.#bindGroup = null;
    this.#boundFrameUniforms = null;
    this.#boundDepthView = null;
    this.#colorAttachment.view = undefined as unknown as GPUTextureView;
    this.#device = null;
    this.lastActive = false;
    this.lastActiveShafts = 0;
    this.lastActivePointLights = 0;
    this.lastCoalesced = false;
  }
}

const createCavesLightingPass: RenderPassFactory = () => new CavesLightingPass();
export default createCavesLightingPass;
