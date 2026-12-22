// Order-300 HDR aerial perspective apply pass (`apply-pass.ts`):
// Consumes the froxel 3D volume + Sky-View LUT built by `AtmosphereHifiPass` (order 20)
// and composites aerial perspective + hero-tier light shafts onto `ctx.colorView`.
import {
  FRAME_UNIFORMS_WGSL,
  type FrameContext,
  PASS_ORDER,
  type RenderPass,
  type RingSpec,
} from '@arcward/core';
import { featureLevelOf } from '../device/device.ts';
import { applySharedColorViewport, type HifiFrameContext } from '../frame/hifi-hooks.ts';
import {
  adaptSceneDepthWgsl,
  sceneDepthLayoutEntry,
  sceneDepthView,
} from '../frame/scene-depth.ts';
import { SCENE_COLOR_FORMAT, SCENE_DEPTH_FORMAT } from '../frame/targets.ts';
import { SKY_ATMOS_WGSL } from '../sky/atmosphere.ts';
import { clampSkyBasinHeightM, ringAirThicknessM } from '../sky/geometry.ts';
import { SKY_LIGHT_WGSL } from '../sky/light-compat.ts';
import { isCappedCylinder } from '../sky/oneill.ts';
import applyBodyWgsl from './apply.wgsl?raw';
import commonWgsl from './common.wgsl?raw';
import { type HifiAtmosphereSource, HifiPrepareResolver } from './prepare-lookup.ts';
import { hifiPrecisionHeaderWgsl } from './wgsl-precision.ts';

/** Builds the order-300 aerial-perspective apply shader with `f16` or `f32` color aliases. */
export function buildHifiApplyShaderWgsl(useF16 = false): string {
  return `${hifiPrecisionHeaderWgsl(useF16)}\n${FRAME_UNIFORMS_WGSL}\n${SKY_LIGHT_WGSL}\n${SKY_ATMOS_WGSL}\n${commonWgsl}\n${applyBodyWgsl}`;
}

export const HIFI_APPLY_SHADER_WGSL = buildHifiApplyShaderWgsl(false);

// Numeric WebGPU bitflag fallbacks so headless Node environments without DOM GPU globals work cleanly.
const GPU_STAGE_VERTEX = typeof GPUShaderStage !== 'undefined' ? GPUShaderStage.VERTEX : 0x01;
const GPU_STAGE_FRAGMENT = typeof GPUShaderStage !== 'undefined' ? GPUShaderStage.FRAGMENT : 0x02;

export class AtmosphereHifiApplyPass implements RenderPass {
  readonly name = 'atmo-hifi-apply';
  readonly order = PASS_ORDER.atmosphere;

  readonly #prepare: HifiPrepareResolver;
  #device: GPUDevice | null = null;
  #initToken = 0;
  #pipelineGeneral: GPURenderPipeline | null = null;
  #pipelineInsideAir: GPURenderPipeline | null = null;
  #pipelineGeneralRoDepth: GPURenderPipeline | null = null;
  #pipelineInsideAirRoDepth: GPURenderPipeline | null = null;
  readonly #specPipelines = new Map<string, GPURenderPipeline>();
  #shaderModule: GPUShaderModule | null = null;
  #pipelineLayout: GPUPipelineLayout | null = null;
  #layout: GPUBindGroupLayout | null = null;
  #bindGroup: GPUBindGroup | null = null;
  #altBindGroup: GPUBindGroup | null = null;
  #altFroxelView: GPUTextureView | null = null;
  #boundFrameUniforms: GPUBuffer | null = null;
  #boundParamsBuffer: GPUBuffer | null = null;
  #boundDepthView: GPUTextureView | null = null;
  #boundFroxelView: GPUTextureView | null = null;
  #boundSkyView: GPUTextureView | null = null;
  #boundLutSampler: GPUSampler | null = null;
  #usingF16 = false;
  #enabled = true;

