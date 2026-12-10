import { describe, expect, it } from 'vitest';
import { invert, mat4, NEAR_M, viewProjection } from '../frame/camera.ts';
import { invertCylinder } from '../terrain/depth-probe.ts';
import {
  CYLINDER_MATH_WGSL,
  composeWgsl,
  cylinderCamRelPos,
  cylinderRotateNormal,
  DEPTH_RECONSTRUCT_WGSL,
  linearDepthFromReversedZ,
  OCTAHEDRAL_WGSL,
  octDecode,
  octEncode,
  pixelToNdc,
  sincSafe,
  unprojectReversedZ,
} from './index.ts';

describe('wgsl/octahedral', () => {
  it('round-trips unit normals across the full sphere (poles, axes, octants, seams)', () => {
    const samples: [number, number, number][] = [
      [1, 0, 0],
      [-1, 0, 0],
      [0, 1, 0],
      [0, -1, 0],
      [0, 0, 1],
      [0, 0, -1],
    ];
    // 1,000 Fibonacci-sphere points covering both hemispheres evenly.
    const N = 1000;
    const golden = Math.PI * (3 - Math.sqrt(5));
    for (let i = 0; i < N; i++) {
      const z = 1 - (2 * (i + 0.5)) / N;
      const r = Math.sqrt(Math.max(0, 1 - z * z));
      const th = i * golden;
      samples.push([r * Math.cos(th), r * Math.sin(th), z]);
    }

    let maxFloatErr = 0;
    let maxUnorm8Deg = 0;
    let sumUnorm8Deg = 0;
    for (const [nx, ny, nz] of samples) {
      const [ex, ey] = octEncode(nx, ny, nz);
      expect(ex).toBeGreaterThanOrEqual(0);
      expect(ex).toBeLessThanOrEqual(1);
      expect(ey).toBeGreaterThanOrEqual(0);
      expect(ey).toBeLessThanOrEqual(1);

      const [dx, dy, dz] = octDecode(ex, ey);
      const floatErr = Math.hypot(dx - nx, dy - ny, dz - nz);
      if (floatErr > maxFloatErr) maxFloatErr = floatErr;

      // Simulate rgba8unorm 8-bit quantization.
      const qx = Math.round(ex * 255) / 255;
      const qy = Math.round(ey * 255) / 255;
      const [qxN, qyN, qzN] = octDecode(qx, qy);
      const dot = Math.max(-1, Math.min(1, qxN * nx + qyN * ny + qzN * nz));
      const deg = (Math.acos(dot) * 180) / Math.PI;
      sumUnorm8Deg += deg;
      if (deg > maxUnorm8Deg) maxUnorm8Deg = deg;
    }

    expect(maxFloatErr).toBeLessThan(1e-12);
    // 8-bit unorm octahedral encoding achieves ~0.25 deg mean and < 1.0 deg worst-case error.
    expect(sumUnorm8Deg / samples.length).toBeLessThan(0.35);
    expect(maxUnorm8Deg).toBeLessThan(1.0);
  });

  it('guards degenerate inputs in octEncode/octDecode TS mirrors and WGSL snippet (#1648)', () => {
    expect(octEncode(0, 0, 0)).toEqual([0.5, 0.5]);
    expect(octEncode(Number.NaN, 0, 1)).toEqual([0.5, 0.5]);
    expect(octEncode(Number.POSITIVE_INFINITY, 0, 0)).toEqual([0.5, 0.5]);
    expect(octDecode(Number.NaN, Number.NaN)).toEqual([0, 0, 1]);
    expect(octDecode(Number.POSITIVE_INFINITY, 0.5)).toEqual([0, 0, 1]);
    expect(OCTAHEDRAL_WGSL).toContain('if (!(l1 > 1e-12) || !(l1 <= 1e30))');
    expect(OCTAHEDRAL_WGSL).toContain('n * inverseSqrt(max(len2, 1e-8))');
    expect(OCTAHEDRAL_WGSL).toContain('(len2 > 1e-8) && (len2 <= 1e30)');
    expect(OCTAHEDRAL_WGSL).not.toContain('return normalize(n);');
    expect(OCTAHEDRAL_WGSL).not.toMatch(/\b([A-Za-z0-9_.]+)\s*==\s*\1\b/);
  });
});

