// A closed cylinder's physical light sources in the sky passes (task cylinder-light-sources-shader, decisions 2026-12-10-cylinder-light-sources and 2026-12-11-cylinder-light-scenario-sources). Packs `RingSpec.lightSources` into three uniform rows, maps the source model of `@arcward/light` onto the sky's surface light (sun direction, sun visibility, sky light, warmth) on the CPU for the camera, and supplies the same mapping in WGSL for every arch, ground and end-cap pixel.
import type {
  AxialLine,
  CylinderLightSource,
  LightSample,
  Quality,
  RingSpec,
  SunThroughWindows,
} from '@arcward/core';
import {
  axialLineIrradiance,
  CYLINDER_LAMP_DAYLIGHT_W_M2,
  CYLINDER_LIGHT_SOURCES_FLAG,
  CYLINDER_SKY_NIGHT_FLOOR,
  CYLINDER_SOURCE_ROW_FLOATS,
  cylinderSourcesLightInto,
  hasCylinderLightSources,
  MAX_CYLINDER_LAMP_SOURCES,
  MAX_CYLINDER_WINDOW_SOURCES,
  packCylinderSourceRows,
  type WindowMirrorState,
  windowMirrorStateInto,
} from '@arcward/light';
import { obs } from '@arcward/obs';

// The flag name and the ring predicate live in `@arcward/light` beside `frameLightAtInto`, so the render passes, the main-thread models and `@arcward/sim` select the light with one copy of each.
export {
  CYLINDER_LAMP_DAYLIGHT_W_M2,
  CYLINDER_LIGHT_SOURCES_FLAG,
  CYLINDER_SKY_NIGHT_FLOOR,
  hasCylinderLightSources,
  MAX_CYLINDER_LAMP_SOURCES,
  MAX_CYLINDER_WINDOW_SOURCES,
};

/**
 * Specialisation index of the sky pipelines (`SKY_CYL_SOURCES`, `HSKY_CYL_SOURCES`): `0` the ring's own light scheme (every existing pipeline), `1` the hero tier (the window strip loop of `cylinderSourcesWgsl`, one pass per window strip), `2` the laptop tier (the nearest landing patch in closed form, constant work per pixel).
 */
export type CylinderSourcesMode = 0 | 1 | 2;

/** Hero setting: the strip loop, exactly the WGSL mirror of the CPU model. */
export const CYLINDER_SOURCES_HERO: CylinderSourcesMode = 1;
/** Laptop setting: the nearest landing patch only, the same value with constant per-pixel work. */
export const CYLINDER_SOURCES_LAPTOP: CylinderSourcesMode = 2;

/** The tier a render quality draws cylinder sources at: `high` is hero, `low` is laptop. */
export function cylinderSourcesTierForQuality(quality: Quality): CylinderSourcesMode {
  return quality === 'low' ? CYLINDER_SOURCES_LAPTOP : CYLINDER_SOURCES_HERO;
}

/** Floats in the packed source rows the sky passes append (`packCylinderSourceRows` in `@arcward/light`). */
export const CYLINDER_SOURCE_UNIFORM_FLOATS = CYLINDER_SOURCE_ROW_FLOATS;

/** Frame-precomputed cylinder source state floats appended for `HifiSkyPass` (`cylPre0`, `cylPre1`). */
export const CYLINDER_PRECOMPUTED_FLOATS = 8;

/**
 * Packs frame-invariant cylinder source state (`tiltRad`, `open`, `sinTilt`, `cosTilt`,
 * `lampLevel`, `skyLight`, `warmth`, `mirrorHalfW`) into `out[offset .. offset + 8)`. Allocates nothing.
 */
export function packCylinderSourcePrecomputed(
  sources: readonly CylinderLightSource[],
  radiusM: number,
  bandPairs: number,
  timeS: number,
  cylLight: Readonly<CylinderSkyLight>,
  out: Float32Array,
  offset: number,
): void {
  let win: SunThroughWindows | undefined;
  let lamp: AxialLine | undefined;
  for (let i = 0; i < sources.length; i++) {
    const s = sources[i] as CylinderLightSource;
    if (s.kind === 'sun-through-windows') win ??= s;
    else lamp ??= s;
  }
  let tiltRad = 0;
  let open = 0;
  let sinTilt = 0;
  let cosTilt = 1;
  if (win !== undefined) {
    const state = windowMirrorStateInto(win, timeS, scratchMirror);
    tiltRad = state.tiltRad;
    open = state.open;
    sinTilt = Math.sin(tiltRad);
    cosTilt = Math.cos(tiltRad);
  }
  const lampLevel =
    lamp !== undefined
      ? Math.min(axialLineIrradiance(lamp, radiusM, timeS) / CYLINDER_LAMP_DAYLIGHT_W_M2, 1)
      : 0;
  const mirrorHalfW = bandPairs >= 1 ? Math.max(Math.tan(Math.PI / (2 * bandPairs)), 0.12) : 0;
  out[offset] = tiltRad;
  out[offset + 1] = open;
  out[offset + 2] = sinTilt;
  out[offset + 3] = cosTilt;
  out[offset + 4] = lampLevel;
  out[offset + 5] = cylLight.skyLight;
  out[offset + 6] = cylLight.warmth;
  out[offset + 7] = mirrorHalfW;
}

