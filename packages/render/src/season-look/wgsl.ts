// Shared WGSL helpers for the season look (docs/design/62-the-land-through-the-year.md,
// task render-season-look #5207). Every pass that answers the seasons composes
// SEASON_LOOK_WGSL after FRAME_UNIFORMS_WGSL and reads the look through these functions, so
// the rules live in one place. Each helper returns today's value exactly when the look is
// neutral (leaf 1, everything else 0): a pass that calls them draws what it drew before.
//
// The helpers read the module-scope `frame` uniform (group 0, binding 0), the name every
// pass in this package already uses. CPU mirrors with the same arithmetic are in `cpu.ts`.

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

export const SEASON_LOOK_WGSL = /* wgsl */ `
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
