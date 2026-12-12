// CPU mirrors of SEASON_LOOK_WGSL (wgsl.ts), for tests and for CPU code that must agree with
// the shaders (such as a pass's CPU-side snow altitude). Same arithmetic, in f64.
import type { SeasonLook } from '@arcward/core';
import {
  SEASON_DRY_MAX,
  SEASON_LUMA,
  SEASON_SNOW_SLOPE_EDGES,
  SEASON_SNOW_UP_EDGES,
  SEASON_STRAW,
} from './wgsl.ts';

type Rgb = readonly [number, number, number];

/** WGSL smoothstep (edges in order). */
export function smoothstepWgsl(e0: number, e1: number, x: number): number {
  const t = Math.min(1, Math.max(0, (x - e0) / (e1 - e0)));
  return t * t * (3 - 2 * t);
}

/** WGSL mix of one channel. */
function mix(a: number, b: number, t: number): number {
  return a * (1 - t) + b * t;
}

export function seasonLeafCpu(look: Readonly<SeasonLook>): number {
  return look.leaf;
}

export function seasonTurnTintCpu(look: Readonly<SeasonLook>, green: Rgb, autumn: Rgb): Rgb {
  const t = look.turn;
  return [mix(green[0], autumn[0], t), mix(green[1], autumn[1], t), mix(green[2], autumn[2], t)];
}

export function seasonDryTintCpu(look: Readonly<SeasonLook>, green: Rgb): Rgb {
  const lg = green[0] * SEASON_LUMA[0] + green[1] * SEASON_LUMA[1] + green[2] * SEASON_LUMA[2];
  const ls =
    SEASON_STRAW[0] * SEASON_LUMA[0] +
    SEASON_STRAW[1] * SEASON_LUMA[1] +
    SEASON_STRAW[2] * SEASON_LUMA[2];
  const k = lg / ls;
  const t = look.dry * SEASON_DRY_MAX;
  return [
    mix(green[0], SEASON_STRAW[0] * k, t),
    mix(green[1], SEASON_STRAW[1] * k, t),
    mix(green[2], SEASON_STRAW[2] * k, t),
  ];
}

export function seasonSnowOnFlatCpu(
  look: Readonly<SeasonLook>,
  normalUp: number,
  slope: number,
): number {
  const faceUp = smoothstepWgsl(SEASON_SNOW_UP_EDGES[0], SEASON_SNOW_UP_EDGES[1], normalUp);
  const holds = 1 - smoothstepWgsl(SEASON_SNOW_SLOPE_EDGES[0], SEASON_SNOW_SLOPE_EDGES[1], slope);
  return look.snow * faceUp * holds;
}

export function seasonSnowLineMCpu(look: Readonly<SeasonLook>, baseM: number): number {
  return baseM + look.snowLineShiftM;
}

export function seasonBloomCpu(look: Readonly<SeasonLook>): number {
  return look.bloom;
}

export function seasonPhaseCpu(look: Readonly<SeasonLook>): readonly [number, number] {
  return [look.phaseSin, look.phaseCos];
}
