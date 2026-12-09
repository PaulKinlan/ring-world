// Types, closed Tier 1 vocabularies, limits, and op-log contracts for physical world artifacts
// (docs/tasks/physical-artifacts.md, docs/design/22-multiplayer.md MP2, #194).
import type { RingKey, RingPos } from '@arcward/core';
import type { CairnPhrase } from '../cairns/phrases.ts';

/** Feature flag enabling physical world artifacts (`?flags=physical-artifacts`). */
export const PHYSICAL_ARTIFACTS_FLAG = 'physical-artifacts';
/** Snapshot wire format version for private OPFS/IDB persistence. */
export const ARTIFACT_SNAPSHOT_VERSION = 1;
/** Author tag used for all single-player ops (`22-multiplayer.md`). */
export const ARTIFACT_AUTHOR_LOCAL = 'local';

/** Closed builder-scale enum for procedural wind chimes (zero free text). */
export const CHIME_SCALES = ['pentatonic', 'dorian', 'lydian', 'harmonic'] as const;
export type ChimeScale = (typeof CHIME_SCALES)[number];

/** Closed material timbre enum for procedural wind chimes (zero free text). */
export const CHIME_MATERIALS = ['brass', 'glass', 'stone', 'reed'] as const;
export type ChimeMaterial = (typeof CHIME_MATERIALS)[number];

/** Closed artifact kind union. */
export type ArtifactKind = 'bottle' | 'chime';
/** Deterministic lifecycle state for river bottles. */
export type BottleState = 'drifting' | 'beached';

/** Maximum stored river bottles per ring. */
export const MAX_BOTTLES_PER_RING = 32;
/** Maximum stored wind chimes per ring. */
export const MAX_CHIMES_PER_RING = 32;
/** Protected-zone exclusion radius around landmarks and spawn anchors, metres. */
export const ARTIFACT_PROTECTED_RADIUS_M = 35;
/** Maximum reach from player position to place an artifact, metres. */
export const MAX_ARTIFACT_PLACE_REACH_M = 12;

/** HUD marker visibility range for river bottles, metres (4 km). */
export const BOTTLE_VISIBLE_RANGE_M = 4_000;
/** HUD marker visibility range for wind chimes, metres (6 km). */
export const CHIME_VISIBLE_RANGE_M = 6_000;
/** Acoustic audibility range for wind chimes, metres. */
export const CHIME_AUDIBLE_RANGE_M = 180;

/** Minimum stream/river depth required to launch a floating bottle, metres. */
export const BOTTLE_MIN_LAUNCH_DEPTH_M = 0.15;
/** Depth threshold below which a drifting bottle strands onto shore/sandbar, metres. */
export const BOTTLE_BEACH_DEPTH_M = 0.05;
/** Maximum surface water depth allowed beneath a dry-ground wind chime, metres. */
export const CHIME_MAX_WATER_DEPTH_M = 0.4;
/** Flow speed below which water is considered stagnant for bottle advection, m/s. */
export const BOTTLE_MIN_FLOW_SPEED_MPS = 0.05;
/** Maximum advection step speed clamp for river bottles, m/s. */
export const BOTTLE_MAX_STEP_SPEED_MPS = 6.0;
/** Fraction of water flow velocity carried by a floating bottle. */
export const BOTTLE_DRIFT_FACTOR = 0.85;
/** Maximum simulated catch-up interval per single advection pass, seconds. */
export const BOTTLE_CATCHUP_MAX_S = 3_600;
/** Maximum RK2 integration substep size, seconds. */
export const BOTTLE_MAX_SUBSTEP_S = 2;

/** Placement cooldown at 60 Hz sim ticks (10 s). */
export const ARTIFACT_COOLDOWN_TICKS = 600;
/** Sim-seconds to reach full weathering patina (24 sim-hours). */
export const ARTIFACT_WEATHERING_WINDOW_S = 86_400;
/** Maximum op history entries retained per ring snapshot. */
export const ARTIFACT_MAX_OP_HISTORY = 256;

const SCALE_SET = new Set<string>(CHIME_SCALES);
const MATERIAL_SET = new Set<string>(CHIME_MATERIALS);

