// CPU unit tests for the 8 azimuth x 2 elevation (128 px tile) impostor atlas layout and bake scheduler.
import { describe, expect, it } from 'vitest';
import cullWgsl from './cull.wgsl?raw';
import impostorBakeWgsl from './impostor-bake.wgsl?raw';
import impostorDrawWgsl from './impostor-draw.wgsl?raw';
import {
  IMPOSTOR_ATLAS_HEIGHT,
  IMPOSTOR_ATLAS_WIDTH,
  IMPOSTOR_AZIMUTHS,
  IMPOSTOR_ELEVATIONS,
  IMPOSTOR_TILE_PX,
  IMPOSTOR_VIEWS_PER_VARIANT,
  ImpostorBakeQueue,
  impostorBoundingSphere,
  impostorOrthoBasis,
  impostorQuadFit,
  impostorTilePixelRect,
  impostorTileUvRect,
  impostorViewAngles,
  impostorViewIndex,
  selectImpostorView,
} from './impostors.ts';
import { TREE_LIGHTING_WGSL, TREE_SURFACE_VARIATION_WGSL } from './lighting.ts';
import treesWgsl from './trees.wgsl?raw';

describe('impostor atlas layout math', () => {
  it('packs 8 x 2 disjoint 128 px tiles seamlessly into 1024 x 256', () => {
    expect(IMPOSTOR_AZIMUTHS).toBe(8);
    expect(IMPOSTOR_ELEVATIONS).toBe(2);
    expect(IMPOSTOR_TILE_PX).toBe(128);
    expect(IMPOSTOR_VIEWS_PER_VARIANT).toBe(16);
    expect(IMPOSTOR_ATLAS_WIDTH).toBe(1024);
    expect(IMPOSTOR_ATLAS_HEIGHT).toBe(256);

    const indices = new Set<number>();
    const rects: { x: number; y: number; width: number; height: number }[] = [];
    for (let e = 0; e < IMPOSTOR_ELEVATIONS; e++) {
      for (let a = 0; a < IMPOSTOR_AZIMUTHS; a++) {
        indices.add(impostorViewIndex(a, e));
        const r = impostorTilePixelRect(a, e);
        expect(r.width).toBe(128);
        expect(r.height).toBe(128);
        expect(r.x).toBeGreaterThanOrEqual(0);
        expect(r.y).toBeGreaterThanOrEqual(0);
        expect(r.x + r.width).toBeLessThanOrEqual(IMPOSTOR_ATLAS_WIDTH);
        expect(r.y + r.height).toBeLessThanOrEqual(IMPOSTOR_ATLAS_HEIGHT);
        for (const prev of rects) {
          const overlaps =
            r.x < prev.x + prev.width &&
            r.x + r.width > prev.x &&
            r.y < prev.y + prev.height &&
            r.y + r.height > prev.y;
          expect(overlaps).toBe(false);
        }
        rects.push(r);

        const raw = impostorTileUvRect(a, e, false);
        const inset = impostorTileUvRect(a, e, true);
        expect(inset.u0).toBeGreaterThan(raw.u0);
        expect(inset.u1).toBeLessThan(raw.u1);
        expect(inset.v0).toBeGreaterThan(raw.v0);
        expect(inset.v1).toBeLessThan(raw.v1);
      }
    }
    expect(indices.size).toBe(16);
  });

  it('builds a right-handed orthonormal orthographic basis with enclosing sphere', () => {
    for (let e = 0; e < IMPOSTOR_ELEVATIONS; e++) {
      for (let a = 0; a < IMPOSTOR_AZIMUTHS; a++) {
        const { azimuthRad, elevationRad } = impostorViewAngles(a, e);
        const { viewDir, right, up } = impostorOrthoBasis(azimuthRad, elevationRad);
        const dot = (u: readonly [number, number, number], v: readonly [number, number, number]) =>
          u[0] * v[0] + u[1] * v[1] + u[2] * v[2];
        expect(dot(viewDir, viewDir)).toBeCloseTo(1, 6);
        expect(dot(right, right)).toBeCloseTo(1, 6);
        expect(dot(up, up)).toBeCloseTo(1, 6);
        expect(dot(viewDir, right)).toBeCloseTo(0, 6);
        expect(dot(viewDir, up)).toBeCloseTo(0, 6);
        expect(dot(right, up)).toBeCloseTo(0, 6);
        // right x up === +viewDir
        const cx = right[1] * up[2] - right[2] * up[1];
        const cy = right[2] * up[0] - right[0] * up[2];
        const cz = right[0] * up[1] - right[1] * up[0];
        expect(cx).toBeCloseTo(viewDir[0], 6);
        expect(cy).toBeCloseTo(viewDir[1], 6);
        expect(cz).toBeCloseTo(viewDir[2], 6);
      }
    }
    const sphere = impostorBoundingSphere(20, 8);
    expect(sphere.centerZ).toBe(10);
    expect(sphere.halfExtent).toBeGreaterThan(Math.hypot(8, 10));
  });

  it('fits impostor quads tightly to the projected bounding cylinder without clipping any vertex', () => {
    const shapes: readonly [number, number][] = [
      [34, 4.5], // tall narrow spire
      [14, 13], // broad parasol
      [22, 8], // balanced canopy
      [8, 1.5], // slender sapling
    ];
    for (const [heightM, radiusM] of shapes) {
      const { halfExtent } = impostorBoundingSphere(heightM, radiusM);
      for (const [elevIdx, elevT] of [
        [0, 0],
        [1, 1],
        [0, 0.5],
        [1, 0.5],
      ] as const) {
        const { fitX, fitY } = impostorQuadFit(heightM, radiusM, halfExtent, elevT);
        expect(fitX).toBeGreaterThan(0);
        expect(fitX).toBeLessThanOrEqual(1);
        expect(fitY).toBeGreaterThan(0);
        expect(fitY).toBeLessThanOrEqual(1);
        for (let a = 0; a < IMPOSTOR_AZIMUTHS; a++) {
          const { azimuthRad, elevationRad } = impostorViewAngles(a, elevIdx);
          const { right, up } = impostorOrthoBasis(azimuthRad, elevationRad);
          for (let k = 0; k < 16; k++) {
            const phi = (k / 16) * Math.PI * 2;
            const px = Math.cos(phi) * radiusM;
            const py = Math.sin(phi) * radiusM;
            for (const pz of [-heightM * 0.5, heightM * 0.5]) {
              const ndcX = (px * right[0] + py * right[1] + pz * right[2]) / halfExtent;
              const ndcY = (px * up[0] + py * up[1] + pz * up[2]) / halfExtent;
              expect(Math.abs(ndcX)).toBeLessThanOrEqual(fitX);
              expect(Math.abs(ndcY)).toBeLessThanOrEqual(fitY);
            }
          }
        }
      }
    }
    // Tall spire and broad parasol should skip substantial empty quad area at eye level.
    const spire = impostorBoundingSphere(34, 4.5);
    const spireFit = impostorQuadFit(34, 4.5, spire.halfExtent, 0);
    expect(spireFit.fitX * spireFit.fitY).toBeLessThan(0.35);
    const parasol = impostorBoundingSphere(14, 13);
    const parasolFit = impostorQuadFit(14, 13, parasol.halfExtent, 0);
    expect(parasolFit.fitX * parasolFit.fitY).toBeLessThan(0.65);
  });

  it('selects the closest azimuth column and elevation row including wrap across 0 / 2pi', () => {
    expect(selectImpostorView(1, 0, 0.1).azimuthIdx).toBe(0);
    expect(selectImpostorView(1, -0.05, 0.1).azimuthIdx).toBe(0);
    expect(selectImpostorView(0, 1, 0.1).azimuthIdx).toBe(2);
    expect(selectImpostorView(-1, 0, 0.1).azimuthIdx).toBe(4);
    expect(selectImpostorView(0, -1, 0.1).azimuthIdx).toBe(6);
    expect(selectImpostorView(1, 0, 0.1).elevationIdx).toBe(0);
    expect(selectImpostorView(0.4, 0, 0.916).elevationIdx).toBe(1);
    // Negative azimuth close to 7 * 45 deg = 315 deg.
    const a7 = selectImpostorView(Math.SQRT1_2, -Math.SQRT1_2, 0.1);
    expect(a7.azimuthIdx).toBe(7);
  });

  it('spreads impostor view baking across frames and clears cleanly on reset', () => {
    const q = new ImpostorBakeQueue();
    q.enqueue(3);
    q.enqueue(3); // deduplicated
    q.enqueue(7);
    expect(q.pendingViews).toBe(32);
    expect(q.isReady(3)).toBe(false);

    const b1 = q.take(6);
    expect(b1.length).toBe(6);
    expect(b1.every((v) => v.variantSlot === 3)).toBe(true);
    expect(b1[0]?.viewIndex).toBe(0);
    expect(q.isReady(3)).toBe(false);

    const b2 = q.take(10);
    expect(b2.length).toBe(10);
    expect(b2[9]?.viewIndex).toBe(15);
    expect(q.isReady(3)).toBe(true);
    expect(q.isReady(7)).toBe(false);
    expect(q.pendingViews).toBe(16);

    q.reset();
    expect(q.pendingViews).toBe(0);
    expect(q.isReady(3)).toBe(false);
  });

  it('guards non-finite math inputs and invalid/skipped bake queue slots', () => {
    const sphere = impostorBoundingSphere(Number.NaN, Number.POSITIVE_INFINITY);
    expect(Number.isFinite(sphere.centerZ)).toBe(true);
    expect(Number.isFinite(sphere.halfExtent)).toBe(true);
    expect(sphere.halfExtent).toBeGreaterThan(0);

    const view = selectImpostorView(Number.NaN, 0, Number.POSITIVE_INFINITY);
    expect(view).toEqual({ azimuthIdx: 0, elevationIdx: 0, elevationBlend: 0 });

    const q = new ImpostorBakeQueue();
    q.enqueue(-1);
    q.enqueue(1.5);
    q.enqueue(Number.NaN);
    expect(q.pendingViews).toBe(0);

    q.enqueue(2);
    expect(q.take(Number.NaN)).toEqual([]);
    expect(q.pendingViews).toBe(IMPOSTOR_VIEWS_PER_VARIANT);
    q.take(IMPOSTOR_VIEWS_PER_VARIANT);
    expect(q.isReady(2)).toBe(true);
    q.unmarkReady(2);
    expect(q.isReady(2)).toBe(false);
  });

  it('wires matching organic canopy/bark shading across Band 0/1 meshes and standalone Band 2 impostor bakes (#1180)', () => {
    expect(TREE_LIGHTING_WGSL).toContain('fn shadeTreeVertexAlbedo(');
    expect(TREE_SURFACE_VARIATION_WGSL).toContain(
      'select(0.0, atan2(modelPos.z, select(1.0, modelPos.x, hasAngle)), hasAngle)',
    );
    expect(TREE_LIGHTING_WGSL).toContain('fn safeNormalizeTree(');
    expect(TREE_LIGHTING_WGSL).not.toContain('normalize(worldN)');
    expect(TREE_LIGHTING_WGSL).not.toContain('normalize(frame.sunDir.xyz)');
    expect(treesWgsl).toContain('shadeTreeVertexAlbedo(');
    // impostor-bake.wgsl must stay standalone-compilable without TREE_LIGHTING_WGSL prepended.
    expect(impostorBakeWgsl).toContain('dims: vec4<f32>,');
    expect(impostorBakeWgsl).toContain('fn shadeBakeAlbedo(');
    expect(impostorBakeWgsl).toContain(
      'select(0.0, atan2(modelPos.z, select(1.0, modelPos.x, hasAngle)), hasAngle)',
    );
    expect(impostorBakeWgsl).toContain('in.localNormal / max(nLen, 1e-5)');
    expect(impostorBakeWgsl).toContain('bake.dims.x,');
    expect(impostorBakeWgsl).toContain('bake.dims.y,');
    expect(impostorBakeWgsl).not.toContain('shadeTreeVertexAlbedo(');
    // Per-instance impostor azimuth selection in cull.wgsl guards straight-down atan2(0,0),
    // impostor-draw.wgsl guards eager-select hLen division (#1704) and consumes precomputed visibleAux (#736).
    expect(cullWgsl).toContain(
      'select(0.0, atan2(localViewDir.y, select(1.0, localViewDir.x, hasAz)), hasAz)',
    );
    expect(impostorDrawWgsl).toContain('let safeHLen = max(hLen, 1e-4);');
    expect(impostorDrawWgsl).toContain('visibleAux[IMP_AUX_OFFSET');
    expect(TREE_LIGHTING_WGSL).toContain('if (isLeaf >= 1.0)');
    expect(TREE_LIGHTING_WGSL).toContain('if (isLeaf <= 0.0)');

    // Verify the exact WGSL formula produces organic contrast and stays finite at origin (0,0,0).
    const clamp = (v: number, lo: number, hi: number) => Math.max(lo, Math.min(hi, v));
    const mix = (a: number, b: number, t: number) => a + (b - a) * t;
    const smoothstep = (e0: number, e1: number, x: number) => {
      const t = clamp((x - e0) / (e1 - e0), 0, 1);
      return t * t * (3 - 2 * t);
    };
    const evalShadeFactor = (
      x: number,
      y: number,
      z: number,
      normalY: number,
      heightM: number,
      radiusM: number,
      isLeaf: number,
    ): number => {
      const safeH = Math.max(heightM, 0.1);
      const safeR = Math.max(radiusM, 0.1);
      const hNorm = clamp(y / safeH, 0, 1);
      const rSq = x * x + z * z;
      const rNorm = clamp(Math.sqrt(rSq) / safeR, 0, 1);
      const upN = clamp(normalY, -1, 1);
      const crownExposure = clamp(0.36 * hNorm + 0.34 * rNorm + 0.3 * (0.5 + 0.5 * upN), 0, 1);
      const leafShade = mix(0.64, 1.12, crownExposure);
      const rootCollar = mix(0.72, 1.0, smoothstep(0, 0.14, hNorm));
      const underCanopy = 1.0 - 0.18 * smoothstep(0.45, 0.85, hNorm) * (1.0 - 0.5 * rNorm);
      const angle = rSq > 1e-8 ? Math.atan2(z, x) : 0;
      const furrow = Math.sin(angle * 7 + y * 0.45) * 0.65 + Math.cos(angle * 13 - y * 0.9) * 0.35;
      const barkShade = rootCollar * underCanopy * (0.98 + 0.1 * furrow);
      return mix(barkShade, leafShade, isLeaf);
    };

    const innerLeaf = evalShadeFactor(0.2, 4, 0.1, -0.9, 20, 6, 1);
    const outerTipLeaf = evalShadeFactor(5.8, 19.5, 0.5, 0.9, 20, 6, 1);
    expect(innerLeaf).toBeGreaterThanOrEqual(0.64);
    expect(innerLeaf).toBeLessThan(0.74);
    expect(outerTipLeaf).toBeGreaterThan(1.06);
    expect(outerTipLeaf).toBeLessThanOrEqual(1.12);

    const rootBark = evalShadeFactor(0, 0, 0, 0, 20, 6, 0);
    const midBark = evalShadeFactor(0.4, 5, 0, 0, 20, 6, 0);
    const underCrownBark = evalShadeFactor(0.3, 15, 0, 0, 20, 6, 0);
    expect(Number.isFinite(rootBark)).toBe(true);
    expect(rootBark).toBeLessThan(0.8);
    expect(midBark).toBeGreaterThan(rootBark);
    expect(underCrownBark).toBeLessThan(midBark);
  });
});
