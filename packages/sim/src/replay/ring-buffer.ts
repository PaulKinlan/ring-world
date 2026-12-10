// Pre-allocated zero-allocation circular buffer for 30-second quantized input crash replays (#181).
import type { InputState, RingSpec } from '@arcward/core';
import { type LookConsumed, TICK_S } from '../core/sim.ts';
import type { ViewMode, World } from '../core/types.ts';
import {
  CRASH_REPLAY_FORMAT_VERSION,
  CRASH_REPLAY_TICKS,
  type CrashReplayAnchor,
  type CrashReplayTick,
  type CrashReplayTickMarkers,
  type CrashReplayTrace,
  MAX_REPLAY_BUFFER_CAPACITY,
  REPLAY_LOOK_QUANT,
  REPLAY_MOVE_QUANT,
  REPLAY_WHEEL_QUANT,
} from './types.ts';

const I8_MIN = -120;
const I8_MAX = 120;
const I16_MIN = -32768;
const I16_MAX = 32767;
const U8_MAX = 255;
const U16_MAX = 65535;
const DT_DEFAULT_EPS = 1e-9;

const MARKER_HAS_MODE = 1 << 0;
const MARKER_MODE_FLY = 1 << 1;
const MARKER_HAS_FLY_SPEED = 1 << 2;

const EPOCH_SLOTS = 8;

interface MutableAnchor {
  valid: boolean;
  spec: RingSpec | null;
  ts0: number;
  s: number;
  u: number;
  h: number;
  yaw: number;
  pitch: number;
  timeS: number;
  timeScale: number;
  mode: ViewMode;
  flySpeed: number;
  tick: number;
  worldTick: number;
  consumedX: number;
  consumedY: number;
  initialButtons: number;
}

function emptyMutableAnchor(): MutableAnchor {
  return {
    valid: false,
    spec: null,
    ts0: 0,
    s: 0,
    u: 0,
    h: 0,
    yaw: 0,
    pitch: 0,
    timeS: 0,
    timeScale: 1,
    mode: 'walk',
    flySpeed: 1,
    tick: 0,
    worldTick: 0,
    consumedX: 0,
    consumedY: 0,
    initialButtons: 0,
  };
}

function writeAnchorInto(src: CrashReplayAnchor, dst: MutableAnchor): void {
  if (
    !src ||
    typeof src !== 'object' ||
    Array.isArray(src) ||
    !src.spec ||
    typeof src.spec !== 'object' ||
    Array.isArray(src.spec)
  ) {
    throw new TypeError('InputRingBuffer.reset requires a valid CrashReplayAnchor with spec');
  }
  const spawn = src.spawn;
  const look = src.look;
  dst.valid = true;
  dst.spec = src.spec;
  dst.ts0 = spawn && Number.isFinite(spawn.ts0) ? spawn.ts0 : 0;
  dst.s = spawn && Number.isFinite(spawn.s) ? spawn.s : 0;
  dst.u = spawn && Number.isFinite(spawn.u) ? spawn.u : 0;
  dst.h = spawn && Number.isFinite(spawn.h) ? spawn.h : 0;
  dst.yaw = look && Number.isFinite(look[0]) ? look[0] : 0;
  dst.pitch = look && Number.isFinite(look[1]) ? look[1] : 0;
  dst.timeS = Number.isFinite(src.timeS) ? src.timeS : 0;
  dst.timeScale = src.timeScale !== undefined && Number.isFinite(src.timeScale) ? src.timeScale : 1;
  dst.mode = src.mode === 'fly' ? 'fly' : 'walk';
  dst.flySpeed = Number.isFinite(src.flySpeed) ? src.flySpeed : 1;
  dst.tick = Number.isFinite(src.tick) ? Math.max(0, Math.trunc(src.tick)) : 0;
  dst.worldTick = Number.isFinite(src.worldTick) ? Math.max(0, Math.trunc(src.worldTick)) : 0;
  dst.consumedX = Number.isFinite(src.consumedX) ? src.consumedX : 0;
  dst.consumedY = Number.isFinite(src.consumedY) ? src.consumedY : 0;
  dst.initialButtons =
    src.initialButtons !== undefined && Number.isFinite(src.initialButtons)
      ? (src.initialButtons >>> 0) & U16_MAX
      : 0;
}

