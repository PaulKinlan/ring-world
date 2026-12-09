// Auto-discovered WebGPU render pass for M2 smooth edited terrain-volume chunks
// (`docs/tasks/m2-digging-mesh.md`, gated strictly behind `?flags=digging`).
// Participates in the M1.5 shared opaque prepass when active (`depthCompare: 'equal'` in the
// lit colour pass), anchors every chunk via float64 `deltaPosS` onto the exact inner cylinder,
// drains dirty chunk uploads within a per-frame count and wall-clock slice nearest camera first,
// and performs zero GPU work or allocations in steady-state frames with no resident chunks.
import { materials as contentMaterials } from '@arcward/content';
import {
  deltaPosS,
  FRAME_UNIFORMS_WGSL,
  type FrameContext,
  floorMod,
  PASS_ORDER,
  RENDER_TARGETS,
  type RenderPassFactory,
  type RingPos,
  type RingSpec,
  TILE_BASE_M,
} from '@arcward/core';
import { obs } from '@arcward/obs';
import ambientAtWgsl from '../ambient/ambient-at.wgsl?raw';
import { NEAR_M } from '../frame/camera.ts';
import type { FrameHookPass, HifiFrameContext } from '../frame/hifi-hooks.ts';
import { SCENE_COLOR_FORMAT, SCENE_DEPTH_FORMAT } from '../frame/targets.ts';
import shadowAtWgsl from '../shadows/shadow-at.wgsl?raw';
import { CYLINDER_MATH_WGSL } from '../wgsl/cylinder.ts';
import { OCTAHEDRAL_WGSL } from '../wgsl/octahedral.ts';
import { DigAtlasPool } from './atlas-pool.ts';
import diggingWgsl from './digging.wgsl?raw';
import { DigMesherScratch, meshDensityChunk } from './surface-nets.ts';
import {
  type DensityChunkView,
  DIG_FLAG,
  DIG_MAX_UPLOADS_PER_FRAME,
  DIG_UPLOAD_SLICE_MS,
  DIG_VERTEX_STRIDE_BYTES,
  type DigAtlasStats,
  type DigChunkMesh,
  type DigChunkSlot,
} from './types.ts';

export const flag = DIG_FLAG;
/** Runs immediately after `TerrainPass` (`200`) and ahead of trees (`220`). */
export const DIGGING_PASS_ORDER = PASS_ORDER.terrain + 5;

const PALETTE_SLOTS = 16;
const INSTANCE_FLOATS = 8;
const INSTANCE_BYTES = INSTANCE_FLOATS * 4;
const TRIPLANAR_WRAP_M = 256;
const DEFAULT_MAX_CHUNKS = 256;
const DEFAULT_MAX_VERTEX_BYTES = 8 * 1024 * 1024 - ((8 * 1024 * 1024) % DIG_VERTEX_STRIDE_BYTES);
const DEFAULT_MAX_INDEX_BYTES = 4 * 1024 * 1024;

export interface DiggingPassOptions {
  readonly maxChunks?: number;
  readonly maxVertexBytes?: number;
  readonly maxIndexBytes?: number;
  readonly maxUploadsPerFrame?: number;
  readonly uploadSliceMs?: number;
}

export interface DiggingPassStats {
  readonly residentChunks: number;
  readonly pendingUploads: number;
  readonly drawnChunks: number;
  readonly lastFrameUploads: number;
  readonly totalUploads: number;
  readonly droppedCapacity: number;
  readonly pool: DigAtlasStats | null;
}

type PendingEntry =
  | {
      readonly kind: 'mesh';
      readonly key: string;
      readonly origin: RingPos;
      readonly mesh: DigChunkMesh;
    }
  | {
      readonly kind: 'density';
      readonly key: string;
      readonly origin: RingPos;
      readonly chunk: DensityChunkView;
    };

interface ResidentMeta {
  readonly key: string;
  readonly ts0: number;
  readonly s: number;
  readonly u: number;
  readonly h: number;
  readonly modS: number;
  readonly modU: number;
  readonly modH: number;
}

interface DrawEntry {
  slot: DigChunkSlot;
  instanceIndex: number;
  distSq: number;
}

/** Builds the complete WGSL module combining frame uniforms, cylinder curvature, octahedral encoding and M1.5 hooks. */
export function buildDiggingShaderWgsl(): string {
  return [
    FRAME_UNIFORMS_WGSL,
    CYLINDER_MATH_WGSL,
    OCTAHEDRAL_WGSL,
    ambientAtWgsl,
    shadowAtWgsl,
    diggingWgsl,
  ].join('\n');
}

