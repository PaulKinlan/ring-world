import { QUALITY_TIERS } from '@arcward/core';
import { measureBudget } from '@arcward/perfkit';
import { describe, expect, it } from 'vitest';
import {
  CASCADE_FADE_FRACTION,
  CASCADE_MARGIN_TEXELS,
  CASCADE_NORMAL_BIAS_TEXELS,
  CASTER_REACH_M,
  type CascadeInput,
  cascadeRadius,
  cascadeSphere,
  cascadeSplits,
  computeCascades,
  createCascadeFrame,
  createCascadeInput,
  lightAxes,
  RADIUS_STEPS_PER_OCTAVE,
  SHADOW_DISTANCE_M,
  SPLIT_LAMBDA,
  SPLIT_NEAR_M,
} from './cascades.ts';
import { MAX_CASCADES, SHADOW_UNIFORM_FLOATS, SHADOW_UNIFORM_OFFSETS } from './layout.ts';

const O = SHADOW_UNIFORM_OFFSETS;

function unit(x: number, y: number, z: number): [number, number, number] {
  const l = Math.hypot(x, y, z);
  return [x / l, y / l, z / l];
}

function input(over: Partial<CascadeInput> = {}): CascadeInput {
  return { ...createCascadeInput(), ...over };
}

function tier(level: 'laptop' | 'hero'): Partial<CascadeInput> {
  return {
    cascades: QUALITY_TIERS[level].shadowCascades,
    mapSize: QUALITY_TIERS[level].shadowMapSize,
    distanceM: SHADOW_DISTANCE_M[level],
  };
}

/** clip = cascade `i`'s matrix (as float32, what the GPU gets) times (x, y, z, 1). */
function clip(
  u: Float32Array,
  i: number,
  x: number,
  y: number,
  z: number,
): [number, number, number, number] {
  const m = O.cascadeViewProj + i * 16;
  const at = (j: number) => u[m + j] as number;
  return [
    at(0) * x + at(4) * y + at(8) * z + at(12),
    at(1) * x + at(5) * y + at(9) * z + at(13),
    at(2) * x + at(6) * y + at(10) * z + at(14),
    at(3) * x + at(7) * y + at(11) * z + at(15),
  ];
}

/** The camera's forward, right and up (frame/camera.ts). */
function cameraAxes(yaw: number, pitch: number): number[][] {
  const cy = Math.cos(yaw);
  const sy = Math.sin(yaw);
  const cp = Math.cos(pitch);
  const sp = Math.sin(pitch);
  return [
    [cp * cy, cp * sy, sp],
    [-sy, cy, 0],
    [-sp * cy, -sp * sy, cp],
  ];
}

/**
 * Points on the boundary of the part of the view frustum between `r0` and `r1` metres
 * from the camera: the four corner rays, the four edge-middle rays and the centre ray,
 * each at both distances.
 */
function slicePoints(c: CascadeInput, r0: number, r1: number): [number, number, number][] {
  const [f, r, u] = cameraAxes(c.yaw, c.pitch) as [number[], number[], number[]];
  const th = Math.tan(c.fovRad / 2);
  const tw = th * c.aspect;
  const pts: [number, number, number][] = [];
  for (const ax of [-1, 0, 1]) {
    for (const ay of [-1, 0, 1]) {
      const d = unit(
        (f[0] as number) + (r[0] as number) * tw * ax + (u[0] as number) * th * ay,
        (f[1] as number) + (r[1] as number) * tw * ax + (u[1] as number) * th * ay,
        (f[2] as number) + (r[2] as number) * tw * ax + (u[2] as number) * th * ay,
      );
      for (const dist of [r0, r1]) pts.push([d[0] * dist, d[1] * dist, d[2] * dist]);
    }
  }
  return pts;
}

const SUNS: [string, [number, number, number]][] = [
  ['zenith', [0, 0, 1]],
  ['mid', unit(0.5, -0.3, 0.6)],
  ['low, down the ring', unit(1, 0.1, 0.08)],
  ['low, across the ring', unit(-0.05, -1, 0.05)],
  ['grazing', unit(-1, 1, 1e-4)],
];
const LOOKS: [number, number][] = [
  [0, 0],
  [1.1, -0.3],
  [3.9, 0.7],
  [2.2, Math.PI / 2],
  [5.5, -Math.PI / 2],
];