function copyWorldToMutableAnchor(
  world: World,
  spec: RingSpec,
  logicalTick: number,
  dst: MutableAnchor,
): void {
  const pos = world.view?.pos;
  const curInput = world.input?.cur;
  dst.valid = true;
  dst.spec = spec;
  dst.ts0 = pos && Number.isFinite(pos.ts0) ? pos.ts0 : 0;
  dst.s = pos && Number.isFinite(pos.s) ? pos.s : 0;
  dst.u = pos && Number.isFinite(pos.u) ? pos.u : 0;
  dst.h = pos && Number.isFinite(pos.h) ? pos.h : 0;
  dst.yaw = world.view && Number.isFinite(world.view.yaw) ? world.view.yaw : 0;
  dst.pitch = world.view && Number.isFinite(world.view.pitch) ? world.view.pitch : 0;
  dst.timeS = world.clock && Number.isFinite(world.clock.timeS) ? world.clock.timeS : 0;
  dst.timeScale = world.clock && Number.isFinite(world.clock.scale) ? world.clock.scale : 1;
  dst.mode = world.view?.mode === 'fly' ? 'fly' : 'walk';
  dst.flySpeed = world.fly && Number.isFinite(world.fly.speedLog10) ? world.fly.speedLog10 : 1;
  dst.tick = Number.isFinite(logicalTick) ? Math.max(0, Math.trunc(logicalTick)) : 0;
  dst.worldTick = Number.isFinite(world.tick) ? Math.max(0, Math.trunc(world.tick)) : 0;
  dst.consumedX = curInput && Number.isFinite(curInput.lookAccumX) ? curInput.lookAccumX : 0;
  dst.consumedY = curInput && Number.isFinite(curInput.lookAccumY) ? curInput.lookAccumY : 0;
  dst.initialButtons = curInput ? (curInput.buttons >>> 0) & U16_MAX : 0;
}

function materializeAnchor(src: MutableAnchor): CrashReplayAnchor {
  if (!src.valid || !src.spec) {
    throw new Error('InputRingBuffer has no valid anchor; call reset(anchor) before snapshot()');
  }
  return {
    v: CRASH_REPLAY_FORMAT_VERSION,
    spec: src.spec,
    spawn: { ts0: src.ts0, s: src.s, u: src.u, h: src.h },
    look: [src.yaw, src.pitch],
    timeS: src.timeS,
    mode: src.mode,
    flySpeed: src.flySpeed,
    tick: src.tick,
    worldTick: src.worldTick,
    consumedX: src.consumedX,
    consumedY: src.consumedY,
    timeScale: src.timeScale,
    initialButtons: src.initialButtons,
  };
}

function quantizeMove(v: number): number {
  if (!Number.isFinite(v) || v === 0) return 0;
  const clamped = Math.max(-1, Math.min(1, v));
  return Math.max(I8_MIN, Math.min(I8_MAX, Math.round(clamped * REPLAY_MOVE_QUANT)));
}

function clampI16(q: number): number {
  if (!Number.isFinite(q)) return 0;
  return Math.max(I16_MIN, Math.min(I16_MAX, q));
}

const quantScratch = { q: 0, rem: 0 };

function quantizeDeltaWithResidualInto(
  delta: number,
  residual: number,
  scale: number,
  out: { q: number; rem: number },
): void {
  const total = delta + residual;
  if (!Number.isFinite(total)) {
    out.q = delta > 0 ? I16_MAX : delta < 0 ? I16_MIN : 0;
    out.rem = 0;
    return;
  }
  const scaled = total * scale;
  if (!Number.isFinite(scaled) || scaled >= I16_MAX || scaled <= I16_MIN) {
    out.q = scaled >= I16_MAX ? I16_MAX : scaled <= I16_MIN ? I16_MIN : 0;
    // Drop overflow debt on saturation so residual only ever carries sub-quantum rounding error.
    out.rem = 0;
    return;
  }
  const q = clampI16(Math.round(scaled));
  const rem = total - q / scale;
  out.q = q;
  out.rem = Number.isFinite(rem) ? rem : 0;
}

function clampU8(n: number): number {
  if (!Number.isFinite(n) || n <= 0) return 0;
  return n >= U8_MAX ? U8_MAX : n | 0;
}

/**
 * Captures a `CrashReplayAnchor` from the current `World` and `LookConsumed` state.
 * Call before starting recording and after any discontinuity (`setRing`, `teleport`, `setMode`,
 * `setTimeScale`, `debugHop`).
 */
