// ViewSnapshot: written by sim every tick, read by render (and main for the URL).
// Positions are float64, never float32 (21, precision rule 1).
import { beginWrite, endWrite, readConsistent, type SnapshotViews } from './seqlock.ts';

export const VIEW_OFFSETS = {
  seq: 0,
  tick: 4, // u32
  timeS: 8, // f64 game time
  ts0: 16, // f64 position: level-0 tile index
  s: 24, // f64 offset in tile
  u: 32, // f64
  h: 40, // f64
  prevTs0: 48, // f64 position at the previous tick, for interpolation
  prevS: 56,
  prevU: 64,
  prevH: 72,
  lookConsumedX: 80, // f64: input lookAccumX already folded into yaw
  lookConsumedY: 88, // f64: input lookAccumY already folded into pitch
  yaw: 96, // f32 radians
  pitch: 100, // f32 radians
  fovRad: 104, // f32 vertical field of view
  mode: 108, // u32, see VIEW_MODE
  tickTimeMs: 112, // f64 epoch ms when this tick was written, see tickTimeMs below
} as const;
export const VIEW_SNAPSHOT_BYTES = 128;

export const VIEW_MODE = { walk: 0, fly: 1 } as const;

/** Fixed sim tick rate (21). Render interpolates between ticks. */
export const SIM_TICK_HZ = 60;
export const SIM_TICK_MS = 1000 / SIM_TICK_HZ;

/**
 * Look convention shared by sim and render. Render adds the input it has seen but sim
 * has not yet folded in (`lookAccum - lookConsumed`) on top of sim's yaw and pitch, so
 * both sides must use exactly this:
 *
 *   yaw   += dx * LOOK_RAD_PER_PX   (pointer right turns toward +u)
 *   pitch -= dy * LOOK_RAD_PER_PX   (pointer down looks down)
 *   pitch is clamped to +-LOOK_PITCH_LIMIT_RAD
 *
 * A user sensitivity setting, when one exists, scales pixels in `input` before they
 * reach `lookAccum`, never here.
 */
export const LOOK_RAD_PER_PX = 0.0025;
export const LOOK_PITCH_LIMIT_RAD = Math.PI / 2 - 0.01;

export interface ViewState {
  tick: number;
  timeS: number;
  ts0: number;
  s: number;
  u: number;
  h: number;
  prevTs0: number;
  prevS: number;
  prevU: number;
  prevH: number;
  lookConsumedX: number;
  lookConsumedY: number;
  yaw: number;
  pitch: number;
  fovRad: number;
  mode: number;
  /**
   * Epoch milliseconds when sim wrote this tick: `performance.timeOrigin +
   * performance.now()` in the sim worker (obs `nowEpoch()`). Not bare
   * `performance.now()`: every worker has its own time origin, so only epoch values
   * compare across threads.
   */
  tickTimeMs: number;
}

export function emptyViewState(): ViewState {
  return {
    tick: 0,
    timeS: 0,
    ts0: 0,
    s: 0,
    u: 0,
    h: 0,
    prevTs0: 0,
    prevS: 0,
    prevU: 0,
    prevH: 0,
    lookConsumedX: 0,
    lookConsumedY: 0,
    yaw: 0,
    pitch: 0,
    fovRad: 1.2,
    mode: 0,
    tickTimeMs: 0,
  };
}

const O = VIEW_OFFSETS;
const F64 = [
  'timeS',
  'ts0',
  's',
  'u',
  'h',
  'prevTs0',
  'prevS',
  'prevU',
  'prevH',
  'lookConsumedX',
  'lookConsumedY',
  'tickTimeMs',
] as const;
const F32 = ['yaw', 'pitch', 'fovRad'] as const;

export function writeView(v: SnapshotViews, s: ViewState): void {
  beginWrite(v);
  v.u32[O.tick / 4] = s.tick >>> 0;
  for (let i = 0; i < F64.length; i++) {
    const k = F64[i] as (typeof F64)[number];
    v.f64[O[k] / 8] = s[k];
  }
  for (let i = 0; i < F32.length; i++) {
    const k = F32[i] as (typeof F32)[number];
    v.f32[O[k] / 4] = s[k];
  }
  v.u32[O.mode / 4] = s.mode >>> 0;
  endWrite(v);
}

export function readView(v: SnapshotViews, out: ViewState): boolean {
  return readConsistent(v, () => {
    out.tick = v.u32[O.tick / 4] ?? 0;
    for (let i = 0; i < F64.length; i++) {
      const k = F64[i] as (typeof F64)[number];
      out[k] = v.f64[O[k] / 8] ?? 0;
    }
    for (let i = 0; i < F32.length; i++) {
      const k = F32[i] as (typeof F32)[number];
      out[k] = v.f32[O[k] / 4] ?? 0;
    }
    out.mode = v.u32[O.mode / 4] ?? 0;
  });
}
