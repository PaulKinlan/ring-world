// The shapes every sim system shares. Systems live in `src/<name>/system.ts` and export
// `system`; the loop finds them by folder scan (core/systems.ts), so adding one never
// edits a list.
import type { InputState, PathKeyframe, RingPos, RingSpec, SimToMain } from '@arcward/core';

/** One step of game logic, run every tick in ascending `order` (ties broken by name). */
export interface System {
  readonly name: string;
  readonly order: number;
  tick(world: World, dtS: number): void;
}

export type ViewMode = 'walk' | 'fly';

/** The player's view: where the camera is and where it looks. Sim owns it; render reads it. */
export interface View {
  /** Normalised position (0 <= s < 64), float64. Systems move it in place. */
  pos: RingPos;
  /** Position at the start of this tick, for render's interpolation. Set by the loop. */
  prev: RingPos;
  /** Radians: yaw 0 = +s, positive toward +u; pitch up positive. */
  yaw: number;
  pitch: number;
  fovRad: number;
  mode: ViewMode;
}

/** Input as this tick sees it: the latest snapshot and the one the previous tick used. */
export interface TickInput {
  cur: InputState;
  prev: InputState;
  /** False until the first tick: then `prev` is set equal to `cur`, so totals that built
   * up before the sim started (wheel, look) are not read as one huge movement. */
  primed: boolean;
}

/** A scripted camera path in progress (`followPath`). */
export interface PathState {
  keyframes: PathKeyframe[];
  /** Ticks since the path started; path time is ticks × dtS (not the wall clock). */
  ticks: number;
  /** Set on the tick the last keyframe is reached; the path is cleared after that tick's systems. */
  done: boolean;
}

/** Game time. Float64 seconds since the ring's epoch. */
export interface Clock {
  timeS: number;
  /** 0 (paused) to MAX_TIME_SCALE. Scales game time only, never movement. */
  scale: number;
}

/** Live controllable ring spin & simulated gravity state (derived cleanly from RingSpec + setSpin). */
export interface SpinState {
  spinMps: number;
  omegaRadS: number;
  gravityG: number;
  rotationS: number;
  nominalSpinMps: number;
  effectiveG: number;
}

/** Fly camera state that outlives a tick. */
export interface FlyState {
  /** log10 of speed in m/s, 0 (1 m/s) to 6 (1,000 km/s). */
  speedLog10: number;
}

/** Everything a system can read or change. One per sim worker. */
export interface World {
  /** Ticks run since the worker started. */
  tick: number;
  flags: ReadonlySet<string>;
  /** Null until main sends `setRing`. Systems that need the ring do nothing without it. */
  ring: RingSpec | null;
  /** Verified shared viewer's land snapshot. Absent means unknown, not unclaimed. */
  canBuildOnLand?: (cell: Readonly<RingPos>, owner: string) => boolean;
  clock: Clock;
  spin: SpinState;
  view: View;
  input: TickInput;
  path: PathState | null;
  fly: FlyState;
  /** Messages for main, sent by the worker after the tick (`pathDone`, `survey`, ...). */
  outbox: SimOutMessage[];
}

/** What a system may queue for main. `view` is sent by the worker itself, at most twice a second. */
export type SimOutMessage = Exclude<SimToMain, { type: 'view' | 'ready' }>;
