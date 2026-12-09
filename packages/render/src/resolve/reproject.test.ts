import { describe, expect, it } from 'vitest';
import { invert, type Mat4, mat4, NEAR_M, transform, viewProjection } from '../frame/camera.ts';
import { applyJitter, JITTER_PHASES, jitterNdc } from './jitter.ts';
import {
  accumulate,
  cubicGain,
  cubicWeights,
  fromWork,
  historyLobe,
  MAX_RADIANCE,
  MOTION_UNWRITTEN,
  MOTION_UNWRITTEN_MIN,
  reprojectFromDepth,
  rgbToYCoCg,
  sampleWeight,
  TONE_KNEE,
  toneFwd,
  toneInv,
  toWork,
  yCoCgToRgb,
} from './reproject.ts';

const W = 1920;
const H = 1080;
const FOV = (65 * Math.PI) / 180;

/** The matrix as the GPU gets it: float32. */
function f32(m: ArrayLike<number>): Float32Array {
  return Float32Array.from(m);
}

/** uv (0..1, +y down) and reversed-Z depth of a camera-relative point. */
function project(vp: Mat4, x: number, y: number, z: number): { u: number; v: number; d: number } {
  const c = transform(vp, x, y, z, 1, new Float64Array(4));
  const w = c[3] as number;
  return {
    u: ((c[0] as number) / w) * 0.5 + 0.5,
    v: 0.5 - ((c[1] as number) / w) * 0.5,
    d: (c[2] as number) / w,
  };
}

/** A direction (a point at infinity: the sky) to uv. */
function projectDir(vp: Mat4, x: number, y: number, z: number): { u: number; v: number } {
  const c = transform(vp, x, y, z, 0, new Float64Array(4));
  const w = c[3] as number;
  return { u: ((c[0] as number) / w) * 0.5 + 0.5, v: 0.5 - ((c[1] as number) / w) * 0.5 };
}

/** `vp * translate(dx, dy, dz)`: what core calls prevViewProj when the camera moved by -d. */
function withTranslation(vp: Mat4, dx: number, dy: number, dz: number): Mat4 {
  const out = Float64Array.from(vp);
  for (let r = 0; r < 4; r++) {
    out[12 + r] =
      (vp[r] as number) * dx +
      (vp[4 + r] as number) * dy +
      (vp[8 + r] as number) * dz +
      (vp[12 + r] as number);
  }
  return out;
}

/** Camera-relative points the current camera (yaw, pitch) can see, from 0.5 m to 300 km. */
function visiblePoints(yaw: number, pitch: number): [number, number, number][] {
  const pts: [number, number, number][] = [];
  const cy = Math.cos(yaw);
  const sy = Math.sin(yaw);
  for (const dist of [0.5, 3, 40, 900, 20_000, 300_000]) {
    for (const [right, up] of [
      [0, 0],
      [0.7, 0.35],
      [-0.75, -0.3],
      [0.3, -0.38],
      [-0.2, 0.4],
    ] as const) {
      // forward = (cos p cos y, cos p sin y, sin p); right = (-sin y, cos y, 0); up ~ z.
      const fx = Math.cos(pitch) * cy;
      const fy = Math.cos(pitch) * sy;
      const fz = Math.sin(pitch);
      pts.push([
        dist * (fx - sy * right),
        dist * (fy + cy * right),
        dist * (fz + Math.cos(pitch) * up),
      ]);
    }
  }
  return pts;
}

