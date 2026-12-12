// Temporary exact mirror of PR #5240's `packages/render/src/season-look/{wgsl,cpu}.ts` (#5207)
// so `#5210` (`render-terrain-seasons`) stages cleanly inside `packages/render/src/terrain/**`.
// Delete this file and import from `../../season-look/index.ts` once `PR #5240` lands on `main`.
import type { SeasonLook } from '@arcward/core';

/** Linear-RGB luminance weights (Rec. 709) the dry tint keeps brightness with. */
export const SEASON_LUMA: readonly [number, number, number] = [0.2126, 0.7152, 0.0722];
/** The straw colour grass dries to, linear RGB, before its brightness is matched. */
export const SEASON_STRAW: readonly [number, number, number] = [0.6, 0.48, 0.24];
/** How far fully dry grass goes toward straw (0..1). */
export const SEASON_DRY_MAX = 0.85;
/** `normalUp` range over which flat ground starts and finishes holding snow. */
export const SEASON_SNOW_UP_EDGES: readonly [number, number] = [0.75, 0.95];
/** `slope` (0 flat .. 1 vertical) range over which snow starts and finishes sliding off. */
export const SEASON_SNOW_SLOPE_EDGES: readonly [number, number] = [0.25, 0.5];

const f = (v: number): string => (Number.isInteger(v) ? `${v}.0` : `${v}`);
const v3 = (c: readonly [number, number, number]): string =>
  `vec3<f32>(${f(c[0])}, ${f(c[1])}, ${f(c[2])})`;

export const SEASON_LOOK_TERRAIN_MIRROR_WGSL = /* wgsl */ `
// Season look (62). frame.season = (leaf, turn, snow, dry);
// frame.seasonExtra = (bloom, sin phase, cos phase, snow line shift m).

// Leaf on deciduous plants, 0 bare .. 1 full. Neutral 1.
fn seasonLeaf() -> f32 {
  return frame.season.x;
}

// Autumn colour: green foliage toward its autumn colour by turn. Neutral returns green.
fn seasonTurnTint(green: vec3<f32>, autumn: vec3<f32>) -> vec3<f32> {
  return mix(green, autumn, frame.season.y);
}

// Dry grass: green toward straw of the same brightness by dry. Neutral returns green.
fn seasonDryTint(green: vec3<f32>) -> vec3<f32> {
  let straw = ${v3(SEASON_STRAW)};
  let lumaW = ${v3(SEASON_LUMA)};
  let strawMatched = straw * (dot(green, lumaW) / dot(straw, lumaW));
  return mix(green, strawMatched, frame.season.w * ${f(SEASON_DRY_MAX)});
}

// Snow lying on a surface: the look's snow, on ground that faces up (normalUp = dot(n, up))
// and is not steep (slope 0 flat .. 1 vertical), so cliffs stay dark. Neutral returns 0.
fn seasonSnowOnFlat(normalUp: f32, slope: f32) -> f32 {
  let faceUp = smoothstep(${f(SEASON_SNOW_UP_EDGES[0])}, ${f(SEASON_SNOW_UP_EDGES[1])}, normalUp);
  let holds = 1.0 - smoothstep(${f(SEASON_SNOW_SLOPE_EDGES[0])}, ${f(SEASON_SNOW_SLOPE_EDGES[1])}, slope);
  return frame.season.z * faceUp * holds;
}

// A snow line moved by the season (negative shift is lower). Neutral returns baseM.
fn seasonSnowLineM(baseM: f32) -> f32 {
  return baseM + frame.seasonExtra.w;
}

// Flowering, 0 none .. 1 peak. Neutral 0.
fn seasonBloom() -> f32 {
  return frame.seasonExtra.x;
}

// (sin, cos) of the season phase, for anything that cycles with the year. Neutral (0, 1).
fn seasonPhase() -> vec2<f32> {
  return frame.seasonExtra.yz;
}
`;

type Rgb = readonly [number, number, number];

function smoothstepWgsl(e0: number, e1: number, x: number): number {
  const t = Math.min(1, Math.max(0, (x - e0) / (e1 - e0)));
  return t * t * (3 - 2 * t);
}

function mix(a: number, b: number, t: number): number {
  return a * (1 - t) + b * t;
}

export function seasonDryTintCpu(look: Readonly<SeasonLook>, green: Rgb): [number, number, number] {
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
