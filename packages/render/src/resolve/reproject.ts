// TypeScript mirrors of the maths in resolve.wgsl, so it can be tested without a GPU
// (docs/tasks/render-taa.md, step 1). Each function names the WGSL function it mirrors;
// change both together.
//
// Conventions, from core frame-uniforms.ts and render-targets.ts (decision
// 2026-12-08-render-hifi-contract-choices):
//   - uv is 0..1 across a target, +y down; NDC is -1..1, +y up.
//   - `viewProj` and `invViewProj` include this frame's jitter (`clip.xy += jitter.xy *
//     clip.w`); `prevViewProj` has none, and maps a position relative to this frame's
//     camera to last frame's clip space.
//   - Depth is reversed Z with an infinite far plane: 1 at the near plane, 0 at infinity.
//   - History holds the resolved image without jitter, so a history uv is a plain uv.
//
// Matrices are column-major 4x4 (index = col * 4 + row). Nothing here allocates.

/**
 * Where the scene point seen at `uv` (jitter-free, 0..1) with reversed-Z `depth` was on
 * screen last frame, for a point that did not move: camera motion only. Writes the
 * previous uv into `out[0..1]` and returns false if the point was behind the previous
 * camera (then `out` is left alone).
 *
 * Mirrors `reprojectFromDepth` in resolve.wgsl. The point is never divided by w on the
 * way: `invViewProj * (ndc, depth, 1)` is a homogeneous point whose w is `depth / near`,
 * which is 0 for the sky, and a direction reprojects correctly through `prevViewProj`
 * (only the camera's rotation applies to it).
 */
export function reprojectFromDepth<T extends { [i: number]: number }>(
  uvX: number,
  uvY: number,
  depth: number,
  invViewProj: ArrayLike<number>,
  prevViewProj: ArrayLike<number>,
  jitterNdcX: number,
  jitterNdcY: number,
  out: T,
): boolean {
  // The jittered matrix expects jittered NDC: the same point is `jitter` further along.
  const nx = uvX * 2 - 1 + jitterNdcX;
  const ny = 1 - uvY * 2 + jitterNdcY;
  const m = invViewProj;
  const px = (m[0] ?? 0) * nx + (m[4] ?? 0) * ny + (m[8] ?? 0) * depth + (m[12] ?? 0);
  const py = (m[1] ?? 0) * nx + (m[5] ?? 0) * ny + (m[9] ?? 0) * depth + (m[13] ?? 0);
  const pz = (m[2] ?? 0) * nx + (m[6] ?? 0) * ny + (m[10] ?? 0) * depth + (m[14] ?? 0);
  const pw = (m[3] ?? 0) * nx + (m[7] ?? 0) * ny + (m[11] ?? 0) * depth + (m[15] ?? 0);
  const p = prevViewProj;
  const cx = (p[0] ?? 0) * px + (p[4] ?? 0) * py + (p[8] ?? 0) * pz + (p[12] ?? 0) * pw;
  const cy = (p[1] ?? 0) * px + (p[5] ?? 0) * py + (p[9] ?? 0) * pz + (p[13] ?? 0) * pw;
  const cw = (p[3] ?? 0) * px + (p[7] ?? 0) * py + (p[11] ?? 0) * pz + (p[15] ?? 0) * pw;
  if (!(cw > 0)) return false;
  out[0] = (cx / cw) * 0.5 + 0.5;
  out[1] = 0.5 - (cy / cw) * 0.5;
  return true;
}

/**
 * Value of the `motion` target for a pass that writes none: anything with |x| at or
 * above `MOTION_UNWRITTEN_MIN` means "no motion vector here, reproject from depth".
 * A real motion vector is a fraction of the screen per frame, far below 1.
 */
export const MOTION_UNWRITTEN = 2;
export const MOTION_UNWRITTEN_MIN = 1.5;

/** Mirrors `rgbToYCoCg` in resolve.wgsl. */
export function rgbToYCoCg<T extends { [i: number]: number }>(
  r: number,
  g: number,
  b: number,
  out: T,
): T {
  out[0] = 0.25 * r + 0.5 * g + 0.25 * b;
  out[1] = 0.5 * r - 0.5 * b;
  out[2] = -0.25 * r + 0.5 * g - 0.25 * b;
  return out;
}

/** Mirrors `yCoCgToRgb` in resolve.wgsl. */
export function yCoCgToRgb<T extends { [i: number]: number }>(
  y: number,
  co: number,
  cg: number,
  out: T,
): T {
  out[0] = y + co - cg;
  out[1] = y + cg;
  out[2] = y - co - cg;
  return out;
}

/**
 * The reversible tone map the resolve blends in, so one very bright sample cannot
 * outweigh fifteen ordinary ones (Karis 2014): `c / (1 + max(c))`. Mirrors `toneFwd`.
 */
export function toneFwd<T extends { [i: number]: number }>(
  r: number,
  g: number,
  b: number,
  out: T,
): T {
  const k = 1 / (1 + Math.max(r, g, b));
  out[0] = r * k;
  out[1] = g * k;
  out[2] = b * k;
  return out;
}

/** The inverse of `toneFwd`: `c / (1 - max(c))`. Mirrors `toneInv`. */
export function toneInv<T extends { [i: number]: number }>(
  r: number,
  g: number,
  b: number,
  out: T,
): T {
  const k = 1 / Math.max(1 - Math.max(r, g, b), 1 / 65536);
  out[0] = r * k;
  out[1] = g * k;
  out[2] = b * k;
  return out;
}

/**
 * Catmull-Rom weights for the four texels around a sample at fraction `f` (0..1) past
 * the second: mirrors the weights in `sampleHistory`. They sum to 1, and w0 and w3 are
 * negative, which is what keeps repeated reprojection from blurring the history.
 */
export function catmullRomWeights<T extends { [i: number]: number }>(f: number, out: T): T {
  out[0] = f * (-0.5 + f * (1 - 0.5 * f));
  out[1] = 1 + f * f * (-2.5 + 1.5 * f);
  out[2] = f * (0.5 + f * (2 - 1.5 * f));
  out[3] = f * f * (-0.5 + 0.5 * f);
  return out;
}

/**
 * How much a new sample counts for an output pixel, from how far the sample's centre is
 * from the pixel's centre in output pixels: 1 when they coincide, falling off as a
 * Gaussian. When the scene is drawn at a lower resolution most output pixels have no
 * sample near them in a given frame; they keep their history and wait for a jitter
 * phase that lands closer. Mirrors `sampleWeight`.
 */
export function sampleWeight(distanceOutputPx: number, falloff: number): number {
  return Math.exp(-falloff * distanceOutputPx * distanceOutputPx);
}

/**
 * The blend of one frame, as the shader does it: the history has accumulated weight
 * `w` (0 = none), the new sample has weight `s`; the result takes `s / (w + s)` of the
 * new sample and the accumulated weight grows to at most `wMax`. Returns the fraction of
 * the new sample; writes the new accumulated weight to `out[0]`. Mirrors the end of
 * `fsResolve`.
 */
export function accumulate<T extends { [i: number]: number }>(
  w: number,
  s: number,
  wMax: number,
  out: T,
): number {
  const alpha = s / Math.max(w + s, 1e-6);
  out[0] = Math.min(w + s, wMax);
  return alpha;
}
