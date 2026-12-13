// WebGPU resource and compute bake dispatch bridge for TerrainPass toroidal clipmap (#5376, #4722).
import type { FrameContext, Quality, RingPos, SeasonLook, TileData } from '@arcward/core';
import type { GpuTileCache } from '../terrain/cache.ts';
import type { SurfaceLibrary } from '../terrain/materials/index.ts';
import {
  CLIPMAP_BLOCK_TEXELS,
  CLIPMAP_LEVEL_COUNT,
  type ClipmapTier,
  DEFAULT_MAX_BLOCKS_PER_FRAME,
  MAX_CLIPMAP_BATCH_BLOCKS,
} from './layout.ts';
import {
  CLIPMAP_COLOR_TARGETS,
  CLIPMAP_DEPTH_EQUAL,
  CLIPMAP_DEPTH_GREATER,
  CLIPMAP_PRIMITIVE_STATE,
  createClipmapBakeBgl,
  createClipmapSampleBgl,
  createClipmapSurfacesRoBgl,
  type TerrainClipmapInitDeps,
  TerrainClipmapPipelineCache,
  type TerrainClipmapResolveBucketsArgs,
} from './terrain-pipelines.ts';
import {
  BAKE_BLOCK_FLOATS,
  BAKE_HEADER_FLOATS,
  BAKE_PARAMS_BYTES,
  SAMPLE_INFO_BYTES,
  SAMPLE_INFO_FLOATS,
  TerrainClipmapPlanner,
} from './terrain-planner.ts';
import { buildTerrainClipmapBakerWgsl, buildTerrainClipmapShaderWgsl } from './terrain-shader.ts';

const GPU_BUF_UNIFORM = typeof GPUBufferUsage !== 'undefined' ? GPUBufferUsage.UNIFORM : 0x0040;
const GPU_BUF_COPY_DST = typeof GPUBufferUsage !== 'undefined' ? GPUBufferUsage.COPY_DST : 0x0008;
const GPU_TEX_BINDING =
  typeof GPUTextureUsage !== 'undefined' ? GPUTextureUsage.TEXTURE_BINDING : 0x04;
const GPU_TEX_STORAGE =
  typeof GPUTextureUsage !== 'undefined' ? GPUTextureUsage.STORAGE_BINDING : 0x08;
const GPU_TEX_COPY_SRC = typeof GPUTextureUsage !== 'undefined' ? GPUTextureUsage.COPY_SRC : 0x01;

export interface TerrainClipmapAdapterStats {
  readonly tier: ClipmapTier;
  readonly size: number;
  readonly maxBlocksPerFrame: number;
  readonly totalUpdates: number;
  readonly totalBlocksBaked: number;
  readonly lastFrameBlocksBaked: number;
  readonly stationarySkips: number;
  readonly pendingBlocks: number;
  readonly gpuBytes: number;
}

export class TerrainClipmapAdapter {
  readonly #maxBlocksPerFrame: number;
  readonly #planner: TerrainClipmapPlanner;
  readonly #pipelines = new TerrainClipmapPipelineCache();
  readonly #lastInfoU32 = new Uint32Array(SAMPLE_INFO_FLOATS);
  readonly #bakePassDesc: GPUComputePassDescriptor = { label: 'terrain-clipmap.bake' };

  #deps: TerrainClipmapInitDeps | null = null;
  #albedoTex: GPUTexture | null = null;
  #albedoStorageView: GPUTextureView | null = null;
  #albedoView: GPUTextureView | null = null;
  #normalTex: GPUTexture | null = null;
  #normalView: GPUTextureView | null = null;
  #sampler: GPUSampler | null = null;
  #bakeParamsBuf: GPUBuffer | null = null;
  #infoBuffer: GPUBuffer | null = null;

  #bakeBgl: GPUBindGroupLayout | null = null;
  #bakePipe: GPUComputePipeline | null = null;
  #bakeBg: GPUBindGroup | null = null;
  #bakeBgUniforms: GPUBuffer | null = null;
  #bakeBgCacheGen = -1;
  #bakeBgAtlasGen = 0;

