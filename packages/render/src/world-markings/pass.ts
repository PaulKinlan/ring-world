// Depth-projected OBB surface decal pass (`?flags=world-markings`, #172).
// Auto-discovered by `packages/render/src/frame/passes.ts` (`src/*/pass.ts`).
// Runs at order 245 (`PASS_ORDER.groundcover + 5`): strictly after opaque terrain/digging/trees/
// groundcover and strictly before sky/scene-copy/reflections/water/atmosphere/clouds/resolve/post
// so markings appear in water reflections, refraction, aerial perspective, TAA, and HDR bloom.
import {
  absS,
  deltaPosS,
  FRAME_UNIFORMS_WGSL,
  type FrameContext,
  floorMod,
  type RenderPass,
  type RenderPassFactory,
  type RingPos,
  type RingSpec,
  TILE_BASE_M,
} from '@arcward/core';
import { AMBIENT_BIND_GROUP, AmbientResources, ambientSampleWgsl } from '../ambient/resources.ts';
import { applySharedColorViewport, type HifiFrameContext } from '../frame/hifi-hooks.ts';
import { SCENE_COLOR_FORMAT, SCENE_DEPTH_FORMAT } from '../frame/targets.ts';
import { ShadowResources } from '../shadows/resources.ts';
import { shadowAtWgsl } from '../shadows/shadow-at.ts';
import { SKY_LIGHT_WGSL } from '../sky/light-compat.ts';
import { isOneillWindowStrip, windowBandPairCount } from '../sky/oneill.ts';
import { composeWgsl, DEPTH_RECONSTRUCT_WGSL, OCTAHEDRAL_WGSL } from '../wgsl/index.ts';
import { buildStampAtlasTexture } from './atlas.ts';
import decalBodyWgsl from './decal.wgsl?raw';
import {
  DECAL_INSTANCE_BYTES,
  DECAL_INSTANCE_FLOATS,
  MARKING_ATLAS_SIZE,
  MARKING_DRAW_DISTANCE_M,
  MARKING_FADE_START_M,
  MARKING_PIGMENT_RENDER_SPECS,
  MARKING_STAMP_INDEX,
  MAX_VISIBLE_DECALS,
  WORLD_MARKINGS_FLAG,
  WORLD_MARKINGS_PASS_ORDER,
  type WorldMarkingRenderItem,
} from './types.ts';

/** Feature flag gating this pass (`?flags=world-markings`). */
export const flag = WORLD_MARKINGS_FLAG;

const WM_F32_TYPES_WGSL = /* wgsl */ `
alias wmf16 = f32;
alias wmvec2 = vec2<f32>;
alias wmvec3 = vec3<f32>;
alias wmvec4 = vec4<f32>;
`;

const WM_F16_TYPES_WGSL = /* wgsl */ `
enable f16;
alias wmf16 = f16;
alias wmvec2 = vec2<f16>;
alias wmvec3 = vec3<f16>;
alias wmvec4 = vec4<f16>;
`;

/** Builds the composed world-markings WGSL source (`useF16 = true` enables half-precision lighting). */
export function buildWorldMarkingsShaderWgsl(useF16: boolean): string {
  return composeWgsl(
    useF16 ? WM_F16_TYPES_WGSL : WM_F32_TYPES_WGSL,
    FRAME_UNIFORMS_WGSL,
    DEPTH_RECONSTRUCT_WGSL,
    OCTAHEDRAL_WGSL,
    SKY_LIGHT_WGSL,
    shadowAtWgsl(1),
    ambientSampleWgsl(AMBIENT_BIND_GROUP),
    decalBodyWgsl,
  );
}

/** Full composed pure-f32 WGSL source for static lint and fallback pipeline compilation. */
export const WORLD_MARKINGS_SHADER_WGSL = buildWorldMarkingsShaderWgsl(false);

/** Full composed shader-f16 WGSL source for adapters supporting `shader-f16`. */
export const WORLD_MARKINGS_SHADER_F16_WGSL = buildWorldMarkingsShaderWgsl(true);

const DECAL_STORAGE_BYTES = MAX_VISIBLE_DECALS * DECAL_INSTANCE_BYTES;
const PASS_PARAMS_BYTES = 16;
const CUBE_VERTEX_COUNT = 36;
const MIN_RADIUS_M = 0.05;
const MAX_RADIUS_M = 4.0;
const SPEC_SLOT_COUNT = 16;
const DEFAULT_SPEC_KEY = 15;
// Any OBB inside radiusM <= 4.0 has half-diagonal <= sqrt(16 + 16 + 9) = 6.403 m < 7.0 m.
const FADE_GUARD_DIST_M = Math.max(0, MARKING_FADE_START_M - 7);
const FADE_GUARD_DIST_SQ = FADE_GUARD_DIST_M * FADE_GUARD_DIST_M;

const COLOR_TARGETS: (GPUColorTargetState | null)[] = [
  {
    format: SCENE_COLOR_FORMAT,
    blend: {
      color: {
        srcFactor: 'src-alpha',
        dstFactor: 'one-minus-src-alpha',
        operation: 'add',
      },
      alpha: {
        srcFactor: 'zero',
        dstFactor: 'one',
        operation: 'add',
      },
    },
  },
];

const PRIMITIVE_STATE: GPUPrimitiveState = {
  topology: 'triangle-list',
  frontFace: 'ccw',
  cullMode: 'front',
};

