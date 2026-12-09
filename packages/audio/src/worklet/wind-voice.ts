// The wind synth: stereo filtered noise with slow gusts. Plain TypeScript with no audio
// API, so it runs in the worklet and in Node tests alike.
//
// Rule for this file: `render` allocates nothing and calls nothing that might. It runs on
// the audio thread every 128 frames (docs/design/14).
import { windCutoffHz, windGain } from '../wind-params.ts';
import { getWindWasmRuntime, WIND_WASM_MAX_CHUNK } from './wasm/index.ts';

/** How fast the sound follows a change of strength: time constant, seconds. */
export const STRENGTH_SMOOTH_S = 0.4;
const Q = 0.9;
const DENORMAL_FLOOR = 1e-20;

function flushDenormal(x: number): number {
  return Number.isFinite(x) && (x > DENORMAL_FLOOR || x < -DENORMAL_FLOOR) ? x : 0;
}

function clampStrength(x: number, fallback: number): number {
  if (!Number.isFinite(x)) return fallback;
  if (x <= 0) return 0;
  return Math.min(x, 1);
}

/** One channel: its own noise and a TPT state-variable low-pass (Zavalishin). */
class Channel {
  rng: number;
  ic1 = 0;
  ic2 = 0;
  constructor(seed: number) {
    this.rng = seed >>> 0 || 1;
  }
  /** White noise in [-1, 1), xorshift32. */
  noise(): number {
    let x = this.rng;
    x ^= x << 13;
    x ^= x >>> 17;
    x ^= x << 5;
    this.rng = x >>> 0;
    return this.rng / 2147483648 - 1;
  }
}

export class WindVoice {
  readonly sampleRate: number;
  /** Strength the sound has reached (smoothed), in [0, 1]. */
  strength: number;
  /** Frames rendered so far; drives the gust cycle. */
  frames = 0;
  readonly #l: Channel;
  readonly #r: Channel;
  readonly #smooth: number;

  constructor(sampleRate: number, initialStrength: number, seed = 0x9e3779b9) {
    this.sampleRate = Number.isFinite(sampleRate) && sampleRate > 0 ? sampleRate : 48_000;
    this.strength = clampStrength(initialStrength, 0);
    this.#l = new Channel(seed);
    this.#r = new Channel(seed ^ 0x5bd1e995);
    this.#smooth = 1 - Math.exp(-1 / (STRENGTH_SMOOTH_S * this.sampleRate));
  }

  /** Gust multiplier at a time: two slow, unrelated cycles, deeper when the wind is strong. */
  gust(timeS: number, strength: number): number {
    const t = Number.isFinite(timeS) ? timeS : 0;
    const s = clampStrength(strength, 0);
    const w =
      0.6 * Math.sin(2 * Math.PI * 0.13 * t) + 0.4 * Math.sin(2 * Math.PI * 0.071 * t + 1.3);
    return 1 + (0.15 + 0.3 * s) * w;
  }

  /**
   * Writes `n` frames. `right` may be null (mono output). `target` is the strength to move
   * toward, in [0, 1].
   */
  render(left: Float32Array, right: Float32Array | null, n: number, target: number): void {
    if (!left || !Number.isFinite(n) || n <= 0) return;
    const count = Math.min(Math.floor(n), left.length, right ? right.length : left.length);
    if (count <= 0) return;
    // Filter coefficients once per block, from the strength at the block's middle.
    const k = this.#smooth;
    let st = clampStrength(this.strength, 0);
    const safeTarget = clampStrength(target, st);
    const mid = st + (safeTarget - st) * (1 - (1 - k) ** (count / 2));
    const fc = Math.min(windCutoffHz(mid), this.sampleRate * 0.45);
    const g = Math.tan((Math.PI * fc) / this.sampleRate);
    const kq = 1 / Q;
    const a1 = 1 / (1 + g * (g + kq));
    const a2 = g * a1;
    const a3 = g * a2;
    const gust = this.gust(this.frames / this.sampleRate, mid);
    const L = this.#l;
    const R = this.#r;
    const rt = getWindWasmRuntime();
    if (
      rt !== null &&
      Number.isFinite(a1) &&
      Number.isFinite(a2) &&
      Number.isFinite(a3) &&
      Number.isFinite(gust)
    ) {
      rt.u32[0] = L.rng;
      rt.u32[1] = R.rng;
      rt.f64[0] = L.ic1;
      rt.f64[1] = L.ic2;
      rt.f64[2] = R.ic1;
      rt.f64[3] = R.ic2;
      rt.f64[4] = st;
      const stereo = right ? 1 : 0;
      if (count === 128) {
        rt.exports.renderWind(128, stereo, safeTarget, k, a1, a2, a3, gust);
        left.set(rt.outL128);
        if (right) right.set(rt.outR128);
      } else if (count <= WIND_WASM_MAX_CHUNK) {
        rt.exports.renderWind(count, stereo, safeTarget, k, a1, a2, a3, gust);
        for (let i = 0; i < count; i++) {
          left[i] = rt.outL[i] as number;
          if (right) right[i] = rt.outR[i] as number;
        }
      } else {
        let offset = 0;
        while (offset < count) {
          const chunk = Math.min(WIND_WASM_MAX_CHUNK, count - offset);
          rt.exports.renderWind(chunk, stereo, safeTarget, k, a1, a2, a3, gust);
          for (let i = 0; i < chunk; i++) {
            left[offset + i] = rt.outL[i] as number;
            if (right) right[offset + i] = rt.outR[i] as number;
          }
          offset += chunk;
        }
      }
      L.rng = (rt.u32[0] ?? L.rng) >>> 0;
      R.rng = (rt.u32[1] ?? R.rng) >>> 0;
      L.ic1 = rt.f64[0] ?? 0;
      L.ic2 = rt.f64[1] ?? 0;
      R.ic1 = rt.f64[2] ?? 0;
      R.ic2 = rt.f64[3] ?? 0;
      this.strength = rt.f64[4] ?? st;
      this.frames += count;
      return;
    }
    for (let i = 0; i < count; i++) {
      st += (safeTarget - st) * k;
      const amp = windGain(st) * gust;
      // Left
      let v0 = L.noise();
      let v3 = v0 - L.ic2;
      let v1 = a1 * L.ic1 + a2 * v3;
      let v2 = L.ic2 + a2 * L.ic1 + a3 * v3;
      L.ic1 = 2 * v1 - L.ic1;
      L.ic2 = 2 * v2 - L.ic2;
      left[i] = flushDenormal(v2 * amp);
      if (right) {
        v0 = R.noise();
        v3 = v0 - R.ic2;
        v1 = a1 * R.ic1 + a2 * v3;
        v2 = R.ic2 + a2 * R.ic1 + a3 * v3;
        R.ic1 = 2 * v1 - R.ic1;
        R.ic2 = 2 * v2 - R.ic2;
        right[i] = flushDenormal(v2 * amp);
      }
    }
    L.ic1 = flushDenormal(L.ic1);
    L.ic2 = flushDenormal(L.ic2);
    R.ic1 = flushDenormal(R.ic1);
    R.ic2 = flushDenormal(R.ic2);
    this.strength = st;
    this.frames += count;
  }
}
