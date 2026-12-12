// WebGPU render pass for shader-composited HTML-in-Canvas frosted-glass HUD panels (Design 66, #5378).
// Named `glass-hud-pass.ts` cleanly without a `flag` export in Slice 1 so Slice 2 can wire
// `pass.ts` + `?flags=glass-hud` + Renderer handoff without registry merge conflicts.
import {
  FRAME_UNIFORMS_WGSL,
  type FrameContext,
  type RenderPass,
  type RingSpec,
} from '@arcward/core';
import { applySharedColorViewport, type HifiFrameContext } from '../frame/hifi-hooks.ts';
import { composeWgsl } from '../wgsl/index.ts';
import {
  GLASS_HUD_PASS_ORDER,
  GLASS_HUD_UNIFORM_BYTES,
  GLASS_HUD_UNIFORM_FLOATS,
  type GlassHudPanelInput,
  MAX_GLASS_HUD_PANELS,
  packGlassHudPanelsInto,
} from './glass-hud.ts';
import glassHudBodyWgsl from './glass-hud.wgsl?raw';

const SHADER_STAGE_VERTEX = 0x1;
const SHADER_STAGE_FRAGMENT = 0x2;
const BUFFER_USAGE_COPY_DST = 0x8;
const BUFFER_USAGE_UNIFORM = 0x40;
const TEX_USAGE_COPY_DST = 0x02;
const TEX_USAGE_TEXTURE_BINDING = 0x04;

/** Composed WGSL shader for `GlassHudPass` (`FRAME_UNIFORMS_WGSL` + `glass-hud.wgsl`). */
export const GLASS_HUD_SHADER_WGSL = composeWgsl(FRAME_UNIFORMS_WGSL, glassHudBodyWgsl);

export type GlassHudSkipReason =
  | 'ok'
  | 'uninitialized'
  | 'inactive'
  | 'empty'
  | 'no-output-target'
  | 'zero-viewport'
  | 'no-visible-panels';

export interface GlassHudPassStats {
  /** Panels drawn in the last `encode` / `encodeInto`. */
  drawn: number;
  /** Draw calls issued in the last `encode` / `encodeInto`. */
  drawCalls: number;
  /** Panels rejected or culled in the last pack step. */
  culled: number;
  /** Uniform bytes uploaded on the last pass (`0` when idle or deduplicated). */
  lastUploadedBytes: number;
  skipReason: GlassHudSkipReason;
}

export interface GlassHudOutputTarget {
  readonly view: GPUTextureView;
  readonly texture?: GPUTexture;
  readonly format: GPUTextureFormat;
  readonly width?: number;
  readonly height?: number;
}

export interface GlassHudFrameContext extends HifiFrameContext {
  /** Optional explicit backdrop view for 6-tap frosted refraction (defaults to resolved/scene HDR view). */
  sceneBackdropView?: GPUTextureView;
  sceneBackdropTexture?: GPUTexture;
  /** True when `sceneBackdropView` contains linear HDR scene radiance (default true for scene/history views). */
  sceneBackdropIsHdr?: boolean;
}

export interface StandaloneGlassHudOptions {
  readonly encoder: GPUCommandEncoder;
  readonly frameUniforms: GPUBuffer;
  readonly outputView: GPUTextureView;
  readonly outputTexture?: GPUTexture;
  readonly outputFormat: GPUTextureFormat;
  readonly width: number;
  readonly height: number;
  readonly backdropView?: GPUTextureView | null;
  readonly backdropTexture?: GPUTexture | null;
  readonly isHdrBackdrop?: boolean;
  readonly phaseRad?: number;
  readonly sunSheenScale?: number;
}

function safeDestroy(resource: { destroy(): void } | null | undefined): void {
  if (!resource) return;
  try {
    resource.destroy();
  } catch {
    // Ignore lost-device errors during teardown.
  }
}

function isSrgbOrFloatLinearTarget(format: GPUTextureFormat): boolean {
  return format.endsWith('-srgb') || format === 'rgba16float';
}

export class GlassHudPass implements RenderPass {
  readonly name = 'glass-hud';
  readonly order = GLASS_HUD_PASS_ORDER;

  #initToken = 0;
  #device: GPUDevice | null = null;
  #layout: GPUBindGroupLayout | null = null;
  #pipelineLayout: GPUPipelineLayout | null = null;
  #module: GPUShaderModule | null = null;
  #sampler: GPUSampler | null = null;
  #paramsBuffer: GPUBuffer | null = null;
  #fallbackTex: GPUTexture | null = null;
  #fallbackView: GPUTextureView | null = null;
  readonly #pipelines = new Map<GPUTextureFormat, GPURenderPipeline>();