const DEPTH_STENCIL_STATE: GPUDepthStencilState = {
  format: SCENE_DEPTH_FORMAT,
  depthWriteEnabled: false,
  depthCompare: 'less-equal',
};

const VS_CONSTANTS: readonly Record<string, number>[] = [{ WM_HAS_NR: 0 }, { WM_HAS_NR: 1 }];
const FS_CONSTANTS: readonly Record<string, number>[] = Array.from(
  { length: SPEC_SLOT_COUNT },
  (_, key) => ({
    WM_HAS_NR: key & 1,
    WM_HAS_EMISSIVE: (key >> 1) & 1,
    WM_HAS_DIST_FADE: (key >> 2) & 1,
    WM_HAS_AMBIENT: (key >> 3) & 1,
  }),
);

// Spec-defined WebGPU bitflag fallbacks for headless Node runtimes without browser globals.
const GPU_SHADER_STAGE_VERTEX = 0x1;
const GPU_SHADER_STAGE_FRAGMENT = 0x2;
const GPU_BUFFER_USAGE_COPY_DST = 0x8;
const GPU_BUFFER_USAGE_UNIFORM = 0x40;
const GPU_BUFFER_USAGE_STORAGE = 0x80;
const GPU_TEXTURE_USAGE_COPY_DST = 0x2;
const GPU_TEXTURE_USAGE_TEXTURE_BINDING = 0x4;

function gpuShaderStageBits(): { VERTEX: number; FRAGMENT: number } {
  const s = (globalThis as { GPUShaderStage?: { VERTEX?: number; FRAGMENT?: number } })
    .GPUShaderStage;
  return {
    VERTEX: s?.VERTEX ?? GPU_SHADER_STAGE_VERTEX,
    FRAGMENT: s?.FRAGMENT ?? GPU_SHADER_STAGE_FRAGMENT,
  };
}

function gpuBufferUsageBits(): { STORAGE: number; UNIFORM: number; COPY_DST: number } {
  const u = (
    globalThis as { GPUBufferUsage?: { STORAGE?: number; UNIFORM?: number; COPY_DST?: number } }
  ).GPUBufferUsage;
  return {
    STORAGE: u?.STORAGE ?? GPU_BUFFER_USAGE_STORAGE,
    UNIFORM: u?.UNIFORM ?? GPU_BUFFER_USAGE_UNIFORM,
    COPY_DST: u?.COPY_DST ?? GPU_BUFFER_USAGE_COPY_DST,
  };
}

function gpuTextureUsageBits(): { TEXTURE_BINDING: number; COPY_DST: number } {
  const u = (globalThis as { GPUTextureUsage?: { TEXTURE_BINDING?: number; COPY_DST?: number } })
    .GPUTextureUsage;
  return {
    TEXTURE_BINDING: u?.TEXTURE_BINDING ?? GPU_TEXTURE_USAGE_TEXTURE_BINDING,
    COPY_DST: u?.COPY_DST ?? GPU_TEXTURE_USAGE_COPY_DST,
  };
}

function isFiniteVec3(v: readonly [number, number, number]): boolean {
  return Number.isFinite(v[0]) && Number.isFinite(v[1]) && Number.isFinite(v[2]);
}

function clamp01(x: number): number {
  if (!Number.isFinite(x) || x <= 0) return 0;
  return Math.min(x, 1);
}

const ONEILL_WINDOW_EDGE_PAD_M = 2;

/**
 * Wraps `RingPos` onto `[0, circumferenceM)` without float64 `ts0 * TILE_BASE_M` overflow
 * (e.g. `ts0 = 1e305`) or non-tile-quantized circumference loss.
 */
export function wrapWorldMarkingAbsS(pos: Readonly<RingPos>, circumferenceM: number): number {
  if (
    !pos ||
    !Number.isFinite(circumferenceM) ||
    !(circumferenceM > 0) ||
    !Number.isFinite(pos.ts0) ||
    !Number.isFinite(pos.s)
  ) {
    return Number.NaN;
  }
  const raw = absS(pos);
  if (Number.isFinite(raw)) {
    const wrapped = floorMod(raw, circumferenceM);
    return wrapped === 0 ? 0 : wrapped;
  }
  const tilesPerCirc = circumferenceM / TILE_BASE_M;
  let tsPart: number;
  if (Number.isFinite(tilesPerCirc) && tilesPerCirc > 0) {
    tsPart = floorMod(pos.ts0, tilesPerCirc) * TILE_BASE_M;
  } else {
    tsPart = floorMod(pos.ts0, circumferenceM) * floorMod(TILE_BASE_M, circumferenceM);
  }
  const wrapped = floorMod(tsPart + floorMod(pos.s, circumferenceM), circumferenceM);
  return wrapped === 0 ? 0 : wrapped;
}

/**
 * Signed shortest distance along the ring circumference from `from` to `to`, falling back to
 * overflow-safe modular `TILE_BASE_M` arithmetic when `deltaPosS` overflows at extreme `ts0`.
 */
export function safeWorldMarkingDeltaS(
  from: Readonly<RingPos>,
  to: Readonly<RingPos>,
  circumferenceM: number,
): number {
  if (!Number.isFinite(circumferenceM) || !(circumferenceM > 0)) return Number.NaN;
  const direct = deltaPosS(from, to, circumferenceM);
  if (Number.isFinite(direct)) return direct;
  const a = wrapWorldMarkingAbsS(from, circumferenceM);
  const b = wrapWorldMarkingAbsS(to, circumferenceM);
  if (!Number.isFinite(a) || !Number.isFinite(b)) return Number.NaN;
  const half = circumferenceM * 0.5;
  let d = floorMod(b - a + half, circumferenceM) - half;
  if (d === 0) d = 0;
  return d;
}

