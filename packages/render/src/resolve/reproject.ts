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
import {
  accumulateWasm,
  cubicWeightsBatchWasm,
  cubicWeightsWasm,
  fromWorkBatchWasm,
  fromWorkWasm,
  reprojectFromDepthBatchWasm,
  reprojectFromDepthWasm,
  sampleWeightBatchWasm,
  sampleWeightWasm,
  toWorkBatchWasm,
  toWorkWasm,
} from './wasm/runtime.ts';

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
  const wasm = reprojectFromDepthWasm(
    uvX,
    uvY,
    depth,
    invViewProj,
    prevViewProj,
    jitterNdcX,
    jitterNdcY,
    out,
  );
  if (wasm !== null) return wasm;
  return reprojectFromDepthTs(
    uvX,
    uvY,
    depth,
    invViewProj,
    prevViewProj,
    jitterNdcX,
    jitterNdcY,
    out,
  );
}

/** Pure-TS fallback for `reprojectFromDepth`. */
export function reprojectFromDepthTs<T extends { [i: number]: number }>(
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
  if (!Number.isFinite(cw) || !(cw > 0)) return false;
  const outX = (cx / cw) * 0.5 + 0.5;
  const outY = 0.5 - (cy / cw) * 0.5;
  if (!Number.isFinite(outX) || !Number.isFinite(outY)) return false;
  out[0] = outX;
  out[1] = outY;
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

/** Where the blend's tone map levels off, in multiples of the exposed white. Mirrors TONE_KNEE. */
export const TONE_KNEE = 8;

const scratchRgb: [number, number, number] = [0, 0, 0];

/**
 * The reversible tone map the resolve blends in, so one very bright sample cannot
 * outweigh fifteen ordinary ones (Karis 2014): `c / (1 + max(c) / TONE_KNEE)`, with `c`
 * already multiplied by the exposure. Below display white (1) it is close to linear, so
 * ordinary contrast averages almost as light does; above, it levels off at the knee.
 * Mirrors `toneFwd`.
 */
export function toneFwd<T extends { [i: number]: number }>(
  r: number,
  g: number,
  b: number,
  out: T,
): T {
  const k = 1 / (1 + Math.max(0, r, g, b) / TONE_KNEE);
  out[0] = r * k;
  out[1] = g * k;
  out[2] = b * k;
  return out;
}

/** Largest radiance kept before rgba16float overflow. Mirrors MAX_RADIANCE in resolve.wgsl. */
export const MAX_RADIANCE = 60_000;

/** Clamps HDR RGB to [0, MAX_RADIANCE], dropping negative/NaN/Inf values. Mirrors `sane`. */
export function sane<T extends { [i: number]: number }>(
  r: number,
  g: number,
  b: number,
  out: T,
): T {
  const clampChan = (v: number): number =>
    Number.isFinite(v) ? Math.min(Math.max(v, 0), MAX_RADIANCE) : v > 0 ? MAX_RADIANCE : 0;
  out[0] = clampChan(r);
  out[1] = clampChan(g);
  out[2] = clampChan(b);
  return out;
}

/** Linear HDR to working YCoCg after exposure & reversible tone map. Mirrors `toWork`. */
export function toWork<T extends { [i: number]: number }>(
  r: number,
  g: number,
  b: number,
  expNow: number,
  out: T,
): T {
  const wasm = toWorkWasm(r, g, b, expNow, out);
  if (wasm !== null) return wasm;
  return toWorkTs(r, g, b, expNow, out);
}

/** Pure-TS fallback for `toWork`. */
export function toWorkTs<T extends { [i: number]: number }>(
  r: number,
  g: number,
  b: number,
  expNow: number,
  out: T,
): T {
  const safeExp = Number.isFinite(expNow) && expNow > 0 ? expNow : 1e-6;
  const s = scratchRgb;
  sane(r, g, b, s);
  toneFwd(s[0] * safeExp, s[1] * safeExp, s[2] * safeExp, s);
  return rgbToYCoCg(s[0], s[1], s[2], out);
}

/** Working YCoCg back to bounded finite linear HDR. Mirrors `fromWork` in resolve.wgsl. */
export function fromWork<T extends { [i: number]: number }>(
  y: number,
  co: number,
  cg: number,
  invExp: number,
  out: T,
): T {
  const wasm = fromWorkWasm(y, co, cg, invExp, out);
  if (wasm !== null) return wasm;
  return fromWorkTs(y, co, cg, invExp, out);
}

/** Pure-TS fallback for `fromWork`. */
export function fromWorkTs<T extends { [i: number]: number }>(
  y: number,
  co: number,
  cg: number,
  invExp: number,
  out: T,
): T {
  const safeInvExp = Number.isFinite(invExp) && invExp > 0 ? invExp : 0;
  const rgb = scratchRgb;
  yCoCgToRgb(
    Number.isFinite(y) ? y : 0,
    Number.isFinite(co) ? co : 0,
    Number.isFinite(cg) ? cg : 0,
    rgb,
  );
  const cap = TONE_KNEE * 0.9999;
  const r = Math.min(Math.max(rgb[0], 0), cap);
  const g = Math.min(Math.max(rgb[1], 0), cap);
  const b = Math.min(Math.max(rgb[2], 0), cap);
  toneInv(r, g, b, rgb);
  return sane(rgb[0] * safeInvExp, rgb[1] * safeInvExp, rgb[2] * safeInvExp, out);
}

/** The inverse of `toneFwd`: `c / (1 - max(c) / TONE_KNEE)`. Mirrors `toneInv`. */
export function toneInv<T extends { [i: number]: number }>(
  r: number,
  g: number,
  b: number,
  out: T,
): T {
  const k = 1 / Math.max(1 - Math.max(r, g, b) / TONE_KNEE, 1 / 65536);
  out[0] = r * k;
  out[1] = g * k;
  out[2] = b * k;
  return out;
}

/**
 * Cubic convolution weights (Keys 1981) for the four texels around a sample at fraction
 * `f` (0..1) past the second: mirrors the weights in `sampleHistory`. `c` is the depth of
 * the negative lobes: 0.5 is Catmull-Rom; the sharpness dial takes it up to 0.7. They sum
 * to 1, and w0 and w3 are negative, which is what keeps repeated reprojection from
 * blurring the history. At f = 0 every `c` gives the texel itself.
 */
export function cubicWeights<T extends { [i: number]: number }>(f: number, c: number, out: T): T {
  const wasm = cubicWeightsWasm(f, c, out);
  if (wasm !== null) return wasm;
  return cubicWeightsTs(f, c, out);
}

/** Pure-TS fallback for `cubicWeights`. */
export function cubicWeightsTs<T extends { [i: number]: number }>(f: number, c: number, out: T): T {
  const f2 = f * f;
  const f3 = f2 * f;
  out[0] = -c * f3 + 2 * c * f2 - c * f;
  out[1] = (2 - c) * f3 - (3 - c) * f2 + 1;
  out[2] = -(2 - c) * f3 + (3 - 2 * c) * f2 + c * f;
  out[3] = c * f3 - c * f2;
  return out;
}

/** The lobe depth `c` of the history filter for a sharpness of 0..1. Mirrors the call in `fsResolve`. */
export function historyLobe(sharpness: number): number {
  const s = Number.isFinite(sharpness) ? sharpness : 0;
  return 0.5 + 0.2 * Math.min(1, Math.max(0, s));
}

/**
 * How much a sine of `cyclesPerPixel` is attenuated by one read of the history at
 * fraction `f` between texels with lobe depth `c`: 1 is untouched. Below 1 the history
 * blurs a little with every frame of motion. Above 1 the detail is boosted; fed back every
 * frame it still settles as long as `gain * (1 - 1 / historyFrames)` is below 1.
 */
export function cubicGain(f: number, c: number, cyclesPerPixel: number): number {
  const w = cubicWeights(f, c, [0, 0, 0, 0]);
  const om = 2 * Math.PI * cyclesPerPixel;
  let re = 0;
  let im = 0;
  for (let k = 0; k < 4; k++) {
    re += (w[k] as number) * Math.cos(om * (k - 1 - f));
    im -= (w[k] as number) * Math.sin(om * (k - 1 - f));
  }
  return Math.hypot(re, im);
}

/**
 * How much a new sample counts for an output pixel, from how far the sample's centre is
 * from the pixel's centre in output pixels: 1 when they coincide, falling off as a
 * Gaussian. When the scene is drawn at a lower resolution most output pixels have no
 * sample near them in a given frame; they keep their history and wait for a jitter
 * phase that lands closer. Mirrors `sampleWeight`.
 */
export function sampleWeight(distanceOutputPx: number, falloff: number): number {
  const wasm = sampleWeightWasm(distanceOutputPx, falloff);
  if (wasm !== null) return wasm;
  return sampleWeightTs(distanceOutputPx, falloff);
}

/** Pure-TS fallback for `sampleWeight`. */
export function sampleWeightTs(distanceOutputPx: number, falloff: number): number {
  if (!Number.isFinite(distanceOutputPx)) return 0;
  if (!Number.isFinite(falloff) || falloff <= 0) return 1;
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
  const wasm = accumulateWasm(w, s, wMax, out);
  if (wasm !== null) return wasm;
  return accumulateTs(w, s, wMax, out);
}

/** Pure-TS fallback for `accumulate`. */
export function accumulateTs<T extends { [i: number]: number }>(
  w: number,
  s: number,
  wMax: number,
  out: T,
): number {
  const sw = Number.isFinite(w) && w > 0 ? w : 0;
  const ss = Number.isFinite(s) && s > 0 ? s : 0;
  const sMax = Number.isFinite(wMax) && wMax > 0 ? wMax : 0;
  const alpha = ss / Math.max(sw + ss, 1e-6);
  out[0] = Math.min(sw + ss, sMax);
  return alpha;
}

/** Batch `reprojectFromDepth` over packed `[uvX, uvY, depth] * count` triples. */
export function reprojectFromDepthBatch(
  uvDepths: Float64Array,
  count: number,
  invViewProj: ArrayLike<number>,
  prevViewProj: ArrayLike<number>,
  jitterNdcX: number,
  jitterNdcY: number,
  outUvValid: Float64Array,
): number {
  return reprojectFromDepthBatchWasm(
    uvDepths,
    count,
    invViewProj,
    prevViewProj,
    jitterNdcX,
    jitterNdcY,
    outUvValid,
    reprojectFromDepthTs,
  );
}

/** Batch `toWork` over packed `[r, g, b] * count` triples. */
export function toWorkBatch(
  rgb: Float64Array,
  count: number,
  expNow: number,
  outYCoCg: Float64Array,
): void {
  toWorkBatchWasm(rgb, count, expNow, outYCoCg, toWorkTs);
}

/** Batch `fromWork` over packed `[y, co, cg] * count` triples. */
export function fromWorkBatch(
  ycocg: Float64Array,
  count: number,
  invExp: number,
  outRgb: Float64Array,
): void {
  fromWorkBatchWasm(ycocg, count, invExp, outRgb, fromWorkTs);
}

/** Batch `cubicWeights` over `count` sub-texel fractions, writing `count * 4` weights. */
export function cubicWeightsBatch(
  fs: Float64Array,
  count: number,
  c: number,
  outWeights: Float64Array,
): void {
  cubicWeightsBatchWasm(fs, count, c, outWeights, cubicWeightsTs);
}

/** Batch `sampleWeight` over `count` distances. */
export function sampleWeightBatch(
  distances: Float64Array,
  count: number,
  falloff: number,
  outWeights: Float64Array,
): void {
  sampleWeightBatchWasm(distances, count, falloff, outWeights, sampleWeightTs);
}