describe('cascadeSplits', () => {
  it('ends the last cascade at the shadow distance and rises strictly', () => {
    for (const count of [1, 2, 3, 4]) {
      const out = new Float64Array(count);
      cascadeSplits(count, SPLIT_NEAR_M, 1200, SPLIT_LAMBDA, out);
      expect(out[count - 1]).toBe(1200);
      let prev = SPLIT_NEAR_M;
      for (const d of out) {
        expect(d).toBeGreaterThan(prev);
        prev = d;
      }
    }
  });

  it('is geometric at lambda 1 and equal steps at lambda 0', () => {
    const out = new Float64Array(4);
    cascadeSplits(4, 1, 10_000, 1, out);
    expect([...out]).toEqual([10, 100, 1000, 10_000].map((v) => expect.closeTo(v, 6)));
    cascadeSplits(4, 100, 900, 0, out);
    expect([...out]).toEqual([300, 500, 700, 900]);
  });

  it('blends the two by lambda', () => {
    const out = new Float64Array(2);
    cascadeSplits(2, 2, 400, 0.85, out);
    // geometric: 2 * sqrt(200) = 28.284...; equal: 2 + 398 / 2 = 201.
    expect(out[0]).toBeCloseTo(0.85 * 2 * Math.sqrt(200) + 0.15 * 201, 9);
    expect(out[1]).toBe(400);
  });

  it('writes at an offset and nowhere else', () => {
    const out = new Float32Array(6).fill(-1);
    cascadeSplits(2, 2, 400, 0.85, out, 3);
    expect([out[0], out[1], out[2], out[5]]).toEqual([-1, -1, -1, -1]);
    expect(out[4]).toBe(400);
  });

  it('gives each quality tier its cascades: 2 to 400 m (laptop), 4 to 1200 m (hero)', () => {
    const u = new Float32Array(SHADOW_UNIFORM_FLOATS);
    expect(computeCascades(input(tier('laptop')), u)).toBe(2);
    const laptop = [...u.subarray(O.cascadeFar, O.cascadeFar + 4)];
    expect(laptop[0]).toBeCloseTo(54.19, 1);
    expect(laptop.slice(1)).toEqual([400, 0, 0]);
    expect(computeCascades(input(tier('hero')), u)).toBe(4);
    const hero = [...u.subarray(O.cascadeFar, O.cascadeFar + 4)];
    expect(hero[0]).toBeCloseTo(53.64, 1);
    expect(hero[1]).toBeCloseTo(131.79, 1);
    expect(hero[2]).toBeCloseTo(341.17, 1);
    expect(hero[3]).toBe(1200);
  });
});

describe('cascadeSphere and cascadeRadius', () => {
  it('holds the camera and every corner ray out to the far distance', () => {
    const s = new Float64Array(2);
    for (const fov of [0.2, 0.8, 1.2, 1.7, 2.6]) {
      for (const aspect of [0.5, 1, 16 / 9, 3.5]) {
        cascadeSphere(100, fov, aspect, s);
        const ahead = s[0] as number;
        const radius = s[1] as number;
        expect(ahead).toBeLessThanOrEqual(radius * (1 + 1e-12)); // the camera is inside
        const c = input({ fovRad: fov, aspect });
        for (const p of slicePoints(c, 0, 100)) {
          expect(Math.hypot(p[0] - ahead, p[1], p[2])).toBeLessThanOrEqual(radius * (1 + 1e-9));
        }
        // And it is tight: a far corner touches it.
        const corner = slicePoints(c, 0, 100)[1] as [number, number, number];
        expect(Math.hypot(corner[0] - ahead, corner[1], corner[2])).toBeCloseTo(radius, 6);
      }
    }
  });

  it('rounds the radius up to a step, with the margin inside', () => {
    for (const r of [3.3, 60.6, 487.9, 1000]) {
      const q = cascadeRadius(r, 1024);
      const steps = Math.log2(q) * RADIUS_STEPS_PER_OCTAVE;
      expect(steps).toBeCloseTo(Math.round(steps), 9);
      const texel = (2 * q) / 1024;
      expect(q - r).toBeGreaterThanOrEqual(CASCADE_MARGIN_TEXELS * texel * (1 - 1e-12));
      expect(q / r).toBeLessThan(2 ** (1 / RADIUS_STEPS_PER_OCTAVE) * 1.01);
    }
    // A radius already on a step (after the margin) stays there.
    const onStep = 64 * (1 - 8 / 1024);
    expect(cascadeRadius(onStep, 1024)).toBeCloseTo(64, 9);
  });
});