function buildMaterialPalette(): Float32Array<ArrayBuffer> {
  const data = new Float32Array(new ArrayBuffer(PALETTE_SLOTS * 4 * 4));
  // Neutral rock-grey fallback for any unpopulated material slot.
  for (let i = 0; i < PALETTE_SLOTS; i++) {
    const o = i * 4;
    data[o] = 0.28;
    data[o + 1] = 0.27;
    data[o + 2] = 0.25;
    data[o + 3] = 0.85;
  }
  for (const mat of contentMaterials) {
    if (mat.id < 0 || mat.id >= PALETTE_SLOTS) continue;
    const o = mat.id * 4;
    data[o] = mat.baseColorRGB[0];
    data[o + 1] = mat.baseColorRGB[1];
    data[o + 2] = mat.baseColorRGB[2];
    data[o + 3] = mat.roughness;
  }
  return data;
}

function wrapTriplanar(v: number): number {
  if (!Number.isFinite(v)) return 0;
  const wrapped = floorMod(v, TRIPLANAR_WRAP_M);
  return Number.isFinite(wrapped) ? wrapped : 0;
}

function cloneOrigin(origin: RingPos): ResidentMeta {
  const tileMod =
    Number.isInteger(origin.ts0) && TILE_BASE_M % TRIPLANAR_WRAP_M === 0
      ? 0
      : wrapTriplanar(origin.ts0 * TILE_BASE_M);
  return {
    key: '',
    ts0: origin.ts0,
    s: origin.s,
    u: origin.u,
    h: origin.h,
    modS: wrapTriplanar(tileMod + origin.s),
    modU: wrapTriplanar(origin.u),
    modH: wrapTriplanar(origin.h),
  };
}

function isFiniteOrigin(origin: RingPos): boolean {
  return (
    Number.isFinite(origin.ts0) &&
    Number.isFinite(origin.s) &&
    Number.isFinite(origin.u) &&
    Number.isFinite(origin.h)
  );
}

function distanceSqToCamera(origin: RingPos, ctx: FrameContext): number {
  const C = ctx.ring.circumferenceM;
  if (!(C > 0) || !Number.isFinite(C) || !isFiniteOrigin(origin)) {
    return Number.POSITIVE_INFINITY;
  }
  const ds = deltaPosS(ctx.view, origin, C);
  const du = origin.u - ctx.view.u;
  const dh = origin.h - ctx.view.h;
  const distSq = ds * ds + du * du + dh * dh;
  return Number.isFinite(distSq) ? distSq : Number.POSITIVE_INFINITY;
}

function safeDestroy(resource: { destroy(): void } | null): void {
  if (!resource) return;
  try {
    resource.destroy();
  } catch {
    // Ignore secondary GPU teardown errors (e.g., lost device).
  }
}

export class DiggingPass implements FrameHookPass {
  readonly name = 'digging';
  readonly order = DIGGING_PASS_ORDER;
  readonly prepassKind = 'opaque' as const;

  readonly #maxChunks: number;
  readonly #maxVertexBytes: number;
  readonly #maxIndexBytes: number;
  readonly #maxUploadsPerFrame: number;
  readonly #uploadSliceMs: number;

  #device: GPUDevice | null = null;
  #pool: DigAtlasPool | null = null;
  #paletteBuffer: GPUBuffer | null = null;
  #instanceBuffer: GPUBuffer | null = null;
  #bgl: GPUBindGroupLayout | null = null;
  #bindGroup: GPUBindGroup | null = null;
  #cachedFrameUniforms: GPUBuffer | null = null;
  #litGreaterPipeline: GPURenderPipeline | null = null;
  #litEqualPipeline: GPURenderPipeline | null = null;
  #debugGreaterPipeline: GPURenderPipeline | null = null;
  #debugEqualPipeline: GPURenderPipeline | null = null;
  #prepassPipeline: GPURenderPipeline | null = null;