/**
 * Returns true when a world marking falls inside (or overlaps the edge pad of) an O'Neill
 * Option B glass window strip, normalizing both even (`bands: 6`) and odd (`bands: 3`) band
 * counts via `windowBandPairCount(ring)`. Always returns false on open rings and Option A cylinders.
 */
export function isWorldMarkingInOneillWindow(
  ring: RingSpec | null | undefined,
  pos: Readonly<RingPos>,
  radiusM = 0,
): boolean {
  if (!ring || !Number.isFinite(ring.circumferenceM) || ring.circumferenceM <= 0) return false;
  const pairs = windowBandPairCount(ring);
  if (pairs <= 0) return false;
  const circ = ring.circumferenceM;
  const sM = wrapWorldMarkingAbsS(pos, circ);
  if (!Number.isFinite(sM)) return false;
  const sCenter = floorMod(sM / circ, 1);
  const safeRadius = Number.isFinite(radiusM) && radiusM > 0 ? radiusM : 0;
  const margin = Math.min(0.25 / pairs, (safeRadius + ONEILL_WINDOW_EDGE_PAD_M) / circ);
  return (
    isOneillWindowStrip(ring, sCenter) ||
    isOneillWindowStrip(ring, floorMod(sCenter - margin, 1)) ||
    isOneillWindowStrip(ring, floorMod(sCenter + margin, 1))
  );
}

/**
 * Selects up to `MAX_VISIBLE_DECALS` markings nearest the camera within `maxDistM`, wrapping
 * along the ring circumference in float64 via `deltaPosS`, excluding O'Neill Option B glass
 * window strips when `ring` is supplied, and packs camera-relative OBB data into `outFloats`
 * with zero heap allocations.
 */
