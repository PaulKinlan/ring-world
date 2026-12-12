// Arcward Shadow-Square Eclipse Solar Corona Helmet-Streamers & Diamond-Ring Chromosphere
// render pass (`?flags=solar-corona`, order 374 = PASS_ORDER.clouds + 64).
// Auto-discovered by `packages/render/src/frame/passes.ts`.
// Coalesces cleanly into depthless and `hasReadOnlyDepth` (`SC_HW_DEPTH = 1`, hardware
// reversed-Z `depthCompare: 'greater-equal'`) `ctx.sharedColorPass` via `resolveSharedColorPipeline`
// with HiFi-TAA dynres-safe `applySharedColorViewport`, enables `shader-f16` automatically with
// `f32` fallback, allocates zero objects in `encode()`, renders a tight projected solar-corona
// quad (`draw(6)`), runs on BOTH atmospheric and airless vacuum open rings, and fast-skips
// `disabled`, `zero-viewport`, `cylinder`, `wrecked`, `night`, `un-eclipsed`, and
// `away-from-sun` frames with 0 GPU writes/draws.
import type { FrameContext, RenderPass, RenderPassFactory, RingSpec } from '@arcward/core';
import {
  applySharedColorViewport,
  type HifiFrameContext,
  resolveSharedColorPipeline,
} from '../frame/hifi-hooks.ts';
import { SCENE_COLOR_FORMAT, SCENE_DEPTH_FORMAT } from '../frame/targets.ts';
import { CYLINDER_LIGHT_SOURCES_FLAG } from '../sky/cylinder-sources.ts';
import { composeWgsl } from '../wgsl/index.ts';
import {
  createSolarCoronaPackScratch,
  packSolarCoronaUniformsInto,
  SOLAR_CORONA_FLAG,
  SOLAR_CORONA_PASS_ORDER,
  SOLAR_CORONA_UNIFORM_BYTES,
  SOLAR_CORONA_UNIFORM_FLOATS,
  type SolarCoronaDebugOverride,
  type SolarCoronaPackResult,
  type SolarCoronaSkipReason,
} from './model.ts';
import solarCoronaBodyWgsl from './solar-corona.wgsl?raw';

// Standard WebGPU bitflags so Node unit tests run without DOM/WebGPU globals.
const GPU_STAGE_VERTEX = 0x1;
const GPU_STAGE_FRAGMENT = 0x2;
const GPU_USAGE_COPY_DST = 0x08;
const GPU_USAGE_UNIFORM = 0x40;

const SC_F32_ALIASES = 'alias scf16 = f32;\nalias scvec3 = vec3<f32>;';
const SC_F16_ALIASES = 'enable f16;\nalias scf16 = f16;\nalias scvec3 = vec3<f16>;';

function safeDestroy(resource: { destroy(): void } | null | undefined): void {
  try {
    resource?.destroy();
  } catch {
    // Ignore device-lost / double-destroy errors during teardown.
  }
}

/** Composes `SolarCoronaPass` WGSL, enabling `shader-f16` when supported by the adapter. */
export function buildSolarCoronaShaderWgsl(useF16 = false): string {
  return composeWgsl(useF16 ? SC_F16_ALIASES : SC_F32_ALIASES, solarCoronaBodyWgsl);
}

/** Auto-discovery flag for `packages/render/src/frame/passes.ts`. */
export const flag = SOLAR_CORONA_FLAG;
export { SOLAR_CORONA_PASS_ORDER };
export const SOLAR_CORONA_SHADER_WGSL = buildSolarCoronaShaderWgsl(false);

export interface SolarCoronaPassOptions {
  readonly active?: boolean;
  readonly reducedMotion?: boolean;
}

export class SolarCoronaPass implements RenderPass {
  /** `?flags=cylinder-light-sources`: a closed cylinder's light comes from its own sources (`frameLightAtInto`), as the frame light does. */
  #cylinderSources = false;

  /** Called by the Renderer with the page flags each time the pass is mounted, before its first `encode`. */
  setRenderFlags(flags: ReadonlySet<string>): void {
    this.#cylinderSources = flags.has(CYLINDER_LIGHT_SOURCES_FLAG);
  }

  readonly name = 'solar-corona';
  readonly order = SOLAR_CORONA_PASS_ORDER;

  #initToken = 0;
  #device: GPUDevice | null = null;
  #pipeline: GPURenderPipeline | null = null;
  #readOnlyDepthPipeline: GPURenderPipeline | null = null;
  #layout: GPUBindGroupLayout | null = null;
  #uniformBuffer: GPUBuffer | null = null;
  #bindGroup: GPUBindGroup | null = null;
  #boundDepthView: GPUTextureView | null = null;
  #ring: RingSpec | null = null;
  #usedF16 = false;

  #active: boolean;
  #reducedMotion: boolean;
  #override: SolarCoronaDebugOverride | null = null;

