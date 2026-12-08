import { describe, expect, it } from 'vitest';
import { invert, mat4, viewProjection } from '../frame/camera.ts';
import {
  CONTACT_FADE_END_M,
  CONTACT_MIN_MARCH_M,
  type DepthAtUv,
  traceContactShadow,
} from './contact-math.ts';

function projectPoint(
  vp: ArrayLike<number>,
  x: number,
  y: number,
  z: number,
): { uvX: number; uvY: number; depth: number; valid: boolean } {
  const cx = (vp[0] ?? 0) * x + (vp[4] ?? 0) * y + (vp[8] ?? 0) * z + (vp[12] ?? 0);
  const cy = (vp[1] ?? 0) * x + (vp[5] ?? 0) * y + (vp[9] ?? 0) * z + (vp[13] ?? 0);
  const cz = (vp[2] ?? 0) * x + (vp[6] ?? 0) * y + (vp[10] ?? 0) * z + (vp[14] ?? 0);
  const cw = (vp[3] ?? 0) * x + (vp[7] ?? 0) * y + (vp[11] ?? 0) * z + (vp[15] ?? 0);
  const depth = cz / cw;
  const uvX = (cx / cw) * 0.5 + 0.5;
  const uvY = 0.5 - (cy / cw) * 0.5;
  return { uvX, uvY, depth, valid: cw > 1e-5 && uvX >= 0 && uvX <= 1 && uvY >= 0 && uvY <= 1 };
}

/**
 * Analytic depth buffer of a flat ground plane at `z = -camH` plus an axis-aligned rock/box
 * protruding above it, evaluated by intersecting the unprojected camera ray.
 */
function makePlanePlusBoxDepth(
  camH: number,
  invViewProj: ArrayLike<number>,
  box?: { minS: number; maxS: number; minU: number; maxU: number; topZ: number },
): DepthAtUv {
  return (uvX: number, uvY: number): number => {
    const ndcX = uvX * 2 - 1;
    const ndcY = 1 - uvY * 2;
    const mx = invViewProj;
    // Near plane point (d = 1) -> camera ray direction.
    const nx = (mx[0] ?? 0) * ndcX + (mx[4] ?? 0) * ndcY + (mx[8] ?? 0) + (mx[12] ?? 0);
    const ny = (mx[1] ?? 0) * ndcX + (mx[5] ?? 0) * ndcY + (mx[9] ?? 0) + (mx[13] ?? 0);
    const nz = (mx[2] ?? 0) * ndcX + (mx[6] ?? 0) * ndcY + (mx[10] ?? 0) + (mx[14] ?? 0);
    const nw = (mx[3] ?? 0) * ndcX + (mx[7] ?? 0) * ndcY + (mx[11] ?? 0) + (mx[15] ?? 0);
    const rx = nx / nw;
    const ry = ny / nw;
    const rz = nz / nw;

    let bestT = rz < -1e-6 ? -camH / rz : Number.POSITIVE_INFINITY;
    if (box) {
      // Slab intersection in camera-relative coordinates where z = -camH is ground.
      const invX = rx === 0 ? 1e30 : 1 / rx;
      const invY = ry === 0 ? 1e30 : 1 / ry;
      const invZ = rz === 0 ? 1e30 : 1 / rz;
      const t0x = (box.minS - 0) * invX;
      const t1x = (box.maxS - 0) * invX;
      const t0y = (box.minU - 0) * invY;
      const t1y = (box.maxU - 0) * invY;
      const t0z = (-camH - 0) * invZ;
      const t1z = (box.topZ - 0) * invZ;
      const tMin = Math.max(Math.min(t0x, t1x), Math.min(t0y, t1y), Math.min(t0z, t1z));
      const tMax = Math.min(Math.max(t0x, t1x), Math.max(t0y, t1y), Math.max(t0z, t1z));
      if (tMax >= Math.max(0, tMin) && tMin < bestT) bestT = tMin;
    }
    if (!Number.isFinite(bestT) || bestT <= 0) return 0;
    return 0; // overridden below if caller uses projectPoint directly
  };
}

