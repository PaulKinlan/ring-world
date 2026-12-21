// Types, 20 modular architectural part kinds, and 64 B GPU instance layout for `?flags=building` (#1366).
import { PASS_ORDER, type Rgb, type RingKey, type RingPos } from '@arcward/core';

/** Feature flag gating modular player-built structures (`?flags=building`). */
export const BUILDING_FLAG = 'building';

/**
 * Runs after terrain (200) and digging, and strictly before trees (220) and sceneCopy (270) so
 * modular shelters coalesce into `sharedColorPass`, write reversed-Z depth, occlude foliage,
 * appear in SSR water reflections, and receive full shadows, GTAO, and aerial perspective.
 */
export const BUILDING_PASS_ORDER = PASS_ORDER.terrain + 12; // 212

/** Maximum GPU-instanced structural parts uploaded and drawn per frame. */
export const MAX_VISIBLE_BUILDINGS = 2048;

/** Normal solid placed building part (`stateMeta.w = 0`). */
export const BUILDING_PREVIEW_NONE = 0;
/** Valid placement preview rendered as a translucent green ghost (`stateMeta.w = 1`). */
export const BUILDING_PREVIEW_VALID = 1;
/** Blocked placement preview rendered as a translucent red ghost (`stateMeta.w = 2`). */
export const BUILDING_PREVIEW_BLOCKED = 2;
/** Newly placed confirmation pulse rendered solid with brief glow (`stateMeta.w = 3`). */
export const BUILDING_PREVIEW_PLACED = 3;

export type BuildingPreviewMode =
  | typeof BUILDING_PREVIEW_NONE
  | typeof BUILDING_PREVIEW_VALID
  | typeof BUILDING_PREVIEW_BLOCKED
  | typeof BUILDING_PREVIEW_PLACED;

/** Outer draw distance (metres) beyond which distant shelters smoothly taper and cull. */
export const BUILDING_DRAW_DISTANCE_M = 480;

/** Canonical 20 modular architectural part kinds matching `sim-building`. */
export const BUILDING_PART_KINDS = [
  'timber-beam',
  'stone-wall',
  'roof-slate',
  'alloy-strut',
  'shelter-beacon',
  'floor',
  'stair',
  'door-frame',
  'window-wall',
  'arch',
  'post',
  'fence',
  'railing',
  'bridge-deck',
  'lamp',
  'roof-ridge',
  'ramp',
  'column',
  'platform',
  'canopy',
] as const;

export type BuildingPartKind = (typeof BUILDING_PART_KINDS)[number];

export const BUILDING_PART_COUNT = BUILDING_PART_KINDS.length;

export const BUILDING_PART_ID: Readonly<Record<BuildingPartKind, number>> = {
  'timber-beam': 0,
  'stone-wall': 1,
  'roof-slate': 2,
  'alloy-strut': 3,
  'shelter-beacon': 4,
  floor: 5,
  stair: 6,
  'door-frame': 7,
  'window-wall': 8,
  arch: 9,
  post: 10,
  fence: 11,
  railing: 12,
  'bridge-deck': 13,
  lamp: 14,
  'roof-ridge': 15,
  ramp: 16,
  column: 17,
  platform: 18,
  canopy: 19,
};

/** Vertex stride in floats (`vec4 posAccent` + `vec4 normSpec` = 8 floats = 32 bytes). */
export const BUILDING_VERTEX_FLOATS = 8;
export const BUILDING_VERTEX_BYTES = BUILDING_VERTEX_FLOATS * 4;

/** GPU instance stride in floats (`4 * vec4<f32>` = 16 floats = 64 bytes). */
export const BUILDING_INSTANCE_FLOATS = 16;
export const BUILDING_INSTANCE_BYTES = BUILDING_INSTANCE_FLOATS * 4;

export interface BuildingMeshRange {
  readonly kind: BuildingPartKind;
  readonly kindId: number;
  readonly firstIndex: number;
  readonly indexCount: number;
  readonly baseVertex: number;
}

/** Built static vertex/index buffers ready for `GPUDevice.createBuffer`. */
export interface BuildingMeshBuffers {
  readonly vertices: Float32Array;
  readonly indices: Uint16Array;
  readonly ranges: readonly BuildingMeshRange[];
}

/**
 * Zero-copy SoA instance buffer matching `@arcward/sim` `sim-building` (`#1370` `BuildingPartInstanceBuffer`)
 * and supporting procedural settlement batches.
 */
export interface BuildingPartInstanceBufferLike {
  readonly capacity?: number;
  readonly count: number;
  /** Trusted bridge mask; only an explicit 1 identifies a local row. */
  readonly ownedByLocal?: Uint8Array;
  readonly ts0?: Float64Array | Int32Array;
  readonly s: Float64Array | Float32Array;
  readonly u: Float64Array;
  readonly h: Float32Array;
  readonly yawRad: Float32Array;
  readonly pitchRad?: Float32Array;
  readonly scale?: Float32Array;
  readonly scaleX?: Float32Array;
  readonly scaleY?: Float32Array;
  readonly scaleZ?: Float32Array;
  readonly kindId?: Uint8Array | Uint16Array;
  readonly mat?: Uint8Array;
  readonly partKindId?: Uint8Array | Uint16Array;
  readonly sheltered?: Uint8Array;
  readonly enclosed?: Uint8Array;
  readonly weathering?: Float32Array;
  readonly patina?: Float32Array;
  readonly seed?: Uint32Array;
  /** Per-instance preview/pulse mode (`0`=solid, `1`=valid green ghost, `2`=blocked red ghost, `3`=placed pulse). */
  readonly preview?: Uint8Array | Uint16Array | Float32Array;
  readonly tintR?: Float32Array;
  readonly tintG?: Float32Array;
  readonly tintB?: Float32Array;
  readonly ringKey?: RingKey;
  /** Optional single fallback linear province tint `[0.02, 0.65]` when per-instance tint omitted. */
  readonly provinceTint?: Rgb;
}

export interface BuildingStateSnapshotLike {
  readonly active?: boolean;
  readonly ringKey?: RingKey;
  readonly count?: number;
  readonly parts: BuildingPartInstanceBufferLike;
}

export type BuildingRenderBatch = BuildingPartInstanceBufferLike;

export interface BuildingRenderItem {
  readonly ownedByLocal?: boolean;
  readonly kind: BuildingPartKind;
  readonly ts0?: number;
  readonly s: number;
  readonly u: number;
  readonly h: number;
  readonly yawRad: number;
  readonly pitchRad?: number;
  readonly scale?: number;
  readonly sheltered?: boolean;
  readonly weathering?: number;
  readonly tintRgb?: Rgb;
  /** Optional preview/pulse mode (`0`=solid, `1`=valid green ghost, `2`=blocked red ghost, `3`=placed pulse). */
  readonly preview?: number;
}

export interface BuildingPassStats {
  lastVisibleCount: number;
  lastDrawCalls: number;
  lastCoalesced: boolean;
  lastBindGroupRebuilds: number;
  lastUploadedBytes: number;
}

export type BuildingPos = RingPos;
