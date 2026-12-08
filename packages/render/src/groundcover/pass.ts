// Procedural ground cover render pass (order 240, behind `?flags=render-ground-cover`).
// Runs a fast compute scatter/cull pass (`scatter.wgsl`) over world-anchored 0.5 m cells
// sampling terrain height, slope, and material 2D texture arrays, followed by one indirect
// draw (`groundcover.wgsl`) of fanned curved blade clumps.
import type { GroundcoverSpecies } from '@arcward/content';
import {
  FRAME_UNIFORMS_WGSL,
  type FrameContext,
  PASS_ORDER,
  type Quality,
  type RenderPass,
  type RenderPassFactory,
  type RingKey,
  type RingPos,
  type RingSpec,
  SIM_TICK_MS,
  type TileData,
} from '@arcward/core';
import { ringKey as computeRingKey } from '@arcward/ringspec';
import { deltaAlong } from '../frame/view.ts';
import { DEFAULT_TERRAIN_MATERIALS, type TerrainMaterialColor } from '../terrain/materials.ts';
import type { TileJobClient } from '../terrain/stream.ts';
import {
  CELLS_PER_HA,
  clumpAmplitude,
  computeGridFrameInto,
  computeWindPhasesInto,
  createGridFrame,
  MAX_GROUNDCOVER_SPEED_MPS,
} from './cell.ts';
import groundcoverWgsl from './groundcover.wgsl?raw';
import {
  BLADE_VERTEX_STRIDE_BYTES,
  buildClumpMesh,
  type ClumpMeshData,
  clumpSliceForQuality,
} from './mesh.ts';
import scatterWgsl from './scatter.wgsl?raw';
import {
  packMaterialClassifiers,
  packSpeciesUniforms,
  resolveGroundCoverSpecies,
  SPECIES_BLOCK_FLOATS,
} from './species.ts';
import {
  FallbackTerrainSource,
  fillTileWindowUniforms,
  type GroundCoverTerrainSource,
} from './terrain-source.ts';

export const flag = 'render-ground-cover';

/** Max surviving clump instances compacted per frame (`65,536 * 48 B = 3.0 MB`). */
const MAX_CLUMP_INSTANCES = 65_536;
const CLUMP_INSTANCE_BYTES = 48;
const INDIRECT_ARGS_BYTES = 20;

const PARAMS_OFF_GRID_INFO = 0;
const PARAMS_OFF_GRID_CELL_INFO = 4;
const PARAMS_OFF_GRID_DIMS = 8;
const PARAMS_OFF_WORLD = 12;
const PARAMS_OFF_CAM_FWD = 16;
const PARAMS_OFF_TILES = 20;
const PARAMS_OFF_MATERIALS = 56;
const PARAMS_OFF_MAT_META = 88;
const PARAMS_OFF_SPECIES = 92;
const PARAMS_OFF_WIND = PARAMS_OFF_SPECIES + SPECIES_BLOCK_FLOATS; // 252
const PARAMS_FLOATS = PARAMS_OFF_WIND + 4; // 256
const PARAMS_BYTES = PARAMS_FLOATS * 4; // 1024

const WATER_LEVEL_M = 0;

export interface GroundCoverPassOptions {
  /** Shared terrain texture/lookup source (from TerrainPass via #309 once wired). */
  terrainSource?: GroundCoverTerrainSource | null;
  /** Worldgen pool for compact local tile fallback when `terrainSource` is not provided. */
  pool?: TileJobClient | null;
  /** Explicit ringKey override matching TerrainPass when needed. */
  ringKey?: RingKey;
  /** Optional province style id to scope content groundcover species. */
  provinceStyleId?: string;
  /** Optional custom groundcover species list. */
  species?: readonly GroundcoverSpecies[];
  /** Terrain material palette override (must match terrain textures). */
  materials?: readonly TerrainMaterialColor[];
  /** Initial quality (default 'low'). */
  initialQuality?: Quality;
  /** Toggle rendering on/off cleanly (design 34 off switch). Default true. */
  enabled?: boolean;
  /** Wind sway multiplier (default 1.0). */
  windStrength?: number;
}