  readonly #packScratch = createSolarCoronaPackScratch();
  readonly #packResult: SolarCoronaPackResult = {
    skip: true,
    reason: 'uninitialized',
    totalityStrength: 0,
    diamondStrength: 0,
    sunElevRad: 0,
    sunVisible: 1,
    dotSun: -1,
  };
  readonly #uniforms = new Float32Array(SOLAR_CORONA_UNIFORM_FLOATS);
  readonly #lastUploadedUniforms = new Float32Array(SOLAR_CORONA_UNIFORM_FLOATS);
  #hasUploadedUniforms = false;
  readonly #color: GPURenderPassColorAttachment = {
    view: undefined as unknown as GPUTextureView,
    loadOp: 'load',
    storeOp: 'store',
  };
  readonly #passDesc: GPURenderPassDescriptor;

  lastDrawCalls = 0;
  lastCoalesced = false;
  lastTotalityStrength = 0;
  lastDiamondStrength = 0;
  lastSunElevRad = 0;
  lastSunVisible = 1;
  lastSkipReason: SolarCoronaSkipReason = 'uninitialized';
  lastUploadedBytes = 0;
  lastUsedF16 = false;

  constructor(opts: SolarCoronaPassOptions = {}) {
    this.#active = opts.active ?? true;
    this.#reducedMotion = Boolean(opts.reducedMotion);
    this.#passDesc = {
      label: 'solar-corona',
      colorAttachments: [this.#color],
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

  setDebugOverride(override: SolarCoronaDebugOverride | null): void {
    this.#override = override;
  }

  async init(device: GPUDevice, ring: RingSpec): Promise<void> {
    this.destroy();
    const token = ++this.#initToken;
    this.#ring = ring;

    let uniformBuffer: GPUBuffer | null = null;
    try {
      const hasF16 = Boolean(device.features?.has?.('shader-f16'));
      const layout = device.createBindGroupLayout({
        label: 'solar-corona',
        entries: [
          {
            binding: 0,
            visibility: GPU_STAGE_VERTEX | GPU_STAGE_FRAGMENT,
            buffer: { type: 'uniform' },
          },
          {
            binding: 1,
            visibility: GPU_STAGE_VERTEX | GPU_STAGE_FRAGMENT,
            texture: { sampleType: 'depth' },
          },
        ],
      });
      const pipelineLayout = device.createPipelineLayout({ bindGroupLayouts: [layout] });
      const createPipe = (desc: GPURenderPipelineDescriptor) =>
        typeof device.createRenderPipelineAsync === 'function'
          ? device.createRenderPipelineAsync(desc)
          : Promise.resolve(device.createRenderPipeline(desc));

      const compilePipelines = async (
        useF16: boolean,
      ): Promise<{ depthless: GPURenderPipeline; readOnlyDepth: GPURenderPipeline } | null> => {
        const module = device.createShaderModule({
          label: useF16 ? 'solar-corona-f16' : 'solar-corona-f32',
          code: buildSolarCoronaShaderWgsl(useF16),
        });
        const pipelineDesc: GPURenderPipelineDescriptor = {
          label: 'solar-corona',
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
        const depthless = await createPipe(pipelineDesc);
        if (this.#initToken !== token) return null;

        const readOnlyDepth = await createPipe({
          ...pipelineDesc,
          label: 'solar-corona (ro-depth)',
          fragment: pipelineDesc.fragment
            ? {
                ...pipelineDesc.fragment,
                constants: { SC_HW_DEPTH: 1 },
              }
            : undefined,
          depthStencil: {
            format: SCENE_DEPTH_FORMAT,
            depthWriteEnabled: false,
            depthCompare: 'greater-equal',
          },
        });
        if (this.#initToken !== token) return null;
        return { depthless, readOnlyDepth };
      };

      let usedF16 = hasF16;
      let compiled: { depthless: GPURenderPipeline; readOnlyDepth: GPURenderPipeline } | null;
      if (hasF16) {
        try {
          compiled = await compilePipelines(true);
        } catch {
          if (this.#initToken !== token) return;
          usedF16 = false;
          compiled = await compilePipelines(false);
        }
      } else {
        compiled = await compilePipelines(false);
      }

      if (!compiled || this.#initToken !== token) return;

      uniformBuffer = device.createBuffer({
        label: 'solar-corona-uniforms',
        size: SOLAR_CORONA_UNIFORM_BYTES,
        usage: GPU_USAGE_UNIFORM | GPU_USAGE_COPY_DST,
      });
      if (this.#initToken !== token) {
        safeDestroy(uniformBuffer);
        return;
      }

      this.#device = device;
      this.#layout = layout;
      this.#uniformBuffer = uniformBuffer;
      this.#pipeline = compiled.depthless;
      this.#readOnlyDepthPipeline = compiled.readOnlyDepth;
      this.#usedF16 = usedF16;
      this.lastUsedF16 = usedF16;
      this.lastSkipReason = 'ok';
    } catch (err) {
      safeDestroy(uniformBuffer);
      if (this.#initToken === token) {
        this.destroy();
      }
      throw err;
    }
  }

  setRing(ring: RingSpec): void {
    this.#ring = ring;
  }

  encode(ctx: FrameContext): void {
    this.lastDrawCalls = 0;
    this.lastCoalesced = false;
    this.lastTotalityStrength = 0;
    this.lastDiamondStrength = 0;
    this.lastSunElevRad = 0;
    this.lastSunVisible = 1;
    this.lastUploadedBytes = 0;

    const device = this.#device;
    const pipeline = this.#pipeline;
    const layout = this.#layout;
    const uniformBuffer = this.#uniformBuffer;
    const ring = (ctx as { ring?: RingSpec }).ring ?? this.#ring;
    const hifi = ctx as HifiFrameContext;
    const shared = hifi?.sharedColorPass;
    const sharedPipe =
      pipeline && resolveSharedColorPipeline(shared, pipeline, this.#readOnlyDepthPipeline);
    if (
      !device ||
      !pipeline ||
      !layout ||
      !uniformBuffer ||
      !ring ||
      !ctx?.view ||
      !ctx.depthView ||
      (!sharedPipe &&
        (!ctx.colorView || !ctx.encoder || typeof ctx.encoder.beginRenderPass !== 'function'))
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
    const w = Number.isFinite(rawW) && rawW >= 1 ? Math.floor(rawW) : 0;
    const h = Number.isFinite(rawH) && rawH >= 1 ? Math.floor(rawH) : 0;

    const packed = packSolarCoronaUniformsInto(
      this.#uniforms,
      ring,
      ctx.view,
      w,
      h,
      ctx.timeS,
      this.#active,
      this.#reducedMotion,
      this.#packScratch,
      this.#override,
      this.#packResult,
      this.#cylinderSources,
    );
    this.lastSunElevRad = packed.sunElevRad;
    this.lastSunVisible = packed.sunVisible;
    if (packed.skip) {
      this.lastSkipReason = packed.reason;
      return;
    }

    let dirty = !this.#hasUploadedUniforms;
    if (!dirty) {
      for (let i = 0; i < SOLAR_CORONA_UNIFORM_FLOATS; i++) {
        if (this.#uniforms[i] !== this.#lastUploadedUniforms[i]) {
          dirty = true;
          break;
        }
      }
    }
    if (dirty) {
      device.queue.writeBuffer(uniformBuffer, 0, this.#uniforms);
      this.#lastUploadedUniforms.set(this.#uniforms);
      this.#hasUploadedUniforms = true;
      this.lastUploadedBytes = SOLAR_CORONA_UNIFORM_BYTES;
    }

    if (!this.#bindGroup || this.#boundDepthView !== ctx.depthView) {
      this.#bindGroup = device.createBindGroup({
        label: 'solar-corona',
        layout,
        entries: [
          { binding: 0, resource: { buffer: uniformBuffer } },
          { binding: 1, resource: ctx.depthView },
        ],
      });
      this.#boundDepthView = ctx.depthView;
    }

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
      shared.encoder.draw(6);
      this.lastDrawCalls = 1;
      this.lastCoalesced = true;
      this.lastTotalityStrength = packed.totalityStrength;
      this.lastDiamondStrength = packed.diamondStrength;
      this.lastSkipReason = 'ok';
      return;
    }

    let rp: GPURenderPassEncoder | null = null;
    try {
      this.#color.view = ctx.colorView;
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
      rp.draw(6);
    } finally {
      try {
        rp?.end();
      } finally {
        this.#color.view = undefined as unknown as GPUTextureView;
      }
    }

    this.lastDrawCalls = 1;
    this.lastTotalityStrength = packed.totalityStrength;
    this.lastDiamondStrength = packed.diamondStrength;
    this.lastSkipReason = 'ok';
  }

  destroy(): void {
    const uniformBuffer = this.#uniformBuffer;
    this.#initToken++;
    this.#uniformBuffer = null;
    this.#pipeline = null;
    this.#readOnlyDepthPipeline = null;
    this.#layout = null;
    this.#bindGroup = null;
    this.#boundDepthView = null;
    this.#color.view = undefined as unknown as GPUTextureView;
    this.#device = null;
    this.#ring = null;
    this.#usedF16 = false;
    this.#hasUploadedUniforms = false;
    this.lastDrawCalls = 0;
    this.lastCoalesced = false;
    this.lastTotalityStrength = 0;
    this.lastDiamondStrength = 0;
    this.lastSunElevRad = 0;
    this.lastSunVisible = 1;
    this.lastSkipReason = 'uninitialized';
    this.lastUploadedBytes = 0;
    this.lastUsedF16 = false;
    safeDestroy(uniformBuffer);
  }
}

const createSolarCoronaPass: RenderPassFactory = () => new SolarCoronaPass();
export default createSolarCoronaPass;