  #active = true;
  #reducedMotion = false;
  #highContrast = false;
  #sunSheenScale = 1;
  #panels: readonly GlassHudPanelInput[] = [];
  #outputTarget: GlassHudOutputTarget | null = null;
  #backdropView: GPUTextureView | null = null;
  #backdropTexture: GPUTexture | null = null;
  #backdropIsHdr = true;

  readonly #uniforms = new Float32Array(GLASS_HUD_UNIFORM_FLOATS);
  readonly #lastUploaded = new Float32Array(GLASS_HUD_UNIFORM_FLOATS);
  #lastUploadedFloats = 0;
  readonly #packedIndices = new Int32Array(MAX_GLASS_HUD_PANELS);
  #texViews = new WeakMap<GPUTexture, GPUTextureView>();
  #bindGroupCache = new WeakMap<
    GPUBuffer,
    WeakMap<GPUTextureView, WeakMap<GPUTextureView, GPUBindGroup>>
  >();

  readonly #attachment: GPURenderPassColorAttachment = {
    view: undefined as unknown as GPUTextureView,
    loadOp: 'load',
    storeOp: 'store',
  };
  readonly #passDesc: GPURenderPassDescriptor = {
    label: 'glass-hud',
    colorAttachments: [this.#attachment],
  };

  readonly stats: GlassHudPassStats = {
    drawn: 0,
    drawCalls: 0,
    culled: 0,
    lastUploadedBytes: 0,
    skipReason: 'uninitialized',
  };

  async init(device: GPUDevice, _ring: RingSpec): Promise<void> {
    this.destroy();
    const token = ++this.#initToken;
    let paramsBuffer: GPUBuffer | null = null;
    let fallbackTex: GPUTexture | null = null;
    try {
      const layout = device.createBindGroupLayout({
        label: 'glass-hud',
        entries: [
          {
            binding: 0,
            visibility: SHADER_STAGE_VERTEX | SHADER_STAGE_FRAGMENT,
            buffer: { type: 'uniform' },
          },
          {
            binding: 1,
            visibility: SHADER_STAGE_VERTEX | SHADER_STAGE_FRAGMENT,
            buffer: { type: 'uniform' },
          },
          { binding: 2, visibility: SHADER_STAGE_FRAGMENT, texture: { sampleType: 'float' } },
          { binding: 3, visibility: SHADER_STAGE_FRAGMENT, texture: { sampleType: 'float' } },
          { binding: 4, visibility: SHADER_STAGE_FRAGMENT, sampler: { type: 'filtering' } },
        ],
      });
      const pipelineLayout = device.createPipelineLayout({
        label: 'glass-hud',
        bindGroupLayouts: [layout],
      });
      const module = device.createShaderModule({
        label: 'glass-hud',
        code: GLASS_HUD_SHADER_WGSL,
      });
      const sampler = device.createSampler({
        label: 'glass-hud',
        magFilter: 'linear',
        minFilter: 'linear',
        addressModeU: 'clamp-to-edge',
        addressModeV: 'clamp-to-edge',
      });
      paramsBuffer = device.createBuffer({
        label: 'glass-hud uniforms',
        size: GLASS_HUD_UNIFORM_BYTES,
        usage: BUFFER_USAGE_UNIFORM | BUFFER_USAGE_COPY_DST,
      });
      fallbackTex = device.createTexture({
        label: 'glass-hud fallback 1x1',
        size: [1, 1, 1],
        format: 'rgba8unorm',
        usage: TEX_USAGE_TEXTURE_BINDING | TEX_USAGE_COPY_DST,
      });
      device.queue.writeTexture(
        { texture: fallbackTex },
        new Uint8Array([0, 0, 0, 0]),
        { bytesPerRow: 4 },
        [1, 1, 1],
      );
      if (this.#initToken !== token) {
        safeDestroy(paramsBuffer);
        safeDestroy(fallbackTex);
        return;
      }

      this.#device = device;
      this.#layout = layout;
      this.#pipelineLayout = pipelineLayout;
      this.#module = module;
      this.#sampler = sampler;
      this.#paramsBuffer = paramsBuffer;
      this.#fallbackTex = fallbackTex;
      this.#fallbackView = fallbackTex.createView();
      this.#lastUploadedFloats = 0;

      // Pre-warm common swapchain formats so the first frame with panels incurs zero stall.
      await this.#ensurePipelineAsync(device, 'bgra8unorm', token);
      if (this.#initToken !== token) return;
      await this.#ensurePipelineAsync(device, 'rgba8unorm', token);
      if (this.#initToken !== token) return;

      this.stats.skipReason = this.#panels.length === 0 ? 'empty' : 'ok';
    } catch (err) {
      safeDestroy(paramsBuffer);
      safeDestroy(fallbackTex);
      this.destroy();
      throw err;
    }
  }

  async #ensurePipelineAsync(
    device: GPUDevice,
    format: GPUTextureFormat,
    token: number,
  ): Promise<GPURenderPipeline | null> {
    const cached = this.#pipelines.get(format);
    if (cached) return cached;
    const pipelineLayout = this.#pipelineLayout;
    const module = this.#module;
    if (!pipelineLayout || !module) return null;
    const desc = this.#pipelineDescriptor(pipelineLayout, module, format);
    const pipeline =
      typeof device.createRenderPipelineAsync === 'function'
        ? await device.createRenderPipelineAsync(desc)
        : device.createRenderPipeline(desc);
    if (this.#initToken !== token) return null;
    this.#pipelines.set(format, pipeline);
    return pipeline;
  }

  #getOrCreatePipeline(device: GPUDevice, format: GPUTextureFormat): GPURenderPipeline | null {
    const cached = this.#pipelines.get(format);
    if (cached) return cached;
    const pipelineLayout = this.#pipelineLayout;
    const module = this.#module;
    if (!pipelineLayout || !module) return null;
    const pipeline = device.createRenderPipeline(
      this.#pipelineDescriptor(pipelineLayout, module, format),
    );
    this.#pipelines.set(format, pipeline);
    return pipeline;
  }

  #pipelineDescriptor(
    layout: GPUPipelineLayout,
    module: GPUShaderModule,
    format: GPUTextureFormat,
  ): GPURenderPipelineDescriptor {
    return {
      label: `glass-hud (${format})`,
      layout,
      vertex: { module, entryPoint: 'vs' },
      fragment: {
        module,
        entryPoint: isSrgbOrFloatLinearTarget(format) ? 'fsLinearTarget' : 'fsSrgbEncode',
        targets: [
          {
            format,
            blend: {
              color: { srcFactor: 'one', dstFactor: 'one-minus-src-alpha', operation: 'add' },
              alpha: { srcFactor: 'one', dstFactor: 'one-minus-src-alpha', operation: 'add' },
            },
          },
        ],
      },
      primitive: { topology: 'triangle-strip', cullMode: 'none' },
    };
  }

  setRing(_ring: RingSpec): void {
    // Glass HUD is screen-space; star tint comes live from FrameUniforms.
  }

  /** Sets active HUD panels (`[]` triggers an immediate 0-draw GPU short-circuit). */
  setPanels(panels: readonly GlassHudPanelInput[]): void {
    this.#panels = Array.isArray(panels) ? panels : [];
  }

  setActive(active: boolean): void {
    this.#active = active === true;
  }

  setReducedMotion(reduced: boolean): void {
    this.#reducedMotion = reduced === true;
  }

  setHighContrast(highContrast: boolean): void {
    this.#highContrast = highContrast === true;
  }

  setSunSheenScale(scale: number): void {
    this.#sunSheenScale =
      typeof scale === 'number' && Number.isFinite(scale) ? Math.min(1, Math.max(0, scale)) : 1;
  }

  setOutputTarget(target: GlassHudOutputTarget | null): void {
    this.#outputTarget = target;
  }

  setSceneBackdrop(
    view: GPUTextureView | null,
    isHdr = true,
    texture: GPUTexture | null = null,
  ): void {
    this.#backdropView = view;
    this.#backdropIsHdr = isHdr === true;
    this.#backdropTexture = texture;
  }

  #viewForTexture(texture: GPUTexture): GPUTextureView {
    let view = this.#texViews.get(texture);
    if (!view) {
      view = texture.createView();
      this.#texViews.set(texture, view);
    }
    return view;
  }

  #bindGroupFor(
    device: GPUDevice,
    frameUniforms: GPUBuffer,
    sceneView: GPUTextureView,
    htmlView: GPUTextureView,
  ): GPUBindGroup | null {
    const layout = this.#layout;
    const params = this.#paramsBuffer;
    const sampler = this.#sampler;
    if (!layout || !params || !sampler) return null;

    let byScene = this.#bindGroupCache.get(frameUniforms);
    if (!byScene) {
      byScene = new WeakMap();
      this.#bindGroupCache.set(frameUniforms, byScene);
    }
    let byHtml = byScene.get(sceneView);
    if (!byHtml) {
      byHtml = new WeakMap();
      byScene.set(sceneView, byHtml);
    }
    let bg = byHtml.get(htmlView);
    if (!bg) {
      bg = device.createBindGroup({
        label: 'glass-hud',
        layout,
        entries: [
          { binding: 0, resource: { buffer: frameUniforms } },
          { binding: 1, resource: { buffer: params } },
          { binding: 2, resource: sceneView },
          { binding: 3, resource: htmlView },
          { binding: 4, resource: sampler },
        ],
      });
      byHtml.set(htmlView, bg);
    }
    return bg;
  }

  #uploadIfChanged(device: GPUDevice, params: GPUBuffer): number {
    const uniforms = this.#uniforms;
    const last = this.#lastUploaded;
    let dirty = this.#lastUploadedFloats !== GLASS_HUD_UNIFORM_FLOATS;
    if (!dirty) {
      for (let i = 0; i < GLASS_HUD_UNIFORM_FLOATS; i++) {
        if (uniforms[i] !== last[i]) {
          dirty = true;
          break;
        }
      }
    }
    if (!dirty) return 0;
    device.queue.writeBuffer(params, 0, uniforms);
    last.set(uniforms);
    this.#lastUploadedFloats = GLASS_HUD_UNIFORM_FLOATS;
    return GLASS_HUD_UNIFORM_BYTES;
  }

  encode(ctx: FrameContext): void {
    const gh = ctx as GlassHudFrameContext;
    if (!this.#device || !this.#paramsBuffer) {
      this.stats.drawn = 0;
      this.stats.drawCalls = 0;
      this.stats.culled = 0;
      this.stats.lastUploadedBytes = 0;
      this.stats.skipReason = 'uninitialized';
      return;
    }
    if (!this.#active) {
      this.stats.drawn = 0;
      this.stats.drawCalls = 0;
      this.stats.culled = 0;
      this.stats.lastUploadedBytes = 0;
      this.stats.skipReason = 'inactive';
      return;
    }
    if (this.#panels.length === 0) {
      this.stats.drawn = 0;
      this.stats.drawCalls = 0;
      this.stats.culled = 0;
      this.stats.lastUploadedBytes = 0;
      this.stats.skipReason = 'empty';
      return;
    }

    const outView = gh.outputView ?? this.#outputTarget?.view;
    const outTex = gh.outputTexture ?? this.#outputTarget?.texture;
    const outFormat = gh.outputFormat ?? outTex?.format ?? this.#outputTarget?.format;
    if (!outView || !outFormat) {
      this.stats.drawn = 0;
      this.stats.drawCalls = 0;
      this.stats.culled = 0;
      this.stats.lastUploadedBytes = 0;
      this.stats.skipReason = 'no-output-target';
      return;
    }

    const rawW = outTex?.width ?? this.#outputTarget?.width ?? gh.targets?.outputWidth ?? ctx.width;
    const rawH =
      outTex?.height ?? this.#outputTarget?.height ?? gh.targets?.outputHeight ?? ctx.height;
    const width = Number.isFinite(rawW) ? Math.floor(rawW) : 0;
    const height = Number.isFinite(rawH) ? Math.floor(rawH) : 0;

    // Resolve scene backdrop view without aliasing the render output texture.
    const candidateBackdropView =
      gh.sceneBackdropView ??
      this.#backdropView ??
      gh.targets?.historyWrite ??
      gh.targets?.views?.sceneCopy ??
      ctx.colorView;
    const candidateBackdropTex =
      gh.sceneBackdropTexture ??
      this.#backdropTexture ??
      gh.targets?.historyWriteTexture ??
      gh.targets?.textures?.sceneCopy ??
      gh.targets?.sceneColorTexture;

    const aliasesOutput =
      candidateBackdropView === outView ||
      (outTex !== undefined && candidateBackdropTex === outTex);
    const backdropView = aliasesOutput ? this.#fallbackView : candidateBackdropView;
    const isHdrBackdrop = aliasesOutput
      ? false
      : (gh.sceneBackdropIsHdr ??
        (gh.sceneBackdropView !== undefined
          ? true
          : this.#backdropView !== null
            ? this.#backdropIsHdr
            : true));

    this.encodeInto({
      encoder: ctx.encoder,
      frameUniforms: ctx.frameUniforms,
      outputView: outView,
      outputTexture: outTex,
      outputFormat: outFormat,
      width,
      height,
      backdropView,
      backdropTexture: aliasesOutput ? null : candidateBackdropTex,
      isHdrBackdrop,
      phaseRad: typeof ctx.timeS === 'number' && Number.isFinite(ctx.timeS) ? ctx.timeS : 0,
      sunSheenScale: this.#sunSheenScale,
    });
  }

  /** Zero-allocation direct encode entry point for standalone or post-tonemap hooks. */
  encodeInto(opts: StandaloneGlassHudOptions): boolean {
    const stats = this.stats;
    stats.drawn = 0;
    stats.drawCalls = 0;
    stats.culled = 0;
    stats.lastUploadedBytes = 0;

    const device = this.#device;
    const params = this.#paramsBuffer;
    const fallbackView = this.#fallbackView;
    if (!device || !params || !fallbackView) {
      stats.skipReason = 'uninitialized';
      return false;
    }
    if (!this.#active) {
      stats.skipReason = 'inactive';
      return false;
    }
    if (this.#panels.length === 0) {
      stats.skipReason = 'empty';
      return false;
    }
    if (!opts?.encoder || !opts.outputView || !opts.outputFormat || !opts.frameUniforms) {
      stats.skipReason = 'no-output-target';
      return false;
    }
    const width = Number.isFinite(opts.width) ? Math.floor(opts.width) : 0;
    const height = Number.isFinite(opts.height) ? Math.floor(opts.height) : 0;
    if (width <= 0 || height <= 0) {
      stats.skipReason = 'zero-viewport';
      return false;
    }

    const count = packGlassHudPanelsInto(this.#uniforms, this.#packedIndices, this.#panels, {
      targetWidth: width,
      targetHeight: height,
      isHdrBackdrop: opts.isHdrBackdrop !== false && Boolean(opts.backdropView),
      reducedMotion: this.#reducedMotion,
      highContrast: this.#highContrast,
      sunSheenScale: opts.sunSheenScale ?? this.#sunSheenScale,
      phaseRad: opts.phaseRad ?? 0,
    });
    stats.culled = Math.max(0, this.#panels.length - count);
    if (count === 0) {
      stats.skipReason = 'no-visible-panels';
      return false;
    }

    const pipeline = this.#getOrCreatePipeline(device, opts.outputFormat);
    if (!pipeline) {
      stats.skipReason = 'uninitialized';
      return false;
    }

    const aliasesOutput =
      opts.backdropView === opts.outputView ||
      (opts.outputTexture !== undefined && opts.backdropTexture === opts.outputTexture);
    const sceneView = !aliasesOutput && opts.backdropView ? opts.backdropView : fallbackView;

    stats.lastUploadedBytes = this.#uploadIfChanged(device, params);

    let pass: GPURenderPassEncoder | undefined;
    this.#attachment.view = opts.outputView;
    let draws = 0;
    try {
      pass = opts.encoder.beginRenderPass(this.#passDesc);
      applySharedColorViewport(pass, width, height);
      pass.setPipeline(pipeline);
      for (let i = 0; i < count; i++) {
        const idx = this.#packedIndices[i] ?? -1;
        const panel = idx >= 0 ? this.#panels[idx] : undefined;
        if (!panel) continue;
        const htmlView = this.#viewForTexture(panel.texture);
        const bg = this.#bindGroupFor(device, opts.frameUniforms, sceneView, htmlView);
        if (!bg) continue;
        pass.setBindGroup(0, bg);
        pass.draw(4, 1, 0, i);
        draws++;
      }
      stats.drawn = draws;
      stats.drawCalls = draws;
      stats.skipReason = draws > 0 ? 'ok' : 'no-visible-panels';
      return draws > 0;
    } finally {
      this.#attachment.view = undefined as unknown as GPUTextureView;
      if (pass) pass.end();
    }
  }

  destroy(): void {
    this.#initToken++;
    safeDestroy(this.#paramsBuffer);
    safeDestroy(this.#fallbackTex);
    this.#device = null;
    this.#layout = null;
    this.#pipelineLayout = null;
    this.#module = null;
    this.#sampler = null;
    this.#paramsBuffer = null;
    this.#fallbackTex = null;
    this.#fallbackView = null;
    this.#pipelines.clear();
    this.#texViews = new WeakMap();
    this.#bindGroupCache = new WeakMap();
    this.#outputTarget = null;
    this.#backdropView = null;
    this.#backdropTexture = null;
    this.#lastUploadedFloats = 0;
    this.#attachment.view = undefined as unknown as GPUTextureView;
    this.stats.drawn = 0;
    this.stats.drawCalls = 0;
    this.stats.culled = 0;
    this.stats.lastUploadedBytes = 0;
    this.stats.skipReason = 'uninitialized';
  }
}

export function createGlassHudPass(): GlassHudPass {
  return new GlassHudPass();
}
