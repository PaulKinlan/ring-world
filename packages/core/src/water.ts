// The water contracts (35-water.md): what a place's water is, and how tiles carry it.
// Types and constants only; the network, carving and drawing live in worldgen, sim and render.

/** What kind of water stands or runs at a place. `'edited'` joins with digging (M2). */
export type WaterKind = 'none' | 'sea' | 'lake' | 'river' | 'stream' | 'groundwater';

/** The numeric id of each kind, for typed arrays and shaders. Stable: never renumber, only add. */
export const WATER_KIND_IDS = {
  none: 0,
  sea: 1,
  lake: 2,
  river: 3,
  stream: 4,
  groundwater: 5,
} as const satisfies Record<WaterKind, number>;

export interface WaterSample {
  kind: WaterKind;
  /** Water surface, metres above the datum. Not meaningful when `kind` is `'none'`. */
  surfaceM: number;
  /** Depth of water over the bed, metres. 0 when `kind` is `'none'`. */
  depthM: number;
  /** Flow velocity along s, metres per second. */
  flowS: number;
  /** Flow velocity along u, metres per second. */
  flowU: number;
}

/**
 * The water service seam, beside `Ground`: sim, survey, audio and life ask a Water, never
 * worldgen. The place is given as for `Ground.heightAt` and `RingPos`: `ts0` is the whole
 * level-0 tile index along the ring, `s` the offset inside that tile in metres
 * (0 <= s < 64), `u` metres across from the centre line. The sample is of the water as
 * generated; it does not vary with time (weather-driven levels are open, WA5).
 */
export interface Water {
  waterAt(ts0: number, s: number, u: number): WaterSample;
}

/** One step of `TileData.waterFlow`, metres per second. An Int8 covers about ±6.35 m/s. */
export const WATER_FLOW_STEP_MPS = 0.05;

const FLOW_Q_MAX = 127;

/** A flow velocity in m/s as the Int8 stored in `TileData.waterFlow`: rounded, clamped to ±127, NaN as 0. */
export function quantiseWaterFlow(mps: number): number {
  const q = Math.round(mps / WATER_FLOW_STEP_MPS);
  if (Number.isNaN(q)) return 0;
  // `+ 0` turns a rounded -0 into 0.
  return Math.max(-FLOW_Q_MAX, Math.min(FLOW_Q_MAX, q)) + 0;
}

/** The velocity in m/s that a stored `TileData.waterFlow` value stands for. */
export function dequantiseWaterFlow(q: number): number {
  return q * WATER_FLOW_STEP_MPS;
}
