// Sky pass (order 100, writes no depth; docs/tasks/render-sky.md, plan section 8).
// Discovered automatically by packages/render/src/frame/passes.ts (`src/*/pass.ts`).
// Behind `?flags=render-sky` until m1-integration removes flags (decision 2026-12-08-rr5).
import {
  FRAME_UNIFORMS_WGSL,
  type FrameContext,
  type OverviewData,
  PASS_ORDER,
  type RenderPass,
  type RenderPassFactory,
  type RingSpec,
} from '@arcward/core';
import { SCENE_COLOR_FORMAT } from '../frame/targets.ts';
import { SKY_ATMOS_WGSL } from './atmosphere.ts';
import { writeSkyCameraUniforms } from './geometry.ts';
import { packSkyLightBlock, SKY_LIGHT_WGSL } from './light-compat.ts';
import {
  buildAlbedoMipLevels,
  generateStandInOverview,
  overviewMipCount,
  prepareOverviewBand,
} from './overview.ts';
import skyBodyWgsl from './sky.wgsl?raw';

/** Feature flag gating this pass until m1-integration turns it on by default. */
export const flag = 'render-sky';

/** Full composed WGSL source for the sky pass. */
export const SKY_SHADER_WGSL = `${FRAME_UNIFORMS_WGSL}\n${SKY_LIGHT_WGSL}\n${SKY_ATMOS_WGSL}\n${skyBodyWgsl}`;

const SKY_UNIFORM_FLOATS = 36; // 5 vec4s + 4 vec4s fallbackLight = 144 bytes
const SKY_UNIFORM_BYTES = SKY_UNIFORM_FLOATS * 4;

const CONDITION_SCORE: Record<RingSpec['condition'], number> = {
  pristine: 1,
  weathered: 0.85,
  failing: 0.5,
  wrecked: 0.2,
};

export class SkyPass implements RenderPass {
  readonly name = 'sky';
  readonly order = PASS_ORDER.sky;

  #device: GPUDevice | null = null;
  #pipeline: GPURenderPipeline | null = null;
  #layout: GPUBindGroupLayout | null = null;
  #paramsBuffer: GPUBuffer | null = null;
  #sampler: GPUSampler | null = null;
  #albedoTex: GPUTexture | null = null;
  #heightsTex: GPUTexture | null = null;
  #albedoView: GPUTextureView | null = null;
  #heightsView: GPUTextureView | null = null;
  #bindGroup: GPUBindGroup | null = null;
  #boundFrameUniforms: GPUBuffer | null = null;
  #overviewWidth = 0;
  #overviewHeight = 0;
  #overviewMaxMip = 0;
  #albedoShadow: Uint8Array | null = null;