/**
 * Linear RGB of an axial lamp, for its light on the ground (the frame's `sunColor`) and its visible line in the sky passes. A lamp is an engineered daylight source sized to one solar constant at the wall (`CYLINDER_LAMP_DAYLIGHT_W_M2`) and carries its own spectrum, not that of the star the base ring orbits, which it never sees; so it is a fixed near-neutral white, the colour the lamp line already reached at full output.
 */
export const AXIAL_LAMP_RGB: readonly [number, number, number] = [1, 0.99, 0.97];

/**
 * Half-width, in units of the cylinder radius, of the lamp line the sky passes draw on the spin axis; seen from the wall (one radius away) it is the lamp's angular radius in radians, which the frame's `sunColor.w` carries for a lamp-lit cylinder.
 */
export const CYLINDER_LAMP_TUBE_RADIUS = 0.004;

/**
 * Writes the first window and first lamp source of `sources` at `timeS` into `out[offset .. offset + 12)` and returns how many sources the cap left out: `packCylinderSourceRows` in `@arcward/light`, shared with the frame light block.
 */
export const packCylinderSourceUniforms: (
  sources: readonly CylinderLightSource[],
  radiusM: number,
  timeS: number,
  out: Float32Array,
  offset: number,
) => number = packCylinderSourceRows;

/** Sky pipeline specialisation for this ring and frame (`0` unless the flag is on and the ring qualifies). */
export function cylinderSourcesModeFor(
  enabled: boolean,
  ring: RingSpec,
  quality: Quality,
): CylinderSourcesMode {
  return enabled && hasCylinderLightSources(ring) ? cylinderSourcesTierForQuality(quality) : 0;
}

const reportedOverCap = new WeakSet<RingSpec>();

/** Raises one `obs.error` per ring spec whose source list exceeds the packing cap. */
export function reportCylinderSourcesOverCap(ring: RingSpec, dropped: number, pass: string): void {
  if (dropped <= 0 || reportedOverCap.has(ring)) return;
  reportedOverCap.add(ring);
  obs.error(new Error(`cylinder light sources over the cap: ${dropped} not drawn`), {
    kind: 'render.sky.cylinder-sources-over-cap',
    pass,
    dropped,
  });
}

/** The sky's surface light from a cylinder's sources at one place: CPU twin of `cylSkySurfaceLight`. */
export interface CylinderSkyLight extends LightSample {
  /** Dusk warmth in [0, 0.6]: highest halfway through a mirror or lamp transition. */
  warmth: number;
}

/** A zeroed `CylinderSkyLight` to fill with `cylinderSkyLightAt`. */
export function createCylinderSkyLight(): CylinderSkyLight {
  return { sunDirLocal: [0, 0, 1], sunVisible: 0, skyLight: CYLINDER_SKY_NIGHT_FLOOR, warmth: 0 };
}

// Synchronous scratch for `cylinderSkyLightAt`, which runs in `encode` and allocates nothing.
const scratchMirror: WindowMirrorState = { tiltRad: 0, open: 0 };

/**
 * Fills `out` with the light at `sNorm` (fraction of the circumference, so theta = 2 pi sNorm, matching `isOneillWindowStrip`) from the first window and first lamp source of `sources`: direction, visibility and sky light are the frame light of `@arcward/light` (`cylinderSourcesLightInto`, one code path for the sky passes and every other lit pass), and `warmth` is the sky's own dusk tint, highest halfway through a mirror opening or a lamp ramp.
 */
export function cylinderSkyLightAt(
  sources: readonly CylinderLightSource[],
  radiusM: number,
  sNorm: number,
  timeS: number,
  out: CylinderSkyLight,
): CylinderSkyLight {
  cylinderSourcesLightInto(sources, radiusM, sNorm, timeS, out);
  // A loop, not `find`: this runs in `encode`, which allocates no closures per frame.
  let win: SunThroughWindows | undefined;
  let lamp: AxialLine | undefined;
  for (let i = 0; i < sources.length; i++) {
    const s = sources[i] as CylinderLightSource;
    if (s.kind === 'sun-through-windows') win ??= s;
    else lamp ??= s;
  }
  let winWarm = 0;
  if (win !== undefined) {
    const open = windowMirrorStateInto(win, timeS, scratchMirror).open;
    winWarm = 4 * open * (1 - open) * 0.6;
  }
  let lampLevel = 0;
  if (lamp !== undefined) {
    lampLevel = Math.min(
      axialLineIrradiance(lamp, radiusM, timeS) / CYLINDER_LAMP_DAYLIGHT_W_M2,
      1,
    );
  }
  out.warmth = Math.max(winWarm, 4 * lampLevel * (1 - lampLevel) * 0.55);
  return out;
}

