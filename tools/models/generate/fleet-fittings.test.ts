import { createHash } from 'node:crypto';
import { MODEL_LIMITS, type SourceMesh } from '@arcward/core';
import { describe, expect, it } from 'vitest';
import { buildCatamaranSailerModel } from './catamaran-sailer.ts';
import { buildFlightRigModel } from './flight-rig.ts';
import { buildGliderWingModel } from './glider-wing.ts';
import { buildHydroSkiffModel } from './hydro-skiff.ts';
import { buildMaglevTransitCarModel } from './maglev-transit-car.ts';
import { buildOrbitalJumpShipModel } from './orbital-jump-ship.ts';
import { buildOrbitalShuttleModel } from './orbital-shuttle.ts';
import { buildSkyGondolaModel } from './sky-gondola.ts';
import { buildSolarDirigibleModel } from './solar-dirigible.ts';

function digest(mesh: SourceMesh) {
  return createHash('sha256')
    .update(mesh.positions)
    .update(mesh.normals)
    .update(mesh.uvs)
    .update(mesh.indices)
    .update(mesh.materialIds)
    .digest('hex');
}

type Case = [string, () => { mesh: SourceMesh; materials: readonly string[] }, number[]];
const cases: Case[] = [
  ['rig', buildFlightRigModel, [0.312, 1.019, 1.574, -0.349, 0.183]],
  ['glider', buildGliderWingModel, [4.25586, 0, 1.4194, -1.3, 1.3]],
  ['skiff', buildHydroSkiffModel, [1.738, 0, 1.8, -3.6, 3.6]],
  ['catamaran', buildCatamaranSailerModel, [2.8, 0, 8.4, -5.2, 5.2]],
  ['maglev', buildMaglevTransitCarModel, [1.912, 0, 3.6, -5.7, 6.85]],
  ['gondola', buildSkyGondolaModel, [1.8, 0, 5.2, -2.62, 2.79]],
  ['dirigible', buildSolarDirigibleModel, [3.4, 0.0022, 6.39983, -8, 8]],
  ['shuttle', buildOrbitalShuttleModel, [3.2, 0, 2.8, -4.8, 4.8]],
  ['jump ship', buildOrbitalJumpShipModel, [4.24, 0, 3.2, -4.43, 5.65]],
];
describe('fleet fittings', () => {
  for (const [name, build, bounds] of cases) {
    it(`${name} preserves placement, valid normals, material slots and deterministic assembly`, () => {
      const { mesh, materials } = build();
      expect(digest(mesh)).toBe(digest(build().mesh));
      const { positions: p, normals: n, materialIds, indices } = mesh;
      expect(indices.length / 3).toBeLessThanOrEqual(MODEL_LIMITS.craft.maxTrianglesPerLod[0]);
      expect(indices.every((i) => i < p.length / 3)).toBe(true);
      expect(p.every(Number.isFinite)).toBe(true);
      expect(n.length).toBe(p.length);
      expect(materialIds.length).toBe(p.length / 3);
      expect(materialIds.every((m) => m < materials.length)).toBe(true);
      let error = 0;
      for (let i = 0; i < n.length; i += 3)
        error = Math.max(error, Math.abs(Math.hypot(...n.subarray(i, i + 3)) - 1));
      expect(error).toBeLessThan(0.001);
      const [x, y, z] = [0, 1, 2].map((axis) => p.filter((_, i) => i % 3 === axis)) as [
        Float32Array,
        Float32Array,
        Float32Array,
      ];
      const actual = [
        Math.max(...x),
        Math.min(...y),
        Math.max(...y),
        Math.min(...z),
        Math.max(...z),
      ];
      expect(Math.min(...x)).toBeCloseTo(-Math.max(...x), 4);
      bounds.forEach((value, i) => {
        expect(actual[i]).toBeCloseTo(value, 4);
      });
    });
  }
});
