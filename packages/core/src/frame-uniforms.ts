// The one uniform block every render pass can read (bind group 0, binding 0).
// Offsets follow WGSL uniform layout rules: mat4x4<f32> and vec4<f32> align to 16 bytes.
//
// The fields up to and including `time` are M1's and never move. The fields after it
// were added for the M1.5 pipeline (docs/design/34-rendering-pipeline.md); new fields
// only ever go at the end.

import { NEUTRAL_SEASON_LOOK, type SeasonLook } from './season-look.ts';

export * from './season-look.ts';

export const FRAME_UNIFORMS_WGSL = /* wgsl */ `
struct FrameUniforms {
  viewProj: mat4x4<f32>,      // camera-relative: the camera is at the origin. Includes this frame's jitter.
  invViewProj: mat4x4<f32>,
  originToCamera: vec4<f32>,  // xyz: camera minus floating origin (m, local frame); w: camera height above ground (m)
  ring: vec4<f32>,            // radiusM, widthM, rimWallHeightM, gravityG
  cameraRing: vec4<f32>,      // camera angle round the ring (rad, [0, 2pi)), u (m), h (m), sNorm in [0, 1)
  sunDir: vec4<f32>,          // xyz: unit direction to the star, local frame; w: sunVisible 0..1
  sunColor: vec4<f32>,        // rgb: linear radiance; w: star angular radius (rad)
  light: array<vec4<f32>, 4>, // scheme-specific, packed by @arcward/light lightUniforms
  viewport: vec4<f32>,        // width, height, 1/width, 1/height (px) of the targets the scene is drawn into
  time: vec4<f32>,            // seconds into the local day, day fraction 0..1, frame index, exposure
  prevViewProj: mat4x4<f32>,  // this frame's camera-relative position to last frame's clip space, without jitter
  cloudShadow: mat4x4<f32>,   // camera-relative position to cloud shadow map uv (xy in 0..1); identity when there is no map
  jitter: vec4<f32>,          // xy: this frame's sub-pixel jitter (NDC, already in viewProj: clip.xy += jitter.xy * clip.w); zw: last frame's
  internalSize: vec4<f32>,    // width, height, 1/width, 1/height (px) of the internal resolution
  outputSize: vec4<f32>,      // width, height, 1/width, 1/height (px) of the output after upscaling
  exposure: vec4<f32>,        // this frame's exposure (same as time.w), last frame's, compensation (stops), hdrHeadroom (0 or 1: off)
  wind: vec4<f32>,            // xy: wind velocity along +s and +u (m/s); z: gust strength 0..1; w: wind time (s)
  artDials: vec4<f32>,        // hazeScale, archBrightness, bloom, grain: multipliers, 1 is the designed look
  season: vec4<f32>,          // season look (62): leaf 0..1, turn 0..1, snow 0..1, dry 0..1. Neutral (1, 0, 0, 0)
  seasonExtra: vec4<f32>,     // bloom 0..1, sin(phase), cos(phase), snow line shift (m, negative lower). Neutral (0, 0, 1, 0)
};
`;

/** Float offsets (multiply by 4 for bytes) into the uniform buffer. */
export const FRAME_UNIFORM_OFFSETS = {
  viewProj: 0,
  invViewProj: 16,
  originToCamera: 32,
  ring: 36,
  cameraRing: 40,
  sunDir: 44,
  sunColor: 48,
  light: 52,
  viewport: 68,
  time: 72,
  prevViewProj: 76,
  cloudShadow: 92,
  jitter: 108,
  internalSize: 112,
  outputSize: 116,
  exposure: 120,
  wind: 124,
  artDials: 128,
  season: 132,
  seasonExtra: 136,
} as const;
export const FRAME_UNIFORM_FLOATS = 140;
export const FRAME_UNIFORMS_BYTES = FRAME_UNIFORM_FLOATS * 4; // 560
/** Floats in the light block that @arcward/light fills. */
export const LIGHT_BLOCK_FLOATS = 16;

type V4 = readonly [number, number, number, number];

/**
 * Lane of each value in `exposure`. `hdrHeadroom` (docs/design/42-hdr-sky.md) took the
 * lane that was unused, so no offset moved. It is how many times brighter than standard
 * white a highlight may go; a reader treats anything at or below 1 (old writers leave 0)
 * as off.
 */
export const EXPOSURE_LANE = { current: 0, previous: 1, compensation: 2, hdrHeadroom: 3 } as const;

/** Lane of each art dial in `artDials` (34, principle 2). */
export const ART_DIAL = { hazeScale: 0, archBrightness: 1, bloom: 2, grain: 3 } as const;
/** Every art dial is a multiplier on the designed look: 1 leaves it alone, 0 switches it off. */
export const ART_DIAL_DEFAULTS: V4 = [1, 1, 1, 1];

/**
 * Values for one frame. Matrices are column-major Float32Array(16) or number[16].
 *
 * The optional fields are the M1.5 additions. A writer that leaves one out gets the
 * value that means "nothing has changed and nothing is scaled", listed on each field,
 * so M1 code that knows nothing of them keeps working.
 */
