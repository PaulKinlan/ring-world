// Shared constants and types for deterministic 30-second crash replays (docs/tasks/sim-crash-replay.md, #181).
import { type RingPos, type RingSpec, SIM_TICK_HZ } from '@arcward/core';
import type { System, ViewMode, World } from '../core/types.ts';

/** Feature flag gating runtime crash-replay recording (`?flags=crash-replay`). */
export const CRASH_REPLAY_FLAG = 'crash-replay';

/** Binary wire format version for `encodeCrashReplay` / `decodeCrashReplay`. */
export const CRASH_REPLAY_FORMAT_VERSION = 1 as const;

/** Number of fixed ticks retained in the 30-second circular buffer (`30 s * 60 Hz = 1,800`). */
export const CRASH_REPLAY_TICKS = 30 * SIM_TICK_HZ;

/**
 * Maximum encoded UTF-8 byte length (base64url characters) produced by `encodeCrashReplay`.
 * Leaves headroom inside `apps/collector`'s `MAX_DATA = 4096` byte error attachment budget.
 */
export const CRASH_REPLAY_MAX_ENCODED_BYTES = 3584;

/** Maximum base64url character length accepted by `decodeCrashReplay` before allocating raw bytes. */
export const CRASH_REPLAY_MAX_DECODE_CHARS = 65_536;

/** Maximum circular buffer capacity and headless replay tick count (30 minutes at 60 Hz). */
export const MAX_REPLAY_BUFFER_CAPACITY = 108_000;

/** Linear quantization scale for `moveX` / `moveY` (`[-1, 1]` -> `Int8 [-120, 120]`; exact for halves/quarters/tenths). */
export const REPLAY_MOVE_QUANT = 120;

/** Sub-pixel quantization scale for per-tick look deltas (`1/16 px`, `Int16` range `±2047.9 px/tick`). */
export const REPLAY_LOOK_QUANT = 16;

/** Sub-pixel quantization scale for per-tick wheel deltas (`1/16 px`, `Int16` range `±2047.9 px/tick`). */
export const REPLAY_WHEEL_QUANT = 16;

/** Exact world snapshot captured at the start of a replay window or discontinuity. */
export interface CrashReplayAnchor {
  readonly v: typeof CRASH_REPLAY_FORMAT_VERSION;
  readonly spec: RingSpec;
  readonly spawn: RingPos;
  readonly look: readonly [number, number];
  readonly timeS: number;
  readonly mode: ViewMode;
  /** Fly speed on the `log10(m/s)` scale (matches `world.fly.speedLog10` and `setFlySpeed`). */
  readonly flySpeed: number;
  /** Ring-buffer logical tick index at which this anchor was captured. */
  readonly tick: number;
  /** `world.tick` at which this anchor was captured. */
  readonly worldTick: number;
  /** Cumulative horizontal look pixels already consumed by `stepWorld` at anchor time. */
  readonly consumedX: number;
  /** Cumulative vertical look pixels already consumed by `stepWorld` at anchor time. */
  readonly consumedY: number;
  /** Optional clock scale (`world.clock.scale`, defaults to `1`). */
  readonly timeScale?: number;
  /** Optional held button mask at anchor time (defaults to `0`, avoids spurious rising edges). */
  readonly initialButtons?: number;
}

/** One quantized tick delta stored in a `CrashReplayTrace`. */
export interface CrashReplayTick {
  readonly buttons: number;
  /** Quantized `moveX` in `[-127, 127]` (reconstructed as `moveX / REPLAY_MOVE_QUANT`). */
  readonly moveX: number;
  /** Quantized `moveY` in `[-127, 127]` (reconstructed as `moveY / REPLAY_MOVE_QUANT`). */
  readonly moveY: number;
  /** Quantized horizontal look delta in `1/16 px` units (`Int16`). */
  readonly dLookX: number;
  /** Quantized vertical look delta in `1/16 px` units (`Int16`). */
  readonly dLookY: number;
  /** Quantized wheel delta in `1/16 px` units (`Int16`). */
  readonly dWheel: number;
  readonly dJumpPresses: number;
  readonly dFlyTogglePresses: number;
  readonly dSurveyPresses: number;
  /** Present only when this tick used a non-default `dtS` differing from `TICK_S`. */
  readonly dtS?: number;
  /** Optional explicit mode override applied before stepping this tick. */
  readonly mode?: ViewMode;
  /** Optional explicit `fly.speedLog10` override applied before stepping this tick. */
  readonly flySpeed?: number;
}

/** Ordered replay snapshot: exact anchor followed by oldest-to-newest quantized ticks. */
export interface CrashReplayTrace {
  readonly anchor: CrashReplayAnchor;
  readonly ticks: readonly CrashReplayTick[];
}

/** Optional mid-tick overrides passed to `InputRingBuffer.record(...)`. */
export interface CrashReplayTickMarkers {
  readonly dtS?: number;
  readonly mode?: ViewMode;
  readonly flySpeed?: number;
}

/** Options for headless deterministic replay (`replayCrashTrace`). */
export interface ReplayCrashTraceOptions {
  /** Flags passed to `createWorld(flags)`. */
  readonly flags?: Iterable<string>;
  /** Optional hook invoked after restoring `trace.anchor` and before stepping ticks (e.g. attach ground). */
  readonly onWorldInit?: (world: World) => void;
}

/** Output of `replayCrashTrace`. */
export interface CrashReplayResult {
  readonly world: World;
  readonly finalPos: RingPos;
  readonly finalLook: readonly [number, number];
  readonly ticksReplayed: number;
}

export type SystemsFactory = () => readonly System[];
