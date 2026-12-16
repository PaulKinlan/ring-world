// Shared constants, shader composition, material palette, spec keys, and origin helpers for DiggingPass.
import { materials as contentMaterials } from '@arcward/content';
import {
  FRAME_UNIFORMS_WGSL,
  type FrameContext,
  floorMod,
  PASS_ORDER,
  type RingPos,
  TILE_BASE_M,
} from '@arcward/core';
import ambientAtWgsl from '../ambient/ambient-at.wgsl?raw';
import shadowAtWgsl from '../shadows/shadow-at.wgsl?raw';
import { CYLINDER_MATH_WGSL } from '../wgsl/cylinder.ts';
import { OCTAHEDRAL_WGSL } from '../wgsl/octahedral.ts';
import { type DiggingChunkOriginMeta, safeDiggingDeltaS } from './cutouts.ts';
import diggingWgsl from './digging.wgsl?raw';
import {
  type DensityChunkView,
  DIG_FLAG,
  DIG_FOUNDATION_FLAG,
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
export const SHADER_STAGE_VERTEX = 0x1;
export const SHADER_STAGE_FRAGMENT = 0x2;
export const BUFFER_USAGE_UNIFORM = 0x40;
export const BUFFER_USAGE_STORAGE = 0x80;
export const BUFFER_USAGE_COPY_DST = 0x8;

const PALETTE_SLOTS = 16;
export const INSTANCE_FLOATS = 8;
export const INSTANCE_BYTES = INSTANCE_FLOATS * 4;
const TRIPLANAR_WRAP_M = 256;
export const DEFAULT_CHUNK_SPAN_M = 16;
export const DEFAULT_MAX_CHUNKS = 256;
export const DEFAULT_MAX_VERTEX_BYTES =
  8 * 1024 * 1024 - ((8 * 1024 * 1024) % DIG_VERTEX_STRIDE_BYTES);
export const DEFAULT_MAX_INDEX_BYTES = 4 * 1024 * 1024;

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

export type PendingEntry =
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

export interface ResidentMeta extends DiggingChunkOriginMeta {
  readonly modS: number;
  readonly modU: number;
  readonly modH: number;
  readonly hasFoundation: boolean;
  readonly hasRock: boolean;
}

export type AllAirMeta = DiggingChunkOriginMeta;

export interface DrawEntry {
  slot: DigChunkSlot;
  meta: ResidentMeta;
  instanceIndex: number;
  distSq: number;
}

export const LIT_SPEC_COUNT = 32;
export const PREPASS_SPEC_COUNT = 8;
// Matches WGSL override defaults: DIG_HAS_FOUNDATION=true, DIG_HAS_ROCK=true, DIG_DETAIL_TIER=2, DIG_LARGE_RING=false.
export const DEFAULT_LIT_SPEC_KEY = 1 | 2 | (2 << 2);
export const DEFAULT_PREPASS_SPEC_KEY = 1 | 2;

/** Encodes lit pipeline specialization constants into `[0..31]`. */
export function encodeLitSpecKey(
  hasFoundation: boolean,
  hasRock: boolean,
  detailTier: number,
  largeRing: boolean,
): number {
  return (
    (hasFoundation ? 1 : 0) | (hasRock ? 2 : 0) | ((detailTier & 3) << 2) | (largeRing ? 16 : 0)
  );
}

/** Encodes prepass pipeline specialization constants into `[0..7]`. */
export function encodePrepassSpecKey(
  hasFoundation: boolean,
  hasRock: boolean,
  largeRing: boolean,
): number {
  return (hasFoundation ? 1 : 0) | (hasRock ? 2 : 0) | (largeRing ? 4 : 0);
}

/** Classifies whether a meshed chunk contains foundation or natural rock materials. */
export function classifyChunkMaterials(materials: Uint8Array): {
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

/** Packs material albedo + roughness slots into the GPU uniform palette buffer. */
export function buildMaterialPalette(): Float32Array<ArrayBuffer> {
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

/** Captures chunk origin and periodic 256 m triplanar anchor coordinates. */
export function cloneOrigin(
  origin: RingPos,
): Omit<ResidentMeta, 'spanM' | 'hasFoundation' | 'hasRock'> {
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

/** Validates finiteness of all ring position fields. */
export function isFiniteOrigin(origin: RingPos): boolean {
  return (
    Number.isFinite(origin.ts0) &&
    Number.isFinite(origin.s) &&
    Number.isFinite(origin.u) &&
    Number.isFinite(origin.h)
  );
}

/** Computes wrapped squared distance (m^2) from `origin` to `ctx.view`. */
export function distanceSqToCamera(origin: RingPos, ctx: FrameContext): number {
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

/** Destroys a WebGPU resource while ignoring secondary lost-device teardown errors. */
export function safeDestroy(resource: { destroy(): void } | null): void {
  if (!resource) return;
  try {
    resource.destroy();
  } catch {
    // Ignore secondary GPU teardown errors (e.g., lost device).
  }
}
