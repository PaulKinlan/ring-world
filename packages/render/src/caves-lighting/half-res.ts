// Pooled half-resolution target and bilateral depth-aware composite helper for CavesLightingPass.
import { featureLevelOf } from '../device/device.ts';
import { applySharedColorViewport } from '../frame/hifi-hooks.ts';
import {
  adaptSceneDepthWgsl,
  sceneDepthLayoutEntry,
  sceneDepthView,
} from '../frame/scene-depth.ts';
import { SCENE_COLOR_FORMAT } from '../frame/targets.ts';
import cavesLightingCompositeWgsl from './composite.wgsl?raw';

const GPU_STAGE_FRAGMENT = 0x2;
const GPU_USAGE_TEXTURE_BINDING = 0x04;
const GPU_USAGE_RENDER_ATTACHMENT = 0x10;

/** Both the lighting and composite stages use depth derivatives for edge rejection. */
export function adaptCavesShader(device: GPUDevice, code: string): string {
  const level = featureLevelOf(device);
  // Compatibility supports the default derivative precision, not explicit fine derivatives.
  if (level === 'compatibility') code = code.replace(/\b(dpdx|dpdy)Fine\(/g, '$1(');
  return adaptSceneDepthWgsl(code, level, ['depthTex']);
}

/** Minimum target pixel area above which standalone `CavesLightingPass` renders half-res (`> 720p`). */
const HALF_RES_AREA_THRESHOLD = 1280 * 720;

/** Exported bilateral depth-aware upsample WGSL source for standalone >720p frames. */
export const CAVES_LIGHTING_COMPOSITE_SHADER_WGSL = cavesLightingCompositeWgsl;

interface HalfResTargetsInfo {
  readonly view: GPUTextureView;
  readonly compPipeline: GPURenderPipeline;
  readonly compLayout: GPUBindGroupLayout;
  readonly halfW: number;
  readonly halfH: number;
}

/** Manages pooled half-res render target, bilateral composite pipeline, and bind group reuse. */
export class HalfResCompositeState {
  #compLayout: GPUBindGroupLayout | null = null;
  #compPipeLayout: GPUPipelineLayout | null = null;
  #compModule: GPUShaderModule | null = null;
  #compPipeline: GPURenderPipeline | null = null;
  #compSampler: GPUSampler | null = null;
  #compBindGroup: GPUBindGroup | null = null;
  #boundDepthView: GPUTextureView | null = null;
  #boundHalfView: GPUTextureView | null = null;
  #halfTex: GPUTexture | null = null;
  #halfView: GPUTextureView | null = null;
  #halfW = 0;
  #halfH = 0;

  readonly #halfAttachment: GPURenderPassColorAttachment = {
    view: undefined as unknown as GPUTextureView,
    clearValue: { r: 0, g: 0, b: 0, a: 0 },
    loadOp: 'clear',
    storeOp: 'store',
  };
  readonly #halfPassDesc: GPURenderPassDescriptor = {
    label: 'caves-lighting-half',
    colorAttachments: [this.#halfAttachment],
  };

  prepare(device: GPUDevice, targetW: number, targetH: number): HalfResTargetsInfo | null {
    if (
      targetW * targetH <= HALF_RES_AREA_THRESHOLD ||
      typeof device.createTexture !== 'function' ||
      typeof device.createSampler !== 'function'
    ) {
      return null;
    }
    const compPipeline = this.#ensurePipeline(device);
    if (!compPipeline || !this.#compLayout) return null;
    const halfW = Math.max(1, (targetW + 1) >> 1);
    const halfH = Math.max(1, (targetH + 1) >> 1);
    const view = this.#ensureHalfTarget(device, halfW, halfH);
    if (!view) return null;
    return { view, compPipeline, compLayout: this.#compLayout, halfW, halfH };
  }

  encode(
    device: GPUDevice,
    encoder: GPUCommandEncoder,
    colorView: GPUTextureView,
    depthView: GPUTextureView,
    colorPassDesc: GPURenderPassDescriptor,
    colorAttachment: GPURenderPassColorAttachment,
    lightPipeline: GPURenderPipeline,
    lightBindGroup: GPUBindGroup,
    info: HalfResTargetsInfo,
    internalW: number | undefined,
    internalH: number | undefined,
    fallbackW: number,
    fallbackH: number,
  ): void {
    if (
      !this.#compBindGroup ||
      this.#boundDepthView !== depthView ||
      this.#boundHalfView !== info.view
    ) {
      if (!this.#compSampler) return;
      this.#compBindGroup = device.createBindGroup({
        label: 'caves-lighting-composite',
        layout: info.compLayout,
        entries: [
          { binding: 0, resource: sceneDepthView(device, depthView) },
          { binding: 1, resource: info.view },
          { binding: 2, resource: this.#compSampler },
        ],
      });
      this.#boundDepthView = depthView;
      this.#boundHalfView = info.view;
    }

    let halfRp: GPURenderPassEncoder | null = null;
    try {
      this.#halfAttachment.view = info.view;
      halfRp = encoder.beginRenderPass(this.#halfPassDesc);
      applySharedColorViewport(halfRp, info.halfW, info.halfH, info.halfW, info.halfH);
      halfRp.setPipeline(lightPipeline);
      halfRp.setBindGroup(0, lightBindGroup);
      halfRp.draw(3);
    } finally {
      try {
        halfRp?.end();
      } finally {
        this.#halfAttachment.view = undefined as unknown as GPUTextureView;
      }
    }

    let compRp: GPURenderPassEncoder | null = null;
    try {
      colorAttachment.view = colorView;
      compRp = encoder.beginRenderPass(colorPassDesc);
      applySharedColorViewport(compRp, internalW, internalH, fallbackW, fallbackH);
      compRp.setPipeline(info.compPipeline);
      compRp.setBindGroup(0, this.#compBindGroup);
      compRp.draw(3);
    } finally {
      try {
        compRp?.end();
      } finally {
        colorAttachment.view = undefined as unknown as GPUTextureView;
      }
    }
  }

  destroy(): void {
    try {
      this.#halfTex?.destroy();
    } catch {
      // Ignore lost-device destroy errors so remaining handles still clear.
    }
    this.#compLayout = null;
    this.#compPipeLayout = null;
    this.#compModule = null;
    this.#compPipeline = null;
    this.#compSampler = null;
    this.#compBindGroup = null;
    this.#boundDepthView = null;
    this.#boundHalfView = null;
    this.#halfTex = null;
    this.#halfView = null;
    this.#halfW = 0;
    this.#halfH = 0;
    this.#halfAttachment.view = undefined as unknown as GPUTextureView;
  }

  #ensurePipeline(device: GPUDevice): GPURenderPipeline | null {
    if (this.#compPipeline) return this.#compPipeline;
    if (typeof device.createRenderPipeline !== 'function') return null;
    try {
      const compLayout =
        this.#compLayout ??
        device.createBindGroupLayout({
          label: 'caves-lighting-composite',
          entries: [
            sceneDepthLayoutEntry(device, 0, GPU_STAGE_FRAGMENT),
            { binding: 1, visibility: GPU_STAGE_FRAGMENT, texture: { sampleType: 'float' } },
            { binding: 2, visibility: GPU_STAGE_FRAGMENT, sampler: { type: 'filtering' } },
          ],
        });
      const compSampler =
        this.#compSampler ??
        device.createSampler({
          label: 'caves-lighting-half-linear',
          magFilter: 'linear',
          minFilter: 'linear',
          addressModeU: 'clamp-to-edge',
          addressModeV: 'clamp-to-edge',
        });
      const compPipeLayout =
        this.#compPipeLayout ?? device.createPipelineLayout({ bindGroupLayouts: [compLayout] });
      const compModule =
        this.#compModule ??
        device.createShaderModule({
          label: 'caves-lighting-composite',
          code: adaptCavesShader(device, CAVES_LIGHTING_COMPOSITE_SHADER_WGSL),
        });
      const compPipeline = device.createRenderPipeline({
        label: 'caves-lighting-composite',
        layout: compPipeLayout,
        vertex: { module: compModule, entryPoint: 'vs' },
        fragment: {
          module: compModule,
          entryPoint: 'fs',
          targets: [
            {
              format: SCENE_COLOR_FORMAT,
              blend: {
                color: { srcFactor: 'one', dstFactor: 'one-minus-src-alpha', operation: 'add' },
                alpha: { srcFactor: 'zero', dstFactor: 'one', operation: 'add' },
              },
            },
          ],
        },
        primitive: { topology: 'triangle-list', cullMode: 'none' },
      });
      this.#compLayout = compLayout;
      this.#compPipeLayout = compPipeLayout;
      this.#compModule = compModule;
      this.#compPipeline = compPipeline;
      this.#compSampler = compSampler;
      return compPipeline;
    } catch {
      return null;
    }
  }

  #ensureHalfTarget(device: GPUDevice, halfW: number, halfH: number): GPUTextureView | null {
    if (this.#halfTex && this.#halfView && this.#halfW === halfW && this.#halfH === halfH) {
      return this.#halfView;
    }
    try {
      this.#halfTex?.destroy();
    } catch {
      // Ignore lost-device cleanup error.
    }
    this.#halfTex = null;
    this.#halfView = null;
    this.#halfW = 0;
    this.#halfH = 0;
    this.#compBindGroup = null;
    this.#boundHalfView = null;
    try {
      const tex = device.createTexture({
        label: 'caves-lighting-half',
        size: { width: halfW, height: halfH, depthOrArrayLayers: 1 },
        format: SCENE_COLOR_FORMAT,
        usage: GPU_USAGE_TEXTURE_BINDING | GPU_USAGE_RENDER_ATTACHMENT,
      });
      const view = tex.createView();
      this.#halfTex = tex;
      this.#halfView = view;
      this.#halfW = halfW;
      this.#halfH = halfH;
      return view;
    } catch {
      return null;
    }
  }
}
