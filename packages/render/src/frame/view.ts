// What the camera is for this frame: the sim's view interpolated between its last two
// ticks, the newest look input applied on top (T3 in docs/design/14), and the floating
// origin (docs/design/21, precision rule 4). Pure and allocation-free, so it is tested in Node.
import {
  floorMod,
  type InputState,
  LOOK_PITCH_LIMIT_RAD,
  LOOK_RAD_PER_PX,
  SIM_TICK_MS,
  TILE_BASE_M,
  type ViewState,
} from '@arcward/core';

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
  if (
    !Number.isFinite(circumferenceM) ||
    circumferenceM <= 0 ||
    !Number.isFinite(ats0) ||
    !Number.isFinite(as) ||
    !Number.isFinite(bts0) ||
    !Number.isFinite(bs)
  ) {
    return 0;
  }
  const tiles = circumferenceM / TILE_BASE_M;
  if (!Number.isFinite(tiles) || tiles <= 0) return 0;
  const halfTiles = tiles / 2;
  const rawDt = bts0 - ats0;
  let dt = Number.isFinite(rawDt) ? rawDt % tiles : ((bts0 % tiles) - (ats0 % tiles)) % tiles;
  if (!Number.isFinite(dt)) {
    let a = ats0 % tiles;
    if (a > halfTiles) a -= tiles;
    else if (a < -halfTiles) a += tiles;
    let b = bts0 % tiles;
    if (b > halfTiles) b -= tiles;
    else if (b < -halfTiles) b += tiles;
    dt = b - a;
  }
  if (dt > halfTiles) dt -= tiles;
  else if (dt < -halfTiles) dt += tiles;
  const halfCirc = circumferenceM / 2;
  const rawD = dt * TILE_BASE_M + (bs - as);
  let d: number;
  if (Number.isFinite(rawD)) {
    d = rawD % circumferenceM;
  } else {
    let b = bs % circumferenceM;
    if (b > halfCirc) b -= circumferenceM;
    else if (b <= -halfCirc) b += circumferenceM;
    let a = as % circumferenceM;
    if (a > halfCirc) a -= circumferenceM;
    else if (a <= -halfCirc) a += circumferenceM;
    const ds = b - a;
    const tileTerm = dt * TILE_BASE_M;
    d = Number.isFinite(tileTerm) ? (tileTerm % circumferenceM) + ds : ds;
    if (!Number.isFinite(d)) return 0;
    d %= circumferenceM;
  }
  if (d > halfCirc) d -= circumferenceM;
  else if (d <= -halfCirc) d += circumferenceM;
  return Number.isFinite(d) ? d : 0;
}

