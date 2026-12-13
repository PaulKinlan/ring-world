// Auto-discovered WebGPU render pass for M2 smooth edited terrain-volume chunks
// (`docs/tasks/m2-digging-mesh.md`, gated strictly behind `?flags=digging`).
// Participates in the M1.5 shared opaque prepass when active (`depthCompare: 'equal'` in the
// lit colour pass), anchors every chunk via float64 `deltaPosS` onto the exact inner cylinder,
// drains dirty chunk uploads within a per-frame count and wall-clock slice nearest camera first,
// and performs zero GPU work or allocations in steady-state frames with no resident chunks.
import { materials as contentMaterials } from '@arcward/content';
import {
  absS,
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
import {
  applySharedColorViewport,
  type FrameHookPass,
  type HifiFrameContext,
} from '../frame/hifi-hooks.ts';
import { SCENE_COLOR_FORMAT, SCENE_DEPTH_FORMAT } from '../frame/targets.ts';
import shadowAtWgsl from '../shadows/shadow-at.wgsl?raw';
import { windowBandPairCount } from '../sky/oneill.ts';
import { CYLINDER_MATH_WGSL } from '../wgsl/cylinder.ts';
import { OCTAHEDRAL_WGSL } from '../wgsl/octahedral.ts';
import { DigAtlasPool } from './atlas-pool.ts';
import diggingWgsl from './digging.wgsl?raw';
import { DigMesherScratch, meshDensityChunk } from './surface-nets.ts';
import {
  type DensityChunkView,
  DIG_FLAG,
  DIG_FOUNDATION_FLAG,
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
/** Hue-preserving HDR radiance ceiling matching `digging.wgsl` `DIGGING_HDR_CAP`. */
export const DIGGING_HDR_CAP = 8.0;

// Numeric WebGPU bitflags so pure Node tests run cleanly without DOM/WebGPU globals.
const SHADER_STAGE_VERTEX = 0x1;
const SHADER_STAGE_FRAGMENT = 0x2;
const BUFFER_USAGE_UNIFORM = 0x40;
const BUFFER_USAGE_STORAGE = 0x80;
const BUFFER_USAGE_COPY_DST = 0x8;
const ONEILL_WINDOW_SEAM_MARGIN = 0.015;

const PALETTE_SLOTS = 16;
const INSTANCE_FLOATS = 8;
const INSTANCE_BYTES = INSTANCE_FLOATS * 4;
const TRIPLANAR_WRAP_M = 256;
const DEFAULT_CHUNK_SPAN_M = 16;
const DEFAULT_MAX_CHUNKS = 256;
const DEFAULT_MAX_VERTEX_BYTES = 8 * 1024 * 1024 - ((8 * 1024 * 1024) % DIG_VERTEX_STRIDE_BYTES);
const DEFAULT_MAX_INDEX_BYTES = 4 * 1024 * 1024;

export interface DiggingPassOptions {
  readonly maxChunks?: number;
  readonly maxVertexBytes?: number;
  readonly maxIndexBytes?: number;
  readonly maxUploadsPerFrame?: number;
  readonly uploadSliceMs?: number;
  readonly reducedMotion?: boolean;
}

export interface DiggingPassStats {
  readonly residentChunks: number;
  readonly pendingUploads: number;
  readonly drawnChunks: number;
  readonly excludedOptionB: number;
  readonly lastFrameUploads: number;
  readonly lastUploadedBytes: number;
  readonly totalUploads: number;
  readonly droppedCapacity: number;
  readonly usingF16: boolean;
  readonly pool: DigAtlasStats | null;
}

/**
 * Reusable 3D cutout snapshot populated by `DiggingPass.collectActiveCutouts` for `TerrainPass`
 * so terrain cutouts remain synchronized with chunks actually meshed, uploaded, and drawn this frame.
 */
export interface DiggingActiveCutout {
  ts0: number;
  s: number;
  u: number;
  h: number;
  spanM: number;
  hasBounds: boolean;
  minS: number;
  maxS: number;
  minU: number;
  maxU: number;
  minH: number;
  maxH: number;
}

/**
 * Overflow-safe absolute along-ring arc coordinate wrapped into `[0, circ)`.
 * Avoids `ts0 * TILE_BASE_M` overflow to `Infinity` at extreme tile indices (`ts0 = 5 * 2 ** 1018`).
 */
export function wrapDiggingAbsS(pos: RingPos, circ: number): number {
  if (
    !(circ > 0) ||
    !Number.isFinite(circ) ||
    !Number.isFinite(pos.ts0) ||
    !Number.isFinite(pos.s)
  ) {
    return Number.NaN;
  }
  const tilesPerCirc = circ / TILE_BASE_M;
  if (Number.isFinite(tilesPerCirc) && tilesPerCirc > 0 && Number.isInteger(tilesPerCirc)) {
    const wrappedTiles = floorMod(pos.ts0, tilesPerCirc);
    const wrapped = floorMod(wrappedTiles * TILE_BASE_M + pos.s, circ);
    return Number.isFinite(wrapped) ? wrapped : Number.NaN;
  }
  const direct = absS(pos);
  if (Number.isFinite(direct)) {
    const wrapped = floorMod(direct, circ);
    return Number.isFinite(wrapped) ? wrapped : Number.NaN;
  }
  const reducedTiles = floorMod(pos.ts0, circ);
  const wrapped = floorMod(reducedTiles * TILE_BASE_M + pos.s, circ);
  return Number.isFinite(wrapped) ? wrapped : Number.NaN;
}

/**
 * Overflow-safe shortest signed along-ring delta `to - from` in `[-circ / 2, circ / 2]`.
 * Falls back to modular wrapped difference when `deltaPosS` overflows at extreme tile indices.
 */
export function safeDiggingDeltaS(from: RingPos, to: RingPos, circ: number): number {
  if (!(circ > 0) || !Number.isFinite(circ)) return Number.NaN;
  const direct = deltaPosS(from, to, circ);
  if (Number.isFinite(direct)) return direct;
  const a = wrapDiggingAbsS(from, circ);
  const b = wrapDiggingAbsS(to, circ);
  if (!Number.isFinite(a) || !Number.isFinite(b)) return Number.NaN;
  let d = b - a;
  const half = circ * 0.5;
  if (d > half) d -= circ;
  else if (d < -half) d += circ;
  return d;
}

/**
 * Resolves O'Neill Option B land/window pair count (`3` for `bands: 6`, `bands: 3`, or defaulted
 * `oneill-banded-v1` with omitted `bands`; `0` for Open Rings and solid Option A cylinders).
 */
export function diggingOneillBandPairCount(ring: RingSpec | null | undefined): number {
  if (ring?.ends !== 'caps') return 0;
  const direct = windowBandPairCount(ring);
  if (direct > 0) return direct;
  const normalizedGen =
    typeof ring.generator === 'string' ? ring.generator.trim().toLowerCase() : '';
  if (ring.bands === undefined && normalizedGen === 'oneill-banded-v1') return 3;
  return 0;
}

/**
 * Overflow-safe `wrapDiggingAbsS(pos, C)` + `floorMod` check returning true when an excavation
 * chunk position falls inside an O'Neill Option B transparent glass window strip (plus 1.5% seam margin).
 */
export function isDiggingPosInOneillWindow(
  ring: RingSpec | null | undefined,
  pos: RingPos | null | undefined,
): boolean {
  const pairs = diggingOneillBandPairCount(ring);
  if (pairs <= 0 || !ring || !pos) return false;
  const C = ring.circumferenceM;
  if (!(C > 0) || !Number.isFinite(C)) return false;
  const sWrapped = wrapDiggingAbsS(pos, C);
  if (!Number.isFinite(sWrapped)) return false;
  const sNorm = sWrapped / C;
  const p = floorMod(sNorm * pairs, 1);
  return (
    p >= 0.5 - ONEILL_WINDOW_SEAM_MARGIN ||
    p < ONEILL_WINDOW_SEAM_MARGIN ||
    p > 1 - ONEILL_WINDOW_SEAM_MARGIN
  );
}

type PendingEntry =
  | {
      readonly kind: 'mesh';
      readonly key: string;
      readonly origin: RingPos;
      readonly spanM: number;
      readonly mesh: DigChunkMesh;
    }
  | {
      readonly kind: 'density';
      readonly key: string;
      readonly origin: RingPos;
      readonly spanM: number;
      readonly chunk: DensityChunkView;
    };

interface ResidentMeta {
  readonly key: string;
  readonly ts0: number;
  readonly s: number;
  readonly u: number;
  readonly h: number;
  readonly spanM: number;
  readonly modS: number;
  readonly modU: number;
  readonly modH: number;
  readonly hasFoundation: boolean;
  readonly hasRock: boolean;
}

interface AllAirMeta {
  readonly key: string;
  readonly ts0: number;
  readonly s: number;
  readonly u: number;
  readonly h: number;
  readonly spanM: number;
}

interface DrawEntry {
  slot: DigChunkSlot;
  meta: ResidentMeta;
  instanceIndex: number;
  distSq: number;
}

const LIT_SPEC_COUNT = 32;
const PREPASS_SPEC_COUNT = 8;
// Matches WGSL override defaults: DIG_HAS_FOUNDATION=true, DIG_HAS_ROCK=true, DIG_DETAIL_TIER=2, DIG_LARGE_RING=false.
const DEFAULT_LIT_SPEC_KEY = 1 | 2 | (2 << 2);
const DEFAULT_PREPASS_SPEC_KEY = 1 | 2;

function encodeLitSpecKey(
  hasFoundation: boolean,
  hasRock: boolean,
  detailTier: number,
  largeRing: boolean,
): number {
  return (
    (hasFoundation ? 1 : 0) | (hasRock ? 2 : 0) | ((detailTier & 3) << 2) | (largeRing ? 16 : 0)
  );
}

function encodePrepassSpecKey(
  hasFoundation: boolean,
  hasRock: boolean,
  largeRing: boolean,
): number {
  return (hasFoundation ? 1 : 0) | (hasRock ? 2 : 0) | (largeRing ? 4 : 0);
}

function classifyChunkMaterials(materials: Uint8Array): {
  hasFoundation: boolean;
  hasRock: boolean;
} {
  let hasFoundation = false;
  let hasRock = false;
  for (let i = 0; i < materials.length; i++) {
    const m = materials[i];
    if (m === undefined) continue;
    if ((m & DIG_FOUNDATION_FLAG) !== 0) {
      hasFoundation = true;
    } else {
      hasRock = true;
    }
    if (hasFoundation && hasRock) break;
  }
  return { hasFoundation, hasRock };
}

/** Builds the complete WGSL module combining frame uniforms, cylinder curvature, octahedral encoding and M1.5 hooks. */
export function buildDiggingShaderWgsl(useF16 = false): string {
  const mainWgsl = useF16 ? diggingWgsl.replace('alias hf = f32;', 'alias hf = f16;') : diggingWgsl;
  const body = [
    FRAME_UNIFORMS_WGSL,
    CYLINDER_MATH_WGSL,
    OCTAHEDRAL_WGSL,
    ambientAtWgsl,
    shadowAtWgsl,
    mainWgsl,
  ].join('\n');
  return useF16 ? `enable f16;\n${body}` : body;
}

/** Composed `f32` WGSL source for `DiggingPass`. */
export const DIGGING_SHADER_WGSL = buildDiggingShaderWgsl(false);
/** Composed `shader-f16` WGSL source for `DiggingPass`. */
export const DIGGING_SHADER_F16_WGSL = buildDiggingShaderWgsl(true);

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

function cloneOrigin(origin: RingPos): Omit<ResidentMeta, 'spanM' | 'hasFoundation' | 'hasRock'> {
  const tilesPerWrap = TRIPLANAR_WRAP_M / TILE_BASE_M;
  const tileMod =
    Number.isFinite(origin.ts0) && Number.isInteger(tilesPerWrap) && tilesPerWrap > 0
      ? wrapTriplanar(floorMod(origin.ts0, tilesPerWrap) * TILE_BASE_M)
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
  const ds = safeDiggingDeltaS(ctx.view, origin, C);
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
  #pipelineLayout: GPUPipelineLayout | null = null;
  #module: GPUShaderModule | null = null;
  #vertexBuffers: GPUVertexBufferLayout[] | null = null;
  #primitive: GPUPrimitiveState | null = null;
  #supportsAsyncPipeline = false;
  #bindGroup: GPUBindGroup | null = null;
  #cachedFrameUniforms: GPUBuffer | null = null;
  #litGreaterPipeline: GPURenderPipeline | null = null;
  #litEqualPipeline: GPURenderPipeline | null = null;
  #debugGreaterPipeline: GPURenderPipeline | null = null;
  #debugEqualPipeline: GPURenderPipeline | null = null;
  #prepassPipeline: GPURenderPipeline | null = null;
  readonly #litGreaterSpecs: (GPURenderPipeline | null)[] = new Array(LIT_SPEC_COUNT).fill(null);
  readonly #litEqualSpecs: (GPURenderPipeline | null)[] = new Array(LIT_SPEC_COUNT).fill(null);
  readonly #prepassSpecs: (GPURenderPipeline | null)[] = new Array(PREPASS_SPEC_COUNT).fill(null);
  readonly #litGreaterPending = new Uint8Array(LIT_SPEC_COUNT);
  readonly #litEqualPending = new Uint8Array(LIT_SPEC_COUNT);
  readonly #prepassPending = new Uint8Array(PREPASS_SPEC_COUNT);
  readonly #pendingSpecPromises = new Set<Promise<void>>();
  #destroyWaiter: Promise<void> | null = null;
  #resolveDestroyWaiter: (() => void) | null = null;
  #activeSpecKey = DEFAULT_LIT_SPEC_KEY;
  #activePrepassKey = DEFAULT_PREPASS_SPEC_KEY;

  readonly #instanceData: Float32Array<ArrayBuffer>;
  readonly #instanceWords: Uint32Array;
  readonly #uploadedInstanceWords: Uint32Array;
  #uploadedInstanceWordCount = -1;
  #lastUploadedBytes = 0;
  readonly #remeshHist = obs.hist('digging.remesh.ms');
  readonly #scratch = new DigMesherScratch();
  readonly #pending = new Map<string, PendingEntry>();
  readonly #pendingKeys: string[] = [];
  readonly #pendingDist: number[] = [];
  readonly #resident = new Map<string, ResidentMeta>();
  readonly #allAirChunks = new Map<string, AllAirMeta>();
  readonly #draws: DrawEntry[] = [];
  #drawCount = 0;
  #excludedOptionB = 0;
  #usingF16 = false;
  #reducedMotion = false;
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
    this.#reducedMotion = options.reducedMotion === true;
    this.#instanceData = new Float32Array(new ArrayBuffer(this.#maxChunks * INSTANCE_BYTES));
    this.#instanceWords = new Uint32Array(
      this.#instanceData.buffer,
      this.#instanceData.byteOffset,
      this.#instanceData.length,
    );
    this.#uploadedInstanceWords = new Uint32Array(this.#instanceData.length);
  }

  /** Whether the active GPU shader compiled with hardware `shader-f16`. */
  get usingF16(): boolean {
    return this.#usingF16;
  }

  /** Number of in-flight async specialized pipeline compilations. */
  get pendingSpecializedPipelineCount(): number {
    return this.#pendingSpecPromises.size;
  }

  /** Pass-level `prefers-reduced-motion` toggle (excavation geometry is static & bit-exact frozen). */
  get reducedMotion(): boolean {
    return this.#reducedMotion;
  }

  /** Updates pass-level `prefers-reduced-motion` state. */
  setReducedMotion(enabled: boolean): void {
    this.#reducedMotion = enabled === true;
  }

  /** Waits for any in-flight specialized prepass/lit pipeline compilations to settle cleanly. */
  async waitForPendingPipelines(): Promise<void> {
    const token = this.#initToken;
    while (this.#pendingSpecPromises.size > 0 && token === this.#initToken) {
      if (!this.#destroyWaiter) {
        this.#destroyWaiter = new Promise<void>((resolve) => {
          this.#resolveDestroyWaiter = resolve;
        });
      }
      await Promise.race([Promise.all([...this.#pendingSpecPromises]), this.#destroyWaiter]);
    }
  }

  get stats(): DiggingPassStats {
    return {
      residentChunks: this.#resident.size,
      pendingUploads: this.#pending.size,
      drawnChunks: this.#drawCount,
      excludedOptionB: this.#excludedOptionB,
      lastFrameUploads: this.#lastFrameUploads,
      lastUploadedBytes: this.#lastUploadedBytes,
      totalUploads: this.#totalUploads,
      droppedCapacity: this.#droppedCapacity,
      usingF16: this.#usingF16,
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
      spanM: DEFAULT_CHUNK_SPAN_M,
      mesh,
    });
  }

  /** Queues a padded density chunk to be meshed via Naive Surface Nets and uploaded inside the frame budget. */
  enqueueDensityChunk(key: string, origin: RingPos, chunk: DensityChunkView): void {
    if (!isFiniteOrigin(origin)) return;
    const pad = chunk.pad ?? 1;
    const voxelSizeM = chunk.voxelSizeM ?? 1;
    const rawSpan = (chunk.size - 2 * pad) * voxelSizeM;
    const spanM = Number.isFinite(rawSpan) && rawSpan > 0 ? rawSpan : DEFAULT_CHUNK_SPAN_M;
    this.#pending.set(key, {
      kind: 'density',
      key,
      origin: { ts0: origin.ts0, s: origin.s, u: origin.u, h: origin.h },
      spanM,
      chunk,
    });
  }

  /** Removes a resident or queued edited chunk and immediately frees its atlas spans. */
  removeChunk(key: string): boolean {
    const hadPending = this.#pending.delete(key);
    const hadResident = this.#resident.delete(key);
    const hadAir = this.#allAirChunks.delete(key);
    this.#pool?.remove(key);
    return hadPending || hadResident || hadAir;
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
    this.#allAirChunks.clear();
    this.#pool?.clear();
    this.#draws.length = 0;
    this.#drawCount = 0;
    this.#excludedOptionB = 0;
    this.#lastUploadedBytes = 0;
    this.#uploadedInstanceWordCount = -1;
    this.#preparedEncoder = null;
    this.#preparedFrameSeq = undefined;
  }

  #releaseGpuResources(): void {
    this.#resident.clear();
    this.#allAirChunks.clear();
    this.#draws.length = 0;
    this.#drawCount = 0;
    this.#excludedOptionB = 0;
    this.#lastUploadedBytes = 0;
    this.#uploadedInstanceWordCount = -1;
    this.#usingF16 = false;
    this.#preparedEncoder = null;
    this.#preparedFrameSeq = undefined;
    const pool = this.#pool;
    const paletteBuffer = this.#paletteBuffer;
    const instanceBuffer = this.#instanceBuffer;
    this.#pool = null;
    this.#paletteBuffer = null;
    this.#instanceBuffer = null;
    this.#bgl = null;
    this.#pipelineLayout = null;
    this.#module = null;
    this.#vertexBuffers = null;
    this.#primitive = null;
    this.#supportsAsyncPipeline = false;
    this.#bindGroup = null;
    this.#cachedFrameUniforms = null;
    this.#litGreaterPipeline = null;
    this.#litEqualPipeline = null;
    this.#debugGreaterPipeline = null;
    this.#debugEqualPipeline = null;
    this.#prepassPipeline = null;
    this.#litGreaterSpecs.fill(null);
    this.#litEqualSpecs.fill(null);
    this.#prepassSpecs.fill(null);
    this.#litGreaterPending.fill(0);
    this.#litEqualPending.fill(0);
    this.#prepassPending.fill(0);
    this.#pendingSpecPromises.clear();
    this.#resolveDestroyWaiter?.();
    this.#resolveDestroyWaiter = null;
    this.#destroyWaiter = null;
    this.#activeSpecKey = DEFAULT_LIT_SPEC_KEY;
    this.#activePrepassKey = DEFAULT_PREPASS_SPEC_KEY;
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
            visibility: SHADER_STAGE_VERTEX | SHADER_STAGE_FRAGMENT,
            buffer: { type: 'uniform' },
          },
          { binding: 1, visibility: SHADER_STAGE_VERTEX, buffer: { type: 'uniform' } },
          { binding: 2, visibility: SHADER_STAGE_VERTEX, buffer: { type: 'read-only-storage' } },
        ],
      });
      const layout = device.createPipelineLayout({
        label: 'digging-layout',
        bindGroupLayouts: [bgl],
      });
      const wantsF16 =
        typeof device.features?.has === 'function' && device.features.has('shader-f16');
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

      const compileAll = async (f16: boolean) => {
        const nextModule = device.createShaderModule({
          label: f16 ? 'digging-shader-f16' : 'digging-shader',
          code: f16 ? DIGGING_SHADER_F16_WGSL : DIGGING_SHADER_WGSL,
        });
        const pipelines = await Promise.all([
          compile({
            label: 'digging-lit-greater',
            layout,
            vertex: { module: nextModule, entryPoint: 'vs', buffers: vertexBuffers },
            fragment: {
              module: nextModule,
              entryPoint: 'fs',
              targets: [{ format: SCENE_COLOR_FORMAT }],
            },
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
            vertex: { module: nextModule, entryPoint: 'vs', buffers: vertexBuffers },
            fragment: {
              module: nextModule,
              entryPoint: 'fs',
              targets: [{ format: SCENE_COLOR_FORMAT }],
            },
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
            vertex: { module: nextModule, entryPoint: 'vs', buffers: vertexBuffers },
            fragment: {
              module: nextModule,
              entryPoint: 'fsDebug',
              targets: [{ format: SCENE_COLOR_FORMAT }],
            },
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
            vertex: { module: nextModule, entryPoint: 'vs', buffers: vertexBuffers },
            fragment: {
              module: nextModule,
              entryPoint: 'fsDebug',
              targets: [{ format: SCENE_COLOR_FORMAT }],
            },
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
            vertex: { module: nextModule, entryPoint: 'vsPrepass', buffers: vertexBuffers },
            fragment: {
              module: nextModule,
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
        return { module: nextModule, pipelines };
      };

      let useF16 = wantsF16;
      let compiled: Awaited<ReturnType<typeof compileAll>>;
      try {
        compiled = await compileAll(wantsF16);
      } catch (err) {
        if (!wantsF16 || this.#initToken !== token || this.#destroyed) {
          throw err;
        }
        useF16 = false;
        compiled = await compileAll(false);
      }
      const { module } = compiled;
      const [
        litGreaterPipeline,
        litEqualPipeline,
        debugGreaterPipeline,
        debugEqualPipeline,
        prepassPipeline,
      ] = compiled.pipelines;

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
        usage: BUFFER_USAGE_UNIFORM | BUFFER_USAGE_COPY_DST,
      });
      device.queue.writeBuffer(paletteBuffer, 0, palette);

      instanceBuffer = device.createBuffer({
        label: 'digging-chunk-instances',
        size: this.#instanceData.byteLength,
        usage: BUFFER_USAGE_STORAGE | BUFFER_USAGE_COPY_DST,
      });

      this.#device = device;
      this.#usingF16 = useF16;
      this.#pool = pool;
      this.#paletteBuffer = paletteBuffer;
      this.#instanceBuffer = instanceBuffer;
      this.#bgl = bgl;
      this.#pipelineLayout = layout;
      this.#module = module;
      this.#vertexBuffers = vertexBuffers;
      this.#primitive = primitive;
      this.#supportsAsyncPipeline = typeof device.createRenderPipelineAsync === 'function';
      this.#litGreaterPipeline = litGreaterPipeline;
      this.#litEqualPipeline = litEqualPipeline;
      this.#debugGreaterPipeline = debugGreaterPipeline;
      this.#debugEqualPipeline = debugEqualPipeline;
      this.#prepassPipeline = prepassPipeline;
      this.#litGreaterSpecs[DEFAULT_LIT_SPEC_KEY] = litGreaterPipeline;
      this.#litEqualSpecs[DEFAULT_LIT_SPEC_KEY] = litEqualPipeline;
      this.#prepassSpecs[DEFAULT_PREPASS_SPEC_KEY] = prepassPipeline;
      this.#activeSpecKey = DEFAULT_LIT_SPEC_KEY;
      this.#activePrepassKey = DEFAULT_PREPASS_SPEC_KEY;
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
        if (entry.kind === 'density') {
          const sign = entry.chunk.positiveIsSolid === false ? -1 : 1;
          const isAllAir = entry.chunk.sdf.length > 0 && (entry.chunk.sdf[0] ?? 0) * sign < 0;
          if (isAllAir) {
            this.#allAirChunks.set(key, {
              key,
              ts0: entry.origin.ts0,
              s: entry.origin.s,
              u: entry.origin.u,
              h: entry.origin.h,
              spanM: entry.spanM,
            });
          } else {
            this.#allAirChunks.delete(key);
          }
        } else {
          this.#allAirChunks.delete(key);
        }
      } else {
        this.#allAirChunks.delete(key);
        const base = cloneOrigin(entry.origin);
        const { hasFoundation, hasRock } = classifyChunkMaterials(mesh.materials);
        this.#resident.set(key, { ...base, key, spanM: entry.spanM, hasFoundation, hasRock });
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
    this.#lastUploadedBytes = 0;

    this.#drainUploads(ctx);
    this.#drawCount = 0;
    this.#excludedOptionB = 0;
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
    const hasOptionBWindows = diggingOneillBandPairCount(ctx.ring) > 0;
    let instanceIndex = 0;
    let anyFoundation = false;
    let anyRock = false;
    let minDrawDist = Number.POSITIVE_INFINITY;
    let maxDrawS = 0;

    for (const meta of this.#resident.values()) {
      if (instanceIndex >= this.#maxChunks) break;
      const slot = pool.get(meta.key);
      if (!slot || slot.indexCount === 0) continue;
      this.#originScratch.ts0 = meta.ts0;
      this.#originScratch.s = meta.s;
      this.#originScratch.u = meta.u;
      this.#originScratch.h = meta.h;
      if (hasOptionBWindows) {
        const bOpt = slot.bounds;
        const centerOffsetS =
          Number.isFinite(bOpt.minS) && Number.isFinite(bOpt.maxS)
            ? 0.5 * (bOpt.minS + bOpt.maxS)
            : 0;
        this.#originScratch.s = meta.s + centerOffsetS;
        const inWindow = isDiggingPosInOneillWindow(ctx.ring, this.#originScratch);
        this.#originScratch.s = meta.s;
        if (inWindow) {
          this.#excludedOptionB += 1;
          continue;
        }
      }
      const ds = safeDiggingDeltaS(ctx.view, this.#originScratch, C);
      const du = meta.u - camU;
      const dh = meta.h - ctx.view.h;
      const distSq = ds * ds + du * du + dh * dh;
      if (!Number.isFinite(ds) || !Number.isFinite(du) || !Number.isFinite(distSq)) continue;

      let minDistM = 0;
      let maxS = Math.abs(ds) + 32;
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
          const midH = meta.h + 0.5 * (b.minH + b.maxH);
          const curvPad =
            Math.min(32, (cs * cs) / (2 * safeR)) +
            Math.min(32, (Math.abs(midH) * Math.abs(cs)) / safeR);
          const r = Math.hypot(hs, hu, hh) + curvPad + 2.0;
          if (cullActive) {
            const z = cs * fx + cu * fy + ch * fz;
            if (z + r < NEAR_M) continue;
            const x = cs * rx + cu * ry;
            if (Math.abs(x) * fa - z > r * invNormX) continue;
            const y = cs * ux + cu * uy + ch * uz;
            if (Math.abs(y) * f - z > r * invNormY) continue;
          }
          const boundMaxS = Math.abs(cs) + hs;
          const distSag = Math.min(safeR * 0.5, (boundMaxS * boundMaxS) / (2 * safeR));
          const exactMinR = Math.hypot(hs, hu, hh) + distSag + 1.0;
          const centerDist = Math.hypot(cs, cu, ch);
          minDistM = centerDist > exactMinR ? centerDist - exactMinR : 0;
          maxS = boundMaxS;
        }
      } else if (cullActive) {
        // Unbounded fallback skips distance-based detail downgrade below.
        minDistM = 0;
      }
      if (meta.hasFoundation) anyFoundation = true;
      if (meta.hasRock) anyRock = true;
      if (minDistM < minDrawDist) minDrawDist = minDistM;
      if (maxS > maxDrawS) maxDrawS = maxS;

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
        draw = { slot, meta, instanceIndex, distSq };
        this.#draws[instanceIndex] = draw;
      } else {
        draw.slot = slot;
        draw.meta = meta;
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
      const hasFoundation = anyFoundation;
      const hasRock = anyRock || !anyFoundation;
      const detailTier = minDrawDist >= 68 ? 0 : minDrawDist >= 44 ? 1 : 2;
      // Stay strictly inside `sincSafe`'s Taylor branch (`|theta| < 0.01`) so `vsPrepass` and
      // `vs` always produce bit-identical clip depth across async specialization (`depthCompare: 'equal'`).
      const largeRing = safeR >= 50_000 && maxDrawS < safeR * 0.009;
      this.#activeSpecKey = encodeLitSpecKey(hasFoundation, hasRock, detailTier, largeRing);
      this.#activePrepassKey = encodePrepassSpecKey(hasFoundation, hasRock, largeRing);
      const wordCount = instanceIndex * INSTANCE_FLOATS;
      let instanceDirty = this.#uploadedInstanceWordCount !== wordCount;
      if (!instanceDirty) {
        for (let i = 0; i < wordCount; i++) {
          if (this.#instanceWords[i] !== this.#uploadedInstanceWords[i]) {
            instanceDirty = true;
            break;
          }
        }
      }
      if (instanceDirty) {
        device.queue.writeBuffer(instanceBuffer, 0, this.#instanceData, 0, wordCount);
        this.#uploadedInstanceWords.set(this.#instanceWords.subarray(0, wordCount));
        this.#uploadedInstanceWordCount = wordCount;
        this.#lastUploadedBytes = wordCount * 4;
      }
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

  #selectPrepassPipeline(): GPURenderPipeline | null {
    const key = this.#activePrepassKey;
    const cached = this.#prepassSpecs[key];
    if (cached) return cached;
    const fallback = this.#prepassPipeline;
    if (
      !this.#prepassPending[key] &&
      this.#supportsAsyncPipeline &&
      this.#device &&
      this.#module &&
      this.#pipelineLayout &&
      this.#vertexBuffers &&
      this.#primitive
    ) {
      this.#prepassPending[key] = 1;
      const hasFoundation = (key & 1) !== 0 ? 1 : 0;
      const hasRock = (key & 2) !== 0 ? 1 : 0;
      const largeRing = (key & 4) !== 0 ? 1 : 0;
      const token = this.#initToken;
      const specPromise: Promise<void> = this.#device
        .createRenderPipelineAsync({
          label: `digging-prepass-s${key}`,
          layout: this.#pipelineLayout,
          vertex: {
            module: this.#module,
            entryPoint: 'vsPrepass',
            buffers: this.#vertexBuffers,
            constants: { DIG_LARGE_RING: largeRing },
          },
          fragment: {
            module: this.#module,
            entryPoint: 'fsPrepass',
            targets: [
              { format: RENDER_TARGETS.normalRoughness.format },
              { format: RENDER_TARGETS.motion.format },
            ],
            constants: {
              DIG_HAS_FOUNDATION: hasFoundation,
              DIG_HAS_ROCK: hasRock,
            },
          },
          primitive: this.#primitive,
          depthStencil: {
            format: SCENE_DEPTH_FORMAT,
            depthWriteEnabled: true,
            depthCompare: 'greater',
          },
        })
        .then(
          (pipeline) => {
            this.#pendingSpecPromises.delete(specPromise);
            if (!this.#destroyed && this.#initToken === token) {
              this.#prepassSpecs[key] = pipeline;
            }
          },
          () => {
            this.#pendingSpecPromises.delete(specPromise);
            // Retain pending mark for this init generation so a rejected specialization does not retry every frame.
          },
        );
      this.#pendingSpecPromises.add(specPromise);
    }
    return fallback;
  }

  #selectLitPipeline(useEqual: boolean): GPURenderPipeline | null {
    if (this.#debugSeamOverlay) {
      return useEqual ? this.#debugEqualPipeline : this.#debugGreaterPipeline;
    }
    const key = this.#activeSpecKey;
    const specs = useEqual ? this.#litEqualSpecs : this.#litGreaterSpecs;
    const cached = specs[key];
    if (cached) return cached;
    const fallback = useEqual ? this.#litEqualPipeline : this.#litGreaterPipeline;
    const pending = useEqual ? this.#litEqualPending : this.#litGreaterPending;
    if (
      !pending[key] &&
      this.#supportsAsyncPipeline &&
      this.#device &&
      this.#module &&
      this.#pipelineLayout &&
      this.#vertexBuffers &&
      this.#primitive
    ) {
      pending[key] = 1;
      const hasFoundation = (key & 1) !== 0 ? 1 : 0;
      const hasRock = (key & 2) !== 0 ? 1 : 0;
      const detailTier = (key >> 2) & 3;
      const largeRing = (key & 16) !== 0 ? 1 : 0;
      const token = this.#initToken;
      const specPromise: Promise<void> = this.#device
        .createRenderPipelineAsync({
          label: useEqual ? `digging-lit-equal-s${key}` : `digging-lit-greater-s${key}`,
          layout: this.#pipelineLayout,
          vertex: {
            module: this.#module,
            entryPoint: 'vs',
            buffers: this.#vertexBuffers,
            constants: { DIG_LARGE_RING: largeRing },
          },
          fragment: {
            module: this.#module,
            entryPoint: 'fs',
            targets: [{ format: SCENE_COLOR_FORMAT }],
            constants: {
              DIG_HAS_FOUNDATION: hasFoundation,
              DIG_HAS_ROCK: hasRock,
              DIG_DETAIL_TIER: detailTier,
            },
          },
          primitive: this.#primitive,
          depthStencil: {
            format: SCENE_DEPTH_FORMAT,
            depthWriteEnabled: !useEqual,
            depthCompare: useEqual ? 'equal' : 'greater',
          },
        })
        .then(
          (pipeline) => {
            this.#pendingSpecPromises.delete(specPromise);
            if (!this.#destroyed && this.#initToken === token) {
              specs[key] = pipeline;
            }
          },
          () => {
            this.#pendingSpecPromises.delete(specPromise);
            // Retain pending mark for this init generation so a rejected specialization does not retry every frame.
          },
        );
      this.#pendingSpecPromises.add(specPromise);
    }
    return fallback;
  }

  /**
   * Populates `out` (reusing existing entries for zero steady-state allocation) with every 3D
   * chunk box that `DiggingPass` has meshed, uploaded, and kept visible for `ctx` this frame
   * (plus any all-air excavated chunks sitting above a drawn floor chunk in the same column).
   * Guarantees `TerrainPass` never discards terrain for pending, 0-triangle solid, Option B,
   * capacity-dropped, or culled chunks.
   */
  collectActiveCutouts(baseCtx: FrameContext, out: DiggingActiveCutout[]): number {
    const ctx = baseCtx as HifiFrameContext | null | undefined;
    if (
      this.#destroyed ||
      !ctx ||
      !ctx.encoder ||
      !ctx.ring ||
      !ctx.view ||
      !this.#device ||
      !this.#pool ||
      !this.#instanceBuffer
    ) {
      return 0;
    }
    this.#prepareFrame(ctx);
    const drawnCount = this.#drawCount;
    if (drawnCount === 0) return 0;

    let count = 0;
    for (let i = 0; i < drawnCount; i++) {
      const d = this.#draws[i];
      if (!d) continue;
      const meta = d.meta;
      const b = d.slot.bounds;
      const hasBounds =
        Number.isFinite(b.minS) &&
        Number.isFinite(b.maxS) &&
        Number.isFinite(b.minU) &&
        Number.isFinite(b.maxU) &&
        Number.isFinite(b.minH) &&
        Number.isFinite(b.maxH) &&
        b.maxS > b.minS &&
        b.maxU > b.minU;
      let dst = out[count];
      if (!dst) {
        dst = {
          ts0: meta.ts0,
          s: meta.s,
          u: meta.u,
          h: meta.h,
          spanM: meta.spanM,
          hasBounds,
          minS: hasBounds ? b.minS : 0,
          maxS: hasBounds ? b.maxS : 0,
          minU: hasBounds ? b.minU : 0,
          maxU: hasBounds ? b.maxU : 0,
          minH: hasBounds ? b.minH : 0,
          maxH: hasBounds ? b.maxH : 0,
        };
        out[count] = dst;
      } else {
        dst.ts0 = meta.ts0;
        dst.s = meta.s;
        dst.u = meta.u;
        dst.h = meta.h;
        dst.spanM = meta.spanM;
        dst.hasBounds = hasBounds;
        dst.minS = hasBounds ? b.minS : 0;
        dst.maxS = hasBounds ? b.maxS : 0;
        dst.minU = hasBounds ? b.minU : 0;
        dst.maxU = hasBounds ? b.maxU : 0;
        dst.minH = hasBounds ? b.minH : 0;
        dst.maxH = hasBounds ? b.maxH : 0;
      }
      count += 1;
    }

    if (this.#allAirChunks.size > 0) {
      const C = ctx.ring.circumferenceM;
      const hasOptionBWindows = diggingOneillBandPairCount(ctx.ring) > 0;
      const baseDrawn = count;
      for (const air of this.#allAirChunks.values()) {
        let hasFloorBelow = false;
        for (let j = 0; j < baseDrawn; j++) {
          const floor = out[j] as DiggingActiveCutout;
          if (
            floor.h < air.h - 1e-3 &&
            Math.abs(floor.u - air.u) <= 1e-3 &&
            Math.abs(floor.spanM - air.spanM) <= 1e-3
          ) {
            this.#originScratch.ts0 = floor.ts0;
            this.#originScratch.s = floor.s;
            this.#originScratch.u = floor.u;
            this.#originScratch.h = floor.h;
            const ds = safeDiggingDeltaS(this.#originScratch, air, C);
            if (Math.abs(ds) <= 1e-3) {
              hasFloorBelow = true;
              break;
            }
          }
        }
        if (!hasFloorBelow) continue;
        if (hasOptionBWindows) {
          this.#originScratch.ts0 = air.ts0;
          this.#originScratch.s = air.s + air.spanM * 0.5;
          this.#originScratch.u = air.u;
          this.#originScratch.h = air.h;
          if (isDiggingPosInOneillWindow(ctx.ring, this.#originScratch)) {
            continue;
          }
        }
        let dst = out[count];
        if (!dst) {
          dst = {
            ts0: air.ts0,
            s: air.s,
            u: air.u,
            h: air.h,
            spanM: air.spanM,
            hasBounds: false,
            minS: 0,
            maxS: 0,
            minU: 0,
            maxU: 0,
            minH: 0,
            maxH: 0,
          };
          out[count] = dst;
        } else {
          dst.ts0 = air.ts0;
          dst.s = air.s;
          dst.u = air.u;
          dst.h = air.h;
          dst.spanM = air.spanM;
          dst.hasBounds = false;
          dst.minS = 0;
          dst.maxS = 0;
          dst.minU = 0;
          dst.maxU = 0;
          dst.minH = 0;
          dst.maxH = 0;
        }
        count += 1;
      }
    }

    return count;
  }

  prepass(baseCtx: FrameContext, pass: GPURenderPassEncoder): void {
    const ctx = baseCtx as HifiFrameContext | null | undefined;
    if (
      this.#destroyed ||
      !pass ||
      !ctx ||
      !ctx.frameUniforms ||
      !ctx.encoder ||
      !ctx.ring ||
      !ctx.view ||
      !this.#prepassPipeline ||
      !this.#device ||
      !this.#bgl ||
      !this.#paletteBuffer ||
      !this.#instanceBuffer ||
      !this.#pool
    ) {
      return;
    }
    this.#prepareFrame(ctx);
    if (this.#drawCount === 0) return;
    const pipeline = this.#selectPrepassPipeline();
    if (!pipeline) return;
    const bg = this.#ensureBindGroup(ctx.frameUniforms);
    if (!bg) return;
    this.#recordDraws(pass, pipeline, bg);
  }

  encode(baseCtx: FrameContext): void {
    const ctx = baseCtx as HifiFrameContext | null | undefined;
    if (
      this.#destroyed ||
      !ctx ||
      !ctx.frameUniforms ||
      !ctx.encoder ||
      !ctx.ring ||
      !ctx.view ||
      !this.#device ||
      !this.#bgl ||
      !this.#paletteBuffer ||
      !this.#instanceBuffer ||
      !this.#pool
    ) {
      return;
    }

    const useEqual = ctx.prepassRan === true;
    const shared = ctx.sharedColorPass;
    const canCoalesce = Boolean(useEqual && shared?.hasDepth && shared.encoder);
    const canStandalone = Boolean(
      ctx.colorView && ctx.depthView && typeof ctx.encoder.beginRenderPass === 'function',
    );
    if (!canCoalesce && !canStandalone) return;

    const rawW =
      ctx.targets && Number.isFinite(ctx.targets.internalWidth) && ctx.targets.internalWidth >= 1
        ? ctx.targets.internalWidth
        : ctx.width;
    const rawH =
      ctx.targets && Number.isFinite(ctx.targets.internalHeight) && ctx.targets.internalHeight >= 1
        ? ctx.targets.internalHeight
        : ctx.height;
    const fbW = Number.isFinite(rawW) && rawW >= 1 ? Math.floor(rawW) : 0;
    const fbH = Number.isFinite(rawH) && rawH >= 1 ? Math.floor(rawH) : 0;
    if (fbW <= 0 || fbH <= 0) return;

    const hasLitFallback = this.#debugSeamOverlay
      ? useEqual
        ? this.#debugEqualPipeline
        : this.#debugGreaterPipeline
      : useEqual
        ? this.#litEqualPipeline
        : this.#litGreaterPipeline;
    if (!hasLitFallback) return;

    this.#prepareFrame(ctx);
    if (this.#drawCount === 0) return;
    const pipeline = this.#selectLitPipeline(useEqual);
    if (!pipeline) return;
    const bg = this.#ensureBindGroup(ctx.frameUniforms);
    if (!bg) return;

    if (canCoalesce && shared) {
      applySharedColorViewport(
        shared.encoder,
        ctx.targets?.internalWidth,
        ctx.targets?.internalHeight,
        ctx.width,
        ctx.height,
      );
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
      applySharedColorViewport(
        pass,
        ctx.targets?.internalWidth,
        ctx.targets?.internalHeight,
        ctx.width,
        ctx.height,
      );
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

export function createDiggingPass(options?: DiggingPassOptions): DiggingPass {
  return new DiggingPass(options);
}

const defaultDiggingPassFactory: RenderPassFactory = () => createDiggingPass();
export default defaultDiggingPassFactory;