/**
 * WGSL for the sky passes: readers of the packed rows on top of `cylinderSourcesWgsl`, which `lightWgsl` (`SKY_LIGHT_WGSL`) already includes, so this must follow it in the shader source. `cylSkySurfaceLight` is the shader twin of `cylinderSkyLightAt`: `cylSourcesLight` (the frame light's own WGSL) plus the dusk warmth; `laptop` swaps the strip loop for the nearest landing patch (the same value). `cylLampTube` draws the axial lamp itself as a thin glowing line on the spin axis, in `AXIAL_LAMP_RGB`. Rows are passed as separate `vec4<f32>` parameters (Apple Metal 3 safe, like the artificial light).
 */
export const CYLINDER_SOURCES_SKY_WGSL: string = /* wgsl */ `
const CYL_LAMP_TUBE_RADIUS: f32 = ${CYLINDER_LAMP_TUBE_RADIUS.toFixed(4)};
const CYL_LAMP_RGB: vec3<f32> = vec3<f32>(${AXIAL_LAMP_RGB.map((c) => c.toFixed(4)).join(', ')});

struct CylSkyLight {
  sunDirLocal: vec3<f32>,
  sunVisible: f32,
  skyLight: f32,
  warmth: f32,
};

fn cylSkySurfaceLight(
  win: vec4<f32>,
  lamp: vec4<f32>,
  clock: vec4<f32>,
  sNorm: f32,
  laptop: bool,
) -> CylSkyLight {
  let light = cylSourcesLight(win, lamp, clock, sNorm, laptop);
  var winWarm = 0.0;
  if (win.x >= 2.0) {
    let open = windowMirrorStateWgsl(win.y, win.z, win.w, clock.x).y;
    winWarm = 4.0 * open * (1.0 - open) * 0.6;
  }
  let lampLevel = cylLampLevel(lamp, clock);
  let lampWarm = 4.0 * lampLevel * (1.0 - lampLevel) * 0.55;
  return CylSkyLight(light.sunDirLocal, light.sunVisible, light.skyLight, max(winWarm, lampWarm));
}

// Frame-precomputed O(1) twin of cylSkySurfaceLight using pre0 = (tiltRad, open, sinTilt, cosTilt)
// and pre1 = (lampLevel, skyLight, warmth, mirrorHalfW) packed per frame by HifiSkyPass.
fn cylSkySurfaceLightPre(
  bands: f32,
  pre0: vec4<f32>,
  pre1: vec4<f32>,
  sNorm: f32,
) -> CylSkyLight {
  var v = vec2<f32>(0.0, pre1.x);
  if (bands >= 2.0 && pre0.y > 0.0) {
    let vis = cylWindowCoverageNearest(bands, pre0.x, pre0.y, CYL_TWO_PI * sNorm);
    v = vec2<f32>(-pre0.z * vis, pre0.w * vis + pre1.x);
  }
  let len = length(v);
  let dir = cylLightDirection(v, len);
  return CylSkyLight(dir, min(len, 1.0), pre1.y, pre1.z);
}

// The axial lamp seen along a view ray: x = core coverage in [0, 1], y = halo glow, both scaled by
// nothing (the caller multiplies by the lamp level). The lamp is the spin axis, the line x = 0,
// z = rc in the local frame (units of R), spanning |u| <= halfWOverR; the ray's closest approach to
// it is at t = rc * dir.z / (dir.x^2 + dir.z^2), at perpendicular distance rc * |dir.x| / sqrt(a).
// Returns zero where the closest approach is behind the camera, beyond tEnd or past the end caps.
fn cylLampTube(
  dir: vec3<f32>,
  rc: f32,
  u0OverR: f32,
  halfWOverR: f32,
  tEnd: f32,
  pixAng: f32,
) -> vec2<f32> {
  let a = dir.x * dir.x + dir.z * dir.z;
  if (a <= 1e-12 || dir.z <= 0.0) {
    return vec2<f32>(0.0);
  }
  let tAxis = rc * dir.z / a;
  if (tAxis <= 0.0 || tAxis >= tEnd || abs(u0OverR + tAxis * dir.y) > halfWOverR) {
    return vec2<f32>(0.0);
  }
  let dist = rc * abs(dir.x) * inverseSqrt(a);
  let tubeRad = max(CYL_LAMP_TUBE_RADIUS, pixAng * tAxis * 1.25);
  let core = 1.0 - smoothstep(tubeRad * 0.55, tubeRad * 1.45, dist);
  let halo = select(0.0, exp(-dist / 0.018) * 0.46, dist < 0.32) + exp(-dist / 0.065) * 0.08;
  return vec2<f32>(core, halo);
}
`;