describe('reprojectFromDepth', () => {
  it('a static scene under camera rotation lands on the same texel within 0.01 px', () => {
    const out: [number, number] = [0, 0];
    const jit: [number, number] = [0, 0];
    let checked = 0;
    let worst = 0;
    // 0.2 to 6 degrees a frame (6 degrees is a 360 degree turn in a second).
    for (const dYaw of [0.0035, -0.0175, 0.05, -0.105]) {
      for (const dPitch of [0, 0.004, -0.03]) {
        for (let frame = 0; frame < JITTER_PHASES; frame++) {
          const yaw0 = 0.3 + frame * 0.11;
          const pitch0 = -0.12;
          const yaw1 = yaw0 + dYaw;
          const pitch1 = pitch0 + dPitch;
          const prevVp = viewProjection(yaw0, pitch0, FOV, W / H, mat4());
          const curVp = viewProjection(yaw1, pitch1, FOV, W / H, mat4());
          jitterNdc(frame, W, H, jit);
          const curJittered = applyJitter(curVp, jit[0], jit[1], mat4());
          const inv = mat4();
          expect(invert(curJittered, inv)).toBe(true);
          const invF = f32(inv);
          const prevF = f32(prevVp);
          for (const [x, y, z] of visiblePoints(yaw1, pitch1)) {
            const now = project(curVp, x, y, z);
            if (now.u < 0 || now.u > 1 || now.v < 0 || now.v > 1) continue;
            const before = project(prevVp, x, y, z);
            const ok = reprojectFromDepth(
              now.u,
              now.v,
              Math.fround(now.d),
              invF,
              prevF,
              Math.fround(jit[0]),
              Math.fround(jit[1]),
              out,
            );
            expect(ok).toBe(true);
            const err = Math.hypot((out[0] - before.u) * W, (out[1] - before.v) * H);
            worst = Math.max(worst, err);
            expect(
              err,
              `yaw ${dYaw} pitch ${dPitch} frame ${frame} point ${x},${y},${z}`,
            ).toBeLessThan(0.01);
            checked++;
          }
        }
      }
    }
    expect(checked).toBeGreaterThan(2000);
    console.log(
      `reprojection under rotation: ${checked} points, worst error ${worst.toExponential(2)} px (limit 0.01)`,
    );
  });

  it('reprojects the sky (depth 0) by rotation only', () => {
    const out: [number, number] = [0, 0];
    const jit: [number, number] = [0, 0];
    const prevVp = viewProjection(1.0, 0.2, FOV, W / H, mat4());
    const curVp = viewProjection(1.04, 0.19, FOV, W / H, mat4());
    jitterNdc(5, W, H, jit);
    const inv = mat4();
    invert(applyJitter(curVp, jit[0], jit[1], mat4()), inv);
    // The camera also moved 3 m: the sky must not notice.
    const prevMoved = withTranslation(prevVp, 3, -1, 0.5);
    for (const [x, y, z] of visiblePoints(1.04, 0.19).slice(0, 5)) {
      const now = projectDir(curVp, x, y, z);
      const before = projectDir(prevVp, x, y, z);
      expect(
        reprojectFromDepth(now.u, now.v, 0, f32(inv), f32(prevMoved), jit[0], jit[1], out),
      ).toBe(true);
      expect(Math.hypot((out[0] - before.u) * W, (out[1] - before.v) * H)).toBeLessThan(0.01);
    }
  });

  it('follows the camera when it moves as well as turns', () => {
    const out: [number, number] = [0, 0];
    const jit: [number, number] = [0, 0];
    const prevVp = viewProjection(0.5, -0.05, FOV, W / H, mat4());
    const curVp = viewProjection(0.52, -0.06, FOV, W / H, mat4());
    // The camera moved by (0.4, 0.1, -0.02) m since last frame: a point at p relative to
    // this frame's camera was at p + move relative to last frame's.
    const move = [0.4, 0.1, -0.02] as const;
    const prevViewProj = withTranslation(prevVp, move[0], move[1], move[2]);
    jitterNdc(11, W, H, jit);
    const inv = mat4();
    invert(applyJitter(curVp, jit[0], jit[1], mat4()), inv);
    let checked = 0;
    for (const [x, y, z] of visiblePoints(0.52, -0.06)) {
      const now = project(curVp, x, y, z);
      if (now.u < 0 || now.u > 1 || now.v < 0 || now.v > 1) continue;
      const before = project(prevVp, x + move[0], y + move[1], z + move[2]);
      expect(reprojectFromDepth(now.u, now.v, now.d, inv, prevViewProj, jit[0], jit[1], out)).toBe(
        true,
      );
      // Double precision here: the float32 limit is the rotation test's subject. Close
      // points move many pixels, so this checks the translation is applied, and exactly.
      expect(Math.hypot((out[0] - before.u) * W, (out[1] - before.v) * H)).toBeLessThan(1e-6);
      checked++;
    }
    expect(checked).toBeGreaterThan(15);
  });

  it('with no motion at all, every pixel reprojects onto itself', () => {
    const out: [number, number] = [0, 0];
    const jit: [number, number] = [0, 0];
    const vp = viewProjection(-0.7, 0.1, FOV, W / H, mat4());
    for (let frame = 0; frame < JITTER_PHASES; frame++) {
      jitterNdc(frame, W, H, jit);
      const inv = mat4();
      invert(applyJitter(vp, jit[0], jit[1], mat4()), inv);
      for (const [px, py, d] of [
        [0.5, 0.5, 0.1],
        [1919.5, 1079.5, 1e-6],
        [960.5, 540.5, 0],
        [17.5, 803.5, NEAR_M / 2500],
      ] as const) {
        const u = px / W;
        const v = py / H;
        expect(
          reprojectFromDepth(
            u,
            v,
            Math.fround(d),
            f32(inv),
            f32(vp),
            Math.fround(jit[0]),
            Math.fround(jit[1]),
            out,
          ),
        ).toBe(true);
        expect(Math.abs(out[0] - u) * W).toBeLessThan(0.01);
        expect(Math.abs(out[1] - v) * H).toBeLessThan(0.01);
      }
    }
  });

  it('reports a point that was behind the previous camera', () => {
    const out: [number, number] = [7, 7];
    const curVp = viewProjection(0, 0, FOV, W / H, mat4());
    const inv = mat4();
    invert(curVp, inv);
    // Last frame the camera faced the other way.
    const prevVp = viewProjection(Math.PI, 0, FOV, W / H, mat4());
    expect(reprojectFromDepth(0.5, 0.5, 0.01, inv, prevVp, 0, 0, out)).toBe(false);
    expect(out).toEqual([7, 7]);
  });
});