export function captureCrashReplayAnchor(
  world: World,
  consumed: Readonly<LookConsumed>,
  logicalTick = 0,
): CrashReplayAnchor {
  if (!world?.ring || typeof world.ring !== 'object' || Array.isArray(world.ring)) {
    throw new Error('cannot capture crash replay anchor before world.ring is set');
  }
  const pos = world.view?.pos;
  const curInput = world.input?.cur;
  const cx = consumed && Number.isFinite(consumed.x) ? consumed.x : 0;
  const cy = consumed && Number.isFinite(consumed.y) ? consumed.y : 0;
  return {
    v: CRASH_REPLAY_FORMAT_VERSION,
    spec: world.ring,
    spawn: {
      ts0: pos && Number.isFinite(pos.ts0) ? pos.ts0 : 0,
      s: pos && Number.isFinite(pos.s) ? pos.s : 0,
      u: pos && Number.isFinite(pos.u) ? pos.u : 0,
      h: pos && Number.isFinite(pos.h) ? pos.h : 0,
    },
    look: [
      world.view && Number.isFinite(world.view.yaw) ? world.view.yaw : 0,
      world.view && Number.isFinite(world.view.pitch) ? world.view.pitch : 0,
    ],
    timeS: world.clock && Number.isFinite(world.clock.timeS) ? world.clock.timeS : 0,
    mode: world.view?.mode === 'fly' ? 'fly' : 'walk',
    flySpeed: world.fly && Number.isFinite(world.fly.speedLog10) ? world.fly.speedLog10 : 1,
    tick: Number.isFinite(logicalTick) ? Math.max(0, Math.trunc(logicalTick)) : 0,
    worldTick: Number.isFinite(world.tick) ? Math.max(0, Math.trunc(world.tick)) : 0,
    consumedX: cx,
    consumedY: cy,
    timeScale: world.clock && Number.isFinite(world.clock.scale) ? world.clock.scale : 1,
    initialButtons: curInput ? (curInput.buttons >>> 0) & U16_MAX : 0,
  };
}

/**
 * Zero-allocation 30-second circular buffer of quantized `InputState` deltas plus periodic
 * pre-allocated epoch anchors so snapshots always start from an exact world state even after
 * wrapping past `CRASH_REPLAY_TICKS` (1,800 ticks).
 */
export class InputRingBuffer {
  readonly capacity: number;
  readonly #epochInterval: number;

  readonly #buttons: Uint16Array;
  readonly #moveX: Int8Array;
  readonly #moveY: Int8Array;
  readonly #dLookX: Int16Array;
  readonly #dLookY: Int16Array;
  readonly #dWheel: Int16Array;
  readonly #dJump: Uint8Array;
  readonly #dFly: Uint8Array;
  readonly #dSurvey: Uint8Array;
  readonly #dtS: Float32Array;
  readonly #markerFlags: Uint8Array;
  readonly #markerFlySpeed: Float32Array;

  readonly #baseAnchor: MutableAnchor = emptyMutableAnchor();
  readonly #epochs: readonly MutableAnchor[];
  #epochWrite = 0;

  #writeIdx = 0;
  #count = 0;
  #totalTicks = 0;

  #resLookX = 0;
  #resLookY = 0;
  #resWheel = 0;

  #hasPrevCounters = false;
  #prevJump = 0;
  #prevFly = 0;
  #prevSurvey = 0;