/** Strict closed-vocabulary check for `ChimeScale` (immune to prototype keys). */
export function isValidChimeScale(raw: unknown): raw is ChimeScale {
  return typeof raw === 'string' && SCALE_SET.has(raw);
}

/** Strict closed-vocabulary check for `ChimeMaterial` (immune to prototype keys). */
export function isValidChimeMaterial(raw: unknown): raw is ChimeMaterial {
  return typeof raw === 'string' && MATERIAL_SET.has(raw);
}

export interface BottleRecord {
  readonly id: string;
  readonly kind: 'bottle';
  readonly originPos: RingPos;
  pos: RingPos;
  readonly phrase: CairnPhrase;
  state: BottleState;
  traveledM: number;
  readonly author: string;
  readonly createdSimS: number;
  lastSimS: number;
  readonly seq: number;
}

export interface ChimeRecord {
  readonly id: string;
  readonly kind: 'chime';
  readonly pos: RingPos;
  readonly scale: ChimeScale;
  readonly material: ChimeMaterial;
  readonly author: string;
  readonly createdSimS: number;
  readonly seq: number;
}

export type ArtifactRecord = BottleRecord | ChimeRecord;

export type ArtifactOp =
  | {
      readonly kind: 'place-bottle';
      readonly seq: number;
      readonly author: string;
      readonly simTimeS: number;
      readonly id: string;
      readonly pos: RingPos;
      readonly phrase: CairnPhrase;
    }
  | {
      readonly kind: 'place-chime';
      readonly seq: number;
      readonly author: string;
      readonly simTimeS: number;
      readonly id: string;
      readonly pos: RingPos;
      readonly scale: ChimeScale;
      readonly material: ChimeMaterial;
    }
  | {
      readonly kind: 'remove';
      readonly seq: number;
      readonly author: string;
      readonly simTimeS: number;
      readonly id: string;
    };

export interface ArtifactSnapshot {
  readonly version: typeof ARTIFACT_SNAPSHOT_VERSION;
  readonly ringKey: RingKey;
  readonly nextSeq: number;
  readonly bottles: readonly BottleRecord[];
  readonly chimes: readonly ChimeRecord[];
  readonly ops: readonly ArtifactOp[];
}

export interface VisibleArtifact {
  readonly artifact: ArtifactRecord;
  readonly distanceM: number;
  /** Deterministic weathering patina in `[0, 1]` (`0` fresh, `1` fully weathered). */
  readonly patina: number;
}

export interface AudibleChime {
  readonly chime: ChimeRecord;
  readonly distanceM: number;
  /** Smooth distance attenuation gain in `(0, 1]` within `CHIME_AUDIBLE_RANGE_M`. */
  readonly gain: number;
  /** Stereo pan in listener camera frame (`[-1, 1]`, `+1` right / `-1` left). */
  readonly pan: number;
  /** Deterministic non-zero uint32 seed for chime tube tuning variation. */
  readonly seed: number;
}

export type ArtifactRejectReason =
  | 'disabled'
  | 'no-ring'
  | 'invalid-kind'
  | 'invalid-phrase'
  | 'invalid-scale'
  | 'invalid-material'
  | 'invalid-pos'
  | 'out-of-bounds'
  | 'out-of-reach'
  | 'cooldown'
  | 'capacity'
  | 'not-in-water'
  | 'shallow-water'
  | 'in-water'
  | 'protected-zone';

export interface PlaceBottleRequest {
  readonly pos: RingPos;
  readonly phrase: CairnPhrase;
  readonly author?: string;
  readonly ignoreCooldown?: boolean;
}

export interface PlaceChimeRequest {
  readonly pos: RingPos;
  readonly scale: ChimeScale;
  readonly material: ChimeMaterial;
  readonly author?: string;
  readonly ignoreCooldown?: boolean;
}

export interface PlaceArtifactOutcome<T extends ArtifactRecord = ArtifactRecord> {
  readonly ok: boolean;
  readonly reason?: ArtifactRejectReason;
  readonly artifact: T | null;
  readonly op: ArtifactOp | null;
}
