import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import type { RingSpec } from '@arcward/core';
import { describe, expect, it } from 'vitest';
import * as geoBarrel from './geometry.ts';

const SKY_DIR = import.meta.dirname;

const SPLIT_FILES = [
  'geometry.ts',
  'geometry-setup.ts',
  'geometry-intersect.ts',
  'geometry-airmass.ts',
  'geometry-frustum.ts',
] as const;

const GOLDEN_SHA256 = {
  uniformsAndRays: 'df28f5a47bd356c91494658f3a0d045665587ccfd64f472a2fca124f157b2e94',
  frustumGrid: '046ddfd5582cb3936fd2896b7c567f972a78751581a7f800fbdf9608286d5204',
} as const;

function sha256(data: string | Uint8Array): string {
  return crypto.createHash('sha256').update(data).digest('hex');
}

function collectGeometryImports(fileName: string): string[] {
  const src = fs.readFileSync(path.join(SKY_DIR, fileName), 'utf8');
  const deps: string[] = [];
  for (const m of src.matchAll(/from '\.\/(geometry[^']*\.ts)'/g)) {
    const dep = m[1];
    if (dep) deps.push(dep);
  }
  return deps;
}

const TEST_RING = {
  radiusM: 1_530_000_000,
  widthM: 2_000_000,
  circumferenceM: 2 * Math.PI * 1_530_000_000,
  gravityG: 1.0,
  rimWallHeightM: 32_000,
  rotationS: 86_400,
  atmosphere: { tintRGB: [0.35, 0.62, 0.98] },
} as unknown as RingSpec;

function computeUniformsAndRaysHash(): string {
  const out = new Float32Array(32);
  geoBarrel.writeSkyCameraUniforms(TEST_RING, 0, 123_456, -15_000, 180, 420, 0.14, out, 0);
  geoBarrel.writeSkyCameraUniforms(TEST_RING, 12, 987_654, 400_000, 45_000, 999, 0.2, out, 16);
  const setup = geoBarrel.makeSkyCameraSetup(TEST_RING, 0, 50_000, -8_000, 120, 314);
  const rays = [
    [0.9, 0.05, 0.43],
    [0.1, -0.7, 0.7],
    [-0.3, 0.2, -0.93],
  ] as const;
  const results = rays.map(([dx, dy, dz]) => {
    const ringHit = geoBarrel.intersectRing(setup, dx, dy, dz);
    const ringHitF32 = geoBarrel.intersectRingF32(setup, dx, dy, dz);
    const wallHit = geoBarrel.intersectRimWalls(setup, dx, dy, dz);
    const tWall = geoBarrel.rimWallPlaneDistance(setup, dy);
    const air = geoBarrel.airPathAirmasses(
      setup,
      dx,
      dy,
      dz,
      ringHit?.tRadius ?? 1,
      tWall,
      ringHit !== null,
      wallHit?.wallHOverR ?? 0,
    );
    const airF32 = geoBarrel.airPathAirmassesF32(
      setup,
      dx,
      dz,
      ringHit?.tRadius ?? 1,
      tWall,
      ringHit !== null,
      wallHit?.wallHOverR ?? 0,
    );
    const plates = geoBarrel.intersectPlateRing(setup, dx, dy, dz, 0.5, 0.01, 0.25, 20, 0.08);
    const inertial = geoBarrel.localToInertial(dx, dy, dz, setup.inertialAngleRad);
    return { ringHit, ringHitF32, wallHit, tWall, air, airF32, plates, inertial };
  });
  const payload = JSON.stringify({
    uniforms: Array.from(out),
    setup,
    star: geoBarrel.centralStarVector(setup),
    results,
  });
  return sha256(payload);
}

function computeFrustumGridHash(): string {
  const masks: number[] = [];
  for (const yaw of [-2.4, -0.5, 0, 0.7, 1.9]) {
    for (const pitch of [-1.1, -0.2, 0, 0.35, 1.2]) {
      for (const camInside of [true, false]) {
        masks.push(
          geoBarrel.skyFrustumVisibilityMask(
            yaw,
            pitch,
            1.1,
            1280,
            720,
            camInside,
            false,
            0.999,
            0.002,
            0.1,
            0.0001,
            0.001,
            0.00002,
            0.5,
            0.005,
          ),
        );
      }
    }
  }
  return sha256(JSON.stringify(masks));
}

describe('sky/geometry.ts modular split invariants (#7004)', () => {
  it('keeps geometry.ts and every geometry-* helper strictly <= 600 LOC with 0 performance.now()', () => {
    for (const fileName of SPLIT_FILES) {
      const src = fs.readFileSync(path.join(SKY_DIR, fileName), 'utf8');
      const lines = src.split('\n').length;
      expect(lines, `${fileName} exceeds 600 LOC`).toBeLessThanOrEqual(600);
      expect(src.includes('performance.now('), `${fileName} introduced performance.now()`).toBe(
        false,
      );
    }
  });

  it('maintains a strictly acyclic import DAG across geometry.ts and geometry-* submodules', () => {
    const graph = new Map<string, string[]>();
    for (const fileName of SPLIT_FILES) {
      graph.set(fileName, collectGeometryImports(fileName));
    }
    const visiting = new Set<string>();
    const visited = new Set<string>();
    const visit = (node: string): void => {
      if (visited.has(node)) return;
      expect(visiting.has(node), `cycle involving ${node}`).toBe(false);
      visiting.add(node);
      for (const dep of graph.get(node) ?? []) {
        visit(dep);
      }
      visiting.delete(node);
      visited.add(node);
    };
    for (const fileName of SPLIT_FILES) {
      visit(fileName);
    }
  });

  it('preserves all public runtime exports', () => {
    const expectedValues = [
      'SKY_PASS_ORDER',
      'AIR_THICKNESS_1G_M',
      'SKY_BASIN_MIN_H_M',
      'SKY_BASIN_MIN_EH',
      'clampSkyBasinHeightM',
      'ringAirThicknessM',
      'archElevationRad',
      'archDistanceM',
      'archApparentWidthRad',
      'makeSkyCameraSetup',
      'writeSkyCameraUniforms',
      'intersectRing',
      'intersectRingF32',
      'intersectRimWalls',
      'rimWallPlaneDistance',
      'GRAZING_AIR_GAP_SHELLS',
      'airPathAirmasses',
      'airPathAirmassesF32',
      'centralStarVector',
      'intersectPlateRing',
      'localToInertial',
      'SKY_FRUSTUM_WALL_BIT',
      'SKY_FRUSTUM_PLATES_BIT',
      'skyFrustumVisibilityMask',
    ];
    for (const key of expectedValues) {
      expect(Object.hasOwn(geoBarrel, key), `missing export ${key}`).toBe(true);
    }
  });

  it('locks bit-for-bit numeric, ray-intersection, airmass, and frustum outputs via SHA-256', () => {
    expect(computeUniformsAndRaysHash()).toBe(GOLDEN_SHA256.uniformsAndRays);
    expect(computeFrustumGridHash()).toBe(GOLDEN_SHA256.frustumGrid);
  });
});