describe('wgsl/cylinder', () => {
  it('evaluates sincSafe smoothly through zero without cancellation', () => {
    expect(sincSafe(0)).toBe(1);
    for (const x of [1e-10, 1e-6, 1e-3, 0.0099, 0.01, 0.0101, 0.5, -1.2, Math.PI]) {
      const exact = x === 0 ? 1 : Math.sin(x) / x;
      expect(Math.abs(sincSafe(x) - exact)).toBeLessThan(1e-7);
    }
  });

  it('inverts exact inner-cylinder placement across small and great rings', () => {
    for (const R of [159_154.94, 1_000_000, 1.52788745e11]) {
      const camH = 42;
      for (const ds of [-50_000, -500, 0, 12.5, 10_000, 120_000]) {
        const du = -123.4;
        const h = 385.2;
        const [x, y, z] = cylinderCamRelPos(ds, du, h, camH, R);
        const inv = invertCylinder(x, y, z, camH, R);
        expect(Math.abs(inv.ds - ds)).toBeLessThan(1e-3);
        expect(Math.abs(inv.du - du)).toBeLessThan(1e-6);
        expect(Math.abs(inv.h - h)).toBeLessThan(1e-3);

        // Normal rotation preserves unit length and matches arc rotation.
        const [rnx, rny, rnz] = cylinderRotateNormal(0, 0, 1, ds, R);
        expect(Math.abs(Math.hypot(rnx, rny, rnz) - 1)).toBeLessThan(1e-12);
        const theta = ds / R;
        expect(Math.abs(rnx - -Math.sin(theta))).toBeLessThan(1e-7);
        expect(Math.abs(rnz - Math.cos(theta))).toBeLessThan(1e-7);
      }
    }
    expect(sincSafe(Number.NaN)).toBe(1);
    expect(sincSafe(Number.POSITIVE_INFINITY)).toBe(1);
    expect(cylinderCamRelPos(0, 0, 10, 5, Number.NaN)).toEqual([0, 0, 5]);
    expect(cylinderRotateNormal(0, 0, 1, 0, Number.NaN)).toEqual([0, 0, 1]);
    expect(CYLINDER_MATH_WGSL).toContain('if (!(ax >= 0.0) || !(ax <= 1e20))');
    expect(CYLINDER_MATH_WGSL).toContain('(radiusM >= 1000.0) && (radiusM <= 1e20)');
    expect(CYLINDER_MATH_WGSL).not.toMatch(/\b([A-Za-z0-9_.]+)\s*==\s*\1\b/);
  });
});

describe('wgsl/depth', () => {
  it('round-trips reversed-Z depth and unprojection from near plane to 1,000 km', () => {
    expect(linearDepthFromReversedZ(0)).toBe(1e30);
    expect(linearDepthFromReversedZ(1)).toBeCloseTo(NEAR_M, 12);
    for (const dist of [NEAR_M, 0.5, 10, 500, 50_000, 1_000_000]) {
      const d = NEAR_M / dist;
      expect(linearDepthFromReversedZ(d)).toBeCloseTo(dist, 4);
    }

    const vp = mat4();
    const inv = mat4();
    viewProjection(0.35, -0.25, 1.2, 16 / 9, vp);
    expect(invert(vp, inv)).toBe(true);

    const [ndcX, ndcY] = pixelToNdc(960, 540, 1 / 1920, 1 / 1080);
    expect(ndcX).toBeCloseTo(0, 12);
    expect(ndcY).toBeCloseTo(0, 12);

    const targetDist = 2500;
    const p = unprojectReversedZ(0, 0, NEAR_M / targetDist, inv);
    expect(Math.hypot(p[0], p[1], p[2])).toBeCloseTo(targetDist, 3);
  });

  it('guards singular clip.w, subnormal depths, and zero-length viewRayFromFragPos (#1648)', () => {
    // Subnormal / NaN / Inf / negative depths clamp cleanly to 1e30 instead of +Infinity or NaN.
    expect(linearDepthFromReversedZ(1e-40)).toBe(1e30);
    expect(linearDepthFromReversedZ(Number.NaN)).toBe(1e30);
    expect(linearDepthFromReversedZ(Number.POSITIVE_INFINITY)).toBe(1e30);
    expect(linearDepthFromReversedZ(-1)).toBe(1e30);

    // Singular inverse projection (clip.w == 0) or nullish matrix returns [0, 0, 0] instead of NaN/Inf.
    const zeroMat = new Float32Array(16);
    expect(unprojectReversedZ(0, 0, 0.5, zeroMat)).toEqual([0, 0, 0]);
    expect(unprojectReversedZ(0, 0, 0.5, null as unknown as ArrayLike<number>)).toEqual([0, 0, 0]);
    expect(
      unprojectReversedZ(
        Number.NaN,
        0,
        0.5,
        new Float32Array([1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1]),
      ),
    ).toEqual([0, 0, 0]);

    // WGSL snippet uses Metal-3 ordered finite guards without eager div-by-zero / inverseSqrt(0).
    expect(DEPTH_RECONSTRUCT_WGSL).toContain('if (!(depth > 1e-30) || !(depth <= 1e30))');
    expect(DEPTH_RECONSTRUCT_WGSL).toContain('let safeW = select(1.0, clip.w, validW);');
    expect(DEPTH_RECONSTRUCT_WGSL).toContain('raw * inverseSqrt(max(len2, 1e-12))');
    expect(DEPTH_RECONSTRUCT_WGSL).toContain('(len2 > 1e-12) && (len2 <= 1e30)');
    expect(DEPTH_RECONSTRUCT_WGSL).not.toContain('return normalize(unprojectReversedZ(');
    expect(DEPTH_RECONSTRUCT_WGSL).not.toMatch(/\b([A-Za-z0-9_.]+)\s*==\s*\1\b/);
  });
});

describe('wgsl/compose', () => {
  it('deduplicates repeated WGSL snippets while preserving first-seen order and skipping non-string entries', () => {
    const out = composeWgsl(
      OCTAHEDRAL_WGSL,
      CYLINDER_MATH_WGSL,
      OCTAHEDRAL_WGSL,
      '',
      null as unknown as string,
      undefined as unknown as string,
      DEPTH_RECONSTRUCT_WGSL,
    );
    expect(out.indexOf('fn octEncode')).toBeGreaterThan(-1);
    expect(out.indexOf('fn octEncode')).toBe(out.lastIndexOf('fn octEncode'));
    expect(out.indexOf('fn octEncode')).toBeLessThan(out.indexOf('fn sincSafe'));
    expect(out.indexOf('fn sincSafe')).toBeLessThan(out.indexOf('fn pixelToNdc'));
    expect(composeWgsl('', '   ', null as unknown as string)).toBe('');
  });
});
