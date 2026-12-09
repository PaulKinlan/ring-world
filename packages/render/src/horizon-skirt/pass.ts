// Low-cost overview-driven curved horizon skirt pass (issue #266 PR 2 of 2, M1.5 prepass &
// TBDR pass coalescing in #1090).
// Enabled behind `?flags=overview-skirt` (`discoverPasses()` auto-discovers `src/*/pass.ts`).
// In M1.5 (`render-hifi`), participates in `PrepassPass` (depth + octahedral cylinder normals +
// motion) and coalesces its `depthCompare: 'equal'` colour draw into `ctx.sharedColorPass` so
// `TerrainPass` -> `OverviewSkirtPass` -> `HifiSkyPass` share one TBDR tile pass. In M1 fallback,
// draws strictly behind resident CDLOD terrain (`depthCompare: 'greater'`, reversed Z).
import {
  FRAME_UNIFORMS_WGSL,
  type FrameContext,
  type OverviewData,
  type PrepassKind,
  RENDER_TARGETS,
  type RenderPass,
  type RingSpec,
} from '@arcward/core';
import type { FrameHookPass, HifiFrameContext } from '../frame/hifi-hooks.ts';
import { SCENE_COLOR_FORMAT, SCENE_DEPTH_FORMAT } from '../frame/targets.ts';
import { buildAlbedoMipLevels, overviewMipCount, prepareOverviewBand } from '../sky/overview.ts';
import { OCTAHEDRAL_WGSL } from '../wgsl/index.ts';
import {
  buildSkirtIndices,
  packSkirtUniforms,
  SKIRT_ANGULAR_SEGS,
  SKIRT_FLAG,
  SKIRT_INDEX_COUNT,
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

const SKIRT_WGSL = `${FRAME_UNIFORMS_WGSL}\n${OCTAHEDRAL_WGSL}\n${skirtBodyWgsl}`;

export class OverviewSkirtPass implements FrameHookPass {
  readonly name = 'horizon-skirt';
  readonly order = SKIRT_PASS_ORDER;
  readonly prepassKind: PrepassKind = 'opaque';
  readonly prepassBackground = true;

  readonly #options: OverviewSkirtOptions | undefined;
  readonly #uniformData = new Float32Array(SKIRT_UNIFORM_FLOATS);
  #device: GPUDevice | null = null;
  #pipelineLayout: GPUPipelineLayout | null = null;
  #module: GPUShaderModule | null = null;
  #pipeline: GPURenderPipeline | null = null;
  #pipelineEqual: GPURenderPipeline | null = null;
  #prepassPipeline: GPURenderPipeline | null = null;
  readonly #specColor: Array<GPURenderPipeline | null> = [null, null, null, null];
  readonly #specEqual: Array<GPURenderPipeline | null> = [null, null, null, null];
  readonly #specColorPending: boolean[] = [false, false, false, false];
  readonly #specPrepass: Array<GPURenderPipeline | null> = [null, null];
  readonly #specPrepassPending: boolean[] = [false, false];
  #initToken = 0;
  #layout: GPUBindGroupLayout | null = null;
  #uniformBuffer: GPUBuffer | null = null;
  #indexBuffer: GPUBuffer | null = null;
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
  #hasWater = true;
  #bindGroup: GPUBindGroup | null = null;
  #boundFrameUniforms: GPUBuffer | null = null;
  #preparedFrameSeq = -1;
  #preparedReady = false;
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
  readonly #depthReadOnly: GPURenderPassDepthStencilAttachment = {
    view: null as unknown as GPUTextureView,
    depthReadOnly: true,
  };
  readonly #passDesc: GPURenderPassDescriptor;
  readonly #passDescEqual: GPURenderPassDescriptor;

  constructor(options?: OverviewSkirtOptions) {
    this.#options = options;
    this.#passDesc = {
      label: 'horizon-skirt',
      colorAttachments: [this.#colorAttachment],
      depthStencilAttachment: this.#depthAttachment,
    };
    this.#passDescEqual = {
      label: 'horizon-skirt.equal',
      colorAttachments: [this.#colorAttachment],
      depthStencilAttachment: this.#depthReadOnly,
    };
  }

  /** True once every row band of the current ring's overview has been uploaded. */
  get ready(): boolean {
    return this.#hasCompleteOverview;
  }

  /** Tells `PrepassPass` whether the skirt has geometry to draw into the shared opaque prepass. */
  get hasPrepassWork(): boolean {
    return (
      !this.#destroyed &&
      this.#hasCompleteOverview &&
      this.#preparedReady &&
      this.#prepassPipeline !== null
    );
  }

  async init(device: GPUDevice, _ring: RingSpec): Promise<void> {
    this.destroy();
    this.#initToken++;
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
      const pipelineLayout = device.createPipelineLayout({ bindGroupLayouts: [this.#layout] });
      const module = device.createShaderModule({ label: 'horizon-skirt wgsl', code: SKIRT_WGSL });
      this.#pipelineLayout = pipelineLayout;
      this.#module = module;
      const baseConstants = {
        ANGULAR_SEGS: SKIRT_ANGULAR_SEGS,
        RADIAL_RINGS: SKIRT_RADIAL_RINGS,
        SKIRT_USE_SPEC: 0,
      };
      const vertexState: GPUVertexState = {
        module,
        entryPoint: 'vs',
        constants: baseConstants,
      };
      const primitiveState: GPUPrimitiveState = {
        topology: 'triangle-list',
        frontFace: 'ccw',
        cullMode: 'none',
      };
      this.#pipeline = device.createRenderPipeline({
        label: 'horizon-skirt pipeline',
        layout: pipelineLayout,
        vertex: vertexState,
        fragment: {
          module,
          entryPoint: 'fs',
          constants: baseConstants,
          targets: [{ format: SCENE_COLOR_FORMAT }],
        },
        primitive: primitiveState,
        depthStencil: {
          format: SCENE_DEPTH_FORMAT,
          depthWriteEnabled: true,
          depthCompare: 'greater',
        },
      });
      this.#pipelineEqual = device.createRenderPipeline({
        label: 'horizon-skirt pipeline.equal',
        layout: pipelineLayout,
        vertex: vertexState,
        fragment: {
          module,
          entryPoint: 'fs',
          constants: baseConstants,
          targets: [{ format: SCENE_COLOR_FORMAT }],
        },
        primitive: primitiveState,
        depthStencil: {
          format: SCENE_DEPTH_FORMAT,
          depthWriteEnabled: false,
          depthCompare: 'equal',
        },
      });
      this.#prepassPipeline = device.createRenderPipeline({
        label: 'horizon-skirt pipeline.prepass',
        layout: pipelineLayout,
        vertex: {
          module,
          entryPoint: 'vsPrepass',
          constants: baseConstants,
        },
        fragment: {
          module,
          entryPoint: 'fsPrepass',
          constants: baseConstants,
          targets: [
            { format: RENDER_TARGETS.normalRoughness.format },
            { format: RENDER_TARGETS.motion.format },
          ],
        },
        primitive: primitiveState,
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
      if (typeof GPUBufferUsage !== 'undefined' && typeof GPUBufferUsage.INDEX === 'number') {
        const indices = buildSkirtIndices();
        const indexBuffer = device.createBuffer({
          label: 'horizon-skirt indices',
          size: indices.byteLength,
          usage: GPUBufferUsage.INDEX | GPUBufferUsage.COPY_DST,
          mappedAtCreation: true,
        });
        if (
          typeof indexBuffer.getMappedRange === 'function' &&
          typeof indexBuffer.unmap === 'function'
        ) {
          new Uint16Array(indexBuffer.getMappedRange()).set(indices);
          indexBuffer.unmap();
        } else {
          device.queue.writeBuffer(indexBuffer, 0, indices as Uint16Array<ArrayBuffer>);
        }
        this.#indexBuffer = indexBuffer;
      }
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
    this.#hasWater = true;
    this.#preparedFrameSeq = -1;
    this.#preparedReady = false;
    this.#uploadedRows = 0;
    this.#rowReady?.fill(0);
  }

  /** Receives a whole `OverviewData` map or a streamed row band from `linkWorldgen`. */
  uploadOverview(data: OverviewData): void {
    const device = this.#device;
    if (!device || this.#destroyed || !data) return;
    const band = prepareOverviewBand(data, device.limits?.maxTextureDimension2D ?? 8192);
    if (band.rowCount <= 0) return;

    if (this.#ringKey !== null && this.#ringKey !== data.ringKey) {
      this.#hasCompleteOverview = false;
      this.#hasWater = true;
      this.#preparedFrameSeq = -1;
      this.#preparedReady = false;
      this.#uploadedRows = 0;
      this.#rowReady?.fill(0);
    }
    this.#ringKey = data.ringKey;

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
        try {
          nextHeightsTex?.destroy();
        } catch {
          // Ignore secondary cleanup error during resize failure.
        }
        try {
          nextAlbedoTex.destroy();
        } catch {
          // Ignore secondary cleanup error during resize failure.
        }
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
      this.#hasWater = true;
      this.#preparedFrameSeq = -1;
      this.#preparedReady = false;
      this.#overviewWidth = band.width;
      this.#overviewHeight = band.height;
      this.#overviewMaxMip = mipCount - 1;
      this.#bindGroup = null;
      this.#boundFrameUniforms = null;
      try {
        prevAlbedo?.destroy();
      } catch {
        // Ignore lost-device destroy errors on superseded textures.
      }
      try {
        prevHeights?.destroy();
      } catch {
        // Ignore lost-device destroy errors on superseded textures.
      }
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
    device.queue.writeTexture(
      { texture: heightsTex, origin: { x: 0, y: band.rowStart } },
      band.heightsF16 as Uint16Array<ArrayBuffer>,
      { bytesPerRow: band.width * 2, rowsPerImage: band.rowCount },
      { width: band.width, height: band.rowCount },
    );
    shadow.set(band.albedo, band.rowStart * band.width * 4);

    const rowEnd = Math.min(band.height, band.rowStart + band.rowCount);
    for (let y = band.rowStart; y < rowEnd; y++) {
      if (rowReady[y] === 0) {
        rowReady[y] = 1;
        this.#uploadedRows++;
      }
    }
    if (this.#uploadedRows < band.height) return;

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
    this.#hasWater = false;
    for (let i = 3; i < shadow.length; i += 4) {
      if ((shadow[i] ?? 0) > 0) {
        this.#hasWater = true;
        break;
      }
    }
    this.#hasCompleteOverview = true;
  }

  /**
   * Validates inputs, packs & uploads skirt uniforms, and refreshes the bind group once per frame.
   * Returns true when ready to draw in either `prepass()` or `encode()`.
   */
  #prepareFrame(ctx: FrameContext): boolean {
    const device = this.#device;
    const layout = this.#layout;
    const uniformBuffer = this.#uniformBuffer;
    const sampler = this.#sampler;
    const albedoView = this.#albedoView;
    const heightsView = this.#heightsView;
    const ring = ctx?.ring;
    const view = ctx?.view;
    if (
      this.#destroyed ||
      !this.#hasCompleteOverview ||
      !device ||
      !this.#pipeline ||
      !layout ||
      !uniformBuffer ||
      !sampler ||
      !albedoView ||
      !heightsView ||
      !ring ||
      !view ||
      !(ring.circumferenceM > 0) ||
      !Number.isFinite(ring.circumferenceM) ||
      !(ring.widthM > 0) ||
      !Number.isFinite(ring.widthM) ||
      !Number.isFinite(view.ts0) ||
      !Number.isFinite(view.s) ||
      !Number.isFinite(view.u) ||
      !Number.isFinite(view.h)
    ) {
      return false;
    }

    packSkirtUniforms(
      ring,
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
    return true;
  }

  preparePrepass(ctx: FrameContext): void {
    if (!ctx) {
      this.#preparedReady = false;
      this.#preparedFrameSeq = -1;
      return;
    }
    const seq = (ctx as HifiFrameContext).frameSeq;
    const ok = this.#prepassPipeline !== null && this.#prepareFrame(ctx);
    this.#preparedReady = ok;
    this.#preparedFrameSeq = ok ? (seq !== undefined ? seq : -2) : -1;
  }

  #drawSkirt(pass: GPURenderPassEncoder): void {
    const indexBuffer = this.#indexBuffer;
    if (
      indexBuffer &&
      typeof pass.setIndexBuffer === 'function' &&
      typeof pass.drawIndexed === 'function'
    ) {
      pass.setIndexBuffer(indexBuffer, 'uint16');
      pass.drawIndexed(SKIRT_INDEX_COUNT);
      return;
    }
    pass.draw(SKIRT_VERTEX_COUNT);
  }

  #prepassPipelineFor(
    device: GPUDevice,
    fallback: GPURenderPipeline,
    hasWater: boolean,
  ): GPURenderPipeline {
    const idx = hasWater ? 1 : 0;
    const cached = this.#specPrepass[idx];
    if (cached) return cached;
    if (this.#specPrepassPending[idx] || typeof device.createRenderPipelineAsync !== 'function') {
      return fallback;
    }
    const pipelineLayout = this.#pipelineLayout;
    const module = this.#module;
    if (!pipelineLayout || !module) return fallback;
    this.#specPrepassPending[idx] = true;
    const token = this.#initToken;
    const constants = {
      ANGULAR_SEGS: SKIRT_ANGULAR_SEGS,
      RADIAL_RINGS: SKIRT_RADIAL_RINGS,
      SKIRT_USE_SPEC: 1,
      SKIRT_HAS_WATER: idx,
    };
    try {
      void device
        .createRenderPipelineAsync({
          label: `horizon-skirt pipeline.prepass.spec(${idx})`,
          layout: pipelineLayout,
          vertex: { module, entryPoint: 'vsPrepass', constants },
          fragment: {
            module,
            entryPoint: 'fsPrepass',
            constants,
            targets: [
              { format: RENDER_TARGETS.normalRoughness.format },
              { format: RENDER_TARGETS.motion.format },
            ],
          },
          primitive: { topology: 'triangle-list', frontFace: 'ccw', cullMode: 'none' },
          depthStencil: {
            format: SCENE_DEPTH_FORMAT,
            depthWriteEnabled: true,
            depthCompare: 'greater',
          },
        })
        .then(
          (pipe) => {
            this.#specPrepassPending[idx] = false;
            if (this.#destroyed || this.#initToken !== token) return;
            this.#specPrepass[idx] = pipe;
          },
          () => {
            this.#specPrepassPending[idx] = false;
          },
        );
    } catch {
      this.#specPrepassPending[idx] = false;
    }
    return fallback;
  }

  #colorPipelineFor(
    device: GPUDevice,
    fallbackColor: GPURenderPipeline,
    fallbackEqual: GPURenderPipeline | null,
    hasAir: boolean,
    hasWater: boolean,
    useEqual: boolean,
  ): GPURenderPipeline {
    const idx = (hasAir ? 2 : 0) | (hasWater ? 1 : 0);
    const cached = useEqual ? this.#specEqual[idx] : this.#specColor[idx];
    if (cached) return cached;
    const fallback = useEqual && fallbackEqual ? fallbackEqual : fallbackColor;
    if (this.#specColorPending[idx] || typeof device.createRenderPipelineAsync !== 'function') {
      return fallback;
    }
    const pipelineLayout = this.#pipelineLayout;
    const module = this.#module;
    if (!pipelineLayout || !module) return fallback;
    this.#specColorPending[idx] = true;
    const token = this.#initToken;
    const constants = {
      ANGULAR_SEGS: SKIRT_ANGULAR_SEGS,
      RADIAL_RINGS: SKIRT_RADIAL_RINGS,
      SKIRT_USE_SPEC: 1,
      SKIRT_HAS_AIR: hasAir ? 1 : 0,
      SKIRT_HAS_WATER: hasWater ? 1 : 0,
    };
    const vertex: GPUVertexState = { module, entryPoint: 'vs', constants };
    const fragment: GPUFragmentState = {
      module,
      entryPoint: 'fs',
      constants,
      targets: [{ format: SCENE_COLOR_FORMAT }],
    };
    const primitive: GPUPrimitiveState = {
      topology: 'triangle-list',
      frontFace: 'ccw',
      cullMode: 'none',
    };
    try {
      void Promise.all([
        device.createRenderPipelineAsync({
          label: `horizon-skirt pipeline.spec(${idx})`,
          layout: pipelineLayout,
          vertex,
          fragment,
          primitive,
          depthStencil: {
            format: SCENE_DEPTH_FORMAT,
            depthWriteEnabled: true,
            depthCompare: 'greater',
          },
        }),
        device.createRenderPipelineAsync({
          label: `horizon-skirt pipeline.equal.spec(${idx})`,
          layout: pipelineLayout,
          vertex,
          fragment,
          primitive,
          depthStencil: {
            format: SCENE_DEPTH_FORMAT,
            depthWriteEnabled: false,
            depthCompare: 'equal',
          },
        }),
      ]).then(
        ([pipeColor, pipeEqual]) => {
          this.#specColorPending[idx] = false;
          if (this.#destroyed || this.#initToken !== token) return;
          this.#specColor[idx] = pipeColor;
          this.#specEqual[idx] = pipeEqual;
        },
        () => {
          this.#specColorPending[idx] = false;
        },
      );
    } catch {
      this.#specColorPending[idx] = false;
    }
    return fallback;
  }

  prepass(ctx: FrameContext, pass: GPURenderPassEncoder): void {
    const prepassPipeline = this.#prepassPipeline;
    if (!prepassPipeline || !ctx || !pass) return;
    const seq = (ctx as HifiFrameContext).frameSeq;
    const reused =
      this.#preparedReady &&
      ((seq !== undefined && this.#preparedFrameSeq === seq) ||
        (seq === undefined && this.#preparedFrameSeq === -2));
    if (!reused) {
      if (!this.#prepareFrame(ctx)) {
        this.#preparedReady = false;
        this.#preparedFrameSeq = -1;
        return;
      }
      this.#preparedReady = true;
      this.#preparedFrameSeq = seq !== undefined ? seq : -2;
    }
    if (!this.#bindGroup || !this.#device) return;
    const activePrepass = this.#prepassPipelineFor(this.#device, prepassPipeline, this.#hasWater);
    pass.setPipeline(activePrepass);
    pass.setBindGroup(0, this.#bindGroup);
    this.#drawSkirt(pass);
  }

  encode(ctx: FrameContext): void {
    const pipeline = this.#pipeline;
    if (!pipeline || !ctx) return;
    const hifiCtx = ctx as HifiFrameContext;
    const seq = hifiCtx.frameSeq;
    const reusedPrepass =
      this.#preparedReady &&
      ((seq !== undefined && this.#preparedFrameSeq === seq) ||
        (seq === undefined && this.#preparedFrameSeq === -2));
    this.#preparedFrameSeq = -1;
    this.#preparedReady = false;

    if (!reusedPrepass && !this.#prepareFrame(ctx)) {
      return;
    }
    if (!this.#bindGroup || !this.#device) return;

    const useEqual = !!hifiCtx.prepassRan && this.#pipelineEqual !== null;
    const hasAir = (this.#uniformData[15] ?? 0) > 0.5;
    const activePipeline = this.#colorPipelineFor(
      this.#device,
      pipeline,
      this.#pipelineEqual,
      hasAir,
      this.#hasWater,
      useEqual,
    );

    // Coalesce into TerrainPass's open read-only-depth TBDR pass when prepass populated depth (#1090).
    const shared = hifiCtx.sharedColorPass;
    if (useEqual && shared?.hasDepth) {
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
      const fbW = Number.isFinite(rawW) ? Math.floor(rawW) : 0;
      const fbH = Number.isFinite(rawH) ? Math.floor(rawH) : 0;
      if (fbW > 0 && fbH > 0) {
        if (typeof shared.encoder.setViewport === 'function') {
          shared.encoder.setViewport(0, 0, fbW, fbH, 0, 1);
        }
        if (typeof shared.encoder.setScissorRect === 'function') {
          shared.encoder.setScissorRect(0, 0, fbW, fbH);
        }
      }
      shared.encoder.setPipeline(activePipeline);
      shared.encoder.setBindGroup(0, this.#bindGroup);
      this.#drawSkirt(shared.encoder);
      return;
    }

    const desc = useEqual ? this.#passDescEqual : this.#passDesc;
    let pass: GPURenderPassEncoder | null = null;
    try {
      this.#colorAttachment.view = ctx.colorView;
      if (useEqual) {
        this.#depthReadOnly.view = ctx.depthView;
      } else {
        this.#depthAttachment.view = ctx.depthView;
      }
      pass = ctx.encoder.beginRenderPass(desc);
      pass.setPipeline(activePipeline);
      pass.setBindGroup(0, this.#bindGroup);
      this.#drawSkirt(pass);
    } finally {
      try {
        pass?.end();
      } finally {
        const none = undefined as unknown as GPUTextureView;
        this.#colorAttachment.view = none;
        this.#depthAttachment.view = none;
        this.#depthReadOnly.view = none;
      }
    }
  }

  destroy(): void {
    this.#destroyed = true;
    this.#initToken++;
    this.#hasCompleteOverview = false;
    this.#hasWater = true;
    this.#preparedFrameSeq = -1;
    this.#preparedReady = false;
    this.#uploadedRows = 0;
    this.#ringKey = null;
    this.#overviewWidth = 0;
    this.#overviewHeight = 0;
    this.#overviewMaxMip = 0;
    this.#specColor.fill(null);
    this.#specEqual.fill(null);
    this.#specColorPending.fill(false);
    this.#specPrepass.fill(null);
    this.#specPrepassPending.fill(false);
    const uniformBuffer = this.#uniformBuffer;
    const indexBuffer = this.#indexBuffer;
    const albedoTex = this.#albedoTex;
    const heightsTex = this.#heightsTex;
    this.#uniformBuffer = null;
    this.#indexBuffer = null;
    this.#albedoTex = null;
    this.#heightsTex = null;
    this.#albedoView = null;
    this.#heightsView = null;
    const none = undefined as unknown as GPUTextureView;
    this.#colorAttachment.view = none;
    this.#depthAttachment.view = none;
    this.#depthReadOnly.view = none;
    this.#albedoShadow = null;
    this.#rowReady = null;
    this.#bindGroup = null;
    this.#boundFrameUniforms = null;
    this.#pipelineLayout = null;
    this.#module = null;
    this.#pipeline = null;
    this.#pipelineEqual = null;
    this.#prepassPipeline = null;
    this.#layout = null;
    this.#sampler = null;
    this.#device = null;
    try {
      uniformBuffer?.destroy();
    } catch {
      // Ignore lost-device destroy errors during teardown.
    }
    try {
      indexBuffer?.destroy();
    } catch {
      // Ignore lost-device destroy errors during teardown.
    }
    try {
      albedoTex?.destroy();
    } catch {
      // Ignore lost-device destroy errors during teardown.
    }
    try {
      heightsTex?.destroy();
    } catch {
      // Ignore lost-device destroy errors during teardown.
    }
  }
}

export default function create(): RenderPass {
  return new OverviewSkirtPass();
}
