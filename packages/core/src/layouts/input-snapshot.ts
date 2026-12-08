// InputSnapshot: written by the main thread (@arcward/input), read by sim and render.
// Totals only ever increase, so readers take differences and nothing is reset across threads.
import { beginWrite, endWrite, readConsistent, type SnapshotViews } from './seqlock.ts';

/** Byte offsets. seq is an Int32 at 0. */
export const INPUT_OFFSETS = {
  seq: 0,
  buttons: 4, // u32 bit mask, see INPUT_BUTTONS
  timeMs: 8, // f64, performance.now() of the last event
  moveX: 16, // f32, -1..1, strafe (+u)
  moveY: 20, // f32, -1..1, forward
  lookAccumX: 24, // f64, total horizontal pointer movement, pixels
  lookAccumY: 32, // f64, total vertical pointer movement, pixels
  wheelAccum: 40, // f64, total wheel movement (fly speed)
  jumpPresses: 48, // u32, wrapping monotonic discrete jump press count
  flyTogglePresses: 52, // u32, wrapping monotonic discrete fly-toggle press count
  surveyPresses: 56, // u32, wrapping monotonic discrete survey press count
} as const;
export const INPUT_SNAPSHOT_BYTES = 64;

export const INPUT_BUTTONS = {
  run: 1 << 0,
  jump: 1 << 1,
  flyToggle: 1 << 2,
  survey: 1 << 3,
  crouch: 1 << 4,
  pointerLocked: 1 << 5,
} as const;

export interface InputState {
  buttons: number;
  timeMs: number;
  moveX: number;
  moveY: number;
  lookAccumX: number;
  lookAccumY: number;
  wheelAccum: number;
  /** Wrapping uint32 count of discrete jump presses; readers take `(cur - prev) >>> 0`. */
  jumpPresses: number;
  /** Wrapping uint32 count of discrete fly-toggle presses; readers take `(cur - prev) >>> 0`. */
  flyTogglePresses: number;
  /** Wrapping uint32 count of discrete survey presses; readers take `(cur - prev) >>> 0`. */
  surveyPresses: number;
}

export function emptyInputState(): InputState {
  return {
    buttons: 0,
    timeMs: 0,
    moveX: 0,
    moveY: 0,
    lookAccumX: 0,
    lookAccumY: 0,
    wheelAccum: 0,
    jumpPresses: 0,
    flyTogglePresses: 0,
    surveyPresses: 0,
  };
}

const O = INPUT_OFFSETS;

export function writeInput(v: SnapshotViews, s: InputState): void {
  beginWrite(v);
  v.u32[O.buttons / 4] = s.buttons >>> 0;
  v.f64[O.timeMs / 8] = s.timeMs;
  v.f32[O.moveX / 4] = s.moveX;
  v.f32[O.moveY / 4] = s.moveY;
  v.f64[O.lookAccumX / 8] = s.lookAccumX;
  v.f64[O.lookAccumY / 8] = s.lookAccumY;
  v.f64[O.wheelAccum / 8] = s.wheelAccum;
  v.u32[O.jumpPresses / 4] = s.jumpPresses >>> 0;
  v.u32[O.flyTogglePresses / 4] = s.flyTogglePresses >>> 0;
  v.u32[O.surveyPresses / 4] = s.surveyPresses >>> 0;
  endWrite(v);
}

/** Fills `out`; returns false (leaving `out` untouched or partly read) if no consistent read was possible. */
export function readInput(v: SnapshotViews, out: InputState): boolean {
  return readConsistent(v, () => {
    out.buttons = v.u32[O.buttons / 4] ?? 0;
    out.timeMs = v.f64[O.timeMs / 8] ?? 0;
    out.moveX = v.f32[O.moveX / 4] ?? 0;
    out.moveY = v.f32[O.moveY / 4] ?? 0;
    out.lookAccumX = v.f64[O.lookAccumX / 8] ?? 0;
    out.lookAccumY = v.f64[O.lookAccumY / 8] ?? 0;
    out.wheelAccum = v.f64[O.wheelAccum / 8] ?? 0;
    out.jumpPresses = v.u32[O.jumpPresses / 4] ?? 0;
    out.flyTogglePresses = v.u32[O.flyTogglePresses / 4] ?? 0;
    out.surveyPresses = v.u32[O.surveyPresses / 4] ?? 0;
  });
}