export function packVisibleMarkingsInto(
  items: readonly WorldMarkingRenderItem[],
  camPos: Readonly<RingPos>,
  circumferenceM: number,
  outFloats: Float32Array,
  selIdx: Int32Array,
  selDistSq: Float64Array,
  maxDistM = MARKING_DRAW_DISTANCE_M,
  maxVisible = MAX_VISIBLE_DECALS,
  ring?: RingSpec | null,
): number {
  if (
    items.length === 0 ||
    !Number.isFinite(maxVisible) ||
    maxVisible <= 0 ||
    !Number.isFinite(maxDistM) ||
    !(maxDistM > 0)
  ) {
    return 0;
  }
  if (!Number.isFinite(circumferenceM) || circumferenceM <= 0) return 0;
  if (
    !Number.isFinite(camPos.ts0) ||
    !Number.isFinite(camPos.s) ||
    !Number.isFinite(camPos.u) ||
    !Number.isFinite(camPos.h)
  ) {
    return 0;
  }

  const cap = Math.min(maxVisible, selIdx.length, selDistSq.length);
  const maxDistSq = maxDistM * maxDistM;
  const checkOneillWindows = ring !== null && ring !== undefined && windowBandPairCount(ring) > 0;
  let count = 0;

  for (let i = 0; i < items.length; i++) {
    const item = items[i];
    if (!item?.pos || !item.normal || !item.tangent) continue;
    const pos = item.pos;
    if (
      !Number.isFinite(pos.ts0) ||
      !Number.isFinite(pos.s) ||
      !Number.isFinite(pos.u) ||
      !Number.isFinite(pos.h) ||
      !Number.isFinite(item.radiusM) ||
      item.radiusM <= 0 ||
      !isFiniteVec3(item.normal) ||
      !isFiniteVec3(item.tangent)
    ) {
      continue;
    }
    if (checkOneillWindows && isWorldMarkingInOneillWindow(ring, pos, item.radiusM)) {
      continue;
    }

    const ds = safeWorldMarkingDeltaS(camPos, pos, circumferenceM);
    const du = pos.u - camPos.u;
    const dh = pos.h - camPos.h;
    const distSq = ds * ds + du * du + dh * dh;
    if (!Number.isFinite(distSq) || distSq > maxDistSq) continue;

    // Insertion-sort into fixed top-K nearest buffer (K <= 64, zero allocation).
    if (count < cap) {
      let k = count++;
      while (k > 0 && (selDistSq[k - 1] ?? 0) > distSq) {
        selDistSq[k] = selDistSq[k - 1] ?? 0;
        selIdx[k] = selIdx[k - 1] ?? 0;
        k--;
      }
      selDistSq[k] = distSq;
      selIdx[k] = i;
    } else if (distSq < (selDistSq[cap - 1] ?? 0)) {
      let k = cap - 1;
      while (k > 0 && (selDistSq[k - 1] ?? 0) > distSq) {
        selDistSq[k] = selDistSq[k - 1] ?? 0;
        selIdx[k] = selIdx[k - 1] ?? 0;
        k--;
      }
      selDistSq[k] = distSq;
      selIdx[k] = i;
    }
  }

  let packed = 0;
  for (let k = 0; k < count; k++) {
    const item = items[selIdx[k] ?? 0];
    if (!item) continue;

    const nLen = Math.hypot(item.normal[0], item.normal[1], item.normal[2]);
    if (!(nLen > 1e-6)) continue;
    const nx = item.normal[0] / nLen;
    const ny = item.normal[1] / nLen;
    const nz = item.normal[2] / nLen;

    // Gram-Schmidt orthonormalize tangent against normal; fall back if parallel.
    const tDotN = item.tangent[0] * nx + item.tangent[1] * ny + item.tangent[2] * nz;
    let tx = item.tangent[0] - nx * tDotN;
    let ty = item.tangent[1] - ny * tDotN;
    let tz = item.tangent[2] - nz * tDotN;
    let tLen = Math.hypot(tx, ty, tz);
    if (!(tLen > 1e-6)) {
      // Deterministic orthogonal fallback axis.
      if (Math.abs(nz) < 0.9) {
        tx = -ny;
        ty = nx;
        tz = 0;
      } else {
        tx = 1;
        ty = 0;
        tz = -nx / (nz || 1);
      }
      tLen = Math.hypot(tx, ty, tz);
      if (!(tLen > 1e-6)) continue;
    }
    tx /= tLen;
    ty /= tLen;
    tz /= tLen;

    // Orientation-preserving bitangent = cross(tangent, normal) so box->view has det = +1.
    const bx = ty * nz - tz * ny;
    const by = tz * nx - tx * nz;
    const bz = tx * ny - ty * nx;

    const ds = safeWorldMarkingDeltaS(camPos, item.pos, circumferenceM);
    const du = item.pos.u - camPos.u;
    const dh = item.pos.h - camPos.h;
    const radiusM = Math.max(MIN_RADIUS_M, Math.min(MAX_RADIUS_M, item.radiusM));
    const depthHalfM = Math.max(0.25, radiusM * 0.75);
    const tileIndex = Object.hasOwn(MARKING_STAMP_INDEX, item.stampId)
      ? MARKING_STAMP_INDEX[item.stampId]
      : 0;
    const pigmentSpec = Object.hasOwn(MARKING_PIGMENT_RENDER_SPECS, item.pigment)
      ? MARKING_PIGMENT_RENDER_SPECS[item.pigment]
      : MARKING_PIGMENT_RENDER_SPECS.ochre;

    const base = packed * DECAL_INSTANCE_FLOATS;
    // centerRadius
    outFloats[base + 0] = ds;
    outFloats[base + 1] = du;
    outFloats[base + 2] = dh;
    outFloats[base + 3] = radiusM;
    // tangentDepth
    outFloats[base + 4] = tx;
    outFloats[base + 5] = ty;
    outFloats[base + 6] = tz;
    outFloats[base + 7] = depthHalfM;
    // bitangentTile
    outFloats[base + 8] = bx;
    outFloats[base + 9] = by;
    outFloats[base + 10] = bz;
    outFloats[base + 11] = tileIndex;
    // normalWeather
    outFloats[base + 12] = nx;
    outFloats[base + 13] = ny;
    outFloats[base + 14] = nz;
    outFloats[base + 15] = clamp01(item.weathering);
    // albedoRough
    outFloats[base + 16] = pigmentSpec.albedo[0];
    outFloats[base + 17] = pigmentSpec.albedo[1];
    outFloats[base + 18] = pigmentSpec.albedo[2];
    outFloats[base + 19] = pigmentSpec.roughness;
    // emissiveShelter
    outFloats[base + 20] = pigmentSpec.emissive[0];
    outFloats[base + 21] = pigmentSpec.emissive[1];
    outFloats[base + 22] = pigmentSpec.emissive[2];
    outFloats[base + 23] = item.sheltered ? 1 : 0;

    packed++;
  }

  return packed;
}

export class WorldMarkingsPass implements RenderPass {
  readonly name = 'world-markings';
  readonly order = WORLD_MARKINGS_PASS_ORDER;