  readonly #color: GPURenderPassColorAttachment = {
    view: undefined as unknown as GPUTextureView,
    loadOp: 'load',
    storeOp: 'store',
  };
  readonly #depthReadOnly: GPURenderPassDepthStencilAttachment = {
    view: undefined as unknown as GPUTextureView,
    depthReadOnly: true,
  };
  readonly #passDesc: GPURenderPassDescriptor = {
    label: 'atmo-hifi apply',
    colorAttachments: [this.#color],
  };
  readonly #passDescRoDepth: GPURenderPassDescriptor = {
    label: 'atmo-hifi apply',
    colorAttachments: [this.#color],
    depthStencilAttachment: this.#depthReadOnly,
  };

  constructor(prepare?: HifiAtmosphereSource) {
    this.#prepare = new HifiPrepareResolver(prepare);
  }

  setEnabled(enabled: boolean): void {
    this.#enabled = enabled;
  }

  /** True when the active aerial-perspective apply pipeline compiled with hardware `shader-f16`. */
  get usingF16(): boolean {
    return this.#usingF16;
  }

  /** Alias of `usingF16` matching the shared render-pass f16 diagnostic contract. */
  get lastUsedF16(): boolean {
    return this.#usingF16;
  }

  #pipelineDesc(
    mod: GPUShaderModule,
    pipelineLayout: GPUPipelineLayout,
    insideAir: boolean,
    roDepth = false,
    cylSources = false,
    fullCylAir = false,
    withinFroxel = false,
  ): GPURenderPipelineDescriptor {
    const vsConstants: Record<string, number> = {
      HIFI_APPLY_INSIDE_AIR: insideAir ? 1 : 0,
      ...(fullCylAir ? { HIFI_APPLY_FULL_CYL_AIR: 1 } : {}),
    };
    const fsConstants: Record<string, number> = {
      HIFI_APPLY_INSIDE_AIR: insideAir ? 1 : 0,
      ...(roDepth ? { HIFI_APPLY_HW_DEPTH: 1 } : {}),
      ...(cylSources ? { HIFI_APPLY_CYL_SOURCES: 1 } : {}),
      ...(fullCylAir ? { HIFI_APPLY_FULL_CYL_AIR: 1 } : {}),
      ...(withinFroxel ? { HIFI_APPLY_WITHIN_FROXEL: 1 } : {}),
    };
    const baseLabel = insideAir ? 'atmo-hifi apply (inside-air)' : 'atmo-hifi apply';
    const suffix = `${cylSources ? ' [cyl]' : ''}${fullCylAir ? ' [full-air]' : ''}${withinFroxel ? ' [froxel]' : ''}${roDepth ? ' [ro-depth]' : ''}`;
    return {
      label: `${baseLabel}${suffix}`,
      layout: pipelineLayout,
      vertex: { module: mod, entryPoint: 'vs', constants: vsConstants },
      fragment: {
        module: mod,
        entryPoint: 'fs',
        constants: fsConstants,
        targets: [
          {
            format: SCENE_COLOR_FORMAT,
            blend: {
              color: { srcFactor: 'one', dstFactor: 'src-alpha', operation: 'add' },
              alpha: { srcFactor: 'zero', dstFactor: 'one', operation: 'add' },
            },
          },
        ],
      },
      primitive: { topology: 'triangle-list' },
      ...(roDepth
        ? {
            depthStencil: {
              format: SCENE_DEPTH_FORMAT,
              depthWriteEnabled: false,
              depthCompare: 'not-equal',
            },
          }
        : {}),
    };
  }

  #getPipeline(
    device: GPUDevice,
    insideAir: boolean,
    roDepth: boolean,
    cylSources: boolean,
    fullCylAir: boolean,
    withinFroxel: boolean,
  ): GPURenderPipeline | null {
    if (!cylSources && !fullCylAir && !withinFroxel) {
      if (!roDepth) {
        return insideAir ? this.#pipelineInsideAir : this.#pipelineGeneral;
      }
      const existing = insideAir ? this.#pipelineInsideAirRoDepth : this.#pipelineGeneralRoDepth;
      if (existing) return existing;
      const mod = this.#shaderModule;
      const pipelineLayout = this.#pipelineLayout;
      if (!mod || !pipelineLayout || typeof device.createRenderPipeline !== 'function') {
        return null;
      }
      const created = device.createRenderPipeline(
        this.#pipelineDesc(mod, pipelineLayout, insideAir, true),
      );
      if (insideAir) {
        this.#pipelineInsideAirRoDepth = created;
      } else {
        this.#pipelineGeneralRoDepth = created;
      }
      return created;
    }

    const key = `${insideAir ? 1 : 0}:${roDepth ? 1 : 0}:${cylSources ? 1 : 0}:${fullCylAir ? 1 : 0}:${withinFroxel ? 1 : 0}`;
    const existing = this.#specPipelines.get(key);
    if (existing) return existing;
    const mod = this.#shaderModule;
    const pipelineLayout = this.#pipelineLayout;
    if (!mod || !pipelineLayout || typeof device.createRenderPipeline !== 'function') {
      return roDepth ? null : insideAir ? this.#pipelineInsideAir : this.#pipelineGeneral;
    }
    const created = device.createRenderPipeline(
      this.#pipelineDesc(
        mod,
        pipelineLayout,
        insideAir,
        roDepth,
        cylSources,
        fullCylAir,
        withinFroxel,
      ),
    );
    this.#specPipelines.set(key, created);
    return created;
  }

  async init(device: GPUDevice, _ring: RingSpec): Promise<void> {
    this.destroy();
    const token = ++this.#initToken;
    const layout = device.createBindGroupLayout({
      label: 'atmo-hifi apply',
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
        sceneDepthLayoutEntry(device, 2, GPU_STAGE_FRAGMENT),
        {
          binding: 3,
          visibility: GPU_STAGE_FRAGMENT,
          texture: { sampleType: 'float', viewDimension: '3d' },
        },
        { binding: 4, visibility: GPU_STAGE_FRAGMENT, texture: { sampleType: 'float' } },
        { binding: 5, visibility: GPU_STAGE_FRAGMENT, sampler: { type: 'filtering' } },
      ],
    });
    let useF16 = Boolean(device.features?.has('shader-f16'));
    const pipelineLayout = device.createPipelineLayout({ bindGroupLayouts: [layout] });
    const compile = (desc: GPURenderPipelineDescriptor): Promise<GPURenderPipeline> =>
      typeof device.createRenderPipelineAsync === 'function'
        ? device.createRenderPipelineAsync(desc)
        : Promise.resolve(device.createRenderPipeline(desc));
    const compileVariant = async (f16: boolean) => {
      const mod = device.createShaderModule({
        label: 'atmo-hifi apply',
        code: adaptSceneDepthWgsl(buildHifiApplyShaderWgsl(f16), featureLevelOf(device), [
          'depthTex',
        ]),
      });
      const [pipelineGeneral, pipelineInsideAir] = await Promise.all([
        compile(this.#pipelineDesc(mod, pipelineLayout, false)),
        compile(this.#pipelineDesc(mod, pipelineLayout, true)),
      ]);
      return { mod, pipelineGeneral, pipelineInsideAir };
    };
    let compiled: Awaited<ReturnType<typeof compileVariant>>;
    try {
      compiled = await compileVariant(useF16);
    } catch (err) {
      if (!useF16 || this.#initToken !== token) throw err;
      useF16 = false;
      compiled = await compileVariant(false);
    }
    if (this.#initToken !== token) return;
    this.#device = device;
    this.#layout = layout;
    this.#shaderModule = compiled.mod;
    this.#pipelineLayout = pipelineLayout;
    this.#pipelineGeneral = compiled.pipelineGeneral;
    this.#pipelineInsideAir = compiled.pipelineInsideAir;
    this.#usingF16 = useF16;
  }

  setRing(_ring: RingSpec): void {
    // Prepare pass handles ring uniform invalidation.
  }

  encode(ctx: FrameContext): void {
    if (!this.#enabled) return;
    const device = this.#device;
    const pipelineGeneral = this.#pipelineGeneral;
    const pipelineInsideAir = this.#pipelineInsideAir;
    const layout = this.#layout;
    const res = this.#prepare.resources(ctx);
    if (!device || !pipelineGeneral || !pipelineInsideAir || !layout || !res || res.isVacuum) {
      return;
    }

    const ring = ctx.ring;
    if (
      !ring ||
      !Number.isFinite(ctx.width) ||
      !(ctx.width >= 1) ||
      !Number.isFinite(ctx.height) ||
      !(ctx.height >= 1) ||
      !Number.isFinite(ring.radiusM) ||
      !(ring.radiusM > 0) ||
      !Number.isFinite(ring.widthM) ||
      !(ring.widthM > 0) ||
      !Number.isFinite(ring.circumferenceM) ||
      !(ring.circumferenceM > 0)
    ) {
      return;
    }
    const hifiCtx = ctx as HifiFrameContext;
    const rawW =
      hifiCtx.targets &&
      Number.isFinite(hifiCtx.targets.internalWidth) &&
      hifiCtx.targets.internalWidth >= 1
        ? hifiCtx.targets.internalWidth
        : ctx.width;
    const rawH =
      hifiCtx.targets &&
      Number.isFinite(hifiCtx.targets.internalHeight) &&
      hifiCtx.targets.internalHeight >= 1
        ? hifiCtx.targets.internalHeight
        : ctx.height;
    const fbW = Math.floor(rawW);
    const fbH = Math.floor(rawH);
    if (fbW <= 0 || fbH <= 0) return;

    const R = ring.radiusM;
    const halfW = 0.5 * ring.widthM;
    const airM = ringAirThicknessM(ring);
    let insideAir = false;
    let fullCylAir = false;
    if (airM > 0 && Number.isFinite(ctx.view.u) && Number.isFinite(ctx.view.h)) {
      const effH = clampSkyBasinHeightM(ring, ctx.view.u, ctx.view.h);
      const ehF32 = Math.fround(effH / R);
      const rcF32 = Math.fround(1 - effH / R);
      const airOverRF32 = Math.fround(airM / R);
      const u0NormF32 = Math.fround(ctx.view.u / halfW);
      insideAir =
        Math.fround(effH) >= 0 &&
        ehF32 > -0.1 &&
        ehF32 < airOverRF32 &&
        Math.abs(u0NormF32) <= 1 &&
        rcF32 > 0;
      fullCylAir = insideAir && isCappedCylinder(ring) && airOverRF32 >= 0.99999;
    }
    const cylSources = res.lightKind === 3;
    const withinFroxel =
      fullCylAir &&
      res.froxelMaxDistM > 0 &&
      Math.hypot(2.2 * R, ring.widthM) <= res.froxelMaxDistM * 0.9;

    // The depth view actually bound: the copy on a compatibility device (#7359).
    const depthBound = sceneDepthView(device, ctx.depthView);
    const sharedInvalid =
      !this.#bindGroup ||
      this.#boundFrameUniforms !== ctx.frameUniforms ||
      this.#boundParamsBuffer !== res.paramsBuffer ||
      this.#boundDepthView !== depthBound ||
      this.#boundSkyView !== res.skyView ||
      this.#boundLutSampler !== res.lutSampler;

    if (sharedInvalid) {
      this.#altBindGroup = null;
      this.#altFroxelView = null;
    }

    if (sharedInvalid || this.#boundFroxelView !== res.froxelView) {
      if (!sharedInvalid && this.#altBindGroup && this.#altFroxelView === res.froxelView) {
        const prevBg = this.#bindGroup;
        const prevView = this.#boundFroxelView;
        this.#bindGroup = this.#altBindGroup;
        this.#boundFroxelView = this.#altFroxelView;
        this.#altBindGroup = prevBg;
        this.#altFroxelView = prevView;
      } else {
        if (!sharedInvalid && this.#bindGroup && this.#boundFroxelView) {
          this.#altBindGroup = this.#bindGroup;
          this.#altFroxelView = this.#boundFroxelView;
        }
        this.#bindGroup = device.createBindGroup({
          label: 'atmo-hifi apply',
          layout,
          entries: [
            { binding: 0, resource: { buffer: ctx.frameUniforms } },
            { binding: 1, resource: { buffer: res.paramsBuffer } },
            { binding: 2, resource: depthBound },
            { binding: 3, resource: res.froxelView },
            { binding: 4, resource: res.skyView },
            { binding: 5, resource: res.lutSampler },
          ],
        });
        this.#boundFrameUniforms = ctx.frameUniforms;
        this.#boundParamsBuffer = res.paramsBuffer;
        this.#boundDepthView = depthBound;
        this.#boundFroxelView = res.froxelView;
        this.#boundSkyView = res.skyView;
        this.#boundLutSampler = res.lutSampler;
      }
    }

    const shared = hifiCtx.sharedColorPass;
    if (shared && (!shared.hasDepth || shared.hasReadOnlyDepth === true)) {
      const sharedPipeline = this.#getPipeline(
        device,
        insideAir,
        shared.hasDepth,
        cylSources,
        fullCylAir,
        withinFroxel,
      );
      if (sharedPipeline) {
        applySharedColorViewport(
          shared.encoder,
          hifiCtx.targets?.internalWidth,
          hifiCtx.targets?.internalHeight,
          ctx.width,
          ctx.height,
        );
        shared.encoder.setPipeline(sharedPipeline);
        shared.encoder.setBindGroup(0, this.#bindGroup);
        shared.encoder.draw(3);
        return;
      }
    }

    const wantsStandaloneRoDepth = !shared && Boolean(ctx.depthView);
    const roPipeline = wantsStandaloneRoDepth
      ? this.#getPipeline(device, insideAir, true, cylSources, fullCylAir, withinFroxel)
      : null;
    const standaloneRoDepth = Boolean(roPipeline);
    const pipeline =
      roPipeline ??
      this.#getPipeline(device, insideAir, false, cylSources, fullCylAir, withinFroxel);
    if (!pipeline) return;

    let pass: GPURenderPassEncoder | null = null;
    try {
      this.#color.view = ctx.colorView;
      if (standaloneRoDepth) {
        this.#depthReadOnly.view = ctx.depthView;
        pass = ctx.encoder.beginRenderPass(this.#passDescRoDepth);
      } else {
        pass = ctx.encoder.beginRenderPass(this.#passDesc);
      }
      applySharedColorViewport(
        pass,
        hifiCtx.targets?.internalWidth,
        hifiCtx.targets?.internalHeight,
        ctx.width,
        ctx.height,
      );
      pass.setPipeline(pipeline);
      pass.setBindGroup(0, this.#bindGroup);
      pass.draw(3);
    } finally {
      try {
        pass?.end();
      } finally {
        this.#color.view = undefined as unknown as GPUTextureView;
        this.#depthReadOnly.view = undefined as unknown as GPUTextureView;
      }
    }
  }

  destroy(): void {
    this.#initToken++;
    this.#prepare.reset();
    this.#pipelineGeneral = null;
    this.#pipelineInsideAir = null;
    this.#pipelineGeneralRoDepth = null;
    this.#pipelineInsideAirRoDepth = null;
    this.#specPipelines.clear();
    this.#shaderModule = null;
    this.#pipelineLayout = null;
    this.#layout = null;
    this.#bindGroup = null;
    this.#altBindGroup = null;
    this.#altFroxelView = null;
    this.#boundFrameUniforms = null;
    this.#boundParamsBuffer = null;
    this.#boundDepthView = null;
    this.#boundFroxelView = null;
    this.#boundSkyView = null;
    this.#boundLutSampler = null;
    this.#usingF16 = false;
    this.#color.view = undefined as unknown as GPUTextureView;
    this.#device = null;
  }
}