  readonly #instanceData: Float32Array<ArrayBuffer>;
  readonly #remeshHist = obs.hist('digging.remesh.ms');
  readonly #scratch = new DigMesherScratch();
  readonly #pending = new Map<string, PendingEntry>();
  readonly #pendingKeys: string[] = [];
  readonly #pendingDist: number[] = [];
  readonly #resident = new Map<string, ResidentMeta>();
  readonly #draws: DrawEntry[] = [];
  #drawCount = 0;
  #preparedEncoder: GPUCommandEncoder | null = null;
  #preparedFrameSeq: number | undefined = undefined;
  #lastFrameUploads = 0;
  #totalUploads = 0;
  #droppedCapacity = 0;
  #debugSeamOverlay = false;
  #destroyed = false;
  #initToken = 0;

  readonly #colorAttachment: GPURenderPassColorAttachment = {
    view: undefined as unknown as GPUTextureView,
    loadOp: 'load',
    storeOp: 'store',
  };
  readonly #depthWriteAttachment: GPURenderPassDepthStencilAttachment = {
    view: undefined as unknown as GPUTextureView,
    depthLoadOp: 'load',
    depthStoreOp: 'store',
  };
  readonly #depthEqualAttachment: GPURenderPassDepthStencilAttachment = {
    view: undefined as unknown as GPUTextureView,
    depthReadOnly: true,
  };
  readonly #litWriteDesc: GPURenderPassDescriptor = {
    label: 'digging.lit',
    colorAttachments: [this.#colorAttachment],
    depthStencilAttachment: this.#depthWriteAttachment,
  };
  readonly #litEqualDesc: GPURenderPassDescriptor = {
    label: 'digging.litEqual',
    colorAttachments: [this.#colorAttachment],
    depthStencilAttachment: this.#depthEqualAttachment,
  };
  readonly #originScratch: RingPos = { ts0: 0, s: 0, u: 0, h: 0 };

  constructor(options: DiggingPassOptions = {}) {
    const rawMaxChunks = options.maxChunks ?? DEFAULT_MAX_CHUNKS;
    this.#maxChunks =
      Number.isInteger(rawMaxChunks) && rawMaxChunks > 0 ? rawMaxChunks : DEFAULT_MAX_CHUNKS;
    const rawVert = options.maxVertexBytes ?? DEFAULT_MAX_VERTEX_BYTES;
    this.#maxVertexBytes =
      Number.isInteger(rawVert) && rawVert > 0 && rawVert % DIG_VERTEX_STRIDE_BYTES === 0
        ? rawVert
        : DEFAULT_MAX_VERTEX_BYTES;
    const rawIdx = options.maxIndexBytes ?? DEFAULT_MAX_INDEX_BYTES;
    this.#maxIndexBytes =
      Number.isInteger(rawIdx) && rawIdx > 0 && rawIdx % 4 === 0 ? rawIdx : DEFAULT_MAX_INDEX_BYTES;
    const rawUploads = options.maxUploadsPerFrame ?? DIG_MAX_UPLOADS_PER_FRAME;
    this.#maxUploadsPerFrame =
      Number.isFinite(rawUploads) && rawUploads >= 1
        ? Math.floor(rawUploads)
        : DIG_MAX_UPLOADS_PER_FRAME;
    const rawSlice = options.uploadSliceMs ?? DIG_UPLOAD_SLICE_MS;
    this.#uploadSliceMs =
      Number.isFinite(rawSlice) && rawSlice >= 0 ? rawSlice : DIG_UPLOAD_SLICE_MS;
    this.#instanceData = new Float32Array(new ArrayBuffer(this.#maxChunks * INSTANCE_BYTES));
  }

  get stats(): DiggingPassStats {
    return {
      residentChunks: this.#resident.size,
      pendingUploads: this.#pending.size,
      drawnChunks: this.#drawCount,
      lastFrameUploads: this.#lastFrameUploads,
      totalUploads: this.#totalUploads,
      droppedCapacity: this.#droppedCapacity,
      pool: this.#pool ? this.#pool.stats() : null,
    };
  }

  /** Queues a pre-meshed edited chunk for bounded GPU upload (replaces any earlier queued entry for `key`). */
  enqueueChunk(key: string, origin: RingPos, mesh: DigChunkMesh): void {
    if (!isFiniteOrigin(origin)) return;
    this.#pending.set(key, {
      kind: 'mesh',
      key,
      origin: { ts0: origin.ts0, s: origin.s, u: origin.u, h: origin.h },
      mesh,
    });
  }

  /** Queues a padded density chunk to be meshed via Naive Surface Nets and uploaded inside the frame budget. */
  enqueueDensityChunk(key: string, origin: RingPos, chunk: DensityChunkView): void {
    if (!isFiniteOrigin(origin)) return;
    this.#pending.set(key, {
      kind: 'density',
      key,
      origin: { ts0: origin.ts0, s: origin.s, u: origin.u, h: origin.h },
      chunk,
    });
  }

  /** Removes a resident or queued edited chunk and immediately frees its atlas spans. */
  removeChunk(key: string): boolean {
    const hadPending = this.#pending.delete(key);
    const hadResident = this.#resident.delete(key);
    this.#pool?.remove(key);
    return hadPending || hadResident;
  }

  /** Enables or disables the workbench voxel/chunk-seam grid line overlay (no WebGPU polygonMode required). */
  setDebugSeamOverlay(enabled: boolean): void {
    this.#debugSeamOverlay = enabled;
  }

  /** Clears all resident and pending edited chunks without releasing GPU pool buffers. */
  clearChunks(): void {
    this.#pending.clear();
    this.#pendingKeys.length = 0;
    this.#pendingDist.length = 0;
    this.#resident.clear();
    this.#pool?.clear();
    this.#draws.length = 0;
    this.#drawCount = 0;
    this.#preparedEncoder = null;
    this.#preparedFrameSeq = undefined;
  }

  #releaseGpuResources(): void {
    this.#resident.clear();
    this.#draws.length = 0;
    this.#drawCount = 0;
    this.#preparedEncoder = null;
    this.#preparedFrameSeq = undefined;
    const pool = this.#pool;
    const paletteBuffer = this.#paletteBuffer;
    const instanceBuffer = this.#instanceBuffer;
    this.#pool = null;
    this.#paletteBuffer = null;
    this.#instanceBuffer = null;
    this.#bgl = null;
    this.#bindGroup = null;
    this.#cachedFrameUniforms = null;
    this.#litGreaterPipeline = null;
    this.#litEqualPipeline = null;
    this.#debugGreaterPipeline = null;
    this.#debugEqualPipeline = null;
    this.#prepassPipeline = null;
    this.#colorAttachment.view = undefined as unknown as GPUTextureView;
    this.#depthWriteAttachment.view = undefined as unknown as GPUTextureView;
    this.#depthEqualAttachment.view = undefined as unknown as GPUTextureView;
    this.#device = null;
    safeDestroy(pool);
    safeDestroy(paletteBuffer);
    safeDestroy(instanceBuffer);
  }

  async init(device: GPUDevice, _ring: RingSpec): Promise<void> {
    this.#releaseGpuResources();
    this.#destroyed = false;
    const token = ++this.#initToken;
    let pool: DigAtlasPool | null = null;
    let paletteBuffer: GPUBuffer | null = null;
    let instanceBuffer: GPUBuffer | null = null;
    try {
      const bgl = device.createBindGroupLayout({
        label: 'digging-bgl',
        entries: [
          {
            binding: 0,
            visibility: GPUShaderStage.VERTEX | GPUShaderStage.FRAGMENT,
            buffer: { type: 'uniform' },
          },
          { binding: 1, visibility: GPUShaderStage.VERTEX, buffer: { type: 'uniform' } },
          { binding: 2, visibility: GPUShaderStage.VERTEX, buffer: { type: 'read-only-storage' } },
        ],
      });
      const layout = device.createPipelineLayout({
        label: 'digging-layout',
        bindGroupLayouts: [bgl],
      });
      const module = device.createShaderModule({
        label: 'digging-shader',
        code: buildDiggingShaderWgsl(),
      });
      const vertexBuffers: GPUVertexBufferLayout[] = [
        {
          arrayStride: DIG_VERTEX_STRIDE_BYTES,
          stepMode: 'vertex',
          attributes: [
            { shaderLocation: 0, offset: 0, format: 'float32x3' },
            { shaderLocation: 1, offset: 12, format: 'snorm8x4' },
            { shaderLocation: 2, offset: 16, format: 'uint32' },
          ],
        },
      ];
      const primitive: GPUPrimitiveState = {
        topology: 'triangle-list',
        frontFace: 'cw',
        cullMode: 'back',
      };
      const compile = (desc: GPURenderPipelineDescriptor): Promise<GPURenderPipeline> =>
        typeof device.createRenderPipelineAsync === 'function'
          ? device.createRenderPipelineAsync(desc)
          : Promise.resolve(device.createRenderPipeline(desc));

      const [
        litGreaterPipeline,
        litEqualPipeline,
        debugGreaterPipeline,
        debugEqualPipeline,
        prepassPipeline,
      ] = await Promise.all([
        compile({
          label: 'digging-lit-greater',
          layout,
          vertex: { module, entryPoint: 'vs', buffers: vertexBuffers },
          fragment: { module, entryPoint: 'fs', targets: [{ format: SCENE_COLOR_FORMAT }] },
          primitive,
          depthStencil: {
            format: SCENE_DEPTH_FORMAT,
            depthWriteEnabled: true,
            depthCompare: 'greater',
          },
        }),
        compile({
          label: 'digging-lit-equal',
          layout,
          vertex: { module, entryPoint: 'vs', buffers: vertexBuffers },
          fragment: { module, entryPoint: 'fs', targets: [{ format: SCENE_COLOR_FORMAT }] },
          primitive,
          depthStencil: {
            format: SCENE_DEPTH_FORMAT,
            depthWriteEnabled: false,
            depthCompare: 'equal',
          },
        }),
        compile({
          label: 'digging-debug-greater',
          layout,
          vertex: { module, entryPoint: 'vs', buffers: vertexBuffers },
          fragment: { module, entryPoint: 'fsDebug', targets: [{ format: SCENE_COLOR_FORMAT }] },
          primitive,
          depthStencil: {
            format: SCENE_DEPTH_FORMAT,
            depthWriteEnabled: true,
            depthCompare: 'greater',
          },
        }),
        compile({
          label: 'digging-debug-equal',
          layout,
          vertex: { module, entryPoint: 'vs', buffers: vertexBuffers },
          fragment: { module, entryPoint: 'fsDebug', targets: [{ format: SCENE_COLOR_FORMAT }] },
          primitive,
          depthStencil: {
            format: SCENE_DEPTH_FORMAT,
            depthWriteEnabled: false,
            depthCompare: 'equal',
          },
        }),
        compile({
          label: 'digging-prepass',
          layout,
          vertex: { module, entryPoint: 'vsPrepass', buffers: vertexBuffers },
          fragment: {
            module,
            entryPoint: 'fsPrepass',
            targets: [
              { format: RENDER_TARGETS.normalRoughness.format },
              { format: RENDER_TARGETS.motion.format },
            ],
          },
          primitive,
          depthStencil: {
            format: SCENE_DEPTH_FORMAT,
            depthWriteEnabled: true,
            depthCompare: 'greater',
          },
        }),
      ]);

      // Abort before allocating the 12 MiB atlas pool if destroy() or a newer init() raced (#1487).
      if (this.#initToken !== token || this.#destroyed) return;

      pool = new DigAtlasPool(device, {
        maxVertexBytes: this.#maxVertexBytes,
        maxIndexBytes: this.#maxIndexBytes,
      });

      const palette = buildMaterialPalette();
      paletteBuffer = device.createBuffer({
        label: 'digging-material-palette',
        size: palette.byteLength,
        usage: GPUBufferUsage.UNIFORM | GPUBufferUsage.COPY_DST,
      });
      device.queue.writeBuffer(paletteBuffer, 0, palette);

      instanceBuffer = device.createBuffer({
        label: 'digging-chunk-instances',
        size: this.#instanceData.byteLength,
        usage: GPUBufferUsage.STORAGE | GPUBufferUsage.COPY_DST,
      });

      this.#device = device;
      this.#pool = pool;
      this.#paletteBuffer = paletteBuffer;
      this.#instanceBuffer = instanceBuffer;
      this.#bgl = bgl;
      this.#litGreaterPipeline = litGreaterPipeline;
      this.#litEqualPipeline = litEqualPipeline;
      this.#debugGreaterPipeline = debugGreaterPipeline;
      this.#debugEqualPipeline = debugEqualPipeline;
      this.#prepassPipeline = prepassPipeline;
      this.#cachedFrameUniforms = null;
      this.#bindGroup = null;
      this.#preparedEncoder = null;
      this.#preparedFrameSeq = undefined;
    } catch (err) {
      safeDestroy(pool);
      safeDestroy(paletteBuffer);
      safeDestroy(instanceBuffer);
      if (this.#initToken === token) {
        this.#releaseGpuResources();
      }
      throw err;
    }
  }

  setRing(_ring: RingSpec): void {
    this.clearChunks();
  }

  #ensureBindGroup(frameUniforms: GPUBuffer): GPUBindGroup | null {
    if (!this.#device || !this.#bgl || !this.#paletteBuffer || !this.#instanceBuffer) return null;
    if (this.#bindGroup && this.#cachedFrameUniforms === frameUniforms) return this.#bindGroup;
    const bindGroup = this.#device.createBindGroup({
      label: 'digging-bg',
      layout: this.#bgl,
      entries: [
        { binding: 0, resource: { buffer: frameUniforms } },
        { binding: 1, resource: { buffer: this.#paletteBuffer } },
        { binding: 2, resource: { buffer: this.#instanceBuffer } },
      ],
    });
    this.#bindGroup = bindGroup;
    this.#cachedFrameUniforms = frameUniforms;
    return bindGroup;
  }

  #drainUploads(ctx: FrameContext): void {
    this.#lastFrameUploads = 0;
    const pool = this.#pool;
    if (!pool || this.#pending.size === 0) return;

    // Collect pending keys + squared distance without sorting allocations.
    this.#pendingKeys.length = 0;
    this.#pendingDist.length = 0;
    for (const entry of this.#pending.values()) {
      this.#pendingKeys.push(entry.key);
      this.#pendingDist.push(distanceSqToCamera(entry.origin, ctx));
    }

    const count = Math.min(this.#maxUploadsPerFrame, this.#pendingKeys.length);
    const startMs = performance.now();

    for (let u = 0; u < count; u++) {
      if (u > 0 && this.#uploadSliceMs > 0 && performance.now() - startMs >= this.#uploadSliceMs) {
        break;
      }
      // Partial selection picks the nearest remaining dirty chunk in O(N) per upload.
      let bestIdx = u;
      let bestDist = this.#pendingDist[u] ?? Number.POSITIVE_INFINITY;
      for (let j = u + 1; j < this.#pendingKeys.length; j++) {
        const d = this.#pendingDist[j] ?? Number.POSITIVE_INFINITY;
        if (d < bestDist) {
          bestDist = d;
          bestIdx = j;
        }
      }
      const key = this.#pendingKeys[bestIdx];
      this.#pendingKeys[bestIdx] = this.#pendingKeys[u] ?? '';
      this.#pendingDist[bestIdx] = this.#pendingDist[u] ?? 0;
      if (!key) continue;

      const entry = this.#pending.get(key);
      this.#pending.delete(key);
      if (!entry) continue;

      if (!this.#resident.has(key) && this.#resident.size >= this.#maxChunks) {
        this.#droppedCapacity += 1;
        continue;
      }

      let mesh: DigChunkMesh;
      let res: ReturnType<DigAtlasPool['upsert']>;
      try {
        if (entry.kind === 'density') {
          const t0 = performance.now();
          mesh = meshDensityChunk(entry.chunk, this.#scratch);
          this.#remeshHist.add(performance.now() - t0);
        } else {
          mesh = entry.mesh;
        }
        res = pool.upsert(key, mesh);
      } catch {
        this.#droppedCapacity += 1;
        continue;
      }
      if (!res.ok) {
        this.#droppedCapacity += 1;
        continue;
      }
      if (res.slot === null) {
        this.#resident.delete(key);
      } else {
        const base = cloneOrigin(entry.origin);
        this.#resident.set(key, { ...base, key });
      }
      this.#lastFrameUploads += 1;
      this.#totalUploads += 1;
    }

    if (this.#lastFrameUploads > 0) {
      obs.count('digging.uploads', this.#lastFrameUploads);
    }
  }

  #prepareFrame(ctx: HifiFrameContext): void {
    const seq = ctx.frameSeq;
    if (this.#preparedEncoder === ctx.encoder && this.#preparedFrameSeq === seq) return;
    this.#preparedEncoder = ctx.encoder;
    this.#preparedFrameSeq = seq;

    this.#drainUploads(ctx);
    this.#drawCount = 0;
    const pool = this.#pool;
    const device = this.#device;
    const instanceBuffer = this.#instanceBuffer;
    if (!pool || !device || !instanceBuffer || this.#resident.size === 0) return;

    const C = ctx.ring.circumferenceM;
    const camU = ctx.view.u;
    if (!(C > 0) || !Number.isFinite(C) || !Number.isFinite(camU) || !Number.isFinite(ctx.view.h)) {
      return;
    }
    let cullActive = false;
    let fx = 0;
    let fy = 0;
    let fz = 0;
    let rx = 0;
    let ry = 0;
    let ux = 0;
    let uy = 0;
    let uz = 0;
    let f = 1;
    let fa = 1;
    let invNormX = 1;
    let invNormY = 1;
    const yaw = ctx.view.yaw;
    const pitch = ctx.view.pitch;
    const rawFov = ctx.view.fovRad;
    const fbW = ctx.width;
    const fbH = ctx.height;
    if (
      Number.isFinite(yaw) &&
      Number.isFinite(pitch) &&
      Number.isFinite(rawFov) &&
      Number.isFinite(fbW) &&
      Number.isFinite(fbH) &&
      fbW > 0 &&
      fbH > 0
    ) {
      cullActive = true;
      const cy = Math.cos(yaw);
      const sy = Math.sin(yaw);
      const cp = Math.cos(pitch);
      const sp = Math.sin(pitch);
      fx = cp * cy;
      fy = cp * sy;
      fz = sp;
      rx = -sy;
      ry = cy;
      ux = -sp * cy;
      uy = -sp * sy;
      uz = cp;
      const safeFov =
        rawFov > 0 && rawFov < Math.PI ? Math.min(Math.PI - 0.01, Math.max(0.01, rawFov)) : 1.2;
      f = 1 / Math.tan(safeFov * 0.5);
      fa = f / (fbW / fbH);
      invNormX = Math.hypot(fa, 1) * 1.02;
      invNormY = Math.hypot(f, 1) * 1.02;
    }

    const safeR =
      Number.isFinite(ctx.ring.radiusM) && ctx.ring.radiusM > 1000 ? ctx.ring.radiusM : 1000;
    let instanceIndex = 0;

    for (const meta of this.#resident.values()) {
      if (instanceIndex >= this.#maxChunks) break;
      const slot = pool.get(meta.key);
      if (!slot || slot.indexCount === 0) continue;
      this.#originScratch.ts0 = meta.ts0;
      this.#originScratch.s = meta.s;
      this.#originScratch.u = meta.u;
      this.#originScratch.h = meta.h;
      const ds = deltaPosS(ctx.view, this.#originScratch, C);
      const du = meta.u - camU;
      const dh = meta.h - ctx.view.h;
      const distSq = ds * ds + du * du + dh * dh;
      if (!Number.isFinite(ds) || !Number.isFinite(du) || !Number.isFinite(distSq)) continue;

      if (cullActive) {
        const b = slot.bounds;
        if (
          Number.isFinite(b.minS) &&
          Number.isFinite(b.maxS) &&
          Number.isFinite(b.minU) &&
          Number.isFinite(b.maxU) &&
          Number.isFinite(b.minH) &&
          Number.isFinite(b.maxH)
        ) {
          const hs = 0.5 * (b.maxS - b.minS);
          const hu = 0.5 * (b.maxU - b.minU);
          const hh = 0.5 * (b.maxH - b.minH);
          if (hs >= 0 && hu >= 0 && hh >= 0) {
            const cs = ds + 0.5 * (b.minS + b.maxS);
            const cu = du + 0.5 * (b.minU + b.maxU);
            const ch = dh + 0.5 * (b.minH + b.maxH);
            const curvPad = Math.min(16, (cs * cs) / (2 * safeR));
            const r = Math.hypot(hs, hu, hh) + curvPad + 1.0;
            const z = cs * fx + cu * fy + ch * fz;
            if (z + r < NEAR_M) continue;
            const x = cs * rx + cu * ry;
            if (Math.abs(x) * fa - z > r * invNormX) continue;
            const y = cs * ux + cu * uy + ch * uz;
            if (Math.abs(y) * f - z > r * invNormY) continue;
          }
        }
      }
      const o = instanceIndex * INSTANCE_FLOATS;
      this.#instanceData[o] = ds;
      this.#instanceData[o + 1] = du;
      this.#instanceData[o + 2] = meta.h;
      this.#instanceData[o + 3] = this.#debugSeamOverlay ? 1 : 0;
      this.#instanceData[o + 4] = meta.modS;
      this.#instanceData[o + 5] = meta.modU;
      this.#instanceData[o + 6] = meta.modH;
      this.#instanceData[o + 7] = 0;

      let draw = this.#draws[instanceIndex];
      if (!draw) {
        draw = { slot, instanceIndex, distSq };
        this.#draws[instanceIndex] = draw;
      } else {
        draw.slot = slot;
        draw.instanceIndex = instanceIndex;
        draw.distSq = distSq;
      }
      instanceIndex += 1;
    }

    // Insertion-sort draws front-to-back (zero allocation) to maximize hardware Early-Z rejection.
    for (let i = 1; i < instanceIndex; i++) {
      const cur = this.#draws[i];
      if (!cur) continue;
      let j = i - 1;
      while (j >= 0) {
        const prev = this.#draws[j];
        if (!prev || prev.distSq <= cur.distSq) break;
        this.#draws[j + 1] = prev;
        j -= 1;
      }
      this.#draws[j + 1] = cur;
    }

    this.#drawCount = instanceIndex;
    if (instanceIndex > 0) {
      device.queue.writeBuffer(
        instanceBuffer,
        0,
        this.#instanceData,
        0,
        instanceIndex * INSTANCE_FLOATS,
      );
    }
  }

  #recordDraws(pass: GPURenderPassEncoder, pipeline: GPURenderPipeline, bg: GPUBindGroup): void {
    const pool = this.#pool;
    if (!pool || this.#drawCount === 0) return;
    pass.setPipeline(pipeline);
    pass.setBindGroup(0, bg);
    pass.setVertexBuffer(0, pool.vertexBuffer);
    pass.setIndexBuffer(pool.indexBuffer, 'uint32');
    for (let i = 0; i < this.#drawCount; i++) {
      const d = this.#draws[i];
      if (!d) continue;
      const baseVertex = d.slot.vertexOffset / DIG_VERTEX_STRIDE_BYTES;
      const firstIndex = d.slot.indexOffset / 4;
      pass.drawIndexed(d.slot.indexCount, 1, firstIndex, baseVertex, d.instanceIndex);
    }
  }

  prepass(baseCtx: FrameContext, pass: GPURenderPassEncoder): void {
    if (this.#destroyed || !this.#prepassPipeline) return;
    const ctx = baseCtx as HifiFrameContext;
    this.#prepareFrame(ctx);
    if (this.#drawCount === 0) return;
    const bg = this.#ensureBindGroup(ctx.frameUniforms);
    if (!bg) return;
    this.#recordDraws(pass, this.#prepassPipeline, bg);
  }

  encode(baseCtx: FrameContext): void {
    if (this.#destroyed) return;
    const ctx = baseCtx as HifiFrameContext;
    this.#prepareFrame(ctx);
    if (this.#drawCount === 0) return;
    const useEqual = ctx.prepassRan === true;
    const pipeline = this.#debugSeamOverlay
      ? useEqual
        ? this.#debugEqualPipeline
        : this.#debugGreaterPipeline
      : useEqual
        ? this.#litEqualPipeline
        : this.#litGreaterPipeline;
    if (!pipeline) return;
    const bg = this.#ensureBindGroup(ctx.frameUniforms);
    if (!bg) return;

    const shared = ctx.sharedColorPass;
    if (useEqual && shared?.hasDepth) {
      const rawW =
        ctx.targets && Number.isFinite(ctx.targets.internalWidth) && ctx.targets.internalWidth >= 1
          ? ctx.targets.internalWidth
          : ctx.width;
      const rawH =
        ctx.targets &&
        Number.isFinite(ctx.targets.internalHeight) &&
        ctx.targets.internalHeight >= 1
          ? ctx.targets.internalHeight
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
      this.#recordDraws(shared.encoder, pipeline, bg);
      return;
    }

    let pass: GPURenderPassEncoder | null = null;
    try {
      this.#colorAttachment.view = ctx.colorView;
      if (useEqual) {
        this.#depthEqualAttachment.view = ctx.depthView;
      } else {
        this.#depthWriteAttachment.view = ctx.depthView;
      }
      pass = ctx.encoder.beginRenderPass(useEqual ? this.#litEqualDesc : this.#litWriteDesc);
      this.#recordDraws(pass, pipeline, bg);
    } finally {
      try {
        pass?.end();
      } finally {
        this.#colorAttachment.view = undefined as unknown as GPUTextureView;
        this.#depthEqualAttachment.view = undefined as unknown as GPUTextureView;
        this.#depthWriteAttachment.view = undefined as unknown as GPUTextureView;
      }
    }
  }

  destroy(): void {
    this.#initToken++;
    if (this.#destroyed) return;
    this.#destroyed = true;
    this.clearChunks();
    this.#releaseGpuResources();
  }
}

const createDiggingPass: RenderPassFactory = () => new DiggingPass();
export default createDiggingPass;
