// CPU checks for the parts of ground cover whose GPU side cannot be unit tested directly:
// the early density bound, the terrain-triangle height, the pitched view cone and grid
// bounds, and wind phases across floating-origin rebases. Each mirrors code in scatter.wgsl
// or groundcover.wgsl; where a constant is duplicated in WGSL, it is compared here.
import { plantSpecies } from '@arcward/content';
import { CIRC_QUANTUM_M, TILE_BASE_M } from '@arcward/core';
import { describe, expect, it } from 'vitest';
import {
  CELL_SIZE_M,
  CELLS_PER_HA,
  CONE_MARGIN_M,
  clumpAmplitude,
  clumpDensityUpperBound,
  computeGridFrameInto,
  computeWindPhasesInto,
  createGridFrame,
  effectiveCellDensity,
  frustumAzimuthHalfAngle,
  GROUNDCOVER_RANGE_M,
  outsideViewCone,
  triangleLerp,
  WIND_TERMS,
} from './cell.ts';
import groundcoverWgsl from './groundcover.wgsl?raw';
import scatterWgsl from './scatter.wgsl?raw';

function vec3Const(src: string, name: string): number[] {
  const m = new RegExp(`const ${name}: vec3<f32> = vec3<f32>\\(([^)]*)\\);`).exec(src);
  if (!m?.[1]) throw new Error(`${name} not found in WGSL`);
  return m[1].split(',').map((x) => Number(x.trim()));
}

describe('groundcover early density bound', () => {
  it('is never below any shipped species density, on either side of the clump noise mean', () => {
    const covers = plantSpecies().filter((s) => s.kind === 'groundcover');
    expect(covers.length).toBeGreaterThanOrEqual(4);
    let maxP = 0;
    let maxAmp = 0;
    let minAmp = Number.POSITIVE_INFINITY;
    for (const sp of covers) {
      maxP = Math.max(maxP, Math.min(1, sp.densityPerHa / CELLS_PER_HA));
      const amp = clumpAmplitude(sp.densityPerHa, sp.clumping);
      maxAmp = Math.max(maxAmp, amp);
      minAmp = Math.min(minAmp, amp);
    }
    for (let i = 0; i <= 100; i++) {
      const clump = i / 100;
      const bound = clumpDensityUpperBound(maxP, minAmp, maxAmp, clump);
      for (const sp of covers) {
        const eff = effectiveCellDensity(sp.densityPerHa, sp.clumping, clump);
        expect(eff, `${sp.id} at clump ${clump}`).toBeLessThanOrEqual(bound + 1e-12);
      }
    }
    // The bound this replaced used the largest amplitude on both sides. Below the mean that
    // fell under a real species density whenever amplitudes differ (review of #310).
    if (maxAmp > minAmp) {
      const oldBound = Math.max(0, Math.min(1, maxP * (1 + maxAmp * (0.25 * 2 - 1))));
      expect(clumpDensityUpperBound(maxP, minAmp, maxAmp, 0.25)).toBeGreaterThan(oldBound);
    }
  });
});

describe('groundcover root height on the terrain triangles', () => {
  it('follows the v00-v11 diagonal split rather than the bilinear patch', () => {
    // Corner heights from the review: bilinear gives 25.2 at the centre, the mesh draws 25.0.
    expect(triangleLerp(25, 25.4, 25.4, 25, 0.5, 0.5)).toBeCloseTo(25, 12);
    expect(triangleLerp(1, 2, 3, 4, 0, 0)).toBe(1);
    expect(triangleLerp(1, 2, 3, 4, 1, 0)).toBe(2);
    expect(triangleLerp(1, 2, 3, 4, 0, 1)).toBe(3);
    expect(triangleLerp(1, 2, 3, 4, 1, 1)).toBe(4);
    // Lower triangle (v00, v10, v11) and upper triangle (v00, v01, v11).
    expect(triangleLerp(25, 25.4, 25.4, 25, 0.75, 0.25)).toBeCloseTo(25.2, 12);
    expect(triangleLerp(25, 25.4, 25.4, 25, 0.25, 0.75)).toBeCloseTo(25.2, 12);
    // Continuous across the diagonal.
    const a = triangleLerp(3, 9, -2, 5, 0.4, 0.4 - 1e-9);
    const b = triangleLerp(3, 9, -2, 5, 0.4, 0.4 + 1e-9);
    expect(Math.abs(a - b)).toBeLessThan(1e-7);
  });
});

