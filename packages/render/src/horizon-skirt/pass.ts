// Low-cost overview-driven curved horizon skirt pass (issue #266 PR 2 of 2).
// Enabled behind `?flags=overview-skirt` (`discoverPasses()` auto-discovers `src/*/pass.ts`).
// Draws strictly behind resident CDLOD terrain (`depthCompare: 'greater'`, reversed Z) so settled
// tiles reject it via Early-Z while missing streaming tiles and beyond-CDLOD ridge silhouettes stay
// filled with displaced OverviewData albedo and heights (reusing `../sky/overview.ts` upload helpers).
import {
  FRAME_UNIFORMS_WGSL,
  type FrameContext,
  type OverviewData,
  type RenderPass,
  type RingSpec,
} from '@arcward/core';
import { SCENE_COLOR_FORMAT, SCENE_DEPTH_FORMAT } from '../frame/targets.ts';
import { buildAlbedoMipLevels, overviewMipCount, prepareOverviewBand } from '../sky/overview.ts';
import {
  packSkirtUniforms,
  SKIRT_ANGULAR_SEGS,
  SKIRT_FLAG,
  SKIRT_PASS_ORDER,
  SKIRT_RADIAL_RINGS,
  SKIRT_UNIFORM_BYTES,
  SKIRT_UNIFORM_FLOATS,
  SKIRT_VERTEX_COUNT,
} from './geometry.ts';
import skirtBodyWgsl from './skirt.wgsl?raw';

export const flag = SKIRT_FLAG;

export interface OverviewSkirtOptions {
  /** Override base downward skirt bias in metres (default `SKIRT_BIAS_BASE_M = 18`). */
  readonly biasBaseM?: number;
  /** Override radial bias slope in metres per metre (default `SKIRT_BIAS_SLOPE = 0.008`). */
  readonly biasSlope?: number;
}

const SKIRT_WGSL = `${FRAME_UNIFORMS_WGSL}\n${skirtBodyWgsl}`;

export class OverviewSkirtPass implements RenderPass {
  readonly name = 'horizon-skirt';
  readonly order = SKIRT_PASS_ORDER;

  readonly #options: OverviewSkirtOptions | undefined;
  readonly #uniformData = new Float32Array(SKIRT_UNIFORM_FLOATS);
  #device: GPUDevice | null = null;
  #pipeline: GPURenderPipeline | null = null;
  #layout: GPUBindGroupLayout | null = null;
  #uniformBuffer: GPUBuffer | null = null;
  #sampler: GPUSampler | null = null;
  #albedoTex: GPUTexture | null = null;
  #heightsTex: GPUTexture | null = null;
  #albedoView: GPUTextureView | null = null;
  #heightsView: GPUTextureView | null = null;
  #albedoShadow: Uint8Array | null = null;
  #rowReady: Uint8Array | null = null;
  #uploadedRows = 0;
  #overviewWidth = 0;
  #overviewHeight = 0;
  #overviewMaxMip = 0;
  #ringKey: string | null = null;
  #hasCompleteOverview = false;
  #bindGroup: GPUBindGroup | null = null;
  #boundFrameUniforms: GPUBuffer | null = null;
  #destroyed = false;