function depthBufferForScene(
  camH: number,
  vp: ArrayLike<number>,
  invVp: ArrayLike<number>,
  box?: { minS: number; maxS: number; minU: number; maxU: number; topZ: number },
): DepthAtUv {
  // Use exact ray intersection + project with `vp` so reversed-Z depth matches GPU rasterization.
  void makePlanePlusBoxDepth;
  return (uvX: number, uvY: number): number => {
    const ndcX = uvX * 2 - 1;
    const ndcY = 1 - uvY * 2;
    const mx = invVp;
    const nx = (mx[0] ?? 0) * ndcX + (mx[4] ?? 0) * ndcY + (mx[8] ?? 0) + (mx[12] ?? 0);
    const ny = (mx[1] ?? 0) * ndcX + (mx[5] ?? 0) * ndcY + (mx[9] ?? 0) + (mx[13] ?? 0);
    const nz = (mx[2] ?? 0) * ndcX + (mx[6] ?? 0) * ndcY + (mx[10] ?? 0) + (mx[14] ?? 0);
    const nw = (mx[3] ?? 0) * ndcX + (mx[7] ?? 0) * ndcY + (mx[11] ?? 0) + (mx[15] ?? 0);
    const rx = nx / nw;
    const ry = ny / nw;
    const rz = nz / nw;

    let bestT = rz < -1e-6 ? -camH / rz : Number.POSITIVE_INFINITY;
    if (box) {
      const invX = rx === 0 ? 1e30 : 1 / rx;
      const invY = ry === 0 ? 1e30 : 1 / ry;
      const invZ = rz === 0 ? 1e30 : 1 / rz;
      const tx0 = box.minS * invX;
      const tx1 = box.maxS * invX;
      const ty0 = box.minU * invY;
      const ty1 = box.maxU * invY;
      const tz0 = -camH * invZ;
      const tz1 = box.topZ * invZ;
      const tMin = Math.max(Math.min(tx0, tx1), Math.min(ty0, ty1), Math.min(tz0, tz1));
      const tMax = Math.min(Math.max(tx0, tx1), Math.max(ty0, ty1), Math.max(tz0, tz1));
      if (tMax >= Math.max(0, tMin) && tMin < bestT) bestT = tMin;
    }
    if (!Number.isFinite(bestT) || bestT <= 0) return 0;
    return projectPoint(vp, rx * bestT, ry * bestT, rz * bestT).depth;
  };
}

describe('screen-space contact shadows', () => {
  const vp = mat4();
  const invVp = mat4();
  viewProjection(0, -0.35, 1.1, 16 / 9, vp);
  invert(vp, invVp);
  const camH = 1.7;

  it('never self-shadows a flat plane across view distances or low star elevations', () => {
    const flat = depthBufferForScene(camH, vp, invVp);
    for (const elev of [0.1, 0.25, 0.7, Math.PI / 2]) {
      const sunX = Math.cos(elev);
      const sunZ = Math.sin(elev);
      for (const s of [2, 5, 12, 25]) {
        const hit = projectPoint(vp, s, 0, -camH);
        expect(hit.valid).toBe(true);
        const vis = traceContactShadow(
          {
            uvX: hit.uvX,
            uvY: hit.uvY,
            depth: hit.depth,
            normalX: 0,
            normalY: 0,
            normalZ: 1,
            sunX,
            sunY: 0,
            sunZ,
            invHeight: 1 / 1440,
            jitter: 0.5,
            viewProj: vp,
            invViewProj: invVp,
          },
          flat,
        );
        expect(vis, `flat ground at s=${s}, elev=${elev}`).toBe(1);
      }
    }
  });

  it('occludes the ground immediately behind a small rock relative to the star', () => {
    // Small boulder sitting at s in [4.2, 4.5], u in [-0.25, 0.25], rising 0.30 m above ground.
    const box = { minS: 4.2, maxS: 4.5, minU: -0.25, maxU: 0.25, topZ: -camH + 0.3 };
    const scene = depthBufferForScene(camH, vp, invVp, box);
    // Low star shining from +s/+u slightly (elev ~25 deg): ray from s=3.95 hits the boulder.
    const elev = 0.42;
    const sunX = Math.cos(elev);
    const sunZ = Math.sin(elev);

    const shadowed = projectPoint(vp, 3.95, 0, -camH);
    const lit = projectPoint(vp, 4.75, 0, -camH);
    expect(shadowed.valid && lit.valid).toBe(true);

    const vShadow = traceContactShadow(
      {
        uvX: shadowed.uvX,
        uvY: shadowed.uvY,
        depth: shadowed.depth,
        normalX: 0,
        normalY: 0,
        normalZ: 1,
        sunX,
        sunY: 0,
        sunZ,
        invHeight: 1 / 1440,
        jitter: 0.5,
        viewProj: vp,
        invViewProj: invVp,
      },
      scene,
    );
    const vLit = traceContactShadow(
      {
        uvX: lit.uvX,
        uvY: lit.uvY,
        depth: lit.depth,
        normalX: 0,
        normalY: 0,
        normalZ: 1,
        sunX,
        sunY: 0,
        sunZ,
        invHeight: 1 / 1440,
        jitter: 0.5,
        viewProj: vp,
        invViewProj: invVp,
      },
      scene,
    );
    expect(vShadow).toBeLessThan(0.2);
    expect(vLit).toBe(1);
  });

  it('returns 1 for sky, back-facing normals, below-horizon stars, and past fade range', () => {
    const flat = depthBufferForScene(camH, vp, invVp);
    const near = projectPoint(vp, 4, 0, -camH);
    expect(
      traceContactShadow(
        {
          uvX: near.uvX,
          uvY: near.uvY,
          depth: 0,
          normalX: 0,
          normalY: 0,
          normalZ: 1,
          sunX: 1,
          sunY: 0,
          sunZ: 0.2,
          invHeight: 1 / 1440,
          jitter: 0.5,
          viewProj: vp,
          invViewProj: invVp,
        },
        flat,
      ),
    ).toBe(1);

    // Back-facing normal (N·L <= 0)
    expect(
      traceContactShadow(
        {
          uvX: near.uvX,
          uvY: near.uvY,
          depth: near.depth,
          normalX: -1,
          normalY: 0,
          normalZ: 0,
          sunX: 0.9,
          sunY: 0,
          sunZ: 0.2,
          invHeight: 1 / 1440,
          jitter: 0.5,
          viewProj: vp,
          invViewProj: invVp,
        },
        () => near.depth + 0.01,
      ),
    ).toBe(1);

    // Past CONTACT_FADE_END_M
    const far = projectPoint(vp, CONTACT_FADE_END_M + 5, 0, -camH);
    expect(
      traceContactShadow(
        {
          uvX: far.uvX,
          uvY: far.uvY,
          depth: far.depth,
          normalX: 0,
          normalY: 0,
          normalZ: 1,
          sunX: 0.9,
          sunY: 0,
          sunZ: 0.2,
          invHeight: 1 / 1440,
          jitter: 0.5,
          viewProj: vp,
          invViewProj: invVp,
        },
        () => 0.99,
      ),
    ).toBe(1);
    expect(CONTACT_MIN_MARCH_M).toBeGreaterThan(0);
  });
});