describe('colour helpers', () => {
  it('YCoCg round-trips and puts luma in the first lane', () => {
    const a: [number, number, number] = [0, 0, 0];
    const b: [number, number, number] = [0, 0, 0];
    for (const [r, g, bl] of [
      [0, 0, 0],
      [1, 1, 1],
      [0.2, 0.7, 0.1],
      [40, 3, 0.5],
      [0, 0, 9],
    ] as const) {
      rgbToYCoCg(r, g, bl, a);
      yCoCgToRgb(a[0], a[1], a[2], b);
      expect(b[0]).toBeCloseTo(r, 12);
      expect(b[1]).toBeCloseTo(g, 12);
      expect(b[2]).toBeCloseTo(bl, 12);
    }
    expect(rgbToYCoCg(1, 1, 1, a)).toEqual([1, 0, 0]);
    expect(rgbToYCoCg(0.5, 0.5, 0.5, a)).toEqual([0.5, 0, 0]);
  });

  it('the blend tone map is reversible, bounded, and nearly linear below white', () => {
    const a: [number, number, number] = [0, 0, 0];
    const b: [number, number, number] = [0, 0, 0];
    for (const [r, g, bl] of [
      [0, 0, 0],
      [0.18, 0.18, 0.18],
      [1, 2, 3],
      [5000, 20, 1],
    ] as const) {
      toneFwd(r, g, bl, a);
      for (const v of a) expect(v).toBeLessThan(TONE_KNEE);
      toneInv(a[0], a[1], a[2], b);
      expect(b[0] / Math.max(r, 1e-9)).toBeCloseTo(r === 0 ? 0 : 1, 6);
      expect(b[1]).toBeCloseTo(g, 4);
      expect(b[2]).toBeCloseTo(bl, 4);
    }
    // One sample of 1000 among fifteen of 0.2 averages to under 1 in this space, not 62.
    let sum = 0;
    for (let i = 0; i < 16; i++) sum += toneFwd(i === 0 ? 1000 : 0.2, 0, 0, a)[0];
    const avg = toneInv(sum / 16, 0, 0, b)[0];
    expect(avg).toBeLessThan(1);
    expect(avg).toBeGreaterThan(0.2);
    // Black and white in equal parts: within 12% of the mean of the light itself.
    const mid = toneInv((toneFwd(0.03, 0, 0, a)[0] + toneFwd(1, 0, 0, a)[0]) / 2, 0, 0, b)[0];
    expect(mid).toBeGreaterThan(0.515 * 0.88);
    expect(mid).toBeLessThanOrEqual(0.515);
  });
});