/** Interpolation factor between the previous and current tick, 0..1. */
export function tickAlpha(nowMs: number, tickStartMs: number, tickMs = SIM_TICK_MS): number {
  if (
    !Number.isFinite(nowMs) ||
    !Number.isFinite(tickStartMs) ||
    !Number.isFinite(tickMs) ||
    tickMs <= 0
  ) {
    return 0;
  }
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
  if (!snap || typeof snap !== 'object' || !out || typeof out !== 'object') {
    return out;
  }
  const a = Number.isFinite(alpha) ? Math.min(1, Math.max(0, alpha)) : 0;
  const curTs0 = Number.isFinite(snap.ts0) ? snap.ts0 : 0;
  const curS = Number.isFinite(snap.s) ? snap.s : 0;
  const prevTs0 = Number.isFinite(snap.prevTs0) ? snap.prevTs0 : curTs0;
  const prevS = Number.isFinite(snap.prevS) ? snap.prevS : curS;
  let ts0 = prevTs0;
  let s = prevS;
  if (Number.isFinite(circumferenceM) && circumferenceM > 0) {
    const tiles = circumferenceM / TILE_BASE_M;
    const d = deltaAlong(prevTs0, prevS, curTs0, curS, circumferenceM);
    // Position: start from the previous tick and move alpha of the way along the ring.
    s = a === 0 ? prevS : prevS + d * a;
    if (!Number.isFinite(s)) s = curS;
    const carry = Math.floor(s / TILE_BASE_M);
    if (carry !== 0 && Number.isFinite(carry) && Number.isFinite(tiles) && tiles > 0) {
      const nextTs0 = ts0 + carry;
      ts0 = Number.isFinite(nextTs0)
        ? floorMod(nextTs0, tiles)
        : floorMod(floorMod(ts0, tiles) + floorMod(carry, tiles), tiles);
      s -= carry * TILE_BASE_M;
      if (!Number.isFinite(s)) s = 0;
    }
  }
  const curU = Number.isFinite(snap.u) ? snap.u : 0;
  const prevU = Number.isFinite(snap.prevU) ? snap.prevU : curU;
  const curH = Number.isFinite(snap.h) ? snap.h : 0;
  const prevH = Number.isFinite(snap.prevH) ? snap.prevH : curH;
  out.tick = snap.tick;
  out.timeS = snap.timeS;
  out.ts0 = ts0;
  out.s = s;
  out.u = prevU === curU ? curU : a === 0 ? prevU : a === 1 ? curU : prevU * (1 - a) + curU * a;
  out.h = prevH === curH ? curH : a === 0 ? prevH : a === 1 ? curH : prevH * (1 - a) + curH * a;
  out.prevTs0 = snap.prevTs0;
  out.prevS = snap.prevS;
  out.prevU = snap.prevU;
  out.prevH = snap.prevH;
  out.lookConsumedX = snap.lookConsumedX;
  out.lookConsumedY = snap.lookConsumedY;
  out.fovRad =
    Number.isFinite(snap.fovRad) && snap.fovRad > 0 && snap.fovRad < Math.PI ? snap.fovRad : 1.2;
  out.mode = snap.mode;
  out.tickTimeMs = snap.tickTimeMs;
  let yaw = Number.isFinite(snap.yaw) ? snap.yaw : 0;
  let pitch = Number.isFinite(snap.pitch) ? snap.pitch : 0;
  if (haveInput && input && typeof input === 'object') {
    // Only the look the sim has not folded in yet (T3).
    const dx = input.lookAccumX - snap.lookConsumedX;
    const dy = input.lookAccumY - snap.lookConsumedY;
    if (Number.isFinite(dx)) yaw += dx * LOOK_RAD_PER_PX;
    if (Number.isFinite(dy)) pitch -= dy * LOOK_RAD_PER_PX;
  }
  out.yaw = Number.isFinite(yaw) ? floorMod(yaw, 2 * Math.PI) : 0;
  out.pitch = Math.min(LOOK_PITCH_LIMIT_RAD, Math.max(-LOOK_PITCH_LIMIT_RAD, pitch));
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
  if (!toCamera || toCamera.length < 3) return false;
  if (
    !origin ||
    typeof origin !== 'object' ||
    !cam ||
    typeof cam !== 'object' ||
    !Number.isFinite(circumferenceM) ||
    circumferenceM <= 0 ||
    !Number.isFinite(cam.ts0) ||
    !Number.isFinite(cam.s) ||
    !Number.isFinite(cam.u) ||
    !Number.isFinite(cam.h)
  ) {
    toCamera[0] = 0;
    toCamera[1] = 0;
    toCamera[2] = 0;
    return false;
  }
  const originCorrupt =
    !Number.isFinite(origin.ts0) ||
    !Number.isFinite(origin.s) ||
    !Number.isFinite(origin.u) ||
    !Number.isFinite(origin.h);
  let ds = originCorrupt
    ? Number.NaN
    : deltaAlong(origin.ts0, origin.s, cam.ts0, cam.s, circumferenceM);
  let du = cam.u - origin.u;
  let dh = cam.h - origin.h;
  let moved = false;
  if (
    originCorrupt ||
    !(Math.abs(ds) <= REBASE_M) ||
    !(Math.abs(du) <= REBASE_M) ||
    !(Math.abs(dh) <= REBASE_M)
  ) {
    origin.ts0 = cam.ts0;
    origin.s = cam.s;
    origin.u = cam.u;
    origin.h = cam.h;
    origin.epoch = Number.isFinite(origin.epoch) ? origin.epoch + 1 : 1;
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
  if (
    !Number.isFinite(circumferenceM) ||
    circumferenceM <= 0 ||
    !Number.isFinite(ts0) ||
    !Number.isFinite(s)
  ) {
    return 0;
  }
  const tiles = circumferenceM / TILE_BASE_M;
  const tileTerm = ts0 * TILE_BASE_M;
  const tsFrac = Number.isFinite(tileTerm)
    ? tileTerm / circumferenceM
    : Number.isFinite(tiles) && tiles > 0
      ? (ts0 % tiles) / tiles
      : 0;
  const sFrac = s / circumferenceM;
  let f = tsFrac + sFrac;
  if (!Number.isFinite(f)) {
    f =
      (Number.isFinite(tsFrac) ? tsFrac - Math.floor(tsFrac) : 0) +
      (Number.isFinite(sFrac) ? sFrac - Math.floor(sFrac) : 0);
  }
  if (!Number.isFinite(f)) return 0;
  const frac = f - Math.floor(f);
  return frac >= 1 || frac < 0 || !Number.isFinite(frac) ? 0 : frac;
}