describe('lightAxes', () => {
  it('is orthonormal, has the camera handedness, and is +u, +s at the zenith', () => {
    const a = new Float64Array(6);
    lightAxes(0, 0, 1, a);
    expect([...a]).toEqual([0, 1, 0, 1, 0, 0].map((v) => expect.closeTo(v, 12)));
    for (const [, s] of SUNS) {
      lightAxes(s[0], s[1], s[2], a);
      const r = [a[0], a[1], a[2]] as number[];
      const u = [a[3], a[4], a[5]] as number[];
      const dot = (p: number[], q: number[]) =>
        (p[0] as number) * (q[0] as number) +
        (p[1] as number) * (q[1] as number) +
        (p[2] as number) * (q[2] as number);
      expect(dot(r, r)).toBeCloseTo(1, 12);
      expect(dot(u, u)).toBeCloseTo(1, 12);
      expect(dot(r, u)).toBeCloseTo(0, 12);
      expect(dot(r, s)).toBeCloseTo(0, 12);
      expect(dot(u, s)).toBeCloseTo(0, 12);
      // right x up points away from the star, as the camera's right x up is its forward.
      const cross = [
        (r[1] as number) * (u[2] as number) - (r[2] as number) * (u[1] as number),
        (r[2] as number) * (u[0] as number) - (r[0] as number) * (u[2] as number),
        (r[0] as number) * (u[1] as number) - (r[1] as number) * (u[0] as number),
      ];
      expect(dot(cross, s)).toBeCloseTo(-1, 12);
    }
  });
});

