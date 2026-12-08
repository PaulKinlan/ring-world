// What the camera is for this frame: the sim's view interpolated between its last two
// ticks, the newest look input applied on top (T3 in docs/design/14), and the floating
// origin (docs/design/21, precision rule 4). Pure and allocation-free, so it is tested in Node.
import { floorMod, type InputState, TILE_BASE_M, type ViewState } from '@arcward/core';
import { PITCH_LIMIT_RAD } from './camera.ts';

// TODO(core PR 101): import LOOK_RAD_PER_PX and SIM_TICK_MS from @arcward/core once merged.
/** Radians of turn per pixel of look input. Sim uses the same value (core PR 101). */
export const LOOK_RAD_PER_PX = 0.0025;
/** Sim tick length, ms (60 Hz). */
export const SIM_TICK_MS = 1000 / 60;

/** The origin moves to the camera when the camera is further than this from it, metres. */
export const REBASE_M = 1000;

/** Floating origin. `absS` is float64 metres; tile index and offset keep it exact. */
export interface Origin {
  ts0: number;
  s: number;
  u: number;
  h: number;
  /** Bumped on every rebase, so passes can refresh per-tile offsets. */
  epoch: number;
}

export function emptyOrigin(): Origin {
  return { ts0: 0, s: 0, u: 0, h: 0, epoch: 0 };
}

/**
 * Signed distance along the ring from (ats0, as) to (bts0, bs), the short way round.
 * Tile indices are subtracted first, so it stays exact on a great ring (core deltaPosS,
 * without building RingPos objects).
 */
export function deltaAlong(
  ats0: number,
  as: number,
  bts0: number,
  bs: number,
  circumferenceM: number,
): number {
  const tiles = circumferenceM / TILE_BASE_M;
  let dt = (bts0 - ats0) % tiles;
  if (dt > tiles / 2) dt -= tiles;
  else if (dt < -tiles / 2) dt += tiles;
  let d = (dt * TILE_BASE_M + (bs - as)) % circumferenceM;
  if (d > circumferenceM / 2) d -= circumferenceM;
  else if (d <= -circumferenceM / 2) d += circumferenceM;
  return d;
}

/** Interpolation factor between the previous and current tick, 0..1. */
export function tickAlpha(nowMs: number, tickStartMs: number, tickMs = SIM_TICK_MS): number {
  const a = (nowMs - tickStartMs) / tickMs;
  return Math.min(1, Math.max(0, a));
}

/**
 * Fills `out` with `snap` interpolated by `alpha` (0 = previous tick, 1 = current), and
 * look predicted from `input` when `haveInput`. `out` keeps the snapshot's prev fields.
 */
export function interpolateView(
  snap: ViewState,
  input: InputState,
  haveInput: boolean,
  alpha: number,
  circumferenceM: number,
  out: ViewState,
): ViewState {
  const d = deltaAlong(snap.prevTs0, snap.prevS, snap.ts0, snap.s, circumferenceM);
  // Position: start from the previous tick and move alpha of the way along the ring.
  let ts0 = snap.prevTs0;
  let s = snap.prevS + d * alpha;
  const carry = Math.floor(s / TILE_BASE_M);
  if (carry !== 0) {
    ts0 = floorMod(ts0 + carry, circumferenceM / TILE_BASE_M);
    s -= carry * TILE_BASE_M;
  }
  out.tick = snap.tick;
  out.timeS = snap.timeS;
  out.ts0 = ts0;
  out.s = s;
  out.u = snap.prevU + (snap.u - snap.prevU) * alpha;
  out.h = snap.prevH + (snap.h - snap.prevH) * alpha;
  out.prevTs0 = snap.prevTs0;
  out.prevS = snap.prevS;
  out.prevU = snap.prevU;
  out.prevH = snap.prevH;
  out.lookConsumedX = snap.lookConsumedX;
  out.lookConsumedY = snap.lookConsumedY;
  out.fovRad = snap.fovRad > 0 ? snap.fovRad : 1.2;
  out.mode = snap.mode;
  out.tickTimeMs = snap.tickTimeMs;
  let yaw = snap.yaw;
  let pitch = snap.pitch;
  if (haveInput) {
    // Only the look the sim has not folded in yet (T3).
    yaw += (input.lookAccumX - snap.lookConsumedX) * LOOK_RAD_PER_PX;
    pitch -= (input.lookAccumY - snap.lookConsumedY) * LOOK_RAD_PER_PX;
  }
  out.yaw = floorMod(yaw, 2 * Math.PI);
  out.pitch = Math.min(PITCH_LIMIT_RAD, Math.max(-PITCH_LIMIT_RAD, pitch));
  return out;
}

/**
 * Moves the origin to the camera if the camera is more than REBASE_M from it on any axis.
 * Writes the camera's offset from the (possibly new) origin into `toCamera` (x = s, y = u,
 * z = h, metres). Returns true if it rebased.
 */
export function updateOrigin(
  origin: Origin,
  cam: ViewState,
  circumferenceM: number,
  toCamera: Float64Array,
): boolean {
  let ds = deltaAlong(origin.ts0, origin.s, cam.ts0, cam.s, circumferenceM);
  let du = cam.u - origin.u;
  let dh = cam.h - origin.h;
  let moved = false;
  if (Math.abs(ds) > REBASE_M || Math.abs(du) > REBASE_M || Math.abs(dh) > REBASE_M) {
    origin.ts0 = cam.ts0;
    origin.s = cam.s;
    origin.u = cam.u;
    origin.h = cam.h;
    origin.epoch++;
    ds = 0;
    du = 0;
    dh = 0;
    moved = true;
  }
  toCamera[0] = ds;
  toCamera[1] = du;
  toCamera[2] = dh;
  return moved;
}

/** Where the camera is round the ring, 0..1, from tile index and offset (exact to float64). */
export function ringFraction(ts0: number, s: number, circumferenceM: number): number {
  const f = (ts0 * TILE_BASE_M) / circumferenceM + s / circumferenceM;
  return f - Math.floor(f);
}