  constructor(capacity: number = CRASH_REPLAY_TICKS) {
    if (!Number.isInteger(capacity) || capacity < 1 || capacity > MAX_REPLAY_BUFFER_CAPACITY) {
      throw new RangeError(
        `InputRingBuffer capacity must be an integer in 1..${MAX_REPLAY_BUFFER_CAPACITY}, got ${capacity}`,
      );
    }
    this.capacity = capacity;
    this.#epochInterval = Math.max(1, Math.floor(capacity / 6));

    this.#buttons = new Uint16Array(capacity);
    this.#moveX = new Int8Array(capacity);
    this.#moveY = new Int8Array(capacity);
    this.#dLookX = new Int16Array(capacity);
    this.#dLookY = new Int16Array(capacity);
    this.#dWheel = new Int16Array(capacity);
    this.#dJump = new Uint8Array(capacity);
    this.#dFly = new Uint8Array(capacity);
    this.#dSurvey = new Uint8Array(capacity);
    this.#dtS = new Float32Array(capacity);
    this.#markerFlags = new Uint8Array(capacity);
    this.#markerFlySpeed = new Float32Array(capacity);

    const epochSlots = Math.max(EPOCH_SLOTS, Math.ceil(capacity / this.#epochInterval) + 1);
    const epochs: MutableAnchor[] = [];
    for (let i = 0; i < epochSlots; i++) epochs.push(emptyMutableAnchor());
    this.#epochs = epochs;
  }

  /** Number of ticks currently retained in the circular buffer (`0..capacity`). */
  get length(): number {
    return this.#count;
  }

  /** Total ticks recorded since the last `reset()`. */
  get totalTicks(): number {
    return this.#totalTicks;
  }

  /** True once `reset(anchor)` has installed a valid anchor. */
  get hasAnchor(): boolean {
    return this.#baseAnchor.valid;
  }

  /** Clears recorded ticks and installs a new exact anchor (zero heap allocation). */
  reset(anchor: CrashReplayAnchor): void {
    writeAnchorInto(anchor, this.#baseAnchor);
    for (let i = 0; i < this.#epochs.length; i++) {
      (this.#epochs[i] as MutableAnchor).valid = false;
    }
    this.#epochWrite = 0;
    this.#writeIdx = 0;
    this.#count = 0;
    this.#totalTicks = 0;
    this.#resLookX = 0;
    this.#resLookY = 0;
    this.#resWheel = 0;
    this.#hasPrevCounters = false;
    this.#prevJump = 0;
    this.#prevFly = 0;
    this.#prevSurvey = 0;
  }

  /**
   * Records one fixed tick's quantized input deltas in O(1) time with zero heap allocations.
   * Call immediately after `stepWorld(...)` so periodic epoch checkpoints capture exact post-tick
   * (= next pre-tick) world state.
   */
  record(
    world: World,
    input: InputState,
    lookDx: number,
    lookDy: number,
    dWheel: number,
    dtOrMarkers?: number | CrashReplayTickMarkers,
  ): void {
    if (!world || !input) return;
    const idx = this.#writeIdx;

    if (!this.#hasPrevCounters) {
      if (world.input?.primed && world.input.prev) {
        this.#prevJump = world.input.prev.jumpPresses >>> 0;
        this.#prevFly = world.input.prev.flyTogglePresses >>> 0;
        this.#prevSurvey = world.input.prev.surveyPresses >>> 0;
      } else {
        this.#prevJump = 0;
        this.#prevFly = 0;
        this.#prevSurvey = 0;
      }
      this.#hasPrevCounters = true;
    }

    const curJump = input.jumpPresses >>> 0;
    const curFly = input.flyTogglePresses >>> 0;
    const curSurvey = input.surveyPresses >>> 0;
    const dJump = clampU8((curJump - this.#prevJump) >>> 0);
    const dFly = clampU8((curFly - this.#prevFly) >>> 0);
    const dSurvey = clampU8((curSurvey - this.#prevSurvey) >>> 0);
    this.#prevJump = curJump;
    this.#prevFly = curFly;
    this.#prevSurvey = curSurvey;

    const cleanDx = Number.isFinite(lookDx) ? lookDx : 0;
    const cleanDy = Number.isFinite(lookDy) ? lookDy : 0;
    const cleanDw = Number.isFinite(dWheel) ? dWheel : 0;

    quantizeDeltaWithResidualInto(cleanDx, this.#resLookX, REPLAY_LOOK_QUANT, quantScratch);
    const qx = quantScratch.q;
    this.#resLookX = quantScratch.rem;

    quantizeDeltaWithResidualInto(cleanDy, this.#resLookY, REPLAY_LOOK_QUANT, quantScratch);
    const qy = quantScratch.q;
    this.#resLookY = quantScratch.rem;

    quantizeDeltaWithResidualInto(cleanDw, this.#resWheel, REPLAY_WHEEL_QUANT, quantScratch);
    const qw = quantScratch.q;
    this.#resWheel = quantScratch.rem;

    this.#buttons[idx] = (input.buttons >>> 0) & U16_MAX;
    this.#moveX[idx] = quantizeMove(input.moveX);
    this.#moveY[idx] = quantizeMove(input.moveY);
    this.#dLookX[idx] = qx;
    this.#dLookY[idx] = qy;
    this.#dWheel[idx] = qw;
    this.#dJump[idx] = dJump;
    this.#dFly[idx] = dFly;
    this.#dSurvey[idx] = dSurvey;

    let dtVal = 0;
    let mFlags = 0;
    let mFlySpeed = 0;
    if (typeof dtOrMarkers === 'number') {
      const f32Dt = Math.fround(dtOrMarkers);
      if (Number.isFinite(f32Dt) && f32Dt > 0 && Math.abs(dtOrMarkers - TICK_S) > DT_DEFAULT_EPS) {
        dtVal = f32Dt;
      }
    } else if (dtOrMarkers != null && typeof dtOrMarkers === 'object') {
      const dt = dtOrMarkers.dtS;
      if (dt !== undefined) {
        const f32Dt = Math.fround(dt);
        if (Number.isFinite(f32Dt) && f32Dt > 0 && Math.abs(dt - TICK_S) > DT_DEFAULT_EPS) {
          dtVal = f32Dt;
        }
      }
      if (dtOrMarkers.mode !== undefined) {
        mFlags |= MARKER_HAS_MODE;
        if (dtOrMarkers.mode === 'fly') mFlags |= MARKER_MODE_FLY;
      }
      if (
        dtOrMarkers.flySpeed !== undefined &&
        Number.isFinite(Math.fround(dtOrMarkers.flySpeed))
      ) {
        mFlags |= MARKER_HAS_FLY_SPEED;
        mFlySpeed = Math.fround(dtOrMarkers.flySpeed);
      }
    }
    this.#dtS[idx] = dtVal;
    this.#markerFlags[idx] = mFlags;
    this.#markerFlySpeed[idx] = mFlySpeed;

    this.#writeIdx = idx + 1 === this.capacity ? 0 : idx + 1;
    if (this.#count < this.capacity) this.#count++;
    this.#totalTicks++;

    if (this.#totalTicks % this.#epochInterval === 0 && world.ring != null) {
      const slot = this.#epochs[this.#epochWrite] as MutableAnchor;
      copyWorldToMutableAnchor(world, world.ring, this.#baseAnchor.tick + this.#totalTicks, slot);
      this.#epochWrite = this.#epochWrite + 1 === this.#epochs.length ? 0 : this.#epochWrite + 1;
    }
  }

  /**
   * Materializes an ordered `[anchor, ticks...]` trace from the oldest valid exact anchor
   * still inside the circular buffer window up to the most recently recorded tick.
   */
  snapshot(): CrashReplayTrace {
    if (!this.#baseAnchor.valid || !this.#baseAnchor.spec) {
      throw new Error('InputRingBuffer has no valid anchor; call reset(anchor) before snapshot()');
    }

    const baseLogicalTick = this.#baseAnchor.tick;
    const latestLogicalTick = baseLogicalTick + this.#totalTicks;
    const oldestRetainedTick = latestLogicalTick - this.#count;

    let chosen: MutableAnchor = this.#baseAnchor;
    if (this.#baseAnchor.tick < oldestRetainedTick) {
      // Base anchor rolled off the circular buffer: select the oldest valid epoch anchor inside the window.
      let best: MutableAnchor | null = null;
      for (let i = 0; i < this.#epochs.length; i++) {
        const ep = this.#epochs[i] as MutableAnchor;
        if (!ep.valid || ep.tick < oldestRetainedTick || ep.tick > latestLogicalTick) continue;
        if (!best || ep.tick < best.tick) best = ep;
      }
      if (!best) {
        throw new Error('InputRingBuffer wrapped without a valid epoch anchor inside the window');
      }
      chosen = best;
    }

    const tickCount = latestLogicalTick - chosen.tick;
    const ticks: CrashReplayTick[] = new Array<CrashReplayTick>(tickCount);
    const oldestRingIdx = this.#count < this.capacity ? 0 : this.#writeIdx;
    const skipFromOldest = chosen.tick - oldestRetainedTick;

    for (let i = 0; i < tickCount; i++) {
      const slot = (oldestRingIdx + skipFromOldest + i) % this.capacity;
      const dt = this.#dtS[slot] ?? 0;
      const mf = this.#markerFlags[slot] ?? 0;
      const entry: {
        buttons: number;
        moveX: number;
        moveY: number;
        dLookX: number;
        dLookY: number;
        dWheel: number;
        dJumpPresses: number;
        dFlyTogglePresses: number;
        dSurveyPresses: number;
        dtS?: number;
        mode?: ViewMode;
        flySpeed?: number;
      } = {
        buttons: this.#buttons[slot] ?? 0,
        moveX: this.#moveX[slot] ?? 0,
        moveY: this.#moveY[slot] ?? 0,
        dLookX: this.#dLookX[slot] ?? 0,
        dLookY: this.#dLookY[slot] ?? 0,
        dWheel: this.#dWheel[slot] ?? 0,
        dJumpPresses: this.#dJump[slot] ?? 0,
        dFlyTogglePresses: this.#dFly[slot] ?? 0,
        dSurveyPresses: this.#dSurvey[slot] ?? 0,
      };
      if (Number.isFinite(dt) && dt > 0) entry.dtS = dt;
      if ((mf & MARKER_HAS_MODE) !== 0) {
        entry.mode = (mf & MARKER_MODE_FLY) !== 0 ? 'fly' : 'walk';
      }
      if ((mf & MARKER_HAS_FLY_SPEED) !== 0) {
        const fs = this.#markerFlySpeed[slot] ?? 1;
        if (Number.isFinite(fs)) entry.flySpeed = fs;
      }
      ticks[i] = entry;
    }

    return {
      anchor: materializeAnchor(chosen),
      ticks,
    };
  }
}