  readonly #colorAttachment: GPURenderPassColorAttachment = {
    view: null as unknown as GPUTextureView,
    loadOp: 'load',
    storeOp: 'store',
  };
  readonly #depthAttachment: GPURenderPassDepthStencilAttachment = {
    view: null as unknown as GPUTextureView,
    depthLoadOp: 'load',
    depthStoreOp: 'store',
  };
  readonly #passDesc: GPURenderPassDescriptor;

  constructor(options?: OverviewSkirtOptions) {
    this.#options = options;
    this.#passDesc = {
      label: 'horizon-skirt',
      colorAttachments: [this.#colorAttachment],
      depthStencilAttachment: this.#depthAttachment,
    };
  }

  /** True once every row band of the current ring's overview has been uploaded. */
  get ready(): boolean {
    return this.#hasCompleteOverview;
  }

  async init(device: GPUDevice, _ring: RingSpec): Promise<void> {
    this.destroy();
    this.#destroyed = false;
    this.#device = device;
    try {
      this.#layout = device.createBindGroupLayout({
        label: 'horizon-skirt layout',
        entries: [
          {
            binding: 0,
            visibility: GPUShaderStage.VERTEX | GPUShaderStage.FRAGMENT,
            buffer: { type: 'uniform' },
          },
          {
            binding: 1,
            visibility: GPUShaderStage.VERTEX | GPUShaderStage.FRAGMENT,
            buffer: { type: 'uniform' },
          },
          {
            binding: 2,
            visibility: GPUShaderStage.VERTEX | GPUShaderStage.FRAGMENT,
            texture: { sampleType: 'float' },
          },
          {
            binding: 3,
            visibility: GPUShaderStage.VERTEX | GPUShaderStage.FRAGMENT,
            texture: { sampleType: 'float' },
          },
          {
            binding: 4,
            visibility: GPUShaderStage.VERTEX | GPUShaderStage.FRAGMENT,
            sampler: { type: 'filtering' },
          },
        ],
      });
      const module = device.createShaderModule({ label: 'horizon-skirt wgsl', code: SKIRT_WGSL });
      this.#pipeline = device.createRenderPipeline({
        label: 'horizon-skirt pipeline',
        layout: device.createPipelineLayout({ bindGroupLayouts: [this.#layout] }),
        vertex: {
          module,
          entryPoint: 'vs',
          constants: { ANGULAR_SEGS: SKIRT_ANGULAR_SEGS, RADIAL_RINGS: SKIRT_RADIAL_RINGS },
        },
        fragment: {
          module,
          entryPoint: 'fs',
          targets: [{ format: SCENE_COLOR_FORMAT }],
        },
        primitive: { topology: 'triangle-list', frontFace: 'ccw', cullMode: 'none' },
        depthStencil: {
          format: SCENE_DEPTH_FORMAT,
          depthWriteEnabled: true,
          depthCompare: 'greater',
        },
      });
      this.#uniformBuffer = device.createBuffer({
        label: 'horizon-skirt uniforms',
        size: SKIRT_UNIFORM_BYTES,
        usage: GPUBufferUsage.UNIFORM | GPUBufferUsage.COPY_DST,
      });
      this.#sampler = device.createSampler({
        label: 'horizon-skirt sampler',
        addressModeU: 'repeat',
        addressModeV: 'clamp-to-edge',
        magFilter: 'linear',
        minFilter: 'linear',
        mipmapFilter: 'linear',
      });
    } catch (err) {
      this.destroy();
      throw err;
    }
  }

  setRing(_ring: RingSpec): void {
    // Wait for the incoming ring's full overview bands (instant on 2-ring LRU cache hits) so the
    // previous ring's silhouette or half-filled uninitialised bands never flash during switches.
    this.#ringKey = null;
    this.#hasCompleteOverview = false;
    this.#uploadedRows = 0;
    this.#rowReady?.fill(0);
  }

  /** Receives a whole `OverviewData` map or a streamed row band from `linkWorldgen`. */
  uploadOverview(data: OverviewData): void {
    const device = this.#device;
    if (!device || this.#destroyed) return;
    if (this.#ringKey !== null && this.#ringKey !== data.ringKey) {
      this.#hasCompleteOverview = false;
      this.#uploadedRows = 0;
      this.#rowReady?.fill(0);
    }
    this.#ringKey = data.ringKey;
    const band = prepareOverviewBand(data, device.limits.maxTextureDimension2D);
    if (band.rowCount <= 0) return;

    const resized =
      !this.#albedoTex ||
      !this.#heightsTex ||
      this.#overviewWidth !== band.width ||
      this.#overviewHeight !== band.height;
    if (resized) {
      const mipCount = overviewMipCount(band.width, band.height);
      const nextAlbedoTex = device.createTexture({
        label: 'horizon-skirt overview albedo',
        size: { width: band.width, height: band.height },
        mipLevelCount: mipCount,
        format: 'rgba8unorm',
        usage: GPUTextureUsage.TEXTURE_BINDING | GPUTextureUsage.COPY_DST,
      });
      let nextHeightsTex: GPUTexture | undefined;
      let nextAlbedoView: GPUTextureView;
      let nextHeightsView: GPUTextureView;
      try {
        nextHeightsTex = device.createTexture({
          label: 'horizon-skirt overview heights',
          size: { width: band.width, height: band.height },
          format: 'r16float',
          usage: GPUTextureUsage.TEXTURE_BINDING | GPUTextureUsage.COPY_DST,
        });
        nextAlbedoView = nextAlbedoTex.createView();
        nextHeightsView = nextHeightsTex.createView();
      } catch (err) {
        nextHeightsTex?.destroy();
        nextAlbedoTex.destroy();
        throw err;
      }
      const prevAlbedo = this.#albedoTex;
      const prevHeights = this.#heightsTex;
      this.#albedoTex = nextAlbedoTex;
      this.#heightsTex = nextHeightsTex;
      this.#albedoView = nextAlbedoView;
      this.#heightsView = nextHeightsView;
      this.#albedoShadow = new Uint8Array(band.width * band.height * 4);
      this.#rowReady = new Uint8Array(band.height);
      this.#uploadedRows = 0;
      this.#hasCompleteOverview = false;
      this.#overviewWidth = band.width;
      this.#overviewHeight = band.height;
      this.#overviewMaxMip = mipCount - 1;
      this.#bindGroup = null;
      this.#boundFrameUniforms = null;
      prevAlbedo?.destroy();
      prevHeights?.destroy();
    }

    const albedoTex = this.#albedoTex;
    const heightsTex = this.#heightsTex;
    const shadow = this.#albedoShadow;
    const rowReady = this.#rowReady;
    if (!albedoTex || !heightsTex || !shadow || !rowReady) return;

    device.queue.writeTexture(
      { texture: albedoTex, mipLevel: 0, origin: { x: 0, y: band.rowStart } },
      band.albedo as Uint8Array<ArrayBuffer>,
      { bytesPerRow: band.width * 4, rowsPerImage: band.rowCount },
      { width: band.width, height: band.rowCount },
    );
    shadow.set(band.albedo, band.rowStart * band.width * 4);

    device.queue.writeTexture(
      { texture: heightsTex, origin: { x: 0, y: band.rowStart } },
      band.heightsF16 as Uint16Array<ArrayBuffer>,
      { bytesPerRow: band.width * 2, rowsPerImage: band.rowCount },
      { width: band.width, height: band.rowCount },
    );

    const rowEnd = Math.min(band.height, band.rowStart + band.rowCount);
    for (let y = band.rowStart; y < rowEnd; y++) {
      if (rowReady[y] === 0) {
        rowReady[y] = 1;
        this.#uploadedRows++;
      }
    }
    if (this.#uploadedRows < band.height) return;

    this.#hasCompleteOverview = true;
    const mips = buildAlbedoMipLevels(shadow, band.width, band.height);
    for (let i = 0; i < mips.length; i++) {
      const m = mips[i];
      if (!m) continue;
      device.queue.writeTexture(
        { texture: albedoTex, mipLevel: i + 1 },
        m.data as Uint8Array<ArrayBuffer>,
        { bytesPerRow: m.width * 4, rowsPerImage: m.height },
        { width: m.width, height: m.height },
      );
    }
  }

  encode(ctx: FrameContext): void {
    const device = this.#device;
    const pipeline = this.#pipeline;
    const layout = this.#layout;
    const uniformBuffer = this.#uniformBuffer;
    const sampler = this.#sampler;
    const albedoView = this.#albedoView;
    const heightsView = this.#heightsView;
    const ring = ctx.ring;
    if (
      this.#destroyed ||
      !this.#hasCompleteOverview ||
      !device ||
      !pipeline ||
      !layout ||
      !uniformBuffer ||
      !sampler ||
      !albedoView ||
      !heightsView ||
      !ring ||
      !(ring.circumferenceM > 0) ||
      !Number.isFinite(ring.circumferenceM) ||
      !(ring.widthM > 0) ||
      !Number.isFinite(ring.widthM) ||
      !Number.isFinite(ctx.view.ts0) ||
      !Number.isFinite(ctx.view.s) ||
      !Number.isFinite(ctx.view.u) ||
      !Number.isFinite(ctx.view.h)
    ) {
      return;
    }

    packSkirtUniforms(
      ctx.ring,
      ctx.view,
      this.#overviewWidth,
      this.#overviewHeight,
      this.#overviewMaxMip,
      this.#uniformData,
      this.#options,
    );
    device.queue.writeBuffer(uniformBuffer, 0, this.#uniformData);

    if (!this.#bindGroup || this.#boundFrameUniforms !== ctx.frameUniforms) {
      this.#bindGroup = device.createBindGroup({
        label: 'horizon-skirt bind group',
        layout,
        entries: [
          { binding: 0, resource: { buffer: ctx.frameUniforms } },
          { binding: 1, resource: { buffer: uniformBuffer } },
          { binding: 2, resource: albedoView },
          { binding: 3, resource: heightsView },
          { binding: 4, resource: sampler },
        ],
      });
      this.#boundFrameUniforms = ctx.frameUniforms;
    }

    this.#colorAttachment.view = ctx.colorView;
    this.#depthAttachment.view = ctx.depthView;
    const pass = ctx.encoder.beginRenderPass(this.#passDesc);
    pass.setPipeline(pipeline);
    pass.setBindGroup(0, this.#bindGroup);
    pass.draw(SKIRT_VERTEX_COUNT);
    pass.end();
  }

  destroy(): void {
    this.#destroyed = true;
    this.#hasCompleteOverview = false;
    this.#uploadedRows = 0;
    this.#ringKey = null;
    this.#overviewWidth = 0;
    this.#overviewHeight = 0;
    this.#overviewMaxMip = 0;
    this.#uniformBuffer?.destroy();
    this.#albedoTex?.destroy();
    this.#heightsTex?.destroy();
    this.#uniformBuffer = null;
    this.#albedoTex = null;
    this.#heightsTex = null;
    this.#albedoView = null;
    this.#heightsView = null;
    this.#colorAttachment.view = undefined as unknown as GPUTextureView;
    this.#depthAttachment.view = undefined as unknown as GPUTextureView;
    this.#albedoShadow = null;
    this.#rowReady = null;
    this.#bindGroup = null;
    this.#boundFrameUniforms = null;
    this.#pipeline = null;
    this.#layout = null;
    this.#sampler = null;
    this.#device = null;
  }
}

export default function create(): RenderPass {
  return new OverviewSkirtPass();
}
