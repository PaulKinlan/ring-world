// Sub-pixel jitter for temporal anti-aliasing: a Halton (2, 3) sequence of 16 phases
// (docs/tasks/render-taa.md). Each frame the projection is shifted by one of these
// offsets, so over a cycle every pixel is sampled at 16 places inside its footprint and
// the temporal resolve (resolve.wgsl) averages them.
//
// The offsets are centred: the raw Halton points do not average to the pixel centre
// (base 3 does not divide 16), which would shift the whole resolved image by a fraction
// of a pixel. Subtracting the mean of the cycle makes them sum to zero exactly.
//
// Conventions (core frame-uniforms.ts, decision 2026-12-08-render-hifi-contract-choices):
// the jitter is in the view-projection (`clip.xy += jitter.xy * clip.w`) and the frame
// uniforms carry it in NDC. Pixel offsets here are +x right, +y down, in pixels of the
// internal resolution; NDC is +y up, so `ndc = (2 px.x / width, -2 px.y / height)`.
//
// Nothing here allocates after the module loads.
import { applyJitterWasm, haltonWasm } from './wasm/runtime.ts';

/** Phases in one cycle. */
export const JITTER_PHASES = 16;

/** The radical inverse of `index` in `base`: the Halton sequence, in [0, 1). */
export function halton(index: number, base: number): number {
  if (!Number.isInteger(base) || base < 2) {
    throw new RangeError(`halton: base (${base}) must be an integer >= 2`);
  }
  if (!Number.isFinite(index) || index <= 0) return 0;
  const wasm = haltonWasm(index, base);
  if (wasm !== null) return wasm;
  let f = 1;
  let r = 0;
  let i = Math.floor(index);
  while (i > 0) {
    f /= base;
    r += f * (i % base);
    i = Math.floor(i / base);
  }
  return r;
}

/** x0, y0, x1, y1, ... in pixels, each in (-0.5, 0.5), summing to zero per axis. */
const OFFSETS_PX: Float64Array = (() => {
  const t = new Float64Array(JITTER_PHASES * 2);
  let sx = 0;
  let sy = 0;
  for (let i = 0; i < JITTER_PHASES; i++) {
    // Halton points start at index 1: index 0 is the corner (0, 0).
    const x = halton(i + 1, 2);
    const y = halton(i + 1, 3);
    t[i * 2] = x;
    t[i * 2 + 1] = y;
    sx += x;
    sy += y;
  }
  const mx = sx / JITTER_PHASES;
  const my = sy / JITTER_PHASES;
  for (let i = 0; i < JITTER_PHASES; i++) {
    t[i * 2] = (t[i * 2] as number) - mx;
    t[i * 2 + 1] = (t[i * 2 + 1] as number) - my;
  }
  return t;
})();

/** The phase of a frame: 0..15, also for negative or fractional frame indices. */
export function jitterPhase(frameIndex: number): number {
  if (!Number.isFinite(frameIndex)) return 0;
  const i = Math.floor(frameIndex) % JITTER_PHASES;
  const p = i < 0 ? i + JITTER_PHASES : i;
  return p === 0 ? 0 : p;
}

/**
 * This frame's offset in pixels of the internal resolution (+x right, +y down), into
 * `out[0..1]`. A point drawn with this jitter lands `out` pixels from where it would be
 * without it.
 */
export function jitterPx<T extends { [i: number]: number }>(frameIndex: number, out: T): T {
  const p = jitterPhase(frameIndex) * 2;
  out[0] = OFFSETS_PX[p] as number;
  out[1] = OFFSETS_PX[p + 1] as number;
  return out;
}

/**
 * This frame's offset in NDC for a target `width` x `height` px, into `out[0..1]`: the
 * value for `frame.jitter.xy`, and what `applyJitter` takes.
 */
export function jitterNdc<T extends { [i: number]: number }>(
  frameIndex: number,
  width: number,
  height: number,
  out: T,
): T {
  const p = jitterPhase(frameIndex) * 2;
  const w = Number.isFinite(width) && width >= 1 ? width : 1;
  const h = Number.isFinite(height) && height >= 1 ? height : 1;
  out[0] = (2 * (OFFSETS_PX[p] as number)) / w;
  out[1] = (-2 * (OFFSETS_PX[p + 1] as number)) / h;
  return out;
}

/**
 * Puts a jitter into a view-projection: `out = J * viewProj`, where J adds
 * `jitter * clip.w` to clip.xy. Column-major 4x4 (index = col * 4 + row). `out` may be
 * `viewProj`. Pass the negated jitter to take it out again.
 */
export function applyJitter<T extends { [i: number]: number }>(
  viewProj: ArrayLike<number>,
  jitterNdcX: number,
  jitterNdcY: number,
  out: T,
): T {
  const wasm = applyJitterWasm(viewProj, jitterNdcX, jitterNdcY, out);
  if (wasm !== null) return wasm;
  const jx = Number.isFinite(jitterNdcX) ? jitterNdcX : 0;
  const jy = Number.isFinite(jitterNdcY) ? jitterNdcY : 0;
  for (let c = 0; c < 16; c += 4) {
    const w = viewProj[c + 3] ?? 0;
    out[c] = (viewProj[c] ?? 0) + jx * w;
    out[c + 1] = (viewProj[c + 1] ?? 0) + jy * w;
    out[c + 2] = viewProj[c + 2] ?? 0;
    out[c + 3] = w;
  }
  return out;
}
