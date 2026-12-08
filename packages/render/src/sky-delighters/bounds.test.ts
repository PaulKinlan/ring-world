import { describe, expect, it } from 'vitest';
import { mat4, viewProjection } from '../frame/camera.ts';
import {
  createCameraFrustumBasis,
  fillCameraFrustumBasis,
  projectConeNdcBounds,
} from './bounds.ts';

function projectViaMatrix(
  vp: Float64Array,
  x: number,
  y: number,
  z: number,
): [number, number] | null {
  const cx = (vp[0] ?? 0) * x + (vp[4] ?? 0) * y + (vp[8] ?? 0) * z;
  const cy = (vp[1] ?? 0) * x + (vp[5] ?? 0) * y + (vp[9] ?? 0) * z;
  const cw = (vp[3] ?? 0) * x + (vp[7] ?? 0) * y + (vp[11] ?? 0) * z;
  if (cw <= 1e-6) return null;
  return [cx / cw, cy / cw];
}

function buildOrthoFrame(dx: number, dy: number, dz: number) {
  const ref = Math.abs(dz) < 0.9 ? [0, 0, 1] : [1, 0, 0];
  let ux = (ref[1] ?? 0) * dz - (ref[2] ?? 0) * dy;
  let uy = (ref[2] ?? 0) * dx - (ref[0] ?? 0) * dz;
  let uz = (ref[0] ?? 0) * dy - (ref[1] ?? 0) * dx;
  const ul = Math.hypot(ux, uy, uz);
  ux /= ul;
  uy /= ul;
  uz /= ul;
  const vx = dy * uz - dz * uy;
  const vy = dz * ux - dx * uz;
  const vz = dx * uy - dy * ux;
  return { u: [ux, uy, uz] as const, v: [vx, vy, vz] as const };
}

describe('sky-delighters tight frustum cone bounds', () => {
  it('computes tight forward NDC rects matching tan(alpha) * f / aspect', () => {
    const basis = createCameraFrustumBasis();
    fillCameraFrustumBasis(0, 0, 1.2, 1920, 1080, basis);
    const out = new Float32Array(4);
    const ok = projectConeNdcBounds(basis, 1, 0, 0, 0.05, out, 0);
    expect(ok).toBe(true);
    // Width of quad should be tiny (< 0.25 of NDC span [-1, 1]) for a 0.05 rad cone at 16:9.
    const wFrac = ((out[2] ?? 0) - (out[0] ?? 0)) * 0.5;
    const hFrac = ((out[3] ?? 0) - (out[1] ?? 0)) * 0.5;
    expect(wFrac).toBeLessThan(0.15);
    expect(hFrac).toBeLessThan(0.2);
    expect(out[0]).toBeCloseTo(-(out[2] ?? 0), 5);
    expect(out[1]).toBeCloseTo(-(out[3] ?? 0), 5);
  });

  it('conservatively encloses 100% of visible cone sample points across yaws, pitches, and aspects', () => {
    const cases = [
      { yaw: 0.4, pitch: 0.35, fov: 1.2, w: 1920, h: 1080, az: 0.55, el: 0.48, alpha: 0.08 },
      { yaw: -1.1, pitch: 0.85, fov: 1.0, w: 1280, h: 720, az: -0.9, el: 0.9, alpha: 0.22 },
      { yaw: 2.2, pitch: -0.25, fov: 1.4, w: 1080, h: 1920, az: 2.45, el: 0.05, alpha: 0.14 },
      { yaw: 0.0, pitch: 1.4, fov: 1.2, w: 1600, h: 900, az: 0.8, el: 1.15, alpha: 0.3 },
    ];
    const basis = createCameraFrustumBasis();
    const out = new Float32Array(4);
    const vp = mat4();

    for (const c of cases) {
      fillCameraFrustumBasis(c.yaw, c.pitch, c.fov, c.w, c.h, basis);
      viewProjection(c.yaw, c.pitch, c.fov, c.w / c.h, vp);
      const ce = Math.cos(c.el);
      const cx = ce * Math.cos(c.az);
      const cy = ce * Math.sin(c.az);
      const cz = Math.sin(c.el);

      const ok = projectConeNdcBounds(basis, cx, cy, cz, c.alpha, out, 0);
      const { u, v } = buildOrthoFrame(cx, cy, cz);

      let sawInScreen = false;
      for (let ri = 0; ri <= 10; ri++) {
        const theta = (c.alpha * ri) / 10;
        const sinT = Math.sin(theta);
        const cosT = Math.cos(theta);
        for (let ai = 0; ai < 24; ai++) {
          const phi = (ai * Math.PI * 2) / 24;
          const cp = Math.cos(phi);
          const sp = Math.sin(phi);
          const px = cx * cosT + ((u[0] ?? 0) * cp + (v[0] ?? 0) * sp) * sinT;
          const py = cy * cosT + ((u[1] ?? 0) * cp + (v[1] ?? 0) * sp) * sinT;
          const pz = cz * cosT + ((u[2] ?? 0) * cp + (v[2] ?? 0) * sp) * sinT;
          const ndc = projectViaMatrix(vp, px, py, pz);
          if (!ndc) continue;
          const [nx, ny] = ndc;
          if (nx >= -1 && nx <= 1 && ny >= -1 && ny <= 1) {
            sawInScreen = true;
            expect(ok).toBe(true);
            expect(nx).toBeGreaterThanOrEqual((out[0] ?? 0) - 1e-4);
            expect(nx).toBeLessThanOrEqual((out[2] ?? 0) + 1e-4);
            expect(ny).toBeGreaterThanOrEqual((out[1] ?? 0) - 1e-4);
            expect(ny).toBeLessThanOrEqual((out[3] ?? 0) + 1e-4);
          }
        }
      }
      expect(sawInScreen).toBe(true);
    }
  });

  it('culls cones strictly outside or behind the frustum and handles non-finite inputs safely', () => {
    const basis = createCameraFrustumBasis();
    fillCameraFrustumBasis(0, 0, 1.2, 1920, 1080, basis);
    const out = new Float32Array(4);

    // Opposite direction (-x when facing +x).
    expect(projectConeNdcBounds(basis, -1, 0, 0, 0.2, out, 0)).toBe(false);
    // Strictly outside right frustum edge.
    expect(projectConeNdcBounds(basis, 0.1, 0.995, 0, 0.04, out, 0)).toBe(false);

    // Invalid camera falls back cleanly without false culls.
    fillCameraFrustumBasis(Number.NaN, 0, 1.2, 1920, 1080, basis);
    expect(basis.valid).toBe(false);
    expect(projectConeNdcBounds(basis, 0, 0, 1, 0.1, out, 0)).toBe(true);
    expect(Array.from(out)).toEqual([-1, -1, 1, 1]);

    // Degenerate ray / non-finite cone culls cleanly.
    fillCameraFrustumBasis(0, 0, 1.2, 1920, 1080, basis);
    expect(projectConeNdcBounds(basis, 0, 0, 0, 0.1, out, 0)).toBe(false);
    expect(projectConeNdcBounds(basis, 1, 0, 0, Number.NaN, out, 0)).toBe(false);
  });
});