  #sampleBgl: GPUBindGroupLayout | null = null;
  #sampleBg: GPUBindGroup | null = null;
  #sampleBgAtlasGen = -1;

  #atlasGen = 0;
  #hasUploadedInfo = false;
  #lastSurfaceReady = -1;
  #lastSeasonSnow = 0;
  #lastSeasonDry = 0;
  #lastSeasonTurn = 0;
  #lastSeasonShift = 0;
  #lastSuppress = false;
  #lastSurfacesActive = false;

  #totalUpdates = 0;
  #totalBlocksBaked = 0;
  #lastFrameBlocksBaked = 0;
  #stationarySkips = 0;
  #destroyed = false;

  constructor(quality: Quality = 'low', maxBlocksPerFrame = DEFAULT_MAX_BLOCKS_PER_FRAME) {
    this.#planner = new TerrainClipmapPlanner(quality);
    this.#maxBlocksPerFrame = Math.max(
      1,
      Math.min(MAX_CLIPMAP_BATCH_BLOCKS, Math.floor(maxBlocksPerFrame)),
    );
  }

  get ready(): boolean {
    return (
      !this.#destroyed &&
      this.#deps !== null &&
      this.#bakePipe !== null &&
      this.#pipelines.ready &&
      this.#sampleBg !== null &&
      this.#bakeParamsBuf !== null &&
      this.#infoBuffer !== null
    );
  }

  get sampleBindGroup(): GPUBindGroup | null {
    return this.#sampleBg;
  }

  async init(deps: TerrainClipmapInitDeps): Promise<void> {
    this.destroy();
    this.#destroyed = false;
    this.#deps = deps;
    const { device } = deps;

    const targetTier: ClipmapTier = deps.quality === 'high' ? 'high' : 'low';
    if (this.#planner.tier !== targetTier) {
      this.#planner.reset(targetTier);
    }

    this.#sampler = device.createSampler({
      label: 'terrain-clipmap.repeat-linear',
      addressModeU: 'repeat',
      addressModeV: 'repeat',
      magFilter: 'linear',
      minFilter: 'linear',
    });
    this.#bakeParamsBuf = device.createBuffer({
      label: 'terrain-clipmap.bake-params',
      size: BAKE_PARAMS_BYTES,
      usage: GPU_BUF_UNIFORM | GPU_BUF_COPY_DST,
    });
    this.#infoBuffer = device.createBuffer({
      label: 'terrain-clipmap.sample-info',
      size: SAMPLE_INFO_BYTES,
      usage: GPU_BUF_UNIFORM | GPU_BUF_COPY_DST,
    });
    this.#allocateTargets(device, this.#planner.size);

    this.#bakeBgl = createClipmapBakeBgl(device);
    this.#sampleBgl = createClipmapSampleBgl(device);
    this.#ensureSampleBindGroup(device, deps.surfaceUniformBuffer);

    const surfacesBgl = createClipmapSurfacesRoBgl(device);
    const renderLayout = device.createPipelineLayout({
      bindGroupLayouts: [
        deps.terrainBindGroupLayout,
        deps.shadowLayout,
        deps.ambientLayout,
        this.#sampleBgl,
      ],
    });
    const bakeMod = device.createShaderModule({
      label: 'terrain-clipmap.terrain-baker',
      code: buildTerrainClipmapBakerWgsl(),
    });
    const shaderMod = device.createShaderModule({
      label: 'terrain-clipmap.terrain-render',
      code: buildTerrainClipmapShaderWgsl(deps.useShaderF16),
    });

    const vState = deps.vertexState;
    const [bakePipe, pNear, pNearEq, pFar, pFarEq] = await Promise.all([
      device.createComputePipelineAsync({
        label: 'terrain-clipmap.terrain-bake-pipe',
        layout: device.createPipelineLayout({ bindGroupLayouts: [this.#bakeBgl, surfacesBgl] }),
        compute: {
          module: bakeMod,
          entryPoint: 'cs',
        },
      }),
      device.createRenderPipelineAsync({
        label: 'terrain.clipmap',
        layout: renderLayout,
        vertex: vState,
        fragment: { module: shaderMod, entryPoint: 'fsClipmap', targets: CLIPMAP_COLOR_TARGETS },
        primitive: CLIPMAP_PRIMITIVE_STATE,
        depthStencil: CLIPMAP_DEPTH_GREATER,
      }),
      device.createRenderPipelineAsync({
        label: 'terrain.clipmap.equal',
        layout: renderLayout,
        vertex: vState,
        fragment: { module: shaderMod, entryPoint: 'fsClipmap', targets: CLIPMAP_COLOR_TARGETS },
        primitive: CLIPMAP_PRIMITIVE_STATE,
        depthStencil: CLIPMAP_DEPTH_EQUAL,
      }),
      device.createRenderPipelineAsync({
        label: 'terrain.clipmap.far',
        layout: renderLayout,
        vertex: vState,
        fragment: { module: shaderMod, entryPoint: 'fsClipmapFar', targets: CLIPMAP_COLOR_TARGETS },
        primitive: CLIPMAP_PRIMITIVE_STATE,
        depthStencil: CLIPMAP_DEPTH_GREATER,
      }),
      device.createRenderPipelineAsync({
        label: 'terrain.clipmap.far.equal',
        layout: renderLayout,
        vertex: vState,
        fragment: { module: shaderMod, entryPoint: 'fsClipmapFar', targets: CLIPMAP_COLOR_TARGETS },
        primitive: CLIPMAP_PRIMITIVE_STATE,
        depthStencil: CLIPMAP_DEPTH_EQUAL,
      }),
    ]);

    if (this.#destroyed || !deps.isAlive()) return;
    this.#bakePipe = bakePipe;
    this.#pipelines.attach(deps, shaderMod, renderLayout, [pNear, pNearEq, pFar, pFarEq]);
  }

  invalidateForTile(data: TileData): void {
    this.#planner.invalidateForTile(data);
  }

  invalidateAll(): void {
    this.#planner.reset();
    this.#hasUploadedInfo = false;
  }

  updateAndEncode(
    ctx: FrameContext,
    cache: GpuTileCache,
    ringKey: string,
    surfaces: SurfaceLibrary,
    paramsData: Float32Array,
    seasonLook: Readonly<SeasonLook>,
    surfacesEnabled: boolean,
    suppressFlatWater: boolean,
    sampler: GPUSampler,
    camPos: Readonly<RingPos>,
  ): void {
    const deps = this.#deps;
    if (!this.ready || !deps || !this.#bakePipe || !this.#bakeParamsBuf || !this.#infoBuffer) {
      return;
    }
    const { device } = deps;
    const targetTier: ClipmapTier = ctx.quality === 'high' ? 'high' : 'low';
    if (targetTier !== this.#planner.tier) {
      this.#planner.reset(targetTier);
      this.#allocateTargets(device, this.#planner.size);
      this.#ensureSampleBindGroup(device, surfaces.uniformBuffer);
      this.#hasUploadedInfo = false;
    }

    const surfCount = surfaces.readyCount;
    const surfSettled = surfaces.state === 'ready' || surfaces.state === 'error';
    const surfaceChanged =
      surfCount < this.#lastSurfaceReady ||
      this.#lastSurfaceReady < 0 ||
      (surfCount !== this.#lastSurfaceReady && surfSettled);
    if (
      surfaceChanged ||
      this.#lastSurfacesActive !== surfacesEnabled ||
      this.#lastSuppress !== suppressFlatWater ||
      Math.abs(this.#lastSeasonSnow - seasonLook.snow) > 1e-3 ||
      Math.abs(this.#lastSeasonDry - seasonLook.dry) > 1e-3 ||
      Math.abs(this.#lastSeasonTurn - seasonLook.turn) > 1e-3 ||
      Math.abs(this.#lastSeasonShift - seasonLook.snowLineShiftM) > 0.5
    ) {
      this.#lastSurfaceReady = surfCount;
      this.#lastSurfacesActive = surfacesEnabled;
      this.#lastSuppress = suppressFlatWater;
      this.#lastSeasonSnow = seasonLook.snow;
      this.#lastSeasonDry = seasonLook.dry;
      this.#lastSeasonTurn = seasonLook.turn;
      this.#lastSeasonShift = seasonLook.snowLineShiftM;
      this.invalidateAll();
    }

    const { camClipS, camClipU } = this.#planner.syncOrigin(ctx.ring, camPos);
    const fwdS = Math.cos(ctx.view.yaw);
    const fwdU = Math.sin(ctx.view.yaw);

    this.#totalUpdates++;
    const bakedBlocks = this.#planner.planAndPackBlocks(
      cache.pool,
      ctx.ring,
      ringKey,
      camClipS,
      camClipU,
      fwdS,
      fwdU,
      this.#maxBlocksPerFrame,
      paramsData,
      surfacesEnabled,
      suppressFlatWater,
    );

    if (bakedBlocks > 0) {
      this.#ensureBakeBindGroup(device, ctx.frameUniforms, cache, sampler);
      if (this.#bakeBg) {
        device.queue.writeBuffer(
          this.#bakeParamsBuf,
          0,
          this.#planner.bakeBuf,
          0,
          (BAKE_HEADER_FLOATS + bakedBlocks * BAKE_BLOCK_FLOATS) * 4,
        );
        const wgSide = CLIPMAP_BLOCK_TEXELS / 8;
        const pass = ctx.encoder.beginComputePass(this.#bakePassDesc);
        try {
          pass.setPipeline(this.#bakePipe);
          pass.setBindGroup(0, this.#bakeBg);
          pass.setBindGroup(1, surfaces.bindGroup);
          pass.dispatchWorkgroups(wgSide, wgSide, bakedBlocks);
        } finally {
          pass.end();
        }
      }
    } else if (this.#planner.settled) {
      this.#stationarySkips++;
    }

    this.#lastFrameBlocksBaked = bakedBlocks;
    this.#totalBlocksBaked += bakedBlocks;
    this.#flushSampleInfo(device, camClipS, camClipU);
  }

  resolveBuckets(args: TerrainClipmapResolveBucketsArgs): {
    activePipeline: GPURenderPipeline;
    useBucketPipes: boolean;
  } {
    return this.#pipelines.resolveBuckets(args);
  }

  stats(): TerrainClipmapAdapterStats {
    const s = this.#planner.size;
    return {
      tier: this.#planner.tier,
      size: s,
      maxBlocksPerFrame: this.#maxBlocksPerFrame,
      totalUpdates: this.#totalUpdates,
      totalBlocksBaked: this.#totalBlocksBaked,
      lastFrameBlocksBaked: this.#lastFrameBlocksBaked,
      stationarySkips: this.#stationarySkips,
      pendingBlocks: this.#planner.pendingDirtyCount,
      gpuBytes: s * s * CLIPMAP_LEVEL_COUNT * 4 * 2,
    };
  }

  destroy(): void {
    this.#destroyed = true;
    this.#albedoTex?.destroy();
    this.#albedoTex = null;
    this.#albedoStorageView = null;
    this.#albedoView = null;
    this.#normalTex?.destroy();
    this.#normalTex = null;
    this.#normalView = null;
    this.#bakeParamsBuf?.destroy();
    this.#bakeParamsBuf = null;
    this.#infoBuffer?.destroy();
    this.#infoBuffer = null;
    this.#sampler = null;
    this.#bakeBgl = null;
    this.#bakePipe = null;
    this.#bakeBg = null;
    this.#bakeBgUniforms = null;
    this.#bakeBgCacheGen = -1;
    this.#sampleBgl = null;
    this.#sampleBg = null;
    this.#sampleBgAtlasGen = -1;
    this.#pipelines.clear();
    this.#deps = null;
    this.#hasUploadedInfo = false;
    this.#planner.clearOrigin();
  }

  #allocateTargets(device: GPUDevice, size: number): void {
    this.#albedoTex?.destroy();
    this.#normalTex?.destroy();
    const usage = GPU_TEX_BINDING | GPU_TEX_STORAGE | GPU_TEX_COPY_SRC;
    this.#albedoTex = device.createTexture({
      label: `terrain-clipmap.albedo-${size}`,
      size: [size, size, CLIPMAP_LEVEL_COUNT],
      format: 'rgba8unorm',
      usage,
    });
    this.#normalTex = device.createTexture({
      label: `terrain-clipmap.normal-${size}`,
      size: [size, size, CLIPMAP_LEVEL_COUNT],
      format: 'rgba8unorm',
      usage,
    });
    const viewDesc: GPUTextureViewDescriptor = {
      dimension: '2d-array',
      arrayLayerCount: CLIPMAP_LEVEL_COUNT,
    };
    this.#albedoStorageView = this.#albedoTex.createView(viewDesc);
    this.#albedoView = this.#albedoStorageView;
    this.#normalView = this.#normalTex.createView(viewDesc);
    this.#atlasGen++;
  }

  #ensureSampleBindGroup(device: GPUDevice, surfaceUniformBuffer: GPUBuffer): void {
    if (
      (this.#sampleBg && this.#sampleBgAtlasGen === this.#atlasGen) ||
      !this.#sampleBgl ||
      !this.#infoBuffer ||
      !this.#albedoView ||
      !this.#normalView ||
      !this.#sampler
    ) {
      return;
    }
    this.#sampleBg = device.createBindGroup({
      label: 'terrain-clipmap.sample-bg',
      layout: this.#sampleBgl,
      entries: [
        { binding: 0, resource: { buffer: this.#infoBuffer } },
        { binding: 1, resource: this.#albedoView },
        { binding: 2, resource: this.#normalView },
        { binding: 3, resource: this.#sampler },
        { binding: 4, resource: { buffer: surfaceUniformBuffer } },
      ],
    });
    this.#sampleBgAtlasGen = this.#atlasGen;
  }

  #ensureBakeBindGroup(
    device: GPUDevice,
    frameUniforms: GPUBuffer,
    cache: GpuTileCache,
    sampler: GPUSampler,
  ): void {
    if (
      (this.#bakeBg &&
        this.#bakeBgUniforms === frameUniforms &&
        this.#bakeBgCacheGen === cache.generation &&
        this.#bakeBgAtlasGen === this.#atlasGen) ||
      !this.#bakeBgl ||
      !this.#bakeParamsBuf ||
      !this.#albedoStorageView ||
      !this.#normalView
    ) {
      return;
    }
    this.#bakeBg = device.createBindGroup({
      label: 'terrain-clipmap.bake-bg',
      layout: this.#bakeBgl,
      entries: [
        { binding: 0, resource: { buffer: frameUniforms } },
        { binding: 1, resource: { buffer: this.#bakeParamsBuf } },
        { binding: 2, resource: cache.heightView },
        { binding: 3, resource: cache.slopeView },
        { binding: 4, resource: cache.materialView },
        { binding: 5, resource: sampler },
        { binding: 6, resource: this.#albedoStorageView },
        { binding: 7, resource: this.#normalView },
      ],
    });
    this.#bakeBgUniforms = frameUniforms;
    this.#bakeBgCacheGen = cache.generation;
    this.#bakeBgAtlasGen = this.#atlasGen;
  }

  #flushSampleInfo(device: GPUDevice, camClipS: number, camClipU: number): void {
    if (!this.#infoBuffer) return;
    this.#planner.packSampleInfo(camClipS, camClipU);
    const u32 = this.#planner.infoU32;
    let changed = !this.#hasUploadedInfo;
    if (!changed) {
      for (let i = 0; i < SAMPLE_INFO_FLOATS; i++) {
        if (u32[i] !== this.#lastInfoU32[i]) {
          changed = true;
          break;
        }
      }
    }
    if (changed) {
      this.#lastInfoU32.set(u32);
      this.#hasUploadedInfo = true;
      device.queue.writeBuffer(this.#infoBuffer, 0, this.#planner.infoBuf);
    }
  }
}