  // Reusable per-frame typed arrays (zero per-frame heap allocation).
  readonly #uniformData = new Float32Array(SKY_UNIFORM_FLOATS);
  readonly #fallbackLight = new Float32Array(16);
  readonly #color: GPURenderPassColorAttachment = {
    view: undefined as unknown as GPUTextureView,
    loadOp: 'load',
    storeOp: 'store',
  };
  readonly #passDesc: GPURenderPassDescriptor = {
    label: 'sky',
    colorAttachments: [this.#color],
  };

  async init(device: GPUDevice, ring: RingSpec): Promise<void> {
    this.#device = device;
    this.#layout = device.createBindGroupLayout({
      label: 'sky',
      entries: [
        { binding: 0, visibility: GPUShaderStage.FRAGMENT, buffer: { type: 'uniform' } },
        { binding: 1, visibility: GPUShaderStage.FRAGMENT, buffer: { type: 'uniform' } },
        { binding: 2, visibility: GPUShaderStage.FRAGMENT, texture: { sampleType: 'float' } },
        { binding: 3, visibility: GPUShaderStage.FRAGMENT, texture: { sampleType: 'float' } },
        { binding: 4, visibility: GPUShaderStage.FRAGMENT, sampler: { type: 'filtering' } },
      ],
    });
    const module = device.createShaderModule({ label: 'sky', code: SKY_SHADER_WGSL });
    // Note: no depthStencil — sky runs first (order 100) and writes no depth.
    this.#pipeline = await device.createRenderPipelineAsync({
      label: 'sky',
      layout: device.createPipelineLayout({ bindGroupLayouts: [this.#layout] }),
      vertex: { module, entryPoint: 'vs' },
      fragment: {
        module,
        entryPoint: 'fs',
        targets: [{ format: SCENE_COLOR_FORMAT }],
      },
      primitive: { topology: 'triangle-list' },
    });
    this.#paramsBuffer = device.createBuffer({
      label: 'sky uniforms',
      size: SKY_UNIFORM_BYTES,
      usage: GPUBufferUsage.UNIFORM | GPUBufferUsage.COPY_DST,
    });
    this.#sampler = device.createSampler({
      label: 'sky overview sampler',
      addressModeU: 'repeat',
      addressModeV: 'clamp-to-edge',
      magFilter: 'linear',
      minFilter: 'linear',
      mipmapFilter: 'linear',
    });
    this.uploadOverview(generateStandInOverview(ring));
  }

  setRing(ring: RingSpec): void {
    if (!this.#device) return;
    // Generate a ring-seeded procedural stand-in immediately; worldgen-overview replaces it
    // via uploadOverview() once overview jobs finish.
    this.uploadOverview(generateStandInOverview(ring));
  }

  /**
   * Uploads a whole OverviewData map or a row band `[rows[0], rows[1])` to the sky pass's
   * albedo (`rgba8unorm`, mipmapped) and heights (`r16float`) textures.
   */
  uploadOverview(data: OverviewData): void {
    const device = this.#device;
    if (!device) return;
    const maxDim = device.limits.maxTextureDimension2D;
    const band = prepareOverviewBand(data, maxDim);
    if (band.rowCount <= 0) return;

    const resized =
      !this.#albedoTex ||
      !this.#heightsTex ||
      this.#overviewWidth !== band.width ||
      this.#overviewHeight !== band.height;

    if (resized) {
      this.#albedoTex?.destroy();
      this.#heightsTex?.destroy();
      const mips = overviewMipCount(band.width, band.height);
      this.#albedoTex = device.createTexture({
        label: 'sky overview albedo',
        size: { width: band.width, height: band.height },
        mipLevelCount: mips,
        format: 'rgba8unorm',
        usage: GPUTextureUsage.TEXTURE_BINDING | GPUTextureUsage.COPY_DST,
      });
      this.#heightsTex = device.createTexture({
        label: 'sky overview heights',
        size: { width: band.width, height: band.height },
        format: 'r16float',
        usage: GPUTextureUsage.TEXTURE_BINDING | GPUTextureUsage.COPY_DST,
      });
      this.#albedoView = this.#albedoTex.createView();
      this.#heightsView = this.#heightsTex.createView();
      this.#overviewWidth = band.width;
      this.#overviewHeight = band.height;
      this.#overviewMaxMip = mips - 1;
      this.#albedoShadow = new Uint8Array(band.width * band.height * 4);
      // Force bind group rebuild next encode.
      this.#bindGroup = null;
      this.#boundFrameUniforms = null;
    }

    const albedoTex = this.#albedoTex;
    const heightsTex = this.#heightsTex;
    const shadow = this.#albedoShadow;
    if (!albedoTex || !heightsTex || !shadow) return;

    // Upload mip 0 for this row band and mirror into CPU shadow for mip regeneration.
    device.queue.writeTexture(
      { texture: albedoTex, mipLevel: 0, origin: { x: 0, y: band.rowStart } },
      band.albedo as Uint8Array<ArrayBuffer>,
      { bytesPerRow: band.width * 4, rowsPerImage: band.rowCount },
      { width: band.width, height: band.rowCount },
    );
    shadow.set(band.albedo, band.rowStart * band.width * 4);

    // Regenerate mip chain for shimmer-free hairline arch sampling.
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

    // Upload heights row band as filterable r16float.
    device.queue.writeTexture(
      { texture: heightsTex, origin: { x: 0, y: band.rowStart } },
      band.heightsF16 as Uint16Array<ArrayBuffer>,
      { bytesPerRow: band.width * 2, rowsPerImage: band.rowCount },
      { width: band.width, height: band.rowCount },
    );
  }

  encode(ctx: FrameContext): void {
    const device = this.#device;
    const pipeline = this.#pipeline;
    const layout = this.#layout;
    const paramsBuffer = this.#paramsBuffer;
    const sampler = this.#sampler;
    const albedoView = this.#albedoView;
    const heightsView = this.#heightsView;
    if (
      !device ||
      !pipeline ||
      !layout ||
      !paramsBuffer ||
      !sampler ||
      !albedoView ||
      !heightsView
    ) {
      return;
    }

    if (!this.#bindGroup || this.#boundFrameUniforms !== ctx.frameUniforms) {
      this.#bindGroup = device.createBindGroup({
        label: 'sky',
        layout,
        entries: [
          { binding: 0, resource: { buffer: ctx.frameUniforms } },
          { binding: 1, resource: { buffer: paramsBuffer } },
          { binding: 2, resource: albedoView },
          { binding: 3, resource: heightsView },
          { binding: 4, resource: sampler },
        ],
      });
      this.#boundFrameUniforms = ctx.frameUniforms;
    }

    // Precision rule 5: compute all dimensionless camera ratios in float64 on CPU (zero allocations).
    const verticalTau = Math.min(
      2.5,
      Math.max(
        0.005,
        Math.max(0, ctx.ring.atmosphere.haze) * Math.max(0, ctx.ring.atmosphere.density),
      ),
    );
    const d = this.#uniformData;
    writeSkyCameraUniforms(
      ctx.ring,
      ctx.view.ts0,
      ctx.view.s,
      ctx.view.u,
      ctx.view.h,
      ctx.timeS,
      verticalTau,
      d,
      0,
    );
    d[16] = this.#overviewWidth;
    d[17] = this.#overviewHeight;
    d[18] = this.#overviewMaxMip;
    d[19] = CONDITION_SCORE[ctx.ring.condition];

    packSkyLightBlock(ctx.ring, ctx.timeS, this.#fallbackLight);
    for (let i = 0; i < 16; i++) d[20 + i] = this.#fallbackLight[i] ?? 0;

    device.queue.writeBuffer(paramsBuffer, 0, d.buffer, d.byteOffset, SKY_UNIFORM_BYTES);

    this.#color.view = ctx.colorView;
    const pass = ctx.encoder.beginRenderPass(this.#passDesc);
    pass.setPipeline(pipeline);
    pass.setBindGroup(0, this.#bindGroup);
    pass.draw(3);
    pass.end();
  }

  destroy(): void {
    this.#paramsBuffer?.destroy();
    this.#albedoTex?.destroy();
    this.#heightsTex?.destroy();
    this.#paramsBuffer = null;
    this.#albedoTex = null;
    this.#heightsTex = null;
    this.#albedoView = null;
    this.#heightsView = null;
    this.#sampler = null;
    this.#pipeline = null;
    this.#layout = null;
    this.#bindGroup = null;
    this.#boundFrameUniforms = null;
    this.#albedoShadow = null;
    this.#device = null;
  }
}

export function createSkyPass(): SkyPass {
  return new SkyPass();
}

const factory: RenderPassFactory = () => createSkyPass();
export default factory;