describe('computeCascades', () => {
  it('writes only its own fields of the uniform block', () => {
    const u = new Float32Array(SHADOW_UNIFORM_FLOATS).fill(-7);
    const c = input({ ...tier('laptop') });
    expect(computeCascades(c, u)).toBe(2);
    expect([...u.subarray(O.cascadeInfo, O.cascadeInfo + 4)]).toEqual([
      2,
      1024,
      1 / 1024,
      400 * CASCADE_FADE_FRACTION,
    ]);
    // Cascades 2 and 3 are not in use on the laptop tier: their matrices are untouched.
    for (let i = O.cascadeViewProj + 32; i < O.cascadeFar; i++) expect(u[i]).toBe(-7);
    for (let i = O.hfLevel; i < SHADOW_UNIFORM_FLOATS; i++) expect(u[i]).toBe(-7);
  });

  it('puts every corner of each frustum slice inside its cascade, with the margin', () => {
    for (const level of ['laptop', 'hero'] as const) {
      const u = new Float32Array(SHADOW_UNIFORM_FLOATS);
      const frame = createCascadeFrame();
      for (const [name, sun] of SUNS) {
        for (const [yaw, pitch] of LOOKS) {
          for (const [fovRad, aspect] of [
            [1.2, 16 / 9],
            [0.5, 21 / 9],
            [1.9, 0.6],
          ] as const) {
            const c = input({
              ...tier(level),
              sunX: sun[0],
              sunY: sun[1],
              sunZ: sun[2],
              yaw,
              pitch,
              fovRad,
              aspect,
              camS: 123_456.789,
              camU: -9_876.5,
              camH: 37.25,
            });
            const count = computeCascades(c, u, frame);
            expect(count).toBe(QUALITY_TIERS[level].shadowCascades);
            const edge = 1 - (2 * (CASCADE_MARGIN_TEXELS - 0.5)) / c.mapSize + 1e-5;
            for (let i = 0; i < count; i++) {
              const far = u[O.cascadeFar + i] as number;
              // From the camera itself (not only from where cascade i - 1 ends) to far.
              const pts = [...slicePoints(c, 0, far), ...slicePoints(c, far * 0.5, far)];
              for (const p of pts) {
                const [x, y, z, w] = clip(u, i, p[0], p[1], p[2]);
                const where = `${level} ${name} yaw ${yaw} pitch ${pitch} fov ${fovRad} cascade ${i}`;
                expect(w, where).toBe(1);
                expect(Math.abs(x), where).toBeLessThanOrEqual(edge);
                expect(Math.abs(y), where).toBeLessThanOrEqual(edge);
                expect(z, where).toBeGreaterThan(0);
                expect(z, where).toBeLessThan(1);
                // A caster CASTER_REACH_M nearer the star still has a depth of its own.
                const k = CASTER_REACH_M * 0.999;
                const up = clip(u, i, p[0] + sun[0] * k, p[1] + sun[1] * k, p[2] + sun[2] * k);
                expect(up[2], where).toBeGreaterThan(0);
                expect(up[2], where).toBeLessThan(z);
                expect(up[0], where).toBeCloseTo(x, 4);
                expect(up[1], where).toBeCloseTo(y, 4);
              }
            }
          }
        }
      }
    }
  });

  it('reports each cascade as a sphere that matches its matrix', () => {
    const u = new Float32Array(SHADOW_UNIFORM_FLOATS);
    const frame = createCascadeFrame();
    const sun = unit(0.5, -0.3, 0.6);
    const c = input({ ...tier('hero'), sunX: sun[0], sunY: sun[1], sunZ: sun[2], yaw: 0.7 });
    computeCascades(c, u, frame);
    expect(frame.count).toBe(4);
    expect(frame.mapSize).toBe(2048);
    expect([...frame.sun]).toEqual(sun.map((v) => expect.closeTo(v, 12)));
    for (let i = 0; i < 4; i++) {
      const [x, y, z] = [0, 1, 2].map((j) => frame.sphere[i * 4 + j] as number) as [
        number,
        number,
        number,
      ];
      const r = frame.sphere[i * 4 + 3] as number;
      const centre = clip(u, i, x, y, z);
      expect(centre[0]).toBeCloseTo(0, 5);
      expect(centre[1]).toBeCloseTo(0, 5);
      expect(frame.texelM[i]).toBeCloseTo((2 * r) / 2048, 12);
      expect(frame.depthRangeM[i]).toBeCloseTo(2 * r + CASTER_REACH_M, 9);
      // The far side of the sphere is at depth 1, its near side CASTER_REACH_M inside 0.
      expect(clip(u, i, x - sun[0] * r, y - sun[1] * r, z - sun[2] * r)[2]).toBeCloseTo(1, 5);
      const nearSide = clip(u, i, x + sun[0] * r, y + sun[1] * r, z + sun[2] * r)[2];
      expect(nearSide).toBeCloseTo(CASTER_REACH_M / (2 * r + CASTER_REACH_M), 5);
      expect(Math.fround(frame.farM[i] as number)).toBe(u[O.cascadeFar + i]);
      expect(Math.fround((frame.texelM[i] as number) * CASCADE_NORMAL_BIAS_TEXELS)).toBe(
        u[O.cascadeBias + i],
      );
      expect([...frame.viewProj.subarray(i * 16, i * 16 + 16)]).toEqual([
        ...u.subarray(O.cascadeViewProj + i * 16, O.cascadeViewProj + i * 16 + 16),
      ]);
    }
  });

  it('has depth 0 nearest the star, +u to the right and +s up the map at the zenith', () => {
    const u = new Float32Array(SHADOW_UNIFORM_FLOATS);
    computeCascades(input({ ...tier('laptop') }), u);
    const a = clip(u, 0, 10, 5, 0);
    expect(clip(u, 0, 10, 5, 20)[2]).toBeLessThan(a[2]);
    expect(clip(u, 0, 10, 6, 0)[0]).toBeGreaterThan(a[0]);
    expect(clip(u, 0, 11, 5, 0)[1]).toBeGreaterThan(a[1]);
  });

  describe('texel snapping', () => {
    /**
     * Where a fixed point of the world lands in cascade `i`'s map, in texels, as the
     * camera goes through `cams`. Without snapping it would slide with the camera.
     */
    function texelsOf(
      base: CascadeInput,
      i: number,
      point: [number, number, number],
      cams: Partial<CascadeInput>[],
    ): [number, number][] {
      const u = new Float32Array(SHADOW_UNIFORM_FLOATS);
      return cams.map((over) => {
        const c = { ...base, ...over };
        computeCascades(c, u);
        const [x, y] = clip(u, i, point[0] - c.camS, point[1] - c.camU, point[2] - c.camH);
        return [(x * 0.5 + 0.5) * c.mapSize, (y * 0.5 + 0.5) * c.mapSize];
      });
    }

    it('keeps the projection still while the camera moves by less than a texel', () => {
      for (const [name, sun] of SUNS) {
        const base = input({
          ...tier('laptop'),
          sunX: sun[0],
          sunY: sun[1],
          sunZ: sun[2],
          camS: 5000,
          camU: 200,
          camH: 30,
          yaw: 0.4,
          pitch: -0.2,
        });
        // Cascade 0 has texels of 0.088 m. 200 steps of 1.6 mm (a fiftieth of a texel) in
        // a slanted direction: 0.33 m in all, under four texels.
        const cams: Partial<CascadeInput>[] = [];
        for (let k = 0; k < 200; k++) {
          cams.push({ camS: 5000 + k * 0.0011, camU: 200 - k * 0.0009, camH: 30 + k * 0.0008 });
        }
        const at = texelsOf(base, 0, [5020, 190, 28], cams);
        const first = at[0] as [number, number];
        let prev = first;
        let steps = 0;
        for (const p of at) {
          const dx = p[0] - first[0];
          const dy = p[1] - first[1];
          // Still, or stepped by whole texels: never a fraction of one.
          expect(Math.abs(dx - Math.round(dx)), name).toBeLessThan(2e-3);
          expect(Math.abs(dy - Math.round(dy)), name).toBeLessThan(2e-3);
          if (Math.round(p[0] - prev[0]) !== 0 || Math.round(p[1] - prev[1]) !== 0) steps++;
          prev = p;
        }
        // At most four texel steps along each axis in the whole walk: every other one of
        // the 199 moves left the projection exactly where it was.
        expect(steps, name).toBeLessThanOrEqual(8);
        const last = at[at.length - 1] as [number, number];
        expect(Math.abs(Math.round(last[0] - first[0])), name).toBeLessThanOrEqual(4);
        expect(Math.abs(Math.round(last[1] - first[1])), name).toBeLessThanOrEqual(4);
      }
    });

    it('steps by whole texels when the camera turns, at every cascade', () => {
      for (const level of ['laptop', 'hero'] as const) {
        const sun = unit(0.5, -0.3, 0.6);
        const base = input({
          ...tier(level),
          sunX: sun[0],
          sunY: sun[1],
          sunZ: sun[2],
          camS: 77_000.25,
          camU: -3_000.5,
          camH: 12,
        });
        const cams: Partial<CascadeInput>[] = [];
        for (let k = 0; k < 60; k++) cams.push({ yaw: k * 0.11, pitch: Math.sin(k * 0.7) * 1.4 });
        for (let i = 0; i < QUALITY_TIERS[level].shadowCascades; i++) {
          const at = texelsOf(base, i, [77_010, -3_005, 10], cams);
          const first = at[0] as [number, number];
          for (const [x, y] of at) {
            const dx = x - first[0];
            const dy = y - first[1];
            expect(Math.abs(dx - Math.round(dx)), `${level} cascade ${i}`).toBeLessThan(5e-3);
            expect(Math.abs(dy - Math.round(dy)), `${level} cascade ${i}`).toBeLessThan(5e-3);
          }
        }
      }
    });

    it('stays snapped at great-ring distances, where float64 resolves 0.1 mm', () => {
      // Great rings have the star at the zenith. 9.5e11 m along, 7e8 m across.
      const base = input({ ...tier('hero'), camS: 9.5e11, camU: 7e8, camH: 50, yaw: 2.5 });
      const cams: Partial<CascadeInput>[] = [];
      for (let k = 0; k < 120; k++) cams.push({ camS: 9.5e11 + k * 0.004, camU: 7e8 - k * 0.003 });
      const at = texelsOf(base, 0, [9.5e11 + 15, 7e8 - 8, 48], cams);
      const first = at[0] as [number, number];
      for (const [x, y] of at) {
        const dx = x - first[0];
        const dy = y - first[1];
        expect(Math.abs(dx - Math.round(dx))).toBeLessThan(5e-3);
        expect(Math.abs(dy - Math.round(dy))).toBeLessThan(5e-3);
      }
    });

    it('keeps the texel size when the camera turns or the field of view changes a little', () => {
      const u = new Float32Array(SHADOW_UNIFORM_FLOATS);
      const frame = createCascadeFrame();
      const sizes = new Set<number>();
      for (const [yaw, pitch] of LOOKS) {
        for (const fovRad of [1.2, 1.21, 1.22]) {
          computeCascades(input({ ...tier('hero'), yaw, pitch, fovRad }), u, frame);
          sizes.add(frame.texelM[0] as number);
        }
      }
      expect(sizes.size).toBe(1);
    });
  });

  it('is finite at the zenith and with the camera straight up or down', () => {
    const u = new Float32Array(SHADOW_UNIFORM_FLOATS);
    const frame = createCascadeFrame();
    const suns: [number, number, number][] = [
      [0, 0, 1],
      [0, 0, 5], // not normalised
      [1e-12, -1e-12, 1],
      unit(1, 0, 1e-6),
      unit(0, -1, 1e-6),
    ];
    for (const sun of suns) {
      for (const pitch of [Math.PI / 2, -Math.PI / 2, 0, 1.5607]) {
        for (const yaw of [0, 1, Math.PI, 6.2]) {
          for (const [fovRad, aspect] of [
            [1.2, 16 / 9],
            [0.001, 1],
            [Math.PI, 2],
            [1.2, 0],
            [1.2, 1e6],
          ] as const) {
            u.fill(Number.NaN);
            const c = input({
              ...tier('hero'),
              sunX: sun[0],
              sunY: sun[1],
              sunZ: sun[2],
              yaw,
              pitch,
              fovRad,
              aspect,
              camS: 9.5e11,
              camU: -7e8,
              camH: 1e4,
            });
            expect(computeCascades(c, u, frame)).toBe(4);
            for (let i = 0; i < O.hfLevel; i++) {
              expect(Number.isFinite(u[i]), `float ${i}, sun ${sun}, pitch ${pitch}`).toBe(true);
            }
            for (const v of [...frame.sphere, ...frame.texelM, ...frame.depthRangeM]) {
              expect(Number.isFinite(v)).toBe(true);
            }
            // The matrix is a rotation and scale, never collapsed: its 3x3 part has the
            // determinant 1 / (r * r * range), positive (the camera's handedness).
            for (let i = 0; i < 4; i++) {
              const m = O.cascadeViewProj + i * 16;
              const a = (j: number) => u[m + j] as number;
              const det =
                a(0) * (a(5) * a(10) - a(9) * a(6)) -
                a(4) * (a(1) * a(10) - a(9) * a(2)) +
                a(8) * (a(1) * a(6) - a(5) * a(2));
              const r = frame.sphere[i * 4 + 3] as number;
              const expected = 1 / (r * r * (frame.depthRangeM[i] as number));
              expect(det / expected).toBeCloseTo(1, 3);
            }
          }
        }
      }
    }
  });

  it('has no cascades when the star is at or below the horizon, or is not a direction', () => {
    const u = new Float32Array(SHADOW_UNIFORM_FLOATS).fill(3);
    const frame = createCascadeFrame();
    const none: [number, number, number][] = [
      [1, 0, 0],
      unit(0.3, 0.2, -0.5),
      [0, 0, -1],
      [0, 0, 0],
      [Number.NaN, 0, 1],
      [0, 0, Number.NaN],
      [0, 0, Number.POSITIVE_INFINITY],
    ];
    for (const sun of none) {
      frame.count = 9;
      const c = input({ ...tier('hero'), sunX: sun[0], sunY: sun[1], sunZ: sun[2] });
      expect(computeCascades(c, u, frame), `sun ${sun}`).toBe(0);
      expect(frame.count).toBe(0);
      expect([...u.subarray(O.cascadeFar, O.cascadeFar + 4)]).toEqual([0, 0, 0, 0]);
      expect([...u.subarray(O.cascadeBias, O.cascadeBias + 4)]).toEqual([0, 0, 0, 0]);
      expect([...u.subarray(O.cascadeInfo, O.cascadeInfo + 4)]).toEqual([0, 2048, 1 / 2048, 0]);
      expect(u[O.cascadeViewProj]).toBe(3); // matrices left alone
      expect(u[O.hfLevel]).toBe(3);
    }
    expect(computeCascades(input({ ...tier('hero'), cascades: 0 }), u)).toBe(0);
    expect(computeCascades(input({ ...tier('hero'), distanceM: 0 }), u)).toBe(0);
  });

  it('guards NaN/degenerate cascades, mapSize, distanceM, fovRad, and camera pose', () => {
    const s = new Float64Array(2);
    cascadeSphere(100, Number.NaN, 16 / 9, s);
    expect(Number.isFinite(s[0]) && (s[0] as number) > 0).toBe(true);
    expect(Number.isFinite(s[1]) && (s[1] as number) > 0).toBe(true);
    cascadeSphere(Number.NaN, 1.2, 1, s);
    expect([s[0], s[1]]).toEqual([0, 0]);

    expect(Number.isFinite(cascadeRadius(10, 2 * CASCADE_MARGIN_TEXELS))).toBe(true);
    expect(Number.isFinite(cascadeRadius(10, 0))).toBe(true);
    expect(Number.isFinite(cascadeRadius(Number.NaN, 1024))).toBe(true);

    const u = new Float32Array(SHADOW_UNIFORM_FLOATS).fill(7);
    const frame = createCascadeFrame();
    const badInputs: Partial<CascadeInput>[] = [
      { cascades: Number.NaN },
      { mapSize: Number.NaN },
      { mapSize: 2 * CASCADE_MARGIN_TEXELS },
      { distanceM: Number.POSITIVE_INFINITY },
      { camS: Number.NaN },
      { camU: Number.POSITIVE_INFINITY },
      { camH: Number.NaN },
      { yaw: Number.NaN },
      { pitch: Number.NaN },
    ];
    for (const over of badInputs) {
      expect(computeCascades(input({ ...tier('hero'), ...over }), u, frame)).toBe(0);
      expect(frame.count).toBe(0);
      expect(Number.isFinite(u[O.cascadeInfo])).toBe(true);
      expect(Number.isFinite(u[O.cascadeInfo + 1])).toBe(true);
      expect(Number.isFinite(u[O.cascadeInfo + 2])).toBe(true);
      expect(Number.isFinite(u[O.cascadeInfo + 3])).toBe(true);
    }
  });

  it('never uses more than MAX_CASCADES', () => {
    const u = new Float32Array(SHADOW_UNIFORM_FLOATS).fill(5);
    expect(computeCascades(input({ ...tier('hero'), cascades: 9 }), u)).toBe(MAX_CASCADES);
    expect(u[O.hfLevel]).toBe(5);
  });

  it('is cheap: four cascades in well under 0.02 ms', async () => {
    const u = new Float32Array(SHADOW_UNIFORM_FLOATS);
    const frame = createCascadeFrame();
    const c = input({ ...tier('hero'), sunX: 0.5, sunY: -0.3, sunZ: 0.6 });
    const n = 2000;
    let k = 0;
    const m = await measureBudget(
      () => {
        for (let i = 0; i < n; i++) {
          k++;
          c.yaw = k * 1e-4;
          c.camS = k * 0.01;
          computeCascades(c, u, frame);
        }
      },
      { rounds: 5, warmups: 1, pauseMs: 5 },
    );
    const ms = m.normalisedMs / n;
    console.log(
      `computeCascades, 4 cascades: ${(ms * 1000).toFixed(3)} us per call (raw=${((m.ms / n) * 1000).toFixed(3)} us, factor=${m.runnerFactor.toFixed(2)}x)`,
    );
    // Budget 0.02 ms a frame; the test fails only at ten times that (AGENTS.md rule 9).
    expect(ms).toBeLessThan(0.2);
  });
});