describe('history filter and accumulation', () => {
  it('cubic weights sum to 1 and return the texel at a texel centre, for every sharpness', () => {
    const w: [number, number, number, number] = [0, 0, 0, 0];
    for (const sharpness of [0, 0.5, 1]) {
      const c = historyLobe(sharpness);
      cubicWeights(0, c, w);
      expect(w[0]).toBeCloseTo(0, 12);
      expect(w[1]).toBeCloseTo(1, 12);
      expect(w[2]).toBeCloseTo(0, 12);
      expect(w[3]).toBeCloseTo(0, 12);
      cubicWeights(1, c, w);
      expect(w[1]).toBeCloseTo(0, 12);
      expect(w[2]).toBeCloseTo(1, 12);
      for (let f = 0; f <= 1; f += 0.125) {
        cubicWeights(f, c, w);
        expect(w[0] + w[1] + w[2] + w[3]).toBeCloseTo(1, 12);
        if (f > 0 && f < 1) {
          expect(w[0]).toBeLessThan(0);
          expect(w[3]).toBeLessThan(0);
          // The 5-tap form folds w1 and w2 into one bilinear tap: both must be positive.
          expect(w[1]).toBeGreaterThan(0);
          expect(w[2]).toBeGreaterThan(0);
        }
      }
    }
    expect(historyLobe(0)).toBe(0.5);
    expect(historyLobe(1)).toBe(0.7);
    expect(historyLobe(7)).toBe(0.7);
  });

  it('sharpness 0 is Catmull-Rom: it reproduces a straight line exactly', () => {
    const w: [number, number, number, number] = [0, 0, 0, 0];
    for (let f = 0; f <= 1; f += 0.125) {
      cubicWeights(f, 0.5, w);
      // Texels at -1, 0, 1, 2 holding a ramp 3x + 2: the sample at f reads 3f + 2.
      expect(w[0] * -1 + w[1] * 2 + w[2] * 5 + w[3] * 8).toBeCloseTo(3 * f + 2, 12);
    }
  });

  it('more sharpness keeps more detail per reprojection, and the feedback still settles', () => {
    let worst = 0;
    for (let cycles = 1 / 64; cycles <= 0.5; cycles += 1 / 64) {
      for (let f = 0; f <= 1; f += 1 / 32) {
        const soft = cubicGain(f, historyLobe(0), cycles);
        const mid = cubicGain(f, historyLobe(0.5), cycles);
        const sharp = cubicGain(f, historyLobe(1), cycles);
        expect(mid).toBeGreaterThanOrEqual(soft - 1e-12);
        expect(sharp).toBeGreaterThanOrEqual(mid - 1e-12);
        // Catmull-Rom never lifts anything.
        expect(soft).toBeLessThanOrEqual(1 + 1e-9);
        worst = Math.max(worst, sharp);
      }
    }
    // The sharpest setting lifts some detail by at most 2% per read...
    expect(worst).toBeGreaterThan(1);
    expect(worst).toBeLessThan(1.02);
    // ...which, fed back every frame through the longest history (24 frames, each new
    // frame 1/24 of the result), still settles: the loop gain is below 1.
    expect(worst * (1 - 1 / 24)).toBeLessThan(0.98);
    // Ten frames of quarter-pixel motion, detail 4 px per cycle: what is left of it.
    const left = (s: number): number => cubicGain(0.25, historyLobe(s), 0.25) ** 10;
    expect(left(0)).toBeLessThan(0.6);
    expect(left(1)).toBeGreaterThan(0.75);
    console.log(
      `detail of 4 px/cycle left after 10 reprojections at 0.25 px: sharpness 0 ${left(0).toFixed(2)}, 0.5 ${left(0.5).toFixed(2)}, 1 ${left(1).toFixed(2)}; largest gain per read ${worst.toFixed(4)}`,
    );
  });

  it('a sample counts fully at the pixel centre and less further away', () => {
    expect(sampleWeight(0, 1.5)).toBe(1);
    expect(sampleWeight(0.5, 1.5)).toBeLessThan(1);
    expect(sampleWeight(1.2, 1.5)).toBeLessThan(sampleWeight(0.5, 1.5));
    expect(sampleWeight(1.2, 1.5)).toBeGreaterThan(0);
  });

  it('accumulation is a running mean until the history is full, then exponential', () => {
    const w: [number] = [0];
    const wMax = 15;
    let weight = 0;
    let value = 0;
    // Samples 1..n with full weight: the running mean of the first n.
    for (let n = 1; n <= 10; n++) {
      const a = accumulate(weight, 1, wMax, w);
      value = value + (n - value) * a;
      weight = w[0];
      expect(a).toBeCloseTo(1 / n, 12);
      expect(value).toBeCloseTo((n + 1) / 2, 12);
    }
    for (let n = 0; n < 100; n++) {
      accumulate(weight, 1, wMax, w);
      weight = w[0];
    }
    expect(weight).toBe(wMax);
    // Full: each new frame is 1/16 of the result.
    expect(accumulate(weight, 1, wMax, w)).toBeCloseTo(1 / 16, 12);
    // No history: the new sample is everything, whatever its weight.
    expect(accumulate(0, 0.1, wMax, w)).toBeCloseTo(1, 5);
    expect(w[0]).toBeCloseTo(0.1, 12);
    // A sample far from the pixel centre barely moves a full history.
    expect(accumulate(wMax, 0.1, wMax, w)).toBeLessThan(0.01);
  });

  it('the unwritten motion marker cannot be mistaken for a motion vector', () => {
    expect(MOTION_UNWRITTEN).toBeGreaterThanOrEqual(MOTION_UNWRITTEN_MIN);
    expect(MOTION_UNWRITTEN_MIN).toBeGreaterThan(1);
  });

  it('fromWork keeps high-chroma YCoCg clamping within rgba16float MAX_RADIANCE', () => {
    // Red history clamped to a yellow + magenta neighbourhood bounded at 3000 HDR.
    const red = toWork(3000, 0, 0, 1, [0, 0, 0] as [number, number, number]);
    const yellow = toWork(3000, 3000, 0, 1, [0, 0, 0] as [number, number, number]);
    const magenta = toWork(3000, 0, 3000, 1, [0, 0, 0] as [number, number, number]);
    const y = Math.max(
      Math.min(red[0], Math.max(yellow[0], magenta[0])),
      Math.min(yellow[0], magenta[0]),
    );
    const co = Math.max(
      Math.min(red[1], Math.max(yellow[1], magenta[1])),
      Math.min(yellow[1], magenta[1]),
    );
    const cg = Math.max(
      Math.min(red[2], Math.max(yellow[2], magenta[2])),
      Math.min(yellow[2], magenta[2]),
    );
    const out = fromWork(y, co, cg, 1, [0, 0, 0] as [number, number, number]);
    expect(out[0]).toBeGreaterThan(0);
    expect(out[0]).toBeLessThanOrEqual(MAX_RADIANCE);
    expect(out[1]).toBeLessThanOrEqual(MAX_RADIANCE);
    expect(out[2]).toBeLessThanOrEqual(MAX_RADIANCE);
    expect(out.every((v) => Number.isFinite(v) && v >= 0 && v <= 65504)).toBe(true);
  });

  it('guards non-finite and overflow inputs across reprojectFromDepth, toneFwd, toWork/fromWork, historyLobe, sampleWeight, and accumulate (#1000)', () => {
    const id = new Float32Array([1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1]);
    const uv: [number, number] = [0.25, 0.75];
    // Overflowing cw = Infinity or NaN cx must return false and leave out untouched.
    const infM = new Float32Array(id);
    infM[15] = Number.POSITIVE_INFINITY;
    expect(reprojectFromDepth(0.5, 0.5, 0.5, id, infM, 0, 0, uv)).toBe(false);
    expect(uv).toEqual([0.25, 0.75]);
    expect(reprojectFromDepth(Number.NaN, 0.5, 0.5, id, id, 0, 0, uv)).toBe(false);
    expect(uv).toEqual([0.25, 0.75]);

    const negTone = toneFwd(-8, -8, -8, [0, 0, 0] as [number, number, number]);
    expect(negTone.every((v) => Number.isFinite(v))).toBe(true);

    const work = toWork(10, 20, 30, Number.NaN, [0, 0, 0] as [number, number, number]);
    expect(work.every((v) => Number.isFinite(v))).toBe(true);
    const back = fromWork(Number.NaN, Number.POSITIVE_INFINITY, -1, Number.POSITIVE_INFINITY, [
      0, 0, 0,
    ] as [number, number, number]);
    expect(back.every((v) => Number.isFinite(v) && v >= 0)).toBe(true);

    expect(historyLobe(Number.NaN)).toBe(0.5);
    expect(sampleWeight(Number.NaN, 1.5)).toBe(0);
    expect(sampleWeight(1, -2)).toBe(1);
    const accOut: [number] = [0];
    const alpha = accumulate(Number.NaN, Number.POSITIVE_INFINITY, Number.NaN, accOut);
    expect(Number.isFinite(alpha)).toBe(true);
    expect(Number.isFinite(accOut[0])).toBe(true);

    expect(reprojectFromDepth(0.5, 0.5, 0.5, null as unknown as Float32Array, id, 0, 0, uv)).toBe(
      false,
    );
    expect(
      reprojectFromDepth(0.5, 0.5, 0.5, id, id, 0, 0, null as unknown as [number, number]),
    ).toBe(false);
    expect(toneFwd(1, 2, 3, null as unknown as [number, number, number])).toBeNull();
  });
});
