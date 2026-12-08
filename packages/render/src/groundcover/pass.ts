// Procedural ground cover render pass (order 240, behind `?flags=render-ground-cover`).
// Consumes terrain height/slope/material 2D array textures and @arcward/content groundcover
// species, drawing world-anchored 0.5 m blade clumps in one instanced draw call.
//
// Temporary local constant for PASS_ORDER.groundcover until #80 (contract-plants) merges
// into main; swap to `PASS_ORDER.groundcover` once #80 lands.
import type { GroundcoverSpecies } from '@arcward/content';
import {
  FRAME_UNIFORMS_WGSL,
  type FrameContext,
  floorMod,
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
import { computeGridFrameInto, createGridFrame, MAX_GROUNDCOVER_SPEED_MPS } from './cell.ts';
import groundcoverWgsl from './groundcover.wgsl?raw';
import {
  BLADE_VERTEX_STRIDE_BYTES,
  buildClumpMesh,
  type ClumpMeshData,
  clumpSliceForQuality,
} from './mesh.ts';
import {
  MATERIAL_BLOCK_FLOATS,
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

/** Temporary local constant matching docs/tasks/contract-plants.md (`PASS_ORDER.groundcover = 240`). */
const GROUNDCOVER_PASS_ORDER = 240;

/** Period of integer wind frequencies (1, 2, 4 rad/s) for seamless wrapping. */
const WIND_PERIOD_S = 200 * Math.PI;

/**
 * GroundCoverParams WGSL uniform layout:
 *   0..3   gridInfo (vec4<f32>)
 *   4..7   gridCellInfo (vec4<i32>)
 *   8..11  gridDims (vec4<u32>)
 *   12..15 worldParams (vec4<f32>)
 *   16..19 camFwd (vec4<f32>)
 *   20..55 tiles[9] (9 * vec4<f32> = 36)
 *   56..87 materials[8] (8 * vec4<f32> = 32)
 *   88..91 matMeta (vec4<u32>)
 *   92..251 species[8] (8 * 20 = 160)
 */
const PARAMS_OFF_GRID_INFO = 0;
const PARAMS_OFF_GRID_CELL_INFO = 4;
const PARAMS_OFF_GRID_DIMS = 8;
const PARAMS_OFF_WORLD = 12;
const PARAMS_OFF_CAM_FWD = 16;
const PARAMS_OFF_TILES = 20;
const PARAMS_OFF_MATERIALS = 56;
const PARAMS_OFF_MAT_META = 88;
const PARAMS_OFF_SPECIES = 92;
const PARAMS_FLOATS = PARAMS_OFF_SPECIES + SPECIES_BLOCK_FLOATS; // 252
const PARAMS_BYTES = PARAMS_FLOATS * 4; // 1008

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
  readonly order = GROUNDCOVER_PASS_ORDER;

  readonly #materials: readonly TerrainMaterialColor[];
  readonly #overrideSpecies: readonly GroundcoverSpecies[] | undefined;
  #speciesList: readonly GroundcoverSpecies[];
  readonly #meshData: ClumpMeshData;
  readonly #paramsBuf = new ArrayBuffer(PARAMS_BYTES);
  readonly #paramsF32 = new Float32Array(this.#paramsBuf);
  readonly #paramsI32 = new Int32Array(this.#paramsBuf);
  readonly #paramsU32 = new Uint32Array(this.#paramsBuf);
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

  #device: GPUDevice | null = null;
  #pipeline: GPURenderPipeline | null = null;
  #bindGroupLayout: GPUBindGroupLayout | null = null;
  #bindGroup: GPUBindGroup | null = null;
  #boundUniforms: GPUBuffer | null = null;
  #boundSource: GroundCoverTerrainSource | null = null;
  #boundGen = -1;
  #vertexBuffer: GPUBuffer | null = null;
  #indexBuffer: GPUBuffer | null = null;
  #paramsBuffer: GPUBuffer | null = null;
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

  // Smooth camera velocity tracking across sim ticks + frames (teleports stay 0).
  #hasPrevFrame = false;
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
    this.#bindGroup = null;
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

    const idxBytes = Math.ceil(this.#meshData.indices.byteLength / 4) * 4;
    this.#indexBuffer = device.createBuffer({
      label: 'groundcover clump indices',
      size: idxBytes,
      usage: GPUBufferUsage.INDEX | GPUBufferUsage.COPY_DST,
    });
    device.queue.writeBuffer(this.#indexBuffer, 0, this.#meshData.indices);

    this.#paramsBuffer = device.createBuffer({
      label: 'groundcover params',
      size: PARAMS_BYTES,
      usage: GPUBufferUsage.UNIFORM | GPUBufferUsage.COPY_DST,
    });

    this.#bindGroupLayout = device.createBindGroupLayout({
      label: 'groundcover',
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
          texture: { sampleType: 'unfilterable-float', viewDimension: '2d-array' },
        },
        {
          binding: 3,
          visibility: GPUShaderStage.VERTEX,
          texture: { sampleType: 'float', viewDimension: '2d-array' },
        },
        {
          binding: 4,
          visibility: GPUShaderStage.VERTEX,
          texture: { sampleType: 'float', viewDimension: '2d-array' },
        },
        {
          binding: 5,
          visibility: GPUShaderStage.VERTEX,
          sampler: { type: 'filtering' },
        },
      ],
    });

    const module = device.createShaderModule({
      label: 'groundcover',
      code: `${FRAME_UNIFORMS_WGSL}\n${groundcoverWgsl}`,
    });

    this.#pipeline = await device.createRenderPipelineAsync({
      label: 'groundcover',
      layout: device.createPipelineLayout({ bindGroupLayouts: [this.#bindGroupLayout] }),
      vertex: {
        module,
        entryPoint: 'vs',
        buffers: [
          {
            arrayStride: BLADE_VERTEX_STRIDE_BYTES,
            attributes: [{ shaderLocation: 0, offset: 0, format: 'float32x4' }],
          },
        ],
      },
      fragment: {
        module,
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
    });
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
    const pipeline = this.#pipeline;
    const vertexBuffer = this.#vertexBuffer;
    const indexBuffer = this.#indexBuffer;
    const paramsBuffer = this.#paramsBuffer;
    if (!device || !pipeline || !vertexBuffer || !indexBuffer || !paramsBuffer) return;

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

    // Write frame-varying scalar uniforms into pre-allocated scratch buffer.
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
    // dims[2] = speciesCount, dims[3] = materialCount (set in #packStaticUniforms)

    f32[PARAMS_OFF_WORLD] = WATER_LEVEL_M;
    f32[PARAMS_OFF_WORLD + 1] = this.#windStrength;
    f32[PARAMS_OFF_WORLD + 2] = ctx.quality === 'high' ? 1.0 : 0.5;
    f32[PARAMS_OFF_WORLD + 3] = floorMod(ctx.timeS, WIND_PERIOD_S);

    const fwdS = Math.cos(ctx.view.yaw);
    const fwdU = Math.sin(ctx.view.yaw);
    const tanHalfY = Math.tan(Math.max(0.1, ctx.view.fovRad) * 0.5);
    const halfH = Math.atan(tanHalfY * aspect) + 0.22;
    const effHalfH = Math.min(Math.PI, halfH + Math.abs(ctx.view.pitch) * 1.15);
    const minHorizDot = Math.abs(ctx.view.pitch) > 1.25 ? -1 : Math.cos(effHalfH);
    f32[PARAMS_OFF_CAM_FWD] = fwdS;
    f32[PARAMS_OFF_CAM_FWD + 1] = fwdU;
    f32[PARAMS_OFF_CAM_FWD + 2] = Math.sin(ctx.view.pitch);
    f32[PARAMS_OFF_CAM_FWD + 3] = minHorizDot;

    device.queue.writeBuffer(paramsBuffer, 0, this.#paramsBuf, 0, PARAMS_BYTES);

    this.#ensureBindGroup(device, ctx.frameUniforms, source);
    if (!this.#bindGroup) {
      this.#lastDrawnCells = 0;
      this.#lastEncodeCpuMs = performance.now() - t0;
      return;
    }

    const slice = clumpSliceForQuality(this.#meshData, ctx.quality);
    this.#color.view = ctx.colorView;
    this.#depth.view = ctx.depthView;
    const pass = ctx.encoder.beginRenderPass(this.#passDesc);
    pass.setPipeline(pipeline);
    pass.setBindGroup(0, this.#bindGroup);
    pass.setVertexBuffer(0, vertexBuffer);
    pass.setIndexBuffer(indexBuffer, 'uint16');
    pass.drawIndexed(slice.indexCount, grid.instanceCount, slice.indexOffset, 0, 0);
    pass.end();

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
    this.#pipeline = null;
    this.#bindGroupLayout = null;
    this.#bindGroup = null;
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
      this.#bindGroup = null;
    }
    return this.#fallbackSource;
  }

  #ensureBindGroup(
    device: GPUDevice,
    frameUniforms: GPUBuffer,
    source: GroundCoverTerrainSource,
  ): void {
    if (
      this.#bindGroup &&
      this.#boundUniforms === frameUniforms &&
      this.#boundSource === source &&
      this.#boundGen === source.generation
    ) {
      return;
    }
    if (!this.#bindGroupLayout || !this.#paramsBuffer || !this.#sampler) return;
    this.#bindGroup = device.createBindGroup({
      label: 'groundcover',
      layout: this.#bindGroupLayout,
      entries: [
        { binding: 0, resource: { buffer: frameUniforms } },
        { binding: 1, resource: { buffer: this.#paramsBuffer } },
        { binding: 2, resource: source.heightView },
        { binding: 3, resource: source.slopeView },
        { binding: 4, resource: source.materialView },
        { binding: 5, resource: this.#sampler },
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
    // Keep unused material floats zeroed cleanly.
    void MATERIAL_BLOCK_FLOATS;
  }

  #resetVelocity(): void {
    this.#hasPrevFrame = false;
    this.#smoothedSpeedMps = 0;
  }

  #measureSpeedMps(ctx: FrameContext, nowMs: number): number {
    const v = ctx.view;
    const C = ctx.ring.circumferenceM;

    // Primary source: simulation tick displacement over SIM_TICK_MS (returns 0 on jump=true).
    const simDs = deltaAlong(v.prevTs0, v.prevS, v.ts0, v.s, C);
    const simDu = v.u - v.prevU;
    const simDh = v.h - v.prevH;
    const simDist = Math.hypot(simDs, simDu, simDh);
    const tickDtS = SIM_TICK_MS / 1000;
    let instantSpeed = simDist / tickDtS;

    // Treat very large single-step jumps (> 500 m in 50 ms = > 10 km/s) as camera teleports.
    if (simDist > 500) {
      instantSpeed = 0;
    }

    // Secondary source: frame-to-frame motion if caller drives cam directly without prev*.
    if (this.#hasPrevFrame) {
      const dtS = (nowMs - this.#prevFrameNowMs) / 1000;
      if (dtS > 0.002 && dtS < 0.5) {
        const frameDs = deltaAlong(this.#prevFrameTs0, this.#prevFrameS, v.ts0, v.s, C);
        const frameDist = Math.hypot(frameDs, v.u - this.#prevFrameU, v.h - this.#prevFrameH);
        const frameSpeed = frameDist < 500 ? frameDist / dtS : 0;
        if (instantSpeed === 0 && frameSpeed > 0 && frameDist < 500) {
          instantSpeed = frameSpeed;
        }
      }
    }

    this.#hasPrevFrame = true;
    this.#prevFrameTs0 = v.ts0;
    this.#prevFrameS = v.s;
    this.#prevFrameU = v.u;
    this.#prevFrameH = v.h;
    this.#prevFrameNowMs = nowMs;

    this.#smoothedSpeedMps =
      instantSpeed === 0 ? 0 : this.#smoothedSpeedMps * 0.4 + instantSpeed * 0.6;
    return this.#smoothedSpeedMps;
  }
}

const factory: RenderPassFactory = () => new GroundCoverPass();
export default factory;