export interface GroundCoverPassStats {
  enabled: boolean;
  speedMps: number;
  maxRangeM: number;
  drawnCells: number;
  residentWindowTiles: number;
  usingSharedTerrainSource: boolean;
  quality: Quality;
  lastEncodeCpuMs: number;
}

export class GroundCoverPass implements RenderPass {
  readonly name = 'groundcover';
  readonly order = PASS_ORDER.groundcover;

  readonly #materials: readonly TerrainMaterialColor[];
  readonly #overrideSpecies: readonly GroundcoverSpecies[] | undefined;
  #speciesList: readonly GroundcoverSpecies[];
  readonly #meshData: ClumpMeshData;
  readonly #paramsBuf = new ArrayBuffer(PARAMS_BYTES);
  readonly #paramsF32 = new Float32Array(this.#paramsBuf);
  readonly #paramsI32 = new Int32Array(this.#paramsBuf);
  readonly #paramsU32 = new Uint32Array(this.#paramsBuf);
  readonly #resetLowArgs = new Uint32Array(5);
  readonly #resetHighArgs = new Uint32Array(5);
  readonly #grid = createGridFrame();
  readonly #camPos: RingPos = { ts0: 0, s: 0, u: 0, h: 0 };

  readonly #color: GPURenderPassColorAttachment = {
    view: undefined as unknown as GPUTextureView,
    loadOp: 'load',
    storeOp: 'store',
  };
  readonly #depth: GPURenderPassDepthStencilAttachment = {
    view: undefined as unknown as GPUTextureView,
    depthLoadOp: 'load',
    depthStoreOp: 'store',
  };
  readonly #passDesc: GPURenderPassDescriptor = {
    label: 'groundcover',
    colorAttachments: [this.#color],
    depthStencilAttachment: this.#depth,
  };
  readonly #computePassDesc: GPUComputePassDescriptor = {
    label: 'groundcover cull',
  };

  #device: GPUDevice | null = null;
  #computePipeline: GPUComputePipeline | null = null;
  #computeLayout: GPUBindGroupLayout | null = null;
  #computeBindGroup: GPUBindGroup | null = null;

  #renderPipeline: GPURenderPipeline | null = null;
  #renderLayout: GPUBindGroupLayout | null = null;
  #renderBindGroup: GPUBindGroup | null = null;

  #boundUniforms: GPUBuffer | null = null;
  #boundSource: GroundCoverTerrainSource | null = null;
  #boundGen = -1;

  #vertexBuffer: GPUBuffer | null = null;
  #indexBuffer: GPUBuffer | null = null;
  #paramsBuffer: GPUBuffer | null = null;
  #clumpBuffer: GPUBuffer | null = null;
  #indirectBuffer: GPUBuffer | null = null;
  #sampler: GPUSampler | null = null;

  #externalSource: GroundCoverTerrainSource | null;
  #fallbackSource: FallbackTerrainSource | null = null;
  #pool: TileJobClient | null;
  #ring: RingSpec | null = null;
  #ringKey: RingKey = '';
  #explicitRingKey: RingKey | undefined;
  #quality: Quality;
  #enabled: boolean;
  #windStrength: number;
  #speciesCount = 0;
  #maxDensityProb = 0;

  // Exact sim-tick velocity tracking + frame-delta fallback (teleports with prev===curr reset to 0).
  #hasPrevSample = false;
  #prevViewTick = -1;
  #prevTickPrevTs0 = 0;
  #prevTickPrevS = 0;
  #prevTickPrevU = 0;
  #prevTickPrevH = 0;
  #prevFrameTs0 = 0;
  #prevFrameS = 0;
  #prevFrameU = 0;
  #prevFrameH = 0;
  #prevFrameNowMs = 0;
  #smoothedSpeedMps = 0;

  #lastDrawnCells = 0;
  #lastResidentTiles = 0;
  #lastEncodeCpuMs = 0;

  constructor(opts: GroundCoverPassOptions = {}) {
    this.#externalSource = opts.terrainSource ?? null;
    this.#pool = opts.pool ?? null;
    this.#explicitRingKey = opts.ringKey;
    this.#quality = opts.initialQuality ?? 'low';
    this.#enabled = opts.enabled ?? true;
    this.#windStrength = opts.windStrength ?? 1.0;
    this.#materials = opts.materials ?? DEFAULT_TERRAIN_MATERIALS;
    this.#overrideSpecies = opts.species;
    this.#speciesList = resolveGroundCoverSpecies(opts.provinceStyleId, opts.species);
    this.#meshData = buildClumpMesh();

    const lowSlice = clumpSliceForQuality(this.#meshData, 'low');
    this.#resetLowArgs[0] = lowSlice.indexCount;
    this.#resetLowArgs[2] = lowSlice.indexOffset;

    const highSlice = clumpSliceForQuality(this.#meshData, 'high');
    this.#resetHighArgs[0] = highSlice.indexCount;
    this.#resetHighArgs[2] = highSlice.indexOffset;

    this.#packStaticUniforms();
  }

  setEnabled(enabled: boolean): void {
    this.#enabled = enabled;
  }

  setProvinceStyle(provinceStyleId?: string): void {
    this.#speciesList = resolveGroundCoverSpecies(provinceStyleId, this.#overrideSpecies);
    this.#packStaticUniforms();
  }

  setWindStrength(windStrength: number): void {
    this.#windStrength = Math.max(0, Math.min(3, windStrength));
  }

  /** Attaches or detaches an external terrain tile source (e.g. TerrainPass once #309 lands). */
  setTerrainSource(source: GroundCoverTerrainSource | null): void {
    this.#externalSource = source;
    this.#computeBindGroup = null;
    if (source && this.#fallbackSource) {
      this.#fallbackSource.destroy();
      this.#fallbackSource = null;
    }
  }

  /** Attaches the worldgen JobPool for fallback near-tile lookup when no terrainSource is set. */
  setJobPool(pool: TileJobClient | null, ringKey?: RingKey): void {
    this.#pool = pool;
    if (ringKey !== undefined) {
      this.#explicitRingKey = ringKey;
      this.#ringKey = ringKey;
    }
    this.#fallbackSource?.setPool(pool);
  }

  /** Synchronously preloads a tile into the fallback source (for deterministic browser tests). */
  preloadTile(data: TileData): boolean {
    const src = this.#ensureFallbackSource();
    return src ? src.preloadTile(data) : false;
  }

  /**
   * Reads back how many clumps the compute pass kept in the last submitted frame. `drawnCells`
   * in `stats` only counts candidate cells. Allocates and waits on the GPU: for tests and the
   * workbench, never the frame loop.
   */
  async readClumpCount(): Promise<number> {
    const device = this.#device;
    const indirect = this.#indirectBuffer;
    if (!device || !indirect) return 0;
    const staging = device.createBuffer({
      label: 'groundcover clump count readback',
      size: 4,
      usage: GPUBufferUsage.MAP_READ | GPUBufferUsage.COPY_DST,
    });
    const encoder = device.createCommandEncoder();
    encoder.copyBufferToBuffer(indirect, 4, staging, 0, 4);
    device.queue.submit([encoder.finish()]);
    await staging.mapAsync(GPUMapMode.READ);
    const count = new Uint32Array(staging.getMappedRange())[0] ?? 0;
    staging.unmap();
    staging.destroy();
    return count;
  }

  get stats(): GroundCoverPassStats {
    return {
      enabled: this.#enabled && this.#smoothedSpeedMps <= MAX_GROUNDCOVER_SPEED_MPS,
      speedMps: this.#smoothedSpeedMps,
      maxRangeM: this.#grid.maxRangeM,
      drawnCells: this.#lastDrawnCells,
      residentWindowTiles: this.#lastResidentTiles,
      usingSharedTerrainSource: this.#externalSource !== null,
      quality: this.#quality,
      lastEncodeCpuMs: this.#lastEncodeCpuMs,
    };
  }

  async init(device: GPUDevice, ring: RingSpec): Promise<void> {
    this.#device = device;
    this.#ring = ring;
    this.#ringKey = this.#explicitRingKey ?? computeRingKey(ring);
    this.#resetVelocity();

    this.#sampler = device.createSampler({
      label: 'groundcover terrain linear',
      addressModeU: 'clamp-to-edge',
      addressModeV: 'clamp-to-edge',
      magFilter: 'linear',
      minFilter: 'linear',
    });

    this.#vertexBuffer = device.createBuffer({
      label: 'groundcover clump vertices',
      size: this.#meshData.vertices.byteLength,
      usage: GPUBufferUsage.VERTEX | GPUBufferUsage.COPY_DST,
    });
    device.queue.writeBuffer(this.#vertexBuffer, 0, this.#meshData.vertices);

    const paddedIdx = new Uint16Array(Math.ceil(this.#meshData.indices.length / 2) * 2);
    paddedIdx.set(this.#meshData.indices);
    this.#indexBuffer = device.createBuffer({
      label: 'groundcover clump indices',
      size: paddedIdx.byteLength,
      usage: GPUBufferUsage.INDEX | GPUBufferUsage.COPY_DST,
    });
    device.queue.writeBuffer(this.#indexBuffer, 0, paddedIdx);

    this.#paramsBuffer = device.createBuffer({
      label: 'groundcover params',
      size: PARAMS_BYTES,
      usage: GPUBufferUsage.UNIFORM | GPUBufferUsage.COPY_DST,
    });

    this.#clumpBuffer = device.createBuffer({
      label: 'groundcover surviving clumps',
      size: MAX_CLUMP_INSTANCES * CLUMP_INSTANCE_BYTES,
      usage: GPUBufferUsage.STORAGE | GPUBufferUsage.COPY_DST,
    });

    this.#indirectBuffer = device.createBuffer({
      label: 'groundcover indirect args',
      size: INDIRECT_ARGS_BYTES,
      usage:
        GPUBufferUsage.INDIRECT |
        GPUBufferUsage.STORAGE |
        GPUBufferUsage.COPY_DST |
        GPUBufferUsage.COPY_SRC,
    });

    this.#computeLayout = device.createBindGroupLayout({
      label: 'groundcover cull',
      entries: [
        { binding: 0, visibility: GPUShaderStage.COMPUTE, buffer: { type: 'uniform' } },
        { binding: 1, visibility: GPUShaderStage.COMPUTE, buffer: { type: 'uniform' } },
        {
          binding: 2,
          visibility: GPUShaderStage.COMPUTE,
          texture: { sampleType: 'unfilterable-float', viewDimension: '2d-array' },
        },
        {
          binding: 3,
          visibility: GPUShaderStage.COMPUTE,
          texture: { sampleType: 'float', viewDimension: '2d-array' },
        },
        {
          binding: 4,
          visibility: GPUShaderStage.COMPUTE,
          texture: { sampleType: 'float', viewDimension: '2d-array' },
        },
        { binding: 5, visibility: GPUShaderStage.COMPUTE, sampler: { type: 'filtering' } },
        { binding: 6, visibility: GPUShaderStage.COMPUTE, buffer: { type: 'storage' } },
        { binding: 7, visibility: GPUShaderStage.COMPUTE, buffer: { type: 'storage' } },
      ],
    });

    this.#renderLayout = device.createBindGroupLayout({
      label: 'groundcover render',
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
          visibility: GPUShaderStage.VERTEX,
          buffer: { type: 'read-only-storage' },
        },
      ],
    });

    const computeModule = device.createShaderModule({
      label: 'groundcover cull',
      code: `${FRAME_UNIFORMS_WGSL}\n${scatterWgsl}`,
    });
    const renderModule = device.createShaderModule({
      label: 'groundcover render',
      code: `${FRAME_UNIFORMS_WGSL}\n${groundcoverWgsl}`,
    });

    const [computePipeline, renderPipeline] = await Promise.all([
      device.createComputePipelineAsync({
        label: 'groundcover cull',
        layout: device.createPipelineLayout({ bindGroupLayouts: [this.#computeLayout] }),
        compute: { module: computeModule, entryPoint: 'cs' },
      }),
      device.createRenderPipelineAsync({
        label: 'groundcover render',
        layout: device.createPipelineLayout({ bindGroupLayouts: [this.#renderLayout] }),
        vertex: {
          module: renderModule,
          entryPoint: 'vs',
          buffers: [
            {
              arrayStride: BLADE_VERTEX_STRIDE_BYTES,
              attributes: [{ shaderLocation: 0, offset: 0, format: 'float32x4' }],
            },
          ],
        },
        fragment: {
          module: renderModule,
          entryPoint: 'fs',
          targets: [{ format: 'rgba16float' }],
        },
        primitive: {
          topology: 'triangle-list',
          cullMode: 'none',
          frontFace: 'cw',
        },
        depthStencil: {
          format: 'depth32float',
          depthWriteEnabled: true,
          depthCompare: 'greater',
        },
      }),
    ]);

    this.#computePipeline = computePipeline;
    this.#renderPipeline = renderPipeline;
  }

  setRing(ring: RingSpec): void {
    this.#ring = ring;
    const nextKey = this.#explicitRingKey ?? computeRingKey(ring);
    if (nextKey !== this.#ringKey) {
      this.#ringKey = nextKey;
      this.#fallbackSource?.setRingKey(nextKey);
      this.#resetVelocity();
    }
  }

  encode(ctx: FrameContext): void {
    const device = this.#device;
    const computePipeline = this.#computePipeline;
    const renderPipeline = this.#renderPipeline;
    const vertexBuffer = this.#vertexBuffer;
    const indexBuffer = this.#indexBuffer;
    const paramsBuffer = this.#paramsBuffer;
    const indirectBuffer = this.#indirectBuffer;
    if (
      !device ||
      !computePipeline ||
      !renderPipeline ||
      !vertexBuffer ||
      !indexBuffer ||
      !paramsBuffer ||
      !indirectBuffer
    ) {
      return;
    }

    const t0 = performance.now();
    this.#quality = ctx.quality;
    if (this.#ring !== ctx.ring) {
      this.setRing(ctx.ring);
    }

    const source = this.#externalSource ?? this.#ensureFallbackSource();
    if (!source) {
      this.#lastDrawnCells = 0;
      this.#lastEncodeCpuMs = performance.now() - t0;
      return;
    }

    const speedMps = this.#measureSpeedMps(ctx, t0);
    const cam = this.#camPos;
    cam.ts0 = ctx.view.ts0;
    cam.s = ctx.view.s;
    cam.u = ctx.view.u;
    cam.h = ctx.view.h;

    const aspect = Math.max(0.25, ctx.width / Math.max(1, ctx.height));
    const grid = computeGridFrameInto(
      cam,
      ctx.origin,
      ctx.ring.circumferenceM,
      ctx.view.yaw,
      ctx.view.pitch,
      ctx.view.fovRad,
      aspect,
      ctx.quality,
      speedMps,
      this.#enabled,
      this.#grid,
    );

    if (!this.#externalSource && this.#fallbackSource) {
      this.#fallbackSource.updateForWindow(
        ctx.ring,
        grid.tableTileTs0,
        grid.tableTileTu,
        ctx.quality,
        t0,
      );
    }

    if (!grid.enabled || grid.instanceCount <= 0) {
      this.#lastDrawnCells = 0;
      this.#lastResidentTiles = 0;
      this.#lastEncodeCpuMs = performance.now() - t0;
      return;
    }

    const residentTiles = fillTileWindowUniforms(
      source,
      grid.tableTileTs0,
      grid.tableTileTu,
      ctx.ring.circumferenceM,
      this.#paramsF32,
      PARAMS_OFF_TILES,
    );
    this.#lastResidentTiles = residentTiles;
    if (residentTiles === 0) {
      this.#lastDrawnCells = 0;
      this.#lastEncodeCpuMs = performance.now() - t0;
      return;
    }

    const f32 = this.#paramsF32;
    const i32 = this.#paramsI32;
    const u32 = this.#paramsU32;

    f32[PARAMS_OFF_GRID_INFO] = grid.tableOriginDs;
    f32[PARAMS_OFF_GRID_INFO + 1] = grid.tableOriginDu;
    f32[PARAMS_OFF_GRID_INFO + 2] = grid.maxRangeM;
    f32[PARAMS_OFF_GRID_INFO + 3] = grid.fadeStartM;

    i32[PARAMS_OFF_GRID_CELL_INFO] = grid.tableWrapCellS;
    i32[PARAMS_OFF_GRID_CELL_INFO + 1] = grid.tableWrapCellU;
    i32[PARAMS_OFF_GRID_CELL_INFO + 2] = grid.minRelCellS;
    i32[PARAMS_OFF_GRID_CELL_INFO + 3] = grid.minRelCellU;

    u32[PARAMS_OFF_GRID_DIMS] = grid.cols >>> 0;
    u32[PARAMS_OFF_GRID_DIMS + 1] = grid.rows >>> 0;

    f32[PARAMS_OFF_WORLD] = WATER_LEVEL_M;
    f32[PARAMS_OFF_WORLD + 1] = this.#windStrength;
    f32[PARAMS_OFF_WORLD + 2] = this.#maxDensityProb;
    f32[PARAMS_OFF_WORLD + 3] = 0;
    // Wind phases carry time and the floating origin's world position, so a rebase does not
    // shift any blade's sway.
    computeWindPhasesInto(ctx.timeS, ctx.origin.absS, ctx.origin.u, f32, PARAMS_OFF_WIND);

    f32[PARAMS_OFF_CAM_FWD] = Math.cos(ctx.view.yaw);
    f32[PARAMS_OFF_CAM_FWD + 1] = Math.sin(ctx.view.yaw);
    f32[PARAMS_OFF_CAM_FWD + 2] = MAX_CLUMP_INSTANCES;
    f32[PARAMS_OFF_CAM_FWD + 3] = grid.coneCos;

    device.queue.writeBuffer(paramsBuffer, 0, this.#paramsBuf, 0, PARAMS_BYTES);
    // Queue write executes before command buffer submission, resetting instanceCount = 0 with zero blit pass.
    device.queue.writeBuffer(
      indirectBuffer,
      0,
      ctx.quality === 'high' ? this.#resetHighArgs : this.#resetLowArgs,
    );

    this.#ensureBindGroups(device, ctx.frameUniforms, source);
    if (!this.#computeBindGroup || !this.#renderBindGroup) {
      this.#lastDrawnCells = 0;
      this.#lastEncodeCpuMs = performance.now() - t0;
      return;
    }

    const cpass = ctx.encoder.beginComputePass(this.#computePassDesc);
    cpass.setPipeline(computePipeline);
    cpass.setBindGroup(0, this.#computeBindGroup);
    cpass.dispatchWorkgroups(Math.ceil(grid.cols / 8), Math.ceil(grid.rows / 8), 1);
    cpass.end();

    this.#color.view = ctx.colorView;
    this.#depth.view = ctx.depthView;
    const rpass = ctx.encoder.beginRenderPass(this.#passDesc);
    rpass.setPipeline(renderPipeline);
    rpass.setBindGroup(0, this.#renderBindGroup);
    rpass.setVertexBuffer(0, vertexBuffer);
    rpass.setIndexBuffer(indexBuffer, 'uint16');
    rpass.drawIndexedIndirect(indirectBuffer, 0);
    rpass.end();

    this.#lastDrawnCells = grid.instanceCount;
    this.#lastEncodeCpuMs = performance.now() - t0;
  }

  destroy(): void {
    this.#fallbackSource?.destroy();
    this.#fallbackSource = null;
    this.#externalSource = null;
    this.#vertexBuffer?.destroy();
    this.#vertexBuffer = null;
    this.#indexBuffer?.destroy();
    this.#indexBuffer = null;
    this.#paramsBuffer?.destroy();
    this.#paramsBuffer = null;
    this.#clumpBuffer?.destroy();
    this.#clumpBuffer = null;
    this.#indirectBuffer?.destroy();
    this.#indirectBuffer = null;
    this.#computePipeline = null;
    this.#renderPipeline = null;
    this.#computeLayout = null;
    this.#renderLayout = null;
    this.#computeBindGroup = null;
    this.#renderBindGroup = null;
    this.#boundUniforms = null;
    this.#boundSource = null;
    this.#boundGen = -1;
    this.#device = null;
  }

  #ensureFallbackSource(): FallbackTerrainSource | null {
    if (!this.#device) return null;
    if (!this.#fallbackSource) {
      this.#fallbackSource = new FallbackTerrainSource(
        this.#device,
        this.#ringKey,
        this.#pool,
        this.#materials,
      );
      this.#computeBindGroup = null;
    }
    return this.#fallbackSource;
  }

  #ensureBindGroups(
    device: GPUDevice,
    frameUniforms: GPUBuffer,
    source: GroundCoverTerrainSource,
  ): void {
    if (!this.#computeLayout || !this.#renderLayout || !this.#paramsBuffer || !this.#clumpBuffer) {
      return;
    }
    if (!this.#renderBindGroup || this.#boundUniforms !== frameUniforms) {
      this.#renderBindGroup = device.createBindGroup({
        label: 'groundcover render',
        layout: this.#renderLayout,
        entries: [
          { binding: 0, resource: { buffer: frameUniforms } },
          { binding: 1, resource: { buffer: this.#paramsBuffer } },
          { binding: 2, resource: { buffer: this.#clumpBuffer } },
        ],
      });
    }
    if (
      this.#computeBindGroup &&
      this.#boundUniforms === frameUniforms &&
      this.#boundSource === source &&
      this.#boundGen === source.generation
    ) {
      return;
    }
    if (!this.#indirectBuffer || !this.#sampler) return;
    this.#computeBindGroup = device.createBindGroup({
      label: 'groundcover cull',
      layout: this.#computeLayout,
      entries: [
        { binding: 0, resource: { buffer: frameUniforms } },
        { binding: 1, resource: { buffer: this.#paramsBuffer } },
        { binding: 2, resource: source.heightView },
        { binding: 3, resource: source.slopeView },
        { binding: 4, resource: source.materialView },
        { binding: 5, resource: this.#sampler },
        { binding: 6, resource: { buffer: this.#clumpBuffer } },
        { binding: 7, resource: { buffer: this.#indirectBuffer } },
      ],
    });
    this.#boundUniforms = frameUniforms;
    this.#boundSource = source;
    this.#boundGen = source.generation;
  }

  #packStaticUniforms(): void {
    const matSpec = packMaterialClassifiers(this.#materials, this.#paramsF32, PARAMS_OFF_MATERIALS);
    this.#speciesCount = packSpeciesUniforms(
      this.#speciesList,
      this.#materials,
      this.#paramsF32,
      this.#paramsU32,
      PARAMS_OFF_SPECIES,
    );
    this.#paramsU32[PARAMS_OFF_GRID_DIMS + 2] = this.#speciesCount >>> 0;
    this.#paramsU32[PARAMS_OFF_GRID_DIMS + 3] = Math.min(8, matSpec.materialCount) >>> 0;
    this.#paramsU32[PARAMS_OFF_MAT_META] = matSpec.waterId >>> 0;

    let maxP = 0;
    let maxAmp = 0;
    let minAmp = Number.POSITIVE_INFINITY;
    for (const sp of this.#speciesList) {
      const p = Math.max(0, Math.min(1, sp.densityPerHa / CELLS_PER_HA));
      if (p > maxP) maxP = p;
      const amp = clumpAmplitude(sp.densityPerHa, sp.clumping);
      if (amp > maxAmp) maxAmp = amp;
      if (amp < minAmp) minAmp = amp;
    }
    this.#maxDensityProb = maxP;
    this.#paramsF32[PARAMS_OFF_MAT_META + 1] = maxAmp;
    this.#paramsF32[PARAMS_OFF_MAT_META + 2] = Number.isFinite(minAmp) ? minAmp : 0;
  }

  #resetVelocity(): void {
    this.#hasPrevSample = false;
    this.#prevViewTick = -1;
    this.#smoothedSpeedMps = 0;
  }

  #measureSpeedMps(ctx: FrameContext, nowMs: number): number {
    const v = ctx.view;
    const C = ctx.ring.circumferenceM;
    const tickDtS = SIM_TICK_MS / 1000;

    const interpDs = deltaAlong(v.prevTs0, v.prevS, v.ts0, v.s, C);
    const interpDist = Math.hypot(interpDs, v.u - v.prevU, v.h - v.prevH);
    if (interpDist === 0) {
      this.#prevViewTick = v.tick;
      this.#prevTickPrevTs0 = v.prevTs0;
      this.#prevTickPrevS = v.prevS;
      this.#prevTickPrevU = v.prevU;
      this.#prevTickPrevH = v.prevH;
      this.#prevFrameTs0 = v.ts0;
      this.#prevFrameS = v.s;
      this.#prevFrameU = v.u;
      this.#prevFrameH = v.h;
      this.#prevFrameNowMs = nowMs;
      this.#hasPrevSample = true;
      this.#smoothedSpeedMps = 0;
      return 0;
    }

    let measuredSpeed = 0;

    if (this.#hasPrevSample && v.tick > this.#prevViewTick) {
      const dTicks = v.tick - this.#prevViewTick;
      const tickDs = deltaAlong(this.#prevTickPrevTs0, this.#prevTickPrevS, v.prevTs0, v.prevS, C);
      const tickDist = Math.hypot(
        tickDs,
        v.prevU - this.#prevTickPrevU,
        v.prevH - this.#prevTickPrevH,
      );
      if (tickDist > 0 && tickDist < 500 * dTicks) {
        measuredSpeed = tickDist / (dTicks * tickDtS);
      }
      this.#prevViewTick = v.tick;
      this.#prevTickPrevTs0 = v.prevTs0;
      this.#prevTickPrevS = v.prevS;
      this.#prevTickPrevU = v.prevU;
      this.#prevTickPrevH = v.prevH;
    } else if (!this.#hasPrevSample) {
      this.#prevViewTick = v.tick;
      this.#prevTickPrevTs0 = v.prevTs0;
      this.#prevTickPrevS = v.prevS;
      this.#prevTickPrevU = v.prevU;
      this.#prevTickPrevH = v.prevH;
    }

    if (measuredSpeed === 0 && this.#hasPrevSample) {
      const dtS = (nowMs - this.#prevFrameNowMs) / 1000;
      if (dtS > 0.002 && dtS < 0.5) {
        const frameDs = deltaAlong(this.#prevFrameTs0, this.#prevFrameS, v.ts0, v.s, C);
        const frameDist = Math.hypot(frameDs, v.u - this.#prevFrameU, v.h - this.#prevFrameH);
        if (frameDist < 500) {
          measuredSpeed = frameDist / dtS;
        }
      }
    }

    this.#hasPrevSample = true;
    this.#prevFrameTs0 = v.ts0;
    this.#prevFrameS = v.s;
    this.#prevFrameU = v.u;
    this.#prevFrameH = v.h;
    this.#prevFrameNowMs = nowMs;

    if (measuredSpeed > 0) {
      this.#smoothedSpeedMps =
        this.#smoothedSpeedMps === 0
          ? measuredSpeed
          : this.#smoothedSpeedMps * 0.35 + measuredSpeed * 0.65;
    }
    return this.#smoothedSpeedMps;
  }
}

const factory: RenderPassFactory = () => new GroundCoverPass();
export default factory;
