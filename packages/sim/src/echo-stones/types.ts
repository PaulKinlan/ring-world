// Types, closed Tier 1 vocabularies, limits, and op-log contracts for Resonance Echo-Stones
// (docs/tasks/audio-echo-stones.md, docs/design/22-multiplayer.md MP2, #193).
import type { RingKey, RingPos } from '@arcward/core';
import type { CairnPhrase } from '../cairns/phrases.ts';

/** Feature flag enabling Resonance Echo-Stones (`?flags=echo-stones`). */
export const ECHO_STONES_FLAG = 'echo-stones';
/** Snapshot wire format version for private OPFS/IDB persistence. */
export const ECHO_STONE_SNAPSHOT_VERSION = 1;
/** Author tag used for all local single-player ops (`22-multiplayer.md`). */
export const ECHO_STONE_AUTHOR_LOCAL = 'local';

/** Closed acoustic resonator timbre catalog (zero free text, matches `@arcward/audio`). */
export const ECHO_TIMBRES = ['crystal', 'brass', 'basalt', 'reed'] as const;
export type EchoTimbre = (typeof ECHO_TIMBRES)[number];

/** Closed resonant cadence motif catalog (zero free text, matches `@arcward/audio`). */
export const ECHO_CADENCES = [
  'beacon',
  'welcome',
  'warning',
  'wonder',
  'farewell',
  'mystery',
] as const;
export type EchoCadence = (typeof ECHO_CADENCES)[number];

/** Default timbre for Echo-Stone placement. */
export const DEFAULT_ECHO_TIMBRE: EchoTimbre = 'crystal';
/** Default cadence motif for Echo-Stone placement. */
export const DEFAULT_ECHO_CADENCE: EchoCadence = 'beacon';

/** Maximum stored Echo-Stones per ring. */
export const MAX_ECHO_STONES_PER_RING = 24;
/** Maximum arm reach from player position to place an Echo-Stone, metres. */
export const MAX_ECHO_STONE_PLACE_REACH_M = 12;
/** Protected-zone exclusion radius around notable landmarks and spawn anchors, metres. */
export const ECHO_STONE_PROTECTED_RADIUS_M = 35;
/** Maximum surface water depth permitted beneath an Echo-Stone, metres. */
export const ECHO_STONE_MAX_WATER_DEPTH_M = 0.4;
/** Placement cooldown at 60 Hz sim ticks (10 s). */
export const ECHO_STONE_COOLDOWN_TICKS = 600;
/** Sim-seconds to reach full weathering patina (72 sim-hours = 259,200 s). */
export const ECHO_STONE_WEATHERING_WINDOW_S = 259_200;
/** Maximum op history entries retained per ring snapshot. */
export const ECHO_STONE_MAX_OP_HISTORY = 512;

/** Maximum proximity hum discovery range, metres. */
export const ECHO_STONE_PROXIMITY_HUM_RANGE_M = 48;
/** Maximum acoustic audible range, metres. */
export const ECHO_STONE_AUDIBLE_RANGE_M = 64;

const TIMBRE_INDEX = new Map<string, number>(ECHO_TIMBRES.map((v, i) => [v, i]));
const CADENCE_INDEX = new Map<string, number>(ECHO_CADENCES.map((v, i) => [v, i]));

/** Strict Map-backed validator for `EchoTimbre` (prototype-pollution safe). */
export function isValidEchoTimbre(raw: unknown): raw is EchoTimbre {
  return typeof raw === 'string' && TIMBRE_INDEX.has(raw);
}

/** Strict Map-backed validator for `EchoCadence` (prototype-pollution safe). */
export function isValidEchoCadence(raw: unknown): raw is EchoCadence {
  return typeof raw === 'string' && CADENCE_INDEX.has(raw);
}

export interface EchoStoneRecord {
  readonly id: string;
  readonly pos: RingPos;
  readonly timbre: EchoTimbre;
  readonly cadence: EchoCadence;
  readonly phrase: CairnPhrase;
  readonly author: string;
  readonly createdSimS: number;
  readonly seq: number;
}

export type EchoStoneOp =
  | {
      readonly kind: 'place';
      readonly seq: number;
      readonly author: string;
      readonly simTimeS: number;
      readonly id: string;
      readonly pos: RingPos;
      readonly timbre: EchoTimbre;
      readonly cadence: EchoCadence;
      readonly phrase: CairnPhrase;
    }
  | {
      readonly kind: 'remove';
      readonly seq: number;
      readonly author: string;
      readonly simTimeS: number;
      readonly id: string;
    };

export interface EchoStoneSnapshot {
  readonly version: typeof ECHO_STONE_SNAPSHOT_VERSION;
  readonly ringKey: RingKey;
  readonly nextSeq: number;
  readonly stones: readonly EchoStoneRecord[];
  readonly ops: readonly EchoStoneOp[];
}

export interface NearbyEchoStone {
  readonly stone: EchoStoneRecord;
  readonly distanceM: number;
  /** Deterministic weathering patina in `[0, 1]` (`0` fresh, `1` fully weathered). */
  readonly patina: number;
}

export type EchoStoneRejectReason =
  | 'disabled'
  | 'no-ring'
  | 'invalid-timbre'
  | 'invalid-cadence'
  | 'invalid-phrase'
  | 'invalid-pos'
  | 'out-of-bounds'
  | 'out-of-reach'
  | 'cooldown'
  | 'capacity'
  | 'in-water'
  | 'protected-zone';

export interface PlaceEchoStoneRequest {
  readonly pos: RingPos;
  readonly timbre: EchoTimbre;
  readonly cadence: EchoCadence;
  readonly phrase: CairnPhrase;
  /** Optional author override (defaults to `'local'`). */
  readonly author?: string;
  /** Skip placement cooldown check (for deterministic tests / replay). */
  readonly ignoreCooldown?: boolean;
}

export interface PlaceEchoStoneOutcome {
  readonly ok: boolean;
  readonly reason: EchoStoneRejectReason | null;
  readonly stone: EchoStoneRecord | null;
  readonly op: EchoStoneOp | null;
}