  #initToken = 0;
  #destroyed = false;
  #usingF16 = false;
  #device: GPUDevice | null = null;
  #ring: RingSpec | null = null;
  #module: GPUShaderModule | null = null;
  #pipelineLayout: GPUPipelineLayout | null = null;
  #pipeline: GPURenderPipeline | null = null;
  readonly #specPipelines: (GPURenderPipeline | null)[] = new Array<GPURenderPipeline | null>(
    SPEC_SLOT_COUNT,
  ).fill(null);
  #specPendingMask = 0;
  #specFailedMask = 0;
  readonly #pendingSpecPromises = new Set<Promise<void>>();
  readonly #pendingSpecWaiters: Array<() => void> = [];
  #layout: GPUBindGroupLayout | null = null;
  #decalBuffer: GPUBuffer | null = null;
  #paramsBuffer: GPUBuffer | null = null;
  #atlasTex: GPUTexture | null = null;
  #atlasView: GPUTextureView | null = null;
  #atlasSampler: GPUSampler | null = null;
  #fallbackNrTex: GPUTexture | null = null;
  #fallbackNrView: GPUTextureView | null = null;
  #shadows: ShadowResources | null = null;
  #ambient: AmbientResources | null = null;

  #bindGroup: GPUBindGroup | null = null;
  #boundFrameUniforms: GPUBuffer | null = null;
  #boundDepthView: GPUTextureView | null = null;
  #boundNrView: GPUTextureView | null = null;
  #lastHasNr = -1;

  #items: readonly WorldMarkingRenderItem[] = [];

  // Pre-allocated CPU scratch (zero per-frame heap allocations in encode()).
  readonly #instanceData = new Float32Array(MAX_VISIBLE_DECALS * DECAL_INSTANCE_FLOATS);
  readonly #instanceU32 = new Uint32Array(this.#instanceData.buffer);
  readonly #uploadedInstanceU32 = new Uint32Array(MAX_VISIBLE_DECALS * DECAL_INSTANCE_FLOATS);
  #uploadedInstanceCount = -1;
  readonly #selIdx = new Int32Array(MAX_VISIBLE_DECALS);
  readonly #selDistSq = new Float64Array(MAX_VISIBLE_DECALS);
  readonly #paramsData = new Float32Array(4);
  readonly #camPos: { ts0: number; s: number; u: number; h: number } = {
    ts0: 0,
    s: 0,
    u: 0,
    h: 0,
  };
  readonly #colorAttachment: GPURenderPassColorAttachment = {
    view: undefined as unknown as GPUTextureView,
    loadOp: 'load',
    storeOp: 'store',
  };
  readonly #depthAttachment: GPURenderPassDepthStencilAttachment = {
    view: undefined as unknown as GPUTextureView,
    depthReadOnly: true,
  };
  readonly #passDesc: GPURenderPassDescriptor = {
    label: 'world-markings',
    colorAttachments: [this.#colorAttachment],
    depthStencilAttachment: this.#depthAttachment,
  };

  /** Diagnostics exposed for tests and benchmarks. */
  lastVisibleCount = 0;
  lastDrawCalls = 0;
  lastBindGroupRebuilds = 0;
  lastSpecKey = DEFAULT_SPEC_KEY;
  lastUploadedBytes = 0;

  /** True when the active device enabled `shader-f16` for half-precision lighting math. */
  get usingF16(): boolean {
    return this.#usingF16;
  }

  /** Number of in-flight asynchronous specialized pipeline compilations. */
  get pendingSpecializedPipelineCount(): number {
    return this.#pendingSpecPromises.size;
  }

  /**
   * Resolves once all currently queued specialized `createRenderPipelineAsync` compilations have
   * settled (or immediately when destroyed / re-initialized). Useful for deterministic test/bench
   * priming without racing async pipeline swaps.
   */
  async waitForPendingPipelines(): Promise<void> {
    while (this.#pendingSpecPromises.size > 0 && !this.#destroyed) {
      const generation = this.#initToken;
      let wake: (() => void) | null = null;
      const wakePromise = new Promise<void>((resolve) => {
        wake = resolve;
        this.#pendingSpecWaiters.push(resolve);
      });
      try {
        await Promise.race([Promise.allSettled(this.#pendingSpecPromises), wakePromise]);
      } finally {
        if (wake) {
          const idx = this.#pendingSpecWaiters.indexOf(wake);
          if (idx !== -1) this.#pendingSpecWaiters.splice(idx, 1);
        }
      }
      if (this.#initToken !== generation || this.#destroyed) return;
    }
  }

  /** Replaces the active marking set for the current ring (replayed across device recovery). */
  setMarkings(items: readonly WorldMarkingRenderItem[]): void {
    this.#items = items;
  }

  /** Returns the currently stored marking list. */
  getMarkings(): readonly WorldMarkingRenderItem[] {
    return this.#items;
  }

  async init(device: GPUDevice, ring: RingSpec): Promise<void> {
    this.destroy();
    const token = ++this.#initToken;
    this.#destroyed = false;
    this.#ring = ring;

    let decalBuffer: GPUBuffer | null = null;
    let paramsBuffer: GPUBuffer | null = null;
    let atlasTex: GPUTexture | null = null;
    let fallbackNrTex: GPUTexture | null = null;
    let shadows: ShadowResources | null = null;
    let ambient: AmbientResources | null = null;

    try {
      shadows = ShadowResources.acquire(device);
      ambient = AmbientResources.acquire(device);
      const stage = gpuShaderStageBits();
      const bufUsage = gpuBufferUsageBits();
      const texUsage = gpuTextureUsageBits();
      const vfStage = stage.VERTEX | stage.FRAGMENT;

      const layout = device.createBindGroupLayout({
        label: 'world-markings',
        entries: [
          {
            binding: 0,
            visibility: vfStage,
            buffer: { type: 'uniform' },
          },
          {
            binding: 1,
            visibility: vfStage,
            buffer: { type: 'read-only-storage' },
          },
          {
            binding: 2,
            // VERTEX | FRAGMENT visibility allows the #5060 TBDR vertex fence to order vs
            // cleanly behind upstream opaque/prepass writes to depthTex.
            visibility: vfStage,
            texture: { sampleType: 'depth' },
          },
          {
            binding: 3,
            // VERTEX | FRAGMENT visibility orders vs behind normalRoughTex when WM_HAS_NR = true.
            visibility: vfStage,
            texture: { sampleType: 'float' },
          },
          {
            binding: 4,
            visibility: stage.FRAGMENT,
            texture: { sampleType: 'float' },
          },
          {
            binding: 5,
            visibility: stage.FRAGMENT,
            sampler: { type: 'filtering' },
          },
          {
            binding: 6,
            visibility: stage.FRAGMENT,
            buffer: { type: 'uniform' },
          },
        ],
      });

      const pipelineLayout = device.createPipelineLayout({
        bindGroupLayouts: [layout, shadows.layout, ambient.layout],
      });

      const compileDefaultPipeline = async (
        tryF16: boolean,
      ): Promise<{ module: GPUShaderModule; pipeline: GPURenderPipeline; usedF16: boolean }> => {
        const shaderModule = device.createShaderModule({
          label: 'world-markings',
          code: tryF16 ? WORLD_MARKINGS_SHADER_F16_WGSL : WORLD_MARKINGS_SHADER_WGSL,
        });
        const desc = this.#buildPipelineDescriptor(shaderModule, pipelineLayout, DEFAULT_SPEC_KEY);
        const compiled =
          typeof device.createRenderPipelineAsync === 'function'
            ? await device.createRenderPipelineAsync(desc)
            : device.createRenderPipeline(desc);
        return { module: shaderModule, pipeline: compiled, usedF16: tryF16 };
      };

      let useF16 = Boolean(device.features?.has('shader-f16'));
      let module: GPUShaderModule;
      let pipeline: GPURenderPipeline;
      try {
        const res = await compileDefaultPipeline(useF16);
        module = res.module;
        pipeline = res.pipeline;
        useF16 = res.usedF16;
      } catch (err) {
        if (!useF16 || this.#initToken !== token || this.#destroyed) throw err;
        const fallbackRes = await compileDefaultPipeline(false);
        module = fallbackRes.module;
        pipeline = fallbackRes.pipeline;
        useF16 = false;
      }

      if (this.#initToken !== token || this.#destroyed) {
        try {
          shadows.release();
        } catch {}
        try {
          ambient.release();
        } catch {}
        return;
      }

      decalBuffer = device.createBuffer({
        label: 'world-markings-decals',
        size: DECAL_STORAGE_BYTES,
        usage: bufUsage.STORAGE | bufUsage.COPY_DST,
      });

      paramsBuffer = device.createBuffer({
        label: 'world-markings-params',
        size: PASS_PARAMS_BYTES,
        usage: bufUsage.UNIFORM | bufUsage.COPY_DST,
      });

      const atlas = buildStampAtlasTexture(MARKING_ATLAS_SIZE);
      atlasTex = device.createTexture({
        label: 'world-markings-atlas',
        size: { width: atlas.width, height: atlas.height },
        format: 'r8unorm',
        usage: texUsage.TEXTURE_BINDING | texUsage.COPY_DST,
      });
      device.queue.writeTexture(
        { texture: atlasTex },
        atlas.data as Uint8Array<ArrayBuffer>,
        { bytesPerRow: atlas.width },
        { width: atlas.width, height: atlas.height },
      );

      fallbackNrTex = device.createTexture({
        label: 'world-markings-fallback-nr',
        size: { width: 1, height: 1 },
        format: 'rgba8unorm',
        usage: texUsage.TEXTURE_BINDING | texUsage.COPY_DST,
      });
      device.queue.writeTexture(
        { texture: fallbackNrTex },
        new Uint8Array([128, 128, 0, 0]),
        { bytesPerRow: 4 },
        { width: 1, height: 1 },
      );

      const atlasView = atlasTex.createView();
      const fallbackNrView = fallbackNrTex.createView();
      const atlasSampler = device.createSampler({
        label: 'world-markings-sampler',
        magFilter: 'linear',
        minFilter: 'linear',
        addressModeU: 'clamp-to-edge',
        addressModeV: 'clamp-to-edge',
      });

      if (this.#initToken !== token || this.#destroyed) {
        try {
          decalBuffer.destroy();
        } catch {}
        try {
          paramsBuffer.destroy();
        } catch {}
        try {
          atlasTex.destroy();
        } catch {}
        try {
          fallbackNrTex.destroy();
        } catch {}
        try {
          shadows.release();
        } catch {}
        try {
          ambient.release();
        } catch {}
        return;
      }

      this.#device = device;
      this.#usingF16 = useF16;
      this.#layout = layout;
      this.#module = module;
      this.#pipelineLayout = pipelineLayout;
      this.#pipeline = pipeline;
      this.#specPipelines[DEFAULT_SPEC_KEY] = pipeline;
      this.#decalBuffer = decalBuffer;
      this.#paramsBuffer = paramsBuffer;
      this.#atlasTex = atlasTex;
      this.#atlasView = atlasView;
      this.#atlasSampler = atlasSampler;
      this.#fallbackNrTex = fallbackNrTex;
      this.#fallbackNrView = fallbackNrView;
      this.#shadows = shadows;
      this.#ambient = ambient;
      this.#bindGroup = null;
      this.#boundFrameUniforms = null;
      this.#boundDepthView = null;
      this.#boundNrView = null;
      this.#lastHasNr = -1;
      this.#uploadedInstanceCount = -1;
      this.lastUploadedBytes = 0;
    } catch (err) {
      try {
        decalBuffer?.destroy();
      } catch {}
      try {
        paramsBuffer?.destroy();
      } catch {}
      try {
        atlasTex?.destroy();
      } catch {}
      try {
        fallbackNrTex?.destroy();
      } catch {}
      try {
        shadows?.release();
      } catch {}
      try {
        ambient?.release();
      } catch {}
      throw err;
    }
  }

  setRing(ring: RingSpec): void {
    this.#ring = ring;
  }

  encode(ctx: FrameContext): void {
    this.lastVisibleCount = 0;
    this.lastDrawCalls = 0;
    this.lastUploadedBytes = 0;

    const ring = this.#ring ?? ctx.ring;
    if (
      this.#destroyed ||
      !this.#device ||
      !this.#pipeline ||
      !this.#layout ||
      !this.#decalBuffer ||
      !this.#paramsBuffer ||
      !this.#atlasView ||
      !this.#atlasSampler ||
      !this.#fallbackNrView ||
      !this.#shadows ||
      !this.#ambient ||
      !ring ||
      !ctx.frameUniforms ||
      !ctx.encoder ||
      !ctx.colorView ||
      !ctx.depthView ||
      this.#items.length === 0
    ) {
      return;
    }

    if (
      !Number.isFinite(ctx.width) ||
      !Number.isFinite(ctx.height) ||
      ctx.width < 1 ||
      ctx.height < 1
    ) {
      return;
    }

    this.#camPos.ts0 = ctx.view.ts0;
    this.#camPos.s = ctx.view.s;
    this.#camPos.u = ctx.view.u;
    this.#camPos.h = ctx.view.h;

    const visible = packVisibleMarkingsInto(
      this.#items,
      this.#camPos,
      ring.circumferenceM,
      this.#instanceData,
      this.#selIdx,
      this.#selDistSq,
      MARKING_DRAW_DISTANCE_M,
      MAX_VISIBLE_DECALS,
      ring,
    );

    if (visible === 0) return;

    const hifiCtx = ctx as HifiFrameContext;
    const nrView =
      hifiCtx.prepassRan !== false ? (hifiCtx.targets?.views.normalRoughness ?? null) : null;
    const activeNrView = nrView ?? this.#fallbackNrView;
    const hasNr = nrView !== null ? 1 : 0;

    let hasEmissive = false;
    let hasDistFade = false;
    for (let k = 0; k < visible; k++) {
      const base = k * DECAL_INSTANCE_FLOATS;
      const cx = this.#instanceData[base] ?? 0;
      const cy = this.#instanceData[base + 1] ?? 0;
      const cz = this.#instanceData[base + 2] ?? 0;
      if (cx * cx + cy * cy + cz * cz >= FADE_GUARD_DIST_SQ) {
        hasDistFade = true;
      }
      if (
        (this.#instanceData[base + 20] ?? 0) > 0 ||
        (this.#instanceData[base + 21] ?? 0) > 0 ||
        (this.#instanceData[base + 22] ?? 0) > 0
      ) {
        hasEmissive = true;
      }
      if (hasDistFade && hasEmissive) break;
    }
    const hasAmbient = this.#ambient.gtaoStrength > 0 ? 8 : 0;
    const specKey = hasNr | (hasEmissive ? 2 : 0) | (hasDistFade ? 4 : 0) | hasAmbient;
    this.lastSpecKey = specKey;
    let activePipeline = this.#specPipelines[specKey];
    if (!activePipeline) {
      this.#warmSpecPipeline(specKey);
      activePipeline = this.#specPipelines[specKey] ?? this.#pipeline;
    }

    if (
      !this.#bindGroup ||
      this.#boundFrameUniforms !== ctx.frameUniforms ||
      this.#boundDepthView !== ctx.depthView ||
      this.#boundNrView !== activeNrView
    ) {
      this.#bindGroup = this.#device.createBindGroup({
        label: 'world-markings',
        layout: this.#layout,
        entries: [
          { binding: 0, resource: { buffer: ctx.frameUniforms } },
          { binding: 1, resource: { buffer: this.#decalBuffer } },
          { binding: 2, resource: ctx.depthView },
          { binding: 3, resource: activeNrView },
          { binding: 4, resource: this.#atlasView },
          { binding: 5, resource: this.#atlasSampler },
          { binding: 6, resource: { buffer: this.#paramsBuffer } },
        ],
      });
      this.#boundFrameUniforms = ctx.frameUniforms;
      this.#boundDepthView = ctx.depthView;
      this.#boundNrView = activeNrView;
      this.lastBindGroupRebuilds++;
    }

    // Upload packed decals (96 bytes * visible) only when bit-exact contents or visible count changed.
    const activeWords = visible * DECAL_INSTANCE_FLOATS;
    let decalsDirty = this.#uploadedInstanceCount !== visible;
    if (!decalsDirty) {
      for (let w = 0; w < activeWords; w++) {
        if (this.#instanceU32[w] !== this.#uploadedInstanceU32[w]) {
          decalsDirty = true;
          break;
        }
      }
    }
    let uploadedBytes = 0;
    if (decalsDirty) {
      const byteLength = visible * DECAL_INSTANCE_BYTES;
      this.#device.queue.writeBuffer(
        this.#decalBuffer,
        0,
        this.#instanceData.buffer,
        this.#instanceData.byteOffset,
        byteLength,
      );
      this.#uploadedInstanceU32.set(this.#instanceU32.subarray(0, activeWords), 0);
      this.#uploadedInstanceCount = visible;
      uploadedBytes += byteLength;
    }

    if (
      this.#lastHasNr !== hasNr ||
      this.#paramsData[1] !== visible ||
      this.#paramsData[2] !== MARKING_FADE_START_M ||
      this.#paramsData[3] !== MARKING_DRAW_DISTANCE_M
    ) {
      this.#paramsData[0] = hasNr;
      this.#paramsData[1] = visible;
      this.#paramsData[2] = MARKING_FADE_START_M;
      this.#paramsData[3] = MARKING_DRAW_DISTANCE_M;
      this.#device.queue.writeBuffer(this.#paramsBuffer, 0, this.#paramsData);
      this.#lastHasNr = hasNr;
      uploadedBytes += this.#paramsData.byteLength;
    }
    this.lastUploadedBytes = uploadedBytes;

    this.#shadows.flush();
    let pass: GPURenderPassEncoder | null = null;
    try {
      this.#colorAttachment.view = ctx.colorView;
      this.#depthAttachment.view = ctx.depthView;
      pass = ctx.encoder.beginRenderPass(this.#passDesc);
      applySharedColorViewport(
        pass,
        hifiCtx.targets?.internalWidth,
        hifiCtx.targets?.internalHeight,
        ctx.width,
        ctx.height,
      );
      pass.setPipeline(activePipeline);
      pass.setBindGroup(0, this.#bindGroup);
      pass.setBindGroup(1, this.#shadows.bindGroup);
      pass.setBindGroup(2, this.#ambient.bindGroup);
      pass.draw(CUBE_VERTEX_COUNT, visible, 0, 0);
    } finally {
      try {
        pass?.end();
      } finally {
        this.#colorAttachment.view = undefined as unknown as GPUTextureView;
        this.#depthAttachment.view = undefined as unknown as GPUTextureView;
      }
    }

    this.lastVisibleCount = visible;
    this.lastDrawCalls = 1;
  }

  #buildPipelineDescriptor(
    module: GPUShaderModule,
    pipelineLayout: GPUPipelineLayout,
    key: number,
  ): GPURenderPipelineDescriptor {
    return {
      label: key === DEFAULT_SPEC_KEY ? 'world-markings' : `world-markings.spec.${key}`,
      layout: pipelineLayout,
      vertex: {
        module,
        entryPoint: 'vs',
        constants: VS_CONSTANTS[key & 1],
      },
      fragment: {
        module,
        entryPoint: 'fs',
        constants: FS_CONSTANTS[key],
        targets: COLOR_TARGETS,
      },
      primitive: PRIMITIVE_STATE,
      depthStencil: DEPTH_STENCIL_STATE,
    };
  }

  #warmSpecPipeline(key: number): void {
    const bit = 1 << key;
    if (
      this.#destroyed ||
      !this.#device ||
      !this.#module ||
      !this.#pipelineLayout ||
      this.#specPipelines[key] ||
      (this.#specPendingMask & bit) !== 0 ||
      (this.#specFailedMask & bit) !== 0
    ) {
      return;
    }
    const device = this.#device;
    const token = this.#initToken;
    const desc = this.#buildPipelineDescriptor(this.#module, this.#pipelineLayout, key);
    if (typeof device.createRenderPipelineAsync === 'function') {
      this.#specPendingMask |= bit;
      const compilePromise: Promise<void> = device.createRenderPipelineAsync(desc).then(
        (compiled) => {
          this.#pendingSpecPromises.delete(compilePromise);
          this.#specPendingMask &= ~bit;
          if (this.#initToken !== token || this.#destroyed || this.#device !== device) {
            return;
          }
          this.#specPipelines[key] = compiled;
        },
        () => {
          this.#pendingSpecPromises.delete(compilePromise);
          this.#specPendingMask &= ~bit;
          if (this.#initToken === token && !this.#destroyed) {
            this.#specFailedMask |= bit;
          }
        },
      );
      this.#pendingSpecPromises.add(compilePromise);
      return;
    }
    try {
      this.#specPipelines[key] = device.createRenderPipeline(desc);
    } catch {
      this.#specFailedMask |= bit;
    }
  }

  destroy(): void {
    this.#initToken++;
    this.#destroyed = true;
    this.#usingF16 = false;
    try {
      this.#decalBuffer?.destroy();
    } catch {}
    try {
      this.#paramsBuffer?.destroy();
    } catch {}
    try {
      this.#atlasTex?.destroy();
    } catch {}
    try {
      this.#fallbackNrTex?.destroy();
    } catch {}
    try {
      this.#shadows?.release();
    } catch {}
    try {
      this.#ambient?.release();
    } catch {}
    this.#decalBuffer = null;
    this.#paramsBuffer = null;
    this.#atlasTex = null;
    this.#atlasView = null;
    this.#atlasSampler = null;
    this.#fallbackNrTex = null;
    this.#fallbackNrView = null;
    this.#shadows = null;
    this.#ambient = null;
    this.#bindGroup = null;
    this.#boundFrameUniforms = null;
    this.#boundDepthView = null;
    this.#boundNrView = null;
    this.#module = null;
    this.#pipelineLayout = null;
    this.#pipeline = null;
    this.#specPipelines.fill(null);
    this.#specPendingMask = 0;
    this.#specFailedMask = 0;
    this.#pendingSpecPromises.clear();
    while (this.#pendingSpecWaiters.length > 0) {
      this.#pendingSpecWaiters.pop()?.();
    }
    this.#layout = null;
    this.#device = null;
    this.#lastHasNr = -1;
    this.#uploadedInstanceCount = -1;
    this.lastUploadedBytes = 0;
    this.lastSpecKey = DEFAULT_SPEC_KEY;
    this.#colorAttachment.view = undefined as unknown as GPUTextureView;
    this.#depthAttachment.view = undefined as unknown as GPUTextureView;
  }
}

export function createWorldMarkingsPass(): WorldMarkingsPass {
  return new WorldMarkingsPass();
}

const factory: RenderPassFactory = () => new WorldMarkingsPass();
export default factory;