import {
  SHADOW_UNIFORM_FLOATS,
  SHADOW_UNIFORM_OFFSETS,
  SHADOW_UNIFORMS_BYTES,
  SHADOW_UNIFORMS_WGSL,
} from './layout.ts';

function layoutOf(type: string): { size: number; align: number } {
  if (type === 'mat4x4<f32>') return { size: 64, align: 16 };
  if (type === 'vec4<f32>') return { size: 16, align: 16 };
  const matArr = /^array<mat4x4<f32>,\s*(\d+)>$/.exec(type);
  if (matArr) return { size: 64 * Number(matArr[1]), align: 16 };
  const vecArr = /^array<vec4<f32>,\s*(\d+)>$/.exec(type);
  if (vecArr) return { size: 16 * Number(vecArr[1]), align: 16 };
  throw new Error(`unknown WGSL type: ${type}`);
}

describe('ShadowUniforms WGSL layout', () => {
  it('matches SHADOW_UNIFORM_OFFSETS and SHADOW_UNIFORMS_BYTES', () => {
    const fields = [...SHADOW_UNIFORMS_WGSL.matchAll(/^\s*(\w+):\s*(.+?),\s*(?:\/\/.*)?$/gm)].map(
      (m) => ({
        name: m[1] as string,
        type: (m[2] as string).trim(),
      }),
    );
    let offset = 0;
    for (const f of fields) {
      const { size, align } = layoutOf(f.type);
      offset = Math.ceil(offset / align) * align;
      expect(
        SHADOW_UNIFORM_OFFSETS[f.name as keyof typeof SHADOW_UNIFORM_OFFSETS] * 4,
        f.name,
      ).toBe(offset);
      offset += size;
    }
    expect(fields).toHaveLength(Object.keys(SHADOW_UNIFORM_OFFSETS).length);
    expect(Math.ceil(offset / 16) * 16).toBe(SHADOW_UNIFORMS_BYTES);
    expect(SHADOW_UNIFORMS_BYTES).toBe(SHADOW_UNIFORM_FLOATS * 4);
  });
});