export interface FrameUniformValues {
  viewProj: ArrayLike<number>;
  invViewProj: ArrayLike<number>;
  originToCamera: V4;
  ring: V4;
  cameraRing: V4;
  sunDir: V4;
  sunColor: V4;
  /** LIGHT_BLOCK_FLOATS floats. */
  light: ArrayLike<number>;
  viewport: V4;
  time: V4;
  /**
   * Maps a position relative to this frame's camera to last frame's clip space, with no
   * jitter in it. It includes how far the camera moved since last frame, so a shader
   * reprojects with one multiply. Left out: `viewProj` with this frame's `jitter` taken
   * back out, which says that nothing moved.
   */
  prevViewProj?: ArrayLike<number>;
  /** Camera-relative position to cloud shadow map uv. Left out: identity. */
  cloudShadow?: ArrayLike<number>;
  /**
   * xy: this frame's jitter in NDC; zw: last frame's. Whoever sets it has already put it
   * into `viewProj` and `invViewProj` as `clip.xy += jitter.xy * clip.w` (row 0 of the
   * matrix plus jitter.x times row 3, and the same for row 1 with jitter.y). Left out: zero.
   */
  jitter?: V4;
  /** width, height, 1/width, 1/height of the internal resolution. Left out: `viewport`. */
  internalSize?: V4;
  /** width, height, 1/width, 1/height of the output. Left out: `viewport`. */
  outputSize?: V4;
  /** This frame's exposure, last frame's, compensation in stops, hdrHeadroom. Left out: `time[3]` twice, then zero. */
  exposure?: V4;
  /**
   * HDR headroom as a multiple of standard white, 1..4 (42-hdr-sky). When set it goes in
   * `exposure`'s fourth lane, over whatever `exposure` carried there. Left out: the lane
   * keeps `exposure[3]` (zero without an exposure block), which reads as off.
   */
  hdrHeadroom?: number;
  /** Wind along +s and +u (m/s), gust strength 0..1, wind time (s). Left out: still air. */
  wind?: V4;
  /** hazeScale, archBrightness, bloom, grain. Left out: ART_DIAL_DEFAULTS. */
  artDials?: V4;
  /**
   * The season look at the camera's place (62-the-land-through-the-year). Written as given:
   * sanitise it first (`sanitizeSeasonLook`). Left out: NEUTRAL_SEASON_LOOK, today's look.
   */
  season?: Readonly<SeasonLook>;
}

function put(out: Float32Array, at: number, src: ArrayLike<number>, n: number): void {
  for (let i = 0; i < n; i++) out[at + i] = src[i] ?? 0;
}

function putIdentity(out: Float32Array, at: number): void {
  for (let i = 0; i < 16; i++) out[at + i] = i % 5 === 0 ? 1 : 0;
}

/** Writes all values into `out` (FRAME_UNIFORM_FLOATS long). Allocates nothing. */
export function writeFrameUniforms(v: FrameUniformValues, out: Float32Array): void {
  const O = FRAME_UNIFORM_OFFSETS;
  put(out, O.viewProj, v.viewProj, 16);
  put(out, O.invViewProj, v.invViewProj, 16);
  put(out, O.originToCamera, v.originToCamera, 4);
  put(out, O.ring, v.ring, 4);
  put(out, O.cameraRing, v.cameraRing, 4);
  put(out, O.sunDir, v.sunDir, 4);
  put(out, O.sunColor, v.sunColor, 4);
  put(out, O.light, v.light, LIGHT_BLOCK_FLOATS);
  put(out, O.viewport, v.viewport, 4);
  put(out, O.time, v.time, 4);

  if (v.prevViewProj) {
    put(out, O.prevViewProj, v.prevViewProj, 16);
  } else {
    // Nothing moved: this frame's matrix. `prevViewProj` carries no jitter, so the jitter
    // that is in `viewProj` comes back out (rows 0 and 1 minus jitter times row 3).
    const jx = v.jitter?.[0] ?? 0;
    const jy = v.jitter?.[1] ?? 0;
    for (let c = 0; c < 16; c += 4) {
      const w = v.viewProj[c + 3] ?? 0;
      out[O.prevViewProj + c] = (v.viewProj[c] ?? 0) - jx * w;
      out[O.prevViewProj + c + 1] = (v.viewProj[c + 1] ?? 0) - jy * w;
      out[O.prevViewProj + c + 2] = v.viewProj[c + 2] ?? 0;
      out[O.prevViewProj + c + 3] = w;
    }
  }
  if (v.cloudShadow) put(out, O.cloudShadow, v.cloudShadow, 16);
  else putIdentity(out, O.cloudShadow);
  if (v.jitter) put(out, O.jitter, v.jitter, 4);
  else out.fill(0, O.jitter, O.jitter + 4);
  put(out, O.internalSize, v.internalSize ?? v.viewport, 4);
  put(out, O.outputSize, v.outputSize ?? v.viewport, 4);
  if (v.exposure) {
    put(out, O.exposure, v.exposure, 4);
  } else {
    const e = v.time[3];
    out[O.exposure] = e;
    out[O.exposure + 1] = e;
    out[O.exposure + 2] = 0;
    out[O.exposure + 3] = 0;
  }
  if (v.hdrHeadroom !== undefined) out[O.exposure + EXPOSURE_LANE.hdrHeadroom] = v.hdrHeadroom;
  if (v.wind) put(out, O.wind, v.wind, 4);
  else out.fill(0, O.wind, O.wind + 4);
  put(out, O.artDials, v.artDials ?? ART_DIAL_DEFAULTS, 4);
  const sl = v.season ?? NEUTRAL_SEASON_LOOK;
  out[O.season] = sl.leaf;
  out[O.season + 1] = sl.turn;
  out[O.season + 2] = sl.snow;
  out[O.season + 3] = sl.dry;
  out[O.seasonExtra] = sl.bloom;
  out[O.seasonExtra + 1] = sl.phaseSin;
  out[O.seasonExtra + 2] = sl.phaseCos;
  out[O.seasonExtra + 3] = sl.snowLineShiftM;
}