describe('groundcover view cone and grid bounds from the pitched frustum', () => {
  it('keeps every ground point the frustum can see, at eye height and from the air', () => {
    const grid = createGridFrame();
    const C = 64 * CIRC_QUANTUM_M;
    const maxRange = GROUNDCOVER_RANGE_M.high;
    let checked = 0;
    let missed = 0;
    let firstMiss = '';
    for (const pitch of [0.5, 0.2, 0, -0.22, -0.6, -0.9, -1.0, -1.2, -1.45]) {
      for (const fov of [0.9, 1.15, 1.2]) {
        for (const aspect of [16 / 9, 4 / 3, 0.6]) {
          for (const yaw of [0, 0.35, Math.PI / 4, 2.2, -2.9]) {
            const cam = { ts0: 100, s: 21.3, u: 37.9, h: 0 };
            const origin = { absS: 100 * TILE_BASE_M, u: 0 };
            computeGridFrameInto(cam, origin, C, yaw, pitch, fov, aspect, 'high', 0, true, grid);
            expect(grid.enabled).toBe(true);
            const camCellS = (grid.camDs - grid.tableOriginDs) / CELL_SIZE_M;
            const camCellU = (grid.camDu - grid.tableOriginDu) / CELL_SIZE_M;
            const tanV = Math.tan(fov / 2);
            const tanH = tanV * aspect;
            const fS = Math.cos(yaw);
            const fU = Math.sin(yaw);
            for (const eyeH of [1.75, 20, 45]) {
              for (let iy = -4; iy <= 4; iy++) {
                for (let ix = -4; ix <= 4; ix++) {
                  const x = (ix / 4) * tanH;
                  const y = (iy / 4) * tanV;
                  // Ray = forward + y * up + x * right, split into horizontal and vertical.
                  const fwd = Math.cos(pitch) - y * Math.sin(pitch);
                  const down = -(Math.sin(pitch) + y * Math.cos(pitch));
                  if (down <= 1e-6) continue;
                  const t = eyeH / down;
                  const toS = t * (fwd * fS - x * fU);
                  const toU = t * (fwd * fU + x * fS);
                  if (Math.hypot(toS, toU) > maxRange) continue;
                  checked++;
                  const cellS = Math.floor(camCellS + toS / CELL_SIZE_M);
                  const cellU = Math.floor(camCellU + toU / CELL_SIZE_M);
                  const kept =
                    !outsideViewCone(toS, toU, fS, fU, grid.coneCos) &&
                    cellS >= grid.minRelCellS &&
                    cellS < grid.maxRelCellS &&
                    cellU >= grid.minRelCellU &&
                    cellU < grid.maxRelCellU;
                  if (!kept) {
                    // One assertion per miss rather than five per point: this loop visits
                    // over 100,000 points and took 8 s on a busy CI machine with `expect` inside.
                    missed++;
                    firstMiss ||= `pitch ${pitch} fov ${fov} aspect ${aspect} yaw ${yaw} h ${eyeH} at (${ix}, ${iy})`;
                  }
                }
              }
            }
          }
        }
      }
    }
    expect(missed, `first visible point culled: ${firstMiss}`).toBe(0);
    expect(checked).toBeGreaterThan(10_000);
  });

  it('sees every direction when the frustum contains straight down, and stays narrow when level', () => {
    // The case from the review: pitch -1.2, fov 1.2, 16:9 looks past the nadir.
    expect(frustumAzimuthHalfAngle(-1.2, 1.2, 16 / 9)).toBe(Math.PI);
    const grid = createGridFrame();
    const cam = { ts0: 100, s: 21.3, u: 37.9, h: 0 };
    const origin = { absS: 100 * TILE_BASE_M, u: 0 };
    computeGridFrameInto(
      cam,
      origin,
      64 * CIRC_QUANTUM_M,
      0.4,
      -1.2,
      1.2,
      16 / 9,
      'low',
      0,
      true,
      grid,
    );
    expect(grid.coneCos).toBe(-1);
    const side = Math.round((2 * GROUNDCOVER_RANGE_M.low) / CELL_SIZE_M);
    expect(grid.cols).toBeGreaterThanOrEqual(side);
    expect(grid.rows).toBeGreaterThanOrEqual(side);

    // Level view: the cone is the horizontal half field of view plus the angular margin.
    const level = frustumAzimuthHalfAngle(0, 1.2, 16 / 9);
    expect(level).toBeCloseTo(Math.atan(Math.tan(0.6) * (16 / 9)) + 0.08, 9);
    // Pitching down widens it, and it stays below a right angle until the nadir is in view.
    const pitched = frustumAzimuthHalfAngle(-0.6, 1.2, 16 / 9);
    expect(pitched).toBeGreaterThan(level);
    expect(pitched).toBeLessThan(Math.PI / 2);
  });

  it('uses the same cone margin in scatter.wgsl', () => {
    const m = /const CONE_MARGIN_M: f32 = ([0-9.]+);/.exec(scatterWgsl);
    expect(Number(m?.[1])).toBe(CONE_MARGIN_M);
  });
});

describe('groundcover wind phase', () => {
  const tau = Math.PI * 2;
  const wrapPi = (a: number) => a - tau * Math.round(a / tau);

  it('gives a blade the same sway argument from any floating origin, including across s = 0', () => {
    const C = 3 * CIRC_QUANTUM_M;
    const blade = { absS: 5, u: 123.4 };
    const origins = [
      { absS: C - 10, u: 100 }, // just before the seam
      { absS: 20, u: -900 }, // rebased across it
      { absS: 1000.5, u: 50 }, // a further 1,000 m rebase
      { absS: C - 1000, u: 4_000_000 },
    ];
    const timeS = 43_200.25;
    const args: number[][] = [];
    for (const o of origins) {
      const phases = new Float64Array(3);
      computeWindPhasesInto(timeS, o.absS, o.u, phases);
      const relS = blade.absS - o.absS - C * Math.round((blade.absS - o.absS) / C);
      args.push(WIND_TERMS.map((t, i) => (phases[i] ?? 0) + t.kS * relS + t.kU * (blade.u - o.u)));
    }
    const first = args[0] as number[];
    for (const other of args.slice(1)) {
      for (let i = 0; i < 3; i++) {
        expect(Math.abs(wrapPi((other[i] ?? 0) - (first[i] ?? 0)))).toBeLessThan(1e-6);
      }
    }
  });

  it('advances with time at each term rate and stays in [0, 2 PI)', () => {
    const a = new Float64Array(3);
    const b = new Float64Array(3);
    computeWindPhasesInto(100, 5000, 70, a);
    computeWindPhasesInto(100.5, 5000, 70, b);
    for (let i = 0; i < 3; i++) {
      const rate = (WIND_TERMS[i] as { rate: number }).rate;
      expect(wrapPi((b[i] ?? 0) - (a[i] ?? 0) - rate * 0.5)).toBeCloseTo(0, 9);
      expect(a[i]).toBeGreaterThanOrEqual(0);
      expect(a[i]).toBeLessThan(tau);
    }
  });

  it('uses the same wave numbers in groundcover.wgsl, each a whole number of cycles per quantum', () => {
    const ks = vec3Const(groundcoverWgsl, 'WIND_KS');
    const ku = vec3Const(groundcoverWgsl, 'WIND_KU');
    for (let i = 0; i < 3; i++) {
      const t = WIND_TERMS[i] as { kS: number; kU: number };
      expect(Math.abs((ks[i] ?? 0) - t.kS)).toBeLessThan(1e-7);
      expect(Math.abs((ku[i] ?? 0) - t.kU)).toBeLessThan(1e-7);
      const cycles = (t.kS * CIRC_QUANTUM_M) / tau;
      expect(Math.abs(cycles - Math.round(cycles))).toBeLessThan(1e-6);
    }
  });
});
